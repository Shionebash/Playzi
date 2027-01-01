import { createSceneTracker, sceneDifference, sceneReactionTimely, sceneStillCurrent } from "./scene_tracker.js";
import { matchLocal, normalize as normalizeLocalText } from "./local_conversation/commands.js";
import { social } from "./local_conversation/social.js";
import { createLocalDialogue, localFacts, localVoice } from "./local_conversation/engine.js";
import { createPersonalDj, applyDjPreferences, allowsComment, originalFirst, itemKey as djItemKey } from "./personal_dj.js";
import { prepareMediaPlan, executeMediaPlan } from "./media_tools.js";
import { conversationTurn, voiceTurn, SEARCH_TTL } from "./assistant_memory.js";
import { _isWatchedVideo, enqueueMediaBatch, moveMediaQueueItem, resumePersistedSession, toggleShuffle, cycleRepeat, toggleAutoplay } from "../player/engine.js";
import { discoverAuthor, channelVideos, videoPlan, validVideo, published, sortVideos } from "./video_plan.js";
import { api } from "../api.js";
import {
  callWithTimeout,
  fetchCompanionHabits,
  formatGreetingChipsForChat,
  greetingChipToCommand,
  shouldShowSessionGreeting,
} from "./habits_client.js";
import {
  buildCompanionContext,
  classifyAudioVibe,
  createCompanionMoodTracker,
  createSessionInteraction,
  inferContentTone,
  localVideoSummary,
  createVideoMemory,
  createSpontaneousScheduler,
  getPresenceProfileConfig,
  normalizePresenceProfile,
  shouldAttachVisionFrame,
} from "./presence_engine.js";
import {
  buildContextualChips,
  extractMusicQuerySlots,
  extractVideoQuerySlots,
  formatDjReply,
  isConversationalTrackOpinion,
  isLikelyLlmRefusal,
  matchChannelIdentity,
  normalizeChannelIdentity,
  parseAssistantCommand,
  rankSearchCandidates,
  selectFrequentUserPlaylist,
  stripAssistantSpeechMarkup,
} from "./assistant_router.js";
import {
  applyCompanionState,
  clearActiveRigLayers,
  dispatchPerformanceDirective,
  getActiveRigCapabilities,
  initCompanionBridge,
  isFloatingCompanionActive,
  notifyMascotSessionEvent,
  recordMascotBehavior,
  sendCompanionAssistantAudio,
  sendCompanionAssistantReply,
  sendCompanionChatSync,
  setMascotAssistantLip,
  setMascotAssistantState,
  setPersonalizedIdleGreeting,
  setSustainedMoodProvider,
  toggleActiveRigLayer,
} from "./mascot.js";
import { libmpvControl } from "../player/libmpv_bridge.js";
import { setEqEnabled, setEqPreset } from "../player/equalizer.js";
import { cancelSleepTimer, setSleepTimerMinutes } from "../player/sleep_timer.js";
import { getActiveLyricState } from "../player/lyrics.js";
import { getMascotAudioLevels } from "../player/audio.js";
import { playLocalRadioNow, playRediscoveryNow, acceptDjRadioUpdate } from "../views/local_radio.js";
import { $, IS_TAURI, state } from "../state.js";
import { setTheme, setView } from "../theme.js";

const LOCAL_AUDIO_ONLY_EXT_RE = /\.(?:mp3|flac|opus|ogg|m4a|wav|aac|wma)(?:$|\?)/i;
const chatHistory = [];
let historyUpdated = 0;
const recentRemarks = [];
const interaction = createSessionInteraction();
let dialogueVoice;
const HISTORY_LIMIT = 12;

function syncDialogueVoice(settings) {
  const llm = settings?.assistant?.llm;
  const custom = String(llm?.systemPrompt || "").trim();
  const voice = JSON.stringify([Boolean(llm?.enabled), custom, custom ? "" : settings?.personalityPreset, llm?.language]);
  if (dialogueVoice !== undefined && dialogueVoice !== voice) {
    chatHistory.length = 0;
    recentRemarks.length = 0;
    videoMemory.clearComments();
    interaction.reset(true);
    localDialogue.reset();
  }
  dialogueVoice = voice;
  return voice;
}

function historyForTurn(videoToken, profile, audioKey, opinion) {
  const limit = profile === "eco" ? 4 : profile === "alive" ? HISTORY_LIMIT : 8;
  return chatHistory.filter(turn => turn.videoToken === videoToken &&
    (!opinion || videoToken !== null || turn.audioKey === audioKey))
    .slice(-limit).map(({role, content}) => ({role, content}));
}

function remarkKey(text) {
  return normalizeLocalText(text).replace(/[^\p{L}\p{N} ]/gu, "").trim();
}

function repeatedRemark(reply, now) {
  const line = remarkKey(reply);
  return recentRemarks.some(item => item.at > now - SEARCH_TTL && item.line === line);
}
let searchGeneration = 0;
const MAX_SHARED_CHAT_MESSAGES = 40;

const _sharedSubscribers = new Set();
let _sharedChatLog = [];
let _sharedChips = [];
let _sharedBusy = false;
let _lastSearch = null;
let _pendingQuestion = null;
let _dispatchCmdFn = null;
let _resumeVideoFn = null;
let _lastHabitsPayload = null;
let _greetingInitInFlight = false;
let _sessionGreetingDoneAt = 0;

export function getCompanionHabitsCache() {
  return _lastHabitsPayload;
}

export function setCompanionHabitsCache(payload) {
  if (payload && typeof payload === "object") {
    _lastHabitsPayload = payload;
    refreshLocalChips();
    if (payload.greeting) {
      setPersonalizedIdleGreeting(payload.greeting);
    }
  }
}

export async function executeGreetingChip(chip) {
  const mapped = greetingChipToCommand(chip);
  if (!mapped) return { ok: false };
  if (mapped.type === "resume_video" && typeof _resumeVideoFn === "function") {
    return _resumeVideoFn(mapped.item, mapped.positionSecs);
  }
  if (mapped.intent) {
    return submitAssistantCommand({
      intent: mapped.intent,
      text: mapped.text,
      args: mapped.args,
      source: "greeting_chip",
    });
  }
  return { ok: false };
}

export async function initPersonalizedCompanionGreeting({ force = false } = {}) {
  if (_greetingInitInFlight) return _lastHabitsPayload;
  if (!force && !shouldShowSessionGreeting(_sessionGreetingDoneAt)) {
    return _lastHabitsPayload;
  }
  _greetingInitInFlight = true;
  try {
    const payload = await fetchCompanionHabits(api, { timeoutMs: 4500 });
    if (!payload || typeof payload !== "object") return null;
    _lastHabitsPayload = payload;
    refreshLocalChips();
    if (payload.greeting?.text) {
      setPersonalizedIdleGreeting(payload.greeting);
      const chips = formatGreetingChipsForChat(payload.greeting);
      const prefs = state.companion?.settings;
      const silentLocal = !prefs?.assistant?.llm?.enabled && prefs?.dj?.mode === "silent";
      if (!silentLocal && _sharedChatLog.length === 0 && payload.settings?.personalizedGreetingEnabled !== false && payload.settings?.learningEnabled !== false) {
        _pushSharedMessage({
          id: `greeting-${Date.now().toString(36)}`,
          role: "bot",
          text: payload.greeting.text,
          ok: true,
          mood: payload.greeting.mood || "idle",
          emoji: payload.greeting.emoji || "🎧",
          spontaneous: true,
          greetingChips: chips.length ? chips : undefined,
        });
        _syncChatToFloating();
      }
      _sessionGreetingDoneAt = Date.now();
    }
    return payload;
  } finally {
    _greetingInitInFlight = false;
  }
}
let _hubMsgSeq = 0;
let _hubVoiceModPromise = null;
let _hubActiveAudioReqId = "";
let _spontaneousInFlight = false;
let _personalDj = null;
const localDialogue = createLocalDialogue();
export function refreshAssistantChips() {
  const settings = state.companion?.settings;
  if (_sharedBusy) return;
  const track = state.player?.current;
  const ctx = {
    playlists: state.playlists,
    track,
    hasCurrentTrack: Boolean(track),
    audioOnly: Boolean(state.player?.audioOnly),
    personalityPreset: String(settings?.personalityPreset || "auto"),
    hourOfDay: new Date().getHours(),
    hasRecentSearchAlternatives: _hasValidLastSearch() && _lastSearch.candidates.length > 1,
  };
  _sharedChips = settings?.assistant?.llm?.enabled
    ? buildContextualChips(ctx)
    : localDialogue.chips(ctx, localFacts(settings, _lastHabitsPayload));
  _notifySharedSubscribers();
  _syncChatToFloating();
}
const refreshLocalChips = refreshAssistantChips;
let _getPlaybackPositionFn = null;
let _watchAlongTimer = null;
const videoMemory = createVideoMemory();
function observeVideo() {
  const cur = state.player?.current;
  const id = !state.player?.audioOnly && cur && (_extractVideoId(cur) || cur.url || cur.id || cur.title);
  return videoMemory.observe(id, _currentPosSecs());
}

let _captionCache = { videoId: "", atBucket: -1, text: "" };
const _moodTracker = createCompanionMoodTracker();
setSustainedMoodProvider(() => _moodTracker.getSnapshot());

export function getCompanionSustainedMood() {
  return _moodTracker.getSnapshot();
}

const CAPTION_FETCH_TIMEOUT_MS = 1800;
const SPONTANEOUS_LLM_TIMEOUT_MS = 15000;
const VISION_MAX_DIM = 512;
const VISION_JPEG_QUALITY = 0.72;
const VISION_MAX_DATA_URL_CHARS = 350000;
const VISION_IMAGE_TIMEOUT_MS = 1200;

function _extractVideoId(cur) {
  if (!cur || typeof cur !== "object") return "";
  const direct = String(cur.videoId || cur.id || "").trim();
  if (/^[A-Za-z0-9_-]{11}$/.test(direct)) return direct;
  const rawUrl = String(cur.url || "").trim();
  if (!rawUrl) return "";
  const m = rawUrl.match(/[?&]v=([A-Za-z0-9_-]{11})/)
    || rawUrl.match(/youtu\.be\/([A-Za-z0-9_-]{11})/)
    || rawUrl.match(/\/(?:shorts|live|embed)\/([A-Za-z0-9_-]{11})/);
  return m ? m[1] : "";
}

function _currentPlaybackMeta() {
  const cur = state.player?.current || null;
  let snap = null;
  try {
    snap = typeof _getPlaybackPositionFn === "function" ? _getPlaybackPositionFn() : null;
  } catch (_) {}
  const currentTime = Number.isFinite(snap?.currentTime)
    ? snap.currentTime
    : (Number.isFinite(state.player?.currentTime)
      ? state.player.currentTime
      : (Number.isFinite(state.player?.posSecs) ? state.player.posSecs : null));
  const duration = Number.isFinite(snap?.duration) && snap.duration > 0
    ? snap.duration
    : (Number.isFinite(state.player?.duration) && state.player.duration > 0
      ? state.player.duration
      : (Number.isFinite(cur?.durationSecs) && cur.durationSecs > 0 ? cur.durationSecs : null));
  const paused = typeof snap?.paused === "boolean"
    ? snap.paused
    : Boolean(state.player?.paused);
  return { currentTime, duration, paused };
}

function _currentPosSecs() {
  return _currentPlaybackMeta().currentTime;
}

function _activeLyricText() {
  try {
    const lyr = getActiveLyricState();
    return String(lyr?.text || "").trim();
  } catch (_) {
    return "";
  }
}

async function _fetchCaptionWindowSafe(cur, posSecs, profile) {
  if (profile === "eco" || _activeLyricText()) {
    return "";
  }
  const videoId = _extractVideoId(cur);
  if (!videoId) return "";
  const atSecs = Number.isFinite(posSecs) ? Math.max(0, Math.floor(posSecs)) : 0;
  const lang = String(state.companion?.settings?.assistant?.llm?.language || "es").trim() || "es";
  const atBucket = Math.floor(atSecs / 5);
  if (_captionCache.videoId === videoId && _captionCache.lang === lang && _captionCache.atBucket === atBucket && _captionCache.atSecs <= atSecs) {
    return _captionCache.text;
  }
  const url = `/api/companion/captions?videoId=${encodeURIComponent(videoId)}&at=${atSecs}&lang=${encodeURIComponent(lang)}`;
  let timer = null;
  try {
    const res = await Promise.race([
      api.get(url),
      new Promise((_, reject) => {
        timer = setTimeout(() => reject(new Error("caption-timeout")), CAPTION_FETCH_TIMEOUT_MS);
      }),
    ]);
    const text = String(res?.captionWindow || "").trim();
    _captionCache = { videoId, lang, atBucket, atSecs, text };
    return text;
  } catch (_) {
    return "";
  } finally {
    if (timer) clearTimeout(timer);
  }
}

function visionCanvas(source, srcW, srcH, maxDim = VISION_MAX_DIM) {
  if (typeof document === "undefined" || !srcW || !srcH) return null;
  const scale = Math.min(1, maxDim / Math.max(srcW, srcH));
  const w = Math.max(1, Math.round(srcW * scale));
  const h = Math.max(1, Math.round(srcH * scale));
  const canvas = document.createElement("canvas");
  canvas.width = w;
  canvas.height = h;
  const ctx2d = canvas.getContext?.("2d");
  if (!ctx2d) return null;
  ctx2d.drawImage(source, 0, 0, w, h);
  return canvas;
}

function _canvasToVisionDataUrl(source, srcW, srcH) {
  const canvas = visionCanvas(source, srcW, srcH);
  if (!canvas) return null;
  const dataUrl = canvas.toDataURL("image/jpeg", VISION_JPEG_QUALITY);
  if (
    typeof dataUrl === "string"
    && dataUrl.startsWith("data:image/jpeg;base64,")
    && dataUrl.length <= VISION_MAX_DATA_URL_CHARS
  ) {
    return dataUrl;
  }
  return null;
}

async function _captureVisualFrame(cur) {
  if (typeof document === "undefined") return null;
  try {
    if (state.player.libmpvActive && !state.player.audioOnly && state.companion?.settings?.sceneReactionsEnabled) {
      const source = await nativeSceneImage();
      const dataUrl = _canvasToVisionDataUrl(source, source.naturalWidth, source.naturalHeight);
      if (dataUrl) return { dataUrl, source: "video_frame" };
    }
    const videoEl = !state.player.libmpvActive && (document.getElementById("webPlayerVideo_html5_api") || document.getElementById("webPlayerVideo"));
    if (
      videoEl
      && !state.player.audioOnly
      && Number(videoEl.readyState) >= 2
      && Number(videoEl.videoWidth) > 0
      && Number(videoEl.videoHeight) > 0
    ) {
      const frame = _canvasToVisionDataUrl(videoEl, videoEl.videoWidth, videoEl.videoHeight);
      if (frame) return { dataUrl: frame, source: "video_frame" };
    }
  } catch (_) {
    // Tainted canvas or video unavailable; fall back to thumbnail.
  }

  const thumbUrl = String(cur?.thumbnail || "").trim();
  if (!thumbUrl || typeof Image === "undefined") return null;
  const fallbackSource = state.player.audioOnly ? "album_cover" : "thumbnail";
  return new Promise((resolve) => {
    let settled = false;
    const finish = (val) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(val);
    };
    const timer = setTimeout(() => finish(null), VISION_IMAGE_TIMEOUT_MS);
    try {
      const img = new Image();
      img.crossOrigin = "anonymous";
      img.onload = () => {
        try {
          const dataUrl = _canvasToVisionDataUrl(img, img.naturalWidth || img.width, img.naturalHeight || img.height);
          finish(dataUrl ? { dataUrl, source: fallbackSource } : null);
        } catch (_) {
          finish(null);
        }
      };
      img.onerror = () => finish(null);
      img.src = thumbUrl;
    } catch (_) {
      finish(null);
    }
  });
}

async function _captureVisualFrameDataUrl(cur) {
  const visual = await _captureVisualFrame(cur);
  return visual?.dataUrl || null;
}

let _recentRecommendedPlaylists = [];

function _isMixRecItem(item) {
  if (!item || typeof item !== "object") return false;
  const rt = String(item.resultType || "").toLowerCase();
  const url = String(item.url || "");
  return rt === "mix" || /[?&]list=RD/i.test(url) || (rt === "playlist" && /\bmix\b/i.test(String(item.title || item.name || "")));
}

