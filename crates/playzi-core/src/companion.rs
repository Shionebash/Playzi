//! Interactive Companion v2 (Phase 6): settings persistence, validated pack
//! import/export (ZIP & directory), multimonitor placement resolution, and
//! native audio rhythm analysis.

use std::collections::{BTreeMap, HashMap, HashSet};
use std::fs;
use std::io::{Read, Write};
use std::path::{Path, PathBuf};

use chrono::Local;
use flate2::read::DeflateDecoder;
use flate2::write::DeflateEncoder;
use flate2::{Compression, Crc};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};

use crate::db::PlayziDb;
use crate::error::{CoreError, Result};
use crate::playback_session::DEFAULT_PROFILE_ID;

pub const DEFAULT_PACK_ID: &str = "default";
pub const PACK_SCHEMA_VERSION: u32 = 1;
pub const COMPANION_PACKS_DIR: &str = "companion_packs";
pub const COMPANION_RUNTIME_DIR: &str = "companion_runtime";
pub const CUBISM_CORE_FILENAME: &str = "live2dcubismcore.min.js";
pub const PACK_KIND_RIG2D: &str = "rig2d";
pub const PACK_KIND_LIVE2D: &str = "live2d";
pub const DEFAULT_COMPANION_WIDTH: f64 = 276.0;
pub const DEFAULT_COMPANION_HEIGHT: f64 = 344.0;
pub const MIN_COMPANION_SCALE: f64 = 0.7;
pub const MAX_COMPANION_SCALE: f64 = 1.8;
pub const DEFAULT_REACTION_COOLDOWN_MS: u64 = 1500;
pub const MIN_REACTION_COOLDOWN_MS: u64 = 250;
pub const MAX_REACTION_COOLDOWN_MS: u64 = 10_000;
pub const DEFAULT_HUB_KEEP_ALIVE_MINUTES: u32 = 5;
pub const MAX_HUB_KEEP_ALIVE_MINUTES: u32 = 60;
pub const DEFAULT_PERSONALITY_PRESET: &str = "auto";
pub const DEFAULT_PRESENCE_PROFILE: &str = "balanced";
pub const MAX_MEMORY_NOTES: usize = 10;
pub const MAX_MEMORY_NOTE_CHARS: usize = 120;

const REQUIRED_PIVOTS: &[&str] = &["body", "head", "pigtail_L", "pigtail_R", "eyes", "mouth"];
const ALLOWED_EXTENSIONS: &[&str] = &["png", "webp", "json"];
const LIVE2D_ALLOWED_EXTENSIONS: &[&str] = &[
    "png", "webp", "jpg", "jpeg", "json", "moc3", "wav", "mp3", "ogg",
];
const MAX_CUBISM_CORE_BYTES: usize = 8 * 1024 * 1024;
const ALLOWED_MOODS: &[&str] = &[
    "dj", "hype", "chill", "party", "focus", "sleep", "loading", "confused", "idle",
];
const MAX_PACK_OVERRIDES: usize = 32;
const MAX_PACK_OVERRIDE_ENTRIES: usize = 32;
const MAX_PACK_OVERRIDE_TOKEN_CHARS: usize = 64;
const ALLOWED_EXPRESSION_EVENTS: &[&str] = &[
    "play",
    "pause",
    "favorite",
    "track_change",
    "queue_end",
    "click",
];

#[derive(Debug, Clone, Copy)]
pub struct PackLimits {
    pub max_zip_archive_bytes: usize,
    pub max_uncompressed_total_bytes: usize,
    pub max_single_file_bytes: usize,
    pub max_entry_count: usize,
    pub max_image_dimension: u32,
}

impl Default for PackLimits {
    fn default() -> Self {
        Self {
            max_zip_archive_bytes: 16 * 1024 * 1024,
            max_uncompressed_total_bytes: 24 * 1024 * 1024,
            max_single_file_bytes: 4 * 1024 * 1024,
            max_entry_count: 64,
            max_image_dimension: 2048,
        }
    }
}

impl PackLimits {
    pub fn live2d() -> Self {
        Self {
            max_zip_archive_bytes: 160 * 1024 * 1024,
            max_uncompressed_total_bytes: 256 * 1024 * 1024,
            max_single_file_bytes: 96 * 1024 * 1024,
            max_entry_count: 256,
            max_image_dimension: 8192,
        }
    }
}

fn companion_kv_key(profile_id: &str) -> String {
    let clean = profile_id.trim();
    let id = if clean.is_empty() {
        DEFAULT_PROFILE_ID
    } else {
        clean
    };
    format!("companion_settings:{id}")
}

fn default_pack_id() -> String {
    DEFAULT_PACK_ID.to_string()
}

fn default_true() -> bool {
    true
}

fn default_cooldown_ms() -> u64 {
    DEFAULT_REACTION_COOLDOWN_MS
}

fn default_hub_keep_alive_minutes() -> u32 {
    DEFAULT_HUB_KEEP_ALIVE_MINUTES
}

fn default_personality_preset() -> String {
    DEFAULT_PERSONALITY_PRESET.to_string()
}

fn default_presence_profile() -> String {
    DEFAULT_PRESENCE_PROFILE.to_string()
}

fn default_scale() -> f64 {
    1.0
}

fn default_profile_id() -> String {
    DEFAULT_PROFILE_ID.to_string()
}

pub fn clamp_scale(scale: f64) -> f64 {
    if !scale.is_finite() {
        1.0
    } else {
        scale.clamp(MIN_COMPANION_SCALE, MAX_COMPANION_SCALE)
    }
}

pub fn normalize_max_fps(raw: u32) -> u32 {
    match raw {
        0 => 0,
        1..=15 => 15,
        16..=30 => 30,
        _ => 60,
    }
}

pub fn normalize_cooldown_ms(raw: u64) -> u64 {
    raw.clamp(MIN_REACTION_COOLDOWN_MS, MAX_REACTION_COOLDOWN_MS)
}

pub fn normalize_hub_keep_alive_minutes(raw: u32) -> u32 {
    raw.min(MAX_HUB_KEEP_ALIVE_MINUTES)
}

pub fn normalize_personality_preset(raw: &str) -> String {
    match raw.trim().to_ascii_lowercase().as_str() {
        "auto" => "auto",
        "dj" => "dj",
        "chill" => "chill",
        "playful" => "playful",
        "focus" => "focus",
        _ => DEFAULT_PERSONALITY_PRESET,
    }
    .to_string()
}

pub fn normalize_presence_profile(raw: &str) -> String {
    match raw.trim().to_ascii_lowercase().as_str() {
        "eco" | "low" | "bajo" => "eco",
        "balanced" | "equilibrado" | "normal" => "balanced",
        "alive" | "high" | "max" | "mayor" => "alive",
        _ => DEFAULT_PRESENCE_PROFILE,
    }
    .to_string()
}

