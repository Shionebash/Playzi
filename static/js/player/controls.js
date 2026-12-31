import { windowQuality, tuneBuffer } from "./resources.js";
import {
  _logWebPlayer,
  api,
  streamDashProxyUrl,
  streamMasterProxyUrl,
  streamProxyUrl,
} from "../api.js";
import { _partyIsGuest, _updateWatchPartyBar } from "../party.js";
import { loadWebPlayerItem } from "../player/engine.js";
import { $, IS_TAURI, MASCOT_SCRUBBER_SVG, PLAYER_ICONS, PLAYZI_SPINNER_SVG, runtime, state } from "../state.js";
import { _formatTime, escapeHtml, toast } from "../utils.js";

export function _registerAudioMenu(player) {
  const MenuButton = videojs.getComponent("MenuButton");
  const MenuItem = videojs.getComponent("MenuItem");

  class AudioTrackMenuItem extends MenuItem {
    constructor(p, opts) {
      super(p, { ...opts, selectable: !!opts.track, multiSelectable: false });
      if (opts.track) {
        const isDef = Boolean(opts.track.isDefault ?? opts.track.default);
        const active = state.player.audioLang
          ? state.player.audioLang === opts.track.lang
          : isDef;
        this.selected(active);
      }
    }
    handleClick() {
      const track = this.options_.track;
      const p = this.player();
      if (!track || !p || p.isDisposed()) return;
      const label = track.label || track.name || track.lang;
      const isDef = Boolean(track.isDefault ?? track.default);
      (state.player.manualPreferences ??= {}).audioLang = track.lang;
      state.player.audioLang = track.lang;
      const curTime = Number(p.currentTime() || 0);
      toast(`Cambiando audio a ${label}...`);
      const btn = p.controlBar.getChild("AudioLangButton");
      if (btn) btn.items.forEach((it) => it.options_.track && it.selected(it.options_.track.lang === track.lang));
      if (IS_TAURI) {
        _logWebPlayer("video_audio_lang_switch", {
          url: state.player.current?.url || "",
          lang: track.lang,
          label,
          t: Number.isFinite(curTime) ? curTime.toFixed(2) : 0,
        });
        loadWebPlayerItem(state.player.index, {
          resumeTime: Number.isFinite(curTime) && curTime > 1 ? curTime : 0,
          keepAudioLang: true,
        });
        return;
      }
      let src = p.currentSrc().replace(/&audio_lang=[^&]*/, "");
      if (!isDef) src += `&audio_lang=${encodeURIComponent(track.lang)}`;
      p.src({ type: "application/dash+xml", src });
      p.one("canplay", () => {
        runtime._applyingPartySync = true;
        p.currentTime(curTime);
        p.play().catch(() => {});
        setTimeout(() => { runtime._applyingPartySync = false; }, 250);
      });
    }
  }

  class AudioLangButton extends MenuButton {
    buildCSSClass() { return `vjs-audio-lang-button ${super.buildCSSClass()}`; }
    createItems() {
      const p = this.player();
      const tracks = state.player.audioTracks;
      if (tracks === null) return [new AudioTrackMenuItem(p, { label: "Cargando idiomas..." })];
      return tracks.map((t) => new AudioTrackMenuItem(p, { label: t.label || t.name || t.lang, track: t }));
    }
    handleClick() {
      super.handleClick?.();
      if (state.player.audioTracks !== null || this._fetching) return;
      this._fetching = true;
      const url = state.player.current?.url;
      if (!url) { this._fetching = false; return; }
      api.get(`/api/player/audio-tracks?url=${encodeURIComponent(url)}`)
        .then((data) => {
          state.player.audioTracks = data.tracks || [];
          this.update();
          if (state.player.audioTracks.length <= 1) {
            toast("Este video no tiene otras pistas de audio");
            this.hide();
          }
        })
        .catch((err) => { toast(err.message); })
        .finally(() => { this._fetching = false; });
    }
  }

  if (!videojs.getComponent("AudioLangButton")) videojs.registerComponent("AudioLangButton", AudioLangButton);
  if (!videojs.getComponent("AudioTrackMenuItem")) videojs.registerComponent("AudioTrackMenuItem", AudioTrackMenuItem);
  player.controlBar.addChild("AudioLangButton", {}, player.controlBar.children().length - 1);
}

