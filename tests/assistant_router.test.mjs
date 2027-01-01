import test from "node:test";
import assert from "node:assert/strict";

// Import directly without any DOM globals (window / document) to verify pure ESM contract.
import {
  buildContextualChips,
  detectQueryRecency,
  extractMusicQuerySlots,
  extractVideoQuerySlots,
  formatDjReply,
  getIntentCategory,
  INTENT_TAXONOMY,
  isConversationalTrackOpinion,
  isLikelyLlmRefusal,
  matchChannelIdentity,
  normalizeChannelIdentity,
  parseAssistantCommand,
  parsePublishedRecencyScore,
  pickBestSearchCandidate,
  rankSearchCandidates,
  scoreVideoTopicCoverage,
  selectFrequentUserPlaylist,
  stripAssistantSpeechMarkup,
} from "../static/js/companion/assistant_router.js";
import {
  createPushToTalkRecognizer,
  isSpeechRecognitionSupported,
  isSpeechSynthesisSupported,
  speakAudioBase64,
  speakDjReply,
  stopDjSpeech,
} from "../static/js/companion/assistant_voice.js";

test("empty and unknown inputs return unknown intent with confidence 0", () => {
  assert.deepEqual(parseAssistantCommand(""), { intent: "unknown", args: {}, confidence: 0 });
  assert.deepEqual(parseAssistantCommand("   ???  "), { intent: "unknown", args: {}, confidence: 0 });
  assert.equal(parseAssistantCommand("cuéntame un chiste de pingüinos").intent, "unknown");
});

test("watch_video intent in Spanish and English", () => {
  for (const phrase of ["ver video", "Pon el video", "mostrar video", "cambiar a video", "watch video", "video mode"]) {
    const res = parseAssistantCommand(phrase);
    assert.equal(res.intent, "watch_video", `expected watch_video for "${phrase}"`);
    assert.ok(res.confidence >= 0.9);
  }
});

test("audio_only intent in Spanish and English", () => {
  for (const phrase of ["solo audio", "modo audio", "quitar video", "ocultar video", "audio only", "hide video"]) {
    const res = parseAssistantCommand(phrase);
    assert.equal(res.intent, "audio_only", `expected audio_only for "${phrase}"`);
    assert.ok(res.confidence >= 0.9);
  }
});

test("local_radio intent including modo dj", () => {
  for (const phrase of ["pon la radio", "radio local", "mi radio", "modo dj", "pon radio", "play radio"]) {
    const res = parseAssistantCommand(phrase);
    assert.equal(res.intent, "local_radio", `expected local_radio for "${phrase}"`);
  }
});

test("track_radio intent takes precedence over local_radio with accents", () => {
  for (const phrase of ["mix de esta canción", "radio de esta cancion", "más como esta", "similar", "canciones parecidas", "more like this"]) {
    const res = parseAssistantCommand(phrase);
    assert.equal(res.intent, "track_radio", `expected track_radio for "${phrase}"`);
    assert.equal(res.args.query, undefined, `expected current-track radio for "${phrase}"`);
  }
});

test("seed-song track_radio captures query and preserves local_radio", () => {
  const rezero = parseAssistantCommand("crea una radio usando el opening de Re:Zero de la primera temporada");
  assert.equal(rezero.intent, "track_radio");
  assert.match(rezero.args.query, /opening de Re:Zero/i);
  assert.equal(rezero.preferLlm, true);

  const mix = parseAssistantCommand("haz un mix con Lagtrain de Jinja");
  assert.equal(mix.intent, "track_radio");
  assert.equal(mix.args.query, "Lagtrain de Jinja");

  const radioDe = parseAssistantCommand("pon la radio de Unravel");
  assert.equal(radioDe.intent, "track_radio");
  assert.equal(radioDe.args.query, "Unravel");

  const en = parseAssistantCommand("create a radio based on Redo by Konomi Suzuki");
  assert.equal(en.intent, "track_radio");
  assert.equal(en.args.query, "Redo by Konomi Suzuki");

  assert.equal(parseAssistantCommand("pon la radio local").intent, "local_radio");
  assert.equal(parseAssistantCommand("pon mi radio").intent, "local_radio");
});

test("rediscovery intent in Spanish and English", () => {
  for (const phrase of ["redescubrimiento", "redescubrir", "viejos favoritos", "rediscovery"]) {
    const res = parseAssistantCommand(phrase);
    assert.equal(res.intent, "rediscovery", `expected rediscovery for "${phrase}"`);
  }
});

test("playback_control covers play, pause, toggle, next, prev, replay, favorite", () => {
  assert.equal(parseAssistantCommand("pausa").args.action, "pause");
  assert.equal(parseAssistantCommand("reanudar").args.action, "play");
  assert.equal(parseAssistantCommand("play/pause").args.action, "toggle");
  assert.equal(parseAssistantCommand("siguiente canción").args.action, "next");
  assert.equal(parseAssistantCommand("anterior").args.action, "prev");
  assert.equal(parseAssistantCommand("repetir").args.action, "replay");
  assert.equal(parseAssistantCommand("añadir a favoritos").args.action, "favorite");
  assert.equal(parseAssistantCommand("save this track").args.action, "favorite");
});

test("volume parses delta, explicit level, mute, and unmute", () => {
  const up = parseAssistantCommand("sube el volumen");
  assert.equal(up.intent, "volume");
  assert.ok(up.args.delta > 0);

  const down = parseAssistantCommand("baja el volumen 15");
  assert.equal(down.intent, "volume");
  assert.equal(down.args.delta, -15);

  const level = parseAssistantCommand("volumen al 40");
  assert.equal(level.intent, "volume");
  assert.equal(level.args.level, 40);

  const mute = parseAssistantCommand("silencio");
  assert.equal(mute.intent, "volume");
  assert.equal(mute.args.mute, true);

  const unmute = parseAssistantCommand("quitar silencio");
  assert.equal(unmute.intent, "volume");
  assert.equal(unmute.args.mute, false);
});

test("sleep_timer extracts minutes, hours, half hour, and cancel", () => {
  assert.deepEqual(parseAssistantCommand("pausa en 20 minutos").args, { minutes: 20 });
  assert.deepEqual(parseAssistantCommand("apagar en 1 hora").args, { minutes: 60 });
  assert.deepEqual(parseAssistantCommand("sleep timer 1 hora y 30 minutos").args, { minutes: 90 });
  assert.deepEqual(parseAssistantCommand("temporizador media hora").args, { minutes: 30 });
  assert.deepEqual(parseAssistantCommand("sleep timer 15").args, { minutes: 15 });
  assert.deepEqual(parseAssistantCommand("cancelar temporizador").args, { minutes: 0 });
});