pub fn normalize_memory_notes(notes: Vec<String>) -> Vec<String> {
    let mut out = Vec::new();
    let mut seen = std::collections::HashSet::new();
    for raw in notes {
        let trimmed: String = raw
            .split_whitespace()
            .collect::<Vec<_>>()
            .join(" ")
            .chars()
            .take(MAX_MEMORY_NOTE_CHARS)
            .collect();
        if trimmed.is_empty() {
            continue;
        }
        let key = trimmed.to_ascii_lowercase();
        if seen.insert(key) {
            out.push(trimmed);
            if out.len() >= MAX_MEMORY_NOTES {
                break;
            }
        }
    }
    out
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct MonitorRect {
    pub id: String,
    pub x: i32,
    pub y: i32,
    pub width: u32,
    pub height: u32,
    #[serde(default = "default_scale")]
    pub scale_factor: f64,
    #[serde(default)]
    pub is_primary: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct MonitorPlacement {
    pub monitor_id: String,
    pub x: i32,
    pub y: i32,
    pub width: f64,
    pub height: f64,
    #[serde(default = "default_scale")]
    pub scale: f64,
    #[serde(default)]
    pub updated_at: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct ResolvedPlacement {
    pub monitor_id: String,
    pub x: i32,
    pub y: i32,
    pub width: f64,
    pub height: f64,
    pub scale: f64,
    pub relocated: bool,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase", default)]
pub struct PackRigOverrides {
    #[serde(default)]
    pub expression_map: HashMap<String, String>,
    #[serde(default)]
    pub motion_map: HashMap<String, String>,
}

fn sanitize_override_map(map: HashMap<String, String>) -> HashMap<String, String> {
    let mut entries: Vec<(String, String)> = map
        .into_iter()
        .filter_map(|(k, v)| {
            let ck: String = k.trim().chars().take(MAX_PACK_OVERRIDE_TOKEN_CHARS).collect();
            let cv: String = v.trim().chars().take(MAX_PACK_OVERRIDE_TOKEN_CHARS).collect();
            if ck.is_empty() || cv.is_empty() {
                None
            } else {
                Some((ck, cv))
            }
        })
        .collect();
    entries.sort_by(|a, b| a.0.cmp(&b.0));
    entries.truncate(MAX_PACK_OVERRIDE_ENTRIES);
    entries.into_iter().collect()
}

#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase", default)]
pub struct DjPreferences {
    pub mode: String,
    pub quiet_videos: bool,
    pub no_shorts: bool,
    pub prefer_originals: bool,
    pub aliases: BTreeMap<String, String>,
}

impl DjPreferences {
    fn normalized(mut self) -> Self {
        if !matches!(self.mode.as_str(), "assistant" | "dj" | "companion" | "explorer" | "silent") {
            self.mode = "companion".into();
        }
        self.aliases = self.aliases.into_iter()
            .filter(|(k, v)| [k, v].iter().all(|s| !s.trim().is_empty()
                && s.chars().count() <= 80 && !s.chars().any(char::is_control)))
            .map(|(k, v)| (k.trim().to_lowercase(), v.trim().to_owned()))
            .take(32).collect();
        self
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase", default)]
pub struct CompanionSettings {
    #[serde(default = "default_profile_id")]
    pub profile_id: String,
    #[serde(default = "default_pack_id")]
    pub active_pack_id: String,
    pub reduced_motion: bool,
    pub max_fps: u32,
    #[serde(default = "default_true")]
    pub reactions_enabled: bool,
    #[serde(default = "default_cooldown_ms")]
    pub reaction_cooldown_ms: u64,
    #[serde(default = "default_hub_keep_alive_minutes")]
    pub hub_keep_alive_minutes: u32,
    #[serde(default = "default_personality_preset")]
    pub personality_preset: String,
    #[serde(default = "default_presence_profile")]
    pub presence_profile: String,
    #[serde(default)]
    pub spontaneous_tts_enabled: bool,
    #[serde(default = "default_true")]
    pub memory_enabled: bool,
    #[serde(default)]
    pub memory_notes: Vec<String>,
    #[serde(default)]
    pub vision_enabled: bool,
    #[serde(default)]
    pub scene_reactions_enabled: bool,
    #[serde(default)]
    pub dj_voice_enabled: bool,
    pub dj: DjPreferences,
    #[serde(default)]
    pub assistant: crate::assistant::AssistantSettings,
    #[serde(default)]
    pub pack_overrides: HashMap<String, PackRigOverrides>,
    pub last_monitor_id: Option<String>,
    pub monitor_placements: HashMap<String, MonitorPlacement>,
}

impl Default for CompanionSettings {
    fn default() -> Self {
        Self {
            profile_id: DEFAULT_PROFILE_ID.to_string(),
            active_pack_id: DEFAULT_PACK_ID.to_string(),
            reduced_motion: false,
            max_fps: 0,
            reactions_enabled: true,
            reaction_cooldown_ms: DEFAULT_REACTION_COOLDOWN_MS,
            hub_keep_alive_minutes: DEFAULT_HUB_KEEP_ALIVE_MINUTES,
            personality_preset: DEFAULT_PERSONALITY_PRESET.to_string(),
            presence_profile: DEFAULT_PRESENCE_PROFILE.to_string(),
            spontaneous_tts_enabled: false,
            memory_enabled: true,
            memory_notes: Vec::new(),
            vision_enabled: false,
            scene_reactions_enabled: false,
            dj_voice_enabled: false,
            dj: DjPreferences::default().normalized(),
            assistant: crate::assistant::AssistantSettings::default(),
            pack_overrides: HashMap::new(),
            last_monitor_id: None,
            monitor_placements: HashMap::new(),
        }
    }
}

impl CompanionSettings {
    pub fn normalized(mut self) -> Self {
        let pid = self.profile_id.trim();
        self.profile_id = if pid.is_empty() {
            DEFAULT_PROFILE_ID.to_string()
        } else {
            pid.to_string()
        };
        let pack = self.active_pack_id.trim();
        self.active_pack_id = if pack.is_empty() || pack == DEFAULT_PACK_ID {
            DEFAULT_PACK_ID.to_string()
        } else if sanitize_pack_id(pack).is_ok() {
            pack.to_ascii_lowercase()
        } else {
            DEFAULT_PACK_ID.to_string()
        };
        self.max_fps = normalize_max_fps(self.max_fps);
        self.reaction_cooldown_ms = normalize_cooldown_ms(self.reaction_cooldown_ms);
        self.hub_keep_alive_minutes = normalize_hub_keep_alive_minutes(self.hub_keep_alive_minutes);
        self.personality_preset = normalize_personality_preset(&self.personality_preset);
        self.presence_profile = normalize_presence_profile(&self.presence_profile);
        self.memory_notes = normalize_memory_notes(self.memory_notes);
        self.dj = self.dj.normalized();
        self.assistant = self.assistant.normalized();
        let mut clean_overrides: Vec<(String, PackRigOverrides)> = self
            .pack_overrides
            .into_iter()
            .filter_map(|(raw_id, ov)| {
                let pack_id: String = raw_id
                    .trim()
                    .to_ascii_lowercase()
                    .chars()
                    .take(MAX_PACK_OVERRIDE_TOKEN_CHARS)
                    .collect();
                if pack_id.is_empty() {
                    return None;
                }
                let expression_map = sanitize_override_map(ov.expression_map);
                let motion_map = sanitize_override_map(ov.motion_map);
                if expression_map.is_empty() && motion_map.is_empty() {
                    return None;
                }
                Some((
                    pack_id,
                    PackRigOverrides {
                        expression_map,
                        motion_map,
                    },
                ))
            })
            .collect();
        clean_overrides.sort_by(|a, b| a.0.cmp(&b.0));
        clean_overrides.truncate(MAX_PACK_OVERRIDES);
        self.pack_overrides = clean_overrides.into_iter().collect();
        for placement in self.monitor_placements.values_mut() {
            placement.scale = clamp_scale(placement.scale);
        }
        self
    }

    pub fn redacted_for_client(&self) -> Value {
        let mut val = serde_json::to_value(self).unwrap_or_else(|_| serde_json::json!({}));
        if let Some(obj) = val.as_object_mut() {
            obj.insert("assistant".to_string(), self.assistant.public_json());
        }
        val
    }
}

pub fn load_companion_settings(db: &PlayziDb, profile_id: &str) -> CompanionSettings {
    let key = companion_kv_key(profile_id);
    match db.get_kv_json(&key) {
        Ok(Some(raw)) => serde_json::from_str::<CompanionSettings>(&raw)
            .map(CompanionSettings::normalized)
            .unwrap_or_else(|_| CompanionSettings {
                profile_id: if profile_id.trim().is_empty() {
                    DEFAULT_PROFILE_ID.to_string()
                } else {
                    profile_id.trim().to_string()
                },
                ..Default::default()
            }),
        _ => CompanionSettings {
            profile_id: if profile_id.trim().is_empty() {
                DEFAULT_PROFILE_ID.to_string()
            } else {
                profile_id.trim().to_string()
            },
            ..Default::default()
        },
    }
}

pub fn save_companion_settings(db: &PlayziDb, settings: &CompanionSettings) -> Result<()> {
    let normalized = settings.clone().normalized();
    let key = companion_kv_key(&normalized.profile_id);
    let json = serde_json::to_string(&normalized)?;
    db.set_kv_json(&key, &json)
}

pub fn resolve_companion_placement(
    monitors: &[MonitorRect],
    saved: &HashMap<String, MonitorPlacement>,
    last_monitor_id: Option<&str>,
    default_size: (f64, f64),
) -> ResolvedPlacement {
    let fallback_w = default_size.0.max(190.0);
    let fallback_h = default_size.1.max(230.0);

    let Some(primary) = monitors
        .iter()
        .find(|m| m.is_primary)
        .or_else(|| monitors.first())
    else {
        return ResolvedPlacement {
            monitor_id: "primary".to_string(),
            x: 80,
            y: 80,
            width: fallback_w,
            height: fallback_h,
            scale: 1.0,
            relocated: last_monitor_id.is_some(),
        };
    };

    let (target_monitor, relocated) = match last_monitor_id {
        Some(id) => match monitors.iter().find(|m| m.id == id) {
            Some(found) => (found, false),
            None => (primary, true),
        },
        None => (primary, false),
    };

    let existing = saved.get(&target_monitor.id);
    let scale = clamp_scale(existing.map(|p| p.scale).unwrap_or(1.0));
    let mut width = existing
        .map(|p| p.width)
        .filter(|w| w.is_finite() && *w >= 190.0)
        .unwrap_or(fallback_w * scale);
    let mut height = existing
        .map(|p| p.height)
        .filter(|h| h.is_finite() && *h >= 230.0)
        .unwrap_or(fallback_h * scale);

    let mon_w = target_monitor.width.max(200) as f64;
    let mon_h = target_monitor.height.max(240) as f64;
    let sf = target_monitor.scale_factor.max(0.5);
    width = width.min(mon_w / sf);
    height = height.min(mon_h / sf);
    let phys_w = (width * sf).min(mon_w);
    let phys_h = (height * sf).min(mon_h);

    let max_x = target_monitor.x + (mon_w - phys_w).max(0.0).floor() as i32;
    let max_y = target_monitor.y + (mon_h - phys_h).max(0.0).floor() as i32;

    let (x, y) = if let Some(p) = existing {
        (
            p.x.clamp(target_monitor.x, max_x),
            p.y.clamp(target_monitor.y, max_y),
        )
    } else {
        let margin = 28i32;
        (
            (max_x - margin).max(target_monitor.x),
            (max_y - margin - 32).max(target_monitor.y),
        )
    };

    ResolvedPlacement {
        monitor_id: target_monitor.id.clone(),
        x,
        y,
        width,
        height,
        scale,
        relocated,
    }
}

// ---------------------------------------------------------------------------
// Pack Expressions, Manifest & Validation
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct PackExpressionSpec {
    #[serde(default)]
    pub mood: Option<String>,
    #[serde(default)]
    pub emoji: Option<String>,
    #[serde(default)]
    pub caption: Option<String>,
    #[serde(default)]
    pub duration_secs: Option<f64>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct PackManifest {
    #[serde(default = "default_schema_version")]
    pub schema_version: u32,
    #[serde(default = "default_pack_kind")]
    pub kind: String,
    #[serde(default)]
    pub model_file: Option<String>,
    #[serde(default)]
    pub id: String,
    #[serde(default)]
    pub name: String,
    #[serde(default)]
    pub author: String,
    #[serde(default)]
    pub version: String,
    #[serde(default)]
    pub description: String,
    #[serde(default)]
    pub preview: Option<String>,
    #[serde(default)]
    pub expressions: BTreeMap<String, PackExpressionSpec>,
}

fn default_schema_version() -> u32 {
    PACK_SCHEMA_VERSION
}

fn default_pack_kind() -> String {
    PACK_KIND_RIG2D.to_string()
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct CompanionPackSummary {
    pub id: String,
    #[serde(default = "default_pack_kind")]
    pub kind: String,
    #[serde(default)]
    pub model_file: Option<String>,
    pub name: String,
    pub author: String,
    pub version: String,
    pub description: String,
    pub schema_version: u32,
    pub builtin: bool,
    pub preview_file: Option<String>,
    pub layer_count: usize,
    pub total_bytes: usize,
    #[serde(default)]
    pub expressions: BTreeMap<String, PackExpressionSpec>,
}

pub struct ValidatedPack {
    pub summary: CompanionPackSummary,
    pub files: Vec<(String, Vec<u8>)>,
}

pub fn builtin_pack_summary() -> CompanionPackSummary {
    CompanionPackSummary {
        id: DEFAULT_PACK_ID.to_string(),
        kind: PACK_KIND_RIG2D.to_string(),
        model_file: None,
        name: "Playzi Clásica".to_string(),
        author: "Playzi".to_string(),
        version: "1.0.0".to_string(),
        description: "Apariencia predeterminada del rig 2D de Playzi.".to_string(),
        schema_version: PACK_SCHEMA_VERSION,
        builtin: true,
        preview_file: Some("preview.png".to_string()),
        layer_count: 20,
        total_bytes: 0,
        expressions: BTreeMap::new(),
    }
}

pub fn sanitize_pack_id(raw: &str) -> Result<String> {
    let trimmed = raw.trim().to_ascii_lowercase();
    if trimmed.is_empty() || trimmed.len() > 48 {
        return Err(CoreError::Validation(
            "ID de paquete inválido (1 a 48 caracteres)".into(),
        ));
    }
    if trimmed == DEFAULT_PACK_ID {
        return Err(CoreError::Validation(
            "El ID 'default' está reservado para la apariencia predeterminada".into(),
        ));
    }
    if !trimmed
        .chars()
        .all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || c == '-' || c == '_')
    {
        return Err(CoreError::Validation(
            "El ID de paquete solo puede usar letras a-z, dígitos, '-' o '_'".into(),
        ));
    }
    Ok(trimmed)
}

fn slugify_pack_id(raw: &str) -> String {
    let mut out = String::with_capacity(raw.len().min(48));
    for ch in raw.chars() {
        let lower = ch.to_ascii_lowercase();
        if lower.is_ascii_lowercase() || lower.is_ascii_digit() || lower == '-' || lower == '_' {
            out.push(lower);
        } else if lower.is_ascii_whitespace() || lower == '.' {
            if !out.ends_with('-') && !out.is_empty() {
                out.push('-');
            }
        }
        if out.len() >= 48 {
            break;
        }
    }
    let clean = out.trim_matches(|c| c == '-' || c == '_').to_string();
    if clean.is_empty() || clean == DEFAULT_PACK_ID {
        let trimmed = raw.trim();
        if !trimmed.is_empty() && !trimmed.eq_ignore_ascii_case(DEFAULT_PACK_ID) {
            let mut crc = Crc::new();
            crc.update(trimmed.as_bytes());
            format!("pack-{:08x}", crc.sum())
        } else {
            "custom-pack".to_string()
        }
    } else {
        clean
    }
}

/// Validates a relative path inside a companion appearance pack.
/// Rejects traversal, absolute paths, drive letters, control chars, and non-whitelisted extensions.
pub fn validate_rel_pack_path(raw: &str) -> Result<String> {
    validate_rel_pack_path_with_exts(raw, ALLOWED_EXTENSIONS)
}

pub fn validate_rel_live2d_path(raw: &str) -> Result<String> {
    validate_rel_pack_path_with_exts(raw, LIVE2D_ALLOWED_EXTENSIONS)
}

fn validate_rel_pack_path_with_exts(raw: &str, allowed_exts: &[&str]) -> Result<String> {
    if raw.is_empty() {
        return Err(CoreError::Validation("Ruta vacía en paquete".into()));
    }
    if raw.bytes().any(|b| b == 0) || raw.chars().any(char::is_control) {
        return Err(CoreError::Validation(format!(
            "Caracteres inválidos en ruta de paquete: {raw}"
        )));
    }
    if raw.starts_with('/') || raw.starts_with('\\') || raw.contains(':') {
        return Err(CoreError::Validation(format!(
            "Ruta absoluta o con unidad no permitida: {raw}"
        )));
    }

    let normalized = raw.replace('\\', "/");
    let mut parts = Vec::new();
    for seg in normalized.split('/') {
        if seg.is_empty() || seg == "." {
            return Err(CoreError::Validation(format!(
                "Segmento de ruta inválido en paquete: {raw}"
            )));
        }
        if seg == ".." {
            return Err(CoreError::Validation(format!(
                "Path traversal ('..') no permitido: {raw}"
            )));
        }
        parts.push(seg);
    }

    let joined = parts.join("/");
    let ext = joined
        .rsplit_once('.')
        .map(|(_, e)| e.to_ascii_lowercase())
        .unwrap_or_default();
    if !allowed_exts.contains(&ext.as_str()) {
        return Err(CoreError::Validation(format!(
            "Extensión no permitida en paquete: {joined}"
        )));
    }
    Ok(joined)
}

fn extension_of(path: &str) -> &str {
    path.rsplit_once('.').map(|(_, e)| e).unwrap_or("")
}

fn walk_pack_assets(
    base: &Path,
    dir: &Path,
    depth: usize,
    exp_files: &mut Vec<String>,
    motion_files: &mut Vec<String>,
) {
    if depth > 3 {
        return;
    }
    let Ok(entries) = fs::read_dir(dir) else {
        return;
    };
    for entry in entries.flatten() {
        let Ok(ft) = entry.file_type() else {
            continue;
        };
        if ft.is_symlink() {
            continue;
        }
        let name = entry.file_name().to_string_lossy().to_string();
        if name.starts_with('.') {
            continue;
        }
        let path = entry.path();
        if ft.is_dir() {
            walk_pack_assets(base, &path, depth + 1, exp_files, motion_files);
        } else if ft.is_file() {
            let Ok(rel) = path.strip_prefix(base) else {
                continue;
            };
            let rel_str = rel
                .components()
                .filter_map(|c| c.as_os_str().to_str())
                .collect::<Vec<_>>()
                .join("/");
            if rel_str.is_empty() {
                continue;
            }
            let lower = rel_str.to_ascii_lowercase();
            if lower.ends_with(".exp3.json") {
                exp_files.push(rel_str);
            } else if lower.ends_with(".motion3.json") {
                motion_files.push(rel_str);
            }
        }
    }
}

fn strip_live2d_suffix<'a>(rel: &'a str, suffix: &str) -> &'a str {
    let file_name = rel.rsplit('/').next().unwrap_or(rel);
    if file_name.to_ascii_lowercase().ends_with(suffix) {
        let stem_len = file_name.len().saturating_sub(suffix.len());
        &file_name[..stem_len]
    } else {
        file_name
    }
}

fn normalize_rel_slash(raw: &str) -> String {
    raw.trim()
        .replace('\\', "/")
        .trim_start_matches("./")
        .trim_start_matches('/')
        .to_string()
}

struct VtubeMetadata {
    idle_animation: Option<String>,
    hotkey_names: HashMap<String, String>,
    hotkey_actions: HashMap<String, String>,
}

fn read_vtube_metadata(pack_dir: &Path) -> VtubeMetadata {
    let mut idle_animation: Option<String> = None;
    let mut hotkey_names = HashMap::new();
    let mut hotkey_actions = HashMap::new();

    let Ok(entries) = fs::read_dir(pack_dir) else {
        return VtubeMetadata {
            idle_animation,
            hotkey_names,
            hotkey_actions,
        };
    };
    let mut vtube_paths: Vec<PathBuf> = entries
        .flatten()
        .filter_map(|e| {
            let ft = e.file_type().ok()?;
            if !ft.is_file() {
                return None;
            }
            let name = e.file_name().to_string_lossy().to_string();
            if name.to_ascii_lowercase().ends_with(".vtube.json") {
                Some(e.path())
            } else {
                None
            }
        })
        .collect();
    vtube_paths.sort();

    if let Some(vtube_path) = vtube_paths.first()
        && let Ok(bytes) = fs::read(vtube_path)
        && let Ok(val) = serde_json::from_slice::<Value>(&bytes)
    {
        idle_animation = val
            .get("FileReferences")
            .and_then(|r| r.get("IdleAnimation"))
            .and_then(Value::as_str)
            .map(normalize_rel_slash)
            .filter(|s| !s.is_empty());

        if let Some(hotkeys) = val.get("Hotkeys").and_then(Value::as_array) {
            for hk in hotkeys {
                let file = hk
                    .get("File")
                    .and_then(Value::as_str)
                    .map(normalize_rel_slash)
                    .unwrap_or_default();
                if file.is_empty() {
                    continue;
                }
                let key = file.to_ascii_lowercase();
                if let Some(name) = hk
                    .get("Name")
                    .and_then(Value::as_str)
                    .map(str::trim)
                    .filter(|s| !s.is_empty())
                {
                    hotkey_names
                        .entry(key.clone())
                        .or_insert_with(|| name.to_string());
                }
                if let Some(action) = hk
                    .get("Action")
                    .and_then(Value::as_str)
                    .map(str::trim)
                    .filter(|s| !s.is_empty())
                {
                    hotkey_actions.entry(key).or_insert_with(|| action.to_string());
                }
            }
        }
    }

    VtubeMetadata {
        idle_animation,
        hotkey_names,
        hotkey_actions,
    }
}

struct Cdi3Metadata {
    groups: HashMap<String, String>,
    params: HashMap<String, (String, String)>,
}

fn read_cdi3_metadata(pack_dir: &Path) -> Cdi3Metadata {
    let mut groups = HashMap::new();
    let mut params = HashMap::new();

    let Ok(entries) = fs::read_dir(pack_dir) else {
        return Cdi3Metadata { groups, params };
    };
    let mut cdi_paths: Vec<PathBuf> = entries
        .flatten()
        .filter_map(|e| {
            let ft = e.file_type().ok()?;
            if !ft.is_file() {
                return None;
            }
            let name = e.file_name().to_string_lossy().to_string();
            if name.to_ascii_lowercase().ends_with(".cdi3.json") {
                Some(e.path())
            } else {
                None
            }
        })
        .collect();
    cdi_paths.sort();

    if let Some(cdi_path) = cdi_paths.first()
        && let Ok(bytes) = fs::read(cdi_path)
        && let Ok(val) = serde_json::from_slice::<Value>(&bytes)
    {
        if let Some(group_arr) = val.get("ParameterGroups").and_then(Value::as_array) {
            for g in group_arr {
                if let (Some(id), Some(name)) = (
                    g.get("Id").and_then(Value::as_str).map(str::trim),
                    g.get("Name").and_then(Value::as_str).map(str::trim),
                ) && !id.is_empty()
                {
                    groups.insert(id.to_string(), name.to_string());
                }
            }
        }
        if let Some(param_arr) = val.get("Parameters").and_then(Value::as_array) {
            for p in param_arr {
                let id = p.get("Id").and_then(Value::as_str).unwrap_or("").trim();
                if id.is_empty() {
                    continue;
                }
                let group_id = p
                    .get("GroupId")
                    .and_then(Value::as_str)
                    .unwrap_or("")
                    .trim()
                    .to_string();
                let name = p
                    .get("Name")
                    .and_then(Value::as_str)
                    .unwrap_or("")
                    .trim()
                    .to_string();
                params.insert(id.to_string(), (group_id, name));
            }
        }
    }

    Cdi3Metadata { groups, params }
}

fn contains_any(haystack: &str, needles: &[&str]) -> bool {
    needles.iter().any(|n| haystack.contains(n))
}

fn is_outfit_param(id_lower: &str, display_lower: &str) -> bool {
    contains_any(
        id_lower,
        &[
            "schooluniform",
            "uniform",
            "outfit",
            "costume",
            "cloth",
            "dress",
            "coat",
            "jacket",
            "glasses",
            "hat",
            "yifu",
            "huanzhuang",
        ],
    ) || contains_any(
        display_lower,
        &[
            "school uniform",
            "uniform",
            "outfit",
            "costume",
            "dress",
            "coat",
            "jacket",
            "glasses",
            "衣服",
            "制服",
            "服装",
            "外套",
            "眼镜",
            "帽子",
        ],
    )
}

fn is_utility_param(id_lower: &str, display_lower: &str) -> bool {
    contains_any(
        id_lower,
        &["watermark", "copyright", "credit", "debug", "guide"],
    ) || contains_any(
        display_lower,
        &["watermark", "copyright", "credit", "水印"],
    )
}

fn is_pose_param(group_lower: &str, id_lower: &str, display_lower: &str) -> bool {
    contains_any(
        group_lower,
        &["pose", "arm", "hand", "body", "姿势", "动作", "手"],
    ) || id_lower.contains("pose")
        || id_lower.contains("armshidden")
        || id_lower.contains("armhidden")
        || contains_any(
            display_lower,
            &["pose", "arms hidden", "hand on chest", "open arms", "姿势", "手臂"],
        )
}

fn is_prop_param(group_lower: &str, id_lower: &str, display_lower: &str) -> bool {
    contains_any(
        group_lower,
        &["tool", "prop", "item", "weapon", "object", "acc", "道具", "工具", "武器"],
    ) || contains_any(
        id_lower,
        &[
            "axe",
            "baton",
            "baseballbat",
            "crowbar",
            "hammer",
            "hoe",
            "knife",
            "pliers",
            "saw",
            "scissors",
            "shovel",
            "wrench",
            "magicstaff",
            "staff",
            "pinkpaint",
            "umbrella",
        ],
    ) || contains_any(
        display_lower,
        &[
            "axe",
            "baton",
            "baseball bat",
            "crowbar",
            "hammer",
            "hoe",
            "knife",
            "pliers",
            "saw",
            "scissors",
            "shovel",
            "wrench",
            "magic staff",
            "staff",
            "pink paint",
            "umbrella",
            "伞",
            "道具",
            "武器",
        ],
    )
}

fn is_prop_name(name_lower: &str) -> bool {
    contains_any(
        name_lower,
        &[
            "axe",
            "baseball bat",
            "baton",
            "crowbar",
            "hammer",
            "hoe",
            "knife",
            "pliers",
            "saw",
            "scissors",
            "shovel",
            "wrench",
            "staff",
            "paint",
            "behind back",
            "umbrella",
            "伞",
            "qizi",
            "baozhen",
            "zhentou",
        ],
    )
}

fn humanize_spanish_label(raw_text: &str, fallback_stem: &str) -> String {
    let t = raw_text.to_ascii_lowercase();
    let raw = raw_text;

    let mapped: Option<&str> = if t.contains("side blush") || t.contains("sideblush") {
        Some("sonrojo suave")
    } else if t.contains("blush") || raw.contains("害羞") || raw.contains("脸红") || raw.contains("赤面") {
        Some("sonrojo")
    } else if t.contains("squinny") || t.contains("squint") || raw.contains("><") {
        Some("ojos felices ><")
    } else if t.contains("fanged smile") || t.contains("fangedsmile") {
        Some("sonrisa traviesa")
    } else if t.contains("wide mouth") || t.contains("widemouth") {
        Some("sorpresa")
    } else if t.contains("star") || raw.contains("星") {
        Some("ojos con estrellas")
    } else if t.contains("sweat") || t.contains("han") && t.contains("drop") {
        Some("nerviosa / sudor")
    } else if t.contains("gloom") {
        Some("desánimo / sombra")
    } else if t.contains("tears") || raw.contains("落泪") {
        Some("ojos llorosos")
    } else if t.contains("crying") || t.contains("cry") || raw.contains("哭") {
        Some("llorando")
    } else if t.contains("dead eye") || t.contains("deadeyes") {
        Some("ojos apagados")
    } else if t.contains("white eye") || raw.contains("白眼") {
        Some("ojos en blanco")
    } else if raw.contains("黑脸") {
        Some("cara sombría")
    } else if raw.contains("慌张") {
        Some("sorprendida / nerviosa")
    } else if raw.contains("伞关闭") {
        Some("cerrar paraguas")
    } else if t.contains("angry") || raw.contains("怒") || raw.contains("生气") {
        Some("enojada")
    } else if t.contains("happy") || t.contains("smile") || raw.contains("笑") {
        Some("feliz")
    } else if t.contains("wink") {
        Some("guiño")
    } else if t.contains("hand on chest") {
        Some("mano en el pecho")
    } else if t.contains("open arms") {
        Some("brazos abiertos")
    } else if t.contains("school uniform") {
        Some("uniforme escolar")
    } else if t.contains("uniform magic eyes") {
        Some("ojos mágicos (uniforme)")
    } else if t.contains("hold staff") {
        Some("sostener bastón")
    } else if t.contains("overhead staff") {
        Some("alzar bastón")
    } else if t.contains("staff (upside down)") {
        Some("bastón invertido")
    } else if t.contains("item behind back") {
        Some("objeto detrás")
    } else if t.contains("pink paint") {
        Some("pintura rosa")
    } else if t.contains("watermark") {
        Some("marca de agua")
    } else if t.contains("yandere") {
        Some("mirada intensa")
    } else if t.contains("haoqi") {
        Some("curiosa")
    } else if t.contains("keshui") {
        Some("con sueño")
    } else if t.contains("yaotou") {
        Some("negar con la cabeza")
    } else if t.contains("linghun") {
        Some("efecto espíritu")
    } else if t.contains("baozhen") || t.contains("zhentou") {
        Some("almohada / cojín")
    } else if t.contains("qizi") {
        Some("banderín")
    } else if t.contains("chibang") {
        Some("alas (reposo)")
    } else {
        None
    };

    if let Some(lbl) = mapped {
        return lbl.to_string();
    }
    fallback_stem.replace(['_', '-'], " ").trim().to_string()
}

fn infer_expression_traits(name_search_lower: &str, active_params: &[Value]) -> Vec<&'static str> {
    let mut haystack = name_search_lower.to_string();
    for p in active_params {
        if let Some(id) = p.get("id").and_then(Value::as_str) {
            haystack.push(' ');
            haystack.push_str(&id.to_ascii_lowercase());
        }
    }
    let has_any = |needles: &[&str]| needles.iter().any(|n| haystack.contains(n));
    let mut traits = Vec::new();
    if has_any(&["gloom", "shadow", "dark", "黑脸", "kuro", "depress", "shock_shadow", "sombra"]) {
        traits.push("gloom");
    }
    if has_any(&["sweat", "drop", "慌张", "nervous", "ase", "sudor"]) {
        traits.push("sweat");
    }
    if has_any(&["blush", "tere", "cheek", "shy", "害羞", "side blush", "sonroj"]) {
        traits.push("blush");
    }
    if has_any(&["star", "sparkle", "kira", "magic eyes", "estrell"]) {
        traits.push("star_eyes");
    }
    if has_any(&["dead", "blank", "white eyes", "白眼", "empty", "void"]) {
        traits.push("dead_eyes");
    }
    if has_any(&["tear", "cry", "哭", "sad", "lagrim", "llor"]) {
        traits.push("tears");
    }
    if has_any(&["squinny", "smile", "happy", "wink", "joy", "feliz"]) {
        traits.push("happy_eyes");
    }
    if has_any(&["fang", "smug", "mischief", "colmill"]) {
        traits.push("fang");
    }
    if has_any(&["wide mouth", "shock", "gasp", "open mouth"]) {
        traits.push("wide_mouth");
    }
    if has_any(&["angry", "anger", "mad", "enoj", "enfad"]) {
        traits.push("angry");
    }
    traits
}

pub fn inspect_live2d_pack_catalog(pack_dir: &Path) -> Value {
    let vtube = read_vtube_metadata(pack_dir);
    let cdi3 = read_cdi3_metadata(pack_dir);

    let mut exp_files = Vec::new();
    let mut motion_files = Vec::new();
    walk_pack_assets(pack_dir, pack_dir, 0, &mut exp_files, &mut motion_files);
    exp_files.sort();
    motion_files.sort();

    let mut expressions = Vec::new();
    for rel in exp_files {
        let stem = strip_live2d_suffix(&rel, ".exp3.json").to_string();
        let rel_lower = rel.to_ascii_lowercase();
        let hotkey_name = vtube.hotkey_names.get(&rel_lower).cloned();
        let hotkey_action = vtube.hotkey_actions.get(&rel_lower).cloned();

        let full_path = pack_dir.join(&rel);
        let mut active_params: Vec<Value> = Vec::new();
        let mut has_utility = false;
        let mut has_outfit = false;
        let mut has_pose = false;
        let mut has_prop = false;
        let mut has_face_like = false;
        let mut search_parts = vec![stem.clone()];
        if let Some(ref hk) = hotkey_name {
            search_parts.push(hk.clone());
        }

        if let Ok(bytes) = fs::read(&full_path)
            && let Ok(val) = serde_json::from_slice::<Value>(&bytes)
            && let Some(params) = val.get("Parameters").and_then(Value::as_array)
        {
            for p in params {
                let id = p.get("Id").and_then(Value::as_str).unwrap_or("").trim();
                if id.is_empty() {
                    continue;
                }
                let blend = p.get("Blend").and_then(Value::as_str).unwrap_or("Add").trim();
                let value = p.get("Value").and_then(Value::as_f64).unwrap_or(0.0);
                let is_active = if blend.eq_ignore_ascii_case("Multiply") {
                    (value - 1.0).abs() > 1e-4
                } else {
                    value.abs() > 1e-4
                };
                if !is_active {
                    continue;
                }
                active_params.push(json!({
                    "id": id,
                    "value": value,
                    "blend": blend,
                }));

                let id_lower = id.to_ascii_lowercase();
                let (group_id, display_name) = cdi3
                    .params
                    .get(id)
                    .map(|(g, n)| (g.as_str(), n.as_str()))
                    .unwrap_or(("", ""));
                let group_name = cdi3
                    .groups
                    .get(group_id)
                    .map(String::as_str)
                    .unwrap_or(group_id);
                let group_lower = group_name.to_ascii_lowercase();
                let display_lower = display_name.to_ascii_lowercase();
                if !display_name.is_empty() && active_params.len() <= 3 {
                    search_parts.push(display_name.to_string());
                }

                if is_utility_param(&id_lower, &display_lower) {
                    has_utility = true;
                } else if is_outfit_param(&id_lower, &display_lower) {
                    has_outfit = true;
                } else if is_prop_param(&group_lower, &id_lower, &display_lower) {
                    has_prop = true;
                } else if is_pose_param(&group_lower, &id_lower, &display_lower) {
                    has_pose = true;
                } else {
                    has_face_like = true;
                }
            }
        }

        let name_search = search_parts.join(" ");
        let name_lower = name_search.to_ascii_lowercase();

        let category = if has_utility && !has_face_like && !has_pose && !has_prop && !has_outfit
            || name_lower.contains("watermark")
        {
            "utility"
        } else if has_prop || is_prop_name(&name_lower) {
            "prop"
        } else if has_pose {
            "pose"
        } else if has_outfit && !has_face_like {
            "outfit"
        } else {
            "face"
        };

        let mut side_effects = Vec::new();
        if has_outfit && category != "outfit" {
            side_effects.push("outfit");
        }

        let usage_policy = if category == "utility" {
            "hidden"
        } else if category == "pose"
            || category == "prop"
            || category == "outfit"
            || !side_effects.is_empty()
            || name_lower.contains("yandere")
        {
            "on_request"
        } else {
            "auto"
        };

        let label = humanize_spanish_label(&name_search, &stem);
        let traits = infer_expression_traits(&name_lower, &active_params);
        let mut entry = json!({
            "name": stem,
            "file": rel,
            "category": category,
            "usagePolicy": usage_policy,
            "label": label,
            "traits": traits,
            "sideEffects": side_effects,
            "params": active_params,
        });
        if let Some(hk) = hotkey_name {
            entry["hotkeyName"] = Value::String(hk);
        }
        if let Some(ha) = hotkey_action {
            entry["hotkeyAction"] = Value::String(ha);
        }
        expressions.push(entry);
    }

    let idle_lower = vtube
        .idle_animation
        .as_deref()
        .map(|s| s.to_ascii_lowercase());
    let mut motions = Vec::new();
    for rel in motion_files {
        let stem = strip_live2d_suffix(&rel, ".motion3.json").to_string();
        let rel_lower = rel.to_ascii_lowercase();
        let is_idle = idle_lower
            .as_deref()
            .is_some_and(|i| i == rel_lower)
            || stem.eq_ignore_ascii_case("idle");
        let group = if is_idle {
            "Idle".to_string()
        } else {
            stem.clone()
        };
        let mut duration: Option<f64> = None;
        let mut r#loop = false;
        let full_path = pack_dir.join(&rel);
        if let Ok(bytes) = fs::read(&full_path)
            && let Ok(val) = serde_json::from_slice::<Value>(&bytes)
            && let Some(meta) = val.get("Meta")
        {
            duration = meta.get("Duration").and_then(Value::as_f64);
            r#loop = meta.get("Loop").and_then(Value::as_bool).unwrap_or(false);
        }
        let label = humanize_spanish_label(&stem, &stem);
        let mut entry = json!({
            "name": stem,
            "file": rel,
            "group": group,
            "isIdle": is_idle,
            "loop": r#loop,
            "label": label,
        });
        if let Some(d) = duration {
            entry["duration"] = json!(d);
        }
        if let Some(ha) = vtube.hotkey_actions.get(&rel_lower) {
            entry["hotkeyAction"] = Value::String(ha.clone());
        }
        motions.push(entry);
    }

    json!({
        "version": 1,
        "idleAnimation": vtube.idle_animation,
        "expressions": expressions,
        "motions": motions,
    })
}

pub fn enrich_model3_json_for_pack(pack_dir: &Path, raw_bytes: &[u8]) -> Option<Vec<u8>> {
    let mut val: Value = serde_json::from_slice(raw_bytes).ok()?;
    let vtube = read_vtube_metadata(pack_dir);
    let catalog = inspect_live2d_pack_catalog(pack_dir);
    let file_refs = val.get_mut("FileReferences")?.as_object_mut()?;

    let mut exp_files = Vec::new();
    let mut motion_files = Vec::new();
    walk_pack_assets(pack_dir, pack_dir, 0, &mut exp_files, &mut motion_files);
    exp_files.sort();
    motion_files.sort();

    let mut changed = false;

    if !exp_files.is_empty() {
        let expr_arr = match file_refs.get_mut("Expressions").and_then(Value::as_array_mut) {
            Some(arr) => arr,
            None => {
                file_refs.insert("Expressions".to_string(), serde_json::json!([]));
                file_refs.get_mut("Expressions")?.as_array_mut()?
            }
        };
        let mut existing: HashSet<String> = expr_arr
            .iter()
            .filter_map(|v| v.get("File").and_then(Value::as_str))
            .map(|s| s.replace('\\', "/").to_ascii_lowercase())
            .collect();
        for rel in exp_files {
            let key = rel.to_ascii_lowercase();
            if existing.contains(&key) {
                continue;
            }
            let stem = strip_live2d_suffix(&rel, ".exp3.json");
            expr_arr.push(serde_json::json!({ "Name": stem, "File": rel }));
            existing.insert(key);
            changed = true;
        }
    }

    if !motion_files.is_empty() {
        let idle_lower = vtube
            .idle_animation
            .as_deref()
            .map(|s| s.to_ascii_lowercase());
        let motions_obj = match file_refs.get_mut("Motions").and_then(Value::as_object_mut) {
            Some(obj) => obj,
            None => {
                file_refs.insert("Motions".to_string(), serde_json::json!({}));
                file_refs.get_mut("Motions")?.as_object_mut()?
            }
        };
        let mut existing: HashSet<String> = motions_obj
            .values()
            .filter_map(Value::as_array)
            .flat_map(|arr| arr.iter())
            .filter_map(|v| v.get("File").and_then(Value::as_str))
            .map(|s| s.replace('\\', "/").to_ascii_lowercase())
            .collect();
        for rel in motion_files {
            let key = rel.to_ascii_lowercase();
            if existing.contains(&key) {
                continue;
            }
            let group_name = if idle_lower.as_deref().is_some_and(|i| i == key) {
                "Idle"
            } else {
                strip_live2d_suffix(&rel, ".motion3.json")
            };
            let group_arr = motions_obj
                .entry(group_name.to_string())
                .or_insert_with(|| serde_json::json!([]));
            if let Some(arr) = group_arr.as_array_mut() {
                arr.push(serde_json::json!({ "File": rel }));
                existing.insert(key);
                changed = true;
            }
        }
    }

    if let Some(root_obj) = val.as_object_mut()
        && root_obj.get("PlayziCatalog") != Some(&catalog)
    {
        root_obj.insert("PlayziCatalog".to_string(), catalog);
        changed = true;
    }

    if changed {
        serde_json::to_vec(&val).ok()
    } else {
        None
    }
}

pub fn content_type_for_pack_file(path: &str) -> &'static str {
    match extension_of(path).to_ascii_lowercase().as_str() {
        "png" => "image/png",
        "webp" => "image/webp",
        "jpg" | "jpeg" => "image/jpeg",
        "json" => "application/json; charset=utf-8",
        "js" => "application/javascript; charset=utf-8",
        "moc3" => "application/octet-stream",
        "wav" => "audio/wav",
        "mp3" => "audio/mpeg",
        "ogg" => "audio/ogg",
        _ => "application/octet-stream",
    }
}

/// Pure-Rust image header validator for PNG, WebP, and JPEG.
pub fn validate_image_bytes(ext: &str, bytes: &[u8], max_dim: u32) -> Result<(u32, u32)> {
    let (w, h) = match ext.to_ascii_lowercase().as_str() {
        "png" => parse_png_dimensions(bytes)?,
        "webp" => parse_webp_dimensions(bytes)?,
        "jpg" | "jpeg" => parse_jpeg_dimensions(bytes)?,
        other => {
            return Err(CoreError::Validation(format!(
                "Formato de imagen no soportado: {other}"
            )));
        }
    };
    if w == 0 || h == 0 {
        return Err(CoreError::Validation("Dimensiones de imagen inválidas (0)".into()));
    }
    if w > max_dim || h > max_dim {
        return Err(CoreError::Validation(format!(
            "Imagen excede dimensiones máximas ({w}x{h} > {max_dim}px)"
        )));
    }
    Ok((w, h))
}

fn parse_png_dimensions(bytes: &[u8]) -> Result<(u32, u32)> {
    const PNG_SIG: &[u8; 8] = b"\x89PNG\r\n\x1a\n";
    if bytes.len() < 24 || &bytes[0..8] != PNG_SIG {
        return Err(CoreError::Validation("Archivo PNG inválido o corrupto".into()));
    }
    let chunk_len = u32::from_be_bytes([bytes[8], bytes[9], bytes[10], bytes[11]]);
    if chunk_len < 13 || &bytes[12..16] != b"IHDR" {
        return Err(CoreError::Validation("Cabecera IHDR de PNG inválida".into()));
    }
    let w = u32::from_be_bytes([bytes[16], bytes[17], bytes[18], bytes[19]]);
    let h = u32::from_be_bytes([bytes[20], bytes[21], bytes[22], bytes[23]]);
    Ok((w, h))
}

fn parse_webp_dimensions(bytes: &[u8]) -> Result<(u32, u32)> {
    if bytes.len() < 20 || &bytes[0..4] != b"RIFF" || &bytes[8..12] != b"WEBP" {
        return Err(CoreError::Validation("Archivo WebP inválido o corrupto".into()));
    }
    let chunk_tag = &bytes[12..16];
    let chunk_size = u32::from_le_bytes([bytes[16], bytes[17], bytes[18], bytes[19]]) as usize;
    let payload = bytes
        .get(20..)
        .ok_or_else(|| CoreError::Validation("Datos WebP truncados".into()))?;
    if payload.len() < chunk_size.min(10) {
        return Err(CoreError::Validation("Chunk WebP truncado".into()));
    }

    match chunk_tag {
        b"VP8X" => {
            if payload.len() < 10 {
                return Err(CoreError::Validation("Chunk VP8X truncado".into()));
            }
            let w = 1 + (payload[4] as u32 | ((payload[5] as u32) << 8) | ((payload[6] as u32) << 16));
            let h = 1 + (payload[7] as u32 | ((payload[8] as u32) << 8) | ((payload[9] as u32) << 16));
            Ok((w, h))
        }
        b"VP8L" => {
            if payload.len() < 5 || payload[0] != 0x2f {
                return Err(CoreError::Validation("Chunk VP8L inválido".into()));
            }
            let bits = u32::from_le_bytes([payload[1], payload[2], payload[3], payload[4]]);
            let w = (bits & 0x3fff) + 1;
            let h = ((bits >> 14) & 0x3fff) + 1;
            Ok((w, h))
        }
        b"VP8 " => {
            if payload.len() < 10 {
                return Err(CoreError::Validation("Chunk VP8 truncado".into()));
            }
            if payload[0] & 1 != 0 || payload[3..6] != [0x9d, 0x01, 0x2a] {
                return Err(CoreError::Validation("Cabecera VP8 inválida".into()));
            }
            let w = (u16::from_le_bytes([payload[6], payload[7]]) & 0x3fff) as u32;
            let h = (u16::from_le_bytes([payload[8], payload[9]]) & 0x3fff) as u32;
            Ok((w, h))
        }
        _ => Err(CoreError::Validation("Subformato WebP no reconocido".into())),
    }
}

fn parse_jpeg_dimensions(bytes: &[u8]) -> Result<(u32, u32)> {
    if bytes.len() < 4 || bytes[0] != 0xff || bytes[1] != 0xd8 {
        return Err(CoreError::Validation("Archivo JPEG inválido o corrupto".into()));
    }
    let mut i = 2usize;
    while i + 3 < bytes.len() {
        while i < bytes.len() && bytes[i] != 0xff {
            i += 1;
        }
        while i < bytes.len() && bytes[i] == 0xff {
            i += 1;
        }
        if i >= bytes.len() {
            break;
        }
        let marker = bytes[i];
        i += 1;
        if marker == 0xd9 || marker == 0xda {
            break;
        }
        if (0xd0..=0xd7).contains(&marker) || marker == 0x01 {
            continue;
        }
        if i + 1 >= bytes.len() {
            break;
        }
        let seg_len = u16::from_be_bytes([bytes[i], bytes[i + 1]]) as usize;
        if seg_len < 2 || i + seg_len > bytes.len() {
            return Err(CoreError::Validation("Segmento JPEG truncado".into()));
        }
        let is_sof = matches!(
            marker,
            0xc0 | 0xc1 | 0xc2 | 0xc3 | 0xc5 | 0xc6 | 0xc7 | 0xc9 | 0xca | 0xcb | 0xcd | 0xce | 0xcf
        );
        if is_sof {
            if seg_len < 7 {
                return Err(CoreError::Validation("Cabecera SOF de JPEG inválida".into()));
            }
            let h = u16::from_be_bytes([bytes[i + 3], bytes[i + 4]]) as u32;
            let w = u16::from_be_bytes([bytes[i + 5], bytes[i + 6]]) as u32;
            return Ok((w, h));
        }
        i += seg_len;
    }
    Err(CoreError::Validation("No se encontraron dimensiones válidas en JPEG".into()))
}

fn sanitize_expressions(
    raw: BTreeMap<String, PackExpressionSpec>,
) -> BTreeMap<String, PackExpressionSpec> {
    let mut out = BTreeMap::new();
    for (event, spec) in raw {
        let key = event.trim().to_ascii_lowercase();
        if !ALLOWED_EXPRESSION_EVENTS.contains(&key.as_str()) {
            continue;
        }
        let mood = spec
            .mood
            .map(|m| m.trim().to_ascii_lowercase())
            .filter(|m| ALLOWED_MOODS.contains(&m.as_str()));
        let emoji = spec
            .emoji
            .map(|e| e.trim().chars().take(8).collect::<String>())
            .filter(|e| !e.is_empty());
        let caption = spec
            .caption
            .map(|c| c.trim().chars().take(96).collect::<String>())
            .filter(|c| !c.is_empty());
        let duration_secs = spec
            .duration_secs
            .filter(|d| d.is_finite() && *d >= 0.3 && *d <= 6.0);
        out.insert(
            key,
            PackExpressionSpec {
                mood,
                emoji,
                caption,
                duration_secs,
            },
        );
    }
    out
}

fn is_model3_json_path(path: &str) -> bool {
    path.to_ascii_lowercase().ends_with(".model3.json")
}

fn strip_single_wrapper_folder(raw_entries: Vec<(String, Vec<u8>)>) -> Vec<(String, Vec<u8>)> {
    if raw_entries
        .iter()
        .any(|(p, _)| p.eq_ignore_ascii_case("rig.json") || (!p.contains('/') && is_model3_json_path(p)))
    {
        return raw_entries;
    }
    let Some(first_dir) = raw_entries
        .first()
        .and_then(|(p, _)| p.split_once('/').map(|(d, _)| d.to_string()))
    else {
        return raw_entries;
    };
    let prefix = format!("{first_dir}/");
    let all_under = raw_entries.iter().all(|(p, _)| p.starts_with(&prefix));
    let has_root_entry = raw_entries.iter().any(|(p, _)| {
        let rest = p.strip_prefix(&prefix).unwrap_or("");
        rest.eq_ignore_ascii_case("rig.json") || (!rest.contains('/') && is_model3_json_path(rest))
    });
    if all_under && has_root_entry {
        raw_entries
            .into_iter()
            .map(|(p, data)| (p[prefix.len()..].to_string(), data))
            .collect()
    } else {
        raw_entries
    }
}

pub fn validate_pack_entries(
    raw_entries: Vec<(String, Vec<u8>)>,
    preferred_id: Option<&str>,
    limits: PackLimits,
) -> Result<ValidatedPack> {
    if raw_entries.is_empty() {
        return Err(CoreError::Validation("El paquete está vacío".into()));
    }
    if raw_entries.len() > limits.max_entry_count {
        return Err(CoreError::Validation(format!(
            "El paquete excede el máximo de archivos ({} > {})",
            raw_entries.len(),
            limits.max_entry_count
        )));
    }

    // Validate raw paths first (prevents traversal hiding behind wrapper stripping).
    let mut prechecked = Vec::with_capacity(raw_entries.len());
    for (raw_path, bytes) in raw_entries {
        let clean = validate_rel_pack_path(&raw_path)?;
        prechecked.push((clean, bytes));
    }

    let entries = strip_single_wrapper_folder(prechecked);

    let mut seen_lower = HashSet::new();
    let mut file_map: HashMap<String, Vec<u8>> = HashMap::new();
    let mut total_bytes: usize = 0;

    for (path, bytes) in entries {
        if bytes.len() > limits.max_single_file_bytes {
            return Err(CoreError::Validation(format!(
                "Archivo '{path}' excede el límite individual ({} > {} bytes)",
                bytes.len(),
                limits.max_single_file_bytes
            )));
        }
        total_bytes = total_bytes
            .checked_add(bytes.len())
            .ok_or_else(|| CoreError::Validation("Desbordamiento de tamaño del paquete".into()))?;
        if total_bytes > limits.max_uncompressed_total_bytes {
            return Err(CoreError::Validation(format!(
                "El paquete descomprimido excede el límite ({total_bytes} > {} bytes)",
                limits.max_uncompressed_total_bytes
            )));
        }
        let lower = path.to_ascii_lowercase();
        if !seen_lower.insert(lower) {
            return Err(CoreError::Validation(format!(
                "Archivo duplicado en paquete: {path}"
            )));
        }
        let ext = extension_of(&path).to_ascii_lowercase();
        if ext == "png" || ext == "webp" {
            validate_image_bytes(&ext, &bytes, limits.max_image_dimension)?;
        } else if ext == "json" {
            let text = std::str::from_utf8(&bytes).map_err(|_| {
                CoreError::Validation(format!("Archivo JSON no es UTF-8 válido: {path}"))
            })?;
            let _: Value = serde_json::from_str(text).map_err(|e| {
                CoreError::Validation(format!("JSON inválido en '{path}': {e}"))
            })?;
        }
        file_map.insert(path, bytes);
    }

    let rig_bytes = file_map
        .get("rig.json")
        .ok_or_else(|| CoreError::Validation("Falta 'rig.json' en la raíz del paquete".into()))?;
    let rig: Value = serde_json::from_slice(rig_bytes)
        .map_err(|e| CoreError::Validation(format!("rig.json inválido: {e}")))?;
    let rig_obj = rig
        .as_object()
        .ok_or_else(|| CoreError::Validation("rig.json debe ser un objeto JSON".into()))?;
    if !rig_obj.get("version").is_some_and(Value::is_number) {
        return Err(CoreError::Validation(
            "rig.json requiere un campo numérico 'version'".into(),
        ));
    }

    let pivots = rig_obj
        .get("pivots")
        .and_then(Value::as_object)
        .ok_or_else(|| CoreError::Validation("rig.json requiere el objeto 'pivots'".into()))?;
    for pivot_name in REQUIRED_PIVOTS {
        let valid_pair = pivots
            .get(*pivot_name)
            .and_then(Value::as_array)
            .is_some_and(|arr| {
                arr.len() == 2
                    && arr[0].as_f64().is_some_and(f64::is_finite)
                    && arr[1].as_f64().is_some_and(f64::is_finite)
            });
        if !valid_pair {
            return Err(CoreError::Validation(format!(
                "rig.json requiere pivote válido [x, y] para '{pivot_name}'"
            )));
        }
    }

    let layers = rig_obj
        .get("layers")
        .and_then(Value::as_object)
        .ok_or_else(|| CoreError::Validation("rig.json requiere el objeto 'layers'".into()))?;
    if layers.is_empty() {
        return Err(CoreError::Validation(
            "rig.json debe definir al menos una capa en 'layers'".into(),
        ));
    }
    let mut fallback_preview: Option<String> = None;
    for (layer_id, layer_meta) in layers {
        let raw_file = layer_meta
            .get("file")
            .and_then(Value::as_str)
            .ok_or_else(|| {
                CoreError::Validation(format!("La capa '{layer_id}' no tiene campo 'file'"))
            })?;
        let clean_file = validate_rel_pack_path(raw_file)?;
        let ext = extension_of(&clean_file).to_ascii_lowercase();
        if ext != "png" && ext != "webp" {
            return Err(CoreError::Validation(format!(
                "La capa '{layer_id}' debe ser una imagen .png o .webp"
            )));
        }
        if !file_map.contains_key(&clean_file) {
            return Err(CoreError::Validation(format!(
                "La capa '{layer_id}' referencia un archivo faltante: {clean_file}"
            )));
        }
        if fallback_preview.is_none() || layer_id == "head_base" {
            fallback_preview = Some(clean_file);
        }
    }

    let manifest = if let Some(m_bytes) = file_map.get("manifest.json") {
        let parsed: PackManifest = serde_json::from_slice(m_bytes)
            .map_err(|e| CoreError::Validation(format!("manifest.json inválido: {e}")))?;
        if parsed.schema_version != PACK_SCHEMA_VERSION {
            return Err(CoreError::Validation(format!(
                "schemaVersion no soportado en manifest.json ({}, esperado {PACK_SCHEMA_VERSION})",
                parsed.schema_version
            )));
        }
        if let Some(prev) = parsed.preview.as_deref().filter(|s| !s.trim().is_empty()) {
            let clean_prev = validate_rel_pack_path(prev)?;
            if !file_map.contains_key(&clean_prev) {
                return Err(CoreError::Validation(format!(
                    "manifest.json referencia preview faltante: {clean_prev}"
                )));
            }
        }
        parsed
    } else {
        PackManifest {
            schema_version: PACK_SCHEMA_VERSION,
            kind: PACK_KIND_RIG2D.to_string(),
            model_file: None,
            id: String::new(),
            name: String::new(),
            author: String::new(),
            version: "1.0.0".to_string(),
            description: String::new(),
            preview: None,
            expressions: BTreeMap::new(),
        }
    };

    let candidate_id = preferred_id
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .or_else(|| (!manifest.id.trim().is_empty()).then_some(manifest.id.trim()))
        .or_else(|| (!manifest.name.trim().is_empty()).then_some(manifest.name.trim()))
        .unwrap_or("custom-pack");

    let pack_id = match preferred_id.map(str::trim).filter(|s| !s.is_empty()) {
        Some(explicit) => sanitize_pack_id(explicit)?,
        None => slugify_pack_id(candidate_id),
    };

    let name = if manifest.name.trim().is_empty() {
        pack_id.clone()
    } else {
        manifest.name.trim().chars().take(64).collect()
    };
    let author: String = manifest.author.trim().chars().take(64).collect();
    let version = if manifest.version.trim().is_empty() {
        "1.0.0".to_string()
    } else {
        manifest.version.trim().chars().take(24).collect()
    };
    let description: String = manifest.description.trim().chars().take(240).collect();
    let preview_file = manifest
        .preview
        .as_deref()
        .and_then(|p| validate_rel_pack_path(p).ok())
        .filter(|p| file_map.contains_key(p))
        .or(fallback_preview);
    let expressions = sanitize_expressions(manifest.expressions);

    let canonical_manifest = PackManifest {
        schema_version: PACK_SCHEMA_VERSION,
        kind: PACK_KIND_RIG2D.to_string(),
        model_file: None,
        id: pack_id.clone(),
        name: name.clone(),
        author: author.clone(),
        version: version.clone(),
        description: description.clone(),
        preview: preview_file.clone(),
        expressions: expressions.clone(),
    };
    let manifest_bytes = serde_json::to_vec_pretty(&canonical_manifest)?;
    file_map.insert("manifest.json".to_string(), manifest_bytes);

    let mut files: Vec<(String, Vec<u8>)> = file_map.into_iter().collect();
    files.sort_by(|a, b| a.0.cmp(&b.0));

    Ok(ValidatedPack {
        summary: CompanionPackSummary {
            id: pack_id,
            kind: PACK_KIND_RIG2D.to_string(),
            model_file: None,
            name,
            author,
            version,
            description,
            schema_version: PACK_SCHEMA_VERSION,
            builtin: false,
            preview_file,
            layer_count: layers.len(),
            total_bytes,
            expressions,
        },
        files,
    })
}

pub fn validate_live2d_pack_entries(
    raw_entries: Vec<(String, Vec<u8>)>,
    preferred_id: Option<&str>,
    limits: PackLimits,
) -> Result<ValidatedPack> {
    if raw_entries.is_empty() {
        return Err(CoreError::Validation("El paquete Live2D está vacío".into()));
    }
    if raw_entries.len() > limits.max_entry_count {
        return Err(CoreError::Validation(format!(
            "El paquete Live2D excede el máximo de archivos ({} > {})",
            raw_entries.len(),
            limits.max_entry_count
        )));
    }

    let mut prechecked = Vec::with_capacity(raw_entries.len());
    for (raw_path, bytes) in raw_entries {
        let clean = validate_rel_live2d_path(&raw_path)?;
        prechecked.push((clean, bytes));
    }

    let entries = strip_single_wrapper_folder(prechecked);

    let mut seen_lower = HashSet::new();
    let mut file_map: HashMap<String, Vec<u8>> = HashMap::new();
    let mut total_bytes: usize = 0;

    for (path, bytes) in entries {
        if bytes.len() > limits.max_single_file_bytes {
            return Err(CoreError::Validation(format!(
                "Archivo '{path}' excede el límite individual ({} > {} bytes)",
                bytes.len(),
                limits.max_single_file_bytes
            )));
        }
        total_bytes = total_bytes
            .checked_add(bytes.len())
            .ok_or_else(|| CoreError::Validation("Desbordamiento de tamaño del paquete".into()))?;
        if total_bytes > limits.max_uncompressed_total_bytes {
            return Err(CoreError::Validation(format!(
                "El paquete Live2D descomprimido excede el límite ({total_bytes} > {} bytes)",
                limits.max_uncompressed_total_bytes
            )));
        }
        let lower = path.to_ascii_lowercase();
        if !seen_lower.insert(lower) {
            return Err(CoreError::Validation(format!(
                "Archivo duplicado en paquete: {path}"
            )));
        }
        let ext = extension_of(&path).to_ascii_lowercase();
        if ext == "png" || ext == "webp" || ext == "jpg" || ext == "jpeg" {
            validate_image_bytes(&ext, &bytes, limits.max_image_dimension)?;
        } else if ext == "json" {
            let text = std::str::from_utf8(&bytes).map_err(|_| {
                CoreError::Validation(format!("Archivo JSON no es UTF-8 válido: {path}"))
            })?;
            let _: Value = serde_json::from_str(text).map_err(|e| {
                CoreError::Validation(format!("JSON inválido en '{path}': {e}"))
            })?;
        } else if ext == "moc3" {
            if bytes.len() < 4 || &bytes[0..4] != b"MOC3" {
                return Err(CoreError::Validation(format!(
                    "Archivo .moc3 inválido o corrupto: {path}"
                )));
            }
        }
        file_map.insert(path, bytes);
    }

    let mut root_models: Vec<String> = file_map
        .keys()
        .filter(|p| !p.contains('/') && is_model3_json_path(p))
        .cloned()
        .collect();
    root_models.sort();
    let model_file = root_models.into_iter().next().ok_or_else(|| {
        CoreError::Validation("Falta '*.model3.json' en la raíz del paquete Live2D".into())
    })?;

    let model_json: Value = serde_json::from_slice(&file_map[&model_file])
        .map_err(|e| CoreError::Validation(format!("{model_file} inválido: {e}")))?;
    let file_refs = model_json
        .get("FileReferences")
        .and_then(Value::as_object)
        .ok_or_else(|| {
            CoreError::Validation(format!("{model_file} requiere el objeto 'FileReferences'"))
        })?;

    let moc_raw = file_refs
        .get("Moc")
        .and_then(Value::as_str)
        .ok_or_else(|| CoreError::Validation(format!("{model_file} requiere 'FileReferences.Moc'")))?;
    let moc_clean = validate_rel_live2d_path(moc_raw)?;
    if !moc_clean.to_ascii_lowercase().ends_with(".moc3") || !file_map.contains_key(&moc_clean) {
        return Err(CoreError::Validation(format!(
            "Falta el archivo .moc3 referenciado por {model_file}: {moc_clean}"
        )));
    }

    let textures = file_refs
        .get("Textures")
        .and_then(Value::as_array)
        .ok_or_else(|| {
            CoreError::Validation(format!("{model_file} requiere 'FileReferences.Textures'"))
        })?;
    if textures.is_empty() {
        return Err(CoreError::Validation(format!(
            "{model_file} debe definir al menos una textura en 'FileReferences.Textures'"
        )));
    }
    let mut texture_count = 0usize;
    for tex in textures {
        let tex_raw = tex.as_str().ok_or_else(|| {
            CoreError::Validation(format!("Textura inválida en {model_file}"))
        })?;
        let tex_clean = validate_rel_live2d_path(tex_raw)?;
        let ext = extension_of(&tex_clean).to_ascii_lowercase();
        if ext != "png" && ext != "webp" {
            return Err(CoreError::Validation(format!(
                "La textura '{tex_clean}' debe ser .png o .webp"
            )));
        }
        if !file_map.contains_key(&tex_clean) {
            return Err(CoreError::Validation(format!(
                "Textura faltante referenciada por {model_file}: {tex_clean}"
            )));
        }
        texture_count += 1;
    }

    let model_stem = model_file
        .strip_suffix(".model3.json")
        .or_else(|| model_file.strip_suffix(".MODEL3.JSON"))
        .unwrap_or(&model_file)
        .trim()
        .to_string();

    let manifest = if let Some(m_bytes) = file_map.get("manifest.json") {
        let parsed: PackManifest = serde_json::from_slice(m_bytes)
            .map_err(|e| CoreError::Validation(format!("manifest.json inválido: {e}")))?;
        if parsed.schema_version != PACK_SCHEMA_VERSION {
            return Err(CoreError::Validation(format!(
                "schemaVersion no soportado en manifest.json ({}, esperado {PACK_SCHEMA_VERSION})",
                parsed.schema_version
            )));
        }
        parsed
    } else {
        PackManifest {
            schema_version: PACK_SCHEMA_VERSION,
            kind: PACK_KIND_LIVE2D.to_string(),
            model_file: Some(model_file.clone()),
            id: String::new(),
            name: model_stem.clone(),
            author: "Live2D".to_string(),
            version: "1.0.0".to_string(),
            description: "Modelo Live2D Cubism 4/5".to_string(),
            preview: None,
            expressions: BTreeMap::new(),
        }
    };

    let candidate_id = preferred_id
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .or_else(|| (!manifest.id.trim().is_empty()).then_some(manifest.id.trim()))
        .or_else(|| (!manifest.name.trim().is_empty()).then_some(manifest.name.trim()))
        .or_else(|| (!model_stem.is_empty()).then_some(model_stem.as_str()))
        .unwrap_or("live2d-pack");

    let pack_id = match preferred_id.map(str::trim).filter(|s| !s.is_empty()) {
        Some(explicit) => sanitize_pack_id(explicit)?,
        None => slugify_pack_id(candidate_id),
    };

    let name = if manifest.name.trim().is_empty() {
        if !model_stem.is_empty() {
            model_stem.chars().take(64).collect()
        } else {
            pack_id.clone()
        }
    } else {
        manifest.name.trim().chars().take(64).collect()
    };
    let author: String = if manifest.author.trim().is_empty() {
        "Live2D".to_string()
    } else {
        manifest.author.trim().chars().take(64).collect()
    };
    let version = if manifest.version.trim().is_empty() {
        "1.0.0".to_string()
    } else {
        manifest.version.trim().chars().take(24).collect()
    };
    let description: String = manifest.description.trim().chars().take(240).collect();

    let vtube_icon = file_map
        .iter()
        .find(|(k, _)| !k.contains('/') && k.to_ascii_lowercase().ends_with(".vtube.json"))
        .and_then(|(_, b)| serde_json::from_slice::<Value>(b).ok())
        .and_then(|v| {
            v.get("FileReferences")
                .and_then(|r| r.get("Icon"))
                .and_then(Value::as_str)
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .and_then(|p| validate_rel_live2d_path(p).ok())
        })
        .filter(|p| file_map.contains_key(p));

    let auto_preview = vtube_icon.or_else(|| {
        const CANDIDATES: &[&str] = &[
            "preview.png",
            "preview.webp",
            "preview.jpg",
            "preview.jpeg",
            "icon.png",
            "icon.webp",
            "icon.jpg",
            "icon.jpeg",
        ];
        for cand in CANDIDATES {
            if let Some(found) = file_map.keys().find(|k| k.eq_ignore_ascii_case(cand)) {
                return Some(found.clone());
            }
        }
        None
    });
    let preview_file = manifest
        .preview
        .as_deref()
        .and_then(|p| validate_rel_live2d_path(p).ok())
        .filter(|p| file_map.contains_key(p))
        .or(auto_preview);
    let expressions = sanitize_expressions(manifest.expressions);

    let canonical_manifest = PackManifest {
        schema_version: PACK_SCHEMA_VERSION,
        kind: PACK_KIND_LIVE2D.to_string(),
        model_file: Some(model_file.clone()),
        id: pack_id.clone(),
        name: name.clone(),
        author: author.clone(),
        version: version.clone(),
        description: description.clone(),
        preview: preview_file.clone(),
        expressions: expressions.clone(),
    };
    let manifest_bytes = serde_json::to_vec_pretty(&canonical_manifest)?;
    file_map.insert("manifest.json".to_string(), manifest_bytes);

    let mut files: Vec<(String, Vec<u8>)> = file_map.into_iter().collect();
    files.sort_by(|a, b| a.0.cmp(&b.0));

    Ok(ValidatedPack {
        summary: CompanionPackSummary {
            id: pack_id,
            kind: PACK_KIND_LIVE2D.to_string(),
            model_file: Some(model_file),
            name,
            author,
            version,
            description,
            schema_version: PACK_SCHEMA_VERSION,
            builtin: false,
            preview_file,
            layer_count: texture_count,
            total_bytes,
            expressions,
        },
        files,
    })
}

// ---------------------------------------------------------------------------
// Bounded PKZIP Reader / Writer (uses already-resolved flate2 crate)
// ---------------------------------------------------------------------------

fn read_u16_le(bytes: &[u8], off: usize) -> Option<u16> {
    Some(u16::from_le_bytes([*bytes.get(off)?, *bytes.get(off + 1)?]))
}

fn read_u32_le(bytes: &[u8], off: usize) -> Option<u32> {
    Some(u32::from_le_bytes([
        *bytes.get(off)?,
        *bytes.get(off + 1)?,
        *bytes.get(off + 2)?,
        *bytes.get(off + 3)?,
    ]))
}

fn find_eocd(data: &[u8]) -> Option<usize> {
    if data.len() < 22 {
        return None;
    }
    let min_pos = data.len().saturating_sub(22 + u16::MAX as usize);
    for i in (min_pos..=data.len() - 22).rev() {
        if read_u32_le(data, i) == Some(0x0605_4b50) {
            let comment_len = read_u16_le(data, i + 20)? as usize;
            if i + 22 + comment_len == data.len() {
                return Some(i);
            }
        }
    }
    None
}

fn zip_looks_like_live2d(zip_bytes: &[u8]) -> bool {
    let Some(eocd) = find_eocd(zip_bytes) else {
        return false;
    };
    let entry_count = read_u16_le(zip_bytes, eocd + 10).unwrap_or(0) as usize;
    let cd_size = read_u32_le(zip_bytes, eocd + 12).unwrap_or(0) as usize;
    let cd_offset = read_u32_le(zip_bytes, eocd + 16).unwrap_or(0) as usize;
    let Some(cd_end) = cd_offset.checked_add(cd_size).filter(|e| *e <= zip_bytes.len()) else {
        return false;
    };
    let mut pos = cd_offset;
    for _ in 0..entry_count {
        if pos + 46 > cd_end || read_u32_le(zip_bytes, pos) != Some(0x0201_4b50) {
            return false;
        }
        let name_len = read_u16_le(zip_bytes, pos + 28).unwrap_or(0) as usize;
        let extra_len = read_u16_le(zip_bytes, pos + 30).unwrap_or(0) as usize;
        let comment_len = read_u16_le(zip_bytes, pos + 32).unwrap_or(0) as usize;
        let name_start = pos + 46;
        let Some(name_end) = name_start.checked_add(name_len).filter(|e| *e <= cd_end) else {
            return false;
        };
        if let Ok(name) = std::str::from_utf8(&zip_bytes[name_start..name_end]) {
            if is_model3_json_path(name) {
                return true;
            }
        }
        let Some(next) = name_end
            .checked_add(extra_len)
            .and_then(|v| v.checked_add(comment_len))
            .filter(|e| *e <= cd_end)
        else {
            return false;
        };
        pos = next;
    }
    false
}

pub fn read_zip_entries_bounded(
    zip_bytes: &[u8],
    limits: PackLimits,
) -> Result<Vec<(String, Vec<u8>)>> {
    read_zip_entries_with_options(zip_bytes, limits, ALLOWED_EXTENSIONS, false)
}

fn read_zip_entries_with_options(
    zip_bytes: &[u8],
    limits: PackLimits,
    allowed_exts: &[&str],
    skip_unrecognized: bool,
) -> Result<Vec<(String, Vec<u8>)>> {
    if zip_bytes.len() > limits.max_zip_archive_bytes {
        return Err(CoreError::Validation(format!(
            "El ZIP excede el límite permitido ({} > {} bytes)",
            zip_bytes.len(),
            limits.max_zip_archive_bytes
        )));
    }
    let eocd = find_eocd(zip_bytes)
        .ok_or_else(|| CoreError::Validation("Archivo ZIP inválido o truncado".into()))?;
    let disk_no = read_u16_le(zip_bytes, eocd + 4).unwrap_or(1);
    let cd_disk = read_u16_le(zip_bytes, eocd + 6).unwrap_or(1);
    let entry_count = read_u16_le(zip_bytes, eocd + 10).unwrap_or(0) as usize;
    let cd_size = read_u32_le(zip_bytes, eocd + 12).unwrap_or(0) as usize;
    let cd_offset = read_u32_le(zip_bytes, eocd + 16).unwrap_or(0) as usize;

    if disk_no != 0 || cd_disk != 0 {
        return Err(CoreError::Validation(
            "ZIP multiparte no soportado".into(),
        ));
    }
    if entry_count > limits.max_entry_count.saturating_mul(2) {
        return Err(CoreError::Validation(
            "Demasiadas entradas en el archivo ZIP".into(),
        ));
    }
    let cd_end = cd_offset
        .checked_add(cd_size)
        .filter(|e| *e <= zip_bytes.len())
        .ok_or_else(|| CoreError::Validation("Directorio central ZIP inválido".into()))?;

    let mut pos = cd_offset;
    let mut out = Vec::new();
    let mut cumulative: usize = 0;

    for _ in 0..entry_count {
        if pos + 46 > cd_end || read_u32_le(zip_bytes, pos) != Some(0x0201_4b50) {
            return Err(CoreError::Validation("Entrada de directorio central ZIP corrupta".into()));
        }
        let flags = read_u16_le(zip_bytes, pos + 8).unwrap_or(0);
        let method = read_u16_le(zip_bytes, pos + 10).unwrap_or(99);
        let expected_crc = read_u32_le(zip_bytes, pos + 16).unwrap_or(0);
        let comp_size = read_u32_le(zip_bytes, pos + 20).unwrap_or(0) as usize;
        let name_len = read_u16_le(zip_bytes, pos + 28).unwrap_or(0) as usize;
        let extra_len = read_u16_le(zip_bytes, pos + 30).unwrap_or(0) as usize;
        let comment_len = read_u16_le(zip_bytes, pos + 32).unwrap_or(0) as usize;
        let local_offset = read_u32_le(zip_bytes, pos + 42).unwrap_or(0) as usize;

        let name_start = pos + 46;
        let name_end = name_start
            .checked_add(name_len)
            .filter(|e| *e <= cd_end)
            .ok_or_else(|| CoreError::Validation("Nombre de archivo ZIP truncado".into()))?;
        let raw_name_bytes = &zip_bytes[name_start..name_end];

        pos = name_end
            .checked_add(extra_len)
            .and_then(|v| v.checked_add(comment_len))
            .filter(|e| *e <= cd_end)
            .ok_or_else(|| CoreError::Validation("Metadatos ZIP truncados".into()))?;

        let name = match std::str::from_utf8(raw_name_bytes) {
            Ok(s) => s.to_string(),
            Err(_) if skip_unrecognized => continue,
            Err(_) => {
                return Err(CoreError::Validation(
                    "Nombre de archivo ZIP no es UTF-8".into(),
                ));
            }
        };

        if name.ends_with('/') || name.ends_with('\\') {
            continue;
        }
        if flags & 1 != 0 {
            return Err(CoreError::Validation(format!(
                "Archivo ZIP cifrado no soportado: {name}"
            )));
        }

        // Validate path early before allocating/decompressing.
        let clean_name = match validate_rel_pack_path_with_exts(&name, allowed_exts) {
            Ok(clean) => clean,
            Err(err) if skip_unrecognized => {
                // Still reject traversal or absolute paths, only skip harmless extra extensions.
                if name.starts_with('/')
                    || name.starts_with('\\')
                    || name.contains(':')
                    || name.replace('\\', "/").split('/').any(|s| s == "..")
                {
                    return Err(err);
                }
                continue;
            }
            Err(err) => return Err(err),
        };
        if out.len() >= limits.max_entry_count {
            return Err(CoreError::Validation(format!(
                "El paquete excede el máximo de archivos ({})",
                limits.max_entry_count
            )));
        }

        if local_offset + 30 > zip_bytes.len()
            || read_u32_le(zip_bytes, local_offset) != Some(0x0403_4b50)
        {
            return Err(CoreError::Validation(format!(
                "Cabecera local ZIP inválida para '{clean_name}'"
            )));
        }
        let local_name_len = read_u16_le(zip_bytes, local_offset + 26).unwrap_or(0) as usize;
        let local_extra_len = read_u16_le(zip_bytes, local_offset + 28).unwrap_or(0) as usize;
        let data_start = local_offset
            .checked_add(30)
            .and_then(|v| v.checked_add(local_name_len))
            .and_then(|v| v.checked_add(local_extra_len))
            .ok_or_else(|| CoreError::Validation("Offset de datos ZIP inválido".into()))?;
        let data_end = data_start
            .checked_add(comp_size)
            .filter(|e| *e <= zip_bytes.len())
            .ok_or_else(|| CoreError::Validation("Datos comprimidos ZIP truncados".into()))?;
        let comp_slice = &zip_bytes[data_start..data_end];

        let remaining_total = limits.max_uncompressed_total_bytes.saturating_sub(cumulative);
        let entry_cap = limits.max_single_file_bytes.min(remaining_total);

        let mut decoded = Vec::new();
        match method {
            0 => {
                if comp_slice.len() > entry_cap {
                    return Err(CoreError::Validation(format!(
                        "Archivo '{clean_name}' excede el límite descomprimido"
                    )));
                }
                decoded.extend_from_slice(comp_slice);
            }
            8 => {
                let mut decoder = DeflateDecoder::new(comp_slice).take((entry_cap as u64) + 1);
                decoder.read_to_end(&mut decoded).map_err(|e| {
                    CoreError::Validation(format!("Error al descomprimir '{clean_name}': {e}"))
                })?;
                if decoded.len() > entry_cap {
                    return Err(CoreError::Validation(format!(
                        "Archivo '{clean_name}' excede el límite descomprimido permitido"
                    )));
                }
            }
            other => {
                return Err(CoreError::Validation(format!(
                    "Método de compresión ZIP no soportado ({other}) en '{clean_name}'"
                )));
            }
        }

        let mut crc = Crc::new();
        crc.update(&decoded);
        if crc.sum() != expected_crc {
            return Err(CoreError::Validation(format!(
                "CRC-32 inválido en '{clean_name}'"
            )));
        }

        cumulative = cumulative
            .checked_add(decoded.len())
            .ok_or_else(|| CoreError::Validation("Desbordamiento de tamaño ZIP".into()))?;
        out.push((clean_name, decoded));
    }

    Ok(out)
}

pub fn write_zip_entries(entries: &[(String, Vec<u8>)]) -> Result<Vec<u8>> {
    let mut out = Vec::new();
    let mut central = Vec::new();
    let mut count: u16 = 0;

    for (name, data) in entries {
        let name_bytes = name.as_bytes();
        let name_len = u16::try_from(name_bytes.len())
            .map_err(|_| CoreError::Validation("Nombre de archivo demasiado largo".into()))?;
        let uncomp_len = u32::try_from(data.len())
            .map_err(|_| CoreError::Validation("Archivo demasiado grande para ZIP".into()))?;

        let mut crc_hasher = Crc::new();
        crc_hasher.update(data);
        let crc = crc_hasher.sum();

        let compress = extension_of(name).eq_ignore_ascii_case("json");
        let (method, payload): (u16, Vec<u8>) = if compress {
            let mut enc = DeflateEncoder::new(Vec::new(), Compression::default());
            enc.write_all(data)?;
            (8, enc.finish()?)
        } else {
            (0, data.clone())
        };
        let comp_len = u32::try_from(payload.len())
            .map_err(|_| CoreError::Validation("Entrada comprimida demasiado grande".into()))?;

        let local_offset = u32::try_from(out.len())
            .map_err(|_| CoreError::Validation("ZIP excede límite de 32 bits".into()))?;

        // Local file header
        out.extend_from_slice(&0x0403_4b50u32.to_le_bytes());
        out.extend_from_slice(&20u16.to_le_bytes()); // version needed
        out.extend_from_slice(&0u16.to_le_bytes()); // flags
        out.extend_from_slice(&method.to_le_bytes());
        out.extend_from_slice(&0u16.to_le_bytes()); // mod time
        out.extend_from_slice(&0u16.to_le_bytes()); // mod date
        out.extend_from_slice(&crc.to_le_bytes());
        out.extend_from_slice(&comp_len.to_le_bytes());
        out.extend_from_slice(&uncomp_len.to_le_bytes());
        out.extend_from_slice(&name_len.to_le_bytes());
        out.extend_from_slice(&0u16.to_le_bytes()); // extra len
        out.extend_from_slice(name_bytes);
        out.extend_from_slice(&payload);

        // Central directory header
        central.extend_from_slice(&0x0201_4b50u32.to_le_bytes());
        central.extend_from_slice(&20u16.to_le_bytes()); // version made by
        central.extend_from_slice(&20u16.to_le_bytes()); // version needed
        central.extend_from_slice(&0u16.to_le_bytes()); // flags
        central.extend_from_slice(&method.to_le_bytes());
        central.extend_from_slice(&0u16.to_le_bytes()); // mod time
        central.extend_from_slice(&0u16.to_le_bytes()); // mod date
        central.extend_from_slice(&crc.to_le_bytes());
        central.extend_from_slice(&comp_len.to_le_bytes());
        central.extend_from_slice(&uncomp_len.to_le_bytes());
        central.extend_from_slice(&name_len.to_le_bytes());
        central.extend_from_slice(&0u16.to_le_bytes()); // extra len
        central.extend_from_slice(&0u16.to_le_bytes()); // comment len
        central.extend_from_slice(&0u16.to_le_bytes()); // disk number
        central.extend_from_slice(&0u16.to_le_bytes()); // internal attrs
        central.extend_from_slice(&0u32.to_le_bytes()); // external attrs
        central.extend_from_slice(&local_offset.to_le_bytes());
        central.extend_from_slice(name_bytes);

        count = count
            .checked_add(1)
            .ok_or_else(|| CoreError::Validation("Demasiadas entradas ZIP".into()))?;
    }

    let cd_offset = u32::try_from(out.len())
        .map_err(|_| CoreError::Validation("ZIP excede límite de 32 bits".into()))?;
    let cd_size = u32::try_from(central.len())
        .map_err(|_| CoreError::Validation("Directorio central demasiado grande".into()))?;
    out.extend_from_slice(&central);

    // End of central directory
    out.extend_from_slice(&0x0605_4b50u32.to_le_bytes());
    out.extend_from_slice(&0u16.to_le_bytes());
    out.extend_from_slice(&0u16.to_le_bytes());
    out.extend_from_slice(&count.to_le_bytes());
    out.extend_from_slice(&count.to_le_bytes());
    out.extend_from_slice(&cd_size.to_le_bytes());
    out.extend_from_slice(&cd_offset.to_le_bytes());
    out.extend_from_slice(&0u16.to_le_bytes());

    Ok(out)
}

// ---------------------------------------------------------------------------
// Pack Filesystem Operations
// ---------------------------------------------------------------------------

pub fn packs_root_dir(data_dir: &Path) -> PathBuf {
    data_dir.join(COMPANION_PACKS_DIR)
}

fn write_validated_pack(data_dir: &Path, pack: ValidatedPack) -> Result<CompanionPackSummary> {
    let root = packs_root_dir(data_dir);
    fs::create_dir_all(&root)?;
    let target = root.join(&pack.summary.id);
    let stamp = Local::now().timestamp_millis();
    let stage = root.join(format!(".stage-{}-{stamp}", pack.summary.id));
    if stage.exists() {
        let _ = fs::remove_dir_all(&stage);
    }
    fs::create_dir_all(&stage)?;

    for (rel_path, bytes) in &pack.files {
        let dest = stage.join(rel_path);
        if let Some(parent) = dest.parent() {
            fs::create_dir_all(parent)?;
        }
        fs::write(&dest, bytes)?;
    }

    if target.exists() {
        fs::remove_dir_all(&target)?;
    }
    if let Err(err) = fs::rename(&stage, &target) {
        let _ = fs::remove_dir_all(&stage);
        return Err(err.into());
    }
    Ok(pack.summary)
}

pub fn install_pack_from_zip(
    data_dir: &Path,
    zip_bytes: &[u8],
    preferred_id: Option<&str>,
) -> Result<CompanionPackSummary> {
    if zip_looks_like_live2d(zip_bytes) {
        let limits = PackLimits::live2d();
        let entries =
            read_zip_entries_with_options(zip_bytes, limits, LIVE2D_ALLOWED_EXTENSIONS, true)?;
        let validated = validate_live2d_pack_entries(entries, preferred_id, limits)?;
        return write_validated_pack(data_dir, validated);
    }
    let limits = PackLimits::default();
    let entries = read_zip_entries_bounded(zip_bytes, limits)?;
    let validated = validate_pack_entries(entries, preferred_id, limits)?;
    write_validated_pack(data_dir, validated)
}

fn dir_contains_live2d_model(dir: &Path, depth: usize) -> bool {
    if depth > 2 {
        return false;
    }
    let Ok(rd) = fs::read_dir(dir) else {
        return false;
    };
    let mut subdirs = Vec::new();
    for entry in rd.flatten() {
        let path = entry.path();
        let Ok(meta) = fs::symlink_metadata(&path) else {
            continue;
        };
        if meta.file_type().is_symlink() {
            continue;
        }
        if meta.is_file() {
            let name = entry.file_name().to_string_lossy().to_string();
            if name.eq_ignore_ascii_case("rig.json") && depth == 0 {
                return false;
            }
            if is_model3_json_path(&name) {
                return true;
            }
        } else if meta.is_dir() && depth < 1 {
            subdirs.push(path);
        }
    }
    subdirs
        .into_iter()
        .any(|sub| dir_contains_live2d_model(&sub, depth + 1))
}

fn collect_dir_entries_with_options(
    base: &Path,
    current: &Path,
    limits: PackLimits,
    allowed_exts: &[&str],
    skip_unrecognized: bool,
    out: &mut Vec<(String, Vec<u8>)>,
    total: &mut usize,
) -> Result<()> {
    for entry in fs::read_dir(current)? {
        let entry = entry?;
        let path = entry.path();
        let meta = fs::symlink_metadata(&path)?;
        if meta.file_type().is_symlink() {
            return Err(CoreError::Validation(
                "No se permiten enlaces simbólicos dentro de un paquete".into(),
            ));
        }
        if meta.is_dir() {
            collect_dir_entries_with_options(
                base,
                &path,
                limits,
                allowed_exts,
                skip_unrecognized,
                out,
                total,
            )?;
            continue;
        }
        if !meta.is_file() {
            continue;
        }
        let rel = path
            .strip_prefix(base)
            .map_err(|_| CoreError::Validation("Ruta relativa inválida en directorio".into()))?
            .to_string_lossy()
            .replace('\\', "/");
        let clean = match validate_rel_pack_path_with_exts(&rel, allowed_exts) {
            Ok(c) => c,
            Err(_) if skip_unrecognized => continue,
            Err(err) => return Err(err),
        };
        if out.len() >= limits.max_entry_count {
            return Err(CoreError::Validation(format!(
                "El directorio excede el máximo de archivos ({})",
                limits.max_entry_count
            )));
        }
        let len = meta.len() as usize;
        if len > limits.max_single_file_bytes {
            return Err(CoreError::Validation(format!(
                "Archivo '{clean}' excede el límite individual"
            )));
        }
        *total = total
            .checked_add(len)
            .ok_or_else(|| CoreError::Validation("Desbordamiento de tamaño".into()))?;
        if *total > limits.max_uncompressed_total_bytes {
            return Err(CoreError::Validation(
                "El directorio excede el límite total de bytes permitido".into(),
            ));
        }
        let bytes = fs::read(&path)?;
        out.push((clean, bytes));
    }
    Ok(())
}

pub fn install_pack_from_dir(
    data_dir: &Path,
    source_dir: &Path,
    preferred_id: Option<&str>,
) -> Result<CompanionPackSummary> {
    if !source_dir.is_dir() {
        return Err(CoreError::Validation(
            "La carpeta del paquete no existe".into(),
        ));
    }
    if dir_contains_live2d_model(source_dir, 0) {
        let limits = PackLimits::live2d();
        let mut entries = Vec::new();
        let mut total = 0;
        collect_dir_entries_with_options(
            source_dir,
            source_dir,
            limits,
            LIVE2D_ALLOWED_EXTENSIONS,
            true,
            &mut entries,
            &mut total,
        )?;
        let validated = validate_live2d_pack_entries(entries, preferred_id, limits)?;
        return write_validated_pack(data_dir, validated);
    }
    let limits = PackLimits::default();
    let mut entries = Vec::new();
    let mut total = 0;
    collect_dir_entries_with_options(
        source_dir,
        source_dir,
        limits,
        ALLOWED_EXTENSIONS,
        false,
        &mut entries,
        &mut total,
    )?;
    let validated = validate_pack_entries(entries, preferred_id, limits)?;
    write_validated_pack(data_dir, validated)
}

fn find_root_model3_in_dir(pack_dir: &Path) -> Option<String> {
    let mut found: Vec<String> = fs::read_dir(pack_dir)
        .ok()?
        .flatten()
        .filter_map(|ent| {
            let meta = ent.metadata().ok()?;
            if !meta.is_file() {
                return None;
            }
            let name = ent.file_name().to_string_lossy().to_string();
            is_model3_json_path(&name).then_some(name)
        })
        .collect();
    found.sort();
    found.into_iter().next()
}

fn read_pack_summary_from_dir(pack_dir: &Path, id: &str) -> Option<CompanionPackSummary> {
    let manifest_path = pack_dir.join("manifest.json");
    let rig_path = pack_dir.join("rig.json");
    let root_model = find_root_model3_in_dir(pack_dir);
    let is_live2d = !rig_path.is_file() && root_model.is_some();
    if !rig_path.is_file() && !is_live2d {
        return None;
    }

    let layer_count = if rig_path.is_file() {
        let rig: Value = serde_json::from_slice(&fs::read(&rig_path).ok()?).ok()?;
        rig.get("layers")
            .and_then(Value::as_object)
            .map_or(0, |m| m.len())
    } else if let Some(ref mf) = root_model {
        let model: Value = serde_json::from_slice(&fs::read(pack_dir.join(mf)).ok()?).ok()?;
        model
            .get("FileReferences")
            .and_then(|r| r.get("Textures"))
            .and_then(Value::as_array)
            .map_or(0, |a| a.len())
    } else {
        0
    };

    let manifest: PackManifest = manifest_path
        .is_file()
        .then(|| fs::read(&manifest_path).ok())
        .flatten()
        .and_then(|b| serde_json::from_slice(&b).ok())
        .unwrap_or(PackManifest {
            schema_version: PACK_SCHEMA_VERSION,
            kind: if is_live2d {
                PACK_KIND_LIVE2D.to_string()
            } else {
                PACK_KIND_RIG2D.to_string()
            },
            model_file: root_model.clone(),
            id: id.to_string(),
            name: id.to_string(),
            author: if is_live2d {
                "Live2D".to_string()
            } else {
                String::new()
            },
            version: "1.0.0".to_string(),
            description: String::new(),
            preview: None,
            expressions: BTreeMap::new(),
        });

    let mut total_bytes = 0usize;
    let mut stack = vec![pack_dir.to_path_buf()];
    while let Some(dir) = stack.pop() {
        if let Ok(rd) = fs::read_dir(dir) {
            for ent in rd.flatten() {
                if let Ok(meta) = ent.metadata() {
                    if meta.is_dir() {
                        stack.push(ent.path());
                    } else if meta.is_file() {
                        total_bytes = total_bytes.saturating_add(meta.len() as usize);
                    }
                }
            }
        }
    }

    let kind = if is_live2d || manifest.kind.eq_ignore_ascii_case(PACK_KIND_LIVE2D) {
        PACK_KIND_LIVE2D.to_string()
    } else {
        PACK_KIND_RIG2D.to_string()
    };
    let model_file = if kind == PACK_KIND_LIVE2D {
        manifest.model_file.or(root_model)
    } else {
        None
    };

    let resolved_preview = manifest
        .preview
        .filter(|p| pack_dir.join(p).is_file())
        .or_else(|| {
            const CANDIDATES: &[&str] = &[
                "preview.png",
                "preview.webp",
                "preview.jpg",
                "preview.jpeg",
                "icon.png",
                "icon.webp",
                "icon.jpg",
                "icon.jpeg",
            ];
            CANDIDATES
                .iter()
                .find(|c| pack_dir.join(c).is_file())
                .map(|c| (*c).to_string())
        });

    Some(CompanionPackSummary {
        id: id.to_string(),
        kind,
        model_file,
        name: if manifest.name.trim().is_empty() {
            id.to_string()
        } else {
            manifest.name
        },
        author: manifest.author,
        version: if manifest.version.trim().is_empty() {
            "1.0.0".to_string()
        } else {
            manifest.version
        },
        description: manifest.description,
        schema_version: manifest.schema_version,
        builtin: false,
        preview_file: resolved_preview,
        layer_count,
        total_bytes,
        expressions: sanitize_expressions(manifest.expressions),
    })
}

pub fn list_packs(data_dir: &Path) -> Vec<CompanionPackSummary> {
    let mut packs = vec![builtin_pack_summary()];
    let root = packs_root_dir(data_dir);
    let Ok(rd) = fs::read_dir(&root) else {
        return packs;
    };
    let mut custom = Vec::new();
    for entry in rd.flatten() {
        let name = entry.file_name().to_string_lossy().to_string();
        if name.starts_with('.') || sanitize_pack_id(&name).is_err() {
            continue;
        }
        let path = entry.path();
        if !path.is_dir() {
            continue;
        }
        if let Some(summary) = read_pack_summary_from_dir(&path, &name) {
            custom.push(summary);
        }
    }
    custom.sort_by(|a, b| a.name.to_lowercase().cmp(&b.name.to_lowercase()));
    packs.extend(custom);
    packs
}

pub fn delete_custom_pack(data_dir: &Path, pack_id: &str) -> Result<()> {
    let id = sanitize_pack_id(pack_id)?;
    let target = packs_root_dir(data_dir).join(&id);
    if !target.exists() {
        return Err(CoreError::NotFound(format!("Paquete no encontrado: {id}")));
    }
    fs::remove_dir_all(target)?;
    Ok(())
}

pub fn save_pack_preview_png(data_dir: &Path, pack_id: &str, png_bytes: &[u8]) -> Result<()> {
    const MAX_PREVIEW_BYTES: usize = 2 * 1024 * 1024;
    if png_bytes.is_empty() || png_bytes.len() > MAX_PREVIEW_BYTES {
        return Err(CoreError::Validation(
            "Tamaño inválido para preview.png".into(),
        ));
    }
    validate_image_bytes("png", png_bytes, 1024)?;
    let id = sanitize_pack_id(pack_id)?;
    let pack_dir = packs_root_dir(data_dir).join(&id);
    if !pack_dir.is_dir() {
        return Err(CoreError::NotFound(format!("Paquete no encontrado: {id}")));
    }
    let preview_path = pack_dir.join("preview.png");
    let tmp = pack_dir.join(".preview.png.tmp");
    fs::write(&tmp, png_bytes)?;
    if preview_path.exists() {
        let _ = fs::remove_file(&preview_path);
    }
    if let Err(err) = fs::rename(&tmp, &preview_path) {
        let _ = fs::remove_file(&tmp);
        return Err(err.into());
    }
    let manifest_path = pack_dir.join("manifest.json");
    if manifest_path.is_file()
        && let Ok(raw) = fs::read(&manifest_path)
        && let Ok(mut manifest) = serde_json::from_slice::<PackManifest>(&raw)
    {
        manifest.preview = Some("preview.png".to_string());
        if let Ok(updated) = serde_json::to_vec_pretty(&manifest) {
            let _ = fs::write(&manifest_path, updated);
        }
    }
    Ok(())
}

pub fn resolve_pack_asset_path(data_dir: &Path, pack_id: &str, rel_path: &str) -> Result<PathBuf> {
    let id = sanitize_pack_id(pack_id)?;
    let clean_rel = validate_rel_live2d_path(rel_path)?;
    let pack_dir = packs_root_dir(data_dir).join(&id);
    if !pack_dir.is_dir() {
        return Err(CoreError::NotFound(format!("Paquete no encontrado: {id}")));
    }
    let canon_root = fs::canonicalize(&pack_dir)?;
    let candidate = canon_root.join(&clean_rel);
    let canon_target = fs::canonicalize(&candidate)
        .map_err(|_| CoreError::NotFound(format!("Recurso no encontrado: {clean_rel}")))?;
    if !canon_target.starts_with(&canon_root) || !canon_target.is_file() {
        return Err(CoreError::Validation(
            "Acceso fuera del directorio del paquete denegado".into(),
        ));
    }
    Ok(canon_target)
}

pub fn companion_runtime_dir(data_dir: &Path) -> PathBuf {
    data_dir.join(COMPANION_RUNTIME_DIR)
}

pub fn cubism_core_path(data_dir: &Path) -> PathBuf {
    companion_runtime_dir(data_dir).join(CUBISM_CORE_FILENAME)
}

pub fn cubism_core_status(data_dir: &Path) -> bool {
    let path = cubism_core_path(data_dir);
    fs::metadata(&path).is_ok_and(|m| m.is_file() && m.len() > 1024)
}

pub fn install_cubism_core_bytes(data_dir: &Path, bytes: &[u8]) -> Result<()> {
    if bytes.len() < 1024 || bytes.len() > MAX_CUBISM_CORE_BYTES {
        return Err(CoreError::Validation(
            "Tamaño inválido para live2dcubismcore.min.js".into(),
        ));
    }
    let text = std::str::from_utf8(bytes)
        .map_err(|_| CoreError::Validation("live2dcubismcore.min.js debe ser texto UTF-8".into()))?;
    if !text.contains("Live2DCubismCore") {
        return Err(CoreError::Validation(
            "El archivo no parece ser live2dcubismcore.min.js (falta símbolo Live2DCubismCore)"
                .into(),
        ));
    }
    let dir = companion_runtime_dir(data_dir);
    fs::create_dir_all(&dir)?;
    let target = dir.join(CUBISM_CORE_FILENAME);
    let tmp = dir.join(format!(".{CUBISM_CORE_FILENAME}.tmp"));
    fs::write(&tmp, bytes)?;
    if target.exists() {
        let _ = fs::remove_file(&target);
    }
    if let Err(err) = fs::rename(&tmp, &target) {
        let _ = fs::remove_file(&tmp);
        return Err(err.into());
    }
    Ok(())
}

pub fn resolve_runtime_asset_path(data_dir: &Path, rel_path: &str) -> Result<PathBuf> {
    if rel_path != CUBISM_CORE_FILENAME {
        return Err(CoreError::NotFound(format!(
            "Recurso de runtime no permitido: {rel_path}"
        )));
    }
    let target = cubism_core_path(data_dir);
    if !target.is_file() {
        return Err(CoreError::NotFound(
            "live2dcubismcore.min.js no instalado".into(),
        ));
    }
    Ok(target)
}

pub fn export_pack_to_zip(
    data_dir: &Path,
    builtin_rig_dir: Option<&Path>,
    pack_id: &str,
) -> Result<(String, Vec<u8>)> {
    let is_default = pack_id.trim().eq_ignore_ascii_case(DEFAULT_PACK_ID);
    let (slug, source_dir) = if is_default {
        let dir = builtin_rig_dir.ok_or_else(|| {
            CoreError::NotFound("Recursos del rig predeterminado no disponibles".into())
        })?;
        (DEFAULT_PACK_ID.to_string(), dir.to_path_buf())
    } else {
        let id = sanitize_pack_id(pack_id)?;
        (id.clone(), packs_root_dir(data_dir).join(id))
    };
    if !source_dir.is_dir() {
        return Err(CoreError::NotFound(format!(
            "Paquete no encontrado: {slug}"
        )));
    }
    let is_live2d = !is_default && find_root_model3_in_dir(&source_dir).is_some();
    let limits = if is_live2d {
        PackLimits::live2d()
    } else {
        PackLimits::default()
    };
    let allowed_exts = if is_live2d {
        LIVE2D_ALLOWED_EXTENSIONS
    } else {
        ALLOWED_EXTENSIONS
    };
    let mut entries = Vec::new();
    let mut total = 0usize;
    collect_dir_entries_with_options(
        &source_dir,
        &source_dir,
        limits,
        allowed_exts,
        is_live2d,
        &mut entries,
        &mut total,
    )?;
    if !entries.iter().any(|(p, _)| p == "manifest.json") {
        let summary = builtin_pack_summary();
        let manifest = PackManifest {
            schema_version: PACK_SCHEMA_VERSION,
            kind: PACK_KIND_RIG2D.to_string(),
            model_file: None,
            id: format!("{slug}-export"),
            name: summary.name,
            author: summary.author,
            version: summary.version,
            description: summary.description,
            preview: summary.preview_file,
            expressions: summary.expressions,
        };
        entries.push(("manifest.json".to_string(), serde_json::to_vec_pretty(&manifest)?));
    }
    entries.sort_by(|a, b| a.0.cmp(&b.0));
    let zip = write_zip_entries(&entries)?;
    Ok((format!("{slug}.playzi-companion.zip"), zip))
}

// ---------------------------------------------------------------------------
// Minimal RFC-4648 Base64 codec (no extra dependencies)
// ---------------------------------------------------------------------------

const B64_ALPHABET: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";

pub fn encode_base64(input: &[u8]) -> String {
    let mut out = String::with_capacity((input.len() + 2) / 3 * 4);
    for chunk in input.chunks(3) {
        let b0 = chunk[0] as u32;
        let b1 = if chunk.len() > 1 { chunk[1] as u32 } else { 0 };
        let b2 = if chunk.len() > 2 { chunk[2] as u32 } else { 0 };
        let n = (b0 << 16) | (b1 << 8) | b2;
        out.push(B64_ALPHABET[((n >> 18) & 0x3f) as usize] as char);
        out.push(B64_ALPHABET[((n >> 12) & 0x3f) as usize] as char);
        out.push(if chunk.len() > 1 {
            B64_ALPHABET[((n >> 6) & 0x3f) as usize] as char
        } else {
            '='
        });
        out.push(if chunk.len() > 2 {
            B64_ALPHABET[(n & 0x3f) as usize] as char
        } else {
            '='
        });
    }
    out
}

pub fn decode_base64(input: &str) -> Result<Vec<u8>> {
    fn val(b: u8) -> Option<u8> {
        match b {
            b'A'..=b'Z' => Some(b - b'A'),
            b'a'..=b'z' => Some(b - b'a' + 26),
            b'0'..=b'9' => Some(b - b'0' + 52),
            b'+' => Some(62),
            b'/' => Some(63),
            _ => None,
        }
    }
    let filtered: Vec<u8> = input
        .bytes()
        .filter(|b| !b.is_ascii_whitespace())
        .collect();
    if filtered.is_empty() {
        return Ok(Vec::new());
    }
    if filtered.len() % 4 != 0 {
        return Err(CoreError::Validation("Base64 inválido".into()));
    }
    let mut out = Vec::with_capacity(filtered.len() / 4 * 3);
    for chunk in filtered.chunks_exact(4) {
        let a = val(chunk[0]).ok_or_else(|| CoreError::Validation("Base64 inválido".into()))?;
        let b = val(chunk[1]).ok_or_else(|| CoreError::Validation("Base64 inválido".into()))?;
        out.push((a << 2) | (b >> 4));
        if chunk[2] != b'=' {
            let c = val(chunk[2]).ok_or_else(|| CoreError::Validation("Base64 inválido".into()))?;
            out.push((b << 4) | (c >> 2));
            if chunk[3] != b'=' {
                let d =
                    val(chunk[3]).ok_or_else(|| CoreError::Validation("Base64 inválido".into()))?;
                out.push((c << 6) | d);
            }
        }
    }
    Ok(out)
}

// ---------------------------------------------------------------------------
// Native Audio Rhythm Bridge
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq, Default)]
#[serde(rename_all = "lowercase")]
pub enum AudioLevelMode {
    Bands,
    Energy,
    #[default]
    Idle,
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Default)]
#[serde(rename_all = "camelCase")]
pub struct NativeAudioLevels {
    pub bass: f32,
    pub mid: f32,
    pub high: f32,
    pub energy: f32,
    pub active: bool,
    #[serde(default)]
    pub mode: AudioLevelMode,
}

