use super::*;
use tempfile::TempDir;

#[tokio::test]
async fn content_survives_restart_and_undo_preserves_the_catalog() {
    let dir = TempDir::new().unwrap();
    let start = || AppRuntime::initialize(dir.path().to_path_buf()).unwrap();
    let first = start();
    let catalog = json!([
        {"channelUrl":"/channel/UC1","title":"one"},
        {"channelUrl":"/channel/UC2","title":"two"},
        {"channelUrl":"/channel/UC1","title":"three"},
        {"channelUrl":"/channel/UC3","title":"four"}
    ]);
    first.state.update(|s| {
        s.recommendations = catalog.as_array().unwrap().clone();
        s.feed = s.recommendations.clone();
        Ok(())
    }).unwrap();
    let added = dispatch_api_request(&first, "POST", "/api/content",
        Some(json!({"action":"add","kind":"channel_id","value":"UC1","scopes":["home","recommendations"]})), None).await.unwrap();
    drop(first);
    let next = start();
    let boot = next.bootstrap_payload().unwrap();
    assert_eq!(boot["feed"]["items"], catalog);
    assert_eq!(boot["content"]["rules"][0]["id"], added["added"]);
    let body = json!({"scope":"home","items":boot["recommendations"]["items"]});
    let page = dispatch_api_request(&next, "POST", "/api/content/filter", Some(body.clone()), None).await.unwrap();
    assert_eq!(page["hidden_count"], 2);
    assert_eq!(page["items"][1]["title"], "four");
    dispatch_api_request(&next, "POST", "/api/content",
        Some(json!({"action":"delete","id":added["added"]})), None).await.unwrap();
    let restored = dispatch_api_request(&next, "POST", "/api/content/filter", Some(body), None).await.unwrap();
    assert_eq!(restored["items"], catalog);
}

#[tokio::test]
async fn desktop_api_router_handles_bootstrap_config_collections_and_playlists() {
    let dir = TempDir::new().unwrap();
    let runtime = AppRuntime::initialize(dir.path().to_path_buf()).unwrap();

    let boot = dispatch_api_request(&runtime, "GET", "/api/bootstrap", None, None)
        .await
        .unwrap();
    for path in ["/api/player/status", "/api/libmpv/status"] {
        let status = dispatch_api_request(&runtime, "GET", path, None, None).await.unwrap();
        assert!(status["engineCapabilities"]["engine"].is_string());
        assert!(status["engineCapabilities"]["audioDeviceSelection"].is_boolean());
        if path == "/api/player/status" {
            assert!(status["capabilities"]["mpvAvailable"].is_boolean());
        }
    }
    assert!(dispatch_api_request(&runtime, "POST", "/api/libmpv/controls",
        Some(json!({"generation":1,"action":"frame","back":false})), None).await.is_err());
    assert!(boot.get("config").is_some());
    assert!(boot.get("downloads").is_some());
    assert!(boot["companion"]["live2dRuntimeReady"].is_boolean());
    assert!(boot["companion"]["activePack"].is_object());
    assert_eq!(boot["companion"]["settings"]["assistant"]["llm"]["apiKey"], "");
    assert!(boot["companion"]["settings"]["assistant"]["llm"]["hasApiKey"].is_boolean());

    let updated_cfg = dispatch_api_request(
        &runtime,
        "POST",
        "/api/config",
        Some(json!({ "searchLimit": 18, "playbackQuality": "720p" })),
        None,
    )
    .await
    .unwrap();
    assert_eq!(updated_cfg["searchLimit"], 18);
    assert_eq!(updated_cfg["playbackQuality"], "720p");

    let col = dispatch_api_request(
        &runtime,
        "POST",
        "/api/collections",
        Some(json!({ "name": "Synthwave" })),
        None,
    )
    .await
    .unwrap();
    let col_id = col["id"].as_str().unwrap();

    let cols = dispatch_api_request(&runtime, "GET", "/api/collections", None, None)
        .await
        .unwrap();
    assert_eq!(cols["items"].as_array().unwrap().len(), 1);

    dispatch_api_request(
        &runtime,
        "DELETE",
        &format!("/api/collections/{col_id}"),
        None,
        None,
    )
    .await
    .unwrap();

    let pl = dispatch_api_request(
        &runtime,
        "POST",
        "/api/playlists",
        Some(json!({ "name": "Desk Mix" })),
        None,
    )
    .await
    .unwrap();
    let pl_id = pl["id"].as_str().unwrap();

    dispatch_api_request(
        &runtime,
        "POST",
        &format!("/api/playlists/{pl_id}/items"),
        Some(json!({ "url": "https://youtu.be/dQw4w9WgXcQ", "title": "Track 1" })),
        None,
    )
    .await
    .unwrap();

    let pls = dispatch_api_request(&runtime, "GET", "/api/playlists", None, None)
        .await
        .unwrap();
    assert_eq!(pls["items"][0]["items"].as_array().unwrap().len(), 1);

    let batch = dispatch_api_request(
        &runtime, "POST", "/api/playlists",
        Some(json!({"name":"En cadena","items":[{"url":"a"},{"url":"b"},{"url":"a"}]})), None,
    ).await.unwrap();
    assert_eq!(batch["items"].as_array().unwrap().len(), 2);
    assert_eq!(batch["items"][1]["url"], "b");
    assert!(dispatch_api_request(
        &runtime, "POST", "/api/playlists",
        Some(json!({"name":"Inválida","items":[{"url":"a"},{}]})), None,
    ).await.is_err());
    let after = dispatch_api_request(&runtime, "GET", "/api/playlists", None, None).await.unwrap();
    assert_eq!(after["items"].as_array().unwrap().len(), pls["items"].as_array().unwrap().len() + 1);

    let summary = dispatch_api_request(&runtime, "GET", "/api/state/summary", None, None)
        .await
        .unwrap();
    assert!(summary.get("syncStatus").is_some());

    // Download local playlist via /api/downloads/playlist, cancel batch, and clear finished.
    let batch = dispatch_api_request(
        &runtime,
        "POST",
        "/api/downloads/playlist",
        Some(json!({
            "playlistId": pl_id,
            "kind": "audio",
            "collection": "Desk Mix",
            "skipExisting": true
        })),
        None,
    )
    .await
    .unwrap();
    assert_eq!(batch["enqueuedCount"], 1);
    assert_eq!(batch["collection"], "Desk Mix");
    let batch_id = batch["batchId"].as_str().unwrap();

    let cancel_res = dispatch_api_request(
        &runtime,
        "POST",
        &format!("/api/downloads/batch/{batch_id}/cancel"),
        None,
        None,
    )
    .await
    .unwrap();
    assert_eq!(cancel_res["ok"], true);

    let clear_res = dispatch_api_request(&runtime, "POST", "/api/downloads/clear", None, None)
        .await
        .unwrap();
    assert_eq!(clear_res["ok"], true);
}

