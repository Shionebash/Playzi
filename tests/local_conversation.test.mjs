import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { social } from "../static/js/companion/local_conversation/social.js";
import { responses, followUps } from "../static/js/companion/local_conversation/responses.js";
import { matchLocal, prompts, localChips } from "../static/js/companion/local_conversation/commands.js";
import { createLocalDialogue, localFacts, localVoice, groupFor } from "../static/js/companion/local_conversation/engine.js";
import { CANONICAL_COMPLEX_EMOTIONS, CANONICAL_GESTURES } from "../static/js/companion/bridge/contract.js";

const ctx = {hourOfDay:10, audioOnly:true, hasCurrentTrack:true, track:{title:"Track",channel:"Band"},playlists:[{name:"Favoritos"}]};
const habits = {
  settings:{learningEnabled:true,styleAdaptationEnabled:true},
  interactionStyle:{messagesAnalyzed:4,conciseness:0.9},
  profile:{unfinishedVideos:[{title:"Un vídeo",url:"video",positionSecs:65}], currentSlotHabit:{topPlaylist:"Viaje"}},
  habitBrief:{topTopics:["Música"],topChannels:["Band"]},
};
const facts = localFacts({memoryEnabled:true,memoryNotes:["Me gusta el jazz"]},habits);

test("all local prompts and polite forms match complete utterances only", () => {
  const phrases = new Set();
  for (const [id,text] of Object.entries(prompts)) {
    for (const form of [text,"Oye, "+text,"¿Puedes "+text+"?",text+" por favor","Porfa "+text,"Podrías "+text,text+" gracias"]) {
      assert.equal(matchLocal(form)?.localKey,id,form);
      phrases.add(form);
    }
  }
  assert.ok(phrases.size >= 400);
  for (const ignored of ["no guardes esta","no quiero que bailes","pon la canción Hola","qué sabes de mi artista","no me encanta"]) {
    assert.equal(matchLocal(ignored),null);
  }
  assert.equal(matchLocal("esta no").intent,"local_dialogue");
  assert.equal(matchLocal("¡Más bajito!").args.delta,-10);
  assert.equal(matchLocal("apágate en media hora").args.minutes,30);
  assert.equal(matchLocal("me encanta").args.action,"favorite");
});

test("templates resolve, supported reactions only, and composable role variants", () => {
  const engine = createLocalDialogue(()=>0);
  const lines = new Set();
  for (const key of [...Object.keys(social),...Object.keys(responses)]) {
    const opts = {ctx,facts,result:{minutes:15,level:80,playlistName:"Lista"},chapter:"Tema"};
    const base = social[key]?.[2] || responses[key].slice(1);
    for (const line of base) {
      const response = engine.render(key,opts);
      assert.ok(response.reply && !/undefined|\{\w+\}/.test(response.reply),key);
      assert.ok(CANONICAL_GESTURES.includes(response.gesture));
      lines.add(line);
      const endings = followUps[groupFor(key)] || {};
      for (const ending of Object.values(endings).flat()) lines.add((key==="greeting" ? line.split(" ¿")[0] : line)+" "+ending);
    }
  }
  assert.ok(lines.size >= 600,String(lines.size));
});

test("eight explicit emotions remain available during cooldown, automatic gestures rest", () => {
  const engine = createLocalDialogue(()=>0);
  const seen = new Set();
  for (const key of ["blush","poker","sadFace","scaredFace","awkwardFace","stars","nervous","smug"]) {
    seen.add(engine.render(key,{now:50}).complexEmotion);
  }
  assert.deepEqual(seen,new Set(CANONICAL_COMPLEX_EMOTIONS));
  assert.equal(engine.render("favorite",{now:300}).complexEmotion,null);
  assert.equal(engine.render("favorite",{now:13000}).complexEmotion,"starstruck");
  assert.equal(engine.render("favorite",{now:26000,settings:{reactionsEnabled:false}}).gesture,"none");
  assert.equal(new Set(Array.from({length:3},()=>engine.render("joke").reply)).size,3);
});

