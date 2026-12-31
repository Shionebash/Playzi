import { api } from "../api.js";
import { IS_TAURI, state } from "../state.js";
import { escapeHtml, openExternalUrl, toast } from "../utils.js";

let _dismissedVersion = "";
let _minimizedDownload = false;
let _escHandler = null;

function _formatBytes(bytes) {
  const n = Number(bytes) || 0;
  if (n <= 0) return "";
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  if (n < 1024 * 1024 * 1024) return `${(n / (1024 * 1024)).toFixed(1)} MB`;
  return `${(n / (1024 * 1024 * 1024)).toFixed(2)} GB`;
}

function _getRoot() {
  return document.getElementById("updateModalRoot");
}

function _detachEsc() {
  if (_escHandler) {
    document.removeEventListener("keydown", _escHandler);
    _escHandler = null;
  }
}

export function closeUpdateModal({ dismiss = false } = {}) {
  const root = _getRoot();
  const st = state.updateStatus || {};
  if (st.status === "installing") return;
  if (dismiss && st.latestVersion && st.status === "available") {
    _dismissedVersion = st.latestVersion;
  }
  if (st.status === "downloading") {
    _minimizedDownload = true;
  }
  _detachEsc();
  if (root) root.innerHTML = "";
}

export function syncToolbarUpdateButton(status = state.updateStatus) {
  const btn = document.getElementById("toolbarUpdateBtn");
  if (!btn) return;
  if (!IS_TAURI) {
    btn.classList.add("hidden");
    return;
  }
  const st = status?.status || "idle";
  if (st === "idle" || st === "checking" || st === "up-to-date") {
    btn.classList.add("hidden");
    btn.dataset.updatePhase = st;
    return;
  }
  btn.classList.remove("hidden");
  const pct = Math.min(100, Math.max(0, Math.round(Number(status?.progress || 0))));
  btn.classList.remove("btn-primary", "btn-ghost", "is-checking", "is-available", "is-downloading", "is-installing", "is-error");
  btn.dataset.updatePhase = st;
  const labelEl = btn.querySelector(".toolbar-update-label");
  if (st === "checking") {
    btn.classList.add("btn-ghost", "is-checking");
    btn.disabled = true;
    btn.title = "Buscando nuevas versiones...";
    if (labelEl) labelEl.textContent = "Buscando…";
  } else if (st === "available") {
    btn.classList.add("btn-primary", "is-available");
    btn.disabled = false;
    btn.title = `Playzi v${status?.latestVersion || ""} disponible · Ver actualización`;
    if (labelEl) labelEl.textContent = status?.latestVersion ? `Actualización v${status.latestVersion}` : "Actualización";
  } else if (st === "downloading") {
    btn.classList.add("btn-ghost", "is-downloading");
    btn.disabled = false;
    btn.title = `Descargando actualización (${pct}%) · Ver progreso`;
    if (labelEl) labelEl.textContent = `Descargando ${pct}%`;
  } else if (st === "installing") {
    btn.classList.add("btn-ghost", "is-installing");
    btn.disabled = false;
    btn.title = "Instalando actualización...";
    if (labelEl) labelEl.textContent = "Instalando…";
  } else if (st === "error") {
    btn.classList.add("btn-ghost", "is-error");
    btn.disabled = false;
    btn.title = `Error de actualización: ${status?.error || "desconocido"}`;
    if (labelEl) labelEl.textContent = "Reintentar";
  } else {
    btn.classList.add("btn-ghost");
    btn.disabled = false;
    btn.title = st === "up-to-date" && status?.currentVersion
      ? `Playzi v${status.currentVersion} está al día · Buscar actualizaciones`
      : "Buscar actualizaciones";
    if (labelEl) labelEl.textContent = "Actualización";
  }
}

export async function installAvailableUpdate() {
  if (!IS_TAURI) return;
  _minimizedDownload = false;
  try {
    const status = await api.post("/api/update/install", {});
    state.updateStatus = status;
    syncToolbarUpdateButton(status);
    _renderModal(status);
  } catch (err) {
    toast(err?.message || String(err));
  }
}

