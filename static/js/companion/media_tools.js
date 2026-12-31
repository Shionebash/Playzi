// Closed media workflow. The model can propose names and filters, never URLs,
// IPC routes, store IDs, JavaScript functions or a confirmation token.
const clean = s => String(s ?? "").trim().replace(/^[¿¡"«“]+|[?!.,"»”]+$/g, "").trim();
const lower = s => clean(s).toLowerCase();
const fold = s => lower(s).normalize("NFD").replace(/\p{M}/gu,"");
const numbers = {un:1,uno:1,una:1,dos:2,tres:3,cuatro:4,cinco:5,seis:6,siete:7,ocho:8,nueve:9,diez:10,quince:15,veinte:20,treinta:30};
const num = s => numbers[lower(s)] ?? Number(s);
const planIntent = args => ({intent:"media_plan", args, confidence:1});
const ordinal = s => ({primero:1,primera:1,segundo:2,segunda:2,tercero:3,tercera:3,cuarto:4,cuarta:4,quinto:5,quinta:5})[lower(s)] ?? num(s);
const invalid = message => { throw new Error(message); };

function readSource(raw) {
  let text = clean(raw);
  const filters = {};
  const duration = text.match(/(?:,? (?:y )?(?:que duren? |de |con una duraci[oó]n de )?)(m[aá]s|menos) de (\d+|\w+) minutos?/i);
  if (duration) {
    filters[fold(duration[1]) === "mas" ? "minMinutes" : "maxMinutes"] = num(duration[2]);
    text = text.replace(duration[0],"");
  }
  const unseen = /(?:,? (?:y )?(?:que (?:a[uú]n |todav[ií]a )?no (?:haya visto|he visto|vi)|sin ver|no vistos?))/i;
  const shorts = /,? sin shorts?/i;
  filters.unseen = unseen.test(text);
  filters.excludeShorts = shorts.test(text);
  text = clean(text.replace(unseen,"").replace(shorts,"")).replace(/\s+/g," ");
  const position = text.match(/^(?:(?:el|la|resultado|opci[oó]n) )?(primer[oa]|segund[oa]|tercer[oa]|cuart[oa]|quint[oa]|\d+)(?: de (?:los )?resultados)?$/i);
  if (position) return {source:"results",index:ordinal(position[1])};
  if (/^(?:esto|est[aeo]|lo que (?:suena|est[aá] sonando)|(?:esta |este |la |el )?(?:canci[oó]n|pista|v[ií]deo|tema)(?: actual)?)$/i.test(text)) return {source:"current"};
  const amount = text.match(/^(?:(?:los|las|el|la) )?(?:[uú]ltim[oa]s? |primer[oa]s? )?(\d+|un[oa]?|dos|tres|cuatro|cinco|seis|siete|ocho|nueve|diez|quince|veinte|treinta) /i);
  if (amount) {
    filters.count = num(amount[1]);
    text = text.slice(amount[0].length);
  }
  if (/[uú]ltim[oa]s?|recientes?/i.test(raw)) filters.sort = "newest";
  text = text.replace(/^(?:los|las|el|la|mi|mis|estos|estas|esos|esas) /i,"").replace(/^(?:[uú]ltim[oa]s?|primer[oa]s?) /i,"");
  if (/^(?:resultados|estos|esas|estos resultados|los resultados|selecci[oó]n)$/i.test(text)) return {source:"results",...filters};
  if (/^cola(?: actual)?$/i.test(text)) return {source:"queue",...filters};
  const sourceList = text.match(/^(?:playlist|lista) (.+)$/i);
  if (sourceList) return {source:"playlist",playlist:clean(sourceList[1]),...filters};
  const local = text.match(/^(?:(?:canciones|temas|v[ií]deos|pistas) (?:de |del |en )?(?:mi |la )?)?(biblioteca|historial|recomendaciones)(?: (?:de|sobre) (.+))?$/i);
  if (local) return {source:({biblioteca:"library",historial:"history",recomendaciones:"recommendations"})[lower(local[1])],topic:local[2] || "",...filters};
  const media = text.match(/^(v[ií]deos?|directos?|shorts?|canciones|canci[oó]n|temas?|m[uú]sica)(?: recientes?)? (del canal(?: de)?|de|sobre) (.+)$/i);
  if (!media) return null;
  if (!filters.count && /^(video|directo|short|tema|cancion)$/.test(fold(media[1]))) filters.count = 1;
  if (/^(canc|tema|m[uú]sica)/i.test(media[1])) return {source:"music",topic:media[3],...filters};
  const tab = /^directo/i.test(media[1]) ? "streams" : /^short/i.test(media[1]) ? "shorts" : "videos";
  const time = media[3].match(/ (?:de )?(hoy|ayer|esta semana|este mes)$/i);
  if (time) filters.recency = ({"hoy":"today","ayer":"yesterday","esta semana":"thisWeek","este mes":"thisMonth"})[fold(time[1])];
  const phrase = media[3].slice(0,time?.index ?? media[3].length);
  const [who,...topic] = phrase.split(/ sobre /i);
  return {source:"videos", tab, ...filters, ...(lower(media[2]) === "sobre"
    ? {topic:phrase} : {channel:clean(who),topic:topic.join(" sobre ")})};
}

