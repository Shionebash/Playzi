# P8 · RAM y carga de video con libmpv

**P8 cerrado.** [Migración P9](p9-native.md) · [Resultados del piloto](../benchmarks/2026-12-15-win11-p8.md) · [Hoja de ruta](../performance.md) · [Flujo de reproducción](../flows/playback-and-audio.md) · [Prototipo de audio P7](p7-audio.md)

## Objetivo

Medir Playzi completo con Watch visible a 1080p. El objetivo de producto es ≤300 MiB de memoria privada residente P50. Reducir el tiempo desde abrir el elemento hasta que el reloj avanza con video detectado. Mantener resolución, audio, aceleración, búsqueda y continuidad.

## Cambios y perfiles

El selector de proceso `PLAYZI_P8_VIDEO` afecta solo a video en el host experimental libmpv. El perfil de rendimiento de la interfaz se mantiene fijo. El reproductor predeterminado de Playzi sigue siendo A+.

| Variante del script | PLAYZI_P8_VIDEO | Salida | Red | Memoria |
|---|---|---|---|---|
| baseline | baseline | gpu-next | Proxy original | 24/8 MiB |
| fast | fast | gpu-next | Rangos | 24/8 MiB |
| compact | compact | gpu-next | Proxy original | Compacta |
| balanced | balanced | gpu-next | Rangos | Compacta |
| gpu | balanced | gpu | Rangos | Compacta |
| Aplus | sin efecto | WebView2 | Reproductor web | Configuración habitual |

- **Carga.** El [host](../../crates/playzi-desktop/src/libmpv_host.rs) conserva la caché y deduplicación del resolvedor, la selección de calidad e idioma, los detalles en paralelo y la renovación de fuentes. Para DASH registrado de video y audio asociado, el [proxy](../../crates/playzi-core/src/player/p8_range.rs) traduce una petición abierta en bloques iniciales de hasta 256 KiB y posteriores de hasta 1 MiB. Transmite cada fragmento al socket según llega. Comprueba las posiciones y el tamaño total antes de unir respuestas. Una petición cerrada, una longitud desconocida o un servidor que no acepte la primera respuesta parcial siguen el camino original. Si cambia la longitud tras comenzar, se interrumpe esa respuesta para evitar mezclar archivos. Una fuente renovada de igual longitud permite continuar.
- **Memoria.** El [motor](../../crates/playzi-core/src/player/libmpv.rs) compacto limita la caché de demultiplexación a 6 MiB hacia delante y 2 MiB hacia atrás, con objetivo de 8 s, lectura anticipada de 2 s y búfer de flujo de 256 KiB. Usa dos superficies adicionales de decodificación y profundidad de presentación de uno. No espera a llenar la caché inicial. Verificar redes lentas y 60 fps antes de generalizar.
- **Cola.** El [puente](../../static/js/player/libmpv_bridge.js) envía el avance de video activo al [mismo planificador](../../static/js/player/prefetch.js) que WebView2. Respeta cantidad y retraso configurados. Se excluyen pausa, espera de datos y cargas obsoletas. La pista única del piloto mide el arranque sin precarga de otra pista.

## Prueba automática

Desde la raíz, en PowerShell 7, con el perfil aislado existente en `data-dev-desktop/bench` y la biblioteca compatible en `target/libmpv/libmpv-2.dll`. Cerrar solo la compilación de pruebas anterior. El perfil de pruebas puede registrar historial. Mantener la ventana visible y sin interacción.

```powershell
cargo test --release --locked -p playzi-core --lib p8_
cargo build --release --locked -p playzi-desktop --features p7-audio --bin playzi-desktop
pwsh -NoProfile -File scripts/windows/compare-p8.ps1
```

La compilación incluye P7 para usar el mismo conjunto de funciones que en la fase anterior. El script desactiva el audio Rust. Para repetir una variante pasar por ejemplo `-Variant balanced`. La automatización usa `PLAYZI_P8_COMPARE=1` en modo desarrollo, sin `PLAYZI_P7_COMPARE` y con raíz terminada en `data-dev-desktop/bench`. Abre el video `0ry5cruKqsw`, solicita 1280 × 820, salta al segundo 100 tras 35 s de reproducción y sale de la instancia automáticamente. El control de volumen es de la aplicación.

## Interpretación

- [compare-p8.ps1](../../scripts/windows/compare-p8.ps1) guarda el árbol de la instancia, la GPU y las marcas de reproducción en `target/benchmarks`. Conservar los registros técnicos localmente porque pueden incluir URL de sesión.
- [summarize-p8.ps1](../../scripts/windows/summarize-p8.ps1) acepta `-File` con el CSV principal y busca el archivo `.ticks` contiguo. Usar `-LogicalProcessors 12` al analizar la serie original en otra máquina. Selecciona de 20 a menos de 34 s tras la primera marca de reproducción. Así se excluyen la inicialización de los contadores y la búsqueda programada. Comparar siempre la misma ventana temporal.
- El inicio se registra con un sondeo cada 50 ms del reloj del reproductor, resolución positiva y estado sin pausa ni espera. Los eventos nativos llegan aproximadamente cada 250 ms. La cifra aproxima el inicio, sin medir el instante exacto de presentación. Revisar también el tiempo del resolvedor y cuándo termina la renovación en segundo plano.
- Rechazar cambios de motor o altura. Revisar variaciones del reloj superiores a 750 ms entre marcas, cuadros perdidos, pausas y recuperación del salto. Los contadores web y nativos pueden tener definiciones diferentes. Las muestras de GPU se interpretan por separado.
- Repetir en orden inverso, con caché fría y caliente, listas de dos videos, cambios de calidad, redes lentas y sesiones largas. En cola comprobar que configurar cero desactiva la precarga y que con uno se resuelve solo el siguiente elemento después del retraso. Probar cancelar, avanzar y volver sin audio duplicado.

## Uso manual y reversión

En una consola nueva ejecutar lo siguiente para evaluar el perfil combinado. Para comparar la otra salida cambiar solo `PLAYZI_EXPERIMENTAL_LIBMPV_VO` a `gpu`.

```powershell
$env:PLAYZI_DEV='1'
$env:PLAYZI_ROOT=(Resolve-Path data-dev-desktop/bench).Path
$env:PLAYZI_DISABLE_AUTO_UPDATE='1'
$env:PLAYZI_LIBMPV_PATH=(Resolve-Path target/libmpv/libmpv-2.dll).Path
$env:PLAYZI_EXPERIMENTAL_LIBMPV='1'
$env:PLAYZI_EXPERIMENTAL_LIBMPV_VO='gpu-next'
$env:PLAYZI_P8_VIDEO='balanced'
& ./target/release/playzi-desktop.exe
```

Salir desde la bandeja. Para restaurar los parámetros de red y memoria originales usar `PLAYZI_P8_VIDEO=baseline`. Para volver a A+ desactivar `PLAYZI_EXPERIMENTAL_LIBMPV` y `PLAYZI_P7_AUDIO` o cerrar la consola de pruebas.
