use std::collections::BTreeMap;
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::{Arc, RwLock};

use serde::{Deserialize, Serialize};

use crate::error::Result;

const ENV_KEY_ORDER: &[&str] = &[
    "APP_HOST",
    "APP_PORT",
    "MEDIA_ROOT",
    "VIDEO_DOWNLOAD_DIR",
    "AUDIO_DOWNLOAD_DIR",
    "DOWNLOAD_ORGANIZE_BY_FOLDER",
    "DATA_DIR",
    "STATE_FILE",
    "DEFAULT_PLAYER",
    "MPV_PATH",
    "VLC_PATH",
    "FFMPEG_PATH",
    "AUDIO_FORMAT",
    "YTDLP_SEARCH_LIMIT",
    "PLAYBACK_QUALITY",
    "QUEUE_PREFETCH_COUNT",
    "QUEUE_PREFETCH_DELAY_SECS",
    "SHOW_SHORTS",
    "SOCIAL_HUB_URL",
    "DISCORD_ENABLED",
    "DISCORD_SHOW_MEDIA",
    "DISCORD_SHOW_PARTY",
    "DISCORD_CLIENT_ID",
    "CROSSFADE_SECS",
    "SPONSORBLOCK_ENABLED",
    "SPONSORBLOCK_CATEGORIES",
    "MINIMIZE_TO_TRAY",
    "TRAY_WEBVIEW_MODE",
    "UI_THEME",
    "UI_COLOR",
    "GLOBAL_SHORTCUTS_ENABLED",
    "HARDWARE_ACCELERATION",
    "DYNAMIC_AMBIENT_LIGHT",
    "DYNAMIC_ALBUM_THEME",
    "LOCAL_SERVER_ENABLED",
    "LOCAL_SERVER_PORT",
    "LOCAL_SERVER_LAN_ENABLED",
    "LOCAL_SERVER_DISCOVERY_ENABLED",
    "SCROBBLING_ENABLED",
    "LISTENBRAINZ_TOKEN",
    "LASTFM_API_KEY",
    "LASTFM_API_SECRET",
    "LASTFM_SESSION_KEY",
    "OFFLINE_CACHE_MAX_MB",
];

/// Built-in default Social Hub URL injected at compile time from `SOCIAL_HUB_URL`
/// (environment variable or workspace `.env`) via `build.rs`, keeping the URL out of Git.
pub const DEFAULT_SOCIAL_HUB_URL: &str = match option_env!("PLAYZI_BUILT_SOCIAL_HUB_URL") {
    Some(url) => url,
    None => "",
};

