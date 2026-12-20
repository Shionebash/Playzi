# P6.5 · Coste de la interfaz y de la reproducción en Windows

**Cerrado por alcance con el Par 01.** Los resultados son preliminares. Se aplazan los pares 02–03, bandeja y pruebas de interfaz. Se conserva A+ como predeterminado y se continúa con [P7](../runbooks/p7-audio.md). [Resultados P6.5](../benchmarks/2026-12-15-win11-p65.md) · [Hoja de ruta](../performance.md) · [Protocolo general](playback-benchmarks.md) · [Ficha de resultados](../benchmarks/playback-results.md) · [Diseño de motores](../media-engine.md)

## Pregunta y punto de partida

¿Cuánto consumo se puede recuperar manteniendo la interfaz actual y cuánto exige separar la reproducción de la ventana principal? Mantener A+ como predeterminado mientras se mide C. Tomar decisiones independientes para video, música visible y música en bandeja.

| Referencia histórica | RAM privada residente P50 | CPU P50 | Contexto |
|---|---:|---:|---|
| [A+ I1](../benchmarks/2026-12-15-win11-aplus.md) | 195,37 MiB | 0 % | Para ti, perfil de pruebas |
| A+ V2 / M1 | 441,73 / 333,52 MiB | 1,75 / 0,42 % | Video HLS y solo audio |
| [B V2](../benchmarks/2026-12-15-win11-p6-mpv.md) | 555,63 MiB | 0,42 % | MPV externo, VP9 |
| [C V2 / M1, etapa 2](../benchmarks/2026-12-15-win11-p6-libmpv.md) | 309,73 / 151,59 MiB | 0 / 0 % | Clip local, interfaz inicial |
| C V2 / M1, etapa 3 | 631,36 / 352,90 MiB | 0,42 / 0,42 % | DASH, Watch, biblioteca completa |

Las cifras orientan el diseño. Cambiaron perfil, superficie, protocolo y duración. No asignar los 189,63 MiB de diferencia en video exclusivamente a libmpv. El proceso gráfico de Chromium también participa en la composición de la interfaz. Su RAM privada y los contadores de GPU son medidas distintas.

Para resolver discrepancias entre tablas, conservar los CSV y recalcular por rango. Por ejemplo, A+ V2 60–224 da P95 residente 488,02 MiB, B V2 60–228 da 557,63 MiB y A+ M1 60–239 da P50 comprometido 453,74 MiB. No mezclar estas ventanas con las que incluyen el final de pista.

## 1. Preparar una referencia común

1. En la raíz del repositorio abrir una consola PowerShell nueva. Aplicar los [prerrequisitos locales](local-dev.md). Usar Windows x64, un solo binario release para el par A+/C y la misma DLL que en P6 si está disponible. Registrar commit, cambios locales y hash de ambos archivos. No cambiar versión ni instalar sobre el perfil habitual.
2. Utilizar un perfil aislado persistente en `data-dev-desktop/bench`. Verificar que tenga biblioteca, cola y recomendaciones representativas. Si está vacío, preparar una colección de prueba desde la interfaz y usarla en ambos motores. La primera prioridad es igualar las dos corridas. Una serie con otro perfil se etiqueta por separado. El modo dev puede importar la sesión instalada y omite algunos controles globales. Mantener el perfil y registros privados fuera de Git.
3. Fijar en ajustes perfil equilibrado, 1080p, aceleración activa, precarga 1, crossfade 0, ambiente y tema dinámico activos, compañera contraída y flotante cerrada. Fijar volumen, velocidad 1×, EQ, normalización, subtítulos y autoplay. Desactivar cambios automáticos de pista, descargas, Party y OBS durante la serie básica. Anotar las funciones que C aún no soporta.
4. Mismo monitor, DPI, frecuencia, energía y posición. Usar como referencia el tamaño de P6, 1743 × 917. Registrar por separado área cliente en píxeles físicos y rectángulo del video. Si no se reproduce exactamente ese tamaño, congelar el tamaño alcanzable para ambos. Mantener la ventana visible, sin oclusión ni herramientas de desarrollo.
5. Fijar una fuente de al menos seis minutos, el mismo segundo inicial y el mismo intervalo. Intentar la fuente de etapa 3 (`0ry5cruKqsw`) si cubre la duración. Si no, usar otra para todo el par. Registrar resolución efectiva, FPS, códecs, pistas, transporte y decodificador. Si difieren HLS y DASH, clasificar el resultado como comparación de rutas completas. Para aislar el motor hace falta alimentar ambos con los mismos bytes y pistas.
6. Realizar un ensayo sin puntuar por variante. Separar caché caliente de arranque frío. No borrar datos del usuario. Cerrar por completo la instancia de prueba entre corridas, comprobando que termina su PID y sus hijos. Alternar tres pares A+/C, C/A+, A+/C. Invertir el orden inicial en la siguiente serie.

