import test from "node:test";
import assert from "node:assert/strict";
import { registerHooks } from "node:module";

test("audio ticks only update the overlay when the displayed text changes", async t => {
  const elements = new Map();
  const posted = [];
  let listener, writes = 0, chipWrites = 0;
  const hooks = registerHooks({
    resolve(name, context, next) {
      if (name !== "./companion/rig/mascot_rig.js") return next(name, context);
      const stub = "export class MascotRigController { start(){} stop(){} setAudioLevelsProvider(){} triggerReaction(){} getCapabilityProfile(){ return null; } } export function releaseMascotRigNow(){} export function setActiveMascotPack(){} export function setExternalPointer(){} export function setMascotAccessibility(){} export function getMascotAccessibility(){ return { reducedMotion: false, maxFps: 0 }; } export function getDefaultMascotAudioLevels(){ return { bass: 0, mid: 0, high: 0, energy: 0, active: false, mode: 'idle' }; }";
      return { shortCircuit: true, url: "data:text/javascript," + encodeURIComponent(stub) };
    },
  });
  t.after(() => hooks.deregister());
  const mocks = {
    window: new EventTarget(),
    document: {
      body: { dataset: {}, classList: { toggle() {}, contains(cls) { return cls === "reduced-motion"; } } },
      documentElement: { dataset: {} },
      getElementById(id) {
        if (!elements.has(id)) {
          const listeners = new Map();
          let html = "";
          const attrs = new Map();
          elements.set(id, {
            dataset: {},
            title: "",
            hidden: id === "compAssistantPanel" || id === "compVoiceBtn",
            value: "",
            classList: { add() {}, remove() {}, toggle() {}, contains() { return false; } },
            addEventListener(type, fn) { listeners.set(type, fn); },
            dispatch(type, ev = {}) { listeners.get(type)?.(ev); },
            setAttribute(k, v) { attrs.set(k, String(v)); },
            getAttribute(k) { return attrs.get(k) ?? null; },
            focus() { this.focused = true; },
            get innerHTML() { return html; },
            set innerHTML(v) {
              if (id === "compAssistantChips") chipWrites++;
              html = v;
            },
            get textContent() { return this._text; },
            set textContent(v) { writes++; this._text = v; },
          });
        }
        return elements.get(id);
      },
    },
    BroadcastChannel: class {
      postMessage(msg) { posted.push(msg); }
      close() { closed = true; }
      set onmessage(fn) { listener = fn; }
    },
    requestAnimationFrame() { return 0; },
    setInterval() { return 42; },
    clearInterval(id) { if (id === 42) cleared = true; },
  };
  let closed = false, cleared = false;
  for (const [key, value] of Object.entries(mocks)) {
    const old = Object.getOwnPropertyDescriptor(globalThis, key);
    Object.defineProperty(globalThis, key, { configurable: true, value });
    t.after(() => old ? Object.defineProperty(globalThis, key, old) : delete globalThis[key]);
  }
  await import("../static/js/companion.js");
  const push = msg => listener({ data: { type: "companion-sync", ...msg } });
  push({ track: { title: "Canción", channel: "Artista" }, mascot: { isPlaying: true } });
  const baseline = writes;
  for (let i = 0; i < 100; i++) push({ audio: { bass: i / 100 } });
  assert.equal(writes, baseline);
  assert.equal(elements.get("compLyricMain").textContent, "Canción");
  push({ mascot: { hasSyncedLyric: true, lyricText: "Hoy", nextLyricText: "Mañana" } });
  assert.equal(elements.get("compLyricMain").textContent, "Hoy");
  assert.equal(elements.get("compLyricSub").textContent, "Mañana");
  push({ mascot: { reactionEmoji: "🎵", caption: "Hola", isPlaying: false } });
  assert.equal(elements.get("compLyricMain").textContent, "🎵 Hola");
  assert.match(elements.get("compPlay").innerHTML, /<svg\b/);
  assert.equal(elements.get("compPlay").title, "Reproducir");
  assert.match(elements.get("compStageLoaderRing").innerHTML, /pz-spinner-svg/);
  assert.match(elements.get("compStageLoaderRing").innerHTML, /pz-spinner-orbit/);

  // Assistant toggle updates hidden and aria-expanded
  const assistantBtn = elements.get("compAssistantBtn");
  const assistantPanel = elements.get("compAssistantPanel");
  assistantBtn.dispatch("click");
  assert.equal(assistantPanel.hidden, false);
  assert.equal(assistantBtn.getAttribute("aria-expanded"), "true");
  assistantBtn.dispatch("click");
  assert.equal(assistantPanel.hidden, true);
  assert.equal(assistantBtn.getAttribute("aria-expanded"), "false");

  // Contextual chip click posts companion-assistant-cmd
  assistantBtn.dispatch("click");
  elements.get("compAssistantChips").dispatch("click", {
    target: {
      closest(sel) {
        if (sel !== ".comp-assistant-chip") return null;
        return {
          dataset: { chipIntent: "radio", chipText: "pon radio similar" },
          textContent: "Radio similar",
        };
      },
    },
  });
  const cmd = posted.find(m => m?.type === "companion-assistant-cmd");
  assert.ok(cmd);
  assert.equal(cmd.source, "chip");
  assert.equal(cmd.intent, "radio");
  assert.equal(cmd.text, "pon radio similar");
  assert.ok(cmd.requestId);

  // Assistant reply opens the dedicated speech pop-up without overwriting the music dock,
  // and 100 audio ticks cause 0 extra DOM writes
  const chips = [
    { id: "c1", label: "Modo audio", intent: "toggle_audio", text: "solo audio" },
    { id: "c2", label: "Guardar", intent: "save", text: "guardar en playlist" },
  ];
  listener({
    data: {
      type: "companion-assistant-reply",
      requestId: cmd.requestId,
      ok: true,
      reply: "Activando radio similar",
      emoji: "🎧",
      mood: "happy",
      chips,
      speak: false,
    },
  });
  assert.equal(elements.get("compSpeechPopup").hidden, false);
  assert.equal(elements.get("compSpeechText").textContent, "Activando radio similar");
  assert.equal(elements.get("compSpeechEmoji").textContent, "🎧");
  assert.equal(elements.get("compLyricMain").textContent, "🎵 Hola");
  assert.match(elements.get("compAssistantChips").innerHTML, /Modo audio/);
  assert.match(elements.get("compAssistantChips").innerHTML, /Guardar/);

  const overlayBaseline = writes;
  const chipBaseline = chipWrites;
  for (let i = 0; i < 100; i++) push({ audio: { bass: i / 100, mid: 0.2, high: 0.1 } });
  assert.equal(writes, overlayBaseline);
  assert.equal(chipWrites, chipBaseline);

  // companion-open-assistant opens chat panel and companion-chat-sync hydrates without disturbing audio ticks
  assistantBtn.dispatch("click"); // close first
  assert.equal(assistantPanel.hidden, true);
  listener({ data: { type: "companion-open-assistant", focus: true } });
  assert.equal(assistantPanel.hidden, false);
  listener({
    data: {
      type: "companion-chat-sync",
      messages: [{ id: "sync-1", role: "user", text: "pon lagtrain de jinja" }],
      chips: [{ id: "reject_and_retry", label: "Otra versión", intent: "reject_and_retry", text: "Esa no es, pon otra" }],
    },
  });
  assert.match(elements.get("compAssistantChips").innerHTML, /Otra versión/);
  const syncWrites = writes;
  const syncChipWrites = chipWrites;
  for (let i = 0; i < 50; i++) push({ audio: { bass: i / 50 } });
  assert.equal(writes, syncWrites);
  assert.equal(chipWrites, syncChipWrites);

  // Pending custom TTS audio event does not disturb overlay or speech popup text
  listener({
    data: {
      type: "companion-assistant-reply",
      requestId: "tts-req-1",
      ok: true,
      reply: "Probando voz personalizada",
      emoji: "🎙",
      mood: "dj",
      speak: true,
      pendingAudio: true,
    },
  });
  listener({
    data: {
      type: "companion-assistant-audio",
      requestId: "tts-req-1",
      audioBase64: "",
      fallbackSystem: false,
    },
  });
  assert.equal(elements.get("compSpeechText").textContent, "Probando voz personalizada");
  assert.equal(elements.get("compSpeechEmoji").textContent, "🎙");
  assert.equal(elements.get("compLyricMain").textContent, "🎵 Hola");

  // Duplicate reply with same requestId is ignored (no extra DOM writes)
  const dupWrites = writes;
  listener({
    data: {
      type: "companion-assistant-reply",
      requestId: "tts-req-1",
      ok: true,
      reply: "DUPLICADO NO DEBE PINTARSE",
      emoji: "⚠",
      mood: "confused",
      speak: false,
    },
  });
  assert.equal(writes, dupWrites);
  assert.equal(elements.get("compSpeechText").textContent, "Probando voz personalizada");

  // Slow command while main is alive (sending companion-sync) must NOT resend cmd on wakeTimer
  const cmdsBefore = posted.filter(m => m?.type === "companion-assistant-cmd").length;
  push({ track: { title: "Canción", channel: "Artista" }, mascot: { isPlaying: true } });
  const inputEl = elements.get("compAssistantInput");
  inputEl.value = "hola como estas?";
  elements.get("compAssistantForm").dispatch("submit", { preventDefault() {} });
  await new Promise(r => setTimeout(r, 1950));
  push({ track: { title: "Canción", channel: "Artista" }, mascot: { isPlaying: true } });
  const cmdsAfter = posted.filter(m => m?.type === "companion-assistant-cmd").length;
  assert.equal(cmdsAfter - cmdsBefore, 1);

  listener({ data: { type: "companion-suspend", suspended: true } });
  listener({ data: { type: "companion-suspend", suspended: false } });
  globalThis.window.dispatchEvent(new Event("beforeunload"));
  assert.equal(cleared, true);
  assert.equal(closed, true);
});

