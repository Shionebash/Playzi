import { getMascotAudioLevels } from "./audio.js";

const RIG_BASE = new URL("../../assets/mascot-rig/", import.meta.url).href;

let _rigPromise = null;
let _rigAssets = null;
let _rigChannel = null;

function _ensureRigChannel() {
  if (_rigChannel || typeof BroadcastChannel === "undefined") return;
  try {
    _rigChannel = new BroadcastChannel("playzi-mascot-rig");
    _rigChannel.onmessage = (ev) => {
      if (ev?.data?.type === "rig-updated") {
        reloadMascotRigAssets().catch(() => {});
      }
    };
  } catch {}
}

export function normalizeLayerTransform(raw) {
  if (!raw || typeof raw !== "object") return null;
  const x = Number(raw.x) || 0;
  const y = Number(raw.y) || 0;
  const scaleX = raw.scaleX === undefined ? 1 : Number(raw.scaleX) || 1;
  const scaleY = raw.scaleY === undefined ? 1 : Number(raw.scaleY) || 1;
  const rotation = Number(raw.rotation) || 0;
  const lx = Number(raw.left?.x) || 0;
  const ly = Number(raw.left?.y) || 0;
  const rx = Number(raw.right?.x) || 0;
  const ry = Number(raw.right?.y) || 0;
  const isIdentity =
    x === 0 &&
    y === 0 &&
    scaleX === 1 &&
    scaleY === 1 &&
    rotation === 0 &&
    lx === 0 &&
    ly === 0 &&
    rx === 0 &&
    ry === 0;
  if (isIdentity) return null;
  return { x, y, scaleX, scaleY, rotation, left: { x: lx, y: ly }, right: { x: rx, y: ry } };
}

export function drawRigLayerWithTransform(ctx, img, id, size, config) {
  if (!img) return;
  const t = normalizeLayerTransform(config?.transforms?.[id]);
  if (!t) {
    ctx.drawImage(img, 0, 0, size, size);
    return;
  }
  const pivot = config?.layers?.[id]?.pivot || [0.5, 0.5];
  const px = pivot[0] * size;
  const py = pivot[1] * size;

  ctx.save();
  ctx.translate(px + t.x, py + t.y);
  if (t.rotation !== 0) {
    ctx.rotate((t.rotation * Math.PI) / 180);
  }
  if (t.scaleX !== 1 || t.scaleY !== 1) {
    ctx.scale(t.scaleX, t.scaleY);
  }
  ctx.translate(-px, -py);

  const hasSplit = t.left.x !== 0 || t.left.y !== 0 || t.right.x !== 0 || t.right.y !== 0;
  if (hasSplit) {
    const midX = Math.round(px);
    ctx.save();
    ctx.beginPath();
    ctx.rect(-size, -size, midX + size, size * 3);
    ctx.clip();
    ctx.drawImage(img, t.left.x, t.left.y, size, size);
    ctx.restore();

    ctx.save();
    ctx.beginPath();
    ctx.rect(midX, -size, size * 2, size * 3);
    ctx.clip();
    ctx.drawImage(img, t.right.x, t.right.y, size, size);
    ctx.restore();
  } else {
    ctx.drawImage(img, 0, 0, size, size);
  }
  ctx.restore();
}

// Shared pointer position normalized to [-1, 1] relative to viewport
const _pointer = { x: 0, y: 0, active: false };
let _pointerBound = false;

function _bindPointerOnce() {
  if (_pointerBound || typeof window === "undefined") return;
  _pointerBound = true;
  window.addEventListener(
    "pointermove",
    (ev) => {
      const w = Math.max(1, window.innerWidth);
      const h = Math.max(1, window.innerHeight);
      _pointer.x = Math.max(-1, Math.min(1, (ev.clientX / w) * 2 - 1));
      _pointer.y = Math.max(-1, Math.min(1, (ev.clientY / h) * 2 - 1));
      _pointer.active = true;
    },
    { passive: true },
  );
  window.addEventListener(
    "pointerleave",
    () => {
      _pointer.active = false;
    },
    { passive: true },
  );
}

function _loadImage(src) {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.decoding = "async";
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error(`Failed to load rig layer: ${src}`));
    img.src = src;
  });
}

