import { api } from "../api.js";
import { refreshLists, refreshSummary } from "../auth.js";
import { UI_ICONS } from "../icons.js";
import { notifyMascotSessionEvent } from "../companion/mascot.js";
import { $, DEFAULT_MUSIC_SEARCH_LIMIT, IS_TAURI, state } from "../state.js";
import { setView } from "../theme.js";
import { escapeHtml, findMatchingPlaylistByUrl, pickFolder, thumbSrc, toast } from "../utils.js";

export function attachModalA11y(backdrop, onClose, { initialFocus } = {}) {
  if (!backdrop) return { close: () => onClose?.() };
  const prevActive = document.activeElement instanceof HTMLElement ? document.activeElement : null;
  const dialog = backdrop.querySelector(".modal") || backdrop;
  if (!dialog.hasAttribute("role")) dialog.setAttribute("role", "dialog");
  dialog.setAttribute("aria-modal", "true");

  let closed = false;
  const getFocusables = () => [...dialog.querySelectorAll(
    'button:not([disabled]), [href], input:not([disabled]):not([type="hidden"]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])'
  )].filter((el) => el.offsetParent !== null || el === document.activeElement);

  const onKeyDown = (ev) => {
    if (closed) return;
    if (ev.key === "Escape") {
      ev.preventDefault();
      ev.stopPropagation();
      close();
      return;
    }
    if (ev.key === "Tab") {
      const focusables = getFocusables();
      if (!focusables.length) return;
      const first = focusables[0];
      const last = focusables[focusables.length - 1];
      if (ev.shiftKey) {
        if (document.activeElement === first || !dialog.contains(document.activeElement)) {
          ev.preventDefault();
          last.focus();
        }
      } else if (document.activeElement === last || !dialog.contains(document.activeElement)) {
        ev.preventDefault();
        first.focus();
      }
    }
  };

  const close = () => {
    if (closed) return;
    closed = true;
    document.removeEventListener("keydown", onKeyDown, true);
    backdrop.classList.add("is-closing");
    setTimeout(() => {
      onClose?.();
      if (prevActive && prevActive.isConnected && typeof prevActive.focus === "function") {
        try { prevActive.focus({ preventScroll: true }); } catch (_) {}
      }
    }, 130);
  };

  document.addEventListener("keydown", onKeyDown, true);
  requestAnimationFrame(() => {
    if (closed) return;
    if (initialFocus && typeof initialFocus.focus === "function") {
      initialFocus.focus({ preventScroll: true });
    } else {
      const focusables = getFocusables();
      if (focusables.length) focusables[0].focus({ preventScroll: true });
    }
  });

  return { close };
}

export function openConfirmModal({
  title = "Confirmar",
  message = "",
  confirmLabel = "Confirmar",
  cancelLabel = "Cancelar",
  danger = false,
} = {}) {
  const root = $("#modalRoot");
  if (!root) return Promise.resolve(false);
  return new Promise((resolve) => {
    let settled = false;
    const finish = (val) => {
      if (settled) return;
      settled = true;
      resolve(val);
    };
    root.innerHTML = `
      <div class="modal-backdrop" id="confirmModalBackdrop">
        <div class="modal" role="dialog" aria-modal="true" aria-labelledby="confirmModalTitle">
          <div class="modal-header">
            <h2 id="confirmModalTitle">${escapeHtml(title)}</h2>
            <button class="icon-btn" id="confirmModalX" type="button" aria-label="Cerrar">${UI_ICONS.close(16)}</button>
          </div>
          <div class="modal-body">
            ${message ? `<p style="margin:0">${escapeHtml(message)}</p>` : ""}
          </div>
          <div class="modal-actions">
            <button class="btn btn-ghost" type="button" id="confirmModalCancel">${escapeHtml(cancelLabel)}</button>
            <button class="btn ${danger ? "btn-danger" : "btn-primary"}" type="button" id="confirmModalOk">${escapeHtml(confirmLabel)}</button>
          </div>
        </div>
      </div>
    `;
    const backdrop = document.getElementById("confirmModalBackdrop");
    const ctrl = attachModalA11y(backdrop, () => {
      if (root.contains(backdrop)) root.innerHTML = "";
      finish(false);
    }, { initialFocus: document.getElementById(danger ? "confirmModalCancel" : "confirmModalOk") });
    document.getElementById("confirmModalX").onclick = () => ctrl.close();
    document.getElementById("confirmModalCancel").onclick = () => ctrl.close();
    backdrop.addEventListener("click", (e) => { if (e.target === backdrop) ctrl.close(); });
    document.getElementById("confirmModalOk").onclick = () => {
      finish(true);
      ctrl.close();
    };
  });
}

