import test from "node:test";
import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import { parseAssistantCommand } from "../static/js/companion/assistant_router.js";
import { channelVideos, validVideo, videoPlan, resumeVideoRequest } from "../static/js/companion/video_plan.js";

const main = "UC" + "a".repeat(22);
const sibling = "UC" + "b".repeat(22);
const url = id => "https://www.youtube.com/channel/" + id;
const video = (title, id = main, publishedTimeText = "hace 1 día") =>
  ({ title, url: "https://youtube.com/watch?v=" + title, channelUrl: url(id), publishedTimeText });
const now = new Date(2026, 11, 26, 12);
const channels = ["Willyrex", "Ibai", "ElRubius", "Gaming"];

for (const [text, expected] of [
  ["hay videos recientes interesantes de TheWillyrex?", {channel:"TheWillyrex",topic:"",sort:"newest",recency:"week",autoPlay:false,presentCards:true}],
  ["hay videos nuevos en el canal de TheWillyrex?", {channel:"TheWillyrex",topic:"",sort:"newest",recency:"week",autoPlay:false,presentCards:true}],
  ["Pon el último vídeo de The Willyrex", { channel:"The Willyrex", sort:"newest", recency:null, autoPlay:true }],
  ["Pon vídeos del canal TheWillyrex", { channel:"TheWillyrex", autoPlay:true }],
  ["Pon el último vídeo de @IbaiLive", { channel:"@IbaiLive", autoPlay:true }],
  ["Busca vídeos del canal Ibai Live sobre Minecraft", { channel:"Ibai Live", topic:"Minecraft", autoPlay:false }],
  ["Busca vídeos de Ibai Live", { channel:"Ibai Live" }],
  ["Busca vídeos sobre Ibai", { channel:null, topic:"Ibai", autoPlay:false }],
  ["¿Qué subió ayer Luisito Comunica?", { channel:"Luisito Comunica", recency:"yesterday", autoPlay:false }],
  ["Pon vídeos de Ibai de ayer", { channel:"Ibai", recency:"yesterday" }],
  ["Pon un vídeo de Minecraft del canal de Ibai", { channel:"Ibai", topic:"Minecraft" }],
  ["Pon el último directo de Ibai", { tab:"streams", recency:null }],
  ["Pon el penúltimo vídeo de ElRubiusOMG", { channel:"ElRubiusOMG", sort:"previous" }],
  ["Ponme el último vídeo de TheWillyrex sobre Minecraft, pero que no sea un short.", { channel:"TheWillyrex", topic:"Minecraft", excludeShorts:true }],
  ["Busca vídeos del canal Un Nombre De Canal Largo Gaming", { channel:"Un Nombre De Canal Largo Gaming" }],
  ["Pon el último short de @ibai_live", { channel:"@ibai_live", tab:"shorts" }],
  ["¿Puedes ponerme el último video del canal de The Willyrex?", {channel:"The Willyrex", autoPlay:true}],
  ["¿Hay algún vídeo nuevo de Ibai Live?", {channel:"Ibai Live", autoPlay:false}],
  ["Mira si ha subido algo nuevo The Willyrex", {channel:"The Willyrex", autoPlay:false}],
  ["¿Qué vídeos ha subido Ibai Live esta semana?", {channel:"Ibai Live", recency:"thisWeek"}],
  ["¿Ha subido algo Ibai Live?", {channel:"Ibai Live"}],
  ["Pon el vídeo más reciente de TheWillyrex", {channel:"TheWillyrex", recency:null, sort:"newest"}],
  ["Busca vídeos de TheWillyrex de los últimos 7 días", {channel:"TheWillyrex", recency:"week"}],
  ["Pon el vídeo de ayer de Ibai", {channel:"Ibai",recency:"yesterday"}],
  ["Pon lo último de Ibai", {channel:"Ibai", sort:"newest"}],
  ["Busca vídeos de Ibai de Minecraft", { channel:"Ibai", topic:"Minecraft" }],
  ["Busca vídeos de Minecraft", { channel:null, topic:"Minecraft" }],
]) test(text, () => {
  const parsed = parseAssistantCommand(text, {channels});
  assert.equal(parsed.intent, "search_video");
  const plan = videoPlan(parsed.args);
  for (const [field, value] of Object.entries(expected)) assert.equal(field==="presentCards" ? parsed.args.presentCards : plan[field], value, field);
});

