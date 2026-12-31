# Vídeo 4K a pantalla completa con mascota Live2D

## Resultados

Se recogieron 1.860 muestras en dos sesiones independientes y un tramo de recuperación. Se conservan los CSV de [referencia](4k-screenB.csv), [ajuste](4k-screenC.csv) y [recuperación](4k-screenC.recovery.csv). Cada sesión con mascota flotante tuvo 900 intervalos, durante 916,85 y 919,55 segundos respectivamente.

| Métrica | Media inicial | Media ajustada | P95 ajustado | Pico ajustado |
|---|---:|---:|---:|---:|
| CPU del equipo (%) | 2,64 | 3,18 | 4,48 | 7,16 |
| RAM privada residente (MiB) | 391,39 | 384,34 | 425,56 | 468,71 |
| GPU, motor más ocupado (%) | 18,33 | 18,45 | 19,61 | 23,29 |
| Motor 3D (%) | 4,10 | 3,60 | 4,20 | 5,11 |
| VRAM dedicada (MiB) | 675,36 | 651,35 | 649,46 | 823,06 |
| Memoria gráfica compartida (MiB) | 29,01 | 30,72 | 39,25 | 87,68 |
| Memoria privada comprometida (MiB) | 806,73 | 799,66 | 871,62 | 1014,46 |

La VRAM media bajó 24,02 MiB (3,56 %). Los picos puntuales, que elevan la media por encima del P95, apenas cambiaron desde los 825,37 MiB iniciales. La decodificación dominó el uso de GPU. La CPU subió 0,54 puntos, de los cuales 0,37 corresponden a WebView2. Hubo una sola pasada por versión, con distinta actividad de la interfaz y diagnóstico adicional en la segunda. No se puede aislar el efecto del ajuste en CPU o RAM.

Live2D registró unos 24,42 y 24,32 FPS, respectivamente. En la segunda ejecución, incluyendo la recuperación, las 98 consultas del decodificador dieron cero descartes. En salida hubo 97 lecturas de cero y una de tres cerca del cambio de tamaño. El contador de desajustes temporales no estuvo disponible. Las consultas espaciadas y los reinicios del clip pueden omitir incidencias. La referencia no incluía esos contadores.

## Seguimiento de memoria

| Métrica | Referencia primeros → últimos 60 intervalos | Ajuste primeros → últimos 60 intervalos | Media de 60 intervalos tras cerrar la flotante |
|---|---:|---:|---:|
| RAM privada (MiB) | 370,31 → 425,65 | 369,88 → 416,70 | 333,82 |
| RAM privada de WebView2 (MiB) | 207,64 → 252,99 | 202,18 → 245,69 | 159,59 |
| Comprometida (MiB) | 808,55 → 851,87 | 806,81 → 839,88 | 795,89 |
| VRAM (MiB) | 686,60 → 680,42 | 661,95 → 656,43 | 715,51 |
| Handles | 4596 → 4564 | 4614 → 4560 | 4184 |
| Procesos | 9 → 9 | 9 → 9 | 8 |

La RAM aumentó en ambas sesiones. En la ajustada, WebView2 explica 43,51 de los 46,82 MiB de incremento. Tras cerrar la ventana flotante durante 61,44 segundos, la RAM media bajó 82,88 MiB y salió un proceso. No se observó crecimiento sostenido de VRAM ni de handles durante la reproducción flotante. La recuperación de RAM es compatible con recursos asociados a la ventana. Sigue pendiente descartar una fuga lenta con la ventana abierta durante horas y perfiles del heap.

Al cerrar la flotante el modelo integrado volvió a dibujar unos 100 fotogramas cada cuatro segundos en un lienzo de 980 × 1273 detrás del vídeo. La VRAM subió 59,08 MiB de media. Este cambio de carga impide interpretar la diferencia como memoria retenida. La superposición la crea el banco de prueba. Antes de modificar la política de visibilidad del producto conviene verificar el comportamiento con navegación real.

Las cinco pruebas específicas de libmpv pasaron. Se verificó la alineación de la versión 1.5.2.

## Equipo y alcance

Playzi Desktop 1.5.2 en Windows, Ryzen 5 5600G con 12 procesadores lógicos y RTX 3060. La fuente local es un clip de 30 segundos en bucle con vídeo H.264 de 3840 × 2160 a 30 FPS y audio AAC. Se utilizó libmpv con gpu-next y D3D11VA. El monitor principal tiene 2560 × 1440 píxeles. El ensayo mide la decodificación 4K y el escalado a 1440p a pantalla completa sin bordes. Una pantalla UHD física, HDR, otros códecs, 60 FPS y streaming necesitan ensayos propios.

