// Pure emotion, personality, dual-EMA dynamics, and spring engine for Playzi Companion.
// Kept DOM-free and zero-allocation per step() so it runs safely in Node tests and 60fps loops.

import { normalizeMood } from "../bridge/contract.js";

const _MOOD_TARGETS = Object.freeze({
  hype: Object.freeze({ smile: 0.42, browY: 0.25, eyeOpen: 1.0, tiltZ: 0, energyBias: 1.15, breathRate: 1.95, arousal: 0.78, valence: 0.65, focus: 0.45 }),
  party: Object.freeze({ smile: 0.65, browY: 0.4, eyeOpen: 1.0, tiltZ: 3.5, energyBias: 1.3, breathRate: 2.1, arousal: 0.92, valence: 0.85, focus: 0.35 }),
  dj: Object.freeze({ smile: 0.28, browY: 0.12, eyeOpen: 0.96, tiltZ: -2.5, energyBias: 1.2, breathRate: 1.85, arousal: 0.72, valence: 0.45, focus: 0.58 }),
  chill: Object.freeze({ smile: 0.22, browY: -0.06, eyeOpen: 0.84, tiltZ: 2.0, energyBias: 0.72, breathRate: 1.18, arousal: 0.3, valence: 0.48, focus: 0.42 }),
  focus: Object.freeze({ smile: 0.04, browY: 0.08, eyeOpen: 0.96, tiltZ: -1.2, energyBias: 0.68, breathRate: 1.28, arousal: 0.45, valence: 0.12, focus: 0.88 }),
  idle: Object.freeze({ smile: 0.12, browY: 0.02, eyeOpen: 0.95, tiltZ: 0, energyBias: 0.85, breathRate: 1.35, arousal: 0.34, valence: 0.22, focus: 0.45 }),
  sleep: Object.freeze({ smile: 0.1, browY: -0.22, eyeOpen: 0.48, tiltZ: 5.0, energyBias: 0.45, breathRate: 0.95, arousal: 0.12, valence: 0.2, focus: 0.2 }),
  loading: Object.freeze({ smile: 0.0, browY: 0.18, eyeOpen: 0.92, tiltZ: 7.5, energyBias: 0.65, breathRate: 1.25, arousal: 0.42, valence: 0.05, focus: 0.75 }),
  confused: Object.freeze({ smile: -0.05, browY: -0.08, eyeOpen: 0.88, tiltZ: -4.5, energyBias: 0.55, breathRate: 1.2, arousal: 0.32, valence: -0.08, focus: 0.5 }),
});

export const PERSONALITY_PRESETS = Object.freeze({
  auto: Object.freeze({
    id: "auto",
    energyBiasScale: 1.0,
    headAmpScale: 1.0,
    breathScale: 1.0,
    smileOffset: 0.0,
    browScale: 1.0,
    tiltScale: 1.0,
    dropScale: 1.0,
    saccadeScale: 1.0,
    arousalOffset: 0.0,
    valenceOffset: 0.0,
    focusOffset: 0.0,
    affinityOffset: 0.0,
  }),
  dj: Object.freeze({
    id: "dj",
    energyBiasScale: 1.22,
    headAmpScale: 1.18,
    breathScale: 1.12,
    smileOffset: 0.08,
    browScale: 1.12,
    tiltScale: 1.15,
    dropScale: 1.25,
    saccadeScale: 0.9,
    arousalOffset: 0.18,
    valenceOffset: 0.12,
    focusOffset: 0.05,
    affinityOffset: 0.05,
  }),
  chill: Object.freeze({
    id: "chill",
    energyBiasScale: 0.76,
    headAmpScale: 0.78,
    breathScale: 0.82,
    smileOffset: 0.05,
    browScale: 0.8,
    tiltScale: 0.85,
    dropScale: 0.7,
    saccadeScale: 1.25,
    arousalOffset: -0.22,
    valenceOffset: 0.15,
    focusOffset: 0.08,
    affinityOffset: 0.12,
  }),
  playful: Object.freeze({
    id: "playful",
    energyBiasScale: 1.14,
    headAmpScale: 1.15,
    breathScale: 1.08,
    smileOffset: 0.18,
    browScale: 1.28,
    tiltScale: 1.32,
    dropScale: 1.15,
    saccadeScale: 0.72,
    arousalOffset: 0.14,
    valenceOffset: 0.24,
    focusOffset: -0.06,
    affinityOffset: 0.18,
  }),
  focus: Object.freeze({
    id: "focus",
    energyBiasScale: 0.68,
    headAmpScale: 0.66,
    breathScale: 0.88,
    smileOffset: -0.04,
    browScale: 0.72,
    tiltScale: 0.6,
    dropScale: 0.55,
    saccadeScale: 1.35,
    arousalOffset: -0.18,
    valenceOffset: -0.02,
    focusOffset: 0.32,
    affinityOffset: 0.0,
  }),
});

