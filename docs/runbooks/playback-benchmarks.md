# Pruebas de memoria y reproducción en Windows

[Plan](../performance.md) · [Variantes A–E](../media-engine.md) · [Plantilla de resultados](../benchmarks/playback-results.md)

## Primera sesión con lo que ya existe

1. Desde la raíz, revisar [prerrequisitos](local-dev.md), instalar las dependencias del worker si faltan y cerrar otras instancias de Playzi. Preparar una pista de al menos cinco minutos y un video de duración similar con 1080p disponible. Usar identificadores locales en las notas.
2. Iniciar A con el bloque siguiente en una consola PowerShell nueva. Usar el mismo perfil de compilación, directorio de trabajo y configuración para todas las variantes. La compilación optimizada local no requiere publicar ni incrementar versión. El modo dev puede importar datos de sesión de la instalación y omite atajos globales y actualización automática. Revisar [inicio de escritorio](../../crates/playzi-desktop/src/lib.rs#L19). Para validar controles globales hacer una prueba adicional en una instalación de pruebas.
3. Medir I1, M1, M2 y V2. Repetir V2 con el reproductor externo MPV desde Playzi si está disponible, manteniendo la interfaz abierta y el reproductor integrado detenido. Esta es B. Si no se consigue el mismo códec y resolución, anotar la diferencia y limitar la conclusión.
4. Hacer una pasada de ensayo para confirmar que aparecen todos los procesos. Después repetir cada caso al menos tres veces con arranques independientes. Copiar la [ficha](../benchmarks/playback-results.md) y completar una fila por corrida. C y D requieren prototipos futuros.

```powershell
git rev-parse HEAD
git status --short
cargo build --locked --release -p playzi-desktop
if ($LASTEXITCODE -ne 0) { throw "Falló la compilación" }
$env:PLAYZI_DEV = "1"
$env:PLAYZI_DISABLE_AUTO_UPDATE = "1"
$env:PLAYZI_ROOT = (New-Item -ItemType Directory -Force -Path .\data-dev-desktop\bench).FullName
$desktop = Start-Process -FilePath .\target\release\playzi-desktop.exe -PassThru
$desktop.Id
```

El ejemplo presupone el directorio Cargo predeterminado. Verificar que el PID sigue vivo, el perfil realmente usado y la disponibilidad del worker y las herramientas externas. Registrar ajustes efectivos y cambios locales junto al commit. Para una comprobación rápida también sirve [el modo de desarrollo](local-dev.md), en una serie independiente. Salir desde la bandeja entre corridas y comprobar que se cerraron los procesos asociados.

## Captura reproducible

Para medir una instancia ya abierta, usar el [colector de Windows](../../scripts/windows/measure-playzi.ps1) desde la raíz. Confirmar que hay una única instancia y registrar si corresponde al instalador o a una compilación local.

```powershell
$instances = @(Get-Process -Name playzi-desktop)
if ($instances.Count -ne 1) { throw "Selecciona el PID de la instancia de prueba" }
.\scripts\windows\measure-playzi.ps1 -AppId $instances[0].Id -Run A-I1-01 -Samples 180 -Gpu
$file = '.\target\benchmarks\A-I1-01.csv'
```

El script toma una muestra por segundo y, con `-Gpu`, consulta memoria gráfica cada cinco muestras en un CSV separado con sufijo `-gpu`. Emparejar los CSV por `Sample`. Si faltan contadores, la memoria GPU queda sin medir. El campo `Time` usa la hora local. Para casos continuos marcar los cambios de vista y excluir transiciones del resumen estable. Una instancia ya abierta sirve para una serie exploratoria. Repetir con arranques independientes para decidir una migración. El bloque siguiente es la alternativa manual para CPU y RAM.

En la misma consola, después de estabilizar el caso, cambiar el identificador de corrida y ejecutar el bloque. El ejemplo toma 180 muestras a un intervalo objetivo de un segundo. Conserva el tiempo real, incluso si CIM tarda más. Escribe CSV locales en `target/benchmarks`, excluido por Git. Requiere acceso a los contadores CIM de Windows.

```powershell
$run = "A-V2-01"
$samples = 180
$rootId = $desktop.Id
$folder = New-Item -ItemType Directory -Force -Path .\target\benchmarks
$file = Join-Path $folder.FullName "$run.csv"
if (Test-Path -LiteralPath $file) { throw "Usa otro identificador de corrida" }
$clock = [Diagnostics.Stopwatch]::StartNew()
for ($i = 0; $i -lt $samples; $i++) {
    $start = $clock.ElapsedMilliseconds
    $all = @(Get-CimInstance Win32_PerfFormattedData_PerfProc_Process -ErrorAction Stop |
        Where-Object { $_.IDProcess -gt 0 })
    if ($desktop.HasExited -or $rootId -notin $all.IDProcess) { throw "Playzi no está activo" }
    $ids = @($rootId)
    do {
        $next = @($all | Where-Object {
            $_.CreatingProcessID -in $ids -and $_.IDProcess -notin $ids
        } | Select-Object -ExpandProperty IDProcess)
        $ids += $next
    } while ($next.Count -gt 0)
    $time = $clock.ElapsedMilliseconds
    $all | Where-Object { $_.IDProcess -in $ids } |
        Select-Object @{n='Run';e={$run}}, @{n='Sample';e={$i}}, @{n='Ms';e={$time}},
            Name, IDProcess, CreatingProcessID, WorkingSetPrivate, PrivateBytes, PercentProcessorTime |
        Export-Csv -LiteralPath $file -Append -NoTypeInformation -Encoding UTF8
    $wait = 1000 - ($clock.ElapsedMilliseconds - $start)
    if ($wait -gt 0) { Start-Sleep -Milliseconds $wait }
}
```

Para resumir una captura del colector, usar el [analizador](../../scripts/windows/summarize-playzi.ps1). Elegir el índice inicial a partir de la hora de estabilización. El primer índice es cero. Pasar el número de procesadores lógicos de la máquina de captura cuando se analiza en otro equipo.

```powershell
.\scripts\windows\summarize-playzi.ps1 -File $file -First 0 -Count 180 | Format-Table
```

El resumen incluye RAM, compromiso, CPU, RAM de WebView2 y memoria de GPU si hay muestras. `PeakSample` identifica la muestra de máximo valor para inspeccionar los procesos coincidentes. Para el cálculo manual de memoria, conservar `$file` o asignarle la ruta de un CSV. Se suma el árbol en cada muestra antes de calcular percentiles por rango más próximo. Para un número par de muestras, P50 usa el valor central inferior.

```powershell
$totals = @(Import-Csv -LiteralPath $file | Group-Object Sample | ForEach-Object {
    [pscustomobject]@{
        ResidentMiB = ($_.Group | Measure-Object WorkingSetPrivate -Sum).Sum / 1MB
        CommitMiB = ($_.Group | Measure-Object PrivateBytes -Sum).Sum / 1MB
    }
})
foreach ($metric in 'ResidentMiB','CommitMiB') {
    $values = @($totals | ForEach-Object { $_.$metric } | Sort-Object)
    if (!$values.Count) { throw "Sin muestras" }
    [pscustomobject]@{
        Metric = $metric
        Samples = $values.Count
        P50 = [math]::Round($values[[math]::Ceiling(0.50 * $values.Count) - 1], 1)
        P95 = [math]::Round($values[[math]::Ceiling(0.95 * $values.Count) - 1], 1)
        Peak = [math]::Round($values[-1], 1)
    }
}
```

### Cómo interpretar la captura

- Contrastar el árbol con el Administrador de tareas. Incluir solo los PID de Playzi, WebView2 asociado, Node, MPV, yt-dlp y FFmpeg que correspondan. Un proceso desacoplado o cuyo padre terminó puede escapar al recorrido. Si faltan procesos, corregir la captura o marcarla incompleta. Nunca sumar todos los procesos Edge del equipo. Con libmpv integrado su memoria forma parte del proceso anfitrión.
- `WorkingSetPrivate` mide bytes privados residentes y `PrivateBytes` memoria privada comprometida. Una bajada de residencia con compromiso estable puede ser paginación. No sumar ambos ni sumar la GPU a la RAM. Registrar memoria GPU dedicada y compartida por separado desde las columnas de GPU de Windows. El muestreo puede omitir picos breves.
- Sumar `PercentProcessorTime` por muestra y dividir por procesadores lógicos del equipo para expresar CPU sobre 100 %. Registrar también motor de GPU, actividad de decodificación y cuadros perdidos. Si CIM está bloqueado, usar Monitor de rendimiento de Windows con los contadores equivalentes por PID y anotar el método.
- Para inicio medir desde la acción hasta primer audio o cuadro presentado. Registrar aparte resolución, espera de red y búsqueda hasta reproducción estable. Usar las mismas marcas para todos los motores. [El registro web](../../crates/playzi-core/src/player/external.rs#L296) aporta contexto, pero `canplay` no demuestra presentación. Si faltan marcas usar medición manual etiquetada o dejar pendiente. No inferir latencias de milisegundos del CSV de un segundo.
- Para investigar retención usar una segunda serie con herramientas de desarrollo, inspeccionando heap, nodos separados, contextos de audio y recursos GPU. Mantener las herramientas cerradas durante la serie comparativa.

## Condiciones y escenarios

Mantener equipo, alimentación, plan de energía, versión de Windows, drivers, runtime WebView2, pantalla, DPI, tamaño de ventana, salida de audio y volumen. Fijar pista, intervalo, resolución, FPS, códec, calidad, aceleración, caché, precarga, EQ, crossfade, ambiente, compañera, sesión y servicios. Registrar el nivel real de resolución y si hubo descargas. Separar caché fría de caliente. Un proceso recién iniciado puede tener caché en disco caliente.

Para los casos estables esperar 60 s tras iniciar la acción y capturar 180 s. Para transiciones empezar a capturar antes de la acción y aumentar `$samples` según la duración. Alternar orden A/B y B/A entre repeticiones. Comparar archivos idénticos donde ambos motores admitan esa ruta. Después repetir en red con el mismo contenido. Registrar cualquier adaptación de calidad.

| ID | Acción | Qué observar |
|---|---|---|
| I1 | Inicio en la misma vista, sin reproducir | Estado estable, tiempo hasta interfaz utilizable |
| M1 / M2 | Misma canción visible y después en bandeja, sin video | RAM, CPU, continuidad y tiempo de restauración |
| V1 / V2 / V3 | Mismo tramo a 720p, 1080p y 2160p si está disponible | Códec y FPS efectivos, búfer, decodificación, GPU, pérdidas y cortes |
| C1 | Sin rig, integrado, flotante y ambos si la interfaz lo permite | Diferencia frente a desactivado, FPS y memoria tras cerrar |
| Q1 | Cola de 10 y 1.000 elementos, desplazar y cambiar 20 veces | Nodos DOM, latencia, foco y posición de fila activa |
| X1 | 100 cambios consecutivos entre audio y video, esperar listo en cada cambio. Después detener y esperar 120 s | Muestrear cada 10 cambios, comparar primeros y últimos bloques y retorno a reposo. Repetir con 20 búsquedas repartidas en el video |
| W1 | Confirmar uso de Tier 2, esperar más de 5 min sin nuevas solicitudes y volver a reproducir | PID de Node, RAM recuperada y latencia de reinicio. Si Tier 2 no se activa, marcar pendiente |
| T1 | Alternar bandeja y restauración 10 veces, incluyendo pausa, velocidad distinta de 1 y PiP | Posición esperada, audio doble, latencia y reactivación de GPU |
| S1 | Sesión de 30 min con anfitrión e invitado, cambio de pista, búsqueda, reconexión, OBS y controles remotos | Deriva, eventos duplicados, cola y disponibilidad de controles |
| F1 | Ensayar fuente caducada, desconexión, formato incompatible y motor ausente | Recuperación, mensaje de error, posición y una sola reproducción |

## Regla de decisión propuesta

1. Calcular la mediana de los P50 por corrida y reportar también P95, pico y rango entre corridas. Ahorro relativo = 100 × (referencia − candidato) / referencia. Comparar A+ contra A, C contra A+ en video, C y D contra A+ y entre sí en música. Para C1 usar diferencia absoluta.
2. Como criterio inicial, avanzar si se ahorra al menos 15 % o 50 MiB de RAM residente en el caso objetivo y la diferencia supera la variación entre corridas. Si los rangos se solapan, ampliar a cinco o más repeticiones y dejar el dictamen abierto si persiste el ruido.
3. Investigar si el P95 de RAM, CPU o la mediana de inicio y búsqueda empeoran más del 10 %. Revisar también compromiso, GPU, cortes, crecimiento sostenido y tiempo de restauración. Con pocas acciones informar valores individuales y mediana. Si la referencia es cero, usar diferencias absolutas.
4. Exigir la [matriz funcional](../media-engine.md), reversión probada y coste de distribución revisado antes de cambiar el motor predeterminado. Una mejora de RAM obtenida perdiendo video, calidad o funciones se registra como perfil opcional. Si hay empate, preferir la solución con menor mantenimiento. Registrar la decisión y cómo revertirla.