#[tokio::test]
async fn local_radio_rediscovery_feedback_and_save_playlist_persist_across_restart() {
    let dir = TempDir::new().unwrap();
    let start = || AppRuntime::initialize(dir.path().to_path_buf()).unwrap();
    let first = start();

    let now = chrono::Local::now().naive_local();
    let fmt = |days_ago: i64| {
        (now - chrono::Duration::days(days_ago))
            .format("%Y-%m-%d %H:%M:%S")
            .to_string()
    };

    let fav_items = vec![
        json!({
            "videoId": "vid_recent_01",
            "title": "Recent Hit",
            "channel": "Artist Recent",
            "url": "https://www.youtube.com/watch?v=vid_recent_01",
            "durationSecs": 200.0
        }),
        json!({
            "videoId": "vid_today_001",
            "title": "Today Track",
            "channel": "Artist Today",
            "url": "https://www.youtube.com/watch?v=vid_today_001",
            "durationSecs": 200.0
        }),
        json!({
            "videoId": "vid_skip_0001",
            "title": "Skipped Track",
            "channel": "Artist Skip",
            "url": "https://www.youtube.com/watch?v=vid_skip_0001",
            "durationSecs": 200.0
        }),
        json!({
            "videoId": "vid_neterr_01",
            "title": "NetErr Track",
            "channel": "Artist NetErr",
            "url": "https://www.youtube.com/watch?v=vid_neterr_01",
            "durationSecs": 200.0
        }),
        json!({
            "videoId": "vid_old_00001",
            "title": "Old Gem One",
            "channel": "Artist Old One",
            "url": "https://www.youtube.com/watch?v=vid_old_00001",
            "durationSecs": 210.0
        }),
        json!({
            "videoId": "vid_old_00002",
            "title": "Old Gem Two",
            "channel": "Artist Old Two",
            "url": "https://www.youtube.com/watch?v=vid_old_00002",
            "durationSecs": 195.0
        }),
    ];

    first
        .state
        .update(|s| {
            s.music_library.liked = fav_items.clone();
            Ok(())
        })
        .unwrap();

    let events = vec![
        json!({
            "videoId": "vid_recent_01",
            "title": "Recent Hit",
            "channel": "Artist Recent",
            "url": "https://www.youtube.com/watch?v=vid_recent_01",
            "listenedSecs": 195.0,
            "durationSecs": 200.0,
            "completed": true,
            "endReason": "natural",
            "playedAt": fmt(2)
        }),
        json!({
            "videoId": "vid_today_001",
            "title": "Today Track",
            "channel": "Artist Today",
            "url": "https://www.youtube.com/watch?v=vid_today_001",
            "listenedSecs": 198.0,
            "durationSecs": 200.0,
            "completed": true,
            "endReason": "natural",
            "playedAt": fmt(0)
        }),
        json!({
            "videoId": "vid_skip_0001",
            "title": "Skipped Track",
            "channel": "Artist Skip",
            "url": "https://www.youtube.com/watch?v=vid_skip_0001",
            "listenedSecs": 10.0,
            "durationSecs": 200.0,
            "completed": false,
            "endReason": "skip",
            "playedAt": fmt(1)
        }),
        json!({
            "videoId": "vid_neterr_01",
            "title": "NetErr Track",
            "channel": "Artist NetErr",
            "url": "https://www.youtube.com/watch?v=vid_neterr_01",
            "listenedSecs": 10.0,
            "durationSecs": 200.0,
            "completed": false,
            "endReason": "network_error",
            "playedAt": fmt(1)
        }),
        json!({
            "videoId": "vid_old_00001",
            "title": "Old Gem One",
            "channel": "Artist Old One",
            "url": "https://www.youtube.com/watch?v=vid_old_00001",
            "listenedSecs": 205.0,
            "durationSecs": 210.0,
            "completed": true,
            "endReason": "natural",
            "playedAt": fmt(52)
        }),
        json!({
            "videoId": "vid_old_00002",
            "title": "Old Gem Two",
            "channel": "Artist Old Two",
            "url": "https://www.youtube.com/watch?v=vid_old_00002",
            "listenedSecs": 190.0,
            "durationSecs": 195.0,
            "completed": true,
            "endReason": "natural",
            "playedAt": fmt(60)
        }),
    ];

    for ev in events {
        let res = dispatch_api_request(&first, "POST", "/api/stats/play-event", Some(ev), None)
            .await
            .unwrap();
        assert_eq!(res["ok"], true);
    }

    // Two consecutive queries must be identical and deterministic.
    let radio1 = dispatch_api_request(&first, "GET", "/api/music/local-radio", None, None)
        .await
        .unwrap();
    let radio2 = dispatch_api_request(&first, "GET", "/api/music/local-radio", None, None)
        .await
        .unwrap();
    assert_eq!(radio1, radio2);
    assert_eq!(radio1["learningPaused"], false);

    let items = radio1["items"].as_array().unwrap();
    let find_item = |vid: &str| {
        items
            .iter()
            .find(|it| it["videoId"].as_str() == Some(vid))
            .unwrap_or_else(|| panic!("missing radio item {vid}"))
    };
    let skip_item = find_item("vid_skip_0001");
    let neterr_item = find_item("vid_neterr_01");
    let skip_signals = skip_item["signals"].as_array().unwrap();
    let neterr_signals = neterr_item["signals"].as_array().unwrap();
    assert!(skip_signals.iter().any(|s| s.as_str() == Some("early_skip")));
    assert!(!neterr_signals.iter().any(|s| s.as_str() == Some("early_skip")));
    assert!(neterr_item["score"].as_i64().unwrap() > skip_item["score"].as_i64().unwrap());

    let rediscovery_items = radio1["rediscovery"]["items"].as_array().unwrap();
    assert!(
        rediscovery_items
            .iter()
            .any(|it| it["videoId"].as_str() == Some("vid_old_00001"))
    );
    assert!(
        rediscovery_items
            .iter()
            .any(|it| it["videoId"].as_str() == Some("vid_old_00002"))
    );

    let excluded_key = rediscovery_items
        .iter()
        .find(|it| it["videoId"].as_str() == Some("vid_old_00001"))
        .unwrap()["itemKey"]
        .as_str()
        .unwrap()
        .to_string();

    dispatch_api_request(
        &first,
        "POST",
        "/api/music/local-radio/feedback",
        Some(json!({ "itemKey": excluded_key, "signal": "exclude" })),
        None,
    )
    .await
    .unwrap();

    // Restart and confirm exclusion persists in both radio items and rediscovery.
    drop(first);
    let next = start();

    let after_restart = dispatch_api_request(&next, "GET", "/api/music/local-radio", None, None)
        .await
        .unwrap();
    assert!(
        !after_restart["items"]
            .as_array()
            .unwrap()
            .iter()
            .any(|it| it["itemKey"].as_str() == Some(excluded_key.as_str()))
    );
    assert!(
        !after_restart["rediscovery"]["items"]
            .as_array()
            .unwrap()
            .iter()
            .any(|it| it["itemKey"].as_str() == Some(excluded_key.as_str()))
    );

    let saved = dispatch_api_request(
        &next,
        "POST",
        "/api/music/rediscovery/save-playlist",
        Some(json!({})),
        None,
    )
    .await
    .unwrap();
    assert_eq!(saved["ok"], true);
    let saved_id = saved["playlist"]["id"].as_str().unwrap().to_string();

    let playlists = dispatch_api_request(&next, "GET", "/api/playlists", None, None)
        .await
        .unwrap();
    assert!(
        playlists["items"]
            .as_array()
            .unwrap()
            .iter()
            .any(|pl| pl["id"].as_str() == Some(saved_id.as_str()))
    );

    let paused = dispatch_api_request(
        &next,
        "POST",
        "/api/music/local-radio/learning",
        Some(json!({ "paused": true })),
        None,
    )
    .await
    .unwrap();
    assert_eq!(paused["learningPaused"], true);

    let reset = dispatch_api_request(&next, "POST", "/api/music/local-radio/reset", None, None)
        .await
        .unwrap();
    let reset_items = reset["items"].as_array().unwrap();
    assert!(
        reset_items
            .iter()
            .all(|it| it["feedback"].is_null())
    );
    assert!(
        reset_items
            .iter()
            .any(|it| it["itemKey"].as_str() == Some(excluded_key.as_str())
                && it["isFavorite"].as_bool() == Some(true))
    );

    let playlists_after_reset = dispatch_api_request(&next, "GET", "/api/playlists", None, None)
        .await
        .unwrap();
    assert!(
        playlists_after_reset["items"]
            .as_array()
            .unwrap()
            .iter()
            .any(|pl| pl["id"].as_str() == Some(saved_id.as_str()))
    );
}