export function openPromptModal({
  title = "Editar",
  label = "",
  initialValue = "",
  placeholder = "",
  confirmLabel = "Guardar",
  cancelLabel = "Cancelar",
} = {}) {
  const root = $("#modalRoot");
  if (!root) return Promise.resolve(null);
  return new Promise((resolve) => {
    let settled = false;
    const finish = (val) => {
      if (settled) return;
      settled = true;
      resolve(val);
    };
    root.innerHTML = `
      <div class="modal-backdrop" id="promptModalBackdrop">
        <div class="modal" role="dialog" aria-modal="true" aria-labelledby="promptModalTitle">
          <div class="modal-header">
            <h2 id="promptModalTitle">${escapeHtml(title)}</h2>
            <button class="icon-btn" id="promptModalX" type="button" aria-label="Cerrar">${UI_ICONS.close(16)}</button>
          </div>
          <form id="promptModalForm">
            <div class="modal-body">
              <div class="field">
                ${label ? `<label for="promptModalInput">${escapeHtml(label)}</label>` : ""}
                <input id="promptModalInput" class="form-input" value="${escapeHtml(initialValue)}" placeholder="${escapeHtml(placeholder)}" autocomplete="off">
              </div>
            </div>
            <div class="modal-actions">
              <button class="btn btn-ghost" type="button" id="promptModalCancel">${escapeHtml(cancelLabel)}</button>
              <button class="btn btn-primary" type="submit">${escapeHtml(confirmLabel)}</button>
            </div>
          </form>
        </div>
      </div>
    `;
    const backdrop = document.getElementById("promptModalBackdrop");
    const input = document.getElementById("promptModalInput");
    const ctrl = attachModalA11y(backdrop, () => {
      if (root.contains(backdrop)) root.innerHTML = "";
      finish(null);
    }, { initialFocus: input });
    if (input) input.select();
    document.getElementById("promptModalX").onclick = () => ctrl.close();
    document.getElementById("promptModalCancel").onclick = () => ctrl.close();
    backdrop.addEventListener("click", (e) => { if (e.target === backdrop) ctrl.close(); });
    document.getElementById("promptModalForm").addEventListener("submit", (e) => {
      e.preventDefault();
      finish(input ? input.value : "");
      ctrl.close();
    });
  });
}

export function openAddToPlaylistModal(url, meta) {
  const playlists = state.playlists;
  const root = document.getElementById("modalRoot");
  if (!root) return;
  root.innerHTML = `
    <div class="modal-backdrop" id="modalBackdrop">
      <div class="modal">
        <div class="modal-header">
          <strong>Agregar a playlist</strong>
          <button class="icon-btn" id="modalClose" type="button" aria-label="Cerrar">${UI_ICONS.close(16)}</button>
        </div>
        <div class="modal-body">
          ${playlists.length ? `
            <div class="playlist-select-list">
              ${playlists.map((pl) => `
                <button class="playlist-select-item" type="button" data-add-to-pl-id="${escapeHtml(pl.id)}">
                  <span>▥ ${escapeHtml(pl.name)}</span>
                  <span class="meta">${pl.items?.length || 0} items</span>
                </button>
              `).join("")}
            </div>
          ` : `<p class="meta">Sin playlists. Crea una primero.</p>`}
          <hr style="margin:12px 0; border-color: var(--br)">
          <form id="newPlaylistInlineForm" class="inline-form inline-form--2col">
            <input class="form-input" name="name" placeholder="Nueva playlist..." required>
            <button class="btn btn-primary" type="submit">Crear y agregar</button>
          </form>
        </div>
      </div>
    </div>
  `;

  const backdrop = document.getElementById("modalBackdrop");
  const ctrl = attachModalA11y(backdrop, () => {
    if (root.contains(backdrop)) root.innerHTML = "";
  });
  const close = () => ctrl.close();
  document.getElementById("modalClose").onclick = close;
  backdrop.addEventListener("click", (e) => {
    if (e.target === backdrop) close();
  });

  // add to existing playlist
  root.querySelectorAll("[data-add-to-pl-id]").forEach((btn) => {
    btn.addEventListener("click", async () => {
      try {
        await api.post(`/api/playlists/${btn.dataset.addToPlId}/items`, { url, ...meta });
        toast("Agregado a playlist ✓");
        notifyMascotSessionEvent("favorite");
        close();
        const data = await api.get("/api/playlists");
        state.playlists = data.items || [];
      } catch (err) { toast(err.message); }
    });
  });

  // create new then add
  document.getElementById("newPlaylistInlineForm").addEventListener("submit", async (e) => {
    e.preventDefault();
    const name = e.target.name.value.trim();
    if (!name) return;
    try {
      const pl = await api.post("/api/playlists", { name });
      await api.post(`/api/playlists/${pl.id}/items`, { url, ...meta });
      toast(`Playlist "${name}" creada y item agregado ✓`);
      notifyMascotSessionEvent("favorite");
      close();
      const data = await api.get("/api/playlists");
      state.playlists = data.items || [];
    } catch (err) { toast(err.message); }
  });
}

