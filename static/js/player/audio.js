import { createAudioRecoveryTracker } from "./playback_state.js";
import { _logWebPlayer, api, streamProxyUrl } from "../api.js";
import { _onLocalMediaEvent, _partyCanPlayPause, _partyCanSeek } from "../party.js";
import { notifyMascotSessionEvent } from "../companion/mascot.js";
import {
  _commitDualDeckTransition,
  _getAudioEl,
  _onTrackEnded,
  _setActiveAudioDeck,
  loadWebPlayerItem,
} from "../player/engine.js";
import {
  applyPlaybackRateToMedia,
  createDspChain,
  getDspState,
  startSkipSilenceMonitor,
  stopSkipSilenceMonitor,
} from "../player/dsp.js";
import { createEqFilterChain } from "../player/equalizer.js";
import { syncLyricsTime } from "../player/lyrics.js";
import { _maybePrefetchNextItem } from "../player/prefetch.js";
import { checkSponsorBlockTime, renderSponsorBlockMarkers } from "../player/sponsorblock.js";
import {
  $,
  IS_TAURI,
  PLAYER_ICONS,
  runtime,
  state,
} from "../state.js";
import { _volIconSvg } from "../theme.js";
import { _extractVideoIdFromUrl, _formatTime, isUrl, toast } from "../utils.js";
import { reportTrackTransition } from "../views/stats.js";

const _VOL_KEY = "playzi-volume";

const _MUTE_KEY = "playzi-muted";

const _LOUDNESS_TARGET_OFFSET_DB = 3.0; // Target -11 LUFS (+3 dB over YouTube's -14 LUFS baseline)

const _LOUDNESS_MIN_GAIN = 0.631; // -4.0 dB max attenuation floor so mastered songs stay loud at 100%

const _LOUDNESS_MAX_BOOST_GAIN = 2.82; // +9 dB makeup gain cap for quiet tracks (protected by limiter)

export const _mediaAudioGraphs = new WeakMap();

let _companionDuckFactor = 1;

export function getCompanionDuckFactor() {
  return _companionDuckFactor;
}

export function setCompanionDuckFactor(factor) {
  const next = Number.isFinite(factor) ? Math.max(0.15, Math.min(1, Number(factor))) : 1;
  _companionDuckFactor = next;
  if (state.player.libmpvActive) {
    const saved = _getSavedVolumeState();
    const volPct = Math.round(Math.max(0, Math.min(1, saved.volume * next)) * 100);
    void import("./libmpv_bridge.js").then((m) => m.libmpvControl({ action: "setVolume", volume: volPct })).catch(() => {});
  } else if (Boolean(state.player.audioOnly)) {
    _applySavedVolumeToMusic();
  } else if (state.player.vjs && !state.player.vjs.isDisposed()) {
    _applySavedVolumeToVideo(state.player.vjs);
  }
}

function _markProgrammaticVolumeApply(ms = 150) {
  runtime._suppressVolumeSaveUntil = Math.max(runtime._suppressVolumeSaveUntil, performance.now() + ms);
}

export function _clampVolume(v, fallback = 1) {
  const n = Number(v);
  if (!Number.isFinite(n)) return fallback;
  return Math.max(0, Math.min(1, n));
}

function _clampGain(v, fallback = 1) {
  const n = Number(v);
  if (!Number.isFinite(n)) return fallback;
  return Math.max(0, Math.min(_LOUDNESS_MAX_BOOST_GAIN, n));
}

// Perceptual quadratic curve so low slider positions match human logarithmic hearing
// consistently across both music and video players.
export function _sliderToLinearVolume(sliderVal) {
  const s = _clampVolume(sliderVal, 1);
  return Math.round(s * s * 10000) / 10000;
}

function _linearToSliderVolume(linearVal) {
  const g = _clampVolume(linearVal, 1);
  return Math.round(Math.sqrt(g) * 100) / 100;
}

// Loudness normalization toward -11 LUFS reference (+3 dB above YouTube's -14 LUFS).
// Hot tracks are attenuated softly (capped at -4 dB) so songs keep full headroom at 100%,
// while quiet tracks receive capped makeup gain (+9 dB max) protected by the limiter.
function _isVolumeNormalizationEnabled() {
  return state.config?.volumeNormalization !== false;
}

export function _setCurrentLoudnessDb(loudnessDb) {
  if (loudnessDb === null || loudnessDb === undefined || loudnessDb === "") {
    state.player.currentLoudnessDb = null;
    return;
  }
  const db = Number(loudnessDb);
  state.player.currentLoudnessDb = Number.isFinite(db) ? db : null;
}

export function _getLoudnessGainFactor(loudnessDb = state.player.currentLoudnessDb, allowBoost = false) {
  if (!_isVolumeNormalizationEnabled()) return 1;
  if (loudnessDb === null || loudnessDb === undefined || loudnessDb === "") return 1;
  const db = Number(loudnessDb);
  if (!Number.isFinite(db)) return 1;
  const effectiveDb = db - _LOUDNESS_TARGET_OFFSET_DB;
  if (effectiveDb === 0) return 1;
  if (effectiveDb > 0) {
    return Math.max(_LOUDNESS_MIN_GAIN, Math.min(1, Math.pow(10, -effectiveDb / 20)));
  }
  if (!allowBoost) return 1;
  return Math.max(1, Math.min(_LOUDNESS_MAX_BOOST_GAIN, Math.pow(10, -effectiveDb / 20)));
}

