import { _isMembersOnlyError, api } from "../api.js";
import { _hasCookiesConfigured, _musicAuthBanner, refreshSection } from "../auth.js";
import { PLAYER_ICONS, UI_ICONS } from "../icons.js";
import { _getWatchedPercent } from "../player/engine.js";
import { companionPackBaseUrl, isMascotEnabled } from "../player/mascot.js";
import { renderQrSvg } from "../qr.js";
import {
  $,
  COLOR_PRESETS,
  IS_TAURI,
  MOON_SVG,
  SUN_SVG,
  runtime,
  state,
} from "../state.js";
import { setView, syncNotice } from "../theme.js";
import {
  _isMixUrlOrItem,
  _isRecommendedMix,
  _isShort,
  _renderChannelMetaHtml,
  _resolveItemChannelUrl,
  _uniqueByUrl,
  actionLabel,
  dedupeHistoryItems,
  deriveThumbnail,
  empty,
  escapeHtml,
  sourceLabel,
  thumbAttrs,
  thumbSrc,
  toast,
} from "../utils.js";
import { syncToolbarUpdateButton, syncUpdateModal } from "./update_modal.js";

const _DEFAULT_LOGO_URL = new URL("../../assets/playzi-logo.png", import.meta.url).href;

let _dragSrc = null;

import { channelId, contentSettings } from "../content.js";
import { localRadioSectionHtml, refreshLocalRadio } from "./local_radio.js";

function _isAudioLibraryItem(item) {
  return item?.kind === "audio" || ["MP3", "OPUS", "M4A"].includes(String(item?.format || "").toUpperCase());
}

export function getFilteredLibraryItems() {
  const filter = runtime._libraryFilter || "all";
  const query = String(runtime._librarySearch || "").trim().toLowerCase();
  return state.library.filter((item) => {
    const isAudio = _isAudioLibraryItem(item);
    if (filter === "audio" && !isAudio) return false;
    if (filter === "video" && isAudio) return false;
    if (!query) return true;
    const hay = `${item.title || ""} ${item.channel || ""} ${item.collection || ""} ${item.format || ""}`.toLowerCase();
    return hay.includes(query);
  });
}

function _formatBytesShort(bytes) {
  const n = Number(bytes || 0);
  if (!Number.isFinite(n) || n <= 0) return "0 MB";
  const units = ["B", "KB", "MB", "GB", "TB"];
  let val = n;
  let idx = 0;
  while (val >= 1024 && idx < units.length - 1) {
    val /= 1024;
    idx += 1;
  }
  return idx === 0 ? `${Math.round(val)} B` : `${val.toFixed(val >= 10 || idx === 1 ? 0 : 1)} ${units[idx]}`;
}

function _libraryStats() {
  let audioCount = 0;
  let videoCount = 0;
  let missingCount = 0;
  let totalBytes = 0;
  for (const item of state.library) {
    if (_isAudioLibraryItem(item)) audioCount += 1;
    else videoCount += 1;
    if (item.fileExists === false) missingCount += 1;
    else totalBytes += Number(item.sizeBytes || 0);
  }
  return { total: state.library.length, audioCount, videoCount, missingCount, totalBytes };
}

function _libraryGridInnerHtml(filtered) {
  const visible = filtered.slice(0, runtime._libraryLimit);
  const hasMore = filtered.length > runtime._libraryLimit;
  const emptyTitle = state.library.length ? "Sin coincidencias" : "Biblioteca vacía";
  const emptySub = state.library.length
    ? "Prueba con otro filtro o búsqueda."
    : "Los archivos descargados aparecerán aquí.";
  return `
    ${visible.length ? `<div class="grid">${visible.map(libraryCard).join("")}</div>` : empty(emptyTitle, emptySub)}
    ${hasMore ? `<div style="text-align:center;padding:16px 0"><button class="btn btn-ghost" type="button" data-action="library-load-more">Ver más (${filtered.length - runtime._libraryLimit} restantes)</button></div>` : ""}
  `;
}

export function updateLibraryGrid() {
  const filtered = getFilteredLibraryItems();
  const region = $("#libraryResultsRegion");
  if (region) region.innerHTML = _libraryGridInnerHtml(filtered);
  const countEl = $("#libraryCountMeta");
  if (countEl) {
    const stats = _libraryStats();
    const sizePart = stats.totalBytes > 0 ? ` · ${_formatBytesShort(stats.totalBytes)} en disco` : "";
    countEl.textContent = `${filtered.length} de ${stats.total} archivos${sizePart}`;
  }
}

export function playlistThumbHtml(p, sizeClass = "") {
  const collage = Array.isArray(p?.collageThumbnails)
    ? p.collageThumbnails.filter((u) => typeof u === "string" && u.trim()).slice(0, 4)
    : [];
  const derivedFromItems = !collage.length && Array.isArray(p?.items)
    ? [...new Set(p.items.map((it) => String(it?.thumbnail || "").trim()).filter(Boolean))].slice(0, 4)
    : [];
  const tiles = collage.length >= 2 ? collage : (derivedFromItems.length >= 2 ? derivedFromItems : []);
  const primary = String(p?.thumbnail || "").trim();
  const preferCollage = tiles.length >= 2 && (!primary || p?.preferCollage);

  const cls = `playlist-thumb-wrap${sizeClass ? ` ${sizeClass}` : ""}`;
  if (preferCollage) {
    return `<div class="${cls} playlist-collage" aria-hidden="true">${tiles.map((u) => `<img src="${escapeHtml(thumbSrc(u))}" alt="" loading="lazy" referrerpolicy="no-referrer" data-hide-on-error="1">`).join("")}</div>`;
  }
  if (primary) {
    return `<div class="${cls}" data-playlist-cover-host="${escapeHtml(p?.id || "")}" data-playlist-cover-url="${escapeHtml(p?.url || p?.externalUrl || "")}">
      <img class="playlist-thumb-img" ${thumbAttrs(primary)} data-playlist-cover-id="${escapeHtml(p?.id || "")}" data-playlist-cover-url="${escapeHtml(p?.url || p?.externalUrl || "")}">
      <span class="playlist-thumb-fallback" hidden>${PLAYER_ICONS.musicNote(18)}</span>
    </div>`;
  }
  return `<div class="${cls} playlist-thumb-fallback" aria-hidden="true">${PLAYER_ICONS.musicNote(18)}</div>`;
}

export function renderLibrary() {
  const stats = _libraryStats();
  const filter = runtime._libraryFilter || "all";
  const searchVal = String(runtime._librarySearch || "");
  const filtered = getFilteredLibraryItems();
  const sizePart = stats.totalBytes > 0 ? ` · ${_formatBytesShort(stats.totalBytes)} en disco` : "";
  const videoDir = state.config?.videoDownloadDir || state.config?.mediaRoot || "";
  const audioDir = state.config?.audioDownloadDir || state.config?.mediaRoot || "";

  $("#view-library").innerHTML = `
    <div class="section-hdr library-hdr">
      <span class="section-title">Biblioteca ${state.offlineMode ? `<span class="party-pill party-pill--ok" style="margin-left:6px">Offline</span>` : ""}</span>
      <div class="library-hdr-actions">
        <span class="meta" id="libraryCountMeta">${filtered.length} de ${stats.total} archivos${sizePart}</span>
        ${IS_TAURI && videoDir ? `<button class="btn btn-subtle btn-sm" type="button" data-reveal-path="${escapeHtml(videoDir)}" title="Abrir carpeta de vídeos">Carpeta Vídeos</button>` : ""}
        ${IS_TAURI && audioDir ? `<button class="btn btn-subtle btn-sm" type="button" data-reveal-path="${escapeHtml(audioDir)}" title="Abrir carpeta de música">Carpeta Música</button>` : ""}
        ${stats.missingCount > 0 ? `<button class="btn btn-ghost btn-sm" type="button" data-prune-missing-library="1">Limpiar faltantes (${stats.missingCount})</button>` : ""}
        ${filtered.some((it) => it.fileExists !== false) ? `<button class="btn btn-primary btn-sm" type="button" data-play-offline-all="1">▶ Reproducir todo</button>` : ""}
      </div>
    </div>
    <div class="library-toolbar">
      <div class="library-filter-pills" role="group" aria-label="Filtrar biblioteca">
        <button class="pill${filter === "all" ? " active" : ""}" type="button" data-library-filter="all">Todos (${stats.total})</button>
        <button class="pill${filter === "video" ? " active" : ""}" type="button" data-library-filter="video">Vídeos (${stats.videoCount})</button>
        <button class="pill${filter === "audio" ? " active" : ""}" type="button" data-library-filter="audio">Música (${stats.audioCount})</button>
      </div>
      <input class="form-input library-search-input" id="librarySearchInput" type="search" placeholder="Filtrar por título, canal o colección..." value="${escapeHtml(searchVal)}" autocomplete="off">
    </div>
    <div id="libraryResultsRegion">${_libraryGridInnerHtml(filtered)}</div>
  `;
}