function _formatQualityLabel(qualityValue) {
  if (qualityValue === "best") return "Máxima";
  if (qualityValue === "auto") {
    const h = state.player.currentHeight;
    return h ? `Auto (${h}p)` : "Auto";
  }
  if (qualityValue === "2160p") return "2160p (4K)";
  if (qualityValue === "1440p") return "1440p (2K)";
  return qualityValue;
}

export function _registerQualityMenu(player) {
  const defaultQualities = ["2160p", "1440p", "1080p", "720p", "480p", "360p", "240p"];
  const MenuButton = videojs.getComponent("MenuButton");
  const MenuItem = videojs.getComponent("MenuItem");

  class QualityMenuItem extends MenuItem {
    constructor(p, opts) {
      super(p, { ...opts, selectable: true, multiSelectable: false });
      const activeQ = state.player.activeQuality || state.config?.playbackQuality || "best";
      this.selected(opts.qualityValue === activeQ);
    }
    async handleClick() {
      const p = this.player();
      if (!p || p.isDisposed()) return;
      const choice = this.options_.qualityValue;
      const selectedQ = windowQuality(choice);
      (state.player.manualPreferences ??= {}).quality = choice;
      state.player.activeQuality = choice;
      const loadId = state.player._loadingId;
      const curTime = p.currentTime();
      const wasPaused = p.paused();

      if (IS_TAURI) {
        const url = state.player.current?.url;
        if (!url) return;
        toast(`Cambiando calidad a ${_formatQualityLabel(selectedQ)}...`);
        try {
          const info = await api.get(`/api/player/info?url=${encodeURIComponent(url)}&quality=${encodeURIComponent(selectedQ)}&audio_lang=${encodeURIComponent(state.player.audioLang || "")}`);
          if (p.isDisposed() || loadId !== state.player._loadingId || choice !== state.player.activeQuality || selectedQ !== windowQuality(choice)) return;
          if (Array.isArray(info.availableQualities) && info.availableQualities.length) {
            state.player.availableQualities = info.availableQualities;
          }
          state.player.currentHeight = info.video?.height || null;
          const rawSrc = info.streamUrl || info.video?.url || "";
          if (!rawSrc) {
            toast("No se pudo cambiar la calidad del video");
            return;
          }
          const isHls = rawSrc.includes(".m3u8") || rawSrc.includes("hls_playlist") || rawSrc.includes("/manifest/hls");
          const videoHasAudio = Boolean(info.video?.acodec && info.video.acodec !== "none");
          const hlsAudioUrl = info.hlsAudio?.url || "";
          const isDashPair = !isHls && !videoHasAudio
            && info.video?.ext !== "webm" && info.audio?.ext !== "webm"
            && Boolean(info.video?.initRange && info.video?.indexRange && info.audio?.initRange && info.audio?.indexRange);
          const proxiedSrc = isDashPair
            ? streamDashProxyUrl(url, selectedQ, state.player.audioLang)
            : (isHls && !videoHasAudio && hlsAudioUrl)
              ? streamMasterProxyUrl(rawSrc, hlsAudioUrl, {
                  vcodec: info.video?.vcodec || "",
                  acodec: info.hlsAudio?.acodec || "",
                  width: info.video?.width || 0,
                  height: info.video?.height || 0,
                  bandwidth: info.video?.tbr ? Math.round(info.video.tbr * 1000) : 0,
                })
              : streamProxyUrl(rawSrc);
          const mimeType = isDashPair
            ? "application/dash+xml"
            : isHls
              ? "application/x-mpegURL"
              : (info.video?.ext === "webm" ? "video/webm" : "video/mp4");
          state.player.requestedQuality = selectedQ;
          const position = p.currentTime();
          const paused = p.paused();
          p.src({ src: proxiedSrc, type: mimeType });
          tuneBuffer(p, info);
          p.one("canplay", () => {
            if (loadId !== state.player._loadingId) return;
            runtime._applyingPartySync = true;
            p.currentTime(position);
            if (paused) p.pause();
            else p.play().catch(() => {});
            setTimeout(() => { runtime._applyingPartySync = false; }, 250);
          });
          const btn = p.controlBar.getChild("QualityButton");
          if (btn) btn.update();
        } catch (err) {
          toast(err.message || "Error al cambiar la calidad");
        }
        return;
      }

      const curSrc = p.currentSrc();
      const newSrc = /quality=[^&]*/.test(curSrc)
        ? curSrc.replace(/quality=[^&]*/, `quality=${encodeURIComponent(selectedQ)}`)
        : `${curSrc}${curSrc.includes("?") ? "&" : "?"}quality=${encodeURIComponent(selectedQ)}`;
      p.src({ type: "application/dash+xml", src: newSrc });
      p.one("canplay", () => {
        runtime._applyingPartySync = true;
        p.currentTime(curTime);
        if (!wasPaused) p.play().catch(() => {});
        setTimeout(() => { runtime._applyingPartySync = false; }, 250);
      });
      const btn = p.controlBar.getChild("QualityButton");
      if (btn) btn.items.forEach((it) => it.selected(it.options_.qualityValue === choice));
    }
  }

  class QualityButton extends MenuButton {
    constructor(p, opts) {
      super(p, opts);
      this.controlText("Calidad");
    }
    buildCSSClass() { return `vjs-quality-button ${super.buildCSSClass()}`; }
    createItems() {
      const p = this.player();
      const detected = Array.isArray(state.player.availableQualities) && state.player.availableQualities.length
        ? state.player.availableQualities
        : defaultQualities;
      const list = ["auto", "best", ...detected.filter((q) => q !== "best" && q !== "auto")];
      return list.map((q) => new QualityMenuItem(p, {
        label: _formatQualityLabel(q),
        qualityValue: q,
      }));
    }
  }

  if (!videojs.getComponent("QualityButton")) videojs.registerComponent("QualityButton", QualityButton);
  if (!videojs.getComponent("QualityMenuItem")) videojs.registerComponent("QualityMenuItem", QualityMenuItem);
  const button = player.controlBar.addChild("QualityButton", {}, player.controlBar.children().length - 1);
  if (typeof ResizeObserver === "undefined") return;
  let timer;
  const resize = new ResizeObserver(() => {
    clearTimeout(timer);
    timer = setTimeout(() => {
      if (player.isDisposed() || state.trayHidden || document.hidden || state.player.loading || state.player.audioOnly ||
          state.player.activeQuality !== "auto" || state.player.current?.isLive || state.party?.active ||
          !player.el().clientWidth || state.player.requestedQuality === windowQuality("auto")) return;
      button.items?.find(item => item.options_.qualityValue === "auto")?.handleClick();
    }, 1400);
  });
  resize.observe(player.el());
  player.one("dispose", () => {
    clearTimeout(timer);
    resize.disconnect();
  });
}

