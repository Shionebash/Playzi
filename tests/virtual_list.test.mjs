import test from "node:test";
import assert from "node:assert/strict";
import { VirtualListController } from "../static/js/virtual_list.js";

function createMockContainer({ clientHeight = 320 } = {}) {
  const listeners = new Map();
  let html = "";
  let innerHtmlWrites = 0;
  let rows = new Map();
  let focusedEl = null;

  function parseRows(markup) {
    rows = new Map();
    const re = /data-queue-idx="(\d+)"[^>]*aria-selected="(true|false)"[^>]*tabindex="(-?\d+)"/g;
    let m;
    while ((m = re.exec(markup)) !== null) {
      const idx = Number(m[1]);
      const selected = m[2] === "true";
      const classes = new Set(selected ? ["queue-item", "active"] : ["queue-item"]);
      const attrs = new Map([
        ["data-queue-idx", String(idx)],
        ["aria-selected", m[2]],
        ["tabindex", m[3]],
      ]);
      const badge = { textContent: selected ? "▶" : String(idx + 1) };
      const row = {
        idx,
        tagName: "DIV",
        classList: {
          toggle(name, force) {
            if (force) classes.add(name);
            else classes.delete(name);
          },
          contains(name) { return classes.has(name); },
        },
        getAttribute(k) { return attrs.get(k) ?? null; },
        setAttribute(k, v) { attrs.set(k, String(v)); },
        hasAttribute(k) { return attrs.has(k); },
        querySelector(sel) {
          if (sel === ".queue-idx") return badge;
          return null;
        },
        closest(sel) {
          if (sel.includes("data-queue-idx")) return row;
          return null;
        },
        focus() {
          focusedEl = row;
          if (globalThis.document) globalThis.document.activeElement = row;
        },
        scrollIntoView() {},
      };
      rows.set(idx, row);
    }
  }

  const container = {
    clientHeight,
    scrollTop: 0,
    get innerHTML() { return html; },
    set innerHTML(v) {
      innerHtmlWrites++;
      html = String(v);
      parseRows(html);
    },
    get innerHtmlWrites() { return innerHtmlWrites; },
    get renderedRows() { return rows; },
    get focusedEl() { return focusedEl; },
    contains(el) { return el != null && [...rows.values()].includes(el); },
    getAttribute() { return null; },
    setAttribute() {},
    querySelector(sel) {
      const m = sel.match(/data-queue-idx="(\d+)"/);
      if (m) return rows.get(Number(m[1])) ?? null;
      if (sel.includes("queue-item")) return rows.values().next().value ?? null;
      return null;
    },
    addEventListener(type, fn) {
      if (!listeners.has(type)) listeners.set(type, new Set());
      listeners.get(type).add(fn);
    },
    removeEventListener(type, fn) {
      listeners.get(type)?.delete(fn);
    },
    dispatch(type, ev = {}) {
      for (const fn of listeners.get(type) || []) fn(ev);
    },
  };
  return container;
}

function makeQueue(n) {
  return Array.from({ length: n }, (_, i) => ({
    url: `https://youtu.be/track_${i}`,
    title: `Track ${i + 1}`,
    channel: `Artist ${i % 10}`,
  }));
}

function renderQueueRow(item, i, { isActive, tabIndex }) {
  return `<div class="queue-item ${isActive ? "active" : ""}" data-queue-idx="${i}" aria-selected="${isActive ? "true" : "false"}" tabindex="${tabIndex}"><span class="queue-idx">${isActive ? "▶" : i + 1}</span>${item.title}</div>`;
}

function updateQueueRowActive(row, i, isActive) {
  row.classList.toggle("active", isActive);
  row.setAttribute("aria-selected", isActive ? "true" : "false");
  const badge = row.querySelector(".queue-idx");
  if (badge) badge.textContent = isActive ? "▶" : String(i + 1);
}

