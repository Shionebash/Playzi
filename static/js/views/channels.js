import { api } from "../api.js";
import { _hasCookiesConfigured } from "../auth.js";
import { PLAYER_ICONS, UI_ICONS } from "../icons.js";
import { _updateWatchMeta } from "../player/watch_ui.js";
import { $, state } from "../state.js";
import { render, setView, syncNotice } from "../theme.js";
import {
  _isShort,
  _shortsEnabled,
  empty,
  escapeHtml,
  findFollowedChannel,
  thumbAttrs,
  toast,
} from "../utils.js";
import { videoCard } from "../views/library.js";

export async function syncChannelSubscriptions({ silent = false } = {}) {
  if (state.syncingSubscriptions) return;
  state.syncingSubscriptions = true;
  if (state.view === "channels") renderChannels();
  try {
    if (!silent) toast("Sincronizando suscripciones de YouTube...");
    const res = await api.post("/api/channels/sync-subscriptions");
    if (Array.isArray(res.items)) state.channels = res.items;
    if (Array.isArray(res.feed)) state.feed = res.feed;
    if (res.lastSync) state.channelsLastSync = res.lastSync;
    if (!res.authenticated) {
      if (!silent) {
        toast("Inicia sesión con tu cuenta de YouTube en Configuración para sincronizar tus suscripciones.");
      }
    } else if (!silent) {
      const synced = Number(res.syncedCount || 0);
      const added = Number(res.addedCount || 0);
      toast(
        synced
          ? `Suscripciones sincronizadas: ${synced} canales${added ? ` (${added} nuevos)` : ""}.`
          : "No se encontraron suscripciones en tu cuenta de YouTube."
      );
    }
  } catch (err) {
    if (!silent) toast(err.message || "Error al sincronizar suscripciones.");
  } finally {
    state.syncingSubscriptions = false;
    render();
  }
}

export function renderChannels() {
  const hasCookies = _hasCookiesConfigured();
  const lastSync = state.channelsLastSync || "";
  if (hasCookies && !state.channels.length && !state._channelsAutoSynced && !state.syncingSubscriptions) {
    state._channelsAutoSynced = true;
    queueMicrotask(() => syncChannelSubscriptions({ silent: true }));
  }
  $("#view-channels").innerHTML = `
    <div class="section-hdr">
      <h1 class="section-title">Canales seguidos ${lastSync ? `<span class="meta" style="font-size:10px;margin-left:8px">· sync: ${escapeHtml(lastSync)}</span>` : ""}</h1>
      <div style="display:flex;gap:8px;align-items:center">
        <span class="meta">${state.channels.length} canales</span>
        <button class="btn btn-primary btn-sm" type="button" id="syncSubscriptionsBtn" ${state.syncingSubscriptions ? "disabled" : ""}>${state.syncingSubscriptions ? "Sincronizando..." : "Sincronizar suscripciones"}</button>
      </div>
    </div>
    ${!hasCookies ? `
      <div class="url-banner" style="margin-bottom:16px">
        <strong>⚙</strong>
        <div style="min-width:0;flex:1">
          <div class="url-banner-title">Conecta tu cuenta de YouTube</div>
          <div class="url-banner-sub">Ve a Configuración para iniciar sesión y sincronizar automáticamente los canales a los que estás suscrito.</div>
        </div>
        <button class="btn btn-ghost" type="button" data-view-go="config">Configurar</button>
      </div>` : syncNotice("channels")}
    <form class="inline-form" id="channelForm">
      <input class="form-input" name="url" placeholder="@canal o URL del canal" required>
      <input class="form-input" name="name" placeholder="Nombre opcional">
      <button class="btn btn-primary" type="submit">Agregar</button>
    </form>
    ${state.channels.length ? `
    <div class="list-stack">
      ${state.channels.map((c) => {
        const count = state.feed.filter((f) => f.sourceChannelId === c.id).length;
        const subtitle = c.handle || c.url;
        const avatarHtml = c.thumbnail
          ? `<img class="channel-row-avatar" ${thumbAttrs(c.thumbnail)} data-view-channel="${escapeHtml(c.id)}">`
          : `<div class="channel-row-avatar channel-row-avatar-fallback" data-view-channel="${escapeHtml(c.id)}">${escapeHtml((c.name || "?").slice(0, 1).toUpperCase())}</div>`;
        const subBadge = c.syncedFromYoutube ? `<span class="channel-sub-badge">Suscripción YT</span>` : "";
        return `
        <div class="row-card">
          ${avatarHtml}
          <div class="row-main" data-view-channel="${escapeHtml(c.id)}" tabindex="0" role="button" aria-label="Ver videos de ${escapeHtml(c.name)}" style="cursor:pointer" title="Ver videos del canal">
            <div class="channel-row-title"><strong>${escapeHtml(c.name)}</strong>${subBadge}</div>
            <span>${escapeHtml(subtitle)}${c.subscriberCount ? ` · ${escapeHtml(c.subscriberCount)}` : ""}</span>
            ${c.error ? `<span class="error-text">${escapeHtml(c.error)}</span>` : `<span>Última sync: ${escapeHtml(c.lastSync || "nunca")}${count ? ` · ${count} videos recientes` : ""}</span>`}
          </div>
          <button class="btn btn-ghost" type="button" data-refresh-channel="${escapeHtml(c.id)}">Actualizar</button>
          <button class="btn btn-danger" type="button" data-delete-channel="${escapeHtml(c.id)}">Eliminar</button>
        </div>`;
      }).join("")}
    </div>` : empty(
      state.syncingSubscriptions ? "Sincronizando tus suscripciones..." : "Sin canales seguidos",
      hasCookies
        ? "Pulsa 'Sincronizar suscripciones' para importar tus canales de YouTube o agrega uno manualmente."
        : "Conecta tu cuenta de YouTube en Configuración o agrega un canal manualmente arriba."
    )}
  `;
}

