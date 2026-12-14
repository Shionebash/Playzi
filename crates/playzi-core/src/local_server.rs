use std::collections::HashMap;
use std::net::{IpAddr, Ipv4Addr, SocketAddr};
use std::path::PathBuf;
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::{Arc, RwLock};
use std::time::Duration;

use futures_util::{SinkExt, StreamExt};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::{TcpListener, TcpStream};
use tokio::sync::{Mutex, broadcast, watch};
use tokio_tungstenite::WebSocketStream;
use tokio_tungstenite::tungstenite::Message;
use tokio_tungstenite::tungstenite::handshake::derive_accept_key;
use tokio_tungstenite::tungstenite::protocol::Role;
use url::Url;
use uuid::Uuid;

use crate::config::ConfigStore;
use crate::local_server_pages::{AUDIO_STUB_JS, OBS_MASCOT_HTML, OBS_OVERLAY_HTML, REMOTE_HTML};
use crate::party::detect_lan_ip;
use crate::youtube::YouTubeClient;

const MAX_HEADER_BYTES: usize = 16 * 1024;
const MAX_BODY_BYTES: usize = 64 * 1024;

pub type AssetLoader = Arc<dyn Fn(&str) -> Option<(Vec<u8>, String)> + Send + Sync>;

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AudioLevels {
    #[serde(default)]
    pub bass: f64,
    #[serde(default)]
    pub mid: f64,
    #[serde(default)]
    pub high: f64,
    #[serde(default)]
    pub energy: f64,
    #[serde(default)]
    pub active: bool,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RemoteQueueItem {
    #[serde(default)]
    pub index: usize,
    #[serde(default)]
    pub title: String,
    #[serde(default)]
    pub artist: String,
    #[serde(default)]
    pub video_id: String,
    #[serde(default)]
    pub thumb_url: String,
    #[serde(default)]
    pub duration: f64,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct NowPlayingSnapshot {
    #[serde(default)]
    pub active: bool,
    #[serde(default)]
    pub title: String,
    #[serde(default)]
    pub artist: String,
    #[serde(default)]
    pub video_id: String,
    #[serde(default)]
    pub thumb_url: String,
    #[serde(default)]
    pub progress: f64,
    #[serde(default)]
    pub duration: f64,
    #[serde(default)]
    pub paused: bool,
    #[serde(default)]
    pub volume: f64,
    #[serde(default)]
    pub muted: bool,
    #[serde(default)]
    pub lyric_line: String,
    #[serde(default)]
    pub next_lyric_line: String,
    #[serde(default)]
    pub has_synced_lyric: bool,
    #[serde(default)]
    pub mascot_mood: String,
    #[serde(default)]
    pub mascot_badge: String,
    #[serde(default)]
    pub reaction_emoji: String,
    #[serde(default)]
    pub audio: AudioLevels,
    #[serde(default)]
    pub ambient_enabled: bool,
    #[serde(default)]
    pub accent_color: String,
    #[serde(default)]
    pub queue_index: usize,
    #[serde(default)]
    pub queue: Vec<RemoteQueueItem>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RemoteCommand {
    pub action: String,
    #[serde(default)]
    pub value: Option<f64>,
    #[serde(default)]
    pub index: Option<usize>,
    #[serde(default)]
    pub item: Option<Value>,
    #[serde(default)]
    pub emoji: Option<String>,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LocalServerStatus {
    pub enabled: bool,
    pub running: bool,
    pub lan_enabled: bool,
    pub port: u16,
    pub bind_addr: String,
    pub lan_ip: String,
    pub pin: String,
    pub obs_overlay_url: String,
    pub obs_mascot_url: String,
    pub now_playing_url: String,
    pub remote_url: String,
    pub connected_clients: usize,
    pub last_error: String,
}

#[derive(Debug, Clone)]
pub enum LocalServerEvent {
    StatusChanged(LocalServerStatus),
    ClientsChanged(usize),
    Command(RemoteCommand),
}

struct RunningServer {
    bind_addr: SocketAddr,
    shutdown_tx: watch::Sender<bool>,
}

#[derive(Clone)]
pub struct LocalServerManager {
    config: ConfigStore,
    youtube: YouTubeClient,
    static_dir: PathBuf,
    now_playing: Arc<RwLock<NowPlayingSnapshot>>,
    pin: Arc<RwLock<String>>,
    running: Arc<Mutex<Option<RunningServer>>>,
    last_error: Arc<RwLock<String>>,
    connected_clients: Arc<AtomicUsize>,
    ws_tx: broadcast::Sender<String>,
    event_tx: broadcast::Sender<LocalServerEvent>,
    asset_loader: Arc<RwLock<Option<AssetLoader>>>,
}

impl LocalServerManager {
    pub fn new(config: ConfigStore, youtube: YouTubeClient) -> Self {
        let static_dir = config.snapshot().root.join("static");
        let (ws_tx, _) = broadcast::channel(64);
        let (event_tx, _) = broadcast::channel(64);
        Self {
            config,
            youtube,
            static_dir,
            now_playing: Arc::new(RwLock::new(NowPlayingSnapshot::default())),
            pin: Arc::new(RwLock::new(generate_pin())),
            running: Arc::new(Mutex::new(None)),
            last_error: Arc::new(RwLock::new(String::new())),
            connected_clients: Arc::new(AtomicUsize::new(0)),
            ws_tx,
            event_tx,
            asset_loader: Arc::new(RwLock::new(None)),
        }
    }

    pub fn set_asset_loader(&self, loader: AssetLoader) {
        if let Ok(mut guard) = self.asset_loader.write() {
            *guard = Some(loader);
        }
    }

    pub fn subscribe(&self) -> broadcast::Receiver<LocalServerEvent> {
        self.event_tx.subscribe()
    }

    pub fn connected_clients(&self) -> usize {
        self.connected_clients.load(Ordering::Relaxed)
    }

    pub fn update_now_playing(&self, mut snap: NowPlayingSnapshot) {
        if snap.queue.len() > 40 {
            snap.queue.truncate(40);
        }
        if let Ok(mut guard) = self.now_playing.write() {
            *guard = snap.clone();
        }
        if self.connected_clients.load(Ordering::Relaxed) > 0
            && let Ok(serialized) = serde_json::to_string(&snap)
        {
            let _ = self.ws_tx.send(serialized);
        }
    }

    pub fn current_now_playing(&self) -> NowPlayingSnapshot {
        self.now_playing
            .read()
            .map(|g| g.clone())
            .unwrap_or_default()
    }

    pub fn current_pin(&self) -> String {
        self.pin.read().map(|g| g.clone()).unwrap_or_default()
    }

    pub async fn regenerate_pin(&self) -> LocalServerStatus {
        let next = generate_pin();
        if let Ok(mut guard) = self.pin.write() {
            *guard = next;
        }
        let st = self.status().await;
        let _ = self.event_tx.send(LocalServerEvent::StatusChanged(st.clone()));
        st
    }

    pub async fn status(&self) -> LocalServerStatus {
        let cfg = self.config.snapshot();
        let pin = self.current_pin();
        let lan_ip = detect_lan_ip();
        let running_guard = self.running.lock().await;
        let running = running_guard.is_some();
        let bind_addr = running_guard
            .as_ref()
            .map(|r| r.bind_addr.to_string())
            .unwrap_or_else(|| {
                let host = if cfg.local_server_lan_enabled {
                    "0.0.0.0"
                } else {
                    "127.0.0.1"
                };
                format!("{host}:{}", cfg.local_server_port)
            });
        let active_port = running_guard
            .as_ref()
            .map(|r| r.bind_addr.port())
            .unwrap_or(cfg.local_server_port);
        drop(running_guard);

        let remote_host = if cfg.local_server_lan_enabled && lan_ip != "127.0.0.1" {
            lan_ip.as_str()
        } else {
            "127.0.0.1"
        };
        let last_error = self
            .last_error
            .read()
            .map(|g| g.clone())
            .unwrap_or_default();

        LocalServerStatus {
            enabled: cfg.local_server_enabled,
            running,
            lan_enabled: cfg.local_server_lan_enabled,
            port: active_port,
            bind_addr,
            lan_ip: lan_ip.clone(),
            pin: pin.clone(),
            obs_overlay_url: format!("http://127.0.0.1:{active_port}/obs/overlay"),
            obs_mascot_url: format!("http://127.0.0.1:{active_port}/obs/mascot"),
            now_playing_url: format!("http://127.0.0.1:{active_port}/api/now-playing"),
            remote_url: format!("http://{remote_host}:{active_port}/remote?token={pin}"),
            connected_clients: self.connected_clients.load(Ordering::Relaxed),
            last_error,
        }
    }

    pub async fn sync_with_config(&self) -> LocalServerStatus {
        let cfg = self.config.snapshot();
        let desired_ip: IpAddr = if cfg.local_server_lan_enabled {
            IpAddr::V4(Ipv4Addr::UNSPECIFIED)
        } else {
            IpAddr::V4(Ipv4Addr::LOCALHOST)
        };
        let desired_addr = SocketAddr::new(desired_ip, cfg.local_server_port);

        {
            let mut guard = self.running.lock().await;
            if !cfg.local_server_enabled {
                if let Some(prev) = guard.take() {
                    let _ = prev.shutdown_tx.send(true);
                }
                if let Ok(mut err) = self.last_error.write() {
                    err.clear();
                }
                drop(guard);
                let st = self.status().await;
                let _ = self.event_tx.send(LocalServerEvent::StatusChanged(st.clone()));
                return st;
            }

            if let Some(existing) = guard.as_ref()
                && existing.bind_addr == desired_addr
            {
                drop(guard);
                return self.status().await;
            }

            if let Some(prev) = guard.take() {
                let _ = prev.shutdown_tx.send(true);
            }

            match TcpListener::bind(desired_addr).await {
                Ok(listener) => {
                    let actual_addr = listener.local_addr().unwrap_or(desired_addr);
                    let (shutdown_tx, mut shutdown_rx) = watch::channel(false);
                    let mgr = self.clone();
                    tokio::spawn(async move {
                        loop {
                            tokio::select! {
                                _ = shutdown_rx.changed() => {
                                    if *shutdown_rx.borrow() {
                                        break;
                                    }
                                }
                                accepted = listener.accept() => {
                                    match accepted {
                                        Ok((stream, peer)) => {
                                            let conn_mgr = mgr.clone();
                                            tokio::spawn(async move {
                                                handle_connection(conn_mgr, stream, peer).await;
                                            });
                                        }
                                        Err(_) => {
                                            tokio::time::sleep(Duration::from_millis(50)).await;
                                        }
                                    }
                                }
                            }
                        }
                    });
                    *guard = Some(RunningServer {
                        bind_addr: actual_addr,
                        shutdown_tx,
                    });
                    if let Ok(mut err) = self.last_error.write() {
                        err.clear();
                    }
                }
                Err(e) => {
                    if let Ok(mut err) = self.last_error.write() {
                        *err = format!("No se pudo abrir {desired_addr}: {e}");
                    }
                }
            }
        }

        let st = self.status().await;
        let _ = self.event_tx.send(LocalServerEvent::StatusChanged(st.clone()));
        st
    }

    fn load_asset(&self, rel_path: &str) -> Option<(Vec<u8>, String)> {
        let clean = rel_path.trim_start_matches('/');
        if clean.is_empty()
            || clean.contains("..")
            || clean.contains('\\')
            || clean.contains('\0')
        {
            return None;
        }
        let disk_path = self.static_dir.join(clean);
        if let Ok(bytes) = std::fs::read(&disk_path) {
            return Some((bytes, mime_for_path(clean).to_string()));
        }
        if let Ok(guard) = self.asset_loader.read()
            && let Some(loader) = guard.as_ref()
        {
            return loader(clean);
        }
        None
    }

    fn verify_token(&self, query: &HashMap<String, String>, headers: &HashMap<String, String>) -> bool {
        let expected = self.current_pin();
        if expected.is_empty() {
            return false;
        }
        if let Some(q) = query.get("token")
            && constant_time_eq(q.trim().as_bytes(), expected.as_bytes())
        {
            return true;
        }
        if let Some(auth) = headers.get("authorization")
            && let Some(bearer) = auth
                .strip_prefix("Bearer ")
                .or_else(|| auth.strip_prefix("bearer "))
            && constant_time_eq(bearer.trim().as_bytes(), expected.as_bytes())
        {
            return true;
        }
        false
    }
}

struct ParsedRequest {
    method: String,
    path: String,
    query: HashMap<String, String>,
    headers: HashMap<String, String>,
    body: Vec<u8>,
}

async fn read_http_request(stream: &mut TcpStream) -> Option<ParsedRequest> {
    let mut buf = Vec::with_capacity(2048);
    let mut chunk = [0u8; 1024];
    let header_end = loop {
        let n = tokio::time::timeout(Duration::from_secs(5), stream.read(&mut chunk))
            .await
            .ok()?
            .ok()?;
        if n == 0 {
            return None;
        }
        buf.extend_from_slice(&chunk[..n]);
        if let Some(pos) = find_subsequence(&buf, b"\r\n\r\n") {
            break pos + 4;
        }
        if buf.len() > MAX_HEADER_BYTES {
            return None;
        }
    };

    let head_str = std::str::from_utf8(&buf[..header_end - 4]).ok()?;
    let mut lines = head_str.split("\r\n");
    let request_line = lines.next()?;
    let mut parts = request_line.split_whitespace();
    let method = parts.next()?.to_ascii_uppercase();
    let raw_target = parts.next()?;

    let mut headers = HashMap::new();
    for line in lines {
        if let Some((k, v)) = line.split_once(':') {
            headers.insert(k.trim().to_ascii_lowercase(), v.trim().to_string());
        }
    }

    let content_len = headers
        .get("content-length")
        .and_then(|v| v.parse::<usize>().ok())
        .unwrap_or(0);
    if content_len > MAX_BODY_BYTES {
        return None;
    }

    let mut body = buf[header_end..].to_vec();
    while body.len() < content_len {
        let remaining = content_len - body.len();
        let to_read = remaining.min(chunk.len());
        let n = tokio::time::timeout(Duration::from_secs(5), stream.read(&mut chunk[..to_read]))
            .await
            .ok()?
            .ok()?;
        if n == 0 {
            break;
        }
        body.extend_from_slice(&chunk[..n]);
    }
    body.truncate(content_len);

    let full_url = Url::parse(&format!("http://localhost{raw_target}")).ok()?;
    let path = full_url.path().to_string();
    let query = full_url
        .query_pairs()
        .map(|(k, v)| (k.into_owned(), v.into_owned()))
        .collect();

    Some(ParsedRequest {
        method,
        path,
        query,
        headers,
        body,
    })
}

async fn handle_connection(mgr: LocalServerManager, mut stream: TcpStream, peer: SocketAddr) {
    let Some(req) = read_http_request(&mut stream).await else {
        return;
    };

    let is_loopback = peer.ip().is_loopback();
    let token_ok = mgr.verify_token(&req.query, &req.headers);

    let is_ws_upgrade = req
        .headers
        .get("upgrade")
        .map(|v| v.eq_ignore_ascii_case("websocket"))
        .unwrap_or(false)
        && req.headers.contains_key("sec-websocket-key");

    if is_ws_upgrade && req.path == "/ws" {
        if !is_loopback && !token_ok {
            let _ = write_response(
                &mut stream,
                401,
                "Unauthorized",
                "application/json",
                b"{\"error\":\"PIN requerido\"}",
                None,
            )
            .await;
            return;
        }
        let ws_key = req.headers.get("sec-websocket-key").cloned().unwrap_or_default();
        let accept = derive_accept_key(ws_key.as_bytes());
        let resp = format!(
            "HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: {accept}\r\n\r\n"
        );
        if stream.write_all(resp.as_bytes()).await.is_err() {
            return;
        }
        let ws_stream = WebSocketStream::from_raw_socket(stream, Role::Server, None).await;
        handle_ws_client(mgr, ws_stream, token_ok).await;
        return;
    }

    if req.method == "OPTIONS" {
        let cors = if is_loopback {
            Some("http://127.0.0.1")
        } else {
            None
        };
        let _ = write_response(&mut stream, 204, "No Content", "text/plain", b"", cors).await;
        return;
    }

    match (req.method.as_str(), req.path.as_str()) {
        ("GET", "/health") => {
            let _ = write_response(
                &mut stream,
                200,
                "OK",
                "application/json; charset=utf-8",
                b"{\"ok\":true,\"app\":\"playzi\"}",
                None,
            )
            .await;
        }
        ("GET", "/api/now-playing") => {
            if !is_loopback && !token_ok {
                let _ = write_response(
                    &mut stream,
                    401,
                    "Unauthorized",
                    "application/json",
                    b"{\"error\":\"PIN requerido\"}",
                    None,
                )
                .await;
                return;
            }
            let body = serde_json::to_vec(&mgr.current_now_playing()).unwrap_or_else(|_| b"{}".to_vec());
            let cors = if is_loopback { Some("*") } else { None };
            let _ = write_response(
                &mut stream,
                200,
                "OK",
                "application/json; charset=utf-8",
                &body,
                cors,
            )
            .await;
        }
        ("GET", "/obs/overlay") => {
            if !is_loopback && !token_ok {
                let _ = write_response(&mut stream, 401, "Unauthorized", "text/plain", b"PIN requerido", None).await;
                return;
            }
            let _ = write_response(
                &mut stream,
                200,
                "OK",
                "text/html; charset=utf-8",
                OBS_OVERLAY_HTML.as_bytes(),
                None,
            )
            .await;
        }
        ("GET", "/obs/mascot") => {
            if !is_loopback && !token_ok {
                let _ = write_response(&mut stream, 401, "Unauthorized", "text/plain", b"PIN requerido", None).await;
                return;
            }
            let _ = write_response(
                &mut stream,
                200,
                "OK",
                "text/html; charset=utf-8",
                OBS_MASCOT_HTML.as_bytes(),
                None,
            )
            .await;
        }
        ("GET", "/obs/js/audio.js") => {
            let _ = write_response(
                &mut stream,
                200,
                "OK",
                "application/javascript; charset=utf-8",
                AUDIO_STUB_JS.as_bytes(),
                None,
            )
            .await;
        }
        ("GET", "/obs/js/mascot_rig.js") => {
            if let Some((bytes, mime)) = mgr.load_asset("js/player/mascot_rig.js") {
                let _ = write_response(&mut stream, 200, "OK", &mime, &bytes, None).await;
            } else {
                let _ = write_response(&mut stream, 404, "Not Found", "text/plain", b"mascot_rig.js not found", None).await;
            }
        }
        ("GET", p) if p.starts_with("/assets/mascot-rig/") => {
            let rel = p.trim_start_matches('/');
            if !(rel.ends_with(".json") || rel.ends_with(".png")) {
                let _ = write_response(&mut stream, 403, "Forbidden", "text/plain", b"Forbidden", None).await;
                return;
            }
            if let Some((bytes, mime)) = mgr.load_asset(rel) {
                let _ = write_response(&mut stream, 200, "OK", &mime, &bytes, None).await;
            } else {
                let _ = write_response(&mut stream, 404, "Not Found", "text/plain", b"Not Found", None).await;
            }
        }
        ("GET", "/remote") | ("GET", "/") => {
            let _ = write_response(
                &mut stream,
                200,
                "OK",
                "text/html; charset=utf-8",
                REMOTE_HTML.as_bytes(),
                None,
            )
            .await;
        }
        ("POST", "/api/remote/command") => {
            if !token_ok {
                let _ = write_response(
                    &mut stream,
                    401,
                    "Unauthorized",
                    "application/json",
                    b"{\"error\":\"PIN requerido\"}",
                    None,
                )
                .await;
                return;
            }
            match serde_json::from_slice::<RemoteCommand>(&req.body) {
                Ok(cmd) if is_allowed_remote_action(&cmd.action) => {
                    let _ = mgr.event_tx.send(LocalServerEvent::Command(cmd));
                    let _ = write_response(
                        &mut stream,
                        200,
                        "OK",
                        "application/json",
                        b"{\"ok\":true}",
                        None,
                    )
                    .await;
                }
                Ok(_) => {
                    let _ = write_response(
                        &mut stream,
                        400,
                        "Bad Request",
                        "application/json",
                        b"{\"error\":\"Accion no permitida\"}",
                        None,
                    )
                    .await;
                }
                Err(_) => {
                    let _ = write_response(
                        &mut stream,
                        400,
                        "Bad Request",
                        "application/json",
                        b"{\"error\":\"Payload JSON invalido\"}",
                        None,
                    )
                    .await;
                }
            }
        }
        ("GET", "/api/remote/search") => {
            if !token_ok {
                let _ = write_response(
                    &mut stream,
                    401,
                    "Unauthorized",
                    "application/json",
                    b"{\"error\":\"PIN requerido\"}",
                    None,
                )
                .await;
                return;
            }
            let q = req.query.get("q").map(String::as_str).unwrap_or("").trim();
            if q.is_empty() {
                let _ = write_response(
                    &mut stream,
                    200,
                    "OK",
                    "application/json",
                    b"{\"items\":[]}",
                    None,
                )
                .await;
                return;
            }
            match mgr.youtube.search(q, 8).await {
                Ok(items) => {
                    let payload = serde_json::to_vec(&json!({ "items": items }))
                        .unwrap_or_else(|_| b"{\"items\":[]}".to_vec());
                    let _ = write_response(
                        &mut stream,
                        200,
                        "OK",
                        "application/json; charset=utf-8",
                        &payload,
                        None,
                    )
                    .await;
                }
                Err(err) => {
                    let payload = serde_json::to_vec(&json!({ "error": err.to_string(), "items": [] }))
                        .unwrap_or_else(|_| b"{\"items\":[]}".to_vec());
                    let _ = write_response(
                        &mut stream,
                        502,
                        "Bad Gateway",
                        "application/json; charset=utf-8",
                        &payload,
                        None,
                    )
                    .await;
                }
            }
        }
        _ => {
            let _ = write_response(
                &mut stream,
                404,
                "Not Found",
                "application/json",
                b"{\"error\":\"Not Found\"}",
                None,
            )
            .await;
        }
    }
}

struct ClientGuard {
    counter: Arc<AtomicUsize>,
    event_tx: broadcast::Sender<LocalServerEvent>,
}

impl Drop for ClientGuard {
    fn drop(&mut self) {
        let remaining = self.counter.fetch_sub(1, Ordering::Relaxed).saturating_sub(1);
        let _ = self.event_tx.send(LocalServerEvent::ClientsChanged(remaining));
    }
}

async fn handle_ws_client(
    mgr: LocalServerManager,
    mut ws: WebSocketStream<TcpStream>,
    can_write: bool,
) {
    let count = mgr.connected_clients.fetch_add(1, Ordering::Relaxed) + 1;
    let _ = mgr.event_tx.send(LocalServerEvent::ClientsChanged(count));
    let _guard = ClientGuard {
        counter: mgr.connected_clients.clone(),
        event_tx: mgr.event_tx.clone(),
    };

    if let Ok(initial) = serde_json::to_string(&mgr.current_now_playing()) {
        let _ = ws.send(Message::Text(initial.into())).await;
    }

    let mut rx = mgr.ws_tx.subscribe();
    loop {
        tokio::select! {
            msg = rx.recv() => {
                match msg {
                    Ok(text) => {
                        if ws.send(Message::Text(text.into())).await.is_err() {
                            break;
                        }
                    }
                    Err(broadcast::error::RecvError::Lagged(_)) => continue,
                    Err(broadcast::error::RecvError::Closed) => break,
                }
            }
            incoming = ws.next() => {
                match incoming {
                    Some(Ok(Message::Ping(p))) => {
                        let _ = ws.send(Message::Pong(p)).await;
                    }
                    Some(Ok(Message::Text(txt))) if can_write => {
                        if let Ok(cmd) = serde_json::from_str::<RemoteCommand>(&txt)
                            && is_allowed_remote_action(&cmd.action)
                        {
                            let _ = mgr.event_tx.send(LocalServerEvent::Command(cmd));
                        }
                    }
                    Some(Ok(Message::Close(_))) | None | Some(Err(_)) => break,
                    _ => {}
                }
            }
        }
    }
}

async fn write_response(
    stream: &mut TcpStream,
    status: u16,
    reason: &str,
    content_type: &str,
    body: &[u8],
    cors_origin: Option<&str>,
) -> std::io::Result<()> {
    let mut head = format!(
        "HTTP/1.1 {status} {reason}\r\nContent-Type: {content_type}\r\nContent-Length: {}\r\nCache-Control: no-store\r\nConnection: close\r\n",
        body.len()
    );
    if let Some(origin) = cors_origin {
        head.push_str(&format!(
            "Access-Control-Allow-Origin: {origin}\r\nAccess-Control-Allow-Methods: GET, POST, OPTIONS\r\nAccess-Control-Allow-Headers: Authorization, Content-Type\r\n"
        ));
    }
    head.push_str("\r\n");
    stream.write_all(head.as_bytes()).await?;
    if !body.is_empty() {
        stream.write_all(body).await?;
    }
    stream.flush().await
}

fn is_allowed_remote_action(action: &str) -> bool {
    matches!(
        action,
        "toggle"
            | "play"
            | "pause"
            | "next"
            | "prev"
            | "seek"
            | "volume"
            | "mute"
            | "playIndex"
            | "queueAdd"
            | "react"
    )
}

fn generate_pin() -> String {
    let bytes = Uuid::new_v4().into_bytes();
    let n = u32::from_le_bytes([bytes[0], bytes[1], bytes[2], bytes[3]]);
    let code = 100_000 + (n % 900_000);
    format!("{code:06}")
}

fn constant_time_eq(a: &[u8], b: &[u8]) -> bool {
    if a.len() != b.len() {
        return false;
    }
    let mut diff = 0u8;
    for (x, y) in a.iter().zip(b.iter()) {
        diff |= x ^ y;
    }
    diff == 0
}

fn find_subsequence(haystack: &[u8], needle: &[u8]) -> Option<usize> {
    haystack
        .windows(needle.len())
        .position(|window| window == needle)
}

fn mime_for_path(path: &str) -> &'static str {
    if path.ends_with(".js") {
        "application/javascript; charset=utf-8"
    } else if path.ends_with(".json") {
        "application/json; charset=utf-8"
    } else if path.ends_with(".png") {
        "image/png"
    } else if path.ends_with(".svg") {
        "image/svg+xml"
    } else if path.ends_with(".css") {
        "text/css; charset=utf-8"
    } else {
        "application/octet-stream"
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::config::ConfigUpdate;
    use tempfile::TempDir;

    #[tokio::test]
    async fn local_server_serves_now_playing_and_enforces_pin_on_write() {
        let dir = TempDir::new().unwrap();
        let cfg = ConfigStore::load_from_root(dir.path());
        cfg.update(ConfigUpdate {
            local_server_enabled: Some(true),
            local_server_port: Some(48421),
            local_server_lan_enabled: Some(false),
            ..Default::default()
        })
        .unwrap();

        let yt = YouTubeClient::new().unwrap();
        let mgr = LocalServerManager::new(cfg.clone(), yt);
        let st = mgr.sync_with_config().await;
        assert!(st.running, "server should start: {}", st.last_error);
        assert_eq!(st.pin.len(), 6);

        mgr.update_now_playing(NowPlayingSnapshot {
            active: true,
            title: "Test Track".into(),
            artist: "Playzi".into(),
            progress: 12.5,
            duration: 180.0,
            paused: false,
            ..Default::default()
        });

        let client = reqwest::Client::new();
        // Loopback GET /api/now-playing works without token
        let np: Value = client
            .get(&st.now_playing_url)
            .send()
            .await
            .unwrap()
            .json()
            .await
            .unwrap();
        assert_eq!(np["title"], "Test Track");
        assert_eq!(np["artist"], "Playzi");

        // POST /api/remote/command without token MUST be 401
        let unauth = client
            .post(format!("http://127.0.0.1:{}/api/remote/command", st.port))
            .json(&json!({ "action": "toggle" }))
            .send()
            .await
            .unwrap();
        assert_eq!(unauth.status().as_u16(), 401);

        // POST /api/remote/command with valid Bearer PIN succeeds and emits event
        let mut rx = mgr.subscribe();
        let ok = client
            .post(format!("http://127.0.0.1:{}/api/remote/command", st.port))
            .bearer_auth(&st.pin)
            .json(&json!({ "action": "toggle" }))
            .send()
            .await
            .unwrap();
        assert_eq!(ok.status().as_u16(), 200);

        let ev = tokio::time::timeout(Duration::from_secs(2), rx.recv())
            .await
            .unwrap()
            .unwrap();
        match ev {
            LocalServerEvent::Command(cmd) => assert_eq!(cmd.action, "toggle"),
            other => panic!("unexpected event: {other:?}"),
        }

        // Disable server cleanly
        cfg.update(ConfigUpdate {
            local_server_enabled: Some(false),
            ..Default::default()
        })
        .unwrap();
        let stopped = mgr.sync_with_config().await;
        assert!(!stopped.running);
    }
}
