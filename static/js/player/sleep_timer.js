import { _applySavedVolumeToMusic, _applySavedVolumeToVideo, _getVideoMediaEl, _mediaAudioGraphs, _setGraphGain } from "./audio.js";
import { _getAudioEl } from "./engine.js";
import { $, state } from "../state.js";
import { toast } from "../utils.js";

const _sleep = {
  mode: "off", // "off" | "timer" | "end_of_track"
  endsAt: 0,
  tickId: null,
  fading: false,
};

export function isSleepTimerActive() {
  return _sleep.mode !== "off";
}

export function getSleepTimerBadgeText() {
  if (_sleep.mode === "end_of_track") return "Fin pista";
  if (_sleep.mode === "timer") {
    const remSec = Math.max(0, Math.ceil((_sleep.endsAt - Date.now()) / 1000));
    const mins = Math.floor(remSec / 60);
    const secs = remSec % 60;
    return `${mins}:${String(secs).padStart(2, "0")}`;
  }
  return "";
}

function _syncSleepTimerButtons() {
  const active = isSleepTimerActive();
  const badge = getSleepTimerBadgeText();
  document.querySelectorAll("[data-sleep-timer-open]").forEach((btn) => {
    btn.classList.toggle("btn-player-ctrl-on", active);
    btn.setAttribute("aria-pressed", active ? "true" : "false");
    const label = btn.querySelector("[data-sleep-label]");
    if (label) {
      label.textContent = active ? `Apagado (${badge})` : "Apagado";
    }
    btn.title = active
      ? `Temporizador activo: ${badge} (clic para cambiar)`
      : "Temporizador de apagado (Sleep Timer)";
  });
}

function _pauseActiveMedia() {
  const audio = _getAudioEl();
  if (audio && !audio.paused) {
    try { audio.pause(); } catch (_) {}
  }
  if (state.player.audioVjs && !state.player.audioVjs.isDisposed()) {
    try { state.player.audioVjs.pause(); } catch (_) {}
  }
  if (state.player.vjs && !state.player.vjs.isDisposed()) {
    try { state.player.vjs.pause(); } catch (_) {}
  }
}

async function _fadeOutAndPause() {
  if (_sleep.fading) return;
  _sleep.fading = true;
  try {
    const useMusic = state.player.sourceContext === "music" || state.player.audioOnly;
    const mediaEl = useMusic ? _getAudioEl() : _getVideoMediaEl(state.player.vjs);
    const graph = mediaEl ? _mediaAudioGraphs.get(mediaEl) : null;
    if (graph && graph.ctx.state === "running") {
      try {
        const now = graph.ctx.currentTime;
        graph.gain.gain.cancelScheduledValues(now);
        graph.gain.gain.setValueAtTime(graph.gain.gain.value, now);
        graph.gain.gain.linearRampToValueAtTime(0, now + 2.5);
        await new Promise((r) => setTimeout(r, 2600));
      } catch (_) {}
    }
    _pauseActiveMedia();
    if (useMusic) {
      _applySavedVolumeToMusic();
    } else if (state.player.vjs) {
      _applySavedVolumeToVideo(state.player.vjs);
    }
    toast("Temporizador de apagado: reproducción pausada.");
  } finally {
    _sleep.fading = false;
  }
}

export function cancelSleepTimer(silent = false) {
  if (_sleep.tickId) {
    clearInterval(_sleep.tickId);
    _sleep.tickId = null;
  }
  const wasActive = _sleep.mode !== "off";
  _sleep.mode = "off";
  _sleep.endsAt = 0;
  _syncSleepTimerButtons();
  if (wasActive && !silent) toast("Temporizador de apagado cancelado.");
}