export function openDownloadModal(item, kind, presetCollection = "") {
  const root = $("#modalRoot");
  const isAudio = kind === "audio";
  let quality = "1080p";
  let audioFormat = String(state.config?.audioFormat || "opus").toLowerCase();
  if (!["opus", "mp3", "m4a"].includes(audioFormat)) audioFormat = "opus";
  const dirKey = isAudio ? "audioDownloadDir" : "videoDownloadDir";
  const currentDir = () => String(state.config?.[dirKey] || state.config?.mediaRoot || "");

  root.innerHTML = `
    <div class="modal-backdrop" id="downloadModalBackdrop">
      <div class="modal">
        <div class="modal-header">
          <h2>${escapeHtml(isAudio ? "Descargar audio" : "Descargar video")}</h2>
          <button class="icon-btn" type="button" id="cancelModalX" aria-label="Cerrar">${UI_ICONS.close(16)}</button>
        </div>
        <div class="modal-body">
          <p>${escapeHtml(item.title)}</p>
          ${isAudio ? `
            <div class="field">
              <label>Formato de audio</label>
              <div class="pills">
                ${[["opus", "OPUS"], ["mp3", "MP3"], ["m4a", "M4A"]].map(([fmt, label]) => `<button class="pill ${audioFormat === fmt ? "active" : ""}" type="button" data-audio-format="${fmt}">${label}</button>`).join("")}
              </div>
            </div>
          ` : `
            <div class="field">
              <label>Calidad</label>
              <div class="pills">
                ${["4K", "1080p", "720p", "480p", "360p"].map((q) => `<button class="pill ${q === "1080p" ? "active" : ""}" type="button" data-quality="${q}">${q}</button>`).join("")}
              </div>
            </div>
          `}
          <div class="field">
            <label>Colección</label>
            <input id="collectionInput" class="form-input" placeholder="Opcional" value="${escapeHtml(presetCollection)}">
          </div>
          <div class="field">
            <label>Carpeta de destino (${isAudio ? "Música" : "Vídeos"})</label>
            <div class="modal-folder-preview">
              <span class="modal-folder-path" id="downloadModalDirPreview" title="${escapeHtml(currentDir())}">${escapeHtml(currentDir() || "Predeterminada")}</span>
              ${IS_TAURI ? `<button class="btn btn-subtle btn-sm" type="button" id="downloadModalPickDir">Cambiar...</button>` : ""}
            </div>
          </div>
        </div>
        <div class="modal-actions">
          <button class="btn btn-ghost" type="button" id="cancelModal">Cancelar</button>
          <button class="btn btn-primary" type="button" id="confirmDownload">Descargar</button>
        </div>
      </div>
    </div>
  `;
  const dlBackdrop = document.getElementById("downloadModalBackdrop");
  const dlCtrl = attachModalA11y(dlBackdrop, () => {
    if (root.contains(dlBackdrop)) root.innerHTML = "";
  });
  root.querySelectorAll("[data-quality]").forEach((btn) => {
    btn.addEventListener("click", () => {
      quality = btn.dataset.quality;
      root.querySelectorAll("[data-quality]").forEach((b) => b.classList.toggle("active", b === btn));
    });
  });
  root.querySelectorAll("[data-audio-format]").forEach((btn) => {
    btn.addEventListener("click", () => {
      audioFormat = btn.dataset.audioFormat;
      root.querySelectorAll("[data-audio-format]").forEach((b) => b.classList.toggle("active", b === btn));
    });
  });
  const pickBtn = $("#downloadModalPickDir");
  if (pickBtn) {
    pickBtn.onclick = async () => {
      const selected = await pickFolder(
        currentDir(),
        isAudio ? "Carpeta para descargas de música" : "Carpeta para descargas de vídeos",
      );
      if (!selected) return;
      try {
        const saved = await api.post("/api/config", { [dirKey]: selected });
        state.config = { ...(state.config || {}), ...saved };
        const preview = $("#downloadModalDirPreview");
        if (preview) {
          preview.textContent = selected;
          preview.title = selected;
        }
        toast("Carpeta de destino actualizada");
      } catch (err) {
        toast(err.message);
      }
    };
  }
  $("#cancelModalX").onclick = () => dlCtrl.close();
  $("#cancelModal").onclick = () => dlCtrl.close();
  dlBackdrop.onclick = (ev) => { if (ev.target === dlBackdrop) dlCtrl.close(); };
  $("#confirmDownload").onclick = async () => {
    const collection = $("#collectionInput")?.value || "";
    dlCtrl.close();
    await startDownload(item, kind, isAudio ? null : quality, collection, isAudio ? audioFormat : null);
  };
}