export function parseMediaPlan(raw) {
  let text = clean(raw).replace(/\s+/g," ");
  const tail = [];
  const suffix = /(?:,? y |, )(?:despu[eé]s |luego )?(pon(?:me)? (?:el primero|la primera|a reproducir|la primera canci[oó]n)|ponl[ao]s?|reprod[uú]cel[ao]s?|reproduce (?:el primero|la primera)|a[nñ][aá]del[ao]s? a la cola|agr[eé]gal[ao]s? a la cola|gu[aá]rdal[ao]s? en (?:la )?(?:playlist |lista )?(.+))$/i;
  for (let i=0;i<3;i++) {
    const volume = text.match(/(?:,? y |, )(?:luego )?(?:pon|ajusta|baja|sube) (?:el )?volumen (?:al? )?(\d+)\s*(?:%|por ciento)?$/i);
    const timer = text.match(/(?:,? y |, )(?:luego )?(?:pon|activa) (?:un |el )?temporizador (?:de |para )?(\d+|\w+) minutos?$/i);
    if (volume || timer) {
      tail.unshift(volume ? {op:"volume",level:Number(volume[1])} : {op:"timer",minutes:num(timer[1])});
      text=text.slice(0,(volume || timer).index);
      continue;
    }
    const createTail = text.match(/(?:,? y |, )(?:luego )?(?:crea|haz) (?:una |la )?(?:playlist|lista) (?:llamada )?(.+)$/i);
    const end = text.match(suffix);
    if (createTail && (!end || createTail.index > end.index)) {
      tail.unshift({op:"create",name:clean(createTail[1])});
      text=text.slice(0,createTail.index);
      continue;
    }
    if (!end) break;
    tail.unshift(end[2] ? {op:"append",name:clean(end[2])} : {op:/cola$/i.test(end[1]) ? "queue":"play"});
    text = text.slice(0,end.index);
  }
  const chain = (source, step) => planIntent({...source,steps:[...(step ? [step] : []),...tail]});
  const create = text.match(/^(?:crea(?:me)?|cr[eé]ame|haz(?:me)?|arma(?:me)?|prepara(?:me)?|genera) (?:una |la )?(?:playlist|lista(?: de reproducci[oó]n)?)(?: (?:llamada|con el nombre de))?(?: (.+))?$/i);
  if (create) {
    const body = (create[1] || "").replace(/^con (.+) (?:llamada|con el nombre de) (.+)$/i, "$2 con $1");
    const separator = body.match(/(?:^| )con /i);
    const name = clean(separator ? body.slice(0,separator.index) : body);
    if (!separator && /^(?:de|para|con) /i.test(name)) return null;
    const source = separator ? readSource(body.slice(separator.index + separator[0].length)) : {source:"empty"};
    if (!source) return planIntent({invalid:true});
    return chain(source,{op:"create",name});
  }
  const rename = text.match(/^(?:renombra|cambia el nombre de) (?:la )?(?:lista|playlist) (.+?) a (.+)$/i);
  if (rename) return chain({source:"playlist",playlist:clean(rename[1])},{op:"rename",name:clean(rename[2])});
  const edit = text.match(/^(quita|elimina|mueve) (?:el |la )?(?:elemento |canci[oó]n |v[ií]deo |pista )?(\d+|primer[oa]|segund[oa]|tercer[oa]|cuart[oa]|quint[oa]) de (?:la )?(?:playlist|lista) (.+?)(?: (?:a la posici[oó]n|al puesto) (\d+))?$/i);
  if (edit) return chain({source:"playlist",playlist:clean(edit[3])},
    {op:lower(edit[1])==="mueve"?"move":"remove",index:ordinal(edit[2]),...(edit[4]?{to:Number(edit[4])}:{})});
  text = text.replace(/^(?:gu[aá]rdal[oa]|a[nñ][aá]del[oa]|agr[eé]gal[oa]) (?:en|a) /i,"guarda esto en ");
  const add = text.match(/^(?:a[nñ]ade|agrega|guarda|mete|incluye) (.+?) (?:a|en|al final de) (?:la |mi )?(cola|favoritos|(?:playlist|lista) .+)$/i);
  if (add) {
    const source = readSource(add[1]) || (/.+ de .+/i.test(add[1]) ? {source:"music",topic:clean(add[1]),count:1} : null);
    if (!source) return null;
    const dest = add[2].replace(/^(?:lista|playlist) /i,"");
    return chain(source,lower(dest)==="cola"?{op:"queue"}:lower(dest)==="favoritos"?{op:"favorite"}:{op:"append",name:clean(dest)});
  }
  const queue = text.match(/^(?:a[nñ]ade|agrega|mete) a la cola (.+)$/i);
  const next = text.match(/^(?:pon|reproduce) (?:despu[eé]s|a continuaci[oó]n) (.+)$/i);
  if (queue || next) {
    const source = readSource((queue || next)[1]);
    return source ? chain(source,{op:next?"next":"queue"}) : null;
  }
  const localSearch = text.match(/^(?:busca|encuentra|mu[eé]strame) (?:en (?:mi |el |la )?(biblioteca|historial) (.+)|(.+) en (?:mi |el |la )?(biblioteca|historial))$/i);
  if (localSearch) return chain({source:lower(localSearch[1] || localSearch[4])==="historial"?"history":"library",
    topic:localSearch[2] || localSearch[3]},tail.length ? null : {op:"show"});
  const queueMove = text.match(/^mueve (?:el |la )?(?:elemento |pista |v[ií]deo )?(\d+) de la cola a la posici[oó]n (\d+)$/i);
  if (queueMove) return chain({source:"queue"},{op:"reorder",index:Number(queueMove[1]),to:Number(queueMove[2])});
  const replace = text.match(/^(?:reemplaza|sustituye|cambia) la cola (?:por|con) (.+)$/i);
  if (replace) {
    const source=readSource(replace[1]);
    return source ? chain(source,{op:"replace"}) : planIntent({invalid:true});
  }
  if (/^(?:lee|dime|mu[eé]strame) (?:los )?subt[ií]tulos(?: actuales| de ahora)?$/i.test(text)) return chain({source:"captions"},{op:"show"});
  const start = text.match(/^(?:pon(?:me)?|reproduce) (.+)$/i);
  if (start && tail.length) {
    const source=readSource(start[1]);
    if (source) return chain(source,{op:"play"});
  }
  const search = text.match(/^(?:busca|mu[eé]strame|ense[nñ]ame|dame) (.+)$/i);
  if (search && (tail.length || /^(?:mis? |la |el )?(?:cola|historial|biblioteca|recomendaciones|playlist |lista )/i.test(search[1]))) {
    const source = readSource(search[1]);
    if (source) return chain(source,tail.length ? null : {op:"show"});
  }
  if (/^(?:qu[eé] (?:hay|tengo) en (?:mi |la )?cola|ver cola)$/i.test(text)) return chain({source:"queue"},{op:"show"});
  if (/^(?:contin[uú]a|retoma|reanuda) (?:la sesi[oó]n|donde lo dej[eé]|lo que estaba viendo)$/i.test(text)) return chain({source:"session"},{op:"resume"});
  if (/^(?:mu[eé]strame|dime|enumera|ver) (?:los )?cap[ií]tulos(?: del v[ií]deo)?$/i.test(text)) return chain({source:"chapters"},{op:"show"});
  const open = text.match(/^(?:abre|visita|ve al?) (?:el )?canal (?:de )?(.+)$/i);
  if (open) return chain({source:"videos",channel:open[1]},{op:"open"});
  return null;
}

