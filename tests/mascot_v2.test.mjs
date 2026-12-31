// Run with node --test tests/mascot_v2.test.mjs (Node 24+).
import test from "node:test";
import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import { readFileSync } from "node:fs";

import {
  MascotReactionScheduler,
  normalizeMascotAudioInput,
} from "../static/js/companion/rig/mascot_reactions.js";

test("reaction scheduler enforces cooldown, custom expressions and disabled mode", () => {
  let clock = 1000;
  const sched = new MascotReactionScheduler({
    cooldownMs: 1500,
    now: () => clock,
    expressions: {
      favorite: { mood: "party", emoji: "💖", caption: "Top track!", durationSecs: 2.0 },
    },
  });

  const play = sched.trigger("play");
  assert.ok(play);
  assert.equal(play.eventType, "play");

  // Rapid duplicate play within cooldown must be suppressed
  clock += 200;
  assert.equal(sched.trigger("play"), null);

  // Higher-priority favorite can override after the 250ms floor
  clock += 200;
  const fav = sched.trigger("favorite");
  assert.ok(fav);
  assert.equal(fav.emoji, "💖");
  assert.equal(fav.mood, "party");
  assert.equal(fav.caption, "Top track!");

  // Lower-priority pause cannot override active higher-priority reaction during cooldown
  clock += 300;
  assert.equal(sched.trigger("pause"), null);

  // After cooldown & duration, track_change and queue_end trigger cleanly
  clock += 2500;
  assert.equal(sched.getActive(), null);
  assert.ok(sched.trigger("track_change"));
  clock += 2000;
  assert.ok(sched.trigger("queue_end"));

  // Disabled mode suppresses everything
  sched.configure({ enabled: false });
  clock += 5000;
  assert.equal(sched.trigger("favorite"), null);
});

test("audio level normalizer degrades cleanly across bands, energy and idle", () => {
  const bands = normalizeMascotAudioInput({ bass: 0.8, mid: 0.5, high: 0.2, active: true, mode: "bands" });
  assert.equal(bands.mode, "bands");
  assert.equal(bands.active, true);
  assert.ok(bands.energy > 0.5);

  const energy = normalizeMascotAudioInput({ energy: 0.6, active: true, mode: "energy" });
  assert.equal(energy.mode, "energy");
  assert.equal(energy.bass, 0);
  assert.equal(energy.mid, 0);
  assert.equal(energy.energy, 0.6);

  // Explicit idle from native engine must NOT synthesize fake beats
  const idle = normalizeMascotAudioInput({ active: false, mode: "idle" }, { isPlaying: true });
  assert.equal(idle.mode, "idle");
  assert.equal(idle.active, false);
  assert.equal(idle.energy, 0);

  // Unattached Web Audio fallback while playing uses gentle energy mode
  const fallback = normalizeMascotAudioInput(null, { isPlaying: true, time: 1.0 });
  assert.equal(fallback.mode, "energy");
  assert.equal(fallback.active, true);
});

test("rig supports accessibility caps, pack fallback and 10x open/close P1 cleanup", async (t) => {
  const config = JSON.parse(readFileSync(new URL("../static/assets/mascot-rig/rig.json", import.meta.url)));
  const hooks = registerHooks({
    resolve(specifier, context, next) {
      if (specifier === "./audio.js") {
        return {
          shortCircuit: true,
          url: "data:text/javascript,export function getMascotAudioLevels(){return {active:false,mode:'idle',bass:0,mid:0,high:0,energy:0}}",
        };
      }
      return next(specifier, context);
    },
  });
  const {
    MascotRigController,
    releaseMascotRigNow,
    setActiveMascotPack,
    setMascotAccessibility,
    getMascotAccessibility,
  } = await import("../static/js/companion/rig/mascot_rig.js");
  hooks.deregister();

  const frames = new Map();
  let nextId = 0;
  let timer = null;
  const fetchedUrls = [];
  const doc = new EventTarget();
  doc.hidden = false;
  const ctx = new Proxy({ drawImage() {} }, { get: (obj, k) => obj[k] || (() => {}) });
  const canvas = () => ({ isConnected: true, width: 240, height: 200, getContext: () => ctx, getBoundingClientRect: () => ({ width: 240, height: 200 }) });
  doc.createElement = canvas;

  const mocks = {
    document: doc,
    window: Object.assign(new EventTarget(), { matchMedia: () => ({ matches: false }) }),
    BroadcastChannel: undefined,
    Image: class { set src(_) { queueMicrotask(() => this.onload()); } },
    fetch: async (url) => {
      fetchedUrls.push(String(url));
      if (String(url).includes("broken-pack")) {
        return { ok: false, status: 404 };
      }
      return { ok: true, json: async () => config };
    },
    requestAnimationFrame: (fn) => { frames.set(++nextId, fn); return nextId; },
    cancelAnimationFrame: (id) => frames.delete(id),
    IntersectionObserver: class {
      constructor(cb) { this.show = (isIntersecting) => cb([{ isIntersecting }]); }
      observe() {}
      disconnect() {}
    },
    setTimeout: (fn) => (timer = fn),
    clearTimeout: () => { timer = null; },
  };
  for (const [key, value] of Object.entries(mocks)) {
    const original = Object.getOwnPropertyDescriptor(globalThis, key);
    Object.defineProperty(globalThis, key, { configurable: true, value });
    t.after(() => (original ? Object.defineProperty(globalThis, key, original) : delete globalThis[key]));
  }

  const flush = () => new Promise((r) => setImmediate(r));

  setMascotAccessibility({ reducedMotion: true, maxFps: 15 });
  assert.deepEqual(getMascotAccessibility(), { reducedMotion: true, maxFps: 15 });

  // Broken custom pack must fall back cleanly to default rig
  setActiveMascotPack("broken-pack", "http://playzi-companion.localhost/broken-pack/");
  const rig0 = new MascotRigController(canvas(), () => ({ mood: "dj", isPlaying: true }));
  rig0.start();
  rig0._intersection.show(true);
  await flush();
  assert.ok(fetchedUrls.some((u) => u.includes("broken-pack")));
  assert.ok(fetchedUrls.some((u) => u.includes("mascot-rig/rig.json")));
  assert.equal(Math.round(rig0._frameMs), Math.round(1000 / 15));
  rig0.stop();
  releaseMascotRigNow();
  assert.equal(frames.size, 0);
  assert.equal(timer, null);

  // 10x open/close cycle must leave zero active frames or dangling eviction timers
  for (let i = 0; i < 10; i++) {
    const c = canvas();
    const rig = new MascotRigController(c, () => ({ mood: "hype", isPlaying: true }));
    rig.start();
    rig._intersection.show(true);
    await flush();
    assert.equal(frames.size, 1);
    rig.stop();
    assert.equal(c.width, 1);
    assert.equal(frames.size, 0);
  }
  assert.ok(timer !== null);
  releaseMascotRigNow();
  assert.equal(timer, null);
});
