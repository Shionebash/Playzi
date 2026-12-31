import { api } from "../api.js";
import { PLAYER_ICONS } from "../icons.js";
import { $, state } from "../state.js";
import { escapeHtml, thumbSrc, toast } from "../utils.js";

const RANGES = [
  { id: "7d", label: "7 días" },
  { id: "30d", label: "30 días" },
  { id: "year", label: "Último año" },
  { id: "all", label: "Todo" },
];

let _currentRange = "30d";
let _cachedRange = "";
let _cachedStats = null;
let _loading = false;
let _playCallback = null;

export function setStatsPlayCallback(fn) {
  _playCallback = typeof fn === "function" ? fn : null;
}

export async function renderStats(forceReload = false) {
  const root = $("#view-stats");
  if (!root) return;

  if (!forceReload && _cachedStats && _cachedRange === _currentRange) {
    _paintStats(root, _cachedStats);
    return;
  }

  if (_loading) return;
  _loading = true;
  root.innerHTML = `
    <div class="section-hdr">
      <h1 class="section-title">Playzi Wrapped</h1>
    </div>
    <div class="stats-kpi-grid" aria-busy="true" aria-label="Cargando estadísticas">
      ${Array.from({ length: 4 }, () => `
        <div class="stats-kpi-card">
          <div class="skeleton-line" style="width:55%;margin-bottom:8px"></div>
          <div class="skeleton-line" style="width:40%;height:26px"></div>
        </div>
      `).join("")}
    </div>
    <div class="config-panel" style="padding:16px;margin-bottom:18px">
      <div class="skeleton-box" style="height:120px;border-radius:10px"></div>
    </div>
  `;

  try {
    const data = await api.get(`/api/stats/wrapped?range=${encodeURIComponent(_currentRange)}`);
    _cachedStats = data;
    _cachedRange = _currentRange;
    if (state.view === "stats") {
      _paintStats(root, data);
    }
  } catch (err) {
    if (state.view === "stats") {
      root.innerHTML = `
        <div class="section-hdr">
          <h1 class="section-title">Playzi Wrapped</h1>
        </div>
        <p class="meta">No se pudieron cargar las estadísticas: ${escapeHtml(err.message || String(err))}</p>
      `;
    }
  } finally {
    _loading = false;
  }
}

function _formatHoursMinutes(totalMinutes) {
  const mins = Math.max(0, Math.round(Number(totalMinutes) || 0));
  if (mins < 60) return `${mins} min`;
  const h = Math.floor(mins / 60);
  const m = mins % 60;
  return m > 0 ? `${h}h ${m}m` : `${h}h`;
}

function _buildHourlySvg(hourly) {
  const vals = Array.isArray(hourly) && hourly.length === 24 ? hourly : new Array(24).fill(0);
  const max = Math.max(1, ...vals);
  const w = 640;
  const h = 150;
  const padL = 12;
  const padR = 12;
  const padT = 16;
  const padB = 26;
  const plotW = w - padL - padR;
  const plotH = h - padT - padB;
  const slot = plotW / 24;
  const barW = Math.max(6, slot - 6);

  const bars = vals.map((count, hour) => {
    const barH = count > 0 ? Math.max(4, Math.round((count / max) * plotH)) : 2;
    const x = padL + hour * slot + (slot - barW) / 2;
    const y = padT + (plotH - barH);
    const opacity = count > 0 ? (0.45 + 0.55 * (count / max)).toFixed(2) : "0.18";
    const label = hour % 3 === 0
      ? `<text x="${(x + barW / 2).toFixed(1)}" y="${h - 6}" text-anchor="middle" font-size="10" fill="var(--tx2)">${String(hour).padStart(2, "0")}h</text>`
      : "";
    return `
      <rect x="${x.toFixed(1)}" y="${y.toFixed(1)}" width="${barW.toFixed(1)}" height="${barH}" rx="3"
        fill="var(--accent)" fill-opacity="${opacity}">
        <title>${String(hour).padStart(2, "0")}:00 — ${count} reproducciones</title>
      </rect>
      ${label}
    `;
  }).join("");

  return `
    <svg viewBox="0 0 ${w} ${h}" style="width:100%;height:auto;display:block" role="img" aria-label="Actividad de escucha por hora del día">
      ${bars}
    </svg>
  `;
}

