import { resolvePlayback } from "./playback_state.js";
import { windowQuality, tuneBuffer } from "./resources.js";
import {
  _isMembersOnlyError,
  _logWebPlayer,
  _markMembersOnlyByUrl,
  api,
  streamDashProxyUrl,
  streamMasterProxyUrl,
  streamProxyUrl,
} from "../api.js";
import { refreshLists } from "../auth.js";
import {
  ensureLibmpvStatus,
  getLibmpvPlaybackPosition,
  isLibmpvActive,
  loadLibmpvStream,
  stopLibmpv,
} from "./libmpv_bridge.js";
import {
  _applyMediaSync,
  _applyPartyPlayerRestrictions,
  _lockPartySync,
  _onLocalMediaEvent,
  _onPartyStateUpdate,
  _partyCanPlayPause,
  _pushHostPlaybackSync,
  _syncDiscordMediaPresence,
} from "../party.js";
import {
  _applySavedVolumeToMusic,
  _applySavedVolumeToVideo,
  _armMusicStallWatchdog,
  _checkMusicCrossfadeOrGapless,
  _clampVolume,
  _closeMediaAudioGraph,
  _getLoudnessGainFactor,
  _getVideoMediaEl,
  _mediaAudioGraphs,
  _onMusicTimeProgress,
  resetAudioRecoveryProgress,
  _resumeMediaAudioGraph,
  _resumeMusicAudioGraph,
  _resumeVideoAudioGraph,
  _saveVolumeState,
  _setCurrentLoudnessDb,
  _setGraphGain,
  _setMusicBuffering,
  _setupMusicListeners,
  _sliderToLinearVolume,
  cancelDualDeckTransition,
  getCompanionDuckFactor,
} from "../player/audio.js";
import {
  _applyVideoDetailsToPlayer,
  _attachScrubPreview,
  _clearPlayerSubtitles,
  _mountVjsDuotoneIcons,
  _registerAudioMenu,
  _registerChapterButton,
  _registerQualityMenu,
  _registerSubtitleMenu,
  _registerTheaterBtn,
  _renderPlayerChapters,
  _revokeSubtitleBlob,
  _updateCurrentChapterIndicator,
} from "../player/controls.js";
import { _markQueueItemsAdded, _maybePrefetchNextItem, _resetQueueAddedTracking, _scheduleAddedQueuePrefetch } from "../player/prefetch.js";
import { clearLyrics, loadLyricsForItem, syncLyricsTime } from "../player/lyrics.js";
import { consumeSleepTimerEndOfTrack } from "../player/sleep_timer.js";
import { notifyMascotSessionEvent, recordMascotBehavior } from "../companion/mascot.js";
import { checkSponsorBlockTime, clearSponsorBlock, loadSponsorBlockForItem, renderSponsorBlockMarkers } from "../player/sponsorblock.js";
import { reportTrackTransition } from "../views/stats.js";
import {
  _hideMiniPlayer,
  _loadVideoDetails,
  _setLoadingStage,
  _showMiniPlayer,
  _startLoadingStatus,
  _stopLoadingStatus,
  _updateMiniPlayer,
  _updatePlayerControls,
  _updateWatchMeta,
  _updateWatchQueue,
  _updateWatchRelated,
  renderWatch,
} from "../player/watch_ui.js";
import {
  $,
  IS_TAURI,
  PLAYER_ICONS,
  runtime,
  state,
} from "../state.js";
import {
  _ambient,
  _ambientClear,
  _ambientStop,
  _ambientTickVideo,
  _syncAmbientState,
  setView,
} from "../theme.js";
import {
  _extractVideoIdFromUrl,
  _extractYtVideoId,
  _formatTime,
  _isExpandablePlaylistOrMix,
  _isMixUrlOrItem,
  _isRecommendedMix,
  _resolvePlaylistOrMixItems,
  canonicalHistoryKey,
  deriveThumbnail,
  escapeHtml,
  isUrl,
  thumbSrc,
  toast,
} from "../utils.js";

let _lastHistoryRecordSig = "";
let _lastHistoryRecordAt = 0;
let _lastHistoryMetaByKey = new Map();

function _recordIntegratedHistory(item, opts = {}) {
  if (!item || (!item.url && !item.target)) return;
  if (opts.isAutoRecovery || opts.keepAudioLang) return;
  const isAudio = Boolean(state.player.audioOnly);
  const isMusic = state.player.sourceContext === "music" || isAudio;
  const rawUrl = String(item.url || "").trim();
  const target = rawUrl || String(item.target || "").trim();
  const source = isMusic
    ? "music"
    : /music\.youtube\.com/i.test(rawUrl)
      ? "music"
      : /(?:youtube\.com|youtu\.be)/i.test(rawUrl)
        ? "youtube"
        : "local";
  const kind = isAudio ? "audio" : "video";
  const player = opts.player || (isAudio ? "web-audio" : "web-video");
  const title = String(item.title || "").trim();
  const thumbnail = String(item.thumbnail || deriveThumbnail(target) || "").trim();
  const channel = String(item.channel || "").trim();
  const durationText = String(item.durationText || "").trim();
  const key = canonicalHistoryKey({ url: rawUrl, target, title });
  const richScore = (title && !/^https?:\/\//i.test(title) ? 1 : 0)
    + (thumbnail ? 1 : 0)
    + (channel ? 1 : 0)
    + (durationText ? 1 : 0);
  const sig = `${key}|${kind}|${title}|${thumbnail}|${channel}|${durationText}`;
  const now = Date.now();
  if (sig === _lastHistoryRecordSig && now - _lastHistoryRecordAt < 30000) return;
  if (opts.isMetadataUpdate) {
    const prevMeta = _lastHistoryMetaByKey.get(key);
    if (prevMeta && richScore <= prevMeta.richScore && title === prevMeta.title && thumbnail === prevMeta.thumbnail && channel === prevMeta.channel && durationText === prevMeta.durationText) {
      return;
    }
  }
  _lastHistoryRecordSig = sig;
  _lastHistoryRecordAt = now;
  _lastHistoryMetaByKey.set(key, { richScore, title, thumbnail, channel, durationText });
  if (_lastHistoryMetaByKey.size > 100) {
    const firstKey = _lastHistoryMetaByKey.keys().next().value;
    _lastHistoryMetaByKey.delete(firstKey);
  }
  api.post("/api/history", {
    action: "play",
    source,
    url: /^https?:\/\//i.test(rawUrl) ? rawUrl : "",
    target,
    title: title || target,
    thumbnail,
    channel,
    durationText,
    player,
    kind,
  }).then((res) => {
    const saved = res?.item;
    if (!saved) return;
    const savedKey = canonicalHistoryKey(saved);
    const cur = Array.isArray(state.history) ? state.history : [];
    state.history = [saved, ...cur.filter((h) => canonicalHistoryKey(h) !== savedKey)].slice(0, 500);
    window.dispatchEvent(new CustomEvent("playzi:history-updated"));
  }).catch(() => {});
}

function _stopAndResetMediaEl(el) {
  if (!el) return;
  try { el.pause?.(); } catch (_) {}
  try { el.removeAttribute?.("src"); } catch (_) {}
  try { el.load?.(); } catch (_) {}
}

export function _teardownMediaSurface(prepared = null) {
  if (!prepared?.outgoing) releaseOutgoing?.();
  if (isLibmpvActive()) {
    stopLibmpv();
  }
  cancelDualDeckTransition();
  _stopLoadingStatus();
  _revokeSubtitleBlob();
  _ambientStop();
  _ambientClear();
  if (state.player._listenerAbort) {
    state.player._listenerAbort.abort();
    state.player._listenerAbort = null;
  }

  const mediaEls = new Set();
  const addMedia = (el) => { if (el) mediaEls.add(el); };

  if (state.player.vjs && !state.player.vjs.isDisposed()) {
    addMedia(_getVideoMediaEl(state.player.vjs));
  }
  addMedia(_activeAudioDeckEl);
  addMedia(_getAudioEl());
  if (typeof document !== "undefined") {
    addMedia(document.getElementById("webPlayerVideo_html5_api"));
    addMedia(document.getElementById("webPlayerVideo"));
    addMedia(document.getElementById("webPlayerAudio_html5_api"));
    addMedia(document.getElementById("webPlayerAudio"));
    addMedia(document.getElementById("playziDeckB"));
  }

  _activeAudioDeckEl = null;

  for (const el of mediaEls) {
    if (el === prepared?.media || el === prepared?.root) continue;
    _stopAndResetMediaEl(el);
    _closeMediaAudioGraph(el, false);
  }

  if (state.player.vjs && !state.player.vjs.isDisposed()) {
    state.player.vjs.dispose();
    state.player.vjs = null;
  }
  if (state.player.audioVjs && !state.player.audioVjs.isDisposed()) {
    state.player.audioVjs.dispose();
    state.player.audioVjs = null;
  }

  if (!prepared?.outgoing) _closeMediaAudioGraph(null, true);
  if (IS_TAURI && !prepared) {
    api.post("/api/player/proxy-cancel", {}).catch(() => {});
  }
}

export function _destroyPlayer() {
  _teardownMediaSurface();
  clearSponsorBlock();
  clearLyrics();
  state.player.current = null;
  _autoSwitchedAudioOnly = false;
  state.player.queue = [];
  state.player._originalQueue = [];
  state.player.loading = false;
  state.player.buffering = false;
  state.player.theaterMode = false;
  state.player.details = null;
  state.player.detailsLoading = false;
  state.player.detailsVideoId = "";
  state.player.descExpanded = false;
  state.player.comments = [];
  state.player.commentsNext = null;
  state.player.commentsTotalText = "";
  state.player.commentsLoading = false;
  state.player.commentsLoaded = false;
  state.player.commentsReplies = {};
  state.player.activeSubtitle = null;
  state.player.audioOnly = false;
  state.player.sourceContext = "search";
  state.player.playlistUrl = "";
  const watchEl = $("#view-watch");
  if (watchEl) watchEl.classList.remove("watch-theater-active");
  _syncDiscordMediaPresence(true);
}

export function _nativePlayerBarHtml() {
  if (!IS_TAURI || !state.player.native?.active) return "";
  const st = state.player.native;
  const isMpv = (st.backend || "mpv") === "mpv";
  const pauseLabel = st.paused ? `${PLAYER_ICONS.play(14)}<span>Reanudar</span>` : `${PLAYER_ICONS.pause(14)}<span>Pausar</span>`;
  const muteLabel = st.muted ? `${PLAYER_ICONS.volMute(15)}<span>Con sonido</span>` : `${PLAYER_ICONS.volHigh(15)}<span>Silenciar</span>`;
  const ipcBtns = isMpv
    ? `
      <button class="btn btn-ghost btn-with-ico" type="button" data-native-ctrl="toggle">${pauseLabel}</button>
      <button class="btn btn-ghost" type="button" data-native-ctrl="seek-back">-10s</button>
      <button class="btn btn-ghost" type="button" data-native-ctrl="seek-fwd">+10s</button>
      <button class="btn btn-ghost btn-with-ico" type="button" data-native-ctrl="mute">${muteLabel}</button>
    `
    : "";
  return `
    <div class="watch-actions" style="margin-top:8px;padding:8px 10px;border-radius:10px;background:var(--surface-2,rgba(255,255,255,0.04))">
      <span class="badge">${escapeHtml(st.backend || "mpv")} · ${escapeHtml(st.hwdec || "auto-safe")}</span>
      ${ipcBtns}
      <button class="btn btn-ghost btn-with-ico" type="button" data-native-ctrl="stop">${PLAYER_ICONS.stop(13)}<span>Detener</span></button>
    </div>
  `;
}

export async function refreshNativePlayerStatus() {
  if (!IS_TAURI) return null;
  try {
    const status = await window.__TAURI__.core.invoke("player_status");
    state.player.native = status?.state || null;
    state.player.capabilities = status?.capabilities || null;
    state.player.engineCapabilities = status?.engineCapabilities || null;
    return status;
  } catch (_) {
    return null;
  }
}

export async function sendNativePlayerControl(command) {
  if (!IS_TAURI) return;
  try {
    const updated = await window.__TAURI__.core.invoke("player_control", { command });
    state.player.native = updated;
    if (state.view === "watch") _updateWatchMeta();
  } catch (err) {
    toast(String(err?.message || err));
  }
}

import { channelId } from "../content.js";
import { playbackPreferences } from "./preferences.js";

export function _itemToQueueEntry(item) {
  const rawDur = Number(item.duration || item.durationSecs || 0);
  const hasDur = Number.isFinite(rawDur) && rawDur > 0;
  const rawText = String(item.durationText || "").trim();
  return {
    url: item.url,
    title: item.title || item.url,
    thumbnail: item.thumbnail || "",
    channel: item.channel || item.sourceChannelName || "",
    channelId: channelId(item),
    channelUrl: item.channelUrl || "",
    duration: hasDur ? Math.round(rawDur) : null,
    durationSecs: hasDur ? rawDur : 0,
    durationText: (rawText && rawText !== "--:--") ? rawText : (hasDur ? _formatTime(rawDur) : ""),
    source: item.source || "",
    resultType: item.resultType || "",
  };
}

// ── Rust PlaybackSession bridge (H1) ─────────────────────────────────────────

let _lastRustQueueRevision = 0;

function _syncRustQueue(path, body = {}) {
  if (!IS_TAURI) return;
  return api.post(path, body)
    .then((snap) => {
      if (snap && typeof snap.revision === "number" && snap.revision > _lastRustQueueRevision) {
        _lastRustQueueRevision = snap.revision;
      }
    })
    .catch(() => {});
}

let _sessionProgressTimer = null;
let _lastPersistedPos = -1;
let _lastPersistedPaused = null;
let _lastPersistedUrl = "";

function _flushSessionProgress({ force = false } = {}) {
  if (!IS_TAURI || !state.player.current || state.player.loading) return;
  const curUrl = String(state.player.current.url || "").trim();
  if (!curUrl) return;
  const pos = _currentPlaybackPosition();
  const secs = Number.isFinite(pos.currentTime) && pos.currentTime > 0 ? pos.currentTime : 0;
  const dur = Number.isFinite(pos.duration) && pos.duration > 0
    ? pos.duration
    : Number(state.player.current.duration || state.player.current.durationSecs || 0) || 0;
  const rate = Number.isFinite(pos.playbackRate) && pos.playbackRate > 0 ? pos.playbackRate : 1;
  const paused = Boolean(pos.paused);
  const changed = force
    || curUrl !== _lastPersistedUrl
    || paused !== _lastPersistedPaused
    || Math.abs(secs - _lastPersistedPos) >= 4;
  if (!changed) return;
  _lastPersistedUrl = curUrl;
  _lastPersistedPos = secs;
  _lastPersistedPaused = paused;
  api.post("/api/session/progress", {
    positionSecs: secs,
    durationSecs: dur,
    playbackRate: rate,
    persist: true,
  }).catch(() => {});
}

export function startSessionPersistenceSync() {
  if (!IS_TAURI || _sessionProgressTimer) return;
  _sessionProgressTimer = setInterval(() => _flushSessionProgress({ force: false }), 12000);
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "hidden") {
      _flushSessionProgress({ force: true });
    }
  });
  window.addEventListener("beforeunload", () => {
    _flushSessionProgress({ force: true });
  });
}

