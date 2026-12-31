# Pruebas combinadas de Live2D, mascota flotante y libmpv

## Resultados de reproducción

Se promediaron 15 intervalos por fase y 60 por fuente en cada versión. Cada celda muestra **referencia A → optimizada B**. Los porcentajes de CPU se refieren al equipo completo. La RAM representa memoria privada residente del árbol de Playzi. [Muestras](uso-combinado-muestras.csv) · [Resumen por fase](uso-combinado-resumen.csv)

| Fuente y fase | CPU % | RAM MiB | GPU % |
|---|---:|---:|---:|
| Música · integrada | 2,42 → 2,17 | 172,9 → 169,0 | 0,70 → 0,61 |
| Música · flotante | 2,46 → 2,41 | 231,0 → 221,9 | 0,48 → 0,41 |
| Música · minimizada | 2,19 → 2,07 | 184,0 → 176,8 | 0,48 → 0,43 |
| Música · restaurada | 1,92 → 2,17 | 158,4 → 153,4 | 0,69 → 0,64 |
| 1080p · integrada | 3,47 → 3,07 | 251,1 → 249,7 | 4,64 → 4,71 |
| 1080p · flotante | 2,83 → 2,62 | 300,1 → 298,0 | 4,64 → 4,61 |
| 1080p · minimizada | 2,56 → 2,92 | 262,6 → 255,9 | 4,83 → 4,67 |
| 1080p · restaurada | 2,49 → 2,40 | 239,9 → 236,4 | 4,89 → 4,61 |
| 4K · integrada | 3,19 → 3,07 | 316,2 → 309,4 | 19,25 → 17,74 |
| 4K · flotante | 2,48 → 2,63 | 358,0 → 352,9 | 18,34 → 17,88 |
| 4K · minimizada | 2,73 → 3,00 | 344,4 → 318,0 | 17,88 → 18,34 |
| 4K · restaurada | 2,80 → 3,28 | 318,2 → 310,0 | 17,86 → 18,41 |

La RAM media bajó en las 12 comparaciones. Al ponderar las cuatro fases por igual, la diferencia fue de 6,32 MiB en música, 3,42 MiB en 1080p y 11,63 MiB en 4K. El pico observado en la versión B fue de 382,76 MiB durante la reproducción 4K con la mascota flotante.

En 4K la CPU media pasó del 2,80 % al 2,99 %. La GPU media pasó del 18,33 % al 18,09 %, con un pico mayor en B (21,23 % frente a 19,84 %). En vídeo, el motor de decodificación siguió trabajando al minimizar porque la fuente de prueba continuó reproduciéndose. Minimizar la ventana principal no equivale a pasar a solo audio. La GPU de decodificación y la de composición no deben sumarse.

Cada fuente se midió una vez por versión y se invirtió el orden de las fuentes en B. Son observaciones de estas sesiones. La variación entre ejecuciones y los bucles de los archivos impiden atribuir los cambios pequeños a una causa única o garantizar el mismo consumo en otros equipos.

Live2D mantuvo entre 24,44 y 25,03 FPS estimados en las 24 fases de reproducción. Esta medida corresponde a la animación del modelo y no permite detectar saltos del vídeo.

## Memoria al abrir y cerrar la mascota

Con música en reproducción se hicieron seis ciclos en A y diez en B. Tras cada apertura y cierre se esperaron cinco segundos y se midieron siete intervalos de aproximadamente un segundo. La tabla usa la media de los últimos tres intervalos tras cerrar.

| Serie | Cierre | RAM privada residente (MiB) | Memoria privada comprometida (MiB) | Handles |
|---|---|---:|---:|---:|
| A | Primero | 174,91 | 350,67 | 3872 |
| A | Sexto | 173,46 | 347,70 | 3861 |
| B | Primero | 180,24 | 350,58 | 3893 |
| B | Décimo | 179,32 | 352,91 | 3859 |

En los 16 cierres el árbol volvió de nueve a ocho procesos. En B la RAM residente bajó 0,92 MiB entre el primer y el último cierre y la memoria comprometida subió 2,33 MiB. En el décimo cierre esta última alcanzó 426,70 MiB en la primera muestra y luego descendió. No se observó una acumulación sostenida. La duración del ensayo y el uso exclusivo de música en estos ciclos dejan abiertas las posibles fugas lentas, las específicas del vídeo y las de VRAM.

## Verificación

