import { COMPANION_SPINNER_SVG, PLAYER_ICONS, UI_ICONS } from "../icons.js";
import {
  executeGreetingChip,
  getAssistantChatSnapshot,
  initPersonalizedCompanionGreeting,
  submitAssistantCommand,
  subscribeAssistantChat,
} from "../companion/assistant_actions.js";
import {
  adjustEmbeddedCompanionView,
  getActiveMascotMouthAnchor,
  getEmbeddedCompanionView,
  isFloatingCompanionActive,
  openCompanionFloating,
  syncCompanionEmbeddedRig,
  toggleCompanionWindow,
  triggerMascotReaction,
} from "../companion/mascot.js";
import { createMouthSpeechBubble } from "../companion/speech_bubble.js";
import { openCompanionGuideTab } from "../companion/guides.js";
import { IS_TAURI, state } from "../state.js";
import { setView } from "../theme.js";
import { escapeHtml, thumbSrc } from "../utils.js";

const STAGE_PCT_KEY = "playzi.companionHub.stagePct";
const STAGE_PCT_DEFAULT = 44;
const STAGE_PCT_MIN = 24;
const STAGE_PCT_MAX = 74;

let _hubUnsub = null;
let _hubFloatingBound = false;
let _hubViewChangeBound = false;
let _hubBubbleBound = false;
let _hubUnloadedBound = false;
let _hubMouthBubble = null;
let _hubVoiceModPromise = null;
let _hubRecognizer = null;
let _hubListening = false;

function _clampStagePct(pct) {
  const n = Number(pct);
  if (!Number.isFinite(n)) return STAGE_PCT_DEFAULT;
  return Math.max(STAGE_PCT_MIN, Math.min(STAGE_PCT_MAX, Math.round(n * 10) / 10));
}

function _loadStagePct() {
  try {
    const raw = localStorage.getItem(STAGE_PCT_KEY);
    if (raw === null || raw === "") return STAGE_PCT_DEFAULT;
    return _clampStagePct(raw);
  } catch (_) {
    return STAGE_PCT_DEFAULT;
  }
}

function _saveStagePct(pct) {
  try {
    localStorage.setItem(STAGE_PCT_KEY, String(_clampStagePct(pct)));
  } catch (_) {}
}

function _syncHubZoomUi(view = null) {
  const v = view || getEmbeddedCompanionView();
  const zoom = Number.isFinite(v?.zoom) ? Math.max(0.5, Math.min(3.5, v.zoom)) : 1;
  const rangeEl = document.getElementById("compHubZoomRange");
  const valEl = document.getElementById("compHubZoomVal");
  if (rangeEl) rangeEl.value = String(zoom);
  if (valEl) valEl.textContent = `${Math.round(zoom * 100)}%`;
}

function _hasSpeechRecognition() {
  return typeof window !== "undefined"
    && ("SpeechRecognition" in window || "webkitSpeechRecognition" in window);
}

function _loadVoiceModule() {
  if (!_hubVoiceModPromise) {
    _hubVoiceModPromise = import("../companion/assistant_voice.js").catch(() => {
      _hubVoiceModPromise = null;
      return null;
    });
  }
  return _hubVoiceModPromise;
}

function _stopHubVoice() {
  const rec = _hubRecognizer;
  _hubRecognizer = null;
  _hubListening = false;
  if (rec) {
    try {
      rec.abort?.();
    } catch (_) {}
  }
  const btn = document.getElementById("compHubVoiceBtn");
  if (btn) {
    btn.classList.remove("is-listening");
    btn.setAttribute("aria-pressed", "false");
    btn.innerHTML = UI_ICONS.mic(15);
  }
}

function _formatAltLabel(c) {
  const title = String(c?.title || "").trim();
  const artist = String(c?.artist || "").trim();
  return artist ? `${c.index}. ${artist} · ${title}` : `${c.index}. ${title}`;
}