export function openDeleteLibraryModal(item, onDeleted = null) {
  const root = $("#modalRoot");
  if (!root || !item) return;
  const fileExists = item.fileExists !== false;
  root.innerHTML = `
    <div class="modal-backdrop" id="deleteLibModalBackdrop">
      <div class="modal">
        <div class="modal-header">
          <h2>Eliminar de la biblioteca</h2>
          <button class="icon-btn" type="button" id="cancelDeleteLibModalX" aria-label="Cerrar">${UI_ICONS.close(16)}</button>
        </div>
        <div class="modal-body">
          <p style="margin-bottom:8px"><strong>${escapeHtml(item.title || "Archivo local")}</strong></p>
          ${item.path ? `<div class="modal-folder-path modal-folder-path--block" title="${escapeHtml(item.path)}">${escapeHtml(item.path)}</div>` : ""}
          <p class="meta" style="margin-top:8px">
            ${fileExists
              ? `Tamaño: ${escapeHtml(item.size || "--")}. Elige si deseas quitar solo la entrada de Playzi o borrar también el archivo del disco.`
              : "El archivo ya no existe en el disco. Puedes quitar esta entrada fantasma de la biblioteca."}
          </p>
        </div>
        <div class="modal-actions modal-actions--wrap">
          <button class="btn btn-ghost" type="button" id="cancelDeleteLibModal">Cancelar</button>
          <button class="btn btn-subtle" type="button" id="deleteLibOnlyBtn">Solo quitar de Playzi</button>
          ${fileExists ? `<button class="btn btn-danger" type="button" id="deleteLibDiskBtn">Eliminar también del disco</button>` : ""}
        </div>
      </div>
    </div>
  `;

  const delBackdrop = document.getElementById("deleteLibModalBackdrop");
  const delCtrl = attachModalA11y(delBackdrop, () => {
    if (root.contains(delBackdrop)) root.innerHTML = "";
  });
  const close = () => delCtrl.close();
  const perform = async (deleteFile) => {
    close();
    try {
      await api.delete(`/api/library/${encodeURIComponent(item.id)}?deleteFile=${deleteFile ? "1" : "0"}`);
      toast(deleteFile ? "Entrada y archivo eliminados" : "Quitado de la biblioteca");
      await refreshSummary();
      if (typeof onDeleted === "function") onDeleted();
    } catch (err) {
      toast(err.message);
    }
  };
  $("#cancelDeleteLibModalX").onclick = close;
  $("#cancelDeleteLibModal").onclick = close;
  delBackdrop.onclick = (ev) => { if (ev.target === delBackdrop) close(); };
  $("#deleteLibOnlyBtn").onclick = () => perform(false);
  const diskBtn = $("#deleteLibDiskBtn");
  if (diskBtn) diskBtn.onclick = () => perform(true);
}

