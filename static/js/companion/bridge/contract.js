/**
 * Shared mood, gesture, and cadence contract for the Companion Performance Bridge.
 * Pure ESM, zero DOM dependencies.
 */

export const CANONICAL_MOODS = Object.freeze([
  "dj",
  "hype",
  "chill",
  "party",
  "focus",
  "sleep",
  "loading",
  "confused",
  "idle",
]);

export const CANONICAL_GESTURES = Object.freeze([
  "hype",
  "pet",
  "tap",
  "sleep",
  "nod",
  "wink",
  "shy",
  "thinking",
  "surprised",
  "none",
]);

export const CANONICAL_COMPLEX_EMOTIONS = Object.freeze([
  "awkward",
  "scared",
  "flustered",
  "nervous_hype",
  "deadpan",
  "starstruck",
  "melancholic",
  "smug",
]);

const COMPLEX_EMOTION_SYNONYM_MAP = Object.freeze({
  awkward: "awkward",
  apuro: "awkward",
  sin_palabras: "awkward",
  incomodo: "awkward",
  incomoda: "awkward",
  speechless: "awkward",
  cringe: "awkward",
  uncomfortable: "awkward",
  scared: "scared",
  miedo: "scared",
  susto: "scared",
  asustada: "scared",
  asustado: "scared",
  fear: "scared",
  spooked: "scared",
  terrified: "scared",
  flustered: "flustered",
  avergonzada: "flustered",
  avergonzado: "flustered",
  nerviosa: "flustered",
  nervioso: "flustered",
  embarrassed: "flustered",
  nervous_hype: "nervous_hype",
  nervous_excited: "nervous_hype",
  emocion_nerviosa: "nervous_hype",
  nervios_emocion: "nervous_hype",
  deadpan: "deadpan",
  poker: "deadpan",
  cara_de_poker: "deadpan",
  unimpressed: "deadpan",
  en_serio: "deadpan",
  atonita: "deadpan",
  atonito: "deadpan",
  bruh: "deadpan",
  starstruck: "starstruck",
  fascinada: "starstruck",
  fascinado: "starstruck",
  maravillada: "starstruck",
  amazed: "starstruck",
  awe: "starstruck",
  melancholic: "melancholic",
  nostalgica: "melancholic",
  nostalgico: "melancholic",
  conmovida: "melancholic",
  conmovido: "melancholic",
  melancolica: "melancholic",
  melancolico: "melancholic",
  sad: "melancholic",
  touched: "melancholic",
  smug: "smug",
  picara: "smug",
  picaro: "smug",
  confiada: "smug",
  confiado: "smug",
  confident: "smug",
  mischievous: "smug",
});

export function normalizeComplexEmotion(raw) {
  if (raw === null || raw === undefined) return null;
  const key = String(raw)
    .normalize("NFD")
    .replace(/\p{M}/gu, "")
    .trim()
    .toLowerCase()
    .replace(/[\s-]+/g, "_");
  if (!key || key === "none" || key === "null" || key === "neutral") return null;
  return Object.prototype.hasOwnProperty.call(COMPLEX_EMOTION_SYNONYM_MAP, key)
    ? COMPLEX_EMOTION_SYNONYM_MAP[key]
    : null;
}