const _SUB_PREF_KEY = "playzi-sub-pref";

const _PINNED_TRANSLATE_LANGS = ["es", "en", "pt", "fr", "de", "it", "ja", "ko"];

export function _revokeSubtitleBlob() {
  if (state.player.subtitleBlobUrl) {
    try { URL.revokeObjectURL(state.player.subtitleBlobUrl); } catch (_) {}
    state.player.subtitleBlobUrl = null;
  }
}

export function _clearPlayerSubtitles(player) {
  _revokeSubtitleBlob();
  state.player.activeSubtitle = null;
  if (!player || player.isDisposed()) return;
  const remote = player.remoteTextTracks?.();
  if (remote) {
    for (let i = remote.length - 1; i >= 0; i--) {
      try { player.removeRemoteTextTrack(remote[i]); } catch (_) {}
    }
  }
  const btn = player.controlBar?.getChild("SubtitleButton");
  if (btn) {
    btn.el_?.classList.remove("vjs-subtitles-active");
    btn.update();
  }
}

let _subtitleReqSeq = 0;

async function _applySubtitleSelection(player, track, tlang = null, label = "", persist = true) {
  if (!player || player.isDisposed()) return;
  const reqSeq = ++_subtitleReqSeq;
  const loadId = state.player._loadingId;
  if (!track) {
    _clearPlayerSubtitles(player);
    try { localStorage.setItem(_SUB_PREF_KEY, JSON.stringify({ enabled: false })); } catch (_) {}
    return;
  }
  const displayLabel = label || (tlang ? `${track.name} → ${tlang.toUpperCase()}` : track.name);
  try {
    const qs = new URLSearchParams({ baseUrl: track.baseUrl });
    if (tlang) qs.set("tlang", tlang);
    const data = await api.get(`/api/youtube/subtitle?${qs.toString()}`);
    if (player.isDisposed() || reqSeq !== _subtitleReqSeq || loadId !== state.player._loadingId) return;
    const vtt = String(data?.vtt || "").trim();
    if (!vtt) throw new Error("Subtítulos vacíos");
    _clearPlayerSubtitles(player);
    const blob = new Blob([vtt], { type: "text/vtt;charset=utf-8" });
    const blobUrl = URL.createObjectURL(blob);
    state.player.subtitleBlobUrl = blobUrl;
    state.player.activeSubtitle = {
      baseUrl: track.baseUrl,
      languageCode: track.languageCode,
      tlang: tlang || "",
      label: displayLabel,
    };
    const trackEl = player.addRemoteTextTrack({
      kind: "subtitles",
      src: blobUrl,
      srclang: tlang || track.languageCode || "es",
      label: displayLabel,
      default: true,
    }, true);
    if (trackEl?.track) trackEl.track.mode = "showing";
    const tracks = player.textTracks?.();
    if (tracks) {
      for (let i = 0; i < tracks.length; i++) {
        tracks[i].mode = tracks[i].label === displayLabel ? "showing" : "disabled";
      }
    }
    try {
      if (persist) localStorage.setItem(_SUB_PREF_KEY, JSON.stringify({
        enabled: true,
        languageCode: track.languageCode,
        tlang: tlang || "",
      }));
    } catch (_) {}
    const btn = player.controlBar?.getChild("SubtitleButton");
    if (btn) {
      btn.el_?.classList.add("vjs-subtitles-active");
      btn.update();
    }
    toast(`Subtítulos: ${displayLabel}`);
  } catch (err) {
    toast(`No se pudieron cargar los subtítulos: ${err?.message || err}`);
  }
}

