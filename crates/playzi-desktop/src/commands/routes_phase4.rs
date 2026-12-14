use playzi_core::db::PlayEventInput;
use playzi_core::playlist_import::{
    ImportCandidate, ResolvedImportItem, fetch_public_playlist_url, parse_import_text,
    score_candidate_match,
};
use playzi_core::playlists::{get_playlist, list_playlists};
use playzi_core::scrobbler::ScrobbleTrack;
use playzi_core::storage_stats::compute_storage_stats;
use serde_json::{Value, json};

use super::*;

pub(super) async fn dispatch_phase4_routes(
    runtime: &AppRuntime,
    method: &str,
    path: &str,
    query: &HashMap<String, String>,
    body: Value,
) -> Result<RouteDispatch, String> {
    let res = match (method, path) {
        ("GET", "/api/library/search-fts") => {
            let q = query.get("q").map(String::as_str).unwrap_or("");
            let limit = query
                .get("limit")
                .and_then(|v| v.parse::<usize>().ok())
                .unwrap_or(30);
            let db = runtime.state.db().map_err(|e| e.to_string())?;
            let items = db.search_tracks_fts(q, limit).map_err(|e| e.to_string())?;
            Ok(json!({ "items": items }))
        }
        ("GET", "/api/stats/wrapped") => {
            let range = query.get("range").map(String::as_str).unwrap_or("30d");
            let db = runtime.state.db().map_err(|e| e.to_string())?;
            let stats = db.query_wrapped(range).map_err(|e| e.to_string())?;
            serde_json::to_value(stats).map_err(|e| e.to_string())
        }
        ("POST", "/api/stats/play-event") => {
            let input: PlayEventInput = serde_json::from_value(body)
                .map_err(|e| format!("Invalid play-event payload: {e}"))?;
            let db = runtime.state.db().map_err(|e| e.to_string())?;
            let event_id = db.record_play_event(&input).map_err(|e| e.to_string())?;

            let scrobbler = runtime.scrobbler.clone();
            let scrobble_track = ScrobbleTrack {
                title: input.title.clone(),
                artist: input.channel.clone(),
                album: String::new(),
                duration_secs: input.duration_secs,
                listened_secs: input.listened_secs,
                timestamp_unix: 0,
            };
            tauri::async_runtime::spawn(async move {
                let _ = scrobbler.maybe_scrobble(scrobble_track).await;
            });

            Ok(json!({ "ok": true, "eventId": event_id }))
        }
        ("GET", "/api/scrobble/status") => {
            let status = runtime.scrobbler.status();
            serde_json::to_value(status).map_err(|e| e.to_string())
        }
        ("POST", "/api/scrobble/flush") => {
            let outcome = runtime
                .scrobbler
                .flush_queue()
                .await
                .map_err(|e| e.to_string())?;
            serde_json::to_value(outcome).map_err(|e| e.to_string())
        }
        ("POST", "/api/playlists/import/parse") => {
            let url = body
                .get("url")
                .and_then(Value::as_str)
                .map(str::trim)
                .unwrap_or("");
            let text = body.get("text").and_then(Value::as_str).unwrap_or("");
            let name = body
                .get("name")
                .and_then(Value::as_str)
                .map(str::trim)
                .filter(|s| !s.is_empty());

            let parsed = if !url.is_empty() && text.trim().is_empty() {
                fetch_public_playlist_url(url)
                    .await
                    .map_err(|e| e.to_string())?
            } else {
                parse_import_text(text, name)
            };
            serde_json::to_value(parsed).map_err(|e| e.to_string())
        }
        ("POST", "/api/playlists/import/resolve") => {
            let candidates: Vec<ImportCandidate> = body
                .get("candidates")
                .cloned()
                .ok_or_else(|| "candidates es requerido".to_string())
                .and_then(|v| {
                    serde_json::from_value(v)
                        .map_err(|e| format!("Invalid candidates payload: {e}"))
                })?;
            let scope = body
                .get("scope")
                .and_then(Value::as_str)
                .unwrap_or("music");

            let ytm = if scope.eq_ignore_ascii_case("music") {
                runtime.build_ytmusic_client().ok()
            } else {
                None
            };

            let mut resolved = Vec::with_capacity(candidates.len().min(40));
            for cand in candidates.into_iter().take(40) {
                let mut matched_item: Option<Value> = None;

                if !cand.url.is_empty() && extract_video_id(&cand.url).is_some() {
                    if let Ok(meta) = runtime.youtube.metadata_for_url(&cand.url).await {
                        matched_item = serde_json::to_value(meta).ok();
                    }
                }

                if matched_item.is_none() && !cand.query.trim().is_empty() {
                    if let Some(ref ytm_client) = ytm {
                        if let Ok(items) = ytm_client.search_music(&cand.query, Some("songs"), 1).await {
                            if let Some(first) = items.into_iter().next() {
                                matched_item = serde_json::to_value(first).ok();
                            }
                        }
                    }
                    if matched_item.is_none() {
                        if let Ok(items) = runtime.youtube.search(&cand.query, 1).await {
                            if let Some(first) = items.into_iter().next() {
                                matched_item = serde_json::to_value(first).ok();
                            }
                        }
                    }
                }

                let confidence = matched_item
                    .as_ref()
                    .map(|it| score_candidate_match(&cand, it))
                    .unwrap_or(0.0);
                resolved.push(ResolvedImportItem {
                    query: cand.query,
                    original_title: cand.title,
                    original_artist: cand.artist,
                    matched: matched_item.is_some(),
                    confidence,
                    item: matched_item,
                });
            }

            Ok(json!({ "items": resolved }))
        }
        ("POST", "/api/playlists/offline-sync/run") => {
            let outcome = sync_all_offline_playlists(runtime)?;
            Ok(outcome)
        }
        _ => return Ok(RouteDispatch::Unmatched(body)),
    };
    Ok(RouteDispatch::Matched(res?))
}