export function openPlaylistDownloadModal({
  playlistId = "",
  url = "",
  title = "",
  isMix = false,
  itemCount = "",
  defaultKind = "audio",
} = {}) {
  const root = $("#modalRoot");
  if (!root) return;
  let kind = defaultKind === "video" ? "video" : "audio";
  let quality = "1080p";
  let mixLimit = 50;
  const heading = isMix ? "Descargar mix" : "Descargar playlist";
  const countLabel = itemCount ? ` · ${escapeHtml(String(itemCount))} canciones` : "";

  root.innerHTML = `
    <div class="modal-backdrop" id="plDlModalBackdrop">
      <div class="modal">
        <div class="modal-header">
          <h2>${escapeHtml(heading)}</h2>
          <button class="icon-btn" type="button" id="cancelPlDlModalX" aria-label="Cerrar">${UI_ICONS.close(16)}</button>
        </div>
        <div class="modal-body">
          <p>${escapeHtml(title || url || "Playlist")}${countLabel}</p>
          <div class="field">
            <label>Formato</label>
            <div class="pills">
              <button class="pill ${kind === "audio" ? "active" : ""}" type="button" data-pl-dl-kind="audio">Audio</button>
              <button class="pill ${kind === "video" ? "active" : ""}" type="button" data-pl-dl-kind="video">Video</button>
            </div>
          </div>
          <div class="field" id="plDlQualityField" style="${kind === "audio" ? "display:none" : ""}">
            <label>Calidad de video</label>
            <div class="pills">
              ${["4K", "1080p", "720p", "480p", "360p"].map((q) => `<button class="pill ${q === "1080p" ? "active" : ""}" type="button" data-pl-dl-quality="${q}">${q}</button>`).join("")}
            </div>
          </div>
          ${isMix ? `
            <div class="field">
              <label>Límite de canciones del mix</label>
              <div class="pills">
                ${[25, 50, 100].map((n) => `<button class="pill ${n === 50 ? "active" : ""}" type="button" data-pl-dl-limit="${n}">${n}</button>`).join("")}
              </div>
            </div>
          ` : ""}
          <div class="field">
            <label>Colección / carpeta</label>
            <input id="plDlCollection" class="form-input" placeholder="Nombre de carpeta/colección" value="${escapeHtml(title)}">
          </div>
          <label class="field" style="display:flex;align-items:center;gap:8px;cursor:pointer;user-select:none">
            <input id="plDlSkipExisting" type="checkbox" checked>
            <span style="font-size:13px">Omitir canciones ya descargadas</span>
          </label>
        </div>
        <div class="modal-actions">
          <button class="btn btn-ghost" type="button" id="cancelPlDlModal">Cancelar</button>
          <button class="btn btn-primary" type="button" id="confirmPlDl">Descargar</button>
        </div>
      </div>
    </div>
  `;
  const plDlBackdrop = document.getElementById("plDlModalBackdrop");
  const plDlCtrl = attachModalA11y(plDlBackdrop, () => {
    if (root.contains(plDlBackdrop)) root.innerHTML = "";
  });

  root.querySelectorAll("[data-pl-dl-kind]").forEach((btn) => {
    btn.addEventListener("click", () => {
      kind = btn.dataset.plDlKind === "video" ? "video" : "audio";
      root.querySelectorAll("[data-pl-dl-kind]").forEach((b) => b.classList.toggle("active", b === btn));
      const qField = $("#plDlQualityField");
      if (qField) qField.style.display = kind === "audio" ? "none" : "";
    });
  });
  root.querySelectorAll("[data-pl-dl-quality]").forEach((btn) => {
    btn.addEventListener("click", () => {
      quality = btn.dataset.plDlQuality || "1080p";
      root.querySelectorAll("[data-pl-dl-quality]").forEach((b) => b.classList.toggle("active", b === btn));
    });
  });
  root.querySelectorAll("[data-pl-dl-limit]").forEach((btn) => {
    btn.addEventListener("click", () => {
      mixLimit = Number(btn.dataset.plDlLimit) || 50;
      root.querySelectorAll("[data-pl-dl-limit]").forEach((b) => b.classList.toggle("active", b === btn));
    });
  });

  $("#cancelPlDlModalX").onclick = () => plDlCtrl.close();
  $("#cancelPlDlModal").onclick = () => plDlCtrl.close();
  plDlBackdrop.onclick = (ev) => { if (ev.target === plDlBackdrop) plDlCtrl.close(); };
  $("#confirmPlDl").onclick = async () => {
    const collection = ($("#plDlCollection")?.value || "").trim();
    const skipExisting = Boolean($("#plDlSkipExisting")?.checked);
    plDlCtrl.close();
    const payload = {
      kind,
      quality: kind === "video" ? quality : null,
      collection,
      title: title || collection,
      skipExisting,
    };
    if (playlistId) {
      payload.playlistId = playlistId;
    } else {
      payload.url = url;
      if (isMix) payload.limit = mixLimit;
    }
    await startPlaylistDownload(payload, Boolean(playlistId));
  };
}

async function startPlaylistDownload(payload, isLocalPlaylist = false) {
  try {
    toast(isLocalPlaylist ? "Encolando canciones de la playlist..." : "Resolviendo canciones de la playlist...");
    const result = await api.post("/api/downloads/playlist", payload);
    const enqueued = Number(result?.enqueuedCount || 0);
    const skippedExisting = Number(result?.skippedExistingCount || 0);
    const skippedActive = Number(result?.skippedActiveCount || 0);

    if (enqueued > 0) {
      const extras = [];
      if (skippedExisting > 0) extras.push(`${skippedExisting} ya descargadas`);
      if (skippedActive > 0) extras.push(`${skippedActive} ya en cola`);
      toast(extras.length
        ? `Se encolaron ${enqueued} descargas (${extras.join(", ")})`
        : `Se encolaron ${enqueued} descargas`);
      await refreshLists();
      setView("downloads");
    } else if (skippedExisting > 0) {
      toast(`Todas las canciones (${skippedExisting}) ya estaban descargadas.`);
    } else if (skippedActive > 0) {
      toast(`Las canciones (${skippedActive}) ya estaban en la cola de descargas.`);
      setView("downloads");
    } else {
      toast("No se encontraron canciones para descargar.");
    }
  } catch (err) {
    toast(err.message);
  }
}

