import {
  MascotRigController,
  releaseMascotRigNow,
  setActiveMascotPack,
  setMascotAccessibility,
} from "./player/mascot_rig.js";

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
  audio: { bass: 0, mid: 0, high: 0, energy: 0, active: false, mode: "idle" },
  scale: 1.0,
  suspended: false,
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
  let main, sub;

  if (m.reactionEmoji) {
    main = `${m.reactionEmoji} ${m.caption || ""}`.trim();
    sub = trackTitle || m.badge || "";
  } else if (m.hasSyncedLyric && m.lyricText) {
    main = m.lyricText;
    sub = m.nextLyricText || trackTitle || "";
  } else if (trackTitle) {
    main = trackTitle;
    sub = trackArtist || m.badge || "";
  } else {
    main = "Playzi Compañera";
    sub = m.caption || "Esperando música...";
  }
  // Audio levels arrive every 66 ms, much more often than the text changes.
  if (lyricMain.textContent !== main) lyricMain.textContent = main;
  if (lyricSub.textContent !== sub) lyricSub.textContent = sub;
  const icon = m.isPlaying ? "⏸" : "▶";
  if (playBtn && playBtn.textContent !== icon) playBtn.textContent = icon;
}

const ch = typeof BroadcastChannel !== "undefined" ? new BroadcastChannel("playzi-companion") : null;
let _pingTimer = null;
let _cleanedUp = false;

function _send(msg) {
  try {
    ch?.postMessage(msg);
  } catch (_) {}
}

function _cleanup() {
  if (_cleanedUp) return;
  _cleanedUp = true;
  if (_pingTimer) {
    clearInterval(_pingTimer);
    _pingTimer = null;
  }
  _send({ type: "companion-bye" });
  try {
    ch?.close?.();
  } catch (_) {}
  rig.stop();
  releaseMascotRigNow?.();
}

if (ch) {
  ch.onmessage = (ev) => {
    const msg = ev?.data;
    if (!msg) return;
    if (msg.type === "companion-suspend") {
      _state.suspended = Boolean(msg.suspended);
      if (_state.suspended) {
        rig.stop();
        releaseMascotRigNow?.();
      } else {
        rig.start();
      }
      return;
    }
    if (msg.type !== "companion-sync") return;
    if (msg.pack?.id && msg.pack?.baseUrl) {
      setActiveMascotPack?.(msg.pack.id, msg.pack.baseUrl);
    }
    if (msg.accessibility) {
      setMascotAccessibility?.(msg.accessibility);
    }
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
  _pingTimer = setInterval(() => _send({ type: "companion-ping" }), 2500);
}

async function _adjustScale(delta) {
  _state.scale = Math.max(0.7, Math.min(1.8, Math.round((_state.scale + delta) * 100) / 100));
  try {
    const res = await window.__TAURI__?.core?.invoke("set_companion_scale", { scale: _state.scale });
    if (res && typeof res.scale === "number") _state.scale = res.scale;
  } catch (_) {}
}

stage?.addEventListener("dblclick", () => {
  rig.triggerReaction(1.7);
  _send({ type: "companion-action", action: "react" });
});

document.getElementById("compScaleDown")?.addEventListener("click", () => _adjustScale(-0.15));
document.getElementById("compScaleUp")?.addEventListener("click", () => _adjustScale(0.15));
document.getElementById("compPrev")?.addEventListener("click", () => _send({ type: "companion-action", action: "prev" }));
document.getElementById("compPlay")?.addEventListener("click", () => _send({ type: "companion-action", action: "toggle" }));
document.getElementById("compNext")?.addEventListener("click", () => _send({ type: "companion-action", action: "next" }));
document.getElementById("compClose")?.addEventListener("click", async () => {
  _cleanup();
  try {
    await window.__TAURI__?.core?.invoke("toggle_companion_window", { show: false });
  } catch (_) {
    window.close();
  }
});

window.addEventListener("beforeunload", _cleanup);
window.addEventListener("pagehide", _cleanup);

_renderOverlay();
