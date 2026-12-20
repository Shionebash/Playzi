# Playzi System Architecture

> Planned changes are tracked in the [performance roadmap](performance.md) and [experimental playback design](media-engine.md). The diagram below describes the current application.

Playzi is a **local-first Rust + Tauri v2 desktop application** backed by a shared Rust core (`playzi-core`), an embedded modular web frontend (`static/`), an optional local Node.js stream worker (`yt-worker`), an optional standalone Discord voice bot (`playzi-discord-bot`), and a serverless HTTP hub (`vercel-hub`).

## P9 native desktop pilot

The [migration plan](runbooks/p9-native.md) replaces the desktop WebViews in stages. The independent [playzi-native](../crates/playzi-native/Cargo.toml) binary uses Iced and tiny-skia for the catalog, a read-only SQLite projection and the shared Rust player with in-process libmpv. The first pilot opens a separate native video window. The next step is a shared playback session and embedded Watch surface. The following diagram describes the shipping application.

## High-Level Topology

```mermaid
flowchart LR
    subgraph Desktop["Playzi Desktop (crates/playzi-desktop)"]
        UI["WebView2 UI\n(static/index.html + static/js/*)"]
        Comp["Companion Window\n(static/companion.html)"]
        Shell["Tauri v2 Shell\n(lib.rs, commands/router.rs,\ntray, deeplink, media_controls)"]
        Core["playzi-core\n(AppRuntime)"]
        LS["Local Server\n(local_server.rs)"]
        UI <-->|"Tauri IPC + Events\nplayzi-thumb://\nplayzi-stream://"| Shell
        Comp <-->|"Tauri IPC + Events"| Shell
        Shell --> Core
        Core --> LS
    end

    subgraph LocalSidecars["Local Processes / External Tools"]
        YTW["yt-worker\n(Node.js stdin/stdout IPC)"]
        YTDLP["yt-dlp / ffmpeg"]
        MPV["MPV / VLC (optional)"]
        DIPC["Discord Desktop IPC"]
    end

    subgraph Remote["Remote Services & Hubs"]
        YT["YouTube / YouTube Music\n(InnerTube + CDN)"]
        VHub["vercel-hub\n(Primary HTTP Hub +\nDiscord Activity + Turso)"]
        ExtAPI["LRCLIB / SponsorBlock /\nLast.fm / ListenBrainz /\nGitHub Releases"]
    end

    subgraph Bot["playzi-discord-bot (Standalone)"]
        DBot["Serenity + Poise + Songbird"]
        ActSrv["Local Activity Server\n(:8770)"]
        DBot --> ActSrv
    end

    Core --> YTW
    Core --> YTDLP
    Core --> MPV
    Core <--> DIPC
    Core <--> YT
    Core <-->|"POST /api/social\nPOST /api/room"| VHub
    Core --> ExtAPI
    DBot <-->|"Activity & Room Sync"| VHub
    LS <-->|"LAN Remote + OBS\n(/remote, /obs/*, /ws)"| UI
```

## Subsystems

1. **`crates/playzi-core`** — Pure Rust business logic and state management instantiated by `AppRuntime` (`crates/playzi-desktop/src/runtime.rs`):
   - **Data & Config**: `config.rs` (`.env` atomic RwLock), `state.rs` (`state.json` atomic backup), `db.rs` (SQLite schema migrations, tracks, play events, playlists, scrobble queue), `storage_stats.rs`.
   - **YouTube & Auth**: `youtube/` (InnerTube client, cache, parsers, channel browsing), `ytmusic.rs` (`WEB_REMIX` + `SAPISIDHASH`), `cookies.rs` (Netscape cookie parser/store), `playlist_import.rs`, `autosync.rs`.
   - **Media & Playback**: `player/` (3-tier resolver, proxy URLs, external MPV/VLC IPC), `yt_worker.rs` (Node worker client), `downloads.rs` (semaphore-bounded queue), `thumbs.rs` (disk cache).
   - **Audio Enhancements**: `lyrics.rs` (LRCLIB + disk cache), `sponsorblock.rs`, `scrobbler.rs` (Last.fm & ListenBrainz).
   - **Realtime & Integrations**: `party/` (Watch Party host/guest), `social.rs` (Friends/presence via Hub), `discord.rs` (local Discord IPC Rich Presence & invites), `local_server.rs` (LAN Remote + OBS overlays), `updater.rs` (GitHub Releases checker).
