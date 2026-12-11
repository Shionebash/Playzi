from __future__ import annotations

import json
import logging
import math
import os
import re
import subprocess
import threading
import time
from concurrent.futures import ThreadPoolExecutor as _ThreadPoolExecutor
from contextlib import asynccontextmanager
from pathlib import Path
from typing import Literal
from urllib.parse import quote, urlparse

import httpx
from fastapi import FastAPI, HTTPException
from fastapi import Request
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse, HTMLResponse, Response, StreamingResponse
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel, Field
from starlette.background import BackgroundTask

from . import config
from .autosync import get_sync_status, refresh_all, refresh_section, start_autosync
from .channel_browse import browse_channel
from .channels import add_channel, delete_channel, list_channels, list_feed, preview_channel, refresh_all_channels, refresh_channel, sync_youtube_subscriptions
from .collections import create_collection, delete_collection, list_collections
from .history import delete_history_event
from .playlists import add_item as playlist_add_item
from .playlists import create_playlist, delete_playlist, import_playlist, list_playlists, remove_item as playlist_remove_item, rename_playlist, reorder_items as reorder_playlist_items, sync_playlist
from .downloads import cancel_download, delete_download, list_download_status, list_downloads, list_history, list_library, start_download
from .state import read_state_key
from .player import _resolve_vlc_stream, playlist_entries, play, resolve_stream_info
from .recommendations import list_recommendations
from .tasks import get_task, list_tasks, start_task
from .web_player import audio_info, audio_tracks
from .web_player import manifest as player_manifest
from .web_player import player_info, resolve_playlist
from .ytmusic import (
    fetch_playlist_songs, get_artist_info, list_music_library, list_music_playlists,
    list_music_recommendations, refresh_music_library, search_music,
)
from .youtube import fetch_radio_items, search

logger = logging.getLogger(__name__)

_THUMBNAIL_HOSTS = frozenset({
    "i.ytimg.com",
    "yt3.ggpht.com",
    "i9.ytimg.com",
    "lh3.googleusercontent.com",
    "yt3.googleusercontent.com",
    "www.gstatic.com",
    "music.youtube.com",
})
_THUMBNAIL_HOST_SUFFIXES = (
    ".ytimg.com",
    ".googleusercontent.com",
    ".ggpht.com",
    ".gstatic.com",
)
_THUMBNAIL_HEADERS = {
    "User-Agent": (
        "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 "
        "(KHTML, like Gecko) Chrome/125.0 Safari/537.36"
    ),
    "Referer": "https://www.youtube.com/",
    "Accept": "image/avif,image/webp,image/apng,image/svg+xml,image/*,*/*;q=0.8",
}
_THUMB_CACHE: dict[str, tuple[float, bytes, str]] = {}
_THUMB_CACHE_LOCK = threading.Lock()
_THUMB_CACHE_TTL = 24 * 60 * 60
_THUMB_CACHE_MAX = 250

_HTTP_CLIENT = httpx.Client(
    # read=30 aplica por chunk en streaming, no al total: no corta videos largos
    timeout=httpx.Timeout(connect=10.0, read=30.0, write=30.0, pool=10.0),
    follow_redirects=True,
    limits=httpx.Limits(max_connections=20, max_keepalive_connections=10),
)
_SEARCH_POOL = _ThreadPoolExecutor(max_workers=2, thread_name_prefix="playzi-search")


def _thumbnail_host_allowed(hostname: str | None) -> bool:
    host = (hostname or "").lower()
    return host in _THUMBNAIL_HOSTS or any(host.endswith(suffix) for suffix in _THUMBNAIL_HOST_SUFFIXES)

config.ensure_dirs()


@asynccontextmanager
async def _lifespan(app):
    start_autosync()
    yield
    _SEARCH_POOL.shutdown(wait=False, cancel_futures=True)
    _HTTP_CLIENT.close()


app = FastAPI(title="Playzi", version="0.1.0", lifespan=_lifespan)
app.add_middleware(
    CORSMiddleware,
    allow_origins=[
        f"http://{config.APP_HOST}:{config.APP_PORT}",
        f"http://localhost:{config.APP_PORT}",
        f"http://127.0.0.1:{config.APP_PORT}",
    ],
    allow_methods=["*"],
    allow_headers=["*"],
)

ROOT = Path(__file__).resolve().parents[1]
STATIC_DIR = ROOT / "static"
app.mount("/static", StaticFiles(directory=STATIC_DIR), name="static")
app.mount("/media", StaticFiles(directory=config.MEDIA_ROOT), name="media")


