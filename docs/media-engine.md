# Diseño experimental de los motores multimedia

[Hoja de ruta](performance.md) · [Flujo actual](flows/playback-and-audio.md) · [Protocolo](runbooks/playback-benchmarks.md) · [Ficha de decisión](benchmarks/playback-results.md)

**C evaluado y [D en pruebas de streaming](runbooks/p7-audio.md).** Rust ya controla parte de la reproducción en Playzi. La pregunta es qué componente decodifica, sincroniza y presenta los medios. Rust puede controlar libmpv o implementar una cadena de audio propia. Una interfaz nativa es otra decisión.

## Variantes y límites

| ID | Motor y superficie | Disponibilidad | Qué permite determinar |
|---|---|---|---|
| A | Tauri + WebView2, Video.js, HTML5 y Web Audio | Actual | Coste de referencia |
| A+ | Misma interfaz y reproducción con mejoras verificadas | Pendiente | Cuánto se ahorra sin migrar |
| B | Playzi visible + mpv.exe por IPC | Actual si MPV está instalado | Control exploratorio del motor externo, con el proceso MPV incluido |
| C | Tauri + libmpv integrado y gobernado desde Rust | [Experimental P8](runbooks/p8-video.md) | Coste real de integración para video y audio |
| D | Tauri + motor de audio Rust, misma interfaz | Experimental, local y DASH AAC 140 | Coste y control del DSP en música |
| E | Escritorio Iced + tiny-skia + libmpv | [Piloto P9.1](runbooks/p9-native.md) | Reemplazo completo de las ventanas WebView2 |

B puede usar otra ruta de resolución y otra ventana. Registrar las diferencias. No inferir de B el ahorro de C. Comparar A+, C y D con la misma interfaz visible antes de intentar E. En C para música desactivar la pista de video y verificarlo. En D, CPAL y Rodio cubren audio. Un motor de video propio exigiría además demultiplexación, decodificación acelerada, presentación, sincronía A/V, subtítulos y recuperación ante cambios de dispositivo. Evaluarlo como investigación separada si C no cubre los requisitos.

## Contrato común propuesto

Partir de [PlayerManager](../crates/playzi-core/src/player/manager.rs), [controles externos](../crates/playzi-core/src/player/external.rs), [motor web](../static/js/player/engine.js) y [controles del sistema](../crates/playzi-desktop/src/media_controls.rs). Crear un módulo experimental y extraer un crate `playzi-media` cuando las interfaces sean estables. Evitar acoplar el dominio a Tauri.

1. El controlador de sesión es dueño de la cola, índice, intención de reproducción y generación de carga. El resolver aporta fuentes, caducidad y pistas. Cada carga invalida eventos de generaciones anteriores.
2. Un adaptador acepta cargar, reproducir, pausar, buscar, ajustar volumen, silencio y velocidad, seleccionar pista, detener y liberar. Declara capacidades antes de reproducir. Para A el adaptador puede seguir viviendo en JS.
3. El motor activo aporta el reloj. Emite listo, primer audio o cuadro, posición, duración, buffering, pausa, final y error. Usar un reloj monotónico para intervalos y muestras de posición acotadas. Reservar IPC para control y telemetría resumida. Evitar pasar cuadros completos o PCM a JavaScript.
4. Un solo distribuidor actualiza UI, SMTC, bandeja, Party, Discord, OBS, letras, SponsorBlock, historial y scrobbling. Emitir una sola finalización por pista. Separar cambio local de motor de cambio de contenido en la sala.
5. Antes de cambiar, guardar identificador de pista, posición, pausa, velocidad, volumen, silencio, pistas seleccionadas y rol de sala. Cancelar la carga anterior, silenciar y liberar el motor saliente. Restaurar al estar listo. Si falla, volver una vez al motor web y explicar el motivo. Evitar bucles, audio doble y dobles escuchas.

## C · libmpv integrado

