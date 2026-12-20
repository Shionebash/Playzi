import { api } from "../api.js";
import { getMascotAudioLevels } from "./audio.js";
import { isEqEnabled } from "./equalizer.js";
import { getActiveLyricState, hasFoundLyrics } from "./lyrics.js";
import { MascotReactionScheduler } from "./mascot_reactions.js";
import {
  MascotRigController,
  releaseMascotRigNow,
  setActiveMascotPack,
  setMascotAccessibility,
} from "./mascot_rig.js";
import { getSleepTimerBadgeText, isSleepTimerActive } from "./sleep_timer.js";
import { IS_TAURI, state } from "../state.js";
import { escapeHtml, toast } from "../utils.js";

export const MASCOT_STORAGE_KEY = "playzi-mascot-enabled";
export const MASCOT_MINIMIZED_STORAGE_KEY = "playzi-mascot-minimized";

export const MASCOT_ORDER = ["dj", "hype", "party", "sleep", "loading", "confused"];

const _mascotAsset = (file) => new URL(`../../assets/mascot/${file}`, import.meta.url).href;

export const MASCOT_MOODS = {
  dj: {
    id: "dj",
    label: "DJ",
    src: _mascotAsset("dj.jpg"),
    badge: "DJ Mode",
    caption: "Ecualizador listo. ¡Sube el volumen!",
  },
  hype: {
    id: "hype",
    label: "Vibing",
    src: _mascotAsset("music_playing.gif"),
    gifSrc: _mascotAsset("music_playing.gif"),
    badge: "Vibing",
    caption: "¡Buen ritmo! Disfrutando la música.",
  },
  party: {
    id: "party",
    label: "Party",
    src: _mascotAsset("party.jpg"),
    badge: "Party Live",
    caption: "Sala sincronizada con tus amigos.",
  },
  sleep: {
    id: "sleep",
    label: "Sleep",
    src: _mascotAsset("sleep.jpg"),
    badge: "Sleep Mode",
    caption: "Modo relajado activado.",
  },
  loading: {
    id: "loading",
    label: "Cargando",
    src: _mascotAsset("loading.jpg"),
    badge: "Sintonizando",
    caption: "Preparando la pista...",
  },
  confused: {
    id: "confused",
    label: "Pausa",
    src: _mascotAsset("confused.jpg"),
    badge: "En pausa",
    caption: "¿Qué escuchamos ahora?",
  },
};

let _syncTimer = null;
let _watchRig = null;
let _partyReaction = null;
let _partyReactionTimeout = null;
let _sessionReactionTimeout = null;
let _companionChannel = null;
let _companionPushTimer = null;
let _companionAliveUntil = 0;
let _companionSuspended = false;
const _reactionScheduler = new MascotReactionScheduler();

const _DEFAULT_RIG_BASE = new URL("../../assets/mascot-rig/", import.meta.url).href;

export function companionPackBaseUrl(packId = "default") {
  const clean = String(packId || "default").trim().toLowerCase();
  if (!clean || clean === "default") return _DEFAULT_RIG_BASE;
  const isWin = typeof navigator !== "undefined" && /win/i.test(navigator.userAgent || "");
  if (IS_TAURI && isWin) {
    return `http://playzi-companion.localhost/${encodeURIComponent(clean)}/`;
  }
  if (IS_TAURI) {
    return `playzi-companion://localhost/${encodeURIComponent(clean)}/`;
  }
  return _DEFAULT_RIG_BASE;
}

