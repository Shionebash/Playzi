# P7 · Audio en Rust con Playzi visible

**P7 cerrado con la [serie piloto de música real](../benchmarks/2026-12-15-win11-p7.md).** D queda experimental. La paridad de DSP y las repeticiones se reservan para P10. [P8](p8-video.md) se centra en video. El prototipo D usa Rodio 0.21.1 con CPAL y Symphonia. La opción de compilación `p7-audio` está desactivada por defecto. La [hoja de ruta](../performance.md) prioriza RAM residente y CPU con la ventana abierta. El [Par 01](../benchmarks/2026-12-15-win11-p65.md) sirve como referencia histórica y requiere un nuevo control equivalente para comparar D.

## D1 · Comprobar el motor local

Desde la raíz en PowerShell, con FFmpeg disponible para generar las muestras. El script genera muestras en una carpeta única dentro de `target`. Omitir `-Play` para comprobar solo la decodificación. El último comando emite tres segundos de tono al 10 % de ganancia del reproductor.

```powershell
cargo build --release --locked -p playzi-desktop --features p7-audio --example p7_audio --bin playzi-desktop
./scripts/windows/test-p7-audio.ps1 -Play
```

Comprobar dos canales, 48 kHz y duración cercana a tres segundos. Un error de dispositivo invalida la prueba de salida. El tiempo de encolado excluye la latencia hasta el primer sonido. Registrar también el rechazo de un archivo inválido.

### Resultado D1 · Windows 11, 15 de diciembre de 2026

Compilación release correcta. Rodio 0.20.1 falló al abrir M4A. Con 0.21.1 y lectura desde File se decodificaron WAV y MP3 (3,000 s) y M4A/AAC (3,029 s) en estéreo a 48 kHz. El archivo inválido se rechazó sin pánico. La prueba aislada de salida terminó antes de tiempo. En la sesión de Windows el reproductor completó el M4A en 3,057 s. No se verificó la calidad acústica.

Sonda independiente de 12 s con señal sintética AAC de 440 Hz, estéreo y 48 kHz. Diez lecturas a intervalos aproximados de un segundo dieron 12,10 MiB de conjunto de trabajo total (WorkingSet64) y 2,70 MiB de compromiso privado (PrivateMemorySize64). CSV local en `target/benchmarks/P7-D-probe-89a9c03f-8985-4ba0-858e-3c65a474e7f3.csv`. La columna cpu expresa segundos acumulados. Estas cifras excluyen Playzi, interfaz, red y DSP. P6.5 midió memoria residente privada del árbol completo, por lo que no se puede calcular ahorro entre estas series.

## D2 · Coste del motor dentro de Playzi

Usar una consola nueva y el perfil aislado de P6.5. Preparar un archivo local de música M4A/AAC de más de cinco minutos. El ejemplo espera `target/p7-music.m4a`. Mantener Inicio visible, misma ventana, misma portada y sin reproducción web ni otras acciones. La pista se inicia automáticamente y termina al llegar al final. Los controles web aún no gobiernan D. Para detenerlo antes, salir de la instancia desde la bandeja.

```powershell
$env:PLAYZI_DEV='1'
$env:PLAYZI_ROOT=(Resolve-Path data-dev-desktop/bench).Path
$env:PLAYZI_DISABLE_AUTO_UPDATE='1'
$env:PLAYZI_EXPERIMENTAL_LIBMPV='0'
$env:PLAYZI_EXPERIMENTAL_LIBMPV_BENCH=$null
$env:PLAYZI_EXPERIMENTAL_LIBMPV_TARGET=$null
$env:PLAYZI_P7_AUDIO_FILE=(Resolve-Path target/p7-music.m4a -ErrorAction Stop).Path
$run='P7-D-local-' + (Get-Date -Format yyyyMMdd-HHmmss)
$app=Start-Process ./target/release/playzi-desktop.exe -PassThru -RedirectStandardError "target/$run.log"
./scripts/windows/measure-playzi.ps1 -AppId $app.Id -Run $run -Samples 240 -Gpu
./scripts/windows/summarize-playzi.ps1 -File "target/benchmarks/$run.csv" -First 60 -Count 180 -LogicalProcessors ([Environment]::ProcessorCount)
```

