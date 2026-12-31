import { _pollTask, api } from "./api.js";
import { $, runtime, state } from "./state.js";
import { applyShortsVisibility, render, setTheme, setUiColor, updateThemeBtn } from "./theme.js";
import { _isRecommendedMix, escapeHtml, toast } from "./utils.js";
import { applyRustQueueSession } from "./player/engine.js";
import { applyCompanionState, setMascotEnabled } from "./companion/mascot.js";
import { renderDownloads, renderMusic } from "./views/library.js";

export async function loadAll() {
  document.documentElement.dataset.theme = state.theme;
  updateThemeBtn();
  try {
    applyBootstrap(await api.get("/api/bootstrap"));
    render();
    _silentAuthRefresh();
  } catch (err) {
    toast(err.message);
  }
}

export function _hasCookiesConfigured() {
  return Boolean(
    state.config?.cookiesBrowser
    || state.config?.cookiesFile
    || state.musicAuthState === "ok"
  );
}

// On startup, silently revalidate the session against the persistent browser
// profile. Never opens a visible browser (that's only the on-click fallback).
async function _silentAuthRefresh() {
  if (!_hasCookiesConfigured()) return;
  try {
    const resp = await api.post("/api/music/auth/refresh");
    await _pollTask(resp?.task?.id, 60);
    await refreshLists();
  } catch (_) {}
}

function applyBootstrap(data) {
  state.content = data.content;
  runtime._libraryLimit = 100;
  runtime._historyLimit = 100;
  state.config = data.config || state.config;
  if (state.config?.uiTheme && state.config.uiTheme !== state.theme) {
    setTheme(state.config.uiTheme, { persist: false });
  }
  if (state.config?.uiColor && state.config.uiColor !== document.documentElement.dataset.color) {
    setUiColor(state.config.uiColor, { persist: false });
  }
  if (typeof state.config?.ambientLightEnabled === "boolean") {
    state.player.ambientLight = state.config.ambientLightEnabled;
    localStorage.setItem("playzi-ambient-light", state.player.ambientLight ? "1" : "0");
  }
  if (typeof state.config?.mascotEnabled === "boolean" && state.config.mascotEnabled !== state.mascotEnabled) {
    setMascotEnabled(state.config.mascotEnabled, { persist: false });
  }
  if (data.companion) {
    applyCompanionState(data.companion);
    const cs = data.companion.settings;
    if (cs?.djVoiceEnabled && (cs?.assistant?.tts?.mode || "system") === "system") {
      try { window.speechSynthesis?.getVoices?.(); } catch (_) {}
    }
  }
  state.downloads = data.downloads?.items || [];
  state.library = data.library?.items || [];
  state.history = data.history?.items || [];
  state.channels = data.channels?.items || [];
  state.feed = data.feed?.items || [];
  state.collections = data.collections?.items || [];
  state.playlists = data.playlists?.items || [];
  state.recommendations = data.recommendations?.items || [];
  state.recommendationsLastSync = data.recommendations?.lastSync || "";
  state.musicRecommendations = data.musicRecommendations?.items || [];
  state.musicRecomLastSync = data.musicRecommendations?.lastSync || "";
  state.musicPlaylists = data.musicPlaylists?.items || [];
  state.musicPlaylistsLastSync = data.musicPlaylists?.lastSync || "";
  state.musicLibrary = data.musicLibrary || state.musicLibrary;
  state.channelsLastSync = data.channelsLastSync || "";
  state.musicAuthState = data.musicAuthState || "";
  state.musicAccountName = data.musicAccountName || "";
  state.syncStatus = data.syncStatus || {};
  state.userProfile = data.userProfile || state.userProfile;
  state.friends = data.friends || state.friends;
  runtime._lastSeenSyncSuccess = state.syncStatus.lastSuccess || runtime._lastSeenSyncSuccess;
  state.persistedSession = data.persistedSession || null;
  if (data.queueSession?.current && !state.player.current) {
    state.persistedSession = null;
    applyRustQueueSession(data.queueSession, { showMini: true });
  }
  applyShortsVisibility();
  _enrichMusicRecomDurationsIfNeeded();
}

