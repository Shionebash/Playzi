pub mod commands;
pub mod deeplink;
pub mod diagnostics;
mod libmpv_bench;
#[cfg(feature = "p7-audio")]
mod rust_audio_bench;
#[cfg(feature = "p7-audio")]
mod p7;
pub mod libmpv_host;
pub mod media_controls;
pub mod runtime;
pub mod session_controller;
pub mod tray;
pub mod updater;

use std::path::{Path, PathBuf};
use std::time::Duration;

use tauri::{Emitter, Manager, WebviewUrl, WebviewWindowBuilder};
use url::Url;

use crate::runtime::{AppRuntime, resolve_playzi_root};
use crate::updater::DesktopUpdater;

/// Returns true when running an isolated dev instance (debug builds by default,
/// or when `PLAYZI_DEV=1|true|yes`; can be forced off with `PLAYZI_DEV=0|false|no`).
pub fn is_dev_isolated() -> bool {
    if let Ok(raw) = std::env::var("PLAYZI_DEV") {
        let v = raw.trim().to_ascii_lowercase();
        if matches!(v.as_str(), "0" | "false" | "no") {
            return false;
        }
        if matches!(v.as_str(), "1" | "true" | "yes") {
            return true;
        }
    }
    cfg!(debug_assertions)
}

/// Separate WebView2 user-data directory for dev runs so they never collide with
/// an installed Playzi instance sharing `%LOCALAPPDATA%\com.playzi.desktop`.
pub fn dev_webview_data_dir(root: &Path) -> Option<PathBuf> {
    if is_dev_isolated() {
        Some(root.join("data").join("webview-dev"))
    } else {
        None
    }
}

/// In dev-isolated runs on Windows, reuse binaries (`yt-dlp`, `ffmpeg`, `ffprobe`)
/// from an existing local Playzi installation and seed cookies once if missing.
#[cfg(windows)]
fn configure_dev_environment(root: &Path) {
    if !is_dev_isolated() {
        return;
    }
    let Ok(local_app_data) = std::env::var("LOCALAPPDATA") else {
        return;
    };
    let installed_root = PathBuf::from(local_app_data).join("Playzi");
    let installed_bin = installed_root.join("bin");
    if installed_bin.is_dir() {
        let bin_str = installed_bin.to_string_lossy().to_string();
        let current_path = std::env::var("PATH").unwrap_or_default();
        let already_in_path = current_path
            .split(';')
            .any(|p| p.eq_ignore_ascii_case(&bin_str));
        if !already_in_path {
            let new_path = if current_path.is_empty() {
                bin_str
            } else {
                format!("{bin_str};{current_path}")
            };
            // SAFETY: Called once at the very start of `run()` before spawning threads.
            unsafe {
                std::env::set_var("PATH", new_path);
            }
        }
    }

    let dev_cookies = root
        .join("data")
        .join("private")
        .join("playzi_browser_cookies.txt");
    let installed_cookies = installed_root
        .join("data")
        .join("private")
        .join("playzi_browser_cookies.txt");
    if !dev_cookies.exists() && installed_cookies.is_file() {
        if let Some(parent) = dev_cookies.parent() {
            let _ = std::fs::create_dir_all(parent);
        }
        let _ = std::fs::copy(&installed_cookies, &dev_cookies);
    }
}

#[cfg(not(windows))]
fn configure_dev_environment(_root: &Path) {}