export function normalizePersonalityPreset(id) {
  if (typeof id !== "string") return "auto";
  const key = id.trim().toLowerCase();
  return Object.prototype.hasOwnProperty.call(PERSONALITY_PRESETS, key) ? key : "auto";
}

function _clamp(v, lo, hi) {
  if (!Number.isFinite(v)) return lo;
  return v < lo ? lo : (v > hi ? hi : v);
}

function _clamp01(v) {
  if (!Number.isFinite(v)) return 0;
  return v < 0 ? 0 : (v > 1 ? 1 : v);
}

function _finiteOr(v, fallback) {
  return Number.isFinite(v) ? v : fallback;
}

/**
 * Advances a pre-allocated 1D damped spring `{ value, vel }` in place.
 */
export function stepSpring(spring, target, stiffness, damping, dt) {
  if (!spring) return 0;
  const safeDt = Number.isFinite(dt) && dt > 0 ? (dt > 0.08 ? 0.08 : dt) : 0;
  const cur = _finiteOr(spring.value, 0);
  if (safeDt <= 0) return cur;
  const vel = _finiteOr(spring.vel, 0);
  const tgt = _finiteOr(target, 0);
  const nextVel = (vel + (tgt - cur) * stiffness * safeDt) * Math.exp(-damping * safeDt);
  const nextVal = cur + nextVel * safeDt;
  spring.vel = Number.isFinite(nextVel) ? nextVel : 0;
  spring.value = Number.isFinite(nextVal) ? nextVal : tgt;
  return spring.value;
}

/**
 * Stateful, zero-allocation-per-step companion emotion engine.
 * Combines 4D affect smoothing, dual-EMA drop/bridge detection, behavior cues,
 * personality presets, organic idle saccades, and assistant lip cadence.
 */
export class MascotEmotionEngine {
  constructor() {
    this._arousal = 0.35;
    this._valence = 0.2;
    this._dominance = 0.5;
    this._focus = 0.5;
    this._affinity = 0.35;

    this._affectImpulse = {
      valence: 0,
      arousal: 0,
      dominance: 0,
      left: 0,
      total: 1,
    };

    this._fastEnergy = 0;
    this._slowEnergy = 0;

    this._saccadeTimer = 1.6 + Math.random() * 2.6;
    this._saccadeTargetX = 0;
    this._saccadeTargetY = 0;
    this._saccadeX = 0;
    this._saccadeY = 0;

    this._speakPhase = 0;
    this._idleSeconds = 0;

    this._out = {
      smile: 0,
      browLY: 0,
      browRY: 0,
      browAngle: 0,
      eyeOpen: 1,
      tiltZ: 0,
      energyBias: 1,
      breathRate: 1.35,
      cheek: 0,
      headAmp: 1,
      dropBoost: 0,
      calmBridge: 0,
      saccadeX: 0,
      saccadeY: 0,
      assistantLip: 0,
      gazeShiftBlink: false,
      arousal: this._arousal,
      valence: this._valence,
      dominance: this._dominance,
      affinity: this._affinity,
      focus: this._focus,
      idleDeepThrottle: false,
    };
  }

