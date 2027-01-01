import { social } from "./social.js";
import { followUps, responses } from "./responses.js";
import { localChips, normalize } from "./commands.js";

const reactions = {
  wave:["idle","pet","👋"], warm:["chill","nod","✨"], joy:["hype","pet","😊"],
  dance:["party","hype","🎵"], calm:["chill","nod","🎧"], focus:["focus","none","♪"],
  thinking:["focus","thinking","💭"], sleep:["sleep","sleep","🌙"],
  awkward:["confused","thinking","😅"], scared:["confused","surprised","😮"],
  flustered:["chill","shy","☺️"], nervous_hype:["hype","hype","🎶"],
  deadpan:["focus","none","😐"], starstruck:["hype","surprised","✨"],
  melancholic:["chill","none","💧"], smug:["dj","wink","😉"],
};
const complex = new Set(["awkward","scared","flustered","nervous_hype","deadpan","starstruck","melancholic","smug"]);
const explicit = new Set(["dance","wink","nod","blush","poker","sadFace","scaredFace","awkwardFace","stars","nervous","smug","sleepFace","think","smile"]);
const clean = value => String(value ?? "").replace(/\s+/g," ").trim().slice(0,140);

export function localFacts(settings, habits) {
  const enabled = habits?.settings?.learningEnabled === true;
  const profile = enabled ? habits.profile : null;
  const brief = enabled ? habits.habitBrief : null;
  const style = enabled && habits.settings.styleAdaptationEnabled && habits.interactionStyle?.messagesAnalyzed >= 3
    ? habits.interactionStyle : null;
  const notes = settings?.memoryEnabled && Array.isArray(settings.memoryNotes)
    ? settings.memoryNotes.map(clean).filter(Boolean).slice(0,2) : [];
  const pending = profile?.unfinishedVideos?.find(video => video.url && video.positionSecs > 0);
  const topPlaylists = Array.isArray(profile?.topPlaylists)
    ? profile.topPlaylists.map(p => clean(p?.name)).filter(Boolean)
    : [];
  const routine = clean(profile?.currentSlotHabit?.topPlaylist) || topPlaylists[0] || "";
  const topics = brief?.topTopics?.slice(0,3).map(clean).join(", ");
  const channels = brief?.topChannels?.slice(0,2).map(clean).join(", ");
  const extraPlaylists = topPlaylists.filter(name => !routine || name.toLowerCase() !== routine.toLowerCase()).slice(0,3);
  const summary = [
    routine && "A esta hora sueles poner «" + routine + "».",
    extraPlaylists.length
      ? "Playlists o mixes frecuentes: " + [routine, ...extraPlaylists].filter(Boolean).slice(0,3).join(", ") + "."
      : (!routine && topPlaylists.length ? "Playlists o mixes frecuentes: " + topPlaylists.slice(0,3).join(", ") + "." : ""),
    topics && "Temas frecuentes en tu historial: " + topics + ".",
    channels && "Canales frecuentes: " + channels + ".",
  ].filter(Boolean).join(" ");
  const empty = !habits ? "No tengo disponible el historial de hábitos." : enabled
    ? "Aún no veo un patrón claro en tu historial." : "El aprendizaje de hábitos está desactivado.";
  return {
    pending, routine, topPlaylists, style, channels:brief?.topChannels || [], habits:summary || empty,
    memory:[notes.length ? "Notas guardadas: " + notes.join(" · ") : "",summary].filter(Boolean).join(" ") || empty,
    pendingText:pending ? "Dejaste «" + clean(pending.title) + "» en " + Math.floor(pending.positionSecs / 60) + ":" + String(Math.floor(pending.positionSecs % 60)).padStart(2,"0") + ". ¿Continuamos?"
      : enabled ? "No encuentro vídeos pendientes en tu historial reciente." : empty,
  };
}

export function groupFor(key) {
  if (["greeting","wellbeing","identity","thanks"].includes(key)) return "welcome";
  if (explicit.has(key) || ["laugh","joke","praise","compliment"].includes(key)) return "playful";
  if (["pause","sleep_timer","stress","work","sleepy","nostalgia"].includes(key)) return "calm";
  if (["favorite","play","next","prev","replay","track_radio","play_playlist","local_radio","rediscovery","resume","play_library"].includes(key)) return "listening";
  return null;
}

