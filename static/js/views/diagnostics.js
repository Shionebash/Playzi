import { api } from "../api.js";
import { $, state } from "../state.js";
import { escapeHtml, toast } from "../utils.js";
import { _getAudioEl } from "../player/engine.js";

const NO_DATA = "Sin datos";
let _pollTimer = null;
let _escHandler = null;
let _lastSnapshot = null;
let _inFlight = false;

function _fmtMs(val) {
  return Number.isFinite(val) ? `${Math.round(val)} ms` : NO_DATA;
}

function _fmtSecs(val) {
  return Number.isFinite(val) ? `${Number(val).toFixed(1)} s` : NO_DATA;
}

function _fmtBytes(bytes) {
  if (!Number.isFinite(bytes) || bytes < 0) return NO_DATA;
  const mib = bytes / (1024 * 1024);
  if (mib >= 1024) return `${(mib / 1024).toFixed(2)} GiB`;
  return `${mib.toFixed(1)} MiB`;
}

function _fmtPct(val) {
  return Number.isFinite(val) ? `${Number(val).toFixed(1)} %` : NO_DATA;
}

function _fmtStr(val) {
  if (val == null) return NO_DATA;
  const s = String(val).trim();
  return s ? s : NO_DATA;
}

function _getBufferedAheadSecs(mediaEl) {
  if (!mediaEl || !mediaEl.buffered || mediaEl.buffered.length === 0) return null;
  const ct = Number(mediaEl.currentTime || 0);
  for (let i = 0; i < mediaEl.buffered.length; i++) {
    const start = mediaEl.buffered.start(i);
    const end = mediaEl.buffered.end(i);
    if (ct >= start - 0.5 && ct <= end + 0.5) {
      return Math.max(0, end - ct);
    }
  }
  return Math.max(0, mediaEl.buffered.end(mediaEl.buffered.length - 1) - ct);
}

export function collectClientDiagnostics() {
  const d = state.player.diagnostics || {};
  const useMusic = state.player.sourceContext === "music" || state.player.audioOnly;
  const videoEl = !useMusic && state.player.vjs && !state.player.vjs.isDisposed()
    ? state.player.vjs.el()?.querySelector("video")
    : null;
  const audioEl = useMusic ? _getAudioEl() : null;
  const activeEl = videoEl || audioEl;

  let droppedFrames = null;
  let totalFrames = null;
  let fps = null;
  if (videoEl && typeof videoEl.getVideoPlaybackQuality === "function") {
    try {
      const q = videoEl.getVideoPlaybackQuality();
      if (Number.isFinite(q.droppedVideoFrames)) droppedFrames = q.droppedVideoFrames;
      if (Number.isFinite(q.totalVideoFrames)) totalFrames = q.totalVideoFrames;
      const elapsed = Number(videoEl.currentTime || 0);
      if (Number.isFinite(totalFrames) && elapsed > 1) {
        fps = Math.round((totalFrames / elapsed) * 10) / 10;
      }
    } catch (_) {}
  }

  const bufferedAheadSecs = _getBufferedAheadSecs(activeEl);
  const resolution = videoEl && videoEl.videoWidth > 0 && videoEl.videoHeight > 0
    ? `${videoEl.videoWidth}x${videoEl.videoHeight}`
    : (d.resolution || null);

  return {
    mode: d.mode || (useMusic ? "audio" : "video"),
    audioOnly: Boolean(state.player.audioOnly || state.player.sourceContext === "music"),
    videoCodec: d.videoCodec || null,
    audioCodec: d.audioCodec || null,
    resolution,
    infoMs: Number.isFinite(d.infoMs) ? d.infoMs : null,
    decoderStartMs: Number.isFinite(d.decoderStartMs) ? d.decoderStartMs : null,
    firstClockAdvanceMs: Number.isFinite(d.firstClockAdvanceMs) ? d.firstClockAdvanceMs : null,
    firstFrameMs: Number.isFinite(d.firstFrameMs) ? d.firstFrameMs : null,
    stallCount: Number.isFinite(d.stallCount) ? d.stallCount : 0,
    bufferedAheadSecs: Number.isFinite(bufferedAheadSecs) ? Math.round(bufferedAheadSecs * 10) / 10 : null,
    fps,
    droppedFrames,
    totalFrames,
    loudnessDb: state.player.currentLoudnessDb ?? null,
    normGain: d.normGain ?? null,
    audioGraph: d.audioGraph || null,
    fallbackReason: d.fallbackReason || null,
  };
}

const history = [];