class DownloadRequest(BaseModel):
    url: str
    title: str | None = None
    channel: str | None = None
    thumbnail: str | None = None
    kind: Literal["video", "audio"] = "video"
    quality: str | None = "1080p"
    collection: str | None = ""


class PlayRequest(BaseModel):
    target: str = Field(min_length=1)
    player: Literal["mpv", "vlc"] | None = None
    title: str | None = None
    thumbnail: str | None = None
    channel: str | None = None


class ConfigUpdate(BaseModel):
    mediaRoot: str | None = None
    defaultPlayer: Literal["mpv", "vlc"] | None = None
    mpvPath: str | None = None
    vlcPath: str | None = None
    ffmpegPath: str | None = None
    audioFormat: Literal["opus", "mp3", "m4a"] | None = None
    searchLimit: int | None = None
    playbackQuality: Literal["best", "2160p", "1440p", "1080p", "720p", "480p", "360p"] | None = None
    cookiesBrowser: str | None = None
    cookiesFile: str | None = None
    showShorts: bool | None = None


class ChannelRequest(BaseModel):
    url: str = Field(min_length=1)
    name: str | None = None


class CollectionRequest(BaseModel):
    name: str = Field(min_length=1)


class PlaylistRequest(BaseModel):
    name: str = Field(min_length=1)


class PlaylistItemRequest(BaseModel):
    url: str
    title: str | None = None
    thumbnail: str | None = None
    channel: str | None = None
    durationText: str | None = None


class PlaylistItemRemoveRequest(BaseModel):
    url: str


class PlaylistImportRequest(BaseModel):
    url: str = Field(min_length=1)
    mode: Literal["copy", "linked"] = "copy"
    forceNew: bool = False


class PlaylistRenameRequest(BaseModel):
    name: str = Field(min_length=1)


class PlaylistReorderRequest(BaseModel):
    urls: list[str]


class TaskStartResponse(BaseModel):
    task: dict


_ASSET_VERSION_RE = re.compile(r'(/static/([^"\'?]+\.(?:js|css)))(?:\?v=[^"\']*)?')


def _versioned_index() -> str:
    """Serve index.html with cache-bust query strings derived from each asset's
    mtime, so editing a .js/.css invalidates the browser cache automatically."""
    html = (STATIC_DIR / "index.html").read_text(encoding="utf-8")

    def repl(match: re.Match) -> str:
        path, rel = match.group(1), match.group(2)
        try:
            version = int((STATIC_DIR / rel).stat().st_mtime)
        except OSError:
            return match.group(0)
        return f"{path}?v={version}"

    return _ASSET_VERSION_RE.sub(repl, html)


@app.get("/")
def index():
    return HTMLResponse(_versioned_index())


@app.get("/api/config")
def api_config():
    return config.public_config()


def _run_youtube_login() -> dict:
    """Open a visible Chromium for the user to log into YouTube, then refresh cookies."""
    from .managed_browser import open_login_browser
    from .ytmusic import _get_validated_client

    open_login_browser()  # blocks until the user closes the window
    _client, state, account_name = _get_validated_client()
    return {"authState": state, "accountName": account_name}


def _run_silent_auth_refresh() -> dict:
    """Re-export cookies headless from the persistent profile and revalidate.

    Never opens a visible browser. If the managed profile itself lost its Google
    session, _get_validated_client returns "expired" and the frontend falls back
    to the visible login flow.
    """
    from .ytmusic import _get_validated_client

    _client, state, account_name = _get_validated_client()
    return {"authState": state, "accountName": account_name}


def _bootstrap_payload() -> dict:
    recommendations = list_recommendations()
    music_recommendations = list_music_recommendations()
    music_playlists = list_music_playlists()
    return {
        "config": config.public_config(),
        "downloads": {"items": list_downloads()},
        "downloadStatus": {"items": list_download_status()},
        "library": {"items": list_library()},
        "history": {"items": list_history()},
        "channels": {"items": list_channels()},
        "feed": {"items": list_feed()},
        "collections": {"items": list_collections()},
        "playlists": {"items": list_playlists()},
        "recommendations": recommendations,
        "musicRecommendations": music_recommendations,
        "musicPlaylists": music_playlists,
        "musicLibrary": list_music_library(),
        "channelsLastSync": read_state_key("channelsLastSync"),
        "musicAuthState": read_state_key("musicAuthState"),
        "musicAccountName": read_state_key("musicAccountName"),
        "syncStatus": get_sync_status(),
    }


@app.get("/api/bootstrap")
def api_bootstrap():
    return _bootstrap_payload()


