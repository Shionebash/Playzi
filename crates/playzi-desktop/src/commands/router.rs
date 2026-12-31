use super::*;

pub(super) enum RouteDispatch {
    Matched(Value),
    Unmatched(Value),
}

/// Core in-process API router invoked by pi_request (and directly testable without a GUI).
pub async fn dispatch_api_request(
    runtime: &AppRuntime,
    method: &str,
    raw_path: &str,
    body: Option<Value>,
    open_auth: Option<&(dyn Fn() -> Result<(), String> + Send + Sync)>,
) -> Result<Value, String> {
    let method = method.trim().to_ascii_uppercase();
    let (path, query) = parse_path_and_query(raw_path)?;
    let body = body.unwrap_or_else(|| json!({}));
    if method == "POST" && ((path.starts_with("/api/queue/") && path != "/api/queue/select")
        || matches!(path.as_str(), "/api/party/host" | "/api/party/join" | "/api/config")) {
        runtime.native_host.invalidate_preload();
    }

    match (method.as_str(), path.as_str()) {
        ("GET", "/api/bootstrap") => return runtime.bootstrap_payload().map_err(|e| e.to_string()),
        ("GET", "/api/state/summary") => return runtime.state_summary_payload().map_err(|e| e.to_string()),
        ("GET", "/api/config") => {
            return serde_json::to_value(runtime.config.public_config()).map_err(|e| e.to_string());
        }
        ("POST", "/api/config") => {
            let patch: ConfigUpdate =
                serde_json::from_value(body).map_err(|e| format!("Invalid config payload: {e}"))?;
            let updated = runtime.config.update(patch).map_err(|e| e.to_string())?;
            runtime.discord.refresh_config().await;
            runtime.local_server.sync_with_config().await;
            return serde_json::to_value(updated).map_err(|e| e.to_string());
        }
        ("GET", "/api/storage/stats") => {
            let cfg = runtime.config.snapshot();
            let stats = playzi_core::storage_stats::compute_storage_stats(&cfg);
            return serde_json::to_value(stats).map_err(|e| e.to_string());
        }
        ("POST", "/api/storage/clear") => {
            let target = body
                .get("target")
                .and_then(Value::as_str)
                .unwrap_or("cache");
            let cfg = runtime.config.snapshot();
            let res = playzi_core::storage_stats::clear_storage_target(&cfg, target)
                .map_err(|e| e.to_string())?;
            return serde_json::to_value(res).map_err(|e| e.to_string());
        }
        ("GET", "/api/lyrics") => {
            let title = query.get("title").map(String::as_str).unwrap_or("");
            let artist = query.get("artist").map(String::as_str).unwrap_or("");
            let duration = query.get("duration").and_then(|s| s.parse::<f64>().ok());
            let offline_only = matches!(
                query.get("offline").map(String::as_str),
                Some("1" | "true" | "yes")
            );
            let res = runtime
                .lyrics
                .fetch_lyrics_with_options(title, artist, duration, offline_only)
                .await;
            return serde_json::to_value(res).map_err(|e| e.to_string());
        }
        ("GET", "/api/queue/state") => {
            return serde_json::to_value(runtime.session.snapshot()).map_err(|e| e.to_string());
        }
        ("GET", "/api/session/persisted") => {
            return Ok(json!({ "session": runtime.load_persisted_session() }));
        }
        ("POST", "/api/session/progress") => {
            let position_secs = body.get("positionSecs").and_then(Value::as_f64).unwrap_or(0.0);
            let duration_secs = body.get("durationSecs").and_then(Value::as_f64).unwrap_or(0.0);
            let playback_rate = body.get("playbackRate").and_then(Value::as_f64).unwrap_or(1.0);
            let persist = body.get("persist").and_then(Value::as_bool).unwrap_or(true);
            runtime
                .session
                .update_progress(position_secs, duration_secs, playback_rate);
            if persist {
                runtime.persist_session_snapshot();
            }
            return Ok(json!({ "ok": true }));
        }
        ("POST", "/api/session/discard") => {
            runtime.clear_persisted_session();
            return Ok(json!({ "ok": true }));
        }
        ("POST", "/api/queue/set") => {
            let items: Vec<playzi_core::playback_session::QueueEntry> = body
                .get("items")
                .cloned()
                .map(serde_json::from_value)
                .transpose()
                .map_err(|e| format!("Invalid queue items: {e}"))?
                .unwrap_or_default();
            let index = body.get("index").and_then(Value::as_u64).unwrap_or(0) as usize;
            let source_context = body
                .get("sourceContext")
                .and_then(Value::as_str)
                .unwrap_or("")
                .to_string();
            let audio_only = body
                .get("audioOnly")
                .and_then(Value::as_bool)
                .unwrap_or(false);
            let snap = runtime
                .session
                .set_queue(items, index, source_context, audio_only);
            runtime.persist_session_snapshot();
            return serde_json::to_value(snap).map_err(|e| e.to_string());
        }
        ("POST", "/api/queue/select") => {
            let index = body.get("index").and_then(Value::as_u64).unwrap_or(0) as usize;
            let snap = runtime
                .session
                .select_index(index)
                .unwrap_or_else(|| runtime.session.snapshot());
            runtime.persist_session_snapshot();
            return serde_json::to_value(snap).map_err(|e| e.to_string());
        }
        ("POST", "/api/queue/add") => {
            let items: Vec<playzi_core::playback_session::QueueEntry> = body
                .get("items")
                .cloned()
                .map(serde_json::from_value)
                .transpose()
                .map_err(|e| format!("Invalid queue items: {e}"))?
                .unwrap_or_default();
            let play_next = body
                .get("playNext")
                .and_then(Value::as_bool)
                .unwrap_or(false);
            let snap = runtime.session.add_items(items, play_next);
            runtime.persist_session_snapshot();
            return serde_json::to_value(snap).map_err(|e| e.to_string());
        }
        ("POST", "/api/queue/remove") => {
            let index = body.get("index").and_then(Value::as_u64).unwrap_or(0) as usize;
            let snap = runtime.session.remove_index(index);
            if snap.queue.is_empty() {
                runtime.clear_persisted_session();
            } else {
                runtime.persist_session_snapshot();
            }
            return serde_json::to_value(snap).map_err(|e| e.to_string());
        }
        ("POST", "/api/queue/clear") => {
            let snap = runtime.session.clear();
            runtime.clear_persisted_session();
            return serde_json::to_value(snap).map_err(|e| e.to_string());
        }
        ("POST", "/api/queue/shuffle") => {
            let snap = runtime.session.toggle_shuffle();
            runtime.persist_session_snapshot();
            return serde_json::to_value(snap).map_err(|e| e.to_string());
        }
        ("POST", "/api/queue/repeat") => {
            let snap = runtime.session.cycle_repeat();
            runtime.persist_session_snapshot();
            return serde_json::to_value(snap).map_err(|e| e.to_string());
        }
        ("POST", "/api/queue/autoplay") => {
            let enabled = body
                .get("enabled")
                .and_then(Value::as_bool)
                .unwrap_or(true);
            let snap = runtime.session.set_autoplay(enabled);
            runtime.persist_session_snapshot();
            return serde_json::to_value(snap).map_err(|e| e.to_string());
        }
        ("POST", "/api/queue/audio-only") => {
            let audio_only = body
                .get("audioOnly")
                .and_then(Value::as_bool)
                .unwrap_or(false);
            let snap = runtime.session.set_audio_only(audio_only);
            runtime.persist_session_snapshot();
            return serde_json::to_value(snap).map_err(|e| e.to_string());
        }

        _ => {}
    }

    let body = match routes_catalog::dispatch_catalog_routes(runtime, &method, &path, &query, body).await? {
        RouteDispatch::Matched(val) => return Ok(val),
        RouteDispatch::Unmatched(b) => b,
    };
    let body = match routes_music::dispatch_music_routes(runtime, &method, &path, &query, body, open_auth).await? {
        RouteDispatch::Matched(val) => return Ok(val),
        RouteDispatch::Unmatched(b) => b,
    };
    let body = match routes_realtime::dispatch_realtime_routes(runtime, &method, &path, &query, body).await? {
        RouteDispatch::Matched(val) => return Ok(val),
        RouteDispatch::Unmatched(b) => b,
    };
    let body = match routes_phase4::dispatch_phase4_routes(runtime, &method, &path, &query, body).await? {
        RouteDispatch::Matched(val) => return Ok(val),
        RouteDispatch::Unmatched(b) => b,
    };
    let body = match routes_companion::dispatch_companion_routes(runtime, &method, &path, &query, body).await? {
        RouteDispatch::Matched(val) => return Ok(val),
        RouteDispatch::Unmatched(b) => b,
    };

    dispatch_dynamic_routes(runtime, &method, &path, &query, body).await
}