function recordResources(resources) {
  if (!resources?.sampled) return;
  const cpu = resources.groups?.map(g => g.cpuPercent).filter(Number.isFinite) || [];
  history.push({
    at: Date.now(),
    ram: resources.totalPrivateWorkingSetBytes,
    cpu: cpu.length ? cpu.reduce((sum, n) => sum + n, 0) : null,
  });
  if (history.length > 60) history.shift();
}

function resourceHistory() {
  if (!history.length) return "";
  return ["ram", "cpu"].map(key => {
    const values = history.map(row => row[key]).filter(Number.isFinite);
    if (!values.length) return "";
    const peak = Math.max(...values);
    const format = key === "ram" ? _fmtBytes : _fmtPct;
    const label = key === "ram" ? "RAM privada" : "CPU";
    const bars = history.map((row, i) => {
      if (!Number.isFinite(row[key])) return "";
      const h = Math.max(1, 34 * row[key] / (peak || 1));
      const time = new Date(row.at).toLocaleTimeString();
      return `<rect x="${i * 5}" y="${36 - h}" width="4" height="${h}" fill="currentColor"><title>${time} · ${format(row[key])}</title></rect>`;
    }).join("");
    return `<div class="meta">${label} · ${format(history.at(-1)[key])} · pico ${format(peak)}
      <svg width="100%" height="40" viewBox="0 0 300 38" preserveAspectRatio="none" aria-label="Historial de ${label}">${bars}</svg></div>`;
  }).join("");
}

