# Rendimiento y reproducción nativa de Playzi

**Estado al 15 de diciembre de 2026 · v1.5.0 · P0 cerrado, P1–P5 verificados en Windows (`A+`), P6 evaluado (`B-V2` + prototipo `C` con `libmpv` dinámico), P6.5, P7 y P8 cerrados. P9 en curso.** Se aceptan la [sesión P0](benchmarks/2026-12-15-win11-p0.md), la [verificación A+](benchmarks/2026-12-15-win11-aplus.md), el [control B-V2 + sonda MPV de P6](benchmarks/2026-12-15-win11-p6-mpv.md), el [prototipo C (`libmpv` en proceso)](benchmarks/2026-12-15-win11-p6-libmpv.md) y los [resultados preliminares P6.5](benchmarks/2026-12-15-win11-p65.md).

**P1** — [Optimización y verificación de la compañera](benchmarks/2026-12-15-win11-p1.md). Para comparar el consumo de la aplicación usar el caso C1 del [protocolo de Windows](runbooks/playback-benchmarks.md). La compañera estaba contraída durante P0.

## Qué queremos decidir

1. ¿Cuánta memoria consume la interfaz en reposo y cuánto añade reproducir video o música?
2. ¿Qué parte se recupera optimizando el reproductor actual, la cola, la compañera y los procesos auxiliares?
3. Para video, ¿compensa integrar libmpv frente al WebView optimizado? Para música, ¿conviene reutilizar libmpv, mantener Web Audio o implementar audio en Rust?
4. ¿Cómo sustituir las ventanas de escritorio por vistas nativas preservando la sesión, los controles, la accesibilidad y los datos?

P9 fija la retirada de WebView2 del escritorio. La referencia Tauri sigue disponible durante la transición. El piloto usa libmpv para ambas modalidades y deja abierta la elección del motor de audio.

## Hoja de ruta y destino de cada cambio

Cada fila es una unidad de trabajo independiente. Al cerrar un punto, enlazar su ficha de resultados y actualizar el flujo indicado con el comportamiento comprobado. Los flujos describen el producto actual. Las propuestas permanecen aquí hasta implementarse.

| Orden | Trabajo pendiente y motivo | Prueba de salida | Documento que actualizar |
|---|---|---|---|
| P0 cerrado | Medir la versión actual, identificar procesos y registrar eventos de reproducción | Referencia local aceptada, una sesión del instalador | [Pruebas](runbooks/playback-benchmarks.md) y [resultados](benchmarks/2026-12-15-win11-p0.md) |
| P1 implementado | Reducir recursos de la compañera y evitar duplicación innecesaria | [C1 exploratorio y pruebas gráficas](benchmarks/2026-12-15-win11-p1.md). Pendiente comparación entre compilaciones y sincronía en vivo | [Escritorio y compañera](flows/desktop-ui-mascot.md) |
| P2 implementado | Virtualizar cola y después listas largas | [Prueba Q1 con 1.000 entradas](../tests/virtual_list.test.mjs): parche O(1) de fila activa, ventana virtual, teclado y eliminación en Party | [Interfaz](flows/desktop-ui-mascot.md) y [Party](flows/party-social-discord.md) |
| P3 implementado | Unificar cierre de audio y video, liberar el worker inactivo | `_teardownMediaSurface()` unificado y reaper inactivo de 5 min verificado en `yt_worker::tests` | [Reproducción](flows/playback-and-audio.md) |
| P4 implementado | Acotar memoria agregada del proxy y cancelar trabajo obsoleto | Límite 16 MiB/respuesta, 48 MiB agregados, 8 concurrentes y cancelación (`/api/player/proxy-cancel`, `/api/player/proxy-metrics`) verificados en `proxy_budget_tests` | [Reproducción](flows/playback-and-audio.md) y [arquitectura](architecture.md) |
| P5 implementado | Perfil Lite, política de bandeja y modo solo audio opcional | `PERFORMANCE_PROFILE`, `AUTO_AUDIO_ONLY_IN_TRAY` (10 s cancelable excluyendo PiP/directos/Party) y `toggleAudioOnlyMode()` conservando tiempo, pausa, velocidad y sala | [Escritorio](flows/desktop-ui-mascot.md), [Party](flows/party-social-discord.md) y [configuración](runbooks/env-reference.md) |
| P6 | Congelar A+ con las mejoras validadas. Comparar MPV externo y prototipo libmpv integrado | B como control, C frente a A+ en video y música | [Motores](media-engine.md) y [reproducción](flows/playback-and-audio.md) |
| P6.5 cerrado | Par 01 como referencia preliminar. Se aplazan bandeja, repeticiones y aislamiento de UI | Música visible A+ 315,43 y C 234,08 MiB. Video A+ 439,18 y C 435,29 MiB | [Informe](benchmarks/2026-12-15-win11-p65.md) |
| P7 cerrado | Música DASH AAC visible. A+ 281,41 MiB, C 259,91 MiB y D 252,57 MiB | D queda experimental. C usó menos CPU. P9 aborda la interfaz y P10 la paridad funcional | [Procedimiento P7](runbooks/p7-audio.md) y [resultados](benchmarks/2026-12-15-win11-p7.md) |
| P8 cerrado | Piloto 1080p con balanced y gpu-next. Inicio de 12,46 a 2,31 s y RAM de 401,40 a 391,58 MiB | Comparar rangos, caché y salida gpu/gpu-next con A+. Objetivo ≤300 MiB P50 con reproducción estable | [Procedimiento P8](runbooks/p8-video.md) y [resultados](benchmarks/2026-12-15-win11-p8.md) |
| P9 en curso | Reemplazar WebView2 en escritorio mediante una interfaz Rust independiente. Piloto Iced y tiny-skia | Migrar catálogo, sesión, reproducción, ventanas y servicios. Medir con funciones equivalentes | [Plan de migración](runbooks/p9-native.md) y [piloto P9.1](benchmarks/2026-12-15-win11-p9.md) |
| P10 | Integrar los motores elegidos, validar funciones y documentar decisión por modalidad, reversión y dependencias distribuibles | Pruebas de instalación limpia, actualización y fallo del motor | [Distribución](flows/release-and-updates.md) |

