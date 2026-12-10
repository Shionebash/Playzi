const el = {
  ambient: document.getElementById("ambient-backdrop"),
  roomStatus: document.getElementById("room-status"),
  roomStatusText: document.getElementById("room-status-text"),
  partyBadge: document.getElementById("party-badge"),
  btnTheme: document.getElementById("btn-theme"),
  btnMute: document.getElementById("btn-mute-video"),
  emptyStage: document.getElementById("empty-stage"),
  visualStage: document.getElementById("visual-stage"),
  stageArt: document.getElementById("stage-art"),
  stageEq: document.getElementById("stage-eq"),
  stagePipTitle: document.getElementById("stage-pip-title"),
  pipProgressFill: document.getElementById("pip-progress-fill"),
  npTitle: document.getElementById("np-title"),
  npChannel: document.getElementById("np-channel"),
  playbackBadge: document.getElementById("playback-badge"),
  npRequester: document.getElementById("np-requester"),
  npRepeat: document.getElementById("np-repeat"),
  npMode: document.getElementById("np-mode"),
  progressBar: document.getElementById("progress-bar"),
  progressFill: document.getElementById("progress-fill"),
  timeCurrent: document.getElementById("time-current"),
  timeTotal: document.getElementById("time-total"),
  queueCount: document.getElementById("queue-count"),
  queueCurrentWrap: document.getElementById("queue-current-wrap"),
  queueList: document.getElementById("queue-list"),
  queueEmpty: document.getElementById("queue-empty"),
};

const POLL_INTERVAL_MS = 1200;
const params = new URLSearchParams(window.location.search);

// Discord injects `channel_id` (snake_case); also accept `channelId` for standalone testing.
let channelId = (params.get("channel_id") || params.get("channelId") || "").trim();
const frameId = (params.get("frame_id") || "").trim();

let roomState = null;
let lastStateReceivedAt = Date.now();
let pollTimer = null;
let pollInFlight = false;
let ytPlayer = null;
let ytReady = false;
let ytFailed = false;
let currentVideoId = null;
let videoMuted = true;
let lastQueueSignature = "";

/* ── Playzi Desktop Theme & Color Presets ── */
function applySavedAppearance() {
  const savedColor = localStorage.getItem("playzi-color") || "pink";
  const savedTheme = localStorage.getItem("playzi-theme") || "dark";
  document.documentElement.dataset.color = savedColor;
  document.documentElement.dataset.theme = savedTheme;
  syncColorDots();
}

function syncColorDots() {
  const active = document.documentElement.dataset.color || "pink";
  document.querySelectorAll(".color-dot").forEach((dot) => {
    dot.classList.toggle("active", dot.dataset.colorPreset === active);
  });
}

document.addEventListener("click", (ev) => {
  const dot = ev.target.closest("[data-color-preset]");
  if (!dot) return;
  const color = dot.dataset.colorPreset;
  document.documentElement.dataset.color = color;
  try { localStorage.setItem("playzi-color", color); } catch (_) {}
  syncColorDots();
});

el.btnTheme.addEventListener("click", () => {
  const next = document.documentElement.dataset.theme === "light" ? "dark" : "light";
  document.documentElement.dataset.theme = next;
  try { localStorage.setItem("playzi-theme", next); } catch (_) {}
});

/* ── Helpers ── */
function formatTime(secs) {
  const s = Math.max(0, Math.floor(Number(secs) || 0));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const rem = s % 60;
  if (h > 0) return `${h}:${String(m).padStart(2, "0")}:${String(rem).padStart(2, "0")}`;
  return `${m}:${String(rem).padStart(2, "0")}`;
}

function estimatedPosition() {
  if (!roomState || !roomState.current) return 0;
  const base = Number(roomState.positionSecs) || 0;
  if (roomState.paused) return base;
  const elapsed = (Date.now() - lastStateReceivedAt) / 1000;
  return Math.max(0, base + elapsed);
}

function thumbUrl(videoId, hq = false) {
  if (!videoId || !/^[A-Za-z0-9_-]{11}$/.test(videoId)) return "";
  return `/api/activity-thumb?v=${encodeURIComponent(videoId)}${hq ? "&q=hq" : ""}`;
}

function setStatusPill(text, ok) {
  el.roomStatusText.textContent = text;
  el.roomStatus.classList.toggle("status-pill--ok", Boolean(ok));
  el.roomStatus.classList.toggle("status-pill--muted", !ok);
}

