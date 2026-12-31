# Asistente de Playzi

[Conversación sin LLM, comandos, emociones, memoria y pruebas](asistente-local.md)

Referencia de comportamiento para chat, voz y avatar. La voz entra como texto una vez transcrita. El avatar presenta la respuesta y las opciones. Las reglas de búsqueda son comunes.

**Mantenimiento.** Al cambiar una intención, actualizar aquí los ejemplos, el contrato y los límites, y añadir una prueba de regresión en el mismo cambio. Para un fallo nuevo, registrar la frase original, qué canales seguía el usuario, qué devolvió el proveedor y qué se abrió finalmente. Usar datos ficticios en las pruebas.

## Fase 1 · Identidad y reproducción

| Petición | Resultado esperado |
|---|---|
| Pon el último vídeo de The Willyrex | Buscar TheWillyrex conservando The, incluso si solo se sigue a Willyrex. Reproducir el más reciente disponible. |
| Busca vídeos del canal Ibai Live sobre Minecraft | Presentar tarjetas únicamente de Ibai Live que traten de Minecraft. Excluir vídeos publicados por Ibai y vídeos de Ibai Live sin el tema. |
| Busca vídeos sobre Ibai | Buscar el tema en títulos y descripciones. Cualquier autor puede aparecer. |
| Busca vídeos de Minecraft | Mantener la búsqueda temática a falta de evidencia de un autor exacto. |
| Pon el penúltimo vídeo de @IbaiLive | Resolver el usuario y seleccionar el segundo vídeo que cumpla los filtros. Si solo hay uno, no abrirlo. |
| Pon el último directo de Ibai | Consultar la pestaña de directos. No imponer un límite de siete días. |
| ¿Qué subió ayer Luisito Comunica? | Separar la fecha del nombre y mostrar únicamente publicaciones de ayer. |
| Pon el último vídeo de TheWillyrex sobre Minecraft, pero que no sea un short | Aplicar autor, tema y exclusión antes de seleccionar el más reciente. |
| hay videos recientes interesantes de TheWillyrex? | Mostrar tarjetas de TheWillyrex de los últimos siete días. «Interesantes» no forma parte del nombre ni obliga a buscar clips. |
| hay videos nuevos en el canal de TheWillyrex? | Consultar el canal exacto, excluir Willyrex y vídeos antiguos, sin reproducir automáticamente. |
| ¿Hay algún vídeo nuevo de Ibai Live? | Mostrar opciones recientes. Conservar el sufijo Live. |

### Cómo se decide el canal

1. El router procesa la frase original antes de las reglas generales de música. Distingue «del canal», «sobre», preguntas por publicaciones y órdenes de reproducción. Compara contra todas las suscripciones. El contexto que recibe el modelo sigue limitado por separado.
2. Un ID de YouTube o un @usuario permiten una consulta directa. Para comparar nombres se ignoran mayúsculas, espacios y acentos. Se conservan prefijos, sufijos y signos de puntuación internos. Los ID distinguen mayúsculas. Los usuarios conservan signos y acentos.
3. Para un nombre explícito sin URL conocida se consultan hasta 20 resultados de /api/search y se extraen las URL de autores con nombre completo coincidente. Los vídeos de esa búsqueda no pasan directamente a la cola. Para «vídeos de X» sin autor claro se puede reconocer un autor exacto en la búsqueda general. «Sobre X» mantiene el sentido temático.
4. Con una identidad única se consulta /api/channel por URL, pestaña y primera página de hasta 60 elementos. Se verifica la cabecera, el identificador resuelto y los datos de autor disponibles en cada elemento. No se sustituye un canal sin resultados por uno parecido.
5. Si falta identidad o hay varios candidatos, preguntar por @usuario, enlace de YouTube o ID. La siguiente respuesta puede completar la petición durante dos minutos. Se mantienen tema, fechas, formato y modo de reproducción. Otro comando, limpiar el chat o agotar el plazo descarta la aclaración.
6. Los filtros obligatorios preceden a la elección. Se muestran hasta cinco candidatos. El reintento de vídeo recorre solo candidatos ya validados. Una consulta nueva sin resultados invalida las tarjetas anteriores para evitar reproducciones accidentales.

