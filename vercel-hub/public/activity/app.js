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
  btnMute: document.getElementById("btn-mute-video"),
  progressBar: document.getElementById("progress-bar"),
  progressFill: document.getElementById("progress-fill"),
};

const ACTIVITY_VERSION = "v1.4.6";
const POLL_INTERVAL_MS = 1200;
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
let workingVideoPrefix = null;
let videoCandidatePrefixes = [];
let videoCandidateIndex = 0;
let lastPollDiag = "conectando…";
let roomState = null;
let lastStateReceivedAt = Date.now();
let pollTimer = null;
let pollInFlight = false;
let videoReady = false;
let videoFailed = false;
let currentVideoId = null;
let videoMuted = true;

function shortId(id) {
  return id ? `…${id.slice(-4)}` : "—";
}

function updateDiagUI() {
  if (!el.emptyDiag) return;
  el.emptyDiag.textContent = `${ACTIVITY_VERSION} · ${platform} · ch:${shortId(channelId)} · g:${shortId(guildId)} · ${lastPollDiag}`;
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

function estimatedPosition() {
  if (!roomState || !roomState.current) return 0;
  const base = Number(roomState.positionSecs) || 0;
  if (roomState.paused) return base;
  const elapsed = (Date.now() - lastStateReceivedAt) / 1000;
  return Math.max(0, base + elapsed);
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

function buildVideoUrl(prefix, videoId) {
  return `${prefix}/api/activity-video?v=${encodeURIComponent(videoId)}`;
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
  video.src = buildVideoUrl(prefix, videoId);
  video.load();
}

function stopVideoPlayer() {
  const video = el.videoPlayer;
  currentVideoId = null;
  videoReady = false;
  videoFailed = false;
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
    if (Number.isFinite(target) && target > 0.5) {
      try { el.videoPlayer.currentTime = target; } catch (_) {}
    }
    if (!roomState.paused) {
      el.videoPlayer.play().catch(() => {});
    }
  });

  const markReady = () => {
    if (!currentVideoId) return;
    videoReady = true;
    videoFailed = false;
    if (videoCandidateIndex < videoCandidatePrefixes.length) {
      workingVideoPrefix = videoCandidatePrefixes[videoCandidateIndex];
    }
    syncStage();
  };

  el.videoPlayer.addEventListener("loadeddata", markReady);
  el.videoPlayer.addEventListener("canplay", markReady);
  el.videoPlayer.addEventListener("playing", markReady);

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
    el.btnMute.classList.add("hidden");
    if (!channelId && !guildId) {
      el.emptyTitle.textContent = "Abre desde un canal de voz";
      el.emptySub.innerHTML = "Lanza <code>/activity</code> en Discord para conectar el reproductor.";
    } else if (active) {
      el.emptyTitle.textContent = "Sala lista";
      el.emptySub.innerHTML = "Usa <code>/play</code> en Discord para reproducir música o videos.";
    } else {
      el.emptyTitle.textContent = "Sin sesión activa";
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
  el.btnMute.classList.toggle("hidden", showFallback);

  el.stageEq.classList.toggle("is-paused", Boolean(roomState.paused));
  el.stageTitle.textContent = cur.title || "";
  el.stageSub.textContent = [cur.channel, cur.requestedByName ? `Pedido por ${cur.requestedByName}` : ""]
    .filter(Boolean)
    .join(" • ");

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

  const video = el.videoPlayer;
  if (!video || !cur.videoId) return;

  if (currentVideoId !== cur.videoId) {
    currentVideoId = cur.videoId;
    videoCandidatePrefixes = getVideoPrefixes();
    loadVideoCandidate(cur.videoId, 0);
    return;
  }

  if (!videoReady || videoFailed) return;

  video.muted = videoMuted;
  if (roomState.paused && !video.paused) {
    video.pause();
  } else if (!roomState.paused && video.paused && video.readyState >= 2) {
    video.play().catch(() => {});
  }

  const targetPos = estimatedPosition();
  if (!video.seeking && video.readyState >= 1 && Math.abs(video.currentTime - targetPos) > 2.2) {
    try { video.currentTime = targetPos; } catch (_) {}
  }
}

async function pollActivityState() {
  if ((!channelId && !guildId) || pollInFlight) return;
  pollInFlight = true;
  try {
    const qs = new URLSearchParams();
    if (channelId) qs.set("channelId", channelId);
    if (guildId) qs.set("guildId", guildId);
    const resp = await fetchApi(`/api/activity?${qs.toString()}`);
    if (!resp.ok) {
      lastPollDiag = `HTTP ${resp.status}`;
      updateDiagUI();
      return;
    }
    const data = await resp.json();
    if (data?.ok) {
      roomState = data.room;
      lastStateReceivedAt = Date.now();
      lastPollDiag = data.botOnline
        ? (data.room?.current ? "activo" : "sala lista")
        : "bot offline / sin sala";
      syncStage();
    } else {
      lastPollDiag = data?.error ? `err: ${String(data.error).slice(0, 40)}` : "respuesta inválida";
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
    pollTimer = setTimeout(tick, POLL_INTERVAL_MS);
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

el.btnMute.addEventListener("click", () => {
  videoMuted = !videoMuted;
  if (el.videoPlayer) {
    el.videoPlayer.muted = videoMuted;
  }
  el.btnMute.classList.toggle("is-active", !videoMuted);
  el.btnMute.textContent = videoMuted ? "🔇 Audio en VC" : "🔊 Audio local";
});

setInterval(() => {
  if (!roomState?.active || !roomState.current) return;
  updateProgressUI();
}, 500);

window.addEventListener("beforeunload", () => {
  if (pollTimer) clearTimeout(pollTimer);
});

initDiscordHandshake();
startPolling();
