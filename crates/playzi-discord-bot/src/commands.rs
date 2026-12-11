use std::sync::Arc;

use anyhow::Error;
use poise::ChoiceParameter;
use serenity::all::{
    ApplicationId, ChannelId, ChannelType, Colour, CreateEmbed, CreateEmbedFooter, CreateInvite,
    CreateMessage, GuildChannel, Http, InviteTargetType, Permissions,
};

use crate::audio;
use crate::hub_bridge;
use crate::panel;
use crate::rooms;
use crate::state::{
    BotState, HubOutboundEvent, RepeatMode, RoomControlMode, VideoQuality, parse_timestamp_secs,
    vote_skip_threshold,
};

pub type Context<'a> = poise::Context<'a, Arc<BotState>, Error>;

#[derive(Debug, Clone, Copy, ChoiceParameter)]
pub enum RoomModeChoice {
    #[name = "abierta"]
    Open,
    #[name = "dj"]
    DjOnly,
    #[name = "votos"]
    VoteSkip,
}

impl From<RoomModeChoice> for RoomControlMode {
    fn from(value: RoomModeChoice) -> Self {
        match value {
            RoomModeChoice::Open => RoomControlMode::Open,
            RoomModeChoice::DjOnly => RoomControlMode::DjOnly,
            RoomModeChoice::VoteSkip => RoomControlMode::VoteSkip,
        }
    }
}

#[derive(Debug, Clone, Copy, ChoiceParameter)]
pub enum RepeatChoice {
    #[name = "off"]
    Off,
    #[name = "cancion"]
    Track,
    #[name = "cola"]
    Queue,
}

impl From<RepeatChoice> for RepeatMode {
    fn from(value: RepeatChoice) -> Self {
        match value {
            RepeatChoice::Off => RepeatMode::Off,
            RepeatChoice::Track => RepeatMode::Track,
            RepeatChoice::Queue => RepeatMode::Queue,
        }
    }
}

#[derive(Debug, Clone, Copy, ChoiceParameter)]
pub enum VideoQualityChoice {
    #[name = "720p (por defecto)"]
    P720,
    #[name = "1080p (Full HD)"]
    P1080,
    #[name = "1440p (2K)"]
    P1440,
    #[name = "4K / Superior (2160p+)"]
    P2160,
}

impl From<VideoQualityChoice> for VideoQuality {
    fn from(value: VideoQualityChoice) -> Self {
        match value {
            VideoQualityChoice::P720 => VideoQuality::P720,
            VideoQualityChoice::P1080 => VideoQuality::P1080,
            VideoQualityChoice::P1440 => VideoQuality::P1440,
            VideoQualityChoice::P2160 => VideoQuality::P2160,
        }
    }
}

/// Configura Playzi Bot en este servidor (categoría, canal Join-to-Create y SponsorBlock).
#[poise::command(
    slash_command,
    guild_only,
    required_permissions = "MANAGE_CHANNELS",
    description_localized("es-ES", "Configura categoría, canal lobby Join-to-Create y SponsorBlock")
)]
pub async fn setup(
    ctx: Context<'_>,
    #[description = "Categoría donde se crearán las salas de voz temporales"]
    #[channel_types("Category")]
    categoria: Option<GuildChannel>,
    #[description = "Canal de voz disparador Join-to-Create (entrar crea una sala)"]
    #[channel_types("Voice")]
    lobby: Option<GuildChannel>,
    #[description = "Activar o desactivar salto automático con SponsorBlock"]
    sponsorblock: Option<bool>,
    #[description = "Modo de control por defecto para nuevas salas"]
    modo_defecto: Option<RoomModeChoice>,
) -> Result<(), Error> {
    let guild_id = ctx.guild_id().expect("guild_only");
    let updated = ctx.data().guild_configs.update(guild_id.get(), |cfg| {
        if let Some(cat) = &categoria {
            if cat.kind == ChannelType::Category {
                cfg.category_id = Some(cat.id.get());
            }
        }
        if let Some(lob) = &lobby {
            if lob.kind == ChannelType::Voice {
                cfg.lobby_channel_id = Some(lob.id.get());
            }
        }
        if let Some(sb) = sponsorblock {
            cfg.sponsorblock_enabled = sb;
        }
        if let Some(mode) = modo_defecto {
            cfg.default_mode = mode.into();
        }
    })?;

    let cat_text = updated
        .category_id
        .map(|id| format!("<#{id}>"))
        .unwrap_or_else(|| "Sin categoría (raíz)".to_string());
    let lobby_text = updated
        .lobby_channel_id
        .map(|id| format!("<#{id}>"))
        .unwrap_or_else(|| "No configurado".to_string());

    reply_ephemeral(
        &ctx,
        format!(
            "⚙️ **Configuración de Playzi actualizada**\n• Categoría: {cat_text}\n• Lobby Join-to-Create: {lobby_text}\n• SponsorBlock: {}\n• Modo por defecto: **{}**",
            if updated.sponsorblock_enabled { "Activado" } else { "Desactivado" },
            updated.default_mode.label()
        ),
    )
    .await?;
    Ok(())
}