let _enrichingMusicDurations = false;

let _lastMusicDurationEnrichAt = 0;

function _hasMissingMusicRecomDurations() {
  return (state.musicRecommendations || []).some((item) => (
    !_isRecommendedMix(item)
    && Boolean(item?.id)
    && (!item.duration || !item.durationText || item.durationText === "--:--")
  ));
}

export async function _enrichMusicRecomDurationsIfNeeded() {
  if (_enrichingMusicDurations || !_hasMissingMusicRecomDurations()) return;
  const now = Date.now();
  if (now - _lastMusicDurationEnrichAt < 15000) return;
  _enrichingMusicDurations = true;
  _lastMusicDurationEnrichAt = now;
  try {
    const res = await api.get("/api/music/recommendations");
    if (Array.isArray(res?.items) && res.items.length) {
      state.musicRecommendations = res.items;
      if (res.lastSync) state.musicRecomLastSync = res.lastSync;
      if (["recom", "music", "home"].includes(state.view)) render();
    }
  } catch (_) {
    // Non-blocking background enrichment
  } finally {
    _enrichingMusicDurations = false;
  }
}

export async function refreshLists() {
  const preserveConfigForm = state.view === "config";
  applyBootstrap(await api.get("/api/bootstrap"));
  if (!preserveConfigForm) render();
}

export async function refreshSection(key, endpoint) {
  const data = await api.get(endpoint);
  if (data.items !== undefined) state[key] = data.items;
  else Object.assign(state, data);
  render();
}

export async function refreshSummary() {
  const data = await api.get("/api/state/summary");
  state.downloads = data.downloads?.items || state.downloads;
  state.syncStatus = data.syncStatus || state.syncStatus;
  if (state.view === "downloads") renderDownloads();
  $("#downloadBadge").textContent = state.downloads.filter((d) => !["done", "error", "cancelled"].includes(d.status)).length || "";
}

async function _onAuthSettled(silent = false) {
  // Refresh state after an auth task; if logged in, pull music content.
  await refreshLists();
  _musicSyncTriggered = false;
  if (state.musicAuthState === "ok") {
    toast(state.musicAccountName ? `Conectado como ${state.musicAccountName}` : "Sesión iniciada.");
    try {
      await api.post("/api/music/recommendations/refresh");
      await api.post("/api/music/playlists/refresh");
    } catch (_) {}
  } else if (!silent) {
    toast("La sesión sigue sin validar. Asegúrate de iniciar sesión completamente.");
  }
  if (state.view === "music") renderMusic();
}

async function _awaitLoginTask(taskId) {
  const task = await _pollTask(taskId);
  if (!task) return;
  if (task.status === "error") {
    toast(task.error || "Error al iniciar sesión");
    return;
  }
  await _onAuthSettled();
}

async function logoutMusicAccount() {
  try {
    await api.post("/api/music/logout");
    state.musicAuthState = "expired";
    state.musicAccountName = "";
    _musicSyncTriggered = false;
    renderAuthStatus();
    await refreshLists();
    render();
    toast("Sesión cerrada.");
  } catch (err) {
    toast(err.message);
  }
}

export async function openConnectedAccountModal() {
  try {
    const resp = await api.post("/api/music/auth/refresh");
    const accounts = Array.isArray(resp?.accounts) && resp.accounts.length
      ? resp.accounts
      : [{ authUser: resp?.activeAuthUser || 0, name: state.musicAccountName || "Cuenta actual", handle: "", photo: "" }];
    openAccountPickerModal(accounts, resp?.activeAuthUser || 0, resp?.browser || "", true);
  } catch (err) {
    openAccountPickerModal(
      [{ authUser: 0, name: state.musicAccountName || "Cuenta actual", handle: "", photo: "" }],
      0,
      "",
      true,
    );
  }
}

