use std::collections::{HashMap, HashSet, VecDeque};
use std::sync::Arc;
use std::time::Instant;

use playzi_core::config::ConfigStore;
use playzi_core::lyrics::LyricsClient;
use playzi_core::player::PlayerManager;
use playzi_core::sponsorblock::{SponsorBlockClient, SponsorSegment};
use playzi_core::state::StateStore;
use playzi_core::youtube::{MediaItem, YouTubeClient};
use rand::seq::SliceRandom;
use serde::{Deserialize, Serialize};
use serenity::all::{ChannelId, Context as SerenityContext, GuildId, MessageId, UserId};
use songbird::tracks::TrackHandle;
use tokio::sync::{Mutex, RwLock, broadcast, mpsc};
use tokio::task::JoinHandle;

use crate::config::{BotConfig, GuildConfigStore};

#[derive(Debug, Clone, Copy, Default, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum RoomControlMode {
    #[default]
    Open,
    DjOnly,
    VoteSkip,
}

impl RoomControlMode {
    pub fn label(self) -> &'static str {
        match self {
            Self::Open => "Abierta (todos controlan)",
            Self::DjOnly => "Solo Host/DJ",
            Self::VoteSkip => "Votación para saltar",
        }
    }
}

#[derive(Debug, Clone, Copy, Default, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum RepeatMode {
    #[default]
    Off,
    Track,
    Queue,
}

#[derive(Debug, Clone, Copy, Default, Serialize, Deserialize, PartialEq, Eq, Hash)]
#[serde(rename_all = "snake_case")]
pub enum VideoQuality {
    #[default]
    P720,
    P1080,
    P1440,
    P2160,
}

impl VideoQuality {
    pub fn key(self) -> &'static str {
        match self {
            Self::P720 => "720p",
            Self::P1080 => "1080p",
            Self::P1440 => "1440p",
            Self::P2160 => "2160p",
        }
    }

    pub fn short_label(self) -> &'static str {
        match self {
            Self::P720 => "720p",
            Self::P1080 => "1080p",
            Self::P1440 => "1440p (2K)",
            Self::P2160 => "4K (2160p+)",
        }
    }

    pub fn label(self) -> &'static str {
        match self {
            Self::P720 => "720p (por defecto)",
            Self::P1080 => "1080p (Full HD)",
            Self::P1440 => "1440p (2K)",
            Self::P2160 => "4K / Superior (2160p+)",
        }
    }

    pub fn from_key(raw: &str) -> Option<Self> {
        match raw.trim().to_ascii_lowercase().as_str() {
            "720" | "720p" => Some(Self::P720),
            "1080" | "1080p" => Some(Self::P1080),
            "1440" | "1440p" | "2k" => Some(Self::P1440),
            "2160" | "2160p" | "4k" | "max" | "superior" => Some(Self::P2160),
            _ => None,
        }
    }

    /// Returns the `yt-dlp -f` selector prioritizing browser-playable formats at the requested tier,
    /// falling back gracefully to lower resolutions when the target tier is unavailable.
    pub fn format_selector(self) -> &'static str {
        match self {
            Self::P720 => {
                "bestvideo[ext=mp4][vcodec^=avc1][height<=720]/best[ext=mp4][height<=720]/bestvideo[ext=mp4][height<=720]/best[ext=mp4]/bestvideo[height<=720]"
            }
            Self::P1080 => {
                "bestvideo[ext=mp4][vcodec^=avc1][height>720][height<=1080]/bestvideo[ext=mp4][vcodec^=av01][height>720][height<=1080]/bestvideo[ext=webm][vcodec^=vp9][height>720][height<=1080]/bestvideo[ext=mp4][vcodec^=avc1][height<=720]/best[ext=mp4][height<=720]/bestvideo[ext=mp4][height<=1080]/bestvideo[ext=webm][height<=1080]/best[ext=mp4]/bestvideo"
            }
            Self::P1440 => {
                "bestvideo[ext=mp4][vcodec^=avc1][height>1080][height<=1440]/bestvideo[ext=mp4][vcodec^=av01][height>1080][height<=1440]/bestvideo[ext=webm][vcodec^=vp9][height>1080][height<=1440]/bestvideo[ext=mp4][vcodec^=avc1][height>720][height<=1080]/bestvideo[ext=mp4][vcodec^=av01][height>720][height<=1080]/bestvideo[ext=webm][vcodec^=vp9][height>720][height<=1080]/bestvideo[ext=mp4][vcodec^=avc1][height<=720]/best[ext=mp4][height<=720]/bestvideo[ext=mp4][height<=1440]/bestvideo[ext=webm][height<=1440]/best[ext=mp4]/bestvideo"
            }
            Self::P2160 => {
                "bestvideo[ext=mp4][vcodec^=av01][height>1440]/bestvideo[ext=webm][vcodec^=vp9][height>1440]/bestvideo[ext=mp4][height>1440]/bestvideo[ext=webm][height>1440]/bestvideo[ext=mp4][vcodec^=av01][height>1080][height<=1440]/bestvideo[ext=webm][vcodec^=vp9][height>1080][height<=1440]/bestvideo[ext=mp4][vcodec^=avc1][height>720][height<=1080]/bestvideo[ext=mp4][vcodec^=av01][height>720][height<=1080]/bestvideo[ext=webm][vcodec^=vp9][height>720][height<=1080]/bestvideo[ext=mp4][vcodec^=avc1][height<=720]/best[ext=mp4][height<=720]/bestvideo[ext=mp4]/bestvideo[ext=webm]/best[ext=mp4]/bestvideo"
            }
        }
    }

    /// Returns a Spanish user-facing fallback notice if `actual_height` is below this quality tier.
    pub fn fallback_notice(self, actual_height: Option<u32>) -> Option<String> {
        let actual = actual_height?;
        let min_height = match self {
            Self::P720 => 530,
            Self::P1080 => 721,
            Self::P1440 => 1081,
            Self::P2160 => 1441,
        };
        if actual < min_height {
            Some(format!(
                "No se encontró la fuente en {}; se reproducirá en una calidad menor ({}p).",
                self.short_label(),
                actual
            ))
        } else {
            None
        }
    }
}

