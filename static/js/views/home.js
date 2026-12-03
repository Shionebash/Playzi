import { api } from "../api.js";
import { _hasCookiesConfigured } from "../auth.js";
import { _isWatchedVideo } from "../player/engine.js";
import { $, DEFAULT_MUSIC_SEARCH_LIMIT, state } from "../state.js";
import { setView, syncNotice } from "../theme.js";
import {
  _isRecommendedMix,
  _isShort,
  _matchesQuery,
  _shortsEnabled,
  _uniqueByUrl,
  empty,
  escapeHtml,
  isUrl,
  toast,
} from "../utils.js";
import { historyCard, libraryCard, playlistGrid, videoCard } from "../views/library.js";

export async function doSearch() {
  const q = state.query.trim();
  if (!q) {
    state.results = [];
    if (state.view === "search") renderSearch();
    return;
  }
  if (state.view !== "search") setView("search");
  const isLocalScope = state.searchScope === "local" || state.searchScope === "playlists";
  if (!isLocalScope) renderSearch(true);
  try {
    if (state.offlineMode || state.searchScope === "local") {
      state.results = state.library.filter((item) => _matchesQuery(item, q)).map((item) => ({ ...item, source: "local", url: item.mediaUrl || item.path }));
      renderSearch();
      return;
    }
    if (state.searchScope === "playlists") {
      state.results = state.playlists.filter((pl) => _matchesQuery(pl, q)).map(playlistResultItem);
      renderSearch();
      return;
    }
    const scope = state.searchScope === "all" ? "" : `&scope=${encodeURIComponent(state.searchScope)}`;
    const filter = (state.searchScope === "music" && state.musicSearchFilter)
      ? `&search_filter=${encodeURIComponent(state.musicSearchFilter)}` : "";
    const limit = `&limit=${encodeURIComponent(searchLimitForScope(state.searchScope))}`;
    const data = await api.get(`/api/search?q=${encodeURIComponent(q)}${scope}${filter}${limit}`);
    state.results = data.items || [];
  } catch (err) {
    toast(err.message);
    state.results = [];
  }
  renderSearch();
}

function searchLimitForScope(scope) {
  const configured = Number(state.config?.searchLimit || 0);
  if (scope === "youtube") return configured || 12;
  if (scope === "music") return Math.max(DEFAULT_MUSIC_SEARCH_LIMIT, configured || 0);
  return Math.max(DEFAULT_MUSIC_SEARCH_LIMIT, configured || 0);
}

function playlistResultItem(pl) {
  return {
    id: pl.id,
    url: pl.externalUrl || `playlist:${pl.id}`,
    title: pl.name,
    channel: `${pl.itemCount || pl.items?.length || 0} items`,
    thumbnail: pl.thumbnail || "",
    durationText: pl.importMode === "linked" ? "Vinculada" : "Playlist",
    source: pl.source || "playlist",
    resultType: "playlist",
    playlistId: pl.id,
  };
}

export function renderHome() {
  const recent = state.history.filter((item) => item.url || item.target).slice(0, 8);
  const allMusic = _uniqueByUrl([...(state.musicLibrary?.liked || []), ...state.musicRecommendations]);
  const allVideos = _uniqueByUrl([...state.recommendations, ...state.feed]).filter((item) => !_isShort(item));
  const musicLimit = state.homeExpanded.music ? allMusic.length : 8;
  const videosLimit = state.homeExpanded.videos ? allVideos.length : 8;
  const music = allMusic.slice(0, musicLimit);
  const videos = allVideos.slice(0, videosLimit);
  const imported = state.playlists.filter((pl) => pl.externalUrl || pl.importMode !== "local").slice(0, 6);
  const musicMoreBtn = allMusic.length > 8
    ? `<button class="btn btn-ghost btn-sm" type="button" data-home-expand="music">${state.homeExpanded.music ? "Mostrar menos" : `Mostrar más (${allMusic.length})`}</button>`
    : "";
  const videosMoreBtn = allVideos.length > 8
    ? `<button class="btn btn-ghost btn-sm" type="button" data-home-expand="videos">${state.homeExpanded.videos ? "Mostrar menos" : `Mostrar más (${allVideos.length})`}</button>`
    : "";
  $("#view-home").innerHTML = `
    <div class="home-hero">
      <div>
        <span class="section-title">Playzi</span>
        <h1>YouTube + YouTube Music</h1>
        <p>Un inicio para seguir viendo, escuchar música, importar playlists y manejar tu biblioteca local.</p>
      </div>
      <div class="home-actions">
        <button class="btn btn-primary" type="button" data-view-go="search">Buscar</button>
        <button class="btn btn-ghost" type="button" data-open-import-playlist>Importar playlist</button>
        <button class="btn btn-ghost" type="button" id="refreshMusicLibrary">Sincronizar Music</button>
      </div>
    </div>

    ${recent.length ? homeSection("Continuar", recent.map(historyCard).join("")) : ""}
    ${music.length ? homeSection("Música para ti", `<div class="grid">${music.map(videoCard).join("")}</div>`, musicMoreBtn) : ""}
    ${videos.length ? homeSection("Videos y canales", `<div class="grid">${videos.map(videoCard).join("")}</div>`, videosMoreBtn) : ""}
    ${imported.length ? homeSection("Playlists importadas", playlistGrid(imported)) : ""}
    ${state.library.length ? homeSection("Biblioteca local", `<div class="grid">${state.library.slice(0, 8).map(libraryCard).join("")}</div>`) : ""}
  `;
}

