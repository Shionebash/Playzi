# Live2D y WebView2 en Windows

## Resultados

En Compañera minimizada, la CPU media bajó un **89 %** y la RAM privada se redujo **55,03 MiB (34 %)**. WebView2 pasó de 151,68 a 96,34 MiB en ese estado. La GPU dejó de registrar actividad de renderizado y el modelo volvió a dibujarse al restaurar la ventana en ambas ejecuciones. En Inicio minimizado se ahorraron 23,89 MiB.

[432 muestras de consumo](live2d-webview2.csv) · [Registro de fotogramas y llamadas](live2d-fotogramas.csv)

Cada celda muestra la media anterior → posterior. Hay 36 intervalos por versión, vista y fase. El orden de los escenarios y la metodología están descritos más abajo.

| Vista y fase | CPU del equipo % | RAM privada MiB | GPU % | CPU de WebView2 % | RAM de WebView2 MiB |
|---|---:|---:|---:|---:|---:|
| Inicio visible | 0,083 → 0,071 | 103,40 → 102,10 | 0,002 → 0,000 | 0,076 → 0,063 | 94,11 → 93,12 |
| Inicio minimizado | 0,032 → 0,058 | 101,46 → 77,57 | 0,000 → 0,000 | 0,025 → 0,047 | 92,20 → 68,62 |
| Inicio restaurado | 0,036 → 0,064 | 96,63 → 81,34 | 0,000 → 0,003 | 0,015 → 0,043 | 87,43 → 72,38 |
| Live2D visible | 1,059 → 1,140 | 160,32 → 158,40 | 0,230 → 0,250 | 1,049 → 1,129 | 151,76 → 149,55 |
| Live2D minimizado | 1,080 → 0,117 | 160,20 → 105,17 | 0,256 → 0,000 | 1,062 → 0,092 | 151,68 → 96,34 |
| Live2D restaurado | 1,067 → 1,093 | 153,48 → 114,66 | 0,258 → 0,252 | 1,035 → 1,079 | 144,93 → 105,80 |

La mejora se concentra en segundo plano. En Live2D visible la CPU media aumentó 0,081 puntos y la GPU 0,020 puntos. La CPU visible fue mayor en B1 que en A1 y menor en B2 que en A2. En Inicio minimizado la CPU subió 0,026 puntos. Las mediciones cortas no demuestran una reducción de CPU en primer plano ni un ahorro permanente de RAM tras la restauración.

| Live2D | Llamadas al controlador por segundo, A → B | Dibujos por segundo, A → B |
|---|---:|---:|
| Visible | 60,73 → 16,91 | 8,56 → 8,31 |
| Minimizado | 60,60 → 0,00 | 9,91 → 0,00 |
| Restaurado | 60,73 → 15,03 | 9,84 → 8,31 |

El controlador recibió un 72 % menos de llamadas en primer plano, con una cadencia de reposo ligeramente menor. Las tasas dividen el total de llamadas o dibujos entre la duración acumulada de los intervalos seleccionados. Se usaron los informes que terminan entre los segundos 19–34, 43–57 y 67–81 desde el primer evento de cada prueba. Los registros restantes están marcados como transición y se conservan para auditoría.

## Método y límites

Playzi Desktop 1.5.2 en modo release con el banco opcional `ui-bench`, Ryzen 5 5600G (12 procesadores lógicos) y RTX 3060. La prueba se hizo en un perfil de desarrollo aislado. Se copió únicamente el runtime de Cubism y un paquete Live2D del perfil local. El modelo y el runtime no forman parte del informe ni del repositorio.

- **Inicio** abre la portada sin reproducción. **Live2D** abre la vista Compañera con un modelo local y una textura original de 8192 × 8192. El lienzo observado mide 451 × 653 píxeles. Las dos vistas difieren también en controles y contenido. Su diferencia no aísla por sí sola el coste del modelo.
- Se solicitó una ventana de 1280 × 820 unidades lógicas. Tras 16 segundos de arranque se probaron tres fases consecutivas, visible, minimizada en la barra de tareas y restaurada. Cada fase tuvo 5 segundos de estabilización y 18 intervalos de aproximadamente un segundo. Windows confirmó el estado con `IsWindowVisible` e `IsIconic` en cada muestra. Estar visible no garantiza que otra ventana no tape una parte de Playzi.
- A corresponde al código inicial con la instrumentación y B a la versión optimizada con la misma instrumentación. Para cada vista se ejecutó A1, B1, B2 y A2. La primera prueba exploratoria, interrumpida cuando Windows y el documento discrepaban sobre la visibilidad, se excluyó de la comparación.
- La CPU se expresa como porcentaje del equipo. La RAM es el conjunto de trabajo privado residente en MiB. La GPU es el porcentaje del motor físico más ocupado, sumando por motor los procesos de Playzi. Un valor de 0,000 % indica lectura nula o inferior a la precisión presentada. La memoria no incluye páginas compartidas ni VRAM. [Detalle de contadores](fase2-consumo.md).
- Las columnas WebCpuPct y WebPrivateMiB son el subconjunto de procesos `msedgewebview2*` del árbol de Playzi. Ya están incluidos en el total. El porcentaje de GPU cubre el árbol entero.
- Se midió la aplicación en reposo, sin audio, vídeo ni conversación de IA. No se ensayaron la ventana flotante, la bandeja del sistema, sesiones de varias horas ni el efecto de minimizar sobre una transmisión. No se midió el tiempo de restauración. El registro de fotogramas indica llamadas a PIXI completadas, no fotogramas presentados por el monitor.

