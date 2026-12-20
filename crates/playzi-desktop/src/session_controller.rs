use std::sync::atomic::{AtomicU64, Ordering};
use std::time::{SystemTime, UNIX_EPOCH};

use playzi_core::discord::DiscordMediaState;
use playzi_core::history::add_history_event;
use playzi_core::local_server::{RemoteCommand, RemoteQueueItem};
use playzi_core::playback_session::{AdvanceOutcome, PlaybackSessionSnapshot, QueueEntry};
use playzi_core::player::PlayerControlCommand;
use playzi_core::youtube::extract_video_id;
use serde_json::json;
use tauri::{AppHandle, Manager};

use crate::libmpv_host::{LibmpvControlCommand, LibmpvHost, LibmpvLoadRequest, LibmpvStatePayload};
use crate::runtime::AppRuntime;

static LAST_BG_DISCORD_SYNC_MS: AtomicU64 = AtomicU64::new(0);
static LAST_BG_EOF_REV: AtomicU64 = AtomicU64::new(u64::MAX);

fn now_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

/// Returns true when the main WebView2 window exists and is currently visible
/// A hidden player still owns its queue until hibernation.
pub fn is_main_webview_alive(app: &AppHandle) -> bool {
    app.get_webview_window("main")
        .is_some_and(|w| crate::tray::tray_webview_running() || w.is_visible().unwrap_or(false))
}

fn session_to_remote_queue(snap: &PlaybackSessionSnapshot) -> Vec<RemoteQueueItem> {
    snap.queue
        .iter()
        .enumerate()
        .take(50)
        .map(|(idx, item)| RemoteQueueItem {
            index: idx,
            title: item.title.clone(),
            artist: item.channel.clone(),
            video_id: extract_video_id(&item.url).unwrap_or_default(),
            thumb_url: item.thumbnail.clone(),
            duration: item.duration.unwrap_or(0.0),
        })
        .collect()
}

fn sync_now_playing_from_session(
    runtime: &AppRuntime,
    snap: &PlaybackSessionSnapshot,
    position_secs: f64,
    duration_secs: f64,
    paused: bool,
    volume_pct: f64,
    muted: bool,
) {
    let Some(cur) = snap.current.as_ref() else {
        return;
    };
    let mut np = runtime.local_server.current_now_playing();
    np.active = true;
    np.title = cur.title.clone();
    np.artist = cur.channel.clone();
    np.video_id = extract_video_id(&cur.url).unwrap_or_default();
    np.thumb_url = cur.thumbnail.clone();
    np.progress = position_secs.max(0.0);
    np.duration = if duration_secs > 0.0 {
        duration_secs
    } else {
        cur.duration.unwrap_or(0.0)
    };
    np.paused = paused;
    np.volume = (volume_pct / 100.0).clamp(0.0, 1.0);
    np.muted = muted;
    np.queue_index = snap.index;
    np.queue = session_to_remote_queue(snap);
    np.queue_revision = snap.revision;
    np.playback_rate = snap.playback_rate;
    np.audio_only = snap.audio_only;
    np.shuffle = snap.shuffle;
    np.repeat = snap.repeat.as_str().to_string();
    runtime.local_server.update_now_playing(np);
}

fn sync_discord_from_session(
    runtime: &AppRuntime,
    snap: &PlaybackSessionSnapshot,
    position_secs: f64,
    duration_secs: f64,
    paused: bool,
    force: bool,
) {
    let now = now_ms();
    if !force {
        let prev = LAST_BG_DISCORD_SYNC_MS.load(Ordering::Relaxed);
        if now.saturating_sub(prev) < 4000 {
            return;
        }
    }
    LAST_BG_DISCORD_SYNC_MS.store(now, Ordering::Relaxed);

    let Some(cur) = snap.current.clone() else {
        return;
    };
    let discord = runtime.discord.clone();
    let is_audio = snap.audio_only || snap.source_context == "music";
    let dur = if duration_secs > 0.0 {
        duration_secs
    } else {
        cur.duration.unwrap_or(0.0)
    };
    tauri::async_runtime::spawn(async move {
        discord
            .update_media(Some(DiscordMediaState {
                active: true,
                title: cur.title,
                channel: cur.channel,
                thumbnail: cur.thumbnail,
                url: cur.url,
                playlist_url: String::new(),
                is_playing: !paused,
                is_audio,
                position_secs: position_secs.max(0.0),
                duration_secs: dur.max(0.0),
            }))
            .await;
    });
}

