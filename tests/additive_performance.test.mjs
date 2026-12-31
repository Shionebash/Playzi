import test from "node:test";
import assert from "node:assert/strict";
import {
  ADDITIVE_CHANNELS,
  MAX_SLEW_PER_SEC,
  createAdditivePerformanceRunner,
  getMicroActingVariants,
} from "../static/js/companion/rig/additive_performance.js";

test("all micro-acting tracks guarantee zero-start and zero-end", () => {
  const kinds = [
    "awkward",
    "scared",
    "flustered",
    "nervous_hype",
    "deadpan",
    "starstruck",
    "melancholic",
    "smug",
  ];
  for (const kind of kinds) {
    const variants = getMicroActingVariants(kind);
    assert.ok(variants.length >= 2, `${kind} should provide >=2 anti-fatigue variants`);
    for (const v of variants) {
      for (const [ch, kf] of Object.entries(v.tracks)) {
        assert.ok(ADDITIVE_CHANNELS.includes(ch), `unknown channel ${ch}`);
        assert.equal(kf[0].t, 0, `${v.id}.${ch} start t must be 0`);
        assert.equal(kf[0].v, 0, `${v.id}.${ch} start v must be 0`);
        assert.equal(kf[kf.length - 1].t, 1, `${v.id}.${ch} end t must be 1`);
        assert.equal(kf[kf.length - 1].v, 0, `${v.id}.${ch} end v must be 0`);
      }
    }
  }
});

test("anti-fatigue picker avoids repeating the same variant consecutively", () => {
  const runner = createAdditivePerformanceRunner();
  const first = runner.trigger("awkward", { seed: 0, durationSecs: 1.5 });
  const second = runner.trigger("awkward", { seed: 0, durationSecs: 1.5 });
  assert.ok(first && second);
  assert.notEqual(first, second);
});

test("slew-rate ceiling prevents discontinuous jumps on interruption", () => {
  const runner = createAdditivePerformanceRunner();
  runner.trigger("scared", { durationSecs: 2.0, intensity: 1.0, seed: 0 });
  let prev = { ...runner.step(0.016) };
  for (let i = 0; i < 15; i++) {
    const cur = runner.step(0.016);
    for (const ch of ADDITIVE_CHANNELS) {
      const diff = Math.abs(cur[ch] - prev[ch]);
      assert.ok(
        diff <= MAX_SLEW_PER_SEC[ch] * 0.016 + 1e-6,
        `${ch} exceeded slew ceiling: ${diff}`,
      );
    }
    prev = { ...cur };
  }
  // Interrupt mid-track with an opposite motion.
  runner.trigger("smug", { durationSecs: 2.0, intensity: 1.0, seed: 0 });
  const afterInterrupt = runner.step(0.016);
  for (const ch of ADDITIVE_CHANNELS) {
    const diff = Math.abs(afterInterrupt[ch] - prev[ch]);
    assert.ok(
      diff <= MAX_SLEW_PER_SEC[ch] * 0.016 + 1e-6,
      `${ch} jumped on interruption: ${diff}`,
    );
  }
});

test("beatScale stretches duration and settles cleanly back to zero", () => {
  const runner = createAdditivePerformanceRunner();
  runner.trigger("deadpan", { durationSecs: 1.0, beatScale: 1.8 });
  assert.equal(runner.isActive(), true);
  // Advance past stretched duration + slew settle time
  let out = null;
  for (let i = 0; i < 120; i++) {
    out = runner.step(0.05);
  }
  assert.equal(runner.isActive(), false);
  for (const ch of ADDITIVE_CHANNELS) {
    assert.equal(out[ch], 0, `${ch} should settle to 0`);
  }
});
