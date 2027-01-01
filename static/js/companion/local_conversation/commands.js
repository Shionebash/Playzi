import { social } from "./social.js";

// Each alias is matched as a whole utterance, never inside a title or a negation.
const commands = {
  later: "ver más tarde|guardar para después|guárdalo para más tarde|guarda este vídeo para después|añade a ver más tarde",
  channel: "ver canal|abre el canal actual|abre el canal del vídeo|ver el canal de este vídeo",
  next: "otra|otra canción|siguiente|pasa de canción|cámbiala|pasa a la siguiente|sáltala|siguiente pista|pon la siguiente|salta esta canción",
  prev: "la anterior|vuelve a la anterior|canción anterior|pista anterior|pon la anterior|atrás una canción",
  pause: "pausa|pausa la música|para la música|pon pausa|pausa el vídeo|pausa la canción|haz una pausa",
  play: "dale play|continúa|sigue reproduciendo|reanuda|reanuda la música|continúa la reproducción|quita la pausa",
  replay: "repite esta|repite la canción|otra vez la misma|desde el principio|empieza de nuevo|vuelve a ponerla|repite esta pista",
  favorite: "guarda esta|me encanta|agrégala a mis favoritas|guarda esta canción|añade a favoritos|guárdala en favoritos|añádela a favoritos|guarda en favoritos",
  quiet: "más bajito|está muy fuerte|bájale un poco|baja el volumen|menos volumen|bájale|más bajo|bájalo un poco",
  louder: "sube el volumen|más alto|más volumen|súbele|súbelo un poco|súbele un poco",
  mute: "silencia|quita el sonido|silencia el audio|silencia la música|sin sonido",
  unmute: "activa el sonido|devuelve el sonido|quita el silencio|con sonido|activa el audio",
  timer: "apágate en media hora|voy a dormir en 30 minutos|temporizador de 30 minutos|para en media hora|apaga la música en media hora|para en 30 minutos",
  stopTimer: "quita el temporizador|cancela el temporizador|anula el temporizador|cancelar temporizador",
  audio: "solo audio|quita el vídeo|oculta el vídeo|modo audio|deja solo el audio|solo sonido",
  video: "ver vídeo|muestra el vídeo|vuelve al vídeo|modo vídeo|quiero ver el vídeo",
  radio: "pon música|pon la radio local|radio local|pon algo de música|algo de lo mío|pon mi música|pon algo de lo mío",
  rediscover: "sorpréndeme|pon algo diferente|rescata una canción|redescubrir|pon mi redescubrimiento|pon algo olvidado",
  similar: "más como esta|pon algo parecido|mix de esta canción|radio de esta canción|otra del mismo estilo|algo similar",
  favorites: "mis favoritos|pon mis favoritos|pon mis favoritas|reproduce favoritos|pon mi lista de favoritos",
  queue: "qué sigue|qué viene después|ver cola|qué hay en la cola|cuál es la siguiente",
  info: "qué suena|qué estoy escuchando|qué estoy viendo|quién canta|qué canción es|qué está sonando|información de la pista|quién lo subió|quién subió esto|quién subió este vídeo|de qué canal es|de quién es este vídeo",
  resume: "continúa el vídeo pendiente|retoma el vídeo pendiente|sigue donde lo dejamos|volvamos a lo de antes|reanuda el vídeo pendiente",
  routine: "pon mi lista habitual|pon mi playlist habitual|pon la lista de siempre|mi lista de siempre|pon una de mis playlists|ponme una de mis playlists|pon una playlist que suelo escuchar|pon una de las playlists que más escucho|recomiéndame una playlist|pon uno de mis mixes|pon un mix que suelo escuchar|recomiéndame un mix|pon una de mis listas|ponme uno de mis mixes|ponme una playlist habitual",
  advance: "adelanta diez segundos|avanza diez segundos|adelanta 10 segundos|avanza 10 segundos",
  back: "retrocede diez segundos|retrocede 10 segundos|vuelve diez segundos|atrás 10 segundos",
};
const actions = {
  quiet: ["volume",{delta:-10}], louder: ["volume",{delta:10}],
  mute: ["volume",{mute:true}], unmute: ["volume",{mute:false}],
  timer: ["sleep_timer",{minutes:30}], stopTimer: ["sleep_timer",{minutes:0}],
  audio: ["audio_only"], video: ["watch_video"], radio: ["local_radio"],
  rediscover: ["rediscovery"], similar: ["track_radio"],
  favorites: ["play_playlist",{name:"Favoritos"}], queue: ["queue_info"], info: ["now_playing"],
  advance: ["playback_control",{action:"seek",deltaSecs:10}],
  back: ["playback_control",{action:"seek",deltaSecs:-10}],
};
export function normalize(text) {
  return String(text || "").toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g,"")
    .replace(/[¿?¡!.,;:…]/g," ").replace(/\s+/g," ").trim();
}
const aliases = new Map();
for (const [key, phrases] of Object.entries({...commands, ...Object.fromEntries(
  Object.entries(social).map(([key, [words]]) => [key, words])
)})) {
  for (const text of phrases.split("|")) if (text) aliases.set(normalize(text), key);
}