function _renderDiagnosticsBody(snap, client) {
  const s = snap?.session || {};
  const l = snap?.load || {};
  const c = snap?.continuity || {};
  const r = snap?.resources || {};
  const mpv = s.libmpvState || null;
  const proxy = c.proxy || {};

  const isNative = s.effectiveEngine === "libmpv" || s.effectiveEngine === "rust_audio";
  const codecText = isNative && mpv
    ? [mpv.videoCodec, mpv.audioCodec].filter(Boolean).join(" / ") || NO_DATA
    : [client.videoCodec, client.audioCodec].filter(Boolean).join(" / ") || NO_DATA;
  const resolutionText = isNative && mpv && mpv.width > 0 && mpv.height > 0
    ? `${mpv.width}x${mpv.height}`
    : _fmtStr(client.resolution);
  const hwdecText = isNative && mpv
    ? _fmtStr(mpv.hwdec)
    : (s.hardwareAcceleration ? "WebView2 GPU (activada)" : "Software (desactivada)");
  const fallbackText = _fmtStr([s.fallbackReason || client.fallbackReason, ...Object.values(state.player.preferenceNotes || {})].filter(Boolean).join(" · "));

  const bufferSecs = isNative && mpv
    ? mpv.demuxerCacheDuration
    : client.bufferedAheadSecs;
  const dropped = isNative && mpv
    ? mpv.droppedFrames
    : client.droppedFrames;
  const fpsVal = isNative ? null : client.fps;
  const stallsVal = isNative && mpv
    ? (mpv.buffering ? "En espera" : "0")
    : String(client.stallCount ?? 0);

  const caps = s.capabilities || {};
  const supportedCaps = Object.entries(caps)
    .filter(([k, v]) => k !== "engine" && v === true)
    .map(([k]) => k);

  const groupsHtml = Array.isArray(r.groups) && r.groups.length > 0
    ? r.groups.map((g) => `
        <tr>
          <td>${escapeHtml(g.name)} <span class="meta">(${g.processCount})</span></td>
          <td class="diag-num">${escapeHtml(_fmtBytes(g.privateWorkingSetBytes))}</td>
          <td class="diag-num">${escapeHtml(_fmtBytes(g.workingSetBytes))}</td>
          <td class="diag-num">${escapeHtml(_fmtBytes(g.privateBytes))}</td>
          <td class="diag-num">${escapeHtml(_fmtPct(g.cpuPercent))}</td>
          <td class="diag-num">${escapeHtml(_fmtPct(g.gpuPercent))}</td>
        </tr>`).join("")
    : `<tr><td colspan="6" class="meta">${escapeHtml(r.note || NO_DATA)}</td></tr>`;

  return `
    <div class="diag-meta-bar">
      <span>Playzi v${escapeHtml(snap?.appVersion || "?")} · ${escapeHtml(snap?.platform || "?")} (${escapeHtml(snap?.arch || "?")})</span>
      <span class="meta">Muestreo activo solo con este panel abierto</span>
    </div>

    <div class="diag-grid">
      <section class="diag-card">
        <div class="diag-card-title">1. Sesión</div>
        <dl class="diag-kv">
          <dt>Motor solicitado</dt><dd>${escapeHtml(_fmtStr(s.requestedEngine))}</dd>
          <dt>Motor efectivo</dt><dd><strong>${escapeHtml(_fmtStr(s.effectiveEngine))}</strong></dd>
          <dt>Códec (video / audio)</dt><dd>${escapeHtml(codecText)}</dd>
          <dt>Resolución</dt><dd>${escapeHtml(resolutionText)}</dd>
          <dt>Aceleración HW</dt><dd>${escapeHtml(hwdecText)}</dd>
          <dt>Motivo de sustitución</dt><dd>${escapeHtml(fallbackText)}</dd>
          <dt>Perfil / Cola</dt><dd>${escapeHtml(_fmtStr(s.performanceProfile))} · ${Number(s.queueLength || 0)} elem.${s.audioOnly ? " (Solo audio)" : ""}</dd>
          <dt>Capacidades motor</dt><dd class="diag-caps">${supportedCaps.length ? escapeHtml(supportedCaps.join(", ")) : NO_DATA}</dd>
        </dl>
      </section>

      <section class="diag-card">
        <div class="diag-card-title">2. Carga</div>
        <dl class="diag-kv">
          <dt>Tier de fuente</dt><dd>${escapeHtml(_fmtStr(l.sourceTier))}</dd>
          <dt>Resolución de fuente</dt><dd>${escapeHtml(_fmtMs(l.resolveMs ?? client.infoMs))}</dd>
          <dt>Primera respuesta / decodificador</dt><dd>${escapeHtml(_fmtMs(l.decoderStartMs ?? client.decoderStartMs))}</dd>
          <dt>Primer avance del reloj</dt><dd>${escapeHtml(_fmtMs(l.firstClockAdvanceMs ?? client.firstClockAdvanceMs))}</dd>
          <dt>Primer cuadro real (video)</dt><dd>${escapeHtml(client.audioOnly ? NO_DATA : _fmtMs(l.firstFrameMs ?? client.firstFrameMs))}</dd>
          <dt>Audio DSP / Normalización</dt><dd>${escapeHtml(client.audioGraph ? `${client.audioGraph}${client.normGain ? ` (×${client.normGain})` : ""}` : NO_DATA)}</dd>
        </dl>
      </section>

      <section class="diag-card">
        <div class="diag-card-title">3. Continuidad</div>
        <dl class="diag-kv">
          <dt>Segundos de búfer</dt><dd>${escapeHtml(_fmtSecs(bufferSecs))}</dd>
          <dt>Esperas (stalls)</dt><dd>${escapeHtml(stallsVal)}</dd>
          <dt>FPS estimados</dt><dd>${escapeHtml(Number.isFinite(fpsVal) ? `${fpsVal} fps` : NO_DATA)}</dd>
          <dt>Cuadros perdidos</dt><dd>${escapeHtml(Number.isFinite(dropped) ? String(dropped) : NO_DATA)}</dd>
          <dt>Proxy (activas / reservado)</dt><dd>${Number(proxy.activeRequests || 0)} · ${escapeHtml(_fmtBytes(proxy.reservedBytes))} (pico ${escapeHtml(_fmtBytes(proxy.peakReservedBytes))})</dd>
          <dt>Proxy (canceladas / rechazos)</dt><dd>${Number(proxy.totalCancelled || 0)} / ${Number(proxy.totalBudgetRejections || 0)}</dd>
        </dl>
      </section>

      <section class="diag-card diag-card--wide">
        <div class="diag-card-title">4. Recursos por proceso</div>
        <table class="diag-table">
          <thead>
            <tr>
              <th>Grupo</th>
              <th class="diag-num">RAM privada</th>
              <th class="diag-num">RAM residente</th>
              <th class="diag-num">Compromiso privado</th>
              <th class="diag-num">CPU</th>
              <th class="diag-num">GPU</th>
            </tr>
          </thead>
          <tbody>
            ${groupsHtml}
          </tbody>
          ${Number.isFinite(r.totalWorkingSetBytes) ? `
          <tfoot>
            <tr>
              <th>Total árbol Playzi</th>
              <th class="diag-num">${escapeHtml(_fmtBytes(r.totalPrivateWorkingSetBytes))}</th>
              <th class="diag-num">${escapeHtml(_fmtBytes(r.totalWorkingSetBytes))}</th>
              <th class="diag-num">${escapeHtml(_fmtBytes(r.totalPrivateBytes))}</th>
              <th class="diag-num">${NO_DATA}</th>
              <th class="diag-num">${NO_DATA}</th>
            </tr>
          </tfoot>` : ""}
        </table>
        <div style="display:grid;grid-template-columns:1fr 1fr;gap:16px">${resourceHistory()}</div>
        <p class="meta">RAM privada es la memoria residente exclusiva de cada proceso, comparable con la columna Memoria del Administrador de tareas. RAM residente incluye páginas compartidas que pueden contarse varias veces. El compromiso privado incluye memoria que puede estar fuera de la RAM.</p>
      </section>
    </div>
  `;
}

