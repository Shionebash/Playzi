import { isEqEnabled } from "./equalizer.js";
import { MascotRigController } from "./mascot_rig.js";
import { getSleepTimerBadgeText, isSleepTimerActive } from "./sleep_timer.js";
import { state } from "../state.js";
import { escapeHtml } from "../utils.js";

export const MASCOT_STORAGE_KEY = "playzi-mascot-enabled";
export const MASCOT_MINIMIZED_STORAGE_KEY = "playzi-mascot-minimized";

export const MASCOT_ORDER = ["dj", "hype", "party", "sleep", "loading", "confused"];

const _mascotAsset = (file) => new URL(`../../assets/mascot/${file}`, import.meta.url).href;

export const MASCOT_MOODS = {
  dj: {
    id: "dj",
    label: "DJ",
    src: _mascotAsset("dj.jpg"),
    badge: "DJ Mode",
    caption: "Ecualizador listo. ¡Sube el volumen!",
  },
  hype: {
    id: "hype",
    label: "Vibing",
    src: _mascotAsset("hype.jpg"),
    badge: "Vibing",
    caption: "¡Buen ritmo! Disfrutando la música.",
  },
  party: {
    id: "party",
    label: "Party",
    src: _mascotAsset("party.jpg"),
    badge: "Party Live",
    caption: "Sala sincronizada con tus amigos.",
  },
  sleep: {
    id: "sleep",
    label: "Sleep",
    src: _mascotAsset("sleep.jpg"),
    badge: "Sleep Mode",
    caption: "Modo relajado activado.",
  },
  loading: {
    id: "loading",
    label: "Cargando",
    src: _mascotAsset("loading.jpg"),
    badge: "Sintonizando",
    caption: "Preparando la pista...",
  },
  confused: {
    id: "confused",
    label: "Pausa",
    src: _mascotAsset("confused.jpg"),
    badge: "En pausa",
    caption: "¿Qué escuchamos ahora?",
  },
};

let _syncTimer = null;
let _watchRig = null;

export function isMascotEnabled() {
  return state.mascotEnabled !== false;
}

export function isMascotMinimized() {
  return Boolean(state.mascotMinimized);
}

export function setMascotMinimized(minimized) {
  const next = Boolean(minimized);
  state.mascotMinimized = next;
  localStorage.setItem(MASCOT_MINIMIZED_STORAGE_KEY, next ? "1" : "0");
  updateMascotWidgets();
}

export function toggleMascotMinimized() {
  setMascotMinimized(!isMascotMinimized());
}

export function applyMascotPreference() {
  document.body.classList.toggle("mascot-off", !isMascotEnabled());
}

export function setMascotEnabled(enabled) {
  const next = Boolean(enabled);
  state.mascotEnabled = next;
  localStorage.setItem(MASCOT_STORAGE_KEY, next ? "1" : "0");
  applyMascotPreference();
  if (next) {
    updateMascotWidgets();
    startMascotSync();
  } else {
    stopMascotSync();
  }
}

function _isCurrentlyPaused() {
  if (state.player.sourceContext === "music" || state.player.audioOnly) {
    const audio = document.querySelector("#view-watch audio");
    return audio ? audio.paused : true;
  }
  if (state.player.vjs && !state.player.vjs.isDisposed()) {
    return Boolean(state.player.vjs.paused());
  }
  return true;
}

export function resolveMascotState() {
  if (state.player.loading || state.player.buffering) {
    const base = MASCOT_MOODS.loading;
    return {
      mood: base.id,
      src: base.src,
      badge: state.player.buffering ? "Búfer" : base.badge,
      caption: state.player.loadingStage || base.caption,
      isPlaying: false,
    };
  }

  if (state.party?.active) {
    const base = MASCOT_MOODS.party;
    const count = Array.isArray(state.party.participants) ? state.party.participants.length : 0;
    return {
      mood: base.id,
      src: base.src,
      badge: count > 0 ? `Party · ${count}` : base.badge,
      caption: count > 1
        ? `¡${count} personas escuchando juntas!`
        : "Sala Party lista. Invita a tus amigos.",
      isPlaying: !_isCurrentlyPaused(),
    };
  }

  if (isSleepTimerActive()) {
    const base = MASCOT_MOODS.sleep;
    const remaining = getSleepTimerBadgeText();
    return {
      mood: base.id,
      src: base.src,
      badge: remaining ? `Sleep · ${remaining}` : base.badge,
      caption: "Modo nocturno: pausaré suavemente al terminar.",
      isPlaying: !_isCurrentlyPaused(),
    };
  }

  if (state.offlineMode) {
    const base = MASCOT_MOODS.sleep;
    return {
      mood: base.id,
      src: base.src,
      badge: "Offline",
      caption: "Reproduciendo tu biblioteca descargada.",
      isPlaying: !_isCurrentlyPaused(),
    };
  }

  const paused = _isCurrentlyPaused();
  if (paused) {
    const base = MASCOT_MOODS.confused;
    return {
      mood: base.id,
      src: base.src,
      badge: base.badge,
      caption: state.player.current ? "En pausa. Pulsa play cuando quieras." : base.caption,
      isPlaying: false,
    };
  }

  if (isEqEnabled()) {
    const base = MASCOT_MOODS.dj;
    return {
      mood: base.id,
      src: base.src,
      badge: base.badge,
      caption: base.caption,
      isPlaying: true,
    };
  }

  const isMusic = state.player.sourceContext === "music" || state.player.audioOnly;
  const base = isMusic ? MASCOT_MOODS.hype : MASCOT_MOODS.dj;
  return {
    mood: base.id,
    src: base.src,
    badge: isMusic ? base.badge : "En reproducción",
    caption: isMusic ? base.caption : "Disfrutando el video contigo.",
    isPlaying: true,
  };
}

