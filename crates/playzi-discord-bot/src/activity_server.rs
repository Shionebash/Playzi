use std::collections::HashSet;
use std::net::SocketAddr;
use std::sync::Arc;
use std::time::{Duration, Instant};

use axum::body::Body;
use axum::extract::ws::{Message as AxumWsMessage, WebSocket, WebSocketUpgrade};
use axum::extract::{Query, State};
use axum::http::{HeaderMap, StatusCode, header};
use axum::response::{IntoResponse, Response};
use axum::routing::{get, post};
use axum::{Json, Router};
use futures_util::{SinkExt, StreamExt};
use serde::{Deserialize, Serialize};
use serde_json::json;
use serenity::all::{ChannelId, GuildId};
use tokio::net::TcpListener;
use tracing::{info, warn};

use crate::audio;
use crate::state::{BotState, QueuedTrack};

const INDEX_HTML: &str = include_str!("../activity/index.html");
const APP_JS: &str = include_str!("../activity/app.js");
const STYLES_CSS: &str = include_str!("../activity/styles.css");
const PLAYZI_LOGO_PNG: &[u8] = include_bytes!("../../../static/assets/playzi-logo.png");

#[derive(Debug, Deserialize)]
struct ChannelQuery {
    #[serde(alias = "channel_id", rename = "channelId")]
    channel_id: Option<String>,
    #[serde(alias = "guild_id", rename = "guildId")]
    guild_id: Option<String>,
}

#[derive(Debug, Deserialize)]
struct ThumbQuery {
    v: Option<String>,
    q: Option<String>,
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
    pub buffering: bool,
    pub position_secs: f64,
    pub repeat_label: String,
    pub control_mode_label: String,
    pub linked_party_code: Option<String>,
    pub video_quality: String,
    pub video_quality_notice: Option<String>,
    pub current: Option<ActivityTrackDto>,
    pub queue: Vec<ActivityTrackDto>,
}

pub fn build_router(state: Arc<BotState>) -> Router {
    Router::new()
        .route("/", get(serve_index))
        .route("/index.html", get(serve_index))
        .route("/app.js", get(serve_js))
        .route("/styles.css", get(serve_css))
        .route("/playzi-logo.png", get(serve_logo))
        .route("/health", get(health_handler))
        .route("/api/config", get(config_handler))
        .route("/api/activity-config", get(config_handler))
        .route("/api/activity-thumb", get(thumb_proxy_handler))
        .route("/api/activity-video", get(video_proxy_handler))
        .route("/media/api/activity-video", get(video_proxy_handler))
        .route("/video", get(video_proxy_handler))
        .route("/media/video", get(video_proxy_handler))
        .route("/api/token", post(token_exchange_handler))
        .route("/api/room", get(room_snapshot_handler))
        .route("/media/api/room", get(room_snapshot_handler))
        .route("/ws/activity", get(ws_activity_handler))
        .with_state(state)
}