test("eq_preset maps presets and off", () => {
  assert.deepEqual(parseAssistantCommand("ecualizador bass").args, { preset: "bass_boost" });
  assert.deepEqual(parseAssistantCommand("pon bajos").args, { preset: "bass_boost" });
  assert.deepEqual(parseAssistantCommand("ecualizador rock").args, { preset: "rock" });
  assert.deepEqual(parseAssistantCommand("ecualizador vocal").args, { preset: "vocal" });
  assert.deepEqual(parseAssistantCommand("ecualizador pop").args, { preset: "pop" });
  assert.deepEqual(parseAssistantCommand("ecualizador flat").args, { preset: "flat" });
  assert.deepEqual(parseAssistantCommand("ecualizador off").args, { preset: "off" });
  assert.deepEqual(parseAssistantCommand("desactivar ecualizador").args, { preset: "off" });
});

test("offline_mode handles enable and exit", () => {
  assert.deepEqual(parseAssistantCommand("modo offline").args, { enabled: true });
  assert.deepEqual(parseAssistantCommand("sin conexión").args, { enabled: true });
  assert.deepEqual(parseAssistantCommand("salir de offline").args, { enabled: false });
  assert.deepEqual(parseAssistantCommand("go online").args, { enabled: false });
});

test("open_party intent in Spanish and English", () => {
  assert.equal(parseAssistantCommand("party").intent, "open_party");
  assert.equal(parseAssistantCommand("sala compartida").intent, "open_party");
  assert.equal(parseAssistantCommand("modo fiesta").intent, "open_party");
});

test("theme intent supports light, dark, and toggle", () => {
  assert.deepEqual(parseAssistantCommand("tema claro").args, { mode: "light" });
  assert.deepEqual(parseAssistantCommand("modo oscuro").args, { mode: "dark" });
  assert.deepEqual(parseAssistantCommand("cambiar tema").args, { mode: "toggle" });
});

test("personality_preset supports auto, dj, chill, playful, focus", () => {
  assert.deepEqual(parseAssistantCommand("modo automático").args, { preset: "auto" });
  assert.deepEqual(parseAssistantCommand("personalidad dj").args, { preset: "dj" });
  assert.deepEqual(parseAssistantCommand("modo chill").args, { preset: "chill" });
  assert.deepEqual(parseAssistantCommand("sé más expresiva").args, { preset: "playful" });
  assert.deepEqual(parseAssistantCommand("modo focus").args, { preset: "focus" });
});

test("fuzzy play_playlist matches playlist ignoring accents and minor typos", () => {
  const ctx = {
    playlists: [
      { id: "pl-1", name: "Música de Noche" },
      { id: "pl-2", name: "Gimnasio Power" },
    ],
  };
  const exact = parseAssistantCommand("pon mi playlist musica de noche", ctx);
  assert.equal(exact.intent, "play_playlist");
  assert.equal(exact.matchedName, "Música de Noche");
  assert.equal(exact.args.id, "pl-1");

  const typo = parseAssistantCommand("pon gimnacio power", ctx);
  assert.equal(typo.intent, "play_playlist");
  assert.equal(typo.matchedName, "Gimnasio Power");
});

test("fuzzy play_library matches library track before falling back to search", () => {
  const ctx = {
    library: [
      { id: "tr-1", title: "Bohemian Rhapsody", channel: "Queen" },
      { id: "tr-2", title: "Persiana Americana", channel: "Soda Stereo" },
    ],
  };
  const hit = parseAssistantCommand("reproduce persiana americana", ctx);
  assert.equal(hit.intent, "play_library");
  assert.equal(hit.matchedName, "Persiana Americana");
  assert.equal(hit.args.id, "tr-2");

  const miss = parseAssistantCommand("pon una canción totalmente desconocida xyz", ctx);
  assert.equal(miss.intent, "search_music");
  assert.equal(miss.args.query, "una canción totalmente desconocida xyz");
});

test("search_video and search_music extract preserved queries", () => {
  const vid = parseAssistantCommand("pon videos de Daft Punk en vivo");
  assert.equal(vid.intent, "search_video");
  assert.equal(vid.args.query, "Daft Punk en vivo");

  const mus = parseAssistantCommand("pon música de Café Tacvba");
  assert.equal(mus.intent, "search_music");
  assert.equal(mus.args.query, "Café Tacvba");

  const search = parseAssistantCommand("busca Radiohead Creep");
  assert.equal(search.intent, "search_music");
  assert.equal(search.args.query, "Radiohead Creep");
});

test("buildContextualChips returns exact ordering and late-night chill swap", () => {
  const dayNoTrack = buildContextualChips({ audioOnly: false, hasCurrentTrack: false, hourOfDay: 14 });
  assert.deepEqual(
    dayNoTrack.map((c) => c.id),
    ["audio_only", "local_radio", "rediscovery"]
  );
  assert.ok(dayNoTrack.every((c) => c.id && c.label && c.intent && c.text));

  const nightWithTrack = buildContextualChips({
    audioOnly: true,
    hasCurrentTrack: true,
    hourOfDay: 23,
    personalityPreset: "auto",
  });
  assert.equal(nightWithTrack.length, 4);
  assert.deepEqual(
    nightWithTrack.map((c) => c.id),
    ["watch_video", "local_radio", "track_radio", "chill"]
  );

  const alreadyChillNight = buildContextualChips({
    audioOnly: false,
    hasCurrentTrack: true,
    hourOfDay: 2,
    personalityPreset: "chill",
  });
  assert.equal(alreadyChillNight[3].id, "rediscovery");
});

test("formatDjReply grounds Spanish replies in real track, playlist, count, and timer data", () => {
  const radio = formatDjReply({ intent: "local_radio", args: {} }, { count: 12 });
  assert.match(radio.reply, /12/);
  assert.equal(radio.mood, "hype");
  assert.ok(radio.emoji);

  const pl = formatDjReply(
    { intent: "play_playlist", matchedName: "Ruta Nocturna", args: {} },
    { playlistName: "Ruta Nocturna", count: 8 }
  );
  assert.match(pl.reply, /Ruta Nocturna/);
  assert.match(pl.reply, /8/);

  const timer = formatDjReply({ intent: "sleep_timer", args: { minutes: 25 } });
  assert.match(timer.reply, /25/);
  assert.equal(timer.mood, "sleep");

  const track = formatDjReply({ intent: "watch_video", args: {} }, { track: { title: "Bocanada" } });
  assert.match(track.reply, /Bocanada/);
});