## Fase 2 · Plan de vídeo compartido

La acción se llama `search_video`. Ejemplo de los argumentos que viajan entre Rust y JavaScript para «Pon el último vídeo de TheWillyrex sobre Minecraft sin shorts».

```json
{
  "query": "TheWillyrex Minecraft",
  "channel": "TheWillyrex",
  "topic": "Minecraft",
  "tab": "videos",
  "sort": "newest",
  "excludeShorts": true,
  "autoPlay": true,
  "presentCards": false
}
```

| Campo | Regla |
|---|---|
| query | Texto de búsqueda. Si solo se recibe un autor, se puede utilizar su nombre. |
| channel | Autor solicitado. Un nombre usado como tema no debe ocupar este campo. |
| topic | Términos requeridos en título o fragmento descriptivo. Se descartan artículos y conectores comunes. |
| tab | videos, shorts o streams. |
| sort | relevance, newest o previous. Ordenación independiente de la fecha límite. |
| recency | Opcional. today, yesterday, dayBeforeYesterday, thisWeek, lastWeek y thisMonth usan el calendario local. day, week y month representan 24 horas, 7 y 30 días. recent equivale a 7 días. |
| excludeShorts | Excluye los elementos marcados como short o con URL de shorts. |
| autoPlay y presentCards | Solo se reproduce con autoPlay verdadero y sin presentCards. Una solicitud de opciones conserva las tarjetas. |
| analyze | Permite una evaluación adicional del modelo para búsquedas generales. |

El campo interno `structured` identifica una interpretación local completa. Rust descarta ese campo y los campos channelId y channelUrl propuestos por el modelo. Normaliza alias de autor y comprueba valores enumerados y booleanos. Una interpretación local completa evita un segundo enrutamiento por IA. Para búsquedas generales el modelo solo recibe candidatos filtrados. Si devuelve matched=false, se descarta la selección incluso si proporciona un índice. El mensaje final de reproducción depende de la ejecución.

### Fechas, cobertura y límites

- Se prioriza publishedAt cuando es interpretable. YouTube suele devolver publishedTimeText relativo en español o inglés. «Hace 1 día» es una aproximación y puede cruzar medianoche. Los periodos explícitos excluyen los vídeos sin fecha interpretable. No se amplía el intervalo al quedarse sin resultados.
- Cuando todos los elementos tienen fecha se ordenan por ella para newest y previous. En caso contrario se conserva el orden del proveedor. «Último» se refiere a la página disponible, que puede estar en caché. No se rastrea el archivo completo del canal.
- La coincidencia temática es léxica. Un vídeo puede tratar del tema sin mencionarlo en sus metadatos y quedar fuera. «Con X» se trata como tema y no demuestra que X participe.
- La búsqueda por nombre puede omitir un canal que no aparezca en la página de resultados. Conviene usar el @usuario o el enlace en ese caso. Las frases ambiguas pueden necesitar una reformulación. La fase 3 añade correcciones locales y sugerencias fonéticas.

## Fase 3 · Memoria conversacional y voz

El chat del panel y el de la ventana flotante usan el mismo estado durante la sesión. Se puede iniciar por voz, responder por texto y elegir una tarjeta. Las correcciones de vídeo reconocidas se resuelven en la aplicación, incluso con el modelo desactivado.

### Ejemplos de conversaciones

| Turno | Comportamiento esperado |
|---|---|
| Busca vídeos del canal TheWillyrex sobre Minecraft | Mostrar únicamente resultados válidos y recordar el canal resuelto, el tema y el orden. |
| Algo más reciente | Ordenar las tarjetas por fecha. Si se había seleccionado un vídeo, buscar uno posterior a ese vídeo. |
| El segundo / La opción dos | Reproducir el segundo de la lista activa, manteniendo el orden mostrado. |
| El anterior a ese | Recuperar la publicación anterior en orden cronológico dentro de la misma consulta. |
| Ese ya lo vi | Descartar el vídeo para esta búsqueda y avanzar a otra opción válida. No se modifica el historial permanente. |
| Otro del mismo creador | Continuar con el canal anterior. Si se partió de una búsqueda temática, usar el autor del resultado activo o del primero mostrado. |
| Solo los de hoy | Conservar canal y tema. Si no hay coincidencias, mantener los filtros para poder corregirlos. |
| De cualquier fecha | Quitar el periodo sin perder los demás criterios. |
| Ahora sobre Terraria | Sustituir el tema y conservar el canal. |
| Ahora uno del otro Willyrex | Proponer canales seguidos de nombre relacionado. Pedir confirmación en vez de abrirlos automáticamente. |
| No, me refería a Willyrex | Sustituir el autor y resolver la nueva identidad. Mantener el tema y los filtros. |
| El que empieza por The | Resolver un prefijo único entre las opciones. Ante varias coincidencias, preguntar. |
| Pon el último vídeo de Ibai que no haya visto | Filtrar con el criterio de visto del reproductor antes de elegir. También se acepta «uno que no haya visto» como continuación. |

