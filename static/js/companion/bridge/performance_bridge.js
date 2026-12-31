/**
 * Companion Performance Bridge and runtime pipeline auditor.
 * Pure ESM, DOM-optional.
 */

import {
  estimateSpeakCadenceMs,
  inferGestureFromContext,
  inferMoodFromContext,
  normalizeComplexEmotion,
} from "./contract.js";

const ALLOWED_SOURCES = new Set([
  "llm",
  "local_router",
  "spontaneous",
  "session",
  "party",
  "user",
]);

const SOURCE_PRIORITIES = Object.freeze({
  llm: 4,
  local_router: 4,
  user: 3,
  party: 3,
  spontaneous: 2,
  session: 2,
});

let directiveSeq = 0;

function finiteOr(value, fallback) {
  if (value === null || value === undefined || value === "") return fallback;
  const num = Number(value);
  return Number.isFinite(num) ? num : fallback;
}

function clamp(value, min, max) {
  return Math.min(max, Math.max(min, value));
}

function normalizeSource(raw) {
  const key = String(raw ?? "llm").trim().toLowerCase();
  return ALLOWED_SOURCES.has(key) ? key : "llm";
}

/**
 * Normalize a raw companion reaction payload into a canonical performance directive.
 */
export function createPerformanceDirective(raw = {}, options = {}) {
  const input = raw && typeof raw === "object" ? raw : {};
  const opts = options && typeof options === "object" ? options : {};

  const id = typeof input.id === "string" && input.id.trim()
    ? input.id.trim()
    : `dir_${++directiveSeq}`;
  const ts = finiteOr(input.ts, Date.now());
  const source = normalizeSource(input.source);
  const priority = finiteOr(input.priority, SOURCE_PRIORITIES[source]);
  const caption = String(input.caption ?? input.text ?? "").trim();
  const emoji = String(input.emoji ?? "").trim();
  const rawMood = input.rawMood !== undefined ? input.rawMood : (input.mood ?? null);
  const rawGesture = input.rawGesture !== undefined ? input.rawGesture : (input.gesture ?? null);
  const rawExpression = input.rawExpression !== undefined ? input.rawExpression : (input.expression ?? null);
  const exprCandidate = typeof rawExpression === "string" ? rawExpression.trim().slice(0, 64) : "";
  const expression = exprCandidate && !/^(?:none|null)$/i.test(exprCandidate) ? exprCandidate : null;
  const rawComplexEmotion = input.rawComplexEmotion !== undefined
    ? input.rawComplexEmotion
    : (input.complexEmotion ?? null);
  const complexEmotion = normalizeComplexEmotion(rawComplexEmotion);
  const action = input.action ?? null;
  const ok = input.ok !== false;

  const { mood, inferred: inferredMood } = inferMoodFromContext({
    mood: rawMood,
    text: caption,
    emoji,
    action,
    ok,
  });

  const { gesture, inferred: inferredGesture } = inferGestureFromContext({
    gesture: rawGesture,
    mood,
    text: caption,
    emoji,
    action,
    ok,
  });

  const intensity = clamp(finiteOr(input.intensity, 0.85), 0.3, 1.0);
  const durationSecs = clamp(finiteOr(input.durationSecs, 2.4), 0.4, 5.0);

  const explicitCadence = finiteOr(input.speakCadenceMs, null);
  const speakCadenceMs = explicitCadence !== null && explicitCadence >= 0
    ? Math.round(explicitCadence)
    : estimateSpeakCadenceMs(caption, { voiceActive: Boolean(opts.voiceActive) });

  return {
    id,
    ts,
    source,
    priority,
    mood,
    gesture,
    expression,
    complexEmotion,
    intensity,
    durationSecs,
    emoji,
    caption,
    speakCadenceMs,
    rawMood,
    rawGesture,
    rawExpression,
    rawComplexEmotion,
    inferredMood,
    inferredGesture,
    llmAudit: input.llmAudit ?? null,
  };
}

/**
 * Bounded ring-buffer auditor linking companion directives, dispatch outcomes,
 * and rig execution reports alongside the active rig capability profile.
 */
export class CompanionPipelineAuditor {
  constructor({ maxEntries = 40 } = {}) {
    this.maxEntries = Number.isInteger(maxEntries) && maxEntries > 0 ? maxEntries : 40;
    this.entries = [];
    this.capabilityProfile = null;
    this._lastCapabilityProfileSig = "";
  }

  _emitUpdate() {
    try {
      if (
        typeof window !== "undefined"
        && typeof CustomEvent === "function"
        && typeof window.dispatchEvent === "function"
      ) {
        window.dispatchEvent(new CustomEvent("playzi-companion-audit-update", {
          detail: this.getReport(),
        }));
      }
    } catch {
      // Ignore event dispatch failures in restricted or non-browser environments.
    }
  }

  recordDirective(directive, dispatchOutcome = { status: "accepted", reason: "" }) {
    const entry = {
      id: directive?.id ?? null,
      ts: finiteOr(directive?.ts, Date.now()),
      directive: directive ?? null,
      dispatch: dispatchOutcome ?? { status: "accepted", reason: "" },
      rigExecution: null,
    };
    this.entries.push(entry);
    while (this.entries.length > this.maxEntries) {
      this.entries.shift();
    }
    this._emitUpdate();
    return entry;
  }

  recordRigExecution(directiveId, rigReport) {
    if (!directiveId) return null;
    for (let i = this.entries.length - 1; i >= 0; i -= 1) {
      if (this.entries[i].id === directiveId) {
        this.entries[i].rigExecution = rigReport ?? null;
        this._emitUpdate();
        return this.entries[i];
      }
    }
    return null;
  }

  setCapabilityProfile(profile) {
    const nextProfile = profile && typeof profile === "object" ? { ...profile } : null;
    let nextSig = "";
    if (nextProfile) {
      try {
        nextSig = JSON.stringify(nextProfile);
      } catch {
        nextSig = String(Date.now());
      }
    }
    if (nextSig === this._lastCapabilityProfileSig) {
      return this.capabilityProfile;
    }
    this._lastCapabilityProfileSig = nextSig;
    this.capabilityProfile = nextProfile;
    this._emitUpdate();
    return this.capabilityProfile;
  }

  getCapabilityProfile() {
    return this.capabilityProfile;
  }

  getEntries(limit = 40) {
    const n = Number.isInteger(limit) && limit > 0 ? limit : this.maxEntries;
    return this.entries.slice(-n);
  }

  getReport() {
    const entries = this.getEntries(this.maxEntries);
    let accepted = 0;
    let rejected = 0;
    let executed = 0;
    for (const entry of entries) {
      if (entry.dispatch?.status === "accepted") accepted += 1;
      else if (entry.dispatch?.status) rejected += 1;
      if (entry.rigExecution != null) executed += 1;
    }
    return {
      generatedAt: Date.now(),
      maxEntries: this.maxEntries,
      totalEntries: entries.length,
      counts: { accepted, rejected, executed },
      capabilityProfile: this.capabilityProfile,
      latestEntry: entries.length ? entries[entries.length - 1] : null,
      entries,
    };
  }

  clear() {
    this.entries = [];
    this._emitUpdate();
  }
}

export const companionAuditor = new CompanionPipelineAuditor();

export function getCompanionAuditReport() {
  return companionAuditor.getReport();
}

if (typeof window !== "undefined") {
  window.__playziCompanionAudit = getCompanionAuditReport;
}