fn percent_decode_utf8(input: &str) -> String {
    let bytes = input.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] == b'%' && i + 2 < bytes.len() {
            if let Ok(hex) = std::str::from_utf8(&bytes[i + 1..i + 3]) {
                if let Ok(val) = u8::from_str_radix(hex, 16) {
                    out.push(val);
                    i += 3;
                    continue;
                }
            }
        }
        out.push(bytes[i]);
        i += 1;
    }
    String::from_utf8_lossy(&out).into_owned()
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let root = resolve_playzi_root();
    let startup_deeplink = deeplink::extract_deeplink_from_args();
    if let Some(ref raw_url) = startup_deeplink
        && deeplink::try_forward_to_running_instance(&root, raw_url)
    {
        return;
    }
    let initial_deeplink = startup_deeplink
        .as_deref()
        .and_then(deeplink::parse_playzi_deeplink);
    let root_for_deeplink = root.clone();

    let initial_cfg = playzi_core::config::AppConfig::load_from_root(&root);
    configure_dev_environment(&root);
    configure_webview_gpu_args(initial_cfg.hardware_acceleration);

    let app_runtime = AppRuntime::initialize(root).expect("failed to initialize Playzi core runtime");
    let desktop_updater = DesktopUpdater::new();
    let thumbs_for_proto = app_runtime.thumbs.clone();
    let player_for_proto = app_runtime.player.clone();
    let config_for_companion_proto = app_runtime.config.clone();
    let stream_client = playzi_core::player::build_stream_proxy_client()
        .expect("failed to initialize stream proxy HTTP client");

    tauri::Builder::default()
        .plugin(tauri_plugin_global_shortcut::Builder::new().build())
        .manage(app_runtime.clone())
        .manage(desktop_updater.clone())
        .manage(app_runtime.native_host.clone())
        .manage(tray::PipWindowState::default())
        .manage(deeplink::PendingDeepLink::new(initial_deeplink))
        .register_asynchronous_uri_scheme_protocol("playzi-companion", move |_ctx, request, responder| {
            let cfg = config_for_companion_proto.clone();
            let req_uri = request.uri().to_string();
            let cors_origin = allowed_webview_origin_for(
                request.headers().get("origin").and_then(|v| v.to_str().ok()),
            );
            tauri::async_runtime::spawn(async move {
                let parsed = Url::parse(&req_uri).ok();
                let raw_path = parsed
                    .as_ref()
                    .map(|u| u.path().trim_start_matches('/').to_string())
                    .unwrap_or_default();
                let decoded_path = percent_decode_utf8(&raw_path);
                let Some((pack_id, rel_path)) = decoded_path.split_once('/') else {
                    let resp = tauri::http::Response::builder()
                        .status(400)
                        .body(b"invalid companion asset path".to_vec())
                        .unwrap();
                    responder.respond(resp);
                    return;
                };
                let data_dir = cfg.snapshot().data_dir;
                let resolved = if pack_id == "_runtime" {
                    playzi_core::companion::resolve_runtime_asset_path(&data_dir, rel_path)
                } else {
                    playzi_core::companion::resolve_pack_asset_path(&data_dir, pack_id, rel_path)
                };
                match resolved {
                    Ok(asset_path) => match tokio::fs::read(&asset_path).await {
                        Ok(bytes) => {
                            let is_model3 = pack_id != "_runtime"
                                && rel_path.to_ascii_lowercase().ends_with(".model3.json");
                            let bytes = if is_model3 {
                                asset_path
                                    .parent()
                                    .and_then(|dir| {
                                        playzi_core::companion::enrich_model3_json_for_pack(
                                            dir, &bytes,
                                        )
                                    })
                                    .unwrap_or(bytes)
                            } else {
                                bytes
                            };
                            let mime = playzi_core::companion::content_type_for_pack_file(rel_path);
                            let cache_control = if pack_id == "_runtime" {
                                "private, max-age=86400"
                            } else if is_model3 {
                                "no-cache"
                            } else {
                                "private, max-age=300"
                            };
                            let resp = tauri::http::Response::builder()
                                .status(200)
                                .header("Content-Type", mime)
                                .header("Cache-Control", cache_control)
                                .header("Access-Control-Allow-Origin", &cors_origin)
                                .body(bytes)
                                .unwrap();
                            responder.respond(resp);
                        }
                        Err(_) => {
                            let resp = tauri::http::Response::builder()
                                .status(404)
                                .body(b"not found".to_vec())
                                .unwrap();
                            responder.respond(resp);
                        }
                    },
                    Err(playzi_core::error::CoreError::NotFound(_)) => {
                        let resp = tauri::http::Response::builder()
                            .status(404)
                            .body(b"not found".to_vec())
                            .unwrap();
                        responder.respond(resp);
                    }
                    Err(_) => {
                        let resp = tauri::http::Response::builder()
                            .status(403)
                            .body(b"forbidden".to_vec())
                            .unwrap();
                        responder.respond(resp);
                    }
                }
            });
        })
        .register_asynchronous_uri_scheme_protocol("playzi-thumb", move |_ctx, request, responder| {
            let thumbs = thumbs_for_proto.clone();
            let req_uri = request.uri().to_string();
            let cors_origin = allowed_webview_origin_for(
                request.headers().get("origin").and_then(|v| v.to_str().ok()),
            );
            tauri::async_runtime::spawn(async move {
                let target_url = Url::parse(&req_uri)
                    .ok()
                    .and_then(|u| {
                        u.query_pairs()
                            .find(|(k, _)| k == "url")
                            .map(|(_, v)| v.into_owned())
                    });

                let Some(url) = target_url else {
                    let resp = tauri::http::Response::builder()
                        .status(400)
                        .body(b"missing url parameter".to_vec())
                        .unwrap();
                    responder.respond(resp);
                    return;
                };

                match thumbs.get_or_fetch(&url).await {
                    Ok(cached) => {
                        let resp = tauri::http::Response::builder()
                            .status(200)
                            .header("Content-Type", cached.content_type)
                            .header("Cache-Control", "public, max-age=86400")
                            .header("Access-Control-Allow-Origin", &cors_origin)
                            .body(cached.bytes)
                            .unwrap();
                        responder.respond(resp);
                    }
                    Err(err) => {
                        let resp = tauri::http::Response::builder()
                            .status(502)
                            .body(err.to_string().into_bytes())
                            .unwrap();
                        responder.respond(resp);
                    }
                }
            });
        })
        .register_asynchronous_uri_scheme_protocol("playzi-stream", move |ctx, request, responder| {
            let client = stream_client.clone();
            let player = player_for_proto.clone();
            let app_handle = ctx.app_handle().clone();
            let method = request.method().clone();
            let req_uri = request.uri().to_string();
            let cors_origin = allowed_webview_origin_for(
                request.headers().get("origin").and_then(|v| v.to_str().ok()),
            );
            let range_header = request
                .headers()
                .get("range")
                .and_then(|v| v.to_str().ok())
                .map(ToString::to_string);

            tauri::async_runtime::spawn(async move {
                if method == tauri::http::Method::OPTIONS {
                    let resp = tauri::http::Response::builder()
                        .status(204)
                        .header("Access-Control-Allow-Origin", &cors_origin)
                        .header("Access-Control-Allow-Methods", "GET, HEAD, OPTIONS")
                        .header("Access-Control-Allow-Headers", "Range, Content-Type")
                        .body(Vec::new())
                        .unwrap();
                    responder.respond(resp);
                    return;
                }

                let parsed_req = Url::parse(&req_uri).ok();
                // On Windows WebView2, custom URI schemes must be requested via http://<scheme>.localhost/
                // even though wry normalizes incoming request.uri() to <scheme>://localhost/.
                #[cfg(windows)]
                let proxy_prefix = "http://playzi-stream.localhost/".to_string();
                #[cfg(not(windows))]
                let proxy_prefix = "playzi-stream://localhost/".to_string();

                if let Some(u) = parsed_req.as_ref().filter(|u| u.path() == "/master.m3u8") {
                    let video_url = u
                        .query_pairs()
                        .find(|(k, _)| k == "v")
                        .map(|(_, v)| v.into_owned());
                    let audio_url = u
                        .query_pairs()
                        .find(|(k, _)| k == "a")
                        .map(|(_, v)| v.into_owned());
                    let meta = playzi_core::player::HlsMasterMeta {
                        vcodec: u
                            .query_pairs()
                            .find(|(k, _)| k == "vc")
                            .map(|(_, v)| v.into_owned()),
                        acodec: u
                            .query_pairs()
                            .find(|(k, _)| k == "ac")
                            .map(|(_, v)| v.into_owned()),
                        width: u
                            .query_pairs()
                            .find(|(k, _)| k == "w")
                            .and_then(|(_, v)| v.parse::<u32>().ok()),
                        height: u
                            .query_pairs()
                            .find(|(k, _)| k == "h")
                            .and_then(|(_, v)| v.parse::<u32>().ok()),
                        bandwidth: u
                            .query_pairs()
                            .find(|(k, _)| k == "bw")
                            .and_then(|(_, v)| v.parse::<u64>().ok()),
                    };
                    match (video_url, audio_url) {
                        (Some(v), Some(a)) if !v.is_empty() && !a.is_empty() => {
                            let body = playzi_core::player::build_hls_master_playlist_with_meta(
                                &v,
                                &a,
                                &proxy_prefix,
                                &meta,
                            )
                            .into_bytes();
                            let body_len = body.len().to_string();
                            let resp_body = if method == tauri::http::Method::HEAD {
                                Vec::new()
                            } else {
                                body
                            };
                            let resp = tauri::http::Response::builder()
                                .status(200)
                                .header("Content-Type", "application/vnd.apple.mpegurl")
                                .header("Content-Length", body_len)
                                .header("Access-Control-Allow-Origin", &cors_origin)
                                .header("Access-Control-Allow-Headers", "Range, Content-Type")
                                .body(resp_body)
                                .unwrap();
                            responder.respond(resp);
                        }
                        _ => {
                            let resp = tauri::http::Response::builder()
                                .status(400)
                                .header("Access-Control-Allow-Origin", &cors_origin)
                                .body(b"missing v or a parameter".to_vec())
                                .unwrap();
                            responder.respond(resp);
                        }
                    }
                    return;
                }

                if let Some(u) = parsed_req.as_ref().filter(|u| u.path() == "/manifest.mpd") {
                    let target_url = u
                        .query_pairs()
                        .find(|(k, _)| k == "url")
                        .map(|(_, v)| v.into_owned())
                        .unwrap_or_default();
                    let quality = u
                        .query_pairs()
                        .find(|(k, _)| k == "quality")
                        .map(|(_, v)| v.into_owned());
                    let audio_lang = u
                        .query_pairs()
                        .find(|(k, _)| k == "audio_lang")
                        .map(|(_, v)| v.into_owned())
                        .filter(|s| !s.trim().is_empty());
                    if target_url.is_empty() {
                        let resp = tauri::http::Response::builder()
                            .status(400)
                            .header("Access-Control-Allow-Origin", &cors_origin)
                            .body(b"missing url parameter".to_vec())
                            .unwrap();
                        responder.respond(resp);
                        return;
                    }
                    match player
                        .resolve_dash_manifest_with_lang(
                            &target_url,
                            quality.as_deref(),
                            &proxy_prefix,
                            audio_lang.as_deref(),
                        )
                        .await
                    {
                        Ok(mpd_xml) => {
                            let body = mpd_xml.into_bytes();
                            let body_len = body.len().to_string();
                            let resp_body = if method == tauri::http::Method::HEAD {
                                Vec::new()
                            } else {
                                body
                            };
                            let resp = tauri::http::Response::builder()
                                .status(200)
                                .header("Content-Type", "application/dash+xml")
                                .header("Content-Length", body_len)
                                .header("Access-Control-Allow-Origin", &cors_origin)
                                .header("Access-Control-Allow-Headers", "Range, Content-Type")
                                .body(resp_body)
                                .unwrap();
                            responder.respond(resp);
                        }
                        Err(err) => {
                            eprintln!("[playzi-stream] manifest.mpd error: {err}");
                            player.log_web_player(
                                "proxy",
                                "manifest_error",
                                &format!(
                                    "url={} q={} err={}",
                                    target_url,
                                    quality.as_deref().unwrap_or("best"),
                                    err
                                ),
                            );
                            let resp = tauri::http::Response::builder()
                                .status(502)
                                .header("Access-Control-Allow-Origin", &cors_origin)
                                .body(err.to_string().into_bytes())
                                .unwrap();
                            responder.respond(resp);
                        }
                    }
                    return;
                }

                if let Some(u) = parsed_req.as_ref().filter(|u| u.path() == "/yt-stream") {
                    let vid = u
                        .query_pairs()
                        .find(|(k, _)| k == "v")
                        .map(|(_, v)| v.into_owned())
                        .unwrap_or_default();
                    let itag = u
                        .query_pairs()
                        .find(|(k, _)| k == "itag")
                        .map(|(_, v)| v.into_owned())
                        .unwrap_or_default();
                    if vid.is_empty() || itag.is_empty() {
                        let resp = tauri::http::Response::builder()
                            .status(400)
                            .header("Access-Control-Allow-Origin", &cors_origin)
                            .body(b"missing v or itag parameter".to_vec())
                            .unwrap();
                        responder.respond(resp);
                        return;
                    }
                    let watch_url = format!("https://www.youtube.com/watch?v={vid}");
                    let mut entry = player.resolve_yt_stream_entry(&vid, &itag);
                    if entry.is_none() {
                        player.log_web_player(
                            "proxy",
                            "yt_stream_cache_miss",
                            &format!(
                                "vid={} itag={} range={}",
                                vid,
                                itag,
                                range_header.as_deref().unwrap_or("-")
                            ),
                        );
                        // Prefer upgrading directly via yt-dlp on mid-playback cache miss/expiry
                        // instead of re-injecting an unverified InnerTube IOS URL.
                        let _ = player.ensure_yt_stream_upgraded(&vid, &watch_url).await;
                        entry = player.resolve_yt_stream_entry(&vid, &itag);
                        if entry.is_none() {
                            let _ = player.resolve_stream(&watch_url, None, false).await;
                            entry = player.resolve_yt_stream_entry(&vid, &itag);
                        }
                    }
                    let Some(entry) = entry else {
                        player.log_web_player(
                            "proxy",
                            "yt_stream_404",
                            &format!(
                                "vid={} itag={} range={}",
                                vid,
                                itag,
                                range_header.as_deref().unwrap_or("-")
                            ),
                        );
                        let resp = tauri::http::Response::builder()
                            .status(404)
                            .header("Access-Control-Allow-Origin", &cors_origin)
                            .body(b"stream entry not found".to_vec())
                            .unwrap();
                        responder.respond(resp);
                        return;
                    };

                    // Video.js VHS probes DASH SegmentBase URLs without a Range header to detect
                    // the container type. Cap rangeless /yt-stream probes to 64 KiB for ALL upstream
                    // clients (IOS, WEB, YTMUSIC, TVHTML5) so the proxy never buffers a full video.
                    let effective_range = range_header
                        .as_deref()
                        .filter(|r| !r.trim().is_empty())
                        .or(Some("bytes=0-65535"));

                    let mut effective_entry = entry.clone();
                    let mut proxied_res = playzi_core::player::fetch_proxied_stream_with_ua(
                        &client,
                        &entry.url,
                        effective_range,
                        &proxy_prefix,
                        entry.user_agent.as_deref(),
                    )
                    .await;

                    let mut unrecoverable_403 = false;
                    if let Ok(ref proxied) = proxied_res
                        && matches!(proxied.status, 403 | 410)
                    {
                        let can_refresh = entry.can_refresh_on_403();
                        player.log_web_player(
                            "proxy",
                            "yt_stream_403",
                            &format!(
                                "vid={} itag={} status={} range={} upgraded={} verified={} len_mismatch={} can_refresh={}",
                                vid,
                                itag,
                                proxied.status,
                                effective_range.unwrap_or("-"),
                                entry.upgraded,
                                entry.verified,
                                entry.len_mismatch,
                                can_refresh
                            ),
                        );
                        if can_refresh {
                            match player.ensure_yt_stream_upgraded(&vid, &watch_url).await {
                                Ok(()) => match player.resolve_yt_stream_entry(&vid, &itag) {
                                    Some(upgraded_entry) if upgraded_entry.url != entry.url => {
                                        effective_entry = upgraded_entry.clone();
                                        proxied_res = playzi_core::player::fetch_proxied_stream_with_ua(
                                            &client,
                                            &upgraded_entry.url,
                                            effective_range,
                                            &proxy_prefix,
                                            upgraded_entry.user_agent.as_deref(),
                                        )
                                        .await;
                                        let retry_outcome = match &proxied_res {
                                            Ok(r) => format!("status={}", r.status),
                                            Err(e) => format!("err={e}"),
                                        };
                                        player.log_web_player(
                                            "proxy",
                                            "yt_stream_403_retry",
                                            &format!(
                                                "vid={} itag={} range={} {}",
                                                vid,
                                                itag,
                                                effective_range.unwrap_or("-"),
                                                retry_outcome
                                            ),
                                        );
                                    }
                                    Some(latest_entry) => {
                                        effective_entry = latest_entry;
                                        unrecoverable_403 = true;
                                        player.log_web_player(
                                            "proxy",
                                            "yt_stream_403_no_new_url",
                                            &format!("vid={} itag={} reason=same_url", vid, itag),
                                        );
                                    }
                                    None => {
                                        unrecoverable_403 = true;
                                        player.log_web_player(
                                            "proxy",
                                            "yt_stream_403_no_new_url",
                                            &format!(
                                                "vid={} itag={} reason=itag_missing_after_upgrade",
                                                vid, itag
                                            ),
                                        );
                                    }
                                },
                                Err(err) => {
                                    player.log_web_player(
                                        "proxy",
                                        "yt_stream_403_upgrade_err",
                                        &format!("vid={} itag={} err={}", vid, itag, err),
                                    );
                                }
                            }
                        }
                        if let Ok(ref current_proxied) = proxied_res
                            && current_proxied.status == 403
                            && effective_entry.upgraded
                            && !effective_entry.len_mismatch
                        {
                            // Freshly upgraded yt-dlp URLs can hit a transient edge 403 right after
                            // swap (either on the immediate post-upgrade retry or on later chunks);
                            // one short retry prevents VHS from dropping the segment and stalling
                            // ~40s later when the initial buffer drains.
                            tokio::time::sleep(Duration::from_millis(350)).await;
                            proxied_res = playzi_core::player::fetch_proxied_stream_with_ua(
                                &client,
                                &effective_entry.url,
                                effective_range,
                                &proxy_prefix,
                                effective_entry.user_agent.as_deref(),
                            )
                            .await;
                            let retry_outcome = match &proxied_res {
                                Ok(r) => format!("status={}", r.status),
                                Err(e) => format!("err={e}"),
                            };
                            player.log_web_player(
                                "proxy",
                                "yt_stream_403_transient_retry",
                                &format!(
                                    "vid={} itag={} range={} {}",
                                    vid,
                                    itag,
                                    effective_range.unwrap_or("-"),
                                    retry_outcome
                                ),
                            );
                        }
                    }

                    match proxied_res {
                        Ok(proxied) => {
                            if proxied.status >= 400 {
                                eprintln!(
                                    "[playzi-stream] yt-stream HTTP {} for {} itag={}",
                                    proxied.status, vid, itag
                                );
                                player.log_web_player(
                                    "proxy",
                                    "yt_stream_http_err",
                                    &format!(
                                        "vid={} itag={} status={} range={} upgraded={} verified={} len_mismatch={}",
                                        vid,
                                        itag,
                                        proxied.status,
                                        effective_range.unwrap_or("-"),
                                        effective_entry.upgraded,
                                        effective_entry.verified,
                                        effective_entry.len_mismatch
                                    ),
                                );
                                if matches!(proxied.status, 403 | 410)
                                    && (effective_entry.len_mismatch || unrecoverable_403)
                                {
                                    let _ = app_handle.emit(
                                        "playzi://stream-len-mismatch",
                                        serde_json::json!({ "vid": vid, "itag": itag }),
                                    );
                                }
                            }
                            let mut builder = tauri::http::Response::builder()
                                .status(proxied.status)
                                .header("Content-Type", proxied.content_type)
                                .header("Content-Length", proxied.bytes.len().to_string())
                                .header("Access-Control-Allow-Origin", &cors_origin)
                                .header("Access-Control-Allow-Headers", "Range, Content-Type")
                                .header(
                                    "Access-Control-Expose-Headers",
                                    "Content-Length, Content-Range, Accept-Ranges",
                                );
                            if let Some(cr) = proxied.content_range {
                                builder = builder.header("Content-Range", cr);
                            }
                            if let Some(ar) = proxied.accept_ranges {
                                builder = builder.header("Accept-Ranges", ar);
                            }
                            let resp_body = if method == tauri::http::Method::HEAD {
                                Vec::new()
                            } else {
                                proxied.bytes
                            };
                            let resp = builder.body(resp_body).unwrap();
                            responder.respond(resp);
                        }
                        Err(err) => {
                            eprintln!("[playzi-stream] yt-stream proxy error: {err}");
                            player.log_web_player(
                                "proxy",
                                "yt_stream_proxy_err",
                                &format!(
                                    "vid={} itag={} range={} err={}",
                                    vid,
                                    itag,
                                    effective_range.unwrap_or("-"),
                                    err
                                ),
                            );
                            let resp = tauri::http::Response::builder()
                                .status(502)
                                .header("Access-Control-Allow-Origin", &cors_origin)
                                .body(err.to_string().into_bytes())
                                .unwrap();
                            responder.respond(resp);
                        }
                    }
                    return;
                }

                let target_url = parsed_req.as_ref().and_then(|u| {
                    u.query_pairs()
                        .find(|(k, _)| k == "url")
                        .map(|(_, v)| v.into_owned())
                });

                let Some(url) = target_url else {
                    let resp = tauri::http::Response::builder()
                        .status(400)
                        .header("Access-Control-Allow-Origin", &cors_origin)
                        .body(b"missing url parameter".to_vec())
                        .unwrap();
                    responder.respond(resp);
                    return;
                };

                match playzi_core::player::fetch_proxied_stream(
                    &client,
                    &url,
                    range_header.as_deref(),
                    &proxy_prefix,
                )
                .await
                {
                    Ok(proxied) => {
                        if proxied.status >= 400 {
                            let host = Url::parse(&url)
                                .ok()
                                .and_then(|u| u.host_str().map(str::to_string))
                                .unwrap_or_else(|| "unknown".to_string());
                            eprintln!(
                                "[playzi-stream] upstream HTTP {} from {}",
                                proxied.status, host
                            );
                            player.log_web_player(
                                "proxy",
                                "direct_http_err",
                                &format!(
                                    "host={} status={} range={}",
                                    host,
                                    proxied.status,
                                    range_header.as_deref().unwrap_or("-")
                                ),
                            );
                        }
                        let mut builder = tauri::http::Response::builder()
                            .status(proxied.status)
                            .header("Content-Type", proxied.content_type)
                            .header("Content-Length", proxied.bytes.len().to_string())
                            .header("Access-Control-Allow-Origin", &cors_origin)
                            .header("Access-Control-Allow-Headers", "Range, Content-Type")
                            .header(
                                "Access-Control-Expose-Headers",
                                "Content-Length, Content-Range, Accept-Ranges",
                            );
                        if let Some(cr) = proxied.content_range {
                            builder = builder.header("Content-Range", cr);
                        }
                        if let Some(ar) = proxied.accept_ranges {
                            builder = builder.header("Accept-Ranges", ar);
                        }
                        let resp_body = if method == tauri::http::Method::HEAD {
                            Vec::new()
                        } else {
                            proxied.bytes
                        };
                        let resp = builder.body(resp_body).unwrap();
                        responder.respond(resp);
                    }
                    Err(err) => {
                        eprintln!("[playzi-stream] proxy error: {err}");
                        player.log_web_player(
                            "proxy",
                            "direct_proxy_err",
                            &format!(
                                "range={} err={}",
                                range_header.as_deref().unwrap_or("-"),
                                err
                            ),
                        );
                        let resp = tauri::http::Response::builder()
                            .status(502)
                            .header("Access-Control-Allow-Origin", &cors_origin)
                            .body(err.to_string().into_bytes())
                            .unwrap();
                        responder.respond(resp);
                    }
                }
            });
        })
        .setup(move |app| {
            let runtime = app.state::<AppRuntime>().inner().clone();
            let dev_isolated = is_dev_isolated();

            // Create the main window programmatically so dev builds use an isolated
            // WebView2 user-data directory and never clash with an installed Playzi instance.
            ensure_main_window(&app.handle().clone()).map_err(std::io::Error::other)?;

            // Start periodic background auto-sync scheduler inside Tauri's Tokio runtime
            let autosync = runtime.autosync.clone();
            tauri::async_runtime::spawn(async move {
                autosync.start_background(Duration::from_secs(3), Duration::from_secs(60));
            });

            // Bridge download progress broadcast events -> native Tauri event "download-progress"
            let mut dl_rx = runtime.downloads.subscribe();
            let app_dl = app.handle().clone();
            tauri::async_runtime::spawn(async move {
                loop {
                    match dl_rx.recv().await {
                        Ok(ev) => {
                            let _ = app_dl.emit("download-progress", &ev);
                        }
                        Err(tokio::sync::broadcast::error::RecvError::Lagged(_)) => continue,
                        Err(tokio::sync::broadcast::error::RecvError::Closed) => break,
                    }
                }
            });

            // Bridge auto-sync status broadcast events -> native Tauri event "sync-status"
            let mut sync_rx = runtime.autosync.subscribe();
            let app_sync = app.handle().clone();
            tauri::async_runtime::spawn(async move {
                loop {
                    match sync_rx.recv().await {
                        Ok(ev) => {
                            let _ = app_sync.emit("sync-status", &ev);
                        }
                        Err(tokio::sync::broadcast::error::RecvError::Lagged(_)) => continue,
                        Err(tokio::sync::broadcast::error::RecvError::Closed) => break,
                    }
                }
            });

            // Bridge native player state events -> Tauri event "player-state" + OS SMTC/MPRIS
            let main_hwnd = app
                .get_webview_window("main")
                .and_then(|w| media_controls::window_hwnd_isize(&w));
            let mut os_media = media_controls::OsMediaControls::attach(
                main_hwnd,
                app.handle().clone(),
                runtime.player.clone(),
            )
            .ok();

            // Bridge Rust PlaybackSessionManager updates -> Tauri event "queue-session-state"
            let mut session_rx = runtime.session.subscribe();
            let app_session = app.handle().clone();
            tauri::async_runtime::spawn(async move {
                loop {
                    let snap = match session_rx.recv().await {
                        Ok(s) => s,
                        Err(tokio::sync::broadcast::error::RecvError::Lagged(_)) => continue,
                        Err(tokio::sync::broadcast::error::RecvError::Closed) => break,
                    };
                    let _ = app_session.emit("queue-session-state", &snap);
                }
            });

            let mut player_rx = runtime.player.subscribe();
            let app_player = app.handle().clone();
            let discord_for_player = runtime.discord.clone();
            tauri::async_runtime::spawn(async move {
                loop {
                    let ev = match player_rx.recv().await {
                        Ok(ev) => ev,
                        Err(tokio::sync::broadcast::error::RecvError::Lagged(_)) => continue,
                        Err(tokio::sync::broadcast::error::RecvError::Closed) => break,
                    };
                    if let Some(mc) = os_media.as_mut() {
                        mc.sync_state(&ev.state);
                    }
                    discord_for_player.update_native_player(&ev.state).await;
                    let _ = app_player.emit("player-state", &ev);
                }
            });

            // Start Social Hub background WebSocket client
            let social_bg = runtime.social.clone();
            tauri::async_runtime::spawn(async move {
                social_bg.start_background();
            });

            // Start Discord Rich Presence & IPC background client
            let discord_bg = runtime.discord.clone();
            tauri::async_runtime::spawn(async move {
                discord_bg.start_background();
            });

            // Wire Local Server (OBS Overlay + LAN Remote) asset resolver, startup sync, and events
            let asset_app = app.handle().clone();
            runtime.local_server.set_asset_loader(std::sync::Arc::new(move |rel_path| {
                let asset = asset_app.asset_resolver().get(rel_path.to_string())?;
                Some((asset.bytes().to_vec(), asset.mime_type().to_string()))
            }));
            let ls_bg = runtime.local_server.clone();
            let mut ls_rx = runtime.local_server.subscribe();
            let app_ls = app.handle().clone();
            tauri::async_runtime::spawn(async move {
                ls_bg.sync_with_config().await;
            });
            tauri::async_runtime::spawn(async move {
                loop {
                    let ev = match ls_rx.recv().await {
                        Ok(ev) => ev,
                        Err(tokio::sync::broadcast::error::RecvError::Lagged(_)) => continue,
                        Err(tokio::sync::broadcast::error::RecvError::Closed) => break,
                    };
                    match ev {
                        playzi_core::local_server::LocalServerEvent::StatusChanged(st) => {
                            let _ = app_ls.emit("local-server-status", &st);
                        }
                        playzi_core::local_server::LocalServerEvent::ClientsChanged(count) => {
                            let _ = app_ls.emit(
                                "local-server-clients",
                                serde_json::json!({ "connectedClients": count }),
                            );
                        }
                        playzi_core::local_server::LocalServerEvent::Command(cmd) => {
                            if !session_controller::handle_remote_command_in_background(&app_ls, &cmd) {
                                let _ = app_ls.emit("local-server-command", &cmd);
                            }
                        }
                        playzi_core::local_server::LocalServerEvent::PairingRequested(req) => {
                            let _ = app_ls.emit("local-server-pairing-requested", &req);
                        }
                        playzi_core::local_server::LocalServerEvent::DevicesChanged => {
                            let _ = app_ls.emit(
                                "local-server-devices-changed",
                                serde_json::json!({ "ok": true }),
                            );
                        }
                        playzi_core::local_server::LocalServerEvent::TransferCompleted {
                            transfer_id,
                            device_id,
                            target_name,
                        } => {
                            let _ = app_ls.emit(
                                "local-server-transfer-completed",
                                serde_json::json!({
                                    "transferId": transfer_id,
                                    "deviceId": device_id,
                                    "targetName": target_name,
                                }),
                            );
                        }
                    }
                }
            });

            // Bridge Watch Party events -> Tauri events "party-state" and "party-notice"
            // Also sync host room presence to Social Hub and Discord automatically.
            let mut party_rx = runtime.party.subscribe();
            let app_party = app.handle().clone();
            let social_for_party = runtime.social.clone();
            let discord_for_party = runtime.discord.clone();
            tauri::async_runtime::spawn(async move {
                loop {
                    let ev = match party_rx.recv().await {
                        Ok(ev) => ev,
                        Err(tokio::sync::broadcast::error::RecvError::Lagged(_)) => continue,
                        Err(tokio::sync::broadcast::error::RecvError::Closed) => break,
                    };
                    match ev {
                        playzi_core::party::PartyEvent::State { snapshot } => {
                            let _ = app_party.emit("party-state", &snapshot);
                            discord_for_party.update_party(snapshot.clone()).await;
                            if snapshot.active
                                && snapshot.role == playzi_core::party::PartyRole::Host
                            {
                                let current_title = snapshot
                                    .playback
                                    .current_index
                                    .and_then(|idx| snapshot.queue.get(idx))
                                    .map(|q| q.title.clone())
                                    .unwrap_or_default();
                                let room_info = playzi_core::social::PublishedRoomInfo {
                                    room_code: snapshot.room_code.clone(),
                                    invite_url: if !snapshot.public_ws_url.is_empty() {
                                        snapshot.public_ws_url.clone()
                                    } else {
                                        snapshot.invite_url.clone()
                                    },
                                    room_access: snapshot.room_access.clone(),
                                    participants_count: snapshot.participants.len(),
                                    current_title,
                                };
                                social_for_party.publish_room_presence(Some(room_info)).await;
                            } else {
                                social_for_party.publish_room_presence(None).await;
                            }
                        }
                        playzi_core::party::PartyEvent::Notice { level, message } => {
                            let _ = app_party.emit(
                                "party-notice",
                                serde_json::json!({ "level": level, "message": message }),
                            );
                        }
                        playzi_core::party::PartyEvent::Reaction {
                            from_user_id,
                            from_name,
                            emoji,
                            mood,
                        } => {
                            let _ = app_party.emit(
                                "party-reaction",
                                serde_json::json!({
                                    "fromUserId": from_user_id,
                                    "fromName": from_name,
                                    "emoji": emoji,
                                    "mood": mood,
                                }),
                            );
                        }
                    }
                }
            });

            // Bridge Discord IPC events -> Tauri events + automatic room join on Discord invite
            let mut discord_rx = runtime.discord.subscribe();
            let app_discord = app.handle().clone();
            let party_for_discord = runtime.party.clone();
            let social_for_discord = runtime.social.clone();
            tauri::async_runtime::spawn(async move {
                loop {
                    let ev = match discord_rx.recv().await {
                        Ok(ev) => ev,
                        Err(tokio::sync::broadcast::error::RecvError::Lagged(_)) => continue,
                        Err(tokio::sync::broadcast::error::RecvError::Closed) => break,
                    };
                    match ev {
                        playzi_core::discord::DiscordEvent::State { snapshot } => {
                            let _ = app_discord.emit("discord-state", &snapshot);
                        }
                        playzi_core::discord::DiscordEvent::Notice { level, message } => {
                            let _ = app_discord.emit(
                                "discord-notice",
                                serde_json::json!({ "level": level, "message": message }),
                            );
                        }
                        playzi_core::discord::DiscordEvent::JoinRoom {
                            room_code,
                            invite_url,
                        } => {
                            let _ = ensure_main_window(&app_discord);
                            let req = playzi_core::party::JoinSessionRequest {
                                invite: invite_url,
                                room_code: Some(room_code.clone()),
                            };
                            match party_for_discord.join_session(req).await {
                                Ok(_) => {
                                    social_for_discord.force_clear_room_presence().await;
                                    let _ = app_discord.emit(
                                        "discord-notice",
                                        serde_json::json!({
                                            "level": "ok",
                                            "message": format!("Conectado a la sala {room_code} desde Discord."),
                                        }),
                                    );
                                }
                                Err(err) => {
                                    let _ = app_discord.emit(
                                        "discord-notice",
                                        serde_json::json!({
                                            "level": "error",
                                            "message": err.to_string(),
                                        }),
                                    );
                                }
                            }
                        }
                    }
                }
            });

            // Bridge Social Hub events -> Tauri events + automatic room join on host approval
            let mut social_rx = runtime.social.subscribe();
            let app_social = app.handle().clone();
            let party_for_social = runtime.party.clone();
            let social_for_join = runtime.social.clone();
            tauri::async_runtime::spawn(async move {
                loop {
                    let ev = match social_rx.recv().await {
                        Ok(ev) => ev,
                        Err(tokio::sync::broadcast::error::RecvError::Lagged(_)) => continue,
                        Err(tokio::sync::broadcast::error::RecvError::Closed) => break,
                    };
                    match ev {
                        playzi_core::social::SocialEvent::State { snapshot } => {
                            let _ = app_social.emit("social-state", &snapshot);
                        }
                        playzi_core::social::SocialEvent::Notice { level, message } => {
                            let _ = app_social.emit(
                                "social-notice",
                                serde_json::json!({ "level": level, "message": message }),
                            );
                        }
                        playzi_core::social::SocialEvent::JoinApproved {
                            host_user_id,
                            host_display_name,
                            room_code,
                            invite_url,
                        } => {
                            let _ = app_social.emit(
                                "social-notice",
                                serde_json::json!({
                                    "level": "ok",
                                    "message": format!("Acceso aprobado por {host_display_name}. Conectando a sala {room_code}...")
                                }),
                            );
                            let _ = app_social.emit(
                                "social-join-approved",
                                serde_json::json!({
                                    "hostUserId": host_user_id,
                                    "hostDisplayName": host_display_name,
                                    "roomCode": room_code,
                                    "inviteUrl": invite_url,
                                }),
                            );
                            let req = playzi_core::party::JoinSessionRequest {
                                invite: invite_url,
                                room_code: Some(room_code),
                            };
                            match party_for_social.join_session(req).await {
                                Ok(_) => {
                                    social_for_join.force_clear_room_presence().await;
                                }
                                Err(err) => {
                                    let _ = app_social.emit(
                                        "social-notice",
                                        serde_json::json!({
                                            "level": "error",
                                            "message": err.to_string(),
                                        }),
                                    );
                                }
                            }
                        }
                    }
                }
            });

            // Register playzi:// URI scheme and start loopback deep-link listener
            // (skip URI scheme registration in dev-isolated mode so we don't hijack the installed app)
            if !dev_isolated {
                tauri::async_runtime::spawn_blocking(deeplink::register_playzi_uri_scheme);
            }
            deeplink::start_deeplink_listener(root_for_deeplink.clone(), app.handle().clone());

            // System Tray + Global Media Shortcuts (skip global hotkeys in dev-isolated mode)
            if let Err(err) = tray::setup_tray(app) {
                eprintln!("[playzi-tray] init skipped: {err}");
            }
            if !dev_isolated {
                tray::setup_global_shortcuts(app);
            }

            // Automatic background release check on startup (notifies UI before installing)
            let disable_auto_update = dev_isolated
                || std::env::var("PLAYZI_DISABLE_AUTO_UPDATE")
                    .map(|v| matches!(v.trim().to_ascii_lowercase().as_str(), "1" | "true" | "yes"))
                    .unwrap_or(false);
            if !disable_auto_update {
                let updater = app.state::<DesktopUpdater>().inner().clone();
                let app_update = app.handle().clone();
                tauri::async_runtime::spawn(async move {
                    tokio::time::sleep(Duration::from_secs(5)).await;
                    let _ = updater.check_and_install(app_update, false, false).await;
                });
            }

            #[cfg(feature = "p7-audio")]
            if std::env::var("PLAYZI_DEV").as_deref() == Ok("1")
                && std::env::var_os("PLAYZI_EXPERIMENTAL_LIBMPV_BENCH").is_none()
                && std::env::var("PLAYZI_EXPERIMENTAL_LIBMPV").as_deref() == Ok("0")
            {
                if let Some(file) = std::env::var_os("PLAYZI_P7_AUDIO_FILE") {
                    std::thread::Builder::new().name("p7-audio".into()).spawn(move || {
                        if let Err(err) = rust_audio_bench::run(std::path::Path::new(&file), false) {
                            eprintln!("[P7] {err}");
                        }
                    })?;
                }
            }
            #[cfg(feature = "p7-audio")]
            if std::env::var("PLAYZI_DEV").as_deref() == Ok("1")
                && std::env::var("PLAYZI_P7_COMPARE").as_deref() == Ok("1")
                && root_for_deeplink.ends_with("data-dev-desktop/bench")
            {
                let handle = app.handle().clone();
                tauri::async_runtime::spawn(async move {
                    tokio::time::sleep(Duration::from_secs(8)).await;
                    if let Some(win) = handle.get_webview_window("main") {
                        let _ = win.set_size(tauri::LogicalSize::new(1280.0, 820.0));
                        let _ = win.eval(include_str!("p7_bench.js"));
                    }
                    tokio::time::sleep(Duration::from_secs(71)).await;
                    handle.exit(0);
                });
            }
            if std::env::var("PLAYZI_DEV").as_deref() == Ok("1")
                && std::env::var("PLAYZI_P8_COMPARE").as_deref() == Ok("1")
                && std::env::var_os("PLAYZI_P7_COMPARE").is_none()
                && root_for_deeplink.ends_with("data-dev-desktop/bench")
            {
                let handle = app.handle().clone();
                tauri::async_runtime::spawn(async move {
                    tokio::time::sleep(Duration::from_secs(6)).await;
                    if let Some(win) = handle.get_webview_window("main") {
                        let _ = win.set_size(tauri::LogicalSize::new(1280.0, 820.0));
                        let _ = win.eval(include_str!("p8_bench.js"));
                    }
                    tokio::time::sleep(Duration::from_secs(61)).await;
                    handle.exit(0);
                });
            }
            #[cfg(feature = "ui-bench")]
            if std::env::var("PLAYZI_DEV").as_deref() == Ok("1")
                && root_for_deeplink.ends_with("target/benchmarks/ui-profile")
                && let Ok(mode) = std::env::var("PLAYZI_UI_BENCH")
                && matches!(mode.as_str(), "home" | "live2d" | "combined")
            {
                let handle = app.handle().clone();
                tauri::async_runtime::spawn(async move {
                    tokio::time::sleep(Duration::from_secs(5)).await;
                    if let Some(win) = handle.get_webview_window("main") {
                        let _ = win.set_size(tauri::LogicalSize::new(1280.0, 820.0));
                        let _ = win.show();
                        let _ = win.unminimize();
                        let _ = win.eval(include_str!("ui_bench.js").replace("__MODE__", &mode));
                    }
                });
            }
            libmpv_bench::maybe_start(app);

            Ok(())
        })
        .on_window_event(|window, event| {
            if window.label() != "main" {
                return;
            }
            match event {
                tauri::WindowEvent::CloseRequested { api, .. } => {
                    let app_handle = window.app_handle().clone();
                    let runtime = app_handle.state::<AppRuntime>().inner().clone();
                    if runtime.config.snapshot().minimize_to_tray && !tray::is_force_quitting() {
                        api.prevent_close();
                        tray::hide_or_hibernate_main_window(&app_handle);
                        return;
                    }
                    api.prevent_close();
                    tray::request_graceful_quit(app_handle);
                }
                tauri::WindowEvent::Resized(phys_size) => {
                    let pip = window.app_handle().state::<tray::PipWindowState>();
                    if pip.is_active() {
                        return;
                    }
                    if phys_size.width == 0
                        || phys_size.height == 0
                        || window.is_minimized().unwrap_or(false)
                        || window.is_maximized().unwrap_or(false)
                    {
                        return;
                    }
                    let sf = window.scale_factor().unwrap_or(1.0).max(0.5);
                    let lw = phys_size.width as f64 / sf;
                    let lh = phys_size.height as f64 / sf;
                    if lw < 899.0 || lh < 599.0 {
                        let _ = window.set_min_size(Some(tauri::Size::Logical(
                            tauri::LogicalSize::new(900.0, 600.0),
                        )));
                        let _ = window.set_size(tauri::Size::Logical(tauri::LogicalSize::new(
                            lw.max(900.0),
                            lh.max(600.0),
                        )));
                    }
                }
                _ => {}
            }
        })
        .invoke_handler(tauri::generate_handler![
            tray::hibernate_idle_window,
            commands::api_request,
            commands::get_bootstrap,
            commands::get_state_summary,
            commands::open_auth_window,
            commands::open_external_url,
            commands::pick_folder,
            commands::reveal_in_folder,
            commands::save_browser_cookies,
            commands::player_status,
            commands::player_control,
            commands::libmpv_status,
            commands::libmpv_load,
            commands::libmpv_control,
            commands::libmpv_set_bounds,
            commands::get_main_window_hwnd,
            commands::set_pip_mode,
            commands::show_main_window,
            commands::toggle_companion_window,
            commands::set_companion_click_through,
            commands::set_companion_scale,
            commands::set_companion_chat_open,
            commands::get_update_status,
            commands::check_for_updates,
            commands::install_update,
            commands::take_pending_deeplink,
        ])
        .build(tauri::generate_context!())
        .expect("error while building Playzi desktop application")
        .run(|_app_handle, event| {
            // Keep the Rust background runtime alive when the main WebView2 window is
            // intentionally destroyed while hibernating in the system tray (H2).
            if let tauri::RunEvent::ExitRequested { api, .. } = event
                && !tray::is_force_quitting()
            {
                api.prevent_exit();
            }
        });
}

