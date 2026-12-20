import { api, startBackgroundTask } from "./api.js";
import {
  deletePairedDevice,
  initLocalServerBridge,
  onLocalServerClients,
  onLocalServerDevicesChanged,
  onLocalServerPairingRequested,
  onLocalServerStatus,
  onLocalServerTransferCompleted,
  pullTransferFromPeer,
  refreshLocalServerStatus,
  regenerateLocalServerPin,
  respondPairingRequest,
  revokePairedDevice,
  scanLocalServerPeers,
  setLocalServerStatusRefreshHook,
  updatePairedDeviceRole,
} from "./local_server.js";
import { openUniversalImportModal } from "./views/import_modal.js";
import { openDiagnosticsModal } from "./views/diagnostics.js";
import { syncToolbarUpdateButton, syncUpdateModal } from "./views/update_modal.js";
import { flushScrobbleQueueNow } from "./views/stats.js";
import {
  openConnectedAccountModal,
  refreshLists,
  refreshSection,
  refreshSummary,
  renderAuthStatus,
  startLoginFlow,
} from "./auth.js";
import {
  _onDiscordStateUpdate,
  _onPartyStateUpdate,
  _onSocialStateUpdate,
  _partyCanPlayPause,
  _partyCanSeek,
  _partyIsGuest,
  _refreshDiscordStatus,
  _socialSentJoinReqs,
  _syncDiscordMediaPresence,
  renderParty,
} from "./party.js";
import {
  _applySavedVolumeToMusic,
  _applySavedVolumeToVideo,
  _getSavedVolumeState,
  _saveVolumeState,
  _sliderToLinearVolume,
  notifyAudioStreamLenMismatch,
} from "./player/audio.js";
import {
  _currentPlaybackPosition,
  _getAudioEl,
  _itemToQueueEntry,
  _onTrackEnded,
  addToQueue,
  applyRustQueueSession,
  closeWebPlayer,
  cycleRepeat,
  directPlay,
  discardPersistedSession,
  handleTrayVisibilityChange,
  loadWebPlayerItem,
  notifyStreamLenMismatch,
  openDeepLinkMedia,
  openWatchQueue,
  playTarget,
  refreshNativePlayerStatus,
  resumePersistedSession,
  sendNativePlayerControl,
  toggleAudioOnlyMode,
  toggleAutoplay,
  toggleShuffle,
} from "./player/engine.js";
import { openPanel as openNativePanel } from "./player/native_controls.js";
import { openEqualizerModal } from "./player/equalizer.js";
import {
  applyCompanionState,
  handlePartyReaction,
  initCompanionBridge,
  sendPartyReaction,
  setMascotEnabled,
  toggleCompanionWindow,
  toggleMascotMinimized,
  triggerMascotReaction,
  updateMascotWidgets,
} from "./player/mascot.js";
import { openSleepTimerModal } from "./player/sleep_timer.js";
import { _maybePrefetchNextItem, _scheduleAddedQueuePrefetch, _setupHoverPrefetch } from "./player/prefetch.js";
import { _toggleWatchSidebarSection, _updateWatchMeta } from "./player/watch_ui.js";
import {
  $,
  $$,
  IS_TAURI,
  runtime,
  state,
} from "./state.js";
import {
  _syncAmbientState,
  applyShortsVisibility,
  setTheme,
  setView,
  toggleAmbientLight,
  toggleSidebar,
} from "./theme.js";
import {
  _isMixUrlOrItem,
  empty,
  escapeHtml,
  extractNormalizedPlaylistId,
  fallbackThumb,
  findVideo,
  isUrl,
  onMusicArtLoad,
  openExternalUrl,
  pickFolder,
  revealInFolder,
  thumbSrc,
  toast,
} from "./utils.js";
import {
  _refreshAfterFollowChange,
  openArtistView,
  openChannelView,
  renderChannels,
  syncChannelSubscriptions,
} from "./views/channels.js";
import { _expandRecomSection, doSearch, renderHome, renderSearch } from "./views/home.js";
import { openCommandPalette } from "./views/command_palette.js";
import {
  _renderPlaylistDetail,
  getFilteredLibraryItems,
  libraryCard,
  playlistThumbHtml,
  refreshLocalServerConfigPanel,
  refreshStorageStats,
  renderCollections,
  renderConfig,
  renderDownloads,
  renderHistory,
  renderLibrary,
  renderMusic,
  updateLibraryGrid,
} from "./views/library.js";
import {
  openAddSongToPlaylistModal,
  openAddToPlaylistModal,
  openDeleteLibraryModal,
  openDownloadModal,
  openImportPlaylistModal,
  openPlaylistDownloadModal,
} from "./views/modals.js";

const _playlistCoverFetched = new Set();

let _hadActiveDownloads = false;

export function syncOfflineModeUi() {
  const active = Boolean(state.offlineMode);
  const btn = $("#offlineToggleBtn");
  const banner = $("#offlineBanner");
  if (btn) {
    btn.classList.toggle("btn-player-ctrl-on", active);
    btn.setAttribute("aria-pressed", active ? "true" : "false");
    btn.textContent = active ? "Offline ✓" : "Offline";
  }
  if (banner) {
    banner.classList.toggle("hidden", !active);
  }
}

export function toggleOfflineMode(forceVal = null) {
  const next = forceVal === null ? !state.offlineMode : Boolean(forceVal);
  state.offlineMode = next;
  localStorage.setItem("playzi-offline-mode", next ? "1" : "0");
  syncOfflineModeUi();
  if (next) {
    setView("library");
    renderLibrary();
    toast(`Modo Offline activado (${state.library.length} archivos locales disponibles).`);
  } else {
    if (state.view === "library") renderLibrary();
    toast("Modo Offline desactivado.");
  }
}

export async function togglePipMode(forceVal = null) {
  const next = forceVal === null ? !state.player.pipMode : Boolean(forceVal);
  if (next && !state.player.current) {
    toast("Reproduce un video o canción primero para usar PiP.");
    return;
  }
  if (!next) {
    state.player.pipQueueOpen = false;
  }
  const useMusic = state.player.sourceContext === "music" || state.player.audioOnly;
  if (IS_TAURI && window.__TAURI__?.core?.invoke) {
    try {
      const res = await window.__TAURI__.core.invoke("set_pip_mode", {
        enabled: next,
        compactAudio: useMusic,
        showQueue: Boolean(next && state.player.pipQueueOpen),
      });
      state.player.pipMode = Boolean(res?.active);
      document.body.classList.toggle("pip-mode", state.player.pipMode);
      document.body.classList.toggle("pip-queue-open", state.player.pipMode && state.player.pipQueueOpen);
      document.querySelectorAll("[data-pip-toggle]").forEach((btn) => {
        btn.classList.toggle("btn-player-ctrl-on", state.player.pipMode);
        btn.setAttribute("aria-pressed", state.player.pipMode ? "true" : "false");
      });
      document.querySelectorAll("[data-pip-queue-toggle]").forEach((btn) => {
        btn.classList.toggle("btn-player-ctrl-on", state.player.pipMode && state.player.pipQueueOpen);
        btn.setAttribute("aria-pressed", state.player.pipMode && state.player.pipQueueOpen ? "true" : "false");
      });
      if (state.player.pipMode && state.view !== "watch" && state.player.current) {
        setView("watch");
      }
      _syncAmbientState();
      updateMascotWidgets();
    } catch (err) {
      toast(String(err || "No se pudo cambiar el modo PiP."));
    }
    return;
  }
  // Browser fallback using native HTML5 Picture-in-Picture for video
  const videoEl = document.getElementById("webPlayerVideo_html5_api") || document.getElementById("webPlayerVideo");
  if (videoEl && typeof videoEl.requestPictureInPicture === "function") {
    try {
      if (document.pictureInPictureElement) await document.exitPictureInPicture();
      else await videoEl.requestPictureInPicture();
    } catch (_) {}
  } else {
    toast("Ventana flotante disponible en la app de escritorio.");
  }
}

