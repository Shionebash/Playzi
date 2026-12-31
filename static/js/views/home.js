import { visibleItems } from "../content.js";
import { api } from "../api.js";
import { _hasCookiesConfigured } from "../auth.js";
import { PLAYER_ICONS } from "../icons.js";
import { _isWatchedVideo } from "../player/engine.js";
import { $, DEFAULT_MUSIC_SEARCH_LIMIT, state } from "../state.js";
import { setView, syncNotice } from "../theme.js";
import {
  _isRecommendedMix,
  _isShort,
  _matchesQuery,
  _shortsEnabled,
  _uniqueByUrl,
  actionLabel,
  dedupeHistoryItems,
  deriveThumbnail,
  empty,
  escapeHtml,
  isPlayableHistoryItem,
  isUrl,
  sourceLabel,
  thumbAttrs,
  thumbSrc,
  toast,
} from "../utils.js";
import { libraryCard, playlistGrid, videoCard } from "../views/library.js";

export async function doSearch() {
  const q = state.query.trim();
  if (!q) {
    state.results = [];
    state.searchNextContinuation = null;
    state.searchLoadingMore = false;
    if (state.view === "search") renderSearch();
    return;
  }
  if (state.view !== "search") setView("search");
  state.searchNextContinuation = null;
  state.searchLoadingMore = false;
  state.searchPageLimit = searchLimitForScope(state.searchScope);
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
    const limit = `&limit=${encodeURIComponent(state.searchPageLimit)}`;
    const data = await api.get(`/api/search?q=${encodeURIComponent(q)}${scope}${filter}${limit}&include_candidates=true`);
    state.results = data.candidates || data.items || [];
    state.searchNextContinuation = data.nextContinuation || null;
  } catch (err) {
    toast(err.message);
    state.results = [];
    state.searchNextContinuation = null;
  }
  renderSearch();
}

export async function loadMoreSearchResults() {
  const tok = state.searchNextContinuation;
  if (!tok || state.searchLoadingMore || state.offlineMode) return;
  if (state.searchScope === "local" || state.searchScope === "playlists" || state.searchScope === "music") return;
  const pageSize = searchLimitForScope(state.searchScope);
  state.searchLoadingMore = true;
  renderSearch();
  try {
    const q = state.query.trim();
    const scope = state.searchScope === "all" ? "" : `&scope=${encodeURIComponent(state.searchScope)}`;
    const data = await api.get(
      `/api/search?q=${encodeURIComponent(q)}${scope}&limit=${encodeURIComponent(pageSize)}&continuation=${encodeURIComponent(tok)}&include_candidates=true`
    );
    const incoming = data.candidates || data.items || [];
    const seen = new Set(state.results.map((it) => it?.id || it?.url).filter(Boolean));
    for (const item of incoming) {
      const key = item?.id || item?.url;
      if (key && seen.has(key)) continue;
      if (key) seen.add(key);
      state.results.push(item);
    }
    state.searchPageLimit = Math.max(state.searchPageLimit || pageSize, state.results.length);
    state.searchNextContinuation = data.nextContinuation || null;
  } catch (err) {
    toast(err.message || "No se pudieron cargar más resultados.");
  } finally {
    state.searchLoadingMore = false;
    renderSearch();
  }
}

