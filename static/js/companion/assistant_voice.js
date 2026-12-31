// Lazy opt-in voice adapter (push-to-talk STT + optional DJ TTS with lip-sync pulse).
// Pure ESM, DOM-free at top-level import: never instantiates SpeechRecognition or
// touches speechSynthesis until explicitly called.

let _activeSpeech = null;

function _getGlobal() {
  return typeof globalThis !== "undefined" ? globalThis : undefined;
}

function _getWindow() {
  return typeof window !== "undefined" ? window : undefined;
}

function _getRecognitionCtor() {
  const g = _getGlobal();
  const w = _getWindow();
  return (
    g?.SpeechRecognition ||
    g?.webkitSpeechRecognition ||
    w?.SpeechRecognition ||
    w?.webkitSpeechRecognition ||
    null
  );
}

function _getSynthesis() {
  const g = _getGlobal();
  const w = _getWindow();
  return g?.speechSynthesis || w?.speechSynthesis || null;
}

function _getUtteranceCtor() {
  const g = _getGlobal();
  const w = _getWindow();
  return g?.SpeechSynthesisUtterance || w?.SpeechSynthesisUtterance || null;
}

export function isSpeechRecognitionSupported() {
  return typeof _getRecognitionCtor() === "function";
}

export function isSpeechSynthesisSupported() {
  const synth = _getSynthesis();
  const Utterance = _getUtteranceCtor();
  return Boolean(
    synth &&
      typeof synth.speak === "function" &&
      typeof synth.cancel === "function" &&
      typeof Utterance === "function"
  );
}

export function createPushToTalkRecognizer({
  lang = "es-ES",
  onInterim,
  onFinal,
  onEnd,
  onError,
} = {}) {
  let recognition = null;
  let active = false;
  let ended = false;
  let finalEmitted = false;

  const finishOnce = () => {
    if (ended) return;
    ended = true;
    active = false;
    const inst = recognition;
    recognition = null;
    if (inst) {
      inst.onresult = null;
      inst.onerror = null;
      inst.onend = null;
    }
    try {
      onEnd?.();
    } catch (_) {}
  };

  const start = () => {
    if (active) return true;
    const Ctor = _getRecognitionCtor();
    if (typeof Ctor !== "function") {
      try {
        onError?.(new Error("speech_recognition_unsupported"));
      } catch (_) {}
      return false;
    }

    ended = false;
    finalEmitted = false;
    try {
      const inst = new Ctor();
      inst.lang = lang;
      inst.continuous = false;
      inst.interimResults = true;
      inst.maxAlternatives = 5;
      inst.onresult = (event) => {
        if (ended || finalEmitted || recognition !== inst || !event?.results) return;
        // SpeechRecognitionEvent.results is cumulative. Rebuild from the snapshot
        // so revised interim words never get appended twice.
        let finals = [{ transcript:"", confidence:1 }];
        const preview = [];
        let complete = true;
        for (const segment of Array.from(event.results)) {
          const variants = (segment.length == null ? [segment[0]] : Array.from(segment)).slice(0,5).filter(v => v?.transcript?.trim());
          if (!variants.length) continue;
          preview.push(variants[0].transcript.trim());
          if (!segment.isFinal) { complete = false; continue; }
          finals = finals.flatMap(prefix => variants.map(v => ({
            transcript: [prefix.transcript, v.transcript.trim()].filter(Boolean).join(" "),
            confidence: prefix.confidence * (Number(v.confidence) || 1),
          }))).slice(0,5);
        }
        if (complete && finals[0]?.transcript) {
          finalEmitted = true;
          try { onFinal?.(finals[0].transcript, finals); } catch (_) {}
        } else if (preview.length) {
          try { onInterim?.(preview.join(" ")); } catch (_) {}
        }
      };

      inst.onerror = (event) => {
        try {
          onError?.(event?.error || event || "speech_recognition_error");
        } catch (_) {}
        finishOnce();
      };

      inst.onend = () => {
        if (recognition !== inst || ended) return;
        finishOnce();
      };

      recognition = inst;
      active = true;
      inst.start();
      return true;
    } catch (err) {
      recognition = null;
      active = false;
      try {
        onError?.(err);
      } catch (_) {}
      finishOnce();
      return false;
    }
  };

  const stop = () => {
    const inst = recognition;
    if (!inst) {
      finishOnce();
      return;
    }
    try {
      inst.stop();
    } catch (_) {
      finishOnce();
    }
  };

  const abort = () => {
    const inst = recognition;
    if (!inst) {
      finishOnce();
      return;
    }
    finishOnce();
    try { inst.abort(); } catch (_) {}
  };

  return { start, stop, abort };
}

