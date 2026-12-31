# Estabilidad y rendimiento del reproductor

Cambios locales sobre Playzi 1.5.2. No requieren migración de datos ni cambios de configuración.

## Fase 1 · Estado y recuperación

- En `static/js/player/playback_state.js`, `resolvePlayback` devuelve la posición y el objeto que debe recibir las órdenes web. Consulta libmpv, Audio Video.js, el audio activo de `_getAudioEl()`, Video.js y por último `#webPlayerVideo`. Descarta instancias eliminadas y continúa si falla una lectura. Sin fuente devuelve pausa, posición cero y velocidad 1. Las duraciones inválidas se representan con `null`.
- `engine.js` expone `_activePlayback` y conserva la firma de `_currentPlaybackPosition`. En `watch_ui.js` el mini consulta el mismo estado y usa el objeto resuelto al alternar pausa. Las órdenes nativas siguen por IPC y se mantienen los permisos de Party. El mini puede usar la duración válida de los metadatos cuando falta la del motor.
- `audio.js` y `engine.js` alimentan el seguimiento de recuperación desde los eventos de progreso existentes. Tras un refresco de audio, la misma URL puede volver a recuperarse después de 15 segundos de avance estable en la misma carga. La pausa, búsqueda, carga, buffering observado, retroceso, salto mayor de 5 segundos o intervalo sin avance mayor de 1,5 segundos reinician el seguimiento. En segundo plano, eventos muy espaciados pueden retrasar el siguiente intento. Se ignoran errores y progreso de instancias Audio Video.js sustituidas.
- El temporizador de vídeo comprueba el identificador de carga y la clave de recuperación antes de habilitar otro intento. Se conserva la lógica existente de refresco de URL y reanudación. No cambia el tratamiento HTTP del proxy.

## Fase 2 · Primer ajuste del mini

La [medición de CPU, memoria privada y GPU en Windows](benchmarks/fase2-consumo.md) documenta por separado las pruebas de escritorio y la optimización de caché de libmpv.

El [informe de Live2D y WebView2](benchmarks/live2d-webview2.md) recoge las mediciones de Inicio y Compañera, la pausa del renderizado al minimizar y el retorno a la vista activa.

El [ensayo combinado](benchmarks/uso-combinado.md) añade reproducción local, alternancia entre los dos modos de Live2D y seguimiento de memoria y recursos de Windows.

`libmpv_bridge.js` emite `playzi-mini-sync` después de actualizar el estado. Se eliminó la escritura duplicada del botón y la barra desde el puente. `watch_ui.js` conserva los eventos y el respaldo periódico de 800 ms. Evita reescribir título, artista y progreso sin cambios, redondea el porcentaje a dos decimales y actualiza las etiquetas de silencio al cambiar su estado.

La prueba de 100 ciclos idénticos con DOM simulado cuenta 3 escrituras en título, artista y progreso frente a las 300 que generaban las asignaciones incondicionales. Al cambiar título y posición se registran dos escrituras más. Este conteo no mide CPU, memoria ni GPU.

## Verificación

- Ejecutar `node --test tests/playback_stability.test.mjs` y `node --test tests/*.test.mjs`. Las pruebas cubren prioridad, valores inválidos, sustitución de motor, recuperación y escrituras. En `tests/companion.test.mjs` se actualizó la comprobación de integración para el evento del puente y el lector compartido.
- Ejecutar `cargo test --workspace --locked --offline`. La primera ejecución aislada falló en la pausa IPC de mpv. La repetición fuera del aislamiento pasó con 243 pruebas y una omitida que requiere Ollama. No se modificó Rust.
- En escritorio queda por validar una URL que expire con 403, comprobar la reanudación en el segundo esperado y repetir la expiración tras 15 segundos estables. Alternar audio y vídeo, minimizar, pausar y restaurar. Comprobar el mini con libmpv y con el motor web, además de un directo sin duración.
- Para continuar rendimiento, registrar arranque en frío y CPU, memoria privada y GPU durante la misma pista local de cinco minutos con ventana visible y minimizada, con y sin mascota. Comparar el mismo equipo y motor.