export function _getVideoMediaEl(player, fallbackEl = null) {
  if (fallbackEl && fallbackEl.tagName === "VIDEO") return fallbackEl;
  const techEl = player && !player.isDisposed()
    ? player.tech?.({ IWillNotUseThisInPlugins: true })?.el?.()
    : null;
  if (techEl && techEl.tagName === "VIDEO") return techEl;
  const apiEl = document.getElementById("webPlayerVideo_html5_api");
  if (apiEl && apiEl.tagName === "VIDEO") return apiEl;
  const rawEl = document.getElementById("webPlayerVideo");
  return rawEl && rawEl.tagName === "VIDEO" ? rawEl : null;
}

let _musicMaster = null;
let _standbyMeta = null;
let _fadingOutTimer = null;
let _fadingOutEl = null;

function _ensureMusicMasterBus() {
  if (_musicMaster && _musicMaster.ctx && _musicMaster.ctx.state !== "closed") {
    return _musicMaster;
  }
  const AudioCtx = window.AudioContext || window.webkitAudioContext;
  if (!AudioCtx) return null;
  try {
    const ctx = new AudioCtx();
    const mixBus = ctx.createGain();
    const dsp = createDspChain(ctx);
    const eq = createEqFilterChain(ctx);
    const gain = ctx.createGain();
    let tail = gain;
    let limiter = null;
    if (typeof ctx.createDynamicsCompressor === "function") {
      limiter = ctx.createDynamicsCompressor();
      limiter.threshold.value = -1.5;
      limiter.knee.value = 3;
      limiter.ratio.value = 12;
      limiter.attack.value = 0.003;
      limiter.release.value = 0.12;
      gain.connect(limiter);
      tail = limiter;
    }
    let analyser = null;
    if (typeof ctx.createAnalyser === "function") {
      analyser = ctx.createAnalyser();
      analyser.fftSize = 256;
      analyser.smoothingTimeConstant = 0.72;
      tail.connect(analyser);
    }
    mixBus.connect(dsp.karaokeIn);
    dsp.karaokeOut.connect(eq.input);
    eq.output.connect(dsp.reverbIn);
    dsp.reverbOut.connect(gain);
    tail.connect(ctx.destination);
    _musicMaster = {
      ctx,
      mixBus,
      dsp,
      eq,
      gain,
      limiter,
      analyser,
      freqBins: analyser ? new Uint8Array(analyser.frequencyBinCount) : null,
      timeBins: analyser ? new Uint8Array(analyser.fftSize) : null,
    };
    startSkipSilenceMonitor(() => {
      const mediaEl = _getAudioEl();
      return { mediaEl, graph: mediaEl ? _mediaAudioGraphs.get(mediaEl) : null };
    });
    return _musicMaster;
  } catch (_) {
    return null;
  }
}

export function getActiveMediaElements() {
  const list = [];
  const audio = _getAudioEl();
  if (audio) list.push(audio);
  const video = _getVideoMediaEl(state.player?.vjs);
  if (video) list.push(video);
  return list;
}

function _ensureMediaAudioGraph(mediaEl) {
  if (!mediaEl || (mediaEl.tagName !== "VIDEO" && mediaEl.tagName !== "AUDIO")) return null;
  if (_mediaAudioGraphs.has(mediaEl)) return _mediaAudioGraphs.get(mediaEl);
  if (mediaEl.tagName === "AUDIO") {
    const master = _ensureMusicMasterBus();
    if (!master) return null;
    try {
      const source = master.ctx.createMediaElementSource(mediaEl);
      const deckGain = master.ctx.createGain();
      deckGain.gain.value = 1;
      source.connect(deckGain);
      deckGain.connect(master.mixBus);
      const graph = {
        ...master,
        source,
        deckGain,
        isMusicDeck: true,
      };
      _mediaAudioGraphs.set(mediaEl, graph);
      return graph;
    } catch (_) {
      return null;
    }
  }
  const AudioCtx = window.AudioContext || window.webkitAudioContext;
  if (!AudioCtx) return null;
  try {
    const ctx = new AudioCtx();
    const source = ctx.createMediaElementSource(mediaEl);
    const dsp = createDspChain(ctx);
    const eq = createEqFilterChain(ctx);
    const gain = ctx.createGain();
    let tail = gain;
    let limiter = null;
    if (typeof ctx.createDynamicsCompressor === "function") {
      limiter = ctx.createDynamicsCompressor();
      limiter.threshold.value = -1.5;
      limiter.knee.value = 3;
      limiter.ratio.value = 12;
      limiter.attack.value = 0.003;
      limiter.release.value = 0.12;
      gain.connect(limiter);
      tail = limiter;
    }
    let analyser = null;
    if (typeof ctx.createAnalyser === "function") {
      analyser = ctx.createAnalyser();
      analyser.fftSize = 256;
      analyser.smoothingTimeConstant = 0.72;
      tail.connect(analyser);
    }
    source.connect(dsp.karaokeIn);
    dsp.karaokeOut.connect(eq.input);
    eq.output.connect(dsp.reverbIn);
    dsp.reverbOut.connect(gain);
    tail.connect(ctx.destination);
    const graph = {
      ctx,
      source,
      dsp,
      eq,
      gain,
      limiter,
      analyser,
      freqBins: analyser ? new Uint8Array(analyser.frequencyBinCount) : null,
      timeBins: analyser ? new Uint8Array(analyser.fftSize) : null,
      isMusicDeck: false,
    };
    _mediaAudioGraphs.set(mediaEl, graph);
    return graph;
  } catch (_) {
    return null;
  }
}

let _cachedMascotAudio = null;
let _cachedMascotAudioAt = 0;

