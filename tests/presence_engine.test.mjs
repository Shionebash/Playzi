import assert from "node:assert/strict";
import test from "node:test";

import {
  buildCompanionContext,
  classifyAudioVibe,
  createVideoMemory,
  localVideoSummary,
  videoFormat,
  createCompanionMoodTracker,
  createSessionInteraction,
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
    shouldAttachVisionFrame("¿qué te parece la canción?", { profile: "alive", visionEnabled: true }),
    false,
  );
  assert.equal(
    shouldAttachVisionFrame("siguiente tema", { profile: "alive", visionEnabled: true }),
    false,
  );
  for (const query of [
    "¿de qué color es esto?",
    "¿cómo se ve la escena?",
    "¿quién sale ahí?",
    "what color is the cover?",
    "¿qué dice el cartel?",
    "mira la pantalla",
    "look at the screen",
  ]) {
    assert.equal(
      shouldAttachVisionFrame(query, { profile: "alive", visionEnabled: true }),
      true,
      `expected vision intent for: ${query}`,
    );
  }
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
test("video evidence separates news, commentary and tutorials from energetic audio", () => {
  for (const title of ["Noticias sobre xQc copiando juegos con IA", "Noticia sobre xQc"]) {
    assert.equal(videoFormat(title), "noticia o reportaje");
  }
  assert.equal(videoFormat("Baity reacciona a un tutorial"), "comentario o reacción");
  assert.equal(videoFormat("Tutorial paso a paso"), "posible tutorial");
  const track = {title:"xQc copia juegos con IA",channel:"BaityLive"};
  assert.equal(videoFormat(track.title), "indeterminado");
  assert.equal(inferContentTone({track, audioOnly:false, isPlaying:true, audioVibe:"energetic"}).mood, "focus");
  const ctx = buildCompanionContext({profile:"alive", track, positionSecs:10,
    videoDetails:{chapters:[{start:0,title:"Noticias"},{start:30,title:"Desenlace"}]}});
  assert.equal(ctx.mediaContext.videoFormat, "noticia o reportaje");
  assert.ok(!JSON.stringify(ctx).includes("Desenlace"));
});

test("same-video evidence is bounded and separate from comments, invalidated on seek or change", () => {
  const memory = createVideoMemory();
  const token = memory.observe("A", 0, 0);
  for (let i=0; i<8; i++) {
    memory.observe("A", i*35, i*35000);
    memory.capture(token, i*35, "frase " + i);
    memory.comment(token, "respuesta " + i);
  }
  memory.observe("A", 265, 265000);
  const ctx = memory.context({});
  assert.equal(ctx.narrative.length, 4);
  assert.equal(ctx.narrative[0], "0s: frase 0");
  assert.deepEqual(ctx.previousComments, ["respuesta 6","respuesta 7"]);
  const after = memory.observe("A", 50, 266000);
  memory.capture(token, 20, "tardía");
  assert.deepEqual(memory.context({}), {narrative:[],previousComments:[]});
  memory.comment(after, "anterior");
  memory.observe("A", 500, 267000);
  assert.deepEqual(memory.context({}).previousComments, []);
  memory.comment(memory.current(), "A");
  memory.observe("B", 500, 268000);
  assert.deepEqual(memory.context({}).previousComments, []);
});
test("interaction strength fades, respects boundaries and invalidates stale reactions", () => {
  let now = 0;
  const state = createSessionInteraction(() => now);
  const turn = state.user("compliment","eres linda");
  state.reacted(turn, "flustered",true);
  assert.equal(state.snapshot().signal,"warmth");
  const first = state.intensity("smug");
  now += 1000;
  const next = state.user("affection","te quiero");
  assert.ok(state.intensity("smug") > first);
  state.reacted(next, "smug",true);
  now += 91000;
  assert.equal(state.ready(),true);
  state.consume();
  assert.equal(state.ready(),false);
  now += 6*60000;
  assert.equal(state.snapshot().strength,0);
  assert.equal(state.snapshot().expression,"");
  state.user("sad","estoy triste");
  assert.ok(state.snapshot().returning);
  assert.equal(state.snapshot().signal,"difficult");
  state.user("","No me interrumpas, por favor");
  state.reacted(next,"smug",true);
  assert.ok(state.quiet());
  assert.equal(state.snapshot().signal,"boundary");
  state.reset(true);
  assert.ok(state.quiet());
  state.user("","ya puedes hablar");
  assert.ok(!state.quiet());
  state.reset();
  assert.equal(state.snapshot().signal,"");
});

test("personal initiative only uses the alive scheduler, never during chat or cooldown", () => {
  let now = 0, profile = "balanced";
  const fired = [];
  const scheduler = createSpontaneousScheduler({getProfile:()=>profile,nowFn:()=>now,onTrigger:k=>fired.push(k)});
  assert.equal(scheduler.notifyEvent("personal"),false);
  profile = "alive";
  scheduler.markUserChat();
  assert.equal(scheduler.notifyEvent("personal"),false);
  now += 91000;
  assert.equal(scheduler.notifyEvent("personal"),true);
  assert.equal(scheduler.notifyEvent("personal"),false);
  assert.deepEqual(fired,["spontaneous_personal"]);
});

test("videoMemory tolerates live playback drift and deduplicates chapter-prefixed excerpts", () => {
  const memory = createVideoMemory();
  const token = memory.observe("vid", 30, 1000);
  memory.capture(token, 30.5, "Texto importante del vídeo", "Introducción");
  memory.observe("vid", 55, 25000);
  assert.equal(memory.context({ captionWindow: "nada relacionado" }).narrative.length, 1);
  assert.equal(memory.context({ captionWindow: "… Texto importante del vídeo …" }).narrative.length, 0);
});

test("localVideoSummary falls back to artist, clips with ellipsis and extracts clean description", () => {
  const track = { title: "A".repeat(160), artist: "B".repeat(75) };
  const out = localVideoSummary(track, {
    description: "https://example.com\n#tag #otro\n00:00 Intro\nEn este vídeo explicamos cómo funciona un motor de audio en Rust.",
  }, null, false, { preferDescription: true });
  assert.ok(out.includes("…"));
  assert.ok(out.includes("motor de audio en Rust"));
  assert.ok(!out.includes("https://"));
  const bare = localVideoSummary({ title: "Un día en Kioto", channel: "Ana" }, {}, null, false, { explainGap: true });
  assert.match(bare, /No tengo más detalles/);
});

test("session interaction leaves prefiero silencio alone and reports when already unpaused", () => {
  const s = createSessionInteraction(() => 1000);
  s.user("", "ya puedes hablar");
  assert.match(s.notice(), /ya estaban activos/);
  s.user("", "prefiero silencio");
  assert.equal(s.quiet(), false);
  assert.equal(s.notice(), "");
});

test("playback tone separates music videos, news and suspense at equal energy", () => {
  const tone = title => inferContentTone({ track: { title }, isPlaying: true, audioVibe: "energetic" });
  assert.equal(tone("Lagtrain (German Version) | Jinja Cover").mood, "hype");
  assert.equal(tone("Balada acústica (Video oficial)").mood, "chill");
  assert.match(tone("Noticias de última hora").tone, /serio/);
  assert.match(tone("Historias de terror").tone, /cauteloso/);
});
