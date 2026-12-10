use std::collections::{HashMap, VecDeque};
use std::sync::Arc;
use std::time::Duration;

use anyhow::{Context, Result, anyhow};
use chrono::Utc;
use futures_util::{SinkExt, StreamExt};
use playzi_core::party::{
    AddQueueItemInput, PartyParticipant, PartyPlaybackState, PartyQueueItem, PartyUserRef,
    QueuePolicy, WireRoomState,
};
use playzi_core::social::build_relay_ws_url;
use rand::Rng;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use serenity::all::{Context as SerenityContext, GuildId, UserId};
use tokio::sync::mpsc;
use tokio_tungstenite::tungstenite::Message as WsMessage;
use tokio_tungstenite::tungstenite::client::IntoClientRequest;
use tokio_tungstenite::tungstenite::http::HeaderValue;
use tracing::{info, warn};
use url::Url;

use crate::audio;
use crate::panel;
use crate::state::{BotState, GuildSession, HubBridgeRole, HubOutboundEvent, QueuedTrack, RepeatMode};

const ROOM_CODE_ALPHABET: &[u8] = b"ABCDEFGHJKLMNPQRSTUVWXYZ23456789";

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(tag = "type", rename_all = "snake_case")]
pub enum BridgeClientMessage {
    Hello {
        room_code: String,
        user: PartyUserRef,
    },
    AddQueue {
        item: AddQueueItemInput,
        play_next: bool,
    },
    RemoveQueue {
        index: usize,
    },
    PlaybackControl {
        is_playing: Option<bool>,
        position_secs: Option<f64>,
    },
    Ping {
        sent_at_ms: i64,
    },
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(tag = "type", rename_all = "snake_case")]
pub enum BridgeServerMessage {
    Welcome {
        room_code: String,
        self_user_id: String,
        state: WireRoomState,
    },
    StateSync {
        state: WireRoomState,
    },
    ActionResult {
        ok: bool,
        action: String,
        message: String,
    },
    Pong {
        sent_at_ms: i64,
        server_time_ms: i64,
    },
    RoomClosed {
        reason: String,
    },
}

pub fn generate_room_code() -> String {
    let mut rng = rand::thread_rng();
    (0..6)
        .map(|_| {
            let idx = rng.gen_range(0..ROOM_CODE_ALPHABET.len());
            ROOM_CODE_ALPHABET[idx] as char
        })
        .collect()
}

fn generate_host_secret() -> String {
    let mut rng = rand::thread_rng();
    (0..32)
        .map(|_| {
            let idx = rng.gen_range(0..ROOM_CODE_ALPHABET.len());
            ROOM_CODE_ALPHABET[idx] as char
        })
        .collect()
}

pub fn normalize_room_code(raw: &str) -> Result<String> {
    let cleaned: String = raw
        .trim()
        .to_ascii_uppercase()
        .chars()
        .filter(|c| c.is_ascii_alphanumeric() || *c == '-' || *c == '_')
        .collect();
    if cleaned.len() < 3 || cleaned.len() > 24 {
        return Err(anyhow!(
            "Código de sala inválido (debe tener entre 3 y 24 caracteres alfanuméricos)."
        ));
    }
    Ok(cleaned)
}

/// Builds a Playzi Desktop deep-link card URL via `vercel-hub/api/open.js` (or YouTube fallback).
pub fn build_open_deep_link(open_base_url: Option<&str>, track: &QueuedTrack) -> String {
    if let (Some(base), Some(video_id)) = (open_base_url, track.video_id.as_deref()) {
        let trimmed = base.trim_end_matches('/');
        if !trimmed.is_empty() {
            return format!("{trimmed}/api/open?v={video_id}&mode=audio");
        }
    }
    track.url.clone()
}

pub fn track_to_add_input(track: &QueuedTrack) -> AddQueueItemInput {
    AddQueueItemInput {
        url: track.url.clone(),
        title: track.title.clone(),
        thumbnail: track.thumbnail.clone().unwrap_or_default(),
        channel: track.channel.clone(),
        duration_text: track.duration_text.clone(),
        source_context: "discord-bot".to_string(),
    }
}