/// Returns the existing main WebView2 window (showing & focusing it), or recreates it
/// after tray hibernation (H2) using the same isolated data directory and sizing.
pub fn ensure_main_window(app: &tauri::AppHandle) -> Result<tauri::WebviewWindow, String> {
    if let Some(win) = app.get_webview_window("main") {
        tray::resume_main_webview(&win);
        let _ = win.show();
        let _ = win.unminimize();
        let _ = win.set_focus();
        tray::notify_tray_visibility(app, false);
        return Ok(win);
    }

    let runtime = app.state::<AppRuntime>().inner().clone();
    let cfg = runtime.config.snapshot();
    let dev_isolated = is_dev_isolated();
    let theme_json = serde_json::to_string(&cfg.ui_theme).unwrap_or_else(|_| "\"dark\"".to_string());
    let color_json = serde_json::to_string(&cfg.ui_color).unwrap_or_else(|_| "\"pink\"".to_string());
    let ambient_val = if cfg.ambient_light_enabled { "\"1\"" } else { "\"0\"" };
    let mascot_val = if cfg.mascot_enabled { "\"1\"" } else { "\"0\"" };
    let theme_init_script = format!(
        "try{{if(!sessionStorage.getItem('playzi-rust-theme-seeded')){{sessionStorage.setItem('playzi-rust-theme-seeded','1');localStorage.setItem('playzi-theme',{theme_json});localStorage.setItem('playzi-color',{color_json});localStorage.setItem('playzi-ambient-light',{ambient_val});localStorage.setItem('playzi-mascot-enabled',{mascot_val});}}}}catch(_){{}}"
    );
    let mut main_builder = WebviewWindowBuilder::new(
        app,
        "main",
        WebviewUrl::App("index.html".into()),
    )
    .title(if dev_isolated { "Playzi (Dev)" } else { "Playzi" })
    .inner_size(1280.0, 820.0)
    .min_inner_size(900.0, 600.0)
    .resizable(true)
    .initialization_script(&theme_init_script);
    if let Some(dir) = dev_webview_data_dir(&runtime.root_dir) {
        let _ = std::fs::create_dir_all(&dir);
        main_builder = main_builder.data_directory(dir);
    }
    let win = main_builder
        .build()
        .map_err(|err| format!("Failed to create main window: {err}"))?;
    #[cfg(windows)]
    tray::track_main_minimization(&win);
    let _ = win.show();
    let _ = win.set_focus();
    Ok(win)
}