/// Gestiona la sala de voz temporal de Playzi (/sala crear, /sala cerrar, /sala modo).
#[poise::command(
    slash_command,
    guild_only,
    subcommands("sala_crear", "sala_cerrar", "sala_modo"),
    subcommand_required
)]
pub async fn sala(_ctx: Context<'_>) -> Result<(), Error> {
    Ok(())
}

/// Crea un canal de voz temporal personalizado y conecta el bot automáticamente.
#[poise::command(slash_command, guild_only, rename = "crear")]
pub async fn sala_crear(
    ctx: Context<'_>,
    #[description = "Nombre opcional para la sala de voz"] nombre: Option<String>,
) -> Result<(), Error> {
    ctx.defer_ephemeral().await?;
    let guild_id = ctx.guild_id().expect("guild_only");
    let author = ctx.author();
    let display_name = ctx
        .author_member()
        .await
        .map(|m| m.display_name().to_string())
        .unwrap_or_else(|| author.name.clone());

    let user_in_voice = rooms::find_user_voice_channel(ctx.serenity_context(), guild_id, author.id).is_some();

    let channel_id = rooms::create_temp_room(
        ctx.serenity_context(),
        ctx.data(),
        guild_id,
        author.id,
        &display_name,
        nombre.as_deref(),
        user_in_voice,
    )
    .await?;

    reply_ephemeral(
        &ctx,
        format!(
            "🎵 Sala creada y bot conectado en <#{channel_id}>. Usa `/play` en el chat de ese canal para empezar."
        ),
    )
    .await?;
    Ok(())
}

/// Cierra la sala de voz temporal y desconecta el bot.
#[poise::command(slash_command, guild_only, rename = "cerrar")]
pub async fn sala_cerrar(ctx: Context<'_>) -> Result<(), Error> {
    let guild_id = ctx.guild_id().expect("guild_only");
    let Some(session_arc) = ctx.data().get_session(guild_id).await else {
        reply_ephemeral(&ctx, "No hay ninguna sala activa de Playzi en este servidor.").await?;
        return Ok(());
    };

    let is_admin = user_is_admin(&ctx).await;
    let (allowed, is_temp, voice_channel_id) = {
        let guard = session_arc.lock().await;
        (
            guard.can_control(ctx.author().id, is_admin),
            guard.is_temp_channel,
            guard.voice_channel_id,
        )
    };
    if !allowed {
        reply_ephemeral(&ctx, "Solo el Host/DJ o un administrador puede cerrar la sala.").await?;
        return Ok(());
    }

    let msg = if is_temp {
        "👋 Cerrando sala de Playzi y desconectando el bot...".to_string()
    } else {
        format!("👋 Desconectando el bot de <#{voice_channel_id}>...")
    };
    reply_ephemeral(&ctx, msg).await?;
    rooms::destroy_room(ctx.serenity_context(), ctx.data(), guild_id, true).await?;
    Ok(())
}

/// Une el bot al canal de voz en el que estás conectado actualmente.
#[poise::command(
    slash_command,
    guild_only,
    description_localized("es-ES", "Une el bot al canal de voz en el que estás conectado")
)]
pub async fn join(ctx: Context<'_>) -> Result<(), Error> {
    ctx.defer_ephemeral().await?;
    let guild_id = ctx.guild_id().expect("guild_only");
    let author = ctx.author();

    let Some(channel_id) = rooms::find_user_voice_channel(ctx.serenity_context(), guild_id, author.id) else {
        reply_ephemeral(
            &ctx,
            "Debes estar conectado a un canal de voz para que pueda unirme.",
        )
        .await?;
        return Ok(());
    };

    let is_admin = user_is_admin(&ctx).await;
    rooms::join_existing_room(
        ctx.serenity_context(),
        ctx.data(),
        guild_id,
        channel_id,
        author.id,
        is_admin,
    )
    .await?;

    reply_ephemeral(
        &ctx,
        format!("🔊 Conectado a <#{channel_id}>. Usa `/play` para empezar a reproducir."),
    )
    .await?;
    Ok(())
}