export function openImportPlaylistModal(url = "") {
  const root = $("#modalRoot");
  root.innerHTML = `
    <div class="modal-backdrop" id="importPlModalBackdrop">
      <div class="modal">
        <div class="modal-header">
          <h2>Importar playlist</h2>
          <button class="icon-btn" type="button" id="cancelImportPlaylistX" aria-label="Cerrar">${UI_ICONS.close(16)}</button>
        </div>
        <div class="modal-body">
          <p>Pega una playlist de YouTube o YouTube Music y elige si quieres copiarla o mantenerla vinculada.</p>
          <div class="field">
            <label>URL</label>
            <input id="importPlaylistUrl" class="form-input" value="${escapeHtml(url)}" placeholder="https://youtube.com/playlist?list=...">
          </div>
          <div id="importDuplicateBox" class="field" style="display:none;padding:10px 12px;border-radius:10px;background:var(--bg3);border:1px solid var(--br)">
            <div id="importDuplicateMsg" class="meta" style="margin-bottom:8px;color:var(--tx)"></div>
            <div class="pills">
              <button class="pill active" type="button" data-duplicate-action="update">Actualizar existente</button>
              <button class="pill" type="button" data-duplicate-action="new">Crear nueva copia</button>
            </div>
          </div>
          <div class="field">
            <label>Modo</label>
            <div class="pills">
              <button class="pill active" type="button" data-import-mode="copy">Copia local</button>
              <button class="pill" type="button" data-import-mode="linked">Vinculada</button>
            </div>
          </div>
        </div>
        <div class="modal-actions">
          <button class="btn btn-ghost" type="button" id="cancelImportPlaylist">Cancelar</button>
          <button class="btn btn-primary" type="button" id="confirmImportPlaylist">Importar</button>
        </div>
      </div>
    </div>
  `;
  const impBackdrop = document.getElementById("importPlModalBackdrop");
  const impCtrl = attachModalA11y(impBackdrop, () => {
    if (root.contains(impBackdrop)) root.innerHTML = "";
  }, { initialFocus: document.getElementById("importPlaylistUrl") });
  let mode = "copy";
  let duplicateAction = "update";
  let matchedPlaylist = null;

  const setModeUi = (nextMode) => {
    mode = nextMode === "linked" ? "linked" : "copy";
    root.querySelectorAll("[data-import-mode]").forEach((b) => {
      b.classList.toggle("active", b.dataset.importMode === mode);
    });
  };

  const syncDuplicateUi = (rawUrl, autoSelectMode = false) => {
    matchedPlaylist = findMatchingPlaylistByUrl(rawUrl);
    const box = $("#importDuplicateBox");
    const msg = $("#importDuplicateMsg");
    const confirmBtn = $("#confirmImportPlaylist");
    if (!box || !msg || !confirmBtn) return;
    if (matchedPlaylist) {
      const count = matchedPlaylist.itemCount ?? matchedPlaylist.items?.length ?? 0;
      msg.textContent = `Esta playlist ya existe: "${matchedPlaylist.name}" (${count} canciones). Se actualizará con las canciones nuevas.`;
      box.style.display = "";
      if (autoSelectMode && (matchedPlaylist.importMode === "linked" || matchedPlaylist.importMode === "copy")) {
        setModeUi(matchedPlaylist.importMode);
      }
      confirmBtn.textContent = duplicateAction === "update" ? "Actualizar" : "Importar nueva";
    } else {
      box.style.display = "none";
      confirmBtn.textContent = "Importar";
    }
  };

  root.querySelectorAll("[data-import-mode]").forEach((btn) => {
    btn.addEventListener("click", () => setModeUi(btn.dataset.importMode));
  });
  root.querySelectorAll("[data-duplicate-action]").forEach((btn) => {
    btn.addEventListener("click", () => {
      duplicateAction = btn.dataset.duplicateAction === "new" ? "new" : "update";
      root.querySelectorAll("[data-duplicate-action]").forEach((b) => b.classList.toggle("active", b === btn));
      const confirmBtn = $("#confirmImportPlaylist");
      if (confirmBtn && matchedPlaylist) {
        confirmBtn.textContent = duplicateAction === "update" ? "Actualizar" : "Importar nueva";
      }
    });
  });

  const urlInput = $("#importPlaylistUrl");
  urlInput.addEventListener("input", () => syncDuplicateUi(urlInput.value, true));
  syncDuplicateUi(url, true);

  $("#cancelImportPlaylistX").onclick = () => impCtrl.close();
  $("#cancelImportPlaylist").onclick = () => impCtrl.close();
  impBackdrop.onclick = (ev) => { if (ev.target === impBackdrop) impCtrl.close(); };
  $("#confirmImportPlaylist").onclick = async () => {
    const target = urlInput.value.trim();
    if (!target) {
      toast("Pega la URL de la playlist.");
      return;
    }
    const forceNew = Boolean(matchedPlaylist && duplicateAction === "new");
    const willUpdate = Boolean(matchedPlaylist && !forceNew);
    impCtrl.close();
    try {
      toast(willUpdate ? "Actualizando playlist..." : "Importando playlist...");
      const result = await api.post("/api/playlists/import", { url: target, mode, forceNew });
      await refreshLists();
      setView("collections");
      if (result?.updated) {
        const added = Number(result.addedCount || 0);
        toast(added > 0 ? `Playlist actualizada (+${added} canciones)` : "Playlist actualizada (sin canciones nuevas)");
      } else {
        const count = Number(result?.itemCount ?? result?.items?.length ?? 0);
        toast(count > 0 ? `Playlist importada (${count} canciones)` : "Playlist importada");
      }
    } catch (err) {
      toast(err.message);
    }
  };
}