@app.get("/api/state/summary")
def api_state_summary():
    return {
        "downloadStatus": {"items": list_download_status()},
        "downloads": {"items": list_downloads()},
        "syncStatus": get_sync_status(),
    }


@app.post("/api/config")
def api_config_update(payload: ConfigUpdate):
    try:
        return config.update_config(payload.model_dump(exclude_none=True))
    except Exception as exc:
        logger.exception("Error al actualizar configuracion")
        raise HTTPException(status_code=400, detail="Error al guardar configuracion") from exc


@app.get("/api/search")
def api_search(q: str, scope: str | None = None, search_filter: str | None = None, limit: int | None = None):
    try:
        selected = (scope or "all").lower()
        if selected == "music":
            music_limit = limit or 30
            return {"items": search_music(q, limit=music_limit, search_filter=search_filter)}
        if selected == "youtube":
            return {"items": search(q, limit=limit or config.YTDLP_SEARCH_LIMIT)}
        yt_limit = limit or config.YTDLP_SEARCH_LIMIT
        music_limit = limit or max(30, config.YTDLP_SEARCH_LIMIT)
        yt_fut = _SEARCH_POOL.submit(search, q, yt_limit)
        mus_fut = _SEARCH_POOL.submit(lambda: search_music(q, limit=music_limit))
        yt_items = yt_fut.result(timeout=60)
        try:
            music_items = mus_fut.result(timeout=60)
        except Exception:
            logger.warning("Busqueda de YT Music fallo para %r, devolviendo solo YouTube", q, exc_info=True)
            music_items = []
        return {"items": [*yt_items, *music_items]}
    except Exception as exc:
        logger.exception("Error en busqueda: %s", q)
        raise HTTPException(status_code=500, detail=str(exc)) from exc


@app.post("/api/downloads")
def api_downloads(payload: DownloadRequest):
    return start_download(payload.model_dump())


@app.get("/api/downloads")
def api_downloads_list():
    return {"items": list_downloads()}


@app.get("/api/downloads/status")
def api_downloads_status():
    return {"items": list_download_status()}


@app.delete("/api/downloads/{download_id}")
def api_downloads_delete(download_id: str):
    delete_download(download_id)
    return {"ok": True}


@app.post("/api/downloads/{download_id}/cancel")
def api_downloads_cancel(download_id: str):
    cancel_download(download_id)
    return {"ok": True}


@app.get("/api/library")
def api_library():
    return {"items": list_library()}


@app.get("/api/history")
def api_history():
    return {"items": list_history()}


@app.delete("/api/history/{event_id}")
def api_history_delete(event_id: str):
    delete_history_event(event_id)
    return {"ok": True}


@app.get("/api/channels")
def api_channels():
    return {"items": list_channels()}


@app.get("/api/channel")
def api_channel_browse(url: str, tab: str = "videos", page: int = 1, page_size: int = 30):
    try:
        return browse_channel(url, tab, page, page_size)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    except Exception as exc:
        logger.exception("Error al explorar canal: %s", url)
        raise HTTPException(status_code=502, detail=str(exc)) from exc


@app.get("/api/channels/preview")
def api_channels_preview(url: str):
    try:
        return preview_channel(url)
    except Exception as exc:
        logger.exception("Error al previsualizar canal: %s", url)
        raise HTTPException(status_code=502, detail=str(exc)) from exc


@app.post("/api/channels")
def api_channels_add(payload: ChannelRequest):
    try:
        return add_channel(payload.url, payload.name)
    except Exception as exc:
        logger.exception("Error al agregar canal: %s", payload.url)
        raise HTTPException(status_code=400, detail=str(exc)) from exc


@app.delete("/api/channels/{channel_id}")
def api_channels_delete(channel_id: str):
    delete_channel(channel_id)
    return {"ok": True}


@app.post("/api/channels/{channel_id}/refresh")
def api_channel_refresh(channel_id: str):
    try:
        return {"task": start_task("refresh-channel", lambda: refresh_channel(channel_id))}
    except Exception as exc:
        logger.exception("Error al refrescar canal: %s", channel_id)
        raise HTTPException(status_code=400, detail=str(exc)) from exc


@app.post("/api/channels/refresh")
def api_channels_refresh():
    return {"task": start_task("refresh-channels", refresh_all_channels)}


@app.post("/api/channels/sync-subscriptions")
def api_channels_sync_subscriptions():
    try:
        res = sync_youtube_subscriptions()
        return {"ok": True, **res, "items": list_channels(), "feed": list_feed()}
    except Exception as exc:
        logger.exception("Error al sincronizar suscripciones de YouTube")
        raise HTTPException(status_code=502, detail=str(exc)) from exc


