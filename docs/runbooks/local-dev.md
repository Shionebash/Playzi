# Local Development Runbook

> For comparable Windows measurements, use the [playback benchmark runbook](playback-benchmarks.md) and its isolated optimized build.

## Prerequisites

- **Rust** (stable toolchain, edition 2024)
- **Node.js 24+** (for `yt-worker`, `@tauri-apps/cli@2`, and `vercel-hub`)
- **`yt-dlp`** and **`ffmpeg`** on `PATH` (or configured in `.env`)
- **Optional**: `mpv` or `vlc` for external playback; `Python 3` only if running `scripts/build_mascot_layers.py`

## 1. One-Time Setup for `yt-worker`

Install production dependencies for the Tier 2 stream resolver worker before running or bundling Desktop:

```powershell
cd yt-worker
npm ci --omit=dev
```

## 2. Running Playzi Desktop (Recommended: Isolated Dev Mode)

Use the isolated desktop script so development never touches your installed Playzi profile or `data/state.json`:

```powershell
powershell -ExecutionPolicy Bypass -File scripts/windows/dev.ps1 -Desktop
```

What `-Desktop` does:
- Uses `com.playzi.desktop.dev` (`crates/playzi-desktop/tauri.dev.conf.json`) with an isolated WebView2 profile.
- Sets `PLAYZI_ROOT=e:\playzi\data-dev-desktop` and copies your freshest cookies (read-only) + seeds `state.json` once.
- Skips global media hotkeys and startup auto-update checks (`dev_isolated`).
- Pass `-FreshSession` to start without copying existing cookies.

Direct Cargo run (uses workspace root `.env` and `data/`):

```powershell
cargo run -p playzi-desktop
```

## 3. Running Tests

```powershell
cargo test --workspace
```

## 4. Building the Windows NSIS Installer Locally

```powershell
cd yt-worker
npm ci --omit=dev
cd ..\crates\playzi-desktop
npx @tauri-apps/cli@2 build --bundles nsis
```

Output: `target/release/bundle/nsis/Playzi_<version>_x64-setup.exe`.

## 5. Running `vercel-hub` (Primary Online Hub + Discord Activity)

```powershell
cd vercel-hub
npx vercel dev
```

For production deployment and Turso/Discord env setup, see [vercel-hub/README.md](../../vercel-hub/README.md).

## 6. Running `playzi-discord-bot`

Ensure `DISCORD_BOT_TOKEN`, `DISCORD_CLIENT_ID`, `DISCORD_CLIENT_SECRET`, and `SOCIAL_HUB_URL` (or `DISCORD_ACTIVITY_BRIDGE_URL`) are set in `.env`, then:

```powershell
cargo run -p playzi-discord-bot
```

Set `DISCORD_BOT_GUILD_ID` during development for instant guild slash-command registration (global registration takes longer to propagate).

## 7. Editing 2D Mascot Assets

- Open `compañera assets/mascot-editor.html` in a browser to preview and tune rig layer offsets/expressions.
- After updating PSD/raw layers, regenerate runtime layers with:

```powershell
python scripts/build_mascot_layers.py
```