test("roles, concise style and silence are respected", () => {
  const greet = (mode,facts={})=>createLocalDialogue(()=>0).render("greeting",{settings:{dj:{mode}},facts,ctx});
  const modes = ["assistant","dj","companion","explorer","silent"];
  assert.equal(new Set(modes.map(m=>greet(m).reply)).size,5);
  assert.equal(greet("silent").gesture,"none");
  assert.equal(greet("dj",facts).reply,greet("silent").reply);
  assert.match(greet("assistant").reply,/Buenos días/);
});

test("privacy controls independently gate notes, habits and style", () => {
  assert.match(facts.memory,/jazz.*Viaje.*Band/);
  assert.match(facts.pendingText,/1:05/);
  const hidden = localFacts({memoryEnabled:false,memoryNotes:["private"]},{...habits,settings:{learningEnabled:false}});
  assert.doesNotMatch(JSON.stringify(hidden),/private|Viaje|Band|Un vídeo/);
  assert.equal(hidden.style,null);
  assert.equal(localFacts({}, {...habits,settings:{learningEnabled:true,styleAdaptationEnabled:false}}).style,null);
  const engine = createLocalDialogue(()=>0);
  assert.equal(engine.render("spontaneous_track_change",{ctx,facts}).personal,true);
  assert.equal(engine.render("spontaneous_track_change",{ctx,facts:hidden}).personal,false);
});

test("suggestions round trip by text on hub and floating window", () => {
  for (const context of [ctx,{}, {...ctx,audioOnly:false,track:{channelId:"id"}}]) {
    for (const [, , ,suggested] of Object.values(social)) {
      const chips = localChips(context,facts,suggested);
      assert.ok(chips.length <= 4);
      for (const chip of chips) {
        assert.ok(chip.label && chip.text);
        assert.equal(matchLocal(chip.text)?.localKey,chip.id);
      }
    }
  }
  assert.ok(!localChips({}).some(c=>c.id==="audio"));
  assert.ok(!localChips({...ctx,track:{isLocal:true}}).some(c=>c.id==="similar"));
});

test("failed operations never get a success response", () => {
  const engine=createLocalDialogue(()=>0);
  const result = engine.respond(matchLocal("guarda esta"),{ok:false,message:"Error de escritura"},ctx,{},facts,{reply:"Error"});
  assert.equal(result.reply,"Error de escritura");
});

test("reset clears variety memory and later requires an active track", () => {
  const engine = createLocalDialogue(() => 0);
  const first = engine.render("joke", { now: 1000 });
  engine.reset();
  const afterReset = engine.render("joke", { now: 1001 });
  assert.equal(afterReset.reply, first.reply);
  assert.ok(!localChips({}, {}, ["later"]).some(c => c.id === "later"));
});

