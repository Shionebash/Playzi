// Experimental in-process libmpv bridge (P6 Prototype C).
// Active only when PLAYZI_EXPERIMENTAL_LIBMPV=1 and libmpv-2.dll is detected;
// otherwise every exported helper is a clean no-op and WebView2 A+ runs unchanged.

import { closeNativeControls, restoreNativeSubtitles } from "./native_controls.js";
import { api, _logWebPlayer } from "../api.js";
import { _partyCanSeek, _partyCanPlayPause } from "../party.js";
import { getDspState } from "./dsp.js";
import { isSleepTimerActive } from "./sleep_timer.js";
import { notifyMascotSessionEvent } from "../companion/mascot.js";
import { channelId } from "../content.js";
import { $, IS_TAURI, PLAYER_ICONS, state } from "../state.js";
import { _volIconSvg } from "../theme.js";
import { _formatTime as fmtDur, toast } from "../utils.js";
import { _getSavedVolumeState, _saveVolumeState } from "./audio.js";

let _statusPromise = null;
let _statusCache = null;
let _unlistenState = null;
let _boundsRaf = 0;
let _resizeObserver = null;
let _modalObserver = null;
let _scrollEl = null;
let _lastBoundsKey = "";
let _eofHandledForLoadId = -1;
let _activeCallbacks = null;
let _controlsHideTimer = null;
let _opGen = 0;

function _tauriInvoke(cmd, args = {}) {
  return window.__TAURI__.core.invoke(cmd, args);
}

export async function ensureLibmpvStatus() {
  if (!IS_TAURI || !window.__TAURI__?.core?.invoke) {
    return { requested: false, available: false, enabled: false, active: false, audioOnly: false };
  }
  if (_statusCache) return _statusCache;
  if (!_statusPromise) {
    _statusPromise = _tauriInvoke("libmpv_status")
      .then((res) => {
        _statusCache = res || { enabled: false };
        state.player.libmpvEnabled = Boolean(_statusCache.enabled);
        _logWebPlayer("libmpv_status", {
          href: location.href,
          enabled: Boolean(_statusCache.enabled),
          requested: Boolean(_statusCache.requested),
          available: Boolean(_statusCache.available),
        });
        return _statusCache;
      })
      .catch((err) => {
        _statusCache = { requested: false, available: false, enabled: false, active: false, audioOnly: false };
        state.player.libmpvEnabled = false;
        _logWebPlayer("libmpv_status_err", {
          href: location.href,
          err: String(err?.message || err || "unknown"),
        });
        return _statusCache;
      });
  }
  return _statusPromise;
}

export function isLibmpvActive() {
  return Boolean(state.player.libmpvActive);
}

export function getLibmpvPlaybackPosition() {
  const s = state.player.libmpvState;
  if (!state.player.libmpvActive || !s) return null;
  return {
    currentTime: Number(s.positionSecs || 0),
    duration: Number(s.durationSecs || 0) || null,
    paused: Boolean(s.paused),
    playbackRate: Number(s.speed || 1) || 1,
  };
}

export async function libmpvControl(command) {
  if (!IS_TAURI || !state.player.libmpvActive) return null;
  try {
    const next = await _tauriInvoke("libmpv_control", { command });
    if (next && typeof next === "object") {
      state.player.libmpvState = { ...(state.player.libmpvState || {}), ...next };
      _renderLibmpvStateUi(state.player.libmpvState);
    }
    return next;
  } catch (err) {
    console.warn("[libmpv] control error:", err);
    return null;
  }
}

export async function stopLibmpv() {
  const gen = ++_opGen;
  state.player.nativeGeneration = null;
  preparation = null;
  const audioOptions = document.getElementById("nativeAudioOptions");
  if (audioOptions) audioOptions.hidden = true;
  state.player.engineCapabilities = null;
  closeNativeControls();
  _detachBoundsSync();
  document.body.classList.remove("libmpv-video-active");
  _removeLibmpvControls();
  const wasActive = Boolean(state.player.libmpvActive);
  state.player.libmpvActive = false;
  state.player.libmpvAudioOnly = false;
  state.player.libmpvState = null;
  _lastBoundsKey = "";
  if (IS_TAURI && wasActive) {
    try {
      await _tauriInvoke("libmpv_set_bounds", { x: 0, y: 0, width: 0, height: 0, visible: false });
      if (gen !== _opGen) return;
      await _tauriInvoke("libmpv_control", { command: { action: "stop" } });
    } catch (_) {}
  }
}

