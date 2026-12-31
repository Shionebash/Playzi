import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import test from "node:test";
import { PLAYER_ICONS } from "../static/js/icons.js";

const readStatic = (rel) => readFileSync(new URL(`../static/${rel}`, import.meta.url), "utf8");

test("PLAYER_ICONS.video(14) returns a valid SVG distinct from headphones", () => {
  const videoSvg = PLAYER_ICONS.video(14);
  const hpSvg = PLAYER_ICONS.headphones(14);
  assert.match(videoSvg, /^<svg\b[\s\S]*<\/svg>$/);
  assert.match(videoSvg, /viewBox="0 0 24 24"/);
  assert.match(videoSvg, /pz-ico-accent/);
  assert.notEqual(videoSvg, hpSvg);
});

test("openWatchQueue initializes audioOnly from sourceContext === 'music'", async () => {
  const engine = readStatic("js/player/engine.js");
  const start = engine.indexOf("export async function openWatchQueue");
  const end = engine.indexOf("let _ytWatchSession");
  const fnSource = engine.slice(start, end).replace("export ", "") + "\nopenWatchQueue";
  const state = { player: { _loadingId: 0 }, party: null };
  const synced = [];
  const openWatchQueue = runInNewContext(fnSource, {
    state,
    _isExpandablePlaylistOrMix: () => false,
    _extractVideoIdFromUrl: () => "",
    _resetQueueAddedTracking() {},
    _itemToQueueEntry: (x) => ({ ...x }),
    _syncRustQueue: (path, payload) => synced.push([path, payload]),
    setView() {},
    loadWebPlayerItem: async () => {},
    toast() {},
  });

  await openWatchQueue([{ url: "https://music.youtube.com/watch?v=abc123def45", title: "Song" }], 0, "music");
  assert.equal(state.player.sourceContext, "music");
  assert.equal(state.player.audioOnly, true);
  assert.equal(synced.at(-1)[0], "/api/queue/set");
  assert.equal(synced.at(-1)[1].audioOnly, true);

  await openWatchQueue([{ url: "https://www.youtube.com/watch?v=xyz987uvw65", title: "Video" }], 0, "search");
  assert.equal(state.player.sourceContext, "search");
  assert.equal(state.player.audioOnly, false);
  assert.equal(synced.at(-1)[1].audioOnly, false);
});

test("watch_ui shows 'Ver video' with video icon for YT Music songs and hides toggle for local audio", () => {
  const watchUi = readStatic("js/player/watch_ui.js");
  const helpersStart = watchUi.indexOf("function _canToggleVideoMode");
  const renderStart = watchUi.indexOf("export function renderWatch");
  const metaStart = watchUi.indexOf("const toggleBtn = $(\"#toggleAudioOnly\");");
  const metaEnd = watchUi.indexOf("if (statusEl)", metaStart);
  const toggleBtn = {
    hidden: false,
    dataset: {},
    innerHTML: "",
    title: "",
    attrs: {},
    setAttribute(k, v) { this.attrs[k] = v; },
  };
  const state = {
    player: {
      sourceContext: "music",
      audioOnly: true,
      index: 0,
      queue: [{ url: "https://music.youtube.com/watch?v=abc123def45", title: "Song" }],
      current: { url: "https://music.youtube.com/watch?v=abc123def45", title: "Song" },
      repeat: "none",
      shuffle: false,
      autoplay: false,
      pipMode: false,
      nativeGeneration: 0,
    },
  };
  const ctx = runInNewContext(
    watchUi.slice(helpersStart, renderStart) +
      "\nfunction _syncToggle(item) {\n" +
      watchUi.slice(metaStart, metaEnd) +
      "\n}\n({ _canToggleVideoMode, _audioOnlyToggleConfig, _musicLayoutHtml, _syncToggle })",
    {
      state,
      PLAYER_ICONS,
      MASCOT_SCRUBBER_SVG: "",
      _MORE_ICON: () => "",
      _getSavedVolumeState: () => ({ volume: 1, muted: false }),
      _volIconSvg: () => "",
      _watchTopbarHtml: () => "",
      _watchSidebarHtml: () => "",
      isEqEnabled: () => false,
      $: (sel) => (sel === "#toggleAudioOnly" ? toggleBtn : null),
    },
  );

  const ytMusicSong = { url: "https://music.youtube.com/watch?v=abc123def45", title: "Song" };
  const localSong = { url: "http://127.0.0.1:8080/media/song.mp3", isLocal: true, title: "Local" };
  const filePathSong = { url: "C:\\Music\\song.mp3", title: "File" };

  assert.equal(ctx._canToggleVideoMode(ytMusicSong), true);
  assert.equal(ctx._canToggleVideoMode(localSong), false);
  assert.equal(ctx._canToggleVideoMode(filePathSong), false);

  const html = ctx._musicLayoutHtml();
  assert.match(html, /id="toggleAudioOnly"[^>]*data-mode="video"/);
  assert.match(html, /Ver video/);
  assert.ok(html.includes(PLAYER_ICONS.video(14)));
  assert.doesNotMatch(html, /id="toggleAudioOnly"[^>]*hidden/);

  state.player.current = ytMusicSong;
  state.player.audioOnly = true;
  ctx._syncToggle(ytMusicSong);
  assert.equal(toggleBtn.hidden, false);
  assert.equal(toggleBtn.dataset.mode, "video");
  assert.equal(toggleBtn.innerHTML, ctx._audioOnlyToggleConfig(true).html);
  assert.equal(toggleBtn.attrs["aria-label"], "Ver video");

  state.player.audioOnly = false;
  ctx._syncToggle(ytMusicSong);
  assert.equal(toggleBtn.dataset.mode, "audio");
  assert.equal(toggleBtn.innerHTML, ctx._audioOnlyToggleConfig(false).html);
  assert.equal(toggleBtn.attrs["aria-label"], "Solo audio");

  ctx._syncToggle(localSong);
  assert.equal(toggleBtn.hidden, true);
});

test("styles.css enforces [hidden] and aligns .watch-mode-group pills cleanly", () => {
  const css = readStatic("styles.css");
  assert.match(css, /\[hidden\]\s*\{\s*display:\s*none\s*!important;\s*\}/);
  const groupBlock = css.slice(css.indexOf(".watch-mode-group .btn {"), css.indexOf(".watch-more-btn"));
  assert.match(groupBlock, /background:\s*transparent/);
  assert.match(groupBlock, /box-shadow:\s*none/);
  assert.match(groupBlock, /height:\s*30px/);
});
