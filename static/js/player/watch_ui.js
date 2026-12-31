import { _isMembersOnlyError, api } from "../api.js";
import { UI_ICONS } from "../icons.js";
import {
  _applyPartyPlayerRestrictions,
  _onPartyStateUpdate,
  _partyCanPlayPause,
  _partyCanRemoveQueue,
  _partyIsGuest,
  _updateWatchPartyBar,
} from "../party.js";
import {
  _applySavedVolumeToMusic,
  _applySavedVolumeToVideo,
  _getSavedVolumeState,
  _saveVolumeState,
  _setupMusicListeners,
  _sliderToLinearVolume,
} from "../player/audio.js";
import { _applyVideoDetailsToPlayer } from "../player/controls.js";
import {
  _destroyPlayer,
  _activePlayback,
  _getAudioEl,
  _nativePlayerBarHtml,
  _onTrackEnded,
  _teardownMediaSurface,
  loadWebPlayerItem,
} from "../player/engine.js";
import { isEqEnabled } from "../player/equalizer.js";
import { renderLyricsPanel } from "../player/lyrics.js";
import {
  isLibmpvActive,
  libmpvControl,
} from "../player/libmpv_bridge.js";
import {
  miniMascotAvatarHtml,
  openCompanionFloating,
  startMascotSync,
  updateMascotWidgets,
  watchMascotCardHtml,
} from "../companion/mascot.js";
import { getSleepTimerBadgeText, isSleepTimerActive } from "../player/sleep_timer.js";
import { $, IS_TAURI, MASCOT_SCRUBBER_SVG, PLAYER_ICONS, PLAYZI_SPINNER_SVG, state } from "../state.js";
import { VirtualListController } from "../virtual_list.js";
import {
  _ambient,
  _ambientClear,
  _ambientDrawImage,
  _ambientDrawStaticThumb,
  _ambientStop,
  _volIconSvg,
  setView,
} from "../theme.js";
import {
  _followButtonHtml,
  _formatPublishDateEs,
  _formatRelativeTimeEs,
  _formatRichText,
  _formatTime,
  _formatViewCountEs,
  _isShort,
  _renderChannelMetaHtml,
  _resolveItemChannelUrl,
  escapeHtml,
  normalizeThumbUrl,
  thumbAttrs,
  thumbSrc,
  upgradeThumbUrl,
} from "../utils.js";

let _miniInterval = null;
let _hideMiniTimer = null;
let _osdTimer = null;
let _watchMoreEl = null;
let _watchMoreTrigger = null;
let _watchUiBound = false;

const _MORE_ICON = (s = 15) => `<svg class="pz-ico" width="${s}" height="${s}" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><circle cx="5.5" cy="12" r="2"/><circle cx="12" cy="12" r="2"/><circle cx="18.5" cy="12" r="2"/></svg>`;

export function showPlayerOsd(label) {
  const el = document.getElementById("playerOsd");
  if (!el || !label) return;
  el.textContent = String(label);
  el.classList.add("is-visible");
  if (_osdTimer) clearTimeout(_osdTimer);
  _osdTimer = setTimeout(() => {
    el.classList.remove("is-visible");
    _osdTimer = null;
  }, 280);
}

if (typeof window !== "undefined") {
  window.__playziOsd = showPlayerOsd;
}

function _closeWatchMoreMenu(restoreFocus = false) {
  if (_watchMoreEl) {
    _watchMoreEl.remove();
    _watchMoreEl = null;
  }
  if (_watchMoreTrigger) {
    _watchMoreTrigger.setAttribute("aria-expanded", "false");
    if (restoreFocus) _watchMoreTrigger.focus?.();
    _watchMoreTrigger = null;
  }
}

function _toggleWatchMoreMenu(trigger, kind) {
  if (_watchMoreTrigger === trigger && _watchMoreEl) {
    _closeWatchMoreMenu(false);
    return;
  }
  _closeWatchMoreMenu(false);
  const eqOn = isEqEnabled();
  const sleepOn = isSleepTimerActive();
  const sleepLabel = sleepOn ? `Apagado (${getSleepTimerBadgeText()})` : "Apagado";
  const ambientOn = Boolean(state.player.ambientLight);
  const pop = document.createElement("div");
  pop.className = "pz-menu-popover";
  pop.setAttribute("role", "menu");
  pop.setAttribute("aria-label", "Más acciones del reproductor");
  pop.innerHTML = kind === "video"
    ? `
      <button class="pz-menu-item${eqOn ? " btn-player-ctrl-on" : ""}" type="button" role="menuitem" data-eq-open="1" aria-pressed="${eqOn ? "true" : "false"}">${PLAYER_ICONS.eq(14)}<span>EQ</span></button>
      <button class="pz-menu-item${sleepOn ? " btn-player-ctrl-on" : ""}" type="button" role="menuitem" data-sleep-timer-open="1" aria-pressed="${sleepOn ? "true" : "false"}">${PLAYER_ICONS.sleep(14)}<span data-sleep-label>${escapeHtml(sleepLabel)}</span></button>
      <button class="pz-menu-item${ambientOn ? " btn-player-ctrl-on" : ""}" type="button" role="menuitem" id="toggleAmbientLight" aria-pressed="${ambientOn ? "true" : "false"}">${PLAYER_ICONS.ambient(14)}<span>Ambiente</span></button>
      <div class="pz-menu-sep" role="separator"></div>
      <button class="pz-menu-item" type="button" role="menuitem" data-watch-download="audio">${PLAYER_ICONS.headphones(14)}<span>Descargar audio</span></button>
      <button class="pz-menu-item" type="button" role="menuitem" id="playerExternal">${PLAYER_ICONS.external(14)}<span>Abrir externo</span></button>
    `
    : `
      <button class="pz-menu-item${sleepOn ? " btn-player-ctrl-on" : ""}" type="button" role="menuitem" data-sleep-timer-open="1" aria-pressed="${sleepOn ? "true" : "false"}">${PLAYER_ICONS.sleep(14)}<span data-sleep-label>${escapeHtml(sleepLabel)}</span></button>
      <button class="pz-menu-item${ambientOn ? " btn-player-ctrl-on" : ""}" type="button" role="menuitem" id="toggleAmbientLight" aria-pressed="${ambientOn ? "true" : "false"}">${PLAYER_ICONS.ambient(14)}<span>Ambiente</span></button>
      <div class="pz-menu-sep" role="separator"></div>
      <button class="pz-menu-item" type="button" role="menuitem" data-watch-download="audio">${PLAYER_ICONS.download(14)}<span>Descargar</span></button>
      <button class="pz-menu-item" type="button" role="menuitem" id="playerExternal">${PLAYER_ICONS.external(14)}<span>Abrir externo</span></button>
    `;

  pop.style.position = "fixed";
  pop.style.visibility = "hidden";
  document.body.appendChild(pop);
  const btnRect = trigger.getBoundingClientRect();
  const popRect = pop.getBoundingClientRect();
  const left = Math.max(8, Math.min(window.innerWidth - popRect.width - 8, btnRect.right - popRect.width));
  const preferBelow = btnRect.bottom + 6 + popRect.height <= window.innerHeight - 8;
  const top = preferBelow
    ? btnRect.bottom + 6
    : Math.max(8, btnRect.top - popRect.height - 6);
  pop.style.left = `${left}px`;
  pop.style.top = `${top}px`;
  pop.style.visibility = "";
  pop.addEventListener("click", (ev) => {
    if (ev.target.closest(".pz-menu-item")) {
      setTimeout(() => _closeWatchMoreMenu(false), 0);
    }
  });
  _watchMoreEl = pop;
  _watchMoreTrigger = trigger;
  trigger.setAttribute("aria-expanded", "true");
  pop.querySelector(".pz-menu-item")?.focus?.();
}

function _toggleCurrentMute() {
  const { volume, muted } = _getSavedVolumeState();
  const nextMuted = !(muted || volume === 0);
  const nextVol = !nextMuted && volume === 0 ? _sliderToLinearVolume(0.7) : volume;
  _saveVolumeState(nextVol, nextMuted);
  if (isLibmpvActive()) {
    libmpvControl({ action: "setMute", muted: nextMuted });
    if (!nextMuted && volume === 0) {
      libmpvControl({ action: "setVolume", volume: Math.round(nextVol * 100) });
    }
    return;
  }
  const useMusic = Boolean(state.player.audioOnly);
  if (useMusic) {
    _applySavedVolumeToMusic();
  } else if (state.player.vjs && !state.player.vjs.isDisposed()) {
    _applySavedVolumeToVideo(state.player.vjs);
  }
}

