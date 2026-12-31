import assert from "node:assert/strict";
import test from "node:test";

import {
  CANONICAL_GESTURES,
  CANONICAL_MOODS,
  estimateSpeakCadenceMs,
  inferGestureFromContext,
  inferMoodFromContext,
  normalizeGesture,
  normalizeMood,
} from "../static/js/companion/bridge/contract.js";
import {
  CompanionPipelineAuditor,
  createPerformanceDirective,
  getCompanionAuditReport,
} from "../static/js/companion/bridge/performance_bridge.js";

test("canonical mood and gesture lists are frozen with expected values", () => {
  assert.ok(Object.isFrozen(CANONICAL_MOODS));
  assert.ok(Object.isFrozen(CANONICAL_GESTURES));
  assert.deepEqual(CANONICAL_MOODS, [
    "dj", "hype", "chill", "party", "focus", "sleep", "loading", "confused", "idle",
  ]);
  assert.deepEqual(CANONICAL_GESTURES, [
    "hype", "pet", "tap", "sleep", "nod", "wink", "shy", "thinking", "surprised", "none",
  ]);
});

test("normalizeMood maps EN/ES synonyms and respects fallback", () => {
  assert.equal(normalizeMood("happy"), "hype");
  assert.equal(normalizeMood("FELIZ"), "hype");
  assert.equal(normalizeMood("alegre"), "hype");
  assert.equal(normalizeMood("emocionado"), "hype");
  assert.equal(normalizeMood("animado"), "hype");
  assert.equal(normalizeMood("tranquila"), "chill");
  assert.equal(normalizeMood("relajado"), "chill");
  assert.equal(normalizeMood("triste"), "chill");
  assert.equal(normalizeMood("concentrada"), "focus");
  assert.equal(normalizeMood("estudiar"), "focus");
  assert.equal(normalizeMood("serio"), "focus");
  assert.equal(normalizeMood("cansada"), "sleep");
  assert.equal(normalizeMood("dormir"), "sleep");
  assert.equal(normalizeMood("pensativo"), "confused");
  assert.equal(normalizeMood("confundido"), "confused");
  assert.equal(normalizeMood("neutral"), "idle");
  assert.equal(normalizeMood("cabina"), "dj");
  assert.equal(normalizeMood("fiesta"), "party");
  assert.equal(normalizeMood("sintonizando"), "loading");
  assert.equal(normalizeMood("unknown_xyz", "chill"), "chill");
  assert.equal(normalizeMood("", "dj"), "dj");
});

test("normalizeGesture maps EN/ES synonyms including accents and null semantics", () => {
  assert.equal(normalizeGesture("wave"), "tap");
  assert.equal(normalizeGesture("saludar"), "tap");
  assert.equal(normalizeGesture("agree"), "nod");
  assert.equal(normalizeGesture("sí"), "nod");
  assert.equal(normalizeGesture("head_nod"), "nod");
  assert.equal(normalizeGesture("tímido"), "shy");
  assert.equal(normalizeGesture("terete"), "shy");
  assert.equal(normalizeGesture("sonrojarse"), "shy");
  assert.equal(normalizeGesture("headpat"), "pet");
  assert.equal(normalizeGesture("acariciar"), "pet");
  assert.equal(normalizeGesture("bailar"), "hype");
  assert.equal(normalizeGesture("pensando"), "thinking");
  assert.equal(normalizeGesture("sorprendida"), "surprised");
  assert.equal(normalizeGesture("sueño"), "sleep");
  assert.equal(normalizeGesture("guiño"), "wink");
  assert.equal(normalizeGesture("blink_one"), "wink");
  assert.equal(normalizeGesture("ninguno"), "none");
  assert.equal(normalizeGesture("nada"), "none");
  assert.equal(normalizeGesture("null"), "none");
  assert.equal(normalizeGesture(null, "tap"), "tap");
  assert.equal(normalizeGesture("unknown", "tap"), "tap");
});

