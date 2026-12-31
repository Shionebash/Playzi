import { parseDj } from "./personal_dj.js";
import { parseMediaPlan } from "./media_tools.js";
import { parseVideoRequest } from "./video_plan.js";
// Pure ESM, DOM-free intent router, contextual chip builder, and DJ reply formatter
// for the Playzi DJ assistant. Safe to import directly under Node (node --test).

export const INTENT_TAXONOMY = Object.freeze({
  playback_control: "playback",
  volume: "playback",
  sleep_timer: "playback",
  eq_preset: "playback",
  watch_video: "playback",
  audio_only: "playback",

  personal_dj: "discovery",
  media_plan: "discovery",
  search_music: "discovery",
  search_video: "discovery",
  play_playlist: "discovery",
  play_library: "discovery",
  vibe_play: "discovery",
  local_radio: "discovery",
  track_radio: "discovery",
  rediscovery: "discovery",

  reject_and_retry: "disambiguation",
  select_candidate: "disambiguation",

  personality_preset: "app",
  theme: "app",
  offline_mode: "app",
  open_party: "app",

  now_playing: "conversational",
  avatar_gesture: "conversational",
  greeting: "conversational",
  thanks: "conversational",
  help: "conversational",
  unknown: "conversational",
});

export function getIntentCategory(intent) {
  return INTENT_TAXONOMY[String(intent || "")] || "conversational";
}

const STOPWORDS = new Set([
  "el", "la", "los", "las", "un", "una", "unos", "unas", "de", "del", "al",
  "a", "en", "con", "por", "para", "mi", "mis", "tu", "tus", "su", "sus",
  "me", "te", "se", "y", "o", "the", "a", "an", "of", "to", "in", "on",
  "my", "your", "for", "and", "or",
]);

const EQ_PRESET_MAP = [
  { preset: "bass_boost", terms: ["bass boost", "bass_boost", "bassboost", "bass", "bajos", "bajo", "graves", "mas bajos", "mas graves"] },
  { preset: "late_night", terms: ["late night", "late_night", "noche suave", "nocturno", "noche", "suave"] },
  { preset: "electronic", terms: ["electronica", "electronic", "electro", "edm", "techno", "house"] },
  { preset: "acoustic", terms: ["acustico", "acustica", "acoustic"] },
  { preset: "vocal", terms: ["vocales", "vocal", "voces", "voz"] },
  { preset: "rock", terms: ["rock"] },
  { preset: "pop", terms: ["pop"] },
  { preset: "flat", terms: ["flat", "plano", "normal", "neutral", "reset", "restablecer"] },
  { preset: "off", terms: ["off", "apagar", "apagado", "desactivar", "desactivado", "quitar", "sin", "ninguno"] },
];

const PERSONALITY_MAP = [
  {
    preset: "auto",
    patterns: [
      /\b(?:modo|personalidad|estilo)\s+auto(?:matico|matica)?\b/,
      /\bauto\s*(?:mode|personality)\b/,
      /\bdefault\s+personality\b/,
      /\bse\s+automatica\b/,
    ],
  },
  {
    preset: "chill",
    patterns: [
      /\b(?:modo|personalidad|estilo)\s+(?:chill|relajad[oa]|tranquil[oa]|calma(?:d[oa])?)\b/,
      /\bchill\s*(?:mode|personality)\b/,
      /\b(?:se\s+)?mas\s+(?:chill|tranquil[oa]|relajad[oa])\b/,
      /\brelax\s+mode\b/,
    ],
  },
  {
    preset: "playful",
    patterns: [
      /\b(?:modo|personalidad|estilo)\s+(?:playful|jugueton[a]?|divertid[oa]|animad[oa]|expresiv[oa])\b/,
      /\b(?:se\s+)?mas\s+(?:expresiv[oa]|jugueton[a]?|divertid[oa]|animad[oa])\b/,
      /\b(?:be\s+)?more\s+expressive\b/,
      /\bplayful\s*(?:mode|personality)\b/,
    ],
  },
  {
    preset: "focus",
    patterns: [
      /\b(?:modo|personalidad|estilo)\s+(?:focus|enfoque|concentracion|estudio)\b/,
      /\bfocus\s*(?:mode|personality)\b/,
      /\bstudy\s+mode\b/,
    ],
  },
  {
    preset: "dj",
    patterns: [
      /\b(?:personalidad|estilo)\s+dj\b/,
      /\bdj\s+personality\b/,
      /\bmodo\s+(?:locutora|presentadora|anfitriona)\b/,
      /\bhabla\s+como\s+(?:una\s+)?dj\b/,
      /\bbe\s+(?:like\s+)?a\s+dj\b/,
      /\bmas\s+dj\b/,
    ],
  },
];

function _normalize(raw) {
  return String(raw ?? "")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s.%:+-]/gu, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function _stripPoliteSuffix(text) {
  return String(text ?? "")
    .trim()
    .replace(/[,.\s]+(?:por favor|porfa|plis|please|pls|gracias|thanks|thank you)[!?.]*$/i, "")
    .replace(/^[¡¿]+|[!?.]+$/g, "")
    .trim();
}