/// Cambia el modo de control de la sala activa (abierta, dj o votos).
#[poise::command(slash_command, guild_only, rename = "modo")]
pub async fn sala_modo(
    ctx: Context<'_>,
    #[description = "Nuevo modo de control para la sala"] modo: RoomModeChoice,
) -> Result<(), Error> {
    let guild_id = ctx.guild_id().expect("guild_only");
    let Some(session_arc) = ctx.data().get_session(guild_id).await else {
        reply_ephemeral(&ctx, "No hay ninguna sala activa de Playzi.").await?;
        return Ok(());
    };

    let is_admin = user_is_admin(&ctx).await;
    let is_host = session_arc.lock().await.host_user_id == ctx.author().id;
    if !is_host && !is_admin {
        reply_ephemeral(&ctx, "Solo el Host de la sala o un administrador puede cambiar el modo.").await?;
        return Ok(());
    }

    let new_mode: RoomControlMode = modo.into();
    {
        let mut guard = session_arc.lock().await;
        guard.control_mode = new_mode;
        guard.vote_skip_users.clear();
    }
    panel::upsert_panel(ctx.serenity_context(), ctx.data(), guild_id).await;
    ctx.data().notify_activity(guild_id);
    reply_ephemeral(&ctx, format!("🎛️ Modo de sala cambiado a **{}**.", new_mode.label())).await?;
    Ok(())
}

/// Reproduce o encola un video, canción o playlist de YouTube en la sala de Playzi.
#[poise::command(slash_command, guild_only)]
pub async fn play(
    ctx: Context<'_>,
    #[description = "URL de YouTube, playlist o término de búsqueda"] consulta: String,
) -> Result<(), Error> {
    ctx.defer_ephemeral().await?;
    let guild_id = ctx.guild_id().expect("guild_only");
    let author = ctx.author();
    let display_name = ctx
        .author_member()
        .await
        .map(|m| m.display_name().to_string())
        .unwrap_or_else(|| author.name.clone());

    let channel_id = rooms::ensure_room_for_user(
        ctx.serenity_context(),
        ctx.data(),
        guild_id,
        author.id,
        &display_name,
    )
    .await?;

    let tracks = audio::resolve_query_tracks(ctx.data(), &consulta, author.id, &display_name).await?;
    let total_added = tracks.len();

    let session_arc = ctx
        .data()
        .get_session(guild_id)
        .await
        .ok_or_else(|| anyhow::anyhow!("La sesión de sala no está disponible."))?;

    let (should_start_now, first_track, position) = {
        let mut guard = session_arc.lock().await;
        let idle = guard.current.is_none();
        let mut iter = tracks.into_iter();
        if idle {
            let first = iter.next();
            for rest in iter {
                guard.enqueue(rest);
            }
            (true, first, 0)
        } else {
            let mut first_pos = 0;
            let mut first_ref = None;
            for (i, t) in iter.enumerate() {
                if i == 0 {
                    first_ref = Some(t.clone());
                }
                guard.notify_hub(HubOutboundEvent::AddTrack(t.clone()));
                let pos = guard.enqueue(t);
                if i == 0 {
                    first_pos = pos;
                }
            }
            guard.notify_hub(HubOutboundEvent::SyncState);
            (false, first_ref, first_pos)
        }
    };

    if should_start_now {
        if let Some(track) = first_track {
            let title = track.title.clone();
            let dur = track.duration_text.clone();
            audio::start_track_playback(ctx.serenity_context(), ctx.data(), guild_id, track, 0.0).await?;
            if total_added > 1 {
                reply_ephemeral(
                    &ctx,
                    format!(
                        "▶️ Reproduciendo **{title}** (`{dur}`) en <#{channel_id}> y agregadas **{}** pistas más a la cola.",
                        total_added - 1
                    ),
                )
                .await?;
            } else {
                reply_ephemeral(&ctx, format!("▶️ Reproduciendo **{title}** (`{dur}`) en <#{channel_id}>.")).await?;
            }
        }
    } else {
        panel::upsert_panel(ctx.serenity_context(), ctx.data(), guild_id).await;
        ctx.data().notify_activity(guild_id);
        if total_added > 1 {
            reply_ephemeral(
                &ctx,
                format!("➕ Agregadas **{total_added}** pistas a la cola de <#{channel_id}>."),
            )
            .await?;
        } else if let Some(track) = first_track {
            reply_ephemeral(
                &ctx,
                format!(
                    "➕ Encolado en posición **#{position}**: **{}** (`{}`)",
                    track.title, track.duration_text
                ),
            )
            .await?;
        }
    }

    Ok(())
}

/// Pausa o reanuda la reproducción actual.
#[poise::command(slash_command, guild_only)]
pub async fn pause(ctx: Context<'_>) -> Result<(), Error> {
    let guild_id = ctx.guild_id().expect("guild_only");
    let Some(session_arc) = ctx.data().get_session(guild_id).await else {
        reply_ephemeral(&ctx, "No hay ninguna sala activa.").await?;
        return Ok(());
    };
    let is_admin = user_is_admin(&ctx).await;
    if !session_arc.lock().await.can_control(ctx.author().id, is_admin) {
        reply_ephemeral(&ctx, "Solo el Host/DJ puede pausar o reanudar en esta sala.").await?;
        return Ok(());
    }

    let paused = audio::toggle_pause(ctx.serenity_context(), ctx.data(), guild_id).await?;
    reply_ephemeral(
        &ctx,
        if paused {
            "⏸️ Reproducción en pausa."
        } else {
            "▶️ Reproducción reanudada."
        },
    )
    .await?;
    Ok(())
}

