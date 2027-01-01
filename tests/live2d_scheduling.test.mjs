import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import { Live2DCompanionController } from "../static/js/companion/rig/live2d_controller.js";

function setup(t) {
  const pending = new Map();
  let next = 0;
  const fake = (fn) => { pending.set(++next, fn); return next; };
  const replace = (key, value) => {
    const old = Object.getOwnPropertyDescriptor(globalThis, key);
    Object.defineProperty(globalThis, key, { configurable: true, value });
    t.after(() => old ? Object.defineProperty(globalThis, key, old) : delete globalThis[key]);
  };
  replace("window", {});
  replace("requestAnimationFrame", fake);
  replace("cancelAnimationFrame", id => pending.delete(id));
  replace("setTimeout", fake);
  replace("clearTimeout", id => pending.delete(id));
  const rig = Object.assign(Object.create(Live2DCompanionController.prototype), {
    _running: true, _isVisible: true, _raf: 0, _frameTimer: null,
    _lastRenderTs: 0, _lastIdleCheckTs: 0, _lastTs: 0, _idleSeconds: 0,
    _app: {}, _scheduleFit() {},
  });
  rig._tick = rig._tick.bind(rig);
  return { rig, pending };
}

test("idle Live2D schedules a single wake-up and cancels it on pause", t => {
  const { rig, pending } = setup(t);
  rig._tick(performance.now());
  assert.ok(rig._frameTimer);
  rig._queueFrame();
  assert.equal(pending.size, 1);
  rig.setPaused(true);
  assert.equal(pending.size, 0);
  rig.setPaused(false);
  rig.setPaused(false);
  assert.equal(pending.size, 1);
  assert.ok(rig._raf);
  rig._cancelFrame();
  assert.equal(pending.size, 0);
});

test("active playback uses rAF and offscreen models cannot restart it", t => {
  const { rig, pending } = setup(t);
  rig.getState = () => ({ isPlaying: true });
  rig._tick(performance.now());
  assert.ok(rig._raf);
  assert.equal(rig._frameTimer, null);
  rig.setPaused(true);
  rig._isVisible = false;
  rig.setPaused(false);
  assert.equal(pending.size, 0);
  rig._isVisible = true;
  rig._queueFrame();
  assert.equal(pending.size, 1);
  rig._cancelFrame();
  rig._disposed = true;
  rig._queueFrame();
  assert.equal(pending.size, 0);
});

test("hidden hub expires once, while an early restore cancels expiry", () => {
  const source = readFileSync(new URL("../static/js/companion/mascot.js", import.meta.url), "utf8");
  const functions = source.slice(source.indexOf("function _getHubKeepAliveMs"),
    source.indexOf("export function shouldKeepCompanionHubMounted"));
  let stops = 0;
  let callback;
  const context = {
    state: { view: "companion", companion: { settings: { hubKeepAliveMinutes: 1 } } },
    document: { hidden: true }, _hubIdleTimer: null, _hubIdleStartedAt: 0,
    _hubRig: { setPaused(value) { assert.equal(value, true); }, stop() { stops++; } },
    setTimeout(fn, ms) {
      assert.equal(ms, 60000);
      assert.equal(callback, undefined);
      callback = fn;
      return 1;
    },
    clearTimeout() { callback = undefined; },
  };
  runInNewContext(functions, context);
  context._pauseOrUnloadHubRig();
  context._pauseOrUnloadHubRig();
  context.document.hidden = false;
  context._clearHubIdleTimer();
  assert.equal(callback, undefined);
  assert.equal(stops, 0);
  context.document.hidden = true;
  context._pauseOrUnloadHubRig();
  callback();
  assert.equal(stops, 1);
  assert.equal(context._hubRig, null);
});

test("active frames reuse one snapshot and skip expensive reads before the next draw", t => {
  const { rig } = setup(t);
  let reads = 0;
  let renders = 0;
  rig.getState = () => ({ isPlaying: true, serial: ++reads });
  rig._model = { update() {} };
  rig._beforeUpdateBound = () => {};
  rig._app = { render() {
    assert.equal(rig._frameState.serial, ++renders);
  } };
  rig._tick(1000);
  assert.equal(rig._frameState, null);
  rig._tick(1010);
  rig._tick(1020);
  rig._tick(1040);
  assert.equal(reads, 2);
  assert.equal(renders, 2);
  assert.equal(rig._tickErrorLogged, undefined);
});