export function applyCompanionState(payload) {
  if (!payload || typeof payload !== "object") return;
  const settings = payload.settings || state.companion?.settings || {};
  const packs = Array.isArray(payload.packs) ? payload.packs : (state.companion?.packs || []);
  const activePackId = String(settings.activePackId || "default");
  const activePack = payload.activePack
    || packs.find((p) => p.id === activePackId)
    || null;
  state.companion = { settings, packs, activePack };

  const baseUrl = companionPackBaseUrl(activePackId);
  const changedPack = setActiveMascotPack(activePackId, baseUrl, { broadcast: true });
  setMascotAccessibility({
    reducedMotion: Boolean(settings.reducedMotion),
    maxFps: Number(settings.maxFps || 0),
  });
  _reactionScheduler.configure({
    enabled: settings.reactionsEnabled !== false,
    cooldownMs: Number(settings.reactionCooldownMs ?? 1500),
    expressions: activePack?.expressions || {},
  });

  if (changedPack && _watchRig) {
    _watchRig.stop();
    _watchRig = null;
  }
  if (mascotVisible()) updateMascotWidgets();
  if (Date.now() <= _companionAliveUntil) _pushCompanionStateNow();
}

export function notifyMascotSessionEvent(eventType, detail = {}) {
  if (!mascotVisible()) return null;
  const reaction = _reactionScheduler.trigger(eventType, detail);
  if (!reaction) return null;
  if (_sessionReactionTimeout) clearTimeout(_sessionReactionTimeout);
  _sessionReactionTimeout = setTimeout(() => {
    _sessionReactionTimeout = null;
    if (mascotVisible()) updateMascotWidgets();
  }, Math.round(reaction.durationSecs * 1000) + 60);
  _watchRig?.triggerReaction(reaction.durationSecs);
  updateMascotWidgets();
  if (Date.now() <= _companionAliveUntil) _pushCompanionStateNow();
  return reaction;
}

export function setCompanionSuspended(suspended) {
  _companionSuspended = Boolean(suspended);
  if (_companionChannel) {
    try {
      _companionChannel.postMessage({ type: "companion-suspend", suspended: _companionSuspended });
    } catch (_) {}
  }
  if (_companionSuspended && _companionPushTimer) {
    clearInterval(_companionPushTimer);
    _companionPushTimer = null;
  } else if (!_companionSuspended && Date.now() <= _companionAliveUntil) {
    _startCompanionPump();
    _pushCompanionStateNow();
  }
}

function _pushCompanionStateNow() {
  if (!_companionChannel || _companionSuspended) return;
  const m = resolveMascotState();
  const cur = state.player.current;
  const audio = getMascotAudioLevels();
  const settings = state.companion?.settings || {};
  const packId = String(settings.activePackId || "default");
  try {
    _companionChannel.postMessage({
      type: "companion-sync",
      mascot: {
        mood: m.mood,
        badge: m.badge,
        caption: m.caption,
        isPlaying: m.isPlaying,
        hasSyncedLyric: m.hasSyncedLyric,
        lyricText: m.lyricText,
        nextLyricText: m.nextLyricText,
        reactionEmoji: m.reactionEmoji || "",
      },
      pack: {
        id: packId,
        baseUrl: companionPackBaseUrl(packId),
      },
      accessibility: {
        reducedMotion: Boolean(settings.reducedMotion),
        maxFps: Number(settings.maxFps || 0),
      },
      track: cur ? { title: cur.title || "", channel: cur.channel || "" } : null,
      audio,
    });
  } catch (_) {}
}

function _startCompanionPump() {
  if (_companionPushTimer) return;
  _companionPushTimer = setInterval(() => {
    if (Date.now() > _companionAliveUntil) {
      clearInterval(_companionPushTimer);
      _companionPushTimer = null;
      return;
    }
    _pushCompanionStateNow();
  }, 66);
}

export function initCompanionBridge(onMediaAction) {
  if (_companionChannel || typeof BroadcastChannel === "undefined") return;
  try {
    _companionChannel = new BroadcastChannel("playzi-companion");
    _companionChannel.onmessage = (ev) => {
      const msg = ev?.data;
      if (!msg || typeof msg !== "object") return;
      if (msg.type === "companion-hello" || msg.type === "companion-ping") {
        _companionAliveUntil = Date.now() + 8000;
        _pushCompanionStateNow();
        _startCompanionPump();
      } else if (msg.type === "companion-bye") {
        _companionAliveUntil = 0;
        if (_companionPushTimer) {
          clearInterval(_companionPushTimer);
          _companionPushTimer = null;
        }
      } else if (msg.type === "companion-action") {
        if (msg.action === "react") {
          triggerMascotReaction(1.7);
        } else if (typeof onMediaAction === "function") {
          onMediaAction(msg.action);
        }
      }
    };
    window.addEventListener("playzi-lyric-change", () => {
      if (Date.now() <= _companionAliveUntil) _pushCompanionStateNow();
    });
  } catch (_) {}
}