const sources = new Set(["current","results","queue","playlist","history","recommendations","library","videos","music","empty","session","chapters","captions"]);
const actions = new Set(["volume","timer","create","append","favorite","queue","next","play","show","rename","move","remove","resume","open","reorder","replace"]);
const positive = n => Number.isInteger(n) && n>0;
const validName = s => typeof s === "string" && s.trim().length > 0 && s.length <= 120 && !/[\r\n]/.test(s);
const fields = new Set(["source","steps","count","index","minMinutes","maxMinutes","channel","topic","tab","sort","recency","playlist","unseen","excludeShorts"]);
export function validateMediaPlan(p) {
  if (!p || !sources.has(p.source) || !Array.isArray(p.steps) || !p.steps.length || p.steps.length>4
      || Object.keys(p).some(k=>!fields.has(k))) invalid("No entendí la secuencia. Indica el contenido y qué quieres hacer con él.");
  if (p.count !== undefined && (!positive(p.count) || p.count>50)) invalid("Puedo preparar entre 1 y 50 elementos.");
  if (p.index !== undefined && (!positive(p.index) || p.source!=="results")) invalid("Número de opción no válido.");
  for (const k of ["minMinutes","maxMinutes"]) if (p[k] !== undefined && !positive(p[k])) invalid("La duración debe estar en minutos.");
  if (p.minMinutes >= p.maxMinutes) invalid("Los límites de duración son incompatibles.");
  for (const k of ["unseen","excludeShorts"]) if (p[k] !== undefined && typeof p[k]!=="boolean") invalid("Filtro no válido.");
  if (p.source==="playlist" && !validName(p.playlist)) invalid("Falta el nombre de la playlist.");
  if (p.channel !== undefined && (!validName(p.channel) || p.source!=="videos")) invalid("Canal no válido.");
  if (p.topic !== undefined && (typeof p.topic!=="string" || p.topic.length>300)) invalid("Tema no válido.");
  if ((p.source==="videos" && !p.channel || p.source==="music") && !validName(p.topic)) invalid("Falta el tema de búsqueda.");
  if (p.source!=="videos" && (p.tab || p.recency)) invalid("Ese filtro requiere una búsqueda de vídeos.");
  if (p.sort && !["newest","relevance"].includes(p.sort) || p.tab && !["videos","streams","shorts"].includes(p.tab)
      || p.recency && !["today","yesterday","week","month","thisWeek","thisMonth"].includes(p.recency)) invalid("Filtro de búsqueda no válido.");
  const seen = new Set();
  for (const [index,s] of p.steps.entries()) {
    if (!s || !actions.has(s.op) || Object.keys(s).some(k=>!["op","name","index","to","level","minutes"].includes(k))) invalid("Herramienta desconocida.");
    if (["create","append","rename"].includes(s.op) && !validName(s.name)) invalid("Falta el nombre de la playlist.");
    if (s.op==="volume" && (!Number.isInteger(s.level) || s.level<0 || s.level>100)) invalid("Indica un volumen del 0 al 100.");
    if (s.op==="timer" && (!positive(s.minutes) || s.minutes>480)) invalid("Indica entre 1 y 480 minutos.");
    if (seen.has(s.op)) invalid("La secuencia contiene una acción repetida.");
    seen.add(s.op);
    if (["queue","next","play"].includes(s.op) && p.steps.slice(index+1).some(t=>!["volume","timer"].includes(t?.op))) invalid("Solo se puede ajustar el volumen o el temporizador después de iniciar la reproducción o modificar la cola.");
    if (s.op==="show" && index!==p.steps.length-1) invalid("La presentación debe ir al final.");
    if (["rename","move","remove"].includes(s.op) && (p.source!=="playlist" || p.steps.length!==1)) invalid("Edita una sola playlist por petición.");
    if (["move","remove"].includes(s.op) && (!positive(s.index) || s.op==="move" && !positive(s.to))) invalid("Indica las posiciones de la playlist.");
    if (s.op==="reorder" && (p.source!=="queue" || !positive(s.index) || !positive(s.to) || p.steps.length!==1) || s.op==="replace" && p.steps.length!==1) invalid("Indica una operación válida de cola.");
    if (s.op==="open" && (!p.channel || p.steps.length!==1) || s.op==="resume" && (p.source!=="session" || p.steps.length!==1)) invalid("Acciones incompatibles.");
  }
  if (p.steps.every(s=>["volume","timer"].includes(s.op))) invalid("Falta la acción de contenido.");
  if (p.source==="empty" && (p.steps.length!==1 || !seen.has("create"))
    || p.source==="session" && !seen.has("resume") || ["chapters","captions"].includes(p.source) && (p.steps.length!==1 || !seen.has("show"))) invalid("Falta contenido para esa acción.");
  return p;
}

