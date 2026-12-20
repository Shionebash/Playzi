import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";

const source = name => readFileSync(new URL("../static/js/" + name, import.meta.url), "utf8");

test("tray hibernation requires an idle player and a hide generation", async () => {
  const events = source("events.js");
  const calls = [];
  const state = { player: {} };
  const listen = (_, handler) => handler;
  const window = { __TAURI__: { core: { invoke: async (_, data) => calls.push(data.generation) } } };
  const handler = runInNewContext(events.slice(events.indexOf('listen("tray-visibility-changed"'),
    events.indexOf('await listen("queue-session-state"')), { listen, state, window, handleTrayVisibilityChange() {}, _syncAmbientState() {}, updateMascotWidgets() {} });
  const hide = () => handler({ payload: { hidden: true, generation: 7 } });
  for (const player of [{current: {paused: true}}, {current: {url: "song"}}, {loading: true}, {pipMode: true}]) {
    state.player = player;
    await hide();
  }
  state.player = {};
  await handler({ payload: { hidden: false } });
  await hide();
  assert.deepEqual(calls, [7]);
});

test("restoring during automatic audio mode waits for the current load", async () => {
  const engine = source("player/engine.js");
  const state = { view: "watch", config: {autoAudioOnlyInTray: true}, player: {current: {}} };
  let timer, finish;
  const loads = [];
  const handle = runInNewContext(engine.slice(engine.indexOf("let _trayAudioOnlyTimer"),
    engine.indexOf("const _sessionWatchedIds")).replaceAll("export ", "") + "handleTrayVisibilityChange", {
    state, isLibmpvActive: () => false, document: {body: {}}, setTimeout(fn) { timer = fn; return 1; }, clearTimeout() {},
    _currentPlaybackPosition: () => ({currentTime: 27}),
    loadWebPlayerItem(_, opts) {
      loads.push([state.player.audioOnly, opts.resumeTime]);
      return new Promise(resolve => { finish = resolve; });
    },
  });
  handle(true);
  timer();
  handle(false);
  assert.deepEqual(loads, [[true, 27]]);
  finish();
  await new Promise(setImmediate);
  assert.deepEqual(loads, [[true, 27], [false, 27]]);
  finish();
});
