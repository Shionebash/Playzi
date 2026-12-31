use std::collections::HashMap;
use std::fs;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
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

const COMPANION_CHAT_CARD_EXTRA_WIDTH: f64 = 288.0; // 264px card + 12px transparent gap + 12px shadow margin

#[derive(Default, Clone, Copy)]
struct CompanionChatLayout {
    open: bool,
    side_left: bool,
    extra_logical_w: f64,
}

static COMPANION_CHAT_LAYOUT: std::sync::Mutex<CompanionChatLayout> =
    std::sync::Mutex::new(CompanionChatLayout {
        open: false,
        side_left: true,
        extra_logical_w: 0.0,
    });

static COMPANION_PLACEMENT_SEQ: AtomicU64 = AtomicU64::new(0);
static COMPANION_CLICK_THROUGH: AtomicBool = AtomicBool::new(false);
static COMPANION_POINTER_GEN: AtomicU64 = AtomicU64::new(0);

fn start_companion_pointer_tracker(app: AppHandle) {
    let tracker_gen = COMPANION_POINTER_GEN.fetch_add(1, Ordering::Relaxed) + 1;
    tauri::async_runtime::spawn(async move {
        let mut last_cursor: Option<(f64, f64)> = None;
        let mut last_inside: Option<bool> = None;
        loop {
            if COMPANION_POINTER_GEN.load(Ordering::Relaxed) != tracker_gen {
                break;
            }
            let Some(win) = app.get_webview_window(COMPANION_WINDOW_LABEL) else {
                break;
            };
            if !win.is_visible().unwrap_or(false) {
                tokio::time::sleep(Duration::from_millis(150)).await;
                continue;
            }
            if let (Ok(cursor), Ok(pos), Ok(size)) =
                (win.cursor_position(), win.outer_position(), win.inner_size())
            {
                let cx = cursor.x;
                let cy = cursor.y;
                let win_x = pos.x as f64;
                let win_y = pos.y as f64;
                let win_w = size.width as f64;
                let win_h = size.height as f64;
                let inside = cx >= win_x && cx <= win_x + win_w && cy >= win_y && cy <= win_y + win_h;

                let unchanged = match (last_cursor, last_inside) {
                    (Some((lx, ly)), Some(li)) => {
                        li == inside && (cx - lx).abs() <= 1.0 && (cy - ly).abs() <= 1.0
                    }
                    _ => false,
                };
                if !unchanged {
                    last_cursor = Some((cx, cy));
                    last_inside = Some(inside);
                    let head_x = win_x + win_w * 0.5;
                    let head_y = win_y + win_h * 0.38;
                    let (mon_w, mon_h) = win
                        .current_monitor()
                        .ok()
                        .flatten()
                        .map(|m| {
                            let s = m.size();
                            (s.width as f64, s.height as f64)
                        })
                        .unwrap_or((1920.0, 1080.0));
                    let scale_x = (mon_w * 0.42).max(320.0);
                    let scale_y = (mon_h * 0.42).max(240.0);
                    let x = ((2.0 / std::f64::consts::PI) * ((cx - head_x) / scale_x).atan())
                        .clamp(-1.0, 1.0);
                    let y = ((2.0 / std::f64::consts::PI) * ((cy - head_y) / scale_y).atan())
                        .clamp(-1.0, 1.0);
                    let _ = app.emit_to(
                        COMPANION_WINDOW_LABEL,
                        "companion-global-pointer",
                        json!({ "x": x, "y": y, "inside": inside }),
                    );
                }
            }
            tokio::time::sleep(Duration::from_millis(33)).await;
        }
    });
}