Pasaron las 271 pruebas de Node, incluidas las de programación de Live2D y reproducción combinada. Se comprobó la sintaxis de ambos scripts de instrumentación y la paridad SHA-256 de los cuatro archivos modificados entre static y dist. Al terminar se compiló correctamente el ejecutable release sin ui-bench y se verificó la versión 1.5.2 en los manifiestos.

## Qué se probó

Playzi Desktop 1.5.2, Windows, Ryzen 5 5600G (12 procesadores lógicos) y RTX 3060. Se usó un perfil aislado de WebView2 con el modelo local y el runtime de Cubism de las [pruebas de interfaz](live2d-webview2.md). Los archivos del modelo y del runtime no se incluyen en los resultados.

Se ejecutó Playzi con libmpv real dentro del proceso, sin red. Para música se usó un arpegio instrumental sintético AAC estéreo a 48 kHz. Los vídeos locales H.264 con audio AAC se decodificaron a 1920 × 1080 y 3840 × 2160, ambos a 30 fps con D3D11VA. Los archivos duran 30 segundos y se repiten en bucle. El vídeo 4K se generó a resolución nativa con testsrc2. La superficie de salida del ensayo combinado es de 480 × 270 píxeles para dejar espacio al modelo. Estas pruebas miden el coste de decodificar la fuente completa y componerla junto a Live2D. No miden presentación 4K a pantalla completa, YouTube, búsquedas de red ni reproducción de contenido protegido.

En el banco de pruebas, libmpv entrega posición, duración, estado de pausa y resolución al frontend. Se usa la vista Compañera, no la ruta habitual de selección de streams. Los datos de posición provienen del motor y los dibujos se cuentan en PIXI. No se inyectan letras, niveles espectrales, respuestas de IA ni conversaciones. Las mediciones no cubren sincronización labial o musical con el analizador de audio activo.

## Protocolo

La referencia A contiene la instrumentación y el código anterior a las optimizaciones. La versión B conserva la instrumentación. Se mide el árbol de Playzi y WebView2 en sesiones separadas. Cada sesión comienza con 16 s de arranque y cada fase espera 5 s de estabilización antes de medir 15 intervalos de aproximadamente un segundo.

1. **Integrada**. Ventana principal visible con Live2D.
2. **Flotante**. La mascota se abre en otro WebView2 y se retira el modelo de la vista principal.
3. **Minimizada**. Se minimiza únicamente la ventana principal. La mascota flotante sigue visible y animada.
4. **Restaurada**. Se cierra la mascota flotante, se restaura la principal y se comprueba el retorno de Live2D.

El script verifica el estado nativo de la ventana, el avance de al menos dos posiciones distintas sin pausa, la resolución y la presencia de fotogramas en cada fase. Al minimizar, exige también que el bucle integrado quede detenido. Los intervalos de transición no se usan para comparar consumos. En la prueba de ciclos se alternan apertura y cierre sin minimizar, con 7 intervalos por fase y música en reproducción. Para comparar estados estabilizados se promedian los últimos tres intervalos de cada fase.

La [metodología de Windows](fase2-consumo.md) define CPU, RAM privada residente y uso del motor GPU más ocupado. Se incluyen la memoria privada comprometida (PrivateBytes) y los identificadores abiertos (HandleCount) del árbol. La memoria comprometida incluye páginas que pueden no residir en RAM. No es VRAM. La reducción del conjunto residente por sí sola no descarta una fuga. Los datos de WebView2 ya forman parte del total.

## Implementaciones

- [Controlador Live2D](../../static/js/companion/rig/live2d_controller.js). Durante el movimiento se comprueba la fecha del siguiente dibujo antes de consultar reproducción, letras y comportamiento. La actualización de Cubism reutiliza el estado y las preferencias del mismo fotograma. Las referencias se limpian en finally. Se respeta el límite de FPS seleccionado y se reinicia el plazo al cancelar el fotograma.
- El mismo controlador usa la señal de cancelación de cada arranque para descartar cargas asíncronas que terminan después de parar o reiniciar el modelo. Destruye modelos obsoletos con sus texturas y evita avisos de disponibilidad o errores de una sesión anterior.
- [Sincronización entre ventanas](../../static/js/companion/mascot.js) y [asistente](../../static/js/companion/assistant_actions.js). La ruta periódica conserva audio, estado de reproducción, letras, directivas y comportamiento. Los ajustes de voz, paquete, accesibilidad, tema y sugerencias se envían al abrir, en actualizaciones explícitas y aproximadamente una vez por segundo durante la reproducción. Ya no se filtra el historial para obtener solo sugerencias. Al abrir el chat se sigue enviando el historial.
- [Ventana flotante](../../static/js/companion.js). Una actualización repetida cada 66 ms podía reiniciar indefinidamente la transición de letra de 70 ms. Se mantiene un único cambio pendiente para el mismo texto y se cancela cuando el texto cambia o vuelve al anterior.
- [Banco nativo](../../crates/playzi-desktop/src/libmpv_bench.rs), [controlador principal](../../crates/playzi-desktop/src/ui_bench.js) e [instrumentación flotante](../../crates/playzi-desktop/src/floating_bench.js). La característica opcional ui-bench habilita el modo combinado en el perfil aislado. Un marcador local indica si debe mostrarse la ventana flotante. No contiene código ni rutas de contenido. La [configuración de la ventana](../../crates/playzi-desktop/src/commands/mod.rs) instala el contador de dibujos únicamente en ese modo.
- [Preparación de medios](../../scripts/windows/prepare-combined.ps1) y [medidor](../../scripts/windows/measure-phase2.ps1). El medidor confirma la reproducción y el renderizado, separa las fases y conserva los registros de diagnóstico en target/benchmarks.

