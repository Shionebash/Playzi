use std::collections::HashMap;
use std::net::{IpAddr, Ipv4Addr, SocketAddr};
use std::path::PathBuf;
use std::sync::atomic::{AtomicU64, AtomicUsize, Ordering};
use std::sync::{Arc, RwLock};
use std::time::{Duration, Instant};

use futures_util::{SinkExt, StreamExt};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::{TcpListener, TcpStream};
use tokio::sync::{Mutex, broadcast, watch};
use tokio_tungstenite::WebSocketStream;
use tokio_tungstenite::tungstenite::Message;
use tokio_tungstenite::tungstenite::handshake::derive_accept_key;
use tokio_tungstenite::tungstenite::protocol::frame::coding::CloseCode;
use tokio_tungstenite::tungstenite::protocol::{CloseFrame, Role};
use url::Url;
use uuid::Uuid;

use crate::config::ConfigStore;
use crate::connect::{
    CommandIdCache, DEFAULT_DISCOVERY_PORT, DeviceRole, DiscoveredLanPeer, LanDiscoveryHandle,
    PairedDevicePublic, PendingPairingPublic, TransferPhase, build_sanitized_transfer_descriptor,
    generate_device_token, generate_poll_secret, now_unix_secs, sanitize_device_id,
    sanitize_device_name, sha256_hex,
};
use crate::db::PlayziDb;
use crate::local_server_pages::{AUDIO_STUB_JS, OBS_MASCOT_HTML, OBS_OVERLAY_HTML, REMOTE_HTML};
use crate::party::detect_lan_ip;
use crate::playback_session::DEFAULT_PROFILE_ID;
use crate::state::StateStore;
use crate::youtube::YouTubeClient;

const MAX_HEADER_BYTES: usize = 16 * 1024;
const MAX_BODY_BYTES: usize = 64 * 1024;
const MAX_PENDING_PAIRINGS: usize = 16;
const PAIRING_TTL_SECS: u64 = 120;
const TRANSFER_TTL_SECS: u64 = 60;
const LAST_SEEN_TOUCH_INTERVAL_SECS: u64 = 30;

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
    #[serde(default)]
    pub queue_revision: u64,
    #[serde(default)]
    pub playback_rate: f64,
    #[serde(default)]
    pub audio_only: bool,
    #[serde(default)]
    pub shuffle: bool,
    #[serde(default)]
    pub repeat: String,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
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
    #[serde(default)]
    pub command_id: Option<String>,
    #[serde(default)]
    pub expected_revision: Option<u64>,
    #[serde(default)]
    pub source_device_id: Option<String>,
    #[serde(default)]
    pub source_device_name: Option<String>,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LocalServerStatus {
    pub enabled: bool,
    pub running: bool,
    pub lan_enabled: bool,
    #[serde(default)]
    pub discovery_enabled: bool,
    #[serde(default)]
    pub discovery_active: bool,
    pub port: u16,
    pub bind_addr: String,
    pub lan_ip: String,
    pub pin: String,
    pub obs_overlay_url: String,
    pub obs_mascot_url: String,
    pub now_playing_url: String,
    pub remote_url: String,
    pub connected_clients: usize,
    #[serde(default)]
    pub paired_devices_count: usize,
    #[serde(default)]
    pub pending_pairings_count: usize,
    #[serde(default)]
    pub queue_revision: u64,
    pub last_error: String,
}

#[derive(Debug, Clone)]
pub enum LocalServerEvent {
    StatusChanged(LocalServerStatus),
    ClientsChanged(usize),
    Command(RemoteCommand),
    PairingRequested(PendingPairingPublic),
    DevicesChanged,
    TransferCompleted {
        transfer_id: String,
        device_id: String,
        target_name: String,
    },
}

#[derive(Debug, Clone)]
enum DeviceControlSignal {
    Revoked { device_id: String },
    RoleChanged { device_id: String, role: DeviceRole },
}

#[derive(Debug, Clone)]
enum AuthPrincipal {
    Device {
        device_id: String,
        name: String,
        role: DeviceRole,
    },
    LegacyPin,
    LoopbackViewer,
}

impl AuthPrincipal {
    fn role(&self) -> DeviceRole {
        match self {
            Self::Device { role, .. } => *role,
            Self::LegacyPin => DeviceRole::Controller,
            Self::LoopbackViewer => DeviceRole::Viewer,
        }
    }

    fn scope_key(&self) -> String {
        match self {
            Self::Device { device_id, .. } => format!("dev:{device_id}"),
            Self::LegacyPin => "pin:legacy".to_string(),
            Self::LoopbackViewer => "loopback:viewer".to_string(),
        }
    }

    fn device_id(&self) -> Option<&str> {
        match self {
            Self::Device { device_id, .. } => Some(device_id.as_str()),
            _ => None,
        }
    }

    fn display_name(&self) -> &str {
        match self {
            Self::Device { name, .. } => name.as_str(),
            Self::LegacyPin => "PIN directo",
            Self::LoopbackViewer => "Local",
        }
    }

    fn auth_mode(&self) -> &'static str {
        match self {
            Self::Device { .. } => "device",
            Self::LegacyPin => "pin",
            Self::LoopbackViewer => "loopback",
        }
    }

    fn is_authenticated(&self) -> bool {
        matches!(self, Self::Device { .. } | Self::LegacyPin)
    }
}

enum CommandSubmitOutcome {
    Accepted {
        revision: u64,
    },
    Deduplicated {
        revision: u64,
    },
    InvalidAction,
    Forbidden(DeviceRole),
    RevisionConflict {
        expected: u64,
        current: u64,
    },
}

enum PendingPairingStatus {
    Pending,
    Approved {
        device_id: String,
        name: String,
        role: DeviceRole,
        one_time_token: Option<String>,
    },
    Denied,
}

struct PendingPairingEntry {
    public: PendingPairingPublic,
    poll_secret_hash: String,
    status: PendingPairingStatus,
}

struct TransferEntry {
    owner_scope: String,
    owner_device_id: Option<String>,
    owner_name: String,
    phase: TransferPhase,
    expires_at_unix: u64,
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
    db: Arc<RwLock<Option<PlayziDb>>>,
    state_store: Arc<RwLock<Option<StateStore>>>,
    profile_id: Arc<RwLock<String>>,
    now_playing: Arc<RwLock<NowPlayingSnapshot>>,
    queue_revision: Arc<AtomicU64>,
    last_queue_sig: Arc<RwLock<String>>,
    pin: Arc<RwLock<String>>,
    running: Arc<Mutex<Option<RunningServer>>>,
    last_error: Arc<RwLock<String>>,
    connected_clients: Arc<AtomicUsize>,
    connected_device_ids: Arc<RwLock<HashMap<String, usize>>>,
    last_seen_throttle: Arc<std::sync::Mutex<HashMap<String, Instant>>>,
    command_cache: Arc<std::sync::Mutex<CommandIdCache>>,
    pending_pairings: Arc<std::sync::Mutex<HashMap<String, PendingPairingEntry>>>,
    transfers: Arc<std::sync::Mutex<HashMap<String, TransferEntry>>>,
    ws_tx: broadcast::Sender<String>,
    event_tx: broadcast::Sender<LocalServerEvent>,
    revocation_tx: broadcast::Sender<DeviceControlSignal>,
    asset_loader: Arc<RwLock<Option<AssetLoader>>>,
    discovery: Arc<Mutex<Option<LanDiscoveryHandle>>>,
    discovery_port: Arc<AtomicUsize>,
    instance_id: String,
}

impl LocalServerManager {
    pub fn new(config: ConfigStore, youtube: YouTubeClient) -> Self {
        let static_dir = config.snapshot().root.join("static");
        let (ws_tx, _) = broadcast::channel(64);
        let (event_tx, _) = broadcast::channel(64);
        let (revocation_tx, _) = broadcast::channel(64);
        Self {
            config,
            youtube,
            static_dir,
            db: Arc::new(RwLock::new(None)),
            state_store: Arc::new(RwLock::new(None)),
            profile_id: Arc::new(RwLock::new(DEFAULT_PROFILE_ID.to_string())),
            now_playing: Arc::new(RwLock::new(NowPlayingSnapshot::default())),
            queue_revision: Arc::new(AtomicU64::new(0)),
            last_queue_sig: Arc::new(RwLock::new(String::new())),
            pin: Arc::new(RwLock::new(generate_pin())),
            running: Arc::new(Mutex::new(None)),
            last_error: Arc::new(RwLock::new(String::new())),
            connected_clients: Arc::new(AtomicUsize::new(0)),
            connected_device_ids: Arc::new(RwLock::new(HashMap::new())),
            last_seen_throttle: Arc::new(std::sync::Mutex::new(HashMap::new())),
            command_cache: Arc::new(std::sync::Mutex::new(CommandIdCache::default())),
            pending_pairings: Arc::new(std::sync::Mutex::new(HashMap::new())),
            transfers: Arc::new(std::sync::Mutex::new(HashMap::new())),
            ws_tx,
            event_tx,
            revocation_tx,
            asset_loader: Arc::new(RwLock::new(None)),
            discovery: Arc::new(Mutex::new(None)),
            discovery_port: Arc::new(AtomicUsize::new(DEFAULT_DISCOVERY_PORT as usize)),
            instance_id: format!("pz-{}", Uuid::new_v4().simple()),
        }
    }

