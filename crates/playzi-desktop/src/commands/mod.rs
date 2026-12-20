use std::collections::HashMap;
use std::fs;
use std::sync::atomic::{AtomicU64, Ordering};
use std::time::Duration;

use playzi_core::autosync::SyncSection;
use playzi_core::collections::{create_collection, delete_collection, list_collections};
use playzi_core::config::ConfigUpdate;
use playzi_core::cookies::{
    CookieJar, NetscapeCookie, candidates_for_config, export_cookies_from_browser,
    looks_like_netscape_cookie_file,
};
use playzi_core::downloads::{BatchDownloadItem, BatchDownloadRequest, DownloadRequest};
use playzi_core::history::{delete_history_event, list_history};
use playzi_core::party::{
    AddQueueItemInput, FriendUpsertRequest, JoinSessionRequest,
    ParticipantPermissionsUpdateRequest, PlaybackSyncUpdate, PolicyUpdateRequest,
    ProfileUpdateRequest, StartHostRequest, ensure_user_profile, list_friends, remove_friend,
    update_user_profile, upsert_friend,
};
use playzi_core::player::{PlayRequest, PlayerControlCommand};
use playzi_core::playlists::{
    add_item, create_playlist, delete_playlist, get_playlist, import_or_update_playlist_items,
    list_playlists, remove_item, rename_playlist, reorder_items, set_playlist_offline_sync,
    sync_playlist_items,
};
use playzi_core::youtube::{delete_channel, extract_video_id, list_channels, list_feed};
use serde_json::{Value, json};
use tauri::{AppHandle, Emitter, Manager, State, WebviewUrl, WebviewWindow, WebviewWindowBuilder};
use url::Url;

use crate::media_controls;
use crate::runtime::AppRuntime;
use crate::updater::DesktopUpdater;

pub const AUTH_WINDOW_LABEL: &str = "auth-google";
pub const COMPANION_WINDOW_LABEL: &str = "companion";
const AUTH_LOGIN_URL: &str =
    "https://accounts.google.com/AccountChooser?service=youtube&continue=https%3A%2F%2Fmusic.youtube.com%2F";
#[cfg(windows)]
const AUTH_WEBVIEW_USER_AGENT: &str = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/134.0.0.0 Safari/537.36 Edg/134.0.0.0";
#[cfg(target_os = "macos")]
const AUTH_WEBVIEW_USER_AGENT: &str = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/134.0.0.0 Safari/537.36";
#[cfg(all(unix, not(target_os = "macos")))]
const AUTH_WEBVIEW_USER_AGENT: &str = "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/134.0.0.0 Safari/537.36";
static AUTH_POLL_GENERATION: AtomicU64 = AtomicU64::new(0);

#[tauri::command]
pub async fn api_request(
    method: String,
    path: String,
    body: Option<Value>,
    runtime: State<'_, AppRuntime>,
    updater: State<'_, DesktopUpdater>,
    app: AppHandle,
) -> Result<Value, String> {
    let method_upper = method.to_ascii_uppercase();
    if method_upper == "GET" && path == "/api/update/status" {
        return serde_json::to_value(updater.snapshot()).map_err(|e| e.to_string());
    }
    if method_upper == "POST" && path == "/api/update/check" {
        let auto_install = body
            .as_ref()
            .and_then(|v| v.get("autoInstall"))
            .and_then(Value::as_bool)
            .unwrap_or(false);
        let status = updater
            .check_and_install(app.clone(), auto_install, true)
            .await;
        return serde_json::to_value(status).map_err(|e| e.to_string());
    }
    if method_upper == "POST" && path == "/api/update/install" {
        let status = updater.install_update(app.clone()).await;
        return serde_json::to_value(status).map_err(|e| e.to_string());
    }
    if method_upper == "GET" && (path == "/api/diagnostics/snapshot" || path.starts_with("/api/diagnostics/snapshot?")) {
        let include_processes = path
            .split_once('?')
            .map(|(_, q)| {
                q.split('&').any(|pair| {
                    matches!(
                        pair.split_once('='),
                        Some(("includeProcesses", "1" | "true"))
                    )
                })
            })
            .unwrap_or(false);
        let libmpv_host = app.try_state::<crate::libmpv_host::LibmpvHost>();
        let snap = crate::diagnostics::build_diagnostics_snapshot(
            runtime.inner(),
            libmpv_host.as_deref(),
            include_processes,
        );
        return Ok(snap);
    }
    if method_upper == "POST" && path == "/api/diagnostics/export" {
        let libmpv_host = app.try_state::<crate::libmpv_host::LibmpvHost>();
        let client_payload = body.and_then(|v| v.get("client").cloned().or(Some(v)));
        let sanitized = crate::diagnostics::export_sanitized_diagnostics(
            runtime.inner(),
            libmpv_host.as_deref(),
            client_payload,
        );
        return Ok(sanitized);
    }

    let app_for_auth = app.clone();
    let open_auth = move || open_auth_window_inner(&app_for_auth);
    let result = dispatch_api_request(
        runtime.inner(),
        &method,
        &path,
        body,
        Some(&open_auth),
    )
    .await?;

    if path.starts_with("/api/music/auth/refresh")
        || path.starts_with("/api/music/accounts/select")
        || path.starts_with("/api/music/logout")
    {
        let _ = app.emit("auth-status", &result);
    }
    Ok(result)
}

