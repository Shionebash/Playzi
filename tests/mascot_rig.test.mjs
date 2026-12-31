// Run with node --test tests/mascot_rig.test.mjs (Node 24+).
import { test } from "node:test";
import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import { readFileSync } from "node:fs";

const hooks = registerHooks({
  resolve(specifier, context, next) {
    if (specifier === "./audio.js") {
      return { shortCircuit: true, url: "data:text/javascript,export function getMascotAudioLevels(){return {active:false,bass:0,mid:0}}" };
    }
    return next(specifier, context);
  },
});
const { drawRigLayerWithTransform, MascotRigController } = await import("../static/js/companion/rig/mascot_rig.js");
hooks.deregister();

test("crop offsets stay in the original coordinate system, including split transforms", () => {
  const calls = [];
  const img = {};
  const ctx = new Proxy({ drawImage: (_, ...args) => calls.push(args) }, { get: (obj, k) => obj[k] || (() => {}) });
  const config = { layers: { test: { crop: [20, 40, 80, 12, 768, 768] } } };
  drawRigLayerWithTransform(ctx, img, "test", 384, config);
  drawRigLayerWithTransform(ctx, img, "test", 768, {});
  config.transforms = { test: { rotation: 5, left: { x: 3 }, right: { y: -4 } } };
  drawRigLayerWithTransform(ctx, img, "test", 768, config);
  assert.deepEqual(calls, [[10, 20, 40, 6], [0, 0, 768, 768], [23, 40, 80, 12], [20, 36, 80, 12]]);
});

test("visible rigs share a cache, suspend offscreen and reload after idle eviction", async (t) => {
  const config = JSON.parse(readFileSync(new URL("../static/assets/mascot-rig/rig.json", import.meta.url)));
  const frames = new Map();
  let nextId = 0, loads = 0, timer, draws = 0;
  const doc = new EventTarget();
  const ctx = new Proxy({ drawImage() { draws++; } }, { get: (obj, k) => obj[k] || (() => {}) });
  const canvas = () => ({ isConnected: true, getContext: () => ctx, getBoundingClientRect: () => ({width: 240, height: 200}) });
  doc.createElement = canvas;
  const mocks = {
    document: doc, window: new EventTarget(), BroadcastChannel: undefined,
    Image: class { set src(value) { queueMicrotask(() => this.onload()); } },
    fetch: async () => { loads++; return { ok: true, json: async () => config }; },
    requestAnimationFrame: fn => { frames.set(++nextId, fn); return nextId; },
    cancelAnimationFrame: id => frames.delete(id),
    IntersectionObserver: class {
      constructor(callback) { this.show = isIntersecting => callback([{ isIntersecting }]); }
      observe() {}
      disconnect() {}
    },
    setTimeout: fn => (timer = fn),
    clearTimeout: () => { timer = null; },
  };
  for (const [key, value] of Object.entries(mocks)) {
    const original = Object.getOwnPropertyDescriptor(globalThis, key);
    Object.defineProperty(globalThis, key, { configurable: true, value });
    t.after(() => original ? Object.defineProperty(globalThis, key, original) : delete globalThis[key]);
  }
  const flush = () => new Promise(resolve => setImmediate(resolve));
  const make = () => new MascotRigController(canvas(), () => ({ mood: "dj", isPlaying: true }));
  const a = make(), b = make();
  a.start();
  b.start();
  assert.equal(loads, 0);
  a._intersection.show(true);
  a._intersection.show(false);
  a._intersection.show(true);
  b._intersection.show(true);
  await flush();
  assert.equal(loads, 1);
  assert.equal(frames.size, 2);
  assert.ok(draws > 0);
  a.stop();
  assert.equal(frames.size, 1);
  assert.equal(timer, null);
  doc.hidden = true;
  doc.dispatchEvent(new Event("visibilitychange"));
  assert.equal(frames.size, 0);
  assert.equal(b.canvas.width, 1);
  assert.equal(timer, null, "hidden rigs release immediately");
  doc.hidden = false;
  doc.dispatchEvent(new Event("visibilitychange"));
  await flush();
  assert.equal(loads, 2);
  assert.equal(frames.size, 1);
  b.stop();
  assert.equal(typeof timer, "function");
  timer();
  b.stop();
  assert.equal(frames.size, 0);
});

test("MascotRigController adjustView clamps zoom and pan and resets cleanly", () => {
  const ctx = new Proxy({}, { get: (obj, k) => obj[k] || (() => {}) });
  const canvas = { isConnected: true, getContext: () => ctx };
  const rig = new MascotRigController(canvas, () => ({ mood: "dj", isPlaying: false }), {
    cropMode: "full",
    viewScope: "hub",
  });
  assert.deepEqual(rig.getView(), { zoom: 1, x: 0, y: 0, cropMode: "full", defaultZoom: 1 });
  rig.adjustView({ zoom: 9, dx: 5, dy: -5 });
  assert.deepEqual(rig.getView(), { zoom: 3.5, x: 0.9, y: -0.9, cropMode: "full", defaultZoom: 1 });
  rig.adjustView({ zoomDelta: -4 });
  assert.equal(rig.getView().zoom, 0.5);
  rig.adjustView({ reset: true });
  assert.deepEqual(rig.getView(), { zoom: 1, x: 0, y: 0, cropMode: "full", defaultZoom: 1 });
});