function _hasOpenModal() {
  if (document.getElementById("nativePanel")) return true;
  const m1 = document.getElementById("modalRoot");
  const m2 = document.getElementById("updateModalRoot");
  return Boolean((m1 && m1.children.length > 0) || (m2 && m2.children.length > 0));
}

export function scheduleLibmpvBoundsSync() {
  if (!state.player.libmpvActive || state.player.libmpvAudioOnly) return;
  if (_boundsRaf) return;
  _boundsRaf = requestAnimationFrame(() => {
    _boundsRaf = 0;
    syncLibmpvBounds();
  });
}

export function syncLibmpvBounds() {
  if (!IS_TAURI || !state.player.libmpvActive) return;
  if (state.player.libmpvAudioOnly) {
    document.body.classList.remove("libmpv-video-active");
    _sendBounds(0, 0, 0, 0, false);
    return;
  }
  const wrap = document.querySelector("#view-watch .watch-video-wrap");
  const isWatchVisible = state.view === "watch" && !document.hidden && !_hasOpenModal() && Boolean(wrap);
  if (!isWatchVisible) {
    document.body.classList.remove("libmpv-video-active");
    _sendBounds(0, 0, 0, 0, false);
    return;
  }

  const rect = wrap.getBoundingClientRect();
  let left = rect.left;
  let top = rect.top;
  let right = rect.right;
  let bottom = rect.bottom;

  // Reserve the docked control bar below the native HWND_TOP video viewport
  // so controls are always visible and clickable without window transparency.
  const bar = document.getElementById("libmpvBar");
  if (bar) {
    const barRect = bar.getBoundingClientRect();
    if (barRect.height > 0 && barRect.top > top) {
      bottom = Math.min(bottom, barRect.top);
    }
  }

  if (!document.fullscreenElement) {
    const content = document.querySelector("section.content");
    if (content) {
      const cRect = content.getBoundingClientRect();
      left = Math.max(left, cRect.left);
      top = Math.max(top, cRect.top);
      right = Math.min(right, cRect.right);
      bottom = Math.min(bottom, cRect.bottom);
    }
  }

  const dpr = window.devicePixelRatio || 1;
  const x = Math.round(left * dpr);
  const y = Math.round(top * dpr);
  const width = Math.max(0, Math.round((right - left) * dpr));
  const height = Math.max(0, Math.round((bottom - top) * dpr));
  const visible = width > 2 && height > 2;

  document.body.classList.toggle("libmpv-video-active", visible);
  _sendBounds(x, y, width, height, visible);
}

function _sendBounds(x, y, width, height, visible) {
  const key = `${x},${y},${width},${height},${visible ? 1 : 0}`;
  if (key === _lastBoundsKey) return;
  _lastBoundsKey = key;
  _tauriInvoke("libmpv_set_bounds", { x, y, width, height, visible }).catch(() => {});
}

function _syncLibmpvFsIcon() {
  const fsBtn = document.getElementById("libmpvFsBtn");
  if (!fsBtn) return;
  const fsState = document.fullscreenElement ? "exit" : "enter";
  if (fsBtn.dataset.iconState !== fsState) {
    fsBtn.dataset.iconState = fsState;
    fsBtn.innerHTML = fsState === "exit" ? PLAYER_ICONS.fullscreenExit(16) : PLAYER_ICONS.fullscreen(16);
  }
}

function _onLibmpvFullscreenChange() {
  _syncLibmpvFsIcon();
  scheduleLibmpvBoundsSync();
}

function _attachBoundsSync() {
  _detachBoundsSync();
  const wrap = document.querySelector("#view-watch .watch-video-wrap");
  if (wrap && typeof ResizeObserver !== "undefined") {
    _resizeObserver = new ResizeObserver(() => scheduleLibmpvBoundsSync());
    _resizeObserver.observe(wrap);
  }
  _scrollEl = document.querySelector("section.content");
  if (_scrollEl) {
    _scrollEl.addEventListener("scroll", scheduleLibmpvBoundsSync, { passive: true });
  }
  window.addEventListener("resize", scheduleLibmpvBoundsSync, { passive: true });
  document.addEventListener("fullscreenchange", _onLibmpvFullscreenChange);
  document.addEventListener("visibilitychange", scheduleLibmpvBoundsSync);

  if (typeof MutationObserver !== "undefined") {
    _modalObserver = new MutationObserver(() => scheduleLibmpvBoundsSync());
    const m1 = document.getElementById("modalRoot");
    const m2 = document.getElementById("updateModalRoot");
    if (m1) _modalObserver.observe(m1, { childList: true });
    if (m2) _modalObserver.observe(m2, { childList: true });
  }
}

