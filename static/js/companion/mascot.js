import { playbackStyle } from "./presence_engine.js";
import { api, _logWebPlayer } from "../api.js";
import { COMPANION_SPINNER_SVG, PLAYER_ICONS, UI_ICONS } from "../icons.js";
import { getMascotAudioLevels } from "../player/audio.js";
import { isEqEnabled } from "../player/equalizer.js";
import { getActiveLyricState, hasFoundLyrics } from "../player/lyrics.js";
import { getSleepTimerBadgeText, isSleepTimerActive } from "../player/sleep_timer.js";
import { buildContextualChips } from "./assistant_router.js";
import { createMouthSpeechBubble } from "./speech_bubble.js";
import { normalizePersonalityPreset } from "./rig/mascot_emotion.js";
import { MascotReactionScheduler } from "./rig/mascot_reactions.js";
import {
  MascotRigController,
  releaseMascotRigNow,
  setActiveMascotPack,
  setDefaultMascotAudioProvider,
  setMascotAccessibility,
} from "./rig/mascot_rig.js";
import {
  Live2DCompanionController,
  replaceCanvasFresh,
  setLive2DLogger,
} from "./rig/live2d_controller.js";
import {
  companionAuditor,
  createPerformanceDirective,
} from "./bridge/performance_bridge.js";
import { IS_TAURI, state } from "../state.js";
import { escapeHtml, toast } from "../utils.js";

setDefaultMascotAudioProvider(getMascotAudioLevels);
setLive2DLogger(_logWebPlayer);

export const MASCOT_STORAGE_KEY = "playzi-mascot-enabled";
export const MASCOT_MINIMIZED_STORAGE_KEY = "playzi-mascot-minimized";

export const MASCOT_ORDER = ["dj", "hype", "chill", "party", "focus", "sleep", "loading", "confused", "idle"];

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
  chill: {
    id: "chill",
    label: "Chill",
    src: _mascotAsset("sleep.jpg"),
    badge: "Chill",
    caption: "Modo tranquilo y relajado.",
  },
  party: {
    id: "party",
    label: "Party",
    src: _mascotAsset("party.jpg"),
    badge: "Party Live",
    caption: "Sala sincronizada con tus amigos.",
  },
  focus: {
    id: "focus",
    label: "Focus",
    src: _mascotAsset("dj.jpg"),
    badge: "Focus",
    caption: "Concentración y buen ritmo.",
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
  idle: {
    id: "idle",
    label: "Lista",
    src: _mascotAsset("confused.jpg"),
    badge: "En espera",
    caption: "¿Qué escuchamos ahora?",
  },
};

let _syncTimer = null;
let _watchRig = null;
let _watchRigKey = "";
let _watchRigKind = "rig2d";
let _hubRig = null;
let _hubRigKey = "";
let _hubRigKind = "rig2d";
let _hubIdleTimer = null;
let _hubIdleStartedAt = 0;
let _hubVisBound = false;
let _watchMouthBubble = null;

function _activeRig() {
  return state.view === "companion" ? (_hubRig || _watchRig) : (_watchRig || _hubRig);
}

function _getHubKeepAliveMs() {
  const raw = state.companion?.settings?.hubKeepAliveMinutes;
  const mins = typeof raw === "number" && Number.isFinite(raw)
    ? Math.max(0, Math.min(60, Math.floor(raw)))
    : 5;
  return mins * 60_000;
}

function _clearHubIdleTimer() {
  if (_hubIdleTimer) {
    clearTimeout(_hubIdleTimer);
    _hubIdleTimer = null;
  }
  _hubIdleStartedAt = 0;
}

function _destroyHubRig(clearDom = false) {
  _clearHubIdleTimer();
  if (_hubRig) {
    _hubRig.stop();
    _hubRig = null;
    _hubRigKey = "";
  }
  if (clearDom && state.view !== "companion" && typeof window !== "undefined" && typeof CustomEvent === "function") {
    try {
      window.dispatchEvent(new CustomEvent("playzi-companion-hub-unloaded"));
    } catch (_) {}
  }
}

function _pauseOrUnloadHubRig() {
  const ms = _getHubKeepAliveMs();
  if (!_hubRig) {
    if (ms <= 0 && state.view !== "companion" && typeof window !== "undefined" && typeof CustomEvent === "function") {
      try {
        window.dispatchEvent(new CustomEvent("playzi-companion-hub-unloaded"));
      } catch (_) {}
    }
    return;
  }
  _hubRig.setPaused?.(true);
  if (ms <= 0) {
    _destroyHubRig(true);
    return;
  }
  if (!_hubIdleTimer) {
    _hubIdleStartedAt = Date.now();
    _hubIdleTimer = setTimeout(() => {
      _hubIdleTimer = null;
      _hubIdleStartedAt = 0;
      if (state.view !== "companion" || document.hidden) _destroyHubRig(true);
    }, ms);
    _hubIdleTimer?.unref?.();
  }
}

export function shouldKeepCompanionHubMounted() {
  return Boolean(_getHubKeepAliveMs() > 0 && _hubRig && !state.trayHidden && !isFloatingCompanionActive());
}

function _ensureHubVisibilityBound() {
  if (_hubVisBound || typeof document === "undefined" || typeof document.addEventListener !== "function") return;
  _hubVisBound = true;
  document.addEventListener("visibilitychange", () => {
    if (_hubRig || state.view === "companion") _syncEmbeddedRig(false);
  });
}
let _watchMouthBubbleStage = null;
let _watchBubbleBound = false;
let _themeChangeBound = false;

function _ensureWatchBubbleBound() {
  if (_watchBubbleBound || typeof window === "undefined") return;
  _watchBubbleBound = true;
  window.addEventListener("playzi-companion-bubble", (ev) => {
    if (state.view === "companion" || isFloatingCompanionActive() || !mascotVisible()) return;
    const stageEl = document.querySelector(".watch-mascot-stage");
    if (!stageEl) return;
    if (_watchMouthBubbleStage !== stageEl) {
      _watchMouthBubble?.destroy?.();
      _watchMouthBubbleStage = stageEl;
      _watchMouthBubble = createMouthSpeechBubble(stageEl, {
        getAnchor: () => getActiveMascotMouthAnchor("watchMascotCanvas"),
        compact: true,
        safeTop: 8,
        onChipClick: (prompt) => {
          if (typeof _onAssistantCmd === "function") {
            void _onAssistantCmd({ type: "cmd", text: prompt, source: "watch_chip" });
          }
        },
      });
    }
    const d = ev?.detail || {};
    _watchMouthBubble?.show(d.reply || "", {
      emoji: d.emoji || "",
      ok: d.ok !== false,
      speaking: Boolean(d.speaking),
      chips: Array.isArray(d.quickChips) ? d.quickChips : [],
    });
  });
}
let _failedLive2dKey = "";
const _previewCaptureAttempted = new Set();
let _partyReaction = null;
let _partyReactionTimeout = null;
let _sessionReactionTimeout = null;
let _personalizedIdleGreeting = null;

export function setPersonalizedIdleGreeting(greeting) {
  if (!greeting || typeof greeting !== "object" || !String(greeting.text || "").trim()) {
    _personalizedIdleGreeting = null;
    return;
  }
  _personalizedIdleGreeting = {
    text: String(greeting.text).trim(),
    subtext: greeting.subtext ? String(greeting.subtext).trim() : null,
    mood: greeting.mood ? String(greeting.mood) : "idle",
    emoji: greeting.emoji ? String(greeting.emoji) : "🎧",
    chips: Array.isArray(greeting.chips) ? greeting.chips.slice(0, 2) : [],
    source: String(greeting.source || "default"),
  };
  if (mascotVisible()) {
    updateMascotWidgets();
  }
}

