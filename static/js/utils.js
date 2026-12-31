import { api } from "./api.js";
import { _itemToQueueEntry } from "./player/engine.js";
import { $, IS_TAURI, state } from "./state.js";
import { _ambientClear, _ambientDrawImage } from "./theme.js";

export function escapeHtml(value) {
  return String(value ?? "").replace(/[&<>"']/g, (ch) => ({
    "&": "&amp;",
    "<": "&lt;",
    ">": "&gt;",
    '"': "&quot;",
    "'": "&#039;",
  }[ch]));
}

export function normalizeThumbUrl(url) {
  const value = String(url || "").trim();
  if (!value) return "";
  if (value.startsWith("//")) return `https:${value}`;
  return value;
}

export function upgradeThumbUrl(url, preferMaxRes = false) {
  const normalized = normalizeThumbUrl(url);
  if (!normalized) return "";
  // Upgrade tiny YouTube Music / Google Photos square thumbnails (e.g. =w120-h120-l90-rj)
  if (/googleusercontent\.com\//i.test(normalized)) {
    const target = preferMaxRes ? 800 : 544;
    const upgradedWH = normalized.replace(/=w(\d+)-h(\d+)([^&]*)$/i, (match, w, h, tail) => {
      const wn = Number(w);
      const hn = Number(h);
      if (wn === hn && wn > 0 && wn < target) {
        return `=w${target}-h${target}${tail}`;
      }
      return match;
    });
    if (upgradedWH !== normalized) return upgradedWH;
    return normalized.replace(/=s(\d+)([^&]*)$/i, (match, s, tail) => {
      const sn = Number(s);
      if (sn > 0 && sn < target) return `=s${target}${tail}`;
      return match;
    });
  }
  // For large player covers, prefer maxresdefault.jpg over hqdefault/mqdefault/sddefault
  if (preferMaxRes && /ytimg\.com\/vi\/[A-Za-z0-9_-]{11}\//i.test(normalized)) {
    return normalized.replace(/\/(hqdefault|mqdefault|sddefault|default)\.jpg(\?.*)?$/i, "/maxresdefault.jpg");
  }
  return normalized;
}

export function thumbSrc(url, preferMaxRes = false) {
  const normalized = upgradeThumbUrl(url, preferMaxRes);
  if (!normalized) return "";
  if (normalized.startsWith("/") && !normalized.startsWith("//")) return normalized;
  if (IS_TAURI) {
    const isHttpLocal = location.protocol === "http:" && (location.hostname.endsWith("localhost") || location.hostname === "127.0.0.1");
    const base = isHttpLocal
      ? "http://playzi-thumb.localhost/"
      : "playzi-thumb://localhost/";
    return `${base}?url=${encodeURIComponent(normalized)}`;
  }
  return `/api/thumbnail?url=${encodeURIComponent(normalized)}`;
}

export function thumbAttrs(url, eager = false) {
  const rawUrl = upgradeThumbUrl(url, false);
  const origUrl = normalizeThumbUrl(url);
  return `src="${escapeHtml(thumbSrc(rawUrl))}" data-thumb-url="${escapeHtml(rawUrl)}" data-thumb-orig="${escapeHtml(origUrl)}" data-thumb-fallback="1" alt="" loading="${eager ? "eager" : "lazy"}" referrerpolicy="no-referrer"`;
}

export function fallbackThumb(img) {
  const raw = normalizeThumbUrl(img.dataset.thumbUrl || "");
  const orig = normalizeThumbUrl(img.dataset.thumbOrig || "");
  const steps = [
    ["/maxresdefault.jpg", "/sddefault.jpg"],
    ["/sddefault.jpg", "/hqdefault.jpg"],
    ["/hqdefault.jpg", "/mqdefault.jpg"],
    ["/mqdefault.jpg", "/default.jpg"],
  ];
  for (const [from, to] of steps) {
    if (raw.includes(from)) {
      const next = raw.replace(from, to);
      img.dataset.thumbUrl = next;
      img.src = thumbSrc(next, false);
      return;
    }
  }
  if (orig && orig !== raw) {
    img.dataset.thumbUrl = orig;
    img.dataset.thumbOrig = "";
    img.src = thumbSrc(orig, false);
    return;
  }
  if (img.id === "musicArt") {
    img.style.display = "none";
    const f = document.getElementById("musicArtFallback");
    if (f) f.style.display = "";
    _ambientClear();
    return;
  }
  if (img.dataset.playlistCoverUrl || img.dataset.playlistCoverId) {
    img.dispatchEvent(new CustomEvent("playzi:playlist-cover-error", {
      bubbles: true,
      detail: {
        id: img.dataset.playlistCoverId || "",
        url: img.dataset.playlistCoverUrl || "",
      },
    }));
    return;
  }
  img.remove();
}