export function renderMusic() {
  const hasCookies = _hasCookiesConfigured();
  const expired = state.musicAuthState === "expired";
  const local = state.library.filter((item) => item.kind === "audio" || ["MP3", "OPUS", "M4A"].includes(String(item.format || "").toUpperCase()));
  const musicMixes = _uniqueByUrl(state.musicRecommendations.filter(_isRecommendedMix));
  const musicTracks = _uniqueByUrl(state.musicRecommendations.filter((item) => !_isRecommendedMix(item)));
  $("#view-music").innerHTML = `
    <div class="section-hdr">
      <span class="section-title">Música ${state.musicRecomLastSync ? `<span class="meta" style="font-size:10px;margin-left:6px">· ${escapeHtml(state.musicRecomLastSync)}</span>` : ""}</span>
    </div>
    ${!hasCookies ? `<div class="url-banner" style="margin-bottom:16px"><strong>${UI_ICONS.settings(16)}</strong><div style="min-width:0;flex:1"><div class="url-banner-title">Cookies requeridas</div><div class="url-banner-sub">Configura el navegador en Configuración.</div></div><button class="btn btn-ghost" type="button" data-view-go="config">Configurar</button></div>` : ""}
    ${_musicAuthBanner()}
    <div id="local-radio-root">${localRadioSectionHtml()}</div>

    <div class="section-hdr" style="margin-top:8px">
      <span class="section-title">Mis Playlists ${state.musicPlaylistsLastSync ? `<span class="meta" style="font-size:10px;margin-left:6px">· ${escapeHtml(state.musicPlaylistsLastSync)}</span>` : ""}</span>
      <button class="btn btn-ghost btn-sm" type="button" id="refreshMusicPlaylists">Actualizar</button>
    </div>
    ${hasCookies ? syncNotice("musicPlaylists") : ""}
    ${state.musicPlaylists.length
      ? `<div class="collection-grid" style="margin-bottom:28px">
          ${state.musicPlaylists.map((p) => `
            <div style="position:relative">
              <button class="collection-card" type="button" data-music-playlist="${escapeHtml(p.url)}" data-music-playlist-title="${escapeHtml(p.title)}" style="width:100%">
                ${playlistThumbHtml(p, "playlist-thumb-wrap--sm")}
                <strong>${escapeHtml(p.title)}</strong>
                <small>${p.count ? `${escapeHtml(p.count)} canciones` : "Playlist"}</small>
              </button>
              <button class="btn btn-ghost playlist-card-dl" type="button"
                data-download-playlist-url="${escapeHtml(p.url)}"
                data-download-playlist-title="${escapeHtml(p.title)}"
                data-download-playlist-count="${escapeHtml(p.count || "")}"
                title="Descargar playlist">${PLAYER_ICONS.download(14)}</button>
            </div>`).join("")}
         </div>`
      : hasCookies ? `<div style="margin-bottom:28px">${empty("Sin playlists", "Playzi las cargará automáticamente cuando el sync termine.")}</div>` : ""}

    <div class="section-hdr" style="margin-top:8px">
      <span class="section-title">YT Music — Recomendadas ${state.musicRecomLastSync ? `<span class="meta" style="font-size:10px;margin-left:6px">· ${escapeHtml(state.musicRecomLastSync)}</span>` : ""}</span>
      <button class="btn btn-primary btn-sm" type="button" id="refreshMusicRecom">Actualizar</button>
    </div>
    ${hasCookies && !expired ? syncNotice("musicRecommendations") : ""}
    ${!expired && musicMixes.length ? `
      <div class="section-hdr" style="margin-top:4px;margin-bottom:12px">
        <span class="section-title">Mixes y playlists para ti</span>
        <span class="meta">${musicMixes.length} mixes</span>
      </div>
      <div class="grid" style="margin-bottom:28px">${musicMixes.map(videoCard).join("")}</div>
    ` : ""}
    ${expired
      ? `<div style="margin-bottom:32px">${empty("Contenido no personalizado", "Inicia sesión arriba para cargar tus recomendaciones reales.")}</div>`
      : musicTracks.length
      ? `<div class="grid" style="margin-bottom:32px">${musicTracks.map(videoCard).join("")}</div>`
      : (!musicMixes.length && hasCookies) ? `<div style="margin-bottom:32px">${
          state.musicRecomLastSync
            ? empty("Sin recomendaciones", "El sync no devolvió contenido. Intenta de nuevo con Actualizar.")
            : empty("Recomendaciones no cargadas", "Haz clic en Actualizar para cargar tu feed de YouTube Music.")
        }</div>` : ""}

    <div class="section-hdr" style="margin-top:8px">
      <span class="section-title">Biblioteca local</span>
      <span class="meta">${local.length} audios</span>
    </div>
    ${local.length ? `<div class="grid">${local.map(libraryCard).join("")}</div>` : empty("Sin música guardada", "Descarga como Audio para llenar esta sección.")}
  `;
  refreshLocalRadio();
}

export function renderDownloads() {
  const activeCount = state.downloads.filter((d) => !["done", "error", "cancelled"].includes(d.status)).length;
  const finishedCount = state.downloads.length - activeCount;

  // Group downloads by batchId while preserving display order.
  const entries = [];
  const batchMap = new Map();
  for (const item of state.downloads) {
    if (item.batchId) {
      let group = batchMap.get(item.batchId);
      if (!group) {
        group = { batchId: item.batchId, title: item.batchTitle || item.collection || "Playlist", items: [] };
        batchMap.set(item.batchId, group);
        entries.push({ type: "batch", group });
      }
      group.items.push(item);
    } else {
      entries.push({ type: "single", item });
    }
  }

  const bodyHtml = entries.map((entry) => {
    if (entry.type === "single") return downloadItem(entry.item);
    const { batchId, title, items } = entry.group;
    const total = items.length;
    const done = items.filter((i) => i.status === "done").length;
    const failed = items.filter((i) => i.status === "error").length;
    const cancelled = items.filter((i) => i.status === "cancelled").length;
    const active = total - done - failed - cancelled;
    const avgPct = total
      ? Math.round(items.reduce((acc, i) => acc + (i.status === "done" ? 100 : Number(i.progress || 0)), 0) / total)
      : 0;
    const statusParts = [`${done}/${total} completadas`];
    if (active > 0) statusParts.push(`${active} en curso`);
    if (failed > 0) statusParts.push(`${failed} con error`);
    if (cancelled > 0) statusParts.push(`${cancelled} canceladas`);

    return `
      <details class="dl-batch" ${active > 0 ? "open" : ""}>
        <summary class="dl-batch-summary">
          <div class="dl-batch-hdr">
            <div class="dl-info">
              <div class="dl-batch-title">♫ ${escapeHtml(title)}</div>
              <div class="dl-batch-meta">${escapeHtml(statusParts.join(" · "))}</div>
            </div>
            <div style="display:flex;align-items:center;gap:8px;flex-shrink:0">
              <span class="dl-status">${avgPct}%</span>
              ${active > 0 ? `<button class="btn btn-ghost" type="button" data-cancel-batch="${escapeHtml(batchId)}" style="padding:4px 9px;font-size:11.5px">Cancelar lote</button>` : ""}
            </div>
          </div>
          <div class="track"><div class="fill" style="width:${avgPct}%"></div></div>
        </summary>
        <div class="dl-batch-list">
          ${items.map(downloadItem).join("")}
        </div>
      </details>
    `;
  }).join("");

  $("#view-downloads").innerHTML = `
    <div class="section-hdr">
      <span class="section-title">Descargas</span>
      <div style="display:flex;gap:8px;align-items:center;flex-wrap:wrap">
        <span class="meta">${state.downloads.length} tareas${activeCount ? ` · ${activeCount} activas` : ""}</span>
        <button class="btn btn-subtle btn-sm" type="button" data-open-download-folders="1">Carpetas</button>
        ${finishedCount > 0 ? `<button class="btn btn-ghost btn-sm" type="button" data-clear-downloads>Limpiar terminadas</button>` : ""}
      </div>
    </div>
    ${state.downloads.length ? bodyHtml : empty("Sin descargas", "Inicia una descarga desde Buscar, Para ti, YT Music o Playlists.")}
  `;
}

export function playlistGrid(playlists) {
  return `
    <div class="collection-grid">
      ${playlists.map((pl) => `
        <div style="position:relative">
          <button class="collection-card" type="button" data-playlist-id="${escapeHtml(pl.id)}" style="width:100%">
            ${playlistThumbHtml(pl, "playlist-thumb-wrap--md")}
            <strong>${escapeHtml(pl.name)}</strong>
            <small>${Number(pl.itemCount || pl.items?.length || 0)} items · ${escapeHtml(sourceLabel(pl.source || "playzi"))}${pl.importMode === "linked" ? " · vinculada" : ""}</small>
          </button>
          ${pl.importMode === "linked" ? `<button class="btn btn-ghost" type="button" data-sync-playlist="${escapeHtml(pl.id)}" style="position:absolute;top:8px;left:8px;padding:3px 7px;font-size:11px" title="Sincronizar">Sync</button>` : ""}
          <button class="btn btn-ghost" type="button" data-download-playlist-id="${escapeHtml(pl.id)}" style="position:absolute;top:8px;right:38px;padding:3px 7px;font-size:11px" title="Descargar playlist">⬇</button>
          <button class="btn btn-danger" type="button" data-delete-playlist="${escapeHtml(pl.id)}" style="position:absolute;top:8px;right:8px;padding:3px 7px;font-size:11px" title="Eliminar playlist">✕</button>
        </div>`).join("")}
      ${playlists.length === 0 ? `<p class="meta" style="padding:8px 0">Sin playlists. Crea una, importa una o usa "+ Lista" en cualquier video.</p>` : ""}
    </div>
  `;
}

export function renderCollections() {
  $("#view-collections").innerHTML = `
    <div class="section-hdr">
      <span class="section-title">Playlists</span>
      <div style="display:flex;gap:8px;align-items:center">
        <span class="meta">${state.playlists.length} playlists</span>
        <button class="btn btn-ghost" type="button" data-open-universal-import title="Importar desde .m3u, .m3u8, JSON, texto o URL pública">Importar .m3u / Lista</button>
        <button class="btn btn-primary" type="button" data-open-import-playlist>Importar YouTube</button>
      </div>
    </div>
    <form class="inline-form" id="playlistForm">
      <input class="form-input" name="name" placeholder="Nueva playlist..." required>
      <button class="btn btn-primary" type="submit">Crear</button>
    </form>
    ${playlistGrid(state.playlists)}
    <hr style="margin:24px 0; border-color: var(--br)">
    <div class="section-hdr"><span class="section-title">Colecciones (descargados)</span><span class="meta">${state.collections.length} colecciones</span></div>
    <form class="inline-form" id="collectionForm">
      <input class="form-input" name="name" placeholder="Nueva colección" required>
      <button class="btn btn-primary" type="submit">Crear</button>
    </form>
    <div class="collection-grid">
      ${state.collections.map((c) => `
        <div style="position:relative">
          <button class="collection-card" type="button" data-collection="${escapeHtml(c.name)}" style="width:100%">
            <span>▥</span>
            <strong>${escapeHtml(c.name)}</strong>
            <small>${Number(c.count || 0)} archivos</small>
          </button>
          <button class="btn btn-danger" type="button" data-delete-collection="${escapeHtml(c.id)}" style="position:absolute;top:8px;right:8px;padding:3px 7px;font-size:11px" title="Eliminar colección">✕</button>
        </div>`).join("")}
    </div>
  `;
}

export function historyCard(item) {
  const url = item.url || item.target || "";
  const isRemoteUrl = /^https?:\/\//i.test(item.url || "");
  const canPlay = Boolean(url);
  const thumb = item.thumbnail || deriveThumbnail(url);
  const emptyIco = item.source === "music" || item.kind === "audio" ? PLAYER_ICONS.musicNote(20) : PLAYER_ICONS.play(16);
  return `
    <div class="hist-item hist-item--rich">
      ${thumb ? `<img class="mini-thumb" ${thumbAttrs(thumb)}>` : `<div class="mini-thumb mini-thumb--empty">${emptyIco}</div>`}
      <div class="hist-info">
        <div class="hist-title">${escapeHtml(item.title || item.target || item.url || "Sin titulo")}</div>
        <div class="meta">
          <span class="tag">${escapeHtml(actionLabel(item.action || item.kind || "evento"))}</span>
          <span class="tag tag-muted">${escapeHtml(sourceLabel(item.source || ""))}</span>
          ${escapeHtml(item.channel || item.player || "")} ${escapeHtml(item.date || item.createdAt || "")}
        </div>
      </div>
      <div class="hist-actions">
        ${canPlay ? `<button class="btn btn-primary btn-with-ico" type="button" data-history-play="${escapeHtml(url)}" data-history-id="${escapeHtml(item.id || "")}" data-history-title="${escapeHtml(item.title || "")}">${PLAYER_ICONS.play(14)}<span>Reproducir</span></button>` : ""}
        ${isRemoteUrl ? `<button class="btn btn-ghost" type="button" data-download-history="audio" data-history-id="${escapeHtml(item.id)}">Audio</button>` : ""}
        ${isRemoteUrl ? `<button class="btn btn-ghost" type="button" data-add-history-playlist="${escapeHtml(item.id)}">+ Lista</button>` : ""}
        ${isRemoteUrl ? `<a class="btn btn-ghost" href="${escapeHtml(item.url)}" target="_blank" rel="noopener noreferrer">Abrir</a>` : ""}
        <button class="btn btn-danger" type="button" data-delete-history="${escapeHtml(item.id)}">Eliminar</button>
      </div>
    </div>
  `;
}

