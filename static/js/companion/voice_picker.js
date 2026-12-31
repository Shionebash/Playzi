import { api } from "../api.js";
import { UI_ICONS } from "../icons.js";
import { languageToBcp47 } from "./assistant_voice.js";
import { escapeHtml, toast } from "../utils.js";

let _activePopover = null;
let _cleanupListeners = null;

function _modeLabel(mode, baseUrl) {
  if (mode === "system") return "Sistema";
  if (mode === "elevenlabs") return "ElevenLabs";
  const url = String(baseUrl || "").toLowerCase();
  if (url.includes(":8881")) return "Qwen3-TTS";
  if (url.includes(":8880")) return "Kokoro";
  if (url.includes(":8000")) return "openedai";
  if (url.includes("api.openai.com")) return "OpenAI TTS";
  return "OpenAI-compat";
}

const _PREVIEW_PHRASES = {
  es: "Hola, soy tu DJ de Playzi.",
  en: "Hi, I'm your Playzi DJ.",
  ja: "こんにちは、PlayziのDJです。",
  pt: "Olá, sou sua DJ do Playzi.",
  fr: "Bonjour, je suis votre DJ Playzi.",
  it: "Ciao, sono la tua DJ di Playzi.",
  de: "Hallo, ich bin deine Playzi-DJ.",
  ko: "안녕하세요, Playzi DJ입니다.",
  zh: "你好，我是你的Playzi DJ。",
};

function _getSystemVoices(preferredLang = "es") {
  if (typeof window === "undefined" || !window.speechSynthesis?.getVoices) {
    return [];
  }
  const seen = new Set();
  const list = [];
  for (const v of window.speechSynthesis.getVoices()) {
    const id = String(v?.name || "").trim();
    if (!id || seen.has(id.toLowerCase())) continue;
    seen.add(id.toLowerCase());
    list.push({
      id,
      name: id,
      language: String(v.lang || "").trim() || null,
      source: "system",
    });
  }
  const targetPrefix = String(languageToBcp47(preferredLang)).toLowerCase().split("-")[0];
  list.sort((a, b) => {
    const aMatch = (a.language || "").toLowerCase().startsWith(targetPrefix) ? 0 : 1;
    const bMatch = (b.language || "").toLowerCase().startsWith(targetPrefix) ? 0 : 1;
    if (aMatch !== bMatch) return aMatch - bMatch;
    return a.name.localeCompare(b.name);
  });
  return list;
}

function _loadSystemVoices(preferredLang = "es") {
  const initial = _getSystemVoices(preferredLang);
  if (initial.length > 0 || typeof window === "undefined" || !window.speechSynthesis?.addEventListener) {
    return Promise.resolve(initial);
  }
  return new Promise((resolve) => {
    let done = false;
    const synth = window.speechSynthesis;
    const finish = () => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      try { synth.removeEventListener("voiceschanged", onChange); } catch (_) {}
      resolve(_getSystemVoices(preferredLang));
    };
    const onChange = () => {
      if (_getSystemVoices(preferredLang).length > 0) finish();
    };
    const timer = setTimeout(finish, 650);
    timer?.unref?.();
    synth.addEventListener("voiceschanged", onChange);
  });
}

function _previewSystemVoice(voiceName, langCode = "es", speed = 1.0) {
  if (typeof window === "undefined" || !window.speechSynthesis || typeof SpeechSynthesisUtterance === "undefined") {
    return;
  }
  try {
    window.speechSynthesis.cancel();
    const base = String(langCode || "es").toLowerCase().split("-")[0];
    const phrase = _PREVIEW_PHRASES[base] || _PREVIEW_PHRASES.es;
    const bcp47 = languageToBcp47(langCode);
    const u = new SpeechSynthesisUtterance(phrase);
    const target = String(voiceName || "").trim().toLowerCase();
    const found = target
      ? window.speechSynthesis.getVoices().find((v) => {
          const n = String(v?.name || "").trim().toLowerCase();
          const uri = String(v?.voiceURI || "").trim().toLowerCase();
          return n === target || (uri && uri === target);
        })
      : null;
    if (found) {
      u.voice = found;
      u.lang = found.lang || bcp47;
    } else {
      u.lang = bcp47;
    }
    const rate = Number(speed);
    if (Number.isFinite(rate) && rate > 0) {
      u.rate = Math.max(0.5, Math.min(2.0, rate));
    }
    window.speechSynthesis.speak(u);
  } catch (_) {}
}

function _positionPopover(pop, anchorEl) {
  const rect = anchorEl.getBoundingClientRect();
  const vw = window.innerWidth || 1280;
  const vh = window.innerHeight || 720;
  const width = Math.min(340, Math.max(260, vw - 24));
  pop.style.width = `${width}px`;

  const measuredHeight = Math.min(380, pop.offsetHeight || 340);
  let left = rect.left;
  if (left + width > vw - 12) left = vw - width - 12;
  if (left < 12) left = 12;

  let top = rect.bottom + 8;
  if (top + measuredHeight > vh - 12) {
    top = Math.max(12, rect.top - measuredHeight - 8);
  }
  pop.style.left = `${Math.round(left)}px`;
  pop.style.top = `${Math.round(top)}px`;
}

