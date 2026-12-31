import test from "node:test";
import assert from "node:assert/strict";
import {parseAssistantCommand} from "../static/js/companion/assistant_router.js";
import {applyDjPreferences,originalFirst,allowsComment,buildDjSession,createPersonalDj,itemKey} from "../static/js/companion/personal_dj.js";

function request(text) {
  const parsed=parseAssistantCommand(text);
  assert.equal(parsed.intent,"personal_dj",text);
  return parsed.args;
}
const song=(title,channel=title)=>({title,channel,url:"local/"+title,durationSecs:120});
const a=song("A"), b=song("B"), c=song("C","A");
const titles=result=>result.selected.map(p=>p.it.title);

test("peticiones situacionales, duración y descubrimiento",()=>{
  assert.equal(request("Ponme algo para comer").video,true);
  const r=request("Hazme una sesión de una hora parecida a lo que escuché ayer");
  assert.equal(r.minutes,60);
  assert.equal(r.yesterday,true);
  const data={items:[a,b,c]};
  const state={history:[{...b,date:"2026-12-25T20:00:00"}]};
  assert.deepEqual(titles(buildDjSession(r,state,data,{now:new Date(2026,11,26)})),["B"]);
  assert.deepEqual(titles(buildDjSession(request("Hoy quiero descubrir música japonesa"),{},{
    items:[a,song("J-pop"),song("さくら")]})),["J-pop","さくら"]);
  const videos=request("Pon algo entretenido mientras trabajo, pero sin música");
  assert.deepEqual(titles(buildDjSession(videos,{feed:[a,song("Official Music Video"),{...c,isMusic:true}]},{})),["A"]);
});

test("canales seguidos por ID, vistos y shorts",()=>{
  const r=request("Pon algo que no haya visto de mis canales favoritos");
  const feed=[a,b,c,song("D"),song("E")].map(it=>({...it,channel:"Igual",channelId:"ok"}));
  feed[1].channelId="otro";
  feed[2].resultType="short";
  const state={channels:[{name:"Igual",channelId:"ok"}],feed,history:[feed[3]],companion:{settings:{dj:{noShorts:true}}}};
  assert.deepEqual(titles(buildDjSession(r,state,{},{watched:it=>it.title==="E"})),["A"]);
});

test("sesiones sin duplicados, con variedad, límites y exclusiones",()=>{
  const data={items:[a,a,c,b,song("D"),song("E")]};
  data.djFeedback=[{artistKey:"d",signal:"exclude"},{itemKey:itemKey(data.items.at(-1)),signal:"exclude"}];
  assert.deepEqual(titles(buildDjSession({}, {}, data)),["A","B","C"]);
  data.djAffinity={b:5};
  assert.deepEqual(titles(buildDjSession({minutes:2},{},data)),["B"]);
  data.items.unshift({...song("Unknown"),durationSecs:0,score:200});
  assert.equal(buildDjSession({minutes:3},{},data).total,120);
  assert.deepEqual(titles(buildDjSession({minutes:1},{},data)),[]);
});

test("afinidad, favoritos, explorador y valoraciones",()=>{
  const state={history:[a],musicLibrary:{liked:[a]}};
  const data={items:[b,a]};
  assert.equal(titles(buildDjSession({},state,data))[0],"A");
  assert.equal(titles(buildDjSession({explore:true},state,data))[0],"B");
  data.djFeedback=[{artistKey:"b",signal:"more"}];
  assert.equal(titles(buildDjSession({},state,data))[0],"B");
  assert.equal(titles(buildDjSession({}, {player:{current:b}},data))[0],"A");
});

test("preferencias respetan consultas explícitas",()=>{
  const settings={dj:{aliases:{willyrex:"TheWillyrex"},noShorts:true,preferOriginals:true}};
  const parsed={intent:"search_video",args:{channel:"Willyrex",topic:"Minecraft"}};
  const resolve=text=>applyDjPreferences(parsed,settings,text).args;
  assert.equal(resolve("Vídeos de Willyrex sobre Minecraft").query,"TheWillyrex Minecraft");
  for (const text of ["Vídeos sobre Willyrex","Vídeos del canal Willyrex","Vídeos de @Willyrex","el segundo"])
    assert.equal(resolve(text).channel,"Willyrex");
  assert.equal(resolve("Vídeos de Willyrex").excludeShorts,true);
  assert.equal(resolve("Shorts de Willyrex").excludeShorts,undefined);
  const ranked=[{item:song("Cover")},{item:a}];
  assert.equal(originalFirst(ranked,settings,"A")[0].item,a);
  assert.equal(originalFirst(ranked,settings,"Cover de A"),ranked);
});

test("comentarios respetan presencia, modo y silencio en vídeos",()=>{
  const allowed=(dj,video=false)=>allowsComment({dj},"spontaneous_track_change",video);
  for (const mode of ["silent","assistant"]) assert.equal(allowed({mode}),false);
  assert.equal(allowed({mode:"dj"}),true);
  assert.equal(allowed({mode:"explorer"},true),false);
  assert.equal(allowed({quietVideos:true},true),false);
  assert.equal(allowed({mode:"companion"},true),true);
  assert.equal(allowsComment({presenceProfile:"eco"},"spontaneous_radio",false),false);
});

test("sesión, explicaciones, preferencias y control del aprendizaje",async()=>{
  const state={companion:{settings:{dj:{}}},player:{}};
  const posts=[];
  const api={get:async()=>({items:[a,b],djAffinity:{a:2}}),post:async(path,body)=>{
    posts.push({path,body});
    return {settings:{dj:{...state.companion.settings.dj,...body.dj}}};
  }};
  const dj=createPersonalDj({state,api,apply:r=>state.companion=r,play:async items=>state.player.current=items[0],show:items=>items});
  const ask=text=>dj.run(request(text));
  await ask("Activa el modo DJ");
  await ask("Cuando te pida Willyrex, normalmente me refiero a TheWillyrex");
  await ask("No me recomiendes shorts");
  await ask("Cuando te pida música, prefiero las versiones originales");
  await ask("No me interrumpas mientras estoy viendo un vídeo");
  assert.deepEqual(state.companion.settings.dj,{aliases:{willyrex:"TheWillyrex"},mode:"dj",noShorts:true,preferOriginals:true,quietVideos:true});
  assert.equal((await ask("Recomiéndame una sesión")).length,2);
  assert.equal(state.player.current,undefined);
  assert.match((await ask("Prepara una sesión de media hora")).analyzedReply,/suficiente/);
  assert.match(dj.transition(a),/sueles terminar/);
  assert.match((await ask("¿Por qué esta canción?")).analyzedReply,/terminar/);
  assert.match((await ask("¿Qué has aprendido de mí?")).analyzedReply,/TheWillyrex/);
  state.player.current={url:"https://youtu.be/abcdefghijk"};
  await ask("No me recomiendes esta canción");
  assert.equal(posts.at(-1).body.itemKey,"vid:abcdefghijk");
  await ask("Pausa el aprendizaje");
  assert.deepEqual(posts.at(-1).body,{paused:true});
  assert.equal((await ask("Reinicia el aprendizaje")).pending.djAction,"reset");
  assert.deepEqual(posts.at(-1).body,{paused:true});
  await dj.run({op:"reset"},true);
  assert.deepEqual(posts.at(-1).body,{keepFeedback:true});
  state.party={active:true};
  assert.equal((await ask("Prepara una sesión")).ok,false);
});