export function renderHistory() {
  const deduped = dedupeHistoryItems(state.history);
  const visible = deduped.slice(0, runtime._historyLimit);
  const hasMore = deduped.length > runtime._historyLimit;
  $("#view-history").innerHTML = `
    <div class="section-hdr"><span class="section-title">Historial</span><span class="meta">${deduped.length} eventos</span></div>
    <div class="history-list">
      ${visible.length ? visible.map(historyCard).join("") : empty("Sin historial", "Las descargas y reproducciones aparecerán aquí.")}
    </div>
    ${hasMore ? `<div style="text-align:center;padding:16px 0"><button class="btn btn-ghost" type="button" data-action="history-load-more">Ver más (${deduped.length - runtime._historyLimit} restantes)</button></div>` : ""}
  `;
}

function _formatUpdateStatusHtml() {
  if (!IS_TAURI) return "";
  const u = state.updateStatus || {};
  const curVer = u.currentVersion ? `v${escapeHtml(u.currentVersion)}` : "Desconocida";
  const latestVer = u.latestVersion ? `v${escapeHtml(u.latestVersion)}` : "";
  const checking = u.status === "checking";
  const inProgress = u.status === "downloading" || u.status === "installing";
  const available = u.status === "available";
  let msg = "Revisión automática al iniciar.";
  if (checking) msg = "Buscando nuevas versiones...";
  else if (u.status === "up-to-date") msg = `Estás al día (${curVer}).`;
  else if (available) msg = `Versión ${latestVer} disponible.`;
  else if (u.status === "downloading") msg = `Descargando ${latestVer} (${Math.round(u.progress || 0)}%)...`;
  else if (u.status === "installing") msg = `Instalando ${latestVer}... Se reiniciará automáticamente.`;
  else if (u.status === "error") msg = `Error: ${escapeHtml(u.error || "desconocido")}`;

  const progressBar = u.status === "downloading" ? `
    <div class="config-update-progress">
      <div style="width:${Math.min(100, Math.max(0, Number(u.progress || 0)))}%"></div>
    </div>` : "";

  const actionBtn = available
    ? `<button type="button" class="btn btn-primary btn-sm" data-action="open-update-modal">Ver actualización</button>`
    : inProgress
      ? `<button type="button" class="btn btn-primary btn-sm" data-action="open-update-modal">Ver progreso</button>`
      : `<button type="button" class="btn btn-primary btn-sm" data-action="check-app-updates" ${checking ? "disabled" : ""}>
          ${checking ? "Buscando..." : "Buscar actualizaciones"}
        </button>`;

  return `
    <div class="config-panel config-update-bar">
      <div class="config-update-row">
        <div class="config-update-info">
          <span class="config-update-ver">Playzi ${curVer}</span>
          <span class="config-update-msg">${msg}</span>
        </div>
        ${actionBtn}
      </div>
      ${progressBar}
    </div>
  `;
}

export async function checkForAppUpdates() {
  if (!IS_TAURI) return;
  syncToolbarUpdateButton({ ...(state.updateStatus || {}), status: "checking" });
  try {
    const status = await api.post("/api/update/check", { autoInstall: false });
    state.updateStatus = status;
    syncToolbarUpdateButton(status);
    syncUpdateModal(status);
    if (state.view === "config") renderConfig();
  } catch (err) {
    syncToolbarUpdateButton(state.updateStatus);
    toast(err?.message || String(err));
  }
}

function _formatBytes(bytes) {
  const n = Number(bytes) || 0;
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  if (n < 1024 * 1024 * 1024) return `${(n / (1024 * 1024)).toFixed(1)} MB`;
  return `${(n / (1024 * 1024 * 1024)).toFixed(2)} GB`;
}

export async function refreshStorageStats(silent = false) {
  try {
    state.storageStats = await api.get("/api/storage/stats");
    if (state.view === "config") _renderStoragePanelBody();
  } catch (err) {
    if (!silent) toast(err.message);
  }
}

function _storagePanelBodyHtml() {
  const s = state.storageStats;
  if (!s) {
    return `<div class="meta">Calculando uso de almacenamiento...</div>`;
  }
  const total = Math.max(1, Number(s.totalBytes) || 1);
  const row = (label, bucket, clearTarget) => {
    const bytes = Number(bucket?.bytes) || 0;
    const files = Number(bucket?.files) || 0;
    const pct = Math.min(100, Math.round((bytes / total) * 100));
    return `
      <div class="storage-row">
        <div class="storage-row-hdr">
          <span><strong>${escapeHtml(label)}</strong> <span class="meta">(${files} arch.)</span></span>
          <div style="display:flex;align-items:center;gap:8px">
            <span class="meta">${_formatBytes(bytes)}</span>
            ${clearTarget ? `<button class="btn btn-ghost btn-sm" type="button" data-storage-clear="${clearTarget}" ${bytes === 0 ? "disabled" : ""}>Limpiar</button>` : ""}
          </div>
        </div>
        <div class="storage-bar"><div class="storage-bar-fill" style="width:${pct}%"></div></div>
      </div>`;
  };
  return `
    <div class="storage-grid">
      ${row("Descargas (Biblioteca)", s.downloads, null)}
      ${row("Miniaturas en caché", s.thumbs, "thumbs")}
      ${row("Caché de reproducción y letras", s.cache, "cache")}
      ${row("Logs del reproductor", s.logs, "logs")}
    </div>
    <div style="display:flex;align-items:center;justify-content:space-between;gap:10px;margin-top:12px;flex-wrap:wrap">
      <span class="meta">Total ocupado: <strong>${_formatBytes(s.totalBytes)}</strong></span>
      <div style="display:flex;gap:8px">
        <button class="btn btn-ghost btn-sm" type="button" data-storage-refresh="1">Actualizar</button>
        <button class="btn btn-ghost btn-sm" type="button" data-storage-clear="all_temp">Limpiar toda la caché</button>
      </div>
    </div>`;
}

function _renderStoragePanelBody() {
  const el = $("#storagePanelBody");
  if (el) el.innerHTML = _storagePanelBodyHtml();
  const badge = $("#storageTotalBadge");
  if (badge && state.storageStats) {
    badge.textContent = _formatBytes(state.storageStats.totalBytes);
  }
}

function _segmentedSelectHtml({ name, id, value, options, ariaLabel, extraAttrs = "" }) {
  const groupKey = id || name;
  return `
    <div class="pz-seg-wrap">
      <select class="pz-sr-select"${name ? ` name="${escapeHtml(name)}"` : ""}${id ? ` id="${escapeHtml(id)}"` : ""}${extraAttrs ? ` ${extraAttrs}` : ""} tabindex="-1" aria-hidden="true">
        ${options.map(([val, lbl]) => `<option value="${escapeHtml(val)}" ${String(value) === String(val) ? "selected" : ""}>${escapeHtml(lbl)}</option>`).join("")}
      </select>
      <div class="pz-segmented" role="radiogroup" aria-label="${escapeHtml(ariaLabel || "")}" data-seg-group="${escapeHtml(groupKey)}">
        ${options.map(([val, lbl]) => {
          const active = String(value) === String(val);
          return `<button type="button" class="pz-seg-btn${active ? " is-active" : ""}" data-seg-for="${escapeHtml(groupKey)}" data-seg-value="${escapeHtml(val)}" aria-pressed="${active ? "true" : "false"}">${escapeHtml(lbl)}</button>`;
        }).join("")}
      </div>
    </div>
  `;
}