const CHANNEL_TABS = [
  ["videos", "Videos"],
  ["streams", "Directos"],
  ["shorts", "Shorts"],
  ["playlists", "Playlists"],
  ["releases", "Lanzamientos"],
  ["music", "YT Music"],
];

let _channelObserver = null;

let _channelLoadId = 0;

export async function openChannelView(url, name, tab = "videos", opts = {}) {
  if (!url) return;
  const cv = state.channelView;
  if (cv.url !== url || !opts._autoFallback) {
    cv._fallbackStep = 0;
  }
  cv.url = url;
  cv.name = name || "";
  cv.tab = tab;
  cv.items = [];
  cv.page = 1;
  cv.hasMore = false;
  cv.loading = true;
  cv.meta = null;
  cv.error = "";
  setView("channel");
  renderChannelView();
  await _fetchChannelPage(1);
}

import { channelId, channelSettings } from "../content.js";

async function _fetchChannelPage(page) {
  const cv = state.channelView;
  const loadId = ++_channelLoadId;
  cv.loading = true;
  try {
    const data = await api.get(`/api/channel?url=${encodeURIComponent(cv.url)}&tab=${encodeURIComponent(cv.tab)}&page=${page}`);
    if (loadId !== _channelLoadId) return;
    cv.meta = data;
    if (data.channelId && Array.isArray(data.items)) {
      for (const item of data.items) item.channelId ||= data.channelId;
    }
    cv.name = data.name || cv.name;
    // Canonical channel URL by UC id so cache keys stay stable between @handle and UC id
    if (data.url) cv.url = data.url;
    cv.page = page;
    cv.hasMore = !!data.hasMore;
    cv.error = data.tabError || "";
    cv.loading = false;
    if (page === 1) {
      cv.items = data.items || [];
      // Dual YouTube + YT Music fallback chain: if Videos is empty, check Directos -> Lanzamientos -> YT Music,
      // staying inside the unified channel view so all tabs (YouTube & YT Music) remain accessible.
      const fallbackOrder = ["videos", "streams", "releases", "music"];
      if (!cv.items.length && cv._fallbackStep < fallbackOrder.length - 1) {
        const curIdx = fallbackOrder.indexOf(cv.tab);
        if (curIdx !== -1 && curIdx === cv._fallbackStep) {
          cv._fallbackStep += 1;
          const nextTab = fallbackOrder[cv._fallbackStep];
          openChannelView(cv.url, cv.name, nextTab, { _autoFallback: true });
          return;
        }
      }
      renderChannelView();
    } else {
      cv.items = [...cv.items, ...(data.items || [])];
      _appendChannelItems(data.items || []);
    }
  } catch (err) {
    if (loadId !== _channelLoadId) return;
    cv.loading = false;
    cv.error = err.message;
    if (page === 1) renderChannelView();
    else _updateChannelSentinel();
  }
}

