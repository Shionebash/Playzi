import { state } from "../state.js";

const _DSP_STORAGE_KEY = "playzi-dsp-v1";

export const SPEED_PRESETS = {
  normal:    { label: "Normal",          rate: 1.0,  preservesPitch: true,  reverbWet: 0.0  },
  slowed:    { label: "Slowed + Reverb", rate: 0.85, preservesPitch: false, reverbWet: 0.35 },
  nightcore: { label: "Nightcore",       rate: 1.25, preservesPitch: false, reverbWet: 0.08 },
};

const _activeDspChains = new Set();
const _impulseCache = new WeakMap();

let _skipSilenceTimer = null;
let _skipSilenceActive = false;
let _silenceStartedAt = 0;
let _skipSilenceProvider = null;

function _clamp(v, min, max, fallback) {
  const n = Number(v);
  if (!Number.isFinite(n)) return fallback;
  return Math.max(min, Math.min(max, n));
}

function _loadDspState() {
  try {
    const raw = localStorage.getItem(_DSP_STORAGE_KEY);
    if (raw) {
      const p = JSON.parse(raw);
      return {
        karaokeEnabled: Boolean(p.karaokeEnabled),
        karaokeStrength: _clamp(p.karaokeStrength, 0, 1, 1.0),
        playbackRate: _clamp(p.playbackRate, 0.6, 1.5, 1.0),
        preservesPitch: p.preservesPitch !== false,
        reverbWet: _clamp(p.reverbWet, 0, 0.6, 0.0),
        speedPreset: typeof p.speedPreset === "string" ? p.speedPreset : "normal",
        skipSilence: Boolean(p.skipSilence),
        gaplessEnabled: p.gaplessEnabled !== false,
      };
    }
  } catch (_) {}
  return {
    karaokeEnabled: false,
    karaokeStrength: 1.0,
    playbackRate: 1.0,
    preservesPitch: true,
    reverbWet: 0.0,
    speedPreset: "normal",
    skipSilence: false,
    gaplessEnabled: true,
  };
}

const _dsp = _loadDspState();

function _saveDspState() {
  try {
    localStorage.setItem(_DSP_STORAGE_KEY, JSON.stringify(_dsp));
  } catch (_) {}
}

export function getDspState() {
  return { ..._dsp, skipSilenceActive: _skipSilenceActive };
}

export function isDspActive() {
  return Boolean(
    _dsp.karaokeEnabled
    || _dsp.reverbWet > 0.005
    || Math.abs(_dsp.playbackRate - 1.0) > 0.005
    || !_dsp.preservesPitch
    || _dsp.skipSilence
  );
}

/**
 * Generates a procedural stereo reverb impulse response (no external audio assets).
 * Uses exponentially decaying noise with gentle high-frequency damping.
 */
function _getOrCreateImpulseBuffer(ctx, durationSec = 1.9, decay = 2.6) {
  if (_impulseCache.has(ctx)) return _impulseCache.get(ctx);
  const sampleRate = ctx.sampleRate || 48000;
  const length = Math.max(1, Math.floor(sampleRate * durationSec));
  const buffer = ctx.createBuffer(2, length, sampleRate);
  for (let ch = 0; ch < 2; ch++) {
    const data = buffer.getChannelData(ch);
    let lp = 0;
    for (let i = 0; i < length; i++) {
      const t = i / length;
      const env = Math.pow(1 - t, decay);
      const white = Math.random() * 2 - 1;
      // Progressive high-frequency damping as the tail decays
      const alpha = 0.25 + (1 - t) * 0.55;
      lp = lp + alpha * (white - lp);
      data[i] = lp * env * 0.65;
    }
  }
  _impulseCache.set(ctx, buffer);
  return buffer;
}

/**
 * Creates a click-free modular DSP chain for a Web Audio context:
 * - Pre-EQ stage: Karaoke Mid/Side vocal cancel (L - R with <180Hz bass preservation)
 * - Post-EQ stage: Procedural Stereo Reverb (ConvolverNode, lazy-allocated)
 */
