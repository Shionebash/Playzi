import { api } from "./api.js";
import { _autoTriggerMusicSync, _enrichMusicRecomDurationsIfNeeded, renderAuthStatus } from "./auth.js";
import { _ensurePartyViewPolling, _syncPartyViewNow, _updatePartyBadge, renderParty } from "./party.js";
import { _getVideoMediaEl } from "./player/audio.js";
import { _destroyPlayer } from "./player/engine.js";
import { scheduleLibmpvBoundsSync } from "./player/libmpv_bridge.js";
import { _hideMiniPlayer, _showMiniPlayer, renderWatch } from "./player/watch_ui.js";
import { shouldKeepCompanionHubMounted, syncCompanionEmbeddedRig } from "./companion/mascot.js";
import {
  $,
  $$,
  MOON_SVG,
  PLAYER_ICONS,
  SUN_SVG,
  state,
} from "./state.js";
import { _shortsEnabled, escapeHtml, thumbSrc } from "./utils.js";
import { renderArtistView, renderChannelView, renderChannels } from "./views/channels.js";
import { renderCompanionHub, stopCompanionHubVoice } from "./views/companion_hub.js";
import { renderHome, renderRecom, renderSearch, renderShorts } from "./views/home.js";
import {
  renderCollections,
  renderConfig,
  renderDownloads,
  renderHistory,
  renderLibrary,
  renderMusic,
} from "./views/library.js";
import { renderStats } from "./views/stats.js";

export function applyVisualProfile() {
  if (typeof document === "undefined" || !document.body) return;
  const profile = state.config?.performanceProfile || "balanced";
  document.body.dataset.perfProfile = profile;
  document.body.classList.toggle("perf-lite", profile === "lite");
  document.body.classList.toggle("no-animations", state.config?.uiAnimationsEnabled === false);
  document.body.classList.toggle("no-ambient", state.config?.ambientLightEnabled === false || profile === "lite");
}

export function applyShortsVisibility() {
  const enabled = _shortsEnabled();
  const navBtn = $("#navShorts");
  if (navBtn) navBtn.classList.toggle("hidden", !enabled);
  if (!enabled && state.view === "shorts") {
    setView("home");
  }
  applyVisualProfile();
}

export function setView(view) {
  if (view === "shorts" && !_shortsEnabled()) {
    view = "home";
  }
  if (state.view === "companion" && view !== "companion") {
    stopCompanionHubVoice();
  }
  if (state.view === "watch" && view !== "watch") {
    if (state.player.current) {
      // keep player alive — show mini player
      _showMiniPlayer();
    } else {
      _destroyPlayer();
      $("#view-watch").innerHTML = "";
    }
  }
  if (view === "watch") _hideMiniPlayer();
  state.view = view;
  const activeId = `view-${view}`;
  $$(".view").forEach((el) => {
    const isTarget = el.id === activeId;
    el.classList.toggle("hidden", !isTarget);
    // H3 anti-leak: clear hidden non-watch views so decoded thumbnail bitmaps are freed on navigation.
    if (!isTarget && el.id !== "view-watch" && !(el.id === "view-companion" && shouldKeepCompanionHubMounted()) && el.innerHTML) {
      el.innerHTML = "";
    }
  });
  $$(".nav-item[data-view]").forEach((el) => {
    const isActive = el.dataset.view === view;
    el.classList.toggle("active", isActive);
    if (isActive) el.setAttribute("aria-current", "page");
    else el.removeAttribute("aria-current");
  });
  const refreshFeedBtn = $("#toolbarRefreshFeedBtn");
  if (refreshFeedBtn) {
    const showRefresh = ["home", "recom", "music", "channels", "shorts"].includes(view);
    refreshFeedBtn.classList.toggle("hidden", !showRefresh);
  }
  render();
  syncCompanionEmbeddedRig();
  scheduleLibmpvBoundsSync();
  _syncAmbientState();
  _ensurePartyViewPolling();
  if (view === "party") {
    _syncPartyViewNow();
  }
  if (view === "music") _autoTriggerMusicSync();
  if (view === "recom" || view === "music") _enrichMusicRecomDurationsIfNeeded();
}

