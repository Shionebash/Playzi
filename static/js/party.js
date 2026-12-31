import { api } from "./api.js";
import { _getAudioEl, loadWebPlayerItem } from "./player/engine.js";
import { _markQueueItemsAdded, _scheduleAddedQueuePrefetch } from "./player/prefetch.js";
import {
  _loadMoreCommentReplies,
  _loadVideoComments,
  _renderWatchDescription,
  _toggleCommentReplies,
  _updateWatchQueue,
  _updateWatchUsers,
} from "./player/watch_ui.js";
import { $, IS_TAURI, runtime, state } from "./state.js";
import { setTheme, setView } from "./theme.js";
import { escapeHtml, normalizeThumbUrl, toast } from "./utils.js";
import {
  checkForAppUpdates,
  renderCollections,
  renderConfig,
  renderHistory,
  renderLibrary,
} from "./views/library.js";
import { openUpdateModal } from "./views/update_modal.js";

let _discordPresenceTimer = null;

let _discordLastSentKey = "";

export function _onDiscordStateUpdate(snap) {
  if (!snap) return;
  state.discord = {
    ...state.discord,
    ...snap,
    pendingJoinRequests: Array.isArray(snap.pendingJoinRequests) ? snap.pendingJoinRequests : [],
  };
  if (state.view === "config") renderConfig();
  if (state.view === "party") renderParty();
  if (state.view === "watch") _updateWatchPartyBar();
}

export async function _refreshDiscordStatus() {
  if (!IS_TAURI) return;
  try {
    const snap = await api.get("/api/discord/status");
    _onDiscordStateUpdate(snap);
  } catch (_) {}
}

function _sanitizeDuration(raw) {
  const n = Number(raw);
  return Number.isFinite(n) && n > 0 ? n : 0;
}

function _getCurrentMediaDuration() {
  if (state.player.libmpvActive) {
    return _sanitizeDuration(state.player.libmpvState?.durationSecs);
  }
  if (state.player.audioVjs && !state.player.audioVjs.isDisposed()) {
    return _sanitizeDuration(state.player.audioVjs.duration());
  }
  const isAudio = Boolean(state.player.audioOnly);
  if (isAudio) {
    const audio = _getAudioEl();
    if (audio) return _sanitizeDuration(audio.duration);
  }
  if (state.player.vjs && !state.player.vjs.isDisposed()) {
    return _sanitizeDuration(state.player.vjs.duration());
  }
  const webVideo = typeof document !== "undefined" ? document.getElementById?.("webPlayerVideo") : null;
  return webVideo ? _sanitizeDuration(webVideo.duration) : 0;
}

export function _syncDiscordMediaPresence(immediate = false) {
  if (!IS_TAURI) return;
  const send = () => {
    const item = state.player.current;
    if (!item || !item.title) {
      if (_discordLastSentKey === "inactive" && !immediate) return;
      _discordLastSentKey = "inactive";
      api.post("/api/discord/presence", { active: false }).catch(() => {});
      return;
    }
    const media = _getCurrentMediaState();
    const duration = _getCurrentMediaDuration();
    const isAudio = Boolean(state.player.audioOnly);
    const thumb = normalizeThumbUrl(item.thumbnail || "");
    const payload = {
      active: true,
      title: String(item.title || ""),
      channel: String(item.channel || ""),
      thumbnail: /^https?:\/\//i.test(thumb) ? thumb : "",
      url: String(item.url || ""),
      playlistUrl: String(state.player.playlistUrl || ""),
      isPlaying: Boolean(media.isPlaying),
      isAudio: Boolean(isAudio),
      positionSecs: Number.isFinite(media.positionSecs) ? Math.max(0, media.positionSecs) : 0,
      durationSecs: Number.isFinite(duration) ? Math.max(0, duration) : 0,
    };
    const key = `${payload.url}|${payload.playlistUrl}|${payload.title}|${payload.isPlaying}|${payload.isAudio}|${Math.round(payload.positionSecs / 5)}|${Math.round(payload.durationSecs)}`;
    if (!immediate && key === _discordLastSentKey) return;
    _discordLastSentKey = key;
    api.post("/api/discord/presence", payload).catch(() => {});
  };
  clearTimeout(_discordPresenceTimer);
  if (immediate) {
    send();
  } else {
    _discordPresenceTimer = setTimeout(send, 250);
  }
}

// ── Watch Party / Sesión Compartida ──────────────────────────────────────────

let _applyingPartySyncTimer = null;

let _partyHeartbeatTimer = null;

let _partyViewPollTimer = null;

let _partyRenderDeferred = false;

let _partySyncDebounce = null;

let _partyLastAppliedVersion = -1;

let _partyGuestControlHoldUntil = 0;

const _socialSentInvites = new Set();

export const _socialSentJoinReqs = new Set();

export function _lockPartySync(ms = 1000) {
  runtime._applyingPartySync = true;
  clearTimeout(_applyingPartySyncTimer);
  _applyingPartySyncTimer = setTimeout(() => {
    runtime._applyingPartySync = false;
    _applyingPartySyncTimer = null;
  }, ms);
}

export function _partyIsGuest() {
  return Boolean(state.party?.active && state.party.role === "guest");
}

export function _partyCanPlayPause() {
  if (!_partyIsGuest()) return true;
  return Boolean(state.party.canSelfPlayPause);
}

export function _partyCanSeek() {
  if (!_partyIsGuest()) return true;
  return Boolean(state.party.canSelfSeek);
}

export function _partyCanRemoveQueue() {
  if (!state.party?.active) return false;
  if (state.party.role === "host") return true;
  return Boolean(state.party.canSelfRemoveQueue);
}

function _partyExpectedPlaybackPos() {
  const pb = state.party?.playback || {};
  const elapsedSecs = pb.isPlaying && pb.updatedAtMs
    ? Math.max(0, (Date.now() - Number(pb.updatedAtMs)) / 1000) * Number(pb.playbackRate || 1)
    : 0;
  return Math.max(0, Number(pb.positionSecs || 0) + elapsedSecs);
}

export function _applyPartyPlayerRestrictions() {
  const canPlayPause = _partyCanPlayPause();
  const canSeek = _partyCanSeek();
  const isGuest = _partyIsGuest();

  if (state.player.vjs && !state.player.vjs.isDisposed()) {
    const vjsEl = state.player.vjs.el();
    if (vjsEl) {
      vjsEl.classList.toggle("vjs-party-no-playpause", !canPlayPause);
      vjsEl.classList.toggle("vjs-party-no-seek", !canSeek);
    }
  }

  const musicPlayBtn = $("#musicPlayPause");
  if (musicPlayBtn) {
    musicPlayBtn.disabled = !canPlayPause;
    musicPlayBtn.classList.toggle("music-btn--locked", !canPlayPause);
  }
  const musicProg = $("#musicProgressWrap");
  if (musicProg) {
    musicProg.classList.toggle("music-track--locked", !canSeek);
  }

  const prevBtn = $("#watchPrev");
  if (prevBtn) prevBtn.disabled = isGuest || state.player.index <= 0;
  const nextBtn = $("#watchNext");
  if (nextBtn) nextBtn.disabled = isGuest || state.player.index >= state.player.queue.length - 1;
  const shuffleBtn = $("#ctrlShuffle");
  if (shuffleBtn) shuffleBtn.disabled = isGuest;
  const repeatBtn = $("#ctrlRepeat");
  if (repeatBtn) repeatBtn.disabled = isGuest;
  const autoplayBtn = $("#ctrlAutoplay");
  if (autoplayBtn) autoplayBtn.disabled = isGuest;
}

function _socialPendingCount() {
  const s = state.social || {};
  return (
    (s.incomingFriendRequests?.length || 0) +
    (s.incomingRoomInvites?.length || 0) +
    (s.incomingJoinRequests?.length || 0)
  );
}

function _partyViewHasFocusedInput() {
  const root = $("#view-party");
  const active = document.activeElement;
  if (!root || !active || !root.contains(active)) return false;
  const tag = String(active.tagName || "").toUpperCase();
  return tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT";
}

function _requestPartyRender() {
  if (state.view !== "party") return;
  if (_partyViewHasFocusedInput()) {
    _partyRenderDeferred = true;
    return;
  }
  _partyRenderDeferred = false;
  renderParty();
}

export function _onSocialStateUpdate(snapshot) {
  if (!snapshot) return;
  state.social = snapshot;
  if (Array.isArray(snapshot.friends)) {
    state.friends = snapshot.friends;
  }
  _updatePartyBadge();
  _requestPartyRender();
}

export async function _refreshSocialStatus() {
  if (!IS_TAURI) return;
  try {
    const snap = await api.get("/api/social/status");
    _onSocialStateUpdate(snap);
  } catch (_) {}
}

export async function _syncPartyViewNow() {
  if (!IS_TAURI) return;
  try {
    const [socialSnap, partySnap] = await Promise.all([
      api.post("/api/social/sync", {}).catch(() => null),
      api.get("/api/party/status").catch(() => null),
    ]);
    if (socialSnap) _onSocialStateUpdate(socialSnap);
    if (partySnap) _onPartyStateUpdate(partySnap, { skipAutoLoad: true });
  } catch (_) {}
}