#[tauri::command]
pub fn get_bootstrap(runtime: State<'_, AppRuntime>) -> Result<Value, String> {
    runtime.bootstrap_payload().map_err(|e| e.to_string())
}

#[tauri::command]
pub fn take_pending_deeplink(
    pending: State<'_, crate::deeplink::PendingDeepLink>,
) -> Option<crate::deeplink::DeepLinkTarget> {
    pending.take()
}

#[tauri::command]
pub fn get_state_summary(runtime: State<'_, AppRuntime>) -> Result<Value, String> {
    runtime.state_summary_payload().map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn open_auth_window(app: AppHandle) -> Result<Value, String> {
    open_auth_window_inner(&app)?;
    Ok(json!({ "ok": true, "window": AUTH_WINDOW_LABEL }))
}

fn validate_external_http_url(raw: &str) -> Result<String, String> {
    let parsed = Url::parse(raw.trim()).map_err(|_| "Invalid external URL".to_string())?;
    match parsed.scheme() {
        "http" | "https" => Ok(parsed.to_string()),
        _ => Err("Only http and https URLs are allowed".to_string()),
    }
}

#[tauri::command]
pub fn open_external_url(url: String) -> Result<(), String> {
    let safe_url = validate_external_http_url(&url)?;
    #[cfg(target_os = "windows")]
    let status = {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        std::process::Command::new("rundll32")
            .args(["url.dll,FileProtocolHandler", &safe_url])
            .creation_flags(CREATE_NO_WINDOW)
            .spawn()
    };
    #[cfg(target_os = "macos")]
    let status = std::process::Command::new("open").arg(&safe_url).spawn();
    #[cfg(all(unix, not(target_os = "macos")))]
    let status = std::process::Command::new("xdg-open").arg(&safe_url).spawn();

    status
        .map(|_| ())
        .map_err(|e| format!("Failed to open external URL: {e}"))
}

#[tauri::command]
pub async fn pick_folder(
    initial_dir: Option<String>,
    title: Option<String>,
) -> Result<Option<String>, String> {
    let dialog_title = title
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or("Seleccionar carpeta")
        .to_string();
    let initial = initial_dir
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty());

    let picked = tokio::task::spawn_blocking(move || {
        let mut dialog = rfd::FileDialog::new().set_title(&dialog_title);
        if let Some(dir) = initial {
            let path = std::path::PathBuf::from(dir);
            if path.is_dir() {
                dialog = dialog.set_directory(path);
            }
        }
        dialog
            .pick_folder()
            .map(|p| p.to_string_lossy().to_string())
    })
    .await
    .map_err(|e| format!("Folder picker task failed: {e}"))?;

    Ok(picked)
}