@app.get("/api/feed")
def api_feed():
    return {"items": list_feed()}


@app.get("/api/collections")
def api_collections():
    return {"items": list_collections()}


@app.post("/api/collections")
def api_collections_create(payload: CollectionRequest):
    try:
        return create_collection(payload.name)
    except Exception as exc:
        logger.exception("Error al crear coleccion: %s", payload.name)
        raise HTTPException(status_code=400, detail=str(exc)) from exc


@app.delete("/api/collections/{collection_id}")
def api_collections_delete(collection_id: str):
    delete_collection(collection_id)
    return {"ok": True}


@app.get("/api/playlists")
def api_playlists():
    return {"items": list_playlists()}


@app.post("/api/playlists")
def api_playlists_create(payload: PlaylistRequest):
    try:
        return create_playlist(payload.name)
    except Exception as exc:
        logger.exception("Error al crear playlist: %s", payload.name)
        raise HTTPException(status_code=400, detail=str(exc)) from exc


@app.post("/api/playlists/import")
def api_playlists_import(payload: PlaylistImportRequest):
    try:
        return import_playlist(payload.url, payload.mode, force_new=payload.forceNew)
    except Exception as exc:
        logger.exception("Error al importar playlist: %s", payload.url)
        raise HTTPException(status_code=400, detail=str(exc)) from exc


@app.delete("/api/playlists/{playlist_id}")
def api_playlists_delete(playlist_id: str):
    delete_playlist(playlist_id)
    return {"ok": True}


@app.post("/api/playlists/{playlist_id}/sync")
def api_playlists_sync(playlist_id: str):
    try:
        return sync_playlist(playlist_id)
    except Exception as exc:
        logger.exception("Error al sincronizar playlist: %s", playlist_id)
        raise HTTPException(status_code=400, detail=str(exc)) from exc


@app.patch("/api/playlists/{playlist_id}")
def api_playlists_rename(playlist_id: str, payload: PlaylistRenameRequest):
    try:
        return rename_playlist(playlist_id, payload.name)
    except Exception as exc:
        logger.exception("Error al renombrar playlist: %s", playlist_id)
        raise HTTPException(status_code=400, detail=str(exc)) from exc


@app.post("/api/playlists/{playlist_id}/items/reorder")
def api_playlists_reorder(playlist_id: str, payload: PlaylistReorderRequest):
    try:
        return reorder_playlist_items(playlist_id, payload.urls)
    except Exception as exc:
        logger.exception("Error al reordenar playlist: %s", playlist_id)
        raise HTTPException(status_code=400, detail=str(exc)) from exc


@app.post("/api/playlists/{playlist_id}/items")
def api_playlists_add_item(playlist_id: str, payload: PlaylistItemRequest):
    try:
        return playlist_add_item(playlist_id, payload.model_dump(exclude_none=True))
    except Exception as exc:
        logger.exception("Error al agregar item a playlist: %s", playlist_id)
        raise HTTPException(status_code=400, detail=str(exc)) from exc


@app.delete("/api/playlists/{playlist_id}/items")
def api_playlists_remove_item(playlist_id: str, url: str):
    playlist_remove_item(playlist_id, url)
    return {"ok": True}


@app.post("/api/playlists/{playlist_id}/items/remove")
def api_playlists_remove_item_post(playlist_id: str, payload: PlaylistItemRemoveRequest):
    playlist_remove_item(playlist_id, payload.url)
    return {"ok": True}


@app.get("/api/thumbnail")
def api_thumbnail(url: str):
    if url.startswith("//"):
        url = f"https:{url}"
    parsed = urlparse(url)
    if parsed.scheme not in {"http", "https"}:
        raise HTTPException(status_code=400, detail="URL de thumbnail invalida")
    if not _thumbnail_host_allowed(parsed.hostname):
        raise HTTPException(status_code=400, detail="Dominio de thumbnail no permitido")
    with _THUMB_CACHE_LOCK:
        cached = _THUMB_CACHE.get(url)
    if cached and time.monotonic() - cached[0] < _THUMB_CACHE_TTL:
        return Response(
            content=cached[1],
            media_type=cached[2],
            headers={"Cache-Control": "public, max-age=86400"},
        )
    try:
        response = _HTTP_CLIENT.get(url, headers=_THUMBNAIL_HEADERS, timeout=12)
        response.raise_for_status()
    except Exception as exc:
        raise HTTPException(status_code=502, detail=f"No se pudo cargar thumbnail: {exc}") from exc
    content_type = response.headers.get("content-type", "image/jpeg")
    if not content_type.startswith("image/"):
        content_type = "image/jpeg"
    with _THUMB_CACHE_LOCK:
        if len(_THUMB_CACHE) >= _THUMB_CACHE_MAX:
            _THUMB_CACHE.pop(next(iter(_THUMB_CACHE)))
        _THUMB_CACHE[url] = (time.monotonic(), response.content, content_type)
    return Response(
        content=response.content,
        media_type=content_type,
        headers={"Cache-Control": "public, max-age=86400"},
    )