export function _registerSubtitleMenu(player) {
  const MenuButton = videojs.getComponent("MenuButton");
  const MenuItem = videojs.getComponent("MenuItem");

  class SubtitleMenuItem extends MenuItem {
    constructor(p, opts) {
      super(p, { ...opts, selectable: !opts.isHeader && !opts.isToggle, multiSelectable: false });
      if (opts.isHeader) this.addClass("vjs-menu-header-item");
      if (opts.isToggle) this.addClass("vjs-menu-toggle-item");
      if (opts.selected) this.selected(true);
    }
    handleClick() {
      const opts = this.options_;
      const p = this.player();
      if (!p || p.isDisposed() || opts.isHeader) return;
      if (opts.isToggle) {
        const btn = p.controlBar?.getChild("SubtitleButton");
        if (btn) {
          btn._translateMode = !btn._translateMode;
          btn.update();
        }
        return;
      }
      (state.player.manualPreferences ??= {}).subtitleLang = opts.tlang || opts.track?.languageCode || "";
      state.player.subtitleLang = null;
      _applySubtitleSelection(p, opts.track || null, opts.tlang || null, opts.displayLabel || "");
    }
  }

  class SubtitleButton extends MenuButton {
    constructor(p, opts) {
      super(p, opts);
      this._translateMode = false;
      this.controlText("Subtítulos (CC)");
    }
    buildCSSClass() { return `vjs-subtitles-menu-button ${super.buildCSSClass()}`; }
    createItems() {
      const p = this.player();
      const details = state.player.details;
      const tracks = details?.captionTracks || [];
      const transLangs = details?.translationLanguages || [];
      const active = state.player.activeSubtitle;

      if (!tracks.length) {
        return [new SubtitleMenuItem(p, {
          label: state.player.detailsLoading ? "Cargando subtítulos..." : "Sin subtítulos disponibles",
          isHeader: true,
        })];
      }

      if (this._translateMode) {
        const baseTrack = tracks.find((t) => t.isTranslatable && !t.isAuto)
          || tracks.find((t) => t.isTranslatable)
          || tracks[0];
        const items = [
          new SubtitleMenuItem(p, { label: "← Volver a subtítulos", isToggle: true }),
        ];
        const byCode = new Map(transLangs.map((l) => [l.languageCode, l]));
        const ordered = [];
        for (const code of _PINNED_TRANSLATE_LANGS) {
          if (byCode.has(code)) {
            ordered.push(byCode.get(code));
            byCode.delete(code);
          }
        }
        for (const l of byCode.values()) ordered.push(l);
        for (const lang of ordered) {
          const isSel = Boolean(active && active.tlang === lang.languageCode);
          items.push(new SubtitleMenuItem(p, {
            label: lang.name,
            track: baseTrack,
            tlang: lang.languageCode,
            displayLabel: `${lang.name} (traducido)`,
            selected: isSel,
          }));
        }
        return items;
      }

      const items = [
        new SubtitleMenuItem(p, { label: "Desactivados", track: null, selected: !active }),
      ];
      for (const t of tracks) {
        const lbl = t.isAuto ? `${t.name} (automático)` : t.name;
        const isSel = Boolean(active && !active.tlang && active.baseUrl === t.baseUrl);
        items.push(new SubtitleMenuItem(p, {
          label: lbl,
          track: t,
          tlang: null,
          displayLabel: lbl,
          selected: isSel,
        }));
      }
      if (transLangs.length && tracks.some((t) => t.isTranslatable)) {
        items.push(new SubtitleMenuItem(p, {
          label: "Traducir automáticamente ▸",
          isToggle: true,
        }));
      }
      return items;
    }
  }

  if (!videojs.getComponent("SubtitleMenuItem")) videojs.registerComponent("SubtitleMenuItem", SubtitleMenuItem);
  if (!videojs.getComponent("SubtitleButton")) videojs.registerComponent("SubtitleButton", SubtitleButton);
  player.controlBar.addChild("SubtitleButton", {}, player.controlBar.children().length - 1);
}