function homeSection(title, body, actionHtml = "") {
  return `
    <section class="home-section">
      <div class="section-hdr"><span class="section-title">${escapeHtml(title)}</span>${actionHtml}</div>
      ${body}
    </section>
  `;
}

export function renderSearch(loading = false) {
  const root = $("#view-search");
  const q = state.query.trim();
  const direct = isUrl(q);
  const visibleResults = (_shortsEnabled() || direct)
    ? state.results
    : state.results.filter((item) => !_isShort(item));
  root.innerHTML = `
    ${direct ? `
      <div class="url-banner">
        <strong>Link</strong>
        <div style="min-width:0;flex:1">
          <div class="url-banner-title">URL de YouTube detectada</div>
          <div class="url-banner-sub">${escapeHtml(q)}</div>
        </div>
        <button class="btn btn-primary" type="button" data-url-play>▶ Reproducir</button>
        <button class="btn btn-ghost" type="button" data-url-download="video">Descargar</button>
        <button class="btn btn-ghost" type="button" data-url-download="audio">Audio</button>
      </div>` : ""}
    <div class="section-hdr">
      <span class="section-title">${q ? `Resultados para "${escapeHtml(q)}"` : "Buscar"}</span>
      <span class="meta">${loading ? "Buscando..." : `${visibleResults.length} resultados`}</span>
    </div>
    <div class="search-scopes">
      ${[
        ["all", "Todo"],
        ["youtube", "YouTube"],
        ["music", "Music"],
        ["local", "Local"],
        ["playlists", "Playlists"],
      ].map(([value, label]) => `<button class="pill ${state.searchScope === value ? "active" : ""}" type="button" data-search-scope="${value}">${label}</button>`).join("")}
    </div>
    ${state.searchScope === "music" ? `
    <div class="search-scopes" style="margin-top:6px">
      ${[
        ["", "Todo"],
        ["songs", "Canciones"],
        ["artists", "Artistas"],
        ["albums", "Álbumes"],
        ["videos", "Videos"],
        ["playlists", "Listas"],
      ].map(([v, l]) => `<button class="pill ${state.musicSearchFilter === v ? "active" : ""}" type="button" data-music-filter="${v}">${l}</button>`).join("")}
    </div>` : ""}
    ${!q ? empty("Busca por texto o pega una URL", "También puedes agregar canales para mejorar tus recomendaciones locales.") : ""}
    ${q && loading ? empty("Consultando YouTube", "yt-dlp está obteniendo metadata.") : ""}
    ${q && !loading && visibleResults.length === 0 ? empty("Sin resultados", "Prueba otra búsqueda o revisa la URL.") : ""}
    ${visibleResults.length ? searchResultsHtml(visibleResults, direct) : ""}
  `;
}

