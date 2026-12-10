use std::sync::Arc;

use serenity::all::{
    ButtonStyle, Colour, ComponentInteraction, Context as SerenityContext, CreateActionRow,
    CreateButton, CreateEmbed, CreateEmbedFooter, CreateInteractionResponse,
    CreateInteractionResponseMessage, CreateMessage, EditMessage, GuildId, Permissions,
};
use tracing::warn;

use crate::audio;
use crate::rooms;
use crate::state::{BotState, HubOutboundEvent, RoomControlMode, vote_skip_threshold};

pub const BTN_PAUSE: &str = "playzi:pause";
pub const BTN_SKIP: &str = "playzi:skip";
pub const BTN_REPEAT: &str = "playzi:repeat";
pub const BTN_SHUFFLE: &str = "playzi:shuffle";
pub const BTN_QUEUE: &str = "playzi:queue";
pub const BTN_LYRICS: &str = "playzi:lyrics";
pub const BTN_STOP: &str = "playzi:stop";

/// Creates or edits the interactive Now Playing panel in the active voice channel's text chat.
pub async fn upsert_panel(ctx: &SerenityContext, state: &Arc<BotState>, guild_id: GuildId) {
    let Some(session_arc) = state.get_session(guild_id).await else {
        return;
    };

    let (voice_channel_id, existing_msg_id, embed, components) = {
        let guard = session_arc.lock().await;
        let (embed, components) = build_panel_payload(&guard);
        (
            guard.voice_channel_id,
            guard.panel_message_id,
            embed,
            components,
        )
    };

    if let Some(msg_id) = existing_msg_id {
        let edit = EditMessage::new()
            .embed(embed.clone())
            .components(components.clone());
        if voice_channel_id.edit_message(&ctx.http, msg_id, edit).await.is_ok() {
            return;
        }
    }

    let create = CreateMessage::new().embed(embed).components(components);
    match voice_channel_id.send_message(&ctx.http, create).await {
        Ok(msg) => {
            session_arc.lock().await.panel_message_id = Some(msg.id);
        }
        Err(err) => {
            warn!("Could not send Playzi panel to voice channel {voice_channel_id}: {err}");
        }
    }
}

fn build_panel_payload(
    session: &crate::state::GuildSession,
) -> (CreateEmbed, Vec<CreateActionRow>) {
    let accent = Colour::from_rgb(255, 68, 92);

    let party_footer = session
        .linked_party_code
        .as_deref()
        .map(|code| {
            let role = session
                .hub_bridge_role
                .map(|r| format!(" ({})", r.label()))
                .unwrap_or_default();
            format!(" • 🔗 Watch Party: {code}{role}")
        })
        .unwrap_or_default();

    let embed = if let Some(track) = &session.current {
        let status = if session.paused {
            "⏸️ En pausa"
        } else {
            "▶️ Reproduciendo"
        };
        let elapsed = playzi_core::youtube::format_duration(Some(
            session.current_position_secs().max(0.0).round() as u64,
        ));
        let mut e = CreateEmbed::new()
            .colour(accent)
            .title(format!("{status} — {}", track.title))
            .url(&track.url)
            .field("Canal", &track.channel, true)
            .field(
                "Duración",
                format!("{elapsed} / {}", track.duration_text),
                true,
            )
            .field("Pedido por", &track.requested_by_name, true)
            .field("En cola", format!("{} pistas", session.queue.len()), true)
            .field("Repetición", session.repeat_mode.label(), true)
            .field("Modo sala", session.control_mode.label(), true)
            .footer(CreateEmbedFooter::new(format!(
                "Usa /play <búsqueda o URL> en este chat para agregar más contenido{party_footer}"
            )));
        if let Some(thumb) = &track.thumbnail {
            if !thumb.trim().is_empty() {
                e = e.thumbnail(thumb);
            }
        }
        e
    } else {
        let idle_footer = if session.is_temp_channel {
            "La sala se cerrará automáticamente cuando todos salgan del canal de voz"
        } else {
            "El bot se desconectará automáticamente cuando todos salgan del canal de voz"
        };
        CreateEmbed::new()
            .colour(accent)
            .title("🎵 Sala Playzi lista")
            .description(
                "Usa `/play <búsqueda o URL de YouTube>` en el chat de este canal de voz para comenzar a reproducir.",
            )
            .field("Modo sala", session.control_mode.label(), true)
            .field("Repetición", session.repeat_mode.label(), true)
            .footer(CreateEmbedFooter::new(format!("{idle_footer}{party_footer}")))
    };

    let has_track = session.current.is_some();
    let pause_label = if session.paused {
        "Reanudar"
    } else {
        "Pausa"
    };

    let row1 = CreateActionRow::Buttons(vec![
        CreateButton::new(BTN_PAUSE)
            .label(pause_label)
            .emoji('⏯')
            .style(ButtonStyle::Primary)
            .disabled(!has_track),
        CreateButton::new(BTN_SKIP)
            .label("Saltar")
            .emoji('⏭')
            .style(ButtonStyle::Secondary)
            .disabled(!has_track),
        CreateButton::new(BTN_REPEAT)
            .label(session.repeat_mode.label())
            .emoji('🔁')
            .style(ButtonStyle::Secondary),
        CreateButton::new(BTN_SHUFFLE)
            .label("Mezclar")
            .emoji('🔀')
            .style(ButtonStyle::Secondary)
            .disabled(session.queue.len() < 2),
        CreateButton::new(BTN_STOP)
            .label("Detener")
            .emoji('⏹')
            .style(ButtonStyle::Danger)
            .disabled(!has_track && session.queue.is_empty()),
    ]);

    let row2 = CreateActionRow::Buttons(vec![
        CreateButton::new(BTN_QUEUE)
            .label(format!("Cola ({})", session.queue.len()))
            .emoji('📜')
            .style(ButtonStyle::Secondary),
        CreateButton::new(BTN_LYRICS)
            .label("Letra")
            .emoji('🎤')
            .style(ButtonStyle::Secondary)
            .disabled(!has_track),
    ]);

    (embed, vec![row1, row2])
}

