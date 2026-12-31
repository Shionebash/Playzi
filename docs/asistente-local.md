# Conversación local de Playzi

El avatar puede responder a mensajes, ejecutar comandos, presentar opciones y mostrar emociones con la IA conversacional desactivada. El catálogo nuevo está escrito en español. Se conservan las búsquedas, la cola, las listas, la radio, los planes de varias acciones y los comandos en inglés del enrutador existente.

## Empezar

1. En la configuración del asistente, deja desactivada **Activar IA conversacional y Watch-Along**. El servidor y las credenciales que ya tengas guardados se conservan.
2. Abre el chat del avatar en la aplicación o en la ventana flotante. Escribe «ayuda». Si usas voz, el reconocimiento entrega al asistente el texto transcrito.
3. Prueba «estoy aburrido», «otra canción», «esta no» y «pon cara de susto». «Esta no» ofrece opciones sin saltar la pista por sí sola.
4. Consulta **Guías y tutoriales → Sin LLM** para ver los ejemplos dentro de la aplicación.
5. Para volver a las conversaciones abiertas, activa la IA conversacional y guarda. El proveedor seleccionado vuelve a recibir las peticiones que correspondan según las reglas anteriores.

El diálogo local funciona sin API de lenguaje. Para escuchar contenido en línea, consultar YouTube o usar un proveedor externo de voz puede hacer falta internet. La reproducción local depende de los archivos disponibles. El avatar no interpreta los fotogramas, el audio ni el significado de una canción mediante un modelo en este modo.

## Qué puede hacer el usuario

| Situación | Ejemplo | Resultado |
|---|---|---|
| Sin reproducción | Pon música | Radio local, con la biblioteca disponible como alternativa |
| Lista personal | Pon mis favoritas | Reproduce la lista Favoritos |
| Descubrimiento | Sorpréndeme | Prueba el redescubrimiento del historial |
| Música de YouTube | Más como esta | Solicita una mezcla a partir de la pista |
| Audio | Más bajito | Reduce diez puntos del control de volumen |
| Descanso | Tengo sueño | Ofrece programar una pausa. No la programa hasta recibir un comando |
| Temporizador | Para en media hora | Pausa la reproducción en 30 minutos. El equipo permanece encendido |
| Vídeo | Ver más tarde | Guarda en la lista local «Ver más tarde». La crea si hace falta |
| Vídeo | Ver canal | Abre el canal de YouTube identificado por los metadatos |
| Favoritos | Me encanta | Guarda la pista en Favoritos y comunica la preferencia a la radio local |
| Petición ambigua | Esta no | Propone cambiar de pista, radio o cancelar |
| Historial | Qué dejé pendiente | Muestra el primer vídeo recuperable y el punto de reanudación |
| Continuidad | Sigue donde lo dejamos | Retoma el primer vídeo pendiente del perfil si existe |
| Rutina | Pon mi lista habitual | Usa la lista/mix más frecuente según hábitos, historial y playlists sincronizadas |
| Frecuentes | Pon una playlist que suelo escuchar / Recomiéndame una playlist | Prioriza tus playlists o mixes más escuchados (con rotación entre los principales) |
| Mixes | Pon uno de mis mixes / Recomiéndame un mix | Elige uno de tus mixes sincronizados de YouTube Music según tus datos |
| Preferencias | Qué sabes de mí | Resume hasta dos notas y los temas, canales y lista habitual disponibles |
| Conversación | Cuéntame un chiste | Elige una de las bromas locales y evita repetir las últimas |
| Información | Qué hora es | Lee el reloj local |
| Petición no reconocida | Una frase sin regla aplicable | Ofrece ayuda y ejemplos. No consulta un modelo de respaldo |