function _ensureWatchUiDelegation() {
  if (_watchUiBound) return;
  _watchUiBound = true;
  document.addEventListener("click", (ev) => {
    const moreBtn = ev.target.closest?.("[data-watch-more]");
    if (moreBtn) {
      ev.stopPropagation();
      _toggleWatchMoreMenu(moreBtn, moreBtn.dataset.watchMore || "video");
      return;
    }
    if (ev.target.closest?.("#pipMuteBtn")) {
      ev.stopPropagation();
      _toggleCurrentMute();
    }
  });
  document.addEventListener("pointerdown", (ev) => {
    if (!_watchMoreEl) return;
    if (_watchMoreEl.contains(ev.target)) return;
    if (_watchMoreTrigger?.contains?.(ev.target)) return;
    _closeWatchMoreMenu(false);
  }, true);
  document.addEventListener("keydown", (ev) => {
    if (ev.key === "Escape" && _watchMoreEl) {
      ev.preventDefault();
      ev.stopPropagation();
      _closeWatchMoreMenu(true);
      return;
    }
    if (ev.key === "Enter" || ev.key === " ") {
      const target = ev.target;
      if (target?.matches?.(".queue-item[data-related-url]")) {
        ev.preventDefault();
        target.click();
      }
    }
  }, true);
  window.addEventListener("resize", () => _closeWatchMoreMenu(false));
}

function _watchTopbarHtml() {
  const title = state.player.current?.title || "";
  const focusOn = document.body.classList.contains("watch-focus");
  return `
    <div class="watch-topbar">
      <button class="btn btn-ghost btn-with-ico" type="button" id="watchBack" aria-label="Volver">${PLAYER_ICONS.back(14)}<span>Volver</span></button>
      <div class="watch-topbar-title" id="watchTopbarTitle">${escapeHtml(title)}</div>
      <button type="button" class="btn btn-ghost" data-content="focus" aria-pressed="${focusOn ? "true" : "false"}">Concentración</button>
    </div>`;
}

function _watchSidebarHtml() {
  const c = state.watchSidebarCollapsed || {};
  const partyActive = Boolean(state.party?.active);
  return `
      <div class="watch-sidebar">
        ${watchMascotCardHtml()}
        <div class="watch-sidebar-section watch-sidebar-section--users${c.users ? " is-collapsed" : ""}" id="watch-users-section"${partyActive ? "" : ' style="display:none"'}>
          <button class="watch-queue-hdr" type="button" data-watch-section-toggle="users" aria-expanded="${c.users ? "false" : "true"}">
            <span id="watch-users-hdr">Usuarios</span>
            <span class="watch-section-chevron" aria-hidden="true">${UI_ICONS.chevronDown(14)}</span>
          </button>
          <div id="watch-users" class="watch-queue-list watch-users-list"></div>
        </div>
        <div class="watch-sidebar-section watch-sidebar-section--lyrics${c.lyrics === false ? "" : " is-collapsed"}" id="watch-lyrics-section">
          <button class="watch-queue-hdr" type="button" data-watch-section-toggle="lyrics" aria-expanded="${c.lyrics === false ? "true" : "false"}">
            <span id="watch-lyrics-hdr">Letras</span>
            <span class="watch-section-chevron" aria-hidden="true">${UI_ICONS.chevronDown(14)}</span>
          </button>
          <div id="watch-lyrics" class="watch-lyrics-body"></div>
        </div>
        <div class="watch-sidebar-section watch-sidebar-section--queue${c.queue ? " is-collapsed" : ""}" id="watch-queue-section">
          <button class="watch-queue-hdr" type="button" data-watch-section-toggle="queue" aria-expanded="${c.queue ? "false" : "true"}">
            <span id="watch-queue-hdr">Cola</span>
            <span class="watch-section-chevron" aria-hidden="true">${UI_ICONS.chevronDown(14)}</span>
          </button>
          <div id="watch-queue" class="watch-queue-list"></div>
        </div>
        <div class="watch-sidebar-section watch-sidebar-section--related${c.related ? " is-collapsed" : ""}" id="watch-related-section">
          <button class="watch-queue-hdr" type="button" data-watch-section-toggle="related" aria-expanded="${c.related ? "false" : "true"}">
            <span id="watch-related-hdr">Relacionados</span>
            <span class="watch-section-chevron" aria-hidden="true">${UI_ICONS.chevronDown(14)}</span>
          </button>
          <div id="watch-related" class="watch-queue-list"></div>
        </div>
      </div>`;
}

function _videoLayoutHtml() {
  return `
    <div id="watch-party-bar"></div>
    <div class="pip-exit-bar">
      <span class="pip-exit-title">Playzi PiP</span>
      <div class="pip-exit-actions">
        <button class="btn btn-ghost btn-sm pip-queue-btn${state.player.pipQueueOpen ? " btn-player-ctrl-on" : ""}" type="button" data-pip-queue-toggle="1" aria-pressed="${state.player.pipQueueOpen ? "true" : "false"}" title="Mostrar u ocultar lista de reproducción">Cola</button>
        <button class="btn btn-ghost btn-sm pip-exit-btn" type="button" data-pip-toggle="1" title="Salir de PiP (Esc)">Restaurar</button>
      </div>
    </div>
    ${_watchTopbarHtml()}
    <div class="watch-layout watch-layout--video${state.player.theaterMode ? " watch-layout--theater" : ""}">
      <div class="watch-main">
        <div class="watch-video-stage">
          <div class="watch-video-wrap">
            <video id="webPlayerVideo" class="video-js vjs-default-skin vjs-big-play-centered" preload="auto" playsinline crossorigin="anonymous"></video>
            <div id="playerOsd" class="player-osd" aria-live="polite" aria-atomic="true"></div>
            <div id="webPlayerOverlay" class="player-overlay" style="display:none">
              <div class="player-overlay-card">
                <div class="player-overlay-spinner" aria-hidden="true">${PLAYZI_SPINNER_SVG}</div>
                <div class="player-overlay-title" id="webPlayerOverlayStage">Conectando con YouTube...</div>
                <div class="player-overlay-bar"><div class="player-overlay-bar-fill"></div></div>
                <div class="player-overlay-sub" id="webPlayerOverlaySub"></div>
                <div class="player-overlay-actions hidden" id="webPlayerOverlayActions">
                  <button class="btn btn-ghost btn-sm" type="button" data-action="retry-web-player">Reintentar</button>
                  <button class="btn btn-ghost btn-sm" type="button" id="overlayExternalBtn">Abrir externo</button>
                </div>
              </div>
            </div>
            <div id="webPlayerBufferPill" class="player-buffer-pill hidden">
              <span class="player-buffer-dot"></span>
              <span>Almacenando en búfer...</span>
            </div>
          </div>
        </div>
        <div id="watch-info"></div>
        <div id="watch-description-root"></div>
        <div id="watch-comments-root"></div>
      </div>
      ${_watchSidebarHtml()}
    </div>
  `;
}