/// Salta a la siguiente pista de la cola (respeta el modo Vote-Skip si está activo).
#[poise::command(slash_command, guild_only)]
pub async fn skip(ctx: Context<'_>) -> Result<(), Error> {
    ctx.defer_ephemeral().await?;
    let guild_id = ctx.guild_id().expect("guild_only");
    let Some(session_arc) = ctx.data().get_session(guild_id).await else {
        reply_ephemeral(&ctx, "No hay ninguna sala activa.").await?;
        return Ok(());
    };

    let is_admin = user_is_admin(&ctx).await;
    let user_id = ctx.author().id;
    let (mode, can_direct, room_channel_id) = {
        let guard = session_arc.lock().await;
        (
            guard.control_mode,
            guard.can_control(user_id, is_admin),
            guard.voice_channel_id,
        )
    };

    if !can_direct {
        if mode == RoomControlMode::VoteSkip {
            let listeners = rooms::count_human_listeners(ctx.serenity_context(), guild_id, room_channel_id);
            let needed = vote_skip_threshold(listeners);
            let votes = {
                let mut guard = session_arc.lock().await;
                guard.vote_skip_users.insert(user_id);
                guard.vote_skip_users.len()
            };
            if votes < needed {
                reply_ephemeral(&ctx, format!("🗳️ Voto para saltar registrado ({votes}/{needed}).")).await?;
                return Ok(());
            }
        } else {
            reply_ephemeral(&ctx, "Solo el Host/DJ puede saltar en esta sala.").await?;
            return Ok(());
        }
    }

    match audio::advance_queue(ctx.serenity_context(), ctx.data(), guild_id, false).await? {
        Some(next) => {
            reply_ephemeral(
                &ctx,
                format!("⏭️ Saltado. Ahora suena: **{}** (`{}`)", next.title, next.duration_text),
            )
            .await?;
        }
        None => {
            reply_ephemeral(&ctx, "⏭️ Saltado. La cola quedó vacía.").await?;
        }
    }
    Ok(())
}

/// Adelanta o retrocede la pista actual a un tiempo específico (ej. 1:30 o 90).
#[poise::command(slash_command, guild_only)]
pub async fn seek(
    ctx: Context<'_>,
    #[description = "Tiempo destino (ej. 90, 1:30, 1:02:15)"] tiempo: String,
) -> Result<(), Error> {
    ctx.defer_ephemeral().await?;
    let guild_id = ctx.guild_id().expect("guild_only");
    let Some(session_arc) = ctx.data().get_session(guild_id).await else {
        reply_ephemeral(&ctx, "No hay ninguna sala activa.").await?;
        return Ok(());
    };
    let is_admin = user_is_admin(&ctx).await;
    if !session_arc.lock().await.can_control(ctx.author().id, is_admin) {
        reply_ephemeral(&ctx, "Solo el Host/DJ puede mover el tiempo de reproducción.").await?;
        return Ok(());
    }

    let Some(secs) = parse_timestamp_secs(&tiempo) else {
        reply_ephemeral(&ctx, "Formato inválido. Usa segundos (`90`) o `mm:ss` (`1:30`).").await?;
        return Ok(());
    };

    audio::seek_current(ctx.serenity_context(), ctx.data(), guild_id, secs).await?;
    let formatted = playzi_core::youtube::format_duration(Some(secs.max(0.0).round() as u64));
    reply_ephemeral(&ctx, format!("⏩ Posición movida a **{formatted}**.")).await?;
    Ok(())
}

/// Detiene la reproducción actual y vacía la cola sin cerrar la sala.
#[poise::command(slash_command, guild_only)]
pub async fn stop(ctx: Context<'_>) -> Result<(), Error> {
    let guild_id = ctx.guild_id().expect("guild_only");
    let Some(session_arc) = ctx.data().get_session(guild_id).await else {
        reply_ephemeral(&ctx, "No hay ninguna sala activa.").await?;
        return Ok(());
    };
    let is_admin = user_is_admin(&ctx).await;
    if !session_arc.lock().await.can_control(ctx.author().id, is_admin) {
        reply_ephemeral(&ctx, "Solo el Host/DJ puede detener la reproducción.").await?;
        return Ok(());
    }

    audio::stop_playback(ctx.serenity_context(), ctx.data(), guild_id).await?;
    reply_ephemeral(&ctx, "⏹️ Reproducción detenida y cola limpiada.").await?;
    Ok(())
}

