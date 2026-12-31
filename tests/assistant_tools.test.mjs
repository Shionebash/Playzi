import test from "node:test";
import assert from "node:assert/strict";
import {parseAssistantCommand} from "../static/js/companion/assistant_router.js";
import {conversationTurn} from "../static/js/companion/assistant_memory.js";
import {prepareMediaPlan, executeMediaPlan, validateMediaPlan} from "../static/js/companion/media_tools.js";

const parse = text => {
  const res=parseAssistantCommand(text);
  assert.equal(res.intent,"media_plan",text);
  return res.args;
};
const item=(i,duration=1500)=>({title:"Minecraft "+i,url:"clip"+i,duration});
const sequence="Crea una playlist llamada Cena con los últimos cinco vídeos de TheWillyrex sobre Minecraft que duren más de veinte minutos y pon el primero";
function fixture(){
  const events=[];
  const lists=[{id:"rock",name:"Rock",items:[item(1),item(2),item(3)]}];
  const state={player:{current:item(2),queue:[item(3),item(1)],details:{chapters:[{title:"Inicio",startTime:0}]}},
    history:[item(3)],library:[{title:"Queen Live",path:"mySong.mp3"}],recommendations:[item(5)]};
  return {events,lists,state,last:{candidates:[item(8),item(9)]},entry:it=>it,watched:it=>it.watchedPercent>=80,
    videos:async p=>{events.push(["search",p]);return {items:[item(1,1200),item(2),item(2),item(3),item(4),item(5),item(6)],channelId:"channel"};},
    music:async topic=>[item(4),item(5)],
    play:async (entries,mode)=>events.push(["play",entries,mode]),
    enqueue:async (entries,next)=>events.push(["enqueue",entries,next]),
    reorder:async (from,to)=>events.push(["reorder",from,to]),
    open:async (...args)=>events.push(["open",...args]),
    captions:async()=>"Texto actual",resume:async()=>true,
    show:(items)=>({ok:true,items}),
    api:{
      get:async()=>({items:structuredClone(lists)}),
      patch:async(path,body)=>{events.push([path,body]);lists[0].name=body.name;},
      post:async(path,body)=>{
        events.push([path,body]);
        if(path==="/api/playlists"){ const pl={...body,id:"new"};lists.push(pl);return pl; }
        if(path.endsWith("/items")) lists[0].items.push(body);
        return {ok:true};
      }
    }};
}
for (const [text,source,ops] of [
  [sequence,"videos","create play"],
  ["Crea una playlist llamada Minecraft para cenar con cinco vídeos recientes de TheWillyrex que duren más de veinte minutos y pon el primero","videos","create play"],
  ["Haz una lista llamada Música","empty","create"],
  ["Guarda esta canción en la playlist Rock","current","append"],
  ["Guarda estos resultados en la lista Rock","results","append"],
  ["Añade el segundo a la cola","results","queue"],
  ["Pon después la playlist Rock","playlist","next"],
  ["Crea una playlist llamada Fiesta con las cinco canciones de mi biblioteca","library","create"],
  ["Busca tres canciones de Queen y guárdalas en la playlist Rock","music","append"],
  ["Busca tres vídeos de Ibai y añádelos a la cola","videos","queue"],
  ["Crea una playlist llamada Mix con la cola actual","queue","create"],
  ["Guarda este vídeo en favoritos","current","favorite"],
  ["Abre el canal de Ibai Live","videos","open"],
  ["Busca en mi biblioteca Queen","library","show"],
  ["Busca Minecraft en mi historial","history","show"],
  ["Muéstrame mis recomendaciones","recommendations","show"],
  ["Retoma la sesión","session","resume"],
  ["Dime los capítulos","chapters","show"],
  ["Lee los subtítulos actuales","captions","show"],
  ["Mueve el 1 de la cola a la posición 2","queue","reorder"],
  ["Sustituye la cola por la lista Rock","playlist","replace"],
]) test(text,()=>{
  const p=validateMediaPlan(parse(text));
  assert.equal(p.source,source);
  assert.equal(p.steps.map(s=>s.op).join(" "),ops);
});