2. **`crates/playzi-desktop`** — Tauri v2 desktop wrapper:
   - Exposes `#[tauri::command]` handlers in `src/commands/` with an in-process REST-like dispatcher (`dispatch_api_request` in `commands/router.rs`) so `static/js/api.js` calls `/api/*` paths without needing an HTTP server.
   - Registers custom async URI schemes: `playzi-thumb://` (cached thumbnails) and `playzi-stream://` (media proxy & DASH `/yt-stream`).
   - Bridges `playzi-core` broadcast channels to Tauri frontend events (`download-progress`, `sync-status`, `player-state`, `party-state`, `social-state`, `discord-state`, `local-server-*`, `auth-status`, `update-status`, `playzi-deeplink`).
   - Manages System Tray, global media shortcuts, OS media controls (`souvlaki`: SMTC/MPRIS), `playzi://` deep links, PiP mode, and the transparent Companion window.
3. **`static/`** — Embedded vanilla ES-module frontend:
   - `static/index.html` + `static/js/main.js` (main app), `static/companion.html` + `static/js/companion.js` (floating 2D mascot window).
   - `static/js/player/` (Web Audio API DSP/EQ/crossfade, engine, controls, lyrics, SponsorBlock, prefetch, sleep timer, mascot rig).
   - `static/js/views/` (home, library, channels, stats, modals, import modal, command palette, update modal).
4. **`yt-worker/`** — Persistent hidden Node.js child process (`worker.mjs`) using `youtubei.js`, `bgutils-js`, and `jsdom` over newline-delimited JSON stdin/stdout IPC.
5. **`vercel-hub/` (Primary Production Hub)** — Zero-dependency Vercel Serverless Functions + Turso SQLite (`playzi_kv`) powering Friends (`/api/social`), Watch Party relay (`/api/room`), deep-link redirects (`/api/open`), and Discord Activity hosting (`/activity`, `/api/activity*`).
6. **`crates/playzi-discord-bot/`** — Standalone Rust Discord bot (Serenity + Poise + Songbird) that joins voice channels, exposes slash commands, runs a local Activity server (`:8770`), and bridges rooms with `vercel-hub`.

## Default Ports & Protocols

| Endpoint / Protocol | Default | Purpose |
| :--- | :--- | :--- |
| Tauri IPC (`invoke`) | In-process | Main UI ↔ `playzi-desktop` commands (`api_request`, `player_control`, etc.) |
| `playzi-thumb://` | Custom URI | Local thumbnail disk cache (`data/thumbs/`) |
| `playzi-stream://` | Custom URI | Authenticated YouTube media proxy & `/yt-stream` DASH handler |
| `playzi://` | OS Deep Link | Opens tracks/rooms in desktop app via `deeplink.rs` |
| Local Server (`local_server.rs`) | Configurable (`LOCAL_SERVER_PORT`) | LAN Web Remote (`/remote`), OBS overlays (`/obs/overlay`, `/obs/mascot`), WebSocket (`/ws`) |
| Watch Party LAN Host | `DEFAULT_PARTY_PORT` (`party/types.rs`) | Direct LAN WebSocket hosting (when not using `vercel-hub`) |
| Discord Bot Activity Server | `8770` (`DISCORD_ACTIVITY_PORT`) | Local HTTP/WS server for Discord Activity development/tunneling |
| `vercel-hub` | HTTPS (`SOCIAL_HUB_URL`) | Primary online HTTP transport for Social, Watch Party, and Discord Activity |