/// Muestra la pista actual y las siguientes en la cola.
#[poise::command(slash_command, guild_only)]
pub async fn queue(ctx: Context<'_>) -> Result<(), Error> {
    let guild_id = ctx.guild_id().expect("guild_only");
    let Some(session_arc) = ctx.data().get_session(guild_id).await else {
        reply_ephemeral(&ctx, "No hay ninguna sala activa.").await?;
        return Ok(());
    };
    let summary = {
        let guard = session_arc.lock().await;
        panel::format_queue_summary(&guard)
    };
    reply_ephemeral(&ctx, summary).await?;
    Ok(())
}

/// Mezcla aleatoriamente las pistas pendientes en la cola.
#[poise::command(slash_command, guild_only)]
pub async fn shuffle(ctx: Context<'_>) -> Result<(), Error> {
    let guild_id = ctx.guild_id().expect("guild_only");
    let Some(session_arc) = ctx.data().get_session(guild_id).await else {
        reply_ephemeral(&ctx, "No hay ninguna sala activa.").await?;
        return Ok(());
    };
    let is_admin = user_is_admin(&ctx).await;
    if !session_arc.lock().await.can_control(ctx.author().id, is_admin) {
        reply_ephemeral(&ctx, "Solo el Host/DJ puede mezclar la cola.").await?;
        return Ok(());
    }
    {
        let mut guard = session_arc.lock().await;
        guard.shuffle_queue();
        guard.notify_hub(HubOutboundEvent::SyncState);
    }
    panel::upsert_panel(ctx.serenity_context(), ctx.data(), guild_id).await;
    ctx.data().notify_activity(guild_id);
    reply_ephemeral(&ctx, "🔀 Cola mezclada.").await?;
    Ok(())
}

/// Configura el modo de repetición (off, cancion o cola).
#[poise::command(slash_command, guild_only)]
pub async fn repeat(
    ctx: Context<'_>,
    #[description = "Modo de repetición"] modo: RepeatChoice,
) -> Result<(), Error> {
    let guild_id = ctx.guild_id().expect("guild_only");
    let Some(session_arc) = ctx.data().get_session(guild_id).await else {
        reply_ephemeral(&ctx, "No hay ninguna sala activa.").await?;
        return Ok(());
    };
    let is_admin = user_is_admin(&ctx).await;
    if !session_arc.lock().await.can_control(ctx.author().id, is_admin) {
        reply_ephemeral(&ctx, "Solo el Host/DJ puede cambiar la repetición.").await?;
        return Ok(());
    }
    let repeat_mode: RepeatMode = modo.into();
    {
        let mut guard = session_arc.lock().await;
        guard.repeat_mode = repeat_mode;
        guard.notify_hub(HubOutboundEvent::SyncState);
    }
    panel::upsert_panel(ctx.serenity_context(), ctx.data(), guild_id).await;
    ctx.data().notify_activity(guild_id);
    reply_ephemeral(&ctx, format!("🔁 Modo de repetición: **{}**.", repeat_mode.label())).await?;
    Ok(())
}

/// Cambia la calidad del video en la Activity (por defecto 720p, o alternar a 1080p / superior).
#[poise::command(
    slash_command,
    guild_only,
    rename = "video-calidad",
    description_localized(
        "es-ES",
        "Cambia la calidad de video de la Activity (720p por defecto, 1080p o superior)"
    )
)]
pub async fn video_calidad(
    ctx: Context<'_>,
    #[description = "Calidad deseada (si se omite, muestra la actual)"]
    calidad: Option<VideoQualityChoice>,
) -> Result<(), Error> {
    let guild_id = ctx.guild_id().expect("guild_only");
    let current_quality = ctx.data().guild_configs.get(guild_id.get()).video_quality;

    let Some(choice) = calidad else {
        reply_ephemeral(
            &ctx,
            format!(
                "🎬 Calidad de video actual: **{}**.\nUsa `/video-calidad calidad:...` para alternar entre **720p**, **1080p**, **1440p (2K)** o **4K / Superior**.",
                current_quality.label()
            ),
        )
        .await?;
        return Ok(());
    };

    if let Some(session_arc) = ctx.data().get_session(guild_id).await {
        let is_admin = user_is_admin(&ctx).await;
        if !session_arc.lock().await.can_control(ctx.author().id, is_admin) {
            reply_ephemeral(&ctx, "Solo el Host/DJ puede cambiar la calidad de video.").await?;
            return Ok(());
        }
    }

    let target_quality: VideoQuality = choice.into();
    ctx.data()
        .guild_configs
        .update(guild_id.get(), |cfg| {
            cfg.video_quality = target_quality;
        })?;

    let current_video_id = if let Some(session_arc) = ctx.data().get_session(guild_id).await {
        let mut guard = session_arc.lock().await;
        guard.video_quality_notice = None;
        guard.current.as_ref().and_then(|t| t.video_id.clone())
    } else {
        None
    };

    let Some(vid) = current_video_id else {
        ctx.data().notify_activity(guild_id);
        ctx.say(format!(
            "🎬 Calidad de video configurada en **{}**.",
            target_quality.label()
        ))
        .await?;
        return Ok(());
    };

    ctx.defer().await?;

    match audio::resolve_direct_video_stream(ctx.data(), &vid, target_quality).await {
        Ok(resolved) => {
            let notice = target_quality.fallback_notice(resolved.height);
            if let Some(session_arc) = ctx.data().get_session(guild_id).await {
                session_arc.lock().await.video_quality_notice = notice.clone();
            }
            ctx.data().notify_activity(guild_id);

            if let Some(fallback_msg) = notice {
                ctx.say(format!(
                    "⚠️ Calidad preferida guardada en **{}**.\n{}",
                    target_quality.label(),
                    fallback_msg
                ))
                .await?;
            } else {
                let actual_suffix = resolved
                    .height
                    .map(|h| format!(" (reproduciendo en **{h}p**)"))
                    .unwrap_or_default();
                ctx.say(format!(
                    "🎬 Calidad de video cambiada a **{}**{actual_suffix}.",
                    target_quality.label()
                ))
                .await?;
            }
        }
        Err(_) => {
            let fallback_notice = format!(
                "No se encontró la fuente en {}; se reproducirá en una calidad menor.",
                target_quality.short_label()
            );
            if let Some(session_arc) = ctx.data().get_session(guild_id).await {
                session_arc.lock().await.video_quality_notice = Some(fallback_notice.clone());
            }
            ctx.data().notify_activity(guild_id);
            ctx.say(format!(
                "⚠️ Calidad preferida guardada en **{}**.\n{}",
                target_quality.label(),
                fallback_notice
            ))
            .await?;
        }
    }

    Ok(())
}