test("companion-sync uses shared chips, empty chat sync clears floating log, and greetingChips render", () => {
  const mascotJs = readFileSync(new URL("../static/js/companion/mascot.js", import.meta.url), "utf8");
  assert.match(mascotJs, /_getChatSyncSnapshot/);
  assert.doesNotMatch(mascotJs, /const chips = buildContextualChips\(/);
  const compJs = readFileSync(new URL("../static/js/companion.js", import.meta.url), "utf8");
  assert.match(compJs, /if \(sig === _lastChatSyncSig\) return;/);
  assert.match(compJs, /greetingChips/);
  assert.match(compJs, /msg\.assistant\.chips\.length > 0/);
  const actionsJs = readFileSync(new URL("../static/js/companion/assistant_actions.js", import.meta.url), "utf8");
  assert.match(actionsJs, /radio_start:\s*"spontaneous_radio"/);
  assert.match(actionsJs, /djItemKey\(cur\)/);
  assert.match(actionsJs, /localDialogue\.reset\?\.\(\)/);
});

test("routine aliases and localFacts expose topPlaylists from habits", () => {
  for (const phrase of [
    "pon mi playlist habitual",
    "pon una de mis playlists",
    "pon una playlist que suelo escuchar",
    "pon una de las playlists que más escucho",
    "recomiéndame una playlist",
    "pon uno de mis mixes",
    "recomiéndame un mix",
  ]) {
    assert.equal(matchLocal(phrase)?.localKey, "routine", phrase);
  }
  const f = localFacts({}, {
    settings: { learningEnabled: true },
    profile: {
      topPlaylists: [{ name: "Supermix" }, { name: "Noche Chill" }],
      currentSlotHabit: null,
    },
    habitBrief: {},
  });
  assert.equal(f.routine, "Supermix");
  assert.deepEqual(f.topPlaylists, ["Supermix", "Noche Chill"]);
  assert.match(f.habits, /Playlists o mixes frecuentes: Supermix, Noche Chill/);
});
test("social continuations expire, respect a topic change and avoid stacked questions", () => {
  const bot = createLocalDialogue(() => 0);
  const send = text => bot.respond(bot.continuation(text) || matchLocal(text), {ok:true}, ctx, {}, {}, {});
  for (let i=0; i<6; i++) {
    assert.ok((send("¿Cómo estás?").reply.match(/¿/g) || []).length <= 1);
    assert.equal(bot.continuation("regular").localKey, "dayMixed");
    send("regular");
    assert.equal(bot.continuation("no sé").localKey, "noPressure");
    send("no sé");
  }
  const jokes = new Set([send("cuéntame un chiste").reply]);
  send("jajaja");
  assert.equal(bot.continuation("otra").localKey, "joke");
  assert.equal(bot.continuation("otra canción"), null);
  for (let i=1; i<social.joke[2].length; i++) jokes.add(send("otro").reply);
  assert.equal(jokes.size, social.joke[2].length);
  assert.equal(bot.continuation("otro", Date.now()+121000), null);
  send("gracias");
  assert.equal(bot.continuation("otra"),null);
  send("cuéntame un chiste");
  bot.reset();
  assert.equal(bot.continuation("otro"),null);
});
test("local timer needs a specific offer and yes only confirms it once",()=>{
  const bot=createLocalDialogue(()=>0);
  const send=text=>bot.respond(bot.continuation(text)||matchLocal(text),{ok:true,minutes:30},ctx,{}, {},{});
  assert.equal(bot.continuation("sí"),null);
  assert.match(send("tengo sueño").reply,/media hora/);
  assert.equal(bot.continuation("sí").args.minutes,30);
  send("sí");
  assert.equal(bot.continuation("sí"),null);
  send("bien gracias");
  assert.equal(bot.continuation("¿Y tú?").localKey,"myDay");
  assert.equal(bot.continuation("sí"),null);
});
test("personalidad local, conversación afectiva y límites sin modelo",()=>{
  const bot=createLocalDialogue(()=>0);
  const settings={assistant:{llm:{enabled:false,systemPrompt:"se cariñosa y amable"}}};
  const send=text=>{
    const turn=bot.continuation(text)||matchLocal(text);
    assert.ok(turn,text);
    return bot.respond(turn,{ok:true},ctx,settings,{},{});
  };
  const lines=["hola","cómo estás","regular","hoy me siento triste","necesito un abrazo","gracias por escucharme",
    "te quiero mucho","yo también","me hiciste reír","cuéntame un chiste","jajaja","otro","tengo sueño","no gracias","hasta mañana"].map(send);
  assert.match(lines[0].reply,/alegría/);
  assert.match(lines[3].reply,/contigo/);
  assert.match(lines[4].reply,/abrazo/);
  assert.notEqual(lines[9].reply,lines[11].reply);
  assert.ok(lines.every(x=>!x.reply.includes("comando")));
  assert.equal(matchLocal("pon la canción necesito un abrazo"),null);
  assert.equal(matchLocal("no quiero un abrazo"),null);
  settings.assistant.llm.systemPrompt="formal, sin emojis";
  assert.equal(send("hola").emoji,"");
  assert.equal(send("te quiero mucho").complexEmotion,null);
  settings.assistant.llm.systemPrompt="No seas cariñosa";
  assert.doesNotMatch(send("hola").reply,/alegría|qué gusto/i);
});

test("localVoice handles mixed clauses, continuations across variants and reserved coverage", () => {
  const voiceOf = (systemPrompt) => localVoice({ assistant: { llm: { systemPrompt } } }).style;
  assert.equal(voiceOf("Sé cariñosa y amable, no seas formal"), "warm");
  assert.equal(voiceOf("No seas fría ni formal, sé dulce"), "warm");
  assert.equal(voiceOf("No seas formal"), "neutral");
  assert.equal(voiceOf("Sé formal, nada de ser cariñosa"), "reserved");

  // All 3 wellbeing variants ask about the user and arm day continuation.
  const bot = createLocalDialogue(() => 0);
  const send = (text, s = {}) => {
    const turn = bot.continuation(text) || matchLocal(text);
    assert.ok(turn, text);
    return bot.respond(turn, { ok: true, minutes: 30 }, ctx, s, {}, {});
  };
  for (let i = 0; i < social.wellbeing[2].length; i++) {
    const res = send("¿Cómo estás?");
    assert.ok((res.reply.match(/¿/g) || []).length === 1, res.reply);
    assert.equal(bot.continuation("bien")?.localKey, "dayGood");
  }

  // sleepy[1] mentions temporizador and arms 30-minute confirmation.
  const bot2 = createLocalDialogue(() => 0.4);
  const s2 = bot2.respond(matchLocal("tengo sueño"), { ok: true }, ctx, {}, {}, {});
  assert.match(s2.reply, /temporizador/i);
  assert.equal(bot2.continuation("sí")?.args?.minutes, 30);

  // work[0] offers a 30-minute session and handles yes/no.
  const bot3 = createLocalDialogue(() => 0);
  const w = bot3.respond(matchLocal("voy a estudiar"), { ok: true }, ctx, {}, {}, {});
  assert.match(w.reply, /30 minutos/);
  assert.equal(bot3.continuation("sí")?.args?.minutes, 30);
  assert.equal(bot3.continuation("no")?.localKey, "noPressure");

  // warmReplies.sad[0] is not a question, so it must not arm offer.
  const warmCfg = { assistant: { llm: { systemPrompt: "sé cariñosa" } } };
  const bot4 = createLocalDialogue(() => 0);
  const sadReply = bot4.respond(matchLocal("estoy triste"), { ok: true }, ctx, warmCfg, {}, {});
  assert.equal(sadReply.reply.includes("?"), false);
  assert.equal(bot4.continuation("no"), null);

  // "jaja otra vez" matches laugh and preserves joke topic.
  const bot5 = createLocalDialogue(() => 0);
  bot5.respond(matchLocal("cuéntame un chiste"), { ok: true }, ctx, {}, {}, {});
  const laugh = matchLocal("jaja otra vez");
  assert.equal(laugh?.localKey, "laugh");
  bot5.respond(laugh, { ok: true }, ctx, {}, {}, {});
  assert.equal(bot5.continuation("otra")?.localKey, "joke");

  // reservedReplies covers bye, laugh, myDay and unknown cleanly without exclamation spam.
  const resCfg = { assistant: { llm: { systemPrompt: "formal y reservada" } } };
  const bot6 = createLocalDialogue(() => 0);
  for (const key of ["bye", "laugh", "myDay", "unknown"]) {
    const out = bot6.render(key, { settings: resCfg, ctx });
    assert.doesNotMatch(out.reply, /!/, key);
    assert.equal(out.emoji, "", key);
  }
});