export async function loadMascotRigAssets(forceReload = false) {
  _ensureRigChannel();
  if (!forceReload && _rigAssets) return _rigAssets;
  if (!forceReload && _rigPromise) return _rigPromise;
  const req = (async () => {
    const bust = Date.now();
    const resp = await fetch(`${RIG_BASE}rig.json?t=${bust}`, { cache: "no-store" });
    if (!resp.ok) throw new Error(`rig.json HTTP ${resp.status}`);
    const config = await resp.json();
    const ver = encodeURIComponent(String(config.version ?? 2));
    const images = _rigAssets?.images ? { ..._rigAssets.images } : {};
    const entries = Object.entries(config.layers || {});
    await Promise.all(
      entries.map(async ([id, meta]) => {
        if (!forceReload && images[id]) return;
        images[id] = await _loadImage(`${RIG_BASE}${meta.file}?v=${ver}`);
      }),
    );
    _rigAssets = { config, images };
    return _rigAssets;
  })().catch((err) => {
    _rigPromise = null;
    throw err;
  });
  _rigPromise = req;
  return req;
}

export async function reloadMascotRigAssets() {
  return loadMascotRigAssets(true);
}

export function setLiveRigConfig(config) {
  if (_rigAssets && config) {
    _rigAssets.config = config;
  }
}

let _eyeBufferCanvas = null;
let _eyeBufferCtx = null;

function _getEyeBuffer(size) {
  if (!_eyeBufferCanvas && typeof document !== "undefined") {
    _eyeBufferCanvas = document.createElement("canvas");
    _eyeBufferCtx = _eyeBufferCanvas.getContext("2d");
  }
  if (!_eyeBufferCanvas || !_eyeBufferCtx) return null;
  if (_eyeBufferCanvas.width !== size || _eyeBufferCanvas.height !== size) {
    _eyeBufferCanvas.width = size;
    _eyeBufferCanvas.height = size;
  }
  return { canvas: _eyeBufferCanvas, ctx: _eyeBufferCtx };
}

/**
 * Triple-layer anime eye renderer:
 * 1) eyes_sclera (back: white sclera)
 * 2) eyes_iris   (middle: pink iris clipped strictly inside sclera via source-atop)
 * 3) eyes_lashes (front: upper/lower eyelashes drawn cleanly over the iris)
 */
export function drawTripleLayerEyes(ctx, size, config, images, irisShiftX = 0, irisShiftY = 0) {
  const scleraImg = images?.eyes_sclera;
  const irisImg = images?.eyes_iris;
  const lashesImg = images?.eyes_lashes;

  if (scleraImg && irisImg) {
    const buf = _getEyeBuffer(size);
    if (buf) {
      const bctx = buf.ctx;
      bctx.save();
      bctx.globalCompositeOperation = "source-over";
      bctx.clearRect(0, 0, size, size);

      // Layer 1: Sclera (white eye base + clip mask)
      drawRigLayerWithTransform(bctx, scleraImg, "eyes_sclera", size, config);

      // Layer 2: Iris masked strictly inside sclera (never overflows outside eye)
      bctx.globalCompositeOperation = "source-atop";
      bctx.save();
      bctx.translate(irisShiftX, irisShiftY);
      drawRigLayerWithTransform(bctx, irisImg, "eyes_iris", size, config);
      bctx.restore();

      bctx.restore();
      ctx.drawImage(buf.canvas, 0, 0, size, size);
    } else {
      drawRigLayerWithTransform(ctx, scleraImg, "eyes_sclera", size, config);
      ctx.save();
      ctx.translate(irisShiftX, irisShiftY);
      drawRigLayerWithTransform(ctx, irisImg, "eyes_iris", size, config);
      ctx.restore();
    }
  } else if (scleraImg) {
    drawRigLayerWithTransform(ctx, scleraImg, "eyes_sclera", size, config);
  }

  // Layer 3: Eyelashes & upper lid cleanly on top of iris
  if (lashesImg) {
    drawRigLayerWithTransform(ctx, lashesImg, "eyes_lashes", size, config);
  }
}