Los botones se limitan a cuatro. Al inicio pueden ofrecer continuar un vídeo o volver a la lista habitual. Durante música se priorizan Favoritos, mezcla similar cuando procede, repetición e información. Durante vídeos se ofrecen solo audio, Ver más tarde, canal y temporizador. Las alternativas de una búsqueda reciente conservan prioridad. Las sugerencias no ejecutan una acción hasta pulsarlas. El reproductor conserva sus límites de sala, disponibilidad de pistas y controles propios.

## Personalidad, estilo y reacciones

El rol se lee de `dj.mode`. Los comentarios extra dependen del tipo de intervención y admiten una pausa mínima de 45 segundos entre ellos. La primera bienvenida puede añadir uno. El perfil de concentración y un estilo aprendido conciso los omiten.

| Rol | Comportamiento |
|---|---|
| Asistente | Sugiere comandos concretos y evita comentarios espontáneos |
| DJ | Presenta la sesión y propone ritmo y continuidad |
| Compañero | Usa fórmulas de compañía y preguntas sociales |
| Explorador | Invita a descubrir otras pistas o listas |
| Silencioso | Omite la voz, las coletillas y los comentarios espontáneos. Las respuestas escritas y los gestos solicitados siguen disponibles |

La selección conserva en memoria hasta dos frases recientes por categoría y dos terminaciones por rol y grupo. Una categoría con una única respuesta factual conserva el dato real. La sesión nueva reinicia esa memoria de variedad. La personalidad tranquila reduce la intensidad. Los gestos automáticos del catálogo tienen 12 segundos de descanso y una emoción compleja elegible tiene una probabilidad del 70 %. Un gesto solicitado por el usuario tiene prioridad. El motor visual sigue aplicando accesibilidad, límites y capacidades del avatar.

| Emoción | Petición explícita | Ejemplo de contexto |
|---|---|---|
| `awkward` | Pon cara de apuro | Petición sin reconocer |
| `scared` | Pon cara de susto | «Qué susto» |
| `flustered` | Sonrójate | Cumplido |
| `nervous_hype` | Ponte nerviosa | Expectación o inicio de una mezcla |
| `deadpan` | Cara de póker | Expresión seria a petición |
| `starstruck` | Pon cara de fascinación | Favorito guardado |
| `melancholic` | Pon cara triste | Redescubrimiento o nostalgia |
| `smug` | Sonríe con picardía | Repetición o broma |

«Baila» solicita el gesto animado `hype`. Las capas faciales, la inclinación, las expresiones y el movimiento final dependen del modelo instalado. No todos los paquetes incluyen accesorios o animaciones corporales.

### Comentarios durante la reproducción

Se reutilizan el planificador de presencia y los permisos del DJ. Los eventos cubren saltos repetidos, repeticiones, radio, redescubrimiento, pista nueva, canal frecuente, inicio de vídeo, avance y capítulo. Si existe una presentación del DJ personal tiene prioridad. En modo local se trabaja con metadatos del reproductor. Se omiten la extracción de fotogramas y la solicitud de subtítulos para estos comentarios. El perfil Bajo consumo, el modo silencioso y los ajustes de reacciones pueden impedir que se produzcan. Los avisos durante vídeos también dependen del ajuste para mantenerlos en silencio.

## Memoria y privacidad

| Ajuste o dato | Uso local |
|---|---|
| Memoria de preferencias | Lee las notas existentes solo si está habilitada. No convierte automáticamente un mensaje social en una nota permanente |
| Aprendizaje de hábitos | Habilita patrones y vídeos pendientes. Si está desactivado, se descarta esa información incluso si viene en la respuesta del servidor local |
| Adaptación del estilo | Tras tres mensajes analizados, usa concisión y afinidad por emojis. Se requieren ambos permisos de aprendizaje y adaptación |
| Saludo personalizado | La bienvenida de sesión utiliza el sistema previo de hábitos y su periodo de espera |
| Historial del modelo | Los turnos locales nuevos no se añaden al historial breve destinado al LLM. El historial visible del chat sigue siendo compartido |
| Voz | Las consultas privadas de notas, hábitos, lista habitual y vídeo pendiente omiten la lectura en voz alta. La voz externa configurada puede recibir otros textos si se habilita |