test("assistant_voice is lazy opt-in and safe without browser APIs", () => {
  assert.equal(isSpeechRecognitionSupported(), false);
  assert.equal(isSpeechSynthesisSupported(), false);
  assert.equal(speakDjReply("Hola", { enabled: false }), false);
  assert.equal(speakDjReply("Hola", { enabled: true }), false);

  let errSeen = null;
  const rec = createPushToTalkRecognizer({ onError: (e) => { errSeen = e; } });
  assert.equal(rec.start(), false);
  assert.ok(errSeen);
  rec.stop();
  rec.abort();
  stopDjSpeech();
});

test("speakDjReply selects es voice, emits pulses, and invokes onEnd once on cancel", () => {
  const prevSynth = globalThis.speechSynthesis;
  const prevUtterance = globalThis.SpeechSynthesisUtterance;

  let spoken = null;
  let canceled = 0;
  let started = 0;
  let ended = 0;
  const pulses = [];

  globalThis.SpeechSynthesisUtterance = class MockUtterance {
    constructor(text) {
      this.text = text;
      this.lang = "";
      this.voice = null;
      this.onstart = null;
      this.onboundary = null;
      this.onend = null;
      this.onerror = null;
    }
  };
  globalThis.speechSynthesis = {
    getVoices: () => [{ lang: "en-US", name: "En" }, { lang: "es-MX", name: "Es" }],
    speak: (u) => {
      spoken = u;
      u.onstart?.();
      u.onboundary?.();
    },
    cancel: () => {
      canceled += 1;
    },
  };

  try {
    assert.equal(isSpeechSynthesisSupported(), true);
    const ok = speakDjReply("Al aire tu radio", {
      enabled: true,
      lang: "es-ES",
      onStart: () => { started += 1; },
      onPulse: (lvl) => { pulses.push(lvl); },
      onEnd: () => { ended += 1; },
    });
    assert.equal(ok, true);
    assert.equal(spoken.voice.lang, "es-MX");
    assert.equal(started, 1);
    assert.ok(pulses.includes(0.9));

    stopDjSpeech();
    spoken.onend?.(); // duplicate callback must not fire onEnd twice
    assert.equal(canceled, 2); // once before speaking, once on stopDjSpeech
    assert.equal(ended, 1);
  } finally {
    globalThis.speechSynthesis = prevSynth;
    globalThis.SpeechSynthesisUtterance = prevUtterance;
  }
});

test("createPushToTalkRecognizer handles interim, final, and single onEnd cleanup", () => {
  const prevRec = globalThis.SpeechRecognition;
  let lastInst = null;
  let interimText = "";
  let finalText = "";
  let endCount = 0;

  globalThis.SpeechRecognition = class MockRecognition {
    constructor() {
      this.lang = "";
      this.continuous = true;
      this.interimResults = false;
      this.onresult = null;
      this.onerror = null;
      this.onend = null;
      this.stopped = false;
      this.aborted = false;
      lastInst = this;
    }
    start() {}
    stop() { this.stopped = true; this.onend?.(); }
    abort() { this.aborted = true; }
  };

  try {
    assert.equal(isSpeechRecognitionSupported(), true);
    const rec = createPushToTalkRecognizer({
      lang: "es-ES",
      onInterim: (t) => { interimText = t; },
      onFinal: (t) => { finalText = t; },
      onEnd: () => { endCount += 1; },
    });
    assert.equal(lastInst, null); // lazy: not instantiated until start()
    assert.equal(rec.start(), true);
    assert.equal(lastInst.continuous, false);
    assert.equal(lastInst.interimResults, true);
    assert.equal(lastInst.lang, "es-ES");

    lastInst.onresult({
      resultIndex: 0,
      results: [{ isFinal: false, 0: { transcript: "solo au" } }],
    });
    assert.equal(interimText, "solo au");

    lastInst.onresult({
      resultIndex: 0,
      results: [{ isFinal: true, 0: { transcript: "solo audio" } }],
    });
    assert.equal(finalText, "solo audio");

    const instRef = lastInst;
    rec.stop();
    rec.abort();
    assert.equal(instRef.stopped, true);
    assert.equal(endCount, 1);
  } finally {
    globalThis.SpeechRecognition = prevRec;
  }
});

test("watch_video accepts abrir/ir al video and search intents expose autoPlay flag", () => {
  assert.equal(parseAssistantCommand("abrir video").intent, "watch_video");
  assert.equal(parseAssistantCommand("ir al video").intent, "watch_video");

  const playVid = parseAssistantCommand("pon videos de Soda Stereo");
  assert.equal(playVid.intent, "search_video");
  assert.equal(playVid.args.autoPlay, true);

  const searchVid = parseAssistantCommand("busca videos de Soda Stereo");
  assert.equal(searchVid.intent, "search_video");
  assert.equal(searchVid.args.autoPlay, false);

  const playMus = parseAssistantCommand("pon música de Cerati");
  assert.equal(playMus.intent, "search_music");
  assert.equal(playMus.args.autoPlay, true);

  const searchMus = parseAssistantCommand("busca Cerati");
  assert.equal(searchMus.intent, "search_music");
  assert.equal(searchMus.args.autoPlay, false);
});

test("formatDjReply handles result.error, context.track, and stripAssistantSpeechMarkup", () => {
  const errReply = formatDjReply({ intent: "watch_video", args: {} }, { ok: false, error: "Sin pista activa." });
  assert.equal(errReply.reply, "Sin pista activa.");
  assert.equal(errReply.mood, "confused");

  const trackReply = formatDjReply({ intent: "watch_video", args: {} }, { ok: true }, { track: { title: "Crimen" } });
  assert.match(trackReply.reply, /Crimen/);

  assert.equal(
    stripAssistantSpeechMarkup("<think>secreto</think> [hype] **Hola** _mundo_ `ok`"),
    "Hola mundo ok"
  );
});

