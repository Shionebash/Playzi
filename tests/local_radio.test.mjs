import test from "node:test";
import { setImmediate } from "node:timers/promises";
import assert from "node:assert/strict";

function setupDom() {
  const musicView = { innerHTML: "" };
  const radioRoot = { innerHTML: "" };
  const _mkEl = () => ({
    innerHTML: "",
    textContent: "",
    className: "",
    classList: { add() {}, remove() {}, toggle() {}, contains: () => false },
    setAttribute() {},
    addEventListener() {},
    appendChild() {},
    remove() {},
  });
  const toastElement = {
    classList: { add() {}, remove() {} },
    style: {},
    textContent: "",
    querySelectorAll: () => [],
    querySelector: () => null,
    appendChild() {},
    insertAdjacentHTML() {},
  };
  const elements = new Map();

  globalThis.window = new EventTarget();
  globalThis.localStorage = { getItem: () => null, setItem() {} };
  globalThis.document = Object.assign(new EventTarget(), {
    createElement: _mkEl,
    querySelector: (s) => {
      if (s === "#view-music") return musicView;
      if (s === "#local-radio-root") return radioRoot;
      if (s === "#toast") return toastElement;
      if (s === "#view-watch video") return elements.get("watchVideo") || null;
      return null;
    },
    querySelectorAll: () => [],
    getElementById: (id) => {
      if (id === "local-radio-root") return radioRoot;
      return elements.get(id) || null;
    },
    body: { classList: { contains: () => false, toggle: () => false, add() {}, remove() {} } },
  });

  return { musicView, radioRoot, toastElement, elements };
}

function dispatchRadioClick(dataset) {
  const event = new Event("click");
  const button = { dataset, disabled: false };
  Object.defineProperty(event, "target", {
    value: { closest: (sel) => (sel === "[data-radio]" ? button : null) },
  });
  document.dispatchEvent(event);
  return button;
}

