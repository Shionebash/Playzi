import { api } from "../api.js";
import { _partyIsGuest } from "../party.js";
import { $, state } from "../state.js";
import { _extractYtVideoId, escapeHtml } from "../utils.js";

const _CATEGORY_COLORS = {
  sponsor: "#00d400",
  selfpromo: "#ffff00",
  interaction: "#cc00ff",
  intro: "#00ffff",
  outro: "#0202ed",
  preview: "#008fd6",
  music_offtopic: "#ff9900",
  filler: "#7300ff",
};

const _CATEGORY_LABELS = {
  sponsor: "Patrocinio",
  selfpromo: "Autopromoción",
  interaction: "Recordatorio",
  intro: "Intro",
  outro: "Outro",
  preview: "Resumen",
  music_offtopic: "Sección sin música",
  filler: "Relleno",
};

const _sb = {
  videoId: "",
  segments: [],
  skippedUuids: new Set(),
  undoTimer: null,
};

export function clearSponsorBlock() {
  _sb.videoId = "";
  _sb.segments = [];
  _sb.skippedUuids.clear();
  _removeMarkers();
  _hideUndoToast();
}

function _removeMarkers() {
  document.querySelectorAll(".sb-marker").forEach((el) => el.remove());
}

function _hideUndoToast() {
  if (_sb.undoTimer) {
    clearTimeout(_sb.undoTimer);
    _sb.undoTimer = null;
  }
  const existing = document.getElementById("sbUndoToast");
  if (existing) existing.remove();
}

function _showUndoToast(seg, seekFn) {
  _hideUndoToast();
  const label = _CATEGORY_LABELS[seg.category] || seg.category;
  const el = document.createElement("div");
  el.id = "sbUndoToast";
  el.className = "sb-undo-toast";
  el.innerHTML = `
    <span>Saltado: <strong>${escapeHtml(label)}</strong></span>
    <button type="button" class="btn btn-ghost btn-sm" id="sbUndoBtn">Deshacer</button>
  `;
  document.body.appendChild(el);
  const btn = document.getElementById("sbUndoBtn");
  if (btn) {
    btn.onclick = () => {
      _hideUndoToast();
      try { seekFn(seg.startSecs); } catch (_) {}
    };
  }
  _sb.undoTimer = setTimeout(_hideUndoToast, 5500);
}

export async function loadSponsorBlockForItem(item) {
  clearSponsorBlock();
  if (state.offlineMode || state.config?.sponsorblockEnabled === false) return;
  if (!item?.url || item.isLocal) return;
  const vid = _extractYtVideoId(item.url);
  if (!vid) return;
  _sb.videoId = vid;
  try {
    const data = await api.get(`/api/sponsorblock/${encodeURIComponent(vid)}`);
    if (_sb.videoId !== vid) return;
    _sb.segments = Array.isArray(data?.segments) ? data.segments : [];
    const dur = _getActiveDuration();
    if (dur > 0) renderSponsorBlockMarkers(dur);
  } catch (_) {}
}

function _getActiveDuration() {
  const vjs = state.player.vjs;
  if (vjs && !vjs.isDisposed()) {
    const d = Number(vjs.duration() || 0);
    if (d > 0) return d;
  }
  const audio = document.getElementById("webPlayerAudio");
  if (audio && Number.isFinite(audio.duration) && audio.duration > 0) {
    return audio.duration;
  }
  return 0;
}

export function renderSponsorBlockMarkers(duration) {
  _removeMarkers();
  const dur = Number(duration);
  if (!Number.isFinite(dur) || dur <= 0 || !_sb.segments.length) return;
  const holders = [
    document.querySelector(".vjs-progress-holder"),
    $("#musicProgressWrap"),
  ].filter(Boolean);

  for (const holder of holders) {
    for (const seg of _sb.segments) {
      const leftPct = Math.max(0, Math.min(100, (seg.startSecs / dur) * 100));
      const widthPct = Math.max(0.4, Math.min(100 - leftPct, ((seg.endSecs - seg.startSecs) / dur) * 100));
      const marker = document.createElement("div");
      marker.className = "sb-marker";
      marker.style.left = `${leftPct}%`;
      marker.style.width = `${widthPct}%`;
      marker.style.background = _CATEGORY_COLORS[seg.category] || "#00d400";
      marker.title = `SponsorBlock: ${_CATEGORY_LABELS[seg.category] || seg.category}`;
      holder.appendChild(marker);
    }
  }
}

export function checkSponsorBlockTime(currentTime, seekFn) {
  if (!_sb.segments.length || state.config?.sponsorblockEnabled === false) return;
  if (_partyIsGuest()) return;
  const t = Number(currentTime);
  if (!Number.isFinite(t)) return;
  for (const seg of _sb.segments) {
    if (_sb.skippedUuids.has(seg.uuid)) continue;
    if (t >= seg.startSecs && t < seg.endSecs - 0.5) {
      _sb.skippedUuids.add(seg.uuid);
      try {
        seekFn(seg.endSecs);
        _showUndoToast(seg, seekFn);
      } catch (_) {}
      break;
    }
  }
}
