import { windowQuality } from "./resources.js";
import { api } from "../api.js";
import { $, IS_TAURI, state } from "../state.js";
import { findVideo, isUrl } from "../utils.js";

// Warm the backend stream cache for upcoming queue items according to user settings
// (queuePrefetchCount & queuePrefetchDelaySecs). Newly added queue items wait 5 seconds
// before being prefetched so accidentally queued items are not cached unnecessarily.
const PREFETCH_DEFAULT_COUNT = 1;

const PREFETCH_DEFAULT_DELAY_SECONDS = 5;

const PREFETCH_NEW_ITEM_GRACE_MS = 5000;

const PREFETCH_CACHE_TTL_MS = 20 * 60 * 1000;

const PREFETCH_MAX_CONCURRENT = 2;

const _prefetchedStreamMap = new Map();

const _queueItemAddedAt = new Map();

const _queuePrefetchPending = [];

const _queuePrefetchInFlight = new Set();

let _queueAddedPrefetchTimer = null;

function _getQueuePrefetchCount() {
  const raw = state.config?.queuePrefetchCount;
  const parsed = (raw === null || raw === undefined || raw === "") ? PREFETCH_DEFAULT_COUNT : Number(raw);
  const count = Number.isFinite(parsed) ? Math.max(0, Math.min(10, Math.trunc(parsed))) : PREFETCH_DEFAULT_COUNT;
  if (state.config?.performanceProfile === "lite") {
    return Math.min(count, 1);
  }
  return count;
}

function _getQueuePrefetchDelaySecs() {
  const raw = state.config?.queuePrefetchDelaySecs;
  if (raw === null || raw === undefined || raw === "") return PREFETCH_DEFAULT_DELAY_SECONDS;
  const n = Number(raw);
  if (!Number.isFinite(n)) return PREFETCH_DEFAULT_DELAY_SECONDS;
  return Math.max(0, Math.min(600, Math.trunc(n)));
}

export function _resetQueueAddedTracking() {
  _queueItemAddedAt.clear();
  if (_queueAddedPrefetchTimer) {
    clearTimeout(_queueAddedPrefetchTimer);
    _queueAddedPrefetchTimer = null;
  }
}

export function _markQueueItemsAdded(entries) {
  if (!Array.isArray(entries) || !entries.length) return;
  const now = Date.now();
  let added = false;
  for (const entry of entries) {
    if (entry && entry.url && isUrl(entry.url) && !_queueItemAddedAt.has(entry.url)) {
      _queueItemAddedAt.set(entry.url, now);
      added = true;
    }
  }
  if (added) _scheduleAddedQueuePrefetch();
}

function _pruneQueueAddedTracking() {
  if (!_queueItemAddedAt.size) return;
  const activeUrls = new Set(state.player.queue.map((it) => it?.url).filter(Boolean));
  for (const url of _queueItemAddedAt.keys()) {
    if (!activeUrls.has(url)) _queueItemAddedAt.delete(url);
  }
}

export function _scheduleAddedQueuePrefetch() {
  if (_queueAddedPrefetchTimer) {
    clearTimeout(_queueAddedPrefetchTimer);
    _queueAddedPrefetchTimer = null;
  }
  _pruneQueueAddedTracking();
  const count = _getQueuePrefetchCount();
  if (count <= 0 || !state.player.current) return;

  const now = Date.now();
  const upcoming = state.player.queue.slice(state.player.index + 1, state.player.index + 1 + count);
  let minRemainingMs = Infinity;
  let hasReadyAdded = false;

  for (const item of upcoming) {
    if (!item?.url || !isUrl(item.url)) continue;
    const addedAt = _queueItemAddedAt.get(item.url);
    if (addedAt === undefined) continue;
    const remaining = PREFETCH_NEW_ITEM_GRACE_MS - (now - addedAt);
    if (remaining <= 0) {
      hasReadyAdded = true;
    } else if (remaining < minRemainingMs) {
      minRemainingMs = remaining;
    }
  }

  if (hasReadyAdded) {
    _prefetchUpcomingItems({ allowMaturedAdded: true, playbackReady: false });
  }
  if (Number.isFinite(minRemainingMs)) {
    _queueAddedPrefetchTimer = setTimeout(() => {
      _queueAddedPrefetchTimer = null;
      _prefetchUpcomingItems({ allowMaturedAdded: true, playbackReady: false });
      _scheduleAddedQueuePrefetch();
    }, minRemainingMs + 25);
  }
}