### Estado, caducidad y correcciones

- Se conserva la última búsqueda durante diez minutos desde la búsqueda o selección. Incluye el plan, ID resuelto cuando existe, orden, selección, URL rechazadas y resultados restantes de la página validada. Se muestran hasta cinco por grupo. La solicitud «otro» avanza y puede pasar al grupo siguiente.
- Una nueva consulta independiente crea su propio plan. Una búsqueda musical sustituye el contexto de vídeo. Las correcciones mantienen la identidad verificada mientras no cambie el canal. Cambiar de autor obliga a resolverlo de nuevo.
- Una aclaración dura dos minutos y tiene prioridad sobre la numeración de vídeos. Se admite el nombre, un ordinal, un prefijo único o «sí» para una sola opción. «No» cancela. Si se solicita la identidad de un canal se puede responder con el @usuario o enlace. Otro comando independiente abandona la aclaración.
- Al pulsar una tarjeta se contrasta su URL con la opción actual del mismo número. Una tarjeta obsoleta que apunte a otro vídeo no inicia la reproducción.
- El historial breve que acompaña al modelo contiene hasta tres intercambios y se vacía al recibir un comando tras diez minutos de inactividad. Limpiar el chat elimina también búsqueda, aclaraciones e historial breve. Esta memoria no escribe preferencias persistentes ni borra las notas de memoria del modelo o el historial del reproductor.
- «No vistos» usa la misma regla que el reproductor, actualmente un progreso de al menos el 80 % o una coincidencia local que el reproductor marque como vista. «Ese ya lo vi» excluye la URL en esa búsqueda, incluso si el historial no la recoge.

### Reconocimiento de voz

1. El adaptador solicita hasta cinco alternativas por segmento en el idioma configurado. Reconstruye cada instantánea acumulada del dictado. Los resultados provisionales solo actualizan el campo de entrada. Se envía una sola orden final por activación.
2. Ambas ventanas transmiten las alternativas al puente. Se comparan nombres completos de canales, autores recientes, opciones activas, artistas de la biblioteca y playlists. La comparación conserva el verbo y el tema. No se ejecutan órdenes distintas propuestas por el reconocimiento.
3. Si una alternativa cambia el nombre o hay varios nombres plausibles, se muestran hasta cinco opciones. Por ejemplo, si se oyen «Ibai» e «Ibai Live», «el segundo» resuelve el nombre antes de buscar vídeos. Un @usuario o enlace explícito no se corrige fonéticamente.
4. Con una sola transcripción se utiliza el texto recibido. Algunas equivalencias fonéticas castellanas pueden generar sugerencias, por ejemplo «de guili rex» para TheWillyrex. Siempre requieren confirmación. No se aprenden alias automáticamente.
5. Pulsar de nuevo el micrófono solicita finalizar el dictado. Al cancelar se descartan los resultados tardíos. La aplicación no guarda grabaciones ni incorpora las alternativas al historial del modelo. El tratamiento del audio depende del motor de reconocimiento del sistema.

### Límites y comprobación manual

Las correcciones cubren las construcciones documentadas, no cualquier expresión de lenguaje natural. La disponibilidad de alternativas y la precisión de los nombres dependen del motor de voz. La comparación de vídeos anteriores o posteriores depende del orden y de las fechas que devuelva la página actual. Si falta la referencia para determinar el anterior, no se elige uno arbitrariamente.

