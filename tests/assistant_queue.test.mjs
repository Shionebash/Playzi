import test from "node:test";
import assert from "node:assert/strict";

test("the player inserts groups in order, keeps the active item when moving and respects party mode",async t=>{
  globalThis.window=new EventTarget();
  globalThis.localStorage={getItem:()=>null};
  globalThis.document=Object.assign(new EventTarget(),{
    querySelector:()=>null,querySelectorAll:()=>[],getElementById:()=>null,
    body:{classList:{contains:()=>false}},
  });
  const {state}=await import("../static/js/state.js");
  const {enqueueMediaBatch,moveMediaQueueItem}=await import("../static/js/player/engine.js");
  const {stopMascotSync}=await import("../static/js/companion/mascot.js");
  t.after(()=>stopMascotSync());
  const item=url=>({url,title:url});
  const urls=()=>state.player.queue.map(it=>it.url);
  const initial=["A","B","C"].map(item);
  Object.assign(state.player,{queue:initial,index:1,current:initial[1],shuffle:false});
  await enqueueMediaBatch([item("D"),item("E")],true);
  assert.deepEqual(urls(),["A","B","D","E","C"]);
  await enqueueMediaBatch([item("F"),item("G")],false);
  assert.deepEqual(urls(),["A","B","D","E","C","F","G"]);
  await moveMediaQueueItem(1,4);
  assert.deepEqual(urls(),["A","D","E","C","B","F","G"]);
  assert.equal(state.player.index,4);
  assert.equal(state.player.current,state.player.queue[4]);
  state.player.shuffle=true;
  await assert.rejects(moveMediaQueueItem(0,1),/aleatorio/);
  state.party={active:true};
  await assert.rejects(enqueueMediaBatch([item("H")]),/compartida/);
  assert.equal(urls().length,7);
});
