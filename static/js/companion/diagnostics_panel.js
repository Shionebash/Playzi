import { escapeHtml } from "../utils.js";
import { CANONICAL_GESTURES, CANONICAL_MOODS } from "./bridge/contract.js";
import { getCompanionAuditReport } from "./bridge/performance_bridge.js";

const TARGET_BUCKET_LABELS = Object.freeze({
  auto: "Automático",
  dj: "dj (cabina)",
  hype: "hype (ánimo/gesto)",
  chill: "chill (tranquilo)",
  party: "party (fiesta)",
  focus: "focus (concentrado)",
  sleep: "sleep (sueño)",
  loading: "loading (buscando)",
  confused: "confused (confundido)",
  idle: "idle (reposo)",
  pet: "pet (caricia)",
  tap: "tap (saludo/toque)",
  nod: "nod (asentir)",
  wink: "wink (guiño)",
  shy: "shy (sonrojo)",
  thinking: "thinking (pensar)",
  surprised: "surprised (sorpresa)",
});

const SOURCE_LABELS = Object.freeze({
  llm: "LLM",
  local_router: "Router",
  session: "Sesión",
  user: "Usuario",
  spontaneous: "Espontánea",
  party: "Party",
});

const DISPATCH_LABELS = Object.freeze({
  accepted: "aceptado",
  suppressed: "suprimido",
  deduped: "duplicado",
});

const ENGINE_LABELS = Object.freeze({
  live2d: "Live2D",
  rig2d: "Rig 2D",
});

const OVERRIDE_TARGETS = Object.freeze([
  "auto",
  ...new Set([...CANONICAL_MOODS, ...CANONICAL_GESTURES.filter((g) => g !== "none")]),
]);

const MAX_TRACE_ENTRIES = 12;
const MAX_MISSING_PARAMS = 8;

function _formatEngineLabel(engine) {
  const key = String(engine || "").trim().toLowerCase();
  if (!key || key === "unknown") return "No cargado";
  return ENGINE_LABELS[key] || String(engine);
}

function _formatSummaryBadge(profile) {
  if (!profile) return { text: "Sin datos", cls: "" };
  const engineLabel = _formatEngineLabel(profile.engine);
  const detected = Number(profile.paramsDetected);
  const total = Number(profile.paramsTotal);
  const ratio = Number.isFinite(detected) && Number.isFinite(total) && total > 0
    ? ` · ${detected}/${total}`
    : "";
  const unmappedCount = Array.isArray(profile.unmappedExpressions)
    ? profile.unmappedExpressions.length
    : 0;
  return {
    text: `${engineLabel}${ratio}`,
    cls: unmappedCount > 0 ? "is-warn" : "is-ok",
  };
}

function _formatTime(ts) {
  const d = new Date(Number.isFinite(Number(ts)) ? Number(ts) : Date.now());
  const hh = String(d.getHours()).padStart(2, "0");
  const mm = String(d.getMinutes()).padStart(2, "0");
  const ss = String(d.getSeconds()).padStart(2, "0");
  return `${hh}:${mm}:${ss}`;
}

function _findBucketForExpression(expressionMap, exprName) {
  if (!expressionMap || typeof expressionMap !== "object") return "auto";
  const target = String(exprName || "").trim().toLowerCase();
  if (!target) return "auto";
  for (const [bucket, mapped] of Object.entries(expressionMap)) {
    if (Array.isArray(mapped)) {
      if (mapped.some((item) => String(item || "").trim().toLowerCase() === target)) {
        return bucket;
      }
    } else if (String(mapped || "").trim().toLowerCase() === target) {
      return bucket;
    }
  }
  return "auto";
}