export function renderChannelView() {
  const cv = state.channelView;
  const root = $("#view-channel");
  if (!root) return;
  const meta = cv.meta;
  const avatar = meta?.avatar ? `<img class="channel-avatar" ${thumbAttrs(meta.avatar)}>` : `<div class="channel-avatar channel-avatar--empty"></div>`;
  const subs = meta?.subscriberCount ? `${Number(meta.subscriberCount).toLocaleString()} suscriptores` : "";
  const followBtn = meta ? (meta.alreadyFollowed
    ? `<button class="btn btn-ghost btn-with-ico" type="button" data-unfollow-channel="${escapeHtml(meta.followedChannelId || "")}"><span>Siguiendo</span>${UI_ICONS.check(14)}</button>`
    : `<button class="btn btn-primary btn-with-ico" type="button" data-add-channel="${escapeHtml(meta.url || cv.url)}" data-add-channel-name="${escapeHtml(cv.name)}">${UI_ICONS.plus(14)}<span>Seguir canal</span></button>`) : "";
  const visibleTabs = CHANNEL_TABS.filter(([key]) => key !== "shorts" || _shortsEnabled());
  const visibleItems = cv.tab === "videos"
    ? cv.items.filter((item) => !_isShort(item))
    : cv.items;
  root.innerHTML = `
    <div class="channel-header">
      ${avatar}
      <div class="channel-header-info">
        <h2 class="channel-name">${escapeHtml(cv.name || "Canal")}</h2>
        ${channelSettings(cv.meta?.channelId || channelId({ channelUrl: cv.url }))}
        <div class="meta">${escapeHtml(meta?.handle || "")}${meta?.handle && subs ? " · " : ""}${escapeHtml(subs)}</div>
      </div>
      <div style="display:flex;gap:8px;margin-left:auto">
        ${followBtn}
        <button class="btn btn-ghost" type="button" id="backToChannels">← Volver</button>
      </div>
    </div>
    <div class="channel-tabs">
      ${visibleTabs.map(([key, label]) => `<button class="channel-tab ${key === cv.tab ? "active" : ""}" type="button" data-channel-tab="${key}">${label}</button>`).join("")}
    </div>
    <div id="channelGrid" class="grid${cv.tab === "shorts" ? " grid-shorts" : ""}">
      ${visibleItems.length ? visibleItems.map(videoCard).join("") : (cv.loading ? _skeletonCards(8) : "")}
    </div>
    ${(!cv.loading && !visibleItems.length) ? empty(cv.error ? "Sin contenido" : "Sin videos", cv.error || "Este canal no tiene contenido en esta pestaña.") : ""}
    <div id="channelSentinel" class="channel-sentinel">${cv.loading && visibleItems.length ? `<span class="spinner"></span>` : ""}</div>
  `;
  const back = $("#backToChannels");
  if (back) back.onclick = () => setView("channels");
  root.querySelectorAll("[data-channel-tab]").forEach((btn) => {
    btn.onclick = () => {
      if (btn.dataset.channelTab === cv.tab) return;
      openChannelView(cv.url, cv.name, btn.dataset.channelTab);
    };
  });
  _setupChannelObserver();
}