fn allowed_webview_origin() -> &'static str {
    #[cfg(windows)]
    {
        "http://tauri.localhost"
    }
    #[cfg(not(windows))]
    {
        "tauri://localhost"
    }
}

fn allowed_webview_origin_for(origin: Option<&str>) -> String {
    if cfg!(debug_assertions) || is_dev_isolated() {
        if let Some(o) = origin {
            if o.starts_with("http://127.0.0.1:")
                || o == "http://127.0.0.1"
                || o.starts_with("http://localhost:")
                || o == "http://localhost"
            {
                return o.to_string();
            }
        }
    }
    allowed_webview_origin().to_string()
}

const WEBVIEW_GPU_ENABLE_FLAGS: &[&str] = &[
    "--ignore-gpu-blocklist",
    "--enable-gpu-rasterization",
    "--enable-zero-copy",
    "--use-angle=d3d11",
    "--enable-accelerated-video-decode",
];

const WEBVIEW_GPU_DISABLE_FLAGS: &[&str] = &[
    "--disable-accelerated-video-decode",
    "--disable-gpu-rasterization",
];

// Bound WebView2 disk/media caches and disable unused Edge OOUI/SmartScreen overhead (H3).
const WEBVIEW_MEMORY_HYGIENE_FLAGS: &[&str] = &[
    "--disk-cache-size=67108864",
    "--media-cache-size=33554432",
    "--disable-features=msWebOOUI,msPdfOOUI,msSmartScreenProtection",
];

