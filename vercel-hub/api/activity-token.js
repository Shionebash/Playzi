import { setCors } from "../lib/store.js";

export default async function handler(req, res) {
  setCors(res);
  if (req.method === "OPTIONS") return res.status(204).end();
  if (req.method !== "POST") return res.status(405).json({ error: "Method not allowed" });

  const clientId = String(process.env.DISCORD_CLIENT_ID || "").trim();
  const clientSecret = String(process.env.DISCORD_CLIENT_SECRET || "").trim();
  if (!clientId || !clientSecret) {
    return res.status(503).json({
      error: "DISCORD_CLIENT_ID o DISCORD_CLIENT_SECRET no configurados en Vercel.",
    });
  }

  try {
    const body = typeof req.body === "string" ? JSON.parse(req.body || "{}") : (req.body || {});
    const code = String(body.code || "").trim();
    if (!code) {
      return res.status(400).json({ error: "Missing OAuth code" });
    }

    const params = new URLSearchParams({
      client_id: clientId,
      client_secret: clientSecret,
      grant_type: "authorization_code",
      code,
    });

    const resp = await fetch("https://discord.com/api/oauth2/token", {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: params.toString(),
    });

    const data = await resp.json().catch(() => ({ error: "Invalid Discord OAuth response" }));
    return res.status(resp.status).json(data);
  } catch (err) {
    return res.status(502).json({ error: String(err?.message || err) });
  }
}