export function applySidebarState() {
  document.body.classList.toggle("sidebar-collapsed", state.sidebarCollapsed);
  const toggleBtn = $("#sidebarToggle");
  if (toggleBtn) {
    toggleBtn.setAttribute("aria-expanded", String(!state.sidebarCollapsed));
    toggleBtn.title = state.sidebarCollapsed ? "Expandir barra lateral" : "Colapsar barra lateral";
  }
}

export function toggleSidebar() {
  state.sidebarCollapsed = !state.sidebarCollapsed;
  localStorage.setItem("playzi-sidebar-collapsed", state.sidebarCollapsed ? "1" : "0");
  applySidebarState();
  scheduleLibmpvBoundsSync();
}

// ── Low-power Ambient Light Engine (32x18 video @ 5fps, 0-CPU static draw for music) ──
export const _ambient = {
  timer: null,
  corsBlocked: false,
  hasDrawnFrame: false,
  fallbackThumbKey: "",
};

function _ambientPrefersReducedMotion() {
  return Boolean(window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)").matches);
}

function _ambientIsEnabled() {
  if (state.config?.performanceProfile === "lite") return false;
  if (state.config?.ambientLightEnabled === false) return false;
  return Boolean(state.player.ambientLight) && !_ambientPrefersReducedMotion();
}

function _ambientUsesDynamicVideo() {
  if (state.config?.uiAnimationsEnabled === false) return false;
  return Boolean(state.config?.dynamicAmbientLight);
}

function _ambientHiddenByVideoPip() {
  const useMusicLayout = Boolean(state.player.audioOnly);
  return Boolean(state.player.pipMode && !useMusicLayout);
}

function _ambientCanvasEl() {
  return document.getElementById("ambientBackdrop");
}

function _ambientSetActive(active) {
  const canvas = _ambientCanvasEl();
  if (canvas) canvas.classList.toggle("is-active", Boolean(active));
  document.body.classList.toggle("ambient-active", Boolean(active));
}

// ── Dynamic Album Accent Theme (OKLCH + WCAG AA contrast guard) ──
let _lastDynamicAccent = null;

function _isDynamicAlbumThemeEnabled() {
  return state.config?.dynamicAlbumTheme !== false;
}

function _rgbToHsl(r, g, b) {
  const rn = r / 255;
  const gn = g / 255;
  const bn = b / 255;
  const max = Math.max(rn, gn, bn);
  const min = Math.min(rn, gn, bn);
  const l = (max + min) / 2;
  const d = max - min;
  if (d === 0) return { h: 0, s: 0, l };
  const s = d / (1 - Math.abs(2 * l - 1));
  let h = 0;
  if (max === rn) h = ((gn - bn) / d) % 6;
  else if (max === gn) h = (bn - rn) / d + 2;
  else h = (rn - gn) / d + 4;
  h = Math.round(h * 60);
  if (h < 0) h += 360;
  return { h, s, l };
}

function _extractDominantAccentFromCanvas(canvas) {
  try {
    const ctx = canvas.getContext("2d", { willReadFrequently: true });
    if (!ctx) return null;
    const { data } = ctx.getImageData(0, 0, canvas.width, canvas.height);
    const bins = new Float32Array(24);
    const satSum = new Float32Array(24);
    const hueSin = new Float32Array(24);
    const hueCos = new Float32Array(24);

    for (let i = 0; i < data.length; i += 4) {
      const a = data[i + 3];
      if (a < 180) continue;
      const { h, s, l } = _rgbToHsl(data[i], data[i + 1], data[i + 2]);
      if (s < 0.22 || l < 0.14 || l > 0.88) continue;
      const weight = s * (1 - Math.abs(l - 0.52));
      const idx = Math.floor(h / 15) % 24;
      bins[idx] += weight;
      satSum[idx] += s * weight;
      const rad = (h * Math.PI) / 180;
      hueSin[idx] += Math.sin(rad) * weight;
      hueCos[idx] += Math.cos(rad) * weight;
    }

    let bestIdx = -1;
    let bestWeight = 0;
    for (let i = 0; i < 24; i++) {
      if (bins[i] > bestWeight) {
        bestWeight = bins[i];
        bestIdx = i;
      }
    }
    if (bestIdx < 0 || bestWeight < 0.8) return null;
    let hue = (Math.atan2(hueSin[bestIdx], hueCos[bestIdx]) * 180) / Math.PI;
    if (hue < 0) hue += 360;
    const avgSat = satSum[bestIdx] / bestWeight;
    const chroma = Math.max(0.15, Math.min(0.22, 0.13 + avgSat * 0.1));
    return { hue: Math.round(hue), chroma: Number(chroma.toFixed(3)) };
  } catch (_) {
    return null;
  }
}