#[tokio::test]
async fn connect_v2_pairing_roles_revocation_and_config_persist_across_restart() {
    let dir = TempDir::new().unwrap();
    let rt1 = AppRuntime::initialize(dir.path().to_path_buf()).unwrap();

    // Update discovery config flag (default false -> true)
    let initial_cfg = dispatch_api_request(&rt1, "GET", "/api/config", None, None)
        .await
        .unwrap();
    assert_eq!(initial_cfg["localServerDiscoveryEnabled"], false);

    let updated_cfg = dispatch_api_request(
        &rt1,
        "POST",
        "/api/config",
        Some(json!({
            "localServerEnabled": false,
            "localServerDiscoveryEnabled": true
        })),
        None,
    )
    .await
    .unwrap();
    assert_eq!(updated_cfg["localServerDiscoveryEnabled"], true);

    // Create pairing request directly on local server manager & approve via router
    let (pending, poll_secret) = rt1
        .local_server
        .create_pairing_request(
            Some("dev-tablet-1"),
            "iPad Sala",
            Some(playzi_core::connect::DeviceRole::Viewer),
            "192.168.1.42",
        )
        .unwrap();
    let list_before = dispatch_api_request(&rt1, "GET", "/api/local-server/devices", None, None)
        .await
        .unwrap();
    assert_eq!(list_before["pendingPairings"].as_array().unwrap().len(), 1);
    assert_eq!(list_before["discoveryEnabled"], true);

    let approved = dispatch_api_request(
        &rt1,
        "POST",
        "/api/local-server/pair/respond",
        Some(json!({
            "requestId": pending.request_id,
            "accept": true,
            "role": "contributor"
        })),
        None,
    )
    .await
    .unwrap();
    assert_eq!(approved["ok"], true);
    assert_eq!(approved["device"]["role"], "contributor");

    let (poll_code, poll_json) = rt1
        .local_server
        .poll_pairing_status(&pending.request_id, &poll_secret);
    assert_eq!(poll_code, 200);
    assert_eq!(poll_json["status"], "approved");
    let token = poll_json["deviceToken"].as_str().unwrap().to_string();

    // Update role to controller via router
    let role_res = dispatch_api_request(
        &rt1,
        "POST",
        "/api/local-server/devices/role",
        Some(json!({ "deviceId": "dev-tablet-1", "role": "controller" })),
        None,
    )
    .await
    .unwrap();
    assert_eq!(role_res["device"]["role"], "controller");

    // Reopen runtime and verify SQLite device & config persisted
    let rt2 = AppRuntime::initialize(dir.path().to_path_buf()).unwrap();
    let cfg2 = dispatch_api_request(&rt2, "GET", "/api/config", None, None)
        .await
        .unwrap();
    assert_eq!(cfg2["localServerDiscoveryEnabled"], true);

    let devices2 = dispatch_api_request(&rt2, "GET", "/api/local-server/devices", None, None)
        .await
        .unwrap();
    let arr = devices2["devices"].as_array().unwrap();
    assert_eq!(arr.len(), 1);
    assert_eq!(arr[0]["deviceId"], "dev-tablet-1");
    assert_eq!(arr[0]["role"], "controller");
    assert_eq!(arr[0]["revoked"], false);

    // Revoke via router and verify persistence
    let rev = dispatch_api_request(
        &rt2,
        "POST",
        "/api/local-server/devices/revoke",
        Some(json!({ "deviceId": "dev-tablet-1" })),
        None,
    )
    .await
    .unwrap();
    assert_eq!(rev["revoked"], true);
    assert_eq!(rev["devices"][0]["revoked"], true);

    let db = rt2.state.db().unwrap();
    let hash = playzi_core::connect::sha256_hex(&token);
    assert!(
        db.find_active_paired_device_by_token_hash("default", &hash)
            .unwrap()
            .is_none()
    );
}