export function renderConfig() {
  const c = state.config || {};
  const playbackQuality = c.playbackQuality || "best";
  const queuePrefetchCount = Number.isFinite(Number(c.queuePrefetchCount)) ? Number(c.queuePrefetchCount) : 1;
  const queuePrefetchDelaySecs = Number.isFinite(Number(c.queuePrefetchDelaySecs)) ? Number(c.queuePrefetchDelaySecs) : 30;
  const curColor = document.documentElement.dataset.color || "pink";
  const updateCardHtml = _formatUpdateStatusHtml();
  const validTabs = ["appearance", "playback", "content", "integrations", "system"];
  const activeTab = validTabs.includes(state.configTab) ? state.configTab : "appearance";
  const tabs = [
    ["appearance", UI_ICONS.palette(16), "Apariencia y Compañera"],
    ["playback", UI_ICONS.equalizer(16), "Reproducción y Audio"],
    ["content", UI_ICONS.filter(16), "Contenido y Filtros"],
    ["integrations", UI_ICONS.plug(16), "Integraciones y Remoto"],
    ["system", UI_ICONS.sliders(16), "Sistema y Diagnóstico"],
  ];
  const discordPillHtml = (() => {
    const d = state.discord || {};
    if (c.discordEnabled === false) return `<span class="party-pill">Desactivado</span>`;
    if (d.connected) {
      const label = d.globalName || d.username || "Conectado";
      return `<span class="party-pill party-pill--ok">${escapeHtml(label)}</span>`;
    }
    if (d.configured === false) return `<span class="party-pill party-pill--warn">No disponible</span>`;
    return `<span class="party-pill party-pill--warn">Desconectado</span>`;
  })();
  const storageTotalText = state.storageStats ? _formatBytes(state.storageStats.totalBytes) : "Calculando...";
  const comp = state.companion || {};
  const cs = comp.settings || {};
  const activePackId = cs.activePackId || "default";
  const packs = Array.isArray(comp.packs) && comp.packs.length
    ? comp.packs
    : [{ id: "default", name: "Playzi Clásica", author: "Playzi", version: "1.0.0", builtin: true, previewFile: "preview.png" }];
  const maxFps = Number(cs.maxFps || 0);
  const cooldownMs = Number(cs.reactionCooldownMs || 1500);
  const companionPanelHtml = `
    <section class="config-panel companion-v2-panel" id="companionV2Panel">
      <div class="config-card-hdr">
        <span class="section-title">Compañera interactiva</span>
        <div style="display:flex;gap:8px;flex-wrap:wrap">
          ${IS_TAURI ? `<button type="button" class="btn btn-subtle btn-sm" data-companion-toggle="1">Ventana flotante</button>` : ""}
          <label class="btn btn-subtle btn-sm" style="cursor:pointer">
            Importar paquete (.zip)
            <input type="file" id="companionPackImportInput" accept=".zip" hidden>
          </label>
          <button type="button" class="btn btn-subtle btn-sm" data-companion-restore="1"${activePackId === "default" ? " disabled" : ""}>Restaurar predeterminada</button>
        </div>
      </div>
      <div class="companion-pack-grid">
        ${packs.map((p) => {
          const isActive = p.id === activePackId;
          const prevSrc = p.id === "default"
            ? `${companionPackBaseUrl("default")}${p.previewFile && p.previewFile !== "layers/04_head_base.png" ? p.previewFile : "preview.png"}`
            : p.previewFile
              ? `${companionPackBaseUrl(p.id)}${p.previewFile}`
              : _DEFAULT_LOGO_URL;
          return `
            <div class="companion-pack-card${isActive ? " is-active" : ""}">
              <div class="companion-pack-thumb">
                ${prevSrc ? `<img src="${escapeHtml(prevSrc)}" alt="${escapeHtml(p.name)}" loading="lazy" data-hide-on-error="1">` : `<span>✦</span>`}
              </div>
              <div class="companion-pack-meta">
                <div class="companion-pack-name">${escapeHtml(p.name)}${isActive ? ` <span class="badge">Activa</span>` : ""}</div>
                <div class="companion-pack-sub">${escapeHtml(p.author || "Comunidad")} · v${escapeHtml(p.version || "1.0.0")}</div>
                <div class="companion-pack-actions">
                  <button type="button" class="btn btn-sm ${isActive ? "btn-primary companion-pack-btn--active" : "btn-subtle"}" data-companion-select="${escapeHtml(p.id)}"${isActive ? " disabled" : ""}>${isActive ? "En uso" : "Usar"}</button>
                  <button type="button" class="btn btn-subtle btn-sm" data-companion-export="${escapeHtml(p.id)}">Exportar</button>
                  ${!p.builtin ? `<button type="button" class="btn btn-subtle btn-sm" data-companion-delete="${escapeHtml(p.id)}">Eliminar</button>` : ""}
                </div>
              </div>
            </div>
          `;
        }).join("")}
      </div>
      <div class="companion-controls-row">
        <label class="config-toggle">
          <input type="checkbox" id="companionReducedMotionToggle" ${cs.reducedMotion ? "checked" : ""}>
          <div>
            <div class="config-toggle-title">Movimiento reducido</div>
            <div class="config-toggle-sub">Suaviza rebotes y reacciones.</div>
          </div>
        </label>
        <label class="config-toggle">
          <input type="checkbox" id="companionReactionsToggle" ${cs.reactionsEnabled !== false ? "checked" : ""}>
          <div>
            <div class="config-toggle-title">Reacciones automáticas</div>
            <div class="config-toggle-sub">Reacciona a play, pausa, favoritos y fin de cola.</div>
          </div>
        </label>
        <div class="companion-select-field">
          <span class="config-sub-label">Límite de FPS</span>
          ${_segmentedSelectHtml({
            id: "companionMaxFpsSelect",
            value: maxFps,
            options: [[0, "Automático"], [15, "15 FPS"], [30, "30 FPS"], [60, "60 FPS"]],
            ariaLabel: "Límite de FPS de la compañera",
          })}
        </div>
        <div class="companion-select-field">
          <span class="config-sub-label">Cooldown reacciones</span>
          ${_segmentedSelectHtml({
            id: "companionCooldownSelect",
            value: cooldownMs,
            options: [[500, "0.5 s"], [1000, "1 s"], [1500, "1.5 s"], [3000, "3 s"], [5000, "5 s"]],
            ariaLabel: "Cooldown de reacciones de la compañera",
          })}
        </div>
      </div>
    </section>`;

  $("#view-config").innerHTML = `
    <div class="config-layout">
      ${updateCardHtml}

      <nav class="config-tabs" role="tablist" aria-label="Secciones de configuración">
        ${tabs.map(([id, icon, label]) => `
          <button type="button" role="tab" class="config-tab-btn${activeTab === id ? " is-active" : ""}" data-config-tab="${id}" aria-selected="${activeTab === id}" aria-controls="config-panel-${id}">
            ${icon}<span>${escapeHtml(label)}</span>
          </button>`).join("")}
      </nav>

      <form class="config-tabs-form" id="configForm">
        <div class="config-tab-panel${activeTab === "appearance" ? " is-active" : ""}" id="config-panel-appearance" data-config-panel="appearance" role="tabpanel">
          <div class="config-panel">
            <div class="config-card-hdr"><span class="section-title">Apariencia</span></div>
            <div class="config-appearance-row">
              <div>
                <div class="config-sub-label">Tema</div>
                <div style="display:flex;gap:8px">
                  <button type="button" class="btn btn-sm ${state.theme === "dark" ? "btn-primary" : "btn-subtle"}" data-set-theme="dark" style="gap:6px">${MOON_SVG} Oscuro</button>
                  <button type="button" class="btn btn-sm ${state.theme === "light" ? "btn-primary" : "btn-subtle"}" data-set-theme="light" style="gap:6px">${SUN_SVG} Claro</button>
                </div>
              </div>
              <div>
                <div class="config-sub-label">Color de acento</div>
                <div style="display:flex;gap:12px;flex-wrap:wrap">
                  ${COLOR_PRESETS.map(([id, label]) => `
                    <div style="display:flex;flex-direction:column;align-items:center;gap:4px">
                      <button type="button" class="color-dot${curColor === id ? " active" : ""}" data-color-preset="${id}" style="width:30px;height:30px"></button>
                      <span style="font-size:10.5px;color:var(--tx2)">${label}</span>
                    </div>`).join("")}
                </div>
              </div>
              <label class="config-toggle mascot-config-toggle">
                <input type="checkbox" id="mascotActiveToggle" ${isMascotEnabled() ? "checked" : ""}>
                <div>
                  <div class="config-toggle-title">Compañera activa</div>
                  <div class="config-toggle-sub">Avatar reactivo según lo que reproduces.</div>
                </div>
              </label>
            </div>
          </div>

          ${companionPanelHtml}
        </div>

        <div class="config-tab-panel${activeTab === "playback" ? " is-active" : ""}" id="config-panel-playback" data-config-panel="playback" role="tabpanel">
          <div class="config-panel">
            <div class="config-card-hdr"><span class="section-title">Reproducción y calidad</span></div>
            <div class="edit-config">
              <label>Calidad reproducción
                <select class="form-input pz-select" name="playbackQuality">
                  ${["auto", "best", "2160p", "1440p", "1080p", "720p", "480p", "360p"].map((q) => `<option value="${q}" ${playbackQuality === q ? "selected" : ""}>${q === "auto" ? "Auto (tamaño del video)" : q === "best" ? "Máxima" : q}</option>`).join("")}
                </select>
              </label>
              <div class="config-field">
                <span class="config-sub-label">Formato audio</span>
                ${_segmentedSelectHtml({
                  name: "audioFormat",
                  id: "configAudioFormat",
                  value: c.audioFormat || "opus",
                  options: [["opus", "OPUS"], ["mp3", "MP3"], ["m4a", "M4A"]],
                  ariaLabel: "Formato de audio",
                })}
              </div>
              <div class="config-field">
                <span class="config-sub-label">Reproductor externo</span>
                ${_segmentedSelectHtml({
                  name: "defaultPlayer",
                  id: "configDefaultPlayer",
                  value: c.defaultPlayer || "mpv",
                  options: [["mpv", "mpv"], ["vlc", "VLC"]],
                  ariaLabel: "Reproductor externo",
                })}
              </div>
              <label>Navegador para cookies
                <select class="form-input pz-select" name="cookiesBrowser">
                  ${["", "playzi", "dia", "zen", "firefox", "chrome", "edge", "brave", "chromium", "opera", "opera-gx", "vivaldi"].map((b) => {
                    const labels = {
                      "": "Ninguno",
                      playzi: "Predeterminado (automático)",
                      dia: "Dia",
                      zen: "Zen Browser",
                      firefox: "Firefox",
                      chrome: "Chrome",
                      edge: "Edge",
                      brave: "Brave",
                      chromium: "Chromium",
                      opera: "Opera",
                      "opera-gx": "Opera GX",
                      vivaldi: "Vivaldi",
                    };
                    return `<option value="${b}" ${(c.cookiesBrowser || "") === b ? "selected" : ""}>${labels[b] || b}</option>`;
                  }).join("")}
                </select>
              </label>
            </div>

            <div style="margin-top:14px;display:flex;align-items:center;gap:12px;flex-wrap:wrap">
              <label style="display:flex;align-items:center;gap:8px;font-size:12.5px">
                <span>Crossfade música (seg.):</span>
                <input class="form-input" name="crossfadeSecs" type="number" min="0" max="12" value="${escapeHtml(c.crossfadeSecs ?? 0)}" style="width:70px">
              </label>
              <button class="btn btn-subtle btn-sm btn-with-ico" type="button" data-eq-open="1">${UI_ICONS.equalizer(15)}<span>Abrir Ecualizador (10 bandas)</span></button>
            </div>
          </div>

          <div class="config-panel" id="configDownloadsFoldersPanel">
            <div class="config-card-hdr"><span class="section-title">Descargas y carpetas</span></div>
            <div class="config-folder-list">
              <div class="config-folder-item">
                <span class="config-sub-label">Carpeta de vídeos</span>
                <div class="config-folder-row">
                  <input class="form-input" id="configVideoDownloadDir" name="videoDownloadDir" value="${escapeHtml(c.videoDownloadDir || "")}" placeholder="${escapeHtml(c.mediaRoot ? `${c.mediaRoot}\\Videos` : "Predeterminada (MEDIA_ROOT/Videos)")}">
                  <div class="config-folder-actions">
                    ${IS_TAURI ? `<button class="btn btn-subtle btn-sm" type="button" data-pick-folder="videoDownloadDir">Elegir...</button>` : ""}
                    ${IS_TAURI ? `<button class="btn btn-ghost btn-sm" type="button" data-reveal-folder="videoDownloadDir">Abrir</button>` : ""}
                    <button class="btn btn-ghost btn-sm" type="button" data-reset-folder="videoDownloadDir" title="Usar MEDIA_ROOT/Videos">Restablecer</button>
                  </div>
                </div>
              </div>
              <div class="config-folder-item">
                <span class="config-sub-label">Carpeta de música y audio</span>
                <div class="config-folder-row">
                  <input class="form-input" id="configAudioDownloadDir" name="audioDownloadDir" value="${escapeHtml(c.audioDownloadDir || "")}" placeholder="${escapeHtml(c.mediaRoot ? `${c.mediaRoot}\\Musica` : "Predeterminada (MEDIA_ROOT/Musica)")}">
                  <div class="config-folder-actions">
                    ${IS_TAURI ? `<button class="btn btn-subtle btn-sm" type="button" data-pick-folder="audioDownloadDir">Elegir...</button>` : ""}
                    ${IS_TAURI ? `<button class="btn btn-ghost btn-sm" type="button" data-reveal-folder="audioDownloadDir">Abrir</button>` : ""}
                    <button class="btn btn-ghost btn-sm" type="button" data-reset-folder="audioDownloadDir" title="Usar MEDIA_ROOT/Musica">Restablecer</button>
                  </div>
                </div>
              </div>
              <label class="config-toggle" style="margin-top:4px">
                <input type="checkbox" name="downloadOrganizeByFolder" ${c.downloadOrganizeByFolder !== false ? "checked" : ""}>
                <div>
                  <div class="config-toggle-title">Organizar en subcarpetas por canal o colección</div>
                  <div class="config-toggle-sub">Desactívalo para guardar todas las descargas directamente en su carpeta raíz.</div>
                </div>
              </label>
              <div class="config-field-hint">Por defecto se usan <code>MEDIA_ROOT/Videos</code> y <code>MEDIA_ROOT/Musica</code>. Pulsa <strong>Guardar</strong> para aplicar cambios manuales.</div>
            </div>
          </div>

          <div class="config-panel">
            <div class="config-card-hdr"><span class="section-title">Perfil visual y efectos</span></div>
            <div class="config-seg-row" style="margin-bottom:14px">
              <div>
                <div class="config-toggle-title">Perfil de calidad visual</div>
                <div class="config-toggle-sub">Ligero apaga ambiente, desenfoque, animaciones y compañera; Equilibrado usa 30 FPS adaptativos; Alto activa 60 FPS y todos los efectos.</div>
              </div>
              ${_segmentedSelectHtml({
                name: "performanceProfile",
                id: "configPerfProfile",
                value: c.performanceProfile || "balanced",
                options: [["quality", "Alto"], ["balanced", "Equilibrado"], ["lite", "Ligero"], ["custom", "Personalizado"]],
                ariaLabel: "Perfil de calidad visual",
              })}
            </div>
            <div class="config-toggles-grid">
              <label class="config-toggle">
                <input type="checkbox" name="volumeNormalization" ${c.volumeNormalization !== false ? "checked" : ""}>
                <div>
                  <div class="config-toggle-title">Normalizar volumen</div>
                  <div class="config-toggle-sub">Nivela pistas fuertes (-14 LUFS).</div>
                </div>
              </label>
              <label class="config-toggle">
                <input type="checkbox" name="showShorts" ${c.showShorts ? "checked" : ""}>
                <div>
                  <div class="config-toggle-title">Mostrar YouTube Shorts</div>
                  <div class="config-toggle-sub">Muestra la sección de Shorts en inicio.</div>
                </div>
              </label>
              <label class="config-toggle">
                <input type="checkbox" name="ambientLightEnabled" data-visual-toggle="1" ${c.ambientLightEnabled !== false ? "checked" : ""}>
                <div>
                  <div class="config-toggle-title">Modo Ambiente</div>
                  <div class="config-toggle-sub">Fondo difuminado reactivo a la carátula o video actual.</div>
                </div>
              </label>
              <label class="config-toggle">
                <input type="checkbox" name="dynamicAmbientLight" data-visual-toggle="1" ${c.dynamicAmbientLight ? "checked" : ""}>
                <div>
                  <div class="config-toggle-title">Modo Ambiente dinámico (video)</div>
                  <div class="config-toggle-sub">Resplandor en vivo (5 fps, usa algo de CPU).</div>
                </div>
              </label>
              <label class="config-toggle">
                <input type="checkbox" name="uiAnimationsEnabled" data-visual-toggle="1" ${c.uiAnimationsEnabled !== false ? "checked" : ""}>
                <div>
                  <div class="config-toggle-title">Animaciones y desenfoque UI</div>
                  <div class="config-toggle-sub">Transiciones suaves y efectos translúcidos (backdrop-filter).</div>
                </div>
              </label>
              <label class="config-toggle">
                <input type="checkbox" name="dynamicAlbumTheme" data-visual-toggle="1" ${c.dynamicAlbumTheme !== false ? "checked" : ""}>
                <div>
                  <div class="config-toggle-title">Tema dinámico por carátula</div>
                  <div class="config-toggle-sub">Adapta el color de acento automáticamente al álbum actual.</div>
                </div>
              </label>
            </div>
          </div>

          <details class="config-panel config-collapsible" open>
            <summary class="config-card-hdr config-collapsible-hdr">
              <span class="section-title">SponsorBlock (YouTube)</span>
              <div class="config-collapsible-meta">
                <span class="party-pill${c.sponsorblockEnabled !== false ? " party-pill--ok" : ""}">${c.sponsorblockEnabled !== false ? "Activo" : "Inactivo"}</span>
                <span class="config-collapsible-chevron" aria-hidden="true">${UI_ICONS.chevronDown(16)}</span>
              </div>
            </summary>
            <div class="config-collapsible-body">
              <label class="config-toggle" style="margin-bottom:10px">
                <input type="checkbox" name="sponsorblockEnabled" ${c.sponsorblockEnabled !== false ? "checked" : ""}>
                <div>
                  <div class="config-toggle-title">Saltar segmentos automáticamente</div>
                  <div class="config-toggle-sub">Omite patrocinios, intros y outros (con Deshacer).</div>
                </div>
              </label>
              <div class="sb-cats-grid">
                ${[
                  ["sponsor", "Patrocinios"],
                  ["selfpromo", "Autopromoción"],
                  ["interaction", "Recordatorios"],
                  ["intro", "Intros"],
                  ["outro", "Outros"],
                  ["music_offtopic", "Sin música"],
                ].map(([cat, label]) => {
                  const activeCats = Array.isArray(c.sponsorblockCategories) ? c.sponsorblockCategories : ["sponsor", "selfpromo", "interaction", "intro", "outro", "music_offtopic"];
                  return `<label class="sb-cat-chip"><input type="checkbox" name="sbCat" value="${cat}" ${activeCats.includes(cat) ? "checked" : ""}><span>${label}</span></label>`;
                }).join("")}
              </div>
            </div>
          </details>

          <details class="config-panel config-collapsible">
            <summary class="config-card-hdr config-collapsible-hdr">
              <span class="section-title">Caché de cola</span>
              <div class="config-collapsible-meta">
                <span class="party-pill">${queuePrefetchCount > 0 ? `${queuePrefetchCount} sig.` : "Desactivado"}</span>
                <span class="config-collapsible-chevron" aria-hidden="true">${UI_ICONS.chevronDown(16)}</span>
              </div>
            </summary>
            <div class="config-collapsible-body">
              <div class="edit-config">
                <label>Videos a cachear
                  <input class="form-input" name="queuePrefetchCount" type="number" min="0" max="10" value="${escapeHtml(queuePrefetchCount)}">
                </label>
                <label>Inicio de caché (seg.)
                  <input class="form-input" name="queuePrefetchDelaySecs" type="number" min="0" max="600" value="${escapeHtml(queuePrefetchDelaySecs)}">
                </label>
              </div>
              <div class="config-field-hint">
                Precarga los próximos elementos en cola (0 para desactivar).
              </div>
            </div>
          </details>
        </div>

        <div class="config-tab-panel${activeTab === "content" ? " is-active" : ""}" id="config-panel-content" data-config-panel="content" role="tabpanel">
          ${contentSettings()}
        </div>

        <div class="config-tab-panel${activeTab === "integrations" ? " is-active" : ""}" id="config-panel-integrations" data-config-panel="integrations" role="tabpanel">
          <details class="config-panel config-collapsible" open>
            <summary class="config-card-hdr config-collapsible-hdr">
              <span class="section-title">Integración con Discord</span>
              <div class="config-collapsible-meta">
                ${discordPillHtml}
                <span class="config-collapsible-chevron" aria-hidden="true">${UI_ICONS.chevronDown(16)}</span>
              </div>
            </summary>
            <div class="config-collapsible-body">
              ${state.discord?.lastError && c.discordEnabled ? `<div class="muted" style="font-size:.78rem;color:#fbbf24;margin-bottom:8px">${escapeHtml(state.discord.lastError)}</div>` : ""}
              <div style="display:flex;flex-direction:column;gap:8px">
                <label class="config-toggle">
                  <input type="checkbox" name="discordEnabled" ${c.discordEnabled !== false ? "checked" : ""}>
                  <div>
                    <div class="config-toggle-title">Rich Presence de Discord</div>
                    <div class="config-toggle-sub">Muestra tu actividad e invitaciones en Discord.</div>
                  </div>
                </label>
                <label class="config-toggle">
                  <input type="checkbox" name="discordShowMedia" ${c.discordShowMedia !== false ? "checked" : ""}>
                  <div>
                    <div class="config-toggle-title">Mostrar reproducción en perfil</div>
                    <div class="config-toggle-sub">Título, artista, miniatura y progreso.</div>
                  </div>
                </label>
                <label class="config-toggle">
                  <input type="checkbox" name="discordShowParty" ${c.discordShowParty !== false ? "checked" : ""}>
                  <div>
                    <div class="config-toggle-title">Sala activa e invitaciones</div>
                    <div class="config-toggle-sub">Permite invitar y recibir solicitudes de unión.</div>
                  </div>
                </label>
              </div>
              <div style="margin-top:10px;display:flex;justify-content:flex-end">
                <button class="btn btn-subtle btn-sm" type="button" data-discord-reconnect="1">Reconectar Discord</button>
              </div>
            </div>
          </details>

          <details class="config-panel config-collapsible" id="localServerConfigPanel">
            <summary class="config-card-hdr config-collapsible-hdr">
              <span class="section-title">Control Remoto &amp; OBS</span>
              <div class="config-collapsible-meta">
                ${_localServerStatusPillHtml()}
                <span class="config-collapsible-chevron" aria-hidden="true">${UI_ICONS.chevronDown(16)}</span>
              </div>
            </summary>
            <div class="config-collapsible-body">
              <div style="display:flex;flex-direction:column;gap:8px;margin-bottom:10px">
                <label class="config-toggle">
                  <input type="checkbox" name="localServerEnabled" ${c.localServerEnabled ? "checked" : ""}>
                  <div>
                    <div class="config-toggle-title">Activar Servidor Local (OBS &amp; Remoto)</div>
                    <div class="config-toggle-sub">Expone /obs/overlay, /obs/mascot y /api/now-playing en 127.0.0.1.</div>
                  </div>
                </label>
                <label class="config-toggle">
                  <input type="checkbox" name="localServerLanEnabled" ${c.localServerLanEnabled ? "checked" : ""}>
                  <div>
                    <div class="config-toggle-title">Permitir Control Remoto en red local (LAN)</div>
                    <div class="config-toggle-sub">Abre 0.0.0.0 protegido por PIN de 6 dígitos para controlar desde el móvil.</div>
                  </div>
                </label>
                <label class="config-toggle">
                  <input type="checkbox" name="localServerDiscoveryEnabled" ${c.localServerDiscoveryEnabled ? "checked" : ""}>
                  <div>
                    <div class="config-toggle-title">Descubrimiento automático en red local (opcional)</div>
                    <div class="config-toggle-sub">Desactivado por defecto. Anuncia únicamente nombre y puerto en LAN (sin PIN ni tokens).</div>
                  </div>
                </label>
                <div class="edit-config" style="margin-top:2px">
                  <label>Puerto del servidor local
                    <input class="form-input" name="localServerPort" type="number" min="1024" max="65535" value="${escapeHtml(c.localServerPort || 38421)}">
                  </label>
                </div>
              </div>
              <div id="localServerInfoBody">${_localServerInfoBodyHtml()}</div>
            </div>
          </details>

          <details class="config-panel config-collapsible">
            <summary class="config-card-hdr config-collapsible-hdr">
              <span class="section-title">Scrobbling &amp; Auto-Cache Offline</span>
              <div class="config-collapsible-meta">
                <span class="party-pill">${c.scrobblingEnabled ? "Activo" : "Inactivo"}</span>
                <span class="config-collapsible-chevron" aria-hidden="true">${UI_ICONS.chevronDown(16)}</span>
              </div>
            </summary>
            <div class="config-collapsible-body" style="display:flex;flex-direction:column;gap:10px">
              <label class="config-toggle">
                <input type="checkbox" name="scrobblingEnabled" ${c.scrobblingEnabled ? "checked" : ""}>
                <div>
                  <div class="config-toggle-title">Activar Scrobbling automático</div>
                  <div class="config-toggle-sub">Envía tus reproducciones a ListenBrainz / Last.fm.</div>
                </div>
              </label>
              <label class="form-field">
                <span>ListenBrainz User Token</span>
                <input class="form-input" type="password" name="listenbrainzToken" value="${escapeHtml(c.listenbrainzToken || "")}" placeholder="Token personal de listenbrainz.org/settings">
              </label>
              <div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(180px,1fr));gap:8px">
                <label class="form-field">
                  <span>Last.fm API Key</span>
                  <input class="form-input" type="text" name="lastfmApiKey" value="${escapeHtml(c.lastfmApiKey || "")}" placeholder="API Key">
                </label>
                <label class="form-field">
                  <span>Last.fm API Secret</span>
                  <input class="form-input" type="password" name="lastfmApiSecret" value="${escapeHtml(c.lastfmApiSecret || "")}" placeholder="API Secret">
                </label>
                <label class="form-field">
                  <span>Last.fm Session Key</span>
                  <input class="form-input" type="password" name="lastfmSessionKey" value="${escapeHtml(c.lastfmSessionKey || "")}" placeholder="Session Key (sk)">
                </label>
              </div>
              <div style="display:flex;gap:8px;align-items:center;flex-wrap:wrap">
                <button type="button" class="btn btn-subtle btn-sm" data-scrobble-flush>↻ Enviar cola offline pendiente</button>
                <span class="meta">Los scrobbles fallidos se guardan en SQLite y se reintentan automáticamente.</span>
              </div>
              <hr style="border:none;border-top:1px solid var(--border);margin:4px 0">
              <label class="form-field">
                <span>Presupuesto máximo de Auto-Cache Offline (MB)</span>
                <input class="form-input" type="number" min="256" max="102400" step="256" name="offlineCacheMaxMb" value="${Number(c.offlineCacheMaxMb || 2048)}">
              </label>
            </div>
          </details>
        </div>

        <div class="config-tab-panel${activeTab === "system" ? " is-active" : ""}" id="config-panel-system" data-config-panel="system" role="tabpanel">
          <div class="config-panel">
            <div class="config-card-hdr"><span class="section-title">Bandeja y sistema</span></div>
            <div class="config-toggles-grid" style="margin-bottom:14px">
              <label class="config-toggle">
                <input type="checkbox" name="minimizeToTray" ${c.minimizeToTray ? "checked" : ""}>
                <div>
                  <div class="config-toggle-title">Minimizar a la bandeja</div>
                  <div class="config-toggle-sub">Sigue reproduciendo al cerrar la ventana.</div>
                </div>
              </label>
              <label class="config-toggle">
                <input type="checkbox" name="autoAudioOnlyInTray" ${c.autoAudioOnlyInTray ? "checked" : ""}>
                <div>
                  <div class="config-toggle-title">Solo audio automático en bandeja</div>
                  <div class="config-toggle-sub">Cambia a solo audio tras 10 s oculto (excluye PiP, directos y Party).</div>
                </div>
              </label>
              <label class="config-toggle">
                <input type="checkbox" name="globalShortcutsEnabled" ${c.globalShortcutsEnabled !== false ? "checked" : ""}>
                <div>
                  <div class="config-toggle-title">Atajos globales</div>
                  <div class="config-toggle-sub">Ctrl+Alt+Espacio / ← / → en segundo plano.</div>
                </div>
              </label>
              <label class="config-toggle">
                <input type="checkbox" name="hardwareAcceleration" ${c.hardwareAcceleration !== false ? "checked" : ""}>
                <div>
                  <div class="config-toggle-title">Aceleración GPU</div>
                  <div class="config-toggle-sub">Prioriza GPU (D3D11). Requiere reiniciar.</div>
                </div>
              </label>
            </div>
            <div class="config-seg-row">
              <div>
                <div class="config-toggle-title">WebView2 en bandeja</div>
                <div class="config-toggle-sub">Con una pista abierta o en carga, Playzi solo se oculta. En reposo, suspender reduce el consumo y destruir libera la ventana hasta que vuelvas.</div>
              </div>
              ${_segmentedSelectHtml({
                name: "trayWebviewMode",
                id: "configTrayWebviewMode",
                value: c.trayWebviewMode || "suspend",
                options: [["suspend", "Suspender"], ["destroy", "Destruir"], ["hide", "Solo ocultar"]],
                ariaLabel: "Modo de WebView2 en bandeja",
              })}
            </div>
          </div>

          <details class="config-panel config-collapsible">
            <summary class="config-card-hdr config-collapsible-hdr">
              <span class="section-title">Rutas y opciones avanzadas</span>
              <span class="config-collapsible-chevron" aria-hidden="true">${UI_ICONS.chevronDown(16)}</span>
            </summary>
            <div class="config-collapsible-body">
              <div class="edit-config">
                <label>MEDIA_ROOT<input class="form-input" name="mediaRoot" value="${escapeHtml(c.mediaRoot || "")}"></label>
                <label>Límite búsqueda<input class="form-input" name="searchLimit" type="number" min="1" max="50" value="${escapeHtml(c.searchLimit || 12)}"></label>
                <label>Ruta mpv<input class="form-input" name="mpvPath" value="${escapeHtml(c.players?.mpv || "")}"></label>
                <label>Ruta VLC<input class="form-input" name="vlcPath" value="${escapeHtml(c.players?.vlc || "")}"></label>
                <label>Ruta ffmpeg<input class="form-input" name="ffmpegPath" value="${escapeHtml(c.ffmpeg || "")}"></label>
                <label>Archivo cookies.txt (alternativo)
                  <input class="form-input" name="cookiesFile" value="${escapeHtml(c.cookiesFile || "")}" placeholder="C:\\ruta\\cookies.txt">
                </label>
              </div>
            </div>
          </details>

          <details class="config-panel config-collapsible">
            <summary class="config-card-hdr config-collapsible-hdr">
              <span class="section-title">Almacenamiento y caché</span>
              <div class="config-collapsible-meta">
                <span class="party-pill" id="storageTotalBadge">${escapeHtml(storageTotalText)}</span>
                <span class="config-collapsible-chevron" aria-hidden="true">${UI_ICONS.chevronDown(16)}</span>
              </div>
            </summary>
            <div class="config-collapsible-body">
              <div id="storagePanelBody">${_storagePanelBodyHtml()}</div>
            </div>
          </details>

          <details class="config-panel config-collapsible" open>
            <summary class="config-card-hdr config-collapsible-hdr">
              <span class="section-title">Ayuda y diagnóstico</span>
              <div class="config-collapsible-meta">
                <span class="party-pill">Bajo demanda</span>
                <span class="config-collapsible-chevron" aria-hidden="true">${UI_ICONS.chevronDown(16)}</span>
              </div>
            </summary>
            <div class="config-collapsible-body">
              <p class="donate-panel-copy">Inspecciona el motor efectivo, tiempos de carga, continuidad y recursos por proceso, o copia un informe depurado sin datos privados.</p>
              <div class="donate-panel-actions">
                <button type="button" class="btn btn-primary btn-sm" data-diagnostics-open="1">Abrir panel de diagnóstico</button>
                <span class="meta">También disponible en Ctrl+K</span>
              </div>
            </div>
          </details>

          <details class="config-panel config-collapsible donate-panel">
            <summary class="config-card-hdr config-collapsible-hdr">
              <span class="section-title">Apoyar a Playzi</span>
              <div class="config-collapsible-meta">
                <span class="party-pill">Ko-fi</span>
                <span class="config-collapsible-chevron" aria-hidden="true">${UI_ICONS.chevronDown(16)}</span>
              </div>
            </summary>
            <div class="config-collapsible-body">
              <p class="donate-panel-copy">Playzi es gratuito y de código abierto. Puedes apoyar su desarrollo en Ko-fi.</p>
              <div class="donate-panel-actions">
                <button type="button" class="btn btn-primary btn-sm btn-donate" data-external-url="https://ko-fi.com/clarexhareki">♥ Apoyar en Ko-fi</button>
                <span class="meta">ko-fi.com/clarexhareki</span>
              </div>
            </div>
          </details>
        </div>

        <div class="config-save-bar">
          <span class="meta">Los cambios de Apariencia y Compañera se aplican al instante.</span>
          <button class="btn btn-primary" type="submit">Guardar configuración</button>
        </div>
      </form>
    </div>
  `;
  if (!state.storageStats) {
    refreshStorageStats(true);
  }
}