export function _clearDynamicAlbumAccent() {
  _lastDynamicAccent = null;
  const root = document.documentElement;
  root.style.removeProperty("--ah");
  root.style.removeProperty("--ac");
  root.style.removeProperty("--al");
  root.style.removeProperty("--accent-fg");
  root.classList.remove("dynamic-album-accent");
}

function _applyDynamicAccentValues(accent) {
  if (!accent || !_isDynamicAlbumThemeEnabled()) {
    _clearDynamicAlbumAccent();
    return;
  }
  _lastDynamicAccent = accent;
  const isLight = state.theme === "light";
  const lightness = isLight ? 0.54 : 0.64;
  // Bright yellow/lime hues in dark mode need dark foreground for WCAG AA contrast.
  const needsDarkFg = !isLight && accent.hue >= 58 && accent.hue <= 118;
  const root = document.documentElement;
  root.style.setProperty("--ah", String(accent.hue));
  root.style.setProperty("--ac", String(accent.chroma));
  root.style.setProperty("--al", String(lightness));
  root.style.setProperty("--accent-fg", needsDarkFg ? "#1c0e00" : "#fff");
  root.classList.add("dynamic-album-accent");
}

export function _ambientClear() {
  const canvas = _ambientCanvasEl();
  _ambientSetActive(false);
  _clearDynamicAlbumAccent();
  if (canvas) {
    const ctx = canvas.getContext("2d");
    if (ctx) {
      ctx.globalAlpha = 1;
      ctx.clearRect(0, 0, canvas.width, canvas.height);
    }
  }
  _ambient.hasDrawnFrame = false;
  _ambient.fallbackThumbKey = "";
}

export function _ambientStop() {
  if (_ambient.timer) {
    clearInterval(_ambient.timer);
    _ambient.timer = null;
  }
}

export function _ambientDrawImage(img) {
  const canvas = _ambientCanvasEl();
  if (!canvas) return;
  if (!_ambientIsEnabled() || !img || !img.complete || img.naturalWidth === 0) {
    _ambientSetActive(false);
    return;
  }
  const ctx = canvas.getContext("2d", { alpha: false });
  if (!ctx) return;
  try {
    ctx.globalAlpha = 1;
    ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
    _ambient.hasDrawnFrame = true;
    _ambientSetActive(true);
    if (_isDynamicAlbumThemeEnabled()) {
      const extracted = _extractDominantAccentFromCanvas(canvas);
      if (extracted) _applyDynamicAccentValues(extracted);
    } else {
      _clearDynamicAlbumAccent();
    }
  } catch (_) {
    _ambientSetActive(false);
  }
}

export function _ambientDrawStaticThumb(url) {
  const canvas = _ambientCanvasEl();
  if (!canvas || !_ambientIsEnabled() || !url) return;
  const src = thumbSrc(url, false);
  if (!src || _ambient.fallbackThumbKey === src) {
    if (_ambient.hasDrawnFrame) _ambientSetActive(true);
    return;
  }
  _ambient.fallbackThumbKey = src;
  const img = new Image();
  img.crossOrigin = "anonymous";
  img.onload = () => {
    if (_ambient.fallbackThumbKey === src && _ambientIsEnabled()) {
      _ambientDrawImage(img);
    }
  };
  img.src = src;
}

