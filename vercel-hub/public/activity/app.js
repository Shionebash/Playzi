const el = {
  videoPlayer: document.getElementById("video-player"),
  emptyStage: document.getElementById("empty-stage"),
  emptyTitle: document.getElementById("empty-title"),
  emptySub: document.getElementById("empty-sub"),
  emptyDiag: document.getElementById("empty-diag"),
  visualStage: document.getElementById("visual-stage"),
  stageArt: document.getElementById("stage-art"),
  stageEq: document.getElementById("stage-eq"),
  stageTitle: document.getElementById("stage-title"),
  stageSub: document.getElementById("stage-sub"),
  floatingControls: document.getElementById("floating-controls"),
  qualityNotice: document.getElementById("quality-notice"),
  btnSyncMinus: document.getElementById("btn-sync-minus"),
  btnSyncReset: document.getElementById("btn-sync-reset"),
  btnSyncPlus: document.getElementById("btn-sync-plus"),
  btnMute: document.getElementById("btn-mute-video"),
  progressBar: document.getElementById("progress-bar"),
  progressFill: document.getElementById("progress-fill"),
};

const ACTIVITY_VERSION = "v1.4.19";
const DIRECT_POLL_INTERVAL_MS = 800;
const FALLBACK_POLL_INTERVAL_MS = 1200;
const SYNC_LOOP_INTERVAL_MS = 200;
const DEFAULT_VOICE_LATENCY_MS = 180;
const HARD_SEEK_THRESHOLD_SECS = 0.75;
const MICRO_SYNC_DEADBAND_SECS = 0.06;
const HARD_SEEK_COOLDOWN_MS = 1200;
const OFFSET_STORAGE_KEY = "playzi_av_offset_ms";
const OFFSET_STEP_MS = 50;
const OFFSET_LIMIT_MS = 1500;
const SNOWFLAKE_RE = /^\d{1,30}$/;

function parseSnowflake(val) {
  const s = String(val || "").trim();
  return SNOWFLAKE_RE.test(s) ? s : "";
}

