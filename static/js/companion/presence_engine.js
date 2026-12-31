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
    if (start <= pos + 0.5) {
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
    mc.chapters = details.chapters
      .map((c) => String(c?.title || "").trim().slice(0, 60))
      .filter(Boolean)
      .slice(0, 8);
    const activeChapter = _pickCurrentChapter(details.chapters, pos ?? 0);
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

  if (Object.keys(mc).length > 0) {
    base.mediaContext = mc;
  }
  return base;
}

const VISION_INTENT_RE = /qu[eé]\s+(ves|sale|hay|aparece|es\s+eso|muestra)|portada|miniatura|thumbnail|imagen|escena|pantalla|frame|cover|what(?:'s|\s+is)\s+(?:on|in)\s+(?:the\s+)?(?:screen|video|image|cover)|describe\s+(?:lo\s+que|la\s+imagen|el\s+video|the\s+scene)/i;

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

const SERIOUS_VIDEO_RE = /\b(documental|documentary|analisis|analysis|ensayo|essay|tutorial|curso|course|historia|history|ciencia|science|noticia|news|debate|politica|politics|economia|economy|tecnologia|programming|programacion|codigo|coding|arquitectura|explicacion|explained|tragedia|caso\s+real|crimen|crime|podcast|entrevista|interview|filosofia|psychology|psicologia|review|resena|investigacion|guia|guide|conferencia|talk)\b/i;
const CALM_MUSIC_RE = /\b(lofi|lo-fi|chill|ambient|acustic|acoustic|piano|estudio|study|relax|sleep|dormir|calm|suave|jazz|bossa|soft|instrumental|rain|lluvia)\b/i;
const HYPE_MUSIC_RE = /\b(remix|trap|edm|rock|metal|phonk|opening|op\s*\d|hype|party|fiesta|dance|baila|electronic|techno|house|pop|rap|hip[\s-]?hop|anime)\b/i;

/**
 * Infer a sustained situational mood/tone from the currently playing content.
 */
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

  if (!audioOnly && SERIOUS_VIDEO_RE.test(sample)) {
    return { mood: "focus", tone: "serio y analítico", reason: "viendo un video de análisis o tema serio" };
  }
  if (audioVibe === "intense" || audioVibe === "energetic") {
    return { mood: "hype", tone: "alegre y enérgico", reason: "escuchando música animada" };
  }
  if (audioVibe === "calm" || CALM_MUSIC_RE.test(sample)) {
    return { mood: "chill", tone: "tranquilo y cercano", reason: "escuchando música relajada" };
  }
  if (audioVibe === "groovy") {
    return { mood: "dj", tone: "animado en cabina", reason: "disfrutando el ritmo actual" };
  }
  if (HYPE_MUSIC_RE.test(sample)) {
    return { mood: "hype", tone: "alegre y enérgico", reason: "escuchando música animada" };
  }
  return audioOnly
    ? { mood: "dj", tone: "cercano y relajado", reason: "escuchando música contigo" }
    : { mood: "focus", tone: "atento y curioso", reason: "viendo un video contigo" };
}

const CONVERSATION_MOOD_HOLD_MS = 3 * 60 * 1000;
const TURN_MOOD_HOLD_MS = 4 * 60 * 1000;

/**
 * Stateful tracker that preserves emotional continuity across turns and media playback.
 */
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