function searchResultsHtml(items, allowDirectShort = false) {
  const shorts = items.filter(_isShort);
  const regular = items.filter((item) => !_isShort(item));
  const showShortsGroup = (_shortsEnabled() || allowDirectShort) && shorts.length > 0;
  const shouldGroup = regular.some((item) => item.source === "music" && ["track", "video", "artist", "playlist", "album"].includes(item.resultType || ""));
  if (!shouldGroup) {
    const regularHtml = regular.length ? `<div class="grid">${regular.map(videoCard).join("")}</div>` : "";
    const shortsHtml = showShortsGroup ? `
      <section class="search-result-group">
        <div class="section-hdr"><span class="section-title">Shorts</span><span class="meta">${shorts.length}</span></div>
        <div class="grid grid-shorts">${shorts.map(videoCard).join("")}</div>
      </section>` : "";
    return regularHtml + shortsHtml;
  }
  const groups = [
    ["Canciones", regular.filter((item) => item.source === "music" && ["track", "video"].includes(item.resultType || ""))],
    ["Artistas", regular.filter((item) => item.source === "music" && item.resultType === "artist")],
    ["Playlists", regular.filter((item) => item.source === "music" && item.resultType === "playlist")],
    ["Albumes", regular.filter((item) => item.source === "music" && item.resultType === "album")],
    ["YouTube", regular.filter((item) => item.source !== "music")],
  ].filter(([, groupItems]) => groupItems.length);
  const regularHtml = groups.map(([title, groupItems]) => `
    <section class="search-result-group">
      <div class="section-hdr"><span class="section-title">${escapeHtml(title)}</span><span class="meta">${groupItems.length}</span></div>
      <div class="grid">${groupItems.map(videoCard).join("")}</div>
    </section>
  `).join("");
  const shortsHtml = showShortsGroup ? `
    <section class="search-result-group">
      <div class="section-hdr"><span class="section-title">Shorts</span><span class="meta">${shorts.length}</span></div>
      <div class="grid grid-shorts">${shorts.map(videoCard).join("")}</div>
    </section>` : "";
  return regularHtml + shortsHtml;
}

export async function _expandRecomSection(kind) {
  if (kind === "mixes") {
    state.recomExpanded.mixes = !state.recomExpanded.mixes;
    renderRecom();
    return;
  }
  const currentlyExpanded = Boolean(state.recomExpanded[kind]);
  if (currentlyExpanded) {
    state.recomExpanded[kind] = false;
    renderRecom();
    return;
  }
  state.recomExpanded[kind] = true;
  state.recomLoadingMore[kind] = true;
  renderRecom();
  try {
    if (kind === "songs") {
      const res = await api.post("/api/music/recommendations/more");
      if (Array.isArray(res?.items) && res.items.length) {
        state.musicRecommendations = res.items;
        if (res.lastSync) state.musicRecomLastSync = res.lastSync;
      }
    } else if (kind === "videos") {
      const res = await api.post("/api/recommendations/more");
      if (Array.isArray(res?.items) && res.items.length) {
        state.recommendations = res.items;
        if (res.lastSync) state.recommendationsLastSync = res.lastSync;
      }
    }
  } catch (err) {
    toast(err?.message || String(err));
  } finally {
    state.recomLoadingMore[kind] = false;
    renderRecom();
  }
}

