use super::*;

pub(super) async fn dispatch_realtime_routes(
    runtime: &AppRuntime,
    method: &str,
    path: &str,
    query: &HashMap<String, String>,
    body: Value,
) -> Result<RouteDispatch, String> {
    let res = match (method, path) {
        ("POST", "/api/play") => {
            let req: PlayRequest = serde_json::from_value(body).map_err(|e| e.to_string())?;
            let player = runtime.player.clone();
            let resp = tokio::task::spawn_blocking(move || player.play(req))
                .await
                .map_err(|e| e.to_string())?
                .map_err(|e| e.to_string())?;
            serde_json::to_value(resp).map_err(|e| e.to_string())
        }
        ("GET", "/api/player/status") => Ok(runtime.player_status()),
        ("GET", "/api/libmpv/status") => {
            Ok(json!(runtime.native_host.status(&runtime.config.snapshot().data_dir)))
        }
        ("POST", "/api/libmpv/prepare") => runtime.native_host.prepare_audio(runtime,&body).await,
        ("POST", "/api/libmpv/cancel") => {
            runtime.native_host.invalidate_preload();
            Ok(json!({"ok":true}))
        }
        ("GET", "/api/libmpv/controls") => runtime.native_host.panel(),
        ("POST", "/api/libmpv/controls") => {
            let generation = body["generation"].as_u64().ok_or("Falta la sesión")?;
            let action = serde_json::from_value(body).map_err(|e|e.to_string())?;
            let folder = runtime.config.snapshot().media_root.join("Capturas");
            let host = runtime.native_host.clone();
            tokio::task::spawn_blocking(move || host.adjust(generation, action, &folder))
                .await.map_err(|e|e.to_string())?
        }
        ("POST", "/api/player/control") => {
            let cmd: PlayerControlCommand =
                serde_json::from_value(body).map_err(|e| e.to_string())?;
            let st = runtime.player.control(cmd).map_err(|e| e.to_string())?;
            serde_json::to_value(st).map_err(|e| e.to_string())
        }
        ("POST", "/api/player/stop") => {
            let st = runtime.player.stop().map_err(|e| e.to_string())?;
            serde_json::to_value(st).map_err(|e| e.to_string())
        }
        ("POST", "/api/player/log") => {
            let event = body
                .get("event")
                .and_then(Value::as_str)
                .unwrap_or("event");
            let details = body
                .get("details")
                .and_then(Value::as_str)
                .unwrap_or("");
            runtime.player.log_web_player("ui", event, details);
            Ok(json!({ "ok": true }))
        }
        ("GET", "/api/player/info") => {
            let url = query.get("url").cloned().unwrap_or_default();
            let quality = query.get("quality").map(String::as_str);
            let audio_lang = query
                .get("audio_lang")
                .map(String::as_str)
                .filter(|s| !s.trim().is_empty());
            let force_refresh = matches!(
                query.get("refresh").map(String::as_str),
                Some("1" | "true")
            );
            let is_prefetch = matches!(
                query.get("prefetch").map(String::as_str),
                Some("1" | "true")
            );
            let info = runtime
                .player
                .resolve_stream_with_prefetch(
                    &url,
                    quality,
                    false,
                    force_refresh,
                    audio_lang,
                    is_prefetch,
                )
                .await
                .map_err(|e| e.to_string())?;
            serde_json::to_value(info).map_err(|e| e.to_string())
        }
        ("GET", "/api/player/audio") => {
            let url = query.get("url").cloned().unwrap_or_default();
            let force_refresh = matches!(
                query.get("refresh").map(String::as_str),
                Some("1" | "true")
            );
            let is_prefetch = matches!(
                query.get("prefetch").map(String::as_str),
                Some("1" | "true")
            );
            runtime
                .player
                .resolve_audio_for_language(
                    &url,
                    force_refresh,
                    is_prefetch,
                    query.get("audio_lang").map(String::as_str),
                )
                .await
                .map_err(|e| e.to_string())
        }
        ("GET", "/api/player/audio-tracks") => {
            let url = query.get("url").cloned().unwrap_or_default();
            let tracks = runtime
                .player
                .resolve_audio_tracks(&url)
                .await
                .map_err(|e| e.to_string())?;
            Ok(json!({ "tracks": tracks }))
        }
        ("POST", "/api/player/proxy-cancel") => {
            let epoch = playzi_core::player::cancel_inflight_proxy_requests();
            Ok(json!({ "ok": true, "epoch": epoch }))
        }
        ("GET", "/api/player/proxy-metrics") => {
            let metrics = playzi_core::player::proxy_metrics_snapshot();
            serde_json::to_value(metrics).map_err(|e| e.to_string())
        }
        ("POST", "/api/player/playlist") => {
            let url = body
                .get("url")
                .and_then(Value::as_str)
                .unwrap_or("")
                .trim()
                .to_string();
            let limit = body
                .get("limit")
                .and_then(Value::as_u64)
                .filter(|v| *v > 0)
                .map(|v| v as usize);
            let items = resolve_playlist_or_mix_for_api(runtime, &url, limit).await?;
            Ok(json!({ "items": items, "requiresLogin": false }))
        }
        ("GET", "/api/profile") => {
            let prof = ensure_user_profile(&runtime.state).map_err(|e| e.to_string())?;
            Ok(prof.public_json())
        }
        ("POST", "/api/profile") => {
            let req: ProfileUpdateRequest = serde_json::from_value(body)
                .map_err(|e| format!("Invalid profile payload: {e}"))?;
            let prof = update_user_profile(&runtime.state, req).map_err(|e| e.to_string())?;
            runtime
                .social
                .send_profile_update(&prof.display_name, &prof.google_account_name)
                .await;
            Ok(prof.public_json())
        }
        ("GET", "/api/friends") => {
            let items = list_friends(&runtime.state).map_err(|e| e.to_string())?;
            Ok(json!({ "items": items }))
        }
        ("POST", "/api/friends") => {
            let req: FriendUpsertRequest = serde_json::from_value(body)
                .map_err(|e| format!("Invalid friend payload: {e}"))?;
            let items = upsert_friend(&runtime.state, req).map_err(|e| e.to_string())?;
            Ok(json!({ "items": items }))
        }
        ("GET", "/api/party/status") => {
            let snap = runtime.party.status().await;
            serde_json::to_value(snap).map_err(|e| e.to_string())
        }
        ("POST", "/api/party/host") => {
            let req: StartHostRequest = serde_json::from_value(body)
                .map_err(|e| format!("Invalid host request: {e}"))?;
            let snap = runtime
                .party
                .start_host(req)
                .await
                .map_err(|e| e.to_string())?;
            let current_title = snap
                .playback
                .current_index
                .and_then(|idx| snap.queue.get(idx))
                .map(|q| q.title.clone())
                .unwrap_or_default();
            let room_info = playzi_core::social::PublishedRoomInfo {
                room_code: snap.room_code.clone(),
                invite_url: if !snap.public_ws_url.is_empty() {
                    snap.public_ws_url.clone()
                } else {
                    snap.invite_url.clone()
                },
                room_access: snap.room_access.clone(),
                participants_count: snap.participants.len(),
                current_title,
            };
            runtime.social.publish_room_presence(Some(room_info)).await;
            serde_json::to_value(snap).map_err(|e| e.to_string())
        }
        ("POST", "/api/party/tunnel") => {
            let snap = runtime
                .party
                .start_cloudflare_tunnel()
                .await
                .map_err(|e| e.to_string())?;
            serde_json::to_value(snap).map_err(|e| e.to_string())
        }
        ("POST", "/api/party/public-host") => {
            let public_host = body
                .get("publicHost")
                .and_then(Value::as_str)
                .unwrap_or("")
                .to_string();
            let snap = runtime
                .party
                .set_public_host(public_host)
                .await
                .map_err(|e| e.to_string())?;
            serde_json::to_value(snap).map_err(|e| e.to_string())
        }
        ("POST", "/api/party/join") => {
            let req: JoinSessionRequest = serde_json::from_value(body)
                .map_err(|e| format!("Invalid join request: {e}"))?;
            let snap = runtime
                .party
                .join_session(req)
                .await
                .map_err(|e| e.to_string())?;
            runtime.social.force_clear_room_presence().await;
            serde_json::to_value(snap).map_err(|e| e.to_string())
        }
        ("POST", "/api/party/leave") => {
            let snap = runtime.party.leave_or_stop().await;
            runtime.social.force_clear_room_presence().await;
            serde_json::to_value(snap).map_err(|e| e.to_string())
        }
        ("POST", "/api/party/queue/add") => {
            let play_next = body
                .get("playNext")
                .and_then(Value::as_bool)
                .unwrap_or(false);
            let item_val = body.get("item").cloned().unwrap_or(body);
            let item: AddQueueItemInput = serde_json::from_value(item_val)
                .map_err(|e| format!("Invalid queue item: {e}"))?;
            let snap = runtime
                .party
                .add_to_queue(item, play_next)
                .await
                .map_err(|e| e.to_string())?;
            serde_json::to_value(snap).map_err(|e| e.to_string())
        }
        ("POST", "/api/party/queue/remove") => {
            let index = body
                .get("index")
                .and_then(Value::as_u64)
                .ok_or_else(|| "Missing index".to_string())? as usize;
            let snap = runtime
                .party
                .remove_queue_item(index)
                .await
                .map_err(|e| e.to_string())?;
            serde_json::to_value(snap).map_err(|e| e.to_string())
        }
        ("POST", "/api/party/playback") => {
            let update: PlaybackSyncUpdate = serde_json::from_value(body)
                .map_err(|e| format!("Invalid playback update: {e}"))?;
            let snap = runtime
                .party
                .sync_playback(update)
                .await
                .map_err(|e| e.to_string())?;
            serde_json::to_value(snap).map_err(|e| e.to_string())
        }
        ("POST", "/api/party/policy") => {
            let req: PolicyUpdateRequest = serde_json::from_value(body)
                .map_err(|e| format!("Invalid policy update: {e}"))?;
            let snap = runtime
                .party
                .update_policy(req)
                .await
                .map_err(|e| e.to_string())?;
            serde_json::to_value(snap).map_err(|e| e.to_string())
        }
        ("POST", "/api/party/permissions") => {
            let req: ParticipantPermissionsUpdateRequest = serde_json::from_value(body)
                .map_err(|e| format!("Invalid permissions update: {e}"))?;
            let snap = runtime
                .party
                .update_participant_permissions(req)
                .await
                .map_err(|e| e.to_string())?;
            serde_json::to_value(snap).map_err(|e| e.to_string())
        }
        ("POST", "/api/party/kick") => {
            let user_id = body
                .get("userId")
                .and_then(Value::as_str)
                .unwrap_or("")
                .to_string();
            let snap = runtime
                .party
                .kick_participant(&user_id)
                .await
                .map_err(|e| e.to_string())?;
            serde_json::to_value(snap).map_err(|e| e.to_string())
        }
        ("POST", "/api/party/room-access") => {
            let room_access = body
                .get("roomAccess")
                .and_then(Value::as_str)
                .unwrap_or("request")
                .to_string();
            let snap = runtime
                .party
                .set_room_access(room_access)
                .await
                .map_err(|e| e.to_string())?;
            serde_json::to_value(snap).map_err(|e| e.to_string())
        }
        ("POST", "/api/party/reaction") => {
            let emoji = body
                .get("emoji")
                .and_then(Value::as_str)
                .unwrap_or("🔥")
                .to_string();
            let mood = body
                .get("mood")
                .and_then(Value::as_str)
                .unwrap_or("party")
                .to_string();
            runtime
                .party
                .send_reaction(emoji, mood)
                .await
                .map_err(|e| e.to_string())?;
            Ok(json!({ "ok": true }))
        }
        ("GET", "/api/social/status") => {
            let snap = runtime.social.status().await;
            serde_json::to_value(snap).map_err(|e| e.to_string())
        }
        ("POST", "/api/social/sync") => {
            runtime.social.request_sync().await;
            let snap = runtime.social.status().await;
            serde_json::to_value(snap).map_err(|e| e.to_string())
        }
        ("POST", "/api/social/config") => {
            let hub_url = body
                .get("socialHubUrl")
                .and_then(Value::as_str)
                .unwrap_or("")
                .trim()
                .to_string();
            let _ = runtime
                .config
                .update(ConfigUpdate {
                    social_hub_url: Some(hub_url),
                    ..Default::default()
                })
                .map_err(|e| e.to_string())?;
            runtime.social.reconnect();
            let snap = runtime.social.status().await;
            serde_json::to_value(snap).map_err(|e| e.to_string())
        }
        ("POST", "/api/social/friends/request") => {
            let user_id = body.get("userId").and_then(Value::as_str).unwrap_or("");
            let snap = runtime
                .social
                .send_friend_request(user_id)
                .await
                .map_err(|e| e.to_string())?;
            serde_json::to_value(snap).map_err(|e| e.to_string())
        }
        ("POST", "/api/social/friends/respond") => {
            let request_id = body.get("requestId").and_then(Value::as_str).unwrap_or("");
            let accept = body.get("accept").and_then(Value::as_bool).unwrap_or(false);
            let snap = runtime
                .social
                .respond_friend_request(request_id, accept)
                .await
                .map_err(|e| e.to_string())?;
            serde_json::to_value(snap).map_err(|e| e.to_string())
        }
        ("POST", "/api/social/friends/cancel") => {
            let request_id = body.get("requestId").and_then(Value::as_str).unwrap_or("");
            let snap = runtime
                .social
                .cancel_friend_request(request_id)
                .await
                .map_err(|e| e.to_string())?;
            serde_json::to_value(snap).map_err(|e| e.to_string())
        }
        ("POST", "/api/social/friends/remove") => {
            let user_id = body.get("userId").and_then(Value::as_str).unwrap_or("");
            let snap = runtime
                .social
                .remove_friend(user_id)
                .await
                .map_err(|e| e.to_string())?;
            serde_json::to_value(snap).map_err(|e| e.to_string())
        }
        ("POST", "/api/social/room/invite") => {
            let user_id = body.get("userId").and_then(Value::as_str).unwrap_or("");
            let party_snap = runtime.party.status().await;
            let room_code = body
                .get("roomCode")
                .and_then(Value::as_str)
                .filter(|s| !s.trim().is_empty())
                .unwrap_or(&party_snap.room_code);
            let fallback_url = if !party_snap.public_ws_url.is_empty() {
                &party_snap.public_ws_url
            } else {
                &party_snap.invite_url
            };
            let invite_url = body
                .get("inviteUrl")
                .and_then(Value::as_str)
                .filter(|s| !s.trim().is_empty())
                .unwrap_or(fallback_url);
            runtime
                .social
                .invite_friend_to_room(user_id, room_code, invite_url)
                .await
                .map_err(|e| e.to_string())?;
            Ok(json!({ "ok": true }))
        }
        ("POST", "/api/social/room/join-request") => {
            let user_id = body.get("userId").and_then(Value::as_str).unwrap_or("");
            let room_code = body.get("roomCode").and_then(Value::as_str);
            runtime
                .social
                .request_join_friend_room(user_id, room_code)
                .await
                .map_err(|e| e.to_string())?;
            Ok(json!({ "ok": true }))
        }
        ("POST", "/api/social/room/join-respond") => {
            let request_id = body.get("requestId").and_then(Value::as_str).unwrap_or("");
            let accept = body.get("accept").and_then(Value::as_bool).unwrap_or(false);
            let party_snap = runtime.party.status().await;
            let is_active_host =
                party_snap.active && party_snap.role == playzi_core::party::PartyRole::Host;
            let invite_url = if !is_active_host {
                None
            } else if !party_snap.public_ws_url.is_empty() {
                Some(party_snap.public_ws_url.as_str())
            } else if !party_snap.invite_url.is_empty() {
                Some(party_snap.invite_url.as_str())
            } else {
                None
            };
            if accept && (!is_active_host || invite_url.is_none()) {
                let _ = runtime
                    .social
                    .respond_join_request(request_id, false, None)
                    .await;
                return Err(
                    "No tienes una sesión activa para aceptar esta solicitud.".to_string(),
                );
            }
            let snap = runtime
                .social
                .respond_join_request(request_id, accept, invite_url)
                .await
                .map_err(|e| e.to_string())?;
            serde_json::to_value(snap).map_err(|e| e.to_string())
        }
        ("POST", "/api/social/room/invite/dismiss") => {
            let invite_id = body.get("inviteId").and_then(Value::as_str).unwrap_or("");
            let snap = runtime.social.dismiss_room_invite(invite_id).await;
            serde_json::to_value(snap).map_err(|e| e.to_string())
        }
        ("GET", "/api/discord/status") => {
            let snap = runtime.discord.status().await;
            serde_json::to_value(snap).map_err(|e| e.to_string())
        }
        ("POST", "/api/discord/presence") => {
            let media: playzi_core::discord::DiscordMediaState = serde_json::from_value(body)
                .map_err(|e| format!("Invalid Discord presence payload: {e}"))?;
            if media.active && !media.title.trim().is_empty() {
                runtime.discord.update_media(Some(media)).await;
            } else {
                runtime.discord.update_media(None).await;
            }
            Ok(json!({ "ok": true }))
        }
        ("POST", "/api/discord/join-respond") => {
            let user_id = body.get("userId").and_then(Value::as_str).unwrap_or("");
            let accept = body.get("accept").and_then(Value::as_bool).unwrap_or(false);
            let snap = runtime
                .discord
                .respond_join_request(user_id, accept)
                .await
                .map_err(|e| e.to_string())?;
            serde_json::to_value(snap).map_err(|e| e.to_string())
        }
        ("POST", "/api/discord/reconnect") => {
            runtime.discord.reconnect().await;
            let snap = runtime.discord.status().await;
            serde_json::to_value(snap).map_err(|e| e.to_string())
        }
        ("GET", "/api/local-server/status") => {
            let snap = runtime.local_server.status().await;
            serde_json::to_value(snap).map_err(|e| e.to_string())
        }
        ("POST", "/api/local-server/regenerate-pin") => {
            let snap = runtime.local_server.regenerate_pin().await;
            serde_json::to_value(snap).map_err(|e| e.to_string())
        }
        ("POST", "/api/local-server/now-playing") => {
            let mut snap: playzi_core::local_server::NowPlayingSnapshot =
                serde_json::from_value(body)
                    .map_err(|e| format!("Invalid now-playing payload: {e}"))?;
            let sess = runtime.session.snapshot();
            if snap.queue_revision == 0 && sess.revision > 0 {
                snap.queue_revision = sess.revision;
            }
            if snap.playback_rate <= 0.0 || !snap.playback_rate.is_finite() {
                snap.playback_rate = sess.playback_rate;
            }
            if snap.repeat.trim().is_empty() {
                snap.repeat = sess.repeat.as_str().to_string();
            }
            runtime.local_server.update_now_playing(snap);
            Ok(json!({
                "ok": true,
                "connectedClients": runtime.local_server.connected_clients(),
                "queueRevision": runtime.local_server.current_queue_revision(),
            }))
        }
        ("GET", "/api/local-server/devices") => {
            let cfg = runtime.config.snapshot();
            let devices = runtime.local_server.list_devices();
            let pending = runtime.local_server.list_pending_pairings();
            let discovery_active = runtime.local_server.is_discovery_active().await;
            let peers = runtime.local_server.discovered_peers().await;
            Ok(json!({
                "devices": devices,
                "pendingPairings": pending,
                "discoveryEnabled": cfg.local_server_discovery_enabled,
                "discoveryActive": discovery_active,
                "discoveredPeers": peers,
            }))
        }
        ("POST", "/api/local-server/pair/respond") => {
            let request_id = body
                .get("requestId")
                .and_then(Value::as_str)
                .unwrap_or("")
                .trim();
            if request_id.is_empty() {
                return Err("requestId requerido".into());
            }
            let accept = body.get("accept").and_then(Value::as_bool).unwrap_or(false);
            let role = body
                .get("role")
                .and_then(Value::as_str)
                .and_then(playzi_core::connect::DeviceRole::parse);
            let name_override = body
                .get("name")
                .and_then(Value::as_str)
                .map(str::trim)
                .filter(|s| !s.is_empty());
            let device = runtime
                .local_server
                .respond_pairing(request_id, accept, role, name_override)?;
            Ok(json!({
                "ok": true,
                "device": device,
                "devices": runtime.local_server.list_devices(),
                "pendingPairings": runtime.local_server.list_pending_pairings(),
            }))
        }
        ("POST", "/api/local-server/devices/role") => {
            let device_id = body
                .get("deviceId")
                .and_then(Value::as_str)
                .unwrap_or("")
                .trim();
            let role_str = body.get("role").and_then(Value::as_str).unwrap_or("");
            let role = playzi_core::connect::DeviceRole::parse(role_str)
                .ok_or_else(|| "Rol inválido (viewer, contributor o controller)".to_string())?;
            if device_id.is_empty() {
                return Err("deviceId requerido".into());
            }
            let device = runtime.local_server.update_device_role(device_id, role)?;
            Ok(json!({
                "ok": true,
                "device": device,
                "devices": runtime.local_server.list_devices(),
            }))
        }
        ("POST", "/api/local-server/devices/revoke") => {
            let device_id = body
                .get("deviceId")
                .and_then(Value::as_str)
                .unwrap_or("")
                .trim();
            if device_id.is_empty() {
                return Err("deviceId requerido".into());
            }
            let revoked = runtime.local_server.revoke_device(device_id)?;
            Ok(json!({
                "ok": true,
                "revoked": revoked,
                "devices": runtime.local_server.list_devices(),
            }))
        }
        ("POST", "/api/local-server/devices/delete") => {
            let device_id = body
                .get("deviceId")
                .and_then(Value::as_str)
                .unwrap_or("")
                .trim();
            if device_id.is_empty() {
                return Err("deviceId requerido".into());
            }
            let deleted = runtime.local_server.delete_device(device_id)?;
            Ok(json!({
                "ok": true,
                "deleted": deleted,
                "devices": runtime.local_server.list_devices(),
            }))
        }
        ("POST", "/api/local-server/discovery/scan") => {
            let cfg = runtime.config.snapshot();
            let peers = runtime.local_server.scan_lan_peers().await;
            let active = runtime.local_server.is_discovery_active().await;
            Ok(json!({
                "ok": true,
                "enabled": cfg.local_server_discovery_enabled,
                "active": active,
                "peers": peers,
            }))
        }
        ("POST", "/api/local-server/transfer/pull") => {
            let raw_peer_url = body
                .get("peerUrl")
                .and_then(Value::as_str)
                .unwrap_or("")
                .trim();
            let token = body
                .get("token")
                .and_then(Value::as_str)
                .unwrap_or("")
                .trim();
            if raw_peer_url.is_empty() || token.is_empty() {
                return Err("URL del equipo origen y token/PIN requeridos".into());
            }
            let base = playzi_core::connect::validate_lan_peer_base_url(raw_peer_url)?;

            // Phase 1: prepare sanitized transfer descriptor on origin (origin stays playing)
            let (transfer_id, session) =
                playzi_core::connect::prepare_remote_transfer(&base, token).await?;

            // Resolve public media URL locally with this device's own session
            let stream_res = runtime
                .player
                .resolve_stream(&session.public_url, None, session.audio_only)
                .await;
            let stream = match stream_res {
                Ok(s) => s,
                Err(err) => {
                    playzi_core::connect::abort_remote_transfer(
                        &base,
                        token,
                        &transfer_id,
                        "local_resolve_failed",
                    )
                    .await;
                    return Err(format!(
                        "No se pudo preparar la fuente en este equipo (el origen sigue reproduciendo): {err}"
                    ));
                }
            };

            // Load sanitized queue into local session manager
            let entries: Vec<playzi_core::playback_session::QueueEntry> = session
                .queue
                .iter()
                .map(|q| playzi_core::playback_session::QueueEntry {
                    url: q.public_url.clone(),
                    title: q.title.clone(),
                    thumbnail: q.thumb_url.clone(),
                    channel: q.artist.clone(),
                    channel_url: String::new(),
                    duration: if q.duration_secs > 0.0 {
                        Some(q.duration_secs)
                    } else {
                        None
                    },
                    duration_text: String::new(),
                    source: "connect".to_string(),
                    result_type: String::new(),
                })
                .collect();
            let snap = runtime.session.set_queue(
                entries,
                session.queue_index,
                if session.audio_only {
                    "music".to_string()
                } else {
                    "watch".to_string()
                },
                session.audio_only,
            );
            let repeat_mode = match session.repeat.as_str() {
                "one" => playzi_core::playback_session::RepeatMode::One,
                "all" => playzi_core::playback_session::RepeatMode::All,
                _ => playzi_core::playback_session::RepeatMode::None,
            };
            runtime.session.set_repeat(repeat_mode);
            runtime.session.update_progress(
                session.position_secs,
                session.duration_secs,
                session.playback_rate,
            );
            runtime.persist_session_snapshot();

            // Phase 2: confirm handoff so origin pauses once
            playzi_core::connect::confirm_remote_transfer(&base, token, &transfer_id).await?;

            Ok(json!({
                "ok": true,
                "transferId": transfer_id,
                "session": session,
                "queueSnapshot": snap,
                "stream": stream,
            }))
        }

        _ => return Ok(RouteDispatch::Unmatched(body)),
    };
    Ok(RouteDispatch::Matched(res?))
}
