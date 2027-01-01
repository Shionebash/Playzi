import { getDefaultMascotAudioLevels, getMascotAccessibility, avatarFrameInterval, nextAvatarFrame, AVATAR_FRAME_TOLERANCE_MS } from "./mascot_rig.js";
import { MascotEmotionEngine, stepSpring } from "./mascot_emotion.js";
import { createAdditivePerformanceRunner } from "./additive_performance.js";
import { evaluateLayerEnvelope, fadeOutLayer, resolveComplexEmotionRecipe } from "./complex_emotions.js";
import { normalizeLipPulse } from "../assistant_voice.js";
import { normalizeComplexEmotion, normalizeGesture, normalizeMood } from "../bridge/contract.js";
import {
  buildCapabilityProfile,
  classifyLive2DAnimations,
  resolveLive2DParamMap,
  scaleCanonicalParam,
} from "../bridge/rig_capabilities.js";

let _live2dLogger = null;

export function setLive2DLogger(fn) {
  _live2dLogger = typeof fn === "function" ? fn : null;
}

function _logLive2d(event, payload) {
  try {
    _live2dLogger?.(event, payload);
  } catch (_) {}
}

const PNG_SIG = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];

export function parsePngDimensions(bufferOrBytes) {
  if (!bufferOrBytes) return null;
  let bytes;
  if (bufferOrBytes instanceof Uint8Array) {
    bytes = bufferOrBytes;
  } else if (ArrayBuffer.isView(bufferOrBytes)) {
    bytes = new Uint8Array(bufferOrBytes.buffer, bufferOrBytes.byteOffset, bufferOrBytes.byteLength);
  } else if (bufferOrBytes instanceof ArrayBuffer) {
    bytes = new Uint8Array(bufferOrBytes);
  } else {
    return null;
  }
  if (bytes.length < 24) return null;
  for (let i = 0; i < PNG_SIG.length; i += 1) {
    if (bytes[i] !== PNG_SIG[i]) return null;
  }
  // Check IHDR chunk type at bytes 12..16
  if (bytes[12] !== 0x49 || bytes[13] !== 0x48 || bytes[14] !== 0x44 || bytes[15] !== 0x52) {
    return null;
  }
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const width = view.getUint32(16, false);
  const height = view.getUint32(20, false);
  if (!width || !height) return null;
  return { width, height };
}

export function computeLive2dTextureCap({ perfProfile = "balanced", textureCount = 1 } = {}) {
  const mode = String(perfProfile || "balanced").toLowerCase();
  if (mode === "lite") return 1024;
  if (mode === "quality") return 2048;
  return Number(textureCount) >= 6 ? 1024 : 2048;
}

const _activeTexBatches = new Map();

function _computeResizeOpts(width, height, maxDim) {
  if (!width || !height || Math.max(width, height) <= maxDim) return null;
  const scale = maxDim / Math.max(width, height);
  return {
    resizeWidth: Math.max(1, Math.round(width * scale)),
    resizeHeight: Math.max(1, Math.round(height * scale)),
    resizeQuality: "high",
  };
}