## Cambios implementados

### Visibilidad nativa

Antes del cambio, la ventana principal minimizada seguía comunicando `document.hidden=false`. El controlador de Live2D continuaba dibujando. [lib.rs](../../crates/playzi-desktop/src/lib.rs) registra un observador por ventana principal en Windows. [tray.rs](../../crates/playzi-desktop/src/tray.rs) consulta la minimización en eventos de tamaño y solo actúa al cambiar de estado.

El controlador de WebView2 recibe `SetIsVisible(false)` al minimizar. Si existe `ICoreWebView2_19`, también se solicita el objetivo de memoria bajo. Al restaurar se recupera el objetivo normal y se respeta la visibilidad de la ventana nativa. Si falta esa interfaz se mantiene la sincronización de visibilidad. La minimización no llama a `TrySuspend`, no ordena pausar el reproductor ni reemplaza la política de hibernación de la bandeja. El objetivo de memoria no garantiza una cantidad concreta de RAM liberada.

### Animación y ciclo de vida

- [live2d_controller.js](../../static/js/companion/rig/live2d_controller.js) espera hasta cerca del próximo fotograma elegible durante el reposo. Luego usa `requestAnimationFrame` para sincronizar el dibujo. Mantiene los límites de FPS y la ruta directa de animación durante la reproducción o las reacciones. Solo permite una espera o un fotograma pendiente. Al pausar, salir del área visible o destruir el controlador se cancela el trabajo pendiente. El observador de intersección vuelve a activar el bucle cuando corresponde.
- [mascot.js](../../static/js/companion/mascot.js) omite el refresco periódico de widgets cuando el documento está oculto. Aplica el tiempo configurado de conservación del modelo al minimizar y cancela la descarga si el usuario vuelve antes. Al volver tras la descarga se monta el modelo en el lienzo existente. La expiración se prueba con reloj simulado, ya que las fases duran menos que los cinco minutos predeterminados.
- [Pruebas de planificación](../../tests/live2d_scheduling.test.mjs) cubren espera única, pausa y reanudación, reproducción activa, salida del área visible y expiración del modelo.

### Instrumentación

La característica opcional de Cargo `ui-bench` incluye [ui_bench.js](../../crates/playzi-desktop/src/ui_bench.js) solo en compilaciones de prueba. Requiere además `PLAYZI_DEV=1`, la raíz aislada `target/benchmarks/ui-profile` y un modo admitido. El script selecciona el primer paquete Live2D del perfil, observa las llamadas al controlador y al renderizador y registra la vista y la visibilidad cada cuatro segundos y al cambiar de visibilidad. Los eventos de transición incluyen los fotogramas del intervalo anterior, por lo que se interpretan únicamente intervalos completos dentro de una fase estable.

[measure-phase2.ps1](../../scripts/windows/measure-phase2.ps1) administra únicamente la instancia que inicia, comprueba el estado de la ventana y valida el retorno de la animación. En la referencia se permite que Windows y el documento discrepen al minimizar, para poder cuantificar el problema. Los modos originales de medición de libmpv siguen disponibles.

## Cómo repetir

1. En un perfil de prueba vacío, colocar una copia de un modelo instalado bajo `target/benchmarks/ui-profile/data/companion_packs/<id>` y Cubism Core bajo `target/benchmarks/ui-profile/data/companion_runtime`. No copiar la base de datos personal.
2. Para comparar, guardar la compilación anterior instrumentada en `target/benchmarks/ui-base/playzi-desktop.exe`. Usar nombres nuevos de ejecución y cerrar cualquier compilación antes de medir. Para medir solo el estado actual, omitir las llamadas con `-Baseline`.
3. Ejecutar en PowerShell 7 con acceso a los contadores CIM. No cambiar el tamaño, minimizar ni interactuar manualmente durante la prueba.

```powershell
cargo build --locked --offline --release -p playzi-desktop --features ui-bench
pwsh -NoProfile -File scripts/windows/measure-phase2.ps1 -Mode live2d -Run modeloAnterior -Samples 18 -Baseline
pwsh -NoProfile -File scripts/windows/measure-phase2.ps1 -Mode live2d -Run modeloActual -Samples 18
pwsh -NoProfile -File scripts/windows/measure-phase2.ps1 -Mode home -Run inicioAnterior -Samples 18 -Baseline
pwsh -NoProfile -File scripts/windows/measure-phase2.ps1 -Mode home -Run inicioActual -Samples 18
node --test tests/*.test.mjs
cargo build --locked --offline --release -p playzi-desktop
```

Los registros locales quedan en `target/benchmarks`. La última orden compila la aplicación normal sin instrumentación.

En esta ejecución pasaron 267 pruebas de JavaScript y las compilaciones release con y sin el banco de pruebas. Se verificó la igualdad SHA-256 de los dos archivos JavaScript modificados entre `static` y `dist`. El ejecutable normal resultante tiene SHA-256 `05F0AD5EEC108E5E50EDDFD3C44616E6D7F039F8058A58E5C7DD42BE8A7CDAD7`.

| Ejecutable instrumentado | SHA-256 |
|---|---|
| A | `A7838DAF14DE6E1523354EAD27A9D7F265C90DD0AE3AAA9221E27141EEE6674A` |
| B | `D04EF200C6AB9B9C491BD68EDBC04180FC47140AA82C788BB75FA111E5C0850C` |