export function createDspChain(ctx) {
  // --- Stage 1: Karaoke Mid/Side (Pre-EQ) ---
  const karaokeIn = ctx.createGain();
  const karaokeOut = ctx.createGain();

  const karaokeDry = ctx.createGain();
  const karaokeBassLp = ctx.createBiquadFilter();
  karaokeBassLp.type = "lowpass";
  karaokeBassLp.frequency.value = 180;
  karaokeBassLp.Q.value = 0.707;
  const karaokeBassGain = ctx.createGain();

  const splitter = ctx.createChannelSplitter(2);
  const invertR = ctx.createGain();
  invertR.gain.value = -1;
  const midSideSum = ctx.createGain();
  const karaokeSideHp = ctx.createBiquadFilter();
  karaokeSideHp.type = "highpass";
  karaokeSideHp.frequency.value = 160;
  karaokeSideHp.Q.value = 0.707;

  // Dry path
  karaokeIn.connect(karaokeDry);
  karaokeDry.connect(karaokeOut);

  // Wet path: preserve <180Hz bass + L - R side signal above 160Hz
  karaokeIn.connect(karaokeBassLp);
  karaokeBassLp.connect(karaokeBassGain);
  karaokeBassGain.connect(karaokeOut);

  karaokeIn.connect(splitter);
  splitter.connect(midSideSum, 0);
  splitter.connect(invertR, 1);
  invertR.connect(midSideSum);
  midSideSum.connect(karaokeSideHp);
  karaokeSideHp.connect(karaokeOut);

  // --- Stage 2: Procedural Stereo Reverb (Post-EQ) ---
  const reverbIn = ctx.createGain();
  const reverbOut = ctx.createGain();
  const reverbDry = ctx.createGain();
  const reverbWet = ctx.createGain();
  let convolver = null;

  reverbIn.connect(reverbDry);
  reverbDry.connect(reverbOut);

  const ensureConvolver = () => {
    if (convolver || typeof ctx.createConvolver !== "function") return;
    try {
      convolver = ctx.createConvolver();
      convolver.normalize = true;
      convolver.buffer = _getOrCreateImpulseBuffer(ctx);
      reverbIn.connect(convolver);
      convolver.connect(reverbWet);
      reverbWet.connect(reverbOut);
    } catch (_) {
      convolver = null;
    }
  };

  const apply = (immediate = false) => {
    if (!ctx || ctx.state === "closed") return;
    const now = ctx.currentTime;
    const kMix = _dsp.karaokeEnabled ? _clamp(_dsp.karaokeStrength, 0, 1, 1) : 0;
    const rWet = _clamp(_dsp.reverbWet, 0, 0.6, 0);
    if (rWet > 0.005) ensureConvolver();

    const setParam = (param, val) => {
      try {
        if (immediate || ctx.state !== "running") {
          param.setValueAtTime(val, now);
        } else {
          param.setTargetAtTime(val, now, 0.025);
        }
      } catch (_) {
        param.value = val;
      }
    };

    setParam(karaokeDry.gain, 1 - kMix);
    setParam(karaokeBassGain.gain, kMix);
    setParam(midSideSum.gain, kMix * 0.88);

    setParam(reverbDry.gain, 1 - rWet * 0.42);
    setParam(reverbWet.gain, convolver ? rWet : 0);
  };

  apply(true);

  const entry = { ctx, karaokeIn, karaokeOut, reverbIn, reverbOut, apply };
  _activeDspChains.add(entry);
  return entry;
}

export function applyPlaybackRateToMedia(mediaEl) {
  if (!mediaEl) return;
  const partyActive = Boolean(state.party?.active);
  const rate = partyActive
    ? 1.0
    : (_skipSilenceActive ? 3.0 : _dsp.playbackRate);
  const preserve = partyActive
    ? true
    : (_skipSilenceActive ? true : _dsp.preservesPitch);

  try {
    if ("preservesPitch" in mediaEl) mediaEl.preservesPitch = preserve;
    if ("mozPreservesPitch" in mediaEl) mediaEl.mozPreservesPitch = preserve;
    if ("webkitPreservesPitch" in mediaEl) mediaEl.webkitPreservesPitch = preserve;
    if (Math.abs((mediaEl.playbackRate || 1) - rate) > 0.001) {
      mediaEl.playbackRate = rate;
    }
  } catch (_) {}
}

export function applyDspToAllGraphs(mediaElements = []) {
  for (const entry of _activeDspChains) {
    if (!entry.ctx || entry.ctx.state === "closed") {
      _activeDspChains.delete(entry);
      continue;
    }
    entry.apply(false);
  }
  for (const el of mediaElements) {
    applyPlaybackRateToMedia(el);
  }
  window.dispatchEvent(new CustomEvent("playzi-dsp-change", { detail: getDspState() }));
}

export function setKaraokeEnabled(enabled, mediaElements = []) {
  _dsp.karaokeEnabled = Boolean(enabled);
  _saveDspState();
  applyDspToAllGraphs(mediaElements);
}

export function setKaraokeStrength(strength, mediaElements = []) {
  _dsp.karaokeStrength = _clamp(strength, 0, 1, 1);
  if (_dsp.karaokeStrength > 0.01 && !_dsp.karaokeEnabled) {
    _dsp.karaokeEnabled = true;
  }
  _saveDspState();
  applyDspToAllGraphs(mediaElements);
}