export function bindEvents() {
  syncOfflineModeUi();
  if ($("#cmdPaletteBtn")) {
    $("#cmdPaletteBtn").onclick = () => openCommandPalette({
      onTogglePip: () => togglePipMode(),
      onToggleOffline: () => toggleOfflineMode(),
    });
  }
  window.addEventListener("offline", () => {
    if (!state.offlineMode) {
      toast("Sin conexión a internet. Activando Modo Offline...");
      toggleOfflineMode(true);
    }
  });
  window.addEventListener("online", () => {
    if (state.offlineMode) {
      toast("Conexión restaurada. Puedes salir del Modo Offline cuando quieras.");
    }
  });
  window.addEventListener("playzi:history-updated", () => {
    if (state.view === "history") renderHistory();
    else if (state.view === "home") renderHome();
  });
  if ($("#offlineToggleBtn")) $("#offlineToggleBtn").onclick = () => toggleOfflineMode();
  if ($("#offlineExitBtn")) $("#offlineExitBtn").onclick = () => toggleOfflineMode(false);
  $$(".nav-item[data-view]").forEach((btn) => btn.addEventListener("click", () => setView(btn.dataset.view)));
  $("#sidebarToggle").onclick = () => toggleSidebar();
  $("#themeBtn").onclick = () => setTheme(state.theme === "dark" ? "light" : "dark");
  $("#searchInput").addEventListener("input", (ev) => {
    state.query = ev.target.value;
    clearTimeout(bindEvents.searchTimer);
    bindEvents.searchTimer = setTimeout(doSearch, 450);
  });
  $("#searchInput").addEventListener("keydown", (ev) => {
    if (ev.key === "Enter") {
      clearTimeout(bindEvents.searchTimer);
      doSearch();
    }
  });
  $("#clearSearch").onclick = () => {
    $("#searchInput").value = "";
    state.query = "";
    state.results = [];
    renderSearch();
  };
  $("#directPlay").onclick = () => directPlay();

  document.body.addEventListener("submit", async (ev) => {
    ev.preventDefault();
    if (ev.target.id === "channelForm") {
      const form = new FormData(ev.target);
      try {
        toast("Agregando canal...");
        await api.post("/api/channels", { url: form.get("url"), name: form.get("name") });
        await refreshLists();
        setView("channels");
        toast("Canal agregado. Ve a Para ti o Canales para ver videos recientes.");
      } catch (err) {
        toast(err.message);
      }
    }
    if (ev.target.id === "playlistForm") {
      ev.preventDefault();
      const form = new FormData(ev.target);
      try {
        await api.post("/api/playlists", { name: form.get("name") });
        ev.target.reset();
        const data = await api.get("/api/playlists");
        state.playlists = data.items || [];
        renderCollections();
      } catch (err) {
        toast(err.message);
      }
    }
    if (ev.target.id === "collectionForm") {
      const form = new FormData(ev.target);
      try {
        await api.post("/api/collections", { name: form.get("name") });
        ev.target.reset();
        await refreshSection("collections", "/api/collections");
      } catch (err) {
        toast(err.message);
      }
    }
    if (ev.target.id === "configForm") {
      const form = new FormData(ev.target);
      const rawPrefetchCount = String(form.get("queuePrefetchCount") ?? "").trim();
      const rawPrefetchDelay = String(form.get("queuePrefetchDelaySecs") ?? "").trim();
      const parsedPrefetchCount = rawPrefetchCount === "" ? 1 : Number(rawPrefetchCount);
      const parsedPrefetchDelay = rawPrefetchDelay === "" ? 30 : Number(rawPrefetchDelay);
      const prevHwAccel = state.config?.hardwareAcceleration !== false;
      const submittedConfig = {
        mediaRoot: form.get("mediaRoot"),
        videoDownloadDir: String(form.get("videoDownloadDir") ?? "").trim(),
        audioDownloadDir: String(form.get("audioDownloadDir") ?? "").trim(),
        downloadOrganizeByFolder: form.get("downloadOrganizeByFolder") === "on",
        defaultPlayer: form.get("defaultPlayer"),
        mpvPath: form.get("mpvPath"),
        vlcPath: form.get("vlcPath"),
        ffmpegPath: form.get("ffmpegPath"),
        audioFormat: form.get("audioFormat"),
        playbackQuality: form.get("playbackQuality"),
        queuePrefetchCount: Number.isFinite(parsedPrefetchCount) ? Math.max(0, Math.min(10, Math.trunc(parsedPrefetchCount))) : 1,
        queuePrefetchDelaySecs: Number.isFinite(parsedPrefetchDelay) ? Math.max(0, Math.min(600, Math.trunc(parsedPrefetchDelay))) : 30,
        volumeNormalization: form.get("volumeNormalization") === "on",
        searchLimit: Number(form.get("searchLimit") || 12),
        cookiesBrowser: form.get("cookiesBrowser") || "",
        cookiesFile: form.get("cookiesFile") || "",
        showShorts: form.get("showShorts") === "on",
        discordEnabled: form.get("discordEnabled") === "on",
        discordShowMedia: form.get("discordShowMedia") === "on",
        discordShowParty: form.get("discordShowParty") === "on",
        crossfadeSecs: Math.max(0, Math.min(12, Math.trunc(Number(form.get("crossfadeSecs") || 0)))),
        sponsorblockEnabled: form.get("sponsorblockEnabled") === "on",
        sponsorblockCategories: form.getAll("sbCat").map((v) => String(v)),
        minimizeToTray: form.get("minimizeToTray") === "on",
        trayWebviewMode: String(form.get("trayWebviewMode") || "suspend"),
        autoAudioOnlyInTray: form.get("autoAudioOnlyInTray") === "on",
        performanceProfile: String(form.get("performanceProfile") || "balanced"),
        globalShortcutsEnabled: form.get("globalShortcutsEnabled") === "on",
        hardwareAcceleration: form.get("hardwareAcceleration") === "on",
        ambientLightEnabled: form.get("ambientLightEnabled") === "on",
        dynamicAmbientLight: form.get("dynamicAmbientLight") === "on",
        uiAnimationsEnabled: form.get("uiAnimationsEnabled") === "on",
        dynamicAlbumTheme: form.get("dynamicAlbumTheme") === "on",
        mascotEnabled: Boolean(document.getElementById("mascotActiveToggle")?.checked ?? (state.config?.mascotEnabled !== false)),
        localServerEnabled: form.get("localServerEnabled") === "on",
        localServerPort: Math.max(1024, Math.min(65535, Math.trunc(Number(form.get("localServerPort") || 38421)))),
        localServerLanEnabled: form.get("localServerLanEnabled") === "on",
        localServerDiscoveryEnabled: form.get("localServerDiscoveryEnabled") === "on",
        scrobblingEnabled: form.get("scrobblingEnabled") === "on",
        listenbrainzToken: String(form.get("listenbrainzToken") || "").trim(),
        lastfmApiKey: String(form.get("lastfmApiKey") || "").trim(),
        lastfmApiSecret: String(form.get("lastfmApiSecret") || "").trim(),
        lastfmSessionKey: String(form.get("lastfmSessionKey") || "").trim(),
        offlineCacheMaxMb: Math.max(256, Math.min(102400, Math.trunc(Number(form.get("offlineCacheMaxMb") || 2048)))),
      };
      try {
        const savedConfig = await api.post("/api/config", submittedConfig);
        state.config = { ...submittedConfig, ...savedConfig, playbackQuality: savedConfig.playbackQuality || submittedConfig.playbackQuality };
        if (typeof state.config.ambientLightEnabled === "boolean") {
          state.player.ambientLight = state.config.ambientLightEnabled;
          localStorage.setItem("playzi-ambient-light", state.player.ambientLight ? "1" : "0");
        }
        if (typeof state.config.mascotEnabled === "boolean") {
          setMascotEnabled(state.config.mascotEnabled, { persist: false });
        }
        applyShortsVisibility();
        _syncAmbientState();
        _applySavedVolumeToMusic();
        if (state.player.vjs && !state.player.vjs.isDisposed()) {
          _applySavedVolumeToVideo(state.player.vjs);
        }
        _scheduleAddedQueuePrefetch();
        if (state.player.current) {
          _maybePrefetchNextItem(_currentPlaybackPosition().currentTime);
        }
        if (IS_TAURI) {
          await refreshNativePlayerStatus();
          _refreshDiscordStatus().catch(() => {});
          _syncDiscordMediaPresence(true);
          await refreshLocalServerStatus();
        }
        const nextHwAccel = state.config?.hardwareAcceleration !== false;
        toast(prevHwAccel !== nextHwAccel
          ? "Configuración guardada. Reinicia Playzi para aplicar el cambio de GPU."
          : "Configuración guardada");
        renderConfig();
      } catch (err) {
        toast(err.message);
      }
    }
  });

  _setupHoverPrefetch();
  const _syncSegmentedGroup = (selectEl) => {
    if (!selectEl) return;
    const key = selectEl.id || selectEl.name;
    if (!key) return;
    const esc = globalThis.CSS?.escape ? CSS.escape(key) : key;
    document.querySelectorAll(`[data-seg-for="${esc}"]`).forEach((btn) => {
      const active = String(btn.dataset.segValue) === String(selectEl.value);
      btn.classList.toggle("is-active", active);
      btn.setAttribute("aria-pressed", active ? "true" : "false");
    });
  };
  document.body.addEventListener("change", async (ev) => {
    if (ev.target?.id === "mascotActiveToggle") {
      const enabled = Boolean(ev.target.checked);
      setMascotEnabled(enabled);
      const profileSel = document.querySelector('#configForm select[name="performanceProfile"]');
      if (profileSel && profileSel.value !== "custom") {
        profileSel.value = "custom";
        _syncSegmentedGroup(profileSel);
      }
      toast(enabled ? "Compañera activada" : "Compañera oculta");
      return;
    }
    if (
      ev.target?.id === "companionReducedMotionToggle"
      || ev.target?.id === "companionReactionsToggle"
      || ev.target?.id === "companionMaxFpsSelect"
      || ev.target?.id === "companionCooldownSelect"
    ) {
      try {
        const res = await api.post("/api/companion/settings", {
          reducedMotion: Boolean(document.getElementById("companionReducedMotionToggle")?.checked),
          reactionsEnabled: Boolean(document.getElementById("companionReactionsToggle")?.checked),
          maxFps: Number(document.getElementById("companionMaxFpsSelect")?.value || 0),
          reactionCooldownMs: Number(document.getElementById("companionCooldownSelect")?.value || 1500),
        });
        applyCompanionState(res);
        toast("Ajustes de Compañera actualizados");
      } catch (err) {
        toast(err?.message || "No se pudo guardar los ajustes de Compañera", "err");
      }
      return;
    }
    if (ev.target?.id === "companionPackImportInput") {
      const file = ev.target.files?.[0];
      ev.target.value = "";
      if (!file) return;
      try {
        const buf = new Uint8Array(await file.arrayBuffer());
        let binary = "";
        for (let i = 0; i < buf.length; i += 0x8000) {
          binary += String.fromCharCode(...buf.subarray(i, i + 0x8000));
        }
        const zipBase64 = btoa(binary);
        const res = await api.post("/api/companion/packs/import", { zipBase64, activate: true });
        if (res?.state) applyCompanionState(res.state);
        toast(`Paquete "${res?.pack?.name || "personalizado"}" instalado`);
        if (state.view === "config") renderConfig();
      } catch (err) {
        toast(err?.message || "Paquete inválido o no permitido", "err");
      }
      return;
    }
    if (ev.target?.matches?.('#configForm select[name="performanceProfile"]')) {
      const formEl = ev.target.closest("#configForm");
      const presets = {
        lite: { ambientLightEnabled: false, dynamicAmbientLight: false, uiAnimationsEnabled: false, dynamicAlbumTheme: false, mascot: false },
        balanced: { ambientLightEnabled: true, dynamicAmbientLight: false, uiAnimationsEnabled: true, dynamicAlbumTheme: true, mascot: true },
        quality: { ambientLightEnabled: true, dynamicAmbientLight: true, uiAnimationsEnabled: true, dynamicAlbumTheme: true, mascot: true },
      };
      const preset = presets[ev.target.value];
      if (preset && formEl) {
        const setCb = (name, val) => {
          const el = formEl.querySelector(`input[name="${name}"]`);
          if (el) el.checked = val;
        };
        setCb("ambientLightEnabled", preset.ambientLightEnabled);
        setCb("dynamicAmbientLight", preset.dynamicAmbientLight);
        setCb("uiAnimationsEnabled", preset.uiAnimationsEnabled);
        setCb("dynamicAlbumTheme", preset.dynamicAlbumTheme);
        const mascotCb = document.getElementById("mascotActiveToggle");
        if (mascotCb) mascotCb.checked = preset.mascot;
      }
      return;
    }
    if (ev.target?.matches?.('#configForm input[data-visual-toggle="1"]')) {
      const profileSel = ev.target.closest("#configForm")?.querySelector('select[name="performanceProfile"]');
      if (profileSel && profileSel.value !== "custom") {
        profileSel.value = "custom";
        _syncSegmentedGroup(profileSel);
      }
    }
  });
  document.body.addEventListener("click", async (ev) => {
    const configTabBtn = ev.target.closest("[data-config-tab]");
    if (configTabBtn) {
      const tab = configTabBtn.dataset.configTab;
      if (tab) {
        state.configTab = tab;
        const layout = configTabBtn.closest(".config-layout") || document;
        layout.querySelectorAll(".config-tab-btn").forEach((b) => {
          const active = b.dataset.configTab === tab;
          b.classList.toggle("is-active", active);
          b.setAttribute("aria-selected", active ? "true" : "false");
        });
        layout.querySelectorAll(".config-tab-panel").forEach((p) => {
          p.classList.toggle("is-active", p.dataset.configPanel === tab);
        });
      }
      return;
    }
    const segBtn = ev.target.closest("[data-seg-for]");
    if (segBtn) {
      const forId = segBtn.dataset.segFor;
      const sel = document.getElementById(forId)
        || document.querySelector(`#configForm select[name="${forId}"]`);
      if (sel && sel.value !== segBtn.dataset.segValue) {
        sel.value = segBtn.dataset.segValue;
        _syncSegmentedGroup(sel);
        sel.dispatchEvent(new Event("change", { bubbles: true }));
      } else if (sel) {
        _syncSegmentedGroup(sel);
      }
      return;
    }
    const companionToggleBtn = ev.target.closest("[data-companion-toggle]");
    if (companionToggleBtn) {
      toggleCompanionWindow();
      return;
    }
    const compSelectBtn = ev.target.closest("[data-companion-select]");
    if (compSelectBtn) {
      try {
        const res = await api.post("/api/companion/settings", { activePackId: compSelectBtn.dataset.companionSelect });
        applyCompanionState(res);
        toast("Apariencia actualizada");
        if (state.view === "config") renderConfig();
      } catch (err) {
        toast(err?.message || "No se pudo cambiar la apariencia", "err");
      }
      return;
    }
    const compRestoreBtn = ev.target.closest("[data-companion-restore]");
    if (compRestoreBtn) {
      try {
        const res = await api.post("/api/companion/packs/restore-default", {});
        applyCompanionState(res);
        toast("Apariencia predeterminada restaurada");
        if (state.view === "config") renderConfig();
      } catch (err) {
        toast(err?.message || "No se pudo restaurar la apariencia", "err");
      }
      return;
    }
    const compDeleteBtn = ev.target.closest("[data-companion-delete]");
    if (compDeleteBtn) {
      try {
        const id = compDeleteBtn.dataset.companionDelete;
        const res = await api.delete(`/api/companion/packs/${encodeURIComponent(id)}`);
        if (res?.state) applyCompanionState(res.state);
        toast("Paquete eliminado");
        if (state.view === "config") renderConfig();
      } catch (err) {
        toast(err?.message || "No se pudo eliminar el paquete", "err");
      }
      return;
    }
    const compExportBtn = ev.target.closest("[data-companion-export]");
    if (compExportBtn) {
      try {
        const packId = compExportBtn.dataset.companionExport || "default";
        const res = await api.post("/api/companion/packs/export", { packId });
        if (res?.zipBase64) {
          const bin = atob(res.zipBase64);
          const bytes = new Uint8Array(bin.length);
          for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
          const blob = new Blob([bytes], { type: "application/zip" });
          const url = URL.createObjectURL(blob);
          const a = document.createElement("a");
          a.href = url;
          a.download = res.fileName || `${packId}.playzi-companion.zip`;
          document.body.appendChild(a);
          a.click();
          a.remove();
          setTimeout(() => URL.revokeObjectURL(url), 1000);
          toast(`Paquete exportado: ${a.download}`);
        }
      } catch (err) {
        toast(err?.message || "No se pudo exportar el paquete", "err");
      }
      return;
    }
    const copyTextBtn = ev.target.closest("[data-copy-text]");
    if (copyTextBtn) {
      const txt = copyTextBtn.getAttribute("data-copy-text") || "";
      if (txt) {
        navigator.clipboard?.writeText(txt).then(
          () => toast("URL copiada al portapapeles"),
          () => toast("No se pudo copiar al portapapeles", "err"),
        );
      }
      return;
    }
    if (ev.target.closest("[data-local-server-regen-pin]")) {
      await regenerateLocalServerPin();
      return;
    }
    const pairRespBtn = ev.target.closest("[data-connect-pair-respond]");
    if (pairRespBtn) {
      const reqId = pairRespBtn.getAttribute("data-connect-pair-respond") || "";
      const accept = pairRespBtn.getAttribute("data-accept") === "1";
      const roleSel = document.querySelector(`[data-connect-pair-role-select="${reqId}"]`);
      const role = roleSel ? String(roleSel.value || "controller") : "controller";
      await respondPairingRequest(reqId, accept, role);
      return;
    }
    const devRevokeBtn = ev.target.closest("[data-connect-device-revoke]");
    if (devRevokeBtn) {
      await revokePairedDevice(devRevokeBtn.getAttribute("data-connect-device-revoke") || "");
      return;
    }
    const devDelBtn = ev.target.closest("[data-connect-device-delete]");
    if (devDelBtn) {
      await deletePairedDevice(devDelBtn.getAttribute("data-connect-device-delete") || "");
      return;
    }
    if (ev.target.closest("[data-connect-discovery-scan]")) {
      await scanLocalServerPeers();
      return;
    }
    const fillPeerBtn = ev.target.closest("[data-connect-fill-peer]");
    if (fillPeerBtn) {
      const urlInput = document.getElementById("connectTransferPeerUrl");
      if (urlInput) urlInput.value = fillPeerBtn.getAttribute("data-connect-fill-peer") || "";
      return;
    }
    if (ev.target.closest("[data-connect-transfer-pull]")) {
      const urlInput = document.getElementById("connectTransferPeerUrl");
      const tokInput = document.getElementById("connectTransferToken");
      await pullTransferFromPeer(urlInput?.value || "", tokInput?.value || "");
      return;
    }
    const partyReactBtn = ev.target.closest("[data-party-reaction]");
    if (partyReactBtn) {
      sendPartyReaction(
        partyReactBtn.dataset.partyReaction || "🔥",
        partyReactBtn.dataset.partyMood || "party",
      );
      return;
    }
    const mascotMinBtn = ev.target.closest("[data-mascot-minimize]");
    if (mascotMinBtn) {
      toggleMascotMinimized();
      return;
    }
    const mascotReact = ev.target.closest("[data-mascot-react]");
    if (mascotReact) {
      triggerMascotReaction();
      return;
    }
    const musicFilter = ev.target.closest("[data-music-filter]");
    if (musicFilter) {
      state.musicSearchFilter = musicFilter.dataset.musicFilter;
      await doSearch();
      return;
    }
    if (ev.target.closest("#authStatus")) {
      if (state.musicAuthState === "ok") {
        openConnectedAccountModal();
        return;
      }
      startLoginFlow();
      return;
    }
    if (ev.target.closest("[data-music-login]")) {
      if (state.musicAuthState === "ok") {
        setView("music");
        return;
      }
      startLoginFlow();
      return;
    }
    const searchScope = ev.target.closest("[data-search-scope]");
    if (searchScope) {
      state.searchScope = searchScope.dataset.searchScope;
      state.musicSearchFilter = "";
      await doSearch();
      return;
    }
    const openArtist = ev.target.closest("[data-open-artist]");
    if (openArtist) {
      await openArtistView(openArtist.dataset.openArtist, openArtist.dataset.openArtistName);
      return;
    }
    const artistPlay = ev.target.closest("[data-artist-play]");
    if (artistPlay) {
      const songs = state.artistView?.data?.songs || [];
      const idx = Number(artistPlay.dataset.artistPlay) || 0;
      if (songs.length) await openWatchQueue(songs.map(_itemToQueueEntry), idx, "music");
      return;
    }
    const albumPlay = ev.target.closest("[data-album-play]");
    if (albumPlay) {
      toast("Cargando álbum...");
      try {
        const data = await api.post("/api/music/playlist-songs", { url: albumPlay.dataset.albumPlay });
        if (!data.items?.length) {
          toast("No se encontraron canciones en este álbum");
          return;
        }
        await openWatchQueue(data.items.map(_itemToQueueEntry), 0, "music");
      } catch (err) {
        toast(err.message);
      }
      return;
    }
    if (ev.target.closest("[data-open-import-playlist]")) {
      openImportPlaylistModal();
      return;
    }
    if (ev.target.closest("[data-open-universal-import]")) {
      openUniversalImportModal((plId) => {
        renderCollections();
        if (plId) _renderPlaylistDetail(plId);
      });
      return;
    }
    if (ev.target.closest("[data-scrobble-flush]")) {
      await flushScrobbleQueueNow();
      return;
    }
    const toggleOffline = ev.target.closest("[data-toggle-playlist-offline]");
    if (toggleOffline) {
      const plId = toggleOffline.dataset.togglePlaylistOffline;
      const nextEnabled = toggleOffline.dataset.offlineEnabled !== "1";
      try {
        const res = await api.post(`/api/playlists/${encodeURIComponent(plId)}/offline-sync`, {
          enabled: nextEnabled,
        });
        const idx = state.playlists.findIndex((p) => p.id === plId);
        if (idx >= 0 && res.playlist) state.playlists[idx] = res.playlist;
        _renderPlaylistDetail(plId);
        if (nextEnabled) {
          if (res.sync?.budgetExceeded) {
            toast(`Límite de Auto-Cache Offline alcanzado (${res.sync.usedMb}/${res.sync.maxMb} MB)`);
          } else {
            toast(`Auto-Cache Offline activado (${res.sync?.queued || 0} descargas en cola)`);
          }
        } else {
          toast("Auto-Cache Offline desactivado");
        }
      } catch (err) {
        toast(err.message || "Error al actualizar Auto-Cache Offline");
      }
      return;
    }
    const importResult = ev.target.closest("[data-import-result-playlist]");
    if (importResult) {
      openImportPlaylistModal(importResult.dataset.importResultPlaylist);
      return;
    }
    if (ev.target.closest("#refreshMusicLibrary")) {
      try {
        await startBackgroundTask(await api.post("/api/music/library/refresh"), "Sincronizando biblioteca de YouTube Music...");
      } catch (err) { toast(err.message); }
      return;
    }
    const dl = ev.target.closest("[data-download]");
    if (dl) {
      const item = findVideo(dl.dataset.id);
      if (item) openDownloadModal(item, dl.dataset.download);
    }
    const play = ev.target.closest("[data-play-default]");
    if (play) {
      const item = findVideo(play.dataset.id);
      if (item) await openWatchQueue([_itemToQueueEntry(item)], 0, state.view);
    }
    const addToQueueBtn = ev.target.closest("[data-add-to-queue]");
    if (addToQueueBtn) {
      const item = findVideo(addToQueueBtn.dataset.id);
      if (item) addToQueue(item);
    }
    const local = ev.target.closest("[data-local-play-default]");
    if (local) {
      const libId = local.dataset.libraryId || "";
      const path = local.dataset.path || "";
      const item = state.library.find((it) => (libId && it.id === libId) || (path && it.path === path));
      if (item?.fileExists === false) {
        toast("El archivo no existe en el disco.");
        return;
      }
      const isAudio = item ? (item.kind === "audio" || ["MP3", "OPUS", "M4A"].includes(String(item.format || "").toUpperCase())) : false;
      await playTarget(
        item?.path || path,
        null,
        item?.title || path,
        item?.thumbnail || "",
        item?.channel || "",
        { audioOnly: isAudio },
      );
      return;
    }

    const deleteLibBtn = ev.target.closest("[data-delete-library]");
    if (deleteLibBtn) {
      const libId = deleteLibBtn.dataset.deleteLibrary;
      const item = state.library.find((it) => it.id === libId);
      if (item) {
        openDeleteLibraryModal(item, () => {
          if (state.view === "library") renderLibrary();
          else if (state.view === "music") renderMusic();
          else if (state.view === "collections") renderCollections();
        });
      }
      return;
    }

    if (ev.target.closest("[data-prune-missing-library]")) {
      try {
        const res = await api.post("/api/library/prune-missing");
        await refreshSummary();
        renderLibrary();
        toast(`Se limpiaron ${Number(res?.removed || 0)} entradas sin archivo.`);
      } catch (err) {
        toast(err.message);
      }
      return;
    }

    const revealBtn = ev.target.closest("[data-reveal-path]");
    if (revealBtn && !revealBtn.disabled) {
      await revealInFolder(revealBtn.dataset.revealPath);
      return;
    }

    const libFilterBtn = ev.target.closest("[data-library-filter]");
    if (libFilterBtn) {
      runtime._libraryFilter = libFilterBtn.dataset.libraryFilter || "all";
      runtime._libraryLimit = 100;
      renderLibrary();
      return;
    }

    if (ev.target.closest("[data-open-download-folders]")) {
      state.configTab = "playback";
      setView("config");
      setTimeout(() => {
        document.getElementById("configDownloadsFoldersPanel")?.scrollIntoView({ behavior: "smooth", block: "center" });
      }, 60);
      return;
    }

    const pickFolderBtn = ev.target.closest("[data-pick-folder]");
    if (pickFolderBtn) {
      const key = pickFolderBtn.dataset.pickFolder;
      const inputId = key === "audioDownloadDir" ? "configAudioDownloadDir" : "configVideoDownloadDir";
      const input = document.getElementById(inputId);
      const selected = await pickFolder(
        input?.value || state.config?.[key] || state.config?.mediaRoot || "",
        key === "audioDownloadDir" ? "Carpeta de música y audio" : "Carpeta de vídeos",
      );
      if (selected && input) {
        input.value = selected;
        try {
          const saved = await api.post("/api/config", { [key]: selected });
          state.config = { ...(state.config || {}), ...saved };
          toast("Carpeta actualizada");
        } catch (err) {
          toast(err.message);
        }
      }
      return;
    }

    const revealCfgFolderBtn = ev.target.closest("[data-reveal-folder]");
    if (revealCfgFolderBtn) {
      const key = revealCfgFolderBtn.dataset.revealFolder;
      const inputId = key === "audioDownloadDir" ? "configAudioDownloadDir" : "configVideoDownloadDir";
      const input = document.getElementById(inputId);
      const targetPath = (input?.value || state.config?.[key] || state.config?.mediaRoot || "").trim();
      await revealInFolder(targetPath);
      return;
    }

    const resetFolderBtn = ev.target.closest("[data-reset-folder]");
    if (resetFolderBtn) {
      const key = resetFolderBtn.dataset.resetFolder;
      try {
        const saved = await api.post("/api/config", { [key]: "" });
        state.config = { ...(state.config || {}), ...saved };
        renderConfig();
        toast("Carpeta restablecida a predeterminada");
      } catch (err) {
        toast(err.message);
      }
      return;
    }

    const urlPlay = ev.target.closest("[data-url-play]");
    if (urlPlay && state.query.trim()) {
      await directPlay();
    }

    const urlDownload = ev.target.closest("[data-url-download]");
    if (urlDownload && state.query.trim()) {
      const rawUrl = state.query.trim();
      const pid = extractNormalizedPlaylistId(rawUrl);
      const isPlaylistUrl = Boolean(pid) && (!rawUrl.includes("watch?v=") || pid.startsWith("RD"));
      if (isPlaylistUrl) {
        openPlaylistDownloadModal({
          url: rawUrl,
          title: "",
          isMix: _isMixUrlOrItem(rawUrl),
          defaultKind: urlDownload.dataset.urlDownload,
        });
      } else {
        openDownloadModal({ url: rawUrl, title: rawUrl, channel: "YouTube" }, urlDownload.dataset.urlDownload);
      }
    }
    const dlPlaylistId = ev.target.closest("[data-download-playlist-id]");
    if (dlPlaylistId) {
      ev.stopPropagation();
      const pl = state.playlists.find((p) => p.id === dlPlaylistId.dataset.downloadPlaylistId);
      if (!pl) return;
      if (!pl.items?.length) { toast("Playlist vacía"); return; }
      openPlaylistDownloadModal({
        playlistId: pl.id,
        title: pl.name,
        isMix: false,
        itemCount: pl.items.length,
        defaultKind: "audio",
      });
      return;
    }
    const dlPlaylistUrl = ev.target.closest("[data-download-playlist-url]");
    if (dlPlaylistUrl) {
      ev.stopPropagation();
      const targetUrl = dlPlaylistUrl.dataset.downloadPlaylistUrl || "";
      if (!targetUrl) return;
      openPlaylistDownloadModal({
        url: targetUrl,
        title: dlPlaylistUrl.dataset.downloadPlaylistTitle || "",
        isMix: dlPlaylistUrl.dataset.downloadPlaylistMix === "1" || _isMixUrlOrItem(targetUrl),
        itemCount: dlPlaylistUrl.dataset.downloadPlaylistCount || "",
        defaultKind: "audio",
      });
      return;
    }
    const refreshChannel = ev.target.closest("[data-refresh-channel]");
    if (refreshChannel) {
      try {
        toast("Actualizando canal...");
        await startBackgroundTask(await api.post(`/api/channels/${refreshChannel.dataset.refreshChannel}/refresh`), "Actualizando canal en segundo plano...");
      } catch (err) {
        toast(err.message);
      }
    }
    if (ev.target.closest("#syncSubscriptionsBtn")) {
      await syncChannelSubscriptions({ silent: false });
    }
    if (ev.target.closest("#refreshAllChannels")) {
      try {
        toast("Actualizando canales...");
        await startBackgroundTask(await api.post("/api/channels/refresh"), "Actualizando canales en segundo plano...");
      } catch (err) {
        toast(err.message);
      }
    }
    const deleteChannel = ev.target.closest("[data-delete-channel]");
    if (deleteChannel) {
      if (!confirm("¿Eliminar este canal?")) return;
      try {
        await api.delete(`/api/channels/${deleteChannel.dataset.deleteChannel}`);
        await refreshSection("channels", "/api/channels");
        renderChannels();
      } catch (err) {
        toast(err.message);
      }
    }
    const viewGo = ev.target.closest("[data-view-go]");
    if (viewGo) setView(viewGo.dataset.viewGo);

    if (ev.target.closest("#refreshMusicRecom")) {
      try {
        toast("Obteniendo recomendaciones de YT Music...");
        await startBackgroundTask(await api.post("/api/music/recommendations/refresh"), "Actualizando YT Music en segundo plano...");
      } catch (err) {
        toast(err.message);
      }
    }
    if (ev.target.closest("#refreshMusicPlaylists")) {
      try {
        toast("Obteniendo playlists de YT Music...");
        await startBackgroundTask(await api.post("/api/music/playlists/refresh"), "Actualizando playlists en segundo plano...");
      } catch (err) {
        toast(err.message);
      }
    }
    const musicPlaylist = ev.target.closest("[data-music-playlist]");
    if (musicPlaylist && !ev.target.closest("[data-download-playlist-url]")) {
      const url = musicPlaylist.dataset.musicPlaylist;
      toast("Cargando canciones...");
      try {
        const data = await api.post("/api/player/playlist", { url, quality: state.config?.playbackQuality || "best" });
        if (data.requiresLogin || !(data.items?.length)) {
          toast(data.error || "No se encontraron canciones en la playlist");
          return;
        }
        await openWatchQueue(data.items, 0, "music", url);
      } catch (err) {
        toast(err.message);
      }
    }
    const toolbarRefreshBtn = ev.target.closest("#toolbarRefreshFeedBtn");
    if (toolbarRefreshBtn) {
      if (toolbarRefreshBtn.classList.contains("is-refreshing")) return;
      toolbarRefreshBtn.classList.add("is-refreshing");
      toolbarRefreshBtn.disabled = true;
      try {
        if (state.view === "channels") {
          toast("Actualizando canales...");
          await startBackgroundTask(await api.post("/api/channels/refresh"), "Actualizando canales en segundo plano...");
        } else if (state.view === "music") {
          toast("Obteniendo recomendaciones de YT Music...");
          await startBackgroundTask(await api.post("/api/music/recommendations/refresh"), "Actualizando YT Music en segundo plano...");
        } else {
          toast("Actualizando recomendaciones de YouTube y YT Music...");
          const [ytRes, ytmRes] = await Promise.allSettled([
            api.post("/api/recommendations/refresh"),
            api.post("/api/music/recommendations/refresh"),
          ]);
          const taskRes = ytRes.status === "fulfilled"
            ? ytRes.value
            : (ytmRes.status === "fulfilled" ? ytmRes.value : null);
          if (taskRes) {
            await startBackgroundTask(taskRes, "Actualizando recomendaciones en segundo plano...");
          } else if (ytRes.status === "rejected") {
            throw ytRes.reason;
          }
        }
      } catch (err) {
        toast(err.message);
      } finally {
        toolbarRefreshBtn.classList.remove("is-refreshing");
        toolbarRefreshBtn.disabled = false;
      }
      return;
    }
    if (ev.target.closest("#refreshRecom")) {
      try {
        toast("Actualizando recomendaciones de YouTube y YT Music...");
        const [ytRes, ytmRes] = await Promise.allSettled([
          api.post("/api/recommendations/refresh"),
          api.post("/api/music/recommendations/refresh"),
        ]);
        const taskRes = ytRes.status === "fulfilled"
          ? ytRes.value
          : (ytmRes.status === "fulfilled" ? ytmRes.value : null);
        if (taskRes) {
          await startBackgroundTask(taskRes, "Actualizando recomendaciones en segundo plano...");
        } else if (ytRes.status === "rejected") {
          throw ytRes.reason;
        }
      } catch (err) {
        toast(err.message);
      }
    }
    const addChannel = ev.target.closest("[data-add-channel]");
    if (addChannel) {
      try {
        toast("Agregando canal...");
        await api.post("/api/channels", {
          url: addChannel.dataset.addChannel,
          name: addChannel.dataset.addChannelName,
        });
        await refreshLists();
        toast(`Canal agregado: ${addChannel.dataset.addChannelName}`);
        _refreshAfterFollowChange();
      } catch (err) {
        toast(err.message);
      }
      return;
    }
    const unfollowChannel = ev.target.closest("[data-unfollow-channel]");
    if (unfollowChannel) {
      try {
        await api.delete(`/api/channels/${unfollowChannel.dataset.unfollowChannel}`);
        await refreshLists();
        toast("Dejaste de seguir el canal");
        _refreshAfterFollowChange();
      } catch (err) {
        toast(err.message);
      }
      return;
    }
    const resumeSessionBtn = ev.target.closest("[data-home-resume-session]");
    if (resumeSessionBtn) {
      resumeSessionBtn.disabled = true;
      await resumePersistedSession();
      return;
    }
    const discardSessionBtn = ev.target.closest("[data-home-discard-session]");
    if (discardSessionBtn) {
      await discardPersistedSession();
      renderHome();
      toast("Sesión guardada descartada");
      return;
    }
    const homeExpand = ev.target.closest("[data-home-expand]");
    if (homeExpand) {
      const key = homeExpand.dataset.homeExpand;
      state.homeExpanded[key] = !state.homeExpanded[key];
      renderHome();
      return;
    }
    const recomExpand = ev.target.closest("[data-recom-expand]");
    if (recomExpand) {
      _expandRecomSection(recomExpand.dataset.recomExpand);
      return;
    }
    const watchChannel = ev.target.closest("[data-watch-channel]");
    if (watchChannel) {
      openChannelView(watchChannel.dataset.watchChannel, watchChannel.dataset.watchChannelName);
      return;
    }
    const viewChannel = ev.target.closest("[data-view-channel]");
    if (viewChannel) {
      const channel = state.channels.find((c) => c.id === viewChannel.dataset.viewChannel);
      if (channel) openChannelView(channel.url, channel.name);
      return;
    }
    const cancelBatch = ev.target.closest("[data-cancel-batch]");
    if (cancelBatch) {
      ev.preventDefault();
      ev.stopPropagation();
      try {
        await api.post(`/api/downloads/batch/${cancelBatch.dataset.cancelBatch}/cancel`);
        toast("Lote cancelado");
        await refreshSummary();
      } catch (err) {
        toast(err.message);
      }
      return;
    }
    if (ev.target.closest("[data-clear-downloads]")) {
      try {
        await api.post("/api/downloads/clear");
        await refreshSummary();
      } catch (err) {
        toast(err.message);
      }
      return;
    }
    const retryDownload = ev.target.closest("[data-retry-download]");
    if (retryDownload) {
      try {
        await api.post(`/api/downloads/${retryDownload.dataset.retryDownload}/retry`);
        toast("Reintentando descarga...");
        await refreshSummary();
      } catch (err) {
        toast(err.message);
      }
      return;
    }
    const cancelDownload = ev.target.closest("[data-cancel-download]");
    if (cancelDownload) {
      try {
        await api.post(`/api/downloads/${cancelDownload.dataset.cancelDownload}/cancel`);
        await refreshSummary();
      } catch (err) {
        toast(err.message);
      }
    }
    const deleteDownload = ev.target.closest("[data-delete-download]");
    if (deleteDownload) {
      try {
        await api.delete(`/api/downloads/${deleteDownload.dataset.deleteDownload}`);
        await refreshSummary();
      } catch (err) {
        toast(err.message);
      }
    }
    const deleteCollection = ev.target.closest("[data-delete-collection]");
    if (deleteCollection) {
      ev.stopPropagation();
      if (!confirm("¿Eliminar esta colección?")) return;
      try {
        await api.delete(`/api/collections/${deleteCollection.dataset.deleteCollection}`);
        await refreshSection("collections", "/api/collections");
      } catch (err) {
        toast(err.message);
      }
    }
    const playCollectionBtn = ev.target.closest("[data-play-collection]");
    if (playCollectionBtn) {
      const name = playCollectionBtn.dataset.playCollection;
      const items = state.library.filter((item) => item.collection === name);
      if (!items.length) { toast("Colección vacía"); return; }
      await openWatchQueue(
        items.map((item) => ({
          ..._itemToQueueEntry(item),
          url: item.mediaUrl || item.url || item.path,
          source: "local",
        })),
        0,
        "collections",
      );
      return;
    }
    const collection = ev.target.closest("[data-collection]");
    if (collection) {
      const name = collection.dataset.collection;
      const items = state.library.filter((item) => item.collection === name);
      $("#view-collections").innerHTML = `
        <div class="section-hdr">
          <span class="section-title">Colección: ${escapeHtml(name)}</span>
          <div style="display:flex;gap:8px;align-items:center">
            ${items.length ? `<button class="btn btn-primary" type="button" data-play-collection="${escapeHtml(name)}">▶ Reproducir todo</button>` : ""}
            <button class="btn btn-ghost" type="button" data-action="render-collections">Volver</button>
          </div>
        </div>
        ${items.length ? `<div class="grid">${items.map(libraryCard).join("")}</div>` : empty("Colección vacía", "Descarga archivos usando esta colección.")}
      `;
    }

    // Playlist handlers
    const addToPlaylist = ev.target.closest("[data-add-to-playlist]");
    if (addToPlaylist) {
      const d = addToPlaylist.dataset;
      openAddToPlaylistModal(d.addToPlaylist, {
        title: d.playlistTitle || "",
        thumbnail: d.playlistThumb || "",
        channel: d.playlistChannel || "",
        durationText: d.playlistDuration || "",
      });
    }
    const deletePlaylist = ev.target.closest("[data-delete-playlist]");
    if (deletePlaylist) {
      ev.stopPropagation();
      if (!confirm("¿Eliminar esta playlist?")) return;
      try {
        await api.delete(`/api/playlists/${deletePlaylist.dataset.deletePlaylist}`);
        const data = await api.get("/api/playlists");
        state.playlists = data.items || [];
        renderCollections();
      } catch (err) {
        toast(err.message);
      }
    }
    const renamePl = ev.target.closest("[data-rename-playlist]");
    if (renamePl) {
      const plId = renamePl.dataset.renamePlaylist;
      const pl = state.playlists.find((p) => p.id === plId);
      if (!pl) return;
      const newName = prompt("Nuevo nombre para la playlist:", pl.name);
      if (!newName?.trim() || newName.trim() === pl.name) return;
      try {
        await api.patch(`/api/playlists/${plId}`, { name: newName.trim() });
        pl.name = newName.trim();
        await refreshSection("playlists", "/api/playlists");
        _renderPlaylistDetail(plId);
        toast("Playlist renombrada");
      } catch (err) { toast(err.message); }
      return;
    }
    const addSongBtn = ev.target.closest("[data-add-song-to-playlist]");
    if (addSongBtn) {
      openAddSongToPlaylistModal(addSongBtn.dataset.addSongToPlaylist);
      return;
    }
    const syncPlaylist = ev.target.closest("[data-sync-playlist]");
    if (syncPlaylist) {
      const syncPlId = syncPlaylist.dataset.syncPlaylist;
      try {
        toast("Sincronizando playlist...");
        await api.post(`/api/playlists/${syncPlId}/sync`);
        await refreshSection("playlists", "/api/playlists");
        _renderPlaylistDetail(syncPlId);
        toast("Playlist sincronizada");
      } catch (err) {
        toast(err.message);
      }
      return;
    }
    const playlistCard = ev.target.closest("[data-playlist-id]");
    if (playlistCard
      && !ev.target.closest("[data-delete-playlist]")
      && !ev.target.closest("[data-download-playlist-id]")
      && !ev.target.closest("[data-sync-playlist]")) {
      _renderPlaylistDetail(playlistCard.dataset.playlistId);
    }
    const playPlaylistBtn = ev.target.closest("[data-play-playlist-id]");
    if (playPlaylistBtn) {
      const plId = playPlaylistBtn.dataset.playPlaylistId;
      const pl = state.playlists.find((p) => p.id === plId);
      if (!pl?.items?.length) { toast("Playlist vacía"); return; }
      await openWatchQueue(pl.items.map(_itemToQueueEntry), 0, "search");
    }
    const removeFromPlaylist = ev.target.closest("[data-remove-from-playlist]");
    if (removeFromPlaylist) {
      const plId = removeFromPlaylist.dataset.removeFromPlaylist;
      const itemUrl = removeFromPlaylist.dataset.removeItemUrl;
      try {
        // optimistic update
        const pl = state.playlists.find((p) => p.id === plId);
        if (pl) pl.items = pl.items.filter((i) => i.url !== itemUrl);
        _renderPlaylistDetail(plId);
        await api.post(`/api/playlists/${plId}/items/remove`, { url: itemUrl });
        await refreshSection("playlists", "/api/playlists");
        _renderPlaylistDetail(plId);
      } catch (err) { toast(err.message); }
    }

    // Watch view controls
    const watchSecToggle = ev.target.closest("[data-watch-section-toggle]");
    if (watchSecToggle) {
      _toggleWatchSidebarSection(watchSecToggle.dataset.watchSectionToggle);
      return;
    }
    const partyRemoveBtn = ev.target.closest("[data-party-remove-idx]");
    if (partyRemoveBtn) {
      ev.stopPropagation();
      const idx = Number(partyRemoveBtn.dataset.partyRemoveIdx);
      try {
        const snap = await api.post("/api/party/queue/remove", { index: idx });
        _onPartyStateUpdate(snap);
      } catch (err) { toast(err.message); }
      return;
    }
    const queueItem = ev.target.closest("[data-queue-idx]");
    if (queueItem) {
      if (state.party?.active && state.party.role === "guest") {
        toast("Solo el host puede cambiar la pista actual");
        return;
      }
      const idx = Number(queueItem.dataset.queueIdx);
      await loadWebPlayerItem(idx);
    }
    const relatedQueue = ev.target.closest("[data-related-queue-url]");
    if (relatedQueue) {
      ev.stopPropagation();
      const url = relatedQueue.dataset.relatedQueueUrl;
      const ctx = state.player.sourceContext || "search";
      const allItems = ctx === "music"
        ? state.musicRecommendations
        : [...state.recommendations, ...state.feed, ...state.results];
      const found = allItems.find((i) => String(i.url || i.feedId || "") === url);
      addToQueue(found || { url, title: url });
      return;
    }
    const relatedItem = ev.target.closest("[data-related-url]");
    if (relatedItem) {
      const url = relatedItem.dataset.relatedUrl;
      const ctx = state.player.sourceContext || "search";
      const allItems = ctx === "music"
        ? state.musicRecommendations
        : [...state.recommendations, ...state.feed, ...state.results];
      const found = allItems.find((i) => String(i.url || i.feedId || "") === url);
      await openWatchQueue([_itemToQueueEntry(found || { url, title: url })], 0, ctx);
    }
    const watchDownload = ev.target.closest("[data-watch-download]");
    if (watchDownload && state.player.current) {
      openDownloadModal(state.player.current, watchDownload.dataset.watchDownload);
    }
    if (ev.target.closest("#watchBack")) {
      await closeWebPlayer();
    }
    if (ev.target.closest("#watchPrev") && !_partyIsGuest() && state.player.index > 0) {
      await loadWebPlayerItem(state.player.index - 1);
    }
    if (ev.target.closest("#watchNext") && !_partyIsGuest() && state.player.index < state.player.queue.length - 1) {
      await loadWebPlayerItem(state.player.index + 1);
    }
    if (ev.target.closest("#ctrlShuffle") && !_partyIsGuest()) { toggleShuffle(); }
    if (ev.target.closest("#ctrlRepeat") && !_partyIsGuest()) { cycleRepeat(); }
    if (ev.target.closest("#ctrlAutoplay") && !_partyIsGuest()) { toggleAutoplay(); }
    if (ev.target.closest("#playerExternal") && state.player.current?.url) {
      const cur = state.player.current;
      try { state.player.vjs?.pause(); } catch (_) {}
      try { state.player.audioVjs?.pause(); } catch (_) {}
      try { _getAudioEl()?.pause(); } catch (_) {}
      await playTarget(cur.url, state.config?.defaultPlayer || "mpv", cur.title, cur.thumbnail, cur.channel);
    }
    const nativeCtrlBtn = ev.target.closest("[data-native-ctrl]");
    if (nativeCtrlBtn) {
      const action = nativeCtrlBtn.dataset.nativeCtrl;
      if (action === "toggle") await sendNativePlayerControl({ action: "togglePause" });
      else if (action === "seek-back") await sendNativePlayerControl({ action: "seek", seconds: -10, relative: true });
      else if (action === "seek-fwd") await sendNativePlayerControl({ action: "seek", seconds: 10, relative: true });
      else if (action === "mute") await sendNativePlayerControl({ action: "setMute", muted: !state.player.native?.muted });
      else if (action === "stop") await sendNativePlayerControl({ action: "stop" });
    }
    if (ev.target.closest("#toggleAmbientLight")) {
      toggleAmbientLight();
    }
    if (ev.target.closest("#toggleAudioOnly")) {
      await toggleAudioOnlyMode();
      if (state.player.pipMode) {
        await togglePipMode(true);
      }
    }
    if (ev.target.closest("[data-pip-queue-toggle]")) {
      if (!state.player.pipMode) return;
      state.player.pipQueueOpen = !state.player.pipQueueOpen;
      await togglePipMode(true);
      return;
    }
    if (ev.target.closest("[data-pip-toggle]")) {
      await togglePipMode();
      return;
    }
    if (ev.target.closest("[data-eq-open]")) {
      if (state.player.nativeGeneration && state.player.engineCapabilities?.perDeviceEq && state.view === "watch") {
        openNativePanel().catch(err => toast(err.message));
        return;
      }
      openEqualizerModal();
      return;
    }
    if (ev.target.closest("[data-diagnostics-open]")) {
      openDiagnosticsModal();
      return;
    }
    const lyricSeekBtn = ev.target.closest("[data-lyric-seek]");
    if (lyricSeekBtn) {
      if (!_partyCanSeek()) return;
      const targetSec = Number(lyricSeekBtn.dataset.lyricSeek);
      if (Number.isFinite(targetSec)) {
        const useMusic = state.player.sourceContext === "music" || state.player.audioOnly;
        if (useMusic) {
          const audio = _getAudioEl();
          if (audio) audio.currentTime = targetSec;
          else if (state.player.audioVjs && !state.player.audioVjs.isDisposed()) state.player.audioVjs.currentTime(targetSec);
        } else if (state.player.vjs && !state.player.vjs.isDisposed()) {
          state.player.vjs.currentTime(targetSec);
        }
      }
      return;
    }
    if (ev.target.closest("[data-sleep-timer-open]")) {
      openSleepTimerModal();
      return;
    }
    const playOfflineAll = ev.target.closest("[data-play-offline-all]");
    if (playOfflineAll) {
      const playable = getFilteredLibraryItems().filter((it) => it.fileExists !== false);
      if (!playable.length) {
        toast("No hay archivos disponibles para reproducir.");
        return;
      }
      const entries = playable.map((item) => ({
        url: item.mediaUrl || item.path,
        title: item.title || item.filename || "Archivo local",
        channel: item.channel || "Local",
        thumbnail: item.thumbnail || "",
        durationText: item.durationText || "",
        isLocal: true,
      }));
      await openWatchQueue(entries, 0, "music");
      return;
    }
    const externalUrlBtn = ev.target.closest("[data-external-url]");
    if (externalUrlBtn) {
      await openExternalUrl(externalUrlBtn.dataset.externalUrl);
      return;
    }
    if (ev.target.closest("[data-storage-refresh]")) {
      await refreshStorageStats();
      return;
    }
    const clearStorageBtn = ev.target.closest("[data-storage-clear]");
    if (clearStorageBtn) {
      const target = clearStorageBtn.dataset.storageClear;
      try {
        clearStorageBtn.disabled = true;
        const res = await api.post("/api/storage/clear", { target });
        state.storageStats = res.stats || state.storageStats;
        renderConfig();
        toast(`Limpieza completada (${res.removedFiles || 0} archivos eliminados).`);
      } catch (err) {
        toast(err.message);
        clearStorageBtn.disabled = false;
      }
      return;
    }
    const historyPlay = ev.target.closest("[data-history-play]");
    if (historyPlay) {
      const target = historyPlay.dataset.historyPlay || "";
      const histId = historyPlay.dataset.historyId || "";
      const hItem = (histId ? state.history.find((h) => h.id === histId) : null)
        || state.history.find((h) => h.url === target || h.target === target || h.id === target);
      const title = historyPlay.dataset.historyTitle || hItem?.title || target;
      const isAudioHistory = hItem?.source === "music"
        || hItem?.kind === "audio"
        || hItem?.player === "web-audio"
        || hItem?.player === "native-audio"
        || /music\.youtube\.com/i.test(target);
      if (isUrl(target)) {
        await openWatchQueue([{
          url: target,
          title,
          thumbnail: hItem?.thumbnail || "",
          channel: hItem?.channel || "",
          durationText: hItem?.durationText || "",
        }], 0, isAudioHistory ? "music" : "search");
      } else {
        await playTarget(target, null, title, hItem?.thumbnail, hItem?.channel);
      }
      return;
    }
    const historyDownload = ev.target.closest("[data-download-history]");
    if (historyDownload) {
      const item = state.history.find((h) => h.id === historyDownload.dataset.historyId);
      if (item) openDownloadModal(item, historyDownload.dataset.downloadHistory);
      return;
    }
    const historyPlaylist = ev.target.closest("[data-add-history-playlist]");
    if (historyPlaylist) {
      const item = state.history.find((h) => h.id === historyPlaylist.dataset.addHistoryPlaylist);
      if (item) openAddToPlaylistModal(item.url, item);
      return;
    }
    const deleteHistory = ev.target.closest("[data-delete-history]");
    if (deleteHistory) {
      try {
        await api.delete(`/api/history/${deleteHistory.dataset.deleteHistory}`);
        state.history = state.history.filter((h) => h.id !== deleteHistory.dataset.deleteHistory);
        renderHistory();
      } catch (err) { toast(err.message); }
    }
  });

  // Global Ctrl+K Command Palette & watch view shortcuts
  document.addEventListener("keydown", async (ev) => {
    if ((ev.ctrlKey || ev.metaKey) && ev.key.toLowerCase() === "k") {
      ev.preventDefault();
      openCommandPalette({
        onTogglePip: () => togglePipMode(),
        onToggleOffline: () => toggleOfflineMode(),
      });
      return;
    }
    if (ev.key === "Escape" && state.player.pipMode) {
      await togglePipMode(false);
      return;
    }
    if (state.view !== "watch") return;
    if (ev.target.matches("input, textarea, select")) return;
    const audio = state.player.sourceContext === "music" || state.player.audioOnly ? _getAudioEl() : null;
    const vjs = state.player.vjs;
    if (ev.code === "Space") {
      ev.preventDefault();
      if (!_partyCanPlayPause()) return;
      if (audio) { audio.paused ? audio.play().catch(() => {}) : audio.pause(); }
      else if (vjs) { vjs.paused() ? vjs.play().catch(() => {}) : vjs.pause(); }
    } else if (ev.code === "ArrowLeft") {
      ev.preventDefault();
      if (!_partyCanSeek()) return;
      if (audio) audio.currentTime = Math.max(0, audio.currentTime - 10);
      else if (vjs) vjs.currentTime(Math.max(0, vjs.currentTime() - 10));
    } else if (ev.code === "ArrowRight") {
      ev.preventDefault();
      if (!_partyCanSeek()) return;
      if (audio) audio.currentTime = Math.min(audio.duration || Infinity, audio.currentTime + 10);
      else if (vjs) vjs.currentTime(Math.min(vjs.duration() || Infinity, vjs.currentTime() + 10));
    } else if (ev.code === "KeyN") {
      if (_partyIsGuest()) return;
      if (state.player.index < state.player.queue.length - 1) await loadWebPlayerItem(state.player.index + 1);
      else _onTrackEnded();
    } else if (ev.code === "KeyP") {
      if (_partyIsGuest()) return;
      if (state.player.index > 0) await loadWebPlayerItem(state.player.index - 1);
    } else if (ev.code === "KeyS") {
      if (_partyIsGuest()) return;
      toggleShuffle();
    } else if (ev.code === "KeyR") {
      if (_partyIsGuest()) return;
      cycleRepeat();
    }
  });
}