function findPlaylist(lists,name) {
  const hits = lists.filter(pl=>lower(pl.name)===lower(name));
  if (hits.length>1) invalid("Hay varias playlists llamadas «"+name+"». Renombra una para distinguirlas.");
  return hits[0];
}
function requireList(lists,name) {
  const pl = findPlaylist(lists,name);
  if (!pl?.id) invalid("No encuentro la playlist «"+name+"».");
  return pl;
}
const catalogue = async env => {
  const res = await env.api.get("/api/playlists");
  if (!Array.isArray(res?.items)) invalid("No pude comprobar tus playlists.");
  env.state.playlists = res.items;
  return res.items;
};
const normalized = it => ({...it,url:it.mediaUrl || it.url || it.path || it.target,channel:it.channel || it.artist || ""});
const distinct = items => {
  const seen = new Set();
  return items.filter(it=>{
    if (!it.url || seen.has(it.url) || ["channel","playlist"].includes(it.resultType)) return false;
    seen.add(it.url);
    return true;
  });
};
function describe(step) {
  switch (step.op) {
    case "volume": return "ajustar el volumen al "+step.level+" %";
    case "timer": return "activar un temporizador de "+step.minutes+" minutos";
    case "create": return "crear «"+step.name+"»";
    case "append": return "añadir a «"+step.name+"»";
    case "favorite": return "guardar en Favoritos";
    case "queue": return "añadir al final de la cola";
    case "next": return "poner a continuación";
    case "play": return "reproducir desde el primero";
    case "show": return "mostrar resultados";
    case "open": return "abrir canal";
    case "reorder": return "mover la posición "+step.index+" de la cola a la "+step.to;
    case "replace": return "reemplazar la cola e iniciar la reproducción";
    case "resume": return "reanudar la sesión";
    case "rename": return "renombrar a «"+step.name+"»";
    case "remove": return "quitar el elemento "+step.index;
    case "move": return "mover el elemento "+step.index+" a la posición "+step.to;
  }
}
const label = it => it.title || it.channel || "Sin título";
const signature = pl => JSON.stringify([pl.id,pl.name,pl.items.map(it=>it.url)]);
const confirm = (message, prepared) => ({ok:true,analyzedReply:message+" ¿Confirmas?",pending:{prepared}});

