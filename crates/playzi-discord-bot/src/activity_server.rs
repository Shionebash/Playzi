use std::collections::{HashMap, HashSet};
use std::net::SocketAddr;
use std::sync::Arc;
use std::time::Duration;

use axum::extract::ws::{Message as AxumWsMessage, WebSocket, WebSocketUpgrade};
use axum::extract::{Query, State};
use axum::http::{StatusCode, header};
use axum::response::{IntoResponse, Response};
use axum::routing::{get, post};
use axum::{Json, Router};
use futures_util::{SinkExt, StreamExt};
use serde::{Deserialize, Serialize};
use serde_json::json;
use serenity::all::{ChannelId, GuildId, UserId};
use tokio::net::TcpListener;
use tracing::{info, warn};

use crate::audio;
use crate::panel;
use crate::state::{BotState, HubOutboundEvent, QueuedTrack};

const INDEX_HTML: &str = include_str!("../activity/index.html");
const APP_JS: &str = include_str!("../activity/app.js");
const STYLES_CSS: &str = include_str!("../activity/styles.css");

#[derive(Debug, Deserialize)]
struct ChannelQuery {
    #[serde(rename = "channelId")]
    channel_id: Option<String>,
}

#[derive(Debug, Deserialize)]
struct TokenRequest {
    code: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ActivityTrackDto {
    pub video_id: Option<String>,
    pub url: String,
    pub title: String,
    pub channel: String,
    pub duration_secs: Option<u64>,
    pub duration_text: String,
    pub thumbnail: Option<String>,
    pub requested_by_name: String,
}

impl From<&QueuedTrack> for ActivityTrackDto {
    fn from(t: &QueuedTrack) -> Self {
        Self {
            video_id: t.video_id.clone(),
            url: t.url.clone(),
            title: t.title.clone(),
            channel: t.channel.clone(),
            duration_secs: t.duration_secs,
            duration_text: t.duration_text.clone(),
            thumbnail: t.thumbnail.clone(),
            requested_by_name: t.requested_by_name.clone(),
        }
    }
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ActivityRoomSnapshot {
    pub active: bool,
    pub channel_id: String,
    pub paused: bool,
    pub position_secs: f64,
    pub repeat_label: String,
    pub control_mode_label: String,
    pub linked_party_code: Option<String>,
    pub current: Option<ActivityTrackDto>,
    pub queue: Vec<ActivityTrackDto>,
}

#[derive(Debug, Deserialize)]
#[serde(tag = "type", rename_all = "snake_case")]
enum ActivityClientAction {
    Play {
        query: String,
        #[serde(rename = "userId")]
        user_id: Option<String>,
        #[serde(rename = "userName")]
        user_name: Option<String>,
    },
    TogglePause {
        #[serde(rename = "userId")]
        user_id: Option<String>,
    },
    Skip {
        #[serde(rename = "userId")]
        user_id: Option<String>,
    },
    Seek {
        #[serde(rename = "positionSecs")]
        position_secs: f64,
        #[serde(rename = "userId")]
        user_id: Option<String>,
    },
    CycleRepeat {
        #[serde(rename = "userId")]
        user_id: Option<String>,
    },
    Shuffle {
        #[serde(rename = "userId")]
        user_id: Option<String>,
    },
    Lyrics,
}

pub fn build_router(state: Arc<BotState>) -> Router {
    Router::new()
        .route("/", get(serve_index))
        .route("/index.html", get(serve_index))
        .route("/app.js", get(serve_js))
        .route("/styles.css", get(serve_css))
        .route("/health", get(health_handler))
        .route("/api/config", get(config_handler))
        .route("/api/token", post(token_exchange_handler))
        .route("/api/room", get(room_snapshot_handler))
        .route("/ws/activity", get(ws_activity_handler))
        .with_state(state)
}

pub fn spawn_activity_server(state: Arc<BotState>) {
    let port = state.config.activity_port;
    let router = build_router(state.clone());
    tokio::spawn(async move {
        let addr = SocketAddr::from(([0, 0, 0, 0], port));
        match TcpListener::bind(addr).await {
            Ok(listener) => {
                info!("Discord Activity server escuchando en http://127.0.0.1:{port}");
                if let Err(err) = axum::serve(listener, router).await {
                    warn!("Discord Activity server error: {err}");
                }
            }
            Err(err) => {
                warn!("No se pudo iniciar Discord Activity server en puerto {port}: {err}");
            }
        }
    });
    spawn_vercel_activity_bridge(state);
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct BridgePendingAction {
    id: String,
    action: serde_json::Value,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct BridgeSyncResponse {
    #[serde(default)]
    pending_actions: Vec<BridgePendingAction>,
}

pub fn spawn_vercel_activity_bridge(state: Arc<BotState>) {
    let (Some(base_url), Some(secret)) = (
        state.config.activity_bridge_url.clone(),
        state.config.activity_bridge_secret.clone(),
    ) else {
        info!("Vercel Activity HTTP bridge desactivado (configura SOCIAL_HUB_URL/DISCORD_ACTIVITY_BRIDGE_URL y DISCORD_CLIENT_SECRET).");
        return;
    };

    let endpoint = format!("{}/api/activity", base_url.trim_end_matches('/'));
    info!("Vercel Discord Activity HTTP bridge activo -> {endpoint}");

    tokio::spawn(async move {
        let mut rx = state.activity_tx.subscribe();
        let mut synced_channels: HashSet<String> = HashSet::new();
        let mut processed_ids: HashMap<String, HashSet<String>> = HashMap::new();

        loop {
            let active_channels: Vec<String> = {
                let sessions: Vec<Arc<tokio::sync::Mutex<crate::state::GuildSession>>> = {
                    let guard = state.sessions.read().await;
                    guard.values().cloned().collect()
                };
                let mut out = Vec::with_capacity(sessions.len());
                for s in sessions {
                    out.push(s.lock().await.voice_channel_id.get().to_string());
                }
                out
            };

            let active_set: HashSet<String> = active_channels.iter().cloned().collect();

            // Close channels that are no longer active
            let stale: Vec<String> = synced_channels
                .iter()
                .filter(|ch| !active_set.contains(*ch))
                .cloned()
                .collect();
            for ch in stale {
                let _ = state
                    .http_client
                    .post(&endpoint)
                    .header("X-Playzi-Activity-Secret", &secret)
                    .json(&json!({
                        "action": "bot_close",
                        "channelId": ch,
                    }))
                    .send()
                    .await;
                synced_channels.remove(&ch);
                processed_ids.remove(&ch);
            }

            // Sync each active voice channel
            for ch in &active_channels {
                synced_channels.insert(ch.clone());
                let snap = build_room_snapshot(&state, ch).await;
                let resp = state
                    .http_client
                    .post(&endpoint)
                    .header("X-Playzi-Activity-Secret", &secret)
                    .json(&json!({
                        "action": "bot_sync",
                        "channelId": ch,
                        "snapshot": snap,
                        "ackActionIds": [],
                        "events": [],
                    }))
                    .send()
                    .await;

                let Ok(resp) = resp else {
                    continue;
                };
                if !resp.status().is_success() {
                    continue;
                }
                let Ok(parsed) = resp.json::<BridgeSyncResponse>().await else {
                    continue;
                };
                if parsed.pending_actions.is_empty() {
                    continue;
                }

                let seen = processed_ids.entry(ch.clone()).or_default();
                let mut ack_ids = Vec::new();
                let mut out_events: Vec<serde_json::Value> = Vec::new();

                for item in parsed.pending_actions {
                    ack_ids.push(item.id.clone());
                    if !seen.insert(item.id) {
                        continue;
                    }
                    if let Ok(client_action) =
                        serde_json::from_value::<ActivityClientAction>(item.action)
                    {
                        if let Some(reply_str) =
                            handle_activity_action(&state, ch, client_action).await
                        {
                            if let Ok(val) = serde_json::from_str::<serde_json::Value>(&reply_str) {
                                out_events.push(val);
                            }
                        }
                    }
                }
                if seen.len() > 200 {
                    seen.clear();
                }

                let updated_snap = build_room_snapshot(&state, ch).await;
                let _ = state
                    .http_client
                    .post(&endpoint)
                    .header("X-Playzi-Activity-Secret", &secret)
                    .json(&json!({
                        "action": "bot_sync",
                        "channelId": ch,
                        "snapshot": updated_snap,
                        "ackActionIds": ack_ids,
                        "events": out_events,
                    }))
                    .send()
                    .await;
            }

            let wait_dur = if active_channels.is_empty() {
                Duration::from_secs(4)
            } else {
                Duration::from_millis(1200)
            };

            tokio::select! {
                _ = tokio::time::sleep(wait_dur) => {}
                _ = rx.recv() => {
                    // Drain burst notifications before syncing
                    while rx.try_recv().is_ok() {}
                }
            }
        }
    });
}

async fn serve_index() -> Response {
    ([(header::CONTENT_TYPE, "text/html; charset=utf-8")], INDEX_HTML).into_response()
}

async fn serve_js() -> Response {
    (
        [(header::CONTENT_TYPE, "application/javascript; charset=utf-8")],
        APP_JS,
    )
        .into_response()
}

async fn serve_css() -> Response {
    ([(header::CONTENT_TYPE, "text/css; charset=utf-8")], STYLES_CSS).into_response()
}

async fn health_handler(State(state): State<Arc<BotState>>) -> impl IntoResponse {
    let active_rooms = state.sessions.read().await.len();
    Json(json!({
        "ok": true,
        "service": "playzi-discord-activity",
        "activeRooms": active_rooms,
    }))
}

async fn config_handler(State(state): State<Arc<BotState>>) -> impl IntoResponse {
    Json(json!({
        "clientId": state.config.discord_client_id,
        "activityPort": state.config.activity_port,
    }))
}

async fn token_exchange_handler(
    State(state): State<Arc<BotState>>,
    Json(body): Json<TokenRequest>,
) -> Response {
    let (Some(client_id), Some(client_secret)) = (
        state.config.discord_client_id.as_deref(),
        state.config.discord_client_secret.as_deref(),
    ) else {
        return (
            StatusCode::SERVICE_UNAVAILABLE,
            Json(json!({ "error": "DISCORD_CLIENT_ID o DISCORD_CLIENT_SECRET no configurados en .env" })),
        )
            .into_response();
    };

    let form = [
        ("client_id", client_id),
        ("client_secret", client_secret),
        ("grant_type", "authorization_code"),
        ("code", body.code.as_str()),
    ];

    match state
        .http_client
        .post("https://discord.com/api/oauth2/token")
        .form(&form)
        .send()
        .await
    {
        Ok(resp) => {
            let status = StatusCode::from_u16(resp.status().as_u16())
                .unwrap_or(StatusCode::BAD_GATEWAY);
            match resp.json::<serde_json::Value>().await {
                Ok(val) => (status, Json(val)).into_response(),
                Err(err) => (
                    StatusCode::BAD_GATEWAY,
                    Json(json!({ "error": format!("Invalid Discord OAuth response: {err}") })),
                )
                    .into_response(),
            }
        }
        Err(err) => (
            StatusCode::BAD_GATEWAY,
            Json(json!({ "error": format!("Discord OAuth request failed: {err}") })),
        )
            .into_response(),
    }
}

pub async fn build_room_snapshot(state: &BotState, channel_id_raw: &str) -> ActivityRoomSnapshot {
    let parsed_channel = channel_id_raw.trim().parse::<u64>().ok().map(ChannelId::new);
    if let Some(ch_id) = parsed_channel {
        if let Some(guild_id) = state.find_guild_by_voice_channel(ch_id).await {
            if let Some(session_arc) = state.get_session(guild_id).await {
                let guard = session_arc.lock().await;
                return ActivityRoomSnapshot {
                    active: true,
                    channel_id: ch_id.get().to_string(),
                    paused: guard.paused,
                    position_secs: guard.current_position_secs(),
                    repeat_label: guard.repeat_mode.label().to_string(),
                    control_mode_label: guard.control_mode.label().to_string(),
                    linked_party_code: guard.linked_party_code.clone(),
                    current: guard.current.as_ref().map(ActivityTrackDto::from),
                    queue: guard.queue.iter().map(ActivityTrackDto::from).collect(),
                };
            }
        }
    }

    ActivityRoomSnapshot {
        active: false,
        channel_id: channel_id_raw.to_string(),
        paused: false,
        position_secs: 0.0,
        repeat_label: "Desactivado".to_string(),
        control_mode_label: "Sin sala".to_string(),
        linked_party_code: None,
        current: None,
        queue: Vec::new(),
    }
}

async fn room_snapshot_handler(
    State(state): State<Arc<BotState>>,
    Query(query): Query<ChannelQuery>,
) -> impl IntoResponse {
    let ch = query.channel_id.unwrap_or_default();
    let snap = build_room_snapshot(&state, &ch).await;
    Json(snap)
}

async fn ws_activity_handler(
    ws: WebSocketUpgrade,
    State(state): State<Arc<BotState>>,
    Query(query): Query<ChannelQuery>,
) -> Response {
    let channel_id = query.channel_id.unwrap_or_default();
    ws.on_upgrade(move |socket| handle_activity_socket(socket, state, channel_id))
}

async fn handle_activity_socket(socket: WebSocket, state: Arc<BotState>, channel_id_raw: String) {
    let (mut sender, mut receiver) = socket.split();
    let mut rx = state.activity_tx.subscribe();

    let send_snapshot = |snap: ActivityRoomSnapshot| {
        json!({ "type": "state", "room": snap }).to_string()
    };

    let initial = build_room_snapshot(&state, &channel_id_raw).await;
    if sender
        .send(AxumWsMessage::Text(send_snapshot(initial).into()))
        .await
        .is_err()
    {
        return;
    }

    loop {
        tokio::select! {
            changed = rx.recv() => {
                match changed {
                    Ok(_) => {
                        let snap = build_room_snapshot(&state, &channel_id_raw).await;
                        if sender.send(AxumWsMessage::Text(send_snapshot(snap).into())).await.is_err() {
                            break;
                        }
                    }
                    Err(tokio::sync::broadcast::error::RecvError::Lagged(_)) => {
                        let snap = build_room_snapshot(&state, &channel_id_raw).await;
                        if sender.send(AxumWsMessage::Text(send_snapshot(snap).into())).await.is_err() {
                            break;
                        }
                    }
                    Err(_) => break,
                }
            }
            incoming = receiver.next() => {
                let Some(Ok(msg)) = incoming else { break; };
                match msg {
                    AxumWsMessage::Text(text) => {
                        let Ok(action) = serde_json::from_str::<ActivityClientAction>(&text) else {
                            continue;
                        };
                        let reply = handle_activity_action(&state, &channel_id_raw, action).await;
                        if let Some(payload) = reply {
                            if sender.send(AxumWsMessage::Text(payload.into())).await.is_err() {
                                break;
                            }
                        }
                    }
                    AxumWsMessage::Close(_) => break,
                    _ => {}
                }
            }
        }
    }
}

fn parse_user_id(raw: Option<&str>, fallback: UserId) -> UserId {
    raw.and_then(|s| s.trim().parse::<u64>().ok())
        .filter(|&id| id > 0)
        .map(UserId::new)
        .unwrap_or(fallback)
}

async fn resolve_active_guild(state: &BotState, channel_id_raw: &str) -> Option<GuildId> {
    let ch_id = channel_id_raw.trim().parse::<u64>().ok().map(ChannelId::new)?;
    state.find_guild_by_voice_channel(ch_id).await
}

async fn handle_activity_action(
    state: &Arc<BotState>,
    channel_id_raw: &str,
    action: ActivityClientAction,
) -> Option<String> {
    let Some(guild_id) = resolve_active_guild(state, channel_id_raw).await else {
        return Some(
            json!({ "type": "error", "message": "El bot no está conectado a este canal de voz. Usa /join o /sala crear en Discord." }).to_string(),
        );
    };

    let Some(ctx) = state.get_serenity_ctx().await else {
        return Some(
            json!({ "type": "error", "message": "El bot aún se está inicializando." }).to_string(),
        );
    };

    let Some(session_arc) = state.get_session(guild_id).await else {
        return Some(json!({ "type": "error", "message": "Sesión no encontrada." }).to_string());
    };

    let host_uid = session_arc.lock().await.host_user_id;

    match action {
        ActivityClientAction::Play { query, user_id, user_name } => {
            let uid = parse_user_id(user_id.as_deref(), host_uid);
            let uname = user_name
                .filter(|s| !s.trim().is_empty())
                .unwrap_or_else(|| "Discord Activity".to_string());
            match audio::resolve_query_tracks(state, &query, uid, &uname).await {
                Ok(tracks) => {
                    let count = tracks.len();
                    let (start_now, first_track) = {
                        let mut guard = session_arc.lock().await;
                        let idle = guard.current.is_none();
                        let mut iter = tracks.into_iter();
                        let first = iter.next().expect("non-empty tracks");
                        if idle {
                            for t in iter {
                                guard.enqueue(t);
                            }
                            (true, first)
                        } else {
                            guard.notify_hub(HubOutboundEvent::AddTrack(first.clone()));
                            guard.enqueue(first.clone());
                            for t in iter {
                                guard.notify_hub(HubOutboundEvent::AddTrack(t.clone()));
                                guard.enqueue(t);
                            }
                            guard.notify_hub(HubOutboundEvent::SyncState);
                            (false, first)
                        }
                    };
                    if start_now {
                        if let Err(err) =
                            audio::start_track_playback(&ctx, state, guild_id, first_track.clone(), 0.0).await
                        {
                            return Some(json!({ "type": "error", "message": format!("{err:#}") }).to_string());
                        }
                        Some(json!({ "type": "notice", "message": format!("Reproduciendo: {}", first_track.title) }).to_string())
                    } else {
                        panel::upsert_panel(&ctx, state, guild_id).await;
                        state.notify_activity(guild_id);
                        Some(json!({ "type": "notice", "message": format!("Agregado ({count}): {}", first_track.title) }).to_string())
                    }
                }
                Err(err) => Some(json!({ "type": "error", "message": format!("{err:#}") }).to_string()),
            }
        }
        ActivityClientAction::TogglePause { user_id } => {
            let uid = parse_user_id(user_id.as_deref(), host_uid);
            if !session_arc.lock().await.can_control(uid, false) {
                return Some(json!({ "type": "error", "message": "Solo el Host/DJ puede pausar en esta sala." }).to_string());
            }
            match audio::toggle_pause(&ctx, state, guild_id).await {
                Ok(paused) => Some(json!({ "type": "notice", "message": if paused { "Pausado" } else { "Reanudado" } }).to_string()),
                Err(err) => Some(json!({ "type": "error", "message": format!("{err:#}") }).to_string()),
            }
        }
        ActivityClientAction::Skip { user_id } => {
            let uid = parse_user_id(user_id.as_deref(), host_uid);
            if !session_arc.lock().await.can_control(uid, false) {
                return Some(json!({ "type": "error", "message": "Solo el Host/DJ puede saltar en esta sala." }).to_string());
            }
            match audio::advance_queue(&ctx, state, guild_id, false).await {
                Ok(Some(next)) => Some(json!({ "type": "notice", "message": format!("Siguiente: {}", next.title) }).to_string()),
                Ok(None) => Some(json!({ "type": "notice", "message": "Cola finalizada." }).to_string()),
                Err(err) => Some(json!({ "type": "error", "message": format!("{err:#}") }).to_string()),
            }
        }
        ActivityClientAction::Seek { position_secs, user_id } => {
            let uid = parse_user_id(user_id.as_deref(), host_uid);
            if !session_arc.lock().await.can_control(uid, false) {
                return Some(json!({ "type": "error", "message": "Solo el Host/DJ puede adelantar en esta sala." }).to_string());
            }
            match audio::seek_current(&ctx, state, guild_id, position_secs).await {
                Ok(()) => None,
                Err(err) => Some(json!({ "type": "error", "message": format!("{err:#}") }).to_string()),
            }
        }
        ActivityClientAction::CycleRepeat { user_id } => {
            let uid = parse_user_id(user_id.as_deref(), host_uid);
            let next_label = {
                let mut guard = session_arc.lock().await;
                if !guard.can_control(uid, false) {
                    return Some(json!({ "type": "error", "message": "Solo el Host/DJ puede cambiar repetición." }).to_string());
                }
                guard.repeat_mode = guard.repeat_mode.next();
                guard.notify_hub(HubOutboundEvent::SyncState);
                guard.repeat_mode.label()
            };
            panel::upsert_panel(&ctx, state, guild_id).await;
            state.notify_activity(guild_id);
            Some(json!({ "type": "notice", "message": format!("Repetición: {next_label}") }).to_string())
        }
        ActivityClientAction::Shuffle { user_id } => {
            let uid = parse_user_id(user_id.as_deref(), host_uid);
            {
                let mut guard = session_arc.lock().await;
                if !guard.can_control(uid, false) {
                    return Some(json!({ "type": "error", "message": "Solo el Host/DJ puede mezclar la cola." }).to_string());
                }
                guard.shuffle_queue();
                guard.notify_hub(HubOutboundEvent::SyncState);
            }
            panel::upsert_panel(&ctx, state, guild_id).await;
            state.notify_activity(guild_id);
            Some(json!({ "type": "notice", "message": "Cola mezclada" }).to_string())
        }
        ActivityClientAction::Lyrics => {
            let current = session_arc.lock().await.current.clone();
            let Some(track) = current else {
                return Some(json!({ "type": "lyrics", "lyrics": "No hay ninguna canción reproduciéndose." }).to_string());
            };
            let res = state
                .lyrics
                .fetch_lyrics(&track.title, &track.channel, track.duration_secs.map(|d| d as f64))
                .await;
            let text = if !res.found {
                "No se encontró letra para esta canción.".to_string()
            } else if let Some(plain) = res.plain_lyrics.filter(|s| !s.trim().is_empty()) {
                plain
            } else if !res.lines.is_empty() {
                res.lines
                    .iter()
                    .map(|l| l.text.as_str())
                    .collect::<Vec<_>>()
                    .join("\n")
            } else {
                "No se encontró letra para esta canción.".to_string()
            };
            Some(json!({ "type": "lyrics", "lyrics": text }).to_string())
        }
    }
}