function _stripNormPolite(norm) {
  return norm
    .replace(/\b(?:por favor|porfa|plis|please|pls|gracias|thanks|thank you)\b/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

const _CONV_LEAD_RAW_RE = /^(?:(?:hola|oye|hey|hi|hello|disculpa|perd[oó]n|porfa|por favor|please)[,!.\s]+)+/i;
const _POLITE_REQ_RAW_RE = /^(?:(?:me\s+)?puedes|(?:me\s+)?podr[ií]as|te\s+importar[ií]a|ser[ií]a\s+posible|hazme\s+el\s+favor\s+de|quiero\s+que(?:\s+me)?|necesito\s+que(?:\s+me)?|can\s+you(?:\s+please)?|could\s+you(?:\s+please)?|would\s+you(?:\s+please)?|will\s+you(?:\s+please)?)\s+/i;
const _ME_VERB_RAW_RE = /^me\s+(?=(?:pon(?:es|er|erme)?|coloc(?:a|as|ar)|toc(?:a|as|ar)|busc(?:a|as|ar)|mand(?:a|as|ar)|sub(?:e|es|ir)|baj(?:a|as|ar)|paus(?:a|as|ar)|cambi(?:a|as|ar)|abr(?:e|es|ir)|reproduc(?:e|es|ir)|encuentr(?:a|as))\b)/i;

function _stripConversationalLead(rawText) {
  const original = String(rawText ?? "").trim();
  const wasQuestion = /[?¿]/.test(original)
    || /^(?:(?:hola|oye|hey)[,!.\s]+)?(?:(?:me\s+)?puedes|(?:me\s+)?podr[ií]as|te\s+importar[ií]a|ser[ií]a\s+posible|can\s+you|could\s+you|would\s+you|qu[eé]\s+|c[oó]mo\s+|qui[eé]n\s+|what\b)/i.test(original);
  let raw = _stripPoliteSuffix(original);
  for (let i = 0; i < 3; i++) {
    const before = raw;
    raw = raw.replace(_CONV_LEAD_RAW_RE, "").trim();
    raw = raw.replace(_POLITE_REQ_RAW_RE, "").trim();
    raw = raw.replace(_ME_VERB_RAW_RE, "").trim();
    if (raw === before) break;
  }
  const effectiveRaw = raw || _stripPoliteSuffix(original);
  const norm = _stripNormPolite(_normalize(effectiveRaw));
  return { raw: effectiveRaw, norm, wasQuestion };
}

const _SEMANTIC_QUERY_RE = /\b(?:opening|ending|op\s*\d+|ed\s*\d+|ost|soundtrack|banda\s+sonora|temporada|season|pel[ií]cula|movie|anime|juego|videojuego|esa\s+canci[oó]n|la\s+canci[oó]n\s+de|el\s+tema\s+de|algo\s+(?:de|para|como|tranqu\w*|chill|triste|alegre|animad\w*|suave|relajad\w*)|parecid[oa]|similar|triste|alegre|chill|relajad\w*|suave|tranquil\w*|estudiar|programar|concentr\w*|entrenar|dormir|gym|workout)\b/i;

function _isSemanticMusicQuery(query, wasQuestion = false) {
  const q = String(query || "").trim();
  if (!q) return false;
  if (_SEMANTIC_QUERY_RE.test(q)) return true;
  if (wasQuestion && q.split(/\s+/).filter(Boolean).length >= 4) return true;
  return false;
}

const _VIBE_RULES = [
  {
    vibe: "study",
    re: /\b(?:para\s+)?(?:estudiar|estudio|concentr(?:arme|acion|arse)?|programar|trabajar|leer|focus|study|coding|work)\b/,
    query: "lofi hip hop beats to study chill",
  },
  {
    vibe: "sleep",
    re: /\b(?:para\s+)?(?:dormir|descansar|siesta|sue[nñ]o|sleep|bedtime)\b/,
    query: "relaxing ambient sleep music",
  },
  {
    vibe: "workout",
    re: /\b(?:para\s+)?(?:entrenar|gym|gimnasio|ejercicio|correr|workout|running|cardio)\b/,
    query: "workout energy music mix",
  },
  {
    vibe: "sad",
    re: /\b(?:algo|musica|canciones?|temas?)\s+(?:triste|melancolic[oa]|sad|para\s+llorar)\b/,
    query: "sad emotional songs mix",
  },
  {
    vibe: "hype",
    re: /\b(?:algo|musica|canciones?|temas?)\s+(?:animad[oa]|alegre|energic[oa]|epico|hype|upbeat|de\s+fiesta)\b/,
    query: "upbeat feel good energy mix",
  },
  {
    vibe: "anime",
    re: /\b(?:algo|musica|canciones?|temas?)\s+(?:de\s+)?anime\b/,
    query: "best anime openings mix",
  },
  {
    vibe: "lofi",
    re: /\b(?:pon(?:er|me)?|coloc(?:a|ar|ame)?|reproduc(?:e|ir)|play)?\s*(?:algo\s+)?(?:lo[-\s]?fi|lofi)\b/,
    query: "lofi chill beats mix",
  },
  {
    vibe: "chill",
    re: /\b(?:algo|musica|canciones?|temas?)\s+(?:chill|tranqu[i]?|tranquil[oa]|relajad[oa]|relajante|suave|de\s+noche|calm)\b/,
    query: "chill relaxing music mix",
  },
];

function _parseVibePlay(norm) {
  const hasCue = /\b(?:algo|musica|canciones?|temas?|mix|beats?|lofi|lo[-\s]?fi|sonido|playlist|pon(?:er|me)?|coloc(?:a|ar|ame)?|reproduc(?:e|ir)|play|para\s+(?:estudiar|programar|trabajar|dormir|entrenar|correr|leer|concentr\w*))\b/.test(norm);
  if (!hasCue) return null;
  for (const rule of _VIBE_RULES) {
    if (rule.re.test(norm)) {
      return { vibe: rule.vibe, query: rule.query };
    }
  }
  return null;
}

const _UNWANTED_VARIANT_TERMS = [
  "cover",
  "nightcore",
  "slowed",
  "reverb",
  "karaoke",
  "instrumental",
  "8d",
  "piano",
  "guitar",
  "remix",
  "live",
  "shorts",
  "1 hour",
  "10 hours",
  "bass boosted",
  "tutorial",
  "reaction",
];

const _TRAILING_PLAY_ES_RE = /(?:\s+y\s+|\s*,\s*)(?:col[oó]ca(?:r(?:la|lo|me(?:la|lo)?)?|la|lo|me(?:la|lo)?)?|pon(?:er(?:la|lo|me(?:la|lo)?)?|la|lo|me(?:la|lo)?)?|reproduc(?:ir(?:la|lo)?|e(?:la|lo)?)|toc(?:ar(?:la|lo)?|a(?:la|lo)?)|dale\s+play|play)(?:\s+(?:por\s+favor|porfa))?$/i;
const _TRAILING_PLAY_EN_RE = /(?:\s+and\s+|\s*,\s*)(?:play(?:\s+it)?|put\s+it\s+on|queue\s+it)(?:\s+(?:please|pls))?$/i;

function _stripTrailingPlayAction(rawQuery) {
  let query = String(rawQuery ?? "").trim();
  let impliedAutoPlay = false;
  for (let i = 0; i < 2; i++) {
    const next = query.replace(_TRAILING_PLAY_ES_RE, "").replace(_TRAILING_PLAY_EN_RE, "").trim();
    if (next !== query && next.length > 0) {
      query = next;
      impliedAutoPlay = true;
    } else {
      break;
    }
  }
  return { query, impliedAutoPlay };
}

const _VERSION_PATTERNS = [
  { version: "original", re: /\b(?:versi[oó]n\s+)?original\b/i },
  { version: "fandub", re: /\bfandub\b/i },
  { version: "utattemita", re: /\butattemita\b/i },
  { version: "acoustic", re: /\b(?:acoustic|ac[uú]stic[oa])\b/i },
  { version: "nightcore", re: /\bnightcore\b/i },
  { version: "slowed", re: /\bslowed(?:\s*(?:\+|and|y)?\s*reverb)?\b/i },
  { version: "reverb", re: /\breverb\b/i },
  { version: "karaoke", re: /\bkaraoke\b/i },
  { version: "instrumental", re: /\binstrumental\b/i },
  { version: "orchestral", re: /\b(?:orchestral|orquestal)\b/i },
  { version: "piano", re: /\bpiano\b/i },
  { version: "guitar", re: /\b(?:guitar|guitarra)\b/i },
  { version: "remix", re: /\bremix\b/i },
  { version: "live", re: /\b(?:en\s+vivo|directo|unplugged|live)\b/i },
  { version: "8d", re: /\b8d\b/i },
  { version: "cover", re: /\bcovers?\b/i },
];

const _LANGUAGE_PATTERNS = [
  { code: "es", re: /\b(?:en\s+)?(?:espa[nñ]ol|spanish|castellano|latino)\b/i, aliases: /\b(?:espanol|spanish|castellano|latino|es)\b/i, label: "español" },
  { code: "en", re: /\b(?:en\s+|in\s+)?(?:ingl[eé]s|english)\b/i, aliases: /\b(?:english|ingles|eng)\b/i, label: "english" },
  { code: "de", re: /\b(?:en\s+|in\s+)?(?:alem[aá]n|german|deutsch)\b/i, aliases: /\b(?:german|aleman|deutsch)\b/i, label: "german" },
  { code: "ja", re: /\b(?:en\s+|in\s+)?(?:japon[eé]s|japanese|jp)\b/i, aliases: /\b(?:japanese|japones|jp)\b/i, label: "japanese" },
  { code: "fr", re: /\b(?:en\s+|in\s+)?(?:franc[eé]s|french)\b/i, aliases: /\b(?:french|frances)\b/i, label: "french" },
  { code: "pt", re: /\b(?:en\s+|in\s+)?(?:portugu[eé]s|portuguese)\b/i, aliases: /\b(?:portuguese|portugues)\b/i, label: "portuguese" },
  { code: "ko", re: /\b(?:en\s+|in\s+)?(?:coreano|korean)\b/i, aliases: /\b(?:korean|coreano)\b/i, label: "korean" },
  { code: "it", re: /\b(?:en\s+|in\s+)?(?:italiano|italian)\b/i, aliases: /\b(?:italian|italiano)\b/i, label: "italian" },
];

const _DESCRIPTOR_LHS_RE = /^(?:(?:el|la|los|las|un|una|mi|tu)\s+)?(?:opening|ending|op\s*\d*|ed\s*\d*|ost|soundtrack|banda\s+sonora|m[uú]sica|canci[oó]n(?:es)?|tema(?:s)?|algo|mix|playlist|v[ií]deos?|[aá]lbum|lo\s+mejor|top)\b/i;
const _NON_ARTIST_RHS_RE = /\b(?:primera|segunda|tercera|cuarta|\d+)\s+(?:temporada|season)\b|^(?:temporada|season|anime|rock|pop|jazz|lofi|lo[-\s]?fi|estudiar|dormir|noche|fiesta|navidad|triste|chill|amor|verano|lluvia|ejercicio|entrenar|focus|anime|pel[ií]cula|movie|juego|videojuego)\b/i;

function _cleanSlotText(str) {
  return String(str ?? "")
    .replace(/[()[\]{}]/g, " ")
    .replace(/\b(?:versi[oó]n|version|canci[oó]n|cancion|tema)\b/gi, " ")
    .replace(/\s+/g, " ")
    .replace(/^[,.\-–—:;\s]+|[,.\-–—:;\s]+$/g, "")
    .trim();
}

export function extractMusicQuerySlots(rawQuery) {
  const raw = String(rawQuery ?? "").trim();
  if (!raw) {
    return {
      raw: "",
      cleanQuery: "",
      track: null,
      artist: null,
      version: null,
      language: null,
      explicitOriginal: false,
      wantsCoverOrVariant: false,
    };
  }

  let version = null;
  let explicitOriginal = false;
  let working = raw;

  for (const vp of _VERSION_PATTERNS) {
    if (vp.re.test(working)) {
      if (vp.version === "original") {
        explicitOriginal = true;
        if (!version) version = "original";
      } else if (!version) {
        version = vp.version;
      }
      working = working.replace(new RegExp(vp.re.source, "gi"), " ");
    }
  }

  let language = null;
  let languageLabel = null;
  for (const lp of _LANGUAGE_PATTERNS) {
    if (lp.re.test(working)) {
      language = lp.code;
      languageLabel = lp.label;
      working = working.replace(new RegExp(lp.re.source, "gi"), " ");
      break;
    }
  }

  working = _cleanSlotText(working);

  let track = null;
  let artist = null;

  // Match "<track> de/por/by/feat./ft. <artist>" only when neither side looks like a descriptor/genre/season.
  const splitMatch = working.match(/^(.+?)\s+(?:por|by|de|del|feat\.?|ft\.?)\s+(.+)$/i);
  if (splitMatch) {
    const lhsRaw = splitMatch[1].trim();
    const rhsRaw = splitMatch[2].trim();
    const lhsNorm = _normalize(lhsRaw);
    const rhsNorm = _normalize(rhsRaw);
    const lhsIsDescriptor = _DESCRIPTOR_LHS_RE.test(lhsNorm);
    const rhsIsNonArtist = _NON_ARTIST_RHS_RE.test(rhsNorm);
    const rhsLooksReasonable = rhsRaw.split(/\s+/).filter(Boolean).length <= 5;
    if (!lhsIsDescriptor && !rhsIsNonArtist && rhsLooksReasonable && lhsNorm.length >= 2 && rhsNorm.length >= 2) {
      track = _cleanSlotText(lhsRaw) || null;
      artist = _cleanSlotText(rhsRaw) || null;
    }
  }

  const wantsCoverOrVariant = Boolean(
    (version && version !== "original")
    || (language && !explicitOriginal)
  );

  let cleanQuery;
  if (track && artist) {
    const parts = [track, artist];
    if (version && version !== "original") parts.push(version);
    if (languageLabel) parts.push(languageLabel);
    cleanQuery = parts.join(" ").replace(/\s+/g, " ").trim();
  } else {
    cleanQuery = raw.replace(/\s+/g, " ").trim();
  }

  return {
    raw,
    cleanQuery: cleanQuery || raw,
    track,
    artist,
    version,
    language,
    explicitOriginal,
    wantsCoverOrVariant,
  };
}

const _LONG_MIX_CUE_RE = /\b(?:mix|beats?|lofi|lo[-\s]?fi|study|estudiar|playlist|hour|hora|horas|compilation|recopilacion|ambient|sleep|dormir)\b/i;

function _fuzzyTokenCoverage(queryTokens, targetTokens) {
  if (!queryTokens.length || !targetTokens.length) return 0;
  let sum = 0;
  for (const qt of queryTokens) {
    let best = 0;
    for (const tt of targetTokens) {
      const sim = _tokenSimilarity(qt, tt);
      if (sim > best) best = sim;
    }
    sum += best;
  }
  return sum / queryTokens.length;
}

function _matchesLanguageCode(haystackNorm, langCode) {
  if (!langCode) return false;
  const entry = _LANGUAGE_PATTERNS.find((lp) => lp.code === langCode);
  return entry ? entry.aliases.test(haystackNorm) : false;
}

const _NEWS_STREAM_CUE_RE = /\b(?:directo|stream|livestream|en\s+vivo|noticias?|novedades?|resumen|recap|an[aá]lisis|review|gameplay|hoy|reciente(?:mente)?|esta\s+semana|ayer|today|yesterday|news|recent|latest)\b/i;

const _VIDEO_GENERIC_FILLER_TOKENS = new Set([
  ...STOPWORDS,
  "video", "videos", "vid", "youtube", "youtuber", "youtubers", "canal", "channel",
  "stream", "streams", "directo", "directos", "livestream", "live", "vivo",
  "noticia", "noticias", "novedad", "novedades", "resumen", "recap", "news",
  "reciente", "recientemente", "ultimo", "ultima", "ultimos", "ultimas", "latest", "recent",
  "hoy", "today", "ayer", "yesterday", "semana", "week", "mes", "month",
  "nuevo", "nueva", "nuevos", "nuevas", "new", "version", "juego", "game",
  "algun", "alguna", "algunos", "algunas", "algo", "hay", "haber", "debe",
  "subido", "subio", "cubriendo", "cubre", "sobre", "acerca", "paso", "pasa",
  "viene", "que", "como", "cuando", "donde", "cual", "quien", "quiero", "ver",
  "busca", "buscar", "buscame", "muestra", "muestrame", "recomienda", "recomiendame",
  "ensena", "ensename", "encuentra", "encuentrame", "haya", "tenga", "tengan",
  "lo", "todo", "esto", "este", "esta", "eso", "ese", "esa", "no", "si", "pero",
]);

const _NON_CHANNEL_VIDEO_RHS_RE = /^(?:noticias?|novedades?|resumen|recap|directo|stream|livestream|gameplay|tutorial|guia|review|analisis|hoy|ayer|esta\s+semana|este\s+mes|la\s+nueva|el\s+ultimo|lo\s+que|un\s+juego|un\s+stream|un\s+directo|ano\s+nuevo|new\s+year|music|musica|humor|comedia|terror|cocina|deportes?|anime|gaming|juegos?)$/i;

const _CHANNEL_TAIL_NOISE_RE = /\s+(?:hoy|ayer|reciente(?:mente)?|nuevo|nueva|nuevos|nuevas|esta\s+semana|este\s+mes|ultimo|ultima|sobre\s+.+|de\s+(?:hoy|ayer|minecraft|fortnite|valorant|lol|gta|gaming|terror|noticias?|novedades?|su\s+canal)|jugando\s+.+|reaccionando\s+.+|hablando\s+.+|en\s+youtube|en\s+playzi|por\s+favor|pls|please).*$/i;

const _SIBLING_PREFIX_RE = /^(?:the|el|la|los|las|mr|mrs|ms|dr|dj|sr|sra|im|its|soy|soyel|soyla|yo|elcanal|canal|oficial|official|real|soy_?)$/;
const _SIBLING_SUFFIX_RE = /^(?:omg|tv|yt|live|gaming|gamer|games|plays|play|clips|clip|shorts|short|oficial|official|hd|esp|es|en|mx|ar|plus|extra|v?\d+)$/;

function _stripAccentsLower(raw) {
  return String(raw ?? "")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase();
}

export function normalizeChannelIdentity(raw) {
  return _stripAccentsLower(raw)
    .trim()
    .replace(/^@+/, "")
    .replace(/[^a-z0-9]/g, "");
}

export function matchChannelIdentity(requested, candidate) {
  const reqCompact = normalizeChannelIdentity(requested);
  const candCompact = normalizeChannelIdentity(candidate);
  if (!reqCompact || !candCompact) {
    return { kind: "none", score: 0 };
  }
  if (reqCompact === candCompact) {
    return { kind: "exact", score: 1 };
  }
  // Detect sibling/prefix/suffix mismatches (e.g. "TheWillyrex" vs "Willyrex", "ElRubius" vs "elrubiusOMG")
  const [shorter, longer] = reqCompact.length < candCompact.length
    ? [reqCompact, candCompact]
    : [candCompact, reqCompact];
  if (shorter.length >= 3) {
    if (longer.endsWith(shorter)) {
      const prefix = longer.slice(0, longer.length - shorter.length);
      if (prefix && (prefix.length <= 4 || _SIBLING_PREFIX_RE.test(prefix))) {
        return { kind: "sibling_mismatch", score: -1 };
      }
    }
    if (longer.startsWith(shorter)) {
      const suffix = longer.slice(shorter.length);
      if (suffix && (suffix.length <= 4 || _SIBLING_SUFFIX_RE.test(suffix))) {
        return { kind: "sibling_mismatch", score: -1 };
      }
    }
  }
  // Fallback raw token overlap (preserves "the"/"el"/"la"!)
  const reqToks = _stripAccentsLower(requested).replace(/^@+/, "").split(/[^a-z0-9]+/).filter(Boolean);
  const candToks = new Set(_stripAccentsLower(candidate).replace(/^@+/, "").split(/[^a-z0-9]+/).filter(Boolean));
  if (reqToks.length > 0 && reqToks.every((t) => candToks.has(t))) {
    return { kind: "partial", score: 0.4 };
  }
  return { kind: "none", score: 0 };
}

function _cleanExtractedChannel(rawCand) {
  const cleaned = String(rawCand ?? "")
    .trim()
    .replace(/^["'“”«»@]+|["'“”«»?¿!¡.,;:]+$/g, "")
    .replace(_CHANNEL_TAIL_NOISE_RE, "")
    .replace(/\s+/g, " ")
    .trim();
  if (!cleaned || cleaned.length < 2) return null;
  if (_NON_CHANNEL_VIDEO_RHS_RE.test(_normalize(cleaned))) return null;
  return cleaned;
}

export function extractVideoQuerySlots(rawQuery, followedChannels = []) {
  const raw = String(rawQuery ?? "").trim();
  if (!raw) {
    return {
      raw: "",
      cleanQuery: "",
      coreQuery: "",
      channel: null,
      topicTokens: [],
      recency: null,
    };
  }

  const recency = detectQueryRecency(raw);
  let working = _stripPoliteSuffix(raw)
    .replace(/^(?:(?:oye|hey|hola)[,!.\s]+)+/i, "")
    .replace(/^(?:(?:no\s+)?hay\s+(?:alg[uú]n|alguna|un|una|otros?)\s+(?:v[ií]deos?|resumen|youtuber)\s+(?:(?:nuevo|reciente|nuevos|recientes)\s+)?(?:(?:cubriendo|sobre|de|del|acerca\s+de)\s+(?:lo\s+que\s+pas[oó]\s+en\s+)?)?)/i, "")
    .replace(/^(?:debe\s+haber\s+(?:alg[uú]n|una?)\s+(?:youtuber|canal|creador|streamer|v[ií]deo)\s+(?:que\s+)?(?:haya\s+subido|subi[oó]|cubra|hable\s+de|sobre)\s+)/i, "")
    .replace(/^(?:(?:mira|checa|revisa|dime|f[ií]jate)\s+si\s+)/i, "")
    .replace(/^(?:(?:qu[eé]\s+)?(?:ha\s+)?subi[oó]\s+(?:algo\s+(?:nuevo|reciente)\s+)?)/i, "")
    .replace(/^(?:(?:tienes?|hay)\s+(?:alg[uú]n|un)\s+v[ií]deos?\s+(?:nuevo\s+|reciente\s+)?de\s+)/i, "")
    .replace(/^(?:(?:quiero\s+(?:ver\s+)?|mu[eé]stra(?:me)?|ense[nñ]a(?:me)?|recomi[eé]nda(?:me)?|b[uú]sca(?:me)?|encu[eé]ntra(?:me)?|ver|dame)\s+(?:(?:un|una|unos|unas|el|la|los|las|alg[uú]n|alguna)\s+)?(?:[uú]ltimo\s+)?(?:v[ií]deos?|resumen)\s+(?:(?:nuevo|reciente)\s+)?(?:(?:de|del|sobre|acerca\s+de)\s+)?)/i, "")
    .replace(/\b(?:lo\s+que\s+pas[oó]\s+en|lo\s+que\s+viene\s+(?:a|en|para))\b/gi, " ")
    .replace(/\b(?:que\s+haya\s+subido|que\s+subi[oó]|haya\s+hecho)\b/gi, " ")
    .replace(/\b(?:recientemente|reciente|de\s+hoy|del\s+d[ií]a\s+de\s+hoy|esta\s+semana|este\s+mes)\b/gi, " ")
    .replace(/\s+/g, " ")
    .trim();

  const request = parseVideoRequest(raw, followedChannels);
  if (request) {
    const { channel, topic, recency } = request.args;
    const cleanQuery = [channel, topic].filter(Boolean).join(" ");
    return { raw, cleanQuery, coreQuery: cleanQuery, channel, recency, topicTokens: _contentTokens(_normalize(topic)) };
  }

  const normFull = _normalize(raw);
  const rawCompact = normalizeChannelIdentity(raw);
  let channel = null;

  // 1) Match against user's followed channels first using sliding 1..3-word compact windows (longest wins so "TheWillyrex" beats "Willyrex", and "The Willyrex" matches "TheWillyrex").
  const chList = Array.isArray(followedChannels) ? followedChannels : [];
  const rankedFollowed = chList
    .map((entry) => (typeof entry === "string" ? entry.trim() : String(entry?.name || entry?.title || "")).trim())
    .filter((name) => normalizeChannelIdentity(name).length >= 2)
    .sort((a, b) => normalizeChannelIdentity(b).length - normalizeChannelIdentity(a).length);

  const rawWords = _stripAccentsLower(raw)
    .replace(/@/g, " ")
    .split(/[^a-z0-9]+/)
    .filter(Boolean);
  const windowMatches = new Map();
  for (let i = 0; i < rawWords.length; i++) {
    let joined = "";
    for (let len = 1; len <= 3 && i + len <= rawWords.length; len++) {
      joined += rawWords[i + len - 1];
      if (!windowMatches.has(joined)) {
        windowMatches.set(joined, []);
      }
      windowMatches.get(joined).push({ start: i, prev: i > 0 ? rawWords[i - 1] : "" });
    }
  }
  const _GUARDED_PREFIX_WORDS = new Set(["the", "el", "la", "mr", "dj", "dr", "sr"]);
  for (const name of rankedFollowed) {
    const compactName = normalizeChannelIdentity(name);
    const hits = windowMatches.get(compactName);
    if (!hits) continue;
    const valid = hits.some((h) => !_GUARDED_PREFIX_WORDS.has(h.prev) || _GUARDED_PREFIX_WORDS.has(rawWords[h.start]));
    if (valid) {
      channel = name;
      break;
    }
  }

  // 2) Explicit channel/youtuber patterns when not matched against followed channels
  if (!channel) {
    const explicitCh = working.match(/\b(?:del\s+canal|canal\s+de|del\s+youtuber|youtuber|de\s+este\s+streamer)\s+(@?[A-Za-z0-9ÁÉÍÓÚáéíóúÑñ_.\-]+(?:\s+[A-Za-z0-9ÁÉÍÓÚáéíóúÑñ_.\-]+){0,2})/i);
    if (explicitCh) {
      channel = _cleanExtractedChannel(explicitCh[1]);
    }
  }
  // 3) Colloquial Spanish channel/video phrasings (preserves "The"/"El"/"La" prefixes!)
  if (!channel) {
    const colloquialPatterns = [
      /(?:hay\s+alg[uú]n|tienes?\s+alg[uú]n|hay\s+un|alg[uú]n)\s+v[ií]deos?\s+(?:nuevo|reciente)?\s*de\s+(@?(?:(?:the|el|la)\s+)?[A-Za-z0-9ÁÉÍÓÚáéíóúÑñ_.\-]+(?:\s+[A-Za-z0-9ÁÉÍÓÚáéíóúÑñ_.\-]+){0,2})/i,
      /(?:mira|checa|revisa|dime|f[ií]jate)\s+si\s+(@?(?:(?:the|el|la)\s+)?[A-Za-z0-9ÁÉÍÓÚáéíóúÑñ_.\-]+(?:\s+[A-Za-z0-9ÁÉÍÓÚáéíóúÑñ_.\-]+){0,2})\s+(?:subi[oó]|tiene|sac[oó]|public[oó]|ha\s+subido)/i,
      /(?:ha\s+subido|subi[oó])\s+(?:algo\s+(?:nuevo|reciente)\s+)?(@?(?:(?:the|el|la)\s+)?[A-Za-z0-9ÁÉÍÓÚáéíóúÑñ_.\-]+(?:\s+[A-Za-z0-9ÁÉÍÓÚáéíóúÑñ_.\-]+){0,2})/i,
      /(?:el\s+[uú]ltimo|lo\s+[uú]ltimo|lo\s+nuevo|el\s+nuevo)\s+(?:v[ií]deo\s+)?de\s+(@?(?:(?:the|el|la)\s+)?[A-Za-z0-9ÁÉÍÓÚáéíóúÑñ_.\-]+(?:\s+[A-Za-z0-9ÁÉÍÓÚáéíóúÑñ_.\-]+){0,2})/i,
      /\b(?:v[ií]deos?|directos?|streams?)\s+de\s+(@?(?:(?:the|el|la)\s+)?[A-Za-z0-9ÁÉÍÓÚáéíóúÑñ_.\-]+(?:\s+[A-Za-z0-9ÁÉÍÓÚáéíóúÑñ_.\-]+){0,2})\s+(?:sobre|de|jugando|reaccionando|hablando)\s+/i,
    ];
    for (const pat of colloquialPatterns) {
      const m = raw.match(pat);
      if (m) {
        const cand = _cleanExtractedChannel(m[1]);
        if (cand) {
          channel = cand;
          break;
        }
      }
    }
  }

  const workingNorm = _normalize(working);
  const rawTokens = workingNorm.split(/\s+/).filter(Boolean);
  const keepTerms = [];
  const seen = new Set();
  for (const tok of rawTokens) {
    if (tok.length < 2 && !/^\d+$/.test(tok)) continue;
    if (_VIDEO_GENERIC_FILLER_TOKENS.has(tok)) continue;
    if (seen.has(tok)) continue;
    seen.add(tok);
    keepTerms.push(tok);
  }

  // Include lightweight context term when query mentions stream/directo or resumen/recap
  const mediaHint = /\b(?:directo|stream|livestream)\b/i.test(normFull)
    ? "stream"
    : (/\b(?:resumen|recap|novedades?)\b/i.test(normFull) ? "resumen" : "");

  const currentYear = new Date().getFullYear();
  const coreTokens = keepTerms.filter((t) => {
    if (/^20\d{2}$/.test(t) && Number(t) > currentYear) return false;
    return true;
  });

  const cleanParts = [];
  const channelCompact = channel ? normalizeChannelIdentity(channel) : "";
  const filteredKeepTerms = channel
    ? keepTerms.filter((t) => {
        const tc = normalizeChannelIdentity(t);
        if (!tc) return false;
        if (tc === channelCompact) return false;
        // Drop split prefix/suffix fragments that are already covered by the exact channel identity (e.g. "willyrex" from "The Willyrex")
        if (channelCompact.length > tc.length && (channelCompact.endsWith(tc) || channelCompact.startsWith(tc))) {
          return false;
        }
        return true;
      })
    : keepTerms;
  if (channel) {
    cleanParts.push(channel);
  }
  cleanParts.push(...filteredKeepTerms.slice(0, 6));
  if (mediaHint && !cleanParts.some((p) => _normalize(p).includes(mediaHint)) && cleanParts.length < 6) {
    cleanParts.push(mediaHint);
  }

  const cleanQuery = cleanParts.join(" ").replace(/\s+/g, " ").trim() || working || raw;
  const coreParts = [];
  if (channel) coreParts.push(channel);
  for (const t of coreTokens.slice(0, 5)) {
    if (!coreParts.some((p) => _normalize(p) === t)) coreParts.push(t);
  }
  const coreQuery = coreParts.join(" ").replace(/\s+/g, " ").trim() || cleanQuery;

  return {
    raw,
    cleanQuery,
    coreQuery,
    channel,
    topicTokens: coreTokens.length > 0 ? coreTokens : keepTerms,
    recency,
  };
}

export function scoreVideoTopicCoverage(item, query, options = {}) {
  const opts = options && typeof options === "object" ? options : {};
  const titleNorm = _normalize(item?.title || "");
  const channelNorm = _normalize(item?.channel || item?.artist || "");
  const descNorm = _normalize(item?.descriptionSnippet || "");
  const fullTokens = _contentTokens(`${titleNorm} ${channelNorm} ${descNorm}`.trim());

  let topicTokens = Array.isArray(opts.topicTokens) ? opts.topicTokens : null;
  if (!topicTokens || topicTokens.length === 0) {
    const qNorm = _normalize(query || "");
    topicTokens = qNorm
      .split(/\s+/)
      .filter((t) => (t.length >= 2 || /^\d+$/.test(t)) && !_VIDEO_GENERIC_FILLER_TOKENS.has(t));
  }

  // Strict entity matching for video search so distinct short names ("nikke" vs "nike") never collide
  const topicCov = topicTokens.length > 0
    ? topicTokens.reduce((sum, qt) => {
        let best = 0;
        for (const tt of fullTokens) {
          if (qt === tt) {
            best = 1;
            break;
          }
          if (qt.length >= 4 && tt.startsWith(qt)) {
            best = Math.max(best, 0.92);
            continue;
          }
          // Only allow edit-distance fuzz on longer words (>=7 chars) to avoid cross-brand collisions
          if (Math.min(qt.length, tt.length) >= 7) {
            const sim = _tokenSimilarity(qt, tt);
            if (sim >= 0.85 && sim > best) {
              best = sim;
            }
          }
        }
        return sum + best;
      }, 0) / topicTokens.length
    : 0;

  let channelCov = 0;
  let channelMatchKind = "none";
  if (opts.channel) {
    const match = matchChannelIdentity(opts.channel, item?.channel || item?.artist || "");
    channelMatchKind = match.kind;
    if (match.kind === "exact") {
      channelCov = 1;
    } else if (match.kind === "partial") {
      channelCov = 0.4;
    } else {
      channelCov = 0;
    }
  }

  return {
    topicCov,
    channelCov,
    channelMatchKind,
    hasCoreMatch: topicTokens.length === 0
      ? (opts.channel ? channelMatchKind === "exact" : true)
      : topicCov >= 0.35 && (!opts.channel || channelMatchKind === "exact"),
  };
}

export function detectQueryRecency(rawText) {
  const norm = _normalize(rawText);
  if (!norm) return null;
  if (/\b(?:hoy|de\s+hoy|este\s+dia|en\s+este\s+dia|acaba\s+de\s+pasar|recien|today|just\s+happened)\b/i.test(norm)) {
    return "today";
  }
  if (/\b(?:esta\s+semana|ayer|this\s+week|yesterday)\b/i.test(norm)) {
    return "week";
  }
  if (/\b(?:este\s+mes|this\s+month)\b/i.test(norm)) {
    return "month";
  }
  if (/\b(?:ultimo\s+(?:directo|stream|livestream)|latest\s+(?:stream|livestream))\b/i.test(norm)) {
    return "week";
  }
  if (/\b(?:reciente|recientemente|noticias?|novedades?|resumen\s+del\s+directo|recent\s+news|latest\s+news)\b/i.test(norm)) {
    return "week";
  }
  return null;
}

export function isConversationalTrackOpinion(rawText) {
  const norm = _normalize(rawText);
  if (!norm) return false;
  if (/\b(?:pon(?:er|me)?|coloc(?:a|ar|ame)?|busc(?:a|ar|ame)?|encuentr(?:a|ar|ame)?|reproduc(?:e|ir)|cambi(?:a|ar)|radio|playlist|mix|play|search|find|switch)\b/i.test(norm)) {
    return false;
  }
  return /^(?:(?:y|oye|dime|hey)\s+)?(?:que\s+te\s+parece|que\s+opinas|te\s+gusta|como\s+ves|que\s+tal\s+(?:esta|la|el)|what\s+do\s+you\s+think(?:\s+of|\s+about)?|do\s+you\s+like)\b.*\b(?:cancion|tema|pista|musica|video|esto|este|esta|song|track|music|this)\b/i.test(norm);
}

export function parsePublishedRecencyScore(publishedTimeText) {
  const norm = _normalize(publishedTimeText);
  if (!norm) return 0;
  if (/\b(?:ahora|en\s+vivo|live|segundos?|seconds?|minutos?|minutes?|horas?|hours?)\b/.test(norm)) {
    return 28;
  }
  if (/\b(?:ayer|yesterday)\b/.test(norm)) {
    return 20;
  }
  const dayMatch = norm.match(/\b(\d+)\s*(?:dias?|days?)\b/);
  if (dayMatch) {
    const days = Number(dayMatch[1]);
    if (days <= 1) return 20;
    if (days <= 7) return 12;
    return 4;
  }
  if (/\b(?:semanas?|weeks?)\b/.test(norm)) return 4;
  if (/\b(?:mes(?:es)?|months?)\b/.test(norm)) return -6;
  if (/\b(?:anos?|years?)\b/.test(norm)) return -24;
  return 0;
}

export function rankSearchCandidates(items, query = "", options = {}) {
  if (!Array.isArray(items) || items.length === 0) return [];
  const opts = options && typeof options === "object" ? options : {};
  const excludeSet = new Set();
  if (opts.excludeUrls) {
    for (const u of opts.excludeUrls) {
      if (u) excludeSet.add(String(u).trim());
    }
  }

  const playable = items.filter((it) => {
    if (!it || !it.url || it.resultType === "playlist" || it.resultType === "channel" || it.source === "playlist") {
      return false;
    }
    if (excludeSet.has(String(it.url).trim())) return false;
    if (it.videoId && excludeSet.has(String(it.videoId).trim())) return false;
    return true;
  });
  if (playable.length === 0) return [];

  const rawQNorm = _normalize(query);
  const recency = opts.recency ? String(opts.recency).toLowerCase() : null;
  const isVideoMode = Boolean(opts.isVideo) || Boolean(recency) || _NEWS_STREAM_CUE_RE.test(rawQNorm);
  const wantsLong = _LONG_MIX_CUE_RE.test(rawQNorm) || isVideoMode;
  const hasDirectSlotFields = Boolean(opts.track || opts.artist || opts.version || opts.language || opts.explicitOriginal);
  const slots = isVideoMode
    ? (opts.slots || { cleanQuery: query, track: null, artist: opts.artist || null, version: null, language: null, explicitOriginal: false })
    : (opts.slots || (hasDirectSlotFields ? opts : extractMusicQuerySlots(query)));

  const qNorm = _normalize(slots.cleanQuery || query);
  const qTokens = _contentTokens(qNorm);
  const trackTokens = !isVideoMode && slots.track ? _contentTokens(_normalize(slots.track)) : [];
  const artistTokens = !isVideoMode && slots.artist ? _contentTokens(_normalize(slots.artist)) : [];
  const requestedChannel = opts.channel ? String(opts.channel).trim() : null;
  const requestedVersion = !isVideoMode && slots.version ? String(slots.version).toLowerCase() : null;
  const requestedLang = !isVideoMode && slots.language ? String(slots.language).toLowerCase() : null;
  const videoTopicTokens = isVideoMode
    ? (Array.isArray(opts.topicTokens) && opts.topicTokens.length > 0
      ? opts.topicTokens
      : extractVideoQuerySlots(slots.cleanQuery || query).topicTokens)
    : [];

  const ranked = [];

  for (let idx = 0; idx < playable.length; idx++) {
    const it = playable[idx];
    const titleNorm = _normalize(it.title || "");
    const channelNorm = _normalize(it.channel || it.artist || "");
    const descNorm = _normalize(it.descriptionSnippet || "");
    const haystack = `${titleNorm} ${channelNorm}`.trim();
    const titleTokens = _contentTokens(titleNorm);
    const channelTokens = _contentTokens(channelNorm);
    const haystackTokens = _contentTokens(haystack);

    let score = Math.max(0, 12 - idx * 1.4);
    let topicCov = 0;
    let matchedChannel = false;

    if (isVideoMode) {
      const covInfo = scoreVideoTopicCoverage(it, slots.cleanQuery || query, {
        topicTokens: videoTopicTokens,
        channel: requestedChannel,
      });
      topicCov = covInfo.topicCov;
      matchedChannel = Boolean(requestedChannel && covInfo.channelMatchKind === "exact");
      if (videoTopicTokens.length > 0) {
        score += topicCov * 48;
        if (topicCov === 0 && !matchedChannel) {
          score -= 45;
        }
      } else if (qTokens.length > 0) {
        topicCov = _fuzzyTokenCoverage(qTokens, haystackTokens);
        score += topicCov * 32;
      }
      if (qNorm.length >= 4 && titleNorm.includes(qNorm)) {
        score += 14;
      }
      if (descNorm && qTokens.length > 0) {
        score += _fuzzyTokenCoverage(qTokens, _contentTokens(descNorm)) * 10;
      }
      if (requestedChannel) {
        if (covInfo.channelMatchKind === "exact") {
          score += 55;
        } else if (covInfo.channelMatchKind === "sibling_mismatch") {
          score -= 35;
        } else {
          score -= 28;
        }
      }
      if (recency) {
        // Gate recency bonus on actual topic relevance so off-topic fresh spam never wins.
        const recScore = parsePublishedRecencyScore(it.publishedTimeText);
        score += topicCov >= 0.25 || matchedChannel ? recScore : 0;
      }
    } else {
      if (qTokens.length > 0) {
        const cov = _fuzzyTokenCoverage(qTokens, haystackTokens);
        score += cov * 32;
        if (qNorm.length >= 4 && titleNorm.includes(qNorm)) {
          score += 14;
        }
      }
      if (recency) {
        score += parsePublishedRecencyScore(it.publishedTimeText);
      }
    }

    let matchedTrack = false;
    if (trackTokens.length > 0) {
      const trackCov = _fuzzyTokenCoverage(trackTokens, titleTokens);
      matchedTrack = trackCov >= 0.72;
      score += trackCov * 28;
    }

    let matchedArtist = false;
    if (artistTokens.length > 0) {
      const artistChannelCov = _fuzzyTokenCoverage(artistTokens, channelTokens);
      const artistTitleCov = _fuzzyTokenCoverage(artistTokens, titleTokens);
      matchedArtist = artistChannelCov >= 0.7 || artistTitleCov >= 0.8;
      if (matchedArtist) {
        score += 34 + (artistChannelCov >= 0.7 ? 6 : 0);
      } else {
        score -= 26;
      }
    }

    const isOfficialOrTopic = /\btopic\b/.test(channelNorm) || /\bofficial\b|\bvevo\b/.test(haystack);
    if (isOfficialOrTopic && (!artistTokens.length || matchedArtist || slots.explicitOriginal)) {
      score += 12;
    }

    let matchedVersion = false;
    if (requestedVersion && requestedVersion !== "original") {
      const vp = _VERSION_PATTERNS.find((v) => v.version === requestedVersion);
      if (vp && vp.re.test(haystack)) {
        matchedVersion = true;
        score += 18;
      }
    } else if (slots.explicitOriginal) {
      if (/\boriginal\b/.test(titleNorm) || isOfficialOrTopic) {
        matchedVersion = true;
        score += 14;
      }
    }

    for (const term of _UNWANTED_VARIANT_TERMS) {
      const termEsc = term.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
      const re = new RegExp(`\\b${termEsc}\\b`, "i");
      const inTitle = re.test(titleNorm);
      const inQuery = re.test(rawQNorm) || re.test(qNorm);
      if (!inTitle || inQuery) continue;
      if (requestedVersion === term) continue;
      if (term === "cover" && artistTokens.length > 0 && matchedArtist) continue;
      score -= 22;
    }

    let matchedLanguage = false;
    if (requestedLang) {
      if (_matchesLanguageCode(haystack, requestedLang)) {
        matchedLanguage = true;
        score += 16;
      }
    }

    const dur = Number(it.duration ?? it.durationSecs ?? 0);
    if (Number.isFinite(dur) && dur > 0) {
      if (!wantsLong) {
        if (dur >= 60 && dur <= 600) score += 8;
        else if (dur < 40) score -= 20;
        else if (dur > 1800) score -= 18;
      } else if (dur >= 600 && !isVideoMode) {
        score += 6;
      }
    }

    ranked.push({
      item: it,
      score,
      topicCov,
      matchedChannel,
      matchedArtist,
      matchedTrack,
      matchedVersion,
      matchedLanguage,
    });
  }

  ranked.sort((a, b) => b.score - a.score);
  return ranked;
}

export function pickBestSearchCandidate(items, query = "", options = {}) {
  const ranked = rankSearchCandidates(items, query, options);
  return ranked.length > 0 ? ranked[0].item : null;
}

const _LLM_REFUSAL_RE = /\b(?:no\s+puedo\s+(?:reproducir|poner|buscar|abrir|acceder)|contenido\s+de\s+youtube|contenido\s+prohibido|derechos\s+de\s+autor|copyright|limitaciones\s+de\s+tu\s+dispositivo|como\s+modelo\s+de\s+lenguaje|soy\s+una\s+ia|i\s+cannot\s+(?:play|stream|access)\s+(?:music|videos?|youtube)|i\s+am\s+an\s+ai)\b/i;

export function isLikelyLlmRefusal(text) {
  const norm = _normalize(text);
  if (!norm) return false;
  return _LLM_REFUSAL_RE.test(norm);
}

function _tokens(norm) {
  return norm
    .replace(/[.%:+-]/g, " ")
    .split(/\s+/)
    .filter(Boolean);
}

function _contentTokens(norm) {
  const all = _tokens(norm);
  const filtered = all.filter((t) => !STOPWORDS.has(t));
  return filtered.length > 0 ? filtered : all;
}

function _levenshtein(a, b) {
  if (a === b) return 0;
  const m = a.length;
  const n = b.length;
  if (m === 0) return n;
  if (n === 0) return m;
  const prev = new Array(n + 1);
  const curr = new Array(n + 1);
  for (let j = 0; j <= n; j++) prev[j] = j;
  for (let i = 1; i <= m; i++) {
    curr[0] = i;
    for (let j = 1; j <= n; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      curr[j] = Math.min(curr[j - 1] + 1, prev[j] + 1, prev[j - 1] + cost);
    }
    for (let j = 0; j <= n; j++) prev[j] = curr[j];
  }
  return prev[n];
}

function _tokenSimilarity(qTok, cTok) {
  if (qTok === cTok) return 1;
  if (qTok.length >= 3 && (cTok.startsWith(qTok) || qTok.startsWith(cTok))) {
    const ratio = Math.min(qTok.length, cTok.length) / Math.max(qTok.length, cTok.length);
    return Math.max(0.76, ratio);
  }
  const maxLen = Math.max(qTok.length, cTok.length);
  const maxDist = maxLen >= 7 ? 2 : maxLen >= 4 ? 1 : 0;
  if (maxDist > 0 && Math.abs(qTok.length - cTok.length) <= maxDist) {
    const dist = _levenshtein(qTok, cTok);
    if (dist <= maxDist) return 0.72 + (1 - dist / maxLen) * 0.2;
  }
  return 0;
}

function _fuzzyScore(queryNorm, candidateNorm) {
  if (!queryNorm || !candidateNorm) return 0;
  if (queryNorm === candidateNorm) return 1;

  let phraseScore = 0;
  if (queryNorm.length >= 3) {
    if (candidateNorm.includes(queryNorm)) {
      const ratio = queryNorm.length / candidateNorm.length;
      phraseScore = Math.max(0.74, 0.72 + ratio * 0.26);
    } else if (candidateNorm.length >= 4 && queryNorm.includes(candidateNorm)) {
      const ratio = candidateNorm.length / queryNorm.length;
      phraseScore = Math.max(0.65, 0.6 + ratio * 0.3);
    }
  }

  const qTokens = _contentTokens(queryNorm);
  const cTokens = _contentTokens(candidateNorm);
  if (qTokens.length === 0 || cTokens.length === 0) return phraseScore;

  let matchedSum = 0;
  const used = new Set();
  for (const qt of qTokens) {
    let best = 0;
    let bestIdx = -1;
    for (let i = 0; i < cTokens.length; i++) {
      if (used.has(i)) continue;
      const sim = _tokenSimilarity(qt, cTokens[i]);
      if (sim > best) {
        best = sim;
        bestIdx = i;
      }
    }
    if (best > 0) {
      matchedSum += best;
      if (bestIdx >= 0) used.add(bestIdx);
    }
  }

  const qCoverage = matchedSum / qTokens.length;
  const cCoverage = matchedSum / cTokens.length;
  const tokenScore = qCoverage * 0.72 + cCoverage * 0.28;
  return Math.max(phraseScore, tokenScore);
}

function _isExcludedUtilityPlaylist(name) {
  const n = _normalize(name);
  return n === "ver mas tarde" || n === "watch later";
}

function _isMixCandidateItem(item) {
  if (!item || typeof item !== "object") return false;
  const rt = String(item.resultType || "").toLowerCase();
  const url = String(item.url || "");
  return rt === "mix" || /[?&]list=RD/i.test(url) || (rt === "playlist" && /\bmix\b/i.test(String(item.title || item.name || "")));
}

function _extractTrackIdSimple(item) {
  if (!item || typeof item !== "object") return "";
  if (item.videoId) return String(item.videoId).trim();
  const url = String(item.url || item.mediaUrl || "");
  const m = url.match(/(?:[?&]v=|youtu\.be\/|\/shorts\/|\/live\/|\/embed\/)([\w-]{11})(?=$|[?&#/])/i);
  return m ? m[1] : (url ? url.trim() : String(item.id || "").trim());
}

export function selectFrequentUserPlaylist({
  playlists = [],
  musicPlaylists = [],
  musicRecommendations = [],
  history = [],
  habits = null,
  wantMix = false,
  recentNames = [],
} = {}) {
  const candidates = [];
  const seenKey = new Set();

  for (const pl of Array.isArray(playlists) ? playlists : []) {
    const name = String(pl?.name || "").trim();
    const items = Array.isArray(pl?.items) ? pl.items : [];
    if (!name || !items.length || _isExcludedUtilityPlaylist(name)) continue;
    const key = `local:${_normalize(name)}`;
    if (seenKey.has(key)) continue;
    seenKey.add(key);
    candidates.push({ kind: "local", name, id: pl.id, items, item: pl });
  }
  for (const pl of Array.isArray(musicPlaylists) ? musicPlaylists : []) {
    const name = String(pl?.title || pl?.name || "").trim();
    const url = String(pl?.url || "").trim();
    if (!name || !url || _isExcludedUtilityPlaylist(name)) continue;
    const key = `ytm_playlist:${_normalize(name)}`;
    if (seenKey.has(key)) continue;
    seenKey.add(key);
    candidates.push({ kind: "ytm_playlist", name, url, item: pl });
  }
  for (const it of Array.isArray(musicRecommendations) ? musicRecommendations : []) {
    if (!_isMixCandidateItem(it)) continue;
    const name = String(it?.title || it?.name || "").trim();
    const url = String(it?.url || "").trim();
    if (!name || !url || _isExcludedUtilityPlaylist(name)) continue;
    const key = `ytm_mix:${_normalize(name)}`;
    if (seenKey.has(key)) continue;
    seenKey.add(key);
    candidates.push({ kind: "ytm_mix", name, url, item: it });
  }

  if (!candidates.length) return { best: null, ranked: [] };

  const mixes = candidates.filter((c) => c.kind === "ytm_mix");
  const pool = wantMix && mixes.length > 0 ? mixes : candidates;

  const historyKeys = new Set();
  for (const h of Array.isArray(history) ? history : []) {
    const k = _extractTrackIdSimple(h);
    if (k) historyKeys.add(k);
    if (h?.url) historyKeys.add(String(h.url).trim());
  }

  const slotTopNorm = _normalize(habits?.profile?.currentSlotHabit?.topPlaylist || "");
  const topListMap = new Map();
  for (const entry of Array.isArray(habits?.profile?.topPlaylists) ? habits.profile.topPlaylists : []) {
    const k = _normalize(entry?.name || "");
    if (k) topListMap.set(k, entry);
  }
  const briefListSet = new Set(
    (Array.isArray(habits?.habitBrief?.topPlaylists) ? habits.habitBrief.topPlaylists : [])
      .map((n) => _normalize(n))
      .filter(Boolean),
  );
  const recentNorm = (Array.isArray(recentNames) ? recentNames : [])
    .slice(0, 3)
    .map((n) => _normalize(n))
    .filter(Boolean);

  const ranked = pool.map((cand) => {
    const normName = _normalize(cand.name);
    let score = cand.kind === "ytm_playlist" ? 6 : cand.kind === "ytm_mix" ? 4 : (cand.items.length >= 3 ? 5 : 2);
    let reason = "library";

    if (slotTopNorm && normName === slotTopNorm) {
      score += 40;
      reason = "habit";
    }
    const habitEntry = topListMap.get(normName);
    if (habitEntry) {
      score += 25 + (Number(habitEntry.score) || 0) * 4 + (Number(habitEntry.playCount) || 0) * 2;
      reason = "habit";
    } else if (briefListSet.has(normName)) {
      score += 20;
      reason = "habit";
    }

    if (cand.kind === "local" && historyKeys.size > 0) {
      let overlap = 0;
      for (const it of cand.items) {
        const k = _extractTrackIdSimple(it);
        const u = String(it?.url || "").trim();
        if ((k && historyKeys.has(k)) || (u && historyKeys.has(u))) overlap += 1;
      }
      if (overlap > 0) {
        score += Math.min(24, overlap * 3);
        if (reason === "library") reason = "history";
      }
    }

    const recentIdx = recentNorm.indexOf(normName);
    if (recentIdx >= 0) {
      score -= 50 + (recentNorm.length - recentIdx) * 15;
    }

    return { ...cand, score, reason };
  });

  ranked.sort((a, b) => (b.score - a.score) || a.name.localeCompare(b.name));
  return { best: ranked[0] || null, ranked };
}

function parseFrequentPlaylistRequest(norm) {
  if (!norm) return null;
  if (/\b(?:mix|radio)\s+de\s+est[ae]\b/.test(norm)) return null;
  const isRec = /^(?:recomiendame|sugiereme|dime)\s+(?:(?:una|alguna|un|algun)\s+)?(?:playlists?|listas?|mix(?:es)?)(?:\s+(?:de\s+(?:las|mis)\s+que|que)\s+(?:suelo|mas|normalmente|siempre)\s+escuch(?:o|ar)|\s+(?:mia|habitual|de\s+siempre))?$/.test(norm)
    || /^que\s+(?:playlists?|listas?|mix(?:es)?)\s+me\s+(?:recomiendas|sugieres|pones)$/.test(norm);
  const isFreqPlay = /^(?:pon(?:er|es|me|gamos)?|coloc(?:a|as|ar|ame)|reproduc(?:e|es|ir)|play)\s+(?:(?:una|uno|otra|otro|algun[ao]?)\s+(?:de\s+(?:las|los|mis)\s+)?)(?:playlists?|listas?|mix(?:es)?)(?:\s+(?:habitual(?:es)?|de\s+siempre|frecuentes?|(?:que\s+)?(?:suelo|mas|normalmente|siempre)\s+escuch(?:o|ar)))?$/.test(norm)
    || /^(?:pon(?:er|es|me|gamos)?|coloc(?:a|as|ar|ame)|reproduc(?:e|es|ir)|play)\s+(?:(?:una|un|mi|la|el|otra|otro)\s+)?(?:playlists?|listas?|mix(?:es)?)\s+(?:habitual(?:es)?|de\s+siempre|frecuentes?|que\s+(?:suelo|mas|normalmente|siempre)\s+escuch(?:o|ar))$/.test(norm)
    || /^(?:pon(?:er|es|me|gamos)?|coloc(?:a|as|ar|ame)|reproduc(?:e|es|ir)|play)\s+(?:una\s+de\s+(?:las|mis)|uno\s+de\s+(?:los|mis))\s+(?:playlists?|listas?|mix(?:es)?)(?:\s+que\s+(?:suelo|mas|normalmente|siempre)\s+escuch(?:o|ar))?$/.test(norm)
    || /^(?:mi\s+(?:playlist|lista|mix)\s+(?:habitual|de\s+siempre)|la\s+(?:playlist|lista)\s+de\s+siempre)$/.test(norm);
  if (!isRec && !isFreqPlay) return null;
  return {
    intent: "play_playlist",
    args: { preferFrequent: true, wantMix: /\bmix(?:es)?\b/.test(norm) },
    confidence: 0.93,
    preferLlm: true,
  };
}

function _findBestPlaylist(queryRaw, playlists) {
  if (!Array.isArray(playlists) || playlists.length === 0) return null;
  const qNorm = _normalize(queryRaw);
  if (!qNorm) return null;

  let best = null;
  for (const pl of playlists) {
    const label = pl?.name || pl?.title || "";
    if (!pl || !label) continue;
    const score = _fuzzyScore(qNorm, _normalize(label));
    if (!best || score > best.score) {
      best = { item: pl, name: String(label), score };
    }
  }
  return best;
}

function _findBestLibraryItem(queryRaw, library) {
  if (!Array.isArray(library) || library.length === 0) return null;
  const qNorm = _normalize(queryRaw);
  if (!qNorm) return null;

  let best = null;
  for (const track of library) {
    if (!track || (!track.title && !track.channel)) continue;
    const titleNorm = _normalize(track.title || "");
    const channelNorm = _normalize(track.channel || "");
    const comboNorm = `${titleNorm} ${channelNorm}`.trim();
    const score = Math.max(
      _fuzzyScore(qNorm, titleNorm),
      comboNorm !== titleNorm ? _fuzzyScore(qNorm, comboNorm) : 0,
      channelNorm ? _fuzzyScore(qNorm, channelNorm) * 0.88 : 0
    );
    if (!best || score > best.score) {
      best = { item: track, name: String(track.title || track.channel), score };
    }
  }
  return best;
}

function _parseSleepTimer(norm) {
  if (
    /\b(?:cancelar|cancela|quitar|quita|desactivar|desactiva|apagar|apaga|detener|deten|borrar|clear|cancel|stop|disable|remove|turn off)\b.*\b(?:temporizador|sleep\s*timer|sleep|timer|alarma)\b/.test(norm) ||
    /\b(?:sin|no)\s+(?:temporizador|sleep\s*timer|timer)\b/.test(norm) ||
    /\b(?:temporizador|sleep\s*timer|timer)\s+(?:off|apagado|cancelado|0)\b/.test(norm)
  ) {
    return { minutes: 0, confidence: 0.96 };
  }

  const hasTimerCue = /\b(?:temporizador|sleep\s*timer|sleep|timer|pausar?\s+en|apag(?:ar?|ate|a)\s+en|deten(?:er)?\s+en|parar?\s+en|dormir\s+en|duerme\s+en|stop\s+in|pause\s+in|turn\s+off\s+in)\b/.test(norm);
  if (!hasTimerCue) return null;

  if (/\b(?:media\s+hora|half\s+(?:an\s+)?hour)\b/.test(norm)) {
    return { minutes: 30, confidence: 0.94 };
  }

  const hoursMatch = norm.match(/(\d+(?:[.,]\d+)?)\s*(?:horas?|hrs?|hours?|h)\b/);
  const minsMatch = norm.match(/(\d+)\s*(?:minutos?|mins?|minutes?|m)\b/);

  let total = 0;
  if (hoursMatch) {
    total += Math.round(parseFloat(hoursMatch[1].replace(",", ".")) * 60);
  }
  if (minsMatch) {
    total += parseInt(minsMatch[1], 10);
  }

  if (!hoursMatch && !minsMatch) {
    const bareMatch = norm.match(/\b(?:temporizador|sleep\s*timer|timer|sleep)\s+(?:de\s+|a\s+|en\s+|for\s+|to\s+)?(\d+)\b/);
    if (bareMatch) {
      total = parseInt(bareMatch[1], 10);
    }
  }

  if (total > 0 && Number.isFinite(total)) {
    return { minutes: Math.min(480, total), confidence: 0.93 };
  }
  return null;
}

function _parseEqPreset(norm) {
  const hasEqCue = /\b(?:ecualizador|equalizer|eq)\b/.test(norm);
  const directBass = /\b(?:pon(?:er)?|mas|sube|activar?|activa)\s+(?:los\s+)?(?:bajos|graves|bass)\b/.test(norm);
  if (!hasEqCue && !directBass) return null;

  if (directBass && !hasEqCue) {
    return { preset: "bass_boost", confidence: 0.9 };
  }

  for (const entry of EQ_PRESET_MAP) {
    for (const term of entry.terms) {
      const escaped = term.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
      if (new RegExp(`\\b${escaped}\\b`).test(norm)) {
        return { preset: entry.preset, confidence: 0.92 };
      }
    }
  }
  return null;
}

function _parseVolume(norm) {
  // Unmute before mute so "quitar silencio" does not hit "silencio".
  if (/\b(?:quitar?\s+(?:el\s+)?silencio|desilenciar?|activar?\s+(?:el\s+)?sonido|con\s+sonido|unmute)\b/.test(norm)) {
    return { args: { mute: false }, confidence: 0.94 };
  }
  if (/\b(?:silencio|silenciar?|mute|mutear?|sin\s+sonido)\b/.test(norm)) {
    return { args: { mute: true }, confidence: 0.94 };
  }

  const upMatch = norm.match(/\b(?:sube(?:le)?|subir|mas|turn\s+(?:it\s+)?up|louder|volume\s+up)\b.*?\b(?:volumen|volume|sonido|musica)?\b/);
  if (/\b(?:sube(?:le)?\s+(?:el\s+)?volumen|subir\s+(?:el\s+)?volumen|mas\s+volumen|mas\s+fuerte|volumen\s+(?:arriba|mas)|volume\s+up|turn\s+(?:it\s+)?up|louder)\b/.test(norm) || (upMatch && /\b(?:volumen|volume)\b/.test(norm))) {
    const numMatch = norm.match(/\b(\d{1,2})\b/);
    const delta = numMatch ? Math.max(1, Math.min(50, parseInt(numMatch[1], 10))) : 10;
    return { args: { delta }, confidence: 0.92 };
  }

  const downMatch = norm.match(/\b(?:baja(?:le)?|bajar|menos|turn\s+(?:it\s+)?down|quieter|softer|volume\s+down)\b.*?\b(?:volumen|volume|sonido|musica)?\b/);
  if (/\b(?:baja(?:le)?\s+(?:el\s+)?volumen|bajar\s+(?:el\s+)?volumen|menos\s+volumen|mas\s+bajo|volumen\s+(?:abajo|menos)|volume\s+down|turn\s+(?:it\s+)?down|quieter|softer)\b/.test(norm) || (downMatch && /\b(?:volumen|volume)\b/.test(norm))) {
    const numMatch = norm.match(/\b(\d{1,2})\b/);
    const delta = -(numMatch ? Math.max(1, Math.min(50, parseInt(numMatch[1], 10))) : 10);
    return { args: { delta }, confidence: 0.92 };
  }

  const levelMatch = norm.match(/\b(?:volumen|volume)\s+(?:al?|a\s+un|to|at)?\s*(\d{1,3})(?:\s*(?:%|por\s*ciento|percent))?\b/);
  if (levelMatch) {
    const level = Math.max(0, Math.min(100, parseInt(levelMatch[1], 10)));
    return { args: { level }, confidence: 0.94 };
  }

  if (/^(?:subele|subelo)$/.test(norm)) {
    return { args: { delta: 10 }, confidence: 0.85 };
  }
  if (/^(?:bajale|bajalo)$/.test(norm)) {
    return { args: { delta: -10 }, confidence: 0.85 };
  }

  return null;
}

function _parsePlaybackControl(norm) {
  if (/^(?:play\s*\/?\s*pause|alternar\s+reproduccion|toggle\s+play(?:back)?)$/.test(norm)) {
    return { action: "toggle" };
  }
  if (/^(?:(?:activ(?:a|ar)|desactiv(?:a|ar)|altern(?:a|ar)|pon(?:er)?|quit(?:a|ar))\s+(?:el\s+)?(?:modo\s+)?aleatorio|modo\s+aleatorio|aleatorio|shuffle)$/.test(norm)) {
    return { action: "shuffle" };
  }
  if (/^(?:cambi(?:a|ar)\s+(?:el\s+)?modo\s+(?:de\s+)?repetir|activ(?:a|ar)\s+(?:la\s+)?repeticion|repetir\s+(?:pista|cola|cancion)|repeat)$/.test(norm)) {
    return { action: "repeat" };
  }
  if (/^(?:(?:activ(?:a|ar)|desactiv(?:a|ar)|altern(?:a|ar)|pon(?:er)?|quit(?:a|ar))\s+(?:la\s+)?reproduccion\s+automatica|autoplay)$/.test(norm)) {
    return { action: "autoplay" };
  }
  const seekMatch = norm.match(/^(?:(adelanta(?:r)?|avanza(?:r)?|salta(?:r)?|retrocede(?:r)?|atrasa(?:r)?|vuelve\s+atras)\s+)(\d+(?:[.,]\d+)?)\s*(segundos?|seg|s|minutos?|min|m)$/);
  if (seekMatch) {
    const dir = /^(?:retrocede|atrasa|vuelve)/.test(seekMatch[1]) ? -1 : 1;
    const rawVal = parseFloat(seekMatch[2].replace(",", "."));
    const mult = /^m/.test(seekMatch[3]) ? 60 : 1;
    const deltaSecs = Math.max(-300, Math.min(300, Math.round(dir * rawVal * mult)));
    if (deltaSecs !== 0) return { action: "seek", deltaSecs };
  }
  if (/\b(?:favorit[oa]s?|me\s+gusta|dale\s+like|like|anadir\s+a\s+favoritos|agregar\s+a\s+favoritos|guardar\s+(?:en\s+)?favoritos|add\s+to\s+favorites|save\s+(?:this\s+)?(?:track|song)|love\s+this|heart\s+this)\b/.test(norm)) {
    return { action: "favorite" };
  }
  if (/\b(?:repetir|repite|otra\s+vez|desde\s+el\s+principio|de\s+nuevo|reiniciar\s+(?:la\s+)?cancion|replay|restart(?:\s+song|\s+track)?|start\s+over|play\s+again)\b/.test(norm)) {
    return { action: "replay" };
  }
  if (/^(?:siguiente(?:\s+cancion|\s+tema|\s+pista)?|pasa(?:\s+esta|\s+cancion)?|saltar|salta|next(?:\s+track|\s+song)?|skip(?:\s+track|\s+song)?)$/.test(norm)) {
    return { action: "next" };
  }
  if (/^(?:anterior|cancion\s+anterior|tema\s+anterior|atras|vuelve|regresar|prev(?:ious)?(?:\s+track|\s+song)?|go\s+back|last\s+song)$/.test(norm)) {
    return { action: "prev" };
  }
  if (/^(?:pausa|pausar|pon(?:er|me|es)?\s+(?:en\s+)?pausa|deten|detener|para|parar|pause|stop)$/.test(norm)) {
    return { action: "pause" };
  }
  if (/^(?:play|reanudar|reanuda|continua|continuar|sigue|seguir|reproduce|reproducir|pon\s+play|resume|continue)$/.test(norm)) {
    return { action: "play" };
  }
  return null;
}

function _stripCommandPrefix(rawClean, regex) {
  const match = rawClean.match(regex);
  if (!match) return "";
  return match[1].trim().replace(/^["'“”«»]+|["'“”«»]+$/g, "").trim();
}

const AVATAR_REQUESTS = [
  [/^(?:guin(?:a|ame|ar|arme) (?:un|el) ojo|haz(?:me)? un guino)$/, "wink", "dj", "¡Un guiño para ti!"],
  [/^(?:asiente|asentir)(?: con la cabeza)?$/, "nod", "chill", "¡Sí!"],
  [/^(?:celebra|celebralo|ponte a bailar|baila|haz una pose)$/, "hype", "hype", "¡Vamos allá!"],
  [/^(?:sorprendete|pon cara de sorpresa)$/, "surprised", "confused", "¡Oh!"],
  [/^pon cara (?:pensativa|de pensar)$/, "thinking", "focus", "Mmm…"],
  [/^(?:ponte timida|sonrojate)$/, "shy", "chill", "¡Qué vergüenza!"],
  [/^(?:saluda|saludame|haz un saludo)$/, "tap", "dj", "¡Hola! ¿Qué escuchamos hoy?"],
  [/^(?:sonrie|pon cara feliz)$/, "hype", "hype", "¡Así mejor!"],
  [/^(?:duermete|bosteza|pon cara de sueno)$/, "sleep", "sleep", "Qué sueñito…"],
];

export function parseAssistantCommand(rawText, context = {}) {
  const { raw: cleanRaw, norm, wasQuestion } = _stripConversationalLead(rawText);
  if (!norm) {
    return { intent: "unknown", args: {}, confidence: 0 };
  }

  const pose = AVATAR_REQUESTS.find(([pattern]) => pattern.test(norm));
  if (pose) return { intent:"avatar_gesture", args:{gesture:pose[1], mood:pose[2], reply:pose[3]}, confidence:1 };
  if (/^(?:quita(?:te|r)?|limpia|reset(?:ea)?|desactiva)\s+(?:las?\s+)?(?:poses?|capas?|accesorios?|props?|ropa|uniforme)$/.test(norm)) {
    return { intent: "avatar_toggle", args: { clear: true }, confidence: 0.94 };
  }
  const toggleOffMatch = norm.match(/^(?:quita(?:te)?|desactiva|guarda)\s+(?:el|la|los|las)?\s*(.+)$/);
  if (toggleOffMatch && /\b(uniforme|baston|pose|brazos|hacha|pintura|paraguas|watermark|marca\s+de\s+agua|mano\s+en\s+el\s+pecho)\b/.test(toggleOffMatch[1])) {
    return { intent: "avatar_toggle", args: { name: toggleOffMatch[1].trim(), enabled: false }, confidence: 0.9 };
  }
  const toggleOnMatch = norm.match(/^(?:pon(?:te)?|activa|usa|saca|muestra(?:me)?)\s+(?:el|la|los|las)?\s*(.+)$/);
  if (toggleOnMatch && /\b(uniforme|baston|pose|brazos\s+abiertos|mano\s+en\s+el\s+pecho|hacha|pintura|paraguas)\b/.test(toggleOnMatch[1])) {
    return { intent: "avatar_toggle", args: { name: toggleOnMatch[1].trim(), enabled: true }, confidence: 0.9 };
  }
  if (/^(?:que\s+(?:sigue|viene)(?:\s+(?:en\s+la\s+cola|despues))?|muestrame\s+la\s+cola|ver\s+la\s+cola|proximas?\s+canciones?|what(?:\s+is|'s)?\s+(?:next|up\s+next)|show\s+queue)$/.test(norm)) {
    return { intent: "queue_info", args: {}, confidence: 0.93 };
  }
  const dj = parseDj(cleanRaw);
  if (dj) return dj;
  const mediaPlan = parseMediaPlan(cleanRaw);
  if (mediaPlan) return mediaPlan;

  // 0. Now playing & help queries (Siri-style local intents, preferLlm when LLM enabled)
  if (/\b(?:que\s+(?:(?:cancion|tema|pista|musica)\s+)?(?:esta\s+)?sonando|que\s+cancion\s+es(?:\s+esta)?|como\s+se\s+llama\s+(?:esta\s+)?(?:cancion|tema|pista)|quien\s+(?:canta|toca)(?:\s+esto)?|what(?:\s+is|'s)?\s+playing|what\s+song\s+is\s+this|current\s+(?:song|track))\b/.test(norm)) {
    return { intent: "now_playing", args: {}, confidence: 0.94, preferLlm: true };
  }
  if (/^(?:que\s+puedes\s+hacer|ayuda|comandos|como\s+funcionas|help|what\s+can\s+you\s+do|commands)$/.test(norm)) {
    return { intent: "help", args: {}, confidence: 0.94, preferLlm: true };
  }

  // 1. Sleep timer
  const sleep = _parseSleepTimer(norm);
  if (sleep) {
    return { intent: "sleep_timer", args: { minutes: sleep.minutes }, confidence: sleep.confidence };
  }

  // 1.5 Multi-turn disambiguation: select_candidate / reject_and_retry
  const _ORDINAL_MAP = {
    1: 1, uno: 1, una: 1, primer: 1, primero: 1, primera: 1, first: 1,
    2: 2, dos: 2, segundo: 2, segunda: 2, second: 2,
    3: 3, tres: 3, tercer: 3, tercero: 3, tercera: 3, third: 3,
    4: 4, cuatro: 4, cuarto: 4, cuarta: 4, fourth: 4,
    5: 5, cinco: 5, quinto: 5, quinta: 5, fifth: 5,
  };
  const selectNumMatch = norm.match(/^(?:(?:pon(?:er|me)?|coloc(?:a|ar|ame)?|elige|elegir|selecciona|pick|play|choose)\s+)?(?:(?:la|el)\s+)?(?:opcion|opción|numero|número|resultado|option|number|result)?\s*([1-5]|primer[oa]?|segund[oa]|tercer[oa]?|cuart[oa]|quint[oa]|first|second|third|fourth|fifth)(?:\s+(?:opcion|opción|resultado))?$/i);
  if (selectNumMatch) {
    const rawKey = selectNumMatch[1].toLowerCase();
    const index = _ORDINAL_MAP[rawKey];
    if (index >= 1 && index <= 5) {
      return { intent: "select_candidate", args: { index }, confidence: 0.93 };
    }
  }
  const hasRecentCandidates = Array.isArray(context.lastSearch?.candidates) && context.lastSearch.candidates.length > 0;
  const _parseRefinement = (nStr) => {
    const ref = {};
    if (/\boriginal\b/.test(nStr)) ref.original = true;
    for (const lp of _LANGUAGE_PATTERNS) {
      if (lp.re.test(nStr)) {
        ref.language = lp.code;
        break;
      }
    }
    for (const vp of _VERSION_PATTERNS) {
      if (vp.version !== "original" && vp.re.test(nStr)) {
        ref.version = vp.version;
        break;
      }
    }
    const deMatch = nStr.match(/\b(?:la\s+de|version\s+de|cover\s+de|by)\s+([a-z0-9][a-z0-9\s]{1,32})$/i);
    if (deMatch && !_NON_ARTIST_RHS_RE.test(deMatch[1].trim())) {
      ref.artist = deMatch[1].trim();
    }
    return ref;
  };
  const isRejectCue = /\b(?:esa\s+no\s+es|no\s+es\s+esa|esta\s+no\s+es|ese\s+no\s+es|no\s+era\s+esa|esa\s+no|pon(?:me)?\s+(?:la\s+)?otra|otra\s+version|otro\s+resultado|siguiente\s+resultado|prueba\s+otra|busca\s+otra|wrong\s+(?:song|track|one)|not\s+this\s+one|try\s+another|other\s+version|another\s+version|next\s+result)\b/i.test(norm);
  if (isRejectCue) {
    return {
      intent: "reject_and_retry",
      args: _parseRefinement(norm),
      confidence: 0.92,
    };
  }
  if (hasRecentCandidates) {
    if (/^(?:(?:pon(?:me)?|coloc(?:a|ame)?|play)\s+)?(?:la\s+)?(?:version\s+)?original$/.test(norm)) {
      return { intent: "select_candidate", args: { original: true }, confidence: 0.9 };
    }
    const byArtistMatch = cleanRaw.match(/^(?:(?:pon(?:me)?|coloc(?:a|ame)?|play)\s+)?(?:la|versi[oó]n|el\s+cover)\s+(?:de|by)\s+(.+)$/i);
    if (byArtistMatch) {
      const artist = _cleanSlotText(byArtistMatch[1]);
      if (artist && !_NON_ARTIST_RHS_RE.test(_normalize(artist))) {
        return { intent: "select_candidate", args: { artist }, confidence: 0.9 };
      }
    }
  }

  const videoRequest = parseVideoRequest(cleanRaw, context.channels || []);
  if (videoRequest) return videoRequest;

  // 2. Explicit video search (before watch_video so "ver videos de X" extracts query)
  const videoPlayMatch = cleanRaw.match(
    /^(?:pon(?:er|es|me|gamos)?|coloc(?:a|as|ar|ame|arme)|toc(?:a|as|ar|ame)|mand(?:a|as|ame)|dale\s+play\s+a|reproduc(?:e|es|ir)|ver|play|watch)\s+(?:(?:un|una|el|los|las|unos|unas)\s+)?v[ií]deos?\s+(?:de|sobre|of|about|for)\s+(.+)$/i
  );
  if (videoPlayMatch) {
    const cleaned = _stripTrailingPlayAction(videoPlayMatch[1].trim().replace(/^["'“”«»]+|["'“”«»]+$/g, "").trim());
    const q = cleaned.query;
    if (q) {
      const recency = detectQueryRecency(q);
      const wantsAnalyze = Boolean(recency) || _NEWS_STREAM_CUE_RE.test(q);
      const videoSlots = extractVideoQuerySlots(q, context.channels || []);
      return {
        intent: "search_video",
        args: {
          query: q,
          autoPlay: !wantsAnalyze,
          ...(wantsAnalyze ? { presentCards: true } : {}),
          ...(videoSlots.channel ? { channel: videoSlots.channel } : {}),
          slots: videoSlots,
          ...(recency ? { recency } : {}),
          ...(wantsAnalyze ? { analyze: true } : {}),
        },
        confidence: 0.91,
        ...(_isSemanticMusicQuery(q, wasQuestion) || wantsAnalyze ? { preferLlm: true } : {}),
      };
    }
  }
  const exploreSrc = cleanRaw.replace(/^[¿¡\s]+/, "");
  const videoExploreMatch = exploreSrc.match(
    /^(?:mu[eé]stra(?:me)?|mostrar|ense[nñ]a(?:me)?|recomi[eé]nda(?:me)?|dame|quiero(?:\s+ver)?)\s+(?:(?:un|una|unos|unas|alg[uú]n|alguna|el|la|los|las)\s+)?v[ií]deos?\s+(?:(?:de|del|sobre|acerca\s+de|of|about|for)\s+)?(.+)$/i
  ) || exploreSrc.match(
    /^(?:no\s+)?(?:hay|tienes?)\s+(?:alg[uú]n|alguna|un|una)?\s*(?:v[ií]deo|resumen|youtuber)\s+(?:(?:nuevo|reciente)\s+)?(?:(?:de|del|sobre|cubriendo|acerca\s+de|que\s+haya\s+subido)\s+)?(.+)$/i
  ) || exploreSrc.match(
    /^(?:mira|checa|revisa|dime|f[ií]jate)\s+si\s+(.+\b(?:subi[oó]|tiene|sac[oó]|public[oó]|ha\s+subido)(?=\s|$|[.,!?¿¡]).*)$/i
  ) || exploreSrc.match(
    /^(?:qu[eé]\s+)?(?:ha\s+)?subi[oó]\s+(?:algo\s+(?:nuevo|reciente)\s+)?(.+)$/i
  ) || exploreSrc.match(
    /^debe\s+haber\s+(?:alg[uú]n|una?)\s+(?:youtuber|canal|creador|streamer)\s+(?:que\s+)?(?:haya\s+subido|subi[oó]|cubra|hable\s+de)\s+(.+)$/i
  );
  if (videoExploreMatch) {
    const cleaned = _stripTrailingPlayAction(videoExploreMatch[1].trim().replace(/^["'“”«»]+|["'“”«»]+$/g, "").trim());
    const q = cleaned.query;
    if (q) {
      const recency = detectQueryRecency(cleanRaw);
      const videoSlots = extractVideoQuerySlots(cleanRaw, context.channels || []);
      return {
        intent: "search_video",
        args: {
          query: videoSlots.cleanQuery || q,
          autoPlay: false,
          presentCards: true,
          ...(videoSlots.channel ? { channel: videoSlots.channel } : {}),
          slots: videoSlots,
          ...(recency ? { recency } : {}),
          analyze: true,
        },
        confidence: 0.9,
        preferLlm: true,
      };
    }
  }
  const videoSearchRaw = _stripCommandPrefix(
    cleanRaw,
    /^(?:b[uú]sc(?:a|as|ar|ame)|encuentra(?:me)?|search|find)\s+(?:(?:un|el|los|las|unos|unas)\s+)?v[ií]deos?\s+(?:(?:de|sobre|of|about|for)\s+)?(.+)$/i
  );
  if (videoSearchRaw) {
    const cleaned = _stripTrailingPlayAction(videoSearchRaw);
    const recency = detectQueryRecency(cleaned.query);
    const wantsAnalyze = Boolean(recency) || _NEWS_STREAM_CUE_RE.test(cleaned.query);
    const videoSlots = extractVideoQuerySlots(cleaned.query, context.channels || []);
    return {
      intent: "search_video",
      args: {
        query: cleaned.query,
        autoPlay: cleaned.impliedAutoPlay,
        ...(!cleaned.impliedAutoPlay ? { presentCards: true } : {}),
        ...(videoSlots.channel ? { channel: videoSlots.channel } : {}),
        slots: videoSlots,
        ...(recency ? { recency } : {}),
        ...(wantsAnalyze ? { analyze: true } : {}),
      },
      confidence: 0.91,
      ...(_isSemanticMusicQuery(cleaned.query, wasQuestion) || wantsAnalyze ? { preferLlm: true } : {}),
    };
  }

  // 3. Watch video vs Audio only
  if (/^(?:ver\s+(?:el\s+)?video|abr(?:e|ir)\s+(?:el\s+)?video|ir\s+al\s+video|pantalla\s+de\s+video|pon(?:er)?\s+(?:el\s+)?video|muestra\s+(?:el\s+)?video|mostrar\s+(?:el\s+)?video|cambi(?:a|ar)\s+a\s+(?:modo\s+)?video|modo\s+video|activar?\s+(?:el\s+)?video|watch\s+video|show\s+video|video\s+mode|switch\s+to\s+video)$/.test(norm)) {
    return { intent: "watch_video", args: {}, confidence: 0.96 };
  }
  if (/^(?:solo\s+audio|modo\s+(?:solo\s+)?audio|quitar?\s+(?:el\s+)?video|ocultar?\s+(?:el\s+)?video|sin\s+video|cambi(?:a|ar)\s+a\s+(?:solo\s+)?audio|audio\s+only|only\s+audio|audio\s+mode|hide\s+video|switch\s+to\s+audio)$/.test(norm)) {
    return { intent: "audio_only", args: {}, confidence: 0.96 };
  }

  // 3.5 Seed-song radio ("crea una radio usando X", "pon la radio de X", "mix basado en X")
  const seedRadioRaw = _stripCommandPrefix(
    cleanRaw,
    /^(?:(?:cre(?:a|as|ar|ame)|haz(?:me)?|hac(?:e|er)|arm(?:a|as|ar|ame)|gener(?:a|as|ar|ame)|inici(?:a|as|ar|ame)|empiez(?:a|as|ar)|arranc(?:a|as|ar)|pon(?:er|es|me|gamos)?|coloc(?:a|as|ar|ame)|abr(?:e|ir)|play|start|create|make|build|generate)\s+)?(?:(?:un|una|el|la|mi|tu|a|an|the|my)\s+)?(?:radio|mix)\s+(?:usando|con|desde|a\s+partir\s+de|basad[ao]\s+en|de|from|using|with|based\s+on|of)\s+(.+)$/i
  );
  if (seedRadioRaw) {
    const cleaned = _stripTrailingPlayAction(seedRadioRaw.trim().replace(/^["'“”«»]+|["'“”«»]+$/g, "").trim());
    const q = cleaned.query;
    const qNorm = _normalize(q);
    const isCurrentTrackRef = /^(?:est[ae](?:\s+(?:cancion|tema|pista|video|musica))?|this(?:\s+(?:song|track|video|music))?|la\s+actual|el\s+actual|actual|current(?:\s+(?:song|track))?|similares?|parecidas?)$/.test(qNorm);
    const isLocalRef = /^(?:local|mi\s+radio|la\s+local)$/.test(qNorm);
    if (q && !isCurrentTrackRef && !isLocalRef) {
      return {
        intent: "track_radio",
        args: { query: q, slots: extractMusicQuerySlots(q) },
        confidence: 0.92,
        ...(_isSemanticMusicQuery(q, wasQuestion) ? { preferLlm: true } : {}),
      };
    }
  }

  // 4. Track radio (before local_radio so "radio de esta canción" matches track_radio)
  if (/\b(?:mix|radio)\s+(?:de\s+est[ae]|similar|of\s+this|from\s+this)\b|\b(?:mas\s+como\s+est[ao]|canciones?\s+parecidas?|parecidas?\s+a\s+esta|similares?|similar|more\s+like\s+this|track\s+radio|song\s+radio)\b/.test(norm)) {
    return { intent: "track_radio", args: {}, confidence: 0.93 };
  }

  // 5. Local radio (note: "modo dj" intentionally routes here per contract)
  if (/\b(?:pon(?:er|me)?\s+(?:la\s+|mi\s+)?radio|radio\s+local|mi\s+radio|modo\s+dj|play\s+(?:the\s+)?(?:local\s+)?radio|local\s+radio|dj\s+mode|start\s+radio|abrir\s+(?:la\s+)?radio)\b/.test(norm) || /^(?:la\s+)?radio$/.test(norm)) {
    return { intent: "local_radio", args: {}, confidence: 0.94 };
  }

  // 6. Rediscovery
  if (/\b(?:redescubrimiento|redescubrir|viejos?\s+favoritos?|canciones?\s+olvidadas?|rediscovery|rediscover|old\s+favorites?)\b/.test(norm)) {
    return { intent: "rediscovery", args: {}, confidence: 0.94 };
  }

  // 7. Personality preset
  for (const entry of PERSONALITY_MAP) {
    if (entry.patterns.some((re) => re.test(norm))) {
      return { intent: "personality_preset", args: { preset: entry.preset }, confidence: 0.93 };
    }
  }

  // 8. Theme
  if (/\b(?:tema\s+claro|modo\s+claro|fondo\s+claro|light\s+(?:mode|theme))\b/.test(norm)) {
    return { intent: "theme", args: { mode: "light" }, confidence: 0.94 };
  }
  if (/\b(?:tema\s+oscuro|modo\s+oscuro|fondo\s+oscuro|dark\s+(?:mode|theme))\b/.test(norm)) {
    return { intent: "theme", args: { mode: "dark" }, confidence: 0.94 };
  }
  if (/\b(?:cambi(?:a|ar)\s+(?:el\s+)?tema|alternar\s+(?:el\s+)?tema|toggle\s+theme|switch\s+theme)\b/.test(norm)) {
    return { intent: "theme", args: { mode: "toggle" }, confidence: 0.9 };
  }

  // 9. Offline mode
  if (/\b(?:salir\s+(?:de(?:l\s+modo)?\s+)?offline|desactivar?\s+(?:el\s+)?(?:modo\s+)?offline|quitar?\s+(?:el\s+)?(?:modo\s+)?offline|con\s+conexion|volver\s+(?:a\s+)?online|modo\s+online|exit\s+offline|disable\s+offline|turn\s+off\s+offline|go\s+online|online\s+mode)\b/.test(norm)) {
    return { intent: "offline_mode", args: { enabled: false }, confidence: 0.94 };
  }
  if (/\b(?:modo\s+offline|activar?\s+(?:el\s+)?(?:modo\s+)?offline|sin\s+conexion|offline\s+mode|enable\s+offline|go\s+offline|turn\s+on\s+offline)\b/.test(norm)) {
    return { intent: "offline_mode", args: { enabled: true }, confidence: 0.94 };
  }

  // 10. Open party
  if (/\b(?:party|sala\s+compartida|modo\s+fiesta|fiesta|shared\s+room|open\s+party|party\s+mode)\b/.test(norm)) {
    return { intent: "open_party", args: {}, confidence: 0.93 };
  }

  // 11. EQ preset
  const eq = _parseEqPreset(norm);
  if (eq) {
    return { intent: "eq_preset", args: { preset: eq.preset }, confidence: eq.confidence };
  }

  // 12. Volume
  const vol = _parseVolume(norm);
  if (vol) {
    return { intent: "volume", args: vol.args, confidence: vol.confidence };
  }

  // 13. Playback control
  const playbackAction = _parsePlaybackControl(norm);
  if (playbackAction) {
    return { intent: "playback_control", args: playbackAction, confidence: 0.92 };
  }

  // 14. Explicit music search ("pon música de X", "busca X", "busca X y colócala")
  const explicitSearchRaw = _stripCommandPrefix(
    cleanRaw,
    /^(?:b[uú]sc(?:a|as|ar|ame)|encuentra(?:me)?|search|find)\s+(?:m[uú]sica\s+(?:de|por)\s+|canci[oó]n(?:es)?\s+(?:de\s+)?|music\s+(?:by|of|for)\s+)?(.+)$/i
  );
  if (explicitSearchRaw) {
    const cleaned = _stripTrailingPlayAction(explicitSearchRaw);
    const q = cleaned.query;
    return {
      intent: "search_music",
      args: { query: q, autoPlay: cleaned.impliedAutoPlay, slots: extractMusicQuerySlots(q) },
      confidence: 0.88,
      ...(_isSemanticMusicQuery(q, wasQuestion) ? { preferLlm: true } : {}),
    };
  }
  const explicitPlayMusicRaw = _stripCommandPrefix(
    cleanRaw,
    /^(?:pon(?:er|es|me|gamos)?|coloc(?:a|as|ar|ame|arme)|toc(?:a|as|ar|ame)|mand(?:a|as|ame)|dale\s+play\s+a|reproduc(?:e|es|ir)|play|escuch(?:a|ar)|quiero\s+escuchar|me\s+gustar[ií]a\s+(?:escuchar|o[ií]r)|ganas\s+de\s+(?:escuchar|o[ií]r))\s+(?:m[uú]sica|canciones)\s+(?:de|por|by|of|for)\s+(.+)$/i
  );
  if (explicitPlayMusicRaw) {
    const cleaned = _stripTrailingPlayAction(explicitPlayMusicRaw);
    const q = cleaned.query;
    return {
      intent: "search_music",
      args: { query: q, autoPlay: true, slots: extractMusicQuerySlots(q) },
      confidence: 0.88,
      ...(_isSemanticMusicQuery(q, wasQuestion) ? { preferLlm: true } : {}),
    };
  }

  // 14.5 Recommended or frequently listened playlist / mix (without a concrete title)
  const freqPlaylist = parseFrequentPlaylistRequest(norm);
  if (freqPlaylist) return freqPlaylist;

  // 15. Explicit playlist command ("pon mi playlist X", "playlist X")
  const playlistQuery = _stripCommandPrefix(
    cleanRaw,
    /^(?:(?:pon(?:er|es|me|gamos)?|coloc(?:a|as|ar|ame|arme)|reproduc(?:e|es|ir)|abr(?:e|ir)|play|open)\s+)?(?:(?:mi|la|tu|the|my)\s+)?(?:playlist|lista(?:\s+de\s+reproducci[oó]n)?)\s+(?:de\s+|called\s+|named\s+)?(.+)$/i
  );
  if (playlistQuery) {
    const match = _findBestPlaylist(playlistQuery, context.playlists);
    if (match && match.score >= 0.45) {
      return {
        intent: "play_playlist",
        args: { id: match.item.id, playlistId: match.item.id, name: match.name, item: match.item },
        matchedName: match.name,
        confidence: Number(Math.min(0.98, 0.45 + match.score * 0.5).toFixed(2)),
      };
    }
    return { intent: "search_music", args: { query: playlistQuery }, confidence: 0.62 };
  }

  // 15.5 Vibe / mood playback ("pon algo tranqui para estudiar"), evaluated after explicit playlist commands
  if (!/\b(?:playlist|lista)\b/.test(norm)) {
    const vibe = _parseVibePlay(norm);
    if (vibe) {
      return {
        intent: "vibe_play",
        args: { vibe: vibe.vibe, query: vibe.query, autoPlay: true },
        confidence: 0.86,
        preferLlm: true,
      };
    }
  }

  // 16. General play command ("pon X", "reproduce X", "coloca X", "play X") -> fuzzy match playlist/library before search fallback
  const playQuery = _stripCommandPrefix(
    cleanRaw,
    /^(?:pon(?:er|es|me|gamos)?|coloc(?:a|as|ar|ame|arme)|toc(?:a|as|ar|ame)|mand(?:a|as|ame)|dale\s+play\s+a|reproduc(?:e|es|ir)|escuch(?:a|ar)|play|quiero\s+(?:escuchar|o[ií]r)|me\s+gustar[ií]a\s+(?:escuchar|o[ií]r)|ganas\s+de\s+(?:escuchar|o[ií]r))\s+(?:(?:la\s+canci[oó]n|el\s+tema|la\s+pista|el\s+track|the\s+song|the\s+track)\s+)?(.+)$/i
  );
  if (playQuery) {
    const bestPlaylist = _findBestPlaylist(playQuery, context.playlists);
    const bestTrack = _findBestLibraryItem(playQuery, context.library);
    const plScore = bestPlaylist ? bestPlaylist.score : 0;
    const trScore = bestTrack ? bestTrack.score : 0;
    const THRESHOLD = 0.55;

    if (plScore >= THRESHOLD || trScore >= THRESHOLD) {
      if (plScore >= trScore && bestPlaylist) {
        return {
          intent: "play_playlist",
          args: {
            id: bestPlaylist.item.id,
            playlistId: bestPlaylist.item.id,
            name: bestPlaylist.name,
            item: bestPlaylist.item,
          },
          matchedName: bestPlaylist.name,
          confidence: Number(Math.min(0.97, 0.45 + plScore * 0.5).toFixed(2)),
        };
      }
      if (bestTrack) {
        return {
          intent: "play_library",
          args: {
            id: bestTrack.item.id,
            itemId: bestTrack.item.id,
            title: bestTrack.name,
            item: bestTrack.item,
          },
          matchedName: bestTrack.name,
          confidence: Number(Math.min(0.97, 0.45 + trScore * 0.5).toFixed(2)),
        };
      }
    }

    const cleanedPlay = _stripTrailingPlayAction(playQuery);
    const finalPlayQ = cleanedPlay.query;
    return {
      intent: "search_music",
      args: { query: finalPlayQ, autoPlay: true, slots: extractMusicQuerySlots(finalPlayQ) },
      confidence: 0.72,
      ...(_isSemanticMusicQuery(finalPlayQ, wasQuestion) ? { preferLlm: true } : {}),
    };
  }

  // 17. Short conversational intents (evaluated last so commands always win)
  const fullNorm = _normalize(rawText);
  if (/^(?:(?:hola|hey|hi|hello|buenas|buenos\s+dias|buenas\s+tardes|buenas\s+noches|que\s+tal)(?:\s+(?:como\s+estas|todo\s+bien|dj|amig[oa]|compa[nñ]era))?|como\s+estas|que\s+tal)$/.test(fullNorm)) {
    return { intent: "greeting", args: {}, confidence: 0.9, preferLlm: true };
  }
  if (/^(?:muchas\s+gracias|mil\s+gracias|gracias|genial|perfecto|te\s+pasaste|brutal|excelente|thanks|thank\s+you|awesome|great|nice)(?:\s+(?:dj|amig[oa]|compa[nñ]era|por\s+todo))?$/.test(fullNorm)) {
    return { intent: "thanks", args: {}, confidence: 0.9, preferLlm: true };
  }

  return { intent: "unknown", args: {}, confidence: 0 };
}

export function buildContextualChips(context = {}) {
  const chips = [];

  if (context.hasRecentSearchAlternatives) {
    chips.push({ id: "reject_and_retry", label: "Otra versión", intent: "reject_and_retry", text: "Esa no es, pon otra" });
  }

  if (context.audioOnly) {
    chips.push({ id: "watch_video", label: "Ver video", intent: "watch_video", text: "Ver video" });
  } else {
    chips.push({ id: "audio_only", label: "Solo audio", intent: "audio_only", text: "Solo audio" });
  }

  chips.push({ id: "local_radio", label: "Radio local", intent: "local_radio", text: "Pon la radio local" });

  if (context.hasCurrentTrack) {
    chips.push({ id: "track_radio", label: "Mix similar", intent: "track_radio", text: "Mix de esta canción" });
  }

  const hour = context.hourOfDay ?? 12;
  const isLateNight = hour >= 22 || hour < 5;
  if (context.personalityPreset !== "chill" && isLateNight) {
    chips.push({ id: "chill", label: "Modo chill", intent: "personality_preset", text: "Modo chill" });
  } else {
    chips.push({ id: "rediscovery", label: "Redescubrir", intent: "rediscovery", text: "Pon mi redescubrimiento" });
  }

  return chips.slice(0, 4);
}

export function stripAssistantSpeechMarkup(raw) {
  let text = String(raw ?? "");
  text = text.replace(/<think>[\s\S]*?(?:<\/think>|$)/gi, " ");
  text = text.replace(/\[[^\]]*\]/g, " ");
  text = text.replace(/[*_`#]+/g, " ");
  text = text.replace(/\s+/g, " ").trim();
  return text.length > 500 ? text.slice(0, 500) : text;
}

export function formatDjReply(parsed, result = {}, context = {}) {
  const intent = parsed?.intent || "unknown";
  const args = parsed?.args || {};
  const trackTitle = result?.track?.title || context?.currentTrack?.title || context?.track?.title || "";
  const playlistName = result?.playlistName || parsed?.matchedName || args.name || "";
  const count = Number.isFinite(result?.count) ? result.count : null;

  const errMsg = result?.message || result?.error;
  if (result?.ok === false && errMsg) {
    return { reply: String(errMsg), mood: "confused", emoji: "⚠" };
  }

  switch (intent) {
    case "watch_video":
      return {
        reply: trackTitle ? `Listo, abro el video de "${trackTitle}".` : "Listo, cambio a modo video.",
        mood: "hype",
        emoji: "🎬",
      };
    case "audio_only":
      return {
        reply: trackTitle ? `Solo audio para "${trackTitle}". Más ligero y directo.` : "Modo solo audio activado.",
        mood: "chill",
        emoji: "🎧",
      };
    case "local_radio":
      return {
        reply: count !== null
          ? `Al aire tu radio local con ${count} pistas seleccionadas para ti.`
          : "Al aire tu radio local. A disfrutar la mezcla.",
        mood: "hype",
        emoji: "📻",
      };
    case "track_radio": {
      const base = trackTitle ? ` según "${trackTitle}"` : "";
      return {
        reply: count !== null
          ? `Armé un mix con ${count} canciones parecidas${base}.`
          : `Preparo un mix con temas parecidos${base}.`,
        mood: "hype",
        emoji: "✨",
      };
    }
    case "rediscovery":
      return {
        reply: count !== null
          ? `Rescaté ${count} favoritos olvidados para tu redescubrimiento.`
          : "Vamos a redescubrir esos viejos favoritos.",
        mood: "chill",
        emoji: "💿",
      };
    case "playback_control": {
      switch (args.action) {
        case "pause":
          return { reply: "En pausa. Cuando quieras seguimos.", mood: "idle", emoji: "⏸" };
        case "play":
          return {
            reply: trackTitle ? `Seguimos con "${trackTitle}".` : "De vuelta a la música.",
            mood: "hype",
            emoji: "▶",
          };
        case "toggle":
          return { reply: "Listo, cambié la reproducción.", mood: "idle", emoji: "⏯" };
        case "next":
          return {
            reply: trackTitle ? `Siguiente pista: "${trackTitle}".` : "Vamos con la siguiente.",
            mood: "hype",
            emoji: "⏭",
          };
        case "prev":
          return {
            reply: trackTitle ? `Volvemos a "${trackTitle}".` : "Volvemos a la pista anterior.",
            mood: "idle",
            emoji: "⏮",
          };
        case "replay":
          return {
            reply: trackTitle ? `Otra vez desde el principio: "${trackTitle}".` : "Reiniciando la canción.",
            mood: "hype",
            emoji: "🔁",
          };
        case "favorite":
          return {
            reply: trackTitle ? `Guardé "${trackTitle}" en tus favoritos.` : "Guardada en tus favoritos.",
            mood: "hype",
            emoji: "★",
          };
        case "shuffle":
          return {
            reply: result?.enabled ? "Modo aleatorio activado." : "Modo aleatorio desactivado.",
            mood: "dj",
            emoji: "🔀",
          };
        case "repeat": {
          const modeLabel = result?.mode === "one"
            ? "repetir esta pista"
            : result?.mode === "all"
              ? "repetir toda la cola"
              : "repetición desactivada";
          return { reply: `Modo de repetición: ${modeLabel}.`, mood: "idle", emoji: "🔁" };
        }
        case "autoplay":
          return {
            reply: result?.enabled ? "Reproducción automática activada." : "Reproducción automática desactivada.",
            mood: "idle",
            emoji: "▶",
          };
        case "seek": {
          const d = Number(result?.deltaSecs ?? args.deltaSecs ?? 0);
          return {
            reply: d >= 0 ? `Adelanto ${Math.abs(d)} segundos.` : `Retrocedo ${Math.abs(d)} segundos.`,
            mood: "idle",
            emoji: d >= 0 ? "⏩" : "⏪",
          };
        }
        default:
          return { reply: "Hecho.", mood: "idle", emoji: "♪" };
      }
    }
    case "volume":
      if (args.mute === true) {
        return { reply: "Audio en silencio.", mood: "sleep", emoji: "🔇" };
      }
      if (args.mute === false) {
        return { reply: "Sonido de vuelta.", mood: "hype", emoji: "🔊" };
      }
      if (typeof args.level === "number") {
        return { reply: `Volumen ajustado al ${args.level}%.`, mood: "idle", emoji: "🔊" };
      }
      if (typeof args.delta === "number") {
        return args.delta >= 0
          ? { reply: `Subo el volumen ${args.delta}%.`, mood: "hype", emoji: "🔊" }
          : { reply: `Bajo el volumen ${Math.abs(args.delta)}%.`, mood: "chill", emoji: "🔉" };
      }
      return { reply: "Volumen actualizado.", mood: "idle", emoji: "🔊" };
    case "sleep_timer": {
      const minutes = result?.minutes ?? args.minutes ?? 0;
      if (minutes <= 0) {
        return { reply: "Temporizador cancelado. La música sigue.", mood: "idle", emoji: "⏰" };
      }
      return {
        reply: `Perfecto, pauso la música en ${minutes} ${minutes === 1 ? "minuto" : "minutos"}.`,
        mood: "sleep",
        emoji: "🌙",
      };
    }
    case "eq_preset": {
      const preset = result?.preset || args.preset || "flat";
      return preset === "off"
        ? { reply: "Ecualizador desactivado.", mood: "idle", emoji: "🎚" }
        : { reply: `Ecualizador en modo ${preset.replace(/_/g, " ")}.`, mood: "hype", emoji: "🎚" };
    }
    case "offline_mode": {
      const enabled = result?.enabled ?? args.enabled;
      return enabled === false
        ? { reply: "Volvemos al modo online.", mood: "hype", emoji: "🌐" }
        : { reply: "Modo offline activado. Solo lo descargado.", mood: "focus", emoji: "📴" };
    }
    case "open_party":
      return { reply: "Abriendo Party para escuchar juntos.", mood: "party", emoji: "🎉" };
    case "theme": {
      const mode = result?.mode || args.mode || "toggle";
      if (mode === "light") return { reply: "Tema claro activado.", mood: "idle", emoji: "☀" };
      if (mode === "dark") return { reply: "Tema oscuro activado.", mood: "chill", emoji: "☾" };
      return { reply: "Tema actualizado.", mood: "idle", emoji: "◑" };
    }
    case "personality_preset": {
      const preset = result?.preset || args.preset || "auto";
      const map = {
        auto: { reply: "Modo automático listo. Me adapto a tu ritmo.", mood: "idle", emoji: "✦" },
        dj: { reply: "Micrófono encendido. Ahora mando en cabina como tu DJ.", mood: "hype", emoji: "🎙" },
        chill: { reply: "Bajamos revoluciones. Modo chill activado.", mood: "chill", emoji: "🌙" },
        playful: { reply: "¡Vamos allá! Prometo ponerle más chispa.", mood: "party", emoji: "✨" },
        focus: { reply: "Modo focus. Respuestas cortas y cero ruido.", mood: "focus", emoji: "🎯" },
      };
      return map[preset] || map.auto;
    }
    case "play_playlist":
      return {
        reply: playlistName
          ? (count !== null
            ? `Pongo tu playlist "${playlistName}" (${count} pistas).`
            : `Pongo tu playlist "${playlistName}".`)
          : "Pongo tu playlist.",
        mood: "hype",
        emoji: "🎶",
      };
    case "play_library": {
      const name = trackTitle || parsed?.matchedName || args.title || "tu pista";
      return { reply: `Suena "${name}" desde tu biblioteca.`, mood: "hype", emoji: "♪" };
    }
    case "now_playing": {
      const cur = result?.track || context?.currentTrack || context?.track || null;
      const title = cur?.title || "";
      const artist = cur?.channel || cur?.artist || "";
      if (!title) {
        return { reply: "No está sonando nada ahora mismo. Pídeme una canción o tu radio local.", mood: "idle", emoji: "🎵" };
      }
      const preset = context?.personalityPreset || "auto";
      if (preset === "focus") {
        return { reply: artist ? `${title} — ${artist}.` : `${title}.`, mood: "focus", emoji: "🎯" };
      }
      return {
        reply: artist ? `Ahora suena "${title}" de ${artist}.` : `Ahora suena "${title}".`,
        mood: preset === "dj" ? "dj" : "idle",
        emoji: "🎵",
      };
    }
    case "greeting": {
      const preset = context?.personalityPreset || "auto";
      const hour = Number.isFinite(context?.hourOfDay) ? context.hourOfDay : 12;
      const timeWord = hour >= 5 && hour < 12 ? "Buenos días" : hour >= 12 && hour < 19 ? "Buenas tardes" : "Buenas noches";
      if (preset === "dj") {
        return { reply: `¡${timeWord}! Aquí en cabina y lista. ¿Qué ponemos hoy?`, mood: "dj", emoji: "🎙" };
      }
      if (preset === "chill") {
        return { reply: `${timeWord}. Todo tranquilo por aquí, ¿te pongo algo suave?`, mood: "chill", emoji: "🌙" };
      }
      if (preset === "playful") {
        return { reply: `¡Hola! Todo bien por aquí ✨ ¿Listos para la próxima canción?`, mood: "hype", emoji: "✨" };
      }
      if (preset === "focus") {
        return { reply: "Listo. Dime qué necesitas.", mood: "focus", emoji: "🎯" };
      }
      return { reply: `¡Hola! Todo bien por aquí. ¿Qué te apetece escuchar?`, mood: "idle", emoji: "♪" };
    }
    case "thanks": {
      const preset = context?.personalityPreset || "auto";
      if (preset === "focus") return { reply: "De nada.", mood: "focus", emoji: "🎯" };
      if (preset === "dj") return { reply: "¡Para eso estoy en cabina! Cuando quieras seguimos.", mood: "dj", emoji: "🎙" };
      return { reply: "¡Con gusto! Aquí estoy para la siguiente.", mood: "hype", emoji: "✨" };
    }
    case "queue_info": {
      const upcoming = Array.isArray(result?.upcoming) ? result.upcoming : [];
      if (!upcoming.length) {
        return { reply: "No hay más pistas en la cola después de la actual.", mood: "idle", emoji: "📋" };
      }
      const names = upcoming.slice(0, 4).map((it, i) => `${i + 1}. ${it.title || "Sin título"}`).join(" · ");
      const extra = Number(result?.totalRemaining) > 4 ? ` (+${result.totalRemaining - 4})` : "";
      return { reply: `Próximas en la cola: ${names}${extra}.`, mood: "dj", emoji: "📋" };
    }
    case "avatar_toggle": {
      if (args.clear) {
        return { reply: "Listo, quité las capas y poses persistentes del avatar.", mood: "idle", emoji: "✨" };
      }
      const lbl = result?.label || result?.matched || args.name || "esa capa";
      return result?.active
        ? { reply: `¡Hecho! Activé «${lbl}» en el avatar.`, mood: "hype", emoji: "✨" }
        : { reply: `Listo, desactivé «${lbl}» del avatar.`, mood: "idle", emoji: "👌" };
    }
    case "help":
      return {
        reply: "Puedo poner música, openings y DJ, buscar vídeos por canal o fecha, armar playlists, controlar la cola (aleatorio, repetir, adelantar, qué sigue), ajustar volumen o temporizador, y animar el avatar con gestos y expresiones. Prueba «Guíñame un ojo» o «¿Qué sigue en la cola?».",
        mood: "dj",
        emoji: "💡",
      };
    case "vibe_play": {
      if (result?.playlistName) {
        return {
          reply: count !== null
            ? `Pongo tu playlist "${result.playlistName}" (${count} pistas) para el ambiente.`
            : `Pongo tu playlist "${result.playlistName}" para el ambiente.`,
          mood: args.vibe === "chill" || args.vibe === "sleep" ? "chill" : "hype",
          emoji: "🎶",
        };
      }
      const mood = args.vibe === "chill" || args.vibe === "sleep" || args.vibe === "sad" || args.vibe === "lofi"
        ? "chill"
        : args.vibe === "study"
          ? "focus"
          : "hype";
      return {
        reply: result?.track?.title
          ? `Armé el ambiente con "${result.track.title}".`
          : `Busco algo ideal para ese momento.`,
        mood,
        emoji: mood === "chill" ? "🌙" : mood === "focus" ? "🎯" : "✨",
      };
    }
    case "reject_and_retry": {
      if (result?.track?.title) {
        const artist = result.track.channel || result.track.artist || "";
        return {
          reply: artist ? `Cambio a "${result.track.title}" de ${artist}.` : `Cambio a "${result.track.title}".`,
          mood: "hype",
          emoji: "🔄",
        };
      }
      return {
        reply: result?.query
          ? `No encontré otra versión distinta para "${result.query}".`
          : "No tengo otra versión disponible ahora mismo.",
        mood: "confused",
        emoji: "🤔",
      };
    }
    case "select_candidate": {
      if (result?.track?.title) {
        const artist = result.track.channel || result.track.artist || "";
        return {
          reply: artist ? `Listo, pongo "${result.track.title}" de ${artist}.` : `Listo, pongo "${result.track.title}".`,
          mood: "hype",
          emoji: "🎶",
        };
      }
      return {
        reply: "No encontré esa opción en la búsqueda reciente.",
        mood: "confused",
        emoji: "🤔",
      };
    }
    case "search_video":
      if (result?.clarification) return { reply: result.clarification, mood: "confused", emoji: "🤔" };
      if (result?.noRelevantResults) {
        return {
          reply: args.query
            ? `No encontré videos relevantes sobre "${args.query}" ahora mismo. Prueba con otro nombre o canal.`
            : "No encontré videos relevantes para lo que pediste.",
          mood: "confused",
          emoji: "🤔",
        };
      }
      if (result?.presentCards || (!result?.played && Array.isArray(result?.candidates) && result.candidates.length > 0)) {
        const label = result?.searchQuery || args.query || "";
        return {
          reply: label
            ? `Encontré estos resultados para "${label}". Elige el que quieras ver:`
            : "Encontré estos resultados según lo que me dijiste. Elige el que quieras ver:",
          mood: "hype",
          emoji: "📺",
        };
      }
      if (result?.track?.title) {
        return { reply: `Abro "${result.track.title}".`, mood: "hype", emoji: "🎬" };
      }
      return {
        reply: args.query ? `Busco videos de "${args.query}".` : "Abro la búsqueda de videos.",
        mood: "loading",
        emoji: "🎬",
      };
    case "search_music":
      if (result?.track?.title) {
        const artist = result.track.channel || result.track.artist || "";
        return {
          reply: artist ? `Pongo "${result.track.title}" de ${artist}.` : `Pongo "${result.track.title}".`,
          mood: "hype",
          emoji: "🎶",
        };
      }
      return {
        reply: args.query ? `Busco "${args.query}" para ponerlo ahora.` : "Abro la búsqueda de música.",
        mood: "loading",
        emoji: "🔎",
      };
    default:
      return {
        reply: "No te entendí del todo. Prueba con 'solo audio', 'radio local' o 'pon' y una canción.",
        mood: "confused",
        emoji: "🤔",
      };
  }
}
