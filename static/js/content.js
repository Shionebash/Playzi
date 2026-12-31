import { api } from "./api.js";
import { state } from "./state.js";
import { escapeHtml, toast } from "./utils.js";
import { renderHome, renderRecom, renderSearch, renderShorts } from "./views/home.js";
import { setCompanionSuspended, startMascotSync, stopMascotSync, updateMascotWidgets } from "./companion/mascot.js";

const scopes = { home: "Inicio", search: "Búsqueda", recommendations: "Recomendados" };
const kinds = { keyword: "Palabra clave", channel_id: "ID de canal", shorts: "Shorts" };

export function channelId(item) {
  return item.channelId || item.channelUrl?.match(/\/channel\/([\w-]+)/)?.[1]
    || (item.sourceChannelId && state.channels.find(c => c.id === item.sourceChannelId)?.channelId) || "";
}

const revisions = new Map();
export async function visibleItems(view, items) {
  const revision = (revisions.get(view) || 0) + 1;
  revisions.set(view, revision);
  const scope = ["home", "search"].includes(view) ? view : "recommendations";
  const candidates = items.map((item, index) => ({
    index, channelId: channelId(item), title: item.title || item.name, channel: item.channel,
    url: item.url || item.target, resultType: item.resultType, durationText: item.durationText, isShort: item.isShort,
  }));
  try {
    const result = await api.post("/api/content/filter", { items: candidates, scope });
    if (revision !== revisions.get(view) || (view !== "related" && state.view !== view)) return;
    return {
      items: result.items.map(row => items[row.index]),
    };
  } catch (err) { toast(err.message); }
}

export function contentSettings() {
  const rules = state.content?.rules || [];
  return `<section class="config-panel" id="content-settings">
    <div class="config-card-hdr">
      <span class="section-title">Filtros de contenido</span>
      <span class="meta">Se aplican antes de paginar y cargar miniaturas</span>
    </div>
    <div class="content-filter-bar">
      <select class="form-input pz-select" data-kind>${Object.entries(kinds).map(([id,label]) => `<option value="${id}">${label}</option>`).join("")}</select>
      <input class="form-input" data-value placeholder="Palabra o ID de canal (UC…)" maxlength="160">
      <button type="button" class="btn btn-primary btn-sm" data-content="add">Añadir filtro</button>
    </div>
    <div class="content-scopes-row">
      ${Object.entries(scopes).map(([id,label]) => `<label class="content-scope-chip"><input type="checkbox" data-scope value="${id}" checked><span>${label}</span></label>`).join("")}
    </div>
    <div class="content-rules-list">
      ${rules.length ? rules.map(r => `<div class="content-rule-row">
        <div class="content-rule-info">
          <span class="party-pill">${escapeHtml(kinds[r.kind] || r.kind)}</span>
          <strong>${escapeHtml(r.value || "Todos")}</strong>
          <span class="meta">${r.scopes.map(s => scopes[s]).join(", ")}</span>
        </div>
        <div class="content-rule-actions">
          <button type="button" class="btn btn-subtle btn-sm" data-content="toggle" data-rule="${r.id}">${r.enabled ? "Pausar" : "Activar"}</button>
          <button type="button" class="btn btn-subtle btn-sm" data-content="delete" data-rule="${r.id}">Deshacer</button>
        </div>
      </div>`).join("") : `<div class="config-field-hint">Aún no hay reglas activas.</div>`}
    </div>
  </section>`;
}

export function channelSettings(id) {
  if (!id) return "";
  const pref = state.content?.preferences?.[id] || {};
  return `<details><summary>Preferencias de reproducción</summary>
    <div class="card-actions">
      <label>Calidad <select class="form-input" data-quality>${["","best","2160p","1440p","1080p","720p","480p","360p"].map(q => `<option value="${q}" ${q === pref.quality ? "selected" : ""}>${q || "Global"}</option>`).join("")}</select></label>
      <label>Audio <input class="form-input" data-lang value="${escapeHtml(pref.audioLang || "")}" placeholder="es, en…"></label>
      <label>Subtítulos <input class="form-input" data-sub value="${escapeHtml(pref.subtitleLang || "")}" placeholder="es, en…"></label>
      <button class="btn btn-primary" data-content="save" data-channel="${escapeHtml(id)}">Guardar para este canal</button>
    </div><small>Deja en blanco para usar los ajustes globales.</small></details>`;
}

function redraw() {
  const view = state.view;
  if (view === "search") renderSearch();
  else if (view === "home") renderHome();
  else if (view === "recom") renderRecom();
  else if (view === "shorts") renderShorts();
  const panel = document.querySelector("#content-settings");
  if (panel) panel.outerHTML = contentSettings();
}

async function change(button) {
  const { content: action, channel, rule } = button.dataset;
  if (action === "focus") {
    const on = document.body.classList.toggle("watch-focus");
    document.querySelectorAll('[data-content="focus"]').forEach(el => el.setAttribute("aria-pressed", String(on)));
    if (on) { stopMascotSync(); setCompanionSuspended(true); }
    else { startMascotSync(); updateMascotWidgets(); setCompanionSuspended(false); }
    return;
  }
  let payload = { action, id: Number(rule) };
  if (action === "hide") {
    payload = { action: "add", kind: "channel_id", value: channel, scopes: ["home","recommendations"] };
  } else if (action === "add") {
    const kind = document.querySelector("#content-settings [data-kind]").value;
    const value = kind === "shorts" ? "" : document.querySelector("#content-settings [data-value]").value.trim();
    const selected = [...document.querySelectorAll("#content-settings [data-scope]:checked")].map(el => el.value);
    if (!selected.length || (!value && kind !== "shorts")) return toast("Completa la regla y elige dónde aplicarla.");
    payload = { action, kind, value, scopes: selected };
  } else if (action === "save") {
    const read = key => button.closest("details").querySelector("[data-" + key + "]").value.trim();
    payload = { action, channelId: channel, quality: read("quality"), audioLang: read("lang"), subtitleLang: read("sub") };
  }
  state.content = await api.post("/api/content", payload);
  if (action === "save") return toast("Preferencias del canal guardadas");
  redraw();
  if (action === "hide") {
    const ruleId = state.content.added;
    toast("Canal oculto en Inicio y Recomendados", {
      actionLabel: "Deshacer",
      onAction: async () => {
        try {
          state.content = await api.post("/api/content", { action: "delete", id: Number(ruleId) });
          redraw();
          toast("Canal restaurado");
        } catch (err) { toast(err.message); }
      },
    });
  } else toast("Filtros actualizados");
}

document.addEventListener("click", event => {
  const button = event.target.closest("[data-content]");
  if (!button) return;
  event.preventDefault();
  button.disabled = true;
  change(button).catch(err => toast(err.message)).finally(() => { button.disabled = false; });
});
