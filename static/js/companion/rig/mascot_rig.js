import { normalizeMascotAudioInput } from "./mascot_reactions.js";
import { MascotEmotionEngine } from "./mascot_emotion.js";
import { normalizeLipPulse } from "../assistant_voice.js";
import { normalizeGesture, normalizeMood } from "../bridge/contract.js";
import { buildCapabilityProfile } from "../bridge/rig_capabilities.js";

const _IDLE_AUDIO_LEVELS = Object.freeze({ bass: 0, mid: 0, high: 0, energy: 0, active: false, mode: "idle" });
let _defaultAudioProvider = null;

export function setDefaultMascotAudioProvider(fn) {
  _defaultAudioProvider = typeof fn === "function" ? fn : null;
}

export function getDefaultMascotAudioLevels() {
  return _defaultAudioProvider ? _defaultAudioProvider() : _IDLE_AUDIO_LEVELS;
}

const DEFAULT_RIG_BASE = new URL("../../../assets/mascot-rig/", import.meta.url).href;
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

// Advance the deadline from the previous slot. Starting over from each
// actual refresh locks a 60 fps target to 48 fps on a 144 Hz display.
export const AVATAR_FRAME_TOLERANCE_MS = 2;

export function nextAvatarFrame(now, due, interval) {
  return due > 0 && due <= now + AVATAR_FRAME_TOLERANCE_MS && now - due < interval
    ? due + interval : now + interval;
}

