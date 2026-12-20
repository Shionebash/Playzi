import test from "node:test";
import { setImmediate } from "node:timers/promises";
import assert from "node:assert/strict";

test("Home filters before cards, filters persist across renders, focus keeps queue and mascot preferences", async () => {
  const root = {};
  const toastElement = {
    classList:{ add(){}, remove(){} }, style:{},
    insertAdjacentHTML(_, html) { this.action = html; },
  };
  const classes = new Set();
  const classList = {
    contains: key => classes.has(key),
    toggle(key) {
      if (classes.delete(key)) return false;
      classes.add(key);
      return true;
    },
  };
  globalThis.window = new EventTarget();
  globalThis.localStorage = {getItem: () => null};
  globalThis.document = Object.assign(new EventTarget(), {
    querySelector: s => s === "#view-home" ? root : s === "#toast" ? toastElement : null,
    querySelectorAll: () => [],
    getElementById: () => null,
    body: {classList},
  });
  const {api} = await import("../static/js/api.js");
  const {state} = await import("../static/js/state.js");
  const {renderHome} = await import("../static/js/views/home.js");
  const {stopMascotSync} = await import("../static/js/player/mascot.js");
  state.feed = Array.from({length:10}, (_, i) => ({
    url: "https://example.org/" + i, title:"Card " + i, channelUrl:"/channel/UC" + i,
    thumbnail:"https://example.org/image" + i,
  }));
  let hidden = false;
  const {toast} = await import("../static/js/utils.js");
  const {contentSettings} = await import("../static/js/content.js");
  const click = async dataset => {
    const event = new Event("click");
    const button = {dataset};
    Object.defineProperty(event,"target",{value:{closest: selector => selector === "[data-content]" ? button : null}});
    document.dispatchEvent(event);
    await setImmediate();
  };
  state.feed[8].channelUrl = "/channel/UC0";
  api.post = async (path, body) => {
    if (path === "/api/content") {
      if (body.action === "add") {
        assert.equal(body.value, "UC0");
        assert.deepEqual(body.scopes, ["home","recommendations"]);
        hidden = true;
        return {added:42, rules:[{...body,id:42,enabled:true}]};
      }
      assert.deepEqual(body,{action:"delete", id:42});
      hidden = false;
      return {rules:[]};
    }
    assert.equal(path, "/api/content/filter");
    assert.equal(body.scope, "home");
    assert.equal(body.items[0].channelId, "UC0");
    assert.equal(body.items[0].thumbnail, undefined);
    const items = hidden && !body.bypass_filters ? body.items.filter(row => row.channelId !== "UC0") : body.items;
    return {items, hidden_count:body.items.length - items.length};
  };
  await renderHome();
  assert.match(root.innerHTML, /Card 0/);
  await click({content:"hide",channel:"UC0"});
  assert.match(toastElement.action, /Deshacer/);
  assert.match(contentSettings(), /data-rule="42"/);
  assert.doesNotMatch(root.innerHTML, /image0|image8/);
  assert.match(root.innerHTML, /Card 9/);
  assert.doesNotMatch(root.innerHTML, /ocultos por filtros/);
  assert.doesNotMatch(root.innerHTML, /data-content="once"/);
  await renderHome();
  assert.doesNotMatch(root.innerHTML, /Card 0/);
  assert.equal(state.feed.length, 10);
  await click({content:"delete",rule:"42"});
  clearTimeout(toast.timer);
  assert.match(root.innerHTML, /Card 0/);
  assert.doesNotMatch(root.innerHTML, /data-content="once"/);
  const queue = state.player.queue;
  const button = {dataset:{content:"focus"}};
  const event = new Event("click");
  Object.defineProperty(event, "target", {value:{closest: selector => selector === "[data-content]" ? button : null}});
  try {
    for (const expected of [true,false]) {
      document.dispatchEvent(event);
      await setImmediate();
      assert.equal(classes.has("watch-focus"), expected);
      assert.equal(state.mascotEnabled, true);
      assert.equal(state.player.queue, queue);
    }
  } finally { stopMascotSync(); }
});