export function getPersonalizedIdleGreeting() {
  return _personalizedIdleGreeting;
}
let _lastDirective = null;
let _speakCadenceTimer = null;
let _companionChannel = null;
let _companionPushTimer = null;
let _companionAliveUntil = 0;
let _companionSuspended = false;
let _lastCompanionPushAt = 0;
let _lastCompanionPlaying = false;
let _lastFloatingBroadcast = false;
let _pendingOpenFloatingChat = false;
let _getChatSyncSnapshot = null;
let _getSustainedMoodFn = null;

export function setSustainedMoodProvider(fn) {
  _getSustainedMoodFn = typeof fn === "function" ? fn : null;
}

export function isFloatingCompanionActive() {
  return !_companionSuspended && Date.now() <= _companionAliveUntil;
}

function _emitFloatingStateIfChanged() {
  const active = isFloatingCompanionActive();
  if (active === _lastFloatingBroadcast) return;
  _lastFloatingBroadcast = active;
  if (typeof window !== "undefined" && typeof window.dispatchEvent === "function" && typeof CustomEvent === "function") {
    try {
      window.dispatchEvent(new CustomEvent("playzi-companion-floating-change", { detail: { active } }));
    } catch (_) {}
  }
}

const _reactionScheduler = new MascotReactionScheduler();
const _VALID_ASSISTANT_STATES = new Set(["idle", "listening", "thinking", "speaking"]);
const _skipTimestamps = [];
let _lastBehaviorTrackKey = "";
let _replayCount = 0;
let _favoriteBoostAt = 0;
const _sessionStartedAt = Date.now();
let _assistantState = "idle";
let _assistantLip = null;
let _onAssistantCmd = null;
const _seenAssistantCmdIds = new Set();

function _markAssistantCmdSeen(id) {
  const key = String(id || "").trim();
  if (!key) return false;
  if (_seenAssistantCmdIds.has(key)) return true;
  _seenAssistantCmdIds.add(key);
  if (_seenAssistantCmdIds.size > 60) {
    const oldest = _seenAssistantCmdIds.values().next().value;
    if (oldest !== undefined) _seenAssistantCmdIds.delete(oldest);
  }
  return false;
}

function _clearSpeakCadenceTimer() {
  if (_speakCadenceTimer) {
    clearTimeout(_speakCadenceTimer);
    _speakCadenceTimer = null;
  }
}

function _resetAssistantStateIfActive() {
  _clearSpeakCadenceTimer();
  if (_assistantState === "idle") return;
  _assistantState = "idle";
  if (typeof _onAssistantCmd === "function") {
    try {
      Promise.resolve(_onAssistantCmd({ type: "state", state: "idle" })).catch(() => {});
    } catch (_) {}
  }
}

// Called by multiple rigs on every draw. Only reclassify when metadata changes.
let lastStyle;
function currentPlaybackStyle() {
  const item = state.player.current;
  const hint = _isCurrentTrackSong();
  if (!lastStyle || lastStyle.title !== item?.title || lastStyle.channel !== item?.channel ||
      lastStyle.category !== item?.category || lastStyle.hint !== hint) {
    lastStyle = { title: item?.title, channel: item?.channel, category: item?.category, hint,
      style: playbackStyle(item, hint) };
  }
  return lastStyle.style;
}

function _currentBehaviorSnapshot() {
  const now = Date.now();
  while (_skipTimestamps.length && now - _skipTimestamps[0] > 20000) {
    _skipTimestamps.shift();
  }
  const favElapsed = _favoriteBoostAt > 0 ? now - _favoriteBoostAt : Infinity;
  const favoriteBoost = favElapsed < 120000 ? Math.max(0, 1 - favElapsed / 120000) : 0;
  return {
    skipStreak: _skipTimestamps.length,
    replayCount: _replayCount,
    favoriteBoost: Number(favoriteBoost.toFixed(3)),
    sessionMinutes: Math.max(0, Math.floor((now - _sessionStartedAt) / 60000)),
    audioOnly: Boolean(state.player?.audioOnly),
    playbackStyle: currentPlaybackStyle(),
    hourOfDay: new Date(now).getHours(),
    assistantState: _assistantState,
    ...(typeof _assistantLip === "object" && _assistantLip !== null
      ? { assistantLip: _assistantLip }
      : (Number.isFinite(_assistantLip) ? { assistantLip: _assistantLip } : {})),
  };
}

export function recordMascotBehavior(eventType, detail = {}) {
  const now = Date.now();
  if (eventType === "skip") {
    _skipTimestamps.push(now);
    if (_skipTimestamps.length > 6) _skipTimestamps.splice(0, _skipTimestamps.length - 6);
    if (_skipTimestamps.length >= 3) {
      notifyMascotSessionEvent("skip_streak");
    }
  } else if (eventType === "replay") {
    const key = String(detail.trackKey || state.player?.current?.videoId || state.player?.current?.url || "");
    if (key && key === _lastBehaviorTrackKey) {
      _replayCount += 1;
    } else {
      _lastBehaviorTrackKey = key;
      _replayCount = 1;
    }
    notifyMascotSessionEvent("replay");
  } else if (eventType === "track") {
    const key = String(detail.trackKey || state.player?.current?.videoId || state.player?.current?.url || "");
    if (key && key !== _lastBehaviorTrackKey) {
      _lastBehaviorTrackKey = key;
      _replayCount = 0;
    }
  } else if (eventType === "favorite") {
    _favoriteBoostAt = now;
    notifyMascotSessionEvent("favorite");
  }
  try {
    if (typeof window !== "undefined" && typeof window.dispatchEvent === "function") {
      window.dispatchEvent(new CustomEvent("playzi-mascot-behavior", { detail: { eventType, ...detail } }));
    }
  } catch (_) {}
}

export function setMascotAssistantState(nextState) {
  _clearSpeakCadenceTimer();
  const clean = _VALID_ASSISTANT_STATES.has(nextState) ? nextState : "idle";
  if (_assistantState === clean) return;
  _assistantState = clean;
  _watchMouthBubble?.setSpeaking?.(clean === "speaking");
  if (Date.now() <= _companionAliveUntil) _pushCompanionStateNow();
}

export function setMascotAssistantLip(level) {
  if (level && typeof level === "object") {
    _assistantLip = {
      open: Math.max(0, Math.min(1, Number(level.open) || 0)),
      form: Math.max(-0.8, Math.min(1, Number(level.form) || 0)),
      viseme: String(level.viseme || "closed"),
    };
    return;
  }
  _assistantLip = Number.isFinite(level) ? Math.max(0, Math.min(1, Number(level))) : null;
}

export function getActiveMascotMouthAnchor(canvasId = "") {
  const rig = canvasId === "companionHubCanvas" ? _hubRig : canvasId === "watchMascotCanvas" ? _watchRig : _activeRig();
  if (!rig || typeof rig.getMouthAnchor !== "function") return null;
  if (canvasId && rig.canvas?.id && rig.canvas.id !== canvasId) return null;
  return rig.getMouthAnchor();
}

export function getActiveRigCapabilities() {
  return companionAuditor.getCapabilityProfile();
}

