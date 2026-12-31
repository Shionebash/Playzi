import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import { resolvePlayback, createAudioRecoveryTracker } from "../static/js/player/playback_state.js";

const videoJs = (time, paused) => ({
  paused: () => paused, duration: () => Infinity, currentTime: () => time,
});
const absent = () => null;

test("audio wins over paused video and the control target matches the position", () => {
  const player = { audioVjs: videoJs(88, false), vjs: videoJs(4, true) };
  const result = resolvePlayback(null, player, absent, absent);
  assert.equal(result.media, player.audioVjs);
  assert.deepEqual(result.position, { currentTime: 88, duration: null, paused: false, playbackRate: 1 });
});

test("libmpv takes precedence and invalid native values never reach the UI", () => {
  const native = { currentTime: Infinity, duration: NaN, playbackRate: -1, paused: true };
  const result = resolvePlayback(native, { audioVjs: videoJs(88, false) }, absent, absent);
  assert.equal(result.media, null);
  assert.deepEqual(result.position, { currentTime: 0, duration: null, paused: true, playbackRate: 1 });
});

test("recovery resolves the replacement tech and falls back through audio, video.js and HTML video", () => {
  const audio = { currentTime: 8, duration: 12, paused: false };
  const video = { ...audio, currentTime: 10 };
  const player = { audioVjs: { isDisposed: () => true }, vjs: videoJs(2, true) };
  const read = () => resolvePlayback(null, player, () => audio, () => video);
  assert.equal(read().media, audio);
  player.audioVjs = videoJs(9, false);
  assert.equal(read().position.currentTime, 9);
  player.audioVjs.duration = () => { throw Error("detached"); };
  assert.equal(resolvePlayback(null, player, absent, () => video).media, player.vjs);
  player.vjs = null;
  assert.equal(resolvePlayback(null, player, absent, () => video).media, video);
  assert.equal(resolvePlayback(null, player, absent, absent).position.paused, true);
});

test("a second audio refresh requires 15 seconds of stable progress in the same load", () => {
  const track = createAudioRecoveryTracker();
  const player = { current: {url: "a"}, _autoRecoverKey: "audio|a", _loadingId: 1 };
  for (let t = 0; t < 14; t++) track(player, t, t * 1000);
  track(player, 80, 14000);
  track(player, 81, 15000);
  assert.equal(player._autoRecoverKey, "audio|a");
  for (let t = 0; t < 14; t++) track(player, 82 + t, 30000 + t * 1000);
  player._loadingId++;
  for (let t = 0; t < 15; t++) track(player, 96 + t, 44000 + t * 1000);
  assert.equal(player._autoRecoverKey, "audio|a");
  track(player, 111, 59000);
  assert.equal(player._autoRecoverKey, "");
});

test("100 unchanged mini ticks write title, artist and progress only once each", () => {
  const src = readFileSync(new URL("../static/js/player/watch_ui.js", import.meta.url), "utf8");
  const code = src.match(/export (function _updateMiniPlayer\(\) \{[\s\S]*?\n\})/)[1];
  let writes = 0;
  const counted = () => new Proxy({}, { set(obj, key, value) {
    writes++;
    obj[key] = value;
    return true;
  } });
  const nodes = { miniTitle: counted(), miniArtist: counted(), miniProgFill: { style: counted() } };
  const item = { title: "A", channel: "B" };
  const pos = { currentTime: 5, duration: 20, paused: true };
  const update = runInNewContext("(" + code + ")", {
    state: { player: { current: item } }, document: { getElementById: id => nodes[id] },
    _resolveMiniPlaybackState: () => pos, _partyIsGuest: () => false, updateMascotWidgets() {},
  });
  for (let i = 0; i < 100; i++) update();
  assert.equal(writes, 3);
  item.title = "C";
  pos.currentTime = 10;
  update();
  assert.equal(writes, 5);
  assert.equal(nodes.miniProgFill.style.width, "50%");
});
