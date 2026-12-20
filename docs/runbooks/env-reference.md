# Environment Variables Reference

Playzi loads configuration from `.env` at `PLAYZI_ROOT` (workspace root in dev, app data dir when installed) and environment variables. Desktop settings edited in the UI are persisted atomically via `crates/playzi-core/src/config.rs` (`ENV_KEY_ORDER`).

## 1. Core Paths & Binaries (`playzi-core`)

| Variable | Default | Description |
| :--- | :--- | :--- |
| `PLAYZI_ROOT` | Auto-detected | Overrides root directory for `.env`, `data/`, and `media/` (used by dev-isolated mode) |
| `APP_HOST` | `127.0.0.1` | Local bind host |
| `APP_PORT` | `8765` | Legacy/base local port config |
| `MEDIA_ROOT` | `./media` | Download output folder |
| `DATA_DIR` | `./data` | Persistent data, SQLite DB, thumbs, lyrics cache, cookies |
| `STATE_FILE` | `<DATA_DIR>/state.json` | Path to JSON state file |
| `DEFAULT_PLAYER` | `mpv` | External player preference: `mpv` \| `vlc` |
| `MPV_PATH` | `mpv` | Path or executable for MPV |
| `VLC_PATH` | `vlc` | Path or executable for VLC |
| `FFMPEG_PATH` | `ffmpeg` | Path or executable for FFmpeg |
| `AUDIO_FORMAT` | `opus` | Download audio format: `opus` \| `mp3` \| `m4a` |
| `YTDLP_SEARCH_LIMIT` | `12` | Search results per query (`1`–`100`) |
| `PLAYBACK_QUALITY` | `best` | Preferred quality: `best` \| `1080p` \| `720p` \| `480p` \| `360p` |
| `OFFLINE_CACHE_MAX_MB` | Configured default | Maximum disk budget (MB) for offline caches |

## 2. Playback, Audio, UI & Auth (`playzi-core` / `playzi-desktop`)

| Variable | Default | Description |
| :--- | :--- | :--- |
| `QUEUE_PREFETCH_COUNT` | `2` | Number of upcoming queue tracks to pre-resolve |
| `QUEUE_PREFETCH_DELAY_SECS` | `3` | Delay before starting queue prefetch |
| `SHOW_SHORTS` | `false` | Include YouTube Shorts in search/browse results |
| `CROSSFADE_SECS` | `0` | Audio crossfade duration in seconds |
| `SPONSORBLOCK_ENABLED` | `true` | Enable SponsorBlock segment skipping |
| `SPONSORBLOCK_CATEGORIES` | `sponsor,selfpromo,...` | Comma-separated SponsorBlock categories to skip |
| `COOKIES_BROWSER` | *(empty)* | Browser name for cookie extraction (`chrome`, `firefox`, etc.) |
| `COOKIES_FILE` | *(empty)* | Explicit path to Netscape `cookies.txt` |
| `YTMUSIC_API_KEY` | *(scraped)* | Optional override for YouTube Music InnerTube API key |
| `YTMUSIC_CLIENT_VERSION` | *(scraped)* | Optional override for YouTube Music client version |
| `MINIMIZE_TO_TRAY` | `false` | Hide main window to System Tray on close |
| `AUTO_AUDIO_ONLY_IN_TRAY` | `false` | Optional 10 s cancellable switch to audio-only when hidden to tray (excludes PiP, live, and Party) |
| `PERFORMANCE_PROFILE` | `balanced` | Performance preset: `quality` \| `balanced` \| `lite` \| `custom` (`lite` caps prefetch to 1 and disables UI animations) |
| `GLOBAL_SHORTCUTS_ENABLED` | `true` | Register global OS media hotkeys (disabled in dev-isolated mode) |
| `HARDWARE_ACCELERATION` | `true` | Toggle WebView2 GPU rasterization/decode flags |
| `DYNAMIC_AMBIENT_LIGHT` | `true` | Enable ambient background glow |
| `DYNAMIC_ALBUM_THEME` | `true` | Adapt OKLCH accent color to current cover art |
| `PLAYZI_DISABLE_AUTO_UPDATE` | `false` | Set `true`/`1` to disable startup GitHub release check |

## 3. Local Server (LAN Remote & OBS) (`playzi-core`)

| Variable | Default | Description |
| :--- | :--- | :--- |
| `LOCAL_SERVER_ENABLED` | `false` | Enable embedded HTTP/WS server for `/remote` and `/obs/*` |
| `LOCAL_SERVER_PORT` | `8769` | Port for Local Server |
| `LOCAL_SERVER_LAN_ENABLED` | `false` | Bind to LAN interface (otherwise `127.0.0.1` only) |

## 4. Scrobbling (`playzi-core`)

