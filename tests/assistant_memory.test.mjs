import test from "node:test";
import assert from "node:assert/strict";
import { conversationTurn, voiceTurn, SEARCH_TTL, QUESTION_TTL } from "../static/js/companion/assistant_memory.js";
import { parseAssistantCommand } from "../static/js/companion/assistant_router.js";
import { createPushToTalkRecognizer } from "../static/js/companion/assistant_voice.js";

const channels = ["TheWillyrex","Willyrex","Ibai","Ibai Live","Ibai Clips"];
const last = {
  videoPlan:{channel:"TheWillyrex",topic:"Minecraft",tab:"videos",recency:"today",autoPlay:false},
  candidates:[{url:"A",channel:"TheWillyrex"},{url:"B",channel:"TheWillyrex"}],
  playedIndex:1, timestamp:0, rejectedUrls:new Set(), slots:{channelId:"verified"}
};
const turn = (text, overrides={}) => conversationTurn({
  text,parsed:parseAssistantCommand(text,{channels}),channels,last,now:50,...overrides
});

for (const [phrase, fields] of [
  ["Algo más reciente", {sort:"newest",autoPlay:true,newerThan:last.candidates[1]}],
  ["El anterior a ese", {beforeUrl:"B",autoPlay:true}],
  ["¿Y los de ayer?", {recency:"yesterday"}],
  ["Mejor la semana pasada", {recency:"lastWeek"}],
  ["De cualquier fecha", {recency:null}],
  ["Pero sin shorts", {excludeShorts:true}],
  ["Ahora sobre Terraria", {topic:"Terraria"}],
  ["Uno que todavía no haya visto", {unseen:true}],
  ["No, me refería a Willyrex", {channel:"Willyrex"}],
  ["El que empieza por Wi", {channel:"Willyrex"}],
]) test(phrase,()=>{
  const answer = turn(phrase);
  assert.equal(answer.intent,"search_video");
  for (const [k,v] of Object.entries({...last.videoPlan,...fields})) assert.equal(answer.args[k],v,k);
  if (!fields.channel) assert.equal(answer.previous,last);
  else assert.equal(answer.previous,null);
});

test("name correction requires confirmation, keeps topic and never guesses an unrelated channel",()=>{
  const q = turn("Ahora uno del otro Willyrex");
  assert.equal(q.intent,"assistant_question");
  assert.equal(q.pending.choices.length,1);
  const pending = {...q.pending,timestamp:0};
  assert.equal(turn("sí",{pending}).args.channel,"Willyrex");
  assert.equal(turn("el primero",{pending}).args.topic,"Minecraft");
  assert.equal(turn("no",{pending}).pending,undefined);
  assert.equal(turn("el segundo",{pending}).intent,"assistant_question");
  assert.equal(turn("pausa",{pending}),null);
  assert.equal(turn("sí",{pending,now:QUESTION_TTL}),null);
  assert.equal(turn("ese ya lo vi",{now:SEARCH_TTL}),null);
  assert.equal(turn("más reciente",{last:null}),null);
  assert.equal(turn("no, ese canal no",{channels:[]}).pending.choices.length,0);
});

test("new commands do not inherit a video search",()=>{
  for (const text of ["Pon música de Queen","Busca vídeos sobre Nikke","Sube el volumen","Pausa","Gracias"]) {
    assert.equal(turn(text),null);
  }
  assert.equal(turn("Ese ya lo vi").intent,"reject_and_retry");
  assert.equal(turn("Otro del mismo creador").intent,"reject_and_retry");
});