export async function toggleCompanionWindow(show = null) {
  if (!IS_TAURI || !window.__TAURI__?.core?.invoke) {
    toast("La Compañera flotante solo está disponible en la app de escritorio");
    return false;
  }
  try {
    const res = await window.__TAURI__.core.invoke("toggle_companion_window", { show });
    const active = Boolean(res?.active);
    if (active) {
      _companionAliveUntil = Date.now() + 8000;
      _startCompanionPump();
      _pushCompanionStateNow();
    }
    return active;
  } catch (err) {
    toast(err?.message || "No se pudo abrir la Compañera flotante", "err");
    return false;
  }
}

export function isMascotEnabled() {
  return state.mascotEnabled !== false;
}

function mascotVisible() {
  return isMascotEnabled() && !document.body.classList.contains("watch-focus");
}

export function isMascotMinimized() {
  return Boolean(state.mascotMinimized);
}

export function setMascotMinimized(minimized) {
  const next = Boolean(minimized);
  state.mascotMinimized = next;
  localStorage.setItem(MASCOT_MINIMIZED_STORAGE_KEY, next ? "1" : "0");
  updateMascotWidgets();
}

export function toggleMascotMinimized() {
  setMascotMinimized(!isMascotMinimized());
}

export function applyMascotPreference() {
  document.body.classList.toggle("mascot-off", !isMascotEnabled());
}

export function setMascotEnabled(enabled, { persist = true } = {}) {
  const next = Boolean(enabled);
  state.mascotEnabled = next;
  localStorage.setItem(MASCOT_STORAGE_KEY, next ? "1" : "0");
  if (state.config) state.config.mascotEnabled = next;
  applyMascotPreference();
  if (next) {
    updateMascotWidgets();
    startMascotSync();
  } else {
    stopMascotSync();
  }
  if (persist) {
    api.post("/api/config", { mascotEnabled: next }).catch(() => {});
  }
}

const _MUSIC_CHANNEL_RE = /(?:\s-\s*topic$|\bvevo\b)/i;
const _MUSIC_TITLE_RE =
  /(?:\b(?:official\s+(?:music\s+)?video|official\s+audio|official\s+lyric\s+video|official\s+visualizer|official\s+mv|music\s+video|lyric\s+video|video\s+oficial|videoclip(?:\s+oficial)?|video\s+musical|m\/v|ft\.|feat\.)\b|[(\[]\s*(?:mv|m\/v|official\s*(?:music\s*)?video|official\s*audio|audio|lyrics?|letra|visualizer|acoustic|remix|ost)\s*[)\]])/i;

function _isCurrentTrackSong() {
  if (state.player.sourceContext === "music" || state.player.audioOnly) return true;
  const item = state.player.current;
  if (!item) return false;
  if (item.source === "music" || String(item.url || "").includes("music.youtube.com")) return true;
  if (String(item.category || "").trim().toLowerCase() === "music") return true;
  if (hasFoundLyrics()) return true;
  const channel = String(item.channel || "").trim();
  if (channel && _MUSIC_CHANNEL_RE.test(channel)) return true;
  const title = String(item.title || "").trim();
  if (title && _MUSIC_TITLE_RE.test(title)) return true;
  return false;
}

function _isCurrentlyPaused() {
  if (state.player.libmpvActive) {
    return Boolean(state.player.libmpvState?.paused);
  }
  if (state.player.sourceContext === "music" || state.player.audioOnly) {
    const audio = document.querySelector("#view-watch audio");
    return audio ? audio.paused : true;
  }
  if (state.player.vjs && !state.player.vjs.isDisposed()) {
    return Boolean(state.player.vjs.paused());
  }
  return true;
}

