import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { floatingDirectives } from "../static/js/companion/bridge/floating_directives.js";
import { createPerformanceDirective } from "../static/js/companion/bridge/performance_bridge.js";
import { filterSafeAvatarExpressions } from "../static/js/companion/bridge/rig_capabilities.js";
import { MascotReactionScheduler } from "../static/js/companion/rig/mascot_reactions.js";
import {
  Live2DCompanionController,
  computeLive2dTextureCap,
  parsePngDimensions,
} from "../static/js/companion/rig/live2d_controller.js";
import { parseAssistantCommand } from "../static/js/companion/assistant_router.js";

test("el panel vertical y los botones de resultados usan selectores separados",()=>{
  const html=readFileSync(new URL("../static/companion.html",import.meta.url),"utf8");
  const panel=html.match(/<aside class="([^"]+)" id="compAssistantPanel"/)[1];
  assert.equal(panel,"comp-chat-panel");
  assert.match(html,/\.comp-chat-panel\s*\{[^}]*flex-direction:\s*column/);
  assert.match(html,/\.comp-assistant-form\s*\{[^}]*flex-shrink:\s*0/);
  assert.equal(html.match(/\.comp-chat-card\s*\{/g).length,1);
  const compJs=readFileSync(new URL("../static/js/companion.js",import.meta.url),"utf8");
  assert.doesNotMatch(compJs,/\b_channel\?\./);
});

test("los gestos directos no se confunden con búsquedas o peticiones negativas",()=>{
  for(const [text,gesture] of [["Guíñame un ojo","wink"],["Asiente con la cabeza","nod"],["Baila","hype"],
    ["Pon cara de sorpresa","surprised"],["Sonrójate","shy"],["Pon cara pensativa","thinking"]]){
    assert.equal(parseAssistantCommand(text).args.gesture,gesture,text);
  }
  assert.notEqual(parseAssistantCommand("No bailes").intent,"avatar_gesture");
  assert.notEqual(parseAssistantCommand("Pon el vídeo de Baila").intent,"avatar_gesture");
});

test("la sincronización y la respuesta del modelo activan un solo guiño en Live2D",()=>{
  const report=[],eyes=[];
  const avatar=floatingDirectives((id,result)=>report.push({id,result}));
  const dir=createPerformanceDirective({source:"llm",mood:"dj",gesture:"wink",caption:"¡Hola!"});
  avatar.receive(dir);
  avatar.receive({directiveId:dir.id,gesture:"wink"});
  assert.equal(report.length,0);
  const rig=new Live2DCompanionController(null,()=>({mood:"dj"}));
  rig._model={internalModel:{coreModel:{setParameterValueByIndex:(i,v)=>eyes[i]=v}}};
  rig._paramMap={channels:new Map(["eyeLOpen","eyeROpen"].map((key,index)=>[key,{index,min:0,max:1}]))};
  rig._blinkIn=10;
  avatar.ready(rig);
  avatar.receive(dir);
  assert.equal(report.length,1);
  assert.equal(report[0].result.gesture,"wink");
  assert.equal(report[0].result.proceduralUsed,true);
  rig._applyParameters(dir.durationSecs*0.3);
  assert.equal(eyes[0],0);
  assert.ok(eyes[1]>0.5);
});

test("durante la carga solo se conserva el último gesto vigente y se respeta none",()=>{
  let now=100;
  const received=[];
  const rig={triggerReaction:(duration,g)=>received.push(g)};
  const avatar=floatingDirectives(()=>{},()=>now);
  avatar.receive({id:"a",gesture:"nod"});
  avatar.receive({id:"b",gesture:"hype"});
  avatar.ready(rig);
  avatar.receive({id:"c",gesture:"none"});
  avatar.loading();
  avatar.receive({id:"d",gesture:"wink"});
  now+=11000;
  avatar.ready(rig);
  assert.deepEqual(received,["hype"]);
});