export function triggerMascotReaction() {
  _watchRig?.triggerReaction(1.7);
}

function _mountWatchRig() {
  const canvas = document.getElementById("watchMascotCanvas");
  const isPip = document.body.classList.contains("pip-mode");
  if (!canvas || !isMascotEnabled() || isMascotMinimized() || isPip) {
    if (_watchRig) {
      _watchRig.stop();
      _watchRig = null;
    }
    return;
  }
  if (_watchRig && _watchRig.canvas === canvas) return;
  if (_watchRig) _watchRig.stop();
  _watchRig = new MascotRigController(canvas, () => resolveMascotState(), { cropMode: "bust" });
  _watchRig.start();
}

export function watchMascotCardHtml() {
  const m = resolveMascotState();
  const minimized = isMascotMinimized();
  return `
    <div class="watch-mascot-card${m.isPlaying ? " is-playing" : ""}${minimized ? " is-minimized" : ""}" id="watchMascotCard" data-mood="${escapeHtml(m.mood)}">
      <div class="watch-mascot-hdr">
        <div class="watch-mascot-hdr-main">
          <span class="watch-mascot-name">Compañera</span>
          <span class="watch-mascot-badge" id="watchMascotBadge">${escapeHtml(m.badge)}</span>
        </div>
        <button type="button" class="watch-mascot-min-btn" id="watchMascotMinBtn" data-mascot-minimize="1" aria-expanded="${minimized ? "false" : "true"}" title="${minimized ? "Mostrar compañera" : "Minimizar compañera"}">
          <span class="watch-mascot-min-chevron" aria-hidden="true">▾</span>
        </button>
      </div>
      <div class="watch-mascot-collapsible">
        <div class="watch-mascot-stage" data-mascot-react="1" title="Haz clic para interactuar con tu compañera">
          <canvas id="watchMascotCanvas" class="watch-mascot-canvas" aria-label="Compañera Playzi 2D"></canvas>
          <span class="watch-mascot-eq" aria-hidden="true"><span></span><span></span><span></span></span>
        </div>
        <div class="watch-mascot-caption" id="watchMascotCaption">${escapeHtml(m.caption)}</div>
      </div>
    </div>
  `;
}

export function miniMascotAvatarHtml() {
  const m = resolveMascotState();
  return `
    <button type="button" class="mini-mascot-wrap${m.isPlaying ? " is-playing" : ""}" id="miniMascotBtn" data-mascot-react="1" title="Compañera Playzi (${escapeHtml(m.badge)})">
      <img id="miniMascotImg" class="mini-mascot-img" src="${escapeHtml(m.src)}" alt="Compañera Playzi">
    </button>
  `;
}

export function updateMascotWidgets() {
  if (!isMascotEnabled()) return;
  const m = resolveMascotState();
  const minimized = isMascotMinimized();

  const card = document.getElementById("watchMascotCard");
  if (card) {
    card.dataset.mood = m.mood;
    card.classList.toggle("is-playing", m.isPlaying);
    card.classList.toggle("is-minimized", minimized);
    const minBtn = document.getElementById("watchMascotMinBtn");
    if (minBtn) {
      minBtn.setAttribute("aria-expanded", minimized ? "false" : "true");
      minBtn.title = minimized ? "Mostrar compañera" : "Minimizar compañera";
    }
    _mountWatchRig();
    const badge = document.getElementById("watchMascotBadge");
    if (badge && badge.textContent !== m.badge) badge.textContent = m.badge;
    const caption = document.getElementById("watchMascotCaption");
    if (caption && caption.textContent !== m.caption) caption.textContent = m.caption;
  } else if (_watchRig) {
    _watchRig.stop();
    _watchRig = null;
  }

  const miniBtn = document.getElementById("miniMascotBtn");
  if (miniBtn) {
    miniBtn.classList.toggle("is-playing", m.isPlaying);
    miniBtn.title = `Compañera Playzi (${m.badge})`;
    const miniImg = document.getElementById("miniMascotImg");
    if (miniImg && miniImg.getAttribute("src") !== m.src) {
      miniImg.setAttribute("src", m.src);
    }
  }
}

export function startMascotSync() {
  if (_syncTimer || !isMascotEnabled()) return;
  _syncTimer = setInterval(() => {
    if (!isMascotEnabled()) {
      stopMascotSync();
      return;
    }
    if (document.getElementById("watchMascotCard") || document.getElementById("miniMascotBtn")) {
      updateMascotWidgets();
    }
  }, 1000);
}

export function stopMascotSync() {
  if (_syncTimer) {
    clearInterval(_syncTimer);
    _syncTimer = null;
  }
  if (_watchRig) {
    _watchRig.stop();
    _watchRig = null;
  }
}