export function resolveMascotState() {
  const lyric = getActiveLyricState();
  const baseLyric = {
    hasSyncedLyric: Boolean(lyric.synced),
    lyricText: lyric.text || "",
    nextLyricText: lyric.nextText || "",
  };

  if (_partyReaction && Date.now() < _partyReaction.until) {
    const moodKey = MASCOT_MOODS[_partyReaction.mood] ? _partyReaction.mood : "party";
    const base = MASCOT_MOODS[moodKey];
    return {
      ...baseLyric,
      mood: base.id,
      src: base.src,
      badge: `${_partyReaction.emoji} ${_partyReaction.fromName || "Party"}`,
      caption: `${_partyReaction.fromName || "Alguien"} reaccionó ${_partyReaction.emoji}`,
      isPlaying: !_isCurrentlyPaused(),
      reactionEmoji: _partyReaction.emoji,
    };
  }

  const sessionReaction = _reactionScheduler.getActive();
  if (sessionReaction) {
    const moodKey = MASCOT_MOODS[sessionReaction.mood] ? sessionReaction.mood : "hype";
    const base = MASCOT_MOODS[moodKey];
    return {
      ...baseLyric,
      mood: base.id,
      src: base.src,
      badge: `${sessionReaction.emoji} ${base.label}`,
      caption: sessionReaction.caption || base.caption,
      isPlaying: !_isCurrentlyPaused(),
      reactionEmoji: sessionReaction.emoji,
    };
  }

  if (state.player.loading || state.player.buffering) {
    const base = MASCOT_MOODS.loading;
    return {
      ...baseLyric,
      mood: base.id,
      src: base.src,
      badge: state.player.buffering ? "Búfer" : base.badge,
      caption: state.player.loadingStage || base.caption,
      isPlaying: false,
    };
  }

  if (state.party?.active) {
    const base = MASCOT_MOODS.party;
    const count = Array.isArray(state.party.participants) ? state.party.participants.length : 0;
    return {
      ...baseLyric,
      mood: base.id,
      src: base.src,
      badge: count > 0 ? `Party · ${count}` : base.badge,
      caption: count > 1
        ? `¡${count} personas escuchando juntas!`
        : "Sala Party lista. Invita a tus amigos.",
      isPlaying: !_isCurrentlyPaused(),
    };
  }

  if (isSleepTimerActive()) {
    const base = MASCOT_MOODS.sleep;
    const remaining = getSleepTimerBadgeText();
    return {
      ...baseLyric,
      mood: base.id,
      src: base.src,
      badge: remaining ? `Sleep · ${remaining}` : base.badge,
      caption: "Modo nocturno: pausaré suavemente al terminar.",
      isPlaying: !_isCurrentlyPaused(),
    };
  }

  if (state.offlineMode) {
    const base = MASCOT_MOODS.sleep;
    return {
      ...baseLyric,
      mood: base.id,
      src: base.src,
      badge: "Offline",
      caption: "Reproduciendo tu biblioteca descargada.",
      isPlaying: !_isCurrentlyPaused(),
    };
  }

  const paused = _isCurrentlyPaused();
  if (paused) {
    const base = MASCOT_MOODS.confused;
    return {
      ...baseLyric,
      mood: base.id,
      src: base.src,
      badge: base.badge,
      caption: state.player.current ? "En pausa. Pulsa play cuando quieras." : base.caption,
      isPlaying: false,
    };
  }

  if (isEqEnabled()) {
    const base = MASCOT_MOODS.dj;
    return {
      ...baseLyric,
      mood: base.id,
      src: base.src,
      badge: base.badge,
      caption: base.caption,
      isPlaying: true,
    };
  }

  const isSong = _isCurrentTrackSong();
  const base = isSong ? MASCOT_MOODS.hype : MASCOT_MOODS.dj;
  return {
    ...baseLyric,
    mood: base.id,
    src: base.src,
    gifSrc: base.gifSrc || "",
    badge: isSong ? base.badge : "En reproducción",
    caption: isSong ? base.caption : "Disfrutando el video contigo.",
    isPlaying: true,
  };
}

