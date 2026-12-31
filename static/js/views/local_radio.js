import { api } from "../api.js";
import { PLAYER_ICONS } from "../icons.js";
import { openWatchQueue } from "../player/engine.js";
import { notifyMascotSessionEvent } from "../companion/mascot.js";
import { state } from "../state.js";
import { _formatTime, escapeHtml, thumbSrc, toast } from "../utils.js";

let _radioData = null;
let _radioError = "";
let _radioLoading = false;
let _radioRevision = 0;
let _expandedPanel = null; // null | "radio" | "rediscovery"

function _toQueueEntry(item) {
  const videoId = String(item?.videoId || "").trim();
  const durSecs = Number(item?.durationSecs || item?.duration || 0);
  const hasDur = Number.isFinite(durSecs) && durSecs > 0;
  const rawText = String(item?.durationText || "").trim();
  return {
    id: videoId || String(item?.itemKey || ""),
    videoId,
    title: String(item?.title || ""),
    channel: String(item?.channel || ""),
    url: String(item?.url || (videoId ? `https://www.youtube.com/watch?v=${videoId}` : "")),
    thumbnail: String(item?.thumbUrl || ""),
    duration: hasDur ? Math.round(durSecs) : null,
    durationSecs: hasDur ? durSecs : 0,
    durationText: (rawText && rawText !== "--:--") ? rawText : (hasDur ? _formatTime(durSecs) : ""),
    source: "music",
  };
}

function _getRoot() {
  return document.getElementById("local-radio-root") || document.querySelector("#local-radio-root");
}

function _paintRoot() {
  const root = _getRoot();
  if (root) root.innerHTML = localRadioSectionHtml();
}

function _renderRadioRow(item, index) {
  const thumb = item.thumbUrl ? thumbSrc(item.thumbUrl) : "";
  const feedback = item.feedback || null;
  const itemKey = escapeHtml(item.itemKey || "");
  const artistKey = escapeHtml(item.artistKey || "");
  return `
    <li class="local-radio-row" data-item-key="${itemKey}">
      ${thumb ? `<img class="local-radio-thumb" src="${escapeHtml(thumb)}" alt="" loading="lazy" data-hide-on-error="1">` : `<div class="local-radio-thumb local-radio-thumb--fallback" aria-hidden="true">${PLAYER_ICONS.lyrics(16)}</div>`}
      <div class="local-radio-info">
        <div class="local-radio-title">${escapeHtml(item.title || "Sin título")}</div>
        <div class="local-radio-channel">${escapeHtml(item.channel || "Desconocido")}</div>
        ${item.reason ? `<div class="local-radio-reason">${escapeHtml(item.reason)}</div>` : ""}
      </div>
      <div class="local-radio-actions">
        <button class="btn btn-primary btn-sm btn-with-ico" type="button" data-radio="play" data-index="${index}">${PLAYER_ICONS.play(14)}<span>Reproducir</span></button>
        <button class="btn btn-ghost btn-sm" type="button" data-radio="more" data-item-key="${itemKey}" data-artist-key="${artistKey}" aria-pressed="${feedback === "more"}">Más como esta</button>
        <button class="btn btn-ghost btn-sm" type="button" data-radio="less" data-item-key="${itemKey}" data-artist-key="${artistKey}" aria-pressed="${feedback === "less"}">Menos como esta</button>
        <button class="btn btn-ghost btn-sm" type="button" data-radio="exclude" data-item-key="${itemKey}" data-artist-key="${artistKey}">Excluir</button>
      </div>
    </li>
  `;
}

