# Playzi · Hoja de ruta técnica y segura de recomendaciones

[Índice](README.md) · [Recomendaciones de producto](recomendaciones.md) · [Rendimiento](performance.md) · [Arquitectura](architecture.md) · [P9 Nativo](runbooks/p9-native.md)

Documento vivo de ejecución incremental para implementar las mejoras de [recomendaciones.md](recomendaciones.md) sobre **Playzi v1.5.x** sin romper flujos existentes ni introducir regresiones de memoria, red o persistencia.

> **Regla de oro:** toda regla de negocio y persistencia vive en `crates/playzi-core`. Tanto la interfaz Tauri/WebView2 (`static/js`) como el piloto nativo (`crates/playzi-native`) consumen el mismo estado y envían acciones, evitando lógica duplicada.

---

## 1. Estado de progreso

| Fase | Alcance | Estado | Verificación |
| :--- | :--- | :--- | :--- |
| **Fase 0** | Auditoría contra código real, contratos base y documentación de salvaguardas | **Completada** | Revisión documental y mapa de flujos |
| **Fase 1A** | «Continuar donde lo dejaste» (persistencia de sesión + tarjeta en Inicio) | **Implementada** *(pendiente prueba manual en app)* | `cargo test -p playzi-core` (106/106), `cargo check -p playzi-desktop --tests`, `node --test` (5/5) |
| **Fase 1B** | Panel de diagnóstico unificado + informe depurado sanitizado | **Implementada** *(pendiente prueba manual en app)* | `cargo test -p playzi-core` (108/108), `cargo check -p playzi-desktop --tests`, `node --test` (5/5) |
| **Fase 2** | Filtros de contenido, Modo Concentración y preferencias por canal | **Implementada** *(pendiente completar aceptación manual en WebView2)* | `cargo test` (120 core, 8 desktop, 1 nativo), `node --test` (6). Reinicio, relleno y Deshacer verificados en SQLite y router. |
| **Fase 3** | Reproductor avanzado sobre `EngineCapabilities` (`libmpv` + salida de audio) | **Implementada** *(pendiente aceptación con hardware y WebView2)* | 125 pruebas del núcleo, 8 de escritorio y 10 de Node. DLL real con salida nula y desconexión simulada |
| **Fase 4** | Radio local determinista y Redescubrimiento semanal | **Implementada** *(pendiente aceptación manual en WebView2)* | `cargo test` (131 core, 9 desktop, 1 nativo), `node --test` (12/12). Migración v3 aditiva, `end_reason` y estabilidad semanal verificados. |
| **Fase 5** | Playzi Connect v2 (dispositivos revocables, idempotencia y transferencia) | **Implementada** *(pendiente aceptación manual en app/LAN)* | `cargo test` (140 core, 10 desktop, 1 nativo), `node --test` (13/13). Migración v4 aditiva, emparejamiento, roles, LRU `command_id`, transferencia en 2 fases y descubrimiento LAN opcional verificados. |
| **Fase 6** | Compañera interactiva v2 (apariencias, paquetes, multimonitor, audio nativo) | **Implementada** *(pendiente prueba manual de 10 aperturas y cambio de monitor en WebView2)* | `cargo test` (147 core, 11 desktop, 1 nativo), `cargo check -p playzi-desktop --features p7-audio --tests`, `node --test` (16/16), `bump-version.ps1 -Check` (`1.5.0`). Paquetes ZIP/directorio validados (`playzi-companion://`), reacciones con cooldown, accesibilidad, multimonitor y puente de ritmo nativo (`p7` bandas PCM / `libmpv` `astats` opcional). |

> **Pulido de UI (v1.5.0):** ver [ui-polish-plan.md](ui-polish-plan.md). **Ronda 1 verificada** (Radio inteligente compacta, Configuración en 5 pestañas, preview `preview.png` e iconos SVG duotono; `playzi-core` 149/149, `playzi-desktop` 11/11, `p7-audio` OK, `node --test` 22/22, `bump-version.ps1 -Check` `1.5.0`). **Ronda 2 verificada** (contraste/dimensionado de iconos, hover redondeado, botón Actualizar en barra superior reemplazando Sesión redundante, tarjeta Compañera e historial canónico con `POST /api/history` y tope unificado `MAX_HISTORY = 500`; `playzi-core` **153/153**, `playzi-desktop` **12/12**, `p7-audio` **OK**, `node --test` **26/26** en 10 suites, `bump-version.ps1 -Check` **`1.5.0`**; pendiente solo revisión visual manual en WebView2).