function _detachBoundsSync() {
  if (_boundsRaf) {
    cancelAnimationFrame(_boundsRaf);
    _boundsRaf = 0;
  }
  if (_resizeObserver) {
    _resizeObserver.disconnect();
    _resizeObserver = null;
  }
  if (_modalObserver) {
    _modalObserver.disconnect();
    _modalObserver = null;
  }
  if (_scrollEl) {
    _scrollEl.removeEventListener("scroll", scheduleLibmpvBoundsSync);
    _scrollEl = null;
  }
  window.removeEventListener("resize", scheduleLibmpvBoundsSync);
  document.removeEventListener("fullscreenchange", _onLibmpvFullscreenChange);
  document.removeEventListener("visibilitychange", scheduleLibmpvBoundsSync);
}

let preparation = null;
function prepareNextAudio(s) {
  const p = state.player;
  // The next file can emit state before its load response reaches the WebView.
  // Let the host consume the prior reservation before scheduling another one.
  if (p.loading || (preparation && preparation.loadId !== p._loadingId)) return;
  const next = p.queue[p.index + 1];
  const generation = p.nativeGeneration;
  const eligible = generation && p.current?.url && s.audioOnly && p.engineCapabilities?.gapless && next?.url &&
    !p.shuffle && p.repeat !== "one" && !state.party?.active && !isSleepTimerActive() &&
    !state.config?.crossfadeSecs && getDspState().gaplessEnabled !== false;
  if (preparation && preparation.generation === generation && (!eligible || preparation.next !== next)) {
    preparation = null;
    api.post("/api/libmpv/cancel", {generation}).catch(() => {});
  }
  const remaining = s.durationSecs - s.positionSecs;
  if (!eligible || s.paused || s.eof || p.loading || !Number.isFinite(remaining) || remaining > 12 || remaining < 1 ||
      preparation?.generation === generation) return;
  preparation = {generation,next,loadId:p._loadingId};
  api.post("/api/libmpv/prepare", {
    generation, current:p.current.url, next:next.url,
    audioLang:state.content?.preferences?.[channelId(next)]?.audioLang || null,
  }).catch(() => {}); // Ordinary EOF remains the single queue owner.
}

async function _ensureEventListener() {
  if (_unlistenState || !window.__TAURI__?.event?.listen) return;
  _unlistenState = await window.__TAURI__.event.listen("libmpv-state", (event) => {
    if (!state.player.libmpvActive) return;
    const payload = event?.payload;
    if (!payload) return;
    const prevPaused = state.player.libmpvState?.paused;
    state.player.libmpvState = payload;
    if (typeof prevPaused === "boolean" && typeof payload.paused === "boolean" && prevPaused !== payload.paused) {
      notifyMascotSessionEvent(payload.paused ? "pause" : "play");
    }
    if (!payload.eof) prepareNextAudio(payload);
    if (!payload.audioOnly && !payload.idleActive && payload.width > 0 && state.player.nativeGeneration) {
      restoreNativeSubtitles(state.player._loadingId);
    }
    _renderLibmpvStateUi(payload);
    if (!payload.idleActive && !payload.paused && !payload.buffering && payload.positionSecs > 0) {
      _activeCallbacks?.onProgress?.(payload.positionSecs);
    }

    if (state.player.loading && !payload.idleActive && (payload.durationSecs > 0 || payload.positionSecs > 0 || payload.width > 0)) {
      _activeCallbacks?.onReady?.(payload);
    }
    if (payload.error) {
      _activeCallbacks?.onError?.(payload.error);
    }
    if (payload.eof && !payload.autonomous && _eofHandledForLoadId !== state.player._loadingId) {
      _eofHandledForLoadId = state.player._loadingId;
      _activeCallbacks?.onTrackEnded?.();
    }
  });
}