export function renderRecom() {
  const hasCookies = _hasCookiesConfigured();
  const songsAll = _uniqueByUrl(state.musicRecommendations.filter((item) => !_isRecommendedMix(item)));
  const videosAll = _uniqueByUrl([
    ...state.recommendations.filter((item) => !_isRecommendedMix(item) && !_isShort(item)),
    ...state.feed.filter((item) => !_isShort(item)),
  ]).filter((item) => !_isWatchedVideo(item));
  const mixesAll = _uniqueByUrl([
    ...state.recommendations.filter(_isRecommendedMix),
    ...state.musicRecommendations.filter(_isRecommendedMix),
  ]);

  const INITIAL_LIMIT = 8;
  const songsVisible = state.recomExpanded.songs ? songsAll : songsAll.slice(0, INITIAL_LIMIT);
  const videosVisible = state.recomExpanded.videos ? videosAll : videosAll.slice(0, INITIAL_LIMIT);
  const mixesVisible = state.recomExpanded.mixes ? mixesAll : mixesAll.slice(0, INITIAL_LIMIT);

  const songsMoreLabel = state.recomLoadingMore.songs
    ? "Cargando más..."
    : (state.recomExpanded.songs ? "Mostrar menos" : "Mostrar más");
  const videosMoreLabel = state.recomLoadingMore.videos
    ? "Cargando más..."
    : (state.recomExpanded.videos ? "Mostrar menos" : "Mostrar más");

  $("#view-recom").innerHTML = `
    <div class="section-hdr">
      <span class="section-title">Para ti ${state.recommendationsLastSync ? `<span class="meta" style="font-size:10px;margin-left:8px">· ${escapeHtml(state.recommendationsLastSync)}</span>` : ""}</span>
      <div style="display:flex;gap:8px;align-items:center">
        <button class="btn btn-ghost" type="button" id="refreshAllChannels">Canales</button>
        <button class="btn btn-primary" type="button" id="refreshRecom">Actualizar</button>
      </div>
    </div>
    ${!hasCookies ? `
      <div class="url-banner" style="margin-bottom:20px">
        <strong>⚙</strong>
        <div style="min-width:0;flex:1">
          <div class="url-banner-title">Cookies requeridas</div>
          <div class="url-banner-sub">Ve a Configuración → selecciona tu navegador con sesión de YouTube iniciada.</div>
        </div>
        <button class="btn btn-ghost" type="button" data-view-go="config">Configurar</button>
      </div>` : ""}
    ${hasCookies ? syncNotice("recommendations") : ""}
    ${songsAll.length ? `
      <div class="section-hdr" style="margin-top:4px;margin-bottom:12px">
        <span class="section-title">Canciones para ti <span class="meta" style="font-size:11px;margin-left:6px">${songsAll.length}</span></span>
        <button class="btn btn-ghost btn-sm" type="button" data-recom-expand="songs" ${state.recomLoadingMore.songs ? "disabled" : ""}>${songsMoreLabel}</button>
      </div>
      <div class="grid" style="margin-bottom:28px">${songsVisible.map(videoCard).join("")}</div>
    ` : ""}
    ${videosAll.length ? `
      <div class="section-hdr" style="margin-top:4px;margin-bottom:12px">
        <span class="section-title">Videos para ti <span class="meta" style="font-size:11px;margin-left:6px">${videosAll.length}</span></span>
        <button class="btn btn-ghost btn-sm" type="button" data-recom-expand="videos" ${state.recomLoadingMore.videos ? "disabled" : ""}>${videosMoreLabel}</button>
      </div>
      <div class="grid" style="margin-bottom:28px">${videosVisible.map(videoCard).join("")}</div>
    ` : ""}
    ${mixesAll.length ? `
      <div class="section-hdr" style="margin-top:4px;margin-bottom:12px">
        <span class="section-title">Mixes y playlists para ti <span class="meta" style="font-size:11px;margin-left:6px">${mixesAll.length}</span></span>
        ${mixesAll.length > INITIAL_LIMIT ? `<button class="btn btn-ghost btn-sm" type="button" data-recom-expand="mixes">${state.recomExpanded.mixes ? "Mostrar menos" : "Mostrar más"}</button>` : ""}
      </div>
      <div class="grid" style="margin-bottom:28px">${mixesVisible.map(videoCard).join("")}</div>
    ` : ""}
    ${(!songsAll.length && !videosAll.length && !mixesAll.length)
      ? (hasCookies
        ? empty("Sin feed cargado", "Actualiza recomendaciones o canales para llenar Para ti.")
        : empty("Configura cookies primero", "Necesitas seleccionar el navegador con tu sesión de YouTube."))
      : ""}
  `;
}

export function renderShorts() {
  const root = $("#view-shorts");
  if (!root) return;
  if (!_shortsEnabled()) {
    setView("home");
    return;
  }
  const hasCookies = _hasCookiesConfigured();
  const shortsAll = _uniqueByUrl([
    ...state.recommendations.filter(_isShort),
    ...state.feed.filter(_isShort),
  ]);
  root.innerHTML = `
    <div class="section-hdr">
      <span class="section-title">YouTube Shorts <span class="meta" style="font-size:11px;margin-left:6px">${shortsAll.length}</span></span>
      <div style="display:flex;gap:8px;align-items:center">
        <button class="btn btn-ghost" type="button" id="refreshAllChannels">Canales</button>
        <button class="btn btn-primary" type="button" id="refreshRecom">Actualizar</button>
      </div>
    </div>
    ${hasCookies ? syncNotice("recommendations") : ""}
    ${shortsAll.length
      ? `<div class="grid grid-shorts">${shortsAll.map(videoCard).join("")}</div>`
      : empty("Sin Shorts cargados", "Actualiza tus recomendaciones o canales para ver YouTube Shorts aquí.")}
  `;
}
