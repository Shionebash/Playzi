use super::*;
use tempfile::TempDir;

#[tokio::test]
async fn desktop_api_router_handles_bootstrap_config_collections_and_playlists() {
    let dir = TempDir::new().unwrap();
    let runtime = AppRuntime::initialize(dir.path().to_path_buf()).unwrap();

    let boot = dispatch_api_request(&runtime, "GET", "/api/bootstrap", None, None)
        .await
        .unwrap();
    assert!(boot.get("config").is_some());
    assert!(boot.get("downloads").is_some());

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