    pub fn with_db(self, db: PlayziDb) -> Self {
        if let Ok(mut guard) = self.db.write() {
            *guard = Some(db);
        }
        self
    }

    pub fn with_state_store(self, state: StateStore) -> Self {
        if let Ok(mut guard) = self.state_store.write() {
            *guard = Some(state);
        }
        self
    }

    pub fn with_discovery_port(self, port: u16) -> Self {
        self.discovery_port.store(port as usize, Ordering::Relaxed);
        self
    }

    fn resolve_db(&self) -> Option<PlayziDb> {
        if let Ok(guard) = self.db.read()
            && let Some(db) = guard.as_ref()
        {
            return Some(db.clone());
        }
        let store = self.state_store.read().ok()?.clone()?;
        let db = store.db().ok()?;
        if let Ok(mut guard) = self.db.write() {
            *guard = Some(db.clone());
        }
        Some(db)
    }

    fn active_profile_id(&self) -> String {
        self.profile_id
            .read()
            .map(|g| g.clone())
            .unwrap_or_else(|_| DEFAULT_PROFILE_ID.to_string())
    }

    pub fn current_queue_revision(&self) -> u64 {
        self.queue_revision.load(Ordering::SeqCst)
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

        let sig = format!(
            "{}|{}",
            snap.queue_index,
            snap.queue
                .iter()
                .map(|i| format!("{}:{}", i.video_id, i.title))
                .collect::<Vec<_>>()
                .join(",")
        );
        if snap.queue_revision > 0 {
            self.queue_revision
                .fetch_max(snap.queue_revision, Ordering::SeqCst);
            if let Ok(mut last) = self.last_queue_sig.write() {
                *last = sig;
            }
        } else {
            let changed = self
                .last_queue_sig
                .write()
                .map(|mut last| {
                    if *last != sig {
                        *last = sig;
                        true
                    } else {
                        false
                    }
                })
                .unwrap_or(false);
            if changed {
                self.queue_revision.fetch_add(1, Ordering::SeqCst);
            }
        }
        snap.queue_revision = self.current_queue_revision();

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

        let discovery_active = self.discovery.lock().await.is_some();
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
        let paired_devices_count = self
            .resolve_db()
            .and_then(|db| db.list_paired_devices(&self.active_profile_id()).ok())
            .map(|rows| rows.into_iter().filter(|r| r.revoked_at.is_none()).count())
            .unwrap_or(0);
        let pending_pairings_count = self.list_pending_pairings().len();

        LocalServerStatus {
            enabled: cfg.local_server_enabled,
            running,
            lan_enabled: cfg.local_server_lan_enabled,
            discovery_enabled: cfg.local_server_discovery_enabled,
            discovery_active,
            port: active_port,
            bind_addr,
            lan_ip: lan_ip.clone(),
            pin: pin.clone(),
            obs_overlay_url: format!("http://127.0.0.1:{active_port}/obs/overlay"),
            obs_mascot_url: format!("http://127.0.0.1:{active_port}/obs/mascot"),
            now_playing_url: format!("http://127.0.0.1:{active_port}/api/now-playing"),
            remote_url: format!("http://{remote_host}:{active_port}/remote?token={pin}"),
            connected_clients: self.connected_clients.load(Ordering::Relaxed),
            paired_devices_count,
            pending_pairings_count,
            queue_revision: self.current_queue_revision(),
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
        let mut active_port = cfg.local_server_port;
        let mut server_running = false;

        {
            let mut guard = self.running.lock().await;
            if !cfg.local_server_enabled {
                if let Some(prev) = guard.take() {
                    let _ = prev.shutdown_tx.send(true);
                }
                if let Ok(mut err) = self.last_error.write() {
                    err.clear();
                }
            } else if let Some(existing) = guard.as_ref()
                && existing.bind_addr == desired_addr
            {
                active_port = existing.bind_addr.port();
                server_running = true;
            } else {
                if let Some(prev) = guard.take() {
                    let _ = prev.shutdown_tx.send(true);
                }

                match TcpListener::bind(desired_addr).await {
                    Ok(listener) => {
                        let actual_addr = listener.local_addr().unwrap_or(desired_addr);
                        active_port = actual_addr.port();
                        server_running = true;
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
        }

        // Start/stop optional UDP LAN discovery strictly when server + LAN + discovery are enabled.
        let want_discovery =
            server_running && cfg.local_server_lan_enabled && cfg.local_server_discovery_enabled;
        {
            let mut disc_guard = self.discovery.lock().await;
            if !want_discovery {
                if let Some(prev) = disc_guard.take() {
                    prev.stop();
                }
            } else if disc_guard.is_none() {
                let disc_port = self.discovery_port.load(Ordering::Relaxed) as u16;
                let host_name = std::env::var("COMPUTERNAME")
                    .or_else(|_| std::env::var("HOSTNAME"))
                    .unwrap_or_else(|_| "Playzi Desktop".to_string());
                if let Ok(handle) = LanDiscoveryHandle::start(
                    self.instance_id.clone(),
                    host_name,
                    active_port,
                    disc_port,
                )
                .await
                {
                    *disc_guard = Some(handle);
                }
            }
        }

        let st = self.status().await;
        let _ = self.event_tx.send(LocalServerEvent::StatusChanged(st.clone()));
        st
    }

    pub fn list_devices(&self) -> Vec<PairedDevicePublic> {
        let Some(db) = self.resolve_db() else {
            return Vec::new();
        };
        let profile = self.active_profile_id();
        let Ok(rows) = db.list_paired_devices(&profile) else {
            return Vec::new();
        };
        let connected_map = self.connected_device_ids.read().ok();
        rows.into_iter()
            .map(|row| {
                let revoked = row.revoked_at.is_some();
                let connected = !revoked
                    && connected_map
                        .as_ref()
                        .and_then(|m| m.get(&row.device_id))
                        .copied()
                        .unwrap_or(0)
                        > 0;
                PairedDevicePublic {
                    device_id: row.device_id,
                    name: row.name,
                    role: DeviceRole::parse(&row.role).unwrap_or(DeviceRole::Controller),
                    created_at: row.created_at,
                    last_seen: row.last_seen,
                    revoked_at: row.revoked_at,
                    revoked,
                    connected,
                }
            })
            .collect()
    }

    fn prune_pairings_locked(map: &mut HashMap<String, PendingPairingEntry>, now: u64) {
        map.retain(|_, entry| match entry.status {
            PendingPairingStatus::Pending => entry.public.expires_at_unix > now,
            // Retain decided entries briefly so client polls can fetch one-time token or denial.
            PendingPairingStatus::Approved { .. } | PendingPairingStatus::Denied => {
                entry.public.expires_at_unix.saturating_add(60) > now
            }
        });
    }

    pub fn list_pending_pairings(&self) -> Vec<PendingPairingPublic> {
        let now = now_unix_secs();
        let Ok(mut map) = self.pending_pairings.lock() else {
            return Vec::new();
        };
        Self::prune_pairings_locked(&mut map, now);
        let mut out: Vec<PendingPairingPublic> = map
            .values()
            .filter(|e| matches!(e.status, PendingPairingStatus::Pending))
            .map(|e| e.public.clone())
            .collect();
        out.sort_by_key(|p| p.created_at_unix);
        out
    }

    pub fn create_pairing_request(
        &self,
        device_id: Option<&str>,
        name: &str,
        requested_role: Option<DeviceRole>,
        peer_ip: &str,
    ) -> std::result::Result<(PendingPairingPublic, String), String> {
        let now = now_unix_secs();
        let request_id = format!("pair-{}", Uuid::new_v4().simple());
        let dev_id = sanitize_device_id(device_id);
        let dev_name = sanitize_device_name(name);
        let role = requested_role.unwrap_or(DeviceRole::Controller);
        let poll_secret = generate_poll_secret();
        let public = PendingPairingPublic {
            request_id: request_id.clone(),
            device_id: dev_id,
            name: dev_name,
            requested_role: role,
            peer_ip: peer_ip.to_string(),
            created_at_unix: now,
            expires_at_unix: now.saturating_add(PAIRING_TTL_SECS),
        };
        let entry = PendingPairingEntry {
            public: public.clone(),
            poll_secret_hash: sha256_hex(&poll_secret),
            status: PendingPairingStatus::Pending,
        };
        {
            let mut map = self
                .pending_pairings
                .lock()
                .map_err(|_| "Estado de emparejamiento no disponible".to_string())?;
            Self::prune_pairings_locked(&mut map, now);
            let pending_count = map
                .values()
                .filter(|e| matches!(e.status, PendingPairingStatus::Pending))
                .count();
            if pending_count >= MAX_PENDING_PAIRINGS {
                return Err("Demasiadas solicitudes de vinculación pendientes".to_string());
            }
            map.insert(request_id, entry);
        }
        let _ = self
            .event_tx
            .send(LocalServerEvent::PairingRequested(public.clone()));
        let _ = self.event_tx.send(LocalServerEvent::DevicesChanged);
        Ok((public, poll_secret))
    }

    pub fn poll_pairing_status(&self, request_id: &str, poll_secret: &str) -> (u16, Value) {
        let now = now_unix_secs();
        let secret_hash = sha256_hex(poll_secret.trim());
        let Ok(mut map) = self.pending_pairings.lock() else {
            return (500, json!({ "error": "Estado no disponible" }));
        };
        Self::prune_pairings_locked(&mut map, now);
        let Some(entry) = map.get_mut(request_id.trim()) else {
            return (404, json!({ "status": "expired", "error": "Solicitud expirada o inexistente" }));
        };
        if !constant_time_eq(entry.poll_secret_hash.as_bytes(), secret_hash.as_bytes()) {
            return (401, json!({ "error": "Secreto de consulta inválido" }));
        }
        match &mut entry.status {
            PendingPairingStatus::Pending => (
                200,
                json!({
                    "status": "pending",
                    "requestId": entry.public.request_id,
                    "deviceId": entry.public.device_id,
                    "expiresAtUnix": entry.public.expires_at_unix,
                }),
            ),
            PendingPairingStatus::Denied => (
                200,
                json!({
                    "status": "denied",
                    "requestId": entry.public.request_id,
                }),
            ),
            PendingPairingStatus::Approved {
                device_id,
                name,
                role,
                one_time_token,
            } => {
                let token = one_time_token.take();
                let mut payload = json!({
                    "status": "approved",
                    "requestId": entry.public.request_id,
                    "deviceId": device_id,
                    "name": name,
                    "role": role.as_str(),
                    "queueRevision": self.current_queue_revision(),
                    "tokenAlreadyDelivered": token.is_none(),
                });
                if let Some(tok) = token {
                    payload["deviceToken"] = Value::String(tok);
                }
                (200, payload)
            }
        }
    }

    pub fn respond_pairing(
        &self,
        request_id: &str,
        accept: bool,
        role: Option<DeviceRole>,
        name_override: Option<&str>,
    ) -> std::result::Result<Option<PairedDevicePublic>, String> {
        let now = now_unix_secs();
        let req_id = request_id.trim();
        let (device_id, name, chosen_role) = {
            let mut map = self
                .pending_pairings
                .lock()
                .map_err(|_| "Estado de emparejamiento no disponible".to_string())?;
            Self::prune_pairings_locked(&mut map, now);
            let entry = map
                .get_mut(req_id)
                .ok_or_else(|| "La solicitud de vinculación ya expiró o no existe".to_string())?;
            if !matches!(entry.status, PendingPairingStatus::Pending) {
                return Err("La solicitud de vinculación ya fue procesada".to_string());
            }
            if !accept {
                entry.status = PendingPairingStatus::Denied;
                entry.public.expires_at_unix = now;
                drop(map);
                let _ = self.event_tx.send(LocalServerEvent::DevicesChanged);
                return Ok(None);
            }
            let dev_name = name_override
                .map(sanitize_device_name)
                .unwrap_or_else(|| entry.public.name.clone());
            let dev_role = role.unwrap_or(entry.public.requested_role);
            (entry.public.device_id.clone(), dev_name, dev_role)
        };

        let db = self
            .resolve_db()
            .ok_or_else(|| "Base de datos SQLite no disponible para emparejamiento".to_string())?;
        let token = generate_device_token();
        let token_hash = sha256_hex(&token);
        let row = db
            .upsert_paired_device(
                &self.active_profile_id(),
                &device_id,
                &name,
                chosen_role.as_str(),
                &token_hash,
            )
            .map_err(|e| e.to_string())?;

        if let Ok(mut map) = self.pending_pairings.lock()
            && let Some(entry) = map.get_mut(req_id)
        {
            entry.public.expires_at_unix = now;
            entry.status = PendingPairingStatus::Approved {
                device_id: row.device_id.clone(),
                name: row.name.clone(),
                role: chosen_role,
                one_time_token: Some(token),
            };
        }

        let public = PairedDevicePublic {
            device_id: row.device_id,
            name: row.name,
            role: chosen_role,
            created_at: row.created_at,
            last_seen: row.last_seen,
            revoked_at: row.revoked_at,
            revoked: false,
            connected: false,
        };
        let _ = self.event_tx.send(LocalServerEvent::DevicesChanged);
        Ok(Some(public))
    }

    pub fn update_device_role(
        &self,
        device_id: &str,
        role: DeviceRole,
    ) -> std::result::Result<PairedDevicePublic, String> {
        let db = self
            .resolve_db()
            .ok_or_else(|| "Base de datos SQLite no disponible".to_string())?;
        let row = db
            .update_paired_device_role(&self.active_profile_id(), device_id.trim(), role.as_str())
            .map_err(|e| e.to_string())?
            .ok_or_else(|| "Dispositivo no encontrado".to_string())?;
        let _ = self.revocation_tx.send(DeviceControlSignal::RoleChanged {
            device_id: row.device_id.clone(),
            role,
        });
        let _ = self.event_tx.send(LocalServerEvent::DevicesChanged);
        let connected = self
            .connected_device_ids
            .read()
            .ok()
            .and_then(|m| m.get(&row.device_id).copied())
            .unwrap_or(0)
            > 0;
        Ok(PairedDevicePublic {
            device_id: row.device_id,
            name: row.name,
            role,
            created_at: row.created_at,
            last_seen: row.last_seen,
            revoked_at: row.revoked_at.clone(),
            revoked: row.revoked_at.is_some(),
            connected: row.revoked_at.is_none() && connected,
        })
    }

    pub fn revoke_device(&self, device_id: &str) -> std::result::Result<bool, String> {
        let dev_id = device_id.trim();
        let db = self
            .resolve_db()
            .ok_or_else(|| "Base de datos SQLite no disponible".to_string())?;
        let revoked = db
            .revoke_paired_device(&self.active_profile_id(), dev_id)
            .map_err(|e| e.to_string())?;
        self.abort_prepared_transfers_for_device(dev_id);
        let _ = self.revocation_tx.send(DeviceControlSignal::Revoked {
            device_id: dev_id.to_string(),
        });
        let _ = self.event_tx.send(LocalServerEvent::DevicesChanged);
        Ok(revoked)
    }

    pub fn delete_device(&self, device_id: &str) -> std::result::Result<bool, String> {
        let dev_id = device_id.trim();
        let db = self
            .resolve_db()
            .ok_or_else(|| "Base de datos SQLite no disponible".to_string())?;
        let _ = db.revoke_paired_device(&self.active_profile_id(), dev_id);
        self.abort_prepared_transfers_for_device(dev_id);
        let _ = self.revocation_tx.send(DeviceControlSignal::Revoked {
            device_id: dev_id.to_string(),
        });
        let deleted = db
            .delete_paired_device(&self.active_profile_id(), dev_id)
            .map_err(|e| e.to_string())?;
        let _ = self.event_tx.send(LocalServerEvent::DevicesChanged);
        Ok(deleted)
    }

    pub async fn discovered_peers(&self) -> Vec<DiscoveredLanPeer> {
        let guard = self.discovery.lock().await;
        guard.as_ref().map(|h| h.list_peers()).unwrap_or_default()
    }

    pub async fn is_discovery_active(&self) -> bool {
        self.discovery.lock().await.is_some()
    }

    pub async fn scan_lan_peers(&self) -> Vec<DiscoveredLanPeer> {
        let handle = {
            let guard = self.discovery.lock().await;
            guard.clone()
        };
        let Some(handle) = handle else {
            return Vec::new();
        };
        handle.scan_now().await;
        tokio::time::sleep(Duration::from_millis(250)).await;
        handle.list_peers()
    }

    fn abort_prepared_transfers_for_device(&self, device_id: &str) {
        if let Ok(mut map) = self.transfers.lock() {
            for entry in map.values_mut() {
                if entry.phase == TransferPhase::Prepared
                    && entry.owner_device_id.as_deref() == Some(device_id)
                {
                    entry.phase = TransferPhase::Aborted;
                }
            }
        }
    }

    fn prepare_transfer(&self, principal: &AuthPrincipal) -> (u16, Value) {
        if !principal.role().allows_transfer() {
            return (
                403,
                json!({ "error": "Tu rol no permite transferir la reproducción" }),
            );
        }
        let snap = self.current_now_playing();
        let Some(session) = build_sanitized_transfer_descriptor(&snap) else {
            return (
                409,
                json!({ "error": "No hay una pista pública reproducible activa para transferir" }),
            );
        };
        let now = now_unix_secs();
        let transfer_id = format!("xf-{}", Uuid::new_v4().simple());
        if let Ok(mut map) = self.transfers.lock() {
            map.retain(|_, t| t.expires_at_unix.saturating_add(120) > now);
            map.insert(
                transfer_id.clone(),
                TransferEntry {
                    owner_scope: principal.scope_key(),
                    owner_device_id: principal.device_id().map(ToString::to_string),
                    owner_name: principal.display_name().to_string(),
                    phase: TransferPhase::Prepared,
                    expires_at_unix: now.saturating_add(TRANSFER_TTL_SECS),
                },
            );
        }
        (
            200,
            json!({
                "ok": true,
                "transferId": transfer_id,
                "phase": "prepared",
                "expiresInSecs": TRANSFER_TTL_SECS,
                "session": session,
            }),
        )
    }

    fn confirm_transfer(&self, principal: &AuthPrincipal, transfer_id: &str) -> (u16, Value) {
        if !principal.role().allows_transfer() {
            return (
                403,
                json!({ "error": "Tu rol no permite confirmar transferencias" }),
            );
        }
        let now = now_unix_secs();
        let scope = principal.scope_key();
        let (device_id, target_name) = {
            let Ok(mut map) = self.transfers.lock() else {
                return (500, json!({ "error": "Estado de transferencia no disponible" }));
            };
            let Some(entry) = map.get_mut(transfer_id.trim()) else {
                return (404, json!({ "error": "Transferencia no encontrada" }));
            };
            if entry.owner_scope != scope {
                return (403, json!({ "error": "Transferencia pertenece a otro dispositivo" }));
            }
            match entry.phase {
                TransferPhase::Confirmed => {
                    return (
                        200,
                        json!({
                            "ok": true,
                            "transferId": transfer_id.trim(),
                            "phase": "confirmed",
                            "alreadyConfirmed": true,
                            "originPaused": true,
                        }),
                    );
                }
                TransferPhase::Aborted => {
                    return (
                        409,
                        json!({
                            "ok": false,
                            "phase": "aborted",
                            "error": "La transferencia fue cancelada",
                        }),
                    );
                }
                TransferPhase::Expired => {
                    return (
                        410,
                        json!({
                            "ok": false,
                            "phase": "expired",
                            "error": "La transferencia expiró",
                        }),
                    );
                }
                TransferPhase::Prepared => {
                    if now >= entry.expires_at_unix {
                        entry.phase = TransferPhase::Expired;
                        return (
                            410,
                            json!({
                                "ok": false,
                                "phase": "expired",
                                "error": "La transferencia expiró",
                            }),
                        );
                    }
                    entry.phase = TransferPhase::Confirmed;
                    (
                        entry.owner_device_id.clone().unwrap_or_default(),
                        entry.owner_name.clone(),
                    )
                }
            }
        };

        let _ = self.event_tx.send(LocalServerEvent::Command(RemoteCommand {
            action: "pause".to_string(),
            command_id: Some(format!("transfer-pause:{}", transfer_id.trim())),
            source_device_id: if device_id.is_empty() {
                None
            } else {
                Some(device_id.clone())
            },
            source_device_name: Some(target_name.clone()),
            ..Default::default()
        }));
        let _ = self.event_tx.send(LocalServerEvent::TransferCompleted {
            transfer_id: transfer_id.trim().to_string(),
            device_id,
            target_name,
        });

        (
            200,
            json!({
                "ok": true,
                "transferId": transfer_id.trim(),
                "phase": "confirmed",
                "alreadyConfirmed": false,
                "originPaused": true,
            }),
        )
    }

    fn abort_transfer(&self, principal: &AuthPrincipal, transfer_id: &str) -> (u16, Value) {
        let scope = principal.scope_key();
        let Ok(mut map) = self.transfers.lock() else {
            return (500, json!({ "error": "Estado de transferencia no disponible" }));
        };
        let Some(entry) = map.get_mut(transfer_id.trim()) else {
            return (404, json!({ "error": "Transferencia no encontrada" }));
        };
        if entry.owner_scope != scope {
            return (403, json!({ "error": "Transferencia pertenece a otro dispositivo" }));
        }
        if entry.phase == TransferPhase::Prepared {
            entry.phase = TransferPhase::Aborted;
        }
        (
            200,
            json!({
                "ok": true,
                "transferId": transfer_id.trim(),
                "phase": "aborted",
                "originPreserved": true,
            }),
        )
    }

    fn submit_remote_command(
        &self,
        principal: &AuthPrincipal,
        mut cmd: RemoteCommand,
    ) -> CommandSubmitOutcome {
        if !is_allowed_remote_action(&cmd.action) {
            return CommandSubmitOutcome::InvalidAction;
        }
        let role = principal.role();
        if !role.allows_remote_action(&cmd.action) {
            return CommandSubmitOutcome::Forbidden(role);
        }

        let current_rev = self.current_queue_revision();
        if let Some(expected) = cmd.expected_revision
            && expected != current_rev
        {
            return CommandSubmitOutcome::RevisionConflict {
                expected,
                current: current_rev,
            };
        }

        let scope = principal.scope_key();
        if let Some(ref cid) = cmd.command_id
            && !cid.trim().is_empty()
        {
            if let Ok(mut cache) = self.command_cache.lock() {
                if let Some(prev_rev) = cache.check_or_prune(&scope, cid) {
                    return CommandSubmitOutcome::Deduplicated { revision: prev_rev };
                }
                cache.record(&scope, cid, current_rev);
            }
        }

        cmd.source_device_id = principal.device_id().map(ToString::to_string);
        cmd.source_device_name = Some(principal.display_name().to_string());
        let _ = self.event_tx.send(LocalServerEvent::Command(cmd));
        CommandSubmitOutcome::Accepted {
            revision: current_rev,
        }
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

    fn extract_credential(
        query: &HashMap<String, String>,
        headers: &HashMap<String, String>,
    ) -> Option<String> {
        if let Some(auth) = headers.get("authorization")
            && let Some(bearer) = auth
                .strip_prefix("Bearer ")
                .or_else(|| auth.strip_prefix("bearer "))
        {
            let trimmed = bearer.trim();
            if !trimmed.is_empty() {
                return Some(trimmed.to_string());
            }
        }
        if let Some(q) = query.get("token") {
            let trimmed = q.trim();
            if !trimmed.is_empty() {
                return Some(trimmed.to_string());
            }
        }
        None
    }

    fn verify_pin_value(&self, candidate: &str) -> bool {
        let expected = self.current_pin();
        !expected.is_empty() && constant_time_eq(candidate.trim().as_bytes(), expected.as_bytes())
    }

    fn touch_device_throttled(&self, device_id: &str) {
        let should_touch = self
            .last_seen_throttle
            .lock()
            .map(|mut map| {
                let now = Instant::now();
                let due = map
                    .get(device_id)
                    .map(|prev| now.saturating_duration_since(*prev).as_secs() >= LAST_SEEN_TOUCH_INTERVAL_SECS)
                    .unwrap_or(true);
                if due {
                    map.insert(device_id.to_string(), now);
                }
                due
            })
            .unwrap_or(false);
        if should_touch
            && let Some(db) = self.resolve_db()
        {
            let _ = db.touch_paired_device_last_seen(&self.active_profile_id(), device_id);
        }
    }

    fn resolve_auth(
        &self,
        query: &HashMap<String, String>,
        headers: &HashMap<String, String>,
        is_loopback: bool,
    ) -> Option<AuthPrincipal> {
        if let Some(cred) = Self::extract_credential(query, headers) {
            if self.verify_pin_value(&cred) {
                return Some(AuthPrincipal::LegacyPin);
            }
            if let Some(db) = self.resolve_db() {
                let hash = sha256_hex(&cred);
                if let Ok(Some(row)) =
                    db.find_active_paired_device_by_token_hash(&self.active_profile_id(), &hash)
                {
                    let role = DeviceRole::parse(&row.role).unwrap_or(DeviceRole::Controller);
                    self.touch_device_throttled(&row.device_id);
                    return Some(AuthPrincipal::Device {
                        device_id: row.device_id,
                        name: row.name,
                        role,
                    });
                }
            }
            // Explicit invalid/revoked credential MUST be rejected even on loopback.
            return None;
        }
        if is_loopback {
            Some(AuthPrincipal::LoopbackViewer)
        } else {
            None
        }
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

async fn write_json(stream: &mut TcpStream, status: u16, value: &Value, cors: Option<&str>) {
    let reason = match status {
        200 => "OK",
        400 => "Bad Request",
        401 => "Unauthorized",
        403 => "Forbidden",
        404 => "Not Found",
        409 => "Conflict",
        410 => "Gone",
        _ => "Internal Server Error",
    };
    let bytes = serde_json::to_vec(value).unwrap_or_else(|_| b"{}".to_vec());
    let _ = write_response(
        stream,
        status,
        reason,
        "application/json; charset=utf-8",
        &bytes,
        cors,
    )
    .await;
}

async fn handle_connection(mgr: LocalServerManager, mut stream: TcpStream, peer: SocketAddr) {
    let Some(req) = read_http_request(&mut stream).await else {
        return;
    };

    let is_loopback = peer.ip().is_loopback();
    let principal = mgr.resolve_auth(&req.query, &req.headers, is_loopback);

    let is_ws_upgrade = req
        .headers
        .get("upgrade")
        .map(|v| v.eq_ignore_ascii_case("websocket"))
        .unwrap_or(false)
        && req.headers.contains_key("sec-websocket-key");

    if is_ws_upgrade && req.path == "/ws" {
        let Some(principal) = principal else {
            let _ = write_response(
                &mut stream,
                401,
                "Unauthorized",
                "application/json",
                b"{\"error\":\"Autorizacion requerida\"}",
                None,
            )
            .await;
            return;
        };
        let ws_key = req.headers.get("sec-websocket-key").cloned().unwrap_or_default();
        let accept = derive_accept_key(ws_key.as_bytes());
        let resp = format!(
            "HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: {accept}\r\n\r\n"
        );
        if stream.write_all(resp.as_bytes()).await.is_err() {
            return;
        }
        let ws_stream = WebSocketStream::from_raw_socket(stream, Role::Server, None).await;
        handle_ws_client(mgr, ws_stream, principal).await;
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
                b"{\"ok\":true,\"app\":\"playzi\",\"connectProtocol\":2}",
                None,
            )
            .await;
        }
        ("GET", "/api/now-playing") => {
            if principal.is_none() {
                write_json(&mut stream, 401, &json!({ "error": "Autorizacion requerida" }), None).await;
                return;
            }
            let body =
                serde_json::to_vec(&mgr.current_now_playing()).unwrap_or_else(|_| b"{}".to_vec());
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
            if principal.is_none() {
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
            if principal.is_none() {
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
        ("GET", "/obs/assistant_voice.js") => {
            if let Some((bytes, mime)) = mgr.load_asset("js/companion/assistant_voice.js") {
                let _ = write_response(&mut stream, 200, "OK", &mime, &bytes, None).await;
            } else {
                let _ = write_response(&mut stream, 404, "Not Found", "text/plain", b"assistant_voice.js not found", None).await;
            }
        }
        ("GET", "/obs/js/mascot_rig.js") => {
            if let Some((bytes, mime)) = mgr.load_asset("js/companion/rig/mascot_rig.js") {
                let _ = write_response(&mut stream, 200, "OK", &mime, &bytes, None).await;
            } else {
                let _ = write_response(&mut stream, 404, "Not Found", "text/plain", b"mascot_rig.js not found", None).await;
            }
        }
        ("GET", "/obs/js/mascot_reactions.js") => {
            if let Some((bytes, mime)) = mgr.load_asset("js/companion/rig/mascot_reactions.js") {
                let _ = write_response(&mut stream, 200, "OK", &mime, &bytes, None).await;
            } else {
                let _ = write_response(&mut stream, 404, "Not Found", "text/plain", b"mascot_reactions.js not found", None).await;
            }
        }
        ("GET", "/obs/js/mascot_emotion.js") => {
            if let Some((bytes, mime)) = mgr.load_asset("js/companion/rig/mascot_emotion.js") {
                let _ = write_response(&mut stream, 200, "OK", &mime, &bytes, None).await;
            } else {
                let _ = write_response(&mut stream, 404, "Not Found", "text/plain", b"mascot_emotion.js not found", None).await;
            }
        }
        ("GET", "/obs/bridge/contract.js") => {
            if let Some((bytes, mime)) = mgr.load_asset("js/companion/bridge/contract.js") {
                let _ = write_response(&mut stream, 200, "OK", &mime, &bytes, None).await;
            } else {
                let _ = write_response(&mut stream, 404, "Not Found", "text/plain", b"contract.js not found", None).await;
            }
        }
        ("GET", "/obs/bridge/rig_capabilities.js") => {
            if let Some((bytes, mime)) = mgr.load_asset("js/companion/bridge/rig_capabilities.js") {
                let _ = write_response(&mut stream, 200, "OK", &mime, &bytes, None).await;
            } else {
                let _ = write_response(&mut stream, 404, "Not Found", "text/plain", b"rig_capabilities.js not found", None).await;
            }
        }
        ("GET", "/obs/rig/complex_emotions.js") => {
            if let Some((bytes, mime)) = mgr.load_asset("js/companion/rig/complex_emotions.js") {
                let _ = write_response(&mut stream, 200, "OK", &mime, &bytes, None).await;
            } else {
                let _ = write_response(&mut stream, 404, "Not Found", "text/plain", b"complex_emotions.js not found", None).await;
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
        ("POST", "/api/connect/pair/request") => {
            let payload: Value = serde_json::from_slice(&req.body).unwrap_or_else(|_| json!({}));
            let pin_candidate = LocalServerManager::extract_credential(&req.query, &req.headers)
                .or_else(|| payload.get("pin").and_then(Value::as_str).map(ToString::to_string))
                .unwrap_or_default();
            if !mgr.verify_pin_value(&pin_candidate) {
                write_json(&mut stream, 401, &json!({ "error": "PIN inválido" }), None).await;
                return;
            }
            let dev_id = payload.get("deviceId").and_then(Value::as_str);
            let dev_name = payload
                .get("name")
                .and_then(Value::as_str)
                .unwrap_or("Dispositivo móvil");
            let req_role = payload
                .get("requestedRole")
                .and_then(Value::as_str)
                .and_then(DeviceRole::parse);
            match mgr.create_pairing_request(dev_id, dev_name, req_role, &peer.ip().to_string()) {
                Ok((public, poll_secret)) => {
                    write_json(
                        &mut stream,
                        200,
                        &json!({
                            "ok": true,
                            "requestId": public.request_id,
                            "deviceId": public.device_id,
                            "name": public.name,
                            "pollSecret": poll_secret,
                            "status": "pending",
                            "expiresInSecs": PAIRING_TTL_SECS,
                        }),
                        None,
                    )
                    .await;
                }
                Err(msg) => {
                    write_json(&mut stream, 400, &json!({ "error": msg }), None).await;
                }
            }
        }
        ("GET", "/api/connect/pair/status") => {
            let request_id = req.query.get("requestId").map(String::as_str).unwrap_or("");
            let poll_secret = req
                .headers
                .get("x-pair-secret")
                .map(String::as_str)
                .or_else(|| req.query.get("pollSecret").map(String::as_str))
                .unwrap_or("");
            if request_id.is_empty() || poll_secret.is_empty() {
                write_json(&mut stream, 400, &json!({ "error": "Parámetros requeridos" }), None).await;
                return;
            }
            let (status, body) = mgr.poll_pairing_status(request_id, poll_secret);
            write_json(&mut stream, status, &body, None).await;
        }
        ("GET", "/api/connect/whoami") => {
            let Some(ref p) = principal else {
                write_json(&mut stream, 401, &json!({ "error": "Autorización requerida" }), None).await;
                return;
            };
            if !p.is_authenticated() {
                write_json(&mut stream, 401, &json!({ "error": "Token o PIN requerido" }), None).await;
                return;
            }
            write_json(
                &mut stream,
                200,
                &json!({
                    "ok": true,
                    "authMode": p.auth_mode(),
                    "deviceId": p.device_id(),
                    "name": p.display_name(),
                    "role": p.role().as_str(),
                    "queueRevision": mgr.current_queue_revision(),
                    "serverInstanceId": mgr.instance_id,
                }),
                None,
            )
            .await;
        }
        ("POST", "/api/connect/transfer/prepare") => {
            let Some(ref p) = principal else {
                write_json(&mut stream, 401, &json!({ "error": "Autorización requerida" }), None).await;
                return;
            };
            if !p.is_authenticated() {
                write_json(&mut stream, 401, &json!({ "error": "Token o PIN requerido" }), None).await;
                return;
            }
            let (status, body) = mgr.prepare_transfer(p);
            write_json(&mut stream, status, &body, None).await;
        }
        ("POST", "/api/connect/transfer/confirm") => {
            let Some(ref p) = principal else {
                write_json(&mut stream, 401, &json!({ "error": "Autorización requerida" }), None).await;
                return;
            };
            if !p.is_authenticated() {
                write_json(&mut stream, 401, &json!({ "error": "Token o PIN requerido" }), None).await;
                return;
            }
            let payload: Value = serde_json::from_slice(&req.body).unwrap_or_else(|_| json!({}));
            let transfer_id = payload.get("transferId").and_then(Value::as_str).unwrap_or("");
            if transfer_id.is_empty() {
                write_json(&mut stream, 400, &json!({ "error": "transferId requerido" }), None).await;
                return;
            }
            let (status, body) = mgr.confirm_transfer(p, transfer_id);
            write_json(&mut stream, status, &body, None).await;
        }
        ("POST", "/api/connect/transfer/abort") => {
            let Some(ref p) = principal else {
                write_json(&mut stream, 401, &json!({ "error": "Autorización requerida" }), None).await;
                return;
            };
            if !p.is_authenticated() {
                write_json(&mut stream, 401, &json!({ "error": "Token o PIN requerido" }), None).await;
                return;
            }
            let payload: Value = serde_json::from_slice(&req.body).unwrap_or_else(|_| json!({}));
            let transfer_id = payload.get("transferId").and_then(Value::as_str).unwrap_or("");
            if transfer_id.is_empty() {
                write_json(&mut stream, 400, &json!({ "error": "transferId requerido" }), None).await;
                return;
            }
            let (status, body) = mgr.abort_transfer(p, transfer_id);
            write_json(&mut stream, status, &body, None).await;
        }
        ("POST", "/api/remote/command") => {
            let Some(ref p) = principal else {
                write_json(&mut stream, 401, &json!({ "error": "Autorización requerida" }), None).await;
                return;
            };
            if !p.is_authenticated() {
                write_json(&mut stream, 401, &json!({ "error": "PIN o token de dispositivo requerido" }), None).await;
                return;
            }
            match serde_json::from_slice::<RemoteCommand>(&req.body) {
                Ok(cmd) => match mgr.submit_remote_command(p, cmd) {
                    CommandSubmitOutcome::Accepted { revision } => {
                        write_json(
                            &mut stream,
                            200,
                            &json!({ "ok": true, "deduplicated": false, "queueRevision": revision }),
                            None,
                        )
                        .await;
                    }
                    CommandSubmitOutcome::Deduplicated { revision } => {
                        write_json(
                            &mut stream,
                            200,
                            &json!({ "ok": true, "deduplicated": true, "queueRevision": revision }),
                            None,
                        )
                        .await;
                    }
                    CommandSubmitOutcome::InvalidAction => {
                        write_json(&mut stream, 400, &json!({ "error": "Acción no permitida" }), None).await;
                    }
                    CommandSubmitOutcome::Forbidden(role) => {
                        write_json(
                            &mut stream,
                            403,
                            &json!({
                                "error": "Permiso insuficiente para este rol",
                                "role": role.as_str(),
                            }),
                            None,
                        )
                        .await;
                    }
                    CommandSubmitOutcome::RevisionConflict { expected, current } => {
                        write_json(
                            &mut stream,
                            409,
                            &json!({
                                "error": "La cola cambió en el servidor",
                                "expectedRevision": expected,
                                "currentRevision": current,
                            }),
                            None,
                        )
                        .await;
                    }
                },
                Err(_) => {
                    write_json(&mut stream, 400, &json!({ "error": "Payload JSON inválido" }), None).await;
                }
            }
        }
        ("GET", "/api/remote/search") => {
            let Some(ref p) = principal else {
                write_json(&mut stream, 401, &json!({ "error": "Autorización requerida" }), None).await;
                return;
            };
            if !p.is_authenticated() {
                write_json(&mut stream, 401, &json!({ "error": "PIN o token de dispositivo requerido" }), None).await;
                return;
            }
            let q = req.query.get("q").map(String::as_str).unwrap_or("").trim();
            if q.is_empty() {
                write_json(&mut stream, 200, &json!({ "items": [] }), None).await;
                return;
            }
            match mgr.youtube.search(q, 8).await {
                Ok(items) => {
                    write_json(&mut stream, 200, &json!({ "items": items }), None).await;
                }
                Err(err) => {
                    write_json(
                        &mut stream,
                        502,
                        &json!({ "error": err.to_string(), "items": [] }),
                        None,
                    )
                    .await;
                }
            }
        }
        _ => {
            write_json(&mut stream, 404, &json!({ "error": "Not Found" }), None).await;
        }
    }
}

struct ClientGuard {
    mgr: LocalServerManager,
    device_id: Option<String>,
}

impl Drop for ClientGuard {
    fn drop(&mut self) {
        let remaining = self
            .mgr
            .connected_clients
            .fetch_sub(1, Ordering::Relaxed)
            .saturating_sub(1);
        let _ = self
            .mgr
            .event_tx
            .send(LocalServerEvent::ClientsChanged(remaining));

        if let Some(ref dev_id) = self.device_id {
            let became_zero = self
                .mgr
                .connected_device_ids
                .write()
                .map(|mut map| {
                    if let Some(count) = map.get_mut(dev_id) {
                        *count = count.saturating_sub(1);
                        if *count == 0 {
                            map.remove(dev_id);
                            return true;
                        }
                    }
                    false
                })
                .unwrap_or(false);
            if became_zero {
                self.mgr.abort_prepared_transfers_for_device(dev_id);
                let _ = self.mgr.event_tx.send(LocalServerEvent::DevicesChanged);
            }
        }
    }
}

async fn handle_ws_client(
    mgr: LocalServerManager,
    mut ws: WebSocketStream<TcpStream>,
    mut principal: AuthPrincipal,
) {
    let count = mgr.connected_clients.fetch_add(1, Ordering::Relaxed) + 1;
    let device_id = principal.device_id().map(ToString::to_string);
    if let Some(ref dev_id) = device_id {
        if let Ok(mut map) = mgr.connected_device_ids.write() {
            *map.entry(dev_id.clone()).or_insert(0) += 1;
        }
        let _ = mgr.event_tx.send(LocalServerEvent::DevicesChanged);
    }
    let _ = mgr.event_tx.send(LocalServerEvent::ClientsChanged(count));
    let _guard = ClientGuard {
        mgr: mgr.clone(),
        device_id: device_id.clone(),
    };

    if let Ok(initial) = serde_json::to_string(&mgr.current_now_playing()) {
        let _ = ws.send(Message::Text(initial.into())).await;
    }

    let mut rx = mgr.ws_tx.subscribe();
    let mut rev_rx = mgr.revocation_tx.subscribe();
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
            ctrl = rev_rx.recv() => {
                match ctrl {
                    Ok(DeviceControlSignal::Revoked { device_id: revoked_id }) => {
                        if device_id.as_deref() == Some(revoked_id.as_str()) {
                            let notice = json!({
                                "type": "revoked",
                                "error": "Dispositivo revocado",
                            });
                            let _ = ws.send(Message::Text(notice.to_string().into())).await;
                            let _ = ws.send(Message::Close(Some(CloseFrame {
                                code: CloseCode::Library(4001),
                                reason: "revoked".into(),
                            }))).await;
                            break;
                        }
                    }
                    Ok(DeviceControlSignal::RoleChanged { device_id: target_id, role }) => {
                        if device_id.as_deref() == Some(target_id.as_str()) {
                            if let AuthPrincipal::Device { role: ref mut live_role, .. } = principal {
                                *live_role = role;
                            }
                            let notice = json!({
                                "type": "session",
                                "deviceId": target_id,
                                "role": role.as_str(),
                            });
                            let _ = ws.send(Message::Text(notice.to_string().into())).await;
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
                    Some(Ok(Message::Text(txt))) if principal.is_authenticated() => {
                        if let Ok(cmd) = serde_json::from_str::<RemoteCommand>(&txt) {
                            let cmd_id = cmd.command_id.clone();
                            let ack = match mgr.submit_remote_command(&principal, cmd) {
                                CommandSubmitOutcome::Accepted { revision } => json!({
                                    "type": "commandAck",
                                    "ok": true,
                                    "commandId": cmd_id,
                                    "deduplicated": false,
                                    "queueRevision": revision,
                                }),
                                CommandSubmitOutcome::Deduplicated { revision } => json!({
                                    "type": "commandAck",
                                    "ok": true,
                                    "commandId": cmd_id,
                                    "deduplicated": true,
                                    "queueRevision": revision,
                                }),
                                CommandSubmitOutcome::InvalidAction => json!({
                                    "type": "commandAck",
                                    "ok": false,
                                    "status": 400,
                                    "commandId": cmd_id,
                                    "error": "Acción no permitida",
                                }),
                                CommandSubmitOutcome::Forbidden(role) => json!({
                                    "type": "commandAck",
                                    "ok": false,
                                    "status": 403,
                                    "commandId": cmd_id,
                                    "role": role.as_str(),
                                    "error": "Permiso insuficiente",
                                }),
                                CommandSubmitOutcome::RevisionConflict { expected, current } => json!({
                                    "type": "commandAck",
                                    "ok": false,
                                    "status": 409,
                                    "commandId": cmd_id,
                                    "expectedRevision": expected,
                                    "currentRevision": current,
                                    "error": "La cola cambió en el servidor",
                                }),
                            };
                            let _ = ws.send(Message::Text(ack.to_string().into())).await;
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
            "Access-Control-Allow-Origin: {origin}\r\nAccess-Control-Allow-Methods: GET, POST, OPTIONS\r\nAccess-Control-Allow-Headers: Authorization, Content-Type, X-Pair-Secret\r\n"
        ));
    }
    head.push_str("\r\n");
    stream.write_all(head.as_bytes()).await?;
    if !body.is_empty() {
        stream.write_all(body).await?;
    }
    stream.flush().await
}

pub(crate) fn is_allowed_remote_action(action: &str) -> bool {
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
    use tokio_tungstenite::connect_async;

    async fn start_test_server(port: u16) -> (TempDir, ConfigStore, LocalServerManager, LocalServerStatus) {
        let dir = TempDir::new().unwrap();
        let cfg = ConfigStore::load_from_root(dir.path());
        cfg.update(ConfigUpdate {
            local_server_enabled: Some(true),
            local_server_port: Some(port),
            local_server_lan_enabled: Some(false),
            local_server_discovery_enabled: Some(false),
            ..Default::default()
        })
        .unwrap();
        let db = PlayziDb::open(dir.path().join("playzi.db")).unwrap();
        let yt = YouTubeClient::new().unwrap();
        let mgr = LocalServerManager::new(cfg.clone(), yt).with_db(db);
        let st = mgr.sync_with_config().await;
        assert!(st.running, "server should start on {port}: {}", st.last_error);
        (dir, cfg, mgr, st)
    }

    async fn stop_test_server(cfg: &ConfigStore, mgr: &LocalServerManager) {
        cfg.update(ConfigUpdate {
            local_server_enabled: Some(false),
            ..Default::default()
        })
        .unwrap();
        let stopped = mgr.sync_with_config().await;
        assert!(!stopped.running);
    }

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

        // Loopback without token is read-only viewer (401 for remote commands)
        let unauth = client
            .post(format!("http://127.0.0.1:{}/api/remote/command", st.port))
            .json(&json!({ "action": "toggle" }))
            .send()
            .await
            .unwrap();
        assert_eq!(unauth.status().as_u16(), 401);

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

        stop_test_server(&cfg, &mgr).await;
    }

    #[tokio::test]
    async fn connect_v2_pairing_roles_and_immediate_ws_revocation() {
        let (_dir, cfg, mgr, st) = start_test_server(48423).await;
        let client = reqwest::Client::new();
        let base = format!("http://127.0.0.1:{}", st.port);

        // Request pairing with PIN
        let pair_req: Value = client
            .post(format!("{base}/api/connect/pair/request"))
            .bearer_auth(&st.pin)
            .json(&json!({ "deviceId": "dev-pixel-9", "name": "Pixel 9" }))
            .send()
            .await
            .unwrap()
            .json()
            .await
            .unwrap();
        assert_eq!(pair_req["status"], "pending");
        let req_id = pair_req["requestId"].as_str().unwrap().to_string();
        let poll_secret = pair_req["pollSecret"].as_str().unwrap().to_string();

        // Approve explicitly as viewer
        let approved = mgr
            .respond_pairing(&req_id, true, Some(DeviceRole::Viewer), None)
            .unwrap()
            .unwrap();
        assert_eq!(approved.role, DeviceRole::Viewer);

        // Poll delivers deviceToken exactly once
        let first_poll: Value = client
            .get(format!("{base}/api/connect/pair/status?requestId={req_id}"))
            .header("X-Pair-Secret", &poll_secret)
            .send()
            .await
            .unwrap()
            .json()
            .await
            .unwrap();
        assert_eq!(first_poll["status"], "approved");
        let dev_token = first_poll["deviceToken"].as_str().unwrap().to_string();
        assert!(dev_token.starts_with("pzc_"));

        let second_poll: Value = client
            .get(format!("{base}/api/connect/pair/status?requestId={req_id}"))
            .header("X-Pair-Secret", &poll_secret)
            .send()
            .await
            .unwrap()
            .json()
            .await
            .unwrap();
        assert!(second_poll.get("deviceToken").is_none());
        assert_eq!(second_poll["tokenAlreadyDelivered"], true);

        // whoami reflects viewer role
        let who: Value = client
            .get(format!("{base}/api/connect/whoami"))
            .bearer_auth(&dev_token)
            .send()
            .await
            .unwrap()
            .json()
            .await
            .unwrap();
        assert_eq!(who["role"], "viewer");

        // Viewer denied queueAdd and toggle
        let r_viewer = client
            .post(format!("{base}/api/remote/command"))
            .bearer_auth(&dev_token)
            .json(&json!({ "action": "queueAdd", "item": { "title": "Song" } }))
            .send()
            .await
            .unwrap();
        assert_eq!(r_viewer.status().as_u16(), 403);

        // Upgrade to contributor: queueAdd allowed, toggle denied
        mgr.update_device_role("dev-pixel-9", DeviceRole::Contributor)
            .unwrap();
        let r_contrib_ok = client
            .post(format!("{base}/api/remote/command"))
            .bearer_auth(&dev_token)
            .json(&json!({ "action": "queueAdd", "item": { "title": "Song" } }))
            .send()
            .await
            .unwrap();
        assert_eq!(r_contrib_ok.status().as_u16(), 200);
        let r_contrib_deny = client
            .post(format!("{base}/api/remote/command"))
            .bearer_auth(&dev_token)
            .json(&json!({ "action": "toggle" }))
            .send()
            .await
            .unwrap();
        assert_eq!(r_contrib_deny.status().as_u16(), 403);

        // Open active WebSocket with device token
        let ws_url = format!("ws://127.0.0.1:{}/ws?token={dev_token}", st.port);
        let (mut ws, _) = connect_async(&ws_url).await.unwrap();
        // Initial NowPlayingSnapshot
        let first_msg = tokio::time::timeout(Duration::from_secs(2), ws.next())
            .await
            .unwrap()
            .unwrap()
            .unwrap();
        assert!(matches!(first_msg, Message::Text(_)));

        // Upgrade to controller -> live WS receives session frame
        mgr.update_device_role("dev-pixel-9", DeviceRole::Controller)
            .unwrap();
        let role_msg = tokio::time::timeout(Duration::from_secs(2), ws.next())
            .await
            .unwrap()
            .unwrap()
            .unwrap();
        let role_json: Value = serde_json::from_str(role_msg.to_text().unwrap()).unwrap();
        assert_eq!(role_json["type"], "session");
        assert_eq!(role_json["role"], "controller");

        // Controller can toggle
        let r_ctrl = client
            .post(format!("{base}/api/remote/command"))
            .bearer_auth(&dev_token)
            .json(&json!({ "action": "toggle" }))
            .send()
            .await
            .unwrap();
        assert_eq!(r_ctrl.status().as_u16(), 200);

        // Revoke device -> active WS receives revoked notice and closes immediately
        assert!(mgr.revoke_device("dev-pixel-9").unwrap());
        let rev_msg = tokio::time::timeout(Duration::from_secs(2), ws.next())
            .await
            .unwrap()
            .unwrap()
            .unwrap();
        let rev_json: Value = serde_json::from_str(rev_msg.to_text().unwrap()).unwrap();
        assert_eq!(rev_json["type"], "revoked");
        let close_msg = tokio::time::timeout(Duration::from_secs(2), ws.next())
            .await
            .unwrap();
        assert!(matches!(close_msg, Some(Ok(Message::Close(_))) | None));

        // Subsequent HTTP and WS with revoked token return 401
        let r_after = client
            .get(format!("{base}/api/connect/whoami"))
            .bearer_auth(&dev_token)
            .send()
            .await
            .unwrap();
        assert_eq!(r_after.status().as_u16(), 401);
        let r_ws_after = connect_async(&ws_url).await;
        assert!(r_ws_after.is_err());

        stop_test_server(&cfg, &mgr).await;
    }

    #[tokio::test]
    async fn connect_v2_command_idempotency_and_expected_revision() {
        let (_dir, cfg, mgr, st) = start_test_server(48424).await;
        let client = reqwest::Client::new();
        let base = format!("http://127.0.0.1:{}", st.port);

        mgr.update_now_playing(NowPlayingSnapshot {
            active: true,
            title: "Track 1".into(),
            queue_revision: 7,
            queue: vec![RemoteQueueItem {
                index: 0,
                title: "Track 1".into(),
                video_id: "dQw4w9WgXcQ".into(),
                ..Default::default()
            }],
            ..Default::default()
        });

        let mut rx = mgr.subscribe();
        let r1: Value = client
            .post(format!("{base}/api/remote/command"))
            .bearer_auth(&st.pin)
            .json(&json!({
                "action": "queueAdd",
                "commandId": "uuid-repeat-1",
                "expectedRevision": 7,
                "item": { "title": "Once Only" }
            }))
            .send()
            .await
            .unwrap()
            .json()
            .await
            .unwrap();
        assert_eq!(r1["ok"], true);
        assert_eq!(r1["deduplicated"], false);

        // Repeat identical commandId over HTTP -> deduplicated, no second event
        let r2: Value = client
            .post(format!("{base}/api/remote/command"))
            .bearer_auth(&st.pin)
            .json(&json!({
                "action": "queueAdd",
                "commandId": "uuid-repeat-1",
                "expectedRevision": 7,
                "item": { "title": "Once Only" }
            }))
            .send()
            .await
            .unwrap()
            .json()
            .await
            .unwrap();
        assert_eq!(r2["ok"], true);
        assert_eq!(r2["deduplicated"], true);

        // Stale expectedRevision -> 409 Conflict
        let conflict_resp = client
            .post(format!("{base}/api/remote/command"))
            .bearer_auth(&st.pin)
            .json(&json!({
                "action": "queueAdd",
                "commandId": "uuid-stale",
                "expectedRevision": 5,
                "item": { "title": "Stale" }
            }))
            .send()
            .await
            .unwrap();
        assert_eq!(conflict_resp.status().as_u16(), 409);
        let conflict_body: Value = conflict_resp.json().await.unwrap();
        assert_eq!(conflict_body["currentRevision"], 7);

        // Confirm WS retry of same commandId is also deduplicated
        let ws_url = format!("ws://127.0.0.1:{}/ws?token={}", st.port, st.pin);
        let (mut ws, _) = connect_async(&ws_url).await.unwrap();
        let _ = ws.next().await; // initial snapshot
        ws.send(Message::Text(
            json!({
                "action": "queueAdd",
                "commandId": "uuid-repeat-1",
                "item": { "title": "Once Only" }
            })
            .to_string()
            .into(),
        ))
        .await
        .unwrap();
        let ack_msg = tokio::time::timeout(Duration::from_secs(2), ws.next())
            .await
            .unwrap()
            .unwrap()
            .unwrap();
        let ack: Value = serde_json::from_str(ack_msg.to_text().unwrap()).unwrap();
        assert_eq!(ack["type"], "commandAck");
        assert_eq!(ack["deduplicated"], true);

        // Count emitted Command events: must be exactly 1
        let mut cmd_count = 0usize;
        while let Ok(ev) = rx.try_recv() {
            if matches!(ev, LocalServerEvent::Command(_)) {
                cmd_count += 1;
            }
        }
        assert_eq!(cmd_count, 1);

        stop_test_server(&cfg, &mgr).await;
    }

    #[tokio::test]
    async fn connect_v2_two_phase_transfer_preserves_origin_on_abort_or_disconnect() {
        let (_dir, cfg, mgr, st) = start_test_server(48425).await;
        let client = reqwest::Client::new();
        let base = format!("http://127.0.0.1:{}", st.port);

        mgr.update_now_playing(NowPlayingSnapshot {
            active: true,
            title: "Concert Live".into(),
            artist: "Playzi".into(),
            video_id: "dQw4w9WgXcQ".into(),
            thumb_url: "https://rr2---sn-abc.googlevideo.com/videoplayback?sig=TOPSECRET".into(),
            progress: 72.0,
            duration: 240.0,
            paused: false,
            playback_rate: 1.0,
            audio_only: true,
            repeat: "none".into(),
            queue_index: 0,
            queue: vec![RemoteQueueItem {
                index: 0,
                title: "Concert Live".into(),
                artist: "Playzi".into(),
                video_id: "dQw4w9WgXcQ".into(),
                thumb_url: "http://playzi-thumb.localhost/x".into(),
                duration: 240.0,
            }],
            ..Default::default()
        });

        // Pair contributor (must get 403 on prepare) and controller
        let (p_contrib, s_contrib) = mgr
            .create_pairing_request(Some("dev-contrib"), "Guest", Some(DeviceRole::Contributor), "127.0.0.1")
            .unwrap();
        mgr.respond_pairing(&p_contrib.request_id, true, Some(DeviceRole::Contributor), None)
            .unwrap();
        let (_, c_json) = mgr.poll_pairing_status(&p_contrib.request_id, &s_contrib);
        let contrib_token = c_json["deviceToken"].as_str().unwrap().to_string();

        let (p_ctrl, s_ctrl) = mgr
            .create_pairing_request(Some("dev-ctrl"), "My Phone", Some(DeviceRole::Controller), "127.0.0.1")
            .unwrap();
        mgr.respond_pairing(&p_ctrl.request_id, true, Some(DeviceRole::Controller), None)
            .unwrap();
        let (_, k_json) = mgr.poll_pairing_status(&p_ctrl.request_id, &s_ctrl);
        let ctrl_token = k_json["deviceToken"].as_str().unwrap().to_string();

        let deny = client
            .post(format!("{base}/api/connect/transfer/prepare"))
            .bearer_auth(&contrib_token)
            .send()
            .await
            .unwrap();
        assert_eq!(deny.status().as_u16(), 403);

        let mut rx = mgr.subscribe();

        // Phase 1: prepare -> sanitized descriptor, NO pause command emitted
        let prep_a: Value = client
            .post(format!("{base}/api/connect/transfer/prepare"))
            .bearer_auth(&ctrl_token)
            .send()
            .await
            .unwrap()
            .json()
            .await
            .unwrap();
        let prep_a_str = serde_json::to_string(&prep_a).unwrap();
        assert!(!prep_a_str.contains("googlevideo.com"));
        assert!(!prep_a_str.contains("TOPSECRET"));
        assert!(!prep_a_str.contains("playzi-thumb.localhost"));
        assert_eq!(prep_a["session"]["videoId"], "dQw4w9WgXcQ");
        let tid_a = prep_a["transferId"].as_str().unwrap().to_string();

        // Explicit abort leaves origin untouched
        let abort_a: Value = client
            .post(format!("{base}/api/connect/transfer/abort"))
            .bearer_auth(&ctrl_token)
            .json(&json!({ "transferId": tid_a }))
            .send()
            .await
            .unwrap()
            .json()
            .await
            .unwrap();
        assert_eq!(abort_a["originPreserved"], true);

        // Disconnect during prepare aborts transfer and leaves origin untouched
        let ws_url = format!("ws://127.0.0.1:{}/ws?token={ctrl_token}", st.port);
        let (ws, _) = connect_async(&ws_url).await.unwrap();
        let prep_b: Value = client
            .post(format!("{base}/api/connect/transfer/prepare"))
            .bearer_auth(&ctrl_token)
            .send()
            .await
            .unwrap()
            .json()
            .await
            .unwrap();
        let tid_b = prep_b["transferId"].as_str().unwrap().to_string();
        drop(ws);
        tokio::time::sleep(Duration::from_millis(80)).await;
        let confirm_after_drop = client
            .post(format!("{base}/api/connect/transfer/confirm"))
            .bearer_auth(&ctrl_token)
            .json(&json!({ "transferId": tid_b }))
            .send()
            .await
            .unwrap();
        assert_eq!(confirm_after_drop.status().as_u16(), 409);

        // Confirm zero pause commands emitted so far
        while let Ok(ev) = rx.try_recv() {
            if let LocalServerEvent::Command(c) = ev {
                assert_ne!(c.action, "pause", "origin must not pause on abort/disconnect");
            }
        }

        // Valid prepare -> confirm emits pause exactly once (even if confirm is retried)
        let prep_c: Value = client
            .post(format!("{base}/api/connect/transfer/prepare"))
            .bearer_auth(&ctrl_token)
            .send()
            .await
            .unwrap()
            .json()
            .await
            .unwrap();
        let tid_c = prep_c["transferId"].as_str().unwrap().to_string();

        let c1: Value = client
            .post(format!("{base}/api/connect/transfer/confirm"))
            .bearer_auth(&ctrl_token)
            .json(&json!({ "transferId": tid_c }))
            .send()
            .await
            .unwrap()
            .json()
            .await
            .unwrap();
        assert_eq!(c1["phase"], "confirmed");
        assert_eq!(c1["alreadyConfirmed"], false);

        let c2: Value = client
            .post(format!("{base}/api/connect/transfer/confirm"))
            .bearer_auth(&ctrl_token)
            .json(&json!({ "transferId": tid_c }))
            .send()
            .await
            .unwrap()
            .json()
            .await
            .unwrap();
        assert_eq!(c2["phase"], "confirmed");
        assert_eq!(c2["alreadyConfirmed"], true);

        let mut pause_count = 0usize;
        while let Ok(ev) = rx.try_recv() {
            if let LocalServerEvent::Command(c) = ev
                && c.action == "pause"
            {
                pause_count += 1;
            }
        }
        assert_eq!(pause_count, 1);

        stop_test_server(&cfg, &mgr).await;
    }
}
