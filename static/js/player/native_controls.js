import { api } from "../api.js";
import { _partyCanSeek } from "../party.js";
import { state } from "../state.js";
import { escapeHtml as html, toast } from "../utils.js";
import { loadWebPlayerItem } from "./engine.js";
import { scheduleLibmpvBoundsSync } from "./libmpv_bridge.js";
import { markDeviceChangeWindow } from "../views/stats.js";

const path = "/api/libmpv/controls";
const button = (action, label) => `<button type="button" class="btn btn-ghost" data-adjust="${action}">${label}</button>`;
const option = (id, label, selected) => `<option value="${html(id)}" ${selected ? "selected" : ""}>${html(label)}</option>`;
const dropdown = (id, label, choices) => `<label class="native-field">${label}<select class="form-input" data-adjust="${id}">${choices}</select></label>`;

function offsets(kind, label, seconds) {
  if (seconds == null) return "";
  return `<div class="native-row"><span>${label}</span>${button(kind + "-", "−50 ms")}
    <output>${Math.round(seconds * 1000)} ms</output>${button(kind + "+", "+50 ms")}</div>`;
}

export function controlsHtml(panel, captions, audioTracks = []) {
  const caps = panel.engineCapabilities;
  const tracks = kind => panel.tracks.filter(t => t.kind === kind);
  const choices = kind => tracks(kind).map(t => option(t.id, [t.lang, t.title].filter(Boolean).join(" · ") || "Pista " + t.id, t.selected)).join("");
  const sub = option(0, "Desactivados", !tracks("sub").some(t => t.selected)) + choices("sub")
    + captions.map((c, i) => option("yt-" + i, c.name + (c.isAuto ? " (automático)" : ""), false)).join("");
  return `<div class="section-hdr"><h2>Reproducción</h2>${button("close", "Cerrar")}</div>
    ${caps.audioDeviceSelection ? dropdown("device", "Salida de audio", panel.devices.map(([id,label]) =>
      option(id, id === "auto" ? "Seguir al sistema" : label, panel.device === id)).join("")) : ""}
    ${panel.notice ? `<p role="status">${html(panel.notice)}</p>` : ""}
    ${caps.perDeviceEq ? `<fieldset><legend>Ecualizador de esta salida · dB</legend>
      <div class="native-eq">${panel.bands.map((freq,i) => `<label>${freq >= 1000 ? freq/1000 + "k" : freq}
        <input type="range" min="-12" max="12" step="1" value="${panel.eq[i]}" data-band="${i}" aria-label="${freq} Hz">
        <output>${panel.eq[i]}</output></label>`).join("")}</div>
      <div class="native-row">${button("flat","Plano")}${button("apply","Guardar EQ")}</div></fieldset>` : ""}
    ${caps.audioTracks && audioTracks.length > 1 ? dropdown("language", "Idioma de YouTube",
      audioTracks.map(t => option(t.lang, t.label || t.name || t.lang, state.player.audioLang ? t.lang === state.player.audioLang : t.isDefault)).join("")) : ""}
    ${caps.audioTracks && tracks("audio").length ? dropdown("audio","Pista de audio",choices("audio")) : ""}
    ${caps.subtitles ? dropdown("subtitle","Subtítulos",sub) : ""}
    ${caps.avSyncOffset ? `<fieldset><legend>Sincronización</legend>
      ${offsets("audio","Audio",panel.audioDelay)}${caps.subtitles ? offsets("sub","Subtítulos",panel.subDelay) : ""}
      ${button("reset","Restablecer")}</fieldset>` : ""}
    ${caps.screenshot ? `<div class="native-row"><label><input type="checkbox" data-include checked> Incluir subtítulos</label>${button("capture","Guardar PNG")}</div>` : ""}`;
}

async function captionCommand(track) {
  const result = await api.get("/api/youtube/subtitle?baseUrl=" + encodeURIComponent(track.baseUrl));
  return {action:"caption", vtt:result.vtt, lang:track.languageCode || ""};
}

export async function restoreNativeSubtitles(loadId) {
  const p = state.player;
  const manual = p.manualPreferences?.nativeSubtitle;
  const lang = manual?.lang || p.subtitleLang;
  const generation = p.nativeGeneration;
  if (!generation || p.libmpvAudioOnly || !p.details || p._loadingId !== loadId ||
      p.libmpvState?.idleActive || p.libmpvState?.width === 0 ||
      (!lang && !manual) || p.nativeCaptionLoad === loadId) return;
  p.nativeCaptionLoad = loadId;
  try {
    if (manual?.id != null) {
      await api.post(path, {generation,action:"subtitle",id:manual.id});
      return;
    }
    const track = p.details.captionTracks?.find(t => t.languageCode === lang);
    if (!track) throw Error("Idioma no disponible");
    const command = await captionCommand(track);
    if (p._loadingId !== loadId || p.manualPreferences?.nativeSubtitle !== manual) return;
    await api.post(path, {generation,...command});
  } catch {
    if (p._loadingId === loadId) p.preferenceNotes.subtitles = "No se pudieron activar los subtítulos en " + lang;
  }
}