async fn dispatch_dynamic_routes(
    runtime: &AppRuntime,
    method: &str,
    path: &str,
    query: &HashMap<String, String>,
    body: Value,
) -> Result<Value, String> {
    // /api/sponsorblock/{videoId}
    if method == "GET" && path.starts_with("/api/sponsorblock/") {
        let video_id = path.trim_start_matches("/api/sponsorblock/");
        let cfg = runtime.config.snapshot();
        if !cfg.sponsorblock_enabled {
            return Ok(json!({ "enabled": false, "segments": [] }));
        }
        let segments = runtime
            .sponsorblock
            .fetch_segments(video_id, &cfg.sponsorblock_categories)
            .await;
        return Ok(json!({ "enabled": true, "segments": segments }));
    }

    // /api/downloads/batch/{batchId}/cancel
    if method == "POST" && path.starts_with("/api/downloads/batch/") && path.ends_with("/cancel") {
        let batch_id = path
            .trim_start_matches("/api/downloads/batch/")
            .trim_end_matches("/cancel");
        let cancelled = runtime
            .downloads
            .cancel_batch(batch_id)
            .map_err(|e| e.to_string())?;
        return Ok(json!({ "ok": true, "cancelled": cancelled }));
    }

    // /api/downloads/{id}/cancel
    if method == "POST" && path.starts_with("/api/downloads/") && path.ends_with("/cancel") {
        let id = path
            .trim_start_matches("/api/downloads/")
            .trim_end_matches("/cancel");
        runtime
            .downloads
            .cancel_download(id)
            .map_err(|e| e.to_string())?;
        return Ok(json!({ "ok": true }));
    }

    // /api/downloads/{id}/retry
    if method == "POST" && path.starts_with("/api/downloads/") && path.ends_with("/retry") {
        let id = path
            .trim_start_matches("/api/downloads/")
            .trim_end_matches("/retry");
        return runtime
            .downloads
            .retry_download(id)
            .map_err(|e| e.to_string());
    }

    // DELETE /api/downloads/{id}
    if method == "DELETE" && path.starts_with("/api/downloads/") {
        let id = path.trim_start_matches("/api/downloads/");
        runtime
            .downloads
            .delete_download(id)
            .map_err(|e| e.to_string())?;
        return Ok(json!({ "ok": true }));
    }

    // DELETE /api/library/{id}
    if method == "DELETE" && path.starts_with("/api/library/") {
        let id = path.trim_start_matches("/api/library/");
        let delete_file = query
            .get("deleteFile")
            .is_some_and(|v| matches!(v.as_str(), "1" | "true"))
            || body
                .get("deleteFile")
                .and_then(Value::as_bool)
                .unwrap_or(false);
        return runtime
            .downloads
            .delete_library_item(id, delete_file)
            .map_err(|e| e.to_string());
    }

    // DELETE /api/history/{id}
    if method == "DELETE" && path.starts_with("/api/history/") {
        let id = path.trim_start_matches("/api/history/");
        delete_history_event(&runtime.state, id).map_err(|e| e.to_string())?;
        return Ok(json!({ "ok": true }));
    }

    // DELETE /api/collections/{id}
    if method == "DELETE" && path.starts_with("/api/collections/") {
        let id = path.trim_start_matches("/api/collections/");
        delete_collection(&runtime.state, id).map_err(|e| e.to_string())?;
        return Ok(json!({ "ok": true }));
    }

    // DELETE /api/friends/{user_id}
    if method == "DELETE" && path.starts_with("/api/friends/") {
        let user_id = path.trim_start_matches("/api/friends/");
        let items = remove_friend(&runtime.state, user_id).map_err(|e| e.to_string())?;
        return Ok(json!({ "items": items }));
    }

    // POST /api/channels/{id}/refresh
    if method == "POST" && path.starts_with("/api/channels/") && path.ends_with("/refresh") {
        let id = path
            .trim_start_matches("/api/channels/")
            .trim_end_matches("/refresh");
        let ch = runtime
            .youtube
            .refresh_channel(&runtime.state, id)
            .await
            .map_err(|e| e.to_string())?;
        return Ok(json!({ "ok": true, "channel": ch }));
    }

    // DELETE /api/channels/{id}
    if method == "DELETE" && path.starts_with("/api/channels/") {
        let id = path.trim_start_matches("/api/channels/");
        delete_channel(&runtime.state, id).map_err(|e| e.to_string())?;
        return Ok(json!({ "ok": true }));
    }

    // Playlist dynamic routes: /api/playlists/{id}...
    if let Some(rest) = path.strip_prefix("/api/playlists/") {
        if method == "DELETE" && !rest.contains('/') {
            delete_playlist(&runtime.state, rest).map_err(|e| e.to_string())?;
            return Ok(json!({ "ok": true }));
        }
        if method == "PATCH" && !rest.contains('/') {
            let name = body.get("name").and_then(Value::as_str).unwrap_or("");
            let updated = rename_playlist(&runtime.state, rest, name).map_err(|e| e.to_string())?;
            return serde_json::to_value(updated).map_err(|e| e.to_string());
        }
        if let Some((pl_id, sub)) = rest.split_once('/') {
            match (method, sub) {
                ("POST", "rename") => {
                    let name = body.get("name").and_then(Value::as_str).unwrap_or("");
                    let updated = rename_playlist(&runtime.state, pl_id, name)
                        .map_err(|e| e.to_string())?;
                    return serde_json::to_value(updated).map_err(|e| e.to_string());
                }
                ("POST", "sync") => {
                    let current = get_playlist(&runtime.state, pl_id)
                        .map_err(|e| e.to_string())?
                        .ok_or_else(|| "Playlist no encontrada".to_string())?;
                    if current.import_mode != "linked" || current.external_url.trim().is_empty() {
                        return Err("Solo las playlists vinculadas se pueden sincronizar".into());
                    }
                    let items =
                        resolve_playlist_or_mix_for_api(runtime, &current.external_url, None)
                            .await?;
                    let pid = extract_playlist_id(&current.external_url);
                    let source = if current.external_url.contains("music.youtube.com") {
                        "music"
                    } else {
                        "youtube"
                    };
                    let synced =
                        sync_playlist_items(&runtime.state, pl_id, None, source, &pid, items)
                            .map_err(|e| e.to_string())?;
                    return serde_json::to_value(synced).map_err(|e| e.to_string());
                }
                ("POST", "items") => {
                    let raw_url = body.get("url").and_then(Value::as_str).unwrap_or("").trim();
                    let is_playlist_url = raw_url.contains("list=")
                        && (!raw_url.contains("watch?v=") || extract_playlist_id(raw_url).starts_with("RD"));
                    if is_playlist_url {
                        let resolved = resolve_playlist_or_mix_for_api(runtime, raw_url, None).await?;
                        if resolved.is_empty() {
                            return Err("No se encontraron videos o canciones en la playlist/mix".into());
                        }
                        let count = resolved.len();
                        for entry in resolved {
                            let _ = add_item(&runtime.state, pl_id, entry);
                        }
                        return Ok(json!({ "ok": true, "addedCount": count }));
                    }
                    let added = add_item(&runtime.state, pl_id, body).map_err(|e| e.to_string())?;
                    return Ok(added);
                }
                ("POST", "items/remove") => {
                    let url = body.get("url").and_then(Value::as_str).unwrap_or("");
                    remove_item(&runtime.state, pl_id, url).map_err(|e| e.to_string())?;
                    return Ok(json!({ "ok": true }));
                }
                ("POST", "items/reorder") => {
                    let urls: Vec<String> = body
                        .get("urls")
                        .and_then(Value::as_array)
                        .map(|arr| {
                            arr.iter()
                                .filter_map(|v| v.as_str().map(ToString::to_string))
                                .collect()
                        })
                        .unwrap_or_default();
                    reorder_items(&runtime.state, pl_id, &urls).map_err(|e| e.to_string())?;
                    return Ok(json!({ "ok": true }));
                }
                ("POST", "offline-sync") => {
                    let enabled = body
                        .get("enabled")
                        .and_then(Value::as_bool)
                        .unwrap_or(true);
                    let updated = set_playlist_offline_sync(&runtime.state, pl_id, enabled)
                        .map_err(|e| e.to_string())?
                        .ok_or_else(|| "Playlist no encontrada".to_string())?;
                    let sync_res = if enabled {
                        routes_phase4::sync_offline_playlist(runtime, pl_id).ok()
                    } else {
                        None
                    };
                    return Ok(json!({
                        "ok": true,
                        "playlist": updated,
                        "sync": sync_res,
                    }));
                }
                _ => {}
            }
        }
    }

    Err(format!("Unsupported desktop API route: {method} {path}"))
}