pub fn party_item_to_queued_track(item: &PartyQueueItem, fallback_user: UserId) -> QueuedTrack {
    let video_id = playzi_core::youtube::extract_video_id(&item.url);
    let duration_secs = playzi_core::youtube::parse_duration_text(&item.duration_text);
    let duration_text = if item.duration_text.trim().is_empty() {
        "—".to_string()
    } else {
        item.duration_text.clone()
    };
    let requester_name = if item.added_by.display_name.trim().is_empty() {
        "Playzi Desktop".to_string()
    } else {
        item.added_by.display_name.clone()
    };
    QueuedTrack {
        video_id,
        url: item.url.clone(),
        title: if item.title.trim().is_empty() {
            item.url.clone()
        } else {
            item.title.clone()
        },
        channel: item.channel.clone(),
        duration_secs,
        duration_text,
        thumbnail: (!item.thumbnail.trim().is_empty()).then(|| item.thumbnail.clone()),
        requested_by: fallback_user,
        requested_by_name: requester_name,
    }
}

fn build_wire_state_from_session(
    session: &GuildSession,
    room_code: &str,
    host_user_id: &str,
    participants: &[PartyParticipant],
    version: u64,
) -> WireRoomState {
    let mut queue = Vec::new();
    let mut current_index = None;

    if let Some(cur) = &session.current {
        current_index = Some(0);
        queue.push(queued_to_party_item(cur, 0));
    }
    for (idx, item) in session.queue.iter().enumerate() {
        queue.push(queued_to_party_item(item, idx + 1));
    }

    let repeat = match session.repeat_mode {
        RepeatMode::Off => "none",
        RepeatMode::Track => "one",
        RepeatMode::Queue => "all",
    }
    .to_string();

    WireRoomState {
        room_code: room_code.to_string(),
        host_user_id: host_user_id.to_string(),
        host_name: "Playzi Discord Bot".to_string(),
        queue_policy: QueuePolicy::All,
        allowed_queue_user_ids: Vec::new(),
        participants: participants.to_vec(),
        queue,
        playback: PartyPlaybackState {
            current_index,
            is_playing: session.current.is_some() && !session.paused,
            position_secs: session.current_position_secs(),
            updated_at_ms: Utc::now().timestamp_millis(),
            updated_by: host_user_id.to_string(),
            playback_rate: 1.0,
            repeat,
            shuffle: false,
            version,
        },
    }
}

fn queued_to_party_item(track: &QueuedTrack, idx: usize) -> PartyQueueItem {
    PartyQueueItem {
        id: track
            .video_id
            .clone()
            .unwrap_or_else(|| format!("discord-{idx}")),
        url: track.url.clone(),
        title: track.title.clone(),
        thumbnail: track.thumbnail.clone().unwrap_or_default(),
        channel: track.channel.clone(),
        duration_text: track.duration_text.clone(),
        source_context: "discord-bot".to_string(),
        added_by: PartyUserRef {
            user_id: format!("discord-{}", track.requested_by.get()),
            display_name: track.requested_by_name.clone(),
            google_account_name: String::new(),
        },
        added_at: Utc::now().to_rfc3339(),
    }
}

