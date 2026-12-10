use std::sync::Arc;
use std::time::Duration;

use anyhow::{Context, Result, anyhow};
use serenity::all::{
    ChannelId, ChannelType, Context as SerenityContext, CreateChannel, EditMember, GuildId,
    UserId, VoiceState,
};
use tracing::{info, warn};

use crate::panel;
use crate::state::{BotState, GuildSession};

/// Creates a custom temporary voice channel, joins it with Songbird, optionally moves `owner` into it,
/// and posts the initial interactive Playzi panel in the voice channel's built-in text chat.
pub async fn create_temp_room(
    ctx: &SerenityContext,
    state: &Arc<BotState>,
    guild_id: GuildId,
    owner_id: UserId,
    owner_display_name: &str,
    custom_name: Option<&str>,
    move_owner: bool,
) -> Result<ChannelId> {
    // If the guild already has an active room, reuse it if still alive.
    if let Some(existing) = state.get_session(guild_id).await {
        let existing_channel = existing.lock().await.voice_channel_id;
        if existing_channel.to_channel(&ctx.http).await.is_ok() {
            if move_owner {
                let _ = guild_id
                    .edit_member(
                        &ctx.http,
                        owner_id,
                        EditMember::new().voice_channel(existing_channel),
                    )
                    .await;
            }
            return Ok(existing_channel);
        }
        let _ = destroy_room(ctx, state, guild_id, false).await;
    }

    let settings = state.guild_configs.get(guild_id.get());
    let channel_name = custom_name
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(|s| format!("🎵 {}", truncate_name(s, 80)))
        .unwrap_or_else(|| format!("🎵 Sala de {}", truncate_name(owner_display_name, 70)));

    // Inherit category/guild permissions instead of sending permission_overwrites,
    // which would otherwise require MANAGE_ROLES on Discord's API.
    let mut builder = CreateChannel::new(channel_name).kind(ChannelType::Voice);

    if let Some(cat_id) = settings.category_id {
        builder = builder.category(ChannelId::new(cat_id));
    }

    let created = guild_id
        .create_channel(&ctx.http, builder)
        .await
        .context("No se pudo crear el canal de voz temporal (verifica el permiso Manage Channels)")?;

    let channel_id = created.id;

    // Join voice channel with Songbird
    let manager = songbird::get(ctx)
        .await
        .ok_or_else(|| anyhow!("Songbird voice client no inicializado"))?;
    if let Err(err) = manager.join(guild_id, channel_id).await {
        let _ = channel_id.delete(&ctx.http).await;
        return Err(anyhow!("No se pudo unir al canal de voz creado: {err:?}"));
    }

    let session = GuildSession::new(channel_id, owner_id, true, settings.default_mode);
    state.insert_session(guild_id, session).await;

    if move_owner {
        if let Err(err) = guild_id
            .edit_member(
                &ctx.http,
                owner_id,
                EditMember::new().voice_channel(channel_id),
            )
            .await
        {
            warn!("Could not move user {owner_id} into temp room {channel_id}: {err}");
        }
    }

    panel::upsert_panel(ctx, state, guild_id).await;
    state.notify_activity(guild_id);
    info!("Created Playzi temp voice room {channel_id} in guild {guild_id} for user {owner_id}");
    Ok(channel_id)
}

