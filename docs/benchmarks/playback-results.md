# Ficha de pruebas y decisión de reproducción

**Plantilla sin mediciones.** Copiar como `AAAA-MM-DD-equipo-serie.md` dentro de este directorio. Mantener CSV locales en `target/benchmarks`. Compartir solo resúmenes sin cookies, URL firmadas, rutas personales ni identificadores de cuenta.

[Protocolo y escenarios](../runbooks/playback-benchmarks.md) · [Motores](../media-engine.md) · [Hoja de ruta](../performance.md)

## Serie

- Fecha, equipo anonimizado, responsable y objetivo P0–P10 —
- Hipótesis, única variable cambiada, referencia, candidato y umbral acordado —
- Commit, cambios locales, perfil de compilación, versiones de motores y dependencias —
- Windows, WebView2, CPU, núcleos lógicos, RAM, GPU, driver, pantalla, DPI y energía —
- Fuente de prueba, tramo, contenedor, códec, FPS, resolución, audio, red y caché —
- Ventana, aceleración efectiva, salida de audio, precarga, DSP, ambiente, rig y servicios —
- Herramientas, método para latencias, duración, intervalo real y orden de ejecución —

## Corridas

Una fila por captura. Usar el mismo ID en el CSV y las tablas. Escribir pendiente o N/A con motivo cuando falte una medida. Registrar fallos y repeticiones descartadas.

| ID | Variante | Caso | Nivel de resolución | Muestras | RAM privada residente P50 / P95 / pico MiB | Compromiso privado P50 / P95 / pico MiB | CPU P50 / P95 % | GPU dedicada / compartida MiB |
|---|---|---|---|---:|---|---|---|---|
| | | | | | | | | |

| ID | Inicio ms | Resolución ms | Búsqueda ms | Restauración ms | Cuadros perdidos / total | Cortes y duración | Deriva Party ms | Notas |
|---|---|---|---|---|---|---|---|---|
| | | | | | | | | |

Para atribuir costes usar la misma muestra temporal por fila. Evitar sumar máximos tomados en momentos distintos.

| ID y segundo | Desktop MiB | WebView2 MiB | Node MiB | MPV externo MiB | yt-dlp y FFmpeg MiB | Otros MiB | Estado o evento |
|---|---:|---:|---:|---:|---:|---:|---|
| | | | | | | | |

## Comparativa y validación

| Caso | Referencia y mediana MiB | Candidato y mediana MiB | Ahorro MiB / % | Rango entre corridas | Regresiones y variación | Dictamen |
|---|---|---|---|---|---|---|
| | | | | | | |

| Área de la matriz funcional | Variante | Aprobado, fallo, pendiente o N/A | Evidencia y pasos para reproducir |
|---|---|---|---|
| Video y fuentes | | | |
| Música y DSP | | | |
| Escritorio y controles | | | |
| Party y Discord | | | |
| Compañera, LAN y OBS | | | |
| Historial y persistencia | | | |
| Instalación y recuperación | | | |

## Decisión

- Video — pendiente
- Música — pendiente
- Interfaz y bandeja — pendiente
- Evidencia, limitaciones, coste de mantenimiento y distribución —
- Alternativa descartada y motivo, riesgos y condiciones para reconsiderarla —
- Forma de volver al motor anterior y resultado del ensayo de reversión —
- Siguiente prueba, punto de la hoja de ruta y flujos que se deben actualizar —
