use super::*;

pub(super) async fn dispatch_catalog_routes(
    runtime: &AppRuntime,
    method: &str,
    path: &str,
    query: &HashMap<String, String>,
    body: Value,
) -> Result<RouteDispatch, String> {
    let res = match (method, path) {
        ("POST", "/api/content/playback") => {
            let db = runtime.state.db().map_err(|e| e.to_string())?;
            let settings = db.content(playzi_core::playback_session::DEFAULT_PROFILE_ID, &Value::Null)?;
            let id = body["channelId"].as_str().unwrap_or("");
            Ok(playzi_core::db::content::playback_preferences(
                &body["manual"],
                &settings["preferences"][id],
                &json!({"playbackQuality":runtime.config.snapshot().playback_quality}),
            ))
        }
        ("POST", "/api/content") => {
            let db = runtime.state.db().map_err(|e| e.to_string())?;
            db.content(playzi_core::playback_session::DEFAULT_PROFILE_ID, &body)
        }
        ("POST", "/api/content/filter") | ("GET", "/api/search") => {
            let db = runtime.state.db().map_err(|e| e.to_string())?;
            let content = db.content(playzi_core::playback_session::DEFAULT_PROFILE_ID, &Value::Null)?;
            let rules = content["rules"].as_array().unwrap();
            let show = runtime.config.snapshot().show_shorts;
            let bypass = query.get("bypass_filters").is_some_and(|s| s == "true") || body["bypass_filters"] == true;
            use playzi_core::db::content::filtered;
            if method == "POST" {
                let scope = body["scope"].as_str().unwrap_or("home");
                let items = body["items"].as_array().cloned().unwrap_or_default();
                return Ok(RouteDispatch::Matched(filtered(items, rules, scope, show, bypass, usize::MAX)));
            }
            let q = query.get("q").map(String::as_str).unwrap_or("");
            let scope = query.get("scope").map(String::as_str).unwrap_or("youtube");
            let filter = query.get("search_filter").map(String::as_str);
            let recency = query.get("recency").map(String::as_str);
            let continuation = query
                .get("continuation")
                .map(String::as_str)
                .filter(|s| !s.trim().is_empty());
            let cfg_snap = runtime.config.snapshot();
            let default_limit = cfg_snap.ytdlp_search_limit;
            let limit = query
                .get("limit")
                .and_then(|v| v.parse::<usize>().ok())
                .unwrap_or(default_limit).clamp(1, 100);
            let apply = |items: Value| filtered(items.as_array().cloned().unwrap_or_default(), rules, "search", show, bypass, limit);

            let needs_more = |batch: &[playzi_core::youtube::MediaItem]| {
                let result = apply(json!(batch));
                result["hidden_count"].as_u64().unwrap_or(0) > 0
                    && result["items"].as_array().is_some_and(|a| a.len() < limit)
            };
            let (items, next_continuation) = if scope.eq_ignore_ascii_case("music")
                || scope.eq_ignore_ascii_case("ytmusic")
            {
                let ytm = runtime.build_ytmusic_client().map_err(|e| e.to_string())?;
                let items = ytm
                    .search_candidates(q, filter, limit, needs_more)
                    .await
                    .map_err(|e| e.to_string())?;
                (items, None)
            } else {
                let configured = if cfg_snap.cookies_file.trim().is_empty() {
                    None
                } else {
                    Some(cfg_snap.cookies_file.as_str())
                };
                let jar = runtime.cookie_store().load_jar(configured).ok();
                let auth_user = runtime
                    .state
                    .read()
                    .map(|s| s.music_auth_user)
                    .unwrap_or(0);
                let page = runtime
                    .youtube
                    .search_page_with_options(
                        q,
                        limit,
                        recency,
                        continuation,
                        jar.as_ref(),
                        auth_user,
                        needs_more,
                    )
                    .await
                    .map_err(|e| e.to_string())?;
                (page.items, page.next_continuation)
            };
            let mut result = apply(json!(items));
            if query.get("include_candidates").is_some_and(|s| s == "true") {
                result["candidates"] = json!(items);
            }
            if let Some(tok) = next_continuation {
                result["nextContinuation"] = json!(tok);
            }
            Ok(result)
        }
        ("GET", "/api/downloads") => {
            let items = runtime.downloads.list_downloads().map_err(|e| e.to_string())?;
            Ok(json!({ "items": items }))
        }
        ("GET", "/api/downloads/status") => {
            let items = runtime
                .downloads
                .list_download_status()
                .map_err(|e| e.to_string())?;
            Ok(json!({ "items": items }))
        }
        ("POST", "/api/downloads") => {
            let req: DownloadRequest = serde_json::from_value(body)
                .map_err(|e| format!("Invalid download request: {e}"))?;
            runtime.downloads.start_download(req).map_err(|e| e.to_string())
        }
        ("POST", "/api/downloads/playlist") => {
            let playlist_id = body
                .get("playlistId")
                .and_then(Value::as_str)
                .map(str::trim)
                .filter(|s| !s.is_empty());
            let url = body
                .get("url")
                .and_then(Value::as_str)
                .map(str::trim)
                .filter(|s| !s.is_empty());
            let kind = body
                .get("kind")
                .and_then(Value::as_str)
                .unwrap_or("audio")
                .to_string();
            let quality = body
                .get("quality")
                .and_then(Value::as_str)
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .map(ToString::to_string);
            let audio_format = body
                .get("audioFormat")
                .and_then(Value::as_str)
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .map(ToString::to_string);
            let skip_existing = body
                .get("skipExisting")
                .and_then(Value::as_bool)
                .unwrap_or(true);
            let limit = body
                .get("limit")
                .and_then(Value::as_u64)
                .map(|n| (n as usize).clamp(1, 200));

            let (raw_items, resolved_title): (Vec<Value>, String) = if let Some(pl_id) = playlist_id
            {
                let pl = get_playlist(&runtime.state, pl_id)
                    .map_err(|e| e.to_string())?
                    .ok_or_else(|| "Playlist no encontrada".to_string())?;
                if pl.items.is_empty() {
                    return Err("La playlist está vacía".into());
                }
                (pl.items, pl.name)
            } else if let Some(target_url) = url {
                let items = resolve_playlist_or_mix_for_api(runtime, target_url, limit).await?;
                if items.is_empty() {
                    return Err("No se encontraron canciones o videos en la playlist/mix".into());
                }
                let fallback_title = body
                    .get("title")
                    .and_then(Value::as_str)
                    .map(str::trim)
                    .filter(|s| !s.is_empty())
                    .map(ToString::to_string)
                    .unwrap_or_else(|| {
                        let pid = extract_playlist_id(target_url);
                        if pid.starts_with("RD") {
                            items
                                .first()
                                .and_then(|i| i.get("title").and_then(Value::as_str))
                                .map(|t| format!("Mix - {t}"))
                                .unwrap_or_else(|| "Mix de YouTube".into())
                        } else if !pid.is_empty() {
                            format!("Playlist {pid}")
                        } else {
                            "Playlist".into()
                        }
                    });
                (items, fallback_title)
            } else {
                return Err("Se requiere playlistId o url".into());
            };

            let batch_title = body
                .get("title")
                .and_then(Value::as_str)
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .map(ToString::to_string)
                .unwrap_or(resolved_title);

            let collection = match body.get("collection").and_then(Value::as_str) {
                Some(raw) => raw.trim().to_string(),
                None => batch_title.clone(),
            };

            if !collection.is_empty() {
                let _ = create_collection(&runtime.state, &collection);
            }

            let items: Vec<BatchDownloadItem> = raw_items
                .into_iter()
                .filter_map(|v| {
                    let item_url = v
                        .get("url")
                        .and_then(Value::as_str)
                        .map(str::trim)
                        .filter(|s| !s.is_empty())?
                        .to_string();
                    let title = v
                        .get("title")
                        .and_then(Value::as_str)
                        .map(ToString::to_string);
                    let channel = v
                        .get("channel")
                        .or_else(|| v.get("sourceChannelName"))
                        .and_then(Value::as_str)
                        .map(ToString::to_string);
                    let thumbnail = v
                        .get("thumbnail")
                        .and_then(Value::as_str)
                        .map(ToString::to_string);
                    Some(BatchDownloadItem {
                        url: item_url,
                        title,
                        channel,
                        thumbnail,
                    })
                })
                .collect();

            if items.is_empty() {
                return Err("No se encontraron URLs válidas para descargar".into());
            }

            let batch_req = BatchDownloadRequest {
                items,
                kind,
                quality,
                audio_format,
                collection: Some(collection),
                batch_title: Some(batch_title),
                skip_existing,
            };
            let result = runtime
                .downloads
                .start_batch_download(batch_req)
                .map_err(|e| e.to_string())?;
            serde_json::to_value(result).map_err(|e| e.to_string())
        }
        ("POST", "/api/downloads/clear") => {
            let removed = runtime
                .downloads
                .clear_finished_downloads()
                .map_err(|e| e.to_string())?;
            Ok(json!({ "ok": true, "removed": removed }))
        }
        ("GET", "/api/library") => {
            let items = runtime.downloads.list_library().map_err(|e| e.to_string())?;
            Ok(json!({ "items": items }))
        }
        ("POST", "/api/library/prune-missing") => {
            let removed = runtime
                .downloads
                .prune_missing_library_items()
                .map_err(|e| e.to_string())?;
            Ok(json!({ "ok": true, "removed": removed }))
        }
        ("GET", "/api/history") => {
            let items = list_history(&runtime.state).map_err(|e| e.to_string())?;
            Ok(json!({ "items": items }))
        }
        ("POST", "/api/history") => {
            let has_url = body
                .get("url")
                .and_then(Value::as_str)
                .is_some_and(|s| !s.trim().is_empty());
            let has_target = body
                .get("target")
                .and_then(Value::as_str)
                .is_some_and(|s| !s.trim().is_empty());
            if !has_url && !has_target {
                return Err("Se requiere url o target para registrar historial".into());
            }
            let item = playzi_core::history::add_history_event(&runtime.state, body)
                .map_err(|e| e.to_string())?;
            Ok(json!({ "ok": true, "item": item }))
        }
        ("GET", "/api/channels") => {
            let items = list_channels(&runtime.state).map_err(|e| e.to_string())?;
            Ok(json!({ "items": items }))
        }
        ("POST", "/api/channels") => {
            let url = body.get("url").and_then(Value::as_str).unwrap_or("");
            let name = body.get("name").and_then(Value::as_str);
            runtime
                .youtube
                .add_channel(&runtime.state, url, name)
                .await
                .map_err(|e| e.to_string())
        }
        ("POST", "/api/channels/refresh") => {
            let res = runtime
                .autosync
                .refresh_section(SyncSection::Channels)
                .await
                .map_err(|e| e.to_string())?;
            Ok(json!({ "ok": true, "result": res }))
        }
        ("POST", "/api/channels/sync-subscriptions") => {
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
            let res = runtime
                .youtube
                .sync_subscriptions_with_cookies_and_user(
                    jar.as_ref(),
                    auth_user,
                    &runtime.state,
                )
                .await
                .map_err(|e| e.to_string())?;
            let items = list_channels(&runtime.state).map_err(|e| e.to_string())?;
            let feed = list_feed(&runtime.state).map_err(|e| e.to_string())?;
            Ok(json!({
                "ok": true,
                "authenticated": res.authenticated,
                "syncedCount": res.synced_count,
                "addedCount": res.added_count,
                "updatedCount": res.updated_count,
                "removedCount": res.removed_count,
                "totalChannels": res.total_channels,
                "feedCount": res.feed_count,
                "lastSync": res.last_sync,
                "items": items,
                "feed": feed,
            }))
        }
        ("GET", "/api/channel") => {
            let url = query.get("url").map(String::as_str).unwrap_or("");
            let tab = query.get("tab").map(String::as_str).unwrap_or("videos");
            let page = query
                .get("page")
                .and_then(|v| v.parse::<usize>().ok())
                .unwrap_or(1);
            let page_size = query
                .get("page_size")
                .and_then(|v| v.parse::<usize>().ok())
                .unwrap_or(30);
            if tab.eq_ignore_ascii_case("music") {
                let resolved_url = if playzi_core::youtube::extract_video_id(url).is_some()
                    && !url.contains("/channel/")
                    && !url.contains("/@")
                {
                    let meta = runtime
                        .youtube
                        .metadata_for_url(url)
                        .await
                        .map_err(|e| e.to_string())?;
                    meta.channel_url
                        .ok_or_else(|| "No se pudo identificar el canal de este video".to_string())?
                } else {
                    url.to_string()
                };
                let channel_id = runtime
                    .youtube
                    .resolve_channel_id(&resolved_url)
                    .await
                    .map_err(|e| e.to_string())?;
                let ytm = runtime.build_ytmusic_client().map_err(|e| e.to_string())?;
                let artist = ytm
                    .get_artist_info(&channel_id)
                    .await
                    .map_err(|e| e.to_string())?;
                let canonical = format!("https://www.youtube.com/channel/{channel_id}");
                let mut items = artist.songs.clone();
                for rel in &artist.releases {
                    items.push(playzi_core::youtube::MediaItem {
                        id: rel.id.clone(),
                        url: rel.url.clone(),
                        title: rel.title.clone(),
                        channel: if rel.subtitle.is_empty() {
                            artist.name.clone()
                        } else {
                            rel.subtitle.clone()
                        },
                        channel_url: Some(canonical.clone()),
                        duration: None,
                        duration_text: "Lanzamiento".into(),
                        thumbnail: if rel.thumbnail.is_empty() {
                            None
                        } else {
                            Some(rel.thumbnail.clone())
                        },
                        view_count: None,
                        live: false,
                        members_only: false,
                        result_type: Some("album".into()),
                        watched_percent: None,
                        published_time_text: None,
                        description_snippet: None,
                    });
                }
                let followed_id = runtime
                    .state
                    .read()
                    .ok()
                    .and_then(|s| {
                        s.channels.iter().find_map(|c| {
                            let cu = c.get("url").and_then(Value::as_str).unwrap_or("");
                            if cu.eq_ignore_ascii_case(&canonical) || cu.contains(&channel_id) {
                                c.get("id").and_then(Value::as_str).map(ToString::to_string)
                            } else {
                                None
                            }
                        })
                    });
                let tab_error = if items.is_empty() {
                    "Este canal no tiene perfil o canciones en YouTube Music.".to_string()
                } else {
                    String::new()
                };
                return Ok(RouteDispatch::Matched(json!({
                    "name": artist.name,
                    "url": canonical,
                    "channelId": channel_id,
                    "handle": "",
                    "avatar": artist.thumbnail,
                    "subscriberCount": null,
                    "tab": "music",
                    "page": 1,
                    "pageSize": page_size,
                    "hasMore": false,
                    "items": items,
                    "tabError": tab_error,
                    "alreadyFollowed": followed_id.is_some(),
                    "followedChannelId": followed_id,
                })));
            }
            let res = runtime
                .youtube
                .browse_channel(url, tab, page, page_size, Some(&runtime.state))
                .await
                .map_err(|e| e.to_string())?;
            serde_json::to_value(res).map_err(|e| e.to_string())
        }
        ("GET", "/api/feed") => {
            let items = list_feed(&runtime.state).map_err(|e| e.to_string())?;
            Ok(json!({ "items": items }))
        }

        _ => return Ok(RouteDispatch::Unmatched(body)),
    };
    Ok(RouteDispatch::Matched(res?))
}
