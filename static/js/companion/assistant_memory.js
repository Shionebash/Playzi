import { resumeVideoRequest } from "./video_plan.js";

export const SEARCH_TTL = 10 * 60 * 1000;
export const QUESTION_TTL = 2 * 60 * 1000;
const clean = s => String(s || "").trim().replace(/^[¿¡]+|[?.!,]+$/g, "").replace(/\s+/g, " ");
const fold = s => clean(s).normalize("NFD").replace(/\p{M}/gu, "").toLowerCase();
const key = s => fold(s).replace(/\s/g, "");
const family = s => key(s).replace(/^(the|el|la|mr|dj)/, "").replace(/(gaming|directos|live|clips|tv|omg|yt)$/, "");
const names = channels => [...new Set(channels.map(c => typeof c === "string" ? c : c?.name || c?.title).filter(Boolean))];

function follow(plan, changes, previous) {
  const next = { ...plan, ...changes };
  next.query = [next.channel, next.topic].filter(Boolean).join(" ");
  return { intent:"search_video", args:{ ...next, structured:true, presentCards:!next.autoPlay },
    previous, confidence:1 };
}

function ask(message, choices, plan) {
  const labels = choices.map((c,i) => (i + 1) + ". " + c.label).join(" · ");
  return { intent:"assistant_question", message:[message,labels].filter(Boolean).join(" "),
    pending:{ choices, plan }, args:{structured:true} };
}

function choose(pending, text, parsed) {
  const options = pending.choices || [];
  const answer = fold(text);
  if (options.length && /^(si|correcto|exacto|eso|vale)$/.test(answer)) {
    return options.length === 1 ? options[0].command : ask("¿Cuál de las opciones?", options, pending.plan);
  }
  if (/^(no|cancelar?|ningun[oa])$/.test(answer)) return {intent:"assistant_question",message:"De acuerdo, lo dejo aquí."};
  if (options.length && parsed.intent === "select_candidate" && parsed.args.index) {
    return options[parsed.args.index-1]?.command || ask("Elige una de estas opciones.", options, pending.plan);
  }
  const label = answer.replace(/^(?:el|la) (?:de |del canal )?/, "");
  const exact = options.filter(o => key(o.label) === key(answer) || key(o.label) === key(label));
  if (exact.length === 1) return exact[0].command;
  const prefix = answer.match(/^(?:el |la )?(?:que )?empieza (?:por|con) (.+)$/);
  if (prefix) {
    const hits = options.filter(o => key(o.label).startsWith(key(prefix[1])));
    return hits.length === 1 ? hits[0].command : ask("¿Cuál de estos canales?", options, pending.plan);
  }
  return null;
}