test("calendar windows never expand, unknown dates fail closed", () => {
  for (const [recency, label, expected] of [
    ["today","hace 1 día",false], ["today","3 hours ago",true],
    ["yesterday","hace 2 días",false], ["yesterday","hace 14 horas",true],
    ["dayBeforeYesterday","2 days ago",true], ["today","",false],
    ["thisWeek","hace 6 días",false], ["lastWeek","hace 6 días",true],
    ["thisMonth","hace 25 días",true], ["day","hace 25 horas",false],
    [null,"hace 3 meses",true]
  ]) assert.equal(validVideo(video("a",main,label), {recency},now), expected, recency + label);
});

test("no exact channel in discovery, no fallback to a similar creator", async () => {
  const plan = { channel:"TheWillyrex" };
  const found = await channelVideos(plan, [], async path => {
    assert.match(path,/^\/api\/search/);
    return { items:[{ ...video("TheWillyrex"), channel:"Willyrex" }] };
  });
  assert.match(found.message, /@usuario/);
  assert.equal(found.items, undefined);
});

test("discovery verifies the resolved ID and the name before accepting uploads", async () => {
  for (const [channelId, name] of [[sibling,"TheWillyrex"],[main,"Willyrex"],[main,"TheWillyrex"]]) {
    const found = await channelVideos({ channel:"The Willyrex", tab:"videos" }, [], async path =>
      path.startsWith("/api/search") ? { items:[{...video("a"),channel:"TheWillyrex"}] }
        : { name, channelId, items:[video("a")] });
    assert.equal(found.items?.length || 0, +(channelId === main && name === "TheWillyrex"));
  }
});

test("clarification expires and cannot consume unrelated speech", () => {
  const pending = { plan:{ topic:"Minecraft" }, timestamp:0 };
  assert.equal(resumeVideoRequest(pending,"@Ibai",120001),null);
  assert.equal(resumeVideoRequest(pending,"pausa",1),null);
  assert.equal(resumeVideoRequest(pending,url(main),1).args.channel,main);
});

