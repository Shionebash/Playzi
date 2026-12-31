# Fase 2 · Consumo de Playzi con libmpv en Windows

## Resultados

[Datos por intervalo](fase2-muestras.csv). Cada celda muestra la media y el máximo observado. Las tres ejecuciones de vídeo por variante representan 90 intervalos por versión.

| Escenario | CPU % | RAM privada MiB | GPU % | Decodificación % | 3D % |
|---|---:|---:|---:|---:|---:|
| Reposo B | 0,091 / 1,064 | 101,10 / 101,79 | 0,001 / 0,034 | 0 / 0 | 0 / 0,002 |
| Vídeo A | 0,609 / 1,918 | 212,26 / 223,49 | 4,565 / 5,368 | 4,565 / 5,368 | 0,183 / 0,224 |
| Vídeo B | 0,548 / 1,535 | 188,94 / 196,82 | 4,657 / 6,357 | 4,625 / 5,854 | 0,918 / 6,357 |

En vídeo se ahorraron **23,33 MiB de RAM privada media (11,0 %)**. Las diferencias por par fueron 22,48, 24,07 y 23,43 MiB. El pico bajó 26,67 MiB. La CPU media bajó 0,061 puntos porcentuales. La GPU media subió 0,092 puntos. B2 registró una ráfaga 3D de hasta 6,36 %, mientras que las otras cinco ejecuciones promediaron en torno al 0,18 % en 3D. Se incluye B2 en las medias. La evidencia más consistente es el ahorro de memoria. No se atribuye al cambio una mejora de GPU.

### Decisión sobre solo audio

La variante experimental B también aplicaba la caché automática al modo solo audio. Con la caché original, las dos medias de CPU fueron 0,137 % y 0,138 % (`f2audioA` y `f2audioA2`). Con la automática fueron 0,454 % y 0,192 % (`f2audio` y `f2audioB2`). El primer ensayo de B incluye un pico de 3,467 %. La RAM media pasó de 110,05 a 109,00 MiB. El ahorro de 1,05 MiB no justificó el riesgo de más CPU. El ejecutable final limita la optimización al modo vídeo y mantiene la política original en solo audio.

### Comprobación del ejecutable final

| Modo | CPU media | RAM privada media | GPU media |
|---|---:|---:|---:|
| Vídeo 1080p, dos ejecuciones | 0,669 % | 187,83 MiB | 5,040 % |
| Solo audio, una ejecución | 0,133 % | 111,01 MiB | 0,000 % |

El registro confirmó `cache=auto` y D3D11VA en vídeo. La segunda ejecución se llamó por error `f2finalAudio` sin indicar el modo de audio. La columna Mode y el registro confirman vídeo, así que se incluye como segunda prueba de vídeo junto con `f2finalVideo`. La prueba de audio se repitió como `f2finalAAC` con `-Mode audio`. El registro confirmó AAC sin vídeo ni cambio a caché automática. Estas comprobaciones posteriores a la recompilación se presentan por separado de los tres pares. La RAM se mantuvo por debajo de 190 MiB de media en las dos pruebas finales. CPU y GPU superaron en promedio la referencia inicial. Sin pares simultáneos de control en esta última serie, no se puede determinar la causa.

La compilación release terminó correctamente y pasaron las cuatro pruebas de libmpv. Se conservan 420 intervalos en 14 ejecuciones, sin contar el piloto. Para repetir la validación final ejecutar el script dos veces en modo vídeo y una con `-Mode audio`, utilizando nombres de ejecución nuevos.

## Alcance

Medición local de Playzi Desktop 1.5.2 compilado en release sobre Windows con Ryzen 5 5600G (12 procesadores lógicos) y RTX 3060. El banco integrado de `libmpv_bench.rs` carga WebView2 y abre libmpv en el proceso de Playzi. Se usa un perfil de desarrollo separado, el mismo para las dos variantes, sin actualizaciones automáticas. El lanzamiento pide una ventana oculta. El banco crea su propia superficie de vídeo. No equivale a navegar por YouTube, minimizar a la bandeja o abrir una mascota flotante.

El clip de 30 s se reproduce en bucle. Es un MP4 H.264 de 1920 × 1080 con audio AAC. La salida de vídeo usa gpu-next con D3D11VA, confirmada en los registros. En solo audio se abre el mismo contenedor con la pista de vídeo desactivada. En reposo se inicia la aplicación sin activar el banco de reproducción. Se descartó una prueba piloto concurrente con Cargo por saltos de reproducción. El ensayo mide consumo después del arranque, no latencia de inicio.

## Implementación