export function _ambientTickVideo(immediate = false) {
  const canvas = _ambientCanvasEl();
  if (!canvas || !_ambientIsEnabled() || _ambientHiddenByVideoPip() || !state.player.current) {
    _ambientStop();
    _ambientSetActive(false);
    return;
  }
  if (state.trayHidden || document.hidden || document.fullscreenElement || state.player.native?.active) {
    _ambientStop();
    return;
  }
  if (!_ambientUsesDynamicVideo()) {
    _ambientStop();
    if (state.player.current?.thumbnail) _ambientDrawStaticThumb(state.player.current.thumbnail);
    return;
  }
  const player = state.player.vjs;
  const video = player && !player.isDisposed() ? _getVideoMediaEl(player) : document.getElementById("webPlayerVideo");
  if (!video || video.readyState < 2 || video.videoWidth === 0) return;
  if (_ambient.corsBlocked) {
    _ambientStop();
    _ambientDrawStaticThumb(state.player.current?.thumbnail);
    return;
  }
  const ctx = canvas.getContext("2d", { alpha: false });
  if (!ctx) return;
  try {
    ctx.globalAlpha = (immediate || !_ambient.hasDrawnFrame) ? 1 : 0.22;
    ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
    _ambient.hasDrawnFrame = true;
    _ambientSetActive(true);
  } catch (_) {
    // Graceful fallback to static thumbnail if stream host blocks canvas read
    _ambient.corsBlocked = true;
    _ambientStop();
    _ambientDrawStaticThumb(state.player.current?.thumbnail);
  }
}

export function _syncAmbientState() {
  const canvas = _ambientCanvasEl();
  if (!canvas || !state.player.current) {
    _ambientStop();
    _ambientSetActive(false);
    return;
  }
  if (!_ambientIsEnabled() || _ambientHiddenByVideoPip()) {
    _ambientStop();
    _ambientSetActive(false);
    if (!_isDynamicAlbumThemeEnabled()) _clearDynamicAlbumAccent();
    return;
  }
  if (state.trayHidden || document.hidden || document.fullscreenElement || state.player.native?.active) {
    _ambientStop();
    return;
  }
  const useMusicLayout = Boolean(state.player.audioOnly);
  if (useMusicLayout) {
    _ambientStop();
    const artEl = document.getElementById("musicArt");
    if (artEl && artEl.style.display !== "none" && artEl.complete && artEl.naturalWidth > 0) {
      _ambientDrawImage(artEl);
    } else if (state.player.current?.thumbnail) {
      _ambientDrawStaticThumb(state.player.current.thumbnail);
    }
    return;
  }
  if (!_ambientUsesDynamicVideo()) {
    _ambientStop();
    if (state.player.current?.thumbnail) {
      _ambientDrawStaticThumb(state.player.current.thumbnail);
    }
    return;
  }
  _ambient.fallbackThumbKey = "";
  const player = state.player.vjs;
  const video = player && !player.isDisposed() ? _getVideoMediaEl(player) : document.getElementById("webPlayerVideo");
  if (!video) {
    _ambientStop();
    if (state.player.current?.thumbnail) _ambientDrawStaticThumb(state.player.current.thumbnail);
    return;
  }
  if (_ambient.corsBlocked) {
    _ambientStop();
    _ambientDrawStaticThumb(state.player.current?.thumbnail);
    return;
  }
  if (video.readyState >= 2 && video.videoWidth > 0) {
    _ambientTickVideo(!_ambient.hasDrawnFrame);
  } else if (state.player.current?.thumbnail) {
    _ambientDrawStaticThumb(state.player.current.thumbnail);
  }
  if (!video.paused && !video.ended) {
    if (!_ambient.timer) {
      _ambient.timer = setInterval(() => _ambientTickVideo(false), 200);
    }
  } else {
    _ambientStop();
  }
}

export function toggleAmbientLight() {
  state.player.ambientLight = !state.player.ambientLight;
  localStorage.setItem("playzi-ambient-light", state.player.ambientLight ? "1" : "0");
  if (state.config) state.config.ambientLightEnabled = state.player.ambientLight;
  applyVisualProfile();
  api.post("/api/config", { ambientLightEnabled: state.player.ambientLight }).catch(() => {});
  document.querySelectorAll("#toggleAmbientLight").forEach((btn) => {
    btn.classList.toggle("btn-player-ctrl-on", state.player.ambientLight);
    btn.setAttribute("aria-pressed", state.player.ambientLight ? "true" : "false");
    btn.title = state.player.ambientLight ? "Modo ambiente: activo" : "Modo ambiente: inactivo";
  });
  _syncAmbientState();
}

document.addEventListener("visibilitychange", _syncAmbientState);

document.addEventListener("fullscreenchange", _syncAmbientState);

export function _volIconSvg(vol, muted = false, size = 18) {
  if (muted || vol <= 0) return PLAYER_ICONS.volMute(size);
  if (vol < 0.5) return PLAYER_ICONS.volLow(size);
  return PLAYER_ICONS.volHigh(size);
}

