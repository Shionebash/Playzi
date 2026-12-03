const DOWNLOAD_URL = "https://github.com/Shionebash/Playzi/releases/latest";
const VIDEO_ID_RE = /^[A-Za-z0-9_-]{6,20}$/;
const PLAYLIST_ID_RE = /^[A-Za-z0-9_-]{6,80}$/;

function pickSingle(val) {
  if (Array.isArray(val)) return String(val[0] || "").trim();
  return String(val || "").trim();
}

function escapeHtml(str) {
  return String(str)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

export function buildOpenTarget(query = {}) {
  const rawVideo = pickSingle(query.v);
  const rawList = pickSingle(query.list);
  const rawMode = pickSingle(query.mode).toLowerCase();

  const videoId = VIDEO_ID_RE.test(rawVideo) ? rawVideo : "";
  const playlistId = PLAYLIST_ID_RE.test(rawList) ? rawList : "";
  const mode = rawMode === "audio" ? "audio" : "video";

  if (!videoId && !playlistId) {
    return {
      valid: false,
      mode,
      videoId: "",
      playlistId: "",
      deepLinkUrl: "",
      webFallbackUrl: "",
      kindLabel: "Playzi",
      actionLabel: "Abrir en Playzi",
      webLabel: "",
    };
  }

  const params = new URLSearchParams();
  if (videoId) params.set("v", videoId);
  if (playlistId) params.set("list", playlistId);
  params.set("mode", mode);

  const deepLinkUrl = `playzi://open?${params.toString()}`;
  const isPlaylistOnly = Boolean(playlistId && !videoId);
  const host = mode === "audio" ? "https://music.youtube.com" : "https://www.youtube.com";

  let webFallbackUrl = "";
  if (isPlaylistOnly) {
    webFallbackUrl = `${host}/playlist?list=${encodeURIComponent(playlistId)}`;
  } else {
    const ytParams = new URLSearchParams({ v: videoId });
    if (playlistId) ytParams.set("list", playlistId);
    webFallbackUrl = `${host}/watch?${ytParams.toString()}`;
  }

  let kindLabel = "Video";
  let actionLabel = "Ver en Playzi";
  if (isPlaylistOnly) {
    kindLabel = mode === "audio" ? "Playlist de música" : "Playlist";
    actionLabel = mode === "audio" ? "Escuchar playlist en Playzi" : "Ver playlist en Playzi";
  } else if (mode === "audio") {
    kindLabel = "Canción";
    actionLabel = "Escuchar en Playzi";
  }

  const webLabel = mode === "audio" ? "Abrir en YouTube Music" : "Abrir en YouTube";

  return {
    valid: true,
    mode,
    videoId,
    playlistId,
    deepLinkUrl,
    webFallbackUrl,
    kindLabel,
    actionLabel,
    webLabel,
  };
}

export function renderOpenHtml(target) {
  const safeDeepLink = escapeHtml(target.deepLinkUrl);
  const safeWebUrl = escapeHtml(target.webFallbackUrl);
  const safeDownloadUrl = escapeHtml(DOWNLOAD_URL);
  const safeKind = escapeHtml(target.kindLabel);
  const safeAction = escapeHtml(target.actionLabel);
  const safeWebLabel = escapeHtml(target.webLabel);

  const title = target.valid
    ? `${safeAction} — Playzi`
    : "Descargar Playzi";

  const heading = target.valid
    ? `Abriendo ${safeKind.toLowerCase()} en Playzi`
    : "Playzi para escritorio";

  const subtitle = target.valid
    ? "Intentando abrir la aplicación instalada en tu equipo..."
    : "Descarga la última versión de Playzi para reproducir videos, música y playlists compartidas.";

  const autoLaunchScript = target.valid
    ? `<script>
(function () {
  var deepLink = ${JSON.stringify(target.deepLinkUrl)};
  var statusEl = document.getElementById("status-text");
  var launched = false;
  function markLaunched() {
    launched = true;
    if (statusEl) statusEl.textContent = "Playzi debería estar abriéndose. Si no apareció, usa los botones de abajo.";
  }
  document.addEventListener("visibilitychange", function () {
    if (document.hidden) markLaunched();
  });
  window.addEventListener("blur", markLaunched, { once: true });
  setTimeout(function () {
    window.location.href = deepLink;
  }, 120);
  setTimeout(function () {
    if (!launched && !document.hidden && statusEl) {
      statusEl.textContent = "¿No tienes Playzi instalado o no se abrió automáticamente? Ábrelo manualmente o descárgalo aquí.";
    }
  }, 1800);
})();
</script>`
    : "";

  const actionsHtml = target.valid
    ? `<a class="btn btn-primary" href="${safeDeepLink}">${safeAction}</a>
      <a class="btn btn-secondary" href="${safeDownloadUrl}" rel="noopener noreferrer">Descargar Playzi</a>
      <a class="link-fallback" href="${safeWebUrl}" rel="noopener noreferrer">${safeWebLabel}</a>`
    : `<a class="btn btn-primary" href="${safeDownloadUrl}" rel="noopener noreferrer">Descargar Playzi</a>`;

  return `<!doctype html>
<html lang="es">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <meta name="robots" content="noindex, nofollow" />
  <title>${title}</title>
  <style>
    :root {
      color-scheme: dark;
      --bg: #0b0d12;
      --card: #141822;
      --border: #252c3d;
      --text: #f3f5f9;
      --muted: #b0b9cc;
      --accent: #ef4444;
      --accent-hover: #dc2626;
      --secondary: #1e2534;
      --secondary-hover: #283146;
    }
    * { box-sizing: border-box; }
    body {
      margin: 0;
      min-height: 100vh;
      display: grid;
      place-items: center;
      padding: 24px;
      background: var(--bg);
      color: var(--text);
      font-family: system-ui, -apple-system, "Segoe UI", Roboto, sans-serif;
      line-height: 1.5;
    }
    .card {
      width: 100%;
      max-width: 440px;
      background: var(--card);
      border: 1px solid var(--border);
      border-radius: 16px;
      padding: 28px 24px;
      text-align: center;
    }
    .badge {
      display: inline-block;
      padding: 4px 12px;
      border-radius: 999px;
      background: var(--secondary);
      color: var(--muted);
      font-size: 12px;
      font-weight: 600;
      letter-spacing: 0.04em;
      text-transform: uppercase;
      margin-bottom: 14px;
    }
    h1 {
      margin: 0 0 10px;
      font-size: 22px;
      font-weight: 700;
      line-height: 1.25;
      overflow-wrap: anywhere;
    }
    p {
      margin: 0 0 22px;
      font-size: 14px;
      color: var(--muted);
    }
    .actions {
      display: flex;
      flex-direction: column;
      gap: 10px;
    }
    .btn {
      display: inline-flex;
      align-items: center;
      justify-content: center;
      min-height: 46px;
      padding: 10px 18px;
      border-radius: 10px;
      font-size: 15px;
      font-weight: 600;
      text-decoration: none;
      transition: background-color 180ms ease;
    }
    .btn-primary {
      background: var(--accent);
      color: #ffffff;
    }
    .btn-primary:hover {
      background: var(--accent-hover);
    }
    .btn-secondary {
      background: var(--secondary);
      color: var(--text);
      border: 1px solid var(--border);
    }
    .btn-secondary:hover {
      background: var(--secondary-hover);
    }
    .link-fallback {
      display: inline-block;
      margin-top: 8px;
      padding: 8px 12px;
      color: var(--muted);
      font-size: 13px;
      text-decoration: underline;
      text-underline-offset: 3px;
    }
    .link-fallback:hover {
      color: var(--text);
    }
  </style>
</head>
<body>
  <main class="card">
    <div class="badge">Playzi · ${safeKind}</div>
    <h1>${heading}</h1>
    <p id="status-text">${subtitle}</p>
    <div class="actions">
      ${actionsHtml}
    </div>
  </main>
  ${autoLaunchScript}
</body>
</html>`;
}

export default function handler(req, res) {
  res.setHeader("Content-Type", "text/html; charset=utf-8");
  res.setHeader("Cache-Control", "no-store");
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.setHeader("Referrer-Policy", "no-referrer");

  if (req.method === "OPTIONS") {
    return res.status(204).end();
  }

  const target = buildOpenTarget(req.query || {});
  const html = renderOpenHtml(target);
  return res.status(200).send(html);
}
