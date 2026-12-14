import { api } from "../api.js";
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
      <span class="section-title">Playzi Wrapped</span>
    </div>
    <p class="meta">Calculando estadísticas locales desde SQLite...</p>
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
          <span class="section-title">Playzi Wrapped</span>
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
      <span class="section-title">Playzi Wrapped</span>
      <div style="display:flex;gap:6px;align-items:center;flex-wrap:wrap">
        ${RANGES.map((r) => `
          <button type="button" class="btn ${r.id === _currentRange ? "btn-primary" : "btn-ghost"} btn-sm" data-stats-range="${r.id}">${r.label}</button>
        `).join("")}
        <button type="button" class="btn btn-ghost btn-sm" data-stats-refresh title="Actualizar">↺</button>
      </div>
    </div>

    <div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(160px,1fr));gap:12px;margin-bottom:18px">
      <div class="config-panel" style="padding:14px">
        <div class="meta">Tiempo escuchado</div>
        <div style="font-size:24px;font-weight:800;margin-top:4px">${escapeHtml(_formatHoursMinutes(stats.totalMinutes))}</div>
      </div>
      <div class="config-panel" style="padding:14px">
        <div class="meta">Reproducciones</div>
        <div style="font-size:24px;font-weight:800;margin-top:4px">${Number(stats.totalPlays || 0).toLocaleString()}</div>
      </div>
      <div class="config-panel" style="padding:14px">
        <div class="meta">Racha actual</div>
        <div style="font-size:24px;font-weight:800;margin-top:4px">${Number(stats.streakDays || 0)} ${Number(stats.streakDays) === 1 ? "día" : "días"}</div>
      </div>
      <div class="config-panel" style="padding:14px">
        <div class="meta">Artistas / Canciones</div>
        <div style="font-size:24px;font-weight:800;margin-top:4px">${Number(stats.uniqueArtists || 0)} · ${Number(stats.uniqueTracks || 0)}</div>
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
          <div class="queue-item" style="cursor:${t.url ? "pointer" : "default"}" ${t.url ? `data-wrapped-play="${idx}"` : ""}>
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
          <div class="queue-item">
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
    row.addEventListener("click", () => {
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
    });
  });
}

// ── Automatic Play-Event + Scrobble Tracker ──────────────────────────────────
let _trackerTimer = null;
let _activeKey = "";
let _activeTrack = null;
let _listenedSecs = 0;
let _reported = false;

function _activeMediaElement() {
  const audio = document.getElementById("webPlayerAudio");
  if (audio && !audio.paused && audio.currentTime > 0) return audio;
  const video = document.querySelector("#view-watch video");
  if (video && !video.paused && video.currentTime > 0) return video;
  return audio || video || null;
}

function _sendEvent(track, listenedSecs, durationSecs, completed) {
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
    sourceContext: String(track.source || state.view || ""),
  };
  api.post("/api/stats/play-event", payload).catch(() => {});
  _cachedStats = null;
}

export function startPlayEventTracker() {
  if (_trackerTimer) return;
  _trackerTimer = setInterval(() => {
    const cur = state.player?.current;
    const key = cur ? String(cur.url || cur.id || cur.title || "") : "";

    if (key !== _activeKey) {
      if (_activeTrack && !_reported && _listenedSecs >= 20) {
        _sendEvent(_activeTrack, _listenedSecs, Number(_activeTrack.duration || 0), false);
      }
      _activeKey = key;
      _activeTrack = cur ? { ...cur } : null;
      _listenedSecs = 0;
      _reported = false;
      return;
    }

    if (!cur) return;
    const media = _activeMediaElement();
    const isPlaying = media ? !media.paused : Boolean(state.player?.playing);
    if (!isPlaying) return;

    _listenedSecs += 5;
    const dur = Number(media?.duration || cur.duration || 0);
    const threshold = dur >= 60 ? Math.min(240, Math.max(30, dur * 0.5)) : 30;

    if (!_reported && _listenedSecs >= threshold) {
      _reported = true;
      _sendEvent(cur, _listenedSecs, dur, dur > 0 && _listenedSecs >= dur * 0.85);
    }
  }, 5000);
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