// ── Watch view ────────────────────────────────────────────────────────────────

export function videoCard(item) {
  const id = escapeHtml(item.feedId || item.id || item.url);
  const isPlaylist = _isRecommendedMix(item);
  const isArtist = item.resultType === "artist";
  const isAlbum = item.resultType === "album";
  const channelName = item.sourceChannelName
    || (item.sourceChannelId ? state.channels.find((c) => c.id === item.sourceChannelId)?.name : null)
    || (item.channel !== "YouTube" ? item.channel : null)
    || item.channel || "";

  let channelBtn = "";
  if (item.sourceChannelId) {
    channelBtn = `<button class="btn btn-ghost" type="button" data-view-channel="${escapeHtml(item.sourceChannelId)}">Ver canal</button>`;
  } else if (item.channelUrl) {
    channelBtn = `<button class="btn btn-ghost" type="button" data-add-channel="${escapeHtml(item.channelUrl)}" data-add-channel-name="${escapeHtml(channelName)}" title="Suscribirse al canal">＋ Canal</button>`;
  }

  const resolvedChannelUrl = _resolveItemChannelUrl(item);
  const channelNameHtml = _renderChannelMetaHtml(channelName, resolvedChannelUrl, !isPlaylist);

  const isShort = _isShort(item);
  const watchedPct = _getWatchedPercent(item);
  return `
    <article class="card${isShort ? " card--short" : ""}">
      <div class="thumb">
        ${item.thumbnail ? `<img ${thumbAttrs(item.thumbnail)}>` : ""}
        ${item.membersOnly ? `<span class="badge-members" title="Video exclusivo para miembros del canal">★ Solo miembros</span>` : ""}
        ${watchedPct >= 80 ? `<span class="badge-watched" title="Ya viste este video">Visto</span>` : ""}
        <span class="duration">${escapeHtml(item.durationText || (isShort ? "Short" : "--:--"))}</span>
        ${watchedPct > 0 ? `<div class="thumb-watched-bar" title="${watchedPct}% visto"><span class="thumb-watched-fill" style="width:${watchedPct}%"></span></div>` : ""}
      </div>
      <div class="card-body">
        <div class="card-title">${escapeHtml(item.title)}</div>
        <div class="meta"><span class="tag ${isShort ? "tag-short" : "tag-muted"}">${escapeHtml(isShort ? "Short" : sourceLabel(item.source || (String(item.url || "").includes("music.youtube.com") ? "music" : "youtube")))}</span> ${item.membersOnly ? `<span class="tag tag-members" title="Requiere membresía activa del canal en YouTube">Solo miembros</span> ` : ""}${channelNameHtml}${item.viewCount ? ` · ${Number(item.viewCount).toLocaleString()} vistas` : ""}</div>
      </div>
      <div class="card-actions">
        ${(!isArtist && !isAlbum) ? `<button class="btn btn-primary" type="button" data-play-default data-id="${id}">▶ Reproducir</button>` : ""}
        ${(isAlbum && item.url) ? `<button class="btn btn-primary" type="button" data-album-play="${escapeHtml(item.url)}">▶ Reproducir</button>` : ""}
        ${isArtist ? `<button class="btn btn-ghost" type="button" data-open-artist="${escapeHtml(item.id || "")}" data-open-artist-name="${escapeHtml(item.title || "")}">Ver artista</button>` : ""}
        ${isPlaylist ? `<button class="btn btn-ghost" type="button" data-import-result-playlist="${escapeHtml(item.url || "")}">Importar</button>` : ""}
        ${isPlaylist ? `<button class="btn btn-ghost" type="button" data-download-playlist-url="${escapeHtml(item.url || "")}" data-download-playlist-title="${escapeHtml(item.title || "")}" data-download-playlist-mix="${_isMixUrlOrItem(item) ? "1" : ""}">Descargar</button>` : ""}
        ${(!isPlaylist && !isArtist && !isAlbum) ? `<button class="btn btn-ghost" type="button" data-download="video" data-id="${id}">Descargar</button>` : ""}
        ${(!isPlaylist && !isArtist && !isAlbum) ? `<button class="btn btn-ghost" type="button" data-download="audio" data-id="${id}">Audio</button>` : ""}
        ${(!isArtist && !isAlbum) ? `<button class="btn btn-ghost" type="button" data-add-to-queue data-id="${id}" title="Añadir al final de la cola">+ Cola</button>` : ""}
        ${(!isArtist && !isAlbum) ? `<button class="btn btn-ghost" type="button"
          data-add-to-playlist="${escapeHtml(item.url || item.feedId || '')}"
          data-playlist-title="${escapeHtml(item.title || '')}"
          data-playlist-thumb="${escapeHtml(item.thumbnail || '')}"
          data-playlist-channel="${escapeHtml(typeof channelName === 'string' ? channelName : '')}"
          data-playlist-duration="${escapeHtml(item.durationText || '')}">+ Lista</button>` : ""}
        ${channelBtn}
        ${channelId(item) && ["home","recom","search","shorts"].includes(state.view) ? `<details><summary>Más</summary><button type="button" class="btn btn-ghost" data-content="hide" data-channel="${escapeHtml(channelId(item))}">Ocultar canal de recomendaciones</button></details>` : ""}
      </div>
    </article>
  `;
}