function _targetOptionsHtml(selectedBucket) {
  const selected = OVERRIDE_TARGETS.includes(selectedBucket) ? selectedBucket : "auto";
  return OVERRIDE_TARGETS.map((bucket) => {
    const label = TARGET_BUCKET_LABELS[bucket] || bucket;
    const selAttr = bucket === selected ? " selected" : "";
    return `<option value="${escapeHtml(bucket)}"${selAttr}>${escapeHtml(label)}</option>`;
  }).join("");
}

function _formatLlmAuditFlags(llmAudit) {
  if (!llmAudit || typeof llmAudit !== "object") return "";
  const parts = [];
  if (llmAudit.formatSource) parts.push(`fmt:${String(llmAudit.formatSource)}`);
  else if (llmAudit.source) parts.push(`fmt:${String(llmAudit.source)}`);
  if (llmAudit.fallback) {
    parts.push(typeof llmAudit.fallback === "string" ? `fallback:${llmAudit.fallback}` : "fallback");
  }
  if (llmAudit.usedFallback) parts.push("fallback");
  if (llmAudit.reasoningExtracted || llmAudit.usedReasoningFallback) parts.push("reasoning_fallback");
  if (llmAudit.strippedReasoningEffort) parts.push("no_reasoning_effort");
  if (llmAudit.strippedResponseFormat) parts.push("no_json_mode");
  if (llmAudit.rawExpression) parts.push(`expr:${String(llmAudit.rawExpression)}`);
  if (llmAudit.rawComplexEmotion) parts.push(`compleja:${String(llmAudit.rawComplexEmotion)}`);
  if (llmAudit.retried) parts.push("retry");
  if (llmAudit.error) parts.push("error");
  if (!parts.length) return "";
  return `<span class="companion-audit-meta">${escapeHtml(parts.join(" · "))}</span>`;
}

function _formatRigSummary(rigExecution) {
  if (!rigExecution || typeof rigExecution !== "object") {
    return `<span class="companion-audit-meta">Sin reporte del rig</span>`;
  }
  const parts = [];
  if (rigExecution.complexEmotion) parts.push(`compleja: ${String(rigExecution.complexEmotion)}`);
  const layers = Array.isArray(rigExecution.matchedLayers) ? rigExecution.matchedLayers.filter(Boolean) : [];
  if (layers.length > 1) {
    parts.push(`capas: ${layers.join(" + ")}`);
  } else {
    const expr = rigExecution.matchedExpression || rigExecution.expression || rigExecution.expressionName || "";
    if (expr) parts.push(`expr: ${Array.isArray(expr) ? expr.join(", ") : String(expr)}`);
  }
  const motion = rigExecution.matchedMotion || rigExecution.motion || rigExecution.motionGroup || "";
  if (motion) parts.push(`motion: ${Array.isArray(motion) ? motion.join(", ") : String(motion)}`);
  const proc = rigExecution.proceduralUsed ?? rigExecution.procedural;
  if (proc) {
    if (Array.isArray(proc) && proc.length) parts.push(`proc: ${proc.join(", ")}`);
    else if (typeof proc === "string") parts.push(`proc: ${proc}`);
    else if (proc === true) parts.push("gesto por parámetros");
  }
  if (!parts.length && rigExecution.mode) parts.push(`modo: ${String(rigExecution.mode)}`);
  if (!parts.length && rigExecution.applied === false) parts.push("sin aplicar");
  if (!parts.length) return `<span class="companion-audit-meta">Ejecutado</span>`;
  return `<span class="companion-audit-meta">${escapeHtml(parts.join(" · "))}</span>`;
}

