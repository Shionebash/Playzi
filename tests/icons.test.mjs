import assert from "node:assert/strict";
import test from "node:test";
import {
  COMPANION_SPINNER_SVG,
  MASCOT_SCRUBBER_SVG,
  MOON_SVG,
  NAV_ICONS,
  PLAYER_ICONS,
  PLAYZI_SPINNER_SVG,
  SUN_SVG,
  UI_ICONS,
} from "../static/js/icons.js";

const REQUIRED_NAV_KEYS = [
  "home",
  "recom",
  "shorts",
  "channels",
  "library",
  "music",
  "collections",
  "downloads",
  "history",
  "stats",
  "party",
  "config",
  "donate",
];

const REQUIRED_UI_KEYS = [
  "menu",
  "search",
  "close",
  "offline",
  "command",
  "equalizer",
  "queue",
  "cast",
  "lyrics",
  "nightMode",
  "notifications",
  "profile",
  "palette",
  "companion",
  "filter",
  "sliders",
  "plug",
  "storage",
  "heart",
  "playlist",
  "radio",
  "sparkles",
  "chevronDown",
  "check",
  "external",
  "folder",
  "shield",
  "settings",
  "update",
  "info",
];

const REQUIRED_PLAYER_KEYS = [
  "play",
  "pause",
  "stop",
  "prev",
  "next",
  "shuffle",
  "repeat",
  "repeatOne",
  "sleep",
  "eq",
  "lyrics",
  "pip",
  "volHigh",
  "volLow",
  "volMute",
  "expand",
  "close",
  "download",
  "headphones",
  "video",
  "external",
  "back",
  "ambient",
  "musicNote",
  "replay",
  "subtitles",
  "audioLang",
  "quality",
  "theater",
  "theaterActive",
  "fullscreen",
  "fullscreenExit",
  "frameBack",
  "frameNext",
];

function assertValidDuotoneSvg(markup, label, expectedViewBox = "0 0 24 24") {
  assert.equal(typeof markup, "string", `${label} must be a string`);
  assert.match(markup, /^<svg\b[\s\S]*<\/svg>$/, `${label} must be a complete <svg> element`);
  assert.match(markup, new RegExp(`viewBox="${expectedViewBox}"`), `${label} viewBox mismatch`);
  assert.match(markup, /class="pz-ico[\s"]/, `${label} missing pz-ico class`);
  assert.match(markup, /aria-hidden="true"/, `${label} missing aria-hidden="true"`);
  assert.match(markup, /pz-ico-accent/, `${label} missing pz-ico-accent class`);
  assert.match(markup, /var\(--accent\)/, `${label} missing var(--accent)`);
  assert.doesNotMatch(markup, /\son[a-z]+=/i, `${label} must not contain inline event handlers`);
}

test("constant icons are valid duotone SVGs", () => {
  assertValidDuotoneSvg(MOON_SVG, "MOON_SVG");
  assertValidDuotoneSvg(SUN_SVG, "SUN_SVG");
  assert.match(MOON_SVG, /width="19"\s+height="19"/);
  assert.match(SUN_SVG, /width="19"\s+height="19"/);
  assertValidDuotoneSvg(MASCOT_SCRUBBER_SVG, "MASCOT_SCRUBBER_SVG", "0 0 28 28");
  assert.match(MASCOT_SCRUBBER_SVG, /music-scrubber-svg/);
  assertValidDuotoneSvg(PLAYZI_SPINNER_SVG, "PLAYZI_SPINNER_SVG", "0 0 48 48");
  assert.match(PLAYZI_SPINNER_SVG, /pz-spinner-svg/);
  assert.match(PLAYZI_SPINNER_SVG, /pz-spinner-orbit/);
  assert.match(PLAYZI_SPINNER_SVG, /pz-spinner-emblem/);
  assert.doesNotMatch(PLAYZI_SPINNER_SVG, /\sstyle=/i, "PLAYZI_SPINNER_SVG must not contain inline styles");
  assert.doesNotMatch(PLAYZI_SPINNER_SVG, /<filter\b/i, "PLAYZI_SPINNER_SVG must not contain SVG filters");
  assertValidDuotoneSvg(UI_ICONS.update(16), "UI_ICONS.update(16)");
});