function _getAllPlayablePlaylists() {
  const combined = [];
  const seen = new Set();
  const pushUnique = (obj, label) => {
    const clean = String(label || "").trim();
    if (!clean) return;
    const key = clean.toLowerCase();
    if (seen.has(key)) return;
    seen.add(key);
    combined.push(obj);
  };
  const topNames = Array.isArray(_lastHabitsPayload?.profile?.topPlaylists)
    ? _lastHabitsPayload.profile.topPlaylists.map((p) => String(p?.name || "").trim()).filter(Boolean)
    : [];
  for (const name of topNames) {
    pushUnique({ name }, name);
  }
  for (const pl of Array.isArray(state.playlists) ? state.playlists : []) {
    pushUnique(pl, pl?.name);
  }
  for (const pl of Array.isArray(state.musicPlaylists) ? state.musicPlaylists : []) {
    pushUnique({ ...pl, name: pl?.title || pl?.name || "" }, pl?.title || pl?.name);
  }
  for (const it of Array.isArray(state.musicRecommendations) ? state.musicRecommendations : []) {
    if (_isMixRecItem(it)) {
      pushUnique({ ...it, name: it?.title || it?.name || "" }, it?.title || it?.name);
    }
  }
  return combined;
}

function _prioritizeChannelsForPrompt(rawChannels, userText = "", limit = 30) {
  const list = (Array.isArray(rawChannels) ? rawChannels : [])
    .map((c) => String(typeof c === "string" ? c : (c?.name || c?.title || "")).trim())
    .filter(Boolean);
  if (list.length <= limit || !userText) return list.slice(0, limit);
  const compactPrompt = normalizeChannelIdentity(userText);
  const scored = list.map((name, idx) => {
    const compactName = normalizeChannelIdentity(name);
    let rank = 0;
    if (compactName.length >= 3 && compactPrompt.includes(compactName)) {
      rank = 100 + compactName.length;
    } else if (matchChannelIdentity(userText, name).kind === "exact") {
      rank = 200;
    }
    return { name, idx, rank };
  });
  scored.sort((a, b) => (b.rank - a.rank) || (a.idx - b.idx));
  return scored.slice(0, limit).map((s) => s.name);
}

function _buildCurrentRequestContext(ctx, cur, captionWindow = null, userText = "") {
  const profile = normalizePresenceProfile(state.companion?.settings?.presenceProfile || "balanced");
  const meta = _currentPlaybackMeta();
  const queue = Array.isArray(state.player.queue) ? state.player.queue : [];
  const queueIndex = Number.isFinite(state.player.index) ? state.player.index : -1;
  let audioMetrics = null;
  try {
    audioMetrics = getMascotAudioLevels() || null;
  } catch (_) {}
  const currentLyric = _activeLyricText() || null;
  const built = buildCompanionContext({
    profile,
    track: cur,
    videoDetails: state.player.details || cur?.details || null,
    positionSecs: meta.currentTime,
    durationSecs: meta.duration,
    audioOnly: ctx.audioOnly,
    isPlaying: !state.player.loading && Boolean(cur) && !meta.paused,
    queue,
    queueIndex,
    audioMetrics,
    currentLyric,
    captionWindow: captionWindow || null,
    playlists: ctx.playlists,
    personalityPreset: ctx.personalityPreset,
  });
  if (built.mediaContext && !ctx.audioOnly && cur) {
    const mc = built.mediaContext;
    delete mc.audioVibe;
    Object.assign(mc, videoMemory.context(mc));
    videoMemory.capture(videoMemory.current(), meta.currentTime, mc.captionWindow, mc.currentChapter);
  }
  const channels = _prioritizeChannelsForPrompt(state.channels, userText, 30);
  if (channels.length > 0) built.channels = channels;
  built.companionState = _moodTracker.syncMediaContext({
    track: cur,
    videoDetails: state.player.details || cur?.details || null,
    audioOnly: ctx.audioOnly,
    isPlaying: built.isPlaying,
    audioVibe: built.mediaContext?.audioVibe || null,
    captionWindow: captionWindow || "",
  });
  if (profile !== "eco") built.companionState.interaction = interaction.snapshot();
  const caps = getActiveRigCapabilities?.() || null;
  if (caps) {
    const exprCatalog = Array.isArray(caps.expressionCatalog) ? caps.expressionCatalog : [];
    const safeItems = exprCatalog.filter((e) => e && e.usagePolicy === "auto").slice(0, 12);
    const exprs = Array.isArray(caps.safeExpressions) && caps.safeExpressions.length
      ? caps.safeExpressions.slice(0, 16)
      : safeItems.map((e) => e.name);
    const expressionPalette = safeItems.map((e) => (
      e.label && String(e.label).toLowerCase() !== String(e.name).toLowerCase()
        ? `${e.name} (${e.label})`
        : e.name
    ));
    const onRequestItems = Array.isArray(caps.onRequestAssets) ? caps.onRequestAssets.slice(0, 12) : [];
    const toggles = onRequestItems.map((e) => (
      e.label && String(e.label).toLowerCase() !== String(e.name).toLowerCase()
        ? `${e.name} (${e.label})`
        : e.name
    ));
    const mots = Array.isArray(caps.allMotionGroups) ? caps.allMotionGroups.slice(0, 8) : [];
    if (exprs.length || expressionPalette.length || toggles.length || mots.length) {
      built.avatar = {
        engine: caps.engine || "live2d",
        expressions: exprs,
        ...(expressionPalette.length ? { expressionPalette } : {}),
        ...(toggles.length ? { toggles } : {}),
        motions: mots,
      };
    }
  }
  return built;
}

function _dispatchFloatingTts(requestId, text) {
  const cleanSpeech = stripAssistantSpeechMarkup(text);
  api.post("/api/companion/assistant/tts", { text: cleanSpeech })
    .then((ttsRes) => {
      if (ttsRes?.audioBase64) {
        sendCompanionAssistantAudio({
          requestId,
          audioBase64: ttsRes.audioBase64,
          mimeType: ttsRes.mimeType || "audio/mpeg",
        });
      } else {
        sendCompanionAssistantAudio({ requestId, fallbackSystem: true, error: "empty_audio" });
      }
    })
    .catch((err) => {
      sendCompanionAssistantAudio({
        requestId,
        fallbackSystem: true,
        error: err?.message || "tts_request_failed",
      });
    });
}

function _spontaneousPromptFor(kind, meta = {}) {
  const cur = state.player.current || null;
  const title = cur?.title ? `"${cur.title}"` : "la pista actual";
  const channel = cur?.channel ? ` de ${cur.channel}` : "";
  if (cur && !state.player.audioOnly && ["spontaneous_track_change", "spontaneous_replay", "spontaneous_skip"].includes(kind)) {
    return "Comenta el vídeo actual solo a partir de lo que se sabe. No presupongas que es música.";
  }
  switch (kind) {
    case "spontaneous_personal":
      return "Ha habido una pausa en el chat. Si encaja, retoma un detalle compartido en una frase sin pedir respuesta. Si no, usa [silencio].";
    case "spontaneous_skip":
      return `El usuario acaba de saltar ${meta.count || 3} canciones seguidas. Comenta el cambio solo si aporta algo nuevo.`;
    case "spontaneous_replay":
      return `El usuario repitió ${title} ${meta.count || 2} veces seguidas. Coméntalo brevemente.`;
    case "spontaneous_radio": {
      const top = Array.isArray(meta.upcoming) && meta.upcoming.length
        ? meta.upcoming.slice(0, 3).join(", ")
        : title;
      return `Acabas de armar una radio con: ${top}. Presenta la selección en una frase.`;
    }
    case "spontaneous_rediscovery":
      return `El usuario volvió a escuchar ${title} después de tiempo. Coméntalo en una frase natural.`;
    case "spontaneous_video_intro":
      return `El usuario lleva viendo ${title}${channel} desde hace unos segundos. Haz un comentario breve y natural (1 frase) reaccionando al video, usando su título, descripción o subtítulos si están disponibles.`;
    case "spontaneous_video_milestone":
      return `El usuario sigue viendo ${title}${channel}. Comenta un detalle nuevo del fragmento actual. Relaciónalo con lo anterior solo si hay evidencia.`;
    case "spontaneous_chapter":
      return `El video ${title} acaba de entrar al capítulo "${meta.chapterTitle || "siguiente sección"}". Reacciona con un comentario muy breve y natural.`;
    case "spontaneous_visual":
      if (meta.imageSource === "thumbnail") {
        return `Mira la miniatura del video ${title}${channel} en la imagen adjunta y haz un comentario breve y natural (1 frase) sobre lo que se ve.`;
      }
      if (meta.imageSource === "album_cover") {
        return `Mira la portada de ${title}${channel} en la imagen adjunta y haz un comentario breve y natural (1 frase) sobre su estética o ambiente.`;
      }
      return `Mira la escena actual del video ${title}${channel} en la imagen adjunta y haz un comentario breve y natural (1 frase) sobre lo que ves o está pasando.`;
    default:
      return `Ahora suena ${title}. Haz un comentario breve y natural si encaja con el ambiente.`;
  }
}

const scenes = createSceneTracker();

function sceneEnabled() {
  const s = state.companion?.settings;
  return s?.sceneReactionsEnabled && s.visionEnabled && s.assistant?.llm?.enabled &&
    s.presenceProfile === "alive" && s.enabled !== false && !s.reducedMotion &&
    allowsComment(s, "spontaneous_visual", true) && !interaction.quiet() &&
    !state.player.audioOnly && !state.player.loading && !state.player.buffering &&
    !_sharedBusy && !_currentPlaybackMeta().paused;
}

async function sceneRequest(path, body, timeout) {
  let timer;
  try {
    return await Promise.race([api.post(path, body), new Promise((_, reject) => {
      timer = setTimeout(() => reject(new Error("scene_timeout")), timeout);
    })]);
  } finally {
    clearTimeout(timer);
  }
}

async function nativeSceneImage() {
  const frame = await sceneRequest("/api/companion/scene-frame", {}, 2500);
  const source = new Image();
  source.src = "data:image/jpeg;base64," + frame.jpeg;
  await source.decode();
  return source;
}

async function captureScene() {
  let source;
  if (state.player.libmpvActive) {
    source = await nativeSceneImage();
  } else {
    source = document.getElementById("webPlayerVideo_html5_api") || document.getElementById("webPlayerVideo");
    if (!source?.videoWidth || source.readyState < 2 || source.seeking || source.paused) return null;
  }
  return { source, pixels: sampleScene(source) };
}

let sceneSampler;
function sampleScene(source) {
  if (!sceneSampler) {
    const canvas = document.createElement("canvas");
    canvas.width = 16;
    canvas.height = 9;
    sceneSampler = canvas.getContext("2d", { willReadFrequently: true });
  }
  const ctx = sceneSampler;
  ctx.drawImage(source, 0, 0, 16, 9);
  return ctx.getImageData(0, 0, 16, 9).data;
}

async function encodeScene(src) {
  const w = src.videoWidth || src.naturalWidth;
  const h = src.videoHeight || src.naturalHeight;
  const canvas = visionCanvas(src, w, h, localSceneModel() ? 384 : VISION_MAX_DIM);
  if (!canvas) return null;
  if (!canvas.toBlob) return _canvasToVisionDataUrl(src, w, h);
  const blob = await new Promise(resolve => canvas.toBlob(resolve, "image/jpeg", VISION_JPEG_QUALITY));
  if (!blob || blob.type !== "image/jpeg" || blob.size > (VISION_MAX_DATA_URL_CHARS - 24) * 0.75) return null;
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result);
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(blob);
  });
}

function localSceneModel() {
  try {
    const url = new URL(state.companion.settings.assistant.llm.baseUrl);
    return ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname);
  } catch { return false; }
}

async function reactToScene(token, at) {
  const start = Date.now();
  if (_spontaneousInFlight || !Number.isFinite(at) || !sceneEnabled() || !scenes.ready(token, start)) return;
  const revision = interaction.revision();
  const current = () => sceneEnabled() && revision === interaction.revision() && observeVideo() === token &&
    sceneStillCurrent(at, _currentPosSecs(), Date.now() - start);
  _spontaneousInFlight = true;
  try {
    // Defer GPU readback until the browser has had a chance to paint.
    if (typeof requestIdleCallback === "function") {
      await new Promise(resolve => requestIdleCallback(resolve, {timeout: 120}));
      if (!current()) return;
    }
    const frame = await captureScene();
    if (!frame || !current()) return;
    const text = scenes.submit(token, frame.pixels, start, localSceneModel());
    if (!text) return;
    const src = frame.source;
    const imageDataUrl = await encodeScene(src);
    if (!imageDataUrl || !current()) return;
    const result = await sceneRequest("/api/companion/assistant/chat", {
      triggerKind: "spontaneous_scene", text, imageDataUrl, imageSource: "video_frame",
      history: [], context: { presenceProfile: "alive", isPlaying: true, audioOnly: false },
    }, SPONTANEOUS_LLM_TIMEOUT_MS);
    if (!current()) return;
    // A cut can happen even during a fast inference. Reuse the live web
    // element for a tiny local comparison without another model request.
    if (src.videoWidth && !sceneReactionTimely(sceneDifference(frame.pixels, sampleScene(src)), Date.now() - start, result)) return;
    if (scenes.accept(token, result, Date.now())) silentReaction(result, revision);
  } catch {
    scenes.fail(token, Date.now());
  } finally {
    _spontaneousInFlight = false;
  }
}

function silentReaction(pose, revision) {
  const settings = state.companion?.settings;
  if (_sharedBusy || interaction.quiet() || revision !== interaction.revision() ||
      settings?.enabled === false || settings?.reducedMotion || settings?.reactionsEnabled === false ||
      (!pose.complexEmotion && !pose.expression && (!pose.gesture || pose.gesture === "none"))) return;
  const dir = dispatchPerformanceDirective({
    source:"spontaneous", gesture:pose.gesture || "none", mood:pose.mood || "idle",
    complexEmotion:pose.complexEmotion, expression:pose.expression,
    durationSecs:pose.complexEmotion ? 1.8 : 1.2,
    intensity:pose.emotionIntensity ?? 0.45, caption:"", speakCadenceMs:0,
  }, {silent:true});
  if (!dir) return;
  interaction.reacted(revision, dir.complexEmotion || dir.mood);
  _moodTracker.recordAssistantTurn({mood:dir.mood, spontaneous:true});
}

function personalAllowed(settings) {
  return normalizePresenceProfile(settings?.presenceProfile || "balanced") === "alive" &&
    (settings.dj?.mode || "companion") === "companion" && settings.enabled !== false &&
    (!state.player.current || state.player.audioOnly) && !state.player.loading &&
    !_pendingQuestion && allowsComment(settings, "spontaneous_personal", false);
}