/// Links the guild's active Discord voice session as a **Guest** to an existing Playzi Watch Party room.
pub async fn connect_as_guest(
    ctx: &SerenityContext,
    state: &Arc<BotState>,
    guild_id: GuildId,
    code_or_ws_url: &str,
) -> Result<String> {
    let trimmed = code_or_ws_url.trim();
    let (ws_url, room_code) = if trimmed.starts_with("ws://") || trimmed.starts_with("wss://") {
        let parsed = Url::parse(trimmed).context("URL WebSocket inválida")?;
        let code = parsed
            .query_pairs()
            .find(|(k, _)| k == "room")
            .map(|(_, v)| v.to_ascii_uppercase())
            .unwrap_or_else(|| "PARTY".to_string());
        (trimmed.to_string(), code)
    } else {
        let code = normalize_room_code(trimmed)?;
        let hub_url = state
            .config
            .social_hub_url
            .as_deref()
            .ok_or_else(|| {
                anyhow!(
                    "SOCIAL_HUB_URL no está configurado en .env. Configura la URL de tu cloudflare-hub o pasa una URL ws:// / wss:// completa."
                )
            })?;
        let url = build_relay_ws_url(hub_url, &code, None)
            .ok_or_else(|| anyhow!("No se pudo construir la URL WebSocket desde SOCIAL_HUB_URL='{hub_url}'."))?;
        (url, code)
    };

    let (ws_stream, _) = tokio_tungstenite::connect_async(&ws_url)
        .await
        .with_context(|| format!("No se pudo conectar al Watch Party en '{ws_url}'"))?;

    let session_arc = state
        .get_session(guild_id)
        .await
        .ok_or_else(|| anyhow!("No hay una sala de voz activa en este servidor."))?;

    let (tx, mut rx) = mpsc::unbounded_channel::<HubOutboundEvent>();
    let ctx_clone = ctx.clone();
    let state_clone = state.clone();
    let code_clone = room_code.clone();

    let handle = tokio::spawn(async move {
        let (mut write, mut read) = ws_stream.split();
        let hello = BridgeClientMessage::Hello {
            room_code: code_clone.clone(),
            user: PartyUserRef {
                user_id: format!("discord-bot-{}", guild_id.get()),
                display_name: "Playzi Discord Bot".to_string(),
                google_account_name: String::new(),
            },
        };
        if let Ok(text) = serde_json::to_string(&hello) {
            let _ = write.send(WsMessage::Text(text.into())).await;
        }

        let mut ping_interval = tokio::time::interval(Duration::from_secs(25));
        ping_interval.tick().await;

        loop {
            tokio::select! {
                _ = ping_interval.tick() => {
                    let ping = BridgeClientMessage::Ping { sent_at_ms: Utc::now().timestamp_millis() };
                    if let Ok(text) = serde_json::to_string(&ping) {
                        if write.send(WsMessage::Text(text.into())).await.is_err() {
                            break;
                        }
                    }
                }
                outbound = rx.recv() => {
                    let Some(ev) = outbound else { break; };
                    match ev {
                        HubOutboundEvent::Disconnect => {
                            let _ = write.close().await;
                            break;
                        }
                        HubOutboundEvent::AddTrack(track) => {
                            let msg = BridgeClientMessage::AddQueue {
                                item: track_to_add_input(&track),
                                play_next: false,
                            };
                            if let Ok(text) = serde_json::to_string(&msg) {
                                let _ = write.send(WsMessage::Text(text.into())).await;
                            }
                        }
                        HubOutboundEvent::PlaybackControl { is_playing, position_secs } => {
                            let msg = BridgeClientMessage::PlaybackControl { is_playing, position_secs };
                            if let Ok(text) = serde_json::to_string(&msg) {
                                let _ = write.send(WsMessage::Text(text.into())).await;
                            }
                        }
                        HubOutboundEvent::SyncState => {}
                    }
                }
                incoming = read.next() => {
                    let Some(frame) = incoming else { break; };
                    let Ok(msg) = frame else { break; };
                    match msg {
                        WsMessage::Text(text) => {
                            if let Ok(server_msg) = serde_json::from_str::<BridgeServerMessage>(&text) {
                                match server_msg {
                                    BridgeServerMessage::Welcome { state: wire, .. }
                                    | BridgeServerMessage::StateSync { state: wire } => {
                                        apply_remote_wire_state(&ctx_clone, &state_clone, guild_id, wire).await;
                                    }
                                    BridgeServerMessage::RoomClosed { reason } => {
                                        info!("Watch Party {code_clone} closed in guild {guild_id}: {reason}");
                                        break;
                                    }
                                    BridgeServerMessage::ActionResult { .. }
                                    | BridgeServerMessage::Pong { .. } => {}
                                }
                            }
                        }
                        WsMessage::Close(_) => break,
                        _ => {}
                    }
                }
            }
        }

        if let Some(sess) = state_clone.get_session(guild_id).await {
            let mut guard = sess.lock().await;
            if guard.linked_party_code.as_deref() == Some(code_clone.as_str()) {
                guard.linked_party_code = None;
                guard.hub_bridge_role = None;
                guard.hub_outbound_tx = None;
                guard.hub_bridge_task = None;
            }
        }
        panel::upsert_panel(&ctx_clone, &state_clone, guild_id).await;
        state_clone.notify_activity(guild_id);
    });

    {
        let mut guard = session_arc.lock().await;
        guard.disconnect_hub_bridge();
        guard.linked_party_code = Some(room_code.clone());
        guard.hub_bridge_role = Some(HubBridgeRole::Guest);
        guard.hub_outbound_tx = Some(tx);
        guard.hub_bridge_task = Some(handle);
    }

    panel::upsert_panel(ctx, state, guild_id).await;
    state.notify_activity(guild_id);
    info!("Linked guild {guild_id} to Watch Party room {room_code} as Guest");
    Ok(room_code)
}

