import test from "node:test";
import assert from "node:assert/strict";
import { registerHooks } from "node:module";

test("audio ticks only update the overlay when the displayed text changes", async t => {
  const elements = new Map();
  let listener, writes = 0;
  const hooks = registerHooks({
    resolve(name, context, next) {
      if (name !== "./player/mascot_rig.js") return next(name, context);
      const stub = "export class MascotRigController { start(){} stop(){} setAudioLevelsProvider(){} triggerReaction(){} } export function releaseMascotRigNow(){} export function setActiveMascotPack(){} export function setMascotAccessibility(){}";
      return { shortCircuit: true, url: "data:text/javascript," + encodeURIComponent(stub) };
    },
  });
  t.after(() => hooks.deregister());
  const mocks = {
    window: new EventTarget(),
    document: { getElementById(id) {
      if (!elements.has(id)) {
        elements.set(id, {
          addEventListener() {},
          get textContent() { return this.value; },
          set textContent(v) { writes++; this.value = v; },
        });
      }
      return elements.get(id);
    } },
    BroadcastChannel: class {
      postMessage() {}
      close() { closed = true; }
      set onmessage(fn) { listener = fn; }
    },
    setInterval() { return 42; },
    clearInterval(id) { if (id === 42) cleared = true; },
  };
  let closed = false, cleared = false;
  for (const [key, value] of Object.entries(mocks)) {
    const old = Object.getOwnPropertyDescriptor(globalThis, key);
    Object.defineProperty(globalThis, key, { configurable: true, value });
    t.after(() => old ? Object.defineProperty(globalThis, key, old) : delete globalThis[key]);
  }
  await import("../static/js/companion.js");
  const push = msg => listener({ data: { type: "companion-sync", ...msg } });
  push({ track: { title: "Canción", channel: "Artista" }, mascot: { isPlaying: true } });
  const baseline = writes;
  for (let i = 0; i < 100; i++) push({ audio: { bass: i / 100 } });
  assert.equal(writes, baseline);
  assert.equal(elements.get("compLyricMain").textContent, "Canción");
  push({ mascot: { hasSyncedLyric: true, lyricText: "Hoy", nextLyricText: "Mañana" } });
  assert.equal(elements.get("compLyricMain").textContent, "Hoy");
  assert.equal(elements.get("compLyricSub").textContent, "Mañana");
  push({ mascot: { reactionEmoji: "🎵", caption: "Hola", isPlaying: false } });
  assert.equal(elements.get("compLyricMain").textContent, "🎵 Hola");
  assert.equal(elements.get("compPlay").textContent, "▶");
  listener({ data: { type: "companion-suspend", suspended: true } });
  listener({ data: { type: "companion-suspend", suspended: false } });
  globalThis.window.dispatchEvent(new Event("beforeunload"));
  assert.equal(cleared, true);
  assert.equal(closed, true);
});
