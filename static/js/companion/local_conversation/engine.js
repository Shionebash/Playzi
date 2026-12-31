import { social } from "./social.js";
import { followUps, responses } from "./responses.js";
import { localChips } from "./commands.js";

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

export function createLocalDialogue(random = Math.random) {
  const recent = new Map();
  let lastReaction = -Infinity;
  let lastExtra = -Infinity;
  function pick(key, options) {
    const previous = recent.get(key) || [];
    const pool = options.filter(line => !previous.includes(line));
    const line = pool[Math.floor(random() * pool.length)];
    recent.set(key, [line,...previous].slice(0,Math.min(2,options.length-1)));
    return line;
  }

  function render(key, {settings = {}, facts = {}, ctx = {}, result = {}, now = Date.now(), chapter = ""} = {}) {
    if (key === "spontaneous_track_change" && ctx.track?.channel && facts.channels?.includes(ctx.track.channel)) {
      key = "frequentChannel";
    }
    const entry = social[key];
    const [reaction,...lines] = entry ? [entry[1],...entry[2]] : responses[key];
    const role = settings.dj?.mode || "companion";
    const quiet = role === "silent";
    const concise = quiet || settings.personalityPreset === "focus" || facts.style?.conciseness > 0.78;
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
    let reply = pick(key,lines).replace(/\{(\w+)\}/g, (_,name)=>values[name] ?? "");
    if (!concise && extra && now-lastExtra >= 45000 && (key === "greeting" || random() < 0.32)) {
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
      emoji:quiet || facts.style?.emojiAffinity < 0.2 ? "" : emoji,
      gesture:canAct ? gesture : "none",
      complexEmotion:animated ? reaction : null,
      emotionIntensity:requested ? 0.92 : settings.personalityPreset === "chill" ? 0.52 : 0.75,
      suggestions:entry?.[3] || [],
    };
  }
  function respond(parsed, result, ctx, settings, facts, fallback) {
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
    return render(key,{settings,facts,ctx,result});
  }
  function reset() {
    recent.clear();
    lastReaction = -Infinity;
    lastExtra = -Infinity;
  }
  return {render,respond, reset, chips:localChips};
}