function _paintStats(root, stats) {
  const topTracks = Array.isArray(stats.topTracks) ? stats.topTracks : [];
  const topArtists = Array.isArray(stats.topArtists) ? stats.topArtists : [];

  root.innerHTML = `
    <div class="section-hdr" style="flex-wrap:wrap;gap:10px">
      <h1 class="section-title">Playzi Wrapped</h1>
      <div style="display:flex;gap:6px;align-items:center;flex-wrap:wrap">
        ${RANGES.map((r) => `
          <button type="button" class="btn ${r.id === _currentRange ? "btn-primary" : "btn-ghost"} btn-sm" data-stats-range="${r.id}">${r.label}</button>
        `).join("")}
        <button type="button" class="btn btn-ghost btn-sm icon-btn" data-stats-refresh title="Actualizar estadísticas" aria-label="Actualizar estadísticas">${PLAYER_ICONS.replay(15)}</button>
      </div>
    </div>

    <div class="stats-kpi-grid">
      <div class="stats-kpi-card">
        <div class="meta">Tiempo escuchado</div>
        <div class="stats-kpi-val">${escapeHtml(_formatHoursMinutes(stats.totalMinutes))}</div>
      </div>
      <div class="stats-kpi-card">
        <div class="meta">Reproducciones</div>
        <div class="stats-kpi-val">${Number(stats.totalPlays || 0).toLocaleString()}</div>
      </div>
      <div class="stats-kpi-card">
        <div class="meta">Racha actual</div>
        <div class="stats-kpi-val">${Number(stats.streakDays || 0)} ${Number(stats.streakDays) === 1 ? "día" : "días"}</div>
      </div>
      <div class="stats-kpi-card">
        <div class="meta">Artistas / Canciones</div>
        <div class="stats-kpi-val">${Number(stats.uniqueArtists || 0)} · ${Number(stats.uniqueTracks || 0)}</div>
      </div>
    </div>

    <div class="config-panel" style="padding:16px;margin-bottom:18px">
      <div class="section-title" style="font-size:14px;margin-bottom:8px">Actividad por hora del día</div>
      ${_buildHourlySvg(stats.hourlyDistribution)}
    </div>

    <div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(280px,1fr));gap:16px">
      <div class="config-panel" style="padding:16px">
        <div class="section-title" style="font-size:14px;margin-bottom:10px">Top 10 Canciones</div>
        ${topTracks.length ? topTracks.map((t, idx) => `
          <div class="queue-item" style="cursor:${t.url ? "pointer" : "default"}" ${t.url ? `data-wrapped-play="${idx}" tabindex="0" role="button" aria-label="Reproducir ${escapeHtml(t.title)}"` : ""}>
            <span class="queue-idx">${idx + 1}</span>
            ${t.thumbUrl ? `<img class="queue-thumb" src="${escapeHtml(thumbSrc(t.thumbUrl))}" alt="" loading="lazy">` : `<div class="queue-thumb"></div>`}
            <div class="queue-info">
              <div class="queue-title">${escapeHtml(t.title)}</div>
              <div class="queue-meta">${escapeHtml(t.channel || "Sin artista")} · ${t.plays}x · ${Math.round((t.totalSecs || 0) / 60)} min</div>
            </div>
          </div>
        `).join("") : `<p class="meta">Aún no hay reproducciones registradas en este periodo.</p>`}
      </div>

      <div class="config-panel" style="padding:16px">
        <div class="section-title" style="font-size:14px;margin-bottom:10px">Top 10 Artistas</div>
        ${topArtists.length ? topArtists.map((a, idx) => `
          <div class="queue-item stats-row--static">
            <span class="queue-idx">${idx + 1}</span>
            ${a.thumbUrl ? `<img class="queue-thumb" src="${escapeHtml(thumbSrc(a.thumbUrl))}" alt="" loading="lazy">` : `<div class="queue-thumb"></div>`}
            <div class="queue-info">
              <div class="queue-title">${escapeHtml(a.artist)}</div>
              <div class="queue-meta">${a.plays} reproducciones · ${_formatHoursMinutes((a.totalSecs || 0) / 60)}</div>
            </div>
          </div>
        `).join("") : `<p class="meta">Escucha música para ver tus artistas más escuchados.</p>`}
      </div>
    </div>
  `;

  root.querySelectorAll("[data-stats-range]").forEach((btn) => {
    btn.addEventListener("click", () => {
      _currentRange = btn.dataset.statsRange || "30d";
      renderStats(true);
    });
  });
  root.querySelector("[data-stats-refresh]")?.addEventListener("click", () => {
    renderStats(true);
  });
  root.querySelectorAll("[data-wrapped-play]").forEach((row) => {
    const triggerPlay = () => {
      const idx = Number(row.dataset.wrappedPlay);
      const t = topTracks[idx];
      if (!t || !t.url || !_playCallback) return;
      _playCallback({
        id: t.videoId || t.url,
        url: t.url,
        title: t.title,
        channel: t.channel,
        thumbnail: t.thumbUrl,
        source: String(t.url).includes("music.youtube.com") ? "music" : "youtube",
      });
    };
    row.addEventListener("click", triggerPlay);
    row.addEventListener("keydown", (ev) => {
      if (ev.key === "Enter" || ev.key === " ") {
        ev.preventDefault();
        triggerPlay();
      }
    });
  });
}