fn spawn_prefetch_upcoming(runtime: &AppRuntime, audio_only: bool) {
    let cfg = runtime.config.snapshot();
    let count = (cfg.queue_prefetch_count as usize).clamp(0, 2);
    if count == 0 {
        return;
    }
    let urls = runtime.session.upcoming_urls(count);
    if urls.is_empty() {
        return;
    }
    let player = runtime.player.clone();
    let quality = cfg.playback_quality.clone();
    tauri::async_runtime::spawn(async move {
        for url in urls {
            let q = if audio_only {
                None
            } else {
                Some(quality.as_str())
            };
            let _ = player
                .resolve_stream_with_prefetch(&url, q, audio_only, false, None, true)
                .await;
        }
    });
}

/// Loads a queue entry directly through `LibmpvHost` (native libmpv / p7-audio),
/// records history, updates LAN/OBS + Discord presence, and prefetches upcoming tracks.
pub async fn play_entry(app: AppHandle, entry: QueueEntry, audio_only: bool) {
    let runtime = app.state::<AppRuntime>().inner().clone();
    let host = app.state::<LibmpvHost>().inner().clone();

    let cur_np = runtime.local_server.current_now_playing();
    let req = LibmpvLoadRequest {
        url: entry.url.clone(),
        quality: Some("best".to_string()),
        audio_lang: None,
        audio_only,
        force_refresh: false,
        resume_time: None,
        resume_paused: false,
        resume_rate: None,
        volume: Some((cur_np.volume * 100.0).clamp(0.0, 100.0)),
        muted: Some(cur_np.muted),
    };

    if let Err(err) = host.load(&app, &runtime, req).await {
        eprintln!("[playzi-session] autonomous load failed for {}: {err}", entry.url);
        return;
    }

    let _ = add_history_event(
        &runtime.state,
        json!({
            "action": "play",
            "url": entry.url,
            "target": entry.url,
            "title": entry.title,
            "thumbnail": entry.thumbnail,
            "channel": entry.channel,
            "durationText": entry.duration_text,
            "player": if audio_only { "native-audio" } else { "libmpv" },
            "kind": if audio_only { "audio" } else { "video" },
        }),
    );

    let snap = runtime.session.snapshot();
    sync_now_playing_from_session(
        &runtime,
        &snap,
        0.0,
        entry.duration.unwrap_or(0.0),
        false,
        100.0,
        false,
    );
    sync_discord_from_session(
        &runtime,
        &snap,
        0.0,
        entry.duration.unwrap_or(0.0),
        false,
        true,
    );
    spawn_prefetch_upcoming(&runtime, audio_only);
}