export function getMascotAudioLevels() {
  const now = typeof performance !== "undefined" ? performance.now() : Date.now();
  if (_cachedMascotAudio && now - _cachedMascotAudioAt < 16) {
    return _cachedMascotAudio;
  }
  const cacheAndReturn = (value) => {
    _cachedMascotAudio = value;
    _cachedMascotAudioAt = now;
    return value;
  };
  if (state.player?.libmpvActive) {
    const s = state.player.libmpvState;
    const lv = s?.audioLevels;
    if (!s || s.paused || s.muted || !lv?.active) {
      return cacheAndReturn({ bass: 0, mid: 0, high: 0, energy: 0, active: false, mode: "idle" });
    }
    return cacheAndReturn({
      bass: Number(lv.bass) || 0,
      mid: Number(lv.mid) || 0,
      high: Number(lv.high) || 0,
      energy: Number(lv.energy) || 0,
      active: true,
      mode: lv.mode || "bands",
    });
  }
  const candidates = [
    _getAudioEl(),
    _getVideoMediaEl(state.player?.vjs),
  ];
  for (const mediaEl of candidates) {
    if (!mediaEl || mediaEl.paused || mediaEl.ended) continue;
    const graph = _mediaAudioGraphs.get(mediaEl);
    if (!graph?.analyser || !graph.freqBins || graph.ctx?.state !== "running") continue;
    graph.analyser.getByteFrequencyData(graph.freqBins);
    const bins = graph.freqBins;
    // Sample rate ~48kHz, fftSize 256 -> ~187Hz per bin
    let bass = 0;
    for (let i = 0; i < 4; i++) bass += bins[i];
    bass = Math.min(1, bass / (4 * 235));

    let mid = 0;
    for (let i = 4; i < 20; i++) mid += bins[i];
    mid = Math.min(1, mid / (16 * 200));

    let high = 0;
    for (let i = 20; i < 48; i++) high += bins[i];
    high = Math.min(1, high / (28 * 170));

    const energy = Math.min(1, bass * 0.45 + mid * 0.4 + high * 0.15);
    return cacheAndReturn({ bass, mid, high, energy, active: true, mode: "bands" });
  }
  return cacheAndReturn({ bass: 0, mid: 0, high: 0, energy: 0, active: false, mode: "idle" });
}

export function _setGraphGain(graph, value) {
  if (!graph) return;
  const target = _clampGain(value, 0);
  try {
    if (target === 0 || graph.ctx.state !== "running") {
      graph.gain.gain.setValueAtTime(target, graph.ctx.currentTime);
    } else {
      graph.gain.gain.setTargetAtTime(target, graph.ctx.currentTime, 0.015);
    }
  } catch (_) {
    graph.gain.gain.value = target;
  }
}

export function _resumeMediaAudioGraph(mediaEl) {
  const graph = mediaEl ? _mediaAudioGraphs.get(mediaEl) : null;
  if (graph && graph.ctx.state === "suspended") {
    graph.ctx.resume().catch(() => {});
  }
}

export function _resumeVideoAudioGraph(player) {
  _resumeMediaAudioGraph(_getVideoMediaEl(player));
}

export function _resumeMusicAudioGraph() {
  _resumeMediaAudioGraph(_getAudioEl());
}

export function _closeMediaAudioGraph(mediaEl, closeMaster = true) {
  if (mediaEl) {
    const graph = _mediaAudioGraphs.get(mediaEl);
    if (graph) {
      _mediaAudioGraphs.delete(mediaEl);
      try { graph.source?.disconnect(); } catch (_) {}
      try { graph.deckGain?.disconnect(); } catch (_) {}
      if (!graph.isMusicDeck) {
        try { graph.gain?.disconnect(); } catch (_) {}
        try { graph.limiter?.disconnect(); } catch (_) {}
        if (graph.ctx && graph.ctx.state !== "closed") {
          graph.ctx.close().catch(() => {});
        }
      }
    }
  }
  if (closeMaster && _musicMaster) {
    stopSkipSilenceMonitor();
    const m = _musicMaster;
    _musicMaster = null;
    try { m.mixBus?.disconnect(); } catch (_) {}
    try { m.gain?.disconnect(); } catch (_) {}
    try { m.limiter?.disconnect(); } catch (_) {}
    if (m.ctx && m.ctx.state !== "closed") {
      m.ctx.close().catch(() => {});
    }
  }
}

export function _getSavedVolumeState() {
  const rawVol = localStorage.getItem(_VOL_KEY);
  const volume = rawVol !== null ? _clampVolume(parseFloat(rawVol), 1) : 1;
  const rawMuted = localStorage.getItem(_MUTE_KEY);
  const muted = rawMuted === "1" || (rawMuted === null && volume === 0);
  return { volume, muted };
}

export function _saveVolumeState(volume, muted) {
  const v = _clampVolume(volume, 1);
  const m = Boolean(muted);
  if (!m && v > 0) {
    localStorage.setItem(_VOL_KEY, String(v));
  } else if (localStorage.getItem(_VOL_KEY) === null) {
    localStorage.setItem(_VOL_KEY, String(v > 0 ? v : 0.5));
  }
  localStorage.setItem(_MUTE_KEY, (m || v === 0) ? "1" : "0");
}

function _syncMusicVolumeUi(volume, muted) {
  const isMuted = Boolean(muted || volume === 0);
  const sliderVal = isMuted ? 0 : _linearToSliderVolume(volume);
  const pct = Math.round(sliderVal * 100);
  const label = isMuted ? "Activar sonido" : "Silenciar";
  const volSlider = $("#musicVolume");
  const volIcon = $("#musicVolIcon");
  const pipMute = $("#pipMuteBtn");
  if (volSlider) {
    volSlider.value = String(sliderVal);
    volSlider.title = `Volumen: ${pct}%`;
    volSlider.setAttribute("aria-label", "Volumen");
    volSlider.setAttribute("aria-valuetext", `${pct}%`);
  }
  if (volIcon) {
    volIcon.innerHTML = _volIconSvg(sliderVal, isMuted, 18);
    volIcon.title = label;
    volIcon.setAttribute("aria-label", label);
    volIcon.setAttribute("aria-pressed", isMuted ? "true" : "false");
  }
  if (pipMute) {
    pipMute.innerHTML = _volIconSvg(sliderVal, isMuted, 14);
    pipMute.title = label;
    pipMute.setAttribute("aria-label", label);
    pipMute.setAttribute("aria-pressed", isMuted ? "true" : "false");
  }
}