function _findChapterAtTime(chapters, secs) {
  if (!Array.isArray(chapters) || !chapters.length || !Number.isFinite(secs)) return null;
  let match = null;
  for (const ch of chapters) {
    if (secs >= ch.startTime - 0.1) match = ch;
    else break;
  }
  return match;
}

export function _registerChapterButton(player) {
  const Button = videojs.getComponent("Button");
  class ChapterDisplayButton extends Button {
    constructor(p, opts) {
      super(p, opts);
      this.el_.style.display = "none";
      this.controlText("Capítulos");
    }
    buildCSSClass() { return "vjs-chapter-display-btn vjs-control vjs-button"; }
    handleClick() {
      const p = this.player();
      if (!p || p.isDisposed()) return;
      _toggleChaptersPopover(p);
    }
  }
  if (!videojs.getComponent("ChapterDisplayButton")) videojs.registerComponent("ChapterDisplayButton", ChapterDisplayButton);
  const idx = Math.min(4, player.controlBar.children().length);
  player.controlBar.addChild("ChapterDisplayButton", {}, idx);
}

let _chaptersPopoverCleanup = null;

function _toggleChaptersPopover(player) {
  const existing = player.el()?.querySelector(".vjs-chapters-popover");
  if (existing) {
    if (_chaptersPopoverCleanup) _chaptersPopoverCleanup(false);
    else existing.remove();
    return;
  }
  const chapters = state.player.details?.chapters || [];
  if (!chapters.length) return;
  const prevFocus = document.activeElement instanceof HTMLElement ? document.activeElement : null;
  const curTime = Number(player.currentTime() || 0);
  const activeCh = _findChapterAtTime(chapters, curTime);
  const pop = document.createElement("div");
  pop.className = "vjs-chapters-popover";
  pop.setAttribute("role", "dialog");
  pop.setAttribute("aria-label", "Capítulos");
  pop.innerHTML = `
    <div class="vjs-chapters-popover-hdr">
      <span>Capítulos (${chapters.length})</span>
      <button type="button" class="vjs-chapters-popover-close" aria-label="Cerrar">${PLAYER_ICONS.close(14)}</button>
    </div>
    <div class="vjs-chapters-popover-list">
      ${chapters.map((ch) => `
        <button type="button" class="vjs-chapters-popover-item${activeCh === ch ? " is-active" : ""}" data-seek-sec="${Math.floor(ch.startTime)}">
          <span class="vjs-chapters-popover-time">${_formatTime(ch.startTime)}</span>
          <span class="vjs-chapters-popover-title">${escapeHtml(ch.title)}</span>
        </button>
      `).join("")}
    </div>
  `;
  const closePopover = (restoreFocus = false) => {
    document.removeEventListener("keydown", onKeyDown, true);
    document.removeEventListener("pointerdown", onOutsidePointer, true);
    _chaptersPopoverCleanup = null;
    pop.remove();
    if (restoreFocus) prevFocus?.focus?.();
  };
  const onKeyDown = (ev) => {
    if (ev.key === "Escape") {
      ev.preventDefault();
      ev.stopPropagation();
      closePopover(true);
    }
  };
  const onOutsidePointer = (ev) => {
    if (pop.contains(ev.target)) return;
    if (ev.target.closest?.(".vjs-chapter-display-btn")) return;
    closePopover(false);
  };
  _chaptersPopoverCleanup = closePopover;
  pop.addEventListener("click", (ev) => {
    ev.stopPropagation();
    if (ev.target.closest(".vjs-chapters-popover-close")) {
      closePopover(true);
      return;
    }
    const row = ev.target.closest("[data-seek-sec]");
    if (row) {
      if (_partyIsGuest()) {
        toast("Solo el host puede cambiar la posición en Watch Party.");
        closePopover(true);
        return;
      }
      const sec = Number(row.dataset.seekSec);
      if (Number.isFinite(sec) && !player.isDisposed()) {
        player.currentTime(sec);
        player.play().catch(() => {});
      }
      closePopover(true);
    }
  });
  player.el().appendChild(pop);
  document.addEventListener("keydown", onKeyDown, true);
  document.addEventListener("pointerdown", onOutsidePointer, true);
  const focusTarget = pop.querySelector(".vjs-chapters-popover-item.is-active")
    || pop.querySelector(".vjs-chapters-popover-close");
  focusTarget?.focus?.();
}