export const RIG_LAYER_GROUPS = [
  { id: "back_hair", label: "Coletas traseras", layers: ["hair_pigtail_L", "hair_pigtail_R"] },
  { id: "body", label: "Torso y chaqueta", layers: ["torso"] },
  { id: "head", label: "Cabeza base", layers: ["head_base"] },
  { id: "eyes", label: "Ojos (3 capas)", layers: ["eyes_sclera", "eyes_iris", "eyes_lashes", "eyes_half", "eyes_happy", "eyes_sleep"] },
  { id: "eyebrows", label: "Cejas", layers: ["eyebrows_neutral", "eyebrows_happy"] },
  { id: "mouth", label: "Boca (Lip-sync)", layers: ["mouth_closed", "mouth_smile", "mouth_open_e", "mouth_open_a", "mouth_open_o"] },
  { id: "front_hair", label: "Flequillo y audífonos", layers: ["front_hair_headphones"] },
  { id: "fx", label: "Brillo ▶ neón", layers: ["headphones_glow"] },
];

// Natural proportion adjustments for open-mouth sprites relative to mouth pivot
const MOUTH_NATURAL_SCALE = {
  mouth_closed: { sx: 1, sy: 1, dy: 0 },
  mouth_smile: { sx: 0.76, sy: 0.66, dy: -1.5 },
  mouth_open_e: { sx: 0.74, sy: 0.64, dy: -1.5 },
  mouth_open_o: { sx: 0.76, sy: 0.62, dy: -1.5 },
  mouth_open_a: { sx: 0.7, sy: 0.56, dy: -2.0 },
};

export class MascotRigController {
  constructor(canvas, getStateFn, options = {}) {
    this.canvas = canvas;
    this.ctx = canvas.getContext("2d");
    this.getState = getStateFn;
    this.cropMode = options.cropMode || "bust"; // "bust" | "full"
    this.hiddenGroups = new Set();
    this.demoBeat = false;
    this._running = false;
    this._raf = 0;
    this._lastTs = 0;
    this._time = 0;

    // Smoothly interpolated animation channels
    this._lookX = 0;
    this._lookY = 0;
    this._headRot = 0;
    this._headBob = 0;
    this._bodyBounce = 0;
    this._bassSmooth = 0;
    this._vocalSmooth = 0;

    // 2nd-order spring physics for twin-tails
    this._tailL = { angle: 0, vel: 0 };
    this._tailR = { angle: 0, vel: 0 };

    // Blink state machine
    this._blinkTimer = 2.2 + Math.random() * 2.5;
    this._blinkPhase = 0; // 0 = open, >0 = blinking progress

    // Interactive click / headpat burst & expression smoothing
    this._reactionTimer = 0;
    this._happyEyesHold = 0;
    this._happyEyesCooldown = 0;
    this._mouthHold = 0;
    this._mouthState = "mouth_closed";
    this._resizeObserver = null;
    this.getAudioLevels = null;

    _bindPointerOnce();
  }

  setAudioLevelsProvider(fn) {
    this.getAudioLevels = typeof fn === "function" ? fn : null;
  }

  triggerReaction(duration = 1.45) {
    this._reactionTimer = Math.max(this._reactionTimer, duration);
    this._tailL.vel -= 1.4;
    this._tailR.vel += 1.4;
  }

  setGroupVisible(groupId, visible) {
    if (visible) this.hiddenGroups.delete(groupId);
    else this.hiddenGroups.add(groupId);
  }

  isGroupVisible(groupId) {
    return !this.hiddenGroups.has(groupId);
  }

  setDemoBeat(enabled) {
    this.demoBeat = Boolean(enabled);
  }

  start() {
    if (this._running) return;
    this._running = true;
    this._lastTs = performance.now();
    this._attachResizeObserver();
    loadMascotRigAssets()
      .then(() => {
        if (this._running) this._loop(performance.now());
      })
      .catch(() => {});
  }

  stop() {
    this._running = false;
    if (this._raf) {
      cancelAnimationFrame(this._raf);
      this._raf = 0;
    }
    if (this._resizeObserver) {
      this._resizeObserver.disconnect();
      this._resizeObserver = null;
    }
  }

  _attachResizeObserver() {
    if (this._resizeObserver || typeof ResizeObserver === "undefined") return;
    const target = this.canvas.parentElement || this.canvas;
    this._resizeObserver = new ResizeObserver(() => {
      if (this._running && _rigAssets) {
        this._render();
      }
    });
    this._resizeObserver.observe(target);
  }