test("expression se propaga hasta Live2D incluso con gesture none",()=>{
  const exprCalls=[];
  const report=[];
  const rig=new Live2DCompanionController(null,()=>({mood:"idle"}));
  rig._model={expression:(name)=>exprCalls.push(name)};
  rig._animations={allExpressions:["Blush","Star"],hasExpressions:true,hasMotions:false,motions:{},expressions:{}};
  const avatar=floatingDirectives((id,result)=>report.push({id,result}));
  const dir=createPerformanceDirective({source:"llm",mood:"chill",gesture:"none",expression:" Blush ",caption:"Gracias"});
  assert.equal(dir.expression,"Blush");
  avatar.ready(rig);
  avatar.receive(dir);
  assert.deepEqual(exprCalls,["Blush"]);
  assert.equal(report.length,1);
  assert.equal(report[0].result.matchedExpression,"Blush");
  assert.equal(report[0].result.proceduralUsed,false);
});

test("filterSafeAvatarExpressions excluye props, poses, outfits y marcas de agua",()=>{
  const safe=filterSafeAvatarExpressions(["axe","Blush","Watermark","utility knife","Star","Open Arms","School Uniform","baseball bat"]);
  assert.deepEqual(safe,["Blush","Star"]);
});

test("Live2D no dispara expresiones aleatorias en cambios de mood pasivos y mantiene capas persistentes",()=>{
  const calls=[];
  const added=[];
  const rig=new Live2DCompanionController(null,()=>({mood:"idle"}));
  let resetCount=0;
  rig._model={
    expression:(name)=>calls.push(name),
    internalModel:{
      settings:{
        json:{
          PlayziCatalog:{
            expressions:[
              {name:"Blush",category:"face",usagePolicy:"auto",label:"sonrojo",params:[{id:"Blush",value:1,blend:"Add"}]},
              {name:"Open Arms",category:"pose",usagePolicy:"on_request",label:"brazos abiertos",sideEffects:["outfit"],params:[{id:"pose8",value:1,blend:"Add"},{id:"SchoolUniform",value:1,blend:"Add"}]},
              {name:"Hand on Chest Pose",category:"pose",usagePolicy:"on_request",label:"mano en el pecho",params:[{id:"Pose2",value:1,blend:"Add"}]},
              {name:"axe",category:"prop",usagePolicy:"on_request",label:"hacha",params:[{id:"axe",value:1,blend:"Add"}]},
              {name:"Watermark",category:"utility",usagePolicy:"hidden",label:"marca de agua",params:[{id:"Watermark",value:1,blend:"Add"}]},
            ],
            motions:[{name:"Scene1",group:"Idle",isIdle:true,loop:true,label:"reposo"}],
          },
        },
      },
      coreModel:{
        setParameterValueByIndex:()=>{},
        addParameterValueById:(id,v)=>added.push([id,v]),
      },
      motionManager:{
        definitions:{Idle:[{File:"Scene1.motion3.json"}]},
        expressionManager:{
          definitions:[
            {Name:"Blush",File:"Blush.exp3.json"},
            {Name:"Open Arms",File:"Open Arms.exp3.json"},
            {Name:"Hand on Chest Pose",File:"Hand on Chest Pose.exp3.json"},
            {Name:"axe",File:"axe.exp3.json"},
            {Name:"Watermark",File:"Watermark.exp3.json"},
          ],
          resetExpression:()=>{resetCount++;},
        },
      },
    },
  };
  const profile=rig._catalogModelAnimations();
  assert.deepEqual(profile.safeExpressions,["Blush"]);
  assert.equal(profile.onRequestAssets.length,3);
  assert.deepEqual(profile.motionBuckets.idle,["Idle"]);

  // Passive mood change never calls model.expression(...)
  rig._applyParameters(0.016);
  assert.deepEqual(calls,[]);
  assert.equal(resetCount,1);

  // Persistent pose mutual exclusion keeps only the latest pose
  const t1=rig.togglePersistentExpression("Open Arms",true);
  assert.equal(t1.active,true);
  const t2=rig.togglePersistentExpression("Hand on Chest Pose",true);
  assert.equal(t2.active,true);
  assert.deepEqual(t2.activeToggles,["Hand on Chest Pose"]);
  const t3=rig.togglePersistentExpression("axe",true);
  assert.deepEqual(t3.activeToggles,["Hand on Chest Pose","axe"]);

  // Persistent layers apply their params every frame even after temporary expression restore
  added.length=0;
  rig._applyParameters(0.016);
  assert.ok(added.some(([id,v])=>id==="Pose2" && v===1));
  assert.ok(added.some(([id,v])=>id==="axe" && v===1));
});

