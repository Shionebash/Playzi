# Watch Party, Social Hub & Discord Flows

> When switching engines, validate host and guest continuity with [T1 and S1](../runbooks/playback-benchmarks.md). The [proposed session contract](../media-engine.md) separates local engine changes from shared playback commands.

Playzi combines four real-time social/multiplayer surfaces backed by **`vercel-hub/`** as the primary production hub.

> **Hub status**: `vercel-hub/` (HTTP Serverless + Turso SQLite) is our **active production hub**. `cloudflare-hub/` (Cloudflare Workers + Durable Objects) is **not used in production** and kept only as an inactive reference.

## 1. Identity & Friends (`crates/playzi-core/src/social.rs` + `vercel-hub/api/social.js`)

- On first boot, `party::ensure_user_profile` assigns a persistent `PZ-XXXX-XXXX` user ID and `auth_token` in `state.json`.
- When `SOCIAL_HUB_URL` points to `vercel-hub`, `detect_http_hub` probes `GET /api/health` and enables HTTP polling/sync via `POST /api/social`:
  - Mutual friend requests (send, accept, decline, cancel, remove).
  - Real-time online presence and active open Watch Party room status.
  - Direct room invitations and room join requests (instant join for `open` rooms; host approval for `request` rooms).
- State changes emit `social-state` Tauri events to the UI.

## 2. Watch Party Sync (`crates/playzi-core/src/party/` + `vercel-hub/api/room.js`)

- Only lightweight JSON control/sync messages (queue, play/pause, seek timestamp, roles, permissions, reactions) travel through the hub; **each client streams media directly from YouTube**.
- **Online mode (default)**: Host and guests synchronize room state (`WireRoomState`) via `vercel-hub`'s `POST /api/room` endpoint backed by Turso (`playzi_kv`).
- **LAN mode (fallback)**: Host can bind a direct local WebSocket server (`DEFAULT_PARTY_PORT`) using `detect_lan_ip`.
- Room updates, reactions, and participant changes emit `party-state` Tauri events.
- Shareable web links hit `vercel-hub/api/open.js` (`PLAYZI_OPEN_BASE_URL`), which redirects to `playzi://` deep links handled by `crates/playzi-desktop/src/deeplink.rs`.

## 3. Discord Desktop IPC (`crates/playzi-core/src/discord.rs`)

- Communicates locally with the user's running Discord desktop client (no external server involved).
- Publishes Rich Presence (track title, artist, timestamps, Watch Party room status, and join secrets) controlled by `DISCORD_ENABLED`, `DISCORD_SHOW_MEDIA`, `DISCORD_SHOW_PARTY`, and `DISCORD_CLIENT_ID`.
- Handles incoming Discord "Ask to Join" requests in memory and emits `discord-state` events to the Playzi UI.

## 4. Discord Voice Bot & Discord Activity (`crates/playzi-discord-bot/` + `vercel-hub/`)

```mermaid
flowchart LR
    Users["Discord Voice Channel\n& Activity Embed"] <-->|"OAuth2 + UI\n(/, /activity)"| VHub["vercel-hub\n(/api/activity-config,\n/api/activity-token,\n/api/activity,\n/api/activity-thumb)"]
    VHub <-->|"Bridge Sync\n(DISCORD_ACTIVITY_BRIDGE_SECRET)"| Bot["playzi-discord-bot\n(Serenity + Poise + Songbird\n+ hub_bridge.rs)"]
    Bot -->|"Audio Stream\n(yt-dlp + ffmpeg)"| Users
    Desktop["Playzi Desktop"] <-->|"Watch Party Room\n(/api/room)"| VHub
```

- **Bot (`crates/playzi-discord-bot/`)**:
  - Built with Serenity + Poise + Songbird (`src/main.rs`).
  - Registers 16 slash commands: `/setup`, `/sala`, `/join`, `/play`, `/pause`, `/skip`, `/seek`, `/stop`, `/queue`, `/shuffle`, `/repeat`, `/lyrics`, `/vincular`, `/watchparty`, `/activity`, `/video_calidad`.
  - Runs an embedded local Activity server (`activity_server.rs`, default port `8770`) and bridges active voice rooms to `vercel-hub` (`hub_bridge.rs`).
- **Discord Activity UI**:
  - **Production source of truth**: `vercel-hub/public/activity/` (`index.html`, `app.js`, `styles.css`). Note: `vercel-hub/public/activity/app.js` is version-synced by `scripts/bump-version.ps1/.sh`.
  - **Local bot bundle**: `crates/playzi-discord-bot/activity/` is served by `activity_server.rs` when running the Activity locally via tunnel (`DISCORD_ACTIVITY_PUBLIC_URL`). Keep UI changes aligned if using both modes.
  - Endpoints on `vercel-hub`: `/api/activity-config`, `/api/activity-token` (OAuth2 code exchange), `/api/activity` (state sync), and `/api/activity-thumb` (thumbnail proxy).

## 5. Playzi Connect v2 (`crates/playzi-core/src/connect.rs` + `local_server.rs`)

- **Separate from Watch Party**: Watch Party synchronizes multiple participants via `vercel-hub` (or LAN room WS); Playzi Connect v2 pairs personal/local devices against one Playzi session over LAN HTTP/WS with independent permissions and zero shared cookies, tokens, or signed stream URLs.
- **Pairing & Revocation**: PIN/QR initiates `POST /api/connect/pair/request`; the desktop user explicitly approves (or rejects) and chooses a role (`viewer`, `contributor`, `controller`). Only `token_hash` (SHA-256) is stored in SQLite `paired_devices` (migration v4), and the plaintext token is returned once on poll. Revoking a device sets `revoked_at`, aborts pending transfers, and sends a WS close (`4001`) immediately.
- **Roles & Idempotency**: `viewer` is read-only; `contributor` allows `queueAdd` and `react`; `controller` allows full playback/queue control and handoff. `RemoteCommand` carries optional `commandId` (scoped LRU+TTL dedupe cache) and `expectedRevision` (`409 Conflict` when stale). OBS overlays remain compatible because `ws_tx` broadcasts only `NowPlayingSnapshot` JSON.
- **Two-Phase Transfer («Continuar aquí»)**: `POST /api/connect/transfer/prepare` returns a sanitized public descriptor (`videoId`, `publicUrl`, `positionSecs`, queue) without pausing the origin. The target resolves the public URL with its own session, then calls `/confirm` (which pauses the origin exactly once) or `/abort` (or disconnects WS), leaving origin playback untouched on failure.
- **Optional LAN Discovery**: Controlled by `LOCAL_SERVER_DISCOVERY_ENABLED` (default `false`). Announces only instance ID, device name, and HTTP port over UDP (never PINs, tokens, or paths); manual QR/IP entry always works as the fallback.