fn parse_path_and_query(raw_path: &str) -> Result<(String, HashMap<String, String>), String> {
    let full = if raw_path.starts_with("http://") || raw_path.starts_with("https://") {
        raw_path.to_string()
    } else if raw_path.starts_with('/') {
        format!("http://playzi.local{raw_path}")
    } else {
        format!("http://playzi.local/{raw_path}")
    };
    let parsed = Url::parse(&full).map_err(|e| format!("Invalid API path '{raw_path}': {e}"))?;
    let query: HashMap<String, String> = parsed.query_pairs().into_owned().collect();
    Ok((parsed.path().to_string(), query))
}

pub(super) fn extract_playlist_id(url_or_id: &str) -> String {
    if let Ok(parsed) = Url::parse(url_or_id) {
        if let Some((_, list)) = parsed.query_pairs().find(|(k, _)| k == "list") {
            return list.into_owned();
        }
    }
    url_or_id.trim().to_string()
}

pub(super) async fn resolve_playlist_or_mix_for_api(
    runtime: &AppRuntime,
    url: &str,
    limit: Option<usize>,
) -> Result<Vec<Value>, String> {
    let clean_url = url.trim();
    if clean_url.is_empty() {
        return Err("URL de playlist o mix requerida".into());
    }
    let pid = extract_playlist_id(clean_url);
    let is_music = clean_url.contains("music.youtube.com")
        || pid.starts_with("RDCLAK")
        || pid.starts_with("VL")
        || pid.starts_with("OLAK");
    let is_mix = pid.starts_with("RD");

    // 1. Try YouTube Music InnerTube directly for YT Music playlists/mixes.
    if is_music && !pid.is_empty() {
        if let Ok(ytm) = runtime.build_ytmusic_client() {
            if let Ok(ytm_items) = ytm
                .fetch_mix_or_playlist_items(clean_url, limit)
                .await
            {
                if ytm_items.len() > 1 || (!is_mix && !ytm_items.is_empty()) {
                    let vals = ytm_items
                        .into_iter()
                        .filter_map(|i| serde_json::to_value(i).ok())
                        .collect::<Vec<_>>();
                    if !vals.is_empty() {
                        return Ok(vals);
                    }
                }
            }
        }
    }

    // 2. Try YouTube InnerTube /next for RD mixes (now derives seed videoId from RD<vid>).
    if is_mix {
        let mix_limit = limit.unwrap_or(50).min(100);
        let snap = runtime.config.snapshot();
        let configured = if snap.cookies_file.trim().is_empty() {
            None
        } else {
            Some(snap.cookies_file.as_str())
        };
        let jar = runtime.cookie_store().load_jar(configured).ok();
        if let Ok(mix_items) = runtime
            .youtube
            .fetch_mix_items_with_cookies(clean_url, mix_limit, jar.as_ref())
            .await
        {
            if mix_items.len() > 1 {
                let vals = mix_items
                    .into_iter()
                    .filter_map(|i| serde_json::to_value(i).ok())
                    .collect::<Vec<_>>();
                if !vals.is_empty() {
                    return Ok(vals);
                }
            }
        }
    }

    // 3. Fallback to yt-dlp --flat-playlist.
    let ytdlp_limit = if is_mix {
        Some(limit.unwrap_or(50))
    } else {
        limit
    };
    let mut vals: Vec<Value> = match runtime.player.resolve_playlist(clean_url, ytdlp_limit).await {
        Ok(items) => items
            .into_iter()
            .filter_map(|i| serde_json::to_value(i).ok())
            .collect(),
        Err(err) => {
            if !is_mix {
                return Err(err.to_string());
            }
            Vec::new()
        }
    };

    // 4. For mixes, never settle for 0 or 1 item — expand via radio from the seed video.
    if is_mix && vals.len() <= 1 {
        let radio_limit = limit.unwrap_or(35).min(50);
        let seed_url = vals
            .first()
            .and_then(|v| v.get("url").and_then(Value::as_str))
            .map(ToString::to_string)
            .or_else(|| {
                extract_video_id(clean_url)
                    .or_else(|| playzi_core::youtube::extract_seed_video_from_playlist_id(&pid))
                    .map(|vid| format!("https://www.youtube.com/watch?v={vid}"))
            });
        if let Some(seed) = seed_url {
            if let Ok(radio_items) = runtime.youtube.fetch_radio_items(&seed, radio_limit).await {
                let mut seen: std::collections::HashSet<String> = vals
                    .iter()
                    .filter_map(|v| v.get("url").and_then(Value::as_str).map(ToString::to_string))
                    .collect();
                for item in radio_items {
                    if seen.insert(item.url.clone()) {
                        if let Ok(val) = serde_json::to_value(item) {
                            vals.push(val);
                        }
                    }
                }
            }
        }
    }

    if vals.is_empty() {
        return Err("No se encontraron videos o canciones en la playlist/mix".into());
    }
    Ok(vals)
}

