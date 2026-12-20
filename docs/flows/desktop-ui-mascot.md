# Desktop Shell, Local Server, UI & 2D Mascot Flow

> [Performance roadmap](../performance.md) tracks the rig, queue and tray experiments. Use [I1, C1, Q1 and T1](../runbooks/playback-benchmarks.md) to measure each surface independently.

## 1. Tauri v2 Desktop Shell (`crates/playzi-desktop/`)

- **Startup (`src/lib.rs`)**:
  - Configures WebView2 GPU flags (`HARDWARE_ACCELERATION`, `WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS`).
  - Initializes `AppRuntime` (`src/runtime.rs`), registers `playzi-thumb://` and `playzi-stream://` async URI protocols, starts `deeplink.rs` listener, initializes System Tray and global shortcuts (`src/tray.rs`), attaches OS media controls (`src/media_controls.rs`), and schedules a startup release check (`src/updater.rs`, skipped in dev-isolated mode or when `PLAYZI_DISABLE_AUTO_UPDATE=true`).
  - Window close intercepts `CloseRequested`: hides to tray when `MINIMIZE_TO_TRAY=true`, otherwise runs `tray::request_graceful_quit` (shutting down `yt-worker`, MPV, and background tasks cleanly).
- **IPC Commands (`src/commands/`)**:
  - `api_request` dispatches REST-like `/api/*` calls through `commands/router.rs` → `routes_catalog.rs`, `routes_music.rs`, `routes_realtime.rs`, `routes_phase4.rs`, and dynamic routes.
  - Dedicated Tauri commands: `get_bootstrap`, `get_state_summary`, `open_auth_window`, `open_external_url`, `save_browser_cookies`, `player_status`, `player_control`, `get_main_window_hwnd`, `set_pip_mode`, `toggle_companion_window`, `set_companion_click_through`, `get_update_status`, `check_for_updates`, `install_update`, `take_pending_deeplink`.
- **Tauri Events pushed to Frontend (`static/js/events.js`)**:
  - `download-progress`, `sync-status`, `player-state`, `party-state`, `social-state`, `discord-state`, `local-server-status`, `local-server-command`, `auth-status`, `update-status`, `playzi-deeplink`.

## 2. Local Server: LAN Web Remote & OBS Overlays (`crates/playzi-core/src/local_server.rs`)

Controlled by `LOCAL_SERVER_ENABLED`, `LOCAL_SERVER_PORT`, and `LOCAL_SERVER_LAN_ENABLED`. Runs a lightweight embedded HTTP + WebSocket server exposing:

| Route | Purpose |
| :--- | :--- |
| `GET /` or `GET /remote` | Mobile/LAN Web Remote control UI (`local_server_pages.rs`) |
| `GET /obs/overlay` | OBS Browser Source for live Now Playing card + synced lyrics |
| `GET /obs/mascot` | OBS Browser Source for the audio-reactive 2D Mascot (`mascot_rig.js` + `/assets/mascot-rig/*`) |
| `GET /ws` | Live WebSocket stream broadcasting `NowPlayingSnapshot` (metadata, audio FFT bands, lyrics, mascot mood/reactions, queue) |
| `GET /api/now-playing` | JSON snapshot of current playback |
| `POST /api/remote/command` | Sends remote playback/queue actions (`local-server-command` event to main UI) |
| `GET /api/remote/search` | Search YouTube from the LAN remote |
| `GET /health` | Health check |

## 3. Modular Frontend (`static/`)

`crates/playzi-desktop/build.rs` syncs `static/` into the Tauri bundle at build time.
- **Core shell**: `static/index.html`, `static/styles.css`, `static/playzi-theme-init.js`, `static/js/main.js`, `static/js/api.js` (bridges to `window.__TAURI__.core.invoke`), `static/js/state.js`, `static/js/events.js`, `static/js/theme.js` (light/dark, ambient light, dynamic OKLCH accent from album art), `static/js/qr.js`.
- **Views (`static/js/views/`)**: `home.js`, `library.js`, `channels.js`, `stats.js`, `modals.js`, `import_modal.js`, `command_palette.js`, `update_modal.js`.
- **Toolbar & Home polish (Round 2)**:
  - The top toolbar replaces the redundant `Sesión` button (still accessible via the left sidebar with `#partyBadge`) with `#toolbarUpdateBtn` (`UI_ICONS.update(16)`, hidden when `!IS_TAURI`) synchronized by `syncToolbarUpdateButton(status)`.
  - `home.js` renders **Continuar** with stacked `.continue-card` tiles (`continueCard(item)`), filtering out non-playable entries (`action === "import"` and playlist-only URLs without a `video_id`) and deduplicating by canonical key (`dedupeHistoryItems`).
  - The Companion v2 preview card resolves `preview.png` through `companionPackBaseUrl("default")` (relative to `import.meta.url`, avoiding broken `/static/` paths in Tauri `dist/`), styles the active pill via `.badge`, and keeps the disabled `En uso` button WCAG AA legible.
  - Duotone icon contrast on accent buttons (`.btn-primary`, `.music-btn--play`, `.mini-btn--play`, `.pz-seg-btn.is-active`, `.toolbar-update-btn.is-available`) targets `[fill="var(--accent)"]` / `[stroke="var(--accent)"]` specifically; accordions use `UI_ICONS.chevronDown(16)` with rounded hover corners across `<1680px` and `>=1680px`.