En escritorio probar una orden desde cada micrófono, una aclaración en la otra ventana, una cancelación, una tarjeta antigua y un cambio de música a vídeo. Verificar que las transcripciones provisionales no disparan acciones y que al limpiar la conversación «el segundo» no recupera la selección anterior.

## Fase 4 · Herramientas y acciones encadenadas

El asistente puede preparar una selección y usarla en varias acciones ordenadas. El chat del panel y la ventana flotante llaman al mismo ejecutor tras recibir el texto o la transcripción. Para obtener una respuesta reproducible conviene indicar el nombre de la playlist, la cantidad, el canal y el tema por separado.

### Comandos de referencia

| Petición | Resultado esperado |
|---|---|
| Crea una playlist llamada Cena con los últimos cinco vídeos de TheWillyrex sobre Minecraft que duren más de veinte minutos y pon el primero | Consultar el canal, verificar tema, ordenar, exigir una duración superior a 1.200 segundos, guardar cinco vídeos y abrir la cola en el primero. |
| Haz una playlist con los últimos 5 vídeos de Ibai | Preguntar el nombre de la lista. Se puede contestar «Llámala Cena». |
| Busca tres vídeos de Ibai y crea una playlist llamada Directos y pon el primero | Usar la búsqueda como origen y conservar el orden de las acciones. |
| Crea una playlist llamada Tarde con los últimos cinco vídeos de Ibai y pon el primero, ajusta el volumen al 25 % y pon un temporizador de 30 minutos | Crear, reproducir, ajustar el volumen y activar el temporizador en ese orden. |
| Crea una playlist llamada Viaje con la cola actual | Copiar la selección de la cola en una playlist local. |
| Busca tres canciones de Queen y guárdalas en la playlist Rock | Buscar música y añadir a la lista existente sin repetir URL. |
| Guarda esta canción en la playlist Rock | Añadir la pista activa. |
| Guarda este vídeo en favoritos | Usar la playlist Favoritos y crearla si falta. |
| Guarda estos resultados en la lista Rock | Añadir las opciones del grupo actual de la búsqueda reciente. |
| Renombra la playlist Rock a Ruta | Pedir confirmación y verificar el nombre de destino. |
| Quita la segunda de la playlist Rock | Indicar el elemento y pedir confirmación. No se elimina el archivo. |
| Mueve la segunda de la playlist Rock a la posición 3 | Pedir confirmación y conservar el resto del orden. |
| Añade el segundo a la cola | Usar el segundo candidato de la última búsqueda válida. |
| Pon después la playlist Rock | Insertar el grupo después del elemento activo conservando su orden. |
| Mueve el 1 de la cola a la posición 2 | Confirmar y reordenar sin cambiar la pista activa. |
| Sustituye la cola por la lista Rock | Confirmar y abrir la lista desde el principio. |
| Abre el canal de Ibai Live | Resolver la identidad con las reglas de la fase 1 y abrir el canal. |
| Busca en mi biblioteca Queen | Filtrar por título y artista en la biblioteca actual. |
| Busca Minecraft en mi historial | Mostrar coincidencias de la sesión local. |
| Muéstrame mis recomendaciones | Mostrar las recomendaciones ya disponibles en Playzi. |
| Retoma la sesión | Usar la sesión persistida del reproductor si existe. |
| Dime los capítulos | Mostrar los primeros 15 capítulos disponibles y su inicio. |
| Lee los subtítulos actuales | Consultar la letra activa o la ventana de subtítulos del instante actual. |

### Contrato y ejecución

La acción `media_plan` identifica un origen, filtros y de una a cuatro acciones. Una petición local reconocida no depende del LLM. Rust permite al modelo proponer el plan en los argumentos de esa misma acción. El ejecutor de JavaScript valida los campos, las cantidades, los pasos y sus combinaciones antes de consultar o modificar datos. No ejecuta código, rutas IPC ni identificadores de playlist aportados por el modelo.

```json
{
  "source": "videos",
  "channel": "TheWillyrex",
  "topic": "Minecraft",
  "count": 5,
  "sort": "newest",
  "minMinutes": 20,
  "excludeShorts": true,
  "unseen": true,
  "steps": [
    { "op": "create", "name": "Cena" },
    { "op": "play" },
    { "op": "volume", "level": 25 },
    { "op": "timer", "minutes": 30 }
  ]
}
```