/// Busca y muestra la letra de la canción actual (o de una búsqueda opcional) vía LRCLIB.
#[poise::command(slash_command, guild_only)]
pub async fn lyrics(
    ctx: Context<'_>,
    #[description = "Opcional: título/artista si no quieres usar la canción actual"]
    consulta: Option<String>,
) -> Result<(), Error> {
    ctx.defer_ephemeral().await?;
    let guild_id = ctx.guild_id().expect("guild_only");

    let (title, artist, duration) = if let Some(q) = consulta.filter(|s| !s.trim().is_empty()) {
        (q, String::new(), None)
    } else if let Some(session_arc) = ctx.data().get_session(guild_id).await {
        let current = session_arc.lock().await.current.clone();
        match current {
            Some(t) => (t.title, t.channel, t.duration_secs.map(|d| d as f64)),
            None => {
                reply_ephemeral(&ctx, "No hay nada reproduciéndose. Pasa una consulta a `/lyrics`.").await?;
                return Ok(());
            }
        }
    } else {
        reply_ephemeral(&ctx, "No hay ninguna sala activa. Pasa una consulta a `/lyrics`.").await?;
        return Ok(());
    };

    let result = ctx.data().lyrics.fetch_lyrics(&title, &artist, duration).await;
    reply_ephemeral(&ctx, panel::format_lyrics_response(&title, &result)).await?;
    Ok(())
}

/// Vincula esta sala con un Watch Party de Playzi Desktop (o usa 'off' para desvincular).
#[poise::command(
    slash_command,
    guild_only,
    description_localized("es-ES", "Vincula la sala a un código de Watch Party de Playzi (o 'off' para desvincular)")
)]
pub async fn vincular(
    ctx: Context<'_>,
    #[description = "Código de sala Watch Party, URL ws:// / wss://, o 'off' para desvincular"]
    codigo: String,
) -> Result<(), Error> {
    ctx.defer_ephemeral().await?;
    let guild_id = ctx.guild_id().expect("guild_only");
    let trimmed = codigo.trim();

    if trimmed.eq_ignore_ascii_case("off") || trimmed.eq_ignore_ascii_case("desvincular") {
        let Some(session_arc) = ctx.data().get_session(guild_id).await else {
            reply_ephemeral(&ctx, "No hay ninguna sala activa.").await?;
            return Ok(());
        };
        let is_admin = user_is_admin(&ctx).await;
        {
            let mut guard = session_arc.lock().await;
            if !guard.can_control(ctx.author().id, is_admin) {
                reply_ephemeral(&ctx, "Solo el Host/DJ puede desvincular el Watch Party.").await?;
                return Ok(());
            }
            guard.disconnect_hub_bridge();
        }
        panel::upsert_panel(ctx.serenity_context(), ctx.data(), guild_id).await;
        ctx.data().notify_activity(guild_id);
        reply_ephemeral(&ctx, "🔌 Watch Party desvinculado de esta sala.").await?;
        return Ok(());
    }

    let author = ctx.author();
    let is_admin = user_is_admin(&ctx).await;
    let display_name = ctx
        .author_member()
        .await
        .map(|m| m.display_name().to_string())
        .unwrap_or_else(|| author.name.clone());

    if ctx.data().get_session(guild_id).await.is_none() {
        if let Some(ch_id) = rooms::find_user_voice_channel(ctx.serenity_context(), guild_id, author.id) {
            rooms::join_existing_room(ctx.serenity_context(), ctx.data(), guild_id, ch_id, author.id, is_admin).await?;
        } else {
            rooms::create_temp_room(ctx.serenity_context(), ctx.data(), guild_id, author.id, &display_name, None, false).await?;
        }
    }

    let linked_code = hub_bridge::connect_as_guest(ctx.serenity_context(), ctx.data(), guild_id, trimmed).await?;
    reply_ephemeral(
        &ctx,
        format!("🔗 Sala vinculada al Watch Party **`{linked_code}`**. La cola y reproducción se sincronizarán en vivo con Playzi Desktop."),
    )
    .await?;
    Ok(())
}