function _renderRediscoveryRow(item, index) {
  const thumb = item.thumbUrl ? thumbSrc(item.thumbUrl) : "";
  return `
    <li class="local-radio-row" data-item-key="${escapeHtml(item.itemKey || "")}">
      ${thumb ? `<img class="local-radio-thumb" src="${escapeHtml(thumb)}" alt="" loading="lazy" data-hide-on-error="1">` : `<div class="local-radio-thumb local-radio-thumb--fallback" aria-hidden="true">${PLAYER_ICONS.lyrics(16)}</div>`}
      <div class="local-radio-info">
        <div class="local-radio-title">${escapeHtml(item.title || "Sin título")}</div>
        <div class="local-radio-channel">${escapeHtml(item.channel || "Desconocido")}</div>
        ${item.reason ? `<div class="local-radio-reason">${escapeHtml(item.reason)}</div>` : ""}
      </div>
      <div class="local-radio-actions">
        <button class="btn btn-primary btn-sm btn-with-ico" type="button" data-radio="play-rediscovery" data-index="${index}">${PLAYER_ICONS.play(14)}<span>Reproducir</span></button>
      </div>
    </li>
  `;
}

function _collageHtml(items) {
  const thumbs = [];
  const seen = new Set();
  for (const item of items) {
    const src = item?.thumbUrl ? thumbSrc(item.thumbUrl) : "";
    if (!src || seen.has(src)) continue;
    seen.add(src);
    thumbs.push(src);
    if (thumbs.length >= 4) break;
  }
  if (!thumbs.length) {
    return `<div class="smart-playlist-collage smart-playlist-collage--empty" aria-hidden="true">${PLAYER_ICONS.musicNote(26)}</div>`;
  }
  return `<div class="smart-playlist-collage" aria-hidden="true">${thumbs.map((src) => `<img src="${escapeHtml(src)}" alt="" loading="lazy" data-hide-on-error="1">`).join("")}</div>`;
}