export async function prepareMediaPlan(raw,env,fromModel=false) {
  if (!fromModel && raw?.steps?.[0]?.op==="create" && raw.steps[0].name==="") {
    return {ok:true,analyzedReply:"¿Cómo quieres llamar a la playlist?",pending:{unnamed:raw}};
  }
  const p = validateMediaPlan(raw);
  const {state,last} = env;
  const lists = p.source==="playlist" || p.steps.some(s=>["create","append","favorite"].includes(s.op)) ? await catalogue(env) : [];
  const origin = p.source==="playlist" ? requireList(lists,p.playlist) : null;
  const op = p.steps[0].op;
  const edit = ["rename","move","remove"].includes(op);
  const snapshots = {};
  if (origin) snapshots[origin.id] = signature(origin);
  for (const s of p.steps) {
    if (["create","rename"].includes(s.op) && findPlaylist(lists,s.name)) invalid("Ya existe «"+s.name+"». Usa otro nombre o pide añadir elementos.");
    if (s.op==="append" || s.op==="favorite") {
      const pl = s.op==="append" ? requireList(lists,s.name) : findPlaylist(lists,"Favoritos");
      if (pl) snapshots[pl.id]=signature(pl);
    }
  }
  if (edit && ["move","remove"].includes(op)) {
    const s=p.steps[0];
    if (s.index>origin.items.length || s.to>origin.items.length) invalid("La posición no existe en «"+origin.name+"».");
  }
  let pool = [],channelId;
  switch (p.source) {
    case "videos": {
      const found = await env.videos(p);
      if (found.message) return {ok:true,analyzedReply:found.message,pending:{channelPlan:p,fromModel}};
      pool = found.items;
      channelId = found.channelId;
      break;
    }
    case "music": pool = await env.music(p.topic); break;
    case "results": pool = last?.candidates || []; break;
    case "library": pool = state.library || []; break;
    case "history": pool = state.history || []; break;
    case "recommendations": pool = state.recommendations || []; break;
    case "queue": pool = state.player.queue || []; break;
    case "current": pool = [state.player.current]; break;
    case "playlist": pool = origin.items; break;
    case "captions": {
      const caption=await env.captions();
      if (!caption) invalid("No hay subtítulos disponibles en este momento.");
      return {ok:true,analyzedReply:caption};
    }
    case "chapters": {
      const chapters = state.player.details?.chapters || [];
      if (!chapters.length) invalid("Este vídeo no tiene capítulos disponibles.");
      return {ok:true,analyzedReply:chapters.slice(0,15).map(ch=>{
        const secs=Math.floor(Number(ch.startTime ?? ch.start_time ?? ch.start) || 0);
        return Math.floor(secs/60)+":"+String(secs%60).padStart(2,"0")+" "+ch.title;
      }).join("\n")};
    }
  }
  if (p.index) pool=[pool[p.index-1]];
  const terms = ["history","library","recommendations"].includes(p.source) ? fold(p.topic).split(/\s+/).filter(Boolean) : [];
  const eligible = distinct(pool.filter(Boolean).map(normalized)).filter(it=>{
    const seconds = Number(it.duration || it.durationSecs);
    if ((p.minMinutes || p.maxMinutes) && (!Number.isFinite(seconds) || seconds<=0)) return false;
    if (seconds <= p.minMinutes*60 || seconds >= p.maxMinutes*60 || p.unseen && env.watched(it)) return false;
    if (p.excludeShorts && (it.resultType==="short" || it.url.includes("/shorts/"))) return false;
    return terms.every(t=>fold([it.title,it.channel].join(" ")).includes(t));
  });
  if (!p.count && eligible.length>50 && !edit && !["show","reorder","open"].includes(op)) invalid("Hay más de 50 elementos. Indica cuántos quieres usar, hasta 50.");
  const items = eligible.slice(0,p.count || 50);
  if (!items.length && !edit && !["open","resume"].includes(op) && p.source!=="empty") invalid("No encontré elementos que cumplan todos los filtros. No hice cambios.");
  if (op==="open" && !channelId) invalid("No pude confirmar el canal.");
  if (op==="reorder" && (p.steps[0].index>pool.length || p.steps[0].to>pool.length)) invalid("Esa posición no existe en la cola.");
  const queueKey = ["replace","reorder"].includes(op) ? JSON.stringify(state.player.queue.map(it=>it.url)) : null;
  const prepared={p,items,channelId,snapshots,queueKey};
  const short = p.count && items.length<p.count;
  if (short || fromModel || edit || queueKey) {
    const summary = [short ? "Encontré "+items.length+" de "+p.count+"." : "",origin ? "Playlist «"+origin.name+"»." : "",
      p.channel ? "Canal "+p.channel+"." : "", edit ? origin.items[p.steps[0].index-1]?.title : "",
      items.length && !edit ? items.length+" elemento(s): "+items.slice(0,3).map(label).join(", ")+(items.length>3?"…":".") : "",
      "Voy a "+p.steps.map(describe).join(" y ")+"."
    ].filter(Boolean).join(" ");
    return confirm(summary,prepared);
  }
  return executeMediaPlan(prepared,env);
}