fn persist_companion_window_placement(win: &WebviewWindow, app: &AppHandle) {
    let Ok(pos) = win.outer_position() else {
        return;
    };
    let Ok(size) = win.inner_size() else {
        return;
    };
    let scale_factor = win.scale_factor().unwrap_or(1.0).max(0.5);
    let layout = *COMPANION_CHAT_LAYOUT
        .lock()
        .unwrap_or_else(|e| e.into_inner());
    let mut logical_w = (size.width as f64) / scale_factor;
    let logical_h = (size.height as f64) / scale_factor;
    let mut base_x = pos.x;
    if layout.open {
        logical_w = (logical_w - layout.extra_logical_w).max(120.0);
        if layout.side_left {
            base_x = pos.x + (layout.extra_logical_w * scale_factor).round() as i32;
        }
    }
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
                x: base_x,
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
        if show.is_none() && COMPANION_CLICK_THROUGH.swap(false, Ordering::Relaxed) {
            let _ = win.set_ignore_cursor_events(false);
            let _ = app.emit("companion-click-through", json!({ "enabled": false }));
            let _ = win.show();
            let _ = win.set_focus();
            start_companion_pointer_tracker(app.clone());
            return Ok(true);
        }
        let should_open = match show {
            Some(v) => v,
            None => !win.is_visible().unwrap_or(true),
        };
        if !should_open {
            COMPANION_POINTER_GEN.fetch_add(1, Ordering::Relaxed);
            persist_companion_window_placement(&win, app);
            *COMPANION_CHAT_LAYOUT
                .lock()
                .unwrap_or_else(|e| e.into_inner()) = CompanionChatLayout::default();
            COMPANION_CLICK_THROUGH.store(false, Ordering::Relaxed);
            let _ = app.emit("companion-click-through", json!({ "enabled": false }));
            let _ = win.close();
            return Ok(false);
        }
        if COMPANION_CLICK_THROUGH.swap(false, Ordering::Relaxed) {
            let _ = win.set_ignore_cursor_events(false);
            let _ = app.emit("companion-click-through", json!({ "enabled": false }));
        }
        if resolved.relocated {
            let _ = win.set_position(tauri::PhysicalPosition::new(resolved.x, resolved.y));
        }
        let _ = win.show();
        let _ = win.unminimize();
        let _ = win.set_focus();
        start_companion_pointer_tracker(app.clone());
        return Ok(true);
    }
    if show == Some(false) {
        return Ok(false);
    }
    *COMPANION_CHAT_LAYOUT
        .lock()
        .unwrap_or_else(|e| e.into_inner()) = CompanionChatLayout::default();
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
    .visible(false)
    .decorations(false)
    .transparent(true)
    .always_on_top(true)
    .skip_taskbar(true)
    .resizable(true)
    .shadow(false);

    let root_dir = runtime.root_dir.clone();
    #[cfg(feature = "ui-bench")]
    if root_dir.ends_with("target/benchmarks/ui-profile")
        && std::env::var("PLAYZI_DEV").as_deref() == Ok("1")
        && std::env::var("PLAYZI_UI_BENCH").as_deref() == Ok("combined")
    {
        builder = builder.initialization_script(include_str!("../floating_bench.js"));
    }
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
    COMPANION_CLICK_THROUGH.store(false, Ordering::Relaxed);
    let _ = app.emit("companion-click-through", json!({ "enabled": false }));
    let _ = win.show();
    let _ = win.set_focus();
    start_companion_pointer_tracker(app.clone());

    let app_for_ev = app.clone();
    let win_for_ev = win.clone();
    win.on_window_event(move |ev| match ev {
        tauri::WindowEvent::Moved(_) | tauri::WindowEvent::Resized(_) => {
            let seq = COMPANION_PLACEMENT_SEQ.fetch_add(1, Ordering::Relaxed) + 1;
            let app_bg = app_for_ev.clone();
            let win_bg = win_for_ev.clone();
            tauri::async_runtime::spawn(async move {
                tokio::time::sleep(Duration::from_millis(300)).await;
                if COMPANION_PLACEMENT_SEQ.load(Ordering::Relaxed) == seq {
                    persist_companion_window_placement(&win_bg, &app_bg);
                }
            });
        }
        tauri::WindowEvent::CloseRequested { .. } => {
            COMPANION_POINTER_GEN.fetch_add(1, Ordering::Relaxed);
            COMPANION_PLACEMENT_SEQ.fetch_add(1, Ordering::Relaxed);
            persist_companion_window_placement(&win_for_ev, &app_for_ev);
            *COMPANION_CHAT_LAYOUT
                .lock()
                .unwrap_or_else(|e| e.into_inner()) = CompanionChatLayout::default();
        }
        _ => {}
    });

    Ok(true)
}

pub fn focus_companion_assistant_inner(app: &AppHandle) -> Result<bool, String> {
    let active = toggle_companion_window_inner(app, Some(true))?;
    let _ = app.emit("companion-open-assistant", json!({ "focus": true }));
    Ok(active)
}

#[tauri::command]
pub async fn show_main_window(app: AppHandle) -> Result<Value, String> {
    crate::ensure_main_window(&app)?;
    Ok(json!({ "ok": true }))
}

#[tauri::command]
pub async fn toggle_companion_window(app: AppHandle, show: Option<bool>) -> Result<Value, String> {
    let active = toggle_companion_window_inner(&app, show)?;
    Ok(json!({ "active": active }))
}