const MOOD_SYNONYM_MAP = Object.freeze({
  // Canonical
  dj: "dj",
  hype: "hype",
  chill: "chill",
  party: "party",
  focus: "focus",
  sleep: "sleep",
  loading: "loading",
  confused: "confused",
  idle: "idle",
  // hype synonyms
  happy: "hype",
  feliz: "hype",
  alegre: "hype",
  excited: "hype",
  emocionado: "hype",
  emocionada: "hype",
  love: "hype",
  amor: "hype",
  cheerful: "hype",
  energetic: "hype",
  animado: "hype",
  animada: "hype",
  upbeat: "hype",
  // chill synonyms
  calm: "chill",
  tranquilo: "chill",
  tranquila: "chill",
  relaxed: "chill",
  relajado: "chill",
  relajada: "chill",
  soft: "chill",
  suave: "chill",
  cozy: "chill",
  sad: "chill",
  triste: "chill",
  mellow: "chill",
  peaceful: "chill",
  // focus synonyms
  focused: "focus",
  concentrado: "focus",
  concentrada: "focus",
  study: "focus",
  estudiar: "focus",
  work: "focus",
  trabajo: "focus",
  serious: "focus",
  serio: "focus",
  seria: "focus",
  // sleep synonyms
  sleepy: "sleep",
  tired: "sleep",
  cansado: "sleep",
  cansada: "sleep",
  drowsy: "sleep",
  noche: "sleep",
  night: "sleep",
  yawn: "sleep",
  rest: "sleep",
  descanso: "sleep",
  dormir: "sleep",
  // confused synonyms
  thinking: "confused",
  pensativo: "confused",
  pensativa: "confused",
  unsure: "confused",
  curious: "confused",
  curioso: "confused",
  curiosa: "confused",
  duda: "confused",
  doubt: "confused",
  wonder: "confused",
  confundido: "confused",
  confundida: "confused",
  // idle synonyms
  neutral: "idle",
  normal: "idle",
  default: "idle",
  ok: "idle",
  fine: "idle",
  // dj synonyms
  groovy: "dj",
  host: "dj",
  radio: "dj",
  booth: "dj",
  cabina: "dj",
  // party synonyms
  festive: "party",
  fiesta: "party",
  celebrate: "party",
  rave: "party",
  // loading synonyms
  searching: "loading",
  buscando: "loading",
  waiting: "loading",
  sintonizando: "loading",
});

const GESTURE_SYNONYM_MAP = Object.freeze({
  // Canonical
  hype: "hype",
  pet: "pet",
  tap: "tap",
  sleep: "sleep",
  nod: "nod",
  wink: "wink",
  shy: "shy",
  thinking: "thinking",
  surprised: "surprised",
  none: "none",
  // tap synonyms
  wave: "tap",
  saludo: "tap",
  saludar: "tap",
  greet: "tap",
  hi: "tap",
  hello: "tap",
  poke: "tap",
  click: "tap",
  touch: "tap",
  // nod synonyms
  agree: "nod",
  asentir: "nod",
  yes: "nod",
  si: "nod",
  ok: "nod",
  confirm: "nod",
  affirm: "nod",
  head_nod: "nod",
  // shy synonyms
  blush: "shy",
  sonrojo: "shy",
  sonrojarse: "shy",
  embarrassed: "shy",
  timido: "shy",
  timida: "shy",
  cute: "shy",
  terete: "shy",
  // pet synonyms
  pat: "pet",
  headpat: "pet",
  caricia: "pet",
  acariciar: "pet",
  cuddle: "pet",
  rub: "pet",
  // hype synonyms
  cheer: "hype",
  jump: "hype",
  dance: "hype",
  celebrate: "hype",
  animado: "hype",
  animada: "hype",
  excited: "hype",
  baila: "hype",
  bailar: "hype",
  // thinking synonyms
  think: "thinking",
  wonder: "thinking",
  ponder: "thinking",
  pensar: "thinking",
  pensando: "thinking",
  curious: "thinking",
  duda: "thinking",
  // surprised synonyms
  wow: "surprised",
  shock: "surprised",
  gasp: "surprised",
  sorpresa: "surprised",
  sorprendido: "surprised",
  sorprendida: "surprised",
  omg: "surprised",
  // sleep synonyms
  yawn: "sleep",
  rest: "sleep",
  dormir: "sleep",
  sueno: "sleep",
  sleepy: "sleep",
  tired: "sleep",
  // wink synonyms
  guino: "wink",
  blink_one: "wink",
  // none synonyms
  null: "none",
  ninguno: "none",
  nada: "none",
});

function foldToken(raw) {
  if (typeof raw !== "string") return "";
  return raw
    .trim()
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[-\s]+/g, "_");
}