test("Q1: 1,000-entry queue renders only visible window and patches active row without rebuilding HTML", () => {
  const container = createMockContainer({ clientHeight: 320 });
  const queue = makeQueue(1000);
  const ctrl = new VirtualListController({
    itemHeight: 64,
    overscan: 4,
    rowSelector: ".queue-item[data-queue-idx]",
    idxAttr: "data-queue-idx",
  });

  const key = `0:0:${queue.length}`;
  ctrl.update({
    container,
    items: queue,
    activeIndex: 0,
    structureKey: key,
    renderItem: renderQueueRow,
    updateRowActive: updateQueueRowActive,
  });

  assert.equal(ctrl.isVirtualized(), true);
  assert.ok(container.renderedRows.size <= 15, `expected <= 15 rendered rows, got ${container.renderedRows.size}`);
  assert.equal(container.innerHtmlWrites, 1);
  assert.equal(container.renderedRows.get(0).classList.contains("active"), true);

  // Switch active index within visible window -> zero innerHTML rebuilds.
  for (let next = 1; next <= 4; next++) {
    ctrl.update({
      container,
      items: queue,
      activeIndex: next,
      structureKey: key,
      renderItem: renderQueueRow,
      updateRowActive: updateQueueRowActive,
    });
  }
  assert.equal(container.innerHtmlWrites, 1, "active index changes in viewport must not rebuild innerHTML");
  assert.equal(container.renderedRows.get(0).classList.contains("active"), false);
  assert.equal(container.renderedRows.get(0).querySelector(".queue-idx").textContent, "1");
  assert.equal(container.renderedRows.get(4).classList.contains("active"), true);
  assert.equal(container.renderedRows.get(4).querySelector(".queue-idx").textContent, "▶");

  // Jump across 20 distant positions -> scrolls and renders active row every time.
  for (let step = 1; step <= 20; step++) {
    const target = (step * 47) % 1000;
    ctrl.update({
      container,
      items: queue,
      activeIndex: target,
      structureKey: key,
      renderItem: renderQueueRow,
      updateRowActive: updateQueueRowActive,
    });
    const row = container.renderedRows.get(target);
    assert.ok(row, `target index ${target} should be rendered`);
    assert.equal(row.classList.contains("active"), true);
    assert.ok(container.renderedRows.size <= 20);
  }
});

test("Q1: keyboard navigation, activation, and Party removal preserve scroll and focus", () => {
  const oldDoc = globalThis.document;
  globalThis.document = { activeElement: null };
  try {
    const container = createMockContainer({ clientHeight: 320 });
    let queue = makeQueue(1000);
    const activated = [];
    const removed = [];

    const ctrl = new VirtualListController({
      itemHeight: 64,
      overscan: 4,
      rowSelector: ".queue-item[data-queue-idx]",
      idxAttr: "data-queue-idx",
      onActivate: (i) => activated.push(i),
      onRemove: (i) => removed.push(i),
    });

    const sync = (activeIndex) => ctrl.update({
      container,
      items: queue,
      activeIndex,
      structureKey: `1:1:${queue.length}:${queue[0]?.url || ""}`,
      renderItem: renderQueueRow,
      updateRowActive: updateQueueRowActive,
    });

    sync(0);
    const row0 = container.renderedRows.get(0);
    row0.focus();

    const makeKey = (key, target) => ({
      key,
      target,
      preventDefault() {},
      stopPropagation() {},
    });

    // End jumps to index 999 and focuses it.
    container.dispatch("keydown", makeKey("End", row0));
    assert.equal(ctrl.focusedIndex, 999);
    assert.ok(container.renderedRows.has(999));
    assert.ok(container.scrollTop > 60000);

    // ArrowUp moves to 998.
    container.dispatch("keydown", makeKey("ArrowUp", container.renderedRows.get(999)));
    assert.equal(ctrl.focusedIndex, 998);

    // Enter activates 998.
    container.dispatch("keydown", makeKey("Enter", container.renderedRows.get(998)));
    assert.deepEqual(activated, [998]);

    // Delete triggers Party removal of 998.
    container.dispatch("keydown", makeKey("Delete", container.renderedRows.get(998)));
    assert.deepEqual(removed, [998]);

    // Simulate Party state update removing index 998 -> scroll stays near bottom, focus stays valid.
    const prevScroll = container.scrollTop;
    queue = queue.filter((_, i) => i !== 998);
    sync(0);
    assert.ok(container.scrollTop > 59000, `scrollTop should remain near bottom (was ${prevScroll}, now ${container.scrollTop})`);
    assert.equal(ctrl.focusedIndex, 998);
  } finally {
    if (oldDoc === undefined) delete globalThis.document;
    else globalThis.document = oldDoc;
  }
});