function _removeLibmpvControls() {
  if (_controlsHideTimer) {
    clearTimeout(_controlsHideTimer);
    _controlsHideTimer = null;
  }
  const el = document.getElementById("libmpvControls");
  if (el) el.remove();
  const vid = document.getElementById("webPlayerVideo");
  if (vid) vid.style.display = "";
}

function _mountLibmpvVideoControls(callbacks) {
  const wrap = document.querySelector("#view-watch .watch-video-wrap");
  if (!wrap) return;
  const vid = document.getElementById("webPlayerVideo");
  if (vid) vid.style.display = "none";

  let root = document.getElementById("libmpvControls");
  if (!root) {
    root = document.createElement("div");
    root.id = "libmpvControls";
    root.className = "libmpv-controls";
    root.innerHTML = `
      <div class="libmpv-bar" id="libmpvBar">
        <div class="libmpv-seek-wrap" id="libmpvSeekWrap" role="slider" aria-label="Progreso">
          <div class="libmpv-seek-track">
            <div class="libmpv-seek-fill" id="libmpvSeekFill" style="width:0%"></div>
          </div>
        </div>
        <div class="libmpv-bar-row">
          <div class="libmpv-bar-left">
            <button type="button" class="libmpv-btn" id="libmpvPlayBtn" data-icon-state="playing" title="Reproducir / Pausar">${PLAYER_ICONS.pause(16)}</button>
            <button type="button" class="libmpv-btn" id="libmpvMuteBtn" data-icon-state="high" title="Silenciar">${PLAYER_ICONS.volHigh(17)}</button>
            <input type="range" class="libmpv-vol" id="libmpvVolSlider" min="0" max="100" step="1" value="100" aria-label="Volumen">
            <span class="libmpv-time" id="libmpvTime">0:00 / 0:00</span>
            <span class="libmpv-badge" id="libmpvCodecBadge" title="Motor nativo libmpv">libmpv</span>
          </div>
          <div class="libmpv-bar-right">
            <button type="button" class="libmpv-btn" data-native-controls="back" hidden title="Cuadro anterior en pausa">${PLAYER_ICONS.frameBack(15)}</button>
            <button type="button" class="libmpv-btn" data-native-controls="next" hidden title="Cuadro siguiente en pausa">${PLAYER_ICONS.frameNext(15)}</button>
            <button type="button" class="libmpv-btn" data-native-controls="open" title="Salida, pistas y sincronización">${PLAYER_ICONS.quality(16)}</button>
            <button type="button" class="libmpv-btn libmpv-btn-text" id="libmpvSpeedBtn" title="Velocidad">1x</button>
            <button type="button" class="libmpv-btn libmpv-btn-text" id="libmpvAudioOnlyBtn" title="Solo audio">Solo audio</button>
            <button type="button" class="libmpv-btn${state.player.theaterMode ? " is-active" : ""}" id="libmpvTheaterBtn" title="Modo teatro">${state.player.theaterMode ? PLAYER_ICONS.theaterActive(16) : PLAYER_ICONS.theater(16)}</button>
            <button type="button" class="libmpv-btn" id="libmpvFsBtn" data-icon-state="${document.fullscreenElement ? "exit" : "enter"}" title="Pantalla completa">${document.fullscreenElement ? PLAYER_ICONS.fullscreenExit(16) : PLAYER_ICONS.fullscreen(16)}</button>
          </div>
        </div>
      </div>
    `;
    wrap.appendChild(root);

    root.querySelector("#libmpvPlayBtn").addEventListener("click", () => {
      if (_partyCanPlayPause()) libmpvControl({ action: "togglePause" });
    });
    root.querySelector("#libmpvMuteBtn").addEventListener("click", () => {
      const nextMuted = !Boolean(state.player.libmpvState?.muted);
      const saved = _getSavedVolumeState();
      _saveVolumeState(saved.volume, nextMuted);
      libmpvControl({ action: "setMute", muted: nextMuted });
    });
    const volSlider = root.querySelector("#libmpvVolSlider");
    volSlider.addEventListener("input", () => {
      const pct = Math.max(0, Math.min(100, Number(volSlider.value || 0)));
      _saveVolumeState(pct / 100, pct === 0);
      libmpvControl({ action: "setVolume", volume: pct });
      if (pct > 0 && state.player.libmpvState?.muted) {
        libmpvControl({ action: "setMute", muted: false });
      }
    });
    const seekWrap = root.querySelector("#libmpvSeekWrap");
    seekWrap.addEventListener("click", (e) => {
      if (!_partyCanSeek()) return;
      const dur = Number(state.player.libmpvState?.durationSecs || 0);
      if (!dur) return;
      const r = seekWrap.getBoundingClientRect();
      const ratio = Math.max(0, Math.min(1, (e.clientX - r.left) / Math.max(1, r.width)));
      libmpvControl({ action: "seek", seconds: ratio * dur });
    });
    const speeds = [0.75, 1, 1.25, 1.5, 2];
    root.querySelector("#libmpvSpeedBtn").addEventListener("click", () => {
      const cur = Number(state.player.libmpvState?.speed || 1);
      const idx = speeds.findIndex((s) => Math.abs(s - cur) < 0.05);
      const next = speeds[(idx + 1) % speeds.length];
      libmpvControl({ action: "setSpeed", speed: next });
    });
    root.querySelector("#libmpvAudioOnlyBtn").addEventListener("click", () => {
      callbacks?.onToggleAudioOnly?.();
    });
    root.querySelector("#libmpvTheaterBtn").addEventListener("click", (ev) => {
      state.player.theaterMode = !state.player.theaterMode;
      const watchEl = $("#view-watch");
      if (watchEl) watchEl.classList.toggle("watch-theater-active", state.player.theaterMode);
      const layout = watchEl?.querySelector(".watch-layout--video");
      if (layout) layout.classList.toggle("watch-layout--theater", state.player.theaterMode);
      const theaterBtn = ev.currentTarget;
      theaterBtn.classList.toggle("is-active", state.player.theaterMode);
      theaterBtn.innerHTML = state.player.theaterMode ? PLAYER_ICONS.theaterActive(16) : PLAYER_ICONS.theater(16);
      scheduleLibmpvBoundsSync();
    });
    root.querySelector("#libmpvFsBtn").addEventListener("click", () => _toggleLibmpvFullscreen(wrap));
  }
}

