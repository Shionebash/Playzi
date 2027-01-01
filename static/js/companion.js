import { COMPANION_SPINNER_SVG, PLAYER_ICONS, UI_ICONS } from "./icons.js";
import {
  MascotRigController,
  releaseMascotRigNow,
  setActiveMascotPack,
  setExternalPointer as setRig2DExternalPointer,
  setMascotAccessibility,
} from "./companion/rig/mascot_rig.js";
import {
  Live2DCompanionController,
  replaceCanvasFresh,
  setExternalPointer as setLive2DExternalPointer,
} from "./companion/rig/live2d_controller.js";
import { createMouthSpeechBubble } from "./companion/speech_bubble.js";
import { floatingDirectives } from "./companion/bridge/floating_directives.js";

const CROP_MODE_STORAGE_KEY = "playzi.companion.cropMode";
const UI_MODE_STORAGE_KEY = "playzi.companion.uiMode";

const _MODE_ICONS = {
  controller: (s = 15) => `<svg class="pz-ico" width="${s}" height="${s}" viewBox="0 0 24 24" fill="none" aria-hidden="true"><rect x="3" y="6" width="18" height="12" rx="4" stroke="currentColor" stroke-width="2"/><circle class="pz-ico-accent" cx="8.5" cy="12" r="2" fill="var(--accent)"/><circle cx="15.5" cy="10.5" r="1.15" fill="currentColor"/><circle cx="15.5" cy="13.5" r="1.15" fill="currentColor"/></svg>`,
  mini: (s = 15) => `<svg class="pz-ico" width="${s}" height="${s}" viewBox="0 0 24 24" fill="none" aria-hidden="true"><rect x="4" y="4" width="16" height="16" rx="4" stroke="currentColor" stroke-width="2"/><rect class="pz-ico-accent" x="8" y="13.5" width="8" height="3" rx="1.5" fill="var(--accent)"/></svg>`,
};

const _DJ_ICONS = {
  sparkles: (s = 15) => `<svg class="pz-ico" width="${s}" height="${s}" viewBox="0 0 24 24" fill="none" aria-hidden="true"><path class="pz-ico-accent" d="M11 3l1.7 4.9L17.6 9.6l-4.9 1.7L11 16.2l-1.7-4.9-4.9-1.7 4.9-1.7L11 3Z" fill="var(--accent)"/><path d="M18.6 14.2l.8 2.2 2.2.8-2.2.8-.8 2.2-.8-2.2-2.2-.8 2.2-.8.8-2.2Z" fill="currentColor"/></svg>`,
  mic: (s = 14) => `<svg class="pz-ico" width="${s}" height="${s}" viewBox="0 0 24 24" fill="none" aria-hidden="true"><rect x="9" y="3" width="6" height="11" rx="3" stroke="currentColor" stroke-width="2"/><path d="M5.5 11.5a6.5 6.5 0 0 0 13 0" stroke="currentColor" stroke-width="2" stroke-linecap="round"/><path class="pz-ico-accent" d="M12 18v3M9 21h6" stroke="var(--accent)" stroke-width="2" stroke-linecap="round"/></svg>`,
  micOff: (s = 14) => `<svg class="pz-ico" width="${s}" height="${s}" viewBox="0 0 24 24" fill="none" aria-hidden="true"><rect x="9" y="3" width="6" height="11" rx="3" stroke="currentColor" stroke-width="2"/><path d="M5.5 11.5a6.5 6.5 0 0 0 13 0M12 18v3" stroke="currentColor" stroke-width="2" stroke-linecap="round"/><path class="pz-ico-accent" d="M4 4l16 16" stroke="var(--accent)" stroke-width="2" stroke-linecap="round"/></svg>`,
  send: (s = 14) => `<svg class="pz-ico" width="${s}" height="${s}" viewBox="0 0 24 24" fill="none" aria-hidden="true"><path d="M4 12l16-8-5 16-3.2-6.8L4 12Z" stroke="currentColor" stroke-width="2" stroke-linejoin="round"/></svg>`,
};

const _iconSparkles = (s = 15) => (typeof UI_ICONS.sparkles === "function" ? UI_ICONS.sparkles(s) : _DJ_ICONS.sparkles(s));
const _iconMic = (s = 14) => (typeof UI_ICONS.mic === "function" ? UI_ICONS.mic(s) : _DJ_ICONS.mic(s));
const _iconMicOff = (s = 14) => (typeof UI_ICONS.micOff === "function" ? UI_ICONS.micOff(s) : _DJ_ICONS.micOff(s));
const _iconSend = (s = 14) => (typeof UI_ICONS.send === "function" ? UI_ICONS.send(s) : _DJ_ICONS.send(s));

const _DEFAULT_ASSISTANT_CHIPS = [
  { id: "watch_video", label: "Ver video", intent: "watch_video", text: "ver video" },
  { id: "track_radio", label: "Mix similar", intent: "track_radio", text: "mix de esta canción" },
  { id: "local_radio", label: "Radio local", intent: "local_radio", text: "pon la radio local" },
  { id: "rediscovery", label: "Redescubrir", intent: "rediscovery", text: "redescubrimiento" },
];

function _loadCropMode() {
  try {
    return localStorage.getItem(CROP_MODE_STORAGE_KEY) === "bust" ? "bust" : "full";
  } catch (_) {
    return "full";
  }
}

function _loadUiMode() {
  try {
    return localStorage.getItem(UI_MODE_STORAGE_KEY) === "controller" ? "controller" : "mini";
  } catch (_) {
    return "mini";
  }
}

const _state = {
  mascot: {
    mood: "confused",
    badge: "En pausa",
    caption: "Esperando música...",
    isPlaying: false,
    hasSyncedLyric: false,
    lyricText: "",
    nextLyricText: "",
    reactionEmoji: "",
  },
  track: null,
  audio: { bass: 0, mid: 0, high: 0, energy: 0, active: false, mode: "idle" },
  scale: 1.0,
  cropMode: _loadCropMode(),
  uiMode: _loadUiMode(),
  reducedMotion: false,
  clickThrough: false,
  suspended: false,
  assistantOpen: false,
  assistantState: "idle",
  djVoiceEnabled: false,
  llmEnabled: false,
  ttsMode: "system",
  ttsLanguage: "es",
  ttsVoice: "",
  ttsSpeed: 1.0,
  audioOnly: false,
  assistantChips: [],
};

let canvas = document.getElementById("compCanvas");
const compRoot = document.getElementById("compRoot");
const compDock = document.getElementById("compDock");
const zoomPill = document.getElementById("compZoomPill");
const lyricMain = document.getElementById("compLyricMain");
const lyricSub = document.getElementById("compLyricSub");
const statusLabel = document.getElementById("compStatusLabel");
const viewMeta = document.getElementById("compViewMeta");
const stage = document.getElementById("compStage");
const stageLoaderEl = document.getElementById("compStageLoader");
const stageLoaderRingEl = document.getElementById("compStageLoaderRing");
const stageLoaderSubEl = document.getElementById("compStageLoaderSub");
const playBtn = document.getElementById("compPlay");
const frameBtn = document.getElementById("compFrameMode");
const uiModeBtn = document.getElementById("compUiMode");
const clickThroughBtn = document.getElementById("compClickThrough");
const assistantBtn = document.getElementById("compAssistantBtn");
const assistantPanel = document.getElementById("compAssistantPanel");
const assistantCloseBtn = document.getElementById("compAssistantClose");
const chatStatusEl = document.getElementById("compChatStatus");
const chatEmptyEl = document.getElementById("compChatEmpty");
const chatIconEl = document.getElementById("compChatIcon");
const assistantLogEl = document.getElementById("compAssistantLog");
const assistantChipsEl = document.getElementById("compAssistantChips");
const assistantForm = document.getElementById("compAssistantForm");
const assistantInput = document.getElementById("compAssistantInput");
const assistantSendBtn = document.getElementById("compAssistantSend");
const voiceBtn = document.getElementById("compVoiceBtn");
const speechPopup = document.getElementById("compSpeechPopup");
const speechEmoji = document.getElementById("compSpeechEmoji");
const speechText = document.getElementById("compSpeechText");
const speechCloseBtn = document.getElementById("compSpeechClose");
const _stageHost = document.getElementById("compMainCol") || document.getElementById("compStage");
let _mouthBubble = null;
function _getMouthBubble() {
  if (!_mouthBubble && _stageHost && typeof _stageHost.getBoundingClientRect === "function" && (!speechPopup || typeof speechPopup.querySelector === "function")) {
    _mouthBubble = createMouthSpeechBubble(_stageHost, {
      getAnchor: () => rig?.getMouthAnchor?.() || null,
      existingEl: speechPopup || null,
      safeTop: 44,
      onChipClick: (prompt) => {
        if (prompt && typeof _sendAssistantCmd === "function") {
          _sendAssistantCmd(prompt);
        }
      },
    });
  }
  return _mouthBubble;
}