#[cfg(target_os = "windows")]
fn clean_windows_path(path: &std::path::Path) -> String {
    let raw = path.to_string_lossy().to_string();
    if let Some(rest) = raw.strip_prefix(r"\\?\UNC\") {
        format!(r"\\{rest}")
    } else if let Some(rest) = raw.strip_prefix(r"\\?\") {
        rest.to_string()
    } else {
        raw
    }
}

#[tauri::command]
pub fn reveal_in_folder(path: String, runtime: State<'_, AppRuntime>) -> Result<(), String> {
    let trimmed = path.trim();
    if trimmed.is_empty() {
        return Err("Ruta vacía".into());
    }
    let cfg = runtime.config.snapshot();
    let candidate = std::path::PathBuf::from(trimmed);

    let mut allowed_roots = cfg.allowed_media_roots();
    allowed_roots.push(cfg.data_dir.clone());

    let is_configured_root = allowed_roots.iter().any(|root| root == &candidate);
    if is_configured_root && !candidate.exists() {
        std::fs::create_dir_all(&candidate)
            .map_err(|e| format!("No se pudo crear la carpeta: {e}"))?;
    }

    if !candidate.exists() {
        return Err("La ruta no existe en el disco".into());
    }

    let canonical_target = candidate
        .canonicalize()
        .map_err(|e| format!("No se pudo resolver la ruta: {e}"))?;
    let in_allowed = allowed_roots.iter().any(|root| {
        root.canonicalize()
            .map(|cr| canonical_target.starts_with(&cr))
            .unwrap_or(false)
    });
    if !in_allowed {
        return Err("Ruta fuera de las carpetas permitidas de Playzi".into());
    }

    let is_file = canonical_target.is_file();
    #[cfg(target_os = "windows")]
    let status = {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        let clean = clean_windows_path(&canonical_target);
        let mut cmd = std::process::Command::new("explorer.exe");
        if is_file {
            cmd.arg(format!("/select,{clean}"));
        } else {
            cmd.arg(clean);
        }
        cmd.creation_flags(CREATE_NO_WINDOW).spawn()
    };
    #[cfg(target_os = "macos")]
    let status = {
        let mut cmd = std::process::Command::new("open");
        if is_file {
            cmd.arg("-R").arg(&canonical_target);
        } else {
            cmd.arg(&canonical_target);
        }
        cmd.spawn()
    };
    #[cfg(all(unix, not(target_os = "macos")))]
    let status = {
        let dir = if is_file {
            canonical_target.parent().unwrap_or(&canonical_target)
        } else {
            &canonical_target
        };
        std::process::Command::new("xdg-open").arg(dir).spawn()
    };

    status
        .map(|_| ())
        .map_err(|e| format!("No se pudo abrir el explorador de archivos: {e}"))
}

#[tauri::command]
pub fn player_status(runtime: State<'_, AppRuntime>) -> Result<Value, String> {
    Ok(runtime.player_status())
}

#[tauri::command]
pub fn player_control(
    command: PlayerControlCommand,
    runtime: State<'_, AppRuntime>,
) -> Result<Value, String> {
    let st = runtime.player.control(command).map_err(|e| e.to_string())?;
    serde_json::to_value(st).map_err(|e| e.to_string())
}