impl NativeAudioLevels {
    pub fn idle() -> Self {
        Self {
            bass: 0.0,
            mid: 0.0,
            high: 0.0,
            energy: 0.0,
            active: false,
            mode: AudioLevelMode::Idle,
        }
    }

    pub fn energy_only(energy: f32) -> Self {
        let e = if energy.is_finite() {
            energy.clamp(0.0, 1.0)
        } else {
            0.0
        };
        if e < 0.004 {
            return Self::idle();
        }
        Self {
            bass: 0.0,
            mid: 0.0,
            high: 0.0,
            energy: e,
            active: true,
            mode: AudioLevelMode::Energy,
        }
    }
}

/// Computes aggregated bass (<250 Hz), mid (250–3500 Hz), high (>3500 Hz), and energy
/// from interleaved f32 PCM samples using lightweight 1st-order crossover filters.
pub fn analyze_pcm_levels(samples: &[f32], sample_rate: u32, channels: u16) -> NativeAudioLevels {
    let ch = channels.max(1) as usize;
    let sr = sample_rate.max(8000) as f32;
    let frame_count = samples.len() / ch;
    if frame_count == 0 {
        return NativeAudioLevels::idle();
    }

    let dt = 1.0 / sr;
    let rc_low = 1.0 / (2.0 * std::f32::consts::PI * 250.0);
    let rc_mid = 1.0 / (2.0 * std::f32::consts::PI * 3500.0);
    let a_low = dt / (rc_low + dt);
    let a_mid = dt / (rc_mid + dt);

    let mut lp_low = 0.0f32;
    let mut lp_mid = 0.0f32;
    let mut sum_low = 0.0f32;
    let mut sum_mid = 0.0f32;
    let mut sum_high = 0.0f32;
    let mut sum_all = 0.0f32;

    for frame in samples.chunks_exact(ch) {
        let mut mono = 0.0f32;
        for &s in frame {
            if s.is_finite() {
                mono += s;
            }
        }
        mono /= ch as f32;

        lp_low += a_low * (mono - lp_low);
        lp_mid += a_mid * (mono - lp_mid);

        let bass_s = lp_low;
        let mid_s = lp_mid - lp_low;
        let high_s = mono - lp_mid;

        sum_low += bass_s * bass_s;
        sum_mid += mid_s * mid_s;
        sum_high += high_s * high_s;
        sum_all += mono * mono;
    }

    let inv_n = 1.0 / frame_count as f32;
    let rms_all = (sum_all * inv_n).sqrt();
    if rms_all < 0.004 {
        return NativeAudioLevels::idle();
    }

    let bass = ((sum_low * inv_n).sqrt() * 2.6).clamp(0.0, 1.0);
    let mid = ((sum_mid * inv_n).sqrt() * 3.0).clamp(0.0, 1.0);
    let high = ((sum_high * inv_n).sqrt() * 3.8).clamp(0.0, 1.0);
    let energy = (bass * 0.45 + mid * 0.4 + high * 0.15).clamp(0.0, 1.0);

    NativeAudioLevels {
        bass,
        mid,
        high,
        energy,
        active: true,
        mode: AudioLevelMode::Bands,
    }
}