export function _ensurePartyViewPolling() {
  if (state.view === "party") {
    if (!_partyViewPollTimer) {
      _partyViewPollTimer = setInterval(() => {
        if (state.view !== "party") {
          clearInterval(_partyViewPollTimer);
          _partyViewPollTimer = null;
          return;
        }
        _syncPartyViewNow();
      }, 5000);
    }
  } else if (_partyViewPollTimer) {
    clearInterval(_partyViewPollTimer);
    _partyViewPollTimer = null;
  }
}

document.addEventListener("focusout", (ev) => {
  if (!_partyRenderDeferred || state.view !== "party") return;
  const root = $("#view-party");
  if (!root || !root.contains(ev.target)) return;
  setTimeout(() => {
    if (_partyRenderDeferred && state.view === "party" && !_partyViewHasFocusedInput()) {
      _partyRenderDeferred = false;
      renderParty();
    }
  }, 50);
});

window.addEventListener("beforeunload", () => {
  if (state.party?.active) {
    try { api.post("/api/party/leave", {}); } catch (_) {}
  }
});

export function _updatePartyBadge() {
  const badge = $("#partyBadge");
  if (!badge) return;
  const pending = _socialPendingCount();
  if (state.party?.active) {
    badge.textContent = pending > 0
      ? `${state.party.participants?.length || 1}·${pending}`
      : String(state.party.participants?.length || 1);
  } else if (pending > 0) {
    badge.textContent = String(pending);
  } else {
    badge.textContent = "";
  }
}

function _partyUsersPopoverHtml(p) {
  if (!p?.active || p.role !== "host" || !runtime._partyUsersCardOpen) return "";
  const guests = (p.participants || []).filter((u) => !u.isHost);
  return `
    <div class="party-users-popover" id="partyUsersPopover">
      <div class="party-users-popover-hdr">
        <span class="party-users-popover-title">Gestionar usuarios (${guests.length})</span>
        <button class="icon-btn" type="button" data-party-action="close-users-card" title="Cerrar">×</button>
      </div>
      ${guests.length ? `
        <div class="party-users-popover-list">
          ${guests.map((u) => `
            <div class="party-user-perm-card">
              <div class="party-user-perm-name">
                <span>${escapeHtml(u.displayName || u.userId)}</span>
                <span class="party-pill">${escapeHtml(u.userId)}</span>
              </div>
              <div class="party-user-perm-toggles">
                <label class="party-perm-toggle">
                  <span>Adelantar / retroceder video</span>
                  <input type="checkbox" data-party-perm-user="${escapeHtml(u.userId)}" data-party-perm-key="canSeek" ${u.canSeek ? "checked" : ""}>
                </label>
                <label class="party-perm-toggle">
                  <span>Pausar / reproducir</span>
                  <input type="checkbox" data-party-perm-user="${escapeHtml(u.userId)}" data-party-perm-key="canPlayPause" ${u.canPlayPause ? "checked" : ""}>
                </label>
                <label class="party-perm-toggle">
                  <span>Quitar videos de la cola</span>
                  <input type="checkbox" data-party-perm-user="${escapeHtml(u.userId)}" data-party-perm-key="canRemoveQueue" ${u.canRemoveQueue ? "checked" : ""}>
                </label>
              </div>
            </div>
          `).join("")}
        </div>
      ` : `<div class="party-users-popover-empty">No hay usuarios conectados todavía.</div>`}
    </div>
  `;
}

export function _updateWatchPartyBar() {
  const bar = $("#watch-party-bar");
  if (!bar) return;
  const p = state.party;
  if (!p?.active) {
    runtime._partyUsersCardOpen = false;
    bar.innerHTML = "";
    return;
  }
  const roleLabel = p.role === "host" ? "Host" : `Invitado · Host: ${p.hostName || "Host"}`;
  let permLabel = "Solo lectura";
  if (p.role === "host") {
    permLabel = "Control total";
  } else {
    const granted = [];
    if (p.canSelfQueue) granted.push("agregar a cola");
    if (p.canSelfPlayPause) granted.push("pausar/reproducir");
    if (p.canSelfSeek) granted.push("adelantar/retroceder");
    if (p.canSelfRemoveQueue) granted.push("quitar de cola");
    permLabel = granted.length ? `Permisos: ${granted.join(", ")}` : "Solo ver";
  }
  const discordReqs = (state.discord?.pendingJoinRequests || []);
  const discordReqBarHtml = discordReqs.length ? `
    <div class="watch-party-bar" style="margin-top:8px;border-color:var(--accent-glow)">
      <div class="party-row">
        <span class="party-pill party-pill--warn">Discord</span>
        <span><strong>${escapeHtml(discordReqs[0].globalName || discordReqs[0].username)}</strong> pide unirse a tu sala${discordReqs.length > 1 ? ` (+${discordReqs.length - 1} más)` : ""}</span>
      </div>
      <div class="party-row">
        <button class="btn btn-primary" type="button" data-discord-join-respond="${escapeHtml(discordReqs[0].userId)}" data-accept="1">Aceptar</button>
        <button class="btn btn-ghost" type="button" data-discord-join-respond="${escapeHtml(discordReqs[0].userId)}" data-accept="0">Rechazar</button>
      </div>
    </div>
  ` : "";
  bar.innerHTML = `
    <div class="watch-party-bar">
      <div class="party-row">
        <span class="party-pill party-pill--live">En sesión · Sala ${escapeHtml(p.roomCode)}</span>
        <span>${escapeHtml(roleLabel)} · ${p.participants?.length || 1} conectados · ${escapeHtml(permLabel)}</span>
      </div>
      <div class="party-row">
        ${p.role === "guest" ? `<button class="btn btn-ghost" type="button" data-party-action="resync">Resincronizar</button>` : ""}
        ${p.role === "host" ? `<button class="btn btn-ghost ${runtime._partyUsersCardOpen ? "active" : ""}" type="button" data-party-action="toggle-users-card">Gestionar usuarios</button>` : ""}
        <button class="btn btn-ghost" type="button" data-party-action="open-view">Gestionar sesión</button>
      </div>
    </div>
    ${discordReqBarHtml}
    ${_partyUsersPopoverHtml(p)}
  `;
}

function _getCurrentMediaState() {
  if (state.player.libmpvActive) {
    const st = state.player.libmpvState || {};
    const pos = Number(st.positionSecs);
    const rate = Number(st.speed || st.playbackRate || 1);
    return {
      isPlaying: !Boolean(st.paused),
      positionSecs: Number.isFinite(pos) && pos >= 0 ? pos : 0,
      playbackRate: Number.isFinite(rate) && rate > 0 ? rate : 1,
    };
  }
  if (state.player.audioVjs && !state.player.audioVjs.isDisposed()) {
    const pos = Number(state.player.audioVjs.currentTime());
    const rate = Number(state.player.audioVjs.playbackRate());
    return {
      isPlaying: !state.player.audioVjs.paused(),
      positionSecs: Number.isFinite(pos) && pos >= 0 ? pos : 0,
      playbackRate: Number.isFinite(rate) && rate > 0 ? rate : 1,
    };
  }
  const isAudio = Boolean(state.player.audioOnly);
  if (isAudio) {
    const audio = _getAudioEl();
    if (audio) {
      const pos = Number(audio.currentTime);
      const rate = Number(audio.playbackRate);
      return {
        isPlaying: !audio.paused,
        positionSecs: Number.isFinite(pos) && pos >= 0 ? pos : 0,
        playbackRate: Number.isFinite(rate) && rate > 0 ? rate : 1,
      };
    }
  }
  if (state.player.vjs && !state.player.vjs.isDisposed()) {
    const pos = Number(state.player.vjs.currentTime());
    const rate = Number(state.player.vjs.playbackRate());
    return {
      isPlaying: !state.player.vjs.paused(),
      positionSecs: Number.isFinite(pos) && pos >= 0 ? pos : 0,
      playbackRate: Number.isFinite(rate) && rate > 0 ? rate : 1,
    };
  }
  const webVideo = typeof document !== "undefined" ? document.getElementById?.("webPlayerVideo") : null;
  if (webVideo) {
    const pos = Number(webVideo.currentTime);
    const rate = Number(webVideo.playbackRate);
    return {
      isPlaying: !webVideo.paused,
      positionSecs: Number.isFinite(pos) && pos >= 0 ? pos : 0,
      playbackRate: Number.isFinite(rate) && rate > 0 ? rate : 1,
    };
  }
  return { isPlaying: false, positionSecs: 0, playbackRate: 1 };
}