function _renderStatsHtml(profile) {
  const engineText = profile ? _formatEngineLabel(profile.engine) : "No cargado";
  const hasParams = Boolean(profile && Number(profile.paramsTotal) > 0);
  const paramsText = hasParams
    ? `${Number(profile.paramsDetected || 0)} / ${Number(profile.paramsTotal)}`
    : "—";
  const mappedCount = Number(profile?.mappedExpressionCount || 0);
  const unmappedCount = Array.isArray(profile?.unmappedExpressions)
    ? profile.unmappedExpressions.length
    : 0;
  const exprText = profile
    ? `${mappedCount} map · ${unmappedCount} sin`
    : "—";
  const motionCount = Array.isArray(profile?.allMotionGroups)
    ? profile.allMotionGroups.length
    : 0;
  const motionText = profile ? String(motionCount) : "—";
  const missing = Array.isArray(profile?.missingParams) ? profile.missingParams : [];
  const visibleMissing = missing.slice(0, MAX_MISSING_PARAMS);
  const extraMissing = missing.length - visibleMissing.length;

  return `
    <div class="companion-audit-stats">
      <div class="companion-audit-stat">
        <span class="companion-audit-stat-label">Motor</span>
        <span class="companion-audit-stat-val">${escapeHtml(engineText)}</span>
      </div>
      <div class="companion-audit-stat">
        <span class="companion-audit-stat-label">Parámetros</span>
        <span class="companion-audit-stat-val">${escapeHtml(paramsText)}</span>
      </div>
      <div class="companion-audit-stat">
        <span class="companion-audit-stat-label">Expresiones</span>
        <span class="companion-audit-stat-val${unmappedCount > 0 ? " is-warn" : ""}">${escapeHtml(exprText)}</span>
      </div>
      <div class="companion-audit-stat">
        <span class="companion-audit-stat-label">Grupos motion</span>
        <span class="companion-audit-stat-val">${escapeHtml(motionText)}</span>
      </div>
    </div>
    ${visibleMissing.length ? `
      <div class="companion-audit-missing">
        Canales faltantes: ${escapeHtml(visibleMissing.join(", "))}${extraMissing > 0 ? ` <strong>+${extraMissing}</strong>` : ""}
      </div>
    ` : ""}
  `;
}

const CATEGORY_LABELS = Object.freeze({
  face: "Expresiones faciales",
  pose: "Poses",
  outfit: "Ropa / Outfits",
  prop: "Props / Objetos",
  utility: "Utilidades",
});

const CATEGORY_ORDER = Object.freeze(["face", "pose", "outfit", "prop", "utility"]);

const POLICY_BADGES = Object.freeze({
  auto: { text: "IA auto", cls: "is-ok" },
  on_request: { text: "Bajo petición", cls: "" },
  hidden: { text: "Oculta", cls: "is-warn" },
});