async function _runSpontaneousComment(kind, meta = {}) {
  if (_spontaneousInFlight || _sharedBusy) return;
  const settings=state.companion?.settings;
  const voice = syncDialogueVoice(settings);
  const personal = kind === "spontaneous_personal";
  if (interaction.quiet() || (personal ? !personalAllowed(settings) || !interaction.ready()
    : !allowsComment(settings,kind,!state.player.audioOnly))) return;
  const revision = interaction.revision();
  if (personal) interaction.consume();
  const customVoice = settings?.assistant?.llm?.enabled && settings.assistant.llm.systemPrompt?.trim();
  const intro = !customVoice && state.player.audioOnly && kind === "spontaneous_track_change"
    ? _personalDj?.transition(state.player.current) : "";
  const localOnly = !settings?.assistant?.llm?.enabled;
  if (localOnly && personal) {
    const {signal} = interaction.snapshot();
    const style = localVoice(settings).style;
    const pose = style === "reserved" || style === "neutral" ? {gesture:"nod",mood:"focus"}
      : signal === "humor" ? {gesture:"wink",mood:"hype",complexEmotion:"smug"}
      : signal === "warmth" ? {gesture:"shy",mood:"chill",complexEmotion:"flustered"}
      : {gesture:"nod",mood:"hype"};
    return silentReaction(pose, revision);
  }
  if (localOnly && !state.player.audioOnly &&
      ["spontaneous_video_intro","spontaneous_video_milestone","spontaneous_visual","spontaneous_track_change"].includes(kind)) {
    if (!state.player.current || state.player.loading || _currentPlaybackMeta().paused) return;
    return silentReaction({mood:"focus",gesture:kind === "spontaneous_video_intro" ? "thinking" : "nod"}, revision);
  }
  const localComment = localOnly && !intro
    ? localDialogue.render(kind === "spontaneous_visual" ? "spontaneous_video_intro" : kind, {
        settings, ctx:{track:state.player.current}, chapter:meta.chapterTitle,
        facts:localFacts(settings,_lastHabitsPayload),
      }) : null;
  const profile = normalizePresenceProfile(state.companion?.settings?.presenceProfile || "balanced");
  if (profile === "eco") return;

  _spontaneousInFlight = true;
  let timer = null;

  try {
    const cur = state.player.current || null;
    const ctx = {
      audioOnly: Boolean(state.player.audioOnly),
      playlists: Array.isArray(state.playlists) ? state.playlists : [],
      personalityPreset: String(state.companion?.settings?.personalityPreset || "auto"),
    };
    const videoToken = !ctx.audioOnly && cur ? observeVideo() : null;
    let llmRes = intro ? {reply:intro,mood:"dj",gesture:"hype"} : localComment;
    if (!localOnly && !llmRes) {
      const captionWindow = personal ? "" : await _fetchCaptionWindowSafe(cur, _currentPosSecs(), profile);
      const visionEnabled = Boolean(state.companion?.settings?.visionEnabled);
      let effectiveKind = kind;
      let visual = shouldAttachVisionFrame("", {
        profile,
        visionEnabled,
        triggerKind: kind,
      })
        ? await _captureVisualFrame(cur)
        : null;
      if (videoToken !== null && (observeVideo() !== videoToken || state.player.audioOnly)) return;
      if (kind === "spontaneous_visual" && visual?.source === "thumbnail" && Number(meta?.watchedSecs) > 0) {
        effectiveKind = "spontaneous_video_milestone";
        visual = null;
      }
      if (effectiveKind === "spontaneous_visual" && !visual?.dataUrl) return;
      if (revision !== interaction.revision()) return;
      const chatBody = {
        text: _spontaneousPromptFor(effectiveKind, { ...meta, imageSource: visual?.source }),
        triggerKind: effectiveKind,
        history: Date.now() - historyUpdated < SEARCH_TTL
          ? historyForTurn(videoToken, profile, cur?.url || cur?.id || cur?.title, !personal).slice(personal ? -4 : -2)
          : [],
        context: _buildCurrentRequestContext(ctx, cur, captionWindow, cur?.title || ""),
      };
      if (visual?.dataUrl) {
        chatBody.imageDataUrl = visual.dataUrl;
        chatBody.imageSource = visual.source;
      }
      llmRes = await Promise.race([
        api.post("/api/companion/assistant/chat", chatBody),
        new Promise((_, reject) => {
          timer = setTimeout(() => reject(new Error("spontaneous_llm_timeout")), SPONTANEOUS_LLM_TIMEOUT_MS);
        }),
      ]);
    }
    const reply = String(llmRes?.reply || "").trim();
    if (videoToken !== null && observeVideo() !== videoToken) return;
    if (voice !== syncDialogueVoice(state.companion?.settings) || repeatedRemark(reply, Date.now())) return;
    if (!reply || revision !== interaction.revision() ||
        _sharedBusy || cur?.url !== state.player.current?.url || interaction.quiet() ||
        (personal ? !personalAllowed(state.companion?.settings) || llmRes?.action
          : !allowsComment(state.companion?.settings,kind,!state.player.audioOnly))) return;
    if (/^\[silencio\][.!]?$/i.test(reply)) {
      if (state.player.current && !ctx.audioOnly && (_currentPlaybackMeta().paused || state.player.loading)) return;
      return silentReaction(llmRes, revision);
    }
    const mood = String(llmRes?.mood || "idle");
    const emoji = llmRes?.emoji !== undefined ? String(llmRes.emoji) : "♪";
    const quickChips = Array.isArray(llmRes?.quickChips) ? llmRes.quickChips.slice(0, 3) : [];
    const wantSpeak = Boolean(
      state.companion?.settings?.djVoiceEnabled
      && state.companion?.settings?.spontaneousTtsEnabled && !localComment?.personal,
    );
    const floatingActive = isFloatingCompanionActive();
    const ttsMode = String(state.companion?.settings?.assistant?.tts?.mode || "system");
    const pendingAudio = Boolean(wantSpeak && ttsMode !== "system" && floatingActive);
    const reqId = `spont-${Date.now()}-${++_hubMsgSeq}`;
    const directive = dispatchPerformanceDirective({
      source: "spontaneous",
      mood,
      gesture: llmRes?.gesture,
      expression: llmRes?.expression || null,
      complexEmotion: llmRes?.complexEmotion || null,
      intensity: llmRes?.emotionIntensity ?? (localOnly ? undefined : interaction.intensity(llmRes?.complexEmotion)),
      emoji,
      caption: reply,
      ok: true,
      llmAudit: llmRes?.audit || null,
    }, { voiceActive: wantSpeak });
    _moodTracker.recordAssistantTurn({ mood: directive.mood, text: reply, spontaneous: true });
    interaction.reacted(revision, llmRes?.complexEmotion || directive.mood);
    if (personal && chatHistory.at(-1)?.role === "assistant" && chatHistory.at(-1).videoToken === null) {
      const last = chatHistory.at(-1);
      last.content = last.content.slice(0, 120) + "\n" + reply.slice(0, 155);
    }
    _pushSharedMessage({
      id: reqId,
      role: "bot",
      text: reply,
      ok: true,
      mood: directive.mood,
      emoji: directive.emoji,
      spontaneous: true,
    });
    recentRemarks.push({line:remarkKey(reply), at:Date.now()});
    if (recentRemarks.length > 6) recentRemarks.shift();
    if (!localOnly && videoToken !== null) videoMemory.comment(videoToken, reply);
    const resolvedGesture = directive.gesture && directive.gesture !== "none" ? directive.gesture : "";
    sendCompanionAssistantReply({
      requestId: reqId,
      directiveId: directive.id,
      durationSecs: directive.durationSecs,
      speakCadenceMs: directive.speakCadenceMs,
      ok: true,
      reply,
      mood: directive.mood,
      emoji: directive.emoji,
      gesture: directive.gesture,
      expression: directive.expression || undefined,
      complexEmotion: directive.complexEmotion || undefined,
      intensity: directive.complexEmotion ? directive.intensity : undefined,
      quickChips: quickChips.length ? quickChips : undefined,
      speak: wantSpeak && floatingActive,
      pendingAudio,
      spontaneous: true,
    });
    if (pendingAudio) {
      _dispatchFloatingTts(reqId, reply);
    } else if (wantSpeak && !floatingActive) {
      _speakInHub({ requestId: reqId, text: reply, ttsMode });
    }
    if (typeof window !== "undefined" && typeof window.dispatchEvent === "function") {
      window.dispatchEvent(new CustomEvent("playzi-companion-bubble", {
        detail: {
          reply,
          mood: directive.mood,
          emoji: directive.emoji,
          gesture: resolvedGesture,
          quickChips,
          ok: true,
          speaking: wantSpeak && !floatingActive,
          spontaneous: true,
        },
      }));
    }
  } catch (_) {
    // Silent fallback: spontaneous comments must never show errors or spam chat.
  } finally {
    if (timer) clearTimeout(timer);
    _spontaneousInFlight = false;
  }
}

const _spontaneousScheduler = createSpontaneousScheduler({
  getProfile: () => state.companion?.settings?.presenceProfile || "balanced",
  isBusy: () => _sharedBusy || _spontaneousInFlight,
  onTrigger: (kind, meta) => {
    void _runSpontaneousComment(kind, meta);
  },
});

const _SPONTANEOUS_EVENT_KINDS = {
  radio_start: "spontaneous_radio",
  video_watch_intro: "spontaneous_video_intro",
  video_watch_milestone: "spontaneous_video_milestone",
  chapter_change: "spontaneous_chapter",
};

export function triggerSpontaneousCompanionEvent(eventType, meta = {}) {
  const canonicalKind = _SPONTANEOUS_EVENT_KINDS[eventType] || ("spontaneous_" + eventType);
  if (interaction.quiet()) return false;
  if (eventType === "personal") {
    if (!personalAllowed(state.companion?.settings) || !interaction.ready()) return false;
  } else if (!allowsComment(state.companion?.settings, canonicalKind, !state.player.audioOnly)) return false;
  return _spontaneousScheduler.notifyEvent(eventType, meta);
}

function _waitNextFrame() {
  return new Promise((resolve) => {
    let done = false;
    const finish = () => {
      if (done) return;
      done = true;
      resolve();
    };
    const timer = setTimeout(finish, 120);
    if (typeof requestAnimationFrame === "function") {
      requestAnimationFrame(() => {
        clearTimeout(timer);
        finish();
      });
    }
  });
}

function _shuffleCopy(items) {
  const arr = items.slice();
  for (let i = arr.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [arr[i], arr[j]] = [arr[j], arr[i]];
  }
  return arr;
}

async function _bringMainWindowToFront() {
  if (IS_TAURI && window.__TAURI__?.core?.invoke) {
    await window.__TAURI__.core.invoke("show_main_window").catch(() => {});
  }
}

function _hasValidLastSearch() {
  return Boolean(
    _lastSearch
    && Array.isArray(_lastSearch.candidates)
    && _lastSearch.candidates.length > 0
    && (Date.now() - _lastSearch.timestamp) < SEARCH_TTL
  );
}

function _buildAlternativeOptions(candidates, activeIndex = 0, maxItems = 3, opts = {}) {
  const isVideo = Boolean(opts.isVideo);
  if (!Array.isArray(candidates)) return [];
  if (!isVideo && candidates.length <= 1) return [];
  if (isVideo && candidates.length === 0) return [];
  const out = [];
  const limit = Math.min(candidates.length, isVideo ? (maxItems || 5) : maxItems);
  for (let i = 0; i < limit; i++) {
    const item = candidates[i];
    if (!item?.url) continue;
    const entry = {
      index: i + 1,
      title: String(item.title || "").trim(),
      artist: String(item.channel || item.artist || "").trim(),
      url: String(item.url),
      active: i === activeIndex,
    };
    if (isVideo) {
      entry.kind = "video";
      if (item.thumbnail) entry.thumbnail = String(item.thumbnail);
      if (item.durationText) entry.durationText = String(item.durationText);
      if (item.publishedTimeText) entry.publishedTimeText = String(item.publishedTimeText);
      if (item.live) entry.live = true;
    }
    out.push(entry);
  }
  return isVideo ? out : (out.length > 1 ? out : []);
}

function _dedupeItems(lists) {
  const seen = new Set();
  const out = [];
  for (const list of lists) {
    if (!Array.isArray(list)) continue;
    for (const it of list) {
      if (!it || !it.url) continue;
      const key = String(it.videoId || it.url).trim();
      if (!key || seen.has(key)) continue;
      seen.add(key);
      out.push(it);
    }
  }
  return out;
}

function _notifySharedSubscribers() {
  const snap = getAssistantChatSnapshot();
  for (const fn of _sharedSubscribers) {
    try {
      fn(snap);
    } catch (_) {}
  }
}

function _pushSharedMessage(entry) {
  const isCards = entry.candidateLayout === "cards";
  const hasCandidates = Array.isArray(entry.candidates)
    && (isCards ? entry.candidates.length >= 1 : entry.candidates.length > 1);
  const msg = {
    id: entry.id || `msg-${Date.now().toString(36)}-${++_hubMsgSeq}`,
    role: entry.role === "user" ? "user" : "bot",
    text: String(entry.text || "").trim(),
    ok: entry.ok !== false,
    pending: Boolean(entry.pending),
    spontaneous: Boolean(entry.spontaneous),
    mood: entry.mood ? String(entry.mood) : undefined,
    emoji: entry.emoji ? String(entry.emoji) : undefined,
    greetingChips: Array.isArray(entry.greetingChips) && entry.greetingChips.length ? entry.greetingChips : undefined,
    candidates: hasCandidates ? entry.candidates : undefined,
    candidateLayout: hasCandidates && isCards ? "cards" : undefined,
    searchQuery: hasCandidates && entry.searchQuery ? String(entry.searchQuery) : undefined,
  };
  if (!msg.text) return null;
  if (!msg.pending) {
    _sharedChatLog = _sharedChatLog.filter((m) => !m.pending);
  }
  _sharedChatLog.push(msg);
  if (_sharedChatLog.length > MAX_SHARED_CHAT_MESSAGES) {
    _sharedChatLog.splice(0, _sharedChatLog.length - MAX_SHARED_CHAT_MESSAGES);
  }
  _notifySharedSubscribers();
  return msg;
}

function _syncChatToFloating() {
  sendCompanionChatSync({
    messages: _sharedChatLog
      .filter((m) => !m.pending)
      .slice(-24),
    chips: _sharedChips,
  });
}

function _loadHubVoiceModule() {
  if (!_hubVoiceModPromise) {
    _hubVoiceModPromise = import("./assistant_voice.js").catch(() => {
      _hubVoiceModPromise = null;
      return null;
    });
  }
  return _hubVoiceModPromise;
}

function _speakInHub({ requestId, text, ttsMode }) {
  if (isFloatingCompanionActive()) return;
  const cleanSpeech = stripAssistantSpeechMarkup(text);
  if (!cleanSpeech) return;
  _hubActiveAudioReqId = requestId;
  _loadHubVoiceModule().then(async (mod) => {
    if (!mod || _hubActiveAudioReqId !== requestId || isFloatingCompanionActive()) return;
    const ttsCfg = state.companion?.settings?.assistant?.tts || {};
    const ttsLang = String(ttsCfg.language || "es");
    const ttsVoice = String(ttsCfg.voice || "");
    const ttsSpeed = Number(ttsCfg.speed ?? 1.0);
    const playSystem = () => {
      if (_hubActiveAudioReqId !== requestId || isFloatingCompanionActive()) return;
      mod.speakDjReply?.(cleanSpeech, {
        enabled: true,
        lang: mod.languageToBcp47 ? mod.languageToBcp47(ttsLang) : "es-ES",
        voice: ttsVoice,
        speed: ttsSpeed,
        onStart: () => setMascotAssistantState("speaking"),
        onPulse: (lvl) => setMascotAssistantLip(lvl),
        onEnd: () => {
          setMascotAssistantLip(null);
          setMascotAssistantState("idle");
        },
      });
    };
    if (ttsMode !== "system") {
      try {
        const ttsRes = await api.post("/api/companion/assistant/tts", { text: cleanSpeech });
        if (_hubActiveAudioReqId !== requestId || isFloatingCompanionActive()) return;
        if (ttsRes?.audioBase64 && typeof mod.speakAudioBase64 === "function") {
          const ok = mod.speakAudioBase64(ttsRes.audioBase64, ttsRes.mimeType || "audio/mpeg", {
            onStart: () => setMascotAssistantState("speaking"),
            onPulse: (lvl) => setMascotAssistantLip(lvl),
            onEnd: () => {
              setMascotAssistantLip(null);
              setMascotAssistantState("idle");
            },
            onError: () => {
              setMascotAssistantLip(null);
              playSystem();
            },
          });
          if (ok) return;
        }
      } catch (_) {}
    }
    playSystem();
  });
}

export function getAssistantChatSnapshot() {
  const settings = state.companion?.settings;
  const track = state.player?.current || null;
  let chips = _sharedChips.slice();
  if (!chips.length) {
    const ctx = {
      playlists: state.playlists,
      track,
      hasCurrentTrack: Boolean(track),
      audioOnly: Boolean(state.player?.audioOnly),
      personalityPreset: String(settings?.personalityPreset || "auto"),
      hourOfDay: new Date().getHours(),
      hasRecentSearchAlternatives: _hasValidLastSearch() && _lastSearch.candidates.length > 1,
    };
    chips = settings?.assistant?.llm?.enabled
      ? buildContextualChips(ctx)
      : localDialogue.chips(ctx, localFacts(settings, _lastHabitsPayload));
  }
  return {
    messages: _sharedChatLog.slice(),
    chips,
    busy: _sharedBusy,
    lastSearch: _hasValidLastSearch()
      ? {
          query: _lastSearch.query,
          candidates: _lastSearch.candidates.slice(),
          playedIndex: _lastSearch.playedIndex,
        }
      : null,
  };
}

export function subscribeAssistantChat(listener) {
  if (typeof listener !== "function") return () => {};
  _sharedSubscribers.add(listener);
  return () => _sharedSubscribers.delete(listener);
}

export function clearAssistantChatHistory() {
  _lastSearch = _pendingQuestion = null;
  chatHistory.length = 0;
  historyUpdated = 0;
  recentRemarks.length = 0;
  searchGeneration++;
  localDialogue.reset?.();
  videoMemory.reset();
  interaction.reset();
  _sharedChatLog = [];
  _notifySharedSubscribers();
  _syncChatToFloating();
}

