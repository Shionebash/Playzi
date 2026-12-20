//! Playzi Connect v2 domain types, permissions, idempotency cache, sanitized transfer descriptors,
//! and optional lightweight UDP LAN discovery.

use std::collections::{HashMap, VecDeque};
use std::net::{IpAddr, Ipv4Addr, SocketAddr};
use std::sync::{Arc, RwLock};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use tokio::net::UdpSocket;
use tokio::sync::watch;
use uuid::Uuid;

use crate::local_server::{NowPlayingSnapshot, is_allowed_remote_action};
use crate::youtube::extract_video_id;

pub const DEFAULT_DISCOVERY_PORT: u16 = 38422;
pub const DISCOVERY_MAGIC: &str = "playzi-connect-v2";
pub const DISCOVERY_PROTOCOL_VERSION: u8 = 2;
const MAX_DISCOVERY_PACKET_BYTES: usize = 512;
const DISCOVERY_ANNOUNCE_INTERVAL_SECS: u64 = 10;
const DISCOVERY_PEER_TTL_SECS: u64 = 35;

pub const DEFAULT_COMMAND_CACHE_CAPACITY: usize = 512;
pub const DEFAULT_COMMAND_CACHE_TTL_SECS: u64 = 600;
const MAX_COMMAND_ID_LEN: usize = 128;

pub fn now_unix_secs() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0)
}

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum DeviceRole {
    Viewer,
    Contributor,
    #[default]
    Controller,
}

impl DeviceRole {
    pub fn parse(raw: &str) -> Option<Self> {
        match raw.trim().to_ascii_lowercase().as_str() {
            "viewer" => Some(Self::Viewer),
            "contributor" => Some(Self::Contributor),
            "controller" => Some(Self::Controller),
            _ => None,
        }
    }

    pub fn as_str(self) -> &'static str {
        match self {
            Self::Viewer => "viewer",
            Self::Contributor => "contributor",
            Self::Controller => "controller",
        }
    }

    pub fn allows_remote_action(self, action: &str) -> bool {
        match self {
            Self::Viewer => false,
            Self::Contributor => matches!(action, "queueAdd" | "react"),
            Self::Controller => is_allowed_remote_action(action),
        }
    }

    pub fn allows_transfer(self) -> bool {
        matches!(self, Self::Controller)
    }
}

pub fn sha256_hex(input: &str) -> String {
    let mut hasher = Sha256::new();
    hasher.update(input.as_bytes());
    hex::encode(hasher.finalize())
}

pub fn generate_device_token() -> String {
    format!("pzc_{}{}", Uuid::new_v4().simple(), Uuid::new_v4().simple())
}

pub fn generate_poll_secret() -> String {
    format!("{}{}", Uuid::new_v4().simple(), Uuid::new_v4().simple())
}

pub fn sanitize_device_name(raw: &str) -> String {
    let cleaned: String = raw
        .chars()
        .map(|c| if c.is_control() { ' ' } else { c })
        .collect::<String>()
        .split_whitespace()
        .collect::<Vec<_>>()
        .join(" ");
    let trimmed = cleaned.trim();
    if trimmed.is_empty() {
        return "Dispositivo móvil".to_string();
    }
    trimmed.chars().take(64).collect()
}