- **Orígenes.** videos, music, library, history, recommendations, playlist, current, results, queue, empty, session, chapters y captions.
- **Acciones.** create, append, favorite, queue, next, play, show, volume, timer, rename, remove, move, reorder, replace, open y resume. El prompt describe el subconjunto de acciones generales. Las ediciones por posición tienen comandos locales específicos.
- **Filtros.** count admite de 1 a 50. minMinutes y maxMinutes son límites estrictos. Una duración desconocida no satisface esos filtros. Los vídeos admiten channel, topic, tab, sort, recency, excludeShorts y unseen. El título de la playlist no se interpreta como tema. «Últimos» y «recientes» en una lista ordenan por fecha. Indicar «de hoy» o «de ayer» para exigir una fecha.
- **Orden.** Los pasos usan la misma selección. No se repiten operaciones. Tras play, queue o next solo se permiten volume y timer. Los valores admitidos son de 0 a 100 para volumen y de 1 a 480 minutos para el temporizador. Los cambios de nombre, posición o retirada se solicitan por separado. Las posiciones que dice el usuario empiezan por 1.
- **Selección.** Se eliminan URL duplicadas antes del límite de cantidad. Las tarjetas muestran hasta cinco elementos por grupo. El asistente conserva los resultados restantes para pedir otra opción. La reproducción usa los controles existentes del reproductor. La cola vacía puede iniciar la reproducción al insertar elementos.

### Confirmación y recuperación de errores

- Un plan del modelo requiere confirmación antes de realizar cambios. Las ediciones de playlists y la sustitución o reordenación de la cola también la solicitan cuando se reconocen localmente. Las consultas de solo lectura de capítulos y subtítulos devuelven directamente el contenido disponible.
- Si hay tres coincidencias válidas de cinco, se presenta la cantidad y una muestra de los títulos. «Sí» ejecuta la selección preparada sin repetir la búsqueda. «No» la descarta. La pregunta caduca a los dos minutos, se consume al responder y se elimina al limpiar el chat. Con cero resultados no se crea una lista, salvo que se pida una vacía.
- La resolución ambigua de un canal permite responder con @usuario o enlace sin perder los pasos. Solo se modifica una playlist de nombre exacto e inequívoco. Un nombre ocupado nunca autoriza sobrescribirla. Antes de ejecutar se comprueban de nuevo las listas implicadas y el orden de la cola para las ediciones que lo requieren.
- La creación usa un único POST a /api/playlists con name e items. La ruta sigue admitiendo name sin items. Rust comprueba el lote antes de persistirlo y elimina duplicados. Una incorporación a una lista existente se realiza elemento por elemento. Si falla, el asistente informa cuántos se añadieron y detiene los pasos siguientes. No revierte operaciones ya completadas. Si la lista se guardó antes de fallar el reproductor, sigue disponible.
- Las cadenas que cambian la reproducción o la cola local no se ejecutan durante una sesión compartida. Reordenar la cola requiere desactivar la reproducción aleatoria. Las recomendaciones proceden del estado cargado. El filtro local de biblioteca e historial usa texto y metadatos disponibles. Esta fase no cambia el motor de recomendaciones ni instala un nuevo motor de voz.

### Pruebas de la fase 4

En [assistant_queue.test.mjs](../tests/assistant_queue.test.mjs) se ejecutan las funciones reales del reproductor con una cola local de prueba. Se verifica el orden de inserción, el índice activo y los bloqueos por sesión compartida o reproducción aleatoria. En [assistant_tools.test.mjs](../tests/assistant_tools.test.mjs) se comprueban el lenguaje, los límites, las operaciones inválidas, la confirmación, cambios concurrentes, los fallos parciales y la ejecución de cuatro pasos. [assistant_video.test.mjs](../tests/assistant_video.test.mjs) prueba el puente completo con IPC simulado, incluyendo una petición con canal similar, tema, duración y cantidad, y la cancelación de un plan propuesto por el modelo. En Rust, verificar tanto la interpretación de la acción como la ruta real de creación con un almacén de prueba.