export function setSleepTimerMinutes(minutes) {
  const mins = Math.max(1, Math.min(480, Math.round(Number(minutes) || 0)));
  cancelSleepTimer(true);
  _sleep.mode = "timer";
  _sleep.endsAt = Date.now() + mins * 60 * 1000;
  _sleep.tickId = setInterval(() => {
    if (_sleep.mode !== "timer") return;
    if (Date.now() >= _sleep.endsAt) {
      cancelSleepTimer(true);
      _fadeOutAndPause();
      return;
    }
    _syncSleepTimerButtons();
  }, 1000);
  _syncSleepTimerButtons();
  toast(`Temporizador activado: pausa en ${mins} min.`);
}

export function setSleepTimerEndOfTrack() {
  cancelSleepTimer(true);
  _sleep.mode = "end_of_track";
  _sleep.endsAt = 0;
  _syncSleepTimerButtons();
  toast("Temporizador activado: pausa al terminar esta pista.");
}

export function consumeSleepTimerEndOfTrack() {
  if (_sleep.mode !== "end_of_track") return false;
  cancelSleepTimer(true);
  _pauseActiveMedia();
  toast("Temporizador de apagado: pista finalizada, reproducción pausada.");
  return true;
}

export function openSleepTimerModal() {
  const root = $("#modalRoot");
  if (!root) return;
  const active = isSleepTimerActive();
  const badge = getSleepTimerBadgeText();
  root.innerHTML = `
    <div class="modal-backdrop" id="sleepTimerModal">
      <div class="modal" style="max-width:420px">
        <h3>Temporizador de apagado</h3>
        <div class="meta" style="margin-bottom:14px">
          ${active ? `Activo: <strong>${badge}</strong>` : "Pausa automáticamente la reproducción tras el tiempo elegido."}
        </div>
        <div class="sleep-presets-grid">
          <button class="btn btn-ghost" type="button" data-sleep-mins="15">15 min</button>
          <button class="btn btn-ghost" type="button" data-sleep-mins="30">30 min</button>
          <button class="btn btn-ghost" type="button" data-sleep-mins="45">45 min</button>
          <button class="btn btn-ghost" type="button" data-sleep-mins="60">60 min</button>
          <button class="btn btn-ghost" type="button" data-sleep-mins="90">90 min</button>
          <button class="btn btn-ghost" type="button" data-sleep-eot="1">Fin de pista</button>
        </div>
        <form id="sleepCustomForm" style="display:flex;gap:8px;margin-top:12px">
          <input class="form-input" name="minutes" type="number" min="1" max="480" placeholder="Minutos personalizados..." style="flex:1">
          <button class="btn btn-primary" type="submit">Activar</button>
        </form>
        <div class="modal-actions" style="margin-top:16px">
          ${active ? `<button class="btn btn-danger" type="button" id="sleepCancelBtn">Desactivar</button>` : ""}
          <button class="btn btn-ghost" type="button" id="sleepCloseBtn">Cerrar</button>
        </div>
      </div>
    </div>`;

  const close = () => { root.innerHTML = ""; };
  $("#sleepCloseBtn").onclick = close;
  $("#sleepTimerModal").onclick = (ev) => { if (ev.target.id === "sleepTimerModal") close(); };
  if ($("#sleepCancelBtn")) {
    $("#sleepCancelBtn").onclick = () => { cancelSleepTimer(); close(); };
  }
  root.querySelectorAll("[data-sleep-mins]").forEach((btn) => {
    btn.onclick = () => { setSleepTimerMinutes(Number(btn.dataset.sleepMins)); close(); };
  });
  const eotBtn = root.querySelector("[data-sleep-eot]");
  if (eotBtn) {
    eotBtn.onclick = () => { setSleepTimerEndOfTrack(); close(); };
  }
  $("#sleepCustomForm").onsubmit = (ev) => {
    ev.preventDefault();
    const val = Number(new FormData(ev.target).get("minutes"));
    if (!Number.isFinite(val) || val < 1) {
      toast("Ingresa un número válido de minutos.");
      return;
    }
    setSleepTimerMinutes(val);
    close();
  };
}
