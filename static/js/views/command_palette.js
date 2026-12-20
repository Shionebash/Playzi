import { _getAudioEl, _itemToQueueEntry, _onTrackEnded, loadWebPlayerItem, openWatchQueue } from "../player/engine.js";
import { openEqualizerModal } from "../player/equalizer.js";
import { openSleepTimerModal } from "../player/sleep_timer.js";
import { $, state } from "../state.js";
import { setTheme, setView } from "../theme.js";
import { escapeHtml } from "../utils.js";
import { openDiagnosticsModal } from "./diagnostics.js";
import { doSearch } from "./home.js";

function _toggleCurrentPlayback() {
  const useMusic = state.player.sourceContext === "music" || state.player.audioOnly;
  if (useMusic) {
    const audio = _getAudioEl();
    if (audio) { audio.paused ? audio.play().catch(() => {}) : audio.pause(); }
  } else if (state.player.vjs && !state.player.vjs.isDisposed()) {
    state.player.vjs.paused() ? state.player.vjs.play().catch(() => {}) : state.player.vjs.pause();
  }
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
    { group: "Navegación", title: "Ir a Configuración", sub: "Ajustes, caché y SponsorBlock", run: () => setView("config") },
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

  root.innerHTML = `
    <div class="modal-backdrop cmd-palette-backdrop" id="cmdPaletteModal">
      <div class="modal cmd-palette-box" role="dialog" aria-label="Paleta de comandos">
        <div class="cmd-palette-input-wrap">
          <span style="opacity:.6">⌘</span>
          <input id="cmdPaletteInput" class="cmd-palette-input" type="text" placeholder="Escribe un comando, canción, playlist o búsqueda..." autocomplete="off">
          <kbd class="cmd-kbd">ESC</kbd>
        </div>
        <div id="cmdPaletteList" class="cmd-palette-list"></div>
      </div>
    </div>`;

  const close = () => { root.innerHTML = ""; };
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
          <button type="button" class="cmd-palette-item${idx === activeIdx ? " is-active" : ""}" data-cmd-idx="${idx}">
            <div style="min-width:0;flex:1">
              <div class="cmd-item-title">${escapeHtml(it.title)}</div>
              ${it.sub ? `<div class="cmd-item-sub">${escapeHtml(it.sub)}</div>` : ""}
            </div>
            <span class="cmd-item-group">${escapeHtml(it.group)}</span>
          </button>
        `).join("")
      : `<div class="lyrics-empty">Sin coincidencias</div>`;
  };

  const runSelected = (idx) => {
    const item = filtered[idx];
    if (!item) return;
    close();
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