/// Handles button clicks from the interactive Now Playing panel.
pub async fn handle_component_interaction(
    ctx: &SerenityContext,
    state: &Arc<BotState>,
    interaction: &ComponentInteraction,
) {
    let custom_id = interaction.data.custom_id.as_str();
    if !custom_id.starts_with("playzi:") {
        return;
    }

    let Some(guild_id) = interaction.guild_id else {
        return;
    };

    let Some(session_arc) = state.get_session(guild_id).await else {
        respond_ephemeral(ctx, interaction, "No hay ninguna sala activa de Playzi.").await;
        return;
    };

    let user_id = interaction.user.id;
    let is_admin = interaction
        .member
        .as_ref()
        .and_then(|m| m.permissions)
        .map(|p| p.contains(Permissions::MANAGE_CHANNELS) || p.contains(Permissions::ADMINISTRATOR))
        .unwrap_or(false);

    match custom_id {
        BTN_QUEUE => {
            let text = {
                let guard = session_arc.lock().await;
                format_queue_summary(&guard)
            };
            respond_ephemeral(ctx, interaction, &text).await;
        }
        BTN_LYRICS => {
            let current = session_arc.lock().await.current.clone();
            let Some(track) = current else {
                respond_ephemeral(ctx, interaction, "No hay nada reproduciéndose.").await;
                return;
            };
            let _ = interaction.defer_ephemeral(&ctx.http).await;
            let result = state
                .lyrics
                .fetch_lyrics(
                    &track.title,
                    &track.channel,
                    track.duration_secs.map(|d| d as f64),
                )
                .await;
            let body = format_lyrics_response(&track.title, &result);
            let _ = interaction
                .edit_response(
                    &ctx.http,
                    serenity::all::EditInteractionResponse::new().content(body),
                )
                .await;
        }
        BTN_PAUSE => {
            let allowed = session_arc.lock().await.can_control(user_id, is_admin);
            if !allowed {
                respond_ephemeral(ctx, interaction, "Solo el Host/DJ puede pausar en esta sala.").await;
                return;
            }
            match audio::toggle_pause(ctx, state, guild_id).await {
                Ok(paused) => {
                    let msg = if paused {
                        "⏸️ Reproducción en pausa."
                    } else {
                        "▶️ Reproducción reanudada."
                    };
                    respond_ephemeral(ctx, interaction, msg).await;
                }
                Err(err) => respond_ephemeral(ctx, interaction, &format!("Error: {err}")).await,
            }
        }
        BTN_SKIP => {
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
                    let listeners = rooms::count_human_listeners(ctx, guild_id, room_channel_id);
                    let needed = vote_skip_threshold(listeners);
                    let votes = {
                        let mut guard = session_arc.lock().await;
                        guard.vote_skip_users.insert(user_id);
                        guard.vote_skip_users.len()
                    };
                    if votes < needed {
                        respond_ephemeral(
                            ctx,
                            interaction,
                            &format!("🗳️ Voto para saltar registrado ({votes}/{needed})."),
                        )
                        .await;
                        return;
                    }
                } else {
                    respond_ephemeral(ctx, interaction, "Solo el Host/DJ puede saltar en esta sala.").await;
                    return;
                }
            }

            let _ = interaction.defer_ephemeral(&ctx.http).await;
            let reply = match audio::advance_queue(ctx, state, guild_id, false).await {
                Ok(Some(next)) => format!("⏭️ Saltado. Ahora suena: **{}**", next.title),
                Ok(None) => "⏭️ Saltado. La cola quedó vacía.".to_string(),
                Err(err) => format!("Error al saltar: {err}"),
            };
            let _ = interaction
                .edit_response(
                    &ctx.http,
                    serenity::all::EditInteractionResponse::new().content(reply),
                )
                .await;
        }
        BTN_REPEAT => {
            let allowed = session_arc.lock().await.can_control(user_id, is_admin);
            if !allowed {
                respond_ephemeral(ctx, interaction, "Solo el Host/DJ puede cambiar la repetición.").await;
                return;
            }
            let next_mode = {
                let mut guard = session_arc.lock().await;
                guard.repeat_mode = guard.repeat_mode.next();
                guard.notify_hub(HubOutboundEvent::SyncState);
                guard.repeat_mode
            };
            upsert_panel(ctx, state, guild_id).await;
            state.notify_activity(guild_id);
            respond_ephemeral(
                ctx,
                interaction,
                &format!("🔁 Modo de repetición: **{}**", next_mode.label()),
            )
            .await;
        }
        BTN_SHUFFLE => {
            let allowed = session_arc.lock().await.can_control(user_id, is_admin);
            if !allowed {
                respond_ephemeral(ctx, interaction, "Solo el Host/DJ puede mezclar la cola.").await;
                return;
            }
            {
                let mut guard = session_arc.lock().await;
                guard.shuffle_queue();
                guard.notify_hub(HubOutboundEvent::SyncState);
            }
            upsert_panel(ctx, state, guild_id).await;
            state.notify_activity(guild_id);
            respond_ephemeral(ctx, interaction, "🔀 Cola mezclada.").await;
        }
        BTN_STOP => {
            let allowed = session_arc.lock().await.can_control(user_id, is_admin);
            if !allowed {
                respond_ephemeral(ctx, interaction, "Solo el Host/DJ puede detener la reproducción.").await;
                return;
            }
            let _ = audio::stop_playback(ctx, state, guild_id).await;
            respond_ephemeral(ctx, interaction, "⏹️ Reproducción detenida y cola limpiada.").await;
        }
        _ => {}
    }
}