function _renderExpressionMapperHtml({ activePackId, packOverrides, profile }) {
  const allExpressions = Array.isArray(profile?.allExpressions) ? profile.allExpressions : [];
  if (!allExpressions.length) return "";
  const catalog = Array.isArray(profile?.expressionCatalog) ? profile.expressionCatalog : [];
  const metaByName = new Map(catalog.map((e) => [e.name, e]));
  const activeToggleSet = new Set(Array.isArray(profile?.activeToggles) ? profile.activeToggles : []);
  const unmappedSet = new Set(
    Array.isArray(profile?.unmappedExpressions) ? profile.unmappedExpressions : [],
  );
  const exprMap = packOverrides?.[activePackId]?.expressionMap || null;

  const groups = new Map();
  for (const cat of CATEGORY_ORDER) groups.set(cat, []);
  for (const expr of allExpressions) {
    const meta = metaByName.get(expr) || null;
    const cat = groups.has(meta?.category) ? meta.category : "face";
    groups.get(cat).push({ expr, meta });
  }

  const renderRow = ({ expr, meta }) => {
    const isUnmapped = unmappedSet.has(expr);
    const selectedBucket = _findBucketForExpression(exprMap, expr);
    const exprEsc = escapeHtml(expr);
    const labelText = meta?.label && meta.label.toLowerCase() !== expr.toLowerCase()
      ? ` <span class="companion-audit-meta">(${escapeHtml(meta.label)})</span>`
      : "";
    const policyKey = meta?.usagePolicy || "auto";
    const policyBadge = POLICY_BADGES[policyKey] || POLICY_BADGES.auto;
    const canToggleLayer = Boolean(meta?.params?.length);
    const isActiveLayer = activeToggleSet.has(expr);
    const sideFx = Array.isArray(meta?.sideEffects) && meta.sideEffects.length
      ? ` <span class="companion-audit-pill is-warn" title="También modifica: ${escapeHtml(meta.sideEffects.join(", "))}">+${escapeHtml(meta.sideEffects.join(","))}</span>`
      : "";
    return `
      <div class="companion-audit-map-row${isUnmapped ? " is-unmapped" : ""}">
        <div class="companion-audit-map-name">
          <span>${exprEsc}${labelText}</span>
          <span class="companion-audit-pill ${policyBadge.cls}">${escapeHtml(policyBadge.text)}</span>${sideFx}
          ${isUnmapped ? `<span class="companion-audit-pill is-warn">Sin mapear</span>` : ""}
        </div>
        <div class="companion-audit-map-controls">
          <select class="form-input companion-audit-select" data-audit-expr-select="${exprEsc}" aria-label="Mapeo para ${exprEsc}">
            ${_targetOptionsHtml(selectedBucket)}
          </select>
          <button type="button" class="btn btn-subtle btn-sm" data-audit-preview-expr="${exprEsc}">Probar</button>
          ${canToggleLayer ? `<button type="button" class="btn ${isActiveLayer ? "btn-primary" : "btn-subtle"} btn-sm" data-audit-toggle-layer="${exprEsc}" aria-pressed="${isActiveLayer ? "true" : "false"}">${isActiveLayer ? "Activa" : "Fijar"}</button>` : ""}
        </div>
      </div>
    `;
  };

  const sectionsHtml = CATEGORY_ORDER
    .filter((cat) => (groups.get(cat) || []).length > 0)
    .map((cat) => {
      const rows = groups.get(cat);
      return `
        <div class="companion-audit-cat-hdr">
          <span>${escapeHtml(CATEGORY_LABELS[cat] || cat)}</span>
          <span class="companion-audit-meta">${rows.length}</span>
        </div>
        ${rows.map(renderRow).join("")}
      `;
    })
    .join("");

  return `
    <div class="companion-audit-mapper">
      <div class="companion-audit-section-hdr">
        <span class="config-sub-label">Mapeo de expresiones (${escapeHtml(activePackId)})</span>
        <div class="companion-audit-toolbar-btns">
          ${activeToggleSet.size ? `<button type="button" class="btn btn-subtle btn-sm" data-audit-clear-layers="1">Limpiar capas</button>` : ""}
          <button type="button" class="btn btn-primary btn-sm" data-audit-save-overrides="1" data-pack-id="${escapeHtml(activePackId)}">Guardar mapeo</button>
        </div>
      </div>
      <div class="companion-audit-map-list">
        ${sectionsHtml}
      </div>
    </div>
  `;
}

function _renderTraceRowHtml(entry) {
  const dir = entry?.directive || {};
  const dispatch = entry?.dispatch || {};
  const sourceKey = String(dir.source || "llm").toLowerCase();
  const sourceLabel = SOURCE_LABELS[sourceKey] || sourceKey;
  const mood = String(dir.mood || "idle");
  const gesture = String(dir.gesture || "none");
  const complexTag = dir.complexEmotion ? ` · [${String(dir.complexEmotion)}]` : "";
  const expression = dir.expression ? ` · ${String(dir.expression)}` : "";
  const isInferred = Boolean(dir.inferredMood || dir.inferredGesture);
  const statusKey = String(dispatch.status || "accepted").toLowerCase();
  const statusLabel = DISPATCH_LABELS[statusKey] || statusKey;
  const statusCls = statusKey === "accepted" ? "is-ok" : "is-warn";
  const reasonAttr = dispatch.reason ? ` title="${escapeHtml(String(dispatch.reason))}"` : "";

  return `
    <div class="companion-audit-row">
      <div class="companion-audit-row-top">
        <span class="companion-audit-time">${escapeHtml(_formatTime(entry?.ts ?? dir.ts))}</span>
        <span class="companion-audit-pill">${escapeHtml(sourceLabel)}</span>
        <span class="companion-audit-intent">${escapeHtml(mood)} / ${escapeHtml(gesture)}${escapeHtml(complexTag)}${escapeHtml(expression)}</span>
        ${isInferred ? `<span class="companion-audit-pill is-inferred">inferido</span>` : ""}
        <span class="companion-audit-pill ${statusCls}"${reasonAttr}>${escapeHtml(statusLabel)}</span>
      </div>
      <div class="companion-audit-row-sub">
        ${_formatLlmAuditFlags(dir.llmAudit)}
        ${_formatRigSummary(entry?.rigExecution)}
      </div>
    </div>
  `;
}