test("speakAudioBase64 handles empty input and drives Web Audio AnalyserNode lip-sync", async () => {
  let errCalled = 0;
  assert.equal(speakAudioBase64("", "audio/mpeg", { onError: () => { errCalled += 1; } }), false);
  assert.equal(errCalled, 1);

  const prevCtx = globalThis.AudioContext;
  let started = 0;
  let ended = 0;
  let disconnected = 0;
  const pulses = [];
  let capturedSource = null;

  globalThis.AudioContext = class MockAudioContext {
    constructor() {
      this.state = "running";
      this.destination = {};
    }
    createAnalyser() {
      return {
        fftSize: 512,
        smoothingTimeConstant: 0.55,
        getByteTimeDomainData(buf) { buf.fill(200); },
        connect() {},
        disconnect() { disconnected += 1; },
      };
    }
    createBufferSource() {
      capturedSource = {
        buffer: null,
        onended: null,
        connect() {},
        disconnect() { disconnected += 1; },
        start() {},
        stop() {},
      };
      return capturedSource;
    }
    decodeAudioData() {
      return Promise.resolve({ duration: 0.2 });
    }
    close() {}
  };

  try {
    const ok = speakAudioBase64("AAAA", "audio/mpeg", {
      onStart: () => { started += 1; },
      onPulse: (lvl) => { pulses.push(lvl); },
      onEnd: () => { ended += 1; },
    });
    assert.equal(ok, true);
    await new Promise((r) => setTimeout(r, 85));
    assert.equal(started, 1);
    assert.ok(pulses.some((p) => p > 0.5), `expected strong lip-sync pulse, got ${pulses}`);
    capturedSource.onended?.();
    assert.equal(ended, 1);
    assert.equal(pulses[pulses.length - 1], 0);
    assert.ok(disconnected >= 2);
  } finally {
    globalThis.AudioContext = prevCtx;
  }
});

test("conversational polite phrasing and Siri/DJ intents route cleanly", () => {
  const rezero = parseAssistantCommand("¿puedes colocar el opening de rezero la primera temporada?");
  assert.equal(rezero.intent, "search_music");
  assert.equal(rezero.args.autoPlay, true);
  assert.equal(rezero.preferLlm, true);
  assert.match(rezero.args.query, /opening de rezero/i);

  const volDown = parseAssistantCommand("podrías bajar el volumen un poco?");
  assert.equal(volDown.intent, "volume");
  assert.equal(volDown.args.delta, -10);

  const politePause = parseAssistantCommand("oye, me pones en pausa porfa?");
  assert.equal(politePause.intent, "playback_control");
  assert.equal(politePause.args.action, "pause");

  const greet = parseAssistantCommand("hola como estas?");
  assert.equal(greet.intent, "greeting");
  assert.equal(greet.preferLlm, true);

  const greetWithCmd = parseAssistantCommand("hola, pon Daft Punk");
  assert.equal(greetWithCmd.intent, "search_music");
  assert.equal(greetWithCmd.args.query, "Daft Punk");

  const now = parseAssistantCommand("qué canción está sonando?");
  assert.equal(now.intent, "now_playing");
  assert.equal(now.preferLlm, true);

  const thx = parseAssistantCommand("muchas gracias");
  assert.equal(thx.intent, "thanks");
  assert.equal(thx.preferLlm, true);

  const hlp = parseAssistantCommand("qué puedes hacer?");
  assert.equal(hlp.intent, "help");
  assert.equal(hlp.preferLlm, true);

  const vibe = parseAssistantCommand("pon algo tranqui para estudiar");
  assert.equal(vibe.intent, "vibe_play");
  assert.equal(vibe.args.vibe, "study");
  assert.equal(vibe.args.autoPlay, true);
  assert.equal(vibe.preferLlm, true);

  const joke = parseAssistantCommand("cuéntame un chiste de pingüinos");
  assert.equal(joke.intent, "unknown");
});

test("pickBestSearchCandidate prefers official track over covers/nightcore and respects explicit cover", () => {
  const candidates = [
    { url: "https://yt/1", title: "Redo (Nightcore)", channel: "RandomUser", duration: 190 },
    { url: "https://yt/2", title: "Redo (Acoustic Cover)", channel: "CoverGuy", duration: 240 },
    { url: "https://yt/3", title: "Re:Zero OP 1 - Redo (Official Audio)", channel: "Konomi Suzuki - Topic", duration: 258 },
    { url: "https://yt/4", title: "Redo playlist", resultType: "playlist", channel: "Lists", duration: 0 },
  ];
  const official = pickBestSearchCandidate(candidates, "Re:Zero opening 1 Redo");
  assert.equal(official.url, "https://yt/3");

  const cover = pickBestSearchCandidate(candidates, "Redo acoustic cover");
  assert.equal(cover.url, "https://yt/2");

  assert.equal(pickBestSearchCandidate([], "Redo"), null);
});

test("isLikelyLlmRefusal flags RLHF streaming refusals and allows normal DJ replies", () => {
  assert.equal(
    isLikelyLlmRefusal("No puedo reproducir contenido de YouTube o streaming."),
    true
  );
  assert.equal(
    isLikelyLlmRefusal("Como modelo de lenguaje no puedo acceder a videos con copyright."),
    true
  );
  assert.equal(
    isLikelyLlmRefusal("¡Claro! Pongo Redo, el primer opening de Re:Zero."),
    false
  );
});

test("formatDjReply formats greeting, now_playing, thanks, help, vibe_play, and search_music track", () => {
  const np = formatDjReply(
    { intent: "now_playing", args: {} },
    { ok: true, track: { title: "Redo", channel: "Konomi Suzuki" } },
    { personalityPreset: "dj" }
  );
  assert.match(np.reply, /Redo/);
  assert.match(np.reply, /Konomi Suzuki/);

  const gr = formatDjReply({ intent: "greeting", args: {} }, { ok: true }, { personalityPreset: "dj", hourOfDay: 22 });
  assert.match(gr.reply, /Buenas noches/);

  const th = formatDjReply({ intent: "thanks", args: {} }, { ok: true }, { personalityPreset: "focus" });
  assert.match(th.reply, /De nada/);

  const hl = formatDjReply({ intent: "help", args: {} }, { ok: true }, {});
  assert.match(hl.reply, /openings/i);

  const sm = formatDjReply(
    { intent: "search_music", args: { query: "Redo", autoPlay: true } },
    { ok: true, track: { title: "Redo", channel: "Konomi Suzuki" } },
    {}
  );
  assert.match(sm.reply, /Redo/);
  assert.match(sm.reply, /Konomi Suzuki/);
});