export function triggerMascotReaction(duration = 1.7) {
  const rx = _reactionScheduler.trigger("click", { durationSecs: duration });
  if (rx || !_reactionScheduler.getActive()) {
    _watchRig?.triggerReaction(rx?.durationSecs ?? duration);
  }
}

export function handlePartyReaction(payload) {
  if (!payload) return;
  const emoji = String(payload.emoji || "🔥").slice(0, 8);
  const fromName = String(payload.fromName || "Amigo").slice(0, 28);
  const mood = String(payload.mood || "party");
  _partyReaction = { emoji, fromName, mood, until: Date.now() + 3400 };
  if (_partyReactionTimeout) clearTimeout(_partyReactionTimeout);
  _partyReactionTimeout = setTimeout(() => {
    _partyReaction = null;
    updateMascotWidgets();
  }, 3500);
  triggerMascotReaction(2.2);
  updateMascotWidgets();
}

export async function sendPartyReaction(emoji, mood = "party") {
  if (!state.party?.active) return;
  try {
    await api.post("/api/party/reaction", { emoji, mood });
  } catch (err) {
    toast(err?.message || "No se pudo enviar la reacción", "err");
  }
}

function _mountWatchRig(useGif = false) {
  const canvas = document.getElementById("watchMascotCanvas");
  const isPip = document.body.classList.contains("pip-mode");
  if (!canvas || state.trayHidden || useGif || !mascotVisible() || isMascotMinimized() || isPip) {
    if (_watchRig) {
      _watchRig.stop();
      _watchRig = null;
    }
    return;
  }
  if (_watchRig && _watchRig.canvas === canvas) {
    _watchRig.start();
    return;
  }
  if (_watchRig) _watchRig.stop();
  _watchRig = new MascotRigController(canvas, () => resolveMascotState(), { cropMode: "bust" });
  _watchRig.start();
}

export function watchMascotCardHtml() {
  const m = resolveMascotState();
  const minimized = isMascotMinimized();
  const hasGif = Boolean(m.gifSrc);
  const partyActive = Boolean(state.party?.active);
  const companionBtn = IS_TAURI
    ? `<button type="button" class="watch-mascot-min-btn" data-companion-toggle="1" title="Abrir/ocultar Compañera flotante en escritorio" aria-label="Compañera flotante">⧉</button>`
    : "";
  const reactionBar = partyActive
    ? `<div class="watch-mascot-reactions" role="group" aria-label="Reacciones Party">
        <button type="button" class="mascot-react-pill" data-party-reaction="🔥" data-party-mood="hype" title="¡Fuego!">🔥</button>
        <button type="button" class="mascot-react-pill" data-party-reaction="🎉" data-party-mood="party" title="¡Fiesta!">🎉</button>
        <button type="button" class="mascot-react-pill" data-party-reaction="🎧" data-party-mood="dj" title="DJ">🎧</button>
        <button type="button" class="mascot-react-pill" data-party-reaction="😴" data-party-mood="sleep" title="Chill">😴</button>
      </div>`
    : "";
  return `
    <div class="watch-mascot-card${m.isPlaying ? " is-playing" : ""}${minimized ? " is-minimized" : ""}${hasGif ? " has-gif" : ""}" id="watchMascotCard" data-mood="${escapeHtml(m.mood)}">
      <div class="watch-mascot-hdr">
        <div class="watch-mascot-hdr-main">
          <span class="watch-mascot-name">Compañera</span>
          <span class="watch-mascot-badge" id="watchMascotBadge">${escapeHtml(m.badge)}</span>
        </div>
        <div style="display:flex;align-items:center;gap:4px">
          ${companionBtn}
          <button type="button" class="watch-mascot-min-btn" id="watchMascotMinBtn" data-mascot-minimize="1" aria-expanded="${minimized ? "false" : "true"}" title="${minimized ? "Mostrar compañera" : "Minimizar compañera"}">
            <span class="watch-mascot-min-chevron" aria-hidden="true">▾</span>
          </button>
        </div>
      </div>
      <div class="watch-mascot-collapsible">
        <div class="watch-mascot-stage" data-mascot-react="1" title="Haz clic para interactuar con tu compañera">
          <canvas id="watchMascotCanvas" class="watch-mascot-canvas" aria-label="Compañera Playzi 2D"></canvas>
          <img id="watchMascotGif" class="watch-mascot-gif" loading="lazy" alt="Compañera Playzi escuchando música">
          <span class="watch-mascot-eq" aria-hidden="true"><span></span><span></span><span></span></span>
        </div>
        ${reactionBar}
        <div class="watch-mascot-caption" id="watchMascotCaption">${escapeHtml(m.caption)}</div>
      </div>
    </div>
  `;
}