test("inferMoodFromContext preserves explicit non-idle moods and infers from context", () => {
  assert.deepEqual(
    inferMoodFromContext({ mood: "alegre", ok: false, emoji: "😴" }),
    { mood: "hype", inferred: false },
  );
  assert.deepEqual(
    inferMoodFromContext({ mood: "idle", ok: false }),
    { mood: "confused", inferred: true },
  );
  assert.deepEqual(
    inferMoodFromContext({ action: { type: "sleep_timer" } }),
    { mood: "sleep", inferred: true },
  );
  assert.deepEqual(
    inferMoodFromContext({ action: "open_party" }),
    { mood: "party", inferred: true },
  );
  assert.deepEqual(
    inferMoodFromContext({ action: { name: "eq_preset" } }),
    { mood: "dj", inferred: true },
  );
  assert.deepEqual(
    inferMoodFromContext({ emoji: "😴" }),
    { mood: "sleep", inferred: true },
  );
  assert.deepEqual(
    inferMoodFromContext({ emoji: "🎉" }),
    { mood: "party", inferred: true },
  );
  assert.deepEqual(
    inferMoodFromContext({ emoji: "🤔" }),
    { mood: "confused", inferred: true },
  );
  assert.deepEqual(
    inferMoodFromContext({ emoji: "✨" }),
    { mood: "hype", inferred: true },
  );
  assert.deepEqual(
    inferMoodFromContext({ emoji: "🎯" }),
    { mood: "focus", inferred: true },
  );
  assert.deepEqual(
    inferMoodFromContext({ text: "Ponemos algo tranquilo y suave" }),
    { mood: "chill", inferred: true },
  );
  assert.deepEqual(
    inferMoodFromContext({ text: "Listo." }),
    { mood: "idle", inferred: false },
  );
});

test("inferGestureFromContext respects explicit none and applies deterministic rules", () => {
  assert.deepEqual(
    inferGestureFromContext({ gesture: "none", text: "Wow!" }),
    { gesture: "none", inferred: false },
  );
  assert.deepEqual(
    inferGestureFromContext({ gesture: "guiño", text: "ok" }),
    { gesture: "wink", inferred: false },
  );
  assert.deepEqual(
    inferGestureFromContext({ gesture: null, ok: false }),
    { gesture: "thinking", inferred: true },
  );
  assert.deepEqual(
    inferGestureFromContext({ mood: "confused" }),
    { gesture: "thinking", inferred: true },
  );
  assert.deepEqual(
    inferGestureFromContext({ text: "¿Qué canción quieres?" }),
    { gesture: "thinking", inferred: true },
  );
  assert.deepEqual(
    inferGestureFromContext({ text: "Wow, ¡no puede ser!" }),
    { gesture: "surprised", inferred: true },
  );
  assert.deepEqual(
    inferGestureFromContext({ emoji: "🤯" }),
    { gesture: "surprised", inferred: true },
  );
  assert.deepEqual(
    inferGestureFromContext({ text: "Gracias, eres muy linda" }),
    { gesture: "shy", inferred: true },
  );
  assert.deepEqual(
    inferGestureFromContext({ emoji: "💕" }),
    { gesture: "pet", inferred: true },
  );
  assert.deepEqual(
    inferGestureFromContext({ text: "Hola, bienvenido" }),
    { gesture: "wink", inferred: true },
  );
  assert.deepEqual(
    inferGestureFromContext({ text: "Buenas" }),
    { gesture: "tap", inferred: true },
  );
  assert.deepEqual(
    inferGestureFromContext({ action: { type: "play_track" }, text: "Listo" }),
    { gesture: "nod", inferred: true },
  );
  assert.deepEqual(
    inferGestureFromContext({ mood: "party", text: "A disfrutar" }),
    { gesture: "hype", inferred: true },
  );
  assert.deepEqual(
    inferGestureFromContext({ mood: "sleep", text: "Descansa" }),
    { gesture: "sleep", inferred: true },
  );
  assert.deepEqual(
    inferGestureFromContext({ text: "Un momento" }),
    { gesture: "tap", inferred: true },
  );
  assert.deepEqual(
    inferGestureFromContext({ text: "" }),
    { gesture: "none", inferred: true },
  );
});