test("INTENT_TAXONOMY and getIntentCategory classify all categories cleanly", () => {
  assert.equal(getIntentCategory("playback_control"), "playback");
  assert.equal(getIntentCategory("volume"), "playback");
  assert.equal(getIntentCategory("search_music"), "discovery");
  assert.equal(getIntentCategory("reject_and_retry"), "disambiguation");
  assert.equal(getIntentCategory("select_candidate"), "disambiguation");
  assert.equal(getIntentCategory("theme"), "app");
  assert.equal(getIntentCategory("greeting"), "conversational");
  assert.equal(getIntentCategory("nonexistent_intent"), "conversational");
  assert.ok(Object.keys(INTENT_TAXONOMY).length >= 20);
});

test("trailing playback suffix cleanup parses 'langtrain de jinja y colocarla'", () => {
  const parsed = parseAssistantCommand("hola, podrías buscar langtrain de jinja y colocarla?");
  assert.equal(parsed.intent, "search_music");
  assert.equal(parsed.args.autoPlay, true);
  assert.equal(parsed.args.query, "langtrain de jinja");
  assert.equal(parsed.args.slots.track, "langtrain");
  assert.equal(parsed.args.slots.artist, "jinja");
  assert.equal(parsed.args.slots.explicitOriginal, false);

  const en = parseAssistantCommand("find Lagtrain by Jinja and play it");
  assert.equal(en.intent, "search_music");
  assert.equal(en.args.autoPlay, true);
  assert.equal(en.args.query, "Lagtrain by Jinja");
  assert.equal(en.args.slots.track, "Lagtrain");
  assert.equal(en.args.slots.artist, "Jinja");
});

test("extractMusicQuerySlots extracts cover/language/original and guards semantic descriptors", () => {
  const jinja = extractMusicQuerySlots("lagtrain de jinja");
  assert.equal(jinja.track, "lagtrain");
  assert.equal(jinja.artist, "jinja");
  assert.equal(jinja.cleanQuery, "lagtrain jinja");

  const miree = extractMusicQuerySlots("lagtrain cover en español de miree");
  assert.equal(miree.track, "lagtrain");
  assert.equal(miree.artist, "miree");
  assert.equal(miree.version, "cover");
  assert.equal(miree.language, "es");
  assert.equal(miree.wantsCoverOrVariant, true);

  const orig = extractMusicQuerySlots("lagtrain versión original");
  assert.equal(orig.explicitOriginal, true);
  assert.equal(orig.version, "original");
  assert.equal(orig.wantsCoverOrVariant, false);

  const rezero = extractMusicQuerySlots("opening de rezero la primera temporada");
  assert.equal(rezero.artist, null);
  assert.equal(rezero.track, null);
});

test("rankSearchCandidates resolves 'langtrain de jinja' to Jinja cover while keeping original for generic query", () => {
  const candidates = [
    { url: "https://yt/orig", title: "inabakumori - Lagtrain (Official Video)", channel: "inabakumori - Topic", duration: 252 },
    { url: "https://yt/jinja", title: "Lagtrain (German Cover)", channel: "Jinja", duration: 252 },
    { url: "https://yt/random", title: "Lagtrain (Nightcore)", channel: "RandomUser", duration: 195 },
  ];

  const jinjaRanked = rankSearchCandidates(candidates, "langtrain de jinja");
  assert.equal(jinjaRanked[0].item.url, "https://yt/jinja");
  assert.equal(jinjaRanked[0].matchedArtist, true);
  assert.equal(pickBestSearchCandidate(candidates, "langtrain de jinja").url, "https://yt/jinja");

  // Without a requested cover artist, the official original upload still wins.
  assert.equal(pickBestSearchCandidate(candidates, "Lagtrain").url, "https://yt/orig");
});

test("multi-turn reject_and_retry and select_candidate intents parse cleanly", () => {
  const r1 = parseAssistantCommand("esa no es");
  assert.equal(r1.intent, "reject_and_retry");

  const r2 = parseAssistantCommand("pon otra versión");
  assert.equal(r2.intent, "reject_and_retry");

  const r3 = parseAssistantCommand("esa no, pon la original");
  assert.equal(r3.intent, "reject_and_retry");
  assert.equal(r3.args.original, true);

  const r4 = parseAssistantCommand("otra versión acústica");
  assert.equal(r4.intent, "reject_and_retry");
  assert.equal(r4.args.version, "acoustic");

  const s1 = parseAssistantCommand("pon la 2");
  assert.equal(s1.intent, "select_candidate");
  assert.equal(s1.args.index, 2);

  const s2 = parseAssistantCommand("la tercera");
  assert.equal(s2.intent, "select_candidate");
  assert.equal(s2.args.index, 3);

  const ctx = {
    lastSearch: {
      candidates: [
        { url: "https://yt/1", title: "Lagtrain (German Cover)", channel: "Jinja" },
        { url: "https://yt/2", title: "Lagtrain (Official)", channel: "inabakumori" },
      ],
    },
  };
  const s3 = parseAssistantCommand("pon la original", ctx);
  assert.equal(s3.intent, "select_candidate");
  assert.equal(s3.args.original, true);

  const s4 = parseAssistantCommand("la de inabakumori", ctx);
  assert.equal(s4.intent, "select_candidate");
  assert.equal(s4.args.artist, "inabakumori");
});

test("buildContextualChips includes reject_and_retry when recent search alternatives exist", () => {
  const chips = buildContextualChips({
    audioOnly: true,
    hasCurrentTrack: true,
    hasRecentSearchAlternatives: true,
    hourOfDay: 14,
  });
  assert.equal(chips.length, 4);
  assert.equal(chips[0].id, "reject_and_retry");
  assert.equal(chips[0].intent, "reject_and_retry");
});

test("formatDjReply formats reject_and_retry and select_candidate replies", () => {
  const retryOk = formatDjReply(
    { intent: "reject_and_retry", args: {} },
    { ok: true, track: { title: "Lagtrain", channel: "inabakumori" } }
  );
  assert.match(retryOk.reply, /Lagtrain/);
  assert.match(retryOk.reply, /inabakumori/);

  const retryEmpty = formatDjReply(
    { intent: "reject_and_retry", args: {} },
    { ok: false, query: "lagtrain jinja" }
  );
  assert.match(retryEmpty.reply, /lagtrain jinja/);

  const selOk = formatDjReply(
    { intent: "select_candidate", args: { index: 2 } },
    { ok: true, track: { title: "Lagtrain", channel: "inabakumori" } }
  );
  assert.match(selOk.reply, /Lagtrain/);
});