function _videoCardsHtml(candidates, searchQuery = "") {
  const cards = candidates
    .slice(0, 5)
    .map((c) => {
      const idx = escapeHtml(String(c.index));
      const title = escapeHtml(String(c.title || "Sin título"));
      const artist = String(c.artist || "").trim();
      const pub = String(c.publishedTimeText || "").trim();
      const meta = [artist, pub].filter(Boolean).join(" · ");
      const dur = c.live ? "EN VIVO" : String(c.durationText || "").trim();
      const safeThumb = c.thumbnail ? thumbSrc(String(c.thumbnail)) : "";
      const thumbHtml = safeThumb
        ? `<img src="${escapeHtml(safeThumb)}" alt="" loading="lazy" referrerpolicy="no-referrer">`
        : `<span class="comp-hub-vc-thumb-fallback" aria-hidden="true">${PLAYER_ICONS.play(16)}</span>`;
      const durHtml = dur ? `<span class="comp-hub-vc-dur${c.live ? " is-live" : ""}">${escapeHtml(dur)}</span>` : "";
      return `
        <button type="button" class="comp-hub-video-card${c.active ? " is-active" : ""}" data-hub-candidate-url="${escapeHtml(c.url || "")}" data-hub-candidate-index="${idx}" title="Reproducir: ${title}">
          <span class="comp-hub-vc-thumb">
            ${thumbHtml}
            <span class="comp-hub-vc-idx" aria-hidden="true">${idx}</span>
            ${durHtml}
          </span>
          <span class="comp-hub-vc-body">
            <span class="comp-hub-vc-title">${title}</span>
            ${meta ? `<span class="comp-hub-vc-meta">${escapeHtml(meta)}</span>` : ""}
          </span>
          <span class="comp-hub-vc-play" aria-hidden="true">${PLAYER_ICONS.play(14)}</span>
        </button>`;
    })
    .join("");
  const moreBtn = searchQuery
    ? `<button type="button" class="comp-hub-more-search-btn" data-hub-open-search="${escapeHtml(searchQuery)}">Ver más resultados en Búsqueda</button>`
    : "";
  return `<div class="comp-hub-video-cards" role="group" aria-label="Resultados de video">${cards}${moreBtn}</div>`;
}

function _chatMessagesHtml(messages) {
  if (!Array.isArray(messages) || messages.length === 0) {
    return `<div class="comp-hub-empty">Pide una canción, un cover o controla Playzi desde aquí.</div>`;
  }
  return messages
    .map((m) => {
      const role = m.role === "user" ? "user" : "bot";
      const isSpont = role === "bot" && Boolean(m.spontaneous) && !m.pending;
      const cls = `comp-hub-msg comp-hub-msg--${role}${m.ok === false ? " is-error" : ""}${m.pending ? " is-pending" : ""}${isSpont ? " comp-hub-msg--spontaneous" : ""}`;
      const spontTag = isSpont ? `<span class="comp-hub-msg-tag">Comentario en vivo</span>` : "";
      const hasCandidates = role === "bot" && !m.pending && Array.isArray(m.candidates) && m.candidates.length > 0;
      const isVideoCards = hasCandidates && (m.candidateLayout === "cards" || m.candidates.some((c) => c?.kind === "video"));
      const alts = isVideoCards
        ? _videoCardsHtml(m.candidates, m.searchQuery || "")
        : (hasCandidates && m.candidates.length > 1
            ? `<div class="comp-hub-alts" role="group" aria-label="Otras versiones">${m.candidates
                .slice(0, 3)
                .map(
                  (c) =>
                    `<button type="button" class="comp-hub-alt-btn${c.active ? " is-active" : ""}" data-hub-candidate-url="${escapeHtml(c.url || "")}" data-hub-candidate-index="${escapeHtml(String(c.index))}">${escapeHtml(_formatAltLabel(c))}</button>`,
                )
                .join("")}</div>`
            : "");
      const greetChips = role === "bot" && !m.pending && Array.isArray(m.greetingChips) && m.greetingChips.length > 0
        ? `<div class="comp-hub-alts" role="group" aria-label="Acciones sugeridas">${m.greetingChips
            .slice(0, 2)
            .map(
              (c, idx) =>
                `<button type="button" class="comp-hub-alt-btn" data-hub-greeting-msg="${escapeHtml(m.id || "")}" data-hub-greeting-chip="${idx}">${escapeHtml(String(c.label || ""))}</button>`,
            )
            .join("")}</div>`
        : "";
      return `<div class="comp-hub-msg-row comp-hub-msg-row--${role}"><div class="${cls}">${spontTag}${escapeHtml(m.text)}</div>${greetChips}${alts}</div>`;
    })
    .join("");
}

