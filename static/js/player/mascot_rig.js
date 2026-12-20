import { getMascotAudioLevels } from "./audio.js";
import { normalizeMascotAudioInput } from "./mascot_reactions.js";

const DEFAULT_RIG_BASE = new URL("../../assets/mascot-rig/", import.meta.url).href;
let _activePackId = "default";
let _activeRigBase = DEFAULT_RIG_BASE;
let _fallbackUsedForPack = false;
let _accessibility = { reducedMotion: false, maxFps: 0 };

let _rigPromise = null;
let _rigAssets = null;
let _rigChannel = null;
let _activeRigs = 0;
let _releaseTimer = null;
let _generation = 0;

export function setActiveMascotPack(packId = "default", baseUrl = DEFAULT_RIG_BASE, { broadcast = false } = {}) {
  const nextId = String(packId || "default").trim() || "default";
  const nextBase = (nextId === "default" || !baseUrl)
    ? DEFAULT_RIG_BASE
    : (baseUrl.endsWith("/") ? baseUrl : `${baseUrl}/`);
  if (nextId === _activePackId && nextBase === _activeRigBase) return false;
  _activePackId = nextId;
  _activeRigBase = nextBase;
  _fallbackUsedForPack = false;
  ++_generation;
  _rigPromise = null;
  _rigAssets = null;
  if (broadcast && _rigChannel) {
    try {
      _rigChannel.postMessage({ type: "rig-updated", packId: _activePackId, baseUrl: _activeRigBase });
    } catch {}
  }
  return true;
}

export function setMascotAccessibility({ reducedMotion, maxFps } = {}) {
  if (typeof reducedMotion === "boolean") {
    _accessibility.reducedMotion = reducedMotion;
  }
  if (maxFps !== undefined) {
    const n = Number(maxFps);
    _accessibility.maxFps = Number.isFinite(n) && n > 0 ? Math.max(8, Math.min(60, Math.round(n))) : 0;
  }
}

export function getMascotAccessibility() {
  return { ..._accessibility };
}

