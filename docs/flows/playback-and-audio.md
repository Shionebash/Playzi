# Playback & Audio Flow

> For proposed engine changes see [variants A–E](../media-engine.md). Measure playback, proxy and worker behavior with [M1–M2, V1–V3, X1, W1 and F1](../runbooks/playback-benchmarks.md).

This document covers how Playzi resolves YouTube streams, plays audio/video (in-app WebView vs external MPV/VLC), applies DSP/enhancements, and tracks playback side effects.

### Per-channel playback

The channel page stores quality, audio language and subtitle language by channel ID. The desktop player calls `POST /api/content/playback` at load time. Core resolves each field independently, first from the current selection, then the channel, then the global setting. Audio-only switches and automatic retries keep the current selection. New tracks clear it. The native catalog uses the same resolver for quality and audio. Video.js applies the preferred caption without replacing the global subtitle setting. The native bridge uses the same caption list, requests VTT through the existing subtitle endpoint and attaches it to the active libmpv generation. A manual selection takes precedence over a late caption response.

### Advanced controls and native continuity

- Both `GET /api/player/status` and `GET /api/libmpv/status` return `engineCapabilities`. The former retains the external executable inventory under `capabilities`. The in-process host is shared by the Tauri commands, router and diagnostics. WebView remains the default.
- With libmpv active, Watch exposes **Salida y ecualizador** for audio and a gear in the video bar. `GET /api/libmpv/controls` returns the current tracks, device names and delays. POST accepts typed operations bound to the load generation. Frame steps require paused video. Captures use `MEDIA_ROOT/Capturas`, with numbered names on collision.
- Device changes keep the decoder running, apply the output's saved ten-band EQ and limit the new volume to the previous gain. When the selected device disappears, the fallback to system output also caps gain at 25%. The event pump checks on audio reconfiguration and once per second as a fallback. Device selection and profile values are local, outside the exported diagnostic report.
- URL prefetch remains separate from decoder preparation. In the last 12 seconds the native bridge can request one additional registered DASH audio source via the existing loopback proxy. This requires gapless enabled, zero crossfade, prefetch enabled, a sequential queue, no sleep timer and no party. Edits invalidate the reservation. The normal EOF handler selects the next entry once. A matching revision, queue index and playing source allow the new load to reuse the running playlist entry. Otherwise the ordinary load path applies. The WebView and tray use one ownership decision per EOF.
- Web Audio retains Dual-Deck crossfade. Before committing, the pending entry must still be the same object at the next queue position. A delayed single-deck fallback checks the same condition.

For the optional Windows DLL integration tests, set `PLAYZI_TEST_CLIP` to a local four-second video with audio and a keyframe at one second. The tests use null output, temporary SQLite and the DLL under `target/libmpv`. The EOF-to-restart interval is an engine measurement and cannot establish acoustic continuity on physical hardware.

## 1. 3-Tier Stream Resolution (`crates/playzi-core/src/player/`)

When playback or prefetch is requested for a YouTube URL, `PlayerManager` (`player/manager.rs`) checks its in-memory TTL cache (`raw_cache`) and deduplicates concurrent requests (`in_flight`). On cache miss, it executes a 3-tier waterfall:

```mermaid
flowchart TD
    Req["Play / Prefetch Request"] --> Cache{"raw_cache hit?"}
    Cache -->|Yes| Out["Return Stream Formats"]
    Cache -->|No| T1["Tier 1: Direct InnerTube\n(innertube_ios via reqwest)\nSkipped if bot_check_until active"]
    T1 -->|Success| Reg1["Register stream URLs\n& cache"]
    T1 -->|Fail / Bot Check| T2["Tier 2: yt-worker\n(Persistent Node.js:\nyoutubei.js + bgutils-js)"]
    T2 -->|Success| Reg2["Register /yt-stream URLs\n+ Spawn bg yt-dlp upgrade\n(before 60s cutoff)"]
    T2 -->|Fail / Timeout / No Node| T3["Tier 3: yt-dlp\n(--dump-single-json +\nparallel loudness dB fetch)"]
    T3 --> Reg3["Register stream URLs\n& cache"]
    Reg1 --> Out
    Reg2 --> Out
    Reg3 --> Out
```

