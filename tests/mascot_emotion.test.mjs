// Run with node --test tests/mascot_emotion.test.mjs (Node 24+).
import test from "node:test";
import assert from "node:assert/strict";

import {
  MascotEmotionEngine,
  PERSONALITY_PRESETS,
  normalizePersonalityPreset,
  stepSpring,
} from "../static/js/companion/rig/mascot_emotion.js";
import { SESSION_REACTION_DEFAULTS } from "../static/js/companion/rig/mascot_reactions.js";

function runSteps(engine, seconds, input, dt = 0.1) {
  const n = Math.ceil(seconds / dt);
  let out = null;
  for (let i = 0; i < n; i++) {
    out = engine.step(dt, input);
  }
  return out;
}

function assertAllFinite(out) {
  for (const [k, v] of Object.entries(out)) {
    if (typeof v === "number") {
      assert.ok(Number.isFinite(v), `Field ${k} must be finite, got ${v}`);
    }
  }
}

test("personality presets support all 5 valid ids and fall back to auto", () => {
  for (const id of ["auto", "dj", "chill", "playful", "focus"]) {
    assert.ok(PERSONALITY_PRESETS[id], `Missing preset ${id}`);
    assert.equal(normalizePersonalityPreset(id), id);
    assert.equal(normalizePersonalityPreset(`  ${id.toUpperCase()} `), id);
  }
  assert.equal(normalizePersonalityPreset("unknown"), "auto");
  assert.equal(normalizePersonalityPreset(""), "auto");
  assert.equal(normalizePersonalityPreset(null), "auto");
  assert.equal(normalizePersonalityPreset(undefined), "auto");
  assert.equal(normalizePersonalityPreset(42), "auto");

  const dj = runSteps(new MascotEmotionEngine(), 6, { preset: "dj", mood: "dj", isPlaying: true, energy: 0.6 });
  const chill = runSteps(new MascotEmotionEngine(), 6, { preset: "chill", mood: "dj", isPlaying: true, energy: 0.6 });
  const playful = runSteps(new MascotEmotionEngine(), 6, { preset: "playful", mood: "dj", isPlaying: true, energy: 0.6 });
  const focus = runSteps(new MascotEmotionEngine(), 6, { preset: "focus", mood: "dj", isPlaying: true, energy: 0.6 });

  assert.ok(dj.energyBias > chill.energyBias, "dj energyBias should exceed chill");
  assert.ok(playful.smile > focus.smile, "playful smile should exceed focus");
  assert.ok(focus.focus > playful.focus, "focus focus should exceed playful");
  assert.ok(dj.headAmp > focus.headAmp, "dj headAmp should exceed focus");
});

test("dual-EMA audio dynamics detect drop boost and calm bridge", () => {
  const engine = new MascotEmotionEngine();
  // Quiet verse baseline
  runSteps(engine, 12, { mood: "hype", isPlaying: true, energy: 0.2 }, 0.1);
  // Sudden drop spike
  const dropOut = runSteps(engine, 3, { mood: "hype", isPlaying: true, energy: 0.95 }, 0.1);
  assert.ok(dropOut.dropBoost > 0.2, `Expected dropBoost > 0.2, got ${dropOut.dropBoost}`);

  // High loud chorus for slow EMA buildup
  runSteps(engine, 25, { mood: "hype", isPlaying: true, energy: 0.85 }, 0.1);
  // Sudden calm bridge
  const bridgeOut = runSteps(engine, 4, { mood: "hype", isPlaying: true, energy: 0.1 }, 0.1);
  assert.ok(bridgeOut.calmBridge > 0.2, `Expected calmBridge > 0.2, got ${bridgeOut.calmBridge}`);
});

test("skipStreak >= 3 causes curious tilt, asymmetric brow, and valence dip", () => {
  const base = runSteps(new MascotEmotionEngine(), 6, {
    mood: "dj",
    isPlaying: true,
    behavior: { skipStreak: 0, audioOnly: true, hourOfDay: 14, sessionMinutes: 10 },
  });
  const skipped = runSteps(new MascotEmotionEngine(), 6, {
    mood: "dj",
    isPlaying: true,
    behavior: { skipStreak: 4, audioOnly: true, hourOfDay: 14, sessionMinutes: 10 },
  });

  assert.ok(skipped.tiltZ > base.tiltZ + 2, `Expected curious tiltZ increase: ${skipped.tiltZ} vs ${base.tiltZ}`);
  assert.ok(skipped.browLY > skipped.browRY + 0.15, `Expected asymmetric brow lift: L=${skipped.browLY} R=${skipped.browRY}`);
  assert.ok(skipped.valence < base.valence, `Expected slight valence dip: ${skipped.valence} vs ${base.valence}`);
});