const _LANG_TO_BCP47 = Object.freeze({
  es: "es-ES",
  en: "en-US",
  ja: "ja-JP",
  jp: "ja-JP",
  pt: "pt-BR",
  fr: "fr-FR",
  it: "it-IT",
  de: "de-DE",
  ko: "ko-KR",
  zh: "zh-CN",
});

export function languageToBcp47(code) {
  const raw = String(code || "").trim();
  if (!raw) return "es-ES";
  const lower = raw.toLowerCase();
  if (lower === "auto") {
    const navLang = typeof navigator !== "undefined" ? String(navigator.language || "").trim() : "";
    return navLang || "es-ES";
  }
  if (raw.includes("-")) return raw;
  return _LANG_TO_BCP47[lower] || "es-ES";
}

export function warmSystemVoices() {
  try {
    _getSynthesis()?.getVoices?.();
  } catch (_) {}
}

function _normLangTag(raw) {
  return String(raw || "").trim().replace(/_/g, "-").toLowerCase();
}

function _pickVoice(synth, lang, preferredVoiceName = "") {
  try {
    const voices = typeof synth.getVoices === "function" ? synth.getVoices() : [];
    if (!Array.isArray(voices) || voices.length === 0) return null;
    const rawLang = _normLangTag(lang || "es-ES");
    const target = _normLangTag(languageToBcp47(rawLang));
    const base = target.split("-")[0];
    const pref = String(preferredVoiceName || "").trim().toLowerCase();
    if (pref) {
      const exactPref = voices.find((v) => {
        const name = String(v?.name || "").trim().toLowerCase();
        const uri = String(v?.voiceURI || "").trim().toLowerCase();
        return name === pref || (uri && uri === pref);
      }) || null;
      // Always honor an explicitly saved voice even if its reported locale differs from tts.language.
      if (exactPref) return exactPref;
    }
    return (
      voices.find((v) => _normLangTag(v?.lang) === target) ||
      voices.find((v) => _normLangTag(v?.lang).startsWith(base)) ||
      voices.find((v) => _normLangTag(v?.lang).startsWith("es")) ||
      null
    );
  } catch (_) {
    return null;
  }
}

export function normalizeLipPulse(input) {
  if (input && typeof input === "object") {
    const open = Number.isFinite(input.open) ? Math.max(0, Math.min(1, Number(input.open))) : 0;
    const form = Number.isFinite(input.form) ? Math.max(-0.8, Math.min(1, Number(input.form))) : 0;
    const viseme = typeof input.viseme === "string" ? input.viseme : (open > 0.55 ? "a" : open > 0.2 ? "e" : "closed");
    return { open, form, viseme };
  }
  if (Number.isFinite(input)) {
    const open = Math.max(0, Math.min(1, Number(input)));
    const viseme = open > 0.62 ? "a" : open > 0.36 ? "o" : open > 0.14 ? "e" : "closed";
    const form = viseme === "o" ? -0.35 : viseme === "e" ? 0.35 : viseme === "a" ? 0.12 : 0;
    return { open, form, viseme };
  }
  return null;
}