export async function submitAssistantCommand({ text, intent, args, candidateIndex, alternatives, source = "hub" } = {}) {
  if (typeof _dispatchCmdFn !== "function") {
    return { ok: false, message: "El asistente aún se está inicializando." };
  }
  const cleanText = String(text || "").trim();
  if (!cleanText && !intent) return { ok: false };
  const requestId = `hub-${Date.now().toString(36)}-${++_hubMsgSeq}`;
  return _dispatchCmdFn({
    type: "cmd",
    requestId,
    text: cleanText,
    alternatives,
    intent: intent || undefined,
    args: args || undefined,
    candidateIndex: Number.isFinite(candidateIndex) ? candidateIndex : undefined,
    source,
  });
}

export function initCompanionAssistantBridge({
  _applySavedVolumeToMusic,
  _applySavedVolumeToVideo,
  _currentPlaybackPosition,
  _getAudioEl,
  _getSavedVolumeState,
  _itemToQueueEntry,
  _onTrackEnded,
  _partyCanPlayPause,
  _partyIsGuest,
  _saveVolumeState,
  _sliderToLinearVolume,
  doSearch,
  loadWebPlayerItem,
  openWatchQueue,
  sendNativePlayerControl,
  setCompanionDuckFactor,
  toggleAudioOnlyMode,
  toggleOfflineMode,
}) {
  _getPlaybackPositionFn = typeof _currentPlaybackPosition === "function" ? _currentPlaybackPosition : null;
  _resumeVideoFn = async (item, positionSecs = 0) => {
    try {
      const entry = typeof _itemToQueueEntry === "function" ? _itemToQueueEntry(item) : item;
      const idx = state.player.queue.length;
      state.player.queue.push(entry);
      state.player.index = idx;
      await _bringMainWindowToFront();
      setView?.("watch");
      await loadWebPlayerItem(idx, { resumeTime: Math.max(0, Number(positionSecs) || 0), resumePaused: false });
      return { ok: true };
    } catch (err) {
      return { ok: false, error: err?.message || String(err) };
    }
  };
  void initPersonalizedCompanionGreeting();
  let duckSavedVol = null;
  let duckSafetyTimer = null;
  const handledCmdIds = new Set();

  if (!_sharedChips.length) {
    const initialChips = state.companion?.settings?.assistant?.llm?.enabled ? buildContextualChips : localDialogue.chips;
    _sharedChips = initialChips({
      playlists: state.playlists, track: state.player?.current,
      audioOnly: Boolean(state.player?.audioOnly),
      hasCurrentTrack: Boolean(state.player?.current),
      personalityPreset: String(state.companion?.settings?.personalityPreset || "auto"),
      hourOfDay: new Date().getHours(),
      hasRecentSearchAlternatives: false,
    });
  }

  const markCmdHandled = (id) => {
    const key = String(id || "").trim();
    if (!key) return false;
    if (handledCmdIds.has(key)) return true;
    handledCmdIds.add(key);
    if (handledCmdIds.size > 60) {
      const oldest = handledCmdIds.values().next().value;
      if (oldest !== undefined) handledCmdIds.delete(oldest);
    }
    return false;
  };

  const pushChatHistory = (userText, botReply, videoToken, audioKey) => {
    const u = String(userText || "").trim().slice(0, 280);
    const b = String(botReply || "").trim().slice(0, 280);
    if (!u || !b) return;
    historyUpdated = Date.now();
    chatHistory.push({ role: "user", content: u, videoToken, audioKey }, { role: "assistant", content: b, videoToken, audioKey });
    if (chatHistory.length > HISTORY_LIMIT) {
      chatHistory.splice(0, chatHistory.length - HISTORY_LIMIT);
    }
  };

  const clearDuckSafetyTimer = () => {
    if (duckSafetyTimer) {
      clearTimeout(duckSafetyTimer);
      duckSafetyTimer = null;
    }
  };

  const applyCompanionDuck = async (ducking) => {
    if (ducking) {
      if (duckSavedVol !== null) return;
      const saved = _getSavedVolumeState();
      duckSavedVol = { volume: saved.volume, muted: saved.muted };
      clearDuckSafetyTimer();
      duckSafetyTimer = setTimeout(() => {
        duckSafetyTimer = null;
        applyCompanionDuck(false).catch(() => {});
      }, 35000);
      duckSafetyTimer?.unref?.();
      if (!saved.muted && saved.volume > 0.05) {
        if (state.player.libmpvActive) {
          const basePct = Math.round(saved.volume * 100);
          const duckedPct = Math.max(Math.min(basePct, 8), Math.round(basePct * 0.55));
          await libmpvControl({ action: "setVolume", volume: duckedPct }).catch(() => {});
        } else if (state.player.native?.active) {
          const basePct = Math.round(saved.volume * 100);
          const duckedPct = Math.max(Math.min(basePct, 8), Math.round(basePct * 0.55));
          await sendNativePlayerControl({ action: "volume", value: duckedPct }).catch(() => {});
        } else {
          setCompanionDuckFactor?.(0.45);
        }
      }
    } else {
      clearDuckSafetyTimer();
      const prev = duckSavedVol;
      duckSavedVol = null;
      setCompanionDuckFactor?.(1);
      if (prev !== null) {
        const latest = _getSavedVolumeState();
        const userChanged = Math.abs(latest.volume - prev.volume) > 0.01 || Boolean(latest.muted) !== Boolean(prev.muted);
        const target = userChanged ? latest : prev;
        if (state.player.libmpvActive) {
          await libmpvControl({ action: "setVolume", volume: target.muted ? 0 : Math.round(target.volume * 100) }).catch(() => {});
          await libmpvControl({ action: "setMute", muted: Boolean(target.muted) }).catch(() => {});
        } else if (state.player.native?.active) {
          await sendNativePlayerControl({ action: "volume", value: target.muted ? 0 : Math.round(target.volume * 100) }).catch(() => {});
        }
      }
    }
  };

  const _needsYoutubeFallback = (ranked, slots) => {
    if (!ranked.length) return true;
    const top = ranked[0];
    if (top.score < 32) return true;
    if (slots?.artist && !top.matchedArtist) return true;
    if (slots?.version && slots.version !== "original" && !top.matchedVersion) return true;
    if (slots?.language && !top.matchedLanguage) return true;
    return false;
  };

  const _playSearchCandidate = async (item, isVideo = false) => {
    if (isVideo) await _bringMainWindowToFront();
    await openWatchQueue([_itemToQueueEntry(item)], 0, isVideo ? "search" : "music");
  };

  const _searchWithFallback = async ({ rawQuery, slots, scope = "music", excludeUrls = null, forceYoutube = false, recency = null }) => {
    const searchQuery = String(slots?.cleanQuery || rawQuery || "").trim();
    const isVideo = scope === "youtube";
    let musicItems = [];
    let ytItems = [];
    let triedYoutube = isVideo;

    if (!isVideo && !forceYoutube) {
      try {
        const res = await api.get(`/api/search?q=${encodeURIComponent(searchQuery)}&scope=music&limit=8`);
        musicItems = Array.isArray(res?.items) ? res.items : [];
      } catch (_) {}
    }

    let ranked = rankSearchCandidates(musicItems, rawQuery, { slots, excludeUrls, recency, isVideo });

    if (isVideo || forceYoutube || _needsYoutubeFallback(ranked, slots)) {
      triedYoutube = true;
      try {
        const recencyQs = recency ? `&recency=${encodeURIComponent(recency)}` : "";
        const ytRes = await api.get(`/api/search?q=${encodeURIComponent(searchQuery)}&scope=youtube&limit=10${recencyQs}`);
        ytItems = Array.isArray(ytRes?.items) ? ytRes.items : [];
      } catch (_) {}
      const merged = _dedupeItems([musicItems, ytItems]);
      ranked = rankSearchCandidates(merged, rawQuery, { slots, excludeUrls, recency, isVideo });
    }

    if (!isVideo) ranked = originalFirst(ranked,state.companion?.settings,rawQuery);
    return { searchQuery, ranked, triedYoutube };
  };

  const _searchVideoCandidates = async ({ rawQuery, query, recency = null, plan }) => {
    const slots = extractVideoQuerySlots(query || rawQuery || "", []);
    const primaryQuery = plan.topic || slots.cleanQuery || query;
    const coreQuery = String(slots.coreQuery || primaryQuery).trim();

    const pool = [];
    pool.push((state.feed || []).filter(it => validVideo(it, plan) && plan.topic).slice(0, 6));

    const fetchYt = async (qStr, rec) => {
      if (!qStr) return [];
      const recQs = ["today","week","month"].includes(rec) ? `&recency=${encodeURIComponent(rec)}` : "";
      try {
        const res = await api.get(`/api/search?q=${encodeURIComponent(qStr)}&scope=youtube&limit=15${recQs}`);
        return Array.isArray(res?.items) ? res.items : [];
      } catch (_) {
        return [];
      }
    };

    const scorePool = (lists, activeRec) => {
      const merged = _dedupeItems(lists).filter(it => validVideo(it, plan));
      return rankSearchCandidates(merged, primaryQuery, {
        isVideo: true, recency: activeRec, topicTokens: slots.topicTokens, slots,
      }).filter(r => plan.topic || r.topicCov >= 0.35);
    };
    const results = await fetchYt(primaryQuery, recency);
    if (/\bv[ií]deos?\s+de\s+/i.test(rawQuery) && !/\b(?:sobre|acerca de)\b/i.test(rawQuery)) {
      const authors = discoverAuthor(query, results);
      if (authors.length) {
        const resolved = { ...plan, channel: query, topic: "" };
        return { ...await channelVideos(resolved, authors, path => api.get(path)), plan: resolved };
      }
    }
    pool.push(results);
    let ranked = scorePool(pool, recency);
    if (!ranked.length && coreQuery && coreQuery !== primaryQuery) {
      pool.push(await fetchYt(coreQuery, recency));
      ranked = scorePool(pool, recency);
    }
    return { slots, items: sortVideos(ranked.map(r => r.item), plan) };
  };

  const _pickCandidateWithTimeout = async (payload, timeoutMs = 12000) => {
    let timer = null;
    try {
      return await Promise.race([
        api.post("/api/companion/assistant/pick-candidate", payload),
        new Promise((_, reject) => {
          timer = setTimeout(() => reject(new Error("pick_candidate_timeout")), timeoutMs);
        }),
      ]);
    } finally {
      if (timer) clearTimeout(timer);
    }
  };

  let executingPlan = false;
  const mediaEnvironment = () => ({
    api, state, last:_hasValidLastSearch() ? _lastSearch : null,
    watched:_isWatchedVideo, entry:_itemToQueueEntry, enqueue:enqueueMediaBatch, resume:resumePersistedSession,
    reorder:moveMediaQueueItem,
    control:step=>executeAssistantIntent(step.op==="volume" ? {intent:"volume",args:{level:step.level}}
      : {intent:"sleep_timer",args:{minutes:step.minutes}}),
    captions:()=>_activeLyricText() || _fetchCaptionWindowSafe(state.player.current,_currentPosSecs(),"balanced"),
    async play(entries, scope) {
      if (scope === "search") await _bringMainWindowToFront();
      await openWatchQueue(entries, 0, scope);
    },
    async open(id, name) {
      const { openChannelView } = await import("../views/channels.js");
      await openChannelView("https://www.youtube.com/channel/" + id, name);
    },
    async videos(p) {
      const query = [p.channel,p.topic].filter(Boolean).join(" ");
      const plan = videoPlan({...p, query, topic:p.topic || ""});
      return p.channel ? channelVideos(plan,state.channels || [],path=>api.get(path))
        : _searchVideoCandidates({rawQuery:query,query,recency:plan.recency,plan});
    },
    async music(query) {
      const slots = extractMusicQuerySlots(query);
      const {ranked} = await _searchWithFallback({rawQuery:query,slots});
      const tokens = normalizeChannelIdentity(query);
      if (slots.artist && slots.track) return ranked.filter(r=>r.matchedArtist && r.matchedTrack).map(r=>r.item);
      return ranked.filter(r=>r.matchedArtist || r.matchedTrack ||
        normalizeChannelIdentity([r.item.title,r.item.channel || r.item.artist].join(" ")).includes(tokens)).map(r=>r.item);
    },
    show(items,p,done) {
      const candidates=items.slice(0,5);
      const scope = ["music","library"].includes(p.source) ? "music" : "youtube";
      const query=p.channel || p.topic || p.playlist || "selección";
      _lastSearch={ query, rawQuery:query, scope, slots:{}, candidates, remaining:items.slice(5),
        triedYoutube:true, playedIndex:-1, rejectedUrls:new Set(), timestamp:Date.now(), toolSelection:true };
      return {ok:true, presentCards:true, candidateLayout:"cards", searchQuery:query,
        analyzedReply:[...done,"Te muestro "+candidates.length+" opciones. Puedes elegir por número."].join(" "),
        candidates:_buildAlternativeOptions(candidates,-1,5,{isVideo:true})};
    },
  });

  _personalDj = createPersonalDj({
    state, api, apply:applyCompanionState, watched:_isWatchedVideo, invalidateRadio:acceptDjRadioUpdate,
    async play(items,scope) {
      _lastSearch=null;
      searchGeneration++;
      await mediaEnvironment().play(items.map(_itemToQueueEntry),scope);
    },
    show(items,video,intro) {
      return mediaEnvironment().show(items,{source:video?"videos":"music",topic:"Selección del DJ"},[intro]);
    },
  });

  async function saveCurrentItem(track, name) {
    const url = track?.url || track?.mediaUrl || track?.path ||
      (track?.videoId ? "https://www.youtube.com/watch?v=" + track.videoId : "");
    if (!url) return {ok:false, message:"Necesito una pista o un vídeo para guardarlo."};
    const item = { url, title:track.title || "", channel:track.channel || track.artist || "",
      thumbnail:track.thumbnail || "", duration:track.duration || 0,
      source:track.source || (track.isLocal ? "local" : "youtube") };
    const lists = await api.get("/api/playlists");
    if (!Array.isArray(lists?.items)) return {ok:false, message:"No pude consultar tus listas."};
    const list = lists.items.find(p => p.name?.trim().toLowerCase() === name.toLowerCase());
    if (list?.items?.some(entry => entry.url === url)) {
      return {ok:true, analyzedReply:"Ya estaba en «" + name + "»."};
    }
    if (list) await api.post("/api/playlists/" + encodeURIComponent(list.id) + "/items", item);
    else await api.post("/api/playlists", {name, items:[item]});
    const fresh = await api.get("/api/playlists").catch(() => null);
    if (Array.isArray(fresh?.items)) state.playlists = fresh.items;
    return {ok:true, track};
  }

  const executeAssistantIntent = async (parsed, rawUserText = "") => {
    const cur = state.player.current || null;
    switch (parsed.intent) {
      case "watch_video": {
        if (!cur) {
          return { ok: false, message: "No hay pista activa para mostrar video." };
        }
        const localSrc = String(cur.path || cur.mediaUrl || cur.url || "");
        if (cur.isLocal && LOCAL_AUDIO_ONLY_EXT_RE.test(localSrc)) {
          return { ok: false, message: "Esta pista local es solo audio y no tiene video." };
        }
        await _bringMainWindowToFront();
        if (state.view !== "watch") {
          setView("watch");
          await _waitNextFrame();
        }
        if (state.player.audioOnly) {
          await toggleAudioOnlyMode(false);
        }
        notifyMascotSessionEvent("mode_switch");
        return { ok: true, track: state.player.current || cur };
      }
      case "audio_only":
        if (!cur) {
          return { ok: false, message: "No hay pista activa para pasar a solo audio." };
        }
        if (!state.player.audioOnly) {
          await toggleAudioOnlyMode(true);
          notifyMascotSessionEvent("mode_switch");
        }
        return { ok: true, track: state.player.current || cur };
      case "local_radio": {
        const r = await playLocalRadioNow();
        if (r.ok) {
          notifyMascotSessionEvent("radio_start");
          return { ok: true, count: r.count, track: r.firstTrack };
        }
        const libItems = Array.isArray(state.library) ? state.library : [];
        if (libItems.length > 0) {
          const picked = _shuffleCopy(libItems)
            .slice(0, 25)
            .map((it) => _itemToQueueEntry({ ...it, url: it.mediaUrl || it.path, isLocal: true }))
            .filter(Boolean);
          if (picked.length > 0) {
            await openWatchQueue(picked, 0, "music");
            notifyMascotSessionEvent("radio_start");
            return { ok: true, count: picked.length, track: picked[0] };
          }
        }
        return {
          ok: false,
          message: "Aún no hay suficientes pistas para tu radio local. Descarga o reproduce algo primero.",
        };
      }
      case "rediscovery": {
        const r = await playRediscoveryNow();
        if (r.ok) {
          notifyMascotSessionEvent("radio_start");
          return { ok: true, count: r.count, track: r.firstTrack };
        }
        return { ok: false, message: "Sin recomendaciones de redescubrimiento esta semana." };
      }
      case "track_radio": {
        const seedQuery = String(parsed.args?.query || "").trim();
        if (seedQuery) {
          const baseSlots = parsed.args?.slots || extractMusicQuerySlots(seedQuery);
          const slots = {
            ...baseSlots,
            ...(parsed.args?.track ? { track: String(parsed.args.track) } : {}),
            ...(parsed.args?.artist ? { artist: String(parsed.args.artist) } : {}),
          };
          const { ranked } = await _searchWithFallback({
            rawQuery: seedQuery,
            slots,
            scope: "music",
          });
          if (!ranked.length) {
            return { ok: false, message: `No encontré "${seedQuery}" para armar la radio.` };
          }
          const seedItem = ranked[0].item;
          const seedUrl = seedItem?.url || (seedItem?.videoId ? `https://www.youtube.com/watch?v=${seedItem.videoId}` : "");
          if (!seedUrl) {
            return { ok: false, message: `No encontré un enlace válido para "${seedQuery}".` };
          }
          const res = await api.get(`/api/radio?url=${encodeURIComponent(seedUrl)}`);
          const seedEntry = _itemToQueueEntry(seedItem);
          const radioEntries = (res?.items || [])
            .map(_itemToQueueEntry)
            .filter((e) => e && e.url !== seedEntry.url);
          const entries = [seedEntry, ...radioEntries];
          await openWatchQueue(entries, 0, "music");
          notifyMascotSessionEvent("radio_start");
          return { ok: true, count: entries.length, track: seedEntry };
        }
        const url = cur?.url || (cur?.videoId ? `https://www.youtube.com/watch?v=${cur.videoId}` : "");
        if (!url || cur?.isLocal) {
          return { ok: false, message: "Mix similar requiere una pista de YouTube/YouTube Music." };
        }
        const res = await api.get(`/api/radio?url=${encodeURIComponent(url)}`);
        const entries = (res?.items || []).map(_itemToQueueEntry).filter(Boolean);
        if (entries.length) {
          await openWatchQueue(entries, 0, "music");
          notifyMascotSessionEvent("radio_start");
          return { ok: true, count: entries.length, track: entries[0] };
        }
        return { ok: false, message: "No encontré pistas similares ahora mismo." };
      }
      case "playback_control": {
        const act = parsed.args?.action || "toggle";
        if (act === "next" && !_partyIsGuest()) {
          recordMascotBehavior("skip");
          if (state.player.index < state.player.queue.length - 1) await loadWebPlayerItem(state.player.index + 1);
          else await _onTrackEnded();
          return { ok: true, track: state.player.current || null };
        }
        if (act === "prev" && !_partyIsGuest()) {
          if (state.player.index > 0) await loadWebPlayerItem(state.player.index - 1);
          return { ok: true, track: state.player.current || null };
        }
        if (act === "replay" && !_partyIsGuest() && cur) {
          recordMascotBehavior("replay");
          await loadWebPlayerItem(state.player.index, { resumeTime: 0, resumePaused: false });
          return { ok: true, track: cur };
        }
        if (act === "shuffle") {
          if (_partyIsGuest()) return { ok: false, message: "No puedes cambiar el orden en una sala compartida." };
          toggleShuffle();
          return { ok: true, enabled: Boolean(state.player.shuffle) };
        }
        if (act === "repeat") {
          if (_partyIsGuest()) return { ok: false, message: "No puedes cambiar la repetición en una sala compartida." };
          cycleRepeat();
          return { ok: true, mode: state.player.repeat };
        }
        if (act === "autoplay") {
          if (_partyIsGuest()) return { ok: false, message: "No puedes cambiar la reproducción automática en una sala compartida." };
          toggleAutoplay();
          return { ok: true, enabled: Boolean(state.player.autoplay) };
        }
        if (act === "seek") {
          if (!cur) return { ok: false, message: "No hay pista activa para adelantar o retroceder." };
          if (_partyIsGuest()) return { ok: false, message: "No puedes mover la posición en una sala compartida." };
          const delta = Math.max(-300, Math.min(300, Math.round(Number(parsed.args?.deltaSecs || 0))));
          const meta = _currentPlaybackMeta();
          const curPos = Number.isFinite(meta.currentTime) ? meta.currentTime : 0;
          const dur = Number.isFinite(meta.duration) && meta.duration > 0 ? meta.duration : null;
          let target = Math.max(0, curPos + delta);
          if (dur !== null) target = Math.min(dur, target);
          if (state.player.libmpvActive) {
            await libmpvControl({ action: "seek", seconds: target });
          } else if (state.player.native?.active) {
            await sendNativePlayerControl({ action: "seek", value: Math.round(target) });
          } else if (state.player.audioVjs && !state.player.audioVjs.isDisposed?.()) {
            state.player.audioVjs.currentTime(target);
          } else {
            const audioEl = _getAudioEl();
            if (audioEl && Number.isFinite(audioEl.duration) && audioEl.duration > 0) {
              audioEl.currentTime = target;
            } else if (state.player.vjs && !state.player.vjs.isDisposed?.()) {
              state.player.vjs.currentTime(target);
            } else {
              const vidEl = typeof document !== "undefined" ? document.getElementById("webPlayerVideo") : null;
              if (vidEl && typeof vidEl.currentTime === "number") {
                vidEl.currentTime = target;
              } else {
                return { ok: false, message: "No hay reproducción activa para mover la posición." };
              }
            }
          }
          return { ok: true, deltaSecs: delta, positionSecs: target };
        }
        if (act === "favorite") {
          if (!cur) {
            return { ok: false, message: "Reproduce una pista primero para guardarla en favoritos." };
          }
          const trackUrl = String(cur.url || cur.mediaUrl || cur.path || (cur.videoId ? `https://www.youtube.com/watch?v=${cur.videoId}` : ""));
          const itemKey = djItemKey(cur);
          if (itemKey) {
            const fbRes = await api.post("/api/music/local-radio/feedback", {
              itemKey,
              artistKey: String(cur.channel || cur.artist || ""),
              signal: "more",
            }).catch(() => null);
            if (fbRes) acceptDjRadioUpdate?.(fbRes);
          }
          if (trackUrl) {
            let favPl = (state.playlists || []).find((p) => String(p?.name || "").trim().toLowerCase() === "favoritos");
            if (!favPl) {
              const pls = await api.get("/api/playlists").catch(() => null);
              if (Array.isArray(pls?.items)) state.playlists = pls.items;
              favPl = (state.playlists || []).find((p) => String(p?.name || "").trim().toLowerCase() === "favoritos");
            }
            if (!favPl) {
              favPl = await api.post("/api/playlists", { name: "Favoritos" }).catch(() => null);
            }
            if (favPl?.id) {
              await api.post(`/api/playlists/${encodeURIComponent(favPl.id)}/items`, {
                url: trackUrl,
                title: cur.title || "",
                channel: cur.channel || cur.artist || "",
                thumbnail: cur.thumbnail || "",
                duration: cur.duration || 0,
                source: cur.source || (cur.isLocal ? "local" : "youtube"),
              }).catch(() => {});
              const pls = await api.get("/api/playlists").catch(() => null);
              if (Array.isArray(pls?.items)) state.playlists = pls.items;
            }
          }
          recordMascotBehavior("favorite");
          return { ok: true, track: cur };
        }
        if (state.player.libmpvActive && _partyCanPlayPause()) {
          await libmpvControl({ action: act === "play" ? "play" : act === "pause" ? "pause" : "togglePause" });
        } else if (state.player.native?.active) {
          await sendNativePlayerControl({ action: act === "play" ? "play" : act === "pause" ? "pause" : "togglePause" });
        } else if (Boolean(state.player.audioOnly)) {
          const a = _getAudioEl();
          if (a) {
            if (act === "play") await a.play().catch(() => {});
            else if (act === "pause") a.pause();
            else a.paused ? await a.play().catch(() => {}) : a.pause();
          }
        } else if (state.player.vjs && !state.player.vjs.isDisposed()) {
          if (act === "play") state.player.vjs.play();
          else if (act === "pause") state.player.vjs.pause();
          else state.player.vjs.paused() ? state.player.vjs.play() : state.player.vjs.pause();
        } else {
          return { ok: false, message: "No hay reproducción activa." };
        }
        return { ok: true, track: cur };
      }
      case "volume": {
        const saved = _getSavedVolumeState();
        let nextVol = saved.volume;
        let nextMuted = saved.muted;
        let result = { ok: true };
        if (typeof parsed.args?.mute === "boolean") {
          nextMuted = parsed.args.mute;
        } else if (Number.isFinite(parsed.args?.level)) {
          const pct = Math.max(0, Math.min(100, Number(parsed.args.level)));
          nextVol = _sliderToLinearVolume(pct / 100);
          nextMuted = pct === 0;
          result = { ok: true, level: Math.round(pct) };
        } else if (Number.isFinite(parsed.args?.delta)) {
          const base = Math.sqrt(Math.max(0, Math.min(1, saved.muted ? 0 : saved.volume)));
          const pct = Math.max(0, Math.min(100, Math.round((base * 100) + Number(parsed.args.delta))));
          nextVol = _sliderToLinearVolume(pct / 100);
          nextMuted = pct === 0;
          result = { ok: true, level: pct };
        }
        _saveVolumeState(nextVol, nextMuted);
        if (state.player.libmpvActive) {
          const pct = Math.round(nextVol * 100);
          await libmpvControl({ action: "setVolume", volume: pct });
          await libmpvControl({ action: "setMute", muted: Boolean(nextMuted) });
        } else if (state.player.native?.active) {
          await sendNativePlayerControl({ action: "volume", value: nextMuted ? 0 : Math.round(nextVol * 100) });
        } else if (Boolean(state.player.audioOnly)) {
          _applySavedVolumeToMusic();
        } else if (state.player.vjs && !state.player.vjs.isDisposed()) {
          _applySavedVolumeToVideo(state.player.vjs);
        }
        return result;
      }
      case "sleep_timer": {
        const mins = Math.max(0, Number(parsed.args?.minutes || 0));
        if (mins === 0) cancelSleepTimer(true);
        else setSleepTimerMinutes(mins);
        return { ok: true, minutes: mins };
      }
      case "eq_preset": {
        const preset = String(parsed.args?.preset || "flat");
        if (preset === "off") setEqEnabled(false);
        else {
          setEqEnabled(true);
          setEqPreset(preset);
        }
        return { ok: true, preset };
      }
      case "offline_mode": {
        const target = typeof parsed.args?.enabled === "boolean" ? parsed.args.enabled : !state.offlineMode;
        toggleOfflineMode(target);
        return { ok: true, enabled: target };
      }
      case "open_party":
        await _bringMainWindowToFront();
        setView("party");
        return { ok: true };
      case "theme": {
        const mode = parsed.args?.mode === "toggle"
          ? (state.theme === "dark" ? "light" : "dark")
          : (parsed.args?.mode === "light" ? "light" : "dark");
        setTheme(mode);
        return { ok: true, mode };
      }
      case "personality_preset": {
        const preset = String(parsed.args?.preset || "auto");
        const res = await api.post("/api/companion/settings", { personalityPreset: preset });
        applyCompanionState(res);
        return { ok: true, preset };
      }
      case "play_playlist": {
        const normName = (s) => String(s || "").normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().trim();
        const playResolvedCandidate = async (cand) => {
          if (!cand) return { ok: false, message: "No encontré playlists o mixes disponibles todavía." };
          if (cand.kind === "local") {
            const entries = (cand.items || []).map(_itemToQueueEntry).filter(Boolean);
            if (!entries.length) return { ok: false, message: "Esa playlist no tiene pistas todavía." };
            await openWatchQueue(entries, 0, "music", "", `playlist:${cand.id || cand.name}`);
            return { ok: true, playlistName: cand.name, count: entries.length, track: entries[0], sourceReason: cand.reason };
          }
          if (cand.kind === "ytm_playlist") {
            const data = await api.post("/api/player/playlist", {
              url: cand.url,
              quality: state.config?.playbackQuality || "best",
            });
            if (data?.requiresLogin || !(data?.items?.length)) {
              return { ok: false, message: data?.error || `No pude cargar la playlist «${cand.name}».` };
            }
            const entries = data.items.map(_itemToQueueEntry).filter(Boolean);
            await openWatchQueue(entries, 0, "music", cand.url, `playlist:${cand.name}`);
            return { ok: true, playlistName: cand.name, count: entries.length, track: entries[0], sourceReason: cand.reason };
          }
          const entry = _itemToQueueEntry(cand.item || { title: cand.name, url: cand.url });
          if (!entry?.url) return { ok: false, message: `No pude abrir el mix «${cand.name}».` };
          await openWatchQueue([entry], 0, "music", cand.url, `mix:${cand.name}`);
          return { ok: true, playlistName: cand.name, count: null, track: entry, sourceReason: cand.reason };
        };

        const wantsFrequent = Boolean(parsed.args?.preferFrequent)
          || (!parsed.args?.id && !parsed.args?.name && !parsed.matchedName);
        if (wantsFrequent) {
          if (!_lastHabitsPayload) {
            _lastHabitsPayload = await fetchCompanionHabits(api, { timeoutMs: 1800 });
          }
          if (!Array.isArray(state.playlists) || !state.playlists.length) {
            const fresh = await api.get("/api/playlists").catch(() => null);
            if (Array.isArray(fresh?.items)) state.playlists = fresh.items;
          }
          const { best } = selectFrequentUserPlaylist({
            playlists: state.playlists,
            musicPlaylists: state.musicPlaylists,
            musicRecommendations: state.musicRecommendations,
            history: state.history,
            habits: _lastHabitsPayload,
            wantMix: Boolean(parsed.args?.wantMix),
            recentNames: _recentRecommendedPlaylists,
          });
          if (!best) {
            return executeAssistantIntent({ intent: "local_radio", args: {} }, rawText);
          }
          const res = await playResolvedCandidate(best);
          if (res.ok && best.name) {
            _recentRecommendedPlaylists = [best.name, ..._recentRecommendedPlaylists.filter((n) => normName(n) !== normName(best.name))].slice(0, 3);
          }
          return res;
        }

        const targetName = String(parsed.matchedName || parsed.args?.name || "").trim();
        const targetNorm = normName(targetName);
        const matchLocal = (list) => (list || []).find(
          (p) => String(p.id) === String(parsed.args?.id)
            || (targetName && p.name === targetName)
            || (targetNorm && normName(p.name) === targetNorm),
        ) || (targetNorm ? (list || []).find((p) => normName(p.name).includes(targetNorm) || targetNorm.includes(normName(p.name))) : null);

        let pl = matchLocal(state.playlists);
        if (!pl || !Array.isArray(pl.items) || !pl.items.length) {
          const fresh = await api.get("/api/playlists").catch(() => null);
          if (Array.isArray(fresh?.items)) state.playlists = fresh.items;
          pl = matchLocal(state.playlists);
        }
        if (pl && Array.isArray(pl.items) && pl.items.length) {
          return playResolvedCandidate({ kind: "local", name: pl.name, id: pl.id, items: pl.items, item: pl });
        }

        if (targetNorm) {
          const ytmPl = (state.musicPlaylists || []).find((p) => {
            const n = normName(p?.title || p?.name);
            return n && (n === targetNorm || n.includes(targetNorm) || targetNorm.includes(n));
          });
          if (ytmPl?.url) {
            return playResolvedCandidate({ kind: "ytm_playlist", name: ytmPl.title || ytmPl.name, url: ytmPl.url, item: ytmPl });
          }
          const ytmMix = (state.musicRecommendations || []).find((it) => {
            if (!_isMixRecItem(it)) return false;
            const n = normName(it?.title || it?.name);
            return n && (n === targetNorm || n.includes(targetNorm) || targetNorm.includes(n));
          });
          if (ytmMix?.url) {
            return playResolvedCandidate({ kind: "ytm_mix", name: ytmMix.title || ytmMix.name, url: ytmMix.url, item: ytmMix });
          }
        }
        return { ok: false, message: pl ? "Esa playlist no tiene pistas todavía." : `No encontré la playlist o mix «${targetName}».` };
      }
      case "play_library": {
        const item = (state.library || []).find((it) => String(it.id || it.path) === String(parsed.args?.id) || it.title === parsed.matchedName);
        if (item) {
          await openWatchQueue([_itemToQueueEntry({ ...item, url: item.mediaUrl || item.path, isLocal: true })], 0, "music");
          return { ok: true, count: 1, track: item };
        }
        return { ok: false, message: "No encontré ese archivo en tu biblioteca." };
      }
      case "now_playing":
      case "greeting":
      case "thanks":
      case "help":
        return { ok: true, track: cur };
      case "queue_info": {
        const queue = Array.isArray(state.player.queue) ? state.player.queue : [];
        const idx = Number.isFinite(state.player.index) ? state.player.index : -1;
        const remaining = idx >= 0 ? queue.slice(idx + 1) : queue.slice();
        return {
          ok: true,
          current: cur,
          upcoming: remaining.slice(0, 5),
          totalRemaining: remaining.length,
        };
      }
      case "avatar_toggle": {
        if (parsed.args?.clear) {
          clearActiveRigLayers();
          return { ok: true, cleared: true };
        }
        const query = String(parsed.args?.name || "").trim();
        if (!query) return { ok: false, message: "Dime qué pose, ropa o accesorio quieres cambiar." };
        const caps = getActiveRigCapabilities?.() || null;
        const catalog = Array.isArray(caps?.expressionCatalog) ? caps.expressionCatalog : [];
        const qNorm = query.toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "");
        const match = catalog.find((e) => {
          const n = String(e.name || "").toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "");
          const l = String(e.label || "").toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "");
          return n === qNorm || l === qNorm || n.includes(qNorm) || l.includes(qNorm);
        });
        const targetName = match?.name || query;
        const enabled = typeof parsed.args?.enabled === "boolean" ? parsed.args.enabled : null;
        const res = toggleActiveRigLayer(targetName, enabled);
        return {
          ok: true,
          active: Boolean(res?.active),
          matched: res?.matched || targetName,
          label: res?.label || match?.label || targetName,
        };
      }
      case "vibe_play": {
        const vibeKey = String(parsed.args?.vibe || "").trim().toLowerCase();
        if (vibeKey) {
          const pl = (state.playlists || []).find((p) => {
            const name = String(p?.name || "").toLowerCase();
            return name && (name === vibeKey || name.includes(vibeKey));
          });
          if (pl && Array.isArray(pl.items) && pl.items.length > 0) {
            const entries = pl.items.map(_itemToQueueEntry).filter(Boolean);
            if (entries.length) {
              await openWatchQueue(entries, 0, "music");
              return { ok: true, playlistName: pl.name, count: entries.length, track: entries[0] };
            }
          }
        }
        return executeAssistantIntent({
          intent: "search_music",
          args: { query: parsed.args?.query || "chill relaxing music mix", autoPlay: true },
        });
      }
      case "reject_and_retry": {
        if (!_hasValidLastSearch()) {
          return { ok: false, message: "No tengo una búsqueda reciente para cambiar. Dime qué quieres buscar." };
        }
        const prev = _lastSearch;
        const currentItem = prev.candidates[prev.playedIndex] || prev.candidates[0];
        if (currentItem?.url) prev.rejectedUrls.add(String(currentItem.url).trim());
        if (currentItem?.videoId) prev.rejectedUrls.add(String(currentItem.videoId).trim());

        const ref = parsed.args || {};
        if (prev.videoPlan || prev.toolSelection) {
          const start = Math.max(0, prev.playedIndex + 1);
          let idx = prev.candidates.findIndex((it,i) => i >= start && !prev.rejectedUrls.has(it.url));
          if (idx < 0) idx = prev.candidates.findIndex(it => !prev.rejectedUrls.has(it.url));
          if (idx < 0 && prev.remaining?.length) {
            prev.candidates = prev.remaining.splice(0, 5);
            idx = 0;
          }
          if (idx < 0) return { ok: false, message: "No quedan más vídeos que cumplan tu petición." };
          return executeAssistantIntent({ intent: "select_candidate", args: { index: idx + 1 } });
        }
        const hasRefinement = Boolean(ref.original || ref.version || ref.language || ref.artist);
        const nextSlots = {
          ...prev.slots,
          ...(ref.original ? { explicitOriginal: true, version: "original" } : {}),
          ...(ref.version ? { version: ref.version, explicitOriginal: false } : {}),
          ...(ref.language ? { language: ref.language } : {}),
          ...(ref.artist ? { artist: ref.artist } : {}),
        };
        if (hasRefinement) {
          const parts = [nextSlots.track || prev.query];
          if (nextSlots.artist && !parts[0].toLowerCase().includes(nextSlots.artist.toLowerCase())) parts.push(nextSlots.artist);
          if (nextSlots.version && nextSlots.version !== "original") parts.push(nextSlots.version);
          if (nextSlots.explicitOriginal) parts.push("original");
          nextSlots.cleanQuery = parts.join(" ").trim();
        }

        let rankedPool = rankSearchCandidates(prev.candidates, prev.rawQuery, {
          slots: nextSlots,
          excludeUrls: prev.rejectedUrls,
        });

        if (hasRefinement || (rankedPool.length === 0 && !prev.triedYoutube)) {
          const searched = await _searchWithFallback({
            rawQuery: nextSlots.cleanQuery || prev.rawQuery,
            slots: nextSlots,
            scope: prev.scope || "music",
            excludeUrls: prev.rejectedUrls,
            forceYoutube: true,
          });
          prev.triedYoutube = true;
          const merged = _dedupeItems([prev.candidates, searched.ranked.map((r) => r.item)]);
          prev.candidates = rankSearchCandidates(merged, prev.rawQuery, { slots: nextSlots }).slice(0, 5).map((r) => r.item);
          rankedPool = rankSearchCandidates(prev.candidates, prev.rawQuery, {
            slots: nextSlots,
            excludeUrls: prev.rejectedUrls,
          });
        }

        if (!rankedPool.length) {
          return { ok: false, query: prev.rawQuery };
        }
        const nextItem = rankedPool[0].item;
        const nextIdx = prev.candidates.findIndex((c) => c.url === nextItem.url);
        prev.playedIndex = nextIdx >= 0 ? nextIdx : 0;
        prev.slots = nextSlots;
        prev.timestamp = Date.now();
        await _playSearchCandidate(nextItem, prev.scope === "youtube");
        return {
          ok: true,
          track: nextItem,
          candidates: _buildAlternativeOptions(prev.candidates, prev.playedIndex),
        };
      }
      case "select_candidate": {
        if (!_hasValidLastSearch()) {
          return { ok: false, message: "No tengo una búsqueda reciente para elegir. Dime qué quieres buscar." };
        }
        const prev = _lastSearch;
        const args = parsed.args || {};
        let targetIdx = -1;

        if (Number.isFinite(args.index)) {
          const idx = Math.floor(Number(args.index)) - 1;
          if (idx >= 0 && idx < prev.candidates.length) {
            targetIdx = idx;
          }
        } else if (prev.videoPlan || prev.toolSelection) {
          return { ok: false, message: "¿Qué número de vídeo quieres ver?" };
        } else if (args.original || args.artist || args.version) {
          const nextSlots = {
            ...prev.slots,
            ...(args.original ? { explicitOriginal: true, version: "original" } : {}),
            ...(args.artist ? { artist: args.artist } : {}),
            ...(args.version ? { version: args.version } : {}),
          };
          const ranked = rankSearchCandidates(prev.candidates, prev.rawQuery, { slots: nextSlots });
          if (ranked.length > 0 && (!args.artist || ranked[0].matchedArtist)) {
            targetIdx = prev.candidates.findIndex((c) => c.url === ranked[0].item.url);
          } else {
            const searched = await _searchWithFallback({
              rawQuery: `${nextSlots.track || prev.rawQuery} ${args.artist || (args.original ? "original" : args.version || "")}`.trim(),
              slots: nextSlots,
              scope: prev.scope || "music",
              forceYoutube: true,
            });
            if (searched.ranked.length > 0) {
              prev.candidates = searched.ranked.slice(0, 5).map((r) => r.item);
              targetIdx = 0;
            }
          }
        }

        if (targetIdx < 0 || !prev.candidates[targetIdx]) {
          return { ok: false, message: "No encontré esa opción en la búsqueda reciente." };
        }
        if (args.candidateUrl && prev.candidates[targetIdx].url !== args.candidateUrl) {
          return { ok:false, message:"Esa tarjeta pertenece a otra búsqueda. Elige una de las últimas opciones." };
        }
        prev.playedIndex = targetIdx;
        prev.timestamp = Date.now();
        const chosen = prev.candidates[targetIdx];
        await _playSearchCandidate(chosen, prev.scope === "youtube");
        const isVideoPrev = prev.scope === "youtube";
        return {
          ok: true,
          track: chosen,
          played: true,
          ...(isVideoPrev ? { candidateLayout: "cards", searchQuery: prev.query } : {}),
          candidates: _buildAlternativeOptions(prev.candidates, prev.playedIndex, isVideoPrev ? 5 : 3, { isVideo: isVideoPrev }),
        };
      }
      case "open_search": {
        const q = String(parsed.args?.query || "").trim();
        if (!q) return { ok: false };
        state.searchScope = "youtube";
        state.query = q;
        const searchEl = $("#searchInput");
        if (searchEl) searchEl.value = q;
        await _bringMainWindowToFront();
        await doSearch();
        return { ok: true, silent: true };
      }
      case "avatar_gesture":
        return {ok:true, analyzedReply:parsed.args.reply, pose:parsed.args};
      case "personal_dj": {
        if (parsed.fromModel) return {ok:false,message:"Dime directamente qué ajuste del DJ quieres cambiar."};
        const outcome = await _personalDj.run(parsed.args,parsed.confirmed);
        if (outcome.pending) _pendingQuestion={...outcome.pending,timestamp:Date.now()};
        return outcome;
      }
      case "media_plan":
      case "media_confirm": {
        if (executingPlan) return {ok:false,message:"Todavía estoy completando la operación anterior."};
        executingPlan = true;
        try {
          const env = mediaEnvironment();
          const outcome = parsed.intent === "media_confirm"
            ? await executeMediaPlan(parsed.prepared,env)
            : await prepareMediaPlan(parsed.args,env,!!parsed.fromModel);
          if (outcome.pending) _pendingQuestion = {...outcome.pending,timestamp:Date.now()};
          return outcome;
        } finally {
          executingPlan = false;
        }
      }
      case "assistant_question": {
        if (parsed.pending) _pendingQuestion = { ...parsed.pending, timestamp:Date.now() };
        return { ok:true, analyzedReply:parsed.message };
      }
      case "search_video": {
        const generation = ++searchGeneration;
        const previous = parsed.previous;
        const rejectedUrls = new Set(previous?.rejectedUrls || []);
        if (parsed.args?.skipUrl) rejectedUrls.add(parsed.args.skipUrl);
        _lastSearch = null;
        let plan = videoPlan(parsed.args || {});
        plan.unseen = parsed.args?.unseen === true;
        const searchQuery = plan.query;
        if (!searchQuery) return { ok: false, message: "Dime qué quieres buscar." };
        const { recency } = plan;
        const wantsCardsOnly = !plan.autoPlay;
        const llmEnabled = Boolean(state.companion?.settings?.assistant?.llm?.enabled);
        const pinnedId = plan.channel && plan.channel === previous?.videoPlan.channel && previous?.slots.channelId;
        const found = plan.channel
          ? await channelVideos(pinnedId ? { ...plan, channel:pinnedId } : plan, state.channels || [], path => api.get(path))
          : await _searchVideoCandidates({ rawQuery: rawUserText, query: searchQuery, recency, plan });
        if (generation !== searchGeneration) return {ok:false, message:"La búsqueda ya no está activa."};
        plan = found.plan || plan;
        const { channel } = plan;
        const shouldAnalyze = !channel && plan.sort === "relevance" && Boolean(parsed.args?.analyze || recency || wantsCardsOnly);
        if (found.message) {
          _pendingQuestion = { plan, timestamp: Date.now() };
          return { ok: true, clarification: found.message };
        }
        const slots = found.slots || { ...plan, channelId: found.channelId };
        const session = { query:searchQuery, rawQuery:searchQuery, videoPlan:plan, scope:"youtube", slots,
          triedYoutube:true, candidates:[], playedIndex:-1, rejectedUrls, timestamp:Date.now() };
        _lastSearch = session;
        let items = found.items;
        if (parsed.args?.beforeUrl) {
          const index = items.findIndex(it => it.url === parsed.args.beforeUrl);
          items = index < 0 ? [] : items.slice(index + 1);
        }
        if (parsed.args?.newerThan) {
          const now = new Date();
          const active = parsed.args.newerThan;
          const index = items.findIndex(it => it.url === active.url);
          const time = published(active, now);
          items = index >= 0 ? items.slice(0, index)
            : items.filter(it => time != null && published(it, now) > time);
        }
        items = items.filter(it => !rejectedUrls.has(it.url) && (!plan.unseen || !_isWatchedVideo(it)));
        if (items.length) {
          const topCandidates = items.slice(0, 5);
          let pickedIdx = 0;
          let analyzedReply = null;
          let unmatchedByLlm = false;

          if (shouldAnalyze && llmEnabled) {
            try {
              const pickRes = await _pickCandidateWithTimeout({
                query: previous ? searchQuery : rawUserText || searchQuery,
                channel: channel || undefined,
                recency: recency || undefined,
                presentOnly: wantsCardsOnly,
                candidates: topCandidates.map((it) => ({
                  title: it.title || "",
                  channel: it.channel || it.artist || "",
                  durationText: it.durationText || "",
                  publishedTimeText: it.publishedTimeText || "",
                  descriptionSnippet: it.descriptionSnippet || "",
                })),
              }, 12000);
              if (pickRes && typeof pickRes.reply === "string" && pickRes.reply.trim()) {
                analyzedReply = pickRes.reply.trim();
              }
              const idx1 = Number(pickRes?.bestIndex);
              if (pickRes?.matched === false) {
                unmatchedByLlm = true;
              } else if (Number.isInteger(idx1) && idx1 >= 1 && idx1 <= topCandidates.length) {
                pickedIdx = idx1 - 1;
              }
            } catch (_) {
              // Fall back to deterministic ranking if LLM analysis times out or fails.
            }
          }

          if (unmatchedByLlm) return { ok: true, noRelevantResults: true, searchQuery, candidates: [] };
          if (_lastSearch !== session) return {ok:false, message:"La búsqueda ya no está activa."};
          session.candidates = topCandidates;
          session.remaining = items.slice(5);
          session.playedIndex = wantsCardsOnly ? -1 : pickedIdx;

          if (wantsCardsOnly) {
            return {
              ok: true,
              presentCards: true,
              played: false,
              searchQuery,
              candidateLayout: "cards",
              ...(analyzedReply ? { analyzedReply } : {}),
              candidates: _buildAlternativeOptions(topCandidates, -1, 5, { isVideo: true }),
            };
          }

          const best = topCandidates[pickedIdx];
          await _playSearchCandidate(best, true);
          return {
            ok: true,
            played: true,
            track: best,
            searchQuery,
            candidateLayout: "cards",
            ...(analyzedReply ? { analyzedReply } : {}),
            candidates: _buildAlternativeOptions(topCandidates, pickedIdx, 4, { isVideo: true }),
          };
        }

        return {
          ok: true,
          noRelevantResults: true,
          searchQuery,
          candidates: [],
        };
      }
      case "search_music": {
        searchGeneration++;
        if (_lastSearch?.videoPlan) _lastSearch = null;
        const q = String(parsed.args?.query || "").trim();
        if (!q) {
          return { ok: false, message: "Dime qué quieres buscar." };
        }
        const isVideo = false;
        const scope = "music";
        const slots = parsed.args?.slots || extractMusicQuerySlots(q);
        const autoPlay = Boolean(parsed.args?.autoPlay);
        const recency = null;
        const shouldAnalyze = false;
        const llmEnabled = Boolean(state.companion?.settings?.assistant?.llm?.enabled);

        if (autoPlay || shouldAnalyze) {
          try {
            const { searchQuery, ranked, triedYoutube } = await _searchWithFallback({
              rawQuery: q,
              slots,
              scope,
              recency,
            });
            if (ranked.length > 0) {
              const topCandidates = ranked.slice(0, 5).map((r) => r.item);
              let pickedIdx = 0;
              let analyzedReply = null;
              let unmatchedByLlm = false;

              if (shouldAnalyze && llmEnabled) {
                try {
                  const pickRes = await _pickCandidateWithTimeout({
                    query: rawUserText || q,
                    recency: recency || undefined,
                    candidates: topCandidates.map((it) => ({
                      title: it.title || "",
                      channel: it.channel || it.artist || "",
                      durationText: it.durationText || "",
                      publishedTimeText: it.publishedTimeText || "",
                      descriptionSnippet: it.descriptionSnippet || "",
                    })),
                  }, 12000);
                  if (pickRes && typeof pickRes.reply === "string" && pickRes.reply.trim()) {
                    analyzedReply = pickRes.reply.trim();
                  }
                  const idx1 = Number(pickRes?.bestIndex);
                  if (Number.isInteger(idx1) && idx1 >= 1 && idx1 <= topCandidates.length) {
                    pickedIdx = idx1 - 1;
                  } else if (pickRes && pickRes.matched === false && pickRes.bestIndex == null) {
                    unmatchedByLlm = true;
                  }
                } catch (_) {
                  // Fall back to deterministic ranking if LLM analysis times out or fails.
                }
              }

              _lastSearch = {
                query: searchQuery,
                rawQuery: q,
                scope,
                slots,
                triedYoutube,
                candidates: topCandidates,
                playedIndex: unmatchedByLlm ? -1 : pickedIdx,
                rejectedUrls: new Set(),
                timestamp: Date.now(),
              };

              if (unmatchedByLlm) {
                return {
                  ok: true,
                  ...(analyzedReply ? { analyzedReply } : {}),
                  candidates: _buildAlternativeOptions(_lastSearch.candidates, -1),
                };
              }

              const best = topCandidates[pickedIdx];
              if (autoPlay) {
                await _playSearchCandidate(best, isVideo);
              }
              return {
                ok: true,
                track: best,
                ...(analyzedReply ? { analyzedReply } : {}),
                candidates: _buildAlternativeOptions(_lastSearch.candidates, pickedIdx),
              };
            }
          } catch (_) {
            // Fall through to full search UI flow below.
          }
        }

        state.searchScope = scope;
        state.query = slots.cleanQuery || q;
        const searchEl = $("#searchInput");
        if (searchEl) searchEl.value = slots.cleanQuery || q;
        await _bringMainWindowToFront();
        await doSearch();
        if (autoPlay && Array.isArray(state.results)) {
          const ranked = originalFirst(rankSearchCandidates(state.results, q, { slots }),state.companion?.settings,q);
          if (ranked.length > 0) {
            _lastSearch = {
              query: slots.cleanQuery || q,
              rawQuery: q,
              scope,
              slots,
              triedYoutube: isVideo,
              candidates: ranked.slice(0, 5).map((r) => r.item),
              playedIndex: 0,
              rejectedUrls: new Set(),
              timestamp: Date.now(),
            };
            await _playSearchCandidate(ranked[0].item, isVideo);
            return {
              ok: true,
              track: ranked[0].item,
              candidates: _buildAlternativeOptions(_lastSearch.candidates, 0),
            };
          }
        }
        return { ok: true };
      }
      default:
        return { ok: false };
    }
  };

  const handleAssistantMessage = async (msg) => {
    if (msg?.type === "state") {
      await applyCompanionDuck(msg.state === "speaking");
      return;
    }
    if (msg?.type !== "cmd") return;
    const requestId = String(msg.requestId || "");
    if (requestId && markCmdHandled(requestId)) return;
    if (msg.intent === "greeting_chip" && msg.args?.chip) {
      await executeGreetingChip(msg.args.chip);
      return;
    }
    if (msg.intent === "open_search") {
      await executeAssistantIntent({ intent: "open_search", args: msg.args || {} }, "");
      return;
    }
    if (duckSavedVol !== null) {
      await applyCompanionDuck(false);
    }

    const rawText = String(msg.text || "").trim();
    if (Date.now() - historyUpdated >= SEARCH_TTL) chatHistory.length = 0;
    if (_lastSearch && Date.now() - _lastSearch.timestamp >= SEARCH_TTL) _lastSearch = null;
    const cur = state.player.current || null;
    const ctx = {
      audioOnly: Boolean(state.player.audioOnly),
      hasCurrentTrack: Boolean(cur),
      track: cur,
      currentTrack: cur,
      playlists: _getAllPlayablePlaylists(),
      library: Array.isArray(state.library) ? state.library : [],
      channels: (Array.isArray(state.channels) ? state.channels : [])
        .map((c) => String(c?.name || c?.title || "").trim())
        .filter(Boolean),
      personalityPreset: String(state.companion?.settings?.personalityPreset || "auto"),
      hourOfDay: new Date().getHours(),
      lastSearch: _hasValidLastSearch() ? _lastSearch : null,
    };

    if (rawText) {
      _spontaneousScheduler.markUserChat();
      _pushSharedMessage({ role: "user", text: rawText });
      _syncChatToFloating();
    }
    _sharedBusy = true;
    _pushSharedMessage({ role: "bot", text: "Pensando...", pending: true });
    if (!isFloatingCompanionActive()) setMascotAssistantState("thinking");

    const settings = state.companion?.settings || {};
    const localOnly = !settings.assistant?.llm?.enabled;
    const voice = syncDialogueVoice(settings);
    const audioKey = cur?.url || cur?.id || cur?.title;
    const videoToken = !localOnly && !ctx.audioOnly && cur ? observeVideo() : null;
    const prevTurn = chatHistory.at(-1);
    const hasThread = localOnly || (prevTurn?.videoToken === videoToken &&
      (videoToken !== null || !prevTurn?.audioKey || prevTurn.audioKey === audioKey));
    const cleanRaw = normalizeLocalText(rawText)
      .replace(/^(?:oye |por favor |porfa |dime |me puedes decir |me podrias decir )+/, "")
      .trim();
    const socialTurn = hasThread && !msg.intent && !_pendingQuestion ? localDialogue.continuation(rawText) : null;
    const laughingAgain = !msg.intent && !_pendingQuestion && hasThread &&
      interaction.snapshot().signal === "humor" && /^(?:ja|je|ji){2,} otra vez$/.test(cleanRaw);
    const continueJoke = !localOnly && (socialTurn?.localKey === "joke" || laughingAgain);
    const videoQueryRe = /^(?:que estamos viendo|que estoy viendo|que video es este|de que va (?:este |el )?video|de que trata (?:este |el )?video|de que habla (?:este |el )?video|resumelo|resume (?:este |el )?video|en que capitulo (?:estamos|vamos)|que capitulo es(?: este)?|y el capitulo|que parte es esta)$/;
    const explicitVideoOnlyRe = /^(?:que video es este|de que (?:va|trata|habla) (?:este |el )?video|en que capitulo (?:estamos|vamos)|que capitulo es(?: este)?|que parte es esta)$/;
    const videoQuestion = localOnly && !msg.intent && !ctx.audioOnly && cur && !_pendingQuestion && videoQueryRe.test(cleanRaw);
    const localVideoQueryNoVideo = localOnly && !msg.intent && (!cur || ctx.audioOnly) && !_pendingQuestion && explicitVideoOnlyRe.test(cleanRaw);
    const localOpinionQuery = localOnly && !msg.intent && cur && !_pendingQuestion &&
      (isConversationalTrackOpinion(rawText) || /^(?:que vibra tiene|que onda tiene|como suena|y que opinas|que opinas)$/.test(cleanRaw));
    const rawLocalMatch = (videoQuestion || localVideoQueryNoVideo) ? {intent:"local_dialogue",args:{key:"videoSummary"},localKey:"videoSummary"}
      : localOpinionQuery ? {intent:"local_dialogue",args:{key:"localOpinion"},localKey:"localOpinion"}
      : localOnly && !msg.intent ? socialTurn || (laughingAgain ? matchLocal("jajaja") : matchLocal(rawText)) : null;
    const localMatch = rawLocalMatch && rawLocalMatch.localKey === "dislike" && _hasValidLastSearch() && normalizeLocalText(rawText) === "esa no"
      ? null
      : rawLocalMatch;
    const parsedInput = msg.intent
      ? {
          intent: String(msg.intent),
          args: {
            ...(msg.args && typeof msg.args === "object" ? msg.args : {}),
            ...(Number.isFinite(msg.candidateIndex) ? { index: Number(msg.candidateIndex) } : {}),
          },
          confidence: 1.0,
        }
      : continueJoke ? {intent:"unknown", args:{}} : localMatch || parseAssistantCommand(rawText, ctx);
    const followUp = !msg.intent && !videoQuestion && !localVideoQueryNoVideo && !localOpinionQuery && !(localOnly && socialTurn) && !continueJoke && conversationTurn({
      text:rawText, parsed:parsedInput, pending:_pendingQuestion, last:_lastSearch, channels:ctx.channels,
    });
    const isVoice = msg.source === "voice" || msg.source === "hub_voice";
    const chosen = continueJoke ? parsedInput : followUp || localMatch || (!msg.intent && isVoice && !["media_plan","personal_dj"].includes(parsedInput.intent) && voiceTurn(
      rawText, msg.alternatives, { ...ctx, recent:(state.history || []).slice(0,50) }, parseAssistantCommand
    )) || parsedInput;
    const localParsed = applyDjPreferences(chosen,state.companion?.settings,rawText);
    _pendingQuestion = null;

    let parsed = localParsed;
    const _PRIVATE_LOCAL_KEYS = new Set(["memory","habits","pending","resume","routine"]);
    const rawLocalKey = continueJoke ? (socialTurn?.localKey || "laugh") : (parsed.localKey || matchLocal(rawText)?.localKey || "");
    const privateTurn = _PRIVATE_LOCAL_KEYS.has(rawLocalKey)
      || (parsed.intent === "personal_dj" && parsed.args?.op === "summary");
    if (localOnly && (privateTurn || (parsed.intent === "play_playlist" && parsed.args?.preferFrequent))) {
      _lastHabitsPayload = await fetchCompanionHabits(api, {timeoutMs:1800});
    }
    const facts = localOnly ? localFacts(settings, _lastHabitsPayload) : {};
    const isConversationalLocalTurn = localOnly
      && !privateTurn
      && !msg.intent
      && !followUp
      && !parsed.args?.structured
      && !["media_plan","personal_dj"].includes(parsed.intent)
      && !String(msg.source || "").includes("chip")
      && (parsed.intent === "unknown" || (parsed.intent === "local_dialogue" && Object.hasOwn(social, parsed.args?.key)));
    if (isConversationalLocalTurn
        && rawText && _lastHabitsPayload?.settings?.learningEnabled && _lastHabitsPayload.settings.styleAdaptationEnabled) {
      const snapshot = _lastHabitsPayload;
      void callWithTimeout(api.post("/api/companion/habits/style", {text:rawText}), 1800)
        .then(style => { if (style && snapshot === _lastHabitsPayload) snapshot.interactionStyle = style; })
        .catch(() => {});
    }
    let result = { ok: true };
    let llmOverride = null;
    const isOpinionQuery = isConversationalTrackOpinion(rawText);
    const shouldUseLlm = !localOnly
      && !msg.intent
      && !followUp && !["media_plan","personal_dj"].includes(localParsed.intent) && !localParsed.args?.structured
      && (localParsed.intent === "unknown" || Boolean(localParsed.preferLlm) || isOpinionQuery);

    const interactionToken = interaction.user(rawLocalKey, msg.intent ? "" : rawText, shouldUseLlm || isConversationalLocalTurn);
    try {
      if (interaction.notice() && !msg.intent) {
        result = {ok:true, analyzedReply:interaction.notice(), pose:{mood:"idle",gesture:"none",emoji:""}};
      } else if (localOnly && parsed.intent === "local_dialogue") {
        const key = parsed.args.key;
        if (key === "videoSummary" && localVideoQueryNoVideo) {
          result = {ok:true, analyzedReply:"Ahora mismo no hay ningún vídeo reproduciéndose.", pose:{mood:"idle",gesture:"none",emoji:""}};
        } else if (key === "videoSummary" && videoQuestion) {
          const reply = localVideoSummary(cur, state.player.details || cur.details, _currentPosSecs(),
            /(?:capitulo|parte)/.test(cleanRaw),
            { preferDescription: /(?:resume|trata|va|habla)/.test(cleanRaw), explainGap: true });
          result = {ok:true, analyzedReply:reply, pose:{mood:"focus",gesture:"thinking",emoji:""}};
        } else if (key === "localOpinion" && localOpinionQuery) {
          const meta = _currentPlaybackMeta();
          let audioMetrics = null;
          try {
            audioMetrics = getMascotAudioLevels() || null;
          } catch (_) {}
          const audioVibe = ctx.audioOnly
            ? classifyAudioVibe({ energy: audioMetrics?.energy, bass: audioMetrics?.bass, isPlaying: !meta.paused })
            : null;
          const tone = inferContentTone({
            track: cur,
            videoDetails: state.player.details || cur?.details || null,
            audioOnly: ctx.audioOnly,
            isPlaying: !meta.paused,
            audioVibe,
          });
          const title = String(cur?.title || "").trim();
          const reply = ctx.audioOnly
            ? (title
                ? `«${title}» tiene un aire ${tone.tone}. En modo local no analizo la letra, pero puedo poner algo parecido.`
                : `Lo que suena tiene un aire ${tone.tone}. En modo local no analizo la letra.`)
            : `${localVideoSummary(cur, state.player.details || cur.details, _currentPosSecs(), false, { preferDescription: true })} Sin modelo externo solo puedo darte el contexto, no opinar sobre el contenido.`;
          result = {ok:true, analyzedReply:reply, pose:{mood:tone.mood || "focus",gesture:"nod",emoji:""}};
        } else if (!parsed.localKey) {
          result = {ok:false, message:"Elige una de las opciones disponibles."};
        } else if (key === "later") {
          result = await saveCurrentItem(cur, "Ver más tarde");
        } else if (key === "channel") {
          const id = cur?.channelId || cur?.channelUrl?.match(/\/channel\/(UC[\w-]{22})/)?.[1];
          const url = /^UC[\w-]{22}$/.test(id) ? "https://www.youtube.com/channel/" + id : cur?.channelUrl;
          if (!/^https:\/\/(?:www\.|music\.|m\.)?youtube\.com\/(?:channel\/|@|c\/|user\/)/i.test(url || "")) {
            result = {ok:false, message:"No tengo el enlace al canal de este vídeo."};
          } else {
            await _bringMainWindowToFront();
            const { openChannelView } = await import("../views/channels.js");
            await openChannelView(url,cur.channel || "");
          }
        } else if (key === "resume") {
          if (!facts.pending || _partyIsGuest()) {
            result = {ok:false, message:_partyIsGuest() ? "La sala controla la reproducción." : facts.pendingText};
          } else {
            const resume = greetingChipToCommand({action:"resume_video", args:facts.pending});
            result = await _resumeVideoFn(resume.item, resume.positionSecs);
            if (result.ok) {
              result.track = facts.pending;
              facts.pending = null;
            } else result.message = "No pude reanudar el vídeo.";
          }
        } else if (key === "routine") {
          parsed = {
            intent: "play_playlist",
            args: { preferFrequent: true, wantMix: /\bmix(?:es)?\b/i.test(rawText) },
          };
          result = await executeAssistantIntent(parsed, rawText);
        }
      } else if (localOnly && parsed.intent === "playback_control" && parsed.args.action === "favorite") {
        result = await saveCurrentItem(cur, "Favoritos");
        if (result.ok) {
          if (!result.analyzedReply) recordMascotBehavior("favorite");
          const favKey = djItemKey(cur);
          if (favKey) {
            const fbRes = await api.post("/api/music/local-radio/feedback", {
              itemKey: favKey,
              artistKey: String(cur.channel || cur.artist || ""),
              signal: "more",
            }).catch(() => null);
            if (fbRes) acceptDjRadioUpdate?.(fbRes);
          }
        }
      } else if (localOnly && parsed.intent === "playback_control" && parsed.localKey &&
          (!cur || (_partyIsGuest() && ["next","prev","replay"].includes(parsed.args.action)))) {
        result = {ok:false, message:cur ? "La sala controla la reproducción." : "No hay una pista activa. ¿Ponemos la radio local?"};
      } else if (shouldUseLlm) {
        try {
          const activeProfile = normalizePresenceProfile(state.companion?.settings?.presenceProfile || "balanced");
          const visionEnabled = Boolean(state.companion?.settings?.visionEnabled);
          const captionWindow = await _fetchCaptionWindowSafe(cur, _currentPosSecs(), activeProfile);
          const visual = shouldAttachVisionFrame(rawText, {
            profile: activeProfile,
            visionEnabled,
            triggerKind: "user_chat",
          })
            ? await _captureVisualFrame(cur)
            : null;
          if (videoToken !== null && observeVideo() !== videoToken) {
            throw new Error("El vídeo cambió mientras leía el contexto.");
          }
          const chatBody = {
            text: rawText,
            triggerKind: "user_chat",
            history: historyForTurn(videoToken, activeProfile, audioKey, isOpinionQuery),
            context: _buildCurrentRequestContext(ctx, cur, captionWindow, rawText),
          };
          if (visual?.dataUrl) {
            chatBody.imageDataUrl = visual.dataUrl;
            chatBody.imageSource = visual.source;
          }
          const llmRes = await api.post("/api/companion/assistant/chat", chatBody);
          if (voice !== syncDialogueVoice(state.companion?.settings)) {
            throw new Error("La configuración de la asistente cambió durante la respuesta.");
          }
          if (videoToken !== null && observeVideo() !== videoToken && !llmRes?.action) {
            throw new Error("La reproducción cambió antes de recibir la respuesta.");
          }
          if (Array.isArray(llmRes?.memoryNotes) && state.companion?.settings) {
            state.companion.settings.memoryNotes = llmRes.memoryNotes;
          }
          const ignoreAction = continueJoke || (isOpinionQuery && ["search_music", "search_video", "track_radio"].includes(String(llmRes?.action || "")));
          const wantsLocalFreqFallback = localParsed.intent === "play_playlist"
            && Boolean(localParsed.args?.preferFrequent)
            && _getAllPlayablePlaylists().length > 0
            && (!llmRes?.action || String(llmRes.action) === "search_music");
          if (wantsLocalFreqFallback) {
            llmOverride = null;
            parsed = localParsed;
            result = await executeAssistantIntent(localParsed, rawText);
          } else if (llmRes?.action && !ignoreAction) {
            llmOverride = llmRes;
            parsed = { intent: String(llmRes.action), args: llmRes.args || {}, confidence: 0.85, fromModel:true };
            if (parsed.intent === "search_video" && localParsed.intent === "search_video") {
              const local = localParsed.args;
              parsed.args = { ...parsed.args, autoPlay: local.autoPlay, presentCards: local.presentCards,
                channel: local.channel || parsed.args.channel, recency: local.recency || parsed.args.recency };
            }
            parsed = applyDjPreferences(parsed,state.companion?.settings,rawText);
            result = await executeAssistantIntent(parsed, rawText);
          } else if (isLikelyLlmRefusal(llmRes?.reply) && localParsed.intent !== "unknown") {
            llmOverride = null;
            parsed = localParsed;
            result = await executeAssistantIntent(localParsed, rawText);
          } else {
            llmOverride = ignoreAction ? { ...llmRes, action: null } : (llmRes || null);
            result = { ok: true };
          }
        } catch (llmErr) {
          if (llmOverride?.action) throw llmErr;
          if (localParsed.intent !== "unknown") {
            llmOverride = null;
            parsed = localParsed;
            result = await executeAssistantIntent(localParsed, rawText);
          } else {
            throw llmErr;
          }
        }
      } else {
        result = await executeAssistantIntent(parsed, rawText);
      }
    } catch (err) {
      result = { ok: false, message: err?.message || "No pude ejecutar ese comando." };
    }

    const nextCur = state.player.current || null;
    const hasAlts = _hasValidLastSearch() && _lastSearch.candidates.length > 1;
    const nextCtx = {
      ...ctx,
      audioOnly: Boolean(state.player.audioOnly),
      hasCurrentTrack: Boolean(nextCur),
      track: nextCur,
      currentTrack: nextCur,
      personalityPreset: String(state.companion?.settings?.personalityPreset || "auto"),
      hasRecentSearchAlternatives: hasAlts,
    };

    let formatted;
    let chips = [];
    try {
      const localVoiceCfg = localOnly ? localVoice(settings) : null;
      const suppressEmoji = Boolean(localOnly && (settings.dj?.mode === "silent" || localVoiceCfg?.noEmoji || localVoiceCfg?.style === "reserved"));
      formatted = result?.analyzedReply
        ? {
            reply: String(result.analyzedReply),
            mood: String(result.pose?.mood || llmOverride?.mood || (result.track || result.presentCards ? "hype" : "confused")),
            emoji: suppressEmoji ? "" : String(result.pose?.emoji !== undefined ? result.pose.emoji : (result.pose ? (result.pose.gesture === "wink" ? "😉" : "✨") : llmOverride?.emoji || (result.track || result.presentCards ? "📺" : "🤔"))),
          }
        : ((parsed.intent === "search_video" || result?.presentCards || result?.noRelevantResults)
            ? formatDjReply(parsed, result, nextCtx)
            : (llmOverride && result.ok !== false && llmOverride.reply
                ? {
                    reply: String(llmOverride.reply),
                    mood: String(llmOverride.mood || "idle"),
                    emoji: String(llmOverride.emoji || "♪"),
                  }
                : formatDjReply(parsed, result, nextCtx)));
      if (localOnly) {
        formatted = localDialogue.respond(parsed, result, nextCtx, settings, facts, formatted);
        chips = localDialogue.chips({...nextCtx,showHabits:privateTurn}, facts, formatted.suggestions);
      } else chips = buildContextualChips(nextCtx);
      if (result.ok && !localOnly && voice === syncDialogueVoice(state.companion?.settings)) {
        if (videoToken !== null && llmOverride && !llmOverride.action && observeVideo() === videoToken) {
          videoMemory.comment(videoToken, formatted.reply);
        }
        const key = llmOverride && !llmOverride.action ? (socialTurn || matchLocal(rawText))?.localKey : "";
        localDialogue.remember(key, formatted.reply);
        pushChatHistory(rawText, formatted.reply, videoToken, audioKey);
      }
    } catch (fmtErr) {
      console.error("[companion-assistant] reply formatting failed:", fmtErr);
      formatted = {
        reply: result.ok ? "Listo." : (result.message || "No pude ejecutar ese comando."),
        mood: result.ok ? "idle" : "confused",
        emoji: result.ok ? "♪" : "⚠",
      };
      chips = [];
    }

    const candidateLayout = result?.candidateLayout === "cards" ? "cards" : undefined;
    const searchQuery = result?.searchQuery ? String(result.searchQuery) : undefined;
    const candidates = Array.isArray(result?.candidates)
      && (candidateLayout === "cards" ? result.candidates.length >= 1 : result.candidates.length > 1)
      ? result.candidates
      : undefined;

    const ttsMode = String(state.companion?.settings?.assistant?.tts?.mode || "system");
    const wantSpeak = Boolean(
      !privateTurn
      && state.companion?.settings?.djVoiceEnabled
      && state.companion.settings.dj?.mode !== "silent"
      && String(formatted?.reply || "").trim(),
    );
    const floatingActive = isFloatingCompanionActive();
    const pendingAudio = Boolean(wantSpeak && ttsMode !== "system" && floatingActive);
    const isConversationalUnknown = Boolean(localOnly && parsed?.intent === "unknown" && !result?.error);
    const displayOk = Boolean(result.ok || isConversationalUnknown);
    const directive = dispatchPerformanceDirective({
      source: llmOverride ? "llm" : "local_router",
      mood: formatted.mood,
      gesture: result.pose?.gesture || llmOverride?.gesture || formatted.gesture,
      expression: result.pose?.expression || llmOverride?.expression || null,
      complexEmotion: result.pose?.complexEmotion || llmOverride?.complexEmotion || formatted.complexEmotion || null,
      intensity: llmOverride?.emotionIntensity ?? formatted.emotionIntensity ??
        (settings.presenceProfile !== "eco" ? interaction.intensity(llmOverride?.complexEmotion) : undefined),
      emoji: formatted.emoji,
      caption: formatted.reply,
      action: parsed?.intent || null,
      ok: displayOk,
      llmAudit: llmOverride?.audit || null,
    }, { voiceActive: wantSpeak });
    _moodTracker.recordAssistantTurn({ mood: directive.mood, text: formatted.reply, spontaneous: false });
    interaction.reacted(interactionToken, llmOverride?.complexEmotion || formatted.complexEmotion || directive.mood,
      Boolean(result.ok && personalAllowed(settings) &&
        (localOnly ? isConversationalLocalTurn : llmOverride && !llmOverride.action)));
    const replyGesture = directive.gesture && directive.gesture !== "none"
      ? String(directive.gesture)
      : "";
    const replyQuickChips = Array.isArray(llmOverride?.quickChips)
      ? llmOverride.quickChips.slice(0, 3)
      : [];

    _sharedBusy = false;
    _sharedChips = chips;
    _pushSharedMessage({
      role: "bot",
      text: formatted.reply,
      ok: displayOk,
      mood: directive.mood,
      emoji: directive.emoji,
      candidates,
      candidateLayout,
      searchQuery,
    });

    sendCompanionAssistantReply({
      requestId,
      directiveId: directive.id,
      durationSecs: directive.durationSecs,
      speakCadenceMs: directive.speakCadenceMs,
      ok: displayOk,
      reply: formatted.reply,
      mood: directive.mood,
      emoji: directive.emoji,
      gesture: directive.gesture,
      expression: directive.expression || undefined,
      complexEmotion: directive.complexEmotion || undefined,
      intensity: directive.complexEmotion ? directive.intensity : undefined,
      quickChips: replyQuickChips.length ? replyQuickChips : undefined,
      chips,
      candidates,
      candidateLayout,
      searchQuery,
      speak: wantSpeak && floatingActive,
      pendingAudio,
    });

    if (typeof window !== "undefined" && typeof window.dispatchEvent === "function") {
      window.dispatchEvent(new CustomEvent("playzi-companion-bubble", {
        detail: {
          reply: formatted.reply,
          mood: directive.mood,
          emoji: directive.emoji,
          gesture: replyGesture,
          quickChips: replyQuickChips,
          ok: Boolean(result.ok),
          speaking: wantSpeak && !floatingActive,
        },
      }));
    }

    if (wantSpeak && !floatingActive) {
      _speakInHub({ requestId, text: formatted.reply, ttsMode });
    } else if (!floatingActive && !directive.speakCadenceMs) {
      setMascotAssistantState("idle");
    }

    if (pendingAudio) {
      _dispatchFloatingTts(requestId, formatted.reply);
    }

    return { ok: Boolean(result.ok), reply: formatted.reply, mood: formatted.mood, emoji: formatted.emoji, candidates, chips };
  };

  if (!_watchAlongTimer && typeof setInterval === "function") {
    let lastSampleToken, lastSampleAt;
    let watchedKey = "";
    let watchedSecs = 0;
    let introSent = false;
    let lastMilestoneSecs = 0;
    let lastChapterTitle = "";
    _watchAlongTimer = setInterval(() => {
      if (interaction.ready()) {
        syncDialogueVoice(state.companion?.settings);
        triggerSpontaneousCompanionEvent("personal");
      }
      const token = observeVideo();
      if (state.player?.audioOnly) return;
      const canSpontaneousVideo = allowsComment(state.companion?.settings,"spontaneous_video_intro",true);
      const cur = state.player?.current || null;
      if (!cur) {
        watchedKey = "";
        watchedSecs = 0;
        introSent = false;
        lastMilestoneSecs = 0;
        lastChapterTitle = "";
        return;
      }
      const companionVisible = isFloatingCompanionActive() || state.companion?.settings?.enabled !== false;
      if (!companionVisible) return;
      const meta = _currentPlaybackMeta();
      if (meta.paused || state.player?.loading) return;

      const curKey = String(_extractVideoId(cur) || cur.url || cur.title || "").trim();
      if (!curKey) return;
      if (curKey !== watchedKey) {
        watchedKey = curKey;
        watchedSecs = 0;
        introSent = false;
        lastMilestoneSecs = 0;
        lastChapterTitle = "";
      }
      watchedSecs += 5;

      const cfg = getPresenceProfileConfig(state.companion?.settings?.presenceProfile || "balanced");
      if (!cfg.watchAlongEnabled) return;
      const visionEnabled = Boolean(state.companion?.settings?.assistant?.llm?.enabled && state.companion.settings.visionEnabled);

      // Reuse cached captions locally between turns. No extra LLM requests.
      const at = meta.currentTime;
      if (state.companion?.settings?.assistant?.llm?.enabled && Number.isFinite(at) && at >= 15 &&
          (lastSampleToken !== token || at - lastSampleAt >= 35)) {
        lastSampleToken = token;
        lastSampleAt = at;
        void _fetchCaptionWindowSafe(cur, at, cfg.id).then(text => {
          if (observeVideo() === token) videoMemory.capture(token, at, text);
        });
      }

      if (!canSpontaneousVideo) return;

      if (!introSent && cfg.watchIntroSecs > 0 && watchedSecs >= cfg.watchIntroSecs) {
        introSent = true;
        triggerSpontaneousCompanionEvent("video_watch_intro", {
          trackKey: curKey,
          title: cur.title || "",
          channel: cur.channel || "",
          visionEnabled,
        });
        return;
      }
      if (cfg.watchMilestoneSecs > 0 && watchedSecs - lastMilestoneSecs >= cfg.watchMilestoneSecs) {
        lastMilestoneSecs = watchedSecs;
        triggerSpontaneousCompanionEvent("video_watch_milestone", {
          trackKey: curKey,
          title: cur.title || "",
          channel: cur.channel || "",
          watchedSecs,
          visionEnabled,
        });
        return;
      }
      if (cfg.chapterComments && Array.isArray(state.player?.details?.chapters) && watchedSecs >= 15) {
        const pos = Number.isFinite(meta.currentTime) ? meta.currentTime : 0;
        let chapterTitle = "";
        for (const ch of state.player.details.chapters) {
          const start = Number(ch?.startTime ?? ch?.start_time ?? ch?.start ?? NaN);
          const title = String(ch?.title || "").trim();
          if (title && Number.isFinite(start) && start <= pos + 0.5) {
            chapterTitle = title;
          } else if (Number.isFinite(start) && start > pos + 0.5) {
            break;
          }
        }
        if (chapterTitle && chapterTitle !== lastChapterTitle) {
          lastChapterTitle = chapterTitle;
          triggerSpontaneousCompanionEvent("chapter_change", {
            trackKey: curKey,
            chapterTitle,
            title: cur.title || "",
          });
        }
      }
    }, 5000);

    // Keep the five-second watch/comment clock independent of visual sampling.
    let lastProbe = -Infinity;
    setInterval(() => {
      if (!state.companion?.settings?.sceneReactionsEnabled || !state.player?.current ||
          !sceneEnabled() || (state.player.libmpvActive && Date.now() - lastProbe < 1900)) return;
      lastProbe = Date.now();
      void reactToScene(observeVideo(), _currentPosSecs());
    }, 1000);
  }

  _dispatchCmdFn = handleAssistantMessage;

  if (typeof window !== "undefined" && typeof window.addEventListener === "function") {
    window.addEventListener("playzi-mascot-behavior", (ev) => {
      const d = ev?.detail || {};
      if (!d.eventType) return;
      const mapped = d.eventType === "track" ? "track_change" : d.eventType;
      if (mapped === "track_change") {
        observeVideo();
        refreshLocalChips();
      }
      triggerSpontaneousCompanionEvent(mapped, d);
    });
  }

  initCompanionBridge(async (action) => {
    if (action === "toggle") {
      if (state.player.libmpvActive) {
        if (_partyCanPlayPause()) await libmpvControl({ action: "togglePause" });
      } else if (state.player.native?.active) {
        await sendNativePlayerControl({ action: "togglePause" });
      } else if (state.player.audioVjs && !state.player.audioVjs.isDisposed()) {
        state.player.audioVjs.paused() ? state.player.audioVjs.play() : state.player.audioVjs.pause();
      } else if (Boolean(state.player.audioOnly)) {
        const a = _getAudioEl();
        if (a) a.paused ? a.play().catch(() => {}) : a.pause();
      } else if (state.player.vjs && !state.player.vjs.isDisposed()) {
        state.player.vjs.paused() ? state.player.vjs.play() : state.player.vjs.pause();
      } else {
        const webVideo = document.getElementById?.("webPlayerVideo") || document.querySelector?.("#webPlayerVideo");
        if (webVideo) webVideo.paused ? webVideo.play?.().catch?.(() => {}) : webVideo.pause?.();
      }
    } else if (action === "next") {
      if (_partyIsGuest()) return;
      recordMascotBehavior("skip");
      if (state.player.index < state.player.queue.length - 1) await loadWebPlayerItem(state.player.index + 1);
      else await _onTrackEnded();
    } else if (action === "prev") {
      if (_partyIsGuest()) return;
      if (state.player.index > 0) await loadWebPlayerItem(state.player.index - 1);
    }
  }, handleAssistantMessage, ({ includeMessages = true } = {}) => ({
    messages: includeMessages ? _sharedChatLog.filter((m) => !m.pending).slice(-24) : [],
    chips: _sharedChips,
  }));
}