fn merge_webview_gpu_args(existing: &str, enable_gpu: bool) -> String {
    let mut parts: Vec<String> = existing
        .split_whitespace()
        .map(ToString::to_string)
        .collect();
    let gpu_flags = if enable_gpu {
        WEBVIEW_GPU_ENABLE_FLAGS
    } else {
        WEBVIEW_GPU_DISABLE_FLAGS
    };
    for &flag in gpu_flags.iter().chain(WEBVIEW_MEMORY_HYGIENE_FLAGS.iter()) {
        let key = flag.split('=').next().unwrap_or(flag);
        let already_set = parts
            .iter()
            .any(|p| p == flag || p.split('=').next() == Some(key));
        if !already_set {
            parts.push(flag.to_string());
        }
    }
    parts.join(" ")
}

#[cfg(windows)]
fn configure_webview_gpu_args(enable_gpu: bool) {
    let existing = std::env::var("WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS").unwrap_or_default();
    let merged = merge_webview_gpu_args(&existing, enable_gpu);
    // SAFETY: Called once at the very start of `run()` before Tauri or Tokio spawns worker threads.
    unsafe {
        std::env::set_var("WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS", merged);
    }
}

#[cfg(not(windows))]
fn configure_webview_gpu_args(_enable_gpu: bool) {}