- **Feature controllers**: `auth.js`, `party.js`, `local_server.js`.

### Content and focus

- Home, Search and Recommendations send candidate metadata to `POST /api/content/filter`. Rust returns visible indices and `hidden_count`. Views slice the result before building cards or requesting thumbnails. Search and recommendation loaders can follow up to two additional continuations. Subscriptions, history and the current queue keep their original entries.
- Filters apply silently on every render. **Más → Ocultar canal de recomendaciones** adds an ID rule for Home and Recommendations. **Deshacer** is available from the toast and later in **Ajustes → Contenido**.
- **Concentración** toggles the `watch-focus` class and stops the mascot timer and rig. Existing sidebar collapse states, theater mode, subtitles and play controls stay mounted. Leaving focus resumes the mascot only when enabled. Neither action changes the room or player session.

## 4. 2D Interactive Mascot & Floating Companion Window

- **Source assets**: `compañera assets/` contains `mascot-rig/playzi-mascot.psd`, raw generation passes (`raw-passes/`), sliced PNG layers (`layers/01_*.png` .. `20_*.png`), `manifest.json`, and an interactive tuning tool (`mascot-editor.html` + `mascot_editor.js`).
- **Layer build script**: `scripts/build_mascot_layers.py` processes/exports mascot rig layers for runtime consumption in `static/assets/mascot-rig/`.
- **Runtime rig**: `static/js/player/mascot_rig.js` + `static/js/player/mascot.js` drive natural expressions, audio-reactive motion (`bass`/`mid`/`high`/`energy`), synced lyric lip-sync, and Watch Party reactions.
- **Floating Desktop Companion**: `toggle_companion_window` opens `static/companion.html` (`static/js/companion.js`) as a transparent always-on-top window with optional click-through (`set_companion_click_through`), synced with live playback and lyrics.
- **Desktop packaging**: [mascot_assets.rs](../../crates/playzi-desktop/mascot_assets.rs) trims transparent margins in the generated `dist` copies. Each optional `crop` stores left, top, width, height, original width and original height. All pivots, split transforms and masks still use the full editor coordinate system.
- **Runtime lifecycle**: each document shares one cache across visible controllers. Intersection and document visibility suspend rendering. The last inactive bust controller schedules cache eviction after 15 seconds. Full editor previews retain calibration. Active motion targets up to 60 FPS, idle or reduced motion up to 15. The integrated music GIF removes its source while collapsed, hidden, disabled or in PiP. See [P1 measurements](../benchmarks/2026-12-15-win11-p1.md).
- **Companion v2 (Phase 6)**:
  - **Appearance packs**: validated ZIP/directory packs stored under `<data_dir>/companion_packs/<pack_id>/` and served via `playzi-companion://` (`http://playzi-companion.localhost/` on Windows WebView2). Managed through `/api/companion/*` (`routes_companion.rs`) with strict path traversal, symlink, script/binary extension, magic-byte/dimension (`<= 2048 px`), and bounded decompression (`<= 24 MiB`) checks.
  - **Reactions & accessibility**: `static/js/player/mascot_reactions.js` (`MascotReactionScheduler`) maps `play`, `pause`, `favorite`, `track_change`, `queue_end`, `party_reaction`, and `click` with configurable cooldown (`250..=10000 ms`), `reducedMotion`, `maxFps` cap, and immediate suspension when entering **Concentración**.
  - **Multimonitor placement**: `commands/mod.rs` persists position, size, and clamped scale (`0.7..=1.8`) per monitor ID in SQLite `kv_state` (`companion_settings:default`) and relocates the floating window back onto the primary monitor if the previous monitor is disconnected.
  - **Native rhythm bridge**: `p7.rs` computes real PCM `bass`/`mid`/`high`/`energy` (`mode: "bands"`) aligned with the playback sink, while `libmpv_host.rs` reads optional `af-metadata/astats` (`mode: "energy"`) without mutating the `af` EQ chain; unavailable telemetry degrades cleanly to `idle`.