export function _applySavedVolumeToMusic() {
  const { volume, muted } = _getSavedVolumeState();
  const sliderVal = _linearToSliderVolume(volume);
  const audio = _getAudioEl();
  const graph = _ensureMediaAudioGraph(audio);
  const normGain = _getLoudnessGainFactor(undefined, Boolean(graph));
  _markProgrammaticVolumeApply(250);
  if (graph) {
    _setGraphGain(graph, muted ? 0 : sliderVal * normGain * _companionDuckFactor);
    if (state.player.audioVjs && !state.player.audioVjs.isDisposed()) {
      state.player.audioVjs.muted(muted);
      state.player.audioVjs.volume(sliderVal);
    }
    if (audio) {
      audio.muted = muted;
      audio.volume = sliderVal;
    }
  } else {
    const effectiveVol = muted ? 0 : _clampVolume(volume * normGain * _companionDuckFactor, 0);
    if (state.player.audioVjs && !state.player.audioVjs.isDisposed()) {
      state.player.audioVjs.muted(muted);
      state.player.audioVjs.volume(effectiveVol);
    }
    if (audio) {
      audio.muted = muted;
      audio.volume = effectiveVol;
    }
  }
  if (audio) {
    applyPlaybackRateToMedia(audio);
  }
  _syncMusicVolumeUi(volume, muted);
}

export function _applySavedVolumeToVideo(player, videoEl = null) {
  const { volume, muted } = _getSavedVolumeState();
  const sliderVal = _linearToSliderVolume(volume);
  const mediaEl = _getVideoMediaEl(player, videoEl);
  const graph = _ensureMediaAudioGraph(mediaEl);
  const normGain = _getLoudnessGainFactor(undefined, Boolean(graph));
  _markProgrammaticVolumeApply(250);
  if (graph) {
    // Keep Video.js slider at the perceptual position s while the GainNode applies
    // (s * normGain * _companionDuckFactor) + DynamicsCompressorNode limiter, giving
    // total amplitude s^2 * normGain * duck — identical to music mode without moving
    // the Video.js volume bar per track or during companion speech ducking.
    _setGraphGain(graph, muted ? 0 : sliderVal * normGain * _companionDuckFactor);
    if (mediaEl) {
      mediaEl.muted = muted;
      mediaEl.volume = sliderVal;
    }
    if (player && !player.isDisposed()) {
      player.muted(muted);
      player.volume(sliderVal);
    }
  } else {
    const effectiveVol = muted ? 0 : _clampVolume(volume * normGain * _companionDuckFactor, 0);
    if (mediaEl) {
      mediaEl.muted = muted;
      mediaEl.volume = effectiveVol;
    }
    if (player && !player.isDisposed()) {
      player.muted(muted);
      player.volume(effectiveVol);
    }
  }
  if (mediaEl) {
    applyPlaybackRateToMedia(mediaEl);
  }
}

let _musicStallWatchdog = null;

let _musicStallAnchorTime = null;

let _musicStallWatchdogArgs = null;

let _crossfadeTriggeredUrl = "";
let _singleFadeTimer = null;

let _crossfadeFadeInPending = false;

function _isCurrentAudioLenMismatch() {
  const mismatchVid = state.player._lenMismatchVid || "";
  if (!mismatchVid) return false;
  return _extractVideoIdFromUrl(state.player.current?.url || "") === mismatchVid;
}

function _clearMusicStallWatchdog() {
  if (_musicStallWatchdog) {
    clearTimeout(_musicStallWatchdog);
    _musicStallWatchdog = null;
  }
  _musicStallAnchorTime = null;
  _musicStallWatchdogArgs = null;
}

export function notifyAudioStreamLenMismatch(vid) {
  const cleanVid = String(vid || "");
  if (!cleanVid || !_musicStallWatchdog || !_musicStallWatchdogArgs) return;
  if (_extractVideoIdFromUrl(state.player.current?.url || "") !== cleanVid) return;
  const { getCurrentTime, isPaused } = _musicStallWatchdogArgs;
  if (state.player.loading || isPaused()) return;
  _clearMusicStallWatchdog();
  _armMusicStallWatchdog(getCurrentTime, isPaused, 1500);
}

const trackAudioRecovery = createAudioRecoveryTracker();

export function resetAudioRecoveryProgress() {
  trackAudioRecovery(state.player, null);
}

export function _onMusicTimeProgress(currentTime) {
  trackAudioRecovery(state.player, currentTime);
  if (_musicStallWatchdog && _musicStallAnchorTime !== null && Math.abs(currentTime - _musicStallAnchorTime) > 0.2) {
    _setMusicBuffering(false);
  }
}

export function _setMusicBuffering(active) {
  state.player.buffering = Boolean(active);
  const btn = $("#musicPlayPause");
  if (btn) {
    btn.classList.toggle("is-buffering", Boolean(active));
    btn.setAttribute("aria-busy", active ? "true" : "false");
  }
  if (!active) {
    _clearMusicStallWatchdog();
  }
}