export function avatarFrameInterval(moving, reduced, profile, maxFps, idleSeconds) {
  const quality = profile === "quality";
  const lite = profile === "lite" || reduced;
  const automatic = moving ? (lite ? 15 : quality ? 60 : 30) : (lite ? 8 : quality ? 15 : 12);
  let fps = maxFps > 0 ? (moving ? maxFps : Math.min(15, maxFps)) : automatic;
  if (reduced) fps = Math.min(fps, moving ? 15 : 8);
  if (!moving && idleSeconds > 5) fps = Math.min(fps, 9);
  return 1000 / fps;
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
const _pointer = { x: 0, y: 0, active: false, externalAt: 0 };
let _pointerBound = false;

function _nowMs() {
  return typeof performance !== "undefined" && typeof performance.now === "function"
    ? performance.now()
    : Date.now();
}

function _isPointerActive() {
  return _pointer.active && (_pointer.externalAt === 0 || (_nowMs() - _pointer.externalAt) < 4000);
}

export function setExternalPointer(x, y, active = true) {
  if (!Number.isFinite(x) || !Number.isFinite(y)) return;
  _pointer.x = Math.max(-1, Math.min(1, Number(x)));
  _pointer.y = Math.max(-1, Math.min(1, Number(y)));
  _pointer.active = Boolean(active);
  _pointer.externalAt = active ? _nowMs() : 0;
}

function _bindPointerOnce() {
  if (_pointerBound || typeof window === "undefined") return;
  _pointerBound = true;
  window.addEventListener(
    "pointermove",
    (ev) => {
      if (_pointer.externalAt > 0 && (_nowMs() - _pointer.externalAt) < 250) return;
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
      if (_pointer.externalAt > 0 && (_nowMs() - _pointer.externalAt) < 4000) return;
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
    this.viewScope = options.viewScope ? `:${options.viewScope}` : "";
    this._paused = false;
    this.onReady = typeof options.onReady === "function" ? options.onReady : null;
    this.onError = typeof options.onError === "function" ? options.onError : null;
    this._readyNotified = false;
    this._viewKey = `playzi.rig2d.view${this.viewScope}:${this.cropMode}`;
    this._defaultZoom = 1.0;
    this._view = this._readSavedView();
    this.hiddenGroups = new Set();
    this.demoBeat = false;
    this._running = false;
    this._raf = 0;
    this._lastTs = 0;
    this._frameMs = 0;
    this._frameDue = 0;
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
    this._reactionKind = "tap";
    this._reactionDuration = 1.45;
    this._happyEyesHold = 0;
    this._happyEyesCooldown = 0;
    this._mouthHold = 0;
    this._mouthState = "mouth_closed";
    this._emotion = new MascotEmotionEngine();
    this._emotionInput = {
      preset: "auto",
      mood: "dj",
      isPlaying: false,
      energy: 0,
      bass: 0,
      mid: 0,
      high: 0,
      pointerActive: false,
      reactionActive: false,
      behavior: null,
    };
    this._idleSeconds = 0;
    this._resizeObserver = null;
    this._cssW = 0;
    this._cssH = 0;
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

  getCapabilityProfile() {
    return buildCapabilityProfile({ engine: "rig2d", packId: _activePackId || "default" });
  }

  _readSavedView() {
    const fallback = { zoom: this._defaultZoom, x: 0, y: 0 };
    try {
      if (typeof localStorage === "undefined") return fallback;
      const raw = JSON.parse(localStorage.getItem(this._viewKey));
      if (
        raw &&
        Number.isFinite(raw.zoom) &&
        Number.isFinite(raw.x) &&
        Number.isFinite(raw.y) &&
        raw.zoom >= 0.5 &&
        raw.zoom <= 3.5
      ) {
        return {
          zoom: Math.max(0.5, Math.min(3.5, raw.zoom)),
          x: Math.max(-0.9, Math.min(0.9, raw.x)),
          y: Math.max(-0.9, Math.min(0.9, raw.y)),
        };
      }
    } catch (_) {}
    return fallback;
  }

  _saveView() {
    try {
      if (typeof localStorage === "undefined") return;
      localStorage.setItem(this._viewKey, JSON.stringify(this._view));
    } catch (_) {}
  }

  getView() {
    return { ...this._view, cropMode: this.cropMode, defaultZoom: this._defaultZoom };
  }

  setCropMode(mode) {
    const next = mode === "full" ? "full" : "bust";
    if (this.cropMode === next) return this.getView();
    this.cropMode = next;
    this._viewKey = `playzi.rig2d.view${this.viewScope}:${this.cropMode}`;
    this._view = this._readSavedView();
    if (this._active && _rigAssets) {
      this._render();
    }
    return this.getView();
  }

  adjustView({ zoomDelta = 0, zoom = null, dx = 0, dy = 0, reset = false } = {}) {
    if (reset) {
      this._view = { zoom: this._defaultZoom, x: 0, y: 0 };
    } else {
      if (typeof zoom === "number" && Number.isFinite(zoom)) {
        this._view.zoom = Math.max(0.5, Math.min(3.5, zoom));
      } else if (zoomDelta) {
        this._view.zoom = Math.max(0.5, Math.min(3.5, Math.round((this._view.zoom + zoomDelta) * 100) / 100));
      }
      if (dx) {
        this._view.x = Math.max(-0.9, Math.min(0.9, this._view.x + dx));
      }
      if (dy) {
        this._view.y = Math.max(-0.9, Math.min(0.9, this._view.y + dy));
      }
    }
    this._saveView();
    if (this._active && _rigAssets) {
      this._render();
    }
    return this.getView();
  }

  triggerReaction(duration = 1.45, kind = "tap", options = null) {
    let cleanKind = normalizeGesture(kind, "tap");
    const complexEmotion = options?.complexEmotion ? String(options.complexEmotion).trim().toLowerCase() : "";
    if (cleanKind === "none" && complexEmotion) {
      const complexFallback = {
        flustered: "shy",
        scared: "surprised",
        starstruck: "surprised",
        awkward: "thinking",
        smug: "wink",
        nervous_hype: "hype",
        melancholic: "sleep",
        deadpan: "nod",
      };
      cleanKind = complexFallback[complexEmotion] || "none";
    }
    if (cleanKind === "none") {
      return {
        engine: "rig2d",
        gesture: "none",
        complexEmotion: complexEmotion || null,
        matchedExpression: null,
        matchedMotion: null,
        proceduralUsed: false,
      };
    }
    const dur = Math.max(0.3, Number(duration) || 1.45);
    this._reactionKind = cleanKind;
    this._reactionDuration = dur;
    this._reactionTimer = Math.max(this._reactionTimer, dur);
    const scale = _accessibility.reducedMotion ? 0.35 : 1.0;
    const impulseMap = {
      hype: 2.1,
      surprised: 2.3,
      nod: 1.1,
      wink: 1.3,
      pet: 0.9,
      shy: 0.7,
      thinking: 0.45,
      sleep: 0.2,
      tap: 1.4,
    };
    const impulse = (impulseMap[cleanKind] ?? 1.4) * scale;
    this._tailL.vel -= impulse;
    this._tailR.vel += impulse;
    return {
      engine: "rig2d",
      gesture: cleanKind,
      matchedExpression: null,
      matchedMotion: null,
      proceduralUsed: true,
    };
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

  setPaused(paused) {
    const next = Boolean(paused);
    if (this._paused === next) return;
    this._paused = next;
    if (!next && this.canvas?.isConnected) {
      this._visible = true;
    }
    this._syncActivity();
  }

  _syncActivity() {
    const active = this._running && this._visible && !document.hidden && !this._paused;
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
    this._frameDue = 0;
    this._attachResizeObserver();
    loadMascotRigAssets()
      .then(() => {
        if (activation !== this._activation) return;
        this._render();
        if (!this._readyNotified) {
          this._readyNotified = true;
          this.onReady?.(this);
        }
        this._loop(performance.now());
      })
      .catch((err) => {
        if (activation !== this._activation) return;
        console.warn("Mascot rig unavailable", err);
        this.onError?.(err);
        this.stop();
      });
  }

  isReady() {
    return Boolean(this._readyNotified && this._running);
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
    this._resizeObserver = new ResizeObserver((entries) => {
      const cr = entries?.[0]?.contentRect;
      if (cr && cr.width >= 2 && cr.height >= 2) {
        this._cssW = Math.round(cr.width);
        this._cssH = Math.round(cr.height);
      } else {
        const rect = target.getBoundingClientRect?.();
        if (rect && rect.width >= 2 && rect.height >= 2) {
          this._cssW = Math.round(rect.width);
          this._cssH = Math.round(rect.height);
        }
      }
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
    if (this._cssW < 2 || this._cssH < 2) {
      const host = this.canvas.parentElement || this.canvas;
      const rect = host.getBoundingClientRect();
      if (!rect || rect.width < 2 || rect.height < 2) {
        return null;
      }
      this._cssW = Math.round(rect.width);
      this._cssH = Math.round(rect.height);
    }
    const targetW = Math.max(2, Math.round(this._cssW * dpr));
    const targetH = Math.max(2, Math.round(this._cssH * dpr));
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
    if (ts + AVATAR_FRAME_TOLERANCE_MS < this._frameDue) return;
    const dt = Math.min(0.08, Math.max(0.001, (ts - this._lastTs) / 1000));
    this._lastTs = ts;
    this._time += dt;

    if (!_rigAssets) return;
    const state = this.getState?.() ?? { mood: "dj", isPlaying: false };
    this._update(dt, state);
    this._frameDue = nextAvatarFrame(ts, this._frameDue, this._frameMs);
    this._render(state);
  }

  _update(dt, state = this.getState?.()) {
    const mood = normalizeMood(state?.mood, "dj");
    const isPlaying = Boolean(state?.isPlaying);
    const behavior = state?.behavior && typeof state.behavior === "object" ? state.behavior : null;
    const assistantState = behavior && typeof behavior.assistantState === "string" ? behavior.assistantState : "idle";
    const reduced = Boolean(_accessibility.reducedMotion) || Boolean(window.matchMedia?.("(prefers-reduced-motion: reduce)")?.matches);
    const perfProfile = typeof document !== "undefined" ? document.body?.dataset?.perfProfile || "balanced" : "balanced";
    const pointerActive = _isPointerActive();
    const moving = isPlaying || this.demoBeat || this._reactionTimer > 0 || assistantState !== "idle" || pointerActive;
    if (!moving) {
      this._idleSeconds += dt;
    } else {
      this._idleSeconds = 0;
    }

    this._frameMs = avatarFrameInterval(moving, reduced, perfProfile, _accessibility.maxFps, this._idleSeconds);

    if (this._reactionTimer > 0) {
      this._reactionTimer = Math.max(0, this._reactionTimer - dt);
    }

    const reactActive = this._reactionTimer > 0;
    const reactKind = reactActive ? this._reactionKind : "none";
    const reactProgress = reactActive
      ? 1 - Math.min(1, this._reactionTimer / Math.max(0.3, this._reactionDuration))
      : 0;
    const reactWave = reactActive ? Math.sin(reactProgress * Math.PI) : 0;

    // Audio reactivity: Web Audio / Rust PCM (`bands`), libmpv (`energy`), or clean `idle`
    const rawAudio = this.getAudioLevels ? this.getAudioLevels() : getDefaultMascotAudioLevels();
    const audio = normalizeMascotAudioInput(rawAudio, {
      isPlaying,
      demoBeat: this.demoBeat,
      time: this._time,
    });
    const targetBass = audio.mode === "energy" ? audio.energy * 0.68 : audio.bass;
    const targetMid = audio.mode === "energy" ? 0 : audio.mid;

    const attack = 1 - Math.exp(-18 * dt);
    const release = 1 - Math.exp(-7 * dt);
    this._bassSmooth += (targetBass - this._bassSmooth) * (targetBass > this._bassSmooth ? attack : release);
    this._vocalSmooth += (targetMid - this._vocalSmooth) * (targetMid > this._vocalSmooth ? attack : release);

    // Emotion & dynamics engine (zero allocations per frame)
    const ein = this._emotionInput;
    ein.preset = state?.personalityPreset || "auto";
    ein.mood = mood;
    ein.isPlaying = isPlaying || this.demoBeat;
    ein.energy = audio.energy;
    ein.bass = audio.bass;
    ein.mid = audio.mid;
    ein.high = audio.high;
    ein.pointerActive = pointerActive;
    ein.reactionActive = reactActive;
    ein.behavior = behavior;
    const emo = this._emotion.step(dt, ein);

    const motionScale = (reduced ? 0.28 : 1.0) * emo.headAmp;
    const dropScale = 1 + emo.dropBoost * 0.35 - emo.calmBridge * 0.16;

    // Pointer / organic saccade gaze tracking (with gesture overrides)
    let targetLookX = pointerActive ? _pointer.x : emo.saccadeX;
    let targetLookY = pointerActive ? _pointer.y : emo.saccadeY;
    if (mood === "sleep" || reactKind === "sleep") {
      targetLookX = 0;
      targetLookY = 0.28;
    } else if (reactKind === "thinking") {
      targetLookX = 0.55;
      targetLookY = -0.32;
    } else if (reactKind === "shy") {
      targetLookX = -0.38;
      targetLookY = 0.34;
    } else if (mood === "loading") {
      targetLookX = Math.sin(this._time * 1.9) * 0.6;
      targetLookY = -0.15;
    }
    const lookLerp = 1 - Math.exp(-6.5 * dt);
    this._lookX += (targetLookX - this._lookX) * lookLerp;
    this._lookY += (targetLookY - this._lookY) * lookLerp;

    // Differentiated gesture motion impulses
    let gestureTilt = 0;
    let gestureBob = 0;
    let gestureBounce = 0;
    if (reactActive) {
      if (reactKind === "nod") {
        gestureBob = Math.sin(reactProgress * Math.PI * 4) * reactWave * 9.5;
        gestureBounce = Math.sin(reactProgress * Math.PI * 4) * reactWave * 2.2;
      } else if (reactKind === "wink") {
        gestureTilt = 0.055 * reactWave;
        gestureBob = -3.0 * reactWave;
      } else if (reactKind === "hype") {
        gestureTilt = Math.sin(reactProgress * Math.PI * 4) * reactWave * 0.04;
        gestureBob = -Math.abs(Math.sin(reactProgress * Math.PI * 4)) * reactWave * 8.0;
        gestureBounce = -Math.abs(Math.sin(reactProgress * Math.PI * 4)) * reactWave * 4.5;
      } else if (reactKind === "pet" || reactKind === "shy") {
        gestureTilt = Math.sin(reactProgress * Math.PI * 3) * reactWave * (reactKind === "shy" ? 0.032 : 0.048);
        gestureBob = (reactKind === "shy" ? 2.5 : -2.2) * reactWave;
      } else if (reactKind === "thinking") {
        gestureTilt = 0.068 * reactWave;
        gestureBob = -1.5 * reactWave;
      } else if (reactKind === "surprised") {
        const pop = Math.sin(Math.min(1, reactProgress * 2.5) * Math.PI * 0.5) * (1 - reactProgress * 0.65);
        gestureBob = -10.5 * pop;
        gestureBounce = -5.5 * pop;
      } else if (reactKind === "sleep") {
        gestureTilt = 0.04 * reactWave;
        gestureBob = 5.0 * reactWave;
        gestureBounce = 2.0 * reactWave;
      } else {
        gestureTilt = Math.sin(this._time * 7.5) * 0.026;
        gestureBob = -3.5;
      }
    }

    // Head rotation & musical nod (gentle, natural amplitudes modulated by emotion)
    const GrooveSpeed = (mood === "party" ? 3.2 : mood === "hype" ? 2.8 : mood === "dj" ? 2.4 : 1.05) * emo.energyBias;
    const style = behavior?.playbackStyle;
    const musical = style === "music" || style === "soft";
    const rhythm = !style || this.demoBeat || style === "music" ? 1 : style === "soft" ? 0.45 : 0.12;
    const grooveAmp = (isPlaying || this.demoBeat
      ? (mood === "party" ? 0.032 : mood === "sleep" ? 0.012 : 0.024)
      : 0.011) * dropScale * (isPlaying ? rhythm : 1);
    const emotionTiltRad = emo.tiltZ * 0.0065;
    const targetHeadRot =
      (Math.sin(this._time * GrooveSpeed) * grooveAmp + this._lookX * 0.032 + emotionTiltRad + gestureTilt) *
      motionScale;
    this._headRot += (targetHeadRot - this._headRot) * (1 - Math.exp(-8 * dt));

    const breath = Math.sin(this._time * emo.breathRate * 1.45);
    const targetBodyBounce = (breath * 2.6 + this._bassSmooth * 6.5 * dropScale * rhythm + gestureBounce) * motionScale;
    this._bodyBounce += (targetBodyBounce - this._bodyBounce) * (1 - Math.exp(-10 * dt));

    const targetHeadBob =
      (Math.sin(this._time * emo.breathRate * 1.45 - 0.35) * 1.6 + this._bassSmooth * 7.2 * dropScale * rhythm + gestureBob) *
      motionScale;
    this._headBob += (targetHeadBob - this._headBob) * (1 - Math.exp(-12 * dt));

    // Twin-tail spring physics (follow head tilt + bass bounce + drop flare + gentle breeze)
    const breeze = Math.sin(this._time * 1.5) * 0.014;
    const flare = (this._bassSmooth * 0.062 + emo.dropBoost * 0.032) * motionScale;
    const tailTargetL = (-this._headRot * 1.2 - flare + breeze) * motionScale;
    const tailTargetR = (-this._headRot * 1.2 + flare - breeze) * motionScale;
    this._stepSpring(this._tailL, tailTargetL, 46, 5.6, dt);
    this._stepSpring(this._tailR, tailTargetR, 46, 5.6, dt);

    // Natural blink timer (with gaze-shift blink trigger)
    if (this._blinkPhase > 0) {
      this._blinkPhase += dt / 0.15;
      if (this._blinkPhase >= 1) {
        this._blinkPhase = 0;
        this._blinkTimer = Math.random() < 0.16 ? 0.25 : 2.6 + Math.random() * 3.2;
      }
    } else {
      this._blinkTimer -= dt;
      if (this._blinkTimer <= 0 || emo.gazeShiftBlink) {
        this._blinkPhase = 0.001;
      }
    }

    // Happy eyes hysteresis (prevents rapid flicker on beat edges)
    this._happyEyesHold = Math.max(0, this._happyEyesHold - dt);
    this._happyEyesCooldown = Math.max(0, this._happyEyesCooldown - dt);
    if (this._happyEyesHold <= 0 && this._happyEyesCooldown <= 0) {
      const peakHappy =
        (mood === "party" && this._bassSmooth > 0.64) ||
        (mood === "hype" && this._bassSmooth > 0.78) ||
        emo.dropBoost > 0.55;
      if (peakHappy) {
        this._happyEyesHold = 0.55;
        this._happyEyesCooldown = 1.6;
      }
    }

    // Lip-sync mouth selection: speaking ALWAYS takes priority over reaction smile so
    // TTS and silent reply cadence visibly animate the mouth.
    this._mouthHold = Math.max(0, this._mouthHold - dt);
    const activeAudio = isPlaying || this.demoBeat;
    if (assistantState === "speaking") {
      const lipFrame = normalizeLipPulse(behavior?.assistantLip);
      if (this._mouthHold <= 0) {
        if (lipFrame) {
          if (lipFrame.viseme === "a") this._mouthState = "mouth_open_a";
          else if (lipFrame.viseme === "o" || lipFrame.viseme === "u") this._mouthState = "mouth_open_o";
          else if (lipFrame.viseme === "e" || lipFrame.viseme === "i") this._mouthState = "mouth_open_e";
          else this._mouthState = "mouth_closed";
          this._mouthHold = 0.045;
        } else {
          const al = emo.assistantLip;
          if (al > 0.52) this._mouthState = "mouth_open_a";
          else if (al > 0.36) this._mouthState = "mouth_open_o";
          else if (al > 0.18) this._mouthState = "mouth_open_e";
          else this._mouthState = "mouth_closed";
          this._mouthHold = 0.09;
        }
      }
    } else if (reactActive) {
      if (reactKind === "surprised") this._mouthState = "mouth_open_o";
      else if (reactKind === "thinking" || reactKind === "sleep") this._mouthState = "mouth_closed";
      else this._mouthState = "mouth_smile";
    } else if (mood === "sleep" || mood === "loading" || mood === "confused" || !activeAudio) {
      this._mouthState = "mouth_closed";
    } else if (!this.demoBeat && style && (!musical || !state.hasSyncedLyric || !state.lyricText?.trim() || state.lyricText.trim() === "♪")) {
      this._mouthState = musical ? "mouth_smile" : "mouth_closed";
    } else if (this._mouthHold <= 0) {
      const v = this._vocalSmooth;
      const lyricText = typeof state?.lyricText === "string" ? state.lyricText.trim() : "";
      const singingSynced = Boolean(state?.hasSyncedLyric && lyricText && lyricText !== "♪");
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

  getMouthAnchor() {
    const cssW = Math.max(64, Math.round(this.canvas?.clientWidth || this.canvas?.width || 240));
    const cssH = Math.max(64, Math.round(this.canvas?.clientHeight || this.canvas?.height || 280));
    if (!_rigAssets?.config?.pivots) {
      return {
        x: cssW * 0.5,
        y: cssH * 0.42,
        headTopY: cssH * 0.18,
        headHalfW: Math.min(cssW * 0.18, 46),
        width: cssW,
        height: cssH,
        ready: false,
      };
    }
    const S = 768;
    const zoom = Math.max(0.5, Math.min(3.5, Number(this._view?.zoom) || 1));
    const panX = Number(this._view?.x) || 0;
    const panY = Number(this._view?.y) || 0;
    const scale = this.cropMode === "bust"
      ? Math.min(cssW / (S * 0.76), cssH / (S * 0.58)) * zoom
      : Math.min(cssW / S, cssH / S) * 1.02 * zoom;
    const offsetX = cssW * (0.5 + panX) - S * 0.5 * scale;
    const offsetY = this.cropMode === "bust"
      ? cssH * (0.5 + panY) - S * 0.355 * scale
      : cssH * (0.5 + panY) - S * 0.5 * scale;
    const pivots = _rigAssets.config.pivots;
    const mouthPx = (pivots.mouth?.[0] ?? 0.5) * S;
    const mouthPy = (pivots.mouth?.[1] ?? 0.425) * S + (this._headBob || 0) * 0.6;
    const headTopPy = (pivots.headTop?.[1] ?? 0.13) * S + (this._headBob || 0) * 0.6;
    return {
      x: Math.max(16, Math.min(cssW - 16, offsetX + mouthPx * scale)),
      y: Math.max(16, Math.min(cssH - 16, offsetY + mouthPy * scale)),
      headTopY: Math.max(8, Math.min(cssH - 24, offsetY + headTopPy * scale)),
      headHalfW: Math.max(24, Math.min(cssW * 0.24, S * scale * 0.17)),
      width: cssW,
      height: cssH,
      ready: true,
    };
  }

  _drawLayer(ctx, id, size, groupId) {
    if (this.hiddenGroups.has(groupId)) return;
    const img = _rigAssets?.images?.[id];
    if (!img) return;
    drawRigLayerWithTransform(ctx, img, id, size, _rigAssets?.config);
  }

  _render(state = this.getState?.() ?? { mood: "dj", isPlaying: false }) {
    const dims = this._syncCanvasResolution();
    if (!dims) return;
    const { w, h } = dims;
    const ctx = this.ctx;
    ctx.clearRect(0, 0, w, h);

    const mood = normalizeMood(state.mood, "dj");
    const S = 768; // canonical internal coordinate space

    // Framing: contain-fit "bust" keeps head + headphones + upper bust consistently framed at any stage ratio
    const zoom = Math.max(0.5, Math.min(3.5, Number(this._view?.zoom) || 1));
    const panX = Number(this._view?.x) || 0;
    const panY = Number(this._view?.y) || 0;
    ctx.save();
    if (this.cropMode === "bust") {
      const scale = Math.min(w / (S * 0.76), h / (S * 0.58)) * zoom;
      const offsetX = w * (0.5 + panX) - S * 0.5 * scale;
      const offsetY = h * (0.5 + panY) - S * 0.355 * scale;
      ctx.translate(offsetX, offsetY);
      ctx.scale(scale, scale);
    } else {
      const scale = Math.min(w / S, h / S) * 1.02 * zoom;
      const offsetX = w * (0.5 + panX) - S * 0.5 * scale;
      const offsetY = h * (0.5 + panY) - S * 0.5 * scale;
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
    const reactActive = this._reactionTimer > 0;
    const isSleepEyes = mood === "sleep" || (reactActive && this._reactionKind === "sleep");
    const isHappyEyes = !isSleepEyes && (
      (reactActive && this._reactionKind !== "surprised" && this._reactionKind !== "thinking") ||
      this._happyEyesHold > 0
    );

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
        ctx.globalAlpha = Math.min(1, 0.22 + this._bassSmooth * 0.85 + (reactActive ? 0.35 : 0));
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