function _chipsHtml(chips) {
  if (!Array.isArray(chips) || chips.length === 0) return "";
  return chips
    .slice(0, 4)
    .map(
      (c) =>
        `<button type="button" class="comp-hub-chip" data-hub-chip-intent="${escapeHtml(c.intent || "")}" data-hub-chip-text="${escapeHtml(c.text || c.label || "")}">${escapeHtml(c.label || c.text || "")}</button>`,
    )
    .join("");
}

function _syncHubPopoutButtons() {
  const floating = isFloatingCompanionActive();
  const popBtn = document.getElementById("compHubPopoutBtn");
  if (popBtn) {
    popBtn.classList.toggle("is-floating", floating);
    popBtn.innerHTML = floating
      ? `${UI_ICONS.popout(14)}<span>Traer aquí</span>`
      : `${UI_ICONS.popout(14)}<span>Sacar flotante</span>`;
    popBtn.title = floating
      ? "Cerrar tarjeta flotante y volver al escenario integrado"
      : "Abrir Compañera en tarjeta flotante con chat";
  }
  const stageEl = document.getElementById("compHubStage");
  const pausedEl = document.getElementById("compHubPaused");
  const loaderEl = document.getElementById("compHubLoader");
  if (stageEl) {
    stageEl.classList.toggle("is-paused", floating);
    if (floating) stageEl.classList.remove("is-loading");
  }
  if (pausedEl) pausedEl.hidden = !floating;
  if (loaderEl && floating) loaderEl.hidden = true;
  syncCompanionEmbeddedRig();
  _syncHubZoomUi();
}

function _updateHubChatDom(snap) {
  const logEl = document.getElementById("compHubChatLog");
  if (logEl) {
    logEl.innerHTML = _chatMessagesHtml(snap?.messages || []);
    logEl.scrollTop = logEl.scrollHeight;
  }
  const chipsEl = document.getElementById("compHubChips");
  if (chipsEl) {
    const chips = Array.isArray(snap?.chips) ? snap.chips : [];
    const nextSig = chips.map((c) => `${c.intent || ""}:${c.label || ""}:${c.text || ""}`).join("|");
    if (chipsEl.dataset?.chipsSig !== nextSig) {
      if (chipsEl.dataset) chipsEl.dataset.chipsSig = nextSig;
      chipsEl.innerHTML = _chipsHtml(chips);
    }
  }
  const sendBtn = document.getElementById("compHubSendBtn");
  if (sendBtn) {
    sendBtn.classList.toggle("is-busy", Boolean(snap?.busy));
  }
}

function _nowPlayingWhisperHtml() {
  const cur = state.player?.current;
  if (!cur?.title) return "";
  const artist = cur.channel || cur.artist || "";
  const text = artist ? `${cur.title} · ${artist}` : cur.title;
  return `<button type="button" class="comp-hub-nowplaying" id="compHubNowPlaying" title="Ir al reproductor"><span class="comp-hub-np-dot" aria-hidden="true"></span><span class="comp-hub-np-text">${escapeHtml(text)}</span></button>`;
}

function _syncHubNowPlayingDom() {
  const stageEl = document.getElementById("compHubStage");
  if (!stageEl) return;
  const existing = document.getElementById("compHubNowPlaying");
  const cur = state.player?.current;
  if (!cur?.title) {
    existing?.remove();
    return;
  }
  const artist = cur.channel || cur.artist || "";
  const text = artist ? `${cur.title} · ${artist}` : cur.title;
  if (existing) {
    const textEl = existing.querySelector(".comp-hub-np-text");
    if (textEl) textEl.textContent = text;
    return;
  }
  stageEl.insertAdjacentHTML("beforeend", _nowPlayingWhisperHtml());
  document.getElementById("compHubNowPlaying")?.addEventListener("click", () => {
    setView("watch");
  });
}