export function _renderPlayerChapters(player, chapters) {
  if (!player || player.isDisposed()) return;
  const holder = player.el()?.querySelector(".vjs-progress-holder");
  if (holder) {
    const old = holder.querySelector(".vjs-chapter-markers");
    if (old) old.remove();
    const dur = Number(player.duration() || state.player.current?.duration || 0);
    if (Array.isArray(chapters) && chapters.length > 1 && Number.isFinite(dur) && dur > 0) {
      const wrap = document.createElement("div");
      wrap.className = "vjs-chapter-markers";
      for (const ch of chapters) {
        if (ch.startTime <= 0.5 || ch.startTime >= dur - 0.5) continue;
        const pct = (ch.startTime / dur) * 100;
        const tick = document.createElement("span");
        tick.className = "vjs-chapter-marker";
        tick.style.left = `${pct.toFixed(3)}%`;
        wrap.appendChild(tick);
      }
      holder.appendChild(wrap);
    }
  }
  const btn = player.controlBar?.getChild("ChapterDisplayButton");
  if (btn?.el_) {
    if (Array.isArray(chapters) && chapters.length) {
      btn.el_.style.display = "inline-flex";
      _updateCurrentChapterIndicator(player, Number(player.currentTime() || 0));
    } else {
      btn.el_.style.display = "none";
      btn.el_.textContent = "";
    }
  }
}

export function _updateCurrentChapterIndicator(player, currentTime) {
  const chapters = state.player.details?.chapters;
  if (!chapters?.length || !player || player.isDisposed()) return;
  const btn = player.controlBar?.getChild("ChapterDisplayButton");
  if (!btn?.el_) return;
  const ch = _findChapterAtTime(chapters, currentTime);
  const label = ch ? `${ch.title} ▸` : "";
  if (btn.el_.dataset.chapterLabel !== label) {
    btn.el_.dataset.chapterLabel = label;
    btn.el_.innerHTML = `<span class="vjs-chapter-display-text">${escapeHtml(ch ? ch.title : "")}</span><span class="vjs-chapter-display-caret">▾</span>`;
    btn.el_.title = ch ? `Capítulo: ${ch.title} (clic para ver todos)` : "Capítulos";
  }
}

