use std::path::Path;

use chrono::Local;
use playzi_core::companion::{
    CompanionPackSummary, CompanionSettings, DEFAULT_PACK_ID, MonitorPlacement, clamp_scale,
    decode_base64, delete_custom_pack, encode_base64, export_pack_to_zip, install_pack_from_dir,
    install_pack_from_zip, list_packs, load_companion_settings, normalize_cooldown_ms,
    normalize_max_fps, save_companion_settings,
};
use playzi_core::playback_session::DEFAULT_PROFILE_ID;
use serde_json::{Value, json};

use super::*;

pub(super) fn companion_state_payload(runtime: &AppRuntime) -> Result<Value, String> {
    let data_dir = runtime.config.snapshot().data_dir;
    let db = runtime.state.db().map_err(|e| e.to_string())?;
    let mut settings = load_companion_settings(&db, DEFAULT_PROFILE_ID);
    let packs = list_packs(&data_dir);
    let active_exists = packs.iter().any(|p| p.id == settings.active_pack_id);
    if !active_exists {
        settings.active_pack_id = DEFAULT_PACK_ID.to_string();
        let _ = save_companion_settings(&db, &settings);
    }
    let active_pack: CompanionPackSummary = packs
        .iter()
        .find(|p| p.id == settings.active_pack_id)
        .cloned()
        .unwrap_or_else(playzi_core::companion::builtin_pack_summary);
    Ok(json!({
        "settings": settings,
        "packs": packs,
        "activePack": active_pack,
    }))
}