@app.get("/api/stream")
def api_stream(url: str, request: Request, quality: str | None = None):
    selected_quality = (quality or config.PLAYBACK_QUALITY or "best").lower()
    height = int("".join(ch for ch in selected_quality if ch.isdigit()) or "0")
    if selected_quality == "best" or height >= 720:
        try:
            return _ffmpeg_stream(url, quality)
        except Exception:
            logger.exception("Error al remuxear stream, usando directo: %s", url)
    return _direct_stream(url, request, quality)


def _direct_stream(url: str, request: Request, quality: str | None = None):
    try:
        stream = _resolve_vlc_stream(url, quality)
    except Exception as exc:
        logger.exception("Error al resolver stream: %s", url)
        raise HTTPException(status_code=502, detail=f"No se pudo resolver stream: {exc}") from exc

    range_header = request.headers.get("range")
    headers = dict(stream.get("headers") or {})
    headers.setdefault("User-Agent", stream["userAgent"])
    headers.setdefault("Referer", stream["referer"])
    if range_header:
        headers["Range"] = range_header

    outbound = _HTTP_CLIENT.build_request("GET", stream["url"], headers=headers)
    response = _HTTP_CLIENT.send(outbound, stream=True)
    if response.status_code >= 400:
        response.close()
        raise HTTPException(status_code=502, detail=f"Stream remoto respondio {response.status_code}")

    response_headers = {"Accept-Ranges": "bytes"}
    for key in ("content-length", "content-range", "content-type"):
        if response.headers.get(key):
            response_headers[key.title()] = response.headers[key]

    def close_stream() -> None:
        response.close()

    return StreamingResponse(
        response.iter_bytes(1024 * 256),
        media_type=response.headers.get("content-type", "video/mp4"),
        headers=response_headers,
        status_code=response.status_code,
        background=BackgroundTask(close_stream),
    )


def _ffmpeg_stream(url: str, quality: str | None = None):
    try:
        info = resolve_stream_info(url, quality)
    except Exception as exc:
        logger.exception("Error al resolver stream ffmpeg: %s", url)
        raise HTTPException(status_code=502, detail=f"No se pudo resolver stream: {exc}") from exc

    requested = info.get("requested_formats") or []
    if len(requested) < 2:
        raise RuntimeError("yt-dlp no devolvio video y audio separados")

    video = requested[0]
    audio = requested[1]
    video_headers = video.get("http_headers") or {}
    audio_headers = audio.get("http_headers") or {}
    common_headers = {**audio_headers, **video_headers}
    header_text = "".join(
        f"{str(key).replace(chr(13), '').replace(chr(10), '')}: "
        f"{str(value).replace(chr(13), '').replace(chr(10), '')}\r\n"
        for key, value in common_headers.items()
    )
    ffmpeg = config.FFMPEG_PATH or "ffmpeg"
    args = [
        ffmpeg,
        "-hide_banner",
        "-loglevel",
        "error",
        "-headers",
        header_text,
        "-i",
        video["url"],
        "-headers",
        header_text,
        "-i",
        audio["url"],
        "-map",
        "0:v:0",
        "-map",
        "1:a:0",
        "-c",
        "copy",
        "-f",
        "matroska",
        "pipe:1",
    ]
    proc = subprocess.Popen(args, stdout=subprocess.PIPE, stderr=subprocess.PIPE)

    stderr_tail: list[bytes] = []

    def _drain_stderr() -> None:
        try:
            for line in proc.stderr:
                stderr_tail.append(line)
                if len(stderr_tail) > 20:
                    stderr_tail.pop(0)
        except Exception:
            pass

    threading.Thread(target=_drain_stderr, daemon=True).start()

    def _iter_output():
        try:
            while True:
                chunk = proc.stdout.read(1024 * 256)
                if not chunk:
                    break
                yield chunk
        finally:
            if proc.poll() is None:
                proc.kill()
            if proc.stdout:
                proc.stdout.close()
            if proc.stderr:
                proc.stderr.close()
            code = proc.wait()
            if code not in (0, None) and stderr_tail:
                logger.warning(
                    "ffmpeg salio con codigo %s: %s",
                    code,
                    b"".join(stderr_tail).decode("utf-8", "replace").strip(),
                )

    def close_proc() -> None:
        if proc.poll() is None:
            proc.kill()

    return StreamingResponse(
        _iter_output(),
        media_type="video/x-matroska",
        headers={"Cache-Control": "no-store"},
        background=BackgroundTask(close_proc),
    )