export function closeNativeControls() {
  document.getElementById("nativePanel")?.remove();
  scheduleLibmpvBoundsSync();
}

export async function openPanel() {
  const root = document.getElementById("modalRoot");
  const generation = state.player.nativeGeneration;
  if (!root || !generation) return;
  let panel = await api.get(path);
  if (panel.generation !== generation || generation !== state.player.nativeGeneration) return;
  const captions = state.player.details?.captionTracks || [];
  const overlay = document.createElement("div");
  overlay.id = "nativePanel";
  overlay.className = "modal-backdrop";
  overlay.innerHTML = '<section class="modal native-panel" role="dialog" aria-label="Reproducción"></section>';
  const box = overlay.firstElementChild;
  const draw = () => { box.innerHTML = controlsHtml(panel,captions,state.player.audioTracks || []); };
  draw();
  closeNativeControls();
  if (document.fullscreenElement) document.fullscreenElement.appendChild(overlay);
  else root.replaceChildren(overlay);
  scheduleLibmpvBoundsSync();
  box.querySelector("button")?.focus();
  overlay.addEventListener("input", ({target}) => {
    if (target.matches("[data-band]")) target.nextElementSibling.textContent = target.value;
  });
  let busy = false;
  async function run(el) {
    const key = el.dataset.adjust;
    if (key === "close") return closeNativeControls();
    if (busy || !key) return;
    busy = true;
    const gains = [...box.querySelectorAll("[data-band]")].map(e => Number(e.value));
    try {
      let cmd;
      if (key === "language") {
        const s = state.player.libmpvState;
        (state.player.manualPreferences ??= {}).audioLang = el.value;
        closeNativeControls();
        await loadWebPlayerItem(state.player.index, {
          keepAudioLang:true, preserveParty:true, resumeTime:s?.positionSecs,
          resumePaused:s?.paused, resumeRate:s?.speed,
        });
        return;
      }
      if (key === "device") cmd = {action:key,id:el.value};
      else if (key === "audio" || key === "subtitle") {
        const external = el.value.startsWith("yt-");
        if (key === "subtitle") {
          const lang = external ? captions[Number(el.value.slice(3))].languageCode : "";
          const manual = state.player.manualPreferences ??= {};
          manual.subtitleLang = lang;
          manual.nativeSubtitle = external ? {lang} : {id:Number(el.value)};
        }
        cmd = external ? await captionCommand(captions[Number(el.value.slice(3))]) : {action:key,id:Number(el.value)};
      } else if (key === "reset") cmd = {action:"resetDelay"};
      else if (key === "capture") cmd = {action:"screenshot",subtitles:box.querySelector("[data-include]").checked,title:state.player.current?.title || ""};
      else if (key === "apply" || key === "flat") cmd = {action:"equalizer",gains:key === "flat" ? gains.fill(0) : gains};
      else cmd = {action:"delay",subtitle:key.startsWith("sub"),steps:key.endsWith("+") ? 1 : -1};
      if (!box.isConnected) return;
      if (cmd.action === "device") markDeviceChangeWindow();
      panel = await api.post(path,{generation,...cmd});
      if (!box.isConnected) return;
      if (panel.file) toast("Captura guardada en " + panel.file);
      if (!["apply","flat","device"].includes(key)) panel.eq = gains;
      if (key === "apply") toast("Ecualizador guardado");
      const include = box.querySelector("[data-include]")?.checked;
      draw();
      if (include != null) box.querySelector("[data-include]").checked = include;
      box.querySelector('[data-adjust="' + key + '"]')?.focus({preventScroll:true});
    } catch (e) { draw(); toast(e.message); }
    finally { busy = false; }
  }
  overlay.addEventListener("click", ({target}) => {
    if (target === overlay) closeNativeControls();
    else if (target.matches("button[data-adjust]")) run(target);
  });
  overlay.addEventListener("change", ({target}) => { if (target.matches("select[data-adjust]")) run(target); });
  overlay.addEventListener("keydown", e => {
    e.stopPropagation();
    if (e.key === "Escape") closeNativeControls();
  });
}

document.addEventListener("click", event => {
  const el = event.target.closest("[data-native-controls]");
  if (!el || !state.player.nativeGeneration) return;
  const action = el.dataset.nativeControls;
  if (action === "open") openPanel().catch(e => toast(e.message));
  else if (_partyCanSeek()) api.post(path,{action:"frame",generation:state.player.nativeGeneration,back:action==="back"}).catch(e=>toast(e.message));
});
