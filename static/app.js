const state = {
  view: "home",
  query: "",
  searchScope: "all",
  musicSearchFilter: "",
  results: [],
  downloads: [],
  library: [],
  history: [],
  channels: [],
  feed: [],
  collections: [],
  playlists: [],
  recommendations: [],
  recommendationsLastSync: "",
  musicRecommendations: [],
  musicRecomLastSync: "",
  recomExpanded: { songs: false, videos: false, mixes: false },
  recomLoadingMore: { songs: false, videos: false },
  homeExpanded: { music: false, videos: false },
  musicPlaylists: [],
  musicPlaylistsLastSync: "",
  channelsLastSync: "",
  syncingSubscriptions: false,
  _channelsAutoSynced: false,
  musicAuthState: "",
  musicAccountName: "",
  musicLibrary: { songs: [], liked: [], albums: [], artists: [], playlists: [], history: [], lastSync: "", error: "" },
  syncStatus: {},
  player: {
    vjs: null,
    queue: [],
    index: 0,
    current: null,
    loading: false,
    sourceContext: "search",
    audioOnly: false,
    shuffle: false,
    repeat: "none",
    autoplay: localStorage.getItem("playzi-autoplay") !== "0",
    ambientLight: localStorage.getItem("playzi-ambient-light") !== "0",
    _originalQueue: [],
    _listenerAbort: null,
    _loadingId: 0,
    audioTracks: null,
    audioLang: null,
    availableQualities: null,
    activeQuality: null,
    currentHeight: null,
    native: null,
    capabilities: null,
    theaterMode: false,
    loadingStage: "",
    loadingStartedAt: 0,
    _loadingTimer: null,
    buffering: false,
    details: null,
    detailsLoading: false,
    detailsVideoId: "",
    descExpanded: false,
    comments: [],
    commentsNext: null,
    commentsTotalText: "",
    commentsLoading: false,
    commentsLoaded: false,
    commentsSortIndex: 0,
    commentsReplies: {},
    activeSubtitle: null,
    subtitleBlobUrl: null,
  },
  config: null,
  updateStatus: null,
  theme: localStorage.getItem("playzi-theme") || "dark",
  sidebarCollapsed: localStorage.getItem("playzi-sidebar-collapsed") === "1",
  watchSidebarCollapsed: { users: false, queue: false, related: false },
  channelView: { url: "", name: "", tab: "videos", items: [], page: 1, hasMore: false, loading: false, meta: null, error: "" },
  artistView: { channelId: "", name: "", data: null, loading: false, error: "" },
  userProfile: { userId: "", displayName: "", googleAccountName: "" },
  friends: [],
  social: {
    configured: false,
    connected: false,
    hubUrl: "",
    lastError: "",
    friends: [],
    incomingFriendRequests: [],
    outgoingFriendRequests: [],
    incomingRoomInvites: [],
    incomingJoinRequests: [],
  },
  discord: {
    enabled: true,
    configured: false,
    connected: false,
    showMedia: true,
    showParty: true,
    inviteActive: false,
    userId: "",
    username: "",
    globalName: "",
    lastError: "",
    pendingJoinRequests: [],
  },
  party: {
    active: false,
    role: "idle",
    connected: false,
    roomCode: "",
    hostUserId: "",
    hostName: "",
    bindPort: null,
    localWsUrl: "",
    publicWsUrl: "",
    inviteUrl: "",
    tunnelRunning: false,
    tunnelError: "",
    relayConnected: false,
    relayError: "",
    roomAccess: "request",
    queuePolicy: "all",
    allowedQueueUserIds: [],
    canSelfQueue: false,
    selfUserId: "",
    participants: [],
    queue: [],
    playback: { currentIndex: null, isPlaying: false, positionSecs: 0, updatedAtMs: 0, playbackRate: 1, repeat: "none", shuffle: false, version: 0 },
    lastError: "",
  },
};

const COLOR_PRESETS = [
  ["pink",   "Rosa",    "oklch(.64 .23 10)"],
  ["amber",  "Ámbar",   "oklch(.70 .17 65)"],
  ["blue",   "Azul",    "oklch(.64 .20 240)"],
  ["purple", "Violeta", "oklch(.65 .20 285)"],
  ["green",  "Verde",   "oklch(.60 .19 155)"],
  ["teal",   "Teal",    "oklch(.61 .19 196)"],
];

let _miniInterval = null;
let _hadActiveDownloads = false;
let _lastSeenSyncSuccess = "";
let _libraryLimit = 100;
let _historyLimit = 100;
let _dragSrc = null;

const $ = (sel) => document.querySelector(sel);
const $$ = (sel) => [...document.querySelectorAll(sel)];
const DEFAULT_MUSIC_SEARCH_LIMIT = 30;

const IS_TAURI = Boolean(window.__TAURI__?.core?.invoke);

async function tauriRequest(method, path, body = null) {
  try {
    return await window.__TAURI__.core.invoke("api_request", {
      method,
      path,
      body,
    });
  } catch (err) {
    if (err instanceof Error) throw err;
    throw new Error(typeof err === "string" ? err : err?.message || String(err));
  }
}

const api = {
  async get(path) {
    if (IS_TAURI) return tauriRequest("GET", path, null);
    const res = await fetch(path);
    if (!res.ok) throw new Error(await errorText(res));
    return res.json();
  },
  async post(path, body = {}) {
    if (IS_TAURI) return tauriRequest("POST", path, body);
    const res = await fetch(path, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
    if (!res.ok) throw new Error(await errorText(res));
    return res.json();
  },
  async patch(path, body = {}) {
    if (IS_TAURI) return tauriRequest("PATCH", path, body);
    const res = await fetch(path, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
    if (!res.ok) throw new Error(await errorText(res));
    return res.json();
  },
  async delete(path) {
    if (IS_TAURI) return tauriRequest("DELETE", path, null);
    const res = await fetch(path, { method: "DELETE" });
    if (!res.ok) throw new Error(await errorText(res));
    return res.json();
  },
};

async function errorText(res) {
  try {
    const json = await res.json();
    return json.detail || res.statusText;
  } catch {
    return res.statusText;
  }
}

function _isMembersOnlyError(msg) {
  if (!msg) return false;
  return /members[- ]only|join this channel|subscriber_only|solo para miembros|solo miembros/i.test(String(msg));
}

function _markMembersOnlyByUrl(url) {
  if (!url) return;
  const lists = [
    state.feed,
    state.recom,
    state.results,
    state.channelView?.items,
    state.player?.queue,
    state.player?.related,
  ];
  for (const list of lists) {
    if (!Array.isArray(list)) continue;
    for (const entry of list) {
      if (entry && entry.url === url) entry.membersOnly = true;
    }
  }
  if (state.player?.current?.url === url) {
    state.player.current.membersOnly = true;
  }
}

function escapeHtml(value) {
  return String(value ?? "").replace(/[&<>"']/g, (ch) => ({
    "&": "&amp;",
    "<": "&lt;",
    ">": "&gt;",
    '"': "&quot;",
    "'": "&#039;",
  }[ch]));
}

function normalizeThumbUrl(url) {
  const value = String(url || "").trim();
  if (!value) return "";
  if (value.startsWith("//")) return `https:${value}`;
  return value;
}

function upgradeThumbUrl(url, preferMaxRes = false) {
  const normalized = normalizeThumbUrl(url);
  if (!normalized) return "";
  // Upgrade tiny YouTube Music / Google Photos square thumbnails (e.g. =w120-h120-l90-rj)
  if (/googleusercontent\.com\//i.test(normalized)) {
    const target = preferMaxRes ? 800 : 544;
    const upgradedWH = normalized.replace(/=w(\d+)-h(\d+)([^&]*)$/i, (match, w, h, tail) => {
      const wn = Number(w);
      const hn = Number(h);
      if (wn === hn && wn > 0 && wn < target) {
        return `=w${target}-h${target}${tail}`;
      }
      return match;
    });
    if (upgradedWH !== normalized) return upgradedWH;
    return normalized.replace(/=s(\d+)([^&]*)$/i, (match, s, tail) => {
      const sn = Number(s);
      if (sn > 0 && sn < target) return `=s${target}${tail}`;
      return match;
    });
  }
  // For large player covers, prefer maxresdefault.jpg over hqdefault/mqdefault/sddefault
  if (preferMaxRes && /ytimg\.com\/vi\/[A-Za-z0-9_-]{11}\//i.test(normalized)) {
    return normalized.replace(/\/(hqdefault|mqdefault|sddefault|default)\.jpg(\?.*)?$/i, "/maxresdefault.jpg");
  }
  return normalized;
}

function thumbSrc(url, preferMaxRes = false) {
  const normalized = upgradeThumbUrl(url, preferMaxRes);
  if (!normalized) return "";
  if (normalized.startsWith("/") && !normalized.startsWith("//")) return normalized;
  if (IS_TAURI) {
    const base = (location.protocol === "http:" && location.hostname.endsWith("localhost"))
      ? "http://playzi-thumb.localhost/"
      : "playzi-thumb://localhost/";
    return `${base}?url=${encodeURIComponent(normalized)}`;
  }
  return `/api/thumbnail?url=${encodeURIComponent(normalized)}`;
}

function streamProxyUrl(rawUrl) {
  if (!rawUrl) return "";
  if (IS_TAURI) {
    const base = (location.protocol === "http:" && location.hostname.endsWith("localhost"))
      ? "http://playzi-stream.localhost/"
      : "playzi-stream://localhost/";
    return `${base}?url=${encodeURIComponent(rawUrl)}`;
  }
  return rawUrl;
}

function streamMasterProxyUrl(videoUrl, audioUrl, meta = null) {
  if (!videoUrl || !audioUrl) return streamProxyUrl(videoUrl || audioUrl || "");
  if (IS_TAURI) {
    const base = (location.protocol === "http:" && location.hostname.endsWith("localhost"))
      ? "http://playzi-stream.localhost/"
      : "playzi-stream://localhost/";
    const params = new URLSearchParams();
    params.set("v", videoUrl);
    params.set("a", audioUrl);
    if (meta && typeof meta === "object") {
      if (meta.vcodec) params.set("vc", String(meta.vcodec));
      if (meta.acodec) params.set("ac", String(meta.acodec));
      if (meta.width > 0) params.set("w", String(Math.round(meta.width)));
      if (meta.height > 0) params.set("h", String(Math.round(meta.height)));
      if (meta.bandwidth > 0) params.set("bw", String(Math.round(meta.bandwidth)));
    }
    return `${base}master.m3u8?${params.toString()}`;
  }
  return videoUrl;
}

function streamDashProxyUrl(videoPageUrl, quality = "best", audioLang = null) {
  if (!videoPageUrl) return "";
  if (IS_TAURI) {
    const base = (location.protocol === "http:" && location.hostname.endsWith("localhost"))
      ? "http://playzi-stream.localhost/"
      : "playzi-stream://localhost/";
    const params = new URLSearchParams();
    params.set("url", videoPageUrl);
    if (quality) params.set("quality", String(quality));
    if (audioLang) params.set("audio_lang", String(audioLang));
    return `${base}manifest.mpd?${params.toString()}`;
  }
  const langParam = audioLang ? `&audio_lang=${encodeURIComponent(audioLang)}` : "";
  return `/api/player/manifest.mpd?url=${encodeURIComponent(videoPageUrl)}&quality=${encodeURIComponent(quality || "best")}${langParam}`;
}

function _logWebPlayer(event, details = {}) {
  if (!IS_TAURI) return;
  try {
    const text = typeof details === "string"
      ? details
      : Object.entries(details)
          .filter(([, v]) => v !== undefined && v !== null && v !== "")
          .map(([k, v]) => `${k}=${String(v).replace(/\s+/g, " ")}`)
          .join(" ");
    api.post("/api/player/log", { event: String(event || "event"), details: text }).catch(() => {});
  } catch (_) {}
}

function thumbAttrs(url, eager = false) {
  const rawUrl = upgradeThumbUrl(url, false);
  const origUrl = normalizeThumbUrl(url);
  return `src="${escapeHtml(thumbSrc(rawUrl))}" data-thumb-url="${escapeHtml(rawUrl)}" data-thumb-orig="${escapeHtml(origUrl)}" data-thumb-fallback="1" alt="" loading="${eager ? "eager" : "lazy"}" referrerpolicy="no-referrer"`;
}

function fallbackThumb(img) {
  const raw = normalizeThumbUrl(img.dataset.thumbUrl || "");
  const orig = normalizeThumbUrl(img.dataset.thumbOrig || "");
  const steps = [
    ["/maxresdefault.jpg", "/sddefault.jpg"],
    ["/sddefault.jpg", "/hqdefault.jpg"],
    ["/hqdefault.jpg", "/mqdefault.jpg"],
    ["/mqdefault.jpg", "/default.jpg"],
  ];
  for (const [from, to] of steps) {
    if (raw.includes(from)) {
      const next = raw.replace(from, to);
      img.dataset.thumbUrl = next;
      img.src = thumbSrc(next, false);
      return;
    }
  }
  if (orig && orig !== raw) {
    img.dataset.thumbUrl = orig;
    img.dataset.thumbOrig = "";
    img.src = thumbSrc(orig, false);
    return;
  }
  if (img.id === "musicArt") {
    img.style.display = "none";
    const f = document.getElementById("musicArtFallback");
    if (f) f.style.display = "";
    _ambientClear();
    return;
  }
  img.remove();
}

function onMusicArtLoad(img) {
  const raw = normalizeThumbUrl(img.dataset.thumbUrl || "");
  // YouTube returns a 120x90 grey placeholder with HTTP 200 when maxresdefault.jpg does not exist
  if (raw.includes("/maxresdefault.jpg") && img.naturalWidth > 0 && img.naturalWidth <= 120) {
    fallbackThumb(img);
    return;
  }
  _ambientDrawImage(img);
}

function isUrl(value) {
  return /(youtube\.com|youtu\.be|music\.youtube\.com)/i.test(value || "");
}

function deriveThumbnail(url) {
  const m = /(?:v=|youtu\.be\/|shorts\/)([A-Za-z0-9_-]{11})/.exec(url || "");
  return m ? `https://i.ytimg.com/vi/${m[1]}/hqdefault.jpg` : "";
}

function toast(message) {
  const el = $("#toast");
  el.textContent = message;
  el.classList.remove("hidden");
  clearTimeout(toast.timer);
  toast.timer = setTimeout(() => el.classList.add("hidden"), 4200);
}

function _formatTime(sec) {
  if (!isFinite(sec) || isNaN(sec) || sec < 0) return "0:00";
  const m = Math.floor(sec / 60);
  const s = Math.floor(sec % 60);
  return `${m}:${s.toString().padStart(2, "0")}`;
}

function _destroyPlayer() {
  _stopLoadingStatus();
  _revokeSubtitleBlob();
  _ambientStop();
  _ambientClear();
  if (state.player._listenerAbort) {
    state.player._listenerAbort.abort();
    state.player._listenerAbort = null;
  }
  if (state.player.vjs && !state.player.vjs.isDisposed()) {
    state.player.vjs.dispose();
    state.player.vjs = null;
  }
  if (state.player.audioVjs && !state.player.audioVjs.isDisposed()) {
    state.player.audioVjs.dispose();
    state.player.audioVjs = null;
  }
  state.player.current = null;
  state.player.queue = [];
  state.player._originalQueue = [];
  state.player.loading = false;
  state.player.buffering = false;
  state.player.theaterMode = false;
  state.player.details = null;
  state.player.detailsLoading = false;
  state.player.detailsVideoId = "";
  state.player.descExpanded = false;
  state.player.comments = [];
  state.player.commentsNext = null;
  state.player.commentsTotalText = "";
  state.player.commentsLoading = false;
  state.player.commentsLoaded = false;
  state.player.commentsReplies = {};
  state.player.activeSubtitle = null;
  state.player.audioOnly = false;
  state.player.sourceContext = "search";
  const watchEl = $("#view-watch");
  if (watchEl) watchEl.classList.remove("watch-theater-active");
  _syncDiscordMediaPresence(true);
}

function _isShort(item) {
  if (!item) return false;
  if (item.resultType === "short") return true;
  const url = String(item.url || item.target || "");
  if (/\/shorts\/[A-Za-z0-9_-]{11}/i.test(url)) return true;
  const durText = String(item.durationText || "").trim().toLowerCase();
  if (durText === "short" || durText === "shorts") return true;
  return false;
}

function _shortsEnabled() {
  return Boolean(state.config?.showShorts);
}

function applyShortsVisibility() {
  const enabled = _shortsEnabled();
  const navBtn = $("#navShorts");
  if (navBtn) navBtn.classList.toggle("hidden", !enabled);
  if (!enabled && state.view === "shorts") {
    setView("home");
  }
}

function setView(view) {
  if (view === "shorts" && !_shortsEnabled()) {
    view = "home";
  }
  if (state.view === "watch" && view !== "watch") {
    if (state.player.current) {
      // keep player alive — show mini player
      _showMiniPlayer();
    } else {
      _destroyPlayer();
      $("#view-watch").innerHTML = "";
    }
  }
  if (view === "watch") _hideMiniPlayer();
  state.view = view;
  $$(".view").forEach((el) => el.classList.add("hidden"));
  $(`#view-${view}`).classList.remove("hidden");
  $$(".nav-item[data-view]").forEach((el) => el.classList.toggle("active", el.dataset.view === view));
  render();
  _syncAmbientState();
  _ensurePartyViewPolling();
  if (view === "party") {
    _syncPartyViewNow();
  }
  if (view === "music") _autoTriggerMusicSync();
  if (view === "recom" || view === "music") _enrichMusicRecomDurationsIfNeeded();
}

function applySidebarState() {
  document.body.classList.toggle("sidebar-collapsed", state.sidebarCollapsed);
  const toggleBtn = $("#sidebarToggle");
  if (toggleBtn) {
    toggleBtn.setAttribute("aria-expanded", String(!state.sidebarCollapsed));
    toggleBtn.title = state.sidebarCollapsed ? "Expandir barra lateral" : "Colapsar barra lateral";
  }
}

function toggleSidebar() {
  state.sidebarCollapsed = !state.sidebarCollapsed;
  localStorage.setItem("playzi-sidebar-collapsed", state.sidebarCollapsed ? "1" : "0");
  applySidebarState();
}

const MOON_SVG = `<svg width="15" height="15" viewBox="0 0 24 24" fill="currentColor"><path d="M21 12.79A9 9 0 1 1 11.21 3 7 7 0 0 0 21 12.79z"/></svg>`;
const SUN_SVG  = `<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><circle cx="12" cy="12" r="5"/><path d="M12 1v2M12 21v2M4.22 4.22l1.42 1.42M18.36 18.36l1.42 1.42M1 12h2M21 12h2M4.22 19.78l1.42-1.42M18.36 5.64l1.42-1.42"/></svg>`;

// Modern mixed player icon set (filled rounded primary + crisp 2px stroke secondary)
const PLAYER_ICONS = {
  play: (s = 20) => `<svg class="pz-ico" width="${s}" height="${s}" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M7.5 4.86c0-.88.96-1.42 1.71-.96l11.2 6.86a1.12 1.12 0 0 1 0 1.92l-11.2 6.86c-.75.46-1.71-.08-1.71-.96V4.86Z"/></svg>`,
  pause: (s = 20) => `<svg class="pz-ico" width="${s}" height="${s}" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><rect x="5.5" y="4.5" width="4.8" height="15" rx="1.6"/><rect x="13.7" y="4.5" width="4.8" height="15" rx="1.6"/></svg>`,
  stop: (s = 15) => `<svg class="pz-ico" width="${s}" height="${s}" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><rect x="5" y="5" width="14" height="14" rx="2.5"/></svg>`,
  prev: (s = 20) => `<svg class="pz-ico" width="${s}" height="${s}" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><rect x="4.5" y="5" width="2.6" height="14" rx="1.2"/><path d="M18.3 5.4c.74-.45 1.7.09 1.7.96v11.28c0 .87-.96 1.41-1.7.96l-8.95-5.64a1.12 1.12 0 0 1 0-1.92L18.3 5.4Z"/></svg>`,
  next: (s = 20) => `<svg class="pz-ico" width="${s}" height="${s}" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M5.7 5.4c-.74-.45-1.7.09-1.7.96v11.28c0 .87.96 1.41 1.7.96l8.95-5.64a1.12 1.12 0 0 0 0-1.92L5.7 5.4Z"/><rect x="16.9" y="5" width="2.6" height="14" rx="1.2"/></svg>`,
  shuffle: (s = 17) => `<svg class="pz-ico" width="${s}" height="${s}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M16 3h5v5"/><path d="M4 20 21 3"/><path d="M21 16v5h-5"/><path d="M15 15l6 6"/><path d="M4 4l5 5"/></svg>`,
  repeat: (s = 17) => `<svg class="pz-ico" width="${s}" height="${s}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m17 2 4 4-4 4"/><path d="M3 11v-1a4 4 0 0 1 4-4h14"/><path d="m7 22-4-4 4-4"/><path d="M21 13v1a4 4 0 0 1-4 4H3"/></svg>`,
  repeatOne: (s = 17) => `<svg class="pz-ico" width="${s}" height="${s}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m17 2 4 4-4 4"/><path d="M3 11v-1a4 4 0 0 1 4-4h14"/><path d="m7 22-4-4 4-4"/><path d="M21 13v1a4 4 0 0 1-4 4H3"/><path d="M11 10h1v4"/></svg>`,
  volHigh: (s = 18) => `<svg class="pz-ico" width="${s}" height="${s}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polygon points="11 5 6 9 2 9 2 15 6 15 11 19 11 5" fill="currentColor" stroke="none"/><path d="M15.5 8.5a5 5 0 0 1 0 7"/><path d="M18.8 5.2a9.5 9.5 0 0 1 0 13.6"/></svg>`,
  volLow: (s = 18) => `<svg class="pz-ico" width="${s}" height="${s}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polygon points="11 5 6 9 2 9 2 15 6 15 11 19 11 5" fill="currentColor" stroke="none"/><path d="M15.5 8.5a5 5 0 0 1 0 7"/></svg>`,
  volMute: (s = 18) => `<svg class="pz-ico" width="${s}" height="${s}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polygon points="11 5 6 9 2 9 2 15 6 15 11 19 11 5" fill="currentColor" stroke="none"/><path d="m22 9-6 6"/><path d="m16 9 6 6"/></svg>`,
  expand: (s = 16) => `<svg class="pz-ico" width="${s}" height="${s}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M15 3h6v6"/><path d="M9 21H3v-6"/><path d="M21 3l-7 7"/><path d="M3 21l7-7"/></svg>`,
  close: (s = 16) => `<svg class="pz-ico" width="${s}" height="${s}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" aria-hidden="true"><path d="M18 6 6 18"/><path d="m6 6 12 12"/></svg>`,
  download: (s = 14) => `<svg class="pz-ico" width="${s}" height="${s}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 3v12"/><path d="m7 10 5 5 5-5"/><path d="M5 20h14"/></svg>`,
  headphones: (s = 14) => `<svg class="pz-ico" width="${s}" height="${s}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 14v-3a9 9 0 0 1 18 0v3"/><path d="M21 19a2 2 0 0 1-2 2h-1a2 2 0 0 1-2-2v-3a2 2 0 0 1 2-2h3Z"/><path d="M3 19a2 2 0 0 0 2 2h1a2 2 0 0 0 2-2v-3a2 2 0 0 0-2-2H3Z"/></svg>`,
  external: (s = 14) => `<svg class="pz-ico" width="${s}" height="${s}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M15 3h6v6"/><path d="M10 14 21 3"/><path d="M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6"/></svg>`,
  back: (s = 14) => `<svg class="pz-ico" width="${s}" height="${s}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m12 19-7-7 7-7"/><path d="M19 12H5"/></svg>`,
  ambient: (s = 14) => `<svg class="pz-ico" width="${s}" height="${s}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="4"/><path d="M12 2v2"/><path d="M12 20v2"/><path d="m4.93 4.93 1.41 1.41"/><path d="m17.66 17.66 1.41 1.41"/><path d="M2 12h2"/><path d="M20 12h2"/><path d="m6.34 17.66-1.41 1.41"/><path d="m19.07 4.93-1.41 1.41"/></svg>`,
  musicNote: (s = 56) => `<svg class="pz-ico" width="${s}" height="${s}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M9 18V5l12-2v13"/><circle cx="6" cy="18" r="3" fill="currentColor"/><circle cx="18" cy="16" r="3" fill="currentColor"/></svg>`,
};

// ── Low-power Ambient Light Engine (32x18 video @ 5fps, 0-CPU static draw for music) ──
const _ambient = {
  timer: null,
  corsBlocked: false,
  hasDrawnFrame: false,
  fallbackThumbKey: "",
};

function _ambientPrefersReducedMotion() {
  return Boolean(window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)").matches);
}

function _ambientIsEnabled() {
  return Boolean(state.player.ambientLight) && !_ambientPrefersReducedMotion();
}

function _ambientCanvasEl() {
  return document.getElementById("ambientBackdrop");
}

function _ambientSetActive(active) {
  const canvas = _ambientCanvasEl();
  if (canvas) canvas.classList.toggle("is-active", Boolean(active));
  document.body.classList.toggle("ambient-active", Boolean(active));
}

function _ambientClear() {
  const canvas = _ambientCanvasEl();
  _ambientSetActive(false);
  if (canvas) {
    const ctx = canvas.getContext("2d");
    if (ctx) {
      ctx.globalAlpha = 1;
      ctx.clearRect(0, 0, canvas.width, canvas.height);
    }
  }
  _ambient.hasDrawnFrame = false;
  _ambient.fallbackThumbKey = "";
}

function _ambientStop() {
  if (_ambient.timer) {
    clearInterval(_ambient.timer);
    _ambient.timer = null;
  }
}

function _ambientDrawImage(img) {
  const canvas = _ambientCanvasEl();
  if (!canvas) return;
  if (!_ambientIsEnabled() || !img || !img.complete || img.naturalWidth === 0) {
    _ambientSetActive(false);
    return;
  }
  const ctx = canvas.getContext("2d", { alpha: false });
  if (!ctx) return;
  try {
    ctx.globalAlpha = 1;
    ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
    _ambient.hasDrawnFrame = true;
    _ambientSetActive(true);
  } catch (_) {
    _ambientSetActive(false);
  }
}

function _ambientDrawStaticThumb(url) {
  const canvas = _ambientCanvasEl();
  if (!canvas || !_ambientIsEnabled() || !url) return;
  const src = thumbSrc(url, false);
  if (!src || _ambient.fallbackThumbKey === src) {
    if (_ambient.hasDrawnFrame) _ambientSetActive(true);
    return;
  }
  _ambient.fallbackThumbKey = src;
  const img = new Image();
  img.crossOrigin = "anonymous";
  img.onload = () => {
    if (_ambient.fallbackThumbKey === src && _ambientIsEnabled()) {
      _ambientDrawImage(img);
    }
  };
  img.src = src;
}

function _ambientTickVideo(immediate = false) {
  const canvas = _ambientCanvasEl();
  if (!canvas || !_ambientIsEnabled() || !state.player.current) {
    _ambientStop();
    _ambientSetActive(false);
    return;
  }
  if (document.hidden || document.fullscreenElement || state.player.native?.active) {
    _ambientStop();
    return;
  }
  const player = state.player.vjs;
  const video = player && !player.isDisposed() ? _getVideoMediaEl(player) : document.getElementById("webPlayerVideo");
  if (!video || video.readyState < 2 || video.videoWidth === 0) return;
  if (_ambient.corsBlocked) {
    _ambientStop();
    _ambientDrawStaticThumb(state.player.current?.thumbnail);
    return;
  }
  const ctx = canvas.getContext("2d", { alpha: false });
  if (!ctx) return;
  try {
    ctx.globalAlpha = (immediate || !_ambient.hasDrawnFrame) ? 1 : 0.22;
    ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
    _ambient.hasDrawnFrame = true;
    _ambientSetActive(true);
  } catch (_) {
    // Graceful fallback to static thumbnail if stream host blocks canvas read
    _ambient.corsBlocked = true;
    _ambientStop();
    _ambientDrawStaticThumb(state.player.current?.thumbnail);
  }
}

function _syncAmbientState() {
  const canvas = _ambientCanvasEl();
  if (!canvas || !state.player.current) {
    _ambientStop();
    _ambientSetActive(false);
    return;
  }
  if (!_ambientIsEnabled()) {
    _ambientStop();
    _ambientSetActive(false);
    return;
  }
  if (document.hidden || document.fullscreenElement || state.player.native?.active) {
    _ambientStop();
    return;
  }
  const useMusicLayout = state.player.sourceContext === "music" || state.player.audioOnly;
  if (useMusicLayout) {
    _ambientStop();
    const artEl = document.getElementById("musicArt");
    if (artEl && artEl.style.display !== "none" && artEl.complete && artEl.naturalWidth > 0) {
      _ambientDrawImage(artEl);
    } else if (state.player.current?.thumbnail) {
      _ambientDrawStaticThumb(state.player.current.thumbnail);
    }
    return;
  }
  const player = state.player.vjs;
  const video = player && !player.isDisposed() ? _getVideoMediaEl(player) : document.getElementById("webPlayerVideo");
  if (!video) {
    _ambientStop();
    if (state.player.current?.thumbnail) _ambientDrawStaticThumb(state.player.current.thumbnail);
    return;
  }
  if (_ambient.corsBlocked) {
    _ambientStop();
    _ambientDrawStaticThumb(state.player.current?.thumbnail);
    return;
  }
  if (video.readyState >= 2 && video.videoWidth > 0) {
    _ambientTickVideo(!_ambient.hasDrawnFrame);
  } else if (state.player.current?.thumbnail) {
    _ambientDrawStaticThumb(state.player.current.thumbnail);
  }
  if (!video.paused && !video.ended) {
    if (!_ambient.timer) {
      _ambient.timer = setInterval(() => _ambientTickVideo(false), 200);
    }
  } else {
    _ambientStop();
  }
}

function toggleAmbientLight() {
  state.player.ambientLight = !state.player.ambientLight;
  localStorage.setItem("playzi-ambient-light", state.player.ambientLight ? "1" : "0");
  document.querySelectorAll("#toggleAmbientLight").forEach((btn) => {
    btn.classList.toggle("btn-player-ctrl-on", state.player.ambientLight);
    btn.setAttribute("aria-pressed", state.player.ambientLight ? "true" : "false");
    btn.title = state.player.ambientLight ? "Modo ambiente: activo" : "Modo ambiente: inactivo";
  });
  _syncAmbientState();
}

document.addEventListener("visibilitychange", _syncAmbientState);
document.addEventListener("fullscreenchange", _syncAmbientState);

function _volIconSvg(vol, muted = false, size = 18) {
  if (muted || vol <= 0) return PLAYER_ICONS.volMute(size);
  if (vol < 0.5) return PLAYER_ICONS.volLow(size);
  return PLAYER_ICONS.volHigh(size);
}

function updateThemeBtn() {
  const el = $("#themeIcon");
  if (el) el.innerHTML = state.theme === "dark" ? MOON_SVG : SUN_SVG;
}

function setTheme(t) {
  state.theme = t;
  document.documentElement.dataset.theme = t;
  localStorage.setItem("playzi-theme", t);
  updateThemeBtn();
  if (state.view === "config") renderConfig();
}

async function loadAll() {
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

function _hasCookiesConfigured() {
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
  _libraryLimit = 100;
  _historyLimit = 100;
  state.config = data.config || state.config;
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
  _lastSeenSyncSuccess = state.syncStatus.lastSuccess || _lastSeenSyncSuccess;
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

async function _enrichMusicRecomDurationsIfNeeded() {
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

async function refreshLists() {
  const preserveConfigForm = state.view === "config";
  applyBootstrap(await api.get("/api/bootstrap"));
  if (!preserveConfigForm) render();
}

async function refreshSection(key, endpoint) {
  const data = await api.get(endpoint);
  if (data.items !== undefined) state[key] = data.items;
  else Object.assign(state, data);
  render();
}

async function refreshSummary() {
  const data = await api.get("/api/state/summary");
  state.downloads = data.downloads?.items || state.downloads;
  state.syncStatus = data.syncStatus || state.syncStatus;
  if (state.view === "downloads") renderDownloads();
  $("#downloadBadge").textContent = state.downloads.filter((d) => !["done", "error", "cancelled"].includes(d.status)).length || "";
}

async function startBackgroundTask(response, message = "Tarea iniciada") {
  if (response?.task?.id) {
    toast(message);
    await refreshSummary();
    return response.task;
  }
  await refreshLists();
  return null;
}

async function doSearch() {
  const q = state.query.trim();
  if (!q) {
    state.results = [];
    if (state.view === "search") renderSearch();
    return;
  }
  if (state.view !== "search") setView("search");
  const isLocalScope = state.searchScope === "local" || state.searchScope === "playlists";
  if (!isLocalScope) renderSearch(true);
  try {
    if (state.searchScope === "local") {
      state.results = state.library.filter((item) => _matchesQuery(item, q)).map((item) => ({ ...item, source: "local", url: item.mediaUrl || item.path }));
      renderSearch();
      return;
    }
    if (state.searchScope === "playlists") {
      state.results = state.playlists.filter((pl) => _matchesQuery(pl, q)).map(playlistResultItem);
      renderSearch();
      return;
    }
    const scope = state.searchScope === "all" ? "" : `&scope=${encodeURIComponent(state.searchScope)}`;
    const filter = (state.searchScope === "music" && state.musicSearchFilter)
      ? `&search_filter=${encodeURIComponent(state.musicSearchFilter)}` : "";
    const limit = `&limit=${encodeURIComponent(searchLimitForScope(state.searchScope))}`;
    const data = await api.get(`/api/search?q=${encodeURIComponent(q)}${scope}${filter}${limit}`);
    state.results = data.items || [];
  } catch (err) {
    toast(err.message);
    state.results = [];
  }
  renderSearch();
}

function _matchesQuery(item, q) {
  const hay = `${item.title || item.name || ""} ${item.channel || ""} ${item.collection || ""}`.toLowerCase();
  return hay.includes(q.toLowerCase());
}

function searchLimitForScope(scope) {
  const configured = Number(state.config?.searchLimit || 0);
  if (scope === "youtube") return configured || 12;
  if (scope === "music") return Math.max(DEFAULT_MUSIC_SEARCH_LIMIT, configured || 0);
  return Math.max(DEFAULT_MUSIC_SEARCH_LIMIT, configured || 0);
}

function playlistResultItem(pl) {
  return {
    id: pl.id,
    url: pl.externalUrl || `playlist:${pl.id}`,
    title: pl.name,
    channel: `${pl.itemCount || pl.items?.length || 0} items`,
    thumbnail: pl.thumbnail || "",
    durationText: pl.importMode === "linked" ? "Vinculada" : "Playlist",
    source: pl.source || "playlist",
    resultType: "playlist",
    playlistId: pl.id,
  };
}

function render() {
  $("#downloadBadge").textContent = state.downloads.filter((d) => !["done", "error", "cancelled"].includes(d.status)).length || "";
  _updatePartyBadge();
  applyShortsVisibility();
  renderAuthStatus();
  if (state.view === "home") renderHome();
  if (state.view === "search") renderSearch();
  if (state.view === "recom") renderRecom();
  if (state.view === "shorts") renderShorts();
  if (state.view === "channels") renderChannels();
  if (state.view === "library") renderLibrary();
  if (state.view === "music") renderMusic();
  if (state.view === "collections") renderCollections();
  if (state.view === "downloads") renderDownloads();
  if (state.view === "history") renderHistory();
  if (state.view === "party") renderParty();
  if (state.view === "config") renderConfig();
  if (state.view === "watch") renderWatch();
  if (state.view === "channel") renderChannelView();
  if (state.view === "artist") renderArtistView();
}

function syncNotice(section) {
  const status = state.syncStatus || {};
  const sectionStatus = status.sections?.[section] || {};
  if (status.running && status.section === section) {
    return `<div class="url-banner" style="margin-bottom:16px"><strong>...</strong><div style="min-width:0;flex:1"><div class="url-banner-title">Actualizando automáticamente</div><div class="url-banner-sub">Playzi está sincronizando esta sección.</div></div></div>`;
  }
  const warning = sectionStatus.warning || (status.section === section ? status.warning : "");
  if (warning) {
    return `<div class="url-banner" style="margin-bottom:16px"><strong>!</strong><div style="min-width:0;flex:1"><div class="url-banner-title">Cookies en cache</div><div class="url-banner-sub">${escapeHtml(warning)}</div></div></div>`;
  }
  if (sectionStatus.lastError) {
    return `<div class="url-banner" style="margin-bottom:16px"><strong>!</strong><div style="min-width:0;flex:1"><div class="url-banner-title">No se pudo sincronizar automáticamente</div><div class="url-banner-sub">${escapeHtml(sectionStatus.lastError)}</div></div></div>`;
  }
  return "";
}

function renderHome() {
  const recent = state.history.filter((item) => item.url || item.target).slice(0, 8);
  const allMusic = _uniqueByUrl([...(state.musicLibrary?.liked || []), ...state.musicRecommendations]);
  const allVideos = _uniqueByUrl([...state.recommendations, ...state.feed]).filter((item) => !_isShort(item));
  const musicLimit = state.homeExpanded.music ? allMusic.length : 8;
  const videosLimit = state.homeExpanded.videos ? allVideos.length : 8;
  const music = allMusic.slice(0, musicLimit);
  const videos = allVideos.slice(0, videosLimit);
  const imported = state.playlists.filter((pl) => pl.externalUrl || pl.importMode !== "local").slice(0, 6);
  const musicMoreBtn = allMusic.length > 8
    ? `<button class="btn btn-ghost btn-sm" type="button" data-home-expand="music">${state.homeExpanded.music ? "Mostrar menos" : `Mostrar más (${allMusic.length})`}</button>`
    : "";
  const videosMoreBtn = allVideos.length > 8
    ? `<button class="btn btn-ghost btn-sm" type="button" data-home-expand="videos">${state.homeExpanded.videos ? "Mostrar menos" : `Mostrar más (${allVideos.length})`}</button>`
    : "";
  $("#view-home").innerHTML = `
    <div class="home-hero">
      <div>
        <span class="section-title">Playzi</span>
        <h1>YouTube + YouTube Music</h1>
        <p>Un inicio para seguir viendo, escuchar música, importar playlists y manejar tu biblioteca local.</p>
      </div>
      <div class="home-actions">
        <button class="btn btn-primary" type="button" data-view-go="search">Buscar</button>
        <button class="btn btn-ghost" type="button" data-open-import-playlist>Importar playlist</button>
        <button class="btn btn-ghost" type="button" id="refreshMusicLibrary">Sincronizar Music</button>
      </div>
    </div>

    ${recent.length ? homeSection("Continuar", recent.map(historyCard).join("")) : ""}
    ${music.length ? homeSection("Música para ti", `<div class="grid">${music.map(videoCard).join("")}</div>`, musicMoreBtn) : ""}
    ${videos.length ? homeSection("Videos y canales", `<div class="grid">${videos.map(videoCard).join("")}</div>`, videosMoreBtn) : ""}
    ${imported.length ? homeSection("Playlists importadas", playlistGrid(imported)) : ""}
    ${state.library.length ? homeSection("Biblioteca local", `<div class="grid">${state.library.slice(0, 8).map(libraryCard).join("")}</div>`) : ""}
  `;
}

function homeSection(title, body, actionHtml = "") {
  return `
    <section class="home-section">
      <div class="section-hdr"><span class="section-title">${escapeHtml(title)}</span>${actionHtml}</div>
      ${body}
    </section>
  `;
}

function renderSearch(loading = false) {
  const root = $("#view-search");
  const q = state.query.trim();
  const direct = isUrl(q);
  const visibleResults = (_shortsEnabled() || direct)
    ? state.results
    : state.results.filter((item) => !_isShort(item));
  root.innerHTML = `
    ${direct ? `
      <div class="url-banner">
        <strong>Link</strong>
        <div style="min-width:0;flex:1">
          <div class="url-banner-title">URL de YouTube detectada</div>
          <div class="url-banner-sub">${escapeHtml(q)}</div>
        </div>
        <button class="btn btn-primary" type="button" data-url-play>▶ Reproducir</button>
        <button class="btn btn-ghost" type="button" data-url-download="video">Descargar</button>
        <button class="btn btn-ghost" type="button" data-url-download="audio">Audio</button>
      </div>` : ""}
    <div class="section-hdr">
      <span class="section-title">${q ? `Resultados para "${escapeHtml(q)}"` : "Buscar"}</span>
      <span class="meta">${loading ? "Buscando..." : `${visibleResults.length} resultados`}</span>
    </div>
    <div class="search-scopes">
      ${[
        ["all", "Todo"],
        ["youtube", "YouTube"],
        ["music", "Music"],
        ["local", "Local"],
        ["playlists", "Playlists"],
      ].map(([value, label]) => `<button class="pill ${state.searchScope === value ? "active" : ""}" type="button" data-search-scope="${value}">${label}</button>`).join("")}
    </div>
    ${state.searchScope === "music" ? `
    <div class="search-scopes" style="margin-top:6px">
      ${[
        ["", "Todo"],
        ["songs", "Canciones"],
        ["artists", "Artistas"],
        ["albums", "Álbumes"],
        ["videos", "Videos"],
        ["playlists", "Listas"],
      ].map(([v, l]) => `<button class="pill ${state.musicSearchFilter === v ? "active" : ""}" type="button" data-music-filter="${v}">${l}</button>`).join("")}
    </div>` : ""}
    ${!q ? empty("Busca por texto o pega una URL", "También puedes agregar canales para mejorar tus recomendaciones locales.") : ""}
    ${q && loading ? empty("Consultando YouTube", "yt-dlp está obteniendo metadata.") : ""}
    ${q && !loading && visibleResults.length === 0 ? empty("Sin resultados", "Prueba otra búsqueda o revisa la URL.") : ""}
    ${visibleResults.length ? searchResultsHtml(visibleResults, direct) : ""}
  `;
}

function searchResultsHtml(items, allowDirectShort = false) {
  const shorts = items.filter(_isShort);
  const regular = items.filter((item) => !_isShort(item));
  const showShortsGroup = (_shortsEnabled() || allowDirectShort) && shorts.length > 0;
  const shouldGroup = regular.some((item) => item.source === "music" && ["track", "video", "artist", "playlist", "album"].includes(item.resultType || ""));
  if (!shouldGroup) {
    const regularHtml = regular.length ? `<div class="grid">${regular.map(videoCard).join("")}</div>` : "";
    const shortsHtml = showShortsGroup ? `
      <section class="search-result-group">
        <div class="section-hdr"><span class="section-title">Shorts</span><span class="meta">${shorts.length}</span></div>
        <div class="grid grid-shorts">${shorts.map(videoCard).join("")}</div>
      </section>` : "";
    return regularHtml + shortsHtml;
  }
  const groups = [
    ["Canciones", regular.filter((item) => item.source === "music" && ["track", "video"].includes(item.resultType || ""))],
    ["Artistas", regular.filter((item) => item.source === "music" && item.resultType === "artist")],
    ["Playlists", regular.filter((item) => item.source === "music" && item.resultType === "playlist")],
    ["Albumes", regular.filter((item) => item.source === "music" && item.resultType === "album")],
    ["YouTube", regular.filter((item) => item.source !== "music")],
  ].filter(([, groupItems]) => groupItems.length);
  const regularHtml = groups.map(([title, groupItems]) => `
    <section class="search-result-group">
      <div class="section-hdr"><span class="section-title">${escapeHtml(title)}</span><span class="meta">${groupItems.length}</span></div>
      <div class="grid">${groupItems.map(videoCard).join("")}</div>
    </section>
  `).join("");
  const shortsHtml = showShortsGroup ? `
    <section class="search-result-group">
      <div class="section-hdr"><span class="section-title">Shorts</span><span class="meta">${shorts.length}</span></div>
      <div class="grid grid-shorts">${shorts.map(videoCard).join("")}</div>
    </section>` : "";
  return regularHtml + shortsHtml;
}

function _isRecommendedMix(item) {
  return item?.resultType === "mix"
    || item?.resultType === "playlist"
    || /[?&]list=/.test(String(item?.url || ""));
}

function _resolveItemChannelUrl(item) {
  if (!item) return "";
  if (item.channelUrl) return item.channelUrl;
  if (item.sourceChannelId) {
    const ch = state.channels.find((c) => c.id === item.sourceChannelId);
    if (ch?.url) return ch.url;
  }
  const url = String(item.url || "");
  const isPlaylist = _isRecommendedMix(item);
  if (!isPlaylist && /(?:youtube\.com\/watch\?v=|youtu\.be\/)/i.test(url)) {
    return url;
  }
  return "";
}

function _isNonChannelPart(part) {
  const lower = String(part || "").trim().toLowerCase();
  if (!lower) return true;
  if ([
    "canción", "cancion", "song", "video", "vídeo", "episodio", "episode",
    "podcast", "álbum", "album", "sencillo", "single", "ep",
  ].includes(lower)) return true;
  if (/^\d{1,2}:\d{2}(:\d{2})?$/.test(lower)) return true;
  if (/^\d{4}$/.test(lower)) return true;
  if (/(visualizaciones|visualización|vistas|views|reproducciones|plays|listeners|oyentes)/i.test(lower)) {
    return true;
  }
  return false;
}

function _splitChannelMeta(raw) {
  const text = String(raw || "").trim();
  if (!text) return { prefix: "", name: "", suffix: "" };
  const parts = text.split(/\s*[•·]\s*/).map((s) => s.trim()).filter(Boolean);
  if (parts.length <= 1) return { prefix: "", name: text, suffix: "" };
  const nameIdx = parts.findIndex((p) => !_isNonChannelPart(p));
  if (nameIdx === -1) return { prefix: "", name: text, suffix: "" };
  const prefixParts = parts.slice(0, nameIdx);
  const suffixParts = parts.slice(nameIdx + 1);
  return {
    prefix: prefixParts.length ? `${prefixParts.join(" • ")} • ` : "",
    name: parts[nameIdx],
    suffix: suffixParts.length ? ` • ${suffixParts.join(" • ")}` : "",
  };
}

function _renderChannelMetaHtml(rawChannelName, resolvedChannelUrl, allowLink) {
  const { prefix, name, suffix } = _splitChannelMeta(rawChannelName);
  const clickable = Boolean(
    allowLink
    && resolvedChannelUrl
    && name
    && !["YouTube", "YouTube Music", "YouTube Mix", "Playlist de YouTube"].includes(name)
  );
  const nameHtml = clickable
    ? `<span class="channel-link" data-watch-channel="${escapeHtml(resolvedChannelUrl)}" data-watch-channel-name="${escapeHtml(name)}" title="Ver canal (YouTube + YT Music)">${escapeHtml(name)}</span>`
    : escapeHtml(name);
  return `${escapeHtml(prefix)}${nameHtml}${escapeHtml(suffix)}`;
}

async function _expandRecomSection(kind) {
  if (kind === "mixes") {
    state.recomExpanded.mixes = !state.recomExpanded.mixes;
    renderRecom();
    return;
  }
  const currentlyExpanded = Boolean(state.recomExpanded[kind]);
  if (currentlyExpanded) {
    state.recomExpanded[kind] = false;
    renderRecom();
    return;
  }
  state.recomExpanded[kind] = true;
  state.recomLoadingMore[kind] = true;
  renderRecom();
  try {
    if (kind === "songs") {
      const res = await api.post("/api/music/recommendations/more");
      if (Array.isArray(res?.items) && res.items.length) {
        state.musicRecommendations = res.items;
        if (res.lastSync) state.musicRecomLastSync = res.lastSync;
      }
    } else if (kind === "videos") {
      const res = await api.post("/api/recommendations/more");
      if (Array.isArray(res?.items) && res.items.length) {
        state.recommendations = res.items;
        if (res.lastSync) state.recommendationsLastSync = res.lastSync;
      }
    }
  } catch (err) {
    toast(err?.message || String(err));
  } finally {
    state.recomLoadingMore[kind] = false;
    renderRecom();
  }
}

function renderRecom() {
  const hasCookies = _hasCookiesConfigured();
  const songsAll = _uniqueByUrl(state.musicRecommendations.filter((item) => !_isRecommendedMix(item)));
  const videosAll = _uniqueByUrl([
    ...state.recommendations.filter((item) => !_isRecommendedMix(item) && !_isShort(item)),
    ...state.feed.filter((item) => !_isShort(item)),
  ]).filter((item) => !_isWatchedVideo(item));
  const mixesAll = _uniqueByUrl([
    ...state.recommendations.filter(_isRecommendedMix),
    ...state.musicRecommendations.filter(_isRecommendedMix),
  ]);

  const INITIAL_LIMIT = 8;
  const songsVisible = state.recomExpanded.songs ? songsAll : songsAll.slice(0, INITIAL_LIMIT);
  const videosVisible = state.recomExpanded.videos ? videosAll : videosAll.slice(0, INITIAL_LIMIT);
  const mixesVisible = state.recomExpanded.mixes ? mixesAll : mixesAll.slice(0, INITIAL_LIMIT);

  const songsMoreLabel = state.recomLoadingMore.songs
    ? "Cargando más..."
    : (state.recomExpanded.songs ? "Mostrar menos" : "Mostrar más");
  const videosMoreLabel = state.recomLoadingMore.videos
    ? "Cargando más..."
    : (state.recomExpanded.videos ? "Mostrar menos" : "Mostrar más");

  $("#view-recom").innerHTML = `
    <div class="section-hdr">
      <span class="section-title">Para ti ${state.recommendationsLastSync ? `<span class="meta" style="font-size:10px;margin-left:8px">· ${escapeHtml(state.recommendationsLastSync)}</span>` : ""}</span>
      <div style="display:flex;gap:8px;align-items:center">
        <button class="btn btn-ghost" type="button" id="refreshAllChannels">Canales</button>
        <button class="btn btn-primary" type="button" id="refreshRecom">Actualizar</button>
      </div>
    </div>
    ${!hasCookies ? `
      <div class="url-banner" style="margin-bottom:20px">
        <strong>⚙</strong>
        <div style="min-width:0;flex:1">
          <div class="url-banner-title">Cookies requeridas</div>
          <div class="url-banner-sub">Ve a Configuración → selecciona tu navegador con sesión de YouTube iniciada.</div>
        </div>
        <button class="btn btn-ghost" type="button" data-view-go="config">Configurar</button>
      </div>` : ""}
    ${hasCookies ? syncNotice("recommendations") : ""}
    ${songsAll.length ? `
      <div class="section-hdr" style="margin-top:4px;margin-bottom:12px">
        <span class="section-title">Canciones para ti <span class="meta" style="font-size:11px;margin-left:6px">${songsAll.length}</span></span>
        <button class="btn btn-ghost btn-sm" type="button" data-recom-expand="songs" ${state.recomLoadingMore.songs ? "disabled" : ""}>${songsMoreLabel}</button>
      </div>
      <div class="grid" style="margin-bottom:28px">${songsVisible.map(videoCard).join("")}</div>
    ` : ""}
    ${videosAll.length ? `
      <div class="section-hdr" style="margin-top:4px;margin-bottom:12px">
        <span class="section-title">Videos para ti <span class="meta" style="font-size:11px;margin-left:6px">${videosAll.length}</span></span>
        <button class="btn btn-ghost btn-sm" type="button" data-recom-expand="videos" ${state.recomLoadingMore.videos ? "disabled" : ""}>${videosMoreLabel}</button>
      </div>
      <div class="grid" style="margin-bottom:28px">${videosVisible.map(videoCard).join("")}</div>
    ` : ""}
    ${mixesAll.length ? `
      <div class="section-hdr" style="margin-top:4px;margin-bottom:12px">
        <span class="section-title">Mixes y playlists para ti <span class="meta" style="font-size:11px;margin-left:6px">${mixesAll.length}</span></span>
        ${mixesAll.length > INITIAL_LIMIT ? `<button class="btn btn-ghost btn-sm" type="button" data-recom-expand="mixes">${state.recomExpanded.mixes ? "Mostrar menos" : "Mostrar más"}</button>` : ""}
      </div>
      <div class="grid" style="margin-bottom:28px">${mixesVisible.map(videoCard).join("")}</div>
    ` : ""}
    ${(!songsAll.length && !videosAll.length && !mixesAll.length)
      ? (hasCookies
        ? empty("Sin feed cargado", "Actualiza recomendaciones o canales para llenar Para ti.")
        : empty("Configura cookies primero", "Necesitas seleccionar el navegador con tu sesión de YouTube."))
      : ""}
  `;
}

function renderShorts() {
  const root = $("#view-shorts");
  if (!root) return;
  if (!_shortsEnabled()) {
    setView("home");
    return;
  }
  const hasCookies = _hasCookiesConfigured();
  const shortsAll = _uniqueByUrl([
    ...state.recommendations.filter(_isShort),
    ...state.feed.filter(_isShort),
  ]);
  root.innerHTML = `
    <div class="section-hdr">
      <span class="section-title">YouTube Shorts <span class="meta" style="font-size:11px;margin-left:6px">${shortsAll.length}</span></span>
      <div style="display:flex;gap:8px;align-items:center">
        <button class="btn btn-ghost" type="button" id="refreshAllChannels">Canales</button>
        <button class="btn btn-primary" type="button" id="refreshRecom">Actualizar</button>
      </div>
    </div>
    ${hasCookies ? syncNotice("recommendations") : ""}
    ${shortsAll.length
      ? `<div class="grid grid-shorts">${shortsAll.map(videoCard).join("")}</div>`
      : empty("Sin Shorts cargados", "Actualiza tus recomendaciones o canales para ver YouTube Shorts aquí.")}
  `;
}

function _uniqueByUrl(items) {
  const seen = new Set();
  const result = [];
  for (const item of items) {
    const key = item?.url || item?.feedId || item?.id;
    if (!key || seen.has(key)) continue;
    seen.add(key);
    result.push(item);
  }
  return result;
}

async function syncChannelSubscriptions({ silent = false } = {}) {
  if (state.syncingSubscriptions) return;
  state.syncingSubscriptions = true;
  if (state.view === "channels") renderChannels();
  try {
    if (!silent) toast("Sincronizando suscripciones de YouTube...");
    const res = await api.post("/api/channels/sync-subscriptions");
    if (Array.isArray(res.items)) state.channels = res.items;
    if (Array.isArray(res.feed)) state.feed = res.feed;
    if (res.lastSync) state.channelsLastSync = res.lastSync;
    if (!res.authenticated) {
      if (!silent) {
        toast("Inicia sesión con tu cuenta de YouTube en Configuración para sincronizar tus suscripciones.");
      }
    } else if (!silent) {
      const synced = Number(res.syncedCount || 0);
      const added = Number(res.addedCount || 0);
      toast(
        synced
          ? `Suscripciones sincronizadas: ${synced} canales${added ? ` (${added} nuevos)` : ""}.`
          : "No se encontraron suscripciones en tu cuenta de YouTube."
      );
    }
  } catch (err) {
    if (!silent) toast(err.message || "Error al sincronizar suscripciones.");
  } finally {
    state.syncingSubscriptions = false;
    render();
  }
}

function renderChannels() {
  const hasCookies = _hasCookiesConfigured();
  const lastSync = state.channelsLastSync || "";
  if (hasCookies && !state.channels.length && !state._channelsAutoSynced && !state.syncingSubscriptions) {
    state._channelsAutoSynced = true;
    queueMicrotask(() => syncChannelSubscriptions({ silent: true }));
  }
  $("#view-channels").innerHTML = `
    <div class="section-hdr">
      <span class="section-title">Canales seguidos ${lastSync ? `<span class="meta" style="font-size:10px;margin-left:8px">· sync: ${escapeHtml(lastSync)}</span>` : ""}</span>
      <div style="display:flex;gap:8px;align-items:center">
        <span class="meta">${state.channels.length} canales</span>
        <button class="btn btn-primary" type="button" id="syncSubscriptionsBtn" ${state.syncingSubscriptions ? "disabled" : ""}>${state.syncingSubscriptions ? "Sincronizando..." : "Sincronizar suscripciones"}</button>
        <button class="btn btn-ghost" type="button" id="refreshAllChannels">Actualizar videos</button>
      </div>
    </div>
    ${!hasCookies ? `
      <div class="url-banner" style="margin-bottom:16px">
        <strong>⚙</strong>
        <div style="min-width:0;flex:1">
          <div class="url-banner-title">Conecta tu cuenta de YouTube</div>
          <div class="url-banner-sub">Ve a Configuración para iniciar sesión y sincronizar automáticamente los canales a los que estás suscrito.</div>
        </div>
        <button class="btn btn-ghost" type="button" data-view-go="config">Configurar</button>
      </div>` : syncNotice("channels")}
    <form class="inline-form" id="channelForm">
      <input class="form-input" name="url" placeholder="@canal o URL del canal" required>
      <input class="form-input" name="name" placeholder="Nombre opcional">
      <button class="btn btn-primary" type="submit">Agregar</button>
    </form>
    ${state.channels.length ? `
    <div class="list-stack">
      ${state.channels.map((c) => {
        const count = state.feed.filter((f) => f.sourceChannelId === c.id).length;
        const subtitle = c.handle || c.url;
        const avatarHtml = c.thumbnail
          ? `<img class="channel-row-avatar" src="${escapeHtml(c.thumbnail)}" alt="" loading="lazy" data-view-channel="${escapeHtml(c.id)}">`
          : `<div class="channel-row-avatar channel-row-avatar-fallback" data-view-channel="${escapeHtml(c.id)}">${escapeHtml((c.name || "?").slice(0, 1).toUpperCase())}</div>`;
        const subBadge = c.syncedFromYoutube ? `<span class="channel-sub-badge">Suscripción YT</span>` : "";
        return `
        <div class="row-card">
          ${avatarHtml}
          <div class="row-main" data-view-channel="${escapeHtml(c.id)}" style="cursor:pointer" title="Ver videos del canal">
            <div class="channel-row-title"><strong>${escapeHtml(c.name)}</strong>${subBadge}</div>
            <span>${escapeHtml(subtitle)}${c.subscriberCount ? ` · ${escapeHtml(c.subscriberCount)}` : ""}</span>
            ${c.error ? `<span class="error-text">${escapeHtml(c.error)}</span>` : `<span>Última sync: ${escapeHtml(c.lastSync || "nunca")}${count ? ` · ${count} videos recientes` : ""}</span>`}
          </div>
          <button class="btn btn-ghost" type="button" data-refresh-channel="${escapeHtml(c.id)}">Actualizar</button>
          <button class="btn btn-danger" type="button" data-delete-channel="${escapeHtml(c.id)}">Eliminar</button>
        </div>`;
      }).join("")}
    </div>` : empty(
      state.syncingSubscriptions ? "Sincronizando tus suscripciones..." : "Sin canales seguidos",
      hasCookies
        ? "Pulsa 'Sincronizar suscripciones' para importar tus canales de YouTube o agrega uno manualmente."
        : "Conecta tu cuenta de YouTube en Configuración o agrega un canal manualmente arriba."
    )}
  `;
}

// Normalize a channel URL like the backend `_videos_url` so we can match it
// against followed channels (state.channels[].url is stored normalized).
function _normalizeChannelUrl(url) {
  let clean = (url || "").trim();
  if (!clean) return "";
  if (!clean.startsWith("http")) clean = "https://www.youtube.com/@" + clean.replace(/^@/, "");
  if (clean.includes("youtube.com") && !/\/(videos|streams|shorts)\/?$/.test(clean)) {
    clean = clean.replace(/\/$/, "") + "/videos";
  }
  return clean;
}

function _extractUcIdFromUrl(url) {
  const m = String(url || "").match(/\/channel\/(UC[A-Za-z0-9_-]{10,})/i);
  return m ? m[1].toLowerCase() : "";
}

function _extractHandleFromUrl(url) {
  const m = String(url || "").match(/\/@([^/?#]+)/i);
  return m ? m[1].toLowerCase() : "";
}

function findFollowedChannel(channelUrl) {
  if (!channelUrl) return null;
  const norm = _normalizeChannelUrl(channelUrl).toLowerCase();
  const bare = channelUrl.replace(/\/$/, "").toLowerCase();
  const targetUc = _extractUcIdFromUrl(channelUrl);
  const targetHandle = _extractHandleFromUrl(channelUrl);
  return state.channels.find((c) => {
    const cu = (c.url || "").toLowerCase();
    if (cu === norm || cu.replace(/\/videos$/, "") === bare) return true;
    if (targetUc) {
      const cUc = (c.channelId || _extractUcIdFromUrl(c.url)).toLowerCase();
      if (cUc && cUc === targetUc) return true;
    }
    if (targetHandle) {
      const cHandle = (c.handle || "").replace(/^@/, "").toLowerCase() || _extractHandleFromUrl(c.url);
      if (cHandle && cHandle === targetHandle) return true;
    }
    return false;
  }) || null;
}

function _followButtonHtml(channelUrl, name) {
  if (!channelUrl) return "";
  const ch = findFollowedChannel(channelUrl);
  if (ch) {
    return `<button class="btn btn-ghost" type="button" data-unfollow-channel="${escapeHtml(ch.id)}">Siguiendo ✓</button>`;
  }
  return `<button class="btn btn-ghost" type="button" data-add-channel="${escapeHtml(channelUrl)}" data-add-channel-name="${escapeHtml(name || "")}">＋ Seguir canal</button>`;
}

// ── Channel view (browse full uploads) ───────────────────────────────────────

const CHANNEL_TABS = [
  ["videos", "Videos"],
  ["streams", "Directos"],
  ["shorts", "Shorts"],
  ["playlists", "Playlists"],
  ["releases", "Lanzamientos"],
  ["music", "YT Music"],
];
let _channelObserver = null;
let _channelLoadId = 0;

async function openChannelView(url, name, tab = "videos", opts = {}) {
  if (!url) return;
  const cv = state.channelView;
  if (cv.url !== url || !opts._autoFallback) {
    cv._fallbackStep = 0;
  }
  cv.url = url;
  cv.name = name || "";
  cv.tab = tab;
  cv.items = [];
  cv.page = 1;
  cv.hasMore = false;
  cv.loading = true;
  cv.meta = null;
  cv.error = "";
  setView("channel");
  renderChannelView();
  await _fetchChannelPage(1);
}

async function _fetchChannelPage(page) {
  const cv = state.channelView;
  const loadId = ++_channelLoadId;
  cv.loading = true;
  try {
    const data = await api.get(`/api/channel?url=${encodeURIComponent(cv.url)}&tab=${encodeURIComponent(cv.tab)}&page=${page}`);
    if (loadId !== _channelLoadId) return;
    cv.meta = data;
    cv.name = data.name || cv.name;
    // Canonical channel URL by UC id so cache keys stay stable between @handle and UC id
    if (data.url) cv.url = data.url;
    cv.page = page;
    cv.hasMore = !!data.hasMore;
    cv.error = data.tabError || "";
    cv.loading = false;
    if (page === 1) {
      cv.items = data.items || [];
      // Dual YouTube + YT Music fallback chain: if Videos is empty, check Directos -> Lanzamientos -> YT Music,
      // staying inside the unified channel view so all tabs (YouTube & YT Music) remain accessible.
      const fallbackOrder = ["videos", "streams", "releases", "music"];
      if (!cv.items.length && cv._fallbackStep < fallbackOrder.length - 1) {
        const curIdx = fallbackOrder.indexOf(cv.tab);
        if (curIdx !== -1 && curIdx === cv._fallbackStep) {
          cv._fallbackStep += 1;
          const nextTab = fallbackOrder[cv._fallbackStep];
          openChannelView(cv.url, cv.name, nextTab, { _autoFallback: true });
          return;
        }
      }
      renderChannelView();
    } else {
      cv.items = [...cv.items, ...(data.items || [])];
      _appendChannelItems(data.items || []);
    }
  } catch (err) {
    if (loadId !== _channelLoadId) return;
    cv.loading = false;
    cv.error = err.message;
    if (page === 1) renderChannelView();
    else _updateChannelSentinel();
  }
}

function renderChannelView() {
  const cv = state.channelView;
  const root = $("#view-channel");
  if (!root) return;
  const meta = cv.meta;
  const avatar = meta?.avatar ? `<img class="channel-avatar" ${thumbAttrs(meta.avatar)}>` : `<div class="channel-avatar channel-avatar--empty"></div>`;
  const subs = meta?.subscriberCount ? `${Number(meta.subscriberCount).toLocaleString()} suscriptores` : "";
  const followBtn = meta ? (meta.alreadyFollowed
    ? `<button class="btn btn-ghost" type="button" data-unfollow-channel="${escapeHtml(meta.followedChannelId || "")}">Siguiendo ✓</button>`
    : `<button class="btn btn-primary" type="button" data-add-channel="${escapeHtml(meta.url || cv.url)}" data-add-channel-name="${escapeHtml(cv.name)}">＋ Seguir canal</button>`) : "";
  const visibleTabs = CHANNEL_TABS.filter(([key]) => key !== "shorts" || _shortsEnabled());
  const visibleItems = cv.tab === "videos"
    ? cv.items.filter((item) => !_isShort(item))
    : cv.items;
  root.innerHTML = `
    <div class="channel-header">
      ${avatar}
      <div class="channel-header-info">
        <h2 class="channel-name">${escapeHtml(cv.name || "Canal")}</h2>
        <div class="meta">${escapeHtml(meta?.handle || "")}${meta?.handle && subs ? " · " : ""}${escapeHtml(subs)}</div>
      </div>
      <div style="display:flex;gap:8px;margin-left:auto">
        ${followBtn}
        <button class="btn btn-ghost" type="button" id="backToChannels">← Volver</button>
      </div>
    </div>
    <div class="channel-tabs">
      ${visibleTabs.map(([key, label]) => `<button class="channel-tab ${key === cv.tab ? "active" : ""}" type="button" data-channel-tab="${key}">${label}</button>`).join("")}
    </div>
    <div id="channelGrid" class="grid${cv.tab === "shorts" ? " grid-shorts" : ""}">
      ${visibleItems.length ? visibleItems.map(videoCard).join("") : (cv.loading ? _skeletonCards(8) : "")}
    </div>
    ${(!cv.loading && !visibleItems.length) ? empty(cv.error ? "Sin contenido" : "Sin videos", cv.error || "Este canal no tiene contenido en esta pestaña.") : ""}
    <div id="channelSentinel" class="channel-sentinel">${cv.loading && visibleItems.length ? `<span class="spinner"></span>` : ""}</div>
  `;
  const back = $("#backToChannels");
  if (back) back.onclick = () => setView("channels");
  root.querySelectorAll("[data-channel-tab]").forEach((btn) => {
    btn.onclick = () => {
      if (btn.dataset.channelTab === cv.tab) return;
      openChannelView(cv.url, cv.name, btn.dataset.channelTab);
    };
  });
  _setupChannelObserver();
}

function _skeletonCards(n) {
  return Array.from({ length: n }, () => `
    <article class="card card--skeleton">
      <div class="thumb skeleton-box"></div>
      <div class="card-body">
        <div class="skeleton-line" style="width:90%"></div>
        <div class="skeleton-line" style="width:55%"></div>
      </div>
    </article>`).join("");
}

function _appendChannelItems(items) {
  const grid = $("#channelGrid");
  const filtered = state.channelView.tab === "videos" ? items.filter((item) => !_isShort(item)) : items;
  if (grid && filtered.length) grid.insertAdjacentHTML("beforeend", filtered.map(videoCard).join(""));
  _updateChannelSentinel();
}

function _updateChannelSentinel() {
  const sentinel = $("#channelSentinel");
  if (sentinel) sentinel.innerHTML = state.channelView.loading ? `<span class="spinner"></span>` : "";
}

function _setupChannelObserver() {
  if (_channelObserver) _channelObserver.disconnect();
  const sentinel = $("#channelSentinel");
  if (!sentinel) return;
  _channelObserver = new IntersectionObserver((entries) => {
    const cv = state.channelView;
    if (entries.some((e) => e.isIntersecting) && cv.hasMore && !cv.loading && state.view === "channel") {
      _updateChannelSentinel();
      _fetchChannelPage(cv.page + 1).then(_updateChannelSentinel);
    }
  }, { rootMargin: "600px" });
  _channelObserver.observe(sentinel);
}

// ── Artist view (YT Music) ────────────────────────────────────────────────────

async function openArtistView(channelId, name) {
  if (!channelId) return;
  const url = channelId.startsWith("http")
    ? channelId
    : `https://www.youtube.com/channel/${channelId}`;
  await openChannelView(url, name, "music");
}

async function _legacyOpenArtistView(channelId, name) {
  if (!channelId) return;
  const av = state.artistView;
  av.channelId = channelId;
  av.name = name || "";
  av.data = null;
  av.loading = true;
  av.error = "";
  setView("artist");
  renderArtistView();
  try {
    const data = await api.get(`/api/music/artist?channel_id=${encodeURIComponent(channelId)}`);
    if (state.artistView.channelId !== channelId) return;
    av.data = data;
    av.name = data.name || av.name;
    av.loading = false;
  } catch (err) {
    if (state.artistView.channelId !== channelId) return;
    av.loading = false;
    av.error = err.message;
  }
  renderArtistView();
}

function renderArtistView() {
  const av = state.artistView;
  const root = $("#view-artist");
  if (!root) return;
  const d = av.data;
  if (av.loading) {
    root.innerHTML = `
      <div class="channel-header">
        <div class="channel-avatar channel-avatar--empty skeleton-box"></div>
        <div class="channel-header-info"><h2 class="channel-name">${escapeHtml(av.name || "Artista")}</h2></div>
      </div>
      <div class="grid">${_skeletonCards(8)}</div>`;
    return;
  }
  if (!d) {
    root.innerHTML = `
      <div class="section-hdr">
        <span class="section-title">${escapeHtml(av.name || "Artista")}</span>
        <button class="btn btn-ghost" type="button" id="backFromArtist">← Volver</button>
      </div>
      ${empty("Error", av.error || "No se pudo cargar el artista.")}`;
    const b = $("#backFromArtist");
    if (b) b.onclick = () => setView("music");
    return;
  }
  const songRows = (d.songs || []).map((song, i) => `
    <div class="queue-item" data-artist-play="${i}">
      <span class="queue-idx">${i + 1}</span>
      ${song.thumbnail ? `<img class="queue-thumb" ${thumbAttrs(song.thumbnail)}>` : `<div class="queue-thumb"></div>`}
      <div class="queue-info">
        <div class="queue-title">${escapeHtml(song.title)}</div>
        <div class="queue-meta">${escapeHtml(song.channel || "")} · ${escapeHtml(song.durationText || "")}</div>
      </div>
    </div>`).join("");
  const releaseCard = (rel) => `
    <article class="card">
      <div class="thumb">${rel.thumbnail ? `<img ${thumbAttrs(rel.thumbnail)}>` : ""}<span class="duration">${escapeHtml(rel.durationText || "")}</span></div>
      <div class="card-body">
        <div class="card-title">${escapeHtml(rel.title)}</div>
        <div class="meta">${escapeHtml(rel.channel || "")}</div>
      </div>
      <div class="card-actions">
        <button class="btn btn-primary" type="button" data-album-play="${escapeHtml(rel.url)}">▶ Reproducir</button>
      </div>
    </article>`;
  const relatedCard = (a) => `
    <article class="card">
      <div class="thumb">${a.thumbnail ? `<img ${thumbAttrs(a.thumbnail)}>` : ""}</div>
      <div class="card-body">
        <div class="card-title">${escapeHtml(a.title)}</div>
        <div class="meta">${escapeHtml(a.channel || "")}</div>
      </div>
      <div class="card-actions">
        <button class="btn btn-ghost" type="button" data-open-artist="${escapeHtml(a.id)}" data-open-artist-name="${escapeHtml(a.title)}">Ver artista</button>
      </div>
    </article>`;
  root.innerHTML = `
    <div class="channel-header">
      ${d.thumbnail ? `<img class="channel-avatar" ${thumbAttrs(d.thumbnail)}>` : `<div class="channel-avatar channel-avatar--empty"></div>`}
      <div class="channel-header-info">
        <h2 class="channel-name">${escapeHtml(d.name)}</h2>
        <div class="meta">${escapeHtml(d.subscriberCount ? `${d.subscriberCount} suscriptores` : "Artista · YT Music")}</div>
      </div>
      <div style="display:flex;gap:8px;margin-left:auto">
        ${d.songs?.length ? `<button class="btn btn-primary" type="button" data-artist-play="0">▶ Reproducir top</button>` : ""}
        <button class="btn btn-ghost" type="button" id="backFromArtist">← Volver</button>
      </div>
    </div>
    ${d.songs?.length ? `<section class="artist-section"><div class="section-hdr"><span class="section-title">Canciones top</span></div><div class="list-stack">${songRows}</div></section>` : ""}
    ${d.albums?.length ? `<section class="artist-section"><div class="section-hdr"><span class="section-title">Álbumes</span></div><div class="grid">${d.albums.map(releaseCard).join("")}</div></section>` : ""}
    ${d.singles?.length ? `<section class="artist-section"><div class="section-hdr"><span class="section-title">Singles</span></div><div class="grid">${d.singles.map(releaseCard).join("")}</div></section>` : ""}
    ${d.related?.length ? `<section class="artist-section"><div class="section-hdr"><span class="section-title">Artistas similares</span></div><div class="grid">${d.related.map(relatedCard).join("")}</div></section>` : ""}
  `;
  const back = $("#backFromArtist");
  if (back) back.onclick = () => setView("music");
}

function _refreshAfterFollowChange() {
  if (state.view === "watch") {
    _updateWatchMeta();
  } else if (state.view === "channel" && state.channelView.meta) {
    // Recalcular seguimiento contra state.channels (meta del backend quedo stale)
    const meta = state.channelView.meta;
    const followed = findFollowedChannel(meta.url || state.channelView.url);
    meta.alreadyFollowed = !!followed;
    meta.followedChannelId = followed?.id || null;
    renderChannelView();
  }
}

function renderLibrary() {
  const visible = state.library.slice(0, _libraryLimit);
  const hasMore = state.library.length > _libraryLimit;
  $("#view-library").innerHTML = `
    <div class="section-hdr"><span class="section-title">Biblioteca</span><span class="meta">${state.library.length} archivos</span></div>
    ${visible.length ? `<div class="grid">${visible.map(libraryCard).join("")}</div>` : empty("Biblioteca vacía", "Los archivos descargados aparecerán aquí.")}
    ${hasMore ? `<div style="text-align:center;padding:16px 0"><button class="btn btn-ghost" type="button" data-action="library-load-more">Ver más (${state.library.length - _libraryLimit} restantes)</button></div>` : ""}
  `;
}

async function _pollTask(taskId, maxTicks = 600) {
  // Poll a background task until it finishes; returns the final task or null.
  if (!taskId) return null;
  for (let i = 0; i < maxTicks; i++) {
    await new Promise((r) => setTimeout(r, 2000));
    let task;
    try {
      task = await api.get(`/api/tasks/${taskId}`);
    } catch (_) { continue; }
    if (task.status === "done" || task.status === "error") return task;
  }
  return null;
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

async function openConnectedAccountModal() {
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
async function startLoginFlow() {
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
async function _autoTriggerMusicSync() {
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

function renderAuthStatus() {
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

function _musicAuthBanner() {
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

function renderMusic() {
  const hasCookies = _hasCookiesConfigured();
  const expired = state.musicAuthState === "expired";
  const local = state.library.filter((item) => item.kind === "audio" || ["MP3", "OPUS", "M4A"].includes(String(item.format || "").toUpperCase()));
  const musicMixes = _uniqueByUrl(state.musicRecommendations.filter(_isRecommendedMix));
  const musicTracks = _uniqueByUrl(state.musicRecommendations.filter((item) => !_isRecommendedMix(item)));
  $("#view-music").innerHTML = `
    <div class="section-hdr">
      <span class="section-title">YT Music — Recomendadas ${state.musicRecomLastSync ? `<span class="meta" style="font-size:10px;margin-left:6px">· ${escapeHtml(state.musicRecomLastSync)}</span>` : ""}</span>
      <button class="btn btn-primary" type="button" id="refreshMusicRecom">Actualizar</button>
    </div>
    ${!hasCookies ? `<div class="url-banner" style="margin-bottom:16px"><strong>⚙</strong><div style="min-width:0;flex:1"><div class="url-banner-title">Cookies requeridas</div><div class="url-banner-sub">Configura el navegador en Configuración.</div></div><button class="btn btn-ghost" type="button" data-view-go="config">Configurar</button></div>` : ""}
    ${_musicAuthBanner()}
    ${hasCookies && !expired ? syncNotice("musicRecommendations") : ""}
    ${!expired && musicMixes.length ? `
      <div class="section-hdr" style="margin-top:4px;margin-bottom:12px">
        <span class="section-title">Mixes y playlists para ti</span>
        <span class="meta">${musicMixes.length} mixes</span>
      </div>
      <div class="grid" style="margin-bottom:28px">${musicMixes.map(videoCard).join("")}</div>
    ` : ""}
    ${expired
      ? `<div style="margin-bottom:32px">${empty("Contenido no personalizado", "Inicia sesión arriba para cargar tus recomendaciones reales.")}</div>`
      : musicTracks.length
      ? `<div class="grid" style="margin-bottom:32px">${musicTracks.map(videoCard).join("")}</div>`
      : (!musicMixes.length && hasCookies) ? `<div style="margin-bottom:32px">${
          state.musicRecomLastSync
            ? empty("Sin recomendaciones", "El sync no devolvió contenido. Intenta de nuevo con Actualizar.")
            : empty("Recomendaciones no cargadas", "Haz clic en Actualizar para cargar tu feed de YouTube Music.")
        }</div>` : ""}

    <div class="section-hdr" style="margin-top:8px">
      <span class="section-title">Mis Playlists ${state.musicPlaylistsLastSync ? `<span class="meta" style="font-size:10px;margin-left:6px">· ${escapeHtml(state.musicPlaylistsLastSync)}</span>` : ""}</span>
      <button class="btn btn-ghost" type="button" id="refreshMusicPlaylists">Actualizar</button>
    </div>
    ${hasCookies ? syncNotice("musicPlaylists") : ""}
    ${state.musicPlaylists.length
      ? `<div class="collection-grid" style="margin-bottom:32px">
          ${state.musicPlaylists.map((p) => `
            <div style="position:relative">
              <button class="collection-card" type="button" data-music-playlist="${escapeHtml(p.url)}" data-music-playlist-title="${escapeHtml(p.title)}" style="width:100%">
                ${p.thumbnail ? `<img src="${escapeHtml(thumbSrc(p.thumbnail))}" style="width:38px;height:38px;border-radius:8px;object-fit:cover" data-hide-on-error="1">` : `<span>♪</span>`}
                <strong>${escapeHtml(p.title)}</strong>
                <small>${p.count ? `${escapeHtml(p.count)} canciones` : "Playlist"}</small>
              </button>
              <button class="btn btn-ghost playlist-card-dl" type="button"
                data-download-playlist-url="${escapeHtml(p.url)}"
                data-download-playlist-title="${escapeHtml(p.title)}"
                data-download-playlist-count="${escapeHtml(p.count || "")}"
                title="Descargar playlist">⬇</button>
            </div>`).join("")}
         </div>`
      : hasCookies ? `<div style="margin-bottom:32px">${empty("Sin playlists", "Playzi las cargará automáticamente cuando el sync termine.")}</div>` : ""}

    <div class="section-hdr" style="margin-top:8px">
      <span class="section-title">Biblioteca local</span>
      <span class="meta">${local.length} audios</span>
    </div>
    ${local.length ? `<div class="grid">${local.map(libraryCard).join("")}</div>` : empty("Sin música guardada", "Descarga como Audio para llenar esta sección.")}
  `;
}

function renderDownloads() {
  const activeCount = state.downloads.filter((d) => !["done", "error", "cancelled"].includes(d.status)).length;
  const finishedCount = state.downloads.length - activeCount;

  // Group downloads by batchId while preserving display order.
  const entries = [];
  const batchMap = new Map();
  for (const item of state.downloads) {
    if (item.batchId) {
      let group = batchMap.get(item.batchId);
      if (!group) {
        group = { batchId: item.batchId, title: item.batchTitle || item.collection || "Playlist", items: [] };
        batchMap.set(item.batchId, group);
        entries.push({ type: "batch", group });
      }
      group.items.push(item);
    } else {
      entries.push({ type: "single", item });
    }
  }

  const bodyHtml = entries.map((entry) => {
    if (entry.type === "single") return downloadItem(entry.item);
    const { batchId, title, items } = entry.group;
    const total = items.length;
    const done = items.filter((i) => i.status === "done").length;
    const failed = items.filter((i) => i.status === "error").length;
    const cancelled = items.filter((i) => i.status === "cancelled").length;
    const active = total - done - failed - cancelled;
    const avgPct = total
      ? Math.round(items.reduce((acc, i) => acc + (i.status === "done" ? 100 : Number(i.progress || 0)), 0) / total)
      : 0;
    const statusParts = [`${done}/${total} completadas`];
    if (active > 0) statusParts.push(`${active} en curso`);
    if (failed > 0) statusParts.push(`${failed} con error`);
    if (cancelled > 0) statusParts.push(`${cancelled} canceladas`);

    return `
      <details class="dl-batch" ${active > 0 ? "open" : ""}>
        <summary class="dl-batch-summary">
          <div class="dl-batch-hdr">
            <div class="dl-info">
              <div class="dl-batch-title">♫ ${escapeHtml(title)}</div>
              <div class="dl-batch-meta">${escapeHtml(statusParts.join(" · "))}</div>
            </div>
            <div style="display:flex;align-items:center;gap:8px;flex-shrink:0">
              <span class="dl-status">${avgPct}%</span>
              ${active > 0 ? `<button class="btn btn-ghost" type="button" data-cancel-batch="${escapeHtml(batchId)}" style="padding:4px 9px;font-size:11.5px">Cancelar lote</button>` : ""}
            </div>
          </div>
          <div class="track"><div class="fill" style="width:${avgPct}%"></div></div>
        </summary>
        <div class="dl-batch-list">
          ${items.map(downloadItem).join("")}
        </div>
      </details>
    `;
  }).join("");

  $("#view-downloads").innerHTML = `
    <div class="section-hdr">
      <span class="section-title">Descargas</span>
      <div style="display:flex;gap:8px;align-items:center">
        <span class="meta">${state.downloads.length} tareas${activeCount ? ` · ${activeCount} activas` : ""}</span>
        ${finishedCount > 0 ? `<button class="btn btn-ghost" type="button" data-clear-downloads style="padding:5px 10px;font-size:12px">Limpiar terminadas</button>` : ""}
      </div>
    </div>
    ${state.downloads.length ? bodyHtml : empty("Sin descargas", "Inicia una descarga desde Buscar, Para ti, YT Music o Playlists.")}
  `;
}

function playlistGrid(playlists) {
  return `
    <div class="collection-grid">
      ${playlists.map((pl) => `
        <div style="position:relative">
          <button class="collection-card" type="button" data-playlist-id="${escapeHtml(pl.id)}" style="width:100%">
            ${pl.thumbnail ? `<img class="collection-thumb" ${thumbAttrs(pl.thumbnail)}>` : `<span>▶</span>`}
            <strong>${escapeHtml(pl.name)}</strong>
            <small>${Number(pl.itemCount || pl.items?.length || 0)} items · ${escapeHtml(sourceLabel(pl.source || "playzi"))}${pl.importMode === "linked" ? " · vinculada" : ""}</small>
          </button>
          ${pl.importMode === "linked" ? `<button class="btn btn-ghost" type="button" data-sync-playlist="${escapeHtml(pl.id)}" style="position:absolute;top:8px;left:8px;padding:3px 7px;font-size:11px" title="Sincronizar">Sync</button>` : ""}
          <button class="btn btn-ghost" type="button" data-download-playlist-id="${escapeHtml(pl.id)}" style="position:absolute;top:8px;right:38px;padding:3px 7px;font-size:11px" title="Descargar playlist">⬇</button>
          <button class="btn btn-danger" type="button" data-delete-playlist="${escapeHtml(pl.id)}" style="position:absolute;top:8px;right:8px;padding:3px 7px;font-size:11px" title="Eliminar playlist">✕</button>
        </div>`).join("")}
      ${playlists.length === 0 ? `<p class="meta" style="padding:8px 0">Sin playlists. Crea una, importa una o usa "+ Lista" en cualquier video.</p>` : ""}
    </div>
  `;
}

function renderCollections() {
  $("#view-collections").innerHTML = `
    <div class="section-hdr">
      <span class="section-title">Playlists</span>
      <div style="display:flex;gap:8px;align-items:center">
        <span class="meta">${state.playlists.length} playlists</span>
        <button class="btn btn-primary" type="button" data-open-import-playlist>Importar</button>
      </div>
    </div>
    <form class="inline-form" id="playlistForm">
      <input class="form-input" name="name" placeholder="Nueva playlist..." required>
      <button class="btn btn-primary" type="submit">Crear</button>
    </form>
    ${playlistGrid(state.playlists)}
    <hr style="margin:24px 0; border-color: var(--br)">
    <div class="section-hdr"><span class="section-title">Colecciones (descargados)</span><span class="meta">${state.collections.length} colecciones</span></div>
    <form class="inline-form" id="collectionForm">
      <input class="form-input" name="name" placeholder="Nueva colección" required>
      <button class="btn btn-primary" type="submit">Crear</button>
    </form>
    <div class="collection-grid">
      ${state.collections.map((c) => `
        <div style="position:relative">
          <button class="collection-card" type="button" data-collection="${escapeHtml(c.name)}" style="width:100%">
            <span>▥</span>
            <strong>${escapeHtml(c.name)}</strong>
            <small>${Number(c.count || 0)} archivos</small>
          </button>
          <button class="btn btn-danger" type="button" data-delete-collection="${escapeHtml(c.id)}" style="position:absolute;top:8px;right:8px;padding:3px 7px;font-size:11px" title="Eliminar colección">✕</button>
        </div>`).join("")}
    </div>
  `;
}

function historyCard(item) {
  const url = item.url || item.target || "";
  const isRemoteUrl = /^https?:\/\//i.test(item.url || "");
  const canPlay = Boolean(url);
  const thumb = item.thumbnail || deriveThumbnail(url);
  return `
    <div class="hist-item hist-item--rich">
      ${thumb ? `<img class="mini-thumb" ${thumbAttrs(thumb)}>` : `<div class="mini-thumb mini-thumb--empty"></div>`}
      <div class="hist-info">
        <div class="hist-title">${escapeHtml(item.title || item.target || item.url || "Sin titulo")}</div>
        <div class="meta">
          <span class="tag">${escapeHtml(actionLabel(item.action || item.kind || "evento"))}</span>
          <span class="tag tag-muted">${escapeHtml(sourceLabel(item.source || ""))}</span>
          ${escapeHtml(item.channel || item.player || "")} ${escapeHtml(item.date || item.createdAt || "")}
        </div>
      </div>
      <div class="hist-actions">
        ${canPlay ? `<button class="btn btn-primary" type="button" data-history-play="${escapeHtml(url)}" data-history-title="${escapeHtml(item.title || "")}">▶ Reproducir</button>` : ""}
        ${isRemoteUrl ? `<button class="btn btn-ghost" type="button" data-download-history="audio" data-history-id="${escapeHtml(item.id)}">Audio</button>` : ""}
        ${isRemoteUrl ? `<button class="btn btn-ghost" type="button" data-add-history-playlist="${escapeHtml(item.id)}">+ Lista</button>` : ""}
        ${isRemoteUrl ? `<a class="btn btn-ghost" href="${escapeHtml(item.url)}" target="_blank" rel="noopener noreferrer">Abrir</a>` : ""}
        <button class="btn btn-danger" type="button" data-delete-history="${escapeHtml(item.id)}">Eliminar</button>
      </div>
    </div>
  `;
}

function renderHistory() {
  const visible = state.history.slice(0, _historyLimit);
  const hasMore = state.history.length > _historyLimit;
  $("#view-history").innerHTML = `
    <div class="section-hdr"><span class="section-title">Historial</span><span class="meta">${state.history.length} eventos</span></div>
    <div class="history-list">
      ${visible.length ? visible.map(historyCard).join("") : empty("Sin historial", "Las descargas y reproducciones aparecerán aquí.")}
    </div>
    ${hasMore ? `<div style="text-align:center;padding:16px 0"><button class="btn btn-ghost" type="button" data-action="history-load-more">Ver más (${state.history.length - _historyLimit} restantes)</button></div>` : ""}
  `;
}

function sourceLabel(source) {
  return ({ youtube: "YouTube", music: "YT Music", local: "Local", playzi: "Playzi", playlist: "Playlist" }[source] || source || "Playzi");
}

function actionLabel(action) {
  return ({ play: "Reproducción", download: "Descarga", import: "Importación", sync: "Sync", playlist: "Playlist" }[action] || action);
}

function _formatUpdateStatusHtml() {
  if (!IS_TAURI) return "";
  const u = state.updateStatus || {};
  const curVer = u.currentVersion ? `v${escapeHtml(u.currentVersion)}` : "Desconocida";
  const latestVer = u.latestVersion ? `v${escapeHtml(u.latestVersion)}` : "";
  const busy = u.status === "checking" || u.status === "downloading" || u.status === "installing";
  let msg = "Las actualizaciones se revisan e instalan automáticamente al iniciar.";
  if (u.status === "checking") msg = "Buscando nuevas versiones en GitHub Releases...";
  else if (u.status === "up-to-date") msg = `Tienes la última versión disponible (${curVer}).`;
  else if (u.status === "available") msg = `Nueva versión ${latestVer} disponible. Preparando descarga...`;
  else if (u.status === "downloading") msg = `Descargando ${latestVer} (${Math.round(u.progress || 0)}%)...`;
  else if (u.status === "installing") msg = `Instalando ${latestVer}... La aplicación se reiniciará automáticamente.`;
  else if (u.status === "error") msg = `Error al revisar actualizaciones: ${escapeHtml(u.error || "desconocido")}`;

  const progressBar = u.status === "downloading" ? `
    <div style="margin-top:10px;height:6px;background:var(--bg3);border-radius:999px;overflow:hidden">
      <div style="height:100%;width:${Math.min(100, Math.max(0, Number(u.progress || 0)))}%;background:var(--accent);transition:width .2s ease"></div>
    </div>` : "";

  return `
    <div class="config-panel">
      <div class="config-card-hdr"><span class="section-title">Actualizaciones</span></div>
      <div style="display:flex;align-items:center;justify-content:space-between;gap:12px;flex-wrap:wrap">
        <div>
          <div style="font-weight:600;margin-bottom:4px">Playzi ${curVer}</div>
          <div style="font-size:13px;color:var(--tx2)">${msg}</div>
        </div>
        <button type="button" class="btn btn-primary" data-action="check-app-updates" ${busy ? "disabled" : ""}>
          ${busy ? "Actualizando..." : "Buscar actualizaciones"}
        </button>
      </div>
      ${progressBar}
    </div>
  `;
}

async function checkForAppUpdates() {
  if (!IS_TAURI) return;
  try {
    const status = await api.post("/api/update/check", { autoInstall: true });
    state.updateStatus = status;
    if (state.view === "config") renderConfig();
  } catch (err) {
    toast(err?.message || String(err));
  }
}

function renderConfig() {
  const c = state.config || {};
  const playbackQuality = c.playbackQuality || "best";
  const queuePrefetchCount = Number.isFinite(Number(c.queuePrefetchCount)) ? Number(c.queuePrefetchCount) : 1;
  const queuePrefetchDelaySecs = Number.isFinite(Number(c.queuePrefetchDelaySecs)) ? Number(c.queuePrefetchDelaySecs) : 30;
  const curColor = document.documentElement.dataset.color || "pink";
  const updateCardHtml = _formatUpdateStatusHtml();
  $("#view-config").innerHTML = `
    <div class="config-layout">
      <div class="config-top-row${updateCardHtml ? "" : " config-top-row--single"}">
        ${updateCardHtml}
        <div class="config-panel">
          <div class="config-card-hdr"><span class="section-title">Apariencia</span></div>
          <div style="display:flex;align-items:flex-start;justify-content:space-between;gap:18px;flex-wrap:wrap">
            <div>
              <div class="section-title" style="margin-bottom:10px">Tema</div>
              <div style="display:flex;gap:8px">
                <button type="button" class="btn ${state.theme === "dark" ? "btn-primary" : "btn-ghost"}" data-set-theme="dark" style="gap:7px">${MOON_SVG} Oscuro</button>
                <button type="button" class="btn ${state.theme === "light" ? "btn-primary" : "btn-ghost"}" data-set-theme="light" style="gap:7px">${SUN_SVG} Claro</button>
              </div>
            </div>
            <div>
              <div class="section-title" style="margin-bottom:10px">Color de acento</div>
              <div style="display:flex;gap:14px;flex-wrap:wrap">
                ${COLOR_PRESETS.map(([id, label]) => `
                  <div style="display:flex;flex-direction:column;align-items:center;gap:6px">
                    <button class="color-dot${curColor === id ? " active" : ""}" data-color-preset="${id}" style="width:36px;height:36px"></button>
                    <span style="font-size:11px;color:var(--tx2)">${label}</span>
                  </div>`).join("")}
              </div>
            </div>
          </div>
        </div>
      </div>

      <form class="config-form-layout" id="configForm">
        <div class="config-panel">
          <div class="config-card-hdr"><span class="section-title">Configuración general</span></div>
          <div class="edit-config">
            <label>MEDIA_ROOT<input class="form-input" name="mediaRoot" value="${escapeHtml(c.mediaRoot || "")}"></label>
            <label>Reproductor por defecto
              <select class="form-input" name="defaultPlayer">
                <option value="mpv" ${c.defaultPlayer === "mpv" ? "selected" : ""}>mpv</option>
                <option value="vlc" ${c.defaultPlayer === "vlc" ? "selected" : ""}>VLC</option>
              </select>
            </label>
            <label>Ruta mpv<input class="form-input" name="mpvPath" value="${escapeHtml(c.players?.mpv || "")}"></label>
            <label>Ruta VLC<input class="form-input" name="vlcPath" value="${escapeHtml(c.players?.vlc || "")}"></label>
            <label>Ruta ffmpeg<input class="form-input" name="ffmpegPath" value="${escapeHtml(c.ffmpeg || "")}"></label>
            <label>Formato audio
              <select class="form-input" name="audioFormat">
                ${["opus", "mp3", "m4a"].map((fmt) => `<option value="${fmt}" ${c.audioFormat === fmt ? "selected" : ""}>${fmt}</option>`).join("")}
              </select>
            </label>
            <label>Calidad reproducción
              <select class="form-input" name="playbackQuality">
                ${["best", "2160p", "1440p", "1080p", "720p", "480p", "360p"].map((q) => `<option value="${q}" ${playbackQuality === q ? "selected" : ""}>${q}</option>`).join("")}
              </select>
            </label>
            <label>Límite búsqueda<input class="form-input" name="searchLimit" type="number" min="1" max="50" value="${escapeHtml(c.searchLimit || 12)}"></label>
            <label>Navegador para cookies automáticas
              <select class="form-input" name="cookiesBrowser">
                ${["", "playzi", "dia", "zen", "firefox", "chrome", "edge", "brave", "chromium", "opera", "opera-gx", "vivaldi"].map((b) => {
                  const labels = {
                    "": "Ninguno",
                    playzi: "Navegador predeterminado (automático)",
                    dia: "Dia",
                    zen: "Zen Browser",
                    firefox: "Firefox",
                    chrome: "Chrome",
                    edge: "Edge",
                    brave: "Brave",
                    chromium: "Chromium",
                    opera: "Opera",
                    "opera-gx": "Opera GX",
                    vivaldi: "Vivaldi",
                  };
                  return `<option value="${b}" ${(c.cookiesBrowser || "") === b ? "selected" : ""}>${labels[b] || b}</option>`;
                }).join("")}
              </select>
            </label>
            <label>Archivo cookies.txt (alternativo; carpeta cookies/ de Playzi)
              <input class="form-input" name="cookiesFile" value="${escapeHtml(c.cookiesFile || "")}" placeholder="C:\\ruta\\cookies.txt">
            </label>
          </div>
          <div class="config-toggles-grid">
            <label class="config-toggle">
              <input type="checkbox" name="volumeNormalization" ${c.volumeNormalization !== false ? "checked" : ""}>
              <div>
                <div class="config-toggle-title">Normalizar volumen (estilo YouTube)</div>
                <div class="config-toggle-sub">Nivela automáticamente canciones y videos muy fuertes usando la referencia de sonoridad de YouTube (-14 LUFS) para mantener un volumen parejo.</div>
              </div>
            </label>
            <label class="config-toggle">
              <input type="checkbox" name="showShorts" ${c.showShorts ? "checked" : ""}>
              <div>
                <div class="config-toggle-title">Mostrar sección de YouTube Shorts</div>
                <div class="config-toggle-sub">Por defecto los Shorts se ocultan y se separan de los videos normales. Activa esta opción para ver la sección de Shorts.</div>
              </div>
            </label>
          </div>
        </div>

        <div class="config-side-stack">
          <div class="config-panel">
            <div class="config-card-hdr"><span class="section-title">Caché de cola</span></div>
            <div class="edit-config">
              <label>Videos en cola a cachear
                <input class="form-input" name="queuePrefetchCount" type="number" min="0" max="10" value="${escapeHtml(queuePrefetchCount)}">
              </label>
              <label>Inicio de caché (segundos)
                <input class="form-input" name="queuePrefetchDelaySecs" type="number" min="0" max="600" value="${escapeHtml(queuePrefetchDelaySecs)}">
              </label>
            </div>
            <div class="config-field-hint">
              Precarga por adelantado las peticiones de los próximos videos en cola (0 para desactivar). Los videos añadidos a la cola durante la reproducción esperan 5 segundos antes de cachearse para evitar precargar elementos sumados por error.
            </div>
          </div>

          <div class="config-panel">
            <div class="config-card-hdr">
              <span class="section-title">Integración con Discord</span>
              <div style="display:flex;align-items:center;gap:8px">
                ${(() => {
                  const d = state.discord || {};
                  if (!c.discordEnabled) return `<span class="party-pill">Desactivado</span>`;
                  if (d.connected) {
                    const label = d.globalName || d.username || "Conectado";
                    return `<span class="party-pill party-pill--ok">Conectado: ${escapeHtml(label)}</span>`;
                  }
                  if (d.configured === false) return `<span class="party-pill party-pill--warn">No disponible</span>`;
                  return `<span class="party-pill party-pill--warn">Desconectado</span>`;
                })()}
                <button class="btn btn-ghost" type="button" data-discord-reconnect="1" style="padding:4px 10px;font-size:.78rem">Reconectar</button>
              </div>
            </div>
            ${state.discord?.lastError && c.discordEnabled ? `<div class="muted" style="font-size:.8rem;color:#fbbf24;margin-bottom:10px">${escapeHtml(state.discord.lastError)}</div>` : ""}
            <div style="display:flex;flex-direction:column;gap:10px">
              <label class="config-toggle">
                <input type="checkbox" name="discordEnabled" ${c.discordEnabled !== false ? "checked" : ""}>
                <div>
                  <div class="config-toggle-title">Activar integración con Discord (Rich Presence)</div>
                  <div class="config-toggle-sub">Conecta Playzi con tu aplicación de escritorio de Discord para mostrar tu actividad y habilitar invitaciones.</div>
                </div>
              </label>
              <label class="config-toggle">
                <input type="checkbox" name="discordShowMedia" ${c.discordShowMedia !== false ? "checked" : ""}>
                <div>
                  <div class="config-toggle-title">Mostrar en el perfil lo que estás viendo o escuchando</div>
                  <div class="config-toggle-sub">Muestra el título, canal/artista, miniatura y progreso de reproducción en tu perfil de Discord.</div>
                </div>
              </label>
              <label class="config-toggle">
                <input type="checkbox" name="discordShowParty" ${c.discordShowParty !== false ? "checked" : ""}>
                <div>
                  <div class="config-toggle-title">Mostrar sala activa y permitir invitaciones / solicitudes de unión</div>
                  <div class="config-toggle-sub">Muestra que estás en una sala con tus amigos, habilita el botón de invitar (+) en Discord y permite recibir solicitudes de "Pedir unirse".</div>
                </div>
              </label>
            </div>
          </div>
        </div>

        <div class="config-form-actions">
          <button class="btn btn-primary" type="submit">Guardar configuración</button>
        </div>
      </form>
    </div>
  `;
}

// ── Watch view ────────────────────────────────────────────────────────────────

function _watchSidebarHtml() {
  const c = state.watchSidebarCollapsed || {};
  const partyActive = Boolean(state.party?.active);
  return `
      <div class="watch-sidebar">
        <div class="watch-sidebar-section watch-sidebar-section--users${c.users ? " is-collapsed" : ""}" id="watch-users-section"${partyActive ? "" : ' style="display:none"'}>
          <button class="watch-queue-hdr" type="button" data-watch-section-toggle="users" aria-expanded="${c.users ? "false" : "true"}">
            <span id="watch-users-hdr">Usuarios</span>
            <span class="watch-section-chevron" aria-hidden="true">▾</span>
          </button>
          <div id="watch-users" class="watch-queue-list watch-users-list"></div>
        </div>
        <div class="watch-sidebar-section watch-sidebar-section--queue${c.queue ? " is-collapsed" : ""}" id="watch-queue-section">
          <button class="watch-queue-hdr" type="button" data-watch-section-toggle="queue" aria-expanded="${c.queue ? "false" : "true"}">
            <span id="watch-queue-hdr">Cola</span>
            <span class="watch-section-chevron" aria-hidden="true">▾</span>
          </button>
          <div id="watch-queue" class="watch-queue-list"></div>
        </div>
        <div class="watch-sidebar-section watch-sidebar-section--related${c.related ? " is-collapsed" : ""}" id="watch-related-section">
          <button class="watch-queue-hdr" type="button" data-watch-section-toggle="related" aria-expanded="${c.related ? "false" : "true"}">
            <span id="watch-related-hdr">Relacionados</span>
            <span class="watch-section-chevron" aria-hidden="true">▾</span>
          </button>
          <div id="watch-related" class="watch-queue-list"></div>
        </div>
      </div>`;
}

function _videoLayoutHtml() {
  return `
    <div id="watch-party-bar"></div>
    <div class="watch-layout watch-layout--video${state.player.theaterMode ? " watch-layout--theater" : ""}">
      <div class="watch-main">
        <div class="watch-video-stage">
          <div class="watch-video-wrap">
            <video id="webPlayerVideo" class="video-js vjs-default-skin vjs-big-play-centered" preload="auto" playsinline crossorigin="anonymous"></video>
            <div id="webPlayerOverlay" class="player-overlay" style="display:none">
              <div class="player-overlay-card">
                <div class="player-overlay-spinner"></div>
                <div class="player-overlay-title" id="webPlayerOverlayStage">Conectando con YouTube...</div>
                <div class="player-overlay-bar"><div class="player-overlay-bar-fill"></div></div>
                <div class="player-overlay-sub" id="webPlayerOverlaySub"></div>
                <div class="player-overlay-actions hidden" id="webPlayerOverlayActions">
                  <button class="btn btn-ghost btn-sm" type="button" data-action="retry-web-player">Reintentar</button>
                  <button class="btn btn-ghost btn-sm" type="button" id="overlayExternalBtn">Abrir externo</button>
                </div>
              </div>
            </div>
            <div id="webPlayerBufferPill" class="player-buffer-pill hidden">
              <span class="player-buffer-dot"></span>
              <span>Almacenando en búfer...</span>
            </div>
          </div>
        </div>
        <div id="watch-info"></div>
        <div id="watch-description-root"></div>
        <div id="watch-comments-root"></div>
      </div>
      ${_watchSidebarHtml()}
    </div>
  `;
}

function _musicLayoutHtml() {
  return `
    <div id="watch-party-bar"></div>
    <div class="watch-layout watch-layout--music">
      <div class="watch-main watch-main--music">
        <div class="music-player-card">
          <div class="music-art-wrap">
            <img id="musicArt" class="music-art" src="" alt="" crossorigin="anonymous" referrerpolicy="no-referrer" style="display:none"
              data-music-art="1"
              data-thumb-fallback="1">
            <div class="music-art-fallback" id="musicArtFallback">${PLAYER_ICONS.musicNote(58)}</div>
          </div>
          <div id="musicTitle" class="music-title">...</div>
          <div id="musicArtist" class="music-artist"></div>
          <div class="music-progress">
            <span id="musicCurrent" class="music-time">0:00</span>
            <div class="music-track" id="musicProgressWrap">
              <div class="music-fill" id="musicProgressFill" style="width:0%"></div>
            </div>
            <span id="musicDuration" class="music-time">0:00</span>
          </div>
          <div class="music-controls">
            <button class="music-ctrl-sm ${state.player.shuffle ? "btn-player-ctrl-on" : ""}" id="ctrlShuffle" type="button" title="${state.player.shuffle ? "Aleatorio: activo" : "Aleatorio"}">${PLAYER_ICONS.shuffle(18)}</button>
            <button class="music-btn" id="watchPrev" type="button" title="Anterior">${PLAYER_ICONS.prev(21)}</button>
            <button class="music-btn music-btn--play" id="musicPlayPause" type="button" title="Play/Pausa">${PLAYER_ICONS.play(23)}</button>
            <button class="music-btn" id="watchNext" type="button" title="Siguiente">${PLAYER_ICONS.next(21)}</button>
            <button class="music-ctrl-sm ${state.player.repeat !== "none" ? "btn-player-ctrl-on" : ""}" id="ctrlRepeat" type="button" title="${state.player.repeat === "none" ? "Repetir" : state.player.repeat === "one" ? "Repetir: una" : "Repetir: todas"}">${state.player.repeat === "one" ? PLAYER_ICONS.repeatOne(18) : PLAYER_ICONS.repeat(18)}</button>
          </div>
          <div class="music-extra-ctrl">
            <button class="btn btn-ghost btn-player-ctrl btn-player-ctrl--label ${state.player.autoplay ? "btn-player-ctrl-on" : ""}" type="button" id="ctrlAutoplay" aria-pressed="${state.player.autoplay ? "true" : "false"}" title="${state.player.autoplay ? "Autoplay: activo" : "Autoplay: inactivo"}">Autoplay</button>
          </div>
          <div class="music-volume">
            <button type="button" class="music-vol-icon" id="musicVolIcon" title="Silenciar">${PLAYER_ICONS.volHigh(18)}</button>
            <input type="range" id="musicVolume" class="volume-slider" min="0" max="1" step="0.01" value="1">
          </div>
          <div class="music-actions">
            <span id="musicFollow"></span>
            <button class="btn btn-ghost btn-with-ico ${state.player.ambientLight ? "btn-player-ctrl-on" : ""}" type="button" id="toggleAmbientLight" aria-pressed="${state.player.ambientLight ? "true" : "false"}" title="${state.player.ambientLight ? "Modo ambiente: activo" : "Modo ambiente: inactivo"}">${PLAYER_ICONS.ambient(14)}<span>Ambiente</span></button>
            <button class="btn btn-ghost btn-with-ico" type="button" data-watch-download="audio">${PLAYER_ICONS.download(14)}<span>Descargar</span></button>
            <button class="btn btn-ghost btn-with-ico" type="button" id="toggleAudioOnly">${PLAYER_ICONS.headphones(14)}<span>Solo audio</span></button>
            <button class="btn btn-ghost btn-with-ico" type="button" id="playerExternal">${PLAYER_ICONS.external(14)}<span>Abrir externo</span></button>
            <button class="btn btn-ghost btn-with-ico" type="button" id="watchBack">${PLAYER_ICONS.back(14)}<span>Volver</span></button>
          </div>
          <div id="musicStatus" class="player-status" style="display:none"></div>
          <audio id="webPlayerAudio" autoplay crossorigin="anonymous"></audio>
        </div>
      </div>
      ${_watchSidebarHtml()}
    </div>
  `;
}

function renderWatch() {
  const root = $("#view-watch");
  const isMusicCtx = state.player.sourceContext === "music";
  const useMusicLayout = isMusicCtx || state.player.audioOnly;
  const hasCorrectLayout = useMusicLayout
    ? Boolean(root.querySelector(".watch-layout--music") && _getAudioEl())
    : Boolean(root.querySelector(".watch-layout--video") && document.getElementById("webPlayerVideo"));

  if (!hasCorrectLayout) {
    _ambientStop();
    _ambient.hasDrawnFrame = false;
    _ambient.corsBlocked = false;
    _ambient.fallbackThumbKey = "";
    // Abort any existing listeners before rebuilding DOM
    if (state.player._listenerAbort) {
      state.player._listenerAbort.abort();
      state.player._listenerAbort = null;
    }
    if (state.player.vjs && !state.player.vjs.isDisposed()) {
      state.player.vjs.dispose();
      state.player.vjs = null;
    }
    if (state.player.audioVjs && !state.player.audioVjs.isDisposed()) {
      state.player.audioVjs.dispose();
      state.player.audioVjs = null;
    }
    root.innerHTML = useMusicLayout ? _musicLayoutHtml() : _videoLayoutHtml();
    if (useMusicLayout) {
      const ac = new AbortController();
      state.player._listenerAbort = ac;
      const sig = { signal: ac.signal };
      // music: ended listener on native <audio>
      const media = $("#webPlayerAudio");
      media.addEventListener("ended", () => { _onTrackEnded(); }, sig);
      _setupMusicListeners(sig);
    }
    // video: ended listener added inside ensureVideoPlayer()
  }

  root.classList.toggle("watch-theater-active", !useMusicLayout && Boolean(state.player.theaterMode));
  _updateWatchMeta();
  _updatePlayerControls();
  _updateWatchUsers();
  _updateWatchQueue();
  _updateWatchRelated();
  _updateWatchPartyBar();
  _applyPartyPlayerRestrictions();
}

function _updateWatchMeta(error = "") {
  const useMusicLayout = state.player.sourceContext === "music" || state.player.audioOnly;
  if (useMusicLayout && $("#musicTitle")) {
    _updateMusicMeta(error);
  } else {
    _updateVideoMeta(error);
  }
}

function _startLoadingStatus(initialStage = "Conectando con YouTube...") {
  _stopLoadingStatus();
  state.player.loading = true;
  state.player.buffering = false;
  state.player.loadingStage = initialStage;
  state.player.loadingStartedAt = Date.now();
  _renderLoadingOverlayText();
  state.player._loadingTimer = setInterval(() => {
    if (!state.player.loading) {
      _stopLoadingStatus();
      return;
    }
    const elapsedSec = Math.floor((Date.now() - state.player.loadingStartedAt) / 1000);
    if (state.player.loadingStage === "Conectando con YouTube..." && elapsedSec >= 2) {
      state.player.loadingStage = "Resolviendo stream y calidades...";
    } else if (state.player.loadingStage === "Resolviendo stream y calidades..." && elapsedSec >= 5) {
      state.player.loadingStage = "Obteniendo enlace de reproducción...";
    }
    _renderLoadingOverlayText();
  }, 500);
}

function _setLoadingStage(stage) {
  state.player.loadingStage = stage;
  _renderLoadingOverlayText();
}

function _stopLoadingStatus() {
  if (state.player._loadingTimer) {
    clearInterval(state.player._loadingTimer);
    state.player._loadingTimer = null;
  }
  state.player.loading = false;
  state.player.loadingStage = "";
  const overlay = $("#webPlayerOverlay");
  if (overlay) overlay.style.display = "none";
  const pill = $("#webPlayerBufferPill");
  if (pill) pill.classList.add("hidden");
}

function _renderLoadingOverlayText() {
  const stage = state.player.loadingStage || "Cargando video...";
  const elapsedSec = state.player.loadingStartedAt
    ? Math.max(0, Math.floor((Date.now() - state.player.loadingStartedAt) / 1000))
    : 0;
  const stageEl = $("#webPlayerOverlayStage");
  if (stageEl) stageEl.textContent = stage;
  const subEl = $("#webPlayerOverlaySub");
  if (subEl) {
    if (elapsedSec >= 6) {
      subEl.textContent = `Esto puede tardar unos segundos la primera vez (${elapsedSec}s)`;
    } else if (elapsedSec >= 2) {
      subEl.textContent = `Preparando reproducción (${elapsedSec}s)...`;
    } else {
      subEl.textContent = "Por favor espera un momento";
    }
  }
  const actionsEl = $("#webPlayerOverlayActions");
  if (actionsEl) {
    actionsEl.classList.toggle("hidden", elapsedSec < 12);
  }
  const infoStatus = $("#watchLoadingBannerText");
  if (infoStatus) {
    infoStatus.textContent = elapsedSec >= 2 ? `${stage} (${elapsedSec}s)` : stage;
  }
  const musicStatus = $("#musicStatus");
  if (musicStatus && state.player.loading) {
    musicStatus.innerHTML = `<span class="loading-pulse-dot"></span><span>${escapeHtml(elapsedSec >= 2 ? `${stage} (${elapsedSec}s)` : stage)}</span>`;
    musicStatus.style.display = "";
    musicStatus.className = "player-status player-status--loading";
  }
}

function _updateVideoOverlay(error = "") {
  const overlay = $("#webPlayerOverlay");
  if (!overlay) return;
  if (state.player.loading && !error) {
    const thumb = state.player.current?.thumbnail;
    overlay.style.backgroundImage = thumb ? `url("${thumbSrc(thumb, true)}")` : "";
    overlay.style.display = "flex";
    _renderLoadingOverlayText();
    if (thumb) _ambientDrawStaticThumb(thumb);
  } else {
    overlay.style.display = "none";
  }
}

function _formatPublishDateEs(iso) {
  if (!iso) return "";
  const m = String(iso).trim().match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (!m) return String(iso);
  const d = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
  if (Number.isNaN(d.getTime())) return String(iso);
  try {
    return new Intl.DateTimeFormat("es", { day: "numeric", month: "short", year: "numeric" }).format(d);
  } catch (_) {
    return `${m[3]}/${m[2]}/${m[1]}`;
  }
}

function _formatRelativeTimeEs(iso) {
  if (!iso) return "";
  const m = String(iso).trim().match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (!m) return "";
  const d = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
  if (Number.isNaN(d.getTime())) return "";
  const diffSec = Math.round((d.getTime() - Date.now()) / 1000);
  const abs = Math.abs(diffSec);
  const rtf = typeof Intl !== "undefined" && Intl.RelativeTimeFormat
    ? new Intl.RelativeTimeFormat("es", { numeric: "auto" })
    : null;
  if (!rtf) return "";
  if (abs < 86400) return "hoy";
  const days = Math.round(diffSec / 86400);
  if (Math.abs(days) < 7) return rtf.format(days, "day");
  const weeks = Math.round(days / 7);
  if (Math.abs(days) < 30) return rtf.format(weeks, "week");
  const months = Math.round(days / 30.4375);
  if (Math.abs(days) < 365) return rtf.format(months, "month");
  const years = Math.round(days / 365.25);
  return rtf.format(years, "year");
}

function _formatViewCountEs(count) {
  const n = Number(count);
  if (!Number.isFinite(n) || n <= 0) return "";
  try {
    return `${new Intl.NumberFormat("es").format(n)} visualizaciones`;
  } catch (_) {
    return `${n} visualizaciones`;
  }
}

function _parseTimestampToSec(ts) {
  const parts = String(ts).split(":").map((x) => Number(x));
  if (parts.some((x) => !Number.isFinite(x))) return null;
  if (parts.length === 2) return parts[0] * 60 + parts[1];
  if (parts.length === 3) return parts[0] * 3600 + parts[1] * 60 + parts[2];
  return null;
}

function _formatRichText(raw) {
  const escaped = escapeHtml(raw || "");
  const withLinks = escaped.replace(
    /(https?:\/\/[^\s<>"']+)/gi,
    (url) => `<a class="rich-link" href="${url}" target="_blank" rel="noopener noreferrer">${url}</a>`
  );
  return withLinks.replace(
    /(^|[\s(\[])(\d{1,2}:\d{2}(?::\d{2})?)(?=[\s)\],.;!?]|$)/gm,
    (full, prefix, ts) => {
      const secs = _parseTimestampToSec(ts);
      if (secs === null) return full;
      return `${prefix}<button type="button" class="ts-link" data-seek-sec="${secs}" title="Ir a ${ts}">${ts}</button>`;
    }
  );
}

function _updateVideoMeta(error = "") {
  _updateVideoOverlay(error);
  const el = $("#watch-info");
  if (!el) return;
  const item = state.player.current;
  const details = state.player.details;
  const title = item?.title || item?.url || "...";
  const channel = item?.channel || "";
  const channelUrl = item?.channelUrl || "";
  const browseChannelUrl = _resolveItemChannelUrl(item);
  const duration = item?.durationText || "";
  const channelHtml = _renderChannelMetaHtml(channel, browseChannelUrl, true);
  const isPartyGuest = _partyIsGuest();
  const hasPrev = !isPartyGuest && state.player.index > 0;
  const hasNext = !isPartyGuest && state.player.index < state.player.queue.length - 1;
  const membersOnlyErr = _isMembersOnlyError(error);
  const isMembers = Boolean(item?.membersOnly || membersOnlyErr);

  const viewsText = details?.viewCountText || _formatViewCountEs(details?.viewCount || item?.viewCount);
  const pubDateText = details?.publishDateText || _formatPublishDateEs(details?.publishDate);
  const relDateText = details?.relativeDateText || _formatRelativeTimeEs(details?.publishDate);
  const likeText = details?.likeCountText || "";
  const metaChips = [];
  if (viewsText) metaChips.push(escapeHtml(viewsText));
  if (pubDateText) metaChips.push(`Publicado: ${escapeHtml(pubDateText)}`);
  if (relDateText && (!pubDateText || !pubDateText.toLowerCase().includes(relDateText.toLowerCase()))) {
    metaChips.push(escapeHtml(relDateText));
  }
  if (likeText) metaChips.push(`👍 ${escapeHtml(likeText)}`);

  const errorBannerHtml = !error
    ? ""
    : membersOnlyErr
      ? `<div class="player-info-card player-info-card--members">
          <div class="player-info-card-body">
            <span class="tag tag-members">★ Solo miembros</span>
            <span>Este video es exclusivo para miembros del canal. Necesitas una membresía activa en tu cuenta de YouTube para reproducirlo.</span>
          </div>
          <div class="player-info-card-actions">
            ${item?.url && /^https?:\/\//i.test(String(item.url).trim()) ? `<a class="btn btn-ghost" href="${escapeHtml(item.url)}" target="_blank" rel="noopener noreferrer">Abrir en YouTube</a>` : ""}
            <button class="btn btn-ghost" type="button" data-action="retry-web-player">Reintentar</button>
          </div>
        </div>`
      : `<div class="player-error-card"><span>⚠ ${escapeHtml(error)}</span><button class="btn btn-ghost" type="button" data-action="retry-web-player">Reintentar</button></div>`;
  el.innerHTML = `
    <div class="watch-title">${escapeHtml(title)}</div>
    <div class="watch-channel">${channelHtml}${duration ? ` · ${escapeHtml(duration)}` : ""}${isMembers ? ` <span class="tag tag-members" title="Video exclusivo para miembros del canal">★ Solo miembros</span>` : ""}</div>
    ${metaChips.length ? `<div class="watch-meta-row">${metaChips.map((c) => `<span class="watch-meta-chip">${c}</span>`).join(`<span class="watch-meta-sep">·</span>`)}</div>` : ""}
    <div class="watch-actions">
      <button class="btn btn-ghost btn-with-ico" type="button" id="watchPrev" ${hasPrev ? "" : "disabled"}>${PLAYER_ICONS.prev(15)}<span>Anterior</span></button>
      <button class="btn btn-ghost btn-with-ico" type="button" id="watchNext" ${hasNext ? "" : "disabled"}><span>Siguiente</span>${PLAYER_ICONS.next(15)}</button>
      ${_followButtonHtml(channelUrl, channel)}
      ${_playerCtrlsHtml()}
      <button class="btn btn-ghost btn-with-ico" type="button" data-watch-download="video">${PLAYER_ICONS.download(14)}<span>Descargar</span></button>
      <button class="btn btn-ghost btn-with-ico" type="button" data-watch-download="audio">${PLAYER_ICONS.headphones(14)}<span>Audio</span></button>
      <button class="btn btn-ghost btn-with-ico ${state.player.ambientLight ? "btn-player-ctrl-on" : ""}" type="button" id="toggleAmbientLight" aria-pressed="${state.player.ambientLight ? "true" : "false"}" title="${state.player.ambientLight ? "Modo ambiente: activo" : "Modo ambiente: inactivo"}">${PLAYER_ICONS.ambient(14)}<span>Ambiente</span></button>
      <button class="btn btn-ghost btn-with-ico" type="button" id="toggleAudioOnly">${PLAYER_ICONS.headphones(14)}<span>Solo audio</span></button>
      <button class="btn btn-ghost btn-with-ico" type="button" id="playerExternal">${PLAYER_ICONS.external(14)}<span>Abrir externo</span></button>
      <button class="btn btn-ghost btn-with-ico" type="button" id="watchBack">${PLAYER_ICONS.back(14)}<span>Volver</span></button>
    </div>
    ${_nativePlayerBarHtml()}
    ${state.player.loading ? `<div class="player-status player-status--loading"><span class="loading-pulse-dot"></span><span id="watchLoadingBannerText">${escapeHtml(state.player.loadingStage || "Cargando video...")}</span></div>` : ""}
    ${errorBannerHtml}
  `;
  _renderWatchDescription();
  _renderWatchComments();
  _applyPartyPlayerRestrictions();
}

function _renderWatchDescription() {
  const root = $("#watch-description-root");
  if (!root) return;
  const details = state.player.details;
  if (state.player.detailsLoading && !details) {
    root.innerHTML = `<div class="watch-desc-card watch-desc-card--loading"><span class="loading-pulse-dot"></span><span>Cargando descripción e información del video...</span></div>`;
    return;
  }
  const desc = (details?.description || "").trim();
  const chapters = details?.chapters || [];
  if (!desc && !chapters.length) {
    root.innerHTML = "";
    return;
  }
  const expanded = Boolean(state.player.descExpanded);
  const isLong = desc.length > 260 || (desc.match(/\n/g) || []).length >= 3;
  const chaptersStripHtml = chapters.length
    ? `<div class="watch-chapters-strip">
        <div class="watch-chapters-strip-hdr">Capítulos (${chapters.length})</div>
        <div class="watch-chapters-chips">
          ${chapters.map((ch) => `<button type="button" class="watch-chapter-chip" data-seek-sec="${Math.floor(ch.startTime)}" title="${escapeHtml(ch.title)}"><span class="watch-chapter-chip-time">${_formatTime(ch.startTime)}</span><span class="watch-chapter-chip-title">${escapeHtml(ch.title)}</span></button>`).join("")}
        </div>
      </div>`
    : "";

  root.innerHTML = `
    <div class="watch-desc-card${expanded ? " is-expanded" : ""}">
      ${desc ? `<div class="watch-desc-body${!expanded && isLong ? " is-clamped" : ""}">${_formatRichText(desc)}</div>` : ""}
      ${isLong ? `<button type="button" class="watch-desc-toggle" data-watch-action="toggle-desc">${expanded ? "Mostrar menos" : "Mostrar más"}</button>` : ""}
      ${chaptersStripHtml}
    </div>
  `;
}

function _renderWatchComments() {
  const root = $("#watch-comments-root");
  if (!root) return;
  const details = state.player.details;
  if (!details && !state.player.detailsLoading) {
    root.innerHTML = "";
    return;
  }
  if (state.player.detailsLoading && !details) {
    root.innerHTML = "";
    return;
  }
  const sortOpts = details?.commentsSortOptions || [];
  const comments = state.player.comments || [];
  const totalLabel = state.player.commentsTotalText || (comments.length ? `${comments.length}${state.player.commentsNext ? "+" : ""} comentarios` : "Comentarios");
  const sortHtml = sortOpts.length > 1
    ? `<div class="watch-comments-sort">
        ${sortOpts.map((opt, idx) => `<button type="button" class="btn btn-ghost btn-sm${idx === state.player.commentsSortIndex ? " active" : ""}" data-comment-sort="${idx}">${escapeHtml(opt.label)}</button>`).join("")}
      </div>`
    : "";

  const renderItem = (c, isReply = false) => {
    const repState = state.player.commentsReplies[c.id];
    const repliesHtml = !isReply && (c.replyCount > 0 || c.repliesContinuation)
      ? `<div class="comment-replies-wrap">
          <button type="button" class="comment-replies-toggle" data-comment-replies="${escapeHtml(c.id)}">
            ${repState?.open ? "▾ Ocultar respuestas" : `▸ ${c.replyCount > 0 ? `${c.replyCount} respuesta${c.replyCount === 1 ? "" : "s"}` : "Ver respuestas"}`}
          </button>
          ${repState?.open ? `<div class="comment-replies-list">
            ${repState.loading && !repState.items?.length ? `<div class="comment-loading-inline"><span class="loading-pulse-dot"></span><span>Cargando respuestas...</span></div>` : ""}
            ${(repState.items || []).map((r) => renderItem(r, true)).join("")}
            ${repState.next ? `<button type="button" class="comment-replies-toggle" data-comment-replies-more="${escapeHtml(c.id)}">${repState.loading ? "Cargando..." : "Cargar más respuestas"}</button>` : ""}
          </div>` : ""}
        </div>`
      : "";

    const avatarHtml = c.authorAvatar
      ? `<img class="comment-avatar" src="${escapeHtml(thumbSrc(c.authorAvatar))}" alt="" loading="lazy" referrerpolicy="no-referrer">`
      : `<div class="comment-avatar comment-avatar--fallback">${escapeHtml((c.author || "?").slice(0, 1).toUpperCase())}</div>`;

    return `
      <div class="comment-item${isReply ? " comment-item--reply" : ""}">
        ${avatarHtml}
        <div class="comment-body">
          <div class="comment-hdr">
            <span class="comment-author${c.isChannelOwner ? " is-owner" : ""}">${escapeHtml(c.author)}</span>
            ${c.isPinned ? `<span class="comment-badge">Fijado</span>` : ""}
            ${c.publishedTimeText ? `<span class="comment-time">${escapeHtml(c.publishedTimeText)}</span>` : ""}
          </div>
          <div class="comment-text">${_formatRichText(c.text)}</div>
          <div class="comment-meta">
            ${c.likeCountText ? `<span class="comment-likes">👍 ${escapeHtml(c.likeCountText)}</span>` : ""}
            ${c.isHearted ? `<span class="comment-heart" title="Corazón del creador">❤</span>` : ""}
          </div>
          ${repliesHtml}
        </div>
      </div>
    `;
  };

  let bodyHtml = "";
  if (state.player.commentsLoading && !comments.length) {
    bodyHtml = `<div class="comment-loading-inline"><span class="loading-pulse-dot"></span><span>Cargando comentarios...</span></div>`;
  } else if (!comments.length && state.player.commentsLoaded) {
    bodyHtml = `<div class="comment-empty">No hay comentarios disponibles o están desactivados para este video.</div>`;
  } else if (!comments.length && !details?.commentsContinuation) {
    bodyHtml = `<div class="comment-empty">Los comentarios no están disponibles para este video.</div>`;
  } else {
    bodyHtml = `
      <div class="watch-comments-list">${comments.map((c) => renderItem(c, false)).join("")}</div>
      ${state.player.commentsNext ? `<div class="watch-comments-more"><button type="button" class="btn btn-ghost" data-watch-action="load-more-comments" ${state.player.commentsLoading ? "disabled" : ""}>${state.player.commentsLoading ? "Cargando más comentarios..." : "Cargar más comentarios"}</button></div>` : ""}
    `;
  }

  root.innerHTML = `
    <div class="watch-comments-section">
      <div class="watch-comments-hdr">
        <span class="watch-comments-title">${escapeHtml(totalLabel)}</span>
        ${sortHtml}
      </div>
      ${bodyHtml}
    </div>
  `;
}

async function _loadVideoDetails(item, loadId) {
  if (!item?.url || !IS_TAURI) return;
  state.player.details = null;
  state.player.detailsLoading = true;
  state.player.descExpanded = false;
  state.player.comments = [];
  state.player.commentsNext = null;
  state.player.commentsTotalText = "";
  state.player.commentsLoading = false;
  state.player.commentsLoaded = false;
  state.player.commentsSortIndex = 0;
  state.player.commentsReplies = {};
  _renderWatchDescription();
  _renderWatchComments();

  try {
    const details = await api.get(`/api/youtube/video-details?url=${encodeURIComponent(item.url)}`);
    if (state.player._loadingId !== loadId) return;
    state.player.details = details;
    state.player.detailsLoading = false;
    state.player.detailsVideoId = details?.videoId || "";
    _updateVideoMeta();
    _applyVideoDetailsToPlayer(details);
    if (details?.commentsContinuation) {
      _loadVideoComments(details.commentsContinuation, loadId, { reset: true });
    } else {
      state.player.commentsLoaded = true;
      _renderWatchComments();
    }
  } catch (_) {
    if (state.player._loadingId !== loadId) return;
    state.player.detailsLoading = false;
    _renderWatchDescription();
    _renderWatchComments();
  }
}

async function _loadVideoComments(continuation, loadId, { reset = false } = {}) {
  if (!continuation || state.player.commentsLoading) return;
  state.player.commentsLoading = true;
  if (reset) {
    state.player.comments = [];
    state.player.commentsNext = null;
    state.player.commentsReplies = {};
  }
  _renderWatchComments();
  try {
    const page = await api.get(`/api/youtube/comments?continuation=${encodeURIComponent(continuation)}`);
    if (state.player._loadingId !== loadId) return;
    const incoming = Array.isArray(page?.comments) ? page.comments : [];
    state.player.comments = reset ? incoming : [...state.player.comments, ...incoming];
    state.player.commentsNext = page?.nextContinuation || null;
    if (page?.totalCountText) state.player.commentsTotalText = page.totalCountText;
    state.player.commentsLoaded = true;
  } catch (_) {
    if (state.player._loadingId !== loadId) return;
    state.player.commentsLoaded = true;
  } finally {
    if (state.player._loadingId === loadId) {
      state.player.commentsLoading = false;
      _renderWatchComments();
    }
  }
}

async function _toggleCommentReplies(commentId) {
  const comment = (state.player.comments || []).find((c) => c.id === commentId);
  if (!comment) return;
  const cur = state.player.commentsReplies[commentId] || { items: [], next: comment.repliesContinuation || null, loading: false, open: false };
  cur.open = !cur.open;
  state.player.commentsReplies[commentId] = cur;
  _renderWatchComments();
  if (cur.open && !cur.items.length && cur.next && !cur.loading) {
    await _loadMoreCommentReplies(commentId);
  }
}

async function _loadMoreCommentReplies(commentId) {
  const cur = state.player.commentsReplies[commentId];
  if (!cur || !cur.next || cur.loading) return;
  const loadId = state.player._loadingId;
  cur.loading = true;
  _renderWatchComments();
  try {
    const page = await api.get(`/api/youtube/comments?continuation=${encodeURIComponent(cur.next)}`);
    if (state.player._loadingId !== loadId) return;
    cur.items = [...cur.items, ...(page?.comments || [])];
    cur.next = page?.nextContinuation || null;
  } catch (_) {
    // ignore
  } finally {
    if (state.player._loadingId === loadId) {
      cur.loading = false;
      _renderWatchComments();
    }
  }
}

function _nativePlayerBarHtml() {
  if (!IS_TAURI || !state.player.native?.active) return "";
  const st = state.player.native;
  const isMpv = (st.backend || "mpv") === "mpv";
  const pauseLabel = st.paused ? `${PLAYER_ICONS.play(14)}<span>Reanudar</span>` : `${PLAYER_ICONS.pause(14)}<span>Pausar</span>`;
  const muteLabel = st.muted ? `${PLAYER_ICONS.volMute(15)}<span>Con sonido</span>` : `${PLAYER_ICONS.volHigh(15)}<span>Silenciar</span>`;
  const ipcBtns = isMpv
    ? `
      <button class="btn btn-ghost btn-with-ico" type="button" data-native-ctrl="toggle">${pauseLabel}</button>
      <button class="btn btn-ghost" type="button" data-native-ctrl="seek-back">-10s</button>
      <button class="btn btn-ghost" type="button" data-native-ctrl="seek-fwd">+10s</button>
      <button class="btn btn-ghost btn-with-ico" type="button" data-native-ctrl="mute">${muteLabel}</button>
    `
    : "";
  return `
    <div class="watch-actions" style="margin-top:8px;padding:8px 10px;border-radius:10px;background:var(--surface-2,rgba(255,255,255,0.04))">
      <span class="badge">${escapeHtml(st.backend || "mpv")} · ${escapeHtml(st.hwdec || "auto-safe")}</span>
      ${ipcBtns}
      <button class="btn btn-ghost btn-with-ico" type="button" data-native-ctrl="stop">${PLAYER_ICONS.stop(13)}<span>Detener</span></button>
    </div>
  `;
}

async function refreshNativePlayerStatus() {
  if (!IS_TAURI) return null;
  try {
    const status = await window.__TAURI__.core.invoke("player_status");
    state.player.native = status?.state || null;
    state.player.capabilities = status?.capabilities || null;
    return status;
  } catch (_) {
    return null;
  }
}

async function sendNativePlayerControl(command) {
  if (!IS_TAURI) return;
  try {
    const updated = await window.__TAURI__.core.invoke("player_control", { command });
    state.player.native = updated;
    if (state.view === "watch") _updateWatchMeta();
  } catch (err) {
    toast(String(err?.message || err));
  }
}

function _updateMusicMeta(error = "") {
  const item = state.player.current;
  const titleEl = $("#musicTitle");
  const artistEl = $("#musicArtist");
  const artEl = $("#musicArt");
  const artFallback = $("#musicArtFallback");
  const statusEl = $("#musicStatus");
  const prevBtn = $("#watchPrev");
  const nextBtn = $("#watchNext");

  const channel = item?.channel || "";
  const channelUrl = item?.channelUrl || "";
  const browseChannelUrl = _resolveItemChannelUrl(item);
  if (titleEl) titleEl.textContent = item?.title || "...";
  if (artistEl) {
    artistEl.innerHTML = _renderChannelMetaHtml(channel, browseChannelUrl, true);
  }
  const followEl = $("#musicFollow");
  if (followEl) followEl.innerHTML = _followButtonHtml(channelUrl, channel);

  if (artEl) {
    const thumb = item?.thumbnail;
    if (thumb) {
      const origUrl = normalizeThumbUrl(thumb);
      const hdUrl = upgradeThumbUrl(origUrl, true);
      const targetSrc = thumbSrc(hdUrl, false);
      if (artEl.dataset.thumbOrig !== origUrl || !artEl.getAttribute("src")) {
        artEl.dataset.thumbUrl = hdUrl;
        artEl.dataset.thumbOrig = origUrl;
        artEl.src = targetSrc;
      } else if (artEl.complete && artEl.naturalWidth > 0) {
        _ambientDrawImage(artEl);
      }
      artEl.style.display = "block";
      if (artFallback) artFallback.style.display = "none";
    } else {
      artEl.removeAttribute("src");
      artEl.dataset.thumbUrl = "";
      artEl.dataset.thumbOrig = "";
      artEl.style.display = "none";
      if (artFallback) artFallback.style.display = "";
      _ambientClear();
    }
  }

  if (prevBtn) prevBtn.disabled = state.player.index <= 0;
  if (nextBtn) nextBtn.disabled = state.player.index >= state.player.queue.length - 1;
  _updatePlayerControls();

  const toggleBtn = $("#toggleAudioOnly");
  if (toggleBtn) toggleBtn.textContent = state.player.audioOnly ? "Ver video" : "Solo audio";

  if (statusEl) {
    if (state.player.loading) {
      statusEl.textContent = "Cargando...";
      statusEl.style.display = "";
      statusEl.className = "player-status";
    } else if (error) {
      if (_isMembersOnlyError(error)) {
        statusEl.innerHTML = `<span class="tag tag-members">★ Solo miembros</span> Este contenido es exclusivo para miembros del canal. <button class="btn btn-ghost" type="button" style="padding:2px 8px;font-size:11px" data-action="retry-web-player">Reintentar</button>`;
        statusEl.style.display = "";
        statusEl.className = "player-status";
      } else {
        statusEl.innerHTML = `⚠ ${escapeHtml(error)} <button class="btn btn-ghost" type="button" style="padding:2px 8px;font-size:11px" data-action="retry-web-player">Reintentar</button>`;
        statusEl.style.display = "";
        statusEl.className = "player-status error-text";
      }
    } else {
      statusEl.style.display = "none";
    }
  }
}

const _VOL_KEY = "playzi-volume";
const _MUTE_KEY = "playzi-muted";
const _LOUDNESS_MIN_GAIN = 0.15;
const _LOUDNESS_MAX_BOOST_GAIN = 2.82; // +9 dB makeup gain cap for quiet tracks (protected by limiter)
let _suppressVolumeSaveUntil = 0;
const _mediaAudioGraphs = new WeakMap();

function _markProgrammaticVolumeApply(ms = 150) {
  _suppressVolumeSaveUntil = Math.max(_suppressVolumeSaveUntil, performance.now() + ms);
}

function _clampVolume(v, fallback = 1) {
  const n = Number(v);
  if (!Number.isFinite(n)) return fallback;
  return Math.max(0, Math.min(1, n));
}

function _clampGain(v, fallback = 1) {
  const n = Number(v);
  if (!Number.isFinite(n)) return fallback;
  return Math.max(0, Math.min(_LOUDNESS_MAX_BOOST_GAIN, n));
}

// Perceptual quadratic curve so low slider positions match human logarithmic hearing
// consistently across both music and video players.
function _sliderToLinearVolume(sliderVal) {
  const s = _clampVolume(sliderVal, 1);
  return Math.round(s * s * 10000) / 10000;
}

function _linearToSliderVolume(linearVal) {
  const g = _clampVolume(linearVal, 1);
  return Math.round(Math.sqrt(g) * 100) / 100;
}

// Loudness normalization toward -14 LUFS reference.
// loudnessDb > 0 attenuates loud tracks; loudnessDb < 0 applies capped makeup gain
// (+9 dB max) when routed through Web Audio GainNode + anti-clipping limiter.
function _isVolumeNormalizationEnabled() {
  return state.config?.volumeNormalization !== false;
}

function _setCurrentLoudnessDb(loudnessDb) {
  if (loudnessDb === null || loudnessDb === undefined || loudnessDb === "") {
    state.player.currentLoudnessDb = null;
    return;
  }
  const db = Number(loudnessDb);
  state.player.currentLoudnessDb = Number.isFinite(db) ? db : null;
}

function _getLoudnessGainFactor(loudnessDb = state.player.currentLoudnessDb, allowBoost = false) {
  if (!_isVolumeNormalizationEnabled()) return 1;
  if (loudnessDb === null || loudnessDb === undefined || loudnessDb === "") return 1;
  const db = Number(loudnessDb);
  if (!Number.isFinite(db) || db === 0) return 1;
  if (db > 0) {
    return Math.max(_LOUDNESS_MIN_GAIN, Math.min(1, Math.pow(10, -db / 20)));
  }
  if (!allowBoost) return 1;
  return Math.max(1, Math.min(_LOUDNESS_MAX_BOOST_GAIN, Math.pow(10, -db / 20)));
}

function _getVideoMediaEl(player, fallbackEl = null) {
  if (fallbackEl && fallbackEl.tagName === "VIDEO") return fallbackEl;
  const techEl = player && !player.isDisposed()
    ? player.tech?.({ IWillNotUseThisInPlugins: true })?.el?.()
    : null;
  if (techEl && techEl.tagName === "VIDEO") return techEl;
  const apiEl = document.getElementById("webPlayerVideo_html5_api");
  if (apiEl && apiEl.tagName === "VIDEO") return apiEl;
  const rawEl = document.getElementById("webPlayerVideo");
  return rawEl && rawEl.tagName === "VIDEO" ? rawEl : null;
}

function _ensureMediaAudioGraph(mediaEl) {
  if (!mediaEl || (mediaEl.tagName !== "VIDEO" && mediaEl.tagName !== "AUDIO")) return null;
  if (_mediaAudioGraphs.has(mediaEl)) return _mediaAudioGraphs.get(mediaEl);
  const AudioCtx = window.AudioContext || window.webkitAudioContext;
  if (!AudioCtx) return null;
  try {
    const ctx = new AudioCtx();
    const source = ctx.createMediaElementSource(mediaEl);
    const gain = ctx.createGain();
    let tail = gain;
    let limiter = null;
    if (typeof ctx.createDynamicsCompressor === "function") {
      limiter = ctx.createDynamicsCompressor();
      limiter.threshold.value = -1.5;
      limiter.knee.value = 3;
      limiter.ratio.value = 12;
      limiter.attack.value = 0.003;
      limiter.release.value = 0.12;
      gain.connect(limiter);
      tail = limiter;
    }
    source.connect(gain);
    tail.connect(ctx.destination);
    const graph = { ctx, source, gain, limiter };
    _mediaAudioGraphs.set(mediaEl, graph);
    return graph;
  } catch (_) {
    return null;
  }
}

function _setGraphGain(graph, value) {
  if (!graph) return;
  const target = _clampGain(value, 0);
  try {
    if (target === 0 || graph.ctx.state !== "running") {
      graph.gain.gain.setValueAtTime(target, graph.ctx.currentTime);
    } else {
      graph.gain.gain.setTargetAtTime(target, graph.ctx.currentTime, 0.015);
    }
  } catch (_) {
    graph.gain.gain.value = target;
  }
}

function _resumeMediaAudioGraph(mediaEl) {
  const graph = mediaEl ? _mediaAudioGraphs.get(mediaEl) : null;
  if (graph && graph.ctx.state === "suspended") {
    graph.ctx.resume().catch(() => {});
  }
}

function _resumeVideoAudioGraph(player) {
  _resumeMediaAudioGraph(_getVideoMediaEl(player));
}

function _resumeMusicAudioGraph() {
  _resumeMediaAudioGraph(_getAudioEl());
}

function _getSavedVolumeState() {
  const rawVol = localStorage.getItem(_VOL_KEY);
  const volume = rawVol !== null ? _clampVolume(parseFloat(rawVol), 1) : 1;
  const rawMuted = localStorage.getItem(_MUTE_KEY);
  const muted = rawMuted === "1" || (rawMuted === null && volume === 0);
  return { volume, muted };
}

function _saveVolumeState(volume, muted) {
  const v = _clampVolume(volume, 1);
  const m = Boolean(muted);
  if (!m && v > 0) {
    localStorage.setItem(_VOL_KEY, String(v));
  } else if (localStorage.getItem(_VOL_KEY) === null) {
    localStorage.setItem(_VOL_KEY, String(v > 0 ? v : 0.5));
  }
  localStorage.setItem(_MUTE_KEY, (m || v === 0) ? "1" : "0");
}

function _syncMusicVolumeUi(volume, muted) {
  const sliderVal = muted ? 0 : _linearToSliderVolume(volume);
  const volSlider = $("#musicVolume");
  const volIcon = $("#musicVolIcon");
  if (volSlider) {
    volSlider.value = String(sliderVal);
    volSlider.title = `Volumen: ${Math.round(sliderVal * 100)}%`;
  }
  if (volIcon) {
    volIcon.innerHTML = _volIconSvg(sliderVal, muted || volume === 0, 18);
    volIcon.title = (muted || volume === 0) ? "Activar sonido" : "Silenciar";
  }
}

function _applySavedVolumeToMusic() {
  const { volume, muted } = _getSavedVolumeState();
  const sliderVal = _linearToSliderVolume(volume);
  const audio = _getAudioEl();
  const graph = _ensureMediaAudioGraph(audio);
  const normGain = _getLoudnessGainFactor(undefined, Boolean(graph));
  _markProgrammaticVolumeApply();
  if (graph) {
    _setGraphGain(graph, muted ? 0 : sliderVal * normGain);
    if (state.player.audioVjs && !state.player.audioVjs.isDisposed()) {
      state.player.audioVjs.muted(muted);
      state.player.audioVjs.volume(sliderVal);
    }
    if (audio) {
      audio.muted = muted;
      audio.volume = sliderVal;
    }
  } else {
    const effectiveVol = muted ? 0 : _clampVolume(volume * normGain, 0);
    if (state.player.audioVjs && !state.player.audioVjs.isDisposed()) {
      state.player.audioVjs.muted(muted);
      state.player.audioVjs.volume(effectiveVol);
    }
    if (audio) {
      audio.muted = muted;
      audio.volume = effectiveVol;
    }
  }
  _syncMusicVolumeUi(volume, muted);
}

function _applySavedVolumeToVideo(player, videoEl = null) {
  const { volume, muted } = _getSavedVolumeState();
  const sliderVal = _linearToSliderVolume(volume);
  const mediaEl = _getVideoMediaEl(player, videoEl);
  const graph = _ensureMediaAudioGraph(mediaEl);
  const normGain = _getLoudnessGainFactor(undefined, Boolean(graph));
  _markProgrammaticVolumeApply();
  if (graph) {
    // Keep Video.js slider at the perceptual position s while the GainNode applies
    // (s * normGain) + DynamicsCompressorNode limiter, giving total amplitude s^2 * normGain
    // — identical to music mode without moving the Video.js volume bar per track.
    _setGraphGain(graph, muted ? 0 : sliderVal * normGain);
    if (mediaEl) {
      mediaEl.muted = muted;
      mediaEl.volume = sliderVal;
    }
    if (player && !player.isDisposed()) {
      player.muted(muted);
      player.volume(sliderVal);
    }
  } else {
    const effectiveVol = muted ? 0 : _clampVolume(volume * normGain, 0);
    if (mediaEl) {
      mediaEl.muted = muted;
      mediaEl.volume = effectiveVol;
    }
    if (player && !player.isDisposed()) {
      player.muted(muted);
      player.volume(effectiveVol);
    }
  }
}

let _musicStallWatchdog = null;
let _musicStallAnchorTime = null;

function _clearMusicStallWatchdog() {
  if (_musicStallWatchdog) {
    clearTimeout(_musicStallWatchdog);
    _musicStallWatchdog = null;
  }
  _musicStallAnchorTime = null;
}

function _onMusicTimeProgress(currentTime) {
  if (_musicStallWatchdog && _musicStallAnchorTime !== null && Math.abs(currentTime - _musicStallAnchorTime) > 0.2) {
    _setMusicBuffering(false);
  }
}

function _setMusicBuffering(active) {
  state.player.buffering = Boolean(active);
  const btn = $("#musicPlayPause");
  if (btn) {
    btn.classList.toggle("is-buffering", Boolean(active));
    btn.setAttribute("aria-busy", active ? "true" : "false");
  }
  if (!active) {
    _clearMusicStallWatchdog();
  }
}

function _armMusicStallWatchdog(getCurrentTime, isPaused) {
  if (!IS_TAURI || _musicStallWatchdog) return;
  _musicStallAnchorTime = Number(getCurrentTime() || 0);
  _musicStallWatchdog = setTimeout(() => {
    const anchor = _musicStallAnchorTime;
    _musicStallWatchdog = null;
    _musicStallAnchorTime = null;
    if (state.player.loading || isPaused()) return;
    const nowTime = Number(getCurrentTime() || 0);
    if (anchor !== null && Math.abs(nowTime - anchor) > 0.2) return;
    const curUrl = state.player.current?.url || "";
    const recoverKey = `audio|${curUrl}`;
    if (curUrl && isUrl(curUrl) && state.player._autoRecoverKey !== recoverKey) {
      state.player._autoRecoverKey = recoverKey;
      _logWebPlayer("audio_stall_recover", {
        url: curUrl,
        t: nowTime.toFixed(2),
        anchor: anchor !== null ? anchor.toFixed(2) : "",
      });
      toast("Reconectando stream de audio...");
      loadWebPlayerItem(state.player.index, {
        forceRefresh: true,
        isAutoRecovery: true,
        resumeTime: Number.isFinite(nowTime) && nowTime > 1 ? nowTime : 0,
      });
    }
  }, 15000);
}

function _setupMusicListeners(sig) {
  const audio = $("#webPlayerAudio");
  if (!audio) return;

  _applySavedVolumeToMusic();

  const volSlider = $("#musicVolume");
  const volIcon = $("#musicVolIcon");

  if (volSlider) {
    volSlider.addEventListener("input", () => {
      _resumeMusicAudioGraph();
      const s = _clampVolume(parseFloat(volSlider.value), 0);
      const linear = _sliderToLinearVolume(s);
      _saveVolumeState(linear, s === 0);
      _applySavedVolumeToMusic();
    }, sig);
  }
  if (volIcon) {
    volIcon.addEventListener("click", () => {
      _resumeMusicAudioGraph();
      const { volume, muted } = _getSavedVolumeState();
      if (muted || volume === 0) {
        const restoreVol = volume > 0 ? volume : _sliderToLinearVolume(0.7);
        _saveVolumeState(restoreVol, false);
      } else {
        _saveVolumeState(volume, true);
      }
      _applySavedVolumeToMusic();
    }, sig);
  }

  audio.addEventListener("timeupdate", () => {
    const fill = $("#musicProgressFill");
    const cur = $("#musicCurrent");
    if (fill && audio.duration) fill.style.width = `${(audio.currentTime / audio.duration) * 100}%`;
    if (cur) cur.textContent = _formatTime(audio.currentTime);
    _onMusicTimeProgress(audio.currentTime);
    _maybePrefetchNextItem(audio.currentTime);
  }, sig);

  audio.addEventListener("loadstart", () => {
    _applySavedVolumeToMusic();
  }, sig);

  audio.addEventListener("loadedmetadata", () => {
    _applySavedVolumeToMusic();
    const dur = $("#musicDuration");
    if (dur) dur.textContent = _formatTime(audio.duration);
  }, sig);

  audio.addEventListener("waiting", () => {
    if (!audio.paused) {
      _setMusicBuffering(true);
      _armMusicStallWatchdog(() => audio.currentTime, () => audio.paused);
    }
  }, sig);

  audio.addEventListener("stalled", () => {
    if (!audio.paused) {
      _setMusicBuffering(true);
      _armMusicStallWatchdog(() => audio.currentTime, () => audio.paused);
    }
  }, sig);

  audio.addEventListener("playing", () => {
    _resumeMusicAudioGraph();
    _setMusicBuffering(false);
  }, sig);

  audio.addEventListener("canplay", () => {
    _setMusicBuffering(false);
  }, sig);

  audio.addEventListener("play", () => {
    _resumeMusicAudioGraph();
    const btn = $("#musicPlayPause");
    if (btn) btn.innerHTML = PLAYER_ICONS.pause(23);
    if (navigator.mediaSession) navigator.mediaSession.playbackState = "playing";
    _onLocalMediaEvent("play");
  }, sig);

  audio.addEventListener("pause", () => {
    _setMusicBuffering(false);
    const btn = $("#musicPlayPause");
    if (btn) btn.innerHTML = PLAYER_ICONS.play(23);
    if (navigator.mediaSession) navigator.mediaSession.playbackState = "paused";
    _onLocalMediaEvent("pause");
  }, sig);

  audio.addEventListener("ended", () => {
    _setMusicBuffering(false);
  }, sig);

  audio.addEventListener("seeked", () => {
    _onLocalMediaEvent("seeked");
  }, sig);

  const wrap = $("#musicProgressWrap");
  if (wrap) {
    wrap.addEventListener("click", (ev) => {
      if (!_partyCanSeek()) return;
      if (!audio.duration) return;
      const rect = wrap.getBoundingClientRect();
      audio.currentTime = Math.max(0, Math.min(1, (ev.clientX - rect.left) / rect.width)) * audio.duration;
    }, sig);
  }

  const playBtn = $("#musicPlayPause");
  if (playBtn) {
    playBtn.addEventListener("click", () => {
      if (!_partyCanPlayPause()) return;
      if (audio.paused) audio.play().catch(() => {});
      else audio.pause();
    }, sig);
  }
}

function _updateWatchRelated() {
  const el = $("#watch-related");
  const hdr = $("#watch-related-hdr");
  if (!el) return;
  const ctx = state.player.sourceContext;
  const rawItems = ctx === "music"
    ? state.musicRecommendations
    : (state.recommendations.length ? state.recommendations : state.feed);
  const items = ctx === "music" ? rawItems : rawItems.filter((item) => !_isShort(item));
  if (hdr) hdr.textContent = `Relacionados · ${items.length}`;
  el.innerHTML = items.slice(0, 30).map((item) => {
    const channelName = item.sourceChannelName
      || (item.sourceChannelId ? state.channels.find((c) => c.id === item.sourceChannelId)?.name : null)
      || item.channel || "";
    const itemUrl = item.url || item.feedId || "";
    return `
      <div class="queue-item" data-related-url="${escapeHtml(itemUrl)}">
        ${item.thumbnail ? `<img class="queue-thumb" ${thumbAttrs(item.thumbnail)}>` : `<div class="queue-thumb"></div>`}
        <div class="queue-info">
          <div class="queue-title">${escapeHtml(item.title || "")}</div>
          <div class="queue-meta">${escapeHtml(channelName)}${item.durationText ? ` · ${escapeHtml(item.durationText)}` : ""}</div>
        </div>
        <button class="queue-add" type="button" data-related-queue-url="${escapeHtml(itemUrl)}" title="Añadir a la cola">＋</button>
      </div>
    `;
  }).join("");
}

function _updateWatchQueue() {
  const el = $("#watch-queue");
  const hdr = $("#watch-queue-hdr");
  if (!el) return;
  const q = state.player.queue;
  const idx = state.player.index;
  const isParty = Boolean(state.party?.active);
  const canRemoveFromQueue = isParty && _partyCanRemoveQueue();
  if (hdr) {
    hdr.textContent = isParty
      ? `Cola compartida · ${q.length ? `${idx + 1} / ${q.length}` : "0"}`
      : `Cola · ${idx + 1} / ${q.length}`;
  }
  el.innerHTML = q.map((item, i) => {
    const addedBy = item.addedBy;
    const addedLabel = addedBy?.displayName
      ? `<div class="queue-added-by" title="${escapeHtml(addedBy.googleAccountName ? `${addedBy.displayName} (Google: ${addedBy.googleAccountName} · ${addedBy.userId})` : `${addedBy.displayName} (${addedBy.userId || ""})`)}">Agregado por ${escapeHtml(addedBy.displayName)}</div>`
      : "";
    const removeBtn = canRemoveFromQueue
      ? `<button class="queue-remove-btn" type="button" data-party-remove-idx="${i}" title="Quitar de la cola">×</button>`
      : "";
    return `
      <div class="queue-item ${i === idx ? "active" : ""}" data-queue-idx="${i}">
        <span class="queue-idx">${i === idx ? "▶" : i + 1}</span>
        ${item.thumbnail ? `<img class="queue-thumb" ${thumbAttrs(item.thumbnail)}>` : `<div class="queue-thumb"></div>`}
        <div class="queue-info">
          <div class="queue-title">${escapeHtml(item.title || item.url)}</div>
          <div class="queue-meta">${escapeHtml(item.channel || "")}${item.durationText ? ` · ${escapeHtml(item.durationText)}` : ""}</div>
          ${addedLabel}
        </div>
        ${removeBtn}
      </div>
    `;
  }).join("");
  const activeEl = el.querySelector(".queue-item.active");
  if (activeEl) activeEl.scrollIntoView({ block: "nearest" });
}

function _updateWatchUsers() {
  const section = $("#watch-users-section");
  const el = $("#watch-users");
  const hdr = $("#watch-users-hdr");
  if (!section || !el) return;
  const p = state.party;
  if (!p?.active) {
    section.style.display = "none";
    el.innerHTML = "";
    return;
  }
  section.style.display = "";
  const participants = p.participants || [];
  const prof = state.userProfile || {};
  if (hdr) hdr.textContent = `Usuarios · ${participants.length}`;
  if (!participants.length) {
    el.innerHTML = `<div class="watch-users-empty">Sin usuarios conectados</div>`;
    return;
  }
  el.innerHTML = participants.map((part) => {
    const displayName = part.displayName || part.userId || "Usuario";
    const initial = displayName.trim().charAt(0).toUpperCase() || "?";
    const isSelf = part.userId === prof.userId || part.userId === p.selfUserId;
    let roleMeta = "";
    if (part.isHost) {
      roleMeta = "Control total";
    } else {
      const perms = [];
      if (part.canQueue) perms.push("Cola");
      if (part.canPlayPause) perms.push("Play/Pausa");
      if (part.canSeek) perms.push("Buscar");
      if (part.canRemoveQueue) perms.push("Quitar");
      roleMeta = perms.length ? perms.join(" · ") : "Solo ver";
    }
    const tooltip = part.googleAccountName
      ? `${displayName} (Google: ${part.googleAccountName} · ${part.userId || ""})`
      : `${displayName}${part.userId ? ` (${part.userId})` : ""}`;
    return `
      <div class="watch-user-item" title="${escapeHtml(tooltip)}">
        <div class="watch-user-avatar${part.isHost ? " is-host" : ""}">
          <span>${escapeHtml(initial)}</span>
          <span class="watch-user-dot" aria-hidden="true"></span>
        </div>
        <div class="watch-user-info">
          <div class="watch-user-name-row">
            <span class="watch-user-name">${escapeHtml(displayName)}</span>
            ${part.isHost ? `<span class="watch-user-badge watch-user-badge--host">Host</span>` : ""}
            ${isSelf ? `<span class="watch-user-badge">Tú</span>` : ""}
          </div>
          <div class="watch-user-meta">${escapeHtml(roleMeta)}</div>
        </div>
      </div>
    `;
  }).join("");
}

function _toggleWatchSidebarSection(sectionKey) {
  if (!state.watchSidebarCollapsed) {
    state.watchSidebarCollapsed = { users: false, queue: false, related: false };
  }
  const next = !state.watchSidebarCollapsed[sectionKey];
  state.watchSidebarCollapsed[sectionKey] = next;
  const sec = $(`#watch-${sectionKey}-section`);
  if (!sec) return;
  sec.classList.toggle("is-collapsed", next);
  const btn = sec.querySelector(`[data-watch-section-toggle="${sectionKey}"]`);
  if (btn) btn.setAttribute("aria-expanded", next ? "false" : "true");
}

// ── Player logic ──────────────────────────────────────────────────────────────

function _itemToQueueEntry(item) {
  return {
    url: item.url,
    title: item.title || item.url,
    thumbnail: item.thumbnail || "",
    channel: item.channel || item.sourceChannelName || "",
    channelUrl: item.channelUrl || "",
    duration: item.duration || null,
    durationText: item.durationText || "--:--",
    source: item.source || "",
    resultType: item.resultType || "",
  };
}

// ── Player controls: shuffle / repeat / autoplay / queue ─────────────────────

function toggleShuffle() {
  if (!state.player.shuffle) {
    state.player._originalQueue = [...state.player.queue];
    const current = state.player.queue[state.player.index];
    const rest = state.player.queue.filter((_, i) => i !== state.player.index);
    for (let i = rest.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      [rest[i], rest[j]] = [rest[j], rest[i]];
    }
    state.player.queue = [current, ...rest];
    state.player.index = 0;
    state.player.shuffle = true;
  } else {
    const current = state.player.current;
    state.player.queue = [...state.player._originalQueue];
    state.player.index = state.player.queue.findIndex((item) => item.url === current?.url);
    if (state.player.index === -1) state.player.index = 0;
    state.player._originalQueue = [];
    state.player.shuffle = false;
  }
  _updateWatchQueue();
  _updatePlayerControls();
}

function cycleRepeat() {
  const modes = ["none", "one", "all"];
  const i = modes.indexOf(state.player.repeat);
  state.player.repeat = modes[(i + 1) % 3];
  _updatePlayerControls();
}

function toggleAutoplay() {
  state.player.autoplay = !state.player.autoplay;
  localStorage.setItem("playzi-autoplay", state.player.autoplay ? "1" : "0");
  _updatePlayerControls();
}

function _updatePlayerControls() {
  const shuffleBtn = $("#ctrlShuffle");
  const repeatBtn = $("#ctrlRepeat");
  const autoplayBtn = $("#ctrlAutoplay");
  if (shuffleBtn) {
    shuffleBtn.classList.toggle("btn-player-ctrl-on", state.player.shuffle);
    shuffleBtn.title = state.player.shuffle ? "Aleatorio: activo" : "Aleatorio";
  }
  if (repeatBtn) {
    const repeat = state.player.repeat;
    const icoSize = repeatBtn.classList.contains("music-ctrl-sm") ? 18 : 16;
    repeatBtn.classList.toggle("btn-player-ctrl-on", repeat !== "none");
    repeatBtn.innerHTML = repeat === "one" ? PLAYER_ICONS.repeatOne(icoSize) : PLAYER_ICONS.repeat(icoSize);
    repeatBtn.title = repeat === "none" ? "Repetir" : repeat === "one" ? "Repetir: una" : "Repetir: todas";
  }
  if (autoplayBtn) {
    autoplayBtn.classList.toggle("btn-player-ctrl-on", state.player.autoplay);
    autoplayBtn.setAttribute("aria-pressed", state.player.autoplay ? "true" : "false");
    autoplayBtn.title = state.player.autoplay
      ? "Autoplay: activo (añade canciones relacionadas al terminar)"
      : "Autoplay: inactivo";
  }
}

function _playerCtrlsHtml() {
  const sh = state.player.shuffle;
  const rep = state.player.repeat;
  const ap = state.player.autoplay;
  return `
    <button class="btn btn-ghost btn-player-ctrl ${sh ? "btn-player-ctrl-on" : ""}" type="button" id="ctrlShuffle" title="${sh ? "Aleatorio: activo" : "Aleatorio"}">${PLAYER_ICONS.shuffle(16)}</button>
    <button class="btn btn-ghost btn-player-ctrl ${rep !== "none" ? "btn-player-ctrl-on" : ""}" type="button" id="ctrlRepeat" title="${rep === "none" ? "Repetir" : rep === "one" ? "Repetir: una" : "Repetir: todas"}">${rep === "one" ? PLAYER_ICONS.repeatOne(16) : PLAYER_ICONS.repeat(16)}</button>
    <button class="btn btn-ghost btn-player-ctrl btn-player-ctrl--label ${ap ? "btn-player-ctrl-on" : ""}" type="button" id="ctrlAutoplay" aria-pressed="${ap ? "true" : "false"}" title="${ap ? "Autoplay: activo (añade canciones relacionadas al terminar)" : "Autoplay: inactivo"}">Autoplay</button>
  `;
}

async function _onTrackEnded() {
  _finishYtWatchReporting();
  if (state.player.repeat === "one") {
    loadWebPlayerItem(state.player.index);
    return;
  }
  if (state.player.index < state.player.queue.length - 1) {
    loadWebPlayerItem(state.player.index + 1);
    return;
  }
  if (state.player.repeat === "all" && state.player.queue.length > 0) {
    loadWebPlayerItem(0);
    return;
  }
  if (state.player.autoplay && state.player.current?.url) {
    try {
      const data = await api.get(`/api/radio?url=${encodeURIComponent(state.player.current.url)}`);
      if (data.items?.length) {
        toast("Autoplay: cargando mix relacionado...");
        state.player.queue.push(...data.items);
        if (state.player.shuffle) state.player._originalQueue.push(...data.items);
        _updateWatchQueue();
        loadWebPlayerItem(state.player.index + 1);
      }
    } catch (_) {}
  }
}

function _extractVideoIdFromUrl(url) {
  const s = String(url || "");
  const m = s.match(/[?&]v=([A-Za-z0-9_-]{11})/)
    || s.match(/youtu\.be\/([A-Za-z0-9_-]{11})/);
  if (m) return m[1];
  const rd = s.match(/[?&]list=RD([A-Za-z0-9_-]{11})(?:[&#]|$)/);
  if (rd && !/^(MM|EM|QM|CL|AM)/.test(rd[1])) return rd[1];
  return "";
}

function _isExpandablePlaylistOrMix(item) {
  const url = String(item?.url || "");
  if (!isUrl(url) || !/[?&]list=/.test(url)) return false;
  return !url.includes("watch?v=")
    || _isRecommendedMix(item)
    || /[?&]list=RD/.test(url);
}

async function _resolvePlaylistOrMixItems(item) {
  const data = await api.post("/api/player/playlist", {
    url: item.url,
    quality: state.config?.playbackQuality || "best",
  });
  if (data.requiresLogin || !data.items?.length) {
    throw new Error(data.error || "No se pudo cargar la playlist o mix");
  }
  return data.items.map(_itemToQueueEntry);
}

async function addToQueue(item) {
  const isPlaylistOrMix = _isExpandablePlaylistOrMix(item);
  let entries;
  if (isPlaylistOrMix) {
    toast("Cargando cola de la playlist...");
    try {
      entries = await _resolvePlaylistOrMixItems(item);
    } catch (err) {
      toast(err.message);
      return;
    }
  } else {
    entries = [_itemToQueueEntry(item)];
  }
  if (!entries.length) return;

  if (state.party?.active) {
    if (state.party.role !== "host" && !state.party.canSelfQueue) {
      toast("El host no ha habilitado permisos de cola para tu usuario");
      return;
    }
    try {
      let snap = null;
      for (const entry of entries) {
        const ctx = String(entry.url || "").includes("music.youtube.com") ? "music" : (state.view === "watch" ? state.player.sourceContext : state.view);
        snap = await api.post("/api/party/queue/add", {
          item: { ...entry, sourceContext: ctx || "search" },
          playNext: false,
        });
      }
      if (snap) _onPartyStateUpdate(snap);
      toast(entries.length > 1 ? `Añadidas ${entries.length} pistas a la cola compartida` : "Añadido a la cola compartida");
    } catch (err) {
      toast(err.message);
    }
    return;
  }
  if (!state.player.current) {
    const ctx = String(item.url || "").includes("music.youtube.com") ? "music" : state.view;
    openWatchQueue(entries, 0, ctx);
    return;
  }
  state.player.queue.push(...entries);
  if (state.player.shuffle) state.player._originalQueue.push(...entries);
  _markQueueItemsAdded(entries);
  _updateWatchQueue();
  toast(entries.length > 1 ? `Añadidas ${entries.length} pistas a la cola` : "Añadido a la cola");
}

async function playNext(item) {
  const isPlaylistOrMix = _isExpandablePlaylistOrMix(item);
  let entries;
  if (isPlaylistOrMix) {
    toast("Cargando cola de la playlist...");
    try {
      entries = await _resolvePlaylistOrMixItems(item);
    } catch (err) {
      toast(err.message);
      return;
    }
  } else {
    entries = [_itemToQueueEntry(item)];
  }
  if (!entries.length) return;

  if (state.party?.active) {
    if (state.party.role !== "host" && !state.party.canSelfQueue) {
      toast("El host no ha habilitado permisos de cola para tu usuario");
      return;
    }
    try {
      let snap = null;
      for (let i = entries.length - 1; i >= 0; i--) {
        const entry = entries[i];
        const ctx = String(entry.url || "").includes("music.youtube.com") ? "music" : (state.view === "watch" ? state.player.sourceContext : state.view);
        snap = await api.post("/api/party/queue/add", {
          item: { ...entry, sourceContext: ctx || "search" },
          playNext: true,
        });
      }
      if (snap) _onPartyStateUpdate(snap);
      toast(entries.length > 1 ? `Se reproducirán ${entries.length} pistas a continuación` : "Se reproducirá a continuación en la sesión");
    } catch (err) {
      toast(err.message);
    }
    return;
  }
  if (!state.player.current) {
    const ctx = String(item.url || "").includes("music.youtube.com") ? "music" : state.view;
    openWatchQueue(entries, 0, ctx);
    return;
  }
  state.player.queue.splice(state.player.index + 1, 0, ...entries);
  if (state.player.shuffle) state.player._originalQueue.push(...entries);
  _markQueueItemsAdded(entries);
  _updateWatchQueue();
  toast(entries.length > 1 ? `Se reproducirán ${entries.length} pistas a continuación` : "Se reproducirá a continuación");
}

function _updateMediaSession() {
  if (!navigator.mediaSession) return;
  const item = state.player.current;
  if (!item) return;
  navigator.mediaSession.metadata = new MediaMetadata({
    title: item.title || "",
    artist: item.channel || "",
    artwork: item.thumbnail
      ? [{ src: thumbSrc(item.thumbnail, true), sizes: "544x544", type: "image/jpeg" }]
      : [],
  });
  const isAudio = state.player.sourceContext === "music" || state.player.audioOnly;
  const audioEl = isAudio ? _getAudioEl() : null;
  const vjs = !isAudio ? state.player.vjs : null;
  navigator.mediaSession.setActionHandler("play", () => {
    if (audioEl) audioEl.play().catch(() => {});
    else if (vjs) vjs.play();
    navigator.mediaSession.playbackState = "playing";
  });
  navigator.mediaSession.setActionHandler("pause", () => {
    if (audioEl) audioEl.pause();
    else if (vjs) vjs.pause();
    navigator.mediaSession.playbackState = "paused";
  });
  navigator.mediaSession.setActionHandler("previoustrack", () => {
    if (state.player.index > 0) loadWebPlayerItem(state.player.index - 1);
  });
  navigator.mediaSession.setActionHandler("nexttrack", () => {
    if (state.player.index < state.player.queue.length - 1) loadWebPlayerItem(state.player.index + 1);
    else _onTrackEnded();
  });
  navigator.mediaSession.setActionHandler("seekbackward", (d) => {
    const s = d?.seekOffset ?? 10;
    if (audioEl) audioEl.currentTime = Math.max(0, audioEl.currentTime - s);
    else if (vjs) vjs.currentTime(Math.max(0, vjs.currentTime() - s));
  });
  navigator.mediaSession.setActionHandler("seekforward", (d) => {
    const s = d?.seekOffset ?? 10;
    if (audioEl) audioEl.currentTime = Math.min(audioEl.duration || Infinity, audioEl.currentTime + s);
    else if (vjs) vjs.currentTime(Math.min(vjs.duration() || Infinity, vjs.currentTime() + s));
  });
  navigator.mediaSession.playbackState = "playing";
  _syncDiscordMediaPresence(true);
}

async function openWatchQueue(queue, index = 0, sourceContext = "search") {
  const singleItem = queue.length === 1 ? queue[0] : null;
  let deferredMixItem = null;
  let deferredMixSeedVid = "";
  if (singleItem && _isExpandablePlaylistOrMix(singleItem)) {
    const seedVid = _extractVideoIdFromUrl(singleItem.url);
    // For Mixes with a known seed video (non-party), start playing the seed immediately
    // and expand the rest of the Mix queue in parallel so playback never blocks on /playlist.
    if (seedVid && !state.party?.active) {
      deferredMixItem = singleItem;
      deferredMixSeedVid = seedVid;
      queue = [_itemToQueueEntry({
        ...singleItem,
        id: seedVid,
        url: `https://www.youtube.com/watch?v=${seedVid}`,
      })];
      index = 0;
    } else {
      toast("Cargando cola...");
      try {
        const resolved = await _resolvePlaylistOrMixItems(singleItem);
        queue = resolved;
        if (seedVid) {
          const matchIdx = queue.findIndex((it) => _extractVideoIdFromUrl(it.url) === seedVid);
          index = matchIdx >= 0 ? matchIdx : 0;
        } else {
          index = 0;
        }
      } catch (err) {
        toast(err.message);
        return;
      }
    }
  }

  if (state.party?.active) {
    const chosenList = queue.length ? queue : [];
    const chosen = chosenList[index] || chosenList[0];
    if (!chosen) return;
    if (state.party.role === "guest") {
      if (state.party.canSelfQueue) {
        await addToQueue(chosen);
        setView("watch");
      } else {
        toast("Solo el host controla la reproducción y la cola en esta sesión");
      }
      return;
    }
    // Host: enqueue and immediately play it synchronized for everyone
    try {
      let snap = null;
      let startIdx = 0;
      for (let i = 0; i < chosenList.length; i++) {
        const entry = chosenList[i];
        snap = await api.post("/api/party/queue/add", {
          item: { ..._itemToQueueEntry(entry), sourceContext: sourceContext || "search" },
          playNext: false,
        });
        if (i === index) {
          startIdx = Math.max(0, (snap.queue?.length || 1) - 1);
        }
      }
      if (!snap) return;
      state.player.sourceContext = sourceContext;
      state.player.audioOnly = false;
      _onPartyStateUpdate(snap, { skipAutoLoad: true });
      setView("watch");
      await loadWebPlayerItem(startIdx);
      await _pushHostPlaybackSync({ currentIndex: startIdx, positionSecs: 0, isPlaying: true });
    } catch (err) {
      toast(err.message);
    }
    return;
  }

  _resetQueueAddedTracking();
  state.player.audioOnly = false;
  state.player.sourceContext = sourceContext;
  state.player.shuffle = false;
  state.player._originalQueue = [];
  state.player.queue = queue;
  state.player.index = index;
  state.player.current = null;
  state.player.loading = true;
  setView("watch");
  if (deferredMixItem && deferredMixSeedVid) {
    const mixLoadToken = state.player._loadingId + 1;
    _resolvePlaylistOrMixItems(deferredMixItem)
      .then((resolved) => {
        if (!Array.isArray(resolved) || !resolved.length) return;
        const curVid = _extractVideoIdFromUrl(state.player.current?.url || state.player.queue?.[state.player.index]?.url || "");
        if (curVid !== deferredMixSeedVid && state.player._loadingId !== mixLoadToken) return;
        const currentEntry = state.player.queue[state.player.index] || resolved[0];
        const rest = resolved.filter((it) => _extractVideoIdFromUrl(it.url) !== deferredMixSeedVid);
        state.player.queue = [currentEntry, ...rest];
        state.player.index = 0;
        _updateWatchQueue();
        _scheduleAddedQueuePrefetch();
      })
      .catch(() => {});
  }
  await loadWebPlayerItem(index);
}

let _ytWatchSession = null;

function _randomCpn() {
  const chars = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";
  let out = "";
  for (let i = 0; i < 16; i += 1) {
    out += chars[Math.floor(Math.random() * chars.length)];
  }
  return out;
}

function _currentPlaybackPosition() {
  try {
    if (state.player.vjs && !state.player.vjs.isDisposed()) {
      return {
        currentTime: Number(state.player.vjs.currentTime() || 0),
        duration: Number(state.player.vjs.duration() || 0) || null,
        paused: Boolean(state.player.vjs.paused()),
      };
    }
    const audio = _getAudioEl();
    if (audio) {
      return {
        currentTime: Number(audio.currentTime || 0),
        duration: Number(audio.duration || 0) || null,
        paused: Boolean(audio.paused),
      };
    }
  } catch (_) {}
  return { currentTime: 0, duration: null, paused: false };
}

const _sessionWatchedIds = new Set();

function _extractYtVideoId(raw) {
  const s = String(raw || "").trim();
  if (!s) return "";
  if (/^[A-Za-z0-9_-]{11}$/.test(s)) return s;
  const m = s.match(/(?:[?&]v=|youtu\.be\/|\/shorts\/|\/embed\/)([A-Za-z0-9_-]{11})/);
  return m ? m[1] : "";
}

function _isLocallyWatchedId(vid) {
  if (!vid) return false;
  if (_sessionWatchedIds.has(vid)) return true;
  const hist = state.history || [];
  for (let i = 0; i < hist.length; i++) {
    const h = hist[i];
    if (_extractYtVideoId(h.url || h.target || h.id) === vid) return true;
  }
  return false;
}

function _getWatchedPercent(item) {
  if (!item) return 0;
  if (_isRecommendedMix(item) || item.resultType === "artist" || item.resultType === "album") return 0;
  const ytPct = Number(item.watchedPercent || 0);
  if (ytPct > 0) return Math.min(100, Math.round(ytPct));
  const vid = _extractYtVideoId(item.url || item.id);
  if (_isLocallyWatchedId(vid)) return 100;
  return 0;
}

function _isWatchedVideo(item) {
  return _getWatchedPercent(item) >= 80;
}

function _stopYtWatchReporting(sendFinalPause = true) {
  const sess = _ytWatchSession;
  if (sess?.timer) {
    clearInterval(sess.timer);
  }
  _ytWatchSession = null;
  if (sendFinalPause && sess) {
    const pos = _currentPlaybackPosition();
    if (pos.currentTime >= 5 && pos.currentTime > sess.lastSentAt + 2) {
      api.post("/api/youtube/watch-report", {
        url: sess.url,
        eventType: "pause",
        startTime: sess.lastSentAt,
        currentTime: pos.currentTime,
        duration: pos.duration || sess.duration,
        cpn: sess.cpn,
      }).catch(() => {});
    }
  }
}

function _finishYtWatchReporting() {
  if (!_ytWatchSession) return;
  const sess = _ytWatchSession;
  _stopYtWatchReporting(false);
  const pos = _currentPlaybackPosition();
  const dur = pos.duration || sess.duration || null;
  api.post("/api/youtube/watch-report", {
    url: sess.url,
    eventType: "ended",
    startTime: sess.lastSentAt,
    currentTime: Math.max(pos.currentTime || 0, dur || 15),
    duration: dur,
    cpn: sess.cpn,
  }).catch(() => {});
}

function _startYtWatchReporting(item) {
  _stopYtWatchReporting(true);
  const url = String(item?.url || "");
  if (!/(?:youtube\.com|youtu\.be)/i.test(url)) return;
  const vid = _extractYtVideoId(url);
  if (vid) _sessionWatchedIds.add(vid);
  const cpn = _randomCpn();
  const sess = {
    url,
    cpn,
    duration: Number(item?.duration || 0) || null,
    lastSentAt: 0,
    timer: null,
  };
  _ytWatchSession = sess;
  // Report initial playback start so YouTube registers the view in Watch History immediately
  api.post("/api/youtube/watch-report", {
    url,
    eventType: "start",
    startTime: 0,
    currentTime: 0.5,
    duration: sess.duration,
    cpn,
  }).catch(() => {});
  // Periodically send watchtime pings while playing so YouTube's recommendation algorithm learns watch duration
  sess.timer = setInterval(() => {
    if (_ytWatchSession !== sess) return;
    const pos = _currentPlaybackPosition();
    if (pos.paused || pos.currentTime < 5) return;
    if (pos.duration && !sess.duration) {
      sess.duration = pos.duration;
      if (state.player.current && (!state.player.current.durationText || state.player.current.durationText === "--:--")) {
        state.player.current.duration = Math.round(pos.duration);
        state.player.current.durationText = _formatTime(pos.duration);
      }
    }
    if (pos.currentTime - sess.lastSentAt < 12) return;
    const prevSent = sess.lastSentAt;
    sess.lastSentAt = pos.currentTime;
    api.post("/api/youtube/watch-report", {
      url: sess.url,
      eventType: "progress",
      startTime: prevSent,
      currentTime: pos.currentTime,
      duration: pos.duration || sess.duration,
      cpn: sess.cpn,
    }).catch(() => {});
  }, 15000);
}

async function loadWebPlayerItem(index, opts = {}) {
  const item = state.player.queue[index];
  if (!item) return;
  const loadId = ++state.player._loadingId;
  state.player.index = index;
  state.player.current = item;
  _scheduleAddedQueuePrefetch();
  _startLoadingStatus("Conectando con YouTube...");
  if (item.sourceContext && state.party?.active) {
    state.player.sourceContext = item.sourceContext;
  }
  renderWatch();
  _updateWatchMeta();
  _updateWatchQueue();
  _updateWatchRelated();
  if (state.view !== "watch") {
    _showMiniPlayer();
  }

  if (opts?.fromPartySync) {
    _partyMediaLoadingLock = true;
    _lockPartySync(1500);
  }
  state.player._lenMismatchVid = "";
  if (!opts?.isAutoRecovery) {
    state.player._autoRecoverKey = "";
  }
  try {
    _startYtWatchReporting(item);
    if (state.player.sourceContext === "music" || state.player.audioOnly) {
      await _loadMusicItem(item, loadId, opts);
    } else {
      await _loadVideoItem(item, loadId, opts);
    }
    if (state.player._loadingId !== loadId) {
      if (opts?.fromPartySync) _partyMediaLoadingLock = false;
      return;
    }
    _partyLastSyncedUrl = item.url;
    if (opts?.fromPartySync) {
      setTimeout(() => {
        _partyMediaLoadingLock = false;
        if (state.player._loadingId !== loadId) return;
        _applyMediaSync(Boolean(opts.targetPlaying), Number(opts.targetPos || 0), Number(opts.targetRate || 1));
      }, 350);
    } else if (state.party?.active && state.party.role === "host") {
      _pushHostPlaybackSync({ currentIndex: index, positionSecs: 0, isPlaying: true });
    }
  } catch (err) {
    if (opts?.fromPartySync) _partyMediaLoadingLock = false;
    if (state.player._loadingId !== loadId) return;
    _stopLoadingStatus();
    const msg = err?.message || String(err || "Error inesperado");
    if (_isMembersOnlyError(msg)) {
      _markMembersOnlyByUrl(item.url);
    }
    _updateWatchMeta(msg);
  }
}

function _resolveDesktopPlayer() {
  const preferred = (state.config?.defaultPlayer || "mpv").toLowerCase();
  const caps = state.player.capabilities || {};
  if (preferred === "vlc") {
    return {
      preferred: "vlc",
      available: !!caps.vlcAvailable,
      path: caps.vlcPath || state.config?.players?.vlc || "vlc",
    };
  }
  return {
    preferred: "mpv",
    available: !!caps.mpvAvailable,
    path: caps.mpvPath || state.config?.players?.mpv || "mpv",
  };
}

function _getAudioEl() {
  return document.getElementById("webPlayerAudio_html5_api") || $("#webPlayerAudio");
}

async function _loadMusicItem(item, loadId, opts = {}) {
  const t0 = performance.now();
  const refreshParam = opts?.forceRefresh ? "&refresh=1" : "";
  const info = await api.get(`/api/player/audio?url=${encodeURIComponent(item.url)}${refreshParam}`);
  const infoMs = Math.round(performance.now() - t0);
  if (state.player._loadingId !== loadId) return;
  const audio = _getAudioEl();
  if (!audio) return;
  state.player.current = { ...item, ...(info.item || {}) };
  _setCurrentLoudnessDb(info.loudnessDb);
  _stopLoadingStatus();
  const rawSrc = info.streamUrl || info.proxyUrl || "";
  const isHls = rawSrc.includes(".m3u8") || rawSrc.includes("hls_playlist") || rawSrc.includes("/manifest/hls");
  const isDashAudio = !isHls
    && info.audio?.ext !== "webm"
    && Boolean(info.audio?.initRange && info.audio?.indexRange);
  const proxiedSrc = isDashAudio
    ? streamDashProxyUrl(item.url, "audio")
    : streamProxyUrl(rawSrc);
  const vhsMimeType = isDashAudio ? "application/dash+xml" : "application/x-mpegURL";
  if (IS_TAURI && (isHls || isDashAudio) && window.videojs) {
    if (!state.player.audioVjs || state.player.audioVjs.isDisposed()) {
      _applySavedVolumeToMusic();
      state.player.audioVjs = videojs("webPlayerAudio", {
        controls: false,
        autoplay: true,
        preload: "auto",
        html5: { vhs: { overrideNative: true } },
      });
      state.player.audioVjs.ready(() => {
        _applySavedVolumeToMusic();
      });
      state.player.audioVjs.on("loadstart", () => {
        _applySavedVolumeToMusic();
      });
      state.player.audioVjs.on("loadedmetadata", () => {
        _applySavedVolumeToMusic();
      });
      state.player.audioVjs.on("waiting", () => {
        if (!state.player.audioVjs?.paused()) {
          _setMusicBuffering(true);
          _armMusicStallWatchdog(
            () => state.player.audioVjs?.currentTime() || 0,
            () => !state.player.audioVjs || state.player.audioVjs.isDisposed() || state.player.audioVjs.paused(),
          );
        }
      });
      state.player.audioVjs.on("stalled", () => {
        if (!state.player.audioVjs?.paused()) {
          _setMusicBuffering(true);
          _armMusicStallWatchdog(
            () => state.player.audioVjs?.currentTime() || 0,
            () => !state.player.audioVjs || state.player.audioVjs.isDisposed() || state.player.audioVjs.paused(),
          );
        }
      });
      state.player.audioVjs.on("play", () => {
        _resumeMusicAudioGraph();
      });
      state.player.audioVjs.on("playing", () => {
        _resumeMusicAudioGraph();
        _setMusicBuffering(false);
      });
      state.player.audioVjs.on("canplay", () => {
        _setMusicBuffering(false);
      });
      state.player.audioVjs.on("pause", () => {
        _setMusicBuffering(false);
      });
      state.player.audioVjs.on("error", () => {
        _setMusicBuffering(false);
        const err = state.player.audioVjs?.error();
        const curUrl = state.player.current?.url || "";
        const recoverKey = `audio|${curUrl}`;
        const resumeTime = Number(state.player.audioVjs?.currentTime() || 0);
        const willRecover = Boolean(curUrl && !state.player.loading && state.player._autoRecoverKey !== recoverKey);
        _logWebPlayer("audio_vjs_error", {
          url: curUrl,
          code: err?.code ?? "",
          msg: err?.message || "",
          t: Number.isFinite(resumeTime) ? resumeTime.toFixed(2) : "",
          willRecover,
        });
        if (willRecover) {
          state.player._autoRecoverKey = recoverKey;
          toast("Reconectando stream de audio...");
          loadWebPlayerItem(state.player.index, {
            forceRefresh: true,
            isAutoRecovery: true,
            resumeTime: Number.isFinite(resumeTime) && resumeTime > 1 ? resumeTime : 0,
          });
          return;
        }
        const rawMsg = String(err?.message || "");
        const isVhsErr = /no available working or supported playlists|playback cannot continue/i.test(rawMsg);
        _updateWatchMeta(isVhsErr
          ? "El stream de audio dejó de responder o expiró. Pulsa 'Reintentar'."
          : (rawMsg || "Error al reproducir el audio."));
      });
      state.player.audioVjs.on("timeupdate", () => {
        const ct = state.player.audioVjs?.currentTime() || 0;
        _onMusicTimeProgress(ct);
        _maybePrefetchNextItem(ct);
      });
    }
    _setMusicBuffering(true);
    _applySavedVolumeToMusic();
    state.player.audioVjs.src({ src: proxiedSrc, type: vhsMimeType });
    let musicPerfLogged = false;
    const logMusicPerf = () => {
      if (musicPerfLogged || state.player._loadingId !== loadId) return;
      musicPerfLogged = true;
      const totalMs = Math.round(performance.now() - t0);
      const mode = isDashAudio ? "dash" : "hls";
      const graph = _mediaAudioGraphs.get(_getAudioEl());
      const normGain = _getLoudnessGainFactor(undefined, Boolean(graph));
      console.info(
        `[playzi-perf] music info=${infoMs}ms total=${totalMs}ms mode=${mode} refresh=${Boolean(opts?.forceRefresh)}`
      );
      _logWebPlayer("audio_load_ready", {
        url: item.url,
        mode,
        aItag: info.audio?.formatId || "",
        infoMs,
        totalMs,
        loudnessDb: state.player.currentLoudnessDb ?? "null",
        normGain: Number.isFinite(normGain) ? normGain.toFixed(3) : "1.000",
        audioGraph: graph ? graph.ctx.state : "fallback",
        refresh: Boolean(opts?.forceRefresh),
      });
    };
    state.player.audioVjs.one("canplay", logMusicPerf);
    state.player.audioVjs.one("playing", logMusicPerf);
    if (opts?.resumeTime > 1) {
      const targetTime = opts.resumeTime;
      state.player.audioVjs.one("canplay", () => {
        if (state.player._loadingId === loadId && state.player.audioVjs && !state.player.audioVjs.isDisposed()) {
          state.player.audioVjs.currentTime(targetTime);
        }
      });
    }
    _applySavedVolumeToMusic();
    state.player.audioVjs.play().catch(() => {});
    _armMusicStallWatchdog(
      () => state.player.audioVjs?.currentTime() || 0,
      () => !state.player.audioVjs || state.player.audioVjs.isDisposed() || state.player.audioVjs.paused(),
    );
  } else {
    let targetAudio = audio;
    if (state.player.audioVjs && !state.player.audioVjs.isDisposed()) {
      try { state.player.audioVjs.dispose(); } catch (_) {}
      state.player.audioVjs = null;
      // videojs.dispose() removes the <audio> element from the DOM; recreate it for native playback.
      const card = document.querySelector(".music-player-card");
      if (card && !document.getElementById("webPlayerAudio")) {
        const fresh = document.createElement("audio");
        fresh.id = "webPlayerAudio";
        fresh.autoplay = true;
        fresh.crossOrigin = "anonymous";
        card.appendChild(fresh);
        if (state.player._listenerAbort) {
          state.player._listenerAbort.abort();
        }
        const ac = new AbortController();
        state.player._listenerAbort = ac;
        const sig = { signal: ac.signal };
        fresh.addEventListener("ended", () => { _onTrackEnded(); }, sig);
        _setupMusicListeners(sig);
        targetAudio = fresh;
      }
    }
    if (!targetAudio) return;
    targetAudio.onerror = () => {
      if (state.player._loadingId !== loadId) return;
      const code = targetAudio.error?.code;
      const curUrl = state.player.current?.url || "";
      const recoverKey = `audio|${curUrl}`;
      if (IS_TAURI && curUrl && isUrl(curUrl) && state.player._autoRecoverKey !== recoverKey) {
        state.player._autoRecoverKey = recoverKey;
        const resumeTime = Number(targetAudio.currentTime || 0);
        toast("Reconectando stream de audio...");
        loadWebPlayerItem(state.player.index, {
          forceRefresh: true,
          isAutoRecovery: true,
          resumeTime: Number.isFinite(resumeTime) && resumeTime > 1 ? resumeTime : 0,
        });
        return;
      }
      _updateWatchMeta(`Error de audio (código ${code || "?"}). Prueba con 'Abrir externo'.`);
    };
    _applySavedVolumeToMusic();
    targetAudio.src = proxiedSrc;
    targetAudio.load();
    _applySavedVolumeToMusic();
    targetAudio.play().catch(() => {});
    _armMusicStallWatchdog(() => targetAudio.currentTime, () => targetAudio.paused);
  }
  _updateWatchMeta();
  _updateWatchQueue();
  _updateWatchRelated();
  _updateMediaSession();
}

// Warm the backend stream cache for upcoming queue items according to user settings
// (queuePrefetchCount & queuePrefetchDelaySecs). Newly added queue items wait 5 seconds
// before being prefetched so accidentally queued items are not cached unnecessarily.
const PREFETCH_DEFAULT_COUNT = 1;
const PREFETCH_DEFAULT_DELAY_SECONDS = 5;
const PREFETCH_NEW_ITEM_GRACE_MS = 5000;
const PREFETCH_CACHE_TTL_MS = 20 * 60 * 1000;
const PREFETCH_MAX_CONCURRENT = 2;
const _prefetchedStreamMap = new Map();
const _queueItemAddedAt = new Map();
const _queuePrefetchPending = [];
const _queuePrefetchInFlight = new Set();
let _queueAddedPrefetchTimer = null;

function _getQueuePrefetchCount() {
  const raw = state.config?.queuePrefetchCount;
  if (raw === null || raw === undefined || raw === "") return PREFETCH_DEFAULT_COUNT;
  const n = Number(raw);
  if (!Number.isFinite(n)) return PREFETCH_DEFAULT_COUNT;
  return Math.max(0, Math.min(10, Math.trunc(n)));
}

function _getQueuePrefetchDelaySecs() {
  const raw = state.config?.queuePrefetchDelaySecs;
  if (raw === null || raw === undefined || raw === "") return PREFETCH_DEFAULT_DELAY_SECONDS;
  const n = Number(raw);
  if (!Number.isFinite(n)) return PREFETCH_DEFAULT_DELAY_SECONDS;
  return Math.max(0, Math.min(600, Math.trunc(n)));
}

function _resetQueueAddedTracking() {
  _queueItemAddedAt.clear();
  if (_queueAddedPrefetchTimer) {
    clearTimeout(_queueAddedPrefetchTimer);
    _queueAddedPrefetchTimer = null;
  }
}

function _markQueueItemsAdded(entries) {
  if (!Array.isArray(entries) || !entries.length) return;
  const now = Date.now();
  let added = false;
  for (const entry of entries) {
    if (entry && entry.url && isUrl(entry.url) && !_queueItemAddedAt.has(entry.url)) {
      _queueItemAddedAt.set(entry.url, now);
      added = true;
    }
  }
  if (added) _scheduleAddedQueuePrefetch();
}

function _pruneQueueAddedTracking() {
  if (!_queueItemAddedAt.size) return;
  const activeUrls = new Set(state.player.queue.map((it) => it?.url).filter(Boolean));
  for (const url of _queueItemAddedAt.keys()) {
    if (!activeUrls.has(url)) _queueItemAddedAt.delete(url);
  }
}

function _scheduleAddedQueuePrefetch() {
  if (_queueAddedPrefetchTimer) {
    clearTimeout(_queueAddedPrefetchTimer);
    _queueAddedPrefetchTimer = null;
  }
  _pruneQueueAddedTracking();
  const count = _getQueuePrefetchCount();
  if (count <= 0 || !state.player.current) return;

  const now = Date.now();
  const upcoming = state.player.queue.slice(state.player.index + 1, state.player.index + 1 + count);
  let minRemainingMs = Infinity;
  let hasReadyAdded = false;

  for (const item of upcoming) {
    if (!item?.url || !isUrl(item.url)) continue;
    const addedAt = _queueItemAddedAt.get(item.url);
    if (addedAt === undefined) continue;
    const remaining = PREFETCH_NEW_ITEM_GRACE_MS - (now - addedAt);
    if (remaining <= 0) {
      hasReadyAdded = true;
    } else if (remaining < minRemainingMs) {
      minRemainingMs = remaining;
    }
  }

  if (hasReadyAdded) {
    _prefetchUpcomingItems({ allowMaturedAdded: true, playbackReady: false });
  }
  if (Number.isFinite(minRemainingMs)) {
    _queueAddedPrefetchTimer = setTimeout(() => {
      _queueAddedPrefetchTimer = null;
      _prefetchUpcomingItems({ allowMaturedAdded: true, playbackReady: false });
      _scheduleAddedQueuePrefetch();
    }, minRemainingMs + 25);
  }
}

function _maybePrefetchNextItem(currentTime) {
  const count = _getQueuePrefetchCount();
  if (count <= 0) return;
  const delaySecs = _getQueuePrefetchDelaySecs();
  const playbackReady = Number.isFinite(currentTime) && currentTime >= delaySecs;
  _prefetchUpcomingItems({ allowMaturedAdded: true, playbackReady });
}

function _prefetchUpcomingItems({ allowMaturedAdded = true, playbackReady = false } = {}) {
  const count = _getQueuePrefetchCount();
  if (count <= 0) return;
  _pruneQueueAddedTracking();
  const now = Date.now();
  const isAudio = state.player.sourceContext === "music" || state.player.audioOnly;
  const rawQuality = state.config?.playbackQuality || "best";
  const upcoming = state.player.queue.slice(state.player.index + 1, state.player.index + 1 + count);

  for (const item of upcoming) {
    if (!item || !item.url || !isUrl(item.url)) continue;
    const addedAt = _queueItemAddedAt.get(item.url);
    if (addedAt !== undefined) {
      if (!allowMaturedAdded || (now - addedAt) < PREFETCH_NEW_ITEM_GRACE_MS) continue;
    } else if (!playbackReady) {
      continue;
    }
    _enqueueStreamPrefetch(item, isAudio, rawQuality);
  }
}

function _enqueueStreamPrefetch(item, isAudio, rawQuality) {
  const cacheKey = `${item.url}|${isAudio ? "audio" : rawQuality}`;
  const now = Date.now();
  const prevTs = _prefetchedStreamMap.get(cacheKey);
  if (prevTs && (now - prevTs) < PREFETCH_CACHE_TTL_MS) return;
  if (_queuePrefetchInFlight.has(cacheKey)) return;
  if (_queuePrefetchPending.some((task) => task.cacheKey === cacheKey)) return;

  _queuePrefetchPending.push({ item, isAudio, rawQuality, cacheKey });
  _drainQueuePrefetch();
}

function _drainQueuePrefetch() {
  while (_queuePrefetchInFlight.size < PREFETCH_MAX_CONCURRENT && _queuePrefetchPending.length > 0) {
    const task = _queuePrefetchPending.shift();
    if (!task) break;
    const { item, isAudio, rawQuality, cacheKey } = task;
    // Skip if the item was removed from the upcoming prefetch window while queued
    const count = _getQueuePrefetchCount();
    const stillUpcoming = state.player.queue
      .slice(state.player.index + 1, state.player.index + 1 + count)
      .some((q) => q?.url === item.url);
    if (!stillUpcoming) continue;

    const now = Date.now();
    const prevTs = _prefetchedStreamMap.get(cacheKey);
    if (prevTs && (now - prevTs) < PREFETCH_CACHE_TTL_MS) continue;

    _prefetchedStreamMap.set(cacheKey, now);
    if (_prefetchedStreamMap.size > 64) {
      const oldestKey = _prefetchedStreamMap.keys().next().value;
      if (oldestKey) _prefetchedStreamMap.delete(oldestKey);
    }
    _queuePrefetchInFlight.add(cacheKey);
    const quality = encodeURIComponent(rawQuality);

    let req;
    if (IS_TAURI) {
      const endpoint = isAudio
        ? `/api/player/audio?url=${encodeURIComponent(item.url)}&prefetch=1`
        : `/api/player/info?url=${encodeURIComponent(item.url)}&quality=${quality}&prefetch=1`;
      req = api.get(endpoint);
    } else {
      const endpoint = isAudio
        ? `/api/player/audio?url=${encodeURIComponent(item.url)}&prefetch=1`
        : item.manifestUrl
          ? item.manifestUrl
          : `/api/player/manifest.mpd?url=${encodeURIComponent(item.url)}&quality=${quality}`;
      req = fetch(endpoint).then((r) => {
        if (!r.ok) throw new Error(`HTTP ${r.status}`);
        return r;
      });
    }

    req
      .catch(() => {
        _prefetchedStreamMap.delete(cacheKey);
      })
      .finally(() => {
        _queuePrefetchInFlight.delete(cacheKey);
        _drainQueuePrefetch();
      });
  }
}

async function _loadVideoItem(item, loadId, opts = {}) {
  if (!opts?.keepAudioLang && !opts?.isAutoRecovery) {
    state.player.audioTracks = null;
    state.player.audioLang = null;
  }
  state.player.availableQualities = null;
  state.player.currentHeight = null;
  const rawQuality = state.config?.playbackQuality || "best";
  state.player.activeQuality = rawQuality;
  const quality = encodeURIComponent(rawQuality);
  const refreshParam = opts?.forceRefresh ? "&refresh=1" : "";
  const audioLangParam = state.player.audioLang
    ? `&audio_lang=${encodeURIComponent(state.player.audioLang)}`
    : "";

  // Desktop integrated mode: play inside Playzi via Video.js + local playzi-stream:// HLS proxy.
  // External players (VLC / mpv) remain available via the "Abrir externo" button and local files.
  if (IS_TAURI) {
    // Load rich details (description, dates, chapters, captions, storyboards, comments) in parallel
    _loadVideoDetails(item, loadId);
    _logWebPlayer("video_load_start", {
      url: item.url,
      q: rawQuality,
      audioLang: state.player.audioLang || "default",
      refresh: Boolean(opts?.forceRefresh),
      autoRecovery: Boolean(opts?.isAutoRecovery),
      resumeTime: opts?.resumeTime ? Number(opts.resumeTime).toFixed(2) : 0,
    });
    const t0 = performance.now();
    const info = await api.get(`/api/player/info?url=${encodeURIComponent(item.url)}&quality=${quality}${refreshParam}${audioLangParam}`);
    const infoMs = Math.round(performance.now() - t0);
    if (state.player._loadingId !== loadId) return;
    state.player.current = { ...item, ...(info.item || {}) };
    _setCurrentLoudnessDb(info.loudnessDb);
    state.player.availableQualities = Array.isArray(info.availableQualities) && info.availableQualities.length
      ? info.availableQualities
      : null;
    if (Array.isArray(info.audioTracks) && info.audioTracks.length) {
      state.player.audioTracks = info.audioTracks;
    }
    state.player.currentHeight = info.video?.height || null;
    _setLoadingStage("Iniciando reproductor...");
    const rawSrc = info.streamUrl || info.video?.url || "";
    if (rawSrc) {
      await ensureVideoPlayer();
      if (state.player._loadingId !== loadId) return;
      const player = state.player.vjs;
      _clearPlayerSubtitles(player);
      const qualityBtn = player.controlBar?.getChild("QualityButton");
      if (qualityBtn) qualityBtn.update();
      const audioBtn = player.controlBar?.getChild("AudioLangButton");
      if (audioBtn) {
        if (Array.isArray(state.player.audioTracks) && state.player.audioTracks.length > 1) {
          audioBtn.show();
          audioBtn.update();
        } else {
          audioBtn.update();
        }
      }
      if (state.player.details) _applyVideoDetailsToPlayer(state.player.details);
      const isHls = rawSrc.includes(".m3u8") || rawSrc.includes("hls_playlist") || rawSrc.includes("/manifest/hls");
      const videoHasAudio = Boolean(info.video?.acodec && info.video.acodec !== "none");
      const hlsAudioUrl = info.hlsAudio?.url || "";
      const isDashPair = !isHls && !videoHasAudio
        && info.video?.ext !== "webm" && info.audio?.ext !== "webm"
        && Boolean(info.video?.initRange && info.video?.indexRange && info.audio?.initRange && info.audio?.indexRange);
      const proxiedSrc = isDashPair
        ? streamDashProxyUrl(item.url, rawQuality, state.player.audioLang)
        : (isHls && !videoHasAudio && hlsAudioUrl)
          ? streamMasterProxyUrl(rawSrc, hlsAudioUrl, {
              vcodec: info.video?.vcodec || "",
              acodec: info.hlsAudio?.acodec || "",
              width: info.video?.width || 0,
              height: info.video?.height || 0,
              bandwidth: info.video?.tbr ? Math.round(info.video.tbr * 1000) : 0,
            })
          : streamProxyUrl(rawSrc);
      const mimeType = isDashPair
        ? "application/dash+xml"
        : isHls
          ? "application/x-mpegURL"
          : (info.video?.ext === "webm" ? "video/webm" : "video/mp4");
      _setLoadingStage("Cargando video en búfer...");
      _applySavedVolumeToVideo(player);
      player.src({ src: proxiedSrc, type: mimeType });
      let initBufferTimer = null;
      const clearInitBufferTimer = () => {
        if (initBufferTimer) {
          clearTimeout(initBufferTimer);
          initBufferTimer = null;
        }
      };
      const finishLoad = () => {
        clearInitBufferTimer();
        if (state.player._loadingId !== loadId) return;
        if (state.player.loading) {
          const totalMs = Math.round(performance.now() - t0);
          const mode = isDashPair ? "dash" : (isHls ? "hls" : "direct");
          console.info(
            `[playzi-perf] info=${infoMs}ms total=${totalMs}ms mode=${mode} q=${info.video?.height || "?"}p refresh=${Boolean(opts?.forceRefresh)}`
          );
          const mediaEl = _getVideoMediaEl(player);
          const graph = mediaEl ? _mediaAudioGraphs.get(mediaEl) : null;
          const normGain = _getLoudnessGainFactor(undefined, Boolean(graph));
          _logWebPlayer("video_load_ready", {
            url: item.url,
            mode,
            q: `${info.video?.height || "?"}p`,
            vItag: info.video?.formatId || "",
            aItag: info.audio?.formatId || "",
            infoMs,
            totalMs,
            loudnessDb: state.player.currentLoudnessDb ?? "null",
            normGain: Number.isFinite(normGain) ? normGain.toFixed(3) : "1.000",
            audioGraph: graph ? graph.ctx.state : "fallback",
            refresh: Boolean(opts?.forceRefresh),
          });
          _stopLoadingStatus();
          _updateWatchMeta();
        }
      };
      initBufferTimer = setTimeout(() => {
        initBufferTimer = null;
        if (state.player._loadingId !== loadId || !state.player.loading || player.isDisposed()) return;
        const recoverKey = `video|${item.url}|${state.player.activeQuality || "best"}`;
        const willRecover = state.player._autoRecoverKey !== recoverKey;
        _logWebPlayer("video_init_buffer_timeout", {
          url: item.url,
          q: state.player.activeQuality || "best",
          mode: isDashPair ? "dash" : (isHls ? "hls" : "direct"),
          willRecover,
        });
        if (willRecover) {
          state.player._autoRecoverKey = recoverKey;
          toast("Reconectando stream...");
          loadWebPlayerItem(state.player.index, {
            forceRefresh: true,
            isAutoRecovery: true,
            resumeTime: opts?.resumeTime > 1 ? opts.resumeTime : 0,
          });
        } else {
          _stopLoadingStatus();
          _updateWatchMeta("El búfer de video tardó demasiado en responder. Pulsa 'Reintentar' o prueba con otra calidad.");
        }
      }, 15000);
      player.one("canplay", finishLoad);
      player.one("playing", finishLoad);
      player.one("loadeddata", finishLoad);
      player.one("error", finishLoad);
      if (opts?.resumeTime > 1) {
        const targetTime = opts.resumeTime;
        player.one("canplay", () => {
          if (state.player._loadingId === loadId && !player.isDisposed()) {
            player.currentTime(targetTime);
          }
        });
      }
      _applySavedVolumeToVideo(player);
      player.play().catch(() => {});
    } else {
      _stopLoadingStatus();
      _updateWatchMeta("No se pudo resolver un stream reproducible. Puedes intentar con 'Abrir externo'.");
      return;
    }
    _updateWatchMeta();
    _updateWatchQueue();
    _updateWatchRelated();
    _updateMediaSession();
    return;
  }

  // Warm the manifest in parallel with /info: both share the same yt-dlp
  // extraction via the backend single-flight, so the player's manifest
  // request later is a cache hit instead of a second round-trip.
  if (!item.manifestUrl) {
    fetch(`/api/player/manifest.mpd?url=${encodeURIComponent(item.url)}&quality=${quality}`).catch(() => {});
  }
  const info = item.manifestUrl
    ? { manifestUrl: item.manifestUrl, item }
    : await api.get(`/api/player/info?url=${encodeURIComponent(item.url)}&quality=${quality}`);
  if (state.player._loadingId !== loadId) return;
  state.player.availableQualities = Array.isArray(info.availableQualities) && info.availableQualities.length
    ? info.availableQualities
    : null;
  state.player.currentHeight = info.video?.height || null;
  await ensureVideoPlayer();
  if (state.player._loadingId !== loadId) return;
  const player = state.player.vjs;
  const qualityBtn = player.controlBar?.getChild("QualityButton");
  if (qualityBtn) qualityBtn.update();
  const audioBtn = player.controlBar?.getChild("AudioLangButton");
  if (audioBtn) { audioBtn.show(); audioBtn.update(); }
  _setCurrentLoudnessDb(info.loudnessDb ?? item.loudnessDb);
  _applySavedVolumeToVideo(player);
  player.src({ type: "application/dash+xml", src: info.manifestUrl });
  _applySavedVolumeToVideo(player);
  player.play().catch(() => {});
  state.player.current = { ...item, ...(info.item || {}) };
  state.player.loading = false;
  _updateWatchMeta();
  _updateWatchQueue();
  _updateWatchRelated();
  _updateMediaSession();
}

async function ensureVideoPlayer() {
  if (!window.videojs) throw new Error("Video.js no está cargado.");
  if (state.player.vjs && !state.player.vjs.isDisposed()) return;
  let videoEl = document.getElementById("webPlayerVideo");
  if (!videoEl) {
    renderWatch();
    videoEl = document.getElementById("webPlayerVideo");
  }
  if (!videoEl) throw new Error("No se encontró el contenedor de video.");
  // Apply saved volume & mute synchronously before Video.js initializes
  // so autoplay never blasts at 100% or clobbers localStorage on startup.
  _applySavedVolumeToVideo(null, videoEl);
  const player = videojs(videoEl, {
    controls: true,
    autoplay: true,
    preload: "auto",
    fill: true,
    playbackRates: [0.25, 0.5, 0.75, 1, 1.25, 1.5, 1.75, 2],
    html5: { vhs: { overrideNative: true } },
    userActions: {
      click: () => {
        if (!_partyCanPlayPause()) return;
        if (player.paused()) player.play().catch(() => {});
        else player.pause();
      },
      doubleClick: true,
      hotkeys: false,
    },
  });
  state.player.vjs = player;
  let volumeReady = false;
  const _forwardBufferSecs = () => {
    try {
      const ct = Number(player.currentTime() || 0);
      const buf = player.buffered();
      if (!buf || !buf.length) return 0;
      for (let i = 0; i < buf.length; i += 1) {
        if (buf.start(i) <= ct + 0.25 && buf.end(i) >= ct) {
          return Math.max(0, buf.end(i) - ct);
        }
      }
    } catch (_) {}
    return 0;
  };
  player.on("error", () => {
    const err = player.error();
    const rawMsg = String(err?.message || "");
    const isVhsPlaylistErr = /no available working or supported playlists|playback cannot continue/i.test(rawMsg);
    const curUrl = state.player.current?.url || "";
    const recoverKey = `video|${curUrl}|${state.player.activeQuality || "best"}`;
    const resumeTime = Number(player.currentTime() || 0);
    const willRecover = Boolean(
      IS_TAURI &&
      curUrl &&
      (isVhsPlaylistErr || err?.code === 2 || err?.code === 3 || err?.code === 4) &&
      state.player._autoRecoverKey !== recoverKey
    );
    _logWebPlayer("video_vjs_error", {
      url: curUrl,
      code: err?.code ?? "",
      msg: rawMsg,
      t: Number.isFinite(resumeTime) ? resumeTime.toFixed(2) : "",
      bufAhead: _forwardBufferSecs().toFixed(2),
      willRecover,
    });
    if (willRecover) {
      state.player._autoRecoverKey = recoverKey;
      toast("Reconectando stream...");
      loadWebPlayerItem(state.player.index, {
        forceRefresh: true,
        isAutoRecovery: true,
        resumeTime: Number.isFinite(resumeTime) && resumeTime > 1 ? resumeTime : 0,
      });
      return;
    }
    const messages = {
      1: "Reproducción cancelada.",
      2: "Error de red al cargar el video. Revisa tu conexión o reintenta.",
      3: "Error al decodificar el video. Prueba con otra calidad.",
      4: "Formato no compatible con el reproductor web. Prueba con un reproductor externo (MPV/VLC) o baja la calidad.",
      5: "El video está cifrado y no se puede reproducir.",
    };
    const msg = isVhsPlaylistErr
      ? "La playlist HLS dejó de responder o expiró. Pulsa 'Reintentar' o prueba con otra calidad."
      : (messages[err?.code] || rawMsg || "Error de reproducción");
    toast(msg);
    _updateWatchMeta(msg);
  });
  player.on("ended", () => {
    _ambientStop();
    _onTrackEnded();
  });
  let _bufferPillTimer = null;
  let _videoStallWatchdog = null;
  let _videoStallAnchorTime = null;
  let _videoStallNudged = false;
  let _stablePlayTimer = null;
  const _clearStablePlayTimer = () => {
    if (_stablePlayTimer) {
      clearTimeout(_stablePlayTimer);
      _stablePlayTimer = null;
    }
  };
  const _armStablePlayReset = () => {
    _clearStablePlayTimer();
    if (!state.player._autoRecoverKey) return;
    _stablePlayTimer = setTimeout(() => {
      _stablePlayTimer = null;
      if (!player.isDisposed() && !player.paused() && !state.player.loading) {
        state.player._autoRecoverKey = "";
      }
    }, 15000);
  };
  const _hasForwardBuffer = (minSecs = 2.0) => _forwardBufferSecs() >= minSecs;
  const _clearVideoStallWatchdog = () => {
    if (_videoStallWatchdog) {
      clearTimeout(_videoStallWatchdog);
      _videoStallWatchdog = null;
    }
    _videoStallAnchorTime = null;
  };
  const _isCurrentLenMismatch = () => {
    const mismatchVid = state.player._lenMismatchVid || "";
    if (!mismatchVid) return false;
    return _extractVideoIdFromUrl(state.player.current?.url || "") === mismatchVid;
  };
  const _armVideoStallWatchdog = (delayMs) => {
    if (!IS_TAURI || _videoStallWatchdog) return;
    _videoStallAnchorTime = Number(player.currentTime() || 0);
    _videoStallWatchdog = setTimeout(() => {
      const anchor = _videoStallAnchorTime;
      _videoStallWatchdog = null;
      _videoStallAnchorTime = null;
      if (state.player.loading || player.isDisposed() || player.paused()) return;
      const nowTime = Number(player.currentTime() || 0);
      // Playback actually progressed while timer was armed; ignore stale waiting/stalled event.
      if (anchor !== null && Math.abs(nowTime - anchor) > 0.2) {
        _videoStallNudged = false;
        return;
      }
      // Try one lightweight seek nudge before tearing down and reloading the whole player,
      // unless the proxy already reported a terminal len_mismatch 403 for this video.
      if (!_videoStallNudged && nowTime > 0.5 && !_isCurrentLenMismatch()) {
        _videoStallNudged = true;
        _logWebPlayer("video_stall_nudge", {
          url: state.player.current?.url || "",
          t: nowTime.toFixed(2),
          bufAhead: _forwardBufferSecs().toFixed(2),
          readyState: player.readyState(),
          networkState: player.networkState(),
        });
        try {
          player.currentTime(nowTime + 0.05);
          player.play().catch(() => {});
        } catch (_) {}
        _armVideoStallWatchdog(8000);
        return;
      }
      const curUrl = state.player.current?.url || "";
      const recoverKey = `video|${curUrl}|${state.player.activeQuality || "best"}`;
      const willRecover = Boolean(curUrl && state.player._autoRecoverKey !== recoverKey);
      _logWebPlayer("video_stall_recover", {
        url: curUrl,
        t: nowTime.toFixed(2),
        bufAhead: _forwardBufferSecs().toFixed(2),
        readyState: player.readyState(),
        networkState: player.networkState(),
        willRecover,
      });
      if (willRecover) {
        state.player._autoRecoverKey = recoverKey;
        _videoStallNudged = false;
        toast("Reconectando stream...");
        loadWebPlayerItem(state.player.index, {
          forceRefresh: true,
          isAutoRecovery: true,
          resumeTime: Number.isFinite(nowTime) && nowTime > 1 ? nowTime : 0,
        });
      }
    }, delayMs);
  };
  const _showBufferPill = (isStalledEvent = false) => {
    if (state.player.loading || player.isDisposed() || player.paused()) return;
    // WebView2/MSE frequently fires `stalled` during normal DASH pacing while buffer is healthy.
    if (isStalledEvent && _hasForwardBuffer(2.0)) return;
    if (!_videoStallWatchdog) {
      _logWebPlayer(isStalledEvent ? "video_stalled" : "video_waiting", {
        url: state.player.current?.url || "",
        t: Number(player.currentTime() || 0).toFixed(2),
        bufAhead: _forwardBufferSecs().toFixed(2),
        readyState: player.readyState(),
        networkState: player.networkState(),
      });
    }
    _clearStablePlayTimer();
    if (_bufferPillTimer) clearTimeout(_bufferPillTimer);
    _bufferPillTimer = setTimeout(() => {
      if (state.player.loading || player.isDisposed() || player.paused()) return;
      const pill = $("#webPlayerBufferPill");
      if (pill) pill.classList.remove("hidden");
    }, 450);
    _armVideoStallWatchdog(_isCurrentLenMismatch() && _forwardBufferSecs() < 0.5 ? 1500 : 16000);
  };
  const _hideBufferPill = () => {
    if (_bufferPillTimer) { clearTimeout(_bufferPillTimer); _bufferPillTimer = null; }
    _clearVideoStallWatchdog();
    const pill = $("#webPlayerBufferPill");
    if (pill) pill.classList.add("hidden");
  };
  player.on("timeupdate", () => {
    const ct = player.currentTime();
    if (_videoStallWatchdog && _videoStallAnchorTime !== null && Math.abs(ct - _videoStallAnchorTime) > 0.2) {
      _videoStallNudged = false;
      _hideBufferPill();
      _armStablePlayReset();
    }
    _maybePrefetchNextItem(ct);
    _updateCurrentChapterIndicator(player, ct);
  });
  player.on("waiting", () => _showBufferPill(false));
  player.on("stalled", () => _showBufferPill(true));
  player.on("play", () => {
    _resumeVideoAudioGraph(player);
    _onLocalMediaEvent("play");
    _syncAmbientState();
  });
  player.on("playing", () => {
    _videoStallNudged = false;
    _hideBufferPill();
    _armStablePlayReset();
    _ambientTickVideo(!_ambient.hasDrawnFrame);
    _syncAmbientState();
  });
  player.on("canplay", () => {
    _hideBufferPill();
    _ambientTickVideo(!_ambient.hasDrawnFrame);
    _syncAmbientState();
  });
  player.on("pause", () => {
    _clearStablePlayTimer();
    _hideBufferPill();
    _onLocalMediaEvent("pause");
    _syncAmbientState();
  });
  player.on("seeked", () => {
    _onLocalMediaEvent("seeked");
    _ambientTickVideo(true);
  });
  player.on("ratechange", () => { _onLocalMediaEvent("ratechange"); });
  player.on("loadstart", () => {
    _clearStablePlayTimer();
    _videoStallNudged = false;
    _hideBufferPill();
    _applySavedVolumeToVideo(player);
    _ambient.corsBlocked = false;
    _ambient.hasDrawnFrame = false;
    _ambient.fallbackThumbKey = "";
  });
  player.on("loadeddata", () => {
    _ambientTickVideo(true);
    _syncAmbientState();
  });
  player.on("loadedmetadata", () => {
    _applySavedVolumeToVideo(player);
    if (state.player.details?.chapters?.length) {
      _renderPlayerChapters(player, state.player.details.chapters);
    }
  });
  player.on("durationchange", () => {
    if (state.player.details?.chapters?.length) {
      _renderPlayerChapters(player, state.player.details.chapters);
    }
  });
  // Restore / persist volume without letting startup events overwrite localStorage
  player.ready(() => {
    _applySavedVolumeToVideo(player);
    volumeReady = true;
    _attachScrubPreview(player);
    if (state.player.details) _applyVideoDetailsToPlayer(state.player.details);
    _applyPartyPlayerRestrictions();
  });
  player.on("volumechange", () => {
    if (!volumeReady || performance.now() < _suppressVolumeSaveUntil) return;
    const mediaEl = _getVideoMediaEl(player);
    const graph = mediaEl ? _mediaAudioGraphs.get(mediaEl) : null;
    const normGain = _getLoudnessGainFactor(undefined, Boolean(graph));
    const isMuted = player.muted();
    if (graph) {
      _resumeMediaAudioGraph(mediaEl);
      const s = _clampVolume(player.volume(), 0);
      const linear = _sliderToLinearVolume(s);
      _saveVolumeState(linear, isMuted || s === 0);
      _setGraphGain(graph, (isMuted || s === 0) ? 0 : s * normGain);
    } else {
      const rawVol = _clampVolume(player.volume(), 0);
      const unnormalized = normGain > 0 ? _clampVolume(rawVol / normGain, 1) : rawVol;
      _saveVolumeState(unnormalized, isMuted || rawVol === 0);
    }
  });
  _registerChapterButton(player);
  _registerSubtitleMenu(player);
  _registerQualityMenu(player);
  _registerAudioMenu(player);
  _registerTheaterBtn(player);
  _applyPartyPlayerRestrictions();
}

function _registerAudioMenu(player) {
  const MenuButton = videojs.getComponent("MenuButton");
  const MenuItem = videojs.getComponent("MenuItem");

  class AudioTrackMenuItem extends MenuItem {
    constructor(p, opts) {
      super(p, { ...opts, selectable: !!opts.track, multiSelectable: false });
      if (opts.track) {
        const isDef = Boolean(opts.track.isDefault ?? opts.track.default);
        const active = state.player.audioLang
          ? state.player.audioLang === opts.track.lang
          : isDef;
        this.selected(active);
      }
    }
    handleClick() {
      const track = this.options_.track;
      const p = this.player();
      if (!track || !p || p.isDisposed()) return;
      const label = track.label || track.name || track.lang;
      const isDef = Boolean(track.isDefault ?? track.default);
      state.player.audioLang = track.lang;
      const curTime = Number(p.currentTime() || 0);
      toast(`Cambiando audio a ${label}...`);
      const btn = p.controlBar.getChild("AudioLangButton");
      if (btn) btn.items.forEach((it) => it.options_.track && it.selected(it.options_.track.lang === track.lang));
      if (IS_TAURI) {
        _logWebPlayer("video_audio_lang_switch", {
          url: state.player.current?.url || "",
          lang: track.lang,
          label,
          t: Number.isFinite(curTime) ? curTime.toFixed(2) : 0,
        });
        loadWebPlayerItem(state.player.index, {
          resumeTime: Number.isFinite(curTime) && curTime > 1 ? curTime : 0,
          keepAudioLang: true,
        });
        return;
      }
      let src = p.currentSrc().replace(/&audio_lang=[^&]*/, "");
      if (!isDef) src += `&audio_lang=${encodeURIComponent(track.lang)}`;
      p.src({ type: "application/dash+xml", src });
      p.one("canplay", () => {
        _applyingPartySync = true;
        p.currentTime(curTime);
        p.play().catch(() => {});
        setTimeout(() => { _applyingPartySync = false; }, 250);
      });
    }
  }

  class AudioLangButton extends MenuButton {
    buildCSSClass() { return `vjs-audio-lang-button ${super.buildCSSClass()}`; }
    createItems() {
      const p = this.player();
      const tracks = state.player.audioTracks;
      if (tracks === null) return [new AudioTrackMenuItem(p, { label: "Cargando idiomas..." })];
      return tracks.map((t) => new AudioTrackMenuItem(p, { label: t.label || t.name || t.lang, track: t }));
    }
    handleClick() {
      super.handleClick?.();
      if (state.player.audioTracks !== null || this._fetching) return;
      this._fetching = true;
      const url = state.player.current?.url;
      if (!url) { this._fetching = false; return; }
      api.get(`/api/player/audio-tracks?url=${encodeURIComponent(url)}`)
        .then((data) => {
          state.player.audioTracks = data.tracks || [];
          this.update();
          if (state.player.audioTracks.length <= 1) {
            toast("Este video no tiene otras pistas de audio");
            this.hide();
          }
        })
        .catch((err) => { toast(err.message); })
        .finally(() => { this._fetching = false; });
    }
  }

  if (!videojs.getComponent("AudioLangButton")) videojs.registerComponent("AudioLangButton", AudioLangButton);
  if (!videojs.getComponent("AudioTrackMenuItem")) videojs.registerComponent("AudioTrackMenuItem", AudioTrackMenuItem);
  player.controlBar.addChild("AudioLangButton", {}, player.controlBar.children().length - 1);
}

function _formatQualityLabel(qualityValue) {
  if (qualityValue === "best") {
    const h = state.player.currentHeight;
    return h ? `Auto (${h}p)` : "Auto";
  }
  if (qualityValue === "2160p") return "2160p (4K)";
  if (qualityValue === "1440p") return "1440p (2K)";
  return qualityValue;
}

function _registerQualityMenu(player) {
  const defaultQualities = ["2160p", "1440p", "1080p", "720p", "480p", "360p", "240p"];
  const MenuButton = videojs.getComponent("MenuButton");
  const MenuItem = videojs.getComponent("MenuItem");

  class QualityMenuItem extends MenuItem {
    constructor(p, opts) {
      super(p, { ...opts, selectable: true, multiSelectable: false });
      const activeQ = state.player.activeQuality || state.config?.playbackQuality || "best";
      this.selected(opts.qualityValue === activeQ);
    }
    async handleClick() {
      const p = this.player();
      if (!p || p.isDisposed()) return;
      const selectedQ = this.options_.qualityValue;
      state.player.activeQuality = selectedQ;
      const curTime = p.currentTime();
      const wasPaused = p.paused();

      if (IS_TAURI) {
        const url = state.player.current?.url;
        if (!url) return;
        toast(`Cambiando calidad a ${_formatQualityLabel(selectedQ)}...`);
        try {
          const info = await api.get(`/api/player/info?url=${encodeURIComponent(url)}&quality=${encodeURIComponent(selectedQ)}`);
          if (!p || p.isDisposed()) return;
          if (Array.isArray(info.availableQualities) && info.availableQualities.length) {
            state.player.availableQualities = info.availableQualities;
          }
          state.player.currentHeight = info.video?.height || null;
          const rawSrc = info.streamUrl || info.video?.url || "";
          if (!rawSrc) {
            toast("No se pudo cambiar la calidad del video");
            return;
          }
          const isHls = rawSrc.includes(".m3u8") || rawSrc.includes("hls_playlist") || rawSrc.includes("/manifest/hls");
          const videoHasAudio = Boolean(info.video?.acodec && info.video.acodec !== "none");
          const hlsAudioUrl = info.hlsAudio?.url || "";
          const isDashPair = !isHls && !videoHasAudio
            && info.video?.ext !== "webm" && info.audio?.ext !== "webm"
            && Boolean(info.video?.initRange && info.video?.indexRange && info.audio?.initRange && info.audio?.indexRange);
          const proxiedSrc = isDashPair
            ? streamDashProxyUrl(url, selectedQ)
            : (isHls && !videoHasAudio && hlsAudioUrl)
              ? streamMasterProxyUrl(rawSrc, hlsAudioUrl, {
                  vcodec: info.video?.vcodec || "",
                  acodec: info.hlsAudio?.acodec || "",
                  width: info.video?.width || 0,
                  height: info.video?.height || 0,
                  bandwidth: info.video?.tbr ? Math.round(info.video.tbr * 1000) : 0,
                })
              : streamProxyUrl(rawSrc);
          const mimeType = isDashPair
            ? "application/dash+xml"
            : isHls
              ? "application/x-mpegURL"
              : (info.video?.ext === "webm" ? "video/webm" : "video/mp4");
          p.src({ src: proxiedSrc, type: mimeType });
          p.one("canplay", () => {
            _applyingPartySync = true;
            p.currentTime(curTime);
            if (!wasPaused) p.play().catch(() => {});
            setTimeout(() => { _applyingPartySync = false; }, 250);
          });
          const btn = p.controlBar.getChild("QualityButton");
          if (btn) btn.update();
        } catch (err) {
          toast(err.message || "Error al cambiar la calidad");
        }
        return;
      }

      const curSrc = p.currentSrc();
      const newSrc = /quality=[^&]*/.test(curSrc)
        ? curSrc.replace(/quality=[^&]*/, `quality=${encodeURIComponent(selectedQ)}`)
        : `${curSrc}${curSrc.includes("?") ? "&" : "?"}quality=${encodeURIComponent(selectedQ)}`;
      p.src({ type: "application/dash+xml", src: newSrc });
      p.one("canplay", () => {
        _applyingPartySync = true;
        p.currentTime(curTime);
        if (!wasPaused) p.play().catch(() => {});
        setTimeout(() => { _applyingPartySync = false; }, 250);
      });
      const btn = p.controlBar.getChild("QualityButton");
      if (btn) btn.items.forEach((it) => it.selected(it.options_.qualityValue === selectedQ));
    }
  }

  class QualityButton extends MenuButton {
    constructor(p, opts) {
      super(p, opts);
      this.controlText("Calidad");
    }
    buildCSSClass() { return `vjs-quality-button ${super.buildCSSClass()}`; }
    createItems() {
      const p = this.player();
      const detected = Array.isArray(state.player.availableQualities) && state.player.availableQualities.length
        ? state.player.availableQualities
        : defaultQualities;
      const list = ["best", ...detected.filter((q) => q !== "best")];
      return list.map((q) => new QualityMenuItem(p, {
        label: _formatQualityLabel(q),
        qualityValue: q,
      }));
    }
  }

  if (!videojs.getComponent("QualityButton")) videojs.registerComponent("QualityButton", QualityButton);
  if (!videojs.getComponent("QualityMenuItem")) videojs.registerComponent("QualityMenuItem", QualityMenuItem);
  player.controlBar.addChild("QualityButton", {}, player.controlBar.children().length - 1);
}

const _SUB_PREF_KEY = "playzi-sub-pref";
const _PINNED_TRANSLATE_LANGS = ["es", "en", "pt", "fr", "de", "it", "ja", "ko"];

function _revokeSubtitleBlob() {
  if (state.player.subtitleBlobUrl) {
    try { URL.revokeObjectURL(state.player.subtitleBlobUrl); } catch (_) {}
    state.player.subtitleBlobUrl = null;
  }
}

function _clearPlayerSubtitles(player) {
  _revokeSubtitleBlob();
  state.player.activeSubtitle = null;
  if (!player || player.isDisposed()) return;
  const remote = player.remoteTextTracks?.();
  if (remote) {
    for (let i = remote.length - 1; i >= 0; i--) {
      try { player.removeRemoteTextTrack(remote[i]); } catch (_) {}
    }
  }
  const btn = player.controlBar?.getChild("SubtitleButton");
  if (btn) {
    btn.el_?.classList.remove("vjs-subtitles-active");
    btn.update();
  }
}

let _subtitleReqSeq = 0;

async function _applySubtitleSelection(player, track, tlang = null, label = "") {
  if (!player || player.isDisposed()) return;
  const reqSeq = ++_subtitleReqSeq;
  const loadId = state.player._loadingId;
  if (!track) {
    _clearPlayerSubtitles(player);
    try { localStorage.setItem(_SUB_PREF_KEY, JSON.stringify({ enabled: false })); } catch (_) {}
    return;
  }
  const displayLabel = label || (tlang ? `${track.name} → ${tlang.toUpperCase()}` : track.name);
  try {
    const qs = new URLSearchParams({ baseUrl: track.baseUrl });
    if (tlang) qs.set("tlang", tlang);
    const data = await api.get(`/api/youtube/subtitle?${qs.toString()}`);
    if (player.isDisposed() || reqSeq !== _subtitleReqSeq || loadId !== state.player._loadingId) return;
    const vtt = data?.vtt || "WEBVTT\n\n";
    _clearPlayerSubtitles(player);
    const blob = new Blob([vtt], { type: "text/vtt;charset=utf-8" });
    const blobUrl = URL.createObjectURL(blob);
    state.player.subtitleBlobUrl = blobUrl;
    state.player.activeSubtitle = {
      baseUrl: track.baseUrl,
      languageCode: track.languageCode,
      tlang: tlang || "",
      label: displayLabel,
    };
    const trackEl = player.addRemoteTextTrack({
      kind: "subtitles",
      src: blobUrl,
      srclang: tlang || track.languageCode || "es",
      label: displayLabel,
      default: true,
    }, false);
    if (trackEl?.track) trackEl.track.mode = "showing";
    const tracks = player.textTracks?.();
    if (tracks) {
      for (let i = 0; i < tracks.length; i++) {
        tracks[i].mode = tracks[i].label === displayLabel ? "showing" : "disabled";
      }
    }
    try {
      localStorage.setItem(_SUB_PREF_KEY, JSON.stringify({
        enabled: true,
        languageCode: track.languageCode,
        tlang: tlang || "",
      }));
    } catch (_) {}
    const btn = player.controlBar?.getChild("SubtitleButton");
    if (btn) {
      btn.el_?.classList.add("vjs-subtitles-active");
      btn.update();
    }
    toast(`Subtítulos: ${displayLabel}`);
  } catch (err) {
    toast(`No se pudieron cargar los subtítulos: ${err?.message || err}`);
  }
}

function _registerSubtitleMenu(player) {
  const MenuButton = videojs.getComponent("MenuButton");
  const MenuItem = videojs.getComponent("MenuItem");

  class SubtitleMenuItem extends MenuItem {
    constructor(p, opts) {
      super(p, { ...opts, selectable: !opts.isHeader && !opts.isToggle, multiSelectable: false });
      if (opts.isHeader) this.addClass("vjs-menu-header-item");
      if (opts.isToggle) this.addClass("vjs-menu-toggle-item");
      if (opts.selected) this.selected(true);
    }
    handleClick() {
      const opts = this.options_;
      const p = this.player();
      if (!p || p.isDisposed() || opts.isHeader) return;
      if (opts.isToggle) {
        const btn = p.controlBar?.getChild("SubtitleButton");
        if (btn) {
          btn._translateMode = !btn._translateMode;
          btn.update();
        }
        return;
      }
      _applySubtitleSelection(p, opts.track || null, opts.tlang || null, opts.displayLabel || "");
    }
  }

  class SubtitleButton extends MenuButton {
    constructor(p, opts) {
      super(p, opts);
      this._translateMode = false;
      this.controlText("Subtítulos (CC)");
    }
    buildCSSClass() { return `vjs-subtitles-menu-button ${super.buildCSSClass()}`; }
    createItems() {
      const p = this.player();
      const details = state.player.details;
      const tracks = details?.captionTracks || [];
      const transLangs = details?.translationLanguages || [];
      const active = state.player.activeSubtitle;

      if (!tracks.length) {
        return [new SubtitleMenuItem(p, {
          label: state.player.detailsLoading ? "Cargando subtítulos..." : "Sin subtítulos disponibles",
          isHeader: true,
        })];
      }

      if (this._translateMode) {
        const baseTrack = tracks.find((t) => t.isTranslatable && !t.isAuto)
          || tracks.find((t) => t.isTranslatable)
          || tracks[0];
        const items = [
          new SubtitleMenuItem(p, { label: "← Volver a subtítulos", isToggle: true }),
        ];
        const byCode = new Map(transLangs.map((l) => [l.languageCode, l]));
        const ordered = [];
        for (const code of _PINNED_TRANSLATE_LANGS) {
          if (byCode.has(code)) {
            ordered.push(byCode.get(code));
            byCode.delete(code);
          }
        }
        for (const l of byCode.values()) ordered.push(l);
        for (const lang of ordered) {
          const isSel = Boolean(active && active.tlang === lang.languageCode);
          items.push(new SubtitleMenuItem(p, {
            label: lang.name,
            track: baseTrack,
            tlang: lang.languageCode,
            displayLabel: `${lang.name} (traducido)`,
            selected: isSel,
          }));
        }
        return items;
      }

      const items = [
        new SubtitleMenuItem(p, { label: "Desactivados", track: null, selected: !active }),
      ];
      for (const t of tracks) {
        const lbl = t.isAuto ? `${t.name} (automático)` : t.name;
        const isSel = Boolean(active && !active.tlang && active.baseUrl === t.baseUrl);
        items.push(new SubtitleMenuItem(p, {
          label: lbl,
          track: t,
          tlang: null,
          displayLabel: lbl,
          selected: isSel,
        }));
      }
      if (transLangs.length && tracks.some((t) => t.isTranslatable)) {
        items.push(new SubtitleMenuItem(p, {
          label: "Traducir automáticamente ▸",
          isToggle: true,
        }));
      }
      return items;
    }
  }

  if (!videojs.getComponent("SubtitleMenuItem")) videojs.registerComponent("SubtitleMenuItem", SubtitleMenuItem);
  if (!videojs.getComponent("SubtitleButton")) videojs.registerComponent("SubtitleButton", SubtitleButton);
  player.controlBar.addChild("SubtitleButton", {}, player.controlBar.children().length - 1);
}

function _findChapterAtTime(chapters, secs) {
  if (!Array.isArray(chapters) || !chapters.length || !Number.isFinite(secs)) return null;
  let match = null;
  for (const ch of chapters) {
    if (secs >= ch.startTime - 0.1) match = ch;
    else break;
  }
  return match;
}

function _registerChapterButton(player) {
  const Button = videojs.getComponent("Button");
  class ChapterDisplayButton extends Button {
    constructor(p, opts) {
      super(p, opts);
      this.el_.style.display = "none";
      this.controlText("Capítulos");
    }
    buildCSSClass() { return "vjs-chapter-display-btn vjs-control vjs-button"; }
    handleClick() {
      const p = this.player();
      if (!p || p.isDisposed()) return;
      _toggleChaptersPopover(p);
    }
  }
  if (!videojs.getComponent("ChapterDisplayButton")) videojs.registerComponent("ChapterDisplayButton", ChapterDisplayButton);
  const idx = Math.min(4, player.controlBar.children().length);
  player.controlBar.addChild("ChapterDisplayButton", {}, idx);
}

function _toggleChaptersPopover(player) {
  const existing = player.el()?.querySelector(".vjs-chapters-popover");
  if (existing) {
    existing.remove();
    return;
  }
  const chapters = state.player.details?.chapters || [];
  if (!chapters.length) return;
  const curTime = Number(player.currentTime() || 0);
  const activeCh = _findChapterAtTime(chapters, curTime);
  const pop = document.createElement("div");
  pop.className = "vjs-chapters-popover";
  pop.innerHTML = `
    <div class="vjs-chapters-popover-hdr">
      <span>Capítulos (${chapters.length})</span>
      <button type="button" class="vjs-chapters-popover-close" aria-label="Cerrar">✕</button>
    </div>
    <div class="vjs-chapters-popover-list">
      ${chapters.map((ch) => `
        <button type="button" class="vjs-chapters-popover-item${activeCh === ch ? " is-active" : ""}" data-seek-sec="${Math.floor(ch.startTime)}">
          <span class="vjs-chapters-popover-time">${_formatTime(ch.startTime)}</span>
          <span class="vjs-chapters-popover-title">${escapeHtml(ch.title)}</span>
        </button>
      `).join("")}
    </div>
  `;
  pop.addEventListener("click", (ev) => {
    ev.stopPropagation();
    if (ev.target.closest(".vjs-chapters-popover-close")) {
      pop.remove();
      return;
    }
    const row = ev.target.closest("[data-seek-sec]");
    if (row) {
      if (_partyIsGuest()) {
        toast("Solo el host puede cambiar la posición en Watch Party.");
        pop.remove();
        return;
      }
      const sec = Number(row.dataset.seekSec);
      if (Number.isFinite(sec) && !player.isDisposed()) {
        player.currentTime(sec);
        player.play().catch(() => {});
      }
      pop.remove();
    }
  });
  player.el().appendChild(pop);
}

function _renderPlayerChapters(player, chapters) {
  if (!player || player.isDisposed()) return;
  const holder = player.el()?.querySelector(".vjs-progress-holder");
  if (holder) {
    const old = holder.querySelector(".vjs-chapter-markers");
    if (old) old.remove();
    const dur = Number(player.duration() || state.player.current?.duration || 0);
    if (Array.isArray(chapters) && chapters.length > 1 && Number.isFinite(dur) && dur > 0) {
      const wrap = document.createElement("div");
      wrap.className = "vjs-chapter-markers";
      for (const ch of chapters) {
        if (ch.startTime <= 0.5 || ch.startTime >= dur - 0.5) continue;
        const pct = (ch.startTime / dur) * 100;
        const tick = document.createElement("span");
        tick.className = "vjs-chapter-marker";
        tick.style.left = `${pct.toFixed(3)}%`;
        wrap.appendChild(tick);
      }
      holder.appendChild(wrap);
    }
  }
  const btn = player.controlBar?.getChild("ChapterDisplayButton");
  if (btn?.el_) {
    if (Array.isArray(chapters) && chapters.length) {
      btn.el_.style.display = "inline-flex";
      _updateCurrentChapterIndicator(player, Number(player.currentTime() || 0));
    } else {
      btn.el_.style.display = "none";
      btn.el_.textContent = "";
    }
  }
}

function _updateCurrentChapterIndicator(player, currentTime) {
  const chapters = state.player.details?.chapters;
  if (!chapters?.length || !player || player.isDisposed()) return;
  const btn = player.controlBar?.getChild("ChapterDisplayButton");
  if (!btn?.el_) return;
  const ch = _findChapterAtTime(chapters, currentTime);
  const label = ch ? `${ch.title} ▸` : "";
  if (btn.el_.dataset.chapterLabel !== label) {
    btn.el_.dataset.chapterLabel = label;
    btn.el_.innerHTML = `<span class="vjs-chapter-display-text">${escapeHtml(ch ? ch.title : "")}</span><span class="vjs-chapter-display-caret">▾</span>`;
    btn.el_.title = ch ? `Capítulo: ${ch.title} (clic para ver todos)` : "Capítulos";
  }
}

function _attachScrubPreview(player) {
  if (!player || player.isDisposed()) return;
  const progressCtrl = player.el()?.querySelector(".vjs-progress-control");
  const holder = player.el()?.querySelector(".vjs-progress-holder");
  if (!progressCtrl || !holder || progressCtrl.querySelector(".vjs-scrub-preview")) return;

  const preview = document.createElement("div");
  preview.className = "vjs-scrub-preview hidden";
  preview.innerHTML = `
    <div class="vjs-scrub-thumb hidden"></div>
    <div class="vjs-scrub-chapter hidden"></div>
    <div class="vjs-scrub-time">0:00</div>
  `;
  progressCtrl.appendChild(preview);

  const thumbEl = preview.querySelector(".vjs-scrub-thumb");
  const chapterEl = preview.querySelector(".vjs-scrub-chapter");
  const timeEl = preview.querySelector(".vjs-scrub-time");

  const updatePreview = (clientX) => {
    const dur = Number(player.duration() || state.player.current?.duration || 0);
    if (!Number.isFinite(dur) || dur <= 0) {
      preview.classList.add("hidden");
      return;
    }
    const holderRect = holder.getBoundingClientRect();
    const ctrlRect = progressCtrl.getBoundingClientRect();
    if (holderRect.width <= 0) return;

    const pct = Math.max(0, Math.min(1, (clientX - holderRect.left) / holderRect.width));
    const hoverTime = pct * dur;
    timeEl.textContent = _formatTime(hoverTime);

    // Chapter title at hover time
    const chapters = state.player.details?.chapters || [];
    const ch = _findChapterAtTime(chapters, hoverTime);
    if (ch) {
      chapterEl.textContent = ch.title;
      chapterEl.classList.remove("hidden");
    } else {
      chapterEl.textContent = "";
      chapterEl.classList.add("hidden");
    }

    // Storyboard thumbnail sprite frame
    const sb = state.player.details?.storyboard;
    if (sb && sb.templateUrl && sb.cols > 0 && sb.rows > 0 && sb.intervalMs > 0) {
      const displayW = Math.min(180, Math.max(144, sb.frameWidth || 160));
      const aspect = sb.frameHeight > 0 && sb.frameWidth > 0 ? sb.frameHeight / sb.frameWidth : 9 / 16;
      const displayH = Math.round(displayW * aspect);
      const perSheet = sb.cols * sb.rows;
      const frameIdx = Math.max(0, Math.min(sb.frameCount - 1, Math.floor((hoverTime * 1000) / sb.intervalMs)));
      const sheetIdx = Math.floor(frameIdx / perSheet);
      const localIdx = frameIdx % perSheet;
      const col = localIdx % sb.cols;
      const row = Math.floor(localIdx / sb.cols);
      const sheetUrl = sb.templateUrl.replace("$M", String(sheetIdx));

      thumbEl.style.width = `${displayW}px`;
      thumbEl.style.height = `${displayH}px`;
      thumbEl.style.backgroundImage = `url("${sheetUrl}")`;
      thumbEl.style.backgroundSize = `${sb.cols * displayW}px ${sb.rows * displayH}px`;
      thumbEl.style.backgroundPosition = `-${col * displayW}px -${row * displayH}px`;
      thumbEl.classList.remove("hidden");
    } else {
      thumbEl.classList.add("hidden");
    }

    preview.classList.remove("hidden");
    const previewW = preview.offsetWidth || 168;
    const rawLeft = (clientX - ctrlRect.left);
    const minLeft = previewW / 2 + 6;
    const maxLeft = Math.max(minLeft, ctrlRect.width - previewW / 2 - 6);
    preview.style.left = `${Math.max(minLeft, Math.min(maxLeft, rawLeft))}px`;
  };

  progressCtrl.addEventListener("mousemove", (ev) => updatePreview(ev.clientX));
  progressCtrl.addEventListener("mouseleave", () => preview.classList.add("hidden"));
}

function _applyVideoDetailsToPlayer(details) {
  const player = state.player.vjs;
  if (!player || player.isDisposed()) return;
  _renderPlayerChapters(player, details?.chapters || []);
  const subBtn = player.controlBar?.getChild("SubtitleButton");
  if (subBtn) {
    subBtn._translateMode = false;
    subBtn.update();
  }
  // Restore user's saved subtitle preference if enabled
  try {
    const raw = localStorage.getItem(_SUB_PREF_KEY);
    if (raw) {
      const pref = JSON.parse(raw);
      if (pref?.enabled && details?.captionTracks?.length) {
        const tracks = details.captionTracks;
        if (pref.tlang) {
          const base = tracks.find((t) => t.isTranslatable && !t.isAuto) || tracks.find((t) => t.isTranslatable) || tracks[0];
          if (base) {
            const langObj = (details.translationLanguages || []).find((l) => l.languageCode === pref.tlang);
            _applySubtitleSelection(player, base, pref.tlang, langObj ? `${langObj.name} (traducido)` : "");
          }
        } else if (pref.languageCode) {
          const exact = tracks.find((t) => t.languageCode === pref.languageCode && !t.isAuto)
            || tracks.find((t) => t.languageCode === pref.languageCode);
          if (exact) _applySubtitleSelection(player, exact, null, exact.isAuto ? `${exact.name} (automático)` : exact.name);
        }
      }
    }
  } catch (_) {}
}

function _registerTheaterBtn(player) {
  const Button = videojs.getComponent("Button");

  class TheaterButton extends Button {
    constructor(p, opts) {
      super(p, opts);
      this.controlText("Modo teatro");
      if (state.player.theaterMode) this.el_.classList.add("vjs-theater-active");
    }
    buildCSSClass() { return "vjs-theater-button vjs-control vjs-button"; }
    handleClick() {
      state.player.theaterMode = !state.player.theaterMode;
      const layout = document.querySelector(".watch-layout--video");
      if (layout) layout.classList.toggle("watch-layout--theater", state.player.theaterMode);
      const watchView = $("#view-watch");
      if (watchView) watchView.classList.toggle("watch-theater-active", state.player.theaterMode);
      this.el_.classList.toggle("vjs-theater-active", state.player.theaterMode);
      if (state.player.theaterMode && _partyUsersCardOpen) {
        _partyUsersCardOpen = false;
        _updateWatchPartyBar();
      }
    }
  }

  if (!videojs.getComponent("TheaterButton")) videojs.registerComponent("TheaterButton", TheaterButton);
  player.controlBar.addChild("TheaterButton", {}, player.controlBar.children().length - 1);
}

// ── Mini player ───────────────────────────────────────────────────────────────

function _miniPlayerHtml() {
  const item = state.player.current;
  const hasPrev = state.player.index > 0;
  const hasNext = state.player.index < state.player.queue.length - 1;
  return `
    <div class="mini-player" id="miniPlayer">
      <div class="mini-thumb-wrap">
        ${item?.thumbnail ? `<img class="mini-thumb" src="${escapeHtml(thumbSrc(item.thumbnail))}" alt="">` : `<div class="mini-thumb mini-thumb--empty"></div>`}
      </div>
      <div class="mini-info">
        <div class="mini-title" id="miniTitle">${escapeHtml(item?.title || "")}</div>
        <div class="mini-artist" id="miniArtist">${escapeHtml(item?.channel || "")}</div>
        <div class="mini-prog-wrap"><div class="mini-prog-fill" id="miniProgFill" style="width:0%"></div></div>
      </div>
      <div class="mini-btns">
        <button class="mini-btn" id="miniPrev" title="Anterior" ${hasPrev ? "" : "disabled"}>${PLAYER_ICONS.prev(16)}</button>
        <button class="mini-btn mini-btn--play" id="miniPlayPause" data-state="playing" title="Play/Pausa">${PLAYER_ICONS.pause(16)}</button>
        <button class="mini-btn" id="miniNext" title="Siguiente" ${hasNext ? "" : "disabled"}>${PLAYER_ICONS.next(16)}</button>
        <span class="mini-sep" aria-hidden="true"></span>
        <button class="mini-btn" id="miniExpand" title="Abrir reproductor">${PLAYER_ICONS.expand(15)}</button>
        <button class="mini-btn" id="miniClose" title="Cerrar">${PLAYER_ICONS.close(15)}</button>
      </div>
    </div>
  `;
}

function _updateMiniPlayer() {
  const item = state.player.current;
  if (!item) {
    // Reproductor destruido mientras el mini seguia visible: cortar el interval
    _hideMiniPlayer();
    return;
  }

  const titleEl = document.getElementById("miniTitle");
  if (titleEl) titleEl.textContent = item.title || "";
  const artistEl = document.getElementById("miniArtist");
  if (artistEl) artistEl.textContent = item.channel || "";

  let currentTime = 0, duration = 0, paused = true;
  if (state.player.sourceContext === "music" || state.player.audioOnly) {
    const audio = document.querySelector("#view-watch audio");
    if (audio) { currentTime = audio.currentTime; duration = audio.duration || 0; paused = audio.paused; }
  } else if (state.player.vjs && !state.player.vjs.isDisposed()) {
    currentTime = state.player.vjs.currentTime() || 0;
    duration = state.player.vjs.duration() || 0;
    paused = state.player.vjs.paused();
  }

  const fill = document.getElementById("miniProgFill");
  if (fill) fill.style.width = duration ? `${(currentTime / duration) * 100}%` : "0%";
  const playBtn = document.getElementById("miniPlayPause");
  if (playBtn) {
    const nextState = paused ? "paused" : "playing";
    if (playBtn.dataset.state !== nextState) {
      playBtn.dataset.state = nextState;
      playBtn.innerHTML = paused ? PLAYER_ICONS.play(16) : PLAYER_ICONS.pause(16);
    }
    playBtn.disabled = !_partyCanPlayPause();
  }
  const isPartyGuest = _partyIsGuest();
  const prevBtn = document.getElementById("miniPrev");
  if (prevBtn) prevBtn.disabled = isPartyGuest || state.player.index <= 0;
  const nextBtn = document.getElementById("miniNext");
  if (nextBtn) nextBtn.disabled = isPartyGuest || state.player.index >= state.player.queue.length - 1;
}

function _showMiniPlayer() {
  const root = document.getElementById("playerRoot");
  if (!root) return;
  root.innerHTML = _miniPlayerHtml();
  clearInterval(_miniInterval);
  _miniInterval = setInterval(_updateMiniPlayer, 800);
  root.addEventListener("click", _miniPlayerClick);
  document.body.classList.add("has-mini-player");
}

function _hideMiniPlayer() {
  clearInterval(_miniInterval);
  _miniInterval = null;
  const root = document.getElementById("playerRoot");
  if (root) {
    root.removeEventListener("click", _miniPlayerClick);
    root.innerHTML = "";
  }
  document.body.classList.remove("has-mini-player");
}

function _miniTogglePlay() {
  if (!_partyCanPlayPause()) return;
  if (state.player.sourceContext === "music" || state.player.audioOnly) {
    const audio = document.querySelector("#view-watch audio");
    if (!audio) return;
    if (audio.paused) audio.play().catch(() => {});
    else audio.pause();
  } else if (state.player.vjs && !state.player.vjs.isDisposed()) {
    if (state.player.vjs.paused()) state.player.vjs.play().catch(() => {});
    else state.player.vjs.pause();
  }
  setTimeout(_updateMiniPlayer, 50);
}

function _miniPlayerClick(ev) {
  if (ev.target.closest("#miniClose")) {
    _destroyPlayer();
    _hideMiniPlayer();
    const watchRoot = document.getElementById("view-watch");
    if (watchRoot) watchRoot.innerHTML = "";
    return;
  }
  if (ev.target.closest("#miniExpand")) {
    setView("watch");
    return;
  }
  if (ev.target.closest("#miniPlayPause")) {
    _miniTogglePlay();
    return;
  }
  if (ev.target.closest("#miniPrev") && !_partyIsGuest() && state.player.index > 0) {
    loadWebPlayerItem(state.player.index - 1);
    return;
  }
  if (ev.target.closest("#miniNext") && !_partyIsGuest() && state.player.index < state.player.queue.length - 1) {
    loadWebPlayerItem(state.player.index + 1);
    return;
  }
  // click on info/thumb → expand to watch view
  if (ev.target.closest(".mini-info") || ev.target.closest(".mini-thumb-wrap")) {
    setView("watch");
  }
}

// ── Playlists ─────────────────────────────────────────────────────────────────

function openAddToPlaylistModal(url, meta) {
  const playlists = state.playlists;
  const root = document.getElementById("modalRoot");
  if (!root) return;
  root.innerHTML = `
    <div class="modal-backdrop" id="modalBackdrop">
      <div class="modal">
        <div class="modal-header">
          <strong>Agregar a playlist</strong>
          <button class="icon-btn" id="modalClose" type="button">×</button>
        </div>
        <div class="modal-body">
          ${playlists.length ? `
            <div class="playlist-select-list">
              ${playlists.map((pl) => `
                <button class="playlist-select-item" type="button" data-add-to-pl-id="${escapeHtml(pl.id)}">
                  <span>▥ ${escapeHtml(pl.name)}</span>
                  <span class="meta">${pl.items?.length || 0} items</span>
                </button>
              `).join("")}
            </div>
          ` : `<p class="meta">Sin playlists. Crea una primero.</p>`}
          <hr style="margin:12px 0; border-color: var(--br)">
          <form id="newPlaylistInlineForm" class="inline-form">
            <input class="form-input" name="name" placeholder="Nueva playlist..." required>
            <button class="btn btn-primary" type="submit">Crear y agregar</button>
          </form>
        </div>
      </div>
    </div>
  `;

  const close = () => { root.innerHTML = ""; };
  document.getElementById("modalClose").onclick = close;
  document.getElementById("modalBackdrop").addEventListener("click", (e) => {
    if (e.target === document.getElementById("modalBackdrop")) close();
  });

  // add to existing playlist
  root.querySelectorAll("[data-add-to-pl-id]").forEach((btn) => {
    btn.addEventListener("click", async () => {
      try {
        await api.post(`/api/playlists/${btn.dataset.addToPlId}/items`, { url, ...meta });
        toast("Agregado a playlist ✓");
        close();
        const data = await api.get("/api/playlists");
        state.playlists = data.items || [];
      } catch (err) { toast(err.message); }
    });
  });

  // create new then add
  document.getElementById("newPlaylistInlineForm").addEventListener("submit", async (e) => {
    e.preventDefault();
    const name = e.target.name.value.trim();
    if (!name) return;
    try {
      const pl = await api.post("/api/playlists", { name });
      await api.post(`/api/playlists/${pl.id}/items`, { url, ...meta });
      toast(`Playlist "${name}" creada y item agregado ✓`);
      close();
      const data = await api.get("/api/playlists");
      state.playlists = data.items || [];
    } catch (err) { toast(err.message); }
  });
}

async function closeWebPlayer() {
  const ctx = state.player.sourceContext || "search";
  _destroyPlayer();
  _hideMiniPlayer();
  $("#view-watch").innerHTML = "";
  setView(ctx);
}

// ── Cards & items ─────────────────────────────────────────────────────────────

function videoCard(item) {
  const id = escapeHtml(item.feedId || item.id || item.url);
  const isPlaylist = _isRecommendedMix(item);
  const isArtist = item.resultType === "artist";
  const isAlbum = item.resultType === "album";
  const channelName = item.sourceChannelName
    || (item.sourceChannelId ? state.channels.find((c) => c.id === item.sourceChannelId)?.name : null)
    || (item.channel !== "YouTube" ? item.channel : null)
    || item.channel || "";

  let channelBtn = "";
  if (item.sourceChannelId) {
    channelBtn = `<button class="btn btn-ghost" type="button" data-view-channel="${escapeHtml(item.sourceChannelId)}">Ver canal</button>`;
  } else if (item.channelUrl) {
    channelBtn = `<button class="btn btn-ghost" type="button" data-add-channel="${escapeHtml(item.channelUrl)}" data-add-channel-name="${escapeHtml(channelName)}" title="Suscribirse al canal">＋ Canal</button>`;
  }

  const resolvedChannelUrl = _resolveItemChannelUrl(item);
  const channelNameHtml = _renderChannelMetaHtml(channelName, resolvedChannelUrl, !isPlaylist);

  const isShort = _isShort(item);
  const watchedPct = _getWatchedPercent(item);
  return `
    <article class="card${isShort ? " card--short" : ""}">
      <div class="thumb">
        ${item.thumbnail ? `<img ${thumbAttrs(item.thumbnail)}>` : ""}
        ${item.membersOnly ? `<span class="badge-members" title="Video exclusivo para miembros del canal">★ Solo miembros</span>` : ""}
        ${watchedPct >= 80 ? `<span class="badge-watched" title="Ya viste este video">Visto</span>` : ""}
        <span class="duration">${escapeHtml(item.durationText || (isShort ? "Short" : "--:--"))}</span>
        ${watchedPct > 0 ? `<div class="thumb-watched-bar" title="${watchedPct}% visto"><span class="thumb-watched-fill" style="width:${watchedPct}%"></span></div>` : ""}
      </div>
      <div class="card-body">
        <div class="card-title">${escapeHtml(item.title)}</div>
        <div class="meta"><span class="tag ${isShort ? "tag-short" : "tag-muted"}">${escapeHtml(isShort ? "Short" : sourceLabel(item.source || (String(item.url || "").includes("music.youtube.com") ? "music" : "youtube")))}</span> ${item.membersOnly ? `<span class="tag tag-members" title="Requiere membresía activa del canal en YouTube">Solo miembros</span> ` : ""}${channelNameHtml}${item.viewCount ? ` · ${Number(item.viewCount).toLocaleString()} vistas` : ""}</div>
      </div>
      <div class="card-actions">
        ${(!isArtist && !isAlbum) ? `<button class="btn btn-primary" type="button" data-play-default data-id="${id}">▶ Reproducir</button>` : ""}
        ${(isAlbum && item.url) ? `<button class="btn btn-primary" type="button" data-album-play="${escapeHtml(item.url)}">▶ Reproducir</button>` : ""}
        ${isArtist ? `<button class="btn btn-ghost" type="button" data-open-artist="${escapeHtml(item.id || "")}" data-open-artist-name="${escapeHtml(item.title || "")}">Ver artista</button>` : ""}
        ${isPlaylist ? `<button class="btn btn-ghost" type="button" data-import-result-playlist="${escapeHtml(item.url || "")}">Importar</button>` : ""}
        ${isPlaylist ? `<button class="btn btn-ghost" type="button" data-download-playlist-url="${escapeHtml(item.url || "")}" data-download-playlist-title="${escapeHtml(item.title || "")}" data-download-playlist-mix="${_isMixUrlOrItem(item) ? "1" : ""}">Descargar</button>` : ""}
        ${(!isPlaylist && !isArtist && !isAlbum) ? `<button class="btn btn-ghost" type="button" data-download="video" data-id="${id}">Descargar</button>` : ""}
        ${(!isPlaylist && !isArtist && !isAlbum) ? `<button class="btn btn-ghost" type="button" data-download="audio" data-id="${id}">Audio</button>` : ""}
        ${(!isArtist && !isAlbum) ? `<button class="btn btn-ghost" type="button" data-add-to-queue data-id="${id}" title="Añadir al final de la cola">+ Cola</button>` : ""}
        ${(!isArtist && !isAlbum) ? `<button class="btn btn-ghost" type="button"
          data-add-to-playlist="${escapeHtml(item.url || item.feedId || '')}"
          data-playlist-title="${escapeHtml(item.title || '')}"
          data-playlist-thumb="${escapeHtml(item.thumbnail || '')}"
          data-playlist-channel="${escapeHtml(typeof channelName === 'string' ? channelName : '')}"
          data-playlist-duration="${escapeHtml(item.durationText || '')}">+ Lista</button>` : ""}
        ${channelBtn}
      </div>
    </article>
  `;
}

function resultLabel(item) {
  if (item.source === "music") {
    return ({
      track: "YT Music - Cancion",
      video: "YT Music - Video",
      artist: "YT Music - Artista",
      playlist: "YT Music - Playlist",
      album: "YT Music - Album",
    }[item.resultType] || "YT Music");
  }
  return sourceLabel(item.source || (String(item.url || "").includes("music.youtube.com") ? "music" : "youtube"));
}

function libraryCard(item) {
  return `
    <article class="card">
      <div class="thumb">
        ${item.thumbnail ? `<img ${thumbAttrs(item.thumbnail)}>` : ""}
        <span class="duration">${escapeHtml(item.durationText || item.format || "")}</span>
      </div>
      <div class="card-body">
        <div class="card-title">${escapeHtml(item.title)}</div>
        <div class="meta"><span class="tag">${escapeHtml(item.format || item.kind)}</span> ${escapeHtml(item.size || "")} ${item.collection ? ` · ${escapeHtml(item.collection)}` : ""}</div>
      </div>
      <div class="card-actions">
        <button class="btn btn-primary" type="button" data-local-play-default data-path="${escapeHtml(item.path)}">▶ Reproducir</button>
        ${item.mediaUrl && (/^(\/|https?:\/\/)/i.test(String(item.mediaUrl).trim())) ? `<a class="btn btn-ghost" href="${escapeHtml(item.mediaUrl)}" target="_blank" rel="noopener noreferrer">Navegador</a>` : ""}
      </div>
    </article>
  `;
}

function downloadItem(item) {
  const done = item.status === "done";
  const failed = item.status === "error";
  const cancelled = item.status === "cancelled";
  const active = ["queued", "starting", "downloading", "processing"].includes(item.status);
  const statusLabel = done ? "Listo" : failed ? "Error" : cancelled ? "Cancelado" : escapeHtml(item.status || "queued");
  const membersErr = failed && _isMembersOnlyError(item.error);
  return `
    <div class="dl-item">
      <div class="dl-header">
        ${item.thumbnail ? `<img class="mini-thumb" ${thumbAttrs(item.thumbnail)}>` : `<div class="mini-thumb"></div>`}
        <div class="dl-info">
          <div class="dl-title">${escapeHtml(item.title)}</div>
          <div class="meta">${escapeHtml(item.kind)}${item.quality ? ` · ${escapeHtml(item.quality)}` : ""} · ${escapeHtml(item.channel || "")}</div>
        </div>
        <div class="dl-status">${statusLabel}</div>
      </div>
      <div class="track"><div class="fill" style="width:${Number(item.progress || 0)}%"></div></div>
      <div class="prog-labels"><span>${Math.round(item.progress || 0)}%</span><span>${escapeHtml(item.speed || "")} ${escapeHtml(item.eta || "")}</span></div>
      ${failed ? (membersErr ? `<div style="margin-top:6px;display:flex;align-items:center;gap:8px;flex-wrap:wrap;font-size:12px"><span class="tag tag-members">★ Solo miembros</span><span>Este video es exclusivo para miembros del canal.</span></div>` : `<div class="error-text">${escapeHtml(item.error)}</div>`) : ""}
      <div style="display:flex;gap:7px;margin-top:8px">
        ${active ? `<button class="btn btn-ghost" type="button" data-cancel-download="${escapeHtml(item.id)}">Cancelar</button>` : ""}
        ${(done || failed || cancelled) ? `<button class="btn btn-danger" type="button" data-delete-download="${escapeHtml(item.id)}">Eliminar</button>` : ""}
      </div>
    </div>
  `;
}

function empty(title, sub) {
  return `<div class="empty"><strong>${escapeHtml(title)}</strong><span>${escapeHtml(sub)}</span></div>`;
}

function allVideoItems() {
  const playlistItems = state.playlists.flatMap((pl) => pl.items || []);
  const musicLibraryItems = [
    ...(state.musicLibrary?.songs || []),
    ...(state.musicLibrary?.liked || []),
    ...(state.musicLibrary?.history || []),
  ];
  const artistItems = state.artistView?.data
    ? [...(state.artistView.data.songs || []), ...(state.artistView.data.albums || []), ...(state.artistView.data.singles || [])]
    : [];
  return [...state.results, ...(state.channelView?.items || []), ...artistItems, ...state.feed, ...state.recommendations, ...state.musicRecommendations, ...musicLibraryItems, ...state.library, ...playlistItems, ...state.history];
}

function findVideo(id) {
  return allVideoItems().find((item) => String(item.feedId || item.id || item.url) === String(id));
}

// Warm the backend cache when the user hovers a result, so the click feels
// instant. Debounced; capped concurrency; never re-warms the same URL.
let _prefetchInFlight = 0;
const _PREFETCH_MAX_INFLIGHT = 3;

const _PREFETCH_TTL_MS = 4 * 60 * 60 * 1000;
const _PREFETCH_MAX_ENTRIES = 120;
const _prefetchTimestamps = new Map();

function _isPrefetchedFresh(url) {
  const ts = _prefetchTimestamps.get(url);
  if (!ts) return false;
  if (Date.now() - ts > _PREFETCH_TTL_MS) {
    _prefetchTimestamps.delete(url);
    _prefetchedUrls.delete(url);
    return false;
  }
  return true;
}

function _markPrefetched(url) {
  if (_prefetchTimestamps.size >= _PREFETCH_MAX_ENTRIES) {
    const oldest = _prefetchTimestamps.keys().next().value;
    if (oldest) {
      _prefetchTimestamps.delete(oldest);
      _prefetchedUrls.delete(oldest);
    }
  }
  _prefetchTimestamps.set(url, Date.now());
  _prefetchedUrls.add(url);
}

function prefetchPlayback(url, forceAudio = false) {
  if (!url || _isPrefetchedFresh(url) || _prefetchInFlight >= _PREFETCH_MAX_INFLIGHT) return;
  // Playlists/mixes resolve to many videos — nothing single to warm.
  if (String(url).includes("list=") && !String(url).includes("watch?v=")) return;
  _markPrefetched(url);
  _prefetchInFlight += 1;
  const isAudio = forceAudio || String(url).includes("music.youtube.com");
  const quality = encodeURIComponent(state.config?.playbackQuality || "best");
  if (IS_TAURI) {
    const endpoint = isAudio
      ? `/api/player/audio?url=${encodeURIComponent(url)}&prefetch=1`
      : `/api/player/info?url=${encodeURIComponent(url)}&quality=${quality}&prefetch=1`;
    api.get(endpoint)
      .catch(() => {
        _prefetchedUrls.delete(url);
        _prefetchTimestamps.delete(url);
      })
      .finally(() => { _prefetchInFlight -= 1; });
    return;
  }
  const endpoint = isAudio
    ? `/api/player/audio?url=${encodeURIComponent(url)}`
    : `/api/player/manifest.mpd?url=${encodeURIComponent(url)}&quality=${quality}`;
  fetch(endpoint)
    .then((res) => {
      if (!res.ok) {
        _prefetchedUrls.delete(url);
        _prefetchTimestamps.delete(url);
      }
    })
    .catch(() => {
      _prefetchedUrls.delete(url);
      _prefetchTimestamps.delete(url);
    })
    .finally(() => { _prefetchInFlight -= 1; });
}

function _hoverPrefetchTarget(ev) {
  // Anywhere on a result card (thumbnail/title), not just the Play button.
  const card = ev.target.closest(".card");
  const playBtn = card?.querySelector("[data-play-default]");
  if (playBtn) {
    const item = findVideo(playBtn.dataset.id);
    if (item?.url) return { url: item.url, forceAudio: false };
  }
  // Artist view song rows play via the music/audio pipeline.
  const artistRow = ev.target.closest("[data-artist-play]");
  if (artistRow) {
    const song = state.artistView?.data?.songs?.[Number(artistRow.dataset.artistPlay) || 0];
    if (song?.url) return { url: song.url, forceAudio: true };
  }
  return null;
}

function _setupHoverPrefetch() {
  let hoverTimer = null;
  document.body.addEventListener("mouseover", (ev) => {
    const target = _hoverPrefetchTarget(ev);
    if (!target || _prefetchedUrls.has(target.url)) return;
    clearTimeout(hoverTimer);
    hoverTimer = setTimeout(() => prefetchPlayback(target.url, target.forceAudio), 200);
  });
  document.body.addEventListener("mouseout", (ev) => {
    if (ev.target.closest(".card") || ev.target.closest("[data-artist-play]")) clearTimeout(hoverTimer);
  });
  // No hover on touch devices: warm on touchstart, before the tap resolves to a click.
  document.body.addEventListener("touchstart", (ev) => {
    const target = _hoverPrefetchTarget(ev);
    if (target) prefetchPlayback(target.url, target.forceAudio);
  }, { passive: true });
}

function openDownloadModal(item, kind, presetCollection = "") {
  const root = $("#modalRoot");
  const isAudio = kind === "audio";
  root.innerHTML = `
    <div class="modal-backdrop">
      <div class="modal">
        <h2>${escapeHtml(isAudio ? "Descargar audio" : "Descargar video")}</h2>
        <p>${escapeHtml(item.title)}</p>
        <div class="field">
          <label>Calidad</label>
          <div class="pills">
            ${["4K", "1080p", "720p", "480p", "360p"].map((q) => `<button class="pill ${q === "1080p" ? "active" : ""}" type="button" data-quality="${q}" ${isAudio ? 'style="display:none"' : ""}>${q}</button>`).join("")}
          </div>
        </div>
        <div class="field">
          <label>Colección</label>
          <input id="collectionInput" class="form-input" placeholder="Opcional" value="${escapeHtml(presetCollection)}">
        </div>
        <div class="modal-actions">
          <button class="btn btn-ghost" type="button" id="cancelModal">Cancelar</button>
          <button class="btn btn-primary" type="button" id="confirmDownload">Descargar</button>
        </div>
      </div>
    </div>
  `;
  let quality = "1080p";
  root.querySelectorAll("[data-quality]").forEach((btn) => {
    btn.addEventListener("click", () => {
      quality = btn.dataset.quality;
      root.querySelectorAll("[data-quality]").forEach((b) => b.classList.toggle("active", b === btn));
    });
  });
  $("#cancelModal").onclick = () => root.innerHTML = "";
  $(".modal-backdrop").onclick = (ev) => { if (ev.target.classList.contains("modal-backdrop")) root.innerHTML = ""; };
  $("#confirmDownload").onclick = async () => {
    const collection = $("#collectionInput")?.value || "";
    root.innerHTML = "";
    await startDownload(item, kind, quality, collection);
  };
}

function _isMixUrlOrItem(itemOrUrl) {
  if (!itemOrUrl) return false;
  if (typeof itemOrUrl === "object") {
    if (itemOrUrl.resultType === "mix") return true;
    return _isMixUrlOrItem(itemOrUrl.url || "");
  }
  const pid = extractNormalizedPlaylistId(String(itemOrUrl));
  return pid.startsWith("RD");
}

function openPlaylistDownloadModal({
  playlistId = "",
  url = "",
  title = "",
  isMix = false,
  itemCount = "",
  defaultKind = "audio",
} = {}) {
  const root = $("#modalRoot");
  if (!root) return;
  let kind = defaultKind === "video" ? "video" : "audio";
  let quality = "1080p";
  let mixLimit = 50;
  const heading = isMix ? "Descargar mix" : "Descargar playlist";
  const countLabel = itemCount ? ` · ${escapeHtml(String(itemCount))} canciones` : "";

  root.innerHTML = `
    <div class="modal-backdrop">
      <div class="modal">
        <h2>${escapeHtml(heading)}</h2>
        <p>${escapeHtml(title || url || "Playlist")}${countLabel}</p>
        <div class="field">
          <label>Formato</label>
          <div class="pills">
            <button class="pill ${kind === "audio" ? "active" : ""}" type="button" data-pl-dl-kind="audio">Audio</button>
            <button class="pill ${kind === "video" ? "active" : ""}" type="button" data-pl-dl-kind="video">Video</button>
          </div>
        </div>
        <div class="field" id="plDlQualityField" style="${kind === "audio" ? "display:none" : ""}">
          <label>Calidad de video</label>
          <div class="pills">
            ${["4K", "1080p", "720p", "480p", "360p"].map((q) => `<button class="pill ${q === "1080p" ? "active" : ""}" type="button" data-pl-dl-quality="${q}">${q}</button>`).join("")}
          </div>
        </div>
        ${isMix ? `
          <div class="field">
            <label>Límite de canciones del mix</label>
            <div class="pills">
              ${[25, 50, 100].map((n) => `<button class="pill ${n === 50 ? "active" : ""}" type="button" data-pl-dl-limit="${n}">${n}</button>`).join("")}
            </div>
          </div>
        ` : ""}
        <div class="field">
          <label>Colección / carpeta</label>
          <input id="plDlCollection" class="form-input" placeholder="Nombre de carpeta/colección" value="${escapeHtml(title)}">
        </div>
        <label class="field" style="display:flex;align-items:center;gap:8px;cursor:pointer;user-select:none">
          <input id="plDlSkipExisting" type="checkbox" checked>
          <span style="font-size:13px">Omitir canciones ya descargadas</span>
        </label>
        <div class="modal-actions">
          <button class="btn btn-ghost" type="button" id="cancelPlDlModal">Cancelar</button>
          <button class="btn btn-primary" type="button" id="confirmPlDl">Descargar</button>
        </div>
      </div>
    </div>
  `;

  root.querySelectorAll("[data-pl-dl-kind]").forEach((btn) => {
    btn.addEventListener("click", () => {
      kind = btn.dataset.plDlKind === "video" ? "video" : "audio";
      root.querySelectorAll("[data-pl-dl-kind]").forEach((b) => b.classList.toggle("active", b === btn));
      const qField = $("#plDlQualityField");
      if (qField) qField.style.display = kind === "audio" ? "none" : "";
    });
  });
  root.querySelectorAll("[data-pl-dl-quality]").forEach((btn) => {
    btn.addEventListener("click", () => {
      quality = btn.dataset.plDlQuality || "1080p";
      root.querySelectorAll("[data-pl-dl-quality]").forEach((b) => b.classList.toggle("active", b === btn));
    });
  });
  root.querySelectorAll("[data-pl-dl-limit]").forEach((btn) => {
    btn.addEventListener("click", () => {
      mixLimit = Number(btn.dataset.plDlLimit) || 50;
      root.querySelectorAll("[data-pl-dl-limit]").forEach((b) => b.classList.toggle("active", b === btn));
    });
  });

  $("#cancelPlDlModal").onclick = () => { root.innerHTML = ""; };
  $(".modal-backdrop").onclick = (ev) => { if (ev.target.classList.contains("modal-backdrop")) root.innerHTML = ""; };
  $("#confirmPlDl").onclick = async () => {
    const collection = ($("#plDlCollection")?.value || "").trim();
    const skipExisting = Boolean($("#plDlSkipExisting")?.checked);
    root.innerHTML = "";
    const payload = {
      kind,
      quality: kind === "video" ? quality : null,
      collection,
      title: title || collection,
      skipExisting,
    };
    if (playlistId) {
      payload.playlistId = playlistId;
    } else {
      payload.url = url;
      if (isMix) payload.limit = mixLimit;
    }
    await startPlaylistDownload(payload, Boolean(playlistId));
  };
}

async function startPlaylistDownload(payload, isLocalPlaylist = false) {
  try {
    toast(isLocalPlaylist ? "Encolando canciones de la playlist..." : "Resolviendo canciones de la playlist...");
    const result = await api.post("/api/downloads/playlist", payload);
    const enqueued = Number(result?.enqueuedCount || 0);
    const skippedExisting = Number(result?.skippedExistingCount || 0);
    const skippedActive = Number(result?.skippedActiveCount || 0);

    if (enqueued > 0) {
      const extras = [];
      if (skippedExisting > 0) extras.push(`${skippedExisting} ya descargadas`);
      if (skippedActive > 0) extras.push(`${skippedActive} ya en cola`);
      toast(extras.length
        ? `Se encolaron ${enqueued} descargas (${extras.join(", ")})`
        : `Se encolaron ${enqueued} descargas`);
      await refreshLists();
      setView("downloads");
    } else if (skippedExisting > 0) {
      toast(`Todas las canciones (${skippedExisting}) ya estaban descargadas.`);
    } else if (skippedActive > 0) {
      toast(`Las canciones (${skippedActive}) ya estaban en la cola de descargas.`);
      setView("downloads");
    } else {
      toast("No se encontraron canciones para descargar.");
    }
  } catch (err) {
    toast(err.message);
  }
}

function extractNormalizedPlaylistId(urlOrId = "") {
  const raw = String(urlOrId || "").trim();
  if (!raw) return "";
  let listId = "";
  try {
    const parsed = new URL(raw);
    listId = (parsed.searchParams.get("list") || "").trim();
  } catch {
    if (/^(PL|VL|OLAK|RD|LM|LL|UU)/i.test(raw)) listId = raw;
  }
  if (listId.startsWith("VL") && listId.length > 2) {
    return listId.slice(2);
  }
  return listId;
}

function findMatchingPlaylistByUrl(url = "") {
  const cleanUrl = String(url || "").trim();
  if (!cleanUrl) return null;
  const incomingId = extractNormalizedPlaylistId(cleanUrl);
  return (state.playlists || []).find((pl) => {
    const existingUrl = String(pl.externalUrl || "").trim();
    const existingId = extractNormalizedPlaylistId(pl.externalId || existingUrl);
    if (incomingId && existingId && existingId === incomingId) return true;
    return Boolean(existingUrl && existingUrl.toLowerCase() === cleanUrl.toLowerCase());
  }) || null;
}

function openImportPlaylistModal(url = "") {
  const root = $("#modalRoot");
  root.innerHTML = `
    <div class="modal-backdrop">
      <div class="modal">
        <h2>Importar playlist</h2>
        <p>Pega una playlist de YouTube o YouTube Music y elige si quieres copiarla o mantenerla vinculada.</p>
        <div class="field">
          <label>URL</label>
          <input id="importPlaylistUrl" class="form-input" value="${escapeHtml(url)}" placeholder="https://youtube.com/playlist?list=...">
        </div>
        <div id="importDuplicateBox" class="field" style="display:none;padding:10px 12px;border-radius:10px;background:rgba(255,255,255,0.05);border:1px solid rgba(255,255,255,0.12)">
          <div id="importDuplicateMsg" class="meta" style="margin-bottom:8px;color:var(--text,#fff)"></div>
          <div class="pills">
            <button class="pill active" type="button" data-duplicate-action="update">Actualizar existente</button>
            <button class="pill" type="button" data-duplicate-action="new">Crear nueva copia</button>
          </div>
        </div>
        <div class="field">
          <label>Modo</label>
          <div class="pills">
            <button class="pill active" type="button" data-import-mode="copy">Copia local</button>
            <button class="pill" type="button" data-import-mode="linked">Vinculada</button>
          </div>
        </div>
        <div class="modal-actions">
          <button class="btn btn-ghost" type="button" id="cancelImportPlaylist">Cancelar</button>
          <button class="btn btn-primary" type="button" id="confirmImportPlaylist">Importar</button>
        </div>
      </div>
    </div>
  `;
  let mode = "copy";
  let duplicateAction = "update";
  let matchedPlaylist = null;

  const setModeUi = (nextMode) => {
    mode = nextMode === "linked" ? "linked" : "copy";
    root.querySelectorAll("[data-import-mode]").forEach((b) => {
      b.classList.toggle("active", b.dataset.importMode === mode);
    });
  };

  const syncDuplicateUi = (rawUrl, autoSelectMode = false) => {
    matchedPlaylist = findMatchingPlaylistByUrl(rawUrl);
    const box = $("#importDuplicateBox");
    const msg = $("#importDuplicateMsg");
    const confirmBtn = $("#confirmImportPlaylist");
    if (!box || !msg || !confirmBtn) return;
    if (matchedPlaylist) {
      const count = matchedPlaylist.itemCount ?? matchedPlaylist.items?.length ?? 0;
      msg.textContent = `Esta playlist ya existe: "${matchedPlaylist.name}" (${count} canciones). Se actualizará con las canciones nuevas.`;
      box.style.display = "";
      if (autoSelectMode && (matchedPlaylist.importMode === "linked" || matchedPlaylist.importMode === "copy")) {
        setModeUi(matchedPlaylist.importMode);
      }
      confirmBtn.textContent = duplicateAction === "update" ? "Actualizar" : "Importar nueva";
    } else {
      box.style.display = "none";
      confirmBtn.textContent = "Importar";
    }
  };

  root.querySelectorAll("[data-import-mode]").forEach((btn) => {
    btn.addEventListener("click", () => setModeUi(btn.dataset.importMode));
  });
  root.querySelectorAll("[data-duplicate-action]").forEach((btn) => {
    btn.addEventListener("click", () => {
      duplicateAction = btn.dataset.duplicateAction === "new" ? "new" : "update";
      root.querySelectorAll("[data-duplicate-action]").forEach((b) => b.classList.toggle("active", b === btn));
      const confirmBtn = $("#confirmImportPlaylist");
      if (confirmBtn && matchedPlaylist) {
        confirmBtn.textContent = duplicateAction === "update" ? "Actualizar" : "Importar nueva";
      }
    });
  });

  const urlInput = $("#importPlaylistUrl");
  urlInput.addEventListener("input", () => syncDuplicateUi(urlInput.value, true));
  syncDuplicateUi(url, true);

  $("#cancelImportPlaylist").onclick = () => root.innerHTML = "";
  $(".modal-backdrop").onclick = (ev) => { if (ev.target.classList.contains("modal-backdrop")) root.innerHTML = ""; };
  $("#confirmImportPlaylist").onclick = async () => {
    const target = urlInput.value.trim();
    if (!target) {
      toast("Pega la URL de la playlist.");
      return;
    }
    const forceNew = Boolean(matchedPlaylist && duplicateAction === "new");
    const willUpdate = Boolean(matchedPlaylist && !forceNew);
    root.innerHTML = "";
    try {
      toast(willUpdate ? "Actualizando playlist..." : "Importando playlist...");
      const result = await api.post("/api/playlists/import", { url: target, mode, forceNew });
      await refreshLists();
      setView("collections");
      if (result?.updated) {
        const added = Number(result.addedCount || 0);
        toast(added > 0 ? `Playlist actualizada (+${added} canciones)` : "Playlist actualizada (sin canciones nuevas)");
      } else {
        const count = Number(result?.itemCount ?? result?.items?.length ?? 0);
        toast(count > 0 ? `Playlist importada (${count} canciones)` : "Playlist importada");
      }
    } catch (err) {
      toast(err.message);
    }
  };
}

async function startDownload(item, kind, quality = "1080p", collection = "") {
  try {
    await api.post("/api/downloads", {
      url: item.url || state.query.trim(),
      title: item.title,
      channel: item.channel || item.sourceChannelName,
      thumbnail: item.thumbnail,
      kind,
      quality,
      collection,
    });
    toast("Descarga iniciada");
    setView("downloads");
    await refreshSummary();
  } catch (err) {
    toast(err.message);
  }
}

async function playTarget(target, player, title, thumbnail, channel) {
  if (!player && isUrl(target)) {
    const ctx = state.view !== "watch" ? state.view : (state.player.sourceContext || "search");
    await openWatchQueue([{ url: target, title: title || target, thumbnail: thumbnail || "", channel: channel || "", durationText: "" }], 0, ctx);
    return;
  }
  try {
    const body = { target, title };
    if (player) body.player = player;
    if (thumbnail) body.thumbnail = thumbnail;
    if (channel) body.channel = channel;
    const result = await api.post("/api/play", body);
    toast(`Abriendo en ${result.player || state.config?.defaultPlayer || "reproductor"}`);
    await refreshLists();
  } catch (err) {
    toast(err.message);
  }
}

async function directPlay() {
  const target = state.query.trim();
  if (!target) {
    toast("Pega una URL de YouTube en la búsqueda primero.");
    return;
  }
  await playTarget(target, null, target);
}

// ── Playlist edit helpers ─────────────────────────────────────────────────────

function _renderPlaylistDetail(plId) {
  const pl = state.playlists.find((p) => p.id === plId);
  if (!pl) { renderCollections(); return; }
  if (state.view !== "collections") setView("collections");
  const root = $("#view-collections");
  root.innerHTML = `
    <div class="section-hdr">
      <span class="section-title">▶ ${escapeHtml(pl.name)}</span>
      <div style="display:flex;gap:8px;align-items:center;flex-wrap:wrap">
        <button class="btn btn-ghost" type="button" data-rename-playlist="${escapeHtml(pl.id)}" title="Cambiar nombre">✎ Renombrar</button>
        <button class="btn btn-ghost" type="button" data-add-song-to-playlist="${escapeHtml(pl.id)}">＋ Agregar</button>
        ${pl.importMode === "linked" ? `<button class="btn btn-ghost" type="button" data-sync-playlist="${escapeHtml(pl.id)}">↺ Sync</button>` : ""}
        <button class="btn btn-ghost" type="button" data-download-playlist-id="${escapeHtml(pl.id)}" title="Descargar todas las canciones">⬇ Descargar</button>
        <button class="btn btn-primary" type="button" data-play-playlist-id="${escapeHtml(pl.id)}">▶ Reproducir todo</button>
        <button class="btn btn-ghost" type="button" data-action="render-collections">← Volver</button>
      </div>
    </div>
    ${pl.items?.length ? `
      <p class="meta" style="padding:4px 0 10px;font-size:11px">Arrastra ⠿ para reordenar · ${pl.items.length} canciones</p>
      <div class="playlist-item-list" id="plDetailList">
        ${pl.items.map((item, idx) => `
          <div class="queue-item pl-draggable" draggable="true" data-drag-idx="${idx}" data-drag-pl="${escapeHtml(plId)}">
            <span class="drag-handle" title="Arrastrar para reordenar">⠿</span>
            <span class="queue-idx">${idx + 1}</span>
            ${item.thumbnail ? `<img class="queue-thumb" src="${escapeHtml(thumbSrc(item.thumbnail))}" alt="" loading="lazy">` : `<div class="queue-thumb"></div>`}
            <div class="queue-info">
              <div class="queue-title">${escapeHtml(item.title || item.url)}</div>
              <div class="queue-meta">${escapeHtml(item.channel || "")}${item.durationText ? ` · ${escapeHtml(item.durationText)}` : ""}</div>
            </div>
            <button class="btn btn-ghost" type="button" style="padding:3px 8px;font-size:11px;flex-shrink:0"
              data-remove-from-playlist="${escapeHtml(plId)}"
              data-remove-item-url="${escapeHtml(item.url || '')}">✕</button>
          </div>
        `).join("")}
      </div>
    ` : `<p class="meta" style="padding:12px 0">Playlist vacía. Usa ＋ Agregar para añadir canciones.</p>`}
  `;
  _bindPlaylistDnD(plId);
}

function _bindPlaylistDnD(plId) {
  const list = document.getElementById("plDetailList");
  if (!list) return;
  list.querySelectorAll(".pl-draggable").forEach((row) => {
    row.addEventListener("dragstart", (ev) => {
      _dragSrc = Number(row.dataset.dragIdx);
      ev.dataTransfer.effectAllowed = "move";
      row.classList.add("dragging");
    });
    row.addEventListener("dragend", () => {
      row.classList.remove("dragging");
      list.querySelectorAll(".drag-over").forEach((el) => el.classList.remove("drag-over"));
    });
    row.addEventListener("dragover", (ev) => {
      ev.preventDefault();
      ev.dataTransfer.dropEffect = "move";
      list.querySelectorAll(".drag-over").forEach((el) => el.classList.remove("drag-over"));
      if (_dragSrc !== null && Number(row.dataset.dragIdx) !== _dragSrc) row.classList.add("drag-over");
    });
    row.addEventListener("dragleave", () => row.classList.remove("drag-over"));
    row.addEventListener("drop", async (ev) => {
      ev.preventDefault();
      row.classList.remove("drag-over");
      const destIdx = Number(row.dataset.dragIdx);
      if (_dragSrc === null || _dragSrc === destIdx) { _dragSrc = null; return; }
      const pl = state.playlists.find((p) => p.id === plId);
      if (!pl) { _dragSrc = null; return; }
      const items = [...pl.items];
      const [moved] = items.splice(_dragSrc, 1);
      items.splice(destIdx, 0, moved);
      pl.items = items;
      _dragSrc = null;
      _renderPlaylistDetail(plId);
      try {
        await api.post(`/api/playlists/${plId}/items/reorder`, { urls: items.map((i) => i.url) });
        await refreshSection("playlists", "/api/playlists");
        _renderPlaylistDetail(plId);
      } catch (err) {
        toast(err.message);
      }
    });
  });
}

function openAddSongToPlaylistModal(plId) {
  const root = $("#modalRoot");
  root.innerHTML = `
    <div class="modal-backdrop" id="addSongBackdrop">
      <div class="modal" style="max-width:560px;max-height:min(88vh,640px);display:flex;flex-direction:column;overflow:hidden">
        <div style="display:flex;align-items:center;justify-content:space-between;margin-bottom:12px;flex-shrink:0">
          <strong style="font-size:15px">＋ Agregar canciones</strong>
          <button class="icon-btn" id="addSongClose" type="button">×</button>
        </div>
        <input class="form-input" id="addSongSearch" placeholder="Artista, canción o URL..." autocomplete="off" style="margin-bottom:8px;flex-shrink:0">
        <div style="display:flex;gap:6px;margin-bottom:6px;flex-shrink:0">
          ${[["music","Music"],["youtube","YouTube"],["all","Todo"]].map(([v,l]) =>
            `<button class="pill${v === "music" ? " active" : ""}" type="button" data-add-scope="${v}">${l}</button>`
          ).join("")}
        </div>
        <div id="addSongMusicFilters" style="display:flex;gap:5px;margin-bottom:8px;flex-shrink:0;flex-wrap:wrap">
          ${[["songs","Canciones"],["artists","Artistas"],["albums","Álbumes"],["videos","Videos"],["playlists","Listas"],["","Todo"]].map(([v,l]) =>
            `<button class="pill${v === "songs" ? " active" : ""}" type="button" data-add-music-filter="${v}" style="font-size:11px">${l}</button>`
          ).join("")}
        </div>
        <div id="addSongResults" style="overflow-y:auto;flex:1;min-height:0"></div>
      </div>
    </div>
  `;
  const close = () => { root.innerHTML = ""; };
  document.getElementById("addSongClose").onclick = close;
  document.getElementById("addSongBackdrop").addEventListener("click", (e) => {
    if (e.target === document.getElementById("addSongBackdrop")) close();
  });
  let addScope = "music";
  let addMusicFilter = "songs";
  const musicFiltersEl = () => document.getElementById("addSongMusicFilters");
  root.querySelectorAll("[data-add-scope]").forEach((btn) => {
    btn.addEventListener("click", () => {
      addScope = btn.dataset.addScope;
      root.querySelectorAll("[data-add-scope]").forEach((b) => b.classList.toggle("active", b === btn));
      const filtersDiv = musicFiltersEl();
      if (filtersDiv) filtersDiv.style.display = addScope === "music" ? "flex" : "none";
      if (addScope === "music") { addMusicFilter = "songs"; filtersDiv?.querySelectorAll("[data-add-music-filter]").forEach((b) => b.classList.toggle("active", b.dataset.addMusicFilter === "songs")); }
      const q = document.getElementById("addSongSearch")?.value.trim();
      if (q) triggerSearch(q);
    });
  });
  root.querySelectorAll("[data-add-music-filter]").forEach((btn) => {
    btn.addEventListener("click", () => {
      addMusicFilter = btn.dataset.addMusicFilter;
      root.querySelectorAll("[data-add-music-filter]").forEach((b) => b.classList.toggle("active", b === btn));
      const q = document.getElementById("addSongSearch")?.value.trim();
      if (q) triggerSearch(q);
    });
  });
  const added = new Set((state.playlists.find((p) => p.id === plId)?.items || []).map((i) => i.url));
  const resultsEl = document.getElementById("addSongResults");
  let searchTimer = null;

  function triggerSearch(q) {
    clearTimeout(searchTimer);
    resultsEl.innerHTML = `<p class="meta" style="padding:8px 0">Buscando...</p>`;
    searchTimer = setTimeout(() => runSearch(q), 400);
  }

  async function runSearch(q) {
    try {
      let scopeParam = addScope === "all" ? "" : `&scope=${encodeURIComponent(addScope)}`;
      if (addScope === "music") {
        if (addMusicFilter) scopeParam += `&search_filter=${encodeURIComponent(addMusicFilter)}`;
        scopeParam += `&limit=${DEFAULT_MUSIC_SEARCH_LIMIT}`;
      }
      if (addScope === "youtube") scopeParam += "&limit=20";
      const data = await api.get(`/api/search?q=${encodeURIComponent(q)}${scopeParam}`);
      const items = (data.items || []).filter((i) => i.url && !i.url.includes("list=") && i.resultType !== "artist" && i.resultType !== "album" && !i.url.includes("/browse/"));
        if (!items.length) { resultsEl.innerHTML = `<p class="meta" style="padding:8px 0">Sin resultados.</p>`; return; }
        const itemMap = new Map(items.map((i) => [i.url, i]));
        resultsEl.innerHTML = `<div class="add-song-list">${items.map((item) => `
          <div style="display:flex;align-items:center;gap:10px;padding:6px 4px;border-radius:6px;border-bottom:1px solid var(--br)">
            ${item.thumbnail
              ? `<img src="${escapeHtml(thumbSrc(item.thumbnail))}" alt="" width="54" height="38" style="width:54px;height:38px;object-fit:cover;border-radius:4px;flex-shrink:0">`
              : `<div style="width:54px;height:38px;background:var(--bg3);border-radius:4px;flex-shrink:0"></div>`}
            <div style="flex:1;min-width:0;overflow:hidden">
              <div style="font-size:13px;font-weight:600;white-space:nowrap;overflow:hidden;text-overflow:ellipsis">${escapeHtml(item.title || "")}</div>
              <div style="font-size:11px;color:var(--tx2)">${escapeHtml(item.channel || "")}${item.durationText ? ` · ${escapeHtml(item.durationText)}` : ""}</div>
            </div>
            <button class="btn ${added.has(item.url) ? "btn-primary" : "btn-ghost"}" type="button" style="flex-shrink:0;min-width:36px" data-add-url="${escapeHtml(item.url)}">${added.has(item.url) ? "✓" : "＋"}</button>
          </div>
        `).join("")}</div>`;
        resultsEl.querySelectorAll("[data-add-url]").forEach((btn) => {
          btn.addEventListener("click", async () => {
            const url = btn.dataset.addUrl;
            if (added.has(url)) return;
            const item = itemMap.get(url);
            if (!item) return;
            try {
              await api.post(`/api/playlists/${plId}/items`, {
                url: item.url, title: item.title,
                thumbnail: item.thumbnail || "", channel: item.channel || "", durationText: item.durationText || "",
              });
              added.add(url);
              btn.textContent = "✓";
              btn.classList.replace("btn-ghost", "btn-primary");
              const pl = state.playlists.find((p) => p.id === plId);
              if (pl && !pl.items.find((i) => i.url === url)) pl.items.push(item);
              toast(`"${item.title}" agregado`);
            } catch (err) {
              toast(err.message);
            }
          });
        });
      } catch (err) {
        resultsEl.innerHTML = `<p class="meta" style="padding:8px 0">${escapeHtml(err.message)}</p>`;
      }
  }

  document.getElementById("addSongSearch").addEventListener("input", (ev) => {
    const q = ev.target.value.trim();
    if (!q) { clearTimeout(searchTimer); resultsEl.innerHTML = ""; return; }
    triggerSearch(q);
  });
  setTimeout(() => document.getElementById("addSongSearch")?.focus(), 50);
}

// ── Events ────────────────────────────────────────────────────────────────────

function bindEvents() {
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
      const submittedConfig = {
        mediaRoot: form.get("mediaRoot"),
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
      };
      try {
        const savedConfig = await api.post("/api/config", submittedConfig);
        state.config = { ...submittedConfig, ...savedConfig, playbackQuality: savedConfig.playbackQuality || submittedConfig.playbackQuality };
        applyShortsVisibility();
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
        }
        toast("Configuración guardada");
        renderConfig();
      } catch (err) {
        toast(err.message);
      }
    }
  });

  _setupHoverPrefetch();
  document.body.addEventListener("click", async (ev) => {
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
    if (local) await playTarget(local.dataset.path, null, local.dataset.path);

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
        await openWatchQueue(data.items, 0, "music");
      } catch (err) {
        toast(err.message);
      }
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
      state.player.audioOnly = !state.player.audioOnly;
      await loadWebPlayerItem(state.player.index);
    }
    const historyPlay = ev.target.closest("[data-history-play]");
    if (historyPlay) {
      const hItem = state.history.find((h) => h.url === historyPlay.dataset.historyPlay || h.id === historyPlay.dataset.historyPlay);
      await playTarget(historyPlay.dataset.historyPlay, null, historyPlay.dataset.historyTitle || historyPlay.dataset.historyPlay, hItem?.thumbnail, hItem?.channel);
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

  // Keyboard shortcuts for watch view
  document.addEventListener("keydown", async (ev) => {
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

function scheduleNextPoll() {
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
      const syncFinished = !syncRunning && syncSuccess && syncSuccess !== _lastSeenSyncSuccess;
      if ((_hadActiveDownloads && !stillActive) || syncFinished) {
        _hadActiveDownloads = stillActive;
        _lastSeenSyncSuccess = syncSuccess;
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

async function bindTauriEvents() {
  if (!IS_TAURI || !window.__TAURI__?.event?.listen) return;
  const { listen } = window.__TAURI__.event;
  await listen("playzi://stream-len-mismatch", (event) => {
    const vid = String(event?.payload?.vid || "");
    if (vid) state.player._lenMismatchVid = vid;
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
    if (!ev.running && ev.lastSuccess && ev.lastSuccess !== _lastSeenSyncSuccess) {
      _lastSeenSyncSuccess = ev.lastSuccess;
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
    if (ev.status === "available" && prevStatus !== "available") {
      toast(`Nueva versión v${ev.latestVersion} encontrada. Descargando...`);
    } else if (ev.status === "installing" && prevStatus !== "installing") {
      toast(`Instalando Playzi v${ev.latestVersion}... La app se reiniciará.`);
    } else if (ev.status === "up-to-date" && ev.manual && prevStatus === "checking") {
      toast(`Playzi ya está actualizado (v${ev.currentVersion}).`);
    } else if (ev.status === "error" && ev.manual && prevStatus !== "error") {
      toast(`Error al actualizar: ${ev.error || "desconocido"}`);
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
}

let _discordPresenceTimer = null;
let _discordLastSentKey = "";

function _onDiscordStateUpdate(snap) {
  if (!snap) return;
  state.discord = {
    ...state.discord,
    ...snap,
    pendingJoinRequests: Array.isArray(snap.pendingJoinRequests) ? snap.pendingJoinRequests : [],
  };
  if (state.view === "config") renderConfig();
  if (state.view === "party") renderParty();
  if (state.view === "watch") _updateWatchPartyBar();
}

async function _refreshDiscordStatus() {
  if (!IS_TAURI) return;
  try {
    const snap = await api.get("/api/discord/status");
    _onDiscordStateUpdate(snap);
  } catch (_) {}
}

function _getCurrentMediaDuration() {
  const isAudio = state.player.sourceContext === "music" || state.player.audioOnly;
  if (isAudio) {
    if (state.player.audioVjs && !state.player.audioVjs.isDisposed()) {
      return Number(state.player.audioVjs.duration() || 0);
    }
    const audio = _getAudioEl();
    if (audio) return Number(audio.duration || 0);
  } else if (state.player.vjs && !state.player.vjs.isDisposed()) {
    return Number(state.player.vjs.duration() || 0);
  }
  return 0;
}

function _syncDiscordMediaPresence(immediate = false) {
  if (!IS_TAURI) return;
  const send = () => {
    const item = state.player.current;
    if (!item || !item.title) {
      if (_discordLastSentKey === "inactive" && !immediate) return;
      _discordLastSentKey = "inactive";
      api.post("/api/discord/presence", { active: false }).catch(() => {});
      return;
    }
    const media = _getCurrentMediaState();
    const duration = _getCurrentMediaDuration();
    const isAudio = state.player.sourceContext === "music" || state.player.audioOnly;
    const thumb = normalizeThumbUrl(item.thumbnail || "");
    const payload = {
      active: true,
      title: String(item.title || ""),
      channel: String(item.channel || ""),
      thumbnail: /^https?:\/\//i.test(thumb) ? thumb : "",
      url: String(item.url || ""),
      isPlaying: Boolean(media.isPlaying),
      isAudio: Boolean(isAudio),
      positionSecs: Number.isFinite(media.positionSecs) ? Math.max(0, media.positionSecs) : 0,
      durationSecs: Number.isFinite(duration) ? Math.max(0, duration) : 0,
    };
    const key = `${payload.url}|${payload.title}|${payload.isPlaying}|${payload.isAudio}|${Math.round(payload.positionSecs / 5)}|${Math.round(payload.durationSecs)}`;
    if (!immediate && key === _discordLastSentKey) return;
    _discordLastSentKey = key;
    api.post("/api/discord/presence", payload).catch(() => {});
  };
  clearTimeout(_discordPresenceTimer);
  if (immediate) {
    send();
  } else {
    _discordPresenceTimer = setTimeout(send, 250);
  }
}

// ── Watch Party / Sesión Compartida ──────────────────────────────────────────

let _applyingPartySync = false;
let _applyingPartySyncTimer = null;
let _partyMediaLoadingLock = false;
let _partyHeartbeatTimer = null;
let _partyViewPollTimer = null;
let _partyRenderDeferred = false;
let _partySyncDebounce = null;
let _partyLastSyncedUrl = "";
let _partyLastAppliedVersion = -1;
let _partyGuestControlHoldUntil = 0;
let _partyUsersCardOpen = false;
const _socialSentInvites = new Set();
const _socialSentJoinReqs = new Set();

function _lockPartySync(ms = 1000) {
  _applyingPartySync = true;
  clearTimeout(_applyingPartySyncTimer);
  _applyingPartySyncTimer = setTimeout(() => {
    _applyingPartySync = false;
    _applyingPartySyncTimer = null;
  }, ms);
}

function _partyIsGuest() {
  return Boolean(state.party?.active && state.party.role === "guest");
}

function _partyCanPlayPause() {
  if (!_partyIsGuest()) return true;
  return Boolean(state.party.canSelfPlayPause);
}

function _partyCanSeek() {
  if (!_partyIsGuest()) return true;
  return Boolean(state.party.canSelfSeek);
}

function _partyCanRemoveQueue() {
  if (!state.party?.active) return false;
  if (state.party.role === "host") return true;
  return Boolean(state.party.canSelfRemoveQueue);
}

function _partyExpectedPlaybackPos() {
  const pb = state.party?.playback || {};
  const elapsedSecs = pb.isPlaying && pb.updatedAtMs
    ? Math.max(0, (Date.now() - Number(pb.updatedAtMs)) / 1000) * Number(pb.playbackRate || 1)
    : 0;
  return Math.max(0, Number(pb.positionSecs || 0) + elapsedSecs);
}

function _applyPartyPlayerRestrictions() {
  const canPlayPause = _partyCanPlayPause();
  const canSeek = _partyCanSeek();
  const isGuest = _partyIsGuest();

  if (state.player.vjs && !state.player.vjs.isDisposed()) {
    const vjsEl = state.player.vjs.el();
    if (vjsEl) {
      vjsEl.classList.toggle("vjs-party-no-playpause", !canPlayPause);
      vjsEl.classList.toggle("vjs-party-no-seek", !canSeek);
    }
  }

  const musicPlayBtn = $("#musicPlayPause");
  if (musicPlayBtn) {
    musicPlayBtn.disabled = !canPlayPause;
    musicPlayBtn.classList.toggle("music-btn--locked", !canPlayPause);
  }
  const musicProg = $("#musicProgressWrap");
  if (musicProg) {
    musicProg.classList.toggle("music-track--locked", !canSeek);
  }

  const prevBtn = $("#watchPrev");
  if (prevBtn) prevBtn.disabled = isGuest || state.player.index <= 0;
  const nextBtn = $("#watchNext");
  if (nextBtn) nextBtn.disabled = isGuest || state.player.index >= state.player.queue.length - 1;
  const shuffleBtn = $("#ctrlShuffle");
  if (shuffleBtn) shuffleBtn.disabled = isGuest;
  const repeatBtn = $("#ctrlRepeat");
  if (repeatBtn) repeatBtn.disabled = isGuest;
  const autoplayBtn = $("#ctrlAutoplay");
  if (autoplayBtn) autoplayBtn.disabled = isGuest;
}

function _socialPendingCount() {
  const s = state.social || {};
  return (
    (s.incomingFriendRequests?.length || 0) +
    (s.incomingRoomInvites?.length || 0) +
    (s.incomingJoinRequests?.length || 0)
  );
}

function _partyViewHasFocusedInput() {
  const root = $("#view-party");
  const active = document.activeElement;
  if (!root || !active || !root.contains(active)) return false;
  const tag = String(active.tagName || "").toUpperCase();
  return tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT";
}

function _requestPartyRender() {
  if (state.view !== "party") return;
  if (_partyViewHasFocusedInput()) {
    _partyRenderDeferred = true;
    return;
  }
  _partyRenderDeferred = false;
  renderParty();
}

function _onSocialStateUpdate(snapshot) {
  if (!snapshot) return;
  state.social = snapshot;
  if (Array.isArray(snapshot.friends)) {
    state.friends = snapshot.friends;
  }
  _updatePartyBadge();
  _requestPartyRender();
}

async function _refreshSocialStatus() {
  if (!IS_TAURI) return;
  try {
    const snap = await api.get("/api/social/status");
    _onSocialStateUpdate(snap);
  } catch (_) {}
}

async function _syncPartyViewNow() {
  if (!IS_TAURI) return;
  try {
    const [socialSnap, partySnap] = await Promise.all([
      api.post("/api/social/sync", {}).catch(() => null),
      api.get("/api/party/status").catch(() => null),
    ]);
    if (socialSnap) _onSocialStateUpdate(socialSnap);
    if (partySnap) _onPartyStateUpdate(partySnap, { skipAutoLoad: true });
  } catch (_) {}
}

function _ensurePartyViewPolling() {
  if (state.view === "party") {
    if (!_partyViewPollTimer) {
      _partyViewPollTimer = setInterval(() => {
        if (state.view !== "party") {
          clearInterval(_partyViewPollTimer);
          _partyViewPollTimer = null;
          return;
        }
        _syncPartyViewNow();
      }, 5000);
    }
  } else if (_partyViewPollTimer) {
    clearInterval(_partyViewPollTimer);
    _partyViewPollTimer = null;
  }
}

document.addEventListener("focusout", (ev) => {
  if (!_partyRenderDeferred || state.view !== "party") return;
  const root = $("#view-party");
  if (!root || !root.contains(ev.target)) return;
  setTimeout(() => {
    if (_partyRenderDeferred && state.view === "party" && !_partyViewHasFocusedInput()) {
      _partyRenderDeferred = false;
      renderParty();
    }
  }, 50);
});

window.addEventListener("beforeunload", () => {
  if (state.party?.active) {
    try { api.post("/api/party/leave", {}); } catch (_) {}
  }
});

function _updatePartyBadge() {
  const badge = $("#partyBadge");
  if (!badge) return;
  const pending = _socialPendingCount();
  if (state.party?.active) {
    badge.textContent = pending > 0
      ? `${state.party.participants?.length || 1}·${pending}`
      : String(state.party.participants?.length || 1);
  } else if (pending > 0) {
    badge.textContent = String(pending);
  } else {
    badge.textContent = "";
  }
}

function _partyUsersPopoverHtml(p) {
  if (!p?.active || p.role !== "host" || !_partyUsersCardOpen) return "";
  const guests = (p.participants || []).filter((u) => !u.isHost);
  return `
    <div class="party-users-popover" id="partyUsersPopover">
      <div class="party-users-popover-hdr">
        <span class="party-users-popover-title">Gestionar usuarios (${guests.length})</span>
        <button class="icon-btn" type="button" data-party-action="close-users-card" title="Cerrar">×</button>
      </div>
      ${guests.length ? `
        <div class="party-users-popover-list">
          ${guests.map((u) => `
            <div class="party-user-perm-card">
              <div class="party-user-perm-name">
                <span>${escapeHtml(u.displayName || u.userId)}</span>
                <span class="party-pill">${escapeHtml(u.userId)}</span>
              </div>
              <div class="party-user-perm-toggles">
                <label class="party-perm-toggle">
                  <span>Adelantar / retroceder video</span>
                  <input type="checkbox" data-party-perm-user="${escapeHtml(u.userId)}" data-party-perm-key="canSeek" ${u.canSeek ? "checked" : ""}>
                </label>
                <label class="party-perm-toggle">
                  <span>Pausar / reproducir</span>
                  <input type="checkbox" data-party-perm-user="${escapeHtml(u.userId)}" data-party-perm-key="canPlayPause" ${u.canPlayPause ? "checked" : ""}>
                </label>
                <label class="party-perm-toggle">
                  <span>Quitar videos de la cola</span>
                  <input type="checkbox" data-party-perm-user="${escapeHtml(u.userId)}" data-party-perm-key="canRemoveQueue" ${u.canRemoveQueue ? "checked" : ""}>
                </label>
              </div>
            </div>
          `).join("")}
        </div>
      ` : `<div class="party-users-popover-empty">No hay usuarios conectados todavía.</div>`}
    </div>
  `;
}

function _updateWatchPartyBar() {
  const bar = $("#watch-party-bar");
  if (!bar) return;
  const p = state.party;
  if (!p?.active) {
    _partyUsersCardOpen = false;
    bar.innerHTML = "";
    return;
  }
  const roleLabel = p.role === "host" ? "Host" : `Invitado · Host: ${p.hostName || "Host"}`;
  let permLabel = "Solo lectura";
  if (p.role === "host") {
    permLabel = "Control total";
  } else {
    const granted = [];
    if (p.canSelfQueue) granted.push("agregar a cola");
    if (p.canSelfPlayPause) granted.push("pausar/reproducir");
    if (p.canSelfSeek) granted.push("adelantar/retroceder");
    if (p.canSelfRemoveQueue) granted.push("quitar de cola");
    permLabel = granted.length ? `Permisos: ${granted.join(", ")}` : "Solo ver";
  }
  const discordReqs = (state.discord?.pendingJoinRequests || []);
  const discordReqBarHtml = discordReqs.length ? `
    <div class="watch-party-bar" style="margin-top:8px;border-color:var(--accent-glow)">
      <div class="party-row">
        <span class="party-pill party-pill--warn">Discord</span>
        <span><strong>${escapeHtml(discordReqs[0].globalName || discordReqs[0].username)}</strong> pide unirse a tu sala${discordReqs.length > 1 ? ` (+${discordReqs.length - 1} más)` : ""}</span>
      </div>
      <div class="party-row">
        <button class="btn btn-primary" type="button" data-discord-join-respond="${escapeHtml(discordReqs[0].userId)}" data-accept="1">Aceptar</button>
        <button class="btn btn-ghost" type="button" data-discord-join-respond="${escapeHtml(discordReqs[0].userId)}" data-accept="0">Rechazar</button>
      </div>
    </div>
  ` : "";
  bar.innerHTML = `
    <div class="watch-party-bar">
      <div class="party-row">
        <span class="party-pill party-pill--live">En sesión · Sala ${escapeHtml(p.roomCode)}</span>
        <span>${escapeHtml(roleLabel)} · ${p.participants?.length || 1} conectados · ${escapeHtml(permLabel)}</span>
      </div>
      <div class="party-row">
        ${p.role === "guest" ? `<button class="btn btn-ghost" type="button" data-party-action="resync">Resincronizar</button>` : ""}
        ${p.role === "host" ? `<button class="btn btn-ghost ${_partyUsersCardOpen ? "active" : ""}" type="button" data-party-action="toggle-users-card">Gestionar usuarios</button>` : ""}
        <button class="btn btn-ghost" type="button" data-party-action="open-view">Gestionar sesión</button>
      </div>
    </div>
    ${discordReqBarHtml}
    ${_partyUsersPopoverHtml(p)}
  `;
}

function _getCurrentMediaState() {
  const isAudio = state.player.sourceContext === "music" || state.player.audioOnly;
  if (isAudio) {
    if (state.player.audioVjs && !state.player.audioVjs.isDisposed()) {
      return {
        isPlaying: !state.player.audioVjs.paused(),
        positionSecs: Number(state.player.audioVjs.currentTime() || 0),
        playbackRate: Number(state.player.audioVjs.playbackRate() || 1),
      };
    }
    const audio = _getAudioEl();
    if (audio) {
      return {
        isPlaying: !audio.paused,
        positionSecs: Number(audio.currentTime || 0),
        playbackRate: Number(audio.playbackRate || 1),
      };
    }
  } else if (state.player.vjs && !state.player.vjs.isDisposed()) {
    return {
      isPlaying: !state.player.vjs.paused(),
      positionSecs: Number(state.player.vjs.currentTime() || 0),
      playbackRate: Number(state.player.vjs.playbackRate() || 1),
    };
  }
  return { isPlaying: false, positionSecs: 0, playbackRate: 1 };
}

function _applyMediaSync(targetPlaying, targetPosSecs, targetRate = 1) {
  _lockPartySync(1000);
  try {
    const isAudio = state.player.sourceContext === "music" || state.player.audioOnly;
    if (isAudio) {
      const vjs = state.player.audioVjs && !state.player.audioVjs.isDisposed() ? state.player.audioVjs : null;
      const audio = !vjs ? _getAudioEl() : null;
      if (vjs) {
        const cur = Number(vjs.currentTime() || 0);
        if (Math.abs(cur - targetPosSecs) > 1.8) {
          _lockPartySync(1500);
          vjs.one("seeked", () => _lockPartySync(450));
          vjs.currentTime(targetPosSecs);
        }
        if (targetPlaying && vjs.paused()) vjs.play().catch(() => {});
        else if (!targetPlaying && !vjs.paused()) vjs.pause();
      } else if (audio) {
        const cur = Number(audio.currentTime || 0);
        if (Math.abs(cur - targetPosSecs) > 1.8) {
          _lockPartySync(1500);
          audio.addEventListener("seeked", () => _lockPartySync(450), { once: true });
          audio.currentTime = targetPosSecs;
        }
        if (targetPlaying && audio.paused) audio.play().catch(() => {});
        else if (!targetPlaying && !audio.paused) audio.pause();
      }
    } else if (state.player.vjs && !state.player.vjs.isDisposed()) {
      const vjs = state.player.vjs;
      const cur = Number(vjs.currentTime() || 0);
      if (Math.abs(cur - targetPosSecs) > 1.8) {
        _lockPartySync(1500);
        vjs.one("seeked", () => _lockPartySync(450));
        vjs.currentTime(targetPosSecs);
      }
      if (targetRate && Math.abs((vjs.playbackRate() || 1) - targetRate) > 0.05) {
        vjs.playbackRate(targetRate);
      }
      if (targetPlaying && vjs.paused()) vjs.play().catch(() => {});
      else if (!targetPlaying && !vjs.paused()) vjs.pause();
    }
  } catch (_) {}
}

async function _pushGuestPlaybackSync(update) {
  if (!_partyIsGuest()) return;
  try {
    await api.post("/api/party/playback", update);
  } catch (err) {
    if (err?.message) toast(err.message);
  }
}

function _onLocalMediaEvent(kind = "sync") {
  _syncDiscordMediaPresence(kind === "play" || kind === "pause" || kind === "seeked");
  if (_applyingPartySync || _partyMediaLoadingLock || state.player.loading) return;
  if (!state.party?.active) return;

  if (state.party.role === "host") {
    clearTimeout(_partySyncDebounce);
    _partySyncDebounce = setTimeout(() => {
      if (_applyingPartySync || _partyMediaLoadingLock || state.player.loading) return;
      _pushHostPlaybackSync();
    }, 150);
    return;
  }

  if (state.party.role === "guest") {
    const pb = state.party.playback || {};
    const expectedPos = _partyExpectedPlaybackPos();
    const expectedRate = Number(pb.playbackRate || 1);

    if (kind === "play" || kind === "pause") {
      if (!_partyCanPlayPause()) {
        _applyMediaSync(Boolean(pb.isPlaying), expectedPos, expectedRate);
        return;
      }
      clearTimeout(_partySyncDebounce);
      _partySyncDebounce = setTimeout(() => {
        if (_applyingPartySync || _partyMediaLoadingLock || state.player.loading) return;
        const media = _getCurrentMediaState();
        const serverPlaying = Boolean(state.party?.playback?.isPlaying);
        if (media.isPlaying === serverPlaying) return;
        _partyGuestControlHoldUntil = Date.now() + 2400;
        _pushGuestPlaybackSync({ isPlaying: media.isPlaying });
      }, 120);
      return;
    }

    if (kind === "seeked") {
      if (!_partyCanSeek()) {
        _applyMediaSync(Boolean(pb.isPlaying), expectedPos, expectedRate);
        return;
      }
      clearTimeout(_partySyncDebounce);
      _partySyncDebounce = setTimeout(() => {
        if (_applyingPartySync || _partyMediaLoadingLock || state.player.loading) return;
        const media = _getCurrentMediaState();
        if (Math.abs(media.positionSecs - _partyExpectedPlaybackPos()) < 1.8) return;
        _partyGuestControlHoldUntil = Date.now() + 2400;
        _pushGuestPlaybackSync({ positionSecs: media.positionSecs });
      }, 160);
      return;
    }

    if (kind === "ratechange") {
      _applyMediaSync(Boolean(pb.isPlaying), expectedPos, expectedRate);
    }
  }
}

async function _pushHostPlaybackSync(override = {}) {
  if (!state.party?.active || state.party.role !== "host") return;
  const media = _getCurrentMediaState();
  try {
    await api.post("/api/party/playback", {
      currentIndex: override.currentIndex !== undefined ? override.currentIndex : state.player.index,
      isPlaying: override.isPlaying !== undefined ? override.isPlaying : media.isPlaying,
      positionSecs: override.positionSecs !== undefined ? override.positionSecs : media.positionSecs,
      playbackRate: override.playbackRate !== undefined ? override.playbackRate : media.playbackRate,
      repeat: state.player.repeat || "none",
      shuffle: Boolean(state.player.shuffle),
    });
  } catch (_) {}
}

function _ensurePartyHeartbeat() {
  if (state.party?.active && state.party.role === "host") {
    if (!_partyHeartbeatTimer) {
      _partyHeartbeatTimer = setInterval(() => {
        if (!state.party?.active || state.party.role !== "host") {
          clearInterval(_partyHeartbeatTimer);
          _partyHeartbeatTimer = null;
          return;
        }
        if (_applyingPartySync || _partyMediaLoadingLock || state.player.loading) return;
        const media = _getCurrentMediaState();
        if (media.isPlaying && state.player.current) {
          _pushHostPlaybackSync();
        }
      }, 4000);
    }
  } else if (_partyHeartbeatTimer) {
    clearInterval(_partyHeartbeatTimer);
    _partyHeartbeatTimer = null;
  }
}

function _onPartyStateUpdate(snapshot, opts = {}) {
  if (!snapshot) return;
  const wasActive = Boolean(state.party?.active);
  const prevRoomCode = state.party?.roomCode || "";
  state.party = snapshot;
  _updatePartyBadge();
  _ensurePartyHeartbeat();
  _updateWatchPartyBar();
  _updateWatchUsers();
  _applyPartyPlayerRestrictions();
  _requestPartyRender();

  if (!snapshot.active) {
    _partyLastSyncedUrl = "";
    _partyLastAppliedVersion = -1;
    _partyGuestControlHoldUntil = 0;
    _partyMediaLoadingLock = false;
    _partyUsersCardOpen = false;
    _socialSentInvites.clear();
    _applyPartyPlayerRestrictions();
    return;
  }
  if (prevRoomCode && prevRoomCode !== snapshot.roomCode) {
    _partyLastAppliedVersion = -1;
    _partyGuestControlHoldUntil = 0;
    _socialSentInvites.clear();
  }

  // Sync shared queue into player state
  const prevQueueUrls = new Set((state.player.queue || []).map((it) => it?.url).filter(Boolean));
  const mappedQueue = (snapshot.queue || []).map((q) => ({
    id: q.id,
    url: q.url,
    title: q.title,
    thumbnail: q.thumbnail || "",
    channel: q.channel || "",
    durationText: q.durationText || "",
    sourceContext: q.sourceContext || "search",
    addedBy: q.addedBy || null,
  }));
  state.player.queue = mappedQueue;
  if (state.player.current) {
    const newlyAdded = mappedQueue.filter((it) => it.url && !prevQueueUrls.has(it.url));
    if (newlyAdded.length) _markQueueItemsAdded(newlyAdded);
    else _scheduleAddedQueuePrefetch();
  }
  _updateWatchQueue();

  if (opts.skipAutoLoad) return;

  const pb = snapshot.playback || {};
  const expectedIdx = pb.currentIndex;
  if (expectedIdx === null || expectedIdx === undefined || !mappedQueue[expectedIdx]) return;
  const targetItem = mappedQueue[expectedIdx];
  const elapsedSecs = pb.isPlaying && pb.updatedAtMs
    ? Math.max(0, (Date.now() - Number(pb.updatedAtMs)) / 1000) * Number(pb.playbackRate || 1)
    : 0;
  const targetPos = Math.max(0, Number(pb.positionSecs || 0) + elapsedSecs);
  const pbVersion = Number(pb.version || 0);

  const isGuest = snapshot.role === "guest";
  const hostNeedsFirstLoad = snapshot.role === "host" && !state.player.current;
  const hostRemoteControl = snapshot.role === "host" && pb.updatedBy && pb.updatedBy !== snapshot.selfUserId;

  if (snapshot.role === "host" && state.player.current?.url === targetItem.url && state.player.index === expectedIdx) {
    _partyLastSyncedUrl = targetItem.url;
  }

  if (isGuest || hostNeedsFirstLoad || hostRemoteControl) {
    const currentUrl = state.player.current?.url || "";
    const needsTrackLoad = currentUrl !== targetItem.url || state.player.index !== expectedIdx || (isGuest && _partyLastSyncedUrl !== targetItem.url);
    if (needsTrackLoad) {
      _partyLastSyncedUrl = targetItem.url;
      _partyLastAppliedVersion = pbVersion;
      state.player.sourceContext = targetItem.sourceContext || "search";
      loadWebPlayerItem(expectedIdx, {
        fromPartySync: true,
        targetPos,
        targetPlaying: Boolean(pb.isPlaying),
        targetRate: Number(pb.playbackRate || 1),
      });
    } else if (pbVersion !== _partyLastAppliedVersion) {
      if (isGuest && Date.now() < _partyGuestControlHoldUntil && pb.updatedBy !== snapshot.selfUserId) {
        return;
      }
      _partyLastAppliedVersion = pbVersion;
      _applyMediaSync(Boolean(pb.isPlaying), targetPos, Number(pb.playbackRate || 1));
    }
  }
}

async function _refreshPartyStatus() {
  if (!IS_TAURI) return;
  try {
    const snap = await api.get("/api/party/status");
    _onPartyStateUpdate(snap, { skipAutoLoad: true });
  } catch (_) {}
}

function renderParty() {
  const root = $("#view-party");
  if (!root) return;
  const prof = state.userProfile || {};
  const social = state.social || {};
  const friends = (social.friends && social.friends.length) ? social.friends : (state.friends || []);
  const p = state.party || {};
  const isHost = p.active && p.role === "host";
  const isGuest = p.active && p.role === "guest";
  const friendIds = new Set(friends.map((f) => String(f.userId || "").toUpperCase()));
  const allowedSet = new Set(p.allowedQueueUserIds || []);
  const hubConnected = Boolean(social.connected);
  const hubConfigured = Boolean(social.configured || social.hubUrl);

  const policyLabels = {
    host_only: "Solo el host",
    all: "Todos",
    selected: "Solo seleccionados",
  };
  const accessLabels = {
    request: "Pedir permiso",
    open: "Abierta a amigos",
    invite_only: "Solo invitación",
  };

  const incomingFriendReqs = social.incomingFriendRequests || [];
  const outgoingFriendReqs = social.outgoingFriendRequests || [];
  const incomingInvites = social.incomingRoomInvites || [];
  const incomingJoinReqs = isHost ? (social.incomingJoinRequests || []) : [];
  const discordJoinReqs = p.active ? (state.discord?.pendingJoinRequests || []) : [];
  const totalPending = incomingFriendReqs.length + incomingInvites.length + incomingJoinReqs.length + discordJoinReqs.length;
  const roomParticipantIds = new Set((p.participants || []).map((u) => String(u.userId || "").toUpperCase()));
  const myRoomCodeUpper = String(p.roomCode || "").toUpperCase();
  const activeFriendRooms = friends.filter((f) => {
    if (!f.room || !f.room.roomCode) return false;
    const uidUpper = String(f.userId || "").toUpperCase();
    const fRoomUpper = String(f.room.roomCode || "").toUpperCase();
    if (p.active && roomParticipantIds.has(uidUpper) && fRoomUpper !== myRoomCodeUpper) {
      return false;
    }
    return true;
  });

  const activeFriendSessionsHtml = (activeFriendRooms.length > 0 || (hubConnected && friends.length > 0 && !p.active)) ? `
    <div class="party-card party-card--wide" style="margin-bottom:16px">
      <div class="party-card-hdr">
        <div class="party-row">
          <div class="party-card-title">Sesiones activas de amigos (${activeFriendRooms.length})</div>
          ${activeFriendRooms.length ? `<span class="party-pill party-pill--live">En vivo</span>` : ""}
        </div>
      </div>
      ${activeFriendRooms.length ? `
        <div class="party-list">
          ${activeFriendRooms.map((f) => {
            const room = f.room;
            const uidUpper = String(f.userId || "").toUpperCase();
            const rCodeUpper = String(room.roomCode || "").toUpperCase();
            const inSameRoom = Boolean(p.active && String(p.roomCode || "").toUpperCase() === rCodeUpper);
            const reqKey = `${rCodeUpper}:${uidUpper}`;
            const reqSent = _socialSentJoinReqs.has(reqKey);
            const accessLabel = accessLabels[room.roomAccess] || accessLabels.request;
            let actionHtml = "";
            if (inSameRoom) {
              actionHtml = `<span class="party-pill party-pill--ok">Ya estás aquí</span>`;
            } else if (p.active) {
              actionHtml = `<span class="party-session-status" title="Cierra tu sesión actual si quieres unirte a esta sala.">En una sesión</span>`;
            } else if (room.roomAccess === "invite_only") {
              actionHtml = `<span class="party-pill">Solo invitación</span>`;
            } else if (room.roomAccess === "open") {
              actionHtml = `<button class="btn btn-primary" type="button" data-social-join-friend="${escapeHtml(f.userId)}" data-social-join-room="${escapeHtml(room.roomCode)}" data-social-join-access="open">Unirse</button>`;
            } else if (reqSent) {
              actionHtml = `<button class="btn btn-ghost" type="button" disabled>Solicitud enviada</button>`;
            } else {
              actionHtml = `<button class="btn btn-primary" type="button" data-social-join-friend="${escapeHtml(f.userId)}" data-social-join-room="${escapeHtml(room.roomCode)}" data-social-join-access="request">Pedir unirse</button>`;
            }
            return `
              <div class="party-person">
                <div class="party-person-info">
                  <div class="party-person-name">
                    <span class="party-dot party-dot--on" title="En línea"></span>
                    <span>${escapeHtml(f.displayName)}</span>
                    <span class="party-pill party-pill--live">Sala ${escapeHtml(room.roomCode)} · ${room.participantsCount || 1}</span>
                    <span class="party-pill">${escapeHtml(accessLabel)}</span>
                  </div>
                  <div class="party-person-meta">
                    ${room.currentTitle ? `Reproduciendo: ${escapeHtml(room.currentTitle)}` : `ID: ${escapeHtml(f.userId)}`}
                  </div>
                </div>
                <div class="party-row">
                  ${actionHtml}
                </div>
              </div>
            `;
          }).join("")}
        </div>
      ` : `<div class="muted" style="font-size:.84rem">Ninguno de tus amigos tiene una sesión activa en este momento.</div>`}
    </div>
  ` : "";

  const notificationsHtml = totalPending > 0 ? `
    <div class="party-card party-card--wide" style="margin-bottom:16px;border-color:var(--accent-glow)">
      <div class="party-card-hdr">
        <div class="party-card-title">Notificaciones y solicitudes (${totalPending})</div>
      </div>
      <div class="party-list">
        ${incomingInvites.map((inv) => `
          <div class="party-person">
            <div class="party-person-info">
              <div class="party-person-name">
                <span class="party-pill party-pill--live">Invitación a sala</span>
                <span><strong>${escapeHtml(inv.fromDisplayName)}</strong> te invitó a la sala <strong>${escapeHtml(inv.roomCode)}</strong></span>
              </div>
              <div class="party-person-meta">${escapeHtml(inv.fromUserId)}</div>
            </div>
            <div class="party-row">
              <button class="btn btn-primary" type="button" data-social-accept-invite="${escapeHtml(inv.id)}" data-social-invite-url="${escapeHtml(inv.inviteUrl)}" data-social-invite-room="${escapeHtml(inv.roomCode)}">Unirse</button>
              <button class="btn btn-ghost" type="button" data-social-dismiss-invite="${escapeHtml(inv.id)}">Ignorar</button>
            </div>
          </div>
        `).join("")}
        ${incomingJoinReqs.map((jr) => `
          <div class="party-person">
            <div class="party-person-info">
              <div class="party-person-name">
                <span class="party-pill party-pill--warn">Solicitud de sala</span>
                <span><strong>${escapeHtml(jr.fromDisplayName)}</strong> pide unirse a tu sala <strong>${escapeHtml(jr.roomCode)}</strong></span>
              </div>
              <div class="party-person-meta">${escapeHtml(jr.fromUserId)}</div>
            </div>
            <div class="party-row">
              <button class="btn btn-primary" type="button" data-social-join-respond="${escapeHtml(jr.id)}" data-accept="1">Aceptar</button>
              <button class="btn btn-ghost" type="button" data-social-join-respond="${escapeHtml(jr.id)}" data-accept="0">Rechazar</button>
            </div>
          </div>
        `).join("")}
        ${discordJoinReqs.map((dr) => `
          <div class="party-person">
            <div class="party-person-info">
              <div class="party-person-name">
                <span class="party-pill party-pill--warn">Solicitud desde Discord</span>
                <span><strong>${escapeHtml(dr.globalName || dr.username)}</strong> pide unirse a tu sala</span>
              </div>
              <div class="party-person-meta">@${escapeHtml(dr.username)} · Discord</div>
            </div>
            <div class="party-row">
              <button class="btn btn-primary" type="button" data-discord-join-respond="${escapeHtml(dr.userId)}" data-accept="1">Aceptar</button>
              <button class="btn btn-ghost" type="button" data-discord-join-respond="${escapeHtml(dr.userId)}" data-accept="0">Rechazar</button>
            </div>
          </div>
        `).join("")}
        ${incomingFriendReqs.map((fr) => `
          <div class="party-person">
            <div class="party-person-info">
              <div class="party-person-name">
                <span class="party-pill party-pill--ok">Solicitud de amistad</span>
                <span><strong>${escapeHtml(fr.fromDisplayName)}</strong> quiere agregarte como amigo</span>
                ${fr.fromGoogleAccountName ? `<span class="party-pill">Google: ${escapeHtml(fr.fromGoogleAccountName)}</span>` : ""}
              </div>
              <div class="party-person-meta">${escapeHtml(fr.fromUserId)}</div>
            </div>
            <div class="party-row">
              <button class="btn btn-primary" type="button" data-social-friend-respond="${escapeHtml(fr.id)}" data-accept="1">Aceptar</button>
              <button class="btn btn-ghost" type="button" data-social-friend-respond="${escapeHtml(fr.id)}" data-accept="0">Rechazar</button>
            </div>
          </div>
        `).join("")}
      </div>
    </div>
  ` : "";

  let sessionCardHtml = "";
  if (!p.active) {
    sessionCardHtml = `
      <div class="party-grid">
        <div class="party-card">
          <div class="party-card-hdr">
            <div class="party-card-title">Crear una sala</div>
            <span class="party-pill ${hubConnected ? "party-pill--ok" : ""}">${hubConnected ? "Online listo" : "Automático"}</span>
          </div>
          <p class="muted" style="font-size:.84rem">Crea una sala en un clic para ver videos o escuchar música sincronizados con tus amigos.</p>
          <div class="party-form-grid">
            <label class="party-field">¿Quién puede entrar?
              <select class="form-input" id="partyRoomAccess">
                <option value="request" selected>Pedir permiso para unirse</option>
                <option value="open">Abierta para amigos</option>
                <option value="invite_only">Solo por invitación</option>
              </select>
            </label>
            <label class="party-field">¿Quién puede agregar a la cola?
              <select class="form-input" id="partyHostPolicy">
                <option value="all" selected>Todos en la sala</option>
                <option value="host_only">Solo yo</option>
                <option value="selected">Solo usuarios seleccionados</option>
              </select>
            </label>
          </div>
          <div class="party-row">
            <button class="btn btn-primary" type="button" data-party-action="start-host">Crear sala</button>
          </div>
        </div>

        <div class="party-card">
          <div class="party-card-hdr">
            <div class="party-card-title">Unirse a una sala</div>
            <span class="party-pill">Invitado</span>
          </div>
          <p class="muted" style="font-size:.84rem">Escribe el código de sala que te compartió tu amigo, o únete directo desde tu lista de amigos.</p>
          <label class="party-field">Código de sala
            <input class="form-input" id="partyJoinInvite" placeholder="ej. 4ENUAH">
          </label>
          <div class="party-row">
            <button class="btn btn-primary" type="button" data-party-action="join-session">Unirse</button>
          </div>
        </div>
      </div>
    `;
  } else if (isHost) {
    const selectableMap = new Map();
    for (const part of (p.participants || [])) {
      if (!part.isHost) {
        selectableMap.set(part.userId, {
          userId: part.userId,
          displayName: part.displayName,
          googleAccountName: part.googleAccountName,
          online: true,
        });
      }
    }
    for (const f of friends) {
      if (!selectableMap.has(f.userId)) {
        selectableMap.set(f.userId, {
          userId: f.userId,
          displayName: f.displayName,
          googleAccountName: f.googleAccountName,
          online: Boolean(f.online),
        });
      }
    }
    const selectableUsers = Array.from(selectableMap.values());
    const hasPublicUrl = Boolean(p.publicWsUrl);

    sessionCardHtml = `
      <div class="party-card party-card--wide">
        <div class="party-card-hdr">
          <div class="party-row">
            <div class="party-card-title">Tu sala está activa</div>
            <span class="party-pill party-pill--live">Sala ${escapeHtml(p.roomCode)}</span>
            <span class="party-pill party-pill--ok">${p.participants?.length || 1} conectados</span>
            ${p.relayConnected || p.tunnelRunning || hasPublicUrl
              ? `<span class="party-pill party-pill--ok">Online</span>`
              : `<span class="party-pill party-pill--warn">Preparando conexión online...</span>`}
            ${state.discord?.connected && state.discord?.inviteActive
              ? `<span class="party-pill party-pill--ok" title="Tus amigos pueden pedir unirse desde tu perfil de Discord o puedes invitarlos con el botón + en Discord.">Discord activo</span>`
              : ""}
          </div>
          <div class="party-row">
            <button class="btn btn-party-watch" type="button" data-party-action="go-watch">Ir al reproductor</button>
            <button class="btn btn-danger" type="button" data-party-action="leave">Cerrar sala</button>
          </div>
        </div>

        <div class="party-field">${hasPublicUrl || p.relayConnected ? "Código de sala para compartir (o invita directo a tus amigos abajo)" : "Preparando conexión online..."}
          <div class="party-code-box">
            <code id="partyInviteText">${escapeHtml(p.roomCode)}</code>
            <button class="btn btn-primary" type="button" data-party-copy="${escapeHtml(p.roomCode)}">Copiar código</button>
          </div>
        </div>
        ${state.discord?.connected && state.discord?.inviteActive
          ? `<div class="muted" style="font-size:.82rem">Discord conectado: usa el botón <strong>+</strong> en cualquier chat de Discord para invitar a esta sala, o acepta solicitudes de <strong>Pedir unirse</strong> aquí.</div>`
          : ""}
        ${p.tunnelError ? `<div class="muted" style="color:#fbbf24;font-size:.82rem">${escapeHtml(p.tunnelError)}</div>` : ""}

        <div style="border-top:1px solid var(--br);padding-top:12px">
          <div class="party-card-title" style="font-size:.92rem;margin-bottom:8px">¿Quién puede entrar a tu sala?</div>
          <div class="party-policy-tabs">
            <button type="button" class="party-policy-btn ${(p.roomAccess || "request") === "request" ? "active" : ""}" data-party-access="request">${accessLabels.request}</button>
            <button type="button" class="party-policy-btn ${p.roomAccess === "open" ? "active" : ""}" data-party-access="open">${accessLabels.open}</button>
            <button type="button" class="party-policy-btn ${p.roomAccess === "invite_only" ? "active" : ""}" data-party-access="invite_only">${accessLabels.invite_only}</button>
          </div>
        </div>

        <div style="border-top:1px solid var(--br);padding-top:12px">
          <div class="party-card-title" style="font-size:.92rem;margin-bottom:8px">¿Quién puede agregar videos/canciones a la cola?</div>
          <div class="party-policy-tabs">
            <button type="button" class="party-policy-btn ${p.queuePolicy === "host_only" ? "active" : ""}" data-party-policy="host_only">Solo yo</button>
            <button type="button" class="party-policy-btn ${p.queuePolicy === "all" ? "active" : ""}" data-party-policy="all">Todos en la sala</button>
            <button type="button" class="party-policy-btn ${p.queuePolicy === "selected" ? "active" : ""}" data-party-policy="selected">Solo usuarios seleccionados</button>
          </div>
          ${p.queuePolicy === "selected" ? `
            <div class="party-list" style="margin-top:10px">
              ${selectableUsers.length ? selectableUsers.map((u) => `
                <label class="party-person" style="cursor:pointer">
                  <div class="party-person-info">
                    <div class="party-person-name">
                      <input type="checkbox" data-party-allow-uid="${escapeHtml(u.userId)}" ${allowedSet.has(u.userId) ? "checked" : ""}>
                      <span>${escapeHtml(u.displayName)}</span>
                      ${u.online ? `<span class="party-pill party-pill--ok">En sala</span>` : `<span class="party-pill">Amigo</span>`}
                      ${u.googleAccountName ? `<span class="party-pill">Google: ${escapeHtml(u.googleAccountName)}</span>` : ""}
                    </div>
                    <div class="party-person-meta">${escapeHtml(u.userId)}</div>
                  </div>
                </label>
              `).join("") : `<div class="muted" style="font-size:.83rem">Aún no hay invitados conectados ni amigos para seleccionar.</div>`}
            </div>
          ` : ""}
        </div>
      </div>
    `;
  } else if (isGuest) {
    sessionCardHtml = `
      <div class="party-card party-card--wide">
        <div class="party-card-hdr">
          <div class="party-row">
            <div class="party-card-title">En la sala de ${escapeHtml(p.hostName || "Host")}</div>
            <span class="party-pill party-pill--live">Sala ${escapeHtml(p.roomCode)}</span>
            <span class="party-pill ${p.connected ? "party-pill--ok" : "party-pill--warn"}">${p.connected ? "Sincronizado" : "Desconectado"}</span>
            <span class="party-pill ${p.canSelfQueue ? "party-pill--ok" : ""}">${p.canSelfQueue ? "Puedes agregar a la cola" : "Solo ver"}</span>
          </div>
          <div class="party-row">
            <button class="btn btn-party-watch" type="button" data-party-action="go-watch">Ir al reproductor</button>
            <button class="btn btn-danger" type="button" data-party-action="leave">Salir</button>
          </div>
        </div>
        <div class="muted" style="font-size:.84rem">Cola: <strong>${p.queue?.length || 0}</strong> elementos · Permisos: <strong>${escapeHtml(policyLabels[p.queuePolicy] || p.queuePolicy)}</strong>.</div>
        ${p.lastError ? `<div class="muted" style="color:#fbbf24;font-size:.82rem">${escapeHtml(p.lastError)}</div>` : ""}
      </div>
    `;
  }

  const participantsHtml = p.active ? `
    <div class="party-card">
      <div class="party-card-hdr">
        <div class="party-card-title">En esta sala (${p.participants?.length || 0})</div>
      </div>
      <div class="party-list">
        ${(p.participants || []).map((part) => {
          const isSelf = part.userId === prof.userId || part.userId === p.selfUserId;
          const isFriend = friendIds.has(String(part.userId || "").toUpperCase());
          return `
            <div class="party-person">
              <div class="party-person-info">
                <div class="party-person-name">
                  <span>${escapeHtml(part.displayName)}</span>
                  ${part.isHost ? `<span class="party-pill party-pill--live">Host</span>` : ""}
                  ${isSelf ? `<span class="party-pill">Tú</span>` : ""}
                  ${part.googleAccountName ? `<span class="party-pill">Google: ${escapeHtml(part.googleAccountName)}</span>` : ""}
                  <span class="party-pill ${part.canQueue ? "party-pill--ok" : ""}">${part.canQueue ? "Cola OK" : "Solo ver"}</span>
                </div>
                <div class="party-person-meta">${escapeHtml(part.userId)}</div>
              </div>
              <div class="party-row">
                ${!isSelf && !isFriend ? `<button class="btn btn-ghost" type="button" data-party-save-friend="${escapeHtml(part.userId)}" data-party-save-name="${escapeHtml(part.displayName)}" data-party-save-google="${escapeHtml(part.googleAccountName || "")}">+ Agregar amigo</button>` : ""}
                ${isHost && !part.isHost ? `<button class="btn btn-ghost" type="button" data-party-kick="${escapeHtml(part.userId)}">Expulsar</button>` : ""}
              </div>
            </div>
          `;
        }).join("")}
      </div>
    </div>
  ` : "";

  root.innerHTML = `
    <div class="section-head">
      <div>
        <h2>Sesión compartida</h2>
        <p class="muted">Escucha música o mira videos con tus amigos en tiempo real.</p>
      </div>
    </div>

    <div class="party-card party-card--wide" style="margin-bottom:16px">
      <div class="party-card-hdr">
        <div class="party-card-title">Tu perfil</div>
        <div class="party-row">
          ${prof.googleAccountName ? `<span class="party-pill party-pill--ok">Google: ${escapeHtml(prof.googleAccountName)}</span>` : ""}
          <span class="party-pill ${hubConnected ? "party-pill--ok" : "party-pill--warn"}">
            ${hubConnected ? "Conectado online" : hubConfigured ? "Reconectando..." : "Servicio online pendiente"}
          </span>
        </div>
      </div>
      <div class="party-form-grid">
        <div class="party-field">Tu ID de Playzi (compártelo para que te agreguen)
          <div class="party-code-box">
            <code>${escapeHtml(prof.userId || "Generando...")}</code>
            <button class="btn btn-ghost" type="button" data-party-copy="${escapeHtml(prof.userId || "")}">Copiar ID</button>
          </div>
        </div>
        <div class="party-field">Tu nombre
          <div class="party-row">
            <input class="form-input" id="partyDisplayName" style="flex:1" value="${escapeHtml(prof.displayName || "")}" placeholder="Tu nombre">
            <button class="btn btn-primary" type="button" data-party-action="save-profile">Guardar</button>
          </div>
        </div>
      </div>
    </div>

    ${notificationsHtml}

    ${activeFriendSessionsHtml}

    ${sessionCardHtml}

    <div class="party-grid">
      ${participantsHtml}
      <div class="party-card">
        <div class="party-card-hdr">
          <div class="party-card-title">Amigos (${friends.length})</div>
          <span class="party-pill ${hubConnected ? "party-pill--ok" : ""}">${hubConnected ? "Online" : "Sin conexión"}</span>
        </div>
        <div class="party-row">
          <input class="form-input" id="friendIdInput" style="flex:1" placeholder="ID de Playzi de tu amigo (ej. PZ-AB12-CD34)">
          <button class="btn btn-primary" type="button" data-party-action="send-friend-request" ${hubConnected ? "" : "disabled"}>Enviar solicitud</button>
        </div>
        ${!hubConnected ? `<div class="muted" style="font-size:.8rem">Los amigos funcionan online. ${hubConfigured ? "Reconectando con el servidor..." : "Configura la URL del servidor en Opciones avanzadas."}</div>` : ""}
        ${!hubConnected && hubConfigured && social.lastError ? `<div class="muted" style="font-size:.78rem;color:#fbbf24">${escapeHtml(social.lastError)}</div>` : ""}

        ${outgoingFriendReqs.length ? `
          <div class="party-list" style="margin-top:4px">
            <div class="muted" style="font-size:.78rem;font-weight:600">Solicitudes enviadas</div>
            ${outgoingFriendReqs.map((or) => `
              <div class="party-person">
                <div class="party-person-info">
                  <div class="party-person-name">
                    <span>${escapeHtml(or.toDisplayName || or.toUserId)}</span>
                    <span class="party-pill party-pill--warn">Pendiente</span>
                  </div>
                  <div class="party-person-meta">${escapeHtml(or.toUserId)}</div>
                </div>
                <button class="btn btn-ghost" type="button" data-social-friend-cancel="${escapeHtml(or.id)}">Cancelar</button>
              </div>
            `).join("")}
          </div>
        ` : ""}

        <div class="party-list">
          ${friends.length ? friends.map((f) => {
            const uidUpper = String(f.userId || "").toUpperCase();
            const hasRoom = Boolean(f.room && f.room.roomCode);
            const rCodeUpper = hasRoom ? String(f.room.roomCode || "").toUpperCase() : "";
            const myActive = Boolean(p.active);
            const inSameRoom = hasRoom && myActive && String(p.roomCode || "").toUpperCase() === rCodeUpper;
            const inMyRoom = myActive && (roomParticipantIds.has(uidUpper) || inSameRoom);
            const friendInOtherSession = hasRoom && !inMyRoom;
            const bothActiveSessions = myActive && friendInOtherSession;
            const canRequestJoin = !myActive && hasRoom && f.room.roomAccess !== "invite_only" && !inMyRoom;
            const reqSent = hasRoom && _socialSentJoinReqs.has(`${rCodeUpper}:${uidUpper}`);
            const canInvite = hubConnected && isHost && f.online && !inMyRoom;
            const invited = isHost && _socialSentInvites.has(`${String(p.roomCode || "").toUpperCase()}:${uidUpper}`);
            return `
            <div class="party-person">
              <span class="party-dot ${f.online ? "party-dot--on" : "party-dot--off"}" title="${f.online ? "En línea" : "Desconectado"}"></span>
              <div class="party-person-info">
                <div class="party-person-name">
                  <span>${escapeHtml(f.displayName)}</span>
                  ${inMyRoom ? `<span class="party-pill party-pill--ok">${isHost ? "En tu sala" : "En esta sala"}</span>` : ""}
                  ${hasRoom && !bothActiveSessions && !inMyRoom ? `<span class="party-pill party-pill--live">Sala ${escapeHtml(f.room.roomCode)} · ${f.room.participantsCount || 1}</span>` : ""}
                  ${f.googleAccountName ? `<span class="party-pill">Google: ${escapeHtml(f.googleAccountName)}</span>` : ""}
                </div>
                <div class="party-person-meta">
                  ${escapeHtml(f.userId)}${hasRoom && f.room.currentTitle ? ` · ${escapeHtml(f.room.currentTitle)}` : ""}
                </div>
              </div>
              <div class="party-row">
                ${bothActiveSessions
                  ? `<span class="party-session-status" title="Este amigo está en una sesión activa. Cierra tu sesión actual primero si quieres unirte.">En una sesión</span>`
                  : ""}
                ${canRequestJoin
                  ? (reqSent
                    ? `<button class="btn btn-ghost" type="button" disabled>Solicitud enviada</button>`
                    : `<button class="btn btn-primary" type="button" data-social-join-friend="${escapeHtml(f.userId)}" data-social-join-room="${escapeHtml(f.room.roomCode)}" data-social-join-access="${escapeHtml(f.room.roomAccess || "request")}">${f.room.roomAccess === "open" ? "Unirse" : "Pedir unirse"}</button>`)
                  : (!myActive && friendInOtherSession && f.room.roomAccess === "invite_only"
                    ? `<span class="party-session-status" title="Este amigo está en una sesión solo por invitación.">En una sesión</span>`
                    : "")}
                ${canInvite
                  ? `<button class="btn ${invited && !bothActiveSessions ? "btn-ghost" : "btn-primary"}" type="button" data-social-invite-friend="${escapeHtml(f.userId)}" ${bothActiveSessions ? `data-friend-in-session="1" data-friend-name="${escapeHtml(f.displayName)}"` : ""}>${invited && !bothActiveSessions ? "Reenviar" : "Invitar"}</button>`
                  : ""}
                <button class="btn btn-ghost" type="button" data-friend-toggle="${escapeHtml(f.userId)}">${f.defaultAllowQueue ? "Quitar cola" : "Permitir cola"}</button>
                <button class="btn btn-ghost" type="button" data-friend-remove="${escapeHtml(f.userId)}">Eliminar</button>
              </div>
            </div>
          `;
          }).join("") : `<div class="muted" style="font-size:.84rem">Aún no tienes amigos agregados. Pide el ID de Playzi de tu amigo y envíale una solicitud.</div>`}
        </div>
      </div>
    </div>
  `;
}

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

document.addEventListener("click", async (ev) => {
  const uiThemeBtn = ev.target.closest("[data-set-theme]");
  if (uiThemeBtn) {
    setTheme(uiThemeBtn.dataset.setTheme);
    return;
  }

  const uiActionBtn = ev.target.closest("[data-action]");
  if (uiActionBtn) {
    const act = uiActionBtn.dataset.action;
    if (act === "library-load-more") {
      _libraryLimit += 100;
      renderLibrary();
      return;
    }
    if (act === "history-load-more") {
      _historyLimit += 100;
      renderHistory();
      return;
    }
    if (act === "check-app-updates") {
      checkForAppUpdates();
      return;
    }
    if (act === "retry-web-player") {
      state.player._autoRecoverKey = "";
      loadWebPlayerItem(state.player.index, { forceRefresh: true });
      return;
    }
    if (act === "render-collections") {
      renderCollections();
      return;
    }
  }

  const copyBtn = ev.target.closest("[data-party-copy]");
  if (copyBtn) {
    const text = copyBtn.dataset.partyCopy || "";
    if (text) {
      try {
        await navigator.clipboard.writeText(text);
        toast("Copiado al portapapeles");
      } catch (_) {
        toast("No se pudo copiar automáticamente");
      }
    }
    return;
  }

  const accessBtn = ev.target.closest("[data-party-access]");
  if (accessBtn) {
    try {
      const snap = await api.post("/api/party/room-access", {
        roomAccess: accessBtn.dataset.partyAccess,
      });
      _onPartyStateUpdate(snap, { skipAutoLoad: true });
      toast("Acceso de sala actualizado");
    } catch (err) { toast(err.message); }
    return;
  }

  const policyBtn = ev.target.closest("[data-party-policy]");
  if (policyBtn) {
    const policy = policyBtn.dataset.partyPolicy;
    try {
      const snap = await api.post("/api/party/policy", {
        queuePolicy: policy,
        allowedQueueUserIds: state.party.allowedQueueUserIds || [],
      });
      _onPartyStateUpdate(snap, { skipAutoLoad: true });
      toast("Permisos de cola actualizados");
    } catch (err) { toast(err.message); }
    return;
  }

  const acceptInviteBtn = ev.target.closest("[data-social-accept-invite]");
  if (acceptInviteBtn) {
    const inviteId = acceptInviteBtn.dataset.socialAcceptInvite;
    const inviteUrl = acceptInviteBtn.dataset.socialInviteUrl || "";
    const roomCode = acceptInviteBtn.dataset.socialInviteRoom || "";
    try {
      const socialSnap = await api.post("/api/social/room/invite/dismiss", { inviteId });
      _onSocialStateUpdate(socialSnap);
      toast(`Conectando a sala ${roomCode}...`);
      const snap = await api.post("/api/party/join", { invite: inviteUrl, roomCode: roomCode || null });
      _onPartyStateUpdate(snap);
    } catch (err) { toast(err.message); }
    return;
  }

  const dismissInviteBtn = ev.target.closest("[data-social-dismiss-invite]");
  if (dismissInviteBtn) {
    try {
      const socialSnap = await api.post("/api/social/room/invite/dismiss", {
        inviteId: dismissInviteBtn.dataset.socialDismissInvite,
      });
      _onSocialStateUpdate(socialSnap);
    } catch (err) { toast(err.message); }
    return;
  }

  const friendRespondBtn = ev.target.closest("[data-social-friend-respond]");
  if (friendRespondBtn) {
    try {
      const socialSnap = await api.post("/api/social/friends/respond", {
        requestId: friendRespondBtn.dataset.socialFriendRespond,
        accept: friendRespondBtn.dataset.accept === "1",
      });
      _onSocialStateUpdate(socialSnap);
    } catch (err) { toast(err.message); }
    return;
  }

  const friendCancelBtn = ev.target.closest("[data-social-friend-cancel]");
  if (friendCancelBtn) {
    try {
      const socialSnap = await api.post("/api/social/friends/cancel", {
        requestId: friendCancelBtn.dataset.socialFriendCancel,
      });
      _onSocialStateUpdate(socialSnap);
    } catch (err) { toast(err.message); }
    return;
  }

  const joinRespondBtn = ev.target.closest("[data-social-join-respond]");
  if (joinRespondBtn) {
    try {
      const socialSnap = await api.post("/api/social/room/join-respond", {
        requestId: joinRespondBtn.dataset.socialJoinRespond,
        accept: joinRespondBtn.dataset.accept === "1",
      });
      _onSocialStateUpdate(socialSnap);
    } catch (err) { toast(err.message); }
    return;
  }

  const discordJoinBtn = ev.target.closest("[data-discord-join-respond]");
  if (discordJoinBtn) {
    if (discordJoinBtn.disabled) return;
    discordJoinBtn.disabled = true;
    try {
      const accept = discordJoinBtn.dataset.accept === "1";
      const discordSnap = await api.post("/api/discord/join-respond", {
        userId: discordJoinBtn.dataset.discordJoinRespond,
        accept,
      });
      _onDiscordStateUpdate(discordSnap);
      toast(accept ? "Invitación enviada por Discord." : "Solicitud de Discord rechazada.");
    } catch (err) {
      toast(err.message);
      _refreshDiscordStatus().catch(() => {});
    } finally {
      discordJoinBtn.disabled = false;
    }
    return;
  }

  const discordReconnectBtn = ev.target.closest("[data-discord-reconnect]");
  if (discordReconnectBtn) {
    try {
      const discordSnap = await api.post("/api/discord/reconnect", {});
      _onDiscordStateUpdate(discordSnap);
      toast("Intentando reconectar con Discord...");
    } catch (err) { toast(err.message); }
    return;
  }

  const joinFriendBtn = ev.target.closest("[data-social-join-friend]");
  if (joinFriendBtn) {
    const uid = joinFriendBtn.dataset.socialJoinFriend || "";
    const roomCode = joinFriendBtn.dataset.socialJoinRoom || "";
    const access = joinFriendBtn.dataset.socialJoinAccess || "request";
    const reqKey = `${roomCode.toUpperCase()}:${uid.toUpperCase()}`;
    if (access !== "open") {
      _socialSentJoinReqs.add(reqKey);
      renderParty();
    }
    try {
      await api.post("/api/social/room/join-request", {
        userId: uid,
        roomCode,
      });
      toast(access === "open" ? `Uniéndote a la sala ${roomCode}...` : `Solicitud enviada para la sala ${roomCode}`);
    } catch (err) {
      _socialSentJoinReqs.delete(reqKey);
      renderParty();
      toast(err.message);
    }
    return;
  }

  const inviteFriendBtn = ev.target.closest("[data-social-invite-friend]");
  if (inviteFriendBtn) {
    const uid = inviteFriendBtn.dataset.socialInviteFriend || "";
    const roomCode = state.party?.roomCode || "";
    const targetFriend = (state.social?.friends || []).find(
      (x) => String(x.userId || "").toUpperCase() === uid.toUpperCase()
    );
    const targetRoomCode = String(targetFriend?.room?.roomCode || "").toUpperCase();
    const inOtherSession =
      inviteFriendBtn.dataset.friendInSession === "1" ||
      (Boolean(targetRoomCode) && targetRoomCode !== String(roomCode || "").toUpperCase());
    if (inOtherSession) {
      const friendName = inviteFriendBtn.dataset.friendName || targetFriend?.displayName || "Este amigo";
      toast(`${friendName} está en una sesión activa`);
      return;
    }
    const invKey = `${roomCode.toUpperCase()}:${uid.toUpperCase()}`;
    _socialSentInvites.add(invKey);
    renderParty();
    try {
      await api.post("/api/social/room/invite", {
        userId: uid,
      });
      toast("Invitación enviada");
    } catch (err) {
      _socialSentInvites.delete(invKey);
      renderParty();
      toast(err.message);
    }
    return;
  }

  const saveFriendBtn = ev.target.closest("[data-party-save-friend]");
  if (saveFriendBtn) {
    try {
      if (state.social?.connected) {
        const snap = await api.post("/api/social/friends/request", {
          userId: saveFriendBtn.dataset.partySaveFriend,
        });
        _onSocialStateUpdate(snap);
      } else {
        const resp = await api.post("/api/friends", {
          userId: saveFriendBtn.dataset.partySaveFriend,
          displayName: saveFriendBtn.dataset.partySaveName || "",
          googleAccountName: saveFriendBtn.dataset.partySaveGoogle || "",
          defaultAllowQueue: true,
        });
        state.friends = resp.items || [];
        renderParty();
        toast("Amigo guardado");
      }
    } catch (err) { toast(err.message); }
    return;
  }

  const kickBtn = ev.target.closest("[data-party-kick]");
  if (kickBtn) {
    try {
      const snap = await api.post("/api/party/kick", { userId: kickBtn.dataset.partyKick });
      _onPartyStateUpdate(snap, { skipAutoLoad: true });
      toast("Participante removido");
    } catch (err) { toast(err.message); }
    return;
  }

  const friendToggle = ev.target.closest("[data-friend-toggle]");
  if (friendToggle) {
    const uid = friendToggle.dataset.friendToggle;
    const list = (state.social?.friends?.length ? state.social.friends : state.friends) || [];
    const f = list.find((x) => x.userId === uid);
    if (!f) return;
    try {
      const resp = await api.post("/api/friends", {
        userId: f.userId,
        displayName: f.displayName,
        googleAccountName: f.googleAccountName || "",
        defaultAllowQueue: !f.defaultAllowQueue,
      });
      state.friends = resp.items || [];
      await _refreshSocialStatus();
      renderParty();
    } catch (err) { toast(err.message); }
    return;
  }

  const friendRemove = ev.target.closest("[data-friend-remove]");
  if (friendRemove) {
    try {
      const uid = friendRemove.dataset.friendRemove;
      if (state.social?.connected) {
        const snap = await api.post("/api/social/friends/remove", { userId: uid });
        _onSocialStateUpdate(snap);
      } else {
        const resp = await api.delete(`/api/friends/${encodeURIComponent(uid)}`);
        state.friends = resp.items || [];
        renderParty();
        toast("Amigo eliminado");
      }
    } catch (err) { toast(err.message); }
    return;
  }

  const seekBtn = ev.target.closest("[data-seek-sec]");
  if (seekBtn) {
    if (_partyIsGuest()) {
      toast("Solo el host puede cambiar la posición en Watch Party.");
      return;
    }
    const sec = Number(seekBtn.dataset.seekSec);
    if (Number.isFinite(sec) && sec >= 0) {
      if (state.player.vjs && !state.player.vjs.isDisposed()) {
        state.player.vjs.currentTime(sec);
        state.player.vjs.play().catch(() => {});
        const stage = document.querySelector(".watch-video-stage");
        if (stage) stage.scrollIntoView({ behavior: "smooth", block: "nearest" });
      }
    }
    return;
  }

  const watchAct = ev.target.closest("[data-watch-action]");
  if (watchAct) {
    const act = watchAct.dataset.watchAction;
    if (act === "toggle-desc") {
      state.player.descExpanded = !state.player.descExpanded;
      _renderWatchDescription();
      return;
    }
    if (act === "load-more-comments" && state.player.commentsNext) {
      _loadVideoComments(state.player.commentsNext, state.player._loadingId, { reset: false });
      return;
    }
  }

  const sortBtn = ev.target.closest("[data-comment-sort]");
  if (sortBtn) {
    if (state.player.commentsLoading) return;
    const idx = Number(sortBtn.dataset.commentSort);
    const opts = state.player.details?.commentsSortOptions || [];
    if (Number.isFinite(idx) && opts[idx]?.continuation) {
      state.player.commentsSortIndex = idx;
      _loadVideoComments(opts[idx].continuation, state.player._loadingId, { reset: true });
    }
    return;
  }

  const repToggle = ev.target.closest("[data-comment-replies]");
  if (repToggle) {
    _toggleCommentReplies(repToggle.dataset.commentReplies);
    return;
  }

  const repMore = ev.target.closest("[data-comment-replies-more]");
  if (repMore) {
    _loadMoreCommentReplies(repMore.dataset.commentRepliesMore);
    return;
  }

  if (ev.target.closest("#overlayExternalBtn")) {
    $("#playerExternal")?.click();
    return;
  }

  const actionBtn = ev.target.closest("[data-party-action]");
  if (!actionBtn) {
    if (_partyUsersCardOpen && !ev.target.closest("#watch-party-bar")) {
      _partyUsersCardOpen = false;
      _updateWatchPartyBar();
    }
    const openChapPop = document.querySelector(".vjs-chapters-popover");
    if (openChapPop && !ev.target.closest(".vjs-chapters-popover") && !ev.target.closest(".vjs-chapter-display-btn")) {
      openChapPop.remove();
    }
    return;
  }
  const action = actionBtn.dataset.partyAction;

  if (action === "toggle-users-card") {
    _partyUsersCardOpen = !_partyUsersCardOpen;
    _updateWatchPartyBar();
    return;
  }
  if (action === "close-users-card") {
    _partyUsersCardOpen = false;
    _updateWatchPartyBar();
    return;
  }
  if (action === "open-view") { _partyUsersCardOpen = false; setView("party"); return; }
  if (action === "go-watch") { setView("watch"); return; }
  if (action === "resync") {
    _partyLastSyncedUrl = "";
    _partyLastAppliedVersion = -1;
    _partyGuestControlHoldUntil = 0;
    _onPartyStateUpdate(state.party);
    toast("Sincronizando con el host...");
    return;
  }
  if (action === "save-profile") {
    const name = ($("#partyDisplayName")?.value || "").trim();
    try {
      state.userProfile = await api.post("/api/profile", { displayName: name });
      renderParty();
      toast("Perfil actualizado");
    } catch (err) { toast(err.message); }
    return;
  }
  if (action === "send-friend-request") {
    const userId = ($("#friendIdInput")?.value || "").trim();
    try {
      const snap = await api.post("/api/social/friends/request", { userId });
      _onSocialStateUpdate(snap);
      const inp = $("#friendIdInput");
      if (inp) inp.value = "";
    } catch (err) { toast(err.message); }
    return;
  }
  if (action === "add-friend") {
    const userId = ($("#friendIdInput")?.value || "").trim();
    const displayName = ($("#friendNameInput")?.value || "").trim();
    const defaultAllowQueue = Boolean($("#friendDefaultQueue")?.checked);
    try {
      const resp = await api.post("/api/friends", { userId, displayName, defaultAllowQueue });
      state.friends = resp.items || [];
      renderParty();
      toast("Amigo agregado localmente");
    } catch (err) { toast(err.message); }
    return;
  }
  if (action === "start-host") {
    const queuePolicy = $("#partyHostPolicy")?.value || "all";
    const roomAccess = $("#partyRoomAccess")?.value || "request";
    const media = _getCurrentMediaState();
    const initialQueue = (state.player.queue || []).map((q) => ({
      url: q.url,
      title: q.title || q.url,
      thumbnail: q.thumbnail || "",
      channel: q.channel || "",
      durationText: q.durationText || "",
      sourceContext: state.player.sourceContext || "search",
    }));
    try {
      const snap = await api.post("/api/party/host", {
        queuePolicy,
        roomAccess,
        useRelay: true,
        initialQueue,
        initialIndex: state.player.index || 0,
        initialPositionSecs: media.positionSecs || 0,
        initialIsPlaying: media.isPlaying || false,
      });
      _onPartyStateUpdate(snap, { skipAutoLoad: true });
      toast(`Sala creada · ${snap.roomCode}`);
    } catch (err) { toast(err.message); }
    return;
  }
  if (action === "join-session") {
    const invite = ($("#partyJoinInvite")?.value || "").trim();
    const roomCode = ($("#partyJoinRoom")?.value || "").trim();
    try {
      toast("Conectando a la sesión...");
      const snap = await api.post("/api/party/join", { invite, roomCode: roomCode || null });
      _onPartyStateUpdate(snap);
    } catch (err) { toast(err.message); }
    return;
  }
  if (action === "leave") {
    try {
      const snap = await api.post("/api/party/leave", {});
      _onPartyStateUpdate(snap, { skipAutoLoad: true });
      toast("Sesión finalizada");
    } catch (err) { toast(err.message); }
    return;
  }
});

document.addEventListener("change", async (ev) => {
  const permChk = ev.target.closest("[data-party-perm-user]");
  if (permChk) {
    if (!state.party?.active || state.party.role !== "host") return;
    const userId = permChk.dataset.partyPermUser;
    const permKey = permChk.dataset.partyPermKey;
    if (!userId || !permKey) return;
    try {
      const snap = await api.post("/api/party/permissions", {
        userId,
        [permKey]: Boolean(permChk.checked),
      });
      _onPartyStateUpdate(snap, { skipAutoLoad: true });
    } catch (err) {
      permChk.checked = !permChk.checked;
      toast(err.message);
    }
    return;
  }

  const allowChk = ev.target.closest("[data-party-allow-uid]");
  if (!allowChk || !state.party?.active || state.party.role !== "host") return;
  const uid = allowChk.dataset.partyAllowUid;
  const set = new Set(state.party.allowedQueueUserIds || []);
  if (allowChk.checked) set.add(uid);
  else set.delete(uid);
  try {
    const snap = await api.post("/api/party/policy", {
      queuePolicy: "selected",
      allowedQueueUserIds: Array.from(set),
    });
    _onPartyStateUpdate(snap, { skipAutoLoad: true });
  } catch (err) { toast(err.message); }
});

async function main() {
  applySidebarState();
  bindEvents();
  await bindTauriEvents();
  if (IS_TAURI) {
    refreshNativePlayerStatus().catch(() => {});
    _refreshPartyStatus().catch(() => {});
    _refreshSocialStatus().catch(() => {});
    _refreshDiscordStatus().catch(() => {});
    api.get("/api/update/status").then((st) => {
      state.updateStatus = st;
      if (state.view === "config") renderConfig();
    }).catch(() => {});
  }
  await loadAll();
  scheduleNextPoll();
}

main();