function _ensureHubUnloadedBound() {
  if (_hubUnloadedBound || typeof window === "undefined") return;
  _hubUnloadedBound = true;
  window.addEventListener("playzi-companion-hub-unloaded", () => {
    if (state.view === "companion") return;
    _stopHubVoice();
    if (_hubMouthBubble) {
      _hubMouthBubble.destroy();
      _hubMouthBubble = null;
    }
    const root = document.getElementById("view-companion");
    if (root && root.innerHTML) root.innerHTML = "";
  });
}

export function stopCompanionHubVoice() {
  _stopHubVoice();
}

export function renderCompanionHub() {
  _ensureHubUnloadedBound();
  void initPersonalizedCompanionGreeting();
  const root = document.getElementById("view-companion");
  if (!root) return;

  const activePack = state.companion?.activePack;
  const packSubtitle = activePack && activePack.id !== "default" && activePack.name
    ? `<span class="comp-hub-pack">${escapeHtml(activePack.name)}</span>`
    : "";

  const alreadyMounted = Boolean(root.querySelector(".comp-hub") && document.getElementById("companionHubCanvas"));
  if (alreadyMounted) {
    const titleGroup = root.querySelector(".comp-hub-title-group");
    if (titleGroup) {
      titleGroup.innerHTML = `<h1 class="comp-hub-title">Compañera</h1>${packSubtitle}`;
    }
    _syncHubNowPlayingDom();
    _updateHubChatDom(getAssistantChatSnapshot());
    _syncHubPopoutButtons();
    return;
  }

  const floating = isFloatingCompanionActive();
  const snap = getAssistantChatSnapshot();
  const hasVoice = _hasSpeechRecognition();
  const savedPct = _loadStagePct();

  root.innerHTML = `
    <div class="comp-hub">
      <header class="comp-hub-header">
        <div class="comp-hub-title-group">
          <h1 class="comp-hub-title">Compañera</h1>
          ${packSubtitle}
        </div>
        <div class="comp-hub-actions">
          ${IS_TAURI ? `<button type="button" class="btn btn-primary btn-sm comp-hub-popout-btn${floating ? " is-floating" : ""}" id="compHubPopoutBtn">${UI_ICONS.popout(14)}<span>${floating ? "Traer aquí" : "Sacar flotante"}</span></button>` : ""}
          <button type="button" class="btn btn-subtle btn-sm" id="compHubGuidesBtn" title="Ver tutoriales y guías">Guías</button>
          <button type="button" class="icon-btn comp-hub-settings-btn" id="compHubSettingsBtn" title="Ajustes de Compañera" aria-label="Ajustes de Compañera">${UI_ICONS.settings(16)}</button>
        </div>
      </header>

      <div class="comp-hub-grid" id="compHubGrid" style="--comp-hub-stage-pct:${savedPct}%">
        <section class="comp-hub-stage-card" aria-label="Escenario de la Compañera">
          <div class="comp-hub-stage${floating ? " is-paused" : " is-loading"}" id="compHubStage">
            <canvas id="companionHubCanvas" class="comp-hub-canvas" aria-label="Compañera Playzi" tabindex="0"></canvas>
            <div class="comp-stage-loader" id="compHubLoader" role="status" aria-live="polite"${floating ? " hidden" : ""}>
              <div class="comp-stage-loader-ring" aria-hidden="true">${COMPANION_SPINNER_SVG}</div>
              <div class="comp-stage-loader-title">Cargando compañera…</div>
              <div class="comp-stage-loader-sub" id="compHubLoaderSub">Preparando assets</div>
            </div>
            <div class="comp-hub-stage-tools" id="compHubStageTools" role="group" aria-label="Tamaño del avatar">
              <button type="button" class="comp-hub-tool-btn" id="compHubZoomOut" title="Reducir avatar" aria-label="Reducir avatar">${UI_ICONS.minus(12)}</button>
              <input type="range" class="comp-hub-zoom-range" id="compHubZoomRange" min="0.5" max="3.5" step="0.05" value="1" aria-label="Tamaño del avatar">
              <span class="comp-hub-zoom-val" id="compHubZoomVal">100%</span>
              <button type="button" class="comp-hub-tool-btn" id="compHubZoomIn" title="Aumentar avatar" aria-label="Aumentar avatar">${UI_ICONS.plus(12)}</button>
              <button type="button" class="comp-hub-tool-btn" id="compHubZoomReset" title="Restablecer tamaño y posición" aria-label="Restablecer tamaño y posición">${PLAYER_ICONS.replay(12)}</button>
            </div>
            <div class="comp-hub-paused" id="compHubPaused"${floating ? "" : " hidden"}>
              <span class="comp-hub-paused-ico" aria-hidden="true">${UI_ICONS.popout(22)}</span>
              <div class="comp-hub-paused-title">En tarjeta flotante</div>
              <p class="comp-hub-paused-sub">Escenario en pausa para ahorrar GPU</p>
              <button type="button" class="btn btn-primary btn-sm" id="compHubDockBtn">Traer aquí</button>
            </div>
            ${_nowPlayingWhisperHtml()}
          </div>
        </section>

        <div class="comp-hub-resizer" id="compHubResizer" role="separator" aria-orientation="vertical" aria-label="Redimensionar espacio entre compañera y chat" aria-valuemin="${STAGE_PCT_MIN}" aria-valuemax="${STAGE_PCT_MAX}" aria-valuenow="${Math.round(savedPct)}" tabindex="0" title="Arrastra para ajustar el ancho (doble clic para restablecer)">
          <span class="comp-hub-resizer-grip" aria-hidden="true"></span>
        </div>

        <section class="comp-hub-chat-card" aria-label="Chat del Asistente DJ">
          <div class="comp-hub-log" id="compHubChatLog" role="log" aria-live="polite">
            ${_chatMessagesHtml(snap.messages)}
          </div>
          <div class="comp-hub-chips" id="compHubChips" role="group" aria-label="Sugerencias rápidas">
            ${_chipsHtml(snap.chips)}
          </div>
          <form class="comp-hub-form" id="compHubForm" autocomplete="off">
            <input id="compHubInput" class="comp-hub-input" type="text" maxlength="200" placeholder="Pide una canción, cover o comando..." aria-label="Mensaje para la Compañera">
            ${hasVoice ? `<button id="compHubVoiceBtn" class="comp-hub-icon-btn" type="button" title="Hablar" aria-label="Hablar" aria-pressed="false">${UI_ICONS.mic(15)}</button>` : ""}
            <button id="compHubSendBtn" class="comp-hub-send-btn${snap.busy ? " is-busy" : ""}" type="submit" title="Enviar" aria-label="Enviar">${UI_ICONS.send(15)}</button>
          </form>
        </section>
      </div>
    </div>
  `;

  const logEl = document.getElementById("compHubChatLog");
  if (logEl) logEl.scrollTop = logEl.scrollHeight;

  document.getElementById("compHubPopoutBtn")?.addEventListener("click", async () => {
    if (isFloatingCompanionActive()) {
      await toggleCompanionWindow(false);
    } else {
      await openCompanionFloating({ openAssistant: true });
    }
    _syncHubPopoutButtons();
  });

  document.getElementById("compHubDockBtn")?.addEventListener("click", async () => {
    await toggleCompanionWindow(false);
    _syncHubPopoutButtons();
  });

  document.getElementById("compHubGuidesBtn")?.addEventListener("click", () => {
    _stopHubVoice();
    state.configTab = "companion";
    setView("config");
    requestAnimationFrame(() => openCompanionGuideTab("quickstart"));
  });

  document.getElementById("compHubSettingsBtn")?.addEventListener("click", () => {
    _stopHubVoice();
    state.configTab = "companion";
    setView("config");
    requestAnimationFrame(() => {
      document.getElementById("companionV2Panel")?.scrollIntoView({ behavior: "smooth", block: "start" });
    });
  });

  document.getElementById("compHubNowPlaying")?.addEventListener("click", () => {
    setView("watch");
  });

  // Resizable splitter between companion stage and chat panel.
  const gridEl = document.getElementById("compHubGrid");
  const resizerEl = document.getElementById("compHubResizer");
  const applyStagePct = (pct, persist = false) => {
    const clamped = _clampStagePct(pct);
    gridEl?.style.setProperty("--comp-hub-stage-pct", `${clamped}%`);
    resizerEl?.setAttribute("aria-valuenow", String(Math.round(clamped)));
    if (persist) _saveStagePct(clamped);
    return clamped;
  };
  if (resizerEl && gridEl) {
    let draggingSplit = null;
    const stopSplit = () => {
      if (!draggingSplit) return;
      const lastPct = draggingSplit.pct;
      draggingSplit = null;
      gridEl.classList.remove("is-resizing");
      document.body.classList.remove("is-col-resizing");
      _saveStagePct(lastPct);
    };
    resizerEl.addEventListener("pointerdown", (ev) => {
      if (ev.button !== 0 || !ev.isPrimary) return;
      ev.preventDefault();
      const rect = gridEl.getBoundingClientRect();
      draggingSplit = {
        id: ev.pointerId,
        left: rect.left,
        width: Math.max(1, rect.width),
        pct: _loadStagePct(),
      };
      gridEl.classList.add("is-resizing");
      document.body.classList.add("is-col-resizing");
      resizerEl.setPointerCapture?.(ev.pointerId);
    });
    resizerEl.addEventListener("pointermove", (ev) => {
      if (!draggingSplit || draggingSplit.id !== ev.pointerId) return;
      const pct = ((ev.clientX - draggingSplit.left) / draggingSplit.width) * 100;
      draggingSplit.pct = applyStagePct(pct, false);
    });
    resizerEl.addEventListener("pointerup", stopSplit);
    resizerEl.addEventListener("pointercancel", stopSplit);
    resizerEl.addEventListener("lostpointercapture", stopSplit);
    resizerEl.addEventListener("dblclick", () => applyStagePct(STAGE_PCT_DEFAULT, true));
    resizerEl.addEventListener("keydown", (ev) => {
      const cur = Number(resizerEl.getAttribute("aria-valuenow") || STAGE_PCT_DEFAULT);
      if (ev.key === "ArrowLeft") {
        ev.preventDefault();
        applyStagePct(cur - 3, true);
      } else if (ev.key === "ArrowRight") {
        ev.preventDefault();
        applyStagePct(cur + 3, true);
      } else if (ev.key === "Home") {
        ev.preventDefault();
        applyStagePct(STAGE_PCT_MIN, true);
      } else if (ev.key === "End") {
        ev.preventDefault();
        applyStagePct(STAGE_PCT_MAX, true);
      } else if (ev.key === "0" || ev.key === "r" || ev.key === "R") {
        ev.preventDefault();
        applyStagePct(STAGE_PCT_DEFAULT, true);
      }
    });
  }

  // Avatar zoom & pan controls (delegated on #compHubStage so they survive replaceCanvasFresh).
  const stageEl = document.getElementById("compHubStage");
  const zoomRangeEl = document.getElementById("compHubZoomRange");
  zoomRangeEl?.addEventListener("input", () => {
    const view = adjustEmbeddedCompanionView({ zoom: zoomRangeEl.valueAsNumber });
    _syncHubZoomUi(view || { zoom: zoomRangeEl.valueAsNumber });
  });
  document.getElementById("compHubZoomOut")?.addEventListener("click", () => {
    _syncHubZoomUi(adjustEmbeddedCompanionView({ zoomDelta: -0.15 }));
  });
  document.getElementById("compHubZoomIn")?.addEventListener("click", () => {
    _syncHubZoomUi(adjustEmbeddedCompanionView({ zoomDelta: 0.15 }));
  });
  document.getElementById("compHubZoomReset")?.addEventListener("click", () => {
    _syncHubZoomUi(adjustEmbeddedCompanionView({ reset: true }));
  });

  if (stageEl) {
    let panDrag = null;
    let suppressClick = false;
    stageEl.addEventListener("wheel", (ev) => {
      if (stageEl.classList.contains("is-paused")) return;
      if (ev.target?.closest?.(".comp-hub-stage-tools, #compHubPaused")) return;
      ev.preventDefault();
      const delta = ev.deltaY < 0 ? 0.12 : -0.12;
      _syncHubZoomUi(adjustEmbeddedCompanionView({ zoomDelta: delta }));
    }, { passive: false });
    stageEl.addEventListener("auxclick", (ev) => {
      if (ev.button !== 1 || stageEl.classList.contains("is-paused")) return;
      if (ev.target?.closest?.(".comp-hub-stage-tools, #compHubNowPlaying, #compHubPaused")) return;
      ev.preventDefault();
      _syncHubZoomUi(adjustEmbeddedCompanionView({ reset: true }));
    });
    stageEl.addEventListener("pointerdown", (ev) => {
      if (ev.button !== 0 || !ev.isPrimary || stageEl.classList.contains("is-paused")) return;
      if (ev.target?.closest?.(".comp-hub-stage-tools, #compHubNowPlaying, #compHubPaused")) return;
      suppressClick = false;
      panDrag = {
        id: ev.pointerId,
        startX: ev.clientX,
        startY: ev.clientY,
        lastX: ev.clientX,
        lastY: ev.clientY,
        moved: false,
      };
      stageEl.setPointerCapture?.(ev.pointerId);
    });
    stageEl.addEventListener("pointermove", (ev) => {
      if (!panDrag || panDrag.id !== ev.pointerId) return;
      if (!panDrag.moved && Math.hypot(ev.clientX - panDrag.startX, ev.clientY - panDrag.startY) < 5) {
        return;
      }
      if (!panDrag.moved) {
        panDrag.moved = true;
        stageEl.classList.add("is-panning");
      }
      const dx = (ev.clientX - panDrag.lastX) / Math.max(1, stageEl.clientWidth);
      const dy = (ev.clientY - panDrag.lastY) / Math.max(1, stageEl.clientHeight);
      panDrag.lastX = ev.clientX;
      panDrag.lastY = ev.clientY;
      adjustEmbeddedCompanionView({ dx, dy });
    });
    const endPanDrag = (ev) => {
      if (!panDrag || (ev && panDrag.id !== ev.pointerId)) return;
      suppressClick = panDrag.moved;
      panDrag = null;
      stageEl.classList.remove("is-panning");
    };
    stageEl.addEventListener("pointerup", endPanDrag);
    stageEl.addEventListener("pointercancel", endPanDrag);
    stageEl.addEventListener("lostpointercapture", endPanDrag);
    stageEl.addEventListener("click", (ev) => {
      if (suppressClick) {
        suppressClick = false;
        return;
      }
      if (stageEl.classList.contains("is-paused")) return;
      if (ev.target?.id !== "companionHubCanvas") return;
      if (state.companion?.settings?.reactionsEnabled !== false) {
        triggerMascotReaction();
      }
    });
  }

  document.getElementById("compHubChatLog")?.addEventListener("click", (ev) => {
    const greetBtn = ev.target?.closest?.("[data-hub-greeting-chip]");
    if (greetBtn) {
      const idx = Number(greetBtn.dataset.hubGreetingChip || 0);
      const msgId = String(greetBtn.dataset.hubGreetingMsg || "");
      const snap = getAssistantChatSnapshot();
      const msg = (snap?.messages || []).find((m) => m.id === msgId);
      const chip = msg?.greetingChips?.[idx];
      if (chip) void executeGreetingChip(chip);
      return;
    }
    const moreBtn = ev.target?.closest?.("[data-hub-open-search]");
    if (moreBtn) {
      const q = String(moreBtn.dataset.hubOpenSearch || "").trim();
      if (q) {
        submitAssistantCommand({ text: "", intent: "open_search", args: { query: q }, source: "hub" });
      }
      return;
    }
    const btn = ev.target?.closest?.("[data-hub-candidate-index]");
    if (!btn) return;
    const idx = Number(btn.dataset.hubCandidateIndex || 0);
    if (!Number.isFinite(idx) || idx < 1) return;
    submitAssistantCommand({ text: `pon la ${idx}`, intent: "select_candidate", candidateIndex: idx, args:{ candidateUrl:btn.dataset.hubCandidateUrl }, source: "hub" });
  });

  document.getElementById("compHubChips")?.addEventListener("click", (ev) => {
    const btn = ev.target?.closest?.(".comp-hub-chip");
    if (!btn) return;
    const intent = btn.dataset.hubChipIntent || "";
    const text = btn.dataset.hubChipText || btn.textContent || "";
    submitAssistantCommand({ text, intent: intent || undefined, source: "hub_chip" });
  });

  document.getElementById("compHubForm")?.addEventListener("submit", (ev) => {
    ev.preventDefault();
    const input = document.getElementById("compHubInput");
    const text = String(input?.value || "").trim();
    if (!text) return;
    if (input) input.value = "";
    submitAssistantCommand({ text, source: "hub" });
  });

  document.getElementById("compHubVoiceBtn")?.addEventListener("click", async () => {
    if (_hubListening) {
      _hubRecognizer?.stop();
      return;
    }
    const mod = await _loadVoiceModule();
    if (!mod || typeof mod.createPushToTalkRecognizer !== "function") return;
    const btn = document.getElementById("compHubVoiceBtn");
    const input = document.getElementById("compHubInput");
    _hubListening = true;
    if (btn) {
      btn.classList.add("is-listening");
      btn.setAttribute("aria-pressed", "true");
      btn.innerHTML = UI_ICONS.micOff(15);
    }
    const ttsLang = state.companion?.settings?.assistant?.tts?.language || "es";
    const sttLang = mod.languageToBcp47 ? mod.languageToBcp47(ttsLang) : "es-ES";
    _hubRecognizer = mod.createPushToTalkRecognizer({
      lang: sttLang,
      onInterim(text) {
        if (input) input.value = text;
      },
      onFinal(text, alternatives) {
        if (input) input.value = "";
        submitAssistantCommand({ text, alternatives, source: "hub_voice" });
      },
      onEnd: () => _stopHubVoice(),
      onError: () => _stopHubVoice(),
    });
    if (!_hubRecognizer.start()) _stopHubVoice();
  });

  if (!_hubUnsub) {
    _hubUnsub = subscribeAssistantChat((nextSnap) => {
      if (state.view !== "companion") return;
      _updateHubChatDom(nextSnap);
    });
  }
  if (!_hubFloatingBound) {
    _hubFloatingBound = true;
    window.addEventListener("playzi-companion-floating-change", () => {
      if (state.view === "companion") _syncHubPopoutButtons();
    });
  }
  if (!_hubViewChangeBound) {
    _hubViewChangeBound = true;
    window.addEventListener("playzi-companion-view-change", (ev) => {
      if (state.view === "companion") {
        _syncHubZoomUi(ev?.detail || null);
        _hubMouthBubble?.reposition?.();
      }
    });
  }
  if (_hubMouthBubble) {
    _hubMouthBubble.destroy();
    _hubMouthBubble = null;
  }
  if (stageEl) {
    _hubMouthBubble = createMouthSpeechBubble(stageEl, {
      getAnchor: () => getActiveMascotMouthAnchor("companionHubCanvas"),
      safeTop: 58,
      onChipClick: (prompt) => submitAssistantCommand({ text: prompt, source: "hub_chip" }),
    });
  }
  if (!_hubBubbleBound) {
    _hubBubbleBound = true;
    window.addEventListener("playzi-companion-bubble", (ev) => {
      if (state.view !== "companion" || isFloatingCompanionActive()) return;
      const d = ev?.detail || {};
      _hubMouthBubble?.show(d.reply || "", {
        emoji: d.emoji || "",
        ok: d.ok !== false,
        speaking: Boolean(d.speaking),
        chips: Array.isArray(d.quickChips) ? d.quickChips : [],
      });
    });
  }

  syncCompanionEmbeddedRig();
  _syncHubZoomUi();
}