function _toggleLibmpvFullscreen(wrap) {
  if (document.fullscreenElement) {
    document.exitFullscreen?.().catch(() => {});
  } else {
    wrap.requestFullscreen?.().catch(() => {});
  }
}

function _bindLibmpvMusicControls() {
  const playBtn = document.getElementById("musicPlayPause");
  if (playBtn && !playBtn.dataset.libmpvBound) {
    playBtn.dataset.libmpvBound = "1";
    playBtn.addEventListener("click", (e) => {
      if (!state.player.libmpvActive || !state.player.libmpvAudioOnly) return;
      e.stopImmediatePropagation();
      if (_partyCanPlayPause()) libmpvControl({ action: "togglePause" });
    }, true);
  }
  const progressWrap = document.getElementById("musicProgressWrap");
  if (progressWrap && !progressWrap.dataset.libmpvBound) {
    progressWrap.dataset.libmpvBound = "1";
    progressWrap.addEventListener("click", (e) => {
      if (!state.player.libmpvActive || !state.player.libmpvAudioOnly) return;
      e.stopImmediatePropagation();
      if (!_partyCanSeek()) return;
      const dur = Number(state.player.libmpvState?.durationSecs || 0);
      if (!dur) return;
      const r = progressWrap.getBoundingClientRect();
      const ratio = Math.max(0, Math.min(1, (e.clientX - r.left) / Math.max(1, r.width)));
      libmpvControl({ action: "seek", seconds: ratio * dur });
    }, true);
  }
  const volInput = document.getElementById("musicVolume");
  if (volInput && !volInput.dataset.libmpvBound) {
    volInput.dataset.libmpvBound = "1";
    volInput.addEventListener("input", (e) => {
      if (!state.player.libmpvActive || !state.player.libmpvAudioOnly) return;
      e.stopImmediatePropagation();
      const v = Math.max(0, Math.min(1, Number(volInput.value || 0)));
      _saveVolumeState(v, v === 0);
      libmpvControl({ action: "setVolume", volume: Math.round(v * 100) });
      if (v > 0 && state.player.libmpvState?.muted) {
        libmpvControl({ action: "setMute", muted: false });
      }
    }, true);
  }
  const volIcon = document.getElementById("musicVolIcon");
  if (volIcon && !volIcon.dataset.libmpvBound) {
    volIcon.dataset.libmpvBound = "1";
    volIcon.addEventListener("click", (e) => {
      if (!state.player.libmpvActive || !state.player.libmpvAudioOnly) return;
      e.stopImmediatePropagation();
      const nextMuted = !Boolean(state.player.libmpvState?.muted);
      const saved = _getSavedVolumeState();
      _saveVolumeState(saved.volume, nextMuted);
      libmpvControl({ action: "setMute", muted: nextMuted });
    }, true);
  }
}