function openAccountPickerModal(accounts, activeAuthUser = 0, browserName = "", showLogout = false) {
  const root = $("#modalRoot");
  if (!root) return;
  const close = () => { root.innerHTML = ""; };
  const subtitle = browserName
    ? `Cuentas detectadas en ${escapeHtml(browserName)}. Elige cuál usar en Playzi:`
    : "Elige qué cuenta de YouTube usar en Playzi:";
  const rows = (accounts || []).map((acc) => {
    const isActive = Number(acc.authUser) === Number(activeAuthUser);
    const avatar = acc.photo
      ? `<img src="${escapeHtml(acc.photo)}" alt="" style="width:36px;height:36px;border-radius:50%;object-fit:cover;flex-shrink:0">`
      : `<div style="width:36px;height:36px;border-radius:50%;background:var(--surface-2);display:flex;align-items:center;justify-content:center;font-weight:700;flex-shrink:0">${escapeHtml((acc.name || "?").slice(0, 1).toUpperCase())}</div>`;
    return `
      <button type="button" class="btn btn-ghost" data-pick-authuser="${Number(acc.authUser)}" style="width:100%;justify-content:flex-start;gap:12px;padding:10px 12px;text-align:left;border:1px solid ${isActive ? "var(--accent)" : "var(--border)"};margin-bottom:8px">
        ${avatar}
        <div style="flex:1;min-width:0">
          <div style="font-weight:600;overflow:hidden;text-overflow:ellipsis;white-space:nowrap">${escapeHtml(acc.name || `Cuenta ${acc.authUser}`)}</div>
          ${acc.handle ? `<div class="meta" style="font-size:12px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap">${escapeHtml(acc.handle)}</div>` : ""}
        </div>
        ${isActive ? `<span class="badge" style="font-size:11px">Activa</span>` : ""}
      </button>
    `;
  }).join("");

  const canLogout = showLogout || state.musicAuthState === "ok";
  root.innerHTML = `
    <div class="modal-backdrop" id="accountPickerBackdrop">
      <div class="modal" style="max-width:440px">
        <div class="modal-header">
          <h3>Cuenta de YouTube</h3>
          <button class="icon-btn" id="accountPickerClose" type="button">×</button>
        </div>
        <div class="modal-body">
          <p class="meta" style="margin-bottom:12px">${subtitle}</p>
          <div>${rows}</div>
        </div>
        <div class="modal-actions" style="justify-content:space-between;flex-wrap:wrap;gap:8px;margin-top:12px">
          <button class="btn btn-ghost" id="accountPickerOpenBrowser" type="button">Usar otra cuenta (navegador)</button>
          <div style="display:flex;gap:8px">
            ${canLogout ? `<button class="btn btn-ghost" id="accountPickerLogout" type="button" style="color:var(--danger, #f87171)">Cerrar sesión</button>` : ""}
            <button class="btn btn-ghost" id="accountPickerCancel" type="button">Cerrar</button>
          </div>
        </div>
      </div>
    </div>
  `;

  $("#accountPickerClose").onclick = close;
  $("#accountPickerCancel").onclick = close;
  $("#accountPickerBackdrop").onclick = (ev) => {
    if (ev.target.id === "accountPickerBackdrop") close();
  };
  const logoutBtn = $("#accountPickerLogout");
  if (logoutBtn) {
    logoutBtn.onclick = async () => {
      close();
      await logoutMusicAccount();
    };
  }
  $("#accountPickerOpenBrowser").onclick = async () => {
    close();
    try {
      const visible = await api.post("/api/music/login");
      if (visible?.mode === "embedded-webview") {
        toast("Se abrió la ventana de inicio de sesión de Google. Al terminar se cerrará automáticamente.");
      } else {
        const b = visible?.browser ? ` (${visible.browser})` : "";
        toast(`Se abrió el selector de Google en tu navegador${b}. Inicia sesión y Playzi la detectará automáticamente.`);
      }
    } catch (err) {
      toast(err.message);
    }
  };
  root.querySelectorAll("[data-pick-authuser]").forEach((btn) => {
    btn.onclick = async () => {
      const idx = Number(btn.dataset.pickAuthuser || 0);
      close();
      try {
        toast("Cambiando de cuenta...");
        await api.post("/api/music/accounts/select", { authUser: idx });
        await _onAuthSettled(false);
      } catch (err) {
        toast(err.message);
      }
    };
  });
}

