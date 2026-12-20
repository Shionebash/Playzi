import test from "node:test";
import assert from "node:assert/strict";

globalThis.window = new EventTarget();
globalThis.location = {href:"http://localhost/"};
let onState;
window.__TAURI__ = {
  core:{invoke: async cmd => cmd === "libmpv_status" ? {enabled:true} :
    {libmpv:{generation:14,engineCapabilities:{gapless:true}}}},
  event:{listen:async (_, cb) => {onState=cb;return ()=>{};}},
};
globalThis.localStorage = {getItem: () => null};
globalThis.document = Object.assign(new EventTarget(), {
  querySelector: () => null, querySelectorAll: () => [], getElementById: () => null,
  body: {classList:{contains: () => false, remove() {}}},
});
const {api} = await import("../static/js/api.js");
const {state} = await import("../static/js/state.js");
const {controlsHtml,restoreNativeSubtitles} = await import("../static/js/player/native_controls.js");
const {standbyStillNext} = await import("../static/js/player/audio.js");

test("native panel respects capabilities, escapes device names and displays signed offsets", () => {
  const panel = {
    engineCapabilities:{audioDeviceSelection:true, avSyncOffset:true},
    tracks:[],devices:[["auto","default"],["usb","<USB>"]],device:"usb",
    audioDelay:-0.05, subDelay:0.1,
  };
  const audio = controlsHtml(panel,[]);
  assert.match(audio,/Seguir al sistema/);
  assert.match(audio,/&lt;USB&gt;/);
  assert.match(audio,/-50 ms/);
  assert.doesNotMatch(audio,/Guardar PNG|100 ms|Guardar EQ/);
  Object.assign(panel.engineCapabilities,{screenshot:true,subtitles:true});
  const video = controlsHtml(panel,[{name:"Español"}]);
  assert.match(video,/Guardar PNG/);
  assert.match(video,/100 ms/);
  assert.match(video,/Español/);
});

test("a removed, moved or replaced standby track cannot be committed during a fade", () => {
  const a = {url:"a"}, b = {url:"b"}, c = {url:"c"};
  const player = {current:a,index:0,queue:[a,b,c]};
  const meta = {forUrl:"a",nextIndex:1,nextItem:b,nextUrl:"b"};
  assert.ok(standbyStillNext(meta,player));
  for (const queue of [[a,c], [a,c,b], [a,{...b}], [a]]) {
    assert.equal(standbyStillNext(meta,{...player,queue}),false);
  }
});

test("an old caption request never attaches to the next native video", async () => {
  let resolve;
  const posts = [];
  api.get = () => new Promise(done => {resolve=done;});
  api.post = async (path,data) => posts.push(data);
  Object.assign(state.player,{_loadingId:5,nativeGeneration:12,subtitleLang:"es",
    details:{captionTracks:[{languageCode:"es",baseUrl:"test"}]},manualPreferences:{}});
  const load = restoreNativeSubtitles(5);
  state.player._loadingId++;
  resolve({vtt:"WEBVTT"});
  await load;
  assert.equal(posts.length,0);
  api.get = async () => ({vtt:"WEBVTT"});
  await restoreNativeSubtitles(6);
  await restoreNativeSubtitles(6);
  assert.equal(posts.length,1);
  assert.equal(posts[0].generation,12);
});

test("one native preparation per generation and only one owner for EOF", async () => {
  const {loadLibmpvStream} = await import("../static/js/player/libmpv_bridge.js");
  const calls = [];
  api.post = async (url,body) => calls.push({url,body});
  const queue = [{url:"a"},{url:"b"}];
  Object.assign(state.player,{_loadingId:20,index:0,queue,current:queue[0],loading:false,shuffle:false,repeat:"none"});
  let ends=0;
  await loadLibmpvStream(queue[0],20,{audioOnly:true},{onTrackEnded:()=>ends++});
  const tick = extra => onState({payload:{audioOnly:true,durationSecs:30,positionSecs:21,...extra}});
  tick();tick();
  assert.equal(calls.filter(c => c.url.endsWith("/prepare")).length,1);
  queue.pop();
  tick();
  assert.equal(calls.filter(c => c.url.endsWith("/cancel")).length,1);
  tick({eof:true,autonomous:true});
  assert.equal(ends,0);
  tick({eof:true}); tick({eof:true});
  assert.equal(ends,1);
});