export function updateThemeBtn() {
  const el = $("#themeIcon");
  if (el) el.innerHTML = state.theme === "dark" ? MOON_SVG : SUN_SVG;
}

export function syncColorDots(color) {
  const active = color || document.documentElement.dataset.color || "pink";
  document.documentElement.dataset.color = active;
  document.querySelectorAll(".color-dot").forEach((d) => {
    d.classList.toggle("active", d.dataset.colorPreset === active);
  });
}

export function setUiColor(color, { persist = true } = {}) {
  if (!color) return;
  localStorage.setItem("playzi-color", color);
  syncColorDots(color);
  if (state.config) state.config.uiColor = color;
  if (typeof window !== "undefined" && typeof window.dispatchEvent === "function" && typeof CustomEvent === "function") {
    try {
      window.dispatchEvent(new CustomEvent("playzi-theme-changed", {
        detail: { mode: state.theme || document.documentElement.dataset.theme || "dark", color },
      }));
    } catch (_) {}
  }
  if (persist) {
    api.post("/api/config", { uiColor: color }).catch(() => {});
  }
}

if (typeof window !== "undefined") {
  window.__playziPersistUiColor = (color) => setUiColor(color, { persist: true });
}

export function setTheme(t, { persist = true } = {}) {
  state.theme = t;
  document.documentElement.dataset.theme = t;
  localStorage.setItem("playzi-theme", t);
  if (state.config) state.config.uiTheme = t;
  updateThemeBtn();
  if (_lastDynamicAccent && _isDynamicAlbumThemeEnabled()) {
    _applyDynamicAccentValues(_lastDynamicAccent);
  }
  if (typeof window !== "undefined" && typeof window.dispatchEvent === "function" && typeof CustomEvent === "function") {
    try {
      window.dispatchEvent(new CustomEvent("playzi-theme-changed", {
        detail: { mode: t, color: document.documentElement.dataset.color || "pink" },
      }));
    } catch (_) {}
  }
  if (state.view === "config") renderConfig();
  if (persist) {
    api.post("/api/config", { uiTheme: t }).catch(() => {});
  }
}

export function render() {
  const dlBadge = $("#downloadBadge");
  if (dlBadge) dlBadge.textContent = state.downloads.filter((d) => !["done", "error", "cancelled"].includes(d.status)).length || "";
  _updatePartyBadge();
  applyShortsVisibility();
  renderAuthStatus();
  if (state.view === "home") renderHome();
  if (state.view === "search") renderSearch();
  if (state.view === "recom") renderRecom();
  if (state.view === "shorts") renderShorts();
  if (state.view === "channels") renderChannels();
  if (state.view === "library") renderLibrary();
  if (state.view === "music") renderMusic();
  if (state.view === "collections") renderCollections();
  if (state.view === "downloads") renderDownloads();
  if (state.view === "history") renderHistory();
  if (state.view === "stats") renderStats();
  if (state.view === "party") renderParty();
  if (state.view === "companion") renderCompanionHub();
  if (state.view === "config") renderConfig();
  if (state.view === "watch") renderWatch();
  if (state.view === "channel") renderChannelView();
  if (state.view === "artist") renderArtistView();
}

export function syncNotice(section) {
  const status = state.syncStatus || {};
  const sectionStatus = status.sections?.[section] || {};
  if (status.running && status.section === section) {
    return `<div class="url-banner" style="margin-bottom:16px"><strong>...</strong><div style="min-width:0;flex:1"><div class="url-banner-title">Actualizando automáticamente</div><div class="url-banner-sub">Playzi está sincronizando esta sección.</div></div></div>`;
  }
  const warning = sectionStatus.warning || (status.section === section ? status.warning : "");
  if (warning) {
    return `<div class="url-banner" style="margin-bottom:16px"><strong>!</strong><div style="min-width:0;flex:1"><div class="url-banner-title">Cookies en cache</div><div class="url-banner-sub">${escapeHtml(warning)}</div></div></div>`;
  }
  if (sectionStatus.lastError) {
    return `<div class="url-banner" style="margin-bottom:16px"><strong>!</strong><div style="min-width:0;flex:1"><div class="url-banner-title">No se pudo sincronizar automáticamente</div><div class="url-banner-sub">${escapeHtml(sectionStatus.lastError)}</div></div></div>`;
  }
  return "";
}