export async function resumePersistedSession() {
  const saved = state.persistedSession;
  if (!saved || !Array.isArray(saved.queue) || !saved.queue.length) return false;
  state.persistedSession = null;
  const queue = saved.queue.map((entry) => ({
    ...entry,
    durationSecs: entry.duration || entry.durationSecs || null,
  }));
  const index = Number.isInteger(saved.index) && saved.index >= 0 && saved.index < queue.length
    ? saved.index
    : 0;
  const sourceContext = saved.sourceContext || (saved.audioOnly ? "music" : "search");
  const audioOnly = typeof saved.audioOnly === "boolean" ? saved.audioOnly : sourceContext === "music";

  _resetQueueAddedTracking();
  state.player.audioOnly = audioOnly;
  state.player.sourceContext = sourceContext;
  state.player.playlistUrl = "";
  state.player.shuffle = Boolean(saved.shuffle);
  state.player.repeat = saved.repeat || "none";
  if (typeof saved.autoplay === "boolean") state.player.autoplay = saved.autoplay;
  state.player._originalQueue = [...queue];
  state.player.queue = queue;
  state.player.index = index;
  state.player.current = null;
  state.player.loading = true;

  _syncRustQueue("/api/queue/set", {
    items: queue.map(_itemToQueueEntry),
    index,
    sourceContext,
    audioOnly,
  });
  setView("watch");
  await loadWebPlayerItem(index, {
    resumeTime: Number(saved.positionSecs || 0) > 1 ? Number(saved.positionSecs) : 0,
    resumeRate: Number(saved.playbackRate || 1) || 1,
    isResume: true,
  });
  return true;
}

export async function discardPersistedSession() {
  state.persistedSession = null;
  if (IS_TAURI) {
    await api.post("/api/session/discard", {}).catch(() => {});
  }
  return true;
}

export function applyRustQueueSession(snap, { showMini = true } = {}) {
  if (!snap || typeof snap !== "object") return;
  if (typeof snap.revision === "number") {
    if (snap.revision <= _lastRustQueueRevision && state.player.current?.url === snap.current?.url) {
      return;
    }
    _lastRustQueueRevision = snap.revision;
  }
  const queue = Array.isArray(snap.queue) ? snap.queue : [];
  const nextIndex = Number.isInteger(snap.index) ? snap.index : 0;
  const nextCurrent = snap.current || queue[nextIndex] || null;
  const prevKey = state.player.current ? String(state.player.current.url || state.player.current.id || "") : "";
  const nextKey = nextCurrent ? String(nextCurrent.url || nextCurrent.id || "") : "";
  if (prevKey && nextKey && prevKey !== nextKey) {
    reportTrackTransition("natural");
  }
  state.player.queue = queue;
  state.player.index = nextIndex;
  state.player.current = nextCurrent;
  state.player.shuffle = Boolean(snap.shuffle);
  if (snap.repeat) state.player.repeat = String(snap.repeat);
  if (typeof snap.autoplay === "boolean") state.player.autoplay = snap.autoplay;
  if (snap.sourceContext) state.player.sourceContext = snap.sourceContext;
  if (typeof snap.audioOnly === "boolean") state.player.audioOnly = snap.audioOnly;
  _updateWatchMeta();
  _updateWatchQueue();
  _updatePlayerControls();
  _updateMediaSession();
  if (showMini && state.player.current && state.view !== "watch") {
    _showMiniPlayer();
  }
}

// ── Player controls: shuffle / repeat / autoplay / queue ─────────────────────

export function toggleShuffle() {
  if (!state.player.shuffle) {
    state.player._originalQueue = [...state.player.queue];
    const current = state.player.queue[state.player.index];
    const rest = state.player.queue.filter((_, i) => i !== state.player.index);
    for (let i = rest.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      [rest[i], rest[j]] = [rest[j], rest[i]];
    }
    state.player.queue = [current, ...rest];
    state.player.index = 0;
    state.player.shuffle = true;
  } else {
    const current = state.player.current;
    state.player.queue = [...state.player._originalQueue];
    state.player.index = state.player.queue.findIndex((item) => item.url === current?.url);
    if (state.player.index === -1) state.player.index = 0;
    state.player._originalQueue = [];
    state.player.shuffle = false;
  }
  _syncRustQueue("/api/queue/shuffle");
  _updateWatchQueue();
  _updatePlayerControls();
}

export function cycleRepeat() {
  const modes = ["none", "one", "all"];
  const i = modes.indexOf(state.player.repeat);
  state.player.repeat = modes[(i + 1) % 3];
  _syncRustQueue("/api/queue/repeat");
  _updatePlayerControls();
}

export function toggleAutoplay() {
  state.player.autoplay = !state.player.autoplay;
  localStorage.setItem("playzi-autoplay", state.player.autoplay ? "1" : "0");
  _syncRustQueue("/api/queue/autoplay", { enabled: state.player.autoplay });
  _updatePlayerControls();
}

export async function _onTrackEnded(opts = {}) {
  const reason = opts?.reason === "skip" ? "skip" : "natural";
  reportTrackTransition(reason);
  _finishYtWatchReporting();
  if (consumeSleepTimerEndOfTrack()) {
    return;
  }
  if (state.player.repeat === "one") {
    loadWebPlayerItem(state.player.index, { fromNaturalEnd: reason === "natural" });
    return;
  }
  if (state.player.index < state.player.queue.length - 1) {
    loadWebPlayerItem(state.player.index + 1, { fromNaturalEnd: reason === "natural" });
    return;
  }
  if (state.player.repeat === "all" && state.player.queue.length > 0) {
    loadWebPlayerItem(0, { fromNaturalEnd: reason === "natural" });
    return;
  }
  if (state.player.autoplay && state.player.current?.url) {
    try {
      const data = await api.get(`/api/radio?url=${encodeURIComponent(state.player.current.url)}`);
      if (data.items?.length) {
        toast("Autoplay: cargando mix relacionado...");
        state.player.queue.push(...data.items);
        if (state.player.shuffle) state.player._originalQueue.push(...data.items);
        _syncRustQueue("/api/queue/add", { items: data.items.map(_itemToQueueEntry), playNext: false });
        _updateWatchQueue();
        loadWebPlayerItem(state.player.index + 1, { fromNaturalEnd: reason === "natural" });
        return;
      }
    } catch (_) {}
  }
  notifyMascotSessionEvent("queue_end");
}

export async function moveMediaQueueItem(from, to) {
  const player = state.player;
  if (player.shuffle || state.party?.active) throw new Error("Desactiva el modo aleatorio o la cola compartida para reordenar.");
  const queue = player.queue.slice();
  if (!queue[from] || !queue[to]) throw new Error("La posición no existe en la cola.");
  const current = queue[player.index];
  queue.splice(to, 0, queue.splice(from, 1)[0]);
  const index = queue.indexOf(current);
  if (index < 0) throw new Error("No hay reproducción activa.");
  player.queue = queue;
  player.index = index;
  await _syncRustQueue("/api/queue/set", {
    items: queue.map(_itemToQueueEntry), index, audioOnly: player.audioOnly, sourceContext: player.sourceContext,
  });
  _updateWatchQueue();
}

// Batch insert keeps "play next" in the requested order and syncs one Rust update.
export async function enqueueMediaBatch(entries, next = false) {
  if (!entries.length) throw new Error("No hay elementos para añadir.");
  if (state.party?.active) throw new Error("Usa la cola de la sesión compartida.");
  if (!state.player.current && !state.player.queue.length) {
    const music = String(entries[0].url).includes("music.youtube.com");
    return openWatchQueue(entries, 0, music ? "music" : "search");
  }
  const index = next ? state.player.index + 1 : state.player.queue.length;
  state.player.queue.splice(index, 0, ...entries);
  if (state.player.shuffle) state.player._originalQueue.push(...entries);
  await _syncRustQueue("/api/queue/add", { items:entries, playNext:next });
  _markQueueItemsAdded(entries);
  _updateWatchQueue();
}

export async function addToQueue(item) {
  const isPlaylistOrMix = _isExpandablePlaylistOrMix(item);
  let entries;
  if (isPlaylistOrMix) {
    toast("Cargando cola de la playlist...");
    try {
      entries = await _resolvePlaylistOrMixItems(item);
    } catch (err) {
      toast(err.message);
      return;
    }
  } else {
    entries = [_itemToQueueEntry(item)];
  }
  if (!entries.length) return;

  if (state.party?.active) {
    if (state.party.role !== "host" && !state.party.canSelfQueue) {
      toast("El host no ha habilitado permisos de cola para tu usuario");
      return;
    }
    try {
      let snap = null;
      for (const entry of entries) {
        const ctx = String(entry.url || "").includes("music.youtube.com") ? "music" : (state.view === "watch" ? state.player.sourceContext : state.view);
        snap = await api.post("/api/party/queue/add", {
          item: { ...entry, sourceContext: ctx || "search" },
          playNext: false,
        });
      }
      if (snap) _onPartyStateUpdate(snap);
      toast(entries.length > 1 ? `Añadidas ${entries.length} pistas a la cola compartida` : "Añadido a la cola compartida");
    } catch (err) {
      toast(err.message);
    }
    return;
  }
  if (!state.player.current && !state.player.queue.length) {
    const ctx = String(item.url || "").includes("music.youtube.com") ? "music" : state.view;
    openWatchQueue(entries, 0, ctx);
    return;
  }
  state.player.queue.push(...entries);
  if (state.player.shuffle) state.player._originalQueue.push(...entries);
  _syncRustQueue("/api/queue/add", { items: entries, playNext: false });
  _markQueueItemsAdded(entries);
  _updateWatchQueue();
  toast(entries.length > 1 ? `Añadidas ${entries.length} pistas a la cola` : "Añadido a la cola");
}