| Variable | Default | Description |
| :--- | :--- | :--- |
| `SCROBBLING_ENABLED` | `false` | Enable Last.fm / ListenBrainz scrobbling |
| `LISTENBRAINZ_TOKEN` | *(empty)* | ListenBrainz user token |
| `LASTFM_API_KEY` | *(empty)* | Last.fm API key |
| `LASTFM_API_SECRET` | *(empty)* | Last.fm API secret |
| `LASTFM_SESSION_KEY` | *(empty)* | Last.fm authenticated session key |

## 5. Social Hub, Discord IPC & Discord Bot

| Variable | Scope | Description |
| :--- | :--- | :--- |
| `SOCIAL_HUB_URL` | Desktop + Bot | Base URL of the primary `vercel-hub` deployment (`https://...vercel.app`). Can be baked at build time via `PLAYZI_BUILT_SOCIAL_HUB_URL` |
| `DISCORD_ENABLED` | Desktop | Enable local Discord IPC Rich Presence |
| `DISCORD_SHOW_MEDIA` | Desktop | Display currently playing track in Discord status |
| `DISCORD_SHOW_PARTY` | Desktop | Display Watch Party status & join invites in Discord |
| `DISCORD_CLIENT_ID` | Desktop + Bot + Vercel | Discord Application ID (overridable at build time via `PLAYZI_BUILT_DISCORD_CLIENT_ID`) |
| `DISCORD_CLIENT_SECRET` | Bot + Vercel | Discord OAuth2 client secret (used for Activity token exchange & default bridge secret) |
| `DISCORD_BOT_TOKEN` | Bot | Discord Bot token |
| `DISCORD_BOT_GUILD_ID` | Bot | Optional dev guild ID for instant slash-command registration |
| `DISCORD_BOT_LOG` | Bot | `tracing` log filter (default: `info,playzi_discord_bot=debug`) |
| `DISCORD_ACTIVITY_PORT` | Bot | Local Activity HTTP/WS port (default: `8770`) |
| `DISCORD_ACTIVITY_PUBLIC_URL` | Bot | Optional public HTTPS tunnel URL for local Activity testing |
| `DISCORD_ACTIVITY_BRIDGE_URL` | Bot | Optional override for Activity bridge base URL (defaults to `SOCIAL_HUB_URL`) |
| `DISCORD_ACTIVITY_BRIDGE_SECRET` | Bot + Vercel | Optional shared secret for `/api/activity` (defaults to `DISCORD_CLIENT_SECRET`) |
| `PLAYZI_OPEN_BASE_URL` | Bot | Base URL for `playzi://` deep-link redirect cards (`vercel-hub` URL) |

## 6. Vercel Hub Storage (`vercel-hub` Project Settings)

| Variable | Description |
| :--- | :--- |
| `TURSO_DATABASE_URL` | Primary persistent storage (`libsql://...`) for `playzi_kv` |
| `TURSO_AUTH_TOKEN` | Read/Write auth token for Turso |
| `UPSTASH_REDIS_REST_URL` | Optional fallback storage URL |
| `UPSTASH_REDIS_REST_TOKEN` | Optional fallback storage token |

## P7 experimental playback

These process variables require the optional `p7-audio` build and `PLAYZI_DEV=1`. Use a separate shell and the [P7 procedure](p7-audio.md).

| Variable | Default | Effect |
| --- | --- | --- |
| `PLAYZI_P7_AUDIO` | unset | Set to `1` for Rust DASH AAC playback in Music and audio-only mode. Disable the experimental libmpv host and unset local file and libmpv bench overrides. |
| `PLAYZI_P7_AUDIO_FILE` | unset | Play one local file outside the UI queue on launch with `PLAYZI_EXPERIMENTAL_LIBMPV=0`. |
| `PLAYZI_P7_COMPARE` | unset | Set to `1` in the isolated `data-dev-desktop/bench` profile only. Plays the benchmark track, logs the playback clock and exits automatically. |

## P8 experimental video

Use the [P8 procedure](p8-video.md) with the Windows libmpv build. These process variables are independent of the interface performance profile.

| Variable | Default | Effect |
| --- | --- | --- |
| `PLAYZI_EXPERIMENTAL_LIBMPV` | unset | Set to `1` for native playback with a compatible library. |
| `PLAYZI_EXPERIMENTAL_LIBMPV_VO` | gpu-next | Video output for the integrated host. The comparison also tests `gpu`. |
| `PLAYZI_P8_VIDEO` | baseline | `fast` enables bounded upstream requests for registered DASH video and its audio track. `compact` reduces buffers. `balanced` combines both. Audio-only sessions retain their settings. |
| `PLAYZI_P8_COMPARE` | unset | Set to `1` only in the isolated dev bench profile. Plays the fixed video, seeks and exits the test instance automatically. |