/* ── YouTube IFrame Player with automatic Playzi visual fallback ── */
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

function updateAmbientBackdrop(videoId) {
  const art = thumbUrl(videoId, true);
  if (art) {
    el.ambient.style.backgroundImage = `url("${art}")`;
    el.ambient.classList.add("is-active");
  } else {
    el.ambient.style.backgroundImage = "";
    el.ambient.classList.remove("is-active");
  }
}

function syncStage() {
  const cur = roomState?.active ? roomState.current : null;
  if (!cur) {
    el.emptyStage.classList.remove("hidden");
    el.visualStage.classList.add("hidden");
    updateAmbientBackdrop(null);
    if (ytReady && ytPlayer && currentVideoId) {
      currentVideoId = null;
      try { ytPlayer.stopVideo(); } catch (_) {}
    }
    return;
  }

  el.emptyStage.classList.add("hidden");
  updateAmbientBackdrop(cur.videoId);

  const showFallback = !ytReady || ytFailed || !cur.videoId;
  el.visualStage.classList.toggle("hidden", !showFallback);
  el.stageEq.classList.toggle("is-paused", Boolean(roomState.paused));
  el.stagePipTitle.textContent = cur.title || "";

  const artUrl = thumbUrl(cur.videoId, true);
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

/* ── Queue & State Rendering ── */
function buildQueueRow(item, idxText, isActive) {
  const row = document.createElement("div");
  row.className = isActive ? "queue-item active" : "queue-item";

  const idx = document.createElement("div");
  idx.className = "queue-idx";
  idx.textContent = idxText;

  const thumbWrap = document.createElement("div");
  thumbWrap.className = "queue-thumb-wrap";
  const src = thumbUrl(item.videoId, false);
  if (src) {
    const img = document.createElement("img");
    img.className = "queue-thumb";
    img.src = src;
    img.alt = "";
    img.loading = "lazy";
    img.onerror = () => { thumbWrap.textContent = "♪"; };
    thumbWrap.appendChild(img);
  } else {
    thumbWrap.textContent = "♪";
  }

  const info = document.createElement("div");
  info.className = "queue-info";

  const title = document.createElement("div");
  title.className = "queue-title";
  title.textContent = item.title || "Sin título";

  const meta = document.createElement("div");
  meta.className = "queue-meta";
  const parts = [];
  if (item.channel) parts.push(item.channel);
  if (item.durationText) parts.push(item.durationText);
  if (item.requestedByName) parts.push(item.requestedByName);
  meta.textContent = parts.join(" • ") || "YouTube";

  info.append(title, meta);
  row.append(idx, thumbWrap, info);
  return row;
}

function updateProgressUI() {
  const cur = roomState?.active ? roomState.current : null;
  if (!cur) {
    el.timeCurrent.textContent = "0:00";
    el.timeTotal.textContent = "0:00";
    el.progressFill.style.width = "0%";
    el.pipProgressFill.style.width = "0%";
    el.progressBar.setAttribute("aria-valuenow", "0");
    return;
  }

  const pos = estimatedPosition();
  const total = Number(cur.durationSecs) || 0;
  el.timeCurrent.textContent = formatTime(pos);
  el.timeTotal.textContent = total > 0 ? formatTime(total) : (cur.durationText || "En vivo");

  const pct = total > 0 ? Math.min(100, Math.max(0, (pos / total) * 100)) : 100;
  el.progressFill.style.width = `${pct.toFixed(1)}%`;
  el.pipProgressFill.style.width = `${pct.toFixed(1)}%`;
  el.progressBar.setAttribute("aria-valuenow", String(Math.round(pct)));
}

function renderState() {
  if (!roomState || !roomState.active) {
    setStatusPill(channelId ? "Sin sesión activa" : "Abre desde un canal de voz", false);
    el.partyBadge.classList.add("hidden");
    el.playbackBadge.classList.add("hidden");
    el.npTitle.textContent = "Sin reproducción activa";
    el.npChannel.textContent = "Usa /play en Discord para empezar en este canal de voz.";
    el.npRequester.textContent = "Modo solo visual";
    el.npRepeat.textContent = "Repetición: Off";
    el.npMode.textContent = "Control por comandos";
    el.queueCount.textContent = "0";
    el.queueCurrentWrap.innerHTML = "";
    el.queueCurrentWrap.classList.add("hidden");
    el.queueList.innerHTML = "";
    el.queueEmpty.classList.remove("hidden");
    lastQueueSignature = "";
    updateProgressUI();
    syncStage();
    return;
  }

  setStatusPill(roomState.paused ? "En pausa" : "Sincronizado", true);

  if (roomState.linkedPartyCode) {
    el.partyBadge.textContent = `◈ Watch Party ${roomState.linkedPartyCode}`;
    el.partyBadge.classList.remove("hidden");
  } else {
    el.partyBadge.classList.add("hidden");
  }

  const cur = roomState.current;
  if (cur) {
    el.npTitle.textContent = cur.title;
    el.npChannel.textContent = cur.channel || "YouTube";
    el.npRequester.textContent = `Pedido por ${cur.requestedByName || "Discord"}`;
    el.playbackBadge.textContent = roomState.paused ? "⏸ Pausado" : "▶ Reproduciendo";
    el.playbackBadge.classList.toggle("is-paused", Boolean(roomState.paused));
    el.playbackBadge.classList.remove("hidden");
  } else {
    el.npTitle.textContent = "Cola en espera";
    el.npChannel.textContent = "Usa /play en Discord para agregar una canción.";
    el.npRequester.textContent = "Sala lista";
    el.playbackBadge.classList.add("hidden");
  }

  el.npRepeat.textContent = `Repetición: ${roomState.repeatLabel || "Off"}`;
  el.npMode.textContent = `Modo: ${roomState.controlModeLabel || "Comandos"}`;

  const queue = Array.isArray(roomState.queue) ? roomState.queue : [];
  el.queueCount.textContent = String(queue.length);

  const sig = JSON.stringify({
    cur: cur ? [cur.videoId, cur.title, roomState.paused] : null,
    q: queue.map((t) => [t.videoId, t.title, t.requestedByName]),
  });

  if (sig !== lastQueueSignature) {
    lastQueueSignature = sig;
    el.queueCurrentWrap.innerHTML = "";
    if (cur) {
      el.queueCurrentWrap.appendChild(buildQueueRow(cur, roomState.paused ? "⏸" : "▶", true));
      el.queueCurrentWrap.classList.remove("hidden");
    } else {
      el.queueCurrentWrap.classList.add("hidden");
    }

    el.queueList.innerHTML = "";
    if (queue.length === 0 && !cur) {
      el.queueEmpty.classList.remove("hidden");
    } else {
      el.queueEmpty.classList.add("hidden");
      queue.forEach((item, idx) => {
        const li = document.createElement("li");
        li.appendChild(buildQueueRow(item, String(idx + 1), false));
        el.queueList.appendChild(li);
      });
    }
  }

  updateProgressUI();
  syncStage();
}

/* ── Polling /api/activity ── */
async function pollActivityState() {
  if (!channelId || pollInFlight) return;
  pollInFlight = true;
  try {
    const url = `/api/activity?channelId=${encodeURIComponent(channelId)}`;
    const resp = await fetch(url, { cache: "no-store" });
    if (!resp.ok) {
      setStatusPill("Reconectando...", false);
      return;
    }
    const data = await resp.json();
    if (data?.ok) {
      roomState = data.room;
      lastStateReceivedAt = Date.now();
      renderState();
    }
  } catch (_) {
    setStatusPill("Reconectando...", false);
  } finally {
    pollInFlight = false;
  }
}

function startPolling() {
  if (!channelId) {
    renderState();
    return;
  }
  const tick = async () => {
    await pollActivityState();
    pollTimer = setTimeout(tick, POLL_INTERVAL_MS);
  };
  tick();
}

/* ── Zero-CDN Discord Embedded Handshake & PiP Layout Detection ── */
async function initDiscordHandshake() {
  if (window.parent === window) return;

  window.addEventListener("message", (event) => {
    const raw = event.data;
    if (!Array.isArray(raw) || raw.length < 2) return;
    const [opcode, payload] = raw;
    if (opcode !== 1 || !payload || typeof payload !== "object") return;

    // Subscribe to layout mode updates once Discord replies READY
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
      } catch (_) {}
    }

    if (payload.evt === "ACTIVITY_LAYOUT_MODE_UPDATE" && payload.data) {
      const isPip = Number(payload.data.layout_mode) === 1;
      document.body.classList.toggle("is-pip", isPip);
    }
  });

  try {
    const cfgResp = await fetch("/api/activity-config", { cache: "no-store" });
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
  } catch (_) {
    // Non-fatal: polling still works with channel_id from query string.
  }
}

/* ── Local-only video audio toggle ── */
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

applySavedAppearance();
initDiscordHandshake();
startPolling();