export function closeDiagnosticsModal() {
  history.length = 0;
  if (_pollTimer) {
    clearInterval(_pollTimer);
    _pollTimer = null;
  }
  if (_escHandler) {
    window.removeEventListener("keydown", _escHandler);
    _escHandler = null;
  }
  const modal = document.getElementById("diagnosticsModal");
  if (modal) modal.remove();
}

async function _refreshDiagnosticsModal() {
  const body = document.getElementById("diagnosticsModalBody");
  if (!body || !document.getElementById("diagnosticsModal")) {
    closeDiagnosticsModal();
    return;
  }
  if (_inFlight) return;
  _inFlight = true;
  try {
    const snap = await api.get("/api/diagnostics/snapshot?includeProcesses=1");
    _lastSnapshot = snap;
    if (document.getElementById("diagnosticsModalBody") === body) {
      recordResources(snap.resources);
      body.innerHTML = _renderDiagnosticsBody(snap, collectClientDiagnostics());
    }
  } catch (err) {
    if (document.getElementById("diagnosticsModalBody")) {
      body.innerHTML = `<div class="meta">No se pudo cargar el diagnóstico: ${escapeHtml(err?.message || String(err))}</div>`;
    }
  } finally {
    _inFlight = false;
  }
}

export async function copySanitizedDiagnosticsReport() {
  try {
    const sanitized = await api.post("/api/diagnostics/export", {
      client: collectClientDiagnostics(),
    });
    const text = JSON.stringify(sanitized, null, 2);
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text);
    } else {
      const ta = document.createElement("textarea");
      ta.value = text;
      ta.style.position = "fixed";
      ta.style.opacity = "0";
      document.body.appendChild(ta);
      ta.select();
      document.execCommand("copy");
      ta.remove();
    }
    toast("Informe depurado copiado al portapapeles");
  } catch (err) {
    toast(`Error al exportar informe: ${err?.message || err}`, true);
  }
}

export function openDiagnosticsModal() {
  const root = $("#modalRoot");
  if (!root) return;
  closeDiagnosticsModal();

  root.innerHTML = `
    <div class="modal-backdrop" id="diagnosticsModal">
      <div class="modal diag-modal" role="dialog" aria-modal="true" aria-label="Panel de diagnóstico">
        <div class="modal-hdr">
          <div>
            <h3>Panel de diagnóstico</h3>
            <div class="meta">Sesión, carga, continuidad y recursos (informe sanitizado sin datos privados)</div>
          </div>
          <button type="button" class="icon-btn" id="diagCloseBtn" title="Cerrar">×</button>
        </div>
        <div class="diag-modal-body" id="diagnosticsModalBody">
          <div class="meta">Recopilando métricas...</div>
        </div>
        <div class="diag-modal-footer">
          <button type="button" class="btn btn-ghost btn-sm" id="diagRefreshBtn">↻ Actualizar</button>
          <div style="display:flex;gap:8px">
            <button type="button" class="btn btn-primary btn-sm" id="diagCopyBtn">Copiar informe depurado</button>
            <button type="button" class="btn btn-ghost btn-sm" id="diagDoneBtn">Cerrar</button>
          </div>
        </div>
      </div>
    </div>
  `;

  const backdrop = document.getElementById("diagnosticsModal");
  backdrop?.addEventListener("click", (ev) => {
    if (ev.target === backdrop) closeDiagnosticsModal();
  });
  document.getElementById("diagCloseBtn")?.addEventListener("click", closeDiagnosticsModal);
  document.getElementById("diagDoneBtn")?.addEventListener("click", closeDiagnosticsModal);
  document.getElementById("diagRefreshBtn")?.addEventListener("click", () => _refreshDiagnosticsModal());
  document.getElementById("diagCopyBtn")?.addEventListener("click", () => copySanitizedDiagnosticsReport());

  _escHandler = (ev) => {
    if (ev.key === "Escape") closeDiagnosticsModal();
  };
  window.addEventListener("keydown", _escHandler);

  _refreshDiagnosticsModal();
  _pollTimer = setInterval(() => {
    if (!document.getElementById("diagnosticsModal")) {
      closeDiagnosticsModal();
      return;
    }
    if (!state.trayHidden && !document.hidden) _refreshDiagnosticsModal();
  }, 2000);
}