## Cómo repetir el ensayo

Se necesita PowerShell 7, FFmpeg con libx264, los contadores de rendimiento de Windows y la DLL local de libmpv. Preparar el [perfil aislado](live2d-webview2.md) con un solo modelo y el runtime de Cubism. El archivo de referencia `target/benchmarks/stage1-1080p.mp4` es el mismo que en la [prueba de vídeo local](fase2-consumo.md). El generador no sobrescribe medios existentes. El perfil y los ejecutables de prueba permanecen en target, fuera del repositorio.

El modificador `-Baseline` necesita la compilación de referencia con instrumentación, guardada antes de aplicar los cambios en `target/benchmarks/combined-base/playzi-desktop.exe`. Sin ella se puede medir la versión actual omitiendo las llamadas con ese modificador. Cada ejecución debe tener un nombre nuevo. No iniciar dos instancias a la vez ni compilar durante las mediciones.

```powershell
pwsh -NoProfile -File scripts/windows/prepare-combined.ps1
cargo build --release --locked --offline -p playzi-desktop --features ui-bench
$measure = "scripts/windows/measure-phase2.ps1"
pwsh -NoProfile -File $measure -Mode combined -Media music -Run mixMusicA -Samples 15 -Baseline
pwsh -NoProfile -File $measure -Mode combined -Media 1080 -Run mixHdA -Samples 15 -Baseline
pwsh -NoProfile -File $measure -Mode combined -Media 2160 -Run mixUhdA -Samples 15 -Baseline
pwsh -NoProfile -File $measure -Mode combined -Media music -Run mixCyclesA -Samples 7 -Cycles 6 -Baseline
pwsh -NoProfile -File $measure -Mode combined -Media 2160 -Run mixUhdB -Samples 15
pwsh -NoProfile -File $measure -Mode combined -Media 1080 -Run mixHdB -Samples 15
pwsh -NoProfile -File $measure -Mode combined -Media music -Run mixMusicB -Samples 15
pwsh -NoProfile -File $measure -Mode combined -Media music -Run mixCyclesB -Samples 7 -Cycles 10
pwsh -NoProfile -File scripts/windows/summarize-combined.ps1 -Prefix mix
node --test tests/*.test.mjs
cargo build --release --locked --offline -p playzi-desktop
```

El [resumen reproducible](../../scripts/windows/summarize-combined.ps1) lee los CSV y las señales de cada fase. Los FPS de Live2D son aproximaciones a partir de llamadas completadas a PIXI, no mediciones del monitor ni del vídeo. Para la ventana integrada se usa el tiempo observado entre informes y para la flotante el periodo nominal de dos segundos. Se conserva la serie numérica sin publicar los registros locales de mpv. La última compilación devuelve el ejecutable normal sin la característica ui-bench.

### Identificación por SHA-256

| Recurso | SHA-256 |
|---|---|
| Música AAC | `E7B318063332901111AEAE8B6DA6FCD4E0B28462806E72351181278E1BB490FE` |
| 1080p | `3B8EC7065FA71734DDBC24AC3044DD6D32B6D90C9EE35EEA21F20917405022CC` |
| 4K | `44FA3CD2F1E9FE59560F2A6E20C1B0D427E735E9A99D7AB612D52DB1683D6892` |
| A | `86E4807BDF42BB083118BC9ECEC257DB414607589848D85CE20DF75D5043A825` |
| B | `C1E65667BC29C745996C5C6D38F6845FCA16641E5E953C722D3446E547CDCA67` |