test("detectQueryRecency, isConversationalTrackOpinion and recency ranking handle news/topic shifts", () => {
  assert.equal(detectQueryRecency("busca noticias del último directo de Nikke de hoy"), "today");
  assert.equal(detectQueryRecency("latest stream recap this week"), "week");
  assert.equal(detectQueryRecency("este mes en gaming"), "month");
  assert.equal(detectQueryRecency("pon Lagtrain de inabakumori"), null);

  assert.equal(isConversationalTrackOpinion("que te parece la cancion"), true);
  assert.equal(isConversationalTrackOpinion("¿Qué opinas de este tema?"), true);
  assert.equal(isConversationalTrackOpinion("What do you think of this song?"), true);
  assert.equal(isConversationalTrackOpinion("busca una canción parecida"), false);
  assert.equal(isConversationalTrackOpinion("pon otro tema"), false);

  assert.ok(parsePublishedRecencyScore("hace 3 horas") > parsePublishedRecencyScore("hace 2 días"));
  assert.ok(parsePublishedRecencyScore("hace 2 días") > parsePublishedRecencyScore("hace 2 meses"));
  assert.ok(parsePublishedRecencyScore("hace 2 meses") > parsePublishedRecencyScore("hace 1 año"));

  const ranked = rankSearchCandidates(
    [
      {
        title: "Nikke stream noticias viejas",
        url: "https://youtube.com/watch?v=old00000001",
        channel: "OldChan",
        duration: 600,
        publishedTimeText: "hace 1 año",
      },
      {
        title: "Resumen último directo de Nikke hoy",
        url: "https://youtube.com/watch?v=new00000002",
        channel: "NewsChan",
        duration: 2400,
        publishedTimeText: "hace 2 horas",
        descriptionSnippet: "Todas las noticias y códigos del directo de Nikke de hoy.",
      },
    ],
    "Nikke último directo noticias hoy",
    { recency: "today", isVideo: true }
  );
  assert.equal(ranked[0].item.url, "https://youtube.com/watch?v=new00000002");

  const parsedVid = parseAssistantCommand("busca videos de noticias del último directo de Nikke de hoy");
  assert.equal(parsedVid.intent, "search_video");
  assert.equal(parsedVid.args.recency, "today");
  assert.equal(parsedVid.args.analyze, true);
  assert.equal(parsedVid.preferLlm, true);
});

test("extractVideoQuerySlots, topic-gated video ranking, and card presentation", () => {
  const followed = [{ name: "ElRubiusOMG" }, { name: "Commander" }];

  const s1 = extractVideoQuerySlots("hay algun video cubriendo lo que paso en el stream de nikke reciente?", followed);
  assert.match(s1.cleanQuery.toLowerCase(), /nikke/);
  assert.equal(s1.recency, "week");
  assert.doesNotMatch(s1.cleanQuery.toLowerCase(), /algun|cubriendo|paso|reciente/);

  const s2 = extractVideoQuerySlots("quiero un video de ElRubiusOMG sobre Minecraft", followed);
  assert.equal(s2.channel, "ElRubiusOMG");
  assert.match(s2.cleanQuery.toLowerCase(), /elrubiusomg/);
  assert.match(s2.cleanQuery.toLowerCase(), /minecraft/);

  const s3 = extractVideoQuerySlots("debe haber algun youtuber que haya subido el stream de la nueva version del juego nikke", followed);
  assert.match(s3.cleanQuery.toLowerCase(), /nikke/);
  assert.doesNotMatch(s3.cleanQuery.toLowerCase(), /youtuber|haya|subido|juego/);

  const nextYear = new Date().getFullYear() + 1;
  const futureYear = extractVideoQuerySlots(`no hay resumen de lo que viene a nikke en ano nuevo ${nextYear}`, followed);
  assert.match(futureYear.cleanQuery.toLowerCase(), /nikke/);
  assert.ok(!futureYear.coreQuery.includes(String(nextYear)));

  // Off-topic fresh spam ("Nike", "XRP", "Outer Wilds") must rank below genuine Nikke video from 5 days ago
  const ranked = rankSearchCandidates(
    [
      {
        title: "NOTICIAS CHIVAS! POLEMICA CON NIKE",
        url: "https://youtube.com/watch?v=spam0000001",
        channel: "Futbol Con Cerebro",
        publishedTimeText: "hace 1 hora",
      },
      {
        title: "EL OJO DEL UNIVERSO | Outer Wilds #6",
        url: "https://youtube.com/watch?v=spam0000002",
        channel: "Kuffer Directos",
        publishedTimeText: "hace 2 horas",
      },
      {
        title: "Goddess of Victory NIKKE - Resumen del último stream",
        url: "https://youtube.com/watch?v=good0000003",
        channel: "Japsiman",
        publishedTimeText: "hace 5 días",
      },
    ],
    "stream de nikke",
    { isVideo: true, recency: "week" }
  );
  assert.equal(ranked[0].item.url, "https://youtube.com/watch?v=good0000003");
  assert.ok(ranked[0].topicCov >= 0.5);
  assert.equal(scoreVideoTopicCoverage({ title: "Nike Jordan Review", channel: "Shoes" }, "nikke").topicCov, 0);

  // Exploratory video phrasing defaults to card mode (autoPlay: false, presentCards: true)
  const exp1 = parseAssistantCommand("hay algun video cubriendo lo que paso en el stream de nikke reciente?");
  assert.equal(exp1.intent, "search_video");
  assert.equal(exp1.args.autoPlay, false);
  assert.equal(exp1.args.presentCards, true);
  assert.equal(exp1.args.recency, "week");

  const exp2 = parseAssistantCommand("quiero un video de Rubius");
  assert.equal(exp2.intent, "search_video");
  assert.equal(exp2.args.autoPlay, false);
  assert.equal(exp2.args.presentCards, true);

  const exp3 = parseAssistantCommand("muéstrame videos de Nikke");
  assert.equal(exp3.intent, "search_video");
  assert.equal(exp3.args.autoPlay, false);
  assert.equal(exp3.args.presentCards, true);

  const cardsReply = formatDjReply(
    { intent: "search_video", args: { query: "Nikke stream" } },
    { ok: true, presentCards: true, played: false, searchQuery: "Nikke stream", candidates: [{ index: 1, title: "A" }] }
  );
  assert.match(cardsReply.reply, /Nikke stream/i);
  assert.match(cardsReply.reply, /elige/i);
});

