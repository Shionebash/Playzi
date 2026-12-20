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
use serde_json::Value;

use crate::db::PlayziDb;
use crate::error::{CoreError, Result};
use crate::playback_session::DEFAULT_PROFILE_ID;

pub const DEFAULT_PACK_ID: &str = "default";
pub const PACK_SCHEMA_VERSION: u32 = 1;
pub const COMPANION_PACKS_DIR: &str = "companion_packs";
pub const DEFAULT_COMPANION_WIDTH: f64 = 276.0;
pub const DEFAULT_COMPANION_HEIGHT: f64 = 344.0;
pub const MIN_COMPANION_SCALE: f64 = 0.7;
pub const MAX_COMPANION_SCALE: f64 = 1.8;
pub const DEFAULT_REACTION_COOLDOWN_MS: u64 = 1500;
pub const MIN_REACTION_COOLDOWN_MS: u64 = 250;
pub const MAX_REACTION_COOLDOWN_MS: u64 = 10_000;

const REQUIRED_PIVOTS: &[&str] = &["body", "head", "pigtail_L", "pigtail_R", "eyes", "mouth"];
const ALLOWED_EXTENSIONS: &[&str] = &["png", "webp", "json"];
const ALLOWED_MOODS: &[&str] = &["dj", "hype", "party", "sleep", "loading", "confused"];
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
        for placement in self.monitor_placements.values_mut() {
            placement.scale = clamp_scale(placement.scale);
        }
        self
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
    width = width.min(mon_w);
    height = height.min(mon_h);

    let max_x = target_monitor.x + (mon_w - width).max(0.0).floor() as i32;
    let max_y = target_monitor.y + (mon_h - height).max(0.0).floor() as i32;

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

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct CompanionPackSummary {
    pub id: String,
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
        "custom-pack".to_string()
    } else {
        clean
    }
}

/// Validates a relative path inside a companion appearance pack.
/// Rejects traversal, absolute paths, drive letters, control chars, and non-whitelisted extensions.
pub fn validate_rel_pack_path(raw: &str) -> Result<String> {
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
    if !ALLOWED_EXTENSIONS.contains(&ext.as_str()) {
        return Err(CoreError::Validation(format!(
            "Extensión no permitida en paquete (solo .png, .webp, .json): {joined}"
        )));
    }
    Ok(joined)
}

fn extension_of(path: &str) -> &str {
    path.rsplit_once('.').map(|(_, e)| e).unwrap_or("")
}

pub fn content_type_for_pack_file(path: &str) -> &'static str {
    match extension_of(path).to_ascii_lowercase().as_str() {
        "png" => "image/png",
        "webp" => "image/webp",
        "json" => "application/json; charset=utf-8",
        _ => "application/octet-stream",
    }
}

/// Pure-Rust image header validator for PNG and WebP.
pub fn validate_image_bytes(ext: &str, bytes: &[u8], max_dim: u32) -> Result<(u32, u32)> {
    let (w, h) = match ext.to_ascii_lowercase().as_str() {
        "png" => parse_png_dimensions(bytes)?,
        "webp" => parse_webp_dimensions(bytes)?,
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

fn strip_single_wrapper_folder(raw_entries: Vec<(String, Vec<u8>)>) -> Vec<(String, Vec<u8>)> {
    if raw_entries
        .iter()
        .any(|(p, _)| p.eq_ignore_ascii_case("rig.json"))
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
    let has_rig = raw_entries
        .iter()
        .any(|(p, _)| p.eq_ignore_ascii_case(&format!("{prefix}rig.json")));
    if all_under && has_rig {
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

pub fn read_zip_entries_bounded(
    zip_bytes: &[u8],
    limits: PackLimits,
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
        let name = std::str::from_utf8(&zip_bytes[name_start..name_end])
            .map_err(|_| CoreError::Validation("Nombre de archivo ZIP no es UTF-8".into()))?
            .to_string();

        pos = name_end
            .checked_add(extra_len)
            .and_then(|v| v.checked_add(comment_len))
            .filter(|e| *e <= cd_end)
            .ok_or_else(|| CoreError::Validation("Metadatos ZIP truncados".into()))?;

        if name.ends_with('/') || name.ends_with('\\') {
            continue;
        }
        if flags & 1 != 0 {
            return Err(CoreError::Validation(format!(
                "Archivo ZIP cifrado no soportado: {name}"
            )));
        }

        // Validate path early before allocating/decompressing.
        let clean_name = validate_rel_pack_path(&name)?;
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
    let limits = PackLimits::default();
    let entries = read_zip_entries_bounded(zip_bytes, limits)?;
    let validated = validate_pack_entries(entries, preferred_id, limits)?;
    write_validated_pack(data_dir, validated)
}

fn collect_dir_entries(
    base: &Path,
    current: &Path,
    limits: PackLimits,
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
            collect_dir_entries(base, &path, limits, out, total)?;
            continue;
        }
        if !meta.is_file() {
            continue;
        }
        if out.len() >= limits.max_entry_count {
            return Err(CoreError::Validation(format!(
                "El directorio excede el máximo de archivos ({})",
                limits.max_entry_count
            )));
        }
        let rel = path
            .strip_prefix(base)
            .map_err(|_| CoreError::Validation("Ruta relativa inválida en directorio".into()))?
            .to_string_lossy()
            .replace('\\', "/");
        let clean = validate_rel_pack_path(&rel)?;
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
    let limits = PackLimits::default();
    let mut entries = Vec::new();
    let mut total = 0;
    collect_dir_entries(source_dir, source_dir, limits, &mut entries, &mut total)?;
    let validated = validate_pack_entries(entries, preferred_id, limits)?;
    write_validated_pack(data_dir, validated)
}

fn read_pack_summary_from_dir(pack_dir: &Path, id: &str) -> Option<CompanionPackSummary> {
    let manifest_path = pack_dir.join("manifest.json");
    let rig_path = pack_dir.join("rig.json");
    if !rig_path.is_file() {
        return None;
    }
    let rig: Value = serde_json::from_slice(&fs::read(&rig_path).ok()?).ok()?;
    let layer_count = rig.get("layers").and_then(Value::as_object).map_or(0, |m| m.len());
    let manifest: PackManifest = manifest_path
        .is_file()
        .then(|| fs::read(&manifest_path).ok())
        .flatten()
        .and_then(|b| serde_json::from_slice(&b).ok())
        .unwrap_or(PackManifest {
            schema_version: PACK_SCHEMA_VERSION,
            id: id.to_string(),
            name: id.to_string(),
            author: String::new(),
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

    Some(CompanionPackSummary {
        id: id.to_string(),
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
        preview_file: manifest.preview,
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

pub fn resolve_pack_asset_path(data_dir: &Path, pack_id: &str, rel_path: &str) -> Result<PathBuf> {
    let id = sanitize_pack_id(pack_id)?;
    let clean_rel = validate_rel_pack_path(rel_path)?;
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
    let limits = PackLimits::default();
    let mut entries = Vec::new();
    let mut total = 0usize;
    collect_dir_entries(&source_dir, &source_dir, limits, &mut entries, &mut total)?;
    if !entries.iter().any(|(p, _)| p == "manifest.json") {
        let summary = builtin_pack_summary();
        let manifest = PackManifest {
            schema_version: PACK_SCHEMA_VERSION,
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
        s.max_fps = 15;
        s.reaction_cooldown_ms = 50; // clamped to 250
        save_companion_settings(&db, &s).unwrap();
        let loaded = load_companion_settings(&db, DEFAULT_PROFILE_ID);
        assert!(loaded.reduced_motion);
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
}