Se ejecutó el banco combinado sobre WebView2 en un perfil aislado, con la ventana de la mascota mostrando el modelo Live2D y el modelo integrado en pausa. La instrumentación envía la posición de libmpv a la interfaz. Se redimensionó el host Win32 del vídeo directamente. No se ensayó el botón de pantalla completa de la interfaz ni se midió la oclusión por otras aplicaciones. El primer intento se descartó por un desplazamiento del marco. El script ahora quita el marco solo en la instancia de prueba, comprueba los límites del host cada intervalo y verifica la salida de mpv al resumir.

## Implementaciones

- [Motor libmpv](../../crates/playzi-core/src/player/libmpv.rs). Se fijó hwdec-extra-frames en 4 para vídeo integrado en Windows con gpu-next y auto-safe. En este equipo el registro de libmpv confirmó 30 superficies antes y 28 después. El códec determina el resto del conjunto. Si la opción no está disponible se conserva el comportamiento de la biblioteca. Los perfiles compact y balanced mantienen sus 2 fotogramas adicionales. Se añadió una prueba de selección que cubre audio, ventana, motor, perfil y decodificador.
- [Banco de vídeo](../../crates/playzi-desktop/src/libmpv_bench.rs). Con ui-bench y el modo combinado, se consultan cada diez segundos los contadores de descarte del decodificador y de salida, además de los desajustes temporales. Un valor ausente indica que la métrica no está disponible.
- [Medición](../../scripts/windows/measure-phase2.ps1). Fullscreen activa la geometría y los contadores de memoria gráfica. ArchivedCombined usa la compilación anterior del ensayo combinado. CheckRecovery cierra la mascota y toma otras 60 muestras mientras continúa el vídeo y se reactiva el modelo integrado detrás del vídeo.
- [Resumen](../../scripts/windows/summarize-fullscreen.ps1). Verifica resolución, decodificación, actividad de la mascota y muestras consecutivas. Calcula medias, percentil 95 por rango más próximo, máximos y medias de los primeros y últimos 60 intervalos.

## Método

Cada serie comienza tras el arranque, el cambio de tamaño y cinco segundos de estabilización. Windows proporciona contadores CIM para Playzi y sus descendientes, incluidos los procesos WebView2. CPU es el porcentaje del equipo. RAM es el conjunto de trabajo privado y Commit representa los bytes privados comprometidos. GPU es el mayor porcentaje entre motores físicos, sumando primero los procesos por motor. Se muestran también decodificación y 3D por separado. No se suman porcentajes de motores distintos.

VramMiB y SharedMiB suman DedicatedUsage y SharedUsage de GPUProcessMemory por PID. Son atribuciones por proceso de Windows, sensibles a recursos compartidos entre procesos. No representan la ocupación física global de la tarjeta. Las muestras se toman aproximadamente cada segundo y Seconds mide tiempo transcurrido. La actividad de Live2D se estima con dibujos completados por PIXI en intervalos nominales de dos segundos.

## Reproducción

Preparar los recursos del [ensayo combinado](uso-combinado.md). Usar nombres de ejecución nuevos. La referencia requiere conservar su ejecutable instrumentado en target/benchmarks/combined-optimized antes del cambio. Omitir la orden con ArchivedCombined si no se dispone de él. No ejecutar Cargo ni otra instancia del ensayo durante la medición.

```powershell
$measure = "scripts/windows/measure-phase2.ps1"
$summary = "scripts/windows/summarize-fullscreen.ps1"
pwsh -NoProfile -File $measure -Run ref4k -Mode combined -Media 2160 -Fullscreen -ArchivedCombined -Samples 900
pwsh -NoProfile -File $summary -Run ref4k
cargo build --release --locked --offline -p playzi-desktop --features ui-bench
pwsh -NoProfile -File $measure -Run opt4k -Mode combined -Media 2160 -Fullscreen -CheckRecovery -Samples 900
pwsh -NoProfile -File $summary -Run opt4k
cargo test --locked --offline -p playzi-core --lib player::libmpv::tests
cargo build --release --locked --offline -p playzi-desktop
```

### Identificación por SHA-256

| Recurso | SHA-256 |
|---|---|
| Clip | 44FA3CD2F1E9FE59560F2A6E20C1B0D427E735E9A99D7AB612D52DB1683D6892 |
| Referencia screenB | C1E65667BC29C745996C5C6D38F6845FCA16641E5E953C722D3446E547CDCA67 |
| Ajuste screenC | 6D37A76C374985FF4B47F268C4E7E3E38CF75C6D257DA390C1B8D5F7E52F5777 |