#[tokio::test]
async fn companion_v2_packs_settings_and_placement_roundtrip() {
    use playzi_core::companion::{encode_base64, write_zip_entries};

    let dir = TempDir::new().unwrap();
    let rt = AppRuntime::initialize(dir.path().to_path_buf()).unwrap();

    let initial = dispatch_api_request(&rt, "GET", "/api/companion/state", None, None)
        .await
        .unwrap();
    assert_eq!(initial["settings"]["activePackId"], "default");
    assert_eq!(initial["packs"].as_array().unwrap().len(), 1);

    // Malicious ZIP (contains .js script and path traversal) must be rejected.
    let bad_zip = write_zip_entries(&[
        ("evil.js".into(), b"alert(1)".to_vec()),
        ("../escape.png".into(), b"bad".to_vec()),
    ])
    .unwrap();
    let bad_res = dispatch_api_request(
        &rt,
        "POST",
        "/api/companion/packs/import",
        Some(json!({ "zipBase64": encode_base64(&bad_zip) })),
        None,
    )
    .await;
    assert!(bad_res.is_err());

    // Build a valid minimal pack ZIP.
    let mut png = Vec::new();
    png.extend_from_slice(b"\x89PNG\r\n\x1a\n");
    png.extend_from_slice(&13u32.to_be_bytes());
    png.extend_from_slice(b"IHDR");
    png.extend_from_slice(&64u32.to_be_bytes());
    png.extend_from_slice(&64u32.to_be_bytes());
    png.extend_from_slice(&[8, 6, 0, 0, 0, 0, 0, 0, 0]);
    let rig = serde_json::to_vec(&json!({
        "version": 4,
        "canvas": [64, 64],
        "pivots": {
            "body": [0.5, 0.9],
            "head": [0.5, 0.45],
            "pigtail_L": [0.3, 0.2],
            "pigtail_R": [0.7, 0.2],
            "eyes": [0.5, 0.35],
            "mouth": [0.5, 0.42]
        },
        "layers": {
            "head_base": { "file": "layers/head.png", "pivot": [0.5, 0.45], "group": "head" }
        }
    }))
    .unwrap();
    let manifest = serde_json::to_vec(&json!({
        "schemaVersion": 1,
        "id": "starlight-v2",
        "name": "Starlight v2",
        "version": "1.0.0",
        "preview": "layers/head.png"
    }))
    .unwrap();
    let good_zip = write_zip_entries(&[
        ("manifest.json".into(), manifest),
        ("rig.json".into(), rig),
        ("layers/head.png".into(), png),
    ])
    .unwrap();

    let imported = dispatch_api_request(
        &rt,
        "POST",
        "/api/companion/packs/import",
        Some(json!({ "zipBase64": encode_base64(&good_zip), "activate": true })),
        None,
    )
    .await
    .unwrap();
    assert_eq!(imported["ok"], true);
    assert_eq!(imported["pack"]["id"], "starlight-v2");
    assert_eq!(imported["state"]["settings"]["activePackId"], "starlight-v2");

    // Update accessibility/reaction settings and multimonitor placement.
    dispatch_api_request(
        &rt,
        "POST",
        "/api/companion/settings",
        Some(json!({
            "reducedMotion": true,
            "maxFps": 15,
            "dj": {"mode":"dj","noShorts":true,"aliases":{"Willyrex":"TheWillyrex"}},
            "reactionCooldownMs": 2500,
            "hubKeepAliveMinutes": 15
        })),
        None,
    )
    .await
    .unwrap();
    dispatch_api_request(
        &rt,
        "POST",
        "/api/companion/placement",
        Some(json!({
            "monitorId": "DISPLAY-2",
            "x": 2000,
            "y": 100,
            "scale": 1.25
        })),
        None,
    )
    .await
    .unwrap();

    // Restart runtime and confirm persistence.
    let rt2 = AppRuntime::initialize(dir.path().to_path_buf()).unwrap();
    let state2 = dispatch_api_request(&rt2, "GET", "/api/companion/state", None, None)
        .await
        .unwrap();
    assert_eq!(state2["settings"]["activePackId"], "starlight-v2");
    assert_eq!(state2["settings"]["reducedMotion"], true);
    assert_eq!(state2["settings"]["maxFps"], 15);
    assert_eq!(state2["settings"]["reactionCooldownMs"], 2500);
    assert_eq!(state2["settings"]["hubKeepAliveMinutes"], 15);
    assert_eq!(state2["settings"]["dj"]["mode"], "dj");
    assert_eq!(state2["settings"]["dj"]["noShorts"], true);
    assert_eq!(state2["settings"]["dj"]["aliases"]["willyrex"], "TheWillyrex");
    assert_eq!(state2["settings"]["lastMonitorId"], "DISPLAY-2");
    assert_eq!(state2["packs"].as_array().unwrap().len(), 2);

    // Export ZIP and verify valid base64 output.
    let exported = dispatch_api_request(
        &rt2,
        "POST",
        "/api/companion/packs/export",
        Some(json!({ "packId": "starlight-v2" })),
        None,
    )
    .await
    .unwrap();
    assert_eq!(exported["ok"], true);
    assert_eq!(exported["fileName"], "starlight-v2.playzi-companion.zip");
    assert!(exported["sizeBytes"].as_u64().unwrap() > 100);

    // Delete active custom pack -> resets to default.
    let deleted = dispatch_api_request(
        &rt2,
        "DELETE",
        "/api/companion/packs/starlight-v2",
        None,
        None,
    )
    .await
    .unwrap();
    assert_eq!(deleted["ok"], true);
    assert_eq!(deleted["state"]["settings"]["activePackId"], "default");
    assert_eq!(deleted["state"]["packs"].as_array().unwrap().len(), 1);
}