const _VISEME_MAP = Object.freeze({
  a: { open: 0.92, form: 0.12, viseme: "a" },
  á: { open: 0.96, form: 0.16, viseme: "a" },
  à: { open: 0.92, form: 0.12, viseme: "a" },
  e: { open: 0.56, form: 0.55, viseme: "e" },
  é: { open: 0.62, form: 0.58, viseme: "e" },
  è: { open: 0.56, form: 0.55, viseme: "e" },
  i: { open: 0.34, form: 0.78, viseme: "i" },
  í: { open: 0.38, form: 0.82, viseme: "i" },
  y: { open: 0.32, form: 0.72, viseme: "i" },
  o: { open: 0.72, form: -0.52, viseme: "o" },
  ó: { open: 0.78, form: -0.55, viseme: "o" },
  u: { open: 0.44, form: -0.68, viseme: "u" },
  ú: { open: 0.48, form: -0.7, viseme: "u" },
  ü: { open: 0.42, form: -0.62, viseme: "u" },
});

export function textToVisemeTimeline(text, { wpm = 165 } = {}) {
  const clean = String(text ?? "").trim();
  if (!clean) return [];
  const scale = Math.max(0.55, Math.min(1.6, 165 / Math.max(80, Number(wpm) || 165)));
  const frames = [];
  let t = 0;
  for (let i = 0; i < clean.length; i++) {
    const ch = clean[i].toLowerCase();
    let base = null;
    let ms = 0;
    if (_VISEME_MAP[ch]) {
      base = _VISEME_MAP[ch];
      ms = 92 * scale;
    } else if (ch === "m" || ch === "b" || ch === "p") {
      base = { open: 0.04, form: -0.1, viseme: "closed" };
      ms = 58 * scale;
    } else if (ch === "." || ch === "!" || ch === "?" || ch === ";" || ch === ":") {
      base = { open: 0, form: 0, viseme: "closed" };
      ms = 220 * scale;
    } else if (ch === ",") {
      base = { open: 0, form: 0, viseme: "closed" };
      ms = 135 * scale;
    } else if (ch === " ") {
      base = { open: 0.06, form: 0, viseme: "closed" };
      ms = 42 * scale;
    } else if (/[a-zñç]/i.test(ch)) {
      base = { open: 0.24, form: 0.14, viseme: "e" };
      ms = 48 * scale;
    } else {
      continue;
    }
    const dur = Math.max(24, Math.round(ms));
    frames.push({
      charIndex: i,
      startMs: t,
      durationMs: dur,
      open: base.open,
      form: base.form,
      viseme: base.viseme,
    });
    t += dur;
  }
  return frames;
}

