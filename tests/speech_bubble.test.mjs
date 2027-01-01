import assert from "node:assert/strict";
import test from "node:test";

import { computeMouthBubbleLayout } from "../static/js/companion/speech_bubble.js";

test("computeMouthBubbleLayout prefers above-the-head placement when headroom exists", () => {
  const layout = computeMouthBubbleLayout({
    stageW: 360,
    stageH: 480,
    anchorX: 180,
    anchorY: 185,
    headTopY: 132,
    headHalfW: 50,
    bubbleW: 210,
    bubbleH: 68,
    safeTop: 44,
  });
  assert.equal(layout.side, "top");
  assert.ok(layout.top >= 44);
  assert.ok(layout.top + 68 <= 132);
  assert.equal(layout.tailY, layout.top + 68);
});

test("computeMouthBubbleLayout falls back to clear side on short wide stages", () => {
  const layout = computeMouthBubbleLayout({
    stageW: 520,
    stageH: 180,
    anchorX: 130,
    anchorY: 85,
    headTopY: 28,
    headHalfW: 40,
    bubbleW: 200,
    bubbleH: 68,
    safeTop: 8,
  });
  assert.equal(layout.side, "right");
  assert.ok(layout.left >= 180);
  assert.equal(layout.tailX, layout.left);
});

test("computeMouthBubbleLayout stays clamped above head on narrow stages", () => {
  const layout = computeMouthBubbleLayout({
    stageW: 220,
    stageH: 300,
    anchorX: 110,
    anchorY: 165,
    headTopY: 115,
    bubbleW: 190,
    bubbleH: 64,
    safeTop: 10,
  });
  assert.equal(layout.side, "top");
  assert.ok(layout.left >= 10);
  assert.ok(layout.top >= 10);
  assert.ok(layout.left + layout.width <= 210);
});

test("computeMouthBubbleLayout avoids overlapping headTopY when top room is tight and side space exists", () => {
  const layout = computeMouthBubbleLayout({
    stageW: 640,
    stageH: 480,
    anchorX: 320,
    anchorY: 160,
    headTopY: 112,
    headHalfW: 48,
    bubbleW: 210,
    bubbleH: 68,
    safeTop: 58,
  });
  assert.notEqual(layout.side, "top");
  assert.ok(layout.side === "left" || layout.side === "right");
});
test("compact floating stage keeps the reply below the eyes",()=>{
  const layout=computeMouthBubbleLayout({stageW:276,stageH:344,anchorX:138,anchorY:88,
    headTopY:35,headHalfW:34,bubbleW:156,bubbleH:48,safeTop:44});
  assert.equal(layout.side,"bottom");
  assert.ok(layout.top>=110);
  assert.ok(layout.top+48<344);
});

test("compact floating stage keeps tall replies below the eyes",()=>{
  const layout=computeMouthBubbleLayout({stageW:276,stageH:344,anchorX:138,anchorY:88,
    headTopY:35,headHalfW:34,bubbleW:200,bubbleH:180,safeTop:44});
  assert.equal(layout.side,"bottom");
  assert.ok(layout.top>=69);
  assert.ok(layout.top+180<=344);
});