export function localRadioSectionHtml() {
  const data = _radioData;
  const title = data?.title || "Tu radio local";
  const learningPaused = Boolean(data?.learningPaused);
  const items = Array.isArray(data?.items) ? data.items : [];
  const rediscovery = data?.rediscovery || null;
  const rediscoveryItems = Array.isArray(rediscovery?.items) ? rediscovery.items : [];
  const weekKey = rediscovery?.weekKey ? String(rediscovery.weekKey) : "";
  const radioOpen = _expandedPanel === "radio";
  const rediscoveryOpen = _expandedPanel === "rediscovery" && Boolean(rediscovery);

  const radioSubtitle = _radioLoading && !data
    ? "Preparando tu radio local..."
    : items.length
      ? `${items.length} pistas · Aprendizaje local`
      : "Aún sin pistas suficientes";

  return `
    <section class="local-radio-shelf" aria-label="Playlists inteligentes">
      <article class="smart-playlist-card${radioOpen ? " is-open" : ""}">
        ${_collageHtml(items)}
        <div class="smart-playlist-meta">
          <span class="smart-playlist-badge">Auto-actualizable</span>
          <h2 class="smart-playlist-title">${escapeHtml(title)}</h2>
          <p class="smart-playlist-sub">${escapeHtml(radioSubtitle)}</p>
          <div class="smart-playlist-actions">
            <button class="btn btn-primary btn-sm btn-with-ico" type="button" data-radio="play-all"${items.length ? "" : " disabled"}>${PLAYER_ICONS.play(14)}<span>Reproducir</span></button>
            <button class="btn btn-subtle btn-sm" type="button" data-radio="open-radio" aria-expanded="${radioOpen}">${radioOpen ? "Ocultar" : "Ver pistas"}</button>
          </div>
        </div>
      </article>
      ${rediscovery ? `
        <article class="smart-playlist-card${rediscoveryOpen ? " is-open" : ""}">
          ${_collageHtml(rediscoveryItems)}
          <div class="smart-playlist-meta">
            <span class="smart-playlist-badge">${escapeHtml(weekKey || "Semanal")}</span>
            <h2 class="smart-playlist-title">Redescubrimiento semanal</h2>
            <p class="smart-playlist-sub">${escapeHtml(`${rediscoveryItems.length} pistas para redescubrir`)}</p>
            <div class="smart-playlist-actions">
              <button class="btn btn-primary btn-sm btn-with-ico" type="button" data-radio="play-rediscovery-all"${rediscoveryItems.length ? "" : " disabled"}>${PLAYER_ICONS.play(14)}<span>Reproducir</span></button>
              <button class="btn btn-subtle btn-sm" type="button" data-radio="open-rediscovery" aria-expanded="${rediscoveryOpen}">${rediscoveryOpen ? "Ocultar" : "Ver pistas"}</button>
            </div>
          </div>
        </article>
      ` : ""}
    </section>
    ${_radioError ? `<p class="local-radio-status" role="alert">${escapeHtml(_radioError)}</p>` : ""}
    ${radioOpen ? `
      <section class="local-radio-drawer" aria-label="Pistas de tu radio local">
        <div class="local-radio-hdr">
          <div class="local-radio-heading">
            <h3 class="section-title">${escapeHtml(title)}</h3>
            <p class="local-radio-note">Aprendizaje local en este equipo · Borrar preferencias inferidas conserva tus favoritos.</p>
          </div>
          <div class="local-radio-controls">
            <button class="btn btn-ghost btn-sm" type="button" data-radio="toggle-learning" aria-pressed="${learningPaused}">
              ${learningPaused ? "Reanudar aprendizaje" : "Pausar aprendizaje"}
            </button>
            <button class="btn btn-ghost btn-sm" type="button" data-radio="reset-learning">Borrar preferencias inferidas</button>
            <button class="btn btn-subtle btn-sm" type="button" data-radio="close-panel">Cerrar</button>
          </div>
        </div>
        ${_radioLoading && !data ? `<p class="local-radio-status">Preparando tu radio local...</p>` : ""}
        ${items.length
          ? `<ul class="local-radio-list">${items.map(_renderRadioRow).join("")}</ul>`
          : (!_radioLoading && !_radioError ? `<p class="local-radio-status">Aún no hay suficientes escuchas para armar tu radio. Reproduce música o guarda favoritos para empezar.</p>` : "")}
      </section>
    ` : ""}
    ${rediscoveryOpen ? `
      <section class="local-radio-drawer" aria-label="Pistas de redescubrimiento semanal">
        <div class="local-radio-hdr">
          <div class="local-radio-heading">
            <h3 class="section-title">Redescubrimiento semanal ${weekKey ? `<span class="local-radio-week">${escapeHtml(weekKey)}</span>` : ""}</h3>
            <p class="local-radio-note">Pistas que disfrutaste antes y llevas tiempo sin escuchar.</p>
          </div>
          <div class="local-radio-controls">
            <button class="btn btn-ghost btn-sm" type="button" data-radio="save-rediscovery">Guardar copia como playlist</button>
            <button class="btn btn-subtle btn-sm" type="button" data-radio="close-panel">Cerrar</button>
          </div>
        </div>
        ${rediscoveryItems.length
          ? `<ul class="local-radio-list">${rediscoveryItems.map(_renderRediscoveryRow).join("")}</ul>`
          : `<p class="local-radio-status">No hay recomendaciones de redescubrimiento para esta semana.</p>`}
      </section>
    ` : ""}
  `;
}

export function acceptDjRadioUpdate(payload) {
  _radioRevision++;
  _radioLoading = false;
  _radioError = "";
  _radioData = payload;
  _paintRoot();
}

export async function refreshLocalRadio() {
  const rev = ++_radioRevision;
  _radioLoading = true;
  _radioError = "";
  _paintRoot();
  try {
    const data = await api.get("/api/music/local-radio");
    if (rev !== _radioRevision) return null;
    _radioData = data;
    return data;
  } catch (err) {
    if (rev !== _radioRevision) return null;
    _radioError = err?.message || "No se pudo cargar tu radio local.";
    return null;
  } finally {
    if (rev === _radioRevision) {
      _radioLoading = false;
      _paintRoot();
    }
  }
}

export async function playLocalRadioNow() {
  if (!_radioData || !Array.isArray(_radioData.items) || !_radioData.items.length) {
    await refreshLocalRadio();
  }
  const entries = (_radioData?.items || []).map(_toQueueEntry);
  if (!entries.length) {
    return { ok: false, count: 0, firstTrack: null };
  }
  await openWatchQueue(entries, 0, "music");
  return { ok: true, count: entries.length, firstTrack: entries[0] };
}