export function _armMusicStallWatchdog(getCurrentTime, isPaused, delayMs = null) {
  if (!IS_TAURI || _musicStallWatchdog) return;
  const timeoutMs = Number.isFinite(delayMs) ? delayMs : (_isCurrentAudioLenMismatch() ? 1500 : 15000);
  _musicStallAnchorTime = Number(getCurrentTime() || 0);
  _musicStallWatchdogArgs = { getCurrentTime, isPaused };
  _musicStallWatchdog = setTimeout(() => {
    const anchor = _musicStallAnchorTime;
    _musicStallWatchdog = null;
    _musicStallAnchorTime = null;
    _musicStallWatchdogArgs = null;
    if (state.player.loading || isPaused()) return;
    const nowTime = Number(getCurrentTime() || 0);
    if (anchor !== null && Math.abs(nowTime - anchor) > 0.2) return;
    const curUrl = state.player.current?.url || "";
    const recoverKey = `audio|${curUrl}`;
    if (curUrl && isUrl(curUrl) && state.player._autoRecoverKey !== recoverKey) {
      state.player._autoRecoverKey = recoverKey;
      _logWebPlayer("audio_stall_recover", {
        url: curUrl,
        t: nowTime.toFixed(2),
        anchor: anchor !== null ? anchor.toFixed(2) : "",
      });
      toast("Reconectando stream de audio...");
      loadWebPlayerItem(state.player.index, {
        forceRefresh: true,
        isAutoRecovery: true,
        resumeTime: Number.isFinite(nowTime) && nowTime > 1 ? nowTime : 0,
      });
    }
  }, timeoutMs);
}

function _buildEqualPowerCurve(fadeIn, steps = 32) {
  const arr = new Float32Array(steps);
  for (let i = 0; i < steps; i++) {
    const t = i / (steps - 1);
    const v = fadeIn ? Math.sin(t * Math.PI * 0.5) : Math.cos(t * Math.PI * 0.5);
    arr[i] = Math.max(0.0001, v);
  }
  return arr;
}

function _getOrCreateStandbyDeckEl(activeEl) {
  const card = document.querySelector(".music-player-card");
  if (!card) return null;
  let deckB = document.getElementById("playziDeckB");
  if (!deckB) {
    deckB = document.createElement("audio");
    deckB.id = "playziDeckB";
    deckB.crossOrigin = "anonymous";
    deckB.preload = "auto";
    deckB.style.display = "none";
    card.appendChild(deckB);
  }
  const primary = document.getElementById("webPlayerAudio_html5_api") || document.getElementById("webPlayerAudio");
  if (activeEl === deckB && primary && primary !== deckB) {
    return primary;
  }
  return deckB;
}

export function cancelDualDeckTransition() {
  clearTimeout(_singleFadeTimer);
  _singleFadeTimer = null;
  if (_fadingOutTimer) {
    clearTimeout(_fadingOutTimer);
    _fadingOutTimer = null;
  }
  if (_fadingOutEl) {
    try {
      _fadingOutEl.pause();
      _fadingOutEl.removeAttribute("src");
      _fadingOutEl.load();
    } catch (_) {}
    const g = _mediaAudioGraphs.get(_fadingOutEl);
    if (g?.deckGain && g.ctx && g.ctx.state !== "closed") {
      try {
        g.deckGain.gain.cancelScheduledValues(g.ctx.currentTime);
        g.deckGain.gain.setValueAtTime(1, g.ctx.currentTime);
      } catch (_) {}
    }
    _fadingOutEl = null;
  }
  if (_standbyMeta?.el) {
    const sEl = _standbyMeta.el;
    if (sEl !== _getAudioEl()) {
      try {
        sEl.pause();
        sEl.removeAttribute("src");
        sEl.load();
      } catch (_) {}
    }
  }
  _standbyMeta = null;
  _crossfadeTriggeredUrl = "";
  _crossfadeFadeInPending = false;
  const active = _getAudioEl();
  const ag = active ? _mediaAudioGraphs.get(active) : null;
  if (ag?.deckGain && ag.ctx && ag.ctx.state !== "closed") {
    try {
      ag.deckGain.gain.cancelScheduledValues(ag.ctx.currentTime);
      ag.deckGain.gain.setValueAtTime(1, ag.ctx.currentTime);
    } catch (_) {}
  }
}

async function _prepareStandbyDeck(activeEl, curUrl) {
  const nextIndex = state.player.index + 1;
  const nextItem = state.player.queue[nextIndex];
  if (!nextItem?.url) return;
  if (_standbyMeta && standbyStillNext(_standbyMeta, state.player)) {
    return;
  }
  const standbyEl = _getOrCreateStandbyDeckEl(activeEl);
  if (!standbyEl || standbyEl === activeEl) return;

  const meta = {
    forUrl: curUrl,
    nextUrl: nextItem.url,
    nextIndex,
    nextItem,
    el: standbyEl,
    info: null,
    ready: false,
    failed: false,
  };
  _standbyMeta = meta;

  try {
    const info = await api.get(`/api/player/audio?url=${encodeURIComponent(nextItem.url)}`);
    if (_standbyMeta !== meta || state.player.current?.url !== curUrl) return;
    const rawSrc = info.streamUrl || info.proxyUrl || "";
    const isHls = rawSrc.includes(".m3u8") || rawSrc.includes("hls_playlist") || rawSrc.includes("/manifest/hls");
    if (!rawSrc || isHls) {
      meta.failed = true;
      return;
    }
    const proxiedSrc = streamProxyUrl(rawSrc);
    meta.info = info;
    const g = _ensureMediaAudioGraph(standbyEl);
    if (g?.deckGain && g.ctx && g.ctx.state !== "closed") {
      try {
        g.deckGain.gain.cancelScheduledValues(g.ctx.currentTime);
        g.deckGain.gain.setValueAtTime(0.0001, g.ctx.currentTime);
      } catch (_) {}
    }
    const onReady = () => {
      if (_standbyMeta === meta) meta.ready = true;
    };
    standbyEl.addEventListener("canplay", onReady, { once: true });
    standbyEl.addEventListener("loadeddata", onReady, { once: true });
    standbyEl.crossOrigin = "anonymous";
    standbyEl.preload = "auto";
    standbyEl.src = proxiedSrc;
    standbyEl.load();
  } catch (_) {
    meta.failed = true;
  }
}

