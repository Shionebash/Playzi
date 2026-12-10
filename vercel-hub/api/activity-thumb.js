// SSRF-safe YouTube thumbnail proxy for Discord Activity CSP.
// Only allows valid 11-char YouTube video IDs from i.ytimg.com.

import { setCors } from "../lib/store.js";

const VIDEO_ID_RE = /^[A-Za-z0-9_-]{11}$/;

export default async function handler(req, res) {
  setCors(res);
  if (req.method === "OPTIONS") return res.status(204).end();
  if (req.method !== "GET") {
    return res.status(405).json({ error: "Method not allowed" });
  }

  const videoId = String(req.query?.v || "").trim();
  if (!VIDEO_ID_RE.test(videoId)) {
    return res.status(400).json({ error: "Invalid video id" });
  }

  const variant = req.query?.q === "hq" ? "hqdefault.jpg" : "mqdefault.jpg";
  const upstreamUrl = `https://i.ytimg.com/vi/${videoId}/${variant}`;

  try {
    const upstream = await fetch(upstreamUrl);
    if (!upstream.ok) {
      return res.status(404).end();
    }
    const buf = Buffer.from(await upstream.arrayBuffer());
    res.setHeader("Content-Type", upstream.headers.get("content-type") || "image/jpeg");
    res.setHeader("Cache-Control", "public, max-age=86400, s-maxage=86400");
    return res.status(200).send(buf);
  } catch (_) {
    return res.status(502).end();
  }
}