Verificar que la pista sigue sonando durante toda la captura. Descartar errores o silencios. Repetir con el mismo ejecutable en reposo retirando `PLAYZI_P7_AUDIO_FILE`, y con el control C del [protocolo](playback-benchmarks.md) en modo audio usando el mismo archivo. Cerrar la consola al terminar. Compilar sin la opción para retirar D.

## D3 · Música real con la interfaz visible

Compilar como en D1. Abrir una consola nueva desde la raíz. Para uso manual con el perfil aislado de P6.5 ejecutar lo siguiente.

```powershell
$env:PLAYZI_DEV='1'
$env:PLAYZI_ROOT=(Resolve-Path data-dev-desktop/bench).Path
$env:PLAYZI_DISABLE_AUTO_UPDATE='1'
$env:PLAYZI_P7_AUDIO_FILE=$null
$env:PLAYZI_P7_COMPARE=$null
$env:PLAYZI_EXPERIMENTAL_LIBMPV_BENCH=$null
$env:PLAYZI_EXPERIMENTAL_LIBMPV='0'
$env:PLAYZI_P7_AUDIO='1'
$env:PLAYZI_EXPERIMENTAL_LIBMPV_LOG="$PWD/target/p7-manual"
& ./target/release/playzi-desktop.exe
```

Abrir una pista en Música o activar Solo audio. Verificar `P7 ready AAC` en `target/p7-manual.host.log`. El modo Rust reutiliza el resolvedor, el proxy local y los controles del puente nativo. Con libmpv activado tiene prioridad C. Con ambos selectores a cero se usa A+. Salir desde la bandeja y cerrar la consola para retirar los ajustes.

- D admite YouTube DASH AAC itag 140 registrado en el proxy. Lee rangos de hasta 256 KiB, valida Content-Range y mantiene hasta veinte fragmentos PCM de unos 100 ms en Rodio. La red y el decodificador trabajan fuera del callback de audio.
- La vista de video sigue usando WebView2 en D. Si la fuente es incompatible o falla el arranque, el puente vuelve al reproductor web. Descartar esas capturas. Un error posterior al arranque se comunica a la interfaz.
- Verificar pausa, reanudación, búsqueda, volumen, silencio, velocidad, pista siguiente y retorno a video. Quedan fuera de esta prueba Opus, HLS nativo, ecualizador, normalización y crossfade en Rust. La velocidad de Rodio afecta al tono.

### Comparación corta en Windows

Con D1 compilado, `target/libmpv/libmpv-2.dll` disponible y sin otra instancia de la compilación local, ejecutar en PowerShell 7.

```powershell
pwsh -NoProfile -File scripts/windows/compare-p7.ps1
```

El script inicia D, C y A+ por separado sobre el mismo perfil. `PLAYZI_P7_COMPARE=1` solo activa la automatización en la compilación experimental con `PLAYZI_DEV=1` y raíz terminada en `data-dev-desktop/bench`. Se reproduce `0ry5cruKqsw` en Música, sin abrir video. Se solicita una ventana de 1280 × 820 y se registra el tamaño efectivo. Cada instancia termina automáticamente tras unos 79 s. Puede modificar el historial de ese perfil.

El reloj se registra cada tres segundos. Tras detectar al menos trece segundos de reproducción se toman 24 muestras. El resumen usa las muestras 2–21. Revisar los archivos `.ticks` y `.csv` en `target/benchmarks`. Descartar motores incorrectos, pausas, saltos o relojes inmóviles durante la ventana de medición. Las pruebas de controles de D se programan después de la captura. Registrar por separado la espera inicial del resolvedor. Repetir con orden inverso antes de decidir una migración. El objetivo de 150 MiB corresponde al árbol completo de Playzi.
Para volver a analizar una ejecución, pasar su CSV a [summarize-p7.ps1](../../scripts/windows/summarize-p7.ps1) junto con el archivo `.ticks` del mismo nombre en la misma carpeta. El analizador rechaza cambios de motor, tamaño o vista y desviaciones del reloj mayores de 750 ms entre marcas. No detecta microcortes ni verifica acústicamente la salida. La CPU media se calcula sumando porcentajes de procesos en cada muestra y dividiendo por los hilos lógicos. Al analizar en otro equipo indicar `-LogicalProcessors` del equipo de origen.