pub fn spawn_activity_server(state: Arc<BotState>) {
    let port = state.config.activity_port;
    let bind_ip: std::net::IpAddr = state
        .config
        .activity_bind_addr
        .parse()
        .unwrap_or(std::net::IpAddr::V4(std::net::Ipv4Addr::LOCALHOST));
    let router = build_router(state.clone());
    tokio::spawn(async move {
        let addr = SocketAddr::new(bind_ip, port);
        match TcpListener::bind(addr).await {
            Ok(listener) => {
                info!("Discord Activity server escuchando en http://{addr}");
                if let Err(err) = axum::serve(listener, router).await {
                    warn!("Discord Activity server error: {err}");
                }
            }
            Err(err) => {
                warn!("No se pudo iniciar Discord Activity server en {addr}: {err}");
            }
        }
    });
    spawn_vercel_activity_bridge(state);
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
        let mut synced_rooms: HashSet<(String, String)> = HashSet::new();
        let mut last_err_log: Option<Instant> = None;
        let mut logged_first_sync = false;

        loop {
            let active_rooms: Vec<(String, String)> = {
                let sessions: Vec<(GuildId, Arc<tokio::sync::Mutex<crate::state::GuildSession>>)> = {
                    let guard = state.sessions.read().await;
                    guard.iter().map(|(&gid, s)| (gid, s.clone())).collect()
                };
                let mut out = Vec::with_capacity(sessions.len());
                for (gid, s) in sessions {
                    let ch = s.lock().await.voice_channel_id.get().to_string();
                    out.push((gid.get().to_string(), ch));
                }
                out
            };

            let active_set: HashSet<(String, String)> = active_rooms.iter().cloned().collect();

            // Close rooms that are no longer active
            let stale: Vec<(String, String)> = synced_rooms
                .iter()
                .filter(|pair| !active_set.contains(*pair))
                .cloned()
                .collect();
            for (gid, ch) in stale {
                let _ = state
                    .http_client
                    .post(&endpoint)
                    .header("X-Playzi-Activity-Secret", &secret)
                    .json(&json!({
                        "action": "bot_close",
                        "channelId": ch,
                        "guildId": gid,
                    }))
                    .send()
                    .await;
                synced_rooms.remove(&(gid, ch));
            }

            // Push read-only snapshot for each active voice channel + guild fallback
            for (gid, ch) in &active_rooms {
                synced_rooms.insert((gid.clone(), ch.clone()));
                let snap = build_room_snapshot(&state, ch, Some(gid.as_str())).await;
                let resp = state
                    .http_client
                    .post(&endpoint)
                    .header("X-Playzi-Activity-Secret", &secret)
                    .json(&json!({
                        "action": "bot_sync",
                        "channelId": ch,
                        "guildId": gid,
                        "snapshot": snap,
                    }))
                    .send()
                    .await;

                match resp {
                    Ok(r) if r.status().is_success() => {
                        if !logged_first_sync {
                            logged_first_sync = true;
                            info!("Vercel Discord Activity HTTP bridge sincronizado (guild {gid}, canal {ch})");
                        }
                    }
                    Ok(r) => {
                        let status = r.status();
                        let body = r.text().await.unwrap_or_default();
                        let snippet: String = body.chars().take(180).collect();
                        let should_log = last_err_log
                            .map(|t| t.elapsed() >= Duration::from_secs(15))
                            .unwrap_or(true);
                        if should_log {
                            last_err_log = Some(Instant::now());
                            warn!(
                                "Vercel Activity bridge HTTP {status} en {endpoint} (canal {ch}): {snippet}"
                            );
                        }
                    }
                    Err(err) => {
                        let should_log = last_err_log
                            .map(|t| t.elapsed() >= Duration::from_secs(15))
                            .unwrap_or(true);
                        if should_log {
                            last_err_log = Some(Instant::now());
                            warn!("Vercel Activity bridge error de red hacia {endpoint}: {err}");
                        }
                    }
                }
            }

            let wait_dur = if active_rooms.is_empty() {
                Duration::from_secs(4)
            } else {
                Duration::from_millis(1200)
            };

            tokio::select! {
                _ = tokio::time::sleep(wait_dur) => {}
                _ = rx.recv() => {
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

async fn serve_logo() -> Response {
    (
        [
            (header::CONTENT_TYPE, "image/png"),
            (header::CACHE_CONTROL, "public, max-age=86400"),
        ],
        PLAYZI_LOGO_PNG,
    )
        .into_response()
}

fn is_valid_youtube_id(raw: &str) -> bool {
    raw.len() == 11
        && raw
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_')
}

async fn thumb_proxy_handler(
    State(state): State<Arc<BotState>>,
    Query(query): Query<ThumbQuery>,
) -> Response {
    let vid = query.v.unwrap_or_default();
    if !is_valid_youtube_id(&vid) {
        return (StatusCode::BAD_REQUEST, "Invalid video id").into_response();
    }
    let variant = match query.q.as_deref() {
        Some("hq") => "hqdefault.jpg",
        _ => "mqdefault.jpg",
    };
    let url = format!("https://i.ytimg.com/vi/{vid}/{variant}");
    match state.http_client.get(&url).send().await {
        Ok(resp) if resp.status().is_success() => {
            let ct = resp
                .headers()
                .get(header::CONTENT_TYPE)
                .and_then(|v| v.to_str().ok())
                .unwrap_or("image/jpeg")
                .to_string();
            match resp.bytes().await {
                Ok(bytes) => (
                    [
                        (header::CONTENT_TYPE, ct),
                        (header::CACHE_CONTROL, "public, max-age=86400".to_string()),
                    ],
                    bytes,
                )
                    .into_response(),
                Err(_) => StatusCode::BAD_GATEWAY.into_response(),
            }
        }
        _ => StatusCode::NOT_FOUND.into_response(),
    }
}

async fn find_active_video_session(
    state: &BotState,
    video_id: &str,
) -> Option<(GuildId, Arc<tokio::sync::Mutex<crate::state::GuildSession>>)> {
    let entries: Vec<(GuildId, Arc<tokio::sync::Mutex<crate::state::GuildSession>>)> = {
        state
            .sessions
            .read()
            .await
            .iter()
            .map(|(&gid, s)| (gid, s.clone()))
            .collect()
    };
    for (gid, session_arc) in entries {
        let guard = session_arc.lock().await;
        if guard.current.as_ref().and_then(|t| t.video_id.as_deref()) == Some(video_id) {
            return Some((gid, session_arc.clone()));
        }
        if guard
            .queue
            .iter()
            .any(|t| t.video_id.as_deref() == Some(video_id))
        {
            return Some((gid, session_arc.clone()));
        }
    }
    None
}

async fn fetch_upstream_video(
    state: &BotState,
    resolved: &crate::state::ResolvedAudioStream,
    range_header: Option<&str>,
) -> Result<reqwest::Response, reqwest::Error> {
    let mut req = state.video_client.get(&resolved.stream_url);
    for (k, v) in &resolved.http_headers {
        if !k.eq_ignore_ascii_case("range") && !k.eq_ignore_ascii_case("host") {
            req = req.header(k.as_str(), v.as_str());
        }
    }
    if let Some(range) = range_header {
        req = req.header(header::RANGE, range);
    }
    req.send().await
}

async fn video_proxy_handler(
    State(state): State<Arc<BotState>>,
    Query(query): Query<ThumbQuery>,
    headers: HeaderMap,
) -> Response {
    let vid = query.v.unwrap_or_default();
    if !is_valid_youtube_id(&vid) {
        return (StatusCode::BAD_REQUEST, "Invalid video id").into_response();
    }
    let Some((guild_id, session_arc)) = find_active_video_session(&state, &vid).await else {
        return (StatusCode::NOT_FOUND, "Video not active in any session").into_response();
    };

    let requested_quality = query
        .q
        .as_deref()
        .and_then(crate::state::VideoQuality::from_key)
        .unwrap_or_else(|| state.guild_configs.get(guild_id.get()).video_quality);

    let range_header = headers
        .get(header::RANGE)
        .and_then(|v| v.to_str().ok())
        .map(str::to_string);

    let mut effective_quality = requested_quality;
    let mut forced_fallback_notice: Option<String> = None;
    let mut resolved = match audio::resolve_direct_video_stream(&state, &vid, requested_quality).await
    {
        Ok(r) => r,
        Err(err) if requested_quality != crate::state::VideoQuality::P720 => {
            warn!(
                "Activity video resolve failed for {vid} at {}: {err}; falling back to 720p",
                requested_quality.key()
            );
            effective_quality = crate::state::VideoQuality::P720;
            match audio::resolve_direct_video_stream(&state, &vid, effective_quality).await {
                Ok(r) => {
                    let actual_label = r
                        .height
                        .map(|h| format!("{h}p"))
                        .unwrap_or_else(|| "720p".to_string());
                    forced_fallback_notice = Some(format!(
                        "No se encontró la fuente en {}; se reproducirá en una calidad menor ({actual_label}).",
                        requested_quality.short_label()
                    ));
                    r
                }
                Err(fallback_err) => {
                    warn!("Activity video 720p fallback failed for {vid}: {fallback_err}");
                    return (StatusCode::BAD_GATEWAY, "Failed to resolve video stream")
                        .into_response();
                }
            }
        }
        Err(err) => {
            warn!("Activity video resolve failed for {vid}: {err}");
            return (StatusCode::BAD_GATEWAY, "Failed to resolve video stream").into_response();
        }
    };

    let notice = forced_fallback_notice.or_else(|| requested_quality.fallback_notice(resolved.height));
    {
        let mut guard = session_arc.lock().await;
        if guard.current.as_ref().and_then(|t| t.video_id.as_deref()) == Some(vid.as_str())
            && guard.video_quality_notice != notice
        {
            guard.video_quality_notice = notice;
            drop(guard);
            state.notify_activity(guild_id);
        }
    }

    let mut upstream = match fetch_upstream_video(&state, &resolved, range_header.as_deref()).await
    {
        Ok(r) => r,
        Err(err) => {
            warn!("Activity video upstream fetch failed for {vid}: {err}");
            return (StatusCode::BAD_GATEWAY, "Upstream video fetch failed").into_response();
        }
    };

    if matches!(
        upstream.status(),
        reqwest::StatusCode::FORBIDDEN | reqwest::StatusCode::NOT_FOUND
    ) {
        audio::invalidate_resolved_video(&state, &vid, Some(effective_quality)).await;
        if let Ok(fresh) =
            audio::resolve_direct_video_stream(&state, &vid, effective_quality).await
        {
            resolved = fresh;
            if let Ok(retry_resp) =
                fetch_upstream_video(&state, &resolved, range_header.as_deref()).await
            {
                upstream = retry_resp;
            }
        }
    }

    let upstream_status =
        StatusCode::from_u16(upstream.status().as_u16()).unwrap_or(StatusCode::BAD_GATEWAY);
    if !upstream.status().is_success() && upstream.status() != reqwest::StatusCode::PARTIAL_CONTENT
    {
        return (upstream_status, "Upstream video rejected").into_response();
    }

    let mut builder = Response::builder()
        .status(upstream_status)
        .header(header::ACCESS_CONTROL_ALLOW_ORIGIN, "*")
        .header(header::CACHE_CONTROL, "no-store")
        .header(header::ACCEPT_RANGES, "bytes");

    for name in [
        header::CONTENT_TYPE,
        header::CONTENT_LENGTH,
        header::CONTENT_RANGE,
    ] {
        if let Some(val) = upstream.headers().get(&name) {
            builder = builder.header(name, val.clone());
        }
    }

    let body = Body::from_stream(upstream.bytes_stream());
    builder
        .body(body)
        .unwrap_or_else(|_| StatusCode::INTERNAL_SERVER_ERROR.into_response())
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

pub async fn build_room_snapshot(
    state: &BotState,
    channel_id_raw: &str,
    guild_id_raw: Option<&str>,
) -> ActivityRoomSnapshot {
    let mut resolved_guild = channel_id_raw
        .trim()
        .parse::<u64>()
        .ok()
        .map(ChannelId::new);
    let guild_id = if let Some(ch_id) = resolved_guild.take() {
        state.find_guild_by_voice_channel(ch_id).await
    } else {
        None
    }
    .or_else(|| {
        guild_id_raw
            .and_then(|g| g.trim().parse::<u64>().ok())
            .map(GuildId::new)
    });

    if let Some(gid) = guild_id {
        if let Some(session_arc) = state.get_session(gid).await {
            let video_quality = state
                .guild_configs
                .get(gid.get())
                .video_quality
                .key()
                .to_string();
            let (
                channel_id,
                paused,
                fallback_pos,
                track_start_seek_secs,
                current_handle,
                repeat_label,
                control_mode_label,
                video_quality_notice,
                current,
                queue,
            ) = {
                let guard = session_arc.lock().await;
                (
                    guard.voice_channel_id.get().to_string(),
                    guard.paused,
                    guard.current_position_secs(),
                    guard.track_start_seek_secs,
                    guard.current_handle.clone(),
                    guard.repeat_mode.label().to_string(),
                    guard.control_mode.label().to_string(),
                    guard.video_quality_notice.clone(),
                    guard.current.as_ref().map(ActivityTrackDto::from),
                    guard.queue.iter().map(ActivityTrackDto::from).collect(),
                )
            };

            let (position_secs, buffering) = if let Some(handle) = current_handle {
                match handle.get_info().await {
                    Ok(info) => {
                        let play_secs = info.play_time.as_secs_f64();
                        let is_buffering = !paused && play_secs <= 0.001;
                        (track_start_seek_secs + play_secs, is_buffering)
                    }
                    Err(_) => (fallback_pos, false),
                }
            } else {
                (fallback_pos, false)
            };

            return ActivityRoomSnapshot {
                active: true,
                channel_id,
                paused,
                buffering,
                position_secs,
                repeat_label,
                control_mode_label,
                linked_party_code: None,
                video_quality,
                video_quality_notice,
                current,
                queue,
            };
        }
    }

    ActivityRoomSnapshot {
        active: false,
        channel_id: channel_id_raw.to_string(),
        paused: false,
        buffering: false,
        position_secs: 0.0,
        repeat_label: "Desactivado".to_string(),
        control_mode_label: "Sin sala".to_string(),
        linked_party_code: None,
        video_quality: crate::state::VideoQuality::default().key().to_string(),
        video_quality_notice: None,
        current: None,
        queue: Vec::new(),
    }
}

async fn room_snapshot_handler(
    State(state): State<Arc<BotState>>,
    Query(query): Query<ChannelQuery>,
) -> impl IntoResponse {
    let ch = query.channel_id.unwrap_or_default();
    let snap = build_room_snapshot(&state, &ch, query.guild_id.as_deref()).await;
    (
        [
            (header::ACCESS_CONTROL_ALLOW_ORIGIN, "*"),
            (header::CACHE_CONTROL, "no-store, no-cache, must-revalidate"),
        ],
        Json(snap),
    )
}

async fn ws_activity_handler(
    ws: WebSocketUpgrade,
    State(state): State<Arc<BotState>>,
    Query(query): Query<ChannelQuery>,
) -> Response {
    let channel_id = query.channel_id.unwrap_or_default();
    let guild_id = query.guild_id;
    ws.on_upgrade(move |socket| handle_activity_socket(socket, state, channel_id, guild_id))
}

async fn handle_activity_socket(
    socket: WebSocket,
    state: Arc<BotState>,
    channel_id_raw: String,
    guild_id_raw: Option<String>,
) {
    let (mut sender, mut receiver) = socket.split();
    let mut rx = state.activity_tx.subscribe();

    let send_snapshot = |snap: ActivityRoomSnapshot| {
        json!({ "type": "state", "room": snap }).to_string()
    };

    let initial = build_room_snapshot(&state, &channel_id_raw, guild_id_raw.as_deref()).await;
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
                    Ok(_) | Err(tokio::sync::broadcast::error::RecvError::Lagged(_)) => {
                        let snap = build_room_snapshot(&state, &channel_id_raw, guild_id_raw.as_deref()).await;
                        if sender.send(AxumWsMessage::Text(send_snapshot(snap).into())).await.is_err() {
                            break;
                        }
                    }
                    Err(_) => break,
                }
            }
            incoming = receiver.next() => {
                let Some(Ok(msg)) = incoming else { break; };
                if matches!(msg, AxumWsMessage::Close(_)) {
                    break;
                }
            }
        }
    }
}