export function estimateSpectralViseme(
  timeDomainBytes,
  freqBytes = null,
  sampleRate = 48000,
  prevState = null,
) {
  let rms = 0;
  if (timeDomainBytes && timeDomainBytes.length > 0) {
    let sumSq = 0;
    for (let i = 0; i < timeDomainBytes.length; i++) {
      const v = (timeDomainBytes[i] - 128) / 128;
      sumSq += v * v;
    }
    rms = Math.sqrt(sumSq / timeDomainBytes.length);
  }
  const gated = Math.max(0, Math.min(1, (rms - 0.018) * 4.2));
  const prevOpen = Number.isFinite(prevState?.open) ? prevState.open : 0;
  const openRate = gated > prevOpen ? 0.58 : 0.3;
  const open = Math.max(0, Math.min(1, prevOpen + (gated - prevOpen) * openRate));

  let targetForm = 0;
  let viseme = "closed";
  if (open > 0.07) {
    if (freqBytes && freqBytes.length >= 16) {
      const hzPerBin = (Number(sampleRate) || 48000) / (freqBytes.length * 2);
      let lowSum = 0, lowN = 0;
      let midSum = 0, midN = 0;
      let highSum = 0, highN = 0;
      for (let i = 1; i < freqBytes.length; i++) {
        const hz = i * hzPerBin;
        const val = freqBytes[i] / 255;
        if (hz >= 250 && hz <= 850) { lowSum += val; lowN++; }
        else if (hz >= 1100 && hz <= 2800) { midSum += val; midN++; }
        else if (hz >= 3200 && hz <= 6500) { highSum += val; highN++; }
      }
      const low = lowN ? lowSum / lowN : 0;
      const mid = midN ? midSum / midN : 0;
      const high = highN ? highSum / highN : 0;
      const balance = (mid + high * 0.45) - low * 0.92;
      targetForm = Math.max(-0.65, Math.min(0.85, balance * 2.1));
      if (high > low * 1.15 && high > mid * 1.05 && open < 0.48) {
        viseme = "i";
      } else if (low > mid * 1.3 && open > 0.55) {
        viseme = "a";
      } else if (targetForm < -0.28) {
        viseme = open > 0.52 ? "o" : "u";
      } else if (targetForm > 0.36) {
        viseme = open > 0.42 ? "e" : "i";
      } else {
        viseme = open > 0.52 ? "a" : "e";
      }
    } else {
      viseme = open > 0.62 ? "a" : open > 0.36 ? "o" : "e";
      targetForm = viseme === "o" ? -0.35 : viseme === "e" ? 0.35 : 0.12;
    }
  }
  const prevForm = Number.isFinite(prevState?.form) ? prevState.form : 0;
  const form = Math.max(-0.65, Math.min(0.85, prevForm + (targetForm - prevForm) * 0.42));
  return {
    open: Number(open.toFixed(3)),
    form: Number(form.toFixed(3)),
    viseme,
  };
}

export function stopDjSpeech() {
  const active = _activeSpeech;
  _activeSpeech = null;

  if (active?.timer) {
    clearInterval(active.timer);
    active.timer = null;
  }

  if (active?.rafId && typeof cancelAnimationFrame === "function") {
    try { cancelAnimationFrame(active.rafId); } catch (_) {}
    active.rafId = 0;
  }

  if (active?.watchdog) {
    clearTimeout(active.watchdog);
    active.watchdog = null;
  }

  if (active?.stopAudio) {
    try {
      active.stopAudio();
    } catch (_) {}
  }

  const synth = _getSynthesis();
  if (synth && typeof synth.cancel === "function") {
    try {
      synth.cancel();
    } catch (_) {}
  }

  if (active && typeof active.finish === "function") {
    active.finish();
  }
}

function _getAudioContextCtor() {
  const g = _getGlobal();
  const w = _getWindow();
  return g?.AudioContext || g?.webkitAudioContext || w?.AudioContext || w?.webkitAudioContext || null;
}

function _decodeBase64ToBytes(b64) {
  const clean = String(b64 || "").replace(/^data:[^;]+;base64,/, "").trim();
  if (!clean) return null;
  const g = _getGlobal();
  if (typeof g?.atob === "function") {
    const bin = g.atob(clean);
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    return bytes;
  }
  if (typeof Buffer !== "undefined") {
    return new Uint8Array(Buffer.from(clean, "base64"));
  }
  return null;
}