impl RepeatMode {
    pub fn next(self) -> Self {
        match self {
            Self::Off => Self::Track,
            Self::Track => Self::Queue,
            Self::Queue => Self::Off,
        }
    }

    pub fn label(self) -> &'static str {
        match self {
            Self::Off => "Desactivado",
            Self::Track => "Repetir canción",
            Self::Queue => "Repetir cola",
        }
    }
}

#[derive(Debug, Clone)]
pub struct QueuedTrack {
    pub video_id: Option<String>,
    pub url: String,
    pub title: String,
    pub channel: String,
    pub duration_secs: Option<u64>,
    pub duration_text: String,
    pub thumbnail: Option<String>,
    pub requested_by: UserId,
    pub requested_by_name: String,
}

impl QueuedTrack {
    pub fn from_media_item(item: MediaItem, requested_by: UserId, requested_by_name: String) -> Self {
        let video_id = playzi_core::youtube::extract_video_id(&item.url)
            .or_else(|| (!item.id.trim().is_empty()).then(|| item.id.clone()));
        let duration_text = if item.duration_text.trim().is_empty() {
            item.duration
                .map(|s| playzi_core::youtube::format_duration(Some(s)))
                .unwrap_or_else(|| "En vivo".to_string())
        } else {
            item.duration_text.clone()
        };
        Self {
            video_id,
            url: item.url,
            title: item.title,
            channel: item.channel,
            duration_secs: item.duration,
            duration_text,
            thumbnail: item.thumbnail,
            requested_by,
            requested_by_name,
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum HubBridgeRole {
    Host,
    Guest,
}

impl HubBridgeRole {
    pub fn label(self) -> &'static str {
        match self {
            Self::Host => "Host",
            Self::Guest => "Invitado",
        }
    }
}

#[derive(Debug, Clone)]
pub enum HubOutboundEvent {
    SyncState,
    AddTrack(QueuedTrack),
    PlaybackControl {
        is_playing: Option<bool>,
        position_secs: Option<f64>,
    },
    Disconnect,
}

pub struct GuildSession {
    pub voice_channel_id: ChannelId,
    pub host_user_id: UserId,
    pub is_temp_channel: bool,
    pub control_mode: RoomControlMode,
    pub fair_queue: bool,
    pub repeat_mode: RepeatMode,
    pub panel_message_id: Option<MessageId>,
    pub current: Option<QueuedTrack>,
    pub current_handle: Option<TrackHandle>,
    pub current_segments: Vec<SponsorSegment>,
    pub track_start_seek_secs: f64,
    pub playback_offset_secs: f64,
    pub playback_started_at: Option<Instant>,
    pub paused: bool,
    pub generation: u64,
    pub queue: VecDeque<QueuedTrack>,
    pub vote_skip_users: HashSet<UserId>,
    pub sponsor_task: Option<JoinHandle<()>>,
    pub cleanup_task: Option<JoinHandle<()>>,
    pub linked_party_code: Option<String>,
    pub hub_bridge_role: Option<HubBridgeRole>,
    pub hub_outbound_tx: Option<mpsc::UnboundedSender<HubOutboundEvent>>,
    pub hub_bridge_task: Option<JoinHandle<()>>,
    pub activity_invite_codes: Vec<String>,
    pub video_quality_notice: Option<String>,
}

impl GuildSession {
    pub fn new(
        voice_channel_id: ChannelId,
        host_user_id: UserId,
        is_temp_channel: bool,
        control_mode: RoomControlMode,
    ) -> Self {
        Self {
            voice_channel_id,
            host_user_id,
            is_temp_channel,
            control_mode,
            fair_queue: true,
            repeat_mode: RepeatMode::Off,
            panel_message_id: None,
            current: None,
            current_handle: None,
            current_segments: Vec::new(),
            track_start_seek_secs: 0.0,
            playback_offset_secs: 0.0,
            playback_started_at: None,
            paused: false,
            generation: 0,
            queue: VecDeque::new(),
            vote_skip_users: HashSet::new(),
            sponsor_task: None,
            cleanup_task: None,
            linked_party_code: None,
            hub_bridge_role: None,
            hub_outbound_tx: None,
            hub_bridge_task: None,
            activity_invite_codes: Vec::new(),
            video_quality_notice: None,
        }
    }

    pub fn current_position_secs(&self) -> f64 {
        if self.paused {
            return self.playback_offset_secs;
        }
        match self.playback_started_at {
            Some(started) => self.playback_offset_secs + started.elapsed().as_secs_f64(),
            None => self.playback_offset_secs,
        }
    }

    pub fn can_control(&self, user_id: UserId, is_admin: bool) -> bool {
        if is_admin || user_id == self.host_user_id {
            return true;
        }
        matches!(self.control_mode, RoomControlMode::Open)
    }

    /// Inserts a track using round-robin fairness when `fair_queue` is enabled,
    /// so one user queueing many tracks does not starve other listeners.
    pub fn enqueue(&mut self, track: QueuedTrack) -> usize {
        if !self.fair_queue || self.queue.is_empty() {
            self.queue.push_back(track);
            return self.queue.len();
        }

        let requester = track.requested_by;
        let existing_by_user = self
            .queue
            .iter()
            .filter(|t| t.requested_by == requester)
            .count();

        let mut counts: HashMap<UserId, usize> = HashMap::new();
        let mut insert_idx = self.queue.len();
        for (idx, item) in self.queue.iter().enumerate() {
            let count = counts.entry(item.requested_by).or_insert(0);
            *count += 1;
            if *count > existing_by_user + 1 {
                insert_idx = idx;
                break;
            }
        }
        self.queue.insert(insert_idx, track);
        insert_idx + 1
    }

    pub fn pop_next_track(&mut self, natural_end: bool) -> Option<QueuedTrack> {
        self.vote_skip_users.clear();
        if natural_end && self.repeat_mode == RepeatMode::Track {
            return self.current.clone();
        }
        if self.repeat_mode == RepeatMode::Queue {
            if let Some(prev) = self.current.clone() {
                self.queue.push_back(prev);
            }
        }
        self.queue.pop_front()
    }

    pub fn shuffle_queue(&mut self) {
        let mut items: Vec<QueuedTrack> = self.queue.drain(..).collect();
        let mut rng = rand::thread_rng();
        items.shuffle(&mut rng);
        self.queue = items.into();
    }

    pub fn disconnect_hub_bridge(&mut self) {
        if let Some(tx) = self.hub_outbound_tx.take() {
            let _ = tx.send(HubOutboundEvent::Disconnect);
        }
        if let Some(task) = self.hub_bridge_task.take() {
            task.abort();
        }
        self.linked_party_code = None;
        self.hub_bridge_role = None;
    }

    pub fn notify_hub(&self, event: HubOutboundEvent) {
        if let Some(tx) = &self.hub_outbound_tx {
            let _ = tx.send(event);
        }
    }

    pub fn cancel_background_tasks(&mut self) {
        if let Some(task) = self.sponsor_task.take() {
            task.abort();
        }
        if let Some(task) = self.cleanup_task.take() {
            task.abort();
        }
        self.disconnect_hub_bridge();
    }
}

#[derive(Debug, Clone)]
pub struct ResolvedAudioStream {
    pub stream_url: String,
    pub http_headers: HashMap<String, String>,
    pub height: Option<u32>,
    pub expires_at: Instant,
}

pub struct BotState {
    pub config: BotConfig,
    pub guild_configs: GuildConfigStore,
    pub youtube: YouTubeClient,
    pub player: PlayerManager,
    pub lyrics: LyricsClient,
    pub sponsorblock: SponsorBlockClient,
    pub http_client: reqwest::Client,
    pub video_client: reqwest::Client,
    pub serenity_ctx: RwLock<Option<SerenityContext>>,
    pub activity_tx: broadcast::Sender<GuildId>,
    pub sessions: RwLock<HashMap<GuildId, Arc<Mutex<GuildSession>>>>,
    pub resolved_streams: RwLock<HashMap<String, ResolvedAudioStream>>,
    pub resolved_videos: RwLock<HashMap<String, ResolvedAudioStream>>,
}

impl BotState {
    pub fn new(config: BotConfig) -> anyhow::Result<Self> {
        let core_config = ConfigStore::load_from_root(&config.repo_root);
        let state_store = StateStore::new(config.data_dir.join("discord-bot-core-state.json"));
        let guild_configs = GuildConfigStore::load(&config.guild_config_path);
        let youtube = YouTubeClient::new()?;
        let player = PlayerManager::new(state_store, core_config);
        let lyrics = LyricsClient::new(config.data_dir.join("lyrics-cache"));
        let sponsorblock = SponsorBlockClient::new();
        let http_client = reqwest::Client::builder()
            .timeout(std::time::Duration::from_secs(15))
            .build()?;
        let video_client = reqwest::Client::builder()
            .connect_timeout(std::time::Duration::from_secs(15))
            .build()?;
        let (activity_tx, _) = broadcast::channel(64);

        Ok(Self {
            config,
            guild_configs,
            youtube,
            player,
            lyrics,
            sponsorblock,
            http_client,
            video_client,
            serenity_ctx: RwLock::new(None),
            activity_tx,
            sessions: RwLock::new(HashMap::new()),
            resolved_streams: RwLock::new(HashMap::new()),
            resolved_videos: RwLock::new(HashMap::new()),
        })
    }

    pub async fn set_serenity_ctx(&self, ctx: SerenityContext) {
        *self.serenity_ctx.write().await = Some(ctx);
    }

    #[allow(dead_code)]
    pub async fn get_serenity_ctx(&self) -> Option<SerenityContext> {
        self.serenity_ctx.read().await.clone()
    }

    pub fn notify_activity(&self, guild_id: GuildId) {
        let _ = self.activity_tx.send(guild_id);
    }

    pub async fn find_guild_by_voice_channel(&self, channel_id: ChannelId) -> Option<GuildId> {
        let entries: Vec<(GuildId, Arc<Mutex<GuildSession>>)> = {
            let guard = self.sessions.read().await;
            guard.iter().map(|(&gid, s)| (gid, s.clone())).collect()
        };
        for (gid, session_arc) in entries {
            if session_arc.lock().await.voice_channel_id == channel_id {
                return Some(gid);
            }
        }
        None
    }

    pub async fn get_session(&self, guild_id: GuildId) -> Option<Arc<Mutex<GuildSession>>> {
        self.sessions.read().await.get(&guild_id).cloned()
    }

    pub async fn insert_session(
        &self,
        guild_id: GuildId,
        session: GuildSession,
    ) -> Arc<Mutex<GuildSession>> {
        let arc = Arc::new(Mutex::new(session));
        self.sessions.write().await.insert(guild_id, arc.clone());
        arc
    }

    pub async fn remove_session(&self, guild_id: GuildId) -> Option<Arc<Mutex<GuildSession>>> {
        self.sessions.write().await.remove(&guild_id)
    }
}

/// Parses seek timestamps like `"90"`, `"1:30"`, or `"1:02:15"` into seconds.
pub fn parse_timestamp_secs(raw: &str) -> Option<f64> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return None;
    }
    let parts: Vec<&str> = trimmed.split(':').collect();
    match parts.as_slice() {
        [secs] => secs.parse::<f64>().ok().filter(|v| v.is_finite() && *v >= 0.0),
        [mins, secs] => {
            let m = mins.parse::<u64>().ok()?;
            let s = secs.parse::<f64>().ok().filter(|v| v.is_finite() && *v >= 0.0)?;
            Some((m as f64) * 60.0 + s)
        }
        [hours, mins, secs] => {
            let h = hours.parse::<u64>().ok()?;
            let m = mins.parse::<u64>().ok()?;
            let s = secs.parse::<f64>().ok().filter(|v| v.is_finite() && *v >= 0.0)?;
            Some((h as f64) * 3600.0 + (m as f64) * 60.0 + s)
        }
        _ => None,
    }
}

/// Computes the required vote-skip threshold for `human_listeners` (excluding bots).
pub fn vote_skip_threshold(human_listeners: usize) -> usize {
    if human_listeners <= 1 {
        1
    } else {
        (human_listeners / 2) + 1
    }
}