function resultLabel(item) {
  if (item.source === "music") {
    return ({
      track: "YT Music - Cancion",
      video: "YT Music - Video",
      artist: "YT Music - Artista",
      playlist: "YT Music - Playlist",
      album: "YT Music - Album",
    }[item.resultType] || "YT Music");
  }
  return sourceLabel(item.source || (String(item.url || "").includes("music.youtube.com") ? "music" : "youtube"));
}

export function libraryCard(item) {
  const missing = item.fileExists === false;
  return `
    <article class="card${missing ? " card--missing" : ""}">
      <div class="thumb">
        ${item.thumbnail ? `<img ${thumbAttrs(item.thumbnail)}>` : ""}
        ${missing ? `<span class="library-missing-badge">No encontrado</span>` : ""}
        <span class="duration">${escapeHtml(item.durationText || item.format || "")}</span>
      </div>
      <div class="card-body">
        <div class="card-title">${escapeHtml(item.title)}</div>
        <div class="meta">
          <span class="tag">${escapeHtml(item.format || item.kind)}</span>
          ${escapeHtml(missing ? "Archivo eliminado" : (item.size || ""))}
          ${item.collection ? ` · ${escapeHtml(item.collection)}` : ""}
        </div>
      </div>
      <div class="card-actions library-card-actions">
        <button class="btn btn-primary btn-sm" type="button" data-local-play-default data-library-id="${escapeHtml(item.id)}" data-path="${escapeHtml(item.path)}"${missing ? " disabled" : ""}>▶ Reproducir</button>
        ${IS_TAURI ? `<button class="btn btn-ghost btn-sm" type="button" data-reveal-path="${escapeHtml(item.path)}" title="Mostrar en carpeta"${missing ? " disabled" : ""}>Carpeta</button>` : ""}
        <button class="btn btn-danger btn-sm" type="button" data-delete-library="${escapeHtml(item.id)}" title="Eliminar de la biblioteca">Eliminar</button>
      </div>
    </article>
  `;
}