P9.1 ya permite navegar y reproducir en una aplicación independiente. P9.2 unifica la sesión y lleva el video a la ventana principal. Los apuntes sobre WebView2 que siguen se conservan como antecedentes.

## Apuntes de la revisión

### Interfaz y recursos visuales

- [Cola](../static/js/player/watch_ui.js#L734). `_updateWatchQueue` reconstruye el HTML de toda la cola. Primero actualizar solo las filas anterior y activa cuando cambie el índice. Para colas largas, renderizar la ventana visible con margen, índices estables, foco y posición de desplazamiento. Aplicar el patrón donde se mida beneficio en biblioteca, historial, búsqueda, canales, comentarios y recomendaciones. Referencia [TanStack Virtual](https://github.com/TanStack/virtual).
- [Rig](../static/js/player/mascot_rig.js#L126). Las 20 capas declaradas en [rig.json](../static/assets/mascot-rig/rig.json) son PNG de 768 × 768. La carga paralela conserva imágenes en `_rigAssets`. [La vista integrada](../static/js/player/mascot.js#L363) y [la flotante](../static/js/companion.js) crean controladores separados. Verificar el coste incremental de cada una. Detener un controlador puede dejar imágenes en caché.
- P1 conserva las expresiones a resolución original, recorta transparencia en el paquete y libera la caché sin consumidores. Los perfiles de menor resolución de la tabla quedan como alternativas si las mediciones justifican más cambios. El editor conserva los originales.
- [Inicio](../static/index.html#L97). Video.js se carga al iniciar. Probar carga diferida y medir también el coste del primer play. El tema ambiental y el rig ya consultan visibilidad en algunas rutas. Verificar tiempo de CPU y GPU antes de añadir más lógica.

| Perfil propuesto | Lado por capa | FPS máximos | Equivalente RGBA de 20 capas |
|---|---:|---:|---:|
| Ahorro | 256 px | 15 | 5 MiB |
| Equilibrado | 384 px | 30 | 11,25 MiB |
| Alto | 512 px | 60 | 20 MiB |
| Original | 768 px | 60 | 45 MiB |

Cálculo teórico de píxeles sin comprimir = 20 × lado² × 4 / 1.048.576. Pasar a 384 reduce esa cifra un 75 %. El uso residente depende del navegador, texturas, canvas y compartición de recursos. No sumar automáticamente 45 MiB por ventana.

### Ciclo de vida y transferencia multimedia

- [Gestión del audio](../static/js/player/audio.js#L314). Comparar el cierre explícito de grafos en [engine.js](../static/js/player/engine.js#L114) con la reconstrucción de [watch_ui.js](../static/js/player/watch_ui.js#L204). Auditar nodos, contextos, listeners, temporizadores, URL de blobs, segundo deck y búferes al alternar. Respetar el mezclador compartido durante crossfade. Hay una posible retención pendiente de medición.
- [Precarga](../static/js/player/prefetch.js). Distinguir resolución anticipada de URL de la carga real del siguiente audio en [audio.js](../static/js/player/audio.js#L649). Medirlas de forma independiente. Comparar precarga 0 y 1, con y sin crossfade.
- [Worker](../crates/playzi-core/src/yt_worker.rs#L49). Node arranca bajo demanda. Probar cierre después de cinco minutos sin solicitudes, con verificación de actividad dentro del bloqueo y sin cancelar trabajo pendiente. Medir el coste de la siguiente resolución en frío. Registrar qué nivel resolvió cada petición y si coincidió con yt-dlp.
- [Proxy](../crates/playzi-core/src/player/proxy.rs#L624). Se acumula el cuerpo antes de responder. El límite de 64 MiB es por respuesta. [El manejador de escritorio](../crates/playzi-desktop/src/lib.rs#L403) ya acota ciertas sondas sin rango a 64 KiB. Registrar bytes simultáneos, solicitudes pendientes y canceladas. Ensayar concurrencia limitada y rangos compatibles con 206, Content-Range, saltos, servidores que ignoran Range y respuestas 416. Si el protocolo exige el cuerpo completo, evaluar transporte progresivo de bucle local o consumo directo del motor. Mantener el alcance local y no registrar URLs firmadas.
- [Bandeja](../crates/playzi-desktop/src/lib.rs#L1056). La ventana principal se oculta según configuración. En Windows probar [MemoryUsageTargetLevel de WebView2](https://learn.microsoft.com/en-us/microsoft-edge/webview2/reference/win32/icorewebview2_19?view=webview2-1.0.4370.26) si está disponible, LOW al ocultar y NORMAL al restaurar. Puede aumentar la paginación. Medir tiempo de regreso. Probar suspensión en otra serie solo con la UI inactiva y sin funciones dependientes de JS. Evitar combinar ambas estrategias en la misma instancia.
- [Solo audio](../static/js/events.js#L969). El botón recarga el elemento sin pasar explícitamente `resumeTime`. [El motor](../static/js/player/engine.js#L679) también publica posición cero en una ruta del anfitrión. Verificar ambos comportamientos. Guardar estado antes del cambio, restaurarlo tras cargar y evitar emitir un cambio de pista a la sala. Probar cambio automático tras 10 s en bandeja, cancelable, excluyendo PiP, directos y Party hasta verificar compatibilidad.

### Ajustes, diagnóstico y mantenimiento

- Proponer perfiles calidad, equilibrado, ahorro y personalizado. Exponer motor por modalidad, aceleración, precarga, animaciones, calidad del rig y comportamiento al minimizar. El presupuesto del proxy debe derivarse de las mediciones. Registrar claves reales y valores predeterminados en [configuración](runbooks/env-reference.md) al implementarlos.
- Panel de diagnóstico opcional con memoria por grupo, GPU, motor, códec, resolución, decodificador efectivo, FPS, cuadros perdidos, segundos de búfer, tiempo de inicio y nivel de resolución. Desactivarlo en la serie principal si modifica las medidas.
- Revisar [requirements.txt](../requirements.txt) y migrar [la prueba antigua de FastAPI](../tests/test_search_api.py) a pruebas del enrutador Rust. Verificar antes qué herramientas de recursos siguen necesitando Python. Mantener [la migración histórica](archive/RUST_MIGRATION_ROADMAP.md) como archivo.

## Presupuestos exploratorios

Valores propuestos en MiB de memoria residente privada del conjunto de procesos, en régimen estable. Medir la GPU aparte. Revisar tras P0 y antes de comparar variantes. No usar estos objetivos como resultados ni aplicarlos a bytes privados comprometidos.

| Caso | Inicial | Ambicioso |
|---|---:|---:|
| I1 inicio estable | 200 | 120 |
| M1 música visible | 250 | 150 |
| M2 música en bandeja | 150 | 80 |
| V1 video 720p | 350 | 220 |
| V2 video 1080p | 450 | 300 |
| V3 video 2160p | 800 | 550 |
| C1 incremento por compañera | 70 | 30 |

## Ideas posteriores a la comparativa

El [plan de recomendaciones de producto](recomendaciones.md) desarrolla estas ideas con ejemplos, dependencias y un primer recorrido de aceptación.

| Destino | Ideas y finalidad |
|---|---|
| [Interfaz](flows/desktop-ui-mascot.md) | Perfiles, filtros de Shorts, palabras y canales, modo concentración, preferencias por canal y códec. Estudiar [FreeTube](https://github.com/FreeTubeApp/FreeTube) |
| [Audio y video](flows/playback-and-audio.md) | Dispositivo de salida, gapless, EQ por dispositivo, pistas, subtítulos, sincronía, capturas y avance por cuadros. Referencia [mpv](https://github.com/mpv-player/mpv) |
| [Biblioteca](flows/auth-and-storage.md) | Radio local según recencia, horario, escuchas y saltos, redescubrimiento semanal y continuidad de sesión. Evaluar qué estado conviene consolidar en SQLite |
| [Party](flows/party-social-discord.md) y [servidor local](flows/desktop-ui-mascot.md) | Playzi Connect para descubrimiento de dispositivos, transferencia de posición, control desde móvil y cola compartida |
| [Compañera](flows/desktop-ui-mascot.md) | Apariencias, expresiones por evento, movimiento al ritmo, descanso, posición por monitor e importación y exportación de personajes propios |

Estas ideas quedan fuera de las series de rendimiento para poder atribuir cada cambio a una causa.