test("estimateSpeakCadenceMs handles voiceActive, empty text, and bounds", () => {
  assert.equal(estimateSpeakCadenceMs("Hola mundo", { voiceActive: true }), 0);
  assert.equal(estimateSpeakCadenceMs("   "), 0);
  assert.equal(estimateSpeakCadenceMs("Hi"), 850);
  assert.equal(estimateSpeakCadenceMs("A".repeat(20)), Math.round(700 + 20 * 22));
  assert.equal(estimateSpeakCadenceMs("A".repeat(200)), 2200);
});

test("createPerformanceDirective builds normalized directives with monotonic IDs", () => {
  const first = createPerformanceDirective({
    source: "local_router",
    mood: "feliz",
    caption: "Reproduciendo tema",
    intensity: 1.5,
    durationSecs: 0.1,
    action: { type: "play" },
  });
  const second = createPerformanceDirective({
    source: "unknown_source",
    mood: "",
    text: "Buenas noches",
    emoji: "😴",
    intensity: 0.1,
    durationSecs: 9.0,
    speakCadenceMs: 1234,
    llmAudit: { provider: "ollama" },
  });
  const explicit = createPerformanceDirective({
    id: "custom_dir_42",
    source: "spontaneous",
    caption: "Silencio",
  }, { voiceActive: true });

  assert.match(first.id, /^dir_\d+$/);
  assert.match(second.id, /^dir_\d+$/);
  assert.ok(Number(second.id.split("_")[1]) > Number(first.id.split("_")[1]));
  assert.equal(explicit.id, "custom_dir_42");

  assert.equal(first.source, "local_router");
  assert.equal(first.priority, 4);
  assert.equal(first.mood, "hype");
  assert.equal(first.inferredMood, false);
  assert.equal(first.gesture, "nod");
  assert.equal(first.inferredGesture, true);
  assert.equal(first.intensity, 1.0);
  assert.equal(first.durationSecs, 0.4);
  assert.equal(first.speakCadenceMs, estimateSpeakCadenceMs("Reproduciendo tema"));

  assert.equal(second.source, "llm");
  assert.equal(second.priority, 4);
  assert.equal(second.mood, "sleep");
  assert.equal(second.inferredMood, true);
  assert.equal(second.intensity, 0.3);
  assert.equal(second.durationSecs, 5.0);
  assert.equal(second.speakCadenceMs, 1234);
  assert.deepEqual(second.llmAudit, { provider: "ollama" });

  assert.equal(explicit.source, "spontaneous");
  assert.equal(explicit.priority, 2);
  assert.equal(explicit.speakCadenceMs, 0);
});

test("CompanionPipelineAuditor enforces ring buffer cap, links rig execution, and builds report", () => {
  const auditor = new CompanionPipelineAuditor({ maxEntries: 40 });

  for (let i = 1; i <= 45; i += 1) {
    const dir = createPerformanceDirective({ id: `d_${i}`, caption: `msg ${i}` });
    const status = i % 5 === 0 ? "dropped" : "accepted";
    auditor.recordDirective(dir, { status, reason: status === "dropped" ? "stale" : "" });
  }

  assert.equal(auditor.getEntries().length, 40);
  assert.equal(auditor.getEntries()[0].id, "d_6");
  assert.equal(auditor.getEntries().at(-1).id, "d_45");
  assert.equal(auditor.getEntries(3).length, 3);

  const updated = auditor.recordRigExecution("d_45", { appliedExpression: "Happy", appliedMotion: "Idle" });
  assert.ok(updated);
  assert.deepEqual(updated.rigExecution, { appliedExpression: "Happy", appliedMotion: "Idle" });
  assert.equal(auditor.recordRigExecution("missing_id", { ok: true }), null);

  auditor.setCapabilityProfile({ engine: "live2d", paramsDetected: 18 });
  assert.deepEqual(auditor.getCapabilityProfile(), { engine: "live2d", paramsDetected: 18 });

  const report = auditor.getReport();
  assert.equal(report.totalEntries, 40);
  assert.equal(report.counts.accepted, 32);
  assert.equal(report.counts.rejected, 8);
  assert.equal(report.counts.executed, 1);
  assert.equal(report.latestEntry.id, "d_45");
  assert.deepEqual(report.capabilityProfile, { engine: "live2d", paramsDetected: 18 });

  auditor.clear();
  assert.equal(auditor.getReport().totalEntries, 0);
  assert.equal(auditor.getReport().latestEntry, null);
  assert.equal(typeof getCompanionAuditReport(), "object");
});