/// Joins an existing voice channel without marking it as temporary (so it is never deleted on leave).
pub async fn join_existing_room(
    ctx: &SerenityContext,
    state: &Arc<BotState>,
    guild_id: GuildId,
    channel_id: ChannelId,
    owner_id: UserId,
    is_admin: bool,
) -> Result<ChannelId> {
    let manager = songbird::get(ctx)
        .await
        .ok_or_else(|| anyhow!("Songbird voice client no inicializado"))?;

    if let Some(existing) = state.get_session(guild_id).await {
        let (existing_channel, can_move) = {
            let guard = existing.lock().await;
            (guard.voice_channel_id, guard.can_control(owner_id, is_admin))
        };

        if existing_channel == channel_id {
            if manager.get(guild_id).is_none() {
                manager
                    .join(guild_id, channel_id)
                    .await
                    .map_err(|err| anyhow!("No se pudo reconectar al canal de voz: {err:?}"))?;
            }
            panel::upsert_panel(ctx, state, guild_id).await;
            return Ok(channel_id);
        }

        if count_human_listeners(ctx, guild_id, existing_channel) > 0 && !can_move {
            return Err(anyhow!(
                "El bot ya está activo en <#{existing_channel}>. Solo el Host/DJ o un administrador puede moverlo de canal."
            ));
        }

        destroy_room(ctx, state, guild_id, true).await?;
    }

    manager
        .join(guild_id, channel_id)
        .await
        .map_err(|err| anyhow!("No se pudo unir al canal de voz <#{channel_id}>: {err:?}"))?;

    let settings = state.guild_configs.get(guild_id.get());
    let session = GuildSession::new(channel_id, owner_id, false, settings.default_mode);
    state.insert_session(guild_id, session).await;

    panel::upsert_panel(ctx, state, guild_id).await;
    state.notify_activity(guild_id);
    info!("Joined existing voice channel {channel_id} in guild {guild_id} for user {owner_id}");
    Ok(channel_id)
}

/// Ensures the bot is connected to either an active room or a newly created temp room.
pub async fn ensure_room_for_user(
    ctx: &SerenityContext,
    state: &Arc<BotState>,
    guild_id: GuildId,
    user_id: UserId,
    user_name: &str,
) -> Result<ChannelId> {
    if let Some(session_arc) = state.get_session(guild_id).await {
        let channel_id = session_arc.lock().await.voice_channel_id;
        let manager = songbird::get(ctx)
            .await
            .ok_or_else(|| anyhow!("Songbird voice client no inicializado"))?;
        if manager.get(guild_id).is_none() {
            manager
                .join(guild_id, channel_id)
                .await
                .map_err(|e| anyhow!("No se pudo reconectar al canal de voz: {e:?}"))?;
        }
        return Ok(channel_id);
    }

    let user_in_voice = find_user_voice_channel(ctx, guild_id, user_id).is_some();
    create_temp_room(ctx, state, guild_id, user_id, user_name, None, user_in_voice).await
}

/// Disconnects Songbird, cancels tasks, removes session, and optionally deletes the temp voice channel.
pub async fn destroy_room(
    ctx: &SerenityContext,
    state: &Arc<BotState>,
    guild_id: GuildId,
    delete_channel: bool,
) -> Result<()> {
    let removed = state.remove_session(guild_id).await;

    if let Some(manager) = songbird::get(ctx).await {
        let _ = manager.remove(guild_id).await;
    }

    if let Some(session_arc) = removed {
        let mut guard = session_arc.lock().await;
        guard.cancel_background_tasks();
        if let Some(handle) = guard.current_handle.take() {
            let _ = handle.stop();
        }
        let voice_channel_id = guard.voice_channel_id;
        let is_temp = guard.is_temp_channel;
        let invite_codes: Vec<String> = guard.activity_invite_codes.drain(..).collect();
        drop(guard);

        for code in invite_codes {
            if let Err(err) = ctx
                .http
                .delete_invite(&code, Some("Playzi bot left voice channel"))
                .await
            {
                warn!("Could not revoke Activity invite {code}: {err}");
            }
        }

        if delete_channel && is_temp {
            if let Err(err) = voice_channel_id.delete(&ctx.http).await {
                warn!("Could not delete temp voice channel {voice_channel_id}: {err}");
            } else {
                info!("Deleted empty Playzi temp voice room {voice_channel_id} in guild {guild_id}");
            }
        }
    }

    state.notify_activity(guild_id);
    Ok(())
}

