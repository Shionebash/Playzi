import assert from "node:assert/strict";
import test from "node:test";

import {
  buildCompanionContext,
  classifyAudioVibe,
  createCompanionMoodTracker,
  createSpontaneousScheduler,
  inferContentTone,
  normalizePresenceProfile,
  shouldAttachVisionFrame,
} from "../static/js/companion/presence_engine.js";

test("normalizePresenceProfile accepts aliases and defaults to balanced", () => {
  assert.equal(normalizePresenceProfile("eco"), "eco");
  assert.equal(normalizePresenceProfile("BAJO"), "eco");
  assert.equal(normalizePresenceProfile("alive"), "alive");
  assert.equal(normalizePresenceProfile("mayor"), "alive");
  assert.equal(normalizePresenceProfile("unknown"), "balanced");
  assert.equal(normalizePresenceProfile(""), "balanced");
});

test("classifyAudioVibe distinguishes calm, groovy, energetic, and intense", () => {
  assert.equal(classifyAudioVibe({ energy: 0.9, bass: 0.9, isPlaying: false }), null);
  assert.equal(classifyAudioVibe({ energy: 0.12, bass: 0.1, isPlaying: true }), "calm");
  assert.equal(classifyAudioVibe({ energy: 0.35, bass: 0.25, isPlaying: true }), "groovy");
  assert.equal(classifyAudioVibe({ energy: 0.6, bass: 0.45, isPlaying: true }), "energetic");
  assert.equal(classifyAudioVibe({ energy: 0.85, bass: 0.82, isPlaying: true }), "intense");
});

test("buildCompanionContext trims payload in eco mode and enriches in balanced/alive", () => {
  const track = { title: "Lagtrain", channel: "inabakumori", durationSecs: 250 };
  const details = {
    description: "A".repeat(420),
    chapters: [
      { startTime: 0, title: "Intro" },
      { startTime: 60, title: "Main Theme" },
      { startTime: 180, title: "Outro" },
    ],
  };
  const queue = [
    { title: "Prev Track", channel: "Artist 1" },
    track,
    { title: "Next Track", channel: "Artist 2" },
  ];

  const eco = buildCompanionContext({
    profile: "eco",
    track,
    videoDetails: details,
    positionSecs: 75,
    isPlaying: true,
    queue,
    queueIndex: 1,
    audioMetrics: { energy: 0.8, bass: 0.7 },
    playlists: [{ name: "Anime" }],
  });
  assert.equal(eco.presenceProfile, "eco");
  assert.equal(eco.mediaContext, undefined);

  const alive = buildCompanionContext({
    profile: "alive",
    track,
    videoDetails: details,
    positionSecs: 75,
    isPlaying: true,
    queue,
    queueIndex: 1,
    audioMetrics: { energy: 0.8, bass: 0.7 },
    currentLyric: "Line one",
    playlists: [{ name: "Anime" }],
  });
  assert.equal(alive.presenceProfile, "alive");
  assert.equal(alive.mediaContext.currentChapter, "Main Theme");
  assert.equal(alive.mediaContext.audioVibe, "intense");
  assert.equal(alive.mediaContext.recentTracks.length, 1);
  assert.equal(alive.mediaContext.upcomingTracks.length, 1);
  assert.ok(alive.mediaContext.descriptionSnippet.length <= 360);
  assert.equal(alive.mediaContext.lyricWindow, "Line one");
});

test("createSpontaneousScheduler enforces eco silence, skip streaks, and cooldowns", () => {
  let now = 100_000;
  let profile = "eco";
  const fired = [];
  const sched = createSpontaneousScheduler({
    getProfile: () => profile,
    nowFn: () => now,
    onTrigger: (kind, meta) => fired.push({ kind, meta }),
  });

  // Eco never fires spontaneously.
  assert.equal(sched.notifyEvent("skip"), false);
  assert.equal(sched.notifyEvent("skip"), false);
  assert.equal(sched.notifyEvent("skip"), false);
  assert.equal(fired.length, 0);

  // Balanced fires on 3 skips and enforces 4-min cooldown.
  profile = "balanced";
  assert.equal(sched.notifyEvent("skip"), false);
  assert.equal(sched.notifyEvent("skip"), false);
  assert.equal(sched.notifyEvent("skip"), true);
  assert.equal(fired[0].kind, "spontaneous_skip");

  // Too soon -> blocked by cooldown.
  now += 60_000;
  assert.equal(sched.notifyEvent("radio_start"), false);
  assert.equal(fired.length, 1);

  // Past 4-min cooldown -> fires again.
  now += 200_000;
  assert.equal(sched.notifyEvent("radio_start"), true);
  assert.equal(fired[1].kind, "spontaneous_radio");

  // Alive quiet window after user chat.
  profile = "alive";
  now += 200_000;
  sched.markUserChat();
  assert.equal(sched.notifyEvent("replay"), false);
  assert.equal(sched.notifyEvent("replay"), false);
  assert.equal(fired.length, 2);

  now += 35_000;
  assert.equal(sched.notifyEvent("replay"), false);
  assert.equal(sched.notifyEvent("replay"), true);
  assert.equal(fired[2].kind, "spontaneous_replay");
});