`GET /api/companion/habits` carga el perfil. Las consultas personales vuelven a leerlo con una espera limitada de 1,8 segundos. Si la lectura falla se informa de la falta de datos. `POST /api/companion/habits/style` recibe el texto del turno por IPC y reutiliza `observe_user_message_style` en Rust. El servidor comprueba los dos permisos antes de guardar estadísticas agregadas en SQLite. Esta ruta no guarda el mensaje como una nota. Se excluyen los botones, las intenciones estructuradas y las consultas privadas de ese análisis. Se conservan los controles de reinicio y eliminación ya existentes.

## Contrato y mantenimiento

| Archivo | Responsabilidad |
|---|---|
| `static/js/companion/local_conversation/social.js` | Por categoría se indican frases separadas por barra vertical, reacción, alternativas de respuesta y sugerencias opcionales |
| `local_conversation/commands.js` | Normalización de mayúsculas, tildes y cortesía, correspondencia de frases completas, argumentos de acciones y botones |
| `local_conversation/responses.js` | Confirmaciones tras ejecutar acciones, comentarios espontáneos y continuaciones por rol |
| `local_conversation/engine.js` | Filtrado de hechos, selección sin repetición, sustitución de datos, estilo, intensidad y emociones |
| `assistant_actions.js` | Selección de ruta, ejecución, comprobación de errores, historial, voz y envío de la directiva común al avatar |
| `assistant_router.js`, `assistant_memory.js`, `personal_dj.js` | Comandos previos, aclaraciones, planes, opciones numeradas y reglas del DJ |
| `crates/playzi-desktop/src/commands/routes_companion.rs` | Acceso local al resumen de hábitos y observación del estilo |
| `crates/playzi-core/src/habits.rs` | Perfil, ajustes, estadísticas de estilo y saludo personalizado |

El catálogo aporta 72 claves invocables, incluidas 46 interacciones sociales, informativas y gestuales. Hay 30 grupos adicionales de resultados y situaciones de reproducción. Las expresiones de cortesía permiten más de 400 formulaciones comprobadas. Las 229 plantillas base distintas se combinan con continuaciones opcionales por rol para producir más de 600 respuestas posibles. Estos números cuentan combinaciones de texto y no equivalen a cientos de acciones distintas.

Para ampliar el diálogo, añade una categoría a `social.js` con expresiones completas y una reacción existente. Para una acción nueva, añade sus frases y argumentos en `commands.js`, comprueba las precondiciones en el ejecutor y presenta una confirmación únicamente si la acción terminó correctamente. Conserva las aclaraciones de `conversationTurn`. Las respuestas que ya incluyen tarjetas, candidatos o resultados analizados conservan su formato original. Los botones viajan por texto para que el panel y la ventana flotante ejecuten el mismo comando. Sus argumentos deben poder reconstruirse desde ese texto.

## Verificación

Desde la raíz del proyecto, ejecutar en orden en Windows.

```powershell
node --test tests/local_conversation.test.mjs tests/assistant_video.test.mjs tests/assistant_router.test.mjs tests/habit_greeting.test.mjs tests/presence_engine.test.mjs
cargo test -p playzi-core --lib habits:: --offline
cargo test -p playzi-core --lib assistant:: --offline
cargo check -p playzi-desktop --offline
```

La integración simula el reproductor, SQLite mediante sus respuestas de API y el proveedor. Comprueba la reanudación en el segundo guardado, fallos de escritura, notas desactivadas, sugerencias, gestos y el retorno al LLM. Los tests de Rust usan las rutinas reales de hábitos y persistencia. Para una revisión manual, alterna el panel y la ventana flotante, prueba los ocho gestos, desactiva aprendizaje y memoria por separado, activa Bajo consumo y vuelve a habilitar el modelo. Verifica que un mensaje local no se envíe al proveedor al cambiar de modo.
