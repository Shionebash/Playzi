import { api } from "../api.js";
import { $, state } from "../state.js";
import { escapeHtml } from "../utils.js";

const _lyrics = {
  key: "",
  loading: false,
  data: null,
  activeIdx: -1,
  userScrolledUntil: 0,
};

export function clearLyrics() {
  _lyrics.key = "";
  _lyrics.loading = false;
  _lyrics.data = null;
  _lyrics.activeIdx = -1;
  renderLyricsPanel();
  _notifyLyricChange();
}

export function hasFoundLyrics() {
  return Boolean(_lyrics.data?.found);
}

export function getActiveLyricState() {
  const d = _lyrics.data;
  if (!d || !d.found || !d.synced || !Array.isArray(d.lines) || !d.lines.length) {
    return {
      found: Boolean(d?.found),
      synced: false,
      activeIdx: -1,
      text: "",
      nextText: "",
    };
  }
  const idx = _lyrics.activeIdx;
  const current = idx >= 0 && idx < d.lines.length ? String(d.lines[idx]?.text || "") : "";
  const next = idx + 1 >= 0 && idx + 1 < d.lines.length ? String(d.lines[idx + 1]?.text || "") : "";
  return {
    found: true,
    synced: true,
    activeIdx: idx,
    text: current,
    nextText: next,
  };
}

function _notifyLyricChange() {
  try {
    window.dispatchEvent(new CustomEvent("playzi-lyric-change", { detail: getActiveLyricState() }));
  } catch (_) {}
}

export async function loadLyricsForItem(item, durationSecs = null) {
  const title = String(item?.title || "").trim();
  const artist = String(item?.channel || "").trim();
  const key = `${title}|${artist}`;
  if (!title) {
    clearLyrics();
    return;
  }
  if (_lyrics.key === key && (_lyrics.data || _lyrics.loading)) {
    renderLyricsPanel();
    return;
  }
  _lyrics.key = key;
  _lyrics.loading = true;
  _lyrics.data = null;
  _lyrics.activeIdx = -1;
  renderLyricsPanel();

  try {
    const durParam = Number.isFinite(Number(durationSecs)) && Number(durationSecs) > 0
      ? `&duration=${encodeURIComponent(Math.round(Number(durationSecs)))}`
      : "";
    const offlineParam = state.offlineMode ? "&offline=1" : "";
    const data = await api.get(
      `/api/lyrics?title=${encodeURIComponent(title)}&artist=${encodeURIComponent(artist)}${durParam}${offlineParam}`
    );
    if (_lyrics.key !== key) return;
    _lyrics.data = data;
  } catch (_) {
    if (_lyrics.key !== key) return;
    _lyrics.data = { found: false, synced: false, lines: [], plainLyrics: null };
  } finally {
    if (_lyrics.key === key) {
      _lyrics.loading = false;
      renderLyricsPanel();
      _notifyLyricChange();
    }
  }
}

export function renderLyricsPanel() {
  const box = $("#watch-lyrics");
  if (!box) return;
  if (_lyrics.loading) {
    box.innerHTML = `<div class="lyrics-empty">Buscando letras...</div>`;
    return;
  }
  const d = _lyrics.data;
  if (!d || !d.found) {
    box.innerHTML = `<div class="lyrics-empty">${state.offlineMode ? "Modo Offline: letras no disponibles." : "No se encontraron letras para esta pista."}</div>`;
    return;
  }
  if (d.synced && Array.isArray(d.lines) && d.lines.length) {
    box.innerHTML = `
      <div class="lyrics-list" id="lyricsScrollList">
        ${d.lines.map((line, i) => `
          <button type="button" class="lyrics-line${i === _lyrics.activeIdx ? " is-active" : ""}" data-lyric-idx="${i}" data-lyric-seek="${line.timeSecs}">
            ${escapeHtml(line.text || "♪")}
          </button>
        `).join("")}
      </div>`;
    const list = $("#lyricsScrollList");
    if (list) {
      list.addEventListener("wheel", () => { _lyrics.userScrolledUntil = Date.now() + 4500; }, { passive: true });
      list.addEventListener("touchmove", () => { _lyrics.userScrolledUntil = Date.now() + 4500; }, { passive: true });
    }
    return;
  }
  if (d.plainLyrics) {
    box.innerHTML = `<div class="lyrics-plain">${escapeHtml(d.plainLyrics)}</div>`;
    return;
  }
  box.innerHTML = `<div class="lyrics-empty">Sin letras disponibles.</div>`;
}

export function syncLyricsTime(currentTime) {
  const d = _lyrics.data;
  if (!d || !d.synced || !Array.isArray(d.lines) || !d.lines.length) return;
  const t = Number(currentTime);
  if (!Number.isFinite(t)) return;

  let idx = -1;
  for (let i = 0; i < d.lines.length; i++) {
    if (d.lines[i].timeSecs <= t + 0.15) idx = i;
    else break;
  }
  if (idx === _lyrics.activeIdx) return;
  _lyrics.activeIdx = idx;
  _notifyLyricChange();

  const list = $("#lyricsScrollList");
  if (!list) return;
  const prev = list.querySelector(".lyrics-line.is-active");
  if (prev) prev.classList.remove("is-active");
  if (idx >= 0) {
    const next = list.querySelector(`[data-lyric-idx="${idx}"]`);
    if (next) {
      next.classList.add("is-active");
      if (Date.now() > _lyrics.userScrolledUntil) {
        try {
          const reduced = Boolean(window.matchMedia?.("(prefers-reduced-motion: reduce)")?.matches)
            || document.body.matches(".no-animations, .perf-lite");
          next.scrollIntoView({ block: "center", behavior: reduced ? "auto" : "smooth" });
        } catch (_) {}
      }
    }
  }
}
