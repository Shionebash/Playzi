import { refreshLists, refreshSummary } from "./auth.js";
import { $, IS_TAURI, state } from "./state.js";
import { toast } from "./utils.js";

async function tauriRequest(method, path, body = null) {
  try {
    return await window.__TAURI__.core.invoke("api_request", {
      method,
      path,
      body,
    });
  } catch (err) {
    if (err instanceof Error) throw err;
    throw new Error(typeof err === "string" ? err : err?.message || String(err));
  }
}

export const api = {
  async get(path) {
    if (IS_TAURI) return tauriRequest("GET", path, null);
    const res = await fetch(path);
    if (!res.ok) throw new Error(await errorText(res));
    return res.json();
  },
  async post(path, body = {}) {
    if (IS_TAURI) return tauriRequest("POST", path, body);
    const res = await fetch(path, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
    if (!res.ok) throw new Error(await errorText(res));
    return res.json();
  },
  async patch(path, body = {}) {
    if (IS_TAURI) return tauriRequest("PATCH", path, body);
    const res = await fetch(path, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
    if (!res.ok) throw new Error(await errorText(res));
    return res.json();
  },
  async delete(path) {
    if (IS_TAURI) return tauriRequest("DELETE", path, null);
    const res = await fetch(path, { method: "DELETE" });
    if (!res.ok) throw new Error(await errorText(res));
    return res.json();
  },
};

async function errorText(res) {
  try {
    const json = await res.json();
    return json.detail || res.statusText;
  } catch {
    return res.statusText;
  }
}

export function _isMembersOnlyError(msg) {
  if (!msg) return false;
  return /members[- ]only|join this channel|subscriber_only|solo para miembros|solo miembros/i.test(String(msg));
}

export function _markMembersOnlyByUrl(url) {
  if (!url) return;
  const lists = [
    state.feed,
    state.recom,
    state.results,
    state.channelView?.items,
    state.player?.queue,
    state.player?.related,
  ];
  for (const list of lists) {
    if (!Array.isArray(list)) continue;
    for (const entry of list) {
      if (entry && entry.url === url) entry.membersOnly = true;
    }
  }
  if (state.player?.current?.url === url) {
    state.player.current.membersOnly = true;
  }
}

export function streamProxyUrl(rawUrl) {
  if (!rawUrl) return "";
  if (IS_TAURI) {
    const base = (location.protocol === "http:" && location.hostname.endsWith("localhost"))
      ? "http://playzi-stream.localhost/"
      : "playzi-stream://localhost/";
    return `${base}?url=${encodeURIComponent(rawUrl)}`;
  }
  return rawUrl;
}

export function streamMasterProxyUrl(videoUrl, audioUrl, meta = null) {
  if (!videoUrl || !audioUrl) return streamProxyUrl(videoUrl || audioUrl || "");
  if (IS_TAURI) {
    const base = (location.protocol === "http:" && location.hostname.endsWith("localhost"))
      ? "http://playzi-stream.localhost/"
      : "playzi-stream://localhost/";
    const params = new URLSearchParams();
    params.set("v", videoUrl);
    params.set("a", audioUrl);
    if (meta && typeof meta === "object") {
      if (meta.vcodec) params.set("vc", String(meta.vcodec));
      if (meta.acodec) params.set("ac", String(meta.acodec));
      if (meta.width > 0) params.set("w", String(Math.round(meta.width)));
      if (meta.height > 0) params.set("h", String(Math.round(meta.height)));
      if (meta.bandwidth > 0) params.set("bw", String(Math.round(meta.bandwidth)));
    }
    return `${base}master.m3u8?${params.toString()}`;
  }
  return videoUrl;
}

export function streamDashProxyUrl(videoPageUrl, quality = "best", audioLang = null) {
  if (!videoPageUrl) return "";
  if (IS_TAURI) {
    const base = (location.protocol === "http:" && location.hostname.endsWith("localhost"))
      ? "http://playzi-stream.localhost/"
      : "playzi-stream://localhost/";
    const params = new URLSearchParams();
    params.set("url", videoPageUrl);
    if (quality) params.set("quality", String(quality));
    if (audioLang) params.set("audio_lang", String(audioLang));
    return `${base}manifest.mpd?${params.toString()}`;
  }
  const langParam = audioLang ? `&audio_lang=${encodeURIComponent(audioLang)}` : "";
  return `/api/player/manifest.mpd?url=${encodeURIComponent(videoPageUrl)}&quality=${encodeURIComponent(quality || "best")}${langParam}`;
}

export function _logWebPlayer(event, details = {}) {
  if (!IS_TAURI) return;
  try {
    const text = typeof details === "string"
      ? details
      : Object.entries(details)
          .filter(([, v]) => v !== undefined && v !== null && v !== "")
          .map(([k, v]) => `${k}=${String(v).replace(/\s+/g, " ")}`)
          .join(" ");
    api.post("/api/player/log", { event: String(event || "event"), details: text }).catch(() => {});
  } catch (_) {}
}

export async function startBackgroundTask(response, message = "Tarea iniciada") {
  if (response?.task?.id) {
    toast(message);
    await refreshSummary();
    return response.task;
  }
  await refreshLists();
  return null;
}

export async function _pollTask(taskId, maxTicks = 600) {
  // Poll a background task until it finishes; returns the final task or null.
  if (!taskId) return null;
  for (let i = 0; i < maxTicks; i++) {
    await new Promise((r) => setTimeout(r, 2000));
    let task;
    try {
      task = await api.get(`/api/tasks/${taskId}`);
    } catch (_) { continue; }
    if (task.status === "done" || task.status === "error") return task;
  }
  return null;
}