function _renderLibmpvStateUi(s) {
  const rawPos = Number(s.positionSecs);
  const rawDur = Number(s.durationSecs);
  const pos = Number.isFinite(rawPos) && rawPos >= 0 ? rawPos : 0;
  const dur = Number.isFinite(rawDur) && rawDur > 0 ? rawDur : 0;
  const pct = dur > 0 ? Math.max(0, Math.min(100, (pos / dur) * 100)) : 0;

  const pill = document.getElementById("webPlayerBufferPill");
  if (pill) pill.classList.toggle("hidden", !Boolean(s.buffering));

  if (!s.audioOnly) {
    for (const el of document.querySelectorAll('#libmpvBar [data-native-controls]:not([data-native-controls="open"])')) {
      el.hidden = !state.player.engineCapabilities?.frameStep;
      el.disabled = !s.paused || !_partyCanSeek();
    }
    const playBtn = document.getElementById("libmpvPlayBtn");
    if (playBtn) {
      const playState = s.paused ? "paused" : "playing";
      if (playBtn.dataset.iconState !== playState) {
        playBtn.dataset.iconState = playState;
        playBtn.innerHTML = s.paused ? PLAYER_ICONS.play(16) : PLAYER_ICONS.pause(16);
      }
    }
    const muteBtn = document.getElementById("libmpvMuteBtn");
    if (muteBtn) {
      const vol = Number(s.volume ?? 100);
      const muteState = s.muted || vol <= 0 ? "mute" : vol < 50 ? "low" : "high";
      if (muteBtn.dataset.iconState !== muteState) {
        muteBtn.dataset.iconState = muteState;
        muteBtn.innerHTML = muteState === "mute" ? PLAYER_ICONS.volMute(17) : muteState === "low" ? PLAYER_ICONS.volLow(17) : PLAYER_ICONS.volHigh(17);
      }
    }
    const volSlider = document.getElementById("libmpvVolSlider");
    if (volSlider && document.activeElement !== volSlider) {
      volSlider.value = String(Math.round(Number(s.volume ?? 100)));
    }
    const seekFill = document.getElementById("libmpvSeekFill");
    if (seekFill) seekFill.style.width = `${pct.toFixed(2)}%`;
    const timeEl = document.getElementById("libmpvTime");
    if (timeEl) timeEl.textContent = `${fmtDur(pos)} / ${fmtDur(dur)}`;
    const speedBtn = document.getElementById("libmpvSpeedBtn");
    if (speedBtn) speedBtn.textContent = `${Number(s.speed || 1).toFixed(2).replace(/\.00$/, "")}x`;
    const badge = document.getElementById("libmpvCodecBadge");
    if (badge) {
      const hw = s.hwdec ? ` · ${s.hwdec}` : "";
      const res = s.height > 0 ? `${s.height}p` : "";
      badge.textContent = [res, s.videoCodec || "libmpv"].filter(Boolean).join(" ") + hw;
    }
    const root = document.getElementById("libmpvControls");
    if (root && s.paused) root.classList.add("is-visible");
  } else {
    const fill = document.getElementById("musicProgressFill");
    if (fill) fill.style.width = `${pct.toFixed(2)}%`;
    const cur = document.getElementById("musicCurrent");
    if (cur) cur.textContent = fmtDur(pos);
    const durEl = document.getElementById("musicDuration");
    if (durEl && dur > 0) durEl.textContent = fmtDur(dur);
    const playBtn = document.getElementById("musicPlayPause");
    if (playBtn) {
      const nextState = s.paused ? "paused" : "playing";
      if (playBtn.dataset.libmpvPlayState !== nextState) {
        playBtn.dataset.libmpvPlayState = nextState;
        playBtn.innerHTML = s.paused ? PLAYER_ICONS.play(23) : PLAYER_ICONS.pause(23);
      }
      playBtn.setAttribute("aria-pressed", s.paused ? "false" : "true");
      playBtn.title = s.paused ? "Reproducir" : "Pausar";
    }
    const volNorm = Math.max(0, Math.min(1, Number(s.volume ?? 100) / 100));
    const volInput = document.getElementById("musicVolume");
    if (volInput && document.activeElement !== volInput) {
      volInput.value = String(volNorm);
    }
    const volIcon = document.getElementById("musicVolIcon");
    if (volIcon) {
      const muted = Boolean(s.muted) || volNorm <= 0;
      const volKey = `${muted ? "m" : "v"}:${Math.round(volNorm * 20)}`;
      if (volIcon.dataset.libmpvVolKey !== volKey) {
        volIcon.dataset.libmpvVolKey = volKey;
        volIcon.innerHTML = _volIconSvg(muted ? 0 : volNorm, muted, 18);
      }
      volIcon.title = muted ? "Activar sonido" : "Silenciar";
    }
  }

  // The mounted mini-player owns its DOM and reads the latest engine state.
  if (typeof window !== "undefined" && typeof CustomEvent === "function") {
    window.dispatchEvent(new CustomEvent("playzi-mini-sync"));
  }
}

