# Playzi Internal Documentation

Internal engineering reference for **Playzi** (`v1.5.x`, Rust + Tauri v2 desktop app, Discord Bot/Activity, and Vercel Hub).

> For end-user installation and feature overview, see the root [README.md](../README.md).
> For mandatory versioning and agent rules, see [AGENTS.md](../AGENTS.md).

## Documentation Map

**[Release 1.5.3](release-1.5.3.md)** — Regresiones, instalador de Windows y actualización.

**[Estabilidad y rendimiento del reproductor](estabilidad-reproductor.md)** — Motores, recuperación, mini y pruebas.

**[Fase 2 · Consumo real en Windows](benchmarks/fase2-consumo.md)** — CPU, memoria privada y GPU de Playzi con libmpv y comparación de caché.

**[Live2D y WebView2](benchmarks/live2d-webview2.md)** — CPU, RAM, GPU y fotogramas con la ventana visible, minimizada y restaurada.

**[Uso combinado y memoria](benchmarks/uso-combinado.md)** — Música, vídeo 1080p y 4K con Live2D, mascota flotante y ciclos de apertura y cierre.

**[4K a pantalla completa y VRAM](benchmarks/4k-pantalla-completa.md)** — Decodificación D3D11VA, mascota flotante y evolución de la memoria durante la reproducción.

**[Asistente de Playzi](asistente.md)** — Contrato, resolución de canales, filtros y pruebas.

**[Recomendaciones de producto](recomendaciones.md)** — Ejemplos de uso, prioridades y pruebas para el reproductor, la biblioteca, Connect, la compañera y el diagnóstico.

**[Hoja de ruta técnica de recomendaciones](roadmap-recomendaciones.md)** — Plan incremental (Fases 1A–6), contraste contra código real, invariantes de flujos protegidos, contratos base y puertas de verificación.

**[Plan de pulido de UI e iconos duotono](ui-polish-plan.md)** — Ronda 1 completada (Radio inteligente compacta, Configuración en pestañas, preview e iconos SVG duotono) y **Ronda 2 planificada** (correcciones visuales de contraste/tamaño/hover, botón Actualizar en barra superior e historial canónico).

**P9 en curso** — [Sustitución de WebView2 en escritorio](runbooks/p9-native.md).

**P8 cerrado** — [Video libmpv, memoria y carga](runbooks/p8-video.md).

**P7 cerrado** — [Audio en Rust](runbooks/p7-audio.md).

**P6.5 cerrado** — [Procedimiento para medir WebView2 y libmpv en condiciones equivalentes](runbooks/p65-webview.md).

Para iniciar las pruebas de reproducción, seguir la [hoja de ruta](performance.md), ejecutar la [línea base de Windows](runbooks/playback-benchmarks.md) y copiar la [ficha por serie](benchmarks/playback-results.md). El [diseño experimental](media-engine.md) distingue MPV externo, libmpv integrado y audio en Rust.

| Document | Purpose |
| :--- | :--- |
| [architecture.md](architecture.md) | High-level system map: subsystems, processes, ports, IPC, and protocols |
| [flows/playback-and-audio.md](flows/playback-and-audio.md) | 3-tier stream resolution, `playzi-stream://` proxy, WebView DSP vs MPV/VLC, SponsorBlock, Lyrics, Scrobbling |
| [flows/auth-and-storage.md](flows/auth-and-storage.md) | Google/YouTube auth, Netscape cookies, SQLite (`db.rs`) & `state.json`, caches, downloads |
| [flows/party-social-discord.md](flows/party-social-discord.md) | Watch Party, Social Hub (`vercel-hub`), Discord IPC Rich Presence, Discord Bot, and Discord Activity bridge |
| [flows/desktop-ui-mascot.md](flows/desktop-ui-mascot.md) | Tauri v2 shell, IPC router & events, tray, deeplinks, Local Server (LAN Remote + OBS), modular UI, and 2D Mascot |
| [flows/release-and-updates.md](flows/release-and-updates.md) | 0–9 version rollover, `bump-version`, `yt-worker` bundling, GitHub Actions NSIS build/signing, and in-app updater |
| [runbooks/local-dev.md](runbooks/local-dev.md) | Running each subsystem locally (isolated Desktop dev, Discord Bot, Vercel Hub, `yt-worker`, Mascot editor) |
| [runbooks/env-reference.md](runbooks/env-reference.md) | Complete `.env` variable reference synced with `crates/playzi-core/src/config.rs` |
| [archive/RUST_MIGRATION_ROADMAP.md](archive/RUST_MIGRATION_ROADMAP.md) | Historical record of the completed Python → Rust migration (Phases 0–4) |

## Repository Status & Source of Truth

| Path | Status | Role / Notes |
| :--- | :--- | :--- |
| `crates/playzi-core/` | **Active (Core)** | Shared Rust domain logic, persistence, network clients, player, party, social, local server |
| `crates/playzi-desktop/` | **Active (Primary App)** | Tauri v2 desktop shell, IPC router, URI protocols, tray, deeplinks, SMTC/MPRIS, NSIS installer |
| `crates/playzi-discord-bot/` | **Active** | Standalone Discord voice bot (Serenity + Poise + Songbird) + local Activity server + Hub bridge |
| `static/` | **Active** | Embedded frontend (HTML/CSS/modular ES JS) synced into `crates/playzi-desktop` at build time |
| `yt-worker/` | **Active** | Persistent Node.js worker (`youtubei.js` + `bgutils-js`) used as Tier 2 stream resolver |
| `vercel-hub/` | **Active (Primary Hub)** | Production Serverless HTTP Hub (Friends, Watch Party relay, Discord Activity hosting & bridge) |
| `compañera assets/` | **Active (Design Assets)** | Source PSD, raw passes, layer PNGs, and `mascot-editor.html` for the 2D Companion rig |
| `scripts/` | **Mixed** | Active: `bump-version.*`, `build_mascot_layers.py`, `windows/dev.ps1 -Desktop`. Legacy: Python server scripts (`run.*`, `setup.*`, `stop.*`) |
| `cloudflare-hub/` | **Unused / Inactive** | Legacy Cloudflare Workers + Durable Objects WS hub; replaced in production by `vercel-hub/` |
| `docs/archive/` | **Archived** | Completed historical plans kept for reference only |
