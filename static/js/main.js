import { api } from "./api.js";
import { loadAll } from "./auth.js";
import { bindEvents, bindTauriEvents, scheduleNextPoll } from "./events.js";
import { _refreshDiscordStatus, _refreshPartyStatus, _refreshSocialStatus } from "./party.js";
import { openDeepLinkMedia, playTarget, refreshNativePlayerStatus, startSessionPersistenceSync } from "./player/engine.js";
import { applyMascotPreference, startMascotSync } from "./companion/mascot.js";
import { IS_TAURI, state } from "./state.js";
import { applySidebarState } from "./theme.js";
import { renderConfig } from "./views/library.js";
import { syncToolbarUpdateButton, syncUpdateModal } from "./views/update_modal.js";
import { setStatsPlayCallback, startPlayEventTracker } from "./views/stats.js";

async function main() {
  applySidebarState();
  applyMascotPreference();
  startMascotSync();
  setStatsPlayCallback((item) => playTarget(item.url, state.config?.defaultPlayer, item.title, item.thumbnail, item.channel));
  startPlayEventTracker();
  startSessionPersistenceSync();
  bindEvents();
  syncToolbarUpdateButton(state.updateStatus);
  await bindTauriEvents();
  if (IS_TAURI) {
    refreshNativePlayerStatus().catch(() => {});
    _refreshPartyStatus().catch(() => {});
    _refreshSocialStatus().catch(() => {});
    _refreshDiscordStatus().catch(() => {});
    api.get("/api/update/status").then((st) => {
      state.updateStatus = st;
      if (state.view === "config") renderConfig();
      syncToolbarUpdateButton(st);
      syncUpdateModal(st);
    }).catch(() => {});
  }
  await loadAll();
  if (IS_TAURI && window.__TAURI__?.core?.invoke) {
    window.__TAURI__.core.invoke("take_pending_deeplink")
      .then((pending) => {
        if (pending) return openDeepLinkMedia(pending);
      })
      .catch(() => {});
  }
  scheduleNextPoll();
}

main();