export const prompts = Object.fromEntries([...aliases].map(([text,key])=>[key,text]));
for (const [key, phrases] of Object.entries(commands)) prompts[key] = phrases.split("|")[0];
Object.assign(prompts, { next:"Siguiente pista", favorite:"Guárdala en favoritos", timer:"Temporizador de 30 minutos",
  memory:"¿Qué sabes de mí?", stars:"Pon cara de fascinación", poker:"Cara de póker", sadFace:"Pon cara triste",
  resume:"Continúa el vídeo pendiente", routine:"Pon mi lista habitual", cancel:"Ahora no",
  blush:"Sonrójate", joke:"Cuéntame un chiste", dance:"Baila", faces:"¿Qué emociones tienes?", help:"Ayuda" });
export function matchLocal(text) {
  const norm = normalize(text);
  const direct = norm.replace(/^(?:oye |por favor |porfa |puedes |podrias |me puedes |me podrias )/,"");
  const bare = direct.replace(/ (?:por favor|porfa|gracias)$/,"");
  const key = aliases.get(norm) || aliases.get(direct) || aliases.get(bare);
  if (!key) return null;
  const [intent, args] = social[key] || ["resume","routine","later","channel"].includes(key)
    ? ["local_dialogue", {key}] : actions[key] || ["playback_control", {action:key}];
  return {intent, args:{...args}, confidence:1, localKey:key};
}

const labels = {
  later:"Ver más tarde", channel:"Ver canal",
  favorites:"Mis favoritos", radio:"Radio local", rediscover:"Redescubrir", resume:"Continuar vídeo",
  routine:"Lista habitual", next:"Siguiente", pause:"Pausa", replay:"Repetir", quiet:"Bajar volumen",
  timer:"Pausar en 30 min", cancel:"Ahora no", similar:"Más como esta", info:"Información",
  video:"Ver vídeo", audio:"Solo audio", favorite:"Guardar en favoritos", queue:"Ver cola",
  help:"Comandos", faces:"Emociones", memory:"Mis gustos", joke:"Un chiste", dance:"Baila",
  blush:"Sonrojo", poker:"Cara de póker", stars:"Fascinación", sadFace:"Nostalgia",
};
const needsTrack = new Set(["next","pause","replay","quiet","similar","info","video","audio","favorite","later"]);
export function localChips(ctx, facts = {}, suggested = []) {
  const defaults = !ctx.hasCurrentTrack ? ["favorites","radio","rediscover","help"]
    : ctx.audioOnly ? ["favorite","similar","replay","info","queue"]
    : ["audio","later","channel","timer","info","queue"];
  const ids = [...suggested];
  if (!ctx.hasCurrentTrack || ctx.showHabits) {
    if (facts.pending) ids.push("resume");
    if (facts.routine) ids.push("routine");
  }
  ids.push(...defaults);
  const chips = ctx.hasRecentSearchAlternatives
    ? [{id:"reject_and_retry",intent:"reject_and_retry",label:"Otra versión",text:"Esa no es, pon otra"}] : [];
  for (const id of new Set(ids)) {
    if (chips.length >= 4) break;
    if (needsTrack.has(id) && !ctx.hasCurrentTrack) continue;
    if (id === "favorites" && !ctx.playlists?.some(p=>normalize(p.name)==="favoritos")) continue;
    if (id === "similar" && (!ctx.audioOnly || ctx.track?.isLocal)) continue;
    if (id === "channel" && !ctx.track?.channelId && !ctx.track?.channelUrl) continue;
    // The hub and floating window both transport text, but not action arguments.
    chips.push({id, label:labels[id], text:prompts[id], intent:""});
  }
  return chips;
}
