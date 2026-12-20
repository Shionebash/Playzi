# P9 · Arquitectura híbrida: WebView2 acotado y núcleo Rust autónomo

**En curso (pivote a estrategia híbrida).** [Hoja de ruta](../performance.md) · [Piloto P9.1 medido](../benchmarks/2026-12-15-win11-p9.md) · [Motores](../media-engine.md) · [Arquitectura](../architecture.md)

## Decisión y aprendizaje de P9.1

El piloto `playzi-native` (Iced 0.13.1 + `tiny-skia`) confirmó que un proceso Rust sin WebView2 logra ~26 MiB en Inicio y ~40 MiB en Música. Sin embargo, al intentar replicar la identidad visual real de Playzi (`static/styles.css`, sombras, iconos vectoriales, animaciones suaves, modo ambiente y compañera 2D), `iced_tiny_skia` evidenció limitaciones visuales graves (sombras rotas por CPU, glifos faltantes y alto coste de reescritura para ~15 vistas).

**Decisión:** conservar la interfaz web de `playzi-desktop` (Tauri v2 + `static/`) para no degradar el diseño, y atacar el consumo de RAM con una **arquitectura híbrida**:
1. **Núcleo Rust autónomo** para reproducción, cola, controles del sistema y servicios de fondo.
2. **Destrucción real de la ventana WebView2 al ir a la bandeja** (cuando es seguro) para bajar la RAM en segundo plano al mínimo y recrearla al abrir la app.
3. **Límites de proceso y perfiles de calidad visual opcionales (`Ligero` / `Equilibrado` / `Alto`)** cuando la ventana está abierta, con contrato anti-fugas.

`crates/playzi-native` queda congelado como referencia experimental del piloto P9.1.

## Fases de la estrategia híbrida

El [recorrido de aceptación propuesto](../recomendaciones.md#primer-recorrido-de-aceptación) reúne cola, restauración, reproducción y diagnóstico.

### H1 · Sesión de reproducción y cola 100% en Rust *(implementado)*
- `PlaybackSessionManager` (`crates/playzi-core/src/playback_session.rs`) mantiene la fuente de verdad de la cola, índice actual, `shuffle`, `repeat` (`none`/`one`/`all`), `autoplay` y contexto (`music`/`video`), expuesta vía `/api/queue/*` y `bootstrap.queueSession`.
- `session_controller` (`crates/playzi-desktop/src/session_controller.rs`) coordina la reproducción autónoma en segundo plano cuando la ventana WebView2 está oculta, suspendida o destruida:
  - Al llegar `eof` desde `libmpv_host` / `p7-audio`, avanza automáticamente la cola (o carga radio de `autoplay`), registra historial en Rust, precarga las siguientes pistas y mantiene actualizados Discord Rich Presence y el servidor local (OBS / control LAN).
  - Enruta los controles de bandeja, atajos globales, teclas multimedia del SO (`OsMediaControls` SMTC/MPRIS) y comandos del control LAN directamente en Rust cuando el WebView2 no está activo.
  - Al reabrir la ventana tras `destroy`, el frontend hidrata la cola y pista activa desde `queueSession` y el evento `queue-session-state`.
- **Aceptación:** con la ventana principal destruida (y audio nativo `libmpv` / `p7-audio` activo), la música sigue avanzando de pista y responden la bandeja, atajos globales, teclas multimedia, Discord y control LAN.

### H2 · Suspensión y destrucción de WebView2 en bandeja
- Extraer la creación de la ventana `main` en `crates/playzi-desktop/src/lib.rs` a una función reutilizable (`ensure_main_window`), inyectando `UI_THEME` y `UI_COLOR` persistidos en Rust antes del primer pintado.
- Mantener vivo el proceso Tauri mediante `RunEvent::ExitRequested { api, .. } => api.prevent_exit()` cuando `tray::is_force_quitting()` es falso.
- Exponer `TRAY_WEBVIEW_MODE` (`suspend` por defecto | `destroy` | `hide`) en Configuración (`WebView2 en bandeja`), siempre protegido cuando hay video embebido activo o reproducción exclusiva del WebView:
  - **Suspender (`suspend`):** oculta la ventana y llama a `ICoreWebView2_3::TrySuspend` (y `Resume()` al reabrir), bajando RAM/CPU y reabriendo en <100 ms sin perder el estado de la vista.
  - **Destruir (`destroy`):** destruye la ventana `main` (`destroy()`) para liberar por completo los procesos `msedgewebview2.exe`, y la recrea al volver a abrir desde la bandeja o atajo.
  - **Solo ocultar (`hide`):** oculta la ventana sin suspender ni destruir WebView2.
- **Aceptación:** entrar y salir de la bandeja 5 veces en ambos modos (`suspend` y `destroy`) sin cerrar la app, preservando tema/color y sin fugas de procesos WebView2.

### H3 · Perfiles de calidad visual y límites anti-fugas en WebView2 *(implementado)*
- Perfiles de calidad en Configuración (`Ligero`, `Equilibrado`, `Alto`, `Personalizado`) respaldados por `PERFORMANCE_PROFILE` y toggles persistidos en Rust (`AMBIENT_LIGHT_ENABLED`, `DYNAMIC_AMBIENT_LIGHT`, `UI_ANIMATIONS_ENABLED`, `DYNAMIC_ALBUM_THEME`, `MASCOT_ENABLED`, inyectados en `ensure_main_window` para sobrevivir a `destroy`):
  - **Ligero (`lite`):** desactiva `.ambient-backdrop`, elimina `backdrop-filter`, minimiza transiciones/animaciones CSS (`body.perf-lite` / `body.no-animations`), descarga de inmediato los sprites del rig 2D (`releaseMascotRigNow`) y limita la precarga a 1.
  - **Equilibrado (`balanced`, *por defecto*):** modo ambiente estático de 0 CPU, compañera 2D con FPS adaptativos (30 FPS reproduciendo / 12 FPS en reposo, DPR ≤ 1.5) y acento dinámico activo.
  - **Alto (`quality`):** 100% de efectos visuales (incluyendo Modo Ambiente dinámico en video) y compañera 2D hasta 60 FPS (DPR ≤ 2).
- Higiene de memoria y procesos en WebView2:
  - Flags base en `WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS`: `--disk-cache-size=67108864`, `--media-cache-size=33554432`, `--disable-features=msWebOOUI,msPdfOOUI,msSmartScreenProtection` (respetando overrides del usuario).
  - Limpieza automática del DOM de vistas inactivas al navegar en `setView()` (conservando `#view-watch` mientras haya reproducción activa) para liberar bitmaps de miniaturas decodificadas.

## Medición y criterio anti-fugas

Medir `playzi-desktop` en tres escenarios:
1. **Segundo plano en bandeja (WebView2 destruido):** validar RAM residente mínima y ausencia de procesos hijos de WebView2 tras cerrar a bandeja.
2. **Ventana abierta en perfil `Ligero` vs `Alto`:** validar que el suelo base se mantiene contenido y que al pasar de `Alto` → `Ligero` la memoria desciende.
3. **Ciclo de estabilidad:** 5 ciclos abrir/destruir ventana + 20 cambios de pista verificando que el Working Set se estabiliza sin fuga progresiva.