#[tokio::test]
async fn companion_assistant_settings_redacts_preserves_and_clears_api_keys() {
    let dir = TempDir::new().unwrap();
    let rt = AppRuntime::initialize(dir.path().to_path_buf()).unwrap();

    // Save LLM & TTS config with secret API keys.
    let saved = dispatch_api_request(
        &rt,
        "POST",
        "/api/companion/settings",
        Some(json!({
            "assistant": {
                "llm": {
                    "enabled": true,
                    "provider": "openai",
                    "baseUrl": "https://api.openai.com/v1",
                    "apiKey": "sk-llm-secret",
                    "model": "gpt-4o-mini"
                },
                "tts": {
                    "mode": "openai_compatible",
                    "baseUrl": "http://localhost:8880/v1",
                    "apiKey": "sk-tts-secret",
                    "model": "kokoro",
                    "voice": "ef_dora",
                    "speed": 1.1
                }
            }
        })),
        None,
    )
    .await
    .unwrap();

    assert_eq!(saved["settings"]["assistant"]["llm"]["enabled"], true);
    assert_eq!(saved["settings"]["assistant"]["llm"]["hasApiKey"], true);
    assert_eq!(saved["settings"]["assistant"]["llm"]["apiKey"], "");
    assert_eq!(saved["settings"]["assistant"]["tts"]["mode"], "openai_compatible");
    assert_eq!(saved["settings"]["assistant"]["tts"]["hasApiKey"], true);
    assert_eq!(saved["settings"]["assistant"]["tts"]["apiKey"], "");

    // Partial update with empty apiKey must preserve existing keys.
    let updated = dispatch_api_request(
        &rt,
        "POST",
        "/api/companion/settings",
        Some(json!({
            "assistant": {
                "llm": { "apiKey": "", "model": "gpt-4.1-mini" },
                "tts": { "apiKey": "", "voice": "em_alex" }
            }
        })),
        None,
    )
    .await
    .unwrap();
    assert_eq!(updated["settings"]["assistant"]["llm"]["hasApiKey"], true);
    assert_eq!(updated["settings"]["assistant"]["llm"]["model"], "gpt-4.1-mini");
    assert_eq!(updated["settings"]["assistant"]["tts"]["hasApiKey"], true);
    assert_eq!(updated["settings"]["assistant"]["tts"]["voice"], "em_alex");

    // Verify GET /api/companion/state also redacts keys.
    let fetched = dispatch_api_request(&rt, "GET", "/api/companion/state", None, None)
        .await
        .unwrap();
    assert_eq!(fetched["settings"]["assistant"]["llm"]["apiKey"], "");
    assert_eq!(fetched["settings"]["assistant"]["llm"]["hasApiKey"], true);

    // Clear LLM key explicitly.
    let cleared = dispatch_api_request(
        &rt,
        "POST",
        "/api/companion/settings",
        Some(json!({
            "assistant": {
                "llm": { "clearApiKey": true }
            }
        })),
        None,
    )
    .await
    .unwrap();
    assert_eq!(cleared["settings"]["assistant"]["llm"]["hasApiKey"], false);
    assert_eq!(cleared["settings"]["assistant"]["tts"]["hasApiKey"], true);
}