/// Abre un Watch Party desde Discord y publica la invitación dual (Desktop + Activity).
#[poise::command(
    slash_command,
    guild_only,
    description_localized("es-ES", "Abre un Watch Party y publica la tarjeta para Playzi Desktop y Discord Activity")
)]
pub async fn watchparty(
    ctx: Context<'_>,
    #[description = "Código personalizado opcional para alojar la sala en cloudflare-hub"]
    codigo: Option<String>,
) -> Result<(), Error> {
    ctx.defer_ephemeral().await?;
    let guild_id = ctx.guild_id().expect("guild_only");
    let author = ctx.author();
    let is_admin = user_is_admin(&ctx).await;
    let display_name = ctx
        .author_member()
        .await
        .map(|m| m.display_name().to_string())
        .unwrap_or_else(|| author.name.clone());

    let voice_channel_id = if let Some(sess) = ctx.data().get_session(guild_id).await {
        sess.lock().await.voice_channel_id
    } else if let Some(ch_id) = rooms::find_user_voice_channel(ctx.serenity_context(), guild_id, author.id) {
        rooms::join_existing_room(ctx.serenity_context(), ctx.data(), guild_id, ch_id, author.id, is_admin).await?;
        ch_id
    } else {
        rooms::create_temp_room(ctx.serenity_context(), ctx.data(), guild_id, author.id, &display_name, None, false).await?
    };

    let session_arc = ctx
        .data()
        .get_session(guild_id)
        .await
        .ok_or_else(|| anyhow::anyhow!("La sesión de sala no está disponible."))?;

    let existing_code = session_arc.lock().await.linked_party_code.clone();
    let party_code = if let Some(code) = existing_code {
        Some(code)
    } else if ctx.data().config.social_hub_url.is_some() {
        Some(
            hub_bridge::host_watch_party(
                ctx.serenity_context(),
                ctx.data(),
                guild_id,
                codigo.as_deref(),
            )
            .await?,
        )
    } else {
        None
    };

    let (current_track, role_label) = {
        let guard = session_arc.lock().await;
        (
            guard.current.clone(),
            guard
                .hub_bridge_role
                .map(|r| r.label())
                .unwrap_or("Solo Discord"),
        )
    };

    let mut embed = CreateEmbed::new()
        .colour(Colour::from_rgb(53, 208, 127))
        .title("🎬 Playzi Watch Party")
        .description(format!(
            "Únete al canal de voz <#{voice_channel_id}> para escuchar en vivo o sincronizar el video."
        ));

    if let Some(code) = &party_code {
        embed = embed.field(
            "💻 Con Playzi Desktop",
            format!("Abre Playzi → Watch Party → Unirse con código:\n**`{code}`** *(Rol del bot: {role_label})*"),
            false,
        );
    } else {
        embed = embed.field(
            "💻 Con Playzi Desktop",
            "Configura `SOCIAL_HUB_URL` en `.env` para sincronizar códigos de sala vía `cloudflare-hub`, o usa `/vincular <ws://...>`.",
            false,
        );
    }

    if let Some(track) = &current_track {
        let open_link = hub_bridge::build_open_deep_link(
            ctx.data().config.open_base_url.as_deref(),
            track,
        );
        embed = embed.field(
            "▶️ Sonando ahora",
            format!("[{}]({open_link}) (`{}`)", track.title, track.duration_text),
            false,
        );
    }

    let invite_result = create_activity_invite_url(
        &ctx.serenity_context().http,
        voice_channel_id,
        ctx.data().config.discord_client_id.as_deref(),
    )
    .await;

    let (message_content, activity_text) = match invite_result {
        Ok((invite_url, invite_code)) => {
            if let Some(sess) = ctx.data().get_session(guild_id).await {
                sess.lock().await.activity_invite_codes.push(invite_code);
            }
            (
                Some(format!("🎮 **Lanzar Playzi Activity en <#{voice_channel_id}>:** {invite_url}")),
                format!(
                    "Haz clic en la invitación nativa de **Playzi Activity** en este mensaje para abrir el reproductor sincronizado directamente dentro de Discord."
                ),
            )
        }
        Err(reason) => (
            None,
            format!(
                "Abre **Playzi Activity** desde el botón de Actividades del canal de voz.\n*(No se pudo generar invitación nativa: {reason})*"
            ),
        ),
    };
    embed = embed
        .field("🌐 Sin Playzi Desktop (Discord Activity)", activity_text, false)
        .footer(CreateEmbedFooter::new(
            "Usa /activity para lanzar la Activity o /vincular off para desconectar el Watch Party",
        ));

    let mut msg = CreateMessage::new().embed(embed);
    if let Some(content) = message_content {
        msg = msg.content(content);
    }

    let _ = voice_channel_id
        .send_message(&ctx.serenity_context().http, msg)
        .await;

    let reply = match party_code {
        Some(code) => format!("🎬 Tarjeta de Watch Party publicada en <#{voice_channel_id}> (código: **`{code}`**)."),
        None => format!("🎬 Tarjeta publicada en <#{voice_channel_id}> (modo Discord local; configura `SOCIAL_HUB_URL` para puente Watch Party)."),
    };
    reply_ephemeral(&ctx, reply).await?;
    Ok(())
}