export function _applyMediaSync(targetPlaying, targetPosSecs, targetRate = 1) {
  _lockPartySync(1000);
  try {
    if (state.player.libmpvActive) {
      const cur = Number(state.player.libmpvState?.positionSecs || 0);
      void import("./player/libmpv_bridge.js").then(async (m) => {
        if (Math.abs(cur - targetPosSecs) > 1.8) {
          _lockPartySync(1500);
          await m.libmpvControl({ action: "seek", seconds: targetPosSecs, relative: false });
        }
        await m.libmpvControl({ action: "setPause", paused: !targetPlaying });
      }).catch(() => {});
      return;
    }
    const audioVjs = state.player.audioVjs && !state.player.audioVjs.isDisposed() ? state.player.audioVjs : null;
    if (audioVjs) {
      const cur = Number(audioVjs.currentTime() || 0);
      if (Math.abs(cur - targetPosSecs) > 1.8) {
        _lockPartySync(1500);
        audioVjs.one("seeked", () => _lockPartySync(450));
        audioVjs.currentTime(targetPosSecs);
      }
      if (targetPlaying && audioVjs.paused()) audioVjs.play().catch(() => {});
      else if (!targetPlaying && !audioVjs.paused()) audioVjs.pause();
      return;
    }
    const isAudio = Boolean(state.player.audioOnly);
    const audio = isAudio ? _getAudioEl() : null;
    if (audio) {
      const cur = Number(audio.currentTime || 0);
      if (Math.abs(cur - targetPosSecs) > 1.8) {
        _lockPartySync(1500);
        audio.addEventListener("seeked", () => _lockPartySync(450), { once: true });
        audio.currentTime = targetPosSecs;
      }
      if (targetPlaying && audio.paused) audio.play().catch(() => {});
      else if (!targetPlaying && !audio.paused) audio.pause();
      return;
    }
    if (state.player.vjs && !state.player.vjs.isDisposed()) {
      const vjs = state.player.vjs;
      const cur = Number(vjs.currentTime() || 0);
      if (Math.abs(cur - targetPosSecs) > 1.8) {
        _lockPartySync(1500);
        vjs.one("seeked", () => _lockPartySync(450));
        vjs.currentTime(targetPosSecs);
      }
      if (targetRate && Math.abs((vjs.playbackRate() || 1) - targetRate) > 0.05) {
        vjs.playbackRate(targetRate);
      }
      if (targetPlaying && vjs.paused()) vjs.play().catch(() => {});
      else if (!targetPlaying && !vjs.paused()) vjs.pause();
      return;
    }
    const webVideo = typeof document !== "undefined" ? document.getElementById?.("webPlayerVideo") : null;
    if (webVideo) {
      const cur = Number(webVideo.currentTime || 0);
      if (Math.abs(cur - targetPosSecs) > 1.8) {
        _lockPartySync(1500);
        webVideo.currentTime = targetPosSecs;
      }
      if (targetPlaying && webVideo.paused) webVideo.play?.().catch?.(() => {});
      else if (!targetPlaying && !webVideo.paused) webVideo.pause?.();
    }
  } catch (_) {}
}

async function _pushGuestPlaybackSync(update) {
  if (!_partyIsGuest()) return;
  try {
    await api.post("/api/party/playback", update);
  } catch (err) {
    if (err?.message) toast(err.message);
  }
}

export function _onLocalMediaEvent(kind = "sync") {
  _syncDiscordMediaPresence(kind === "play" || kind === "pause" || kind === "seeked");
  if (runtime._applyingPartySync || runtime._partyMediaLoadingLock || state.player.loading) return;
  if (!state.party?.active) return;

  if (state.party.role === "host") {
    clearTimeout(_partySyncDebounce);
    _partySyncDebounce = setTimeout(() => {
      if (runtime._applyingPartySync || runtime._partyMediaLoadingLock || state.player.loading) return;
      _pushHostPlaybackSync();
    }, 150);
    return;
  }

  if (state.party.role === "guest") {
    const pb = state.party.playback || {};
    const expectedPos = _partyExpectedPlaybackPos();
    const expectedRate = Number(pb.playbackRate || 1);

    if (kind === "play" || kind === "pause") {
      if (!_partyCanPlayPause()) {
        _applyMediaSync(Boolean(pb.isPlaying), expectedPos, expectedRate);
        return;
      }
      clearTimeout(_partySyncDebounce);
      _partySyncDebounce = setTimeout(() => {
        if (runtime._applyingPartySync || runtime._partyMediaLoadingLock || state.player.loading) return;
        const media = _getCurrentMediaState();
        const serverPlaying = Boolean(state.party?.playback?.isPlaying);
        if (media.isPlaying === serverPlaying) return;
        _partyGuestControlHoldUntil = Date.now() + 2400;
        _pushGuestPlaybackSync({ isPlaying: media.isPlaying });
      }, 120);
      return;
    }

    if (kind === "seeked") {
      if (!_partyCanSeek()) {
        _applyMediaSync(Boolean(pb.isPlaying), expectedPos, expectedRate);
        return;
      }
      clearTimeout(_partySyncDebounce);
      _partySyncDebounce = setTimeout(() => {
        if (runtime._applyingPartySync || runtime._partyMediaLoadingLock || state.player.loading) return;
        const media = _getCurrentMediaState();
        if (Math.abs(media.positionSecs - _partyExpectedPlaybackPos()) < 1.8) return;
        _partyGuestControlHoldUntil = Date.now() + 2400;
        _pushGuestPlaybackSync({ positionSecs: media.positionSecs });
      }, 160);
      return;
    }

    if (kind === "ratechange") {
      _applyMediaSync(Boolean(pb.isPlaying), expectedPos, expectedRate);
    }
  }
}

export async function _pushHostPlaybackSync(override = {}) {
  if (!state.party?.active || state.party.role !== "host") return;
  const media = _getCurrentMediaState();
  try {
    await api.post("/api/party/playback", {
      currentIndex: override.currentIndex !== undefined ? override.currentIndex : state.player.index,
      isPlaying: override.isPlaying !== undefined ? override.isPlaying : media.isPlaying,
      positionSecs: override.positionSecs !== undefined ? override.positionSecs : media.positionSecs,
      playbackRate: override.playbackRate !== undefined ? override.playbackRate : media.playbackRate,
      repeat: state.player.repeat || "none",
      shuffle: Boolean(state.player.shuffle),
    });
  } catch (_) {}
}

function _ensurePartyHeartbeat() {
  if (state.party?.active && state.party.role === "host") {
    if (!_partyHeartbeatTimer) {
      _partyHeartbeatTimer = setInterval(() => {
        if (!state.party?.active || state.party.role !== "host") {
          clearInterval(_partyHeartbeatTimer);
          _partyHeartbeatTimer = null;
          return;
        }
        if (runtime._applyingPartySync || runtime._partyMediaLoadingLock || state.player.loading) return;
        const media = _getCurrentMediaState();
        if (media.isPlaying && state.player.current) {
          _pushHostPlaybackSync();
        }
      }, 4000);
    }
  } else if (_partyHeartbeatTimer) {
    clearInterval(_partyHeartbeatTimer);
    _partyHeartbeatTimer = null;
  }
}

export function _onPartyStateUpdate(snapshot, opts = {}) {
  if (!snapshot) return;
  const wasActive = Boolean(state.party?.active);
  const prevRoomCode = state.party?.roomCode || "";
  state.party = snapshot;
  _updatePartyBadge();
  _ensurePartyHeartbeat();
  _updateWatchPartyBar();
  _updateWatchUsers();
  _applyPartyPlayerRestrictions();
  _requestPartyRender();

  if (!snapshot.active) {
    runtime._partyLastSyncedUrl = "";
    _partyLastAppliedVersion = -1;
    _partyGuestControlHoldUntil = 0;
    runtime._partyMediaLoadingLock = false;
    runtime._partyUsersCardOpen = false;
    _socialSentInvites.clear();
    _applyPartyPlayerRestrictions();
    return;
  }
  if (prevRoomCode && prevRoomCode !== snapshot.roomCode) {
    _partyLastAppliedVersion = -1;
    _partyGuestControlHoldUntil = 0;
    _socialSentInvites.clear();
  }

  // Sync shared queue into player state
  const prevQueueUrls = new Set((state.player.queue || []).map((it) => it?.url).filter(Boolean));
  const mappedQueue = (snapshot.queue || []).map((q) => ({
    id: q.id,
    url: q.url,
    title: q.title,
    thumbnail: q.thumbnail || "",
    channel: q.channel || "",
    durationText: q.durationText || "",
    sourceContext: q.sourceContext || "search",
    addedBy: q.addedBy || null,
  }));
  state.player.queue = mappedQueue;
  if (state.player.current) {
    const newlyAdded = mappedQueue.filter((it) => it.url && !prevQueueUrls.has(it.url));
    if (newlyAdded.length) _markQueueItemsAdded(newlyAdded);
    else _scheduleAddedQueuePrefetch();
  }
  _updateWatchQueue();

  if (opts.skipAutoLoad) return;

  const pb = snapshot.playback || {};
  const expectedIdx = pb.currentIndex;
  if (expectedIdx === null || expectedIdx === undefined || !mappedQueue[expectedIdx]) return;
  const targetItem = mappedQueue[expectedIdx];
  const elapsedSecs = pb.isPlaying && pb.updatedAtMs
    ? Math.max(0, (Date.now() - Number(pb.updatedAtMs)) / 1000) * Number(pb.playbackRate || 1)
    : 0;
  const targetPos = Math.max(0, Number(pb.positionSecs || 0) + elapsedSecs);
  const pbVersion = Number(pb.version || 0);

  const isGuest = snapshot.role === "guest";
  const hostNeedsFirstLoad = snapshot.role === "host" && !state.player.current;
  const hostRemoteControl = snapshot.role === "host" && pb.updatedBy && pb.updatedBy !== snapshot.selfUserId;

  if (snapshot.role === "host" && state.player.current?.url === targetItem.url && state.player.index === expectedIdx) {
    runtime._partyLastSyncedUrl = targetItem.url;
  }

  if (isGuest || hostNeedsFirstLoad || hostRemoteControl) {
    const currentUrl = state.player.current?.url || "";
    const needsTrackLoad = currentUrl !== targetItem.url || state.player.index !== expectedIdx || (isGuest && runtime._partyLastSyncedUrl !== targetItem.url);
    if (needsTrackLoad) {
      runtime._partyLastSyncedUrl = targetItem.url;
      _partyLastAppliedVersion = pbVersion;
      state.player.sourceContext = targetItem.sourceContext || "search";
      state.player.audioOnly = state.player.sourceContext === "music";
      loadWebPlayerItem(expectedIdx, {
        fromPartySync: true,
        targetPos,
        targetPlaying: Boolean(pb.isPlaying),
        targetRate: Number(pb.playbackRate || 1),
      });
    } else if (pbVersion !== _partyLastAppliedVersion) {
      if (isGuest && Date.now() < _partyGuestControlHoldUntil && pb.updatedBy !== snapshot.selfUserId) {
        return;
      }
      _partyLastAppliedVersion = pbVersion;
      _applyMediaSync(Boolean(pb.isPlaying), targetPos, Number(pb.playbackRate || 1));
    }
  }
}

