const el = {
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

const ACTIVITY_VERSION = "v1.4.2";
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
let lastPollDiag = "conectando…";
let roomState = null;
let lastStateReceivedAt = Date.now();
let pollTimer = null;
let pollInFlight = false;
let ytPlayer = null;
let ytReady = false;
let ytFailed = false;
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

window.onYouTubeIframeAPIReady = () => {
  try {
    ytPlayer = new window.YT.Player("yt-player", {
      width: "100%",
      height: "100%",
      playerVars: {
        autoplay: 1,
        controls: 0,
        disablekb: 1,
        modestbranding: 1,
        rel: 0,
        playsinline: 1,
      },
      events: {
        onReady: () => {
          ytReady = true;
          ytFailed = false;
          if (videoMuted) ytPlayer.mute();
          syncStage();
        },
        onError: () => {
          ytFailed = true;
          syncStage();
        },
      },
    });
  } catch (_) {
    ytFailed = true;
    syncStage();
  }
};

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
    if (ytReady && ytPlayer && currentVideoId) {
      currentVideoId = null;
      try { ytPlayer.stopVideo(); } catch (_) {}
    }
    updateDiagUI();
    updateProgressUI();
    return;
  }

  el.emptyStage.classList.add("hidden");
  const showFallback = !ytReady || ytFailed || !cur.videoId;
  el.visualStage.classList.toggle("hidden", !showFallback);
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

  if (!ytReady || !ytPlayer || ytFailed || !cur.videoId) return;

  const targetPos = estimatedPosition();
  if (currentVideoId !== cur.videoId) {
    currentVideoId = cur.videoId;
    if (videoMuted) ytPlayer.mute();
    ytPlayer.loadVideoById({ videoId: cur.videoId, startSeconds: Math.floor(targetPos) });
    if (roomState.paused) {
      setTimeout(() => { try { ytPlayer.pauseVideo(); } catch (_) {} }, 450);
    }
    return;
  }

  const playerState = ytPlayer.getPlayerState?.();
  if (roomState.paused && playerState === window.YT.PlayerState.PLAYING) {
    ytPlayer.pauseVideo();
  } else if (
    !roomState.paused &&
    playerState !== window.YT.PlayerState.PLAYING &&
    playerState !== window.YT.PlayerState.BUFFERING
  ) {
    ytPlayer.playVideo();
  }

  const playerTime = Number(ytPlayer.getCurrentTime?.() || 0);
  if (Math.abs(playerTime - targetPos) > 2.5) {
    ytPlayer.seekTo(targetPos, true);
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
  if (ytReady && ytPlayer) {
    if (videoMuted) ytPlayer.mute();
    else ytPlayer.unMute();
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
