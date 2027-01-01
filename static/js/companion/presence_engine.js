// Presence profiles, rich media context builder, and spontaneous event scheduler
// for the Playzi Companion AI. Pure ESM, DOM-free for easy Node unit testing.

export const PRESENCE_PROFILES = Object.freeze({
  eco: Object.freeze({
    id: "eco",
    label: "Bajo consumo",
    cooldownMs: Infinity,
    spontaneousEnabled: false,
    allowSpontaneousTts: false,
    includeMediaContext: false,
    includeChapters: false,
    includeAudioVibe: false,
    maxRecentTracks: 0,
    maxUpcomingTracks: 0,
    trackChangeInterval: 0,
    watchAlongEnabled: false,
    watchIntroSecs: 0,
    watchMilestoneSecs: 0,
    chapterComments: false,
  }),
  balanced: Object.freeze({
    id: "balanced",
    label: "Equilibrado",
    cooldownMs: 240_000,
    spontaneousEnabled: true,
    allowSpontaneousTts: false,
    includeMediaContext: true,
    includeChapters: true,
    includeAudioVibe: true,
    maxRecentTracks: 3,
    maxUpcomingTracks: 3,
    trackChangeInterval: 5,
    watchAlongEnabled: true,
    watchIntroSecs: 25,
    watchMilestoneSecs: 300,
    chapterComments: false,
  }),
  alive: Object.freeze({
    id: "alive",
    label: "Mayor presencia",
    cooldownMs: 120_000,
    spontaneousEnabled: true,
    allowSpontaneousTts: true,
    includeMediaContext: true,
    includeChapters: true,
    includeAudioVibe: true,
    maxRecentTracks: 5,
    maxUpcomingTracks: 4,
    trackChangeInterval: 3,
    watchAlongEnabled: true,
    watchIntroSecs: 20,
    watchMilestoneSecs: 150,
    chapterComments: true,
  }),
});

const USER_CHAT_QUIET_MS = 30_000;
const SKIP_TRIGGER_COUNT = 3;
const REPLAY_TRIGGER_COUNT = 2;

export function normalizePresenceProfile(raw) {
  const key = String(raw ?? "").trim().toLowerCase();
  if (key === "eco" || key === "low" || key === "bajo") return "eco";
  if (key === "alive" || key === "high" || key === "max" || key === "mayor") return "alive";
  return "balanced";
}

export function getPresenceProfileConfig(raw) {
  return PRESENCE_PROFILES[normalizePresenceProfile(raw)];
}

export function classifyAudioVibe({ energy = 0, bass = 0, isPlaying = false } = {}) {
  if (!isPlaying) return null;
  const e = Number.isFinite(energy) ? Math.max(0, Math.min(1, Number(energy))) : 0;
  const b = Number.isFinite(bass) ? Math.max(0, Math.min(1, Number(bass))) : 0;
  const score = e * 0.65 + b * 0.35;
  if (score >= 0.72 || b >= 0.8) return "intense";
  if (score >= 0.48) return "energetic";
  if (score >= 0.26) return "groovy";
  return "calm";
}

function _formatTrackLabel(item) {
  if (!item || typeof item !== "object") return "";
  const title = String(item.title || "").trim();
  const artist = String(item.channel || item.artist || "").trim();
  if (!title) return "";
  const label = artist && !title.toLowerCase().includes(artist.toLowerCase())
    ? `${title} — ${artist}`
    : title;
  return label.slice(0, 60);
}

function _pickCurrentChapter(chapters, positionSecs) {
  if (!Array.isArray(chapters) || !chapters.length) return null;
  const pos = Number.isFinite(positionSecs) ? Math.max(0, Number(positionSecs)) : 0;
  let matched = null;
  for (const ch of chapters) {
    if (!ch || typeof ch !== "object") continue;
    const start = Number(ch.startTime ?? ch.start_time ?? ch.start ?? NaN);
    const title = String(ch.title || "").trim();
    if (!title || !Number.isFinite(start)) continue;
    if (start <= pos) {
      matched = title;
    } else {
      break;
    }
  }
  return matched ? matched.slice(0, 80) : null;
}