export async function executeMediaPlan({p,items,channelId,snapshots,queueKey},env) {
  const {api,state} = env;
  const done = [];
  let writes = false;
  const playlistWork = p.steps.some(s=>["create","append","favorite","remove","move","rename"].includes(s.op));
  if (queueKey && queueKey!==JSON.stringify(state.player.queue.map(it=>it.url))) invalid("La cola ha cambiado. Vuelve a pedir la operación.");
  if (state.party?.active && p.steps.some(s=>["queue","next","play","resume","reorder","replace"].includes(s.op))) invalid("La sesión compartida está activa. Usa sus controles de reproducción y cola.");
  const lists = playlistWork || Object.keys(snapshots).length ? await catalogue(env) : [];
  for (const [id,expected] of Object.entries(snapshots)) {
    const pl=lists.find(it=>String(it.id)===id);
    if (!pl || signature(pl)!==expected) invalid("La playlist cambió desde la consulta. Vuelve a pedir la operación.");
  }
  const entries = items.map(it=>env.entry(it));
  try {
    for (const s of p.steps) {
      const name = s.op==="favorite" ? "Favoritos" : s.name;
      if (["create","append","favorite"].includes(s.op)) {
        const existing = findPlaylist(lists,name);
        if (s.op==="create" && existing) invalid("Ya existe «"+name+"».");
        if (s.op==="create" || s.op==="favorite" && !existing) {
          writes=true;
          const pl=await api.post("/api/playlists",{name,items:entries});
          if (!pl?.id || !Array.isArray(pl.items)) invalid("No pude verificar la creación de la playlist.");
          done.push("Creé «"+name+"» con "+pl.items.length+" elemento(s).");
          if (pl.items.length!==entries.length) invalid("El contenido guardado difiere de la selección.");
        } else {
          const pl=requireList(lists,name);
          const extra=entries.filter(it=>!pl.items.some(old=>old.url===it.url));
          let added=0;
          for (const item of extra) {
            writes=true;
            try { await api.post("/api/playlists/"+encodeURIComponent(pl.id)+"/items",item); }
            catch (err) { invalid("Se añadieron "+added+" de "+extra.length+" a «"+name+"». "+err.message); }
            added++;
          }
          done.push(added ? "Añadí "+added+" a «"+name+"»." : "Ya estaban en «"+name+"».");
        }
      } else if (["rename","move","remove"].includes(s.op)) {
        const pl=requireList(lists,p.playlist);
        const base="/api/playlists/"+encodeURIComponent(pl.id);
        writes=true;
        if (s.op==="rename") {
          if (findPlaylist(lists,name)) invalid("Ya existe «"+name+"».");
          await api.patch(base,{name});
          done.push("Renombré «"+pl.name+"» a «"+name+"».");
        } else if (s.op==="remove") {
          await api.post(base+"/items/remove",{url:pl.items[s.index-1].url});
          done.push("Quité el elemento "+s.index+" de «"+pl.name+"».");
        } else {
          const urls=pl.items.map(it=>it.url);
          urls.splice(s.to-1,0,urls.splice(s.index-1,1)[0]);
          await api.post(base+"/items/reorder",{urls});
          done.push("Reordené «"+pl.name+"».");
        }
      } else if (s.op==="volume" || s.op==="timer") {
        await env.control(s);
        done.push(s.op==="volume" ? "Volumen al "+s.level+" %." : "Temporizador de "+s.minutes+" minutos.");
      } else if (s.op==="reorder") {
        await env.reorder(s.index-1,s.to-1);
        done.push("Reordené la cola.");
      } else if (s.op==="play" || s.op==="replace") {
        const music = ["music","library","playlist"].includes(p.source) || items.every(it=>it.source==="music" || it.kind==="audio");
        await env.play(entries,music ? "music" : "search");
        done.push("Abro «"+label(items[0])+"».");
      } else if (s.op==="queue" || s.op==="next") {
        await env.enqueue(entries,s.op==="next");
        done.push("Añadí "+entries.length+(s.op==="next"?" a continuación.":" al final de la cola."));
      } else if (s.op==="open") {
        await env.open(channelId,p.channel);
        done.push("Abrí el canal "+p.channel+".");
      } else if (s.op==="resume") {
        if (!await env.resume()) invalid("No hay una sesión guardada para continuar.");
        done.push("Retomé la sesión guardada.");
      } else if (s.op==="show") {
        return env.show(items,p,done);
      }
    }
    return {ok:true,analyzedReply:done.join(" ")};
  } catch (err) {
    return {ok:false,message:[...done,err.message || "La acción falló."].join(" ")};
  } finally {
    if (writes) await catalogue(env).catch(()=>{});
  }
}
