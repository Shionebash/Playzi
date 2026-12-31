import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { social } from "../static/js/companion/local_conversation/social.js";
import { responses, followUps } from "../static/js/companion/local_conversation/responses.js";
import { matchLocal, prompts, localChips } from "../static/js/companion/local_conversation/commands.js";
import { createLocalDialogue, localFacts, groupFor } from "../static/js/companion/local_conversation/engine.js";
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