#[tauri::command]
pub fn libmpv_status(
    runtime: State<'_, AppRuntime>,
    host: State<'_, crate::libmpv_host::LibmpvHost>,
) -> Result<Value, String> {
    let data_dir = runtime.config.snapshot().data_dir.clone();
    serde_json::to_value(host.status(&data_dir)).map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn libmpv_load(
    request: crate::libmpv_host::LibmpvLoadRequest,
    app: AppHandle,
    runtime: State<'_, AppRuntime>,
    host: State<'_, crate::libmpv_host::LibmpvHost>,
) -> Result<Value, String> {
    host.load(&app, runtime.inner(), request).await
}

#[tauri::command]
pub fn libmpv_control(
    command: crate::libmpv_host::LibmpvControlCommand,
    host: State<'_, crate::libmpv_host::LibmpvHost>,
) -> Result<Value, String> {
    let st = host.control(command)?;
    serde_json::to_value(st).map_err(|e| e.to_string())
}

#[tauri::command]
pub fn libmpv_set_bounds(
    x: i32,
    y: i32,
    width: i32,
    height: i32,
    visible: bool,
    app: AppHandle,
    host: State<'_, crate::libmpv_host::LibmpvHost>,
) -> Result<(), String> {
    host.set_bounds(&app, x, y, width, height, visible)
}

#[tauri::command]
pub fn get_main_window_hwnd(app: AppHandle) -> Result<Option<i64>, String> {
    Ok(app
        .get_webview_window("main")
        .and_then(|w| media_controls::window_hwnd_isize(&w))
        .map(|h| h as i64))
}

#[tauri::command]
pub fn set_pip_mode(
    app: AppHandle,
    pip: State<'_, crate::tray::PipWindowState>,
    enabled: bool,
    compact_audio: Option<bool>,
    show_queue: Option<bool>,
) -> Result<Value, String> {
    let active = pip.set_pip_mode(
        &app,
        enabled,
        compact_audio.unwrap_or(false),
        show_queue.unwrap_or(false),
    )?;
    Ok(json!({ "active": active }))
}

#[tauri::command]
pub fn get_update_status(updater: State<'_, DesktopUpdater>) -> Result<Value, String> {
    serde_json::to_value(updater.snapshot()).map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn check_for_updates(
    auto_install: Option<bool>,
    updater: State<'_, DesktopUpdater>,
    app: AppHandle,
) -> Result<Value, String> {
    let status = updater
        .check_and_install(app, auto_install.unwrap_or(false), true)
        .await;
    serde_json::to_value(status).map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn install_update(
    updater: State<'_, DesktopUpdater>,
    app: AppHandle,
) -> Result<Value, String> {
    let status = updater.install_update(app).await;
    serde_json::to_value(status).map_err(|e| e.to_string())
}

fn monitor_id_from_tauri(m: &tauri::Monitor) -> String {
    if let Some(name) = m.name().map(|s| s.trim()).filter(|s| !s.is_empty()) {
        name.to_string()
    } else {
        let pos = m.position();
        let size = m.size();
        format!("monitor-{},{}-{}x{}", pos.x, pos.y, size.width, size.height)
    }
}

fn collect_tauri_monitors(app: &AppHandle) -> Vec<playzi_core::companion::MonitorRect> {
    let primary_id = app
        .primary_monitor()
        .ok()
        .flatten()
        .map(|m| monitor_id_from_tauri(&m));
    let Ok(list) = app.available_monitors() else {
        return Vec::new();
    };
    list.into_iter()
        .map(|m| {
            let id = monitor_id_from_tauri(&m);
            let pos = m.position();
            let size = m.size();
            let is_primary = primary_id.as_deref() == Some(id.as_str());
            playzi_core::companion::MonitorRect {
                id,
                x: pos.x,
                y: pos.y,
                width: size.width,
                height: size.height,
                scale_factor: m.scale_factor(),
                is_primary,
            }
        })
        .collect()
}

fn persist_companion_window_placement(win: &WebviewWindow, app: &AppHandle) {
    let Ok(pos) = win.outer_position() else {
        return;
    };
    let Ok(size) = win.inner_size() else {
        return;
    };
    let scale_factor = win.scale_factor().unwrap_or(1.0).max(0.5);
    let logical_w = (size.width as f64) / scale_factor;
    let logical_h = (size.height as f64) / scale_factor;
    if logical_w < 120.0 || logical_h < 120.0 {
        return;
    }
    let monitor_id = win
        .current_monitor()
        .ok()
        .flatten()
        .or_else(|| app.primary_monitor().ok().flatten())
        .map(|m| monitor_id_from_tauri(&m))
        .unwrap_or_else(|| "primary".to_string());
    let derived_scale = playzi_core::companion::clamp_scale(
        logical_w / playzi_core::companion::DEFAULT_COMPANION_WIDTH,
    );
    let runtime = app.state::<AppRuntime>();
    if let Ok(db) = runtime.state.db() {
        let mut settings = playzi_core::companion::load_companion_settings(
            &db,
            playzi_core::playback_session::DEFAULT_PROFILE_ID,
        );
        settings.last_monitor_id = Some(monitor_id.clone());
        settings.monitor_placements.insert(
            monitor_id.clone(),
            playzi_core::companion::MonitorPlacement {
                monitor_id,
                x: pos.x,
                y: pos.y,
                width: logical_w,
                height: logical_h,
                scale: derived_scale,
                updated_at: chrono::Local::now().to_rfc3339(),
            },
        );
        let _ = playzi_core::companion::save_companion_settings(&db, &settings);
    }
}

pub fn toggle_companion_window_inner(
    app: &AppHandle,
    show: Option<bool>,
) -> Result<bool, String> {
    let runtime = app.state::<AppRuntime>();
    let settings = runtime
        .state
        .db()
        .map(|db| {
            playzi_core::companion::load_companion_settings(
                &db,
                playzi_core::playback_session::DEFAULT_PROFILE_ID,
            )
        })
        .unwrap_or_default();
    let monitors = collect_tauri_monitors(app);
    let resolved = playzi_core::companion::resolve_companion_placement(
        &monitors,
        &settings.monitor_placements,
        settings.last_monitor_id.as_deref(),
        (
            playzi_core::companion::DEFAULT_COMPANION_WIDTH,
            playzi_core::companion::DEFAULT_COMPANION_HEIGHT,
        ),
    );

    if let Some(win) = app.get_webview_window(COMPANION_WINDOW_LABEL) {
        let should_open = match show {
            Some(v) => v,
            None => !win.is_visible().unwrap_or(true),
        };
        if !should_open {
            persist_companion_window_placement(&win, app);
            let _ = win.close();
            return Ok(false);
        }
        if resolved.relocated {
            let _ = win.set_position(tauri::PhysicalPosition::new(resolved.x, resolved.y));
        }
        let _ = win.show();
        let _ = win.unminimize();
        return Ok(true);
    }
    if show == Some(false) {
        return Ok(false);
    }
    let mut builder = WebviewWindowBuilder::new(
        app,
        COMPANION_WINDOW_LABEL,
        WebviewUrl::App("companion.html".into()),
    )
    .title(if crate::is_dev_isolated() {
        "Playzi Compañera (Dev)"
    } else {
        "Playzi Compañera"
    })
    .inner_size(resolved.width, resolved.height)
    .min_inner_size(190.0, 230.0)
    .decorations(false)
    .transparent(true)
    .always_on_top(true)
    .skip_taskbar(true)
    .resizable(true)
    .shadow(false);

    if !monitors.is_empty() {
        builder = builder.position(resolved.x as f64, resolved.y as f64);
    }

    let root_dir = runtime.root_dir.clone();
    if let Some(dir) = crate::dev_webview_data_dir(&root_dir) {
        let _ = std::fs::create_dir_all(&dir);
        builder = builder.data_directory(dir);
    }

    let win = builder
        .build()
        .map_err(|e| format!("No se pudo abrir la ventana Compañera: {e}"))?;
    if !monitors.is_empty() {
        let _ = win.set_position(tauri::PhysicalPosition::new(resolved.x, resolved.y));
    }

    let app_for_ev = app.clone();
    let win_for_ev = win.clone();
    win.on_window_event(move |ev| {
        if matches!(
            ev,
            tauri::WindowEvent::Moved(_)
                | tauri::WindowEvent::Resized(_)
                | tauri::WindowEvent::CloseRequested { .. }
        ) {
            persist_companion_window_placement(&win_for_ev, &app_for_ev);
        }
    });

    Ok(true)
}

#[tauri::command]
pub async fn toggle_companion_window(app: AppHandle, show: Option<bool>) -> Result<Value, String> {
    let active = toggle_companion_window_inner(&app, show)?;
    Ok(json!({ "active": active }))
}

#[tauri::command]
pub fn set_companion_scale(
    app: AppHandle,
    runtime: State<'_, AppRuntime>,
    scale: f64,
) -> Result<Value, String> {
    let clamped = playzi_core::companion::clamp_scale(scale);
    let target_w = playzi_core::companion::DEFAULT_COMPANION_WIDTH * clamped;
    let target_h = playzi_core::companion::DEFAULT_COMPANION_HEIGHT * clamped;
    if let Some(win) = app.get_webview_window(COMPANION_WINDOW_LABEL) {
        let _ = win.set_size(tauri::LogicalSize::new(target_w, target_h));
        let monitors = collect_tauri_monitors(&app);
        let db = runtime.state.db().map_err(|e| e.to_string())?;
        let mut settings = playzi_core::companion::load_companion_settings(
            &db,
            playzi_core::playback_session::DEFAULT_PROFILE_ID,
        );
        let cur_mon = win
            .current_monitor()
            .ok()
            .flatten()
            .map(|m| monitor_id_from_tauri(&m))
            .or_else(|| settings.last_monitor_id.clone());
        let resolved = playzi_core::companion::resolve_companion_placement(
            &monitors,
            &settings.monitor_placements,
            cur_mon.as_deref(),
            (target_w, target_h),
        );
        let _ = win.set_position(tauri::PhysicalPosition::new(resolved.x, resolved.y));
        settings.last_monitor_id = Some(resolved.monitor_id.clone());
        settings.monitor_placements.insert(
            resolved.monitor_id.clone(),
            playzi_core::companion::MonitorPlacement {
                monitor_id: resolved.monitor_id,
                x: resolved.x,
                y: resolved.y,
                width: target_w,
                height: target_h,
                scale: clamped,
                updated_at: chrono::Local::now().to_rfc3339(),
            },
        );
        playzi_core::companion::save_companion_settings(&db, &settings)
            .map_err(|e| e.to_string())?;
    }
    Ok(json!({ "ok": true, "scale": clamped, "width": target_w, "height": target_h }))
}

#[tauri::command]
pub fn set_companion_click_through(app: AppHandle, enabled: bool) -> Result<Value, String> {
    if let Some(win) = app.get_webview_window(COMPANION_WINDOW_LABEL) {
        win.set_ignore_cursor_events(enabled)
            .map_err(|e| format!("No se pudo cambiar modo click-through: {e}"))?;
        return Ok(json!({ "enabled": enabled }));
    }
    Ok(json!({ "enabled": false }))
}

/// Saves Netscape-formatted browser cookies into `data/private/playzi_browser_cookies.txt`,
/// refreshes the private cookie cache, checks YouTube Music auth, and emits `auth-status`.
#[tauri::command]
pub async fn save_browser_cookies(
    netscape_content: String,
    runtime: State<'_, AppRuntime>,
    app: AppHandle,
) -> Result<Value, String> {
    let jar = CookieJar::parse(&netscape_content);
    if jar.is_empty() {
        return Err("No se encontraron cookies Netscape validas.".into());
    }

    persist_cookie_jar(&jar, runtime.inner())?;
    check_and_emit_auth(runtime.inner(), &app).await
}

mod auth;
mod router;
mod routes_catalog;
mod routes_companion;
mod routes_music;
mod routes_phase4;
mod routes_realtime;
#[cfg(test)]
mod tests;

use self::auth::{check_and_emit_auth, persist_cookie_jar, try_import_cookies_from_system_browser};
use self::router::{RouteDispatch, extract_playlist_id, resolve_playlist_or_mix_for_api};

pub use self::auth::open_auth_window_inner;

#[cfg(test)]
mod external_url_tests {
    use super::validate_external_http_url;

    #[test]
    fn external_url_allows_only_http_and_https() {
        assert_eq!(
            validate_external_http_url("https://ko-fi.com/clarexhareki").unwrap(),
            "https://ko-fi.com/clarexhareki"
        );
        assert!(validate_external_http_url("http://example.com").is_ok());
        assert!(validate_external_http_url("javascript:alert(1)").is_err());
        assert!(validate_external_http_url("file:///C:/Windows/win.ini").is_err());
        assert!(validate_external_http_url("not a url").is_err());
    }
}
pub use self::router::dispatch_api_request;