pub(super) fn dispatch_companion_routes(
    runtime: &AppRuntime,
    method: &str,
    path: &str,
    body: Value,
) -> Result<RouteDispatch, String> {
    if method == "DELETE"
        && let Some(pack_id) = path.strip_prefix("/api/companion/packs/")
        && !pack_id.is_empty()
        && !pack_id.contains('/')
    {
        let data_dir = runtime.config.snapshot().data_dir;
        delete_custom_pack(&data_dir, pack_id).map_err(|e| e.to_string())?;
        let db = runtime.state.db().map_err(|e| e.to_string())?;
        let mut settings = load_companion_settings(&db, DEFAULT_PROFILE_ID);
        if settings.active_pack_id.eq_ignore_ascii_case(pack_id) {
            settings.active_pack_id = DEFAULT_PACK_ID.to_string();
            save_companion_settings(&db, &settings).map_err(|e| e.to_string())?;
        }
        let state = companion_state_payload(runtime)?;
        return Ok(RouteDispatch::Matched(json!({
            "ok": true,
            "deletedId": pack_id,
            "state": state,
        })));
    }

    let res = match (method, path) {
        ("GET", "/api/companion/state") => companion_state_payload(runtime),
        ("POST", "/api/companion/settings") => {
            let data_dir = runtime.config.snapshot().data_dir;
            let db = runtime.state.db().map_err(|e| e.to_string())?;
            let mut settings: CompanionSettings =
                load_companion_settings(&db, DEFAULT_PROFILE_ID);
            if let Some(pack_id) = body.get("activePackId").and_then(Value::as_str) {
                let packs = list_packs(&data_dir);
                let normalized = pack_id.trim().to_ascii_lowercase();
                if !packs.iter().any(|p| p.id == normalized) {
                    return Err(format!("Paquete de compañera no encontrado: {normalized}"));
                }
                settings.active_pack_id = normalized;
            }
            if let Some(reduced) = body.get("reducedMotion").and_then(Value::as_bool) {
                settings.reduced_motion = reduced;
            }
            if let Some(fps) = body.get("maxFps").and_then(Value::as_u64) {
                settings.max_fps = normalize_max_fps(fps as u32);
            }
            if let Some(enabled) = body.get("reactionsEnabled").and_then(Value::as_bool) {
                settings.reactions_enabled = enabled;
            }
            if let Some(cd) = body.get("reactionCooldownMs").and_then(Value::as_u64) {
                settings.reaction_cooldown_ms = normalize_cooldown_ms(cd);
            }
            save_companion_settings(&db, &settings).map_err(|e| e.to_string())?;
            companion_state_payload(runtime)
        }
        ("POST", "/api/companion/packs/restore-default") => {
            let db = runtime.state.db().map_err(|e| e.to_string())?;
            let mut settings = load_companion_settings(&db, DEFAULT_PROFILE_ID);
            settings.active_pack_id = DEFAULT_PACK_ID.to_string();
            save_companion_settings(&db, &settings).map_err(|e| e.to_string())?;
            companion_state_payload(runtime)
        }
        ("POST", "/api/companion/packs/import") => {
            let data_dir = runtime.config.snapshot().data_dir;
            let preferred_id = body
                .get("packId")
                .and_then(Value::as_str)
                .map(str::trim)
                .filter(|s| !s.is_empty());
            let activate = body.get("activate").and_then(Value::as_bool).unwrap_or(true);

            let pack = if let Some(b64) = body.get("zipBase64").and_then(Value::as_str) {
                let bytes = decode_base64(b64).map_err(|e| e.to_string())?;
                install_pack_from_zip(&data_dir, &bytes, preferred_id)
                    .map_err(|e| e.to_string())?
            } else if let Some(dir_str) = body.get("directoryPath").and_then(Value::as_str) {
                install_pack_from_dir(&data_dir, Path::new(dir_str.trim()), preferred_id)
                    .map_err(|e| e.to_string())?
            } else {
                return Err("Se requiere zipBase64 o directoryPath".into());
            };

            if activate {
                let db = runtime.state.db().map_err(|e| e.to_string())?;
                let mut settings = load_companion_settings(&db, DEFAULT_PROFILE_ID);
                settings.active_pack_id = pack.id.clone();
                save_companion_settings(&db, &settings).map_err(|e| e.to_string())?;
            }
            let state = companion_state_payload(runtime)?;
            Ok(json!({
                "ok": true,
                "pack": pack,
                "state": state,
            }))
        }
        ("POST", "/api/companion/packs/export") => {
            let data_dir = runtime.config.snapshot().data_dir;
            let pack_id = body
                .get("packId")
                .and_then(Value::as_str)
                .unwrap_or(DEFAULT_PACK_ID);
            let builtin_dir = runtime.root_dir.join("static").join("assets").join("mascot-rig");
            let builtin_opt = builtin_dir.is_dir().then_some(builtin_dir.as_path());
            let (file_name, bytes) =
                export_pack_to_zip(&data_dir, builtin_opt, pack_id).map_err(|e| e.to_string())?;
            let size_bytes = bytes.len();
            let zip_base64 = encode_base64(&bytes);
            Ok(json!({
                "ok": true,
                "fileName": file_name,
                "sizeBytes": size_bytes,
                "zipBase64": zip_base64,
            }))
        }
        ("POST", "/api/companion/placement") => {
            let monitor_id = body
                .get("monitorId")
                .and_then(Value::as_str)
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .ok_or_else(|| "monitorId es requerido".to_string())?
                .to_string();
            let x = body.get("x").and_then(Value::as_i64).unwrap_or(0) as i32;
            let y = body.get("y").and_then(Value::as_i64).unwrap_or(0) as i32;
            let scale = clamp_scale(body.get("scale").and_then(Value::as_f64).unwrap_or(1.0));
            let width = body
                .get("width")
                .and_then(Value::as_f64)
                .filter(|w| w.is_finite() && *w >= 190.0)
                .unwrap_or(playzi_core::companion::DEFAULT_COMPANION_WIDTH * scale);
            let height = body
                .get("height")
                .and_then(Value::as_f64)
                .filter(|h| h.is_finite() && *h >= 230.0)
                .unwrap_or(playzi_core::companion::DEFAULT_COMPANION_HEIGHT * scale);
            let placement = MonitorPlacement {
                monitor_id: monitor_id.clone(),
                x,
                y,
                width,
                height,
                scale,
                updated_at: Local::now().to_rfc3339(),
            };
            let db = runtime.state.db().map_err(|e| e.to_string())?;
            let mut settings = load_companion_settings(&db, DEFAULT_PROFILE_ID);
            settings.last_monitor_id = Some(monitor_id.clone());
            settings.monitor_placements.insert(monitor_id, placement);
            save_companion_settings(&db, &settings).map_err(|e| e.to_string())?;
            Ok(json!({ "ok": true, "settings": settings }))
        }
        _ => return Ok(RouteDispatch::Unmatched(body)),
    };

    res.map(RouteDispatch::Matched)
}