// Offline replies use only explicit, supported preferences. Never echo the prompt.
const warmReplies = {
  greeting: ["¡{saludo}! Qué alegría verte por aquí.", "¡Hola! Me alegra que estés aquí. ¿Qué tal tu día?", "¡{saludo}! Qué gusto volver a charlar contigo."],
  wellbeing: ["Me alegra estar contigo. ¿Y tú?", "Bien, gracias por preguntar. ¿Cómo va tu día?", "A gusto por aquí. ¿Qué tal tú?"],
  affection: ["Qué bonito que me lo digas. Me alegra acompañarte.", "Gracias por decírmelo, me sacaste una sonrisa.", "Me encanta compartir estos ratitos contigo."],
  compliment: ["Ay, qué detalle tan bonito. Gracias.", "Me sacaste una sonrisa sincera. ¡Gracias!", "Qué amable eres conmigo. Gracias."],
  praise: ["Qué alegría leer eso. Gracias por decírmelo.", "Me encanta saber que te gusta cómo te acompaño.", "¡Gracias! Qué gusto hacer equipo contigo."],
  happy: ["¡Qué alegría tan grande! Me alegra muchísimo por ti.", "Qué bonito leerte así de feliz.", "Me contagias la alegría. ¡Disfruta este momento!"],
  bored: ["¿Te apetece que descubramos algo juntos?", "Aquí estoy contigo. Podemos escuchar algo distinto o charlar.", "Cuando quieras probamos algo nuevo para animar el rato."],
  sleepy: ["Descansa, que te lo has ganado. ¿Programamos media hora?", "Qué gusto ir bajando el ritmo. ¿Pongo un temporizador de 30 minutos?", "Si quieres ir cerrando los ojos, te acompaño con calma."],
  stress: ["Respira hondo, aquí estoy contigo. ¿Bajamos el volumen?", "Vamos despacito. ¿Te viene bien una pausa?", "No hay prisa. Podemos bajar un poco el sonido."],
  work: ["Mucho ánimo con eso. ¿Te preparo una sesión de 30 minutos?", "Aquí te acompaño en silencio. ¿Bajamos un poco el volumen?", "Que te rinda mucho. Aquí estoy si me necesitas."],
  hug: ["Te mando un abrazo de esos largos, sin prisa.", "Claro que sí. Un abrazo muy grande para ti.", "Aquí va un abrazo bien apretado."],
  company: ["Claro, me quedo contigo.", "Aquí estoy. Tómate el tiempo que necesites.", "Te escucho, sin prisa."],
  laugh: ["Me alegra haberte sacado una sonrisa.", "Se me contagió la risa.", "Qué gusto que te haya hecho gracia."],
  shared: ["Me gusta compartir esto contigo.", "Me alegra mucho saberlo.", "Eso me sacó una sonrisa."],
  sad: ["Siento que estés pasando por eso. Aquí estoy contigo.", "Vaya, lo siento mucho. ¿Te vendría bien un poco de compañía?", "Te mando un abrazo. Podemos ir despacito."],
  thanks: ["Con mucho gusto. Me alegra haberte ayudado.", "Gracias a ti por este ratito.", "Cuando quieras, aquí estoy."],
  bye: ["Cuídate mucho. ¡Hasta pronto!", "Me alegró pasar este rato contigo.", "Que te vaya bonito. ¡Nos vemos!"],
  unknown: ["No entendí bien esa parte. ¿Me lo dices de otra forma?", "Me perdí un poquito. ¿Puedes darme una pista?", "Quiero entenderte bien. ¿Lo intentamos de otra manera?"],
};
const reservedReplies = {
  greeting: ["{saludo}.", "Hola. ¿En qué puedo ayudarte?", "Hola. Te escucho."],
  wellbeing: ["Bien, gracias. ¿Y tú?", "Todo bien por aquí.", "Bien. ¿Cómo estás?"],
  affection: ["Gracias por decírmelo.", "Aprecio el gesto.", "Gracias por tu confianza."],
  compliment: ["Gracias por el cumplido.", "Muy amable.", "Gracias."],
  praise: ["Gracias.", "Me alegro de que resulte útil.", "Agradezco el comentario."],
  hug: ["Un abrazo virtual.", "Te mando un abrazo.", "Recibe un abrazo."],
  company: ["De acuerdo. Sigo aquí.", "Aquí permanezco.", "Te escucho."],
  laugh: ["Me alegro de que resulte gracioso.", "Buen sentido del humor.", "Me alegra."],
  shared: ["De acuerdo.", "Me alegro de coincidir.", "Entendido."],
  thanks: ["De nada.", "Con gusto.", "A tu disposición."],
  bye: ["Hasta pronto.", "Que vaya bien.", "Nos vemos."],
  sad: ["Lo siento. Podemos ir con calma.", "Entiendo. Tomémonos un momento.", "Lamento que estés pasando por eso."],
  myDay: ["Todo en orden por aquí.", "Bien, disponible para ayudarte.", "Sin novedad. Gracias por preguntar."],
  dayGood: ["Me alegro.", "Estupendo.", "Bien saberlo."],
  dayMixed: ["Entiendo. Podemos ir con calma.", "Espero que mejore el día.", "De acuerdo."],
  noPressure: ["Sin problema.", "De acuerdo, lo dejamos aquí.", "Como prefieras."],
  noSleep: ["Lamento que te cueste dormir.", "Puedo mantener un ambiente tranquilo si lo deseas.", "Sigo aquí si necesitas algo."],
  unknown: ["No he entendido la petición.", "Reformúlalo o consulta «ayuda».", "Comando no reconocido. Di «ayuda» para ver opciones."],
};
export function localVoice(settings) {
  const raw = String(settings?.assistant?.llm?.systemPrompt || "");
  const text = normalize(raw);
  const warmTrait = "(?:carinos[ao]|afectuos[ao]|calid[ao]|dulce|tierna|amable)";
  const reservedTrait = "(?:formal|reservad[oa]|sobri[oa]|profesional|seria|serio|fri[ao])";
  const negPrefix = "\\b(?:no|nunca|evita|sin ser|nada de)\\b[^,.;\\n]{0,35}\\b";
  const negWarmRe = new RegExp(`${negPrefix}${warmTrait}\\b`);
  const negReservedRe = new RegExp(`${negPrefix}${reservedTrait}\\b`);
  const warmRe = new RegExp(`\\b${warmTrait}\\b`);
  const reservedRe = new RegExp(`\\b${reservedTrait}\\b`);
  let wantWarm = false;
  let noWarm = false;
  let wantReserved = false;
  let noReserved = false;
  for (const rawClause of raw.split(/[,.;\n]+|\b(?:pero|aunque|sino)\b/i)) {
    const c = normalize(rawClause);
    if (!c) continue;
    const nw = negWarmRe.test(c);
    const nr = negReservedRe.test(c);
    if (nw) noWarm = true;
    else if (warmRe.test(c)) wantWarm = true;
    if (nr) noReserved = true;
    else if (reservedRe.test(c)) wantReserved = true;
  }
  const style = wantReserved && !noReserved ? "reserved"
    : wantWarm && !noWarm ? "warm"
    : (noWarm || noReserved) ? "neutral"
    : "";
  return {
    style,
    brief:/\b(?:breve|concisa|conciso|directa|directo)\b/.test(text),
    noEmoji:/\b(?:sin|evita|no (?:uses|utilices|pongas)) (?:los )?emojis?\b/.test(text),
  };
}