export function _attachScrubPreview(player) {
  if (!player || player.isDisposed()) return;
  const progressCtrl = player.el()?.querySelector(".vjs-progress-control");
  const holder = player.el()?.querySelector(".vjs-progress-holder");
  if (!progressCtrl || !holder || progressCtrl.querySelector(".vjs-scrub-preview")) return;

  const preview = document.createElement("div");
  preview.className = "vjs-scrub-preview hidden";
  preview.innerHTML = `
    <div class="vjs-scrub-thumb hidden"></div>
    <div class="vjs-scrub-chapter hidden"></div>
    <div class="vjs-scrub-time">0:00</div>
  `;
  progressCtrl.appendChild(preview);

  const thumbEl = preview.querySelector(".vjs-scrub-thumb");
  const chapterEl = preview.querySelector(".vjs-scrub-chapter");
  const timeEl = preview.querySelector(".vjs-scrub-time");

  const updatePreview = (clientX) => {
    const dur = Number(player.duration() || state.player.current?.duration || 0);
    if (!Number.isFinite(dur) || dur <= 0) {
      preview.classList.add("hidden");
      return;
    }
    const holderRect = holder.getBoundingClientRect();
    const ctrlRect = progressCtrl.getBoundingClientRect();
    if (holderRect.width <= 0) return;

    const pct = Math.max(0, Math.min(1, (clientX - holderRect.left) / holderRect.width));
    const hoverTime = pct * dur;
    timeEl.textContent = _formatTime(hoverTime);

    // Chapter title at hover time
    const chapters = state.player.details?.chapters || [];
    const ch = _findChapterAtTime(chapters, hoverTime);
    if (ch) {
      chapterEl.textContent = ch.title;
      chapterEl.classList.remove("hidden");
    } else {
      chapterEl.textContent = "";
      chapterEl.classList.add("hidden");
    }

    // Storyboard thumbnail sprite frame
    const sb = state.player.details?.storyboard;
    if (sb && sb.templateUrl && sb.cols > 0 && sb.rows > 0 && sb.intervalMs > 0) {
      const displayW = Math.min(180, Math.max(144, sb.frameWidth || 160));
      const aspect = sb.frameHeight > 0 && sb.frameWidth > 0 ? sb.frameHeight / sb.frameWidth : 9 / 16;
      const displayH = Math.round(displayW * aspect);
      const perSheet = sb.cols * sb.rows;
      const frameIdx = Math.max(0, Math.min(sb.frameCount - 1, Math.floor((hoverTime * 1000) / sb.intervalMs)));
      const sheetIdx = Math.floor(frameIdx / perSheet);
      const localIdx = frameIdx % perSheet;
      const col = localIdx % sb.cols;
      const row = Math.floor(localIdx / sb.cols);
      const sheetUrl = sb.templateUrl.replace("$M", String(sheetIdx));

      thumbEl.style.width = `${displayW}px`;
      thumbEl.style.height = `${displayH}px`;
      thumbEl.style.backgroundImage = `url("${sheetUrl}")`;
      thumbEl.style.backgroundSize = `${sb.cols * displayW}px ${sb.rows * displayH}px`;
      thumbEl.style.backgroundPosition = `-${col * displayW}px -${row * displayH}px`;
      thumbEl.classList.remove("hidden");
    } else {
      thumbEl.classList.add("hidden");
    }

    preview.classList.remove("hidden");
    const previewW = preview.offsetWidth || 168;
    const rawLeft = (clientX - ctrlRect.left);
    const minLeft = previewW / 2 + 6;
    const maxLeft = Math.max(minLeft, ctrlRect.width - previewW / 2 - 6);
    preview.style.left = `${Math.max(minLeft, Math.min(maxLeft, rawLeft))}px`;
  };

  progressCtrl.addEventListener("mousemove", (ev) => updatePreview(ev.clientX));
  progressCtrl.addEventListener("mouseleave", () => preview.classList.add("hidden"));
}

export function _applyVideoDetailsToPlayer(details) {
  const player = state.player.vjs;
  if (!player || player.isDisposed()) return;
  _renderPlayerChapters(player, details?.chapters || []);
  const subBtn = player.controlBar?.getChild("SubtitleButton");
  if (subBtn) {
    subBtn._translateMode = false;
    subBtn.update();
  }
  // Restore user's saved subtitle preference if enabled
  try {
    const lang = state.player.subtitleLang;
    if (lang && state.player.manualPreferences?.subtitleLang == null) {
      const tracks = details?.captionTracks || [];
      const match = tracks.find(t => t.languageCode === lang && !t.isAuto)
        || tracks.find(t => t.languageCode === lang);
      if (match) {
        _applySubtitleSelection(player, match, null, match.name, false);
        return;
      }
      state.player.preferenceNotes.subtitles = "Subtítulos " + lang + " no disponibles. Se usa el ajuste global.";
    }
    const raw = localStorage.getItem(_SUB_PREF_KEY);
    if (raw) {
      const pref = JSON.parse(raw);
      if (pref?.enabled && details?.captionTracks?.length) {
        const tracks = details.captionTracks;
        if (pref.tlang) {
          const base = tracks.find((t) => t.isTranslatable && !t.isAuto) || tracks.find((t) => t.isTranslatable) || tracks[0];
          if (base) {
            const langObj = (details.translationLanguages || []).find((l) => l.languageCode === pref.tlang);
            _applySubtitleSelection(player, base, pref.tlang, langObj ? `${langObj.name} (traducido)` : "");
          }
        } else if (pref.languageCode) {
          const exact = tracks.find((t) => t.languageCode === pref.languageCode && !t.isAuto)
            || tracks.find((t) => t.languageCode === pref.languageCode);
          if (exact) _applySubtitleSelection(player, exact, null, exact.isAuto ? `${exact.name} (automático)` : exact.name);
        }
      }
    }
  } catch (_) {}
}