  _syncCanvasResolution() {
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    const host = this.canvas.parentElement || this.canvas;
    const rect = host.getBoundingClientRect();
    if (!rect || rect.width < 2 || rect.height < 2) {
      return null;
    }
    const cssW = Math.round(rect.width);
    const cssH = Math.round(rect.height);
    const targetW = Math.max(2, Math.round(cssW * dpr));
    const targetH = Math.max(2, Math.round(cssH * dpr));
    if (this.canvas.width !== targetW || this.canvas.height !== targetH) {
      this.canvas.width = targetW;
      this.canvas.height = targetH;
    }
    return { w: targetW, h: targetH };
  }

  _stepSpring(spring, target, stiffness, damping, dt) {
    const force = (target - spring.angle) * stiffness;
    spring.vel += force * dt;
    spring.vel *= Math.exp(-damping * dt);
    spring.angle += spring.vel * dt;
  }

  _loop(ts) {
    if (!this._running) return;
    if (!this.canvas.isConnected) {
      this.stop();
      return;
    }
    this._raf = requestAnimationFrame((nextTs) => this._loop(nextTs));
    if (document.hidden) {
      this._lastTs = ts;
      return;
    }
    const dt = Math.min(0.05, Math.max(0.001, (ts - this._lastTs) / 1000));
    this._lastTs = ts;
    this._time += dt;

    if (!_rigAssets) return;
    this._update(dt);
    this._render();
  }

