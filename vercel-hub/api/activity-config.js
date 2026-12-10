import { setCors } from "../lib/store.js";

export default function handler(req, res) {
  setCors(res);
  if (req.method === "OPTIONS") return res.status(204).end();
  if (req.method !== "GET") return res.status(405).json({ error: "Method not allowed" });

  const clientId = String(process.env.DISCORD_CLIENT_ID || "").trim() || null;
  return res.status(200).json({
    ok: true,
    clientId,
    transport: "http",
  });
}