// Silent-first login: import cookies from the default browser; if multiple
// Google accounts are signed in, show an account picker; otherwise open the
// Google AccountChooser in the default browser.
let _loginFlowBusy = false;

export async function startLoginFlow() {
  if (_loginFlowBusy) return;
  _loginFlowBusy = true;
  try {
    toast("Buscando sesión en tu navegador predeterminado...");
    const resp = await api.post("/api/music/auth/refresh", { forceImport: true });
    if (resp?.task?.id) {
      await _pollTask(resp.task.id, 60);
    }
    await refreshLists();

    const accounts = Array.isArray(resp?.accounts) ? resp.accounts : [];
    if (accounts.length > 1) {
      openAccountPickerModal(accounts, resp.activeAuthUser || 0, resp.browser || "");
      return;
    }
    if (state.musicAuthState === "ok" || resp?.ok) {
      await _onAuthSettled(true);
      return;
    }
    // Direct browser cookie extraction did not yield an active session (e.g. DPAPI/App-Bound
    // Encryption on Edge/Chrome/Opera GX or not signed in) -> open embedded WebView login flow.
    const visible = await api.post("/api/music/login");
    if (visible?.mode === "embedded-webview") {
      toast(
        resp?.error
          ? "No se pudieron leer las cookies del navegador directamente. Inicia sesión en la ventana de Google; Playzi la detectará automáticamente."
          : "Se abrió la ventana de Google. Inicia sesión en YouTube Music y se cerrará automáticamente al terminar."
      );
    } else if (visible?.mode === "external-browser") {
      const b = visible.browser ? ` (${visible.browser})` : "";
      toast(`Se abrió tu navegador predeterminado${b}. Inicia sesión en YouTube Music y Playzi detectará tu sesión automáticamente.`);
    } else {
      toast("Abriendo navegador... inicia sesión en YouTube y cierra la ventana al terminar.");
      await _awaitLoginTask(visible?.task?.id);
    }
  } catch (err) {
    toast(err.message);
  } finally {
    _loginFlowBusy = false;
  }
}

let _musicSyncTriggered = false;

export async function _autoTriggerMusicSync() {
  const hasCookies = _hasCookiesConfigured();
  if (!hasCookies || _musicSyncTriggered || state.musicAuthState === "expired") return;
  const needsRecom = !state.musicRecomLastSync && !state.syncStatus?.sections?.musicRecommendations?.running;
  const needsPlaylists = !state.musicPlaylistsLastSync && !state.syncStatus?.sections?.musicPlaylists?.running;
  if (!needsRecom && !needsPlaylists) return;
  _musicSyncTriggered = true;
  try {
    if (needsRecom) await api.post("/api/music/recommendations/refresh");
    if (needsPlaylists) await api.post("/api/music/playlists/refresh");
    toast("Cargando YT Music en segundo plano...");
  } catch (_) {
    _musicSyncTriggered = false;
  }
}

export function renderAuthStatus() {
  const el = $("#authStatus");
  if (!el) return;
  const ok = state.musicAuthState === "ok";
  const name = state.musicAccountName || "";
  el.classList.toggle("auth-ok", ok);
  el.classList.toggle("auth-off", !ok);
  const label = ok ? (name || "Conectado") : "Iniciar sesión";
  el.title = ok ? `Conectado como ${name || "tu cuenta"}` : "Iniciar sesión con Google";
  el.innerHTML = `<span class="auth-dot"></span><span class="auth-label">${escapeHtml(label)}</span>`;
}

export function _musicAuthBanner() {
  if (state.musicAuthState !== "expired") return "";
  return `<div class="url-banner" style="margin-bottom:16px;border-color:oklch(.54 .20 25)">
    <strong style="color:oklch(.62 .20 25)">⚠</strong>
    <div style="min-width:0;flex:1">
      <div class="url-banner-title" style="color:oklch(.62 .20 25)">Sesión de YouTube expirada</div>
      <div class="url-banner-sub">Tu sesión ya no es válida. Vuelve a iniciar sesión para ver tus recomendaciones personalizadas.</div>
    </div>
    <button class="btn btn-primary" type="button" data-music-login>Iniciar sesión</button>
  </div>`;
}
