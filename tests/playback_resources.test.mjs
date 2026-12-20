import assert from "node:assert/strict";
import { test } from "node:test";
import { chooseQuality, bufferSeconds, tuneBuffer } from "../static/js/player/resources.js";

test("Auto measures physical video pixels and respects fixed quality", () => {
  assert.equal(chooseQuality("auto", 722, 406), "480p");
  assert.equal(chooseQuality("auto", 1280, 720), "720p");
  assert.equal(chooseQuality("auto", 1920, 1080, 2), "2160p");
  assert.equal(chooseQuality("auto", 2560, 1440), "1440p");
  assert.equal(chooseQuality("auto", 0, 0), "1080p");
  assert.equal(chooseQuality("2160p", 480, 270), "2160p");
  assert.equal(chooseQuality("best", 480, 270), "best");
});

test("high resolution buffers stay bounded and grow on slow connections", () => {
  assert.equal(bufferSeconds(2160, 20e6, 80e6), 12);
  assert.equal(bufferSeconds(2160, 20e6, 21e6), 20);
  assert.equal(bufferSeconds(1080, 5e6, 8e6, 1), 24);
  assert.equal(bufferSeconds(480, 5e6, 3e6, 10), 40);
});

test("adaptive buffering is local to the active VHS source", () => {
  const vhs = { bandwidth: 30e6, playlistController_: { goalBufferLength: () => 60 } };
  const events = {};
  const player = {
    tech: () => ({vhs}), currentTime: () => 10, seeking: () => false,
    on: (key, fn) => events[key] = fn, one: (key, fn) => events[key] = fn,
    off: key => delete events[key],
  };
  const video = { height: 2160, tbr: 18000 };
  tuneBuffer(player, {video, item:{isLive: true}});
  assert.equal(vhs.playlistController_.goalBufferLength(), 60);
  tuneBuffer(player, {video});
  events.loadstart();
  assert.equal(vhs.playlistController_.goalBufferLength(), 12);
  vhs.bandwidth = 19e6;
  events.waiting();
  assert.equal(vhs.playlistController_.goalBufferLength(), 24);
  tuneBuffer(player, {video, item:{isLive: true}});
  assert.equal(events.waiting, undefined);
});