/// Parses an optional `libmpv` `af-metadata/astats` value (or raw dBFS number)
/// into normalized `Energy` mode levels, returning `None` when absent/unparseable.
pub fn parse_mpv_astats_rms_db(raw: &str) -> Option<NativeAudioLevels> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return None;
    }
    let db_str = if let Ok(v) = serde_json::from_str::<Value>(trimmed) {
        v.get("lavfi.astats.Overall.RMS_level")
            .or_else(|| v.get("Overall.RMS_level"))
            .and_then(|x| x.as_str().map(str::to_string).or_else(|| x.as_f64().map(|n| n.to_string())))?
    } else if let Some(idx) = trimmed.find("RMS_level=") {
        let rest = &trimmed[idx + "RMS_level=".len()..];
        rest.split(|c: char| c.is_whitespace() || c == ',' || c == ';')
            .next()?
            .to_string()
    } else {
        trimmed.to_string()
    };

    let clean = db_str.trim().to_ascii_lowercase();
    if clean == "-inf" || clean == "-infinity" {
        return Some(NativeAudioLevels::idle());
    }
    let db: f32 = clean.parse().ok()?;
    if !db.is_finite() {
        return Some(NativeAudioLevels::idle());
    }
    let normalized = ((db + 60.0) / 60.0).clamp(0.0, 1.0);
    Some(NativeAudioLevels::energy_only(normalized))
}

