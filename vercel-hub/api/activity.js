// Playzi Discord Activity HTTP Relay on Vercel Serverless Functions.
// Bridges the local/hosted playzi-discord-bot with the Discord Activity iframe UI via KV storage.

import {
  kvCasJson,
  kvDel,
  kvGetWithRaw,
  setCors,
  timingSafeEqualStr,
} from "../lib/store.js";

const ACTIVITY_TTL_SECS = 180;
const BOT_STALE_MS = 30_000;
const CHANNEL_ID_RE = /^\d{1,30}$/;
const ALLOWED_ACTION_TYPES = new Set([
  "play",
  "toggle_pause",
  "skip",
  "seek",
  "cycle_repeat",
  "shuffle",
  "lyrics",
]);

function activityKey(channelId) {
  return `playzi:activity:v1:${channelId}`;
}

function inactiveSnapshot(channelId) {
  return {
    active: false,
    channelId,
    paused: false,
    positionSecs: 0,
    repeatLabel: "Desactivado",
    controlModeLabel: "Sin sala",
    linkedPartyCode: null,
    current: null,
    queue: [],
  };
}

function emptyRecord(channelId) {
  return {
    channelId,
    seq: 0,
    botLastSeenMs: 0,
    snapshot: inactiveSnapshot(channelId),
    actions: [], // [{ id, seq, action, ts }]
    events: [],  // [{ seq, type, message?, lyrics?, userId? }]
  };
}

function getConfiguredBotSecret() {
  return String(
    process.env.DISCORD_ACTIVITY_BRIDGE_SECRET
      || process.env.DISCORD_CLIENT_SECRET
      || ""
  ).trim();
}

function verifyBotSecret(req, body) {
  const expected = getConfiguredBotSecret();
  if (!expected) {
    return { ok: false, status: 503, error: "DISCORD_ACTIVITY_BRIDGE_SECRET o DISCORD_CLIENT_SECRET no configurado en Vercel." };
  }
  const provided = String(
    req.headers["x-playzi-activity-secret"] || body?.secret || ""
  ).trim();
  if (!provided || !timingSafeEqualStr(provided, expected)) {
    return { ok: false, status: 403, error: "Invalid activity bridge secret" };
  }
  return { ok: true };
}

export default async function handler(req, res) {
  setCors(res);
  if (req.method === "OPTIONS") return res.status(204).end();

  try {
    if (req.method === "GET") {
      const channelId = String(req.query?.channelId || "").trim();
      if (!CHANNEL_ID_RE.test(channelId)) {
        return res.status(400).json({ error: "Invalid or missing channelId" });
      }
      const since = Number(req.query?.since || 0);
      const { value: rec } = await kvGetWithRaw(activityKey(channelId), null);
      if (!rec) {
        return res.status(200).json({
          ok: true,
          botOnline: false,
          seq: 0,
          room: inactiveSnapshot(channelId),
          events: [],
        });
      }
      const botOnline =
        Number(rec.botLastSeenMs || 0) > 0 &&
        Date.now() - Number(rec.botLastSeenMs || 0) <= BOT_STALE_MS;
      const events = Array.isArray(rec.events)
        ? rec.events.filter((e) => Number(e?.seq || 0) > since)
        : [];
      return res.status(200).json({
        ok: true,
        botOnline,
        seq: Number(rec.seq || 0),
        room: botOnline && rec.snapshot ? rec.snapshot : inactiveSnapshot(channelId),
        events,
      });
    }

    if (req.method !== "POST") {
      return res.status(405).json({ error: "Method not allowed" });
    }

    const body = typeof req.body === "string" ? JSON.parse(req.body || "{}") : (req.body || {});
    const action = String(body.action || "").trim();
    const channelId = String(body.channelId || req.query?.channelId || "").trim();
    if (!CHANNEL_ID_RE.test(channelId)) {
      return res.status(400).json({ error: "Invalid or missing channelId" });
    }

    const key = activityKey(channelId);

    if (action === "bot_close") {
      const auth = verifyBotSecret(req, body);
      if (!auth.ok) return res.status(auth.status).json({ error: auth.error });
      await kvDel(key);
      return res.status(200).json({ ok: true, closed: true });
    }

    const MAX_CAS_RETRIES = 4;
    for (let attempt = 0; attempt < MAX_CAS_RETRIES; attempt += 1) {
      const { value: loaded, raw } = await kvGetWithRaw(key, null);
      const rec = loaded || emptyRecord(channelId);
      if (!Array.isArray(rec.actions)) rec.actions = [];
      if (!Array.isArray(rec.events)) rec.events = [];

      if (action === "bot_sync") {
        const auth = verifyBotSecret(req, body);
        if (!auth.ok) return res.status(auth.status).json({ error: auth.error });

        rec.botLastSeenMs = Date.now();
        if (body.snapshot && typeof body.snapshot === "object") {
          rec.snapshot = body.snapshot;
        }

        const ackIds = new Set(
          Array.isArray(body.ackActionIds) ? body.ackActionIds.map(String) : []
        );
        if (ackIds.size > 0) {
          rec.actions = rec.actions.filter((item) => !ackIds.has(String(item?.id || "")));
        }

        const incomingEvents = Array.isArray(body.events) ? body.events : [];
        for (const ev of incomingEvents) {
          if (!ev || typeof ev !== "object" || !ev.type) continue;
          rec.seq = Number(rec.seq || 0) + 1;
          rec.events.push({ ...ev, seq: rec.seq });
        }
        if (rec.events.length > 40) {
          rec.events = rec.events.slice(-40);
        }

        if (!(await kvCasJson(key, raw, rec, ACTIVITY_TTL_SECS))) {
          if (attempt + 1 < MAX_CAS_RETRIES) continue;
          return res.status(409).json({ error: "Concurrent activity update conflict" });
        }
        return res.status(200).json({
          ok: true,
          seq: Number(rec.seq || 0),
          pendingActions: rec.actions,
        });
      }

      if (action === "client_action") {
        const payload = body.payload;
        if (!payload || typeof payload !== "object" || !ALLOWED_ACTION_TYPES.has(String(payload.type || ""))) {
          return res.status(400).json({ error: "Invalid client action payload" });
        }

        rec.seq = Number(rec.seq || 0) + 1;
        const id = `a_${globalThis.crypto.randomUUID().replace(/-/g, "").slice(0, 14)}`;
        rec.actions.push({
          id,
          seq: rec.seq,
          action: payload,
          ts: Date.now(),
        });
        if (rec.actions.length > 50) {
          rec.actions = rec.actions.slice(-50);
        }

        if (!(await kvCasJson(key, raw, rec, ACTIVITY_TTL_SECS))) {
          if (attempt + 1 < MAX_CAS_RETRIES) continue;
          return res.status(409).json({ error: "Concurrent activity update conflict" });
        }
        return res.status(200).json({ ok: true, id, seq: rec.seq });
      }

      return res.status(400).json({ error: `Unknown action: ${action}` });
    }

    return res.status(409).json({ error: "Concurrent activity update conflict" });
  } catch (err) {
    return res.status(500).json({ error: String(err?.message || err) });
  }
}