@app.get("/api/playlist.m3u")
def api_playlist_m3u(url: str, quality: str | None = None):
    try:
        entries = playlist_entries(url)
    except Exception as exc:
        logger.exception("Error al resolver playlist: %s", url)
        raise HTTPException(status_code=502, detail=f"No se pudo resolver playlist: {exc}") from exc
    lines = ["#EXTM3U"]
    for entry in entries:
        lines.append(f"#EXTINF:-1,{entry['title']}")
        stream_url = (
            f"http://{config.APP_HOST}:{config.APP_PORT}/api/stream"
            f"?url={quote(entry['url'], safe='')}&quality={quote(quality or config.PLAYBACK_QUALITY or 'best', safe='')}"
        )
        lines.append(stream_url)
    return Response("\n".join(lines) + "\n", media_type="audio/x-mpegurl")


@app.get("/api/radio")
def api_radio(url: str):
    try:
        items = fetch_radio_items(url)
        return {"items": items}
    except Exception as exc:
        logger.exception("Error al obtener radio mix")
        raise HTTPException(status_code=500, detail=str(exc)) from exc


@app.get("/api/recommendations")
def api_recommendations():
    return list_recommendations()


@app.post("/api/recommendations/refresh")
def api_recommendations_refresh():
    try:
        return {"task": start_task("refresh-recommendations", lambda: refresh_section("recommendations"))}
    except Exception as exc:
        logger.exception("Error al obtener recomendaciones")
        raise HTTPException(status_code=500, detail=str(exc)) from exc


@app.get("/api/music/recommendations")
def api_music_recom():
    return list_music_recommendations()


@app.post("/api/music/recommendations/refresh")
def api_music_recom_refresh():
    try:
        return {"task": start_task("refresh-music-recommendations", lambda: refresh_section("musicRecommendations"))}
    except Exception as exc:
        logger.exception("Error al obtener recomendaciones de YT Music")
        raise HTTPException(status_code=500, detail=str(exc)) from exc


@app.get("/api/music/playlists")
def api_music_playlists():
    return list_music_playlists()


@app.post("/api/music/playlists/refresh")
def api_music_playlists_refresh():
    try:
        return {"task": start_task("refresh-music-playlists", lambda: refresh_section("musicPlaylists"))}
    except Exception as exc:
        logger.exception("Error al obtener playlists de YT Music")
        raise HTTPException(status_code=500, detail=str(exc)) from exc


@app.get("/api/music/library")
def api_music_library():
    return list_music_library()


@app.post("/api/music/library/refresh")
def api_music_library_refresh():
    return {"task": start_task("refresh-music-library", refresh_music_library)}


@app.post("/api/music/login")
def api_music_login():
    return {"task": start_task("login-youtube", _run_youtube_login)}


@app.post("/api/music/auth/refresh")
def api_music_auth_refresh():
    return {"task": start_task("auth-refresh", _run_silent_auth_refresh)}


@app.get("/api/sync/status")
def api_sync_status():
    return get_sync_status()


@app.post("/api/sync/refresh-all")
def api_sync_refresh_all():
    try:
        return {"task": start_task("refresh-all", refresh_all)}
    except Exception as exc:
        logger.exception("Error al sincronizar todo")
        raise HTTPException(status_code=500, detail=str(exc)) from exc


@app.get("/api/tasks")
def api_tasks():
    return {"items": list_tasks()}


@app.get("/api/tasks/{task_id}")
def api_task(task_id: str):
    task = get_task(task_id)
    if not task:
        raise HTTPException(status_code=404, detail="Tarea no encontrada")
    return task


class PlaylistSongsRequest(BaseModel):
    url: str = Field(min_length=1)


class PlayerPlaylistRequest(BaseModel):
    url: str = Field(min_length=1)
    quality: str | None = None


@app.get("/api/player/info")
def api_player_info(url: str, quality: str | None = None):
    try:
        return player_info(url, quality)
    except Exception as exc:
        logger.exception("Error al resolver player info: %s", url)
        raise HTTPException(status_code=502, detail=str(exc)) from exc