- **Tier 1 (`player/innertube.rs`)**: Fastest path using `reqwest` InnerTube client. If YouTube returns a bot-check challenge, `mark_bot_check_active()` temporarily bypasses Tier 1 so subsequent tracks skip straight to Tier 2.
- **Tier 2 (`crates/playzi-core/src/yt_worker.rs` ↔ `yt-worker/worker.mjs`)**: Lazily spawns a single hidden Node.js child process communicating via newline-delimited JSON on stdin/stdout (`16s` cold-start timeout, `8s` warm timeout). Releases the idle Node worker automatically after 5 minutes of inactivity (checked inside the worker mutex without interrupting in-flight requests) and transparently respawns on the next request. Resolves streams even under IP bot-check when cookies are present, registers DASH formats immediately, and spawns a background `yt-dlp` upgrade (`spawn_bg_ytdlp_upgrade`) so long tracks do not hit the ~60s URL cutoff.
- **Tier 3 (`player/manager.rs`)**: Full `yt-dlp --dump-single-json` fallback with format selection (`player/selection.rs`) and parallel loudness metadata fetch (`loudness_db`).
- **Diagnostics**: Resolution tier timings and fallbacks are appended to `data/web-player.log` (auto-rotated at 1 MiB).

## 2. In-App Proxy (`playzi-stream://`)

WebView2 cannot attach custom headers/cookies to YouTube CDN URLs directly and hits CORS restrictions for Web Audio API analysis. `crates/playzi-desktop/src/lib.rs` registers the asynchronous `playzi-stream` custom URI scheme:
- Serves DASH manifests (`manifest.mpd`), `/yt-stream?v=<vid>&itag=<itag>`, and upstream byte-range proxies (`player/proxy.rs`) with `Access-Control-Allow-Origin` locked to the WebView origin (`http://tauri.localhost` on Windows / `tauri://localhost` elsewhere).
- Enforces bounded proxy memory (`16 MiB` per response, `48 MiB` aggregate across in-flight requests, max `8` concurrent upstream fetches) with RAII reservation release and immediate cancellation of stale in-flight fetches (`POST /api/player/proxy-cancel`, metrics at `GET /api/player/proxy-metrics`).
- Handles HTTP `Range` requests and automatic upstream URL refresh when a background `yt-dlp` upgrade replaces a Tier 2 URL.

## 3. Playback Engines

| Mode | Where | Key Modules | Capabilities |
| :--- | :--- | :--- | :--- |
| **Integrated WebView Player** (default) | `static/js/player/` | `engine.js`, `audio.js`, `dsp.js`, `equalizer.js`, `controls.js`, `prefetch.js`, `watch_ui.js` | HTML5 `<audio>`/`<video>` through Web Audio API graph: 10-band EQ + presets, `-14 LUFS` volume normalization, crossfade (`CROSSFADE_SECS`), real-time FFT bands (`bass`/`mid`/`high`/`energy`) feeding the 2D Mascot and OBS overlays, queue prefetching, sleep timer, unified media teardown (`_teardownMediaSurface()`), and state-preserving audio-only toggle (`toggleAudioOnlyMode()`). |
| **External MPV / VLC** | `crates/playzi-core/src/player/external.rs` | `player_status`, `player_control` Tauri commands | Launches `mpv` (`--hwdec=auto-safe`, JSON IPC pipe `\\.\pipe\playzi-mpv-*`, optional `--wid`) or `vlc`. Emits `player-state` events to the UI. |

## 4. Playback Integrations & Side Effects

- **OS Media Controls** (`crates/playzi-desktop/src/media_controls.rs`): `souvlaki` integrates play/pause/next/prev/metadata with Windows SMTC and Linux MPRIS.
- **SponsorBlock** (`crates/playzi-core/src/sponsorblock.rs` + `static/js/player/sponsorblock.js`): `GET /api/sponsorblock/{videoId}` fetches skip segments filtered by `SPONSORBLOCK_CATEGORIES`.
- **Synced Lyrics** (`crates/playzi-core/src/lyrics.rs` + `static/js/player/lyrics.js`): `GET /api/lyrics` queries LRCLIB with local disk cache (`data/lyrics_cache/`) and offline-only mode. Active lyric lines drive Companion lip-sync and Local Server snapshots.
- **Scrobbling** (`crates/playzi-core/src/scrobbler.rs`): Queues scrobbles in SQLite (`scrobble_queue` table in `db.rs`) for **Last.fm** and **ListenBrainz** with offline retry when `SCROBBLING_ENABLED=true`.
- **Prefetching** (`static/js/player/prefetch.js`): Pre-resolves upcoming queue items according to `QUEUE_PREFETCH_COUNT` and `QUEUE_PREFETCH_DELAY_SECS`.