export async function loadLibmpvStream(item, loadId, opts = {}, callbacks = {}) {
  const st = await ensureLibmpvStatus();
  if (!st.enabled && !(opts.audioOnly && st.rustAudio)) return null;

  ++_opGen;
  state.player.nativeGeneration = null;
  closeNativeControls();
  await _ensureEventListener();
  _activeCallbacks = callbacks;
  _eofHandledForLoadId = -1;

  const audioOnly = Boolean(opts.audioOnly);
  const { volume, muted } = _getSavedVolumeState();
  const volPct = Math.round(Math.max(0, Math.min(1, Number(volume ?? 1))) * 100);

  state.player.libmpvActive = true;
  state.player.libmpvAudioOnly = audioOnly;
  state.player.libmpvState = {
    active: true,
    audioOnly,
    paused: Boolean(opts.resumePaused),
    buffering: true,
    positionSecs: Number(opts.resumeTime || 0),
    durationSecs: Number(item.durationSecs || 0),
    volume: volPct,
    muted: Boolean(muted),
    speed: Number(opts.resumeRate || 1) || 1,
  };

  if (audioOnly) {
    document.body.classList.remove("libmpv-video-active");
    _detachBoundsSync();
    _removeLibmpvControls();
    _bindLibmpvMusicControls();
  } else {
    _mountLibmpvVideoControls(callbacks);
    _attachBoundsSync();
    syncLibmpvBounds();
  }

  try {
    const res = await _tauriInvoke("libmpv_load", {
      request: {
        url: item.url,
        quality: opts.quality || state.config?.playbackQuality || "best",
        audioLang: state.player.audioLang || null,
        audioOnly,
        forceRefresh: Boolean(opts.forceRefresh),
        resumeTime: Number.isFinite(opts.resumeTime) && opts.resumeTime > 0.5 ? opts.resumeTime : null,
        resumePaused: Boolean(opts.resumePaused),
        resumeRate: Number.isFinite(opts.resumeRate) && opts.resumeRate > 0 ? opts.resumeRate : 1.0,
        volume: volPct,
        muted: Boolean(muted),
      },
    });
    if (state.player._loadingId !== loadId) return null;
    preparation = null;
    state.player.nativeGeneration = res.libmpv?.generation || null;
    state.player.engineCapabilities = res.libmpv?.engineCapabilities || st.engineCapabilities;
    const audioButton = document.getElementById("nativeAudioOptions");
    if (audioButton) audioButton.hidden = !state.player.nativeGeneration;
    if (!audioOnly) {
      scheduleLibmpvBoundsSync();
    }
    return res;
  } catch (err) {
    const msg = typeof err === "string" ? err : err?.message || String(err);
    if (msg === "superseded" || state.player._loadingId !== loadId) return null;
    console.warn("[libmpv] load failed, falling back to WebView2:", msg);
    _logWebPlayer("libmpv_load_err", { url: item.url, msg });
    toast(st.rustAudio ? "Audio Rust no disponible para esta pista. Usando WebView2" : "libmpv no disponible para este stream; usando motor web");
    await stopLibmpv();
    return null;
  }
}