pub fn sanitize_device_id(raw: Option<&str>) -> String {
    if let Some(candidate) = raw.map(str::trim)
        && candidate.len() >= 4
        && candidate.len() <= 64
        && candidate
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_')
    {
        return candidate.to_string();
    }
    format!("dev-{}", Uuid::new_v4())
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PairedDevicePublic {
    pub device_id: String,
    pub name: String,
    pub role: DeviceRole,
    pub created_at: String,
    pub last_seen: String,
    pub revoked_at: Option<String>,
    pub revoked: bool,
    pub connected: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PendingPairingPublic {
    pub request_id: String,
    pub device_id: String,
    pub name: String,
    pub requested_role: DeviceRole,
    pub peer_ip: String,
    pub created_at_unix: u64,
    pub expires_at_unix: u64,
}

/// Bounded LRU + TTL cache of processed `command_id` values scoped per device/principal.
pub struct CommandIdCache {
    capacity: usize,
    ttl: Duration,
    order: VecDeque<String>,
    entries: HashMap<String, (Instant, u64)>,
}

impl Default for CommandIdCache {
    fn default() -> Self {
        Self::new(
            DEFAULT_COMMAND_CACHE_CAPACITY,
            Duration::from_secs(DEFAULT_COMMAND_CACHE_TTL_SECS),
        )
    }
}

impl CommandIdCache {
    pub fn new(capacity: usize, ttl: Duration) -> Self {
        Self {
            capacity: capacity.max(1),
            ttl,
            order: VecDeque::new(),
            entries: HashMap::new(),
        }
    }

    fn normalize_key(scope: &str, command_id: &str) -> Option<String> {
        let id = command_id.trim();
        if id.is_empty() || id.len() > MAX_COMMAND_ID_LEN {
            return None;
        }
        Some(format!("{scope}:{id}"))
    }

    fn prune_expired(&mut self, now: Instant) {
        while let Some(front) = self.order.front() {
            let expired = self
                .entries
                .get(front)
                .map(|(ts, _)| now.saturating_duration_since(*ts) >= self.ttl)
                .unwrap_or(true);
            if expired {
                if let Some(removed) = self.order.pop_front() {
                    self.entries.remove(&removed);
                }
            } else {
                break;
            }
        }
    }

    /// Returns `Some(revision)` if `command_id` was already processed within TTL for `scope`.
    pub fn check_or_prune(&mut self, scope: &str, command_id: &str) -> Option<u64> {
        let key = Self::normalize_key(scope, command_id)?;
        let now = Instant::now();
        self.prune_expired(now);
        if let Some((ts, rev)) = self.entries.get_mut(&key) {
            if now.saturating_duration_since(*ts) < self.ttl {
                let rev = *rev;
                *ts = now;
                self.order.retain(|k| k != &key);
                self.order.push_back(key);
                return Some(rev);
            }
            self.entries.remove(&key);
            self.order.retain(|k| k != &key);
        }
        None
    }

    pub fn record(&mut self, scope: &str, command_id: &str, revision: u64) {
        let Some(key) = Self::normalize_key(scope, command_id) else {
            return;
        };
        let now = Instant::now();
        self.prune_expired(now);
        if self.entries.contains_key(&key) {
            self.order.retain(|k| k != &key);
        }
        while self.entries.len() >= self.capacity {
            if let Some(oldest) = self.order.pop_front() {
                self.entries.remove(&oldest);
            } else {
                break;
            }
        }
        self.order.push_back(key.clone());
        self.entries.insert(key, (now, revision));
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum TransferPhase {
    Prepared,
    Confirmed,
    Aborted,
    Expired,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct TransferQueueEntry {
    pub video_id: String,
    pub public_url: String,
    pub title: String,
    pub artist: String,
    pub thumb_url: String,
    pub duration_secs: f64,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct TransferSessionDescriptor {
    pub video_id: String,
    pub public_url: String,
    pub title: String,
    pub artist: String,
    pub thumb_url: String,
    pub position_secs: f64,
    pub duration_secs: f64,
    pub playback_rate: f64,
    pub audio_only: bool,
    pub shuffle: bool,
    pub repeat: String,
    pub queue_index: usize,
    pub queue: Vec<TransferQueueEntry>,
}

pub fn sanitize_public_youtube_id(raw: &str) -> Option<String> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return None;
    }
    if trimmed.len() == 11
        && trimmed
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_')
    {
        return Some(trimmed.to_string());
    }
    extract_video_id(trimmed)
}

pub fn sanitize_public_thumb_url(raw: &str, video_id: &str) -> String {
    let trimmed = raw.trim();
    let lower = trimmed.to_ascii_lowercase();
    let is_http = lower.starts_with("https://") || lower.starts_with("http://");
    let has_forbidden_host = lower.contains("googlevideo.com")
        || lower.contains("playzi-thumb.localhost")
        || lower.contains("127.0.0.1")
        || lower.contains("localhost");
    let has_sensitive_query = lower.contains("token=")
        || lower.contains("sig=")
        || lower.contains("signature=")
        || lower.contains("cookie")
        || lower.contains("auth=")
        || lower.contains("pin=")
        || lower.contains("sapisid");

    if is_http && !has_forbidden_host && !has_sensitive_query {
        return trimmed.to_string();
    }
    if let Some(id) = sanitize_public_youtube_id(video_id) {
        return format!("https://i.ytimg.com/vi/{id}/hqdefault.jpg");
    }
    String::new()
}

/// Builds a sanitized transfer descriptor containing only public identifiers and playback state.
/// Never includes cookies, tokens, local filesystem paths, or signed stream URLs.
pub fn build_sanitized_transfer_descriptor(
    snap: &NowPlayingSnapshot,
) -> Option<TransferSessionDescriptor> {
    if !snap.active {
        return None;
    }
    let video_id = sanitize_public_youtube_id(&snap.video_id)?;
    let public_url = format!("https://www.youtube.com/watch?v={video_id}");
    let thumb_url = sanitize_public_thumb_url(&snap.thumb_url, &video_id);
    let duration_secs = if snap.duration.is_finite() && snap.duration > 0.0 {
        snap.duration
    } else {
        0.0
    };
    let mut position_secs = if snap.progress.is_finite() && snap.progress > 0.0 {
        snap.progress
    } else {
        0.0
    };
    if duration_secs > 0.0 {
        position_secs = position_secs.min(duration_secs);
    }
    let playback_rate = if snap.playback_rate.is_finite() && snap.playback_rate > 0.0 {
        snap.playback_rate.clamp(0.25, 4.0)
    } else {
        1.0
    };
    let repeat = match snap.repeat.trim().to_ascii_lowercase().as_str() {
        "one" => "one",
        "all" => "all",
        _ => "none",
    }
    .to_string();

    let mut queue = Vec::with_capacity(snap.queue.len());
    let mut mapped_index = 0usize;
    for (orig_idx, item) in snap.queue.iter().enumerate() {
        let Some(qid) = sanitize_public_youtube_id(&item.video_id) else {
            continue;
        };
        if orig_idx == snap.queue_index {
            mapped_index = queue.len();
        }
        queue.push(TransferQueueEntry {
            public_url: format!("https://www.youtube.com/watch?v={qid}"),
            thumb_url: sanitize_public_thumb_url(&item.thumb_url, &qid),
            video_id: qid,
            title: item.title.clone(),
            artist: item.artist.clone(),
            duration_secs: if item.duration.is_finite() && item.duration > 0.0 {
                item.duration
            } else {
                0.0
            },
        });
    }

    if queue.is_empty() {
        queue.push(TransferQueueEntry {
            video_id: video_id.clone(),
            public_url: public_url.clone(),
            title: snap.title.clone(),
            artist: snap.artist.clone(),
            thumb_url: thumb_url.clone(),
            duration_secs,
        });
        mapped_index = 0;
    } else if mapped_index >= queue.len() {
        mapped_index = 0;
    }

    Some(TransferSessionDescriptor {
        video_id,
        public_url,
        title: snap.title.clone(),
        artist: snap.artist.clone(),
        thumb_url,
        position_secs,
        duration_secs,
        playback_rate,
        audio_only: snap.audio_only,
        shuffle: snap.shuffle,
        repeat,
        queue_index: mapped_index,
        queue,
    })
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct DiscoveredLanPeer {
    pub instance_id: String,
    pub name: String,
    pub host: String,
    pub port: u16,
    pub url: String,
    pub protocol: u8,
    pub last_seen_unix: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct LanDiscoveryPacket {
    pub magic: String,
    pub kind: String,
    pub instance_id: String,
    pub name: String,
    pub port: u16,
    pub protocol: u8,
}

pub fn encode_discovery_packet(packet: &LanDiscoveryPacket) -> Option<Vec<u8>> {
    if packet.magic != DISCOVERY_MAGIC || packet.port == 0 {
        return None;
    }
    let bytes = serde_json::to_vec(packet).ok()?;
    if bytes.len() > MAX_DISCOVERY_PACKET_BYTES {
        return None;
    }
    Some(bytes)
}

pub fn decode_discovery_packet(bytes: &[u8]) -> Option<LanDiscoveryPacket> {
    if bytes.is_empty() || bytes.len() > MAX_DISCOVERY_PACKET_BYTES {
        return None;
    }
    let packet: LanDiscoveryPacket = serde_json::from_slice(bytes).ok()?;
    if packet.magic != DISCOVERY_MAGIC {
        return None;
    }
    if packet.kind != "announce" && packet.kind != "probe" {
        return None;
    }
    if packet.instance_id.trim().is_empty() || packet.instance_id.len() > 64 {
        return None;
    }
    if packet.kind == "announce" && packet.port == 0 {
        return None;
    }
    Some(LanDiscoveryPacket {
        name: sanitize_device_name(&packet.name),
        ..packet
    })
}

#[derive(Clone)]
pub struct LanDiscoveryHandle {
    instance_id: String,
    name: String,
    discovery_port: u16,
    socket: Arc<UdpSocket>,
    peers: Arc<RwLock<HashMap<String, DiscoveredLanPeer>>>,
    shutdown_tx: watch::Sender<bool>,
}

impl LanDiscoveryHandle {
    pub async fn start(
        instance_id: String,
        name: String,
        http_port: u16,
        discovery_port: u16,
    ) -> std::io::Result<Self> {
        let bind_addr = SocketAddr::new(IpAddr::V4(Ipv4Addr::UNSPECIFIED), discovery_port);
        let socket = UdpSocket::bind(bind_addr).await?;
        let _ = socket.set_broadcast(true);
        let socket = Arc::new(socket);
        let peers: Arc<RwLock<HashMap<String, DiscoveredLanPeer>>> =
            Arc::new(RwLock::new(HashMap::new()));
        let (shutdown_tx, mut shutdown_rx) = watch::channel(false);

        let handle = Self {
            instance_id: instance_id.clone(),
            name: sanitize_device_name(&name),
            discovery_port,
            socket: socket.clone(),
            peers: peers.clone(),
            shutdown_tx,
        };

        let announce_bytes = encode_discovery_packet(&LanDiscoveryPacket {
            magic: DISCOVERY_MAGIC.to_string(),
            kind: "announce".to_string(),
            instance_id: instance_id.clone(),
            name: handle.name.clone(),
            port: http_port,
            protocol: DISCOVERY_PROTOCOL_VERSION,
        });

        let task_socket = socket.clone();
        let task_peers = peers.clone();
        let task_id = instance_id;
        let broadcast_target =
            SocketAddr::new(IpAddr::V4(Ipv4Addr::BROADCAST), discovery_port);

        tokio::spawn(async move {
            if let Some(ref payload) = announce_bytes {
                let _ = task_socket.send_to(payload, broadcast_target).await;
            }
            let mut ticker =
                tokio::time::interval(Duration::from_secs(DISCOVERY_ANNOUNCE_INTERVAL_SECS));
            ticker.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Skip);
            let mut buf = [0u8; MAX_DISCOVERY_PACKET_BYTES + 64];

            loop {
                tokio::select! {
                    _ = shutdown_rx.changed() => {
                        if *shutdown_rx.borrow() {
                            break;
                        }
                    }
                    _ = ticker.tick() => {
                        prune_stale_peers(&task_peers);
                        if let Some(ref payload) = announce_bytes {
                            let _ = task_socket.send_to(payload, broadcast_target).await;
                        }
                    }
                    recv = task_socket.recv_from(&mut buf) => {
                        let Ok((len, src)) = recv else {
                            continue;
                        };
                        let Some(packet) = decode_discovery_packet(&buf[..len]) else {
                            continue;
                        };
                        if packet.instance_id == task_id {
                            continue;
                        }
                        if packet.kind == "probe" {
                            if let Some(ref payload) = announce_bytes {
                                let _ = task_socket.send_to(payload, src).await;
                            }
                        } else if packet.kind == "announce" {
                            let host = src.ip().to_string();
                            let url = format!("http://{host}:{}", packet.port);
                            let peer = DiscoveredLanPeer {
                                instance_id: packet.instance_id.clone(),
                                name: packet.name,
                                host,
                                port: packet.port,
                                url,
                                protocol: packet.protocol,
                                last_seen_unix: now_unix_secs(),
                            };
                            if let Ok(mut guard) = task_peers.write() {
                                guard.insert(packet.instance_id, peer);
                            }
                        }
                    }
                }
            }
        });

        Ok(handle)
    }

    pub async fn scan_now(&self) {
        let Some(payload) = encode_discovery_packet(&LanDiscoveryPacket {
            magic: DISCOVERY_MAGIC.to_string(),
            kind: "probe".to_string(),
            instance_id: self.instance_id.clone(),
            name: self.name.clone(),
            port: self.discovery_port,
            protocol: DISCOVERY_PROTOCOL_VERSION,
        }) else {
            return;
        };
        let target = SocketAddr::new(IpAddr::V4(Ipv4Addr::BROADCAST), self.discovery_port);
        let _ = self.socket.send_to(&payload, target).await;
    }

    pub fn list_peers(&self) -> Vec<DiscoveredLanPeer> {
        prune_stale_peers(&self.peers);
        let mut out: Vec<DiscoveredLanPeer> = self
            .peers
            .read()
            .map(|g| g.values().cloned().collect())
            .unwrap_or_default();
        out.sort_by(|a, b| a.name.cmp(&b.name).then_with(|| a.host.cmp(&b.host)));
        out
    }

    pub fn stop(&self) {
        let _ = self.shutdown_tx.send(true);
    }
}

fn prune_stale_peers(peers: &Arc<RwLock<HashMap<String, DiscoveredLanPeer>>>) {
    let cutoff = now_unix_secs().saturating_sub(DISCOVERY_PEER_TTL_SECS);
    if let Ok(mut guard) = peers.write() {
        guard.retain(|_, p| p.last_seen_unix >= cutoff);
    }
}

pub fn validate_lan_peer_base_url(raw_peer_url: &str) -> Result<String, String> {
    let parsed_peer = url::Url::parse(raw_peer_url.trim())
        .map_err(|_| "URL del equipo origen inválida".to_string())?;
    if parsed_peer.scheme() != "http" && parsed_peer.scheme() != "https" {
        return Err("Solo se permiten direcciones HTTP/HTTPS en LAN".into());
    }
    let host_str = parsed_peer
        .host_str()
        .ok_or_else(|| "Host del equipo origen inválido".to_string())?;
    let is_local_or_lan = host_str.eq_ignore_ascii_case("localhost")
        || host_str.ends_with(".local")
        || host_str
            .parse::<IpAddr>()
            .map(|ip| match ip {
                IpAddr::V4(v4) => v4.is_loopback() || v4.is_private() || v4.is_link_local(),
                IpAddr::V6(v6) => v6.is_loopback() || v6.is_unique_local(),
            })
            .unwrap_or(false);
    if !is_local_or_lan {
        return Err(
            "Por seguridad, solo se permite transferir desde equipos en red local o loopback"
                .into(),
        );
    }
    Ok(format!(
        "{}://{}{}",
        parsed_peer.scheme(),
        host_str,
        parsed_peer
            .port()
            .map(|p| format!(":{p}"))
            .unwrap_or_default()
    ))
}

pub async fn prepare_remote_transfer(
    peer_base_url: &str,
    token: &str,
) -> Result<(String, TransferSessionDescriptor), String> {
    let http = reqwest::Client::builder()
        .timeout(Duration::from_secs(10))
        .build()
        .map_err(|e| format!("No se pudo crear cliente HTTP: {e}"))?;
    let resp = http
        .post(format!("{peer_base_url}/api/connect/transfer/prepare"))
        .bearer_auth(token)
        .send()
        .await
        .map_err(|e| format!("No se pudo conectar con el equipo origen: {e}"))?;
    let status = resp.status();
    let json_val: serde_json::Value = resp
        .json()
        .await
        .map_err(|_| "Respuesta inválida del equipo origen".to_string())?;
    if !status.is_success() {
        let msg = json_val
            .get("error")
            .and_then(serde_json::Value::as_str)
            .unwrap_or("El equipo origen rechazó la transferencia");
        return Err(msg.to_string());
    }
    let transfer_id = json_val
        .get("transferId")
        .and_then(serde_json::Value::as_str)
        .ok_or_else(|| "transferId ausente en respuesta".to_string())?
        .to_string();
    let session: TransferSessionDescriptor = serde_json::from_value(
        json_val
            .get("session")
            .cloned()
            .ok_or_else(|| "Descriptor de sesión ausente".to_string())?,
    )
    .map_err(|e| format!("Descriptor de sesión inválido: {e}"))?;
    Ok((transfer_id, session))
}

pub async fn confirm_remote_transfer(
    peer_base_url: &str,
    token: &str,
    transfer_id: &str,
) -> Result<(), String> {
    let http = reqwest::Client::builder()
        .timeout(Duration::from_secs(10))
        .build()
        .map_err(|e| format!("No se pudo crear cliente HTTP: {e}"))?;
    let resp = http
        .post(format!("{peer_base_url}/api/connect/transfer/confirm"))
        .bearer_auth(token)
        .json(&serde_json::json!({ "transferId": transfer_id }))
        .send()
        .await
        .map_err(|e| format!("Fuente preparada localmente, pero falló confirmar en origen: {e}"))?;
    if !resp.status().is_success() {
        return Err("El equipo origen no confirmó la pausa tras preparar la fuente".into());
    }
    Ok(())
}

pub async fn abort_remote_transfer(
    peer_base_url: &str,
    token: &str,
    transfer_id: &str,
    reason: &str,
) {
    if let Ok(http) = reqwest::Client::builder()
        .timeout(Duration::from_secs(5))
        .build()
    {
        let _ = http
            .post(format!("{peer_base_url}/api/connect/transfer/abort"))
            .bearer_auth(token)
            .json(&serde_json::json!({ "transferId": transfer_id, "reason": reason }))
            .send()
            .await;
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::local_server::RemoteQueueItem;

    #[test]
    fn device_role_permission_matrix() {
        assert!(!DeviceRole::Viewer.allows_remote_action("toggle"));
        assert!(!DeviceRole::Viewer.allows_remote_action("queueAdd"));
        assert!(!DeviceRole::Viewer.allows_remote_action("react"));
        assert!(!DeviceRole::Viewer.allows_transfer());

        assert!(DeviceRole::Contributor.allows_remote_action("queueAdd"));
        assert!(DeviceRole::Contributor.allows_remote_action("react"));
        assert!(!DeviceRole::Contributor.allows_remote_action("toggle"));
        assert!(!DeviceRole::Contributor.allows_remote_action("next"));
        assert!(!DeviceRole::Contributor.allows_remote_action("seek"));
        assert!(!DeviceRole::Contributor.allows_transfer());

        assert!(DeviceRole::Controller.allows_remote_action("toggle"));
        assert!(DeviceRole::Controller.allows_remote_action("queueAdd"));
        assert!(DeviceRole::Controller.allows_remote_action("playIndex"));
        assert!(!DeviceRole::Controller.allows_remote_action("eval"));
        assert!(DeviceRole::Controller.allows_transfer());
    }

    #[test]
    fn command_id_cache_deduplicates_and_evicts_lru() {
        let mut cache = CommandIdCache::new(2, Duration::from_secs(60));
        assert_eq!(cache.check_or_prune("dev-a", "cmd-1"), None);
        cache.record("dev-a", "cmd-1", 10);
        cache.record("dev-a", "cmd-2", 11);
        assert_eq!(cache.check_or_prune("dev-a", "cmd-1"), Some(10));
        // Scope isolation
        assert_eq!(cache.check_or_prune("dev-b", "cmd-1"), None);
        // Inserting cmd-3 evicts cmd-2 (LRU because cmd-1 was touched)
        cache.record("dev-a", "cmd-3", 12);
        assert_eq!(cache.check_or_prune("dev-a", "cmd-1"), Some(10));
        assert_eq!(cache.check_or_prune("dev-a", "cmd-2"), None);
        assert_eq!(cache.check_or_prune("dev-a", "cmd-3"), Some(12));
    }

    #[test]
    fn transfer_descriptor_sanitizes_sensitive_urls_and_fields() {
        let snap = NowPlayingSnapshot {
            active: true,
            title: "Midnight Groove".into(),
            artist: "Playzi Band".into(),
            video_id: "dQw4w9WgXcQ".into(),
            thumb_url: "https://rr3---sn-abc.googlevideo.com/videoplayback?sig=SECRET&token=TOK".into(),
            progress: 45.5,
            duration: 180.0,
            playback_rate: 1.25,
            audio_only: true,
            shuffle: true,
            repeat: "all".into(),
            queue_index: 1,
            queue: vec![
                RemoteQueueItem {
                    index: 0,
                    title: "Local File".into(),
                    artist: "Local".into(),
                    video_id: "C:\\Users\\Alice\\song.opus".into(),
                    thumb_url: "http://playzi-thumb.localhost/abc".into(),
                    duration: 120.0,
                },
                RemoteQueueItem {
                    index: 1,
                    title: "Midnight Groove".into(),
                    artist: "Playzi Band".into(),
                    video_id: "dQw4w9WgXcQ".into(),
                    thumb_url: "https://example.com/thumb.jpg?token=secret123".into(),
                    duration: 180.0,
                },
            ],
            ..Default::default()
        };

        let desc = build_sanitized_transfer_descriptor(&snap).unwrap();
        let json_str = serde_json::to_string(&desc).unwrap();
        assert_eq!(desc.video_id, "dQw4w9WgXcQ");
        assert_eq!(desc.public_url, "https://www.youtube.com/watch?v=dQw4w9WgXcQ");
        assert_eq!(desc.thumb_url, "https://i.ytimg.com/vi/dQw4w9WgXcQ/hqdefault.jpg");
        assert_eq!(desc.queue.len(), 1);
        assert_eq!(desc.queue_index, 0);
        assert_eq!(desc.playback_rate, 1.25);
        assert!(desc.audio_only);
        assert!(desc.shuffle);
        assert_eq!(desc.repeat, "all");
        assert!(!json_str.contains("googlevideo.com"));
        assert!(!json_str.contains("SECRET"));
        assert!(!json_str.contains("secret123"));
        assert!(!json_str.contains("Alice"));
        assert!(!json_str.contains("playzi-thumb.localhost"));
    }

    #[test]
    fn discovery_packet_roundtrip_and_validation() {
        let pkt = LanDiscoveryPacket {
            magic: DISCOVERY_MAGIC.to_string(),
            kind: "announce".to_string(),
            instance_id: "inst-1234".to_string(),
            name: "Playzi PC\nSala".to_string(),
            port: 38421,
            protocol: DISCOVERY_PROTOCOL_VERSION,
        };
        let encoded = encode_discovery_packet(&pkt).unwrap();
        let text = String::from_utf8(encoded.clone()).unwrap();
        assert!(!text.contains("pin"));
        assert!(!text.contains("token"));
        assert!(!text.contains("cookie"));

        let decoded = decode_discovery_packet(&encoded).unwrap();
        assert_eq!(decoded.port, 38421);
        assert_eq!(decoded.name, "Playzi PC Sala");

        let mut bad = pkt.clone();
        bad.magic = "other-app".into();
        assert!(encode_discovery_packet(&bad).is_none());
        assert!(decode_discovery_packet(b"{\"magic\":\"bad\"}").is_none());
    }

    #[tokio::test]
    async fn discovery_udp_probe_and_announce_on_loopback() {
        let port = 48432;
        let handle = LanDiscoveryHandle::start(
            "inst-server".into(),
            "Playzi Host".into(),
            38421,
            port,
        )
        .await
        .unwrap();

        let probe_sock = UdpSocket::bind(SocketAddr::new(IpAddr::V4(Ipv4Addr::LOCALHOST), 0))
            .await
            .unwrap();
        let probe = encode_discovery_packet(&LanDiscoveryPacket {
            magic: DISCOVERY_MAGIC.to_string(),
            kind: "probe".to_string(),
            instance_id: "inst-client".to_string(),
            name: "Playzi Client".to_string(),
            port: 38499,
            protocol: DISCOVERY_PROTOCOL_VERSION,
        })
        .unwrap();
        probe_sock
            .send_to(&probe, SocketAddr::new(IpAddr::V4(Ipv4Addr::LOCALHOST), port))
            .await
            .unwrap();

        let mut buf = [0u8; 512];
        let (len, _) = tokio::time::timeout(Duration::from_secs(2), probe_sock.recv_from(&mut buf))
            .await
            .unwrap()
            .unwrap();
        let reply = decode_discovery_packet(&buf[..len]).unwrap();
        assert_eq!(reply.kind, "announce");
        assert_eq!(reply.instance_id, "inst-server");
        assert_eq!(reply.port, 38421);

        // Send an announce from the client and confirm server tracks the peer
        let ann = encode_discovery_packet(&LanDiscoveryPacket {
            magic: DISCOVERY_MAGIC.to_string(),
            kind: "announce".to_string(),
            instance_id: "inst-client".to_string(),
            name: "Playzi Client".to_string(),
            port: 38499,
            protocol: DISCOVERY_PROTOCOL_VERSION,
        })
        .unwrap();
        probe_sock
            .send_to(&ann, SocketAddr::new(IpAddr::V4(Ipv4Addr::LOCALHOST), port))
            .await
            .unwrap();
        tokio::time::sleep(Duration::from_millis(80)).await;
        let peers = handle.list_peers();
        assert_eq!(peers.len(), 1);
        assert_eq!(peers[0].instance_id, "inst-client");
        assert_eq!(peers[0].port, 38499);

        handle.stop();
    }
}