export function setActivePackOverrides(packId, overrides) {
  const targetId = String(packId || state.companion?.settings?.activePackId || "default");
  if (!state.companion) {
    state.companion = { settings: {}, packs: [], activePack: null, live2dRuntimeReady: false };
  }
  if (!state.companion.settings || typeof state.companion.settings !== "object") {
    state.companion.settings = {};
  }
  if (!state.companion.settings.packOverrides || typeof state.companion.settings.packOverrides !== "object") {
    state.companion.settings.packOverrides = {};
  }
  if (overrides && typeof overrides === "object") {
    state.companion.settings.packOverrides[targetId] = overrides;
  } else {
    delete state.companion.settings.packOverrides[targetId];
  }
  const activeId = String(state.companion.settings.activePackId || "default");
  if (targetId === activeId) {
    let profile = null;
    if (typeof _watchRig?.setPackOverrides === "function") {
      profile = _watchRig.setPackOverrides(overrides || null) || profile;
    }
    if (typeof _hubRig?.setPackOverrides === "function") {
      profile = _hubRig.setPackOverrides(overrides || null) || profile;
    }
    if (profile) companionAuditor.setCapabilityProfile(profile);
  }
  if (Date.now() <= _companionAliveUntil) _pushCompanionStateNow();
}

export function previewActiveRigExpression(name, durationMs = 2500) {
  const exprName = String(name || "").trim();
  if (!exprName) return false;
  const rig = _activeRig();
  if (typeof rig?.previewExpression === "function") {
    return Boolean(rig.previewExpression(exprName, durationMs));
  }
  if (isFloatingCompanionActive() && _companionChannel) {
    try {
      _companionChannel.postMessage({
        type: "companion-preview-expression",
        name: exprName,
        durationMs,
      });
      return true;
    } catch (_) {}
  }
  return false;
}

export function previewActiveRigComplexEmotion(complexEmotion, { intensity = 0.9, durationSecs = 3.4 } = {}) {
  const kind = String(complexEmotion || "").trim();
  if (!kind) return null;
  const rig = _activeRig();
  if (typeof rig?.triggerReaction === "function") {
    const res = rig.triggerReaction(durationSecs, "none", { complexEmotion: kind, intensity });
    return res || { ok: true };
  }
  if (isFloatingCompanionActive() && _companionChannel) {
    try {
      _companionChannel.postMessage({
        type: "companion-preview-complex-emotion",
        complexEmotion: kind,
        intensity,
        durationSecs,
      });
      return { forwarded: true, complexEmotion: kind };
    } catch (_) {}
  }
  return null;
}

export function toggleActiveRigLayer(name, enabled = null) {
  const exprName = String(name || "").trim();
  if (!exprName) return { active: false, activeToggles: [] };
  const rig = _activeRig();
  if (typeof rig?.togglePersistentExpression === "function") {
    const res = rig.togglePersistentExpression(exprName, enabled);
    const prof = companionAuditor.getCapabilityProfile();
    if (prof) {
      companionAuditor.setCapabilityProfile({ ...prof, activeToggles: res.activeToggles });
    }
    return res;
  }
  if (isFloatingCompanionActive() && _companionChannel) {
    try {
      _companionChannel.postMessage({
        type: "companion-toggle-layer",
        name: exprName,
        enabled,
      });
      return { active: enabled !== false, forwarded: true, activeToggles: [] };
    } catch (_) {}
  }
  return { active: false, activeToggles: [] };
}

export function clearActiveRigLayers() {
  const rig = _activeRig();
  if (typeof rig?.clearPersistentToggles === "function") {
    const res = rig.clearPersistentToggles();
    const prof = companionAuditor.getCapabilityProfile();
    if (prof) {
      companionAuditor.setCapabilityProfile({ ...prof, activeToggles: [] });
    }
    return res;
  }
  if (isFloatingCompanionActive() && _companionChannel) {
    try {
      _companionChannel.postMessage({
        type: "companion-toggle-layer",
        clear: true,
      });
      return { activeToggles: [], forwarded: true };
    } catch (_) {}
  }
  return { activeToggles: [] };
}

export function dispatchPerformanceDirective(rawDirective = {}, options = {}) {
  const silent = options.silent === true;
  if (silent && (_assistantState !== "idle" || _reactionScheduler.getActive() ||
      state.companion?.settings?.reducedMotion || state.companion?.settings?.reactionsEnabled === false ||
      (typeof document !== "undefined" && document.body?.classList?.contains("no-animations")) ||
      (typeof window !== "undefined" && window.matchMedia?.("(prefers-reduced-motion: reduce)")?.matches))) return null;
  const dir = createPerformanceDirective(silent
    ? {...rawDirective, caption:"", emoji:"", speakCadenceMs:0, priority:0}
    : rawDirective, options);
  const sourceEvent = dir.source === "llm" || dir.source === "local_router"
    ? "assistant_reply"
    : dir.source === "user"
      ? "click"
      : dir.source === "party"
        ? "party_reaction"
        : String(options.eventType || rawDirective?.eventType || "assistant_reply");

  const reaction = silent ? null : _reactionScheduler.trigger(sourceEvent, {
    caption: dir.caption,
    mood: dir.mood,
    emoji: dir.emoji,
    gesture: dir.gesture,
    durationSecs: dir.durationSecs,
    priority: dir.priority,
    directiveId: dir.id,
  });

  const noActive = !_reactionScheduler.getActive();
  if (reaction || noActive) {
    if (reaction) {
      if (_sessionReactionTimeout) clearTimeout(_sessionReactionTimeout);
      _sessionReactionTimeout = setTimeout(() => {
        _sessionReactionTimeout = null;
        if (mascotVisible()) {
          _ensureWatchBubbleBound();
          updateMascotWidgets();
        }
      }, Math.round(reaction.durationSecs * 1000) + 60);
    }
    companionAuditor.recordDirective(dir, {
      status: "accepted",
      reason: reaction ? "" : "no_active_reaction",
    });
    const rigOpts = silent ? {silent:true} : {};
    if (dir.expression) rigOpts.expression = dir.expression;
    if (dir.complexEmotion) {
      rigOpts.complexEmotion = dir.complexEmotion;
      rigOpts.intensity = dir.intensity;
    }
    const rigResult = _activeRig()?.triggerReaction?.(
      dir.durationSecs,
      dir.gesture,
      Object.keys(rigOpts).length > 0 ? rigOpts : undefined,
    ) ?? null;
    if (rigResult) {
      companionAuditor.recordRigExecution(dir.id, rigResult);
    }
  } else {
    companionAuditor.recordDirective(dir, {
      status: "rejected",
      reason: "scheduler_suppressed",
    });
  }

  if (!options.voiceActive && dir.speakCadenceMs > 0 && (_assistantState !== "speaking" || _speakCadenceTimer)) {
    _clearSpeakCadenceTimer();
    _assistantState = "speaking";
    _speakCadenceTimer = setTimeout(() => {
      _speakCadenceTimer = null;
      if (_assistantState === "speaking") {
        _assistantState = "idle";
        _watchMouthBubble?.setSpeaking?.(false);
        if (Date.now() <= _companionAliveUntil) _pushCompanionStateNow();
      }
    }, dir.speakCadenceMs);
    _speakCadenceTimer?.unref?.();
  }

  _lastDirective = {
    silent,
    id: dir.id,
    ts: dir.ts,
    mood: dir.mood,
    gesture: dir.gesture,
    expression: dir.expression || null,
    complexEmotion: dir.complexEmotion || null,
    intensity: dir.complexEmotion ? dir.intensity : undefined,
    durationSecs: dir.durationSecs,
    emoji: dir.emoji,
    speakCadenceMs: dir.speakCadenceMs,
  };

  if (!silent && mascotVisible()) {
    _ensureWatchBubbleBound();
    updateMascotWidgets();
  }
  if (Date.now() <= _companionAliveUntil) _pushCompanionStateNow();
  return dir;
}