/// Advances the Rust playback queue to the next item (including autoplay radio
/// when at the end of the queue) and starts playback autonomously.
pub fn spawn_advance_next(app: AppHandle, manual: bool) {
    tauri::async_runtime::spawn(async move {
        let runtime = app.state::<AppRuntime>().inner().clone();
        match runtime.session.advance_next(manual) {
            AdvanceOutcome::Play { entry, snapshot } => {
                let audio_only = snapshot.audio_only || snapshot.source_context == "music";
                play_entry(app, entry, audio_only).await;
            }
            AdvanceOutcome::NeedsAutoplayRadio { seed_url } => {
                let Ok(items) = runtime.youtube.fetch_radio_items(&seed_url, 25).await else {
                    return;
                };
                let entries: Vec<QueueEntry> = items
                    .into_iter()
                    .map(|it| QueueEntry {
                        url: it.url,
                        title: it.title,
                        thumbnail: it.thumbnail.unwrap_or_default(),
                        channel: it.channel,
                        channel_url: it.channel_url.unwrap_or_default(),
                        duration: it.duration.map(|d| d as f64),
                        duration_text: it.duration_text,
                        source: "radio".to_string(),
                        result_type: it.result_type.unwrap_or_default(),
                    })
                    .collect();
                if let Some((entry, snapshot)) =
                    runtime.session.append_autoplay_items_and_advance(entries)
                {
                    let audio_only = snapshot.audio_only || snapshot.source_context == "music";
                    play_entry(app, entry, audio_only).await;
                }
            }
            AdvanceOutcome::EndOfQueue => {}
        }
    });
}

/// Moves the Rust playback queue to the previous item and starts playback autonomously.
pub fn spawn_advance_prev(app: AppHandle) {
    tauri::async_runtime::spawn(async move {
        let runtime = app.state::<AppRuntime>().inner().clone();
        if let Some((entry, snapshot)) = runtime.session.advance_prev() {
            let audio_only = snapshot.audio_only || snapshot.source_context == "music";
            play_entry(app, entry, audio_only).await;
        }
    });
}

/// Selects a specific queue index and starts playback autonomously.
pub fn spawn_play_index(app: AppHandle, index: usize) {
    tauri::async_runtime::spawn(async move {
        let runtime = app.state::<AppRuntime>().inner().clone();
        if let Some(snapshot) = runtime.session.select_index(index)
            && let Some(entry) = snapshot.current
        {
            let audio_only = snapshot.audio_only || snapshot.source_context == "music";
            play_entry(app, entry, audio_only).await;
        }
    });
}

/// Side effects for `libmpv-state` ticks when the main WebView2 window is hidden,
/// suspended, or destroyed in the system tray: keeps LAN/OBS & Discord updated and
/// advances the queue automatically on EOF.
pub fn handle_libmpv_state_side_effects(app: &AppHandle, payload: &LibmpvStatePayload) {
    if is_main_webview_alive(app) {
        return;
    }
    handle_background_state(app, payload);
}

pub(crate) fn handle_background_state(app: &AppHandle, payload: &LibmpvStatePayload) {
    let Some(runtime) = app.try_state::<AppRuntime>() else {
        return;
    };
    let snap = runtime.session.snapshot();
    if snap.current.is_none() {
        return;
    }

    runtime
        .session
        .update_progress(payload.position_secs, payload.duration_secs, payload.speed);
    if payload.paused {
        runtime.persist_session_snapshot();
    }

    sync_now_playing_from_session(
        runtime.inner(),
        &snap,
        payload.position_secs,
        payload.duration_secs,
        payload.paused,
        payload.volume,
        payload.muted,
    );
    sync_discord_from_session(
        runtime.inner(),
        &snap,
        payload.position_secs,
        payload.duration_secs,
        payload.paused,
        false,
    );

    if payload.eof {
        let prev_rev = LAST_BG_EOF_REV.swap(snap.revision, Ordering::SeqCst);
        if prev_rev != snap.revision {
            spawn_advance_next(app.clone(), false);
        }
    }
}