// ── Automatic Play-Event + Scrobble Tracker ──────────────────────────────────
const VALID_END_REASONS = new Set(["natural", "skip", "network_error", "app_close", "device_change"]);
const DEVICE_CHANGE_WINDOW_MS = 3000;

let _trackerTimer = null;
let _activeKey = "";
let _activeTrack = null;
let _listenedSecs = 0;
let _reported = false;
let _deviceChangeUntil = 0;
let _unloadHandler = null;
let _deviceChangeHandler = null;

function _trackKey(track) {
  return track ? String(track.url || track.id || track.title || "") : "";
}

function _effectiveReason(reason) {
  const normalized = VALID_END_REASONS.has(reason) ? reason : "skip";
  if (normalized !== "natural" && Date.now() <= _deviceChangeUntil) {
    return "device_change";
  }
  return normalized;
}

function _activePlaybackSnapshot() {
  const deckB = document.getElementById("playziDeckB");
  if (deckB && !deckB.paused && deckB.currentTime > 0) {
    return {
      isPlaying: true,
      positionSecs: Number(deckB.currentTime || 0),
      durationSecs: Number(deckB.duration || 0),
    };
  }
  const audio = document.getElementById("webPlayerAudio");
  if (audio && !audio.paused && audio.currentTime > 0) {
    return {
      isPlaying: true,
      positionSecs: Number(audio.currentTime || 0),
      durationSecs: Number(audio.duration || 0),
    };
  }
  const video = document.querySelector("#view-watch video");
  if (video && !video.paused && video.currentTime > 0) {
    return {
      isPlaying: true,
      positionSecs: Number(video.currentTime || 0),
      durationSecs: Number(video.duration || 0),
    };
  }
  const libmpv = state.player?.libmpvState;
  if (
    libmpv &&
    (libmpv.active || libmpv.playing || Number(libmpv.positionSecs || 0) > 0 || Number(libmpv.durationSecs || 0) > 0)
  ) {
    const isPlaying = typeof libmpv.playing === "boolean"
      ? libmpv.playing
      : Boolean(libmpv.active && !libmpv.paused && !libmpv.idleActive);
    return {
      isPlaying,
      positionSecs: Number(libmpv.positionSecs || 0),
      durationSecs: Number(libmpv.durationSecs || 0),
    };
  }
  const fallback = audio || video || deckB || null;
  if (fallback) {
    return {
      isPlaying: !fallback.paused,
      positionSecs: Number(fallback.currentTime || 0),
      durationSecs: Number(fallback.duration || 0),
    };
  }
  return {
    isPlaying: Boolean(state.player?.playing),
    positionSecs: 0,
    durationSecs: 0,
  };
}

function _sendEvent(track, listenedSecs, durationSecs, completed, endReason) {
  if (!track || !track.title) return;
  const payload = {
    trackId: String(track.id || track.url || ""),
    videoId: String(track.videoId || track.id || ""),
    title: String(track.title || ""),
    channel: String(track.channel || track.sourceChannelName || ""),
    thumbUrl: String(track.thumbnail || ""),
    url: String(track.url || ""),
    listenedSecs: Math.round(listenedSecs),
    durationSecs: Number.isFinite(durationSecs) ? durationSecs : 0,
    completed: Boolean(completed),
    sourceContext: String(track._playlistLabel || track.source || state.view || ""),
    endReason: String(endReason || "skip"),
  };
  api.post("/api/stats/play-event", payload).catch(() => {});
  _cachedStats = null;
}