function _renderComplexEmotionsHtml(profile) {
  const list = Array.isArray(profile?.complexEmotions) ? profile.complexEmotions : [];
  if (!list.length) return "";
  const buttons = list.map((item) => {
    const idEsc = escapeHtml(item.id);
    const labelEsc = escapeHtml(item.label || item.id);
    const layersText = Array.isArray(item.matchedLayers) && item.matchedLayers.length
      ? item.matchedLayers.join(" + ")
      : "solo micro-actuación";
    return `
      <button type="button" class="btn btn-subtle btn-sm" data-audit-preview-complex="${idEsc}" title="${escapeHtml(layersText)}">
        ${labelEsc}
        ${item.hasVisualLayers ? `<span class="companion-audit-meta"> (${item.matchedLayers.length})</span>` : ""}
      </button>
    `;
  }).join("");
  return `
    <div class="companion-audit-complex">
      <div class="companion-audit-section-hdr">
        <span class="config-sub-label">Emociones complejas (capas combinadas)</span>
      </div>
      <div class="companion-audit-complex-grid">${buttons}</div>
    </div>
  `;
}

function _safeJsonSig(value) {
  try {
    return JSON.stringify(value) || "";
  } catch {
    return String(Date.now());
  }
}

function _profileRenderSig({ activePackId = "default", packOverrides = {}, profile = null } = {}) {
  return _safeJsonSig({
    activePackId,
    overrides: packOverrides?.[activePackId] || null,
    profile,
  });
}

function _traceRenderSig(entries = []) {
  return _safeJsonSig(entries);
}

function _renderDiagnosticsProfileHtml({ activePackId = "default", packOverrides = {}, profile = null } = {}) {
  return `
    ${_renderStatsHtml(profile)}
    ${_renderComplexEmotionsHtml(profile)}
    ${_renderExpressionMapperHtml({ activePackId, packOverrides, profile })}
  `;
}

function _renderDiagnosticsTraceHtml(entries = []) {
  return `
    <div class="companion-audit-log-wrap">
      <div class="companion-audit-toolbar">
        <span class="config-sub-label">Traza reciente (${entries.length})</span>
        <div class="companion-audit-toolbar-btns">
          <button type="button" class="btn btn-subtle btn-sm" data-audit-copy="1">Copiar reporte JSON</button>
          <button type="button" class="btn btn-subtle btn-sm" data-audit-clear="1">Limpiar</button>
        </div>
      </div>
      ${entries.length
        ? `<div class="companion-audit-log">${entries.map(_renderTraceRowHtml).join("")}</div>`
        : `<div class="companion-audit-empty">Aún no hay interacciones registradas. Envía un mensaje a la compañera para ver la traza completa.</div>`}
    </div>
  `;
}