test("initCompanionBridge forwards companion-assistant-cmd with type='cmd'", async t => {
  let listener;
  const received = [];
  const hooks = registerHooks({
    resolve(name, context, next) {
      const stubs = {
        "./rig/mascot_rig.js":
          "export class MascotRigController { start(){} stop(){} setAudioLevelsProvider(){} triggerReaction(){} } " +
          "export function releaseMascotRigNow(){} " +
          "export function setActiveMascotPack(){} " +
          "export function setDefaultMascotAudioProvider(){} " +
          "export function setMascotAccessibility(){} " +
          "export function getMascotAccessibility(){ return { reducedMotion: false, maxFps: 0 }; } " +
          "export function getDefaultMascotAudioLevels(){ return { bass: 0, mid: 0, high: 0, energy: 0, active: false, mode: 'idle' }; }",
        "../player/audio.js":
          "export function getMascotAudioLevels(){ return { bass: 0, mid: 0, high: 0, energy: 0, active: false, mode: 'idle' }; }",
        "../player/equalizer.js":
          "export function isEqEnabled(){ return false; }",
        "../player/lyrics.js":
          "export function getActiveLyricState(){ return null; } export function hasFoundLyrics(){ return false; }",
        "./rig/live2d_controller.js":
          "export class Live2DCompanionController { start(){} stop(){} } export function replaceCanvasFresh(c){ return c; } export function setLive2DLogger(){}",
        "../player/sleep_timer.js":
          "export function getSleepTimerBadgeText(){ return ''; } export function isSleepTimerActive(){ return false; }",
        "../state.js":
          "export const $ = () => null; export const $$ = () => []; export const IS_TAURI = false; export const state = { player: { current: null }, companion: { settings: {}, packs: [] }, config: {} }; export const runtime = {};",
        "../utils.js":
          "export function toast(){} export function escapeHtml(s){ return String(s); }",
        "../api.js":
          "export const api = { get: async () => ({}), post: async () => ({}) }; export function _logWebPlayer(){}",
      };
      if (name in stubs) {
        return { shortCircuit: true, url: "data:text/javascript," + encodeURIComponent(stubs[name]) };
      }
      return next(name, context);
    },
  });
  t.after(() => hooks.deregister());

  const oldWindow = Object.getOwnPropertyDescriptor(globalThis, "window");
  const oldDocument = Object.getOwnPropertyDescriptor(globalThis, "document");
  const oldBC = Object.getOwnPropertyDescriptor(globalThis, "BroadcastChannel");
  Object.defineProperty(globalThis, "window", { configurable: true, value: new EventTarget() });
  Object.defineProperty(globalThis, "document", {
    configurable: true,
    value: {
      body: { classList: { contains: () => false } },
      getElementById: () => null,
    },
  });
  Object.defineProperty(globalThis, "BroadcastChannel", {
    configurable: true,
    value: class {
      postMessage() {}
      close() {}
      set onmessage(fn) { listener = fn; }
    },
  });
  t.after(() => {
    oldWindow ? Object.defineProperty(globalThis, "window", oldWindow) : delete globalThis.window;
    oldDocument ? Object.defineProperty(globalThis, "document", oldDocument) : delete globalThis.document;
    oldBC ? Object.defineProperty(globalThis, "BroadcastChannel", oldBC) : delete globalThis.BroadcastChannel;
  });

  const { initCompanionBridge } = await import("../static/js/companion/mascot.js");
  initCompanionBridge(() => {}, (payload) => received.push(payload));

  listener({
    data: {
      type: "companion-assistant-cmd",
      requestId: "cmp-test-1",
      intent: "watch_video",
      text: "ver video",
      source: "chip",
    },
  });

  assert.equal(received.length, 1);
  assert.equal(received[0].type, "cmd");
  assert.equal(received[0].requestId, "cmp-test-1");
  assert.equal(received[0].intent, "watch_video");
  assert.equal(received[0].text, "ver video");

  // Duplicate cmd with same requestId is ignored
  listener({
    data: {
      type: "companion-assistant-cmd",
      requestId: "cmp-test-1",
      intent: "watch_video",
      text: "ver video",
      source: "chip",
    },
  });
  assert.equal(received.length, 1);

  // companion-bye resets speaking state to idle so audio ducking always restores
  listener({ data: { type: "companion-assistant-state", state: "speaking" } });
  listener({ data: { type: "companion-bye" } });
  assert.deepEqual(received.slice(-2), [
    { type: "state", state: "speaking" },
    { type: "state", state: "idle" },
  ]);
});