test("normalizeChannelIdentity and matchChannelIdentity prevent sibling channel confusion", () => {
  assert.equal(normalizeChannelIdentity("TheWillyrex"), "thewillyrex");
  assert.equal(normalizeChannelIdentity("The Willyrex"), "thewillyrex");
  assert.equal(normalizeChannelIdentity("@TheWillyrex"), "thewillyrex");
  assert.equal(normalizeChannelIdentity("Willyrex"), "willyrex");

  assert.equal(matchChannelIdentity("TheWillyrex", "The Willyrex").kind, "exact");
  assert.equal(matchChannelIdentity("@TheWillyrex", "TheWillyrex").kind, "exact");
  assert.equal(matchChannelIdentity("TheWillyrex", "Willyrex").kind, "sibling_mismatch");
  assert.equal(matchChannelIdentity("Willyrex", "TheWillyrex").kind, "sibling_mismatch");
  assert.equal(matchChannelIdentity("ElRubius", "elrubiusOMG").kind, "sibling_mismatch");
});

test("colloquial Spanish channel queries preserve prefixes and match longest followed channel", () => {
  const followed = ["Willyrex", "TheWillyrex", "Vegetta777"];

  const s1 = extractVideoQuerySlots("¿hay algún video nuevo de TheWillyrex?", followed);
  assert.equal(s1.channel, "TheWillyrex");

  const s2 = extractVideoQuerySlots("¿subió algo nuevo The Willyrex?", followed);
  assert.equal(s2.channel, "TheWillyrex");

  const s3 = extractVideoQuerySlots("mira si TheWillyrex tiene video de Minecraft", followed);
  assert.equal(s3.channel, "TheWillyrex");
  assert.ok(s3.topicTokens.includes("minecraft"));

  const s4 = extractVideoQuerySlots("¿hay algún video nuevo de The Willyrex?", []);
  assert.equal(s4.channel, "The Willyrex");

  const p1 = parseAssistantCommand("¿subió algo nuevo The Willyrex?", { channels: followed });
  assert.equal(p1.intent, "search_video");
  assert.equal(p1.args.channel, "TheWillyrex");
  assert.equal(p1.preferLlm, true);

  const p2 = parseAssistantCommand("mira si TheWillyrex subió algo nuevo", { channels: followed });
  assert.equal(p2.intent, "search_video");
  assert.equal(p2.args.channel, "TheWillyrex");
  assert.equal(p2.preferLlm, true);

  // Ranking must strictly prefer exact channel match over sibling even if sibling appears earlier and newer
  const ranked = rankSearchCandidates(
    [
      {
        title: "Nuevo video hoy",
        channel: "Willyrex",
        url: "https://youtube.com/watch?v=sib00000001",
        publishedTimeText: "hace 1 hora",
      },
      {
        title: "Partida épica",
        channel: "TheWillyrex",
        url: "https://youtube.com/watch?v=exct0000002",
        publishedTimeText: "hace 2 días",
      },
    ],
    "TheWillyrex",
    { isVideo: true, channel: "TheWillyrex", recency: "week" }
  );
  assert.equal(ranked[0].item.channel, "TheWillyrex");
  assert.equal(ranked[0].matchedChannel, true);
  assert.equal(ranked[1].matchedChannel, false);
});

test("queue_info, shuffle, repeat, autoplay, seek y gestos independientes se resuelven localmente", () => {
  assert.equal(parseAssistantCommand("¿qué sigue en la cola?").intent, "queue_info");
  assert.equal(parseAssistantCommand("muéstrame la cola").intent, "queue_info");

  const shuf = parseAssistantCommand("activa el modo aleatorio");
  assert.equal(shuf.intent, "playback_control");
  assert.equal(shuf.args.action, "shuffle");

  const rep = parseAssistantCommand("cambia el modo repetir");
  assert.equal(rep.intent, "playback_control");
  assert.equal(rep.args.action, "repeat");

  const auto = parseAssistantCommand("desactiva la reproducción automática");
  assert.equal(auto.intent, "playback_control");
  assert.equal(auto.args.action, "autoplay");

  const fwd = parseAssistantCommand("adelanta 30 segundos");
  assert.equal(fwd.intent, "playback_control");
  assert.equal(fwd.args.action, "seek");
  assert.equal(fwd.args.deltaSecs, 30);

  const back = parseAssistantCommand("retrocede 1 minuto");
  assert.equal(back.intent, "playback_control");
  assert.equal(back.args.action, "seek");
  assert.equal(back.args.deltaSecs, -60);

  assert.equal(parseAssistantCommand("salúdame").intent, "avatar_gesture");
  assert.equal(parseAssistantCommand("salúdame").args.gesture, "tap");
  assert.equal(parseAssistantCommand("bosteza").args.gesture, "sleep");
  // Compound requests with LLM intent stay outside standalone AVATAR_REQUESTS.
  assert.notEqual(parseAssistantCommand("Salúdame con una frase breve y hazme un guiño con el avatar").intent, "avatar_gesture");

  const qReply = formatDjReply(
    { intent: "queue_info", args: {} },
    { ok: true, upcoming: [{ title: "Track A" }, { title: "Track B" }], totalRemaining: 2 }
  );
  assert.match(qReply.reply, /Track A/);
  assert.match(qReply.reply, /Track B/);

  const sReply = formatDjReply(
    { intent: "playback_control", args: { action: "seek", deltaSecs: 30 } },
    { ok: true, deltaSecs: 30 }
  );
  assert.match(sReply.reply, /Adelanto 30 segundos/);
});

test("parseAssistantCommand routes frequent/recommended playlist and mix requests without overriding named playlists", () => {
  const pls = [{ id: "1", name: "Rock 2000" }, { id: "2", name: "Lo-Fi Noche" }];
  for (const phrase of [
    "ponme una de las playlists que más escucho",
    "pon una playlist que suelo escuchar",
    "recomiéndame una playlist",
    "¿qué playlist me recomiendas?",
    "pon una de mis playlists",
    "pon mi playlist habitual",
    "pon la lista de siempre",
  ]) {
    const res = parseAssistantCommand(phrase, { playlists: pls });
    assert.equal(res.intent, "play_playlist", phrase);
    assert.equal(res.args.preferFrequent, true, phrase);
    assert.equal(res.args.wantMix, false, phrase);
  }
  for (const phrase of [
    "pon uno de mis mixes",
    "ponme un mix que suelo escuchar",
    "recomiéndame un mix",
  ]) {
    const res = parseAssistantCommand(phrase, { playlists: pls });
    assert.equal(res.intent, "play_playlist", phrase);
    assert.equal(res.args.preferFrequent, true, phrase);
    assert.equal(res.args.wantMix, true, phrase);
  }
  const named = parseAssistantCommand("pon mi playlist de Rock 2000", { playlists: pls });
  assert.equal(named.intent, "play_playlist");
  assert.equal(named.args.preferFrequent, undefined);
  assert.equal(named.matchedName, "Rock 2000");
});

