// Pure ESM additive keyframe micro-acting runner inspired by CraftedEgg/live2d-performance.
// Guarantees zero-start / zero-end tracks, closed-form per-channel slew limits,
// anti-fatigue variant selection, and beat-scaled pacing. Zero DOM dependencies.

export const ADDITIVE_CHANNELS = Object.freeze([
  "headX",
  "headY",
  "headZ",
  "bodyX",
  "bodyZ",
  "browLY",
  "browRY",
  "browLAngle",
  "browRAngle",
  "eyeBallX",
  "eyeBallY",
  "eyeOpen",
  "smile",
]);

export const MAX_SLEW_PER_SEC = Object.freeze({
  headX: 55,
  headY: 45,
  headZ: 42,
  bodyX: 28,
  bodyZ: 22,
  browLY: 3.5,
  browRY: 3.5,
  browLAngle: 3.5,
  browRAngle: 3.5,
  eyeBallX: 4.5,
  eyeBallY: 4.5,
  eyeOpen: 3.5,
  smile: 3.0,
});

// Normalized keyframes { t in [0, 1], v } with mandatory zero start and zero end.
const _MICRO_ACTING_VARIANTS = Object.freeze({
  awkward: Object.freeze([
    Object.freeze({
      id: "awkward_glance_left",
      tracks: Object.freeze({
        headZ: [{ t: 0, v: 0 }, { t: 0.22, v: -12 }, { t: 0.72, v: -10.2 }, { t: 1, v: 0 }],
        headY: [{ t: 0, v: 0 }, { t: 0.25, v: -7.4 }, { t: 0.7, v: -5.9 }, { t: 1, v: 0 }],
        eyeBallX: [{ t: 0, v: 0 }, { t: 0.18, v: -0.58 }, { t: 0.56, v: -0.52 }, { t: 0.78, v: 0.15 }, { t: 1, v: 0 }],
        eyeBallY: [{ t: 0, v: 0 }, { t: 0.2, v: -0.22 }, { t: 0.72, v: -0.18 }, { t: 1, v: 0 }],
        browLY: [{ t: 0, v: 0 }, { t: 0.2, v: -0.28 }, { t: 0.76, v: -0.2 }, { t: 1, v: 0 }],
        browRY: [{ t: 0, v: 0 }, { t: 0.2, v: -0.18 }, { t: 0.76, v: -0.14 }, { t: 1, v: 0 }],
        smile: [{ t: 0, v: 0 }, { t: 0.24, v: -0.12 }, { t: 0.72, v: -0.08 }, { t: 1, v: 0 }],
      }),
    }),
    Object.freeze({
      id: "awkward_glance_right",
      tracks: Object.freeze({
        headZ: [{ t: 0, v: 0 }, { t: 0.24, v: 11.1 }, { t: 0.74, v: 8.9 }, { t: 1, v: 0 }],
        headX: [{ t: 0, v: 0 }, { t: 0.22, v: 8.3 }, { t: 0.7, v: 6.5 }, { t: 1, v: 0 }],
        eyeBallX: [{ t: 0, v: 0 }, { t: 0.18, v: 0.54 }, { t: 0.62, v: 0.45 }, { t: 1, v: 0 }],
        eyeBallY: [{ t: 0, v: 0 }, { t: 0.2, v: -0.25 }, { t: 0.72, v: -0.2 }, { t: 1, v: 0 }],
        browLY: [{ t: 0, v: 0 }, { t: 0.2, v: -0.2 }, { t: 0.75, v: -0.16 }, { t: 1, v: 0 }],
        browRY: [{ t: 0, v: 0 }, { t: 0.2, v: -0.3 }, { t: 0.75, v: -0.2 }, { t: 1, v: 0 }],
      }),
    }),
  ]),
  scared: Object.freeze([
    Object.freeze({
      id: "scared_recoil_tremble",
      tracks: Object.freeze({
        bodyX: [{ t: 0, v: 0 }, { t: 0.13, v: -3 }, { t: 0.34, v: 1.4 }, { t: 0.6, v: 0 }, { t: 1, v: 0 }],
        headY: [{ t: 0, v: 0 }, { t: 0.12, v: 14.9 }, { t: 0.28, v: -6.7 }, { t: 0.72, v: -5.7 }, { t: 1, v: 0 }],
        bodyZ: [{ t: 0, v: 0 }, { t: 0.14, v: -3.2 }, { t: 0.34, v: 2.2 }, { t: 0.52, v: -1.8 }, { t: 0.72, v: 1.0 }, { t: 1, v: 0 }],
        headX: [{ t: 0, v: 0 }, { t: 0.16, v: -3.2 }, { t: 0.3, v: 3 }, { t: 0.44, v: -2.4 }, { t: 0.58, v: 1.9 }, { t: 0.74, v: -1.2 }, { t: 1, v: 0 }],
        browLY: [{ t: 0, v: 0 }, { t: 0.14, v: 0.55 }, { t: 0.78, v: 0.42 }, { t: 1, v: 0 }],
        browRY: [{ t: 0, v: 0 }, { t: 0.14, v: 0.55 }, { t: 0.78, v: 0.42 }, { t: 1, v: 0 }],
        browLAngle: [{ t: 0, v: 0 }, { t: 0.18, v: 0.45 }, { t: 0.75, v: 0.35 }, { t: 1, v: 0 }],
        browRAngle: [{ t: 0, v: 0 }, { t: 0.18, v: -0.45 }, { t: 0.75, v: -0.35 }, { t: 1, v: 0 }],
        eyeOpen: [{ t: 0, v: 0 }, { t: 0.12, v: 0.24 }, { t: 0.7, v: 0.14 }, { t: 1, v: 0 }],
      }),
    }),
    Object.freeze({
      id: "scared_freeze_shiver",
      tracks: Object.freeze({
        headY: [{ t: 0, v: 0 }, { t: 0.15, v: -12.1 }, { t: 0.78, v: -6.1 }, { t: 1, v: 0 }],
        headZ: [{ t: 0, v: 0 }, { t: 0.18, v: -7.4 }, { t: 0.32, v: 2.7 }, { t: 0.46, v: -2.2 }, { t: 0.62, v: 1.6 }, { t: 1, v: 0 }],
        eyeBallY: [{ t: 0, v: 0 }, { t: 0.16, v: 0.18 }, { t: 0.72, v: 0.1 }, { t: 1, v: 0 }],
        browLY: [{ t: 0, v: 0 }, { t: 0.16, v: 0.48 }, { t: 0.78, v: 0.34 }, { t: 1, v: 0 }],
        browRY: [{ t: 0, v: 0 }, { t: 0.16, v: 0.48 }, { t: 0.78, v: 0.34 }, { t: 1, v: 0 }],
        eyeOpen: [{ t: 0, v: 0 }, { t: 0.14, v: 0.2 }, { t: 0.74, v: 0.12 }, { t: 1, v: 0 }],
      }),
    }),
  ]),
  flustered: Object.freeze([
    Object.freeze({
      id: "flustered_shy_fidget",
      tracks: Object.freeze({
        headZ: [{ t: 0, v: 0 }, { t: 0.2, v: -13.9 }, { t: 0.46, v: 11.5 }, { t: 0.72, v: -7.4 }, { t: 1, v: 0 }],
        headY: [{ t: 0, v: 0 }, { t: 0.22, v: -9.6 }, { t: 0.68, v: -6.5 }, { t: 1, v: 0 }],
        eyeBallX: [{ t: 0, v: 0 }, { t: 0.18, v: 0.45 }, { t: 0.44, v: -0.4 }, { t: 0.7, v: 0.28 }, { t: 1, v: 0 }],
        eyeBallY: [{ t: 0, v: 0 }, { t: 0.2, v: -0.2 }, { t: 0.7, v: -0.14 }, { t: 1, v: 0 }],
        eyeOpen: [{ t: 0, v: 0 }, { t: 0.22, v: -0.14 }, { t: 0.72, v: -0.1 }, { t: 1, v: 0 }],
        browLY: [{ t: 0, v: 0 }, { t: 0.2, v: 0.22 }, { t: 0.72, v: 0.14 }, { t: 1, v: 0 }],
        browRY: [{ t: 0, v: 0 }, { t: 0.2, v: 0.22 }, { t: 0.72, v: 0.14 }, { t: 1, v: 0 }],
      }),
    }),
    Object.freeze({
      id: "flustered_wave_off",
      tracks: Object.freeze({
        headX: [{ t: 0, v: 0 }, { t: 0.18, v: -9.2 }, { t: 0.36, v: 9.3 }, { t: 0.56, v: -6.7 }, { t: 0.76, v: 3.7 }, { t: 1, v: 0 }],
        headZ: [{ t: 0, v: 0 }, { t: 0.25, v: 10.2 }, { t: 0.72, v: 6.5 }, { t: 1, v: 0 }],
        eyeOpen: [{ t: 0, v: 0 }, { t: 0.22, v: -0.18 }, { t: 0.74, v: -0.08 }, { t: 1, v: 0 }],
        bodyZ: [{ t: 0, v: 0 }, { t: 0.24, v: -2.5 }, { t: 0.55, v: 2.2 }, { t: 1, v: 0 }],
      }),
    }),
  ]),
  nervous_hype: Object.freeze([
    Object.freeze({
      id: "nervous_hype_bounce",
      tracks: Object.freeze({
        headY: [{ t: 0, v: 0 }, { t: 0.14, v: 10.2 }, { t: 0.3, v: -4.6 }, { t: 0.46, v: 8.3 }, { t: 0.64, v: -3.3 }, { t: 0.82, v: 4.1 }, { t: 1, v: 0 }],
        headZ: [{ t: 0, v: 0 }, { t: 0.2, v: -7.8 }, { t: 0.52, v: 7.8 }, { t: 0.8, v: -3.7 }, { t: 1, v: 0 }],
        bodyZ: [{ t: 0, v: 0 }, { t: 0.22, v: 2.0 }, { t: 0.52, v: -2.0 }, { t: 1, v: 0 }],
        eyeBallX: [{ t: 0, v: 0 }, { t: 0.2, v: -0.25 }, { t: 0.5, v: 0.25 }, { t: 0.78, v: -0.12 }, { t: 1, v: 0 }],
        browLY: [{ t: 0, v: 0 }, { t: 0.18, v: 0.38 }, { t: 0.74, v: 0.24 }, { t: 1, v: 0 }],
        browRY: [{ t: 0, v: 0 }, { t: 0.18, v: 0.38 }, { t: 0.74, v: 0.24 }, { t: 1, v: 0 }],
      }),
    }),
    Object.freeze({
      id: "nervous_hype_peek",
      tracks: Object.freeze({
        headY: [{ t: 0, v: 0 }, { t: 0.16, v: 7.8 }, { t: 0.38, v: 1.5 }, { t: 0.6, v: 6.7 }, { t: 1, v: 0 }],
        bodyX: [{ t: 0, v: 0 }, { t: 0.2, v: 3.2 }, { t: 0.52, v: -2.6 }, { t: 1, v: 0 }],
        eyeOpen: [{ t: 0, v: 0 }, { t: 0.14, v: 0.15 }, { t: 0.72, v: 0.08 }, { t: 1, v: 0 }],
        smile: [{ t: 0, v: 0 }, { t: 0.2, v: 0.16 }, { t: 0.72, v: 0.1 }, { t: 1, v: 0 }],
      }),
    }),
  ]),
  deadpan: Object.freeze([
    Object.freeze({
      id: "deadpan_stare",
      tracks: Object.freeze({
        headY: [{ t: 0, v: 0 }, { t: 0.18, v: -1.6 }, { t: 0.8, v: -1.6 }, { t: 1, v: 0 }],
        eyeOpen: [{ t: 0, v: 0 }, { t: 0.14, v: -0.22 }, { t: 0.8, v: -0.22 }, { t: 1, v: 0 }],
        browLY: [{ t: 0, v: 0 }, { t: 0.16, v: -0.2 }, { t: 0.8, v: -0.2 }, { t: 1, v: 0 }],
        browRY: [{ t: 0, v: 0 }, { t: 0.16, v: -0.2 }, { t: 0.8, v: -0.2 }, { t: 1, v: 0 }],
        smile: [{ t: 0, v: 0 }, { t: 0.16, v: -0.25 }, { t: 0.8, v: -0.22 }, { t: 1, v: 0 }],
      }),
    }),
    Object.freeze({
      id: "deadpan_tilt_sigh",
      tracks: Object.freeze({
        headZ: [{ t: 0, v: 0 }, { t: 0.2, v: 4.5 }, { t: 0.75, v: 4.0 }, { t: 1, v: 0 }],
        eyeOpen: [{ t: 0, v: 0 }, { t: 0.16, v: -0.24 }, { t: 0.76, v: -0.2 }, { t: 1, v: 0 }],
        browLY: [{ t: 0, v: 0 }, { t: 0.16, v: -0.15 }, { t: 0.76, v: -0.15 }, { t: 1, v: 0 }],
        browRY: [{ t: 0, v: 0 }, { t: 0.16, v: -0.15 }, { t: 0.76, v: -0.15 }, { t: 1, v: 0 }],
        smile: [{ t: 0, v: 0 }, { t: 0.16, v: -0.22 }, { t: 0.76, v: -0.2 }, { t: 1, v: 0 }],
      }),
    }),
  ]),
  starstruck: Object.freeze([
    Object.freeze({
      id: "starstruck_eager_lean",
      tracks: Object.freeze({
        headY: [{ t: 0, v: 0 }, { t: 0.18, v: 11.5 }, { t: 0.72, v: 8.9 }, { t: 1, v: 0 }],
        headZ: [{ t: 0, v: 0 }, { t: 0.2, v: -9.2 }, { t: 0.56, v: 8.3 }, { t: 1, v: 0 }],
        bodyZ: [{ t: 0, v: 0 }, { t: 0.22, v: 2.5 }, { t: 0.72, v: 1.8 }, { t: 1, v: 0 }],
        browLY: [{ t: 0, v: 0 }, { t: 0.16, v: 0.42 }, { t: 0.76, v: 0.3 }, { t: 1, v: 0 }],
        browRY: [{ t: 0, v: 0 }, { t: 0.16, v: 0.42 }, { t: 0.76, v: 0.3 }, { t: 1, v: 0 }],
        eyeOpen: [{ t: 0, v: 0 }, { t: 0.16, v: 0.16 }, { t: 0.76, v: 0.12 }, { t: 1, v: 0 }],
        smile: [{ t: 0, v: 0 }, { t: 0.18, v: 0.38 }, { t: 0.76, v: 0.28 }, { t: 1, v: 0 }],
      }),
    }),
    Object.freeze({
      id: "starstruck_sparkle_nod",
      tracks: Object.freeze({
        headY: [{ t: 0, v: 0 }, { t: 0.18, v: 9.3 }, { t: 0.36, v: -2.8 }, { t: 0.56, v: 8.9 }, { t: 0.78, v: 3.3 }, { t: 1, v: 0 }],
        browLY: [{ t: 0, v: 0 }, { t: 0.16, v: 0.36 }, { t: 0.78, v: 0.26 }, { t: 1, v: 0 }],
        browRY: [{ t: 0, v: 0 }, { t: 0.16, v: 0.36 }, { t: 0.78, v: 0.26 }, { t: 1, v: 0 }],
        smile: [{ t: 0, v: 0 }, { t: 0.2, v: 0.42 }, { t: 0.76, v: 0.3 }, { t: 1, v: 0 }],
      }),
    }),
  ]),
  melancholic: Object.freeze([
    Object.freeze({
      id: "melancholic_downcast",
      tracks: Object.freeze({
        headY: [{ t: 0, v: 0 }, { t: 0.28, v: -9.6 }, { t: 0.72, v: -8.2 }, { t: 1, v: 0 }],
        headZ: [{ t: 0, v: 0 }, { t: 0.3, v: 9.1 }, { t: 0.72, v: 7.4 }, { t: 1, v: 0 }],
        eyeBallY: [{ t: 0, v: 0 }, { t: 0.24, v: -0.32 }, { t: 0.74, v: -0.26 }, { t: 1, v: 0 }],
        eyeOpen: [{ t: 0, v: 0 }, { t: 0.28, v: -0.18 }, { t: 0.74, v: -0.14 }, { t: 1, v: 0 }],
        browLY: [{ t: 0, v: 0 }, { t: 0.25, v: -0.24 }, { t: 0.74, v: -0.18 }, { t: 1, v: 0 }],
        browRY: [{ t: 0, v: 0 }, { t: 0.25, v: -0.24 }, { t: 0.74, v: -0.18 }, { t: 1, v: 0 }],
        browLAngle: [{ t: 0, v: 0 }, { t: 0.25, v: 0.35 }, { t: 0.74, v: 0.28 }, { t: 1, v: 0 }],
        browRAngle: [{ t: 0, v: 0 }, { t: 0.25, v: -0.35 }, { t: 0.74, v: -0.28 }, { t: 1, v: 0 }],
        smile: [{ t: 0, v: 0 }, { t: 0.26, v: -0.18 }, { t: 0.74, v: -0.12 }, { t: 1, v: 0 }],
      }),
    }),
    Object.freeze({
      id: "melancholic_sway",
      tracks: Object.freeze({
        headZ: [{ t: 0, v: 0 }, { t: 0.3, v: -8.6 }, { t: 0.65, v: 4.9 }, { t: 1, v: 0 }],
        bodyZ: [{ t: 0, v: 0 }, { t: 0.3, v: -1.8 }, { t: 0.7, v: 1.2 }, { t: 1, v: 0 }],
        eyeOpen: [{ t: 0, v: 0 }, { t: 0.28, v: -0.16 }, { t: 0.74, v: -0.1 }, { t: 1, v: 0 }],
        smile: [{ t: 0, v: 0 }, { t: 0.28, v: -0.14 }, { t: 0.74, v: -0.1 }, { t: 1, v: 0 }],
      }),
    }),
  ]),
  smug: Object.freeze([
    Object.freeze({
      id: "smug_tilt_left",
      tracks: Object.freeze({
        headZ: [{ t: 0, v: 0 }, { t: 0.2, v: 13.3 }, { t: 0.74, v: 11.1 }, { t: 1, v: 0 }],
        headY: [{ t: 0, v: 0 }, { t: 0.22, v: 5.9 }, { t: 0.74, v: 4.6 }, { t: 1, v: 0 }],
        browLY: [{ t: 0, v: 0 }, { t: 0.2, v: 0.32 }, { t: 0.74, v: 0.25 }, { t: 1, v: 0 }],
        browRY: [{ t: 0, v: 0 }, { t: 0.2, v: -0.1 }, { t: 0.74, v: -0.06 }, { t: 1, v: 0 }],
        eyeOpen: [{ t: 0, v: 0 }, { t: 0.2, v: -0.14 }, { t: 0.74, v: -0.1 }, { t: 1, v: 0 }],
        smile: [{ t: 0, v: 0 }, { t: 0.2, v: 0.35 }, { t: 0.74, v: 0.28 }, { t: 1, v: 0 }],
      }),
    }),
    Object.freeze({
      id: "smug_chin_up",
      tracks: Object.freeze({
        headY: [{ t: 0, v: 0 }, { t: 0.2, v: 8.9 }, { t: 0.72, v: 7 }, { t: 1, v: 0 }],
        headZ: [{ t: 0, v: 0 }, { t: 0.2, v: -10.7 }, { t: 0.72, v: -8.9 }, { t: 1, v: 0 }],
        browRY: [{ t: 0, v: 0 }, { t: 0.2, v: 0.32 }, { t: 0.74, v: 0.24 }, { t: 1, v: 0 }],
        smile: [{ t: 0, v: 0 }, { t: 0.2, v: 0.32 }, { t: 0.74, v: 0.26 }, { t: 1, v: 0 }],
      }),
    }),
  ]),
});