function _canToggleVideoMode(item = state.player.current || state.player.queue?.[state.player.index]) {
  if (!item) return true;
  if (item.isLocal || item.source === "local") return false;
  const url = String(item.url || "").trim();
  if (url && !/^https?:\/\//i.test(url)) return false;
  return true;
}

function _audioOnlyToggleConfig(audioOnly = Boolean(state.player.audioOnly)) {
  if (audioOnly) {
    return {
      mode: "video",
      label: "Ver video",
      title: "Cambiar a modo video",
      html: `${PLAYER_ICONS.video(14)}<span>Ver video</span>`,
    };
  }
  return {
    mode: "audio",
    label: "Solo audio",
    title: "Cambiar a modo solo audio",
    html: `${PLAYER_ICONS.headphones(14)}<span>Solo audio</span>`,
  };
}

function _musicLayoutHtml() {
  const canToggleVideo = _canToggleVideoMode();
  const modeToggle = _audioOnlyToggleConfig(Boolean(state.player.audioOnly));
  const { volume, muted } = _getSavedVolumeState();
  const isMuted = Boolean(muted || volume === 0);
  const muteLabel = isMuted ? "Activar sonido" : "Silenciar";
  const rep = state.player.repeat;
  const repTitle = rep === "none" ? "Repetir" : rep === "one" ? "Repetir: una" : "Repetir: todas";
  return `
    <div id="watch-party-bar"></div>
    <div class="pip-exit-bar">
      <span class="pip-exit-title">Playzi PiP</span>
      <div class="pip-exit-actions">
        <button class="btn btn-ghost btn-sm pip-mute-btn" type="button" id="pipMuteBtn" aria-label="${muteLabel}" aria-pressed="${isMuted ? "true" : "false"}" title="${muteLabel}">${_volIconSvg(isMuted ? 0 : volume, isMuted, 14)}</button>
        <button class="btn btn-ghost btn-sm pip-queue-btn${state.player.pipQueueOpen ? " btn-player-ctrl-on" : ""}" type="button" data-pip-queue-toggle="1" aria-pressed="${state.player.pipQueueOpen ? "true" : "false"}" title="Mostrar u ocultar lista de reproducción">Cola</button>
        <button class="btn btn-ghost btn-sm pip-exit-btn" type="button" data-pip-toggle="1" title="Salir de PiP (Esc)">Restaurar</button>
      </div>
    </div>
    ${_watchTopbarHtml()}
    <div class="watch-layout watch-layout--music">
      <div class="watch-main watch-main--music">
        <button type="button" id="nativeAudioOptions" class="btn btn-ghost" data-native-controls="open" ${state.player.nativeGeneration ? "" : "hidden"}>Salida y ecualizador</button>
        <div class="music-player-card">
          <div id="playerOsd" class="player-osd" aria-live="polite" aria-atomic="true"></div>
          <div class="music-art-wrap">
            <img id="musicArt" class="music-art" src="" alt="" crossorigin="anonymous" referrerpolicy="no-referrer" style="display:none"
              data-music-art="1"
              data-thumb-fallback="1">
            <div class="music-art-fallback" id="musicArtFallback">${PLAYER_ICONS.musicNote(58)}</div>
          </div>
          <div id="musicTitle" class="music-title">...</div>
          <div id="musicArtist" class="music-artist"></div>
          <div class="music-progress">
            <span id="musicCurrent" class="music-time">0:00</span>
            <div class="music-track" id="musicProgressWrap" role="slider" tabindex="0" aria-label="Progreso de reproducción" aria-valuemin="0" aria-valuemax="100" aria-valuenow="0" aria-valuetext="0:00 de 0:00">
              <div class="music-fill" id="musicProgressFill" style="width:0%"><span class="music-scrubber-thumb" aria-hidden="true">${MASCOT_SCRUBBER_SVG}</span></div>
            </div>
            <span id="musicDuration" class="music-time">0:00</span>
          </div>
          <div class="music-controls">
            <button class="music-ctrl-sm ${state.player.shuffle ? "btn-player-ctrl-on" : ""}" id="ctrlShuffle" type="button" aria-label="${state.player.shuffle ? "Aleatorio: activo" : "Aleatorio"}" aria-pressed="${state.player.shuffle ? "true" : "false"}" title="${state.player.shuffle ? "Aleatorio: activo" : "Aleatorio"}">${PLAYER_ICONS.shuffle(18)}</button>
            <button class="music-btn" id="watchPrev" type="button" aria-label="Anterior" title="Anterior">${PLAYER_ICONS.prev(21)}</button>
            <button class="music-btn music-btn--play" id="musicPlayPause" type="button" aria-label="Reproducir" aria-pressed="false" title="Play/Pausa">${PLAYER_ICONS.play(23)}</button>
            <button class="music-btn" id="watchNext" type="button" aria-label="Siguiente" title="Siguiente">${PLAYER_ICONS.next(21)}</button>
            <button class="music-ctrl-sm ${rep !== "none" ? "btn-player-ctrl-on" : ""}" id="ctrlRepeat" type="button" aria-label="${repTitle}" aria-pressed="${rep !== "none" ? "true" : "false"}" title="${repTitle}">${rep === "one" ? PLAYER_ICONS.repeatOne(18) : PLAYER_ICONS.repeat(18)}</button>
          </div>
          <div class="music-extra-ctrl">
            <div class="watch-mode-group" role="group" aria-label="Modos de reproducción">
              <button class="btn btn-ghost btn-player-ctrl btn-player-ctrl--label ${state.player.autoplay ? "btn-player-ctrl-on" : ""}" type="button" id="ctrlAutoplay" aria-pressed="${state.player.autoplay ? "true" : "false"}" title="${state.player.autoplay ? "Autoplay: activo" : "Autoplay: inactivo"}">Autoplay</button>
              <button class="btn btn-ghost btn-player-ctrl btn-player-ctrl--label btn-with-ico" type="button" id="toggleAudioOnly" data-mode="${modeToggle.mode}" title="${modeToggle.title}" aria-label="${modeToggle.label}"${canToggleVideo ? "" : " hidden"}>${modeToggle.html}</button>
            </div>
          </div>
          <div class="music-volume">
            <button type="button" class="music-vol-icon" id="musicVolIcon" aria-label="${muteLabel}" aria-pressed="${isMuted ? "true" : "false"}" title="${muteLabel}">${_volIconSvg(isMuted ? 0 : volume, isMuted, 18)}</button>
            <input type="range" id="musicVolume" class="volume-slider" min="0" max="1" step="0.01" value="${isMuted ? 0 : 1}" aria-label="Volumen" aria-valuetext="${isMuted ? 0 : 100}%">
          </div>
          <div class="music-actions">
            <span id="musicFollow"></span>
            <button class="btn btn-ghost btn-with-ico ${state.player.pipMode ? "btn-player-ctrl-on" : ""}" type="button" data-pip-toggle="1" aria-pressed="${state.player.pipMode ? "true" : "false"}" title="Ventana flotante siempre visible (PiP)">${PLAYER_ICONS.pip(14)}<span>PiP</span></button>
            <button class="btn btn-ghost btn-with-ico ${isEqEnabled() ? "btn-player-ctrl-on" : ""}" type="button" data-eq-open="1" aria-pressed="${isEqEnabled() ? "true" : "false"}" title="Ecualizador y audio avanzado">${PLAYER_ICONS.eq(14)}<span>EQ</span></button>
            <button class="btn btn-ghost btn-with-ico pz-menu-trigger" type="button" data-watch-more="music" aria-haspopup="menu" aria-expanded="false" aria-label="Más acciones" title="Más acciones">${_MORE_ICON(16)}</button>
          </div>
          <div id="musicStatus" class="player-status" style="display:none"></div>
          <audio id="webPlayerAudio" autoplay crossorigin="anonymous"></audio>
        </div>
      </div>
      ${_watchSidebarHtml()}
    </div>
  `;
}

export function renderWatch(prepared = null) {
  _ensureWatchUiDelegation();
  _closeWatchMoreMenu(false);
  const root = $("#view-watch");
  const useMusicLayout = Boolean(state.player.audioOnly);
  const hasCorrectLayout = useMusicLayout
    ? Boolean(root.querySelector(".watch-layout--music") && _getAudioEl())
    : Boolean(root.querySelector(".watch-layout--video") && document.getElementById("webPlayerVideo"));

  if (!hasCorrectLayout) {
    _teardownMediaSurface(prepared);
    _ambient.hasDrawnFrame = false;
    _ambient.corsBlocked = false;
    _ambient.fallbackThumbKey = "";
    root.innerHTML = useMusicLayout ? _musicLayoutHtml() : _videoLayoutHtml();
    if (useMusicLayout) {
      const ac = new AbortController();
      state.player._listenerAbort = ac;
      const sig = { signal: ac.signal };
      // music: ended listener on native <audio>
      if (prepared) {
        const slot = root.querySelector("audio");
        slot.parentElement.moveBefore(prepared.root, slot);
        slot.remove();
        prepared.root.hidden = false;
      }
      const media = prepared?.media || $("#webPlayerAudio");
      media.addEventListener("ended", () => { _onTrackEnded(); }, sig);
      _setupMusicListeners(sig);
    }
    // video: ended listener added inside ensureVideoPlayer()
  }

  root.classList.toggle("watch-theater-active", !useMusicLayout && Boolean(state.player.theaterMode));
  _updateWatchMeta();
  _updatePlayerControls();
  _updateWatchUsers();
  _updateWatchQueue();
  _updateWatchRelated();
  renderLyricsPanel();
  _updateWatchPartyBar();
  _applyPartyPlayerRestrictions();
  updateMascotWidgets();
  startMascotSync();
}

export function _updateWatchMeta(error = "") {
  const useMusicLayout = Boolean(state.player.audioOnly);
  if (useMusicLayout && $("#musicTitle")) {
    _updateMusicMeta(error);
  } else {
    _updateVideoMeta(error);
  }
  if (document.getElementById("miniPlayer")) {
    _updateMiniPlayer();
  }
}

export function _startLoadingStatus(initialStage = "Conectando con YouTube...") {
  _stopLoadingStatus();
  state.player.loading = true;
  state.player.buffering = false;
  state.player.loadingStage = initialStage;
  state.player.loadingStartedAt = Date.now();
  _renderLoadingOverlayText();
  state.player._loadingTimer = setInterval(() => {
    if (!state.player.loading) {
      _stopLoadingStatus();
      return;
    }
    const elapsedSec = Math.floor((Date.now() - state.player.loadingStartedAt) / 1000);
    if (state.player.loadingStage === "Conectando con YouTube..." && elapsedSec >= 2) {
      state.player.loadingStage = "Resolviendo stream y calidades...";
    } else if (state.player.loadingStage === "Resolviendo stream y calidades..." && elapsedSec >= 5) {
      state.player.loadingStage = "Obteniendo enlace de reproducción...";
    }
    _renderLoadingOverlayText();
  }, 500);
}

export function _setLoadingStage(stage) {
  state.player.loadingStage = stage;
  _renderLoadingOverlayText();
}

export function _stopLoadingStatus() {
  if (state.player._loadingTimer) {
    clearInterval(state.player._loadingTimer);
    state.player._loadingTimer = null;
  }
  state.player.loading = false;
  state.player.loadingStage = "";
  const overlay = $("#webPlayerOverlay");
  if (overlay) overlay.style.display = "none";
  const pill = $("#webPlayerBufferPill");
  if (pill) pill.classList.add("hidden");
}

function _renderLoadingOverlayText() {
  const stage = state.player.loadingStage || "Cargando video...";
  const elapsedSec = state.player.loadingStartedAt
    ? Math.max(0, Math.floor((Date.now() - state.player.loadingStartedAt) / 1000))
    : 0;
  const stageEl = $("#webPlayerOverlayStage");
  if (stageEl) stageEl.textContent = stage;
  const subEl = $("#webPlayerOverlaySub");
  if (subEl) {
    if (elapsedSec >= 6) {
      subEl.textContent = `Esto puede tardar unos segundos la primera vez (${elapsedSec}s)`;
    } else if (elapsedSec >= 2) {
      subEl.textContent = `Preparando reproducción (${elapsedSec}s)...`;
    } else {
      subEl.textContent = "Por favor espera un momento";
    }
  }
  const actionsEl = $("#webPlayerOverlayActions");
  if (actionsEl) {
    actionsEl.classList.toggle("hidden", elapsedSec < 12);
  }
  const infoStatus = $("#watchLoadingBannerText");
  if (infoStatus) {
    infoStatus.textContent = elapsedSec >= 2 ? `${stage} (${elapsedSec}s)` : stage;
  }
  const musicStatus = $("#musicStatus");
  if (musicStatus && state.player.loading) {
    musicStatus.innerHTML = `<span class="loading-pulse-dot"></span><span>${escapeHtml(elapsedSec >= 2 ? `${stage} (${elapsedSec}s)` : stage)}</span>`;
    musicStatus.style.display = "";
    musicStatus.className = "player-status player-status--loading";
  }
}

function _updateVideoOverlay(error = "") {
  const overlay = $("#webPlayerOverlay");
  if (!overlay) return;
  if (state.player.loading && !error) {
    const thumb = state.player.current?.thumbnail;
    overlay.style.backgroundImage = thumb ? `url("${thumbSrc(thumb, true)}")` : "";
    overlay.style.display = "flex";
    _renderLoadingOverlayText();
    if (thumb) _ambientDrawStaticThumb(thumb);
  } else {
    overlay.style.display = "none";
  }
}

function _updateVideoMeta(error = "") {
  _updateVideoOverlay(error);
  const el = $("#watch-info");
  if (!el) return;
  const item = state.player.current;
  const details = state.player.details;
  const title = item?.title || item?.url || "...";
  const channel = item?.channel || "";
  const channelUrl = item?.channelUrl || "";
  const browseChannelUrl = _resolveItemChannelUrl(item);
  const duration = item?.durationText || "";
  const channelHtml = _renderChannelMetaHtml(channel, browseChannelUrl, true);
  const isPartyGuest = _partyIsGuest();
  const hasPrev = !isPartyGuest && state.player.index > 0;
  const hasNext = !isPartyGuest && state.player.index < state.player.queue.length - 1;
  const membersOnlyErr = _isMembersOnlyError(error);
  const isMembers = Boolean(item?.membersOnly || membersOnlyErr);

  const viewsText = details?.viewCountText || _formatViewCountEs(details?.viewCount || item?.viewCount);
  const pubDateText = details?.publishDateText || _formatPublishDateEs(details?.publishDate);
  const relDateText = details?.relativeDateText || _formatRelativeTimeEs(details?.publishDate);
  const likeText = details?.likeCountText || "";
  const metaChips = [];
  if (viewsText) metaChips.push(escapeHtml(viewsText));
  if (pubDateText) metaChips.push(`Publicado: ${escapeHtml(pubDateText)}`);
  if (relDateText && (!pubDateText || !pubDateText.toLowerCase().includes(relDateText.toLowerCase()))) {
    metaChips.push(escapeHtml(relDateText));
  }
  if (likeText) metaChips.push(`${UI_ICONS.thumbUp(13)}<span>${escapeHtml(likeText)}</span>`);

  const errorBannerHtml = !error
    ? ""
    : membersOnlyErr
      ? `<div class="player-info-card player-info-card--members">
          <div class="player-info-card-body">
            <span class="tag tag-members">${UI_ICONS.star(12)}<span>Solo miembros</span></span>
            <span>Este video es exclusivo para miembros del canal. Necesitas una membresía activa en tu cuenta de YouTube para reproducirlo.</span>
          </div>
          <div class="player-info-card-actions">
            ${item?.url && /^https?:\/\//i.test(String(item.url).trim()) ? `<a class="btn btn-ghost" href="${escapeHtml(item.url)}" target="_blank" rel="noopener noreferrer">Abrir en YouTube</a>` : ""}
            <button class="btn btn-ghost" type="button" data-action="retry-web-player">Reintentar</button>
          </div>
        </div>`
      : `<div class="player-error-card"><span>⚠ ${escapeHtml(error)}</span><button class="btn btn-ghost" type="button" data-action="retry-web-player">Reintentar</button></div>`;
  const overlayEl = document.getElementById("webPlayerOverlay");
  const overlayVisible = Boolean(overlayEl && overlayEl.style.display !== "none");
  const topbarTitle = document.getElementById("watchTopbarTitle");
  if (topbarTitle) topbarTitle.textContent = title;
  el.innerHTML = `
    <div class="watch-title">${escapeHtml(title)}</div>
    <div class="watch-channel">${channelHtml}${duration ? ` · ${escapeHtml(duration)}` : ""}${isMembers ? ` <span class="tag tag-members" title="Video exclusivo para miembros del canal">${UI_ICONS.star(12)}<span>Solo miembros</span></span>` : ""}</div>
    ${metaChips.length ? `<div class="watch-meta-row">${metaChips.map((c) => `<span class="watch-meta-chip">${c}</span>`).join(`<span class="watch-meta-sep">·</span>`)}</div>` : ""}
    <div class="watch-actions">
      <div class="watch-actions-primary">
        <button class="btn btn-ghost btn-with-ico" type="button" id="watchPrev" aria-label="Anterior" ${hasPrev ? "" : "disabled"}>${PLAYER_ICONS.prev(15)}<span>Anterior</span></button>
        <button class="btn btn-ghost btn-with-ico" type="button" id="watchNext" aria-label="Siguiente" ${hasNext ? "" : "disabled"}><span>Siguiente</span>${PLAYER_ICONS.next(15)}</button>
        ${_followButtonHtml(channelUrl, channel)}
        <button class="btn btn-ghost btn-with-ico ${state.player.pipMode ? "btn-player-ctrl-on" : ""}" type="button" data-pip-toggle="1" aria-pressed="${state.player.pipMode ? "true" : "false"}" title="Ventana flotante siempre visible (PiP)">${PLAYER_ICONS.pip(14)}<span>PiP</span></button>
        <button class="btn btn-ghost btn-with-ico" type="button" data-watch-download="video">${PLAYER_ICONS.download(14)}<span>Descargar</span></button>
        <button class="btn btn-ghost btn-with-ico" type="button" id="toggleAudioOnly" data-mode="audio" title="Cambiar a modo solo audio" aria-label="Solo audio"${_canToggleVideoMode(item) ? "" : " hidden"}>${PLAYER_ICONS.headphones(14)}<span>Solo audio</span></button>
      </div>
      <div class="watch-mode-group" role="group" aria-label="Modos de reproducción">
        ${_playerCtrlsHtml()}
      </div>
      <button class="btn btn-ghost btn-with-ico pz-menu-trigger" type="button" data-watch-more="video" aria-haspopup="menu" aria-expanded="false" aria-label="Más acciones" title="Más acciones">${_MORE_ICON(16)}</button>
    </div>
    ${_nativePlayerBarHtml()}
    ${state.player.loading && !overlayVisible ? `<div class="player-status player-status--loading"><span class="loading-pulse-dot"></span><span id="watchLoadingBannerText">${escapeHtml(state.player.loadingStage || "Cargando video...")}</span></div>` : ""}
    ${errorBannerHtml}
  `;
  _renderWatchDescription();
  _renderWatchComments();
  _applyPartyPlayerRestrictions();
}

export function _renderWatchDescription() {
  const root = $("#watch-description-root");
  if (!root) return;
  const details = state.player.details;
  if (state.player.detailsLoading && !details) {
    root.innerHTML = `<div class="watch-desc-card watch-desc-card--loading"><span class="loading-pulse-dot"></span><span>Cargando descripción e información del video...</span></div>`;
    return;
  }
  const desc = (details?.description || "").trim();
  const chapters = details?.chapters || [];
  if (!desc && !chapters.length) {
    root.innerHTML = "";
    return;
  }
  const expanded = Boolean(state.player.descExpanded);
  const isLong = desc.length > 260 || (desc.match(/\n/g) || []).length >= 3;
  const chaptersStripHtml = chapters.length
    ? `<div class="watch-chapters-strip">
        <div class="watch-chapters-strip-hdr">Capítulos (${chapters.length})</div>
        <div class="watch-chapters-chips">
          ${chapters.map((ch) => `<button type="button" class="watch-chapter-chip" data-seek-sec="${Math.floor(ch.startTime)}" title="${escapeHtml(ch.title)}"><span class="watch-chapter-chip-time">${_formatTime(ch.startTime)}</span><span class="watch-chapter-chip-title">${escapeHtml(ch.title)}</span></button>`).join("")}
        </div>
      </div>`
    : "";

  root.innerHTML = `
    <div class="watch-desc-card${expanded ? " is-expanded" : ""}">
      ${desc ? `<div class="watch-desc-body${!expanded && isLong ? " is-clamped" : ""}">${_formatRichText(desc)}</div>` : ""}
      ${isLong ? `<button type="button" class="watch-desc-toggle" data-watch-action="toggle-desc">${expanded ? "Mostrar menos" : "Mostrar más"}</button>` : ""}
      ${chaptersStripHtml}
    </div>
  `;
}

function _renderWatchComments() {
  const root = $("#watch-comments-root");
  if (!root) return;
  const details = state.player.details;
  if (!details && !state.player.detailsLoading) {
    root.innerHTML = "";
    return;
  }
  if (state.player.detailsLoading && !details) {
    root.innerHTML = "";
    return;
  }
  const sortOpts = details?.commentsSortOptions || [];
  const comments = state.player.comments || [];
  const totalLabel = state.player.commentsTotalText || (comments.length ? `${comments.length}${state.player.commentsNext ? "+" : ""} comentarios` : "Comentarios");
  const sortHtml = sortOpts.length > 1
    ? `<div class="watch-comments-sort">
        ${sortOpts.map((opt, idx) => `<button type="button" class="btn btn-ghost btn-sm${idx === state.player.commentsSortIndex ? " active" : ""}" data-comment-sort="${idx}">${escapeHtml(opt.label)}</button>`).join("")}
      </div>`
    : "";

  const renderItem = (c, isReply = false) => {
    const repState = state.player.commentsReplies[c.id];
    const repliesHtml = !isReply && (c.replyCount > 0 || c.repliesContinuation)
      ? `<div class="comment-replies-wrap">
          <button type="button" class="comment-replies-toggle" data-comment-replies="${escapeHtml(c.id)}">
            ${repState?.open ? `${UI_ICONS.chevronDown(13)}<span>Ocultar respuestas</span>` : `${UI_ICONS.chevronRight(13)}<span>${c.replyCount > 0 ? `${c.replyCount} respuesta${c.replyCount === 1 ? "" : "s"}` : "Ver respuestas"}</span>`}
          </button>
          ${repState?.open ? `<div class="comment-replies-list">
            ${repState.loading && !repState.items?.length ? `<div class="comment-loading-inline"><span class="loading-pulse-dot"></span><span>Cargando respuestas...</span></div>` : ""}
            ${(repState.items || []).map((r) => renderItem(r, true)).join("")}
            ${repState.next ? `<button type="button" class="comment-replies-toggle" data-comment-replies-more="${escapeHtml(c.id)}">${repState.loading ? "Cargando..." : "Cargar más respuestas"}</button>` : ""}
          </div>` : ""}
        </div>`
      : "";

    const avatarHtml = c.authorAvatar
      ? `<img class="comment-avatar" src="${escapeHtml(thumbSrc(c.authorAvatar))}" alt="" loading="lazy" referrerpolicy="no-referrer">`
      : `<div class="comment-avatar comment-avatar--fallback">${escapeHtml((c.author || "?").slice(0, 1).toUpperCase())}</div>`;

    return `
      <div class="comment-item${isReply ? " comment-item--reply" : ""}">
        ${avatarHtml}
        <div class="comment-body">
          <div class="comment-hdr">
            <span class="comment-author${c.isChannelOwner ? " is-owner" : ""}">${escapeHtml(c.author)}</span>
            ${c.isPinned ? `<span class="comment-badge">Fijado</span>` : ""}
            ${c.publishedTimeText ? `<span class="comment-time">${escapeHtml(c.publishedTimeText)}</span>` : ""}
          </div>
          <div class="comment-text">${_formatRichText(c.text)}</div>
          <div class="comment-meta">
            ${c.likeCountText ? `<span class="comment-likes">${UI_ICONS.thumbUp(12)}<span>${escapeHtml(c.likeCountText)}</span></span>` : ""}
            ${c.isHearted ? `<span class="comment-heart" title="Corazón del creador">${UI_ICONS.heart(13)}</span>` : ""}
          </div>
          ${repliesHtml}
        </div>
      </div>
    `;
  };

  let bodyHtml = "";
  if (state.player.commentsLoading && !comments.length) {
    bodyHtml = `<div class="comment-loading-inline"><span class="loading-pulse-dot"></span><span>Cargando comentarios...</span></div>`;
  } else if (!comments.length && state.player.commentsLoaded) {
    bodyHtml = `<div class="comment-empty">No hay comentarios disponibles o están desactivados para este video.</div>`;
  } else if (!comments.length && !details?.commentsContinuation) {
    bodyHtml = `<div class="comment-empty">Los comentarios no están disponibles para este video.</div>`;
  } else {
    bodyHtml = `
      <div class="watch-comments-list">${comments.map((c) => renderItem(c, false)).join("")}</div>
      ${state.player.commentsNext ? `<div class="watch-comments-more"><button type="button" class="btn btn-ghost" data-watch-action="load-more-comments" ${state.player.commentsLoading ? "disabled" : ""}>${state.player.commentsLoading ? "Cargando más comentarios..." : "Cargar más comentarios"}</button></div>` : ""}
    `;
  }

  root.innerHTML = `
    <div class="watch-comments-section">
      <div class="watch-comments-hdr">
        <span class="watch-comments-title">${escapeHtml(totalLabel)}</span>
        ${sortHtml}
      </div>
      ${bodyHtml}
    </div>
  `;
}

// Queue tiles are only about 74 px wide.
function queueThumbAttrs(url) {
  const small = normalizeThumbUrl(url).replace(
    /^(https?:\/\/(?:[\w-]+\.)*ytimg\.com\/vi\/[\w-]{11}\/)(?:maxresdefault|sddefault|hqdefault)\.jpg(?:\?.*)?$/i,
    "$1mqdefault.jpg",
  );
  return thumbAttrs(small);
}

export async function _loadVideoDetails(item, loadId) {
  if (!item?.url || !IS_TAURI) return;
  state.player.details = null;
  state.player.detailsLoading = true;
  state.player.descExpanded = false;
  state.player.comments = [];
  state.player.commentsNext = null;
  state.player.commentsTotalText = "";
  state.player.commentsLoading = false;
  state.player.commentsLoaded = false;
  state.player.commentsSortIndex = 0;
  state.player.commentsReplies = {};
  _renderWatchDescription();
  _renderWatchComments();

  try {
    const details = await api.get(`/api/youtube/video-details?url=${encodeURIComponent(item.url)}`);
    if (state.player._loadingId !== loadId) return;
    state.player.details = details;
    state.player.detailsLoading = false;
    state.player.detailsVideoId = details?.videoId || "";
    _updateVideoMeta();
    if (!state.player.libmpvActive) _applyVideoDetailsToPlayer(details);
    if (details?.commentsContinuation) {
      _loadVideoComments(details.commentsContinuation, loadId, { reset: true });
    } else {
      state.player.commentsLoaded = true;
      _renderWatchComments();
    }
  } catch (_) {
    if (state.player._loadingId !== loadId) return;
    state.player.detailsLoading = false;
    _renderWatchDescription();
    _renderWatchComments();
  }
}

export async function _loadVideoComments(continuation, loadId, { reset = false } = {}) {
  if (!continuation || state.player.commentsLoading) return;
  state.player.commentsLoading = true;
  if (reset) {
    state.player.comments = [];
    state.player.commentsNext = null;
    state.player.commentsReplies = {};
  }
  _renderWatchComments();
  try {
    const page = await api.get(`/api/youtube/comments?continuation=${encodeURIComponent(continuation)}`);
    if (state.player._loadingId !== loadId) return;
    const incoming = Array.isArray(page?.comments) ? page.comments : [];
    state.player.comments = reset ? incoming : [...state.player.comments, ...incoming];
    state.player.commentsNext = page?.nextContinuation || null;
    if (page?.totalCountText) state.player.commentsTotalText = page.totalCountText;
    state.player.commentsLoaded = true;
  } catch (_) {
    if (state.player._loadingId !== loadId) return;
    state.player.commentsLoaded = true;
  } finally {
    if (state.player._loadingId === loadId) {
      state.player.commentsLoading = false;
      _renderWatchComments();
    }
  }
}

export async function _toggleCommentReplies(commentId) {
  const comment = (state.player.comments || []).find((c) => c.id === commentId);
  if (!comment) return;
  const cur = state.player.commentsReplies[commentId] || { items: [], next: comment.repliesContinuation || null, loading: false, open: false };
  cur.open = !cur.open;
  state.player.commentsReplies[commentId] = cur;
  _renderWatchComments();
  if (cur.open && !cur.items.length && cur.next && !cur.loading) {
    await _loadMoreCommentReplies(commentId);
  }
}

export async function _loadMoreCommentReplies(commentId) {
  const cur = state.player.commentsReplies[commentId];
  if (!cur || !cur.next || cur.loading) return;
  const loadId = state.player._loadingId;
  cur.loading = true;
  _renderWatchComments();
  try {
    const page = await api.get(`/api/youtube/comments?continuation=${encodeURIComponent(cur.next)}`);
    if (state.player._loadingId !== loadId) return;
    cur.items = [...cur.items, ...(page?.comments || [])];
    cur.next = page?.nextContinuation || null;
  } catch (_) {
    // ignore
  } finally {
    if (state.player._loadingId === loadId) {
      cur.loading = false;
      _renderWatchComments();
    }
  }
}

function _updateMusicMeta(error = "") {
  const item = state.player.current;
  const titleEl = $("#musicTitle");
  const artistEl = $("#musicArtist");
  const artEl = $("#musicArt");
  const artFallback = $("#musicArtFallback");
  const statusEl = $("#musicStatus");
  const prevBtn = $("#watchPrev");
  const nextBtn = $("#watchNext");

  const channel = item?.channel || "";
  const channelUrl = item?.channelUrl || "";
  const browseChannelUrl = _resolveItemChannelUrl(item);
  if (titleEl) titleEl.textContent = item?.title || "...";
  if (artistEl) {
    artistEl.innerHTML = _renderChannelMetaHtml(channel, browseChannelUrl, true);
  }
  const followEl = $("#musicFollow");
  if (followEl) followEl.innerHTML = _followButtonHtml(channelUrl, channel);

  if (artEl) {
    const thumb = item?.thumbnail;
    if (thumb) {
      const origUrl = normalizeThumbUrl(thumb);
      const hdUrl = upgradeThumbUrl(origUrl, true);
      const targetSrc = thumbSrc(hdUrl, false);
      if (artEl.dataset.thumbOrig !== origUrl || !artEl.getAttribute("src")) {
        artEl.dataset.thumbUrl = hdUrl;
        artEl.dataset.thumbOrig = origUrl;
        artEl.src = targetSrc;
      } else if (artEl.complete && artEl.naturalWidth > 0) {
        _ambientDrawImage(artEl);
      }
      artEl.style.display = "block";
      if (artFallback) artFallback.style.display = "none";
    } else {
      artEl.removeAttribute("src");
      artEl.dataset.thumbUrl = "";
      artEl.dataset.thumbOrig = "";
      artEl.style.display = "none";
      if (artFallback) artFallback.style.display = "";
      _ambientClear();
    }
  }

  const topbarTitle = document.getElementById("watchTopbarTitle");
  if (topbarTitle) topbarTitle.textContent = item?.title || "";

  const isPartyGuest = _partyIsGuest();
  if (prevBtn) prevBtn.disabled = isPartyGuest || state.player.index <= 0;
  if (nextBtn) nextBtn.disabled = isPartyGuest || state.player.index >= state.player.queue.length - 1;
  _updatePlayerControls();

  const toggleBtn = $("#toggleAudioOnly");
  if (toggleBtn) {
    toggleBtn.hidden = !_canToggleVideoMode(item);
    const cfg = _audioOnlyToggleConfig(Boolean(state.player.audioOnly));
    if (toggleBtn.dataset.mode !== cfg.mode) {
      toggleBtn.dataset.mode = cfg.mode;
      toggleBtn.innerHTML = cfg.html;
    }
    toggleBtn.title = cfg.title;
    toggleBtn.setAttribute("aria-label", cfg.label);
  }

  if (statusEl) {
    if (state.player.loading) {
      statusEl.textContent = "Cargando...";
      statusEl.style.display = "";
      statusEl.className = "player-status";
    } else if (error) {
      if (_isMembersOnlyError(error)) {
        statusEl.innerHTML = `<span class="tag tag-members">${UI_ICONS.star(12)}<span>Solo miembros</span></span> Este contenido es exclusivo para miembros del canal. <button class="btn btn-ghost" type="button" style="padding:2px 8px;font-size:11px" data-action="retry-web-player">Reintentar</button>`;
        statusEl.style.display = "";
        statusEl.className = "player-status";
      } else {
        statusEl.innerHTML = `⚠ ${escapeHtml(error)} <button class="btn btn-ghost" type="button" style="padding:2px 8px;font-size:11px" data-action="retry-web-player">Reintentar</button>`;
        statusEl.style.display = "";
        statusEl.className = "player-status error-text";
      }
    } else {
      statusEl.style.display = "none";
    }
  }
}

import { visibleItems } from "../content.js";

export async function _updateWatchRelated() {
  const el = $("#watch-related");
  const hdr = $("#watch-related-hdr");
  if (!el) return;
  const ctx = state.player.sourceContext;
  const rawItems = ctx === "music"
    ? state.musicRecommendations
    : (state.recommendations.length ? state.recommendations : state.feed);
  const page = await visibleItems("related", rawItems);
  if (!page || !el.isConnected) return;
  const items = page.items;
  if (hdr) hdr.textContent = `Relacionados · ${items.length}`;
  el.innerHTML = items.slice(0, 30).map((item) => {
    const channelName = item.sourceChannelName
      || (item.sourceChannelId ? state.channels.find((c) => c.id === item.sourceChannelId)?.name : null)
      || item.channel || "";
    const itemUrl = item.url || item.feedId || "";
    return `
      <div class="queue-item" data-related-url="${escapeHtml(itemUrl)}" role="button" tabindex="0">
        ${item.thumbnail ? `<img class="queue-thumb" ${queueThumbAttrs(item.thumbnail)}>` : `<div class="queue-thumb"></div>`}
        <div class="queue-info">
          <div class="queue-title">${escapeHtml(item.title || "")}</div>
          <div class="queue-meta">${escapeHtml(channelName)}${item.durationText ? ` · ${escapeHtml(item.durationText)}` : ""}</div>
        </div>
        <button class="queue-add" type="button" data-related-queue-url="${escapeHtml(itemUrl)}" title="Añadir a la cola">＋</button>
      </div>
    `;
  }).join("");
}

const _watchQueueVirtual = new VirtualListController({
  itemHeight: 64,
  overscan: 6,
  rowSelector: ".queue-item[data-queue-idx]",
  idxAttr: "data-queue-idx",
  onActivate: async (idx) => {
    if (state.party?.active && state.party.role === "guest") {
      toast("Solo el host puede cambiar la pista actual");
      return;
    }
    await loadWebPlayerItem(idx);
  },
  onRemove: async (idx) => {
    if (!(state.party?.active && _partyCanRemoveQueue())) return;
    try {
      const snap = await api.post("/api/party/queue/remove", { index: idx });
      _onPartyStateUpdate(snap);
    } catch (err) { toast(err.message); }
  },
});

function _watchQueueStructureKey(q, isParty, canRemoveFromQueue) {
  let key = `${isParty ? 1 : 0}:${canRemoveFromQueue ? 1 : 0}:${q.length}`;
  for (let i = 0; i < q.length; i++) {
    const item = q[i];
    key += `|${item.url || ""}\x1f${item.title || ""}\x1f${item.channel || ""}\x1f${item.durationText || ""}\x1f${item.thumbnail || ""}\x1f${item.addedBy?.userId || ""}`;
  }
  return key;
}

export function _getWatchQueueVirtual() {
  return _watchQueueVirtual;
}

export function _updateWatchQueue() {
  const el = $("#watch-queue");
  const hdr = $("#watch-queue-hdr");
  if (!el) return;
  const q = state.player.queue;
  const idx = state.player.index;
  const isParty = Boolean(state.party?.active);
  const canRemoveFromQueue = isParty && _partyCanRemoveQueue();
  if (hdr) {
    hdr.textContent = isParty
      ? `Cola compartida · ${q.length ? `${idx + 1} / ${q.length}` : "0"}`
      : `Cola · ${idx + 1} / ${q.length}`;
  }
  _watchQueueVirtual.update({
    container: el,
    items: q,
    activeIndex: idx,
    structureKey: _watchQueueStructureKey(q, isParty, canRemoveFromQueue),
    renderItem: (item, i, { isActive, tabIndex }) => {
      const addedBy = item.addedBy;
      const addedLabel = addedBy?.displayName
        ? `<div class="queue-added-by" title="${escapeHtml(addedBy.googleAccountName ? `${addedBy.displayName} (Google: ${addedBy.googleAccountName} · ${addedBy.userId})` : `${addedBy.displayName} (${addedBy.userId || ""})`)}">Agregado por ${escapeHtml(addedBy.displayName)}</div>`
        : "";
      const removeBtn = canRemoveFromQueue
        ? `<button class="queue-remove-btn" type="button" data-party-remove-idx="${i}" title="Quitar de la cola">×</button>`
        : "";
      const durSecs = Number(item.duration || item.durationSecs || 0);
      const rawDurText = String(item.durationText || "").trim();
      const durText = (rawDurText && rawDurText !== "--:--")
        ? rawDurText
        : (Number.isFinite(durSecs) && durSecs > 0 ? _formatTime(durSecs) : "");
      return `
        <div class="queue-item ${isActive ? "active" : ""}" data-queue-idx="${i}" role="option" aria-selected="${isActive ? "true" : "false"}" tabindex="${tabIndex}">
          <span class="queue-idx">${isActive ? "▶" : i + 1}</span>
          ${item.thumbnail ? `<img class="queue-thumb" ${queueThumbAttrs(item.thumbnail)}>` : `<div class="queue-thumb"></div>`}
          <div class="queue-info">
            <div class="queue-title">${escapeHtml(item.title || item.url)}</div>
            <div class="queue-meta">${escapeHtml(item.channel || "")}${durText ? ` · ${escapeHtml(durText)}` : ""}</div>
            ${addedLabel}
          </div>
          ${removeBtn}
        </div>
      `;
    },
    updateRowActive: (row, i, isActive) => {
      row.classList?.toggle("active", isActive);
      row.setAttribute?.("aria-selected", isActive ? "true" : "false");
      const badge = row.querySelector?.(".queue-idx");
      if (badge) badge.textContent = isActive ? "▶" : String(i + 1);
    },
  });
}

export function _updateWatchUsers() {
  const section = $("#watch-users-section");
  const el = $("#watch-users");
  const hdr = $("#watch-users-hdr");
  if (!section || !el) return;
  const p = state.party;
  if (!p?.active) {
    section.style.display = "none";
    el.innerHTML = "";
    return;
  }
  section.style.display = "";
  const participants = p.participants || [];
  const prof = state.userProfile || {};
  if (hdr) hdr.textContent = `Usuarios · ${participants.length}`;
  if (!participants.length) {
    el.innerHTML = `<div class="watch-users-empty">Sin usuarios conectados</div>`;
    return;
  }
  el.innerHTML = participants.map((part) => {
    const displayName = part.displayName || part.userId || "Usuario";
    const initial = displayName.trim().charAt(0).toUpperCase() || "?";
    const isSelf = part.userId === prof.userId || part.userId === p.selfUserId;
    let roleMeta = "";
    if (part.isHost) {
      roleMeta = "Control total";
    } else {
      const perms = [];
      if (part.canQueue) perms.push("Cola");
      if (part.canPlayPause) perms.push("Play/Pausa");
      if (part.canSeek) perms.push("Buscar");
      if (part.canRemoveQueue) perms.push("Quitar");
      roleMeta = perms.length ? perms.join(" · ") : "Solo ver";
    }
    const tooltip = part.googleAccountName
      ? `${displayName} (Google: ${part.googleAccountName} · ${part.userId || ""})`
      : `${displayName}${part.userId ? ` (${part.userId})` : ""}`;
    return `
      <div class="watch-user-item" title="${escapeHtml(tooltip)}">
        <div class="watch-user-avatar${part.isHost ? " is-host" : ""}">
          <span>${escapeHtml(initial)}</span>
          <span class="watch-user-dot" aria-hidden="true"></span>
        </div>
        <div class="watch-user-info">
          <div class="watch-user-name-row">
            <span class="watch-user-name">${escapeHtml(displayName)}</span>
            ${part.isHost ? `<span class="watch-user-badge watch-user-badge--host">Host</span>` : ""}
            ${isSelf ? `<span class="watch-user-badge">Tú</span>` : ""}
          </div>
          <div class="watch-user-meta">${escapeHtml(roleMeta)}</div>
        </div>
      </div>
    `;
  }).join("");
}

export function _toggleWatchSidebarSection(sectionKey) {
  if (!state.watchSidebarCollapsed) {
    state.watchSidebarCollapsed = { users: false, lyrics: true, queue: false, related: false };
  }
  const current = sectionKey === "lyrics"
    ? state.watchSidebarCollapsed.lyrics !== false
    : Boolean(state.watchSidebarCollapsed[sectionKey]);
  const next = !current;
  state.watchSidebarCollapsed[sectionKey] = next;
  const sec = $(`#watch-${sectionKey}-section`);
  if (!sec) return;
  sec.classList.toggle("is-collapsed", next);
  const btn = sec.querySelector(`[data-watch-section-toggle="${sectionKey}"]`);
  if (btn) btn.setAttribute("aria-expanded", next ? "false" : "true");
}

// ── Player logic ──────────────────────────────────────────────────────────────

export function _updatePlayerControls() {
  const shuffleBtn = $("#ctrlShuffle");
  const repeatBtn = $("#ctrlRepeat");
  const autoplayBtn = $("#ctrlAutoplay");
  if (shuffleBtn) {
    const sh = Boolean(state.player.shuffle);
    const label = sh ? "Aleatorio: activo" : "Aleatorio";
    shuffleBtn.classList.toggle("btn-player-ctrl-on", sh);
    shuffleBtn.setAttribute("aria-pressed", sh ? "true" : "false");
    shuffleBtn.setAttribute("aria-label", label);
    shuffleBtn.title = label;
  }
  if (repeatBtn) {
    const repeat = state.player.repeat;
    const icoSize = repeatBtn.classList.contains("music-ctrl-sm") ? 18 : 16;
    const label = repeat === "none" ? "Repetir" : repeat === "one" ? "Repetir: una" : "Repetir: todas";
    repeatBtn.classList.toggle("btn-player-ctrl-on", repeat !== "none");
    repeatBtn.innerHTML = repeat === "one" ? PLAYER_ICONS.repeatOne(icoSize) : PLAYER_ICONS.repeat(icoSize);
    repeatBtn.setAttribute("aria-pressed", repeat !== "none" ? "true" : "false");
    repeatBtn.setAttribute("aria-label", label);
    repeatBtn.title = label;
  }
  if (autoplayBtn) {
    const ap = Boolean(state.player.autoplay);
    autoplayBtn.classList.toggle("btn-player-ctrl-on", ap);
    autoplayBtn.setAttribute("aria-pressed", ap ? "true" : "false");
    autoplayBtn.title = ap
      ? "Autoplay: activo (añade canciones relacionadas al terminar)"
      : "Autoplay: inactivo";
  }
}

function _playerCtrlsHtml() {
  const sh = Boolean(state.player.shuffle);
  const rep = state.player.repeat;
  const ap = Boolean(state.player.autoplay);
  const shLabel = sh ? "Aleatorio: activo" : "Aleatorio";
  const repLabel = rep === "none" ? "Repetir" : rep === "one" ? "Repetir: una" : "Repetir: todas";
  return `
    <button class="btn btn-ghost btn-player-ctrl ${sh ? "btn-player-ctrl-on" : ""}" type="button" id="ctrlShuffle" aria-pressed="${sh ? "true" : "false"}" aria-label="${shLabel}" title="${shLabel}">${PLAYER_ICONS.shuffle(16)}</button>
    <button class="btn btn-ghost btn-player-ctrl ${rep !== "none" ? "btn-player-ctrl-on" : ""}" type="button" id="ctrlRepeat" aria-pressed="${rep !== "none" ? "true" : "false"}" aria-label="${repLabel}" title="${repLabel}">${rep === "one" ? PLAYER_ICONS.repeatOne(16) : PLAYER_ICONS.repeat(16)}</button>
    <button class="btn btn-ghost btn-player-ctrl btn-player-ctrl--label ${ap ? "btn-player-ctrl-on" : ""}" type="button" id="ctrlAutoplay" aria-pressed="${ap ? "true" : "false"}" title="${ap ? "Autoplay: activo (añade canciones relacionadas al terminar)" : "Autoplay: inactivo"}">Autoplay</button>
  `;
}

function _miniPlayerHtml() {
  const item = state.player.current;
  const hasPrev = state.player.index > 0;
  const hasNext = state.player.index < state.player.queue.length - 1;
  const { volume, muted } = _getSavedVolumeState();
  const isMuted = Boolean(muted || volume === 0);
  const muteLabel = isMuted ? "Activar sonido" : "Silenciar";
  return `
    <div class="mini-player" id="miniPlayer">
      <div class="mini-thumb-wrap" id="miniThumbWrap">
        ${item?.thumbnail ? `<img class="mini-thumb" src="${escapeHtml(thumbSrc(item.thumbnail))}" alt="">` : `<div class="mini-thumb mini-thumb--empty"></div>`}
      </div>
      ${miniMascotAvatarHtml()}
      <div class="mini-info">
        <div class="mini-title" id="miniTitle">${escapeHtml(item?.title || "")}</div>
        <div class="mini-artist" id="miniArtist">${escapeHtml(item?.channel || "")}</div>
        <div class="mini-prog-wrap"><div class="mini-prog-fill" id="miniProgFill" style="width:0%"></div></div>
      </div>
      <div class="mini-btns">
        <button class="mini-btn" type="button" id="miniPrev" aria-label="Anterior" title="Anterior" ${hasPrev ? "" : "disabled"}>${PLAYER_ICONS.prev(16)}</button>
        <button class="mini-btn mini-btn--play" type="button" id="miniPlayPause" data-state="playing" aria-label="Pausar" aria-pressed="true" title="Play/Pausa">${PLAYER_ICONS.pause(16)}</button>
        <button class="mini-btn" type="button" id="miniNext" aria-label="Siguiente" title="Siguiente" ${hasNext ? "" : "disabled"}>${PLAYER_ICONS.next(16)}</button>
        <button class="mini-btn" type="button" id="miniMute" aria-label="${muteLabel}" aria-pressed="${isMuted ? "true" : "false"}" title="${muteLabel}">${_volIconSvg(isMuted ? 0 : volume, isMuted, 15)}</button>
        <span class="mini-sep" aria-hidden="true"></span>
        ${IS_TAURI ? `<button class="mini-btn mini-btn--companion" type="button" id="miniCompanionPopout" aria-label="Abrir tarjeta flotante con chat" title="Abrir Compañera en tarjeta flotante con chat">${UI_ICONS.popout(14)}<span>Tarjeta + Chat</span></button>` : ""}
        <button class="mini-btn" type="button" id="miniExpand" aria-label="Abrir reproductor" title="Abrir reproductor">${PLAYER_ICONS.expand(15)}</button>
        <button class="mini-btn mini-btn--close" type="button" id="miniClose" aria-label="Cerrar minirreproductor" title="Cerrar">${PLAYER_ICONS.close(15)}</button>
      </div>
    </div>
  `;
}

function _safeMiniDuration(raw, fallback) {
  const d = Number(raw);
  if (Number.isFinite(d) && d > 0) return d;
  const f = Number(fallback);
  return Number.isFinite(f) && f > 0 ? f : 0;
}

function _resolveMiniPlaybackState(item) {
  const pos = _activePlayback().position;
  const fallback = _safeMiniDuration(item?.duration, item?.durationSecs);
  return { ...pos, duration: _safeMiniDuration(pos.duration, fallback) };
}

export function _updateMiniPlayer() {
  const item = state.player.current;
  if (!item) {
    // Reproductor destruido mientras el mini seguia visible: cortar el interval
    _hideMiniPlayer();
    return;
  }

  const titleEl = document.getElementById("miniTitle");
  if (titleEl && titleEl.textContent !== (item.title || "")) titleEl.textContent = item.title || "";
  const artistEl = document.getElementById("miniArtist");
  if (artistEl && artistEl.textContent !== (item.channel || "")) artistEl.textContent = item.channel || "";

  const thumbWrap = document.getElementById("miniThumbWrap");
  if (thumbWrap) {
    const nextSrc = item.thumbnail ? thumbSrc(item.thumbnail) : "";
    const curImg = thumbWrap.querySelector("img.mini-thumb");
    if (nextSrc) {
      if (curImg) {
        if (curImg.getAttribute("src") !== nextSrc) curImg.setAttribute("src", nextSrc);
      } else {
        thumbWrap.innerHTML = `<img class="mini-thumb" src="${escapeHtml(nextSrc)}" alt="">`;
      }
    } else if (curImg) {
      thumbWrap.innerHTML = `<div class="mini-thumb mini-thumb--empty"></div>`;
    }
  }

  const { currentTime, duration, paused } = _resolveMiniPlaybackState(item);

  const fill = document.getElementById("miniProgFill");
  if (fill) {
    const pct = duration > 0 ? Math.max(0, Math.min(100, (currentTime / duration) * 100)) : 0;
    const width = `${Number(pct.toFixed(2))}%`;
    if (fill.style.width !== width) fill.style.width = width;
  }
  const playBtn = document.getElementById("miniPlayPause");
  if (playBtn) {
    const nextState = paused ? "paused" : "playing";
    if (playBtn.dataset.state !== nextState) {
      playBtn.dataset.state = nextState;
      playBtn.innerHTML = paused ? PLAYER_ICONS.play(16) : PLAYER_ICONS.pause(16);
      playBtn.setAttribute("aria-label", paused ? "Reproducir" : "Pausar");
      playBtn.setAttribute("aria-pressed", paused ? "false" : "true");
    }
    playBtn.disabled = !_partyCanPlayPause();
  }
  const muteBtn = document.getElementById("miniMute");
  if (muteBtn) {
    const { volume, muted } = _getSavedVolumeState();
    const mpvState = isLibmpvActive() ? state.player.libmpvState : null;
    const isMuted = mpvState
      ? Boolean(mpvState.muted || mpvState.volume === 0)
      : Boolean(muted || volume === 0);
    const displayVol = mpvState && typeof mpvState.volume === "number"
      ? mpvState.volume / 100
      : volume;
    const muteLabel = isMuted ? "Activar sonido" : "Silenciar";
    const nextMuteState = isMuted ? "muted" : "unmuted";
    if (muteBtn.dataset.muteState !== nextMuteState) {
      muteBtn.dataset.muteState = nextMuteState;
      muteBtn.innerHTML = _volIconSvg(isMuted ? 0 : displayVol, isMuted, 15);
      muteBtn.setAttribute("aria-label", muteLabel);
      muteBtn.setAttribute("aria-pressed", isMuted ? "true" : "false");
      muteBtn.title = muteLabel;
    }
  }
  const isPartyGuest = _partyIsGuest();
  const prevBtn = document.getElementById("miniPrev");
  if (prevBtn) prevBtn.disabled = isPartyGuest || state.player.index <= 0;
  const nextBtn = document.getElementById("miniNext");
  if (nextBtn) nextBtn.disabled = isPartyGuest || state.player.index >= state.player.queue.length - 1;
  updateMascotWidgets();
}

export function _showMiniPlayer() {
  const root = document.getElementById("playerRoot");
  if (!root) return;
  if (_hideMiniTimer) {
    clearTimeout(_hideMiniTimer);
    _hideMiniTimer = null;
  }
  root.innerHTML = _miniPlayerHtml();
  _updateMiniPlayer();
  clearInterval(_miniInterval);
  _miniInterval = setInterval(_updateMiniPlayer, 800);
  root.removeEventListener("click", _miniPlayerClick);
  root.addEventListener("click", _miniPlayerClick);
  window.removeEventListener("playzi-mini-sync", _updateMiniPlayer);
  window.addEventListener("playzi-mini-sync", _updateMiniPlayer);
  document.body.classList.add("has-mini-player");
}

export function _hideMiniPlayer() {
  clearInterval(_miniInterval);
  _miniInterval = null;
  window.removeEventListener("playzi-mini-sync", _updateMiniPlayer);
  if (_hideMiniTimer) {
    clearTimeout(_hideMiniTimer);
    _hideMiniTimer = null;
  }
  const root = document.getElementById("playerRoot");
  if (!root) {
    document.body.classList.remove("has-mini-player");
    return;
  }
  root.removeEventListener("click", _miniPlayerClick);
  const mini = root.querySelector(".mini-player");
  const reduced = Boolean(window.matchMedia?.("(prefers-reduced-motion: reduce)")?.matches)
    || document.body.classList.contains("no-animations");
  const finish = () => {
    root.innerHTML = "";
    document.body.classList.remove("has-mini-player");
    _hideMiniTimer = null;
  };
  if (!mini || reduced) {
    finish();
  } else {
    mini.classList.add("is-closing");
    _hideMiniTimer = setTimeout(finish, 130);
  }
}

function _miniTogglePlay() {
  if (!_partyCanPlayPause()) return;
  if (isLibmpvActive()) {
    libmpvControl({ action: "togglePause" }).then(() => _updateMiniPlayer());
    return;
  }
  const { media, position } = _activePlayback();
  if (!media) return;
  if (position.paused) media.play()?.catch(() => {});
  else media.pause();
  setTimeout(_updateMiniPlayer, 50);
}

function _miniPlayerClick(ev) {
  if (ev.target.closest("#miniClose")) {
    _destroyPlayer();
    _hideMiniPlayer();
    const watchRoot = document.getElementById("view-watch");
    if (watchRoot) watchRoot.innerHTML = "";
    return;
  }
  if (ev.target.closest("#miniExpand")) {
    setView("watch");
    return;
  }
  if (ev.target.closest("#miniPlayPause")) {
    _miniTogglePlay();
    return;
  }
  if (ev.target.closest("#miniMute")) {
    _toggleCurrentMute();
    _updateMiniPlayer();
    return;
  }
  if (ev.target.closest("#miniPrev") && !_partyIsGuest() && state.player.index > 0) {
    loadWebPlayerItem(state.player.index - 1);
    return;
  }
  if (ev.target.closest("#miniNext") && !_partyIsGuest() && state.player.index < state.player.queue.length - 1) {
    loadWebPlayerItem(state.player.index + 1);
    return;
  }
  if (ev.target.closest("#miniCompanionPopout")) {
    openCompanionFloating({ openAssistant: true });
    return;
  }
  if (ev.target.closest("#miniMascotBtn")) {
    setView("companion");
    return;
  }
  // click on info/thumb → expand to watch view
  if (ev.target.closest(".mini-info") || ev.target.closest(".mini-thumb-wrap")) {
    setView("watch");
  }
}

// ── Playlists ─────────────────────────────────────────────────────────────────