export function _maybePrefetchNextItem(currentTime) {
  const count = _getQueuePrefetchCount();
  if (count <= 0) return;
  const delaySecs = _getQueuePrefetchDelaySecs();
  const playbackReady = Number.isFinite(currentTime) && currentTime >= delaySecs;
  _prefetchUpcomingItems({ allowMaturedAdded: true, playbackReady });
}

function _prefetchUpcomingItems({ allowMaturedAdded = true, playbackReady = false } = {}) {
  const count = _getQueuePrefetchCount();
  if (count <= 0) return;
  _pruneQueueAddedTracking();
  const now = Date.now();
  const isAudio = Boolean(state.player.audioOnly);
  const rawQuality = windowQuality(state.config?.playbackQuality);
  const upcoming = state.player.queue.slice(state.player.index + 1, state.player.index + 1 + count);

  for (const item of upcoming) {
    if (!item || !item.url || !isUrl(item.url)) continue;
    const addedAt = _queueItemAddedAt.get(item.url);
    if (addedAt !== undefined) {
      if (!allowMaturedAdded || (now - addedAt) < PREFETCH_NEW_ITEM_GRACE_MS) continue;
    } else if (!playbackReady) {
      continue;
    }
    _enqueueStreamPrefetch(item, isAudio, rawQuality);
  }
}

function _enqueueStreamPrefetch(item, isAudio, rawQuality) {
  const cacheKey = `${item.url}|${isAudio ? "audio" : rawQuality}`;
  const now = Date.now();
  const prevTs = _prefetchedStreamMap.get(cacheKey);
  if (prevTs && (now - prevTs) < PREFETCH_CACHE_TTL_MS) return;
  if (_queuePrefetchInFlight.has(cacheKey)) return;
  if (_queuePrefetchPending.some((task) => task.cacheKey === cacheKey)) return;

  _queuePrefetchPending.push({ item, isAudio, rawQuality, cacheKey });
  _drainQueuePrefetch();
}

function _drainQueuePrefetch() {
  while (_queuePrefetchInFlight.size < PREFETCH_MAX_CONCURRENT && _queuePrefetchPending.length > 0) {
    const task = _queuePrefetchPending.shift();
    if (!task) break;
    const { item, isAudio, rawQuality, cacheKey } = task;
    // Skip if the item was removed from the upcoming prefetch window while queued
    const count = _getQueuePrefetchCount();
    const stillUpcoming = state.player.queue
      .slice(state.player.index + 1, state.player.index + 1 + count)
      .some((q) => q?.url === item.url);
    if (!stillUpcoming) continue;

    const now = Date.now();
    const prevTs = _prefetchedStreamMap.get(cacheKey);
    if (prevTs && (now - prevTs) < PREFETCH_CACHE_TTL_MS) continue;

    _prefetchedStreamMap.set(cacheKey, now);
    if (_prefetchedStreamMap.size > 64) {
      const oldestKey = _prefetchedStreamMap.keys().next().value;
      if (oldestKey) _prefetchedStreamMap.delete(oldestKey);
    }
    _queuePrefetchInFlight.add(cacheKey);
    const quality = encodeURIComponent(rawQuality);

    let req;
    if (IS_TAURI) {
      // Allow background yt-dlp upgrade only for the immediate next item in the queue so
      // sequential playback starts already upgraded (avoiding 10-27s early-403 stalls and
      // mid-video len_mismatch), while deeper queue items and hover prefetch stay IOS-only.
      const isImmediateNext = state.player.queue[state.player.index + 1]?.url === item.url;
      const prefetchSuffix = isImmediateNext ? "" : "&prefetch=1";
      const endpoint = isAudio
        ? `/api/player/audio?url=${encodeURIComponent(item.url)}${prefetchSuffix}`
        : `/api/player/info?url=${encodeURIComponent(item.url)}&quality=${quality}${prefetchSuffix}`;
      req = api.get(endpoint);
    } else {
      const endpoint = isAudio
        ? `/api/player/audio?url=${encodeURIComponent(item.url)}&prefetch=1`
        : item.manifestUrl
          ? item.manifestUrl
          : `/api/player/manifest.mpd?url=${encodeURIComponent(item.url)}&quality=${quality}`;
      req = fetch(endpoint).then((r) => {
        if (!r.ok) throw new Error(`HTTP ${r.status}`);
        return r;
      });
    }

    req
      .catch(() => {
        _prefetchedStreamMap.delete(cacheKey);
      })
      .finally(() => {
        _queuePrefetchInFlight.delete(cacheKey);
        _drainQueuePrefetch();
      });
  }
}