export function setPlaybackRate(rate, mediaElements = []) {
  _dsp.playbackRate = Math.round(_clamp(rate, 0.6, 1.5, 1.0) * 100) / 100;
  _dsp.speedPreset = "custom";
  _saveDspState();
  applyDspToAllGraphs(mediaElements);
}

export function setPreservesPitch(enabled, mediaElements = []) {
  _dsp.preservesPitch = Boolean(enabled);
  _dsp.speedPreset = "custom";
  _saveDspState();
  applyDspToAllGraphs(mediaElements);
}

export function setReverbWet(wet, mediaElements = []) {
  _dsp.reverbWet = Math.round(_clamp(wet, 0, 0.6, 0) * 100) / 100;
  _dsp.speedPreset = "custom";
  _saveDspState();
  applyDspToAllGraphs(mediaElements);
}

export function setSpeedPreset(presetKey, mediaElements = []) {
  const preset = SPEED_PRESETS[presetKey];
  if (!preset) return;
  _dsp.speedPreset = presetKey;
  _dsp.playbackRate = preset.rate;
  _dsp.preservesPitch = preset.preservesPitch;
  _dsp.reverbWet = preset.reverbWet;
  _saveDspState();
  applyDspToAllGraphs(mediaElements);
}

export function setSkipSilenceEnabled(enabled, mediaElements = []) {
  _dsp.skipSilence = Boolean(enabled);
  if (!_dsp.skipSilence) {
    _skipSilenceActive = false;
    _silenceStartedAt = 0;
  }
  _saveDspState();
  applyDspToAllGraphs(mediaElements);
}

export function setGaplessEnabled(enabled) {
  _dsp.gaplessEnabled = Boolean(enabled);
  _saveDspState();
}

export function resetDsp(mediaElements = []) {
  _dsp.karaokeEnabled = false;
  _dsp.karaokeStrength = 1.0;
  _dsp.playbackRate = 1.0;
  _dsp.preservesPitch = true;
  _dsp.reverbWet = 0.0;
  _dsp.speedPreset = "normal";
  _dsp.skipSilence = false;
  _skipSilenceActive = false;
  _silenceStartedAt = 0;
  _saveDspState();
  applyDspToAllGraphs(mediaElements);
}

function _computeRmsDb(analyser, timeBins) {
  if (!analyser || !timeBins) return 0;
  analyser.getByteTimeDomainData(timeBins);
  let sumSq = 0;
  for (let i = 0; i < timeBins.length; i++) {
    const sample = (timeBins[i] - 128) / 128;
    sumSq += sample * sample;
  }
  const rms = Math.sqrt(sumSq / timeBins.length);
  if (rms <= 1e-6) return -120;
  return 20 * Math.log10(rms);
}

export function startSkipSilenceMonitor(providerFn) {
  _skipSilenceProvider = providerFn;
  if (_skipSilenceTimer) return;
  _skipSilenceTimer = setInterval(() => {
    if (typeof _skipSilenceProvider !== "function") return;
    const { mediaEl, graph } = _skipSilenceProvider() || {};
    if (!mediaEl) return;

    const canRun = Boolean(
      _dsp.skipSilence
      && !state.party?.active
      && !state.player.loading
      && !mediaEl.paused
      && !mediaEl.ended
      && graph?.analyser
      && graph.timeBins
      && graph.ctx?.state === "running"
    );

    if (!canRun) {
      if (_skipSilenceActive) {
        _skipSilenceActive = false;
        _silenceStartedAt = 0;
        applyPlaybackRateToMedia(mediaEl);
      }
      return;
    }

    // Avoid speeding past the very end of the track where crossfade/gapless triggers
    const remaining = Number.isFinite(mediaEl.duration) ? (mediaEl.duration - mediaEl.currentTime) : 99;
    if (remaining <= 1.8) {
      if (_skipSilenceActive) {
        _skipSilenceActive = false;
        _silenceStartedAt = 0;
        applyPlaybackRateToMedia(mediaEl);
      }
      return;
    }

    const rmsDb = _computeRmsDb(graph.analyser, graph.timeBins);
    const now = performance.now();

    if (!_skipSilenceActive) {
      if (rmsDb < -45) {
        if (!_silenceStartedAt) _silenceStartedAt = now;
        if (now - _silenceStartedAt >= 1200) {
          _skipSilenceActive = true;
          applyPlaybackRateToMedia(mediaEl);
        }
      } else {
        _silenceStartedAt = 0;
      }
    } else if (rmsDb > -38) {
      _skipSilenceActive = false;
      _silenceStartedAt = 0;
      applyPlaybackRateToMedia(mediaEl);
    }
  }, 120);
}

export function stopSkipSilenceMonitor() {
  if (_skipSilenceTimer) {
    clearInterval(_skipSilenceTimer);
    _skipSilenceTimer = null;
  }
  _skipSilenceActive = false;
  _silenceStartedAt = 0;
}
