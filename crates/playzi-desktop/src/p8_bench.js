// DEV only. Measure the same Watch route and media clock across engines.
(async () => {
  const { _logWebPlayer: log } = await import("./js/api.js");
  const { openWatchQueue, _currentPlaybackPosition } = await import("./js/player/engine.js");
  const { state } = await import("./js/state.js");
  const { libmpvControl } = await import("./js/player/libmpv_bridge.js");
  const old = ["playzi-volume", "playzi-muted"].map(key => [key, localStorage.getItem(key)]);
  const restore = () => {
    for (const [key, value] of old) {
      if (value === null) localStorage.removeItem(key);
      else localStorage.setItem(key, value);
    }
  };
  localStorage.setItem("playzi-volume","0.04");
  localStorage.setItem("playzi-muted","0");
  const id = "0ry5cruKqsw";
  const start = performance.now();
  log("p8_start",{width:innerWidth,height:innerHeight});
  const snapshot = () => {
    const s = state.player.libmpvActive ? state.player.libmpvState : null;
    const video = document.querySelector("video.video-js, video.vjs-tech, video");
    const pos = _currentPlaybackPosition();
    return {
      engine: s ? "C" : "Aplus", time: pos.currentTime.toFixed(3), paused: pos.paused,
      width: innerWidth, height: innerHeight, view: state.view,
      videoHeight: s ? s.height : video?.videoHeight,
      hw: s?.hwdec, codec: s?.videoCodec, audio: s?.audioCodec,
      dropped: s ? s.droppedFrames : video?.getVideoPlaybackQuality?.().droppedVideoFrames,
      buffering: s ? s.buffering : video?.readyState < 3,
      cache: s?.demuxerCacheDuration?.toFixed(2),
    };
  };
  const timer = setInterval(() => {
    const s = snapshot();
    if (!(s.videoHeight > 0 && Number(s.time) > 0 && !s.paused && !s.buffering)) return;
    clearInterval(timer);
    log("p8_clock",{...s,ms:Math.round(performance.now()-start)});
    setInterval(() => log("p8_tick",snapshot()),2000);
    setTimeout(() => {
      log("p8_seek",snapshot());
      if (state.player.libmpvActive) libmpvControl({action:"seek",seconds:100});
      else state.player.vjs?.currentTime(100);
    },35000);
  },50);
  try {
    await openWatchQueue([{url:"https://www.youtube.com/watch?v="+id,title:"P8",
      thumbnail:"https://i.ytimg.com/vi/"+id+"/hqdefault.jpg",channel:""}],0,"search");
  } finally {
    setTimeout(restore, 20000);
    window.addEventListener("pagehide",restore,{once:true});
  }
})();