test("companion.js muestra mensajes espontáneos en el chat con etiqueta En vivo",()=>{
  const compJs=readFileSync(new URL("../static/js/companion.js",import.meta.url),"utf8");
  assert.doesNotMatch(compJs,/if\s*\(!msg\.spontaneous\)/);
  assert.match(compJs,/comp-chat-msg--spontaneous/);
  assert.match(compJs,/En vivo/);
  const hubJs=readFileSync(new URL("../static/js/views/companion_hub.js",import.meta.url),"utf8");
  assert.match(hubJs,/comp-hub-msg--spontaneous/);
  assert.match(hubJs,/Comentario en vivo/);
});

test("avatar_toggle se parsea para poses, ropa y limpieza",()=>{
  const on=parseAssistantCommand("Ponte el uniforme escolar");
  assert.equal(on.intent,"avatar_toggle");
  assert.equal(on.args.enabled,true);
  const off=parseAssistantCommand("Quítate el uniforme escolar");
  assert.equal(off.intent,"avatar_toggle");
  assert.equal(off.args.enabled,false);
  const clr=parseAssistantCommand("Quita las poses");
  assert.equal(clr.intent,"avatar_toggle");
  assert.equal(clr.args.clear,true);
});

test("MascotReactionScheduler acepta respuestas explícitas consecutivas del asistente",()=>{
  let now=1000;
  const sched=new MascotReactionScheduler({now:()=>now,cooldownMs:1500});
  const first=sched.trigger("assistant_reply",{directiveId:"dir_1",gesture:"wink",priority:4,durationSecs:2.4});
  now+=200;
  const second=sched.trigger("assistant_reply",{directiveId:"dir_2",gesture:"nod",priority:4,durationSecs:2.4});
  assert.ok(first);
  assert.ok(second);
  assert.equal(second.gesture,"nod");
});

test("parsePngDimensions and computeLive2dTextureCap enforce safe VRAM/RAM caps", () => {
  const pngHeader = new Uint8Array([
    0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
    0x00, 0x00, 0x00, 0x0d,
    0x49, 0x48, 0x44, 0x52, // IHDR
    0x00, 0x00, 0x10, 0x00, // width = 4096
    0x00, 0x00, 0x20, 0x00, // height = 8192
  ]);
  assert.deepEqual(parsePngDimensions(pngHeader), { width: 4096, height: 8192 });
  assert.deepEqual(parsePngDimensions(pngHeader.buffer), { width: 4096, height: 8192 });
  assert.equal(parsePngDimensions(new Uint8Array([1, 2, 3, 4])), null);
  assert.equal(parsePngDimensions(null), null);

  assert.equal(computeLive2dTextureCap({ perfProfile: "lite", textureCount: 1 }), 1024);
  assert.equal(computeLive2dTextureCap({ perfProfile: "lite", textureCount: 17 }), 1024);
  assert.equal(computeLive2dTextureCap({ perfProfile: "balanced", textureCount: 4 }), 2048);
  assert.equal(computeLive2dTextureCap({ perfProfile: "balanced", textureCount: 6 }), 1024);
  assert.equal(computeLive2dTextureCap({ perfProfile: "balanced", textureCount: 17 }), 1024);
  assert.equal(computeLive2dTextureCap({ perfProfile: "quality", textureCount: 17 }), 2048);
});
test("silent directives do not interrupt speech, replay after loading or replace a pending gesture",()=>{
  let time=1000, idle=true;
  const seen=[];
  const avatar=floatingDirectives(()=>{},()=>time,()=>idle);
  const rig={triggerReaction:(duration,gesture,opts)=>seen.push([gesture,opts?.silent])};
  avatar.receive({silent:true,id:"expired",gesture:"nod"});
  time+=2000;
  avatar.ready(rig);
  idle=false;
  avatar.receive({silent:true,id:"busy",gesture:"nod"});
  idle=true;
  avatar.receive({silent:true,id:"busy",gesture:"nod"});
  avatar.receive({silent:true,id:"fresh",gesture:"thinking"});
  avatar.receive({silent:true,id:"fresh",gesture:"thinking"});
  avatar.loading();
  avatar.receive({id:"requested",gesture:"wink"});
  avatar.receive({id:"low",silent:true,gesture:"nod"});
  avatar.ready(rig);
  assert.deepEqual(seen,[["thinking",true],["wink",undefined]]);
});

