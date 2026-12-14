use super::*;

pub const DEFAULT_PARTY_PORT: u16 = 8766;
pub(super) const ROOM_CODE_ALPHABET: &[u8] = b"ABCDEFGHJKLMNPQRSTUVWXYZ23456789";

#[derive(Debug, Clone, Copy, Default, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum QueuePolicy {
    HostOnly,
    #[default]
    All,
    Selected,
}

#[derive(Debug, Clone, Copy, Default, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum PartyRole {
    #[default]
    Idle,
    Host,
    Guest,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase", default)]
pub struct PartyUserRef {
    pub user_id: String,
    pub display_name: String,
    pub google_account_name: String,
}

impl From<&UserProfile> for PartyUserRef {
    fn from(p: &UserProfile) -> Self {
        Self {
            user_id: p.user_id.clone(),
            display_name: p.display_name.clone(),
            google_account_name: p.google_account_name.clone(),
        }
    }
}

#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase", default)]
pub struct ParticipantPermissions {
    pub can_seek: bool,
    pub can_play_pause: bool,
    pub can_remove_queue: bool,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase", default)]
pub struct PartyParticipant {
    pub user_id: String,
    pub display_name: String,
    pub google_account_name: String,
    pub is_host: bool,
    pub can_queue: bool,
    pub can_seek: bool,
    pub can_play_pause: bool,
    pub can_remove_queue: bool,
    pub joined_at: String,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase", default)]
pub struct PartyQueueItem {
    pub id: String,
    pub url: String,
    pub title: String,
    pub thumbnail: String,
    pub channel: String,
    pub duration_text: String,
    pub source_context: String,
    pub added_by: PartyUserRef,
    pub added_at: String,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct AddQueueItemInput {
    pub url: String,
    pub title: String,
    pub thumbnail: String,
    pub channel: String,
    pub duration_text: String,
    pub source_context: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct PartyPlaybackState {
    pub current_index: Option<usize>,
    pub is_playing: bool,
    pub position_secs: f64,
    pub updated_at_ms: i64,
    pub updated_by: String,
    pub playback_rate: f64,
    pub repeat: String,
    pub shuffle: bool,
    pub version: u64,
}

impl Default for PartyPlaybackState {
    fn default() -> Self {
        Self {
            current_index: None,
            is_playing: false,
            position_secs: 0.0,
            updated_at_ms: Utc::now().timestamp_millis(),
            updated_by: String::new(),
            playback_rate: 1.0,
            repeat: "none".to_string(),
            shuffle: false,
            version: 0,
        }
    }
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct WireRoomState {
    pub room_code: String,
    pub host_user_id: String,
    pub host_name: String,
    pub queue_policy: QueuePolicy,
    pub allowed_queue_user_ids: Vec<String>,
    pub participants: Vec<PartyParticipant>,
    pub queue: Vec<PartyQueueItem>,
    pub playback: PartyPlaybackState,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct PartyRoomSnapshot {
    pub active: bool,
    pub role: PartyRole,
    pub connected: bool,
    pub room_code: String,
    pub host_user_id: String,
    pub host_name: String,
    pub bind_port: Option<u16>,
    pub local_ws_url: String,
    pub public_ws_url: String,
    pub invite_url: String,
    pub tunnel_running: bool,
    pub tunnel_error: String,
    pub relay_connected: bool,
    pub relay_error: String,
    pub room_access: String,
    pub queue_policy: QueuePolicy,
    pub allowed_queue_user_ids: Vec<String>,
    pub can_self_queue: bool,
    pub can_self_seek: bool,
    pub can_self_play_pause: bool,
    pub can_self_remove_queue: bool,
    pub self_user_id: String,
    pub participants: Vec<PartyParticipant>,
    pub queue: Vec<PartyQueueItem>,
    pub playback: PartyPlaybackState,
    pub last_error: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum PartyEvent {
    State { snapshot: PartyRoomSnapshot },
    Notice { level: String, message: String },
    Reaction {
        #[serde(rename = "fromUserId")]
        from_user_id: String,
        #[serde(rename = "fromName")]
        from_name: String,
        emoji: String,
        mood: String,
    },
}

#[derive(Debug, Clone, Default, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct StartHostRequest {
    pub port: Option<u16>,
    pub room_code: Option<String>,
    pub public_host: Option<String>,
    pub queue_policy: Option<QueuePolicy>,
    pub allowed_queue_user_ids: Option<Vec<String>>,
    pub start_tunnel: Option<bool>,
    pub use_relay: Option<bool>,
    pub room_access: Option<String>,
    pub initial_queue: Option<Vec<AddQueueItemInput>>,
    pub initial_index: Option<usize>,
    pub initial_position_secs: Option<f64>,
    pub initial_is_playing: Option<bool>,
}

#[derive(Debug, Clone, Default, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct JoinSessionRequest {
    pub invite: String,
    pub room_code: Option<String>,
}

#[derive(Debug, Clone, Default, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct PlaybackSyncUpdate {
    pub current_index: Option<usize>,
    pub is_playing: Option<bool>,
    pub position_secs: Option<f64>,
    pub playback_rate: Option<f64>,
    pub repeat: Option<String>,
    pub shuffle: Option<bool>,
}

#[derive(Debug, Clone, Default, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct PolicyUpdateRequest {
    pub queue_policy: QueuePolicy,
    pub allowed_queue_user_ids: Option<Vec<String>>,
}

#[derive(Debug, Clone, Default, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct ParticipantPermissionsUpdateRequest {
    pub user_id: String,
    pub can_seek: Option<bool>,
    pub can_play_pause: Option<bool>,
    pub can_remove_queue: Option<bool>,
}

#[derive(Debug, Clone, Default, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct FriendUpsertRequest {
    pub user_id: String,
    pub display_name: String,
    pub google_account_name: Option<String>,
    pub note: Option<String>,
    pub default_allow_queue: Option<bool>,
}

#[derive(Debug, Clone, Default, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct ProfileUpdateRequest {
    pub display_name: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(tag = "type", rename_all = "snake_case")]