En escritorio, crear una lista de prueba con vídeos de un canal seguido, comprobar el primer elemento, comparar el orden con la cola y cancelar una edición. Repetir con un canal inexistente y con un número mayor que las coincidencias. Probar también una lista de canciones con la reproducción aleatoria desactivada y verificar la sincronización de la cola.

## Fase 5 · DJ personalizado y aprendizaje local

En Ajustes de la compañera se puede cambiar de modo, evitar Shorts, priorizar originales y silenciar comentarios durante vídeos. El chat y las transcripciones de voz usan el mismo intérprete local. El modelo no puede guardar valoraciones ni cambiar estos ajustes.

| Petición | Comportamiento esperado |
| --- | --- |
| Activa el modo DJ | Guarda el modo. Permite presentaciones musicales y transiciones ocasionales con el motivo de selección. «Modo DJ» a secas conserva el atajo anterior a Radio local. |
| Modo asistente | Responde a petición sin comentarios espontáneos. |
| Modo compañero | Modo inicial. Permite conversar y comentar música y vídeos según el nivel de presencia. |
| Modo explorador | Favorece descubrimientos y permite comentarios musicales. Puede incluir contenido conocido. |
| Modo silencioso | Desactiva la voz y la iniciativa. Abrevia el inicio de sesión y conserva avisos y confirmaciones. |
| Ponme algo para comer | Prepara una cola de vídeos. «Recomiéndame algo para comer» muestra tarjetas sin arrancar la cola. |
| Pon algo que no haya visto de mis canales favoritos | Usa canales seguidos, descarta vistos e historial. Si hay ID de canal, un nombre igual no sustituye al ID. Sin identificadores usa el nombre normalizado. |
| Pon algo entretenido mientras trabajo, pero sin música | Busca vídeos y elimina los identificados como música por origen, categoría o título. |
| Hoy quiero descubrir música japonesa | Filtra por indicios en los metadatos y favorece novedades. |
| Hazme una sesión de una hora parecida a lo que escuché ayer | Toma creadores del día natural anterior en el historial local y limita la suma de duraciones a 60 minutos. |
| Prepara una sesión para estudiar | Da prioridad a títulos y etiquetas afines, por ejemplo piano o lo-fi. También reconoce entrenar y dormir. |
| ¿Por qué esta canción? | Explica el motivo registrado para la pista de la última selección. Si no la reconoce, lo indica. |
| ¿Qué has aprendido de mí? | Resume modo, pausa, afinidades positivas, filtros, alias y valoraciones. |

La presencia de bajo consumo y las reacciones desactivadas impiden comentarios espontáneos en todos los modos. La voz espontánea requiere activar tanto la voz DJ como la lectura espontánea. La selección y las presentaciones locales funcionan sin modelo. Los comentarios generativos opcionales mantienen la configuración del proveedor del asistente.

### Qué se selecciona

El DJ combina Radio local, recomendaciones de música, canciones y favoritos de la biblioteca. Para vídeo usa el feed y las recomendaciones cargadas. No busca en todo YouTube. Los filtros de estilo, idioma, versiones y música son aproximaciones con metadatos. No analizan el audio. Una petición sin coincidencias deja la cola intacta. La selección personal se bloquea durante una sesión compartida.

Sin duración se eligen hasta 15 pistas o 5 vídeos. Con duración se admiten hasta 8 horas y 50 elementos, se descartan duraciones desconocidas y se avisa al reproducir si se cubre menos del 90 % solicitado. Es un límite sobre duraciones conocidas, sin cortar pistas ni programar un temporizador. Se omiten duplicados, la reproducción actual y exclusiones. Se alternan creadores de puntuación similar y se reduce la prioridad de las últimas 50 selecciones en memoria, incluidas las vistas previas.

### Aprendizaje y controles

El cálculo reutiliza los eventos locales de reproducción de Radio local. No crea otro historial ni entrena el modelo de lenguaje. Cada escucha satisfactoria de los últimos 90 días suma un punto al creador, otro si tiene menos de 30 días y otro si coincide la franja horaria. Las repeticiones acumulan puntos. Un salto temprano resta dos puntos durante los primeros 30 días y uno después. Se ignoran errores, intervalos en pausa y eventos anteriores al reinicio. La afinidad se limita al intervalo de −8 a +8. También cuentan favoritos, suscripciones y valoraciones explícitas.