export function closeVoicePickerPopover() {
  if (typeof _cleanupListeners === "function") {
    _cleanupListeners();
    _cleanupListeners = null;
  }
  if (_activePopover) {
    _activePopover.remove();
    _activePopover = null;
  }
}

export async function openVoicePickerPopover(anchorBtn, { onOpenGuide, onSelectVoice } = {}) {
  if (!anchorBtn) return;
  if (_activePopover && _activePopover._anchorBtn === anchorBtn) {
    closeVoicePickerPopover();
    return;
  }
  closeVoicePickerPopover();

  const readConfig = () => ({
    mode: String(document.getElementById("companionTtsModeSelect")?.value || "system"),
    baseUrl: String(document.getElementById("companionTtsBaseUrl")?.value || "").trim(),
    model: String(document.getElementById("companionTtsModel")?.value || "").trim(),
    voice: String(document.getElementById("companionTtsVoice")?.value || "").trim(),
    speed: Number(document.getElementById("companionTtsSpeed")?.value || 1.0),
    format: String(document.getElementById("companionTtsFormat")?.value || "mp3"),
    language: String(document.getElementById("companionTtsLanguage")?.value || "es"),
    apiKey: String(document.getElementById("companionTtsApiKey")?.value || "").trim(),
  });

  const cfg = readConfig();
  const pop = document.createElement("div");
  pop.className = "companion-voice-popover";
  pop.setAttribute("role", "dialog");
  pop.setAttribute("aria-label", "Selector de voces instaladas");
  pop._anchorBtn = anchorBtn;

  pop.innerHTML = `
    <div class="companion-voice-pop-hdr">
      <div class="companion-voice-pop-title">
        <span>Voces instaladas</span>
        <span class="party-pill">${escapeHtml(_modeLabel(cfg.mode, cfg.baseUrl))}</span>
      </div>
      <div class="companion-voice-pop-actions">
        <button type="button" class="btn btn-subtle btn-sm companion-voice-icon-btn" data-vp-refresh="1" title="Actualizar lista" aria-label="Actualizar lista">${UI_ICONS.refresh ? UI_ICONS.refresh(13) : "↻"}</button>
        <button type="button" class="btn btn-subtle btn-sm companion-voice-icon-btn" data-vp-close="1" title="Cerrar" aria-label="Cerrar">${UI_ICONS.close ? UI_ICONS.close(13) : "×"}</button>
      </div>
    </div>
    <input type="text" class="form-input companion-voice-filter" placeholder="Filtrar voces..." aria-label="Filtrar voces">
    <div class="companion-voice-list" role="listbox" aria-label="Modelos de voz disponibles">
      <div class="companion-voice-empty">Buscando voces disponibles...</div>
    </div>
    <div class="companion-voice-pop-ftr">
      <button type="button" class="btn btn-subtle btn-sm" data-vp-guide="1">¿Cómo obtener más voces?</button>
    </div>
  `;

  document.body.appendChild(pop);
  _activePopover = pop;
  _positionPopover(pop, anchorBtn);

  const listEl = pop.querySelector(".companion-voice-list");
  const filterEl = pop.querySelector(".companion-voice-filter");
  const badgeEl = pop.querySelector(".party-pill");
  let voices = [];

  const renderList = (errorMsg = "") => {
    const query = String(filterEl?.value || "").trim().toLowerCase();
    const curCfg = readConfig();
    if (badgeEl) badgeEl.textContent = _modeLabel(curCfg.mode, curCfg.baseUrl);
    if (errorMsg) {
      listEl.innerHTML = `<div class="companion-voice-empty companion-voice-empty--warn">${escapeHtml(errorMsg)}</div>`;
      return;
    }
    const filtered = voices.filter((v) => {
      if (!query) return true;
      return `${v.name} ${v.id} ${v.language || ""}`.toLowerCase().includes(query);
    });
    if (!filtered.length) {
      listEl.innerHTML = `<div class="companion-voice-empty">${query ? "Sin coincidencias para tu filtro." : "No se encontraron voces en este servidor."}</div>`;
      return;
    }
    listEl.innerHTML = filtered.map((v) => {
      const active = curCfg.voice && curCfg.voice.toLowerCase() === v.id.toLowerCase();
      return `
        <div class="companion-voice-row${active ? " is-active" : ""}" role="option" aria-selected="${active ? "true" : "false"}" data-vp-select="${escapeHtml(v.id)}">
          <div class="companion-voice-row-meta">
            <span class="companion-voice-row-name">${escapeHtml(v.name)}</span>
            <span class="companion-voice-row-id">${escapeHtml(v.id)}${v.language ? ` · ${escapeHtml(v.language)}` : ""}</span>
          </div>
          <div class="companion-voice-row-actions">
            ${active ? `<span class="companion-voice-check" aria-hidden="true">${UI_ICONS.check ? UI_ICONS.check(13) : "✓"}</span>` : ""}
            <button type="button" class="btn btn-subtle btn-sm companion-voice-preview-btn" data-vp-preview="${escapeHtml(v.id)}" title="Probar voz" aria-label="Probar ${escapeHtml(v.name)}">${UI_ICONS.mic ? UI_ICONS.mic(12) : "▶"}</button>
          </div>
        </div>
      `;
    }).join("");
    _positionPopover(pop, anchorBtn);
  };

  const loadVoices = async () => {
    const curCfg = readConfig();
    if (badgeEl) badgeEl.textContent = _modeLabel(curCfg.mode, curCfg.baseUrl);
    listEl.innerHTML = `<div class="companion-voice-empty">Buscando voces disponibles...</div>`;
    if (curCfg.mode === "system") {
      voices = await _loadSystemVoices(curCfg.language);
      if (!pop.isConnected) return;
      renderList(voices.length ? "" : "El navegador no reportó voces del sistema instaladas.");
      return;
    }
    try {
      const res = await api.post("/api/companion/assistant/voices", {
        tts: {
          mode: curCfg.mode,
          baseUrl: curCfg.baseUrl,
          model: curCfg.model,
          apiKey: curCfg.apiKey,
        },
      });
      if (!pop.isConnected) return;
      if (res?.ok && Array.isArray(res.voices)) {
        voices = res.voices;
        renderList("");
      } else {
        voices = [];
        const target = curCfg.baseUrl || "el servidor TTS";
        renderList(`No se detectaron voces en ${target}. Verifica que el servidor esté encendido (${res?.error || "sin conexión"}) o cambia al preset de Sistema/Kokoro.`);
      }
    } catch (err) {
      if (!pop.isConnected) return;
      voices = [];
      renderList(err?.message || "No se pudo consultar el servidor TTS.");
    }
  };

  const previewVoice = async (voiceId, btn) => {
    const curCfg = readConfig();
    if (curCfg.mode === "system") {
      _previewSystemVoice(voiceId, curCfg.language, curCfg.speed);
      return;
    }
    if (btn) btn.disabled = true;
    try {
      const res = await api.post("/api/companion/assistant/test", {
        target: "tts",
        tts: { ...curCfg, voice: voiceId },
      });
      if (res?.ok && res.audioBase64) {
        const audio = new Audio(`data:${res.mimeType || "audio/mpeg"};base64,${res.audioBase64}`);
        audio.play().catch(() => {});
      } else {
        toast(res?.error || "No se pudo reproducir la muestra de voz", "err");
      }
    } catch (err) {
      toast(err?.message || "Error al probar la voz", "err");
    } finally {
      if (btn) btn.disabled = false;
    }
  };

  pop.addEventListener("input", (ev) => {
    if (ev.target === filterEl) renderList("");
  });

  pop.addEventListener("click", async (ev) => {
    if (ev.target.closest("[data-vp-close]")) {
      closeVoicePickerPopover();
      return;
    }
    if (ev.target.closest("[data-vp-refresh]")) {
      loadVoices();
      return;
    }
    if (ev.target.closest("[data-vp-guide]")) {
      closeVoicePickerPopover();
      if (typeof onOpenGuide === "function") onOpenGuide("tts");
      return;
    }
    const previewBtn = ev.target.closest("[data-vp-preview]");
    if (previewBtn) {
      ev.stopPropagation();
      previewVoice(previewBtn.dataset.vpPreview, previewBtn);
      return;
    }
    const row = ev.target.closest("[data-vp-select]");
    if (row) {
      const voiceId = row.dataset.vpSelect;
      const inputEl = document.getElementById("companionTtsVoice");
      if (inputEl) {
        inputEl.value = voiceId;
        inputEl.dispatchEvent(new Event("input", { bubbles: true }));
      }
      const nextCfg = readConfig();
      closeVoicePickerPopover();
      if (typeof onSelectVoice === "function") {
        try {
          await onSelectVoice(voiceId, nextCfg);
        } catch (err) {
          toast(err?.message || "No se pudo aplicar la voz seleccionada", "err");
        }
      } else {
        toast(`Voz seleccionada: ${voiceId}. Pulsa "Guardar IA y Voz" para aplicar.`);
      }
    }
  });

  const onOutsideClick = (ev) => {
    if (!pop.contains(ev.target) && !anchorBtn.contains(ev.target)) {
      closeVoicePickerPopover();
    }
  };
  const onKeyDown = (ev) => {
    if (ev.key === "Escape") closeVoicePickerPopover();
  };
  const onViewportChange = () => {
    if (pop.isConnected) _positionPopover(pop, anchorBtn);
  };
  document.addEventListener("pointerdown", onOutsideClick, true);
  document.addEventListener("keydown", onKeyDown, true);
  window.addEventListener("resize", onViewportChange);
  window.addEventListener("scroll", onViewportChange, true);
  _cleanupListeners = () => {
    document.removeEventListener("pointerdown", onOutsideClick, true);
    document.removeEventListener("keydown", onKeyDown, true);
    window.removeEventListener("resize", onViewportChange);
    window.removeEventListener("scroll", onViewportChange, true);
  };

  await loadVoices();
  filterEl?.focus?.();
}