@app.get("/api/player/manifest.mpd")
def api_player_manifest(url: str, quality: str | None = None, audio_lang: str | None = None):
    try:
        return Response(player_manifest(url, quality, audio_lang), media_type="application/dash+xml")
    except Exception as exc:
        logger.exception("Error al generar manifest: %s", url)
        raise HTTPException(status_code=502, detail=str(exc)) from exc


@app.get("/api/player/audio-tracks")
def api_player_audio_tracks(url: str):
    try:
        return audio_tracks(url)
    except Exception as exc:
        logger.exception("Error al obtener pistas de audio: %s", url)
        raise HTTPException(status_code=502, detail=str(exc)) from exc


@app.get("/api/player/proxy")
def api_player_proxy(src: str, request: Request):
    parsed = urlparse(src)
    if parsed.scheme not in {"http", "https"}:
        raise HTTPException(status_code=400, detail="URL invalida")
    host = (parsed.hostname or "").lower()
    if not host or (host != "googlevideo.com" and not host.endswith(".googlevideo.com")):
        raise HTTPException(status_code=400, detail="Host de media no permitido")

    headers = {
        "User-Agent": request.headers.get("user-agent")
        or "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/143 Safari/537.36",
        "Referer": "https://www.youtube.com/",
        "Origin": "https://www.youtube.com",
    }
    if request.headers.get("range"):
        headers["Range"] = request.headers["range"]
    response = _HTTP_CLIENT.send(_HTTP_CLIENT.build_request("GET", src, headers=headers), stream=True)
    if response.status_code >= 400:
        response.close()
        raise HTTPException(status_code=502, detail=f"Media remota respondio {response.status_code}")
    response_headers = {"Accept-Ranges": "bytes", "Cache-Control": "no-store"}
    for key in ("content-length", "content-range", "content-type"):
        if response.headers.get(key):
            response_headers[key.title()] = response.headers[key]

    def close_proxy() -> None:
        response.close()

    return StreamingResponse(
        response.iter_bytes(1024 * 256),
        status_code=response.status_code,
        media_type=response.headers.get("content-type", "application/octet-stream"),
        headers=response_headers,
        background=BackgroundTask(close_proxy),
    )


@app.get("/api/player/audio")
def api_player_audio(url: str):
    try:
        return audio_info(url)
    except Exception as exc:
        logger.exception("Error al resolver audio: %s", url)
        raise HTTPException(status_code=502, detail=str(exc)) from exc


@app.post("/api/player/playlist")
def api_player_playlist(payload: PlayerPlaylistRequest):
    try:
        return resolve_playlist(payload.url, payload.quality)
    except Exception as exc:
        logger.exception("Error al resolver cola: %s", payload.url)
        raise HTTPException(status_code=502, detail=str(exc)) from exc


@app.get("/api/music/artist")
def api_music_artist(channel_id: str):
    try:
        return get_artist_info(channel_id)
    except Exception as exc:
        logger.exception("Error al obtener artista: %s", channel_id)
        raise HTTPException(status_code=502, detail=str(exc)) from exc


@app.post("/api/music/playlist-songs")
def api_music_playlist_songs(payload: PlaylistSongsRequest):
    try:
        return {"items": fetch_playlist_songs(payload.url)}
    except Exception as exc:
        logger.exception("Error al obtener canciones de playlist: %s", payload.url)
        raise HTTPException(status_code=500, detail=str(exc)) from exc


@app.post("/api/play")
def api_play(payload: PlayRequest):
    return play(payload.target, payload.player, payload.title, payload.thumbnail, payload.channel)


_MASCOT_RIG_JSON = STATIC_DIR / "assets" / "mascot-rig" / "rig.json"
_COMPANERA_ASSETS_DIR = ROOT / "compañera assets"
_MASCOT_MASTER_REF = _COMPANERA_ASSETS_DIR / "mascot-rig" / "master_neutral.jpg"


def _require_dev_mode(request: Request) -> None:
    if os.getenv("PLAYZI_DEV", "").strip().lower() not in {"1", "true", "yes"}:
        raise HTTPException(
            status_code=403,
            detail="Solo disponible en modo desarrollo local (PLAYZI_DEV=1).",
        )
    client_host = (request.client.host if request.client else "").strip().lower()
    if client_host not in {"127.0.0.1", "::1", "localhost"}:
        raise HTTPException(
            status_code=403,
            detail="Acceso restringido a localhost.",
        )


class MascotRigConfigUpdate(BaseModel):
    transforms: dict[str, dict] = Field(default_factory=dict)
    eyeTracking: dict[str, float] | None = None


def _clamp_finite(value: object, lo: float, hi: float, default: float) -> float:
    try:
        num = float(value)
    except (TypeError, ValueError):
        return default
    if not math.isfinite(num):
        return default
    return round(max(lo, min(hi, num)), 4)