#[cfg(test)]
mod gpu_args_tests {
    use super::merge_webview_gpu_args;

    #[test]
    fn enables_gpu_flags_by_default_without_duplicates() {
        let args = merge_webview_gpu_args("", true);
        assert!(args.contains("--ignore-gpu-blocklist"));
        assert!(args.contains("--enable-gpu-rasterization"));
        assert!(args.contains("--enable-zero-copy"));
        assert!(args.contains("--use-angle=d3d11"));
        assert!(args.contains("--enable-accelerated-video-decode"));
        assert!(args.contains("--disk-cache-size=67108864"));
        assert!(args.contains("--media-cache-size=33554432"));

        let preserved = merge_webview_gpu_args("--use-angle=gl --disk-cache-size=1048576 --custom-flag", true);
        assert!(preserved.contains("--use-angle=gl"));
        assert!(!preserved.contains("--use-angle=d3d11"));
        assert!(preserved.contains("--disk-cache-size=1048576"));
        assert!(!preserved.contains("--disk-cache-size=67108864"));
        assert!(preserved.contains("--custom-flag"));
    }

    #[test]
    fn disables_gpu_flags_when_opted_out() {
        let args = merge_webview_gpu_args("", false);
        assert!(args.contains("--disable-accelerated-video-decode"));
        assert!(args.contains("--disable-gpu-rasterization"));
        assert!(!args.contains("--ignore-gpu-blocklist"));
    }
}
