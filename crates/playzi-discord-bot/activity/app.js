const el = {
  roomStatus: document.getElementById("room-status"),
  partyBadge: document.getElementById("party-badge"),
  btnMute: document.getElementById("btn-mute-video"),
  emptyStage: document.getElementById("empty-stage"),
  npTitle: document.getElementById("np-title"),
  npSubtitle: document.getElementById("np-subtitle"),
  timeCurrent: document.getElementById("time-current"),
  timeTotal: document.getElementById("time-total"),
  seekSlider: document.getElementById("seek-slider"),
  btnPause: document.getElementById("btn-pause"),
  btnSkip: document.getElementById("btn-skip"),
  btnRepeat: document.getElementById("btn-repeat"),
  btnShuffle: document.getElementById("btn-shuffle"),
  btnLyrics: document.getElementById("btn-lyrics"),
  enqueueForm: document.getElementById("enqueue-form"),
  queryInput: document.getElementById("query-input"),
  tabQueue: document.getElementById("tab-queue"),
  tabLyrics: document.getElementById("tab-lyrics"),
  queueCount: document.getElementById("queue-count"),
  panelQueue: document.getElementById("panel-queue"),
  panelLyrics: document.getElementById("panel-lyrics"),
  queueList: document.getElementById("queue-list"),
  queueEmpty: document.getElementById("queue-empty"),
  lyricsContent: document.getElementById("lyrics-content"),
  toast: document.getElementById("toast"),
};

let ws = null;
let channelId = new URLSearchParams(window.location.search).get("channelId") || "";
let currentUser = { id: "0", name: "Discord Activity" };
let roomState = null;
let lastStateReceivedAt = Date.now();
let ytPlayer = null;
let ytReady = false;
let currentVideoId = null;
let videoMuted = true;
let isScrubbing = false;
let toastTimer = null;

function showToast(msg) {
  el.toast.textContent = msg;
  el.toast.classList.remove("hidden");
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.toast.classList.add("hidden"), 3000);
}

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

window.onYouTubeIframeAPIReady = () => {
  ytPlayer = new window.YT.Player("yt-player", {
    width: "100%",
    height: "100%",
    playerVars: {
      autoplay: 1,
      controls: 1,
      modestbranding: 1,
      rel: 0,
      playsinline: 1,
    },
    events: {
      onReady: () => {
        ytReady = true;
        if (videoMuted) ytPlayer.mute();
        syncYouTubePlayer();
      },
    },
  });
};

function syncYouTubePlayer() {
  if (!ytReady || !ytPlayer) return;
  const cur = roomState?.current;
  if (!cur || !cur.videoId) {
    el.emptyStage.classList.remove("hidden");
    if (currentVideoId) {
      currentVideoId = null;
      try { ytPlayer.stopVideo(); } catch (_) {}
    }
    return;
  }

  el.emptyStage.classList.add("hidden");
  const targetPos = estimatedPosition();

  if (currentVideoId !== cur.videoId) {
    currentVideoId = cur.videoId;
    if (videoMuted) ytPlayer.mute();
    ytPlayer.loadVideoById({ videoId: cur.videoId, startSeconds: Math.floor(targetPos) });
    if (roomState.paused) {
      setTimeout(() => { try { ytPlayer.pauseVideo(); } catch (_) {} }, 400);
    }
    return;
  }

  const playerState = ytPlayer.getPlayerState?.();
  if (roomState.paused && playerState === window.YT.PlayerState.PLAYING) {
    ytPlayer.pauseVideo();
  } else if (!roomState.paused && playerState !== window.YT.PlayerState.PLAYING && playerState !== window.YT.PlayerState.BUFFERING) {
    ytPlayer.playVideo();
  }

  const playerTime = Number(ytPlayer.getCurrentTime?.() || 0);
  if (Math.abs(playerTime - targetPos) > 2.5) {
    ytPlayer.seekTo(targetPos, true);
  }
}

