// Playzi Discord Activity Read-Only HTTP Relay on Vercel Serverless Functions.
// Bridges the local/hosted playzi-discord-bot with the Discord Activity player via KV storage.

import {
  kvDel,
  kvGetJson,
  kvSetJson,
  setCors,
  timingSafeEqualStr,
} from "../lib/store.js";

const ACTIVITY_TTL_SECS = 180;
const BOT_STALE_MS = 30_000;
const SNOWFLAKE_RE = /^\d{1,30}$/;

function channelKey(channelId) {
  return `playzi:activity:v1:${channelId}`;
}

function guildKey(guildId) {
  return `playzi:activity:v1:guild:${guildId}`;
}

function inactiveSnapshot(channelId) {
  return {
    active: false,
    channelId: channelId || "",
    paused: false,
    buffering: false,
    positionSecs: 0,
    repeatLabel: "Desactivado",
    controlModeLabel: "Sin sala",
    linkedPartyCode: null,
    videoQuality: "720p",
    videoQualityNotice: null,
    current: null,
    queue: [],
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
    return {
      ok: false,
      status: 503,
      error: "DISCORD_ACTIVITY_BRIDGE_SECRET o DISCORD_CLIENT_SECRET no configurado en Vercel.",
    };
  }
  const provided = String(
    req.headers["x-playzi-activity-secret"] || body?.secret || ""
  ).trim();
  if (!provided || !timingSafeEqualStr(provided, expected)) {
    return { ok: false, status: 403, error: "Invalid activity bridge secret" };
  }
  return { ok: true };
}

function isRecordOnline(rec) {
  return Boolean(
    rec &&
    Number(rec.botLastSeenMs || 0) > 0 &&
    Date.now() - Number(rec.botLastSeenMs || 0) <= BOT_STALE_MS &&
    rec.snapshot?.active
  );
}

export default async function handler(req, res) {
  setCors(res);
  if (req.method === "OPTIONS") return res.status(204).end();

  try {
    if (req.method === "GET") {
      const channelId = String(req.query?.channelId || req.query?.channel_id || "").trim();
      const guildId = String(req.query?.guildId || req.query?.guild_id || "").trim();
      const validChannel = SNOWFLAKE_RE.test(channelId);
      const validGuild = SNOWFLAKE_RE.test(guildId);

      if (!validChannel && !validGuild) {
        return res.status(400).json({ error: "Invalid or missing channelId/guildId" });
      }

      let rec = validChannel ? await kvGetJson(channelKey(channelId), null) : null;
      if (!isRecordOnline(rec) && validGuild) {
        const guildRec = await kvGetJson(guildKey(guildId), null);
        if (isRecordOnline(guildRec)) {
          rec = guildRec;
        }
      }

      const botOnline = isRecordOnline(rec);
      const nowMs = Date.now();
      const snapshotAgeMs = botOnline
        ? Math.max(0, nowMs - Number(rec.botLastSeenMs || nowMs))
        : 0;
      const publicRoom = botOnline
        ? { ...rec.snapshot, linkedPartyCode: null }
        : inactiveSnapshot(channelId);
      res.setHeader("Cache-Control", "no-store, no-cache, must-revalidate");
      return res.status(200).json({
        ok: true,
        botOnline,
        serverTimeMs: nowMs,
        snapshotAgeMs,
        room: publicRoom,
      });
    }

    if (req.method !== "POST") {
      return res.status(405).json({ error: "Method not allowed" });
    }

    const body = typeof req.body === "string" ? JSON.parse(req.body || "{}") : (req.body || {});
    const action = String(body.action || "").trim();

    if (action === "client_action") {
      return res.status(403).json({
        error: "Activity is read-only; control playback via Discord commands.",
      });
    }

    const channelId = String(body.channelId || req.query?.channelId || "").trim();
    const guildId = String(body.guildId || req.query?.guildId || "").trim();
    if (!SNOWFLAKE_RE.test(channelId)) {
      return res.status(400).json({ error: "Invalid or missing channelId" });
    }

    const auth = verifyBotSecret(req, body);
    if (!auth.ok) return res.status(auth.status).json({ error: auth.error });

    if (action === "bot_close") {
      await kvDel(channelKey(channelId));
      if (SNOWFLAKE_RE.test(guildId)) {
        await kvDel(guildKey(guildId));
      }
      return res.status(200).json({ ok: true, closed: true });
    }

    if (action === "bot_sync") {
      const rec = {
        channelId,
        guildId: SNOWFLAKE_RE.test(guildId) ? guildId : null,
        botLastSeenMs: Date.now(),
        snapshot:
          body.snapshot && typeof body.snapshot === "object"
            ? body.snapshot
            : inactiveSnapshot(channelId),
      };
      await kvSetJson(channelKey(channelId), rec, ACTIVITY_TTL_SECS);
      if (SNOWFLAKE_RE.test(guildId)) {
        await kvSetJson(guildKey(guildId), rec, ACTIVITY_TTL_SECS);
      }
      return res.status(200).json({ ok: true });
    }

    return res.status(400).json({ error: `Unknown action: ${action}` });
  } catch (err) {
    console.error("[vercel-hub/api/activity]", err);
    return res.status(500).json({ error: "Internal server error" });
  }
}