#[cfg(test)]
mod tests {
    use super::*;
    use tempfile::TempDir;

    fn minimal_png(w: u32, h: u32) -> Vec<u8> {
        let mut out = Vec::new();
        out.extend_from_slice(b"\x89PNG\r\n\x1a\n");
        out.extend_from_slice(&13u32.to_be_bytes());
        out.extend_from_slice(b"IHDR");
        out.extend_from_slice(&w.to_be_bytes());
        out.extend_from_slice(&h.to_be_bytes());
        out.extend_from_slice(&[8, 6, 0, 0, 0]);
        out.extend_from_slice(&[0; 4]); // placeholder CRC
        out
    }

    fn minimal_rig_json(layer_file: &str) -> Vec<u8> {
        serde_json::to_vec(&serde_json::json!({
            "version": 4,
            "canvas": [64, 64],
            "pivots": {
                "body": [0.5, 0.9],
                "head": [0.5, 0.45],
                "pigtail_L": [0.3, 0.2],
                "pigtail_R": [0.7, 0.2],
                "eyes": [0.5, 0.35],
                "mouth": [0.5, 0.42]
            },
            "layers": {
                "head_base": { "file": layer_file, "pivot": [0.5, 0.45], "group": "head" }
            }
        }))
        .unwrap()
    }