function _resetActiveTrack(cur) {
  if (_activeTrack && !_reported && _listenedSecs >= 1) {
    const snap = _activePlaybackSnapshot();
    const listened = Math.max(_listenedSecs, snap.positionSecs > 0 ? snap.positionSecs : 0);
    const dur = Number(_activeTrack.durationSecs || _activeTrack.duration || snap.durationSecs || 0);
    _reported = true;
    _sendEvent(_activeTrack, listened, dur, dur > 0 && listened / dur >= 0.80, _effectiveReason("skip"));
  }
  _activeKey = _trackKey(cur);
  _activeTrack = cur ? { ...cur, _playlistLabel: String(state.player?.playlistLabel || "") } : null;
  _listenedSecs = 0;
  _reported = false;
}

export function markDeviceChangeWindow() {
  _deviceChangeUntil = Date.now() + DEVICE_CHANGE_WINDOW_MS;
}

export function reportTrackTransition(reason = "skip") {
  const cur = state.player?.current || null;
  const curKey = _trackKey(cur);
  if (curKey !== _activeKey && (!_activeTrack || _reported)) {
    _activeKey = curKey;
    _activeTrack = cur ? { ...cur, _playlistLabel: String(state.player?.playlistLabel || "") } : null;
    _listenedSecs = 0;
    _reported = false;
  }
  if (!_activeTrack || _reported) return false;

  const snap = _activePlaybackSnapshot();
  const effectiveReason = _effectiveReason(reason);
  const listened = Math.max(_listenedSecs, snap.positionSecs > 0 ? snap.positionSecs : 0);
  const dur = Number(_activeTrack.durationSecs || _activeTrack.duration || snap.durationSecs || 0);

  let completed = false;
  if (effectiveReason === "natural") {
    completed = true;
  } else if (effectiveReason === "skip") {
    if (!(_listenedSecs >= 1 || snap.positionSecs >= 1)) return false;
    completed = dur > 0 && listened / dur >= 0.80;
  } else {
    completed = false;
  }

  _reported = true;
  _sendEvent(_activeTrack, listened, dur, completed, effectiveReason);
  return true;
}

export function startPlayEventTracker() {
  if (_trackerTimer) return;
  _unloadHandler = () => {
    reportTrackTransition("app_close");
  };
  _deviceChangeHandler = () => {
    markDeviceChangeWindow();
  };
  globalThis.window?.addEventListener?.("beforeunload", _unloadHandler);
  globalThis.navigator?.mediaDevices?.addEventListener?.("devicechange", _deviceChangeHandler);
  _trackerTimer = setInterval(() => {
    const cur = state.player?.current || null;
    const key = _trackKey(cur);

    if (key !== _activeKey) {
      _resetActiveTrack(cur);
      return;
    }

    if (!cur) return;
    const snap = _activePlaybackSnapshot();
    if (!snap.isPlaying) return;

    _listenedSecs += 5;
  }, 5000);
}

export function stopPlayEventTracker() {
  if (_trackerTimer) {
    clearInterval(_trackerTimer);
    _trackerTimer = null;
  }
  if (_unloadHandler) {
    globalThis.window?.removeEventListener?.("beforeunload", _unloadHandler);
    _unloadHandler = null;
  }
  if (_deviceChangeHandler) {
    globalThis.navigator?.mediaDevices?.removeEventListener?.("devicechange", _deviceChangeHandler);
    _deviceChangeHandler = null;
  }
  _activeKey = "";
  _activeTrack = null;
  _listenedSecs = 0;
  _reported = false;
  _deviceChangeUntil = 0;
}

export async function flushScrobbleQueueNow() {
  try {
    const res = await api.post("/api/scrobble/flush", {});
    toast(`Scrobbling: ${res.sent || 0} enviados, ${res.remaining || 0} pendientes`);
    return res;
  } catch (err) {
    toast(err.message || "Error al enviar cola de scrobbling");
    return null;
  }
}
