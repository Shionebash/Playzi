// Loaded only by the opt-in P7 benchmark in the isolated bench profile.
(async () => {
  const { _logWebPlayer: log } = await import("./js/api.js");
  const { openWatchQueue, _currentPlaybackPosition } = await import("./js/player/engine.js");
  const { state } = await import("./js/state.js");
  const { libmpvControl } = await import("./js/player/libmpv_bridge.js");
  const previous = localStorage.getItem("playzi-volume");
  const muted = localStorage.getItem("playzi-muted");
  try {
    localStorage.setItem("playzi-volume", "0.04");
    localStorage.setItem("playzi-muted", "0");
    const id = "0ry5cruKqsw";
    log("p7_start", { width: innerWidth, height: innerHeight });
    await openWatchQueue([{
      url: "https://www.youtube.com/watch?v=" + id, title: "P7", channel: "",
      thumbnail: "https://i.ytimg.com/vi/" + id + "/hqdefault.jpg"
    }], 0, "music");
    setInterval(() => {
      const p = _currentPlaybackPosition();
      const native = state.player.libmpvActive;
      log("p7_tick", {
        engine: native ? (state.player.libmpvState?.audioCodec === "Rust AAC" ? "D" : "C") : "Aplus",
        time: p.currentTime.toFixed(2), duration: p.duration, paused: p.paused,
        width: innerWidth, height: innerHeight, view: state.view,
      });
    }, 3000);
    await new Promise(resolve => setTimeout(resolve, 500));
    if (state.player.libmpvState?.audioCodec === "Rust AAC") {
      // Control checks after the short sampling interval.
      setTimeout(() => libmpvControl({action:"pause", paused:true}), 39000);
      setTimeout(() => libmpvControl({action:"seek", seconds:100}), 44000);
      setTimeout(() => libmpvControl({action:"pause", paused:false}), 47000);
    }
  } finally {
    for (const [key,val] of [["playzi-volume",previous],["playzi-muted",muted]]) {
      if (val === null) localStorage.removeItem(key);
      else localStorage.setItem(key,val);
    }
  }
})();