export async function _refreshPartyStatus() {
  if (!IS_TAURI) return;
  try {
    const snap = await api.get("/api/party/status");
    _onPartyStateUpdate(snap, { skipAutoLoad: true });
  } catch (_) {}
}

export function renderParty() {
  const root = $("#view-party");
  if (!root) return;
  const prof = state.userProfile || {};
  const social = state.social || {};
  const friends = (social.friends && social.friends.length) ? social.friends : (state.friends || []);
  const p = state.party || {};
  const isHost = p.active && p.role === "host";
  const isGuest = p.active && p.role === "guest";
  const friendIds = new Set(friends.map((f) => String(f.userId || "").toUpperCase()));
  const allowedSet = new Set(p.allowedQueueUserIds || []);
  const hubConnected = Boolean(social.connected);
  const hubConfigured = Boolean(social.configured || social.hubUrl);

  const policyLabels = {
    host_only: "Solo el host",
    all: "Todos",
    selected: "Solo seleccionados",
  };
  const accessLabels = {
    request: "Pedir permiso",
    open: "Abierta a amigos",
    invite_only: "Solo invitación",
  };

  const incomingFriendReqs = social.incomingFriendRequests || [];
  const outgoingFriendReqs = social.outgoingFriendRequests || [];
  const incomingInvites = social.incomingRoomInvites || [];
  const incomingJoinReqs = isHost ? (social.incomingJoinRequests || []) : [];
  const discordJoinReqs = p.active ? (state.discord?.pendingJoinRequests || []) : [];
  const totalPending = incomingFriendReqs.length + incomingInvites.length + incomingJoinReqs.length + discordJoinReqs.length;
  const roomParticipantIds = new Set((p.participants || []).map((u) => String(u.userId || "").toUpperCase()));
  const myRoomCodeUpper = String(p.roomCode || "").toUpperCase();
  const activeFriendRooms = friends.filter((f) => {
    if (!f.room || !f.room.roomCode) return false;
    const uidUpper = String(f.userId || "").toUpperCase();
    const fRoomUpper = String(f.room.roomCode || "").toUpperCase();
    if (p.active && roomParticipantIds.has(uidUpper) && fRoomUpper !== myRoomCodeUpper) {
      return false;
    }
    return true;
  });

  const activeFriendSessionsHtml = (activeFriendRooms.length > 0 || (hubConnected && friends.length > 0 && !p.active)) ? `
    <div class="party-card party-card--wide" style="margin-bottom:16px">
      <div class="party-card-hdr">
        <div class="party-row">
          <div class="party-card-title">Sesiones activas de amigos (${activeFriendRooms.length})</div>
          ${activeFriendRooms.length ? `<span class="party-pill party-pill--live">En vivo</span>` : ""}
        </div>
      </div>
      ${activeFriendRooms.length ? `
        <div class="party-list">
          ${activeFriendRooms.map((f) => {
            const room = f.room;
            const uidUpper = String(f.userId || "").toUpperCase();
            const rCodeUpper = String(room.roomCode || "").toUpperCase();
            const inSameRoom = Boolean(p.active && String(p.roomCode || "").toUpperCase() === rCodeUpper);
            const reqKey = `${rCodeUpper}:${uidUpper}`;
            const reqSent = _socialSentJoinReqs.has(reqKey);
            const accessLabel = accessLabels[room.roomAccess] || accessLabels.request;
            let actionHtml = "";
            if (inSameRoom) {
              actionHtml = `<span class="party-pill party-pill--ok">Ya estás aquí</span>`;
            } else if (p.active) {
              actionHtml = `<span class="party-session-status" title="Cierra tu sesión actual si quieres unirte a esta sala.">En una sesión</span>`;
            } else if (room.roomAccess === "invite_only") {
              actionHtml = `<span class="party-pill">Solo invitación</span>`;
            } else if (room.roomAccess === "open") {
              actionHtml = `<button class="btn btn-primary" type="button" data-social-join-friend="${escapeHtml(f.userId)}" data-social-join-room="${escapeHtml(room.roomCode)}" data-social-join-access="open">Unirse</button>`;
            } else if (reqSent) {
              actionHtml = `<button class="btn btn-ghost" type="button" disabled>Solicitud enviada</button>`;
            } else {
              actionHtml = `<button class="btn btn-primary" type="button" data-social-join-friend="${escapeHtml(f.userId)}" data-social-join-room="${escapeHtml(room.roomCode)}" data-social-join-access="request">Pedir unirse</button>`;
            }
            return `
              <div class="party-person">
                <div class="party-person-info">
                  <div class="party-person-name">
                    <span class="party-dot party-dot--on" title="En línea"></span>
                    <span>${escapeHtml(f.displayName)}</span>
                    <span class="party-pill party-pill--live">Sala ${escapeHtml(room.roomCode)} · ${room.participantsCount || 1}</span>
                    <span class="party-pill">${escapeHtml(accessLabel)}</span>
                  </div>
                  <div class="party-person-meta">
                    ${room.currentTitle ? `Reproduciendo: ${escapeHtml(room.currentTitle)}` : `ID: ${escapeHtml(f.userId)}`}
                  </div>
                </div>
                <div class="party-row">
                  ${actionHtml}
                </div>
              </div>
            `;
          }).join("")}
        </div>
      ` : `<div class="muted" style="font-size:.84rem">Ninguno de tus amigos tiene una sesión activa en este momento.</div>`}
    </div>
  ` : "";

  const notificationsHtml = totalPending > 0 ? `
    <div class="party-card party-card--wide" style="margin-bottom:16px;border-color:var(--accent-glow)">
      <div class="party-card-hdr">
        <div class="party-card-title">Notificaciones y solicitudes (${totalPending})</div>
      </div>
      <div class="party-list">
        ${incomingInvites.map((inv) => `
          <div class="party-person">
            <div class="party-person-info">
              <div class="party-person-name">
                <span class="party-pill party-pill--live">Invitación a sala</span>
                <span><strong>${escapeHtml(inv.fromDisplayName)}</strong> te invitó a la sala <strong>${escapeHtml(inv.roomCode)}</strong></span>
              </div>
              <div class="party-person-meta">${escapeHtml(inv.fromUserId)}</div>
            </div>
            <div class="party-row">
              <button class="btn btn-primary" type="button" data-social-accept-invite="${escapeHtml(inv.id)}" data-social-invite-url="${escapeHtml(inv.inviteUrl)}" data-social-invite-room="${escapeHtml(inv.roomCode)}">Unirse</button>
              <button class="btn btn-ghost" type="button" data-social-dismiss-invite="${escapeHtml(inv.id)}">Ignorar</button>
            </div>
          </div>
        `).join("")}
        ${incomingJoinReqs.map((jr) => `
          <div class="party-person">
            <div class="party-person-info">
              <div class="party-person-name">
                <span class="party-pill party-pill--warn">Solicitud de sala</span>
                <span><strong>${escapeHtml(jr.fromDisplayName)}</strong> pide unirse a tu sala <strong>${escapeHtml(jr.roomCode)}</strong></span>
              </div>
              <div class="party-person-meta">${escapeHtml(jr.fromUserId)}</div>
            </div>
            <div class="party-row">
              <button class="btn btn-primary" type="button" data-social-join-respond="${escapeHtml(jr.id)}" data-accept="1">Aceptar</button>
              <button class="btn btn-ghost" type="button" data-social-join-respond="${escapeHtml(jr.id)}" data-accept="0">Rechazar</button>
            </div>
          </div>
        `).join("")}
        ${discordJoinReqs.map((dr) => `
          <div class="party-person">
            <div class="party-person-info">
              <div class="party-person-name">
                <span class="party-pill party-pill--warn">Solicitud desde Discord</span>
                <span><strong>${escapeHtml(dr.globalName || dr.username)}</strong> pide unirse a tu sala</span>
              </div>
              <div class="party-person-meta">@${escapeHtml(dr.username)} · Discord</div>
            </div>
            <div class="party-row">
              <button class="btn btn-primary" type="button" data-discord-join-respond="${escapeHtml(dr.userId)}" data-accept="1">Aceptar</button>
              <button class="btn btn-ghost" type="button" data-discord-join-respond="${escapeHtml(dr.userId)}" data-accept="0">Rechazar</button>
            </div>
          </div>
        `).join("")}
        ${incomingFriendReqs.map((fr) => `
          <div class="party-person">
            <div class="party-person-info">
              <div class="party-person-name">
                <span class="party-pill party-pill--ok">Solicitud de amistad</span>
                <span><strong>${escapeHtml(fr.fromDisplayName)}</strong> quiere agregarte como amigo</span>
                ${fr.fromGoogleAccountName ? `<span class="party-pill">Google: ${escapeHtml(fr.fromGoogleAccountName)}</span>` : ""}
              </div>
              <div class="party-person-meta">${escapeHtml(fr.fromUserId)}</div>
            </div>
            <div class="party-row">
              <button class="btn btn-primary" type="button" data-social-friend-respond="${escapeHtml(fr.id)}" data-accept="1">Aceptar</button>
              <button class="btn btn-ghost" type="button" data-social-friend-respond="${escapeHtml(fr.id)}" data-accept="0">Rechazar</button>
            </div>
          </div>
        `).join("")}
      </div>
    </div>
  ` : "";

  let sessionCardHtml = "";
  if (!p.active) {
    sessionCardHtml = `
      <div class="party-grid">
        <div class="party-card">
          <div class="party-card-hdr">
            <div class="party-card-title">Crear una sala</div>
            <span class="party-pill ${hubConnected ? "party-pill--ok" : ""}">${hubConnected ? "Online listo" : "Automático"}</span>
          </div>
          <p class="muted" style="font-size:.84rem">Crea una sala en un clic para ver videos o escuchar música sincronizados con tus amigos.</p>
          <div class="party-form-grid">
            <label class="party-field">¿Quién puede entrar?
              <select class="form-input" id="partyRoomAccess">
                <option value="request" selected>Pedir permiso para unirse</option>
                <option value="open">Abierta para amigos</option>
                <option value="invite_only">Solo por invitación</option>
              </select>
            </label>
            <label class="party-field">¿Quién puede agregar a la cola?
              <select class="form-input" id="partyHostPolicy">
                <option value="all" selected>Todos en la sala</option>
                <option value="host_only">Solo yo</option>
                <option value="selected">Solo usuarios seleccionados</option>
              </select>
            </label>
          </div>
          <div class="party-row">
            <button class="btn btn-primary" type="button" data-party-action="start-host">Crear sala</button>
          </div>
        </div>

        <div class="party-card">
          <div class="party-card-hdr">
            <div class="party-card-title">Unirse a una sala</div>
            <span class="party-pill">Invitado</span>
          </div>
          <p class="muted" style="font-size:.84rem">Escribe el código de sala que te compartió tu amigo, o únete directo desde tu lista de amigos.</p>
          <label class="party-field">Código de sala
            <input class="form-input" id="partyJoinInvite" placeholder="ej. 4ENUAH">
          </label>
          <div class="party-row">
            <button class="btn btn-primary" type="button" data-party-action="join-session">Unirse</button>
          </div>
        </div>
      </div>
    `;
  } else if (isHost) {
    const selectableMap = new Map();
    for (const part of (p.participants || [])) {
      if (!part.isHost) {
        selectableMap.set(part.userId, {
          userId: part.userId,
          displayName: part.displayName,
          googleAccountName: part.googleAccountName,
          online: true,
        });
      }
    }
    for (const f of friends) {
      if (!selectableMap.has(f.userId)) {
        selectableMap.set(f.userId, {
          userId: f.userId,
          displayName: f.displayName,
          googleAccountName: f.googleAccountName,
          online: Boolean(f.online),
        });
      }
    }
    const selectableUsers = Array.from(selectableMap.values());
    const hasPublicUrl = Boolean(p.publicWsUrl);

    sessionCardHtml = `
      <div class="party-card party-card--wide">
        <div class="party-card-hdr">
          <div class="party-row">
            <div class="party-card-title">Tu sala está activa</div>
            <span class="party-pill party-pill--live">Sala ${escapeHtml(p.roomCode)}</span>
            <span class="party-pill party-pill--ok">${p.participants?.length || 1} conectados</span>
            ${p.relayConnected || p.tunnelRunning || hasPublicUrl
              ? `<span class="party-pill party-pill--ok">Online</span>`
              : `<span class="party-pill party-pill--warn">Preparando conexión online...</span>`}
            ${state.discord?.connected && state.discord?.inviteActive
              ? `<span class="party-pill party-pill--ok" title="Tus amigos pueden pedir unirse desde tu perfil de Discord o puedes invitarlos con el botón + en Discord.">Discord activo</span>`
              : ""}
          </div>
          <div class="party-row">
            <button class="btn btn-party-watch" type="button" data-party-action="go-watch">Ir al reproductor</button>
            <button class="btn btn-danger" type="button" data-party-action="leave">Cerrar sala</button>
          </div>
        </div>

        <div class="party-field">${hasPublicUrl || p.relayConnected ? "Código de sala para compartir (o invita directo a tus amigos abajo)" : "Preparando conexión online..."}
          <div class="party-code-box">
            <code id="partyInviteText">${escapeHtml(p.roomCode)}</code>
            <button class="btn btn-primary" type="button" data-party-copy="${escapeHtml(p.roomCode)}">Copiar código</button>
          </div>
        </div>
        ${state.discord?.connected && state.discord?.inviteActive
          ? `<div class="muted" style="font-size:.82rem">Discord conectado: usa el botón <strong>+</strong> en cualquier chat de Discord para invitar a esta sala, o acepta solicitudes de <strong>Pedir unirse</strong> aquí.</div>`
          : ""}
        ${p.tunnelError ? `<div class="muted" style="color:#fbbf24;font-size:.82rem">${escapeHtml(p.tunnelError)}</div>` : ""}

        <div style="border-top:1px solid var(--br);padding-top:12px">
          <div class="party-card-title" style="font-size:.92rem;margin-bottom:8px">¿Quién puede entrar a tu sala?</div>
          <div class="party-policy-tabs">
            <button type="button" class="party-policy-btn ${(p.roomAccess || "request") === "request" ? "active" : ""}" data-party-access="request">${accessLabels.request}</button>
            <button type="button" class="party-policy-btn ${p.roomAccess === "open" ? "active" : ""}" data-party-access="open">${accessLabels.open}</button>
            <button type="button" class="party-policy-btn ${p.roomAccess === "invite_only" ? "active" : ""}" data-party-access="invite_only">${accessLabels.invite_only}</button>
          </div>
        </div>

        <div style="border-top:1px solid var(--br);padding-top:12px">
          <div class="party-card-title" style="font-size:.92rem;margin-bottom:8px">¿Quién puede agregar videos/canciones a la cola?</div>
          <div class="party-policy-tabs">
            <button type="button" class="party-policy-btn ${p.queuePolicy === "host_only" ? "active" : ""}" data-party-policy="host_only">Solo yo</button>
            <button type="button" class="party-policy-btn ${p.queuePolicy === "all" ? "active" : ""}" data-party-policy="all">Todos en la sala</button>
            <button type="button" class="party-policy-btn ${p.queuePolicy === "selected" ? "active" : ""}" data-party-policy="selected">Solo usuarios seleccionados</button>
          </div>
          ${p.queuePolicy === "selected" ? `
            <div class="party-list" style="margin-top:10px">
              ${selectableUsers.length ? selectableUsers.map((u) => `
                <label class="party-person" style="cursor:pointer">
                  <div class="party-person-info">
                    <div class="party-person-name">
                      <input type="checkbox" data-party-allow-uid="${escapeHtml(u.userId)}" ${allowedSet.has(u.userId) ? "checked" : ""}>
                      <span>${escapeHtml(u.displayName)}</span>
                      ${u.online ? `<span class="party-pill party-pill--ok">En sala</span>` : `<span class="party-pill">Amigo</span>`}
                      ${u.googleAccountName ? `<span class="party-pill">Google: ${escapeHtml(u.googleAccountName)}</span>` : ""}
                    </div>
                    <div class="party-person-meta">${escapeHtml(u.userId)}</div>
                  </div>
                </label>
              `).join("") : `<div class="muted" style="font-size:.83rem">Aún no hay invitados conectados ni amigos para seleccionar.</div>`}
            </div>
          ` : ""}
        </div>
      </div>
    `;
  } else if (isGuest) {
    sessionCardHtml = `
      <div class="party-card party-card--wide">
        <div class="party-card-hdr">
          <div class="party-row">
            <div class="party-card-title">En la sala de ${escapeHtml(p.hostName || "Host")}</div>
            <span class="party-pill party-pill--live">Sala ${escapeHtml(p.roomCode)}</span>
            <span class="party-pill ${p.connected ? "party-pill--ok" : "party-pill--warn"}">${p.connected ? "Sincronizado" : "Desconectado"}</span>
            <span class="party-pill ${p.canSelfQueue ? "party-pill--ok" : ""}">${p.canSelfQueue ? "Puedes agregar a la cola" : "Solo ver"}</span>
          </div>
          <div class="party-row">
            <button class="btn btn-party-watch" type="button" data-party-action="go-watch">Ir al reproductor</button>
            <button class="btn btn-danger" type="button" data-party-action="leave">Salir</button>
          </div>
        </div>
        <div class="muted" style="font-size:.84rem">Cola: <strong>${p.queue?.length || 0}</strong> elementos · Permisos: <strong>${escapeHtml(policyLabels[p.queuePolicy] || p.queuePolicy)}</strong>.</div>
        ${p.lastError ? `<div class="muted" style="color:#fbbf24;font-size:.82rem">${escapeHtml(p.lastError)}</div>` : ""}
      </div>
    `;
  }

  const participantsHtml = p.active ? `
    <div class="party-card">
      <div class="party-card-hdr">
        <div class="party-card-title">En esta sala (${p.participants?.length || 0})</div>
      </div>
      <div class="party-list">
        ${(p.participants || []).map((part) => {
          const isSelf = part.userId === prof.userId || part.userId === p.selfUserId;
          const isFriend = friendIds.has(String(part.userId || "").toUpperCase());
          return `
            <div class="party-person">
              <div class="party-person-info">
                <div class="party-person-name">
                  <span>${escapeHtml(part.displayName)}</span>
                  ${part.isHost ? `<span class="party-pill party-pill--live">Host</span>` : ""}
                  ${isSelf ? `<span class="party-pill">Tú</span>` : ""}
                  ${part.googleAccountName ? `<span class="party-pill">Google: ${escapeHtml(part.googleAccountName)}</span>` : ""}
                  <span class="party-pill ${part.canQueue ? "party-pill--ok" : ""}">${part.canQueue ? "Cola OK" : "Solo ver"}</span>
                </div>
                <div class="party-person-meta">${escapeHtml(part.userId)}</div>
              </div>
              <div class="party-row">
                ${!isSelf && !isFriend ? `<button class="btn btn-ghost" type="button" data-party-save-friend="${escapeHtml(part.userId)}" data-party-save-name="${escapeHtml(part.displayName)}" data-party-save-google="${escapeHtml(part.googleAccountName || "")}">+ Agregar amigo</button>` : ""}
                ${isHost && !part.isHost ? `<button class="btn btn-ghost" type="button" data-party-kick="${escapeHtml(part.userId)}">Expulsar</button>` : ""}
              </div>
            </div>
          `;
        }).join("")}
      </div>
    </div>
  ` : "";

  root.innerHTML = `
    <div class="section-head">
      <div>
        <h2>Sesión compartida</h2>
        <p class="muted">Escucha música o mira videos con tus amigos en tiempo real.</p>
      </div>
    </div>

    <div class="party-card party-card--wide" style="margin-bottom:16px">
      <div class="party-card-hdr">
        <div class="party-card-title">Tu perfil</div>
        <div class="party-row">
          ${prof.googleAccountName ? `<span class="party-pill party-pill--ok">Google: ${escapeHtml(prof.googleAccountName)}</span>` : ""}
          <span class="party-pill ${hubConnected ? "party-pill--ok" : "party-pill--warn"}">
            ${hubConnected ? "Conectado online" : hubConfigured ? "Reconectando..." : "Servicio online pendiente"}
          </span>
        </div>
      </div>
      <div class="party-form-grid">
        <div class="party-field">Tu ID de Playzi (compártelo para que te agreguen)
          <div class="party-code-box">
            <code>${escapeHtml(prof.userId || "Generando...")}</code>
            <button class="btn btn-ghost" type="button" data-party-copy="${escapeHtml(prof.userId || "")}">Copiar ID</button>
          </div>
        </div>
        <div class="party-field">Tu nombre
          <div class="party-row">
            <input class="form-input" id="partyDisplayName" style="flex:1" value="${escapeHtml(prof.displayName || "")}" placeholder="Tu nombre">
            <button class="btn btn-primary" type="button" data-party-action="save-profile">Guardar</button>
          </div>
        </div>
      </div>
    </div>

    ${notificationsHtml}

    ${activeFriendSessionsHtml}

    ${sessionCardHtml}

    <div class="party-grid">
      ${participantsHtml}
      <div class="party-card">
        <div class="party-card-hdr">
          <div class="party-card-title">Amigos (${friends.length})</div>
          <span class="party-pill ${hubConnected ? "party-pill--ok" : ""}">${hubConnected ? "Online" : "Sin conexión"}</span>
        </div>
        <div class="party-row">
          <input class="form-input" id="friendIdInput" style="flex:1" placeholder="ID de Playzi de tu amigo (ej. PZ-AB12-CD34)">
          <button class="btn btn-primary" type="button" data-party-action="send-friend-request" ${hubConnected ? "" : "disabled"}>Enviar solicitud</button>
        </div>
        ${!hubConnected ? `<div class="muted" style="font-size:.8rem">Los amigos funcionan online. ${hubConfigured ? "Reconectando con el servidor..." : "Configura la URL del servidor en Opciones avanzadas."}</div>` : ""}
        ${!hubConnected && hubConfigured && social.lastError ? `<div class="muted" style="font-size:.78rem;color:#fbbf24">${escapeHtml(social.lastError)}</div>` : ""}

        ${outgoingFriendReqs.length ? `
          <div class="party-list" style="margin-top:4px">
            <div class="muted" style="font-size:.78rem;font-weight:600">Solicitudes enviadas</div>
            ${outgoingFriendReqs.map((or) => `
              <div class="party-person">
                <div class="party-person-info">
                  <div class="party-person-name">
                    <span>${escapeHtml(or.toDisplayName || or.toUserId)}</span>
                    <span class="party-pill party-pill--warn">Pendiente</span>
                  </div>
                  <div class="party-person-meta">${escapeHtml(or.toUserId)}</div>
                </div>
                <button class="btn btn-ghost" type="button" data-social-friend-cancel="${escapeHtml(or.id)}">Cancelar</button>
              </div>
            `).join("")}
          </div>
        ` : ""}

        <div class="party-list">
          ${friends.length ? friends.map((f) => {
            const uidUpper = String(f.userId || "").toUpperCase();
            const hasRoom = Boolean(f.room && f.room.roomCode);
            const rCodeUpper = hasRoom ? String(f.room.roomCode || "").toUpperCase() : "";
            const myActive = Boolean(p.active);
            const inSameRoom = hasRoom && myActive && String(p.roomCode || "").toUpperCase() === rCodeUpper;
            const inMyRoom = myActive && (roomParticipantIds.has(uidUpper) || inSameRoom);
            const friendInOtherSession = hasRoom && !inMyRoom;
            const bothActiveSessions = myActive && friendInOtherSession;
            const canRequestJoin = !myActive && hasRoom && f.room.roomAccess !== "invite_only" && !inMyRoom;
            const reqSent = hasRoom && _socialSentJoinReqs.has(`${rCodeUpper}:${uidUpper}`);
            const canInvite = hubConnected && isHost && f.online && !inMyRoom;
            const invited = isHost && _socialSentInvites.has(`${String(p.roomCode || "").toUpperCase()}:${uidUpper}`);
            return `
            <div class="party-person">
              <span class="party-dot ${f.online ? "party-dot--on" : "party-dot--off"}" title="${f.online ? "En línea" : "Desconectado"}"></span>
              <div class="party-person-info">
                <div class="party-person-name">
                  <span>${escapeHtml(f.displayName)}</span>
                  ${inMyRoom ? `<span class="party-pill party-pill--ok">${isHost ? "En tu sala" : "En esta sala"}</span>` : ""}
                  ${hasRoom && !bothActiveSessions && !inMyRoom ? `<span class="party-pill party-pill--live">Sala ${escapeHtml(f.room.roomCode)} · ${f.room.participantsCount || 1}</span>` : ""}
                  ${f.googleAccountName ? `<span class="party-pill">Google: ${escapeHtml(f.googleAccountName)}</span>` : ""}
                </div>
                <div class="party-person-meta">
                  ${escapeHtml(f.userId)}${hasRoom && f.room.currentTitle ? ` · ${escapeHtml(f.room.currentTitle)}` : ""}
                </div>
              </div>
              <div class="party-row">
                ${bothActiveSessions
                  ? `<span class="party-session-status" title="Este amigo está en una sesión activa. Cierra tu sesión actual primero si quieres unirte.">En una sesión</span>`
                  : ""}
                ${canRequestJoin
                  ? (reqSent
                    ? `<button class="btn btn-ghost" type="button" disabled>Solicitud enviada</button>`
                    : `<button class="btn btn-primary" type="button" data-social-join-friend="${escapeHtml(f.userId)}" data-social-join-room="${escapeHtml(f.room.roomCode)}" data-social-join-access="${escapeHtml(f.room.roomAccess || "request")}">${f.room.roomAccess === "open" ? "Unirse" : "Pedir unirse"}</button>`)
                  : (!myActive && friendInOtherSession && f.room.roomAccess === "invite_only"
                    ? `<span class="party-session-status" title="Este amigo está en una sesión solo por invitación.">En una sesión</span>`
                    : "")}
                ${canInvite
                  ? `<button class="btn ${invited && !bothActiveSessions ? "btn-ghost" : "btn-primary"}" type="button" data-social-invite-friend="${escapeHtml(f.userId)}" ${bothActiveSessions ? `data-friend-in-session="1" data-friend-name="${escapeHtml(f.displayName)}"` : ""}>${invited && !bothActiveSessions ? "Reenviar" : "Invitar"}</button>`
                  : ""}
                <button class="btn btn-ghost" type="button" data-friend-toggle="${escapeHtml(f.userId)}">${f.defaultAllowQueue ? "Quitar cola" : "Permitir cola"}</button>
                <button class="btn btn-ghost" type="button" data-friend-remove="${escapeHtml(f.userId)}">Eliminar</button>
              </div>
            </div>
          `;
          }).join("") : `<div class="muted" style="font-size:.84rem">Aún no tienes amigos agregados. Pide el ID de Playzi de tu amigo y envíale una solicitud.</div>`}
        </div>
      </div>
    </div>
  `;
}