// ── Poll ──────────────────────────────────────────────────────────────────────

let _pollTimer = null;

export function scheduleNextPoll() {
  if (IS_TAURI) return;
  clearTimeout(_pollTimer);
  if (document.hidden) return;
  const hasActive = state.downloads.some((d) => !["done", "error", "cancelled"].includes(d.status));
  _hadActiveDownloads = _hadActiveDownloads || hasActive;
  _pollTimer = setTimeout(async () => {
    if (document.hidden) return;
    try {
      await refreshSummary();
      const stillActive = state.downloads.some((d) => !["done", "error", "cancelled"].includes(d.status));
      const syncRunning = Boolean(state.syncStatus?.running);
      const syncSuccess = state.syncStatus?.lastSuccess || "";
      const syncFinished = !syncRunning && syncSuccess && syncSuccess !== runtime._lastSeenSyncSuccess;
      if ((_hadActiveDownloads && !stillActive) || syncFinished) {
        _hadActiveDownloads = stillActive;
        runtime._lastSeenSyncSuccess = syncSuccess;
        await refreshLists();
      }
    } catch (_) { /* ignore */ }
    scheduleNextPoll();
  }, hasActive ? 2500 : 12000);
}

document.addEventListener("visibilitychange", () => {
  if (document.hidden) {
    clearTimeout(_pollTimer);
    _pollTimer = null;
  } else {
    refreshSummary().catch(() => {});
    scheduleNextPoll();
  }
});

