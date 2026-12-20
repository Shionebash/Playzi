# Playzi Workspace Rules

## Versioning Policy (Mandatory)
- **Do NOT increment the app version on local code, UI, or configuration edits.** Keep the version unchanged while developing or iterating locally.
- **Only increment the app version when preparing to push/publish changes to the repository (release/push)** — or when the user explicitly requests a version bump — using the 0–9 patch rollover scheme: `x.y.0` through `x.y.9`, and after `x.y.9` the next bump rolls over to `x.(y+1).0` (e.g. `1.5.0` → ... → `1.5.9` → `1.6.0` → ...), unless the user explicitly specifies a target version (e.g. `1.5.0` or `2.0.0`).
- Always use the version bump script so all manifests stay in sync (`Cargo.toml`, `crates/playzi-desktop/tauri.conf.json`, `Cargo.lock`, and `vercel-hub/public/activity/app.js`):
  - Default bump on release/push (`x.y.(z+1)`, or `x.(y+1).0` when `z >= 9`):
    - Windows: `powershell -ExecutionPolicy Bypass -File scripts/bump-version.ps1`
    - Linux/macOS: `sh scripts/bump-version.sh`
  - Specific version requested by user:
    - Windows: `powershell -ExecutionPolicy Bypass -File scripts/bump-version.ps1 <X.Y.Z>`
    - Linux/macOS: `sh scripts/bump-version.sh <X.Y.Z>`
  - Check alignment without bumping:
    - Windows: `powershell -ExecutionPolicy Bypass -File scripts/bump-version.ps1 -Check`
    - Linux/macOS: `sh scripts/bump-version.sh --check`
- Do not bump the version more than once for a single release/push.
- `.githooks/pre-commit` (optional, enable with `git config core.hooksPath .githooks`) does **not** auto-bump on local commits; it only syncs manifests if `Cargo.toml`/`tauri.conf.json` was manually edited and verifies version alignment (`--check`).
