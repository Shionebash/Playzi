# Authentication, Storage & Downloads Flow

> For [native playback experiments](../media-engine.md), verify one history entry per play and session restoration. Keep private session data out of [benchmark summaries](../benchmarks/playback-results.md).

Playzi is **local-first**: all user state, cookies, library metadata, caches, and downloaded media live under the configured `DATA_DIR` and `MEDIA_ROOT`.

## 1. Google / YouTube Music Authentication

Authenticated sessions unlock personalized YouTube Music recommendations, library sync, and higher reliability for restricted/bot-checked streams.

- **Primary flow (System Browser)**: Opens YouTube Music in the user's default browser and extracts/imports cookies (`cookies.rs` + `commands/auth.rs`).
- **Fallback flow (Tauri Auth WebView)**: `open_auth_window` spawns a secondary WebView window (`auth-google`) whose cookies are saved via `save_browser_cookies`.
- **Storage**: Netscape-format cookies are stored under `data/private/` (`cookies_cache.txt`, `playzi_browser_cookies.txt`), or overridden via `COOKIES_FILE` / `COOKIES_BROWSER`.
- **Signing**: `ytmusic.rs` computes `SAPISIDHASH` authorization headers from the `SAPISID` cookie for YouTube Music `WEB_REMIX` InnerTube requests.
- **UI Sync**: Auth changes (`/api/music/auth/refresh`, `/api/music/accounts/select`, `/api/music/logout`, `save_browser_cookies`) emit the `auth-status` Tauri event so all views refresh.

## 2. Persistence Layer (`state.json` + SQLite `db.rs`)

Playzi uses a dual persistence model inside `DATA_DIR`:

1. **`ConfigStore` (`crates/playzi-core/src/config.rs`)**:
   - Reads and atomically writes `.env` at the resolved workspace/app root using `RwLock` + ordered `ENV_KEY_ORDER`.
   - Build-time defaults (`PLAYZI_BUILT_SOCIAL_HUB_URL`, `PLAYZI_BUILT_DISCORD_CLIENT_ID`) can be injected via `build.rs` without committing secrets.
2. **`StateStore` (`crates/playzi-core/src/state.rs`)**:
   - Atomic writes (`.tmp` rename + `.json.bak` backup) to `STATE_FILE` (`data/state.json`) preserving unknown keys via `#[serde(flatten)]`.
   - Stores user profile (`PZ-XXXX-XXXX`, `auth_token`), friends list, collections, channels, playlists, and history summaries.
   - **History pipeline (`crates/playzi-core/src/history.rs`, `POST /api/history`)**:
     - Integrated playback (`engine.js` `loadWebPlayerItem`, dual-deck transitions, and enriched metadata) posts to `POST /api/history` and syncs `state.history` in memory via `playzi:history-updated`; `downloads.rs` routes single/batch entries through `upsert_history_event_in_vec`.
     - `canonical_history_key` normalizes YouTube variants (`watch?v=`, `music.youtube.com`, `youtu.be`, `/shorts/`, `/live/`, `/embed/` → `yt:<id>`), playlist-only URLs (`ytpl:<list_id>`), and normalized URLs/local paths.
     - `add_history_event` deduplicates globally (handling A→B→A), merges missing metadata without overwriting real titles with bare URLs, and caps storage at `MAX_HISTORY_ITEMS = 500`. `list_history` also deduplicates legacy entries on read.
     - Replaying from History resolves `[data-history-play]` by `data-history-id` first and preserves `music`/`audio` vs `video` playback context.
3. **SQLite Database (`crates/playzi-core/src/db.rs`)**:
   - Managed via versioned `schema_migrations`.
   - Core tables:
     - `kv_state` — structured key-value metadata.
     - Migration 2 adds `content_filters` and `channel_preferences` with `profile_id` defaulting to `default`. The catalog remains intact. Undo removes only the selected rule for the active profile. A read-only native client can still open a database that predates migration 2.
     - Migration 3 adds `end_reason` (`'unknown'` default), `profile_id` (`'default'` default), and `duration_secs` (`0` default) to `play_events`, plus `radio_feedback` and `weekly_rediscovery` tables keyed by `profile_id`. Learning pause and reset metadata live in `kv_state` under `radio_learning_paused:<profile>` and `radio_learning_meta:<profile>` so resetting inferred preferences never deletes favorites, playlists, or raw `play_events`.
     - Migration 4 adds `paired_devices(device_id, profile_id, name, role, token_hash, created_at, last_seen, revoked_at)` (`PRIMARY KEY(profile_id, device_id)`) for Playzi Connect v2. Only SHA-256 hashes of per-device `pzc_...` tokens are persisted; revoking a device sets `revoked_at` and immediately closes any active WebSocket.
     - Device-specific gain and ten EQ bands use profile-scoped `output:<profile length>:<profile>:<device>` entries in `kv_state`. The last output is stored separately under `output-selected:<profile>`.
     - `tracks` — normalized track catalog.
     - `play_events` — timestamped playback history powering listening stats (`static/js/views/stats.js`).
     - `playlists` & `playlist_items` — relational playlists.
     - `scrobble_queue` — durable offline retry queue for Last.fm / ListenBrainz.

## 3. Caches & Storage Management

| Directory / File | Managed By | Purpose |
| :--- | :--- | :--- |
| `data/thumbs/` | `thumbs.rs` | Disk cache for YouTube/YTM thumbnails served via `playzi-thumb://` (host allowlist, atomic writes, size pruning) |
| `data/lyrics_cache/` | `lyrics.rs` | Cached LRCLIB responses for offline synced lyrics |
| `data/ytdlp_cache/` | `yt-dlp` | Extractor/signature cache |
| `data/private/` | `cookies.rs` | Netscape cookies and account session caches (never committed) |
| `data/web-player.log` | `player/manager.rs` | Auto-rotated (1 MiB) stream resolution diagnostic log |
| `media/` | `downloads.rs` | User-downloaded audio (`opus`/`mp3`/`m4a`) and video files |

- `GET /api/storage/stats` and `POST /api/storage/clear` (`storage_stats.rs`) compute disk usage and let users clear cache targets safely.

## 4. Downloads, Playlist Import & AutoSync

- **Downloads (`crates/playzi-core/src/downloads.rs`)**: Bounded concurrency (`tokio::sync::Semaphore`, `DEFAULT_MAX_CONCURRENT_DOWNLOADS`) executing `yt-dlp` + `ffmpeg`. Supports single items, playlist batches, individual/batch cancellation (`/api/downloads/{id}/cancel`, `/api/downloads/batch/{batchId}/cancel`), and real-time `download-progress` Tauri events.
- **Playlist Import (`crates/playzi-core/src/playlist_import.rs` + `static/js/views/import_modal.js`)**: Imports external playlists into local Playzi playlists.
- **AutoSync (`crates/playzi-core/src/autosync.rs`)**: Background Tokio scheduler with non-overlapping locks and retry backoff that periodically refreshes subscribed channels/sections and emits `sync-status` events.