  applyAffectImpulse({ valence = 0, arousal = 0, dominance = 0, durationSecs = 2.8 } = {}) {
    const safeDur = Math.max(0.4, Math.min(8.0, Number(durationSecs) || 2.8));
    this._affectImpulse.valence = _clamp(Number(valence) || 0, -1, 1);
    this._affectImpulse.arousal = _clamp(Number(arousal) || 0, -1, 1);
    this._affectImpulse.dominance = _clamp(Number(dominance) || 0, -1, 1);
    this._affectImpulse.left = safeDur;
    this._affectImpulse.total = safeDur;
  }

  reset() {
    this._arousal = 0.35;
    this._valence = 0.2;
    this._dominance = 0.5;
    this._focus = 0.5;
    this._affinity = 0.35;
    this._affectImpulse.valence = 0;
    this._affectImpulse.arousal = 0;
    this._affectImpulse.dominance = 0;
    this._affectImpulse.left = 0;
    this._affectImpulse.total = 1;
    this._fastEnergy = 0;
    this._slowEnergy = 0;
    this._saccadeTimer = 1.6 + Math.random() * 2.6;
    this._saccadeTargetX = 0;
    this._saccadeTargetY = 0;
    this._saccadeX = 0;
    this._saccadeY = 0;
    this._speakPhase = 0;
    this._idleSeconds = 0;

    const o = this._out;
    o.smile = 0;
    o.browLY = 0;
    o.browRY = 0;
    o.browAngle = 0;
    o.eyeOpen = 1;
    o.tiltZ = 0;
    o.energyBias = 1;
    o.breathRate = 1.35;
    o.cheek = 0;
    o.headAmp = 1;
    o.dropBoost = 0;
    o.calmBridge = 0;
    o.saccadeX = 0;
    o.saccadeY = 0;
    o.assistantLip = 0;
    o.gazeShiftBlink = false;
    o.arousal = this._arousal;
    o.valence = this._valence;
    o.dominance = this._dominance;
    o.affinity = this._affinity;
    o.focus = this._focus;
    o.idleDeepThrottle = false;
    return o;
  }