export async function bindTauriEvents() {
  if (!IS_TAURI || !window.__TAURI__?.event?.listen) return;
  const { listen } = window.__TAURI__.event;
  await listen("playzi://stream-len-mismatch", (event) => {
    const vid = String(event?.payload?.vid || "");
    if (!vid) return;
    notifyStreamLenMismatch(vid);
    if (state.player.sourceContext === "music" || state.player.audioOnly) {
      notifyAudioStreamLenMismatch(vid);
    }
  });
  await listen("tray-visibility-changed", async (event) => {
    const { hidden, generation } = event?.payload || {};
    state.trayHidden = Boolean(hidden);
    handleTrayVisibilityChange(state.trayHidden);
    _syncAmbientState();
    updateMascotWidgets();
    if (hidden && Number.isInteger(generation) && !state.player.current &&
        !state.player.loading && !state.player.pipMode && !state.party?.active) {
      await window.__TAURI__.core.invoke("hibernate_idle_window", { generation }).catch(() => {});
    }
  });
  await listen("queue-session-state", (event) => {
    const snap = event?.payload;
    if (!snap || typeof snap !== "object") return;
    if (snap.current && (snap.current.url !== state.player.current?.url || snap.index !== state.player.index)) {
      applyRustQueueSession(snap);
    }
  });
  await listen("tray-media-action", async (event) => {
    const action = String(event?.payload?.action || "");
    const useMusic = state.player.sourceContext === "music" || state.player.audioOnly;
    const audio = useMusic ? _getAudioEl() : null;
    const vjs = state.player.vjs;
    if (action === "toggle") {
      if (!_partyCanPlayPause()) return;
      if (audio) { audio.paused ? audio.play().catch(() => {}) : audio.pause(); }
      else if (vjs && !vjs.isDisposed()) { vjs.paused() ? vjs.play().catch(() => {}) : vjs.pause(); }
    } else if (action === "next") {
      if (_partyIsGuest()) return;
      if (state.player.index < state.player.queue.length - 1) await loadWebPlayerItem(state.player.index + 1);
      else await _onTrackEnded();
    } else if (action === "prev") {
      if (_partyIsGuest()) return;
      if (state.player.index > 0) await loadWebPlayerItem(state.player.index - 1);
    }
  });
  await listen("download-progress", (event) => {
    const ev = event.payload || {};
    const job = state.downloads.find((d) => d.id === ev.jobId);
    if (job) {
      job.status = ev.status ?? job.status;
      job.progress = ev.progress ?? job.progress;
      job.speed = ev.speed ?? job.speed;
      job.eta = ev.eta ?? job.eta;
      job.error = ev.error ?? job.error;
      if (ev.path) job.path = ev.path;
      job.updatedAt = ev.updatedAt ?? job.updatedAt;
    }
    if (state.view === "downloads") renderDownloads();
    $("#downloadBadge").textContent = state.downloads.filter((d) => !["done", "error", "cancelled"].includes(d.status)).length || "";
    if (ev.status === "done") {
      refreshLists().catch(() => {});
    }
  });
  await listen("sync-status", (event) => {
    const ev = event.payload || {};
    state.syncStatus = { ...(state.syncStatus || {}), ...ev };
    if (!ev.running && ev.lastSuccess && ev.lastSuccess !== runtime._lastSeenSyncSuccess) {
      runtime._lastSeenSyncSuccess = ev.lastSuccess;
      refreshLists().catch(() => {});
    }
  });
  await listen("auth-status", (event) => {
    const ev = event.payload || {};
    const wasOk = state.musicAuthState === "ok";
    if (ev.authState) state.musicAuthState = ev.authState;
    if (ev.accountName !== undefined) state.musicAccountName = ev.accountName;
    renderAuthStatus();
    if (ev.authState === "ok" && !wasOk) {
      toast(ev.accountName ? `Conectado como ${ev.accountName}` : "Sesión iniciada.");
    }
    refreshLists().catch(() => {});
  });
  await listen("update-status", (event) => {
    const prevStatus = state.updateStatus?.status || "";
    const ev = event.payload || {};
    state.updateStatus = ev;
    if (state.view === "config") renderConfig();
    syncToolbarUpdateButton(ev);
    syncUpdateModal(ev, prevStatus);
    if (ev.status === "up-to-date" && ev.manual && prevStatus === "checking") {
      toast(`Playzi ya está actualizado (v${ev.currentVersion}).`);
    } else if (ev.status === "error" && ev.manual && prevStatus === "checking") {
      toast(`Error al buscar actualizaciones: ${ev.error || "desconocido"}`);
    }
  });
  await listen("player-state", (event) => {
    const ev = event.payload || {};
    if (ev.state) {
      state.player.native = ev.state;
      if (state.view === "watch") _updateWatchMeta();
    }
  });
  await listen("party-state", (event) => {
    if (event.payload) _onPartyStateUpdate(event.payload);
  });
  await listen("party-notice", (event) => {
    const msg = event.payload?.message;
    if (msg) toast(msg);
  });
  await listen("party-reaction", (event) => {
    const ev = event.payload || {};
    handlePartyReaction(ev);
    if (ev.emoji && ev.fromName) {
      toast(`${ev.emoji} ${ev.fromName} reaccionó en la Party`);
    }
  });
  initCompanionBridge(async (action) => {
    if (action === "toggle") {
      if (state.player.native?.active) {
        await sendNativePlayerControl({ action: "togglePause" });
      } else if (state.player.sourceContext === "music" || state.player.audioOnly) {
        const a = document.querySelector("#view-watch audio");
        if (a) a.paused ? a.play().catch(() => {}) : a.pause();
      } else if (state.player.vjs && !state.player.vjs.isDisposed()) {
        state.player.vjs.paused() ? state.player.vjs.play() : state.player.vjs.pause();
      }
    } else if (action === "next") {
      if (_partyIsGuest()) return;
      if (state.player.index < state.player.queue.length - 1) await loadWebPlayerItem(state.player.index + 1);
      else await _onTrackEnded();
    } else if (action === "prev") {
      if (_partyIsGuest()) return;
      if (state.player.index > 0) await loadWebPlayerItem(state.player.index - 1);
    }
  });
  await listen("social-state", (event) => {
    if (event.payload) _onSocialStateUpdate(event.payload);
  });
  await listen("social-notice", (event) => {
    const msg = event.payload?.message;
    if (msg) toast(msg);
  });
  await listen("social-join-approved", (event) => {
    const ev = event.payload || {};
    if (ev.roomCode && ev.hostUserId) {
      _socialSentJoinReqs.delete(`${String(ev.roomCode).toUpperCase()}:${String(ev.hostUserId).toUpperCase()}`);
      if (state.view === "party") renderParty();
    }
  });
  await listen("discord-state", (event) => {
    if (event.payload) _onDiscordStateUpdate(event.payload);
  });
  await listen("discord-notice", (event) => {
    const msg = event.payload?.message;
    if (msg) toast(msg);
  });
  await listen("playzi-deeplink", (event) => {
    if (event.payload) {
      window.__TAURI__?.core?.invoke("take_pending_deeplink").catch(() => {});
      openDeepLinkMedia(event.payload).catch(() => {});
    }
  });
  setLocalServerStatusRefreshHook(() => {
    if (state.view === "config") refreshLocalServerConfigPanel();
  });
  initLocalServerBridge();
  await listen("local-server-status", (event) => {
    if (event.payload) onLocalServerStatus(event.payload);
  });
  await listen("local-server-clients", (event) => {
    if (event.payload && typeof event.payload.connectedClients === "number") {
      onLocalServerClients(event.payload.connectedClients);
    }
  });
  await listen("local-server-pairing-requested", (event) => {
    if (event.payload) onLocalServerPairingRequested(event.payload);
  });
  await listen("local-server-devices-changed", () => {
    onLocalServerDevicesChanged();
  });
  await listen("local-server-transfer-completed", (event) => {
    onLocalServerTransferCompleted(event.payload || {});
  });
  await listen("local-server-command", async (event) => {
    const cmd = event.payload || {};
    const action = String(cmd.action || "");
    if (!action) return;
    if (action === "toggle" || action === "play" || action === "pause") {
      if (state.player.native?.active) {
        await sendNativePlayerControl({ action: action === "toggle" ? "togglePause" : action });
      } else if (state.player.sourceContext === "music" || state.player.audioOnly) {
        const a = _getAudioEl();
        if (a) {
          if (action === "play") a.play().catch(() => {});
          else if (action === "pause") a.pause();
          else a.paused ? a.play().catch(() => {}) : a.pause();
        }
      } else if (state.player.vjs && !state.player.vjs.isDisposed()) {
        if (action === "play") state.player.vjs.play();
        else if (action === "pause") state.player.vjs.pause();
        else state.player.vjs.paused() ? state.player.vjs.play() : state.player.vjs.pause();
      }
    } else if (action === "next") {
      if (_partyIsGuest()) return;
      if (state.player.index < state.player.queue.length - 1) await loadWebPlayerItem(state.player.index + 1);
      else await _onTrackEnded();
    } else if (action === "prev") {
      if (_partyIsGuest()) return;
      if (state.player.index > 0) await loadWebPlayerItem(state.player.index - 1);
    } else if (action === "seek" && Number.isFinite(Number(cmd.value))) {
      if (_partyIsGuest()) return;
      const secs = Math.max(0, Number(cmd.value));
      if (state.player.native?.active) {
        await sendNativePlayerControl({ action: "seek", value: secs });
      } else if (state.player.sourceContext === "music" || state.player.audioOnly) {
        const a = _getAudioEl();
        if (a) a.currentTime = secs;
      } else if (state.player.vjs && !state.player.vjs.isDisposed()) {
        state.player.vjs.currentTime(secs);
      }
    } else if (action === "volume" && Number.isFinite(Number(cmd.value))) {
      const vol = Math.max(0, Math.min(1, Number(cmd.value)));
      _saveVolumeState(_sliderToLinearVolume(vol), vol === 0);
      if (state.player.native?.active) {
        await sendNativePlayerControl({ action: "volume", value: Math.round(vol * 100) });
      } else if (state.player.sourceContext === "music" || state.player.audioOnly) {
        _applySavedVolumeToMusic();
      } else if (state.player.vjs && !state.player.vjs.isDisposed()) {
        _applySavedVolumeToVideo(state.player.vjs);
      }
    } else if (action === "mute") {
      if (state.player.native?.active) {
        await sendNativePlayerControl({ action: "toggleMute" });
      } else {
        const saved = _getSavedVolumeState();
        const nextMuted = !saved.muted;
        const restoreVol = !nextMuted && saved.volume === 0 ? _sliderToLinearVolume(0.7) : saved.volume;
        _saveVolumeState(restoreVol, nextMuted);
        if (state.player.sourceContext === "music" || state.player.audioOnly) {
          _applySavedVolumeToMusic();
        } else if (state.player.vjs && !state.player.vjs.isDisposed()) {
          _applySavedVolumeToVideo(state.player.vjs);
        }
      }
    } else if (action === "playIndex" && Number.isInteger(cmd.index)) {
      if (_partyIsGuest()) return;
      if (cmd.index >= 0 && cmd.index < state.player.queue.length) {
        await loadWebPlayerItem(cmd.index);
      }
    } else if (action === "queueAdd" && cmd.item && typeof cmd.item === "object") {
      const entry = _itemToQueueEntry(cmd.item);
      if (entry) {
        addToQueue(entry);
        const from = cmd.sourceDeviceName || "Remoto";
        toast(`Añadido desde ${from}: ${entry.title || "pista"}`);
      }
    } else if (action === "react") {
      const emoji = String(cmd.emoji || "🔥");
      const moodMap = { "🔥": "hype", "🎉": "party", "🎧": "dj", "😴": "sleep" };
      handlePartyReaction({ fromName: "Remoto", emoji, mood: moodMap[emoji] || "party" });
      triggerMascotReaction(1.8);
    }
  });
}