@app.get("/dev/mascot-editor")
def dev_mascot_editor_html(request: Request):
    _require_dev_mode(request)
    editor_html = _COMPANERA_ASSETS_DIR / "mascot-editor.html"
    if not editor_html.is_file():
        raise HTTPException(status_code=404, detail="mascot-editor.html no encontrado")
    return FileResponse(editor_html, media_type="text/html", headers={"Cache-Control": "no-store"})


@app.get("/dev/mascot-editor/mascot_editor.js")
def dev_mascot_editor_js(request: Request):
    _require_dev_mode(request)
    editor_js = _COMPANERA_ASSETS_DIR / "mascot_editor.js"
    if not editor_js.is_file():
        raise HTTPException(status_code=404, detail="mascot_editor.js no encontrado")
    return FileResponse(
        editor_js,
        media_type="application/javascript",
        headers={"Cache-Control": "no-store"},
    )


@app.get("/api/mascot-rig/reference")
def api_mascot_rig_reference(request: Request):
    _require_dev_mode(request)
    if not _MASCOT_MASTER_REF.is_file():
        raise HTTPException(status_code=404, detail="Imagen de referencia master_neutral.jpg no disponible")
    return FileResponse(_MASCOT_MASTER_REF, media_type="image/jpeg", headers={"Cache-Control": "no-store"})


@app.post("/api/mascot-rig/config")
def api_save_mascot_rig_config(payload: MascotRigConfigUpdate, request: Request):
    _require_dev_mode(request)
    if not _MASCOT_RIG_JSON.is_file():
        raise HTTPException(status_code=404, detail="rig.json no encontrado")
    try:
        current = json.loads(_MASCOT_RIG_JSON.read_text(encoding="utf-8"))
    except Exception as exc:
        raise HTTPException(status_code=500, detail=f"Error leyendo rig.json: {exc}") from exc

    valid_layers = set((current.get("layers") or {}).keys())
    clean_transforms: dict[str, dict] = {}
    for layer_id, raw in (payload.transforms or {}).items():
        if layer_id not in valid_layers or not isinstance(raw, dict):
            continue
        x = _clamp_finite(raw.get("x", 0), -250.0, 250.0, 0.0)
        y = _clamp_finite(raw.get("y", 0), -250.0, 250.0, 0.0)
        sx = _clamp_finite(raw.get("scaleX", 1), 0.35, 2.0, 1.0)
        sy = _clamp_finite(raw.get("scaleY", 1), 0.35, 2.0, 1.0)
        rot = _clamp_finite(raw.get("rotation", 0), -45.0, 45.0, 0.0)
        left_raw = raw.get("left") if isinstance(raw.get("left"), dict) else {}
        right_raw = raw.get("right") if isinstance(raw.get("right"), dict) else {}
        lx = _clamp_finite(left_raw.get("x", 0), -120.0, 120.0, 0.0)
        ly = _clamp_finite(left_raw.get("y", 0), -120.0, 120.0, 0.0)
        rx = _clamp_finite(right_raw.get("x", 0), -120.0, 120.0, 0.0)
        ry = _clamp_finite(right_raw.get("y", 0), -120.0, 120.0, 0.0)
        if x == 0 and y == 0 and sx == 1 and sy == 1 and rot == 0 and lx == 0 and ly == 0 and rx == 0 and ry == 0:
            continue
        entry: dict[str, object] = {
            "x": x,
            "y": y,
            "scaleX": sx,
            "scaleY": sy,
            "rotation": rot,
        }
        if lx != 0 or ly != 0 or rx != 0 or ry != 0:
            entry["left"] = {"x": lx, "y": ly}
            entry["right"] = {"x": rx, "y": ry}
        clean_transforms[layer_id] = entry

    current["transforms"] = clean_transforms
    if payload.eyeTracking is not None:
        current["eyeTracking"] = {
            "rangeX": _clamp_finite(payload.eyeTracking.get("rangeX", 5.2), 0.0, 20.0, 5.2),
            "rangeY": _clamp_finite(payload.eyeTracking.get("rangeY", 3.0), 0.0, 20.0, 3.0),
        }
    current["version"] = int(current.get("version", 2)) + 1

    tmp_path = _MASCOT_RIG_JSON.with_suffix(".json.tmp")
    tmp_path.write_text(json.dumps(current, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")
    os.replace(tmp_path, _MASCOT_RIG_JSON)
    return {
        "ok": True,
        "version": current["version"],
        "path": "static/assets/mascot-rig/rig.json",
        "config": current,
    }