function downloadItem(item) {
  const done = item.status === "done";
  const failed = item.status === "error";
  const cancelled = item.status === "cancelled";
  const active = ["queued", "starting", "downloading", "processing"].includes(item.status);
  const statusLabel = done ? "Listo" : failed ? "Error" : cancelled ? "Cancelado" : escapeHtml(item.status || "queued");
  const membersErr = failed && _isMembersOnlyError(item.error);
  return `
    <div class="dl-item">
      <div class="dl-header">
        ${item.thumbnail ? `<img class="mini-thumb" ${thumbAttrs(item.thumbnail)}>` : `<div class="mini-thumb"></div>`}
        <div class="dl-info">
          <div class="dl-title">${escapeHtml(item.title)}</div>
          <div class="meta">${escapeHtml(item.kind)}${item.quality ? ` · ${escapeHtml(item.quality)}` : (item.audioFormat ? ` · ${escapeHtml(String(item.audioFormat).toUpperCase())}` : "")} · ${escapeHtml(item.channel || "")}</div>
        </div>
        <div class="dl-status">${statusLabel}</div>
      </div>
      <div class="track"><div class="fill" style="width:${Number(item.progress || 0)}%"></div></div>
      <div class="prog-labels"><span>${Math.round(item.progress || 0)}%</span><span>${escapeHtml(item.speed || "")} ${escapeHtml(item.eta || "")}</span></div>
      ${failed ? (membersErr ? `<div style="margin-top:6px;display:flex;align-items:center;gap:8px;flex-wrap:wrap;font-size:12px"><span class="tag tag-members">★ Solo miembros</span><span>Este video es exclusivo para miembros del canal.</span></div>` : `<div class="error-text">${escapeHtml(item.error)}</div>`) : ""}
      <div style="display:flex;gap:7px;margin-top:8px;flex-wrap:wrap">
        ${active ? `<button class="btn btn-ghost btn-sm" type="button" data-cancel-download="${escapeHtml(item.id)}">Cancelar</button>` : ""}
        ${done && item.path ? `<button class="btn btn-primary btn-sm" type="button" data-local-play-default data-library-id="${escapeHtml(item.id)}" data-path="${escapeHtml(item.path)}">▶ Reproducir</button>` : ""}
        ${done && item.path && IS_TAURI ? `<button class="btn btn-ghost btn-sm" type="button" data-reveal-path="${escapeHtml(item.path)}">Abrir carpeta</button>` : ""}
        ${(failed || cancelled) ? `<button class="btn btn-subtle btn-sm" type="button" data-retry-download="${escapeHtml(item.id)}">↻ Reintentar</button>` : ""}
        ${(done || failed || cancelled) ? `<button class="btn btn-danger btn-sm" type="button" data-delete-download="${escapeHtml(item.id)}">Eliminar</button>` : ""}
      </div>
    </div>
  `;
}

export function _renderPlaylistDetail(plId) {
  const pl = state.playlists.find((p) => p.id === plId);
  if (!pl) { renderCollections(); return; }
  if (state.view !== "collections") setView("collections");
  const root = $("#view-collections");
  root.innerHTML = `
    <div class="section-hdr">
      <span class="section-title">▶ ${escapeHtml(pl.name)}</span>
      <div style="display:flex;gap:8px;align-items:center;flex-wrap:wrap">
        <button class="btn btn-ghost" type="button" data-rename-playlist="${escapeHtml(pl.id)}" title="Cambiar nombre">✎ Renombrar</button>
        <button class="btn btn-ghost" type="button" data-add-song-to-playlist="${escapeHtml(pl.id)}">＋ Agregar</button>
        ${pl.importMode === "linked" ? `<button class="btn btn-ghost" type="button" data-sync-playlist="${escapeHtml(pl.id)}">↺ Sync</button>` : ""}
        <button class="btn ${pl.offlineSync ? "btn-primary" : "btn-ghost"}" type="button" data-toggle-playlist-offline="${escapeHtml(pl.id)}" data-offline-enabled="${pl.offlineSync ? "1" : "0"}" title="Mantener esta playlist descargada automáticamente respetando el límite de disco">
          ${pl.offlineSync ? "✓ Auto-Cache Offline" : "○ Auto-Cache Offline"}
        </button>
        <button class="btn btn-ghost" type="button" data-download-playlist-id="${escapeHtml(pl.id)}" title="Descargar todas las canciones">⬇ Descargar</button>
        <button class="btn btn-primary" type="button" data-play-playlist-id="${escapeHtml(pl.id)}">▶ Reproducir todo</button>
        <button class="btn btn-ghost" type="button" data-action="render-collections">← Volver</button>
      </div>
    </div>
    ${pl.items?.length ? `
      <p class="meta" style="padding:4px 0 10px;font-size:11px">Arrastra ⠿ para reordenar · ${pl.items.length} canciones</p>
      <div class="playlist-item-list" id="plDetailList">
        ${pl.items.map((item, idx) => `
          <div class="queue-item pl-draggable" draggable="true" data-drag-idx="${idx}" data-drag-pl="${escapeHtml(plId)}">
            <span class="drag-handle" title="Arrastrar para reordenar">⠿</span>
            <span class="queue-idx">${idx + 1}</span>
            ${item.thumbnail ? `<img class="queue-thumb" src="${escapeHtml(thumbSrc(item.thumbnail))}" alt="" loading="lazy">` : `<div class="queue-thumb"></div>`}
            <div class="queue-info">
              <div class="queue-title">${escapeHtml(item.title || item.url)}</div>
              <div class="queue-meta">${escapeHtml(item.channel || "")}${item.durationText ? ` · ${escapeHtml(item.durationText)}` : ""}</div>
            </div>
            <button class="btn btn-ghost" type="button" style="padding:3px 8px;font-size:11px;flex-shrink:0"
              data-remove-from-playlist="${escapeHtml(plId)}"
              data-remove-item-url="${escapeHtml(item.url || '')}">✕</button>
          </div>
        `).join("")}
      </div>
    ` : `<p class="meta" style="padding:12px 0">Playlist vacía. Usa ＋ Agregar para añadir canciones.</p>`}
  `;
  _bindPlaylistDnD(plId);
}