export function standbyStillNext(meta, player) {
  return meta.forUrl === player.current?.url && meta.nextIndex === player.index + 1
    && player.queue[meta.nextIndex] === meta.nextItem && meta.nextItem.url === meta.nextUrl;
}

function _executeDualDeckTransition(activeEl, curUrl, cfSecs, remaining) {
  const meta = _standbyMeta;
  if (!meta || meta.forUrl !== curUrl || !meta.ready || !meta.info || !meta.el) {
    return false;
  }
  if (!standbyStillNext(meta, state.player)) {
    cancelDualDeckTransition();
    return false;
  }
  const standbyEl = meta.el;
  const oldEl = activeEl;
  const activeGraph = _ensureMediaAudioGraph(oldEl);
  const standbyGraph = _ensureMediaAudioGraph(standbyEl);
  if (!activeGraph?.deckGain || !standbyGraph?.deckGain || activeGraph.ctx.state === "closed") {
    return false;
  }

  _standbyMeta = null;
  const isGapless = cfSecs <= 0;
  const fadeDur = isGapless
    ? 0.045
    : Math.max(0.6, Math.min(cfSecs, Math.max(0.6, remaining)));

  const { volume, muted } = _getSavedVolumeState();
  const sliderVal = _linearToSliderVolume(volume);
  standbyEl.muted = muted;
  standbyEl.volume = sliderVal;
  applyPlaybackRateToMedia(standbyEl);

  const ctx = activeGraph.ctx;
  if (ctx.state === "suspended") ctx.resume().catch(() => {});
  const now = ctx.currentTime;

  try {
    activeGraph.deckGain.gain.cancelScheduledValues(now);
    standbyGraph.deckGain.gain.cancelScheduledValues(now);
    if (isGapless) {
      activeGraph.deckGain.gain.setValueAtTime(activeGraph.deckGain.gain.value || 1, now);
      activeGraph.deckGain.gain.linearRampToValueAtTime(0.0001, now + fadeDur);
      standbyGraph.deckGain.gain.setValueAtTime(0.0001, now);
      standbyGraph.deckGain.gain.linearRampToValueAtTime(1, now + fadeDur);
    } else {
      activeGraph.deckGain.gain.setValueCurveAtTime(_buildEqualPowerCurve(false, 32), now, fadeDur);
      standbyGraph.deckGain.gain.setValueCurveAtTime(_buildEqualPowerCurve(true, 32), now, fadeDur);
    }
  } catch (_) {
    standbyGraph.deckGain.gain.value = 1;
    activeGraph.deckGain.gain.value = 0;
  }

  standbyEl.play().catch(() => {});

  // Swap active deck and re-bind music UI listeners to the incoming deck
  _setActiveAudioDeck(standbyEl);
  if (state.player._listenerAbort) {
    state.player._listenerAbort.abort();
  }
  const ac = new AbortController();
  state.player._listenerAbort = ac;
  const sig = { signal: ac.signal };
  standbyEl.addEventListener("ended", () => { _onTrackEnded(); }, sig);
  _setupMusicListeners(sig, standbyEl);

  // Advance queue state, loudness, lyrics, SponsorBlock, artwork & OKLCH theme
  _commitDualDeckTransition(meta.nextIndex, meta.nextItem, meta.info);

  // Let outgoing deck finish its equal-power fade-out cleanly before pausing
  _fadingOutEl = oldEl;
  if (_fadingOutTimer) clearTimeout(_fadingOutTimer);
  _fadingOutTimer = setTimeout(() => {
    _fadingOutTimer = null;
    if (_fadingOutEl === oldEl && _getAudioEl() !== oldEl) {
      try {
        if (state.player.audioVjs && !state.player.audioVjs.isDisposed()
            && (oldEl.id === "webPlayerAudio_html5_api" || oldEl.id === "webPlayerAudio")) {
          state.player.audioVjs.pause();
        } else {
          oldEl.pause();
        }
      } catch (_) {}
      const og = _mediaAudioGraphs.get(oldEl);
      if (og?.deckGain && og.ctx && og.ctx.state !== "closed") {
        try {
          og.deckGain.gain.cancelScheduledValues(og.ctx.currentTime);
          og.deckGain.gain.setValueAtTime(1, og.ctx.currentTime);
        } catch (_) {}
      }
      _fadingOutEl = null;
    }
  }, Math.round(fadeDur * 1000) + 120);

  return true;
}