test("chat bridge validates before queueing, cards, retry and clarification", async t => {
  const played = [], calls = [];
  const state = { player:{}, feed:[], channels:[
    ...Array.from({length:35},(_,i)=>({name:"Other"+i})),
    {name:"Ibai",url:url(sibling)}, {name:"Ibai Live",url:url(main)}
  ], companion:{settings:{assistant:{llm:{enabled:true}}}} };
  let items = [video("Minecraft con Ibai Live", sibling), video("Viaje a Madrid"),
    video("Minecraft antiguo",main,"hace 4 meses"),video("Minecraft reciente",main,"hace 2 días")];
  let llmReply = {};
  const resets=[];
  const saved=[];
  let localHabits=null;
  let failSaving=false;
  const resumed=[];
  const api = {
    async get(path) {
      if (path === "/api/companion/habits") return localHabits;
      calls.push(path);
      if (path.startsWith("/api/music/local-radio?")) return {items:[{title:"Sesión",url:"https://youtu.be/abcdefghijk",durationSecs:130}]};
      if (path==="/api/playlists") return {items:structuredClone(saved)};
      if (path.startsWith("/api/search")) return {items:[video("Entrevista sobre Ibai",sibling)]};
      assert.match(path,/^\/api\/channel/);
      if (decodeURIComponent(path).includes(url(sibling))) {
        return {channelId:sibling,name:"Ibai",tab:"videos",items:[video("Minecraft de Ibai",sibling)]};
      }
      return {channelId:main,name:state.channels.find(c=>c.url===url(main)).name,handle:"@IbaiLive",tab:"videos",items};
    },
    async post(path,body) {
      if (path.endsWith("/local-radio/reset")) {resets.push(body);return {};}
      calls.push(path);
      if (path==="/api/playlists") {
        if (failSaving) throw new Error("No se pudo guardar");
        saved.push({...body,id:String(saved.length+1)});return saved.at(-1);
      }
      return llmReply;
    }
  };
  const directives=[];
  globalThis.videoTest = { state, api, directives };
  const hooks = registerHooks({resolve(spec, ctx, next) {
    if (!ctx.parentURL?.endsWith("/assistant_actions.js") || /local_conversation|assistant_router|assistant_memory|personal_dj|media_tools|video_plan|presence_engine|habits_client/.test(spec)) return next(spec,ctx);
    if (spec.endsWith("/engine.js")) return {shortCircuit:true,url:"data:text/javascript,export const _isWatchedVideo=it=>it.watchedPercent>=80,enqueueMediaBatch=()=>{},moveMediaQueueItem=()=>{},resumePersistedSession=()=>false,toggleShuffle=()=>{},cycleRepeat=()=>{},toggleAutoplay=()=>{}"};
    const exports = ["acceptDjRadioUpdate","applyCompanionState","clearActiveRigLayers","dispatchPerformanceDirective","getActiveRigCapabilities","initCompanionBridge","isFloatingCompanionActive","notifyMascotSessionEvent","recordMascotBehavior","sendCompanionAssistantAudio","sendCompanionAssistantReply","sendCompanionChatSync","setMascotAssistantLip","setMascotAssistantState","setPersonalizedIdleGreeting","setSustainedMoodProvider","toggleActiveRigLayer","libmpvControl","setEqEnabled","setEqPreset","cancelSleepTimer","setSleepTimerMinutes","getActiveLyricState","getMascotAudioLevels","playLocalRadioNow","playRediscoveryNow","$","setTheme","setView"];
    const code = "export const {state,api}=globalThis.videoTest, IS_TAURI=false;" +
      exports.map(name=>"export const "+name+"="+(name==="dispatchPerformanceDirective"?"d=>(globalThis.videoTest.directives.push(d),d)":"()=>null")+";").join("");
    return {shortCircuit:true,url:"data:text/javascript,"+encodeURIComponent(code)};
  }});
  t.after(()=>{hooks.deregister();delete globalThis.videoTest;});
  t.mock.method(globalThis,"setInterval",()=>1);
  const bridge = await import("../static/js/companion/assistant_actions.js");
  bridge.initCompanionAssistantBridge({_itemToQueueEntry:it=>it,openWatchQueue:([it])=>played.push(it.title),
    _partyIsGuest:()=>false,loadWebPlayerItem:(idx,opts)=>resumed.push({idx,...opts})});
  const ask = text => bridge.submitAssistantCommand({text});
  await ask("Pon el último vídeo de Ibai Live sobre Minecraft");
  assert.deepEqual(played,["Minecraft reciente"]);
  assert.equal(calls.length,1);
  assert.ok(decodeURIComponent(calls[0]).includes(url(main)));
  await bridge.submitAssistantCommand({intent:"reject_and_retry"});
  assert.deepEqual(played,["Minecraft reciente","Minecraft antiguo"]);
  const cards = await ask("Busca vídeos del canal Ibai Live sobre Minecraft");
  assert.equal(cards.candidates.length,2);
  assert.equal(played.length,2);
  items = [video("Viaje a Madrid"),video("Minecraft",sibling)];
  const empty = await ask("Pon un vídeo del canal Ibai Live sobre Minecraft");
  assert.match(empty.reply,/No encontr/);
  await bridge.submitAssistantCommand({intent:"select_candidate",candidateIndex:1});
  assert.equal(played.length,2);
  state.channels.push({name:"Ibai Live",url:url(sibling)});
  const clarify = await ask("Pon el último vídeo de Ibai Live sobre Minecraft");
  assert.match(clarify.reply,/@usuario/);
  assert.equal(played.length,2);
  items = [video("Madrid"),video("Minecraft verificado")];
  await ask("@IbaiLive");
  assert.equal(played[2],"Minecraft verificado");
  state.channels.pop();
  llmReply = {action:"search_video", reply:"Reproduciendo", args:{
    query:"Ibai Live Minecraft", channel:"Ibai Live", topic:"Minecraft", recency:"today", autoPlay:true
  }};
  const llmEmpty = await ask("¿Alguna novedad interesante para mí?");
  assert.match(llmEmpty.reply,/No encontr/);
  assert.equal(played.length,3);
  llmReply = {matched:false,bestIndex:1,reply:"No coincide"};
  const veto = await ask("Busca vídeos sobre Ibai");
  assert.equal(veto.candidates,undefined);
  assert.equal(played.length,3);
  state.companion.settings.assistant.llm.enabled=false;
  const about = await ask("Busca vídeos sobre Ibai");
  assert.equal(about.candidates[0].title,"Entrevista sobre Ibai");
  assert.equal(played.length,3);

  items = [video("Minecraft antiguo",main,"hace 4 meses"),
    {...video("Minecraft visto",main,"hace 1 día"), watchedPercent:95},
    video("Minecraft nuevo",main,"hace 3 días"),video("Viaje")];
  const first = await ask("Busca vídeos del canal Ibai Live sobre Minecraft");
  assert.equal(first.candidates.length,3);
  const ordered = await ask("Algo más reciente");
  assert.equal(ordered.candidates[0].title,"Minecraft visto");
  const stale = await bridge.submitAssistantCommand({intent:"select_candidate",candidateIndex:1,args:{candidateUrl:first.candidates[0].url}});
  assert.equal(stale.ok,false);
  assert.equal(played.length,3);
  await ask("El segundo");
  assert.equal(played.at(-1),"Minecraft nuevo");
  await ask("Uno más reciente");
  assert.equal(played.at(-1),"Minecraft visto");
  await ask("El anterior a ese");
  assert.equal(played.at(-1),"Minecraft nuevo");
  await ask("Ese ya lo vi");
  assert.equal(played.at(-1),"Minecraft antiguo");
  const unseen = await ask("Busca vídeos del canal Ibai Live sobre Minecraft que no haya visto");
  assert.deepEqual(unseen.candidates.map(c=>c.title),["Minecraft antiguo","Minecraft nuevo"]);
  const none = await ask("Solo los de hoy");
  assert.equal(none.candidates,undefined);
  const reset = await ask("De cualquier fecha");
  assert.equal(reset.candidates.length,2);
  const correction = await ask("No, el otro canal");
  assert.match(correction.reply,/Ibai/);
  const changed = await ask("Sí");
  assert.equal(changed.candidates[0].title,"Minecraft de Ibai");
  assert.equal(played.length,7);
  const question = await bridge.submitAssistantCommand({
    text:"Pon un vídeo de Ibai sobre Minecraft",source:"hub_voice",
    alternatives:[{transcript:"Pon un vídeo de Ibai Live sobre Minecraft"}]
  });
  assert.match(question.reply,/Ibai Live/);
  assert.equal(played.length,7);
  await ask("El segundo");
  assert.equal(played.at(-1),"Minecraft antiguo");
  assert.equal(played.length,8);
  await ask("No, ese canal no");
  bridge.clearAssistantChatHistory();
  assert.equal(bridge.getAssistantChatSnapshot().lastSearch,null);
  await ask("El primero");
  assert.equal(played.length,8);

  items = Array.from({length:7},(_,i)=>video("Minecraft " + i));
  await ask("Pon un vídeo del canal Ibai Live sobre Minecraft");
  for(let i=1;i<7;i++) await ask("Otro");
  assert.deepEqual(played.slice(-7),items.map(it=>it.title));
  const done = await ask("Otro");
  assert.match(done.reply,/No quedan/);
  assert.equal(played.length,15);
  bridge.clearAssistantChatHistory();

  items = [
    {...video("Minecraft 1",main,"hace 1 día"),duration:1500},
    {...video("Minecraft 2",main,"hace 2 días"),duration:1200},
    {...video("Minecraft 3",sibling,"hace 3 días"),duration:1300},
    {...video("Madrid",main,"hace 4 días"),duration:1300}
  ];
  const preview = await ask("Crea una playlist llamada Cena con los últimos 3 vídeos de Ibai Live sobre Minecraft de más de 20 minutos y pon el primero");
  assert.match(preview.reply,/1 de 3/);
  assert.equal(saved.length,0);
  assert.equal(played.length,15);
  await ask("Sí");
  assert.equal(saved[0].items.length,1);
  assert.equal(played.at(-1),"Minecraft 1");
  assert.equal(played.length,16);
  await ask("Sí");
  assert.equal(saved.length,1);
  state.companion.settings.assistant.llm.enabled=true;
  llmReply={action:"media_plan",args:{source:"videos",channel:"Ibai Live",count:1,steps:[{op:"create",name:"Más"}]},reply:"¡Ya está creada!"};
  const suggestion=await ask("¿Alguna propuesta para esta noche?");
  assert.match(suggestion.reply,/Confirmas/);
  assert.equal(saved.length,1);
  await ask("No");
  assert.equal(saved.length,1);
  bridge.clearAssistantChatHistory();

  const session=await ask("Prepara una sesión de media hora");
  assert.match(session.reply,/Sesión/);
  assert.equal(played.at(-1),"Sesión");
  await ask("Reinicia el aprendizaje del DJ");
  await ask("No");
  assert.deepEqual(resets,[]);
  await ask("Reinicia el aprendizaje del DJ");
  assert.deepEqual(resets,[]);
  await ask("Sí");
  assert.deepEqual(resets,[{keepFeedback:true}]);
  bridge.clearAssistantChatHistory();

  llmReply={reply:"¡Qué sorpresa!",mood:"hype",gesture:"surprised",action:null};
  await ask("Acabo de ganar un concurso de música");
  assert.equal(directives.at(-1).source,"llm");
  assert.equal(directives.at(-1).gesture,"surprised");
  const before=calls.length;
  await ask("¿Puedes guiñarme un ojo?");
  assert.equal(directives.at(-1).gesture,"wink");
  assert.equal(directives.at(-1).source,"local_router");
  assert.equal(calls.length,before);
  state.channels=[{name:"TheWillyrex",url:url(main)},{name:"Willyrex",url:url(sibling)}];
  items=[video("Nuevo",main),video("Otro canal",sibling),video("Antiguo",main,"hace 2 meses")];
  for(const text of ["hay videos recientes interesantes de TheWillyrex?", "hay videos nuevos en el canal de TheWillyrex?"]) {
    const start=calls.length;
    const response=await ask(text);
    assert.equal(calls.length,start+1);
    assert.match(calls.at(-1),/^\/api\/channel/);
    assert.deepEqual(response.candidates.map(it=>it.title),["Nuevo"]);
    assert.equal(played.at(-1),"Sesión");
  }

  state.companion.settings.assistant.llm.enabled=false;
  const localStart=calls.length;
  const firstJoke=await ask("Cuéntame un chiste");
  assert.notEqual((await ask("Otro chiste")).reply, firstJoke.reply);
  await ask("Pon cara de susto");
  assert.equal(directives.at(-1).complexEmotion,"scared");
  assert.equal(directives.at(-1).source,"local_router");
  const beforeAmbiguous=played.length;
  const ambiguous=await ask("Esta no");
  assert.ok(ambiguous.chips.some(chip=>chip.id==="cancel"));
  assert.equal(played.length,beforeAmbiguous);
  state.companion.settings.memoryEnabled=true;
  state.companion.settings.memoryNotes=["Prefiere jazz"];
  assert.match((await ask("¿Qué sabes de mí?")).reply,/Prefiere jazz/);
  state.companion.settings.memoryEnabled=false;
  assert.doesNotMatch((await ask("¿Qué sabes de mí?")).reply,/Prefiere jazz/);
  assert.equal(calls.length,localStart);
  const pending={url:"https://youtu.be/abcdefghijk", title:"Pendiente",positionSecs:95};
  localHabits={settings:{learningEnabled:true,styleAdaptationEnabled:true},profile:{unfinishedVideos:[pending]}};
  const pendingReply=await ask("Qué dejé pendiente");
  assert.match(pendingReply.reply,/1:35/);
  state.player.queue=[];
  const continueBtn=pendingReply.chips.find(c=>c.id==="resume");
  await ask(continueBtn.text);
  assert.equal(resumed[0].resumeTime,95);
  state.player.current=pending;
  failSaving=true;
  assert.equal((await ask("Guarda esta")).ok,false);
  failSaving=false;
  const styleCallsBeforeStructured=calls.filter(p=>p==="/api/companion/habits/style").length;
  assert.equal((await ask("Ver más tarde")).ok,true);
  assert.equal(saved.at(-1).name,"Ver más tarde");
  assert.equal(saved.at(-1).items[0].url,pending.url);
  assert.equal(calls.filter(p=>p==="/api/companion/habits/style").length,styleCallsBeforeStructured);
  await ask("Hola");
  assert.ok(calls.filter(p=>p==="/api/companion/habits/style").length>styleCallsBeforeStructured);
  assert.ok(!calls.slice(localStart).some(path=>path.includes("/assistant/")));
  state.companion.settings.assistant.llm.enabled=true;
  llmReply={reply:"Respuesta externa", mood:"idle", action:null};
  assert.equal((await ask("Cuéntame un chiste")).reply,"Respuesta externa");
  assert.equal(calls.at(-1),"/api/companion/assistant/chat");
});