/// Hosts a Playzi Watch Party room on `cloudflare-hub` backed by the Discord guild's voice session,
/// allowing Playzi Desktop users to join with the generated room code and stay synced.
pub async fn host_watch_party(
    ctx: &SerenityContext,
    state: &Arc<BotState>,
    guild_id: GuildId,
    requested_code: Option<&str>,
) -> Result<String> {
    let hub_url = state
        .config
        .social_hub_url
        .as_deref()
        .ok_or_else(|| {
            anyhow!(
                "SOCIAL_HUB_URL no está configurado en .env. Configura la URL de tu cloudflare-hub para alojar un Watch Party."
            )
        })?;

    let room_code = match requested_code.map(str::trim).filter(|s| !s.is_empty()) {
        Some(raw) => normalize_room_code(raw)?,
        None => generate_room_code(),
    };
    let host_secret = generate_host_secret();

    let ws_url = build_relay_ws_url(hub_url, &room_code, Some("host"))
        .ok_or_else(|| anyhow!("No se pudo construir la URL WebSocket desde SOCIAL_HUB_URL='{hub_url}'."))?;
    let mut ws_req = ws_url
        .as_str()
        .into_client_request()
        .context("Error al preparar handshake WebSocket del Host")?;
    ws_req.headers_mut().insert(
        "X-Playzi-Host-Secret",
        HeaderValue::from_str(&host_secret).context("Host secret header inválido")?,
    );

    let (ws_stream, _) = tokio_tungstenite::connect_async(ws_req)
        .await
        .with_context(|| format!("No se pudo abrir sala Watch Party en '{ws_url}'"))?;

    let session_arc = state
        .get_session(guild_id)
        .await
        .ok_or_else(|| anyhow!("No hay una sala de voz activa en este servidor."))?;

    let (tx, mut rx) = mpsc::unbounded_channel::<HubOutboundEvent>();
    let ctx_clone = ctx.clone();
    let state_clone = state.clone();
    let code_clone = room_code.clone();
    let host_user_id = format!("discord-bot-{}", guild_id.get());

    let handle = tokio::spawn(async move {
        let (mut write, mut read) = ws_stream.split();
        let mut guests: HashMap<String, PartyParticipant> = HashMap::new();
        let mut version: u64 = 1;

        let mut ping_interval = tokio::time::interval(Duration::from_secs(25));
        ping_interval.tick().await;

        let build_participants = |guests: &HashMap<String, PartyParticipant>, host_uid: &str| {
            let mut list = vec![PartyParticipant {
                user_id: host_uid.to_string(),
                display_name: "Playzi Discord Bot".to_string(),
                google_account_name: String::new(),
                is_host: true,
                can_queue: true,
                can_seek: true,
                can_play_pause: true,
                can_remove_queue: true,
                joined_at: Utc::now().to_rfc3339(),
            }];
            list.extend(guests.values().cloned());
            list
        };

        loop {
            tokio::select! {
                _ = ping_interval.tick() => {
                    let ping = json!({ "relayPing": Utc::now().timestamp_millis() }).to_string();
                    if write.send(WsMessage::Text(ping.into())).await.is_err() {
                        break;
                    }
                }
                outbound = rx.recv() => {
                    let Some(ev) = outbound else { break; };
                    match ev {
                        HubOutboundEvent::Disconnect => {
                            let _ = write.close().await;
                            break;
                        }
                        HubOutboundEvent::SyncState
                        | HubOutboundEvent::AddTrack(_)
                        | HubOutboundEvent::PlaybackControl { .. } => {
                            let Some(sess) = state_clone.get_session(guild_id).await else { break; };
                            version += 1;
                            let wire = {
                                let guard = sess.lock().await;
                                let participants = build_participants(&guests, &host_user_id);
                                build_wire_state_from_session(&guard, &code_clone, &host_user_id, &participants, version)
                            };
                            if let Ok(payload) = serde_json::to_string(&BridgeServerMessage::StateSync { state: wire }) {
                                let env = json!({ "relayTo": "all", "payload": payload }).to_string();
                                if write.send(WsMessage::Text(env.into())).await.is_err() {
                                    break;
                                }
                            }
                        }
                    }
                }
                incoming = read.next() => {
                    let Some(frame) = incoming else { break; };
                    let Ok(msg) = frame else { break; };
                    match msg {
                        WsMessage::Text(text) => {
                            let Ok(val) = serde_json::from_str::<Value>(&text) else { continue; };
                            if let Some(conn_id) = val.get("relayClose").and_then(Value::as_str) {
                                if guests.remove(conn_id).is_some() {
                                    if let Some(sess) = state_clone.get_session(guild_id).await {
                                        version += 1;
                                        let wire = {
                                            let guard = sess.lock().await;
                                            let participants = build_participants(&guests, &host_user_id);
                                            build_wire_state_from_session(&guard, &code_clone, &host_user_id, &participants, version)
                                        };
                                        if let Ok(payload) = serde_json::to_string(&BridgeServerMessage::StateSync { state: wire }) {
                                            let env = json!({ "relayTo": "all", "payload": payload }).to_string();
                                            let _ = write.send(WsMessage::Text(env.into())).await;
                                        }
                                    }
                                }
                                continue;
                            }
                            if let (Some(conn_id), Some(raw_payload)) = (
                                val.get("relayFrom").and_then(Value::as_str),
                                val.get("payload").and_then(Value::as_str),
                            ) {
                                let Ok(client_msg) = serde_json::from_str::<BridgeClientMessage>(raw_payload) else {
                                    continue;
                                };
                                match client_msg {
                                    BridgeClientMessage::Hello { user, .. } => {
                                        let uid = if user.user_id.trim().is_empty() {
                                            format!("guest-{conn_id}")
                                        } else {
                                            user.user_id.clone()
                                        };
                                        guests.insert(
                                            conn_id.to_string(),
                                            PartyParticipant {
                                                user_id: uid.clone(),
                                                display_name: if user.display_name.trim().is_empty() {
                                                    "Invitado Playzi".to_string()
                                                } else {
                                                    user.display_name
                                                },
                                                google_account_name: user.google_account_name,
                                                is_host: false,
                                                can_queue: true,
                                                can_seek: true,
                                                can_play_pause: true,
                                                can_remove_queue: false,
                                                joined_at: Utc::now().to_rfc3339(),
                                            },
                                        );
                                        if let Some(sess) = state_clone.get_session(guild_id).await {
                                            version += 1;
                                            let wire = {
                                                let guard = sess.lock().await;
                                                let participants = build_participants(&guests, &host_user_id);
                                                build_wire_state_from_session(&guard, &code_clone, &host_user_id, &participants, version)
                                            };
                                            if let Ok(welcome) = serde_json::to_string(&BridgeServerMessage::Welcome {
                                                room_code: code_clone.clone(),
                                                self_user_id: uid,
                                                state: wire.clone(),
                                            }) {
                                                let env = json!({ "relayTo": conn_id, "payload": welcome }).to_string();
                                                let _ = write.send(WsMessage::Text(env.into())).await;
                                            }
                                            if let Ok(sync) = serde_json::to_string(&BridgeServerMessage::StateSync { state: wire }) {
                                                let env = json!({ "relayTo": "all", "payload": sync }).to_string();
                                                let _ = write.send(WsMessage::Text(env.into())).await;
                                            }
                                        }
                                    }
                                    BridgeClientMessage::AddQueue { item, .. } => {
                                        if let Some(sess) = state_clone.get_session(guild_id).await {
                                            let host_uid = sess.lock().await.host_user_id;
                                            let guest_name = guests
                                                .get(conn_id)
                                                .map(|g| g.display_name.clone())
                                                .unwrap_or_else(|| "Playzi Desktop".to_string());
                                            let party_item = PartyQueueItem {
                                                id: String::new(),
                                                url: item.url,
                                                title: item.title,
                                                thumbnail: item.thumbnail,
                                                channel: item.channel,
                                                duration_text: item.duration_text,
                                                source_context: item.source_context,
                                                added_by: PartyUserRef {
                                                    user_id: conn_id.to_string(),
                                                    display_name: guest_name,
                                                    google_account_name: String::new(),
                                                },
                                                added_at: Utc::now().to_rfc3339(),
                                            };
                                            let track = party_item_to_queued_track(&party_item, host_uid);
                                            let start_now = {
                                                let mut guard = sess.lock().await;
                                                if guard.current.is_none() {
                                                    true
                                                } else {
                                                    guard.enqueue(track.clone());
                                                    false
                                                }
                                            };
                                            if start_now {
                                                if let Err(err) = audio::start_track_playback(&ctx_clone, &state_clone, guild_id, track, 0.0).await {
                                                    warn!("Watch Party guest add failed to play: {err:#}");
                                                }
                                            } else {
                                                panel::upsert_panel(&ctx_clone, &state_clone, guild_id).await;
                                                state_clone.notify_activity(guild_id);
                                            }
                                        }
                                    }
                                    BridgeClientMessage::PlaybackControl { is_playing, position_secs } => {
                                        if let Some(playing) = is_playing {
                                            if let Some(sess) = state_clone.get_session(guild_id).await {
                                                let currently_paused = sess.lock().await.paused;
                                                if currently_paused == playing {
                                                    let _ = audio::toggle_pause(&ctx_clone, &state_clone, guild_id).await;
                                                }
                                            }
                                        }
                                        if let Some(pos) = position_secs {
                                            let _ = audio::seek_current(&ctx_clone, &state_clone, guild_id, pos).await;
                                        }
                                    }
                                    BridgeClientMessage::Ping { sent_at_ms } => {
                                        if let Ok(pong) = serde_json::to_string(&BridgeServerMessage::Pong {
                                            sent_at_ms,
                                            server_time_ms: Utc::now().timestamp_millis(),
                                        }) {
                                            let env = json!({ "relayTo": conn_id, "payload": pong }).to_string();
                                            let _ = write.send(WsMessage::Text(env.into())).await;
                                        }
                                    }
                                    BridgeClientMessage::RemoveQueue { .. } => {}
                                }
                            }
                        }
                        WsMessage::Close(_) => break,
                        _ => {}
                    }
                }
            }
        }

        if let Some(sess) = state_clone.get_session(guild_id).await {
            let mut guard = sess.lock().await;
            if guard.linked_party_code.as_deref() == Some(code_clone.as_str()) {
                guard.linked_party_code = None;
                guard.hub_bridge_role = None;
                guard.hub_outbound_tx = None;
                guard.hub_bridge_task = None;
            }
        }
        panel::upsert_panel(&ctx_clone, &state_clone, guild_id).await;
        state_clone.notify_activity(guild_id);
    });

    {
        let mut guard = session_arc.lock().await;
        guard.disconnect_hub_bridge();
        guard.linked_party_code = Some(room_code.clone());
        guard.hub_bridge_role = Some(HubBridgeRole::Host);
        guard.hub_outbound_tx = Some(tx);
        guard.hub_bridge_task = Some(handle);
    }

    panel::upsert_panel(ctx, state, guild_id).await;
    state.notify_activity(guild_id);
    info!("Hosting Watch Party room {room_code} for guild {guild_id}");
    Ok(room_code)
}