## 2. Ejecutar ahora con los scripts existentes

### Compilar una vez

```powershell
git rev-parse HEAD
git status --short
cargo build --locked --release -p playzi-desktop
if ($LASTEXITCODE -ne 0) { throw "Falló la compilación" }
$exe = (Resolve-Path .\target\release\playzi-desktop.exe).Path
Get-FileHash -LiteralPath $exe
$env:PLAYZI_ROOT = (New-Item -ItemType Directory -Force -Path .\data-dev-desktop\bench).FullName
$env:PLAYZI_DEV = '1'
$env:PLAYZI_DISABLE_AUTO_UPDATE = '1'
Remove-Item Env:PLAYZI_EXPERIMENTAL_LIBMPV_BENCH, Env:PLAYZI_EXPERIMENTAL_LIBMPV_TARGET -ErrorAction SilentlyContinue
```

El último comando limpia solo dos variables de esta consola. El modo [sonda automática](../../crates/playzi-desktop/src/libmpv_bench.rs) reproduce por fuera del flujo Watch y falsearía esta comparación.

### Arrancar una corrida

Editar las cuatro variables iniciales en cada ejecución. Usar `Aplus` o `C`. El ejemplo inicia el primer video de referencia. La ruta de la DLL se puede indicar mediante `PLAYZI_LIBMPV_PATH` antes del arranque si [el detector](../../crates/playzi-core/src/player/libmpv.rs) no la encuentra automáticamente.

```powershell
$motor = 'Aplus'
$caso = 'V2'
$variante = 'base'
$repeticion = '01'
if ($motor -notin 'Aplus','C') { throw "Motor desconocido" }
$run = "P65-$motor-$caso-$variante-$repeticion"
if (Test-Path ".\target\benchmarks\$run.csv") { throw "Elige otro ID" }
$env:PLAYZI_EXPERIMENTAL_LIBMPV = if ($motor -eq 'C') { '1' } else { '0' }
$env:PLAYZI_EXPERIMENTAL_LIBMPV_VO = 'gpu-next'
$desktop = Start-Process -FilePath $exe -WorkingDirectory $PWD.Path -PassThru
$desktop.Id
```

Abrir la vista y la pista desde la aplicación. Para C verificar la barra acoplada `#libmpvBar`, avance del reloj y carga nativa correcta según [el puente](../../static/js/player/libmpv_bridge.js) y [el host](../../crates/playzi-desktop/src/libmpv_host.rs). Si se activó el respaldo web, conservar el registro como fallo de C. Para A+ verificar el reproductor web. El ID del CSV solo etiqueta la prueba, no activa el escenario ni cambia la UI.

### Capturar desde el primer cuadro o audio estable

```powershell
if ($desktop.HasExited) { throw "La instancia ya terminó" }
.\scripts\windows\measure-playzi.ps1 -AppId $desktop.Id -Run $run -Samples 240 -Gpu
$file = ".\target\benchmarks\$run.csv"
$threads = [Environment]::ProcessorCount
.\scripts\windows\summarize-playzi.ps1 -File $file -First 60 -Count 180 -LogicalProcessors $threads | Format-Table
```

