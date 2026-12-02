use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::process::{Child, Command as StdCommand, Stdio};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use tokio::process::Command as TokioCommand;
use tokio::sync::{Semaphore, broadcast};
use url::Url;
use uuid::Uuid;

use crate::config::ConfigStore;
use crate::cookies::CookieStore;
use crate::error::{CoreError, Result};
use crate::history::add_history_event;
use crate::state::StateStore;
use crate::youtube::{extract_video_id, format_duration, is_youtube_url};
use crate::yt_worker::YtWorkerClient;

const EVENT_CHANNEL_CAPACITY: usize = 64;
const DEFAULT_STREAM_CACHE_TTL_SECS: u64 = 1800;
const STREAM_URL_FALLBACK_TTL_SECS: u64 = 3 * 3600;
const STREAM_UPGRADE_COOLDOWN_SECS: u64 = 15;
const BG_UPGRADE_MAX_CONCURRENT: usize = 2;
const BOT_CHECK_COOLDOWN_SECS: u64 = 180;
const EXPIRE_SAFETY_MARGIN_SECS: i64 = 60;
#[cfg(windows)]
const CREATE_NO_WINDOW: u32 = 0x0800_0000;
const DEFAULT_USER_AGENT: &str =
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/143 Safari/537.36";
const IOS_INNERTUBE_CLIENT_VERSION: &str = "20.10.4";
const IOS_INNERTUBE_USER_AGENT: &str =
    "com.google.ios.youtube/20.10.4 (iPhone16,2; U; CPU iOS 18_3_2 like Mac OS X;)";
const INNERTUBE_PLAYER_URL: &str = "https://www.youtube.com/youtubei/v1/player?prettyPrint=false";

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum PlayerBackend {
    Mpv,
    Vlc,
}

impl PlayerBackend {
    pub fn parse(value: &str) -> Option<Self> {
        match value.trim().to_lowercase().as_str() {
            "mpv" => Some(Self::Mpv),
            "vlc" => Some(Self::Vlc),
            _ => None,
        }
    }