function renderState() {
  if (!roomState || !roomState.active) {
    el.roomStatus.textContent = channelId ? "Sala sin sesión activa" : "Sin canal vinculado";
    el.partyBadge.classList.add("hidden");
    el.npTitle.textContent = "Sin reproducción activa";
    el.npSubtitle.textContent = "Usa /join o /sala crear en Discord y agrega música aquí o con /play.";
    el.queueCount.textContent = "0";
    el.queueList.innerHTML = "";
    el.queueEmpty.classList.remove("hidden");
    syncYouTubePlayer();
    return;
  }

  el.roomStatus.textContent = `Modo: ${roomState.controlModeLabel}`;
  if (roomState.linkedPartyCode) {
    el.partyBadge.textContent = `🔗 Watch Party: ${roomState.linkedPartyCode}`;
    el.partyBadge.classList.remove("hidden");
  } else {
    el.partyBadge.classList.add("hidden");
  }

  const cur = roomState.current;
  if (cur) {
    el.npTitle.textContent = cur.title;
    el.npSubtitle.textContent = `${cur.channel || "YouTube"} • Pedido por ${cur.requestedByName}`;
    el.btnPause.textContent = roomState.paused ? "▶ Reanudar" : "⏯ Pausa";
    const total = Number(cur.durationSecs) || 0;
    el.seekSlider.max = String(total > 0 ? total : 100);
    el.timeTotal.textContent = total > 0 ? formatTime(total) : (cur.durationText || "En vivo");
  } else {
    el.npTitle.textContent = "Cola en espera";
    el.npSubtitle.textContent = "Agrega una canción para empezar.";
    el.btnPause.textContent = "⏯ Pausa";
    el.timeTotal.textContent = "0:00";
  }

  el.btnRepeat.textContent = `🔁 ${roomState.repeatLabel}`;
  el.queueCount.textContent = String(roomState.queue.length);
  el.queueList.innerHTML = "";

  if (roomState.queue.length === 0) {
    el.queueEmpty.classList.remove("hidden");
  } else {
    el.queueEmpty.classList.add("hidden");
    roomState.queue.forEach((item, idx) => {
      const li = document.createElement("li");
      li.className = "queue-item";
      const title = document.createElement("div");
      title.className = "queue-title";
      title.textContent = `${idx + 1}. ${item.title}`;
      const meta = document.createElement("div");
      meta.className = "queue-meta";
      meta.textContent = `${item.durationText || "—"} • ${item.requestedByName}`;
      li.append(title, meta);
      el.queueList.appendChild(li);
    });
  }

  syncYouTubePlayer();
}

function sendAction(payload) {
  if (!ws || ws.readyState !== WebSocket.OPEN) {
    showToast("Reconectando con el servidor de Playzi...");
    return;
  }
  ws.send(JSON.stringify({ ...payload, userId: currentUser.id, userName: currentUser.name }));
}

function connectWebSocket() {
  if (!channelId) {
    el.roomStatus.textContent = "Abre desde un canal de voz de Discord";
    return;
  }
  const proto = window.location.protocol === "https:" ? "wss:" : "ws:";
  const wsUrl = `${proto}//${window.location.host}/ws/activity?channelId=${encodeURIComponent(channelId)}`;
  ws = new WebSocket(wsUrl);

  ws.onopen = () => {
    el.roomStatus.textContent = "Sincronizado";
  };

  ws.onmessage = (event) => {
    try {
      const msg = JSON.parse(event.data);
      if (msg.type === "state") {
        roomState = msg.room;
        lastStateReceivedAt = Date.now();
        renderState();
      } else if (msg.type === "lyrics") {
        el.lyricsContent.textContent = msg.lyrics || "No se encontró letra para esta canción.";
        selectTab("lyrics");
      } else if (msg.type === "notice") {
        showToast(msg.message);
      } else if (msg.type === "error") {
        showToast(`Error: ${msg.message}`);
      }
    } catch (_) {}
  };

  ws.onclose = () => {
    el.roomStatus.textContent = "Reconectando...";
    setTimeout(connectWebSocket, 2500);
  };
}