async function playNext(item) {
  const isPlaylistOrMix = _isExpandablePlaylistOrMix(item);
  let entries;
  if (isPlaylistOrMix) {
    toast("Cargando cola de la playlist...");
    try {
      entries = await _resolvePlaylistOrMixItems(item);
    } catch (err) {
      toast(err.message);
      return;
    }
  } else {
    entries = [_itemToQueueEntry(item)];
  }
  if (!entries.length) return;

  if (state.party?.active) {
    if (state.party.role !== "host" && !state.party.canSelfQueue) {
      toast("El host no ha habilitado permisos de cola para tu usuario");
      return;
    }
    try {
      let snap = null;
      for (let i = entries.length - 1; i >= 0; i--) {
        const entry = entries[i];
        const ctx = String(entry.url || "").includes("music.youtube.com") ? "music" : (state.view === "watch" ? state.player.sourceContext : state.view);
        snap = await api.post("/api/party/queue/add", {
          item: { ...entry, sourceContext: ctx || "search" },
          playNext: true,
        });
      }
      if (snap) _onPartyStateUpdate(snap);
      toast(entries.length > 1 ? `Se reproducirán ${entries.length} pistas a continuación` : "Se reproducirá a continuación en la sesión");
    } catch (err) {
      toast(err.message);
    }
    return;
  }
  if (!state.player.current && !state.player.queue.length) {
    const ctx = String(item.url || "").includes("music.youtube.com") ? "music" : state.view;
    openWatchQueue(entries, 0, ctx);
    return;
  }
  state.player.queue.splice(state.player.index + 1, 0, ...entries);
  if (state.player.shuffle) state.player._originalQueue.push(...entries);
  _syncRustQueue("/api/queue/add", { items: entries, playNext: true });
  _markQueueItemsAdded(entries);
  _updateWatchQueue();
  toast(entries.length > 1 ? `Se reproducirán ${entries.length} pistas a continuación` : "Se reproducirá a continuación");
}

function _updateMediaSession() {
  if (!navigator.mediaSession) return;
  const item = state.player.current;
  if (!item) return;
  navigator.mediaSession.metadata = new MediaMetadata({
    title: item.title || "",
    artist: item.channel || "",
    artwork: item.thumbnail
      ? [{ src: thumbSrc(item.thumbnail, true), sizes: "544x544", type: "image/jpeg" }]
      : [],
  });
  const resolveMedia = () => ({
    libmpv: Boolean(state.player.libmpvActive),
    audioVjs: state.player.audioVjs && !state.player.audioVjs.isDisposed() ? state.player.audioVjs : null,
    audioEl: Boolean(state.player.audioOnly) ? _getAudioEl() : null,
    vjs: state.player.vjs && !state.player.vjs.isDisposed() ? state.player.vjs : null,
    webVideo: typeof document !== "undefined" ? document.getElementById?.("webPlayerVideo") : null,
  });
  navigator.mediaSession.setActionHandler("play", () => {
    const m = resolveMedia();
    if (m.libmpv) void import("./libmpv_bridge.js").then((mod) => mod.libmpvControl({ action: "setPause", paused: false })).catch(() => {});
    else if (m.audioVjs) m.audioVjs.play().catch?.(() => {});
    else if (m.audioEl) m.audioEl.play().catch(() => {});
    else if (m.vjs) m.vjs.play();
    else if (m.webVideo) m.webVideo.play?.().catch?.(() => {});
    navigator.mediaSession.playbackState = "playing";
  });
  navigator.mediaSession.setActionHandler("pause", () => {
    const m = resolveMedia();
    if (m.libmpv) void import("./libmpv_bridge.js").then((mod) => mod.libmpvControl({ action: "setPause", paused: true })).catch(() => {});
    else if (m.audioVjs) m.audioVjs.pause();
    else if (m.audioEl) m.audioEl.pause();
    else if (m.vjs) m.vjs.pause();
    else if (m.webVideo) m.webVideo.pause?.();
    navigator.mediaSession.playbackState = "paused";
  });
  navigator.mediaSession.setActionHandler("previoustrack", () => {
    if (state.player.index > 0) loadWebPlayerItem(state.player.index - 1);
  });
  navigator.mediaSession.setActionHandler("nexttrack", () => {
    if (state.player.index < state.player.queue.length - 1) loadWebPlayerItem(state.player.index + 1);
    else _onTrackEnded();
  });
  navigator.mediaSession.setActionHandler("seekbackward", (d) => {
    const s = d?.seekOffset ?? 10;
    const m = resolveMedia();
    if (m.libmpv) void import("./libmpv_bridge.js").then((mod) => mod.libmpvControl({ action: "seek", seconds: -s, relative: true })).catch(() => {});
    else if (m.audioVjs) m.audioVjs.currentTime(Math.max(0, m.audioVjs.currentTime() - s));
    else if (m.audioEl) m.audioEl.currentTime = Math.max(0, m.audioEl.currentTime - s);
    else if (m.vjs) m.vjs.currentTime(Math.max(0, m.vjs.currentTime() - s));
    else if (m.webVideo) m.webVideo.currentTime = Math.max(0, m.webVideo.currentTime - s);
  });
  navigator.mediaSession.setActionHandler("seekforward", (d) => {
    const s = d?.seekOffset ?? 10;
    const m = resolveMedia();
    if (m.libmpv) void import("./libmpv_bridge.js").then((mod) => mod.libmpvControl({ action: "seek", seconds: s, relative: true })).catch(() => {});
    else if (m.audioVjs) {
      const dur = Number(m.audioVjs.duration());
      m.audioVjs.currentTime(Math.min(Number.isFinite(dur) && dur > 0 ? dur : Infinity, m.audioVjs.currentTime() + s));
    } else if (m.audioEl) {
      const dur = Number(m.audioEl.duration);
      m.audioEl.currentTime = Math.min(Number.isFinite(dur) && dur > 0 ? dur : Infinity, m.audioEl.currentTime + s);
    } else if (m.vjs) {
      const dur = Number(m.vjs.duration());
      m.vjs.currentTime(Math.min(Number.isFinite(dur) && dur > 0 ? dur : Infinity, m.vjs.currentTime() + s));
    } else if (m.webVideo) {
      const dur = Number(m.webVideo.duration);
      m.webVideo.currentTime = Math.min(Number.isFinite(dur) && dur > 0 ? dur : Infinity, m.webVideo.currentTime + s);
    }
  });
  navigator.mediaSession.playbackState = "playing";
  _syncDiscordMediaPresence(true);
}

export async function openWatchQueue(queue, index = 0, sourceContext = "search", playlistUrl = "", playlistLabel = "") {
  const singleItem = queue.length === 1 ? queue[0] : null;
  let resolvedPlaylistUrl = String(playlistUrl || "").trim();
  let resolvedPlaylistLabel = String(playlistLabel || "").trim();
  let deferredMixItem = null;
  let deferredMixSeedVid = "";
  if (singleItem && _isExpandablePlaylistOrMix(singleItem)) {
    if (!resolvedPlaylistUrl && singleItem.url) {
      resolvedPlaylistUrl = String(singleItem.url).trim();
    }
    if (!resolvedPlaylistLabel && singleItem.title) {
      const prefix = _isMixUrlOrItem(singleItem) ? "mix:" : "playlist:";
      resolvedPlaylistLabel = `${prefix}${String(singleItem.title).trim()}`;
    }
    const seedVid = _extractVideoIdFromUrl(singleItem.url);
    // For Mixes with a known seed video (non-party), start playing the seed immediately
    // and expand the rest of the Mix queue in parallel so playback never blocks on /playlist.
    if (seedVid && !state.party?.active) {
      deferredMixItem = singleItem;
      deferredMixSeedVid = seedVid;
      queue = [_itemToQueueEntry({
        ...singleItem,
        id: seedVid,
        url: `https://www.youtube.com/watch?v=${seedVid}`,
      })];
      index = 0;
    } else {
      toast("Cargando cola...");
      try {
        const resolved = await _resolvePlaylistOrMixItems(singleItem);
        queue = resolved;
        if (seedVid) {
          const matchIdx = queue.findIndex((it) => _extractVideoIdFromUrl(it.url) === seedVid);
          index = matchIdx >= 0 ? matchIdx : 0;
        } else {
          index = 0;
        }
      } catch (err) {
        toast(err.message);
        return;
      }
    }
  }

  if (state.party?.active) {
    const chosenList = queue.length ? queue : [];
    const chosen = chosenList[index] || chosenList[0];
    if (!chosen) return;
    if (state.party.role === "guest") {
      if (state.party.canSelfQueue) {
        await addToQueue(chosen);
        setView("watch");
      } else {
        toast("Solo el host controla la reproducción y la cola en esta sesión");
      }
      return;
    }
    // Host: enqueue and immediately play it synchronized for everyone
    try {
      let snap = null;
      let startIdx = 0;
      for (let i = 0; i < chosenList.length; i++) {
        const entry = chosenList[i];
        snap = await api.post("/api/party/queue/add", {
          item: { ..._itemToQueueEntry(entry), sourceContext: sourceContext || "search" },
          playNext: false,
        });
        if (i === index) {
          startIdx = Math.max(0, (snap.queue?.length || 1) - 1);
        }
      }
      if (!snap) return;
      state.player.sourceContext = sourceContext;
      state.player.audioOnly = sourceContext === "music";
      _onPartyStateUpdate(snap, { skipAutoLoad: true });
      setView("watch");
      await loadWebPlayerItem(startIdx);
      await _pushHostPlaybackSync({ currentIndex: startIdx, positionSecs: 0, isPlaying: true });
    } catch (err) {
      toast(err.message);
    }
    return;
  }

  _resetQueueAddedTracking();
  state.persistedSession = null;
  state.player.audioOnly = sourceContext === "music";
  state.player.sourceContext = sourceContext;
  state.player.playlistUrl = resolvedPlaylistUrl;
  state.player.playlistLabel = resolvedPlaylistLabel;
  state.player.shuffle = false;
  state.player._originalQueue = [];
  state.player.queue = queue;
  state.player.index = index;
  state.player.current = null;
  state.player.loading = true;
  _syncRustQueue("/api/queue/set", {
    items: queue.map(_itemToQueueEntry),
    index,
    sourceContext: sourceContext || "",
    audioOnly: state.player.audioOnly,
  });
  setView("watch");
  if (deferredMixItem && deferredMixSeedVid) {
    const mixLoadToken = state.player._loadingId + 1;
    _resolvePlaylistOrMixItems(deferredMixItem)
      .then((resolved) => {
        if (!Array.isArray(resolved) || !resolved.length) return;
        const curVid = _extractVideoIdFromUrl(state.player.current?.url || state.player.queue?.[state.player.index]?.url || "");
        if (curVid !== deferredMixSeedVid && state.player._loadingId !== mixLoadToken) return;
        const currentEntry = state.player.queue[state.player.index] || resolved[0];
        const rest = resolved.filter((it) => _extractVideoIdFromUrl(it.url) !== deferredMixSeedVid);
        state.player.queue = [currentEntry, ...rest];
        state.player.index = 0;
        _syncRustQueue("/api/queue/set", {
          items: state.player.queue.map(_itemToQueueEntry),
          index: 0,
          sourceContext: state.player.sourceContext || "",
          audioOnly: Boolean(state.player.audioOnly),
        });
        _updateWatchQueue();
        _scheduleAddedQueuePrefetch();
      })
      .catch(() => {});
  }
  await loadWebPlayerItem(index);
}

let _ytWatchSession = null;

function _randomCpn() {
  const chars = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";
  let out = "";
  for (let i = 0; i < 16; i += 1) {
    out += chars[Math.floor(Math.random() * chars.length)];
  }
  return out;
}

export function _activePlayback() {
  return resolvePlayback(getLibmpvPlaybackPosition(), state.player, _getAudioEl,
    () => document.getElementById("webPlayerVideo"));
}

export function _currentPlaybackPosition() {
  return _activePlayback().position;
}

let _trayAudioOnlyTimer = null;
let _autoSwitchedAudioOnly = false;
let _trayHidden = false;
let _traySwitchPending = false;

export async function toggleAudioOnlyMode(nextAudioOnly) {
  const target = typeof nextAudioOnly === "boolean" ? nextAudioOnly : !state.player.audioOnly;
  if (target === state.player.audioOnly) return;
  if (_trayAudioOnlyTimer) {
    clearTimeout(_trayAudioOnlyTimer);
    _trayAudioOnlyTimer = null;
  }
  if (!target) _autoSwitchedAudioOnly = false;
  if (target && state.player.vjs && IS_TAURI && !state.player.current?.isLive &&
      !state.player.vjs.isDisposed() && document.body.moveBefore && !state.player.loading) {
    const loadId = state.player._loadingId;
    const native = await ensureLibmpvStatus();
    if (loadId !== state.player._loadingId) return;
    if (!native.enabled && !native.rustAudio) {
      await switchToPreparedAudio();
      return;
    }
  }
  const snap = _currentPlaybackPosition();
  if (!target && !snap.paused && state.player.audioOnly && !isLibmpvActive() &&
      document.body.moveBefore && !_activeAudioDeckEl) {
    const media = _getAudioEl();
    if (media && !media.paused && !media.error) {
      const native = await ensureLibmpvStatus();
      if (!native.enabled && media.isConnected && state.player.audioOnly && !media.paused) {
        await restoreVideoWithAudio(media, snap);
        return;
      }
    }
  }
  state.player.audioOnly = target;
  if (typeof _syncRustQueue === "function") {
    _syncRustQueue("/api/queue/audio-only", { audioOnly: target });
  }
  await loadWebPlayerItem(state.player.index, {
    keepAudioLang: true,
    resumeTime: Number.isFinite(snap.currentTime) && snap.currentTime > 0.5 ? snap.currentTime : 0,
    resumePaused: Boolean(snap.paused),
    resumeRate: Number.isFinite(snap.playbackRate) && snap.playbackRate > 0 ? snap.playbackRate : 1,
    preserveParty: true,
  });
}