    fn valid_pack_zip(pack_id: &str) -> Vec<u8> {
        let manifest = serde_json::to_vec(&serde_json::json!({
            "schemaVersion": 1,
            "id": pack_id,
            "name": "Nebula Skin",
            "author": "Playzi Tests",
            "version": "1.2.0",
            "preview": "layers/head.png",
            "expressions": {
                "favorite": { "mood": "hype", "emoji": "★", "caption": "¡Me encanta!", "durationSecs": 2.0 }
            }
        }))
        .unwrap();
        write_zip_entries(&[
            ("manifest.json".into(), manifest),
            ("rig.json".into(), minimal_rig_json("layers/head.png")),
            ("layers/head.png".into(), minimal_png(64, 64)),
        ])
        .unwrap()
    }

    #[test]
    fn rejects_path_traversal_scripts_and_bad_images() {
        for bad in [
            "../evil.png",
            "layers/../../secret.json",
            "/abs/head.png",
            "C:\\Windows\\System32\\a.png",
            "evil.js",
            "payload.exe",
            "index.html",
            "icon.svg",
            "layers/script.mjs",
            "layers/./head.png",
        ] {
            assert!(validate_rel_pack_path(bad).is_err(), "should reject {bad}");
        }
        assert!(validate_image_bytes("png", b"console.log(1)", 2048).is_err());
        assert!(validate_image_bytes("png", &minimal_png(4096, 64), 2048).is_err());
        assert_eq!(
            validate_image_bytes("png", &minimal_png(128, 256), 2048).unwrap(),
            (128, 256)
        );
    }

