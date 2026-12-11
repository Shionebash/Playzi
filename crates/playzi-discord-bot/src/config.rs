use std::collections::HashMap;
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::{Arc, RwLock};

use anyhow::{Context, Result, bail};
use serde::{Deserialize, Serialize};

use crate::state::{RoomControlMode, VideoQuality};

#[derive(Debug, Clone)]
pub struct BotConfig {
    pub token: String,
    pub dev_guild_id: Option<u64>,
    pub repo_root: PathBuf,
    pub data_dir: PathBuf,
    pub guild_config_path: PathBuf,
    pub venv_bin_dir: Option<PathBuf>,
    pub ffmpeg_path: String,
    pub ytdlp_path: String,
    pub social_hub_url: Option<String>,
    pub open_base_url: Option<String>,
    pub discord_client_id: Option<String>,
    pub discord_client_secret: Option<String>,
    pub activity_bind_addr: String,
    pub activity_port: u16,
    pub activity_bridge_url: Option<String>,
    pub activity_bridge_secret: Option<String>,
}

impl BotConfig {
    pub fn load() -> Result<Self> {
        let repo_root = find_repo_root();
        let file_env = load_dotenv_map(&repo_root.join(".env"));

        let get_var = |key: &str| -> Option<String> {
            std::env::var(key)
                .ok()
                .map(|v| v.trim().to_string())
                .filter(|v| !v.is_empty())
                .or_else(|| file_env.get(key).cloned().filter(|v| !v.is_empty()))
        };

        let token = get_var("DISCORD_BOT_TOKEN").unwrap_or_default();
        if token.is_empty() {
            bail!(
                "Missing DISCORD_BOT_TOKEN in environment or .env file ({}). Set DISCORD_BOT_TOKEN=<your_bot_token>.",
                repo_root.join(".env").display()
            );
        }

        let dev_guild_id = get_var("DISCORD_BOT_GUILD_ID")
            .map(|v| {
                v.parse::<u64>()
                    .with_context(|| format!("Invalid DISCORD_BOT_GUILD_ID '{v}'"))
            })
            .transpose()?;

        let data_dir = repo_root.join("data");
        let guild_config_path = data_dir.join("discord-bot-guilds.json");

        let custom_venv = get_var("DISCORD_BOT_VENV");
        let venv_bin_dir = discover_venv_bin_dir(&repo_root, custom_venv.as_deref());
        let configured_ffmpeg = get_var("FFMPEG_PATH");
        let ffmpeg_path = resolve_ffmpeg_path(
            venv_bin_dir.as_deref(),
            configured_ffmpeg.as_deref(),
            &repo_root,
        );
        let configured_ytdlp = get_var("YTDLP_PATH");
        let ytdlp_path = resolve_ytdlp_path(
            venv_bin_dir.as_deref(),
            configured_ytdlp.as_deref(),
            &repo_root,
        );
        let social_hub_url = get_var("SOCIAL_HUB_URL");
        let open_base_url = get_var("PLAYZI_OPEN_BASE_URL").or_else(|| {
            social_hub_url
                .as_deref()
                .and_then(playzi_core::social::normalize_hub_http_base)
        });
        let discord_client_id = get_var("DISCORD_CLIENT_ID");
        let discord_client_secret = get_var("DISCORD_CLIENT_SECRET");
        let activity_bind_addr = get_var("DISCORD_ACTIVITY_BIND")
            .unwrap_or_else(|| "127.0.0.1".to_string());
        let activity_port = get_var("DISCORD_ACTIVITY_PORT")
            .and_then(|v| v.parse::<u16>().ok())
            .filter(|&p| p > 0)
            .unwrap_or(8770);
        let activity_bridge_url = resolve_activity_bridge_url(
            get_var("DISCORD_ACTIVITY_BRIDGE_URL").as_deref(),
            get_var("DISCORD_ACTIVITY_PUBLIC_URL").as_deref(),
            social_hub_url.as_deref(),
        );
        let activity_bridge_secret = get_var("DISCORD_ACTIVITY_BRIDGE_SECRET")
            .or_else(|| discord_client_secret.clone());

        Ok(Self {
            token,
            dev_guild_id,
            repo_root,
            data_dir,
            guild_config_path,
            venv_bin_dir,
            ffmpeg_path,
            ytdlp_path,
            social_hub_url,
            open_base_url,
            discord_client_id,
            discord_client_secret,
            activity_bind_addr,
            activity_port,
            activity_bridge_url,
            activity_bridge_secret,
        })
    }