function _ensureRigChannel() {
  if (_rigChannel || typeof BroadcastChannel === "undefined") return;
  try {
    _rigChannel = new BroadcastChannel("playzi-mascot-rig");
    _rigChannel.onmessage = (ev) => {
      if (ev?.data?.type === "rig-updated" && (_activeRigs || _rigAssets)) {
        if (ev.data.packId && ev.data.baseUrl) {
          setActiveMascotPack(ev.data.packId, ev.data.baseUrl);
        }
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

function drawLayer(ctx, img, crop, size, x = 0, y = 0) {
  if (!crop) {
    ctx.drawImage(img, x, y, size, size);
    return;
  }
  const [left, top, width, height, sourceW, sourceH] = crop;
  ctx.drawImage(img, x + left * size / sourceW, y + top * size / sourceH,
    width * size / sourceW, height * size / sourceH);
}

export function drawRigLayerWithTransform(ctx, img, id, size, config) {
  if (!img) return;
  const crop = config?.layers?.[id]?.crop;
  const t = normalizeLayerTransform(config?.transforms?.[id]);
  if (!t) {
    drawLayer(ctx, img, crop, size);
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
    drawLayer(ctx, img, crop, size, t.left.x, t.left.y);
    ctx.restore();

    ctx.save();
    ctx.beginPath();
    ctx.rect(midX, -size, size * 2, size * 3);
    ctx.clip();
    drawLayer(ctx, img, crop, size, t.right.x, t.right.y);
    ctx.restore();
  } else {
    drawLayer(ctx, img, crop, size);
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
  const generation = ++_generation;
  const baseUrl = _activeRigBase;
  const packId = _activePackId;
  const req = (async () => {
    const bust = Date.now();
    const resp = await fetch(`${baseUrl}rig.json?t=${bust}`, { cache: "no-store" });
    if (!resp.ok) throw new Error(`rig.json HTTP ${resp.status}`);
    const config = await resp.json();
    const ver = encodeURIComponent(String(config.version ?? 2));
    const images = {};
    const entries = Object.entries(config.layers || {});
    await Promise.all(
      entries.map(async ([id, meta]) => {
        const variant = meta.crop ? "-" + meta.crop.join("-") : "";
        images[id] = await _loadImage(`${baseUrl}${meta.file}?v=${ver}${variant}`);
      }),
    );
    const assets = { config, images, packId };
    if (generation === _generation) _rigAssets = assets;
    return assets;
  })().catch(async (err) => {
    if (generation === _generation) _rigPromise = null;
    if (packId !== "default" && !_fallbackUsedForPack && generation === _generation) {
      _fallbackUsedForPack = true;
      _activePackId = "default";
      _activeRigBase = DEFAULT_RIG_BASE;
      return loadMascotRigAssets(true);
    }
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

function releaseUnusedRig() {
  if (_activeRigs) return;
  ++_generation;
  _rigPromise = null;
  _rigAssets = null;
  if (_eyeBufferCanvas) _eyeBufferCanvas.width = _eyeBufferCanvas.height = 0;
  _eyeBufferCanvas = _eyeBufferCtx = null;
}

export function releaseMascotRigNow() {
  clearTimeout(_releaseTimer);
  _releaseTimer = null;
  releaseUnusedRig();
}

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
    this._frameMs = 0;
    this._activation = 0;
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
    this._intersection = null;
    this._visible = true;
    this._active = false;
    this._onVisibility = () => this._syncActivity();
    this.getAudioLevels = null;

    _bindPointerOnce();
  }

  setAudioLevelsProvider(fn) {
    this.getAudioLevels = typeof fn === "function" ? fn : null;
  }

  triggerReaction(duration = 1.45) {
    this._reactionTimer = Math.max(this._reactionTimer, duration);
    const impulse = _accessibility.reducedMotion ? 0.35 : 1.4;
    this._tailL.vel -= impulse;
    this._tailR.vel += impulse;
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
    document.addEventListener("visibilitychange", this._onVisibility);
    if (typeof IntersectionObserver !== "undefined") {
      this._visible = false;
      this._intersection = new IntersectionObserver(([entry]) => {
        this._visible = entry.isIntersecting;
        this._syncActivity();
      });
      this._intersection.observe(this.canvas);
    }
    this._syncActivity();
  }

  _syncActivity() {
    const active = this._running && this._visible && !document.hidden;
    if (active === this._active) return;
    this._active = active;
    const activation = ++this._activation;
    if (!active) {
      cancelAnimationFrame(this._raf);
      this._raf = 0;
      this._resizeObserver?.disconnect();
      this._resizeObserver = null;
      // The full-size editor keeps its live calibration between preview sessions.
      if (this.cropMode !== "full") this.canvas.width = this.canvas.height = 1;
      _activeRigs--;
      if (_activeRigs === 0 && this.cropMode !== "full") {
        if (document.hidden) releaseMascotRigNow();
        else _releaseTimer = setTimeout(releaseUnusedRig, 15000);
      }
      return;
    }
    ++_activeRigs;
    clearTimeout(_releaseTimer);
    this._lastTs = performance.now();
    this._frameMs = 0;
    this._attachResizeObserver();
    loadMascotRigAssets()
      .then(() => {
        if (activation === this._activation) this._loop(performance.now());
      })
      .catch((err) => {
        if (activation !== this._activation) return;
        console.warn("Mascot rig unavailable", err);
        this.stop();
      });
  }

  stop() {
    this._running = false;
    document.removeEventListener("visibilitychange", this._onVisibility);
    this._intersection?.disconnect();
    this._intersection = null;
    this._syncActivity();
  }

  _attachResizeObserver() {
    if (this._resizeObserver || typeof ResizeObserver === "undefined") return;
    const target = this.canvas.parentElement || this.canvas;
    this._resizeObserver = new ResizeObserver(() => {
      if (this._active && _rigAssets) {
        this._render();
      }
    });
    this._resizeObserver.observe(target);
  }

  _syncCanvasResolution() {
    const perfProfile = typeof document !== "undefined" ? document.body?.dataset?.perfProfile || "balanced" : "balanced";
    const maxDpr = perfProfile === "quality" ? 2 : perfProfile === "lite" ? 1 : 1.5;
    const dpr = Math.min(maxDpr, window.devicePixelRatio || 1);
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
    if (!this._active) return;
    if (!this.canvas.isConnected) {
      this.stop();
      return;
    }
    this._raf = requestAnimationFrame((nextTs) => this._loop(nextTs));
    if (document.hidden) {
      this._lastTs = ts;
      return;
    }
    if (ts - this._lastTs < this._frameMs - 0.5) return;
    const dt = Math.min(0.08, Math.max(0.001, (ts - this._lastTs) / 1000));
    this._lastTs = ts;
    this._time += dt;

    if (!_rigAssets) return;
    this._update(dt);
    this._render();
  }

  _update(dt) {
    const state = this.getState ? this.getState() : { mood: "dj", isPlaying: false };
    const mood = state.mood || "dj";
    const reduced = Boolean(_accessibility.reducedMotion) || Boolean(window.matchMedia?.("(prefers-reduced-motion: reduce)")?.matches);
    const perfProfile = typeof document !== "undefined" ? document.body?.dataset?.perfProfile || "balanced" : "balanced";
    const moving = state.isPlaying || this.demoBeat || this._reactionTimer > 0;
    let targetFps = 30;
    if (reduced || perfProfile === "lite") {
      targetFps = moving ? 15 : 8;
    } else if (perfProfile === "quality") {
      targetFps = moving ? 60 : 15;
    } else {
      targetFps = moving ? 30 : 12;
    }
    if (_accessibility.maxFps > 0) {
      targetFps = Math.min(targetFps, _accessibility.maxFps);
    }
    this._frameMs = 1000 / Math.max(8, targetFps);
    const motionScale = reduced ? 0.28 : 1.0;

    if (this._reactionTimer > 0) {
      this._reactionTimer = Math.max(0, this._reactionTimer - dt);
    }

    // Audio reactivity: Web Audio / Rust PCM (`bands`), libmpv (`energy`), or clean `idle`
    const rawAudio = this.getAudioLevels ? this.getAudioLevels() : getMascotAudioLevels();
    const audio = normalizeMascotAudioInput(rawAudio, {
      isPlaying: Boolean(state.isPlaying),
      demoBeat: this.demoBeat,
      time: this._time,
    });
    const targetBass = audio.mode === "energy" ? audio.energy * 0.68 : audio.bass;
    const targetMid = audio.mode === "energy" ? 0 : audio.mid;

    const attack = 1 - Math.exp(-18 * dt);
    const release = 1 - Math.exp(-7 * dt);
    this._bassSmooth += (targetBass - this._bassSmooth) * (targetBass > this._bassSmooth ? attack : release);
    this._vocalSmooth += (targetMid - this._vocalSmooth) * (targetMid > this._vocalSmooth ? attack : release);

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