let _pillTimer = null;
let _lyricSwapTimer = null;
let _pendingLyric = null;
let _lastChipsSig = "";
let _speechHideTimer = null;
let _speechHovered = false;
let _speechVisible = false;
let _pendingLogEl = null;
let _lastChatSyncSig = null;

function _safeCardThumbUrl(raw) {
  const s = String(raw || "").trim();
  if (!s) return "";
  if (/^https?:\/\//i.test(s) || s.startsWith("/")) return s;
  return "";
}

function _appendChatMsg(role, text, { ok = true, pending = false, spontaneous = false, greetingChips = null, candidates = null, candidateLayout = null, searchQuery = "" } = {}) {
  if (!assistantLogEl || typeof document.createElement !== "function" || typeof assistantLogEl.appendChild !== "function") {
    return null;
  }
  const clean = String(text || "").trim();
  if (!clean) return null;
  if (_pendingLogEl && !pending) {
    _pendingLogEl.remove?.();
    _pendingLogEl = null;
  }
  if (chatEmptyEl) chatEmptyEl.hidden = true;
  const el = document.createElement("div");
  el.className = `comp-chat-msg comp-chat-msg--${role}${!ok ? " is-error" : ""}${pending ? " comp-chat-msg--pending" : ""}${spontaneous ? " comp-chat-msg--spontaneous" : ""}`;
  if (spontaneous && role === "bot" && !pending) {
    const tag = document.createElement("span");
    tag.className = "comp-chat-msg-tag";
    tag.textContent = "En vivo";
    el.appendChild(tag);
    const bodySpan = document.createElement("span");
    bodySpan.textContent = clean;
    el.appendChild(bodySpan);
  } else {
    el.textContent = clean;
  }
  assistantLogEl.appendChild(el);
  if (role === "bot" && !pending && Array.isArray(greetingChips) && greetingChips.length > 0) {
    const greetWrap = document.createElement("div");
    greetWrap.className = "comp-chat-alts";
    for (const c of greetingChips.slice(0, 2)) {
      if (!c || !c.label || !c.action) continue;
      const gbtn = document.createElement("button");
      gbtn.type = "button";
      gbtn.className = "comp-chat-alt-btn";
      gbtn.textContent = String(c.label);
      if (gbtn.dataset) {
        gbtn.dataset.greetingChip = JSON.stringify(c);
      }
      gbtn.setAttribute?.("data-no-drag", "");
      greetWrap.appendChild(gbtn);
    }
    if (greetWrap.children?.length || greetWrap.childNodes?.length) {
      assistantLogEl.appendChild(greetWrap);
    }
  }
  const hasCandidates = role === "bot" && !pending && Array.isArray(candidates) && candidates.length > 0;
  const isVideoCards = hasCandidates && (candidateLayout === "cards" || candidates.some((c) => c?.kind === "video"));
  if (isVideoCards) {
    const wrap = document.createElement("div");
    wrap.className = "comp-chat-cards";
    for (const c of candidates.slice(0, 5)) {
      if (!c || !Number.isFinite(Number(c.index))) continue;
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = `comp-chat-card${c.active ? " is-active" : ""}`;
      if (btn.dataset) {
        btn.dataset.candidateIndex = String(c.index);
        btn.dataset.candidateUrl = c.url || "";
      }
      btn.setAttribute?.("data-no-drag", "");

      const thumbBox = document.createElement("span");
      thumbBox.className = "comp-chat-card-thumb";
      const safeThumb = _safeCardThumbUrl(c.thumbnail);
      if (safeThumb) {
        const img = document.createElement("img");
        img.src = safeThumb;
        img.alt = "";
        img.loading = "lazy";
        img.setAttribute?.("referrerpolicy", "no-referrer");
        thumbBox.appendChild(img);
      }
      const durText = c.live ? "EN VIVO" : String(c.durationText || "").trim();
      if (durText) {
        const dur = document.createElement("span");
        dur.className = `comp-chat-card-dur${c.live ? " is-live" : ""}`;
        dur.textContent = durText;
        thumbBox.appendChild(dur);
      }

      const body = document.createElement("span");
      body.className = "comp-chat-card-body";
      const titleEl = document.createElement("span");
      titleEl.className = "comp-chat-card-title";
      titleEl.textContent = String(c.title || "Sin título");
      body.appendChild(titleEl);
      const metaParts = [String(c.artist || "").trim(), String(c.publishedTimeText || "").trim()].filter(Boolean);
      if (metaParts.length > 0) {
        const metaEl = document.createElement("span");
        metaEl.className = "comp-chat-card-meta";
        metaEl.textContent = metaParts.join(" · ");
        body.appendChild(metaEl);
      }

      btn.appendChild(thumbBox);
      btn.appendChild(body);
      wrap.appendChild(btn);
    }
    if (searchQuery) {
      const moreBtn = document.createElement("button");
      moreBtn.type = "button";
      moreBtn.className = "comp-chat-more-btn";
      moreBtn.textContent = "Ver más en Búsqueda";
      if (moreBtn.dataset) moreBtn.dataset.openSearch = String(searchQuery);
      moreBtn.setAttribute?.("data-no-drag", "");
      wrap.appendChild(moreBtn);
    }
    if (wrap.children?.length || wrap.childNodes?.length) {
      assistantLogEl.appendChild(wrap);
    }
  } else if (hasCandidates && candidates.length > 1) {
    const alts = document.createElement("div");
    alts.className = "comp-chat-alts";
    for (const c of candidates.slice(0, 3)) {
      if (!c || !Number.isFinite(Number(c.index))) continue;
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = `comp-chat-alt-btn${c.active ? " is-active" : ""}`;
      const labelTitle = String(c.title || "").slice(0, 34);
      const labelArtist = String(c.artist || "").slice(0, 20);
      btn.textContent = labelArtist ? `${c.index}. ${labelArtist} · ${labelTitle}` : `${c.index}. ${labelTitle}`;
      if (btn.dataset) {
        btn.dataset.candidateIndex = String(c.index);
        btn.dataset.candidateUrl = c.url || "";
        btn.dataset.candidateLabel = btn.textContent;
      }
      btn.setAttribute?.("data-no-drag", "");
      alts.appendChild(btn);
    }
    if (alts.children?.length || alts.childNodes?.length) {
      assistantLogEl.appendChild(alts);
    }
  }
  if (Array.isArray(assistantLogEl.children) || assistantLogEl.children) {
    while (assistantLogEl.children.length > 36) {
      assistantLogEl.firstChild?.remove?.();
    }
  }
  assistantLogEl.hidden = false;
  assistantLogEl.scrollTop = assistantLogEl.scrollHeight;
  if (pending) _pendingLogEl = el;
  return el;
}

function _hydrateChatLogFromSync(messages) {
  if (!Array.isArray(messages) || !assistantLogEl) return;
  const sig = messages.map((m) => `${m?.id || ""}:${m?.role || ""}:${m?.text || ""}:${m?.spontaneous ? 1 : 0}:${m?.candidateLayout || ""}:${Array.isArray(m?.greetingChips) ? m.greetingChips.map((g) => `${g?.action || ""}:${g?.label || ""}`).join(",") : ""}:${Array.isArray(m?.candidates) ? m.candidates.map((c) => `${c.index}:${c.active ? 1 : 0}`).join(",") : ""}`).join("|");
  if (sig === _lastChatSyncSig) return;
  _lastChatSyncSig = sig;
  if (typeof document.createElement !== "function" || typeof assistantLogEl.appendChild !== "function") return;
  if (typeof assistantLogEl.replaceChildren === "function") {
    assistantLogEl.replaceChildren();
  } else if ("innerHTML" in assistantLogEl) {
    assistantLogEl.innerHTML = "";
  }
  _pendingLogEl = null;
  if (chatEmptyEl) chatEmptyEl.hidden = messages.length > 0;
  for (const m of messages.slice(-24)) {
    if (!m || !m.text) continue;
    _appendChatMsg(m.role === "user" ? "user" : "bot", m.text, {
      ok: m.ok !== false,
      pending: false,
      spontaneous: Boolean(m.spontaneous),
      greetingChips: m.greetingChips,
      candidates: m.candidates,
      candidateLayout: m.candidateLayout || null,
      searchQuery: m.searchQuery || "",
    });
  }
}

function _clearSpeechTimer() {
  if (_speechHideTimer) {
    clearTimeout(_speechHideTimer);
    _speechHideTimer = null;
  }
}

function _hideSpeechPopup() {
  _clearSpeechTimer();
  _speechVisible = false;
  _mouthBubble?.hide?.();
  if (speechText) speechText.textContent = "";
  if (!speechPopup) return;
  speechPopup.classList?.remove?.("is-visible");
  speechPopup.classList?.remove?.("is-speaking");
  speechPopup.hidden = true;
}

function _scheduleSpeechHide(delayMs) {
  _clearSpeechTimer();
  if (!_speechVisible || _speechHovered || _state.assistantState === "speaking") return;
  const ms = Math.max(2500, Number(delayMs) || 4500);
  if (typeof setTimeout === "function") {
    _speechHideTimer = setTimeout(() => {
      _speechHideTimer = null;
      _hideSpeechPopup();
    }, ms);
  }
}

function _showSpeechPopup(text, { emoji = "", ok = true, speaking = false, chips = [] } = {}) {
  const cleanText = String(text || "").trim();
  const cleanEmoji = String(emoji || "").trim();
  if (!cleanText && !cleanEmoji) return;
  _clearSpeechTimer();
  _speechVisible = true;
  const bubble = _getMouthBubble();
  if (bubble) {
    bubble.show(cleanText || cleanEmoji, { emoji: cleanEmoji, ok, speaking, chips });
    return;
  }
  if (speechEmoji) speechEmoji.textContent = cleanEmoji || (ok ? "💬" : "⚠");
  if (speechText) speechText.textContent = cleanText || cleanEmoji;
  if (speechPopup) {
    speechPopup.classList?.toggle?.("is-error", !ok);
    speechPopup.classList?.toggle?.("is-speaking", Boolean(speaking));
    speechPopup.hidden = false;
    speechPopup.classList?.add?.("is-visible");
  }
  if (!speaking) {
    const readMs = Math.max(5500, Math.min(11000, 3800 + cleanText.length * 45));
    _scheduleSpeechHide(readMs);
  }
}
let _reqCounter = 0;
let _voiceModule = null;
let _voiceModulePromise = null;
let _recognizer = null;
let _mainAlive = false;
let _lastMainSyncAt = 0;
let _pendingReq = null;
const _handledReplyIds = new Set();
let _activeAudioReqId = "";
let _activeAudioReplyText = "";
let _audioWaitTimer = null;

function _markReplyHandled(id) {
  const key = String(id || "").trim();
  if (!key) return false;
  if (_handledReplyIds.has(key)) return true;
  _handledReplyIds.add(key);
  if (_handledReplyIds.size > 60) {
    const oldest = _handledReplyIds.values().next().value;
    if (oldest !== undefined) _handledReplyIds.delete(oldest);
  }
  return false;
}

function _hasSpeechRecognition() {
  return typeof window !== "undefined"
    && ("SpeechRecognition" in window || "webkitSpeechRecognition" in window);
}

function _escapeHtml(str) {
  return String(str)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function _normalizeChips(rawChips) {
  if (!Array.isArray(rawChips)) return [];
  const out = [];
  for (const item of rawChips) {
    if (!item || typeof item !== "object") continue;
    const label = String(item.label || "").trim();
    const text = String(item.text || label).trim();
    if (!label || !text) continue;
    const id = String(item.id || item.intent || label).trim();
    const intent = String(item.intent || "").trim();
    out.push({ id, label, intent, text });
  }
  return out;
}

function _chipsSignature(chips) {
  return chips.map((c) => `${c.id}:${c.label}`).join("|");
}

function _renderAssistantChips(chips) {
  const list = Array.isArray(chips) ? chips : [];
  const sig = _chipsSignature(list);
  if (sig === _lastChipsSig) return;
  _lastChipsSig = sig;
  if (!assistantChipsEl) return;

  if (typeof document.createElement === "function" && typeof assistantChipsEl.appendChild === "function") {
    const nodes = list.map((chip) => {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "comp-assistant-chip";
      btn.textContent = chip.label;
      if (btn.dataset) {
        btn.dataset.chipId = chip.id;
        btn.dataset.chipIntent = chip.intent;
        btn.dataset.chipText = chip.text;
      }
      btn.setAttribute?.("data-no-drag", "");
      return btn;
    });
    if (typeof assistantChipsEl.replaceChildren === "function") {
      assistantChipsEl.replaceChildren(...nodes);
    } else {
      assistantChipsEl.innerHTML = "";
      for (const node of nodes) assistantChipsEl.appendChild(node);
    }
    return;
  }

  assistantChipsEl.innerHTML = list
    .map(
      (chip) =>
        `<button type="button" class="comp-assistant-chip" data-chip-id="${_escapeHtml(chip.id)}" data-chip-intent="${_escapeHtml(chip.intent)}" data-chip-text="${_escapeHtml(chip.text)}" data-no-drag>${_escapeHtml(chip.label)}</button>`,
    )
    .join("");
}

const avatarDirectives = floatingDirectives((directiveId, result) => {
  _send({type:"companion-rig-execution", directiveId, result});
}, Date.now, () => _state.assistantState === "idle" && !_state.reducedMotion &&
  !document.body?.classList?.contains("no-animations") &&
  !window.matchMedia?.("(prefers-reduced-motion: reduce)")?.matches);
let _speakCadenceTimer = null;

function _clearSpeakCadenceTimer() {
  if (_speakCadenceTimer) {
    clearTimeout(_speakCadenceTimer);
    _speakCadenceTimer = null;
  }
}

function _startBriefSpeakCadence(ms) {
  _clearSpeakCadenceTimer();
  const duration = Math.max(0, Number(ms) || 0);
  if (duration <= 0) return;
  _setAssistantState("speaking");
  _speakCadenceTimer = setTimeout(() => {
    _speakCadenceTimer = null;
    if (_state.assistantState === "speaking" && !_activeAudioReqId) {
      _setAssistantState("idle");
    }
  }, duration);
  _speakCadenceTimer?.unref?.();
}

function _publishRigCapabilities() {

  const profile = rig?.getCapabilityProfile?.();
  if (profile) {
    _send({ type: "companion-rig-capabilities", profile });
  }
}

function _loadVoiceModule() {
  if (_voiceModule) return Promise.resolve(_voiceModule);
  if (!_voiceModulePromise) {
    _voiceModulePromise = import("./companion/assistant_voice.js")
      .then((mod) => {
        _voiceModule = mod;
        return mod;
      })
      .catch(() => {
        _voiceModulePromise = null;
        return null;
      });
  }
  return _voiceModulePromise;
}

function _stopVoiceRecognition() {
  const rec = _recognizer;
  _recognizer = null;
  if (rec) {
    try {
      rec.abort?.();
    } catch (_) {}
  }
}

function _setAssistantLip(level) {
  const prev = typeof _state.mascot.behavior === "object" && _state.mascot.behavior ? _state.mascot.behavior : {};
  if (level === null || level === undefined) {
    if ("assistantLip" in prev) {
      _state.mascot.behavior = { ...prev, assistantLip: null };
    }
    return;
  }
  if (typeof level === "object" && level !== null) {
    _state.mascot.behavior = {
      ...prev,
      assistantLip: {
        open: Math.max(0, Math.min(1, Number(level.open) || 0)),
        form: Math.max(-0.8, Math.min(1, Number(level.form) || 0)),
        viseme: String(level.viseme || "closed"),
      },
    };
    return;
  }
  const clamped = Math.max(0, Math.min(1, Number(level) || 0));
  _state.mascot.behavior = { ...prev, assistantLip: clamped };
}

function _clearAudioWait() {
  if (_audioWaitTimer) {
    clearTimeout(_audioWaitTimer);
    _audioWaitTimer = null;
  }
}

function _clearPendingReq() {
  if (_pendingReq?.wakeTimer) clearTimeout(_pendingReq.wakeTimer);
  if (_pendingReq?.hardTimer) clearTimeout(_pendingReq.hardTimer);
  _pendingReq = null;
}

function _speakWithSystemFallback(replyText) {
  if (!replyText || !_state.djVoiceEnabled) {
    if (_state.assistantState === "speaking") _setAssistantState("idle");
    _setAssistantLip(null);
    return;
  }
  _loadVoiceModule().then((mod) => {
    if (_cleanedUp) return;
    const started = Boolean(
      mod?.speakDjReply?.(replyText, {
        enabled: true,
        lang: mod.languageToBcp47 ? mod.languageToBcp47(_state.ttsLanguage) : "es-ES",
        voice: _state.ttsVoice || "",
        speed: _state.ttsSpeed ?? 1.0,
        onStart: () => _setAssistantState("speaking"),
        onPulse: (lvl) => _setAssistantLip(lvl),
        onEnd: () => {
          _setAssistantLip(null);
          if (_state.assistantState === "speaking") _setAssistantState("idle");
        },
      }),
    );
    if (!started) {
      _setAssistantLip(null);
      if (_state.assistantState === "speaking") _setAssistantState("idle");
    }
  });
}

function _setAssistantState(nextState) {
  const valid = nextState === "listening" || nextState === "thinking" || nextState === "speaking"
    ? nextState
    : "idle";
  const prevState = _state.assistantState;
  if (prevState === valid) return;
  _state.assistantState = valid;
  _state.mascot.behavior = {
    ...(typeof _state.mascot.behavior === "object" && _state.mascot.behavior ? _state.mascot.behavior : {}),
    assistantState: valid,
    ...(valid !== "speaking" ? { assistantLip: null } : {}),
  };
  if (chatStatusEl) {
    chatStatusEl.textContent = valid === "listening"
      ? "Escuchando..."
      : valid === "thinking"
        ? "Pensando..."
        : valid === "speaking"
          ? "Hablando..."
          : "Listo";
  }
  _mouthBubble?.setSpeaking?.(valid === "speaking");
  if (speechPopup) {
    speechPopup.classList?.toggle?.("is-speaking", valid === "speaking");
  }
  if (prevState === "speaking" && valid !== "speaking" && _speechVisible) {
    _scheduleSpeechHide(4200);
  }
  if (voiceBtn) {
    const isListening = valid === "listening";
    voiceBtn.classList?.toggle?.("is-listening", isListening);
    voiceBtn.classList?.toggle?.("is-busy", valid === "thinking");
    voiceBtn.setAttribute?.("aria-pressed", isListening ? "true" : "false");
    const label = isListening ? "Detener dictado" : "Hablar";
    voiceBtn.title = isListening ? label : "Hablar (Push-to-Talk)";
    voiceBtn.setAttribute?.("aria-label", label);
    voiceBtn.innerHTML = isListening ? _iconMicOff(14) : _iconMic(14);
  }
  _send({ type: "companion-assistant-state", state: valid });
}

function _setAssistantOpen(open, { focusInput = false } = {}) {
  const next = Boolean(open);
  _state.assistantOpen = next;
  if (next && compRoot?.dataset && !compRoot.dataset.chatSide) {
    compRoot.dataset.chatSide = "left";
  }
  if (assistantPanel) assistantPanel.hidden = !next;
  if (assistantBtn) {
    assistantBtn.setAttribute?.("aria-expanded", next ? "true" : "false");
    const label = next ? "Cerrar asistente DJ" : "Abrir asistente DJ";
    assistantBtn.setAttribute?.("aria-label", label);
    assistantBtn.title = next ? "Cerrar asistente DJ (Esc)" : "Asistente DJ (Ctrl+Alt+D)";
  }
  compRoot?.classList?.toggle?.("is-assistant-open", next);
  const invoke = window.__TAURI__?.core?.invoke;
  if (typeof invoke === "function") {
    Promise.resolve(invoke("set_companion_chat_open", { open: next }))
      .then((res) => {
        if (next && res?.side && compRoot?.dataset) {
          compRoot.dataset.chatSide = res.side === "right" ? "right" : "left";
        }
        _syncDockHeightVar();
        requestAnimationFrame?.(() => {
          _syncDockHeightVar();
          _mouthBubble?.reposition?.();
        });
      })
      .catch(() => {});
  }
  if (next) {
    const activeChips = _state.assistantChips.length ? _state.assistantChips : _DEFAULT_ASSISTANT_CHIPS;
    _renderAssistantChips(activeChips);
    _syncDockHeightVar();
    _mouthBubble?.reposition?.();
    if (focusInput && typeof assistantInput?.focus === "function") {
      assistantInput.focus();
    }
  } else {
    _stopVoiceRecognition();
    if (_state.assistantState === "listening") _setAssistantState("idle");
    _syncDockHeightVar();
    _mouthBubble?.reposition?.();
  }
}

function _sendAssistantCmd(rawText, { intent, args, candidateIndex, alternatives, source = "text" } = {}) {
  const text = String(rawText || "").trim();
  if (!text && !intent) return false;
  _clearAudioWait();
  _clearPendingReq();
  _activeAudioReqId = "";
  _activeAudioReplyText = "";
  const requestId = `cmp-${Date.now().toString(36)}-${++_reqCounter}`;
  const msg = {
    type: "companion-assistant-cmd",
    requestId,
    text,
    source,
  };
  if (alternatives) msg.alternatives = alternatives;
  if (intent) msg.intent = String(intent);
  if (args && typeof args === "object") msg.args = args;
  if (Number.isFinite(candidateIndex)) msg.candidateIndex = Number(candidateIndex);
  if (intent === "open_search") {
    _send(msg);
    return true;
  }
  _appendChatMsg("user", text);
  _appendChatMsg("bot", "Pensando...", { pending: true });
  _setAssistantState("thinking");
  _pendingReq = {
    id: requestId,
    msg,
    retried: false,
    wakeTimer: typeof setTimeout === "function"
      ? setTimeout(() => {
          if (!_pendingReq || _pendingReq.id !== requestId) return;
          const mainIsStale = !_mainAlive || (Date.now() - _lastMainSyncAt > 4000);
          if (!mainIsStale) return;
          if (!_pendingReq.retried && window.__TAURI__?.core?.invoke) {
            _pendingReq.retried = true;
            window.__TAURI__.core.invoke("show_main_window").catch(() => {});
          }
        }, 1800)
      : null,
    hardTimer: typeof setTimeout === "function"
      ? setTimeout(() => {
          if (!_pendingReq || _pendingReq.id !== requestId) return;
          _clearPendingReq();
          if (_state.assistantState === "thinking") _setAssistantState("idle");
          _appendChatMsg("bot", "Sin respuesta de Playzi.", { ok: false });
          _showSpeechPopup("Sin respuesta de Playzi.", { emoji: "⚠", ok: false, speaking: false });
          _showPill("Sin respuesta de Playzi");
        }, _state.llmEnabled ? 95000 : 12000)
      : null,
  };
  _send(msg);
  return true;
}

function _isReducedMotion() {
  return Boolean(
    _state.reducedMotion
    || document.body.classList.contains("reduced-motion")
    || document.body.classList.contains("no-animations")
    || window.matchMedia?.("(prefers-reduced-motion: reduce)")?.matches
  );
}

let _lastDockHeight = 0;
let _dockResizeObs = null;

function _syncDockHeightVar() {
  if (!compRoot || !compDock) return;
  const h = Math.max(44, Math.round(compDock.offsetHeight || 56));
  if (h === _lastDockHeight) return;
  _lastDockHeight = h;
  compRoot.style?.setProperty?.("--comp-dock-h", `${h}px`);
}

if (typeof ResizeObserver !== "undefined" && compDock) {
  _dockResizeObs = new ResizeObserver(_syncDockHeightVar);
  _dockResizeObs.observe(compDock);
}

function _showPill(text) {
  if (!zoomPill) return;
  _syncDockHeightVar();
  zoomPill.textContent = text;
  zoomPill.classList.add("is-visible");
  if (_pillTimer) clearTimeout(_pillTimer);
  _pillTimer = setTimeout(() => {
    zoomPill.classList.remove("is-visible");
    _pillTimer = null;
  }, 1350);
}

function _syncFrameButton() {
  if (!frameBtn) return;
  const isFull = _state.cropMode === "full";
  frameBtn.innerHTML = isFull ? UI_ICONS.frameBust(14) : UI_ICONS.frameFull(14);
  frameBtn.title = isFull ? "Cambiar a encuadre busto" : "Cambiar a cuerpo completo";
  frameBtn.setAttribute("aria-label", frameBtn.title);
  if (viewMeta) {
    const modeLabel = isFull ? "Completo" : "Busto";
    viewMeta.textContent = `${modeLabel} · ${Math.round(_state.scale * 100)}%`;
  }
}

function _syncUiMode() {
  const isController = _state.uiMode === "controller";
  if (compRoot) compRoot.dataset.mode = isController ? "controller" : "mini";
  if (uiModeBtn) {
    uiModeBtn.innerHTML = isController ? _MODE_ICONS.mini(15) : _MODE_ICONS.controller(15);
    const label = isController ? "Cambiar a Modo Mini" : "Cambiar a micro-mando";
    uiModeBtn.title = label;
    uiModeBtn.setAttribute("aria-label", label);
    uiModeBtn.setAttribute("aria-pressed", isController ? "true" : "false");
  }
  _syncDockHeightVar();
  requestAnimationFrame(_syncDockHeightVar);
}

const _initControlIcons = () => {
  const map = [
    ["compClickThrough", UI_ICONS.clickThrough(14)],
    ["compScaleDown", UI_ICONS.minus(14)],
    ["compScaleUp", UI_ICONS.plus(14)],
    ["compPrev", PLAYER_ICONS.prev(15)],
    ["compPlay", PLAYER_ICONS.play(16)],
    ["compNext", PLAYER_ICONS.next(15)],
    ["compClose", UI_ICONS.close(14)],
    ["compAssistantBtn", _iconSparkles(15)],
    ["compChatIcon", _iconSparkles(14)],
    ["compAssistantClose", UI_ICONS.close(13)],
    ["compSpeechClose", UI_ICONS.close(12)],
    ["compVoiceBtn", _iconMic(14)],
    ["compAssistantSend", _iconSend(14)],
    ["compStageLoaderRing", COMPANION_SPINNER_SVG],
  ];
  for (const [id, markup] of map) {
    const el = document.getElementById(id);
    if (el) el.innerHTML = markup;
  }
  if (voiceBtn) voiceBtn.hidden = !_hasSpeechRecognition();
  _syncFrameButton();
  _syncUiMode();
};
_initControlIcons();

let _lastPlayingIcon = null;

let _activePackKey = "";
let _activeControllerKind = "";
let _livePack = null;
let _failedLive2dKey = "";
let rig = null;
let _bootFallbackTimer = null;
let _stageLoaderTimer = null;

function _setStageLoading(loading, subText = "") {
  if (_stageLoaderTimer) {
    clearTimeout(_stageLoaderTimer);
    _stageLoaderTimer = null;
  }
  if (loading) {
    avatarDirectives.loading();
    if (subText && stageLoaderSubEl) stageLoaderSubEl.textContent = subText;
    if (stageLoaderEl) stageLoaderEl.hidden = false;
    stage?.classList?.add("is-loading");
    return;
  }
  stage?.classList?.remove("is-loading");
  if (!stageLoaderEl) return;
  if (_state.reducedMotion || typeof setTimeout !== "function") {
    stageLoaderEl.hidden = true;
    return;
  }
  _stageLoaderTimer = setTimeout(() => {
    _stageLoaderTimer = null;
    if (!stage?.classList?.contains?.("is-loading")) {
      stageLoaderEl.hidden = true;
    }
  }, 240);
}

function _handlePet() {
  _send({ type: "companion-action", action: "pet" });
}

function _ensureDefaultRigStarted() {
  if (rig || _cleanedUp) return;
  _activePackKey = "default:rig2d:";
  _activeControllerKind = "rig2d";
  _setStageLoading(true, "Cargando assets…");
  rig = new MascotRigController(canvas, () => _state.mascot, {
    cropMode: _state.cropMode,
    onReady: () => {
      _setStageLoading(false);
      avatarDirectives.ready(rig);
      _publishRigCapabilities();
    },
    onError: () => _setStageLoading(false),
  });
  rig.setAudioLevelsProvider(() => _state.audio);
  if (!_state.suspended) rig.start();
}

// Wait briefly for the main window's initial companion-sync so Live2D packs do
// not flash Rig2D and swap the canvas right on startup.
_setStageLoading(true, "Preparando assets");
_bootFallbackTimer = setTimeout(() => {
  _bootFallbackTimer = null;
  _ensureDefaultRigStarted();
}, 150);

function _switchControllerForPack(pack) {
  if (_bootFallbackTimer) {
    clearTimeout(_bootFallbackTimer);
    _bootFallbackTimer = null;
  }
  const id = String(pack?.id || "default");
  const kind = pack?.kind === "live2d" && pack?.modelFile ? "live2d" : "rig2d";
  const modelFile = kind === "live2d" ? String(pack.modelFile || "") : "";
  const baseUrl = String(pack?.baseUrl || "");
  const nextKey = `${id}:${kind}:${modelFile}`;
  if (nextKey === _activePackKey) return;
  if (kind === "live2d" && nextKey === _failedLive2dKey) return;
  if (nextKey !== _failedLive2dKey) _failedLive2dKey = "";
  _activePackKey = nextKey;
  _lastPackOverridesSig = pack && typeof pack === "object" && "overrides" in pack
    ? JSON.stringify(pack.overrides || null)
    : null;

  if (kind === "live2d") {
    if (rig) {
      rig.stop();
      canvas = replaceCanvasFresh(canvas);
    }
    _livePack = pack;
    _activeControllerKind = "live2d";
    _setStageLoading(true, "Cargando modelo y texturas…");
    rig = new Live2DCompanionController(canvas, () => _state.mascot, {
      baseUrl,
      modelFile,
      packId: id,
      packOverrides: pack?.overrides || null,
      cropMode: _state.cropMode,
      viewScope: "floating",
      onPet: _handlePet,
      onReady: () => {
        if (_activePackKey !== nextKey) return;
        _setStageLoading(false);
        avatarDirectives.ready(rig);
        _publishRigCapabilities();
      },
      onError: () => {
        if (_activePackKey !== nextKey) return;
        _failedLive2dKey = nextKey;
        _activePackKey = "default:rig2d:";
        rig?.stop();
        canvas = replaceCanvasFresh(canvas);
        _activeControllerKind = "rig2d";
        setActiveMascotPack?.("default");
        _setStageLoading(true, "Cargando assets…");
        rig = new MascotRigController(canvas, () => _state.mascot, {
          cropMode: _state.cropMode,
          onReady: () => {
            if (_activePackKey !== "default:rig2d:") return;
            _setStageLoading(false);
            avatarDirectives.ready(rig);
            _publishRigCapabilities();
          },
          onError: () => _setStageLoading(false),
        });
        rig.setAudioLevelsProvider(() => _state.audio);
        if (!_state.suspended) rig.start();
      },
    });
    rig.setAudioLevelsProvider(() => _state.audio);
    if (!_state.suspended) rig.start();
  } else {
    setActiveMascotPack?.(id, baseUrl);
    if (_activeControllerKind !== "rig2d" || !rig) {
      if (rig) {
        rig.stop();
        canvas = replaceCanvasFresh(canvas);
      }
      _activeControllerKind = "rig2d";
      _setStageLoading(true, "Cargando assets…");
      rig = new MascotRigController(canvas, () => _state.mascot, {
        cropMode: _state.cropMode,
        onReady: () => {
          if (_activePackKey !== nextKey) return;
          _setStageLoading(false);
          avatarDirectives.ready(rig);
          _publishRigCapabilities();
        },
        onError: () => _setStageLoading(false),
      });
      rig.setAudioLevelsProvider(() => _state.audio);
      if (!_state.suspended) rig.start();
    }
  }
}

function _renderOverlay() {
  const m = _state.mascot;
  const trackTitle = _state.track?.title || "";
  const trackArtist = _state.track?.channel || "";
  let main, sub;

  const duplicate = _speechVisible && !speechPopup?.hidden &&
    m.caption && m.caption.trim() === speechText?.textContent?.trim();
  if (m.reactionEmoji && !duplicate) {
    main = `${m.reactionEmoji} ${m.caption || ""}`.trim();
    sub = trackTitle || m.badge || "";
  } else if (m.hasSyncedLyric && m.lyricText) {
    main = m.lyricText;
    sub = m.nextLyricText || trackTitle || "";
  } else if (trackTitle) {
    main = trackTitle;
    sub = trackArtist || m.badge || "";
  } else {
    main = "Playzi Compañera";
    sub = duplicate ? "" : m.caption || "Esperando música...";
  }
  // Audio levels arrive every 66 ms, much more often than the text changes.
  // The 66 ms audio update must not restart the 70 ms lyric transition.
  if (_lyricSwapTimer && main !== _pendingLyric) {
    clearTimeout(_lyricSwapTimer);
    _lyricSwapTimer = _pendingLyric = null;
    lyricMain?.classList.remove("is-swapping");
  }
  if (lyricMain && !_lyricSwapTimer && lyricMain.textContent !== main) {
    if (_isReducedMotion() || !lyricMain.textContent) {
      lyricMain.textContent = main;
      lyricMain.classList.remove("is-swapping");
    } else {
      lyricMain.classList.add("is-swapping");
      _pendingLyric = main;
      _lyricSwapTimer = setTimeout(() => {
        lyricMain.textContent = main;
        lyricMain.classList.remove("is-swapping");
        _lyricSwapTimer = _pendingLyric = null;
        _syncDockHeightVar();
      }, 70);
    }
  }
  if (lyricSub && lyricSub.textContent !== sub) {
    lyricSub.textContent = sub;
    lyricSub.title = sub;
  }
  const isPlaying = Boolean(m.isPlaying);
  compRoot?.classList.toggle("is-playing", isPlaying);
  if (statusLabel) {
    const nextStatus = m.badge || (isPlaying ? "Reproduciendo" : "En pausa");
    if (statusLabel.textContent !== nextStatus) statusLabel.textContent = nextStatus;
  }
  if (playBtn && _lastPlayingIcon !== isPlaying) {
    _lastPlayingIcon = isPlaying;
    const label = isPlaying ? "Pausar" : "Reproducir";
    playBtn.innerHTML = isPlaying ? PLAYER_ICONS.pause(16) : PLAYER_ICONS.play(16);
    playBtn.title = label;
    playBtn.setAttribute("aria-label", label);
    playBtn.setAttribute("aria-pressed", isPlaying ? "true" : "false");
  }
}

const ch = typeof BroadcastChannel !== "undefined" ? new BroadcastChannel("playzi-companion") : null;
let _pingTimer = null;
let _unlistenClickThrough = null;
let _unlistenOpenAssistant = null;
let _unlistenGlobalPointer = null;
let _lastAccSig = "";
let _lastPackOverridesSig = null;
let _cleanedUp = false;

function _send(msg) {
  try {
    ch?.postMessage(msg);
  } catch (_) {}
}

function _cleanup() {
  if (_cleanedUp) return;
  _cleanedUp = true;
  if (_bootFallbackTimer) {
    clearTimeout(_bootFallbackTimer);
    _bootFallbackTimer = null;
  }
  if (_lyricSwapTimer) {
    clearTimeout(_lyricSwapTimer);
    _lyricSwapTimer = null;
  }
  _clearSpeechTimer();
  _clearAudioWait();
  _clearSpeakCadenceTimer();
  _clearPendingReq();
  _stopVoiceRecognition();
  try {
    _voiceModule?.stopDjSpeech?.();
  } catch (_) {}
  if (_pingTimer) {
    clearInterval(_pingTimer);
    _pingTimer = null;
  }
  if (_dockResizeObs) {
    try {
      _dockResizeObs.disconnect();
    } catch (_) {}
    _dockResizeObs = null;
  }
  for (const u of [_unlistenClickThrough, _unlistenOpenAssistant, _unlistenGlobalPointer]) {
    if (!u) continue;
    if (typeof u === "function") {
      try { u(); } catch (_) {}
    } else if (typeof u?.then === "function") {
      u.then((fn) => { if (typeof fn === "function") fn(); }).catch(() => {});
    }
  }
  _unlistenClickThrough = null;
  _unlistenOpenAssistant = null;
  _unlistenGlobalPointer = null;
  _send({ type: "companion-bye" });
  try {
    ch?.close?.();
  } catch (_) {}
  rig?.stop();
  releaseMascotRigNow?.();
}

if (ch) {
  ch.onmessage = (ev) => {
    const msg = ev?.data;
    if (!msg) return;
    if (msg.type === "companion-open-assistant") {
      if (_state.clickThrough) {
        try {
          window.__TAURI__?.core?.invoke("set_companion_click_through", { enabled: false }).catch(() => {});
        } catch (_) {}
        _applyClickThroughUi(false);
        _send({ type: "companion-click-through", enabled: false });
      }
      _setAssistantOpen(true, { focusInput: msg.focus !== false });
      return;
    }
    if (msg.type === "companion-chat-sync") {
      if (Array.isArray(msg.chips)) {
        _state.assistantChips = _normalizeChips(msg.chips);
        _renderAssistantChips(_state.assistantChips);
      }
      if (Array.isArray(msg.messages)) {
        _hydrateChatLogFromSync(msg.messages);
      }
      return;
    }
    if (msg.type === "companion-suspend") {
      if (_state.suspended === Boolean(msg.suspended)) return;
      _state.suspended = Boolean(msg.suspended);
      if (_activeControllerKind === "live2d" && typeof rig?.setPaused === "function") {
        rig.setPaused(_state.suspended);
      } else if (_state.suspended) {
        rig?.stop();
        releaseMascotRigNow?.();
      } else if (_activeControllerKind === "live2d") {
        _activePackKey = "";
        _switchControllerForPack(_livePack);
      } else {
        rig?.start();
      }
      return;
    }
    if (msg.type === "companion-preview-expression") {
      if (msg.name && typeof rig?.previewExpression === "function") {
        rig.previewExpression(String(msg.name), Number(msg.durationMs) || 2500);
      }
      return;
    }
    if (msg.type === "companion-preview-complex-emotion") {
      if (msg.complexEmotion && typeof rig?.triggerReaction === "function") {
        rig.triggerReaction(
          Number(msg.durationSecs) || 3.4,
          "none",
          {
            complexEmotion: String(msg.complexEmotion),
            intensity: Number.isFinite(msg.intensity) ? Number(msg.intensity) : 0.9,
          },
        );
      }
      return;
    }
    if (msg.type === "companion-toggle-layer") {
      if (msg.clear && typeof rig?.clearPersistentToggles === "function") {
        rig.clearPersistentToggles();
        _publishRigCapabilities();
      } else if (msg.name && typeof rig?.togglePersistentExpression === "function") {
        rig.togglePersistentExpression(String(msg.name), msg.enabled ?? null);
        _publishRigCapabilities();
      }
      return;
    }
    if (msg.type === "companion-assistant-audio") {
      if (!msg.requestId || msg.requestId !== _activeAudioReqId) return;
      _clearAudioWait();
      _clearSpeakCadenceTimer();
      const fallbackText = _activeAudioReplyText;
      _activeAudioReqId = "";
      _activeAudioReplyText = "";
      if (msg.audioBase64 && _state.djVoiceEnabled) {
        _loadVoiceModule().then((mod) => {
          if (_cleanedUp) return;
          if (typeof mod?.speakAudioBase64 !== "function") {
            _speakWithSystemFallback(fallbackText);
            return;
          }
          const ok = mod.speakAudioBase64(msg.audioBase64, msg.mimeType || "audio/mpeg", {
            onStart: () => _setAssistantState("speaking"),
            onPulse: (lvl) => _setAssistantLip(lvl),
            onEnd: () => {
              _setAssistantLip(null);
              if (_state.assistantState === "speaking") _setAssistantState("idle");
            },
            onError: () => {
              _setAssistantLip(null);
              _speakWithSystemFallback(fallbackText);
            },
          });
          if (!ok) _speakWithSystemFallback(fallbackText);
        });
      } else if (msg.fallbackSystem) {
        _speakWithSystemFallback(fallbackText);
      } else {
        _setAssistantLip(null);
        if (_state.assistantState === "speaking") _setAssistantState("idle");
      }
      return;
    }
    if (msg.type === "companion-assistant-reply") {
      if (msg.requestId && _markReplyHandled(msg.requestId)) return;
      if (_pendingReq && (!msg.requestId || msg.requestId === _pendingReq.id)) {
        _clearPendingReq();
      }
      _clearAudioWait();
      _clearSpeakCadenceTimer();
      if (Array.isArray(msg.chips)) {
        _state.assistantChips = _normalizeChips(msg.chips);
        _renderAssistantChips(_state.assistantChips);
      }
      if (msg.mood) _state.mascot.mood = String(msg.mood);
      const replyText = String(msg.reply || "").trim();
      const replyEmoji = String(msg.emoji || "").trim();
      const willSpeak = Boolean(msg.speak && _state.djVoiceEnabled && replyText);
      if (replyText || replyEmoji) {
        _appendChatMsg("bot", replyText || replyEmoji, {
          ok: msg.ok !== false,
          spontaneous: Boolean(msg.spontaneous),
          candidates: Array.isArray(msg.candidates) ? msg.candidates : null,
          candidateLayout: msg.candidateLayout || null,
          searchQuery: msg.searchQuery || "",
        });
        _showSpeechPopup(replyText || replyEmoji, {
          emoji: replyEmoji,
          ok: msg.ok !== false,
          speaking: willSpeak,
          chips: Array.isArray(msg.quickChips) ? msg.quickChips : [],
        });
      } else if (_pendingLogEl) {
        _pendingLogEl.remove?.();
        _pendingLogEl = null;
      }
      avatarDirectives.receive(msg);
      if (willSpeak) {
        if (msg.pendingAudio && msg.requestId) {
          _activeAudioReqId = String(msg.requestId);
          _activeAudioReplyText = replyText;
          _audioWaitTimer = setTimeout(() => {
            if (_activeAudioReqId !== String(msg.requestId)) return;
            _activeAudioReqId = "";
            _activeAudioReplyText = "";
            _speakWithSystemFallback(replyText);
          }, 75000);
          _audioWaitTimer?.unref?.();
        } else {
          _activeAudioReqId = "";
          _activeAudioReplyText = "";
          _speakWithSystemFallback(replyText);
        }
      } else {
        _activeAudioReqId = "";
        _activeAudioReplyText = "";
        _setAssistantLip(null);
        const cadenceMs = Number(msg.speakCadenceMs) || 0;
        if (cadenceMs > 0) {
          _startBriefSpeakCadence(cadenceMs);
        } else {
          _setAssistantState("idle");
        }
      }
      return;
    }
    if (msg.type !== "companion-sync") return;
    _mainAlive = true;
    _lastMainSyncAt = Date.now();
    if (_pendingReq && _pendingReq.retried && _pendingReq.msg) {
      const resend = _pendingReq.msg;
      _pendingReq.retried = false;
      _send(resend);
    }
    if (msg.pack?.id && msg.pack?.baseUrl) {
      const prevPackKey = _activePackKey;
      _switchControllerForPack(msg.pack);
      if (
        prevPackKey === _activePackKey
        && _activeControllerKind === "live2d"
        && "overrides" in msg.pack
        && typeof rig?.setPackOverrides === "function"
      ) {
        const nextOverridesSig = JSON.stringify(msg.pack.overrides || null);
        if (nextOverridesSig !== _lastPackOverridesSig) {
          _lastPackOverridesSig = nextOverridesSig;
          rig.setPackOverrides(msg.pack.overrides || null);
          _publishRigCapabilities();
        }
      }
    } else if (!rig) {
      _ensureDefaultRigStarted();
    }
    if (msg.theme?.color) {
      const nextColor = String(msg.theme.color);
      if (document.documentElement.dataset.color !== nextColor) {
        document.documentElement.dataset.color = nextColor;
      }
    }
    if (msg.theme?.mode) {
      const nextMode = String(msg.theme.mode);
      if (document.documentElement.dataset.theme !== nextMode) {
        document.documentElement.dataset.theme = nextMode;
      }
    }
    if (msg.accessibility) {
      const acc = msg.accessibility;
      const sig = `${Boolean(acc.reducedMotion)}|${Number(acc.maxFps || 0)}|${acc.perfProfile || ""}|${acc.perfLite}|${acc.noAnimations}`;
      if (sig !== _lastAccSig) {
        _lastAccSig = sig;
        setMascotAccessibility?.(acc);
        _state.reducedMotion = Boolean(acc.reducedMotion);
        document.body?.classList?.toggle?.("reduced-motion", _state.reducedMotion);
        if (acc.perfProfile && document.body?.dataset) {
          document.body.dataset.perfProfile = String(acc.perfProfile);
        }
        if ("perfLite" in acc) {
          document.body?.classList?.toggle?.("perf-lite", Boolean(acc.perfLite));
        }
        if ("noAnimations" in acc) {
          document.body?.classList?.toggle?.("no-animations", Boolean(acc.noAnimations));
        }
      }
    }
    if (msg.mascot) {
      const prevBehavior = _state.mascot.behavior;
      const nextMascot = { ..._state.mascot, ...msg.mascot };
      if (msg.mascot.behavior && typeof msg.mascot.behavior === "object") {
        const mergedBehavior = {
          ...(typeof prevBehavior === "object" && prevBehavior ? prevBehavior : {}),
          ...msg.mascot.behavior,
        };
        if (_state.assistantState !== "idle") {
          mergedBehavior.assistantState = _state.assistantState;
        }
        nextMascot.behavior = mergedBehavior;
      }
      _state.mascot = nextMascot;
      const dir = msg.mascot.lastDirective;
      if (dir?.id) avatarDirectives.receive(dir);
    }
    if (msg.assistant && typeof msg.assistant === "object") {
      if ("djVoiceEnabled" in msg.assistant) {
        _state.djVoiceEnabled = Boolean(msg.assistant.djVoiceEnabled);
      }
      if ("llmEnabled" in msg.assistant) {
        _state.llmEnabled = Boolean(msg.assistant.llmEnabled);
      }
      if ("ttsMode" in msg.assistant) {
        _state.ttsMode = String(msg.assistant.ttsMode || "system");
      }
      if (typeof msg.assistant.ttsLanguage === "string" && msg.assistant.ttsLanguage) {
        _state.ttsLanguage = msg.assistant.ttsLanguage;
      }
      if (typeof msg.assistant.ttsVoice === "string") {
        _state.ttsVoice = msg.assistant.ttsVoice;
      }
      if (Number.isFinite(Number(msg.assistant.ttsSpeed))) {
        _state.ttsSpeed = Number(msg.assistant.ttsSpeed);
      }
      if (_state.djVoiceEnabled && _state.ttsMode === "system" && typeof window !== "undefined") {
        try { window.speechSynthesis?.getVoices?.(); } catch (_) {}
      }
      if ("audioOnly" in msg.assistant) {
        _state.audioOnly = Boolean(msg.assistant.audioOnly);
      }
      if (Array.isArray(msg.assistant.chips) && msg.assistant.chips.length > 0) {
        _state.assistantChips = _normalizeChips(msg.assistant.chips);
        _renderAssistantChips(_state.assistantChips);
      }
    }
    if ("track" in msg) _state.track = msg.track;
    if (msg.audio) _state.audio = msg.audio;
    _renderOverlay();
  };
  _send({ type: "companion-hello" });
  _pingTimer = setInterval(() => _send({ type: "companion-ping" }), 2500);
}

async function _adjustScale(delta) {
  _state.scale = Math.max(0.7, Math.min(1.8, Math.round((_state.scale + delta) * 100) / 100));
  try {
    const res = await window.__TAURI__?.core?.invoke("set_companion_scale", { scale: _state.scale });
    if (res && typeof res.scale === "number") _state.scale = res.scale;
  } catch (_) {}
  _syncFrameButton();
  _showPill(`Escala ${Math.round(_state.scale * 100)}%`);
}

function _startWindowDrag() {
  const winApi = window.__TAURI__?.window;
  if (typeof winApi?.getCurrentWindow === "function") {
    winApi.getCurrentWindow().startDragging().catch(() => {});
    return;
  }
  window.__TAURI__?.core?.invoke("plugin:window|start_dragging").catch(() => {});
}

let _panState = null;

stage?.addEventListener("mousedown", (ev) => {
  if (ev.button === 0 && ev.shiftKey && _activeControllerKind === "live2d") {
    ev.preventDefault();
    ev.stopPropagation();
  }
});

compRoot?.addEventListener("mousedown", (ev) => {
  if (ev.button !== 0 || ev.detail !== 1 || ev.shiftKey) return;
  if (ev.target?.closest?.(".comp-controls, .comp-transport, button, input, select, textarea, a, [data-no-drag]")) return;
  // Tauri's injected drag.js handles exact-target data-tauri-drag-region drags at frame 0.
  if (ev.target?.hasAttribute?.("data-tauri-drag-region")) return;
  ev.preventDefault();
  _startWindowDrag();
});

// Shift+drag (or right-drag) pans the Live2D model inside the stage without moving the OS window.
stage?.addEventListener("pointerdown", (ev) => {
  if (_activeControllerKind !== "live2d" || !rig?.adjustView) return;
  const isPanGesture = (ev.button === 0 && ev.shiftKey) || ev.button === 2;
  if (!isPanGesture) return;
  ev.preventDefault();
  _panState = { id: ev.pointerId, lastX: ev.clientX, lastY: ev.clientY };
  stage.setPointerCapture?.(ev.pointerId);
});

stage?.addEventListener("pointermove", (ev) => {
  if (!_panState || _panState.id !== ev.pointerId || !rig?.adjustView) return;
  const dx = (ev.clientX - _panState.lastX) / Math.max(1, stage.clientWidth);
  const dy = (ev.clientY - _panState.lastY) / Math.max(1, stage.clientHeight);
  _panState.lastX = ev.clientX;
  _panState.lastY = ev.clientY;
  rig.adjustView({ dx, dy });
});

function _endPan(ev) {
  if (_panState && _panState.id === ev.pointerId) {
    _panState = null;
  }
}
stage?.addEventListener("pointerup", _endPan);
stage?.addEventListener("pointercancel", _endPan);
stage?.addEventListener("contextmenu", (ev) => {
  if (_activeControllerKind === "live2d") ev.preventDefault();
});

// Mouse wheel zooms the Live2D model; middle-click resets zoom & pan.
stage?.addEventListener("wheel", (ev) => {
  if (_activeControllerKind !== "live2d" || !rig?.adjustView) return;
  ev.preventDefault();
  const delta = ev.deltaY < 0 ? 0.1 : -0.1;
  const view = rig.adjustView({ zoomDelta: delta });
  if (view) _showPill(`Zoom ${Math.round(view.zoom * 100)}%`);
}, { passive: false });

stage?.addEventListener("auxclick", (ev) => {
  if (ev.button !== 1 || _activeControllerKind !== "live2d" || !rig?.adjustView) return;
  ev.preventDefault();
  rig.adjustView({ reset: true });
  _showPill("Encuadre reiniciado");
});

window.addEventListener("keydown", (ev) => {
  if (ev.key === "Escape" && _state.assistantOpen) {
    ev.preventDefault();
    _setAssistantOpen(false);
    assistantBtn?.focus?.();
    return;
  }
  if (ev.key === "0" && (ev.ctrlKey || ev.metaKey) && _activeControllerKind === "live2d" && rig?.adjustView) {
    ev.preventDefault();
    rig.adjustView({ reset: true });
    _showPill("Encuadre reiniciado");
  }
});

stage?.addEventListener("dblclick", () => {
  rig?.triggerReaction(1.7, "tap");
  _send({ type: "companion-action", action: "react" });
});

frameBtn?.addEventListener("click", () => {
  const next = _state.cropMode === "full" ? "bust" : "full";
  _state.cropMode = next;
  try {
    localStorage.setItem(CROP_MODE_STORAGE_KEY, next);
  } catch (_) {}
  _syncFrameButton();
  if (rig && typeof rig.setCropMode === "function") {
    rig.setCropMode(next);
  } else if (rig) {
    rig.cropMode = next;
  }
  _mouthBubble?.reposition?.();
  _showPill(next === "full" ? "Cuerpo completo" : "Busto");
});

function _applyClickThroughUi(enabled) {
  _state.clickThrough = Boolean(enabled);
  compRoot?.classList.toggle("is-click-through", _state.clickThrough);
}

uiModeBtn?.addEventListener("click", () => {
  const next = _state.uiMode === "controller" ? "mini" : "controller";
  _state.uiMode = next;
  try {
    localStorage.setItem(UI_MODE_STORAGE_KEY, next);
  } catch (_) {}
  _syncUiMode();
  _mouthBubble?.reposition?.();
  _showPill(next === "controller" ? "Micro-mando" : "Modo Mini");
});

clickThroughBtn?.addEventListener("click", async () => {
  if (_state.assistantOpen) {
    _setAssistantOpen(false);
  }
  try {
    const res = await window.__TAURI__?.core?.invoke("set_companion_click_through", { enabled: true });
    const enabled = Boolean(res?.enabled);
    _applyClickThroughUi(enabled);
    if (enabled) {
      _showPill("Click-through activo");
      _send({ type: "companion-click-through", enabled: true });
    }
  } catch (_) {}
});

_unlistenClickThrough = window.__TAURI__?.event?.listen?.("companion-click-through", (ev) => {
  _applyClickThroughUi(Boolean(ev?.payload?.enabled));
}) || null;

_unlistenGlobalPointer = window.__TAURI__?.event?.listen?.("companion-global-pointer", (ev) => {
  const p = ev?.payload;
  if (!p || !Number.isFinite(p.x) || !Number.isFinite(p.y)) return;
  setLive2DExternalPointer(p.x, p.y, true);
  setRig2DExternalPointer(p.x, p.y, true);
}) || null;

_unlistenOpenAssistant = window.__TAURI__?.event?.listen?.("companion-open-assistant", async () => {
  if (_state.clickThrough) {
    try {
      const res = await window.__TAURI__?.core?.invoke("set_companion_click_through", { enabled: false });
      const enabled = Boolean(res?.enabled);
      _applyClickThroughUi(enabled);
      _send({ type: "companion-click-through", enabled });
    } catch (_) {
      _applyClickThroughUi(false);
    }
  }
  _setAssistantOpen(true, { focusInput: true });
}) || null;

assistantBtn?.addEventListener("click", () => {
  _setAssistantOpen(!_state.assistantOpen, { focusInput: !_state.assistantOpen });
});

assistantCloseBtn?.addEventListener("click", () => {
  _setAssistantOpen(false);
  assistantBtn?.focus?.();
});

speechCloseBtn?.addEventListener("click", () => {
  if (_mouthBubble) return;
  _hideSpeechPopup();
});

speechPopup?.addEventListener("mouseenter", () => {
  if (_mouthBubble) return;
  _speechHovered = true;
  _clearSpeechTimer();
});

speechPopup?.addEventListener("mouseleave", () => {
  if (_mouthBubble) return;
  _speechHovered = false;
  if (_speechVisible && _state.assistantState !== "speaking") {
    _scheduleSpeechHide(3500);
  }
});

assistantChipsEl?.addEventListener("click", (ev) => {
  const btn = ev.target?.closest?.(".comp-assistant-chip");
  if (!btn) return;
  const intent = btn.dataset?.chipIntent || "";
  const text = btn.dataset?.chipText || btn.textContent || "";
  _sendAssistantCmd(text, { intent: intent || undefined, source: "chip" });
});

assistantLogEl?.addEventListener("click", (ev) => {
  const greetBtn = ev.target?.closest?.("[data-greeting-chip]");
  if (greetBtn) {
    try {
      const chip = JSON.parse(String(greetBtn.dataset?.greetingChip || "{}"));
      if (chip?.action && chip?.label) {
        _send({
          type: "companion-assistant-cmd",
          requestId: `cmp-${Date.now().toString(36)}-${++_reqCounter}`,
          text: String(chip.label),
          intent: "greeting_chip",
          args: { chip },
          source: "chip",
        });
      }
    } catch (_) {}
    return;
  }
  const moreBtn = ev.target?.closest?.(".comp-chat-more-btn");
  if (moreBtn) {
    const q = String(moreBtn.dataset?.openSearch || "").trim();
    if (q) {
      _sendAssistantCmd("", { intent: "open_search", args: { query: q }, source: "chip" });
    }
    return;
  }
  const btn = ev.target?.closest?.(".comp-chat-alt-btn, .comp-chat-card");
  if (!btn) return;
  const idx = Number(btn.dataset?.candidateIndex || 0);
  if (!Number.isFinite(idx) || idx < 1) return;
  _sendAssistantCmd(`pon la ${idx}`, { intent: "select_candidate", candidateIndex: idx, args:{ candidateUrl:btn.dataset.candidateUrl }, source: "chip" });
});

assistantForm?.addEventListener("submit", (ev) => {
  ev.preventDefault?.();
  if (!assistantInput) return;
  if (_sendAssistantCmd(assistantInput.value, { source: "text" })) {
    assistantInput.value = "";
  }
});

voiceBtn?.addEventListener("click", async () => {
  if (_recognizer) {
    try {
      _recognizer.stop?.();
    } catch (_) {
      _stopVoiceRecognition();
    }
    return;
  }
  if (!_hasSpeechRecognition()) return;
  const mod = await _loadVoiceModule();
  if (_cleanedUp || !mod || typeof mod.createPushToTalkRecognizer !== "function") return;
  let rec = null;
  rec = mod.createPushToTalkRecognizer({
    lang: mod.languageToBcp47 ? mod.languageToBcp47(_state.ttsLanguage) : "es-ES",
    onInterim(text) {
      if (assistantInput) assistantInput.value = text;
    },
    onFinal(text, alternatives) {
      if (assistantInput) assistantInput.value = "";
      _sendAssistantCmd(text, { alternatives, source: "voice" });
    },
    onEnd() {
      if (_recognizer === rec) _recognizer = null;
      if (_state.assistantState === "listening") _setAssistantState("idle");
    },
    onError() {
      if (_recognizer === rec) _recognizer = null;
      if (_state.assistantState === "listening") _setAssistantState("idle");
    },
  });
  _recognizer = rec;
  _setAssistantState("listening");
  if (!rec.start()) {
    if (_recognizer === rec) _recognizer = null;
    if (_state.assistantState === "listening") _setAssistantState("idle");
  }
});

document.getElementById("compScaleDown")?.addEventListener("click", () => _adjustScale(-0.15));
document.getElementById("compScaleUp")?.addEventListener("click", () => _adjustScale(0.15));
document.getElementById("compPrev")?.addEventListener("click", () => _send({ type: "companion-action", action: "prev" }));
document.getElementById("compPlay")?.addEventListener("click", () => _send({ type: "companion-action", action: "toggle" }));
document.getElementById("compNext")?.addEventListener("click", () => _send({ type: "companion-action", action: "next" }));
document.getElementById("compClose")?.addEventListener("click", async () => {
  _cleanup();
  try {
    await window.__TAURI__?.core?.invoke("toggle_companion_window", { show: false });
  } catch (_) {
    window.close();
  }
});

function _applyStoredTheme() {
  try {
    const savedTheme = localStorage.getItem("playzi-theme");
    if (savedTheme && document.documentElement.dataset.theme !== savedTheme) {
      document.documentElement.dataset.theme = savedTheme;
    }
    const savedColor = localStorage.getItem("playzi-color");
    if (savedColor && document.documentElement.dataset.color !== savedColor) {
      document.documentElement.dataset.color = savedColor;
    }
  } catch (_) {}
}

_applyStoredTheme();

window.addEventListener("storage", (ev) => {
  if (ev?.key === "playzi-theme" && ev.newValue) {
    if (document.documentElement.dataset.theme !== ev.newValue) {
      document.documentElement.dataset.theme = ev.newValue;
    }
  } else if (ev?.key === "playzi-color" && ev.newValue) {
    if (document.documentElement.dataset.color !== ev.newValue) {
      document.documentElement.dataset.color = ev.newValue;
    }
  }
});

window.addEventListener("resize", () => {
  _mouthBubble?.reposition?.();
});

window.addEventListener("beforeunload", _cleanup);
window.addEventListener("pagehide", _cleanup);

_renderOverlay();
