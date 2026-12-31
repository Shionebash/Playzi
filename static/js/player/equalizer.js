import { api } from "../api.js";
import { $, state } from "../state.js";
import { escapeHtml, toast } from "../utils.js";
import { getActiveMediaElements } from "./audio.js";
import {
  SPEED_PRESETS,
  getDspState,
  isDspActive,
  resetDsp,
  setGaplessEnabled,
  setKaraokeEnabled,
  setKaraokeStrength,
  setPlaybackRate,
  setPreservesPitch,
  setReverbWet,
  setSkipSilenceEnabled,
  setSpeedPreset,
} from "./dsp.js";

const _EQ_STORAGE_KEY = "playzi-eq-v1";

export const EQ_BANDS = [
  { freq: 32,    label: "32",  type: "lowshelf" },
  { freq: 64,    label: "64",  type: "peaking" },
  { freq: 125,   label: "125", type: "peaking" },
  { freq: 250,   label: "250", type: "peaking" },
  { freq: 500,   label: "500", type: "peaking" },
  { freq: 1000,  label: "1k",  type: "peaking" },
  { freq: 2000,  label: "2k",  type: "peaking" },
  { freq: 4000,  label: "4k",  type: "peaking" },
  { freq: 8000,  label: "8k",  type: "peaking" },
  { freq: 16000, label: "16k", type: "highshelf" },
];

export const EQ_PRESETS = {
  flat:       { label: "Plano (Flat)",  gains: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0] },
  bass_boost: { label: "Bass Boost",    gains: [6, 5, 4, 2, 0, 0, 0, 1, 2, 2] },
  vocal:      { label: "Vocal",         gains: [-2, -1, 0, 2, 4, 4, 3, 1, 0, -1] },
  rock:       { label: "Rock",          gains: [4, 3, 1, -1, -2, 0, 2, 3, 4, 4] },
  pop:        { label: "Pop",           gains: [-1, 1, 3, 4, 3, 0, -1, 1, 2, 2] },
  electronic: { label: "Electrónica",   gains: [5, 4, 2, 0, -1, 1, 2, 4, 5, 4] },
  acoustic:   { label: "Acústico",      gains: [2, 2, 1, 0, 1, 2, 3, 3, 2, 1] },
  late_night: { label: "Noche suave",   gains: [-3, -2, 0, 1, 2, 2, 1, 0, -2, -3] },
};

const _activeEqChains = new Set();

function _clampDb(v) {
  const n = Number(v);
  if (!Number.isFinite(n)) return 0;
  return Math.max(-12, Math.min(12, Math.round(n * 2) / 2));
}

function _loadEqState() {
  try {
    const raw = localStorage.getItem(_EQ_STORAGE_KEY);
    if (raw) {
      const parsed = JSON.parse(raw);
      const gains = Array.isArray(parsed.gains) && parsed.gains.length === EQ_BANDS.length
        ? parsed.gains.map(_clampDb)
        : EQ_PRESETS.flat.gains.slice();
      return {
        enabled: Boolean(parsed.enabled),
        preset: typeof parsed.preset === "string" ? parsed.preset : "flat",
        gains,
      };
    }
  } catch (_) {}
  return { enabled: false, preset: "flat", gains: EQ_PRESETS.flat.gains.slice() };
}

const _eqState = _loadEqState();

function _saveEqState() {
  try {
    localStorage.setItem(_EQ_STORAGE_KEY, JSON.stringify(_eqState));
  } catch (_) {}
}

export function getEqState() {
  return {
    enabled: _eqState.enabled,
    preset: _eqState.preset,
    gains: _eqState.gains.slice(),
  };
}

export function isEqEnabled() {
  return Boolean(_eqState.enabled);
}

export function createEqFilterChain(ctx) {
  const filters = EQ_BANDS.map((band, idx) => {
    const node = ctx.createBiquadFilter();
    node.type = band.type;
    node.frequency.value = band.freq;
    if (band.type === "peaking") node.Q.value = 1.4;
    node.gain.value = _eqState.enabled ? _eqState.gains[idx] : 0;
    return node;
  });
  for (let i = 0; i < filters.length - 1; i++) {
    filters[i].connect(filters[i + 1]);
  }
  const entry = { ctx, filters };
  _activeEqChains.add(entry);
  return { input: filters[0], output: filters[filters.length - 1], filters };
}