Descartar las 60 primeras muestras del resumen estable. Confirmar en `Ms` que transcurrieron al menos 60 s y revisar huecos. Si la pista termina o cambia de calidad, conservar la corrida etiquetada y repetir con mayor margen. Medir arranque y cambios de pista en capturas aparte iniciadas antes de pulsar reproducir. Registrar el primer cuadro o audio real además del evento de listo. No deducir milisegundos del muestreo de CPU.

## 3. Orden de las pruebas

### Bloque A · Igualar la experiencia real

| Caso | Acción | Qué permite distinguir |
|---|---|---|
| I1 | Abrir Para ti sin reproducir, mismos elementos y desplazamiento | Diferencia previa al uso del motor |
| V2 | Reproducir el mismo tramo 1080p en Watch | Coste completo de video y UI |
| M1-frío | Arrancar directamente en música sin reproducir video antes | Coste de audio sin historial de superficies de video |
| M1-después | Arrancar de nuevo, reproducir 120 s de video, cambiar a solo audio y verificar posición | Retención posterior a video frente a M1-frío |
| M2-min | Desde M1, pulsar minimizar y comprobar el avance al volver | Efecto de la barra de tareas |
| M2-tray | En otra corrida, habilitar minimizar a bandeja y cerrar con X. Confirmar PID vivo, audio y restauración | Política de memoria del WebView al ocultar |
| M2-lite | Repetir M2-tray con perfil Lite y anotar ajustes efectivos | Efecto conjunto del perfil |

Empezar por V2 y M1-frío para A+ y C. Después completar las demás filas. Para M2 mantener `AUTO_AUDIO_ONLY_IN_TRAY=false` y partir de audio. Probar el cambio automático desde video en T1 aparte. Si no se confirma la entrada a bandeja o la aplicación de LOW, registrar la acción observada y dejar la política sin verificar.

### Bloque B · Aislar costes de la interfaz

Repetir V2 y M1-después con una sola diferencia respecto a base. Restaurar el control entre filas. Priorizar las filas disponibles antes de instrumentar otras.

| ID | Intervención | Disponibilidad y control |
|---|---|---|
| U1 | Apagar Ambiente en el reproductor | Disponible. Confirmar su estado en cada ruta. Si ya estaba inactivo, marcar N/A |
| U2 | Comparar 1280 × 720 y 2560 × 1440 | Redimensionado manual. Medir el área real. No confundir maximizar con pantalla completa. Si cambia el área de video, informar coste combinado |
| U3 | Desactivar tema dinámico manteniendo ambiente fijo | Usar el ajuste existente y reiniciar. Mantener la misma portada |
| U4 | Omitir miniaturas y avatares conservando la geometría | Requiere instrumentación. Sustituir antes de asignar src, srcset y fondos. Ocultar por CSS tras cargar no aísla decodificación |
| U5 | Desactivar blur, backdrop-filter y sombras de forma separada | Requiere estilos de prueba. Mantener tamaños, colores, opacidad y posición |
| U6 | Detener animaciones CSS y después callbacks de dibujo decorativos | Requiere instrumentación. Conservar reloj, controles, subtítulos y reproducción |
| U7 | WebView vacío, después estructura sin datos y finalmente vista completa | Requiere página de prueba. Mantener Tauri, servicios, tamaño y perfil idénticos. Medir primero sin reproducción |
| U8 | Destruir y recrear el WebView manteniendo audio nativo | Requiere desacoplar sesión. Hacer solo con C o D cuando el motor sobreviva a la ventana |

Para filas experimentales añadir selectores exclusivos de desarrollo en [inicio de escritorio](../../crates/playzi-desktop/src/lib.rs), [arranque JS](../../static/js/main.js), [tema](../../static/js/theme.js), [utilidades](../../static/js/utils.js) y [estilos](../../static/styles.css). Registrar el modo activo antes de pintar. Usar el mismo binario instrumentado con los selectores apagados como control. Estas filas no tienen interruptores implementados por este documento.