function foldFreeText(raw) {
  return String(raw ?? "")
    .trim()
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "");
}

function resolveMood(raw) {
  if (typeof raw !== "string") return null;
  const trimmed = raw.trim().toLowerCase();
  if (!trimmed) return null;
  return MOOD_SYNONYM_MAP[trimmed] ?? MOOD_SYNONYM_MAP[foldToken(trimmed)] ?? null;
}

function resolveGesture(raw) {
  if (typeof raw !== "string") return null;
  const trimmed = raw.trim().toLowerCase();
  if (!trimmed) return null;
  return GESTURE_SYNONYM_MAP[trimmed] ?? GESTURE_SYNONYM_MAP[foldToken(trimmed)] ?? null;
}

function extractActionKey(action) {
  if (!action) return "";
  if (typeof action === "string") return action.trim().toLowerCase();
  if (typeof action === "object") {
    const key = action.type ?? action.name ?? action.action ?? action.kind ?? "";
    return typeof key === "string" ? key.trim().toLowerCase() : "";
  }
  return "";
}

function hasExecutedAction(action) {
  if (action == null || action === false || action === "") return false;
  if (typeof action === "object") return Object.keys(action).length > 0;
  return true;
}

/**
 * Normalize an arbitrary mood label into a canonical mood.
 */
export function normalizeMood(raw, fallback = "idle") {
  return resolveMood(raw) ?? fallback;
}

/**
 * Normalize an arbitrary gesture label into a canonical gesture.
 */
export function normalizeGesture(raw, fallback = "none") {
  return resolveGesture(raw) ?? fallback;
}

/**
 * Resolve mood from explicit input or infer it deterministically from turn context.
 */
export function inferMoodFromContext({ mood, text = "", emoji = "", action = null, ok = true } = {}) {
  const explicit = resolveMood(mood);
  if (explicit && explicit !== "idle") {
    return { mood: explicit, inferred: false };
  }

  if (ok === false) {
    return { mood: "confused", inferred: true };
  }

  const actionKey = extractActionKey(action);
  if (actionKey) {
    if (/(sleep_timer|sleep|nap|bedtime)/.test(actionKey)) return { mood: "sleep", inferred: true };
    if (/(open_party|party|rave|join_party)/.test(actionKey)) return { mood: "party", inferred: true };
    if (/(eq_preset|equalizer|eq|radio|crossfade|dj|booth|mix)/.test(actionKey)) return { mood: "dj", inferred: true };
    if (/(search|lookup|loading|find_track|sintoniz)/.test(actionKey)) return { mood: "loading", inferred: true };
    if (/(focus|study|pomodoro)/.test(actionKey)) return { mood: "focus", inferred: true };
    if (/(chill|ambient|lofi)/.test(actionKey)) return { mood: "chill", inferred: true };
  }

  const emojiText = `${String(emoji ?? "")} ${String(text ?? "")}`;
  if (/[\u{1F634}\u{1F4A4}\u{1F319}\u{1F971}\u{1F62A}]/u.test(emojiText)) {
    return { mood: "sleep", inferred: true };
  }
  if (/[\u{1F389}\u{1F973}\u{1F38A}\u{1FAA9}]/u.test(emojiText)) {
    return { mood: "party", inferred: true };
  }
  if (/[\u{1F914}\u2753\u2754\u{1F615}\u{1F635}\u{1F937}]/u.test(emojiText)) {
    return { mood: "confused", inferred: true };
  }
  if (/[\u2728\u{1F525}\u{1F3B6}\u26A1\u{1F483}\u{1F57A}]/u.test(emojiText)) {
    return { mood: "hype", inferred: true };
  }
  if (/[\u{1F3AF}\u{1F4DA}\u{1F9E0}]/u.test(emojiText)) {
    return { mood: "focus", inferred: true };
  }
  if (/[\u{1F3A7}\u{1F39B}\u{1F39A}\u{1F4FB}\u{1F4BF}]/u.test(emojiText)) {
    return { mood: "dj", inferred: true };
  }

  const folded = foldFreeText(text);
  if (folded) {
    if (/\b(buenas noches|good night|dormir|sueno|cansad|sleepy|tired|descans|sleep timer)\b/.test(folded)) {
      return { mood: "sleep", inferred: true };
    }
    if (/\b(fiesta|party|rave|celebremos|celebrate|a bailar)\b/.test(folded)) {
      return { mood: "party", inferred: true };
    }
    if (/\b(estudiar|study|concentr|focus|trabajo|deep work|pomodoro)\b/.test(folded)) {
      return { mood: "focus", inferred: true };
    }
    if (/\b(ecualizador|equalizer|dj|cabina|radio|mix|temazo)\b/.test(folded)) {
      return { mood: "dj", inferred: true };
    }
    if (/\b(buscando|searching|cargando|loading|sintonizando)\b/.test(folded)) {
      return { mood: "loading", inferred: true };
    }
    if (/\b(no encontre|no pude|error|fallo|no entiendo|confundid|no estoy segur|duda)\b/.test(folded)) {
      return { mood: "confused", inferred: true };
    }
    if (/\b(tranquil|relaj|calm|chill|suave|lofi|peaceful|cozy)\b/.test(folded)) {
      return { mood: "chill", inferred: true };
    }
    if (/\b(genial|increible|brutal|awesome|amazing|emocion|animad|hype|feliz|alegre|woohoo)\b/.test(folded)) {
      return { mood: "hype", inferred: true };
    }
  }

  return { mood: "idle", inferred: false };
}

