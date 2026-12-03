use super::*;
use std::time::Duration;
use tempfile::TempDir;

fn test_store(dir: &TempDir, name: &str) -> StateStore {
    let store = StateStore::new(dir.path().join(format!("{name}.json")));
    let _ = store.update(|s| {
        s.music_account_name = format!("{name}@google");
        Ok(())
    });
    store
}

#[test]
fn profile_and_friends_roundtrip() {
    let dir = TempDir::new().unwrap();
    let store = test_store(&dir, "alice");
    let prof = ensure_user_profile(&store).unwrap();
    assert!(prof.user_id.starts_with("PZ-"));
    assert_eq!(prof.google_account_name, "alice@google");
    assert_eq!(prof.display_name, "alice@google");

    let updated = update_user_profile(
        &store,
        ProfileUpdateRequest {
            display_name: "Alice DJ".to_string(),
        },
    )
    .unwrap();
    assert_eq!(updated.display_name, "Alice DJ");

    let friends = upsert_friend(
        &store,
        FriendUpsertRequest {
            user_id: "PZ-1111-2222".to_string(),
            display_name: "Bob".to_string(),
            google_account_name: Some("Bob YT".to_string()),
            note: Some("Amigo".to_string()),
            default_allow_queue: Some(true),
        },
    )
    .unwrap();
    assert_eq!(friends.len(), 1);
    assert_eq!(friends[0].user_id, "PZ-1111-2222");

    let after = remove_friend(&store, "PZ-1111-2222").unwrap();
    assert!(after.is_empty());
}

