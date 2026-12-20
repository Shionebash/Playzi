import { api } from "./api.js";
import { getMascotAudioLevels } from "./player/audio.js";
import { _currentPlaybackPosition, _getAudioEl, applyRustQueueSession } from "./player/engine.js";
import { getActiveLyricState } from "./player/lyrics.js";
import { resolveMascotState } from "./player/mascot.js";
import { IS_TAURI, state } from "./state.js";
import { escapeHtml, toast } from "./utils.js";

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
    playbackRate: Number(state.player.vjs?.playbackRate?.() || _getAudioEl()?.playbackRate || 1) || 1,
    audioOnly: Boolean(state.player.audioOnly),
    shuffle: Boolean(state.player.shuffle),
    repeat: String(state.player.repeat || "none"),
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
  const wasRunning = Boolean(state.localServer?.running);
  state.localServer = status;
  _syncPumpCadence();
  if (typeof _onStatusUiRefresh === "function") _onStatusUiRefresh();
  if (status.running && !wasRunning) {
    refreshLocalServerDevices().catch(() => {});
  }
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

export async function refreshLocalServerDevices() {
  try {
    const res = await api.get("/api/local-server/devices");
    if (res && typeof res === "object") {
      state.localServerDevices = Array.isArray(res.devices) ? res.devices : [];
      state.localServerPendingPairings = Array.isArray(res.pendingPairings) ? res.pendingPairings : [];
      state.localServerPeers = Array.isArray(res.discoveredPeers) ? res.discoveredPeers : [];
      if (state.localServer && typeof res.discoveryActive === "boolean") {
        state.localServer.discoveryActive = res.discoveryActive;
      }
      if (typeof _onStatusUiRefresh === "function") _onStatusUiRefresh();
    }
    return res;
  } catch (_) {
    return null;
  }
}

function _closePairingModalIfMatching(requestId) {
  const modalRoot = document.getElementById("modalRoot");
  if (!modalRoot) return;
  const modal = modalRoot.querySelector("[data-connect-pair-modal]");
  if (modal && (!requestId || modal.getAttribute("data-connect-pair-modal") === requestId)) {
    modalRoot.innerHTML = "";
  }
}

export async function respondPairingRequest(requestId, accept, role = "controller") {
  if (!requestId) return null;
  try {
    const res = await api.post("/api/local-server/pair/respond", {
      requestId,
      accept: Boolean(accept),
      role: String(role || "controller"),
    });
    if (res && typeof res === "object") {
      if (Array.isArray(res.devices)) state.localServerDevices = res.devices;
      if (Array.isArray(res.pendingPairings)) state.localServerPendingPairings = res.pendingPairings;
    }
    _closePairingModalIfMatching(requestId);
    if (typeof _onStatusUiRefresh === "function") _onStatusUiRefresh();
    toast(accept ? "Dispositivo vinculado" : "Solicitud rechazada");
    return res;
  } catch (err) {
    toast(err?.message || "No se pudo responder a la solicitud", "err");
    return null;
  }
}

export async function updatePairedDeviceRole(deviceId, role) {
  if (!deviceId) return null;
  try {
    const res = await api.post("/api/local-server/devices/role", {
      deviceId,
      role: String(role || "controller"),
    });
    if (res && Array.isArray(res.devices)) state.localServerDevices = res.devices;
    if (typeof _onStatusUiRefresh === "function") _onStatusUiRefresh();
    toast("Permisos actualizados");
    return res;
  } catch (err) {
    toast(err?.message || "No se pudo cambiar el rol", "err");
    return null;
  }
}

export async function revokePairedDevice(deviceId) {
  if (!deviceId) return null;
  try {
    const res = await api.post("/api/local-server/devices/revoke", { deviceId });
    if (res && Array.isArray(res.devices)) state.localServerDevices = res.devices;
    if (typeof _onStatusUiRefresh === "function") _onStatusUiRefresh();
    toast("Dispositivo revocado");
    return res;
  } catch (err) {
    toast(err?.message || "No se pudo revocar el dispositivo", "err");
    return null;
  }
}

export async function deletePairedDevice(deviceId) {
  if (!deviceId) return null;
  try {
    const res = await api.post("/api/local-server/devices/delete", { deviceId });
    if (res && Array.isArray(res.devices)) state.localServerDevices = res.devices;
    if (typeof _onStatusUiRefresh === "function") _onStatusUiRefresh();
    return res;
  } catch (err) {
    toast(err?.message || "No se pudo eliminar el dispositivo", "err");
    return null;
  }
}