test("NAV_ICONS contains all required navigation icons", () => {
  for (const key of REQUIRED_NAV_KEYS) {
    assert.equal(typeof NAV_ICONS[key], "function", `NAV_ICONS.${key} must be a function`);
    assertValidDuotoneSvg(NAV_ICONS[key](), `NAV_ICONS.${key}`);
  }
});

test("UI_ICONS contains all required UI icons", () => {
  for (const key of REQUIRED_UI_KEYS) {
    assert.equal(typeof UI_ICONS[key], "function", `UI_ICONS.${key} must be a function`);
    assertValidDuotoneSvg(UI_ICONS[key](), `UI_ICONS.${key}`);
  }
});

test("PLAYER_ICONS contains all 34 required keys as valid duotone SVGs", () => {
  assert.equal(Object.keys(PLAYER_ICONS).length, REQUIRED_PLAYER_KEYS.length);
  for (const key of REQUIRED_PLAYER_KEYS) {
    assert.equal(typeof PLAYER_ICONS[key], "function", `PLAYER_ICONS.${key} must be a function`);
    assertValidDuotoneSvg(PLAYER_ICONS[key](), `PLAYER_ICONS.${key}`);
  }
});

test("play and pause scale detail between large and small sizes", () => {
  const playLg = PLAYER_ICONS.play(23);
  const playSm = PLAYER_ICONS.play(14);
  assertValidDuotoneSvg(playLg, "PLAYER_ICONS.play(23)");
  assertValidDuotoneSvg(playSm, "PLAYER_ICONS.play(14)");
  assert.ok(playLg.length > playSm.length, "play(23) should include micro music note detail");
  assert.match(playLg, /<circle\b/, "play(23) should contain micro music note head");
  assert.doesNotMatch(playSm, /<circle\b/, "play(14) should stay a clean triangle");

  const pauseLg = PLAYER_ICONS.pause(23);
  const pauseSm = PLAYER_ICONS.pause(14);
  assertValidDuotoneSvg(pauseLg, "PLAYER_ICONS.pause(23)");
  assertValidDuotoneSvg(pauseSm, "PLAYER_ICONS.pause(14)");
  assert.ok(pauseLg.length > pauseSm.length, "pause(23) should include headphone arch detail");
  assert.match(pauseLg, /<path\b/, "pause(23) should contain headphone arch path");
  assert.doesNotMatch(pauseSm, /<path\b/, "pause(14) should stay compact without arch");

  const nextLg = PLAYER_ICONS.next(21);
  const nextSm = PLAYER_ICONS.next(14);
  assert.ok(nextLg.length > nextSm.length, "next(21) should include micro music note detail");

  const prevLg = PLAYER_ICONS.prev(21);
  const prevSm = PLAYER_ICONS.prev(14);
  assert.ok(prevLg.length > prevSm.length, "prev(21) should include micro music note detail");
});

test("state.js cleanly re-exports all icon exports", async () => {
  const prevWindow = globalThis.window;
  const prevLocalStorage = globalThis.localStorage;
  globalThis.window = {};
  Object.defineProperty(globalThis, "localStorage", {
    configurable: true,
    value: {
      getItem: () => null,
      setItem: () => {},
      removeItem: () => {},
    },
  });
  try {
    const stateMod = await import("../static/js/state.js");
    assert.equal(stateMod.MOON_SVG, MOON_SVG);
    assert.equal(stateMod.SUN_SVG, SUN_SVG);
    assert.equal(stateMod.MASCOT_SCRUBBER_SVG, MASCOT_SCRUBBER_SVG);
    assert.equal(stateMod.PLAYZI_SPINNER_SVG, PLAYZI_SPINNER_SVG);
    assert.equal(stateMod.NAV_ICONS, NAV_ICONS);
    assert.equal(stateMod.UI_ICONS, UI_ICONS);
    assert.equal(stateMod.PLAYER_ICONS, PLAYER_ICONS);
  } finally {
    if (prevWindow === undefined) delete globalThis.window;
    else globalThis.window = prevWindow;
    if (prevLocalStorage === undefined) delete globalThis.localStorage;
    else {
      Object.defineProperty(globalThis, "localStorage", {
        configurable: true,
        value: prevLocalStorage,
      });
    }
  }
});