function _skeletonCards(n) {
  return Array.from({ length: n }, () => `
    <article class="card card--skeleton">
      <div class="thumb skeleton-box"></div>
      <div class="card-body">
        <div class="skeleton-line" style="width:90%"></div>
        <div class="skeleton-line" style="width:55%"></div>
      </div>
    </article>`).join("");
}

function _appendChannelItems(items) {
  const grid = $("#channelGrid");
  const filtered = state.channelView.tab === "videos" ? items.filter((item) => !_isShort(item)) : items;
  if (grid && filtered.length) grid.insertAdjacentHTML("beforeend", filtered.map(videoCard).join(""));
  _updateChannelSentinel();
}

function _updateChannelSentinel() {
  const sentinel = $("#channelSentinel");
  if (sentinel) sentinel.innerHTML = state.channelView.loading ? `<span class="spinner"></span>` : "";
}

function _setupChannelObserver() {
  if (_channelObserver) _channelObserver.disconnect();
  const sentinel = $("#channelSentinel");
  if (!sentinel) return;
  _channelObserver = new IntersectionObserver((entries) => {
    const cv = state.channelView;
    if (entries.some((e) => e.isIntersecting) && cv.hasMore && !cv.loading && state.view === "channel") {
      _updateChannelSentinel();
      _fetchChannelPage(cv.page + 1).then(_updateChannelSentinel);
    }
  }, { rootMargin: "600px" });
  _channelObserver.observe(sentinel);
}

// ── Artist view (YT Music) ────────────────────────────────────────────────────

export async function openArtistView(channelId, name) {
  if (!channelId) return;
  const url = channelId.startsWith("http")
    ? channelId
    : `https://www.youtube.com/channel/${channelId}`;
  await openChannelView(url, name, "music");
}

async function _legacyOpenArtistView(channelId, name) {
  if (!channelId) return;
  const av = state.artistView;
  av.channelId = channelId;
  av.name = name || "";
  av.data = null;
  av.loading = true;
  av.error = "";
  setView("artist");
  renderArtistView();
  try {
    const data = await api.get(`/api/music/artist?channel_id=${encodeURIComponent(channelId)}`);
    if (state.artistView.channelId !== channelId) return;
    av.data = data;
    av.name = data.name || av.name;
    av.loading = false;
  } catch (err) {
    if (state.artistView.channelId !== channelId) return;
    av.loading = false;
    av.error = err.message;
  }
  renderArtistView();
}