test("Local radio & weekly rediscovery render in Music view and handle actions", async () => {
  const { musicView, radioRoot } = setupDom();
  const { api } = await import("../static/js/api.js");
  const { state } = await import("../static/js/state.js");
  const { toast } = await import("../static/js/utils.js");
  const { renderMusic } = await import("../static/js/views/library.js");
  const { refreshLocalRadio } = await import("../static/js/views/local_radio.js");

  const calls = [];
  const makePayload = (overrides = {}) => ({
    title: "Tu radio de la noche",
    timeSlot: "night",
    learningPaused: false,
    items: [
      {
        itemKey: "vid:abc123",
        artistKey: "artist:band",
        videoId: "abc123",
        title: "Midnight Song",
        channel: "Night Band",
        url: "https://www.youtube.com/watch?v=abc123",
        thumbUrl: "https://example.org/thumb.jpg",
        durationSecs: 210,
        score: 6,
        reason: "La escuchas seguido de noche",
        signals: [],
        feedback: null,
        isFavorite: true,
      },
    ],
    rediscovery: {
      weekKey: "2026-W51",
      generatedAt: "2026-12-19T22:00:00Z",
      items: [
        {
          itemKey: "vid:old999",
          artistKey: "artist:retro",
          videoId: "old999",
          title: "Old Gem",
          channel: "Retro Artist",
          url: "https://www.youtube.com/watch?v=old999",
          thumbUrl: "",
          durationSecs: 185,
          reason: "Hace 52 días que no la escuchas",
          daysSinceLastPlayed: 52,
          goodListens: 3,
        },
      ],
    },
    ...overrides,
  });

  api.get = async (path) => {
    calls.push(["GET", path]);
    if (path === "/api/music/local-radio") return makePayload();
    if (path === "/api/playlists") {
      return { items: [{ id: "pl-1", name: "Redescubrimiento 2026-W51", items: [] }] };
    }
    throw new Error(`Unexpected GET ${path}`);
  };
  api.post = async (path, body) => {
    calls.push(["POST", path, body]);
    if (path === "/api/music/local-radio/feedback") {
      if (body.signal === "exclude") return makePayload({ items: [] });
      return makePayload({
        items: [{ ...makePayload().items[0], feedback: body.signal }],
      });
    }
    if (path === "/api/music/local-radio/learning") {
      return makePayload({ learningPaused: body.paused });
    }
    if (path === "/api/music/local-radio/reset") {
      return makePayload({ title: "Tu radio de la noche (reiniciada)", items: [] });
    }
    if (path === "/api/music/rediscovery/save-playlist") {
      return { ok: true, playlist: { id: "pl-1", name: "Redescubrimiento 2026-W51" } };
    }
    throw new Error(`Unexpected POST ${path}`);
  };

  try {
    state.musicRecommendations = [];
    state.musicPlaylists = [];
    state.library = [];
    state.playlists = [];

    renderMusic();
    await setImmediate();
    await refreshLocalRadio();

    assert.match(musicView.innerHTML, /id="local-radio-root"/);
    assert.match(radioRoot.innerHTML, /local-radio-shelf/);
    assert.match(radioRoot.innerHTML, /Tu radio de la noche/);
    assert.match(radioRoot.innerHTML, /Redescubrimiento semanal/);
    assert.match(radioRoot.innerHTML, /2026-W51/);
    assert.doesNotMatch(radioRoot.innerHTML, /Midnight Song/);
    assert.doesNotMatch(radioRoot.innerHTML, /Old Gem/);

    dispatchRadioClick({ radio: "open-radio" });
    await setImmediate();
    assert.match(radioRoot.innerHTML, /local-radio-drawer/);
    assert.match(radioRoot.innerHTML, /Midnight Song/);
    assert.match(radioRoot.innerHTML, /La escuchas seguido de noche/);
    assert.doesNotMatch(radioRoot.innerHTML, /Old Gem/);

    dispatchRadioClick({ radio: "more", itemKey: "vid:abc123", artistKey: "artist:band" });
    await setImmediate();
    assert.deepEqual(calls.at(-1), [
      "POST",
      "/api/music/local-radio/feedback",
      { itemKey: "vid:abc123", artistKey: "artist:band", signal: "more" },
    ]);
    assert.match(radioRoot.innerHTML, /data-radio="more"[^>]*aria-pressed="true"/);

    dispatchRadioClick({ radio: "less", itemKey: "vid:abc123", artistKey: "artist:band" });
    await setImmediate();
    assert.deepEqual(calls.at(-1), [
      "POST",
      "/api/music/local-radio/feedback",
      { itemKey: "vid:abc123", artistKey: "artist:band", signal: "less" },
    ]);
    assert.match(radioRoot.innerHTML, /data-radio="less"[^>]*aria-pressed="true"/);

    dispatchRadioClick({ radio: "toggle-learning" });
    await setImmediate();
    assert.deepEqual(calls.at(-1), [
      "POST",
      "/api/music/local-radio/learning",
      { paused: true },
    ]);
    assert.match(radioRoot.innerHTML, /Reanudar aprendizaje/);

    dispatchRadioClick({ radio: "exclude", itemKey: "vid:abc123", artistKey: "artist:band" });
    await setImmediate();
    assert.deepEqual(calls.at(-1), [
      "POST",
      "/api/music/local-radio/feedback",
      { itemKey: "vid:abc123", artistKey: "artist:band", signal: "exclude" },
    ]);
    assert.doesNotMatch(radioRoot.innerHTML, /Midnight Song/);

    dispatchRadioClick({ radio: "reset-learning" });
    await setImmediate();
    assert.deepEqual(calls.at(-1), ["POST", "/api/music/local-radio/reset", {}]);
    assert.match(radioRoot.innerHTML, /reiniciada/);

    dispatchRadioClick({ radio: "open-rediscovery" });
    await setImmediate();
    assert.match(radioRoot.innerHTML, /local-radio-drawer/);
    assert.match(radioRoot.innerHTML, /Old Gem/);

    dispatchRadioClick({ radio: "save-rediscovery" });
    await setImmediate();
    assert.equal(state.playlists.length, 1);
    assert.equal(state.playlists[0].name, "Redescubrimiento 2026-W51");

    dispatchRadioClick({ radio: "close-panel" });
    await setImmediate();
    assert.doesNotMatch(radioRoot.innerHTML, /local-radio-drawer/);
    assert.doesNotMatch(radioRoot.innerHTML, /Midnight Song/);
    assert.doesNotMatch(radioRoot.innerHTML, /Old Gem/);
  } finally {
    clearTimeout(toast.timer);
  }
});