test("selectFrequentUserPlaylist ranks habits > history > synced library, excludes utility list, honors wantMix, and rotates", () => {
  const playlists = [
    { id: "later", name: "Ver más tarde", items: [{ videoId: "a" }, { videoId: "b" }] },
    { id: "empty", name: "Vacía", items: [] },
    { id: "p_habit", name: "Ruta Nocturna", items: [{ videoId: "x1" }] },
    { id: "p_hist", name: "Hits Trabajo", items: [{ videoId: "h1" }, { videoId: "h2" }, { videoId: "h3" }] },
  ];
  const musicPlaylists = [
    { title: "Synth YTM", url: "https://music.youtube.com/playlist?list=PL123" },
  ];
  const musicRecommendations = [
    { title: "My Supermix", resultType: "mix", url: "https://music.youtube.com/watch?v=abc&list=RDAMVMabc" },
    { title: "Plain Song", resultType: "song", url: "https://music.youtube.com/watch?v=zzz" },
  ];
  const habits = {
    profile: {
      currentSlotHabit: { topPlaylist: "Ruta Nocturna" },
      topPlaylists: [
        { name: "Ruta Nocturna", kind: "playlist", playCount: 4, score: 8.0 },
        { name: "My Supermix", kind: "mix", playCount: 3, score: 6.0 },
      ],
    },
    habitBrief: { topPlaylists: ["Ruta Nocturna", "My Supermix"] },
  };
  const history = [{ videoId: "h1" }, { videoId: "h2" }, { videoId: "h3" }];

  const first = selectFrequentUserPlaylist({ playlists, musicPlaylists, musicRecommendations, history, habits });
  assert.equal(first.best.name, "Ruta Nocturna");
  assert.equal(first.best.reason, "habit");
  assert.ok(!first.ranked.some((r) => r.name === "Ver más tarde" || r.name === "Vacía"));

  const rotated = selectFrequentUserPlaylist({
    playlists,
    musicPlaylists,
    musicRecommendations,
    history,
    habits,
    recentNames: ["Ruta Nocturna"],
  });
  assert.equal(rotated.best.name, "My Supermix");

  const mixOnly = selectFrequentUserPlaylist({
    playlists,
    musicPlaylists,
    musicRecommendations,
    history,
    habits,
    wantMix: true,
  });
  assert.equal(mixOnly.best.name, "My Supermix");
  assert.equal(mixOnly.best.kind, "ytm_mix");

  // Without habits, local playlist matching listening history beats plain library items
  const byHistory = selectFrequentUserPlaylist({
    playlists,
    musicPlaylists,
    musicRecommendations: [],
    history,
    habits: null,
  });
  assert.equal(byHistory.best.name, "Hits Trabajo");
  assert.equal(byHistory.best.reason, "history");
});

test("speakDjReply waits for voiceschanged on cold start, honors explicit voice/voiceURI regardless of locale, applies speed, and cancels cleanly", () => {
  const prevSynth = globalThis.speechSynthesis;
  const prevUtterance = globalThis.SpeechSynthesisUtterance;
  let voices = [];
  const listeners = new Map();
  let spoken = null;
  let speakCount = 0;

  globalThis.SpeechSynthesisUtterance = class MockUtterance {
    constructor(text) {
      this.text = text;
      this.lang = "";
      this.voice = null;
      this.rate = 1;
      this.onstart = null;
      this.onboundary = null;
      this.onend = null;
      this.onerror = null;
    }
  };
  globalThis.speechSynthesis = {
    getVoices: () => voices,
    addEventListener: (type, fn) => { listeners.set(type, fn); },
    removeEventListener: (type, fn) => { if (listeners.get(type) === fn) listeners.delete(type); },
    speak: (u) => {
      speakCount += 1;
      spoken = u;
      u.onend?.();
    },
    cancel: () => {},
  };

  try {
    // 1. Cold start: getVoices() is initially empty; waits for voiceschanged and picks saved female voice even with different locale
    const ok = speakDjReply("Hola desde Playzi", {
      enabled: true,
      lang: "es-ES",
      voice: "Microsoft Sabina - Spanish (Mexico)",
      speed: 1.25,
    });
    assert.equal(ok, true);
    assert.equal(speakCount, 0);
    voices = [
      { lang: "es-ES", name: "Microsoft Pablo - Spanish (Spain)", voiceURI: "pablo" },
      { lang: "es-MX", name: "Microsoft Sabina - Spanish (Mexico)", voiceURI: "sabina-uri" },
    ];
    listeners.get("voiceschanged")?.();
    assert.equal(speakCount, 1);
    assert.equal(spoken.voice.name, "Microsoft Sabina - Spanish (Mexico)");
    assert.equal(spoken.rate, 1.25);

    // 2. voiceURI match + locale mismatch still honors explicit voice
    speakDjReply("Prueba URI", {
      enabled: true,
      lang: "en-US",
      voice: "sabina-uri",
      speed: 3.0,
    });
    assert.equal(spoken.voice.name, "Microsoft Sabina - Spanish (Mexico)");
    assert.equal(spoken.rate, 2.0);

    // 3. stopDjSpeech cancels pending cold-start speech before voiceschanged fires
    voices = [];
    speakCount = 0;
    speakDjReply("No debe sonar", { enabled: true, lang: "es-ES", voice: "sabina-uri" });
    stopDjSpeech();
    voices = [{ lang: "es-MX", name: "Microsoft Sabina - Spanish (Mexico)", voiceURI: "sabina-uri" }];
    listeners.get("voiceschanged")?.();
    assert.equal(speakCount, 0);
    assert.equal(listeners.size, 0);
  } finally {
    globalThis.speechSynthesis = prevSynth;
    globalThis.SpeechSynthesisUtterance = prevUtterance;
  }
});