export function renderArtistView() {
  const av = state.artistView;
  const root = $("#view-artist");
  if (!root) return;
  const d = av.data;
  if (av.loading) {
    root.innerHTML = `
      <div class="channel-header">
        <div class="channel-avatar channel-avatar--empty skeleton-box"></div>
        <div class="channel-header-info"><h2 class="channel-name">${escapeHtml(av.name || "Artista")}</h2></div>
      </div>
      <div class="grid">${_skeletonCards(8)}</div>`;
    return;
  }
  if (!d) {
    root.innerHTML = `
      <div class="section-hdr">
        <span class="section-title">${escapeHtml(av.name || "Artista")}</span>
        <button class="btn btn-ghost" type="button" id="backFromArtist">← Volver</button>
      </div>
      ${empty("Error", av.error || "No se pudo cargar el artista.")}`;
    const b = $("#backFromArtist");
    if (b) b.onclick = () => setView("music");
    return;
  }
  const songRows = (d.songs || []).map((song, i) => `
    <div class="queue-item" data-artist-play="${i}" tabindex="0" role="button" aria-label="Reproducir ${escapeHtml(song.title)}">
      <span class="queue-idx">${i + 1}</span>
      ${song.thumbnail ? `<img class="queue-thumb" ${thumbAttrs(song.thumbnail)}>` : `<div class="queue-thumb"></div>`}
      <div class="queue-info">
        <div class="queue-title">${escapeHtml(song.title)}</div>
        <div class="queue-meta">${escapeHtml(song.channel || "")} · ${escapeHtml(song.durationText || "")}</div>
      </div>
    </div>`).join("");
  const releaseCard = (rel) => `
    <article class="card">
      <div class="thumb">${rel.thumbnail ? `<img ${thumbAttrs(rel.thumbnail)}>` : ""}<span class="duration">${escapeHtml(rel.durationText || "")}</span></div>
      <div class="card-body">
        <div class="card-title">${escapeHtml(rel.title)}</div>
        <div class="meta">${escapeHtml(rel.channel || "")}</div>
      </div>
      <div class="card-actions">
        <button class="btn btn-primary btn-with-ico" type="button" data-album-play="${escapeHtml(rel.url)}">${PLAYER_ICONS.play(14)}<span>Reproducir</span></button>
      </div>
    </article>`;
  const relatedCard = (a) => `
    <article class="card">
      <div class="thumb">${a.thumbnail ? `<img ${thumbAttrs(a.thumbnail)}>` : ""}</div>
      <div class="card-body">
        <div class="card-title">${escapeHtml(a.title)}</div>
        <div class="meta">${escapeHtml(a.channel || "")}</div>
      </div>
      <div class="card-actions">
        <button class="btn btn-ghost" type="button" data-open-artist="${escapeHtml(a.id)}" data-open-artist-name="${escapeHtml(a.title)}">Ver artista</button>
      </div>
    </article>`;
  root.innerHTML = `
    <div class="channel-header">
      ${d.thumbnail ? `<img class="channel-avatar" ${thumbAttrs(d.thumbnail)}>` : `<div class="channel-avatar channel-avatar--empty"></div>`}
      <div class="channel-header-info">
        <h2 class="channel-name">${escapeHtml(d.name)}</h2>
        <div class="meta">${escapeHtml(d.subscriberCount ? `${d.subscriberCount} suscriptores` : "Artista · YT Music")}</div>
      </div>
      <div style="display:flex;gap:8px;margin-left:auto">
        ${d.songs?.length ? `<button class="btn btn-primary btn-with-ico" type="button" data-artist-play="0">${PLAYER_ICONS.play(14)}<span>Reproducir top</span></button>` : ""}
        <button class="btn btn-ghost" type="button" id="backFromArtist">← Volver</button>
      </div>
    </div>
    ${d.songs?.length ? `<section class="artist-section"><div class="section-hdr"><span class="section-title">Canciones top</span></div><div class="list-stack">${songRows}</div></section>` : ""}
    ${d.albums?.length ? `<section class="artist-section"><div class="section-hdr"><span class="section-title">Álbumes</span></div><div class="grid">${d.albums.map(releaseCard).join("")}</div></section>` : ""}
    ${d.singles?.length ? `<section class="artist-section"><div class="section-hdr"><span class="section-title">Singles</span></div><div class="grid">${d.singles.map(releaseCard).join("")}</div></section>` : ""}
    ${d.related?.length ? `<section class="artist-section"><div class="section-hdr"><span class="section-title">Artistas similares</span></div><div class="grid">${d.related.map(relatedCard).join("")}</div></section>` : ""}
  `;
  const back = $("#backFromArtist");
  if (back) back.onclick = () => setView("music");
}

export function _refreshAfterFollowChange() {
  if (state.view === "watch") {
    _updateWatchMeta();
  } else if (state.view === "channel" && state.channelView.meta) {
    // Recalcular seguimiento contra state.channels (meta del backend quedo stale)
    const meta = state.channelView.meta;
    const followed = findFollowedChannel(meta.url || state.channelView.url);
    meta.alreadyFollowed = !!followed;
    meta.followedChannelId = followed?.id || null;
    renderChannelView();
  }
}