test("_mountVjsDuotoneIcons mounts PLAYZI_SPINNER_SVG idempotently without removing .vjs-control-text", async () => {
  const prevWindow = globalThis.window;
  const prevLocation = globalThis.location;
  const prevLocalStorage = globalThis.localStorage;
  const prevDocument = globalThis.document;
  globalThis.window = new EventTarget();
  globalThis.location = { href: "http://localhost/" };
  Object.defineProperty(globalThis, "localStorage", {
    configurable: true,
    value: {
      getItem: () => null,
      setItem: () => {},
      removeItem: () => {},
    },
  });
  globalThis.document = Object.assign(new EventTarget(), {
    querySelector: () => null,
    querySelectorAll: () => [],
    getElementById: () => null,
    body: { classList: { contains: () => false, add() {}, remove() {} } },
  });
  try {
    const { _mountVjsDuotoneIcons } = await import("../static/js/player/controls.js");
    const spinnerEl = {
      innerHTML: '<span class="vjs-control-text">Video Player is loading.</span>',
      querySelector(sel) {
        return sel === ".pz-spinner-svg" && this.innerHTML.includes("pz-spinner-svg") ? {} : null;
      },
      insertAdjacentHTML(pos, html) {
        assert.equal(pos, "beforeend");
        this.innerHTML += html;
      },
    };
    const playProgressEl = {
      innerHTML: '<span class="vjs-time-tooltip">0:00</span>',
      querySelector(sel) {
        return sel === ".vjs-scrubber-thumb" && this.innerHTML.includes("vjs-scrubber-thumb") ? {} : null;
      },
      insertAdjacentHTML(pos, html) {
        assert.equal(pos, "beforeend");
        this.innerHTML += html;
      },
    };
    const root = {
      querySelector(sel) {
        if (sel === ".vjs-loading-spinner") return spinnerEl;
        if (sel === ".vjs-play-progress") return playProgressEl;
        return null;
      },
    };
    const player = { el: () => root };

    _mountVjsDuotoneIcons(player);
    _mountVjsDuotoneIcons(player);

    assert.match(spinnerEl.innerHTML, /<span class="vjs-control-text">Video Player is loading\.<\/span>/);
    const occurrences = spinnerEl.innerHTML.match(/pz-spinner-svg/g) ?? [];
    assert.equal(occurrences.length, 1, "PLAYZI_SPINNER_SVG should be mounted exactly once");

    assert.match(playProgressEl.innerHTML, /<span class="vjs-time-tooltip">0:00<\/span>/);
    const scrubberOccurrences = playProgressEl.innerHTML.match(/vjs-scrubber-thumb/g) ?? [];
    assert.equal(scrubberOccurrences.length, 1, "vjs-scrubber-thumb should be mounted exactly once");
    const svgOccurrences = playProgressEl.innerHTML.match(/music-scrubber-svg/g) ?? [];
    assert.equal(svgOccurrences.length, 1, "music-scrubber-svg should be mounted exactly once");
  } finally {
    if (prevWindow === undefined) delete globalThis.window;
    else globalThis.window = prevWindow;
    if (prevLocation === undefined) delete globalThis.location;
    else globalThis.location = prevLocation;
    if (prevLocalStorage === undefined) delete globalThis.localStorage;
    else {
      Object.defineProperty(globalThis, "localStorage", {
        configurable: true,
        value: prevLocalStorage,
      });
    }
    if (prevDocument === undefined) delete globalThis.document;
    else globalThis.document = prevDocument;
  }
});

test("COMPANION_SPINNER_SVG uses the shared spinner classes and mascot emblem", () => {
  assertValidDuotoneSvg(COMPANION_SPINNER_SVG, "COMPANION_SPINNER_SVG", "0 0 48 48");
  assert.match(COMPANION_SPINNER_SVG, /pz-spinner-svg/);
  assert.match(COMPANION_SPINNER_SVG, /pz-spinner-orbit/);
  assert.match(COMPANION_SPINNER_SVG, /pz-spinner-emblem/);
  assert.doesNotMatch(COMPANION_SPINNER_SVG, /--scrubber-face/);
});