export function conversationTurn({ text, parsed, pending, last, channels = [], now = Date.now() }) {
  const n = fold(text).replace(/, /g," ");
  const number = n.match(/^(?:pon(?:me)? |elige )?(?:(?:el|la) )?(?:opcion |numero |video )?(uno|una|dos|tres|cuatro|cinco)$/);
  const ordinal = number && {intent:"select_candidate",args:{index:({uno:1,una:1,dos:2,tres:3,cuatro:4,cinco:5})[number[1]]}};
  if (pending && now - pending.timestamp < QUESTION_TTL) {
    if (pending.djAction && /^(si|confirmo|adelante|hazlo|vale|de acuerdo|si por favor)$/.test(n)) {
      return {intent:"personal_dj",args:{op:pending.djAction},confirmed:true};
    }
    if (pending.prepared && /^(si|confirmo|adelante|hazlo|vale|de acuerdo|si por favor)$/.test(n)) {
      return {intent:"media_confirm", prepared:pending.prepared};
    }
    if (pending.unnamed && !/^(no|cancelar?|ningun[oa])$/.test(n) && (parsed.intent==="unknown" || /^ll[aá]mala /i.test(text))) {
      const [create,...steps] = pending.unnamed.steps;
      const name = clean(text).replace(/^ll[aá]mala /i,"");
      return {intent:"media_plan",args:{...pending.unnamed,steps:[{...create,name},...steps]}};
    }
    if (pending.channelPlan) {
      const resumed = resumeVideoRequest({timestamp:pending.timestamp,plan:{}},text,now);
      if (resumed) return {intent:"media_plan",fromModel:pending.fromModel,args:{...pending.channelPlan,channel:resumed.args.channel}};
    }
    const answer = choose(pending,text,ordinal || parsed);
    if (answer) return answer;
    if (pending.plan) {
      const resumed = resumeVideoRequest(pending,text,now);
      if (resumed) return resumed;
      const named = clean(text).replace(/^(?:el canal de|el de|me refer[ií]a a) /i, "");
      const matched = names(channels).find(name => key(name) === key(named));
      if (matched) return follow(pending.plan, {channel:matched}, null);
    }
  }
  if (!last?.videoPlan || now - last.timestamp >= SEARCH_TTL) return null;
  if (ordinal && last.candidates.length) return ordinal;
  const plan = last.videoPlan;
  const active = last.candidates[last.playedIndex];
  const current = active || last.candidates[0];
  const author = plan.channel || current?.channel;
  const same = changes => follow(plan, changes, last);
  const changeAuthor = channel => follow(plan,{channel},null);
  if (/^(?:pon(?:me)? |dame )?(?:uno |otro )?(?:del mismo (?:canal|creador)|de ese (?:canal|creador))$/.test(n) && current) {
    if (!plan.channel && !current.channel) return ask("¿Qué canal quieres? Dime su @usuario o enlace.", [], plan);
    if (!plan.channel) return follow(plan, {channel:current.channel, autoPlay:true, skipUrl:current.url}, last);
    return {intent:"reject_and_retry",args:{},confidence:1};
  }
  const next = /^(?:pon(?:me)? |busca |dame )?(?:otro|otro video|uno mas|el siguiente|ese ya lo vi|ese ya lo he visto|ya (?:lo )?vi (?:ese|este)|ya lo vi|este ya lo vi|(?:no )?ese no|no era ese)$/;
  if (next.test(n) && current) {
    return { intent:"reject_and_retry", args:{}, confidence:1 };
  }
  if (/^(?:pon(?:me)? )?(?:el )?anterior(?: a (?:ese|este))?$/.test(n) && current) {
    return same({sort:"newest", autoPlay:true, beforeUrl:current.url});
  }
  if (/^(?:pon(?:me)? |busca |dame )?(?:algo |uno |otros? |el )?mas reciente(?:s)?$/.test(n)) {
    return same({sort:"newest", newerThan:active || null, autoPlay:/^pon/.test(n) || !!active});
  }
  if (/^(?:pon(?:me)? |busca |dame )?(?:uno |algo |otros? )?(?:que (?:aun |todavia )?no (?:haya visto|he visto|vi)|sin ver|solo (?:los )?no vistos)$/.test(n)) {
    return same({unseen:true, autoPlay:/^pon/.test(n) || plan.autoPlay});
  }
  if (/^(?:y |pero )?sin shorts?$/.test(n)) return same({excludeShorts:true,tab:"videos"});
  const date = n.match(/^(?:y |pero |mejor |ahora )?(?:(?:los|el|uno|solo los) )?(?:de )?(hoy|ayer|anteayer|esta semana|la semana pasada|este mes|cualquier fecha|sin limite de fecha)$/);
  if (date) return same({recency:({"hoy":"today","ayer":"yesterday","anteayer":"dayBeforeYesterday",
    "esta semana":"thisWeek","la semana pasada":"lastWeek","este mes":"thisMonth"})[date[1]] || null});
  const topic = clean(text).match(/^(?:(?:y|pero|mejor|ahora) )?(?:del mismo canal )?(?:sobre|de tema) (.+)$/i);
  if (topic) return same({topic:topic[1]});
  const correction = clean(text).match(/^(?:no[, ]+)?(?:me refer[ií]a a(?:l canal(?: de)?)?|quer[ií]a decir|(?:ahora |mejor )?(?:uno |otro )?del canal(?: de)?|(?:ahora |mejor )(?:uno |otro )?de|era) (.+)$/i);
  if (correction && !n.endsWith("canal secundario")) return changeAuthor(correction[1]);
  const other = n.match(/^(?:no |ahora |pon(?:me)? )?(?:(?:uno |otro )?del |el )?otro(?: canal| ([\p{L}\p{N} ]+))?$/u);
  const prefix = n.match(/^(?:el |la )?(?:que )?empieza (?:por|con) (.+)$/);
  if ((other && !/^(?:video|directo|short|tema|artista|resultado)\b/.test(other[1] || "")) || prefix || /^(?:no )?(?:ese canal no|no es ese canal|el canal secundario|me referia al canal secundario)$/.test(n)) {
    const reference = other?.[1] || current?.channel || author;
    const options = names(channels).filter(name => key(name) !== key(current?.channel || author)
      && (prefix ? key(name).startsWith(key(prefix[1])) : reference && family(name) === family(reference)));
    const choices = options.slice(0,5).map(label => ({label,command:changeAuthor(label)}));
    if (prefix && choices.length === 1) return choices[0].command;
    return ask(choices.length ? "¿Te refieres a alguno de estos canales?" : "¿Qué canal quieres? Dime su @usuario o enlace.", choices, plan);
  }
  return null;
}