export function createLocalDialogue(random = Math.random) {
  const recent = new Map();
  let topic = "";
  let topicAt = 0;
  function continuation(text, now = Date.now()) {
    if (!topic || now - topicAt > 120000) return null;
    const n = normalize(text);
    let key;
    if (topic === "joke" && /^(otro|otra|uno mas|otra vez|otro mas|otro por favor)$/.test(n)) key = "joke";
    if (topic === "shared" && /^(yo tambien|igual yo|igualmente)$/.test(n)) key = "shared";
    if (topic === "company" && /^(si|si por favor|vale|por favor)$/.test(n)) key = "company";
    if (topic === "timer" && /^(si|si por favor|vale|de acuerdo|hazlo)$/.test(n)) {
      return {intent:"sleep_timer",args:{minutes:30},localKey:"timer",confidence:1};
    }
    if (["day","answer"].includes(topic) && /^(y tu|tu que tal|bien y tu|bien gracias y tu)$/.test(n)) key = "myDay";
    if (topic === "day") {
      if (/^(bien|muy bien|genial|bastante bien|yo tambien)$/.test(n)) key = "dayGood";
      if (/^(regular|mas o menos|ahi vamos|asi asi)$/.test(n)) key = "dayMixed";
      if (/^(mal|fatal|muy mal|no muy bien)$/.test(n)) key = "sad";
    }
    if (["offer","timer","company"].includes(topic) && /^(no|no se|ahora no|mejor no|no gracias|dejalo)$/.test(n)) key = "noPressure";
    return key ? {intent:"local_dialogue", args:{key}, localKey:key, confidence:1} : null;
  }
  function remember(key, reply, now = Date.now()) {
    if (key === "laugh" && topic === "joke" && now - topicAt <= 120000) return;
    topicAt = now;
    if (key === "joke") topic = "joke";
    else if (key === "wellbeing" || (key === "greeting" && /qué tal tu día/i.test(reply))) topic = "day";
    else if (["affection","myDay","praise","shared"].includes(key)) topic = "shared";
    else if (key === "sad" && reply.includes("compañía?")) topic = "company";
    else if (key === "dayGood") topic = "answer";
    else if ((key === "sleepy" || key === "work") && /¿.*(?:media hora|30 minutos)\?|temporizador/i.test(reply)) topic = "timer";
    else if ((key === "sad" || key === "work") && reply.includes("?")) topic = "offer";
    else if (["stress","sleepy","bored","dayMixed","noSleep"].includes(key)) topic = "offer";
    else topic = "";
  }
  let lastReaction = -Infinity;
  let lastExtra = -Infinity;
  function pick(key, options) {
    const previous = recent.get(key) || [];
    const pool = options.filter(line => !previous.includes(line));
    const line = pool[Math.floor(random() * pool.length)];
    recent.set(key, [line,...previous].slice(0,options.length-1));
    return line;
  }

  function render(key, {settings = {}, facts = {}, ctx = {}, result = {}, now = Date.now(), chapter = ""} = {}) {
    if (key === "spontaneous_track_change" && ctx.track?.channel && facts.channels?.includes(ctx.track.channel)) {
      key = "frequentChannel";
    }
    const entry = social[key];
    const voice = localVoice(settings);
    const alternatives = voice.style === "warm" ? warmReplies[key] :
      voice.style === "reserved" ? reservedReplies[key] : null;
    const [baseReaction,...lines] = entry ? [entry[1],...(alternatives || entry[2])] : responses[key];
    const restrained = voice.style === "reserved";
    const reaction = restrained && entry && !explicit.has(key) ? "focus" :
      voice.style === "warm" && ["praise","laugh"].includes(key) ? "joy" : baseReaction;
    const role = settings.dj?.mode || "companion";
    const quiet = role === "silent";
    const concise = quiet || voice.style === "reserved" || voice.brief || settings.personalityPreset === "focus" || facts.style?.conciseness > 0.78;
    const hour = ctx.hourOfDay ?? new Date(now).getHours();
    const track = clean(result.track?.title || ctx.track?.title) || "la pista actual";
    const values = {
      channel:clean(ctx.track?.channel),
      saludo:hour < 5 || hour >= 19 ? "Buenas noches" : hour < 12 ? "Buenos días" : "Buenas tardes",
      track, playlist:clean(result.playlistName), minutes:result.minutes, level:result.level,
      chapter:clean(chapter), memory:facts.memory, habits:facts.habits, pending:facts.pendingText,
      time:new Date(now).toLocaleTimeString("es",{hour:"2-digit",minute:"2-digit"}),
      date:new Date(now).toLocaleDateString("es",{dateStyle:"full"}),
    };
    const group = groupFor(key);
    const extra = followUps[group]?.[role];
    let reply = pick(voice.style + "/" + key,lines).replace(/\{(\w+)\}/g, (_,name)=>values[name] ?? "");
    if (!concise && extra && now-lastExtra >= 45000 && (key === "greeting" ||
        (!entry && !reply.includes("?") && random() < 0.32))) {
      if (key === "greeting") reply = reply.split(" ¿")[0];
      reply += " " + pick(group + "/" + role,extra);
      lastExtra = now;
    }
    const requested = explicit.has(key);
    const canAct = requested || (!quiet && settings.reactionsEnabled !== false && now-lastReaction >= 12000);
    const [mood,gesture,emoji] = reactions[reaction];
    const animated = canAct && complex.has(reaction) && (requested || random() < 0.7);
    if (canAct && (animated || gesture !== "none")) lastReaction = now;
    return {
      reply, personal:key === "frequentChannel", mood:quiet && !requested ? "idle" : mood,
      emoji:quiet || voice.noEmoji || voice.style === "reserved" || facts.style?.emojiAffinity < 0.2 ? "" : emoji,
      gesture:canAct ? gesture : "none",
      complexEmotion:animated ? reaction : null,
      emotionIntensity:requested ? 0.92 : settings.personalityPreset === "chill" ? 0.52 : 0.75,
      suggestions:entry?.[3] || [],
    };
  }
  function respond(parsed, result, ctx, settings, facts, fallback) {
    const previousTopic = topic;
    topic = "";
    let key = parsed.intent;
    if (key === "local_dialogue") key = parsed.args.key;
    if (key === "playback_control") key = parsed.args.action;
    if (key === "volume" && typeof parsed.args.mute === "boolean") key = parsed.args.mute ? "mute" : "unmute";
    if (key === "sleep_timer" && result.minutes === 0) key = "stopTimer";
    if (!result.ok && key !== "unknown") {
      const reaction = render("unknown",{settings,facts,ctx});
      return {...reaction, ...fallback, reply:result.message || fallback.reply, suggestions:[]};
    }
    if (result.analyzedReply || result.presentCards || result.candidates?.length || result.noRelevantResults ||
        (key === "volume" && !Number.isFinite(result.level)) ||
        (!Object.hasOwn(social,key) && !Object.hasOwn(responses,key))) return fallback;
    const response = render(key,{settings,facts,ctx,result});
    topic = previousTopic;
    remember(key, response.reply);
    return response;
  }
  function reset() {
    recent.clear();
    topic = "";
    lastReaction = -Infinity;
    lastExtra = -Infinity;
  }
  return {render, respond, continuation, remember, reset, chips:localChips};
}
