import { MascotRigController } from "./player/mascot_rig.js";

const _state = {
  mascot: {
    mood: "confused",
    badge: "En pausa",
    caption: "Esperando música...",
    isPlaying: false,
    hasSyncedLyric: false,
    lyricText: "",
    nextLyricText: "",
    reactionEmoji: "",
  },
  track: null,
  audio: { bass: 0, mid: 0, high: 0, energy: 0, active: false },
};

const canvas = document.getElementById("compCanvas");
const lyricMain = document.getElementById("compLyricMain");
const lyricSub = document.getElementById("compLyricSub");
const stage = document.getElementById("compStage");
const playBtn = document.getElementById("compPlay");

const rig = new MascotRigController(canvas, () => _state.mascot, { cropMode: "bust" });
rig.setAudioLevelsProvider(() => _state.audio);
rig.start();

function _renderOverlay() {
  const m = _state.mascot;
  const trackTitle = _state.track?.title || "";
  const trackArtist = _state.track?.channel || "";

  if (m.reactionEmoji) {
    lyricMain.textContent = `${m.reactionEmoji} ${m.caption || ""}`.trim();
    lyricSub.textContent = trackTitle || m.badge || "";
  } else if (m.hasSyncedLyric && m.lyricText) {
    lyricMain.textContent = m.lyricText;
    lyricSub.textContent = m.nextLyricText || trackTitle || "";
  } else if (trackTitle) {
    lyricMain.textContent = trackTitle;
    lyricSub.textContent = trackArtist || m.badge || "";
  } else {
    lyricMain.textContent = "Playzi Compañera";
    lyricSub.textContent = m.caption || "Esperando música...";
  }
  if (playBtn) {
    playBtn.textContent = m.isPlaying ? "⏸" : "▶";
  }
}

const ch = typeof BroadcastChannel !== "undefined" ? new BroadcastChannel("playzi-companion") : null;

function _send(msg) {
  try {
    ch?.postMessage(msg);
  } catch (_) {}
}

if (ch) {
  ch.onmessage = (ev) => {
    const msg = ev?.data;
    if (!msg || msg.type !== "companion-sync") return;
    if (msg.mascot) {
      const prevReaction = _state.mascot.reactionEmoji;
      _state.mascot = { ..._state.mascot, ...msg.mascot };
      if (msg.mascot.reactionEmoji && msg.mascot.reactionEmoji !== prevReaction) {
        rig.triggerReaction(2.0);
      }
    }
    if ("track" in msg) _state.track = msg.track;
    if (msg.audio) _state.audio = msg.audio;
    _renderOverlay();
  };
  _send({ type: "companion-hello" });
  setInterval(() => _send({ type: "companion-ping" }), 2500);
}

stage?.addEventListener("dblclick", () => {
  rig.triggerReaction(1.7);
  _send({ type: "companion-action", action: "react" });
});

document.getElementById("compPrev")?.addEventListener("click", () => _send({ type: "companion-action", action: "prev" }));
document.getElementById("compPlay")?.addEventListener("click", () => _send({ type: "companion-action", action: "toggle" }));
document.getElementById("compNext")?.addEventListener("click", () => _send({ type: "companion-action", action: "next" }));
document.getElementById("compClose")?.addEventListener("click", async () => {
  _send({ type: "companion-bye" });
  try {
    await window.__TAURI__?.core?.invoke("toggle_companion_window", { show: false });
  } catch (_) {
    window.close();
  }
});

window.addEventListener("beforeunload", () => {
  _send({ type: "companion-bye" });
  rig.stop();
});

_renderOverlay();