document.addEventListener("click", async (ev) => {
  const uiThemeBtn = ev.target.closest("[data-set-theme]");
  if (uiThemeBtn) {
    setTheme(uiThemeBtn.dataset.setTheme);
    return;
  }

  const uiActionBtn = ev.target.closest("[data-action]");
  if (uiActionBtn) {
    const act = uiActionBtn.dataset.action;
    if (act === "library-load-more") {
      runtime._libraryLimit += 100;
      renderLibrary();
      return;
    }
    if (act === "history-load-more") {
      runtime._historyLimit += 100;
      renderHistory();
      return;
    }
    if (act === "check-app-updates") {
      checkForAppUpdates();
      return;
    }
    if (act === "toolbar-update") {
      if (!IS_TAURI) return;
      const st = state.updateStatus?.status || "idle";
      if (st === "available" || st === "downloading" || st === "installing") {
        openUpdateModal(state.updateStatus);
      } else if (st !== "checking") {
        checkForAppUpdates();
      }
      return;
    }
    if (act === "open-update-modal") {
      openUpdateModal();
      return;
    }
    if (act === "retry-web-player") {
      state.player._autoRecoverKey = "";
      loadWebPlayerItem(state.player.index, { forceRefresh: true });
      return;
    }
    if (act === "render-collections") {
      renderCollections();
      return;
    }
  }

  const copyBtn = ev.target.closest("[data-party-copy]");
  if (copyBtn) {
    const text = copyBtn.dataset.partyCopy || "";
    if (text) {
      try {
        await navigator.clipboard.writeText(text);
        toast("Copiado al portapapeles");
      } catch (_) {
        toast("No se pudo copiar automáticamente");
      }
    }
    return;
  }

  const accessBtn = ev.target.closest("[data-party-access]");
  if (accessBtn) {
    try {
      const snap = await api.post("/api/party/room-access", {
        roomAccess: accessBtn.dataset.partyAccess,
      });
      _onPartyStateUpdate(snap, { skipAutoLoad: true });
      toast("Acceso de sala actualizado");
    } catch (err) { toast(err.message); }
    return;
  }

  const policyBtn = ev.target.closest("[data-party-policy]");
  if (policyBtn) {
    const policy = policyBtn.dataset.partyPolicy;
    try {
      const snap = await api.post("/api/party/policy", {
        queuePolicy: policy,
        allowedQueueUserIds: state.party.allowedQueueUserIds || [],
      });
      _onPartyStateUpdate(snap, { skipAutoLoad: true });
      toast("Permisos de cola actualizados");
    } catch (err) { toast(err.message); }
    return;
  }

  const acceptInviteBtn = ev.target.closest("[data-social-accept-invite]");
  if (acceptInviteBtn) {
    const inviteId = acceptInviteBtn.dataset.socialAcceptInvite;
    const inviteUrl = acceptInviteBtn.dataset.socialInviteUrl || "";
    const roomCode = acceptInviteBtn.dataset.socialInviteRoom || "";
    try {
      const socialSnap = await api.post("/api/social/room/invite/dismiss", { inviteId });
      _onSocialStateUpdate(socialSnap);
      toast(`Conectando a sala ${roomCode}...`);
      const snap = await api.post("/api/party/join", { invite: inviteUrl, roomCode: roomCode || null });
      _onPartyStateUpdate(snap);
    } catch (err) { toast(err.message); }
    return;
  }

  const dismissInviteBtn = ev.target.closest("[data-social-dismiss-invite]");
  if (dismissInviteBtn) {
    try {
      const socialSnap = await api.post("/api/social/room/invite/dismiss", {
        inviteId: dismissInviteBtn.dataset.socialDismissInvite,
      });
      _onSocialStateUpdate(socialSnap);
    } catch (err) { toast(err.message); }
    return;
  }

  const friendRespondBtn = ev.target.closest("[data-social-friend-respond]");
  if (friendRespondBtn) {
    try {
      const socialSnap = await api.post("/api/social/friends/respond", {
        requestId: friendRespondBtn.dataset.socialFriendRespond,
        accept: friendRespondBtn.dataset.accept === "1",
      });
      _onSocialStateUpdate(socialSnap);
    } catch (err) { toast(err.message); }
    return;
  }

  const friendCancelBtn = ev.target.closest("[data-social-friend-cancel]");
  if (friendCancelBtn) {
    try {
      const socialSnap = await api.post("/api/social/friends/cancel", {
        requestId: friendCancelBtn.dataset.socialFriendCancel,
      });
      _onSocialStateUpdate(socialSnap);
    } catch (err) { toast(err.message); }
    return;
  }

  const joinRespondBtn = ev.target.closest("[data-social-join-respond]");
  if (joinRespondBtn) {
    try {
      const socialSnap = await api.post("/api/social/room/join-respond", {
        requestId: joinRespondBtn.dataset.socialJoinRespond,
        accept: joinRespondBtn.dataset.accept === "1",
      });
      _onSocialStateUpdate(socialSnap);
    } catch (err) { toast(err.message); }
    return;
  }

  const discordJoinBtn = ev.target.closest("[data-discord-join-respond]");
  if (discordJoinBtn) {
    if (discordJoinBtn.disabled) return;
    discordJoinBtn.disabled = true;
    try {
      const accept = discordJoinBtn.dataset.accept === "1";
      const discordSnap = await api.post("/api/discord/join-respond", {
        userId: discordJoinBtn.dataset.discordJoinRespond,
        accept,
      });
      _onDiscordStateUpdate(discordSnap);
      toast(accept ? "Invitación enviada por Discord." : "Solicitud de Discord rechazada.");
    } catch (err) {
      toast(err.message);
      _refreshDiscordStatus().catch(() => {});
    } finally {
      discordJoinBtn.disabled = false;
    }
    return;
  }

  const discordReconnectBtn = ev.target.closest("[data-discord-reconnect]");
  if (discordReconnectBtn) {
    try {
      const discordSnap = await api.post("/api/discord/reconnect", {});
      _onDiscordStateUpdate(discordSnap);
      toast("Intentando reconectar con Discord...");
    } catch (err) { toast(err.message); }
    return;
  }

  const joinFriendBtn = ev.target.closest("[data-social-join-friend]");
  if (joinFriendBtn) {
    const uid = joinFriendBtn.dataset.socialJoinFriend || "";
    const roomCode = joinFriendBtn.dataset.socialJoinRoom || "";
    const access = joinFriendBtn.dataset.socialJoinAccess || "request";
    const reqKey = `${roomCode.toUpperCase()}:${uid.toUpperCase()}`;
    if (access !== "open") {
      _socialSentJoinReqs.add(reqKey);
      renderParty();
    }
    try {
      await api.post("/api/social/room/join-request", {
        userId: uid,
        roomCode,
      });
      toast(access === "open" ? `Uniéndote a la sala ${roomCode}...` : `Solicitud enviada para la sala ${roomCode}`);
    } catch (err) {
      _socialSentJoinReqs.delete(reqKey);
      renderParty();
      toast(err.message);
    }
    return;
  }

  const inviteFriendBtn = ev.target.closest("[data-social-invite-friend]");
  if (inviteFriendBtn) {
    const uid = inviteFriendBtn.dataset.socialInviteFriend || "";
    const roomCode = state.party?.roomCode || "";
    const targetFriend = (state.social?.friends || []).find(
      (x) => String(x.userId || "").toUpperCase() === uid.toUpperCase()
    );
    const targetRoomCode = String(targetFriend?.room?.roomCode || "").toUpperCase();
    const inOtherSession =
      inviteFriendBtn.dataset.friendInSession === "1" ||
      (Boolean(targetRoomCode) && targetRoomCode !== String(roomCode || "").toUpperCase());
    if (inOtherSession) {
      const friendName = inviteFriendBtn.dataset.friendName || targetFriend?.displayName || "Este amigo";
      toast(`${friendName} está en una sesión activa`);
      return;
    }
    const invKey = `${roomCode.toUpperCase()}:${uid.toUpperCase()}`;
    _socialSentInvites.add(invKey);
    renderParty();
    try {
      await api.post("/api/social/room/invite", {
        userId: uid,
      });
      toast("Invitación enviada");
    } catch (err) {
      _socialSentInvites.delete(invKey);
      renderParty();
      toast(err.message);
    }
    return;
  }

  const saveFriendBtn = ev.target.closest("[data-party-save-friend]");
  if (saveFriendBtn) {
    try {
      if (state.social?.connected) {
        const snap = await api.post("/api/social/friends/request", {
          userId: saveFriendBtn.dataset.partySaveFriend,
        });
        _onSocialStateUpdate(snap);
      } else {
        const resp = await api.post("/api/friends", {
          userId: saveFriendBtn.dataset.partySaveFriend,
          displayName: saveFriendBtn.dataset.partySaveName || "",
          googleAccountName: saveFriendBtn.dataset.partySaveGoogle || "",
          defaultAllowQueue: true,
        });
        state.friends = resp.items || [];
        renderParty();
        toast("Amigo guardado");
      }
    } catch (err) { toast(err.message); }
    return;
  }

  const kickBtn = ev.target.closest("[data-party-kick]");
  if (kickBtn) {
    try {
      const snap = await api.post("/api/party/kick", { userId: kickBtn.dataset.partyKick });
      _onPartyStateUpdate(snap, { skipAutoLoad: true });
      toast("Participante removido");
    } catch (err) { toast(err.message); }
    return;
  }

  const friendToggle = ev.target.closest("[data-friend-toggle]");
  if (friendToggle) {
    const uid = friendToggle.dataset.friendToggle;
    const list = (state.social?.friends?.length ? state.social.friends : state.friends) || [];
    const f = list.find((x) => x.userId === uid);
    if (!f) return;
    try {
      const resp = await api.post("/api/friends", {
        userId: f.userId,
        displayName: f.displayName,
        googleAccountName: f.googleAccountName || "",
        defaultAllowQueue: !f.defaultAllowQueue,
      });
      state.friends = resp.items || [];
      await _refreshSocialStatus();
      renderParty();
    } catch (err) { toast(err.message); }
    return;
  }

  const friendRemove = ev.target.closest("[data-friend-remove]");
  if (friendRemove) {
    try {
      const uid = friendRemove.dataset.friendRemove;
      if (state.social?.connected) {
        const snap = await api.post("/api/social/friends/remove", { userId: uid });
        _onSocialStateUpdate(snap);
      } else {
        const resp = await api.delete(`/api/friends/${encodeURIComponent(uid)}`);
        state.friends = resp.items || [];
        renderParty();
        toast("Amigo eliminado");
      }
    } catch (err) { toast(err.message); }
    return;
  }

  const seekBtn = ev.target.closest("[data-seek-sec]");
  if (seekBtn) {
    if (_partyIsGuest()) {
      toast("Solo el host puede cambiar la posición en Watch Party.");
      return;
    }
    const sec = Number(seekBtn.dataset.seekSec);
    if (Number.isFinite(sec) && sec >= 0) {
      if (state.player.vjs && !state.player.vjs.isDisposed()) {
        state.player.vjs.currentTime(sec);
        state.player.vjs.play().catch(() => {});
        const stage = document.querySelector(".watch-video-stage");
        if (stage) stage.scrollIntoView({ behavior: "smooth", block: "nearest" });
      }
    }
    return;
  }

  const watchAct = ev.target.closest("[data-watch-action]");
  if (watchAct) {
    const act = watchAct.dataset.watchAction;
    if (act === "toggle-desc") {
      state.player.descExpanded = !state.player.descExpanded;
      _renderWatchDescription();
      return;
    }
    if (act === "load-more-comments" && state.player.commentsNext) {
      _loadVideoComments(state.player.commentsNext, state.player._loadingId, { reset: false });
      return;
    }
  }

  const sortBtn = ev.target.closest("[data-comment-sort]");
  if (sortBtn) {
    if (state.player.commentsLoading) return;
    const idx = Number(sortBtn.dataset.commentSort);
    const opts = state.player.details?.commentsSortOptions || [];
    if (Number.isFinite(idx) && opts[idx]?.continuation) {
      state.player.commentsSortIndex = idx;
      _loadVideoComments(opts[idx].continuation, state.player._loadingId, { reset: true });
    }
    return;
  }

  const repToggle = ev.target.closest("[data-comment-replies]");
  if (repToggle) {
    _toggleCommentReplies(repToggle.dataset.commentReplies);
    return;
  }

  const repMore = ev.target.closest("[data-comment-replies-more]");
  if (repMore) {
    _loadMoreCommentReplies(repMore.dataset.commentRepliesMore);
    return;
  }

  if (ev.target.closest("#overlayExternalBtn")) {
    $("#playerExternal")?.click();
    return;
  }

  const actionBtn = ev.target.closest("[data-party-action]");
  if (!actionBtn) {
    if (runtime._partyUsersCardOpen && !ev.target.closest("#watch-party-bar")) {
      runtime._partyUsersCardOpen = false;
      _updateWatchPartyBar();
    }
    const openChapPop = document.querySelector(".vjs-chapters-popover");
    if (openChapPop && !ev.target.closest(".vjs-chapters-popover") && !ev.target.closest(".vjs-chapter-display-btn")) {
      openChapPop.remove();
    }
    return;
  }
  const action = actionBtn.dataset.partyAction;

  if (action === "toggle-users-card") {
    runtime._partyUsersCardOpen = !runtime._partyUsersCardOpen;
    _updateWatchPartyBar();
    return;
  }
  if (action === "close-users-card") {
    runtime._partyUsersCardOpen = false;
    _updateWatchPartyBar();
    return;
  }
  if (action === "open-view") { runtime._partyUsersCardOpen = false; setView("party"); return; }
  if (action === "go-watch") { setView("watch"); return; }
  if (action === "resync") {
    runtime._partyLastSyncedUrl = "";
    _partyLastAppliedVersion = -1;
    _partyGuestControlHoldUntil = 0;
    _onPartyStateUpdate(state.party);
    toast("Sincronizando con el host...");
    return;
  }
  if (action === "save-profile") {
    const name = ($("#partyDisplayName")?.value || "").trim();
    try {
      state.userProfile = await api.post("/api/profile", { displayName: name });
      renderParty();
      toast("Perfil actualizado");
    } catch (err) { toast(err.message); }
    return;
  }
  if (action === "send-friend-request") {
    const userId = ($("#friendIdInput")?.value || "").trim();
    try {
      const snap = await api.post("/api/social/friends/request", { userId });
      _onSocialStateUpdate(snap);
      const inp = $("#friendIdInput");
      if (inp) inp.value = "";
    } catch (err) { toast(err.message); }
    return;
  }
  if (action === "add-friend") {
    const userId = ($("#friendIdInput")?.value || "").trim();
    const displayName = ($("#friendNameInput")?.value || "").trim();
    const defaultAllowQueue = Boolean($("#friendDefaultQueue")?.checked);
    try {
      const resp = await api.post("/api/friends", { userId, displayName, defaultAllowQueue });
      state.friends = resp.items || [];
      renderParty();
      toast("Amigo agregado localmente");
    } catch (err) { toast(err.message); }
    return;
  }
  if (action === "start-host") {
    const queuePolicy = $("#partyHostPolicy")?.value || "all";
    const roomAccess = $("#partyRoomAccess")?.value || "request";
    const media = _getCurrentMediaState();
    const initialQueue = (state.player.queue || []).map((q) => ({
      url: q.url,
      title: q.title || q.url,
      thumbnail: q.thumbnail || "",
      channel: q.channel || "",
      durationText: q.durationText || "",
      sourceContext: state.player.sourceContext || "search",
    }));
    try {
      const snap = await api.post("/api/party/host", {
        queuePolicy,
        roomAccess,
        useRelay: true,
        initialQueue,
        initialIndex: state.player.index || 0,
        initialPositionSecs: media.positionSecs || 0,
        initialIsPlaying: media.isPlaying || false,
      });
      _onPartyStateUpdate(snap, { skipAutoLoad: true });
      toast(`Sala creada · ${snap.roomCode}`);
    } catch (err) { toast(err.message); }
    return;
  }
  if (action === "join-session") {
    const invite = ($("#partyJoinInvite")?.value || "").trim();
    const roomCode = ($("#partyJoinRoom")?.value || "").trim();
    try {
      toast("Conectando a la sesión...");
      const snap = await api.post("/api/party/join", { invite, roomCode: roomCode || null });
      _onPartyStateUpdate(snap);
    } catch (err) { toast(err.message); }
    return;
  }
  if (action === "leave") {
    try {
      const snap = await api.post("/api/party/leave", {});
      _onPartyStateUpdate(snap, { skipAutoLoad: true });
      toast("Sesión finalizada");
    } catch (err) { toast(err.message); }
    return;
  }
});

document.addEventListener("change", async (ev) => {
  const permChk = ev.target.closest("[data-party-perm-user]");
  if (permChk) {
    if (!state.party?.active || state.party.role !== "host") return;
    const userId = permChk.dataset.partyPermUser;
    const permKey = permChk.dataset.partyPermKey;
    if (!userId || !permKey) return;
    try {
      const snap = await api.post("/api/party/permissions", {
        userId,
        [permKey]: Boolean(permChk.checked),
      });
      _onPartyStateUpdate(snap, { skipAutoLoad: true });
    } catch (err) {
      permChk.checked = !permChk.checked;
      toast(err.message);
    }
    return;
  }

  const allowChk = ev.target.closest("[data-party-allow-uid]");
  if (!allowChk || !state.party?.active || state.party.role !== "host") return;
  const uid = allowChk.dataset.partyAllowUid;
  const set = new Set(state.party.allowedQueueUserIds || []);
  if (allowChk.checked) set.add(uid);
  else set.delete(uid);
  try {
    const snap = await api.post("/api/party/policy", {
      queuePolicy: "selected",
      allowedQueueUserIds: Array.from(set),
    });
    _onPartyStateUpdate(snap, { skipAutoLoad: true });
  } catch (err) { toast(err.message); }
});