/**
 * Resolve gesture from explicit input or infer it deterministically from turn context.
 */
export function inferGestureFromContext({ gesture, mood = "idle", text = "", emoji = "", action = null, ok = true } = {}) {
  const explicit = resolveGesture(gesture);
  if (explicit !== null) {
    return { gesture: explicit, inferred: false };
  }

  const cleanText = String(text ?? "").trim();
  const cleanEmoji = String(emoji ?? "").trim();
  const combinedRaw = `${cleanEmoji} ${cleanText}`;
  const folded = foldFreeText(cleanText);
  const normMood = normalizeMood(mood, "idle");

  if (ok === false || normMood === "confused" || /[?¿]/.test(cleanText)) {
    return { gesture: "thinking", inferred: true };
  }

  if (/[\u{1F632}\u{1F62E}\u{1F92F}]/u.test(combinedRaw) || /\b(wow|omg|no puede ser|sorprend)/.test(folded)) {
    return { gesture: "surprised", inferred: true };
  }

  if (/[\u{1F495}]/u.test(combinedRaw) || /\b(carino|headpat|pat|acarici)/.test(folded)) {
    return { gesture: "pet", inferred: true };
  }
  if (/[\u2764\u{1F633}\u{1F60A}]/u.test(combinedRaw) || /\b(gracias|linda|cute|bonit)/.test(folded)) {
    return { gesture: "shy", inferred: true };
  }

  if (/\b(hola|hey|bienvenid|que tal)\b/.test(folded)) {
    return { gesture: "wink", inferred: true };
  }
  if (/\b(buenas|hi|hello)\b/.test(folded)) {
    return { gesture: "tap", inferred: true };
  }

  if (hasExecutedAction(action)) {
    return { gesture: "nod", inferred: true };
  }

  if (normMood === "party" || normMood === "hype") {
    return { gesture: "hype", inferred: true };
  }

  if (normMood === "sleep") {
    return { gesture: "sleep", inferred: true };
  }

  return { gesture: cleanText ? "tap" : "none", inferred: true };
}

/**
 * Estimate silent mouth-flap speak cadence duration in milliseconds.
 */
export function estimateSpeakCadenceMs(text, { voiceActive = false } = {}) {
  if (voiceActive) return 0;
  const cleanLen = String(text ?? "").trim().length;
  if (cleanLen === 0) return 0;
  return Math.max(850, Math.min(2200, Math.round(700 + cleanLen * 22)));
}