    #[test]
    fn zip_reader_enforces_uncompressed_limit() {
        let big = vec![b'a'; 1024];
        let zip = write_zip_entries(&[("rig.json".into(), big)]).unwrap();
        let tight = PackLimits {
            max_uncompressed_total_bytes: 256,
            max_single_file_bytes: 256,
            ..Default::default()
        };
        assert!(read_zip_entries_bounded(&zip, tight).is_err());
    }

    #[test]
    fn pack_install_list_resolve_export_and_delete_roundtrip() {
        let dir = TempDir::new().unwrap();
        let zip = valid_pack_zip("nebula-skin");
        let installed = install_pack_from_zip(dir.path(), &zip, None).unwrap();
        assert_eq!(installed.id, "nebula-skin");
        assert_eq!(installed.name, "Nebula Skin");
        assert_eq!(installed.layer_count, 1);

        let packs = list_packs(dir.path());
        assert_eq!(packs.len(), 2);
        assert_eq!(packs[0].id, DEFAULT_PACK_ID);
        assert_eq!(packs[1].id, "nebula-skin");

        let asset = resolve_pack_asset_path(dir.path(), "nebula-skin", "layers/head.png").unwrap();
        assert!(asset.is_file());
        assert!(resolve_pack_asset_path(dir.path(), "nebula-skin", "../rig.json").is_err());

        let (filename, exported) = export_pack_to_zip(dir.path(), None, "nebula-skin").unwrap();
        assert_eq!(filename, "nebula-skin.playzi-companion.zip");
        let reimported = install_pack_from_zip(dir.path(), &exported, Some("nebula-copy")).unwrap();
        assert_eq!(reimported.id, "nebula-copy");

        assert!(delete_custom_pack(dir.path(), "default").is_err());
        delete_custom_pack(dir.path(), "nebula-skin").unwrap();
        delete_custom_pack(dir.path(), "nebula-copy").unwrap();
        assert_eq!(list_packs(dir.path()).len(), 1);
    }

    #[test]
    fn missing_layer_file_is_rejected() {
        let entries = vec![
            ("rig.json".into(), minimal_rig_json("layers/missing.png")),
            ("layers/other.png".into(), minimal_png(32, 32)),
        ];
        assert!(validate_pack_entries(entries, Some("broken"), PackLimits::default()).is_err());
    }

    #[cfg(unix)]
    #[test]
    fn dir_import_rejects_symlinks() {
        let dir = TempDir::new().unwrap();
        let src = TempDir::new().unwrap();
        fs::write(src.path().join("rig.json"), minimal_rig_json("head.png")).unwrap();
        std::os::unix::fs::symlink(src.path().join("rig.json"), src.path().join("head.png"))
            .unwrap();
        assert!(install_pack_from_dir(dir.path(), src.path(), Some("sym")).is_err());
    }

    #[test]
    fn multimonitor_placement_clamps_and_relocates() {
        let monitors = vec![
            MonitorRect {
                id: "mon-primary".into(),
                x: 0,
                y: 0,
                width: 1920,
                height: 1080,
                scale_factor: 1.0,
                is_primary: true,
            },
            MonitorRect {
                id: "mon-right".into(),
                x: 1920,
                y: 0,
                width: 1920,
                height: 1080,
                scale_factor: 1.0,
                is_primary: false,
            },
        ];
        let mut saved = HashMap::new();
        saved.insert(
            "mon-right".into(),
            MonitorPlacement {
                monitor_id: "mon-right".into(),
                x: 5000,
                y: 2000,
                width: 300.0,
                height: 360.0,
                scale: 2.5,
                updated_at: String::new(),
            },
        );
        let clamped = resolve_companion_placement(&monitors, &saved, Some("mon-right"), (276.0, 344.0));
        assert!(!clamped.relocated);
        assert_eq!(clamped.monitor_id, "mon-right");
        assert_eq!(clamped.scale, MAX_COMPANION_SCALE);
        assert!(clamped.x <= 1920 + 1920 - 300);
        assert!(clamped.y <= 1080 - 360);

        let relocated =
            resolve_companion_placement(&monitors[..1], &saved, Some("mon-right"), (276.0, 344.0));
        assert!(relocated.relocated);
        assert_eq!(relocated.monitor_id, "mon-primary");
        assert!(relocated.x >= 0 && relocated.y >= 0);

        let hidpi_monitors = vec![MonitorRect {
            id: "mon-hidpi".into(),
            x: 0,
            y: 0,
            width: 1920,
            height: 1080,
            scale_factor: 1.5,
            is_primary: true,
        }];
        let mut hidpi_saved = HashMap::new();
        hidpi_saved.insert(
            "mon-hidpi".into(),
            MonitorPlacement {
                monitor_id: "mon-hidpi".into(),
                x: 4000,
                y: 3000,
                width: 300.0,
                height: 360.0,
                scale: 1.0,
                updated_at: String::new(),
            },
        );
        let hidpi = resolve_companion_placement(
            &hidpi_monitors,
            &hidpi_saved,
            Some("mon-hidpi"),
            (276.0, 344.0),
        );
        assert_eq!(hidpi.x, 1920 - 450);
        assert_eq!(hidpi.y, 1080 - 540);
    }