    pub fn as_str(&self) -> &'static str {
        match self {
            Self::Mpv => "mpv",
            Self::Vlc => "vlc",
        }
    }
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PlayRequest {
    pub target: String,
    pub player: Option<String>,
    pub title: Option<String>,
    pub thumbnail: Option<String>,
    pub channel: Option<String>,
    pub quality: Option<String>,
    #[serde(default)]
    pub audio_only: bool,
    pub wid: Option<i64>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PlayResponse {
    pub ok: bool,
    pub player: String,
    pub executable: String,
    pub target: String,
    pub session_id: String,
    pub ipc_endpoint: Option<String>,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct StreamFormat {
    pub format_id: String,
    pub url: String,
    pub ext: String,
    pub vcodec: String,
    pub acodec: String,
    pub width: Option<u32>,
    pub height: Option<u32>,
    pub fps: Option<f64>,
    pub tbr: Option<f64>,
    pub abr: Option<f64>,
    pub language: Option<String>,
    pub language_name: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub mime_type: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub init_range: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub index_range: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub asr: Option<u32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub audio_channels: Option<u32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub content_length: Option<u64>,
    #[serde(default)]
    pub http_headers: HashMap<String, String>,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct AudioTrack {
    pub lang: String,
    pub label: String,
    pub format_id: String,
    pub abr: Option<f64>,
    pub acodec: String,
    pub is_default: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ResolvedStreamInfo {
    pub item: Value,
    pub duration: f64,
    pub quality: String,
    pub stream_url: Option<String>,
    pub video: Option<StreamFormat>,
    pub audio: Option<StreamFormat>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub hls_audio: Option<StreamFormat>,
    pub audio_tracks: Vec<AudioTrack>,
    #[serde(default)]
    pub available_qualities: Vec<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub loudness_db: Option<f64>,
    pub expires_at: Option<i64>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct PlaylistItem {
    pub id: String,
    pub url: String,
    pub title: String,
    pub channel: String,
    pub thumbnail: String,
    pub duration_text: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct PlaybackState {
    pub active: bool,
    pub paused: bool,
    pub position_secs: f64,
    pub duration_secs: f64,
    pub volume: f64,
    pub muted: bool,
    pub title: String,
    pub target: String,
    pub backend: String,
    pub hwdec: String,
    pub audio_only: bool,
    pub session_id: Option<String>,
    pub ipc_endpoint: Option<String>,
    pub error: Option<String>,
}

impl Default for PlaybackState {
    fn default() -> Self {
        Self {
            active: false,
            paused: false,
            position_secs: 0.0,
            duration_secs: 0.0,
            volume: 100.0,
            muted: false,
            title: String::new(),
            target: String::new(),
            backend: "mpv".into(),
            hwdec: "auto-safe".into(),
            audio_only: false,
            session_id: None,
            ipc_endpoint: None,
            error: None,
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PlayerEvent {
    pub kind: String,
    pub state: PlaybackState,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PlayerCapabilities {
    pub mpv_available: bool,
    pub mpv_path: String,
    pub vlc_available: bool,
    pub vlc_path: String,
    pub ytdlp_available: bool,
    pub ytdlp_path: String,
    pub hwdec_mode: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(tag = "action", rename_all = "camelCase")]
pub enum PlayerControlCommand {
    Pause { paused: bool },
    TogglePause,
    Seek { seconds: f64, #[serde(default)] relative: bool },
    SetVolume { volume: f64 },
    SetMute { muted: bool },
    SetAudioTrack { track: String },
    LoadFile { url: String, title: Option<String>, #[serde(default)] audio_only: bool },
    Stop,
}

#[derive(Clone)]
pub(crate) struct CachedRawVideo {
    pub(crate) item: Value,
    pub(crate) duration: f64,
    pub(crate) formats: Vec<StreamFormat>,
    pub(crate) direct_url: Option<String>,
    pub(crate) loudness_db: Option<f64>,
    pub(crate) expires_at: Option<i64>,
    pub(crate) cached_at: Instant,
    pub(crate) from_ytdlp: bool,
}

impl CachedRawVideo {
    pub(crate) fn project(&self, quality: &str, audio_only: bool) -> ResolvedStreamInfo {
        self.project_with_audio_lang(quality, audio_only, None)
    }

    pub(crate) fn project_with_audio_lang(
        &self,
        quality: &str,
        audio_only: bool,
        audio_lang: Option<&str>,
    ) -> ResolvedStreamInfo {
        let max_h = quality_to_height(quality);
        let selected_hls_audio = select_best_hls_audio_for_lang(&self.formats, audio_lang);
        let selected_audio = select_best_audio_for_lang(&self.formats, audio_lang);
        let has_dash_audio = selected_audio.as_ref().is_some_and(is_dash_format);
        let available_qualities = if audio_only {
            Vec::new()
        } else {
            extract_available_qualities(&self.formats, selected_hls_audio.is_some(), has_dash_audio)
        };
        let selected_video = if audio_only {
            None
        } else {
            select_best_video_for_lang(
                &self.formats,
                max_h,
                selected_hls_audio.is_some(),
                has_dash_audio,
                audio_lang,
            )
        };
        let audio_tracks = extract_audio_tracks(&self.formats);

        let stream_url = self.direct_url.clone().or_else(|| {
            if audio_only {
                selected_audio.as_ref().map(|a| a.url.clone())
            } else {
                selected_video
                    .as_ref()
                    .map(|v| v.url.clone())
                    .or_else(|| selected_audio.as_ref().map(|a| a.url.clone()))
            }
        });

        let mut expires_candidates = Vec::new();
        if let Some(exp) = self.expires_at {
            expires_candidates.push(exp);
        }
        if let Some(v) = &selected_video {
            if let Some(exp) = extract_url_expire(&v.url) {
                expires_candidates.push(exp);
            }
        }
        if let Some(a) = &selected_audio {
            if let Some(exp) = extract_url_expire(&a.url) {
                expires_candidates.push(exp);
            }
        }
        if let Some(u) = &stream_url {
            if let Some(exp) = extract_url_expire(u) {
                expires_candidates.push(exp);
            }
        }
        let expires_at = expires_candidates.into_iter().min();

        ResolvedStreamInfo {
            item: self.item.clone(),
            duration: self.duration,
            quality: quality.to_string(),
            stream_url,
            video: selected_video,
            audio: selected_audio,
            hls_audio: selected_hls_audio,
            audio_tracks,
            available_qualities,
            loudness_db: self.loudness_db,
            expires_at,
        }
    }
}

type InFlightMap = HashMap<String, broadcast::Sender<std::result::Result<CachedRawVideo, String>>>;
type UpgradeInFlightMap = HashMap<String, broadcast::Sender<std::result::Result<(), String>>>;

#[derive(Debug, Clone)]
pub struct UpstreamStreamEntry {
    pub url: String,
    pub content_length: Option<u64>,
    pub user_agent: Option<String>,
    pub upgraded: bool,
    pub verified: bool,
    pub len_mismatch: bool,
    pub expires_at: Option<i64>,
    pub updated_at: Instant,
    pub last_accessed: Instant,
}

impl UpstreamStreamEntry {
    pub fn is_expired(&self) -> bool {
        if let Some(exp) = self.expires_at {
            return now_unix_secs() >= exp - EXPIRE_SAFETY_MARGIN_SECS;
        }
        self.updated_at.elapsed() > Duration::from_secs(STREAM_URL_FALLBACK_TTL_SECS)
    }

    pub fn can_refresh_on_403(&self) -> bool {
        if self.len_mismatch {
            return false;
        }
        if !self.upgraded {
            return true;
        }
        self.updated_at.elapsed() >= Duration::from_secs(STREAM_UPGRADE_COOLDOWN_SECS)
    }
}

struct ManagedSession {
    child: Option<Child>,
    ipc_endpoint: Option<String>,
}

impl Drop for ManagedSession {
    fn drop(&mut self) {
        if let Some(mut child) = self.child.take() {
            let _ = child.kill();
            let _ = child.wait();
        }
    }
}

#[derive(Clone)]
pub struct PlayerManager {
    state_store: StateStore,
    config: ConfigStore,
    ytdlp_override: Option<String>,
    raw_cache: Arc<Mutex<HashMap<String, CachedRawVideo>>>,
    in_flight: Arc<Mutex<InFlightMap>>,
    stream_urls: Arc<Mutex<HashMap<(String, String), UpstreamStreamEntry>>>,
    upgrade_in_flight: Arc<Mutex<UpgradeInFlightMap>>,
    bg_upgrade_sem: Arc<Semaphore>,
    bot_check_until: Arc<Mutex<Option<Instant>>>,
    loudness_cache: Arc<Mutex<HashMap<String, Option<f64>>>>,
    loudness_client: reqwest::Client,
    innertube_client: reqwest::Client,
    yt_worker: YtWorkerClient,
    playback: Arc<Mutex<PlaybackState>>,
    session: Arc<Mutex<ManagedSession>>,
    events: broadcast::Sender<PlayerEvent>,
}

impl PlayerManager {
    pub fn new(state_store: StateStore, config: ConfigStore) -> Self {
        let (events, _) = broadcast::channel(EVENT_CHANNEL_CAPACITY);
        let loudness_client = reqwest::Client::builder()
            .user_agent(DEFAULT_USER_AGENT)
            .timeout(Duration::from_secs(4))
            .build()
            .unwrap_or_else(|_| reqwest::Client::new());
        let innertube_client = reqwest::Client::builder()
            .connect_timeout(Duration::from_secs(4))
            .timeout(Duration::from_secs(6))
            .pool_max_idle_per_host(8)
            .tcp_nodelay(true)
            .build()
            .unwrap_or_else(|_| reqwest::Client::new());
        let yt_worker = YtWorkerClient::new(config.clone());
        Self {
            state_store,
            config,
            ytdlp_override: None,
            raw_cache: Arc::new(Mutex::new(HashMap::new())),
            in_flight: Arc::new(Mutex::new(HashMap::new())),
            stream_urls: Arc::new(Mutex::new(HashMap::new())),
            upgrade_in_flight: Arc::new(Mutex::new(HashMap::new())),
            bg_upgrade_sem: Arc::new(Semaphore::new(BG_UPGRADE_MAX_CONCURRENT)),
            bot_check_until: Arc::new(Mutex::new(None)),
            loudness_cache: Arc::new(Mutex::new(HashMap::new())),
            loudness_client,
            innertube_client,
            yt_worker,
            playback: Arc::new(Mutex::new(PlaybackState::default())),
            session: Arc::new(Mutex::new(ManagedSession {
                child: None,
                ipc_endpoint: None,
            })),
            events,
        }
    }

    pub fn with_ytdlp_bin(mut self, bin: impl Into<String>) -> Self {
        self.ytdlp_override = Some(bin.into());
        self
    }

    pub fn subscribe(&self) -> broadcast::Receiver<PlayerEvent> {
        self.events.subscribe()
    }

    pub fn playback_state(&self) -> PlaybackState {
        let mut guard = self.playback.lock().expect("playback lock");
        // Refresh active status if child exited
        if guard.active {
            let mut sess = self.session.lock().expect("session lock");
            if let Some(child) = sess.child.as_mut() {
                if let Ok(Some(_)) = child.try_wait() {
                    sess.child = None;
                    sess.ipc_endpoint = None;
                    guard.active = false;
                    guard.paused = false;
                    guard.ipc_endpoint = None;
                }
            }
        }
        guard.clone()
    }

    /// Appends a single timestamped diagnostic line to `data/web-player.log` (auto-rotated at 1 MiB).
    pub fn log_web_player(&self, source: &str, event: &str, details: &str) {
        let cfg = self.config.snapshot();
        let log_path = cfg.data_dir.join("web-player.log");
        append_web_player_log(&log_path, source, event, details);
    }

    pub fn capabilities(&self) -> PlayerCapabilities {
        let cfg = self.config.snapshot();
        let mpv_path = resolve_player_binary(PlayerBackend::Mpv, &cfg.mpv_path, &cfg.root);
        let vlc_path = resolve_player_binary(PlayerBackend::Vlc, &cfg.vlc_path, &cfg.root);
        let ytdlp_path = self.resolve_ytdlp_bin();
        PlayerCapabilities {
            mpv_available: binary_exists(&mpv_path),
            mpv_path,
            vlc_available: binary_exists(&vlc_path),
            vlc_path,
            ytdlp_available: binary_exists(&ytdlp_path),
            ytdlp_path,
            hwdec_mode: "auto-safe".into(),
        }
    }

    pub fn resolve_ytdlp_bin(&self) -> String {
        if let Some(custom) = &self.ytdlp_override {
            if !custom.trim().is_empty() {
                return custom.clone();
            }
        }
        let cfg = self.config.snapshot();
        discover_ytdlp_binary(&cfg.root)
    }

    fn resolve_cookie_file(&self) -> Option<PathBuf> {
        let cfg = self.config.snapshot();
        let store = CookieStore::new(&cfg.root, &cfg.data_dir);
        let configured = if cfg.cookies_file.trim().is_empty() {
            None
        } else {
            Some(cfg.cookies_file.as_str())
        };
        store.resolve_cookie_file(configured).ok()
    }

    fn is_bot_check_active(&self) -> bool {
        let mut guard = self.bot_check_until.lock().expect("bot_check_until lock");
        match *guard {
            Some(until) if Instant::now() < until => true,
            Some(_) => {
                *guard = None;
                false
            }
            None => false,
        }
    }

    fn mark_bot_check_active(&self) {
        let mut guard = self.bot_check_until.lock().expect("bot_check_until lock");
        *guard = Some(Instant::now() + Duration::from_secs(BOT_CHECK_COOLDOWN_SECS));
    }

    /// Launches playback in `mpv` (with GPU hwdec + JSON IPC + optional `--wid`) or `vlc`,
    /// validates local paths against `MEDIA_ROOT`, and records a play event in history.
    pub fn play(&self, req: PlayRequest) -> Result<PlayResponse> {
        let cfg = self.config.snapshot();
        let selected_name = req
            .player
            .as_deref()
            .filter(|s| !s.trim().is_empty())
            .unwrap_or(&cfg.default_player);
        let backend = PlayerBackend::parse(selected_name)
            .ok_or_else(|| CoreError::Validation(format!("Unsupported player: {selected_name}")))?;

        let exe = match backend {
            PlayerBackend::Mpv => resolve_player_binary(PlayerBackend::Mpv, &cfg.mpv_path, &cfg.root),
            PlayerBackend::Vlc => resolve_player_binary(PlayerBackend::Vlc, &cfg.vlc_path, &cfg.root),
        };
        if exe.trim().is_empty() {
            return Err(CoreError::Validation(format!(
                "Player executable is not configured for {}",
                backend.as_str()
            )));
        }
        if !binary_exists(&exe) {
            return Err(CoreError::External(format!(
                "Configured {} executable was not found: {}",
                backend.as_str(),
                exe
            )));
        }

        let target = validate_play_target(&req.target, &cfg.media_root)?;
        let quality = req
            .quality
            .as_deref()
            .filter(|s| !s.trim().is_empty())
            .unwrap_or(&cfg.playback_quality);

        // Stop any previous managed session cleanly before spawning a new one
        let _ = self.stop();

        let session_id = format!("play-{}", Uuid::new_v4());
        let ipc_endpoint = if backend == PlayerBackend::Mpv {
            Some(build_ipc_endpoint(&session_id))
        } else {
            None
        };

        let ytdlp_bin = self.resolve_ytdlp_bin();
        let cookie_file = self.resolve_cookie_file();
        let ytdlp_cache = cfg.data_dir.join("ytdlp_cache");
        let js_runtime = resolve_js_runtime();
        let title_for_player = req
            .title
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty());

        let log_path = cfg.data_dir.join("player.log");

        let args = if backend == PlayerBackend::Vlc && is_youtube_url(&target) {
            match resolve_vlc_stream_urls(
                &ytdlp_bin,
                &ytdlp_cache,
                js_runtime.as_ref(),
                cookie_file.as_deref(),
                &target,
                quality,
                req.audio_only,
            ) {
                Ok((stream_url, audio_slave)) => build_vlc_args(
                    &stream_url,
                    req.audio_only,
                    audio_slave.as_deref(),
                    title_for_player,
                ),
                Err(err) => {
                    append_player_log(
                        &log_path,
                        &format!("[playzi] VLC yt-dlp resolution failed for {target}: {err}\n"),
                    );
                    return Err(err);
                }
            }
        } else if backend == PlayerBackend::Mpv {
            build_mpv_args_with_ytdlp(
                &target,
                quality,
                req.audio_only,
                req.wid,
                ipc_endpoint.as_deref(),
                &ytdlp_bin,
                Some(&ytdlp_cache),
                js_runtime.as_ref(),
                None,
            )
        } else {
            build_player_args(
                backend,
                &target,
                quality,
                req.audio_only,
                req.wid,
                ipc_endpoint.as_deref(),
                &ytdlp_bin,
                cookie_file.as_deref(),
            )
        };

        let (stdout_cfg, stderr_cfg) = prepare_player_log_stdio(&log_path, backend, &exe, &args);

        let mut cmd = StdCommand::new(&exe);
        cmd.args(&args)
            .stdin(Stdio::null())
            .stdout(stdout_cfg)
            .stderr(stderr_cfg);
        #[cfg(windows)]
        {
            use std::os::windows::process::CommandExt;
            cmd.creation_flags(CREATE_NO_WINDOW);
        }
        let child = cmd
            .spawn()
            .map_err(|err| {
                CoreError::External(format!(
                    "Failed to launch {} ({}): {}",
                    backend.as_str(),
                    exe,
                    err
                ))
            })?;

        {
            let mut sess = self.session.lock().expect("session lock");
            sess.child = Some(child);
            sess.ipc_endpoint = ipc_endpoint.clone();
        }

        let title = req
            .title
            .clone()
            .filter(|s| !s.trim().is_empty())
            .unwrap_or_else(|| target.clone());

        let new_state = {
            let mut st = self.playback.lock().expect("playback lock");
            st.active = true;
            st.paused = false;
            st.position_secs = 0.0;
            st.duration_secs = 0.0;
            st.title = title.clone();
            st.target = target.clone();
            st.backend = backend.as_str().to_string();
            st.hwdec = if backend == PlayerBackend::Mpv {
                "auto-safe".into()
            } else {
                "external".into()
            };
            st.audio_only = req.audio_only;
            st.session_id = Some(session_id.clone());
            st.ipc_endpoint = ipc_endpoint.clone();
            st.error = None;
            st.clone()
        };

        self.emit_event("started", new_state);

        let url_field = if target.starts_with("http://") || target.starts_with("https://") {
            target.clone()
        } else {
            String::new()
        };
        let _ = add_history_event(
            &self.state_store,
            json!({
                "id": session_id,
                "action": "play",
                "title": title,
                "url": url_field,
                "target": target,
                "player": backend.as_str(),
                "thumbnail": req.thumbnail.unwrap_or_default(),
                "channel": req.channel.unwrap_or_default(),
            }),
        );

        Ok(PlayResponse {
            ok: true,
            player: backend.as_str().to_string(),
            executable: exe,
            target,
            session_id,
            ipc_endpoint,
        })
    }

    /// Stops any active managed player process and resets playback state.
    pub fn stop(&self) -> Result<PlaybackState> {
        {
            let mut sess = self.session.lock().expect("session lock");
            if let Some(ref endpoint) = sess.ipc_endpoint {
                let _ = send_mpv_ipc_json(endpoint, &json!({ "command": ["quit"] }));
            }
            if let Some(mut child) = sess.child.take() {
                let _ = child.kill();
                let _ = child.wait();
            }
            sess.ipc_endpoint = None;
        }

        let updated = {
            let mut st = self.playback.lock().expect("playback lock");
            st.active = false;
            st.paused = false;
            st.position_secs = 0.0;
            st.ipc_endpoint = None;
            st.clone()
        };

        self.emit_event("stopped", updated.clone());
        Ok(updated)
    }

    /// Gracefully stops any managed external player and the persistent yt-worker process.
    pub async fn shutdown(&self) {
        let _ = self.stop();
        self.yt_worker.shutdown().await;
    }

    /// Sends a control command to the active `mpv` JSON IPC server and updates local state.
    pub fn control(&self, cmd: PlayerControlCommand) -> Result<PlaybackState> {
        if matches!(cmd, PlayerControlCommand::Stop) {
            return self.stop();
        }

        let endpoint = {
            let sess = self.session.lock().expect("session lock");
            sess.ipc_endpoint.clone()
        };

        let Some(endpoint) = endpoint else {
            return Err(CoreError::Validation(
                "No active mpv IPC session to control".into(),
            ));
        };

        let ipc_payload = build_mpv_ipc_command(&cmd);
        send_mpv_ipc_json(&endpoint, &ipc_payload)?;

        let updated = {
            let mut st = self.playback.lock().expect("playback lock");
            match cmd {
                PlayerControlCommand::Pause { paused } => st.paused = paused,
                PlayerControlCommand::TogglePause => st.paused = !st.paused,
                PlayerControlCommand::Seek { seconds, relative } => {
                    if relative {
                        st.position_secs = (st.position_secs + seconds).max(0.0);
                    } else {
                        st.position_secs = seconds.max(0.0);
                    }
                }
                PlayerControlCommand::SetVolume { volume } => {
                    st.volume = volume.clamp(0.0, 150.0);
                }
                PlayerControlCommand::SetMute { muted } => st.muted = muted,
                PlayerControlCommand::LoadFile {
                    url,
                    title,
                    audio_only,
                } => {
                    st.target = url.clone();
                    st.title = title.unwrap_or(url);
                    st.audio_only = audio_only;
                    st.paused = false;
                    st.position_secs = 0.0;
                }
                PlayerControlCommand::SetAudioTrack { .. } | PlayerControlCommand::Stop => {}
            }
            st.clone()
        };

        self.emit_event("updated", updated.clone());
        Ok(updated)
    }

    /// Resolves direct video/audio streams and metadata via `yt-dlp --dump-single-json`,
    /// with expiry-aware in-memory caching.
    pub async fn resolve_stream(
        &self,
        url: &str,
        quality: Option<&str>,
        audio_only: bool,
    ) -> Result<ResolvedStreamInfo> {
        self.resolve_stream_with_refresh(url, quality, audio_only, false)
            .await
    }

    /// Resolves direct video/audio streams, optionally bypassing and replacing any cached entry.
    pub async fn resolve_stream_with_refresh(
        &self,
        url: &str,
        quality: Option<&str>,
        audio_only: bool,
        force_refresh: bool,
    ) -> Result<ResolvedStreamInfo> {
        self.resolve_stream_with_options(url, quality, audio_only, force_refresh, None)
            .await
    }

    /// Resolves direct video/audio streams with optional cache bypass and audio language selection.
    pub async fn resolve_stream_with_options(
        &self,
        url: &str,
        quality: Option<&str>,
        audio_only: bool,
        force_refresh: bool,
        audio_lang: Option<&str>,
    ) -> Result<ResolvedStreamInfo> {
        self.resolve_stream_with_prefetch(
            url,
            quality,
            audio_only,
            force_refresh,
            audio_lang,
            false,
        )
        .await
    }

    /// Resolves direct video/audio streams, optionally marking the request as a background prefetch
    /// (which warms the fast InnerTube cache without spawning heavy `yt-dlp` upgrade subprocesses).
    pub async fn resolve_stream_with_prefetch(
        &self,
        url: &str,
        quality: Option<&str>,
        audio_only: bool,
        force_refresh: bool,
        audio_lang: Option<&str>,
        is_prefetch: bool,
    ) -> Result<ResolvedStreamInfo> {
        let trimmed = url.trim();
        validate_http_url(trimmed)?;
        let cfg = self.config.snapshot();
        let qual = quality
            .filter(|q| !q.trim().is_empty())
            .unwrap_or(&cfg.playback_quality);
        let norm_lang = audio_lang.map(str::trim).filter(|s| !s.is_empty());
        let raw = self
            .resolve_raw_video(trimmed, force_refresh, is_prefetch)
            .await?;
        Ok(raw.project_with_audio_lang(qual, audio_only, norm_lang))
    }

    /// Generates an in-memory DASH `.mpd` manifest for a video URL using the cached or resolved formats.
    /// When `quality` is `"audio"`, emits an audio-only DASH manifest (no video AdaptationSet).
    pub async fn resolve_dash_manifest(
        &self,
        url: &str,
        quality: Option<&str>,
        proxy_prefix: &str,
    ) -> Result<String> {
        self.resolve_dash_manifest_with_lang(url, quality, proxy_prefix, None)
            .await
    }

    /// Generates an in-memory DASH `.mpd` manifest with an optional preferred `audio_lang`.
    pub async fn resolve_dash_manifest_with_lang(
        &self,
        url: &str,
        quality: Option<&str>,
        proxy_prefix: &str,
        audio_lang: Option<&str>,
    ) -> Result<String> {
        let audio_only = quality.is_some_and(|q| q.eq_ignore_ascii_case("audio"));
        let info = self
            .resolve_stream_with_options(url, quality, audio_only, false, audio_lang)
            .await?;
        let video_id = extract_video_id(url);
        let audio = info.audio.as_ref().ok_or_else(|| {
            CoreError::External("No audio stream available for DASH manifest".into())
        })?;
        if audio_only {
            self.log_web_player(
                "resolver",
                "dash_manifest",
                &format!(
                    "vid={} mode=audio lang={} a_itag={} a_len={:?}",
                    video_id.as_deref().unwrap_or("-"),
                    audio_lang.unwrap_or("default"),
                    audio.format_id,
                    audio.content_length
                ),
            );
            return build_dash_audio_mpd_manifest_for_video(
                info.duration,
                audio,
                proxy_prefix,
                video_id.as_deref(),
            );
        }
        let video = info.video.as_ref().ok_or_else(|| {
            CoreError::External("No video stream available for DASH manifest".into())
        })?;
        self.log_web_player(
            "resolver",
            "dash_manifest",
            &format!(
                "vid={} mode=video q={} lang={} v_itag={} {}p v_len={:?} a_itag={} a_len={:?}",
                video_id.as_deref().unwrap_or("-"),
                quality.unwrap_or("best"),
                audio_lang.unwrap_or("default"),
                video.format_id,
                video.height.unwrap_or(0),
                video.content_length,
                audio.format_id,
                audio.content_length
            ),
        );
        build_dash_mpd_manifest_for_video(
            info.duration,
            video,
            audio,
            proxy_prefix,
            video_id.as_deref(),
        )
    }

    async fn resolve_raw_video(
        &self,
        url: &str,
        force_refresh: bool,
        is_prefetch: bool,
    ) -> Result<CachedRawVideo> {
        let vid_opt = extract_video_id(url);
        let cache_key = vid_opt
            .as_ref()
            .map(|id| format!("yt:{id}"))
            .unwrap_or_else(|| url.to_string());

        if force_refresh {
            if let Some(ref vid) = vid_opt {
                let had_len_mismatch = self.has_len_mismatch_for_video(vid);
                if had_len_mismatch
                    && let Some(cached) = self.get_cached_raw(&cache_key)
                    && cached.from_ytdlp
                    && cached.cached_at.elapsed() < Duration::from_secs(300)
                {
                    self.clear_stream_urls_for_video(vid);
                    self.register_stream_urls(vid, &cached.formats, true);
                    self.log_web_player(
                        "resolver",
                        "resolve_ok",
                        &format!(
                            "tier=yt_dlp_cached_recovery vid={} ms=0 formats={} refresh=true",
                            vid,
                            cached.formats.len()
                        ),
                    );
                    return Ok(cached);
                }
                self.clear_stream_urls_for_video(vid);
            }
            if let Ok(mut cache) = self.raw_cache.lock() {
                cache.remove(&cache_key);
            }
        } else if let Some(cached) = self.get_cached_raw(&cache_key) {
            if is_youtube_url(url)
                && let Some(ref vid) = vid_opt
            {
                // Rehydrate evicted/expired stream_urls from still-valid raw_cache without
                // downgrading existing upgraded or len_mismatch entries.
                self.register_stream_urls(vid, &cached.formats, cached.from_ytdlp);
                if !is_prefetch {
                    self.maybe_spawn_bg_upgrade_for_video(vid, url);
                }
            }
            return Ok(cached);
        }

        // Single-flight deduplication: if another task (e.g. hover prefetch) is already
        // resolving the same video, await its result instead of firing a duplicate request.
        let mut rx_opt = None;
        if !force_refresh {
            let mut inflight = self.in_flight.lock().expect("in_flight lock");
            if let Some(tx) = inflight.get(&cache_key) {
                rx_opt = Some(tx.subscribe());
            } else {
                let (tx, _) = broadcast::channel(8);
                inflight.insert(cache_key.clone(), tx);
            }
        }

        if let Some(mut rx) = rx_opt {
            return match rx.recv().await {
                Ok(Ok(raw)) => {
                    if is_youtube_url(url)
                        && let Some(ref vid) = vid_opt
                    {
                        self.register_stream_urls(vid, &raw.formats, raw.from_ytdlp);
                        if !is_prefetch {
                            self.maybe_spawn_bg_upgrade_for_video(vid, url);
                        }
                    }
                    Ok(raw)
                }
                Ok(Err(msg)) => Err(CoreError::External(msg)),
                Err(_) => {
                    // Sender dropped unexpectedly; fall back to fresh resolution.
                    self.fetch_raw_video_uncached(url, &cache_key, force_refresh, is_prefetch)
                        .await
                }
            };
        }

        let result = self
            .fetch_raw_video_uncached(url, &cache_key, force_refresh, is_prefetch)
            .await;

        if !force_refresh {
            let tx_opt = self
                .in_flight
                .lock()
                .expect("in_flight lock")
                .remove(&cache_key);
            if let Some(tx) = tx_opt {
                let _ = tx.send(result.as_ref().cloned().map_err(|e| e.to_string()));
            }
        }

        result
    }

    async fn fetch_raw_video_uncached(
        &self,
        url: &str,
        cache_key: &str,
        force_refresh: bool,
        is_prefetch: bool,
    ) -> Result<CachedRawVideo> {
        // Fast path: direct InnerTube IOS /youtubei/v1/player (~240-350ms warm vs ~5.8s yt-dlp).
        // Skip fast path on explicit force_refresh (auto-recovery after playback error) so
        // recovery transparently switches to yt-dlp HLS, or during an active IP bot-check
        // cooldown when cookies are available for yt-dlp.
        let t0 = Instant::now();
        let vid_for_log = extract_video_id(url).unwrap_or_else(|| "-".to_string());
        let skip_ios_for_bot_check =
            self.is_bot_check_active() && self.resolve_cookie_file().is_some();
        if !force_refresh && !skip_ios_for_bot_check && is_youtube_url(url) {
            if let Some(vid) = extract_video_id(url) {
                match self
                    .resolve_via_innertube_ios(&vid, url, is_prefetch)
                    .await
                {
                    Ok(mut fast_raw) => {
                        if let Some(db) = fast_raw.loudness_db {
                            if let Ok(mut lcache) = self.loudness_cache.lock() {
                                lcache.insert(vid.clone(), Some(db));
                            }
                        } else if let Ok(lcache) = self.loudness_cache.lock()
                            && let Some(Some(db)) = lcache.get(&vid)
                        {
                            fast_raw.loudness_db = Some(*db);
                        }
                        self.log_web_player(
                            "resolver",
                            "resolve_ok",
                            &format!(
                                "tier=innertube_ios vid={} ms={} formats={} refresh={} prefetch={}",
                                vid,
                                t0.elapsed().as_millis(),
                                fast_raw.formats.len(),
                                force_refresh,
                                is_prefetch
                            ),
                        );
                        self.put_cached_raw(cache_key.to_string(), fast_raw.clone());
                        return Ok(fast_raw);
                    }
                    Err(err) => {
                        let bot = is_bot_check_error(&err.to_string());
                        if bot {
                            self.mark_bot_check_active();
                        }
                        self.log_web_player(
                            "resolver",
                            "tier_fallback",
                            &format!(
                                "tier=innertube_ios vid={} ms={} bot_check={} err={}",
                                vid,
                                t0.elapsed().as_millis(),
                                bot,
                                err
                            ),
                        );
                    }
                }
            }
        }

        // Tier 2 fast path: persistent MIT YouTube.js + BgUtils Node worker (~0.5-2s warm
        // even under IP bot-check with cookies). Registers DASH formats immediately via
        // /yt-stream?v=<vid>&itag=<itag> and upgrades tail URLs in background before 60s cutoff.
        if !force_refresh && is_youtube_url(url) {
            if let Some(vid) = extract_video_id(url) {
                let cookie_file = self.resolve_cookie_file();
                let t_worker = Instant::now();
                match self
                    .yt_worker
                    .resolve_video(&vid, url, cookie_file.as_deref())
                    .await
                {
                    Ok(mut worker_raw) => {
                        if let Some(db) = worker_raw.loudness_db {
                            if let Ok(mut lcache) = self.loudness_cache.lock() {
                                lcache.insert(vid.clone(), Some(db));
                            }
                        } else if let Ok(lcache) = self.loudness_cache.lock()
                            && let Some(Some(db)) = lcache.get(&vid)
                        {
                            worker_raw.loudness_db = Some(*db);
                        }
                        self.register_stream_urls(&vid, &worker_raw.formats, false);
                        if !is_prefetch {
                            self.spawn_bg_ytdlp_upgrade(vid.clone(), url.to_string());
                        }
                        self.log_web_player(
                            "resolver",
                            "resolve_ok",
                            &format!(
                                "tier=yt_worker vid={} ms={} formats={} refresh={} prefetch={}",
                                vid,
                                t_worker.elapsed().as_millis(),
                                worker_raw.formats.len(),
                                force_refresh,
                                is_prefetch
                            ),
                        );
                        self.put_cached_raw(cache_key.to_string(), worker_raw.clone());
                        return Ok(worker_raw);
                    }
                    Err(err) => {
                        self.log_web_player(
                            "resolver",
                            "tier_fallback",
                            &format!(
                                "tier=yt_worker vid={} ms={} err={}",
                                vid,
                                t_worker.elapsed().as_millis(),
                                err
                            ),
                        );
                    }
                }
            }
        }

        let t_ytdlp = Instant::now();
        let cached_loudness = extract_video_id(url).and_then(|vid| {
            self.loudness_cache
                .lock()
                .ok()
                .and_then(|c| c.get(&vid).copied().flatten())
        });
        let (raw_res, fetched_loudness) = if cached_loudness.is_some() {
            (self.run_ytdlp_json(url, false, None).await, cached_loudness)
        } else {
            tokio::join!(
                self.run_ytdlp_json(url, false, None),
                self.fetch_loudness_db(url),
            )
        };
        let raw = match raw_res {
            Ok(raw) => raw,
            Err(err) => {
                self.log_web_player(
                    "resolver",
                    "resolve_err",
                    &format!(
                        "tier=yt_dlp vid={} ms={} refresh={} err={}",
                        vid_for_log,
                        t_ytdlp.elapsed().as_millis(),
                        force_refresh,
                        err
                    ),
                );
                return Err(err);
            }
        };
        let mut cached = parse_ytdlp_raw_video(&raw, url);
        if cached.loudness_db.is_none() {
            cached.loudness_db = fetched_loudness;
        }
        if let Some(vid) = extract_video_id(url) {
            self.register_stream_urls(&vid, &cached.formats, true);
        }
        self.log_web_player(
            "resolver",
            "resolve_ok",
            &format!(
                "tier=yt_dlp vid={} ms={} total_ms={} formats={} refresh={}",
                vid_for_log,
                t_ytdlp.elapsed().as_millis(),
                t0.elapsed().as_millis(),
                cached.formats.len(),
                force_refresh
            ),
        );
        self.put_cached_raw(cache_key.to_string(), cached.clone());
        Ok(cached)
    }

    async fn resolve_via_innertube_ios(
        &self,
        video_id: &str,
        original_url: &str,
        is_prefetch: bool,
    ) -> Result<CachedRawVideo> {
        let yt_hl = std::env::var("PLAYZI_YT_LANG")
            .ok()
            .map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty())
            .unwrap_or_else(|| "es".to_string());
        let yt_gl = std::env::var("PLAYZI_YT_REGION")
            .ok()
            .map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty())
            .unwrap_or_else(|| "EC".to_string());
        let body = json!({
            "videoId": video_id,
            "context": {
                "client": {
                    "clientName": "IOS",
                    "clientVersion": IOS_INNERTUBE_CLIENT_VERSION,
                    "deviceMake": "Apple",
                    "deviceModel": "iPhone16,2",
                    "osName": "iPhone",
                    "osVersion": "18.3.2.22D82",
                    "hl": yt_hl,
                    "gl": yt_gl,
                }
            },
            "contentCheckOk": true,
            "racyCheckOk": true,
        });

        let resp = self
            .innertube_client
            .post(INNERTUBE_PLAYER_URL)
            .header("User-Agent", IOS_INNERTUBE_USER_AGENT)
            .header("X-YouTube-Client-Name", "5")
            .header("X-YouTube-Client-Version", IOS_INNERTUBE_CLIENT_VERSION)
            .json(&body)
            .send()
            .await
            .map_err(|e| CoreError::External(format!("InnerTube IOS request failed: {e}")))?;

        if !resp.status().is_success() {
            return Err(CoreError::External(format!(
                "InnerTube IOS returned HTTP {}",
                resp.status()
            )));
        }

        let data: Value = resp
            .json()
            .await
            .map_err(|e| CoreError::External(format!("InnerTube IOS JSON parse failed: {e}")))?;

        let raw = parse_innertube_player_json(&data, video_id, original_url)?;

        // Register IOS adaptive formats immediately so playback starts in ~250-450ms via
        // stable /yt-stream?v=<vid>&itag=<itag> proxy URLs. YouTube enforces GVS PO tokens
        // past ~60s on IOS streams; when this is an active playback (not a background prefetch),
        // silently swap (vid, itag) to identical-byte yt-dlp URLs before the 60s cutoff.
        self.register_stream_urls(video_id, &raw.formats, false);

        if !is_prefetch {
            self.spawn_bg_ytdlp_upgrade(video_id.to_string(), original_url.to_string());
        }

        Ok(raw)
    }

    fn spawn_bg_ytdlp_upgrade(&self, video_id: String, original_url: String) {
        let mgr = self.clone();
        tokio::spawn(async move {
            let _permit = mgr.bg_upgrade_sem.clone().acquire_owned().await.ok();
            let _ = mgr.ensure_yt_stream_upgraded(&video_id, &original_url).await;
        });
    }

    /// Triggers a background `yt-dlp` upgrade if a previously prefetched video is now being played
    /// and still has un-upgraded stream entries.
    fn maybe_spawn_bg_upgrade_for_video(&self, video_id: &str, original_url: &str) {
        let needs_upgrade = {
            let map = self.stream_urls.lock().expect("stream_urls lock");
            map.iter().any(|((vid, _), e)| {
                vid == video_id && !e.upgraded && !e.len_mismatch && !e.is_expired()
            })
        };
        if !needs_upgrade {
            return;
        }
        let already_in_flight = self
            .upgrade_in_flight
            .lock()
            .expect("upgrade_in_flight lock")
            .contains_key(video_id);
        if !already_in_flight {
            self.spawn_bg_ytdlp_upgrade(video_id.to_string(), original_url.to_string());
        }
    }

    fn clear_stream_urls_for_video(&self, video_id: &str) {
        let mut map = self.stream_urls.lock().expect("stream_urls lock");
        map.retain(|(vid, _), _| vid != video_id);
    }

    fn has_len_mismatch_for_video(&self, video_id: &str) -> bool {
        let map = self.stream_urls.lock().expect("stream_urls lock");
        map.iter()
            .any(|((vid, _), entry)| vid == video_id && entry.len_mismatch && !entry.is_expired())
    }

    pub fn resolve_yt_stream_entry(&self, video_id: &str, itag: &str) -> Option<UpstreamStreamEntry> {
        let mut map = self.stream_urls.lock().expect("stream_urls lock");
        let key = (video_id.to_string(), itag.to_string());
        let expired = map.get(&key)?.is_expired();
        if expired {
            map.remove(&key);
            return None;
        }
        let entry = map.get_mut(&key)?;
        entry.last_accessed = Instant::now();
        Some(entry.clone())
    }

    pub async fn ensure_yt_stream_upgraded(&self, video_id: &str, original_url: &str) -> Result<()> {
        let mut rx_opt = None;
        {
            let mut inflight = self
                .upgrade_in_flight
                .lock()
                .expect("upgrade_in_flight lock");
            if let Some(tx) = inflight.get(video_id) {
                rx_opt = Some(tx.subscribe());
            } else {
                let (tx, _) = broadcast::channel(8);
                inflight.insert(video_id.to_string(), tx);
            }
        }

        if let Some(mut rx) = rx_opt {
            return match rx.recv().await {
                Ok(Ok(())) => Ok(()),
                Ok(Err(msg)) => Err(CoreError::External(msg)),
                Err(_) => Err(CoreError::External(
                    "Background stream upgrade channel closed".into(),
                )),
            };
        }

        let t0 = Instant::now();
        let upgrade_res = async {
            let raw = self.run_ytdlp_json(original_url, false, None).await?;
            let mut cached = parse_ytdlp_raw_video(&raw, original_url);
            if cached.loudness_db.is_none() {
                if let Ok(lcache) = self.loudness_cache.lock() {
                    if let Some(Some(db)) = lcache.get(video_id) {
                        cached.loudness_db = Some(*db);
                    }
                }
            }
            if cached.loudness_db.is_none() {
                if let Ok(rcache) = self.raw_cache.lock() {
                    if let Some(prev) = rcache.get(&format!("yt:{video_id}")) {
                        cached.loudness_db = prev.loudness_db;
                    }
                }
            }
            self.register_stream_urls(video_id, &cached.formats, true);
            let itags: Vec<&str> = cached
                .formats
                .iter()
                .filter(|f| !f.format_id.is_empty() && !is_hls_url(&f.url))
                .map(|f| f.format_id.as_str())
                .take(16)
                .collect();
            self.log_web_player(
                "upgrade",
                "ytdlp_upgrade_ok",
                &format!(
                    "vid={} ms={} non_hls_itags=[{}]",
                    video_id,
                    t0.elapsed().as_millis(),
                    itags.join(",")
                ),
            );
            self.put_cached_raw(format!("yt:{video_id}"), cached);
            Ok::<(), CoreError>(())
        }
        .await;

        if let Err(ref err) = upgrade_res {
            self.log_web_player(
                "upgrade",
                "ytdlp_upgrade_err",
                &format!(
                    "vid={} ms={} err={}",
                    video_id,
                    t0.elapsed().as_millis(),
                    err
                ),
            );
        }

        let tx_opt = self
            .upgrade_in_flight
            .lock()
            .expect("upgrade_in_flight lock")
            .remove(video_id);
        if let Some(tx) = tx_opt {
            let _ = tx.send(upgrade_res.as_ref().map(|_| ()).map_err(|e| e.to_string()));
        }

        upgrade_res
    }

    fn register_stream_urls(&self, video_id: &str, formats: &[StreamFormat], upgraded: bool) {
        if video_id.is_empty() {
            return;
        }
        let now = Instant::now();
        let mut map = self.stream_urls.lock().expect("stream_urls lock");
        if map.len() >= 2048 {
            map.retain(|_, v| !v.is_expired());
            if map.len() >= 2048 {
                let mut entries: Vec<((String, String), Instant)> = map
                    .iter()
                    .map(|(k, v)| (k.clone(), v.last_accessed))
                    .collect();
                entries.sort_by_key(|(_, ts)| *ts);
                let remove_count = entries.len().saturating_sub(1536);
                for (k, _) in entries.into_iter().take(remove_count) {
                    map.remove(&k);
                }
            }
        }
        let mut skipped_len_mismatch: Vec<String> = Vec::new();
        let mut aliased_upgrades: Vec<String> = Vec::new();
        // Track highest audio_track_priority seen per format_id in this batch so multi-audio
        // InnerTube responses that share one format_id never let a dubbed track clobber the original.
        let mut batch_audio_prio: HashMap<String, u8> = HashMap::new();
        for fmt in formats {
            if fmt.format_id.is_empty()
                || is_hls_url(&fmt.url)
                || fmt.format_id.starts_with("sb")
                || ((fmt.vcodec.is_empty() || fmt.vcodec == "none")
                    && (fmt.acodec.is_empty() || fmt.acodec == "none"))
            {
                continue;
            }
            let prio = audio_track_priority(fmt);
            if let Some(&prev_prio) = batch_audio_prio.get(&fmt.format_id)
                && prio < prev_prio
            {
                continue;
            }
            batch_audio_prio.insert(fmt.format_id.clone(), prio);
            let key = (video_id.to_string(), fmt.format_id.clone());
            if let Some(existing) = map.get_mut(&key) {
                let existing_fresh = !existing.is_expired();
                if !upgraded && existing_fresh {
                    // Never downgrade or clobber a fresh entry (upgraded, verified, or len_mismatch)
                    // when rehydrating from raw_cache.
                    existing.last_accessed = now;
                    continue;
                }
                if upgraded
                    && existing_fresh
                    && let (Some(old_len), Some(new_len)) =
                        (existing.content_length, fmt.content_length)
                    && old_len != new_len
                {
                    // Guard DASH sidx byte-offset integrity: mark mismatch so 403 handler
                    // does not re-spawn yt-dlp in a loop against the same incompatible manifest.
                    existing.len_mismatch = true;
                    skipped_len_mismatch.push(format!(
                        "{}:{}!={}",
                        fmt.format_id, old_len, new_len
                    ));
                    continue;
                }
            }
            map.insert(
                key,
                UpstreamStreamEntry {
                    url: fmt.url.clone(),
                    content_length: fmt.content_length,
                    user_agent: extract_user_agent_header(&fmt.http_headers),
                    upgraded,
                    verified: upgraded,
                    len_mismatch: false,
                    expires_at: extract_url_expire(&fmt.url),
                    updated_at: now,
                    last_accessed: now,
                },
            );
        }

        // For multi-audio videos, InnerTube/yt-worker register base itags (e.g. "140" or "140-es")
        // while yt-dlp names them "140-0", "140-1", "140-2", "140-3". Bridge any remaining
        // un-upgraded entry for this video to its yt-dlp counterpart.
        if upgraded {
            let pending_keys: Vec<(String, Option<u64>)> = map
                .iter()
                .filter(|((vid, _), e)| vid == video_id && !e.upgraded)
                .map(|((_, id), e)| (id.clone(), e.content_length))
                .collect();
            for (existing_id, existing_len) in pending_keys {
                let base_itag = existing_id.split('-').next().unwrap_or(&existing_id);
                let lang_hint = existing_id
                    .strip_prefix(&format!("{base_itag}-"))
                    .filter(|s| !s.is_empty() && !s.eq_ignore_ascii_case("drc"));
                let is_existing_drc = existing_id.to_ascii_lowercase().ends_with("-drc");
                let candidates: Vec<&StreamFormat> = formats
                    .iter()
                    .filter(|f| {
                        !f.format_id.is_empty()
                            && !is_hls_url(&f.url)
                            && is_drc_format(f) == is_existing_drc
                            && (f.format_id == base_itag
                                || f.format_id.starts_with(&format!("{base_itag}-")))
                    })
                    .collect();
                if candidates.is_empty() {
                    continue;
                }
                let matched = if let Some(hint) = lang_hint {
                    // Prioritize language match over content_length so CBR tracks (e.g. itag 140)
                    // with identical byte lengths across languages do not all collapse to 140-0.
                    let lang_matches: Vec<&StreamFormat> = candidates
                        .iter()
                        .copied()
                        .filter(|f| format_matches_audio_lang(f, hint))
                        .collect();
                    existing_len
                        .and_then(|len| {
                            lang_matches
                                .iter()
                                .copied()
                                .find(|f| f.content_length == Some(len))
                        })
                        .or_else(|| lang_matches.first().copied())
                } else {
                    existing_len
                        .and_then(|len| {
                            candidates
                                .iter()
                                .copied()
                                .find(|f| f.content_length == Some(len))
                        })
                        .or_else(|| {
                            if existing_len.is_none() {
                                candidates
                                    .iter()
                                    .copied()
                                    .max_by(|a, b| compare_audio_preference(a, b))
                            } else {
                                None
                            }
                        })
                };
                if let Some(fmt) = matched {
                    map.insert(
                        (video_id.to_string(), existing_id.clone()),
                        UpstreamStreamEntry {
                            url: fmt.url.clone(),
                            content_length: fmt.content_length.or(existing_len),
                            user_agent: extract_user_agent_header(&fmt.http_headers),
                            upgraded: true,
                            verified: true,
                            len_mismatch: false,
                            expires_at: extract_url_expire(&fmt.url),
                            updated_at: now,
                            last_accessed: now,
                        },
                    );
                    aliased_upgrades.push(format!("{existing_id}->{}", fmt.format_id));
                }
            }
        }
        drop(map);
        if !aliased_upgrades.is_empty() {
            self.log_web_player(
                "upgrade",
                "ytdlp_upgrade_aliased",
                &format!("vid={} mapped=[{}]", video_id, aliased_upgrades.join(",")),
            );
        }
        if !skipped_len_mismatch.is_empty() {
            self.log_web_player(
                "upgrade",
                "register_len_mismatch",
                &format!(
                    "vid={} skipped=[{}]",
                    video_id,
                    skipped_len_mismatch.join(",")
                ),
            );
        }
    }

    #[cfg(test)]
    fn mark_stream_urls_verified(&self, video_id: &str) {
        let mut map = self.stream_urls.lock().expect("stream_urls lock");
        for ((vid, _), entry) in map.iter_mut() {
            if vid == video_id {
                entry.verified = true;
            }
        }
    }

    async fn fetch_loudness_db(&self, url: &str) -> Option<f64> {
        let vid = extract_video_id(url)?;
        {
            let cache = self.loudness_cache.lock().expect("loudness cache lock");
            if let Some(cached) = cache.get(&vid) {
                return *cached;
            }
        }
        let watch_url = format!("https://www.youtube.com/watch?v={vid}");
        let result = match self.loudness_client.get(&watch_url).send().await {
            Ok(resp) if resp.status().is_success() => match resp.text().await {
                Ok(html) => parse_loudness_db_from_html(&html),
                Err(_) => None,
            },
            _ => None,
        };
        let mut cache = self.loudness_cache.lock().expect("loudness cache lock");
        if cache.len() >= 512 {
            cache.clear();
        }
        cache.insert(vid, result);
        result
    }

    /// Resolves audio-only stream payload compatible with `/api/player/audio`.
    pub async fn resolve_audio(&self, url: &str) -> Result<Value> {
        self.resolve_audio_with_refresh(url, false).await
    }

    /// Resolves audio-only stream payload, optionally bypassing the stream cache.
    pub async fn resolve_audio_with_refresh(
        &self,
        url: &str,
        force_refresh: bool,
    ) -> Result<Value> {
        self.resolve_audio_with_options(url, force_refresh, false)
            .await
    }

    /// Resolves audio-only stream payload with optional cache bypass and prefetch mode.
    pub async fn resolve_audio_with_options(
        &self,
        url: &str,
        force_refresh: bool,
        is_prefetch: bool,
    ) -> Result<Value> {
        let info = self
            .resolve_stream_with_prefetch(url, Some("audio"), true, force_refresh, None, is_prefetch)
            .await?;
        let audio = info
            .audio
            .as_ref()
            .ok_or_else(|| CoreError::External("No audio stream found for URL".into()))?;
        Ok(json!({
            "item": info.item,
            "duration": info.duration,
            "audio": audio,
            "streamUrl": audio.url,
            "proxyUrl": audio.url,
            "loudnessDb": info.loudness_db,
            "expiresAt": info.expires_at,
        }))
    }

    /// Lists available audio tracks for a video URL (`/api/player/audio-tracks`).
    pub async fn resolve_audio_tracks(&self, url: &str) -> Result<Vec<AudioTrack>> {
        let info = self.resolve_stream(url, None, false).await?;
        Ok(info.audio_tracks)
    }

    /// Resolves playlist entries cleanly via `yt-dlp --flat-playlist --dump-single-json`.
    /// Pass `limit: None` to fetch all entries in the playlist without a cap.
    pub async fn resolve_playlist(
        &self,
        url: &str,
        limit: Option<usize>,
    ) -> Result<Vec<PlaylistItem>> {
        let trimmed = url.trim();
        validate_http_url(trimmed)?;
        let playlist_end = limit.map(|l| l.max(1));
        let raw = self.run_ytdlp_json(trimmed, true, playlist_end).await?;
        Ok(parse_ytdlp_playlist_json(&raw, trimmed))
    }

    async fn run_ytdlp_json(
        &self,
        url: &str,
        flat_playlist: bool,
        playlist_end: Option<usize>,
    ) -> Result<Value> {
        let ytdlp = self.resolve_ytdlp_bin();
        let cfg = self.config.snapshot();
        let cache_dir = cfg.data_dir.join("ytdlp_cache");
        let js_runtime = resolve_js_runtime();

        if flat_playlist {
            let cookie_file = self.resolve_cookie_file();
            let args = build_ytdlp_json_args(
                &cache_dir,
                js_runtime.as_ref(),
                cookie_file.as_deref(),
                url,
                true,
                playlist_end,
            );
            return self.run_ytdlp_json_once(&ytdlp, &args).await;
        }

        // For YouTube, prefer authenticated cookies first when available so IP bot-checks
        // and login-gated videos resolve in a single yt-dlp invocation (~6s faster on Windows),
        // falling back to unauthenticated if cookies are stale or restricted.
        // Never send YouTube cookies to non-YouTube domains.
        let unauth_args = build_ytdlp_json_args(
            &cache_dir,
            js_runtime.as_ref(),
            None,
            url,
            false,
            None,
        );
        if is_youtube_url(url) {
            if let Some(cookie_file) = self.resolve_cookie_file() {
                let auth_args = build_ytdlp_json_args(
                    &cache_dir,
                    js_runtime.as_ref(),
                    Some(cookie_file.as_path()),
                    url,
                    false,
                    None,
                );
                return match self.run_ytdlp_json_once(&ytdlp, &auth_args).await {
                    Ok(val) => Ok(val),
                    Err(_) => self.run_ytdlp_json_once(&ytdlp, &unauth_args).await,
                };
            }
        }

        let res = self.run_ytdlp_json_once(&ytdlp, &unauth_args).await;
        if let Err(ref err) = res {
            if is_bot_check_error(&err.to_string()) {
                self.mark_bot_check_active();
            }
        }
        res
    }

    async fn run_ytdlp_json_once(&self, ytdlp: &str, args: &[String]) -> Result<Value> {
        let mut cmd = TokioCommand::new(ytdlp);
        cmd.args(args);
        cmd.stdin(Stdio::null())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped());
        #[cfg(windows)]
        cmd.creation_flags(CREATE_NO_WINDOW);

        let output = cmd.output().await.map_err(|err| {
            CoreError::External(format!("Failed to execute yt-dlp ({ytdlp}): {err}"))
        })?;

        if !output.status.success() {
            let stderr = String::from_utf8_lossy(&output.stderr).trim().to_string();
            return Err(CoreError::External(if stderr.is_empty() {
                format!("yt-dlp exited with status {}", output.status)
            } else {
                stderr
            }));
        }

        let stdout = String::from_utf8_lossy(&output.stdout);
        serde_json::from_str::<Value>(stdout.trim())
            .map_err(|err| CoreError::External(format!("Invalid yt-dlp JSON output: {err}")))
    }

    fn get_cached_raw(&self, key: &str) -> Option<CachedRawVideo> {
        let now_unix = now_unix_secs();
        let mut cache = self.raw_cache.lock().expect("raw_cache lock");
        let entry = cache.get(key)?;
        if entry.cached_at.elapsed() > Duration::from_secs(DEFAULT_STREAM_CACHE_TTL_SECS) {
            cache.remove(key);
            return None;
        }
        if let Some(exp) = entry.expires_at {
            if now_unix >= exp - EXPIRE_SAFETY_MARGIN_SECS {
                cache.remove(key);
                return None;
            }
        }
        Some(entry.clone())
    }

    fn put_cached_raw(&self, key: String, entry: CachedRawVideo) {
        let mut cache = self.raw_cache.lock().expect("raw_cache lock");
        if cache.len() >= 128 {
            let mut entries: Vec<(String, Instant)> =
                cache.iter().map(|(k, v)| (k.clone(), v.cached_at)).collect();
            entries.sort_by_key(|(_, ts)| *ts);
            let remove_count = entries.len().saturating_sub(96);
            for (k, _) in entries.into_iter().take(remove_count) {
                cache.remove(&k);
            }
        }
        cache.insert(key, entry);
    }

    fn emit_event(&self, kind: &str, state: PlaybackState) {
        let _ = self.events.send(PlayerEvent {
            kind: kind.to_string(),
            state,
        });
    }
}

/// Validates a playback target: HTTP(S) URLs pass through; local files must exist
/// and reside inside `media_root` (preventing path traversal).
pub fn validate_play_target(target: &str, media_root: &Path) -> Result<String> {
    let trimmed = target.trim();
    if trimmed.is_empty() {
        return Err(CoreError::Validation("Playback target is empty".into()));
    }
    if trimmed.starts_with("http://") || trimmed.starts_with("https://") {
        Url::parse(trimmed)?;
        return Ok(trimmed.to_string());
    }

    let candidate = PathBuf::from(trimmed);
    if !candidate.exists() {
        return Err(CoreError::NotFound(format!(
            "Local media file not found: {trimmed}"
        )));
    }
    let canonical_target = candidate.canonicalize()?;
    let canonical_root = media_root.canonicalize()?;
    if !canonical_target.starts_with(&canonical_root) {
        return Err(CoreError::Validation(
            "Local media path is outside MEDIA_ROOT".into(),
        ));
    }
    Ok(canonical_target.to_string_lossy().to_string())
}

/// Builds `yt-dlp --dump-single-json` CLI arguments for stream or playlist resolution.
fn build_ytdlp_json_args(
    cache_dir: &Path,
    js_runtime: Option<&(String, String)>,
    cookie_file: Option<&Path>,
    url: &str,
    flat_playlist: bool,
    playlist_end: Option<usize>,
) -> Vec<String> {
    let mut args = vec![
        "--dump-single-json".to_string(),
        "--no-warnings".to_string(),
        "--skip-download".to_string(),
        "--cache-dir".to_string(),
        cache_dir.to_string_lossy().to_string(),
    ];

    if let Some((rt_name, rt_path)) = js_runtime {
        args.push("--js-runtimes".to_string());
        args.push(format!("{rt_name}:{rt_path}"));
        args.push("--remote-components".to_string());
        args.push("ejs:github".to_string());
    }

    if flat_playlist {
        args.push("--flat-playlist".to_string());
        args.push("--ignore-errors".to_string());
        if let Some(end) = playlist_end {
            args.push("--playlist-end".to_string());
            args.push(end.to_string());
        }
    } else {
        args.push("--no-playlist".to_string());
        args.push("--extractor-args".to_string());
        args.push("youtube:player_client=web_safari,default".to_string());
    }

    if let Some(cf) = cookie_file {
        args.push("--cookies".to_string());
        args.push(cf.to_string_lossy().to_string());
    }

    args.push("--".to_string());
    args.push(url.to_string());
    args
}

/// Validates that a string is a safe `http://` or `https://` URL with a non-empty host
/// (blocking CLI flag injection via leading `-` and non-HTTP schemes like `file://`).
pub fn validate_http_url(raw: &str) -> Result<Url> {
    let trimmed = raw.trim();
    if trimmed.is_empty() || trimmed.starts_with('-') {
        return Err(CoreError::Validation("URL inválida".into()));
    }
    let parsed = Url::parse(trimmed)
        .map_err(|_| CoreError::Validation("URL inválida".into()))?;
    if !matches!(parsed.scheme(), "http" | "https") {
        return Err(CoreError::Validation(
            "Solo se permiten URLs http:// o https://".into(),
        ));
    }
    if parsed.host_str().map(|h| h.is_empty()).unwrap_or(true) {
        return Err(CoreError::Validation("URL sin host válido".into()));
    }
    Ok(parsed)
}

/// Builds a `yt-dlp` format selector matching `backend/player.py`.
pub fn format_selector(quality: &str, vlc: bool, audio_only: bool) -> String {
    if audio_only || quality.eq_ignore_ascii_case("audio") {
        if vlc {
            return "bestaudio[protocol*=m3u8]/bestaudio[acodec!=none]/bestaudio/best".into();
        }
        return "bestaudio[acodec!=none]/bestaudio/best".into();
    }
    let max_h = quality_to_height(quality);
    if vlc {
        if let Some(h) = max_h {
            return format!(
                "best[height<={h}][protocol*=m3u8]/bestvideo[height<={h}][protocol*=m3u8]+bestaudio[protocol*=m3u8]/best[vcodec^=avc1][acodec!=none][height<={h}]/best[ext=mp4][acodec!=none][height<={h}]/best[height<={h}]/best"
            );
        }
        return "best[protocol*=m3u8]/bestvideo[protocol*=m3u8]+bestaudio[protocol*=m3u8]/best[vcodec^=avc1][acodec!=none]/best[ext=mp4][acodec!=none]/best"
            .into();
    }
    if let Some(h) = max_h {
        format!(
            "bestvideo[height<={h}]+bestaudio/best[height<={h}]/best"
        )
    } else {
        "bestvideo+bestaudio/best".into()
    }
}

pub fn quality_to_height(quality: &str) -> Option<u32> {
    let normalized = quality.trim().to_lowercase();
    match normalized.as_str() {
        "best" | "auto" | "" => None,
        "4320p" | "8k" => Some(4320),
        "2160p" | "4k" => Some(2160),
        "1440p" | "2k" => Some(1440),
        "1080p" => Some(1080),
        "720p" => Some(720),
        "480p" => Some(480),
        "360p" => Some(360),
        "240p" => Some(240),
        "144p" => Some(144),
        other => {
            let digits: String = other.chars().filter(|c| c.is_ascii_digit()).collect();
            digits.parse::<u32>().ok().filter(|&h| h >= 144)
        }
    }
}

/// Builds CLI arguments for `mpv` (GPU hwdec, IPC, optional `--wid`, yt-dlp hook) or `vlc`.
#[allow(clippy::too_many_arguments)]
pub fn build_player_args(
    backend: PlayerBackend,
    target: &str,
    quality: &str,
    audio_only: bool,
    wid: Option<i64>,
    ipc_endpoint: Option<&str>,
    ytdlp_bin: &str,
    cookie_file: Option<&Path>,
) -> Vec<String> {
    match backend {
        PlayerBackend::Mpv => build_mpv_args_with_ytdlp(
            target,
            quality,
            audio_only,
            wid,
            ipc_endpoint,
            ytdlp_bin,
            None,
            resolve_js_runtime().as_ref(),
            cookie_file,
        ),
        PlayerBackend::Vlc => build_vlc_args(target, audio_only, None, None),
    }
}

#[allow(clippy::too_many_arguments)]
fn build_mpv_args_with_ytdlp(
    target: &str,
    quality: &str,
    audio_only: bool,
    wid: Option<i64>,
    ipc_endpoint: Option<&str>,
    ytdlp_bin: &str,
    cache_dir: Option<&Path>,
    js_runtime: Option<&(String, String)>,
    cookie_file: Option<&Path>,
) -> Vec<String> {
    let mut args = vec![
        "--hwdec=auto-safe".to_string(),
        "--osd-level=1".to_string(),
        "--keep-open=no".to_string(),
        "--no-terminal".to_string(),
    ];
    if let Some(endpoint) = ipc_endpoint {
        args.push(format!("--input-ipc-server={endpoint}"));
    }
    if let Some(handle) = wid {
        args.push(format!("--wid={handle}"));
    }
    if audio_only {
        args.push("--no-video".to_string());
    }
    if is_youtube_url(target) {
        args.push(format!("--script-opts=ytdl_hook-ytdl_path={ytdlp_bin}"));
        args.push(format!(
            "--ytdl-format={}",
            format_selector(quality, false, audio_only)
        ));
        args.push("--ytdl-raw-options-append=extractor-args=youtube:player_client=web_safari".to_string());
        if let Some(cd) = cache_dir {
            args.push(format!("--ytdl-raw-options-append=cache-dir={}", cd.display()));
        }
        if let Some((rt_name, rt_path)) = js_runtime {
            args.push(format!(
                "--ytdl-raw-options-append=js-runtimes={rt_name}:{rt_path}"
            ));
            args.push("--ytdl-raw-options-append=remote-components=ejs:github".to_string());
        }
        if let Some(cf) = cookie_file {
            args.push(format!("--ytdl-raw-options-append=cookies={}", cf.display()));
        }
    }
    args.push("--".to_string());
    args.push(target.to_string());
    args
}

/// Builds CLI arguments for `vlc`, supporting optional adaptive audio slave and display title.
pub fn build_vlc_args(
    target: &str,
    audio_only: bool,
    audio_slave: Option<&str>,
    title: Option<&str>,
) -> Vec<String> {
    let mut args = Vec::new();
    if target.starts_with("http://") || target.starts_with("https://") {
        args.push("--network-caching=2500".to_string());
    }
    if audio_only {
        args.push("--no-video".to_string());
    }
    if let Some(slave) = audio_slave.filter(|s| !s.trim().is_empty()) {
        args.push(format!("--input-slave={slave}"));
    }
    if let Some(meta_title) = title.map(str::trim).filter(|s| !s.is_empty()) {
        args.push(format!("--meta-title={meta_title}"));
    }
    args.push("--".to_string());
    args.push(target.to_string());
    args
}

/// Auto-detects a supported JavaScript runtime (`node`, `deno`, `bun`) for `yt-dlp` YouTube EJS solving.
pub fn resolve_js_runtime() -> Option<(String, String)> {
    let candidates: Vec<(&str, PathBuf)> = {
        let mut list = Vec::new();
        #[cfg(windows)]
        {
            list.push(("node", PathBuf::from(r"C:\Program Files\nodejs\node.exe")));
            list.push(("node", PathBuf::from(r"C:\Program Files (x86)\nodejs\node.exe")));
            if let Ok(local) = std::env::var("LOCALAPPDATA") {
                list.push((
                    "node",
                    PathBuf::from(&local).join("Programs").join("nodejs").join("node.exe"),
                ));
            }
            if let Ok(profile) = std::env::var("USERPROFILE") {
                list.push(("deno", PathBuf::from(&profile).join(".deno").join("bin").join("deno.exe")));
                list.push(("bun", PathBuf::from(&profile).join(".bun").join("bin").join("bun.exe")));
            }
        }
        #[cfg(not(windows))]
        {
            list.push(("node", PathBuf::from("/usr/bin/node")));
            list.push(("node", PathBuf::from("/usr/local/bin/node")));
            list.push(("node", PathBuf::from("/opt/homebrew/bin/node")));
            list.push(("deno", PathBuf::from("/usr/local/bin/deno")));
            list.push(("bun", PathBuf::from("/usr/local/bin/bun")));
        }
        list
    };

    for name in ["node", "deno", "bun"] {
        if binary_exists(name) {
            return Some((name.to_string(), name.to_string()));
        }
    }
    for (name, path) in candidates {
        if path.is_file() {
            return Some((name.to_string(), path.to_string_lossy().to_string()));
        }
    }
    None
}

fn prepare_player_log_stdio(
    log_path: &Path,
    backend: PlayerBackend,
    exe: &str,
    args: &[String],
) -> (Stdio, Stdio) {
    if let Some(parent) = log_path.parent() {
        let _ = std::fs::create_dir_all(parent);
    }
    match std::fs::OpenOptions::new()
        .create(true)
        .write(true)
        .truncate(true)
        .open(log_path)
    {
        Ok(mut file) => {
            use std::io::Write;
            let _ = writeln!(
                file,
                "[playzi] ts={} backend={} exe={} args={:?}",
                now_unix_secs(),
                backend.as_str(),
                exe,
                args
            );
            let _ = file.flush();
            match file.try_clone() {
                Ok(err_file) => (Stdio::from(file), Stdio::from(err_file)),
                Err(_) => (Stdio::from(file), Stdio::null()),
            }
        }
        Err(_) => (Stdio::null(), Stdio::null()),
    }
}

fn append_player_log(log_path: &Path, msg: &str) {
    if let Some(parent) = log_path.parent() {
        let _ = std::fs::create_dir_all(parent);
    }
    if let Ok(mut file) = std::fs::OpenOptions::new()
        .create(true)
        .append(true)
        .open(log_path)
    {
        use std::io::Write;
        let _ = file.write_all(msg.as_bytes());
    }
}

fn append_web_player_log(log_path: &Path, source: &str, event: &str, details: &str) {
    static WEB_PLAYER_LOG_LOCK: Mutex<()> = Mutex::new(());
    const MAX_WEB_LOG_BYTES: u64 = 1024 * 1024;

    let _guard = match WEB_PLAYER_LOG_LOCK.lock() {
        Ok(g) => g,
        Err(poisoned) => poisoned.into_inner(),
    };
    if let Some(parent) = log_path.parent() {
        let _ = std::fs::create_dir_all(parent);
    }
    if let Ok(meta) = std::fs::metadata(log_path)
        && meta.len() >= MAX_WEB_LOG_BYTES
    {
        let prev_path = log_path.with_extension("log.prev");
        let _ = std::fs::remove_file(&prev_path);
        let _ = std::fs::rename(log_path, &prev_path);
    }
    let clean_source: String = source
        .chars()
        .filter(|c| !matches!(c, '\r' | '\n'))
        .take(32)
        .collect();
    let clean_event: String = event
        .chars()
        .filter(|c| !matches!(c, '\r' | '\n'))
        .take(64)
        .collect();
    let clean_details: String = details
        .chars()
        .map(|c| if matches!(c, '\r' | '\n') { ' ' } else { c })
        .take(1024)
        .collect();
    let ts = chrono::Local::now().format("%Y-%m-%d %H:%M:%S%.3f");
    let line = format!("[{ts}] [{clean_source}] {clean_event} {clean_details}\n");
    if let Ok(mut file) = std::fs::OpenOptions::new()
        .create(true)
        .append(true)
        .open(log_path)
    {
        use std::io::Write;
        let _ = file.write_all(line.as_bytes());
    }
}

/// Resolves direct playable HTTP/HLS stream URL(s) for VLC via `yt-dlp -g`.
fn resolve_vlc_stream_urls(
    ytdlp_bin: &str,
    cache_dir: &Path,
    js_runtime: Option<&(String, String)>,
    cookie_file: Option<&Path>,
    url: &str,
    quality: &str,
    audio_only: bool,
) -> Result<(String, Option<String>)> {
    validate_http_url(url)?;
    let run_once = |cf: Option<&Path>| -> Result<(String, Option<String>)> {
        let mut cmd = StdCommand::new(ytdlp_bin);
        cmd.arg("--no-warnings")
            .arg("--no-playlist")
            .arg("--extractor-args")
            .arg("youtube:player_client=web_safari")
            .arg("--cache-dir")
            .arg(cache_dir)
            .arg("-f")
            .arg(format_selector(quality, true, audio_only))
            .arg("-g");

        if let Some((rt_name, rt_path)) = js_runtime {
            cmd.arg("--js-runtimes")
                .arg(format!("{rt_name}:{rt_path}"))
                .arg("--remote-components")
                .arg("ejs:github");
        }
        if let Some(cookie) = cf {
            cmd.arg("--cookies").arg(cookie);
        }
        cmd.arg("--")
            .arg(url)
            .stdin(Stdio::null())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped());
        #[cfg(windows)]
        {
            use std::os::windows::process::CommandExt;
            cmd.creation_flags(CREATE_NO_WINDOW);
        }

        let output = cmd.output().map_err(|err| {
            CoreError::External(format!(
                "Failed to execute yt-dlp ({ytdlp_bin}) for VLC playback: {err}"
            ))
        })?;

        if !output.status.success() {
            let stderr = String::from_utf8_lossy(&output.stderr).trim().to_string();
            return Err(CoreError::External(if stderr.is_empty() {
                format!("yt-dlp could not resolve a VLC stream (exit {})", output.status)
            } else {
                format!("yt-dlp could not resolve a VLC stream: {stderr}")
            }));
        }

        let urls: Vec<String> = String::from_utf8_lossy(&output.stdout)
            .lines()
            .map(str::trim)
            .filter(|line| line.starts_with("http://") || line.starts_with("https://"))
            .map(ToString::to_string)
            .collect();

        let Some(primary) = urls.first().cloned() else {
            return Err(CoreError::External(
                "yt-dlp returned no playable HTTP stream URL for VLC".into(),
            ));
        };

        Ok((primary, urls.get(1).cloned()))
    };

    // Try unauthenticated web_safari HLS first (avoids YouTube SABR/PO-token 403);
    // fall back to cookies only when needed (e.g. age-restricted/private videos).
    match run_once(None) {
        Ok(res) => Ok(res),
        Err(first_err) => {
            if let Some(cf) = cookie_file {
                run_once(Some(cf)).or(Err(first_err))
            } else {
                Err(first_err)
            }
        }
    }
}

/// Converts a high-level `PlayerControlCommand` into an `mpv` JSON IPC request payload.
pub fn build_mpv_ipc_command(cmd: &PlayerControlCommand) -> Value {
    match cmd {
        PlayerControlCommand::Pause { paused } => json!({
            "command": ["set_property", "pause", paused]
        }),
        PlayerControlCommand::TogglePause => json!({
            "command": ["cycle", "pause"]
        }),
        PlayerControlCommand::Seek { seconds, relative } => json!({
            "command": ["seek", seconds, if *relative { "relative" } else { "absolute" }]
        }),
        PlayerControlCommand::SetVolume { volume } => json!({
            "command": ["set_property", "volume", volume.clamp(0.0, 150.0)]
        }),
        PlayerControlCommand::SetMute { muted } => json!({
            "command": ["set_property", "mute", muted]
        }),
        PlayerControlCommand::SetAudioTrack { track } => json!({
            "command": ["set_property", "aid", track]
        }),
        PlayerControlCommand::LoadFile { url, .. } => json!({
            "command": ["loadfile", url, "replace"]
        }),
        PlayerControlCommand::Stop => json!({
            "command": ["quit"]
        }),
    }
}

pub fn build_ipc_endpoint(session_id: &str) -> String {
    let safe_id: String = session_id
        .chars()
        .filter(|c| c.is_ascii_alphanumeric() || *c == '-' || *c == '_')
        .collect();
    if cfg!(windows) {
        format!(r"\\.\pipe\playzi-mpv-{safe_id}")
    } else {
        format!("/tmp/playzi-mpv-{safe_id}.sock")
    }
}

/// Sends a single newline-delimited JSON command to an active `mpv` IPC pipe/socket.
pub fn send_mpv_ipc_json(endpoint: &str, payload: &Value) -> Result<()> {
    let mut line = serde_json::to_string(payload)?;
    line.push('\n');

    #[cfg(windows)]
    {
        use std::fs::OpenOptions;
        use std::io::Write;
        const ERROR_PIPE_BUSY: i32 = 231;

        let mut last_err = None;
        for attempt in 0..15 {
            match OpenOptions::new().write(true).open(endpoint) {
                Ok(mut pipe) => {
                    pipe.write_all(line.as_bytes())
                        .map_err(|err| CoreError::External(format!("mpv IPC write error: {err}")))?;
                    pipe.flush()
                        .map_err(|err| CoreError::External(format!("mpv IPC flush error: {err}")))?;
                    return Ok(());
                }
                Err(err) if err.raw_os_error() == Some(ERROR_PIPE_BUSY) && attempt < 14 => {
                    last_err = Some(err);
                    std::thread::sleep(Duration::from_millis(20));
                }
                Err(err) => {
                    last_err = Some(err);
                    break;
                }
            }
        }
        Err(CoreError::External(format!(
            "mpv IPC pipe error ({endpoint}): {}",
            last_err.map(|e| e.to_string()).unwrap_or_else(|| "unknown error".into())
        )))
    }

    #[cfg(unix)]
    {
        use std::io::Write;
        use std::os::unix::net::UnixStream;
        let mut stream = UnixStream::connect(endpoint)
            .map_err(|err| CoreError::External(format!("mpv IPC socket error ({endpoint}): {err}")))?;
        stream
            .write_all(line.as_bytes())
            .map_err(|err| CoreError::External(format!("mpv IPC write error: {err}")))?;
        stream
            .flush()
            .map_err(|err| CoreError::External(format!("mpv IPC flush error: {err}")))?;
        Ok(())
    }
}

/// Parses `yt-dlp --dump-single-json` output into normalized `ResolvedStreamInfo`.
fn parse_ytdlp_raw_video(raw: &Value, original_url: &str) -> CachedRawVideo {
    let duration = raw
        .get("duration")
        .and_then(Value::as_f64)
        .unwrap_or(0.0);
    let id = raw
        .get("id")
        .and_then(Value::as_str)
        .map(str::to_string)
        .or_else(|| extract_video_id(original_url))
        .unwrap_or_default();
    let title = raw
        .get("title")
        .and_then(Value::as_str)
        .unwrap_or(original_url)
        .to_string();
    let channel = raw
        .get("channel")
        .or_else(|| raw.get("uploader"))
        .and_then(Value::as_str)
        .unwrap_or("")
        .to_string();
    let thumbnail = raw
        .get("thumbnail")
        .and_then(Value::as_str)
        .map(str::to_string)
        .unwrap_or_else(|| {
            if !id.is_empty() {
                format!("https://i.ytimg.com/vi/{id}/hqdefault.jpg")
            } else {
                String::new()
            }
        });
    let webpage_url = raw
        .get("webpage_url")
        .and_then(Value::as_str)
        .unwrap_or(original_url)
        .to_string();

    let formats: Vec<StreamFormat> = raw
        .get("formats")
        .and_then(Value::as_array)
        .map(|arr| arr.iter().filter_map(parse_format_value).collect())
        .unwrap_or_default();

    let direct_url = raw
        .get("url")
        .and_then(Value::as_str)
        .filter(|s| s.starts_with("http"))
        .map(str::to_string);

    let expires_at = formats
        .iter()
        .filter_map(|f| extract_url_expire(&f.url))
        .chain(direct_url.as_deref().and_then(extract_url_expire))
        .min();

    let item = json!({
        "id": id,
        "title": title,
        "channel": channel,
        "thumbnail": thumbnail,
        "url": webpage_url,
        "duration": duration as u64,
        "durationText": format_duration((duration > 0.0).then_some(duration as u64)),
    });

    let loudness_db = raw
        .get("loudnessDb")
        .or_else(|| raw.get("loudness_db"))
        .and_then(Value::as_f64)
        .filter(|v| v.is_finite() && (-60.0..=30.0).contains(v));

    CachedRawVideo {
        item,
        duration,
        formats,
        direct_url,
        loudness_db,
        expires_at,
        cached_at: Instant::now(),
        from_ytdlp: true,
    }
}

pub fn parse_ytdlp_info_json(
    raw: &Value,
    original_url: &str,
    quality: &str,
    audio_only: bool,
) -> ResolvedStreamInfo {
    parse_ytdlp_raw_video(raw, original_url).project(quality, audio_only)
}

fn parse_innertube_range(obj: Option<&Value>) -> Option<String> {
    let map = obj?.as_object()?;
    let start = map
        .get("start")
        .and_then(|v| v.as_str().map(str::to_string).or_else(|| v.as_u64().map(|n| n.to_string())))?;
    let end = map
        .get("end")
        .and_then(|v| v.as_str().map(str::to_string).or_else(|| v.as_u64().map(|n| n.to_string())))?;
    if start.is_empty() || end.is_empty() {
        return None;
    }
    Some(format!("{start}-{end}"))
}

fn parse_innertube_mime(raw_mime: &str) -> (String, String, String, String) {
    let mut parts = raw_mime.split(';');
    let base_mime = parts.next().unwrap_or("").trim().to_ascii_lowercase();
    let ext = match base_mime.as_str() {
        "video/mp4" => "mp4",
        "audio/mp4" => "m4a",
        "video/webm" | "audio/webm" => "webm",
        _ => "",
    }
    .to_string();

    let mut codecs_str = String::new();
    for part in parts {
        let p = part.trim();
        if let Some(rest) = p.strip_prefix("codecs=") {
            codecs_str = rest.trim_matches('"').trim_matches('\'').trim().to_string();
            break;
        }
    }

    let (vcodec, acodec) = if base_mime.starts_with("video/") {
        if let Some((v, a)) = codecs_str.split_once(',') {
            (v.trim().to_string(), a.trim().to_string())
        } else if !codecs_str.is_empty() {
            (codecs_str, "none".to_string())
        } else {
            ("unknown".to_string(), "none".to_string())
        }
    } else if base_mime.starts_with("audio/") {
        (
            "none".to_string(),
            if codecs_str.is_empty() {
                "unknown".to_string()
            } else {
                codecs_str
            },
        )
    } else {
        ("none".to_string(), "none".to_string())
    };

    (base_mime, ext, vcodec, acodec)
}

fn parse_innertube_format(v: &Value) -> Option<StreamFormat> {
    let url = v.get("url").and_then(Value::as_str)?;
    if !url.starts_with("http://") && !url.starts_with("https://") {
        return None;
    }
    let raw_mime = v.get("mimeType").and_then(Value::as_str).unwrap_or("");
    let (mime_type, ext, vcodec, acodec) = parse_innertube_mime(raw_mime);
    let itag = v.get("itag").and_then(Value::as_u64).unwrap_or(0);
    let is_drc = v.get("isDrc").and_then(Value::as_bool).unwrap_or(false);

    let bitrate_kbps = v
        .get("averageBitrate")
        .or_else(|| v.get("bitrate"))
        .and_then(Value::as_f64)
        .map(|b| b / 1000.0);
    let is_audio_only = vcodec == "none" && acodec != "none";

    let audio_track = v.get("audioTrack");
    let audio_is_default = audio_track
        .and_then(|t| t.get("audioIsDefault"))
        .and_then(Value::as_bool)
        .unwrap_or(false);
    let language = audio_track
        .and_then(|t| t.get("id"))
        .and_then(Value::as_str)
        .map(|s| s.split('.').next().unwrap_or(s).to_string())
        .filter(|s| !s.is_empty());
    let mut language_name = audio_track
        .and_then(|t| t.get("displayName"))
        .and_then(Value::as_str)
        .filter(|s| !s.is_empty())
        .map(str::to_string);
    if audio_is_default {
        match &mut language_name {
            Some(name)
                if !name.to_ascii_lowercase().contains("original")
                    && !name.to_ascii_lowercase().contains("default") =>
            {
                name.push_str(" (default)");
            }
            None => {
                language_name = Some("original (default)".to_string());
            }
            _ => {}
        }
    }
    let format_id = if is_drc {
        format!("{itag}-drc")
    } else if !audio_is_default
        && let Some(lang) = language.as_deref()
    {
        format!("{itag}-{lang}")
    } else {
        itag.to_string()
    };

    let asr = v.get("audioSampleRate").and_then(|n| {
        n.as_u64()
            .map(|x| x as u32)
            .or_else(|| n.as_str().and_then(|s| s.parse::<u32>().ok()))
    });
    let audio_channels = v
        .get("audioChannels")
        .and_then(Value::as_u64)
        .map(|n| n as u32);
    let content_length = v.get("contentLength").and_then(|n| {
        n.as_u64()
            .or_else(|| n.as_str().and_then(|s| s.parse::<u64>().ok()))
    });

    let mut http_headers = HashMap::new();
    http_headers.insert("User-Agent".into(), IOS_INNERTUBE_USER_AGENT.into());

    Some(StreamFormat {
        format_id,
        url: url.to_string(),
        ext,
        vcodec,
        acodec,
        width: v.get("width").and_then(Value::as_u64).map(|n| n as u32),
        height: v.get("height").and_then(Value::as_u64).map(|n| n as u32),
        fps: v.get("fps").and_then(Value::as_f64),
        tbr: bitrate_kbps,
        abr: if is_audio_only { bitrate_kbps } else { None },
        language,
        language_name,
        mime_type: if mime_type.is_empty() {
            None
        } else {
            Some(mime_type)
        },
        init_range: parse_innertube_range(v.get("initRange")),
        index_range: parse_innertube_range(v.get("indexRange")),
        asr,
        audio_channels,
        content_length,
        http_headers,
    })
}

#[cfg(test)]
fn compute_ios_tail_probe_range(content_length: Option<u64>) -> String {
    match content_length {
        Some(len) if len > 2048 => format!("bytes={}-{}", len - 1024, len - 1),
        Some(len) if len > 1 => format!("bytes=0-{}", len - 1),
        _ => "bytes=1500000-1501023".to_string(),
    }
}

fn parse_innertube_player_json(
    data: &Value,
    video_id: &str,
    original_url: &str,
) -> Result<CachedRawVideo> {
    let status = data
        .get("playabilityStatus")
        .and_then(|p| p.get("status"))
        .and_then(Value::as_str)
        .unwrap_or("");
    if status != "OK" {
        let reason = data
            .get("playabilityStatus")
            .and_then(|p| p.get("reason"))
            .and_then(Value::as_str)
            .unwrap_or("")
            .trim();
        let detail = if reason.is_empty() {
            format!("InnerTube playabilityStatus={status}")
        } else {
            format!("InnerTube playabilityStatus={status}: {reason}")
        };
        return Err(CoreError::External(detail));
    }

    let details = data.get("videoDetails").ok_or_else(|| {
        CoreError::External("InnerTube response missing videoDetails".into())
    })?;
    if details
        .get("isLive")
        .and_then(Value::as_bool)
        .unwrap_or(false)
    {
        return Err(CoreError::External(
            "Live streams fall back to yt-dlp HLS".into(),
        ));
    }

    let streaming = data.get("streamingData").ok_or_else(|| {
        CoreError::External("InnerTube response missing streamingData".into())
    })?;

    let mut formats = Vec::new();
    for key in ["formats", "adaptiveFormats"] {
        if let Some(arr) = streaming.get(key).and_then(Value::as_array) {
            for entry in arr {
                if let Some(fmt) = parse_innertube_format(entry) {
                    formats.push(fmt);
                }
            }
        }
    }

    let has_dash_audio = formats
        .iter()
        .any(|f| (f.vcodec.is_empty() || f.vcodec == "none") && is_dash_format(f));
    let has_dash_video = formats
        .iter()
        .any(|f| !f.vcodec.is_empty() && f.vcodec != "none" && is_dash_format(f));
    let has_muxed = formats.iter().any(|f| {
        !f.vcodec.is_empty()
            && f.vcodec != "none"
            && !f.acodec.is_empty()
            && f.acodec != "none"
    });
    if !(has_dash_audio && has_dash_video) && !has_muxed {
        return Err(CoreError::External(
            "InnerTube response has no playable DASH or muxed formats".into(),
        ));
    }

    let duration = details
        .get("lengthSeconds")
        .and_then(|v| {
            v.as_str()
                .and_then(|s| s.parse::<f64>().ok())
                .or_else(|| v.as_f64())
        })
        .unwrap_or(0.0);
    let id = details
        .get("videoId")
        .and_then(Value::as_str)
        .unwrap_or(video_id)
        .to_string();
    let title = details
        .get("title")
        .and_then(Value::as_str)
        .unwrap_or(original_url)
        .to_string();
    let channel = details
        .get("author")
        .and_then(Value::as_str)
        .unwrap_or("")
        .to_string();
    let thumbnail = details
        .get("thumbnail")
        .and_then(|t| t.get("thumbnails"))
        .and_then(Value::as_array)
        .and_then(|arr| arr.last())
        .and_then(|t| t.get("url"))
        .and_then(Value::as_str)
        .map(str::to_string)
        .unwrap_or_else(|| format!("https://i.ytimg.com/vi/{id}/hqdefault.jpg"));

    let audio_config = data.get("playerConfig").and_then(|p| p.get("audioConfig"));
    let loudness_db = audio_config
        .and_then(|a| a.get("perceptualLoudnessDb"))
        .and_then(Value::as_f64)
        .map(|p| p + 14.0)
        .or_else(|| {
            audio_config
                .and_then(|a| a.get("loudnessDb"))
                .and_then(Value::as_f64)
        })
        .filter(|v| v.is_finite() && (-60.0..=30.0).contains(v));

    let expires_at = formats
        .iter()
        .filter_map(|f| extract_url_expire(&f.url))
        .min();

    let item = json!({
        "id": id,
        "title": title,
        "channel": channel,
        "thumbnail": thumbnail,
        "url": original_url,
        "duration": duration as u64,
        "durationText": format_duration((duration > 0.0).then_some(duration as u64)),
    });

    Ok(CachedRawVideo {
        item,
        duration,
        formats,
        direct_url: None,
        loudness_db,
        expires_at,
        cached_at: Instant::now(),
        from_ytdlp: false,
    })
}

fn is_bot_check_error(msg: &str) -> bool {
    let lower = msg.to_ascii_lowercase();
    lower.contains("not a bot") || lower.contains("no eres un bot")
}

/// Extracts YouTube's `loudnessDb` (relative to -14 LUFS) from a watch page HTML response.
/// Falls back to `perceptualLoudnessDb + 14.0` when `loudnessDb` is absent.
pub fn parse_loudness_db_from_html(html: &str) -> Option<f64> {
    fn extract_json_f64(haystack: &str, key: &str) -> Option<f64> {
        let mut search = haystack;
        while let Some(idx) = search.find(key) {
            let after_key = &search[idx + key.len()..];
            let trimmed = after_key.trim_start();
            if let Some(rest) = trimmed.strip_prefix(':') {
                let num_start = rest.trim_start();
                let end = num_start
                    .find(|c: char| !(c.is_ascii_digit() || c == '.' || c == '-'))
                    .unwrap_or(num_start.len());
                if end > 0 {
                    if let Ok(v) = num_start[..end].parse::<f64>() {
                        if v.is_finite() && (-60.0..=30.0).contains(&v) {
                            return Some(v);
                        }
                    }
                }
            }
            search = &search[idx + key.len()..];
        }
        None
    }

    extract_json_f64(html, "\"perceptualLoudnessDb\"")
        .map(|p| p + 14.0)
        .filter(|v| v.is_finite() && (-60.0..=30.0).contains(v))
        .or_else(|| extract_json_f64(html, "\"loudnessDb\""))
}

/// Parses `yt-dlp --flat-playlist --dump-single-json` output into normalized `PlaylistItem`s.
pub fn parse_ytdlp_playlist_json(raw: &Value, fallback_url: &str) -> Vec<PlaylistItem> {
    let entries = match raw.get("entries").and_then(Value::as_array) {
        Some(arr) => arr,
        None => return Vec::new(),
    };

    let is_music = fallback_url.contains("music.youtube.com");
    let mut items = Vec::new();
    for entry in entries {
        if entry.is_null() {
            continue;
        }
        let id = entry
            .get("id")
            .and_then(Value::as_str)
            .unwrap_or("")
            .to_string();
        let raw_url = entry
            .get("webpage_url")
            .or_else(|| entry.get("url"))
            .and_then(Value::as_str)
            .unwrap_or("");
        let url = if raw_url.starts_with("http://") || raw_url.starts_with("https://") {
            raw_url.to_string()
        } else if !id.is_empty() {
            if is_music {
                format!("https://music.youtube.com/watch?v={id}")
            } else {
                format!("https://www.youtube.com/watch?v={id}")
            }
        } else if !raw_url.is_empty() {
            format!("https://www.youtube.com/watch?v={raw_url}")
        } else {
            continue;
        };

        let title = entry
            .get("title")
            .and_then(Value::as_str)
            .filter(|s| !s.is_empty())
            .unwrap_or(&url)
            .to_string();
        let channel = entry
            .get("channel")
            .or_else(|| entry.get("uploader"))
            .and_then(Value::as_str)
            .unwrap_or("")
            .to_string();
        let thumbnail = entry
            .get("thumbnail")
            .and_then(Value::as_str)
            .map(str::to_string)
            .or_else(|| {
                entry
                    .get("thumbnails")
                    .and_then(Value::as_array)
                    .and_then(|arr| arr.last())
                    .and_then(|t| t.get("url"))
                    .and_then(Value::as_str)
                    .map(str::to_string)
            })
            .unwrap_or_else(|| {
                if !id.is_empty() {
                    format!("https://i.ytimg.com/vi/{id}/hqdefault.jpg")
                } else {
                    String::new()
                }
            });
        let duration_secs = entry
            .get("duration")
            .and_then(|v| v.as_u64().or_else(|| v.as_f64().map(|f| f.round() as u64)));
        let duration_text = format_duration(duration_secs);

        items.push(PlaylistItem {
            id,
            url,
            title,
            channel,
            thumbnail,
            duration_text,
        });
    }
    items
}

fn parse_format_value(v: &Value) -> Option<StreamFormat> {
    let url = v.get("url").and_then(Value::as_str)?;
    if !url.starts_with("http://") && !url.starts_with("https://") {
        return None;
    }
    let mut http_headers = HashMap::new();
    if let Some(obj) = v.get("http_headers").and_then(Value::as_object) {
        for (k, val) in obj {
            if let Some(s) = val.as_str() {
                http_headers.insert(k.clone(), s.to_string());
            }
        }
    }
    http_headers
        .entry("User-Agent".into())
        .or_insert_with(|| DEFAULT_USER_AGENT.into());

    Some(StreamFormat {
        format_id: v
            .get("format_id")
            .and_then(Value::as_str)
            .unwrap_or("")
            .to_string(),
        url: url.to_string(),
        ext: v
            .get("ext")
            .and_then(Value::as_str)
            .unwrap_or("")
            .to_string(),
        vcodec: v
            .get("vcodec")
            .and_then(Value::as_str)
            .unwrap_or("none")
            .to_string(),
        acodec: v
            .get("acodec")
            .and_then(Value::as_str)
            .unwrap_or("none")
            .to_string(),
        width: v.get("width").and_then(Value::as_u64).map(|n| n as u32),
        height: v.get("height").and_then(Value::as_u64).map(|n| n as u32),
        fps: v.get("fps").and_then(Value::as_f64),
        tbr: v.get("tbr").and_then(Value::as_f64),
        abr: v.get("abr").and_then(Value::as_f64),
        language: v
            .get("language")
            .and_then(Value::as_str)
            .filter(|s| !s.is_empty())
            .map(str::to_string),
        language_name: v
            .get("format_note")
            .and_then(Value::as_str)
            .filter(|s| !s.is_empty())
            .map(str::to_string),
        mime_type: None,
        init_range: None,
        index_range: None,
        asr: v.get("asr").and_then(Value::as_u64).map(|n| n as u32),
        audio_channels: v
            .get("audio_channels")
            .and_then(Value::as_u64)
            .map(|n| n as u32),
        content_length: v
            .get("filesize")
            .or_else(|| v.get("filesize_approx"))
            .and_then(Value::as_u64),
        http_headers,
    })
}

fn is_hls_url(url: &str) -> bool {
    let lower = url.to_lowercase();
    lower.contains(".m3u8") || lower.contains("hls_playlist") || lower.contains("/manifest/hls")
}

fn is_drc_format(f: &StreamFormat) -> bool {
    f.format_id.to_ascii_lowercase().ends_with("-drc")
}

fn is_original_audio_track(f: &StreamFormat) -> bool {
    f.language_name.as_deref().is_some_and(|n| {
        let lc = n.to_ascii_lowercase();
        lc.contains("original") || lc.contains("default")
    })
}

fn format_id_numeric_suffix(format_id: &str) -> Option<u32> {
    let (_, suffix) = format_id.rsplit_once('-')?;
    suffix.parse::<u32>().ok()
}

/// Ranks audio tracks so original/default tracks always beat dubbed tracks (`-1`, `-2`, `-3`).
fn audio_track_priority(f: &StreamFormat) -> u8 {
    if let Some(name) = f.language_name.as_deref() {
        let lc = name.to_ascii_lowercase();
        if lc.contains("original") {
            return 4;
        }
        if lc.contains("default") {
            return 3;
        }
    }
    if f.language.is_none() {
        return 2;
    }
    match format_id_numeric_suffix(&f.format_id) {
        None | Some(0) => 1,
        Some(_) => 0,
    }
}

fn format_matches_audio_lang(f: &StreamFormat, target_lang: &str) -> bool {
    let target = target_lang.trim().to_ascii_lowercase();
    if target.is_empty() {
        return false;
    }
    if target == "default" {
        return is_original_audio_track(f) || f.language.is_none();
    }
    let Some(lang) = f.language.as_deref() else {
        return false;
    };
    let lang_lc = lang.trim().to_ascii_lowercase();
    if lang_lc == target {
        return true;
    }
    let target_base = target.split(['-', '_']).next().unwrap_or(&target);
    let lang_base = lang_lc.split(['-', '_']).next().unwrap_or(&lang_lc);
    !target_base.is_empty() && target_base == lang_base
}

fn compare_audio_preference(a: &StreamFormat, b: &StreamFormat) -> std::cmp::Ordering {
    let sa = a.abr.or(a.tbr).unwrap_or(0.0);
    let sb = b.abr.or(b.tbr).unwrap_or(0.0);
    audio_track_priority(a)
        .cmp(&audio_track_priority(b))
        .then_with(|| sa.partial_cmp(&sb).unwrap_or(std::cmp::Ordering::Equal))
        .then_with(|| {
            // Prefer lower track index (e.g. 140-0 over 140-3) on bitrate tie.
            let suf_a = format_id_numeric_suffix(&a.format_id).unwrap_or(0);
            let suf_b = format_id_numeric_suffix(&b.format_id).unwrap_or(0);
            suf_b.cmp(&suf_a)
        })
        .then_with(|| {
            let ia = a.format_id.parse::<u32>().unwrap_or(0);
            let ib = b.format_id.parse::<u32>().unwrap_or(0);
            ia.cmp(&ib)
        })
}

#[cfg(test)]
fn select_best_hls_audio(formats: &[StreamFormat]) -> Option<StreamFormat> {
    select_best_hls_audio_for_lang(formats, None)
}

fn select_best_hls_audio_for_lang(
    formats: &[StreamFormat],
    audio_lang: Option<&str>,
) -> Option<StreamFormat> {
    let all_hls: Vec<&StreamFormat> = formats
        .iter()
        .filter(|f| {
            is_hls_url(&f.url)
                && (f.vcodec.is_empty() || f.vcodec == "none")
                && !f.ext.eq_ignore_ascii_case("mhtml")
        })
        .collect();
    let non_drc: Vec<&StreamFormat> = all_hls
        .iter()
        .copied()
        .filter(|f| !is_drc_format(f))
        .collect();
    let base_pool = if !non_drc.is_empty() { non_drc } else { all_hls };
    let pool = if let Some(lang) = audio_lang {
        let matched: Vec<&StreamFormat> = base_pool
            .iter()
            .copied()
            .filter(|f| format_matches_audio_lang(f, lang))
            .collect();
        if !matched.is_empty() {
            matched
        } else {
            base_pool
        }
    } else {
        base_pool
    };
    pool.into_iter()
        .max_by(|a, b| compare_audio_preference(a, b))
        .cloned()
}

fn is_isobmff_container(f: &StreamFormat) -> bool {
    if let Some(mt) = f.mime_type.as_deref() {
        let mt_lc = mt.to_ascii_lowercase();
        if mt_lc.starts_with("video/mp4") || mt_lc.starts_with("audio/mp4") {
            return true;
        }
        if mt_lc.starts_with("video/webm") || mt_lc.starts_with("audio/webm") {
            return false;
        }
    }
    matches!(f.ext.to_ascii_lowercase().as_str(), "mp4" | "m4a")
}

pub(crate) fn is_dash_format(f: &StreamFormat) -> bool {
    // Video.js VHS requires ISOBMFF sidx boxes for SegmentBase DASH manifests;
    // WebM uses EBML Cues which fails with MEDIA_ERR_SRC_NOT_SUPPORTED.
    !is_hls_url(&f.url)
        && is_isobmff_container(f)
        && f.init_range.as_deref().is_some_and(|s| !s.is_empty())
        && f.index_range.as_deref().is_some_and(|s| !s.is_empty())
}

fn video_compat_tier(f: &StreamFormat) -> u8 {
    let is_hls = is_hls_url(&f.url);
    let is_dash = is_dash_format(f);
    let has_audio = !f.acodec.is_empty() && f.acodec != "none";
    let vcodec = f.vcodec.to_lowercase();
    if is_hls && has_audio {
        5
    } else if (is_hls || is_dash) && vcodec.starts_with("avc1") {
        4
    } else if (is_hls || is_dash)
        && (vcodec.starts_with("vp09.00") || vcodec == "vp09" || vcodec == "vp9")
    {
        // Prefer 8-bit SDR VP9 (Profile 0) over 10-bit HDR VP9 (Profile 2) for universal MSE playback.
        3
    } else if (is_hls || is_dash) && (vcodec.starts_with("vp09") || vcodec.starts_with("vp9")) {
        2
    } else if is_hls || is_dash {
        1
    } else {
        0
    }
}

fn collect_playable_videos<'a>(
    formats: &'a [StreamFormat],
    has_hls_audio: bool,
    has_dash_audio: bool,
) -> Vec<&'a StreamFormat> {
    let all_video: Vec<&StreamFormat> = formats
        .iter()
        .filter(|f| !f.vcodec.is_empty() && f.vcodec != "none")
        .collect();

    // Include all playable HLS formats: muxed HLS (m3u8 with audio) plus video-only HLS
    // (including 1440p/2160p VP9/AV1 HLS) whenever a separate HLS audio playlist is available.
    let hls_playable: Vec<&StreamFormat> = all_video
        .iter()
        .copied()
        .filter(|f| {
            is_hls_url(&f.url)
                && (has_hls_audio || (!f.acodec.is_empty() && f.acodec != "none"))
        })
        .collect();
    if !hls_playable.is_empty() {
        return hls_playable;
    }

    // Include DASH adaptive video-only streams (InnerTube IOS fast path) when DASH audio exists.
    if has_dash_audio {
        let dash_playable: Vec<&StreamFormat> = all_video
            .iter()
            .copied()
            .filter(|f| is_dash_format(f))
            .collect();
        if !dash_playable.is_empty() {
            return dash_playable;
        }
    }

    // Otherwise prefer muxed direct HTTP (e.g. itag 18 mp4) over silent video-only streams.
    let http_muxed: Vec<&StreamFormat> = all_video
        .iter()
        .copied()
        .filter(|f| !is_hls_url(&f.url) && !f.acodec.is_empty() && f.acodec != "none")
        .collect();
    if !http_muxed.is_empty() {
        return http_muxed;
    }

    let hls_any: Vec<&StreamFormat> = all_video
        .iter()
        .copied()
        .filter(|f| is_hls_url(&f.url))
        .collect();
    if !hls_any.is_empty() {
        return hls_any;
    }

    all_video
}

fn extract_available_qualities(
    formats: &[StreamFormat],
    has_hls_audio: bool,
    has_dash_audio: bool,
) -> Vec<String> {
    let playable = collect_playable_videos(formats, has_hls_audio, has_dash_audio);
    let mut heights: Vec<u32> = playable
        .into_iter()
        .filter_map(|f| f.height)
        .filter(|&h| h >= 144)
        .collect();
    heights.sort_unstable_by(|a, b| b.cmp(a));
    heights.dedup();
    heights.into_iter().map(|h| format!("{h}p")).collect()
}

#[cfg(test)]
fn select_best_video(
    formats: &[StreamFormat],
    max_height: Option<u32>,
    has_hls_audio: bool,
    has_dash_audio: bool,
) -> Option<StreamFormat> {
    select_best_video_for_lang(formats, max_height, has_hls_audio, has_dash_audio, None)
}

fn select_best_video_for_lang(
    formats: &[StreamFormat],
    max_height: Option<u32>,
    has_hls_audio: bool,
    has_dash_audio: bool,
    audio_lang: Option<&str>,
) -> Option<StreamFormat> {
    let mut candidates = collect_playable_videos(formats, has_hls_audio, has_dash_audio);
    if let Some(limit) = max_height {
        let within: Vec<&StreamFormat> = candidates
            .iter()
            .copied()
            .filter(|f| f.height.unwrap_or(0) <= limit)
            .collect();
        if !within.is_empty() {
            candidates = within;
        }
    }
    if let Some(lang) = audio_lang {
        let lang_matched: Vec<&StreamFormat> = candidates
            .iter()
            .copied()
            .filter(|f| {
                !f.acodec.is_empty()
                    && f.acodec != "none"
                    && format_matches_audio_lang(f, lang)
            })
            .collect();
        if !lang_matched.is_empty() {
            candidates = lang_matched;
        }
    }
    candidates
        .into_iter()
        .max_by(|a, b| {
            let ha = a.height.unwrap_or(0);
            let hb = b.height.unwrap_or(0);
            ha.cmp(&hb)
                .then_with(|| video_compat_tier(a).cmp(&video_compat_tier(b)))
                .then_with(|| {
                    // For muxed formats carrying embedded audio (e.g. HLS 96-0..96-3),
                    // prefer the original/default language track over dubbed variants.
                    let pa = if !a.acodec.is_empty() && a.acodec != "none" {
                        audio_track_priority(a)
                    } else {
                        2
                    };
                    let pb = if !b.acodec.is_empty() && b.acodec != "none" {
                        audio_track_priority(b)
                    } else {
                        2
                    };
                    pa.cmp(&pb)
                })
                .then_with(|| {
                    a.fps
                        .unwrap_or(0.0)
                        .partial_cmp(&b.fps.unwrap_or(0.0))
                        .unwrap_or(std::cmp::Ordering::Equal)
                })
                .then_with(|| {
                    a.tbr
                        .unwrap_or(0.0)
                        .partial_cmp(&b.tbr.unwrap_or(0.0))
                        .unwrap_or(std::cmp::Ordering::Equal)
                })
                .then_with(|| {
                    let suf_a = format_id_numeric_suffix(&a.format_id).unwrap_or(0);
                    let suf_b = format_id_numeric_suffix(&b.format_id).unwrap_or(0);
                    suf_b.cmp(&suf_a)
                })
        })
        .cloned()
}

#[cfg(test)]
fn select_best_audio(formats: &[StreamFormat]) -> Option<StreamFormat> {
    select_best_audio_for_lang(formats, None)
}

fn select_best_audio_for_lang(
    formats: &[StreamFormat],
    audio_lang: Option<&str>,
) -> Option<StreamFormat> {
    // 1. Prefer audio-only HLS (e.g. itag 234/233) first: YouTube's HLS audio manifests
    // consistently return HTTP 200 without DASH 403 throttling on direct range probes.
    if let Some(hls_aud) = select_best_hls_audio_for_lang(formats, audio_lang) {
        return Some(hls_aud);
    }
    let audio_only: Vec<&StreamFormat> = formats
        .iter()
        .filter(|f| {
            (f.vcodec.is_empty() || f.vcodec == "none")
                && !f.acodec.is_empty()
                && f.acodec != "none"
        })
        .collect();
    let pool = if !audio_only.is_empty() {
        audio_only
    } else {
        let hls_audio: Vec<&StreamFormat> = formats
            .iter()
            .filter(|f| is_hls_url(&f.url) && !f.acodec.is_empty() && f.acodec != "none")
            .collect();
        if !hls_audio.is_empty() {
            hls_audio
        } else {
            formats
                .iter()
                .filter(|f| !f.acodec.is_empty() && f.acodec != "none")
                .collect()
        }
    };

    let non_drc: Vec<&StreamFormat> = pool
        .iter()
        .copied()
        .filter(|f| !is_drc_format(f))
        .collect();
    let non_drc_pool = if !non_drc.is_empty() { non_drc } else { pool };

    // Prefer ISOBMFF DASH audio (audio/mp4 / m4a with init+index ranges) over WebM/Opus
    // so DASH MPD manifests always pair ISOBMFF video + ISOBMFF audio for Video.js VHS.
    let dash_mp4: Vec<&StreamFormat> = non_drc_pool
        .iter()
        .copied()
        .filter(|f| is_dash_format(f))
        .collect();
    let base_pool = if !dash_mp4.is_empty() {
        dash_mp4
    } else {
        non_drc_pool
    };
    let final_pool = if let Some(lang) = audio_lang {
        let matched: Vec<&StreamFormat> = base_pool
            .iter()
            .copied()
            .filter(|f| format_matches_audio_lang(f, lang))
            .collect();
        if !matched.is_empty() {
            matched
        } else {
            base_pool
        }
    } else {
        base_pool
    };

    final_pool
        .into_iter()
        .max_by(|a, b| compare_audio_preference(a, b))
        .cloned()
}

/// Response payload returned by the local `playzi-stream://` proxy for WebView2 Video.js playback.
#[derive(Debug, Clone)]
pub struct ProxiedStreamResponse {
    pub status: u16,
    pub content_type: String,
    pub content_range: Option<String>,
    pub accept_ranges: Option<String>,
    pub bytes: Vec<u8>,
}

/// Builds a reusable `reqwest::Client` configured for proxying YouTube HLS/DASH playlists and segments.
pub fn build_stream_proxy_client() -> Result<reqwest::Client> {
    reqwest::Client::builder()
        .user_agent(DEFAULT_USER_AGENT)
        .pool_max_idle_per_host(12)
        .tcp_nodelay(true)
        .connect_timeout(Duration::from_secs(5))
        .read_timeout(Duration::from_secs(12))
        .timeout(Duration::from_secs(30))
        .redirect(reqwest::redirect::Policy::custom(|attempt| {
            if attempt.previous().len() >= 10 {
                return attempt.error("too many redirects");
            }
            if !is_allowed_stream_proxy_host(attempt.url()) {
                return attempt.error("redirect to disallowed stream proxy host");
            }
            attempt.follow()
        }))
        .build()
        .map_err(|err| CoreError::External(format!("Failed to build stream proxy client: {err}")))
}

fn xml_escape(input: &str) -> String {
    let mut out = String::with_capacity(input.len() + 16);
    for ch in input.chars() {
        match ch {
            '&' => out.push_str("&amp;"),
            '<' => out.push_str("&lt;"),
            '>' => out.push_str("&gt;"),
            '"' => out.push_str("&quot;"),
            '\'' => out.push_str("&apos;"),
            _ => out.push(ch),
        }
    }
    out
}

/// Builds a static DASH `isoff-on-demand:2011` `.mpd` manifest combining a video-only and
/// audio-only adaptive stream through the local `playzi-stream` proxy.
pub fn build_dash_mpd_manifest(
    duration: f64,
    video: &StreamFormat,
    audio: &StreamFormat,
    proxy_prefix: &str,
) -> Result<String> {
    build_dash_mpd_manifest_for_video(duration, video, audio, proxy_prefix, None)
}

/// Builds a static DASH `.mpd` manifest using stable `/yt-stream?v=<vid>&itag=<itag>` proxy
/// URLs when `video_id` is supplied, allowing transparent upstream upgrades mid-playback.
pub fn build_dash_mpd_manifest_for_video(
    duration: f64,
    video: &StreamFormat,
    audio: &StreamFormat,
    proxy_prefix: &str,
    video_id: Option<&str>,
) -> Result<String> {
    if !is_isobmff_container(video) || !is_isobmff_container(audio) {
        return Err(CoreError::External(
            "DASH manifest requires ISOBMFF (mp4/m4a) video and audio streams".into(),
        ));
    }
    let v_init = video
        .init_range
        .as_deref()
        .filter(|s| !s.is_empty())
        .ok_or_else(|| CoreError::External("Video stream missing DASH initRange".into()))?;
    let v_index = video
        .index_range
        .as_deref()
        .filter(|s| !s.is_empty())
        .ok_or_else(|| CoreError::External("Video stream missing DASH indexRange".into()))?;
    let a_init = audio
        .init_range
        .as_deref()
        .filter(|s| !s.is_empty())
        .ok_or_else(|| CoreError::External("Audio stream missing DASH initRange".into()))?;
    let a_index = audio
        .index_range
        .as_deref()
        .filter(|s| !s.is_empty())
        .ok_or_else(|| CoreError::External("Audio stream missing DASH indexRange".into()))?;

    let dur = if duration > 0.0 && duration.is_finite() {
        duration
    } else {
        36000.0
    };
    let video_mime = video.mime_type.as_deref().unwrap_or_else(|| {
        if video.ext.eq_ignore_ascii_case("webm") {
            "video/webm"
        } else {
            "video/mp4"
        }
    });
    let audio_mime = audio.mime_type.as_deref().unwrap_or_else(|| {
        if audio.ext.eq_ignore_ascii_case("webm") {
            "audio/webm"
        } else {
            "audio/mp4"
        }
    });
    let video_codec = xml_escape(if video.vcodec.is_empty() || video.vcodec == "none" {
        "avc1.640028"
    } else {
        &video.vcodec
    });
    let audio_codec = xml_escape(if audio.acodec.is_empty() || audio.acodec == "none" {
        "mp4a.40.2"
    } else {
        &audio.acodec
    });
    let video_url = xml_escape(&encode_dash_base_url(proxy_prefix, video_id, video));
    let audio_url = xml_escape(&encode_dash_base_url(proxy_prefix, video_id, audio));
    let width = video.width.unwrap_or(1280);
    let height = video.height.unwrap_or(720);
    let fps = video.fps.unwrap_or(30.0).round().max(1.0) as u32;
    let bw_v = ((video.tbr.unwrap_or(2000.0) * 1000.0).round() as u64).max(100_000);
    let bw_a = ((audio.abr.or(audio.tbr).unwrap_or(128.0) * 1000.0).round() as u64).max(32_000);
    let asr = audio.asr.unwrap_or(44100);
    let channels = audio.audio_channels.unwrap_or(2);
    let v_id = xml_escape(if video.format_id.is_empty() {
        "video"
    } else {
        &video.format_id
    });
    let a_id = xml_escape(if audio.format_id.is_empty() {
        "audio"
    } else {
        &audio.format_id
    });

    Ok(format!(
        r#"<?xml version="1.0" encoding="UTF-8"?>
<MPD xmlns="urn:mpeg:dash:schema:mpd:2011" type="static" mediaPresentationDuration="PT{dur:.3}S" minBufferTime="PT2S" profiles="urn:mpeg:dash:profile:isoff-on-demand:2011">
  <Period duration="PT{dur:.3}S">
    <AdaptationSet id="video" contentType="video" mimeType="{video_mime}" codecs="{video_codec}" width="{width}" height="{height}" frameRate="{fps}" startWithSAP="1" subsegmentAlignment="true">
      <Representation id="{v_id}" bandwidth="{bw_v}" width="{width}" height="{height}">
        <BaseURL>{video_url}</BaseURL>
        <SegmentBase indexRange="{v_index}" indexRangeExact="true">
          <Initialization range="{v_init}" />
        </SegmentBase>
      </Representation>
    </AdaptationSet>
    <AdaptationSet id="audio" contentType="audio" mimeType="{audio_mime}" codecs="{audio_codec}" startWithSAP="1" subsegmentAlignment="true">
      <Representation id="{a_id}" bandwidth="{bw_a}" audioSamplingRate="{asr}">
        <AudioChannelConfiguration schemeIdUri="urn:mpeg:dash:23003:3:audio_channel_configuration:2011" value="{channels}" />
        <BaseURL>{audio_url}</BaseURL>
        <SegmentBase indexRange="{a_index}" indexRangeExact="true">
          <Initialization range="{a_init}" />
        </SegmentBase>
      </Representation>
    </AdaptationSet>
  </Period>
</MPD>
"#
    ))
}

/// Builds an audio-only ISO-BMFF on-demand DASH `.mpd` manifest for an adaptive audio stream
/// proxied through the local `playzi-stream` custom protocol.
pub fn build_dash_audio_mpd_manifest(
    duration: f64,
    audio: &StreamFormat,
    proxy_prefix: &str,
) -> Result<String> {
    build_dash_audio_mpd_manifest_for_video(duration, audio, proxy_prefix, None)
}

/// Builds an audio-only DASH `.mpd` manifest using stable `/yt-stream?v=<vid>&itag=<itag>` proxy
/// URLs when `video_id` is supplied.
pub fn build_dash_audio_mpd_manifest_for_video(
    duration: f64,
    audio: &StreamFormat,
    proxy_prefix: &str,
    video_id: Option<&str>,
) -> Result<String> {
    if !is_isobmff_container(audio) {
        return Err(CoreError::External(
            "DASH audio manifest requires an ISOBMFF (mp4/m4a) audio stream".into(),
        ));
    }
    let a_init = audio
        .init_range
        .as_deref()
        .filter(|s| !s.is_empty())
        .ok_or_else(|| CoreError::External("Audio stream missing DASH initRange".into()))?;
    let a_index = audio
        .index_range
        .as_deref()
        .filter(|s| !s.is_empty())
        .ok_or_else(|| CoreError::External("Audio stream missing DASH indexRange".into()))?;

    let dur = if duration > 0.0 && duration.is_finite() {
        duration
    } else {
        36000.0
    };
    let audio_mime = audio.mime_type.as_deref().unwrap_or("audio/mp4");
    let audio_codec = xml_escape(if audio.acodec.is_empty() || audio.acodec == "none" {
        "mp4a.40.2"
    } else {
        &audio.acodec
    });
    let audio_url = xml_escape(&encode_dash_base_url(proxy_prefix, video_id, audio));
    let bw_a = ((audio.abr.or(audio.tbr).unwrap_or(128.0) * 1000.0).round() as u64).max(32_000);
    let asr = audio.asr.unwrap_or(44100);
    let channels = audio.audio_channels.unwrap_or(2);
    let a_id = xml_escape(if audio.format_id.is_empty() {
        "audio"
    } else {
        &audio.format_id
    });

    Ok(format!(
        r#"<?xml version="1.0" encoding="UTF-8"?>
<MPD xmlns="urn:mpeg:dash:schema:mpd:2011" type="static" mediaPresentationDuration="PT{dur:.3}S" minBufferTime="PT2S" profiles="urn:mpeg:dash:profile:isoff-on-demand:2011">
  <Period duration="PT{dur:.3}S">
    <AdaptationSet id="audio" contentType="audio" mimeType="{audio_mime}" codecs="{audio_codec}" startWithSAP="1" subsegmentAlignment="true">
      <Representation id="{a_id}" bandwidth="{bw_a}" audioSamplingRate="{asr}">
        <AudioChannelConfiguration schemeIdUri="urn:mpeg:dash:23003:3:audio_channel_configuration:2011" value="{channels}" />
        <BaseURL>{audio_url}</BaseURL>
        <SegmentBase indexRange="{a_index}" indexRangeExact="true">
          <Initialization range="{a_init}" />
        </SegmentBase>
      </Representation>
    </AdaptationSet>
  </Period>
</MPD>
"#
    ))
}

fn encode_dash_base_url(
    proxy_prefix: &str,
    video_id: Option<&str>,
    fmt: &StreamFormat,
) -> String {
    if let Some(vid) = video_id.filter(|s| !s.is_empty()) {
        if !fmt.format_id.is_empty() && !is_hls_url(&fmt.url) {
            let v_enc: String = url::form_urlencoded::byte_serialize(vid.as_bytes()).collect();
            let i_enc: String =
                url::form_urlencoded::byte_serialize(fmt.format_id.as_bytes()).collect();
            return format!("{proxy_prefix}yt-stream?v={v_enc}&itag={i_enc}");
        }
    }
    encode_proxy_url(proxy_prefix, &fmt.url)
}

fn encode_proxy_url(proxy_prefix: &str, absolute_url: &str) -> String {
    let encoded: String = url::form_urlencoded::byte_serialize(absolute_url.as_bytes()).collect();
    format!("{proxy_prefix}?url={encoded}")
}

/// Optional stream metadata embedded into the synthetic HLS Master Playlist
/// (`CODECS`, `RESOLUTION`, `BANDWIDTH`) so Video.js VHS configures MSE properly
/// for fMP4 VP9/AV1 streams above 1080p.
#[derive(Debug, Clone, Default)]
pub struct HlsMasterMeta {
    pub vcodec: Option<String>,
    pub acodec: Option<String>,
    pub width: Option<u32>,
    pub height: Option<u32>,
    pub bandwidth: Option<u64>,
}

fn sanitize_hls_codec(raw: Option<&str>) -> Option<String> {
    let s = raw?.trim();
    if s.is_empty() || s.eq_ignore_ascii_case("none") || s.eq_ignore_ascii_case("unknown") {
        return None;
    }
    let cleaned: String = s
        .chars()
        .filter(|c| c.is_ascii_alphanumeric() || matches!(c, '.' | '-' | '_'))
        .collect();
    if cleaned.is_empty() {
        None
    } else {
        Some(cleaned)
    }
}

/// Builds a synthetic HLS Master Playlist combining separate video-only and audio-only HLS
/// media playlists through the local `playzi-stream` proxy so Video.js plays both tracks together.
pub fn build_hls_master_playlist(
    video_url: &str,
    audio_url: &str,
    proxy_prefix: &str,
) -> String {
    build_hls_master_playlist_with_meta(
        video_url,
        audio_url,
        proxy_prefix,
        &HlsMasterMeta::default(),
    )
}

/// Builds a synthetic HLS Master Playlist with explicit `CODECS`, `RESOLUTION`, and `BANDWIDTH`
/// attributes. Without `CODECS`, Video.js VHS falls back to probing the fMP4 `stsd` box which
/// yields bare `vp09` (rejected by Chromium MSE), breaking 1440p/2160p playback.
pub fn build_hls_master_playlist_with_meta(
    video_url: &str,
    audio_url: &str,
    proxy_prefix: &str,
    meta: &HlsMasterMeta,
) -> String {
    let proxied_audio = encode_proxy_url(proxy_prefix, audio_url);
    let proxied_video = encode_proxy_url(proxy_prefix, video_url);
    let bandwidth = meta.bandwidth.filter(|&b| b > 0).unwrap_or(5_000_000);

    let mut stream_inf = format!("BANDWIDTH={bandwidth}");
    if let (Some(w), Some(h)) = (
        meta.width.filter(|&v| v > 0),
        meta.height.filter(|&v| v > 0),
    ) {
        stream_inf.push_str(&format!(",RESOLUTION={w}x{h}"));
    }
    if let Some(vc) = sanitize_hls_codec(meta.vcodec.as_deref()) {
        let ac = sanitize_hls_codec(meta.acodec.as_deref())
            .unwrap_or_else(|| "mp4a.40.2".to_string());
        stream_inf.push_str(&format!(",CODECS=\"{vc},{ac}\""));
    }
    stream_inf.push_str(",AUDIO=\"aud\"");

    format!(
        "#EXTM3U\n\
         #EXT-X-VERSION:6\n\
         #EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID=\"aud\",NAME=\"Default\",DEFAULT=YES,AUTOSELECT=YES,URI=\"{proxied_audio}\"\n\
         #EXT-X-STREAM-INF:{stream_inf}\n\
         {proxied_video}\n"
    )
}

/// Detects YouTube muxed HLS (`itag 91..96`) trailing segments that start at or after the end of
/// the video track (`sgovp` `dur`) so they contain only trailing AAC audio packets and 0 video
/// packets. Video.js VHS (`checkForIllegalMediaSwitch`) treats such a segment in a muxed video
/// playlist as a fatal `playlistExclusionDuration: Infinity` error ("Playback cannot continue").
fn is_youtube_muxed_audio_only_tail_segment(
    seg_url: &str,
    extinf_secs: Option<f64>,
    is_last_vod_segment: bool,
) -> bool {
    let lower = seg_url.to_ascii_lowercase();
    if !lower.contains("sgovp/") || !lower.contains("sgoap/") {
        return false;
    }

    // Extract video track duration from `sgovp/...dur%3D<secs>` or `dur=<secs>`.
    let video_dur_ms = lower.find("sgovp/").and_then(|pos| {
        let rest = &lower[pos + 6..];
        let seg = rest.split('/').next()?;
        let dur_part = seg
            .find("dur%3d")
            .map(|i| &seg[i + 6..])
            .or_else(|| seg.find("dur=").map(|i| &seg[i + 4..]))?;
        let num_str: String = dur_part
            .chars()
            .take_while(|c| c.is_ascii_digit() || *c == '.')
            .collect();
        num_str.parse::<f64>().ok().map(|s| s * 1000.0)
    });

    // Extract segment start offset from `/begin/<ms>/`.
    let begin_ms = lower.find("/begin/").and_then(|pos| {
        let rest = &lower[pos + 7..];
        let num_str = rest.split('/').next()?;
        num_str.parse::<f64>().ok()
    });

    if let (Some(v_ms), Some(b_ms)) = (video_dur_ms, begin_ms) {
        if b_ms + 1.0 >= v_ms {
            return true;
        }
    }

    // Fallback: if this is the final VOD segment of a YouTube muxed playlist and is sub-250ms,
    // it is an audio-overhang tail with 0 video frames.
    is_last_vod_segment && extinf_secs.is_some_and(|d| d < 0.25)
}

fn parse_extinf_duration(line: &str) -> Option<f64> {
    let rest = line.trim().strip_prefix("#EXTINF:")?;
    let dur_str = rest.split(',').next()?.trim();
    dur_str.parse::<f64>().ok()
}

/// Rewrites every segment URI and `URI="..."` tag attribute inside an HLS `.m3u8` playlist
/// so WebView2 fetches all sub-playlists and media segments through `playzi-stream://` without CORS errors.
/// Also strips YouTube muxed HLS trailing audio-only tail segments that trigger fatal VHS decode switches.
pub fn rewrite_m3u8_playlist(body: &str, base_url: &str, proxy_prefix: &str) -> String {
    let base = Url::parse(base_url).ok();
    let resolve_abs = |raw: &str| -> String {
        let trimmed = raw.trim();
        if trimmed.is_empty() {
            return String::new();
        }
        if trimmed.starts_with("http://") || trimmed.starts_with("https://") {
            trimmed.to_string()
        } else if let Some(b) = &base {
            b.join(trimmed)
                .map(|u| u.to_string())
                .unwrap_or_else(|_| trimmed.to_string())
        } else {
            trimmed.to_string()
        }
    };
    let resolve = |raw: &str| -> String {
        let abs = resolve_abs(raw);
        if abs.is_empty() {
            return String::new();
        }
        encode_proxy_url(proxy_prefix, &abs)
    };

    let raw_lines: Vec<&str> = body.lines().collect();
    let is_vod = raw_lines
        .iter()
        .any(|l| l.trim().eq_ignore_ascii_case("#EXT-X-ENDLIST"));
    let media_uri_indices: Vec<usize> = raw_lines
        .iter()
        .enumerate()
        .filter_map(|(idx, l)| {
            let t = l.trim();
            (!t.is_empty() && !t.starts_with('#')).then_some(idx)
        })
        .collect();
    let last_media_idx = if is_vod && media_uri_indices.len() >= 2 {
        media_uri_indices.last().copied()
    } else {
        None
    };

    // Identify line indices to drop (trailing audio-only segment URI + its preceding #EXTINF).
    let mut skip_lines = std::collections::HashSet::new();
    if media_uri_indices.len() >= 2 {
        for &uri_idx in &media_uri_indices {
            let abs_uri = resolve_abs(raw_lines[uri_idx]);
            let prev_extinf_idx = (0..uri_idx)
                .rev()
                .find(|&i| !raw_lines[i].trim().is_empty())
                .filter(|&i| raw_lines[i].trim().starts_with("#EXTINF:"));
            let extinf_secs = prev_extinf_idx.and_then(|i| parse_extinf_duration(raw_lines[i]));
            let is_last_vod = last_media_idx == Some(uri_idx);
            if is_youtube_muxed_audio_only_tail_segment(&abs_uri, extinf_secs, is_last_vod) {
                skip_lines.insert(uri_idx);
                if let Some(ext_idx) = prev_extinf_idx {
                    skip_lines.insert(ext_idx);
                }
            }
        }
    }

    let mut out = String::with_capacity(body.len() + 512);
    for (idx, line) in raw_lines.into_iter().enumerate() {
        if skip_lines.contains(&idx) {
            continue;
        }
        let trimmed = line.trim();
        if trimmed.is_empty() {
            out.push('\n');
            continue;
        }
        if trimmed.starts_with('#') {
            if let Some(uri_pos) = line.find("URI=\"") {
                let value_start = uri_pos + 5;
                if let Some(rel_end) = line[value_start..].find('"') {
                    let value_end = value_start + rel_end;
                    let orig_uri = &line[value_start..value_end];
                    let rewritten = resolve(orig_uri);
                    out.push_str(&line[..value_start]);
                    out.push_str(&rewritten);
                    out.push_str(&line[value_end..]);
                    out.push('\n');
                    continue;
                }
            }
            out.push_str(line);
            out.push('\n');
        } else {
            out.push_str(&resolve(trimmed));
            out.push('\n');
        }
    }
    out
}

fn is_allowed_stream_proxy_host(parsed: &Url) -> bool {
    if !matches!(parsed.scheme(), "http" | "https") {
        return false;
    }
    let Some(host) = parsed.host_str().map(|h| h.to_ascii_lowercase()) else {
        return false;
    };
    // Reject raw IP literals (prevents loopback/LAN/metadata SSRF).
    if host.parse::<std::net::IpAddr>().is_ok()
        || (host.starts_with('[') && host.ends_with(']'))
    {
        return false;
    }
    const ALLOWED_EXACT: &[&str] = &[
        "googlevideo.com",
        "youtube.com",
        "ytimg.com",
        "ggpht.com",
        "googleusercontent.com",
    ];
    ALLOWED_EXACT
        .iter()
        .any(|d| host == *d || host.ends_with(&format!(".{d}")))
}

fn extract_user_agent_header(headers: &HashMap<String, String>) -> Option<String> {
    headers
        .iter()
        .find(|(k, _)| k.eq_ignore_ascii_case("user-agent"))
        .map(|(_, v)| v.trim().to_string())
        .filter(|v| !v.is_empty())
}

/// Fetches an upstream media URL or HLS playlist for the `playzi-stream://` custom protocol.
pub async fn fetch_proxied_stream(
    client: &reqwest::Client,
    raw_url: &str,
    range_header: Option<&str>,
    proxy_prefix: &str,
) -> Result<ProxiedStreamResponse> {
    fetch_proxied_stream_with_ua(client, raw_url, range_header, proxy_prefix, None).await
}

/// Fetches an upstream media URL or HLS playlist with an optional upstream `User-Agent` override.
pub async fn fetch_proxied_stream_with_ua(
    client: &reqwest::Client,
    raw_url: &str,
    range_header: Option<&str>,
    proxy_prefix: &str,
    user_agent: Option<&str>,
) -> Result<ProxiedStreamResponse> {
    let parsed = validate_http_url(raw_url)?;
    if !is_allowed_stream_proxy_host(&parsed) {
        return Err(CoreError::Validation(
            "Host no permitido para el proxy de stream".into(),
        ));
    }

    const MAX_ATTEMPTS: usize = 3;
    const BACKOFF_MS: [u64; 2] = [200, 500];
    let mut attempt = 0usize;

    let (status, final_url, content_type, content_range, accept_ranges, bytes) = loop {
        attempt += 1;
        let is_ios_videoplayback = parsed.path().contains("/videoplayback")
            && parsed.query().is_some_and(|q| q.contains("c=IOS"));
        let mut req = client.get(parsed.clone()).header("Accept", "*/*");
        if is_ios_videoplayback {
            req = req.header("User-Agent", IOS_INNERTUBE_USER_AGENT);
        } else if let Some(ua) = user_agent.map(str::trim).filter(|s| !s.is_empty()) {
            req = req.header("User-Agent", ua);
        }
        if let Some(range) = range_header.filter(|r| !r.trim().is_empty()) {
            req = req.header("Range", range);
        } else if is_ios_videoplayback {
            // Video.js VHS probes DASH SegmentBase URLs without a Range header to detect the
            // container type (mp4 vs webm), and YouTube's c=IOS videoplayback endpoints return
            // HTTP 403 when Range is omitted. A 64 KiB head range satisfies both the container
            // probe and the sidx index in a single 206 response without buffering the whole file.
            req = req.header("Range", "bytes=0-65535");
        }

        let resp = match req.send().await {
            Ok(r) => r,
            Err(err) => {
                if attempt < MAX_ATTEMPTS {
                    tokio::time::sleep(Duration::from_millis(BACKOFF_MS[attempt - 1])).await;
                    continue;
                }
                return Err(CoreError::External(format!(
                    "Stream proxy request failed: {err}"
                )));
            }
        };

        if !is_allowed_stream_proxy_host(resp.url()) {
            return Err(CoreError::Validation(
                "Redirección a host no permitido en el proxy de stream".into(),
            ));
        }

        let status = resp.status().as_u16();
        let retryable_status = status == 429 || (500..=504).contains(&status);
        if retryable_status && attempt < MAX_ATTEMPTS {
            tokio::time::sleep(Duration::from_millis(BACKOFF_MS[attempt - 1])).await;
            continue;
        }

        let final_url = resp.url().to_string();
        let content_type = resp
            .headers()
            .get(reqwest::header::CONTENT_TYPE)
            .and_then(|v| v.to_str().ok())
            .unwrap_or("application/octet-stream")
            .to_string();
        let content_range = resp
            .headers()
            .get(reqwest::header::CONTENT_RANGE)
            .and_then(|v| v.to_str().ok())
            .map(ToString::to_string);
        let accept_ranges = resp
            .headers()
            .get(reqwest::header::ACCEPT_RANGES)
            .and_then(|v| v.to_str().ok())
            .map(ToString::to_string);

        const MAX_PROXY_BODY_BYTES: usize = 64 * 1024 * 1024;
        if let Some(cl) = resp.content_length()
            && cl as usize > MAX_PROXY_BODY_BYTES
        {
            return Err(CoreError::External(format!(
                "Stream proxy response too large ({cl} bytes)"
            )));
        }

        let mut resp = resp;
        let mut buf = Vec::with_capacity(
            resp.content_length()
                .map(|n| (n as usize).min(MAX_PROXY_BODY_BYTES))
                .unwrap_or(0),
        );
        let mut read_err = None;
        while let Some(chunk_res) = resp.chunk().await.transpose() {
            match chunk_res {
                Ok(chunk) => {
                    if buf.len().saturating_add(chunk.len()) > MAX_PROXY_BODY_BYTES {
                        return Err(CoreError::External(
                            "Stream proxy response exceeded maximum allowed size".into(),
                        ));
                    }
                    buf.extend_from_slice(&chunk);
                }
                Err(err) => {
                    read_err = Some(err);
                    break;
                }
            }
        }
        match read_err {
            None => {
                break (
                    status,
                    final_url,
                    content_type,
                    content_range,
                    accept_ranges,
                    buf,
                );
            }
            Some(err) => {
                if attempt < MAX_ATTEMPTS {
                    tokio::time::sleep(Duration::from_millis(BACKOFF_MS[attempt - 1])).await;
                    continue;
                }
                return Err(CoreError::External(format!(
                    "Stream proxy body read failed: {err}"
                )));
            }
        }
    };

    let looks_like_m3u8 = content_type.to_lowercase().contains("mpegurl")
        || is_hls_url(&final_url)
        || bytes.starts_with(b"#EXTM3U");

    if looks_like_m3u8 && (200..300).contains(&status) {
        let text = String::from_utf8_lossy(&bytes);
        if text.trim_start().starts_with("#EXTM3U") {
            let rewritten = rewrite_m3u8_playlist(&text, &final_url, proxy_prefix);
            return Ok(ProxiedStreamResponse {
                status,
                content_type: "application/vnd.apple.mpegurl".to_string(),
                content_range: None,
                accept_ranges: None,
                bytes: rewritten.into_bytes(),
            });
        }
    }

    let normalized_ct = if content_type.eq_ignore_ascii_case("application/octet-stream")
        && (final_url.contains(".ts") || final_url.contains("/seg.ts"))
    {
        "video/mp2t".to_string()
    } else {
        content_type
    };

    Ok(ProxiedStreamResponse {
        status,
        content_type: normalized_ct,
        content_range,
        accept_ranges,
        bytes,
    })
}

fn extract_audio_tracks(formats: &[StreamFormat]) -> Vec<AudioTrack> {
    let mut best_by_lang: HashMap<String, AudioTrack> = HashMap::new();
    for f in formats {
        if f.acodec.is_empty() || f.acodec == "none" {
            continue;
        }
        if !f.vcodec.is_empty() && f.vcodec != "none" {
            continue;
        }
        if is_drc_format(f) {
            continue;
        }
        let lang = f.language.clone().unwrap_or_else(|| "default".into());
        let label = f
            .language_name
            .clone()
            .unwrap_or_else(|| lang.clone());
        let is_default = lang == "default" || is_original_audio_track(f);
        let bitrate = f.abr.or(f.tbr).unwrap_or(0.0);
        let replace = match best_by_lang.get(&lang) {
            None => true,
            Some(existing) => {
                (is_default && !existing.is_default)
                    || (is_default == existing.is_default && bitrate > existing.abr.unwrap_or(0.0))
            }
        };
        if replace {
            best_by_lang.insert(
                lang.clone(),
                AudioTrack {
                    lang: lang.clone(),
                    label,
                    format_id: f.format_id.clone(),
                    abr: f.abr.or(f.tbr),
                    acodec: f.acodec.clone(),
                    is_default,
                },
            );
        }
    }
    let mut tracks: Vec<AudioTrack> = best_by_lang.into_values().collect();
    tracks.sort_by(|a, b| {
        b.is_default
            .cmp(&a.is_default)
            .then_with(|| a.lang.cmp(&b.lang))
    });
    tracks
}

pub fn extract_url_expire(raw_url: &str) -> Option<i64> {
    let parsed = Url::parse(raw_url).ok()?;
    for (k, v) in parsed.query_pairs() {
        if k == "expire" {
            if let Ok(ts) = v.parse::<i64>() {
                return Some(ts);
            }
        }
    }
    if let Some(mut segments) = parsed.path_segments() {
        while let Some(seg) = segments.next() {
            if seg == "expire" {
                if let Some(val) = segments.next() {
                    if let Ok(ts) = val.parse::<i64>() {
                        return Some(ts);
                    }
                }
            }
        }
    }
    None
}

/// Resolves the player executable path, falling back to standard installation
/// locations (e.g. `winget install shinchiro.mpv` under `C:\Program Files\MPV Player`)
/// Resolves a player binary path, honoring explicit custom paths (file, directory, or root-relative)
/// and falling back to standard installation paths and local `bin/` sidecars only for bare names.
pub fn resolve_player_binary(backend: PlayerBackend, configured: &str, root: &Path) -> String {
    let trimmed = configured
        .trim()
        .trim_matches('"')
        .trim_matches('\'')
        .trim();

    if !trimmed.is_empty() {
        if let Some(resolved) = resolve_explicit_binary_path(backend, trimmed, root) {
            return resolved;
        }
        // If the user explicitly configured a path (contains directory separators or drive prefix),
        // honor it verbatim instead of silently substituting another installation.
        if looks_like_explicit_path(trimmed) {
            return trimmed.to_string();
        }
        if binary_exists(trimmed) {
            return trimmed.to_string();
        }
    }

    let exe_dir = std::env::current_exe()
        .ok()
        .and_then(|exe| exe.parent().map(Path::to_path_buf));

    let mut candidates: Vec<PathBuf> = Vec::new();
    match backend {
        PlayerBackend::Mpv => {
            #[cfg(windows)]
            {
                if let Some(dir) = &exe_dir {
                    candidates.push(dir.join("bin").join("mpv.exe"));
                    candidates.push(dir.join("mpv.exe"));
                }
                candidates.push(root.join("bin").join("mpv.exe"));
                candidates.push(PathBuf::from(r"C:\Program Files\MPV Player\mpv.exe"));
                candidates.push(PathBuf::from(r"C:\Program Files (x86)\MPV Player\mpv.exe"));
                candidates.push(PathBuf::from(r"C:\Program Files\mpv\mpv.exe"));
                if let Ok(local_app_data) = std::env::var("LOCALAPPDATA") {
                    candidates.push(PathBuf::from(&local_app_data).join("Programs").join("mpv").join("mpv.exe"));
                    candidates.push(PathBuf::from(&local_app_data).join("Microsoft").join("WinGet").join("Links").join("mpv.exe"));
                    if let Some(winget_mpv) = find_winget_package_exe(&local_app_data, "mpv", "mpv.exe") {
                        candidates.push(winget_mpv);
                    }
                }
                if let Ok(user_profile) = std::env::var("USERPROFILE") {
                    candidates.push(PathBuf::from(&user_profile).join("scoop").join("shims").join("mpv.exe"));
                }
            }
            #[cfg(not(windows))]
            {
                if let Some(dir) = &exe_dir {
                    candidates.push(dir.join("bin").join("mpv"));
                    candidates.push(dir.join("mpv"));
                }
                candidates.push(root.join("bin").join("mpv"));
                candidates.push(PathBuf::from("/usr/bin/mpv"));
                candidates.push(PathBuf::from("/usr/local/bin/mpv"));
                candidates.push(PathBuf::from("/opt/homebrew/bin/mpv"));
            }
        }
        PlayerBackend::Vlc => {
            #[cfg(windows)]
            {
                if let Some(dir) = &exe_dir {
                    candidates.push(dir.join("bin").join("vlc.exe"));
                    candidates.push(dir.join("vlc.exe"));
                }
                candidates.push(root.join("bin").join("vlc.exe"));
                candidates.push(PathBuf::from(r"C:\Program Files\VideoLAN\VLC\vlc.exe"));
                candidates.push(PathBuf::from(r"C:\Program Files (x86)\VideoLAN\VLC\vlc.exe"));
            }
            #[cfg(not(windows))]
            {
                if let Some(dir) = &exe_dir {
                    candidates.push(dir.join("bin").join("vlc"));
                    candidates.push(dir.join("vlc"));
                }
                candidates.push(root.join("bin").join("vlc"));
                candidates.push(PathBuf::from("/usr/bin/vlc"));
                candidates.push(PathBuf::from("/usr/local/bin/vlc"));
            }
        }
    }

    for candidate in candidates {
        if candidate.is_file() {
            return candidate.to_string_lossy().to_string();
        }
    }

    trimmed.to_string()
}

fn looks_like_explicit_path(value: &str) -> bool {
    value.contains('/') || value.contains('\\') || value.contains(':')
}

fn resolve_explicit_binary_path(
    backend: PlayerBackend,
    trimmed: &str,
    root: &Path,
) -> Option<String> {
    let raw = PathBuf::from(trimmed);
    let mut bases = vec![raw.clone()];
    if raw.is_relative() {
        bases.push(root.join(&raw));
    }

    let default_names: &[&str] = match backend {
        PlayerBackend::Mpv => {
            #[cfg(windows)]
            { &["mpv.exe", "mpv"] }
            #[cfg(not(windows))]
            { &["mpv"] }
        }
        PlayerBackend::Vlc => {
            #[cfg(windows)]
            { &["vlc.exe", "vlc"] }
            #[cfg(not(windows))]
            { &["vlc"] }
        }
    };

    for base in bases {
        if base.is_file() {
            return Some(base.to_string_lossy().to_string());
        }
        #[cfg(windows)]
        {
            if !base.to_string_lossy().to_lowercase().ends_with(".exe") {
                let with_exe = PathBuf::from(format!("{}.exe", base.display()));
                if with_exe.is_file() {
                    return Some(with_exe.to_string_lossy().to_string());
                }
            }
        }
        if base.is_dir() {
            for name in default_names {
                let candidate = base.join(name);
                if candidate.is_file() {
                    return Some(candidate.to_string_lossy().to_string());
                }
            }
        }
    }
    None
}

#[cfg(windows)]
fn find_winget_package_exe(local_app_data: &str, name_substr: &str, exe_name: &str) -> Option<PathBuf> {
    let winget_pkgs = PathBuf::from(local_app_data)
        .join("Microsoft")
        .join("WinGet")
        .join("Packages");
    let entries = std::fs::read_dir(&winget_pkgs).ok()?;
    let needle = name_substr.to_ascii_lowercase();
    for entry in entries.flatten() {
        let name = entry.file_name().to_string_lossy().to_ascii_lowercase();
        if !name.contains(&needle) {
            continue;
        }
        let dir = entry.path();
        let direct = dir.join(exe_name);
        if direct.is_file() {
            return Some(direct);
        }
        if let Ok(sub_entries) = std::fs::read_dir(&dir) {
            for sub in sub_entries.flatten() {
                let sub_path = sub.path();
                let nested = sub_path.join(exe_name);
                if nested.is_file() {
                    return Some(nested);
                }
                let nested_bin = sub_path.join("bin").join(exe_name);
                if nested_bin.is_file() {
                    return Some(nested_bin);
                }
            }
        }
    }
    None
}

pub fn discover_ytdlp_binary(root: &Path) -> String {
    let venv_candidate = if cfg!(windows) {
        root.join(".venv").join("Scripts").join("yt-dlp.exe")
    } else {
        root.join(".venv").join("bin").join("yt-dlp")
    };
    if venv_candidate.is_file() {
        return venv_candidate.to_string_lossy().to_string();
    }

    if let Ok(exe) = std::env::current_exe() {
        if let Some(dir) = exe.parent() {
            let sidecar_bin = if cfg!(windows) {
                dir.join("bin").join("yt-dlp.exe")
            } else {
                dir.join("bin").join("yt-dlp")
            };
            if sidecar_bin.is_file() {
                return sidecar_bin.to_string_lossy().to_string();
            }
            let sidecar = if cfg!(windows) {
                dir.join("yt-dlp.exe")
            } else {
                dir.join("yt-dlp")
            };
            if sidecar.is_file() {
                return sidecar.to_string_lossy().to_string();
            }
        }
    }

    let root_bin = if cfg!(windows) {
        root.join("bin").join("yt-dlp.exe")
    } else {
        root.join("bin").join("yt-dlp")
    };
    if root_bin.is_file() {
        return root_bin.to_string_lossy().to_string();
    }

    if binary_exists("yt-dlp") {
        return "yt-dlp".into();
    }

    #[cfg(windows)]
    {
        if let Ok(local_app_data) = std::env::var("LOCALAPPDATA") {
            let base = PathBuf::from(&local_app_data);
            let direct_candidates = [
                base.join("Microsoft").join("WinGet").join("Links").join("yt-dlp.exe"),
                base.join("Programs").join("yt-dlp").join("yt-dlp.exe"),
            ];
            for cand in direct_candidates {
                if cand.is_file() {
                    return cand.to_string_lossy().to_string();
                }
            }
            if let Some(winget_exe) = find_winget_package_exe(&local_app_data, "yt-dlp", "yt-dlp.exe") {
                return winget_exe.to_string_lossy().to_string();
            }
        }
        if let Ok(profile) = std::env::var("USERPROFILE") {
            let scoop = PathBuf::from(profile).join("scoop").join("shims").join("yt-dlp.exe");
            if scoop.is_file() {
                return scoop.to_string_lossy().to_string();
            }
        }
        let choco = PathBuf::from(r"C:\ProgramData\chocolatey\bin\yt-dlp.exe");
        if choco.is_file() {
            return choco.to_string_lossy().to_string();
        }
    }

    "yt-dlp".into()
}

pub fn discover_ffmpeg_binary(configured: &str, root: &Path) -> String {
    let trimmed = configured
        .trim()
        .trim_matches('"')
        .trim_matches('\'')
        .trim();

    if !trimmed.is_empty() {
        let raw = PathBuf::from(trimmed);
        if raw.is_file() {
            return raw.to_string_lossy().to_string();
        }
        if raw.is_relative() {
            let rel = root.join(&raw);
            if rel.is_file() {
                return rel.to_string_lossy().to_string();
            }
        }
        if looks_like_explicit_path(trimmed) {
            return trimmed.to_string();
        }
        let lower = trimmed.to_ascii_lowercase();
        if lower != "ffmpeg" && lower != "ffmpeg.exe" && binary_exists(trimmed) {
            return trimmed.to_string();
        }
    }

    if let Ok(exe) = std::env::current_exe() {
        if let Some(dir) = exe.parent() {
            let sidecar_bin = if cfg!(windows) {
                dir.join("bin").join("ffmpeg.exe")
            } else {
                dir.join("bin").join("ffmpeg")
            };
            if sidecar_bin.is_file() {
                return sidecar_bin.to_string_lossy().to_string();
            }
            let sidecar = if cfg!(windows) {
                dir.join("ffmpeg.exe")
            } else {
                dir.join("ffmpeg")
            };
            if sidecar.is_file() {
                return sidecar.to_string_lossy().to_string();
            }
        }
    }

    let root_bin = if cfg!(windows) {
        root.join("bin").join("ffmpeg.exe")
    } else {
        root.join("bin").join("ffmpeg")
    };
    if root_bin.is_file() {
        return root_bin.to_string_lossy().to_string();
    }

    if binary_exists("ffmpeg") {
        return "ffmpeg".into();
    }

    #[cfg(windows)]
    {
        if let Ok(local_app_data) = std::env::var("LOCALAPPDATA") {
            let link = PathBuf::from(&local_app_data)
                .join("Microsoft")
                .join("WinGet")
                .join("Links")
                .join("ffmpeg.exe");
            if link.is_file() {
                return link.to_string_lossy().to_string();
            }
            if let Some(winget_exe) = find_winget_package_exe(&local_app_data, "ffmpeg", "ffmpeg.exe") {
                return winget_exe.to_string_lossy().to_string();
            }
        }
        if let Ok(profile) = std::env::var("USERPROFILE") {
            let scoop = PathBuf::from(profile).join("scoop").join("shims").join("ffmpeg.exe");
            if scoop.is_file() {
                return scoop.to_string_lossy().to_string();
            }
        }
        let choco = PathBuf::from(r"C:\ProgramData\chocolatey\bin\ffmpeg.exe");
        if choco.is_file() {
            return choco.to_string_lossy().to_string();
        }
    }

    if trimmed.is_empty() {
        "ffmpeg".into()
    } else {
        trimmed.to_string()
    }
}

pub fn binary_exists(bin: &str) -> bool {
    let trimmed = bin.trim();
    if trimmed.is_empty() {
        return false;
    }
    let path = Path::new(trimmed);
    if path.is_file() {
        return true;
    }
    if let Ok(path_env) = std::env::var("PATH") {
        for dir in std::env::split_paths(&path_env) {
            let candidate = dir.join(trimmed);
            if candidate.is_file() {
                return true;
            }
            #[cfg(windows)]
            {
                if !trimmed.to_lowercase().ends_with(".exe") {
                    let with_exe = dir.join(format!("{trimmed}.exe"));
                    if with_exe.is_file() {
                        return true;
                    }
                }
            }
        }
    }
    false
}

fn now_unix_secs() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_secs() as i64)
        .unwrap_or(0)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;
    use tempfile::TempDir;

    #[test]
    fn format_selector_handles_quality_vlc_and_audio() {
        assert_eq!(
            format_selector("1080p", false, false),
            "bestvideo[height<=1080]+bestaudio/best[height<=1080]/best"
        );
        assert_eq!(
            format_selector("best", false, false),
            "bestvideo+bestaudio/best"
        );
        assert_eq!(
            format_selector("720p", false, true),
            "bestaudio[acodec!=none]/bestaudio/best"
        );
        assert!(format_selector("720p", true, false).contains("vcodec^=avc1"));
        assert!(format_selector("720p", true, false).contains("height<=720"));
    }

    #[test]
    fn build_mpv_args_includes_hwdec_ipc_wid_and_ytdlp_hook() {
        let args = build_player_args(
            PlayerBackend::Mpv,
            "https://www.youtube.com/watch?v=dQw4w9WgXcQ",
            "1080p",
            false,
            Some(123456),
            Some(r"\\.\pipe\playzi-mpv-test"),
            r"E:\playzi\.venv\Scripts\yt-dlp.exe",
            Some(Path::new(r"E:\playzi\data\private\cookies.txt")),
        );
        assert!(args.contains(&"--hwdec=auto-safe".to_string()));
        assert!(args.contains(&"--wid=123456".to_string()));
        assert!(args.contains(&r"--input-ipc-server=\\.\pipe\playzi-mpv-test".to_string()));
        assert!(args
            .iter()
            .any(|a| a.starts_with("--script-opts=ytdl_hook-ytdl_path=")));
        assert!(args.iter().any(|a| a.starts_with("--ytdl-format=")));
        assert!(args
            .iter()
            .any(|a| a.starts_with("--ytdl-raw-options-append=cookies=")));
        assert!(args
            .iter()
            .any(|a| a == "--ytdl-raw-options-append=extractor-args=youtube:player_client=web_safari"));
    }

    #[test]
    fn build_vlc_args_includes_caching_audio_only_slave_and_title() {
        let args = build_vlc_args(
            "https://rr1.googlevideo.com/videoplayback",
            true,
            Some("https://rr1.googlevideo.com/audioplayback"),
            Some("Demo Track"),
        );
        assert!(args.contains(&"--network-caching=2500".to_string()));
        assert!(args.contains(&"--no-video".to_string()));
        assert!(args.contains(&"--input-slave=https://rr1.googlevideo.com/audioplayback".to_string()));
        assert!(args.contains(&"--meta-title=Demo Track".to_string()));
        assert_eq!(
            args.last().map(String::as_str),
            Some("https://rr1.googlevideo.com/videoplayback")
        );
    }

    #[test]
    fn resolve_player_binary_honors_custom_file_dir_quotes_and_missing_explicit_path() {
        let tmp = TempDir::new().unwrap();
        let custom_dir = tmp.path().join("custom-mpv");
        std::fs::create_dir_all(&custom_dir).unwrap();
        let exe_name = if cfg!(windows) { "mpv.exe" } else { "mpv" };
        let custom_exe = custom_dir.join(exe_name);
        std::fs::write(&custom_exe, b"fake").unwrap();

        // Exact file path (even wrapped in quotes)
        let quoted = format!("\"{}\"", custom_exe.display());
        assert_eq!(
            resolve_player_binary(PlayerBackend::Mpv, &quoted, tmp.path()),
            custom_exe.to_string_lossy()
        );

        // Directory path containing mpv executable
        assert_eq!(
            resolve_player_binary(
                PlayerBackend::Mpv,
                &custom_dir.to_string_lossy(),
                tmp.path()
            ),
            custom_exe.to_string_lossy()
        );

        // Explicit non-existent path must NOT silently fall back to another system binary
        let missing = tmp.path().join("does-not-exist").join(exe_name);
        let resolved_missing = resolve_player_binary(
            PlayerBackend::Mpv,
            &missing.to_string_lossy(),
            tmp.path(),
        );
        assert_eq!(resolved_missing, missing.to_string_lossy());
        assert!(!binary_exists(&resolved_missing));
    }

    #[test]
    fn rewrite_m3u8_playlist_rewrites_segments_and_uri_attributes() {
        let sample = "#EXTM3U\n#EXT-X-VERSION:3\n#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID=\"a1\",URI=\"https://cdn.example.com/audio.m3u8\"\n#EXTINF:5.0,\nseg001.ts\nhttps://cdn.example.com/seg002.ts\n";
        let rewritten = rewrite_m3u8_playlist(
            sample,
            "https://manifest.googlevideo.com/api/manifest/hls_playlist/index.m3u8",
            "http://playzi-stream.localhost/",
        );
        assert!(rewritten.contains("URI=\"http://playzi-stream.localhost/?url=https%3A%2F%2Fcdn.example.com%2Faudio.m3u8\""));
        assert!(rewritten.contains("http://playzi-stream.localhost/?url=https%3A%2F%2Fmanifest.googlevideo.com%2Fapi%2Fmanifest%2Fhls_playlist%2Fseg001.ts"));
        assert!(rewritten.contains("http://playzi-stream.localhost/?url=https%3A%2F%2Fcdn.example.com%2Fseg002.ts"));
    }

    #[test]
    fn build_hls_master_playlist_combines_video_and_audio() {
        let master = build_hls_master_playlist(
            "https://manifest.googlevideo.com/api/manifest/hls_playlist/video.m3u8",
            "https://manifest.googlevideo.com/api/manifest/hls_playlist/audio.m3u8",
            "http://playzi-stream.localhost/",
        );
        assert!(master.starts_with("#EXTM3U\n"));
        assert!(master.contains("TYPE=AUDIO,GROUP-ID=\"aud\""));
        assert!(master.contains("URI=\"http://playzi-stream.localhost/?url=https%3A%2F%2Fmanifest.googlevideo.com%2Fapi%2Fmanifest%2Fhls_playlist%2Faudio.m3u8\""));
        assert!(master.contains("http://playzi-stream.localhost/?url=https%3A%2F%2Fmanifest.googlevideo.com%2Fapi%2Fmanifest%2Fhls_playlist%2Fvideo.m3u8"));
    }

    #[test]
    fn build_hls_master_playlist_with_meta_includes_vp9_codecs_and_resolution() {
        let master = build_hls_master_playlist_with_meta(
            "https://manifest.googlevideo.com/v4k.m3u8",
            "https://manifest.googlevideo.com/a.m3u8",
            "http://playzi-stream.localhost/",
            &HlsMasterMeta {
                vcodec: Some("vp09.00.51.08".into()),
                acodec: Some("none".into()),
                width: Some(3840),
                height: Some(2160),
                bandwidth: Some(28_034_000),
            },
        );
        assert!(master.contains("#EXT-X-VERSION:6"));
        assert!(master.contains(
            "#EXT-X-STREAM-INF:BANDWIDTH=28034000,RESOLUTION=3840x2160,CODECS=\"vp09.00.51.08,mp4a.40.2\",AUDIO=\"aud\""
        ));
    }

    #[test]
    fn validate_play_target_enforces_media_root_boundary() {
        let tmp = TempDir::new().unwrap();
        let media = tmp.path().join("media");
        let outside = tmp.path().join("outside");
        fs::create_dir_all(&media).unwrap();
        fs::create_dir_all(&outside).unwrap();

        let good_file = media.join("clip.mp4");
        let bad_file = outside.join("secret.mp4");
        fs::write(&good_file, b"ok").unwrap();
        fs::write(&bad_file, b"no").unwrap();

        assert!(validate_play_target(&good_file.to_string_lossy(), &media).is_ok());
        assert!(validate_play_target(&bad_file.to_string_lossy(), &media).is_err());
        assert!(validate_play_target("https://www.youtube.com/watch?v=abc12345678", &media).is_ok());
    }

    #[test]
    fn parse_ytdlp_info_selects_formats_tracks_and_expiry() {
        let raw = json!({
            "id": "dQw4w9WgXcQ",
            "title": "Sample Video",
            "channel": "Sample Channel",
            "duration": 212.0,
            "webpage_url": "https://www.youtube.com/watch?v=dQw4w9WgXcQ",
            "formats": [
                {
                    "format_id": "248",
                    "url": "https://rr1.googlevideo.com/videoplayback?expire=1999999999",
                    "ext": "webm",
                    "vcodec": "vp9",
                    "acodec": "none",
                    "width": 1920,
                    "height": 1080,
                    "tbr": 2500.0
                },
                {
                    "format_id": "313",
                    "url": "https://rr1.googlevideo.com/videoplayback?expire=1999999999",
                    "ext": "webm",
                    "vcodec": "vp9",
                    "acodec": "none",
                    "width": 3840,
                    "height": 2160,
                    "tbr": 12000.0
                },
                {
                    "format_id": "251-en",
                    "url": "https://rr1.googlevideo.com/videoplayback?expire=1999999500",
                    "ext": "webm",
                    "vcodec": "none",
                    "acodec": "opus",
                    "abr": 160.0,
                    "language": "en",
                    "format_note": "English"
                },
                {
                    "format_id": "251-es",
                    "url": "https://rr1.googlevideo.com/videoplayback?expire=1999999600",
                    "ext": "webm",
                    "vcodec": "none",
                    "acodec": "opus",
                    "abr": 128.0,
                    "language": "es",
                    "format_note": "Spanish"
                }
            ]
        });

        let info = parse_ytdlp_info_json(&raw, "https://www.youtube.com/watch?v=dQw4w9WgXcQ", "1080p", false);
        assert_eq!(info.video.as_ref().unwrap().format_id, "248");
        assert_eq!(info.audio.as_ref().unwrap().format_id, "251-en");
        assert_eq!(info.audio_tracks.len(), 2);
        assert_eq!(info.available_qualities, vec!["2160p", "1080p"]);
        assert_eq!(info.expires_at, Some(1999999500));
        assert_eq!(info.item["title"], "Sample Video");
    }

    #[test]
    fn parse_ytdlp_info_detects_and_selects_hls_above_1080p() {
        let raw = json!({
            "id": "hiRes123456",
            "title": "4K Sample",
            "channel": "Demo",
            "duration": 180.0,
            "webpage_url": "https://www.youtube.com/watch?v=hiRes123456",
            "formats": [
                {
                    "format_id": "234",
                    "url": "https://manifest.googlevideo.com/api/manifest/hls_playlist/audio.m3u8",
                    "ext": "mp4",
                    "vcodec": "none",
                    "acodec": "mp4a.40.2",
                    "abr": 128.0
                },
                {
                    "format_id": "96",
                    "url": "https://manifest.googlevideo.com/api/manifest/hls_playlist/mux1080.m3u8",
                    "ext": "mp4",
                    "vcodec": "avc1.640028",
                    "acodec": "mp4a.40.2",
                    "width": 1920,
                    "height": 1080,
                    "tbr": 3500.0
                },
                {
                    "format_id": "270",
                    "url": "https://manifest.googlevideo.com/api/manifest/hls_playlist/avc1080.m3u8",
                    "ext": "mp4",
                    "vcodec": "avc1.640028",
                    "acodec": "none",
                    "width": 1920,
                    "height": 1080,
                    "tbr": 4200.0
                },
                {
                    "format_id": "620",
                    "url": "https://manifest.googlevideo.com/api/manifest/hls_playlist/vp9_1440.m3u8",
                    "ext": "mp4",
                    "vcodec": "vp09.00.50.08",
                    "acodec": "none",
                    "width": 2560,
                    "height": 1440,
                    "tbr": 9000.0
                },
                {
                    "format_id": "625",
                    "url": "https://manifest.googlevideo.com/api/manifest/hls_playlist/vp9_2160.m3u8",
                    "ext": "mp4",
                    "vcodec": "vp09.00.51.08",
                    "acodec": "none",
                    "width": 3840,
                    "height": 2160,
                    "tbr": 18000.0
                },
                {
                    "format_id": "642",
                    "url": "https://manifest.googlevideo.com/api/manifest/hls_playlist/vp9_2160_hdr.m3u8",
                    "ext": "mp4",
                    "vcodec": "vp09.02.51.10.01.09.16.09.00",
                    "acodec": "none",
                    "width": 3840,
                    "height": 2160,
                    "tbr": 32000.0
                }
            ]
        });

        let best = parse_ytdlp_info_json(&raw, "https://www.youtube.com/watch?v=hiRes123456", "best", false);
        assert_eq!(best.available_qualities, vec!["2160p", "1440p", "1080p"]);
        // Prefers 8-bit SDR VP9 (625) over higher-bitrate 10-bit HDR VP9 (642)
        assert_eq!(best.video.as_ref().unwrap().format_id, "625");

        let q1440 = parse_ytdlp_info_json(&raw, "https://www.youtube.com/watch?v=hiRes123456", "1440p", false);
        assert_eq!(q1440.video.as_ref().unwrap().format_id, "620");

        let q1080 = parse_ytdlp_info_json(&raw, "https://www.youtube.com/watch?v=hiRes123456", "1080p", false);
        assert_eq!(q1080.video.as_ref().unwrap().format_id, "96");
    }

    #[test]
    fn build_mpv_ipc_commands_serialize_valid_json() {
        let pause = build_mpv_ipc_command(&PlayerControlCommand::Pause { paused: true });
        assert_eq!(pause["command"], json!(["set_property", "pause", true]));

        let seek = build_mpv_ipc_command(&PlayerControlCommand::Seek {
            seconds: 15.0,
            relative: true,
        });
        assert_eq!(seek["command"], json!(["seek", 15.0, "relative"]));
    }

    #[test]
    fn mpv_real_playback_and_ipc_control_smoke() {
        let tmp_dir = std::env::temp_dir().join(format!("playzi-player-smoke-{}", Uuid::new_v4()));
        let media_dir = tmp_dir.join("media");
        let data_dir = tmp_dir.join("data");
        std::fs::create_dir_all(&media_dir).unwrap();
        std::fs::create_dir_all(&data_dir).unwrap();

        let mpv_bin = resolve_player_binary(PlayerBackend::Mpv, "mpv", &tmp_dir);
        if !binary_exists(&mpv_bin) || !binary_exists("ffmpeg") {
            let _ = std::fs::remove_dir_all(&tmp_dir);
            return;
        }

        let clip = media_dir.join("smoke.mp4");
        let status = StdCommand::new("ffmpeg")
            .args([
                "-y",
                "-f", "lavfi", "-i", "testsrc2=size=640x360:rate=24",
                "-f", "lavfi", "-i", "sine=frequency=440",
                "-t", "3",
                "-c:v", "libx264", "-pix_fmt", "yuv420p",
                "-c:a", "aac",
            ])
            .arg(&clip)
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .status()
            .expect("ffmpeg should run");
        assert!(status.success(), "ffmpeg clip generation failed");

        let cfg_store = ConfigStore::load_from_root(&tmp_dir);
        let snap = cfg_store.snapshot();
        snap.ensure_dirs().unwrap();
        let state_store = StateStore::new(&snap.state_file);
        let player = PlayerManager::new(state_store, cfg_store);

        let caps = player.capabilities();
        assert!(caps.mpv_available, "expected mpv to be auto-detected");
        assert_eq!(caps.hwdec_mode, "auto-safe");

        let resp = player
            .play(PlayRequest {
                target: clip.to_string_lossy().to_string(),
                player: Some("mpv".into()),
                title: Some("Smoke Test".into()),
                thumbnail: None,
                channel: None,
                quality: None,
                audio_only: false,
                wid: None,
            })
            .expect("mpv launch should succeed");
        assert!(resp.ok);
        assert!(resp.ipc_endpoint.is_some());

        // Wait up to 3s for mpv to open its IPC pipe, then send real IPC commands
        let mut paused_state = None;
        for _ in 0..30 {
            std::thread::sleep(Duration::from_millis(100));
            if let Ok(st) = player.control(PlayerControlCommand::Pause { paused: true }) {
                paused_state = Some(st);
                break;
            }
        }
        let st = paused_state.expect("mpv IPC pause command should succeed");
        assert!(st.active);
        assert!(st.paused);

        let muted = player
            .control(PlayerControlCommand::SetMute { muted: true })
            .expect("mpv IPC mute command should succeed");
        assert!(muted.muted);

        let seeked = player
            .control(PlayerControlCommand::Seek {
                seconds: 1.0,
                relative: false,
            })
            .expect("mpv IPC seek command should succeed");
        assert!((seeked.position_secs - 1.0).abs() < 0.01);

        let stopped = player
            .control(PlayerControlCommand::Stop)
            .expect("mpv IPC stop command should succeed");
        assert!(!stopped.active);

        let _ = std::fs::remove_dir_all(&tmp_dir);
    }

    #[test]
    fn build_ytdlp_json_args_supports_cookie_fallback_for_single_streams() {
        let cache = PathBuf::from("data/ytdlp_cache");
        let cookies = PathBuf::from("data/private/cookies_cache.txt");
        let url = "https://www.youtube.com/watch?v=psRqvowrnkw";

        let unauth = build_ytdlp_json_args(&cache, None, None, url, false, None);
        assert!(unauth.contains(&"--no-playlist".to_string()));
        assert!(unauth.contains(&"youtube:player_client=web_safari,default".to_string()));
        assert!(!unauth.contains(&"--cookies".to_string()));
        assert_eq!(unauth.last().map(String::as_str), Some(url));

        let with_cookies = build_ytdlp_json_args(
            &cache,
            None,
            Some(cookies.as_path()),
            url,
            false,
            None,
        );
        assert!(with_cookies.contains(&"--no-playlist".to_string()));
        assert!(with_cookies.contains(&"--cookies".to_string()));
        assert!(with_cookies.contains(&cookies.to_string_lossy().to_string()));
        assert_eq!(with_cookies.last().map(String::as_str), Some(url));
    }

    #[test]
    fn parse_loudness_db_extracts_loudness_and_perceptual_fallback() {
        let html = r#"{"audioConfig":{"loudnessDb":8.7199993,"perceptualLoudnessDb":-5.28}}"#;
        let ldb = parse_loudness_db_from_html(html).expect("should parse loudnessDb");
        assert!((ldb - 8.7199993).abs() < 1e-5);

        let neg_html = r#"{"audioConfig":{"loudnessDb": -2.5}}"#;
        let neg = parse_loudness_db_from_html(neg_html).expect("should parse negative loudnessDb");
        assert!((neg + 2.5).abs() < 1e-5);

        let perceptual_only = r#"{"audioConfig":{"perceptualLoudnessDb":-9.5}}"#;
        let fallback = parse_loudness_db_from_html(perceptual_only).expect("should fallback");
        assert!((fallback - 4.5).abs() < 1e-5);

        assert!(parse_loudness_db_from_html("<html>no audio config</html>").is_none());
    }

    #[test]
    fn select_best_audio_prefers_non_drc_tracks() {
        let raw = json!({
            "id": "abc12345678",
            "title": "Test",
            "formats": [
                {
                    "format_id": "251-drc",
                    "url": "https://example.com/251-drc",
                    "ext": "webm",
                    "vcodec": "none",
                    "acodec": "opus",
                    "abr": 160.0
                },
                {
                    "format_id": "251",
                    "url": "https://example.com/251",
                    "ext": "webm",
                    "vcodec": "none",
                    "acodec": "opus",
                    "abr": 130.0
                }
            ]
        });
        let info = parse_ytdlp_info_json(&raw, "https://youtu.be/abc12345678", "best", true);
        let audio = info.audio.expect("should pick audio");
        assert_eq!(audio.format_id, "251");
    }

    #[test]
    fn extract_url_expire_parses_query_and_hls_path_segments() {
        assert_eq!(
            extract_url_expire("https://rr1.googlevideo.com/videoplayback?expire=1795745495&itag=140"),
            Some(1795745495)
        );
        assert_eq!(
            extract_url_expire("https://manifest.googlevideo.com/api/manifest/hls_playlist/expire/1795745495/ei/abc/itag/96/playlist/index.m3u8"),
            Some(1795745495)
        );
        assert_eq!(
            extract_url_expire("https://manifest.googlevideo.com/api/manifest/hls_playlist/itag/96/playlist/index.m3u8"),
            None
        );
    }

    #[test]
    fn rewrite_m3u8_playlist_drops_youtube_muxed_audio_only_tail_segment() {
        let body = concat!(
            "#EXTM3U\n",
            "#EXT-X-VERSION:3\n",
            "#EXT-X-PLAYLIST-TYPE:VOD\n",
            "#EXT-X-TARGETDURATION:7\n",
            "#EXTINF:6.133333,\n",
            "https://rr2.googlevideo.com/videoplayback/itag/96/sgoap/dur%3D254.931%3Bitag%3D140/sgovp/dur%3D254.866%3Bitag%3D137/begin/248733/len/6133/file/seg.ts\n",
            "#EXTINF:0.065,\n",
            "https://rr2.googlevideo.com/videoplayback/itag/96/sgoap/dur%3D254.931%3Bitag%3D140/sgovp/dur%3D254.866%3Bitag%3D137/begin/254866/len/65/file/seg.ts\n",
            "#EXT-X-ENDLIST\n"
        );
        let rewritten = rewrite_m3u8_playlist(
            body,
            "https://manifest.googlevideo.com/api/manifest/hls_playlist/itag/96/playlist/index.m3u8",
            "http://playzi-stream.localhost/",
        );
        assert!(rewritten.contains("begin%2F248733"));
        assert!(!rewritten.contains("begin%2F254866"));
        assert!(!rewritten.contains("#EXTINF:0.065,"));
        assert!(rewritten.contains("#EXT-X-ENDLIST"));
    }

    #[test]
    fn parse_innertube_player_json_projects_qualities_and_builds_dash_mpd() {
        let payload = json!({
            "playabilityStatus": { "status": "OK" },
            "videoDetails": {
                "videoId": "LXb3EKWsInQ",
                "title": "Costa Rica 4K",
                "author": "Jacob + Katie Schwarz",
                "lengthSeconds": "314",
                "isLive": false,
                "thumbnail": {
                    "thumbnails": [
                        { "url": "https://i.ytimg.com/vi/LXb3EKWsInQ/hqdefault.jpg" }
                    ]
                }
            },
            "playerConfig": {
                "audioConfig": { "loudnessDb": -1.25 }
            },
            "streamingData": {
                "adaptiveFormats": [
                    {
                        "itag": 313,
                        "url": "https://rr1.googlevideo.com/videoplayback?expire=1899999999&itag=313&c=IOS",
                        "mimeType": "video/webm; codecs=\"vp09.00.50.08\"",
                        "bitrate": 13500000,
                        "width": 3840,
                        "height": 2160,
                        "fps": 30,
                        "initRange": { "start": "0", "end": "220" },
                        "indexRange": { "start": "221", "end": "893" }
                    },
                    {
                        "itag": 401,
                        "url": "https://rr1.googlevideo.com/videoplayback?expire=1899999999&itag=401&c=IOS",
                        "mimeType": "video/mp4; codecs=\"av01.0.12M.08\"",
                        "bitrate": 9024958,
                        "width": 3840,
                        "height": 2160,
                        "fps": 30,
                        "initRange": { "start": "0", "end": "700" },
                        "indexRange": { "start": "701", "end": "1188" }
                    },
                    {
                        "itag": 137,
                        "url": "https://rr1.googlevideo.com/videoplayback?expire=1899999999&itag=137&c=IOS",
                        "mimeType": "video/mp4; codecs=\"avc1.640028\"",
                        "bitrate": 4500000,
                        "width": 1920,
                        "height": 1080,
                        "fps": 30,
                        "initRange": { "start": "0", "end": "740" },
                        "indexRange": { "start": "741", "end": "1480" }
                    },
                    {
                        "itag": 136,
                        "url": "https://rr1.googlevideo.com/videoplayback?expire=1899999999&itag=136&c=IOS",
                        "mimeType": "video/mp4; codecs=\"avc1.4d401f\"",
                        "bitrate": 2200000,
                        "width": 1280,
                        "height": 720,
                        "fps": 30,
                        "initRange": { "start": "0", "end": "738" },
                        "indexRange": { "start": "739", "end": "1420" }
                    },
                    {
                        "itag": 251,
                        "url": "https://rr1.googlevideo.com/videoplayback?expire=1899999999&itag=251&c=IOS",
                        "mimeType": "audio/webm; codecs=\"opus\"",
                        "bitrate": 160000,
                        "audioSampleRate": "48000",
                        "audioChannels": 2,
                        "initRange": { "start": "0", "end": "258" },
                        "indexRange": { "start": "259", "end": "629" }
                    },
                    {
                        "itag": 140,
                        "url": "https://rr1.googlevideo.com/videoplayback?expire=1899999999&itag=140&c=IOS",
                        "mimeType": "audio/mp4; codecs=\"mp4a.40.2\"",
                        "bitrate": 129500,
                        "audioSampleRate": "44100",
                        "audioChannels": 2,
                        "initRange": { "start": "0", "end": "631" },
                        "indexRange": { "start": "632", "end": "1090" }
                    }
                ]
            }
        });

        let raw = parse_innertube_player_json(
            &payload,
            "LXb3EKWsInQ",
            "https://www.youtube.com/watch?v=LXb3EKWsInQ",
        )
        .expect("should parse valid InnerTube IOS payload");
        assert_eq!(raw.loudness_db, Some(-1.25));
        assert_eq!(raw.expires_at, Some(1899999999));

        // InnerTube IOS omits loudnessDb and sends perceptualLoudnessDb (absolute LUFS).
        let mut ios_perceptual_payload = payload.clone();
        ios_perceptual_payload["playerConfig"]["audioConfig"] = json!({
            "perceptualLoudnessDb": -8.29
        });
        let raw_ios = parse_innertube_player_json(
            &ios_perceptual_payload,
            "LXb3EKWsInQ",
            "https://www.youtube.com/watch?v=LXb3EKWsInQ",
        )
        .expect("should parse InnerTube IOS perceptualLoudnessDb");
        assert!(
            (raw_ios.loudness_db.expect("should derive loudnessDb") - 5.71).abs() < 1e-6
        );

        // When both are present, perceptualLoudnessDb + 14.0 takes precedence over client-shifted loudnessDb.
        let mut shifted_payload = payload.clone();
        shifted_payload["playerConfig"]["audioConfig"] = json!({
            "loudnessDb": -1.29,
            "perceptualLoudnessDb": -8.29
        });
        let raw_shifted = parse_innertube_player_json(
            &shifted_payload,
            "LXb3EKWsInQ",
            "https://www.youtube.com/watch?v=LXb3EKWsInQ",
        )
        .expect("should prefer perceptualLoudnessDb");
        assert!(
            (raw_shifted.loudness_db.expect("should derive loudnessDb") - 5.71).abs() < 1e-6
        );

        // Same CachedRawVideo projects ISOBMFF MP4/M4A qualities (never WebM) without re-fetching.
        let best = raw.project("best", false);
        assert_eq!(best.available_qualities, vec!["2160p", "1080p", "720p"]);
        assert_eq!(best.video.as_ref().map(|v| v.format_id.as_str()), Some("401"));
        assert_eq!(best.audio.as_ref().map(|a| a.format_id.as_str()), Some("140"));

        let q1080 = raw.project("1080p", false);
        assert_eq!(q1080.video.as_ref().map(|v| v.format_id.as_str()), Some("137"));
        assert_eq!(q1080.audio.as_ref().map(|a| a.format_id.as_str()), Some("140"));

        let q720 = raw.project("720p", false);
        assert_eq!(q720.video.as_ref().and_then(|v| v.height), Some(720));

        let audio = raw.project("audio", true);
        assert!(audio.video.is_none());
        assert_eq!(audio.audio.as_ref().map(|a| a.format_id.as_str()), Some("140"));

        let mpd = build_dash_mpd_manifest(
            q1080.duration,
            q1080.video.as_ref().unwrap(),
            q1080.audio.as_ref().unwrap(),
            "http://playzi-stream.localhost/",
        )
        .expect("should build valid DASH MPD");
        assert!(mpd.contains("mediaPresentationDuration=\"PT314.000S\""));
        assert!(mpd.contains("mimeType=\"video/mp4\""));
        assert!(mpd.contains("mimeType=\"audio/mp4\""));
        assert!(mpd.contains("codecs=\"avc1.640028\""));
        assert!(mpd.contains("codecs=\"mp4a.40.2\""));
        assert!(mpd.contains("indexRange=\"741-1480\""));
        assert!(mpd.contains("<Initialization range=\"0-740\" />"));
        assert!(mpd.contains("http://playzi-stream.localhost/?url="));

        let audio_mpd = build_dash_audio_mpd_manifest(
            audio.duration,
            audio.audio.as_ref().unwrap(),
            "http://playzi-stream.localhost/",
        )
        .expect("should build valid audio-only DASH MPD");
        assert!(audio_mpd.contains("mediaPresentationDuration=\"PT314.000S\""));
        assert!(!audio_mpd.contains("contentType=\"video\""));
        assert!(audio_mpd.contains("contentType=\"audio\""));
        assert!(audio_mpd.contains("mimeType=\"audio/mp4\""));
        assert!(audio_mpd.contains("codecs=\"mp4a.40.2\""));
        assert!(audio_mpd.contains("indexRange=\"632-1090\""));
        assert!(audio_mpd.contains("<Initialization range=\"0-631\" />"));
    }

    #[test]
    fn parse_innertube_player_json_rejects_live_and_unplayable_for_ytdlp_fallback() {
        let live = json!({
            "playabilityStatus": { "status": "OK" },
            "videoDetails": { "videoId": "live1234567", "isLive": true },
            "streamingData": { "adaptiveFormats": [] }
        });
        assert!(parse_innertube_player_json(&live, "live1234567", "https://www.youtube.com/watch?v=live1234567").is_err());

        let blocked = json!({
            "playabilityStatus": {
                "status": "LOGIN_REQUIRED",
                "reason": "Inicia sesión para confirmar que no eres un bot"
            }
        });
        let blocked_err = parse_innertube_player_json(
            &blocked,
            "blk12345678",
            "https://www.youtube.com/watch?v=blk12345678",
        )
        .err()
        .expect("LOGIN_REQUIRED must fail");
        assert!(blocked_err.to_string().contains("LOGIN_REQUIRED"));
        assert!(is_bot_check_error(&blocked_err.to_string()));
    }

    #[test]
    fn bot_check_error_classifier_distinguishes_ip_bot_check_from_other_errors() {
        assert!(is_bot_check_error(
            "ERROR: [youtube] oa-D2KlvjbU: Sign in to confirm you're not a bot."
        ));
        assert!(is_bot_check_error(
            "ERROR: [youtube] oa-D2KlvjbU: Sign in to confirm you’re not a bot."
        ));
        assert!(is_bot_check_error(
            "InnerTube playabilityStatus=LOGIN_REQUIRED: Inicia sesión para confirmar que no eres un bot"
        ));
        assert!(!is_bot_check_error(
            "InnerTube playabilityStatus=LOGIN_REQUIRED: Sign in to confirm your age"
        ));
        assert!(!is_bot_check_error("InnerTube playabilityStatus=LOGIN_REQUIRED"));
        assert!(!is_bot_check_error("network timeout"));
    }

    #[test]
    fn bot_check_cooldown_activates_on_mark() {
        let tmp = std::env::temp_dir().join(format!("playzi-botcheck-{}", Uuid::new_v4()));
        std::fs::create_dir_all(&tmp).unwrap();
        let state = StateStore::new(tmp.join("state.json"));
        let cfg = ConfigStore::load_from_root(&tmp);
        let mgr = PlayerManager::new(state, cfg);
        assert!(!mgr.is_bot_check_active());
        mgr.mark_bot_check_active();
        assert!(mgr.is_bot_check_active());
        let _ = std::fs::remove_dir_all(&tmp);
    }

    #[test]
    fn compute_ios_tail_probe_range_targets_tail_past_cutoff() {
        assert_eq!(
            compute_ios_tail_probe_range(Some(3_507_604)),
            "bytes=3506580-3507603"
        );
        assert_eq!(compute_ios_tail_probe_range(Some(1024)), "bytes=0-1023");
        assert_eq!(compute_ios_tail_probe_range(None), "bytes=1500000-1501023");
    }

    #[test]
    fn dash_mpd_for_video_emits_stable_yt_stream_proxy_urls() {
        let video = StreamFormat {
            format_id: "137".into(),
            url: "https://rr1.googlevideo.com/videoplayback?itag=137&c=IOS".into(),
            ext: "mp4".into(),
            vcodec: "avc1.640028".into(),
            acodec: "none".into(),
            width: Some(1920),
            height: Some(1080),
            fps: Some(30.0),
            tbr: Some(2500.0),
            abr: None,
            language: None,
            language_name: None,
            mime_type: Some("video/mp4".into()),
            init_range: Some("0-740".into()),
            index_range: Some("741-1480".into()),
            asr: None,
            audio_channels: None,
            content_length: Some(50_000_000),
            http_headers: HashMap::new(),
        };
        let audio = StreamFormat {
            format_id: "140".into(),
            url: "https://rr1.googlevideo.com/videoplayback?itag=140&c=IOS".into(),
            ext: "m4a".into(),
            vcodec: "none".into(),
            acodec: "mp4a.40.2".into(),
            width: None,
            height: None,
            fps: None,
            tbr: Some(130.0),
            abr: Some(128.0),
            language: None,
            language_name: None,
            mime_type: Some("audio/mp4".into()),
            init_range: Some("0-631".into()),
            index_range: Some("632-1090".into()),
            asr: Some(44100),
            audio_channels: Some(2),
            content_length: Some(4_557_665),
            http_headers: HashMap::new(),
        };

        let mpd = build_dash_mpd_manifest_for_video(
            240.0,
            &video,
            &audio,
            "http://playzi-stream.localhost/",
            Some("kJQP7kiw5Fk"),
        )
        .expect("should build video+audio MPD with stable URLs");
        assert!(mpd.contains("http://playzi-stream.localhost/yt-stream?v=kJQP7kiw5Fk&amp;itag=137"));
        assert!(mpd.contains("http://playzi-stream.localhost/yt-stream?v=kJQP7kiw5Fk&amp;itag=140"));

        let audio_mpd = build_dash_audio_mpd_manifest_for_video(
            240.0,
            &audio,
            "http://playzi-stream.localhost/",
            Some("kJQP7kiw5Fk"),
        )
        .expect("should build audio-only MPD with stable URL");
        assert!(
            audio_mpd.contains("http://playzi-stream.localhost/yt-stream?v=kJQP7kiw5Fk&amp;itag=140")
        );
    }

    #[test]
    fn stream_registry_upgrades_matching_content_length_and_guards_mismatch() {
        let tmp = std::env::temp_dir().join(format!("playzi_reg_test_{}", Uuid::new_v4()));
        std::fs::create_dir_all(&tmp).unwrap();
        let cfg = ConfigStore::load_from_root(&tmp);
        let st = StateStore::new(cfg.snapshot().state_file.clone());
        let mgr = PlayerManager::new(st, cfg);

        let ios_fmt = StreamFormat {
            format_id: "140".into(),
            url: "https://rr1.googlevideo.com/videoplayback?itag=140&c=IOS".into(),
            ext: "m4a".into(),
            vcodec: "none".into(),
            acodec: "mp4a.40.2".into(),
            width: None,
            height: None,
            fps: None,
            tbr: Some(130.0),
            abr: Some(128.0),
            language: None,
            language_name: None,
            mime_type: Some("audio/mp4".into()),
            init_range: Some("0-631".into()),
            index_range: Some("632-1090".into()),
            asr: Some(44100),
            audio_channels: Some(2),
            content_length: Some(4_557_665),
            http_headers: HashMap::new(),
        };
        mgr.register_stream_urls("kJQP7kiw5Fk", &[ios_fmt.clone()], false);
        let e1 = mgr.resolve_yt_stream_entry("kJQP7kiw5Fk", "140").unwrap();
        assert!(!e1.upgraded);
        assert!(e1.url.contains("c=IOS"));

        // Mismatched content_length must be ignored to protect DASH sidx byte offsets.
        let bad_tv = StreamFormat {
            url: "https://rr1.googlevideo.com/videoplayback?itag=140&c=TVHTML5&bad=1".into(),
            content_length: Some(9_999_999),
            ..ios_fmt.clone()
        };
        mgr.register_stream_urls("kJQP7kiw5Fk", &[bad_tv], true);
        let e2 = mgr.resolve_yt_stream_entry("kJQP7kiw5Fk", "140").unwrap();
        assert!(e2.url.contains("c=IOS"));

        // Identical content_length atomically upgrades to TVHTML5.
        let good_tv = StreamFormat {
            url: "https://rr1.googlevideo.com/videoplayback?itag=140&c=TVHTML5".into(),
            content_length: Some(4_557_665),
            ..ios_fmt.clone()
        };
        mgr.register_stream_urls("kJQP7kiw5Fk", &[good_tv], true);
        let e3 = mgr.resolve_yt_stream_entry("kJQP7kiw5Fk", "140").unwrap();
        assert!(e3.upgraded);
        assert!(e3.url.contains("c=TVHTML5"));

        // Subsequent unverified IOS registration must NOT downgrade a fresh upgraded entry.
        mgr.register_stream_urls("kJQP7kiw5Fk", &[ios_fmt], false);
        let e4 = mgr.resolve_yt_stream_entry("kJQP7kiw5Fk", "140").unwrap();
        assert!(e4.upgraded);
        assert!(e4.url.contains("c=TVHTML5"));

        let _ = std::fs::remove_dir_all(&tmp);
    }

    #[test]
    fn verified_ios_stream_still_allows_403_upgrade_and_respects_url_expire() {
        let tmp = std::env::temp_dir().join(format!("playzi_ver_test_{}", Uuid::new_v4()));
        std::fs::create_dir_all(&tmp).unwrap();
        let cfg = ConfigStore::load_from_root(&tmp);
        let st = StateStore::new(cfg.snapshot().state_file.clone());
        let mgr = PlayerManager::new(st, cfg);

        let future_exp = now_unix_secs() + 3600;
        let ios_fmt = StreamFormat {
            format_id: "137".into(),
            url: format!(
                "https://rr1.googlevideo.com/videoplayback?itag=137&c=IOS&expire={future_exp}"
            ),
            ext: "mp4".into(),
            vcodec: "avc1.640028".into(),
            acodec: "none".into(),
            width: Some(1920),
            height: Some(1080),
            fps: Some(30.0),
            tbr: Some(2500.0),
            abr: None,
            language: None,
            language_name: None,
            mime_type: Some("video/mp4".into()),
            init_range: Some("0-740".into()),
            index_range: Some("741-1480".into()),
            asr: None,
            audio_channels: None,
            content_length: Some(50_000_000),
            http_headers: HashMap::new(),
        };
        mgr.register_stream_urls("abcDEF12345", &[ios_fmt], false);
        mgr.mark_stream_urls_verified("abcDEF12345");
        let entry = mgr.resolve_yt_stream_entry("abcDEF12345", "137").unwrap();
        assert!(entry.verified);
        assert!(!entry.upgraded);
        assert!(entry.can_refresh_on_403());
        assert_eq!(entry.expires_at, Some(future_exp));

        let expired_fmt = StreamFormat {
            format_id: "140".into(),
            url: format!(
                "https://rr1.googlevideo.com/videoplayback?itag=140&c=IOS&expire={}",
                now_unix_secs() + 10
            ),
            ext: "m4a".into(),
            vcodec: "none".into(),
            acodec: "mp4a.40.2".into(),
            width: None,
            height: None,
            fps: None,
            tbr: Some(128.0),
            abr: Some(128.0),
            language: None,
            language_name: None,
            mime_type: Some("audio/mp4".into()),
            init_range: Some("0-631".into()),
            index_range: Some("632-1090".into()),
            asr: Some(44100),
            audio_channels: Some(2),
            content_length: Some(4_000_000),
            http_headers: HashMap::new(),
        };
        mgr.register_stream_urls("abcDEF12345", &[expired_fmt], false);
        assert!(mgr.resolve_yt_stream_entry("abcDEF12345", "140").is_none());

        let _ = std::fs::remove_dir_all(&tmp);
    }

    #[test]
    fn register_stream_urls_upgrades_multi_audio_base_itag_by_content_length() {
        let tmp = std::env::temp_dir().join(format!("playzi-multi-audio-{}", Uuid::new_v4()));
        let cfg = ConfigStore::load_from_root(&tmp);
        let state = StateStore::new(tmp.join("state.json"));
        let mgr = PlayerManager::new(state, cfg);
        let future_exp = now_unix_secs() + 3600;

        let ios_140 = StreamFormat {
            format_id: "140".into(),
            url: format!("https://rr1.googlevideo.com/videoplayback?itag=140&c=IOS&expire={future_exp}"),
            ext: "m4a".into(),
            vcodec: "none".into(),
            acodec: "mp4a.40.2".into(),
            width: None,
            height: None,
            fps: None,
            tbr: Some(128.0),
            abr: Some(128.0),
            language: Some("en".into()),
            language_name: Some("English original".into()),
            mime_type: Some("audio/mp4".into()),
            init_range: Some("0-631".into()),
            index_range: Some("632-1090".into()),
            asr: Some(44100),
            audio_channels: Some(2),
            content_length: Some(11_822_424),
            http_headers: HashMap::new(),
        };
        mgr.register_stream_urls("Ru3wrd08m6E", &[ios_140], false);

        let ytdlp_formats = vec![
            StreamFormat {
                format_id: "140-0".into(),
                url: format!("https://rr2.googlevideo.com/videoplayback?itag=140&c=TVHTML5&lang=en&expire={future_exp}"),
                ext: "m4a".into(),
                vcodec: "none".into(),
                acodec: "mp4a.40.2".into(),
                width: None,
                height: None,
                fps: None,
                tbr: Some(128.0),
                abr: Some(128.0),
                language: Some("en".into()),
                language_name: Some("medium, English original (default)".into()),
                mime_type: Some("audio/mp4".into()),
                init_range: Some("0-631".into()),
                index_range: Some("632-1090".into()),
                asr: Some(44100),
                audio_channels: Some(2),
                content_length: Some(11_822_424),
                http_headers: HashMap::new(),
            },
            StreamFormat {
                format_id: "140-3".into(),
                url: format!("https://rr2.googlevideo.com/videoplayback?itag=140&c=TVHTML5&lang=es&expire={future_exp}"),
                ext: "m4a".into(),
                vcodec: "none".into(),
                acodec: "mp4a.40.2".into(),
                width: None,
                height: None,
                fps: None,
                tbr: Some(128.0),
                abr: Some(128.0),
                language: Some("es".into()),
                language_name: Some("medium, Spanish".into()),
                mime_type: Some("audio/mp4".into()),
                init_range: Some("0-631".into()),
                index_range: Some("632-1090".into()),
                asr: Some(44100),
                audio_channels: Some(2),
                content_length: Some(11_900_000),
                http_headers: HashMap::new(),
            },
        ];
        mgr.register_stream_urls("Ru3wrd08m6E", &ytdlp_formats, true);

        let upgraded = mgr.resolve_yt_stream_entry("Ru3wrd08m6E", "140").unwrap();
        assert!(upgraded.upgraded);
        assert!(upgraded.url.contains("c=TVHTML5&lang=en"));

        let _ = std::fs::remove_dir_all(&tmp);
    }

    #[test]
    fn select_best_audio_prefers_original_over_dubbed_and_respects_audio_lang() {
        let mk_audio = |id: &str, lang: &str, note: &str| StreamFormat {
            format_id: id.into(),
            url: format!("https://rr1.googlevideo.com/videoplayback?id={id}"),
            ext: "m4a".into(),
            vcodec: "none".into(),
            acodec: "mp4a.40.2".into(),
            width: None,
            height: None,
            fps: None,
            tbr: Some(128.0),
            abr: Some(128.0),
            language: Some(lang.into()),
            language_name: Some(note.into()),
            mime_type: Some("audio/mp4".into()),
            init_range: Some("0-631".into()),
            index_range: Some("632-1090".into()),
            asr: Some(44100),
            audio_channels: Some(2),
            content_length: Some(4_000_000),
            http_headers: HashMap::new(),
        };
        let formats = vec![
            mk_audio("140-0", "en", "medium, English original (default)"),
            mk_audio("140-1", "fr", "medium, French"),
            mk_audio("140-3", "es", "medium, Spanish"),
        ];

        let default_pick = select_best_audio_for_lang(&formats, None).unwrap();
        assert_eq!(default_pick.format_id, "140-0");

        let es_pick = select_best_audio_for_lang(&formats, Some("es")).unwrap();
        assert_eq!(es_pick.format_id, "140-3");

        let tracks = extract_audio_tracks(&formats);
        assert_eq!(tracks[0].lang, "en");
        assert!(tracks[0].is_default);
    }

    #[test]
    fn register_len_mismatch_disables_403_refresh_loop_and_skips_storyboards() {
        let tmp = std::env::temp_dir().join(format!("playzi_mismatch_test_{}", Uuid::new_v4()));
        std::fs::create_dir_all(&tmp).unwrap();
        let cfg = ConfigStore::load_from_root(&tmp);
        let st = StateStore::new(cfg.snapshot().state_file.clone());
        let mgr = PlayerManager::new(st, cfg);

        let sb = StreamFormat {
            format_id: "sb0".into(),
            url: "https://i.ytimg.com/sb/abc/storyboard.jpg".into(),
            ext: "mhtml".into(),
            vcodec: "none".into(),
            acodec: "none".into(),
            width: None,
            height: None,
            fps: None,
            tbr: None,
            abr: None,
            language: None,
            language_name: None,
            mime_type: None,
            init_range: None,
            index_range: None,
            asr: None,
            audio_channels: None,
            content_length: None,
            http_headers: HashMap::new(),
        };
        let ios_v = StreamFormat {
            format_id: "401".into(),
            url: "https://rr1.googlevideo.com/videoplayback?itag=401&c=IOS".into(),
            ext: "mp4".into(),
            vcodec: "av01.0.12M.08".into(),
            acodec: "none".into(),
            width: Some(3840),
            height: Some(2160),
            fps: Some(60.0),
            tbr: Some(15000.0),
            abr: None,
            language: None,
            language_name: None,
            mime_type: Some("video/mp4".into()),
            init_range: Some("0-740".into()),
            index_range: Some("741-1480".into()),
            asr: None,
            audio_channels: None,
            content_length: Some(483_090_342),
            http_headers: HashMap::new(),
        };
        mgr.register_stream_urls("ZRtdQ81jPUQ", &[sb, ios_v.clone()], false);
        assert!(mgr.resolve_yt_stream_entry("ZRtdQ81jPUQ", "sb0").is_none());

        let ytdlp_v = StreamFormat {
            url: "https://rr1.googlevideo.com/videoplayback?itag=401&c=TVHTML5".into(),
            content_length: Some(482_941_611),
            ..ios_v
        };
        mgr.register_stream_urls("ZRtdQ81jPUQ", &[ytdlp_v], true);
        let entry = mgr.resolve_yt_stream_entry("ZRtdQ81jPUQ", "401").unwrap();
        assert!(entry.len_mismatch);
        assert!(!entry.can_refresh_on_403());

        let _ = std::fs::remove_dir_all(&tmp);
    }

    #[test]
    fn register_stream_urls_aliases_cbr_140_multi_lang_by_language_not_first_same_len() {
        let tmp = std::env::temp_dir().join(format!("playzi_lang140_test_{}", Uuid::new_v4()));
        std::fs::create_dir_all(&tmp).unwrap();
        let cfg = ConfigStore::load_from_root(&tmp);
        let st = StateStore::new(cfg.snapshot().state_file.clone());
        let mgr = PlayerManager::new(st, cfg);

        let mk = |id: &str, url: &str, lang: Option<&str>| StreamFormat {
            format_id: id.into(),
            url: url.into(),
            ext: "m4a".into(),
            vcodec: "none".into(),
            acodec: "mp4a.40.2".into(),
            width: None,
            height: None,
            fps: None,
            tbr: Some(128.0),
            abr: Some(128.0),
            language: lang.map(str::to_string),
            language_name: None,
            mime_type: Some("audio/mp4".into()),
            init_range: Some("0-631".into()),
            index_range: Some("632-1090".into()),
            asr: Some(44100),
            audio_channels: Some(2),
            content_length: Some(4_000_000),
            http_headers: HashMap::new(),
        };

        let ios_formats = vec![
            mk("140-en-US", "https://rr1.googlevideo.com/ios?l=en", Some("en-US")),
            mk("140-pt-BR", "https://rr1.googlevideo.com/ios?l=pt", Some("pt-BR")),
            mk("140-ar", "https://rr1.googlevideo.com/ios?l=ar", Some("ar")),
        ];
        mgr.register_stream_urls("JOvZDAp-2UQ", &ios_formats, false);

        let ytdlp_formats = vec![
            mk("140-0", "https://rr1.googlevideo.com/tv?i=0&l=en", Some("en-US")),
            mk("140-1", "https://rr1.googlevideo.com/tv?i=1&l=pt", Some("pt-BR")),
            mk("140-2", "https://rr1.googlevideo.com/tv?i=2&l=ar", Some("ar")),
        ];
        mgr.register_stream_urls("JOvZDAp-2UQ", &ytdlp_formats, true);

        let en = mgr.resolve_yt_stream_entry("JOvZDAp-2UQ", "140-en-US").unwrap();
        let pt = mgr.resolve_yt_stream_entry("JOvZDAp-2UQ", "140-pt-BR").unwrap();
        let ar = mgr.resolve_yt_stream_entry("JOvZDAp-2UQ", "140-ar").unwrap();
        assert!(en.url.contains("i=0&l=en"));
        assert!(pt.url.contains("i=1&l=pt"));
        assert!(ar.url.contains("i=2&l=ar"));

        let _ = std::fs::remove_dir_all(&tmp);
    }

    #[test]
    fn parse_loudness_db_from_html_prefers_perceptual_over_shifted_loudness() {
        let shifted = r#"{"audioConfig":{"loudnessDb":-1.29,"perceptualLoudnessDb":-8.29}}"#;
        let ldb = parse_loudness_db_from_html(shifted).expect("should parse shifted HTML");
        assert!((ldb - 5.71).abs() < 1e-5);
    }

    #[test]
    fn register_stream_urls_preserves_http_user_agent() {
        let tmp = std::env::temp_dir().join(format!("playzi_ua_test_{}", Uuid::new_v4()));
        std::fs::create_dir_all(&tmp).unwrap();
        let cfg = ConfigStore::load_from_root(&tmp);
        let st = StateStore::new(cfg.snapshot().state_file.clone());
        let mgr = PlayerManager::new(st, cfg);

        let mut headers = HashMap::new();
        headers.insert("user-agent".into(), "Mozilla/5.0 Safari/605.1.15".into());
        let fmt = StreamFormat {
            format_id: "137".into(),
            url: "https://rr1.googlevideo.com/videoplayback?itag=137&c=WEB_SAFARI".into(),
            ext: "mp4".into(),
            vcodec: "avc1.640028".into(),
            acodec: "none".into(),
            width: Some(1920),
            height: Some(1080),
            fps: Some(30.0),
            tbr: Some(4000.0),
            abr: None,
            language: None,
            language_name: None,
            mime_type: Some("video/mp4".into()),
            init_range: Some("0-740".into()),
            index_range: Some("741-1480".into()),
            asr: None,
            audio_channels: None,
            content_length: Some(10_000_000),
            http_headers: headers,
        };
        mgr.register_stream_urls("mWxP-sQmNMU", &[fmt], true);
        let entry = mgr.resolve_yt_stream_entry("mWxP-sQmNMU", "137").unwrap();
        assert_eq!(
            entry.user_agent.as_deref(),
            Some("Mozilla/5.0 Safari/605.1.15")
        );

        let _ = std::fs::remove_dir_all(&tmp);
    }

    #[tokio::test]
    async fn raw_cache_hit_rehydrates_evicted_stream_urls_without_downgrading() {
        let tmp = std::env::temp_dir().join(format!("playzi_rehydrate_test_{}", Uuid::new_v4()));
        std::fs::create_dir_all(&tmp).unwrap();
        let cfg = ConfigStore::load_from_root(&tmp);
        let st = StateStore::new(cfg.snapshot().state_file.clone());
        let mgr = PlayerManager::new(st, cfg);

        let vid = "YcxhmHEykPg";
        let url = format!("https://www.youtube.com/watch?v={vid}");
        let ios_fmt = StreamFormat {
            format_id: "400".into(),
            url: "https://rr1.googlevideo.com/videoplayback?itag=400&c=IOS".into(),
            ext: "mp4".into(),
            vcodec: "av01.0.12M.08".into(),
            acodec: "none".into(),
            width: Some(2560),
            height: Some(1440),
            fps: Some(60.0),
            tbr: Some(9000.0),
            abr: None,
            language: None,
            language_name: None,
            mime_type: Some("video/mp4".into()),
            init_range: Some("0-740".into()),
            index_range: Some("741-1480".into()),
            asr: None,
            audio_channels: None,
            content_length: Some(96_408_896),
            http_headers: HashMap::new(),
        };
        mgr.put_cached_raw(
            format!("yt:{vid}"),
            CachedRawVideo {
                item: json!({ "id": vid, "title": "Test", "url": url }),
                duration: 200.0,
                formats: vec![ios_fmt.clone()],
                direct_url: None,
                loudness_db: None,
                expires_at: None,
                cached_at: Instant::now(),
                from_ytdlp: false,
            },
        );

        // Simulate stream_urls eviction while raw_cache still holds the video.
        assert!(mgr.resolve_yt_stream_entry(vid, "400").is_none());
        let _ = mgr.resolve_raw_video(&url, false, true).await.unwrap();
        let rehydrated = mgr.resolve_yt_stream_entry(vid, "400").unwrap();
        assert!(!rehydrated.upgraded);

        // Upgrade in-place to mismatched length -> len_mismatch=true; subsequent raw_cache hit
        // must NOT clobber len_mismatch back to false.
        let mismatched = StreamFormat {
            url: "https://rr1.googlevideo.com/videoplayback?itag=400&c=TVHTML5".into(),
            content_length: Some(96_000_000),
            ..ios_fmt
        };
        mgr.register_stream_urls(vid, &[mismatched], true);
        assert!(mgr.resolve_yt_stream_entry(vid, "400").unwrap().len_mismatch);

        let _ = mgr.resolve_raw_video(&url, false, true).await.unwrap();
        let after_hit = mgr.resolve_yt_stream_entry(vid, "400").unwrap();
        assert!(after_hit.len_mismatch);

        let _ = std::fs::remove_dir_all(&tmp);
    }

    #[tokio::test]
    async fn force_refresh_clears_len_mismatch_and_reuses_fresh_ytdlp_cache() {
        let tmp = std::env::temp_dir().join(format!("playzi_recovery_test_{}", Uuid::new_v4()));
        std::fs::create_dir_all(&tmp).unwrap();
        let cfg = ConfigStore::load_from_root(&tmp);
        let st = StateStore::new(cfg.snapshot().state_file.clone());
        let mgr = PlayerManager::new(st, cfg);

        let vid = "ZRtdQ81jPUQ";
        let url = format!("https://www.youtube.com/watch?v={vid}");
        let ios_v = StreamFormat {
            format_id: "401".into(),
            url: "https://rr1.googlevideo.com/videoplayback?itag=401&c=IOS".into(),
            ext: "mp4".into(),
            vcodec: "av01.0.12M.08".into(),
            acodec: "none".into(),
            width: Some(3840),
            height: Some(2160),
            fps: Some(60.0),
            tbr: Some(15000.0),
            abr: None,
            language: None,
            language_name: None,
            mime_type: Some("video/mp4".into()),
            init_range: Some("0-740".into()),
            index_range: Some("741-1480".into()),
            asr: None,
            audio_channels: None,
            content_length: Some(483_090_342),
            http_headers: HashMap::new(),
        };
        let ytdlp_v = StreamFormat {
            url: "https://rr1.googlevideo.com/videoplayback?itag=401&c=WEB_SAFARI".into(),
            content_length: Some(482_941_611),
            ..ios_v.clone()
        };

        // Initial IOS registration + background yt-dlp upgrade with mismatched content_length.
        mgr.register_stream_urls(vid, &[ios_v], false);
        mgr.register_stream_urls(vid, &[ytdlp_v.clone()], true);
        assert!(mgr.resolve_yt_stream_entry(vid, "401").unwrap().len_mismatch);

        // Background upgrade also populated raw_cache with from_ytdlp=true.
        mgr.put_cached_raw(
            format!("yt:{vid}"),
            CachedRawVideo {
                item: json!({ "id": vid, "title": "Test", "url": url }),
                duration: 210.0,
                formats: vec![ytdlp_v],
                direct_url: None,
                loudness_db: None,
                expires_at: None,
                cached_at: Instant::now(),
                from_ytdlp: true,
            },
        );

        // force_refresh recovery must clear old IOS len_mismatch and reuse fresh yt-dlp formats.
        let recovered = mgr.resolve_raw_video(&url, true, false).await.unwrap();
        assert!(recovered.from_ytdlp);
        let entry = mgr.resolve_yt_stream_entry(vid, "401").unwrap();
        assert!(entry.upgraded);
        assert!(!entry.len_mismatch);
        assert!(entry.url.contains("c=WEB_SAFARI"));
        assert_eq!(entry.content_length, Some(482_941_611));

        let _ = std::fs::remove_dir_all(&tmp);
    }
}