export function handleTrayVisibilityChange(hidden) {
  _trayHidden = hidden;
  if (_traySwitchPending) return;
  if (_trayAudioOnlyTimer) {
    clearTimeout(_trayAudioOnlyTimer);
    _trayAudioOnlyTimer = null;
  }
  if (!hidden) {
    if (_autoSwitchedAudioOnly && state.view === "watch" && state.player.audioOnly) {
      _autoSwitchedAudioOnly = false;
      toggleAudioOnlyMode(false).catch(() => {});
    }
    return;
  }
  if (!state.config?.autoAudioOnlyInTray) return;
  if (state.view !== "watch") return;
  if (state.player.audioOnly) return;
  if (state.player.pipMode || state.party?.active) return;
  if (state.player.current?.isLive) return;

  _trayAudioOnlyTimer = setTimeout(() => {
    _trayAudioOnlyTimer = null;
    if (!state.config?.autoAudioOnlyInTray) return;
    if (state.view !== "watch" || state.player.audioOnly) return;
    if (state.player.pipMode || state.party?.active || state.player.current?.isLive) return;
    if (!state.player.current || state.player.loading || state.player.buffering) return;
    _autoSwitchedAudioOnly = true;
    _traySwitchPending = true;
    toggleAudioOnlyMode(true).finally(() => {
      _traySwitchPending = false;
      if (!_trayHidden) handleTrayVisibilityChange(false);
    }).catch(() => {});
  }, 10000);
}

const _sessionWatchedIds = new Set();

function _isLocallyWatchedId(vid) {
  if (!vid) return false;
  if (_sessionWatchedIds.has(vid)) return true;
  const hist = state.history || [];
  for (let i = 0; i < hist.length; i++) {
    const h = hist[i];
    if (_extractYtVideoId(h.url || h.target || h.id) === vid) return true;
  }
  return false;
}

export function _getWatchedPercent(item) {
  if (!item) return 0;
  if (_isRecommendedMix(item) || item.resultType === "artist" || item.resultType === "album") return 0;
  const ytPct = Number(item.watchedPercent || 0);
  if (ytPct > 0) return Math.min(100, Math.round(ytPct));
  const vid = _extractYtVideoId(item.url || item.id);
  if (_isLocallyWatchedId(vid)) return 100;
  return 0;
}

export function _isWatchedVideo(item) {
  return _getWatchedPercent(item) >= 80;
}

function _stopYtWatchReporting(sendFinalPause = true) {
  const sess = _ytWatchSession;
  if (sess?.timer) {
    clearInterval(sess.timer);
  }
  _ytWatchSession = null;
  if (sendFinalPause && sess) {
    const pos = _currentPlaybackPosition();
    if (pos.currentTime >= 5 && pos.currentTime > sess.lastSentAt + 2) {
      api.post("/api/youtube/watch-report", {
        url: sess.url,
        eventType: "pause",
        startTime: sess.lastSentAt,
        currentTime: pos.currentTime,
        duration: pos.duration || sess.duration,
        cpn: sess.cpn,
      }).catch(() => {});
    }
  }
}

function _finishYtWatchReporting() {
  if (!_ytWatchSession) return;
  const sess = _ytWatchSession;
  _stopYtWatchReporting(false);
  const pos = _currentPlaybackPosition();
  const dur = pos.duration || sess.duration || null;
  api.post("/api/youtube/watch-report", {
    url: sess.url,
    eventType: "ended",
    startTime: sess.lastSentAt,
    currentTime: Math.max(pos.currentTime || 0, dur || 15),
    duration: dur,
    cpn: sess.cpn,
  }).catch(() => {});
}

function _startYtWatchReporting(item) {
  _stopYtWatchReporting(true);
  const url = String(item?.url || "");
  if (!/(?:youtube\.com|youtu\.be)/i.test(url)) return;
  const vid = _extractYtVideoId(url);
  if (vid) _sessionWatchedIds.add(vid);
  const cpn = _randomCpn();
  const sess = {
    url,
    cpn,
    duration: Number(item?.duration || 0) || null,
    lastSentAt: 0,
    timer: null,
  };
  _ytWatchSession = sess;
  // Report initial playback start so YouTube registers the view in Watch History immediately
  api.post("/api/youtube/watch-report", {
    url,
    eventType: "start",
    startTime: 0,
    currentTime: 0.5,
    duration: sess.duration,
    cpn,
  }).catch(() => {});
  // Periodically send watchtime pings while playing so YouTube's recommendation algorithm learns watch duration
  sess.timer = setInterval(() => {
    if (_ytWatchSession !== sess) return;
    const pos = _currentPlaybackPosition();
    if (pos.paused || pos.currentTime < 5) return;
    if (pos.duration && !sess.duration) {
      sess.duration = pos.duration;
      if (state.player.current && (!state.player.current.durationText || state.player.current.durationText === "--:--")) {
        state.player.current.duration = Math.round(pos.duration);
        state.player.current.durationSecs = pos.duration;
        state.player.current.durationText = _formatTime(pos.duration);
        _updateWatchQueue();
      }
    }
    if (pos.currentTime - sess.lastSentAt < 12) return;
    const prevSent = sess.lastSentAt;
    sess.lastSentAt = pos.currentTime;
    api.post("/api/youtube/watch-report", {
      url: sess.url,
      eventType: "progress",
      startTime: prevSent,
      currentTime: pos.currentTime,
      duration: pos.duration || sess.duration,
      cpn: sess.cpn,
    }).catch(() => {});
  }, 15000);
}

export async function loadWebPlayerItem(index, opts = {}) {
  releaseOutgoing?.();
  const item = state.player.queue[index];
  if (!item) return;
  const prevCur = state.player.current;
  const prevKey = prevCur ? String(prevCur.url || prevCur.id || "") : "";
  const targetKey = String(item.url || item.id || "");
  if (
    prevKey &&
    prevKey !== targetKey &&
    !(opts.isAutoRecovery || opts.keepAudioLang || opts.fromPartySync || opts.isResume || opts.fromNaturalEnd)
  ) {
    reportTrackTransition("skip");
    recordMascotBehavior("skip", { trackKey: prevKey });
  }
  cancelDualDeckTransition();
  if (_activeAudioDeckEl && _activeAudioDeckEl.id === "playziDeckB") {
    try {
      _activeAudioDeckEl.pause();
      _activeAudioDeckEl.removeAttribute("src");
      _activeAudioDeckEl.load();
    } catch (_) {}
    _activeAudioDeckEl = null;
  }
  const loadId = ++state.player._loadingId;
  if (!opts.keepAudioLang && !opts.isAutoRecovery) state.player.manualPreferences = {};
  state.player.preferenceNotes = {};
  state.player.index = index;
  state.player.current = item;
  if (!opts.isAutoRecovery && !opts.keepAudioLang) {
    _recordIntegratedHistory(item, opts);
  }
  if (prevKey !== targetKey && !opts.isAutoRecovery) {
    notifyMascotSessionEvent("track_change", { caption: item.title ? `Ahora: ${String(item.title).slice(0, 42)}` : undefined });
    recordMascotBehavior("track", {
      trackKey: targetKey,
      title: item.title || "",
      channel: item.channel || "",
      isVideo: !state.player.audioOnly,
    });
  }
  const selection = _syncRustQueue("/api/queue/select", { index });
  _scheduleAddedQueuePrefetch();
  _startLoadingStatus("Conectando con YouTube...");
  if (item.sourceContext && state.party?.active) {
    state.player.sourceContext = item.sourceContext;
    state.player.audioOnly = item.sourceContext === "music";
  }
  renderWatch();
  _updateWatchMeta();
  _updateWatchQueue();
  _updateWatchRelated();
  if (state.view !== "watch") {
    _showMiniPlayer();
  }

  if (opts?.fromPartySync) {
    runtime._partyMediaLoadingLock = true;
    _lockPartySync(1500);
  }
  state.player._lenMismatchVid = "";
  if (!opts?.isAutoRecovery) {
    state.player._autoRecoverKey = "";
  }
  try {
    const [preference] = await Promise.all([playbackPreferences(channelId(item), state.player.manualPreferences), selection]);
    if (loadId !== state.player._loadingId) return;
    state.player.audioLang = preference.audioLang;
    state.player.subtitleLang = preference.subtitleLang;
    _startYtWatchReporting(item);
    loadSponsorBlockForItem(item);
    loadLyricsForItem(item, item.durationSecs || null);
    if (state.player.audioOnly) {
      await _loadMusicItem(item, loadId, opts);
    } else {
      await _loadVideoItem(item, loadId, opts, preference);
    }
    if (state.player._loadingId !== loadId) {
      if (opts?.fromPartySync) runtime._partyMediaLoadingLock = false;
      return;
    }
    runtime._partyLastSyncedUrl = item.url;
    if (opts?.fromPartySync) {
      setTimeout(() => {
        runtime._partyMediaLoadingLock = false;
        if (state.player._loadingId !== loadId) return;
        _applyMediaSync(Boolean(opts.targetPlaying), Number(opts.targetPos || 0), Number(opts.targetRate || 1));
      }, 350);
    } else if (state.party?.active && state.party.role === "host" && !opts?.preserveParty) {
      _pushHostPlaybackSync({ currentIndex: index, positionSecs: 0, isPlaying: true });
    }
  } catch (err) {
    if (opts?.fromPartySync) runtime._partyMediaLoadingLock = false;
    if (state.player._loadingId !== loadId) return;
    reportTrackTransition("network_error");
    _stopLoadingStatus();
    const msg = err?.message || String(err || "Error inesperado");
    if (_isMembersOnlyError(msg)) {
      _markMembersOnlyByUrl(item.url);
    }
    if (opts?.isResume && state.player.queue.length > index + 1) {
      toast("No se pudo cargar la pista guardada. Puedes saltar a la siguiente conservando la cola.");
    }
    _updateWatchMeta(msg);
  }
}

function _resolveDesktopPlayer() {
  const preferred = (state.config?.defaultPlayer || "mpv").toLowerCase();
  const caps = state.player.capabilities || {};
  if (preferred === "vlc") {
    return {
      preferred: "vlc",
      available: !!caps.vlcAvailable,
      path: caps.vlcPath || state.config?.players?.vlc || "vlc",
    };
  }
  return {
    preferred: "mpv",
    available: !!caps.mpvAvailable,
    path: caps.mpvPath || state.config?.players?.mpv || "mpv",
  };
}

let _activeAudioDeckEl = null;

export function _setActiveAudioDeck(el) {
  _activeAudioDeckEl = el || null;
}

export function _getAudioEl() {
  if (_activeAudioDeckEl && _activeAudioDeckEl.isConnected) {
    return _activeAudioDeckEl;
  }
  return document.getElementById("webPlayerAudio_html5_api") || $("#webPlayerAudio");
}

export function _commitDualDeckTransition(nextIndex, nextItem, info) {
  reportTrackTransition("natural");
  _finishYtWatchReporting();
  state.player.index = nextIndex;
  _syncRustQueue("/api/queue/select", { index:nextIndex });
  state.player.current = { ...nextItem, ...(info?.item || {}) };
  _recordIntegratedHistory(state.player.current);
  _setCurrentLoudnessDb(info?.loudnessDb);
  _applySavedVolumeToMusic();
  _scheduleAddedQueuePrefetch();
  _startYtWatchReporting(state.player.current);
  loadSponsorBlockForItem(state.player.current);
  loadLyricsForItem(state.player.current, state.player.current.durationSecs || null);
  _updateWatchMeta();
  _updateWatchQueue();
  _updateWatchRelated();
  _updateMediaSession();
  if (state.view !== "watch") {
    _showMiniPlayer();
  }
}

let releaseOutgoing = null;

