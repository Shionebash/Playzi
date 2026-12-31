import test from "node:test";
import { setImmediate } from "node:timers/promises";
import assert from "node:assert/strict";

test("Home and Recom filter before cards, filters persist across renders, focus keeps queue and mascot preferences", async () => {
  const homeRoot = { innerHTML: "" };
  const recomRoot = { innerHTML: "" };
  const makeEl = (tag) => {
    const el = {
      tagName: String(tag || "div").toUpperCase(),
      className: "",
      textContent: "",
      attrs: {},
      children: [],
      listeners: {},
      classList: {
        _set: new Set(),
        add(c) { this._set.add(c); },
        remove(c) { this._set.delete(c); },
        contains(c) { return this._set.has(c); },
      },
      setAttribute(k, v) { this.attrs[k] = String(v); },
      appendChild(child) { this.children.push(child); child.parentNode = this; return child; },
      addEventListener(type, fn) { (this.listeners[type] ||= []).push(fn); },
      remove() {
        if (!this.parentNode) return;
        const idx = this.parentNode.children.indexOf(this);
        if (idx >= 0) this.parentNode.children.splice(idx, 1);
      },
      contains(target) { return target === this || this.children.some((c) => c.contains?.(target)); },
      matches() { return false; },
      querySelector(sel) {
        for (const c of this.children) {
          if (sel === ".toast-action" && c.className.includes("toast-action")) return c;
          if (sel === ".toast-item:not(.is-closing)" && c.className.includes("toast-item") && !c.classList.contains("is-closing")) return c;
          const found = c.querySelector?.(sel);
          if (found) return found;
        }
        return null;
      },
      querySelectorAll(sel) {
        const out = [];
        for (const c of this.children) {
          if (sel === ".toast-item:not(.is-closing)" && c.className.includes("toast-item") && !c.classList.contains("is-closing")) out.push(c);
          if (c.querySelectorAll) out.push(...c.querySelectorAll(sel));
        }
        return out;
      },
    };
    return el;
  };
  const toastStack = makeEl("div");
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
  globalThis.localStorage = { getItem: () => null };
  globalThis.document = Object.assign(new EventTarget(), {
    createElement: makeEl,
    querySelector: s => s === "#view-home" ? homeRoot : s === "#view-recom" ? recomRoot : s === "#toast" ? toastStack : null,
    querySelectorAll: () => [],
    getElementById: s => s === "toast" ? toastStack : null,
    body: { classList, appendChild: (c) => c },
    activeElement: null,
  });
  const { api } = await import("../static/js/api.js");
  const { state } = await import("../static/js/state.js");
  const { renderHome, renderRecom } = await import("../static/js/views/home.js");
  const { stopMascotSync } = await import("../static/js/companion/mascot.js");
  state.feed = Array.from({ length: 10 }, (_, i) => ({
    url: "https://example.org/" + i, title: "Card " + i, channelUrl: "/channel/UC" + i,
    thumbnail: "https://example.org/image" + i,
  }));
  state.history = [
    { id: "h1", action: "play", url: "https://example.org/h1", title: "Hist Allowed", channelUrl: "/channel/UC9", thumbnail: "https://example.org/h1.jpg" },
    { id: "h2", action: "play", url: "https://example.org/h2", title: "Hist Hidden", channelUrl: "/channel/UC0", thumbnail: "https://example.org/h2.jpg" },
  ];
  let hidden = false;
  const { contentSettings } = await import("../static/js/content.js");
  const click = async dataset => {
    const event = new Event("click");
    const button = { dataset };
    Object.defineProperty(event, "target", { value: { closest: selector => selector === "[data-content]" ? button : null } });
    document.dispatchEvent(event);
    await setImmediate();
  };
  state.feed[8].channelUrl = "/channel/UC0";
  const seenScopes = [];
  api.post = async (path, body) => {
    if (path === "/api/content") {
      if (body.action === "add") {
        assert.equal(body.value, "UC0");
        assert.deepEqual(body.scopes, ["home", "recommendations"]);
        hidden = true;
        return { added: 42, rules: [{ ...body, id: 42, enabled: true }] };
      }
      assert.deepEqual(body, { action: "delete", id: 42 });
      hidden = false;
      return { rules: [] };
    }
    assert.equal(path, "/api/content/filter");
    seenScopes.push(body.scope);
    if (body.scope === "recommendations") {
      assert.equal(body.items[0].channelId, "UC0");
      assert.equal(body.items[0].thumbnail, undefined);
    }
    const items = hidden && !body.bypass_filters ? body.items.filter(row => row.channelId !== "UC0") : body.items;
    return { items, hidden_count: body.items.length - items.length };
  };
  state.view = "recom";
  await renderRecom();
  assert.match(recomRoot.innerHTML, /Card 0/);
  await click({ content: "hide", channel: "UC0" });
  const undoBtn = toastStack.querySelector(".toast-action");
  assert.ok(undoBtn);
  assert.equal(undoBtn.textContent, "Deshacer");
  assert.match(contentSettings(), /data-rule="42"/);
  assert.doesNotMatch(recomRoot.innerHTML, /image0|image8/);
  assert.match(recomRoot.innerHTML, /Card 9/);
  assert.doesNotMatch(recomRoot.innerHTML, /ocultos por filtros/);
  assert.doesNotMatch(recomRoot.innerHTML, /data-content="once"/);
  await renderRecom();
  assert.doesNotMatch(recomRoot.innerHTML, /Card 0/);
  assert.equal(state.feed.length, 10);

  // Verify Inicio ("home") also filters history cards under scope "home"
  state.view = "home";
  await renderHome();
  assert.ok(seenScopes.includes("home"));
  assert.match(homeRoot.innerHTML, /Hist Allowed/);
  assert.doesNotMatch(homeRoot.innerHTML, /Hist Hidden/);

  state.view = "recom";
  await click({ content: "delete", rule: "42" });
  assert.match(recomRoot.innerHTML, /Card 0/);
  assert.doesNotMatch(recomRoot.innerHTML, /data-content="once"/);
  const queue = state.player.queue;
  const button = { dataset: { content: "focus" } };
  const event = new Event("click");
  Object.defineProperty(event, "target", { value: { closest: selector => selector === "[data-content]" ? button : null } });
  try {
    for (const expected of [true, false]) {
      document.dispatchEvent(event);
      await setImmediate();
      assert.equal(classes.has("watch-focus"), expected);
      assert.equal(state.mascotEnabled, true);
      assert.equal(state.player.queue, queue);
    }
  } finally { stopMascotSync(); }
});