export function sendCompanionChatSync(payload) {
  if (!_companionChannel || !payload || typeof payload !== "object") return;
  try {
    _companionChannel.postMessage({
      type: "companion-chat-sync",
      messages: Array.isArray(payload.messages) ? payload.messages : [],
      chips: Array.isArray(payload.chips) ? payload.chips : undefined,
    });
  } catch (_) {}
}

export function sendCompanionAssistantReply(payload) {
  if (!_companionChannel || !payload || typeof payload !== "object") return;
  try {
    _companionChannel.postMessage({
      type: "companion-assistant-reply",
      requestId: String(payload.requestId || ""),
      directiveId: payload.directiveId ? String(payload.directiveId) : undefined,
      ok: Boolean(payload.ok),
      reply: String(payload.reply || ""),
      mood: payload.mood ? String(payload.mood) : undefined,
      emoji: payload.emoji ? String(payload.emoji) : undefined,
      gesture: payload.gesture ? String(payload.gesture) : undefined,
      expression: payload.expression ? String(payload.expression) : undefined,
      complexEmotion: payload.complexEmotion ? String(payload.complexEmotion) : undefined,
      intensity: Number.isFinite(payload.intensity) ? Number(payload.intensity) : undefined,
      durationSecs: Number.isFinite(payload.durationSecs) ? Number(payload.durationSecs) : undefined,
      speakCadenceMs: Number.isFinite(payload.speakCadenceMs) ? Number(payload.speakCadenceMs) : undefined,
      quickChips: Array.isArray(payload.quickChips) ? payload.quickChips : undefined,
      spontaneous: Boolean(payload.spontaneous),
      chips: Array.isArray(payload.chips) ? payload.chips : undefined,
      candidates: Array.isArray(payload.candidates) ? payload.candidates : undefined,
      candidateLayout: payload.candidateLayout ? String(payload.candidateLayout) : undefined,
      searchQuery: payload.searchQuery ? String(payload.searchQuery) : undefined,
      speak: Boolean(payload.speak),
      pendingAudio: Boolean(payload.pendingAudio),
    });
  } catch (_) {}
}

export function sendCompanionAssistantAudio(payload) {
  if (!_companionChannel || !payload || typeof payload !== "object") return;
  try {
    _companionChannel.postMessage({
      type: "companion-assistant-audio",
      requestId: String(payload.requestId || ""),
      audioBase64: payload.audioBase64 ? String(payload.audioBase64) : "",
      mimeType: payload.mimeType ? String(payload.mimeType) : "audio/mpeg",
      fallbackSystem: Boolean(payload.fallbackSystem),
    });
  } catch (_) {}
}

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

export function companionPackAssetUrl(packId = "default", relPath = "") {
  const base = companionPackBaseUrl(packId);
  const cleanRel = String(relPath || "").replace(/^\/+/, "");
  if (!cleanRel) return base;
  const encoded = cleanRel
    .split("/")
    .map((seg) => encodeURIComponent(seg))
    .join("/");
  return `${base}${encoded}`;
}

function _isDefaultCompanionPack() {
  const id = String(state.companion?.settings?.activePackId || "default").trim().toLowerCase();
  return !id || id === "default";
}

function _activeCompanionAvatarSrc(fallbackSrc) {
  const activePack = state.companion?.activePack || null;
  if (!activePack || !activePack.id || activePack.id === "default") return fallbackSrc;
  if (activePack.previewFile) {
    return companionPackAssetUrl(activePack.id, activePack.previewFile);
  }
  return fallbackSrc;
}

export function applyCompanionState(payload) {
  if (!payload || typeof payload !== "object") return;
  const prevActiveId = String(state.companion?.settings?.activePackId || "default");
  const prevRuntimeReady = Boolean(state.companion?.live2dRuntimeReady);
  const settings = payload.settings || state.companion?.settings || {};
  const packs = Array.isArray(payload.packs) ? payload.packs : (state.companion?.packs || []);
  const activePackId = String(settings.activePackId || "default");
  const activePack = payload.activePack
    || packs.find((p) => p.id === activePackId)
    || null;
  const live2dRuntimeReady = typeof payload.live2dRuntimeReady === "boolean"
    ? payload.live2dRuntimeReady
    : Boolean(state.companion?.live2dRuntimeReady);
  state.companion = { settings, packs, activePack, live2dRuntimeReady };

  if (activePackId !== prevActiveId || (live2dRuntimeReady && !prevRuntimeReady)) {
    _failedLive2dKey = "";
  }

  const baseUrl = companionPackBaseUrl(activePackId);
  const nextKind = activePack?.kind === "live2d" && activePack?.modelFile ? "live2d" : "rig2d";
  const nextRigPrefix = nextKind === "live2d"
    ? `${activePack.id}:live2d:${activePack.modelFile}:`
    : `${activePack?.id || "default"}:rig2d:`;
  const packDiffers = (key) => Boolean(key) && !key.startsWith(nextRigPrefix);
  const changedPack = nextKind === "rig2d"
    ? (setActiveMascotPack(activePackId, baseUrl, { broadcast: true }) || packDiffers(_watchRigKey) || packDiffers(_hubRigKey))
    : (packDiffers(_watchRigKey) || packDiffers(_hubRigKey));
  setMascotAccessibility({
    reducedMotion: Boolean(settings.reducedMotion),
    maxFps: Number(settings.maxFps || 0),
  });
  _reactionScheduler.configure({
    enabled: settings.reactionsEnabled !== false,
    cooldownMs: Number(settings.reactionCooldownMs ?? 1500),
    expressions: activePack?.expressions || {},
  });

  if (changedPack) {
    if (_watchRig) {
      _watchRig.stop();
      _watchRig = null;
      _watchRigKey = "";
    }
    if (_hubRig) {
      _destroyHubRig(state.view !== "companion");
    }
  } else if (_hubRig && (state.view !== "companion" || document.hidden)) {
    const newMs = _getHubKeepAliveMs();
    if (newMs <= 0) {
      _destroyHubRig(true);
    } else if (_hubIdleTimer) {
      const elapsed = _hubIdleStartedAt > 0 ? Math.max(0, Date.now() - _hubIdleStartedAt) : 0;
      const remaining = newMs - elapsed;
      if (remaining <= 0) {
        _destroyHubRig(true);
      } else {
        clearTimeout(_hubIdleTimer);
        _hubIdleTimer = setTimeout(() => {
          _hubIdleTimer = null;
          _hubIdleStartedAt = 0;
          if (state.view !== "companion" || document.hidden) _destroyHubRig(true);
        }, remaining);
        _hubIdleTimer?.unref?.();
      }
    }
  }
  if (mascotVisible()) {
    _ensureWatchBubbleBound();
    updateMascotWidgets();
  }
  if (Date.now() <= _companionAliveUntil) _pushCompanionStateNow();
}

export function notifyMascotSessionEvent(eventType, detail = {}) {
  if (!mascotVisible()) return null;
  const reaction = _reactionScheduler.trigger(eventType, detail);
  if (!reaction) return null;
  if (_sessionReactionTimeout) clearTimeout(_sessionReactionTimeout);
  _sessionReactionTimeout = setTimeout(() => {
    _sessionReactionTimeout = null;
    if (mascotVisible()) {
      _ensureWatchBubbleBound();
      updateMascotWidgets();
    }
  }, Math.round(reaction.durationSecs * 1000) + 60);
  _activeRig()?.triggerReaction(reaction.durationSecs, reaction.gesture || undefined);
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
  _mountWatchRig();
}