// Keep the current audio deck playing until the replacement video is seekable.
async function restoreVideoWithAudio(media, snap) {
  const old = state.player.audioVjs;
  const root = old?.el() || media;
  const id = ++state.player._loadingId;
  const item = state.player.current;
  state.player.audioVjs = null;
  document.body.moveBefore(root, null);
  root.hidden = true;
  state.player.audioOnly = false;
  if (typeof _syncRustQueue === "function") {
    _syncRustQueue("/api/queue/audio-only", { audioOnly: false });
  }
  const outgoing = { media, root, outgoing: true };
  let released = false;
  const release = () => {
    if (released) return;
    released = true;
    releaseOutgoing = null;
    clearTimeout(timer);
    media.pause();
    _closeMediaAudioGraph(media, id === state.player._loadingId);
    old?.dispose();
    root.remove();
  };
  const timer = setTimeout(release, 30000);
  releaseOutgoing = outgoing.release = release;
  try {
    renderWatch(outgoing);
    _startLoadingStatus("Preparando video...");
    const pref = await playbackPreferences(channelId(item), state.player.manualPreferences);
    if (id !== state.player._loadingId) return release();
    await _loadVideoItem(item, id, { outgoing, resumeRate: snap.playbackRate }, pref);
    if (!state.player.vjs || id !== state.player._loadingId) release();
  } catch (err) {
    release();
    if (id === state.player._loadingId) {
      _stopLoadingStatus();
      _updateWatchMeta(err.message);
    }
  }
}

let preparingAudio = false;

async function switchToPreparedAudio() {
  if (preparingAudio) return;
  preparingAudio = true;
  const item = state.player.current;
  const id = state.player._loadingId;
  const fromTray = _autoSwitchedAudioOnly;
  let prepared;
  let committed = false;
  try {
    const lang = state.player.audioLang;
    const info = await api.get(`/api/player/audio?url=${encodeURIComponent(item.url)}&audio_lang=${encodeURIComponent(lang || "")}`);
    if (id !== state.player._loadingId || (fromTray && !_trayHidden)) return;
    const raw = info.streamUrl || info.proxyUrl;
    if (!raw) throw Error("No se encontró una fuente de audio");
    const hls = /\.m3u8|hls_playlist|\/manifest\/hls/.test(raw);
    const dash = !hls && info.audio?.ext !== "webm" && info.audio?.initRange && info.audio?.indexRange;
    const src = dash ? streamDashProxyUrl(item.url, "audio", lang) : streamProxyUrl(raw);
    const media = document.createElement("audio");
    media.crossOrigin = "anonymous";
    media.id = "webPlayerAudio";
    media.preload = "auto";
    document.body.appendChild(media);
    prepared = { media, root: media, info };
    if (hls || dash) {
      prepared.player = videojs(media, { controls: false, autoplay: false, preload: "auto",
        html5: { vhs: { overrideNative: true } } });
      prepared.root = prepared.player.el();
      prepared.player.src({ src, type: dash ? "application/dash+xml" : "application/x-mpegURL" });
    } else media.src = src;
    prepared.root.hidden = true;
    const ready = () => new Promise((resolve, reject) => {
      if (media.readyState >= 3 && !media.seeking) return resolve();
      const ac = new AbortController();
      const timer = setTimeout(() => finish(false), 12000);
      function finish(ok) {
        clearTimeout(timer);
        ac.abort();
        if (ok) resolve();
        else reject(Error("No se pudo preparar el audio. Se mantiene el video."));
      }
      media.addEventListener("canplay", () => finish(true), { signal: ac.signal });
      media.addEventListener("error", () => finish(false), { signal: ac.signal });
    });
    await ready();
    if (id !== state.player._loadingId) return;
    media.currentTime = _currentPlaybackPosition().currentTime;
    await ready();
    if (id !== state.player._loadingId || (fromTray && !_trayHidden)) return;
    const pos = _currentPlaybackPosition();
    if (Math.abs(media.currentTime - pos.currentTime) > 0.06) media.currentTime = pos.currentTime;
    state.player.audioOnly = true;
    if (typeof _syncRustQueue === "function") {
      _syncRustQueue("/api/queue/audio-only", { audioOnly: true });
    }
    committed = true;
    renderWatch(prepared);
    await _loadMusicItem(item, id, { prepared, resumePaused: pos.paused, resumeRate: pos.playbackRate });
    _updateMediaSession();
  } catch (error) {
    if (id === state.player._loadingId) toast(error.message);
  } finally {
    if (!committed) {
      prepared?.player?.dispose();
      prepared?.root.remove();
      _autoSwitchedAudioOnly = false;
    }
    preparingAudio = false;
  }
}

async function _loadMusicItem(item, loadId, opts = {}) {
  if (IS_TAURI && !opts.prepared) {
    const libmpvSt = await ensureLibmpvStatus();
    if (libmpvSt.enabled || libmpvSt.rustAudio) {
      const t0 = performance.now();
      const loaded = await loadLibmpvStream(
        item,
        loadId,
        { ...opts, audioOnly: true },
        {
          onReady: () => {
            if (state.player._loadingId !== loadId) return;
            _stopLoadingStatus();
            _setMusicBuffering(false);
            _updateWatchMeta();
          },
          onTrackEnded: () => _onTrackEnded(),
          onError: (msg) => {
            reportTrackTransition("network_error");
            _stopLoadingStatus();
            _setMusicBuffering(false);
            _updateWatchMeta(msg);
          },
        },
      );
      if (state.player._loadingId !== loadId) return;
      if (loaded) {
        const info = loaded.info || {};
        state.player.audioTracks = info.audioTracks || [];
        state.player.current = { ...item, ...(info.item || {}) };
        _recordIntegratedHistory(state.player.current, { isMetadataUpdate: true, player: loaded.libmpv?.mode || "native-audio" });
        _setCurrentLoudnessDb(info.loudnessDb);
        _stopLoadingStatus();
        console.info(`[playzi-perf] native audio loaded in ${Math.round(performance.now() - t0)}ms mode=${loaded.libmpv?.mode || "audio"}`);
        _updateWatchMeta();
        _updateWatchQueue();
        _updateWatchRelated();
        _updateMediaSession();
        return;
      }
    }
  }
  const t0 = performance.now();
  const refreshParam = opts?.forceRefresh ? "&refresh=1" : "";
  const lang = state.player.audioLang;
  const langParam = lang ? `&audio_lang=${encodeURIComponent(lang)}` : "";
  const info = opts.prepared?.info || await api.get(`/api/player/audio?url=${encodeURIComponent(item.url)}${refreshParam}${langParam}`);
  const infoMs = Math.round(performance.now() - t0);
  if (state.player._loadingId !== loadId) return;
  const audio = _getAudioEl();
  if (!audio) return;
  notePreferenceFallbacks(info, { audioLang: lang, quality: "best" });
  state.player.current = { ...item, ...(info.item || {}) };
  _recordIntegratedHistory(state.player.current, { isMetadataUpdate: true, player: "web-audio" });
  _setCurrentLoudnessDb(info.loudnessDb);
  _stopLoadingStatus();
  const rawSrc = info.streamUrl || info.proxyUrl || "";
  const isHls = rawSrc.includes(".m3u8") || rawSrc.includes("hls_playlist") || rawSrc.includes("/manifest/hls");
  const isDashAudio = !isHls
    && info.audio?.ext !== "webm"
    && Boolean(info.audio?.initRange && info.audio?.indexRange);
  const proxiedSrc = isDashAudio
    ? streamDashProxyUrl(item.url, "audio", lang)
    : streamProxyUrl(rawSrc);
  const vhsMimeType = isDashAudio ? "application/dash+xml" : "application/x-mpegURL";
  if (IS_TAURI && (isHls || isDashAudio) && window.videojs) {
    if (!state.player.audioVjs || state.player.audioVjs.isDisposed()) {
      _applySavedVolumeToMusic();
      state.player.audioVjs = opts.prepared?.player || videojs("webPlayerAudio", {
        controls: false,
        autoplay: true,
        preload: "auto",
        html5: { vhs: { overrideNative: true } },
      });
      const audioPlayer = state.player.audioVjs;
      audioPlayer.on("seeking", resetAudioRecoveryProgress);
      audioPlayer.on("pause", resetAudioRecoveryProgress);
      state.player.audioVjs.ready(() => {
        _applySavedVolumeToMusic();
      });
      state.player.audioVjs.on("loadstart", () => {
        _applySavedVolumeToMusic();
      });
      state.player.audioVjs.on("loadedmetadata", () => {
        _applySavedVolumeToMusic();
      });
      state.player.audioVjs.on("waiting", () => {
        if (!state.player.audioVjs?.paused()) {
          _setMusicBuffering(true);
          _armMusicStallWatchdog(
            () => state.player.audioVjs?.currentTime() || 0,
            () => !state.player.audioVjs || state.player.audioVjs.isDisposed() || state.player.audioVjs.paused(),
          );
        }
      });
      state.player.audioVjs.on("stalled", () => {
        if (!state.player.audioVjs?.paused()) {
          _setMusicBuffering(true);
          _armMusicStallWatchdog(
            () => state.player.audioVjs?.currentTime() || 0,
            () => !state.player.audioVjs || state.player.audioVjs.isDisposed() || state.player.audioVjs.paused(),
          );
        }
      });
      state.player.audioVjs.on("play", () => {
        _resumeMusicAudioGraph();
        if (document.getElementById("miniPlayer")) _updateMiniPlayer();
      });
      state.player.audioVjs.on("playing", () => {
        _resumeMusicAudioGraph();
        _setMusicBuffering(false);
        if (document.getElementById("miniPlayer")) _updateMiniPlayer();
      });
      state.player.audioVjs.on("canplay", () => {
        _setMusicBuffering(false);
      });
      state.player.audioVjs.on("pause", () => {
        _setMusicBuffering(false);
        if (document.getElementById("miniPlayer")) _updateMiniPlayer();
      });
      audioPlayer.on("error", () => {
        if (audioPlayer !== state.player.audioVjs || audioPlayer.isDisposed()) return;
        _setMusicBuffering(false);
        const err = state.player.audioVjs?.error();
        const curUrl = state.player.current?.url || "";
        const recoverKey = `audio|${curUrl}`;
        const resumeTime = Number(state.player.audioVjs?.currentTime() || 0);
        const willRecover = Boolean(curUrl && !state.player.loading && state.player._autoRecoverKey !== recoverKey);
        _logWebPlayer("audio_vjs_error", {
          url: curUrl,
          code: err?.code ?? "",
          msg: err?.message || "",
          t: Number.isFinite(resumeTime) ? resumeTime.toFixed(2) : "",
          willRecover,
        });
        if (willRecover) {
          state.player._autoRecoverKey = recoverKey;
          toast("Reconectando stream de audio...");
          loadWebPlayerItem(state.player.index, {
            forceRefresh: true,
            isAutoRecovery: true,
            resumeTime: Number.isFinite(resumeTime) && resumeTime > 1 ? resumeTime : 0,
          });
          return;
        }
        const rawMsg = String(err?.message || "");
        const isVhsErr = /no available working or supported playlists|playback cannot continue/i.test(rawMsg);
        reportTrackTransition("network_error");
        _updateWatchMeta(isVhsErr
          ? "El stream de audio dejó de responder o expiró. Pulsa 'Reintentar'."
          : (rawMsg || "Error al reproducir el audio."));
      });
      audioPlayer.on("timeupdate", () => {
        if (audioPlayer !== state.player.audioVjs || audioPlayer.isDisposed()) return;
        const ct = state.player.audioVjs?.currentTime() || 0;
        _onMusicTimeProgress(ct);
        _maybePrefetchNextItem(ct);
        syncLyricsTime(ct);
        checkSponsorBlockTime(ct, (t) => state.player.audioVjs?.currentTime(t));
        _checkMusicCrossfadeOrGapless(_getAudioEl());
      });
    }
    _setMusicBuffering(true);
    _applySavedVolumeToMusic();
    if (!opts.prepared) state.player.audioVjs.src({ src: proxiedSrc, type: vhsMimeType });
    const audioDiag = {
      mode: isDashAudio ? "dash" : "hls",
      videoCodec: null,
      audioCodec: info.audio?.acodec || info.audio?.formatId || null,
      resolution: null,
      infoMs,
      decoderStartMs: null,
      firstClockAdvanceMs: null,
      firstFrameMs: null,
      stallCount: 0,
      normGain: null,
      audioGraph: null,
      fallbackReason: opts?.isAutoRecovery ? "audio_auto_recovery" : null,
    };
    state.player.diagnostics = audioDiag;
    let musicPerfLogged = false;
    const logMusicPerf = () => {
      if (musicPerfLogged || state.player._loadingId !== loadId) return;
      musicPerfLogged = true;
      const totalMs = Math.round(performance.now() - t0);
      const mode = isDashAudio ? "dash" : "hls";
      const graph = _mediaAudioGraphs.get(_getAudioEl());
      const normGain = _getLoudnessGainFactor(undefined, Boolean(graph));
      audioDiag.decoderStartMs = totalMs;
      audioDiag.normGain = Number.isFinite(normGain) ? normGain.toFixed(3) : "1.000";
      audioDiag.audioGraph = graph ? graph.ctx.state : "fallback";
      console.info(
        `[playzi-perf] music info=${infoMs}ms total=${totalMs}ms mode=${mode} refresh=${Boolean(opts?.forceRefresh)}`
      );
      _logWebPlayer("audio_load_ready", {
        url: item.url,
        mode,
        aItag: info.audio?.formatId || "",
        infoMs,
        totalMs,
        loudnessDb: state.player.currentLoudnessDb ?? "null",
        normGain: Number.isFinite(normGain) ? normGain.toFixed(3) : "1.000",
        audioGraph: graph ? graph.ctx.state : "fallback",
        refresh: Boolean(opts?.forceRefresh),
      });
    };
    state.player.audioVjs.one("canplay", logMusicPerf);
    state.player.audioVjs.one("playing", () => {
      logMusicPerf();
      if (state.player._loadingId === loadId && audioDiag.firstClockAdvanceMs == null) {
        audioDiag.firstClockAdvanceMs = Math.round(performance.now() - t0);
      }
    });
    state.player.audioVjs.on("waiting", () => {
      if (state.player._loadingId === loadId) audioDiag.stallCount += 1;
    });
    if (Number.isFinite(opts?.resumeRate) && opts.resumeRate > 0) {
      try { state.player.audioVjs.playbackRate(opts.resumeRate); } catch (_) {}
    }
    if (opts?.resumeTime > 0.5) {
      const targetTime = opts.resumeTime;
      state.player.audioVjs.one("canplay", () => {
        if (state.player._loadingId === loadId && state.player.audioVjs && !state.player.audioVjs.isDisposed()) {
          state.player.audioVjs.currentTime(targetTime);
          if (opts?.resumePaused) state.player.audioVjs.pause();
        }
      });
    }
    _applySavedVolumeToMusic();
    if (opts?.resumePaused) {
      state.player.audioVjs.pause();
    } else {
      state.player.audioVjs.play().catch(() => {});
    }
    _armMusicStallWatchdog(
      () => state.player.audioVjs?.currentTime() || 0,
      () => !state.player.audioVjs || state.player.audioVjs.isDisposed() || state.player.audioVjs.paused(),
    );
  } else {
    let targetAudio = audio;
    if (state.player.audioVjs && !state.player.audioVjs.isDisposed()) {
      try { state.player.audioVjs.dispose(); } catch (_) {}
      state.player.audioVjs = null;
      // videojs.dispose() removes the <audio> element from the DOM; recreate it for native playback.
      const card = document.querySelector(".music-player-card");
      if (card && !document.getElementById("webPlayerAudio")) {
        const fresh = document.createElement("audio");
        fresh.id = "webPlayerAudio";
        fresh.autoplay = true;
        fresh.crossOrigin = "anonymous";
        card.appendChild(fresh);
        if (state.player._listenerAbort) {
          state.player._listenerAbort.abort();
        }
        const ac = new AbortController();
        state.player._listenerAbort = ac;
        const sig = { signal: ac.signal };
        fresh.addEventListener("ended", () => { _onTrackEnded(); }, sig);
        _setupMusicListeners(sig);
        targetAudio = fresh;
      }
    }
    if (!targetAudio) return;
    targetAudio.onerror = () => {
      if (state.player._loadingId !== loadId) return;
      const code = targetAudio.error?.code;
      const curUrl = state.player.current?.url || "";
      const recoverKey = `audio|${curUrl}`;
      if (IS_TAURI && curUrl && isUrl(curUrl) && state.player._autoRecoverKey !== recoverKey) {
        state.player._autoRecoverKey = recoverKey;
        const resumeTime = Number(targetAudio.currentTime || 0);
        toast("Reconectando stream de audio...");
        loadWebPlayerItem(state.player.index, {
          forceRefresh: true,
          isAutoRecovery: true,
          resumeTime: Number.isFinite(resumeTime) && resumeTime > 1 ? resumeTime : 0,
        });
        return;
      }
      reportTrackTransition("network_error");
      _updateWatchMeta(`Error de audio (código ${code || "?"}). Prueba con 'Abrir externo'.`);
    };
    _applySavedVolumeToMusic();
    if (Number.isFinite(opts?.resumeRate) && opts.resumeRate > 0) {
      try { targetAudio.playbackRate = opts.resumeRate; } catch (_) {}
    }
    if (opts?.resumeTime > 0.5) {
      const targetTime = opts.resumeTime;
      const applyResume = () => {
        if (state.player._loadingId !== loadId) return;
        try { targetAudio.currentTime = targetTime; } catch (_) {}
        if (opts?.resumePaused) targetAudio.pause();
      };
      targetAudio.addEventListener("loadedmetadata", applyResume, { once: true });
      targetAudio.addEventListener("canplay", applyResume, { once: true });
    }
    if (!opts.prepared) {
      targetAudio.src = proxiedSrc;
      targetAudio.load();
    }
    _applySavedVolumeToMusic();
    if (opts?.resumePaused) {
      targetAudio.pause();
    } else {
      targetAudio.play().catch(() => {});
    }
    _armMusicStallWatchdog(() => targetAudio.currentTime, () => targetAudio.paused);
  }
  _updateWatchMeta();
  _updateWatchQueue();
  _updateWatchRelated();
  _updateMediaSession();
}