export async function playRediscoveryNow() {
  if (!_radioData || !Array.isArray(_radioData.rediscovery?.items)) {
    await refreshLocalRadio();
  }
  const entries = (_radioData?.rediscovery?.items || []).map(_toQueueEntry);
  if (!entries.length) {
    return { ok: false, count: 0, firstTrack: null };
  }
  await openWatchQueue(entries, 0, "music");
  return { ok: true, count: entries.length, firstTrack: entries[0] };
}

async function _handleRadioAction(button) {
  const action = button.dataset.radio;
  if (!action) return;

  if (action === "open-radio") {
    _expandedPanel = _expandedPanel === "radio" ? null : "radio";
    _paintRoot();
    return;
  }
  if (action === "open-rediscovery") {
    _expandedPanel = _expandedPanel === "rediscovery" ? null : "rediscovery";
    _paintRoot();
    return;
  }
  if (action === "close-panel") {
    _expandedPanel = null;
    _paintRoot();
    return;
  }

  if (action === "play-all") {
    const entries = (_radioData?.items || []).map(_toQueueEntry);
    if (entries.length) await openWatchQueue(entries, 0, "music");
    return;
  }
  if (action === "play") {
    const entries = (_radioData?.items || []).map(_toQueueEntry);
    const idx = Number(button.dataset.index || 0);
    if (entries[idx]) await openWatchQueue(entries, idx, "music");
    return;
  }
  if (action === "play-rediscovery-all") {
    const entries = (_radioData?.rediscovery?.items || []).map(_toQueueEntry);
    if (entries.length) await openWatchQueue(entries, 0, "music");
    return;
  }
  if (action === "play-rediscovery") {
    const entries = (_radioData?.rediscovery?.items || []).map(_toQueueEntry);
    const idx = Number(button.dataset.index || 0);
    if (entries[idx]) await openWatchQueue(entries, idx, "music");
    return;
  }

  if (action === "more" || action === "less" || action === "exclude" || action === "clear") {
    const updated = await api.post("/api/music/local-radio/feedback", {
      itemKey: button.dataset.itemKey || "",
      artistKey: button.dataset.artistKey || "",
      signal: action,
    });
    _radioRevision += 1;
    _radioData = updated;
    _radioError = "";
    _paintRoot();
    const labels = {
      more: "Mostraremos más pistas similares.",
      less: "Mostraremos menos pistas similares.",
      exclude: "Pista excluida de tu radio local.",
      clear: "Preferencia eliminada.",
    };
    toast(labels[action] || "Preferencia actualizada.");
    if (action === "more") notifyMascotSessionEvent("favorite");
    return;
  }

  if (action === "toggle-learning") {
    const paused = !Boolean(_radioData?.learningPaused);
    const updated = await api.post("/api/music/local-radio/learning", { paused });
    _radioRevision += 1;
    _radioData = updated;
    _radioError = "";
    _paintRoot();
    toast(paused ? "Aprendizaje en pausa." : "Aprendizaje reanudado.");
    return;
  }

  if (action === "reset-learning") {
    const updated = await api.post("/api/music/local-radio/reset", {});
    _radioRevision += 1;
    _radioData = updated;
    _radioError = "";
    _paintRoot();
    toast("Preferencias inferidas borradas (tus favoritos se conservan).");
    return;
  }

  if (action === "save-rediscovery") {
    const res = await api.post("/api/music/rediscovery/save-playlist", {});
    const pls = await api.get("/api/playlists");
    if (Array.isArray(pls?.items)) {
      state.playlists = pls.items;
    } else if (Array.isArray(pls)) {
      state.playlists = pls;
    }
    toast(`Playlist guardada: ${res?.playlist?.name || "Redescubrimiento semanal"}`);
    notifyMascotSessionEvent("favorite");
  }
}

document.addEventListener("click", (event) => {
  const button = event.target?.closest?.("[data-radio]");
  if (!button) return;
  button.disabled = true;
  _handleRadioAction(button)
    .catch((err) => toast(err?.message || "No se pudo completar la acción."))
    .finally(() => {
      button.disabled = false;
    });
});