async function startDownload(item, kind, quality = "1080p", collection = "", audioFormat = null) {
  try {
    const payload = {
      url: item.url || state.query.trim(),
      title: item.title,
      channel: item.channel || item.sourceChannelName,
      thumbnail: item.thumbnail,
      kind,
      quality,
      collection,
    };
    if (audioFormat) payload.audioFormat = audioFormat;
    await api.post("/api/downloads", payload);
    toast("Descarga iniciada");
    setView("downloads");
    await refreshSummary();
  } catch (err) {
    toast(err.message);
  }
}

export function openAddSongToPlaylistModal(plId) {
  const root = $("#modalRoot");
  root.innerHTML = `
    <div class="modal-backdrop" id="addSongBackdrop">
      <div class="modal" style="max-width:560px;max-height:min(88vh,640px);display:flex;flex-direction:column;overflow:hidden">
        <div class="modal-header" style="flex-shrink:0">
          <strong class="btn-with-ico" style="font-size:15px">${UI_ICONS.plus(16)}<span>Agregar canciones</span></strong>
          <button class="icon-btn" id="addSongClose" type="button" title="Cerrar" aria-label="Cerrar">${UI_ICONS.close(16)}</button>
        </div>
        <div class="modal-body" style="display:flex;flex-direction:column;flex:1;min-height:0;overflow:hidden">
          <input class="form-input" id="addSongSearch" placeholder="Artista, canción o URL..." autocomplete="off" style="margin-bottom:8px;flex-shrink:0">
          <div style="display:flex;gap:6px;margin-bottom:6px;flex-shrink:0">
            ${[["music","Music"],["youtube","YouTube"],["all","Todo"]].map(([v,l]) =>
              `<button class="pill${v === "music" ? " active" : ""}" type="button" data-add-scope="${v}">${l}</button>`
            ).join("")}
          </div>
          <div id="addSongMusicFilters" style="display:flex;gap:5px;margin-bottom:8px;flex-shrink:0;flex-wrap:wrap">
            ${[["songs","Canciones"],["artists","Artistas"],["albums","Álbumes"],["videos","Videos"],["playlists","Listas"],["","Todo"]].map(([v,l]) =>
              `<button class="pill${v === "songs" ? " active" : ""}" type="button" data-add-music-filter="${v}" style="font-size:11px">${l}</button>`
            ).join("")}
          </div>
          <div id="addSongResults" style="overflow-y:auto;flex:1;min-height:0"></div>
        </div>
      </div>
    </div>
  `;
  const addSongBackdrop = document.getElementById("addSongBackdrop");
  const addSongCtrl = attachModalA11y(addSongBackdrop, () => {
    if (root.contains(addSongBackdrop)) root.innerHTML = "";
  }, { initialFocus: document.getElementById("addSongSearch") });
  const close = () => addSongCtrl.close();
  document.getElementById("addSongClose").onclick = close;
  addSongBackdrop.addEventListener("click", (e) => {
    if (e.target === addSongBackdrop) close();
  });
  let addScope = "music";
  let addMusicFilter = "songs";
  const musicFiltersEl = () => document.getElementById("addSongMusicFilters");
  root.querySelectorAll("[data-add-scope]").forEach((btn) => {
    btn.addEventListener("click", () => {
      addScope = btn.dataset.addScope;
      root.querySelectorAll("[data-add-scope]").forEach((b) => b.classList.toggle("active", b === btn));
      const filtersDiv = musicFiltersEl();
      if (filtersDiv) filtersDiv.style.display = addScope === "music" ? "flex" : "none";
      if (addScope === "music") { addMusicFilter = "songs"; filtersDiv?.querySelectorAll("[data-add-music-filter]").forEach((b) => b.classList.toggle("active", b.dataset.addMusicFilter === "songs")); }
      const q = document.getElementById("addSongSearch")?.value.trim();
      if (q) triggerSearch(q);
    });
  });
  root.querySelectorAll("[data-add-music-filter]").forEach((btn) => {
    btn.addEventListener("click", () => {
      addMusicFilter = btn.dataset.addMusicFilter;
      root.querySelectorAll("[data-add-music-filter]").forEach((b) => b.classList.toggle("active", b === btn));
      const q = document.getElementById("addSongSearch")?.value.trim();
      if (q) triggerSearch(q);
    });
  });
  const added = new Set((state.playlists.find((p) => p.id === plId)?.items || []).map((i) => i.url));
  const resultsEl = document.getElementById("addSongResults");
  let searchTimer = null;

  function triggerSearch(q) {
    clearTimeout(searchTimer);
    resultsEl.innerHTML = `<p class="meta" style="padding:8px 0">Buscando...</p>`;
    searchTimer = setTimeout(() => runSearch(q), 400);
  }

  async function runSearch(q) {
    try {
      let scopeParam = addScope === "all" ? "" : `&scope=${encodeURIComponent(addScope)}`;
      if (addScope === "music") {
        if (addMusicFilter) scopeParam += `&search_filter=${encodeURIComponent(addMusicFilter)}`;
        scopeParam += `&limit=${DEFAULT_MUSIC_SEARCH_LIMIT}`;
      }
      if (addScope === "youtube") scopeParam += "&limit=20";
      const data = await api.get(`/api/search?q=${encodeURIComponent(q)}${scopeParam}`);
      const items = (data.items || []).filter((i) => i.url && !i.url.includes("list=") && i.resultType !== "artist" && i.resultType !== "album" && !i.url.includes("/browse/"));
        if (!items.length) { resultsEl.innerHTML = `<p class="meta" style="padding:8px 0">Sin resultados.</p>`; return; }
        const itemMap = new Map(items.map((i) => [i.url, i]));
        resultsEl.innerHTML = `<div class="add-song-list">${items.map((item) => `
          <div style="display:flex;align-items:center;gap:10px;padding:6px 4px;border-radius:6px;border-bottom:1px solid var(--br)">
            ${item.thumbnail
              ? `<img src="${escapeHtml(thumbSrc(item.thumbnail))}" alt="" width="54" height="38" style="width:54px;height:38px;object-fit:cover;border-radius:4px;flex-shrink:0">`
              : `<div style="width:54px;height:38px;background:var(--bg3);border-radius:4px;flex-shrink:0"></div>`}
            <div style="flex:1;min-width:0;overflow:hidden">
              <div style="font-size:13px;font-weight:600;white-space:nowrap;overflow:hidden;text-overflow:ellipsis">${escapeHtml(item.title || "")}</div>
              <div style="font-size:11px;color:var(--tx2)">${escapeHtml(item.channel || "")}${item.durationText ? ` · ${escapeHtml(item.durationText)}` : ""}</div>
            </div>
            <button class="btn ${added.has(item.url) ? "btn-primary" : "btn-ghost"}" type="button" style="flex-shrink:0;min-width:36px;display:inline-flex;align-items:center;justify-content:center" data-add-url="${escapeHtml(item.url)}" aria-label="${added.has(item.url) ? "Agregado" : "Agregar"}">${added.has(item.url) ? UI_ICONS.check(15) : UI_ICONS.plus(15)}</button>
          </div>
        `).join("")}</div>`;
        resultsEl.querySelectorAll("[data-add-url]").forEach((btn) => {
          btn.addEventListener("click", async () => {
            const url = btn.dataset.addUrl;
            if (added.has(url)) return;
            const item = itemMap.get(url);
            if (!item) return;
            try {
              await api.post(`/api/playlists/${plId}/items`, {
                url: item.url, title: item.title,
                thumbnail: item.thumbnail || "", channel: item.channel || "", durationText: item.durationText || "",
              });
              added.add(url);
              btn.innerHTML = UI_ICONS.check(15);
              btn.setAttribute("aria-label", "Agregado");
              btn.classList.replace("btn-ghost", "btn-primary");
              const pl = state.playlists.find((p) => p.id === plId);
              if (pl && !pl.items.find((i) => i.url === url)) pl.items.push(item);
              toast(`"${item.title}" agregado`);
            } catch (err) {
              toast(err.message);
            }
          });
        });
      } catch (err) {
        resultsEl.innerHTML = `<p class="meta" style="padding:8px 0">${escapeHtml(err.message)}</p>`;
      }
  }

  document.getElementById("addSongSearch").addEventListener("input", (ev) => {
    const q = ev.target.value.trim();
    if (!q) { clearTimeout(searchTimer); resultsEl.innerHTML = ""; return; }
    triggerSearch(q);
  });
  setTimeout(() => document.getElementById("addSongSearch")?.focus(), 50);
}

// ── Events ────────────────────────────────────────────────────────────────────