function notePreferenceFallbacks(info, pref) {
  if (pref.audioLang && !info.audioTracks?.some(t => t.lang === pref.audioLang)) {
    state.player.preferenceNotes.audio = "Audio " + pref.audioLang + " no disponible. Se usa la pista compatible.";
  }
  if (pref.quality !== "best" && pref.quality !== "auto" && info.video?.height && parseInt(pref.quality, 10) !== info.video.height) {
    state.player.preferenceNotes.quality = pref.quality + " no disponible. Se usa " + info.video.height + "p.";
  }
}

async function _loadVideoItem(item, loadId, opts, pref) {
  state.player.audioTracks = null;
  state.player.availableQualities = null;
  state.player.currentHeight = null;
  const rawQuality = windowQuality(pref.quality);
  state.player.activeQuality = pref.quality;
  state.player.requestedQuality = rawQuality;
  const quality = encodeURIComponent(rawQuality);
  const refreshParam = opts?.forceRefresh ? "&refresh=1" : "";
  const audioLangParam = state.player.audioLang
    ? `&audio_lang=${encodeURIComponent(state.player.audioLang)}`
    : "";

  // Desktop integrated mode: play inside Playzi via Video.js + local playzi-stream:// HLS proxy.
  // External players (VLC / mpv) remain available via the "Abrir externo" button and local files.
  if (IS_TAURI) {
    // Load rich details (description, dates, chapters, captions, storyboards, comments) in parallel
    _loadVideoDetails(item, loadId);
    const libmpvSt = await ensureLibmpvStatus();
    if (libmpvSt.enabled) {
      const t0 = performance.now();
      _setLoadingStage("Iniciando motor nativo (libmpv)...");
      const loaded = await loadLibmpvStream(
        item,
        loadId,
        { ...opts, quality: rawQuality, audioOnly: false },
        {
          onProgress: (seconds) => {
            if (state.player._loadingId === loadId) _maybePrefetchNextItem(seconds);
          },
          onReady: (snap) => {
            if (state.player._loadingId !== loadId) return;
            const totalMs = Math.round(performance.now() - t0);
            console.info(
              `[playzi-perf] libmpv ready total=${totalMs}ms res=${snap?.width || 0}x${snap?.height || 0} hwdec=${snap?.hwdec || "-"} vcodec=${snap?.videoCodec || "-"} acodec=${snap?.audioCodec || "-"}`,
            );
            _stopLoadingStatus();
            _updateWatchMeta();
          },
          onTrackEnded: () => _onTrackEnded(),
          onError: (msg) => {
            reportTrackTransition("network_error");
            _stopLoadingStatus();
            _updateWatchMeta(msg);
          },
          onToggleAudioOnly: () => {
            toggleAudioOnlyMode(true).catch(() => {});
          },
        },
      );
      if (state.player._loadingId !== loadId) return;
      if (loaded) {
        const info = loaded.info || {};
        state.player.current = { ...item, ...(info.item || {}) };
        _recordIntegratedHistory(state.player.current, { isMetadataUpdate: true, player: "libmpv" });
        _setCurrentLoudnessDb(info.loudnessDb);
        state.player.availableQualities = Array.isArray(info.availableQualities) && info.availableQualities.length
          ? info.availableQualities
          : null;
        if (Array.isArray(info.audioTracks) && info.audioTracks.length) {
          state.player.audioTracks = info.audioTracks;
        }
        state.player.currentHeight = info.video?.height || null;
        notePreferenceFallbacks(info, pref);
        _updateWatchMeta();
        _updateWatchQueue();
        _updateWatchRelated();
        _updateMediaSession();
        return;
      }
    }
    _logWebPlayer("video_load_start", {
      url: item.url,
      q: rawQuality,
      audioLang: state.player.audioLang || "default",
      refresh: Boolean(opts?.forceRefresh),
      autoRecovery: Boolean(opts?.isAutoRecovery),
      resumeTime: opts?.resumeTime ? Number(opts.resumeTime).toFixed(2) : 0,
    });
    const t0 = performance.now();
    const info = await api.get(`/api/player/info?url=${encodeURIComponent(item.url)}&quality=${quality}${refreshParam}${audioLangParam}`);
    const infoMs = Math.round(performance.now() - t0);
    if (state.player._loadingId !== loadId) return;
    state.player.current = { ...item, ...(info.item || {}) };
    _recordIntegratedHistory(state.player.current, { isMetadataUpdate: true, player: "web-video" });
    _setCurrentLoudnessDb(info.loudnessDb);
    state.player.availableQualities = Array.isArray(info.availableQualities) && info.availableQualities.length
      ? info.availableQualities
      : null;
    if (Array.isArray(info.audioTracks) && info.audioTracks.length) {
      state.player.audioTracks = info.audioTracks;
    }
    state.player.currentHeight = info.video?.height || null;
    notePreferenceFallbacks(info, pref);
    _setLoadingStage("Iniciando reproductor...");
    const rawSrc = info.streamUrl || info.video?.url || "";
    if (rawSrc) {
      await ensureVideoPlayer();
      if (state.player._loadingId !== loadId) return;
      const player = state.player.vjs;
      _clearPlayerSubtitles(player);
      const qualityBtn = player.controlBar?.getChild("QualityButton");
      if (qualityBtn) qualityBtn.update();
      const audioBtn = player.controlBar?.getChild("AudioLangButton");
      if (audioBtn) {
        if (Array.isArray(state.player.audioTracks) && state.player.audioTracks.length > 1) {
          audioBtn.show();
          audioBtn.update();
        } else {
          audioBtn.update();
        }
      }
      const isHls = rawSrc.includes(".m3u8") || rawSrc.includes("hls_playlist") || rawSrc.includes("/manifest/hls");
      const videoHasAudio = Boolean(info.video?.acodec && info.video.acodec !== "none");
      const hlsAudioUrl = info.hlsAudio?.url || "";
      const isDashPair = !isHls && !videoHasAudio
        && info.video?.ext !== "webm" && info.audio?.ext !== "webm"
        && Boolean(info.video?.initRange && info.video?.indexRange && info.audio?.initRange && info.audio?.indexRange);
      const proxiedSrc = isDashPair
        ? streamDashProxyUrl(item.url, rawQuality, state.player.audioLang)
        : (isHls && !videoHasAudio && hlsAudioUrl)
          ? streamMasterProxyUrl(rawSrc, hlsAudioUrl, {
              vcodec: info.video?.vcodec || "",
              acodec: info.hlsAudio?.acodec || "",
              width: info.video?.width || 0,
              height: info.video?.height || 0,
              bandwidth: info.video?.tbr ? Math.round(info.video.tbr * 1000) : 0,
            })
          : streamProxyUrl(rawSrc);
      const mimeType = isDashPair
        ? "application/dash+xml"
        : isHls
          ? "application/x-mpegURL"
          : (info.video?.ext === "webm" ? "video/webm" : "video/mp4");
      _setLoadingStage("Cargando video en búfer...");
      _applySavedVolumeToVideo(player);
      if (opts.outgoing) player.autoplay(false);
      player.src({ src: proxiedSrc, type: mimeType });
      tuneBuffer(player, info);
      if (state.player.details) _applyVideoDetailsToPlayer(state.player.details);
      let initBufferTimer = null;
      const clearInitBufferTimer = () => {
        if (initBufferTimer) {
          clearTimeout(initBufferTimer);
          initBufferTimer = null;
        }
      };
      const videoDiag = {
        mode: isDashPair ? "dash" : (isHls ? "hls" : "direct"),
        videoCodec: info.video?.vcodec || info.video?.formatId || null,
        audioCodec: info.audio?.acodec || info.audio?.formatId || null,
        resolution: info.video?.width && info.video?.height
          ? `${info.video.width}x${info.video.height}`
          : (info.video?.height ? `${info.video.height}p` : null),
        infoMs,
        decoderStartMs: null,
        firstClockAdvanceMs: null,
        firstFrameMs: null,
        stallCount: 0,
        normGain: null,
        audioGraph: null,
        fallbackReason: opts?.isAutoRecovery ? "video_auto_recovery" : null,
      };
      state.player.diagnostics = videoDiag;
      const mediaElForFrame = _getVideoMediaEl(player);
      if (mediaElForFrame && typeof mediaElForFrame.requestVideoFrameCallback === "function") {
        mediaElForFrame.requestVideoFrameCallback(() => {
          if (state.player._loadingId === loadId && videoDiag.firstFrameMs == null) {
            videoDiag.firstFrameMs = Math.round(performance.now() - t0);
          }
        });
      }
      player.one("playing", () => {
        if (state.player._loadingId === loadId && videoDiag.firstClockAdvanceMs == null) {
          videoDiag.firstClockAdvanceMs = Math.round(performance.now() - t0);
        }
      });
      player.on("waiting", () => {
        if (state.player._loadingId === loadId) videoDiag.stallCount += 1;
      });
      const finishLoad = () => {
        clearInitBufferTimer();
        if (state.player._loadingId !== loadId) return;
        if (state.player.loading) {
          const totalMs = Math.round(performance.now() - t0);
          const mode = isDashPair ? "dash" : (isHls ? "hls" : "direct");
          console.info(
            `[playzi-perf] info=${infoMs}ms total=${totalMs}ms mode=${mode} q=${info.video?.height || "?"}p refresh=${Boolean(opts?.forceRefresh)}`
          );
          const mediaEl = _getVideoMediaEl(player);
          const graph = mediaEl ? _mediaAudioGraphs.get(mediaEl) : null;
          const normGain = _getLoudnessGainFactor(undefined, Boolean(graph));
          videoDiag.decoderStartMs = totalMs;
          videoDiag.normGain = Number.isFinite(normGain) ? normGain.toFixed(3) : "1.000";
          videoDiag.audioGraph = graph ? graph.ctx.state : "fallback";
          _logWebPlayer("video_load_ready", {
            url: item.url,
            mode,
            q: `${info.video?.height || "?"}p`,
            vItag: info.video?.formatId || "",
            aItag: info.audio?.formatId || "",
            infoMs,
            totalMs,
            loudnessDb: state.player.currentLoudnessDb ?? "null",
            normGain: Number.isFinite(normGain) ? normGain.toFixed(3) : "1.000",
            audioGraph: graph ? graph.ctx.state : "fallback",
            refresh: Boolean(opts?.forceRefresh),
          });
          _stopLoadingStatus();
          _updateWatchMeta();
        }
      };
      initBufferTimer = setTimeout(() => {
        initBufferTimer = null;
        if (state.player._loadingId !== loadId || !state.player.loading || player.isDisposed()) return;
        const recoverKey = `video|${item.url}|${state.player.activeQuality || "best"}`;
        const willRecover = state.player._autoRecoverKey !== recoverKey;
        _logWebPlayer("video_init_buffer_timeout", {
          url: item.url,
          q: state.player.activeQuality || "best",
          mode: isDashPair ? "dash" : (isHls ? "hls" : "direct"),
          willRecover,
        });
        if (willRecover) {
          state.player._autoRecoverKey = recoverKey;
          toast("Reconectando stream...");
          loadWebPlayerItem(state.player.index, {
            forceRefresh: true,
            isAutoRecovery: true,
            resumeTime: opts?.resumeTime > 1 ? opts.resumeTime : 0,
          });
        } else {
          reportTrackTransition("network_error");
          _stopLoadingStatus();
          _updateWatchMeta("El búfer de video tardó demasiado en responder. Pulsa 'Reintentar' o prueba con otra calidad.");
        }
      }, 15000);
      player.one("canplay", finishLoad);
      player.one("playing", finishLoad);
      player.one("loadeddata", finishLoad);
      player.one("error", finishLoad);
      if (Number.isFinite(opts?.resumeRate) && opts.resumeRate > 0) {
        try { player.playbackRate(opts.resumeRate); } catch (_) {}
      }
      if (opts?.resumeTime > 0.5) {
        const targetTime = opts.resumeTime;
        player.one("canplay", () => {
          if (state.player._loadingId === loadId && !player.isDisposed()) {
            const dur = Number(player.duration() || 0);
            if (Number.isFinite(dur) && dur > 5 && targetTime >= dur - 1.5) {
              if (opts?.isAutoRecovery) {
                const pill = $("#webPlayerBufferPill");
                if (pill) pill.classList.add("hidden");
                _ambientStop();
                _onTrackEnded();
                return;
              }
              player.currentTime(Math.max(0, dur - 2.0));
            } else {
              player.currentTime(targetTime);
            }
            if (opts?.resumePaused) player.pause();
          }
        });
      }
      _applySavedVolumeToVideo(player);
      if (opts.outgoing) {
        const { media, release } = opts.outgoing;
        player.one("dispose", release);
        player.one("error", release);
        player.one("canplay", () => {
          if (loadId !== state.player._loadingId || player.isDisposed()) return release();
          let corrections = 0;
          const start = () => {
            if (loadId !== state.player._loadingId || player.isDisposed()) return release();
            // A network seek can take seconds. Catch up inside the newly buffered range.
            if (corrections < 2 && media.currentTime - player.currentTime() > 0.1 && !media.ended) {
              corrections++;
              player.one("seeked", start);
              player.currentTime(media.currentTime);
              return;
            }
            release();
            player.play().catch(() => {});
          };
          if (media.currentTime < 0.05 || media.ended) return start();
          player.one("seeked", start);
          player.currentTime(media.currentTime);
        });
      } else if (opts?.resumePaused) {
        player.pause();
      } else {
        player.play().catch(() => {});
      }
    } else {
      _stopLoadingStatus();
      _updateWatchMeta("No se pudo resolver un stream reproducible. Puedes intentar con 'Abrir externo'.");
      return;
    }
    _updateWatchMeta();
    _updateWatchQueue();
    _updateWatchRelated();
    _updateMediaSession();
    return;
  }

  // Warm the manifest in parallel with /info: both share the same yt-dlp
  // extraction via the backend single-flight, so the player's manifest
  // request later is a cache hit instead of a second round-trip.
  if (!item.manifestUrl) {
    fetch(`/api/player/manifest.mpd?url=${encodeURIComponent(item.url)}&quality=${quality}`).catch(() => {});
  }
  const info = item.manifestUrl
    ? { manifestUrl: item.manifestUrl, item }
    : await api.get(`/api/player/info?url=${encodeURIComponent(item.url)}&quality=${quality}`);
  if (state.player._loadingId !== loadId) return;
  state.player.availableQualities = Array.isArray(info.availableQualities) && info.availableQualities.length
    ? info.availableQualities
    : null;
  state.player.currentHeight = info.video?.height || null;
  await ensureVideoPlayer();
  if (state.player._loadingId !== loadId) return;
  const player = state.player.vjs;
  const qualityBtn = player.controlBar?.getChild("QualityButton");
  if (qualityBtn) qualityBtn.update();
  const audioBtn = player.controlBar?.getChild("AudioLangButton");
  if (audioBtn) { audioBtn.show(); audioBtn.update(); }
  _setCurrentLoudnessDb(info.loudnessDb ?? item.loudnessDb);
  _applySavedVolumeToVideo(player);
  player.src({ type: "application/dash+xml", src: info.manifestUrl });
  _applySavedVolumeToVideo(player);
  player.play().catch(() => {});
  state.player.current = { ...item, ...(info.item || {}) };
  state.player.loading = false;
  _updateWatchMeta();
  _updateWatchQueue();
  _updateWatchRelated();
  _updateMediaSession();
}