function _bindPlaylistDnD(plId) {
  const list = document.getElementById("plDetailList");
  if (!list) return;
  list.querySelectorAll(".pl-draggable").forEach((row) => {
    row.addEventListener("dragstart", (ev) => {
      _dragSrc = Number(row.dataset.dragIdx);
      ev.dataTransfer.effectAllowed = "move";
      row.classList.add("dragging");
    });
    row.addEventListener("dragend", () => {
      row.classList.remove("dragging");
      list.querySelectorAll(".drag-over").forEach((el) => el.classList.remove("drag-over"));
    });
    row.addEventListener("dragover", (ev) => {
      ev.preventDefault();
      ev.dataTransfer.dropEffect = "move";
      list.querySelectorAll(".drag-over").forEach((el) => el.classList.remove("drag-over"));
      if (_dragSrc !== null && Number(row.dataset.dragIdx) !== _dragSrc) row.classList.add("drag-over");
    });
    row.addEventListener("dragleave", () => row.classList.remove("drag-over"));
    row.addEventListener("drop", async (ev) => {
      ev.preventDefault();
      row.classList.remove("drag-over");
      const destIdx = Number(row.dataset.dragIdx);
      if (_dragSrc === null || _dragSrc === destIdx) { _dragSrc = null; return; }
      const pl = state.playlists.find((p) => p.id === plId);
      if (!pl) { _dragSrc = null; return; }
      const items = [...pl.items];
      const [moved] = items.splice(_dragSrc, 1);
      items.splice(destIdx, 0, moved);
      pl.items = items;
      _dragSrc = null;
      _renderPlaylistDetail(plId);
      try {
        await api.post(`/api/playlists/${plId}/items/reorder`, { urls: items.map((i) => i.url) });
        await refreshSection("playlists", "/api/playlists");
        _renderPlaylistDetail(plId);
      } catch (err) {
        toast(err.message);
      }
    });
  });
}

function _localServerStatusPillHtml() {
  const ls = state.localServer;
  if (ls?.running) {
    const clients = Number(ls.connectedClients || 0);
    const label = clients > 0 ? `Activo · ${clients} cliente${clients === 1 ? "" : "s"}` : "Activo";
    return `<span class="party-pill party-pill--ok" id="localServerStatusPill">${escapeHtml(label)}</span>`;
  }
  return `<span class="party-pill" id="localServerStatusPill">Inactivo</span>`;
}

function _localServerInfoBodyHtml() {
  const ls = state.localServer;
  if (!ls) {
    return `<div class="config-field-hint">Guarda la configuración para iniciar el servidor local.</div>`;
  }
  const errHtml = ls.lastError
    ? `<div class="muted" style="font-size:.78rem;color:#fbbf24;margin-bottom:8px">${escapeHtml(ls.lastError)}</div>`
    : "";
  if (!ls.running) {
    return `${errHtml}<div class="config-field-hint">Apagado por defecto. Actívalo y pulsa Guardar cambios para exponer OBS Overlay y Control Remoto.</div>`;
  }
  const qrSvg = ls.remoteUrl ? renderQrSvg(ls.remoteUrl, 152) : "";
  const urlRow = (label, url) => `
    <div style="display:flex;align-items:center;gap:6px;margin-top:6px">
      <div style="min-width:0;flex:1">
        <div style="font-size:11px;color:var(--tx2);font-weight:600">${escapeHtml(label)}</div>
        <div style="font-size:11.5px;font-family:monospace;color:var(--tx);white-space:nowrap;overflow:hidden;text-overflow:ellipsis" title="${escapeHtml(url)}">${escapeHtml(url)}</div>
      </div>
      <button class="btn btn-ghost btn-sm" type="button" data-copy-text="${escapeHtml(url)}">Copiar</button>
    </div>`;
  return `
    ${errHtml}
    <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;padding:8px 10px;border-radius:10px;background:var(--bg2);border:1px solid var(--bd);margin-bottom:8px">
      <div>
        <div style="font-size:11px;color:var(--tx2)">PIN de seguridad (6 dígitos)</div>
        <div style="font-size:16px;font-weight:700;letter-spacing:3px;font-variant-numeric:tabular-nums">${escapeHtml(ls.pin || "------")}</div>
      </div>
      <button class="btn btn-ghost btn-sm" type="button" data-local-server-regen-pin="1">Regenerar PIN</button>
    </div>
    ${urlRow("OBS Browser Source — Now Playing", ls.obsOverlayUrl || "")}
    ${urlRow("OBS Browser Source — Mascot Rig", ls.obsMascotUrl || "")}
    ${urlRow("API JSON (Tuna / Bots)", ls.nowPlayingUrl || "")}
    ${urlRow(ls.lanEnabled ? "Control Remoto LAN (con PIN)" : "Control Remoto Local (solo este PC)", ls.remoteUrl || "")}
    ${qrSvg ? `
      <div style="margin-top:12px;display:flex;align-items:center;gap:12px;padding:10px;border-radius:12px;background:var(--bg2);border:1px solid var(--bd)">
        <div style="flex-shrink:0;border-radius:8px;overflow:hidden;line-height:0">${qrSvg}</div>
        <div style="font-size:12px;color:var(--tx2);line-height:1.4">
          <div style="font-weight:600;color:var(--tx);margin-bottom:4px">Escanea con tu móvil</div>
          <div>${ls.lanEnabled
            ? `Conéctate a la misma red Wi-Fi (${escapeHtml(ls.lanIp || "LAN")}) y escanea el QR para abrir el control remoto autenticado.`
            : "Activa «Permitir Control Remoto en red local (LAN)» y guarda para escanear desde otro dispositivo."}</div>
        </div>
      </div>` : ""}
    ${_connectV2PanelHtml(ls)}
  `;
}

function _connectV2PanelHtml(ls) {
  const pending = Array.isArray(state.localServerPendingPairings) ? state.localServerPendingPairings : [];
  const devices = Array.isArray(state.localServerDevices) ? state.localServerDevices : [];
  const peers = Array.isArray(state.localServerPeers) ? state.localServerPeers : [];

  const pendingHtml = pending.length ? `
    <div style="margin-top:12px;padding:10px;border-radius:10px;background:var(--bg2);border:1px solid var(--accent)">
      <div style="font-size:12px;font-weight:700;margin-bottom:6px">Solicitudes pendientes (${pending.length})</div>
      ${pending.map((p) => `
        <div style="display:flex;flex-wrap:wrap;align-items:center;justify-content:space-between;gap:8px;padding:6px 0;border-top:1px solid var(--bd)">
          <div style="min-width:0;flex:1">
            <div style="font-size:12.5px;font-weight:600">${escapeHtml(p.name || "Dispositivo")}</div>
            <div style="font-size:11px;color:var(--tx2)">${escapeHtml(p.peerIp || "LAN")}</div>
          </div>
          <select class="form-input" style="width:auto;font-size:11.5px;padding:4px 8px" data-connect-pair-role-select="${escapeHtml(p.requestId)}">
            <option value="controller" ${p.requestedRole === "controller" || !p.requestedRole ? "selected" : ""}>Control</option>
            <option value="contributor" ${p.requestedRole === "contributor" ? "selected" : ""}>Colaborador</option>
            <option value="viewer" ${p.requestedRole === "viewer" ? "selected" : ""}>Solo lectura</option>
          </select>
          <button class="btn btn-primary btn-sm" type="button" data-connect-pair-respond="${escapeHtml(p.requestId)}" data-accept="1">Aprobar</button>
          <button class="btn btn-ghost btn-sm" type="button" data-connect-pair-respond="${escapeHtml(p.requestId)}" data-accept="0">Rechazar</button>
        </div>
      `).join("")}
    </div>` : "";

  const devicesHtml = `
    <div style="margin-top:12px;padding:10px;border-radius:10px;background:var(--bg2);border:1px solid var(--bd)">
      <div style="font-size:12px;font-weight:700;margin-bottom:6px">Dispositivos vinculados (${devices.length})</div>
      ${devices.length ? devices.map((d) => {
        const pillClass = d.revoked ? "party-pill" : (d.connected ? "party-pill party-pill--ok" : "party-pill");
        const pillText = d.revoked ? "Revocado" : (d.connected ? "Conectado" : "Vinculado");
        return `
        <div style="display:flex;flex-wrap:wrap;align-items:center;justify-content:space-between;gap:8px;padding:6px 0;border-top:1px solid var(--bd)">
          <div style="min-width:0;flex:1">
            <div style="display:flex;align-items:center;gap:6px">
              <span style="font-size:12.5px;font-weight:600">${escapeHtml(d.name || d.deviceId)}</span>
              <span class="${pillClass}" style="font-size:10px">${escapeHtml(pillText)}</span>
            </div>
            <div style="font-size:11px;color:var(--tx2);font-family:monospace">${escapeHtml(d.deviceId || "")}</div>
          </div>
          <select class="form-input" style="width:auto;font-size:11.5px;padding:4px 8px" data-connect-device-role="${escapeHtml(d.deviceId)}" ${d.revoked ? "disabled" : ""}>
            <option value="controller" ${d.role === "controller" ? "selected" : ""}>Control</option>
            <option value="contributor" ${d.role === "contributor" ? "selected" : ""}>Colaborador</option>
            <option value="viewer" ${d.role === "viewer" ? "selected" : ""}>Solo lectura</option>
          </select>
          ${d.revoked
            ? `<button class="btn btn-ghost btn-sm" type="button" data-connect-device-delete="${escapeHtml(d.deviceId)}">Eliminar</button>`
            : `<button class="btn btn-ghost btn-sm" type="button" data-connect-device-revoke="${escapeHtml(d.deviceId)}">Revocar</button>`}
        </div>`;
      }).join("") : `<div class="config-field-hint">Aún no hay dispositivos vinculados. Escanea el QR para solicitar acceso.</div>`}
    </div>`;

  const discoveryHtml = ls.discoveryEnabled ? `
    <div style="margin-top:10px;padding:10px;border-radius:10px;background:var(--bg2);border:1px solid var(--bd)">
      <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;margin-bottom:6px">
        <div style="font-size:12px;font-weight:700">Equipos descubiertos en LAN</div>
        <button class="btn btn-ghost btn-sm" type="button" data-connect-discovery-scan="1">Buscar equipos en LAN</button>
      </div>
      ${peers.length ? peers.map((peer) => `
        <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;padding:4px 0;font-size:12px">
          <span><strong>${escapeHtml(peer.name || "Playzi")}</strong> · <span style="font-family:monospace;color:var(--tx2)">${escapeHtml(peer.url || "")}</span></span>
          <button class="btn btn-ghost btn-sm" type="button" data-connect-fill-peer="${escapeHtml(peer.url || "")}">Usar</button>
        </div>`).join("") : `<div class="config-field-hint">Sin equipos detectados todavía.</div>`}
    </div>` : "";

  const transferHtml = `
    <div style="margin-top:10px;padding:10px;border-radius:10px;background:var(--bg2);border:1px solid var(--bd)">
      <div style="font-size:12px;font-weight:700;margin-bottom:6px">Continuar aquí desde otro Playzi</div>
      <div style="display:flex;flex-wrap:wrap;gap:6px">
        <input class="form-input" id="connectTransferPeerUrl" placeholder="http://192.168.1.10:38421" style="flex:2;min-width:160px;font-size:12px">
        <input class="form-input" id="connectTransferToken" placeholder="PIN o token" style="flex:1;min-width:110px;font-size:12px" autocomplete="off">
        <button class="btn btn-ghost btn-sm" type="button" data-connect-transfer-pull="1">Continuar aquí</button>
      </div>
    </div>`;

  return `${pendingHtml}${devicesHtml}${discoveryHtml}${transferHtml}`;
}

export function refreshLocalServerConfigPanel() {
  const pill = document.getElementById("localServerStatusPill");
  if (pill) {
    const tmp = document.createElement("div");
    tmp.innerHTML = _localServerStatusPillHtml();
    if (tmp.firstElementChild) pill.replaceWith(tmp.firstElementChild);
  }
  const body = document.getElementById("localServerInfoBody");
  if (body) body.innerHTML = _localServerInfoBodyHtml();
}