/// Built-in default Discord Application Client ID (overridable at compile time via `DISCORD_CLIENT_ID`).
pub const DEFAULT_DISCORD_CLIENT_ID: &str = match option_env!("PLAYZI_BUILT_DISCORD_CLIENT_ID") {
    Some(id) if !id.is_empty() => id,
    _ => "1575271006732423219",
};

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct PlayersConfig {
    pub mpv: String,
    pub vlc: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct PublicConfig {
    pub app_host: String,
    pub app_port: u16,
    pub media_root: String,
    pub video_download_dir: String,
    pub audio_download_dir: String,
    pub download_organize_by_folder: bool,
    pub data_dir: String,
    pub default_player: String,
    pub players: PlayersConfig,
    pub ffmpeg: String,
    pub audio_format: String,
    pub search_limit: usize,
    pub playback_quality: String,
    pub queue_prefetch_count: usize,
    pub queue_prefetch_delay_secs: usize,
    pub volume_normalization: bool,
    pub cookies_browser: String,
    pub cookies_file: String,
    pub show_shorts: bool,
    pub social_hub_url: String,
    pub discord_enabled: bool,
    pub discord_show_media: bool,
    pub discord_show_party: bool,
    pub crossfade_secs: usize,
    pub sponsorblock_enabled: bool,
    pub sponsorblock_categories: Vec<String>,
    pub minimize_to_tray: bool,
    pub tray_webview_mode: String,
    pub ui_theme: String,
    pub ui_color: String,
    pub auto_audio_only_in_tray: bool,
    pub performance_profile: String,
    pub global_shortcuts_enabled: bool,
    pub hardware_acceleration: bool,
    pub ambient_light_enabled: bool,
    pub dynamic_ambient_light: bool,
    pub dynamic_album_theme: bool,
    pub ui_animations_enabled: bool,
    pub mascot_enabled: bool,
    pub local_server_enabled: bool,
    pub local_server_port: u16,
    pub local_server_lan_enabled: bool,
    pub local_server_discovery_enabled: bool,
    pub scrobbling_enabled: bool,
    pub listenbrainz_token: String,
    pub lastfm_api_key: String,
    pub lastfm_api_secret: String,
    pub lastfm_session_key: String,
    pub offline_cache_max_mb: usize,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ConfigUpdate {
    pub media_root: Option<String>,
    pub video_download_dir: Option<String>,
    pub audio_download_dir: Option<String>,
    pub download_organize_by_folder: Option<bool>,
    pub default_player: Option<String>,
    pub mpv_path: Option<String>,
    pub vlc_path: Option<String>,
    pub ffmpeg_path: Option<String>,
    pub audio_format: Option<String>,
    pub search_limit: Option<usize>,
    pub playback_quality: Option<String>,
    pub queue_prefetch_count: Option<usize>,
    pub queue_prefetch_delay_secs: Option<usize>,
    pub volume_normalization: Option<bool>,
    pub cookies_browser: Option<String>,
    pub cookies_file: Option<String>,
    pub show_shorts: Option<bool>,
    pub social_hub_url: Option<String>,
    pub discord_enabled: Option<bool>,
    pub discord_show_media: Option<bool>,
    pub discord_show_party: Option<bool>,
    pub crossfade_secs: Option<usize>,
    pub sponsorblock_enabled: Option<bool>,
    pub sponsorblock_categories: Option<Vec<String>>,
    pub minimize_to_tray: Option<bool>,
    pub tray_webview_mode: Option<String>,
    pub ui_theme: Option<String>,
    pub ui_color: Option<String>,
    pub auto_audio_only_in_tray: Option<bool>,
    pub performance_profile: Option<String>,
    pub global_shortcuts_enabled: Option<bool>,
    pub hardware_acceleration: Option<bool>,
    pub ambient_light_enabled: Option<bool>,
    pub dynamic_ambient_light: Option<bool>,
    pub dynamic_album_theme: Option<bool>,
    pub ui_animations_enabled: Option<bool>,
    pub mascot_enabled: Option<bool>,
    pub local_server_enabled: Option<bool>,
    pub local_server_port: Option<u16>,
    pub local_server_lan_enabled: Option<bool>,
    pub local_server_discovery_enabled: Option<bool>,
    pub scrobbling_enabled: Option<bool>,
    pub listenbrainz_token: Option<String>,
    pub lastfm_api_key: Option<String>,
    pub lastfm_api_secret: Option<String>,
    pub lastfm_session_key: Option<String>,
    pub offline_cache_max_mb: Option<usize>,
}

#[derive(Debug, Clone)]
pub struct AppConfig {
    pub root: PathBuf,
    pub env_file: PathBuf,
    pub app_host: String,
    pub app_port: u16,
    pub media_root: PathBuf,
    pub video_download_dir: PathBuf,
    pub audio_download_dir: PathBuf,
    pub download_organize_by_folder: bool,
    pub data_dir: PathBuf,
    pub state_file: PathBuf,
    pub default_player: String,
    pub mpv_path: String,
    pub vlc_path: String,
    pub ffmpeg_path: String,
    pub audio_format: String,
    pub ytdlp_search_limit: usize,
    pub playback_quality: String,
    pub queue_prefetch_count: usize,
    pub queue_prefetch_delay_secs: usize,
    pub volume_normalization: bool,
    pub cookies_browser: String,
    pub cookies_file: String,
    pub show_shorts: bool,
    pub social_hub_url: String,
    pub discord_enabled: bool,
    pub discord_show_media: bool,
    pub discord_show_party: bool,
    pub discord_client_id: String,
    pub crossfade_secs: usize,
    pub sponsorblock_enabled: bool,
    pub sponsorblock_categories: Vec<String>,
    pub minimize_to_tray: bool,
    pub tray_webview_mode: String,
    pub ui_theme: String,
    pub ui_color: String,
    pub auto_audio_only_in_tray: bool,
    pub performance_profile: String,
    pub global_shortcuts_enabled: bool,
    pub hardware_acceleration: bool,
    pub ambient_light_enabled: bool,
    pub dynamic_ambient_light: bool,
    pub dynamic_album_theme: bool,
    pub ui_animations_enabled: bool,
    pub mascot_enabled: bool,
    pub local_server_enabled: bool,
    pub local_server_port: u16,
    pub local_server_lan_enabled: bool,
    pub local_server_discovery_enabled: bool,
    pub scrobbling_enabled: bool,
    pub listenbrainz_token: String,
    pub lastfm_api_key: String,
    pub lastfm_api_secret: String,
    pub lastfm_session_key: String,
    pub offline_cache_max_mb: usize,
}

impl AppConfig {
    pub fn load_from_root(root: impl AsRef<Path>) -> Self {
        let root = root.as_ref().to_path_buf();
        let env_file = root.join(".env");
        let file_map = read_env_map(&env_file);
        Self::from_env_map(root, env_file, &file_map)
    }

    fn from_env_map(root: PathBuf, env_file: PathBuf, file_map: &BTreeMap<String, String>) -> Self {
        let get = |key: &str, default: &str| -> String {
            file_map
                .get(key)
                .cloned()
                .or_else(|| std::env::var(key).ok())
                .map(|v| v.trim().trim_matches('"').to_string())
                .filter(|v| !v.is_empty() || key == "COOKIES_BROWSER" || key == "COOKIES_FILE" || key == "SPONSORBLOCK_CATEGORIES")
                .unwrap_or_else(|| default.to_string())
        };

        let app_host = get("APP_HOST", "127.0.0.1");
        let app_port = get("APP_PORT", "8765").parse::<u16>().unwrap_or(8765);
        let media_root = PathBuf::from(get("MEDIA_ROOT", &root.join("media").to_string_lossy()));
        let video_download_dir = PathBuf::from(get(
            "VIDEO_DOWNLOAD_DIR",
            &media_root.join("Videos").to_string_lossy(),
        ));
        let audio_download_dir = PathBuf::from(get(
            "AUDIO_DOWNLOAD_DIR",
            &media_root.join("Musica").to_string_lossy(),
        ));
        let download_organize_by_folder = matches!(
            get("DOWNLOAD_ORGANIZE_BY_FOLDER", "true")
                .to_ascii_lowercase()
                .as_str(),
            "1" | "true" | "yes" | "on"
        );
        let data_dir = PathBuf::from(get("DATA_DIR", &root.join("data").to_string_lossy()));
        let state_file = PathBuf::from(get(
            "STATE_FILE",
            &data_dir.join("state.json").to_string_lossy(),
        ));
        let default_player = get("DEFAULT_PLAYER", "mpv").to_lowercase();
        let mpv_path = get("MPV_PATH", "mpv");
        let vlc_path = get("VLC_PATH", "vlc");
        let ffmpeg_path = get("FFMPEG_PATH", "ffmpeg");
        let audio_format = get("AUDIO_FORMAT", "opus").to_lowercase();
        let ytdlp_search_limit = get("YTDLP_SEARCH_LIMIT", "24")
            .parse::<usize>()
            .unwrap_or(24)
            .clamp(1, 100);
        let playback_quality = get("PLAYBACK_QUALITY", "auto");
        let queue_prefetch_count = get("QUEUE_PREFETCH_COUNT", "1")
            .parse::<usize>()
            .unwrap_or(1)
            .clamp(0, 10);
        let queue_prefetch_delay_secs = get("QUEUE_PREFETCH_DELAY_SECS", "30")
            .parse::<usize>()
            .unwrap_or(30)
            .clamp(0, 600);
        let volume_normalization = matches!(
            get("VOLUME_NORMALIZATION", "true")
                .to_ascii_lowercase()
                .as_str(),
            "1" | "true" | "yes" | "on"
        );
        let cookies_browser = file_map
            .get("COOKIES_BROWSER")
            .cloned()
            .unwrap_or_default()
            .trim()
            .to_string();
        let cookies_file = file_map
            .get("COOKIES_FILE")
            .cloned()
            .unwrap_or_default()
            .trim()
            .to_string();
        let show_shorts = matches!(
            get("SHOW_SHORTS", "false").to_ascii_lowercase().as_str(),
            "1" | "true" | "yes" | "on"
        );
        let social_hub_url = file_map
            .get("SOCIAL_HUB_URL")
            .cloned()
            .or_else(|| std::env::var("SOCIAL_HUB_URL").ok())
            .map(|v| v.trim().trim_matches('"').to_string())
            .filter(|v| !v.is_empty())
            .unwrap_or_else(|| DEFAULT_SOCIAL_HUB_URL.trim().to_string());
        let discord_enabled = matches!(
            get("DISCORD_ENABLED", "true").to_ascii_lowercase().as_str(),
            "1" | "true" | "yes" | "on"
        );
        let discord_show_media = matches!(
            get("DISCORD_SHOW_MEDIA", "true")
                .to_ascii_lowercase()
                .as_str(),
            "1" | "true" | "yes" | "on"
        );
        let discord_show_party = matches!(
            get("DISCORD_SHOW_PARTY", "true")
                .to_ascii_lowercase()
                .as_str(),
            "1" | "true" | "yes" | "on"
        );
        let discord_client_id = file_map
            .get("DISCORD_CLIENT_ID")
            .cloned()
            .or_else(|| std::env::var("DISCORD_CLIENT_ID").ok())
            .map(|v| v.trim().trim_matches('"').to_string())
            .filter(|v| !v.is_empty())
            .unwrap_or_else(|| DEFAULT_DISCORD_CLIENT_ID.trim().to_string());
        let crossfade_secs = get("CROSSFADE_SECS", "0")
            .parse::<usize>()
            .unwrap_or(0)
            .clamp(0, 12);
        let sponsorblock_enabled = matches!(
            get("SPONSORBLOCK_ENABLED", "true")
                .to_ascii_lowercase()
                .as_str(),
            "1" | "true" | "yes" | "on"
        );
        let sponsorblock_categories: Vec<String> = get(
            "SPONSORBLOCK_CATEGORIES",
            "sponsor,selfpromo,interaction,intro,outro,music_offtopic",
        )
        .split(',')
        .map(|s| s.trim().to_ascii_lowercase())
        .filter(|s| !s.is_empty())
        .collect();
        let minimize_to_tray = matches!(
            get("MINIMIZE_TO_TRAY", "false")
                .to_ascii_lowercase()
                .as_str(),
            "1" | "true" | "yes" | "on"
        );
        let tray_webview_mode = if let Some(raw) = file_map
            .get("TRAY_WEBVIEW_MODE")
            .cloned()
            .or_else(|| std::env::var("TRAY_WEBVIEW_MODE").ok())
            .filter(|v| !v.trim().is_empty())
        {
            normalize_tray_webview_mode(&raw)
        } else if matches!(
            get("HIBERNATE_WEBVIEW_ON_TRAY", "true")
                .to_ascii_lowercase()
                .as_str(),
            "0" | "false" | "no" | "off"
        ) {
            "hide".to_string()
        } else {
            "suspend".to_string()
        };
        let ui_theme = normalize_ui_theme(&get("UI_THEME", "dark"));
        let ui_color = normalize_ui_color(&get("UI_COLOR", "pink"));
        let auto_audio_only_in_tray = matches!(
            get("AUTO_AUDIO_ONLY_IN_TRAY", "false")
                .to_ascii_lowercase()
                .as_str(),
            "1" | "true" | "yes" | "on"
        );
        let performance_profile = normalize_performance_profile(&get("PERFORMANCE_PROFILE", "balanced"));
        let global_shortcuts_enabled = matches!(
            get("GLOBAL_SHORTCUTS_ENABLED", "true")
                .to_ascii_lowercase()
                .as_str(),
            "1" | "true" | "yes" | "on"
        );
        let hardware_acceleration = matches!(
            get("HARDWARE_ACCELERATION", "true")
                .to_ascii_lowercase()
                .as_str(),
            "1" | "true" | "yes" | "on"
        );
        let ambient_light_enabled = matches!(
            get("AMBIENT_LIGHT_ENABLED", "true")
                .to_ascii_lowercase()
                .as_str(),
            "1" | "true" | "yes" | "on"
        );
        let dynamic_ambient_light = matches!(
            get("DYNAMIC_AMBIENT_LIGHT", "false")
                .to_ascii_lowercase()
                .as_str(),
            "1" | "true" | "yes" | "on"
        );
        let dynamic_album_theme = matches!(
            get("DYNAMIC_ALBUM_THEME", "true")
                .to_ascii_lowercase()
                .as_str(),
            "1" | "true" | "yes" | "on"
        );
        let ui_animations_enabled = matches!(
            get("UI_ANIMATIONS_ENABLED", "true")
                .to_ascii_lowercase()
                .as_str(),
            "1" | "true" | "yes" | "on"
        );
        let mascot_enabled = matches!(
            get("MASCOT_ENABLED", "true")
                .to_ascii_lowercase()
                .as_str(),
            "1" | "true" | "yes" | "on"
        );
        let local_server_enabled = matches!(
            get("LOCAL_SERVER_ENABLED", "false")
                .to_ascii_lowercase()
                .as_str(),
            "1" | "true" | "yes" | "on"
        );
        let local_server_port = get("LOCAL_SERVER_PORT", "38421")
            .parse::<u16>()
            .unwrap_or(38421)
            .clamp(1024, 65535);
        let local_server_lan_enabled = matches!(
            get("LOCAL_SERVER_LAN_ENABLED", "false")
                .to_ascii_lowercase()
                .as_str(),
            "1" | "true" | "yes" | "on"
        );
        let local_server_discovery_enabled = matches!(
            get("LOCAL_SERVER_DISCOVERY_ENABLED", "false")
                .to_ascii_lowercase()
                .as_str(),
            "1" | "true" | "yes" | "on"
        );
        let scrobbling_enabled = matches!(
            get("SCROBBLING_ENABLED", "false")
                .to_ascii_lowercase()
                .as_str(),
            "1" | "true" | "yes" | "on"
        );
        let listenbrainz_token = file_map
            .get("LISTENBRAINZ_TOKEN")
            .cloned()
            .unwrap_or_default()
            .trim()
            .to_string();
        let lastfm_api_key = file_map
            .get("LASTFM_API_KEY")
            .cloned()
            .unwrap_or_default()
            .trim()
            .to_string();
        let lastfm_api_secret = file_map
            .get("LASTFM_API_SECRET")
            .cloned()
            .unwrap_or_default()
            .trim()
            .to_string();
        let lastfm_session_key = file_map
            .get("LASTFM_SESSION_KEY")
            .cloned()
            .unwrap_or_default()
            .trim()
            .to_string();
        let offline_cache_max_mb = get("OFFLINE_CACHE_MAX_MB", "2048")
            .parse::<usize>()
            .unwrap_or(2048)
            .clamp(256, 102400);

        Self {
            root,
            env_file,
            app_host,
            app_port,
            media_root,
            video_download_dir,
            audio_download_dir,
            download_organize_by_folder,
            data_dir,
            state_file,
            default_player,
            mpv_path,
            vlc_path,
            ffmpeg_path,
            audio_format,
            ytdlp_search_limit,
            playback_quality,
            queue_prefetch_count,
            queue_prefetch_delay_secs,
            volume_normalization,
            cookies_browser,
            cookies_file,
            show_shorts,
            social_hub_url,
            discord_enabled,
            discord_show_media,
            discord_show_party,
            discord_client_id,
            crossfade_secs,
            sponsorblock_enabled,
            sponsorblock_categories,
            minimize_to_tray,
            tray_webview_mode,
            ui_theme,
            ui_color,
            auto_audio_only_in_tray,
            performance_profile,
            global_shortcuts_enabled,
            hardware_acceleration,
            ambient_light_enabled,
            dynamic_ambient_light,
            dynamic_album_theme,
            ui_animations_enabled,
            mascot_enabled,
            local_server_enabled,
            local_server_port,
            local_server_lan_enabled,
            local_server_discovery_enabled,
            scrobbling_enabled,
            listenbrainz_token,
            lastfm_api_key,
            lastfm_api_secret,
            lastfm_session_key,
            offline_cache_max_mb,
        }
    }

    pub fn download_dir_for_kind(&self, kind: &str) -> &Path {
        if kind.eq_ignore_ascii_case("audio") {
            &self.audio_download_dir
        } else {
            &self.video_download_dir
        }
    }

    /// Returns deduplicated allowed media roots covering legacy `media_root`,
    /// `video_download_dir`, and `audio_download_dir`.
    pub fn allowed_media_roots(&self) -> Vec<PathBuf> {
        let mut roots = Vec::with_capacity(3);
        for candidate in [
            self.media_root.clone(),
            self.video_download_dir.clone(),
            self.audio_download_dir.clone(),
        ] {
            if !roots.iter().any(|existing: &PathBuf| existing == &candidate) {
                roots.push(candidate);
            }
        }
        roots
    }

    pub fn ensure_dirs(&self) -> Result<()> {
        fs::create_dir_all(&self.media_root)?;
        fs::create_dir_all(&self.video_download_dir)?;
        fs::create_dir_all(&self.audio_download_dir)?;
        fs::create_dir_all(&self.data_dir)?;
        Ok(())
    }

    pub fn to_public(&self) -> PublicConfig {
        PublicConfig {
            app_host: self.app_host.clone(),
            app_port: self.app_port,
            media_root: self.media_root.to_string_lossy().into_owned(),
            video_download_dir: self.video_download_dir.to_string_lossy().into_owned(),
            audio_download_dir: self.audio_download_dir.to_string_lossy().into_owned(),
            download_organize_by_folder: self.download_organize_by_folder,
            data_dir: self.data_dir.to_string_lossy().into_owned(),
            default_player: self.default_player.clone(),
            players: PlayersConfig {
                mpv: self.mpv_path.clone(),
                vlc: self.vlc_path.clone(),
            },
            ffmpeg: self.ffmpeg_path.clone(),
            audio_format: self.audio_format.clone(),
            search_limit: self.ytdlp_search_limit,
            playback_quality: self.playback_quality.clone(),
            queue_prefetch_count: self.queue_prefetch_count,
            queue_prefetch_delay_secs: self.queue_prefetch_delay_secs,
            volume_normalization: self.volume_normalization,
            cookies_browser: self.cookies_browser.clone(),
            cookies_file: self.cookies_file.clone(),
            show_shorts: self.show_shorts,
            social_hub_url: self.social_hub_url.clone(),
            discord_enabled: self.discord_enabled,
            discord_show_media: self.discord_show_media,
            discord_show_party: self.discord_show_party,
            crossfade_secs: self.crossfade_secs,
            sponsorblock_enabled: self.sponsorblock_enabled,
            sponsorblock_categories: self.sponsorblock_categories.clone(),
            minimize_to_tray: self.minimize_to_tray,
            tray_webview_mode: self.tray_webview_mode.clone(),
            ui_theme: self.ui_theme.clone(),
            ui_color: self.ui_color.clone(),
            auto_audio_only_in_tray: self.auto_audio_only_in_tray,
            performance_profile: self.performance_profile.clone(),
            global_shortcuts_enabled: self.global_shortcuts_enabled,
            hardware_acceleration: self.hardware_acceleration,
            ambient_light_enabled: self.ambient_light_enabled,
            dynamic_ambient_light: self.dynamic_ambient_light,
            dynamic_album_theme: self.dynamic_album_theme,
            ui_animations_enabled: self.ui_animations_enabled,
            mascot_enabled: self.mascot_enabled,
            local_server_enabled: self.local_server_enabled,
            local_server_port: self.local_server_port,
            local_server_lan_enabled: self.local_server_lan_enabled,
            local_server_discovery_enabled: self.local_server_discovery_enabled,
            scrobbling_enabled: self.scrobbling_enabled,
            listenbrainz_token: self.listenbrainz_token.clone(),
            lastfm_api_key: self.lastfm_api_key.clone(),
            lastfm_api_secret: self.lastfm_api_secret.clone(),
            lastfm_session_key: self.lastfm_session_key.clone(),
            offline_cache_max_mb: self.offline_cache_max_mb,
        }
    }
}

#[derive(Clone)]
pub struct ConfigStore {
    inner: Arc<RwLock<AppConfig>>,
}

impl ConfigStore {
    pub fn load_from_root(root: impl AsRef<Path>) -> Self {
        Self {
            inner: Arc::new(RwLock::new(AppConfig::load_from_root(root))),
        }
    }

    pub fn snapshot(&self) -> AppConfig {
        self.inner.read().expect("config lock poisoned").clone()
    }

    pub fn public_config(&self) -> PublicConfig {
        self.snapshot().to_public()
    }

    pub fn update(&self, patch: ConfigUpdate) -> Result<PublicConfig> {
        let mut cfg = self.inner.write().expect("config lock poisoned");
        let old_browser = cfg.cookies_browser.clone();
        let old_file = cfg.cookies_file.clone();

        let mut env_map = read_env_map(&cfg.env_file);

        let mut apply_non_empty = |key: &str, val: Option<String>| {
            if let Some(v) = val {
                let s = sanitize_env_value(&v);
                if !s.is_empty() {
                    env_map.insert(key.to_string(), s);
                }
            }
        };

        if let Some(ref p) = patch.mpv_path {
            validate_player_binary_path(p, "mpv")?;
        }
        if let Some(ref p) = patch.vlc_path {
            validate_player_binary_path(p, "vlc")?;
        }
        if let Some(ref p) = patch.ffmpeg_path {
            validate_player_binary_path(p, "ffmpeg")?;
        }

        apply_non_empty("MEDIA_ROOT", patch.media_root);
        apply_non_empty("DEFAULT_PLAYER", patch.default_player);
        apply_non_empty("MPV_PATH", patch.mpv_path);
        apply_non_empty("VLC_PATH", patch.vlc_path);
        apply_non_empty("FFMPEG_PATH", patch.ffmpeg_path);
        apply_non_empty("AUDIO_FORMAT", patch.audio_format);
        apply_non_empty(
            "YTDLP_SEARCH_LIMIT",
            patch.search_limit.map(|n| n.clamp(1, 100).to_string()),
        );
        apply_non_empty("PLAYBACK_QUALITY", patch.playback_quality);
        if let Some(v) = patch.video_download_dir {
            let s = sanitize_env_value(&v);
            if s.is_empty() {
                env_map.remove("VIDEO_DOWNLOAD_DIR");
            } else {
                env_map.insert("VIDEO_DOWNLOAD_DIR".to_string(), s);
            }
        }
        if let Some(v) = patch.audio_download_dir {
            let s = sanitize_env_value(&v);
            if s.is_empty() {
                env_map.remove("AUDIO_DOWNLOAD_DIR");
            } else {
                env_map.insert("AUDIO_DOWNLOAD_DIR".to_string(), s);
            }
        }
        if let Some(v) = patch.download_organize_by_folder {
            env_map.insert(
                "DOWNLOAD_ORGANIZE_BY_FOLDER".to_string(),
                if v { "true" } else { "false" }.to_string(),
            );
        }
        if let Some(n) = patch.queue_prefetch_count {
            env_map.insert("QUEUE_PREFETCH_COUNT".to_string(), n.clamp(0, 10).to_string());
        }
        if let Some(n) = patch.queue_prefetch_delay_secs {
            env_map.insert(
                "QUEUE_PREFETCH_DELAY_SECS".to_string(),
                n.clamp(0, 600).to_string(),
            );
        }
        if let Some(v) = patch.volume_normalization {
            env_map.insert(
                "VOLUME_NORMALIZATION".to_string(),
                if v { "true" } else { "false" }.to_string(),
            );
        }

        if let Some(v) = patch.cookies_browser {
            env_map.insert("COOKIES_BROWSER".to_string(), sanitize_env_value(&v));
        }
        if let Some(v) = patch.cookies_file {
            env_map.insert("COOKIES_FILE".to_string(), sanitize_env_value(&v));
        }
        if let Some(v) = patch.show_shorts {
            env_map.insert("SHOW_SHORTS".to_string(), if v { "true" } else { "false" }.to_string());
        }
        if let Some(v) = patch.social_hub_url {
            env_map.insert("SOCIAL_HUB_URL".to_string(), sanitize_env_value(&v));
        }
        if let Some(v) = patch.discord_enabled {
            env_map.insert(
                "DISCORD_ENABLED".to_string(),
                if v { "true" } else { "false" }.to_string(),
            );
        }
        if let Some(v) = patch.discord_show_media {
            env_map.insert(
                "DISCORD_SHOW_MEDIA".to_string(),
                if v { "true" } else { "false" }.to_string(),
            );
        }
        if let Some(v) = patch.discord_show_party {
            env_map.insert(
                "DISCORD_SHOW_PARTY".to_string(),
                if v { "true" } else { "false" }.to_string(),
            );
        }
        if let Some(n) = patch.crossfade_secs {
            env_map.insert("CROSSFADE_SECS".to_string(), n.clamp(0, 12).to_string());
        }
        if let Some(v) = patch.sponsorblock_enabled {
            env_map.insert(
                "SPONSORBLOCK_ENABLED".to_string(),
                if v { "true" } else { "false" }.to_string(),
            );
        }
        if let Some(cats) = patch.sponsorblock_categories {
            let joined = cats
                .into_iter()
                .map(|c| sanitize_env_value(&c).to_ascii_lowercase())
                .filter(|c| !c.is_empty())
                .collect::<Vec<_>>()
                .join(",");
            env_map.insert("SPONSORBLOCK_CATEGORIES".to_string(), joined);
        }
        if let Some(v) = patch.minimize_to_tray {
            env_map.insert(
                "MINIMIZE_TO_TRAY".to_string(),
                if v { "true" } else { "false" }.to_string(),
            );
        }
        if let Some(mode) = patch.tray_webview_mode {
            env_map.insert(
                "TRAY_WEBVIEW_MODE".to_string(),
                normalize_tray_webview_mode(&mode),
            );
        }
        if let Some(theme) = patch.ui_theme {
            env_map.insert("UI_THEME".to_string(), normalize_ui_theme(&theme));
        }
        if let Some(color) = patch.ui_color {
            env_map.insert("UI_COLOR".to_string(), normalize_ui_color(&color));
        }
        if let Some(v) = patch.auto_audio_only_in_tray {
            env_map.insert(
                "AUTO_AUDIO_ONLY_IN_TRAY".to_string(),
                if v { "true" } else { "false" }.to_string(),
            );
        }
        if let Some(profile) = patch.performance_profile {
            env_map.insert(
                "PERFORMANCE_PROFILE".to_string(),
                normalize_performance_profile(&profile),
            );
        }
        if let Some(v) = patch.global_shortcuts_enabled {
            env_map.insert(
                "GLOBAL_SHORTCUTS_ENABLED".to_string(),
                if v { "true" } else { "false" }.to_string(),
            );
        }
        if let Some(v) = patch.hardware_acceleration {
            env_map.insert(
                "HARDWARE_ACCELERATION".to_string(),
                if v { "true" } else { "false" }.to_string(),
            );
        }
        if let Some(v) = patch.ambient_light_enabled {
            env_map.insert(
                "AMBIENT_LIGHT_ENABLED".to_string(),
                if v { "true" } else { "false" }.to_string(),
            );
        }
        if let Some(v) = patch.dynamic_ambient_light {
            env_map.insert(
                "DYNAMIC_AMBIENT_LIGHT".to_string(),
                if v { "true" } else { "false" }.to_string(),
            );
        }
        if let Some(v) = patch.dynamic_album_theme {
            env_map.insert(
                "DYNAMIC_ALBUM_THEME".to_string(),
                if v { "true" } else { "false" }.to_string(),
            );
        }
        if let Some(v) = patch.ui_animations_enabled {
            env_map.insert(
                "UI_ANIMATIONS_ENABLED".to_string(),
                if v { "true" } else { "false" }.to_string(),
            );
        }
        if let Some(v) = patch.mascot_enabled {
            env_map.insert(
                "MASCOT_ENABLED".to_string(),
                if v { "true" } else { "false" }.to_string(),
            );
        }
        if let Some(v) = patch.local_server_enabled {
            env_map.insert(
                "LOCAL_SERVER_ENABLED".to_string(),
                if v { "true" } else { "false" }.to_string(),
            );
        }
        if let Some(port) = patch.local_server_port {
            env_map.insert(
                "LOCAL_SERVER_PORT".to_string(),
                port.clamp(1024, 65535).to_string(),
            );
        }
        if let Some(v) = patch.local_server_lan_enabled {
            env_map.insert(
                "LOCAL_SERVER_LAN_ENABLED".to_string(),
                if v { "true" } else { "false" }.to_string(),
            );
        }
        if let Some(v) = patch.local_server_discovery_enabled {
            env_map.insert(
                "LOCAL_SERVER_DISCOVERY_ENABLED".to_string(),
                if v { "true" } else { "false" }.to_string(),
            );
        }
        if let Some(v) = patch.scrobbling_enabled {
            env_map.insert(
                "SCROBBLING_ENABLED".to_string(),
                if v { "true" } else { "false" }.to_string(),
            );
        }
        if let Some(v) = patch.listenbrainz_token {
            env_map.insert("LISTENBRAINZ_TOKEN".to_string(), sanitize_env_value(&v));
        }
        if let Some(v) = patch.lastfm_api_key {
            env_map.insert("LASTFM_API_KEY".to_string(), sanitize_env_value(&v));
        }
        if let Some(v) = patch.lastfm_api_secret {
            env_map.insert("LASTFM_API_SECRET".to_string(), sanitize_env_value(&v));
        }
        if let Some(v) = patch.lastfm_session_key {
            env_map.insert("LASTFM_SESSION_KEY".to_string(), sanitize_env_value(&v));
        }
        if let Some(mb) = patch.offline_cache_max_mb {
            env_map.insert(
                "OFFLINE_CACHE_MAX_MB".to_string(),
                mb.clamp(256, 102400).to_string(),
            );
        }

        write_env_map(&cfg.env_file, &env_map)?;
        let refreshed = AppConfig::from_env_map(cfg.root.clone(), cfg.env_file.clone(), &env_map);
        refreshed.ensure_dirs()?;

        if old_browser != refreshed.cookies_browser || old_file != refreshed.cookies_file {
            let cookie_cache = refreshed.data_dir.join("private").join("cookies_cache.txt");
            let _ = fs::remove_file(cookie_cache);
        }

        *cfg = refreshed;
        Ok(cfg.to_public())
    }
}

fn read_env_map(path: &Path) -> BTreeMap<String, String> {
    let mut map = BTreeMap::new();
    let Ok(raw) = fs::read_to_string(path) else {
        return map;
    };
    let content = raw.strip_prefix('\u{feff}').unwrap_or(&raw);
    for line in content.lines() {
        let trimmed = line.trim();
        if trimmed.is_empty() || trimmed.starts_with('#') {
            continue;
        }
        if let Some((k, v)) = line.split_once('=') {
            map.insert(k.trim().to_string(), v.trim().to_string());
        }
    }
    map
}

fn normalize_performance_profile(raw: &str) -> String {
    match raw.trim().to_ascii_lowercase().as_str() {
        "quality" | "high" => "quality".to_string(),
        "lite" | "light" => "lite".to_string(),
        "balanced" => "balanced".to_string(),
        "custom" => "custom".to_string(),
        _ => "balanced".to_string(),
    }
}

fn normalize_tray_webview_mode(raw: &str) -> String {
    match raw.trim().to_ascii_lowercase().as_str() {
        "suspend" | "destroy" | "hide" => raw.trim().to_ascii_lowercase(),
        _ => "suspend".to_string(),
    }
}

fn normalize_ui_theme(raw: &str) -> String {
    match raw.trim().to_ascii_lowercase().as_str() {
        "light" => "light".to_string(),
        _ => "dark".to_string(),
    }
}

fn normalize_ui_color(raw: &str) -> String {
    match raw.trim().to_ascii_lowercase().as_str() {
        "pink" | "amber" | "blue" | "purple" | "green" | "teal" => {
            raw.trim().to_ascii_lowercase()
        }
        _ => "pink".to_string(),
    }
}

fn sanitize_env_value(raw: &str) -> String {
    raw.chars()
        .filter(|c| *c != '\r' && *c != '\n' && *c != '\0')
        .collect::<String>()
        .trim()
        .to_string()
}

fn validate_player_binary_path(raw: &str, allowed_stem: &str) -> Result<()> {
    let trimmed = sanitize_env_value(raw);
    if trimmed.is_empty() {
        return Ok(());
    }
    let stem = Path::new(&trimmed)
        .file_stem()
        .and_then(|s| s.to_str())
        .unwrap_or("");
    if !stem.eq_ignore_ascii_case(allowed_stem) {
        return Err(crate::error::CoreError::Validation(format!(
            "Ruta inválida para {allowed_stem}: el ejecutable debe llamarse {allowed_stem}"
        )));
    }
    Ok(())
}

fn write_env_map(path: &Path, values: &BTreeMap<String, String>) -> Result<()> {
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent)?;
    }
    let mut lines = Vec::with_capacity(values.len());
    for &key in ENV_KEY_ORDER {
        if let Some(val) = values.get(key) {
            lines.push(format!("{}={}", sanitize_env_value(key), sanitize_env_value(val)));
        }
    }
    for (key, val) in values {
        if !ENV_KEY_ORDER.contains(&key.as_str()) {
            lines.push(format!("{}={}", sanitize_env_value(key), sanitize_env_value(val)));
        }
    }
    let body = format!("{}\n", lines.join("\n"));
    let tmp = PathBuf::from(format!("{}.tmp", path.display()));
    fs::write(&tmp, body)?;
    fs::rename(&tmp, path)?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn gpu_and_ambient_defaults_and_updates() {
        let dir = tempfile::tempdir().expect("tempdir");
        let store = ConfigStore::load_from_root(dir.path());
        let initial = store.public_config();
        assert!(initial.hardware_acceleration);
        assert!(!initial.dynamic_ambient_light);

        let updated = store
            .update(ConfigUpdate {
                hardware_acceleration: Some(false),
                dynamic_ambient_light: Some(true),
                ..Default::default()
            })
            .expect("config update");
        assert!(!updated.hardware_acceleration);
        assert!(updated.dynamic_ambient_light);

        let reloaded = AppConfig::load_from_root(dir.path());
        assert!(!reloaded.hardware_acceleration);
        assert!(reloaded.dynamic_ambient_light);
    }

    #[test]
    fn tray_webview_mode_and_ui_theme_persist() {
        let dir = tempfile::tempdir().expect("tempdir");
        let store = ConfigStore::load_from_root(dir.path());
        let initial = store.public_config();
        assert_eq!(initial.tray_webview_mode, "suspend");
        assert_eq!(initial.ui_theme, "dark");
        assert_eq!(initial.ui_color, "pink");

        let updated = store
            .update(ConfigUpdate {
                tray_webview_mode: Some("destroy".to_string()),
                ui_theme: Some("light".to_string()),
                ui_color: Some("teal".to_string()),
                ..Default::default()
            })
            .expect("config update");
        assert_eq!(updated.tray_webview_mode, "destroy");
        assert_eq!(updated.ui_theme, "light");
        assert_eq!(updated.ui_color, "teal");

        let reloaded = AppConfig::load_from_root(dir.path());
        assert_eq!(reloaded.tray_webview_mode, "destroy");
        assert_eq!(reloaded.ui_theme, "light");
        assert_eq!(reloaded.ui_color, "teal");
    }

    #[test]
    fn visual_quality_toggles_persist() {
        let dir = tempfile::tempdir().expect("tempdir");
        let store = ConfigStore::load_from_root(dir.path());
        let initial = store.public_config();
        assert_eq!(initial.performance_profile, "balanced");
        assert!(initial.ambient_light_enabled);
        assert!(initial.ui_animations_enabled);
        assert!(initial.mascot_enabled);

        let updated = store
            .update(ConfigUpdate {
                performance_profile: Some("light".to_string()),
                ambient_light_enabled: Some(false),
                ui_animations_enabled: Some(false),
                mascot_enabled: Some(false),
                ..Default::default()
            })
            .expect("config update");
        assert_eq!(updated.performance_profile, "lite");
        assert!(!updated.ambient_light_enabled);
        assert!(!updated.ui_animations_enabled);
        assert!(!updated.mascot_enabled);

        let reloaded = AppConfig::load_from_root(dir.path());
        assert_eq!(reloaded.performance_profile, "lite");
        assert!(!reloaded.ambient_light_enabled);
        assert!(!reloaded.ui_animations_enabled);
        assert!(!reloaded.mascot_enabled);
    }

    #[test]
    fn separate_download_dirs_defaults_overrides_and_reset() {
        let dir = tempfile::tempdir().expect("tempdir");
        let custom_videos = dir.path().join("MyVideos");
        let custom_music = dir.path().join("MyMusic");

        let store = ConfigStore::load_from_root(dir.path());
        let initial = store.public_config();
        assert_eq!(
            PathBuf::from(&initial.video_download_dir),
            PathBuf::from(&initial.media_root).join("Videos")
        );
        assert_eq!(
            PathBuf::from(&initial.audio_download_dir),
            PathBuf::from(&initial.media_root).join("Musica")
        );
        assert!(initial.download_organize_by_folder);

        let updated = store
            .update(ConfigUpdate {
                video_download_dir: Some(custom_videos.to_string_lossy().into_owned()),
                audio_download_dir: Some(custom_music.to_string_lossy().into_owned()),
                download_organize_by_folder: Some(false),
                ..Default::default()
            })
            .expect("config update");
        assert_eq!(PathBuf::from(&updated.video_download_dir), custom_videos);
        assert_eq!(PathBuf::from(&updated.audio_download_dir), custom_music);
        assert!(!updated.download_organize_by_folder);
        assert!(custom_videos.is_dir());
        assert!(custom_music.is_dir());

        let reset = store
            .update(ConfigUpdate {
                video_download_dir: Some(String::new()),
                audio_download_dir: Some(String::new()),
                ..Default::default()
            })
            .expect("config reset");
        assert_eq!(
            PathBuf::from(&reset.video_download_dir),
            PathBuf::from(&reset.media_root).join("Videos")
        );
        assert_eq!(
            PathBuf::from(&reset.audio_download_dir),
            PathBuf::from(&reset.media_root).join("Musica")
        );
    }

    #[test]
    fn empty_sponsorblock_categories_persists_across_reload() {
        let dir = tempfile::tempdir().expect("tempdir");
        let store = ConfigStore::load_from_root(dir.path());
        assert!(!store.public_config().sponsorblock_categories.is_empty());

        let updated = store
            .update(ConfigUpdate {
                sponsorblock_categories: Some(Vec::new()),
                ..Default::default()
            })
            .expect("config update");
        assert!(updated.sponsorblock_categories.is_empty());

        let reloaded = AppConfig::load_from_root(dir.path());
        assert!(reloaded.sponsorblock_categories.is_empty());
    }
}
