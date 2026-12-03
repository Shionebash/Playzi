use super::*;

pub(super) const EVENT_CHANNEL_CAPACITY: usize = 64;
pub(super) const DEFAULT_STREAM_CACHE_TTL_SECS: u64 = 1800;
pub(super) const STREAM_URL_FALLBACK_TTL_SECS: u64 = 3 * 3600;
pub(super) const STREAM_UPGRADE_COOLDOWN_SECS: u64 = 15;
pub(super) const BG_UPGRADE_MAX_CONCURRENT: usize = 2;
pub(super) const BOT_CHECK_COOLDOWN_SECS: u64 = 180;
pub(super) const EXPIRE_SAFETY_MARGIN_SECS: i64 = 60;
#[cfg(windows)]
pub(super) const CREATE_NO_WINDOW: u32 = 0x0800_0000;
pub(super) const DEFAULT_USER_AGENT: &str =
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/143 Safari/537.36";
pub(super) const IOS_INNERTUBE_CLIENT_VERSION: &str = "20.10.4";
pub(super) const IOS_INNERTUBE_USER_AGENT: &str =
    "com.google.ios.youtube/20.10.4 (iPhone16,2; U; CPU iOS 18_3_2 like Mac OS X;)";
pub(super) const INNERTUBE_PLAYER_URL: &str = "https://www.youtube.com/youtubei/v1/player?prettyPrint=false";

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

pub(super) type InFlightMap = HashMap<String, broadcast::Sender<std::result::Result<CachedRawVideo, String>>>;
pub(super) type UpgradeInFlightMap = HashMap<String, broadcast::Sender<std::result::Result<(), String>>>;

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

pub(super) struct ManagedSession {
    pub(super) child: Option<Child>,
    pub(super) ipc_endpoint: Option<String>,
}

impl Drop for ManagedSession {
    fn drop(&mut self) {
        if let Some(mut child) = self.child.take() {
            let _ = child.kill();
            let _ = child.wait();
        }
    }
}