// Plays custom TTS audio through Web Audio AnalyserNode for real-time RMS lip-sync
// (Project AIRI pattern). Falls back cleanly if Web Audio is unavailable.
export function speakAudioBase64(
  audioBase64,
  mimeType = "audio/mpeg",
  { onStart, onPulse, onEnd, onError } = {}
) {
  const bytes = _decodeBase64ToBytes(audioBase64);
  if (!bytes || bytes.byteLength === 0) {
    try { onError?.(new Error("empty_audio")); } catch (_) {}
    return false;
  }

  stopDjSpeech();

  let done = false;
  let sourceNode = null;
  let analyserNode = null;
  let audioCtx = null;
  let htmlAudio = null;
  let objectUrl = null;
  const session = { timer: null, rafId: 0, watchdog: null, stopAudio: null, finish: null };

  const cleanupMedia = () => {
    if (session.timer) {
      clearInterval(session.timer);
      session.timer = null;
    }
    if (session.rafId && typeof cancelAnimationFrame === "function") {
      try { cancelAnimationFrame(session.rafId); } catch (_) {}
      session.rafId = 0;
    }
    if (session.watchdog) {
      clearTimeout(session.watchdog);
      session.watchdog = null;
    }
    if (sourceNode) {
      try {
        sourceNode.onended = null;
        sourceNode.stop();
      } catch (_) {}
      try { sourceNode.disconnect(); } catch (_) {}
      sourceNode = null;
    }
    if (analyserNode) {
      try { analyserNode.disconnect(); } catch (_) {}
      analyserNode = null;
    }
    if (audioCtx) {
      try { audioCtx.close?.(); } catch (_) {}
      audioCtx = null;
    }
    if (htmlAudio) {
      try {
        htmlAudio.onended = null;
        htmlAudio.onerror = null;
        htmlAudio.pause?.();
        htmlAudio.src = "";
      } catch (_) {}
      htmlAudio = null;
    }
    if (objectUrl && typeof URL !== "undefined" && typeof URL.revokeObjectURL === "function") {
      try { URL.revokeObjectURL(objectUrl); } catch (_) {}
      objectUrl = null;
    }
  };

  const finishOnce = () => {
    if (done) return;
    done = true;
    cleanupMedia();
    if (_activeSpeech === session) {
      _activeSpeech = null;
    }
    try { onPulse?.(0); } catch (_) {}
    try { onEnd?.(); } catch (_) {}
  };

  const failOnce = (err) => {
    if (done) return;
    done = true;
    cleanupMedia();
    if (_activeSpeech === session) {
      _activeSpeech = null;
    }
    try { onPulse?.(0); } catch (_) {}
    try { onError?.(err); } catch (_) {}
  };

  session.stopAudio = cleanupMedia;
  session.finish = finishOnce;
  _activeSpeech = session;
  session.watchdog = setTimeout(finishOnce, 60000);
  session.watchdog?.unref?.();

  const AudioCtx = _getAudioContextCtor();
  if (typeof AudioCtx === "function") {
    try {
      audioCtx = new AudioCtx();
      const bufferCopy = bytes.slice().buffer;
      const startDecoded = (audioBuffer) => {
        if (done || !audioCtx) return;
        analyserNode = audioCtx.createAnalyser();
        analyserNode.fftSize = 512;
        analyserNode.smoothingTimeConstant = 0.55;
        sourceNode = audioCtx.createBufferSource();
        sourceNode.buffer = audioBuffer;
        sourceNode.connect(analyserNode);
        analyserNode.connect(audioCtx.destination);
        sourceNode.onended = finishOnce;

        const samples = new Uint8Array(analyserNode.fftSize);
        const hasFreq = typeof analyserNode.getByteFrequencyData === "function";
        const freqBins = hasFreq ? new Uint8Array(analyserNode.frequencyBinCount || Math.floor(analyserNode.fftSize / 2)) : null;
        const sampleRate = Number(audioCtx.sampleRate) || 48000;
        let prevLip = { open: 0, form: 0, viseme: "closed" };
        try { onStart?.(); } catch (_) {}
        if (typeof onPulse === "function") {
          const samplePulse = () => {
            if (done || !analyserNode) return;
            analyserNode.getByteTimeDomainData(samples);
            if (hasFreq && freqBins) {
              analyserNode.getByteFrequencyData(freqBins);
              prevLip = estimateSpectralViseme(samples, freqBins, sampleRate, prevLip);
              try { onPulse(prevLip); } catch (_) {}
            } else {
              let sumSq = 0;
              for (let i = 0; i < samples.length; i++) {
                const v = (samples[i] - 128) / 128;
                sumSq += v * v;
              }
              const rms = Math.sqrt(sumSq / samples.length);
              const level = Math.max(0, Math.min(1, (rms - 0.015) * 3.8));
              try { onPulse(Number(level.toFixed(3))); } catch (_) {}
            }
          };
          if (typeof requestAnimationFrame === "function") {
            const loop = () => {
              if (done || !analyserNode) return;
              samplePulse();
              session.rafId = requestAnimationFrame(loop);
            };
            session.rafId = requestAnimationFrame(loop);
          } else {
            session.timer = setInterval(samplePulse, 30);
          }
        }
        const begin = () => {
          if (done || !sourceNode) return;
          try { sourceNode.start(0); } catch (err) { failOnce(err); }
        };
        if (audioCtx.state === "suspended" && typeof audioCtx.resume === "function") {
          audioCtx.resume().then(begin).catch(begin);
        } else {
          begin();
        }
      };

      const decoded = audioCtx.decodeAudioData(bufferCopy);
      if (decoded && typeof decoded.then === "function") {
        decoded.then(startDecoded).catch((err) => failOnce(err));
      } else {
        audioCtx.decodeAudioData(bufferCopy, startDecoded, (err) => failOnce(err));
      }
      return true;
    } catch (err) {
      cleanupMedia();
      if (_activeSpeech !== session) return false;
      failOnce(err);
      return false;
    }
  }

  const AudioCtor = _getGlobal()?.Audio || _getWindow()?.Audio;
  if (typeof AudioCtor === "function" && typeof Blob === "function" && typeof URL?.createObjectURL === "function") {
    try {
      const blob = new Blob([bytes], { type: mimeType || "audio/mpeg" });
      objectUrl = URL.createObjectURL(blob);
      htmlAudio = new AudioCtor(objectUrl);
      htmlAudio.onended = finishOnce;
      htmlAudio.onerror = (e) => failOnce(e);
      let tick = 0;
      htmlAudio.onplay = () => {
        if (done) return;
        try { onStart?.(); } catch (_) {}
        if (typeof onPulse === "function" && !session.timer) {
          session.timer = setInterval(() => {
            if (done) return;
            tick += 1;
            try { onPulse(Number((0.3 + Math.abs(Math.sin(tick * 1.15)) * 0.58).toFixed(2))); } catch (_) {}
          }, 110);
        }
      };
      const p = htmlAudio.play?.();
      if (p && typeof p.catch === "function") p.catch((err) => failOnce(err));
      return true;
    } catch (err) {
      failOnce(err);
      return false;
    }
  }

  failOnce(new Error("audio_playback_unsupported"));
  return false;
}