test("strict filters, order, deduplication and a single write before playback",async()=>{
  const env=fixture(),p=parse(sequence);
  assert.equal(p.channel,"TheWillyrex");
  assert.equal(p.topic,"Minecraft");
  assert.equal(p.count,5);
  assert.equal(p.sort,"newest");
  const out=await prepareMediaPlan(p,env);
  assert.equal(out.ok,true);
  assert.deepEqual(env.events.map(e=>e[0]),["search","/api/playlists","play"]);
  assert.deepEqual(env.lists[1].items.map(it=>it.url),["clip2","clip3","clip4","clip5","clip6"]);
  assert.deepEqual(env.events[2][1],env.lists[1].items);
});
test("shortfall asks before any writes, affirmative answer uses the exact preview",async()=>{
  const env=fixture();
  env.videos=async()=>({items:[item(1),item(2),item(3),item(4,100),item(5,0)]});
  const out=await prepareMediaPlan(parse(sequence),env);
  assert.match(out.analyzedReply,/3 de 5/);
  assert.deepEqual(env.events,[]);
  const pending={...out.pending,timestamp:0};
  const turn=(text,now=1)=>conversationTurn({text,parsed:parseAssistantCommand(text),pending,now});
  assert.equal(turn("No").intent,"assistant_question");
  assert.equal(turn("sí",120001),null);
  const yes=turn("sí");
  assert.equal(yes.intent,"media_confirm");
  env.videos=async()=>{throw Error("no repetir la búsqueda")};
  await executeMediaPlan(yes.prepared,env);
  assert.equal(env.lists[1].items.length,3);
});
test("zero matches, unavailable playlists, duplicates and party mode never start playback",async()=>{
  for(const reason of ["empty","duplicate","party","absent"]){
    const env=fixture();
    const p=parse(sequence);
    if(reason==="empty") env.videos=async()=>({items:[]});
    if(reason==="duplicate") p.steps[0].name="rock";
    if(reason==="party") env.state.party={active:true};
    if(reason==="absent") p.steps[0].op="append";
    await assert.rejects(prepareMediaPlan(p,env));
    assert.equal(env.events.filter(e=>e[0]!=="search").length,0);
  }
});
test("invalid model operations, arbitrary routes and unsupported counts fail before IPC",async()=>{
  const env=fixture();
  for(const change of [{count:0},{count:51},{url:"x"},{steps:[{op:"delete"}]},{steps:[{op:"play"},{op:"create",name:"x"}]},
    {steps:[{op:"queue",path:"/api/arbitrary"}]},{steps:[{op:"queue"},{op:"queue"}]}]){
    await assert.rejects(prepareMediaPlan({...parse(sequence),...change},env,true));
  }
  assert.deepEqual(env.events,[]);
  const proposed=await prepareMediaPlan(parse(sequence),env,true);
  assert.ok(proposed.pending.prepared);
  assert.equal(env.lists.length,1);
});
test("editing requires confirmation and verifies the playlist has not changed",async()=>{
  const env=fixture();
  const pending=await prepareMediaPlan(parse("Quita la segunda de la playlist Rock"),env);
  assert.deepEqual(env.events,[]);
  env.lists[0].items.reverse();
  await assert.rejects(executeMediaPlan(pending.pending.prepared,env),/cambió/);
  assert.deepEqual(env.events,[]);
  for(const [text,path] of [["Mueve la segunda de la playlist Rock a la posición 3","/items/reorder"],
    ["Quita la primera de la playlist Rock","/items/remove"],["Renombra la playlist Rock a Viaje","/rock"]]){
    const result=await prepareMediaPlan(parse(text),env);
    await executeMediaPlan(result.pending.prepared,env);
    assert.ok(env.events.at(-1)[0].endsWith(path));
  }
});
test("failed creation stops playback, failed playback reports the completed write",async()=>{
  const env=fixture();
  env.api.post=async()=>{throw Error("Sin espacio")};
  const failed=await prepareMediaPlan(parse(sequence),env);
  assert.equal(failed.ok,false);
  assert.equal(env.events.length,1);
  const env2=fixture();
  env2.play=async()=>{throw Error("Reproductor no disponible")};
  const partial=await prepareMediaPlan(parse(sequence),env2);
  assert.equal(partial.ok,false);
  assert.match(partial.message,/Creé.*Cena.*Reproductor/);
  assert.equal(env2.lists.length,2);
});
test("partial append reports the exact count, avoids duplicates and stops following actions",async()=>{
  const env=fixture();
  const post=env.api.post;
  env.api.post=(path,body)=>{if(body.url==="clip5")throw Error("red");return post(path,body)};
  const res=await prepareMediaPlan({source:"music",topic:"Queen",steps:[{op:"append",name:"Rock"},{op:"play"}]},env);
  assert.equal(res.ok,false);
  assert.match(res.message,/1 de 2/);
  assert.equal(env.events.length,1);
  const again=await prepareMediaPlan(parse("Guarda esta canción en la lista Rock"),env);
  assert.match(again.analyzedReply,/Ya estaban/);
});
test("results, local library, next queue, subtitles, chapters and history use application data",async()=>{
  const env=fixture();
  const run=text=>prepareMediaPlan(parse(text),env);
  await run("Añade el segundo a la cola");
  assert.equal(env.events[0][1][0].url,"clip9");
  await run("Pon después la playlist Rock");
  assert.deepEqual(env.events[1][1].map(it=>it.url),["clip1","clip2","clip3"]);
  assert.equal(env.events[1][2],true);
  assert.equal((await run("Busca en mi biblioteca Queen")).items[0].url,"mySong.mp3");
  assert.equal((await run("Busca Minecraft en mi historial")).items[0].url,"clip3");
  assert.match((await run("Dime los capítulos")).analyzedReply,/0:00 Inicio/);
  assert.match((await run("Lee los subtítulos")).analyzedReply,/Texto actual/);
  const q=await run("Mueve el 1 de la cola a la posición 2");
  env.state.player.queue.reverse();
  await assert.rejects(executeMediaPlan(q.pending.prepared,env),/cola ha cambiado/);
});
test("missing name and unresolved channel preserve all remaining steps",async()=>{
  const env=fixture();
  const missing=await prepareMediaPlan(parse("Haz una playlist con los últimos 5 vídeos de Ibai y pon el primero"),env);
  const reply=(text,res)=>conversationTurn({text,parsed:parseAssistantCommand(text),pending:{...res.pending,timestamp:0},now:50});
  const named=reply("Llámala Cena",missing);
  assert.equal(named.args.steps[0].name,"Cena");
  env.videos=async()=>({message:"Falta canal"});
  const ask=await prepareMediaPlan(named.args,env);
  const plan=reply("@IbaiLive",ask);
  assert.equal(plan.args.channel,"@IbaiLive");
  assert.equal(plan.args.steps[1].op,"play");
  assert.deepEqual(env.events,[]);
});

test("four steps execute in order with validated playback controls",async()=>{
  const plan=parse(sequence+", ajusta el volumen al 25% y pon un temporizador de 30 minutos");
  const env=fixture();
  env.control=async step=>env.events.push([step.op,step.level ?? step.minutes]);
  await prepareMediaPlan(plan,env);
  assert.deepEqual(env.events.map(e=>e[0]),["search","/api/playlists","play","volume","timer"]);
  assert.deepEqual(env.events.slice(-2),[["volume",25],["timer",30]]);
  assert.throws(()=>validateMediaPlan({...plan,steps:[...plan.steps,{op:"show"}]}));
  assert.throws(()=>validateMediaPlan({...plan,steps:[{op:"play"},{op:"volume",level:101}]}));
});
test("search first preserves the playlist name before playback",()=>{
  const plan=parse("Busca 3 vídeos de Ibai y crea una playlist llamada Directos y pon el primero");
  assert.deepEqual(plan.steps,[{op:"create",name:"Directos"},{op:"play"}]);
});