test("a model loaded after a stop/restart is destroyed without attaching to the new app", async () => {
  const src = readFileSync(new URL("../static/js/companion/rig/live2d_controller.js", import.meta.url), "utf8");
  const init = src.slice(src.indexOf("  async _initModel("), src.indexOf("    this._model = model;"));
  const abort = new AbortController();
  let destroyed = 0;
  const rig = runInNewContext("({ " + init + " } })", {
    getMascotAccessibility: () => ({maxFps:60}),
    _ensureLive2DVendor: async () => ({
      Application: class {},
      live2d: { Live2DModel: { from: async () => {
        abort.abort();
        return { destroy() { destroyed++; } };
      } } },
    }),
    _encodeModelUrl: () => "fixture",
    window: { devicePixelRatio: 1 },
  });
  Object.assign(rig, { _running: true, canvas: { getBoundingClientRect: () => ({}) }, _maxDpr: () => 1 });
  await rig._initModel(abort.signal);
  assert.equal(destroyed, 1);
});

test("Live2D maintains the selected rate across refresh rates during playback and speech", async t => {
  const { setMascotAccessibility, avatarFrameInterval } = await import("../static/js/companion/rig/mascot_rig.js");
  setMascotAccessibility({ maxFps: 60 });
  t.after(() => setMascotAccessibility({ maxFps: 0 }));
  assert.equal(avatarFrameInterval(true,false,"balanced",60,0),1000/60);
  assert.equal(avatarFrameInterval(true,true,"quality",60,0),1000/15);
  assert.equal(avatarFrameInterval(false,false,"balanced",60,6),1000/9);
  const {rig} = setup(t);
  rig._model = { update() {} };
  rig._beforeUpdateBound = true;
  let draws = 0;
  rig._app = {render(){ draws++; }};
  for (const hz of [60,75,90,120,144,165]) {
    rig.getState = () => hz === 75 ? {behavior:{assistantState:"speaking"}} : {isPlaying:true};
    rig._nextMovingFrame = rig._lastRenderTs = draws = 0;
    for (let i=0; i<hz*5; i++) rig._tick(1000 + i*1000/hz);
    assert.ok(Math.abs(draws - 300) <= 1, hz+" Hz, draws="+draws);
  }
});

test("fixed layers survive a fresh controller, are pack-specific and clear durably", t => {
  const db = new Map();
  const old = Object.getOwnPropertyDescriptor(globalThis, "localStorage");
  Object.defineProperty(globalThis,"localStorage",{configurable:true,value:{
    getItem:k=>db.get(k), setItem:(k,v)=>db.set(k,v), removeItem:k=>db.delete(k)
  }});
  t.after(()=>old ? Object.defineProperty(globalThis,"localStorage",old) : delete globalThis.localStorage);
  const create = (packId="a") => {
    const rig=Object.assign(Object.create(Live2DCompanionController.prototype),{
      packId,modelFile:"avatar.model3.json",_activeToggles:new Map(),_capabilityProfile:{},
      _animations:{expressionCatalog:["Mark","Pose A","Pose B"].map(name=>({
        name,category:name==="Mark"?"utility":"pose",params:[{id:name,value:1}]
      }))}
    });
    rig._restorePins();
    return rig;
  };
  const first=create();
  for (const name of ["Mark","Pose A","Pose B"]) assert.equal(first.togglePersistentExpression(name,true).saved,true);
  assert.deepEqual(create("b").getActiveToggles(),[]);
  const second=create();
  assert.deepEqual(second.getCapabilityProfile().activeToggles,["Mark","Pose B"]);
  second.togglePersistentExpression("Mark",false);
  assert.deepEqual(create().getActiveToggles(),["Pose B"]);
  second.clearPersistentToggles();
  assert.deepEqual(create().getActiveToggles(),[]);
});

test("no restart of the only idle motion when reacting", () => {
  let starts=0;
  const rig=Object.assign(Object.create(Live2DCompanionController.prototype),{
    _model:{motion(){starts++;}},_animations:{hasMotions:true,
      motions:{idle:["Idle"],allInteractive:["Idle"]}}
  });
  assert.equal(rig._playModelMotion("nod"),null);
  assert.equal(starts,0);
  assert.equal(rig._playModelMotion("idle"),"Idle");
  assert.equal(starts,1);
});