function searchLimitForScope(scope) {
  const configured = Number(state.config?.searchLimit || 0);
  if (scope === "youtube") return configured || 24;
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

function _formatSessionClock(secs) {
  const total = Math.max(0, Math.floor(Number(secs) || 0));
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  if (h > 0) return `${h}:${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}`;
  return `${m}:${String(s).padStart(2, "0")}`;
}

function _resumeSessionCardHtml(saved) {
  if (state.player.current || !saved?.current) return "";
  const cur = saved.current;
  const pos = Math.max(0, Number(saved.positionSecs) || 0);
  const dur = Math.max(0, Number(saved.durationSecs || cur.duration) || 0);
  const remaining = dur > pos + 5 ? dur - pos : 0;
  const pendingCount = Array.isArray(saved.queue)
    ? Math.max(0, saved.queue.length - (Number(saved.index) || 0) - 1)
    : 0;
  const timeLabel = remaining > 0
    ? `${_formatSessionClock(pos)} / ${_formatSessionClock(dur)} · ${_formatSessionClock(remaining)} restantes`
    : pos > 0
      ? `Guardado en ${_formatSessionClock(pos)}`
      : "Listo para continuar";
  const queueBadge = pendingCount > 0
    ? `<span class="home-resume-badge">+${pendingCount} en cola</span>`
    : "";
  const modeBadge = (typeof saved.audioOnly === "boolean" ? saved.audioOnly : saved.sourceContext === "music")
    ? `<span class="home-resume-badge">Audio</span>`
    : `<span class="home-resume-badge">Video</span>`;
  const thumb = cur.thumbnail
    ? `<img class="home-resume-thumb" src="${escapeHtml(thumbSrc(cur.thumbnail))}" alt="" loading="lazy" referrerpolicy="no-referrer">`
    : `<div class="home-resume-thumb home-resume-thumb--empty">${PLAYER_ICONS.play(18)}</div>`;
  return `
    <section class="home-resume-card" aria-label="Continuar donde lo dejaste">
      ${thumb}
      <div class="home-resume-body">
        <div class="home-resume-eyebrow">Continuar donde lo dejaste ${modeBadge}${queueBadge}</div>
        <div class="home-resume-title">${escapeHtml(cur.title || "Sesión anterior")}</div>
        <div class="home-resume-meta">${escapeHtml(cur.channel || "")}${cur.channel ? " · " : ""}${escapeHtml(timeLabel)}</div>
      </div>
      <div class="home-resume-actions">
        <button class="btn btn-primary btn-sm" type="button" data-home-resume-session>Reanudar</button>
        <button class="btn btn-ghost btn-sm" type="button" data-home-discard-session>Descartar</button>
      </div>
    </section>
  `;
}

export function continueCard(item) {
  const url = item.url || item.target || "";
  const isRemoteUrl = /^https?:\/\//i.test(item.url || "");
  const canPlay = Boolean(url);
  const thumb = item.thumbnail || deriveThumbnail(url);
  const emptyIco = item.source === "music" || item.kind === "audio" ? PLAYER_ICONS.musicNote(20) : PLAYER_ICONS.play(16);
  const subText = [item.channel || item.player || "", item.date || item.createdAt || ""].filter(Boolean).join(" · ");
  return `
    <article class="continue-card">
      <div class="continue-card-top">
        ${thumb
          ? `<img class="continue-card-thumb" ${thumbAttrs(thumb)}>`
          : `<div class="continue-card-thumb mini-thumb--empty">${emptyIco}</div>`}
        <div class="continue-card-info">
          <div class="continue-card-title">${escapeHtml(item.title || item.target || item.url || "Sin titulo")}</div>
          <div class="continue-card-meta">
            <span class="tag">${escapeHtml(actionLabel(item.action || item.kind || "evento"))}</span>
            <span class="tag tag-muted">${escapeHtml(sourceLabel(item.source || ""))}</span>
            ${subText ? `<span class="continue-card-sub">${escapeHtml(subText)}</span>` : ""}
          </div>
        </div>
      </div>
      <div class="continue-card-actions">
        ${canPlay ? `<button class="btn btn-primary btn-sm btn-with-ico" type="button" data-history-play="${escapeHtml(url)}" data-history-id="${escapeHtml(item.id || "")}" data-history-title="${escapeHtml(item.title || "")}">${PLAYER_ICONS.play(14)}<span>Reproducir</span></button>` : ""}
        ${isRemoteUrl ? `<button class="btn btn-ghost btn-sm" type="button" data-download-history="audio" data-history-id="${escapeHtml(item.id || "")}">Audio</button>` : ""}
        ${isRemoteUrl ? `<button class="btn btn-ghost btn-sm" type="button" data-add-history-playlist="${escapeHtml(item.id || "")}">+ Lista</button>` : ""}
        ${isRemoteUrl ? `<a class="btn btn-ghost btn-sm" href="${escapeHtml(item.url)}" target="_blank" rel="noopener noreferrer">Abrir</a>` : ""}
      </div>
    </article>
  `;
}

export async function renderHome() {
  const recentRaw = dedupeHistoryItems(state.history.filter(isPlayableHistoryItem)).slice(0, 6);
  let recent = recentRaw;
  if (recentRaw.length > 0) {
    const filtered = await visibleItems("home", recentRaw);
    if (!filtered) return;
    recent = filtered.items;
  }
  const imported = state.playlists.filter((pl) => pl.externalUrl || pl.importMode !== "local").slice(0, 6);
  const localRecent = state.library.slice(0, 8);
  const hasAnyContent = Boolean(state.persistedSession?.current || recent.length || imported.length || localRecent.length);
  $("#view-home").innerHTML = `
    <div class="home-header">
      <h1 class="section-title">Inicio</h1>
      <div class="home-actions">
        <button class="btn btn-subtle btn-sm" type="button" data-open-import-playlist>Importar lista</button>
        <button class="btn btn-ghost btn-sm" type="button" id="refreshMusicLibrary">Sincronizar</button>
      </div>
    </div>

    ${_resumeSessionCardHtml(state.persistedSession)}
    ${recent.length ? homeSection("Seguir viendo", `<div class="home-continue-grid">${recent.map(continueCard).join("")}</div>`, `<button class="btn btn-ghost btn-sm" type="button" data-view-go="history">Ver historial</button>`) : ""}
    ${imported.length ? homeSection("Playlists guardadas", playlistGrid(imported), `<button class="btn btn-ghost btn-sm" type="button" data-view-go="collections">Ver todas</button>`) : ""}
    ${localRecent.length ? homeSection("Biblioteca local", `<div class="grid">${localRecent.map(libraryCard).join("")}</div>`, `<button class="btn btn-ghost btn-sm" type="button" data-view-go="library">Ver biblioteca</button>`) : ""}
    ${!hasAnyContent ? `
      <div class="empty">
        <strong>Tu espacio está listo</strong>
        <span>Explora recomendaciones en Para ti o escucha mixes y radio en Música.</span>
        <div style="display:flex;gap:8px;margin-top:12px;flex-wrap:wrap;justify-content:center">
          <button class="btn btn-primary btn-sm" type="button" data-view-go="recom">Ir a Para ti</button>
          <button class="btn btn-subtle btn-sm" type="button" data-view-go="music">Ir a Música</button>
        </div>
      </div>` : ""}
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

export async function renderSearch(loading = false) {
  const root = $("#view-search");
  const q = state.query.trim();
  const direct = isUrl(q);
  const page = await visibleItems("search", loading ? [] : state.results);
  if (!page) return;
  const local = state.offlineMode || ["local","playlists"].includes(state.searchScope);
  const displayLimit = Math.max(searchLimitForScope(state.searchScope), Number(state.searchPageLimit) || 0);
  const visibleResults = local ? page.items : page.items.slice(0, displayLimit);
  root.innerHTML = `
    ${direct ? `
      <div class="url-banner">
        <strong>Link</strong>
        <div style="min-width:0;flex:1">
          <div class="url-banner-title">URL de YouTube detectada</div>
          <div class="url-banner-sub">${escapeHtml(q)}</div>
        </div>
        <button class="btn btn-primary btn-with-ico" type="button" data-url-play>${PLAYER_ICONS.play(14)}<span>Reproducir</span></button>
        <button class="btn btn-ghost" type="button" data-url-download="video">Descargar</button>
        <button class="btn btn-ghost" type="button" data-url-download="audio">Audio</button>
      </div>` : ""}
    <div class="section-hdr">
      <h1 class="section-title">${q ? `Resultados para "${escapeHtml(q)}"` : "Buscar"}</h1>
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
    ${q && loading ? `<div class="grid" aria-busy="true" aria-label="Cargando resultados">${Array.from({ length: 8 }, () => `
      <article class="card card--skeleton">
        <div class="thumb skeleton-box"></div>
        <div class="card-body">
          <div class="skeleton-line" style="width:90%"></div>
          <div class="skeleton-line" style="width:55%"></div>
        </div>
      </article>`).join("")}</div>` : ""}
    ${q && !loading && visibleResults.length === 0 ? empty("Sin resultados", "Prueba otra búsqueda o revisa la URL.") : ""}
    ${visibleResults.length ? searchResultsHtml(visibleResults, direct) : ""}
    ${!local && !loading && state.searchNextContinuation ? `
      <div style="display:flex;justify-content:center;margin:20px 0 8px">
        <button class="btn btn-subtle" type="button" data-search-load-more ${state.searchLoadingMore ? "disabled" : ""}>
          ${state.searchLoadingMore ? "Cargando más..." : "Cargar más resultados"}
        </button>
      </div>` : ""}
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

export async function renderRecom() {
  const hasCookies = _hasCookiesConfigured();
  const music = new Set(state.musicRecommendations);
  const page = await visibleItems("recom", _uniqueByUrl([...music, ...state.recommendations, ...state.feed]));
  if (!page) return;
  const songsAll = page.items.filter(item => music.has(item) && !_isRecommendedMix(item));
  const videosAll = page.items.filter(item => !music.has(item) && !_isRecommendedMix(item) && !_isWatchedVideo(item));
  const mixesAll = page.items.filter(_isRecommendedMix);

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
      <h1 class="section-title">Para ti ${state.recommendationsLastSync ? `<span class="meta" style="font-size:10px;margin-left:8px">· ${escapeHtml(state.recommendationsLastSync)}</span>` : ""}</h1>
      <div style="display:flex;gap:8px;align-items:center">
        <button class="btn btn-ghost btn-sm" type="button" data-view-go="channels">Ver canales</button>
      </div>
    </div>
    ${!hasCookies ? `
      <div class="url-banner" style="margin-bottom:20px">
        <strong>⚙</strong>
        <div style="min-width:0;flex:1">
          <div class="url-banner-title">Conecta tu cuenta de YouTube</div>
          <div class="url-banner-sub">Inicia sesión con Google o elige tu navegador en Configuración para recibir recomendaciones personalizadas.</div>
        </div>
        <button class="btn btn-ghost" type="button" data-view-go="config">Configurar</button>
      </div>` : ""}
    ${hasCookies ? syncNotice("recommendations") : ""}
    ${videosAll.length ? `
      <div class="section-hdr" style="margin-top:4px;margin-bottom:12px">
        <span class="section-title">Videos para ti <span class="meta" style="font-size:11px;margin-left:6px">${videosAll.length}</span></span>
        <button class="btn btn-ghost btn-sm" type="button" data-recom-expand="videos" ${state.recomLoadingMore.videos ? "disabled" : ""}>${videosMoreLabel}</button>
      </div>
      <div class="grid" style="margin-bottom:28px">${videosVisible.map(videoCard).join("")}</div>
    ` : ""}
    ${songsAll.length ? `
      <div class="section-hdr" style="margin-top:4px;margin-bottom:12px">
        <span class="section-title">Canciones para ti <span class="meta" style="font-size:11px;margin-left:6px">${songsAll.length}</span></span>
        <button class="btn btn-ghost btn-sm" type="button" data-recom-expand="songs" ${state.recomLoadingMore.songs ? "disabled" : ""}>${songsMoreLabel}</button>
      </div>
      <div class="grid" style="margin-bottom:28px">${songsVisible.map(videoCard).join("")}</div>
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
        ? empty("Sin feed cargado", "Pulsa Sincronizar en la barra superior para llenar Para ti.")
        : empty("Inicia sesión para empezar", "Conecta tu cuenta de Google o navegador en Configuración."))
      : ""}
  `;
}

export async function renderShorts() {
  const root = $("#view-shorts");
  if (!root) return;
  if (!_shortsEnabled()) {
    setView("home");
    return;
  }
  const hasCookies = _hasCookiesConfigured();
  const page = await visibleItems("shorts", _uniqueByUrl([
    ...state.recommendations.filter(_isShort),
    ...state.feed.filter(_isShort),
  ]));
  if (!page) return;
  const shortsAll = page.items;
  root.innerHTML = `
    <div class="section-hdr">
      <h1 class="section-title">YouTube Shorts <span class="meta" style="font-size:11px;margin-left:6px">${shortsAll.length}</span></h1>
      <div style="display:flex;gap:8px;align-items:center">
        <button class="btn btn-ghost btn-sm" type="button" data-view-go="channels">Ver canales</button>
      </div>
    </div>
    ${hasCookies ? syncNotice("recommendations") : ""}
    ${shortsAll.length
      ? `<div class="grid grid-shorts">${shortsAll.map(videoCard).join("")}</div>`
      : empty("Sin Shorts cargados", "Pulsa Sincronizar en la barra superior para ver YouTube Shorts aquí.")}
  `;
}