pub(super) fn sync_offline_playlist(runtime: &AppRuntime, playlist_id: &str) -> Result<Value, String> {
    let pl = get_playlist(&runtime.state, playlist_id)
        .map_err(|e| e.to_string())?
        .ok_or_else(|| "Playlist no encontrada".to_string())?;
    let cfg = runtime.config.snapshot();
    let max_bytes = (cfg.offline_cache_max_mb as u64) * 1024 * 1024;
    let stats = compute_storage_stats(&cfg);
    if stats.downloads.bytes >= max_bytes {
        return Ok(json!({
            "ok": true,
            "playlistId": pl.id,
            "queued": 0,
            "budgetExceeded": true,
            "usedMb": stats.downloads.bytes / (1024 * 1024),
            "maxMb": cfg.offline_cache_max_mb,
        }));
    }

    let items: Vec<BatchDownloadItem> = pl
        .items
        .iter()
        .filter_map(|v| {
            let item_url = v
                .get("url")
                .and_then(Value::as_str)
                .map(str::trim)
                .filter(|s| !s.is_empty())?
                .to_string();
            Some(BatchDownloadItem {
                url: item_url,
                title: v.get("title").and_then(Value::as_str).map(ToString::to_string),
                channel: v
                    .get("channel")
                    .or_else(|| v.get("sourceChannelName"))
                    .and_then(Value::as_str)
                    .map(ToString::to_string),
                thumbnail: v
                    .get("thumbnail")
                    .and_then(Value::as_str)
                    .map(ToString::to_string),
            })
        })
        .collect();

    if items.is_empty() {
        return Ok(json!({
            "ok": true,
            "playlistId": pl.id,
            "queued": 0,
            "budgetExceeded": false,
        }));
    }

    let _ = create_collection(&runtime.state, &pl.name);
    let batch_req = BatchDownloadRequest {
        items,
        kind: "audio".into(),
        quality: None,
        collection: Some(pl.name.clone()),
        batch_title: Some(format!("Offline: {}", pl.name)),
        skip_existing: true,
    };
    let batch = runtime
        .downloads
        .start_batch_download(batch_req)
        .map_err(|e| e.to_string())?;
    Ok(json!({
        "ok": true,
        "playlistId": pl.id,
        "queued": batch.enqueued_count,
        "skipped": batch.skipped_existing_count + batch.skipped_active_count,
        "budgetExceeded": false,
    }))
}

pub(super) fn sync_all_offline_playlists(runtime: &AppRuntime) -> Result<Value, String> {
    let playlists = list_playlists(&runtime.state).map_err(|e| e.to_string())?;
    let mut synced = Vec::new();
    for pl in playlists {
        if pl.offline_sync {
            if let Ok(res) = sync_offline_playlist(runtime, &pl.id) {
                synced.push(res);
            }
        }
    }
    Ok(json!({ "ok": true, "results": synced }))
}