// Warm the backend cache when the user hovers a result, so the click feels
// instant. Debounced; capped concurrency; never re-warms the same URL.
let _prefetchInFlight = 0;

const _PREFETCH_MAX_INFLIGHT = 3;

const _PREFETCH_TTL_MS = 4 * 60 * 60 * 1000;

const _PREFETCH_MAX_ENTRIES = 120;

const _prefetchedUrls = new Set();

const _prefetchTimestamps = new Map();

function _isPrefetchedFresh(url) {
  const ts = _prefetchTimestamps.get(url);
  if (!ts) return false;
  if (Date.now() - ts > _PREFETCH_TTL_MS) {
    _prefetchTimestamps.delete(url);
    _prefetchedUrls.delete(url);
    return false;
  }
  return true;
}

function _markPrefetched(url) {
  if (_prefetchTimestamps.size >= _PREFETCH_MAX_ENTRIES) {
    const oldest = _prefetchTimestamps.keys().next().value;
    if (oldest) {
      _prefetchTimestamps.delete(oldest);
      _prefetchedUrls.delete(oldest);
    }
  }
  _prefetchTimestamps.set(url, Date.now());
  _prefetchedUrls.add(url);
}

function prefetchPlayback(url, forceAudio = false) {
  if (!url || _isPrefetchedFresh(url) || _prefetchInFlight >= _PREFETCH_MAX_INFLIGHT) return;
  // Playlists/mixes resolve to many videos — nothing single to warm.
  if (String(url).includes("list=") && !String(url).includes("watch?v=")) return;
  _markPrefetched(url);
  _prefetchInFlight += 1;
  const isAudio = forceAudio || String(url).includes("music.youtube.com");
  const quality = encodeURIComponent(windowQuality(state.config?.playbackQuality));
  if (IS_TAURI) {
    const endpoint = isAudio
      ? `/api/player/audio?url=${encodeURIComponent(url)}&prefetch=1`
      : `/api/player/info?url=${encodeURIComponent(url)}&quality=${quality}&prefetch=1`;
    api.get(endpoint)
      .catch(() => {
        _prefetchedUrls.delete(url);
        _prefetchTimestamps.delete(url);
      })
      .finally(() => { _prefetchInFlight -= 1; });
    return;
  }
  const endpoint = isAudio
    ? `/api/player/audio?url=${encodeURIComponent(url)}`
    : `/api/player/manifest.mpd?url=${encodeURIComponent(url)}&quality=${quality}`;
  fetch(endpoint)
    .then((res) => {
      if (!res.ok) {
        _prefetchedUrls.delete(url);
        _prefetchTimestamps.delete(url);
      }
    })
    .catch(() => {
      _prefetchedUrls.delete(url);
      _prefetchTimestamps.delete(url);
    })
    .finally(() => { _prefetchInFlight -= 1; });
}

function _hoverPrefetchTarget(ev) {
  // Anywhere on a result card (thumbnail/title), not just the Play button.
  const card = ev.target.closest(".card");
  const playBtn = card?.querySelector("[data-play-default]");
  if (playBtn) {
    const item = findVideo(playBtn.dataset.id);
    if (item?.url) return { url: item.url, forceAudio: false };
  }
  // Artist view song rows play via the music/audio pipeline.
  const artistRow = ev.target.closest("[data-artist-play]");
  if (artistRow) {
    const song = state.artistView?.data?.songs?.[Number(artistRow.dataset.artistPlay) || 0];
    if (song?.url) return { url: song.url, forceAudio: true };
  }
  return null;
}

export function _setupHoverPrefetch() {
  let hoverTimer = null;
  document.body.addEventListener("mouseover", (ev) => {
    const target = _hoverPrefetchTarget(ev);
    if (!target || _prefetchedUrls.has(target.url)) return;
    clearTimeout(hoverTimer);
    hoverTimer = setTimeout(() => prefetchPlayback(target.url, target.forceAudio), 200);
  });
  document.body.addEventListener("mouseout", (ev) => {
    if (ev.target.closest(".card") || ev.target.closest("[data-artist-play]")) clearTimeout(hoverTimer);
  });
  // No hover on touch devices: warm on touchstart, before the tap resolves to a click.
  document.body.addEventListener("touchstart", (ev) => {
    const target = _hoverPrefetchTarget(ev);
    if (target) prefetchPlayback(target.url, target.forceAudio);
  }, { passive: true });
}