test("languageToBcp47 maps assistant language codes cleanly", async () => {
  const { languageToBcp47 } = await import("../static/js/companion/assistant_voice.js");
  assert.equal(languageToBcp47("es"), "es-ES");
  assert.equal(languageToBcp47("en"), "en-US");
  assert.equal(languageToBcp47("ja"), "ja-JP");
  assert.equal(languageToBcp47("es-MX"), "es-MX");
  assert.equal(languageToBcp47(""), "es-ES");
});

test("watch_ui mini-player imports floating companion and libmpv controls, and controllers expose isReady", async () => {
  const { readFileSync } = await import("node:fs");
  const watchUiSrc = readFileSync(new URL("../static/js/player/watch_ui.js", import.meta.url), "utf8");
  const mascotSrc = readFileSync(new URL("../static/js/companion/mascot.js", import.meta.url), "utf8");
  const live2dSrc = readFileSync(new URL("../static/js/companion/rig/live2d_controller.js", import.meta.url), "utf8");
  const rigSrc = readFileSync(new URL("../static/js/companion/rig/mascot_rig.js", import.meta.url), "utf8");

  assert.match(watchUiSrc, /openCompanionFloating,\s*[\s\S]*from "\.\.\/companion\/mascot\.js"/);
  assert.match(watchUiSrc, /if \(isLibmpvActive\(\)\) \{\s*libmpvControl\(\{ action: "togglePause" \}\)/);
  assert.match(watchUiSrc, /function _resolveMiniPlaybackState\(item\)/);
  assert.match(watchUiSrc, /_activePlayback\(\)\.position/);
  const engineSrc = readFileSync(new URL("../static/js/player/engine.js", import.meta.url), "utf8");
  const libmpvSrc = readFileSync(new URL("../static/js/player/libmpv_bridge.js", import.meta.url), "utf8");
  assert.match(engineSrc, /if \(document\.getElementById\("miniPlayer"\)\) _updateMiniPlayer\(\);/);
  assert.match(libmpvSrc, /new CustomEvent\("playzi-mini-sync"\)/);
  assert.match(mascotSrc, /const ready = typeof curRig\.isReady === "function" \? curRig\.isReady\(\) : true;/);
  assert.match(live2dSrc, /isReady\(\)\s*\{\s*return Boolean\(this\._ready && this\._model && this\._app && !this\._disposed\);/);
  assert.match(rigSrc, /isReady\(\)\s*\{\s*return Boolean\(this\._readyNotified && this\._running\);/);
});

test("companion hub keep-alive, split settings tabs, and updated guides are wired", async () => {
  const { readFileSync } = await import("node:fs");
  const mascotSrc = readFileSync(new URL("../static/js/companion/mascot.js", import.meta.url), "utf8");
  const themeSrc = readFileSync(new URL("../static/js/theme.js", import.meta.url), "utf8");
  const hubSrc = readFileSync(new URL("../static/js/views/companion_hub.js", import.meta.url), "utf8");
  const settingsSrc = readFileSync(new URL("../static/js/companion/settings_panel.js", import.meta.url), "utf8");
  const librarySrc = readFileSync(new URL("../static/js/views/library.js", import.meta.url), "utf8");
  const guidesSrc = readFileSync(new URL("../static/js/companion/guides.js", import.meta.url), "utf8");
  const eventsSrc = readFileSync(new URL("../static/js/events.js", import.meta.url), "utf8");
  const live2dSrc = readFileSync(new URL("../static/js/companion/rig/live2d_controller.js", import.meta.url), "utf8");
  const rigSrc = readFileSync(new URL("../static/js/companion/rig/mascot_rig.js", import.meta.url), "utf8");

  assert.match(mascotSrc, /export function shouldKeepCompanionHubMounted\(\)/);
  assert.match(mascotSrc, /hubKeepAliveMinutes/);
  assert.match(mascotSrc, /playzi-companion-hub-unloaded/);
  assert.match(themeSrc, /shouldKeepCompanionHubMounted\(\)/);
  assert.match(themeSrc, /stopCompanionHubVoice\(\)/);
  assert.match(hubSrc, /const alreadyMounted = Boolean\(root\.querySelector\("\.comp-hub"\) && document\.getElementById\("companionHubCanvas"\)\);/);
  assert.match(live2dSrc, /if \(!this\._app \|\| !this\._model \|\| !this\.canvas \|\| this\._paused\) return;/);
  assert.match(rigSrc, /setPaused\(paused\)/);

  assert.match(librarySrc, /\["companion", UI_ICONS\.sparkles\(16\), "Compañera"\]/);
  assert.match(settingsSrc, /id: "companionHubKeepAliveSelect"/);
  assert.match(settingsSrc, /id="companionAdvancedPanel"/);
  assert.match(eventsSrc, /hubKeepAliveMinutes:/);
  assert.match(eventsSrc, /"companionHubKeepAliveSelect"/);
  assert.match(eventsSrc, /"companionSpontaneousTtsToggle"/);
  assert.match(eventsSrc, /"companionMemoryEnabledToggle"/);
  assert.match(eventsSrc, /"companionVisionEnabledToggle"/);

  for (const tab of ["quickstart", "companions", "local", "llm", "tts"]) {
    assert.match(guidesSrc, new RegExp(`data-guide-tab="${tab}"`));
    assert.match(guidesSrc, new RegExp(`data-guide-pane="${tab}"`));
  }
});

test("settings save audit fixes: system voice auto-save, performanceProfile dirty flag, and LLM endpoint preserved", async () => {
  const { readFileSync } = await import("node:fs");
  const eventsSrc = readFileSync(new URL("../static/js/events.js", import.meta.url), "utf8");
  const settingsSrc = readFileSync(new URL("../static/js/companion/settings_panel.js", import.meta.url), "utf8");
  const voicePickerSrc = readFileSync(new URL("../static/js/companion/voice_picker.js", import.meta.url), "utf8");
  const companionSrc = readFileSync(new URL("../static/js/companion.js", import.meta.url), "utf8");
  const mascotSrc = readFileSync(new URL("../static/js/companion/mascot.js", import.meta.url), "utf8");

  assert.match(voicePickerSrc, /async function _loadSystemVoices|function _loadSystemVoices/);
  assert.match(voicePickerSrc, /onSelectVoice/);
  assert.match(settingsSrc, /id="companionTtsSystemVoiceLabel"/);
  assert.match(settingsSrc, /data-companion-test-system-voice="1"/);
  assert.match(eventsSrc, /if \(cfg\?\.mode === "system"\)[\s\S]*?api\.post\("\/api\/companion\/settings"/);
  assert.match(eventsSrc, /if \(mascotCb\) mascotCb\.checked = preset\.mascot;\s*\}\s*_setConfigDirty\(true\);/);
  assert.match(eventsSrc, /const llmPayload = \{\s*enabled: llmEnabled,\s*\.\.\.readEndpoint\(\),/);
  assert.match(mascotSrc, /ttsSpeed:/);
  assert.match(companionSrc, /ttsSpeed: 1\.0/);
});

test("error/unknown replies are passed to TTS when voice is enabled and non-silent", async () => {
  const { readFileSync } = await import("node:fs");
  const actionsSrc = readFileSync(new URL("../static/js/companion/assistant_actions.js", import.meta.url), "utf8");
  const mascotSrc = readFileSync(new URL("../static/js/companion/mascot.js", import.meta.url), "utf8");
  const wantSpeakBlock = actionsSrc.match(/const wantSpeak = Boolean\(\s*!privateTurn[\s\S]*?\);/);
  assert.ok(wantSpeakBlock, "expected wantSpeak block in assistant_actions.js");
  assert.doesNotMatch(wantSpeakBlock[0], /result\.ok/);
  assert.match(wantSpeakBlock[0], /String\(formatted\?\.reply \|\| ""\)\.trim\(\)/);
  assert.match(mascotSrc, /const allowSpeak = Boolean\(state\.companion\?\.settings\?\.djVoiceEnabled/);
  assert.match(mascotSrc, /speak:\s*allowSpeak/);
});