document.addEventListener("input", (ev) => {
  if (ev.target?.id === "librarySearchInput") {
    runtime._librarySearch = ev.target.value || "";
    runtime._libraryLimit = 100;
    updateLibraryGrid();
  }
});

document.addEventListener("playzi:playlist-cover-error", async (ev) => {
  const img = ev.target;
  const host = img instanceof HTMLElement ? img.closest("[data-playlist-cover-host]") : null;
  if (!host) return;
  const id = ev.detail?.id || host.dataset.playlistCoverHost || "";
  const url = ev.detail?.url || host.dataset.playlistCoverUrl || "";

  const swapToCollage = (covers) => {
    const valid = Array.isArray(covers) ? covers.filter(Boolean).slice(0, 4) : [];
    if (valid.length >= 2) {
      host.classList.add("playlist-collage");
      host.innerHTML = valid.map((u) => `<img src="${escapeHtml(thumbSrc(u))}" alt="" loading="lazy" referrerpolicy="no-referrer" data-hide-on-error="1">`).join("");
      return true;
    }
    return false;
  };
  const showFallback = () => {
    img.style.display = "none";
    const fb = host.querySelector(".playlist-thumb-fallback");
    if (fb) fb.hidden = false;
  };

  const ytPl = (state.musicPlaylists || []).find((p) => (id && p.id === id) || (url && p.url === url));
  if (ytPl && swapToCollage(ytPl.collageThumbnails)) return;
  const localPl = (state.playlists || []).find((p) => id && p.id === id);
  if (localPl && swapToCollage(localPl.collageThumbnails)) return;

  const key = id || url;
  if (!ytPl || !key || _playlistCoverFetched.has(key)) {
    showFallback();
    return;
  }
  _playlistCoverFetched.add(key);
  try {
    const res = await api.post("/api/music/playlist-covers", { id, url });
    const covers = res?.collageThumbnails || [];
    if (covers.length && ytPl) ytPl.collageThumbnails = covers;
    if (!swapToCollage(covers)) showFallback();
  } catch {
    showFallback();
  }
});

document.addEventListener("change", async (ev) => {
  const roleSel = ev.target?.closest?.("[data-connect-device-role]");
  if (!roleSel) return;
  const deviceId = roleSel.getAttribute("data-connect-device-role") || "";
  if (!deviceId) return;
  await updatePairedDeviceRole(deviceId, String(roleSel.value || "controller"));
});

document.addEventListener("error", (ev) => {
  const target = ev.target;
  if (!(target instanceof HTMLImageElement)) return;
  if (target.dataset.thumbFallback === "1") {
    fallbackThumb(target);
  } else if (target.dataset.hideOnError === "1") {
    target.style.display = "none";
  }
}, true);

document.addEventListener("load", (ev) => {
  const target = ev.target;
  if (target instanceof HTMLImageElement && target.dataset.musicArt === "1") {
    onMusicArtLoad(target);
  }
}, true);