export function _checkMusicCrossfadeOrGapless(audioEl) {
  if (!audioEl || audioEl.paused || state.player.loading) return;
  if (state.party?.active || state.player.repeat === "one") return;
  if (state.player.index >= state.player.queue.length - 1) return;
  const curUrl = state.player.current?.url || "";
  if (!curUrl || !Number.isFinite(audioEl.duration) || audioEl.duration <= 4) return;

  const cfSecs = Number(state.config?.crossfadeSecs || 0);
  const gapless = getDspState().gaplessEnabled !== false;
  if (cfSecs <= 0 && !gapless) return;

  const remaining = audioEl.duration - audioEl.currentTime;
  const prepWindow = Math.max(cfSecs + 8, 12);
  if (remaining <= prepWindow && remaining > 0.25) {
    _prepareStandbyDeck(audioEl, curUrl);
  }

  if (_crossfadeTriggeredUrl === curUrl) return;
  const triggerAt = cfSecs > 0 ? cfSecs : 0.14;
  if (cfSecs > 0 && audioEl.duration <= cfSecs + 3) return;
  if (remaining > triggerAt) return;

  _crossfadeTriggeredUrl = curUrl;

  // Prefer true Dual-Deck equal-power crossfade / gapless handoff when standby is ready
  if (_executeDualDeckTransition(audioEl, curUrl, cfSecs, remaining)) {
    return;
  }

  // Fallback to single-deck fade when standby couldn't pre-stage (e.g. HLS or slow network)
  if (cfSecs > 0) {
    _crossfadeFadeInPending = true;
    const graph = _mediaAudioGraphs.get(audioEl);
    const fadeDur = Math.max(0.6, Math.min(cfSecs, remaining));
    if (graph && graph.ctx.state === "running") {
      try {
        const now = graph.ctx.currentTime;
        graph.gain.gain.cancelScheduledValues(now);
        graph.gain.gain.setValueAtTime(graph.gain.gain.value, now);
        graph.gain.gain.linearRampToValueAtTime(0.001, now + fadeDur);
      } catch (_) {}
    }
    const nextIndex = state.player.index + 1;
    const nextItem = state.player.queue[nextIndex];
    const pending = {forUrl:curUrl, nextIndex, nextItem, nextUrl:nextItem.url};
    _singleFadeTimer = setTimeout(() => {
      _singleFadeTimer = null;
      if (standbyStillNext(pending, state.player) && !audioEl.paused && !state.party?.active) {
        reportTrackTransition("natural");
        loadWebPlayerItem(nextIndex, { fromNaturalEnd: true });
      } else {
        _crossfadeFadeInPending = false;
        if (graph?.ctx?.state === "running") graph.gain.gain.cancelScheduledValues(graph.ctx.currentTime);
        _applySavedVolumeToMusic();
      }
    }, Math.round(fadeDur * 850));
  }
}