  step(dt, input) {
    const safeDt = Number.isFinite(dt) && dt > 0 ? (dt > 0.25 ? 0.25 : dt) : 1 / 60;
    const o = this._out;

    const presetKey = normalizePersonalityPreset(input ? input.preset : "auto");
    const preset = PERSONALITY_PRESETS[presetKey];
    const moodKey = normalizeMood(input?.mood, "idle");
    const mood = Object.prototype.hasOwnProperty.call(_MOOD_TARGETS, moodKey)
      ? _MOOD_TARGETS[moodKey]
      : _MOOD_TARGETS.idle;

    const isPlaying = Boolean(input && input.isPlaying);
    const pointerActive = Boolean(input && input.pointerActive);
    const reactionActive = Boolean(input && input.reactionActive);
    const rawEnergy = isPlaying ? _clamp01(Number(input ? input.energy : 0)) : 0;

    const b = input && input.behavior && typeof input.behavior === "object" ? input.behavior : null;
    const skipStreak = b ? Math.max(0, Math.floor(_finiteOr(Number(b.skipStreak), 0))) : 0;
    const replayCount = b ? Math.max(0, Math.floor(_finiteOr(Number(b.replayCount), 0))) : 0;
    const favoriteBoost = b ? _clamp01(Number(b.favoriteBoost)) : 0;
    const sessionMinutes = b ? Math.max(0, _finiteOr(Number(b.sessionMinutes), 0)) : 0;
    const audioOnly = b ? b.audioOnly !== false : true;
    const hourRaw = b ? Math.floor(_finiteOr(Number(b.hourOfDay), 12)) : 12;
    const hourOfDay = ((hourRaw % 24) + 24) % 24;
    const assistantState = b && typeof b.assistantState === "string" ? b.assistantState : "idle";

    // Dual-EMA audio dynamics: τ ≈ 2.2s (fast) vs τ ≈ 14s (slow)
    const fastAlpha = 1 - Math.exp(-safeDt / 2.2);
    const slowAlpha = 1 - Math.exp(-safeDt / 14.0);
    this._fastEnergy += (rawEnergy - this._fastEnergy) * fastAlpha;
    this._slowEnergy += (rawEnergy - this._slowEnergy) * slowAlpha;

    let dropTarget = 0;
    if (isPlaying && this._fastEnergy > this._slowEnergy * 1.32 && this._fastEnergy > 0.28) {
      dropTarget = _clamp01(((this._fastEnergy - this._slowEnergy * 1.32) / 0.35) * preset.dropScale);
    }
    let bridgeTarget = 0;
    if (isPlaying && this._fastEnergy < this._slowEnergy * 0.68 && this._slowEnergy > 0.18) {
      bridgeTarget = _clamp01((this._slowEnergy * 0.68 - this._fastEnergy) / 0.25);
    }

    // Behavior signals
    const skipFactor = skipStreak >= 3 ? _clamp01(0.65 + (skipStreak - 3) * 0.15) : 0;
    const replayBoost = _clamp01(replayCount * 0.22);
    const affinitySignal = _clamp01(favoriteBoost + replayBoost);
    const discreetVideo = b?.playbackStyle ? b.playbackStyle !== "music" && b.playbackStyle !== "soft" : !audioOnly;
    const isNightFatigue = (hourOfDay >= 23 || hourOfDay < 5) && sessionMinutes >= 45;
    const fatigueFactor = isNightFatigue ? _clamp01(0.45 + (sessionMinutes - 45) / 90) : 0;

    const isListening = assistantState === "listening";
    const isThinking = assistantState === "thinking";
    const isSpeaking = assistantState === "speaking";

    // Decaying VAD impulse from complex emotions (molroo-hyori style)
    let impScale = 0;
    if (this._affectImpulse.left > 0) {
      this._affectImpulse.left = Math.max(0, this._affectImpulse.left - safeDt);
      impScale = Math.pow(this._affectImpulse.left / Math.max(0.001, this._affectImpulse.total), 0.75);
    }
    const impV = this._affectImpulse.valence * impScale;
    const impA = this._affectImpulse.arousal * impScale;
    const impD = this._affectImpulse.dominance * impScale;

    // Long time constants (1.5s – 6s) for smooth 4D emotional state
    const arousalTarget = _clamp01(
      mood.arousal +
        preset.arousalOffset +
        this._fastEnergy * 0.25 +
        dropTarget * 0.25 -
        bridgeTarget * 0.18 -
        fatigueFactor * 0.2 +
        impA * 0.45,
    );
    const valenceTarget = _clamp(
      mood.valence +
        preset.valenceOffset +
        affinitySignal * 0.25 +
        dropTarget * 0.12 +
        bridgeTarget * 0.08 -
        skipFactor * 0.28 +
        impV * 0.55,
      -1,
      1,
    );
    const dominanceTarget = _clamp(
      0.5 + (isSpeaking ? 0.08 : 0) + (dropTarget * 0.12) - (fatigueFactor * 0.18) + impD * 0.7,
      -1,
      1,
    );
    const focusTarget = _clamp01(
      mood.focus +
        preset.focusOffset +
        (discreetVideo ? 0.18 : 0) +
        (isListening ? 0.35 : isThinking ? 0.3 : isSpeaking ? 0.25 : 0) +
        bridgeTarget * 0.12,
    );
    const affinityTarget = _clamp01(
      0.32 + preset.affinityOffset + affinitySignal * 0.58 + (isSpeaking ? 0.12 : 0),
    );

    this._arousal += (arousalTarget - this._arousal) * (1 - Math.exp(-safeDt / 2.0));
    this._valence += (valenceTarget - this._valence) * (1 - Math.exp(-safeDt / 3.0));
    this._dominance += (dominanceTarget - this._dominance) * (1 - Math.exp(-safeDt / 2.4));
    this._focus += (focusTarget - this._focus) * (1 - Math.exp(-safeDt / 2.5));
    this._affinity += (affinityTarget - this._affinity) * (1 - Math.exp(-safeDt / 4.2));

    // Facial & motion channel targets
    const smileTarget = _clamp(
      mood.smile +
        preset.smileOffset +
        (this._valence - mood.valence) * 0.32 +
        affinitySignal * 0.28 +
        dropTarget * 0.22 +
        (isSpeaking ? 0.14 : 0) -
        skipFactor * 0.16,
      -0.45,
      1.0,
    );

    const baseBrow = mood.browY * preset.browScale + dropTarget * 0.22 - fatigueFactor * 0.12;
    const browLYTarget = _clamp(
      baseBrow + skipFactor * 0.28 + (isListening ? 0.14 : isThinking ? 0.2 : 0),
      -1,
      1,
    );
    const browRYTarget = _clamp(
      baseBrow - skipFactor * 0.14 + (isListening ? 0.14 : isThinking ? -0.12 : 0),
      -1,
      1,
    );
    const browAngleTarget = _clamp(
      skipFactor * 0.22 + (isThinking ? 0.16 : isListening ? 0.08 : 0) + dropTarget * 0.1 - bridgeTarget * 0.08,
      -0.8,
      0.8,
    );

    const eyeOpenTarget = _clamp(
      mood.eyeOpen -
        fatigueFactor * 0.22 +
        (isListening ? 0.06 : 0) +
        dropTarget * 0.06 -
        bridgeTarget * 0.06,
      0.25,
      1.0,
    );

    const tiltZTarget = _clamp(
      mood.tiltZ * preset.tiltScale +
        skipFactor * 6.5 +
        (isThinking ? 6.5 : 0) -
        (isListening ? mood.tiltZ * 0.4 : 0),
      -18,
      18,
    );

    const energyBiasTarget = _clamp(
      mood.energyBias * preset.energyBiasScale + dropTarget * 0.28 - bridgeTarget * 0.2 - fatigueFactor * 0.15,
      0.3,
      1.8,
    );
    const breathRateTarget = _clamp(
      mood.breathRate * preset.breathScale + dropTarget * 0.25 - bridgeTarget * 0.22 - fatigueFactor * 0.24
        + (impA > 0 && impD < 0 ? impA * 0.55 : 0),
      0.65,
      2.6,
    );
    const cheekTarget = _clamp01(
      (moodKey === "party" ? 0.25 : 0) + affinitySignal * 0.36 + dropTarget * 0.22 + (this._affinity > 0.65 ? (this._affinity - 0.65) * 0.4 : 0),
    );
    const headAmpTarget = _clamp(
      preset.headAmpScale * (discreetVideo ? 0.6 : 1.0) * (isListening ? 0.85 : 1.0) * (1 + dropTarget * 0.22 - bridgeTarget * 0.16),
      0.35,
      1.5,
    );

    // Organic idle saccades (retarget every 1.6s – 4.2s when pointer is idle)
    let gazeShiftBlink = false;
    if (!pointerActive) {
      if (isThinking) {
        this._saccadeTargetX = 0.48;
        this._saccadeTargetY = -0.24;
      } else {
        this._saccadeTimer -= safeDt;
        if (this._saccadeTimer <= 0) {
          this._saccadeTimer = (1.6 + Math.random() * 2.6) * preset.saccadeScale;
          const nextX = (Math.random() * 2 - 1) * 0.52;
          const nextY = (Math.random() * 2 - 1) * 0.34;
          const dx = nextX - this._saccadeTargetX;
          const dy = nextY - this._saccadeTargetY;
          if (Math.sqrt(dx * dx + dy * dy) > 0.42) {
            gazeShiftBlink = true;
          }
          this._saccadeTargetX = nextX;
          this._saccadeTargetY = nextY;
        }
      }
      const sacLerp = 1 - Math.exp(-safeDt * 15);
      this._saccadeX += (this._saccadeTargetX - this._saccadeX) * sacLerp;
      this._saccadeY += (this._saccadeTargetY - this._saccadeY) * sacLerp;
    } else {
      const decay = 1 - Math.exp(-safeDt * 12);
      this._saccadeX += (0 - this._saccadeX) * decay;
      this._saccadeY += (0 - this._saccadeY) * decay;
    }

    // Assistant speaking lip cadence (0..0.75)
    let assistantLip = 0;
    if (isSpeaking) {
      this._speakPhase += safeDt * 11.5;
      const wave = 0.4 + 0.25 * Math.sin(this._speakPhase) + 0.1 * Math.sin(this._speakPhase * 2.3 + 0.6);
      assistantLip = _clamp(wave, 0, 0.75);
    } else {
      this._speakPhase = 0;
    }

    // Idle deep-throttle tracking (>5s truly idle)
    if (!isPlaying && !reactionActive && !pointerActive && assistantState === "idle") {
      this._idleSeconds += safeDt;
    } else {
      this._idleSeconds = 0;
    }

    // Smoothly blend output channels into pre-allocated `this._out`
    const kFace = 1 - Math.exp(-safeDt * 4.5);
    const kDyn = 1 - Math.exp(-safeDt * 5.0);
    o.smile = _clamp(o.smile + (smileTarget - o.smile) * kFace, -0.45, 1.0);
    o.browLY = _clamp(o.browLY + (browLYTarget - o.browLY) * kFace, -1, 1);
    o.browRY = _clamp(o.browRY + (browRYTarget - o.browRY) * kFace, -1, 1);
    o.browAngle = _clamp(o.browAngle + (browAngleTarget - o.browAngle) * kFace, -0.8, 0.8);
    o.eyeOpen = _clamp(o.eyeOpen + (eyeOpenTarget - o.eyeOpen) * kFace, 0.25, 1.0);
    o.tiltZ = _clamp(o.tiltZ + (tiltZTarget - o.tiltZ) * kFace, -18, 18);
    o.energyBias = _clamp(o.energyBias + (energyBiasTarget - o.energyBias) * kFace, 0.3, 1.8);
    o.breathRate = _clamp(o.breathRate + (breathRateTarget - o.breathRate) * kFace, 0.65, 2.6);
    o.cheek = _clamp01(o.cheek + (cheekTarget - o.cheek) * kFace);
    o.headAmp = _clamp(o.headAmp + (headAmpTarget - o.headAmp) * kFace, 0.35, 1.5);
    o.dropBoost = _clamp01(o.dropBoost + (dropTarget - o.dropBoost) * kDyn);
    o.calmBridge = _clamp01(o.calmBridge + (bridgeTarget - o.calmBridge) * kDyn);
    o.saccadeX = _clamp(this._saccadeX, -1, 1);
    o.saccadeY = _clamp(this._saccadeY, -1, 1);
    o.assistantLip = assistantLip;
    o.gazeShiftBlink = gazeShiftBlink;
    o.arousal = _clamp01(this._arousal);
    o.valence = _clamp(this._valence, -1, 1);
    o.dominance = _clamp(this._dominance, -1, 1);
    o.affinity = _clamp01(this._affinity);
    o.focus = _clamp01(this._focus);
    o.idleDeepThrottle = this._idleSeconds > 5;

    return o;
  }
}