export function applyEqToAllGraphs() {
  for (const entry of _activeEqChains) {
    if (!entry.ctx || entry.ctx.state === "closed") {
      _activeEqChains.delete(entry);
      continue;
    }
    const now = entry.ctx.currentTime;
    entry.filters.forEach((f, idx) => {
      const target = _eqState.enabled ? _eqState.gains[idx] : 0;
      try {
        f.gain.setTargetAtTime(target, now, 0.02);
      } catch (_) {
        f.gain.value = target;
      }
    });
  }
  const active = _eqState.enabled || isDspActive();
  document.querySelectorAll("[data-eq-open]").forEach((btn) => {
    btn.classList.toggle("btn-player-ctrl-on", active);
    btn.setAttribute("aria-pressed", active ? "true" : "false");
  });
}

if (typeof window !== "undefined") {
  window.addEventListener("playzi-dsp-change", () => {
    const active = _eqState.enabled || isDspActive();
    document.querySelectorAll("[data-eq-open]").forEach((btn) => {
      btn.classList.toggle("btn-player-ctrl-on", active);
      btn.setAttribute("aria-pressed", active ? "true" : "false");
    });
  });
}

export function setEqEnabled(enabled) {
  _eqState.enabled = Boolean(enabled);
  _saveEqState();
  applyEqToAllGraphs();
}

export function setEqPreset(presetKey) {
  const preset = EQ_PRESETS[presetKey];
  if (!preset) return;
  _eqState.preset = presetKey;
  _eqState.gains = preset.gains.slice();
  _eqState.enabled = presetKey !== "flat" ? true : _eqState.enabled;
  _saveEqState();
  applyEqToAllGraphs();
}

export function setEqBandGain(index, db) {
  if (index < 0 || index >= EQ_BANDS.length) return;
  _eqState.gains[index] = _clampDb(db);
  _eqState.preset = "custom";
  _eqState.enabled = true;
  _saveEqState();
  applyEqToAllGraphs();
}