function readInitialParams() {
  const merged = new URLSearchParams(window.location.search);
  if (window.location.hash && window.location.hash.includes("=")) {
    const hashStr = window.location.hash.replace(/^#\/?\??/, "");
    const hashParams = new URLSearchParams(hashStr);
    for (const [k, v] of hashParams.entries()) {
      if (!merged.has(k)) merged.set(k, v);
    }
  }
  return merged;
}

const params = readInitialParams();
const platform = (params.get("platform") || "web").trim();
let channelId = parseSnowflake(params.get("channel_id") || params.get("channelId"));
let guildId = parseSnowflake(params.get("guild_id") || params.get("guildId"));
const frameId = (params.get("frame_id") || "").trim();

let apiPrefix = "";
let directRoomPrefix = null;
let directRoomFailedAt = 0;
let workingVideoPrefix = null;
let videoCandidatePrefixes = [];
let videoCandidateIndex = 0;
let lastPollDiag = "conectandoÃ¢â‚¬Â¦";
let roomState = null;
let anchorPosSecs = 0;
let anchorPerfMs = 0;
let anchorTrackId = null;
let lastHardSeekAt = 0;
let pollTimer = null;
let pollInFlight = false;
let videoReady = false;
let videoFailed = false;
let currentVideoId = null;
let currentVideoQuality = "720p";
let lastShownQualityNoticeKey = "";
let qualityNoticeTimer = null;
let videoMuted = true;
let userOffsetMs = loadStoredOffsetMs();

function loadStoredOffsetMs() {
  try {
    const raw = Number(window.localStorage.getItem(OFFSET_STORAGE_KEY));
    if (Number.isFinite(raw)) {
      return Math.max(-OFFSET_LIMIT_MS, Math.min(OFFSET_LIMIT_MS, Math.round(raw)));
    }
  } catch (_) {}
  return 0;
}

function saveStoredOffsetMs(val) {
  try {
    window.localStorage.setItem(OFFSET_STORAGE_KEY, String(val));
  } catch (_) {}
}

function updateSyncOffsetUI() {
  if (!el.btnSyncReset) return;
  const sign = userOffsetMs > 0 ? "+" : "";
  el.btnSyncReset.textContent = `Sync ${sign}${userOffsetMs}ms`;
  el.btnSyncReset.classList.toggle("is-adjusted", userOffsetMs !== 0);
}

function shortId(id) {
  return id ? `Ã¢â‚¬Â¦${id.slice(-4)}` : "Ã¢â‚¬â€";
}

function updateDiagUI() {
  if (!el.emptyDiag) return;
  el.emptyDiag.textContent = `${ACTIVITY_VERSION} Ã‚Â· ${platform} Ã‚Â· ch:${shortId(channelId)} Ã‚Â· g:${shortId(guildId)} Ã‚Â· ${lastPollDiag}`;
}

async function fetchApi(path) {
  const prefixes = apiPrefix ? [apiPrefix, apiPrefix === "/.proxy" ? "" : "/.proxy"] : ["", "/.proxy"];
  let lastErr = null;
  let lastResp = null;
  for (const prefix of prefixes) {
    try {
      const resp = await fetch(`${prefix}${path}`, { cache: "no-store" });
      if (resp.ok || resp.status !== 404) {
        if (resp.ok) apiPrefix = prefix;
        return resp;
      }
      lastResp = resp;
    } catch (err) {
      lastErr = err;
    }
  }
  if (lastResp) return lastResp;
  throw lastErr || new Error("fetch failed");
}

function updateClockAnchor(room, t0, t1, snapshotAgeMs) {
  const cur = room?.active ? room.current : null;
  if (!cur) {
    anchorPosSecs = 0;
    anchorPerfMs = 0;
    anchorTrackId = null;
    return;
  }

  const trackKey = cur.videoId || cur.url || cur.title || "";
  const rawPos = Math.max(0, Number(room.positionSecs) || 0);
  const paused = Boolean(room.paused);
  const buffering = Boolean(room.buffering);

  if (paused || buffering) {
    anchorPosSecs = rawPos;
    anchorPerfMs = t1;
    anchorTrackId = trackKey;
    return;
  }

  // Compensate for half network RTT + Vercel KV snapshot age (0 for direct /media/api/room)
  const rttMs = Math.max(0, Math.min(2000, t1 - t0));
  const ageMs = Math.max(0, Math.min(10000, Number(snapshotAgeMs) || 0));
  const impliedPosAtNow = rawPos + (ageMs + rttMs * 0.5) / 1000;

  const sameTrack = anchorTrackId === trackKey && anchorPerfMs > 0;
  const currentProjected = sameTrack
    ? anchorPosSecs + (t1 - anchorPerfMs) / 1000
    : impliedPosAtNow;

  // Snap immediately on track change or large discontinuity (e.g. /seek or SponsorBlock skip);
  // otherwise smooth out minor network jitter with an EMA filter.
  if (!sameTrack || Math.abs(impliedPosAtNow - currentProjected) > 0.65) {
    anchorPosSecs = impliedPosAtNow;
  } else {
    anchorPosSecs = currentProjected * 0.65 + impliedPosAtNow * 0.35;
  }
  anchorPerfMs = t1;
  anchorTrackId = trackKey;
}

function estimatedPosition() {
  if (!roomState || !roomState.current) return 0;
  let pos = anchorPosSecs;
  if (!roomState.paused && !roomState.buffering && anchorPerfMs > 0) {
    pos += (performance.now() - anchorPerfMs) / 1000;
  }
  // Subtract Discord Voice jitter-buffer latency so video aligns with heard VC audio,
  // then apply optional user fine-tune offset.
  const latencyAdjSecs = (userOffsetMs - DEFAULT_VOICE_LATENCY_MS) / 1000;
  const adjusted = Math.max(0, pos + latencyAdjSecs);
  const total = Number(roomState.current.durationSecs) || 0;
  return total > 0 ? Math.min(total, adjusted) : adjusted;
}

function syncVideoPlayback(forceSeek = false) {
  const video = el.videoPlayer;
  if (!video || !roomState?.active || !roomState.current || !videoReady || videoFailed) return;

  video.muted = videoMuted;
  const targetPos = estimatedPosition();
  const shouldHold = Boolean(roomState.paused || roomState.buffering);

  if (shouldHold) {
    if (!video.paused) video.pause();
    if (video.playbackRate !== 1.0) video.playbackRate = 1.0;
    if (!video.seeking && video.readyState >= 1 && Math.abs(video.currentTime - targetPos) > 0.2) {
      try { video.currentTime = targetPos; } catch (_) {}
    }
    return;
  }

  if (video.paused && video.readyState >= 2) {
    video.play().catch(() => {});
  }

  if (video.seeking || video.readyState < 1) return;

  const drift = targetPos - video.currentTime;
  const absDrift = Math.abs(drift);
  const now = performance.now();

  if (absDrift > HARD_SEEK_THRESHOLD_SECS && (forceSeek || now - lastHardSeekAt > HARD_SEEK_COOLDOWN_MS)) {
    video.playbackRate = 1.0;
    try {
      video.currentTime = targetPos;
      lastHardSeekAt = now;
    } catch (_) {}
    return;
  }

  if (absDrift > MICRO_SYNC_DEADBAND_SECS) {
    const rate = Math.max(0.9, Math.min(1.1, 1.0 + drift * 0.45));
    if (Math.abs(video.playbackRate - rate) > 0.005) {
      video.playbackRate = rate;
    }
  } else if (video.playbackRate !== 1.0) {
    video.playbackRate = 1.0;
  }
}

function thumbUrl(videoId) {
  if (!videoId || !/^[A-Za-z0-9_-]{11}$/.test(videoId)) return "";
  return `${apiPrefix}/api/activity-thumb?v=${encodeURIComponent(videoId)}&q=hq`;
}

function getVideoPrefixes() {
  const base = ["/media", "/.proxy/media", apiPrefix, apiPrefix === "/.proxy" ? "" : "/.proxy"];
  const ordered = workingVideoPrefix !== null ? [workingVideoPrefix, ...base] : base;
  return [...new Set(ordered)];
}

function buildVideoUrl(prefix, videoId, quality) {
  const q = encodeURIComponent(quality || currentVideoQuality || "720p");
  return `${prefix}/api/activity-video?v=${encodeURIComponent(videoId)}&q=${q}`;
}

function updateQualityNoticeUI(videoId, notice) {
  if (!el.qualityNotice) return;
  const text = String(notice || "").trim();
  if (!videoId || !text) {
    if (qualityNoticeTimer) {
      clearTimeout(qualityNoticeTimer);
      qualityNoticeTimer = null;
    }
    el.qualityNotice.classList.add("hidden");
    el.qualityNotice.textContent = "";
    lastShownQualityNoticeKey = "";
    return;
  }
  const key = `${videoId}:${text}`;
  if (key === lastShownQualityNoticeKey) return;
  lastShownQualityNoticeKey = key;
  el.qualityNotice.textContent = `Ã¢Å¡Â Ã¯Â¸Â ${text}`;
  el.qualityNotice.classList.remove("hidden");
  if (qualityNoticeTimer) clearTimeout(qualityNoticeTimer);
  qualityNoticeTimer = setTimeout(() => {
    el.qualityNotice?.classList.add("hidden");
    qualityNoticeTimer = null;
  }, 9000);
}

function loadVideoCandidate(videoId, idx) {
  const video = el.videoPlayer;
  if (!video) return;
  videoCandidateIndex = idx;
  if (idx >= videoCandidatePrefixes.length) {
    videoReady = false;
    videoFailed = true;
    syncStage();
    return;
  }
  const prefix = videoCandidatePrefixes[idx];
  videoReady = false;
  videoFailed = false;
  video.muted = videoMuted;
  video.src = buildVideoUrl(prefix, videoId, currentVideoQuality);
  video.load();
}

function stopVideoPlayer() {
  const video = el.videoPlayer;
  currentVideoId = null;
  currentVideoQuality = "720p";
  videoReady = false;
  videoFailed = false;
  updateQualityNoticeUI(null, null);
  if (!video) return;
  try {
    video.pause();
    video.removeAttribute("src");
    video.load();
  } catch (_) {}
  video.classList.add("hidden");
}

if (el.videoPlayer) {
  el.videoPlayer.addEventListener("loadedmetadata", () => {
    if (!roomState?.active || !roomState.current) return;
    const target = estimatedPosition();
    if (Number.isFinite(target) && target > 0.15) {
      try {
        el.videoPlayer.currentTime = target;
        lastHardSeekAt = performance.now();
      } catch (_) {}
    }
    if (!roomState.paused && !roomState.buffering) {
      el.videoPlayer.play().catch(() => {});
    }
  });

  const markReady = () => {
    if (!currentVideoId) return;
    const wasReady = videoReady;
    videoReady = true;
    videoFailed = false;
    if (videoCandidateIndex < videoCandidatePrefixes.length) {
      workingVideoPrefix = videoCandidatePrefixes[videoCandidateIndex];
    }
    if (!wasReady) {
      syncStage();
    }
    syncVideoPlayback(!wasReady);
  };

  el.videoPlayer.addEventListener("loadeddata", markReady);
  el.videoPlayer.addEventListener("canplay", markReady);
  el.videoPlayer.addEventListener("playing", () => {
    markReady();
    syncVideoPlayback(false);
  });
  el.videoPlayer.addEventListener("seeked", () => syncVideoPlayback(false));

  el.videoPlayer.addEventListener("error", () => {
    if (!currentVideoId) return;
    loadVideoCandidate(currentVideoId, videoCandidateIndex + 1);
  });
}

function updateProgressUI() {
  const cur = roomState?.active ? roomState.current : null;
  if (!cur) {
    el.progressFill.style.width = "0%";
    el.progressBar.setAttribute("aria-valuenow", "0");
    return;
  }
  const pos = estimatedPosition();
  const total = Number(cur.durationSecs) || 0;
  const pct = total > 0 ? Math.min(100, Math.max(0, (pos / total) * 100)) : 100;
  el.progressFill.style.width = `${pct.toFixed(1)}%`;
  el.progressBar.setAttribute("aria-valuenow", String(Math.round(pct)));
}

function syncStage() {
  const active = Boolean(roomState?.active);
  const cur = active ? roomState.current : null;

  if (!cur) {
    el.emptyStage.classList.remove("hidden");
    el.visualStage.classList.add("hidden");
    el.floatingControls?.classList.add("hidden");
    if (!channelId && !guildId) {
      el.emptyTitle.textContent = "Abre desde un canal de voz";
      el.emptySub.innerHTML = "Lanza <code>/activity</code> en Discord para conectar el reproductor.";
    } else if (active) {
      el.emptyTitle.textContent = "Sala lista";
      el.emptySub.innerHTML = "Usa <code>/play</code> en Discord para reproducir mÃƒÂºsica o videos.";
    } else {
      el.emptyTitle.textContent = "Sin sesiÃƒÂ³n activa";
      el.emptySub.innerHTML = "Usa <code>/play</code> en Discord para reproducir en este canal de voz.";
    }
    if (currentVideoId) {
      stopVideoPlayer();
    }
    updateDiagUI();
    updateProgressUI();
    return;
  }

  el.emptyStage.classList.add("hidden");
  const showFallback = !videoReady || videoFailed || !cur.videoId;
  el.visualStage.classList.toggle("hidden", !showFallback);
  if (el.videoPlayer) {
    el.videoPlayer.classList.toggle("hidden", showFallback);
  }
  el.floatingControls?.classList.toggle("hidden", showFallback);

  el.stageEq.classList.toggle("is-paused", Boolean(roomState.paused));
  el.stageTitle.textContent = cur.title || "";
  el.stageSub.textContent = [cur.channel, cur.requestedByName ? `Pedido por ${cur.requestedByName}` : ""]
    .filter(Boolean)
    .join(" Ã¢â‚¬Â¢ ");

  const artUrl = thumbUrl(cur.videoId);
  if (artUrl) {
    if (el.stageArt.dataset.src !== artUrl) {
      el.stageArt.dataset.src = artUrl;
      el.stageArt.src = artUrl;
      el.stageArt.classList.remove("hidden");
      el.stageArt.onerror = () => el.stageArt.classList.add("hidden");
    }
  } else {
    el.stageArt.classList.add("hidden");
  }

  updateProgressUI();
  updateQualityNoticeUI(cur.videoId, roomState.videoQualityNotice);

  const video = el.videoPlayer;
  if (!video || !cur.videoId) return;

  const targetQuality = String(roomState.videoQuality || "720p");
  if (currentVideoId !== cur.videoId || currentVideoQuality !== targetQuality) {
    currentVideoId = cur.videoId;
    currentVideoQuality = targetQuality;
    videoCandidatePrefixes = getVideoPrefixes();
    loadVideoCandidate(cur.videoId, 0);
    return;
  }

  if (!videoReady || videoFailed) return;

  syncVideoPlayback(false);
}

async function fetchDirectBotRoom(qsString) {
  const now = performance.now();
  if (directRoomPrefix === null && directRoomFailedAt > 0 && now - directRoomFailedAt < 15000) {
    return null;
  }

  const candidates = directRoomPrefix
    ? [directRoomPrefix]
    : [...new Set([workingVideoPrefix, "/media", "/.proxy/media"].filter(Boolean))];

  for (const prefix of candidates) {
    const t0 = performance.now();
    try {
      const resp = await fetch(`${prefix}/api/room?${qsString}`, { cache: "no-store" });
      if (!resp.ok) continue;
      const room = await resp.json();
      const t1 = performance.now();
      if (room && typeof room === "object" && "active" in room) {
        directRoomPrefix = prefix;
        return { room, t0, t1 };
      }
    } catch (_) {}
  }

  directRoomPrefix = null;
  directRoomFailedAt = now;
  return null;
}

async function pollActivityState() {
  if ((!channelId && !guildId) || pollInFlight) return;
  pollInFlight = true;
  try {
    const qs = new URLSearchParams();
    if (channelId) qs.set("channelId", channelId);
    if (guildId) qs.set("guildId", guildId);
    const qsString = qs.toString();

    // Prefer direct bot /media/api/room endpoint for sub-50ms live TrackHandle sync
    const direct = await fetchDirectBotRoom(qsString);
    if (direct) {
      roomState = direct.room;
      updateClockAnchor(direct.room, direct.t0, direct.t1, 0);
      lastPollDiag = direct.room.active
        ? (direct.room.current ? "activo Ã‚Â· sync directo" : "sala lista Ã‚Â· directo")
        : "sin sala Ã‚Â· directo";
      syncStage();
      return;
    }

    const t0 = performance.now();
    const resp = await fetchApi(`/api/activity?${qsString}`);
    if (!resp.ok) {
      lastPollDiag = `HTTP ${resp.status}`;
      updateDiagUI();
      return;
    }
    const data = await resp.json();
    const t1 = performance.now();
    if (data?.ok) {
      roomState = data.room;
      updateClockAnchor(data.room, t0, t1, data.snapshotAgeMs || 0);
      lastPollDiag = data.botOnline
        ? (data.room?.current ? "activo" : "sala lista")
        : "bot offline / sin sala";
      syncStage();
    } else {
      lastPollDiag = data?.error ? `err: ${String(data.error).slice(0, 40)}` : "respuesta invÃƒÂ¡lida";
      updateDiagUI();
    }
  } catch (err) {
    lastPollDiag = `red: ${String(err?.message || err || "error").slice(0, 40)}`;
    updateDiagUI();
  } finally {
    pollInFlight = false;
  }
}

function startPolling() {
  if (pollTimer) clearTimeout(pollTimer);
  if (!channelId && !guildId) {
    lastPollDiag = "sin channel_id/guild_id";
    syncStage();
    return;
  }
  updateDiagUI();
  const tick = async () => {
    await pollActivityState();
    const interval = directRoomPrefix ? DIRECT_POLL_INTERVAL_MS : FALLBACK_POLL_INTERVAL_MS;
    pollTimer = setTimeout(tick, interval);
  };
  tick();
}

async function initDiscordHandshake() {
  if (window.parent === window) return;

  window.addEventListener("message", (event) => {
    const raw = event.data;
    if (!Array.isArray(raw) || raw.length < 2) return;
    const [opcode, payload] = raw;
    if (opcode !== 1 || !payload || typeof payload !== "object") return;

    if (payload.evt === "READY") {
      try {
        window.parent.postMessage(
          [
            1,
            {
              cmd: "SUBSCRIBE",
              evt: "ACTIVITY_LAYOUT_MODE_UPDATE",
              nonce: "playzi-layout-sub",
              args: {},
            },
          ],
          "*"
        );
        if (channelId && !guildId) {
          window.parent.postMessage(
            [
              1,
              {
                cmd: "GET_CHANNEL",
                nonce: "playzi-get-channel",
                args: { channel_id: channelId },
              },
            ],
            "*"
          );
        }
      } catch (_) {}
    }

    if (payload.cmd === "GET_CHANNEL" && payload.data) {
      const nextChannel = parseSnowflake(payload.data.id);
      const nextGuild = parseSnowflake(payload.data.guild_id);
      let changed = false;
      if (!channelId && nextChannel) {
        channelId = nextChannel;
        changed = true;
      }
      if (!guildId && nextGuild) {
        guildId = nextGuild;
        changed = true;
      }
      if (changed) startPolling();
    }

    if (payload.evt === "ACTIVITY_LAYOUT_MODE_UPDATE" && payload.data) {
      const isPip = Number(payload.data.layout_mode) === 1;
      document.body.classList.toggle("is-pip", isPip);
    }
  });

  try {
    const cfgResp = await fetchApi("/api/activity-config");
    if (!cfgResp.ok) return;
    const cfg = await cfgResp.json();
    if (!cfg?.clientId) return;

    window.parent.postMessage(
      [
        0,
        {
          v: 1,
          encoding: "json",
          client_id: String(cfg.clientId),
          frame_id: frameId || undefined,
        },
      ],
      "*"
    );
  } catch (_) {}
}

function adjustSyncOffset(deltaMs) {
  userOffsetMs = Math.max(-OFFSET_LIMIT_MS, Math.min(OFFSET_LIMIT_MS, userOffsetMs + deltaMs));
  saveStoredOffsetMs(userOffsetMs);
  updateSyncOffsetUI();
  syncVideoPlayback(true);
}

el.btnSyncMinus?.addEventListener("click", () => adjustSyncOffset(-OFFSET_STEP_MS));
el.btnSyncPlus?.addEventListener("click", () => adjustSyncOffset(OFFSET_STEP_MS));
el.btnSyncReset?.addEventListener("click", () => {
  userOffsetMs = 0;
  saveStoredOffsetMs(0);
  updateSyncOffsetUI();
  syncVideoPlayback(true);
});

el.btnMute.addEventListener("click", () => {
  videoMuted = !videoMuted;
  if (el.videoPlayer) {
    el.videoPlayer.muted = videoMuted;
  }
  el.btnMute.classList.toggle("is-active", !videoMuted);
  el.btnMute.textContent = videoMuted ? "Ã°Å¸â€â€¡ Audio en VC" : "Ã°Å¸â€Å  Audio local";
});

document.addEventListener("visibilitychange", () => {
  if (!document.hidden && roomState?.active && roomState.current) {
    syncVideoPlayback(true);
  }
});

setInterval(() => {
  if (!roomState?.active || !roomState.current) return;
  updateProgressUI();
  syncVideoPlayback(false);
}, SYNC_LOOP_INTERVAL_MS);

window.addEventListener("beforeunload", () => {
  if (pollTimer) clearTimeout(pollTimer);
});

updateSyncOffsetUI();
initDiscordHandshake();
startPolling();