/// Handles tray / global shortcut media actions directly in Rust when the main
/// WebView2 window is not visible (suspended or destroyed in tray).
pub fn handle_media_action_in_background(app: &AppHandle, action: &str) -> bool {
    if is_main_webview_alive(app) {
        return false;
    }
    let runtime = app.state::<AppRuntime>();
    let cfg = runtime.config.snapshot();
    let host = app.state::<LibmpvHost>();
    let mpv_active = host.status(&cfg.data_dir).active;

    match action {
        "toggle" => {
            if mpv_active {
                let _ = host.control(LibmpvControlCommand::TogglePause);
                return true;
            }
            if runtime.player.playback_state().active {
                let _ = runtime.player.control(PlayerControlCommand::TogglePause);
                return true;
            }
            false
        }
        "next" => {
            if mpv_active || runtime.session.snapshot().current.is_some() {
                spawn_advance_next(app.clone(), true);
                return true;
            }
            false
        }
        "prev" => {
            if mpv_active || runtime.session.snapshot().current.is_some() {
                spawn_advance_prev(app.clone());
                return true;
            }
            false
        }
        _ => false,
    }
}

/// Handles LAN Remote commands directly in Rust when the main WebView2 window is
/// hidden, suspended, or destroyed in tray.
pub fn handle_remote_command_in_background(app: &AppHandle, cmd: &RemoteCommand) -> bool {
    if is_main_webview_alive(app) {
        return false;
    }
    let runtime = app.state::<AppRuntime>();
    let cfg = runtime.config.snapshot();
    let host = app.state::<LibmpvHost>();
    let mpv_active = host.status(&cfg.data_dir).active;

    match cmd.action.as_str() {
        "toggle" => {
            if mpv_active {
                let _ = host.control(LibmpvControlCommand::TogglePause);
                return true;
            }
            if runtime.player.playback_state().active {
                let _ = runtime.player.control(PlayerControlCommand::TogglePause);
                return true;
            }
            false
        }
        "play" => {
            if mpv_active {
                let _ = host.control(LibmpvControlCommand::Pause { paused: false });
                return true;
            }
            if runtime.player.playback_state().active {
                let _ = runtime
                    .player
                    .control(PlayerControlCommand::Pause { paused: false });
                return true;
            }
            false
        }
        "pause" => {
            if mpv_active {
                let _ = host.control(LibmpvControlCommand::Pause { paused: true });
                return true;
            }
            if runtime.player.playback_state().active {
                let _ = runtime
                    .player
                    .control(PlayerControlCommand::Pause { paused: true });
                return true;
            }
            false
        }
        "next" => {
            spawn_advance_next(app.clone(), true);
            true
        }
        "prev" => {
            spawn_advance_prev(app.clone());
            true
        }
        "playIndex" => {
            if let Some(idx) = cmd.index {
                spawn_play_index(app.clone(), idx);
                return true;
            }
            false
        }
        "seek" => {
            if let Some(secs) = cmd.value.filter(|v| v.is_finite()) {
                let clamped = secs.max(0.0);
                if mpv_active {
                    let _ = host.control(LibmpvControlCommand::Seek { seconds: clamped });
                    return true;
                }
                if runtime.player.playback_state().active {
                    let _ = runtime.player.control(PlayerControlCommand::Seek {
                        seconds: clamped,
                        relative: false,
                    });
                    return true;
                }
            }
            false
        }
        "volume" => {
            if let Some(vol) = cmd.value.filter(|v| v.is_finite()) {
                let pct = (vol.clamp(0.0, 1.0) * 100.0).round();
                if mpv_active {
                    let _ = host.control(LibmpvControlCommand::SetVolume { volume: pct });
                    return true;
                }
                if runtime.player.playback_state().active {
                    let _ = runtime
                        .player
                        .control(PlayerControlCommand::SetVolume { volume: pct });
                    return true;
                }
            }
            false
        }
        "mute" => {
            if mpv_active {
                let cur_muted = runtime.local_server.current_now_playing().muted;
                let _ = host.control(LibmpvControlCommand::SetMute { muted: !cur_muted });
                return true;
            }
            if runtime.player.playback_state().active {
                let cur_muted = runtime.local_server.current_now_playing().muted;
                let _ = runtime
                    .player
                    .control(PlayerControlCommand::SetMute { muted: !cur_muted });
                return true;
            }
            false
        }
        _ => false,
    }
}