#[tauri::command]
pub fn set_companion_chat_open(app: AppHandle, open: bool) -> Result<Value, String> {
    let Some(win) = app.get_webview_window(COMPANION_WINDOW_LABEL) else {
        *COMPANION_CHAT_LAYOUT
            .lock()
            .unwrap_or_else(|e| e.into_inner()) = CompanionChatLayout::default();
        return Ok(json!({ "ok": true, "open": false, "side": "left" }));
    };
    let pos = win.outer_position().map_err(|e| e.to_string())?;
    let size = win.inner_size().map_err(|e| e.to_string())?;
    let sf = win.scale_factor().unwrap_or(1.0).max(0.5);
    let monitor = win
        .current_monitor()
        .ok()
        .flatten()
        .or_else(|| app.primary_monitor().ok().flatten());

    let mut action: Option<(i32, i32, f64, f64, bool, bool)> = None;
    let resp_open;
    let resp_side_left;
    {
        let mut layout = COMPANION_CHAT_LAYOUT
            .lock()
            .unwrap_or_else(|e| e.into_inner());
        if open && !layout.open {
            let extra_phys = (COMPANION_CHAT_CARD_EXTRA_WIDTH * sf).round() as i32;
            let new_logical_w = (size.width as f64 / sf) + COMPANION_CHAT_CARD_EXTRA_WIDTH;
            let logical_h = size.height as f64 / sf;
            let new_phys_w = size.width as i32 + extra_phys;
            let (side_left, new_x) = if let Some(mon) = monitor {
                let mon_x = mon.position().x;
                let mon_w = mon.size().width as i32;
                let left_space = pos.x - mon_x;
                let right_space = (mon_x + mon_w) - (pos.x + size.width as i32);
                let use_left = if left_space >= extra_phys {
                    true
                } else if right_space >= extra_phys {
                    false
                } else {
                    left_space >= right_space
                };
                let max_x = (mon_x + mon_w - new_phys_w).max(mon_x);
                let raw_x = if use_left { pos.x - extra_phys } else { pos.x };
                (use_left, raw_x.clamp(mon_x, max_x))
            } else {
                (true, pos.x - extra_phys)
            };
            *layout = CompanionChatLayout {
                open: true,
                side_left,
                extra_logical_w: COMPANION_CHAT_CARD_EXTRA_WIDTH,
            };
            resp_open = true;
            resp_side_left = side_left;
            action = Some((new_x, pos.y, new_logical_w, logical_h, true, side_left));
        } else if !open && layout.open {
            let prev = *layout;
            *layout = CompanionChatLayout::default();
            let base_logical_w = ((size.width as f64 / sf) - prev.extra_logical_w).max(190.0);
            let logical_h = size.height as f64 / sf;
            let delta_phys = (prev.extra_logical_w * sf).round() as i32;
            let next_x = if prev.side_left {
                pos.x + delta_phys
            } else {
                pos.x
            };
            resp_open = false;
            resp_side_left = prev.side_left;
            action = Some((next_x, pos.y, base_logical_w, logical_h, false, prev.side_left));
        } else {
            resp_open = layout.open;
            resp_side_left = layout.side_left;
        }
    }

    if let Some((target_x, target_y, target_w, target_h, expanding, _side_left)) = action {
        if expanding {
            if target_x != pos.x {
                let _ = win.set_position(tauri::PhysicalPosition::new(target_x, target_y));
            }
            let _ = win.set_size(tauri::LogicalSize::new(target_w, target_h));
        } else {
            let _ = win.set_size(tauri::LogicalSize::new(target_w, target_h));
            if target_x != pos.x {
                let _ = win.set_position(tauri::PhysicalPosition::new(target_x, target_y));
            }
        }
    }

    Ok(json!({
        "ok": true,
        "open": resp_open,
        "side": if resp_side_left { "left" } else { "right" }
    }))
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
        let layout = *COMPANION_CHAT_LAYOUT
            .lock()
            .unwrap_or_else(|e| e.into_inner());
        let sf = win.scale_factor().unwrap_or(1.0).max(0.5);
        let actual_w = if layout.open {
            target_w + layout.extra_logical_w
        } else {
            target_w
        };
        let _ = win.set_size(tauri::LogicalSize::new(actual_w, target_h));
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
        let actual_x = if layout.open && layout.side_left {
            resolved.x - (layout.extra_logical_w * sf).round() as i32
        } else {
            resolved.x
        };
        let _ = win.set_position(tauri::PhysicalPosition::new(actual_x, resolved.y));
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

pub fn set_companion_click_through_inner(
    app: &AppHandle,
    enabled: Option<bool>,
) -> Result<bool, String> {
    if let Some(win) = app.get_webview_window(COMPANION_WINDOW_LABEL) {
        let next = enabled.unwrap_or_else(|| !COMPANION_CLICK_THROUGH.load(Ordering::Relaxed));
        win.set_ignore_cursor_events(next)
            .map_err(|e| format!("No se pudo cambiar modo click-through: {e}"))?;
        COMPANION_CLICK_THROUGH.store(next, Ordering::Relaxed);
        let _ = app.emit("companion-click-through", json!({ "enabled": next }));
        return Ok(next);
    }
    COMPANION_CLICK_THROUGH.store(false, Ordering::Relaxed);
    let _ = app.emit("companion-click-through", json!({ "enabled": false }));
    Ok(false)
}

#[tauri::command]
pub fn set_companion_click_through(
    app: AppHandle,
    enabled: Option<bool>,
) -> Result<Value, String> {
    let active = set_companion_click_through_inner(&app, enabled)?;
    Ok(json!({ "enabled": active }))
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
