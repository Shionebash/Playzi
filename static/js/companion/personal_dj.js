// Personal DJ. Local decisions only: the model cannot persist feedback or change preferences.
const clean = s => String(s ?? "").trim().replace(/^[¿¡"«]+|[?!.,»"]+$/g,"").replace(/\s+/g," ");
const norm = s => clean(s).normalize("NFD").replace(/\p{M}/gu,"").toLowerCase();
const artistKey = s => String(s || "").trim().toLowerCase().replace(/\s+/g," ").replace(/ - topic$/,"");
const modes = {asistente:"assistant",dj:"dj",companero:"companion",companera:"companion",explorador:"explorer",silencioso:"silent"};
const labels = {assistant:"Asistente",dj:"DJ",companion:"Compañero",explorer:"Explorador",silent:"Silencioso"};
const intent = (op, args={}) => ({intent:"personal_dj",args:{op,...args},confidence:1});
const answer = analyzedReply => ({ok:true,analyzedReply});
const fail = message => ({ok:false,message});
export function itemKey(it) {
  if (it?.itemKey) return it.itemKey;
  const url=it?.url || it?.mediaUrl || it?.path || it?.target || "";
  const id=it?.videoId || url.match(/(?:[?&]v=|youtu\.be\/|\/shorts\/|\/live\/|\/embed\/)([\w-]{11})(?=$|[?&#/])/i)?.[1];
  return id ? "vid:"+id : url ? "url:"+url : "";
}

export function parseDj(raw) {
  const text=clean(raw), n=norm(text);
  const mode=n.match(/^(?:(?:activa|pon|cambia a|usa) (?:el )?)?modo (asistente|dj|companero|companera|explorador|silencioso)$/);
  if (mode && n!=="modo dj") return intent("settings",{patch:{mode:modes[mode[1]]}});
  if (/^(?:que (?:has aprendido|sabes) de mi|mis preferencias (?:del |de )?dj|que me gusta|como me conoces)$/.test(n)) return intent("summary");
  if (/^(?:por que (?:me )?(?:pusiste|recomendaste|has puesto|has recomendado|elegiste)(?: esto| esta| este| esta cancion| este video)?|por que (?:esta cancion|este video))$/.test(n)) return intent("why");
  if (/^(?:pausa|desactiva|reanuda|activa) (?:el )?aprendizaje(?: del dj)?$/.test(n)) return intent("learning",{paused:/^(pausa|desactiva)/.test(n)});
  if (/^(?:borra|reinicia|olvida) (?:el aprendizaje|lo aprendido)(?: del dj)?$/.test(n)) return intent("reset");
  if (/^(?:borra|restablece) (?:mis |las )?preferencias del dj$/.test(n)) return intent("clear");
  const alias=text.match(/^(?:recuerda que )?cuando (?:te )?(?:pida|diga) (.+?)[, ]+(?:normalmente )?(?:me refiero a|quiero decir) (.+)$/i);
  if (alias) return intent("alias",{name:clean(alias[1]),target:clean(alias[2])});
  const remove=text.match(/^olvida (?:el )?alias (.+)$/i);
  if (remove) return intent("alias",{name:clean(remove[1]),target:""});
  if (/^(no me recomiendes shorts|no quiero shorts|vuelve a recomendarme shorts|permite shorts)$/.test(n)) return intent("settings",{patch:{noShorts:n.startsWith("no ")}});
  if (/^(?:cuando te pida musica,? )?(?:prefiero (?:las )?versiones originales|acepta covers|permite covers)$/.test(n)) return intent("settings",{patch:{preferOriginals:n.includes("prefiero")}});
  if (/^(?:no me interrumpas mientras (?:veo videos|estoy viendo un video)|no hables durante los videos|puedes hablar durante los videos)$/.test(n)) return intent("settings",{patch:{quietVideos:!n.startsWith("puedes")}});
  const feedback=n.match(/^(?:pon(?:me)? |recomiendame )?(mas|menos) (?:como (?:esta|esto|este)|de este (artista|canal|creador))$/);
  if (feedback && !["mas como esta","mas como este"].includes(n)) return intent("feedback",{signal:feedback[1]==="mas"?"more":"less",artist:!!feedback[2]});
  if (/^(?:me gusta (?:esta cancion|este video|esto)|no me gusta (?:esta cancion|este video|esto))$/.test(n)) return intent("feedback",{signal:n.startsWith("no")?"less":"more"});
  const block=n.match(/^(no (?:me )?(?:vuelvas a recomendar|recomiendes)|vuelve a recomendarme|olvida mi valoracion de) (?:mas )?(?:a )?(este artista|este canal|esta cancion|este video|esto)$/);
  if (block) return intent("feedback",{signal:block[1].startsWith("no")?"exclude":"clear",artist:/artista|canal/.test(block[2])});
  const artist=text.match(/^(no me recomiendes|vuelve a recomendarme|ponme m[aá]s de|ponme menos de) (?:al |a |el )?(?:canal |artista )?(.+)$/i);
  if (artist) return intent("feedback",{signal:({"no me recomiendes":"exclude","vuelve a recomendarme":"clear","ponme mas de":"more","ponme menos de":"less"})[norm(artist[1])],name:artist[2],artist:true});
  const session=/^(?:(?:dj|oye dj),? )?(?:prepara(?:me)?|preparame|hazme|crea(?:me)?|pon(?:me)?|quiero|dame|inicia|recomiendame|sorprendeme con) (?:una |mi |un )?(?:sesion|mix personalizado|radio personalizada|dj personalizado|algo para (?:comer|cenar|trabajar|estudiar|entrenar|dormir)|algo (?:que no haya visto|de mis canales|para mi)|musica (?:para mi|segun mis gustos)|videos? (?:de mis canales|que no haya visto|para mi)|algo entretenido mientras trabajo)\b/.test(n)
    || /^(?:hoy )?quiero descubrir (?:musica|videos)\b/.test(n) || /^(?:sorprendeme|pon algo que me guste)$/.test(n);
  if (!session) return null;
  const duration=n.match(/\b(una|un|dos|tres|media|\d+)\s+(horas?|minutos?)\b/);
  const units=duration && (({una:1,un:1,dos:2,tres:3,media:0.5})[duration[1]] ?? Number(duration[1]));
  const minutes=duration ? units*(duration[2].startsWith("hora")?60:1) : null;
  const video=/\b(videos?|canales|sin musica|visto|comer|cenar|entretenido)\b/.test(n);
  const vibe=n.match(/\b(estudiar|trabajar|entrenar|dormir|relajarme|concentrarme)\b/)?.[1];
  const genre=n.match(/\b(?:musica |sesion de |sesion de musica )(japonesa|coreana|rock|pop|jazz|metal|electronica|clasica|lofi|lo-fi|reggaeton|indie|anime)\b/)?.[1];
  return intent("session",{video,minutes,vibe,genre,noMusic:n.includes("sin musica"),explore:n.includes("descubrir"),followed:n.includes("mis canales"),
    unseen:n.includes("no haya visto"),yesterday:n.includes("ayer"),preview:n.startsWith("recomiendame")});
}

export function allowsComment(settings,kind,isVideo) {
  const dj=settings?.dj || {};
  if (settings?.presenceProfile==="eco" || settings?.reactionsEnabled===false || ["silent","assistant"].includes(dj.mode)) return false;
  if (dj.quietVideos && isVideo) return false;
  if (dj.mode==="dj" || dj.mode==="explorer") return !isVideo && ["spontaneous_track_change","spontaneous_radio","spontaneous_rediscovery","spontaneous_skip","spontaneous_replay"].includes(kind);
  return true;
}

export function applyDjPreferences(parsed,settings,raw) {
  const dj=settings?.dj;
  if (!dj || !parsed?.args) return parsed;
  const args={...parsed.args};
  if (parsed.intent!=="search_video" && !(parsed.intent==="media_plan" && args.source==="videos")) return parsed;
  if (dj.noShorts && args.tab!=="shorts" && !/\bshorts?\b/i.test(raw)) args.excludeShorts=true;
  const name=args.channel || args.query;
  const alias=Object.entries(dj.aliases || {}).find(([k])=>norm(k)===norm(name))?.[1];
  if (alias && norm(raw).includes(norm(name)) && !/[@/]|(?:^|\s)(?:canal|referia|quise decir)\s|(?:sobre|acerca de|con)\s*$/i.test(norm(raw).split(norm(name))[0])) {
    args.topic=args.channel ? args.topic || "" : "";
    args.channel=alias;
    if (parsed.intent==="search_video") {
      args.query=[alias,args.topic].filter(Boolean).join(" ");
      args.structured=true;
    }
  }
  return {...parsed,args};
}

const variants=/\b(cover|remix|nightcore|slowed|sped up|karaoke|reaction|reaccion|8d|acoustic|acustico)\b/;
export function originalFirst(ranked,settings,query) {
  if (!settings?.dj?.preferOriginals || variants.test(norm(query))) return ranked;
  return [...ranked].sort((a,b)=>Number(variants.test(norm(a.item.title)))-Number(variants.test(norm(b.item.title))));
}

const vibes = {
  estudiar:/lo.?fi|study|chill|piano|instrumental|ambient|focus/,
  entrenar:/gym|workout|energy|phonk|rock|metal|dance|edm/,
  dormir:/sleep|ambient|relax|piano|calm|lluvia/,
};
const genres={japonesa:/[\u3040-\u30ff]|j[- ]?pop|j[- ]?rock|japanese|japon[eé]s|anime|vocaloid/i,coreana:/[\uac00-\ud7af]|k[- ]?pop|korean|corean/i,
  electronica:/edm|electronic|techno|house/,clasica:/classic|clasic|beethoven|mozart|bach/,lofi:/lo.?fi/};

function durationOf(it) {
  const secs=Number(it.duration || it.durationSecs);
  if (Number.isFinite(secs) && secs>0) return Math.round(secs);
  const text=String(it.durationText || "");
  return /^\d+(?::\d\d){1,2}$/.test(text) ? text.split(":").reduce((s,n)=>s*60+Number(n),0) : 0;
}

function materialize(it) {
  const url=it.url || it.mediaUrl || it.path || it.target || (it.videoId ? "https://www.youtube.com/watch?v="+it.videoId : "");
  return {...it,url,channel:it.channel || it.artist || it.sourceChannelName || "",duration:durationOf(it),thumbnail:it.thumbnail || it.thumbUrl || ""};
}

export function buildDjSession(request,state,radio,{watched=()=>false,now=new Date(),recent=[]}={}) {
  const prefs=state.companion?.settings?.dj || {};
  const explorer=request.explore || prefs.mode==="explorer";
  const history=state.history || [];
  const familiar=new Set([...history,...(state.musicLibrary?.history || [])].map(itemKey));
  const yesterday=new Date(now.getFullYear(),now.getMonth(),now.getDate()-1);
  const yesterdayArtists=new Set(history.filter(it=>new Date(it.date || it.createdAt).toDateString()===yesterday.toDateString())
    .map(it=>artistKey(it.channel)).filter(Boolean));
  const feedback=new Map((radio.djFeedback || []).map(f=>[f.itemKey || "artist:"+f.artistKey,f.signal]));
  const channelId=it=>it.channelId || (it.channelUrl || it.url || "").match(/\/channel\/([\w-]+)/)?.[1];
  const channelIds=new Set((state.channels || []).map(channelId).filter(Boolean));
  const localIds=new Set((state.channels || []).map(c=>c.id).filter(Boolean));
  const followed=new Set((state.channels || []).map(c=>artistKey(c.name || c.title)).filter(Boolean));
  const favorites=new Set([...(state.musicLibrary?.liked || []),...(state.playlists || []).filter(p=>norm(p.name)==="favoritos").flatMap(p=>p.items || [])].map(itemKey));
  const source=request.video ? [...(state.feed || []),...(state.recommendations || [])] :
    [...(radio.items || []),...(state.musicRecommendations || []),...(state.musicLibrary?.songs || []),...(state.musicLibrary?.liked || [])];
  const seen=new Set(), candidates=[];
  const vibe=vibes[request.vibe] || vibes.estudiar;
  const limit=request.minutes ? request.minutes*60 : Infinity;
  for (const row of source) {
    if (!row || !row.title || row.live || row.membersOnly || ["channel","playlist","album","artist"].includes(row.resultType)) continue;
    const it=materialize(row), id=itemKey(it), artist=artistKey(it.channel);
    if (!id || !it.url || seen.has(id) || id===itemKey(state.player?.current)) continue;
    if (prefs.noShorts && (it.resultType==="short" || it.url.includes("/shorts/"))) continue;
    const subscribed=channelId(it) ? channelIds.has(channelId(it)) : it.sourceChannelId ? localIds.has(it.sourceChannelId) : followed.has(artist);
    if (request.followed && !subscribed) continue;
    if (request.yesterday && !yesterdayArtists.has(artist)) continue;
    if (request.unseen && (watched(it) || familiar.has(id))) continue;
    if (request.minutes && (!it.duration || it.duration>limit)) continue;
    const trackVote=feedback.get(id), artistVote=feedback.get("artist:"+artist);
    if ([trackVote,artistVote,it.feedback].includes("exclude")) continue;
    const text=norm([it.title,it.channel,it.genre].join(" "));
    if (request.noMusic && (it.isMusic || it.url.includes("music.youtube.com") || /\b(music|musica|song|track|videoclip|official audio|lyrics|official video|cancion)\b/.test(norm([it.title,it.kind,it.source,it.category].join(" "))))) continue;
    if (request.genre) {
      const matches=Object.hasOwn(genres,request.genre) ? genres[request.genre].test(text) : text.split(/[^a-z0-9-]+/).includes(request.genre);
      if (!matches) continue;
    }
    seen.add(id);
    const reasons=[];
    let score=Number(it.score)||0;
    if (score>0 && it.reason) reasons.push(it.reason);
    const affinity=Number(radio.djAffinity?.[artist]) || 0;
    score+=affinity;
    if (affinity>0) reasons.push("sueles terminar contenido de "+it.channel);
    if (favorites.has(id)) {score+=4;reasons.push("está en tus favoritos");}
    if (subscribed) {score+=2;reasons.push("sigues a "+it.channel);}
    if (request.vibe && vibe.test(text)) {score+=9;reasons.unshift("encaja con tu sesión para "+request.vibe);}
    if (request.yesterday) reasons.unshift("escuchaste a "+it.channel+" ayer");
    if (prefs.preferOriginals && !request.video && variants.test(text)) score-=12;
    if (explorer && !familiar.has(id) && !it.signals?.includes("high_completion")) {
      score+=12;reasons.unshift("no aparece en tu historial reciente");
    }
    if (recent.includes(id)) score-=10;
    const vote=trackVote || artistVote || it.feedback;
    if (vote==="more") {score+=24;reasons.unshift("pediste más contenido como este");}
    if (vote==="less") score-=24;
    candidates.push({it,id,artist,score,reason:reasons[0] || "aporta variedad a la selección"});
  }
  candidates.sort((a,b)=>b.score-a.score);
  const selected=[];
  let total=0;
  while (candidates.length && selected.length<50) {
    const fits=c=>c.it.duration+total<=limit;
    let idx=candidates.findIndex(c=>fits(c) && (!c.artist || selected.at(-1)?.artist!==c.artist) && c.score>=candidates[0].score-8);
    if (idx<0) idx=candidates.findIndex(fits);
    if (idx<0) break;
    const [pick]=candidates.splice(idx,1);
    selected.push(pick);
    total+=pick.it.duration;
    if (!request.minutes && selected.length>=(request.video?5:15)) break;
  }
  return {selected,total};
}

function settingsReply(prefs,patch) {
  if (patch.mode) return "Modo "+labels[prefs.mode]+" activado.";
  if ("noShorts" in patch) return prefs.noShorts ? "Evitaré los shorts salvo que los pidas." : "Puedo volver a incluir shorts.";
  if ("quietVideos" in patch) return prefs.quietVideos ? "Evitaré comentarios mientras ves vídeos." : "He permitido los comentarios durante los vídeos.";
  return prefs.preferOriginals ? "Daré prioridad a las versiones originales." : "Puedo volver a incluir versiones alternativas sin penalizarlas.";
}

export function createPersonalDj({state,api,apply,play,show,watched,invalidateRadio}) {
  let picks=new Map(), recent=[];
  const settings=()=>state.companion?.settings || {};
  const radio=()=>api.get("/api/music/local-radio?limit=100");
  const save=async patch=>{
    const response=await api.post("/api/companion/settings",{dj:patch});
    if (!response?.settings?.dj) throw new Error("No pude verificar los ajustes del DJ.");
    apply(response);
    return response.settings.dj;
  };
  const updateRadio=async (action,body)=>{
    const next=await api.post("/api/music/local-radio/"+action,body);
    invalidateRadio?.(next);
  };
  const reasonFor=it=>picks.get(itemKey(it));
  function transition(it) {
    const pick=reasonFor(it);
    if (!pick) return "";
    return "Ahora suena «"+it.title+"»"+(it.channel?" de "+it.channel:"")+". La elegí porque "+pick.reason+".";
  }
  async function run(args,confirmed=false) {
    const prefs=settings().dj || {};
    const current=state.player?.current;
    switch (args.op) {
      case "settings": {
        const next=await save(args.patch);
        return answer(settingsReply(next,args.patch));
      }
      case "alias": {
        if (!args.name || args.name.length>80 || args.target.length>80 || /[@/]/.test(args.name)) return fail("Usa un nombre corto para el alias.");
        const aliases={...prefs.aliases};
        const k=args.name.toLowerCase();
        if (!args.target) delete aliases[k];
        else {
          if (!Object.hasOwn(aliases,k) && Object.keys(aliases).length>=32) return fail("Hay 32 alias. Olvida uno antes de añadir otro.");
          Object.defineProperty(aliases,k,{value:args.target,enumerable:true,configurable:true});
        }
        await save({aliases});
        return answer(args.target ? "Cuando pidas vídeos de "+args.name+", buscaré "+args.target+"." : "Olvidé el alias "+args.name+".");
      }
      case "learning":
        await updateRadio("learning",{paused:args.paused});
        return answer(args.paused ? "Pausé el aprendizaje del DJ y de la radio local. Se conservan tus preferencias." : "El DJ y la radio local vuelven a aprender de tus escuchas.");
      case "reset":
      case "clear": {
        const inferred=args.op==="reset";
        if (!confirmed) return {...answer(inferred
          ? "¿Reinicio el aprendizaje del DJ y la radio local? Conservaré el historial, los favoritos y tus valoraciones."
          : "¿Restablezco el modo, los filtros y los alias del DJ? Las valoraciones de la radio se conservan."),pending:{djAction:args.op}};
        if (inferred) await updateRadio("reset",{keepFeedback:true});
        else await save({mode:"companion",aliases:{},noShorts:false,preferOriginals:false,quietVideos:false});
        recent=[];picks.clear();
        return answer(inferred?"Reinicié el aprendizaje del DJ y la radio local.":"Restablecí los ajustes y alias del DJ.");
      }
      case "feedback": {
        const artist=args.artist ? args.name || current?.channel || current?.artist : "";
        const id=args.artist ? "" : itemKey(current);
        if (!artist && !id) return fail("Dime el nombre del artista o reproduce algo primero.");
        await updateRadio("feedback",{itemKey:id,artistKey:artist,signal:args.signal});
        const target=artist || current.title || "esta pista";
        return answer(({more:"Daré más prioridad a ",less:"Daré menos prioridad a ",exclude:"Dejaré de recomendar ",clear:"Quité la valoración de "})[args.signal]+"«"+target+"».");
      }
      case "why": {
        const pick=reasonFor(current);
        return pick ? answer("Elegí «"+current.title+"» porque "+pick.reason+".")
          : answer("No tengo una selección del DJ asociada a la reproducción actual.");
      }
      case "summary": {
        const data=await radio();
        const top=Object.entries(data.djAffinity || {}).filter(([,n])=>n>0).sort((a,b)=>b[1]-a[1]).slice(0,4);
        const names=top.map(([key])=>data.items?.find(it=>it.artistKey===key)?.channel || key);
        const aliases=Object.entries(prefs.aliases || {}).map(([k,v])=>k+" → "+v);
        const filters=[prefs.noShorts && "sin shorts",prefs.preferOriginals && "prioridad a originales",prefs.quietVideos && "sin comentarios en vídeos"].filter(Boolean);
        const votes=(data.djFeedback || []).filter(f=>f.artistKey).map(f=>f.artistKey+" ("+({more:"más",less:"menos",exclude:"excluido"})[f.signal]+")");
        return answer(["Modo "+(labels[prefs.mode] || "Compañero")+". Aprendizaje "+(data.learningPaused?"en pausa":"activo")+".",
          names.length?"Sueles terminar contenido de "+names.join(", ")+".":"Aún no tengo afinidades claras.",
          filters.length?"Preferencias: "+filters.join(", ")+".":"",
          aliases.length?"Alias: "+aliases.join(", ")+".":"",
          votes.length?"Valoraciones: "+votes.slice(0,6).join(", ")+".":"",
          "Valoraciones de pistas: "+(data.djFeedback || []).filter(f=>f.itemKey).length+"."].filter(Boolean).join(" "));
      }
      case "session": {
        if (state.party?.active) return fail("Sal de la sesión compartida para iniciar tu selección personal.");
        if (args.minutes!=null && (!(args.minutes>0) || args.minutes>480)) return fail("Elige una duración de hasta ocho horas.");
        const data=await radio();
        const {selected,total}=buildDjSession(args,state,data,{watched,recent});
        if (!selected.length) return fail("No encontré contenido que encaje en tu selección. Prueba con otro estilo o duración.");
        const items=selected.map(p=>p.it);
        const duration=total && items.every(it=>it.duration) ? " ("+Math.round(total/60)+" min)" : "";
        const unit=args.video ? [" vídeo"," vídeos"] : [" pista"," pistas"];
        const intro="Preparé "+items.length+unit[Number(items.length>1)]+duration+".";
        if (state.party?.active) return fail("La sesión compartida está activa.");
        if (!args.preview) await play(items,args.video?"search":"music");
        picks=new Map(selected.map(p=>[p.id,p]));
        recent=[...picks.keys(),...recent].slice(0,50);
        if (args.preview) return show(items,args.video,intro);
        const first=selected[0];
        const short=args.minutes && total < args.minutes*54 ? " No encontré suficiente contenido para cubrir todo el tiempo." : "";
        if (prefs.mode==="silent") return answer(intro+short);
        return answer(intro+" Empiezo con «"+first.it.title+"» porque "+first.reason+"."+short);
      }
      default:return fail("No entendí la petición del DJ.");
    }
  }
  return {run,transition};
}