async fn apply_remote_wire_state(
    ctx: &SerenityContext,
    state: &Arc<BotState>,
    guild_id: GuildId,
    wire: WireRoomState,
) {
    let Some(session_arc) = state.get_session(guild_id).await else {
        return;
    };

    let (host_uid, current_url, current_pos, currently_paused) = {
        let guard = session_arc.lock().await;
        (
            guard.host_user_id,
            guard.current.as_ref().map(|t| t.url.clone()),
            guard.current_position_secs(),
            guard.paused,
        )
    };

    let remote_current = wire
        .playback
        .current_index
        .and_then(|idx| wire.queue.get(idx))
        .map(|item| party_item_to_queued_track(item, host_uid));

    // Sync upcoming queue items after current_index
    {
        let mut guard = session_arc.lock().await;
        let upcoming: VecDeque<QueuedTrack> = match wire.playback.current_index {
            Some(idx) if idx + 1 < wire.queue.len() => wire.queue[idx + 1..]
                .iter()
                .map(|i| party_item_to_queued_track(i, host_uid))
                .collect(),
            None => wire
                .queue
                .iter()
                .map(|i| party_item_to_queued_track(i, host_uid))
                .collect(),
            _ => VecDeque::new(),
        };
        guard.queue = upcoming;
    }

    // Sync active track / seek / pause
    if let Some(remote_track) = remote_current {
        let same_track = current_url.as_deref() == Some(remote_track.url.as_str());
        let elapsed_since_update = if wire.playback.is_playing {
            ((Utc::now().timestamp_millis() - wire.playback.updated_at_ms).max(0) as f64) / 1000.0
        } else {
            0.0
        };
        let target_pos = (wire.playback.position_secs + elapsed_since_update).max(0.0);

        if !same_track {
            if let Err(err) =
                audio::start_track_playback(ctx, state, guild_id, remote_track, target_pos).await
            {
                warn!("Watch Party sync playback start failed: {err:#}");
            } else if !wire.playback.is_playing {
                let _ = audio::toggle_pause(ctx, state, guild_id).await;
            }
        } else {
            if currently_paused == wire.playback.is_playing {
                let _ = audio::toggle_pause(ctx, state, guild_id).await;
            }
            if (current_pos - target_pos).abs() > 3.5 {
                let _ = audio::seek_current(ctx, state, guild_id, target_pos).await;
            } else {
                panel::upsert_panel(ctx, state, guild_id).await;
                state.notify_activity(guild_id);
            }
        }
    } else {
        panel::upsert_panel(ctx, state, guild_id).await;
        state.notify_activity(guild_id);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn bridge_wire_messages_roundtrip() {
        let hello = BridgeClientMessage::Hello {
            room_code: "AB12CD".into(),
            user: PartyUserRef {
                user_id: "discord-bot-1".into(),
                display_name: "Playzi Discord Bot".into(),
                google_account_name: String::new(),
            },
        };
        let encoded = serde_json::to_string(&hello).unwrap();
        assert!(encoded.contains("\"type\":\"hello\""));
        let decoded: BridgeClientMessage = serde_json::from_str(&encoded).unwrap();
        assert!(matches!(decoded, BridgeClientMessage::Hello { room_code, .. } if room_code == "AB12CD"));

        let closed_json = r#"{"type":"room_closed","reason":"El host cerró la sesión."}"#;
        let closed: BridgeServerMessage = serde_json::from_str(closed_json).unwrap();
        assert!(matches!(closed, BridgeServerMessage::RoomClosed { .. }));
    }

    #[test]
    fn open_deep_link_and_room_code_normalization() {
        let track = QueuedTrack {
            video_id: Some("dQw4w9WgXcQ".into()),
            url: "https://www.youtube.com/watch?v=dQw4w9WgXcQ".into(),
            title: "Test".into(),
            channel: "Chan".into(),
            duration_secs: Some(212),
            duration_text: "3:32".into(),
            thumbnail: None,
            requested_by: UserId::new(1),
            requested_by_name: "Alice".into(),
        };
        assert_eq!(
            build_open_deep_link(Some("https://playzi.vercel.app/"), &track),
            "https://playzi.vercel.app/api/open?v=dQw4w9WgXcQ&mode=audio"
        );
        assert_eq!(
            build_open_deep_link(None, &track),
            "https://www.youtube.com/watch?v=dQw4w9WgXcQ"
        );
        assert_eq!(normalize_room_code(" ab12cd ").unwrap(), "AB12CD");
        assert!(normalize_room_code("a").is_err());
    }
}