function selectTab(name) {
  const isQueue = name === "queue";
  el.tabQueue.classList.toggle("active", isQueue);
  el.tabLyrics.classList.toggle("active", !isQueue);
  el.tabQueue.setAttribute("aria-selected", String(isQueue));
  el.tabLyrics.setAttribute("aria-selected", String(!isQueue));
  el.panelQueue.classList.toggle("hidden", !isQueue);
  el.panelLyrics.classList.toggle("hidden", isQueue);
}

async function initDiscordSdk() {
  try {
    const cfgResp = await fetch("/api/config");
    const cfg = await cfgResp.json();
    if (!cfg.clientId || window.parent === window) {
      return;
    }

    const { DiscordSDK } = await import("https://esm.sh/@discord/embedded-app-sdk@1");
    const discordSdk = new DiscordSDK(cfg.clientId);
    await discordSdk.ready();

    if (discordSdk.channelId) {
      channelId = discordSdk.channelId;
    }

    const { code } = await discordSdk.commands.authorize({
      client_id: cfg.clientId,
      response_type: "code",
      state: "",
      prompt: "none",
      scope: ["identify", "guilds"],
    });

    const tokenResp = await fetch("/api/token", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ code }),
    });
    if (tokenResp.ok) {
      const { access_token } = await tokenResp.json();
      const auth = await discordSdk.commands.authenticate({ access_token });
      if (auth?.user) {
        currentUser = {
          id: auth.user.id,
          name: auth.user.global_name || auth.user.username || "Usuario Discord",
        };
      }
    }
  } catch (err) {
    console.warn("Discord SDK fallback (standalone mode):", err);
  }
}

el.btnMute.addEventListener("click", () => {
  videoMuted = !videoMuted;
  if (ytReady && ytPlayer) {
    if (videoMuted) ytPlayer.mute();
    else ytPlayer.unMute();
  }
  el.btnMute.textContent = videoMuted
    ? "🔇 Video silenciado (Audio en VC)"
    : "🔊 Audio local del video activo";
});

el.btnPause.addEventListener("click", () => sendAction({ type: "toggle_pause" }));
el.btnSkip.addEventListener("click", () => sendAction({ type: "skip" }));
el.btnRepeat.addEventListener("click", () => sendAction({ type: "cycle_repeat" }));
el.btnShuffle.addEventListener("click", () => sendAction({ type: "shuffle" }));
el.btnLyrics.addEventListener("click", () => {
  selectTab("lyrics");
  el.lyricsContent.textContent = "Buscando letra...";
  sendAction({ type: "lyrics" });
});

el.tabQueue.addEventListener("click", () => selectTab("queue"));
el.tabLyrics.addEventListener("click", () => selectTab("lyrics"));

el.seekSlider.addEventListener("input", () => {
  isScrubbing = true;
  el.timeCurrent.textContent = formatTime(el.seekSlider.value);
});
el.seekSlider.addEventListener("change", () => {
  isScrubbing = false;
  sendAction({ type: "seek", positionSecs: Number(el.seekSlider.value) });
});

el.enqueueForm.addEventListener("submit", (e) => {
  e.preventDefault();
  const query = el.queryInput.value.trim();
  if (!query) return;
  sendAction({ type: "play", query });
  el.queryInput.value = "";
  showToast("Agregando a la cola...");
});

setInterval(() => {
  if (!roomState?.current || isScrubbing) return;
  const pos = estimatedPosition();
  el.timeCurrent.textContent = formatTime(pos);
  el.seekSlider.value = String(Math.floor(pos));
}, 500);

(async () => {
  await initDiscordSdk();
  connectWebSocket();
})();