test("buildCompanionContext passes captionWindow outside eco and gates vision intent", () => {
  const track = { title: "Podcast Ep 1", channel: "Host", durationSecs: 600 };
  const eco = buildCompanionContext({
    profile: "eco",
    track,
    captionWindow: "Texto transcrito del episodio",
  });
  assert.equal(eco.mediaContext, undefined);

  const balanced = buildCompanionContext({
    profile: "balanced",
    track,
    captionWindow: "C".repeat(700),
  });
  assert.ok(balanced.mediaContext.captionWindow.length <= 600);

  assert.equal(
    shouldAttachVisionFrame("¿qué ves en la pantalla?", { profile: "balanced", visionEnabled: true }),
    false,
  );
  assert.equal(
    shouldAttachVisionFrame("¿qué ves en la pantalla?", { profile: "alive", visionEnabled: false }),
    false,
  );
  assert.equal(
    shouldAttachVisionFrame("¿qué ves en la pantalla?", { profile: "alive", visionEnabled: true }),
    true,
  );
  assert.equal(
    shouldAttachVisionFrame("pon rock", { profile: "alive", visionEnabled: true }),
    false,
  );
  assert.equal(
    shouldAttachVisionFrame("", { profile: "alive", visionEnabled: true, triggerKind: "spontaneous_visual" }),
    true,
  );
});

test("createSpontaneousScheduler gates Watch-Along video events across eco, balanced, and alive", () => {
  let now = 500_000;
  let profile = "eco";
  const fired = [];
  const sched = createSpontaneousScheduler({
    getProfile: () => profile,
    nowFn: () => now,
    onTrigger: (kind, meta) => fired.push({ kind, meta }),
  });

  // Eco stays completely silent.
  assert.equal(sched.notifyEvent("video_watch_intro", { trackKey: "vid1", visionEnabled: true }), false);
  assert.equal(sched.notifyEvent("video_watch_milestone", { trackKey: "vid1" }), false);
  assert.equal(sched.notifyEvent("chapter_change", { trackKey: "vid1", chapterTitle: "Cap 2" }), false);
  assert.equal(fired.length, 0);

  // Balanced fires one video intro per track and blocks chapter comments.
  profile = "balanced";
  assert.equal(sched.notifyEvent("video_watch_intro", { trackKey: "vid1", visionEnabled: true }), true);
  assert.equal(fired[0].kind, "spontaneous_video_intro");

  now += 300_000;
  assert.equal(sched.notifyEvent("video_watch_intro", { trackKey: "vid1" }), false);
  assert.equal(sched.notifyEvent("chapter_change", { trackKey: "vid1", chapterTitle: "Cap 2" }), false);
  assert.equal(sched.notifyEvent("video_watch_milestone", { trackKey: "vid1" }), true);
  assert.equal(fired[1].kind, "spontaneous_video_milestone");

  // Alive upgrades intro/milestone to spontaneous_visual when visionEnabled and allows chapter comments.
  profile = "alive";
  now += 200_000;
  assert.equal(sched.notifyEvent("video_watch_intro", { trackKey: "vid2", visionEnabled: true }), true);
  assert.equal(fired[2].kind, "spontaneous_visual");

  now += 150_000;
  assert.equal(sched.notifyEvent("chapter_change", { trackKey: "vid2", chapterTitle: "Boss Fight" }), true);
  assert.equal(fired[3].kind, "spontaneous_chapter");
});

test("inferContentTone and createCompanionMoodTracker sustain coherent mood across media and turns", () => {
  const serious = inferContentTone({
    track: { title: "Análisis profundo de la historia económica", channel: "Ensayos" },
    audioOnly: false,
    isPlaying: true,
    audioVibe: "calm",
  });
  assert.equal(serious.mood, "focus");
  assert.match(serious.tone, /serio/);

  const upbeat = inferContentTone({
    track: { title: "Opening Remix", channel: "DJ" },
    audioOnly: true,
    isPlaying: true,
    audioVibe: "energetic",
  });
  assert.equal(upbeat.mood, "hype");
  assert.match(upbeat.tone, /alegre/);

  let now = 1_000_000;
  const tracker = createCompanionMoodTracker({ nowFn: () => now });
  const s1 = tracker.syncMediaContext({
    track: { url: "v1", title: "Opening Remix" },
    audioOnly: true,
    isPlaying: true,
    audioVibe: "energetic",
  });
  assert.equal(s1.currentMood, "hype");

  // Assistant turn holds tone for the same track within hold window.
  const s2 = tracker.recordAssistantTurn({ mood: "chill", text: "Qué buena calma" });
  assert.equal(s2.currentMood, "chill");
  now += 30_000;
  const held = tracker.syncMediaContext({
    track: { url: "v1", title: "Opening Remix" },
    audioOnly: true,
    isPlaying: true,
    audioVibe: "energetic",
  });
  assert.equal(held.currentMood, "chill");

  // Switching to a serious video updates tone naturally immediately.
  const s3 = tracker.syncMediaContext({
    track: { url: "v2", title: "Documental de ciencia y tecnología" },
    audioOnly: false,
    isPlaying: true,
    audioVibe: "calm",
  });
  assert.equal(s3.currentMood, "focus");
  assert.match(s3.recentMoodArc, /hype.*chill.*focus/);
});