    /// Prepends the discovered `.venv` binary directory to process `PATH` so `playzi-core`
    /// resolves `yt-dlp` and `ffmpeg` from the bot's virtual environment first.
    pub fn activate_venv_path(&self) {
        let Some(venv_bin) = &self.venv_bin_dir else {
            return;
        };
        let current = std::env::var_os("PATH").unwrap_or_default();
        let mut paths: Vec<PathBuf> = std::env::split_paths(&current).collect();
        if !paths.iter().any(|p| p == venv_bin) {
            paths.insert(0, venv_bin.clone());
            if let Ok(joined) = std::env::join_paths(paths) {
                // SAFETY: Called once during single-threaded bot startup before spawning tasks.
                unsafe {
                    std::env::set_var("PATH", joined);
                }
            }
        }
    }
}

pub fn discover_venv_bin_dir(repo_root: &Path, custom_venv: Option<&str>) -> Option<PathBuf> {
    let bin_sub = if cfg!(windows) { "Scripts" } else { "bin" };
    let mut candidates = Vec::new();
    if let Some(custom) = custom_venv.map(str::trim).filter(|s| !s.is_empty()) {
        let p = PathBuf::from(custom);
        candidates.push(p.join(bin_sub));
        candidates.push(p);
    }
    candidates.push(repo_root.join("crates").join("playzi-discord-bot").join(".venv").join(bin_sub));
    candidates.push(repo_root.join(".venv").join(bin_sub));

    candidates.into_iter().find(|dir| dir.is_dir())
}

pub fn resolve_ffmpeg_path(
    venv_bin_dir: Option<&Path>,
    configured: Option<&str>,
    repo_root: &Path,
) -> String {
    let exe_name = if cfg!(windows) { "ffmpeg.exe" } else { "ffmpeg" };

    // 1. Prefer ffmpeg inside the bot's .venv
    if let Some(venv_dir) = venv_bin_dir {
        let candidate = venv_dir.join(exe_name);
        if candidate.is_file() {
            return candidate.to_string_lossy().to_string();
        }
    }

    // 2. Use FFMPEG_PATH only if it actually exists on disk (ignore stale/broken paths)
    if let Some(cfg_path) = configured.map(str::trim).filter(|s| !s.is_empty()) {
        let p = Path::new(cfg_path);
        if p.is_file() {
            return cfg_path.to_string();
        }
        if p.is_relative() {
            let rel = repo_root.join(p);
            if rel.is_file() {
                return rel.to_string_lossy().to_string();
            }
        }
    }

    // 3. Fallback to playzi-core auto-discovery (sidecar / PATH / WinGet)
    playzi_core::player::discover_ffmpeg_binary("ffmpeg", repo_root)
}

pub fn resolve_ytdlp_path(
    venv_bin_dir: Option<&Path>,
    configured: Option<&str>,
    repo_root: &Path,
) -> String {
    let exe_name = if cfg!(windows) { "yt-dlp.exe" } else { "yt-dlp" };

    if let Some(venv_dir) = venv_bin_dir {
        let candidate = venv_dir.join(exe_name);
        if candidate.is_file() {
            return candidate.to_string_lossy().to_string();
        }
    }

    if let Some(cfg_path) = configured.map(str::trim).filter(|s| !s.is_empty()) {
        let p = Path::new(cfg_path);
        if p.is_file() {
            return cfg_path.to_string();
        }
        if p.is_relative() {
            let rel = repo_root.join(p);
            if rel.is_file() {
                return rel.to_string_lossy().to_string();
            }
        }
    }

    exe_name.to_string()
}

pub fn normalize_valid_bridge_url(raw: &str) -> Option<String> {
    let base = playzi_core::social::normalize_hub_http_base(raw)?;
    let without_scheme = base
        .strip_prefix("https://")
        .or_else(|| base.strip_prefix("http://"))?;
    let authority = without_scheme.split('/').next().unwrap_or("");
    let host = if authority.starts_with('[') {
        authority
    } else {
        authority.split(':').next().unwrap_or("")
    };
    let valid_host = !host.is_empty()
        && (host.eq_ignore_ascii_case("localhost")
            || host.contains('.')
            || host.starts_with('['));
    valid_host.then_some(base)
}