function _trimSnippet(raw, maxLen = 360) {
  const clean = String(raw || "").replace(/\s+/g, " ").trim();
  if (!clean) return null;
  return clean.length > maxLen ? `${clean.slice(0, maxLen - 1).trimEnd()}…` : clean;
}

export function buildCompanionContext({
  profile = "balanced",
  track = null,
  videoDetails = null,
  positionSecs = null,
  durationSecs = null,
  audioOnly = false,
  isPlaying = false,
  queue = [],
  queueIndex = -1,
  historyTracks = [],
  audioMetrics = null,
  currentLyric = null,
  captionWindow = null,
  playlists = [],
  personalityPreset = "auto",
} = {}) {
  const cfg = getPresenceProfileConfig(profile);
  const base = {
    personalityPreset: String(personalityPreset || "auto"),
    presenceProfile: cfg.id,
    trackTitle: track?.title || null,
    trackArtist: track?.channel || track?.artist || null,
    audioOnly: Boolean(audioOnly),
    isPlaying: Boolean(isPlaying),
    playlists: Array.isArray(playlists)
      ? Array.from(new Map(
          playlists
            .map((p) => (typeof p === "string" ? p : (p?.name || p?.title || "")))
            .map((s) => String(s).trim())
            .filter(Boolean)
            .map((s) => [s.toLowerCase(), s]),
        ).values()).slice(0, 16)
      : [],
  };

  if (!cfg.includeMediaContext) {
    return base;
  }

  const mc = {};
  const details = videoDetails || track?.details || null;
  const desc = _trimSnippet(details?.description || track?.description || "", 360);
  if (desc) mc.descriptionSnippet = desc;

  const pos = Number.isFinite(positionSecs) ? Math.max(0, Number(positionSecs)) : null;
  const dur = Number.isFinite(durationSecs) && durationSecs > 0
    ? Number(durationSecs)
    : (Number.isFinite(track?.durationSecs) && track.durationSecs > 0 ? Number(track.durationSecs) : null);
  if (pos !== null) mc.positionSecs = Math.round(pos);
  if (dur !== null) mc.durationSecs = Math.round(dur);

  if (cfg.includeChapters && Array.isArray(details?.chapters) && details.chapters.length) {
    const activeChapter = _pickCurrentChapter(details.chapters, pos ?? 0);
    if (audioOnly) mc.chapters = details.chapters.map(c => String(c?.title || "").trim().slice(0, 60)).filter(Boolean).slice(0, 8);
    if (activeChapter) mc.currentChapter = activeChapter;
  }

  if (cfg.includeAudioVibe && audioMetrics) {
    const vibe = classifyAudioVibe({
      energy: audioMetrics.energy,
      bass: audioMetrics.bass,
      isPlaying,
    });
    if (vibe) mc.audioVibe = vibe;
  }

  if (cfg.maxRecentTracks > 0) {
    const recent = [];
    if (Array.isArray(historyTracks) && historyTracks.length) {
      for (const item of historyTracks.slice(-cfg.maxRecentTracks).reverse()) {
        const label = _formatTrackLabel(item);
        if (label && label !== _formatTrackLabel(track)) recent.push(label);
      }
    } else if (Array.isArray(queue) && queueIndex > 0) {
      const start = Math.max(0, queueIndex - cfg.maxRecentTracks);
      for (let i = queueIndex - 1; i >= start; i--) {
        const label = _formatTrackLabel(queue[i]);
        if (label) recent.push(label);
      }
    }
    if (recent.length) mc.recentTracks = recent.slice(0, cfg.maxRecentTracks);
  }

  if (cfg.maxUpcomingTracks > 0 && Array.isArray(queue) && queueIndex >= 0) {
    const upcoming = [];
    for (let i = queueIndex + 1; i < queue.length && upcoming.length < cfg.maxUpcomingTracks; i++) {
      const label = _formatTrackLabel(queue[i]);
      if (label) upcoming.push(label);
    }
    if (upcoming.length) mc.upcomingTracks = upcoming;
  }

  const lyric = _trimSnippet(currentLyric || "", 240);
  if (lyric) mc.lyricWindow = lyric;

  const caption = _trimSnippet(captionWindow || "", 600);
  if (caption) mc.captionWindow = caption;

  if (!audioOnly && track) {
    mc.videoFormat = videoFormat(track.title || "", mc.currentChapter);
  }
  if (Object.keys(mc).length > 0) base.mediaContext = mc;
  return base;
}