---

## 2. Flujos protegidos e invariantes (no romper)

Antes de modificar cualquier módulo, verificar que la fase respeta estas invariantes de los flujos actuales:

| Flujo / Garantía | Referencia | Invariante obligatorio |
| :--- | :--- | :--- |
| **Sesión en bandeja y SMTC/MPRIS** | [session_controller.rs](../crates/playzi-desktop/src/session_controller.rs), [tray.rs](../crates/playzi-desktop/src/tray.rs) | La cola y los controles de sistema siguen funcionando con la ventana WebView2 oculta o suspendida; restaurar desde bandeja nunca reinicia ni duplica la pista activa. |
| **Watch Party y Social Hub** | [flows/party-social-discord.md](flows/party-social-discord.md), `crates/playzi-core/src/party/` | Cambiar de modo (solo audio, concentración, filtros) o reanudar sesión local no emite eventos espurios a salas activas ni altera permisos de anfitrión/invitado. |
| **Discord Rich Presence** | [discord.rs](../crates/playzi-core/src/discord.rs) | Una transición de pista actualiza la presencia una sola vez; no emitir presencia al cargar una instantánea pausada tras arranque en frío. |
| **Audio Web existente (EQ, DSP, Dual-Deck)** | [audio.js](../static/js/player/audio.js), [equalizer.js](../static/js/player/equalizer.js), [dsp.js](../static/js/player/dsp.js) | Preservar `crossfadeSecs`, `gaplessEnabled`, normalización de volumen y analizador de niveles de la compañera sin crear fugas de `AudioContext`. |
| **Presupuestos P1–P8** | [performance.md](performance.md) | Mantener: recorte/liberación de rig (P1), listas virtualizadas (P2), `_teardownMediaSurface` y reaper de 5 min de `yt_worker` (P3), límites 16/48 MiB del proxy (P4), políticas de bandeja y solo audio (P5), rangos/caché acotada en `libmpv` (P6–P8). |
| **Persistencia SQLite y `state.json`** | [db.rs](../crates/playzi-core/src/db.rs), [flows/auth-and-storage.md](flows/auth-and-storage.md) | Todas las migraciones SQLite son **aditivas** (nuevas tablas o columnas `ALTER TABLE ... DEFAULT ...`), numeradas en `schema_migrations`, sin borrar ni romper perfiles/datos existentes. |
| **Servidor local LAN** | [local_server.rs](../crates/playzi-core/src/local_server.rs) | Mantener compatibilidad con el control remoto existente (`NowPlayingSnapshot`, WebSocket y acciones actuales) mientras se evoluciona a emparejamiento por dispositivo. |
| **Versionado** | [AGENTS.md](../AGENTS.md) | **No incrementar** versión en iteraciones locales; usar `bump-version` únicamente al preparar publicación/push. |

---

## 3. Contratos transversales (diseño antes de codificar)

Para evitar refactorizaciones encadenadas entre fases, fijamos 4 contratos comunes desde el principio:

1. **Identificador de perfil (`profile_id`):**
   - Todas las claves nuevas en `kv_state` y columnas nuevas en SQLite llevan `profile_id TEXT NOT NULL DEFAULT 'default'`.
   - Hoy opera con `"default"` (sin obligar a construir gestión multi-perfil todavía), pero deja toda la persistencia lista para perfiles separados sin migrar datos de nuevo.
2. **Matriz de capacidades por motor (`EngineCapabilities`):**
   - Struct en `playzi-core` que describe qué soporta el motor activo (`webview`, `libmpv`, `rust_audio`, `external_mpv`):
     - `audio_device_selection`, `per_device_eq`, `gapless`, `crossfade`, `audio_tracks`, `subtitles`, `av_sync_offset`, `screenshot`, `frame_step`, `audio_levels_fft`.
   - Las vistas consultan este contrato y habilitan solo controles soportados, sin condicionales frágiles repartidos por el frontend.