pub fn resolve_activity_bridge_url(
    bridge_url: Option<&str>,
    public_url: Option<&str>,
    social_hub_url: Option<&str>,
) -> Option<String> {
    for (name, candidate) in [
        ("DISCORD_ACTIVITY_BRIDGE_URL", bridge_url),
        ("DISCORD_ACTIVITY_PUBLIC_URL", public_url),
        ("SOCIAL_HUB_URL", social_hub_url),
    ] {
        let Some(raw) = candidate.map(str::trim).filter(|s| !s.is_empty()) else {
            continue;
        };
        if let Some(valid) = normalize_valid_bridge_url(raw) {
            return Some(valid);
        }
        tracing::warn!(
            "Ignorando {name} porque no es una URL HTTP válida (¿pusiste el secreto en la variable URL en lugar de DISCORD_ACTIVITY_BRIDGE_SECRET?)."
        );
    }
    None
}

fn find_repo_root() -> PathBuf {
    let cwd = std::env::current_dir().unwrap_or_else(|_| PathBuf::from("."));
    let mut cur = cwd.as_path();
    loop {
        if cur.join(".env").is_file() || cur.join("Cargo.toml").is_file() {
            return cur.to_path_buf();
        }
        match cur.parent() {
            Some(parent) => cur = parent,
            None => return cwd,
        }
    }
}

/// Forgiving `.env` parser that tolerates unquoted Windows paths (spaces/backslashes)
/// and UTF-8 BOMs without aborting the rest of the file.
pub fn parse_dotenv_str(raw: &str) -> HashMap<String, String> {
    let mut map = HashMap::new();
    let stripped = raw.strip_prefix('\u{feff}').unwrap_or(raw);
    for line in stripped.lines() {
        let trimmed = line.trim();
        if trimmed.is_empty() || trimmed.starts_with('#') {
            continue;
        }
        let line_no_export = trimmed.strip_prefix("export ").unwrap_or(trimmed);
        let Some((k, v)) = line_no_export.split_once('=') else {
            continue;
        };
        let key = k.trim();
        if key.is_empty() {
            continue;
        }
        let mut val = v.trim();
        if val.len() >= 2
            && ((val.starts_with('"') && val.ends_with('"'))
                || (val.starts_with('\'') && val.ends_with('\'')))
        {
            val = &val[1..val.len() - 1];
        }
        map.insert(key.to_string(), val.trim().to_string());
    }
    map
}

fn load_dotenv_map(path: &Path) -> HashMap<String, String> {
    fs::read_to_string(path)
        .map(|raw| parse_dotenv_str(&raw))
        .unwrap_or_default()
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase", default)]
pub struct GuildSettings {
    pub category_id: Option<u64>,
    pub lobby_channel_id: Option<u64>,
    pub default_mode: RoomControlMode,
    pub sponsorblock_enabled: bool,
    pub sponsorblock_categories: Vec<String>,
    pub empty_grace_secs: u64,
    pub video_quality: VideoQuality,
}

impl Default for GuildSettings {
    fn default() -> Self {
        Self {
            category_id: None,
            lobby_channel_id: None,
            default_mode: RoomControlMode::Open,
            sponsorblock_enabled: true,
            sponsorblock_categories: vec![
                "sponsor".to_string(),
                "selfpromo".to_string(),
                "intro".to_string(),
                "music_offtopic".to_string(),
            ],
            empty_grace_secs: 10,
            video_quality: VideoQuality::P720,
        }
    }
}

#[derive(Debug, Clone)]
pub struct GuildConfigStore {
    path: PathBuf,
    entries: Arc<RwLock<HashMap<u64, GuildSettings>>>,
}

impl GuildConfigStore {
    pub fn load(path: impl AsRef<Path>) -> Self {
        let path = path.as_ref().to_path_buf();
        let loaded = fs::read_to_string(&path)
            .ok()
            .and_then(|raw| serde_json::from_str::<HashMap<u64, GuildSettings>>(&raw).ok())
            .unwrap_or_default();
        Self {
            path,
            entries: Arc::new(RwLock::new(loaded)),
        }
    }

    pub fn get(&self, guild_id: u64) -> GuildSettings {
        self.entries
            .read()
            .expect("guild config read lock")
            .get(&guild_id)
            .cloned()
            .unwrap_or_default()
    }

    pub fn update<F>(&self, guild_id: u64, mut f: F) -> Result<GuildSettings>
    where
        F: FnMut(&mut GuildSettings),
    {
        let (updated, snapshot) = {
            let mut guard = self.entries.write().expect("guild config write lock");
            let entry = guard.entry(guild_id).or_default();
            f(entry);
            (entry.clone(), guard.clone())
        };
        if let Some(parent) = self.path.parent() {
            fs::create_dir_all(parent)?;
        }
        let body = serde_json::to_string_pretty(&snapshot)?;
        fs::write(&self.path, body)?;
        Ok(updated)
    }
}
