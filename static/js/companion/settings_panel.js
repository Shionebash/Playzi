import { providerOptions } from "./llm_providers.js";
import { UI_ICONS } from "../icons.js";
import { companionPackAssetUrl } from "./mascot.js";
import { IS_TAURI } from "../state.js";
import { escapeHtml } from "../utils.js";
import { getCompanionAuditReport } from "./bridge/performance_bridge.js";
import { companionDiagnosticsSectionHtml } from "./diagnostics_panel.js";
import { companionGuidesHtml } from "./guides.js";
import { getCompanionHabitsCache } from "./assistant_actions.js";

const ASSISTANT_LANG_OPTIONS = [
  ["es", "Español"],
  ["en", "English"],
  ["ja", "日本語 (Japonés)"],
  ["pt", "Português"],
  ["fr", "Français"],
  ["it", "Italiano"],
  ["de", "Deutsch"],
  ["ko", "한국어 (Coreano)"],
  ["zh", "中文 (Chino)"],
  ["auto", "Automático"],
];

function _langOptionsHtml(selected) {
  const cur = String(selected || "es").toLowerCase();
  const normalized = ASSISTANT_LANG_OPTIONS.some(([code]) => code === cur) ? cur : "es";
  return ASSISTANT_LANG_OPTIONS
    .map(([code, label]) => `<option value="${code}"${code === normalized ? " selected" : ""}>${escapeHtml(label)}</option>`)
    .join("");
}