- «Me gusta esta canción», «Ponme menos de este artista», «No me recomiendes este canal» y «Vuelve a recomendarme este canal» actualizan la valoración compartida con Radio local. Una exclusión elimina al candidato aunque tenga afinidad positiva. Las valoraciones del DJ no editan la lista de favoritos.
- «Pausa el aprendizaje» y «Reanuda el aprendizaje» afectan al DJ y a Radio local. La pausa excluye escuchas del cálculo. El historial normal sigue disponible para detectar vistos y responder a peticiones sobre ayer.
- «Reinicia el aprendizaje del DJ» requiere confirmación y conserva historial, favoritos, valoraciones, exclusiones, pausa y preferencias. El reinicio con `keepFeedback: true` se distingue del reinicio general de Radio local que también borra valoraciones.
- «Borra mis preferencias del DJ» requiere confirmación y restablece modo, filtros y alias. No borra valoraciones ni afinidades. Se puede responder «No» para cancelar.
- «Cuando te pida Willyrex, normalmente me refiero a TheWillyrex» guarda un alias. «Olvida el alias Willyrex» lo elimina. Máximo 32 alias de 80 caracteres por campo. Una petición explícita de canal, un @usuario o una búsqueda sobre alguien tienen prioridad.
- «No me recomiendes shorts», «Cuando te pida música, prefiero las versiones originales» y «No me interrumpas mientras estoy viendo un vídeo» guardan preferencias en `settings.dj`. Una búsqueda expresa de Shorts o covers prevalece sobre la preferencia.

### Comprobación en escritorio

Con una biblioteca cargada, probar por chat y voz una vista previa y una sesión. Verificar la cola, pedir el motivo, excluir una pista y repetir la selección. Cambiar a Silencioso y comprobar la ausencia de voz y comentarios. Reiniciar la aplicación y comprobar la persistencia del modo y las exclusiones. Cancelar primero el reinicio del aprendizaje y luego confirmarlo. Verificar que se conservan las exclusiones y que desaparecen las afinidades anteriores.

## Chat flotante y control del avatar

El panel vertical usa `.comp-chat-panel` (con ancho adaptable `min(264px, calc(100% - 170px))` y `flex-shrink: 0` en el formulario inferior). La clase `.comp-chat-card` queda reservada a los botones de resultados. Probar con un historial largo y tarjetas. Solo el historial debe desplazarse, manteniendo visibles cabecera, accesos rápidos y formulario.

Hay dos formas de provocar una reacción.

- **Orden directa.** «Guíñame un ojo», «asiente con la cabeza», «baila», «haz una pose», «salúdame», «sonríe», «bosteza», «pon cara pensativa», «pon cara de sorpresa» y «sonrójate» activan gestos locales sin depender del proveedor. «Baila» usa el gesto de celebración disponible en el avatar.
- **Conversación con el LLM.** Con el modelo activado, probar «Salúdame con una frase breve y hazme un guiño con el avatar». El modelo puede devolver `mood`, `gesture` y opcionalmente `expression` (validada contra las expresiones seguras reales del pack activo) junto con el texto. El servidor de `*.model3.json` autodescubre archivos `.exp3.json` y `.motion3.json` de packs VTube Studio que no los listaban en `FileReferences`. El puente valida los gestos e infiere una reacción si falta el campo. El valor explícito `none` evita el gesto. Las respuestas explícitas `assistant_reply` con `directiveId` omiten el cooldown ambiental. Las búsquedas estructuradas de canal se resuelven localmente.

También están disponibles localmente y vía LLM: `queue_info` («¿qué sigue en la cola?», «muéstrame la cola») y controles extendidos de `playback_control` (`shuffle`, `repeat`, `autoplay`, `seek` con `deltaSecs` en `[-300, 300]`).

En **Diagnóstico IA ↔ Modelo** comprobar el origen, el gesto, si fue inferido y el informe del controlador. Un movimiento o expresión indica la selección de una animación del pack. El gesto por parámetros depende de los ojos, cabeza y otros controles disponibles en el modelo. El informe describe la orden del controlador y no garantiza que todos los parámetros sean visibles en cada avatar. Revisar también el movimiento reducido.