test("silent Live2D reactions cannot toggle persistent layers or override a current action",()=>{
  const rig=new Live2DCompanionController(null,()=>({mood:"idle"}));
  rig._model={expression:()=>assert.fail("persistent layer triggered")};
  rig._animations={allExpressions:["Hands"], expressionCatalog:[{name:"Hands",usagePolicy:"on_request"}]};
  assert.equal(rig.triggerReaction(1,"none",{silent:true,expression:"Hands"}).matchedExpression,null);
  rig._reactionLeft=1;
  assert.equal(rig.triggerReaction(1,"nod",{silent:true}),null);
});

test("silent Live2D expression allowlist is case-insensitive and mascot directive survives missing DOM", async () => {
  const seen = [];
  const rig = new Live2DCompanionController(null, () => ({ mood: "idle" }));
  rig._model = { expression: (name) => seen.push(name) };
  rig._animations = {
    allExpressions: ["Blush"],
    expressionCatalog: [{ name: "Blush", usagePolicy: "auto" }],
  };
  const res = rig.triggerReaction(1, "none", { silent: true, expression: "blush" });
  assert.equal(res.matchedExpression, "Blush");
  assert.deepEqual(seen, ["Blush"]);

  const { runInNewContext } = await import("node:vm");
  const mascotSrc = readFileSync(new URL("../static/js/companion/mascot.js", import.meta.url), "utf8");
  const fnMatch = mascotSrc.match(/export function dispatchPerformanceDirective[\s\S]*?\n\}/);
  assert.ok(fnMatch, "dispatchPerformanceDirective found");
  const fnCode = fnMatch[0].replace(/^export\s+/, "");
  const sandbox = {
    _assistantState: "idle",
    _reactionScheduler: { getActive: () => null, trigger: () => null },
    state: { companion: { settings: {} } },
    createPerformanceDirective: (raw) => ({ id: "d1", ts: 1, durationSecs: 1.2, mood: "focus", gesture: "nod", caption: "", speakCadenceMs: 0, ...raw }),
    companionAuditor: { recordDirective() {}, recordRigExecution() {} },
    _activeRig: () => null,
    _lastDirective: null,
    _scheduleDirectiveReset() {},
    _pushCompanionStateNow() {},
    _companionAliveUntil: 0,
    isFloatingCompanionActive: () => false,
    _companionChannel: null,
    setTimeout,
    clearTimeout,
    Date,
    Object,
    String,
    Math,
    Number,
  };
  runInNewContext(fnCode, sandbox);
  const out = sandbox.dispatchPerformanceDirective({ source: "spontaneous", gesture: "nod", mood: "focus" }, { silent: true });
  assert.equal(sandbox._lastDirective.silent, true);
  assert.equal(out.caption, "");
});

test("el susto retrocede y la fascinación se inclina hacia delante con la misma sorpresa", () => {
  const evaluate = emotion => {
    const rig = new Live2DCompanionController(null, () => ({mood:"focus",isPlaying:true}));
    rig._model = {internalModel:{coreModel:{setParameterValueById(){}}}};
    const params = {};
    rig._writeCanonicalParam = (_core,key,value) => { params[key]=value; };
    rig.triggerReaction(1.8,"surprised",{complexEmotion:emotion,intensity:0.8,silent:true});
    for(let i=0;i<30;i++) rig._applyParameters(1/60);
    return params;
  };
  const fear=evaluate("scared"), awe=evaluate("starstruck");
  assert.ok(fear.bodyY < 0 && awe.bodyY > 0);
  assert.ok(awe.mouthForm > fear.mouthForm);
  assert.ok(awe.eyeLSmile > fear.eyeLSmile);
});
