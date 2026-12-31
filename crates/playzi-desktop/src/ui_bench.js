// Compiled only with ui-bench. Observe actual PIXI renders, including resume.
(async () => {
  const { api, _logWebPlayer: log } = await import("./js/api.js");
  const { state } = await import("./js/state.js");
  const mode = "__MODE__";
  let frames = 0;
  let ticks = 0;
  let last = performance.now();
  const report = () => {
    const now = performance.now();
    const canvas = document.getElementById("companionHubCanvas");
    log("ui_sample", {
      mode, view: state.view, hidden: document.hidden, frames, ticks,
      ms: Math.round(now - last), width: canvas?.width, height: canvas?.height,
    });
    frames = ticks = 0;
    last = now;
  };
  try {
    if (mode === "live2d" || mode === "combined") {
      const { applyCompanionState, toggleCompanionWindow } = await import("./js/companion/mascot.js");
      const { Live2DCompanionController } = await import("./js/companion/rig/live2d_controller.js");
      const proto = Live2DCompanionController.prototype;
      const tick = proto._tick;
      const seen = new WeakSet();
      proto._tick = function (now) {
        ticks++;
        if (this._app && !seen.has(this._app)) {
          const app = this._app;
          seen.add(app);
          const render = app.render.bind(app);
          app.render = () => { render(); frames++; };
        }
        return tick.call(this, now);
      };
      const { packs } = await api.get("/api/companion/state");
      const pack = packs.find(p => p.kind === "live2d");
      if (!pack) throw Error("missing test model");
      applyCompanionState(await api.post("/api/companion/settings", {
        enabled: true, activePackId: pack.id,
      }));
      document.querySelector('button[data-view="companion"]').click();
      if (mode === "combined") {
        let floating = false;
        let switching = false;
        await window.__TAURI__.event.listen("ui-bench-media", async ({ payload }) => {
          const [audioOnly, positionSecs, durationSecs, paused, w, h, want, hw] = payload;
          state.player.current ??= { title: "Playzi benchmark", durationSecs };
          state.player.audioOnly = state.player.libmpvAudioOnly = audioOnly;
          state.player.libmpvActive = true;
          state.player.libmpvState = { positionSecs, durationSecs, paused, audioOnly };
          log("combined_media", { pos: positionSecs.toFixed(2), paused, w, h, hw, floating });
          if (switching || floating === want) return;
          switching = true;
          try { floating = await toggleCompanionWindow(want); }
          finally { switching = false; }
        });
      }
    }
    document.addEventListener("visibilitychange", report);
    setInterval(report, 4000);
    report();
  } catch (err) {
    log("ui_bench_failed", String(err));
  }
})();
