// Count completed draws in the separate floating WebView without loading the main UI.
window.addEventListener("DOMContentLoaded", async () => {
  const { Live2DCompanionController } = await import("./js/companion/rig/live2d_controller.js");
  const proto = Live2DCompanionController.prototype;
  const tick = proto._tick;
  const seen = new WeakSet();
  let frames = 0;
  let playing = false;
  proto._tick = function (now) {
    if (this._app && !seen.has(this._app)) {
      const app = this._app;
      seen.add(app);
      const render = app.render.bind(app);
      app.render = () => {
        render();
        frames++;
        playing = Boolean(this.getState?.()?.isPlaying);
      };
    }
    return tick.call(this, now);
  };
  setInterval(() => {
    window.__TAURI__.core.invoke("api_request", {
      method: "POST", path: "/api/player/log",
      body: { event: "floating_sample", details: `frames=${frames} playing=${playing} hidden=${document.hidden}` },
    });
    frames = 0;
  }, 2000);
}, { once: true });