export function onMusicArtLoad(img) {
  const raw = normalizeThumbUrl(img.dataset.thumbUrl || "");
  // YouTube returns a 120x90 grey placeholder with HTTP 200 when maxresdefault.jpg does not exist
  if (raw.includes("/maxresdefault.jpg") && img.naturalWidth > 0 && img.naturalWidth <= 120) {
    fallbackThumb(img);
    return;
  }
  _ambientDrawImage(img);
}

export function isUrl(value) {
  return /(youtube\.com|youtu\.be|music\.youtube\.com)/i.test(value || "");
}

export function extractYoutubeVideoId(url) {
  const m = /(?:(?:^|[?&])v=|youtu\.be\/|\/(?:shorts|live|embed)\/)([A-Za-z0-9_-]{11})(?:$|[?&#/])/i.exec(String(url || ""));
  return m ? m[1] : "";
}

export function deriveThumbnail(url) {
  const id = extractYoutubeVideoId(url);
  return id ? `https://i.ytimg.com/vi/${id}/hqdefault.jpg` : "";
}

function _extractYoutubePlaylistId(url) {
  const raw = String(url || "");
  if (extractYoutubeVideoId(raw)) return "";
  if (!/(?:youtube\.com|music\.youtube\.com)/i.test(raw)) return "";
  const m = /[?&]list=([A-Za-z0-9_-]+)/i.exec(raw);
  return m ? m[1] : "";
}

export function canonicalHistoryKey(item) {
  const candidate = String(item?.url || item?.target || "").trim();
  const vid = extractYoutubeVideoId(candidate);
  if (vid) return `yt:${vid}`;
  const listId = _extractYoutubePlaylistId(candidate);
  if (listId) return `ytpl:${listId}`;
  if (candidate) {
    const withoutFrag = candidate.split("#")[0].trim();
    const normalized = /^https?:\/\//i.test(withoutFrag)
      ? withoutFrag.replace(/\/+$/, "").toLowerCase()
      : withoutFrag.replace(/\\/g, "/").replace(/\/+$/, "").toLowerCase();
    if (normalized) return normalized;
  }
  const title = String(item?.title || "").trim();
  if (title) return `title:${title.toLowerCase()}`;
  return `id:${String(item?.id || "")}`;
}

function _isWeakHistoryTitle(title, url, target) {
  const t = String(title || "").trim();
  if (!t) return true;
  if (t.toLowerCase() === "sin titulo" || t.toLowerCase() === "sin título") return true;
  if (/^https?:\/\//i.test(t)) return true;
  if (url && t === String(url).trim()) return true;
  if (target && t === String(target).trim()) return true;
  return false;
}

export function isPlayableHistoryItem(item) {
  if (!item || typeof item !== "object") return false;
  const action = String(item.action || item.kind || "").trim().toLowerCase();
  if (action === "import") return false;
  const candidate = String(item.url || item.target || "").trim();
  if (!candidate) return false;
  if (/youtube\.com\/playlist\b/i.test(candidate) && !extractYoutubeVideoId(candidate)) return false;
  if (/(?:youtube\.com|music\.youtube\.com)/i.test(candidate) && /[?&]list=/i.test(candidate) && !extractYoutubeVideoId(candidate)) {
    return false;
  }
  return true;
}

export function dedupeHistoryItems(items) {
  if (!Array.isArray(items) || !items.length) return [];
  const out = [];
  const indexByKey = new Map();
  for (const raw of items) {
    if (!raw || typeof raw !== "object") continue;
    const key = canonicalHistoryKey(raw);
    const existingIdx = indexByKey.get(key);
    if (existingIdx === undefined) {
      const copy = { ...raw };
      indexByKey.set(key, out.length);
      out.push(copy);
    } else {
      const target = out[existingIdx];
      if (_isWeakHistoryTitle(target.title, target.url, target.target) && !_isWeakHistoryTitle(raw.title, raw.url, raw.target)) {
        target.title = raw.title;
      }
      if (!target.thumbnail && raw.thumbnail) target.thumbnail = raw.thumbnail;
      if (!target.channel && raw.channel) target.channel = raw.channel;
      if (!target.durationText && raw.durationText) target.durationText = raw.durationText;
      if (!target.url && raw.url) target.url = raw.url;
      if (!target.target && raw.target) target.target = raw.target;
      if (!target.player && raw.player) target.player = raw.player;
      if (!target.kind && raw.kind) target.kind = raw.kind;
    }
  }
  for (const item of out) {
    if (!item.thumbnail) {
      const derived = deriveThumbnail(item.url || item.target || "");
      if (derived) item.thumbnail = derived;
    }
  }
  return out;
}

export function toast(message, opts = {}) {
  const stack = $("#toast");
  if (!stack) return { close: () => {} };
  const normalized = typeof opts === "string" ? { type: opts } : (opts || {});
  const duration = Number.isFinite(normalized.duration) ? normalized.duration : 4200;
  const actionLabel = normalized.actionLabel || "";
  const onAction = typeof normalized.onAction === "function" ? normalized.onAction : null;
  const type = normalized.type || "";

  stack.classList.remove("hidden");

  while (stack.querySelectorAll(".toast-item:not(.is-closing)").length >= 3) {
    const oldest = stack.querySelector(".toast-item:not(.is-closing)");
    if (oldest) oldest.remove();
    else break;
  }

  const item = document.createElement("div");
  item.className = `toast-item${type ? ` toast-item--${type}` : ""}`;
  item.setAttribute("role", type === "err" || type === "error" ? "alert" : "status");

  const msgEl = document.createElement("span");
  msgEl.className = "toast-msg";
  msgEl.textContent = String(message ?? "");
  item.appendChild(msgEl);

  let timer = null;
  let closed = false;
  let remaining = duration;
  let startedAt = Date.now();

  const close = () => {
    if (closed) return;
    closed = true;
    clearTimeout(timer);
    item.classList.add("is-closing");
    setTimeout(() => item.remove(), 130);
  };

  if (actionLabel && onAction) {
    const actBtn = document.createElement("button");
    actBtn.type = "button";
    actBtn.className = "toast-action";
    actBtn.textContent = actionLabel;
    actBtn.addEventListener("click", () => {
      close();
      try { onAction(); } catch (_) {}
    });
    item.appendChild(actBtn);
  }

  const closeBtn = document.createElement("button");
  closeBtn.type = "button";
  closeBtn.className = "toast-close";
  closeBtn.setAttribute("aria-label", "Cerrar aviso");
  closeBtn.textContent = "×";
  closeBtn.addEventListener("click", close);
  item.appendChild(closeBtn);

  const schedule = (ms) => {
    clearTimeout(timer);
    if (ms <= 0) return;
    startedAt = Date.now();
    remaining = ms;
    timer = setTimeout(close, ms);
  };

  const pause = () => {
    if (closed || !timer) return;
    clearTimeout(timer);
    timer = null;
    remaining = Math.max(800, remaining - (Date.now() - startedAt));
  };

  item.addEventListener("pointerenter", pause);
  item.addEventListener("focusin", pause);
  item.addEventListener("pointerleave", () => { if (!closed && !item.contains(document.activeElement)) schedule(remaining); });
  item.addEventListener("focusout", () => { if (!closed && !item.matches(":hover")) schedule(remaining); });

  stack.appendChild(item);
  schedule(duration);
  return { close };
}

let _activeContextMenuClose = null;
let _activeContextMenuAnchor = null;

export function closeContextMenu({ restoreFocus = false } = {}) {
  if (_activeContextMenuClose) {
    const fn = _activeContextMenuClose;
    _activeContextMenuClose = null;
    _activeContextMenuAnchor = null;
    fn(restoreFocus);
  }
}

export function openContextMenu(anchorEl, items = []) {
  const wasSameAnchor = Boolean(anchorEl && _activeContextMenuAnchor === anchorEl);
  closeContextMenu({ restoreFocus: false });
  if (wasSameAnchor || !anchorEl || !Array.isArray(items) || !items.length) return;

  const popover = document.createElement("div");
  popover.className = "pz-menu-popover";
  popover.setAttribute("role", "menu");
  popover.style.position = "fixed";
  popover.style.left = "0px";
  popover.style.top = "0px";
  popover.style.visibility = "hidden";

  const focusableButtons = [];
  for (const it of items) {
    if (!it) continue;
    if (it.separator) {
      const sep = document.createElement("div");
      sep.className = "pz-menu-sep";
      sep.setAttribute("role", "separator");
      popover.appendChild(sep);
      continue;
    }
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = `pz-menu-item${it.danger ? " pz-menu-item--danger" : ""}`;
    btn.setAttribute("role", "menuitem");
    if (it.disabled) btn.disabled = true;
    btn.innerHTML = `${it.icon ? `<span class="pz-menu-ico" aria-hidden="true">${it.icon}</span>` : ""}<span>${escapeHtml(it.label || "")}</span>`;
    btn.addEventListener("click", (ev) => {
      ev.stopPropagation();
      if (it.disabled) return;
      closeContextMenu({ restoreFocus: false });
      if (typeof it.onSelect === "function") {
        it.onSelect();
      }
    });
    popover.appendChild(btn);
    if (!it.disabled) focusableButtons.push(btn);
  }

  document.body.appendChild(popover);

  const rect = anchorEl.getBoundingClientRect();
  const popRect = popover.getBoundingClientRect();
  const margin = 8;
  let left = rect.right - popRect.width;
  if (left < margin) left = Math.max(margin, rect.left);
  if (left + popRect.width > window.innerWidth - margin) {
    left = Math.max(margin, window.innerWidth - popRect.width - margin);
  }
  let top = rect.bottom + 4;
  if (top + popRect.height > window.innerHeight - margin) {
    const above = rect.top - popRect.height - 4;
    top = above >= margin ? above : Math.max(margin, window.innerHeight - popRect.height - margin);
  }
  popover.style.left = `${Math.round(left)}px`;
  popover.style.top = `${Math.round(top)}px`;
  popover.style.visibility = "visible";

  anchorEl.setAttribute("aria-expanded", "true");

  const onPointerDown = (ev) => {
    if (!popover.contains(ev.target) && !anchorEl.contains(ev.target)) {
      closeContextMenu({ restoreFocus: false });
    }
  };
  const onKeyDown = (ev) => {
    if (ev.key === "Escape") {
      ev.preventDefault();
      ev.stopPropagation();
      closeContextMenu({ restoreFocus: true });
      return;
    }
    if (!focusableButtons.length) return;
    const curIdx = focusableButtons.indexOf(document.activeElement);
    if (ev.key === "ArrowDown") {
      ev.preventDefault();
      focusableButtons[(curIdx + 1) % focusableButtons.length].focus();
    } else if (ev.key === "ArrowUp") {
      ev.preventDefault();
      focusableButtons[(curIdx - 1 + focusableButtons.length) % focusableButtons.length].focus();
    } else if (ev.key === "Home") {
      ev.preventDefault();
      focusableButtons[0].focus();
    } else if (ev.key === "End") {
      ev.preventDefault();
      focusableButtons[focusableButtons.length - 1].focus();
    }
  };
  const onResize = () => closeContextMenu({ restoreFocus: false });
  const onScroll = (ev) => {
    if (ev.target && popover.contains(ev.target)) return;
    closeContextMenu({ restoreFocus: false });
  };

  document.addEventListener("pointerdown", onPointerDown, true);
  document.addEventListener("keydown", onKeyDown, true);
  window.addEventListener("resize", onResize);
  window.addEventListener("scroll", onScroll, true);

  _activeContextMenuAnchor = anchorEl;
  _activeContextMenuClose = (restoreFocus) => {
    document.removeEventListener("pointerdown", onPointerDown, true);
    document.removeEventListener("keydown", onKeyDown, true);
    window.removeEventListener("resize", onResize);
    window.removeEventListener("scroll", onScroll, true);
    anchorEl.setAttribute("aria-expanded", "false");
    popover.remove();
    if (restoreFocus && typeof anchorEl.focus === "function") {
      try { anchorEl.focus(); } catch (_) {}
    }
  };

  if (focusableButtons.length) {
    focusableButtons[0].focus({ preventScroll: true });
  }
}

export function _formatTime(sec) {
  if (!isFinite(sec) || isNaN(sec) || sec < 0) return "0:00";
  const m = Math.floor(sec / 60);
  const s = Math.floor(sec % 60);
  return `${m}:${s.toString().padStart(2, "0")}`;
}

export function _isShort(item) {
  if (!item) return false;
  if (item.resultType === "short") return true;
  const url = String(item.url || item.target || "");
  if (/\/shorts\/[A-Za-z0-9_-]{11}/i.test(url)) return true;
  const durText = String(item.durationText || "").trim().toLowerCase();
  if (durText === "short" || durText === "shorts") return true;
  return false;
}

export function _shortsEnabled() {
  return Boolean(state.config?.showShorts);
}

export function _matchesQuery(item, q) {
  const hay = `${item.title || item.name || ""} ${item.channel || ""} ${item.collection || ""}`.toLowerCase();
  return hay.includes(q.toLowerCase());
}

export function _isRecommendedMix(item) {
  return item?.resultType === "mix"
    || item?.resultType === "playlist"
    || /[?&]list=/.test(String(item?.url || ""));
}

export function _resolveItemChannelUrl(item) {
  if (!item) return "";
  if (item.channelUrl) return item.channelUrl;
  if (item.sourceChannelId) {
    const ch = state.channels.find((c) => c.id === item.sourceChannelId);
    if (ch?.url) return ch.url;
  }
  const url = String(item.url || "");
  const isPlaylist = _isRecommendedMix(item);
  if (!isPlaylist && /(?:youtube\.com\/watch\?v=|youtu\.be\/)/i.test(url)) {
    return url;
  }
  return "";
}

function _isNonChannelPart(part) {
  const lower = String(part || "").trim().toLowerCase();
  if (!lower) return true;
  if ([
    "canción", "cancion", "song", "video", "vídeo", "episodio", "episode",
    "podcast", "álbum", "album", "sencillo", "single", "ep",
  ].includes(lower)) return true;
  if (/^\d{1,2}:\d{2}(:\d{2})?$/.test(lower)) return true;
  if (/^\d{4}$/.test(lower)) return true;
  if (/(visualizaciones|visualización|vistas|views|reproducciones|plays|listeners|oyentes)/i.test(lower)) {
    return true;
  }
  return false;
}

function _splitChannelMeta(raw) {
  const text = String(raw || "").trim();
  if (!text) return { prefix: "", name: "", suffix: "" };
  const parts = text.split(/\s*[•·]\s*/).map((s) => s.trim()).filter(Boolean);
  if (parts.length <= 1) return { prefix: "", name: text, suffix: "" };
  const nameIdx = parts.findIndex((p) => !_isNonChannelPart(p));
  if (nameIdx === -1) return { prefix: "", name: text, suffix: "" };
  const prefixParts = parts.slice(0, nameIdx);
  const suffixParts = parts.slice(nameIdx + 1);
  return {
    prefix: prefixParts.length ? `${prefixParts.join(" • ")} • ` : "",
    name: parts[nameIdx],
    suffix: suffixParts.length ? ` • ${suffixParts.join(" • ")}` : "",
  };
}

export function _renderChannelMetaHtml(rawChannelName, resolvedChannelUrl, allowLink) {
  const { prefix, name, suffix } = _splitChannelMeta(rawChannelName);
  const clickable = Boolean(
    allowLink
    && resolvedChannelUrl
    && name
    && !["YouTube", "YouTube Music", "YouTube Mix", "Playlist de YouTube"].includes(name)
  );
  const nameHtml = clickable
    ? `<span class="channel-link" data-watch-channel="${escapeHtml(resolvedChannelUrl)}" data-watch-channel-name="${escapeHtml(name)}" title="Ver canal (YouTube + YT Music)">${escapeHtml(name)}</span>`
    : escapeHtml(name);
  return `${escapeHtml(prefix)}${nameHtml}${escapeHtml(suffix)}`;
}

export function _uniqueByUrl(items) {
  const seen = new Set();
  const result = [];
  for (const item of items) {
    const key = item?.url || item?.feedId || item?.id;
    if (!key || seen.has(key)) continue;
    seen.add(key);
    result.push(item);
  }
  return result;
}

// Normalize a channel URL like the backend `_videos_url` so we can match it
// against followed channels (state.channels[].url is stored normalized).
function _normalizeChannelUrl(url) {
  let clean = (url || "").trim();
  if (!clean) return "";
  if (!clean.startsWith("http")) clean = "https://www.youtube.com/@" + clean.replace(/^@/, "");
  if (clean.includes("youtube.com") && !/\/(videos|streams|shorts)\/?$/.test(clean)) {
    clean = clean.replace(/\/$/, "") + "/videos";
  }
  return clean;
}

function _extractUcIdFromUrl(url) {
  const m = String(url || "").match(/\/channel\/(UC[A-Za-z0-9_-]{10,})/i);
  return m ? m[1].toLowerCase() : "";
}

function _extractHandleFromUrl(url) {
  const m = String(url || "").match(/\/@([^/?#]+)/i);
  return m ? m[1].toLowerCase() : "";
}

export function findFollowedChannel(channelUrl) {
  if (!channelUrl) return null;
  const norm = _normalizeChannelUrl(channelUrl).toLowerCase();
  const bare = channelUrl.replace(/\/$/, "").toLowerCase();
  const targetUc = _extractUcIdFromUrl(channelUrl);
  const targetHandle = _extractHandleFromUrl(channelUrl);
  return state.channels.find((c) => {
    const cu = (c.url || "").toLowerCase();
    if (cu === norm || cu.replace(/\/videos$/, "") === bare) return true;
    if (targetUc) {
      const cUc = (c.channelId || _extractUcIdFromUrl(c.url)).toLowerCase();
      if (cUc && cUc === targetUc) return true;
    }
    if (targetHandle) {
      const cHandle = (c.handle || "").replace(/^@/, "").toLowerCase() || _extractHandleFromUrl(c.url);
      if (cHandle && cHandle === targetHandle) return true;
    }
    return false;
  }) || null;
}

export function _followButtonHtml(channelUrl, name) {
  if (!channelUrl) return "";
  const ch = findFollowedChannel(channelUrl);
  if (ch) {
    return `<button class="btn btn-ghost" type="button" data-unfollow-channel="${escapeHtml(ch.id)}">Siguiendo ✓</button>`;
  }
  return `<button class="btn btn-ghost" type="button" data-add-channel="${escapeHtml(channelUrl)}" data-add-channel-name="${escapeHtml(name || "")}">＋ Seguir canal</button>`;
}

// ── Channel view (browse full uploads) ───────────────────────────────────────

export function sourceLabel(source) {
  return ({ youtube: "YouTube", music: "YT Music", local: "Local", playzi: "Playzi", playlist: "Playlist" }[source] || source || "Playzi");
}

export function actionLabel(action) {
  return ({ play: "Reproducción", download: "Descarga", import: "Importación", sync: "Sync", playlist: "Playlist" }[action] || action);
}

export function _formatPublishDateEs(iso) {
  if (!iso) return "";
  const m = String(iso).trim().match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (!m) return String(iso);
  const d = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
  if (Number.isNaN(d.getTime())) return String(iso);
  try {
    return new Intl.DateTimeFormat("es", { day: "numeric", month: "short", year: "numeric" }).format(d);
  } catch (_) {
    return `${m[3]}/${m[2]}/${m[1]}`;
  }
}

export function _formatRelativeTimeEs(iso) {
  if (!iso) return "";
  const m = String(iso).trim().match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (!m) return "";
  const d = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
  if (Number.isNaN(d.getTime())) return "";
  const diffSec = Math.round((d.getTime() - Date.now()) / 1000);
  const abs = Math.abs(diffSec);
  const rtf = typeof Intl !== "undefined" && Intl.RelativeTimeFormat
    ? new Intl.RelativeTimeFormat("es", { numeric: "auto" })
    : null;
  if (!rtf) return "";
  if (abs < 86400) return "hoy";
  const days = Math.round(diffSec / 86400);
  if (Math.abs(days) < 7) return rtf.format(days, "day");
  const weeks = Math.round(days / 7);
  if (Math.abs(days) < 30) return rtf.format(weeks, "week");
  const months = Math.round(days / 30.4375);
  if (Math.abs(days) < 365) return rtf.format(months, "month");
  const years = Math.round(days / 365.25);
  return rtf.format(years, "year");
}

export function _formatViewCountEs(count) {
  const n = Number(count);
  if (!Number.isFinite(n) || n <= 0) return "";
  try {
    return `${new Intl.NumberFormat("es").format(n)} visualizaciones`;
  } catch (_) {
    return `${n} visualizaciones`;
  }
}

function _parseTimestampToSec(ts) {
  const parts = String(ts).split(":").map((x) => Number(x));
  if (parts.some((x) => !Number.isFinite(x))) return null;
  if (parts.length === 2) return parts[0] * 60 + parts[1];
  if (parts.length === 3) return parts[0] * 3600 + parts[1] * 60 + parts[2];
  return null;
}

export function _formatRichText(raw) {
  const escaped = escapeHtml(raw || "");
  const withLinks = escaped.replace(
    /(https?:\/\/[^\s<>"']+)/gi,
    (url) => `<a class="rich-link" href="${url}" target="_blank" rel="noopener noreferrer">${url}</a>`
  );
  return withLinks.replace(
    /(^|[\s(\[])(\d{1,2}:\d{2}(?::\d{2})?)(?=[\s)\],.;!?]|$)/gm,
    (full, prefix, ts) => {
      const secs = _parseTimestampToSec(ts);
      if (secs === null) return full;
      return `${prefix}<button type="button" class="ts-link" data-seek-sec="${secs}" title="Ir a ${ts}">${ts}</button>`;
    }
  );
}

export function _extractVideoIdFromUrl(url) {
  const s = String(url || "");
  const m = s.match(/[?&]v=([A-Za-z0-9_-]{11})/)
    || s.match(/youtu\.be\/([A-Za-z0-9_-]{11})/);
  if (m) return m[1];
  const rd = s.match(/[?&]list=RD([A-Za-z0-9_-]{11})(?:[&#]|$)/);
  if (rd && !/^(MM|EM|QM|CL|AM)/.test(rd[1])) return rd[1];
  return "";
}

export function _isExpandablePlaylistOrMix(item) {
  const url = String(item?.url || "");
  if (!isUrl(url) || !/[?&]list=/.test(url)) return false;
  return !url.includes("watch?v=")
    || _isRecommendedMix(item)
    || /[?&]list=RD/.test(url);
}

export async function _resolvePlaylistOrMixItems(item) {
  const data = await api.post("/api/player/playlist", {
    url: item.url,
    quality: state.config?.playbackQuality || "best",
  });
  if (data.requiresLogin || !data.items?.length) {
    throw new Error(data.error || "No se pudo cargar la playlist o mix");
  }
  return data.items.map(_itemToQueueEntry);
}

export function _extractYtVideoId(raw) {
  const s = String(raw || "").trim();
  if (!s) return "";
  if (/^[A-Za-z0-9_-]{11}$/.test(s)) return s;
  const m = s.match(/(?:[?&]v=|youtu\.be\/|\/shorts\/|\/embed\/)([A-Za-z0-9_-]{11})/);
  return m ? m[1] : "";
}

export function empty(title, sub) {
  return `<div class="empty"><strong>${escapeHtml(title)}</strong><span>${escapeHtml(sub)}</span></div>`;
}

function allVideoItems() {
  const playlistItems = state.playlists.flatMap((pl) => pl.items || []);
  const musicLibraryItems = [
    ...(state.musicLibrary?.songs || []),
    ...(state.musicLibrary?.liked || []),
    ...(state.musicLibrary?.history || []),
  ];
  const artistItems = state.artistView?.data
    ? [...(state.artistView.data.songs || []), ...(state.artistView.data.albums || []), ...(state.artistView.data.singles || [])]
    : [];
  return [...state.results, ...(state.channelView?.items || []), ...artistItems, ...state.feed, ...state.recommendations, ...state.musicRecommendations, ...musicLibraryItems, ...state.library, ...playlistItems, ...state.history];
}

export function findVideo(id) {
  return allVideoItems().find((item) => String(item.feedId || item.id || item.url) === String(id));
}

export function _isMixUrlOrItem(itemOrUrl) {
  if (!itemOrUrl) return false;
  if (typeof itemOrUrl === "object") {
    if (itemOrUrl.resultType === "mix") return true;
    return _isMixUrlOrItem(itemOrUrl.url || "");
  }
  const pid = extractNormalizedPlaylistId(String(itemOrUrl));
  return pid.startsWith("RD");
}

export function extractNormalizedPlaylistId(urlOrId = "") {
  const raw = String(urlOrId || "").trim();
  if (!raw) return "";
  let listId = "";
  try {
    const parsed = new URL(raw);
    listId = (parsed.searchParams.get("list") || "").trim();
  } catch {
    if (/^(PL|VL|OLAK|RD|LM|LL|UU)/i.test(raw)) listId = raw;
  }
  if (listId.startsWith("VL") && listId.length > 2) {
    return listId.slice(2);
  }
  return listId;
}

export const KOFI_URL = "https://ko-fi.com/clarexhareki";

export async function openExternalUrl(url) {
  const cleanUrl = String(url || "").trim();
  if (!/^https?:\/\//i.test(cleanUrl)) return;
  if (IS_TAURI && window.__TAURI__?.core?.invoke) {
    try {
      await window.__TAURI__.core.invoke("open_external_url", { url: cleanUrl });
      return;
    } catch {
      // Fallback to browser open below
    }
  }
  window.open(cleanUrl, "_blank", "noopener,noreferrer");
}

export async function pickFolder(initialDir = "", title = "Seleccionar carpeta") {
  if (!IS_TAURI || !window.__TAURI__?.core?.invoke) {
    toast("El selector nativo de carpetas está disponible solo en la app de escritorio.");
    return null;
  }
  try {
    return await window.__TAURI__.core.invoke("pick_folder", {
      initialDir: initialDir || null,
      title: title || null,
    });
  } catch (err) {
    toast(err?.message || String(err));
    return null;
  }
}

export async function revealInFolder(path) {
  const cleanPath = String(path || "").trim();
  if (!cleanPath) return;
  if (!IS_TAURI || !window.__TAURI__?.core?.invoke) {
    toast("Abrir carpeta está disponible solo en la app de escritorio.");
    return;
  }
  try {
    await window.__TAURI__.core.invoke("reveal_in_folder", { path: cleanPath });
  } catch (err) {
    toast(err?.message || String(err));
  }
}

export function findMatchingPlaylistByUrl(url = "") {
  const cleanUrl = String(url || "").trim();
  if (!cleanUrl) return null;
  const incomingId = extractNormalizedPlaylistId(cleanUrl);
  return (state.playlists || []).find((pl) => {
    const existingUrl = String(pl.externalUrl || "").trim();
    const existingId = extractNormalizedPlaylistId(pl.externalId || existingUrl);
    if (incomingId && existingId && existingId === incomingId) return true;
    return Boolean(existingUrl && existingUrl.toLowerCase() === cleanUrl.toLowerCase());
  }) || null;
}
