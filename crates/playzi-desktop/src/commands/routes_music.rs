use super::*;

pub(super) async fn dispatch_music_routes(
    runtime: &AppRuntime,
    method: &str,
    path: &str,
    query: &HashMap<String, String>,
    body: Value,
    open_auth: Option<&(dyn Fn() -> Result<(), String> + Send + Sync)>,
) -> Result<RouteDispatch, String> {
    let res = match (method, path) {
        ("GET", "/api/collections") => {
            let items = list_collections(&runtime.state).map_err(|e| e.to_string())?;
            Ok(json!({ "items": items }))
        }
        ("POST", "/api/collections") => {
            let name = body.get("name").and_then(Value::as_str).unwrap_or("");
            let created = create_collection(&runtime.state, name).map_err(|e| e.to_string())?;
            serde_json::to_value(created).map_err(|e| e.to_string())
        }
        ("GET", "/api/playlists") => {
            let items = list_playlists(&runtime.state).map_err(|e| e.to_string())?;
            Ok(json!({ "items": items }))
        }
        ("POST", "/api/playlists") => {
            let name = body.get("name").and_then(Value::as_str).unwrap_or("");
            let created = match body.get("items") {
                None => create_playlist(&runtime.state, name),
                Some(Value::Array(items)) if items.len() <= 50 && items.iter().all(|item| {
                    item.get("url").and_then(Value::as_str).is_some_and(|url| !url.trim().is_empty())
                }) => playzi_core::playlists::create_playlist_with_items(&runtime.state, name, items.clone()),
                Some(_) => return Err("Lista de elementos no válida".into()),
            }.map_err(|e| e.to_string())?;
            serde_json::to_value(created).map_err(|e| e.to_string())
        }
        ("POST", "/api/playlists/import") => {
            let url = body
                .get("url")
                .and_then(Value::as_str)
                .unwrap_or("")
                .trim()
                .to_string();
            let mode = body
                .get("mode")
                .and_then(Value::as_str)
                .unwrap_or("copy")
                .to_string();
            let force_new = body
                .get("forceNew")
                .and_then(Value::as_bool)
                .unwrap_or(false);
            if url.is_empty() {
                return Err("URL de playlist requerida".into());
            }
            let pid = extract_playlist_id(&url);
            let source = if url.contains("music.youtube.com") {
                "music"
            } else {
                "youtube"
            };
            let items = resolve_playlist_or_mix_for_api(runtime, &url, None).await?;
            if items.is_empty() {
                return Err("No se encontraron videos o canciones en la playlist/mix".into());
            }
            let name = body
                .get("name")
                .and_then(Value::as_str)
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .map(ToString::to_string)
                .unwrap_or_else(|| {
                    if pid.starts_with("RD") {
                        let first_title = items
                            .first()
                            .and_then(|i| i.get("title").and_then(Value::as_str))
                            .unwrap_or("Mix de YouTube");
                        format!("Mix - {first_title}")
                    } else if !pid.is_empty() {
                        format!("Playlist {pid}")
                    } else {
                        "Playlist importada".to_string()
                    }
                });
            let outcome = import_or_update_playlist_items(
                &runtime.state,
                &name,
                source,
                &url,
                &pid,
                &mode,
                items,
                force_new,
            )
            .map_err(|e| e.to_string())?;
            let mut val = serde_json::to_value(&outcome.playlist).map_err(|e| e.to_string())?;
            if let Some(obj) = val.as_object_mut() {
                obj.insert("updated".into(), Value::Bool(outcome.updated));
                obj.insert("addedCount".into(), Value::from(outcome.added_count));
            }
            Ok(val)
        }
        ("GET", "/api/radio") => {
            let url = query.get("url").map(String::as_str).unwrap_or("");
            let items = runtime
                .youtube
                .fetch_radio_items(url, 25)
                .await
                .map_err(|e| e.to_string())?;
            Ok(json!({ "items": items }))
        }
        ("GET", "/api/recommendations") => {
            let s = runtime.state.read().map_err(|e| e.to_string())?;
            Ok(json!({
                "items": s.recommendations,
                "lastSync": s.recommendations_last_sync,
            }))
        }
        ("POST", "/api/recommendations/refresh") => runtime
            .autosync
            .refresh_section(SyncSection::Recommendations)
            .await
            .map_err(|e| e.to_string()),
        ("POST", "/api/recommendations/more") => {
            let cfg = runtime.config.snapshot();
            let configured = if cfg.cookies_file.trim().is_empty() {
                None
            } else {
                Some(cfg.cookies_file.as_str())
            };
            let jar = runtime.cookie_store().load_jar(configured).ok();
            let auth_user = runtime
                .state
                .read()
                .map(|s| s.music_auth_user)
                .unwrap_or(0);
            let items = runtime
                .youtube
                .fetch_recommendations_more_with_cookies_and_user(
                    jar.as_ref(),
                    auth_user,
                    Some(&runtime.state),
                )
                .await
                .map_err(|e| e.to_string())?;
            let last_sync = runtime
                .state
                .read()
                .map(|s| s.recommendations_last_sync)
                .unwrap_or_default();
            Ok(json!({ "ok": true, "items": items, "lastSync": last_sync }))
        }
        ("GET", "/api/music/recommendations") => {
            let items = if let Ok(ytm) = runtime.build_ytmusic_client() {
                ytm.enrich_stored_recommendations(&runtime.state)
                    .await
                    .unwrap_or_else(|_| {
                        runtime
                            .state
                            .read()
                            .map(|s| s.music_recommendations)
                            .unwrap_or_default()
                    })
            } else {
                runtime
                    .state
                    .read()
                    .map_err(|e| e.to_string())?
                    .music_recommendations
            };
            let last_sync = runtime
                .state
                .read()
                .map_err(|e| e.to_string())?
                .music_recom_last_sync;
            Ok(json!({
                "items": items,
                "lastSync": last_sync,
            }))
        }
        ("POST", "/api/music/recommendations/refresh") => runtime
            .autosync
            .refresh_section(SyncSection::MusicRecommendations)
            .await
            .map_err(|e| e.to_string()),
        ("POST", "/api/music/recommendations/more") => {
            let ytm = runtime.build_ytmusic_client().map_err(|e| e.to_string())?;
            let items = ytm
                .fetch_recommendations_more(Some(&runtime.state))
                .await
                .map_err(|e| e.to_string())?;
            let last_sync = runtime
                .state
                .read()
                .map(|s| s.music_recom_last_sync)
                .unwrap_or_default();
            Ok(json!({ "ok": true, "items": items, "lastSync": last_sync }))
        }
        ("POST", "/api/youtube/watch-report") => {
            let video_ref = body
                .get("videoId")
                .or_else(|| body.get("url"))
                .and_then(Value::as_str)
                .unwrap_or("");
            let event_type = body
                .get("eventType")
                .and_then(Value::as_str)
                .unwrap_or("start");
            let current_time = body
                .get("currentTime")
                .and_then(Value::as_f64)
                .unwrap_or(0.0);
            let start_time = body.get("startTime").and_then(Value::as_f64);
            let duration = body.get("duration").and_then(Value::as_f64);
            let cpn = body.get("cpn").and_then(Value::as_str).unwrap_or("");
            let cfg = runtime.config.snapshot();
            let configured = if cfg.cookies_file.trim().is_empty() {
                None
            } else {
                Some(cfg.cookies_file.as_str())
            };
            let jar = runtime.cookie_store().load_jar(configured).ok();
            let auth_user = runtime
                .state
                .read()
                .map(|s| s.music_auth_user)
                .unwrap_or(0);
            let reported = runtime
                .youtube
                .report_watch_event(
                    video_ref,
                    event_type,
                    current_time,
                    start_time,
                    duration,
                    cpn,
                    jar.as_ref(),
                    auth_user,
                )
                .await
                .unwrap_or(false);
            Ok(json!({ "ok": true, "reported": reported }))
        }
        ("GET", "/api/youtube/video-details") => {
            let url_or_id = query
                .get("url")
                .or_else(|| query.get("videoId"))
                .cloned()
                .unwrap_or_default();
            let cfg = runtime.config.snapshot();
            let configured = if cfg.cookies_file.trim().is_empty() {
                None
            } else {
                Some(cfg.cookies_file.as_str())
            };
            let jar = runtime.cookie_store().load_jar(configured).ok();
            let auth_user = runtime
                .state
                .read()
                .map(|s| s.music_auth_user)
                .unwrap_or(0);
            let details = runtime
                .youtube
                .fetch_video_details(&url_or_id, jar.as_ref(), auth_user)
                .await
                .map_err(|e| e.to_string())?;
            serde_json::to_value(details).map_err(|e| e.to_string())
        }
        ("GET", "/api/youtube/comments") => {
            let continuation = query.get("continuation").cloned().unwrap_or_default();
            let cfg = runtime.config.snapshot();
            let configured = if cfg.cookies_file.trim().is_empty() {
                None
            } else {
                Some(cfg.cookies_file.as_str())
            };
            let jar = runtime.cookie_store().load_jar(configured).ok();
            let auth_user = runtime
                .state
                .read()
                .map(|s| s.music_auth_user)
                .unwrap_or(0);
            let page = runtime
                .youtube
                .fetch_comments(&continuation, jar.as_ref(), auth_user)
                .await
                .map_err(|e| e.to_string())?;
            serde_json::to_value(page).map_err(|e| e.to_string())
        }
        ("GET", "/api/youtube/subtitle") => {
            let base_url = query.get("baseUrl").cloned().unwrap_or_default();
            let tlang = query
                .get("tlang")
                .map(String::as_str)
                .filter(|s| !s.trim().is_empty());
            let cfg = runtime.config.snapshot();
            let configured = if cfg.cookies_file.trim().is_empty() {
                None
            } else {
                Some(cfg.cookies_file.as_str())
            };
            let jar = runtime.cookie_store().load_jar(configured).ok();
            let vtt = runtime
                .youtube
                .fetch_subtitle_vtt(&base_url, tlang, jar.as_ref())
                .await
                .map_err(|e| e.to_string())?;
            Ok(json!({ "vtt": vtt }))
        }
        ("GET", "/api/music/playlists") => {
            let s = runtime.state.read().map_err(|e| e.to_string())?;
            Ok(json!({
                "items": s.music_playlists,
                "lastSync": s.music_playlists_last_sync,
            }))
        }
        ("POST", "/api/music/playlists/refresh") => runtime
            .autosync
            .refresh_section(SyncSection::MusicPlaylists)
            .await
            .map_err(|e| e.to_string()),
        ("POST", "/api/music/playlist-covers") => {
            let raw_id = body
                .get("id")
                .and_then(Value::as_str)
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .map(ToString::to_string);
            let url_or_id = body.get("url").and_then(Value::as_str).unwrap_or("");
            let playlist_id = raw_id.unwrap_or_else(|| extract_playlist_id(url_or_id));
            if playlist_id.is_empty() {
                return Err("Se requiere id o url de playlist".into());
            }
            let ytm = runtime.build_ytmusic_client().map_err(|e| e.to_string())?;
            let songs = ytm
                .fetch_playlist_songs_with_limit(&playlist_id, Some(8))
                .await
                .map_err(|e| e.to_string())?;
            let mut covers: Vec<String> = Vec::new();
            let mut seen = std::collections::HashSet::new();
            for song in songs {
                if let Some(thumb) = song.thumbnail {
                    let trimmed = thumb.trim().to_string();
                    if !trimmed.is_empty() && seen.insert(trimmed.clone()) {
                        covers.push(trimmed);
                        if covers.len() >= 4 {
                            break;
                        }
                    }
                }
            }
            if !covers.is_empty() {
                let pid_match = playlist_id.clone();
                let covers_clone = covers.clone();
                let _ = runtime.state.update(|s| {
                    for pl in &mut s.music_playlists {
                        if pl.get("id").and_then(Value::as_str) == Some(pid_match.as_str())
                            && let Some(obj) = pl.as_object_mut()
                        {
                            obj.insert("collageThumbnails".into(), json!(covers_clone));
                        }
                    }
                    Ok(())
                });
            }
            Ok(json!({
                "ok": true,
                "id": playlist_id,
                "collageThumbnails": covers,
            }))
        }
        ("POST", "/api/music/library/refresh") => {
            let playlists = runtime
                .autosync
                .refresh_section(SyncSection::MusicPlaylists)
                .await
                .map_err(|e| e.to_string())?;
            let recommendations = runtime
                .autosync
                .refresh_section(SyncSection::MusicRecommendations)
                .await
                .map_err(|e| e.to_string())?;
            Ok(json!({
                "ok": true,
                "playlists": playlists,
                "recommendations": recommendations,
            }))
        }
        ("POST", "/api/music/playlist-songs") => {
            let url_or_id = body.get("url").and_then(Value::as_str).unwrap_or("");
            let playlist_id = extract_playlist_id(url_or_id);
            let ytm = runtime.build_ytmusic_client().map_err(|e| e.to_string())?;
            let items = ytm
                .fetch_playlist_songs(&playlist_id)
                .await
                .map_err(|e| e.to_string())?;
            Ok(json!({ "items": items }))
        }
        ("GET", "/api/music/artist") => {
            let channel_id = query.get("channel_id").map(String::as_str).unwrap_or("");
            let ytm = runtime.build_ytmusic_client().map_err(|e| e.to_string())?;
            let info = ytm
                .get_artist_info(channel_id)
                .await
                .map_err(|e| e.to_string())?;
            serde_json::to_value(info).map_err(|e| e.to_string())
        }
        ("POST", "/api/music/auth/refresh") => {
            let force_import = body
                .get("forceImport")
                .and_then(Value::as_bool)
                .unwrap_or(false);
            let ytdlp_bin = runtime.player.resolve_ytdlp_bin();
            let ytdlp_ok = playzi_core::player::binary_exists(&ytdlp_bin);
            let mut imported_from: Option<String> = None;
            let mut import_hint: Option<String> = None;
            let mut attempted_import = false;

            if force_import && ytdlp_ok {
                attempted_import = true;
                let (browser, hint) = try_import_cookies_from_system_browser(runtime).await;
                imported_from = browser;
                import_hint = hint;
            }

            let ytm = runtime.build_ytmusic_client().map_err(|e| e.to_string())?;
            let mut status = ytm
                .check_auth(Some(&runtime.state))
                .await
                .map_err(|e| e.to_string())?;
            let has_saved_cookies = runtime
                .cookie_store()
                .managed_browser_cookies_path()
                .exists()
                || !runtime.config.snapshot().cookies_file.trim().is_empty();
            if status.state != "ok"
                && !attempted_import
                && ytdlp_ok
                && (force_import || has_saved_cookies)
            {
                let (browser, hint) = try_import_cookies_from_system_browser(runtime).await;
                imported_from = browser;
                import_hint = hint;
                if imported_from.is_some() {
                    let refreshed_ytm =
                        runtime.build_ytmusic_client().map_err(|e| e.to_string())?;
                    status = refreshed_ytm
                        .check_auth(Some(&runtime.state))
                        .await
                        .map_err(|e| e.to_string())?;
                }
            }

            let accounts = if status.state == "ok" {
                let refreshed_ytm = runtime.build_ytmusic_client().map_err(|e| e.to_string())?;
                refreshed_ytm.list_signed_in_accounts().await
            } else {
                Vec::new()
            };
            let active_auth_user = runtime
                .state
                .read()
                .map(|s| s.music_auth_user)
                .unwrap_or(0);
            let error_msg = if status.state != "ok" && !ytdlp_ok {
                Some("No se encontró yt-dlp instalado en el sistema. Instala yt-dlp para sincronizar cookies del navegador.".to_string())
            } else if status.state != "ok" {
                import_hint
            } else {
                None
            };
            Ok(json!({
                "ok": status.state == "ok",
                "authState": status.state,
                "accountName": status.account_name,
                "checkedAt": status.checked_at,
                "browser": imported_from,
                "accounts": accounts,
                "activeAuthUser": active_auth_user,
                "error": error_msg,
                "task": Value::Null,
            }))
        }
        ("POST", "/api/music/accounts/select") => {
            let auth_user = body
                .get("authUser")
                .and_then(Value::as_u64)
                .unwrap_or(0)
                .min(10) as u8;
            runtime
                .state
                .update(|s| {
                    s.music_auth_user = auth_user;
                    Ok(())
                })
                .map_err(|e| e.to_string())?;
            let ytm = runtime.build_ytmusic_client().map_err(|e| e.to_string())?;
            let status = ytm
                .check_auth(Some(&runtime.state))
                .await
                .map_err(|e| e.to_string())?;
            Ok(json!({
                "ok": status.state == "ok",
                "authState": status.state,
                "accountName": status.account_name,
                "checkedAt": status.checked_at,
                "activeAuthUser": auth_user,
            }))
        }
        ("POST", "/api/music/logout") => {
            AUTH_POLL_GENERATION.fetch_add(1, Ordering::SeqCst);
            let cookie_store = runtime.cookie_store();
            let _ = fs::remove_file(cookie_store.managed_browser_cookies_path());
            let _ = cookie_store.invalidate_cache();
            runtime
                .state
                .update(|s| {
                    s.music_auth_state = "expired".into();
                    s.music_account_name.clear();
                    s.music_auth_checked_at.clear();
                    s.music_auth_user = 0;
                    s.music_recommendations.clear();
                    s.music_recom_last_sync.clear();
                    s.music_playlists.clear();
                    s.music_playlists_last_sync.clear();
                    Ok(())
                })
                .map_err(|e| e.to_string())?;
            Ok(json!({
                "ok": false,
                "authState": "expired",
                "accountName": "",
                "checkedAt": "",
                "activeAuthUser": 0,
            }))
        }
        ("POST", "/api/music/login") => {
            if let Some(cb) = open_auth {
                cb()?;
            }
            Ok(json!({
                "ok": true,
                "mode": "embedded-webview",
                "browser": Value::Null,
                "task": Value::Null,
            }))
        }
        ("GET", "/api/sync/status") => {
            let status = runtime
                .autosync
                .get_sync_status()
                .map_err(|e| e.to_string())?;
            serde_json::to_value(status).map_err(|e| e.to_string())
        }
        ("POST", "/api/sync/refresh") => runtime
            .autosync
            .refresh_all()
            .await
            .map_err(|e| e.to_string()),

        _ => return Ok(RouteDispatch::Unmatched(body)),
    };
    Ok(RouteDispatch::Matched(res?))
}