/// Handles Discord `VoiceStateUpdate` events for Join-to-Create lobbies and empty-room auto-cleanup.
pub async fn handle_voice_state_update(
    ctx: &SerenityContext,
    state: &Arc<BotState>,
    old: Option<&VoiceState>,
    new: &VoiceState,
) {
    let Some(guild_id) = new.guild_id else {
        return;
    };

    // Ignore bots for Join-to-Create triggers
    let is_bot_user = new
        .member
        .as_ref()
        .map(|m| m.user.bot)
        .unwrap_or(false);

    // 1) Join-to-Create Lobby trigger
    if !is_bot_user {
        let settings = state.guild_configs.get(guild_id.get());
        if let (Some(lobby_id), Some(joined_ch)) = (settings.lobby_channel_id, new.channel_id) {
            if joined_ch.get() == lobby_id {
                let display_name = new
                    .member
                    .as_ref()
                    .map(|m| m.display_name().to_string())
                    .unwrap_or_else(|| "Playzi".to_string());
                if let Err(err) = create_temp_room(
                    ctx,
                    state,
                    guild_id,
                    new.user_id,
                    &display_name,
                    None,
                    true,
                )
                .await
                {
                    warn!("Join-to-Create failed in guild {guild_id}: {err:#}");
                }
                return;
            }
        }
    }

    // 2) Active room listener tracking & empty-room auto-cleanup
    let Some(session_arc) = state.get_session(guild_id).await else {
        return;
    };

    let room_channel_id = session_arc.lock().await.voice_channel_id;
    let touched_room = old.and_then(|v| v.channel_id) == Some(room_channel_id)
        || new.channel_id == Some(room_channel_id);
    if !touched_room {
        return;
    }

    let human_count = count_human_listeners(ctx, guild_id, room_channel_id);
    if human_count > 0 {
        let mut guard = session_arc.lock().await;
        if let Some(task) = guard.cleanup_task.take() {
            task.abort();
        }
        return;
    }

    let grace_secs = state.guild_configs.get(guild_id.get()).empty_grace_secs.max(3);
    let mut guard = session_arc.lock().await;
    if guard.cleanup_task.is_some() {
        return;
    }

    let ctx_clone = ctx.clone();
    let state_clone = state.clone();
    guard.cleanup_task = Some(tokio::spawn(async move {
        tokio::time::sleep(Duration::from_secs(grace_secs)).await;
        let still_empty = count_human_listeners(&ctx_clone, guild_id, room_channel_id) == 0;
        if still_empty {
            let _ = destroy_room(&ctx_clone, &state_clone, guild_id, true).await;
        }
    }));
}

pub fn find_user_voice_channel(
    ctx: &SerenityContext,
    guild_id: GuildId,
    user_id: UserId,
) -> Option<ChannelId> {
    let guild = ctx.cache.guild(guild_id)?;
    guild.voice_states.get(&user_id).and_then(|vs| vs.channel_id)
}

pub fn count_human_listeners(
    ctx: &SerenityContext,
    guild_id: GuildId,
    channel_id: ChannelId,
) -> usize {
    let Some(guild) = ctx.cache.guild(guild_id) else {
        return 0;
    };
    let bot_id = ctx.cache.current_user().id;
    guild
        .voice_states
        .iter()
        .filter(|(uid, vs)| {
            if **uid == bot_id || vs.channel_id != Some(channel_id) {
                return false;
            }
            guild
                .members
                .get(uid)
                .map(|m| !m.user.bot)
                .unwrap_or(true)
        })
        .count()
}

fn truncate_name(raw: &str, max_chars: usize) -> String {
    let cleaned: String = raw
        .chars()
        .filter(|c| !c.is_control())
        .take(max_chars)
        .collect();
    let trimmed = cleaned.trim();
    if trimmed.is_empty() {
        "Playzi".to_string()
    } else {
        trimmed.to_string()
    }
}
