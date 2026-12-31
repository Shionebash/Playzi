import { _getAudioEl, _itemToQueueEntry, _onTrackEnded, loadWebPlayerItem, openWatchQueue } from "../player/engine.js";
import { openEqualizerModal } from "../player/equalizer.js";
import { openCompanionFloating } from "../companion/mascot.js";
import { openSleepTimerModal } from "../player/sleep_timer.js";
import { $, IS_TAURI, state } from "../state.js";
import { setTheme, setView } from "../theme.js";
import { escapeHtml } from "../utils.js";
import { UI_ICONS } from "../icons.js";
import { openDiagnosticsModal } from "./diagnostics.js";
import { doSearch } from "./home.js";
import { attachModalA11y } from "./modals.js";
import { libmpvControl } from "../player/libmpv_bridge.js";

function _isMacPlatform() {
  const plat = String(navigator.userAgentData?.platform || navigator.platform || "").toLowerCase();
  return plat.includes("mac");
}

function openShortcutsModal() {
  const root = $("#modalRoot");
  if (!root) return;
  const mod = _isMacPlatform() ? "⌘" : "Ctrl";
  const rows = [
    [`${mod} + K`, "Paleta de comandos"],
    ["/", "Enfocar búsqueda"],
    ["Esc", "Limpiar o salir de búsqueda / cerrar modal / salir de PiP"],
    ["Espacio", "Reproducir o pausar (reproductor o mini-reproductor)"],
    ["← / →", "Retroceder o avanzar 10 segundos"],
    ["↑ / ↓", "Subir o bajar volumen (±5%)"],
    ["M", "Silenciar / activar sonido"],
    ["F", "Pantalla completa (video)"],
    ["T", "Modo teatro (video)"],
    ["C", "Mostrar / ocultar subtítulos (video)"],
    ["N / P", "Pista siguiente / anterior"],
    ["S / R", "Alternar aleatorio / repetir"],
  ];
  root.innerHTML = `
    <div class="modal-backdrop" id="shortcutsModalBackdrop">
      <div class="modal" role="dialog" aria-modal="true" aria-labelledby="shortcutsModalTitle">
        <div class="modal-header">
          <h2 id="shortcutsModalTitle">Atajos de teclado</h2>
          <button class="icon-btn" type="button" id="closeShortcutsModal" aria-label="Cerrar">${UI_ICONS.close(16)}</button>
        </div>
        <div class="modal-body">
          <div style="display:flex;flex-direction:column;gap:8px">
            ${rows.map(([key, desc]) => `
              <div style="display:flex;align-items:center;justify-content:space-between;gap:12px;padding:6px 0;border-bottom:1px solid var(--br)">
                <span style="font-size:13px;color:var(--tx)">${escapeHtml(desc)}</span>
                <kbd class="cmd-kbd">${escapeHtml(key)}</kbd>
              </div>
            `).join("")}
          </div>
        </div>
        <div class="modal-actions">
          <button class="btn btn-primary" type="button" id="okShortcutsModal">Entendido</button>
        </div>
      </div>
    </div>
  `;
  const backdrop = document.getElementById("shortcutsModalBackdrop");
  const ctrl = attachModalA11y(backdrop, () => {
    if (root.contains(backdrop)) root.innerHTML = "";
  });
  document.getElementById("closeShortcutsModal").onclick = () => ctrl.close();
  document.getElementById("okShortcutsModal").onclick = () => ctrl.close();
  backdrop.addEventListener("click", (ev) => { if (ev.target === backdrop) ctrl.close(); });
}

function _toggleCurrentPlayback() {
  if (state.player.libmpvActive) {
    void libmpvControl({ action: "togglePause" });
    return;
  }
  const audioVjs = state.player.audioVjs && !state.player.audioVjs.isDisposed() ? state.player.audioVjs : null;
  if (audioVjs) {
    audioVjs.paused() ? audioVjs.play().catch?.(() => {}) : audioVjs.pause();
    return;
  }
  if (Boolean(state.player.audioOnly)) {
    const audio = _getAudioEl();
    if (audio) { audio.paused ? audio.play().catch(() => {}) : audio.pause(); return; }
  }
  if (state.player.vjs && !state.player.vjs.isDisposed()) {
    state.player.vjs.paused() ? state.player.vjs.play().catch(() => {}) : state.player.vjs.pause();
    return;
  }
  const webVideo = document.getElementById?.("webPlayerVideo");
  if (webVideo) webVideo.paused ? webVideo.play?.().catch?.(() => {}) : webVideo.pause?.();
}