export function openEqualizerModal() {
  const root = $("#modalRoot");
  if (!root) return;
  const prevFocus = document.activeElement instanceof HTMLElement ? document.activeElement : null;
  const crossfade = Number(state.config?.crossfadeSecs || 0);
  const normOn = state.config?.volumeNormalization !== false;
  const curDb = state.player.currentLoudnessDb;
  const normLabel = !normOn
    ? "Desactivada"
    : (Number.isFinite(Number(curDb)) ? `Activa (-11 LUFS · pista ${Number(curDb) > 0 ? "+" : ""}${Number(curDb).toFixed(1)} dB)` : "Activa (-11 LUFS)");

  const renderInner = () => {
    const dsp = getDspState();
    const partyActive = Boolean(state.party?.active);
    const presetOptions = Object.entries(EQ_PRESETS)
      .map(([k, v]) => `<option value="${k}" ${_eqState.preset === k ? "selected" : ""}>${escapeHtml(v.label)}</option>`)
      .join("") + `<option value="custom" ${_eqState.preset === "custom" ? "selected" : ""}>Personalizado</option>`;

    const speedPresetBtns = Object.entries(SPEED_PRESETS)
      .map(([k, v]) => `<button type="button" class="btn btn-sm ${dsp.speedPreset === k ? "btn-primary" : "btn-ghost"}" data-dsp-preset="${k}">${escapeHtml(v.label)}</button>`)
      .join("");

    return `
      <div class="modal-backdrop" id="eqModal">
        <div class="modal" role="dialog" aria-modal="true" aria-labelledby="eqModalTitle" style="max-width:650px;max-height:90vh;overflow-y:auto">
          <div style="display:flex;align-items:center;justify-content:space-between;gap:12px;margin-bottom:14px">
            <h3 id="eqModalTitle" style="margin:0">Audio Pro, DSP y Ecualizador</h3>
            <label style="display:flex;align-items:center;gap:8px;font-size:13px;cursor:pointer">
              <input type="checkbox" id="eqEnabledToggle" ${_eqState.enabled ? "checked" : ""}>
              <span>Activar EQ</span>
            </label>
          </div>

          <div style="display:flex;align-items:center;gap:10px;margin-bottom:14px;flex-wrap:wrap">
            <label style="font-size:13px;color:var(--tx2)">Preset EQ:</label>
            <select class="form-input" id="eqPresetSelect" style="width:auto;min-width:170px">${presetOptions}</select>
            <button class="btn btn-ghost btn-sm" type="button" id="eqResetBtn">Restablecer EQ</button>
          </div>

          <div class="eq-bands-grid">
            ${EQ_BANDS.map((b, i) => `
              <div class="eq-band-col">
                <span class="eq-val" data-eq-val="${i}">${_eqState.gains[i] > 0 ? "+" : ""}${_eqState.gains[i]}</span>
                <input class="eq-slider" type="range" min="-12" max="12" step="0.5" value="${_eqState.gains[i]}" data-eq-band="${i}" orient="vertical" aria-label="${b.label} Hz" aria-valuetext="${_eqState.gains[i] > 0 ? "+" : ""}${_eqState.gains[i]} dB">
                <span class="eq-freq">${b.label}</span>
              </div>
            `).join("")}
          </div>

          <div class="eq-extra-box" style="margin-top:14px">
            <div style="display:flex;align-items:center;justify-content:space-between;gap:10px;margin-bottom:10px">
              <div style="font-weight:700;font-size:13.5px">Efectos DSP en tiempo real</div>
              <button class="btn btn-ghost btn-sm" type="button" id="dspResetBtn">Reset DSP</button>
            </div>

            <div class="eq-extra-row">
              <div>
                <div style="font-weight:600;font-size:13px">Modo Karaoke (Cancelación Vocal Mid/Side)</div>
                <div class="meta">Atenúa voces centrales preservando los bajos (&lt; 180 Hz).</div>
              </div>
              <div style="display:flex;align-items:center;gap:10px">
                <input type="range" id="dspKaraokeStrength" min="0" max="100" step="5" value="${Math.round(dsp.karaokeStrength * 100)}" style="width:96px" aria-label="Intensidad Karaoke">
                <span id="dspKaraokeVal" class="meta" style="min-width:36px;text-align:right">${Math.round(dsp.karaokeStrength * 100)}%</span>
                <input type="checkbox" id="dspKaraokeToggle" ${dsp.karaokeEnabled ? "checked" : ""} aria-label="Activar Modo Karaoke">
              </div>
            </div>

            <div style="margin-top:10px;padding-top:10px;border-top:1px solid var(--line)">
              <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap;margin-bottom:8px">
                <div style="font-weight:600;font-size:13px">Nightcore / Slowed + Reverb</div>
                <div style="display:flex;gap:6px;flex-wrap:wrap" id="dspPresetRow">${speedPresetBtns}</div>
              </div>
              ${partyActive ? `<div class="meta" style="color:var(--warn,#f59e0b);margin-bottom:8px">Velocidad y Skip Silence se pausan automáticamente durante Watch Party.</div>` : ""}

              <div class="eq-extra-row" style="margin-top:6px">
                <label for="dspRateRange" class="meta">Velocidad de reproducción</label>
                <div style="display:flex;align-items:center;gap:8px">
                  <input type="range" id="dspRateRange" min="0.6" max="1.5" step="0.05" value="${dsp.playbackRate}" aria-label="Velocidad de reproducción" style="width:120px" ${partyActive ? "disabled" : ""}>
                  <span id="dspRateVal" class="meta" style="min-width:42px;text-align:right">${dsp.playbackRate.toFixed(2)}x</span>
                </div>
              </div>

              <div class="eq-extra-row" style="margin-top:6px">
                <label for="dspReverbRange" class="meta">Reverb estéreo (Convolver)</label>
                <div style="display:flex;align-items:center;gap:8px">
                  <input type="range" id="dspReverbRange" min="0" max="60" step="2" value="${Math.round(dsp.reverbWet * 100)}" aria-label="Reverb estéreo" style="width:120px">
                  <span id="dspReverbVal" class="meta" style="min-width:42px;text-align:right">${Math.round(dsp.reverbWet * 100)}%</span>
                </div>
              </div>

              <label style="display:flex;align-items:center;gap:8px;font-size:12.5px;color:var(--tx2);margin-top:8px;cursor:pointer">
                <input type="checkbox" id="dspPitchToggle" ${dsp.preservesPitch ? "checked" : ""} ${partyActive ? "disabled" : ""}>
                <span>Mantener tono original (desactívalo para efecto vinilo / Nightcore / Slowed real)</span>
              </label>
            </div>

            <div class="eq-extra-row" style="margin-top:10px;padding-top:10px;border-top:1px solid var(--line)">
              <div>
                <div style="font-weight:600;font-size:13px">Skip Silence inteligente</div>
                <div class="meta">Acelera silencios largos (&lt; -45 dB por &gt; 1.2s) a 3.0x automáticamente.</div>
              </div>
              <input type="checkbox" id="dspSkipSilenceToggle" ${dsp.skipSilence ? "checked" : ""} ${partyActive ? "disabled" : ""} aria-label="Activar Skip Silence">
            </div>
          </div>

          <div class="eq-extra-box" style="margin-top:12px">
            <div class="eq-extra-row">
              <div>
                <label for="eqCrossfadeRange" style="font-weight:600;font-size:13px">Crossfade Dual-Deck (Música)</label>
                <div class="meta">Mezcla equal-power sin cortes entre pistas (0 = modo Gapless).</div>
              </div>
              <div style="display:flex;align-items:center;gap:8px">
                <input type="range" id="eqCrossfadeRange" min="0" max="12" step="1" value="${crossfade}" aria-label="Crossfade Dual-Deck en segundos" style="width:110px">
                <span id="eqCrossfadeVal" class="meta" style="min-width:34px;text-align:right">${crossfade}s</span>
              </div>
            </div>
            <div class="eq-extra-row" style="margin-top:10px;padding-top:10px;border-top:1px solid var(--line)">
              <div>
                <div style="font-weight:600;font-size:13px">Reproducción Gapless</div>
                <div class="meta">Precarga la siguiente pista en el segundo deck para eliminar pausas cuando Crossfade es 0s.</div>
              </div>
              <input type="checkbox" id="dspGaplessToggle" ${dsp.gaplessEnabled ? "checked" : ""} aria-label="Activar Gapless">
            </div>
            <div class="eq-extra-row" style="margin-top:10px;padding-top:10px;border-top:1px solid var(--line)">
              <div>
                <div style="font-weight:600;font-size:13px">Normalización de volumen</div>
                <div class="meta">${escapeHtml(normLabel)}</div>
              </div>
              <span class="party-pill ${normOn ? "party-pill--ok" : ""}">${normOn ? "ON" : "OFF"}</span>
            </div>
          </div>

          <div class="modal-actions" style="margin-top:16px">
            <button class="btn btn-primary" type="button" id="eqCloseBtn">Listo</button>
          </div>
        </div>
      </div>`;
  };

  root.innerHTML = renderInner();
  const backdrop = $("#eqModal");
  const dialog = backdrop?.querySelector(".modal");
  let closing = false;
  const getFocusable = () => Array.from(dialog?.querySelectorAll(
    'button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])'
  ) || []).filter((el) => el.offsetParent !== null);

  const onKeyDown = (ev) => {
    if (ev.key === "Escape") {
      ev.preventDefault();
      ev.stopPropagation();
      close();
      return;
    }
    if (ev.key === "Tab" && dialog) {
      const focusable = getFocusable();
      if (!focusable.length) return;
      const first = focusable[0];
      const last = focusable[focusable.length - 1];
      if (ev.shiftKey && document.activeElement === first) {
        ev.preventDefault();
        last.focus();
      } else if (!ev.shiftKey && document.activeElement === last) {
        ev.preventDefault();
        first.focus();
      }
    }
  };
  document.addEventListener("keydown", onKeyDown, true);

  const close = () => {
    if (closing) return;
    closing = true;
    document.removeEventListener("keydown", onKeyDown, true);
    const reduced = Boolean(window.matchMedia?.("(prefers-reduced-motion: reduce)")?.matches)
      || document.body.classList.contains("no-animations");
    const finish = () => {
      if (root.querySelector("#eqModal") === backdrop) {
        root.innerHTML = "";
      }
      prevFocus?.focus?.();
    };
    if (!backdrop || reduced) {
      finish();
    } else {
      backdrop.classList.add("is-closing");
      setTimeout(finish, 130);
    }
  };
  $("#eqCloseBtn").onclick = close;
  if (backdrop) backdrop.onclick = (ev) => { if (ev.target.id === "eqModal") close(); };

  $("#eqEnabledToggle").onchange = (ev) => {
    setEqEnabled(ev.target.checked);
  };
  $("#eqPresetSelect").onchange = (ev) => {
    const val = ev.target.value;
    if (val !== "custom") {
      setEqPreset(val);
      $("#eqEnabledToggle").checked = _eqState.enabled;
      root.querySelectorAll("[data-eq-band]").forEach((inp) => {
        const idx = Number(inp.dataset.eqBand);
        const gain = _eqState.gains[idx];
        const formatted = `${gain > 0 ? "+" : ""}${gain}`;
        inp.value = String(gain);
        inp.setAttribute("aria-valuetext", `${formatted} dB`);
        const lbl = root.querySelector(`[data-eq-val="${idx}"]`);
        if (lbl) lbl.textContent = formatted;
      });
    }
  };
  $("#eqResetBtn").onclick = () => {
    setEqPreset("flat");
    setEqEnabled(false);
    $("#eqEnabledToggle").checked = false;
    $("#eqPresetSelect").value = "flat";
    root.querySelectorAll("[data-eq-band]").forEach((inp) => {
      const idx = Number(inp.dataset.eqBand);
      inp.value = "0";
      inp.setAttribute("aria-valuetext", "0 dB");
      const lbl = root.querySelector(`[data-eq-val="${idx}"]`);
      if (lbl) lbl.textContent = "0";
    });
  };
  root.querySelectorAll("[data-eq-band]").forEach((inp) => {
    inp.addEventListener("input", () => {
      const idx = Number(inp.dataset.eqBand);
      const val = Number(inp.value);
      const formatted = `${val > 0 ? "+" : ""}${val}`;
      setEqBandGain(idx, val);
      inp.setAttribute("aria-valuetext", `${formatted} dB`);
      $("#eqEnabledToggle").checked = true;
      $("#eqPresetSelect").value = "custom";
      const lbl = root.querySelector(`[data-eq-val="${idx}"]`);
      if (lbl) lbl.textContent = formatted;
    });
  });

  const cfRange = $("#eqCrossfadeRange");
  const cfVal = $("#eqCrossfadeVal");
  if (cfRange) {
    cfRange.addEventListener("input", () => {
      if (cfVal) cfVal.textContent = `${cfRange.value}s`;
    });
    cfRange.addEventListener("change", async () => {
      const secs = Number(cfRange.value) || 0;
      try {
        const updated = await api.post("/api/config", { crossfadeSecs: secs });
        state.config = updated;
        toast(secs > 0 ? `Crossfade Dual-Deck ajustado a ${secs}s.` : "Crossfade desactivado (Gapless activo).");
      } catch (err) {
        toast(err.message);
      }
    });
  }

  // --- Fase 1 DSP controls ---
  const syncDspUi = () => {
    const d = getDspState();
    const kToggle = $("#dspKaraokeToggle");
    const kRange = $("#dspKaraokeStrength");
    const kVal = $("#dspKaraokeVal");
    const rRange = $("#dspRateRange");
    const rVal = $("#dspRateVal");
    const revRange = $("#dspReverbRange");
    const revVal = $("#dspReverbVal");
    const pToggle = $("#dspPitchToggle");
    const sToggle = $("#dspSkipSilenceToggle");
    if (kToggle) kToggle.checked = d.karaokeEnabled;
    if (kRange) kRange.value = String(Math.round(d.karaokeStrength * 100));
    if (kVal) kVal.textContent = `${Math.round(d.karaokeStrength * 100)}%`;
    if (rRange) rRange.value = String(d.playbackRate);
    if (rVal) rVal.textContent = `${d.playbackRate.toFixed(2)}x`;
    if (revRange) revRange.value = String(Math.round(d.reverbWet * 100));
    if (revVal) revVal.textContent = `${Math.round(d.reverbWet * 100)}%`;
    if (pToggle) pToggle.checked = d.preservesPitch;
    if (sToggle) sToggle.checked = d.skipSilence;
    root.querySelectorAll("[data-dsp-preset]").forEach((btn) => {
      const on = btn.dataset.dspPreset === d.speedPreset;
      btn.classList.toggle("btn-primary", on);
      btn.classList.toggle("btn-ghost", !on);
    });
  };

  $("#dspKaraokeToggle")?.addEventListener("change", (ev) => {
    setKaraokeEnabled(ev.target.checked, getActiveMediaElements());
    syncDspUi();
  });
  $("#dspKaraokeStrength")?.addEventListener("input", (ev) => {
    setKaraokeStrength(Number(ev.target.value) / 100, getActiveMediaElements());
    syncDspUi();
  });
  $("#dspRateRange")?.addEventListener("input", (ev) => {
    setPlaybackRate(Number(ev.target.value), getActiveMediaElements());
    syncDspUi();
  });
  $("#dspReverbRange")?.addEventListener("input", (ev) => {
    setReverbWet(Number(ev.target.value) / 100, getActiveMediaElements());
    syncDspUi();
  });
  $("#dspPitchToggle")?.addEventListener("change", (ev) => {
    setPreservesPitch(ev.target.checked, getActiveMediaElements());
    syncDspUi();
  });
  $("#dspSkipSilenceToggle")?.addEventListener("change", (ev) => {
    setSkipSilenceEnabled(ev.target.checked, getActiveMediaElements());
    syncDspUi();
  });
  $("#dspGaplessToggle")?.addEventListener("change", (ev) => {
    setGaplessEnabled(ev.target.checked);
  });
  $("#dspResetBtn")?.addEventListener("click", () => {
    resetDsp(getActiveMediaElements());
    syncDspUi();
    toast("Efectos DSP restablecidos.");
  });
  root.querySelectorAll("[data-dsp-preset]").forEach((btn) => {
    btn.addEventListener("click", () => {
      setSpeedPreset(btn.dataset.dspPreset, getActiveMediaElements());
      syncDspUi();
    });
  });
  getFocusable()[0]?.focus?.();
}