let _onStreamLenMismatch = null;

export function notifyStreamLenMismatch(vid) {
  const cleanVid = String(vid || "");
  if (!cleanVid) return;
  state.player._lenMismatchVid = cleanVid;
  if (typeof _onStreamLenMismatch === "function") {
    _onStreamLenMismatch(cleanVid);
  }
}

async function ensureVideoPlayer() {
  if (!window.videojs) throw new Error("Video.js no está cargado.");
  if (state.player.vjs && !state.player.vjs.isDisposed()) return;
  let videoEl = document.getElementById("webPlayerVideo");
  if (!videoEl) {
    renderWatch();
    videoEl = document.getElementById("webPlayerVideo");
  }
  if (!videoEl) throw new Error("No se encontró el contenedor de video.");
  // Apply saved volume & mute synchronously before Video.js initializes
  // so autoplay never blasts at 100% or clobbers localStorage on startup.
  _applySavedVolumeToVideo(null, videoEl);
  const player = videojs(videoEl, {
    controls: true,
    autoplay: true,
    preload: "auto",
    fill: true,
    playbackRates: [0.25, 0.5, 0.75, 1, 1.25, 1.5, 1.75, 2],
    controlBar: { subsCapsButton: false, pictureInPictureToggle: false },
    html5: { vhs: { overrideNative: true } },
    userActions: {
      click: () => {
        if (!_partyCanPlayPause()) return;
        if (player.paused()) player.play().catch(() => {});
        else player.pause();
      },
      doubleClick: true,
      hotkeys: false,
    },
  });
  state.player.vjs = player;
  let volumeReady = false;
  const _forwardBufferSecs = () => {
    try {
      const ct = Number(player.currentTime() || 0);
      const buf = player.buffered();
      if (!buf || !buf.length) return 0;
      for (let i = 0; i < buf.length; i += 1) {
        if (buf.start(i) <= ct + 0.25 && buf.end(i) >= ct) {
          return Math.max(0, buf.end(i) - ct);
        }
      }
    } catch (_) {}
    return 0;
  };
  player.on("error", () => {
    const err = player.error();
    const rawMsg = String(err?.message || "");
    const isVhsPlaylistErr = /no available working or supported playlists|playback cannot continue/i.test(rawMsg);
    const curUrl = state.player.current?.url || "";
    const recoverKey = `video|${curUrl}|${state.player.activeQuality || "best"}`;
    const resumeTime = Number(player.currentTime() || 0);
    const willRecover = Boolean(
      IS_TAURI &&
      curUrl &&
      (isVhsPlaylistErr || err?.code === 2 || err?.code === 3 || err?.code === 4) &&
      state.player._autoRecoverKey !== recoverKey
    );
    _logWebPlayer("video_vjs_error", {
      url: curUrl,
      code: err?.code ?? "",
      msg: rawMsg,
      t: Number.isFinite(resumeTime) ? resumeTime.toFixed(2) : "",
      bufAhead: _forwardBufferSecs().toFixed(2),
      willRecover,
    });
    if (willRecover) {
      state.player._autoRecoverKey = recoverKey;
      toast("Reconectando stream...");
      loadWebPlayerItem(state.player.index, {
        forceRefresh: true,
        isAutoRecovery: true,
        resumeTime: Number.isFinite(resumeTime) && resumeTime > 1 ? resumeTime : 0,
      });
      return;
    }
    const messages = {
      1: "Reproducción cancelada.",
      2: "Error de red al cargar el video. Revisa tu conexión o reintenta.",
      3: "Error al decodificar el video. Prueba con otra calidad.",
      4: "Formato no compatible con el reproductor web. Prueba con un reproductor externo (MPV/VLC) o baja la calidad.",
      5: "El video está cifrado y no se puede reproducir.",
    };
    const msg = isVhsPlaylistErr
      ? "La playlist HLS dejó de responder o expiró. Pulsa 'Reintentar' o prueba con otra calidad."
      : (messages[err?.code] || rawMsg || "Error de reproducción");
    reportTrackTransition("network_error");
    toast(msg);
    _updateWatchMeta(msg);
  });
  player.on("ended", () => {
    _ambientStop();
    _onTrackEnded();
  });
  let _bufferPillTimer = null;
  let _videoStallWatchdog = null;
  let _videoStallAnchorTime = null;
  let _videoStallNudged = false;
  let _stablePlayTimer = null;
  const _clearStablePlayTimer = () => {
    if (_stablePlayTimer) {
      clearTimeout(_stablePlayTimer);
      _stablePlayTimer = null;
    }
  };
  const _armStablePlayReset = () => {
    _clearStablePlayTimer();
    const recoveryKey = state.player._autoRecoverKey;
    const recoveryLoad = state.player._loadingId;
    if (!recoveryKey) return;
    _stablePlayTimer = setTimeout(() => {
      _stablePlayTimer = null;
      if (state.player._loadingId === recoveryLoad && state.player._autoRecoverKey === recoveryKey &&
          !player.isDisposed() && !player.paused() && !state.player.loading) {
        state.player._autoRecoverKey = "";
      }
    }, 15000);
  };
  const _hasForwardBuffer = (minSecs = 2.0) => _forwardBufferSecs() >= minSecs;
  const _clearVideoStallWatchdog = () => {
    if (_videoStallWatchdog) {
      clearTimeout(_videoStallWatchdog);
      _videoStallWatchdog = null;
    }
    _videoStallAnchorTime = null;
  };
  const _isCurrentLenMismatch = () => {
    const mismatchVid = state.player._lenMismatchVid || "";
    if (!mismatchVid) return false;
    return _extractVideoIdFromUrl(state.player.current?.url || "") === mismatchVid;
  };
  const _armVideoStallWatchdog = (delayMs) => {
    if (!IS_TAURI || _videoStallWatchdog) return;
    _videoStallAnchorTime = Number(player.currentTime() || 0);
    _videoStallWatchdog = setTimeout(() => {
      const anchor = _videoStallAnchorTime;
      _videoStallWatchdog = null;
      _videoStallAnchorTime = null;
      if (state.player.loading || player.isDisposed() || player.paused()) return;
      const nowTime = Number(player.currentTime() || 0);
      // Playback actually progressed while timer was armed; ignore stale waiting/stalled event.
      if (anchor !== null && Math.abs(nowTime - anchor) > 0.2) {
        _videoStallNudged = false;
        return;
      }
      const dur = Number(player.duration() || 0);
      const bufAhead = _forwardBufferSecs();
      if (Number.isFinite(dur) && dur > 5 && nowTime >= dur - 1.5 && bufAhead < 0.25) {
        _logWebPlayer("video_stall_eof", {
          url: state.player.current?.url || "",
          t: nowTime.toFixed(2),
          dur: dur.toFixed(2),
          bufAhead: bufAhead.toFixed(2),
        });
        _videoStallNudged = false;
        _hideBufferPill();
        _ambientStop();
        _onTrackEnded();
        return;
      }
      // Try one lightweight seek nudge before tearing down and reloading the whole player,
      // unless the proxy already reported a terminal len_mismatch 403 for this video.
      if (!_videoStallNudged && nowTime > 0.5 && !_isCurrentLenMismatch()) {
        _videoStallNudged = true;
        _logWebPlayer("video_stall_nudge", {
          url: state.player.current?.url || "",
          t: nowTime.toFixed(2),
          bufAhead: _forwardBufferSecs().toFixed(2),
          readyState: player.readyState(),
          networkState: player.networkState(),
        });
        try {
          player.currentTime(nowTime + 0.05);
          player.play().catch(() => {});
        } catch (_) {}
        _armVideoStallWatchdog(8000);
        return;
      }
      const curUrl = state.player.current?.url || "";
      const recoverKey = `video|${curUrl}|${state.player.activeQuality || "best"}`;
      const willRecover = Boolean(curUrl && state.player._autoRecoverKey !== recoverKey);
      _logWebPlayer("video_stall_recover", {
        url: curUrl,
        t: nowTime.toFixed(2),
        bufAhead: _forwardBufferSecs().toFixed(2),
        readyState: player.readyState(),
        networkState: player.networkState(),
        willRecover,
      });
      if (willRecover) {
        state.player._autoRecoverKey = recoverKey;
        _videoStallNudged = false;
        toast("Reconectando stream...");
        loadWebPlayerItem(state.player.index, {
          forceRefresh: true,
          isAutoRecovery: true,
          resumeTime: Number.isFinite(nowTime) && nowTime > 1 ? nowTime : 0,
        });
      } else {
        _hideBufferPill();
        reportTrackTransition("network_error");
        const msg = "El video se detuvo por un corte de red. Pulsa 'Reintentar' o prueba con otra calidad.";
        toast(msg);
        _updateWatchMeta(msg);
      }
    }, delayMs);
  };
  _onStreamLenMismatch = (vid) => {
    if (!vid || player.isDisposed() || state.player.loading || player.paused()) return;
    if (_extractVideoIdFromUrl(state.player.current?.url || "") !== vid) return;
    if (_videoStallWatchdog && _forwardBufferSecs() < 2.0) {
      _clearVideoStallWatchdog();
      _armVideoStallWatchdog(1500);
    }
  };
  const _showBufferPill = (isStalledEvent = false) => {
    if (state.player.loading || player.isDisposed() || player.paused()) return;
    // WebView2/MSE frequently fires `stalled` during normal DASH pacing while buffer is healthy.
    if (isStalledEvent && _hasForwardBuffer(2.0)) return;
    if (!_videoStallWatchdog) {
      _logWebPlayer(isStalledEvent ? "video_stalled" : "video_waiting", {
        url: state.player.current?.url || "",
        t: Number(player.currentTime() || 0).toFixed(2),
        bufAhead: _forwardBufferSecs().toFixed(2),
        readyState: player.readyState(),
        networkState: player.networkState(),
      });
    }
    _clearStablePlayTimer();
    if (_bufferPillTimer) clearTimeout(_bufferPillTimer);
    _bufferPillTimer = setTimeout(() => {
      if (state.player.loading || player.isDisposed() || player.paused()) return;
      const pill = $("#webPlayerBufferPill");
      if (pill) pill.classList.remove("hidden");
    }, 450);
    _armVideoStallWatchdog(_isCurrentLenMismatch() && _forwardBufferSecs() < 2.0 ? 1500 : 16000);
  };
  const _hideBufferPill = () => {
    if (_bufferPillTimer) { clearTimeout(_bufferPillTimer); _bufferPillTimer = null; }
    _clearVideoStallWatchdog();
    const pill = $("#webPlayerBufferPill");
    if (pill) pill.classList.add("hidden");
  };
  player.on("timeupdate", () => {
    const ct = player.currentTime();
    if (_videoStallWatchdog && _videoStallAnchorTime !== null && Math.abs(ct - _videoStallAnchorTime) > 0.2) {
      _videoStallNudged = false;
      _hideBufferPill();
      _armStablePlayReset();
    }
    _maybePrefetchNextItem(ct);
    _updateCurrentChapterIndicator(player, ct);
    syncLyricsTime(ct);
    checkSponsorBlockTime(ct, (t) => player.currentTime(t));
  });
  player.on("loadedmetadata", () => {
    renderSponsorBlockMarkers(player.duration());
  });
  player.on("waiting", () => _showBufferPill(false));
  player.on("stalled", () => _showBufferPill(true));
  player.on("play", () => {
    _resumeVideoAudioGraph(player);
    _onLocalMediaEvent("play");
    _syncAmbientState();
    notifyMascotSessionEvent("play");
    if (document.getElementById("miniPlayer")) _updateMiniPlayer();
  });
  player.on("playing", () => {
    _videoStallNudged = false;
    _hideBufferPill();
    _armStablePlayReset();
    _ambientTickVideo(!_ambient.hasDrawnFrame);
    _syncAmbientState();
    if (document.getElementById("miniPlayer")) _updateMiniPlayer();
  });
  player.on("canplay", () => {
    _hideBufferPill();
    _ambientTickVideo(!_ambient.hasDrawnFrame);
    _syncAmbientState();
    if (document.getElementById("miniPlayer")) _updateMiniPlayer();
  });
  player.on("pause", () => {
    _clearStablePlayTimer();
    _hideBufferPill();
    _onLocalMediaEvent("pause");
    _syncAmbientState();
    notifyMascotSessionEvent("pause");
    if (document.getElementById("miniPlayer")) _updateMiniPlayer();
  });
  player.on("seeked", () => {
    _onLocalMediaEvent("seeked");
    _ambientTickVideo(true);
  });
  player.on("ratechange", () => { _onLocalMediaEvent("ratechange"); });
  player.on("loadstart", () => {
    _clearStablePlayTimer();
    _videoStallNudged = false;
    _hideBufferPill();
    _applySavedVolumeToVideo(player);
    _ambient.corsBlocked = false;
    _ambient.hasDrawnFrame = false;
    _ambient.fallbackThumbKey = "";
  });
  player.on("loadeddata", () => {
    _ambientTickVideo(true);
    _syncAmbientState();
  });
  player.on("loadedmetadata", () => {
    _applySavedVolumeToVideo(player);
    if (state.player.details?.chapters?.length) {
      _renderPlayerChapters(player, state.player.details.chapters);
    }
  });
  player.on("durationchange", () => {
    if (state.player.details?.chapters?.length) {
      _renderPlayerChapters(player, state.player.details.chapters);
    }
  });
  // Restore / persist volume without letting startup events overwrite localStorage
  player.ready(() => {
    _applySavedVolumeToVideo(player);
    volumeReady = true;
    _attachScrubPreview(player);
    if (state.player.details) _applyVideoDetailsToPlayer(state.player.details);
    _applyPartyPlayerRestrictions();
  });
  player.on("volumechange", () => {
    if (!volumeReady || performance.now() < runtime._suppressVolumeSaveUntil) return;
    const mediaEl = _getVideoMediaEl(player);
    const graph = mediaEl ? _mediaAudioGraphs.get(mediaEl) : null;
    const normGain = _getLoudnessGainFactor(undefined, Boolean(graph));
    const isMuted = player.muted();
    if (graph) {
      _resumeMediaAudioGraph(mediaEl);
      const s = _clampVolume(player.volume(), 0);
      const linear = _sliderToLinearVolume(s);
      _saveVolumeState(linear, isMuted || s === 0);
      _setGraphGain(graph, (isMuted || s === 0) ? 0 : s * normGain * getCompanionDuckFactor());
    } else {
      const rawVol = _clampVolume(player.volume(), 0);
      const unnormalized = normGain > 0 ? _clampVolume(rawVol / normGain, 1) : rawVol;
      _saveVolumeState(unnormalized, isMuted || rawVol === 0);
    }
  });
  _registerChapterButton(player);
  _registerSubtitleMenu(player);
  _registerQualityMenu(player);
  _registerAudioMenu(player);
  _registerTheaterBtn(player);
  _mountVjsDuotoneIcons(player);
  _applyPartyPlayerRestrictions();
}