export function companionSettingsPanelHtml({ companion, segmentedSelectHtml, defaultLogoUrl, mascotEnabled = true }) {
  const comp = companion || {};
  const cs = comp.settings || {};
  const activePackId = cs.activePackId || "default";
  const live2dRuntimeReady = Boolean(comp.live2dRuntimeReady);
  const packs = Array.isArray(comp.packs) && comp.packs.length
    ? comp.packs
    : [{ id: "default", kind: "rig2d", name: "Playzi Clásica", author: "Playzi", version: "1.0.0", builtin: true, previewFile: "preview.png" }];
  const maxFps = Number(cs.maxFps || 0);
  const cooldownMs = Number(cs.reactionCooldownMs || 1500);
  const hubKeepAliveMinutes = (() => {
    const raw = cs.hubKeepAliveMinutes;
    const n = typeof raw === "number" && Number.isFinite(raw) ? Math.max(0, Math.min(60, Math.floor(raw))) : 5;
    return [0, 3, 5, 15, 30].includes(n) ? n : 5;
  })();
  const personalityPreset = String(cs.personalityPreset || "auto");
  const presenceProfile = String(cs.presenceProfile || "balanced");
  const spontaneousTtsEnabled = Boolean(cs.spontaneousTtsEnabled);
  const memoryEnabled = cs.memoryEnabled !== false;
  const memoryNotes = Array.isArray(cs.memoryNotes) ? cs.memoryNotes.filter(Boolean) : [];
  const visionEnabled = Boolean(cs.visionEnabled);
  const isAliveProfile = presenceProfile === "alive";
  const djVoiceEnabled = Boolean(cs.djVoiceEnabled);
  const llm = cs.assistant?.llm || {};
  const tts = cs.assistant?.tts || {};
  const ttsMode = tts.mode || "system";
  const isTtsSystem = ttsMode === "system";

  const llmActivePreset = llm.provider || "openai_compatible";
  const ttsActivePreset = (() => {
    const url = String(tts.baseUrl || "").toLowerCase();
    if (url.includes("elevenlabs.io")) return "elevenlabs";
    if (url.includes(":8881") || String(tts.model || "").toLowerCase().includes("qwen3")) return "qwen3";
    if (url.includes(":8880") || String(tts.model || "").toLowerCase() === "kokoro") return "kokoro";
    if (url.includes(":8000")) return "openedai";
    if (url.includes("api.openai.com")) return "openai";
    return "";
  })();

  const aiActiveBadge = llm.enabled && !isTtsSystem
    ? "LLM + TTS activos"
    : llm.enabled
      ? "LLM activo"
      : (!isTtsSystem ? "TTS custom" : "Solo local");

  const advancedBadge = memoryNotes.length > 0
    ? `${memoryNotes.length} nota${memoryNotes.length === 1 ? "" : "s"}`
    : "Hábitos y filtros";

  return `
    <section class="config-panel companion-v2-panel" id="companionV2Panel">
      <div class="config-card-hdr">
        <div>
          <span class="section-title">Avatar y modelos</span>
          <div class="config-section-sub">Gestiona tus modelos Live2D/2D y cuánto tiempo permanece cargado el avatar en su pestaña.</div>
        </div>
        <div style="display:flex;gap:8px;flex-wrap:wrap">
          ${IS_TAURI ? `<button type="button" class="btn btn-subtle btn-sm" data-companion-toggle="1">Ventana flotante</button>` : ""}
          <button type="button" class="btn btn-subtle btn-sm" data-companion-open-guides="quickstart">Guías</button>
          ${IS_TAURI ? `<button type="button" class="btn btn-subtle btn-sm" data-companion-import-dir="1" title="Importar carpeta de modelo Live2D o rig 2D">Importar carpeta</button>` : ""}
          <label class="btn btn-subtle btn-sm" style="cursor:pointer">
            Importar .zip
            <input type="file" id="companionPackImportInput" accept=".zip" hidden>
          </label>
          <button type="button" class="btn btn-subtle btn-sm" data-companion-restore="1"${activePackId === "default" ? " disabled" : ""}>Restaurar</button>
        </div>
      </div>
      ${IS_TAURI ? `
      <div class="companion-runtime-strip${live2dRuntimeReady ? " is-ready" : ""}">
        <div style="min-width:0">
          <div style="font-size:12.5px;font-weight:700;display:flex;align-items:center;gap:8px">
            <span>Motor Live2D (Cubism Core)</span>
            <span class="party-pill ${live2dRuntimeReady ? "party-pill--ok" : "party-pill--warn"}">${live2dRuntimeReady ? "Listo" : "No instalado"}</span>
          </div>
          ${live2dRuntimeReady ? "" : `<div style="font-size:11.5px;color:var(--tx2);margin-top:2px">Requerido para modelos Live2D (.moc3). Descarga el Cubism SDK for Web oficial y carga <code>live2dcubismcore.min.js</code>.</div>`}
        </div>
        <label class="btn btn-subtle btn-sm" style="cursor:pointer;flex-shrink:0">
          ${live2dRuntimeReady ? "Actualizar Core" : "Cargar live2dcubismcore.min.js"}
          <input type="file" id="companionRuntimeImportInput" accept=".js" hidden>
        </label>
      </div>` : ""}
      <div class="companion-pack-grid">
        ${packs.map((p) => {
          const isActive = p.id === activePackId;
          const isLive2d = p.kind === "live2d";
          const prevSrc = p.id === "default"
            ? companionPackAssetUrl("default", p.previewFile && p.previewFile !== "layers/04_head_base.png" ? p.previewFile : "preview.png")
            : p.previewFile
              ? companionPackAssetUrl(p.id, p.previewFile)
              : (isLive2d ? "" : defaultLogoUrl);
          return `
            <div class="companion-pack-card${isActive ? " is-active" : ""}">
              <div class="companion-pack-thumb" data-companion-thumb="${escapeHtml(p.id)}">
                ${prevSrc ? `<img src="${escapeHtml(prevSrc)}" alt="${escapeHtml(p.name)}" loading="lazy" data-hide-on-error="1">` : `<span style="font-size:13px;font-weight:700;letter-spacing:0.04em">L2D</span>`}
              </div>
              <div class="companion-pack-meta">
                <div class="companion-pack-name">${escapeHtml(p.name)}${isLive2d ? ` <span class="badge">Live2D</span>` : ""}${isActive ? ` <span class="badge">Activa</span>` : ""}</div>
                <div class="companion-pack-sub">${escapeHtml(p.author || (isLive2d ? "Live2D" : "Comunidad"))} · v${escapeHtml(p.version || "1.0.0")}</div>
                <div class="companion-pack-actions">
                  <button type="button" class="btn btn-sm ${isActive ? "btn-primary companion-pack-btn--active" : "btn-subtle"}" data-companion-select="${escapeHtml(p.id)}"${isActive ? " disabled" : ""}>${isActive ? "En uso" : "Usar"}</button>
                  ${isLive2d ? `<button type="button" class="btn btn-subtle btn-sm" data-companion-frame="${escapeHtml(p.id)}">Ajustar</button>` : ""}
                  <button type="button" class="btn btn-subtle btn-sm" data-companion-export="${escapeHtml(p.id)}">Exportar</button>
                  ${!p.builtin ? `<button type="button" class="btn btn-subtle btn-sm" data-companion-delete="${escapeHtml(p.id)}">Eliminar</button>` : ""}
                </div>
              </div>
            </div>
          `;
        }).join("")}
      </div>

      <div class="companion-quick-grid">
        <label class="config-toggle">
          <input type="checkbox" id="mascotActiveToggle" ${mascotEnabled ? "checked" : ""}>
          <div>
            <div class="config-toggle-title">Compañera activa</div>
            <div class="config-toggle-sub">Muestra el avatar reactivo en el reproductor.</div>
          </div>
        </label>
        <label class="config-toggle">
          <input type="checkbox" id="companionReducedMotionToggle" ${cs.reducedMotion ? "checked" : ""}>
          <div>
            <div class="config-toggle-title">Movimiento reducido</div>
            <div class="config-toggle-sub">Suaviza rebotes, inclinaciones y reacciones.</div>
          </div>
        </label>
        <div class="companion-select-field companion-ai-span">
          <span class="config-sub-label">Permanencia del avatar en pestaña</span>
          ${segmentedSelectHtml({
            id: "companionHubKeepAliveSelect",
            value: hubKeepAliveMinutes,
            options: [[0, "Al salir"], [3, "3 min"], [5, "5 min"], [15, "15 min"], [30, "30 min"]],
            ariaLabel: "Permanencia del avatar en la pestaña Compañera",
          })}
          <span class="config-field-hint" style="margin:4px 0 0">Mantiene el modelo cargado en memoria al cambiar de pestaña para evitar recargas y lo libera tras el tiempo de inactividad.</span>
        </div>
        <div class="companion-select-field companion-ai-span">
          <span class="config-sub-label">Límite de FPS</span>
          ${segmentedSelectHtml({
            id: "companionMaxFpsSelect",
            value: maxFps,
            options: [[0, "Automático"], [15, "15 FPS"], [30, "30 FPS"], [60, "60 FPS"]],
            ariaLabel: "Límite de FPS de la compañera",
          })}
        </div>
      </div>

      <div class="companion-section-group">
        <div class="config-card-hdr" style="margin-bottom:10px">
          <div>
            <span class="section-title">Personalidad y asistente</span>
            <div class="config-section-sub">Define cómo habla, reacciona y qué tanto participa mientras reproduces.</div>
          </div>
        </div>
        <div class="companion-quick-grid" style="padding-top:0;border-top:0">
          <div class="companion-select-field">
            <span class="config-sub-label">Personalidad / expresividad</span>
            ${segmentedSelectHtml({
              id: "companionPersonalitySelect",
              value: personalityPreset,
              options: [
                ["auto", "Auto"],
                ["dj", "DJ"],
                ["chill", "Chill"],
                ["playful", "Juguetona"],
                ["focus", "Focus"],
              ],
              ariaLabel: "Personalidad de la compañera",
            })}
          </div>
          <div class="companion-select-field">
            <span class="config-sub-label">Modo del asistente</span>
            ${segmentedSelectHtml({
              id: "companionDjModeSelect",
              value: cs.dj?.mode || "companion",
              options: [["assistant","Asistente"],["dj","DJ"],["companion","Compañero"],["explorer","Explorador"],["silent","Silencioso"]],
              ariaLabel: "Modo del asistente",
            })}
          </div>
          <div class="companion-select-field companion-ai-span">
            <span class="config-sub-label">Nivel de presencia / consumo</span>
            ${segmentedSelectHtml({
              id: "companionPresenceProfileSelect",
              value: presenceProfile,
              options: [
                ["eco", "Bajo consumo"],
                ["balanced", "Equilibrado"],
                ["alive", "Mayor presencia"],
              ],
              ariaLabel: "Nivel de presencia y consumo de la compañera",
            })}
            <span class="config-field-hint" id="companionPresenceHint" style="margin:4px 0 0">${
              presenceProfile === "eco"
                ? "Solo responde cuando le hablas. Mínimo uso de tokens y CPU."
                : presenceProfile === "alive"
                  ? "En modo Compañera, puede retomar un momento compartido con gestos o, si usas IA, con un comentario breve. Di «no me interrumpas» para silenciar los comentarios 30 minutos."
                  : "Reacciones puntuales con contexto musical y gestos. Sin interrumpir."
            }</span>
          </div>
        </div>
        <div class="config-toggles-grid" style="margin-top:12px">
          <label class="config-toggle">
            <input type="checkbox" id="companionReactionsToggle" ${cs.reactionsEnabled !== false ? "checked" : ""}>
            <div>
              <div class="config-toggle-title">Reacciones automáticas</div>
              <div class="config-toggle-sub">Reacciona a play, pausa, favoritos y fin de cola.</div>
            </div>
          </label>
          <label class="config-toggle">
            <input type="checkbox" id="companionDjVoiceToggle" ${djVoiceEnabled ? "checked" : ""}>
            <div>
              <div class="config-toggle-title">Voz DJ</div>
              <div class="config-toggle-sub">Lee respuestas con ducking suave sobre la música.</div>
            </div>
          </label>
          <label class="config-toggle">
            <input type="checkbox" id="companionSpontaneousTtsToggle" ${spontaneousTtsEnabled ? "checked" : ""}>
            <div>
              <div class="config-toggle-title">Voz espontánea (TTS)</div>
              <div class="config-toggle-sub">Habla en reacciones automáticas si Voz DJ está activa.</div>
            </div>
          </label>
        </div>
      </div>

      <details class="config-sub-details" id="companionAdvancedPanel">
        <summary class="config-sub-summary">
          <span>Preferencias avanzadas, memoria y hábitos</span>
          <span class="config-collapsible-meta">
            <span class="party-pill">${escapeHtml(advancedBadge)}</span>
            <span class="config-collapsible-chevron" aria-hidden="true">${UI_ICONS.chevronDown(16)}</span>
          </span>
        </summary>
        <div class="companion-controls-row" style="border-top:0;padding:12px">
          <div class="companion-select-field companion-ai-span">
            <span class="config-sub-label">Cooldown de reacciones</span>
            ${segmentedSelectHtml({
              id: "companionCooldownSelect",
              value: cooldownMs,
              options: [[500, "0.5 s"], [1000, "1 s"], [1500, "1.5 s"], [3000, "3 s"], [5000, "5 s"]],
              ariaLabel: "Cooldown de reacciones de la compañera",
            })}
          </div>
          <label class="config-toggle">
            <input type="checkbox" id="companionDjQuietVideosToggle" ${cs.dj?.quietVideos ? "checked" : ""}>
            <span class="config-toggle-title">Evitar comentarios durante los vídeos</span>
          </label>
          <label class="config-toggle">
            <input type="checkbox" id="companionDjNoShortsToggle" ${cs.dj?.noShorts ? "checked" : ""}>
            <span class="config-toggle-title">Evitar Shorts salvo petición expresa</span>
          </label>
          <label class="config-toggle">
            <input type="checkbox" id="companionDjOriginalsToggle" ${cs.dj?.preferOriginals ? "checked" : ""}>
            <span class="config-toggle-title">Priorizar versiones originales</span>
          </label>
          <label class="config-toggle">
            <input type="checkbox" id="companionVisionEnabledToggle" ${visionEnabled ? "checked" : ""}${isAliveProfile ? "" : " disabled"}>
            <div>
              <div class="config-toggle-title">Visión multimodal (experimental)</div>
              <div class="config-toggle-sub">Solo en Mayor presencia y modelos con soporte de imagen.</div>
            </div>
          </label>
          <label class="config-toggle companion-ai-span">
            <input type="checkbox" id="companionSceneReactionsToggle" ${cs.sceneReactionsEnabled ? "checked" : ""}${isAliveProfile && visionEnabled ? "" : " disabled"}>
            <div>
              <div class="config-toggle-title">Reacciones silenciosas por escena</div>
              <div class="config-toggle-sub">Con Mayor presencia y visión, envía fotogramas del video al modelo cuando cambia la imagen (cada 2 a 8 s con un modelo local, hasta 6 por minuto con uno remoto, además de los comentarios). Puede consumir cuota. No captura el escritorio.</div>
            </div>
          </label>
          <label class="config-toggle companion-ai-span">
            <input type="checkbox" id="companionMemoryEnabledToggle" ${memoryEnabled ? "checked" : ""}>
            <div>
              <div class="config-toggle-title">Memoria ligera de gustos</div>
              <div class="config-toggle-sub">Guarda notas breves locales para recordar preferencias entre sesiones.</div>
            </div>
          </label>
          <div class="companion-memory-box companion-ai-span" id="companionMemoryBox">
            <div class="companion-memory-hdr">
              <span class="config-sub-label">Notas guardadas (${memoryNotes.length}/10)</span>
              ${memoryNotes.length ? `<button type="button" class="btn btn-subtle btn-sm" data-companion-clear-memory="1">Borrar memoria</button>` : ""}
            </div>
            ${memoryNotes.length
              ? `<ul class="companion-memory-list">${memoryNotes.map((note, idx) => `
                <li class="companion-memory-item">
                  <span class="companion-memory-text">${escapeHtml(note)}</span>
                  <button type="button" class="companion-memory-del" data-companion-remove-memory="${idx}" aria-label="Eliminar nota">×</button>
                </li>`).join("")}</ul>`
              : `<div class="config-field-hint" style="margin:0">Sin notas todavía. Cuando menciones preferencias claras (ej. "me gusta el synthwave"), se guardarán aquí.</div>`}
          </div>
          <div class="companion-memory-box companion-ai-span" id="companionHabitsBox">
            <div class="companion-memory-hdr">
              <span class="config-sub-label">Hábitos locales y estilo (100% SQLite local)</span>
              <button type="button" class="btn btn-subtle btn-sm" data-companion-reset-habits="1">Reiniciar aprendizaje</button>
            </div>
            <label class="config-toggle">
              <input type="checkbox" id="companionHabitLearningToggle" ${getCompanionHabitsCache()?.settings?.learningEnabled === false ? "" : "checked"}>
              <div>
                <div class="config-toggle-title">Aprender hábitos de uso</div>
                <div class="config-toggle-sub">Detecta vídeos sin terminar, playlists/mixes frecuentes y horarios desde tu historial local.</div>
              </div>
            </label>
            <label class="config-toggle">
              <input type="checkbox" id="companionHabitStyleToggle" ${getCompanionHabitsCache()?.settings?.styleAdaptationEnabled === false ? "" : "checked"}>
              <div>
                <div class="config-toggle-title">Adaptar tono a mi forma de hablar</div>
                <div class="config-toggle-sub">Ajusta gradualmente cercanía, humor y brevedad según tus mensajes locales.</div>
              </div>
            </label>
            <label class="config-toggle">
              <input type="checkbox" id="companionHabitGreetingToggle" ${getCompanionHabitsCache()?.settings?.personalizedGreetingEnabled === false ? "" : "checked"}>
              <div>
                <div class="config-toggle-title">Saludo personalizado al iniciar</div>
                <div class="config-toggle-sub">Propone retomar vídeos a medias o tu playlist habitual en vez de un saludo fijo.</div>
              </div>
            </label>
            <div class="config-field-hint" id="companionHabitsSummary" style="margin:6px 0 0">Cargando resumen local de hábitos...</div>
          </div>
        </div>
      </details>
      <details class="config-sub-details companion-ai-panel" id="companionAiPanel" ${(llm.enabled || !isTtsSystem) ? "open" : ""}>
        <summary class="config-sub-summary">
          <span>Asistente IA y Voz personalizada (Opcional)</span>
          <span class="config-collapsible-meta">
            <span class="party-pill ${(llm.enabled || !isTtsSystem) ? "party-pill--ok" : ""}">${escapeHtml(aiActiveBadge)}</span>
            <span class="config-collapsible-chevron" aria-hidden="true">${UI_ICONS.chevronDown(16)}</span>
          </span>
        </summary>
        <div class="companion-ai-grid">
          <div class="companion-ai-card">
            <div class="companion-ai-hdr">
              <div class="config-toggle-title">LLM personalizado</div>
              <div class="config-toggle-sub">Elige un servidor local o un servicio en la nube. Solo se usa el proveedor guardado.</div>
            </div>
            <label class="config-toggle">
              <input type="checkbox" id="companionLlmEnabledToggle" ${llm.enabled ? "checked" : ""}>
              <div>
                <div class="config-toggle-title">Activar IA conversacional y Watch-Along</div>
                <div class="config-toggle-sub">Entiende peticiones coloquiales, distingue canales similares y comenta tus videos. Sin LLM mantiene gestos y expresiones animadas.</div>
              </div>
            </label>
            <input type="hidden" id="companionLlmProvider" value="${escapeHtml(llm.provider || "openai_compatible")}">
            <div class="companion-ai-fields${llm.enabled ? "" : " is-inactive"}" id="companionLlmFields">
              <div class="config-field companion-ai-span">
                <span class="config-sub-label">Proveedor</span>
                <div class="companion-ai-preset-bar" role="group" aria-label="Presets de proveedor LLM">
                  ${Object.entries(providerOptions(llm)).map(([id, [label]]) => `<button type="button" class="companion-preset-btn${llmActivePreset === id ? " is-active" : ""}" data-llm-preset="${id}" aria-pressed="${llmActivePreset === id}">${label}</button>`).join("")}
                </div>
                <div class="config-toggle-sub">Guarda cada proveedor antes de cambiar. Un servidor externo recibe el mensaje y su contexto, incluidas imágenes si activas visión. Puede aplicar tarifas o cuotas.</div>
              </div>
              <label class="config-field">
                <span class="config-sub-label">Base URL</span>
                <input type="text" id="companionLlmBaseUrl" class="form-input" value="${escapeHtml(llm.baseUrl || "http://localhost:11434/v1")}" placeholder="http://localhost:11434/v1" autocomplete="off">
              </label>
              <label class="config-field">
                <span class="config-sub-label">Modelo</span>
                <input type="text" id="companionLlmModel" class="form-input" value="${escapeHtml(llm.model || "")}" placeholder="ID del modelo de chat" autocomplete="off">
              </label>
              <div class="config-field companion-ai-span">
                <button type="button" id="companionLlmRefresh" class="btn btn-subtle btn-sm">Consultar modelos</button>
                <select class="form-input" id="companionLlmCatalog" aria-label="Modelos disponibles" hidden></select>
                <div id="companionLlmStatus" role="status" class="config-toggle-sub"></div>
              </div>
              <label class="config-field companion-ai-span">
                <span class="config-sub-label">Idioma de respuesta (LLM)</span>
                <select id="companionLlmLanguage" class="form-input" aria-label="Idioma de respuesta del LLM">
                  ${_langOptionsHtml(llm.language || "es")}
                </select>
              </label>
              <label class="config-field companion-ai-span">
                <span class="config-sub-label">API Key (opcional para modelos locales)</span>
                <div class="companion-ai-key-row">
                  <input type="password" id="companionLlmApiKey" class="form-input" value="" placeholder="${llm.hasApiKey ? "Guardada · dejar vacío conserva la actual" : "sk-..."}" autocomplete="new-password">
                  <button type="button" class="btn btn-subtle btn-sm" id="companionLlmClear" ${llm.hasApiKey ? "" : "hidden"}>Limpiar</button>
                </div>
              </label>
              <label class="config-field companion-ai-span">
                <span class="config-sub-label">Personalidad y estilo (opcional)</span>
                <textarea id="companionLlmSystemPrompt" class="form-input" rows="3" placeholder="Ej. Sé sarcástica pero amable, ama el synthwave y habla con humor ligero." maxlength="1200" style="resize:vertical;min-height:64px;line-height:1.4;">${escapeHtml(llm.systemPrompt || "")}</textarea>
                <span class="config-field-hint" style="margin-top:4px;">Con IA, tu texto tiene prioridad sobre el estilo predefinido y admite ejemplos de diálogo. Sin IA, algunas respuestas reconocen indicaciones sencillas como «cariñosa y amable», «formal» o «sin emojis».</span>
              </label>
            </div>
            <div class="companion-ai-card-footer">
              <span class="config-field-hint" style="margin:0">Envía un saludo de prueba al endpoint.</span>
              <button type="button" class="btn btn-subtle btn-sm btn-with-ico" data-companion-test="llm">${UI_ICONS.sparkles(14)}<span>Probar LLM</span></button>
            </div>
          </div>
          <div class="companion-ai-card">
            <div class="companion-ai-hdr">
              <div class="config-toggle-title">TTS personalizado</div>
              <div class="config-toggle-sub">Voz neural externa con lip-sync real mediante AnalyserNode.</div>
            </div>
            <div class="config-field">
              <span class="config-sub-label">Modo TTS</span>
              ${segmentedSelectHtml({
                id: "companionTtsModeSelect",
                value: ttsMode,
                options: [
                  ["system", "Sistema"],
                  ["openai_compatible", "OpenAI / Kokoro"],
                  ["elevenlabs", "ElevenLabs"],
                ],
                ariaLabel: "Modo de voz TTS",
              })}
            </div>
            <label class="config-field">
              <span class="config-sub-label">Idioma de voz (TTS)</span>
              <select id="companionTtsLanguage" class="form-input" aria-label="Idioma y acento de la voz TTS">
                ${_langOptionsHtml(tts.language || "es")}
              </select>
              <span class="config-field-hint" style="margin:2px 0 0">Fuerza el idioma y acento nativo en voz del sistema, Kokoro, Qwen3-TTS y ElevenLabs.</span>
            </label>
            <div class="companion-ai-hint-box" id="companionTtsSystemHint"${isTtsSystem ? "" : " hidden"}>
              <div>Usando la voz nativa del sistema (0 MB extra). Selecciona <strong>OpenAI / Kokoro</strong> o <strong>ElevenLabs</strong> para voz neural con lip-sync real.</div>
              <div style="margin-top:6px;font-size:12px">Voz actual: <strong id="companionTtsSystemVoiceLabel">${escapeHtml(tts.voice && tts.voice !== "ef_dora" ? tts.voice : "Automática (según idioma)")}</strong></div>
              <div style="margin-top:8px;display:flex;gap:8px;flex-wrap:wrap">
                <button type="button" class="btn btn-subtle btn-sm" data-companion-pick-voice="1">Cambiar voz</button>
                <button type="button" class="btn btn-subtle btn-sm btn-with-ico" data-companion-test-system-voice="1">${UI_ICONS.mic(13)}<span>Probar voz</span></button>
                <button type="button" class="btn btn-subtle btn-sm" data-companion-open-guides="tts">Ver guía de voces</button>
              </div>
            </div>
            <div class="companion-ai-fields" id="companionTtsServerFields"${isTtsSystem ? " hidden" : ""}>
              <div class="config-field companion-ai-span">
                <span class="config-sub-label">Preset rápido</span>
                <div class="companion-ai-preset-bar" role="group" aria-label="Presets de servidor TTS">
                  <button type="button" class="companion-preset-btn${ttsActivePreset === "kokoro" ? " is-active" : ""}" data-tts-preset="kokoro" aria-pressed="${ttsActivePreset === "kokoro"}">Kokoro-FastAPI</button>
                  <button type="button" class="companion-preset-btn${ttsActivePreset === "qwen3" ? " is-active" : ""}" data-tts-preset="qwen3" aria-pressed="${ttsActivePreset === "qwen3"}">Qwen3-TTS</button>
                  <button type="button" class="companion-preset-btn${ttsActivePreset === "openedai" ? " is-active" : ""}" data-tts-preset="openedai" aria-pressed="${ttsActivePreset === "openedai"}">openedai-speech</button>
                  <button type="button" class="companion-preset-btn${ttsActivePreset === "openai" ? " is-active" : ""}" data-tts-preset="openai" aria-pressed="${ttsActivePreset === "openai"}">OpenAI TTS</button>
                  <button type="button" class="companion-preset-btn${ttsActivePreset === "elevenlabs" ? " is-active" : ""}" data-tts-preset="elevenlabs" aria-pressed="${ttsActivePreset === "elevenlabs"}">ElevenLabs</button>
                </div>
              </div>
              <div class="config-field companion-ai-span">
                <span class="config-sub-label">Formato</span>
                ${segmentedSelectHtml({
                  id: "companionTtsFormat",
                  value: tts.format || "mp3",
                  options: [
                    ["mp3", "MP3"],
                    ["wav", "WAV"],
                    ["ogg", "OGG"],
                    ["opus", "OPUS"],
                  ],
                  ariaLabel: "Formato de audio TTS",
                })}
              </div>
              <label class="config-field companion-ai-span">
                <span class="config-sub-label">Base URL</span>
                <input type="text" id="companionTtsBaseUrl" class="form-input" value="${escapeHtml(tts.baseUrl || "http://localhost:8880/v1")}" placeholder="http://localhost:8880/v1" autocomplete="off">
              </label>
              <label class="config-field">
                <span class="config-sub-label">Modelo</span>
                <input type="text" id="companionTtsModel" class="form-input" value="${escapeHtml(tts.model || "kokoro")}" placeholder="kokoro / tts-1" autocomplete="off">
              </label>
              <label class="config-field">
                <span class="config-sub-label">Voz / Voice ID</span>
                <div class="companion-ai-key-row">
                  <input type="text" id="companionTtsVoice" class="form-input" value="${escapeHtml(tts.voice || "ef_dora")}" placeholder="ef_dora / serena / voiceId" autocomplete="off">
                  <button type="button" class="btn btn-subtle btn-sm" id="companionTtsPickVoiceBtn" data-companion-pick-voice="1">Cambiar voz</button>
                </div>
              </label>
              <label class="config-field">
                <span class="config-sub-label">Velocidad</span>
                <input type="number" id="companionTtsSpeed" class="form-input" value="${escapeHtml(String(tts.speed ?? 1.0))}" min="0.5" max="2.0" step="0.05">
              </label>
              <label class="config-field">
                <span class="config-sub-label">API Key (opcional local)</span>
                <div class="companion-ai-key-row">
                  <input type="password" id="companionTtsApiKey" class="form-input" value="" placeholder="${tts.hasApiKey ? "Guardada · vacío conserva" : "Opcional"}" autocomplete="new-password">
                  ${tts.hasApiKey ? `<button type="button" class="btn btn-subtle btn-sm" data-companion-clear-key="tts">Limpiar</button>` : ""}
                </div>
              </label>
            </div>
            <div class="companion-ai-card-footer" id="companionTtsTestFooter"${isTtsSystem ? " hidden" : ""}>
              <span class="config-field-hint" style="margin:0">Genera y reproduce una frase de prueba.</span>
              <button type="button" class="btn btn-subtle btn-sm btn-with-ico" data-companion-test="tts">${UI_ICONS.mic(14)}<span>Probar voz</span></button>
            </div>
          </div>
        </div>
        <div class="companion-ai-footer">
          <span class="config-field-hint" style="margin:0">Las API keys se guardan solo en SQLite local y nunca se muestran al cliente.</span>
          <button type="button" class="btn btn-primary btn-sm btn-with-ico" id="companionAiSaveBtn">${UI_ICONS.check(14)}<span>Guardar IA y Voz</span></button>
        </div>
      </details>
      ${companionDiagnosticsSectionHtml({ activePackId, packOverrides: cs.packOverrides || {}, auditReport: getCompanionAuditReport() })}
      ${companionGuidesHtml()}
    </section>
  `;
}
