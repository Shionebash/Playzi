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
    list_playlists, remove_item, rename_playlist, reorder_items, sync_playlist_items,
};
use playzi_core::youtube::{delete_channel, extract_video_id, list_channels, list_feed};
use serde_json::{Value, json};
use tauri::{AppHandle, Emitter, Manager, State, WebviewUrl, WebviewWindow, WebviewWindowBuilder};
use url::Url;

use crate::media_controls;
use crate::runtime::AppRuntime;
use crate::updater::DesktopUpdater;

pub const AUTH_WINDOW_LABEL: &str = "auth-google";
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
            .unwrap_or(true);
        let status = updater
            .check_and_install(app.clone(), auto_install, true)
            .await;
        return serde_json::to_value(status).map_err(|e| e.to_string());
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
pub fn open_auth_window(app: AppHandle) -> Result<Value, String> {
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
pub fn player_status(runtime: State<'_, AppRuntime>) -> Result<Value, String> {
    Ok(json!({
        "state": runtime.player.playback_state(),
        "capabilities": runtime.player.capabilities(),
    }))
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
        .check_and_install(app, auto_install.unwrap_or(true), true)
        .await;
    serde_json::to_value(status).map_err(|e| e.to_string())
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
mod routes_music;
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