export function miniMascotAvatarHtml() {
  const m = resolveMascotState();
  return `
    <button type="button" class="mini-mascot-wrap${m.isPlaying ? " is-playing" : ""}" id="miniMascotBtn" data-mascot-react="1" title="Compañera Playzi (${escapeHtml(m.badge)})">
      <img id="miniMascotImg" class="mini-mascot-img" src="${escapeHtml(m.src)}" alt="Compañera Playzi">
    </button>
  `;
}

export function updateMascotWidgets() {
  if (!mascotVisible()) return;
  const m = resolveMascotState();
  const minimized = isMascotMinimized();

  const card = document.getElementById("watchMascotCard");
  if (card) {
    const hasGif = Boolean(m.gifSrc);
    card.dataset.mood = m.mood;
    card.classList.toggle("is-playing", m.isPlaying);
    card.classList.toggle("is-minimized", minimized);
    card.classList.toggle("has-gif", hasGif);
    const minBtn = document.getElementById("watchMascotMinBtn");
    if (minBtn) {
      minBtn.setAttribute("aria-expanded", minimized ? "false" : "true");
      minBtn.title = minimized ? "Mostrar compañera" : "Minimizar compañera";
    }
    const gifImg = document.getElementById("watchMascotGif");
    if (gifImg && (!hasGif || minimized || state.trayHidden || document.hidden || document.body.classList.contains("pip-mode"))) {
      gifImg.removeAttribute("src");
    } else if (gifImg && gifImg.getAttribute("src") !== m.gifSrc) {
      gifImg.setAttribute("src", m.gifSrc);
    }
    _mountWatchRig(hasGif);
    if (state.trayHidden) releaseMascotRigNow();
    const badge = document.getElementById("watchMascotBadge");
    if (badge && badge.textContent !== m.badge) badge.textContent = m.badge;
    const caption = document.getElementById("watchMascotCaption");
    if (caption && caption.textContent !== m.caption) caption.textContent = m.caption;
  } else if (_watchRig) {
    _watchRig.stop();
    _watchRig = null;
  }

  const miniBtn = document.getElementById("miniMascotBtn");
  if (miniBtn) {
    miniBtn.classList.toggle("is-playing", m.isPlaying);
    miniBtn.title = `Compañera Playzi (${m.badge})`;
    const miniImg = document.getElementById("miniMascotImg");
    if (miniImg && miniImg.getAttribute("src") !== m.src) {
      miniImg.setAttribute("src", m.src);
    }
  }
}

export function startMascotSync() {
  if (_syncTimer || !mascotVisible()) return;
  document.addEventListener("visibilitychange", updateMascotWidgets);
  _syncTimer = setInterval(() => {
    if (!mascotVisible()) {
      stopMascotSync();
      return;
    }
    if (_watchRig || document.getElementById("watchMascotCard") || document.getElementById("miniMascotBtn")) {
      updateMascotWidgets();
    }
  }, 1000);
}

export function stopMascotSync() {
  document.removeEventListener("visibilitychange", updateMascotWidgets);
  document.getElementById("watchMascotGif")?.removeAttribute("src");
  if (_syncTimer) {
    clearInterval(_syncTimer);
    _syncTimer = null;
  }
  if (_watchRig) {
    _watchRig.stop();
    _watchRig = null;
  }
  if (!mascotVisible()) {
    releaseMascotRigNow();
  }
}