// State that changes infrequently is sent on explicit updates and as a
// periodic refresh. Keep per-tick audio, lip sync, playback and lyrics live.
let _lastFullSyncAt = 0;

function _companionPreferences(settings, audioOnly) {
  const syncSnap = typeof _getChatSyncSnapshot === "function" ? _getChatSyncSnapshot({ includeMessages: false }) : null;
  const chips = Array.isArray(syncSnap?.chips) && syncSnap.chips.length ? syncSnap.chips : undefined;
  const packId = String(settings.activePackId || "default");
  const activePack = state.companion?.activePack
    || (state.companion?.packs || []).find((p) => p.id === packId)
    || null;
  return {
    assistant: {
      djVoiceEnabled: Boolean(settings.djVoiceEnabled),
      llmEnabled: Boolean(settings.assistant?.llm?.enabled),
      llmLanguage: String(settings.assistant?.llm?.language || "es"),
      ttsMode: String(settings.assistant?.tts?.mode || "system"),
      ttsLanguage: String(settings.assistant?.tts?.language || "es"),
      ttsVoice: String(settings.assistant?.tts?.voice || ""),
      ttsSpeed: Number(settings.assistant?.tts?.speed ?? 1.0),
      audioOnly,
      ...(chips ? { chips } : {}),
    },
    pack: {
      id: packId,
      baseUrl: companionPackBaseUrl(packId),
      kind: activePack?.kind || "rig2d",
      modelFile: activePack?.modelFile || null,
      overrides: settings.packOverrides?.[packId] || null,
    },
    accessibility: {
      reducedMotion: Boolean(settings.reducedMotion),
      maxFps: Number(settings.maxFps || 0),
      perfProfile: document.body?.dataset?.perfProfile || "balanced",
      perfLite: document.body?.classList?.contains("perf-lite") || false,
      noAnimations: document.body?.classList?.contains("no-animations") || false,
    },
    theme: {
      color: document.documentElement.dataset.color || "pink",
      mode: document.documentElement.dataset.theme || "dark",
    },
  };
}

function _pushCompanionStateNow(periodic = false) {
  if (!_companionChannel || _companionSuspended) return;
  const m = resolveMascotState();
  _lastCompanionPushAt = Date.now();
  _lastCompanionPlaying = Boolean(m.isPlaying);
  const cur = state.player.current;
  const full = !periodic || _lastCompanionPushAt - _lastFullSyncAt >= 1000;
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
        personalityPreset: m.personalityPreset,
        behavior: m.behavior,
        lastDirective: _lastDirective,
      },
      ...(full ? _companionPreferences(state.companion?.settings || {}, m.behavior.audioOnly) : {}),
      track: cur ? { title: cur.title || "", channel: cur.channel || "" } : null,
      audio: getMascotAudioLevels(),
    });
    if (full) _lastFullSyncAt = _lastCompanionPushAt;
  } catch (_) {}
}

function _startCompanionPump() {
  if (_companionPushTimer) return;
  _companionPushTimer = setInterval(() => {
    const now = Date.now();
    if (now > _companionAliveUntil) {
      clearInterval(_companionPushTimer);
      _companionPushTimer = null;
      _resetAssistantStateIfActive();
      _emitFloatingStateIfChanged();
      _syncEmbeddedRig();
      return;
    }
    if (!_lastCompanionPlaying && now - _lastCompanionPushAt < 500) {
      return;
    }
    _pushCompanionStateNow(true);
  }, 66);
}