test("stats tracker reports exact endReason values without duplicates", async () => {
  const { elements } = setupDom();
  const { api } = await import("../static/js/api.js");
  const { state } = await import("../static/js/state.js");
  const { toast } = await import("../static/js/utils.js");
  const {
    markDeviceChangeWindow,
    reportTrackTransition,
    startPlayEventTracker,
    stopPlayEventTracker,
  } = await import("../static/js/views/stats.js");

  const events = [];
  api.post = async (path, body) => {
    if (path === "/api/stats/play-event") events.push(body);
    return { ok: true };
  };

  const track = (id) => ({
    id,
    videoId: id,
    title: `Track ${id}`,
    channel: "Artist",
    url: `https://www.youtube.com/watch?v=${id}`,
    thumbnail: "https://example.org/t.jpg",
    durationSecs: 100,
    source: "music",
  });

  try {
    state.view = "music";

    // natural + duplicate suppression
    startPlayEventTracker();
    state.player.current = track("nat1");
    elements.set("webPlayerAudio", { paused: false, currentTime: 100, duration: 100 });
    assert.equal(reportTrackTransition("natural"), true);
    assert.equal(reportTrackTransition("skip"), false);
    assert.equal(events.length, 1);
    assert.equal(events[0].endReason, "natural");
    assert.equal(events[0].completed, true);
    stopPlayEventTracker();

    // skip (< 80% completed)
    startPlayEventTracker();
    state.player.current = track("skp1");
    elements.set("webPlayerAudio", { paused: false, currentTime: 25, duration: 100 });
    assert.equal(reportTrackTransition("skip"), true);
    assert.equal(events.at(-1).endReason, "skip");
    assert.equal(events.at(-1).completed, false);
    stopPlayEventTracker();

    // network_error
    startPlayEventTracker();
    state.player.current = track("err1");
    elements.set("webPlayerAudio", { paused: false, currentTime: 12, duration: 100 });
    assert.equal(reportTrackTransition("network_error"), true);
    assert.equal(events.at(-1).endReason, "network_error");
    assert.equal(events.at(-1).completed, false);
    stopPlayEventTracker();

    // device_change window upgrades network_error -> device_change
    startPlayEventTracker();
    state.player.current = track("dev1");
    elements.delete("webPlayerAudio");
    state.player.libmpvState = { playing: true, positionSecs: 40, durationSecs: 120 };
    markDeviceChangeWindow();
    assert.equal(reportTrackTransition("network_error"), true);
    assert.equal(events.at(-1).endReason, "device_change");
    assert.equal(events.at(-1).completed, false);
    assert.equal(events.at(-1).listenedSecs, 40);
    state.player.libmpvState = null;
    stopPlayEventTracker();

    // beforeunload -> app_close
    startPlayEventTracker();
    state.player.current = track("cls1");
    elements.set("playziDeckB", { paused: false, currentTime: 18, duration: 90 });
    window.dispatchEvent(new Event("beforeunload"));
    assert.equal(events.at(-1).endReason, "app_close");
    assert.equal(events.at(-1).completed, false);
    assert.equal(events.at(-1).listenedSecs, 18);
  } finally {
    state.player.libmpvState = null;
    stopPlayEventTracker();
    clearTimeout(toast.timer);
  }
});

test("queue entries preserve and format durationText from durationSecs", async () => {
  const { readFileSync } = await import("node:fs");
  const localRadioSrc = readFileSync(new URL("../static/js/views/local_radio.js", import.meta.url), "utf8");
  const engineSrc = readFileSync(new URL("../static/js/player/engine.js", import.meta.url), "utf8");
  const watchUiSrc = readFileSync(new URL("../static/js/player/watch_ui.js", import.meta.url), "utf8");

  assert.match(localRadioSrc, /durationText:\s*\(rawText && rawText !== "--:--"\)\s*\?\s*rawText\s*:\s*\(hasDur \? _formatTime\(durSecs\) : ""\)/);
  assert.match(engineSrc, /durationSecs:\s*hasDur \? rawDur : 0/);
  assert.match(engineSrc, /state\.player\.current\.durationText = _formatTime\(pos\.duration\);\s*_updateWatchQueue\(\);/);
  assert.match(watchUiSrc, /const durSecs = Number\(item\.duration \|\| item\.durationSecs \|\| 0\);/);
});
