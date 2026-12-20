# Playzi · Recomendaciones de producto y cómo aplicarlas

[Índice](README.md) · [Hoja de ruta técnica (paso a paso)](roadmap-recomendaciones.md) · [Rendimiento](performance.md) · [Sesión y escritorio P9](runbooks/p9-native.md) · [Motores](media-engine.md)

## Qué construir primero

**Empezaría por «Continuar donde lo dejaste».** Una persona escucha un álbum, pasa Playzi a la bandeja y apaga el equipo. Al día siguiente abre Playzi, reconoce la portada y pulsa Reanudar. Recupera la pista, la posición y el orden de la cola. Esa misma información permite después controlar la sesión desde el móvil y explicar por qué se recomendó una canción.

La hoja de ruta general plantea sustituir WebView2. El documento específico de P9 describe una estrategia híbrida y deja Iced como piloto. Para que estas ideas sirvan en ambas rutas, las reglas y los datos persistentes pertenecen a Rust. Cada interfaz representa el estado y envía acciones. Los nombres de menús, prioridades y valores de ejemplo son propuestas para validar.

| Orden sugerido | Primera entrega útil | Estado actual (v1.5.0) | Dependencia principal |
|---|---|---|---|
| 1A | Recuperar una sesión («Continuar donde lo dejaste») | **Implementada**: persistencia en `kv_state` (`session_snapshot:default`), rutas `/api/session/*` y tarjeta en Inicio | Cola y `kv_state` en SQLite |
| 1B | Diagnosticar fallos de reproducción | Parcial: `LibmpvStatePayload` y `proxy-metrics`, falta panel unificado y sanitizador | Eventos del reproductor y telemetría bajo demanda |
| 2 | Filtros de contenido y modo concentración | Implementados filtros por ID, palabra y Shorts con alcances, Deshacer y Concentración | Catálogo y preferencias por `profile_id` |
| 3 | Dispositivo de salida, subtítulos y preferencias por canal | Salida, EQ por dispositivo, pistas, subtítulos y sincronización en libmpv. Fundido en Web Audio y continuidad nativa para audio DASH compatible | Contrato `EngineCapabilities` por motor |
| 4 | Radio local y redescubrimiento semanal | **Implementada**: migración v3 (`end_reason`, `profile_id`, `duration_secs`), `radio_feedback`, `weekly_rediscovery`, motor determinista y bloque en Música | Historial de escuchas, saltos y favoritos |
| 5 | Playzi Connect como mando móvil | **Implementada**: migración v4 (`paired_devices`), emparejamiento con confirmación y roles (`viewer`/`contributor`/`controller`), revocación inmediata WS, idempotencia LRU (`command_id` + `expected_revision`), transferencia en 2 fases sanitizada y descubrimiento LAN opcional | Sesión compartida y servidor local |
| 6 | Compañera personalizable con reacciones | **Implementada**: paquetes ZIP/directorio validados (`playzi-companion://`), selector/export/restore en Ajustes, reacciones de sesión con cooldown y accesibilidad (`reducedMotion`, límite FPS), persistencia multimonitor y puente de ritmo nativo (`rust_audio` PCM + `libmpv` `astats` opcional) | Eventos de sesión y disponibilidad de datos de audio |

> Para el desglose técnico por fase, invariantes de flujos protegidos, contratos compartidos (`profile_id`, `EngineCapabilities`, migraciones SQLite aditivas) y puertas de verificación, seguir [roadmap-recomendaciones.md](roadmap-recomendaciones.md).

Medir el consumo en cada entrega. Las ideas posteriores pueden avanzar de manera independiente una vez que la sesión tenga un único responsable.

## 1. Interfaz y personalización

**Ejemplo.** Un usuario quiere estudiar sin Shorts ni sugerencias laterales. Oculta Shorts en Inicio y activa Concentración al abrir una clase. Sus suscripciones siguen disponibles. Cuando termina la clase, recupera la vista anterior.

| Dónde aparecería | Acción | Comportamiento propuesto |
|---|---|---|
| Menú de una tarjeta | Ocultar canal de recomendaciones | Aplicar el cambio al instante y ofrecer Deshacer. Conservar suscripciones e historial |
| Ajustes → Contenido | Excluir palabras, canales o Shorts | Elegir dónde aplica cada regla. Mostrar cuántos elementos se ocultaron y permitir verlos una vez |
| Watch → Concentración | Ocultar distracciones | Ocultar comentarios, sugerencias y compañera. Mantener controles, subtítulos y acceso a la cola |
| Página del canal | Recordar preferencias | Por ejemplo, clases a 720p con subtítulos y conciertos a máxima calidad con audio original |
| Ajustes → Rendimiento | Elegir perfil y personalizarlo | Reutilizar los perfiles visuales de P9. Explicar qué cambia en animaciones, ambiente, compañera y precarga |

