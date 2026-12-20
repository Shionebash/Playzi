//! Embedded HTML templates for OBS Browser Sources and LAN Mobile Remote.

pub const AUDIO_STUB_JS: &str = r#"export function getMascotAudioLevels() {
  return { bass: 0, mid: 0, high: 0, energy: 0, active: false };
}
"#;

pub const OBS_OVERLAY_HTML: &str = r##"<!doctype html>
<html lang="es">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>Playzi OBS Overlay</title>
<style>
  * { box-sizing: border-box; margin: 0; padding: 0; }
  html, body {
    background: transparent !important;
    overflow: hidden;
    font-family: "Segoe UI", system-ui, -apple-system, sans-serif;
    color: #f8fafc;
    -webkit-font-smoothing: antialiased;
  }
  :root {
    --obs-accent: #38bdf8;
    --obs-energy: 0;
  }
  .wrap {
    padding: 18px;
    transition: opacity .35s ease, transform .35s ease;
    opacity: 0;
    transform: translateY(10px);
  }
  .wrap.visible { opacity: 1; transform: translateY(0); }
  .card {
    position: relative;
    overflow: hidden;
    display: flex;
    align-items: center;
    gap: 14px;
    max-width: 520px;
    padding: 12px 16px;
    border-radius: 16px;
    background: rgba(14, 15, 20, 0.86);
    border: 1px solid rgba(255, 255, 255, 0.14);
    box-shadow: 0 12px 32px rgba(0, 0, 0, 0.45);
    transition: border-color .35s ease, box-shadow .25s ease, background-color .35s ease;
  }
  .card-ambient {
    position: absolute;
    inset: -20px;
    z-index: 0;
    background-size: cover;
    background-position: center;
    filter: blur(28px) saturate(1.9) brightness(0.85);
    transform: scale(1.22);
    opacity: 0;
    pointer-events: none;
    transition: opacity .45s ease;
  }
  .card-ambient-veil {
    position: absolute;
    inset: 0;
    z-index: 0;
    background: linear-gradient(125deg, rgba(10, 12, 18, 0.56), rgba(10, 12, 18, 0.78));
    opacity: 0;
    pointer-events: none;
    transition: opacity .45s ease;
  }
  .wrap.ambient .card {
    background: rgba(14, 15, 22, 0.78);
    border-color: color-mix(in srgb, var(--obs-accent) 55%, rgba(255, 255, 255, 0.18));
    box-shadow:
      0 12px 34px rgba(0, 0, 0, 0.5),
      0 0 calc(20px + var(--obs-energy) * 18px) color-mix(in srgb, var(--obs-accent) 42%, transparent);
  }
  .wrap.ambient .card-ambient {
    opacity: calc(0.42 + var(--obs-energy) * 0.18);
  }
  .wrap.ambient .card-ambient-veil {
    opacity: 1;
  }
  .art {
    position: relative;
    z-index: 1;
    width: 68px;
    height: 68px;
    border-radius: 10px;
    object-fit: cover;
    flex-shrink: 0;
    background: #1e2028;
    border: 1px solid rgba(255,255,255,0.1);
  }
  .meta {
    position: relative;
    z-index: 1;
    min-width: 0;
    flex: 1;
    display: flex;
    flex-direction: column;
    gap: 4px;
  }
  .title {
    font-size: 16px;
    font-weight: 700;
    line-height: 1.25;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .artist {
    font-size: 13px;
    color: #cbd5e1;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .bar-row {
    display: flex;
    align-items: center;
    gap: 8px;
    margin-top: 4px;
  }
  .bar {
    flex: 1;
    height: 5px;
    border-radius: 999px;
    background: rgba(255, 255, 255, 0.16);
    overflow: hidden;
  }
  .bar-fill {
    height: 100%;
    width: 0%;
    border-radius: 999px;
    background: var(--obs-accent);
    transition: width .22s linear, background-color .35s ease;
  }
  .time {
    font-size: 11px;
    font-variant-numeric: tabular-nums;
    color: #94a3b8;
    flex-shrink: 0;
  }
  .lyric {
    margin-top: 8px;
    max-width: 520px;
    padding: 7px 14px;
    border-radius: 10px;
    background: rgba(14, 15, 20, 0.80);
    border: 1px solid rgba(255, 255, 255, 0.10);
    font-size: 14px;
    font-weight: 600;
    color: #f1f5f9;
    text-shadow: 0 1px 4px rgba(0, 0, 0, 0.7);
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
    display: none;
  }
  .lyric.show { display: block; }
  .wrap.ambient .lyric {
    border-color: color-mix(in srgb, var(--obs-accent) 45%, rgba(255, 255, 255, 0.14));
    box-shadow: 0 6px 20px color-mix(in srgb, var(--obs-accent) 24%, rgba(0, 0, 0, 0.45));
  }
</style>
</head>
<body>
  <div class="wrap" id="wrap">
    <div class="card">
      <div class="card-ambient" id="cardAmbient"></div>
      <div class="card-ambient-veil"></div>
      <img class="art" id="art" alt="">
      <div class="meta">
        <div class="title" id="title">Playzi</div>
        <div class="artist" id="artist">Esperando reproducción...</div>
        <div class="bar-row">
          <div class="bar"><div class="bar-fill" id="barFill"></div></div>
          <div class="time" id="time">0:00 / 0:00</div>
        </div>
      </div>
    </div>
    <div class="lyric" id="lyric"></div>
  </div>
<script>
(() => {
  const params = new URLSearchParams(location.search);
  const token = params.get("token") || "";
  const alwaysVisible = params.get("always") === "1";
  const showLyrics = params.get("lyrics") !== "0";
  const ambientParam = params.get("ambient");

  const wrap = document.getElementById("wrap");
  const cardAmbient = document.getElementById("cardAmbient");
  const art = document.getElementById("art");
  const titleEl = document.getElementById("title");
  const artistEl = document.getElementById("artist");
  const barFill = document.getElementById("barFill");
  const timeEl = document.getElementById("time");
  const lyricEl = document.getElementById("lyric");

  function fmt(sec) {
    if (!Number.isFinite(sec) || sec < 0) return "0:00";
    const s = Math.floor(sec);
    const m = Math.floor(s / 60);
    const r = s % 60;
    return m + ":" + (r < 10 ? "0" : "") + r;
  }

  let pausedSince = 0;
  function render(d) {
    if (!d || !d.active || !d.title) {
      wrap.classList.remove("visible");
      return;
    }
    if (d.paused && !alwaysVisible) {
      if (!pausedSince) pausedSince = Date.now();
      if (Date.now() - pausedSince > 8000) {
        wrap.classList.remove("visible");
      } else {
        wrap.classList.add("visible");
      }
    } else {
      pausedSince = 0;
      wrap.classList.add("visible");
    }
    titleEl.textContent = d.title || "Playzi";
    artistEl.textContent = d.artist || "";
    if (d.thumbUrl && art.dataset.src !== d.thumbUrl) {
      art.dataset.src = d.thumbUrl;
      art.src = d.thumbUrl;
      cardAmbient.style.backgroundImage = 'url("' + d.thumbUrl.replace(/"/g, '\\"') + '")';
    }
    const useAmbient = ambientParam === "1" ? true : (ambientParam === "0" ? false : Boolean(d.ambientEnabled));
    wrap.classList.toggle("ambient", useAmbient);
    if (d.accentColor) {
      document.documentElement.style.setProperty("--obs-accent", d.accentColor);
    }
    const energy = useAmbient && d.audio && d.audio.active ? Math.max(0, Math.min(1, Number(d.audio.energy) || 0)) : 0;
    document.documentElement.style.setProperty("--obs-energy", energy.toFixed(3));
    const dur = Number(d.duration) || 0;
    const prog = Math.max(0, Math.min(dur || 0, Number(d.progress) || 0));
    const pct = dur > 0 ? Math.min(100, (prog / dur) * 100) : 0;
    barFill.style.width = pct.toFixed(1) + "%";
    timeEl.textContent = fmt(prog) + " / " + fmt(dur);

    if (showLyrics && d.hasSyncedLyric && d.lyricLine) {
      lyricEl.textContent = d.lyricLine;
      lyricEl.classList.add("show");
    } else {
      lyricEl.classList.remove("show");
    }
  }

  const q = token ? "?token=" + encodeURIComponent(token) : "";
  fetch("/api/now-playing" + q).then(r => r.ok ? r.json() : null).then(render).catch(() => {});

  function connect() {
    const proto = location.protocol === "https:" ? "wss://" : "ws://";
    const ws = new WebSocket(proto + location.host + "/ws" + q);
    ws.onmessage = (ev) => {
      try { render(JSON.parse(ev.data)); } catch (_) {}
    };
    ws.onclose = () => setTimeout(connect, 2000);
    ws.onerror = () => { try { ws.close(); } catch (_) {} };
  }
  connect();
})();
</script>
</body>
</html>
"##;

pub const OBS_MASCOT_HTML: &str = r##"<!doctype html>
<html lang="es">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>Playzi OBS Mascot</title>
<style>
  * { box-sizing: border-box; margin: 0; padding: 0; }
  html, body {
    width: 100%;
    height: 100%;
    background: transparent !important;
    overflow: hidden;
    font-family: "Segoe UI", system-ui, -apple-system, sans-serif;
    color: #f8fafc;
  }
  .stage {
    width: 100vw;
    height: 100vh;
    display: flex;
    flex-direction: column;
    align-items: center;
    justify-content: flex-end;
    padding: 10px;
  }
  .mascot-box {
    width: min(92vw, 78vh, 360px);
    height: min(92vw, 78vh, 360px);
    flex-shrink: 0;
  }
  canvas {
    width: 100%;
    height: 100%;
    display: block;
    filter: drop-shadow(0 8px 18px rgba(0,0,0,0.45));
  }
  .pill {
    margin-top: 6px;
    max-width: 92vw;
    padding: 6px 14px;
    border-radius: 999px;
    background: rgba(14, 15, 20, 0.82);
    border: 1px solid rgba(255, 255, 255, 0.14);
    text-align: center;
    font-size: 13px;
    font-weight: 600;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
    display: none;
  }
  .pill.show { display: block; }
</style>
</head>
<body>
  <div class="stage">
    <div class="mascot-box">
      <canvas id="obsMascotCanvas" width="360" height="360"></canvas>
    </div>
    <div class="pill" id="obsMascotPill"></div>
  </div>
<script type="module">
import { MascotRigController } from "/obs/js/mascot_rig.js";

const params = new URLSearchParams(location.search);
const token = params.get("token") || "";
const showLyrics = params.get("lyrics") !== "0";
const canvas = document.getElementById("obsMascotCanvas");
const pill = document.getElementById("obsMascotPill");

const st = {
  mascot: {
    mood: "confused",
    badge: "En pausa",
    caption: "",
    isPlaying: false,
    hasSyncedLyric: false,
    lyricText: "",
    nextLyricText: "",
    reactionEmoji: "",
  },
  audio: { bass: 0, mid: 0, high: 0, energy: 0, active: false },
};

const rig = new MascotRigController(canvas, () => st.mascot, { cropMode: "bust" });
rig.setAudioLevelsProvider(() => st.audio);
rig.start();

let lastReaction = "";
function applyData(d) {
  if (!d) return;
  st.mascot.mood = d.mascotMood || (d.paused ? "confused" : "groove");
  st.mascot.badge = d.mascotBadge || "";
  st.mascot.isPlaying = Boolean(d.active && !d.paused);
  st.mascot.hasSyncedLyric = Boolean(d.hasSyncedLyric);
  st.mascot.lyricText = d.lyricLine || "";
  st.mascot.nextLyricText = d.nextLyricLine || "";
  st.mascot.reactionEmoji = d.reactionEmoji || "";
  if (d.reactionEmoji && d.reactionEmoji !== lastReaction) {
    rig.triggerReaction(2.0);
  }
  lastReaction = d.reactionEmoji || "";
  if (d.audio) st.audio = d.audio;

  if (showLyrics) {
    const txt = d.reactionEmoji
      ? d.reactionEmoji + " " + (d.title || "")
      : (d.hasSyncedLyric && d.lyricLine ? d.lyricLine : (d.active ? d.title : ""));
    if (txt) {
      pill.textContent = txt;
      pill.classList.add("show");
    } else {
      pill.classList.remove("show");
    }
  }
}

const q = token ? "?token=" + encodeURIComponent(token) : "";
fetch("/api/now-playing" + q).then(r => r.ok ? r.json() : null).then(applyData).catch(() => {});

function connect() {
  const proto = location.protocol === "https:" ? "wss://" : "ws://";
  const ws = new WebSocket(proto + location.host + "/ws" + q);
  ws.onmessage = (ev) => {
    try { applyData(JSON.parse(ev.data)); } catch (_) {}
  };
  ws.onclose = () => setTimeout(connect, 2000);
  ws.onerror = () => { try { ws.close(); } catch (_) {} };
}
connect();
</script>
</body>
</html>
"##;

pub const REMOTE_HTML: &str = r##"<!doctype html>
<html lang="es">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1,maximum-scale=1,user-scalable=no">
<title>Playzi Control Remoto</title>
<style>
  :root {
    --bg: #0c0e14;
    --surface: #151924;
    --surface-2: #1d2231;
    --border: rgba(255,255,255,0.10);
    --text: #f8fafc;
    --muted: #94a3b8;
    --accent: #38bdf8;
    --accent-fg: #081018;
  }
  * { box-sizing: border-box; margin: 0; padding: 0; -webkit-tap-highlight-color: transparent; }
  body {
    background: var(--bg);
    color: var(--text);
    font-family: "Segoe UI", system-ui, -apple-system, sans-serif;
    min-height: 100dvh;
    display: flex;
    flex-direction: column;
  }
  header {
    display: flex;
    align-items: center;
    justify-content: space-between;
    padding: 14px 16px;
    border-bottom: 1px solid var(--border);
    background: var(--surface);
  }
  .brand { font-weight: 700; font-size: 16px; display: flex; align-items: center; gap: 8px; }
  .dot { width: 9px; height: 9px; border-radius: 50%; background: #64748b; }
  .dot.ok { background: #22c55e; }
  .dot.err { background: #ef4444; }
  .pin-btn {
    background: var(--surface-2);
    border: 1px solid var(--border);
    color: var(--muted);
    font-size: 12px;
    padding: 6px 10px;
    border-radius: 8px;
    cursor: pointer;
  }
  .role-pill {
    font-size: 11px;
    font-weight: 700;
    padding: 4px 8px;
    border-radius: 999px;
    background: var(--surface-2);
    border: 1px solid var(--border);
    color: var(--muted);
  }
  .role-pill.controller { color: #38bdf8; border-color: rgba(56,189,248,.4); }
  .role-pill.contributor { color: #fbbf24; border-color: rgba(251,191,36,.4); }
  .role-pill.viewer { color: #94a3b8; }
  .transfer-bar {
    display: flex;
    gap: 8px;
    margin-top: 12px;
    justify-content: center;
  }
  .transfer-sheet {
    position: fixed; inset: 0; background: rgba(12,14,20,0.92);
    display: none; align-items: center; justify-content: center; padding: 16px; z-index: 25;
  }
  .transfer-sheet.show { display: flex; }
  .transfer-box {
    width: 100%; max-width: 440px; background: var(--surface);
    border: 1px solid var(--border); border-radius: 16px; padding: 18px;
    display: flex; flex-direction: column; gap: 12px;
  }
  .transfer-box iframe {
    width: 100%; aspect-ratio: 16/9; border: none; border-radius: 10px; background: #000;
  }
  .ctrl-btn:disabled, .vol-btn:disabled, .react-btn:disabled, .add-btn:disabled {
    opacity: 0.42;
    cursor: not-allowed;
  }
  main {
    flex: 1;
    max-width: 560px;
    width: 100%;
    margin: 0 auto;
    padding: 16px;
    display: flex;
    flex-direction: column;
    gap: 14px;
  }
  .card {
    background: var(--surface);
    border: 1px solid var(--border);
    border-radius: 16px;
    padding: 16px;
  }
  .np-top { display: flex; gap: 14px; align-items: center; }
  .art {
    width: 76px; height: 76px; border-radius: 12px; object-fit: cover;
    background: var(--surface-2); flex-shrink: 0;
  }
  .np-info { min-width: 0; flex: 1; }
  .np-title {
    font-size: 16px; font-weight: 700; line-height: 1.3;
    overflow: hidden; text-overflow: ellipsis; display: -webkit-box;
    -webkit-line-clamp: 2; -webkit-box-orient: vertical;
  }
  .np-artist { font-size: 13px; color: var(--muted); margin-top: 3px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
  .np-lyric {
    margin-top: 10px; padding: 8px 10px; border-radius: 10px;
    background: var(--surface-2); font-size: 13px; color: #e2e8f0;
    min-height: 36px; display: none;
  }
  .np-lyric.show { display: block; }
  .seek-wrap { margin-top: 14px; }
  input[type="range"] {
    width: 100%; accent-color: var(--accent); height: 6px; cursor: pointer;
  }
  .time-row {
    display: flex; justify-content: space-between; font-size: 12px;
    color: var(--muted); font-variant-numeric: tabular-nums; margin-top: 4px;
  }
  .controls {
    display: flex; align-items: center; justify-content: center; gap: 18px; margin-top: 14px;
  }
  .ctrl-btn {
    min-width: 52px; min-height: 52px; border-radius: 50%;
    border: 1px solid var(--border); background: var(--surface-2); color: var(--text);
    font-size: 20px; display: inline-flex; align-items: center; justify-content: center;
    cursor: pointer;
  }
  .ctrl-btn.primary {
    min-width: 64px; min-height: 64px; background: var(--accent); color: var(--accent-fg);
    border-color: transparent; font-size: 24px; font-weight: 700;
  }
  .ctrl-btn:active { transform: scale(0.95); }
  .vol-row {
    display: flex; align-items: center; gap: 10px; margin-top: 14px;
  }
  .vol-btn {
    min-width: 44px; min-height: 44px; border-radius: 10px;
    border: 1px solid var(--border); background: var(--surface-2); color: var(--text);
    font-size: 16px; cursor: pointer;
  }
  .react-row {
    display: flex; justify-content: center; gap: 10px; margin-top: 12px;
  }
  .react-btn {
    min-width: 44px; min-height: 44px; border-radius: 12px;
    border: 1px solid var(--border); background: var(--surface-2);
    font-size: 18px; cursor: pointer;
  }
  .tabs { display: flex; gap: 8px; }
  .tab {
    flex: 1; min-height: 44px; border-radius: 10px;
    border: 1px solid var(--border); background: var(--surface); color: var(--muted);
    font-weight: 600; font-size: 14px; cursor: pointer;
  }
  .tab.active { background: var(--accent); color: var(--accent-fg); border-color: transparent; }
  .list { display: flex; flex-direction: column; gap: 8px; }
  .row {
    display: flex; align-items: center; gap: 10px; padding: 10px;
    border-radius: 12px; background: var(--surface); border: 1px solid var(--border);
    cursor: pointer;
  }
  .row.active { border-color: var(--accent); background: rgba(56,189,248,0.12); }
  .row img { width: 44px; height: 44px; border-radius: 8px; object-fit: cover; background: var(--surface-2); flex-shrink: 0; }
  .row-meta { min-width: 0; flex: 1; }
  .row-title { font-size: 14px; font-weight: 600; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
  .row-sub { font-size: 12px; color: var(--muted); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
  .add-btn {
    min-height: 40px; padding: 0 12px; border-radius: 10px;
    border: none; background: var(--accent); color: var(--accent-fg);
    font-weight: 700; font-size: 13px; cursor: pointer; flex-shrink: 0;
  }
  .search-form { display: flex; gap: 8px; margin-bottom: 10px; }
  .search-input {
    flex: 1; min-height: 44px; padding: 0 12px; border-radius: 10px;
    border: 1px solid var(--border); background: var(--surface); color: var(--text);
    font-size: 15px;
  }
  .pin-gate {
    position: fixed; inset: 0; background: rgba(12,14,20,0.96);
    display: none; align-items: center; justify-content: center; padding: 20px; z-index: 20;
  }
  .pin-gate.show { display: flex; }
  .pin-box {
    width: 100%; max-width: 340px; background: var(--surface);
    border: 1px solid var(--border); border-radius: 16px; padding: 22px;
    display: flex; flex-direction: column; gap: 12px; text-align: center;
  }
  .pin-input {
    width: 100%; min-height: 48px; text-align: center; letter-spacing: 6px;
    font-size: 22px; font-weight: 700; border-radius: 10px;
    border: 1px solid var(--border); background: var(--surface-2); color: var(--text);
  }
  .toast {
    position: fixed; bottom: 18px; left: 50%; transform: translateX(-50%);
    background: #1e293b; color: #f8fafc; padding: 10px 16px; border-radius: 999px;
    font-size: 13px; border: 1px solid var(--border); opacity: 0; pointer-events: none;
    transition: opacity .2s ease;
  }
  .toast.show { opacity: 1; }
  .empty { text-align: center; color: var(--muted); padding: 24px 8px; font-size: 14px; }
</style>
</head>
<body>
  <header>
    <div class="brand"><span class="dot" id="connDot"></span>Playzi Remoto</div>
    <div style="display:flex;align-items:center;gap:8px">
      <span class="role-pill" id="roleBadge">Conectando</span>
      <button class="pin-btn" id="changePinBtn" type="button">Vincular</button>
    </div>
  </header>

  <main>
    <section class="card">
      <div class="np-top">
        <img class="art" id="art" alt="">
        <div class="np-info">
          <div class="np-title" id="title">Sin reproducción activa</div>
          <div class="np-artist" id="artist">Abre una pista en Playzi</div>
        </div>
      </div>
      <div class="np-lyric" id="lyric"></div>

      <div class="seek-wrap">
        <input type="range" id="seekRange" min="0" max="100" value="0" step="1">
        <div class="time-row"><span id="curTime">0:00</span><span id="durTime">0:00</span></div>
      </div>

      <div class="controls">
        <button class="ctrl-btn" id="prevBtn" type="button" aria-label="Anterior">⏮</button>
        <button class="ctrl-btn primary" id="playBtn" type="button" aria-label="Reproducir o pausar">▶</button>
        <button class="ctrl-btn" id="nextBtn" type="button" aria-label="Siguiente">⏭</button>
      </div>

      <div class="vol-row">
        <button class="vol-btn" id="muteBtn" type="button" aria-label="Silenciar">🔊</button>
        <input type="range" id="volRange" min="0" max="100" value="80" step="1">
      </div>

      <div class="react-row">
        <button class="react-btn" data-react="🔥" type="button">🔥</button>
        <button class="react-btn" data-react="🎉" type="button">🎉</button>
        <button class="react-btn" data-react="🎧" type="button">🎧</button>
        <button class="react-btn" data-react="😴" type="button">😴</button>
      </div>

      <div class="transfer-bar" id="transferBar" style="display:none">
        <button class="add-btn" id="continueHereBtn" type="button">Continuar aquí</button>
      </div>
    </section>

    <div class="tabs">
      <button class="tab active" id="tabQueue" type="button">Cola</button>
      <button class="tab" id="tabSearch" type="button">Buscar</button>
    </div>

    <section id="panelQueue" class="list"></section>

    <section id="panelSearch" style="display:none">
      <form class="search-form" id="searchForm">
        <input class="search-input" id="searchInput" type="search" placeholder="Buscar canción o video..." autocomplete="off">
        <button class="add-btn" type="submit">Buscar</button>
      </form>
      <div id="searchResults" class="list"><div class="empty">Escribe para buscar y añadir a la cola.</div></div>
    </section>
  </main>

  <div class="pin-gate" id="pinGate">
    <form class="pin-box" id="pinForm">
      <h2 style="font-size:18px">Conectar con Playzi</h2>
      <p id="pinGateHint" style="font-size:13px;color:var(--muted)">Introduce el PIN de 6 dígitos que aparece en Configuración → Control Remoto & OBS.</p>
      <input class="pin-input" id="pinInput" inputmode="numeric" maxlength="6" placeholder="000000" required>
      <input class="search-input" id="deviceNameInput" type="text" maxlength="64" placeholder="Nombre de este dispositivo (opcional)">
      <button class="add-btn" style="min-height:46px" type="submit">Solicitar vinculación</button>
      <button class="pin-btn" id="directPinBtn" type="button">Usar PIN directo (legacy)</button>
      <div id="pairWaitMsg" style="font-size:12px;color:var(--muted);display:none"></div>
    </form>
  </div>

  <div class="transfer-sheet" id="transferSheet">
    <div class="transfer-box">
      <div style="font-size:16px;font-weight:700" id="transferTitle">Continuar aquí</div>
      <div style="font-size:12px;color:var(--muted)" id="transferSub">Prepara la fuente en este dispositivo antes de pausar el PC.</div>
      <iframe id="transferFrame" allow="autoplay; encrypted-media" allowfullscreen></iframe>
      <div style="display:flex;gap:8px;justify-content:flex-end">
        <button class="pin-btn" id="transferAbortBtn" type="button">Cancelar</button>
        <button class="add-btn" id="transferConfirmBtn" type="button">Confirmar y pausar PC</button>
      </div>
    </div>
  </div>

  <div class="toast" id="toast"></div>

<script>
(() => {
  const STORAGE_KEY = "playzi_connect_v2_device";
  const qs = new URLSearchParams(location.search);
  const urlPin = (qs.get("token") || "").trim();
  let saved = null;
  try { saved = JSON.parse(localStorage.getItem(STORAGE_KEY) || "null"); } catch (_) {}
  let deviceToken = (saved && saved.deviceToken) || "";
  let deviceId = (saved && saved.deviceId) || ("dev-" + Math.random().toString(36).slice(2, 10) + Date.now().toString(36));
  let deviceName = (saved && saved.name) || (navigator.userAgent.includes("Mobile") ? "Móvil" : "Navegador remoto");
  let pin = urlPin || sessionStorage.getItem("playzi_remote_pin") || "";
  let role = (saved && saved.role) || "controller";
  let queueRevision = 0;
  let activeVideoId = "";
  let activeTransferId = "";
  let pairPollTimer = null;
  let authToken = deviceToken || pin;

  if (urlPin) {
    sessionStorage.setItem("playzi_remote_pin", urlPin);
    if (history.replaceState) {
      history.replaceState({}, "", location.pathname);
    }
  }

  const $ = (id) => document.getElementById(id);
  const connDot = $("connDot");
  const roleBadge = $("roleBadge");
  const art = $("art");
  const titleEl = $("title");
  const artistEl = $("artist");
  const lyricEl = $("lyric");
  const seekRange = $("seekRange");
  const curTimeEl = $("curTime");
  const durTimeEl = $("durTime");
  const playBtn = $("playBtn");
  const prevBtn = $("prevBtn");
  const nextBtn = $("nextBtn");
  const muteBtn = $("muteBtn");
  const volRange = $("volRange");
  const panelQueue = $("panelQueue");
  const panelSearch = $("panelSearch");
  const searchResults = $("searchResults");
  const pinGate = $("pinGate");
  const pinGateHint = $("pinGateHint");
  const pinInput = $("pinInput");
  const deviceNameInput = $("deviceNameInput");
  const pairWaitMsg = $("pairWaitMsg");
  const transferBar = $("transferBar");
  const transferSheet = $("transferSheet");
  const transferTitle = $("transferTitle");
  const transferSub = $("transferSub");
  const transferFrame = $("transferFrame");
  const toastEl = $("toast");

  deviceNameInput.value = deviceName;

  let ws = null;
  let seeking = false;
  let volDragging = false;
  let lastQueueSig = "";
  let toastTimer = null;

  function makeCmdId() {
    if (crypto && crypto.randomUUID) return crypto.randomUUID();
    return "cmd-" + Date.now() + "-" + Math.random().toString(36).slice(2, 10);
  }

  function showToast(msg) {
    toastEl.textContent = msg;
    toastEl.classList.add("show");
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => toastEl.classList.remove("show"), 2200);
  }

  function fmt(sec) {
    if (!Number.isFinite(sec) || sec < 0) return "0:00";
    const s = Math.floor(sec);
    return Math.floor(s / 60) + ":" + String(s % 60).padStart(2, "0");
  }

  function applyRoleUi(nextRole) {
    role = nextRole || "viewer";
    const labels = {
      controller: "Control total",
      contributor: "Colaborador",
      viewer: "Solo lectura",
    };
    roleBadge.textContent = labels[role] || "Solo lectura";
    roleBadge.className = "role-pill " + role;
    const isCtrl = role === "controller";
    const canContrib = isCtrl || role === "contributor";
    [playBtn, prevBtn, nextBtn, muteBtn, seekRange, volRange].forEach((el) => { el.disabled = !isCtrl; });
    document.querySelectorAll("[data-react]").forEach((el) => { el.disabled = !canContrib; });
    transferBar.style.display = isCtrl && activeVideoId ? "flex" : "none";
  }

  function clearRevokedState(msg) {
    deviceToken = "";
    authToken = "";
    try { localStorage.removeItem(STORAGE_KEY); } catch (_) {}
    if (ws) { try { ws.close(); } catch (_) {} ws = null; }
    pinGateHint.textContent = msg || "Este dispositivo fue revocado o la sesión expiró. Introduce el PIN para vincularlo de nuevo.";
    openPinGate();
  }

  function openPinGate() {
    pinInput.value = pin;
    pairWaitMsg.style.display = "none";
    pinGate.classList.add("show");
  }

  async function refreshWhoAmI() {
    if (!authToken) return false;
    try {
      const res = await fetch("/api/connect/whoami", {
        headers: { "Authorization": "Bearer " + authToken },
      });
      if (res.status === 401) {
        clearRevokedState();
        return false;
      }
      if (!res.ok) return false;
      const d = await res.json();
      if (Number.isFinite(Number(d.queueRevision))) queueRevision = Number(d.queueRevision);
      applyRoleUi(d.role || "controller");
      return true;
    } catch (_) {
      return false;
    }
  }

  async function sendCmd(payload) {
    if (!authToken) { openPinGate(); return; }
    const enriched = Object.assign({ commandId: makeCmdId() }, payload);
    if (payload.action === "queueAdd" || payload.action === "playIndex") {
      if (queueRevision > 0) enriched.expectedRevision = queueRevision;
    }
    try {
      const res = await fetch("/api/remote/command", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "Authorization": "Bearer " + authToken,
        },
        body: JSON.stringify(enriched),
      });
      if (res.status === 401) {
        clearRevokedState();
        return;
      }
      if (res.status === 403) {
        showToast("Tu rol no tiene permiso para esta acción");
        return;
      }
      if (res.status === 409) {
        const d = await res.json().catch(() => ({}));
        if (Number.isFinite(Number(d.currentRevision))) queueRevision = Number(d.currentRevision);
        showToast("La cola se actualizó; vuelve a intentarlo");
        return;
      }
      const ack = await res.json().catch(() => ({}));
      if (Number.isFinite(Number(ack.queueRevision))) queueRevision = Number(ack.queueRevision);
    } catch (_) {
      showToast("Sin conexión con Playzi");
    }
  }

  function renderState(d) {
    if (!d) return;
    if (d.type === "revoked") {
      clearRevokedState("Este dispositivo fue revocado desde el escritorio.");
      return;
    }
    if (d.type === "session") {
      applyRoleUi(d.role);
      showToast("Permisos actualizados");
      return;
    }
    if (d.type === "commandAck") {
      if (Number.isFinite(Number(d.queueRevision))) queueRevision = Number(d.queueRevision);
      if (!d.ok && d.error) showToast(d.error);
      return;
    }

    if (Number.isFinite(Number(d.queueRevision))) queueRevision = Number(d.queueRevision);
    activeVideoId = d.active && d.videoId ? String(d.videoId) : "";
    applyRoleUi(role);

    titleEl.textContent = d.active && d.title ? d.title : "Sin reproducción activa";
    artistEl.textContent = d.active ? (d.artist || "") : "Abre una pista en Playzi";
    if (d.thumbUrl && art.dataset.src !== d.thumbUrl) {
      art.dataset.src = d.thumbUrl;
      art.src = d.thumbUrl;
    }
    if (d.hasSyncedLyric && d.lyricLine) {
      lyricEl.textContent = d.lyricLine;
      lyricEl.classList.add("show");
    } else {
      lyricEl.classList.remove("show");
    }
    playBtn.textContent = d.paused || !d.active ? "▶" : "⏸";
    muteBtn.textContent = d.muted ? "🔇" : "🔊";

    const dur = Math.max(0, Number(d.duration) || 0);
    const prog = Math.max(0, Math.min(dur || 0, Number(d.progress) || 0));
    if (!seeking) {
      seekRange.max = String(Math.max(1, Math.floor(dur)));
      seekRange.value = String(Math.floor(prog));
      curTimeEl.textContent = fmt(prog);
    }
    durTimeEl.textContent = fmt(dur);

    if (!volDragging && Number.isFinite(Number(d.volume))) {
      volRange.value = String(Math.round(Math.max(0, Math.min(1, Number(d.volume))) * 100));
    }

    const q = Array.isArray(d.queue) ? d.queue : [];
    const sig = d.queueIndex + "|" + q.map(i => i.videoId + ":" + i.title).join(",");
    if (sig !== lastQueueSig) {
      lastQueueSig = sig;
      panelQueue.innerHTML = "";
      if (!q.length) {
        panelQueue.innerHTML = '<div class="empty">La cola está vacía.</div>';
      } else {
        q.forEach((item) => {
          const row = document.createElement("div");
          row.className = "row" + (item.index === d.queueIndex ? " active" : "");
          const img = document.createElement("img");
          img.src = item.thumbUrl || "";
          img.alt = "";
          const meta = document.createElement("div");
          meta.className = "row-meta";
          const t = document.createElement("div");
          t.className = "row-title";
          t.textContent = item.title || "Sin título";
          const sub = document.createElement("div");
          sub.className = "row-sub";
          sub.textContent = item.artist || "";
          meta.append(t, sub);
          row.append(img, meta);
          row.addEventListener("click", () => {
            if (role !== "controller") { showToast("Solo el rol Control puede cambiar de pista"); return; }
            sendCmd({ action: "playIndex", index: item.index });
          });
          panelQueue.appendChild(row);
        });
      }
    }
  }

  function connectWs() {
    authToken = deviceToken || pin;
    if (!authToken) { openPinGate(); return; }
    if (ws) { try { ws.close(); } catch (_) {} }
    refreshWhoAmI();
    const proto = location.protocol === "https:" ? "wss://" : "ws://";
    ws = new WebSocket(proto + location.host + "/ws?token=" + encodeURIComponent(authToken));
    ws.onopen = () => { connDot.className = "dot ok"; };
    ws.onmessage = (ev) => { try { renderState(JSON.parse(ev.data)); } catch (_) {} };
    ws.onclose = (ev) => {
      connDot.className = "dot err";
      if (ev && ev.code === 4001) {
        clearRevokedState("Este dispositivo fue revocado desde el escritorio.");
        return;
      }
      if (authToken) setTimeout(connectWs, 2500);
    };
    ws.onerror = () => { try { ws.close(); } catch (_) {} };
  }

  $("playBtn").addEventListener("click", () => sendCmd({ action: "toggle" }));
  $("prevBtn").addEventListener("click", () => sendCmd({ action: "prev" }));
  $("nextBtn").addEventListener("click", () => sendCmd({ action: "next" }));
  $("muteBtn").addEventListener("click", () => sendCmd({ action: "mute" }));

  seekRange.addEventListener("input", () => { seeking = true; curTimeEl.textContent = fmt(Number(seekRange.value)); });
  seekRange.addEventListener("change", () => {
    seeking = false;
    sendCmd({ action: "seek", value: Number(seekRange.value) });
  });

  volRange.addEventListener("input", () => { volDragging = true; });
  volRange.addEventListener("change", () => {
    volDragging = false;
    sendCmd({ action: "volume", value: Number(volRange.value) / 100 });
  });

  document.querySelectorAll("[data-react]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const emoji = btn.getAttribute("data-react");
      sendCmd({ action: "react", emoji });
      showToast("Reacción enviada " + emoji);
    });
  });

  $("tabQueue").addEventListener("click", () => {
    $("tabQueue").classList.add("active");
    $("tabSearch").classList.remove("active");
    panelQueue.style.display = "flex";
    panelSearch.style.display = "none";
  });
  $("tabSearch").addEventListener("click", () => {
    $("tabSearch").classList.add("active");
    $("tabQueue").classList.remove("active");
    panelQueue.style.display = "none";
    panelSearch.style.display = "block";
    $("searchInput").focus();
  });

  $("searchForm").addEventListener("submit", async (ev) => {
    ev.preventDefault();
    const q = $("searchInput").value.trim();
    if (!q) return;
    searchResults.innerHTML = '<div class="empty">Buscando...</div>';
    try {
      const res = await fetch("/api/remote/search?q=" + encodeURIComponent(q), {
        headers: { "Authorization": "Bearer " + authToken },
      });
      if (res.status === 401) { clearRevokedState(); return; }
      const data = await res.json();
      const items = Array.isArray(data.items) ? data.items : [];
      searchResults.innerHTML = "";
      if (!items.length) {
        searchResults.innerHTML = '<div class="empty">Sin resultados.</div>';
        return;
      }
      items.forEach((item) => {
        const row = document.createElement("div");
        row.className = "row";
        const img = document.createElement("img");
        img.src = item.thumb || item.thumbnail || "";
        img.alt = "";
        const meta = document.createElement("div");
        meta.className = "row-meta";
        const t = document.createElement("div");
        t.className = "row-title";
        t.textContent = item.title || "Sin título";
        const sub = document.createElement("div");
        sub.className = "row-sub";
        sub.textContent = item.channel || "";
        meta.append(t, sub);
        const btn = document.createElement("button");
        btn.className = "add-btn";
        btn.type = "button";
        btn.textContent = "+ Cola";
        btn.disabled = role === "viewer";
        btn.addEventListener("click", (e) => {
          e.stopPropagation();
          sendCmd({ action: "queueAdd", item });
          showToast("Añadido a la cola");
        });
        row.append(img, meta, btn);
        searchResults.appendChild(row);
      });
    } catch (_) {
      searchResults.innerHTML = '<div class="empty">Error al buscar.</div>';
    }
  });

  // Two-phase transfer ("Continuar aquí"): prepare -> preview/confirm -> pause origin
  $("continueHereBtn").addEventListener("click", async () => {
    if (!authToken) { openPinGate(); return; }
    try {
      const res = await fetch("/api/connect/transfer/prepare", {
        method: "POST",
        headers: { "Authorization": "Bearer " + authToken },
      });
      if (res.status === 401) { clearRevokedState(); return; }
      const d = await res.json();
      if (!res.ok || !d.transferId || !d.session) {
        showToast(d.error || "No se pudo preparar la transferencia");
        return;
      }
      activeTransferId = d.transferId;
      const s = d.session;
      const start = Math.max(0, Math.floor(Number(s.positionSecs) || 0));
      transferTitle.textContent = s.title || "Continuar aquí";
      transferSub.textContent = "Fuente pública lista en este equipo (" + fmt(start) + "). El PC seguirá sonando hasta confirmar.";
      transferFrame.src = "https://www.youtube-nocookie.com/embed/" + encodeURIComponent(s.videoId) + "?start=" + start + "&rel=0";
      transferSheet.classList.add("show");
    } catch (_) {
      showToast("Error al preparar transferencia");
    }
  });

  $("transferAbortBtn").addEventListener("click", async () => {
    const tid = activeTransferId;
    activeTransferId = "";
    transferFrame.src = "about:blank";
    transferSheet.classList.remove("show");
    if (tid && authToken) {
      fetch("/api/connect/transfer/abort", {
        method: "POST",
        headers: { "Content-Type": "application/json", "Authorization": "Bearer " + authToken },
        body: JSON.stringify({ transferId: tid }),
      }).catch(() => {});
    }
    showToast("Transferencia cancelada; el PC continúa");
  });

  $("transferConfirmBtn").addEventListener("click", async () => {
    const tid = activeTransferId;
    if (!tid) return;
    try {
      const res = await fetch("/api/connect/transfer/confirm", {
        method: "POST",
        headers: { "Content-Type": "application/json", "Authorization": "Bearer " + authToken },
        body: JSON.stringify({ transferId: tid }),
      });
      const d = await res.json().catch(() => ({}));
      if (!res.ok) {
        showToast(d.error || "No se pudo confirmar la transferencia");
        return;
      }
      activeTransferId = "";
      showToast("Transferencia completada · PC pausado");
      $("transferConfirmBtn").style.display = "none";
      const closeBtn = $("transferAbortBtn");
      closeBtn.textContent = "Cerrar";
      closeBtn.onclick = () => {
        transferFrame.src = "about:blank";
        transferSheet.classList.remove("show");
        $("transferConfirmBtn").style.display = "";
        closeBtn.textContent = "Cancelar";
        closeBtn.onclick = null;
      };
    } catch (_) {
      showToast("Sin conexión para confirmar transferencia");
    }
  });

  function stopPairPoll() {
    if (pairPollTimer) { clearInterval(pairPollTimer); pairPollTimer = null; }
  }

  $("changePinBtn").addEventListener("click", openPinGate);
  $("directPinBtn").addEventListener("click", () => {
    const nextPin = pinInput.value.trim();
    if (nextPin.length !== 6) { showToast("El PIN debe tener 6 dígitos"); return; }
    stopPairPoll();
    deviceToken = "";
    pin = nextPin;
    authToken = pin;
    sessionStorage.setItem("playzi_remote_pin", pin);
    pinGate.classList.remove("show");
    connectWs();
  });

  $("pinForm").addEventListener("submit", async (ev) => {
    ev.preventDefault();
    const nextPin = pinInput.value.trim();
    if (nextPin.length !== 6) { showToast("El PIN debe tener 6 dígitos"); return; }
    deviceName = (deviceNameInput.value || "").trim() || deviceName;
    pin = nextPin;
    sessionStorage.setItem("playzi_remote_pin", pin);
    stopPairPoll();
    pairWaitMsg.style.display = "block";
    pairWaitMsg.textContent = "Enviando solicitud al escritorio...";
    try {
      const res = await fetch("/api/connect/pair/request", {
        method: "POST",
        headers: { "Content-Type": "application/json", "Authorization": "Bearer " + nextPin },
        body: JSON.stringify({ deviceId, name: deviceName }),
      });
      if (res.status === 401) {
        pairWaitMsg.textContent = "PIN inválido.";
        return;
      }
      const d = await res.json();
      if (!res.ok || !d.requestId || !d.pollSecret) {
        pairWaitMsg.textContent = d.error || "No se pudo solicitar vinculación.";
        return;
      }
      pairWaitMsg.textContent = "Confirma «" + deviceName + "» en la pantalla de Playzi...";
      pairPollTimer = setInterval(async () => {
        try {
          const sr = await fetch("/api/connect/pair/status?requestId=" + encodeURIComponent(d.requestId), {
            headers: { "X-Pair-Secret": d.pollSecret },
          });
          const sd = await sr.json();
          if (sd.status === "approved" && sd.deviceToken) {
            stopPairPoll();
            deviceToken = sd.deviceToken;
            deviceId = sd.deviceId || deviceId;
            role = sd.role || "controller";
            authToken = deviceToken;
            localStorage.setItem(STORAGE_KEY, JSON.stringify({
              deviceId,
              deviceToken,
              name: sd.name || deviceName,
              role,
            }));
            pinGate.classList.remove("show");
            showToast("Dispositivo vinculado");
            connectWs();
          } else if (sd.status === "denied") {
            stopPairPoll();
            pairWaitMsg.textContent = "Solicitud rechazada desde el escritorio.";
          } else if (sd.status === "expired" || sr.status === 404) {
            stopPairPoll();
            pairWaitMsg.textContent = "La solicitud expiró. Inténtalo de nuevo.";
          }
        } catch (_) {}
      }, 1500);
    } catch (_) {
      pairWaitMsg.textContent = "Sin conexión con Playzi.";
    }
  });

  if (!authToken) openPinGate();
  else connectWs();
})();
</script>
</body>
</html>
"##;
