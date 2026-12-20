import assert from "node:assert/strict";
import test from "node:test";

const prevWindow = globalThis.window;
const prevDocument = globalThis.document;
const prevLocalStorage = globalThis.localStorage;
globalThis.window = { addEventListener() {}, removeEventListener() {} };
globalThis.document = {
  addEventListener() {},
  removeEventListener() {},
  querySelector() { return null; },
  querySelectorAll() { return []; },
  getElementById() { return null; },
  documentElement: { dataset: {} },
};
Object.defineProperty(globalThis, "localStorage", {
  configurable: true,
  value: {
    getItem: () => null,
    setItem: () => {},
    removeItem: () => {},
  },
});

const {
  canonicalHistoryKey,
  dedupeHistoryItems,
  deriveThumbnail,
  extractYoutubeVideoId,
  isPlayableHistoryItem,
} = await import("../static/js/utils.js");

if (prevWindow === undefined) delete globalThis.window;
else globalThis.window = prevWindow;
if (prevDocument === undefined) delete globalThis.document;
else globalThis.document = prevDocument;
if (prevLocalStorage === undefined) delete globalThis.localStorage;
else {
  Object.defineProperty(globalThis, "localStorage", {
    configurable: true,
    value: prevLocalStorage,
  });
}

test("extractYoutubeVideoId and deriveThumbnail handle watch, music, short, live and embed URLs", () => {
  const variants = [
    "https://www.youtube.com/watch?v=dQw4w9WgXcQ",
    "https://music.youtube.com/watch?v=dQw4w9WgXcQ&list=RDAMVMdQw4w9WgXcQ&t=30",
    "https://youtu.be/dQw4w9WgXcQ?si=xyz",
    "https://www.youtube.com/shorts/dQw4w9WgXcQ",
    "https://www.youtube.com/live/dQw4w9WgXcQ?feature=share",
    "https://www.youtube.com/embed/dQw4w9WgXcQ",
  ];
  for (const url of variants) {
    assert.equal(extractYoutubeVideoId(url), "dQw4w9WgXcQ", `id failed for ${url}`);
    assert.equal(
      deriveThumbnail(url),
      "https://i.ytimg.com/vi/dQw4w9WgXcQ/hqdefault.jpg",
      `thumb failed for ${url}`,
    );
  }
  assert.equal(extractYoutubeVideoId("https://www.youtube.com/playlist?list=PL123456"), "");
  assert.equal(deriveThumbnail("https://www.youtube.com/playlist?list=PL123456"), "");
});

test("canonicalHistoryKey normalizes YouTube variants, playlists, URLs and local paths", () => {
  assert.equal(
    canonicalHistoryKey({ url: "https://music.youtube.com/watch?v=aaaaaaaaaaa&list=RD1&t=9" }),
    "yt:aaaaaaaaaaa",
  );
  assert.equal(
    canonicalHistoryKey({ url: "https://youtu.be/aaaaaaaaaaa" }),
    "yt:aaaaaaaaaaa",
  );
  assert.equal(
    canonicalHistoryKey({ url: "https://www.youtube.com/playlist?list=PLabc_123" }),
    "ytpl:PLabc_123",
  );
  assert.equal(
    canonicalHistoryKey({ target: "C:\\Music\\Song.opus\\" }),
    "c:/music/song.opus",
  );
  assert.equal(
    canonicalHistoryKey({ url: "https://example.com/Path/#frag" }),
    "https://example.com/path",
  );
});

test("dedupeHistoryItems collapses A->B->A and merges missing metadata without clobbering titles", () => {
  const deduped = dedupeHistoryItems([
    {
      id: "h3",
      action: "play",
      url: "https://music.youtube.com/watch?v=aaaaaaaaaaa&list=RD1&t=5",
      title: "https://music.youtube.com/watch?v=aaaaaaaaaaa&list=RD1&t=5",
      thumbnail: "",
    },
    {
      id: "h2",
      action: "play",
      url: "https://www.youtube.com/watch?v=bbbbbbbbbbb",
      title: "Track B",
    },
    {
      id: "h1",
      action: "play",
      url: "https://www.youtube.com/watch?v=aaaaaaaaaaa",
      title: "Track A",
      channel: "Artist A",
      durationText: "3:40",
      thumbnail: "https://i.ytimg.com/vi/aaaaaaaaaaa/maxresdefault.jpg",
    },
  ]);

  assert.equal(deduped.length, 2);
  assert.equal(deduped[0].id, "h3");
  assert.equal(deduped[0].title, "Track A");
  assert.equal(deduped[0].channel, "Artist A");
  assert.equal(deduped[0].durationText, "3:40");
  assert.equal(deduped[0].thumbnail, "https://i.ytimg.com/vi/aaaaaaaaaaa/maxresdefault.jpg");
  assert.equal(deduped[1].title, "Track B");
});

test("isPlayableHistoryItem filters imports and non-playable playlist URLs", () => {
  assert.equal(isPlayableHistoryItem({ action: "import", url: "https://www.youtube.com/watch?v=aaaaaaaaaaa" }), false);
  assert.equal(isPlayableHistoryItem({ action: "play", url: "https://www.youtube.com/playlist?list=PL123" }), false);
  assert.equal(isPlayableHistoryItem({ action: "play", url: "https://music.youtube.com/browse?list=PL123" }), false);
  assert.equal(isPlayableHistoryItem({ action: "play", url: "" }), false);
  assert.equal(isPlayableHistoryItem({ action: "play", url: "https://www.youtube.com/watch?v=aaaaaaaaaaa" }), true);
  assert.equal(isPlayableHistoryItem({ action: "download", url: "https://youtu.be/bbbbbbbbbbb" }), true);
  assert.equal(isPlayableHistoryItem({ action: "play", target: "C:\\Music\\track.mp3" }), true);
});