function _isCompanionPackImageUrl(url) {
  if (typeof url !== "string") return false;
  if (!/playzi-companion(?:\.localhost|:\/\/)/i.test(url)) return false;
  return /\.(?:png|webp|jpe?g)(?:[?#].*)?$/i.test(url);
}

function _patchPixiLive2dTextureLoader(PIXI) {
  if (!PIXI?.Texture?.fromURL || PIXI.Texture._playziLive2dTexPatched) return;
  PIXI.Texture._playziLive2dTexPatched = true;
  const origFromURL = PIXI.Texture.fromURL.bind(PIXI.Texture);
  PIXI.Texture.fromURL = function playziFromURL(url, options) {
    if (
      !_isCompanionPackImageUrl(url)
      || typeof fetch !== "function"
      || typeof createImageBitmap !== "function"
      || typeof PIXI.BaseTexture !== "function"
    ) {
      return origFromURL(url, options);
    }
    const dir = url.slice(0, url.lastIndexOf("/") + 1);
    let batch = _activeTexBatches.get(dir);
    if (!batch) {
      batch = { count: 0 };
      _activeTexBatches.set(dir, batch);
      setTimeout(() => {
        if (_activeTexBatches.get(dir) === batch) _activeTexBatches.delete(dir);
      }, 0);
    }
    batch.count += 1;
    const currentBatch = batch;
    return (async () => {
      try {
        const resp = await fetch(url);
        if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
        const blob = await resp.blob();
        await Promise.resolve();
        const headerBuf = await blob.slice(0, 24).arrayBuffer();
        const dims = parsePngDimensions(headerBuf);
        const perfProfile = typeof document !== "undefined"
          ? (document.body?.dataset?.perfProfile || "balanced")
          : "balanced";
        const maxDim = computeLive2dTextureCap({ perfProfile, textureCount: currentBatch.count });
        const resizeOpts = dims ? _computeResizeOpts(dims.width, dims.height, maxDim) : null;
        let bitmap = resizeOpts
          ? await createImageBitmap(blob, resizeOpts)
          : await createImageBitmap(blob);
        if (!dims && Math.max(bitmap.width, bitmap.height) > maxDim) {
          const fallbackResize = _computeResizeOpts(bitmap.width, bitmap.height, maxDim);
          if (fallbackResize) {
            const resized = await createImageBitmap(bitmap, fallbackResize);
            try { bitmap.close?.(); } catch (_) {}
            bitmap = resized;
          }
        }
        const mipmap = perfProfile === "lite" ? PIXI.MIPMAP_MODES?.OFF : PIXI.MIPMAP_MODES?.POW2;
        const baseTexture = new PIXI.BaseTexture(bitmap, mipmap !== undefined ? { mipmap } : undefined);
        baseTexture._playziBitmap = bitmap;
        baseTexture.once?.("dispose", () => {
          try { bitmap.close?.(); } catch (_) {}
        });
        return new PIXI.Texture(baseTexture);
      } catch (_) {
        return origFromURL(url, options);
      }
    })();
  };
}

const PIXI_VENDOR_URL = new URL("../../vendor/pixi.min.js", import.meta.url).href;
const LIVE2D_VENDOR_URL = new URL("../../vendor/pixi-live2d-cubism4.min.js", import.meta.url).href;

let _vendorPromise = null;
let _corePromise = null;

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

export function companionRuntimeUrl() {
  const isWin = typeof navigator !== "undefined" && /win/i.test(navigator.userAgent || "");
  if (isWin) {
    return "http://playzi-companion.localhost/_runtime/live2dcubismcore.min.js";
  }
  return "playzi-companion://localhost/_runtime/live2dcubismcore.min.js";
}

function _loadScript(src) {
  return new Promise((resolve, reject) => {
    const s = document.createElement("script");
    s.src = src;
    s.async = false;
    s.onload = () => resolve();
    s.onerror = () => {
      s.remove();
      reject(new Error(`No se pudo cargar script: ${src}`));
    };
    document.head.appendChild(s);
  });
}

async function _ensureCubismCore() {
  if (typeof window !== "undefined" && window.Live2DCubismCore) return;
  if (!_corePromise) {
    const url = companionRuntimeUrl();
    _corePromise = _loadScript(url).then(() => {
      if (!window.Live2DCubismCore) {
        throw new Error("live2dcubismcore.min.js no expuso Live2DCubismCore");
      }
    }).catch((err) => {
      _corePromise = null;
      throw err;
    });
  }
  return _corePromise;
}

function _patchPixiUnsafeEval(PIXI) {
  const ShaderSystem = PIXI?.ShaderSystem;
  if (!ShaderSystem || ShaderSystem.prototype._playziUnsafeEvalPatched) return;
  ShaderSystem.prototype._playziUnsafeEvalPatched = true;
  ShaderSystem.prototype.systemCheck = function systemCheck() {};

  const uploadSingle = (gl, type, loc, v, cv, renderer, syncData) => {
    if (v === undefined || v === null) return;
    switch (type) {
      case "float":
        if (v !== cv.value) {
          cv.value = v;
          gl.uniform1f(loc, v);
        }
        break;
      case "vec2":
        if (v.x !== undefined) {
          gl.uniform2f(loc, v.x, v.y);
        } else {
          gl.uniform2fv(loc, v);
        }
        break;
      case "vec3":
        gl.uniform3fv(loc, v);
        break;
      case "vec4":
        if (v.width !== undefined) {
          gl.uniform4f(loc, v.x, v.y, v.width, v.height);
        } else {
          gl.uniform4fv(loc, v);
        }
        break;
      case "int":
      case "bool":
        if (v !== cv.value) {
          cv.value = v;
          gl.uniform1i(loc, v);
        }
        break;
      case "uint":
        if (v !== cv.value) {
          cv.value = v;
          gl.uniform1ui?.(loc, v);
        }
        break;
      case "ivec2":
      case "bvec2":
        gl.uniform2iv(loc, v);
        break;
      case "ivec3":
      case "bvec3":
        gl.uniform3iv(loc, v);
        break;
      case "ivec4":
      case "bvec4":
        gl.uniform4iv(loc, v);
        break;
      case "mat2":
        gl.uniformMatrix2fv(loc, false, v);
        break;
      case "mat3":
        gl.uniformMatrix3fv(loc, false, typeof v.toArray === "function" ? v.toArray(true) : v);
        break;
      case "mat4":
        gl.uniformMatrix4fv(loc, false, typeof v.toArray === "function" ? v.toArray(true) : v);
        break;
      case "sampler2D":
      case "samplerCube":
      case "sampler2DArray": {
        const unit = syncData.textureCount++;
        renderer.texture.bind(v, unit);
        if (cv.value !== unit) {
          cv.value = unit;
          gl.uniform1i(loc, unit);
        }
        break;
      }
      default:
        break;
    }
  };

  const uploadArray = (gl, type, loc, v, renderer, syncData) => {
    if (v === undefined || v === null) return;
    switch (type) {
      case "float":
        gl.uniform1fv(loc, v);
        break;
      case "vec2":
        gl.uniform2fv(loc, v);
        break;
      case "vec3":
        gl.uniform3fv(loc, v);
        break;
      case "vec4":
        gl.uniform4fv(loc, v);
        break;
      case "int":
      case "bool":
        gl.uniform1iv(loc, v);
        break;
      case "ivec2":
      case "bvec2":
        gl.uniform2iv(loc, v);
        break;
      case "ivec3":
      case "bvec3":
        gl.uniform3iv(loc, v);
        break;
      case "ivec4":
      case "bvec4":
        gl.uniform4iv(loc, v);
        break;
      case "mat2":
        gl.uniformMatrix2fv(loc, false, v);
        break;
      case "mat3":
        gl.uniformMatrix3fv(loc, false, v);
        break;
      case "mat4":
        gl.uniformMatrix4fv(loc, false, v);
        break;
      case "sampler2D":
      case "samplerCube":
      case "sampler2DArray": {
        const units = new Int32Array(v.length);
        for (let i = 0; i < v.length; i++) {
          const unit = syncData.textureCount++;
          renderer.texture.bind(v[i], unit);
          units[i] = unit;
        }
        gl.uniform1iv(loc, units);
        break;
      }
      default:
        break;
    }
  };

  ShaderSystem.prototype.syncUniforms = function syncUniformsNoEval(group, glProgram, syncData) {
    const { shader, renderer } = this;
    const gl = renderer.gl;
    const uniformData = shader.program.uniformData;
    const glUniformData = glProgram.uniformData;
    const uniforms = group.uniforms;

    for (const name in uniforms) {
      const value = uniforms[name];
      const data = uniformData[name];
      const glData = glUniformData[name];
      if (data && glData) {
        if (data.size === 1 && !data.isArray) {
          uploadSingle(gl, data.type, glData.location, value, glData, renderer, syncData);
        } else {
          uploadArray(gl, data.type, glData.location, value, renderer, syncData);
        }
      } else if (value && value.group) {
        if (value.ubo) {
          renderer.shader.syncUniformBufferGroup(value, name);
        } else {
          renderer.shader.syncUniformGroup(value, syncData);
        }
      }
    }
  };
}

async function _ensureLive2DVendor() {
  await _ensureCubismCore();
  if (window.PIXI?.live2d?.Live2DModel) {
    _patchPixiUnsafeEval(window.PIXI);
    _patchPixiLive2dTextureLoader(window.PIXI);
    return window.PIXI;
  }
  if (!_vendorPromise) {
    _vendorPromise = (async () => {
      if (!window.PIXI) {
        await _loadScript(PIXI_VENDOR_URL);
      }
      if (!window.PIXI) {
        throw new Error("PIXI no disponible tras cargar pixi.min.js");
      }
      _patchPixiUnsafeEval(window.PIXI);
      _patchPixiLive2dTextureLoader(window.PIXI);
      if (!window.PIXI.live2d?.Live2DModel) {
        await _loadScript(LIVE2D_VENDOR_URL);
      }
      if (!window.PIXI.live2d?.Live2DModel) {
        throw new Error("pixi-live2d-display no disponible");
      }
      return window.PIXI;
    })().catch((err) => {
      _vendorPromise = null;
      throw err;
    });
  }
  return _vendorPromise;
}

export function replaceCanvasFresh(oldCanvas) {
  if (!oldCanvas || !oldCanvas.parentNode) return oldCanvas;
  const fresh = document.createElement("canvas");
  for (const attr of Array.from(oldCanvas.attributes)) {
    fresh.setAttribute(attr.name, attr.value);
  }
  oldCanvas.parentNode.replaceChild(fresh, oldCanvas);
  return fresh;
}

function _encodeModelUrl(baseUrl, modelFile) {
  const cleanBase = baseUrl.endsWith("/") ? baseUrl : `${baseUrl}/`;
  const encodedPath = String(modelFile || "")
    .split("/")
    .map((seg) => encodeURIComponent(seg))
    .join("/");
  return `${cleanBase}${encodedPath}`;
}

const _MOTION_FALLBACKS = Object.freeze({
  pet: ["pet", "tap"],
  shy: ["shy", "pet", "tap"],
  hype: ["hype", "party"],
  party: ["party", "hype"],
  surprised: ["surprised", "party", "hype", "tap"],
  thinking: ["thinking", "loading", "confused", "tap"],
  nod: ["nod", "tap"],
  wink: ["wink", "tap", "hype"],
  sleep: ["sleep", "chill"],
  tap: ["tap", "hype"],
  idle: ["idle"],
});

const _EXPR_FALLBACKS = Object.freeze({
  pet: ["pet", "shy", "hype"],
  shy: ["shy", "pet"],
  hype: ["hype", "party"],
  party: ["party", "hype"],
  surprised: ["surprised", "party", "hype"],
  thinking: ["thinking"],
  nod: ["nod", "hype", "default"],
  wink: ["wink", "hype"],
  sleep: ["sleep", "chill"],
  chill: ["chill", "default"],
  focus: ["focus", "default"],
  dj: ["dj", "default"],
  loading: ["loading", "default"],
  confused: ["confused", "default"],
  idle: ["idle", "default"],
  tap: ["tap", "hype"],
});

export class Live2DCompanionController {
  constructor(canvas, getState, options = {}) {
    this.canvas = canvas;
    this.getState = getState;
    this.packId = options.packId || "default";
    this.baseUrl = options.baseUrl || "";
    this.modelFile = options.modelFile || "";
    this._packOverrides = options.packOverrides || null;
    this.cropMode = options.cropMode === "full" ? "full" : "bust";
    this.viewScope = options.viewScope ? `:${options.viewScope}` : "";
    this.controls = options.controls;
    this.onPet = options.onPet;
    this._viewKey = this._buildViewKey(this.cropMode);
    this._defaultZoom = this._defaultZoomForMode(this.cropMode);
    this._view = { zoom: this._defaultZoom, x: 0, y: 0 };
    this._listeners = new AbortController();
    this.onError = typeof options.onError === "function" ? options.onError : null;
    this.onReady = typeof options.onReady === "function" ? options.onReady : null;
    this._audioProvider = null;
    this._running = false;
    this._disposed = false;
    this._ready = false;
    this._paused = false;
    this._isVisible = true;
    this._visObs = null;
    this._fitRaf = 0;
    this._fitForceRender = false;
    this._saveViewTimer = null;
    this._saveViewDirty = false;
    this._raf = 0;
    this._frameTimer = null;
    this._lastTs = 0;
    this._lastRenderTs = 0;
    this._nextMovingFrame = 0;
    this._lastDt = 1 / 60;
    this._tickErrorLogged = false;
    this._beforeUpdateBound = null;
    this._phase = 0;
    this._reactionLeft = 0;
    this._reactionKind = "tap";
    this._reactionDuration = 1.6;
    this._blinkIn = 2;
    this._doubleBlinkPending = false;
    this._breathPhase = 0;
    this._smoothEnergy = 0;
    this._smoothBass = 0;
    this._lipOpen = 0;
    this._lipForm = 0;
    this._syllablePhase = 0;
    this._smoothPtrX = 0;
    this._smoothPtrY = 0;
    this._emotion = new MascotEmotionEngine();
    this._emotionInput = {
      preset: "auto",
      mood: "idle",
      isPlaying: false,
      energy: 0,
      bass: 0,
      mid: 0,
      high: 0,
      pointerActive: false,
      reactionActive: false,
      behavior: null,
    };
    this._headXSpring = { value: 0, vel: 0 };
    this._headYSpring = { value: 0, vel: 0 };
    this._headZSpring = { value: 0, vel: 0 };
    this._bodyXSpring = { value: 0, vel: 0 };
    this._bodyZSpring = { value: 0, vel: 0 };
    this._eyeXSpring = { value: 0, vel: 0 };
    this._eyeYSpring = { value: 0, vel: 0 };
    this._paramMap = null;
    this._paramIdx = null;
    this._capabilityProfile = null;
    this._idleSeconds = 0;
    this._lastIdleCheckTs = 0;
    this._lastMood = "";
    this._lastMoodMotionAt = 0;
    this._lastIdleMotionAt = 0;
    this._exprRestoreAt = 0;
    this._activeToggles = new Map();
    this._actingSide = 1;
    this._actingStrength = 1;
    this._activeLayeredExprs = [];
    this._additivePerf = createAdditivePerformanceRunner();
    this._exprRotation = new Map();
    this._animations = {
      motions: { idle: [], pet: [], tap: [], hype: [], sleep: [], allInteractive: [] },
      expressions: {},
      motionBuckets: {},
      expressionBuckets: {},
      allExpressions: [],
      allMotionGroups: [],
      expressionCatalog: [],
      motionCatalog: [],
      unmappedExpressions: [],
      unmappedMotions: [],
      mappedExpressionCount: 0,
      hasMotions: false,
      hasExpressions: false,
    };
    this._app = null;
    this._model = null;
    this._resizeObs = null;
    _bindPointerOnce();
  }

  _defaultZoomForMode(mode) {
    return mode === "bust" ? 1.35 : 0.96;
  }

  _buildViewKey(mode) {
    const modeSuffix = mode === "full" ? ":full" : "";
    return `playzi.live2d.view${this.viewScope}:${this.baseUrl}:${this.modelFile}${modeSuffix}`;
  }

  _readSavedView() {
    this._defaultZoom = this._defaultZoomForMode(this.cropMode);
    this._view = { zoom: this._defaultZoom, x: 0, y: 0 };
    try {
      const v = JSON.parse(localStorage.getItem(this._viewKey));
      if (v && v.zoom >= 0.5 && v.zoom <= 6 && [v.zoom, v.x, v.y].every(Number.isFinite)) {
        this._view = { zoom: v.zoom, x: v.x, y: v.y };
      }
    } catch (_) {}
  }

  _saveView() {
    try {
      localStorage.setItem(this._viewKey, JSON.stringify(this._view));
      window.dispatchEvent(new StorageEvent("playzi-live2d-view", { key: this._viewKey }));
      return true;
    } catch (_) {
      return false;
    }
  }

  setCropMode(mode) {
    const next = mode === "full" ? "full" : "bust";
    if (this.cropMode === next) return this._view;
    this.cropMode = next;
    this._viewKey = this._buildViewKey(next);
    this._readSavedView();
    this._fitModel(true);
    return { ...this._view, cropMode: this.cropMode };
  }

  _scheduleFit(forceRender = false) {
    if (forceRender) this._fitForceRender = true;
    if (this._fitRaf || !this._running || this._disposed) return;
    this._fitRaf = requestAnimationFrame(() => {
      const force = this._fitForceRender;
      this._fitRaf = 0;
      this._fitForceRender = false;
      this._fitModel(force);
    });
  }

  _scheduleSaveView() {
    this._saveViewDirty = true;
    if (this._saveViewTimer) clearTimeout(this._saveViewTimer);
    this._saveViewTimer = setTimeout(() => {
      this._saveViewTimer = null;
      if (this._saveViewDirty) {
        this._saveViewDirty = false;
        this._saveView();
      }
    }, 200);
  }

  _cancelFrame() {
    this._nextMovingFrame = 0;
    if (this._frameTimer != null) clearTimeout(this._frameTimer);
    this._frameTimer = null;
    if (this._raf) cancelAnimationFrame(this._raf);
    this._raf = 0;
  }

  _queueFrame(delay = 0) {
    if (this._paused || this._disposed || !this._running || !this._isVisible ||
        this._raf || this._frameTimer != null) return;
    if (delay > 0) {
      this._frameTimer = setTimeout(() => {
        this._frameTimer = null;
        this._queueFrame();
      }, delay);
    } else {
      this._raf = requestAnimationFrame(this._tick);
    }
  }

  setPaused(paused) {
    const next = Boolean(paused);
    if (this._paused === next) return;
    this._paused = next;
    if (next) {
      this._cancelFrame();
    } else if (this._running && !this._disposed && this._app && !this._raf) {
      this._lastTs = performance.now();
      this._lastRenderTs = 0;
      this._scheduleFit(true);
      this._queueFrame();
    }
  }

  isReady() {
    return Boolean(this._ready && this._model && this._app && !this._disposed);
  }

  getView() {
    return { ...this._view, cropMode: this.cropMode, defaultZoom: this._defaultZoom };
  }

  adjustView({ zoomDelta = 0, zoom = null, dx = 0, dy = 0, reset = false } = {}) {
    if (reset) {
      this._view = { zoom: this._defaultZoom, x: 0, y: 0 };
    } else {
      if (typeof zoom === "number" && Number.isFinite(zoom)) {
        this._view.zoom = Math.max(0.5, Math.min(4.0, zoom));
      } else if (zoomDelta) {
        this._view.zoom = Math.max(0.5, Math.min(4.0, Math.round((this._view.zoom + zoomDelta) * 100) / 100));
      }
      if (dx) {
        this._view.x = Math.max(-1.2, Math.min(1.2, this._view.x + dx));
      }
      if (dy) {
        this._view.y = Math.max(-1.2, Math.min(1.2, this._view.y + dy));
      }
    }
    this._scheduleFit(true);
    this._scheduleSaveView();
    return { ...this._view, cropMode: this.cropMode };
  }

  getModelAnimations() {
    return this._animations;
  }

  getCapabilityProfile() {
    return this._capabilityProfile;
  }

  setPackOverrides(overrides) {
    this._packOverrides = overrides && typeof overrides === "object" ? overrides : null;
    return this._catalogModelAnimations();
  }

  previewExpression(name, durationMs = 2500) {
    const model = this._model;
    const exprName = String(name || "").trim();
    if (!model || !exprName || typeof model.expression !== "function") return false;
    try {
      Promise.resolve(model.expression(exprName)).catch(() => {});
      this._exprRestoreAt = durationMs > 0 ? performance.now() + durationMs : 0;
      return true;
    } catch (_) {
      return false;
    }
  }

  previewMotion(group, priority = 3) {
    const model = this._model;
    const groupName = String(group || "").trim();
    if (!model || !groupName || typeof model.motion !== "function") return false;
    try {
      Promise.resolve(model.motion(groupName, undefined, priority)).catch(() => {});
      return true;
    } catch (_) {
      return false;
    }
  }

  setAudioLevelsProvider(fn) {
    this._audioProvider = typeof fn === "function" ? fn : null;
  }

  getActiveToggles() {
    return Array.from(this._activeToggles.keys());
  }

  _pinKey() {
    return "playzi.live2d.pins.v1:" + JSON.stringify([this.packId, this.modelFile]);
  }

  _restorePins() {
    let names;
    try { names = JSON.parse(localStorage.getItem(this._pinKey()) || "[]"); }
    catch { return; }
    if (!Array.isArray(names)) return;
    this._activeToggles.clear();
    for (const name of names) {
      if (typeof name === "string") this.togglePersistentExpression(name, true, false);
    }
    if (this._capabilityProfile) this._capabilityProfile.activeToggles = this.getActiveToggles();
  }

  _savePins() {
    const key = this._pinKey();
    const names = this.getActiveToggles();
    if (this._capabilityProfile) this._capabilityProfile.activeToggles = names;
    try {
      if (names.length) localStorage.setItem(key, JSON.stringify(names));
      else localStorage.removeItem(key);
    } catch { return false; }
    // Storage events reach other WebViews, but not sibling rigs in this one.
    if (typeof window !== "undefined" && window.dispatchEvent) {
      window.dispatchEvent(new CustomEvent("playzi-pins", {detail: {key, source: this}}));
    }
    return true;
  }

  togglePersistentExpression(name, enabled = null, save = true) {
    const query = String(name || "").trim();
    if (!query) return { active: false, activeToggles: this.getActiveToggles() };
    const catalog = Array.isArray(this._animations?.expressionCatalog)
      ? this._animations.expressionCatalog
      : [];
    const qLower = query.toLowerCase();
    const entry = catalog.find(
      (e) => String(e.name || "").toLowerCase() === qLower || String(e.label || "").toLowerCase() === qLower,
    );
    if (!entry || !Array.isArray(entry.params) || entry.params.length === 0) {
      return { active: false, matched: null, activeToggles: this.getActiveToggles() };
    }
    const alreadyActive = this._activeToggles.has(entry.name);
    const shouldEnable = enabled === null ? !alreadyActive : Boolean(enabled);
    if (!shouldEnable) {
      this._activeToggles.delete(entry.name);
      return { active: false, matched: entry.name, label: entry.label, saved: save && this._savePins(), activeToggles: this.getActiveToggles() };
    }
    // Mutual exclusion for poses and props so arms/weapons never overlap.
    if (entry.category === "pose" || entry.category === "prop") {
      for (const [k, v] of this._activeToggles.entries()) {
        if (k !== entry.name && v.category === entry.category) {
          this._activeToggles.delete(k);
        }
      }
    }
    this._activeToggles.set(entry.name, {
      name: entry.name,
      category: entry.category,
      label: entry.label,
      params: entry.params,
    });
    return { active: true, matched: entry.name, label: entry.label, saved: save && this._savePins(), activeToggles: this.getActiveToggles() };
  }

  clearPersistentToggles() {
    this._activeToggles.clear();
    return { saved: this._savePins(), activeToggles: [] };
  }

  _catalogModelAnimations() {
    const mm = this._model?.internalModel?.motionManager;
    const catalog = this._model?.internalModel?.settings?.json?.PlayziCatalog
      || this._model?.settings?.json?.PlayziCatalog
      || null;
    const classified = classifyLive2DAnimations({
      motionDefs: mm?.definitions,
      expressionDefs: mm?.expressionManager?.definitions,
      overrides: this._packOverrides,
      catalog,
    });
    const idleGroups = classified.motionBuckets.idle || [];
    const allInteractive = classified.allMotionGroups.filter((group) => !idleGroups.includes(group));
    if (!allInteractive.length) {
      allInteractive.push(...idleGroups);
    }
    this._animations = {
      ...classified,
      motions: { ...classified.motionBuckets, allInteractive },
      expressions: classified.expressionBuckets,
    };
    this._capabilityProfile = buildCapabilityProfile({
      engine: "live2d",
      packId: this.packId || "default",
      paramMap: this._paramMap,
      animations: classified,
    });
    this._capabilityProfile.activeToggles = this.getActiveToggles();
    return this._capabilityProfile;
  }

  _playModelMotion(bucket, priority = 2) {
    const model = this._model;
    if (!model || !this._animations.hasMotions || getMascotAccessibility().reducedMotion) return null;
    const m = this._animations.motions;
    const candidates = _MOTION_FALLBACKS[bucket] || [bucket];
    let pool = [];
    for (const key of candidates) {
      if (Array.isArray(m[key]) && m[key].length) {
        pool = m[key];
        break;
      }
    }
    if (!pool.length && bucket !== "idle") {
      pool = m.allInteractive || [];
    }
    if (!pool.length || (bucket !== "idle" && pool.every(group => m.idle?.includes(group)))) return null;
    try {
      const group = pool[Math.floor(Math.random() * pool.length)];
      Promise.resolve(model.motion(group, undefined, priority)).catch(() => {});
      return group;
    } catch (_) {
      return null;
    }
  }

  _applyModelExpression(bucket, temporaryMs = 0) {
    const model = this._model;
    if (!model || !this._animations.hasExpressions || typeof model.expression !== "function") return null;
    // Passive mood states never trigger sticky random expressions; return cleanly to neutral.
    if (temporaryMs <= 0 || bucket === "idle" || bucket === "loading") {
      this._exprRestoreAt = 0;
      try {
        model.internalModel?.motionManager?.expressionManager?.resetExpression?.();
      } catch (_) {}
      return null;
    }
    const exprs = this._animations.expressions;
    const candidates = _EXPR_FALLBACKS[bucket] || [bucket];
    let pool = null;
    for (const key of candidates) {
      if (Array.isArray(exprs[key]) && exprs[key].length) {
        pool = exprs[key];
        break;
      }
    }
    if (!pool || !pool.length) {
      return null;
    }
    try {
      const idx = (this._exprRotation.get(bucket) || 0) % pool.length;
      this._exprRotation.set(bucket, idx + 1);
      const pick = pool[idx];
      Promise.resolve(model.expression(pick)).catch(() => {});
      this._exprRestoreAt = performance.now() + temporaryMs;
      return String(pick);
    } catch (_) {
      return null;
    }
  }

  getMouthAnchor() {
    const cssW = Math.max(64, Math.round(this.canvas?.clientWidth || this.canvas?.width || 240));
    const cssH = Math.max(64, Math.round(this.canvas?.clientHeight || this.canvas?.height || 280));
    if (!this._model) {
      return {
        x: cssW * 0.5,
        y: cssH * 0.34,
        headTopY: cssH * 0.18,
        headHalfW: Math.min(cssW * 0.18, 46),
        width: cssW,
        height: cssH,
        ready: false,
      };
    }
    const baseW = Math.max(1, this._model.internalModel?.originalWidth || this._model.width || 1000);
    const baseH = Math.max(1, this._model.internalModel?.originalHeight || this._model.height || 1000);
    const scale = Number(this._model.scale?.x) || 1;
    const scaledH = baseH * scale;
    const anchorY = Number.isFinite(this._model.anchor?.y) ? this._model.anchor.y : 0.5;
    const modelTopY = (Number(this._model.y) || cssH * 0.5) - scaledH * anchorY;
    const headOffsetX = (this._headXSpring?.value || 0) * 0.85 * Math.min(1.5, scale * 1.1);
    const headOffsetY = -(this._headYSpring?.value || 0) * 0.45 * Math.min(1.5, scale * 1.1);
    const mouthLocalRatioY = this.cropMode === "bust" ? 0.24 : 0.215;
    const headTopRatioY = this.cropMode === "bust" ? 0.055 : 0.045;
    const rawX = (Number(this._model.x) || cssW * 0.5) + headOffsetX;
    const rawY = modelTopY + scaledH * mouthLocalRatioY + headOffsetY;
    const rawHeadTopY = modelTopY + scaledH * headTopRatioY + headOffsetY;
    return {
      x: Math.max(16, Math.min(cssW - 16, rawX)),
      y: Math.max(16, Math.min(cssH - 16, rawY)),
      headTopY: Math.max(8, Math.min(cssH - 24, rawHeadTopY)),
      headHalfW: Math.max(24, Math.min(cssW * 0.24, baseW * scale * 0.16)),
      width: cssW,
      height: cssH,
      ready: true,
    };
  }

  triggerReaction(durationSecs = 2.0, kind = "tap", options = null) {
    if (options?.silent && (this._reactionLeft > 0 || getMascotAccessibility().reducedMotion)) return null;
    const cleanKind = normalizeGesture(kind, "tap");
    let requestedExpr = typeof options?.expression === "string" ? options.expression.trim() : "";
    if (options?.silent && requestedExpr && !this._animations?.expressionCatalog?.some(
      entry => entry.usagePolicy === "auto" && String(entry.name || "").toLowerCase() === requestedExpr.toLowerCase()
    )) requestedExpr = "";
    const complexEmotion = normalizeComplexEmotion(options?.complexEmotion);
    const rawIntensity = Number(options?.intensity);
    const intensity = Number.isFinite(rawIntensity) ? Math.max(0.3, Math.min(1.0, rawIntensity)) : 0.85;
    if (cleanKind === "none" && !requestedExpr && !complexEmotion) {
      return {
        engine: "live2d",
        gesture: "none",
        complexEmotion: null,
        matchedExpression: null,
        matchedLayers: [],
        matchedMotion: null,
        proceduralUsed: false,
      };
    }
    this._reactionDuration = Math.max(0.4, Number(durationSecs) || (complexEmotion ? 3.2 : 2.0));
    this._reactionLeft = this._reactionDuration;
    this._reactionKind = cleanKind;
    this._reactionEmotion = complexEmotion;
    this._actingSide *= -1;
    this._actingStrength = 0.5 + intensity * 0.5;
    const model = this._model;
    if (!model) {
      return {
        engine: "live2d",
        gesture: cleanKind,
        complexEmotion,
        matchedExpression: null,
        matchedLayers: [],
        matchedMotion: null,
        proceduralUsed: false,
      };
    }
    const reducedMotion = getMascotAccessibility().reducedMotion;
    if (requestedExpr && Array.isArray(this._animations?.allExpressions) && typeof model.expression === "function") {
      const targetLower = requestedExpr.toLowerCase();
      const exactName = this._animations.allExpressions.find((n) => String(n).toLowerCase() === targetLower);
      if (exactName) {
        const catEntry = Array.isArray(this._animations?.expressionCatalog)
          ? this._animations.expressionCatalog.find((e) => e.name === exactName)
          : null;
        if (options?.persistent || (catEntry && catEntry.usagePolicy === "on_request")) {
          const toggleRes = this.togglePersistentExpression(exactName, options?.enabled ?? true);
          return {
            engine: "live2d",
            gesture: cleanKind,
            complexEmotion: null,
            matchedExpression: toggleRes.matched || exactName,
            matchedLayers: [toggleRes.matched || exactName],
            matchedMotion: null,
            proceduralUsed: false,
          };
        }
      }
    }
    if (reducedMotion) {
      return {
        engine: "live2d",
        gesture: cleanKind,
        complexEmotion,
        matchedExpression: null,
        matchedLayers: [],
        matchedMotion: null,
        proceduralUsed: Boolean(cleanKind !== "none" || complexEmotion),
      };
    }
    const matchedMotion = cleanKind !== "none" && this._animations.motions.allInteractive?.length ? this._playModelMotion(cleanKind, 3) : null;
    if (complexEmotion) {
      const recipe = resolveComplexEmotionRecipe(
        complexEmotion,
        this._animations?.expressionCatalog || [],
        { intensity, durationSecs: this._reactionDuration },
      );
      if (recipe) {
        this._reactionLeft = this._reactionDuration = recipe.durationSecs;
        if (this._exprRestoreAt > 0) {
          this._exprRestoreAt = 0;
          try { model.internalModel?.motionManager?.expressionManager?.resetExpression?.(); } catch (_) {}
        }
        const nowMs = performance.now();
        // Smoothly accelerate fade-out of previous layered expressions (no snapping).
        this._activeLayeredExprs = this._activeLayeredExprs.filter(layer => fadeOutLayer(layer, nowMs));
        for (const layer of recipe.layers) {
          this._activeLayeredExprs.push({ ...layer, startedAt: nowMs });
        }
        this._additivePerf.trigger(recipe.microActing, {
          intensity,
          durationSecs: recipe.durationSecs,
        });
        this._emotion.applyAffectImpulse({
          ...recipe.vadImpulse,
          durationSecs: recipe.durationSecs,
        });
        const matchedLayers = recipe.layers.map((l) => l.name);
        return {
          engine: "live2d",
          gesture: cleanKind,
          complexEmotion: recipe.kind,
          matchedExpression: matchedLayers[0] || null,
          matchedLayers,
          matchedMotion,
          proceduralUsed: true,
        };
      }
    }
    let matchedExpression = null;
    if (requestedExpr && Array.isArray(this._animations?.allExpressions) && typeof model.expression === "function") {
      const targetLower = requestedExpr.toLowerCase();
      const exactName = this._animations.allExpressions.find((n) => String(n).toLowerCase() === targetLower);
      if (exactName) {
        try {
          const nowMs = performance.now();
          this._activeLayeredExprs = this._activeLayeredExprs.filter(layer => fadeOutLayer(layer, nowMs));
          Promise.resolve(model.expression(exactName)).catch(() => {});
          this._exprRestoreAt = performance.now() + Math.round(Math.max(this._reactionDuration, 2.8) * 1000);
          matchedExpression = exactName;
        } catch (_) {}
      }
    }
    if (!matchedExpression && cleanKind !== "none" && !requestedExpr) {
      matchedExpression = this._applyModelExpression(
        cleanKind,
        Math.round(Math.max(this._reactionDuration, 2.4) * 1000),
      );
    }
    return {
      engine: "live2d",
      gesture: cleanKind,
      complexEmotion: null,
      matchedExpression,
      matchedLayers: matchedExpression ? [matchedExpression] : [],
      matchedMotion,
      proceduralUsed: cleanKind !== "none",
    };
  }

  _bindPetting() {
    const canvas = this.canvas;
    let last = 0, travel = 0, direction = 0, cooldown = 0;
    canvas.addEventListener("pointermove", (ev) => {
      if (ev.buttons || ev.timeStamp < cooldown || !ev.movementX) return;
      if (ev.timeStamp - last > 350) travel = 0;
      last = ev.timeStamp;
      const next = Math.sign(ev.movementX);
      const threshold = canvas.clientWidth * 0.14;
      if (next !== direction) {
        if (travel > threshold && !getMascotAccessibility().reducedMotion) {
          this.triggerReaction(2.2, "pet");
          this.onPet?.();
          cooldown = last + 2500;
        }
        travel = 0;
        direction = next;
      }
      travel += Math.abs(ev.movementX);
    }, { signal: this._listeners.signal });
  }

  _bindView() {
    const { canvas, controls } = this;
    const opts = { signal: this._listeners.signal };
    const read = () => this._readSavedView();
    read();
    if (this.onPet) this._bindPetting();
    if (!controls) {
      const syncView = (ev) => {
        if (ev.key !== this._viewKey) return;
        read();
        this._fitModel(true);
      };
      window.addEventListener("storage", syncView, opts);
      window.addEventListener("playzi-live2d-view", syncView, opts);
      return;
    }
    controls.hidden = false;
    const slider = controls.querySelector("input");
    const output = controls.querySelector("output");
    const save = () => {
      if (!this._saveView()) {
        const statusEl = controls.parentElement?.querySelector('[role="status"]');
        if (statusEl) statusEl.textContent = "No se pudo guardar el encuadre.";
      }
    };
    const refresh = () => {
      slider.value = String(this._view.zoom);
      output.value = Math.round(this._view.zoom * 100) + "%";
      this._fitModel();
    };
    slider.addEventListener("input", () => {
      this._view.zoom = slider.valueAsNumber;
      refresh();
    }, opts);
    slider.addEventListener("change", save, opts);
    controls.querySelector("button").addEventListener("click", () => {
      this._view = { zoom: this._defaultZoom, x: 0, y: 0 };
      refresh();
      save();
    }, opts);
    canvas.title = "Arrastra para mover la compañera";
    canvas.style.touchAction = "none";
    canvas.style.cursor = "grab";
    let drag = null;
    let moved = false;
    canvas.addEventListener("pointerdown", (ev) => {
      if (ev.button !== 0 || !ev.isPrimary) return;
      moved = false;
      drag = { id: ev.pointerId, left: ev.clientX, top: ev.clientY, ...this._view };
      canvas.setPointerCapture(ev.pointerId);
      canvas.style.cursor = "grabbing";
    }, opts);
    canvas.addEventListener("pointermove", (ev) => {
      if (drag?.id !== ev.pointerId) return;
      const dx = ev.clientX - drag.left;
      const dy = ev.clientY - drag.top;
      if (!moved && Math.hypot(dx, dy) < 4) return;
      moved = true;
      this._view.x = drag.x + dx / Math.max(1, canvas.clientWidth);
      this._view.y = drag.y + dy / Math.max(1, canvas.clientHeight);
      this._fitModel();
    }, opts);
    canvas.addEventListener("lostpointercapture", (ev) => {
      if (drag?.id !== ev.pointerId) return;
      drag = null;
      canvas.style.cursor = "grab";
      if (moved) save();
    }, opts);
    canvas.addEventListener("click", (ev) => {
      if (moved) ev.stopPropagation();
    }, opts);
    refresh();
  }

  _maxDpr() {
    const perfProfile = typeof document !== "undefined" ? (document.body?.dataset?.perfProfile || "balanced") : "balanced";
    return perfProfile === "quality" ? 2 : perfProfile === "lite" ? 1 : 1.5;
  }

  _fitModel(forceRender = false) {
    if (!this._app || !this._model || !this.canvas || this._paused) return;
    const rect = this.canvas.getBoundingClientRect();
    const rawW = rect.width || this.canvas.clientWidth || 0;
    const rawH = rect.height || this.canvas.clientHeight || 0;
    if (rawW < 2 || rawH < 2) return;
    const cssW = Math.max(64, Math.round(rawW));
    const cssH = Math.max(64, Math.round(rawH));
    const dpr = Math.min(window.devicePixelRatio || 1, this._maxDpr());
    let resized = false;
    if (this._app.renderer.width !== Math.round(cssW * dpr) || this._app.renderer.height !== Math.round(cssH * dpr)) {
      this._app.renderer.resolution = dpr;
      this._app.renderer.resize(cssW, cssH);
      resized = true;
    }

    const baseW = Math.max(1, this._model.internalModel?.originalWidth || this._model.width || 1000);
    const baseH = Math.max(1, this._model.internalModel?.originalHeight || this._model.height || 1000);
    const fitScale = Math.min(cssW / baseW, cssH / baseH);
    const scale = fitScale * this._view.zoom;
    this._model.scale.set(scale);
    this._model.anchor.set(0.5, this.cropMode === "bust" ? 0.24 : 0.5);
    this._model.x = cssW * (0.5 + this._view.x);
    this._model.y = cssH * ((this.cropMode === "bust" ? 0.36 : 0.5) + this._view.y);
    if (resized || forceRender) {
      this._app.render();
    }
  }

  async _initModel(signal) {
    const PIXI = await _ensureLive2DVendor();
    if (signal.aborted || !this._running || this._disposed) return;

    const rect = this.canvas.getBoundingClientRect();
    const cssW = Math.max(64, Math.round(rect.width || this.canvas.clientWidth || 240));
    const cssH = Math.max(64, Math.round(rect.height || this.canvas.clientHeight || 280));
    const perfProfile = typeof document !== "undefined" ? (document.body?.dataset?.perfProfile || "balanced") : "balanced";
    const dpr = Math.min(window.devicePixelRatio || 1, this._maxDpr());

    this._app = new PIXI.Application({
      view: this.canvas,
      width: cssW,
      height: cssH,
      resolution: dpr,
      autoDensity: false,
      backgroundAlpha: 0,
      transparent: true,
      // Textured Cubism meshes already have alpha edges. Avoid MSAA at high frame rates.
      antialias: perfProfile === "quality" || (perfProfile !== "lite" && getMascotAccessibility().maxFps !== 60),
      autoStart: false,
      preserveDrawingBuffer: false,
    });

    const url = _encodeModelUrl(this.baseUrl, this.modelFile);
    const model = await PIXI.live2d.Live2DModel.from(url, {
      autoInteract: false,
      autoUpdate: false,
      crossOrigin: "anonymous",
    });
    if (signal.aborted || !this._running || this._disposed || !this._app) {
      try {
        model.destroy({ children: true, texture: true, baseTexture: true });
      } catch (_) {}
      return;
    }

    this._model = model;
    this._indexCoreParameters(model);
    // Newer Cubism Core exposes render orders on Model. pixi-live2d-display
    // still reads the live typed array from Drawables on every frame.
    const core = model.internalModel?.coreModel?._model;
    if (core?.drawables && core.drawables.renderOrders == null && core.getRenderOrders) {
      core.drawables.renderOrders = core.getRenderOrders();
    }
    this._beforeUpdateBound = () => this._applyParameters(this._lastDt);
    model.internalModel?.on?.("beforeModelUpdate", this._beforeUpdateBound);
    this._app.stage.addChild(model);
    this._catalogModelAnimations();
    this._restorePins();
    window.addEventListener("storage", event => {
      if (event.key === this._pinKey() || event.key === null) this._restorePins();
    }, {signal});
    window.addEventListener("playzi-pins", ({detail}) => {
      if (detail?.source !== this && detail?.key === this._pinKey()) this._restorePins();
    }, {signal});
    this._bindView();
    this._fitModel();
    if (this._animations.motions.idle?.length && !getMascotAccessibility().reducedMotion) {
      this._playModelMotion("idle", 1);
      this._lastIdleMotionAt = performance.now();
    }

    this._lastDt = 1 / 60;
    this._model.update(16);
    this._app.render();

    const markReady = () => {
      if (signal.aborted || this._disposed || !this._running || !this._app || !this._model) return;
      try {
        this._app.render();
      } catch (_) {}
      this._ready = true;
      this.onReady?.(this);
    };
    if (typeof requestAnimationFrame === "function") {
      requestAnimationFrame(markReady);
    } else {
      markReady();
    }

    if (typeof ResizeObserver !== "undefined") {
      this._resizeObs = new ResizeObserver(() => this._scheduleFit(false));
      this._resizeObs.observe(this.canvas.parentElement || this.canvas);
    }
    if (typeof IntersectionObserver !== "undefined") {
      this._visObs = new IntersectionObserver((entries) => {
        const entry = entries?.[0];
        if (!entry || this._disposed) return;
        this._isVisible = Boolean(entry.isIntersecting);
        if (this._isVisible) this._queueFrame();
        else this._cancelFrame();
      });
      this._visObs.observe(this.canvas);
    }

    this._lastTs = performance.now();
    this._lastRenderTs = 0;
    this._tick = this._tick.bind(this);
    this._queueFrame();
  }

  capturePreviewDataUrl(size = 256) {
    if (!this._app || !this._model || !this.canvas) return "";
    try {
      this._app.render();
      const srcW = this.canvas.width;
      const srcH = this.canvas.height;
      if (!srcW || !srcH) return "";
      const out = document.createElement("canvas");
      out.width = size;
      out.height = size;
      const ctx = out.getContext("2d");
      if (!ctx) return "";
      const side = Math.min(srcW, srcH);
      const sx = Math.max(0, Math.round((srcW - side) * 0.5));
      const sy = Math.max(0, Math.round((srcH - side) * 0.12));
      ctx.drawImage(this.canvas, sx, sy, side, side, 0, 0, size, size);
      return out.toDataURL("image/png");
    } catch (_) {
      return "";
    }
  }

  _indexCoreParameters(model) {
    this._paramMap = resolveLive2DParamMap(model?.internalModel?.coreModel);
    this._paramIdx = this._paramMap.rawIndex;
  }

  _writeCanonicalParam(core, channel, value, canonicalRange = [-1, 1], additiveWeight = 0) {
    if (!core || !Number.isFinite(value)) return;
    const spec = this._paramMap?.channels?.get(channel);
    if (!spec) return;
    const scaled = scaleCanonicalParam(spec, value, canonicalRange);
    if (!Number.isFinite(scaled)) return;
    try {
      if (additiveWeight > 0) {
        const delta = scaled * additiveWeight;
        if (spec.index >= 0 && typeof core.addParameterValueByIndex === "function") {
          core.addParameterValueByIndex(spec.index, delta);
        } else if (typeof core.addParameterValueById === "function") {
          core.addParameterValueById(spec.id, delta);
        } else if (spec.index >= 0 && typeof core.setParameterValueByIndex === "function") {
          core.setParameterValueByIndex(spec.index, delta);
        } else if (typeof core.setParameterValueById === "function") {
          core.setParameterValueById(spec.id, delta);
        }
      } else if (spec.index >= 0 && typeof core.setParameterValueByIndex === "function") {
        core.setParameterValueByIndex(spec.index, scaled);
      } else if (typeof core.setParameterValueById === "function") {
        core.setParameterValueById(spec.id, scaled);
      }
    } catch (_) {}
  }

  _readCanonicalParam(core, channel, fallback) {
    if (!core) return fallback;
    const spec = this._paramMap?.channels?.get(channel);
    if (!spec) return fallback;
    try {
      let v = NaN;
      if (spec.index >= 0 && typeof core.getParameterValueByIndex === "function") {
        v = core.getParameterValueByIndex(spec.index);
      } else if (typeof core.getParameterValueById === "function") {
        v = core.getParameterValueById(spec.id);
      }
      if (!Number.isFinite(v)) return fallback;
      if (spec.max > spec.min) {
        return Math.max(0, Math.min(1, (v - spec.min) / (spec.max - spec.min)));
      }
      return v;
    } catch (_) {}
    return fallback;
  }

  _hasActiveNativeExpression(mm, now) {
    if (this._exprRestoreAt > now) return true;
    if (this._activeLayeredExprs && this._activeLayeredExprs.length > 0) return true;
    const em = mm?.expressionManager;
    if (!em) return false;
    if (em.currentExpression && em.defaultExpression && em.currentExpression !== em.defaultExpression) {
      return true;
    }
    if (typeof em.isFinished === "function" && !em.isFinished()) {
      return true;
    }
    return false;
  }

  _hasActiveNonIdleMotion(mm) {
    if (!mm || typeof mm.isFinished !== "function" || mm.isFinished()) return false;
    const group = mm.state?.currentGroup;
    if (typeof group !== "string" || !group) return false;
    const idleList = this._animations.motions.idle || [];
    for (let i = 0; i < idleList.length; i++) {
      if (idleList[i] === group) return false;
    }
    return true;
  }

  _applyParameters(dt) {
    const core = this._model?.internalModel?.coreModel;
    if (!core) return;
    const hasWrite = typeof core.setParameterValueById === "function" || typeof core.setParameterValueByIndex === "function";
    if (!hasWrite) return;

    const st = this._frameState ?? this.getState?.() ?? {};
    const acc = this._frameAccessibility ?? getMascotAccessibility();
    const audio = this._audioProvider ? this._audioProvider() : getDefaultMascotAudioLevels();
    const playing = Boolean(st.isPlaying);
    const reduced = Boolean(acc.reducedMotion);
    const mood = normalizeMood(st.mood || (playing ? "hype" : "idle"), "idle");
    const now = performance.now();
    const behavior = st.behavior && typeof st.behavior === "object" ? st.behavior : null;
    const assistantState = behavior && typeof behavior.assistantState === "string" ? behavior.assistantState : "idle";
    const mm = this._model?.internalModel?.motionManager || null;

    // Track mood changes gently via MascotEmotionEngine without triggering sticky random .exp3 expressions.
    if (mood !== this._lastMood) {
      this._lastMood = mood;
      if (this._exprRestoreAt <= now && this._reactionLeft <= 0) {
        this._applyModelExpression("idle", 0);
      }
      if (!reduced && now - this._lastMoodMotionAt > 8000) {
        if (mood === "party") {
          if (this._playModelMotion("hype", 2)) this._lastMoodMotionAt = now;
        } else if (mood === "sleep") {
          if (this._playModelMotion("sleep", 2)) this._lastMoodMotionAt = now;
        }
      }
    } else if (this._exprRestoreAt > 0 && now >= this._exprRestoreAt) {
      this._exprRestoreAt = 0;
      this._applyModelExpression("idle", 0);
    }

    // Gently keep native idle motion alive when the model defines one.
    if (
      !reduced &&
      this._animations.motions.idle?.length &&
      this._reactionLeft <= 0 &&
      now - this._lastIdleMotionAt > 9000
    ) {
      if (mm && typeof mm.isFinished === "function" && mm.isFinished()) {
        this._playModelMotion("idle", 1);
        this._lastIdleMotionAt = now;
      }
    }

    const rawEnergy = playing ? Math.min(1, Number(audio?.energy || 0)) : 0;
    const rawBass = playing ? Math.min(1, Number(audio?.bass || 0)) : 0;
    const rawMid = playing ? Math.min(1, Number(audio?.mid || 0)) : 0;
    const rawHigh = playing ? Math.min(1, Number(audio?.high || 0)) : 0;

    // Populate pre-allocated emotion input (zero per-frame allocations)
    const ein = this._emotionInput;
    ein.preset = st.personalityPreset || "auto";
    ein.mood = mood;
    ein.isPlaying = playing;
    ein.energy = rawEnergy;
    ein.bass = rawBass;
    ein.mid = rawMid;
    ein.high = rawHigh;
    const pointerActive = _isPointerActive();
    ein.pointerActive = pointerActive;
    ein.reactionActive = this._reactionLeft > 0;
    ein.behavior = behavior;
    const emo = this._emotion.step(dt, ein);

    this._smoothEnergy += (rawEnergy - this._smoothEnergy) * Math.min(1, dt * 14);
    this._smoothBass += (rawBass - this._smoothBass) * Math.min(1, dt * 12);
    const targetPtrX = pointerActive ? _pointer.x : emo.saccadeX;
    const targetPtrY = pointerActive ? _pointer.y : emo.saccadeY;
    this._smoothPtrX += (targetPtrX - this._smoothPtrX) * Math.min(1, dt * 10);
    this._smoothPtrY += (targetPtrY - this._smoothPtrY) * Math.min(1, dt * 10);

    this._phase += dt * (playing ? 3.2 * emo.energyBias : 1.35);
    if (this._reactionLeft > 0) {
      this._reactionLeft = Math.max(0, this._reactionLeft - dt);
    }

    const motionScale = (reduced ? 0.35 : 1.0) * emo.headAmp;
    const progress = 1 - this._reactionLeft / Math.max(0.1, this._reactionDuration);
    const reactBoost = this._reactionLeft > 0 ? Math.sin(progress * Math.PI) : 0;
    const gesture = reactBoost > 0 ? this._reactionKind : "none";

    // Per-gesture procedural pose offsets covering all 10 canonical gestures
    let poseHeadX = 0;
    let poseHeadY = 0;
    let poseHeadZ = 0;
    let poseBodyY = 0;
    let poseEyeX = 0;
    let poseEyeY = 0;
    let poseEyeCloseL = 0;
    let poseEyeCloseR = 0;
    let poseEyeSmile = 0;
    let poseEyeOpenBoost = 0;
    let poseBrowL = 0;
    let poseBrowR = 0;
    let poseBrowAngleL = 0;
    let poseBrowAngleR = 0;
    let poseCheek = 0;
    let poseMouthOpen = 0;
    let poseMouthForm = 0;

    switch (gesture) {
      case "wink":
        poseEyeCloseL = Math.min(1, reactBoost * 2.4);
        poseHeadZ = poseEyeCloseL * 13;
        poseHeadX = -reactBoost * 6;
        poseEyeSmile = reactBoost * 0.65;
        poseBrowL = reactBoost * 0.28;
        poseBrowR = reactBoost * 0.4;
        poseCheek = reactBoost * 0.45;
        poseMouthForm = reactBoost * 0.75;
        break;
      case "nod":
        poseHeadY = Math.sin(progress * Math.PI * 4) * reactBoost * 20;
        poseBodyY = Math.sin(progress * Math.PI * 4) * reactBoost * 6.5;
        poseEyeSmile = reactBoost * 0.4;
        poseBrowL = reactBoost * 0.2;
        poseBrowR = reactBoost * 0.2;
        poseMouthForm = reactBoost * 0.35;
        break;
      case "hype":
        poseHeadY = Math.abs(Math.sin(progress * Math.PI * 4)) * reactBoost * 14;
        poseHeadZ = Math.sin(progress * Math.PI * 4) * reactBoost * 12;
        poseBodyY = Math.abs(Math.sin(progress * Math.PI * 4)) * reactBoost * 8;
        poseEyeSmile = reactBoost * 0.85;
        poseEyeOpenBoost = reactBoost * 0.1;
        poseBrowL = reactBoost * 0.55;
        poseBrowR = reactBoost * 0.55;
        poseCheek = reactBoost * 0.55;
        poseMouthOpen = reactBoost * 0.36;
        poseMouthForm = reactBoost * 0.75;
        break;
      case "pet":
        poseHeadZ = Math.sin(progress * Math.PI * 3) * reactBoost * 10;
        poseHeadY = reactBoost * 4;
        poseEyeCloseL = reactBoost * 0.92;
        poseEyeCloseR = reactBoost * 0.92;
        poseEyeSmile = reactBoost * 1.0;
        poseBrowL = reactBoost * 0.38;
        poseBrowR = reactBoost * 0.38;
        poseCheek = reactBoost * 0.95;
        poseMouthForm = reactBoost * 0.7;
        break;
      case "shy":
        poseHeadZ = -reactBoost * 8.5;
        poseHeadY = -reactBoost * 6.5;
        poseHeadX = -reactBoost * 5.0;
        poseEyeX = -reactBoost * 0.55;
        poseEyeY = -reactBoost * 0.45;
        poseEyeCloseL = reactBoost * 0.28;
        poseEyeCloseR = reactBoost * 0.28;
        poseEyeSmile = reactBoost * 0.48;
        poseBrowL = -reactBoost * 0.12;
        poseBrowR = -reactBoost * 0.12;
        poseBrowAngleL = reactBoost * 0.45;
        poseBrowAngleR = -reactBoost * 0.45;
        poseCheek = reactBoost * 0.92;
        poseMouthForm = reactBoost * 0.28;
        break;
      case "sleep":
        poseHeadZ = reactBoost * 6.5;
        poseHeadY = -reactBoost * 5.5;
        poseEyeCloseL = reactBoost * 0.85;
        poseEyeCloseR = reactBoost * 0.85;
        poseBrowL = -reactBoost * 0.3;
        poseBrowR = -reactBoost * 0.3;
        poseMouthForm = -reactBoost * 0.1;
        break;
      case "thinking":
        poseHeadZ = reactBoost * 9.5;
        poseHeadX = reactBoost * 4.0;
        poseEyeX = reactBoost * 0.62;
        poseEyeY = reactBoost * 0.42;
        poseBrowL = reactBoost * 0.38;
        poseBrowR = -reactBoost * 0.22;
        poseBrowAngleL = reactBoost * 0.35;
        poseBrowAngleR = reactBoost * 0.22;
        poseMouthForm = -reactBoost * 0.28;
        break;
      case "surprised": {
        const pop = Math.sin(Math.PI * Math.sqrt(progress));
        poseHeadY = pop * 12;
        poseBodyY = pop * 4.5;
        poseEyeOpenBoost = pop * 0.22;
        poseBrowL = pop * 0.85;
        poseBrowR = pop * 0.85;
        poseCheek = pop * 0.28;
        poseMouthOpen = pop * 0.6;
        poseMouthForm = -pop * 0.22;
        break;
      }
      case "tap":
        poseHeadY = reactBoost * 7;
        poseHeadZ = -reactBoost * 10;
        poseEyeSmile = reactBoost * 0.65;
        poseBrowL = reactBoost * 0.4;
        poseBrowR = reactBoost * 0.4;
        poseCheek = reactBoost * 0.45;
        poseMouthOpen = reactBoost * 0.28;
        poseMouthForm = reactBoost * 0.65;
        break;
      default:
        break;
    }

    // Let the torso follow the gaze with a slower spring than the head.
    // The envelope returns to zero even when the pack only has idle motion.
    let turn = 0, lean = 0;
    const act = reduced ? 0 : reactBoost * this._actingStrength;
    const beat = Math.sin(progress * Math.PI * 2);
    if (act > 0) {
      switch (this._reactionEmotion || gesture) {
        case "scared":
          poseBodyY -= act * (6 + 3 * beat);
          turn = -act * 5;
          poseEyeX += act * 0.24;
          poseMouthForm -= act * 0.55;
          poseEyeSmile -= act;
          break;
        case "starstruck":
          poseBodyY += act * 5;
          lean = act * 4;
          poseMouthForm += act * 0.95;
          poseEyeSmile += act * 0.65;
          poseCheek += act * 0.55;
          break;
        case "melancholic":
          poseBodyY -= act * 5;
          poseHeadY -= act * 6;
          poseEyeY -= act * 0.42;
          poseMouthForm -= act * 0.55;
          poseEyeCloseL = poseEyeCloseR = act * 0.28;
          break;
        case "nervous_hype":
          turn = act * beat * 6;
          poseEyeX += act * beat * 0.45;
          poseBrowL += act * 0.42;
          break;
        case "thinking":
          lean = act * 4;
          turn = act * -3;
          poseBrowL += act * 0.45;
          poseBrowR -= act * 0.2;
          break;
        case "nod":
          turn = act * 3.5 * this._actingSide;
          lean = act * beat * 3;
          poseEyeCloseL = poseEyeCloseR = act * 0.2;
          break;
        case "shy":
          turn = act * -6;
          lean = act * 4;
          poseBodyY -= act * 4;
          break;
        case "wink":
        case "hype":
          turn = act * beat * 6;
          lean = act * this._actingSide * 4;
          break;
      }
    }

    const style = behavior?.playbackStyle;
    const music = style === "music" || style === "soft";
    const acting = playing && !reduced && assistantState === "idle" && !ein.reactionActive && !this._additivePerf.isActive();
    // Follow sudden changes, so sustained loudness doesn't hold a startled pose.
    const accent = Math.min(1, Math.max(0, (rawBass - this._smoothBass) * 4, (rawEnergy - this._smoothEnergy) * 5));
    const drive = music && acting ? (style === "soft" ? 0.2 : Math.min(1, this._smoothEnergy * 1.4)) : 0;
    if (acting && music) {
      const relaxed = 1 - drive;
      poseHeadY = (Math.sin(this._phase * 2) * 4 - accent * 10) * drive;
      poseBodyY = -accent * 6 * drive;
      poseHeadZ = relaxed * Math.sin(this._phase * 0.36) * 5;
      poseEyeOpenBoost = -relaxed * (0.2 + 0.16 * Math.sin(this._phase * 0.65));
      poseMouthForm = 0.15 + drive * 0.28;
      poseBrowL = poseBrowR = accent * 0.5;
    } else if (acting && style === "suspense") {
      poseHeadY = -4 + accent * 14;
      poseBodyY = -2 - accent * 6;
      poseEyeX = pointerActive ? 0 : Math.sin(this._phase * 0.65) * 0.35;
      poseEyeOpenBoost = 0.18;
      poseBrowL = poseBrowR = 0.38 + accent * 0.5;
      poseMouthForm = -emo.smile - 0.32;
      poseMouthOpen = accent * 0.5;
      poseEyeSmile = -1;
    } else if (acting) {
      const nod = Math.pow(Math.max(0, Math.sin(this._phase * 0.32)), 16);
      poseHeadY = -nod * 7;
      poseBrowL = nod * 0.4;
      if (style === "serious") {
        poseMouthForm = -emo.smile;
        poseEyeSmile = -1;
      } else {
        poseHeadZ = Math.sin(this._phase * 0.42) * 5;
      }
    }

    this._breathPhase += dt * emo.breathRate;

    // Natural blink with double-blink (16%) and gaze-shift blink
    if (emo.gazeShiftBlink && this._blinkIn > 0.15) {
      this._blinkIn = 0.08;
    }
    this._blinkIn -= dt;
    if (this._blinkIn < -0.11) {
      if (this._doubleBlinkPending) {
        this._doubleBlinkPending = false;
        this._blinkIn = 0.18;
      } else if (Math.random() < 0.16) {
        this._doubleBlinkPending = true;
        this._blinkIn = 0.2;
      } else {
        this._blinkIn = mood === "sleep" ? (1.4 + Math.random() * 2.0) : (2.4 + Math.random() * 3.6);
      }
    }
    const blink = Math.max(0, 1 - Math.abs(this._blinkIn) / 0.11);

    // Expressive lip-sync with exclusive assistant speech priority (spectral/phonetic visemes)
    // Additive micro-acting offsets (CraftedEgg/live2d-performance style, zero-start/zero-end + slew limit)
    if (reduced && this._additivePerf.isActive()) this._additivePerf.reset();
    const add = reduced
      ? { headX: 0, headY: 0, headZ: 0, bodyX: 0, bodyZ: 0, browLY: 0, browRY: 0, browLAngle: 0, browRAngle: 0, eyeBallX: 0, eyeBallY: 0, eyeOpen: 0, smile: 0 }
      : this._additivePerf.step(dt);

    let targetLip = 0;
    let targetLipForm = emo.smile + poseMouthForm + add.smile;
    const isSpeaking = assistantState === "speaking";
    if (isSpeaking) {
      const lipFrame = normalizeLipPulse(behavior?.assistantLip);
      if (lipFrame) {
        targetLip = lipFrame.open;
        targetLipForm = lipFrame.form * 0.8 + emo.smile * 0.35;
      } else {
        targetLip = emo.assistantLip;
        targetLipForm = emo.smile * 0.55 + Math.sin(this._phase * 2.1) * 0.22;
      }
    } else if (acting && music && st.hasSyncedLyric && st.lyricText?.trim() && st.lyricText.trim() !== "♪") {
      this._syllablePhase += dt * (9.5 + this._smoothEnergy * 6.5);
      const cadence = Math.max(0, Math.sin(this._syllablePhase));
      targetLip = Math.min(0.7, (rawMid + rawHigh * 0.25) * cadence);
    } else if (poseMouthOpen > 0) {
      targetLip = poseMouthOpen;
    }
    const lipRate = isSpeaking
      ? (targetLip > this._lipOpen ? 28 : 14)
      : (targetLip > this._lipOpen ? 24 : 11);
    this._lipOpen += (targetLip - this._lipOpen) * Math.min(1, dt * lipRate);

    const clampedLipForm = Math.max(-0.8, Math.min(1, targetLipForm));
    this._lipForm += (clampedLipForm - this._lipForm) * Math.min(1, dt * (isSpeaking ? 16 : 10));

    // Eye -> Head -> Body spring lag chain
    const eyeTargetX = Math.max(-1, Math.min(1, targetPtrX * 0.85 + poseEyeX + add.eyeBallX));
    const eyeTargetY = Math.max(-1, Math.min(1, -targetPtrY * 0.75 + poseEyeY + add.eyeBallY));
    const eyeX = stepSpring(this._eyeXSpring, eyeTargetX, 190, 19, dt);
    const eyeY = stepSpring(this._eyeYSpring, eyeTargetY, 190, 19, dt);

    const dropScale = 1 + emo.dropBoost * 0.35 - emo.calmBridge * 0.18;
    const sway = acting ? 0.15 + drive * 0.85 : 0;
    const rawHeadX = this._smoothPtrX * 14 * motionScale + Math.sin(this._phase * 0.8) * (playing ? 5.5 * sway : 2) * motionScale * dropScale + (poseHeadX + add.headX) * motionScale;
    const rawHeadY = -this._smoothPtrY * 10 * motionScale + (this._smoothBass * sway * 8.5 * emo.energyBias * dropScale + poseHeadY + add.headY) * motionScale;
    const rawHeadZ = (emo.tiltZ + Math.sin(this._phase * 1.1) * (playing ? 7 * sway * (0.4 + this._smoothBass) * dropScale : 1.8) + poseHeadZ + add.headZ) * motionScale;

    const headX = stepSpring(this._headXSpring, rawHeadX, 68, 11, dt);
    const headY = stepSpring(this._headYSpring, rawHeadY, 68, 11, dt);
    const headZ = stepSpring(this._headZSpring, rawHeadZ, 62, 10.5, dt);
    const bodyX = stepSpring(this._bodyXSpring, headX * 0.34 + (turn + add.bodyX) * motionScale, 28, 7.5, dt);
    const bodyZ = stepSpring(this._bodyZSpring, headZ * 0.42 + (lean + add.bodyZ) * motionScale, 28, 7.5, dt);

    const nativeExprActive = this._hasActiveNativeExpression(mm, now);
    const nativeMotionActive = this._hasActiveNonIdleMotion(mm);
    const exprWeight = nativeExprActive ? 0.35 : 0;
    const motionWeight = nativeMotionActive ? 0.35 : 0;

    this._writeCanonicalParam(core, "mouthOpenY", this._lipOpen, [0, 1], 0);
    this._writeCanonicalParam(core, "mouthForm", this._lipForm, [-1, 1], exprWeight);
    this._writeCanonicalParam(core, "angleX", headX, [-30, 30], motionWeight);
    this._writeCanonicalParam(core, "angleY", headY, [-30, 30], motionWeight);
    this._writeCanonicalParam(core, "angleZ", headZ, [-30, 30], motionWeight);
    this._writeCanonicalParam(core, "breath", 0.5 + Math.sin(this._breathPhase) * 0.45 * motionScale, [0, 1], motionWeight);
    this._writeCanonicalParam(core, "bodyX", bodyX, [-10, 10], motionWeight);
    this._writeCanonicalParam(core, "bodyY", (poseBodyY + this._smoothBass * sway * 6 * emo.energyBias * dropScale) * motionScale, [-10, 10], motionWeight);
    this._writeCanonicalParam(core, "bodyZ", bodyZ, [-10, 10], motionWeight);

    const eyeCloseL = Math.max(blink, poseEyeCloseL);
    const eyeCloseR = Math.max(blink, poseEyeCloseR);
    const baseEyeL = Math.max(0, Math.min(1, (nativeExprActive ? this._readCanonicalParam(core, "eyeLOpen", emo.eyeOpen) : emo.eyeOpen) + poseEyeOpenBoost + add.eyeOpen));
    const baseEyeR = Math.max(0, Math.min(1, (nativeExprActive ? this._readCanonicalParam(core, "eyeROpen", emo.eyeOpen) : emo.eyeOpen) + poseEyeOpenBoost + add.eyeOpen));
    this._writeCanonicalParam(core, "eyeLOpen", Math.max(0, baseEyeL * (1 - eyeCloseL)), [0, 1], 0);
    this._writeCanonicalParam(core, "eyeROpen", Math.max(0, baseEyeR * (1 - eyeCloseR)), [0, 1], 0);

    const eyeSmile = Math.min(1, Math.max(0, (emo.smile + add.smile * 0.5) * 0.65 + emo.dropBoost * 0.25 + poseEyeSmile));
    this._writeCanonicalParam(core, "eyeLSmile", eyeSmile, [0, 1], exprWeight);
    this._writeCanonicalParam(core, "eyeRSmile", eyeSmile, [0, 1], exprWeight);

    const browL = Math.max(-1, Math.min(1, emo.browLY + poseBrowL + add.browLY));
    const browR = Math.max(-1, Math.min(1, emo.browRY + poseBrowR + add.browRY));
    this._writeCanonicalParam(core, "browLY", browL, [-1, 1], exprWeight);
    this._writeCanonicalParam(core, "browRY", browR, [-1, 1], exprWeight);

    const cheek = Math.min(1, Math.max(emo.cheek, poseCheek));
    this._writeCanonicalParam(core, "cheek", cheek, [0, 1], exprWeight);

    this._writeCanonicalParam(core, "eyeBallX", eyeX, [-1, 1], 0);
    this._writeCanonicalParam(core, "eyeBallY", eyeY, [-1, 1], 0);

    // Optional artist parameters (auto-skipped when absent from the resolved map)
    this._writeCanonicalParam(core, "browLAngle", Math.max(-1, Math.min(1, emo.browAngle + poseBrowAngleL + add.browLAngle)), [-1, 1], exprWeight);
    this._writeCanonicalParam(core, "browRAngle", Math.max(-1, Math.min(1, -emo.browAngle * 0.7 + poseBrowAngleR + add.browRAngle)), [-1, 1], exprWeight);
    this._writeCanonicalParam(core, "hairFront", Math.max(-1, Math.min(1, -headZ * 0.045)), [-1, 1], motionWeight);
    this._writeCanonicalParam(core, "eyeBallForm", Math.max(-1, Math.min(1, emo.dropBoost * 0.25 + poseEyeSmile * 0.3)), [-1, 1], exprWeight);

    // Layered temporary complex expressions (molroo-hyori style weighted ADSR blending)
    if (this._activeLayeredExprs && this._activeLayeredExprs.length > 0) {
      const remaining = [];
      for (let i = 0; i < this._activeLayeredExprs.length; i++) {
        const layer = this._activeLayeredExprs[i];
        const elapsedMs = now - layer.startedAt;
        const totalMs = layer.delayMs + layer.attackMs + layer.holdMs + layer.releaseMs;
        if (elapsedMs >= totalMs) continue;
        remaining.push(layer);
        const w = evaluateLayerEnvelope(layer, elapsedMs) * layer.targetWeight;
        if (w <= 0.001) continue;
        for (const p of layer.params) {
          if (!p?.id) continue;
          const blend = String(p.blend || "Add").toLowerCase();
          try {
            if (blend === "multiply" && typeof core.multiplyParameterValueById === "function") {
              core.multiplyParameterValueById(p.id, 1 + (p.value - 1) * w, 1);
            } else if (blend === "overwrite" && typeof core.setParameterValueById === "function") {
              const cur = typeof core.getParameterValueById === "function"
                ? Number(core.getParameterValueById(p.id))
                : 0;
              const safeCur = Number.isFinite(cur) ? cur : 0;
              core.setParameterValueById(p.id, safeCur + (p.value - safeCur) * w);
            } else if (typeof core.addParameterValueById === "function") {
              core.addParameterValueById(p.id, p.value * w, 1);
            } else if (typeof core.setParameterValueById === "function") {
              core.setParameterValueById(p.id, p.value * w);
            }
          } catch (_) {}
        }
      }
      this._activeLayeredExprs = remaining;
    }

    // Persistent VTube Studio-style layers (outfits, poses, props) survive temporary facial expressions.
    if (this._activeToggles && this._activeToggles.size > 0) {
      for (const layer of this._activeToggles.values()) {
        for (const p of layer.params) {
          if (!p?.id) continue;
          const blend = String(p.blend || "Add").toLowerCase();
          try {
            if (blend === "multiply" && typeof core.multiplyParameterValueById === "function") {
              core.multiplyParameterValueById(p.id, p.value, 1);
            } else if (blend === "overwrite" && typeof core.setParameterValueById === "function") {
              core.setParameterValueById(p.id, p.value);
            } else if (typeof core.addParameterValueById === "function") {
              core.addParameterValueById(p.id, p.value, 1);
            } else if (typeof core.setParameterValueById === "function") {
              core.setParameterValueById(p.id, p.value);
            }
          } catch (_) {}
        }
      }
    }
  }

  _tick(now) {
    this._raf = 0;
    if (!this._running || this._disposed || this._paused) return;

    if ((typeof document !== "undefined" && document.hidden) || !this._isVisible) {
      this._lastTs = now;
      this._lastIdleCheckTs = now;
      this._queueFrame();
      return;
    }

    // The previous active frame already established the earliest next draw.
    // Do not resolve playback and lyrics on every display refresh.
    // On a 60 Hz display a slightly early callback is often the only draw
    // opportunity for the next 16 ms. Keep the deadline for faster panels.
    const elapsed = now - this._lastRenderTs;
    if (now + AVATAR_FRAME_TOLERANCE_MS < this._nextMovingFrame &&
        !(this._frameInterval === 1000 / 60 && elapsed >= 14)) {
      this._queueFrame();
      return;
    }
    const acc = getMascotAccessibility();
    const st = this.getState?.() || {};
    const behavior = st.behavior && typeof st.behavior === "object" ? st.behavior : null;
    const assistantState = behavior && typeof behavior.assistantState === "string" ? behavior.assistantState : "idle";
    const perfProfile = typeof document !== "undefined" ? (document.body?.dataset?.perfProfile || "balanced") : "balanced";
    const reduced = Boolean(acc.reducedMotion) || Boolean(window.matchMedia?.("(prefers-reduced-motion: reduce)")?.matches);
    const moving = Boolean(st.isPlaying) || assistantState !== "idle" || _isPointerActive()
      || this._reactionLeft > 0
      || (this._activeLayeredExprs && this._activeLayeredExprs.length > 0)
      || Boolean(this._additivePerf?.isActive?.());

    if (this._lastIdleCheckTs > 0) {
      const elapsedSec = Math.min(1.0, Math.max(0, (now - this._lastIdleCheckTs) / 1000));
      if (!moving && !_isPointerActive() && assistantState === "idle") {
        this._idleSeconds += elapsedSec;
      } else {
        this._idleSeconds = 0;
      }
    }
    this._lastIdleCheckTs = now;

    const minInterval = avatarFrameInterval(moving, reduced, perfProfile, acc.maxFps, this._idleSeconds);
    if (!moving && this._lastRenderTs > 0 && now - this._lastRenderTs < minInterval - 0.5) {
      this._nextMovingFrame = 0;
      this._queueFrame();
      return;
    }
    this._frameInterval = minInterval;
    this._lastRenderTs = now;
    this._nextMovingFrame = moving ? nextAvatarFrame(now, this._nextMovingFrame, minInterval) : 0;
    // At idle avoid resolving lyrics, behavior and playback at monitor refresh
    // rate. Wake just before the next eligible frame and keep rAF for motion.
    this._queueFrame(!moving && minInterval >= 60
      ? Math.max(0, minInterval - 20 - (performance.now() - now)) : 0);

    const dtMs = Math.min(64, Math.max(1, now - this._lastTs));
    this._lastTs = now;

    if (this._model && this._app) {
      try {
        // Cubism can call beforeModelUpdate synchronously from render().
        this._frameState = st;
        this._frameAccessibility = acc;
        this._lastDt = dtMs / 1000;
        this._model.update(dtMs);
        if (!this._beforeUpdateBound) {
          this._applyParameters(this._lastDt);
          this._model.internalModel?.coreModel?.update?.();
        }
        this._app.render();
      } catch (err) {
        if (!this._tickErrorLogged) {
          this._tickErrorLogged = true;
          _logLive2d("live2d_render_error", { model: this.modelFile, error: err?.stack || err });
          console.warn("[playzi-live2d] Render tick error:", err);
        }
      } finally {
        this._frameState = this._frameAccessibility = null;
      }
    }
  }

  start() {
    if (this._running) return;
    if (this._listeners?.signal?.aborted) {
      this._listeners = new AbortController();
    }
    this._running = true;
    this._isVisible = true;
    this._disposed = false;
    this._paused = false;
    const signal = this._listeners.signal;
    this._initModel(signal).catch((err) => {
      if (signal.aborted || this._disposed) return;
      _logLive2d("live2d_init_error", { model: this.modelFile, error: err?.stack || err });
      console.warn("[playzi-live2d] Failed to initialize Live2D model:", err);
      this.onError?.(err);
    });
  }

  stop() {
    if (this._saveViewTimer) {
      clearTimeout(this._saveViewTimer);
      this._saveViewTimer = null;
    }
    if (this._saveViewDirty) {
      this._saveViewDirty = false;
      this._saveView();
    }
    this._listeners.abort();
    if (this.controls) this.controls.hidden = true;
    this.canvas.removeAttribute("title");
    this.canvas.style.removeProperty("touch-action");
    this.canvas.style.removeProperty("cursor");
    this._running = false;
    this._disposed = true;
    this._ready = false;
    this._activeLayeredExprs = [];
    if (this._activeToggles instanceof Map) this._activeToggles.clear();
    else if (this._activeToggles instanceof Set) this._activeToggles.clear();
    else this._activeToggles = new Map();
    this._exprRestoreAt = 0;
    this._lastMood = "";
    this._emotion?.reset?.();
    this._additivePerf?.reset?.();
    if (this._fitRaf) {
      cancelAnimationFrame(this._fitRaf);
      this._fitRaf = 0;
    }
    this._cancelFrame();
    if (this._visObs) {
      try {
        this._visObs.disconnect();
      } catch (_) {}
      this._visObs = null;
    }
    if (this._resizeObs) {
      try {
        this._resizeObs.disconnect();
      } catch (_) {}
      this._resizeObs = null;
    }
    if (this._model) {
      try {
        if (this._beforeUpdateBound) {
          this._model.internalModel?.off?.("beforeModelUpdate", this._beforeUpdateBound);
          this._beforeUpdateBound = null;
        }
        const modelTextures = Array.isArray(this._model.textures) ? this._model.textures : [];
        for (const tex of modelTextures) {
          const bt = tex?.baseTexture;
          if (bt?._playziBitmap) {
            try { bt._playziBitmap.close?.(); } catch (_) {}
            bt._playziBitmap = null;
          }
          const src = bt?.resource?.source;
          if (typeof ImageBitmap !== "undefined" && src instanceof ImageBitmap) {
            try { src.close?.(); } catch (_) {}
          }
        }
        this._model.destroy({ children: true, texture: true, baseTexture: true });
      } catch (_) {}
      this._model = null;
    }
    if (this.baseUrl && typeof window !== "undefined" && window.PIXI?.utils) {
      const prefix = String(this.baseUrl);
      const texCache = window.PIXI.utils.TextureCache;
      if (texCache && typeof texCache === "object") {
        for (const k of Object.keys(texCache)) {
          if (k.startsWith(prefix)) {
            try { texCache[k]?.destroy?.(true); } catch (_) {}
            delete texCache[k];
          }
        }
      }
      const baseCache = window.PIXI.utils.BaseTextureCache;
      if (baseCache && typeof baseCache === "object") {
        for (const k of Object.keys(baseCache)) {
          if (k.startsWith(prefix)) {
            try { baseCache[k]?.destroy?.(); } catch (_) {}
            delete baseCache[k];
          }
        }
      }
    }
    if (this._app) {
      const gl = this._app.renderer?.gl || null;
      try {
        this._app.destroy(false, { children: true, texture: true, baseTexture: true });
      } catch (_) {}
      try {
        gl?.getExtension?.("WEBGL_lose_context")?.loseContext?.();
      } catch (_) {}
      this._app = null;
    }
  }
}