- Empezar por una única ventana Windows x64 con un archivo de prueba y luego streams remotos. Reutilizar los resultados del resolver cuando sea posible. Las URL internas `playzi-stream://` pertenecen al WebView. Diseñar una fuente que libmpv pueda abrir, con renovación de URL, rangos y pistas separadas. Medir por separado una ruta directa y otra mediante proxy.
- Comparar integración mediante ventana hija y renderizado embebido si la composición lo exige. Verificar transparencia, controles superpuestos, clics, teclado, DPI, redimensionado, pantalla completa, PiP y varios monitores. Registrar el decodificador real, cachés y copias CPU/GPU.
- Validar audio solo, espectro para la compañera y OBS, filtros de EQ, normalización y crossfade. Un segundo reproductor para mezclar pistas tiene un coste propio. Medir el pico de transición. Si el acceso al PCM es limitado, documentar el efecto sobre las funciones antes de recomendar C para música.
- Probar biblioteca ausente, formato no soportado, pérdida del dispositivo y recuperación del stream. Antes de distribuir, fijar versiones, procedencia, arquitectura, dependencias, licencias de las compilaciones concretas y tamaño del instalador. MPV externo instalado no garantiza que esté disponible la biblioteca requerida.
- Referencias de integración [ejemplos oficiales libmpv](https://github.com/mpv-player/mpv-examples/tree/master/libmpv) y [tauri-plugin-libmpv](https://github.com/nini22P/tauri-plugin-libmpv). Revisar el complemento antes de adoptarlo.

## D · audio en Rust

- Empezar con [Rodio](https://github.com/RustAudio/rodio) para evaluar reproducción. Si el control de la mezcla o la latencia lo exige, ensayar [Symphonia](https://github.com/pdeljanov/Symphonia) y [CPAL](https://github.com/RustAudio/cpal). Fijar versiones y características compiladas. Comprobar cada combinación contenedor/códec, en particular WebM/Opus y M4A/AAC. Documentar cualquier decodificador adicional.
- Probar un archivo local conocido, lectura remota con rangos, búsqueda, recuperación de red y pistas largas. Separar lectura y decodificación del hilo de salida mediante un búfer acotado. Evitar red, bloqueos y asignaciones en el callback de audio. Contar faltas de muestras y medir latencia.
- Mezclar dos pistas solo cuando corresponda. Validar ganancia por pista, normalización, EQ de 10 bandas, limitador, crossfade y salida a distintas frecuencias. Calcular bandas de energía en Rust y compartir valores agregados con la compañera. Comparar con [el DSP actual](../static/js/player/dsp.js).
- Probar pausa, búsqueda, cambio de dispositivo, conexión y desconexión de auriculares, suspensión y restauración. Observar consumo acumulado tras 100 cambios. Referencia de arquitectura [Nemesis](https://github.com/aevahonin/Nemesis).

## E · sustituir el escritorio WebView2

Antes de destruir la ventana, trasladar fuera de JS toda función que deba sobrevivir. Revisar [Party](../static/js/party.js), [instantáneas LAN y OBS](../static/js/local_server.js), [eventos de bandeja](../static/js/events.js), temporizador, letras, historial, acciones de fin de pista y continuidad de la cola. Restaurar la interfaz desde una instantánea, sin reiniciar el motor. Medir también la ventana flotante abierta, que puede mantener WebView2 activo.

La [migración P9](runbooks/p9-native.md) comienza con una aplicación independiente en Rust. El navegador deja de formar parte del escritorio. Discord Activity, control remoto y overlays conservan sus clientes web. El siguiente paso es compartir la sesión e integrar el video en Watch.

## Verificación funcional antes de elegir

| Área | Comprobación mínima | Flujo responsable |
|---|---|---|
| Medios | Directo, DASH con pistas separadas, HLS, búsqueda, subtítulos, pausa, volumen y velocidad | [Audio y video](flows/playback-and-audio.md) |
| Música | WebM/Opus, M4A/AAC, biblioteca local, EQ, normalización, crossfade, letras, SponsorBlock y temporizador | [Audio y video](flows/playback-and-audio.md) |
| Escritorio | Mini, PiP, bandeja, teclas multimedia, SMTC, escalado y restauración | [Escritorio](flows/desktop-ui-mascot.md) |
| Social | Anfitrión e invitado, deriva, cambios de posición, Discord, cola y reconexión | [Party](flows/party-social-discord.md) |
| Integraciones | Control LAN, OBS, expresiones, sincronía labial y bandas de energía | [Compañera](flows/desktop-ui-mascot.md) |
| Datos | Historial y scrobbling una vez, favoritos y sesión después de restaurar | [Persistencia](flows/auth-and-storage.md) |
| Distribución | Instalación limpia, actualización, biblioteca ausente y reversión | [Distribución](flows/release-and-updates.md) |

Para cada celda registrar aprobado, fallo, pendiente o fuera de alcance con motivo. Una variante que solo reproduce un archivo sirve para investigar, pero no demuestra equivalencia funcional.
