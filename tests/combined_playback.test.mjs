import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";

test("66 ms audio ticks do not starve the 70 ms lyric swap or restore stale text", () => {
  const src = readFileSync(new URL("../static/js/companion.js", import.meta.url), "utf8");
  const overlay = src.match(/function _renderOverlay\(\) \{[\s\S]*?\n\}/)[0];
  let pending = new Map(), seq = 0;
  const lyricMain = { textContent: "old", classList: { remove() {}, add() {} } };
  const ctx = {
    _state: { mascot: { hasSyncedLyric: true, lyricText: "new" } },
    lyricMain, lyricSub: null, compRoot: null, playBtn: null, statusLabel: null,
    _speechVisible: false, speechPopup: { hidden: true }, speechText: { textContent: "new" },
    _lyricSwapTimer: null, _pendingLyric: null, _isReducedMotion: () => false,
    _syncDockHeightVar() {},
    setTimeout(fn, delay) { assert.equal(delay, 70); pending.set(++seq, fn); return seq; },
    clearTimeout(id) { pending.delete(id); },
  };
  runInNewContext(overlay, ctx);
  ctx._renderOverlay();
  ctx._renderOverlay();
  assert.equal(seq, 1);
  pending.get(1)();
  pending.clear();
  assert.equal(lyricMain.textContent, "new");
  ctx._state.mascot.lyricText = "stale";
  ctx._renderOverlay();
  ctx._state.mascot.lyricText = "new";
  ctx._renderOverlay();
  assert.equal(pending.size, 0);
});

test("floating sync sends dynamic fields each tick and refreshes preferences on demand", () => {
  const src = readFileSync(new URL("../static/js/companion/mascot.js", import.meta.url), "utf8");
  const packets = [];
  let now = 2000;
  const ctx = {
    Date: { now: () => now },
    _companionChannel: { postMessage: p => packets.push(p) },
    _companionSuspended: false, _lastDirective: null,
    state: { player: {}, companion: { settings: {} } },
    document: { documentElement: { dataset: {} } },
    companionPackBaseUrl: () => "fixture",
    resolveMascotState: () => ({ isPlaying: true, behavior: { audioOnly: true }, lyricText: String(now) }),
    getMascotAudioLevels: () => ({ energy: now }),
    _getChatSyncSnapshot: opts => { assert.equal(opts.includeMessages, false); return {}; },
  };
  runInNewContext(src.slice(src.indexOf("let _lastFullSyncAt"), src.indexOf("function _startCompanionPump")), ctx);
  ctx._pushCompanionStateNow();
  for (let n = 0; n < 16; n++) { now += 66; ctx._pushCompanionStateNow(true); }
  ctx._pushCompanionStateNow();
  assert.equal(packets.length, 18);
  assert.equal(packets.filter(p => p.pack).length, 3);
  assert.equal(packets[1].mascot.lyricText, "2066");
  assert.equal(packets[1].audio.energy, 2066);
  assert.equal(packets.at(-1).assistant.audioOnly, true);
});
