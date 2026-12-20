export function chooseQuality(preference, width, height, scale = 1) {
  if (preference !== "auto") return preference || "best";
  const pixels = Math.min(width * 9 / 16, height) * scale;
  if (!(pixels > 0)) return "1080p";
  const levels = [360, 480, 720, 1080, 1440, 2160];
  return (levels.find(h => h * 1.08 >= pixels) || 2160) + "p";
}

export function windowQuality(preference) {
  if (preference !== "auto") return preference || "best";
  const box = document.querySelector("#webPlayerVideo")?.getBoundingClientRect();
  return chooseQuality(preference, box?.width || innerWidth, box?.height || innerHeight, devicePixelRatio);
}

export function bufferSeconds(height, bitrate, bandwidth, stalls = 0) {
  const base = height > 1440 ? 12 : height > 1080 ? 16 : height > 720 ? 20 : 26;
  const slow = bandwidth > 0 && bitrate > 0 && bandwidth < bitrate * 1.45;
  return Math.min(40, base + (slow ? 8 : 0) + Math.min(2, stalls) * 4);
}

const pendingBuffers = new WeakMap();

// VHS reads this callback for every segment. Keep it scoped to this source
// so the separate audio player and live playlists retain their defaults.
export function tuneBuffer(player, info) {
  pendingBuffers.get(player)?.();
  if (!info.video?.height || info.item?.isLive) return;
  const height = info.video.height;
  const bitrate = Number(info.video.tbr || 0) * 1000;
  let stalls = 0;
  const waiting = () => {
    if (player.currentTime() > 1 && !player.seeking()) stalls++;
  };
  const apply = () => {
    const vhs = player.tech?.({ IWillNotUseThisInPlugins: true })?.vhs;
    const controller = vhs?.playlistController_;
    if (typeof controller?.goalBufferLength !== "function") return;
    controller.goalBufferLength = () => bufferSeconds(height, bitrate,
      vhs.bandwidth || navigator.connection?.downlink * 1e6, stalls);
  };
  const clear = () => {
    pendingBuffers.delete(player);
    player.off("waiting", waiting);
    player.off("loadstart", apply);
    player.off("loadedmetadata", apply);
  };
  player.on("waiting", waiting);
  player.one("loadstart", apply);
  player.one("loadedmetadata", apply);
  pendingBuffers.set(player, clear);
}