function _smoothstep(u) {
  const c = u < 0 ? 0 : (u > 1 ? 1 : u);
  return c * c * (3 - 2 * c);
}

function _sampleTrack(keyframes, t) {
  if (!Array.isArray(keyframes) || keyframes.length < 2) return 0;
  if (t <= 0 || t >= 1) return 0;
  for (let i = 0; i < keyframes.length - 1; i++) {
    const a = keyframes[i];
    const b = keyframes[i + 1];
    if (t >= a.t && t <= b.t) {
      const span = b.t - a.t;
      if (span <= 1e-6) return b.v;
      const u = _smoothstep((t - a.t) / span);
      return a.v + (b.v - a.v) * u;
    }
  }
  return 0;
}

function _createEmptyOffsets() {
  const obj = {};
  for (const ch of ADDITIVE_CHANNELS) obj[ch] = 0;
  return obj;
}

export function getMicroActingVariants(kind) {
  return _MICRO_ACTING_VARIANTS[String(kind || "").trim().toLowerCase()] || [];
}

/**
 * Creates a zero-allocation-per-step additive performance runner.
 */
export function createAdditivePerformanceRunner() {
  let active = null;
  let elapsed = 0;
  let duration = 0;
  let intensity = 0.85;
  let lastVariantId = null;
  const lastVariantByKind = new Map();
  const out = _createEmptyOffsets();

  function _pickVariant(kind, seed = null) {
    const pool = getMicroActingVariants(kind);
    if (!pool.length) return null;
    if (pool.length === 1) return pool[0];
    const prevId = lastVariantByKind.get(kind) || null;
    const candidates = pool.filter((v) => v.id !== prevId);
    const chosenPool = candidates.length ? candidates : pool;
    const idx = Number.isFinite(seed)
      ? Math.abs(Math.floor(seed)) % chosenPool.length
      : Math.floor(Math.random() * chosenPool.length);
    return chosenPool[idx];
  }

  function trigger(kind, opts = {}) {
    const cleanKind = String(kind || "").trim().toLowerCase();
    const variant = _pickVariant(cleanKind, opts?.seed);
    if (!variant) return null;
    const baseDur = Number.isFinite(opts?.durationSecs) ? Number(opts.durationSecs) : 2.8;
    const beatScaleRaw = Number.isFinite(opts?.beatScale) ? Number(opts.beatScale) : 1.0;
    const beatScale = Math.max(0.7, Math.min(1.8, beatScaleRaw));
    duration = Math.max(0.6, Math.min(6.5, baseDur * beatScale));
    elapsed = 0;
    intensity = Number.isFinite(opts?.intensity)
      ? Math.max(0.3, Math.min(1.0, Number(opts.intensity)))
      : 0.85;
    active = variant;
    lastVariantId = variant.id;
    lastVariantByKind.set(cleanKind, variant.id);
    return variant.id;
  }

  function step(dt) {
    const safeDt = Number.isFinite(dt) && dt > 0 ? (dt > 0.08 ? 0.08 : dt) : 0;
    let t = 1;
    if (active && duration > 0) {
      elapsed += safeDt;
      if (elapsed >= duration) {
        active = null;
        elapsed = 0;
        t = 1;
      } else {
        t = elapsed / duration;
      }
    }

    const tracks = active ? active.tracks : null;
    for (let i = 0; i < ADDITIVE_CHANNELS.length; i++) {
      const ch = ADDITIVE_CHANNELS[i];
      const target = tracks && tracks[ch] ? _sampleTrack(tracks[ch], t) * intensity : 0;
      const cur = out[ch];
      if (safeDt <= 0) {
        out[ch] = cur;
        continue;
      }
      const maxDelta = MAX_SLEW_PER_SEC[ch] * safeDt;
      const delta = target - cur;
      if (delta > maxDelta) {
        out[ch] = cur + maxDelta;
      } else if (delta < -maxDelta) {
        out[ch] = cur - maxDelta;
      } else {
        out[ch] = target;
      }
      if (Math.abs(out[ch]) < 1e-4 && target === 0) {
        out[ch] = 0;
      }
    }
    return out;
  }

  function isActive() {
    if (active) return true;
    for (let i = 0; i < ADDITIVE_CHANNELS.length; i++) {
      if (Math.abs(out[ADDITIVE_CHANNELS[i]]) > 1e-3) return true;
    }
    return false;
  }

  function reset() {
    active = null;
    elapsed = 0;
    duration = 0;
    for (let i = 0; i < ADDITIVE_CHANNELS.length; i++) {
      out[ADDITIVE_CHANNELS[i]] = 0;
    }
  }

  return {
    trigger,
    step,
    isActive,
    getLastVariant: () => lastVariantId,
    reset,
  };
}