3. **Política de privacidad en diagnóstico y transferencia:**
   - Ningún informe de diagnóstico ni mensaje de Connect puede incluir rutas del sistema de archivos del usuario, cookies, tokens de autenticación, `lastfm`/`listenbrainz` secrets ni URLs firmadas completas de GoogleVideo.
4. **Puerta de verificación obligatoria por fase:**
   - Antes de cerrar cualquier fase:
     - `cargo test -p playzi-core`
     - `cargo test -p playzi-desktop` (si se tocó desktop/router)
     - `node --test tests/virtual_list.test.mjs tests/mascot_rig.test.mjs tests/companion.test.mjs` (si se tocó JS/mascot/cola)
     - Prueba manual de aceptación definida en la fase + actualización de los flujos en `docs/flows/`.

---

## 4. Plan paso a paso por fases

### Fase 1A · «Continuar donde lo dejaste» (Sesión persistente)

- **Base existente a reutilizar:**
  - `PlaybackSessionManager` y `PlaybackSessionSnapshot` en [playback_session.rs](../crates/playzi-core/src/playback_session.rs).
  - Tabla `kv_state` en [db.rs](../crates/playzi-core/src/db.rs#L161-L165).
  - Tarjeta/secciones de Inicio en [home.js](../static/js/views/home.js).
- **Cambios concretos:**
  1. **Core (`playzi-core`):** definir `PersistedSessionSnapshot` (versión de esquema, `profile_id`, `queue`, `index`, `position_secs`, `playback_rate`, `audio_only`, `shuffle`, `repeat`, `source_context`, `saved_at`). Guardar en `kv_state` bajo `session_snapshot:<profile_id>` con escritura atómica.
  2. **Desktop (`playzi-desktop`):**
     - Actualizar posición/velocidad al pausar, cambiar de pista, cerrar ventana/salir y periódicamente (cada ~10–15 s durante reproducción activa, con debounce para no saturar SQLite).
     - Exponer rutas IPC: `GET /api/session/persisted`, `POST /api/session/resume`, `POST /api/session/discard`.
     - **Distinción crítica:** al reabrir desde la bandeja, consultar `PlaybackSessionManager::snapshot()` (sesión viva). Solo mostrar la instantánea persistida cuando la sesión en memoria está vacía (arranque en frío) y **nunca** emitir sonido hasta que el usuario pulse *Reanudar*.
  3. **UI (`static/js/views/home.js`, `engine.js`):**
     - Tarjeta compacta en Inicio con portada, título, tiempo restante y botones **Reanudar** / **Descartar**.
     - Al reanudar, resolver URLs frescas; si la pista actual ya no existe, ofrecer saltarla manteniendo el resto de la cola.
     - Marcar la reanudación con bandera `isResume` para que [history.rs](../crates/playzi-core/src/history.rs) y [stats.js](../static/js/views/stats.js) no generen una entrada duplicada.
- **Riesgos y mitigación:**
  - *Riesgo:* sobrescribir la instantánea persistida con una cola vacía al arrancar.
  - *Mitigación:* no persistir nunca un estado vacío automáticamente; solo limpiar `kv_state` cuando el usuario pulsa *Descartar* o limpia la cola explícitamente.
- **Verificación:**
  - Tests unitarios de serialización, carga de esquema corrupto/antiguo (fallback limpio) y no sobrescritura con vacío.
  - Prueba de aceptación: cerrar en minuto 12 con 2 pistas pendientes → abrir sin red (debe mostrarse la tarjeta y la cola) → recuperar red → pulsar Reanudar → verificar posición y que el historial no se duplica.
- **Reversión segura:** desactivar lectura de `session_snapshot:*` en `/api/session/persisted` deja el arranque idéntico al actual sin afectar tablas.

---

### Fase 1B · Panel de diagnóstico unificado

- **Base existente a reutilizar:**
  - `LibmpvStatePayload` ([libmpv_host.rs](../crates/playzi-desktop/src/libmpv_host.rs#L82-L102)).
  - `/api/player/proxy-metrics` ([routes_realtime.rs](../crates/playzi-desktop/src/commands/routes_realtime.rs#L104)).
  - `storage_stats.rs` y `yt_worker.rs`.
- **Cambios concretos:**
  1. **Core/Desktop:** añadir `PlaybackTimings` por reproducción activa (inicio de solicitud, resolución de fuente + tier usado, primera respuesta HTTP, inicio del decodificador, primer avance de reloj y primer cuadro real si el motor lo reporta) más motivo de fallback de motor/códec.
  2. **Endpoint bajo demanda:** `GET /api/diagnostics/snapshot?includeProcesses=1`. El muestreo de procesos (RAM residente, compromiso privado, CPU, GPU por grupo) solo se ejecuta cuando el cliente solicita el snapshot con el panel abierto.
  3. **Sanitizador:** función pura `sanitize_diagnostics_report()` en Rust que redacta rutas personales, tokens, cookies, historial y query strings firmadas.
  4. **UI:** modal/vista **Ayuda → Diagnóstico** con los 4 grupos (Sesión, Carga, Continuidad, Recursos), etiqueta «Sin datos» cuando falte una métrica, y botón **Copiar informe depurado**. Al cerrar el panel se detiene el polling inmediatamente.
- **Riesgos y mitigación:**
  - *Riesgo:* degradar benchmarks o consumir CPU en segundo plano.
  - *Mitigación:* cero timers de muestreo cuando el panel está cerrado; las marcas de tiempo de carga son simples `Instant` en memoria (coste despreciable).
- **Verificación:**
  - Tests unitarios del sanitizador (verificar que ninguna ruta `C:\Users\...`, cookie o URL `googlevideo.com/...` sobrevive al export).
  - Prueba manual con fuente lenta y con fallback de motor, comprobando que el muestreo cesa al cerrar el panel.

---

### Fase 2 · Filtros de contenido, Modo Concentración y preferencias por canal

**Estado local en 1.5.0.** Las reglas y preferencias viven en [content.rs](../crates/playzi-core/src/content.rs). El botón de la tarjeta crea una regla para Inicio y Recomendados. Tras reiniciar, Deshacer sigue disponible en Configuración → Contenido. La prueba de integración `content_survives_restart_and_undo_preserves_the_catalog` reinicia el runtime con el mismo perfil y comprueba el catálogo sin acceder a YouTube. La Fase 3 amplía la selección automática de subtítulos a libmpv.

- **Base existente a reutilizar:**
  - `show_shorts` y `performance_profile` en [config.rs](../crates/playzi-core/src/config.rs).
  - `theaterMode` y layout de Watch en [watch_ui.js](../static/js/player/watch_ui.js).
  - `setMascotEnabled` / visibilidad del rig en [mascot.js](../static/js/player/mascot.js).
- **Cambios concretos:**
  1. **Migración SQLite (aditiva):**
     - `content_filters(id, profile_id, kind, value, scopes_json, enabled, created_at)` (`kind`: `channel_id` | `keyword` | `shorts`).
     - `channel_preferences(profile_id, channel_id, quality, audio_lang, subtitle_lang, updated_at)`.
  2. **Filtrado en Rust (`playzi-core`):**
     - Aplicar filtros **antes de paginar y antes de pedir miniaturas** en Inicio, Búsqueda y Recomendados, sin afectar Suscripciones ni Historial.
     - Identificar Shorts por metadatos/URL (`/shorts/`), nunca solo por duración corta.
     - Conservar `hidden_count` y `bypass_filters` en la API. La interfaz aplica los filtros sin contador ni acceso temporal.
  3. **UI:**
     - Acción rápida en menú de tarjeta: *Ocultar canal de recomendaciones* con toast **Deshacer**.
     - Sección **Ajustes → Contenido** para gestionar reglas y alcances.
     - Botón **Watch → Concentración**: oculta comentarios, relacionados y compañera (suspendiendo su loop de animación) conservando controles, subtítulos y cola; al desactivar, restaura exactamente el estado previo.
     - Jerarquía de preferencias al reproducir: `selección manual actual > channel_preferences > PublicConfig global`.
- **Riesgos y mitigación:**
  - *Riesgo:* dejar páginas casi vacías tras filtrar muchos elementos.
  - *Mitigación:* rellenar página desde el lote siguiente cuando haya continuación disponible (con tope de 2–3 páginas extra para no disparar peticiones infinitas).
- **Verificación:**
  - Tests unitarios de filtrado (canal por ID, palabras clave, Shorts, jerarquía de preferencias).
  - Prueba de aceptación: ocultar un canal presente en 2 páginas → reiniciar → comprobar relleno → pulsar Deshacer y recuperar sin resincronizar catálogo.

---

### Fase 3 · Reproductor avanzado sobre `EngineCapabilities`

**Estado local en 1.5.0.** El motor nativo sigue siendo opcional. Se activa con `PLAYZI_EXPERIMENTAL_LIBMPV=1` y `PLAYZI_LIBMPV_PATH` apuntando a la DLL. Al cambiar de salida se recupera el EQ del dispositivo y se limita el volumen restaurado al nivel anterior. Al detectar la desconexión se aplica además un máximo del 25 %. La precarga nativa se limita a pistas DASH compatibles en reproducción secuencial. El fundido sigue en Web Audio. Ver [flujo de reproducción](flows/playback-and-audio.md).

**Aceptación pendiente.** La prueba con `PLAYZI_TEST_CLIP` y la DLL real verificó controles, capturas y transición con salida nula. Queda comprobar en WebView2 la paridad de controles según el motor, desconectar auriculares físicos y escuchar una transición de concierto con pistas consecutivas. El tiempo entre eventos de libmpv por sí solo no acredita continuidad audible.

- **Base existente a reutilizar:**
  - EQ/DSP/Gapless/Crossfade en Web Audio ([audio.js](../static/js/player/audio.js), [equalizer.js](../static/js/player/equalizer.js), [dsp.js](../static/js/player/dsp.js)).
  - Subtítulos y pistas de audio en Video.js ([controls.js](../static/js/player/controls.js)).
  - Motor `libmpv` en [libmpv.rs](../crates/playzi-core/src/player/libmpv.rs) y [libmpv_host.rs](../crates/playzi-desktop/src/libmpv_host.rs).
- **Cambios concretos (en dos sub-pasos para controlar riesgo):**
  - **Paso 3.1 (Salida, pistas y subtítulos):**
    - Exponer `EngineCapabilities` en `/api/player/status` y `/api/libmpv/status`.
    - En `libmpv`: listar/seleccionar `audio-device`, `aid`, `sid`, aplicar `audio-delay` y `sub-delay` en pasos de 50 ms con botón Restablecer, `screenshot` (PNG con/sin subtítulos y manejo de colisiones/permisos) y `frame-step` / `frame-back-step` en pausa.
    - Persistir `volume` y perfil de `EQ` por `audio_device_id` en `kv_state` / SQLite (con protección contra saltos bruscos de volumen al desconectar auriculares).
  - **Paso 3.2 (Continuidad y EQ en motor nativo):**
    - Evaluar/cablear EQ en `libmpv` (`af=lavfi=[equalizer=...]`) y transición gapless (`playlist-next` / precarga separada de resolución URL vs. preparación del decodificador) garantizando una sola actualización de cola, historial y Discord.
- **Riesgos y mitigación:**
  - *Riesgo:* romper la estabilidad P8 de `libmpv` o crear race conditions en cambio de dispositivo.
  - *Mitigación:* preservar la posición antes de cambiar `audio-device`; envolver propiedades opcionales de `libmpv` con fallback seguro si una versión de DLL no soporta una propiedad.
- **Verificación:**
  - Tests unitarios de resolución de capacidades y saneamiento de nombres de captura PNG.
  - Pruebas decisivas: desconectar auriculares sin salto de volumen, buscar posición verificando que `audio-delay`/`sub-delay` se conserva, cambiar cola durante fundido sin reproducir pista eliminada.

---

### Fase 4 · Radio local y Redescubrimiento semanal

**Estado local en 1.5.0.** Migración SQLite v3 aditiva (`play_events.end_reason`, `play_events.profile_id`, `play_events.duration_secs`, `radio_feedback`, `weekly_rediscovery`), motor puro determinista en [recommendations.rs](../crates/playzi-core/src/recommendations.rs), rutas `/api/music/local-radio*` y `/api/music/rediscovery*` en [routes_phase4.rs](../crates/playzi-desktop/src/commands/routes_phase4.rs) (sin tocar `GET /api/radio`), reporte de `endReason` en `stats.js`/reproductor y sección en **Música** ([local_radio.js](../static/js/views/local_radio.js)).

- **Base existente a reutilizar:**
  - `tracks`, `play_events` y `playlists` en [db.rs](../crates/playzi-core/src/db.rs).
  - `startPlayEventTracker` en [stats.js](../static/js/views/stats.js).
- **Cambios concretos:**
  1. **Migración SQLite (aditiva):**
     - `ALTER TABLE play_events ADD COLUMN end_reason TEXT NOT NULL DEFAULT 'unknown'` (`natural` | `skip` | `network_error` | `app_close` | `device_change`).
     - `ALTER TABLE play_events ADD COLUMN profile_id TEXT NOT NULL DEFAULT 'default'`.
     - Nueva tabla `radio_feedback(profile_id, item_key, artist_key, signal, updated_at)` (`more` | `less` | `exclude`) y preferencia `radio_learning_paused`.
     - Tabla `weekly_rediscovery(profile_id, week_key, items_json, generated_at)` para mantener la lista estable toda la semana.
  2. **Motor puro en `playzi-core/src/recommendations.rs`:**
     - Agrupar por `video_id` / identificador canónico.
     - Puntuación auditable (una aplicación máxima por señal y candidata): `+3` favorito, `+2` escucha >80 %, `+1` coincidencia horaria, `-2` salto temprano (`end_reason == 'skip'`), `-3` si ya sonó hoy. Errores de red/cierre/cambio de dispositivo **nunca** penalizan.
     - Regla anti-repetición consecutiva de artista y explicación legible por pista.
     - Redescubrimiento semanal: hasta 10 pistas con buenas escuchas previas y ≥45 días sin sonar, estable durante la semana y con acción «Guardar copia como playlist».
  3. **UI:** bloque en Música con razón por sugerencia, acciones *Más como esta / Menos como esta / Excluir*, pausa de aprendizaje y borrado de preferencias inferidas (sin tocar favoritos).
- **Verificación:**
  - Tests unitarios deterministas con dataset fijo (mismo input → mismo orden; errores de red no penalizan; exclusiones respetadas; lista semanal estable).

---

### Fase 5 · Playzi Connect v2

**Estado local en 1.5.0.** Migración SQLite v4 aditiva (`paired_devices` con `profile_id` y `token_hash`), dominio puro en [connect.rs](../crates/playzi-core/src/connect.rs) (`DeviceRole`, caché LRU `CommandIdCache`, `build_sanitized_transfer_descriptor`, descubrimiento UDP LAN opcional `LanDiscoveryHandle` y helpers HTTP de transferencia), servidor LAN/WS actualizado en [local_server.rs](../crates/playzi-core/src/local_server.rs) y [local_server_pages.rs](../crates/playzi-core/src/local_server_pages.rs), rutas de gestión en [routes_realtime.rs](../crates/playzi-desktop/src/commands/routes_realtime.rs), y UI de vinculación/permisos/revocación/transferencia en [local_server.js](../static/js/local_server.js) y [library.js](../static/js/views/library.js).

- **Base existente a reutilizar:**
  - [local_server.rs](../crates/playzi-core/src/local_server.rs) (HTTP, WS, PIN, `NowPlayingSnapshot`) y [session_controller.rs](../crates/playzi-desktop/src/session_controller.rs).
  - QR en [qr.js](../static/js/qr.js).
- **Cambios concretos:**
  1. **Emparejamiento por dispositivo:** mantener el PIN/QR como canal de inicio, pero al conectarse un móvil solicitar confirmación explícita en escritorio y emitir un token por dispositivo almacenado en SQLite (`paired_devices`: `device_id`, `name`, `role`, `token_hash`, `last_seen`, `revoked_at`).
  2. **Permisos y cola versionada:** roles `viewer`, `contributor` (proponer a cola), `controller` (control total). Añadir `command_id` (UUID del cliente) + `expected_revision` opcional en `RemoteCommand` con caché LRU de IDs procesados para garantizar idempotencia ante reconexiones.
  3. **Transferencia («Continuar aquí»):** protocolo en 2 fases (*prepare* en destino resolviendo fuente con su propia sesión → *confirm* → pausa/handoff en origen). Si falla el destino, el origen conserva la reproducción intacta.
  4. **Descubrimiento LAN (opcional, desactivado por defecto):** anuncio ligero en red local con alternativa manual por QR/IP.
- **Riesgos y mitigación:**
  - *Riesgo:* romper clientes móviles actuales o filtrar sesiones/cookies entre equipos.
  - *Mitigación:* nunca transferir cookies, tokens ni URLs firmadas (solo `video_id`/URL pública, posición y ajustes compatibles); revocación inmediata corta el WebSocket activo de ese `device_id`.
- **Verificación:**
  - Tests de integración en `local_server.rs`: repetición de `command_id` no duplica cola; dispositivo revocado recibe `401`/cierre WS; fallo de transferencia no detiene al origen.

---

### Fase 6 · Compañera interactiva v2

**Estado local en 1.5.0.** Dominio puro en [companion.rs](../crates/playzi-core/src/companion.rs) (`CompanionSettings` en `kv_state`, validador de paquetes ZIP/directorio con whitelist `.png`/`.webp`/`.json`, dimensiones ≤2048 px, límite descomprimido 24 MiB, anti-path-traversal y rechazo de symlinks, resolución multimonitor `resolve_companion_placement`, analizador PCM `analyze_pcm_levels` y parser `parse_mpv_astats_rms_db`), protocolo `playzi-companion://`, rutas `/api/companion/*` en [routes_companion.rs](../crates/playzi-desktop/src/commands/routes_companion.rs), persistencia multimonitor y `set_companion_scale` en [commands/mod.rs](../crates/playzi-desktop/src/commands/mod.rs), puente de audio en [p7.rs](../crates/playzi-desktop/src/p7.rs) y [libmpv_host.rs](../crates/playzi-desktop/src/libmpv_host.rs), scheduler de reacciones y normalizador en [mascot_reactions.js](../static/js/player/mascot_reactions.js), y UI en Ajustes (**Compañera interactiva**) y [companion.js](../static/js/companion.js).

- **Base existente a reutilizar:**
  - [mascot.js](../static/js/player/mascot.js), [mascot_rig.js](../static/js/player/mascot_rig.js), [companion.js](../static/js/companion.js) y `static/assets/mascot-rig/rig.json`.
  - Niveles de audio en [audio.js](../static/js/player/audio.js#L255-L283).
- **Cambios concretos:**
  1. **Apariencias y paquetes propios:** import/export de paquetes versionados (ZIP/directorio) validando manifest, dimensiones máximas, límite descomprimido, whitelist de extensiones (`.png`, `.webp`, `.json`) y exclusión estricta de scripts/rutas con `..`. Selector con vista previa y restaurar predeterminada.
  2. **Reacciones y accesibilidad:** mapeo de eventos de sesión (inicio, pausa, favorito, cambio de pista, fin de cola) con cooldown/debounce para evitar parpadeos; opción de movimiento reducido, límite de FPS configurable y suspensión total al ocultar o entrar en Concentración.
  3. **Multimonitor:** persistir posición y escala por identificador de monitor; al abrir la ventana flotante, validar que cae dentro de un monitor conectado y reubicar al monitor principal si no.
  4. **Ritmo en motores nativos:** puente de valores agregados (`bass`, `mid`, `energy`) cuando el motor lo soporte, degradando limpiamente a energía o reposo cuando no haya datos.
- **Verificación:**
  - Tests JS (`tests/mascot_rig.test.mjs`, `tests/companion.test.mjs`) + tests Rust del validador de paquetes (path traversal, archivos `.js`/`.exe`, exceso de tamaño).
  - Prueba de aceptación: abrir/cerrar 10 veces la ventana flotante, cambiar de monitor y ocultar durante reproducción verificando liberación de recursos (P1).

---

## 5. Checklist de cierre por cada entrega

Al completar cualquier fase antes de pasar a la siguiente:

1. Ejecutar la suite de tests aplicable (`cargo test` y/o `node --test`).
2. Ejecutar la prueba de aceptación descrita en la fase y confirmar que no se rompió ningún flujo de la sección 2.
3. Actualizar la tabla de estado en la sección 1 de este documento y el flujo afectado en `docs/flows/`.
4. Verificar que la versión de la aplicación sigue alineada (`scripts/bump-version.ps1 -Check`) sin incrementarla hasta preparar release/push.