export function initCompanionBridge(onMediaAction, onAssistantCmd, getChatSyncSnapshot = null) {
  if (typeof onAssistantCmd === "function") {
    _onAssistantCmd = onAssistantCmd;
  }
  if (typeof getChatSyncSnapshot === "function") {
    _getChatSyncSnapshot = getChatSyncSnapshot;
  }
  if (!_themeChangeBound && typeof window !== "undefined") {
    _themeChangeBound = true;
    window.addEventListener("playzi-theme-changed", () => {
      if (Date.now() <= _companionAliveUntil) {
        _pushCompanionStateNow();
      }
    });
  }
  if (_companionChannel || typeof BroadcastChannel === "undefined") return;
  try {
    _companionChannel = new BroadcastChannel("playzi-companion");
    _companionChannel.onmessage = (ev) => {
      const msg = ev?.data;
      if (!msg || typeof msg !== "object") return;
      if (msg.type === "companion-hello" || msg.type === "companion-ping") {
        const wasAlive = isFloatingCompanionActive();
        _companionAliveUntil = Date.now() + 8000;
        if (!wasAlive) {
          _emitFloatingStateIfChanged();
          _syncEmbeddedRig();
        }
        _pushCompanionStateNow();
        _startCompanionPump();
        if (msg.type === "companion-hello") {
          if (typeof _getChatSyncSnapshot === "function") {
            const snap = _getChatSyncSnapshot();
            if (snap && (snap.messages?.length || snap.chips?.length)) {
              sendCompanionChatSync(snap);
            }
          }
          if (_pendingOpenFloatingChat) {
            _pendingOpenFloatingChat = false;
            try {
              _companionChannel.postMessage({ type: "companion-open-assistant", focus: true });
            } catch (_) {}
          }
        }
      } else if (msg.type === "companion-bye") {
        _companionAliveUntil = 0;
        if (_companionPushTimer) {
          clearInterval(_companionPushTimer);
          _companionPushTimer = null;
        }
        _resetAssistantStateIfActive();
        _emitFloatingStateIfChanged();
        _syncEmbeddedRig();
      } else if (msg.type === "companion-rig-execution") {
        if (msg.directiveId && msg.result && typeof msg.result === "object") {
          companionAuditor.recordRigExecution(msg.directiveId, msg.result);
        }
      } else if (msg.type === "companion-rig-capabilities") {
        if (msg.profile && typeof msg.profile === "object") {
          companionAuditor.setCapabilityProfile(msg.profile);
        }
      } else if (msg.type === "companion-click-through") {
        if (msg.enabled) {
          toast("Click-through activado · Desactívalo desde la bandeja o pulsando Compañera");
        }
      } else if (msg.type === "companion-assistant-state") {
        const nextSt = _VALID_ASSISTANT_STATES.has(msg.state) ? msg.state : "idle";
        _assistantState = nextSt;
        if (typeof _onAssistantCmd === "function") {
          _onAssistantCmd({ type: "state", state: nextSt });
        }
      } else if (msg.type === "companion-assistant-cmd") {
        if (msg.requestId && _markAssistantCmdSeen(msg.requestId)) return;
        if (typeof _onAssistantCmd === "function") {
          Promise.resolve(_onAssistantCmd({ ...msg, type: "cmd" })).catch((err) => {
            console.error("[companion-assistant] command handler failed:", err);
            const allowSpeak = Boolean(state.companion?.settings?.djVoiceEnabled && state.companion?.settings?.dj?.mode !== "silent");
            sendCompanionAssistantReply({
              requestId: String(msg.requestId || ""),
              ok: false,
              reply: err?.message ? String(err.message) : "No pude ejecutar ese comando.",
              mood: "confused",
              emoji: "⚠",
              speak: allowSpeak,
              pendingAudio: false,
            });
          });
        }
      } else if (msg.type === "companion-action") {
        if (msg.action === "react") {
          triggerMascotReaction(1.7);
        } else if (msg.action === "pet") {
          triggerMascotReaction(2.2, "pet");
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
      _emitFloatingStateIfChanged();
      _syncEmbeddedRig();
      _startCompanionPump();
      _pushCompanionStateNow();
      if (_pendingOpenFloatingChat && _companionChannel) {
        _pendingOpenFloatingChat = false;
        try {
          _companionChannel.postMessage({ type: "companion-open-assistant", focus: true });
        } catch (_) {}
      }
    } else {
      _pendingOpenFloatingChat = false;
      _companionAliveUntil = 0;
      if (_companionPushTimer) {
        clearInterval(_companionPushTimer);
        _companionPushTimer = null;
      }
      _emitFloatingStateIfChanged();
      _syncEmbeddedRig();
    }
    return active;
  } catch (err) {
    _pendingOpenFloatingChat = false;
    toast(err?.message || "No se pudo abrir la Compañera flotante", "err");
    return false;
  }
}

export async function openCompanionFloating({ openAssistant = false } = {}) {
  if (!IS_TAURI || !window.__TAURI__?.core?.invoke) {
    toast("La Compañera flotante solo está disponible en la app de escritorio");
    return false;
  }
  const wasAlive = isFloatingCompanionActive();
  if (openAssistant) {
    _pendingOpenFloatingChat = true;
  }
  const active = await toggleCompanionWindow(true);
  if (active && openAssistant) {
    if (wasAlive && _companionChannel) {
      _pendingOpenFloatingChat = false;
      try {
        _companionChannel.postMessage({ type: "companion-open-assistant", focus: true });
      } catch (_) {}
    }
    if (typeof _getChatSyncSnapshot === "function") {
      const snap = _getChatSyncSnapshot();
      if (snap && (snap.messages?.length || snap.chips?.length)) {
        sendCompanionChatSync(snap);
      }
    }
  }
  return active;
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
  if (state.player.audioVjs && !state.player.audioVjs.isDisposed()) {
    return Boolean(state.player.audioVjs.paused());
  }
  if (Boolean(state.player.audioOnly)) {
    const audio = document.querySelector("#view-watch audio");
    if (audio) return audio.paused;
  }
  if (state.player.vjs && !state.player.vjs.isDisposed()) {
    return Boolean(state.player.vjs.paused());
  }
  const webVideo = document.getElementById?.("webPlayerVideo") || document.querySelector?.("#webPlayerVideo");
  return webVideo ? Boolean(webVideo.paused) : true;
}

export function resolveMascotState() {
  const lyric = getActiveLyricState();
  const settings = state.companion?.settings || {};
  const baseLyric = {
    hasSyncedLyric: Boolean(lyric.synced),
    lyricText: lyric.text || "",
    nextLyricText: lyric.nextText || "",
    personalityPreset: normalizePersonalityPreset(settings.personalityPreset),
    behavior: _currentBehaviorSnapshot(),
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
    const base = MASCOT_MOODS.idle;
    const personalized = !state.player.current && _personalizedIdleGreeting?.text
      ? _personalizedIdleGreeting.text
      : null;
    return {
      ...baseLyric,
      mood: base.id,
      src: base.src,
      badge: state.player.current ? "En pausa" : base.badge,
      caption: state.player.current ? "En pausa. Pulsa play cuando quieras." : (personalized || base.caption),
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

  const sustained = typeof _getSustainedMoodFn === "function" ? _getSustainedMoodFn() : null;
  const sustainedKey = sustained?.currentMood && MASCOT_MOODS[sustained.currentMood]
    ? sustained.currentMood
    : "";
  const isSong = ["soft", "music"].includes(baseLyric.behavior.playbackStyle);
  const base = (sustainedKey && sustainedKey !== "idle" && sustainedKey !== "confused")
    ? MASCOT_MOODS[sustainedKey]
    : (isSong ? MASCOT_MOODS.hype : MASCOT_MOODS.dj);
  const allowBuiltinGif = _isDefaultCompanionPack();
  return {
    ...baseLyric,
    mood: base.id,
    src: base.src,
    gifSrc: allowBuiltinGif ? (base.gifSrc || "") : "",
    badge: isSong ? base.badge : (base.id === "focus" ? "Atenta" : "En reproducción"),
    caption: isSong ? base.caption : (sustained?.toneReason ? `Ahora: ${sustained.toneReason}.` : "Disfrutando el video contigo."),
    isPlaying: true,
  };
}

export function triggerMascotReaction(duration = 1.7, kind = "tap") {
  const rx = _reactionScheduler.trigger("click", { durationSecs: duration, gesture: kind });
  if (rx || !_reactionScheduler.getActive()) {
    _activeRig()?.triggerReaction(rx?.durationSecs ?? duration, kind);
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

async function _captureAndSavePackPreview(packId, controller) {
  if (!packId || packId === "default" || _previewCaptureAttempted.has(packId)) return;
  _previewCaptureAttempted.add(packId);
  const dataUrl = controller?.capturePreviewDataUrl?.(256);
  if (!dataUrl || !dataUrl.startsWith("data:image/png;base64,")) return;
  const pngBase64 = dataUrl.slice("data:image/png;base64,".length);
  try {
    const res = await api.post("/api/companion/packs/preview", { packId, pngBase64 });
    if (res?.state) {
      applyCompanionState(res.state);
      const thumbHost = document.querySelector(`[data-companion-thumb="${CSS.escape(packId)}"]`);
      const updated = (res.state.packs || []).find((p) => p.id === packId);
      if (thumbHost && updated?.previewFile) {
        const src = `${companionPackAssetUrl(packId, updated.previewFile)}?t=${Date.now()}`;
        thumbHost.innerHTML = `<img src="${escapeHtml(src)}" alt="${escapeHtml(updated.name || packId)}" loading="lazy" data-hide-on-error="1">`;
      }
    }
  } catch (_) {}
}

export function openCompanionFrame(packId) {
  const pack = state.companion?.packs?.find(p => p.id === packId);
  if (!pack?.modelFile || document.querySelector(".live2d-editor")) return;
  const dialog = document.createElement("dialog");
  dialog.className = "live2d-editor";
  dialog.setAttribute("aria-labelledby", "live2dEditorTitle");
  dialog.innerHTML = `
    <h3 id="live2dEditorTitle"></h3>
    <div class="watch-mascot-stage"><canvas class="watch-mascot-canvas"></canvas></div>
    <p role="status">Cargando modelo…</p>
    <div class="live2d-controls" hidden>
      <label>Zoom <input type="range" min="0.5" max="6" step="0.05" aria-label="Zoom de la compañera"></label>
      <output></output>
      <button type="button" title="Restablecer zoom y posición">Restablecer</button>
    </div>
    <footer>
      <button type="button" class="btn btn-subtle" disabled>Probar reacción</button>
      <button type="button" class="btn btn-primary" autofocus>Listo</button>
    </footer>`;
  dialog.querySelector("h3").textContent = "Encuadre · " + pack.name;
  const status = dialog.querySelector("p");
  const test = dialog.querySelector("footer button");
  const controller = new Live2DCompanionController(dialog.querySelector("canvas"), resolveMascotState, {
    packId,
    baseUrl: companionPackBaseUrl(packId),
    modelFile: pack.modelFile,
    packOverrides: state.companion?.settings?.packOverrides?.[packId] || null,
    controls: dialog.querySelector(".live2d-controls"),
    onReady() {
      status.textContent = "Arrastra el modelo para colocarlo. Los cambios se guardan automáticamente.";
      test.disabled = false;
    },
    onError(err) {
      status.textContent = "No se pudo cargar el modelo. " + (err?.message || "");
      controller.stop();
    },
  });
  test.onclick = () => controller.triggerReaction();
  dialog.querySelector(".btn-primary").onclick = () => dialog.close();
  dialog.onclose = () => {
    controller.stop();
    dialog.remove();
  };
  document.body.append(dialog);
  dialog.showModal();
  controller.start();
}

const _stageLoaderTimers = new WeakMap();

function _setEmbeddedStageLoading(stageEl, loading, subText = "") {
  if (!stageEl) return;
  const loaderEl = stageEl.querySelector?.(".comp-stage-loader");
  const prevTimer = _stageLoaderTimers.get(stageEl);
  if (prevTimer) {
    clearTimeout(prevTimer);
    _stageLoaderTimers.delete(stageEl);
  }
  if (loading && !stageEl.classList.contains("is-paused")) {
    if (subText && loaderEl) {
      const subEl = loaderEl.querySelector(".comp-stage-loader-sub");
      if (subEl) subEl.textContent = subText;
    }
    if (loaderEl) loaderEl.hidden = false;
    stageEl.classList.add("is-loading");
    return;
  }
  stageEl.classList.remove("is-loading");
  if (!loaderEl) return;
  const reduced = Boolean(state.companion?.settings?.reducedMotion)
    || document.body?.classList?.contains("no-animations")
    || Boolean(window.matchMedia?.("(prefers-reduced-motion: reduce)")?.matches);
  if (reduced || stageEl.classList.contains("is-paused")) {
    loaderEl.hidden = true;
    return;
  }
  const timer = setTimeout(() => {
    _stageLoaderTimers.delete(stageEl);
    if (!stageEl.classList.contains("is-loading")) loaderEl.hidden = true;
  }, 240);
  _stageLoaderTimers.set(stageEl, timer);
}

export function getEmbeddedCompanionView() {
  const rig = state.view === "companion" ? _hubRig : _watchRig;
  if (rig && typeof rig.getView === "function") {
    return rig.getView();
  }
  return null;
}

export function adjustEmbeddedCompanionView(opts = {}) {
  const rig = state.view === "companion" ? _hubRig : _watchRig;
  if (rig && typeof rig.adjustView === "function") {
    return rig.adjustView(opts);
  }
  return null;
}

function _emitEmbeddedViewChange(ctrl) {
  try {
    const view = ctrl?.getView?.() || null;
    window.dispatchEvent(new CustomEvent("playzi-companion-view-change", { detail: view }));
  } catch (_) {}
}

export function syncCompanionEmbeddedRig(useGif = false) {
  _syncEmbeddedRig(useGif);
}

function _mountWatchRig(useGif = false) {
  _syncEmbeddedRig(useGif);
}

function _syncEmbeddedRig(useGif = false) {
  _ensureHubVisibilityBound();
  const isPip = document.body.classList.contains("pip-mode");
  const floating = isFloatingCompanionActive();

  if (state.trayHidden || floating) {
    if (_watchRig) {
      _watchRig.stop();
      _watchRig = null;
      _watchRigKey = "";
    }
    _destroyHubRig(Boolean(state.trayHidden));
    return;
  }

  if (document.hidden) {
    if (_watchRig) {
      _watchRig.stop();
      _watchRig = null;
      _watchRigKey = "";
    }
    if (_hubRig) _pauseOrUnloadHubRig();
    return;
  }

  const mountRigOnCanvas = ({ isHub, canvas, cropMode, viewScope }) => {
    const stageEl = canvas.closest?.(".comp-hub-stage, .watch-mascot-stage") || null;
    const activePack = state.companion?.activePack || null;
    const rawWantLive2d = activePack?.kind === "live2d" && Boolean(activePack?.modelFile);
    const rawLive2dKey = rawWantLive2d ? `${activePack.id}:live2d:${activePack.modelFile}:${cropMode}:${viewScope}` : "";
    const wantLive2d = rawWantLive2d && rawLive2dKey !== _failedLive2dKey;
    const desiredKind = wantLive2d ? "live2d" : "rig2d";
    const desiredKey = wantLive2d
      ? rawLive2dKey
      : `${rawWantLive2d ? "default" : (activePack?.id || "default")}:rig2d:${cropMode}:${viewScope}`;

    const curRig = isHub ? _hubRig : _watchRig;
    const curKey = isHub ? _hubRigKey : _watchRigKey;
    const curKind = isHub ? _hubRigKind : _watchRigKind;
    const setRig = (r) => { if (isHub) _hubRig = r; else _watchRig = r; };
    const setKey = (k) => { if (isHub) _hubRigKey = k; else _watchRigKey = k; };
    const setKind = (k) => { if (isHub) _hubRigKind = k; else _watchRigKind = k; };
    const getKey = () => (isHub ? _hubRigKey : _watchRigKey);

    if (curRig && curRig.canvas === canvas && curKey === desiredKey) {
      curRig.setPaused?.(false);
      curRig.start();
      const ready = typeof curRig.isReady === "function" ? curRig.isReady() : true;
      if (ready) {
        _setEmbeddedStageLoading(stageEl, false);
        _emitEmbeddedViewChange(curRig);
      } else {
        _setEmbeddedStageLoading(stageEl, true, wantLive2d ? "Cargando modelo y texturas…" : "Cargando assets…");
      }
      return;
    }
    if (curRig) {
      curRig.stop();
      setRig(null);
    }
    if (wantLive2d || curKind !== desiredKind) {
      canvas = replaceCanvasFresh(canvas);
      setKind(desiredKind);
    }
    setKey(desiredKey);
    _setEmbeddedStageLoading(stageEl, true, wantLive2d ? "Cargando modelo y texturas…" : "Cargando assets…");
    if (wantLive2d) {
      const packId = activePack.id;
      const needsPreview = !activePack.previewFile;
      const ctrl = new Live2DCompanionController(canvas, () => resolveMascotState(), {
        onPet: () => {
          if (state.companion?.settings?.reactionsEnabled !== false) triggerMascotReaction(1.7, "pet");
        },
        packId,
        baseUrl: companionPackBaseUrl(packId),
        modelFile: activePack.modelFile,
        packOverrides: state.companion?.settings?.packOverrides?.[packId] || null,
        cropMode,
        viewScope,
        onReady: (readyCtrl) => {
          if (getKey() !== desiredKey) return;
          _setEmbeddedStageLoading(stageEl, false);
          _emitEmbeddedViewChange(readyCtrl);
          companionAuditor.setCapabilityProfile(readyCtrl.getCapabilityProfile?.() || null);
          if (needsPreview) {
            setTimeout(() => _captureAndSavePackPreview(packId, readyCtrl), 120);
          }
        },
        onError: (err) => {
          if (getKey() !== desiredKey) return;
          _failedLive2dKey = desiredKey;
          if (!state.companion?.live2dRuntimeReady) {
            toast("Instala live2dcubismcore.min.js en Configuración para mostrar modelos Live2D", "err");
          } else {
            toast(`No se pudo cargar el modelo Live2D: ${err?.message || "error interno"}`, "err");
          }
          (isHub ? _hubRig : _watchRig)?.stop();
          const fresh = replaceCanvasFresh(canvas);
          setKind("rig2d");
          const fallbackKey = `default:rig2d:${cropMode}:${viewScope}`;
          setKey(fallbackKey);
          setActiveMascotPack("default");
          _setEmbeddedStageLoading(stageEl, true, "Cargando assets…");
          const fallbackCtrl = new MascotRigController(fresh, () => resolveMascotState(), {
            cropMode,
            viewScope,
            onReady: (readyCtrl) => {
              if (getKey() !== fallbackKey) return;
              _setEmbeddedStageLoading(stageEl, false);
              _emitEmbeddedViewChange(readyCtrl);
              companionAuditor.setCapabilityProfile(readyCtrl.getCapabilityProfile?.() || null);
            },
            onError: () => {
              if (getKey() !== fallbackKey) return;
              _setEmbeddedStageLoading(stageEl, false);
            },
          });
          setRig(fallbackCtrl);
          fallbackCtrl.start();
        },
      });
      setRig(ctrl);
      ctrl.start();
    } else {
      const ctrl = new MascotRigController(canvas, () => resolveMascotState(), {
        cropMode,
        viewScope,
        onReady: (readyCtrl) => {
          if (getKey() !== desiredKey) return;
          _setEmbeddedStageLoading(stageEl, false);
          _emitEmbeddedViewChange(readyCtrl);
          companionAuditor.setCapabilityProfile(readyCtrl.getCapabilityProfile?.() || null);
        },
        onError: () => {
          if (getKey() !== desiredKey) return;
          _setEmbeddedStageLoading(stageEl, false);
        },
      });
      setRig(ctrl);
      ctrl.start();
    }
  };

  if (state.view === "companion") {
    if (_watchRig) {
      _watchRig.stop();
      _watchRig = null;
      _watchRigKey = "";
    }
    _clearHubIdleTimer();
    const hubCanvas = document.getElementById("companionHubCanvas");
    if (hubCanvas) {
      mountRigOnCanvas({ isHub: true, canvas: hubCanvas, cropMode: "full", viewScope: "hub" });
    }
    return;
  }

  _pauseOrUnloadHubRig();

  if (state.view === "watch" && !isPip && !useGif && mascotVisible() && !isMascotMinimized()) {
    const watchCanvas = document.getElementById("watchMascotCanvas");
    if (watchCanvas) {
      _destroyHubRig(true);
      mountRigOnCanvas({ isHub: false, canvas: watchCanvas, cropMode: "bust", viewScope: "" });
      return;
    }
  }

  if (_watchRig) {
    _watchRig.stop();
    _watchRig = null;
    _watchRigKey = "";
  }
}

const _REACTION_BADGE_ICONS = {
  "▶": () => PLAYER_ICONS.play(11),
  "⏸": () => PLAYER_ICONS.pause(11),
  "★": () => UI_ICONS.star(12),
  "♪": () => PLAYER_ICONS.lyrics(12),
  "✓": () => UI_ICONS.check(12),
  "✦": () => UI_ICONS.sparkles(12),
};

function _mascotBadgeHtml(badgeText) {
  const raw = String(badgeText || "");
  for (const [glyph, iconFn] of Object.entries(_REACTION_BADGE_ICONS)) {
    if (raw.startsWith(`${glyph} `)) {
      return `${iconFn()}<span>${escapeHtml(raw.slice(glyph.length + 1))}</span>`;
    }
  }
  return escapeHtml(raw);
}

export function watchMascotCardHtml() {
  const m = resolveMascotState();
  const minimized = isMascotMinimized();
  const hasGif = Boolean(m.gifSrc);
  const partyActive = Boolean(state.party?.active);
  const companionBtn = IS_TAURI
    ? `<button type="button" class="watch-mascot-min-btn" data-companion-toggle="1" title="Abrir/ocultar Compañera flotante en escritorio" aria-label="Compañera flotante">${UI_ICONS.popout(14)}</button>`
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
          <span class="watch-mascot-badge" id="watchMascotBadge" data-badge-raw="${escapeHtml(m.badge)}">${_mascotBadgeHtml(m.badge)}</span>
        </div>
        <div style="display:flex;align-items:center;gap:4px">
          ${companionBtn}
          <button type="button" class="watch-mascot-min-btn" id="watchMascotMinBtn" data-mascot-minimize="1" aria-expanded="${minimized ? "false" : "true"}" title="${minimized ? "Mostrar compañera" : "Minimizar compañera"}">
            <span class="watch-mascot-min-chevron" aria-hidden="true">${UI_ICONS.chevronDown(14)}</span>
          </button>
        </div>
      </div>
      <div class="watch-mascot-collapsible">
        <div class="watch-mascot-stage" data-mascot-react="1" tabindex="0" role="button" aria-label="Interactuar con tu compañera" title="Haz clic para interactuar con tu compañera">
          <canvas id="watchMascotCanvas" class="watch-mascot-canvas" aria-label="Compañera Playzi 2D"></canvas>
          <div class="comp-stage-loader comp-stage-loader--compact" id="watchMascotLoader" role="status" aria-live="polite" hidden>
            <div class="comp-stage-loader-ring" aria-hidden="true">${COMPANION_SPINNER_SVG}</div>
            <div class="comp-stage-loader-title">Cargando compañera…</div>
            <div class="comp-stage-loader-sub">Preparando assets</div>
          </div>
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
  const avatarSrc = _activeCompanionAvatarSrc(m.src);
  return `
    <button type="button" class="mini-mascot-wrap${m.isPlaying ? " is-playing" : ""}" id="miniMascotBtn" data-mascot-react="1" title="Compañera Playzi (${escapeHtml(m.badge)})">
      <img id="miniMascotImg" class="mini-mascot-img" src="${escapeHtml(avatarSrc)}" alt="Compañera Playzi">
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
    _syncEmbeddedRig(hasGif);
    if (state.trayHidden) releaseMascotRigNow();
    const badge = document.getElementById("watchMascotBadge");
    if (badge && badge.dataset.badgeRaw !== m.badge) {
      badge.dataset.badgeRaw = m.badge;
      badge.innerHTML = _mascotBadgeHtml(m.badge);
    }
    const caption = document.getElementById("watchMascotCaption");
    if (caption && caption.textContent !== m.caption) caption.textContent = m.caption;
  } else if (state.view === "companion" || document.getElementById("companionHubCanvas")) {
    _syncEmbeddedRig(false);
  } else if (_watchRig) {
    _watchRig.stop();
    _watchRig = null;
    _watchRigKey = "";
  }

  const miniBtn = document.getElementById("miniMascotBtn");
  if (miniBtn) {
    miniBtn.classList.toggle("is-playing", m.isPlaying);
    miniBtn.title = `Compañera Playzi (${m.badge})`;
    const miniImg = document.getElementById("miniMascotImg");
    const avatarSrc = _activeCompanionAvatarSrc(m.src);
    if (miniImg && miniImg.getAttribute("src") !== avatarSrc) {
      miniImg.setAttribute("src", avatarSrc);
    }
  }
}

let _mascotKbdBound = false;
export function startMascotSync() {
  if (!_mascotKbdBound) {
    _mascotKbdBound = true;
    document.addEventListener("keydown", (ev) => {
      if (ev.key !== "Enter" && ev.key !== " ") return;
      const stage = ev.target?.closest?.(".watch-mascot-stage[data-mascot-react]");
      if (!stage) return;
      ev.preventDefault();
      stage.click();
    });
  }
  if (_syncTimer || (!mascotVisible() && state.view !== "companion")) return;
  document.addEventListener("visibilitychange", updateMascotWidgets);
  _syncTimer = setInterval(() => {
    if (document.hidden) return;
    if (!mascotVisible() && state.view !== "companion") {
      stopMascotSync();
      return;
    }
    if (_watchRig || document.getElementById("watchMascotCard") || document.getElementById("miniMascotBtn") || document.getElementById("companionHubCanvas")) {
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
    _watchRigKey = "";
  }
  if (!isMascotEnabled() || state.trayHidden) {
    _destroyHubRig(true);
  }
  if (!mascotVisible()) {
    releaseMascotRigNow();
  }
}