En U8 separar ocultar, suspender y destruir. Comprobar que el proceso principal sigue vivo, el reloj avanza y desaparece el renderizador correspondiente. Cerrar la flotante y otras vistas antes de medir. Restaurar desde bandeja y verificar posición, volumen, pausa, cola, teclas multimedia y ausencia de reproducción duplicada. Si se pierde la sesión, documentar la dependencia de JS y pasarla a P9. No cerrar la ventana propietaria del video nativo durante una prueba de video.

### Bloque C · Separar los picos del coste estable

- Repetir la misma cola con precarga 0, 1 y 10. Capturar desde antes del primer play hasta 60 s después del cambio de pista. Revisar juntos PID, padre y hora del máximo. Distinguir Node hijo de yt-dlp del worker persistente.
- Para C comparar `PLAYZI_EXPERIMENTAL_LIBMPV_VO=gpu-next` con `gpu`, reiniciando y verificando el VO efectivo. Mantener decodificador, caché y ventana. No combinar este cambio con U1–U8.
- Para investigar retención repetir diez ciclos video → audio → video y medir otros 120 s tras detener. Comparar compromiso y residencia al mismo punto de cada ciclo. Un pico aislado o memoria reutilizable no demuestra una fuga.

## 4. Criterios originales si se retoma el estudio

Copiar la [ficha](../benchmarks/playback-results.md) a `docs/benchmarks/AAAA-MM-DD-win11-p65.md`. Guardar CSV originales localmente en `target/benchmarks`. Registrar por corrida ID, orden, hash, perfil, tamaño, motor efectivo, fuente anonimizada, intervalo, transporte, códec, FPS, decodificador y fallos. No publicar registros con datos de sesión.

| Par / caso | Control y variante | RAM P50 / P95 / pico | Compromiso P50 | CPU media / P50 / P95 | GPU dedicada / compartida | Cortes, cuadros y restauración | Decisión |
|---|---|---|---|---|---|---|---|
| 01 / V2 | A+ frente a C | Pendiente | Pendiente | Pendiente | Pendiente | Pendiente | Abierta |

- Sumar procesos por muestra antes de calcular percentiles. Separar ejecutable, WebView2, auxiliares y memoria GPU. Para CPU media promediar las sumas normalizadas por procesadores lógicos. El analizador entrega percentiles. Un P50 de cero puede ocultar actividad.
- Usar la mediana de P50 de las corridas y mostrar los rangos y diferencias por par. Ahorro = control − variante. Porcentaje = 100 × ahorro / control. Si el control es cero, informar solo la diferencia absoluta. Comparar además el incremento V2 menos I1 de cada motor para detectar diferencias de partida.
- Si hay solapamiento o resultados contradictorios, ampliar a cinco pares. Investigar empeoramientos superiores al 10 % en P95 de RAM, CPU o latencias. Rechazar ahorros obtenidos por pérdida de calidad o cortes.
- Si C ahorra al menos 50 MiB en video en condiciones equivalentes y supera la variación, avanzar a validación funcional de P6. Una ventaja solo de CPU puede justificar conservarlo como opción. Para cambiar el predeterminado exigir también la [matriz funcional](../media-engine.md).
- Si una intervención de UI ahorra 15 % o 50 MiB de forma repetible, validarla por separado antes de combinar cambios. Si M1-frío es bajo y M1-después alto, priorizar liberar superficies de video. Si ambos son altos y domina WebView2, priorizar U8/P9. Comparar P7 con el mismo coste de interfaz.
- Cerrar P6.5 cuando estén documentados los pares básicos, las intervenciones probadas, sus limitaciones y una decisión por modalidad. Registrar explícitamente las pruebas bloqueadas por arquitectura y su fase de destino. Al terminar salir de la instancia de prueba desde la bandeja y cerrar la consola para retirar las variables temporales.
