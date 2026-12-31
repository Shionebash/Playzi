function positive(value, fallback) {
  const n = Number(value);
  return Number.isFinite(n) && n > 0 ? n : fallback;
}

function snapshot(source, media = null) {
  const read = key => typeof source[key] === "function" ? source[key]() : source[key];
  return {
    media,
    position: {
      currentTime: positive(read("currentTime"), 0),
      duration: positive(read("duration"), null),
      paused: Boolean(read("paused") ?? true),
      playbackRate: positive(read("playbackRate"), 1),
    },
  };
}

// Resolve afresh after stream recovery. A disposed Video.js instance may still
// be referenced while its replacement is being mounted.
export function resolvePlayback(nativePosition, player, getAudio, getVideo) {
  if (nativePosition) return snapshot(nativePosition);
  for (const getMedia of [() => player.audioVjs, getAudio, () => player.vjs, getVideo]) {
    try {
      const media = getMedia();
      if (!media || media.isDisposed?.() || media.paused == null) continue;
      return snapshot(media, media);
    } catch {
      // A detached tech can throw while reading its properties.
    }
  }
  return snapshot({});
}

// Allow another refresh only after sustained progress on the same load.
export function createAudioRecoveryTracker() {
  let last = null;
  return (player, time, now = performance.now()) => {
    const key = player._autoRecoverKey;
    if (!key?.startsWith("audio|") || player.loading || player.buffering ||
        !Number.isFinite(time) || key !== "audio|" + player.current?.url) {
      last = null;
      return;
    }
    const id = player._loadingId;
    if (!last || last.id !== id || last.key !== key || now - last.now > 1500 ||
        time < last.time || time - last.time > 5) {
      last = { id, key, time, now, start: now };
      return;
    }
    if (time === last.time) return;
    last.time = time;
    last.now = now;
    if (now - last.start >= 15000) {
      player._autoRecoverKey = "";
      last = null;
    }
  };
}