En [libmpv.rs](../../crates/playzi-core/src/player/libmpv.rs), el motor forzaba `cache=yes` en todas las cargas, con límites predeterminados de 24 MiB hacia delante y 8 MiB hacia atrás. En modo vídeo, `load_url` aplica `cache=auto` cuando la fuente principal y las pistas externas son rutas absolutas de disco. Las rutas UNC, relativas, URL, proxy local y pistas mixtas mantienen `yes`. La clasificación se basa en la ruta. Una unidad de red asignada a una letra puede parecer local. No se inspecciona el sistema de archivos ni se cambian la calidad, el decodificador o los límites de red.

La decisión se vuelve a aplicar al cargar cada fuente porque el motor puede reutilizarse. La prueba de selección cubre archivos, pistas externas, proxy, HTTP y recursos compartidos. La prueba con la DLL local comprueba el cambio de `auto` a `yes` en la misma instancia. No se hicieron solicitudes de streaming para probar la caché.

## Método

[measure-phase2.ps1](../../scripts/windows/measure-phase2.ps1) inicia su propio proceso, espera 12 s, toma una referencia y recoge 30 intervalos de aproximadamente un segundo. Incluye la instancia y sus descendientes, entre ellos WebView2. Cierra exclusivamente la instancia creada al terminar. Los CSV contienen métricas agregadas. Los registros de diagnóstico permanecen en `target/benchmarks`.

- CPU del equipo en porcentaje. Diferencia de tiempo acumulado de los procesos presentes en ambos extremos del intervalo, dividida por el tiempo transcurrido y por 12. Los procesos muy breves pueden quedar fuera.
- RAM en MiB. Suma del conjunto de trabajo privado residente (`WorkingSetPrivate`). No incluye memoria compartida ni VRAM.
- GPU en porcentaje. Diferencia de `RunningTime` con respecto al reloj del contador de Windows en unidades de 100 ns. Se suman los procesos de cada motor físico y se elige el motor más ocupado de cada intervalo. Se conservan también las columnas 3D y VideoDecode. Los porcentajes de los motores no se suman entre sí.
- La media es aritmética entre muestras. El pico corresponde al máximo observado. Las comparaciones de vídeo usan el orden A1, B1, B2, A2, A3, B3 para reducir el sesgo del orden de ejecución. A es el código anterior a la optimización, B incluye la selección de caché en ambos modos. La compilación final conserva el cambio solo en vídeo. Los ensayos cortos no caracterizan fugas de memoria o sesiones largas.

## Reproducción

Requiere Windows, PowerShell 7, los contadores CIM de GPU, `target/libmpv/libmpv-2.dll` y el clip en `target/benchmarks/stage1-1080p.mp4`. Usar nombres de ejecución nuevos. Guardar el ejecutable anterior en `target/benchmarks/phase2-base/playzi-desktop.exe` antes de compilar la variante nueva. No ejecutar Cargo durante las mediciones. Los comandos con el código final reproducen la política final. Para repetir el experimento B en audio hay que aplicar la selección de caché también en modo solo audio en una compilación de prueba.

```powershell
cargo build --release --locked --offline -p playzi-desktop
pwsh -NoProfile -File scripts/windows/measure-phase2.ps1 -Baseline -Run base1
pwsh -NoProfile -File scripts/windows/measure-phase2.ps1 -Run actual1
pwsh -NoProfile -File scripts/windows/measure-phase2.ps1 -Run actual2
pwsh -NoProfile -File scripts/windows/measure-phase2.ps1 -Baseline -Run base2
pwsh -NoProfile -File scripts/windows/measure-phase2.ps1 -Mode idle -Run reposo
pwsh -NoProfile -File scripts/windows/measure-phase2.ps1 -Mode audio -Run audio
pwsh -NoProfile -File scripts/windows/measure-phase2.ps1 -Baseline -Mode audio -Run audioBase1
pwsh -NoProfile -File scripts/windows/measure-phase2.ps1 -Baseline -Run base3
pwsh -NoProfile -File scripts/windows/measure-phase2.ps1 -Run actual3
pwsh -NoProfile -File scripts/windows/measure-phase2.ps1 -Baseline -Mode audio -Run audioBase2
pwsh -NoProfile -File scripts/windows/measure-phase2.ps1 -Mode audio -Run audio2
cargo test --locked --offline -p playzi-core --lib player::libmpv::tests
```

### Identificación por SHA-256

| Recurso | SHA-256 |
|---|---|
| Clip | `3B8EC7065FA71734DDBC24AC3044DD6D32B6D90C9EE35EEA21F20917405022CC` |
| DLL | `0CDEA144D82472C0FA7B74E6184D30CBEA123D2BCAD9F4F8DEC9BDED4FCCB62A` |
| A | `446E6079D1E0716F1D2D6D84166AE76C85C3ACEB9EFA4182A524CD6F47A649B4` |
| B | `D2EE97E0BB8155503585DE153AFD68B53386817D3799CB4813DF0C26BE107A8E` |
| Final | `30FCB907A9C861FA084FA6A92A6DF2F1F89D706D40499F28B7A047C4EA88805B` |