const VISION_INTENT_RE = /qu[eé]\s+(ves|sale|hay|aparece|es\s+eso|muestra)|(?:de\s+)?qu[eé]\s+color|c[oó]mo\s+se\s+ve|qui[eé]n\s+(?:sale|es\s+(?:el|la)\s+de|aparece)|qu[eé]\s+dice\s+(?:el\s+(?:cartel|texto|t[ií]tulo)|la\s+pantalla)|mira\s+(?:la\s+pantalla|el\s+v[ií]deo|el\s+video|esto|la\s+imagen)|portada|miniatura|thumbnail|imagen|escena|pantalla|frame|cover|what(?:'s|\s+is)\s+(?:on|in)\s+(?:the\s+)?(?:screen|video|image|cover)|what\s+color|look\s+at\s+(?:the\s+)?(?:screen|video|image|cover)|describe\s+(?:lo\s+que|la\s+imagen|el\s+video|the\s+scene)/i;

export function shouldAttachVisionFrame(
  text,
  { profile = "balanced", visionEnabled = false, triggerKind = "user_chat" } = {},
) {
  if (normalizePresenceProfile(profile) !== "alive" || !visionEnabled) {
    return false;
  }
  if (triggerKind === "spontaneous_visual") {
    return true;
  }
  if (triggerKind !== "user_chat") {
    return false;
  }
  return VISION_INTENT_RE.test(String(text || ""));
}

export function createSpontaneousScheduler({
  getProfile = () => "balanced",
  onTrigger = () => {},
  isBusy = () => false,
  nowFn = () => Date.now(),
} = {}) {
  let lastTriggerAt = -Infinity;
  let lastUserChatAt = -Infinity;
  let consecutiveSkips = 0;
  let consecutiveReplays = 0;
  let tracksSinceComment = 0;
  let lastTrackKey = "";
  let introFiredForKey = "";

  const canFire = (profileCfg, now) => {
    if (!profileCfg.spontaneousEnabled) return false;
    if (isBusy()) return false;
    if (now - lastUserChatAt < USER_CHAT_QUIET_MS) return false;
    if (now - lastTriggerAt < profileCfg.cooldownMs) return false;
    return true;
  };

  const fire = (kind, meta, now) => {
    lastTriggerAt = now;
    tracksSinceComment = 0;
    try {
      onTrigger(kind, meta || {});
    } catch (_) {}
    return true;
  };

  return {
    markUserChat() {
      lastUserChatAt = nowFn();
      consecutiveSkips = 0;
      consecutiveReplays = 0;
    },

    resetCounters() {
      consecutiveSkips = 0;
      consecutiveReplays = 0;
      tracksSinceComment = 0;
      lastTrackKey = "";
      introFiredForKey = "";
    },

    notifyEvent(eventType, meta = {}) {
      const now = nowFn();
      const cfg = getPresenceProfileConfig(getProfile());
      const type = String(eventType || "").trim().toLowerCase();
      if (!cfg.spontaneousEnabled) {
        consecutiveSkips = 0;
        consecutiveReplays = 0;
        tracksSinceComment = 0;
        return false;
      }
      if (now - lastUserChatAt < USER_CHAT_QUIET_MS) {
        return false;
      }

      if (type === "personal") {
        return cfg.id === "alive" && canFire(cfg, now) && fire("spontaneous_personal", meta, now);
      }

      if (type === "skip") {
        consecutiveSkips += 1;
        consecutiveReplays = 0;
        if (consecutiveSkips >= SKIP_TRIGGER_COUNT && canFire(cfg, now)) {
          const count = consecutiveSkips;
          consecutiveSkips = 0;
          return fire("spontaneous_skip", { ...meta, count }, now);
        }
        return false;
      }

      if (type === "replay") {
        consecutiveReplays += 1;
        consecutiveSkips = 0;
        if (consecutiveReplays >= REPLAY_TRIGGER_COUNT && canFire(cfg, now)) {
          const count = consecutiveReplays;
          consecutiveReplays = 0;
          return fire("spontaneous_replay", { ...meta, count }, now);
        }
        return false;
      }

      if (type === "radio_start") {
        consecutiveSkips = 0;
        consecutiveReplays = 0;
        if (canFire(cfg, now)) {
          return fire("spontaneous_radio", meta, now);
        }
        return false;
      }

      if (type === "rediscovery") {
        consecutiveSkips = 0;
        if (canFire(cfg, now)) {
          return fire("spontaneous_rediscovery", meta, now);
        }
        return false;
      }

      if (type === "video_watch_intro") {
        if (!cfg.watchAlongEnabled) return false;
        const key = String(meta?.trackKey || meta?.title || "").trim();
        if (key && key === introFiredForKey) return false;
        if (canFire(cfg, now)) {
          if (key) introFiredForKey = key;
          const kind = cfg.id === "alive" && meta?.visionEnabled
            ? "spontaneous_visual"
            : "spontaneous_video_intro";
          return fire(kind, meta, now);
        }
        return false;
      }

      if (type === "video_watch_milestone") {
        if (!cfg.watchAlongEnabled || !(cfg.watchMilestoneSecs > 0)) return false;
        if (canFire(cfg, now)) {
          const kind = cfg.id === "alive" && meta?.visionEnabled
            ? "spontaneous_visual"
            : "spontaneous_video_milestone";
          return fire(kind, meta, now);
        }
        return false;
      }

      if (type === "chapter_change") {
        if (!cfg.watchAlongEnabled || !cfg.chapterComments) return false;
        if (canFire(cfg, now)) {
          return fire("spontaneous_chapter", meta, now);
        }
        return false;
      }

      if (type === "track_change") {
        const key = String(meta?.trackKey || meta?.title || "").trim();
        if (key && key === lastTrackKey) return false;
        lastTrackKey = key;
        consecutiveSkips = 0;
        tracksSinceComment += 1;
        if (
          cfg.trackChangeInterval > 0
          && tracksSinceComment >= cfg.trackChangeInterval
          && canFire(cfg, now)
        ) {
          return fire("spontaneous_track_change", meta, now);
        }
        return false;
      }

      return false;
    },
  };
}

function _clipWithEllipsis(value, max) {
  const clean = String(value || "").replace(/\s+/g, " ").trim();
  return clean.length > max ? clean.slice(0, max - 1).trimEnd() + "…" : clean;
}

function _extractDescriptionSummary(raw, maxChars = 110) {
  const text = String(raw || "");
  if (!text) return "";
  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.replace(/https?:\/\/\S+/gi, "").replace(/\s+/g, " ").trim();
    if (line.length < 18) continue;
    if (/^\d{1,2}:\d{2}(?::\d{2})?\b/.test(line)) continue;
    if (/^(?:#[\p{L}\p{N}_-]+\s*)+$/u.test(line)) continue;
    const firstSentence = line.split(/(?<=[.!?])\s+/)[0] || line;
    const clean = firstSentence.replace(/\s+/g, " ").trim();
    if (clean.length < 18) continue;
    const clipped = _clipWithEllipsis(clean, maxChars);
    return /[.!?…]$/.test(clipped) ? clipped : clipped + ".";
  }
  return "";
}

// Labels describe evidence about the programme, never the assistant's voice.
export function localVideoSummary(track, details, position, chapterOnly = false, options = {}) {
  const chapter = Number.isFinite(position) ? _pickCurrentChapter(details?.chapters, position) : null;
  if (chapterOnly) return chapter ? "Estamos en «" + _clipWithEllipsis(chapter, 80) + "»." : "No tengo identificado el capítulo actual.";
  const title = _clipWithEllipsis(track?.title, 140);
  const channel = _clipWithEllipsis(track?.channel || track?.artist, 60);
  if (!title) return chapter ? "El capítulo actual es «" + _clipWithEllipsis(chapter, 80) + "»." : "No tengo suficientes datos de este vídeo.";
  const format = videoFormat(title, chapter || "");
  const label = {
    "comentario o reacción": " Por el título, parece una reacción o un análisis.",
    "noticia o reportaje": " Por el título, parece una noticia o un reportaje.",
    "posible tutorial": " Por el título, podría ser un tutorial.",
    "conversación": " El título apunta a una entrevista o un podcast.",
    "documental o ensayo": " Por el título, parece un documental o un ensayo.",
  }[format] || "";
  const desc = _extractDescriptionSummary(details?.description || track?.description);
  const extra = chapter
    ? " Estamos en «" + _clipWithEllipsis(chapter, 80) + "»." + (options.preferDescription && desc ? " " + desc : "")
    : (options.preferDescription && desc)
      ? " " + desc
      : label || (desc ? " " + desc : (options.explainGap ? " No tengo más detalles de este vídeo todavía." : ""));
  return "Vemos «" + title + "»" + (channel ? " de " + channel : "") + "." + extra;
}

export function videoFormat(title, chapter = "") {
  const text = [title, chapter].join(" ").normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase();
  const commentary = /\b(reaccion(?:a|es|ando)?|reacts?|reaction|critica|polemica|opinion|debate|analisis|commentary|review)\b/.test(text);
  const news = /\b(noticias?|noticiero|news|actualidad|reportaje)\b/.test(text);
  const tutorial = /\b(tutorial(?:es)?|paso a paso|como hacer|how to|guia para|aprende a)\b/.test(text);
  if (commentary) return "comentario o reacción";
  if (news) return "noticia o reportaje";
  if (tutorial) return "posible tutorial";
  if (/\b(entrevista|podcast|interview)\b/.test(text)) return "conversación";
  if (/\b(documental|documentary|ensayo)\b/.test(text)) return "documental o ensayo";
  return "indeterminado";
}

// Session-only, extractive memory. A discontinuity invalidates pending requests too.
export function createVideoMemory() {
  let key, position, updated, generation = 0;
  let fragments = [], comments = [];
  function reset() {
    key = position = updated = undefined;
    fragments = [];
    comments = [];
    generation++;
  }
  function observe(id, at, now = Date.now()) {
    if (id !== key || (Number.isFinite(at) && (at < position - 1 ||
        at > position + 12 + (now - updated) / 400))) reset();
    key = id;
    if (id && Number.isFinite(at)) {
      position = at;
      updated = now;
    }
    return generation;
  }
  function capture(token, at, caption, chapter) {
    if (!key || token !== generation || !Number.isFinite(at) || at > position + 2.5) return;
    if (at > position) {
      position = at;
    }
    const excerpt = String(caption || "").replace(/\s+/g, " ").trim().slice(-130);
    const text = [chapter?.slice(0, 32), excerpt].filter(Boolean).join(" — ");
    if (!text || fragments.some(f => f.text === text)) return;
    if (fragments.length && at - fragments.at(-1).at < 25) return;
    fragments.push({at, text, excerpt});
    if (fragments.length > 4) fragments.splice(1, 1);
  }
  function context(mc) {
    return {
      narrative: fragments.filter(f => f.at <= position - 15 &&
        !(mc.captionWindow && f.excerpt && mc.captionWindow.includes(f.excerpt)) &&
        !mc.captionWindow?.includes(f.text))
        .slice(-4).map(f => Math.floor(f.at) + "s: " + f.text),
      previousComments: comments.slice(),
    };
  }
  function comment(token, text) {
    if (key && token === generation && text) comments = [...comments, text.slice(0, 180)].slice(-2);
  }
  return {reset, observe, capture, context, comment, clearComments: () => { comments = []; }, current: () => generation};
}

const SERIOUS_VIDEO_RE = /\b(documental|documentary|analisis|analysis|ensayo|essay|tutorial|curso|course|historia|history|ciencia|science|noticia|news|debate|politica|politics|economia|economy|tecnologia|programming|programacion|codigo|coding|arquitectura|explicacion|explained|tragedia|caso\s+real|crimen|crime|podcast|entrevista|interview|filosofia|psychology|psicologia|review|resena|investigacion|guia|guide|conferencia|talk)\b/i;
const CALM_MUSIC_RE = /\b(lofi|lo-fi|chill|ambient|acustic|acoustic|piano|estudio|study|relax|sleep|dormir|calm|suave|jazz|bossa|soft|instrumental|rain|lluvia)\b/i;
const HYPE_MUSIC_RE = /\b(remix|trap|edm|rock|metal|phonk|opening|op\s*\d|hype|party|fiesta|dance|baila|electronic|techno|house|pop|rap|hip[\s-]?hop|anime)\b/i;

/**
 * Infer a sustained situational mood/tone from the currently playing content.
 */
export function playbackStyle(track, musicHint = false) {
  const title = String(track?.title || "").normalize("NFD").replace(/[\u0300-\u036f]/g, "");
  if (/\b(noticias?|noticiero|news|informativo|ultima hora|podcast|entrevista|debate)\b/i.test(title)) return "serious";
  const musical = /\b(music video|video musical|videoclip|official audio|official video|video oficial|cover|remix|lyrics?|mv|lo-?fi|phonk|edm|techno|balada|cancion)\b/i.test(title)
    || / - topic$|vevo$/i.test(track?.channel || "") || String(track?.category).toLowerCase() === "music";
  if (!musical && /\b(terror|horror|miedo|suspenso|suspense|paranormal|jumpscares?|creepypasta|scary)\b/i.test(title)) return "suspense";
  if (!musical && (SERIOUS_VIDEO_RE.test(title) || videoFormat(title) !== "indeterminado")) return "serious";
  if (!musical && !musicHint) return "video";
  return CALM_MUSIC_RE.test(title) || /\b(balada|acustic[ao]|triste)\b/i.test(title) ? "soft" : "music";
}

export function inferContentTone({
  track = null,
  videoDetails = null,
  audioOnly = false,
  isPlaying = false,
  audioVibe = null,
  captionWindow = "",
} = {}) {
  if (!isPlaying || !track) {
    return { mood: "idle", tone: "atento y sereno", reason: "en espera para charlar" };
  }
  const title = String(track?.title || "").trim();
  const channel = String(track?.channel || track?.artist || "").trim();
  const desc = String(videoDetails?.description || track?.description || "").slice(0, 320);
  const sample = `${title} ${channel} ${desc} ${String(captionWindow || "").slice(0, 200)}`
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "");

  const style = playbackStyle(track, audioOnly);
  if (style === "suspense") return { mood: "focus", tone: "expectante y cauteloso", reason: "viendo contenido de suspenso" };
  if (style === "serious" || (style === "video" && SERIOUS_VIDEO_RE.test(sample))) {
    return { mood: "focus", tone: "serio y analítico", reason: "viendo un video de análisis o tema serio" };
  }
  if (style === "video") return { mood: "focus", tone: "atento y curioso", reason: "viendo un video contigo" };
  if (style !== "soft" && (audioVibe === "intense" || audioVibe === "energetic")) {
    return { mood: "hype", tone: "alegre y enérgico", reason: "escuchando música animada" };
  }
  if (style === "soft" || audioVibe === "calm" || CALM_MUSIC_RE.test(sample)) {
    return { mood: "chill", tone: "tranquilo y cercano", reason: "escuchando música relajada" };
  }
  if (audioVibe === "groovy") {
    return { mood: "dj", tone: "animado en cabina", reason: "disfrutando el ritmo actual" };
  }
  if (HYPE_MUSIC_RE.test(sample)) {
    return { mood: "hype", tone: "alegre y enérgico", reason: "escuchando música animada" };
  }
  return { mood: "dj", tone: "cercano y relajado", reason: "escuchando música contigo" };
}

const CONVERSATION_MOOD_HOLD_MS = 3 * 60 * 1000;
const TURN_MOOD_HOLD_MS = 4 * 60 * 1000;

/**
 * Stateful tracker that preserves emotional continuity across turns and media playback.
 */
// Ephemeral signals only. Never store the user's words or infer what they do outside Playzi.
export function createSessionInteraction(nowFn = () => Date.now()) {
  const minute = 60000;
  let lastUser, signal, score, expression, expressedAt, returned, pending, revision;
  let quietUntil = 0, nextPersonal = 0, notice = "";
  function reset(keepQuiet = false) {
    revision = (revision || 0) + 1;
    lastUser = expressedAt = -Infinity;
    signal = expression = "";
    score = 0;
    returned = pending = false;
    nextPersonal = 0;
    notice = "";
    if (!keepQuiet) quietUntil = 0;
  }
  reset();
  function strength(now) {
    return Math.max(0, score - Math.floor((now - lastUser) / (3 * minute)));
  }
  function user(key, text, conversational = true) {
    const now = nowFn();
    revision++;
    const n = String(text || "").toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "")
      .replace(/[¿?¡!.,:;…]/g, " ").replace(/\s+/g, " ").trim();
    const stop = /^(?:por favor )?(?:dejame (?:en paz|tranquil[oa])|no (?:me )?(?:interrumpas|molestes|hables)|no hagas comentarios|sin comentarios|callate)(?: por favor)?$/.test(n);
    const decline = /^(ahora no|mejor no|no gracias|no insistas|basta)$/.test(n);
    const resume = /^(puedes hablar|ya puedes hablar|vuelve a comentar)$/.test(n);
    notice = stop ? "Pausé los comentarios espontáneos durante 30 minutos." :
      resume ? (now < quietUntil ? "Quité la pausa de los comentarios espontáneos." : "Los comentarios espontáneos ya estaban activos.") : "";
    if (stop || key === "bye") quietUntil = now + 30 * minute;
    else if (decline) quietUntil = Math.max(quietUntil, now + 10 * minute);
    else if (resume) quietUntil = 0;
    let next = "";
    if (stop || decline || key === "bye") next = "boundary";
    else if (conversational) {
      if (["sad","stress","sleepy","noSleep","dayMixed","work"].includes(key) ||
          /^(?:hoy |la verdad es que )?(?:estoy (?:muy |algo )?(?:triste|agobiad[oa]|cansad[oa])|me siento mal|tuve un mal dia)\b/.test(n)) next = "difficult";
      else if (["compliment","praise","affection"].includes(key)) next = "warmth";
      else if (key === "happy") next = "positive";
      else if (key === "laugh" || /^(?:(?:ja|je|ji){2,}|😂|🤣)+(?: |$)/u.test(n)) next = "humor";
    }
    const before = strength(now);
    returned = Number.isFinite(lastUser) && now - lastUser >= 5 * minute && now - lastUser <= 30 * minute;
    score = next ? (next === signal ? Math.min(3, before + 1) : 1) : Math.max(0, before - 1);
    if (next || score === 0) signal = next;
    lastUser = now;
    pending = false;
    return revision;
  }
  function snapshot() {
    const now = nowFn();
    const value = strength(now);
    return {signal: value ? signal : "", strength:value, returning:returned && now-lastUser < minute,
      expression:now-expressedAt < 3*minute ? expression : ""};
  }
  function reacted(token, reaction, canFollow = false) {
    if (revision !== token) return;
    expressedAt = nowFn();
    expression = reaction || "";
    pending = canFollow && score >= 2 && ["humor","warmth","positive"].includes(signal);
  }
  function ready() {
    const now = nowFn();
    return pending && now >= quietUntil && now >= nextPersonal &&
      now-lastUser >= 90000 && now-lastUser < 3*minute;
  }
  function consume() {
    pending = false;
    nextPersonal = nowFn() + 15 * minute;
  }
  function intensity(reaction) {
    if (!reaction) return undefined;
    const value = snapshot();
    if (!value.strength || value.signal === "boundary") return undefined;
    // Only vary an expression already chosen by the model.
    const level = 0.45 + value.strength * 0.12;
    return value.expression === reaction ? level - 0.1 : level;
  }
  return {reset, user, snapshot, reacted, ready, consume, intensity, notice:()=>notice, revision:()=>revision, quiet:()=>nowFn()<quietUntil};
}