pub(super) enum ClientMessage {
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
    Reaction {
        emoji: String,
        mood: String,
    },
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(tag = "type", rename_all = "snake_case")]
pub(super) enum ServerMessage {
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
    Reaction {
        from_user_id: String,
        from_name: String,
        emoji: String,
        mood: String,
    },
}

pub(super) struct ConnectedClient {
    pub(super) user: PartyUserRef,
    pub(super) joined_at: String,
    pub(super) tx: mpsc::UnboundedSender<ServerMessage>,
}

pub(super) struct HostSessionState {
    pub(super) room_code: String,
    pub(super) host_user: PartyUserRef,
    pub(super) bind_port: u16,
    pub(super) local_ws_url: String,
    pub(super) public_ws_url: String,
    pub(super) queue_policy: QueuePolicy,
    pub(super) allowed_queue_user_ids: HashSet<String>,
    pub(super) user_permissions: HashMap<String, ParticipantPermissions>,
    pub(super) queue: Vec<PartyQueueItem>,
    pub(super) playback: PartyPlaybackState,
    pub(super) clients: HashMap<String, ConnectedClient>,
    pub(super) shutdown_tx: watch::Sender<bool>,
    pub(super) tunnel_child: Option<Child>,
    pub(super) tunnel_running: bool,
    pub(super) tunnel_error: String,
    pub(super) relay_connected: bool,
    pub(super) relay_error: String,
    pub(super) room_access: String,
    pub(super) http_room_endpoint: Option<String>,
    pub(super) host_secret: String,
}

pub(super) struct GuestSessionState {
    pub(super) room_code: String,
    pub(super) invite_url: String,
    pub(super) self_user_id: String,
    pub(super) connected: bool,
    pub(super) wire_state: WireRoomState,
    pub(super) last_error: String,
    pub(super) outbound_tx: mpsc::UnboundedSender<ClientMessage>,
    pub(super) shutdown_tx: watch::Sender<bool>,
}

pub(super) enum SessionMode {
    Idle,
    Host(HostSessionState),
    Guest(GuestSessionState),
}

pub(super) struct PartyManagerInner {
    pub(super) state_store: StateStore,
    pub(super) config: Option<ConfigStore>,
    pub(super) mode: RwLock<SessionMode>,
    pub(super) events_tx: broadcast::Sender<PartyEvent>,
}

#[derive(Clone)]
pub struct PartyManager {
    pub(super) inner: Arc<PartyManagerInner>,
}