test("favoriteBoost and replayCount raise affinity, smile, and cheek blush", () => {
  const base = runSteps(new MascotEmotionEngine(), 8, {
    mood: "dj",
    isPlaying: true,
    behavior: { favoriteBoost: 0, replayCount: 0, audioOnly: true, hourOfDay: 15, sessionMinutes: 15 },
  });
  const loved = runSteps(new MascotEmotionEngine(), 8, {
    mood: "dj",
    isPlaying: true,
    behavior: { favoriteBoost: 0.9, replayCount: 3, audioOnly: true, hourOfDay: 15, sessionMinutes: 15 },
  });

  assert.ok(loved.affinity > base.affinity + 0.25);
  assert.ok(loved.smile > base.smile + 0.1);
  assert.ok(loved.cheek > base.cheek + 0.1);
});

test("discreet video mode reduces headAmp vs audio-only mode", () => {
  const audioOnly = runSteps(new MascotEmotionEngine(), 5, {
    mood: "hype",
    isPlaying: true,
    behavior: { audioOnly: true, hourOfDay: 16, sessionMinutes: 10 },
  });
  const videoMode = runSteps(new MascotEmotionEngine(), 5, {
    mood: "hype",
    isPlaying: true,
    behavior: { audioOnly: false, hourOfDay: 16, sessionMinutes: 10 },
  });

  assert.ok(videoMode.headAmp < audioOnly.headAmp * 0.75, `Expected discreet headAmp: ${videoMode.headAmp} vs ${audioOnly.headAmp}`);
});

test("night fatigue gently lowers eyeOpen and breathRate", () => {
  const daytime = runSteps(new MascotEmotionEngine(), 6, {
    mood: "dj",
    isPlaying: true,
    behavior: { hourOfDay: 14, sessionMinutes: 60, audioOnly: true },
  });
  const night = runSteps(new MascotEmotionEngine(), 6, {
    mood: "dj",
    isPlaying: true,
    behavior: { hourOfDay: 1, sessionMinutes: 60, audioOnly: true },
  });

  assert.ok(night.eyeOpen < daytime.eyeOpen - 0.08, `Expected lower eyeOpen: ${night.eyeOpen} vs ${daytime.eyeOpen}`);
  assert.ok(night.breathRate < daytime.breathRate - 0.08, `Expected lower breathRate: ${night.breathRate} vs ${daytime.breathRate}`);
});

test("assistantState listening, thinking, speaking drive focus, tilt, and assistantLip", () => {
  const idle = runSteps(new MascotEmotionEngine(), 4, {
    mood: "dj",
    isPlaying: false,
    behavior: { assistantState: "idle" },
  });
  assert.equal(idle.assistantLip, 0);

  const listening = runSteps(new MascotEmotionEngine(), 4, {
    mood: "dj",
    isPlaying: false,
    behavior: { assistantState: "listening" },
  });
  assert.ok(listening.focus > idle.focus + 0.15);
  assert.equal(listening.assistantLip, 0);

  const thinking = runSteps(new MascotEmotionEngine(), 4, {
    mood: "dj",
    isPlaying: false,
    behavior: { assistantState: "thinking" },
  });
  assert.ok(thinking.tiltZ > idle.tiltZ + 2);
  assert.ok(thinking.saccadeX > 0.25);

  const speakEngine = new MascotEmotionEngine();
  let sawLip = false;
  for (let i = 0; i < 30; i++) {
    const out = speakEngine.step(0.05, {
      mood: "dj",
      isPlaying: false,
      behavior: { assistantState: "speaking" },
    });
    assert.ok(out.assistantLip >= 0 && out.assistantLip <= 0.75);
    if (out.assistantLip > 0.1) sawLip = true;
  }
  assert.ok(sawLip, "Expected assistantLip > 0 during speaking state");
});

test("step reuses output object, stays finite on extreme inputs, and stepSpring converges", () => {
  const engine = new MascotEmotionEngine();
  const firstRef = engine.step(0.016, {});
  const secondRef = engine.step(NaN, { energy: NaN, mood: "nonexistent", preset: "bogus", behavior: { skipStreak: -5, favoriteBoost: 99, hourOfDay: -999, sessionMinutes: Infinity } });
  assert.equal(secondRef, firstRef, "step() must reuse and return the same pre-allocated object");
  assertAllFinite(secondRef);

  const idleRef = runSteps(engine, 6, { isPlaying: false, pointerActive: false, behavior: { assistantState: "idle" } }, 0.25);
  assert.equal(idleRef, firstRef);
  assert.equal(idleRef.idleDeepThrottle, true);

  const sp = { value: 0, vel: 0 };
  for (let i = 0; i < 120; i++) stepSpring(sp, 10, 65, 10, 1 / 60);
  assert.ok(Math.abs(sp.value - 10) < 0.2, `Expected spring convergence near 10, got ${sp.value}`);
});

test("SESSION_REACTION_DEFAULTS includes new Track 2 reaction keys without breaking existing ones", () => {
  for (const key of ["play", "pause", "favorite", "track_change", "queue_end", "party_reaction", "click", "skip_streak", "replay", "mode_switch", "radio_start", "assistant_reply"]) {
    assert.ok(SESSION_REACTION_DEFAULTS[key], `Missing reaction key ${key}`);
  }
});