export async function closeWebPlayer() {
  reportTrackTransition("skip");
  const ctx = state.player.sourceContext || "search";
  _destroyPlayer();
  _syncRustQueue("/api/queue/clear");
  _hideMiniPlayer();
  $("#view-watch").innerHTML = "";
  setView(ctx);
}

// ── Cards & items ─────────────────────────────────────────────────────────────

export async function playTarget(target, player, title, thumbnail, channel, opts = {}) {
  if (!player && isUrl(target)) {
    const ctx = state.view !== "watch" ? state.view : (state.player.sourceContext || "search");
    await openWatchQueue([{ url: target, title: title || target, thumbnail: thumbnail || "", channel: channel || "", durationText: "" }], 0, ctx);
    return;
  }
  try {
    const body = { target, title };
    if (player) body.player = player;
    if (thumbnail) body.thumbnail = thumbnail;
    if (channel) body.channel = channel;
    if (opts && opts.audioOnly) body.audioOnly = true;
    const result = await api.post("/api/play", body);
    toast(`Abriendo en ${result.player || state.config?.defaultPlayer || "reproductor"}`);
    await refreshLists();
  } catch (err) {
    toast(err.message);
  }
}

export async function directPlay() {
  const target = state.query.trim();
  if (!target) {
    toast("Pega una URL de YouTube en la búsqueda primero.");
    return;
  }
  await playTarget(target, null, target);
}

let _lastDeepLinkKey = "";
let _lastDeepLinkAt = 0;

export async function openDeepLinkMedia(payload) {
  if (!payload || !payload.url) return;
  const url = String(payload.url || "").trim();
  if (!url) return;
  const mode = String(payload.mode || "video").toLowerCase() === "audio" ? "audio" : "video";
  const isPlaylist = Boolean(payload.isPlaylist);
  const dedupKey = `${url}|${mode}|${isPlaylist ? 1 : 0}`;
  const now = Date.now();
  if (dedupKey === _lastDeepLinkKey && now - _lastDeepLinkAt < 1500) return;
  _lastDeepLinkKey = dedupKey;
  _lastDeepLinkAt = now;

  const sourceContext = mode === "audio" ? "music" : "search";
  const entry = {
    url,
    title: isPlaylist ? "Playlist" : url,
    thumbnail: "",
    channel: "",
    durationText: "",
  };
  await openWatchQueue([entry], 0, sourceContext, isPlaylist ? url : "");
}

// ── Playlist edit helpers ─────────────────────────────────────────────────────
