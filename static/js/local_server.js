import { api } from "./api.js";
import { getMascotAudioLevels } from "./player/audio.js";
import { _currentPlaybackPosition, _getAudioEl } from "./player/engine.js";
import { getActiveLyricState } from "./player/lyrics.js";
import { resolveMascotState } from "./player/mascot.js";
import { IS_TAURI, state } from "./state.js";
import { toast } from "./utils.js";

let _pushTimer = null;
let _pushIntervalMs = 0;
let _pushInFlight = false;
let _onStatusUiRefresh = null;

function _publicThumbUrl(item) {
  const raw = String(item?.thumb || item?.thumbnail || "");
  if (raw.startsWith("https://") || raw.startsWith("http://")) {
    if (!raw.includes("playzi-thumb.localhost")) return raw;
  }
  const vid = String(item?.videoId || item?.id || "").trim();
  if (/^[a-zA-Z0-9_-]{11}$/.test(vid)) {
    return `https://i.ytimg.com/vi/${vid}/hqdefault.jpg`;
  }
  return "";
}

function _buildSnapshot() {
  const cur = state.player.current;
  const native = state.player.native;
  const pos = _currentPlaybackPosition();
  const lyric = getActiveLyricState();
  const mascot = resolveMascotState ? resolveMascotState() : {};
  const audioEl = _getAudioEl();

  let volume = 0.8;
  let muted = false;
  if (native?.active) {
    volume = Number.isFinite(Number(native.volume)) ? Number(native.volume) / 100 : 0.8;
    muted = Boolean(native.muted);
  } else if (state.player.sourceContext === "music" || state.player.audioOnly) {
    if (audioEl) {
      volume = Number.isFinite(audioEl.volume) ? audioEl.volume : 0.8;
      muted = Boolean(audioEl.muted);
    }
  } else if (state.player.vjs && !state.player.vjs.isDisposed()) {
    volume = Number.isFinite(state.player.vjs.volume()) ? state.player.vjs.volume() : 0.8;
    muted = Boolean(state.player.vjs.muted());
  }

  const queue = (state.player.queue || []).slice(0, 40).map((it, idx) => ({
    index: idx,
    title: String(it?.title || "Sin título"),
    artist: String(it?.channel || it?.artist || ""),
    videoId: String(it?.videoId || it?.id || ""),
    thumbUrl: _publicThumbUrl(it),
    duration: Number(it?.duration) || 0,
  }));

  const hasClients = Number(state.localServer?.connectedClients || 0) > 0;
  const audio = hasClients
    ? getMascotAudioLevels()
    : { bass: 0, mid: 0, high: 0, energy: 0, active: false };

  return {
    active: Boolean(cur || native?.active),
    title: String(cur?.title || native?.title || ""),
    artist: String(cur?.channel || cur?.artist || ""),
    videoId: String(cur?.videoId || cur?.id || ""),
    thumbUrl: _publicThumbUrl(cur),
    progress: Number.isFinite(pos.currentTime) ? pos.currentTime : 0,
    duration: Number.isFinite(pos.duration) ? pos.duration : Number(cur?.duration) || 0,
    paused: Boolean(pos.paused),
    volume: Math.max(0, Math.min(1, volume)),
    muted,
    lyricLine: String(lyric?.lyricText || ""),
    nextLyricLine: String(lyric?.nextLyricText || ""),
    hasSyncedLyric: Boolean(lyric?.hasSyncedLyric),
    mascotMood: String(mascot?.mood || (pos.paused ? "confused" : "groove")),
    mascotBadge: String(mascot?.badge || ""),
    reactionEmoji: String(mascot?.reactionEmoji || ""),
    audio: {
      bass: Number(audio?.bass) || 0,
      mid: Number(audio?.mid) || 0,
      high: Number(audio?.high) || 0,
      energy: Number(audio?.energy) || 0,
      active: Boolean(audio?.active),
    },
    ambientEnabled: Boolean(state.config?.dynamicAmbientLight),
    accentColor: getComputedStyle(document.documentElement).getPropertyValue("--accent").trim() || "",
    queueIndex: Number(state.player.index) || 0,
    queue,
  };
}

async function _pushNowPlaying() {
  if (!IS_TAURI || !state.localServer?.running || _pushInFlight) return;
  _pushInFlight = true;
  try {
    const res = await api.post("/api/local-server/now-playing", _buildSnapshot());
    if (res && typeof res.connectedClients === "number" && state.localServer) {
      if (state.localServer.connectedClients !== res.connectedClients) {
        state.localServer.connectedClients = res.connectedClients;
        _syncPumpCadence();
      }
    }
  } catch (_) {
    // Ignore transient IPC errors
  } finally {
    _pushInFlight = false;
  }
}

function _syncPumpCadence() {
  const running = Boolean(state.localServer?.running);
  const clients = Number(state.localServer?.connectedClients || 0);
  const desiredMs = !running ? 0 : clients > 0 ? 66 : 1000;
  if (desiredMs === _pushIntervalMs) return;
  if (_pushTimer) {
    clearInterval(_pushTimer);
    _pushTimer = null;
  }
  _pushIntervalMs = desiredMs;
  if (desiredMs > 0) {
    _pushNowPlaying();
    _pushTimer = setInterval(_pushNowPlaying, desiredMs);
  }
}

export function setLocalServerStatusRefreshHook(fn) {
  _onStatusUiRefresh = fn;
}

export function onLocalServerStatus(status) {
  if (!status || typeof status !== "object") return;
  state.localServer = status;
  _syncPumpCadence();
  if (typeof _onStatusUiRefresh === "function") _onStatusUiRefresh();
}

export function onLocalServerClients(count) {
  if (!state.localServer) return;
  state.localServer.connectedClients = Math.max(0, Number(count) || 0);
  _syncPumpCadence();
  if (typeof _onStatusUiRefresh === "function") _onStatusUiRefresh();
}

export async function refreshLocalServerStatus() {
  if (!IS_TAURI) return null;
  try {
    const st = await api.get("/api/local-server/status");
    onLocalServerStatus(st);
    return st;
  } catch (_) {
    return null;
  }
}

export async function regenerateLocalServerPin() {
  if (!IS_TAURI) return null;
  try {
    const st = await api.post("/api/local-server/regenerate-pin", {});
    onLocalServerStatus(st);
    toast("Nuevo PIN generado");
    return st;
  } catch (err) {
    toast(err?.message || "No se pudo regenerar el PIN", "err");
    return null;
  }
}

export function initLocalServerBridge() {
  if (!IS_TAURI) return;
  refreshLocalServerStatus().catch(() => {});
  window.addEventListener("playzi-lyric-change", () => {
    if (state.localServer?.running) _pushNowPlaying();
  });
}