    #[test]
    fn audio_analyzer_distinguishes_silence_bass_mid_and_astats() {
        let sr = 48_000u32;
        let silence = vec![0.0f32; 4800];
        let idle = analyze_pcm_levels(&silence, sr, 2);
        assert!(!idle.active);
        assert_eq!(idle.mode, AudioLevelMode::Idle);

        let make_sine = |freq: f32| -> Vec<f32> {
            (0..4800)
                .map(|i| 0.5 * (2.0 * std::f32::consts::PI * freq * (i as f32 / sr as f32)).sin())
                .collect()
        };
        let bass_sig = analyze_pcm_levels(&make_sine(90.0), sr, 1);
        assert!(bass_sig.active);
        assert_eq!(bass_sig.mode, AudioLevelMode::Bands);
        assert!(bass_sig.bass > bass_sig.mid, "expected bass > mid: {bass_sig:?}");

        let mid_sig = analyze_pcm_levels(&make_sine(1200.0), sr, 1);
        assert!(mid_sig.active);
        assert!(mid_sig.mid > mid_sig.bass, "expected mid > bass: {mid_sig:?}");

        let astats = parse_mpv_astats_rms_db(r#"{"lavfi.astats.Overall.RMS_level":"-18.0"}"#).unwrap();
        assert!(astats.active);
        assert_eq!(astats.mode, AudioLevelMode::Energy);
        assert!(astats.energy > 0.6 && astats.energy < 0.8);
        assert!(!parse_mpv_astats_rms_db("-inf").unwrap().active);
        assert!(parse_mpv_astats_rms_db("not-a-number").is_none());
    }

    #[test]
    fn base64_and_settings_persistence_roundtrip() {
        let payload = b"Playzi Companion v2!";
        let enc = encode_base64(payload);
        assert_eq!(decode_base64(&enc).unwrap(), payload);

        let dir = TempDir::new().unwrap();
        let db = PlayziDb::open(dir.path().join("companion.db")).unwrap();
        let mut s = load_companion_settings(&db, DEFAULT_PROFILE_ID);
        assert_eq!(s.active_pack_id, DEFAULT_PACK_ID);
        s.reduced_motion = true;
        s.dj.mode = "explorer".into();
        s.dj.aliases.insert(" Willyrex ".into(), "TheWillyrex".into());
        s.max_fps = 15;
        s.reaction_cooldown_ms = 50; // clamped to 250
        save_companion_settings(&db, &s).unwrap();
        let loaded = load_companion_settings(&db, DEFAULT_PROFILE_ID);
        assert!(loaded.reduced_motion);
        assert_eq!(loaded.dj.mode, "explorer");
        assert_eq!(loaded.dj.aliases["willyrex"], "TheWillyrex");
        assert_eq!(loaded.max_fps, 15);
        assert_eq!(loaded.reaction_cooldown_ms, MIN_REACTION_COOLDOWN_MS);
    }

    #[test]
    fn builtin_pack_uses_root_preview_png() {
        assert_eq!(
            builtin_pack_summary().preview_file,
            Some("preview.png".to_string())
        );
    }

    #[test]
    fn live2d_dir_and_zip_import_handles_unicode_and_extra_files() {
        let dir = TempDir::new().unwrap();
        let src = TempDir::new().unwrap();
        let tex_dir = src.path().join("薇薇安.4096");
        fs::create_dir_all(&tex_dir).unwrap();
        let model3 = serde_json::to_vec(&serde_json::json!({
            "Version": 3,
            "FileReferences": {
                "Moc": "薇薇安.moc3",
                "Textures": ["薇薇安.4096/texture_00.png"],
                "Physics": "薇薇安.physics3.json"
            }
        }))
        .unwrap();
        fs::write(src.path().join("薇薇安.model3.json"), &model3).unwrap();
        fs::write(src.path().join("薇薇安.moc3"), b"MOC3\x04\x00\x00\x00dummy").unwrap();
        fs::write(src.path().join("薇薇安.physics3.json"), b"{}").unwrap();
        fs::write(src.path().join("神秘动画.can3"), b"ignored").unwrap();
        fs::write(src.path().join("readme.txt"), b"ignored").unwrap();
        fs::write(tex_dir.join("texture_00.png"), minimal_png(4096, 4096)).unwrap();

        let installed = install_pack_from_dir(dir.path(), src.path(), None).unwrap();
        assert_eq!(installed.kind, PACK_KIND_LIVE2D);
        assert_eq!(installed.name, "薇薇安");
        assert_eq!(installed.model_file.as_deref(), Some("薇薇安.model3.json"));
        assert!(installed.id.starts_with("pack-"));
        assert_eq!(installed.layer_count, 1);

        let packs = list_packs(dir.path());
        let listed = packs.iter().find(|p| p.id == installed.id).unwrap();
        assert_eq!(listed.kind, PACK_KIND_LIVE2D);
        assert_eq!(listed.model_file.as_deref(), Some("薇薇安.model3.json"));

        let moc_path =
            resolve_pack_asset_path(dir.path(), &installed.id, "薇薇安.moc3").unwrap();
        assert!(moc_path.is_file());
        let tex_path =
            resolve_pack_asset_path(dir.path(), &installed.id, "薇薇安.4096/texture_00.png")
                .unwrap();
        assert!(tex_path.is_file());

        // Roundtrip through ZIP export & re-import
        let (_fname, zip_bytes) = export_pack_to_zip(dir.path(), None, &installed.id).unwrap();
        let reimported =
            install_pack_from_zip(dir.path(), &zip_bytes, Some("vivian-zip")).unwrap();
        assert_eq!(reimported.id, "vivian-zip");
        assert_eq!(reimported.kind, PACK_KIND_LIVE2D);
        assert_eq!(reimported.model_file.as_deref(), Some("薇薇安.model3.json"));
    }

    #[test]
    fn cubism_core_runtime_install_and_resolve() {
        let dir = TempDir::new().unwrap();
        assert!(!cubism_core_status(dir.path()));
        assert!(install_cubism_core_bytes(dir.path(), b"too short").is_err());

        let mut fake_invalid = vec![b' '; 2048];
        fake_invalid.extend_from_slice(b"console.log(1);");
        assert!(install_cubism_core_bytes(dir.path(), &fake_invalid).is_err());

        let mut fake_valid = vec![b' '; 2048];
        fake_valid.extend_from_slice(b"var Live2DCubismCore = {};");
        install_cubism_core_bytes(dir.path(), &fake_valid).unwrap();
        assert!(cubism_core_status(dir.path()));
        assert!(resolve_runtime_asset_path(dir.path(), CUBISM_CORE_FILENAME)
            .unwrap()
            .is_file());
        assert!(resolve_runtime_asset_path(dir.path(), "../evil.js").is_err());
    }

    #[test]
    fn companion_settings_legacy_json_defaults_assistant_fields() {
        let legacy = r#"{
            "profileId": "default",
            "activePackId": "default",
            "reducedMotion": true,
            "maxFps": 30,
            "reactionsEnabled": false,
            "reactionCooldownMs": 2000
        }"#;
        let parsed: CompanionSettings = serde_json::from_str(legacy).unwrap();
        let normalized = parsed.normalized();
        assert_eq!(normalized.personality_preset, DEFAULT_PERSONALITY_PRESET);
        assert!(!normalized.dj_voice_enabled);
        assert!(normalized.reduced_motion);
        assert_eq!(normalized.max_fps, 30);
    }

    #[test]
    fn personality_preset_normalizes_case_and_rejects_invalid() {
        assert_eq!(normalize_personality_preset("auto"), "auto");
        assert_eq!(normalize_personality_preset("  DJ "), "dj");
        assert_eq!(normalize_personality_preset("Chill"), "chill");
        assert_eq!(normalize_personality_preset("PLAYFUL"), "playful");
        assert_eq!(normalize_personality_preset("FoCuS\n"), "focus");
        assert_eq!(normalize_personality_preset("unknown"), "auto");
        assert_eq!(normalize_personality_preset(""), "auto");
        assert_eq!(normalize_personality_preset("   "), "auto");

        let custom: CompanionSettings = serde_json::from_str(
            r#"{"personalityPreset": " DJ ", "djVoiceEnabled": true}"#,
        )
        .unwrap();
        let normalized = custom.normalized();
        assert_eq!(normalized.personality_preset, "dj");
        assert!(normalized.dj_voice_enabled);
    }

    #[test]
    fn pack_overrides_normalize_and_default_from_legacy_json() {
        let legacy = r#"{"profileId":"default","activePackId":"default"}"#;
        let from_legacy: CompanionSettings = serde_json::from_str(legacy).unwrap();
        assert!(from_legacy.normalized().pack_overrides.is_empty());

        let mut settings = CompanionSettings::default();
        let mut expr_map = HashMap::new();
        expr_map.insert(" hype ".into(), " Smile_01 ".into());
        expr_map.insert("".into(), "ignored".into());
        expr_map.insert("empty_val".into(), "   ".into());
        let long_key = "k".repeat(80);
        let long_val = "v".repeat(80);
        expr_map.insert(long_key.clone(), long_val.clone());

        settings.pack_overrides.insert(
            " MyPack ".into(),
            PackRigOverrides {
                expression_map: expr_map,
                motion_map: HashMap::new(),
            },
        );
        settings
            .pack_overrides
            .insert("empty_pack".into(), PackRigOverrides::default());
        settings.pack_overrides.insert(
            "   ".into(),
            PackRigOverrides {
                expression_map: HashMap::from([("a".into(), "b".into())]),
                motion_map: HashMap::new(),
            },
        );

        let norm = settings.normalized();
        assert_eq!(norm.pack_overrides.len(), 1);
        let ov = norm.pack_overrides.get("mypack").expect("lowercased pack id");
        assert_eq!(ov.expression_map.get("hype").map(String::as_str), Some("Smile_01"));
        assert!(!ov.expression_map.contains_key(""));
        assert!(!ov.expression_map.contains_key("empty_val"));
        let trunc_key = "k".repeat(MAX_PACK_OVERRIDE_TOKEN_CHARS);
        let trunc_val = "v".repeat(MAX_PACK_OVERRIDE_TOKEN_CHARS);
        assert_eq!(ov.expression_map.get(&trunc_key), Some(&trunc_val));

        // Enforces max pack count and max entry count per map
        let mut capped = CompanionSettings::default();
        for p in 0..40 {
            let mut m = HashMap::new();
            for e in 0..40 {
                m.insert(format!("e{e:02}"), format!("v{e:02}"));
            }
            capped.pack_overrides.insert(
                format!("pack-{p:02}"),
                PackRigOverrides {
                    expression_map: m.clone(),
                    motion_map: m,
                },
            );
        }
        let capped_norm = capped.normalized();
        assert_eq!(capped_norm.pack_overrides.len(), MAX_PACK_OVERRIDES);
        let sample = capped_norm.pack_overrides.values().next().unwrap();
        assert_eq!(sample.expression_map.len(), MAX_PACK_OVERRIDE_ENTRIES);
        assert_eq!(sample.motion_map.len(), MAX_PACK_OVERRIDE_ENTRIES);
    }

    #[test]
    fn enrich_model3_discovers_vtube_expressions_and_motions_without_duplicates() {
        let dir = std::env::temp_dir().join(format!("playzi-model3-enrich-{}", uuid::Uuid::new_v4()));
        fs::create_dir_all(dir.join("motions")).unwrap();
        fs::write(dir.join("Blush.exp3.json"), r#"{"Parameters":[{"Id":"Blush","Value":1.0,"Blend":"Add"}]}"#).unwrap();
        fs::write(dir.join("Existing.exp3.json"), "{}").unwrap();
        fs::write(dir.join("Scene1.motion3.json"), r#"{"Meta":{"Duration":2.5,"Loop":true}}"#).unwrap();
        fs::write(dir.join("motions").join("wave.motion3.json"), "{}").unwrap();
        fs::write(
            dir.join("model.vtube.json"),
            r#"{"FileReferences":{"IdleAnimation":"Scene1.motion3.json"},"Hotkeys":[{"Name":"Blush","Action":"ToggleExpression","File":"Blush.exp3.json"}]}"#,
        )
        .unwrap();

        let raw = br#"{
            "Version": 3,
            "FileReferences": {
                "Moc": "model.moc3",
                "Textures": ["t0.png"],
                "Expressions": [{ "Name": "Existing", "File": "Existing.exp3.json" }]
            }
        }"#;
        let enriched_bytes = enrich_model3_json_for_pack(&dir, raw).expect("should enrich");
        let enriched: Value = serde_json::from_slice(&enriched_bytes).unwrap();
        let exprs = enriched["FileReferences"]["Expressions"].as_array().unwrap();
        assert_eq!(exprs.len(), 2);
        assert_eq!(exprs[0]["File"], "Existing.exp3.json");
        assert_eq!(exprs[1]["Name"], "Blush");
        assert_eq!(exprs[1]["File"], "Blush.exp3.json");

        let motions = enriched["FileReferences"]["Motions"].as_object().unwrap();
        assert_eq!(motions["Idle"][0]["File"], "Scene1.motion3.json");
        assert_eq!(motions["wave"][0]["File"], "motions/wave.motion3.json");
        assert_eq!(enriched["PlayziCatalog"]["idleAnimation"], "Scene1.motion3.json");

        // Second pass on already-enriched JSON returns None (idempotent).
        assert!(enrich_model3_json_for_pack(&dir, &enriched_bytes).is_none());
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn inspect_live2d_catalog_classifies_cdi3_groups_and_side_effects() {
        let dir = std::env::temp_dir().join(format!("playzi-catalog-{}", uuid::Uuid::new_v4()));
        fs::create_dir_all(&dir).unwrap();
        fs::write(
            dir.join("Model.cdi3.json"),
            r#"{
                "ParameterGroups": [
                    {"Id": "G_Key", "Name": "Key"},
                    {"Id": "G_Pose", "Name": "Pose"},
                    {"Id": "G_Tool", "Name": "Tool"}
                ],
                "Parameters": [
                    {"Id": "Blush", "GroupId": "G_Key", "Name": "Blush"},
                    {"Id": "SchoolUniform", "GroupId": "G_Key", "Name": "School Uniform"},
                    {"Id": "Watermark", "GroupId": "G_Key", "Name": "Watermark"},
                    {"Id": "armshiddenR", "GroupId": "G_Pose", "Name": "arms hiddenR"},
                    {"Id": "pose8", "GroupId": "G_Pose", "Name": "Open Arms"},
                    {"Id": "axe", "GroupId": "G_Tool", "Name": "axe"}
                ]
            }"#,
        )
        .unwrap();
        fs::write(
            dir.join("Blush.exp3.json"),
            r#"{"Parameters":[{"Id":"Blush","Value":1.0,"Blend":"Add"}]}"#,
        )
        .unwrap();
        fs::write(
            dir.join("Open Arms.exp3.json"),
            r#"{"Parameters":[{"Id":"SchoolUniform","Value":1.0,"Blend":"Add"},{"Id":"armshiddenR","Value":1.0,"Blend":"Add"},{"Id":"pose8","Value":1.0,"Blend":"Add"}]}"#,
        )
        .unwrap();
        fs::write(
            dir.join("axe.exp3.json"),
            r#"{"Parameters":[{"Id":"axe","Value":1.0,"Blend":"Add"}]}"#,
        )
        .unwrap();
        fs::write(
            dir.join("Watermark.exp3.json"),
            r#"{"Parameters":[{"Id":"Watermark","Value":1.0,"Blend":"Add"}]}"#,
        )
        .unwrap();

        let catalog = inspect_live2d_pack_catalog(&dir);
        let exprs = catalog["expressions"].as_array().unwrap();
        let find = |name: &str| exprs.iter().find(|e| e["name"] == name).unwrap();

        assert_eq!(find("Blush")["category"], "face");
        assert_eq!(find("Blush")["usagePolicy"], "auto");
        assert_eq!(find("Blush")["label"], "sonrojo");
        assert_eq!(find("Blush")["params"].as_array().unwrap().len(), 1);

        assert_eq!(find("Open Arms")["category"], "pose");
        assert_eq!(find("Open Arms")["usagePolicy"], "on_request");
        assert_eq!(find("Open Arms")["sideEffects"], json!(["outfit"]));
        assert_eq!(find("Open Arms")["label"], "brazos abiertos");

        assert_eq!(find("axe")["category"], "prop");
        assert_eq!(find("axe")["usagePolicy"], "on_request");

        assert_eq!(find("Watermark")["category"], "utility");
        assert_eq!(find("Watermark")["usagePolicy"], "hidden");

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn inspect_live2d_catalog_infers_traits_and_hotkey_actions() {
        let dir = std::env::temp_dir().join(format!("playzi-traits-{}", uuid::Uuid::new_v4()));
        fs::create_dir_all(&dir).unwrap();
        fs::write(
            dir.join("Model.vtube.json"),
            r#"{
                "Hotkeys": [
                    {"Name": "Gloom Shadow", "Action": "ToggleExpression", "File": "Gloom.exp3.json"},
                    {"Name": "Sweat", "Action": "ToggleExpression", "File": "Sweat Drop.exp3.json"}
                ]
            }"#,
        )
        .unwrap();
        for (file, id) in [
            ("Gloom.exp3.json", "ParamGloom"),
            ("Sweat Drop.exp3.json", "ParamSweat"),
            ("Star.exp3.json", "ParamStarEye"),
            ("Dead Eyes.exp3.json", "ParamDeadEyes"),
            ("Blush.exp3.json", "ParamBlush"),
            ("Tears.exp3.json", "ParamTears"),
            ("Fanged Smile.exp3.json", "ParamFang"),
        ] {
            fs::write(
                dir.join(file),
                format!(r#"{{"Parameters":[{{"Id":"{id}","Value":1.0,"Blend":"Add"}}]}}"#),
            )
            .unwrap();
        }

        let catalog = inspect_live2d_pack_catalog(&dir);
        let exprs = catalog["expressions"].as_array().unwrap();
        let find = |name: &str| exprs.iter().find(|e| e["name"] == name).unwrap();

        assert!(find("Gloom")["traits"].as_array().unwrap().contains(&json!("gloom")));
        assert_eq!(find("Gloom")["hotkeyAction"], "ToggleExpression");
        assert!(find("Sweat Drop")["traits"].as_array().unwrap().contains(&json!("sweat")));
        assert_eq!(find("Sweat Drop")["hotkeyAction"], "ToggleExpression");
        assert!(find("Star")["traits"].as_array().unwrap().contains(&json!("star_eyes")));
        assert!(find("Dead Eyes")["traits"].as_array().unwrap().contains(&json!("dead_eyes")));
        assert!(find("Blush")["traits"].as_array().unwrap().contains(&json!("blush")));
        assert!(find("Tears")["traits"].as_array().unwrap().contains(&json!("tears")));
        assert!(find("Fanged Smile")["traits"].as_array().unwrap().contains(&json!("fang")));
        assert!(find("Fanged Smile")["traits"].as_array().unwrap().contains(&json!("happy_eyes")));

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn hub_keep_alive_minutes_defaults_and_clamps() {
        let def = CompanionSettings::default();
        assert_eq!(def.hub_keep_alive_minutes, 5);
        let zero = CompanionSettings {
            hub_keep_alive_minutes: 0,
            ..Default::default()
        }
        .normalized();
        assert_eq!(zero.hub_keep_alive_minutes, 0);
        let over = CompanionSettings {
            hub_keep_alive_minutes: 999,
            ..Default::default()
        }
        .normalized();
        assert_eq!(over.hub_keep_alive_minutes, 60);
    }
}