/// Lanza una invitación nativa de Discord Activity en el canal de voz actual.
#[poise::command(
    slash_command,
    guild_only,
    description_localized("es-ES", "Lanza Playzi Discord Activity en tu canal de voz actual")
)]
pub async fn activity(ctx: Context<'_>) -> Result<(), Error> {
    let guild_id = ctx.guild_id().expect("guild_only");
    let author = ctx.author();
    let is_admin = user_is_admin(&ctx).await;

    let voice_channel_id = if let Some(ch_id) =
        rooms::find_user_voice_channel(ctx.serenity_context(), guild_id, author.id)
    {
        let already_in_channel = match ctx.data().get_session(guild_id).await {
            Some(sess) => sess.lock().await.voice_channel_id == ch_id,
            None => false,
        };
        if !already_in_channel {
            rooms::join_existing_room(
                ctx.serenity_context(),
                ctx.data(),
                guild_id,
                ch_id,
                author.id,
                is_admin,
            )
            .await?;
        }
        ch_id
    } else if let Some(sess) = ctx.data().get_session(guild_id).await {
        sess.lock().await.voice_channel_id
    } else {
        reply_ephemeral(
            &ctx,
            "⚠️ Únete primero a un canal de voz (o crea uno con `/sala crear`) para lanzar **Playzi Activity**.",
        )
        .await?;
        return Ok(());
    };

    match create_activity_invite_url(
        &ctx.serenity_context().http,
        voice_channel_id,
        ctx.data().config.discord_client_id.as_deref(),
    )
    .await
    {
        Ok((invite_url, invite_code)) => {
            if let Some(sess) = ctx.data().get_session(guild_id).await {
                sess.lock().await.activity_invite_codes.push(invite_code);
            }
            ctx.say(format!(
                "🎮 **Playzi Activity** lista en <#{voice_channel_id}>:\n{invite_url}"
            ))
            .await?;
        }
        Err(reason) => {
            reply_ephemeral(
                &ctx,
                format!("❌ No se pudo crear la invitación nativa de Discord Activity: {reason}"),
            )
            .await?;
        }
    }
    Ok(())
}

pub async fn create_activity_invite_url(
    http: &Http,
    voice_channel_id: ChannelId,
    client_id_raw: Option<&str>,
) -> Result<(String, String), String> {
    let raw = client_id_raw
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .ok_or_else(|| "configura `DISCORD_CLIENT_ID` en `.env`".to_string())?;
    let app_id = raw
        .parse::<u64>()
        .map(ApplicationId::new)
        .map_err(|_| format!("`DISCORD_CLIENT_ID` inválido ('{raw}')"))?;

    let invite = voice_channel_id
        .create_invite(
            http,
            CreateInvite::new()
                .max_age(3_600)
                .max_uses(0)
                .target_type(InviteTargetType::EmbeddedApplication)
                .target_application_id(app_id),
        )
        .await
        .map_err(|err| format!("permiso `CREATE_INSTANT_INVITE` o Activities requerido ({err})"))?;

    let url = format!("https://discord.gg/{}", invite.code);
    Ok((url, invite.code))
}

async fn reply_ephemeral(ctx: &Context<'_>, content: impl Into<String>) -> Result<(), Error> {
    ctx.send(poise::CreateReply::default().content(content).ephemeral(true))
        .await?;
    Ok(())
}

async fn user_is_admin(ctx: &Context<'_>) -> bool {
    ctx.author_member()
        .await
        .and_then(|m| m.permissions)
        .map(|p| p.contains(Permissions::MANAGE_CHANNELS) || p.contains(Permissions::ADMINISTRATOR))
        .unwrap_or(false)
}