#[tokio::test]
async fn host_and_guest_sync_queue_and_permissions() {
    let dir = TempDir::new().unwrap();
    let host_store = test_store(&dir, "host");
    let guest_store = test_store(&dir, "guest");
    let host_mgr = PartyManager::new(host_store.clone());
    let guest_mgr = PartyManager::new(guest_store.clone());
    let guest_profile = ensure_user_profile(&guest_store).unwrap();

    let host_snap = host_mgr
        .start_host(StartHostRequest {
            port: Some(0),
            room_code: Some("TEST99".to_string()),
            queue_policy: Some(QueuePolicy::HostOnly),
            ..Default::default()
        })
        .await
        .unwrap();
    assert!(host_snap.active);
    let port = host_snap.bind_port.unwrap();

    let _ = guest_mgr
        .join_session(JoinSessionRequest {
            invite: format!("ws://127.0.0.1:{port}/ws?room=TEST99"),
            room_code: None,
        })
        .await
        .unwrap();

    // Wait briefly for Welcome + StateSync
    tokio::time::sleep(Duration::from_millis(120)).await;
    let g_status = guest_mgr.status().await;
    assert!(g_status.connected);
    assert_eq!(g_status.participants.len(), 2);
    assert!(!g_status.can_self_queue);

    // Guest cannot add when HostOnly
    let err = guest_mgr
        .add_to_queue(
            AddQueueItemInput {
                url: "https://www.youtube.com/watch?v=dQw4w9WgXcQ".to_string(),
                title: "Track 1".to_string(),
                ..Default::default()
            },
            false,
        )
        .await;
    assert!(err.is_err());

    // Host enables Selected policy for this guest
    host_mgr
        .update_policy(PolicyUpdateRequest {
            queue_policy: QueuePolicy::Selected,
            allowed_queue_user_ids: Some(vec![guest_profile.user_id.clone()]),
        })
        .await
        .unwrap();

    tokio::time::sleep(Duration::from_millis(120)).await;
    let g_status = guest_mgr.status().await;
    assert!(g_status.can_self_queue);

    // Guest adds a track -> attributed to guest
    guest_mgr
        .add_to_queue(
            AddQueueItemInput {
                url: "https://www.youtube.com/watch?v=dQw4w9WgXcQ".to_string(),
                title: "Guest Song".to_string(),
                channel: "Artist".to_string(),
                ..Default::default()
            },
            false,
        )
        .await
        .unwrap();

    tokio::time::sleep(Duration::from_millis(150)).await;
    let h_status = host_mgr.status().await;
    assert_eq!(h_status.queue.len(), 1);
    assert_eq!(h_status.queue[0].title, "Guest Song");
    assert_eq!(h_status.queue[0].added_by.user_id, guest_profile.user_id);

    // Host syncs playback position -> guest receives it
    host_mgr
        .sync_playback(PlaybackSyncUpdate {
            current_index: Some(0),
            is_playing: Some(true),
            position_secs: Some(42.5),
            ..Default::default()
        })
        .await
        .unwrap();

    tokio::time::sleep(Duration::from_millis(120)).await;
    let g_status = guest_mgr.status().await;
    assert!(g_status.playback.is_playing);
    assert!((g_status.playback.position_secs - 42.5).abs() < 0.01);
    assert!(!g_status.can_self_seek);
    assert!(!g_status.can_self_play_pause);
    assert!(!g_status.can_self_remove_queue);

    // Guest cannot seek, pause, or remove queue items without permissions
    assert!(
        guest_mgr
            .sync_playback(PlaybackSyncUpdate {
                is_playing: Some(false),
                ..Default::default()
            })
            .await
            .is_err()
    );
    assert!(
        guest_mgr
            .sync_playback(PlaybackSyncUpdate {
                position_secs: Some(90.0),
                ..Default::default()
            })
            .await
            .is_err()
    );
    assert!(guest_mgr.remove_queue_item(0).await.is_err());

    // Host grants seek, play/pause, and remove_queue to guest
    host_mgr
        .update_participant_permissions(ParticipantPermissionsUpdateRequest {
            user_id: guest_profile.user_id.clone(),
            can_seek: Some(true),
            can_play_pause: Some(true),
            can_remove_queue: Some(true),
        })
        .await
        .unwrap();

    tokio::time::sleep(Duration::from_millis(120)).await;
    let g_status = guest_mgr.status().await;
    assert!(g_status.can_self_seek);
    assert!(g_status.can_self_play_pause);
    assert!(g_status.can_self_remove_queue);

    // Permitted guest pauses and seeks -> host receives updated playback state
    guest_mgr
        .sync_playback(PlaybackSyncUpdate {
            is_playing: Some(false),
            position_secs: Some(95.0),
            ..Default::default()
        })
        .await
        .unwrap();

    tokio::time::sleep(Duration::from_millis(120)).await;
    let h_status = host_mgr.status().await;
    assert!(!h_status.playback.is_playing);
    assert!((h_status.playback.position_secs - 95.0).abs() < 0.01);
    assert_eq!(h_status.playback.updated_by, guest_profile.user_id);

    // Permitted guest removes queue item -> queue becomes empty on host
    guest_mgr.remove_queue_item(0).await.unwrap();
    tokio::time::sleep(Duration::from_millis(120)).await;
    let h_status = host_mgr.status().await;
    assert!(h_status.queue.is_empty());

    // Cleanup
    host_mgr.leave_or_stop().await;
    guest_mgr.leave_or_stop().await;
}

#[test]
fn detects_private_lan_ws_urls() {
    assert!(is_private_lan_ws_url("ws://192.168.1.11:8766/ws?room=4ENUAH"));
    assert!(is_private_lan_ws_url("ws://10.0.0.5:8766/ws?room=ABC123"));
    assert!(is_private_lan_ws_url("ws://172.16.4.2:8766/ws?room=ABC123"));
    assert!(!is_private_lan_ws_url("wss://playzi-hub.example.workers.dev/ws?room=4ENUAH"));
    assert!(!is_private_lan_ws_url("wss://cool-name.trycloudflare.com/ws?room=4ENUAH"));
    assert!(!is_private_lan_ws_url("ws://127.0.0.1:8766/ws?room=4ENUAH"));
}
