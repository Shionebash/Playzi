import test from "node:test";
import assert from "node:assert/strict";
import {createSceneTracker, sceneReactionTimely, sceneStillCurrent} from "../static/js/companion/scene_tracker.js";

const red = [255,0,0,255], blue = [0,0,255,255];
test("scene sampling ignores compression noise and bounds model calls", () => {
  const s = createSceneTracker();
  assert.ok(s.submit(1, red, 0));
  assert.equal(s.submit(1, blue, 5000), null);
  assert.equal(s.submit(1, [245,10,5,255], 10000), null);
  assert.ok(s.submit(1, blue, 10000));
  s.fail(1, 11000);
  assert.equal(s.submit(1, red, 30000), null);
  assert.ok(s.submit(1, blue, 56000));
});

test("scene context is scoped to a video and repeated poses are suppressed", () => {
  const s = createSceneTracker();
  const pose = {reply:"un dragón", gesture:"surprised", complexEmotion:"scared"};
  s.submit(1, red, 0);
  assert.ok(s.accept(1, pose, 400));
  assert.match(s.submit(1, blue, 11000), /dragón/);
  assert.equal(s.accept(1, pose, 12000), false);
  assert.equal(s.submit(2, red, 13000), null);
  assert.doesNotMatch(s.submit(2, red, 22000), /dragón/);
  assert.equal(s.accept(1, pose, 23000), false);
  assert.equal(s.accept(2, {...pose, action:"play"}, 24000), false);
  assert.ok(s.accept(2, pose, 25000));
});

test("stale, nonfinite and seeked observations cannot drive gestures", () => {
  assert.ok(sceneStillCurrent(10, 12, 2000));
  for (const pos of [NaN, Infinity, 8, 30]) assert.equal(sceneStillCurrent(10, pos, 2000), false);
  assert.equal(sceneStillCurrent(10, 17, 9200), false);
});

test("local inference responds to cuts, moderate motion and slow changes at different rates", () => {
  for (const [difference, delay] of [[50,2000],[20,4000],[10,8000]]) {
    const s = createSceneTracker();
    const pixel = [difference,difference,difference,255];
    assert.ok(s.submit(1,[0,0,0,255],0,true));
    assert.equal(s.submit(1,pixel,delay-1,true),null);
    assert.ok(s.submit(1,pixel,delay,true));
    assert.equal(s.submit(1,pixel,delay+20000,true),null);
  }
});

test("slow inference backs off and ordinary gaze is not a danger cue", () => {
  const s = createSceneTracker();
  const pose = {reply:"dos personas mirando al frente",complexEmotion:"nervous_hype"};
  s.submit(1,red,0,true);
  assert.equal(s.accept(1,pose,3000),false);
  assert.equal(s.submit(1,blue,4000,true),null);
  assert.ok(s.submit(1,blue,6000,true));
  assert.ok(s.accept(1,{...pose,reply:"un personaje huye del peligro"},7000));
});

test("skip fades, retain a timely smile across a cut but not a late startle", () => {
  const s=createSceneTracker();
  assert.equal(s.submit(1,new Uint8Array(576),0,true),null);
  assert.ok(s.submit(1,red,100,true));
  assert.ok(sceneReactionTimely(0.41,626,{gesture:"nod"}));
  assert.equal(sceneReactionTimely(0.41,1400,{gesture:"nod"}),false);
  assert.equal(sceneReactionTimely(0.41,500,{gesture:"surprised",complexEmotion:"scared"}),false);
});