  _update(dt) {
    const state = this.getState ? this.getState() : { mood: "dj", isPlaying: false };
    const mood = state.mood || "dj";
    const reduced = window.matchMedia?.("(prefers-reduced-motion: reduce)")?.matches;
    const motionScale = reduced ? 0.28 : 1.0;

    if (this._reactionTimer > 0) {
      this._reactionTimer = Math.max(0, this._reactionTimer - dt);
    }

    // Audio reactivity (real Web Audio AnalyserNode, or external provider for Companion window)
    let audio = this.getAudioLevels ? this.getAudioLevels() : getMascotAudioLevels();
    if (this.demoBeat) {
      const beat = Math.pow(0.5 + 0.5 * Math.sin(this._time * 6.8), 3);
      const voice = Math.max(0, Math.sin(this._time * 9.5) * 0.5 + 0.45) * (0.4 + 0.6 * Math.sin(this._time * 2.3) ** 2);
      audio = { bass: beat * 0.85, mid: voice * 0.8, high: beat * 0.5, energy: (beat + voice) * 0.5, active: true };
    } else if (!audio.active && state.isPlaying) {
      // Smooth musical pulse fallback if audio graph isn't attached yet
      const beat = Math.pow(0.5 + 0.5 * Math.sin(this._time * 5.6), 4);
      const voice = Math.max(0, Math.sin(this._time * 7.4) * 0.45 + 0.35);
      audio = { bass: beat * 0.48, mid: voice * 0.42, high: beat * 0.3, energy: 0.4, active: true };
    }

    const attack = 1 - Math.exp(-18 * dt);
    const release = 1 - Math.exp(-7 * dt);
    this._bassSmooth += (audio.bass - this._bassSmooth) * (audio.bass > this._bassSmooth ? attack : release);
    this._vocalSmooth += (audio.mid - this._vocalSmooth) * (audio.mid > this._vocalSmooth ? attack : release);

    // Pointer / idle gaze tracking
    const idleX = Math.sin(this._time * 0.65) * 0.35;
    const idleY = Math.sin(this._time * 0.43) * 0.2;
    let targetLookX = _pointer.active ? _pointer.x : idleX;
    let targetLookY = _pointer.active ? _pointer.y : idleY;
    if (mood === "sleep") {
      targetLookX = 0;
      targetLookY = 0.25;
    } else if (mood === "loading") {
      targetLookX = Math.sin(this._time * 1.9) * 0.6;
      targetLookY = -0.15;
    }
    const lookLerp = 1 - Math.exp(-6.5 * dt);
    this._lookX += (targetLookX - this._lookX) * lookLerp;
    this._lookY += (targetLookY - this._lookY) * lookLerp;

    // Head rotation & musical nod (gentle, natural amplitudes)
    const GrooveSpeed = mood === "party" ? 3.2 : mood === "hype" ? 2.8 : mood === "dj" ? 2.4 : 1.05;
    const grooveAmp = state.isPlaying || this.demoBeat
      ? (mood === "party" ? 0.032 : mood === "sleep" ? 0.012 : 0.024)
      : 0.011;
    const confusedTilt = mood === "confused" ? 0.038 : 0;
    const reactionTilt = this._reactionTimer > 0 ? Math.sin(this._time * 7.5) * 0.026 : 0;
    const targetHeadRot =
      (Math.sin(this._time * GrooveSpeed) * grooveAmp + this._lookX * 0.032 + confusedTilt + reactionTilt) *
      motionScale;
    this._headRot += (targetHeadRot - this._headRot) * (1 - Math.exp(-8 * dt));

    const breath = Math.sin(this._time * 2.0);
    const targetBodyBounce = (breath * 2.6 + this._bassSmooth * 6.5) * motionScale;
    this._bodyBounce += (targetBodyBounce - this._bodyBounce) * (1 - Math.exp(-10 * dt));

    const targetHeadBob =
      (Math.sin(this._time * 2.0 - 0.35) * 1.6 + this._bassSmooth * 7.2 + (this._reactionTimer > 0 ? -3.5 : 0)) *
      motionScale;
    this._headBob += (targetHeadBob - this._headBob) * (1 - Math.exp(-12 * dt));

    // Twin-tail spring physics (follow head tilt + bass bounce + gentle breeze)
    const breeze = Math.sin(this._time * 1.5) * 0.014;
    const flare = this._bassSmooth * 0.062 * motionScale;
    const tailTargetL = (-this._headRot * 1.2 - flare + breeze) * motionScale;
    const tailTargetR = (-this._headRot * 1.2 + flare - breeze) * motionScale;
    this._stepSpring(this._tailL, tailTargetL, 46, 5.6, dt);
    this._stepSpring(this._tailR, tailTargetR, 46, 5.6, dt);

    // Natural blink timer
    if (this._blinkPhase > 0) {
      this._blinkPhase += dt / 0.15;
      if (this._blinkPhase >= 1) {
        this._blinkPhase = 0;
        this._blinkTimer = Math.random() < 0.16 ? 0.25 : 2.6 + Math.random() * 3.2;
      }
    } else {
      this._blinkTimer -= dt;
      if (this._blinkTimer <= 0) {
        this._blinkPhase = 0.001;
      }
    }

    // Happy eyes hysteresis (prevents rapid flicker on beat edges)
    this._happyEyesHold = Math.max(0, this._happyEyesHold - dt);
    this._happyEyesCooldown = Math.max(0, this._happyEyesCooldown - dt);
    if (this._happyEyesHold <= 0 && this._happyEyesCooldown <= 0) {
      const peakHappy =
        (mood === "party" && this._bassSmooth > 0.64) ||
        (mood === "hype" && this._bassSmooth > 0.78);
      if (peakHappy) {
        this._happyEyesHold = 0.55;
        this._happyEyesCooldown = 1.6;
      }
    }

    // Lip-sync mouth selection: synced lyrics phoneme cadence + vocal energy fallback
    this._mouthHold = Math.max(0, this._mouthHold - dt);
    const activeAudio = Boolean(state.isPlaying || this.demoBeat);
    if (this._reactionTimer > 0) {
      this._mouthState = "mouth_smile";
    } else if (mood === "sleep" || mood === "loading" || mood === "confused" || !activeAudio) {
      this._mouthState = "mouth_closed";
    } else if (this._mouthHold <= 0) {
      const v = this._vocalSmooth;
      const lyricText = typeof state.lyricText === "string" ? state.lyricText.trim() : "";
      const singingSynced = Boolean(state.hasSyncedLyric && lyricText && lyricText !== "♪");
      if (singingSynced && v > 0.24) {
        const vowels = lyricText.toLowerCase().match(/[aeiouáéíóúü]/g);
        if (vowels && vowels.length) {
          const idx = Math.floor(this._time * 6.2) % vowels.length;
          const ch = vowels[idx];
          if ("aá".includes(ch)) {
            this._mouthState = v > 0.42 ? "mouth_open_a" : "mouth_open_e";
          } else if ("oóuúü".includes(ch)) {
            this._mouthState = "mouth_open_o";
          } else {
            this._mouthState = "mouth_open_e";
          }
          this._mouthHold = 0.11;
        } else {
          this._mouthState = v > 0.5 ? "mouth_open_e" : "mouth_closed";
          this._mouthHold = 0.11;
        }
      } else if (v > 0.78) {
        this._mouthState = "mouth_open_a";
        this._mouthHold = 0.12;
      } else if (v > 0.58) {
        this._mouthState = Math.sin(this._time * 6.5) > 0.25 ? "mouth_open_o" : "mouth_smile";
        this._mouthHold = 0.13;
      } else if (v > 0.36) {
        this._mouthState = "mouth_open_e";
        this._mouthHold = 0.12;
      } else {
        this._mouthState = "mouth_closed";
        this._mouthHold = 0.1;
      }
    }
  }