export async function scanLocalServerPeers() {
  try {
    const res = await api.post("/api/local-server/discovery/scan", {});
    if (res && typeof res === "object") {
      state.localServerPeers = Array.isArray(res.peers) ? res.peers : [];
      if (state.localServer && typeof res.active === "boolean") {
        state.localServer.discoveryActive = res.active;
      }
      if (typeof _onStatusUiRefresh === "function") _onStatusUiRefresh();
    }
    return res;
  } catch (err) {
    toast(err?.message || "No se pudo escanear la red local", "err");
    return null;
  }
}

export async function pullTransferFromPeer(peerUrl, token) {
  const cleanUrl = String(peerUrl || "").trim();
  const cleanToken = String(token || "").trim();
  if (!cleanUrl || !cleanToken) {
    toast("Introduce la URL del equipo y el token/PIN", "err");
    return null;
  }
  try {
    const res = await api.post("/api/local-server/transfer/pull", {
      peerUrl: cleanUrl,
      token: cleanToken,
    });
    if (res?.queueSnapshot) {
      applyRustQueueSession(res.queueSnapshot, { showMini: true });
    }
    toast("Sesión transferida desde otro equipo");
    return res;
  } catch (err) {
    toast(err?.message || "No se pudo transferir la reproducción", "err");
    return null;
  }
}

export function onLocalServerPairingRequested(req) {
  if (!req || typeof req !== "object" || !req.requestId) return;
  const list = Array.isArray(state.localServerPendingPairings)
    ? state.localServerPendingPairings
    : [];
  const next = list.filter((p) => p.requestId !== req.requestId);
  next.push(req);
  state.localServerPendingPairings = next;
  if (typeof _onStatusUiRefresh === "function") _onStatusUiRefresh();

  const modalRoot = document.getElementById("modalRoot");
  if (modalRoot && !modalRoot.innerHTML.trim()) {
    const roleId = `pairRole_${String(req.requestId).replace(/[^a-zA-Z0-9_-]/g, "")}`;
    modalRoot.innerHTML = `
      <div class="modal-backdrop" data-connect-pair-modal="${escapeHtml(req.requestId)}">
        <div class="modal" style="max-width:420px">
          <div class="modal-hdr">
            <h3 style="margin:0">Solicitud de vinculación</h3>
          </div>
          <div style="font-size:13px;color:var(--tx2);line-height:1.45;margin:10px 0">
            <strong style="color:var(--tx)">${escapeHtml(req.name || "Dispositivo móvil")}</strong>
            (${escapeHtml(req.peerIp || "LAN")}) quiere conectarse a tu sesión de Playzi.
          </div>
          <label style="display:flex;flex-direction:column;gap:4px;font-size:12px;color:var(--tx2);margin-bottom:14px">
            Permisos
            <select class="form-input" id="${escapeHtml(roleId)}" data-connect-pair-role-select="${escapeHtml(req.requestId)}">
              <option value="controller" selected>Control total</option>
              <option value="contributor">Colaborador (añadir a cola y reaccionar)</option>
              <option value="viewer">Solo lectura</option>
            </select>
          </label>
          <div style="display:flex;justify-content:flex-end;gap:8px">
            <button class="btn btn-ghost" type="button" data-connect-pair-respond="${escapeHtml(req.requestId)}" data-accept="0">Rechazar</button>
            <button class="btn btn-primary" type="button" data-connect-pair-respond="${escapeHtml(req.requestId)}" data-accept="1">Aprobar</button>
          </div>
        </div>
      </div>`;
  } else {
    toast(`Solicitud de vinculación: ${req.name || "Dispositivo"} (Configuración → Control Remoto)`);
  }
}

export function onLocalServerDevicesChanged() {
  refreshLocalServerDevices().catch(() => {});
}

export function onLocalServerTransferCompleted(payload) {
  const target = payload?.targetName || "otro dispositivo";
  toast(`Reproducción transferida a ${target}`);
}

export function initLocalServerBridge() {
  if (!IS_TAURI) return;
  refreshLocalServerStatus().catch(() => {});
  refreshLocalServerDevices().catch(() => {});
  window.addEventListener("playzi-lyric-change", () => {
    if (state.localServer?.running) _pushNowPlaying();
  });
}