test("CompanionPipelineAuditor deduplicates identical capability profiles and diagnostics refresh preserves profile DOM", async () => {
  const events = [];
  const origWindow = globalThis.window;
  const origDocument = globalThis.document;
  const origCustomEvent = globalThis.CustomEvent;
  const origLocalStorage = globalThis.localStorage;
  try {
    globalThis.localStorage = {
      getItem: () => null,
      setItem: () => {},
      removeItem: () => {},
    };
    globalThis.CustomEvent = class FakeCustomEvent {
      constructor(type, init = {}) {
        this.type = type;
        this.detail = init.detail;
      }
    };
    globalThis.window = {
      addEventListener: () => {},
      removeEventListener: () => {},
      dispatchEvent: (ev) => {
        events.push(ev.type);
        return true;
      },
    };
    const auditor = new CompanionPipelineAuditor({ maxEntries: 10 });
    const prof = { engine: "live2d", paramsDetected: 18, paramsTotal: 22, allExpressions: ["Blush"] };
    auditor.setCapabilityProfile(prof);
    auditor.setCapabilityProfile({ ...prof });
    assert.equal(events.filter((t) => t === "playzi-companion-audit-update").length, 1);

    auditor.setCapabilityProfile({ ...prof, activeToggles: ["Blush"] });
    assert.equal(events.filter((t) => t === "playzi-companion-audit-update").length, 2);

    let profileWrites = 0;
    let traceWrites = 0;
    let profileHtml = "";
    let traceHtml = "";
    const makeEl = (onWrite) => ({
      dataset: {},
      textContent: "",
      className: "",
      get innerHTML() {
        return onWrite.get();
      },
      set innerHTML(val) {
        onWrite.set(val);
      },
    });
    const profileSlot = makeEl({
      get: () => profileHtml,
      set: (v) => { profileWrites += 1; profileHtml = v; },
    });
    const traceSlot = makeEl({
      get: () => traceHtml,
      set: (v) => { traceWrites += 1; traceHtml = v; },
    });
    const els = new Map([
      ["companionAuditBody", makeEl({ get: () => "", set: () => {} })],
      ["companionAuditSummaryBadge", makeEl({ get: () => "", set: () => {} })],
      ["companionAuditProfileSlot", profileSlot],
      ["companionAuditTraceSlot", traceSlot],
    ]);
    globalThis.document = {
      activeElement: null,
      addEventListener: () => {},
      removeEventListener: () => {},
      querySelector: () => null,
      querySelectorAll: () => [],
      getElementById: (id) => els.get(id) || null,
    };

    const { refreshCompanionDiagnosticsDom } = await import("../static/js/companion/diagnostics_panel.js");

    const report1 = { capabilityProfile: prof, entries: [] };
    refreshCompanionDiagnosticsDom({ activePackId: "miku", packOverrides: {}, auditReport: report1 });
    assert.equal(profileWrites, 1);
    assert.equal(traceWrites, 1);

    // Same report: zero DOM rebuilds
    refreshCompanionDiagnosticsDom({ activePackId: "miku", packOverrides: {}, auditReport: report1 });
    assert.equal(profileWrites, 1);
    assert.equal(traceWrites, 1);

    // Trace-only update: profile buttons stay untouched
    const report2 = {
      capabilityProfile: prof,
      entries: [{ id: "d1", ts: 1000, directive: { mood: "dj", gesture: "nod", source: "llm" }, dispatch: { status: "accepted" } }],
    };
    refreshCompanionDiagnosticsDom({ activePackId: "miku", packOverrides: {}, auditReport: report2 });
    assert.equal(profileWrites, 1);
    assert.equal(traceWrites, 2);
  } finally {
    globalThis.window = origWindow;
    globalThis.document = origDocument;
    globalThis.CustomEvent = origCustomEvent;
    globalThis.localStorage = origLocalStorage;
  }
});