  _drawLayer(ctx, id, size, groupId) {
    if (this.hiddenGroups.has(groupId)) return;
    const img = _rigAssets?.images?.[id];
    if (!img) return;
    drawRigLayerWithTransform(ctx, img, id, size, _rigAssets?.config);
  }

  _render() {
    const dims = this._syncCanvasResolution();
    if (!dims) return;
    const { w, h } = dims;
    const ctx = this.ctx;
    ctx.clearRect(0, 0, w, h);

    const state = this.getState ? this.getState() : { mood: "dj", isPlaying: false };
    const mood = state.mood || "dj";
    const S = 768; // canonical internal coordinate space

    // Framing: contain-fit "bust" keeps head + headphones + upper bust consistently framed at any stage ratio
    ctx.save();
    if (this.cropMode === "bust") {
      const scale = Math.min(w / (S * 0.76), h / (S * 0.58));
      const offsetX = (w - S * scale) * 0.5;
      const offsetY = h * 0.5 - S * 0.355 * scale;
      ctx.translate(offsetX, offsetY);
      ctx.scale(scale, scale);
    } else {
      const scale = Math.min(w / S, h / S) * 1.02;
      const offsetX = (w - S * scale) * 0.5;
      const offsetY = h - S * scale * 0.99;
      ctx.translate(offsetX, offsetY);
      ctx.scale(scale, scale);
    }

    const pivots = _rigAssets.config.pivots;
    const bodyPx = pivots.body[0] * S;
    const bodyPy = pivots.body[1] * S;
    const headPx = pivots.head[0] * S;
    const headPy = pivots.head[1] * S;
    const tailLPx = pivots.pigtail_L[0] * S;
    const tailLPy = pivots.pigtail_L[1] * S;
    const tailRPx = pivots.pigtail_R[0] * S;
    const tailRPy = pivots.pigtail_R[1] * S;
    const mouthPx = (pivots.mouth?.[0] ?? 0.5) * S;
    const mouthPy = (pivots.mouth?.[1] ?? 0.425) * S;

    const breathScaleY = 1 + Math.sin(this._time * 2.0) * 0.005 + this._bassSmooth * 0.008;
    const parallaxX = this._lookX * 4.2;
    const parallaxY = this._lookY * 2.8;

    // 1. BODY ROOT TRANSFORM
    ctx.save();
    ctx.translate(bodyPx, bodyPy + this._bodyBounce * 0.45);
    ctx.scale(1, breathScaleY);
    ctx.translate(-bodyPx, -bodyPy);

    // 1A. BACK HAIR / TWIN-TAILS (follow head position + spring rotation around hair-tie pivots)
    ctx.save();
    ctx.translate(headPx + parallaxX * 0.25, headPy + this._headBob * 0.55);
    ctx.rotate(this._headRot * 0.65);
    ctx.translate(-headPx, -headPy);

    // Left twin-tail
    ctx.save();
    ctx.translate(tailLPx, tailLPy);
    ctx.rotate(this._tailL.angle);
    ctx.translate(-tailLPx, -tailLPy);
    this._drawLayer(ctx, "hair_pigtail_L", S, "back_hair");
    ctx.restore();

    // Right twin-tail
    ctx.save();
    ctx.translate(tailRPx, tailRPy);
    ctx.rotate(this._tailR.angle);
    ctx.translate(-tailRPx, -tailRPy);
    this._drawLayer(ctx, "hair_pigtail_R", S, "back_hair");
    ctx.restore();

    ctx.restore(); // end back-hair head follow

    // 1B. TORSO / JACKET
    this._drawLayer(ctx, "torso", S, "body");

    // 2. HEAD HIERARCHY (anchored at neck pivot)
    ctx.save();
    ctx.translate(headPx + parallaxX * 0.35, headPy + this._headBob * 0.6);
    ctx.rotate(this._headRot);
    ctx.translate(-headPx, -headPy);

    // 2A. Head base
    this._drawLayer(ctx, "head_base", S, "head");

    // 2B. Facial features (slight 2.5D parallax toward gaze)
    ctx.save();
    ctx.translate(parallaxX * 0.55, parallaxY * 0.5);

    // Eyes selection
    const isHappyEyes = this._reactionTimer > 0 || this._happyEyesHold > 0;
    const isSleepEyes = mood === "sleep";

    if (isSleepEyes) {
      this._drawLayer(ctx, "eyes_sleep", S, "eyes");
    } else if (isHappyEyes) {
      this._drawLayer(ctx, "eyes_happy", S, "eyes");
    } else if (this._blinkPhase > 0.25 && this._blinkPhase < 0.75) {
      this._drawLayer(ctx, "eyes_sleep", S, "eyes");
    } else if (this._blinkPhase > 0) {
      this._drawLayer(ctx, "eyes_half", S, "eyes");
    } else if (!this.hiddenGroups.has("eyes")) {
      // Triple-layer trackable eyes: sclera (back) -> clipped iris (middle) -> lashes (front)
      const irisRangeX = Number(_rigAssets?.config?.eyeTracking?.rangeX ?? 5.2) * 0.72;
      const irisRangeY = Number(_rigAssets?.config?.eyeTracking?.rangeY ?? 3.0) * 0.68;
      const irisShiftX = this._lookX * irisRangeX;
      const irisShiftY = this._lookY * irisRangeY;
      drawTripleLayerEyes(ctx, S, _rigAssets?.config, _rigAssets?.images, irisShiftX, irisShiftY);
    }

    // Eyebrows (only switch to happy brows when smiling/reacting to avoid startled look)
    const browLayer = isHappyEyes ? "eyebrows_happy" : "eyebrows_neutral";
    ctx.save();
    ctx.translate(0, -this._bassSmooth * 1.0);
    this._drawLayer(ctx, browLayer, S, "eyebrows");
    ctx.restore();

    // Mouth (lip-sync, scaled around pivot for natural proportions)
    const mouthScale = MOUTH_NATURAL_SCALE[this._mouthState] || MOUTH_NATURAL_SCALE.mouth_closed;
    if (mouthScale.sx !== 1 || mouthScale.sy !== 1 || mouthScale.dy !== 0) {
      ctx.save();
      ctx.translate(mouthPx, mouthPy + mouthScale.dy);
      ctx.scale(mouthScale.sx, mouthScale.sy);
      ctx.translate(-mouthPx, -mouthPy);
      this._drawLayer(ctx, this._mouthState, S, "mouth");
      ctx.restore();
    } else {
      this._drawLayer(ctx, this._mouthState, S, "mouth");
    }

    ctx.restore(); // end facial features parallax

    // 2C. Front hair, musical note hairclip & headphones (slightly more parallax for 2.5D depth)
    ctx.save();
    ctx.translate(parallaxX * 0.72, parallaxY * 0.35 - this._bassSmooth * 1.4);
    this._drawLayer(ctx, "front_hair_headphones", S, "front_hair");

    // 2D. Headphones neon ▶ glow pulsing with bass
    if (!this.hiddenGroups.has("fx")) {
      const glowImg = _rigAssets?.images?.headphones_glow;
      if (glowImg) {
        ctx.save();
        ctx.globalCompositeOperation = "lighter";
        ctx.globalAlpha = Math.min(1, 0.22 + this._bassSmooth * 0.85 + (this._reactionTimer > 0 ? 0.35 : 0));
        drawRigLayerWithTransform(ctx, glowImg, "headphones_glow", S, _rigAssets?.config);
        ctx.restore();
      }
    }
    ctx.restore(); // end front hair

    ctx.restore(); // end head hierarchy
    ctx.restore(); // end body hierarchy
    ctx.restore(); // end framing
  }
}
