# Release, Versioning & Auto-Update Flow

> Before distributing a [new playback engine](../media-engine.md), record dependency provenance, licensing, clean installation and rollback tests in the [decision record](../benchmarks/playback-results.md).

## 1. Versioning Policy (Mandatory — see `AGENTS.md`)

- **Never bump versions during local development.** Only bump once when preparing a push/release (or when explicitly requested).
- **0–9 Patch Rollover Scheme**: `x.y.0` through `x.y.9`, rolling over to `x.(y+1).0` after `x.y.9` (e.g., `1.5.9` → `1.6.0`). Enforced by CI in `.github/workflows/release.yml`.
- **Single source of truth sync**: Always use the bump script so all 4 files stay aligned:
  1. `Cargo.toml` (`[workspace.package].version`)
  2. `crates/playzi-desktop/tauri.conf.json`
  3. `Cargo.lock`
  4. `vercel-hub/public/activity/app.js`

```powershell
# Default bump on release (0-9 rollover)
powershell -ExecutionPolicy Bypass -File scripts/bump-version.ps1

# Explicit version
powershell -ExecutionPolicy Bypass -File scripts/bump-version.ps1 1.6.0

# Verify alignment without bumping
powershell -ExecutionPolicy Bypass -File scripts/bump-version.ps1 -Check
```

Optional pre-commit guard (`git config core.hooksPath .githooks`) runs `.githooks/pre-commit`, which checks version alignment without auto-bumping on local commits.

## 2. CI Build & Signing Pipeline (`.github/workflows/release.yml`)

Triggered on pushing a `v*` tag or manual `workflow_dispatch` on `windows-latest`:

1. Installs Rust stable + Node.js 24.
2. Runs `npm ci --omit=dev` inside `yt-worker/` so production dependencies (`youtubei.js`, `bgutils-js`, `jsdom`) are bundled with the desktop build.
3. Validates manifest alignment (`scripts/bump-version.ps1 -Check`), verifies `0 <= patch <= 9`, and asserts that the Git tag `v<X.Y.Z>` matches `Cargo.toml`.
4. Runs `cargo test --workspace`.
5. Optionally imports a PFX signing certificate (`WINDOWS_CERTIFICATE` / `WINDOWS_CERTIFICATE_PASSWORD`) or uses Azure Trusted Signing (`AZURE_SIGNING_*`).
6. Builds the Windows NSIS installer via `@tauri-apps/cli@2 build --bundles nsis` (integrating `crates/playzi-desktop/nsis/hooks.nsh` and `install-deps.ps1` for automatic `yt-dlp`, `ffmpeg`, and optional `mpv`/`vlc` setup).
7. Publishes `target/release/bundle/nsis/Playzi_<version>_x64-setup.exe` to GitHub Releases.

## 3. In-App Auto-Updater (`crates/playzi-core/src/updater.rs` + `crates/playzi-desktop/src/updater.rs`)

- 5 seconds after startup (unless in dev-isolated mode or `PLAYZI_DISABLE_AUTO_UPDATE=true`), `DesktopUpdater` queries `https://api.github.com/repos/Shionebash/Playzi/releases/latest`.
- Compares semver against the running binary and emits `update-status` to the frontend.
- `static/js/views/update_modal.js` presents an informative update modal (release notes, version diff, progress) and lets the user trigger `/api/update/check` and `/api/update/install` before downloading and executing the NSIS installer.
- Alongside the panel in Configuración → Sistema, the top toolbar exposes `#toolbarUpdateBtn` (hidden when `!IS_TAURI`), kept in sync by `syncToolbarUpdateButton(status)` on startup, manual checks, and `update-status` events (`idle`/`up-to-date`, `checking`, `available` badge + modal trigger, `downloading` progress, `installing`, `error`).