export function speakDjReply(
  text,
  { enabled = false, lang = "es-ES", voice = "", speed = 1.0, onStart, onPulse, onEnd } = {}
) {
  if (!enabled) return false;
  const cleanText = String(text ?? "").trim();
  if (!cleanText) return false;
  if (!isSpeechSynthesisSupported()) return false;

  const synth = _getSynthesis();
  const Utterance = _getUtteranceCtor();

  stopDjSpeech();

  let done = false;
  const session = { timer: null, watchdog: null, waitTimer: null, onVoicesChanged: null, finish: null };

  const clearVoiceWait = () => {
    if (session.waitTimer) {
      clearTimeout(session.waitTimer);
      session.waitTimer = null;
    }
    if (session.onVoicesChanged) {
      try {
        synth.removeEventListener?.("voiceschanged", session.onVoicesChanged);
      } catch (_) {}
      session.onVoicesChanged = null;
    }
  };

  const finishOnce = () => {
    if (done) return;
    done = true;
    clearVoiceWait();
    if (session.timer) {
      clearInterval(session.timer);
      session.timer = null;
    }
    if (session.watchdog) {
      clearTimeout(session.watchdog);
      session.watchdog = null;
    }
    if (_activeSpeech === session) {
      _activeSpeech = null;
    }
    try {
      onPulse?.(0);
    } catch (_) {}
    try {
      onEnd?.();
    } catch (_) {}
  };

  session.finish = finishOnce;
  _activeSpeech = session;

  const startSpeaking = () => {
    if (done || _activeSpeech !== session) return;
    clearVoiceWait();
    try {
      const utterance = new Utterance(cleanText);
      const bcp47 = languageToBcp47(lang);
      const pickedVoice = _pickVoice(synth, lang === "auto" ? "auto" : bcp47, voice);
      utterance.lang = pickedVoice?.lang || bcp47;
      if (pickedVoice) utterance.voice = pickedVoice;
      const numericSpeed = Number(speed);
      if (Number.isFinite(numericSpeed) && numericSpeed > 0) {
        utterance.rate = Math.max(0.5, Math.min(2.0, numericSpeed));
      }

      const timeline = textToVisemeTimeline(cleanText, { wpm: 165 });
      const totalMs = timeline.length
        ? timeline[timeline.length - 1].startMs + timeline[timeline.length - 1].durationMs
        : 0;
      let startedAt = 0;
      let anchorCharMs = null;
      let anchorWallMs = 0;

      const currentFrameAt = (nowMs) => {
        if (!timeline.length) return { open: 0.35, form: 0.1, viseme: "e" };
        const elapsed = anchorCharMs !== null
          ? anchorCharMs + Math.max(0, nowMs - anchorWallMs)
          : Math.max(0, nowMs - startedAt);
        const t = totalMs > 0 ? Math.min(totalMs, elapsed) : 0;
        for (let i = 0; i < timeline.length; i++) {
          const f = timeline[i];
          if (t <= f.startMs + f.durationMs) {
            return { open: f.open, form: f.form, viseme: f.viseme };
          }
        }
        return { open: 0, form: 0, viseme: "closed" };
      };

      const startPulseLoop = () => {
        if (done || session.timer || typeof onPulse !== "function") return;
        startedAt = typeof performance !== "undefined" ? performance.now() : Date.now();
        session.timer = setInterval(() => {
          if (done) return;
          const nowMs = typeof performance !== "undefined" ? performance.now() : Date.now();
          try {
            onPulse(currentFrameAt(nowMs));
          } catch (_) {}
        }, 45);
      };

      utterance.onstart = () => {
        if (done) return;
        try {
          onStart?.();
        } catch (_) {}
        startPulseLoop();
      };

      utterance.onboundary = (ev) => {
        if (done || !timeline.length) return;
        const charIdx = Number(ev?.charIndex);
        if (Number.isFinite(charIdx)) {
          const match = timeline.find((f) => f.charIndex >= charIdx);
          if (match) {
            anchorCharMs = match.startMs;
            anchorWallMs = typeof performance !== "undefined" ? performance.now() : Date.now();
            try {
              onPulse?.({ open: match.open, form: match.form, viseme: match.viseme });
            } catch (_) {}
            return;
          }
        }
        try {
          onPulse?.(0.9);
        } catch (_) {}
      };

      utterance.onend = finishOnce;
      utterance.onerror = finishOnce;

      synth.speak(utterance);
      const maxMs = Math.max(8000, Math.min(45000, cleanText.length * 140 + 6000));
      session.watchdog = setTimeout(finishOnce, maxMs);
      session.watchdog?.unref?.();
    } catch (_) {
      finishOnce();
    }
  };

  try {
    const initialVoices = typeof synth.getVoices === "function" ? synth.getVoices() : [];
    if (Array.isArray(initialVoices) && initialVoices.length > 0) {
      startSpeaking();
      return !done || _activeSpeech === null;
    }
    if (typeof synth.addEventListener === "function") {
      const onVoicesChanged = () => {
        const list = typeof synth.getVoices === "function" ? synth.getVoices() : [];
        if (Array.isArray(list) && list.length > 0) {
          startSpeaking();
        }
      };
      session.onVoicesChanged = onVoicesChanged;
      synth.addEventListener("voiceschanged", onVoicesChanged);
      session.waitTimer = setTimeout(startSpeaking, 650);
      session.waitTimer?.unref?.();
      return true;
    }
    startSpeaking();
    return true;
  } catch (_) {
    finishOnce();
    return false;
  }
}