[El receptor flotante](../static/js/companion/bridge/floating_directives.js) deduplica la respuesta y la sincronización por ID. Durante la carga conserva el último gesto hasta diez segundos. Una vez listo el avatar comunica su informe a la ventana principal. Las [pruebas del avatar](../tests/assistant_avatar.test.mjs) verifican la entrega y los valores de apertura ocular del controlador Live2D con un núcleo simulado.

Prueba opcional con Ollama local y `qwen3.5:2b` ya instalado. Ejecutar `cargo test -p playzi-core --test assistant_avatar -- --ignored --nocapture`. Utiliza el puerto 11434 o `PLAYZI_TEST_OLLAMA_PORT`. Comprueba el JSON real del modelo, sin abrir el escritorio ni modificar las preferencias.

## Mapa de implementación

| Archivo | Responsabilidad |
|---|---|
| [personal_dj.js](../static/js/companion/personal_dj.js) y [pruebas](../tests/assistant_dj.test.mjs) | Modos, selección, explicaciones y preferencias. |
| [recommendations.rs](../crates/playzi-core/src/recommendations.rs) y [companion.rs](../crates/playzi-core/src/companion.rs) | Afinidad, valoraciones y persistencia de ajustes. |
| [assistant_router.js](../static/js/companion/assistant_router.js) | Prioridad de las intenciones y respuestas visibles. |
| [video_plan.js](../static/js/companion/video_plan.js) | Extracción, normalización del plan, identidad, fechas, filtros y aclaraciones. |
| [assistant_memory.js](../static/js/companion/assistant_memory.js) | Continuaciones de vídeo, preguntas, caducidad y comparación contextual de voz. |
| [assistant_voice.js](../static/js/companion/assistant_voice.js) | Reconocimiento de voz y entrega de alternativas. |
| [Panel](../static/js/views/companion_hub.js) y [ventana flotante](../static/js/companion.js) | Envío de alternativas y validación de la tarjeta elegida. |
| [assistant_memory.test.mjs](../tests/assistant_memory.test.mjs) | Correcciones, caducidad, opciones de voz y simulación de reconocimiento. |
| [media_tools.js](../static/js/companion/media_tools.js) | Planes de herramientas, validación, preparación y ejecución ordenada. |
| [engine.js](../static/js/player/engine.js) | Inserción de grupos y movimiento de elementos en la cola. |
| [routes_music.rs](../crates/playzi-desktop/src/commands/routes_music.rs) | Creación de playlists con un lote de elementos. |
| [assistant_actions.js](../static/js/companion/assistant_actions.js) | IPC, búsqueda, estado de candidatos, tarjetas y cola. |
| [assistant.rs](../crates/playzi-core/src/assistant.rs) | Esquema del modelo, normalización y pruebas de Rust. |
| [assistant_video.test.mjs](../tests/assistant_video.test.mjs) | Frases de regresión, fechas, canales homónimos e integración con proveedores simulados. |

## Verificación al modificar el asistente

Ejecutar desde la raíz. En Windows mantener los comandos Cargo en secuencia.

```powershell
node --test tests/assistant*.test.mjs
cargo test -p playzi-core --lib -- assistant::tests recommendations::tests companion::tests
cargo test -p playzi-desktop --lib companion
cargo test -p playzi-desktop --lib desktop_api_router_handles_bootstrap_config_collections_and_playlists
node --test tests/*.test.mjs
```

La prueba de integración recorre además una conversación con cambios de fecha, autor, vídeos vistos y confirmación de voz. Llama al puente de chat y observa la cola. Simula las respuestas IPC, el modelo y la reproducción. No necesita red. Para validar en escritorio, repetir los ejemplos de la tabla con el modelo activado y desactivado, por texto y voz. Comprobar la transcripción, el enlace del canal abierto y la fecha. Probar también una búsqueda sin coincidencias, dos homónimos, una aclaración con @usuario y un reintento tras agotar los candidatos.

Al cambiar archivos de static, copiar cada archivo modificado a la misma ruta relativa de crates/playzi-desktop/dist y verificar SHA-256. Mantener la versión local hasta preparar la publicación.