export function _mountVjsDuotoneIcons(player) {
  const root = player?.el?.();
  if (!root) return;
  const setIcon = (selector, html) => {
    const el = root.querySelector(selector);
    if (el) el.innerHTML = html;
  };
  setIcon(".vjs-big-play-button .vjs-icon-placeholder", PLAYER_ICONS.play(30));
  setIcon(
    ".vjs-play-control .vjs-icon-placeholder",
    `<span class="pz-vjs-ico pz-vjs-ico--play">${PLAYER_ICONS.play(18)}</span>` +
      `<span class="pz-vjs-ico pz-vjs-ico--pause">${PLAYER_ICONS.pause(18)}</span>` +
      `<span class="pz-vjs-ico pz-vjs-ico--replay">${PLAYER_ICONS.replay(18)}</span>`,
  );
  setIcon(
    ".vjs-mute-control .vjs-icon-placeholder",
    `<span class="pz-vjs-ico pz-vjs-ico--vol-high">${PLAYER_ICONS.volHigh(18)}</span>` +
      `<span class="pz-vjs-ico pz-vjs-ico--vol-low">${PLAYER_ICONS.volLow(18)}</span>` +
      `<span class="pz-vjs-ico pz-vjs-ico--vol-mute">${PLAYER_ICONS.volMute(18)}</span>`,
  );
  setIcon(".vjs-subtitles-menu-button .vjs-icon-placeholder", PLAYER_ICONS.subtitles(18));
  setIcon(".vjs-quality-button .vjs-icon-placeholder", PLAYER_ICONS.quality(18));
  setIcon(".vjs-audio-lang-button .vjs-icon-placeholder", PLAYER_ICONS.audioLang(18));
  setIcon(
    ".vjs-theater-button .vjs-icon-placeholder",
    `<span class="pz-vjs-ico pz-vjs-ico--theater">${PLAYER_ICONS.theater(18)}</span>` +
      `<span class="pz-vjs-ico pz-vjs-ico--theater-on">${PLAYER_ICONS.theaterActive(18)}</span>`,
  );
  setIcon(".vjs-picture-in-picture-control .vjs-icon-placeholder", PLAYER_ICONS.pip(18));
  setIcon(
    ".vjs-fullscreen-control .vjs-icon-placeholder",
    `<span class="pz-vjs-ico pz-vjs-ico--fs">${PLAYER_ICONS.fullscreen(18)}</span>` +
      `<span class="pz-vjs-ico pz-vjs-ico--fs-exit">${PLAYER_ICONS.fullscreenExit(18)}</span>`,
  );
  const spinnerEl = root.querySelector(".vjs-loading-spinner");
  if (spinnerEl && !spinnerEl.querySelector(".pz-spinner-svg")) {
    spinnerEl.insertAdjacentHTML("beforeend", PLAYZI_SPINNER_SVG);
  }
  const playProgressEl = root.querySelector(".vjs-play-progress");
  if (playProgressEl && !playProgressEl.querySelector(".vjs-scrubber-thumb")) {
    playProgressEl.insertAdjacentHTML(
      "beforeend",
      `<span class="vjs-scrubber-thumb" aria-hidden="true">${MASCOT_SCRUBBER_SVG}</span>`,
    );
  }
}

export function _registerTheaterBtn(player) {
  const Button = videojs.getComponent("Button");

  class TheaterButton extends Button {
    constructor(p, opts) {
      super(p, opts);
      this.controlText("Modo teatro");
      if (state.player.theaterMode) this.el_.classList.add("vjs-theater-active");
    }
    buildCSSClass() { return "vjs-theater-button vjs-control vjs-button"; }
    handleClick() {
      state.player.theaterMode = !state.player.theaterMode;
      const layout = document.querySelector(".watch-layout--video");
      if (layout) layout.classList.toggle("watch-layout--theater", state.player.theaterMode);
      const watchView = $("#view-watch");
      if (watchView) watchView.classList.toggle("watch-theater-active", state.player.theaterMode);
      this.el_.classList.toggle("vjs-theater-active", state.player.theaterMode);
      if (state.player.theaterMode && runtime._partyUsersCardOpen) {
        runtime._partyUsersCardOpen = false;
        _updateWatchPartyBar();
      }
    }
  }

  if (!videojs.getComponent("TheaterButton")) videojs.registerComponent("TheaterButton", TheaterButton);
  player.controlBar.addChild("TheaterButton", {}, player.controlBar.children().length - 1);
}

// ── Mini player ───────────────────────────────────────────────────────────────