#[tokio::test]
async fn post_and_get_history_dedup_roundtrip() {
    let dir = TempDir::new().unwrap();
    let rt = AppRuntime::initialize(dir.path().to_path_buf()).unwrap();

    // Empty body must be rejected.
    let err = dispatch_api_request(&rt, "POST", "/api/history", Some(json!({})), None).await;
    assert!(err.is_err());

    let post_a = dispatch_api_request(
        &rt,
        "POST",
        "/api/history",
        Some(json!({
            "action": "play",
            "url": "https://www.youtube.com/watch?v=11111111111",
            "title": "Alpha Song",
            "channel": "Alpha Channel",
            "durationText": "3:15",
            "kind": "audio",
            "source": "music",
            "player": "web-audio"
        })),
        None,
    )
    .await
    .unwrap();
    assert_eq!(post_a["ok"], true);

    dispatch_api_request(
        &rt,
        "POST",
        "/api/history",
        Some(json!({
            "action": "play",
            "url": "https://www.youtube.com/watch?v=22222222222",
            "title": "Beta Video",
            "kind": "video",
            "source": "youtube"
        })),
        None,
    )
    .await
    .unwrap();

    // Re-post A via youtu.be variant with bare URL title; metadata should survive and A moves to index 0.
    let post_a2 = dispatch_api_request(
        &rt,
        "POST",
        "/api/history",
        Some(json!({
            "action": "play",
            "url": "https://youtu.be/11111111111?t=12",
            "title": "https://youtu.be/11111111111?t=12"
        })),
        None,
    )
    .await
    .unwrap();
    assert_eq!(post_a2["ok"], true);
    assert_eq!(post_a2["item"]["title"], "Alpha Song");
    assert_eq!(post_a2["item"]["channel"], "Alpha Channel");

    let listed = dispatch_api_request(&rt, "GET", "/api/history", None, None)
        .await
        .unwrap();
    let items = listed["items"].as_array().unwrap();
    assert_eq!(items.len(), 2);
    assert_eq!(items[0]["title"], "Alpha Song");
    assert_eq!(
        items[0]["thumbnail"],
        "https://i.ytimg.com/vi/11111111111/hqdefault.jpg"
    );
    assert_eq!(items[1]["title"], "Beta Video");
}