**Cómo implementarlo.** Identificar canales por ID. Reconocer Shorts por metadatos o URL, evitando ocultar cualquier video breve. Aplicar filtros antes de paginar y antes de pedir miniaturas. La selección manual para el video actual tiene prioridad sobre la preferencia del canal y esta sobre la global. Si falta el códec o idioma preferido, elegir una opción compatible y explicar la elección en diagnóstico.

**Prueba de aceptación.** Ocultar un canal presente en dos páginas, reiniciar y comprobar que las páginas se rellenan cuando hay contenido suficiente. Deshacer la regla y recuperar sus videos sin volver a sincronizar el catálogo.

Consultar [escritorio y compañera](flows/desktop-ui-mascot.md) y [configuración](runbooks/env-reference.md). Estudiar los controles de contenido y privacidad de [FreeTube](https://github.com/FreeTubeApp/FreeTube).

## 2. Reproductor avanzado

**Ejemplo.** Durante un concierto, el usuario cambia de auriculares a altavoces desde el reproductor. Playzi conserva la posición y recupera el ecualizador y el nivel de volumen elegidos para los altavoces.

| Función | Aplicación en Playzi | Prueba decisiva |
|---|---|---|
| Salida de audio | Elegir dispositivo o seguir al sistema. Recordar volumen y EQ por salida | Desconectar auriculares sin producir un salto de volumen |
| Reproducción sin pausas | Preparar el siguiente audio para unir las pistas de un álbum sin silencio añadido | Medir el paso entre dos pistas consecutivas de un concierto |
| Fundido entre pistas | Ofrecer como alternativa una mezcla de duración configurable | Cambiar la cola durante el fundido sin reproducir la pista eliminada |
| Pistas y subtítulos | Seleccionar idioma, desactivar subtítulos y recordar por canal | Abrir otro video donde falte el idioma guardado |
| Sincronización | Ajustar audio y subtítulos por separado en pasos de 50 ms, con botón Restablecer | Buscar otra posición y verificar que el ajuste se conserva |
| Capturas | Guardar el cuadro como PNG y permitir incluir subtítulos | Gestionar nombres repetidos y carpetas sin permisos |
| Avance y retroceso por cuadros | En pausa, habilitar las direcciones compatibles con el motor | Probar cerca del inicio y con frecuencia de imagen variable |

**Cómo implementarlo.** La sesión expone las capacidades del motor activo. Cada vista habilita los controles disponibles. Separar la resolución anticipada de la URL, la preparación del decodificador y el inicio efectivo. Una sola transición debe actualizar la cola, el historial y la presencia de Discord. Probar primero salida, pistas y subtítulos. Después abordar EQ y continuidad entre canciones.

Partir de [reproducción y audio](flows/playback-and-audio.md), [audio Rust P7](runbooks/p7-audio.md) y [video P8](runbooks/p8-video.md). Estudiar los controles y estados de [mpv](https://github.com/mpv-player/mpv).

## 3. Biblioteca y recomendaciones locales

### Continuar donde lo dejaste

Mostrar en Inicio una tarjeta con portada, título, tiempo restante y acciones Reanudar y Descartar. Distinguir dos operaciones. Al reabrir desde la bandeja, consultar la sesión que sigue viva. Tras cerrar el proceso, recuperar una instantánea persistida y esperar una acción del usuario antes de emitir sonido.

Guardar por perfil los identificadores de contenido, orden de la cola, índice, posición, modo audio o video, velocidad, repetición y mezcla aleatoria. Actualizar al pausar, cambiar de pista, salir y periódicamente durante la reproducción. Resolver de nuevo los enlaces temporales. Si un elemento desaparece, permitir saltarlo conservando el resto de la cola.

**Prueba.** Cerrar en el minuto 12 con dos elementos pendientes. Abrir sin red, comprobar que aparece la cola y reanudar al recuperar conexión. Verificar que la misma reproducción no genera dos entradas en el historial.

### Radio para este momento

En Música, ofrecer «Tu radio de la noche» con una explicación por sugerencia. Por ejemplo, «Sueles terminar canciones de esta artista por la noche». Permitir Más como esta, Menos como esta y Excluir de mi radio.

1. Reunir favoritos, biblioteca e historial local. Agrupar las distintas entradas de una canción por identificador.
2. Distinguir final natural, salto manual, error de red, cierre y cambio de dispositivo. Penalizar únicamente un salto voluntario.
3. Probar una puntuación sencilla y auditable. Sumar 3 por favorito, 2 por una escucha superior al 80 % y 1 por coincidencia horaria. Restar 2 por salto temprano y 3 si ya sonó hoy. Aplicar cada señal como máximo una vez por candidata.
4. Evitar repetir artista consecutivamente cuando haya alternativas. Si falta historial, partir de favoritos o de una canción inicial elegida por el usuario.
5. Permitir pausar el aprendizaje y eliminar las preferencias inferidas sin borrar los favoritos.

**Ejemplo de cálculo.** Una favorita escuchada completa por la noche recibe 6 puntos. Si ya sonó hoy, queda en 3. Otra canción con 4 puntos podría aparecer antes. El objetivo es introducir variedad sin perder afinidad.

### Redescubrimiento semanal

Crear cada semana una lista de hasta diez pistas con buenas escuchas anteriores y al menos 45 días sin reproducirse. Mantenerla estable toda la semana. Si el usuario guarda una copia, conservarla al renovar la selección.

**Prueba.** Usar un historial fijo con favoritos, saltos y errores. Verificar que el mismo conjunto de datos produce el mismo orden, que los errores de red nunca penalizan al artista y que las exclusiones se respetan. Evaluar cuántas sugerencias se terminan, se omiten o se guardan.

Revisar [historial](../crates/playzi-core/src/history.rs), [SQLite](../crates/playzi-core/src/db.rs) y [persistencia](flows/auth-and-storage.md) antes de añadir datos. Mantener el cálculo en el equipo y separar los perfiles.

## 4. Playzi Connect

**Ejemplo.** Suena música en el PC. El usuario escanea un QR con el móvil, confirma la vinculación desde el escritorio y añade una canción. Al salir de casa pulsa «Continuar aquí» para pasar la reproducción al teléfono.

| Etapa | Experiencia | Implementación propuesta |
|---|---|---|
| Mando local | El teléfono controla lo que suena en el PC | Ampliar el control LAN con emparejamiento temporal, autorización explícita y revocación |
| Cola compartida | Los invitados proponen temas y el anfitrión decide el orden | Separar permisos de lectura, añadir y controlar. Versionar la cola y evitar órdenes duplicadas |
| Transferencia | Otro dispositivo continúa en la misma posición | El destino prepara la fuente y confirma disponibilidad antes de detener al origen |
| Descubrimiento | Ver equipos disponibles en la misma red | Activación opcional y alternativa manual por QR o dirección local |

**Si falla la transferencia**, el origen conserva la sesión y permite continuar. Compartir el identificador de contenido, la posición y los ajustes compatibles. Cada dispositivo resuelve la fuente con su propia sesión. Mantener cookies, credenciales y URL temporales en el equipo que las obtuvo.

**Prueba.** Desconectar el móvil mientras prepara la pista, repetir una orden al reconectar y revocar el acceso. Comprobar que la cola no se duplica y que el dispositivo revocado deja de tener control.

Reutilizar el [servidor local](../crates/playzi-core/src/local_server.rs) y los eventos de [Party y Discord](flows/party-social-discord.md). Connect controla una sesión entre dispositivos. Party sincroniza la escucha de varios participantes. Conviene compartir eventos manteniendo permisos independientes.

## 5. Compañera interactiva

**Ejemplo.** La compañera reacciona al inicio de una canción y acompaña su intensidad. Al pausar, vuelve al reposo. Al entrar en Concentración, se oculta y deja de consumir ciclos de animación.

- **Apariencias.** Selector con vista previa, acción para restaurar la predeterminada y preferencia por perfil.
- **Expresiones.** Asociar reacciones a inicio, pausa, favorito, cambio de canción y fin de cola. Limitar la frecuencia para evitar parpadeos durante búsquedas rápidas.
- **Ritmo.** Enviar valores agregados de graves, medios y energía desde el motor compatible. Si solo hay energía disponible, animar por intensidad. Si falta información, usar reposo.
- **Descanso y accesibilidad.** Movimiento reducido, límite de FPS y suspensión al ocultar. Guardar posición y escala por monitor. Si se desconecta una pantalla, devolver la ventana al área visible.
- **Personajes propios.** Importar y exportar paquetes versionados con imágenes, anclajes y expresiones. Validar rutas, tamaños y dimensiones. Excluir scripts ejecutables.

**Prueba.** Abrir y cerrar diez veces la ventana flotante, cambiar de monitor y ocultarla durante una canción. Comprobar que se liberan los recursos sin consumidores y que cada evento produce una sola reacción.

Consultar [flujo de escritorio](flows/desktop-ui-mascot.md), [personaje actual](../static/assets/mascot-rig/rig.json) y [mediciones P1](benchmarks/2026-12-15-win11-p1.md).

## 6. Panel de diagnóstico

**Ejemplo.** Un video tarda en arrancar. El usuario abre Ayuda → Diagnóstico y ve en qué etapa se produjo la demora. Puede copiar un informe depurado para reportar el problema.

| Grupo | Datos visibles | Decisión que facilita |
|---|---|---|
| Sesión | Motor solicitado y efectivo, códec, resolución, aceleración y motivo de sustitución | Comprobar si la prueba usó el motor esperado |
| Carga | Resolución de fuente, primera respuesta, inicio del decodificador y primer avance del reloj | Ubicar la espera en la red o el motor |
| Continuidad | Segundos de búfer, esperas, FPS y cuadros perdidos | Identificar problemas de presentación o falta de datos |
| Recursos | RAM residente, compromiso privado, CPU y GPU por separado | Ver qué proceso crece al reproducir o cambiar de vista |

Activar el muestreo costoso solo con el panel abierto. Mostrar «Sin datos» cuando falte una métrica. Diferenciar el avance del reloj de la presentación real del primer cuadro. Excluir del informe las rutas personales, el historial, las cookies, los tokens y las direcciones completas de los flujos.

**Prueba.** Simular una fuente lenta y otra incompatible. Revisar que el informe distinga ambos casos, que no incluya datos de sesión y que el muestreo se detenga al cerrar el panel. Contrastar resultados con el [protocolo de Windows](runbooks/playback-benchmarks.md).

## 7. Rendimiento y mantenimiento

Las fases cerradas aportan resultados de referencia. Al incorporar funciones, repetir las pruebas que les correspondan.

| Trabajo previo | Qué preservar o comprobar |
|---|---|
| P1 · Compañera | Recursos recortados, animación según visibilidad y liberación de imágenes |
| P2 · Listas | Renderizar solo filas visibles y conservar foco y desplazamiento al cambiar de pista |
| P3 · Ciclo de vida | Cancelar cargas antiguas y liberar superficies, temporizadores y audio al cambiar de modo |
| P4 · Auxiliares | Arrancar servicios bajo demanda y comprobar que los procesos inactivos terminan |
| P5 · Ahorro | Mantener excepciones de directos, Party y ventana flotante al minimizar |
| P6–P8 · Motores | Conservar rangos, caché acotada y precarga. Verificar la ruta efectiva de cada modalidad |
| P9 · Escritorio | Mantener una sesión al cambiar, suspender o recrear vistas. Registrar qué servicios incluye cada prueba |
| P10 · Entrega | Validar controles, instalación, actualización, perfiles existentes y reversión |

Comparar Inicio, música y video 1080p con la misma ventana, contenido y servicios. Los objetivos de 150 MiB en música y 300 MiB en video corresponden a Playzi completo. Las [cifras del piloto P9.1](benchmarks/2026-12-15-win11-p9.md) son orientativas.

## Primer recorrido de aceptación

1. Crear una cola de dos videos y reproducir el primero. Verificar el motor efectivo en Diagnóstico.
2. Cambiar de sección, volver y activar Solo audio. Comprobar que se conserva la posición.
3. Enviar Playzi a la bandeja, restaurarlo y comprobar que sigue una sola sesión.
4. Cerrar la aplicación por completo. Abrirla y pulsar Reanudar en Inicio.
5. Dejar terminar la primera pista. La segunda debe comenzar una sola vez y el historial debe reflejar la transición.

Este recorrido permite comprobar la sesión, la biblioteca y el diagnóstico antes de añadir el mando móvil o las reacciones de la compañera.