function _renderModal(status) {
  const root = _getRoot();
  if (!root || !status) return;

  const st = status.status || "idle";
  const curVer = status.currentVersion ? `v${escapeHtml(status.currentVersion)}` : "";
  const latestVer = status.latestVersion ? `v${escapeHtml(status.latestVersion)}` : "";
  const sizeLabel = _formatBytes(status.totalBytes);
  const downloadedLabel = _formatBytes(status.downloadedBytes);
  const pct = Math.min(100, Math.max(0, Math.round(Number(status.progress || 0))));
  const notes = String(status.releaseNotes || "").trim();
  const releaseUrl = String(status.releaseUrl || "").trim();
  const canDismiss = st !== "installing";

  // Fast in-place progress update during downloading to avoid re-animating the modal
  const existing = root.querySelector("#updateModalBackdrop[data-update-phase='downloading']");
  if (st === "downloading" && existing) {
    const fill = existing.querySelector(".update-modal-progress-fill");
    const pctEl = existing.querySelector(".update-modal-pct");
    const bytesEl = existing.querySelector(".update-modal-bytes");
    if (fill) fill.style.width = `${pct}%`;
    if (pctEl) pctEl.textContent = `${pct}%`;
    if (bytesEl) {
      bytesEl.textContent = sizeLabel ? `${downloadedLabel || "0 B"} / ${sizeLabel}` : downloadedLabel;
    }
    return;
  }

  let badge = "Actualización";
  let title = "Nueva actualización disponible";
  let subtitle = "";
  let bodyHtml = "";
  let actionsHtml = "";

  if (st === "available") {
    badge = "Nueva versión";
    title = `Playzi ${latestVer} está disponible`;
    subtitle = "Hay una nueva versión lista para instalar. Si decides actualizar ahora, Playzi descargará el instalador, se cerrará un momento y volverá a abrirse automáticamente.";
    bodyHtml = `
      <div class="update-modal-versions">
        <span class="update-ver-pill">${curVer || "Actual"}</span>
        <span class="update-ver-arrow" aria-hidden="true">→</span>
        <span class="update-ver-pill update-ver-pill-new">${latestVer}</span>
        ${sizeLabel ? `<span class="update-ver-size">${escapeHtml(sizeLabel)}</span>` : ""}
      </div>
      ${notes ? `
        <div class="update-modal-notes-wrap">
          <div class="update-modal-notes-label">Novedades de esta versión</div>
          <div class="update-modal-notes">${escapeHtml(notes)}</div>
        </div>
      ` : ""}
    `;
    actionsHtml = `
      <button type="button" class="btn btn-ghost" data-update-act="later">Más tarde</button>
      ${releaseUrl ? `<button type="button" class="btn btn-ghost" data-update-act="release-url">Ver en GitHub</button>` : ""}
      <button type="button" class="btn btn-primary" data-update-act="install">Actualizar ahora</button>
    `;
  } else if (st === "downloading") {
    badge = "Descargando";
    title = `Descargando Playzi ${latestVer}`;
    subtitle = "Descargando y verificando el instalador. Cuando termine, Playzi se cerrará y reiniciará automáticamente.";
    bodyHtml = `
      <div class="update-modal-progress-wrap">
        <div class="update-modal-progress-meta">
          <span class="update-modal-bytes">${escapeHtml(sizeLabel ? `${downloadedLabel || "0 B"} / ${sizeLabel}` : downloadedLabel || "Preparando...")}</span>
          <span class="update-modal-pct">${pct}%</span>
        </div>
        <div class="update-modal-progress-track">
          <div class="update-modal-progress-fill" style="width:${pct}%"></div>
        </div>
      </div>
    `;
    actionsHtml = `
      <button type="button" class="btn btn-ghost" data-update-act="minimize">Seguir usando en segundo plano</button>
    `;
  } else if (st === "installing") {
    badge = "Reiniciando";
    title = `Instalando Playzi ${latestVer}`;
    subtitle = "El instalador ya está en marcha. Playzi se cerrará en unos instantes y volverá a abrirse automáticamente con la nueva versión.";
    bodyHtml = `
      <div class="update-modal-progress-wrap">
        <div class="update-modal-progress-meta">
          <span>Aplicando actualización...</span>
          <span>100%</span>
        </div>
        <div class="update-modal-progress-track">
          <div class="update-modal-progress-fill update-modal-progress-indeterminate" style="width:100%"></div>
        </div>
      </div>
    `;
    actionsHtml = "";
  } else if (st === "error") {
    badge = "Error";
    title = "No se pudo completar la actualización";
    subtitle = "Ocurrió un problema al descargar o instalar la nueva versión.";
    bodyHtml = `
      <div class="update-modal-error">${escapeHtml(status.error || "Error desconocido")}</div>
    `;
    actionsHtml = `
      <button type="button" class="btn btn-ghost" data-update-act="close">Cerrar</button>
      ${releaseUrl ? `<button type="button" class="btn btn-ghost" data-update-act="release-url">Descargar manual</button>` : ""}
      <button type="button" class="btn btn-primary" data-update-act="install">Reintentar</button>
    `;
  } else {
    closeUpdateModal();
    return;
  }

  root.innerHTML = `
    <div class="modal-backdrop update-modal-backdrop" id="updateModalBackdrop" data-update-phase="${escapeHtml(st)}">
      <div class="modal update-modal" role="dialog" aria-modal="true" aria-labelledby="updateModalTitle">
        <div class="update-modal-head">
          <span class="update-modal-badge update-modal-badge-${escapeHtml(st)}">${badge}</span>
          ${canDismiss ? `<button class="icon-btn" type="button" data-update-act="dismiss" aria-label="Cerrar">×</button>` : ""}
        </div>
        <h2 id="updateModalTitle">${title}</h2>
        <p class="update-modal-sub">${subtitle}</p>
        ${bodyHtml}
        ${actionsHtml ? `<div class="modal-actions update-modal-actions">${actionsHtml}</div>` : ""}
      </div>
    </div>
  `;

  const backdrop = root.querySelector("#updateModalBackdrop");
  backdrop?.addEventListener("click", (e) => {
    if (e.target === backdrop && canDismiss) {
      closeUpdateModal({ dismiss: st === "available" });
    }
  });

  root.querySelectorAll("[data-update-act]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const act = btn.dataset.updateAct;
      if (act === "install") {
        btn.disabled = true;
        installAvailableUpdate();
      } else if (act === "later" || act === "dismiss") {
        closeUpdateModal({ dismiss: st === "available" });
      } else if (act === "minimize" || act === "close") {
        closeUpdateModal({ dismiss: false });
      } else if (act === "release-url" && releaseUrl) {
        openExternalUrl(releaseUrl);
      }
    });
  });

  _detachEsc();
  if (canDismiss) {
    _escHandler = (e) => {
      if (e.key === "Escape") closeUpdateModal({ dismiss: st === "available" });
    };
    document.addEventListener("keydown", _escHandler);
  }
}

export function openUpdateModal(status = state.updateStatus) {
  if (!IS_TAURI || !status) return;
  _dismissedVersion = "";
  _minimizedDownload = false;
  _renderModal(status);
}

export function syncUpdateModal(status, prevStatus = "") {
  syncToolbarUpdateButton(status);
  if (!IS_TAURI || !status) return;
  const st = status.status || "";
  const root = _getRoot();
  const isOpen = Boolean(root && root.children.length > 0);

  if (st === "available") {
    const isNewVersion = status.latestVersion && status.latestVersion !== _dismissedVersion;
    if (status.manual || isNewVersion || isOpen) {
      _minimizedDownload = false;
      _renderModal(status);
    }
    return;
  }

  if (st === "downloading") {
    if (isOpen || !_minimizedDownload) {
      _renderModal(status);
    }
    return;
  }

  if (st === "installing") {
    _minimizedDownload = false;
    _renderModal(status);
    return;
  }

  if (st === "error") {
    if (isOpen || prevStatus === "downloading" || prevStatus === "installing") {
      _renderModal(status);
    }
  }
}