export function openCommandPalette({ onTogglePip, onToggleOffline } = {}) {
  const root = $("#modalRoot");
  if (!root) return;
  if (document.getElementById("cmdPaletteModal")) {
    root.innerHTML = "";
    return;
  }

  const staticItems = [
    { group: "Navegación", title: "Ir a Inicio", sub: "Vista principal", run: () => setView("home") },
    { group: "Navegación", title: "Ir a Para ti", sub: "Recomendaciones", run: () => setView("recom") },
    { group: "Navegación", title: "Ir a Música", sub: "YouTube Music", run: () => setView("music") },
    { group: "Navegación", title: "Ir a Biblioteca", sub: "Archivos descargados", run: () => setView("library") },
    { group: "Navegación", title: "Ir a Canales", sub: "Suscripciones", run: () => setView("channels") },
    { group: "Navegación", title: "Ir a Colecciones y Playlists", sub: "Listas guardadas", run: () => setView("collections") },
    { group: "Navegación", title: "Ir a Descargas", sub: "Gestor de descargas", run: () => setView("downloads") },
    { group: "Navegación", title: "Ir a Historial", sub: "Reproducciones recientes", run: () => setView("history") },
    { group: "Navegación", title: "Ir a Sesión compartida (Party)", sub: "Escuchar con amigos", run: () => setView("party") },
    { group: "Navegación", title: "Ir a Compañera", sub: "Escenario y chat del Asistente DJ", run: () => setView("companion") },
    { group: "Navegación", title: "Ir a Configuración", sub: "Ajustes, caché y SponsorBlock", run: () => setView("config") },
    ...(IS_TAURI ? [{ group: "Acciones", title: "Abrir tarjeta flotante + Chat", sub: "Compañera flotante con chat desplegado", run: () => openCompanionFloating({ openAssistant: true }) }] : []),
    { group: "Acciones", title: "Play / Pausa", sub: "Alternar reproducción actual", run: _toggleCurrentPlayback },
    {
      group: "Acciones",
      title: "Siguiente pista",
      sub: "Avanzar en la cola",
      run: () => {
        if (state.player.index < state.player.queue.length - 1) loadWebPlayerItem(state.player.index + 1);
        else _onTrackEnded();
      },
    },
    {
      group: "Acciones",
      title: "Abrir Ecualizador (10 bandas)",
      sub: "EQ, presets y crossfade",
      run: () => openEqualizerModal(),
    },
    {
      group: "Acciones",
      title: "Temporizador de apagado (Sleep Timer)",
      sub: "Pausar automáticamente",
      run: () => openSleepTimerModal(),
    },
    {
      group: "Acciones",
      title: state.player.pipMode ? "Salir de Ventana flotante (PiP)" : "Activar Ventana flotante (PiP)",
      sub: "Siempre visible (always-on-top)",
      run: () => { if (onTogglePip) onTogglePip(); },
    },
    {
      group: "Acciones",
      title: state.offlineMode ? "Desactivar Modo Offline" : "Activar Modo Offline",
      sub: "Solo contenido descargado",
      run: () => { if (onToggleOffline) onToggleOffline(); },
    },
    {
      group: "Ayuda",
      title: "Atajos de teclado",
      sub: "Lista de controles rápidos y navegación",
      run: () => openShortcutsModal(),
    },
    {
      group: "Ayuda",
      title: "Abrir Panel de diagnóstico",
      sub: "Sesión, carga, continuidad, recursos e informe depurado",
      run: () => openDiagnosticsModal(),
    },
    {
      group: "Acciones",
      title: `Cambiar a tema ${state.theme === "dark" ? "Claro" : "Oscuro"}`,
      sub: "Apariencia",
      run: () => setTheme(state.theme === "dark" ? "light" : "dark"),
    },
  ];

  const dynamicItems = () => {
    const out = [];
    for (const item of (state.library || []).slice(0, 60)) {
      out.push({
        group: "Biblioteca (Local)",
        title: item.title || item.filename || "Archivo local",
        sub: item.channel || item.format || "Local",
        run: () => openWatchQueue([_itemToQueueEntry({ ...item, url: item.mediaUrl || item.path, isLocal: true })], 0, "music"),
      });
    }
    for (const pl of (state.playlists || []).slice(0, 40)) {
      out.push({
        group: "Playlists",
        title: pl.name || "Playlist",
        sub: `${(pl.items || []).length} elementos`,
        run: () => {
          const entries = (pl.items || []).map(_itemToQueueEntry);
          if (entries.length) openWatchQueue(entries, 0, "music");
          else setView("collections");
        },
      });
    }
    for (const h of (state.history || []).slice(0, 30)) {
      out.push({
        group: "Historial",
        title: h.title || h.url || "Reciente",
        sub: h.channel || "",
        run: () => openWatchQueue([_itemToQueueEntry(h)], 0, "search"),
      });
    }
    return out;
  };

  const allItems = [...staticItems, ...dynamicItems()];
  let activeIdx = 0;
  let filtered = allItems.slice(0, 14);

  const prevFocus = document.activeElement instanceof HTMLElement ? document.activeElement : null;
  root.innerHTML = `
    <div class="modal-backdrop cmd-palette-backdrop" id="cmdPaletteModal">
      <div class="modal cmd-palette-box" role="dialog" aria-modal="true" aria-label="Paleta de comandos">
        <div class="cmd-palette-input-wrap">
          <span class="cmd-palette-ico" aria-hidden="true" style="opacity:.72;display:inline-flex">${UI_ICONS.search(16)}</span>
          <input id="cmdPaletteInput" class="cmd-palette-input" type="text" placeholder="Escribe un comando, canción, playlist o búsqueda..." autocomplete="off" role="combobox" aria-expanded="true" aria-controls="cmdPaletteList" aria-autocomplete="list">
          <kbd class="cmd-kbd">ESC</kbd>
        </div>
        <div id="cmdPaletteList" class="cmd-palette-list" role="listbox" aria-label="Comandos disponibles"></div>
      </div>
    </div>`;

  let closed = false;
  const onDocKeydown = (ev) => {
    if (ev.key === "Escape") {
      ev.preventDefault();
      ev.stopPropagation();
      close();
    }
  };
  const close = ({ restoreFocus = true } = {}) => {
    if (closed) return;
    closed = true;
    document.removeEventListener("keydown", onDocKeydown, true);
    root.innerHTML = "";
    if (restoreFocus && prevFocus && prevFocus.isConnected && typeof prevFocus.focus === "function") {
      try { prevFocus.focus({ preventScroll: true }); } catch (_) {}
    }
  };
  document.addEventListener("keydown", onDocKeydown, true);
  const input = $("#cmdPaletteInput");
  const listEl = $("#cmdPaletteList");

  const renderList = () => {
    const q = (input?.value || "").trim();
    const ql = q.toLowerCase();
    filtered = ql
      ? allItems.filter((it) => `${it.title} ${it.sub} ${it.group}`.toLowerCase().includes(ql)).slice(0, 14)
      : allItems.slice(0, 14);

    if (q) {
      filtered.push({
        group: "Buscar",
        title: `Buscar "${q}" en ${state.offlineMode ? "Biblioteca local" : "YouTube"}`,
        sub: "Pulsar Enter para buscar",
        run: () => {
          state.query = q;
          const searchEl = $("#searchInput");
          if (searchEl) searchEl.value = q;
          doSearch();
        },
      });
    }
    if (activeIdx >= filtered.length) activeIdx = 0;

    listEl.innerHTML = filtered.length
      ? filtered.map((it, idx) => `
          <button type="button" id="cmd-opt-${idx}" role="option" aria-selected="${idx === activeIdx ? "true" : "false"}" class="cmd-palette-item${idx === activeIdx ? " is-active" : ""}" data-cmd-idx="${idx}">
            <div style="min-width:0;flex:1">
              <div class="cmd-item-title">${escapeHtml(it.title)}</div>
              ${it.sub ? `<div class="cmd-item-sub">${escapeHtml(it.sub)}</div>` : ""}
            </div>
            <span class="cmd-item-group">${escapeHtml(it.group)}</span>
          </button>
        `).join("")
      : `<div class="lyrics-empty">Sin coincidencias</div>`;

    if (input) {
      if (filtered.length) input.setAttribute("aria-activedescendant", `cmd-opt-${activeIdx}`);
      else input.removeAttribute("aria-activedescendant");
    }
    const activeEl = listEl.querySelector(`#cmd-opt-${activeIdx}`);
    if (activeEl && typeof activeEl.scrollIntoView === "function") {
      activeEl.scrollIntoView({ block: "nearest" });
    }
  };

  const runSelected = (idx) => {
    const item = filtered[idx];
    if (!item) return;
    close({ restoreFocus: false });
    try { item.run(); } catch (_) {}
  };

  renderList();
  setTimeout(() => input?.focus(), 0);

  $("#cmdPaletteModal").onclick = (ev) => {
    if (ev.target.id === "cmdPaletteModal") close();
    const btn = ev.target.closest("[data-cmd-idx]");
    if (btn) runSelected(Number(btn.dataset.cmdIdx));
  };

  input.addEventListener("input", () => {
    activeIdx = 0;
    renderList();
  });

  input.addEventListener("keydown", (ev) => {
    if (ev.key === "Escape") {
      ev.preventDefault();
      close();
    } else if (ev.key === "ArrowDown") {
      ev.preventDefault();
      if (filtered.length) {
        activeIdx = (activeIdx + 1) % filtered.length;
        renderList();
      }
    } else if (ev.key === "ArrowUp") {
      ev.preventDefault();
      if (filtered.length) {
        activeIdx = (activeIdx - 1 + filtered.length) % filtered.length;
        renderList();
      }
    } else if (ev.key === "Enter") {
      ev.preventDefault();
      runSelected(activeIdx);
    }
  });
}