const context = {channels, playlists:[{name:"Lo Fi"}], library:[{artist:"Daft Punk"}]};
const voice = (text,...alts) => voiceTurn(text,alts.map(transcript=>({transcript})),context,parseAssistantCommand);
test("voice alternatives keep the verb and topic and require disambiguation",()=>{
  const request = voice("Pon un vídeo de Ibai sobre Minecraft","Pon un vídeo de Ibai Live sobre Minecraft",
    "Busca un vídeo de Willyrex sobre Minecraft","Pon un vídeo de Willyrex sobre Terraria");
  assert.deepEqual(request.pending.choices.map(o=>o.label),["Ibai","Ibai Live"]);
  const chosen = turn("el segundo",{pending:{...request.pending,timestamp:0}});
  assert.equal(chosen.args.topic,"Minecraft");
  assert.equal(chosen.args.channel,"Ibai Live");
  assert.equal(chosen.args.autoPlay,true);
  assert.equal(voice("Pausa","Pon un vídeo de Ibai"),null);
  assert.equal(voice("Pon un vídeo de @Ibai","Pon un vídeo de Ibai Live"),null);
  assert.equal(voice("Pon un vídeo de The Willyrex"),null);
});
test("phonetic, playlist and artist matches remain suggestions",()=>{
  assert.equal(voice("Pon un vídeo de de guili rex").pending.choices[0].label,"TheWillyrex");
  assert.equal(voice("Pon la playlist Low Fee","Pon la playlist Lo Fi").pending.choices[0].label,"Lo Fi");
  assert.equal(voice("Pon música de Daf Punk","Pon música de Daft Punk").pending.choices[0].label,"Daft Punk");
});

test("recognition merges final segments, emits once and ignores cancellation and late callbacks",t=>{
  const old = globalThis.SpeechRecognition;
  let engine;
  globalThis.SpeechRecognition = class {
    constructor(){ engine=this; }
    start(){}
    abort(){this.onend?.();}
    stop(){this.onend?.();}
  };
  t.after(()=>{ if(old) globalThis.SpeechRecognition=old; else delete globalThis.SpeechRecognition; });
  const sent=[],preview=[];
  const rec = createPushToTalkRecognizer({onFinal:(...a)=>sent.push(a),onInterim:s=>preview.push(s)});
  const part = (isFinal,...variants) => Object.assign(variants.map(transcript=>({transcript,confidence:.8})),{isFinal});
  rec.start();
  assert.equal(engine.maxAlternatives,5);
  const prefix = part(true,"Pon un vídeo de ");
  engine.onresult({results:[prefix,part(false,"Iba")]});
  assert.equal(preview.at(-1),"Pon un vídeo de Iba");
  assert.equal(sent.length,0);
  const event = {resultIndex:1,results:[prefix,part(true,"Ibai","Ibai Live")]};
  const stale = engine.onresult;
  engine.onresult(event);
  engine.onresult(event);
  assert.equal(sent[0][0],"Pon un vídeo de Ibai");
  assert.equal(sent[0][1][1].transcript,"Pon un vídeo de Ibai Live");
  rec.stop();
  rec.start();
  stale(event);
  engine.onresult({results:[part(false,"busca")]});
  rec.abort();
  assert.equal(sent.length,1);
});

test("spoken option numbers work both for questions and for video cards",()=>{
  assert.equal(turn("La opción dos").args.index,2);
  assert.equal(turn("Pon el número tres").args.index,3);
  assert.equal(turn("El dos",{last:null}),null);
  const q = turn("No, ese canal no");
  assert.equal(turn("opción uno",{pending:{...q.pending,timestamp:1}}).args.channel,"Willyrex");
});

test("recent channel is only a suggestion and a secondary channel must be confirmed",()=>{
  const q = voiceTurn("Pon un vídeo de Low Fee",[{transcript:"Pon un vídeo de LoFi"}],
    {channels:[],recent:[{channel:"LoFi"}]},parseAssistantCommand);
  assert.equal(q.pending.choices[0].command.args.channel,"LoFi");
  const question = turn("Me refería al canal secundario");
  assert.equal(question.intent,"assistant_question");
  assert.equal(question.pending.choices[0].label,"Willyrex");
});
