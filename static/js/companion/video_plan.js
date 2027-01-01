// Contract and examples in docs/asistente.md. No DOM or IPC dependencies.
const fold = s => String(s ?? "").normalize("NFD").replace(/\p{M}/gu, "").toLowerCase();
const key = s => fold(s).replace(/\s+/g, "");
const handleKey = s => String(s).normalize("NFC").toLowerCase().replace(/^@/, "");
const nameOf = c => typeof c === "string" ? c : c?.name || c?.title || "";
const channelId = s => String(s || "").match(/(?:^|\/channel\/)(UC[\w-]{22})(?=$|[/?#])/)?.[1];
const handleOf = s => String(s || "").match(/(?:^|\/)(@[\p{L}\p{N}_.-]+)/u)?.[1];
const identity = c => channelId(c.channelId) || channelId(c.channelUrl || c.url);
const periods = [
  ["dayBeforeYesterday", /\banteayer\b/i], ["yesterday", /\b(?:ayer|yesterday)\b/i],
  ["today", /\b(?:hoy|today)\b/i], ["lastWeek", /\b(?:la )?semana pasada\b/i],
  ["thisWeek", /\besta semana\b/i], ["thisMonth", /\beste mes\b/i],
  ["day", /(?:las )?[uú]ltimas 24 horas\b/i],
  ["week", /(?:los )?[uú]ltimos 7 d[ií]as\b/i],
  ["month", /(?:los )?[uú]ltimos 30 d[ií]as\b/i],
];
const allowedPeriods = new Set([...periods.map(([p]) => p), "week", "month", "recent"]);
const strip = s => s.replace(/^[¿¡\s"«]+|[\s?!.,»"]+$/g, "").trim();

export function parseVideoRequest(raw, channels = []) {
  let text = strip(raw).replace(/\s+/g, " ");
  const implicitMedia = /\blo ([uú]ltimo|nuevo) de /i.test(text);
  text = text.replace(/^(?:mira|revisa|dime|checa) si /i, "")
    .replace(/^(?:hay|tienes?) (?:(?:alg[uú]n|algunos|un|unos) )?(v[ií]deos?) (?:interesantes? )?(?:(nuevos?|recientes?) )?(?:interesantes? )?(?=(?:en el canal|del canal|de|sobre) )/i,
      (_, type, order) => "busca " + type + (order ? " " + order : "") + " ")
    .replace(/^(busca v[ií]deos?(?: (?:nuevos?|recientes?))?) en el canal /i, "$1 del canal ")
    .replace(/^qu[eé] v[ií]deos? (ha subido|subi[oó]|public[oó]) /i, "$1 ");
  const period = periods.find(([, re]) => re.test(text));
  if (period) text = text.replace(period[1], "").replace(/\s+/g, " ").trim().replace(/\s+(?:de|en)$/, "").trim();
  const negativeShorts = /\b(?:sin shorts?|(?:pero )?(?:que )?no sea(?:n)? (?:un )?shorts?)$/i;
  const unseen = /\s+(?:que (?:a[uú]n |todav[ií]a )?no (?:haya visto|he visto|vi)|sin ver)$/i;
  const onlyUnseen = unseen.test(text);
  if (onlyUnseen) text = strip(text.replace(unseen, ""));
  const excludeShorts = negativeShorts.test(text);
  if (excludeShorts) text = strip(text.replace(negativeShorts, ""));
  text = text.replace(/\b(v[ií]deos?|directos?|shorts?) de de\b/i, "$1 de");
  text = text.replace(/^(pon(?:me)?|reproduce|busca|mu[eé]strame) lo ([uú]ltimo|nuevo) de /i, "$1 el $2 vídeo de ");
  const request = text.match(/^(pon(?:me|erme|er|es)?|reproduc(?:e|ir|irme)|play|ver|busc(?:a|as|ar|arme)|b[uú]scame|encuentra|mu[eé]strame|ens[eé]ñame|quiero(?: ver)?|dame|recomi[eé]ndame)\s+(?:(?:un|el|los|unos|alg[uú]n)\s+)?(?:(pen[uú]ltimo|[uú]ltimos?|nuevos?|recientes?)\s+)?(v[ií]deos?|directos?|streams?|shorts?)\s+(?:((?:m[aá]s )?recientes?|nuevos?)\s+)?(del canal(?: de)?|de(?:l)?|sobre|acerca de|con)\s+(.+)$/i);
  const rawUpload = text.match(/^(?:qu[eé] )?(?:ha subido|subi[oó]|public[oó]) (?:algo(?: nuevo| reciente)? )?(.+)$/i)
    || text.match(/^(?:(?:mira|revisa|dime|checa) si )?(.+?) (?:ha subido|subi[oó]|public[oó])(?: algo(?: nuevo| reciente)?| un v[ií]deo)?$/i);
  const upload = rawUpload && !/^(?:qui[eé]n(?:es)?|qu[eé]|cu[aá]l(?:es)?|c[oó]mo|cu[aá]ndo|d[oó]nde|lo|la|esto|eso|este v[ií]deo|ese v[ií]deo)(?:\s+(?:lo|la|los|las))?$/i.test(strip(rawUpload[1]))
    ? rawUpload
    : null;
  const reverse = text.match(/^(pon(?:me)?|busca|reproduce|mu[eé]strame) (?:un |los )?v[ií]deos? (?:de|sobre) (.+?) del canal (?:de )?(.+)$/i);
  if (!request && !upload && !reverse) return null;
  const verb = reverse?.[1] || request?.[1] || "";
  const order = fold(request?.[2] || request?.[4]);
  const type = fold(request?.[3]);
  const tab = /^(directo|stream)/.test(type) ? "streams" : type.startsWith("short") ? "shorts" : "videos";
  const relation = fold(request?.[5]);
  const query = strip(reverse?.[3] || upload?.[1] || request[6]);
  const thematic = ["sobre", "acerca de", "con"].includes(relation) && !reverse;
  let [author, ...rest] = query.split(/\s+(?:sobre|acerca de|jugando a|hablando de)\s+/i);
  // Only split a second "de" after a complete known name. Preserve names like "La Casa de Papel".
  if (!rest.length && !thematic && !channels.some(c => key(nameOf(c)) === key(author))) {
    const parts = author.split(/\s+de\s+/i);
    for (let i = parts.length - 1; i > 0; i--) {
      const prefix = parts.slice(0, i).join(" de ");
      if (!channels.some(c => key(nameOf(c)) === key(prefix))) continue;
      author = prefix;
      rest = [parts.slice(i).join(" de ")];
      break;
    }
  }
  const exact = channels.find(c => key(nameOf(c)) === key(author));
  const authorKey = key(author);
  const sibling = channels.some(c => {
    const name = key(nameOf(c));
    return name.length >= 3 && (authorKey.endsWith(name) || authorKey.startsWith(name));
  });
  if (implicitMedia && !exact && !sibling && !handleOf(author) && !channelId(author)) return null;
  const explicit = sibling || reverse || upload || relation.includes("canal") || order || tab === "streams" || rest.length || handleOf(author) || channelId(author);
  // Leave generic discovery and music-related phrasing to the existing router.
  if (!explicit && !thematic && !exact && !period && tab === "videos" && !excludeShorts && !onlyUnseen) return null;
  const channel = !thematic && (explicit || exact) ? nameOf(exact) || strip(author) : null;
  const topic = reverse?.[2] || (channel ? rest.join(" sobre ") : query);
  const autoPlay = /^(pon|reproduc|play|ver)/i.test(verb);
  const recency = period?.[0] || (/^(reciente|nuevo)/.test(order) || /algo (nuevo|reciente)|v[ií]deo nuevo/i.test(raw) ? "week" : null);
  const sort = order === "penultimo" ? "previous" : order || upload ? "newest" : "relevance";
  return { intent: "search_video", confidence: 0.98, ...(upload || recency ? { preferLlm: true } : {}),
    args: { query: reverse ? [channel, topic].join(" ") : query, channel, topic, tab, sort, recency,
      unseen:onlyUnseen, excludeShorts, analyze: !!recency, autoPlay, presentCards: !autoPlay, structured: true } };
}

// Only consume documented fields. Identity is resolved separately against YouTube.
export function videoPlan(a) {
  const query = String(a.query || a.channel || "").trim();
  const channel = typeof a.channel === "string" ? a.channel.trim() || null : null;
  const remainder = channel ? query.replace(new RegExp(channel.replace(/[.*+?^$()|[\]\\]/g, "\\$&"), "i"), "").trim() : query;
  const topic = typeof a.topic === "string" && (a.topic.trim() || channel) ? a.topic.trim() : remainder;
  return { query, channel, topic, autoPlay: a.autoPlay === true && !a.presentCards,
    tab: ["streams", "shorts"].includes(a.tab) ? a.tab : "videos",
    sort: ["newest", "previous"].includes(a.sort) ? a.sort : "relevance",
    recency: allowedPeriods.has(a.recency) ? a.recency : null, excludeShorts: a.excludeShorts === true };
}

export function published(item, now) {
  const stamp = Date.parse(item.publishedAt || "");
  if (Number.isFinite(stamp)) return stamp;
  const label = fold(item.publishedTimeText);
  if (/\b(ayer|yesterday)\b/.test(label)) return new Date(now.getFullYear(), now.getMonth(), now.getDate()-1, 12).getTime();
  if (/\b(hoy|today|just now|ahora)\b/.test(label)) return now.getTime();
  const m = label.match(/\b(\d+|un|una|an?|one)\s+(segundo|second|minuto|minute|hora|hour|dia|day|semana|week|mes|month|ano|year)/);
  if (!m) return null;
  const scale = [1,60,3600,86400,604800,2592000,31536000];
  const unit = ["segundo","second","minuto","minute","hora","hour","dia","day","semana","week","mes","month","ano","year"].indexOf(m[2]);
  return +now - (Number(m[1]) || 1) * scale[Math.floor(unit / 2)] * 1000;
}

function inPeriod(time, period, now) {
  if (!period) return true;
  if (time == null || time > +now) return false;
  const midnight = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  const day = offset => new Date(now.getFullYear(), now.getMonth(), now.getDate() + offset).getTime();
  const monday = -((now.getDay() + 6) % 7);
  switch (period) {
    case "today": return time >= +midnight;
    case "yesterday": return time >= day(-1) && time < +midnight;
    case "dayBeforeYesterday": return time >= day(-2) && time < day(-1);
    case "thisWeek": return time >= day(monday);
    case "lastWeek": return time >= day(monday - 7) && time < day(monday);
    case "thisMonth": return time >= +new Date(now.getFullYear(), now.getMonth(), 1);
    default: return time >= +now - (period === "day" ? 1 : period === "month" ? 30 : 7) * 86400000;
  }
}

const words = s => fold(s).match(/[\p{L}\p{N}]+/gu) || [];
export function validVideo(item, plan, now = new Date()) {
  if (!item?.url || ["channel", "playlist"].includes(item.resultType) || item.source === "playlist") return false;
  const short = item.resultType === "short" || item.url.includes("/shorts/");
  if (plan.tab === "streams" && !plan.channel && !item.live && !/\b(stream|livestream|directo|streamed|transmitido)\b/i.test([item.title, item.publishedTimeText].join(" "))) return false;
  if ((plan.excludeShorts && short) || (plan.tab === "shorts" && !short)) return false;
  if (plan.recency && !inPeriod(published(item, now), plan.recency, now)) return false;
  const terms = words(plan.topic).filter(w => !["el","la","los","las","un","una","de","del","en","sobre","y"].includes(w));
  const content = new Set(words([item.title, item.descriptionSnippet].join(" ")));
  return (!plan.topic || terms.length > 0) && terms.every(t => content.has(t));
}

function urlFor(c) {
  const id = identity(c);
  if (id) return "https://www.youtube.com/channel/" + id;
  const handle = handleOf(c.handle) || handleOf(c.channelUrl || c.url);
  if (handle) return "https://www.youtube.com/" + handle;
  return null;
}

// A bare "vídeos de X" can also describe a topic. Promote it to an author
// only when search provides an exact channel with a resolvable identity.
export function discoverAuthor(query, items) {
  return items.filter(it => key(it.channel) === key(query) && urlFor({ channelUrl: it.channelUrl, channelId: it.channelId }))
    .map(it => ({ name: it.channel, channelId: it.channelId, url: it.channelUrl }));
}

export async function channelVideos(plan, channels, get, now = new Date()) {
  const target = plan.channel;
  const id = channelId(target);
  const handle = handleOf(target);
  const exact = c => key(nameOf(c)) === key(target);
  let urls = id || handle ? [urlFor({ url: target })] : channels.filter(exact).map(urlFor).filter(Boolean);
  if (!urls.length) {
    const found = await get("/api/search?scope=youtube&limit=20&q=" + encodeURIComponent(target));
    urls = discoverAuthor(target, found?.items || []).map(urlFor);
  }
  urls = [...new Set(urls)];
  if (urls.length !== 1) return { message: urls.length
    ? "Encontré varios canales llamados " + target + ". ¿Cuál es su @usuario o enlace?"
    : "No pude confirmar el canal " + target + ". ¿Me das su @usuario o enlace?" };
  const expected = channelId(urls[0]);
  const expectedHandle = handleOf(urls[0]);
  const result = await get("/api/channel?url=" + encodeURIComponent(urls[0]) + "&tab=" + plan.tab + "&page=1&page_size=60");
  if (!result?.channelId || channelId(result.channelId) !== result.channelId || (expected && result.channelId !== expected)
      || (result.tab && result.tab !== plan.tab)
      || (!id && !handle && !exact(result))
      || (expectedHandle && result.handle && handleKey(result.handle) !== handleKey(expectedHandle))) {
    return { message: "No pude verificar la identidad del canal. ¿Me das su enlace?" };
  }
  const items = (result.items || []).filter(it => {
    if (!validVideo(it, plan, now)) return false;
    const owner = identity(it);
    if (owner && owner !== result.channelId) return false;
    if (channelId(it.channelUrl) && channelId(it.channelUrl) !== result.channelId) return false;
    const ownerHandle = handleOf(it.channelUrl);
    if (ownerHandle && result.handle) return handleKey(ownerHandle) === handleKey(result.handle);
    return !it.channel || it.channel === "YouTube" || key(it.channel) === key(result.name)
      || (owner && /\b(views|visualizaciones|vistas)\b/i.test(it.channel));
  }).map(it => ({ ...it, channel: result.name, channelId: result.channelId }));
  return { channelId: result.channelId, items: sortVideos(items, plan, now) };
}

export function sortVideos(items, plan, now = new Date()) {
  // YouTube returns the channel tab in publication order. Preserve ties and unknown dates.
  if (plan.sort !== "relevance" && items.every(it => published(it, now) != null)) {
    items.sort((a,b) => published(b, now) - published(a, now));
  }
  return plan.sort === "previous" ? items.slice(1, 2) : items;
}

export function resumeVideoRequest(pending, text, now = Date.now()) {
  if (!pending || now - pending.timestamp > 120000) return null;
  const answer = strip(text);
  if (!/^(?:https?:\/\/(?:www\.)?youtube\.com\/(?:channel\/)?)?(?:@[\p{L}\p{N}_.-]+|UC[\w-]{22})\/?$/u.test(answer)) return null;
  const channel = channelId(answer) || handleOf(answer);
  return { intent: "search_video", confidence: 1, args: { ...pending.plan, channel,
    query: [channel, pending.plan.topic].filter(Boolean).join(" "), structured: true } };
}