// Compare only complete entity slots. Never change the requested operation or
// promote a partial match (e.g. Ibai inside Ibai Live) into an automatic action.
const sound = s => key(s).replace(/^the/,"de").replace(/gui|wi/g,"gi").replace(/ll/g,"l").replace(/y/g,"i").replace(/v/g,"b");
export function voiceTurn(text, alternatives, context, parse) {
  const primary = clean(text);
  const slot = primary.match(/^(.+?\b(?:canal(?: de)?|v[ií]deos? de|directo de|playlist|lista|m[uú]sica de|canci[oó]n de) )(.+?)( sobre .+)?$/i);
  if (!slot || slot[2].includes("@") || slot[2].includes("/")) return null;
  const playlist = /(?:playlist|lista) $/i.test(slot[1]);
  const music = /(?:m[uú]sica|canci[oó]n) de $/i.test(slot[1]);
  const recent = context.recent || [];
  const known = playlist ? names(context.playlists || []) : music
    ? [...new Set([...(context.library || []), ...recent].map(it => it?.artist || it?.channel).filter(Boolean))]
    : [...new Set([...names(context.channels || []), ...recent.map(it => it?.channel).filter(Boolean),
        ...(context.lastSearch?.candidates || []).map(it => it.channel).filter(Boolean)])];
  const heard = key(slot[2]);
  const matches = known.filter(name => key(name) === heard);
  const candidates = new Set(matches);
  for (const alt of (Array.isArray(alternatives) ? alternatives : []).slice(0,5)) {
    const transcript = clean(alt?.transcript);
    if (!transcript.toLowerCase().startsWith(slot[1].toLowerCase())) continue;
    const tail = slot[3] || "";
    if (tail && !transcript.toLowerCase().endsWith(tail.toLowerCase())) continue;
    const phrase = transcript.slice(slot[1].length, transcript.length - tail.length);
    for (const name of known) if (key(name) === key(phrase)) candidates.add(name);
    if (!playlist && !music && phrase && family(phrase) === family(slot[2]) && !known.some(name => key(name) === key(phrase))) candidates.add(phrase);
  }
  if (!matches.length && heard.length >= 4) {
    for (const name of known) if (sound(name) === sound(heard)) candidates.add(name);
  }
  if (!matches.length && candidates.size && [...candidates].some(name => family(name) === family(slot[2]))) candidates.add(slot[2]);
  if (!candidates.size || (candidates.size === 1 && key([...candidates][0]) === heard)) return null;
  const choices = [...candidates].slice(0,5).map(label => {
    const command = parse(slot[1] + label + (slot[3] || ""), { ...context, channels:known });
    return {label, command};
  }).filter(({command}) => command.intent !== "unknown");
  return choices.length ? ask("¿Qué nombre has dicho?", choices) : null;
}