export function createCompanionMoodTracker({ nowFn = () => Date.now() } = {}) {
  let currentMood = "idle";
  let situationalTone = "atento y sereno";
  let toneReason = "en espera para charlar";
  let source = "default";
  let updatedAt = nowFn();
  let trackKey = "";
  const recentMoods = [];

  const pushArc = (mood, reason) => {
    const label = String(mood || "idle");
    const last = recentMoods[recentMoods.length - 1];
    if (last && last.mood === label && last.reason === reason) return;
    recentMoods.push({ mood: label, reason: String(reason || "").slice(0, 48) });
    if (recentMoods.length > 3) recentMoods.shift();
  };

  return {
    syncMediaContext(input = {}) {
      const now = nowFn();
      const nextKey = input?.track ? String(input.track.url || input.track.id || input.track.title || "") : "";
      const trackChanged = nextKey !== trackKey;
      const inferred = inferContentTone(input);
      const holdingTurn = !trackChanged
        && source === "turn"
        && now - updatedAt < CONVERSATION_MOOD_HOLD_MS;

      if (holdingTurn) return this.getSnapshot();
      trackKey = nextKey;
      if (currentMood !== inferred.mood || toneReason !== inferred.reason || source !== "media") {
        currentMood = inferred.mood;
        situationalTone = inferred.tone;
        toneReason = inferred.reason;
        source = "media";
        updatedAt = now;
        pushArc(currentMood, toneReason);
      }
      return this.getSnapshot();
    },

    recordAssistantTurn({ mood = "idle", text = "", spontaneous = false } = {}) {
      const now = nowFn();
      const m = String(mood || "").trim().toLowerCase();
      if (!m || m === "loading") return this.getSnapshot();
      const toneByMood = {
        hype: "alegre y entusiasmado",
        party: "festivo y animado",
        dj: "animado en cabina",
        chill: "tranquilo y cálido",
        focus: "serio y analítico",
        sleep: "suave y relajado",
        confused: "pensativo y prudente",
        idle: "atento y sereno",
      };
      currentMood = toneByMood[m] ? m : "idle";
      situationalTone = toneByMood[currentMood] || "atento y sereno";
      if (!spontaneous && now - updatedAt < TURN_MOOD_HOLD_MS) {
        toneReason = "manteniendo el hilo de la conversación";
      } else if (spontaneous) {
        toneReason = "comentando lo que ocurre ahora";
      } else if (String(text || "").trim()) {
        toneReason = "conversando contigo";
      }
      source = "turn";
      updatedAt = now;
      pushArc(currentMood, toneReason);
      return this.getSnapshot();
    },

    getSnapshot() {
      return {
        currentMood,
        situationalTone,
        toneReason,
        recentMoodArc: recentMoods.map((e) => e.mood).join(" → "),
      };
    },
  };
}