function _renderDiagnosticsBodyHtml({ activePackId = "default", packOverrides = {}, report = null } = {}) {
  const profile = report?.capabilityProfile || null;
  const entries = Array.isArray(report?.entries)
    ? report.entries.slice(-MAX_TRACE_ENTRIES).reverse()
    : [];
  const profileSig = _profileRenderSig({ activePackId, packOverrides, profile });
  const traceSig = _traceRenderSig(entries);

  return `
    <div class="companion-audit-profile-slot" id="companionAuditProfileSlot" data-profile-sig="${escapeHtml(profileSig)}">
      ${_renderDiagnosticsProfileHtml({ activePackId, packOverrides, profile })}
    </div>
    <div class="companion-audit-trace-slot" id="companionAuditTraceSlot" data-trace-sig="${escapeHtml(traceSig)}">
      ${_renderDiagnosticsTraceHtml(entries)}
    </div>
  `;
}

export function companionDiagnosticsSectionHtml({
  activePackId = "default",
  packOverrides = {},
  auditReport = null,
} = {}) {
  const report = auditReport || getCompanionAuditReport();
  const badge = _formatSummaryBadge(report?.capabilityProfile || null);

  return `
    <details class="companion-ai-details companion-audit-details" id="companionAuditDetails">
      <summary class="config-sub-summary">
        <span>Diagnóstico IA ↔ Modelo</span>
        <span class="config-collapsible-meta">
          <span class="companion-audit-pill ${badge.cls}" id="companionAuditSummaryBadge">${escapeHtml(badge.text)}</span>
          <span class="companion-audit-chevron" aria-hidden="true">▾</span>
        </span>
      </summary>
      <div class="companion-audit-body" id="companionAuditBody" data-active-pack="${escapeHtml(activePackId)}">
        ${_renderDiagnosticsBodyHtml({ activePackId, packOverrides, report })}
      </div>
    </details>
  `;
}

export function refreshCompanionDiagnosticsDom({
  activePackId = "default",
  packOverrides = {},
  auditReport = null,
} = {}) {
  if (typeof document === "undefined") return;
  const body = document.getElementById("companionAuditBody");
  if (!body) return;
  const report = auditReport || getCompanionAuditReport();
  const badgeEl = document.getElementById("companionAuditSummaryBadge");
  if (badgeEl) {
    const badge = _formatSummaryBadge(report?.capabilityProfile || null);
    const nextClass = `companion-audit-pill ${badge.cls}`.trim();
    if (badgeEl.textContent !== badge.text) badgeEl.textContent = badge.text;
    if (badgeEl.className !== nextClass) badgeEl.className = nextClass;
  }
  body.dataset.activePack = activePackId;

  const profileSlot = document.getElementById("companionAuditProfileSlot");
  const traceSlot = document.getElementById("companionAuditTraceSlot");
  if (!profileSlot || !traceSlot) {
    const activeEl = document.activeElement;
    if (activeEl && activeEl.matches?.("select[data-audit-expr-select]")) {
      return;
    }
    body.innerHTML = _renderDiagnosticsBodyHtml({ activePackId, packOverrides, report });
    return;
  }

  const profile = report?.capabilityProfile || null;
  const entries = Array.isArray(report?.entries)
    ? report.entries.slice(-MAX_TRACE_ENTRIES).reverse()
    : [];
  const nextProfileSig = _profileRenderSig({ activePackId, packOverrides, profile });
  const activeEl = document.activeElement;
  const selectFocused = Boolean(activeEl && activeEl.matches?.("select[data-audit-expr-select]"));
  if (!selectFocused && profileSlot.dataset.profileSig !== nextProfileSig) {
    profileSlot.dataset.profileSig = nextProfileSig;
    profileSlot.innerHTML = _renderDiagnosticsProfileHtml({ activePackId, packOverrides, profile });
  }

  const nextTraceSig = _traceRenderSig(entries);
  if (traceSlot.dataset.traceSig !== nextTraceSig) {
    traceSlot.dataset.traceSig = nextTraceSig;
    traceSlot.innerHTML = _renderDiagnosticsTraceHtml(entries);
  }
}
