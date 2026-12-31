import { api } from "../api.js";
import { UI_ICONS } from "../icons.js";
import { $, state } from "../state.js";
import { escapeHtml, thumbSrc, toast } from "../utils.js";
import { attachModalA11y } from "./modals.js";

export function openUniversalImportModal(onSaved) {
  const root = $("#modalRoot");
  if (!root) return;

  let parsedName = "Playlist importada";
  let candidates = [];
  let resolved = [];

  root.innerHTML = `
    <div class="modal-backdrop" id="universalImportBackdrop">
      <div class="modal modal--wide">
        <div class="modal-header">
          <h2 class="section-title">Importador Universal de Playlists</h2>
          <button type="button" class="icon-btn" id="closeUniversalImport" title="Cerrar" aria-label="Cerrar">${UI_ICONS.close(16)}</button>
        </div>
        <div class="modal-body" style="display:flex;flex-direction:column;min-height:0;overflow:hidden">
          <p class="meta" style="margin-bottom:12px">
            Importa archivos <strong>.m3u / .m3u8</strong>, JSON, listas de texto (<code>Artista - Canción</code>) o URLs públicas.
          </p>

          <div id="uniImportStep1" style="display:flex;flex-direction:column;gap:10px;overflow:auto">
            <div style="display:flex;gap:8px;flex-wrap:wrap;align-items:center">
              <label class="btn btn-ghost btn-sm btn-with-ico" style="cursor:pointer">
                ${UI_ICONS.folder(15)}<span>Cargar archivo (.m3u, .m3u8, .txt, .json)</span>
                <input type="file" id="uniImportFile" accept=".m3u,.m3u8,.txt,.json" style="display:none">
              </label>
              <select id="uniImportScope" class="form-input" style="width:auto;min-width:150px">
                <option value="music">Resolver en YT Music</option>
                <option value="youtube">Resolver en YouTube</option>
              </select>
            </div>
            <input id="uniImportUrl" class="form-input" placeholder="O pega una URL pública de playlist (opcional)...">
            <textarea id="uniImportText" class="form-input" rows="7" placeholder="#EXTM3U&#10;#EXTINF:215,Kavinsky - Nightcall&#10;o una canción por línea:&#10;Daft Punk - Instant Crush&#10;Nujabes - Feather"></textarea>
            <div class="modal-actions">
              <button type="button" class="btn btn-ghost" id="uniCancelBtn">Cancelar</button>
              <button type="button" class="btn btn-primary" id="uniParseBtn">Analizar y buscar coincidencias</button>
            </div>
          </div>

          <div id="uniImportStep2" class="hidden" style="display:flex;flex-direction:column;gap:10px;min-height:0;flex:1">
            <div style="display:flex;gap:8px;align-items:center;flex-wrap:wrap">
              <input id="uniPlaylistName" class="form-input" style="flex:1;min-width:200px" placeholder="Nombre de la playlist">
              <span class="meta" id="uniResolveSummary"></span>
            </div>
            <div id="uniResolvedList" style="overflow:auto;max-height:46vh;display:flex;flex-direction:column;gap:6px;padding-right:4px"></div>
            <div class="modal-actions" style="justify-content:space-between">
              <button type="button" class="btn btn-ghost" id="uniBackBtn">← Volver</button>
              <button type="button" class="btn btn-primary" id="uniSaveBtn">Guardar playlist</button>
            </div>
          </div>
        </div>
      </div>
    </div>
  `;

  const backdrop = $("#universalImportBackdrop");
  const ctrl = attachModalA11y(backdrop, () => {
    if (root.contains(backdrop)) root.innerHTML = "";
  });
  const close = () => ctrl.close();
  $("#closeUniversalImport")?.addEventListener("click", close);
  $("#uniCancelBtn")?.addEventListener("click", close);
  $("#universalImportBackdrop")?.addEventListener("click", (ev) => {
    if (ev.target?.id === "universalImportBackdrop") close();
  });

  $("#uniImportFile")?.addEventListener("change", (ev) => {
    const file = ev.target.files?.[0];
    if (!file) return;
    parsedName = file.name.replace(/\.[^.]+$/, "") || parsedName;
    const reader = new FileReader();
    reader.onload = () => {
      const ta = $("#uniImportText");
      if (ta) ta.value = String(reader.result || "");
      toast(`Archivo cargado: ${file.name}`);
    };
    reader.readAsText(file);
  });

  $("#uniBackBtn")?.addEventListener("click", () => {
    $("#uniImportStep2")?.classList.add("hidden");
    $("#uniImportStep1")?.classList.remove("hidden");
  });

  $("#uniParseBtn")?.addEventListener("click", async () => {
    const url = ($("#uniImportUrl")?.value || "").trim();
    const text = ($("#uniImportText")?.value || "").trim();
    const scope = $("#uniImportScope")?.value || "music";
    if (!url && !text) {
      toast("Pega una lista, carga un archivo o introduce una URL");
      return;
    }

    const btn = $("#uniParseBtn");
    btn.disabled = true;
    btn.textContent = "Analizando...";

    try {
      const parsed = await api.post("/api/playlists/import/parse", {
        url,
        text,
        name: parsedName,
      });
      parsedName = parsed.suggestedName || parsedName;
      candidates = Array.isArray(parsed.candidates) ? parsed.candidates : [];
      if (!candidates.length) {
        toast("No se encontraron canciones válidas en la entrada");
        return;
      }

      btn.textContent = `Buscando ${Math.min(candidates.length, 40)} canciones...`;
      const res = await api.post("/api/playlists/import/resolve", {
        candidates: candidates.slice(0, 40),
        scope,
      });
      resolved = Array.isArray(res.items) ? res.items : [];

      const matchedCount = resolved.filter((r) => r.matched && r.item).length;
      $("#uniPlaylistName").value = parsedName;
      $("#uniResolveSummary").textContent = `${matchedCount}/${resolved.length} coincidencias`;
      $("#uniResolvedList").innerHTML = resolved.map((r, idx) => {
        const it = r.item;
        const pct = Math.round((Number(r.confidence) || 0) * 100);
        return `
          <label class="queue-item" style="cursor:pointer;opacity:${it ? "1" : "0.55"}">
            <input type="checkbox" data-uni-idx="${idx}" ${it ? "checked" : "disabled"} style="margin-right:8px">
            ${it?.thumbnail ? `<img class="queue-thumb" src="${escapeHtml(thumbSrc(it.thumbnail))}" alt="">` : `<div class="queue-thumb"></div>`}
            <div class="queue-info">
              <div class="queue-title">${escapeHtml(it?.title || r.query)}</div>
              <div class="queue-meta">
                ${it ? `${escapeHtml(it.channel || "")} · Match ${pct}%` : "Sin coincidencia encontrada"}
                · Origen: ${escapeHtml(r.query)}
              </div>
            </div>
          </label>
        `;
      }).join("");

      $("#uniImportStep1")?.classList.add("hidden");
      $("#uniImportStep2")?.classList.remove("hidden");
    } catch (err) {
      toast(err.message || "No se pudo analizar la playlist");
    } finally {
      btn.disabled = false;
      btn.textContent = "Analizar y buscar coincidencias";
    }
  });

  $("#uniSaveBtn")?.addEventListener("click", async () => {
    const finalName = ($("#uniPlaylistName")?.value || "").trim() || "Playlist importada";
    const selectedItems = [];
    root.querySelectorAll("[data-uni-idx]").forEach((cb) => {
      if (cb.checked) {
        const entry = resolved[Number(cb.dataset.uniIdx)];
        if (entry?.item) selectedItems.push(entry.item);
      }
    });
    if (!selectedItems.length) {
      toast("Selecciona al menos una canción para guardar");
      return;
    }

    const saveBtn = $("#uniSaveBtn");
    saveBtn.disabled = true;
    saveBtn.textContent = "Guardando...";
    try {
      const pl = await api.post("/api/playlists", { name: finalName });
      for (const item of selectedItems) {
        await api.post(`/api/playlists/${encodeURIComponent(pl.id)}/items`, item);
      }
      const pls = await api.get("/api/playlists");
      state.playlists = pls.items || [];
      toast(`Playlist "${finalName}" guardada (${selectedItems.length} canciones)`);
      close();
      if (typeof onSaved === "function") onSaved(pl.id);
    } catch (err) {
      toast(err.message || "Error al guardar la playlist");
    } finally {
      saveBtn.disabled = false;
      saveBtn.textContent = "Guardar playlist";
    }
  });
}
