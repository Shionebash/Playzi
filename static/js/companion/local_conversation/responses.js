// Result keys describe completed actions. Unknown or failed operations keep the
// original executor's explanation, never a random success acknowledgement.
export const responses = {
  frequentChannel: ["smug","Vuelves a {channel}. ¿Buscamos algo parecido?", "Otra de {channel}, uno de tus canales frecuentes.", "Hoy toca {channel} de nuevo."],
  later: ["warm","Guardado en «Ver más tarde».","Ya tienes el vídeo en «Ver más tarde».","Lo dejé en la lista «Ver más tarde»."],
  channel: ["focus","Aquí tienes el canal.", "Abrí el canal del vídeo.", "Vamos al canal de este vídeo."],
  pause: ["calm", "En pausa.", "Pausa hecha. Seguimos cuando quieras.", "Aquí nos quedamos por ahora."],
  play: ["warm", "Seguimos con {track}.", "De vuelta a {track}.", "Reanudando {track}."],
  next: ["joy", "Pasamos a la siguiente.", "Cambio de pista.", "Vamos con otra."],
  prev: ["warm", "Volvemos a la anterior.", "Una pista atrás.", "Regresamos a la pista anterior."],
  replay: ["smug", "¡Otra vez desde el principio!", "Un bis para {track}.", "Volvemos al primer segundo de {track}."],
  favorite: ["starstruck","¡Otra para la colección! Guardada en Favoritos.", "¡A Favoritos! Ahí queda {track}.", "Ya tienes {track} en Favoritos.", "Guardada en Favoritos. ¡Buen gusto!", "¡Una más en Favoritos!"],
  volume: ["calm", "Volumen al {level} %.", "Queda al {level} %.", "El volumen está ahora al {level} %."],
  mute: ["sleep","Audio silenciado.", "Sonido desactivado.", "En silencio."],
  unmute: ["warm","Sonido activado.", "Volvemos con sonido.", "Silencio desactivado."],
  sleep_timer: ["sleep","Pausa en {minutes} min.", "En {minutes} min se pausará la reproducción.", "Temporizador listo para dentro de {minutes} min."],
  stopTimer: ["warm","Temporizador cancelado.", "Ya no hay pausa programada.", "Quité el temporizador."],
  audio_only: ["calm","Solo audio.", "Seguimos sin imagen.", "El vídeo queda en modo de solo audio."],
  watch_video: ["wave","Volvemos a la imagen.", "Vídeo en pantalla.", "Aquí tienes el vídeo."],
  local_radio: ["dance","Arranca tu radio local.", "Ya suena la radio de tu biblioteca.", "Radio local en marcha."],
  rediscovery: ["melancholic","Hora de redescubrir {track}.", "Del archivo al reproductor. Suena {track}.", "Rescatamos {track}."],
  track_radio: ["nervous_hype","Mezcla lista. Empezamos con {track}.", "Vamos con música parecida. Suena {track}.", "Arranca la selección con {track}."],
  play_playlist: ["warm","Suena tu lista «{playlist}».", "Abrí «{playlist}».", "Empezamos con «{playlist}»."],
  play_library: ["warm","Desde tu biblioteca, {track}.", "Ya suena {track}.", "Reproduciendo {track}."],
  resume: ["warm","Continuamos con {track}.", "Volvemos a donde dejaste {track}.", "Retomamos {track}."],
  spontaneous_skip: ["awkward","¿Probamos una mezcla diferente?", "Si no das con la pista, prueba «radio local».", "¿Cambiamos de estilo?"],
  spontaneous_replay: ["smug","¡Eso sí que es un bis!", "Parece que esta se queda un rato.", "¿La guardamos en Favoritos?"],
  spontaneous_radio: ["dance","A ver qué trae esta mezcla.", "La radio ya tiene el turno.", "Dejemos que suene la selección."],
  spontaneous_rediscovery: ["melancholic","Un viaje a tu biblioteca.", "¿Te acuerdas de esta?", "Un momento para redescubrir música."],
  spontaneous_track_change: ["joy","Ahora suena {track}.", "Entra {track}.", "Le toca el turno a {track}."],
  spontaneous_video_intro: ["focus","Si prefieres escuchar, puedes decir «solo audio».", "¿Vemos {track}?", "Puedes pedirme una pausa cuando quieras."],
  spontaneous_video_milestone: ["calm","¿Te apetece una pausa?", "Si necesitas descansar, dime «pausa».", "Recuerda que puedes activar el temporizador."],
  spontaneous_chapter: ["focus","Nuevo capítulo. {chapter}", "Entramos en «{chapter}».", "Comienza «{chapter}»."],
};

// Short optional follow-ups depend on the role and the kind of interaction.
// Neither a follow-up nor a response triggers another action.
export const followUps = {
  welcome: {
    assistant: ["Di «ayuda» para ver los comandos.", "Puedo mostrarte la cola."],
    dj: ["¿Arrancamos la sesión?", "Tú eliges la primera pista."],
    companion: ["Me alegra tenerte por aquí.", "¿Qué tal tu día?"],
    explorer: ["¿Descubrimos algo distinto?", "Podemos rescatar música de tu biblioteca."],
  },
  listening: {
    assistant: ["Di «qué sigue» para consultar la cola.", "Puedes pedirme que ajuste el volumen."],
    dj: ["¿Qué ponemos después?", "¿Seguimos con este ritmo?"],
    companion: ["¿Seguimos escuchando juntos?", "¿Te apetece repetirla luego?"],
    explorer: ["Prueba «más como esta».", "¿Te apetece explorar la radio local?"],
  },
  playful: {
    assistant: ["Di «qué emociones tienes» para ver más gestos.", "También puedes pedirme un guiño."],
    dj: ["¿Le ponemos música?", "¿Y si lo acompañamos con un baile?"],
    companion: ["¡Ahora te toca a ti!", "¿Te hizo sonreír?"],
    explorer: ["¿Probamos otra expresión?", "¿Qué gesto descubrimos ahora?"],
  },
  calm: {
    assistant: ["Puedes decir «temporizador de 30 minutos».", "Dime «pausa» cuando quieras."],
    dj: ["Tú marcas el ritmo.", "Podemos ir más despacio."],
    companion: ["Sin prisa.", "Me quedo por aquí."],
    explorer: ["Podemos volver a tus canciones conocidas.", "¿Te gustaría volver a una lista favorita?"],
  },
};