export function _setupMusicListeners(sig, targetAudioEl = null) {
  const audio = targetAudioEl || _getAudioEl() || $("#webPlayerAudio");
  if (!audio) return;

  _applySavedVolumeToMusic();

  const volSlider = $("#musicVolume");
  const volIcon = $("#musicVolIcon");

  if (volSlider) {
    volSlider.addEventListener("input", () => {
      _resumeMusicAudioGraph();
      const s = _clampVolume(parseFloat(volSlider.value), 0);
      const linear = _sliderToLinearVolume(s);
      _saveVolumeState(linear, s === 0);
      _applySavedVolumeToMusic();
    }, sig);
  }
  if (volIcon) {
    volIcon.addEventListener("click", () => {
      _resumeMusicAudioGraph();
      const { volume, muted } = _getSavedVolumeState();
      if (muted || volume === 0) {
        const restoreVol = volume > 0 ? volume : _sliderToLinearVolume(0.7);
        _saveVolumeState(restoreVol, false);
      } else {
        _saveVolumeState(volume, true);
      }
      _applySavedVolumeToMusic();
    }, sig);
  }

  const _syncScrubAria = (wrapEl, curTime, dur) => {
    if (!wrapEl) return;
    const safeDur = Number.isFinite(dur) && dur > 0 ? dur : 0;
    const safeCur = Number.isFinite(curTime) && curTime >= 0 ? curTime : 0;
    const pct = safeDur > 0 ? Math.max(0, Math.min(100, (safeCur / safeDur) * 100)) : 0;
    wrapEl.setAttribute("aria-valuenow", String(Math.round(pct)));
    wrapEl.setAttribute("aria-valuetext", `${_formatTime(safeCur)} de ${_formatTime(safeDur)}`);
  };

  audio.addEventListener("seeking", resetAudioRecoveryProgress, sig);
  audio.addEventListener("pause", resetAudioRecoveryProgress, sig);
  audio.addEventListener("timeupdate", () => {
    const fill = $("#musicProgressFill");
    const cur = $("#musicCurrent");
    const wrapEl = $("#musicProgressWrap");
    if (fill && Number.isFinite(audio.duration) && audio.duration > 0) fill.style.width = `${Math.max(0, Math.min(100, (audio.currentTime / audio.duration) * 100))}%`;
    if (cur) cur.textContent = _formatTime(audio.currentTime);
    _syncScrubAria(wrapEl, audio.currentTime, audio.duration);
    _onMusicTimeProgress(audio.currentTime);
    _maybePrefetchNextItem(audio.currentTime);
    syncLyricsTime(audio.currentTime);
    checkSponsorBlockTime(audio.currentTime, (t) => { audio.currentTime = t; });
    _checkMusicCrossfadeOrGapless(audio);
  }, sig);

  audio.addEventListener("loadstart", () => {
    _crossfadeTriggeredUrl = "";
    _applySavedVolumeToMusic();
  }, sig);

  audio.addEventListener("loadedmetadata", () => {
    _applySavedVolumeToMusic();
    const dur = $("#musicDuration");
    if (dur) dur.textContent = _formatTime(audio.duration);
    _syncScrubAria($("#musicProgressWrap"), audio.currentTime, audio.duration);
    renderSponsorBlockMarkers(audio.duration);
  }, sig);

  audio.addEventListener("waiting", () => {
    if (!audio.paused) {
      _setMusicBuffering(true);
      _armMusicStallWatchdog(() => audio.currentTime, () => audio.paused);
    }
  }, sig);

  audio.addEventListener("stalled", () => {
    if (!audio.paused) {
      _setMusicBuffering(true);
      _armMusicStallWatchdog(() => audio.currentTime, () => audio.paused);
    }
  }, sig);

  audio.addEventListener("playing", () => {
    _resumeMusicAudioGraph();
    _setMusicBuffering(false);
    if (_crossfadeFadeInPending) {
      _crossfadeFadeInPending = false;
      const graph = _mediaAudioGraphs.get(audio);
      const cfSecs = Math.min(3, Math.max(0.8, Number(state.config?.crossfadeSecs || 2)));
      if (graph && graph.ctx.state === "running") {
        const { volume, muted } = _getSavedVolumeState();
        const sliderVal = _linearToSliderVolume(volume);
        const normGain = _getLoudnessGainFactor(undefined, true);
        const target = muted ? 0 : _clampGain(sliderVal * normGain, 0);
        try {
          const now = graph.ctx.currentTime;
          graph.gain.gain.cancelScheduledValues(now);
          graph.gain.gain.setValueAtTime(0.001, now);
          graph.gain.gain.linearRampToValueAtTime(target, now + cfSecs);
        } catch (_) {}
      }
    }
  }, sig);

  audio.addEventListener("canplay", () => {
    _setMusicBuffering(false);
  }, sig);

  audio.addEventListener("play", () => {
    _resumeMusicAudioGraph();
    const btn = $("#musicPlayPause");
    if (btn) {
      btn.innerHTML = PLAYER_ICONS.pause(23);
      btn.title = "Pausar";
      btn.setAttribute("aria-label", "Pausar");
      btn.setAttribute("aria-pressed", "true");
    }
    if (navigator.mediaSession) navigator.mediaSession.playbackState = "playing";
    _onLocalMediaEvent("play");
    notifyMascotSessionEvent("play");
    window.dispatchEvent(new CustomEvent("playzi-mini-sync"));
  }, sig);

  audio.addEventListener("playing", () => {
    _setMusicBuffering(false);
    window.dispatchEvent(new CustomEvent("playzi-mini-sync"));
  }, sig);

  audio.addEventListener("pause", () => {
    _setMusicBuffering(false);
    const btn = $("#musicPlayPause");
    if (btn) {
      btn.innerHTML = PLAYER_ICONS.play(23);
      btn.title = "Reproducir";
      btn.setAttribute("aria-label", "Reproducir");
      btn.setAttribute("aria-pressed", "false");
    }
    if (navigator.mediaSession) navigator.mediaSession.playbackState = "paused";
    _onLocalMediaEvent("pause");
    notifyMascotSessionEvent("pause");
    window.dispatchEvent(new CustomEvent("playzi-mini-sync"));
  }, sig);

  audio.addEventListener("ended", () => {
    _setMusicBuffering(false);
  }, sig);

  audio.addEventListener("seeked", () => {
    _onLocalMediaEvent("seeked");
  }, sig);

  const wrap = $("#musicProgressWrap");
  if (wrap) {
    let scrubbing = false;
    let scrubPointerId = null;
    const seekFromClientX = (clientX) => {
      if (!audio.duration || !Number.isFinite(audio.duration)) return;
      const rect = wrap.getBoundingClientRect();
      if (!rect.width) return;
      const ratio = Math.max(0, Math.min(1, (clientX - rect.left) / rect.width));
      const nextTime = ratio * audio.duration;
      audio.currentTime = nextTime;
      const fill = $("#musicProgressFill");
      if (fill) fill.style.width = `${ratio * 100}%`;
      const cur = $("#musicCurrent");
      if (cur) cur.textContent = _formatTime(nextTime);
      _syncScrubAria(wrap, nextTime, audio.duration);
    };
    wrap.addEventListener("pointerdown", (ev) => {
      if (ev.button !== 0 || !_partyCanSeek()) return;
      if (!audio.duration || !Number.isFinite(audio.duration)) return;
      ev.preventDefault();
      scrubbing = true;
      scrubPointerId = ev.pointerId;
      try { wrap.setPointerCapture(ev.pointerId); } catch (_) {}
      seekFromClientX(ev.clientX);
    }, sig);
    wrap.addEventListener("pointermove", (ev) => {
      if (!scrubbing || ev.pointerId !== scrubPointerId) return;
      seekFromClientX(ev.clientX);
    }, sig);
    const endScrub = (ev) => {
      if (!scrubbing || ev.pointerId !== scrubPointerId) return;
      scrubbing = false;
      try { wrap.releasePointerCapture(ev.pointerId); } catch (_) {}
      scrubPointerId = null;
    };
    wrap.addEventListener("pointerup", endScrub, sig);
    wrap.addEventListener("pointercancel", endScrub, sig);
    wrap.addEventListener("keydown", (ev) => {
      if (!_partyCanSeek() || !audio.duration || !Number.isFinite(audio.duration)) return;
      let nextTime = null;
      if (ev.key === "ArrowLeft") nextTime = Math.max(0, audio.currentTime - 5);
      else if (ev.key === "ArrowRight") nextTime = Math.min(audio.duration, audio.currentTime + 5);
      else if (ev.key === "Home") nextTime = 0;
      else if (ev.key === "End") nextTime = audio.duration;
      if (nextTime === null) return;
      ev.preventDefault();
      audio.currentTime = nextTime;
      const fill = $("#musicProgressFill");
      if (fill) fill.style.width = `${(nextTime / audio.duration) * 100}%`;
      const cur = $("#musicCurrent");
      if (cur) cur.textContent = _formatTime(nextTime);
      _syncScrubAria(wrap, nextTime, audio.duration);
    }, sig);
  }

  const playBtn = $("#musicPlayPause");
  if (playBtn) {
    playBtn.addEventListener("click", () => {
      if (!_partyCanPlayPause()) return;
      if (audio.paused) audio.play().catch(() => {});
      else audio.pause();
    }, sig);
  }
}