pub fn format_queue_summary(session: &crate::state::GuildSession) -> String {
    let mut lines = Vec::new();
    if let Some(cur) = &session.current {
        lines.push(format!(
            "**Sonando ahora:** {} (`{}`) — pedido por {}",
            cur.title, cur.duration_text, cur.requested_by_name
        ));
    } else {
        lines.push("**Sonando ahora:** Nada".to_string());
    }

    if session.queue.is_empty() {
        lines.push("\nLa cola está vacía.".to_string());
    } else {
        lines.push(format!("\n**Siguientes ({}):**", session.queue.len()));
        for (idx, item) in session.queue.iter().take(15).enumerate() {
            lines.push(format!(
                "{}. **{}** (`{}`) — {}",
                idx + 1,
                item.title,
                item.duration_text,
                item.requested_by_name
            ));
        }
        if session.queue.len() > 15 {
            lines.push(format!("... y {} pistas más.", session.queue.len() - 15));
        }
    }

    lines.join("\n")
}

pub fn format_lyrics_response(
    fallback_title: &str,
    result: &playzi_core::lyrics::LyricsResult,
) -> String {
    if !result.found {
        return format!("🎤 No se encontraron letras para **{fallback_title}**.");
    }

    let header = if !result.artist_name.is_empty() && !result.track_name.is_empty() {
        format!("🎤 **{} — {}**\n\n", result.artist_name, result.track_name)
    } else {
        format!("🎤 **{fallback_title}**\n\n")
    };

    let raw_text = if let Some(plain) = &result.plain_lyrics {
        plain.clone()
    } else {
        result
            .lines
            .iter()
            .map(|l| l.text.as_str())
            .collect::<Vec<_>>()
            .join("\n")
    };

    let max_body = 1850usize.saturating_sub(header.len());
    let truncated: String = raw_text.chars().take(max_body).collect();
    if raw_text.chars().count() > max_body {
        format!("{header}{truncated}\n… *(letra recortada por límite de Discord)*")
    } else {
        format!("{header}{truncated}")
    }
}

async fn respond_ephemeral(
    ctx: &SerenityContext,
    interaction: &ComponentInteraction,
    content: &str,
) {
    let msg = CreateInteractionResponseMessage::new()
        .content(content)
        .ephemeral(true);
    let _ = interaction
        .create_response(&ctx.http, CreateInteractionResponse::Message(msg))
        .await;
}
