use super::*;
use std::fs;
use tempfile::TempDir;

#[test]
fn format_selector_handles_quality_vlc_and_audio() {
    assert_eq!(
        format_selector("1080p", false, false),
        "bestvideo[height<=1080]+bestaudio/best[height<=1080]/best"
    );
    assert_eq!(
        format_selector("best", false, false),
        "bestvideo+bestaudio/best"
    );
    assert_eq!(
        format_selector("720p", false, true),
        "bestaudio[acodec!=none]/bestaudio/best"
    );
    assert!(format_selector("720p", true, false).contains("vcodec^=avc1"));
    assert!(format_selector("720p", true, false).contains("height<=720"));
}

#[test]
fn build_mpv_args_includes_hwdec_ipc_wid_and_ytdlp_hook() {
    let args = build_player_args(
        PlayerBackend::Mpv,
        "https://www.youtube.com/watch?v=dQw4w9WgXcQ",
        "1080p",
        false,
        Some(123456),
        Some(r"\\.\pipe\playzi-mpv-test"),
        r"E:\playzi\.venv\Scripts\yt-dlp.exe",
        Some(Path::new(r"E:\playzi\data\private\cookies.txt")),
    );
    assert!(args.contains(&"--hwdec=auto-safe".to_string()));
    assert!(args.contains(&"--wid=123456".to_string()));
    assert!(args.contains(&r"--input-ipc-server=\\.\pipe\playzi-mpv-test".to_string()));
    assert!(args
        .iter()
        .any(|a| a.starts_with("--script-opts=ytdl_hook-ytdl_path=")));
    assert!(args.iter().any(|a| a.starts_with("--ytdl-format=")));
    assert!(args
        .iter()
        .any(|a| a.starts_with("--ytdl-raw-options-append=cookies=")));
    assert!(args
        .iter()
        .any(|a| a == "--ytdl-raw-options-append=extractor-args=youtube:player_client=web_safari,default"));
}

#[test]
fn build_vlc_args_includes_caching_audio_only_slave_and_title() {
    let args = build_vlc_args(
        "https://rr1.googlevideo.com/videoplayback",
        true,
        Some("https://rr1.googlevideo.com/audioplayback"),
        Some("Demo Track"),
    );
    assert!(args.contains(&"--network-caching=2500".to_string()));
    assert!(args.contains(&"--no-video".to_string()));
    assert!(args.contains(&"--input-slave=https://rr1.googlevideo.com/audioplayback".to_string()));
    assert!(args.contains(&"--meta-title=Demo Track".to_string()));
    assert_eq!(
        args.last().map(String::as_str),
        Some("https://rr1.googlevideo.com/videoplayback")
    );
}

#[test]
fn resolve_player_binary_honors_custom_file_dir_quotes_and_missing_explicit_path() {
    let tmp = TempDir::new().unwrap();
    let custom_dir = tmp.path().join("custom-mpv");
    std::fs::create_dir_all(&custom_dir).unwrap();
    let exe_name = if cfg!(windows) { "mpv.exe" } else { "mpv" };
    let custom_exe = custom_dir.join(exe_name);
    std::fs::write(&custom_exe, b"fake").unwrap();

    // Exact file path (even wrapped in quotes)
    let quoted = format!("\"{}\"", custom_exe.display());
    assert_eq!(
        resolve_player_binary(PlayerBackend::Mpv, &quoted, tmp.path()),
        custom_exe.to_string_lossy()
    );

    // Directory path containing mpv executable
    assert_eq!(
        resolve_player_binary(
            PlayerBackend::Mpv,
            &custom_dir.to_string_lossy(),
            tmp.path()
        ),
        custom_exe.to_string_lossy()
    );

    // Explicit non-existent path must NOT silently fall back to another system binary
    let missing = tmp.path().join("does-not-exist").join(exe_name);
    let resolved_missing = resolve_player_binary(
        PlayerBackend::Mpv,
        &missing.to_string_lossy(),
        tmp.path(),
    );
    assert_eq!(resolved_missing, missing.to_string_lossy());
    assert!(!binary_exists(&resolved_missing));
}

#[test]
fn rewrite_m3u8_playlist_rewrites_segments_and_uri_attributes() {
    let sample = "#EXTM3U\n#EXT-X-VERSION:3\n#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID=\"a1\",URI=\"https://cdn.example.com/audio.m3u8\"\n#EXTINF:5.0,\nseg001.ts\nhttps://cdn.example.com/seg002.ts\n";
    let rewritten = rewrite_m3u8_playlist(
        sample,
        "https://manifest.googlevideo.com/api/manifest/hls_playlist/index.m3u8",
        "http://playzi-stream.localhost/",
    );
    assert!(rewritten.contains("URI=\"http://playzi-stream.localhost/?url=https%3A%2F%2Fcdn.example.com%2Faudio.m3u8\""));
    assert!(rewritten.contains("http://playzi-stream.localhost/?url=https%3A%2F%2Fmanifest.googlevideo.com%2Fapi%2Fmanifest%2Fhls_playlist%2Fseg001.ts"));
    assert!(rewritten.contains("http://playzi-stream.localhost/?url=https%3A%2F%2Fcdn.example.com%2Fseg002.ts"));
}

#[test]
fn build_hls_master_playlist_combines_video_and_audio() {
    let master = build_hls_master_playlist(
        "https://manifest.googlevideo.com/api/manifest/hls_playlist/video.m3u8",
        "https://manifest.googlevideo.com/api/manifest/hls_playlist/audio.m3u8",
        "http://playzi-stream.localhost/",
    );
    assert!(master.starts_with("#EXTM3U\n"));
    assert!(master.contains("TYPE=AUDIO,GROUP-ID=\"aud\""));
    assert!(master.contains("URI=\"http://playzi-stream.localhost/?url=https%3A%2F%2Fmanifest.googlevideo.com%2Fapi%2Fmanifest%2Fhls_playlist%2Faudio.m3u8\""));
    assert!(master.contains("http://playzi-stream.localhost/?url=https%3A%2F%2Fmanifest.googlevideo.com%2Fapi%2Fmanifest%2Fhls_playlist%2Fvideo.m3u8"));
}

#[test]
fn build_hls_master_playlist_with_meta_includes_vp9_codecs_and_resolution() {
    let master = build_hls_master_playlist_with_meta(
        "https://manifest.googlevideo.com/v4k.m3u8",
        "https://manifest.googlevideo.com/a.m3u8",
        "http://playzi-stream.localhost/",
        &HlsMasterMeta {
            vcodec: Some("vp09.00.51.08".into()),
            acodec: Some("none".into()),
            width: Some(3840),
            height: Some(2160),
            bandwidth: Some(28_034_000),
        },
    );
    assert!(master.contains("#EXT-X-VERSION:6"));
    assert!(master.contains(
        "#EXT-X-STREAM-INF:BANDWIDTH=28034000,RESOLUTION=3840x2160,CODECS=\"vp09.00.51.08,mp4a.40.2\",AUDIO=\"aud\""
    ));
}

#[test]
fn validate_play_target_enforces_media_root_boundary() {
    let tmp = TempDir::new().unwrap();
    let media = tmp.path().join("media");
    let outside = tmp.path().join("outside");
    fs::create_dir_all(&media).unwrap();
    fs::create_dir_all(&outside).unwrap();

    let good_file = media.join("clip.mp4");
    let bad_file = outside.join("secret.mp4");
    fs::write(&good_file, b"ok").unwrap();
    fs::write(&bad_file, b"no").unwrap();

    assert!(validate_play_target(&good_file.to_string_lossy(), &media).is_ok());
    assert!(validate_play_target(&bad_file.to_string_lossy(), &media).is_err());
    assert!(validate_play_target("https://www.youtube.com/watch?v=abc12345678", &media).is_ok());

    let extra_videos = tmp.path().join("videos");
    let extra_audio = tmp.path().join("audio");
    fs::create_dir_all(&extra_videos).unwrap();
    fs::create_dir_all(&extra_audio).unwrap();
    let vid_file = extra_videos.join("movie.mp4");
    let aud_file = extra_audio.join("song.opus");
    fs::write(&vid_file, b"v").unwrap();
    fs::write(&aud_file, b"a").unwrap();

    let roots = vec![media.clone(), extra_videos.clone(), extra_audio.clone()];
    assert!(validate_play_target_in_roots(&vid_file.to_string_lossy(), &roots).is_ok());
    assert!(validate_play_target_in_roots(&aud_file.to_string_lossy(), &roots).is_ok());
    assert!(validate_play_target_in_roots(&bad_file.to_string_lossy(), &roots).is_err());
    let traversal = extra_videos.join("..").join("outside").join("secret.mp4");
    assert!(validate_play_target_in_roots(&traversal.to_string_lossy(), &roots).is_err());
}

#[test]
fn parse_ytdlp_info_selects_formats_tracks_and_expiry() {
    let raw = json!({
        "id": "dQw4w9WgXcQ",
        "title": "Sample Video",
        "channel": "Sample Channel",
        "duration": 212.0,
        "webpage_url": "https://www.youtube.com/watch?v=dQw4w9WgXcQ",
        "formats": [
            {
                "format_id": "248",
                "url": "https://rr1.googlevideo.com/videoplayback?expire=1999999999",
                "ext": "webm",
                "vcodec": "vp9",
                "acodec": "none",
                "width": 1920,
                "height": 1080,
                "tbr": 2500.0
            },
            {
                "format_id": "313",
                "url": "https://rr1.googlevideo.com/videoplayback?expire=1999999999",
                "ext": "webm",
                "vcodec": "vp9",
                "acodec": "none",
                "width": 3840,
                "height": 2160,
                "tbr": 12000.0
            },
            {
                "format_id": "251-en",
                "url": "https://rr1.googlevideo.com/videoplayback?expire=1999999500",
                "ext": "webm",
                "vcodec": "none",
                "acodec": "opus",
                "abr": 160.0,
                "language": "en",
                "format_note": "English"
            },
            {
                "format_id": "251-es",
                "url": "https://rr1.googlevideo.com/videoplayback?expire=1999999600",
                "ext": "webm",
                "vcodec": "none",
                "acodec": "opus",
                "abr": 128.0,
                "language": "es",
                "format_note": "Spanish"
            }
        ]
    });

    let info = parse_ytdlp_info_json(&raw, "https://www.youtube.com/watch?v=dQw4w9WgXcQ", "1080p", false);
    assert_eq!(info.video.as_ref().unwrap().format_id, "248");
    assert_eq!(info.audio.as_ref().unwrap().format_id, "251-en");
    assert_eq!(info.audio_tracks.len(), 2);
    assert_eq!(info.available_qualities, vec!["2160p", "1080p"]);
    assert_eq!(info.expires_at, Some(1999999500));
    assert_eq!(info.item["title"], "Sample Video");
}

#[test]
fn parse_ytdlp_info_detects_and_selects_hls_above_1080p() {
    let raw = json!({
        "id": "hiRes123456",
        "title": "4K Sample",
        "channel": "Demo",
        "duration": 180.0,
        "webpage_url": "https://www.youtube.com/watch?v=hiRes123456",
        "formats": [
            {
                "format_id": "234",
                "url": "https://manifest.googlevideo.com/api/manifest/hls_playlist/audio.m3u8",
                "ext": "mp4",
                "vcodec": "none",
                "acodec": "mp4a.40.2",
                "abr": 128.0
            },
            {
                "format_id": "96",
                "url": "https://manifest.googlevideo.com/api/manifest/hls_playlist/mux1080.m3u8",
                "ext": "mp4",
                "vcodec": "avc1.640028",
                "acodec": "mp4a.40.2",
                "width": 1920,
                "height": 1080,
                "tbr": 3500.0
            },
            {
                "format_id": "270",
                "url": "https://manifest.googlevideo.com/api/manifest/hls_playlist/avc1080.m3u8",
                "ext": "mp4",
                "vcodec": "avc1.640028",
                "acodec": "none",
                "width": 1920,
                "height": 1080,
                "tbr": 4200.0
            },
            {
                "format_id": "620",
                "url": "https://manifest.googlevideo.com/api/manifest/hls_playlist/vp9_1440.m3u8",
                "ext": "mp4",
                "vcodec": "vp09.00.50.08",
                "acodec": "none",
                "width": 2560,
                "height": 1440,
                "tbr": 9000.0
            },
            {
                "format_id": "625",
                "url": "https://manifest.googlevideo.com/api/manifest/hls_playlist/vp9_2160.m3u8",
                "ext": "mp4",
                "vcodec": "vp09.00.51.08",
                "acodec": "none",
                "width": 3840,
                "height": 2160,
                "tbr": 18000.0
            },
            {
                "format_id": "642",
                "url": "https://manifest.googlevideo.com/api/manifest/hls_playlist/vp9_2160_hdr.m3u8",
                "ext": "mp4",
                "vcodec": "vp09.02.51.10.01.09.16.09.00",
                "acodec": "none",
                "width": 3840,
                "height": 2160,
                "tbr": 32000.0
            }
        ]
    });

    let best = parse_ytdlp_info_json(&raw, "https://www.youtube.com/watch?v=hiRes123456", "best", false);
    assert_eq!(best.available_qualities, vec!["2160p", "1440p", "1080p"]);
    // Prefers 8-bit SDR VP9 (625) over higher-bitrate 10-bit HDR VP9 (642)
    assert_eq!(best.video.as_ref().unwrap().format_id, "625");

    let q1440 = parse_ytdlp_info_json(&raw, "https://www.youtube.com/watch?v=hiRes123456", "1440p", false);
    assert_eq!(q1440.video.as_ref().unwrap().format_id, "620");

    let q1080 = parse_ytdlp_info_json(&raw, "https://www.youtube.com/watch?v=hiRes123456", "1080p", false);
    assert_eq!(q1080.video.as_ref().unwrap().format_id, "96");
}

#[test]
fn build_mpv_ipc_commands_serialize_valid_json() {
    let pause = build_mpv_ipc_command(&PlayerControlCommand::Pause { paused: true });
    assert_eq!(pause["command"], json!(["set_property", "pause", true]));

    let seek = build_mpv_ipc_command(&PlayerControlCommand::Seek {
        seconds: 15.0,
        relative: true,
    });
    assert_eq!(seek["command"], json!(["seek", 15.0, "relative"]));
}

#[test]
fn mpv_real_playback_and_ipc_control_smoke() {
    let tmp_dir = std::env::temp_dir().join(format!("playzi-player-smoke-{}", Uuid::new_v4()));
    let media_dir = tmp_dir.join("media");
    let data_dir = tmp_dir.join("data");
    std::fs::create_dir_all(&media_dir).unwrap();
    std::fs::create_dir_all(&data_dir).unwrap();

    let mpv_bin = resolve_player_binary(PlayerBackend::Mpv, "mpv", &tmp_dir);
    if !binary_exists(&mpv_bin) || !binary_exists("ffmpeg") {
        let _ = std::fs::remove_dir_all(&tmp_dir);
        return;
    }

    let clip = media_dir.join("smoke.mp4");
    let status = StdCommand::new("ffmpeg")
        .args([
            "-y",
            "-f", "lavfi", "-i", "testsrc2=size=640x360:rate=24",
            "-f", "lavfi", "-i", "sine=frequency=440",
            "-t", "3",
            "-c:v", "libx264", "-pix_fmt", "yuv420p",
            "-c:a", "aac",
        ])
        .arg(&clip)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .status()
        .expect("ffmpeg should run");
    assert!(status.success(), "ffmpeg clip generation failed");

    let cfg_store = ConfigStore::load_from_root(&tmp_dir);
    let snap = cfg_store.snapshot();
    snap.ensure_dirs().unwrap();
    let state_store = StateStore::new(&snap.state_file);
    let player = PlayerManager::new(state_store, cfg_store);

    let caps = player.capabilities();
    assert!(caps.mpv_available, "expected mpv to be auto-detected");
    assert_eq!(caps.hwdec_mode, "auto-safe");

    let resp = player
        .play(PlayRequest {
            target: clip.to_string_lossy().to_string(),
            player: Some("mpv".into()),
            title: Some("Smoke Test".into()),
            thumbnail: None,
            channel: None,
            quality: None,
            audio_only: false,
            wid: None,
        })
        .expect("mpv launch should succeed");
    assert!(resp.ok);
    assert!(resp.ipc_endpoint.is_some());

    // Wait up to 3s for mpv to open its IPC pipe, then send real IPC commands
    let mut paused_state = None;
    for _ in 0..30 {
        std::thread::sleep(Duration::from_millis(100));
        if let Ok(st) = player.control(PlayerControlCommand::Pause { paused: true }) {
            paused_state = Some(st);
            break;
        }
    }
    let st = paused_state.expect("mpv IPC pause command should succeed");
    assert!(st.active);
    assert!(st.paused);

    let muted = player
        .control(PlayerControlCommand::SetMute { muted: true })
        .expect("mpv IPC mute command should succeed");
    assert!(muted.muted);

    let seeked = player
        .control(PlayerControlCommand::Seek {
            seconds: 1.0,
            relative: false,
        })
        .expect("mpv IPC seek command should succeed");
    assert!((seeked.position_secs - 1.0).abs() < 0.01);

    let stopped = player
        .control(PlayerControlCommand::Stop)
        .expect("mpv IPC stop command should succeed");
    assert!(!stopped.active);

    let _ = std::fs::remove_dir_all(&tmp_dir);
}

#[test]
fn build_ytdlp_json_args_supports_cookie_fallback_for_single_streams() {
    let cache = PathBuf::from("data/ytdlp_cache");
    let cookies = PathBuf::from("data/private/cookies_cache.txt");
    let url = "https://www.youtube.com/watch?v=psRqvowrnkw";

    let unauth = build_ytdlp_json_args(&cache, None, None, url, false, None);
    assert!(unauth.contains(&"--no-playlist".to_string()));
    assert!(unauth.contains(&"youtube:player_client=web_safari,default".to_string()));
    assert!(!unauth.contains(&"--cookies".to_string()));
    assert_eq!(unauth.last().map(String::as_str), Some(url));

    let with_cookies = build_ytdlp_json_args(
        &cache,
        None,
        Some(cookies.as_path()),
        url,
        false,
        None,
    );
    assert!(with_cookies.contains(&"--no-playlist".to_string()));
    assert!(with_cookies.contains(&"--cookies".to_string()));
    assert!(with_cookies.contains(&cookies.to_string_lossy().to_string()));
    assert_eq!(with_cookies.last().map(String::as_str), Some(url));
}

#[test]
fn parse_loudness_db_extracts_loudness_and_perceptual_fallback() {
    let html = r#"{"audioConfig":{"loudnessDb":8.7199993,"perceptualLoudnessDb":-5.28}}"#;
    let ldb = parse_loudness_db_from_html(html).expect("should parse loudnessDb");
    assert!((ldb - 8.7199993).abs() < 1e-5);

    let neg_html = r#"{"audioConfig":{"loudnessDb": -2.5}}"#;
    let neg = parse_loudness_db_from_html(neg_html).expect("should parse negative loudnessDb");
    assert!((neg + 2.5).abs() < 1e-5);

    let perceptual_only = r#"{"audioConfig":{"perceptualLoudnessDb":-9.5}}"#;
    let fallback = parse_loudness_db_from_html(perceptual_only).expect("should fallback");
    assert!((fallback - 4.5).abs() < 1e-5);

    assert!(parse_loudness_db_from_html("<html>no audio config</html>").is_none());
}

#[test]
fn select_best_audio_prefers_non_drc_tracks() {
    let raw = json!({
        "id": "abc12345678",
        "title": "Test",
        "formats": [
            {
                "format_id": "251-drc",
                "url": "https://example.com/251-drc",
                "ext": "webm",
                "vcodec": "none",
                "acodec": "opus",
                "abr": 160.0
            },
            {
                "format_id": "251",
                "url": "https://example.com/251",
                "ext": "webm",
                "vcodec": "none",
                "acodec": "opus",
                "abr": 130.0
            }
        ]
    });
    let info = parse_ytdlp_info_json(&raw, "https://youtu.be/abc12345678", "best", true);
    let audio = info.audio.expect("should pick audio");
    assert_eq!(audio.format_id, "251");
}

#[test]
fn extract_url_expire_parses_query_and_hls_path_segments() {
    assert_eq!(
        extract_url_expire("https://rr1.googlevideo.com/videoplayback?expire=1795745495&itag=140"),
        Some(1795745495)
    );
    assert_eq!(
        extract_url_expire("https://manifest.googlevideo.com/api/manifest/hls_playlist/expire/1795745495/ei/abc/itag/96/playlist/index.m3u8"),
        Some(1795745495)
    );
    assert_eq!(
        extract_url_expire("https://manifest.googlevideo.com/api/manifest/hls_playlist/itag/96/playlist/index.m3u8"),
        None
    );
}

#[test]
fn rewrite_m3u8_playlist_drops_youtube_muxed_audio_only_tail_segment() {
    let body = concat!(
        "#EXTM3U\n",
        "#EXT-X-VERSION:3\n",
        "#EXT-X-PLAYLIST-TYPE:VOD\n",
        "#EXT-X-TARGETDURATION:7\n",
        "#EXTINF:6.133333,\n",
        "https://rr2.googlevideo.com/videoplayback/itag/96/sgoap/dur%3D254.931%3Bitag%3D140/sgovp/dur%3D254.866%3Bitag%3D137/begin/248733/len/6133/file/seg.ts\n",
        "#EXTINF:0.065,\n",
        "https://rr2.googlevideo.com/videoplayback/itag/96/sgoap/dur%3D254.931%3Bitag%3D140/sgovp/dur%3D254.866%3Bitag%3D137/begin/254866/len/65/file/seg.ts\n",
        "#EXT-X-ENDLIST\n"
    );
    let rewritten = rewrite_m3u8_playlist(
        body,
        "https://manifest.googlevideo.com/api/manifest/hls_playlist/itag/96/playlist/index.m3u8",
        "http://playzi-stream.localhost/",
    );
    assert!(rewritten.contains("begin%2F248733"));
    assert!(!rewritten.contains("begin%2F254866"));
    assert!(!rewritten.contains("#EXTINF:0.065,"));
    assert!(rewritten.contains("#EXT-X-ENDLIST"));
}

#[test]
fn parse_innertube_player_json_projects_qualities_and_builds_dash_mpd() {
    let payload = json!({
        "playabilityStatus": { "status": "OK" },
        "videoDetails": {
            "videoId": "LXb3EKWsInQ",
            "title": "Costa Rica 4K",
            "author": "Jacob + Katie Schwarz",
            "lengthSeconds": "314",
            "isLive": false,
            "thumbnail": {
                "thumbnails": [
                    { "url": "https://i.ytimg.com/vi/LXb3EKWsInQ/hqdefault.jpg" }
                ]
            }
        },
        "playerConfig": {
            "audioConfig": { "loudnessDb": -1.25 }
        },
        "streamingData": {
            "adaptiveFormats": [
                {
                    "itag": 313,
                    "url": "https://rr1.googlevideo.com/videoplayback?expire=1899999999&itag=313&c=IOS",
                    "mimeType": "video/webm; codecs=\"vp09.00.50.08\"",
                    "bitrate": 13500000,
                    "width": 3840,
                    "height": 2160,
                    "fps": 30,
                    "initRange": { "start": "0", "end": "220" },
                    "indexRange": { "start": "221", "end": "893" }
                },
                {
                    "itag": 401,
                    "url": "https://rr1.googlevideo.com/videoplayback?expire=1899999999&itag=401&c=IOS",
                    "mimeType": "video/mp4; codecs=\"av01.0.12M.08\"",
                    "bitrate": 9024958,
                    "width": 3840,
                    "height": 2160,
                    "fps": 30,
                    "initRange": { "start": "0", "end": "700" },
                    "indexRange": { "start": "701", "end": "1188" }
                },
                {
                    "itag": 137,
                    "url": "https://rr1.googlevideo.com/videoplayback?expire=1899999999&itag=137&c=IOS",
                    "mimeType": "video/mp4; codecs=\"avc1.640028\"",
                    "bitrate": 4500000,
                    "width": 1920,
                    "height": 1080,
                    "fps": 30,
                    "initRange": { "start": "0", "end": "740" },
                    "indexRange": { "start": "741", "end": "1480" }
                },
                {
                    "itag": 136,
                    "url": "https://rr1.googlevideo.com/videoplayback?expire=1899999999&itag=136&c=IOS",
                    "mimeType": "video/mp4; codecs=\"avc1.4d401f\"",
                    "bitrate": 2200000,
                    "width": 1280,
                    "height": 720,
                    "fps": 30,
                    "initRange": { "start": "0", "end": "738" },
                    "indexRange": { "start": "739", "end": "1420" }
                },
                {
                    "itag": 251,
                    "url": "https://rr1.googlevideo.com/videoplayback?expire=1899999999&itag=251&c=IOS",
                    "mimeType": "audio/webm; codecs=\"opus\"",
                    "bitrate": 160000,
                    "audioSampleRate": "48000",
                    "audioChannels": 2,
                    "initRange": { "start": "0", "end": "258" },
                    "indexRange": { "start": "259", "end": "629" }
                },
                {
                    "itag": 140,
                    "url": "https://rr1.googlevideo.com/videoplayback?expire=1899999999&itag=140&c=IOS",
                    "mimeType": "audio/mp4; codecs=\"mp4a.40.2\"",
                    "bitrate": 129500,
                    "audioSampleRate": "44100",
                    "audioChannels": 2,
                    "initRange": { "start": "0", "end": "631" },
                    "indexRange": { "start": "632", "end": "1090" }
                }
            ]
        }
    });

    let raw = parse_innertube_player_json(
        &payload,
        "LXb3EKWsInQ",
        "https://www.youtube.com/watch?v=LXb3EKWsInQ",
    )
    .expect("should parse valid InnerTube IOS payload");
    assert_eq!(raw.loudness_db, Some(-1.25));
    assert_eq!(raw.expires_at, Some(1899999999));

    // InnerTube IOS omits loudnessDb and sends perceptualLoudnessDb (absolute LUFS).
    let mut ios_perceptual_payload = payload.clone();
    ios_perceptual_payload["playerConfig"]["audioConfig"] = json!({
        "perceptualLoudnessDb": -8.29
    });
    let raw_ios = parse_innertube_player_json(
        &ios_perceptual_payload,
        "LXb3EKWsInQ",
        "https://www.youtube.com/watch?v=LXb3EKWsInQ",
    )
    .expect("should parse InnerTube IOS perceptualLoudnessDb");
    assert!(
        (raw_ios.loudness_db.expect("should derive loudnessDb") - 5.71).abs() < 1e-6
    );

    // When both are present, perceptualLoudnessDb + 14.0 takes precedence over client-shifted loudnessDb.
    let mut shifted_payload = payload.clone();
    shifted_payload["playerConfig"]["audioConfig"] = json!({
        "loudnessDb": -1.29,
        "perceptualLoudnessDb": -8.29
    });
    let raw_shifted = parse_innertube_player_json(
        &shifted_payload,
        "LXb3EKWsInQ",
        "https://www.youtube.com/watch?v=LXb3EKWsInQ",
    )
    .expect("should prefer perceptualLoudnessDb");
    assert!(
        (raw_shifted.loudness_db.expect("should derive loudnessDb") - 5.71).abs() < 1e-6
    );

    // Same CachedRawVideo projects ISOBMFF MP4/M4A qualities (never WebM) without re-fetching.
    let best = raw.project("best", false);
    assert_eq!(best.available_qualities, vec!["2160p", "1080p", "720p"]);
    assert_eq!(best.video.as_ref().map(|v| v.format_id.as_str()), Some("401"));
    assert_eq!(best.audio.as_ref().map(|a| a.format_id.as_str()), Some("140"));

    let q1080 = raw.project("1080p", false);
    assert_eq!(q1080.video.as_ref().map(|v| v.format_id.as_str()), Some("137"));
    assert_eq!(q1080.audio.as_ref().map(|a| a.format_id.as_str()), Some("140"));

    let q720 = raw.project("720p", false);
    assert_eq!(q720.video.as_ref().and_then(|v| v.height), Some(720));

    let audio = raw.project("audio", true);
    assert!(audio.video.is_none());
    assert_eq!(audio.audio.as_ref().map(|a| a.format_id.as_str()), Some("140"));

    let mpd = build_dash_mpd_manifest(
        q1080.duration,
        q1080.video.as_ref().unwrap(),
        q1080.audio.as_ref().unwrap(),
        "http://playzi-stream.localhost/",
    )
    .expect("should build valid DASH MPD");
    assert!(mpd.contains("mediaPresentationDuration=\"PT314.000S\""));
    assert!(mpd.contains("mimeType=\"video/mp4\""));
    assert!(mpd.contains("mimeType=\"audio/mp4\""));
    assert!(mpd.contains("codecs=\"avc1.640028\""));
    assert!(mpd.contains("codecs=\"mp4a.40.2\""));
    assert!(mpd.contains("indexRange=\"741-1480\""));
    assert!(mpd.contains("<Initialization range=\"0-740\" />"));
    assert!(mpd.contains("http://playzi-stream.localhost/?url="));

    let audio_mpd = build_dash_audio_mpd_manifest(
        audio.duration,
        audio.audio.as_ref().unwrap(),
        "http://playzi-stream.localhost/",
    )
    .expect("should build valid audio-only DASH MPD");
    assert!(audio_mpd.contains("mediaPresentationDuration=\"PT314.000S\""));
    assert!(!audio_mpd.contains("contentType=\"video\""));
    assert!(audio_mpd.contains("contentType=\"audio\""));
    assert!(audio_mpd.contains("mimeType=\"audio/mp4\""));
    assert!(audio_mpd.contains("codecs=\"mp4a.40.2\""));
    assert!(audio_mpd.contains("indexRange=\"632-1090\""));
    assert!(audio_mpd.contains("<Initialization range=\"0-631\" />"));
}

#[test]
fn parse_innertube_player_json_rejects_live_and_unplayable_for_ytdlp_fallback() {
    let live = json!({
        "playabilityStatus": { "status": "OK" },
        "videoDetails": { "videoId": "live1234567", "isLive": true },
        "streamingData": { "adaptiveFormats": [] }
    });
    assert!(parse_innertube_player_json(&live, "live1234567", "https://www.youtube.com/watch?v=live1234567").is_err());

    let blocked = json!({
        "playabilityStatus": {
            "status": "LOGIN_REQUIRED",
            "reason": "Inicia sesión para confirmar que no eres un bot"
        }
    });
    let blocked_err = parse_innertube_player_json(
        &blocked,
        "blk12345678",
        "https://www.youtube.com/watch?v=blk12345678",
    )
    .err()
    .expect("LOGIN_REQUIRED must fail");
    assert!(blocked_err.to_string().contains("LOGIN_REQUIRED"));
    assert!(is_bot_check_error(&blocked_err.to_string()));
}

#[test]
fn bot_check_error_classifier_distinguishes_ip_bot_check_from_other_errors() {
    assert!(is_bot_check_error(
        "ERROR: [youtube] oa-D2KlvjbU: Sign in to confirm you're not a bot."
    ));
    assert!(is_bot_check_error(
        "ERROR: [youtube] oa-D2KlvjbU: Sign in to confirm you’re not a bot."
    ));
    assert!(is_bot_check_error(
        "InnerTube playabilityStatus=LOGIN_REQUIRED: Inicia sesión para confirmar que no eres un bot"
    ));
    assert!(!is_bot_check_error(
        "InnerTube playabilityStatus=LOGIN_REQUIRED: Sign in to confirm your age"
    ));
    assert!(!is_bot_check_error("InnerTube playabilityStatus=LOGIN_REQUIRED"));
    assert!(!is_bot_check_error("network timeout"));
}

#[test]
fn bot_check_cooldown_activates_on_mark() {
    let tmp = std::env::temp_dir().join(format!("playzi-botcheck-{}", Uuid::new_v4()));
    std::fs::create_dir_all(&tmp).unwrap();
    let state = StateStore::new(tmp.join("state.json"));
    let cfg = ConfigStore::load_from_root(&tmp);
    let mgr = PlayerManager::new(state, cfg);
    assert!(!mgr.is_bot_check_active());
    mgr.mark_bot_check_active();
    assert!(mgr.is_bot_check_active());
    let _ = std::fs::remove_dir_all(&tmp);
}

#[test]
fn compute_ios_tail_probe_range_targets_tail_past_cutoff() {
    assert_eq!(
        compute_ios_tail_probe_range(Some(3_507_604)),
        "bytes=3506580-3507603"
    );
    assert_eq!(compute_ios_tail_probe_range(Some(1024)), "bytes=0-1023");
    assert_eq!(compute_ios_tail_probe_range(None), "bytes=1500000-1501023");
}

#[test]
fn dash_mpd_for_video_emits_stable_yt_stream_proxy_urls() {
    let video = StreamFormat {
        format_id: "137".into(),
        url: "https://rr1.googlevideo.com/videoplayback?itag=137&c=IOS".into(),
        ext: "mp4".into(),
        vcodec: "avc1.640028".into(),
        acodec: "none".into(),
        width: Some(1920),
        height: Some(1080),
        fps: Some(30.0),
        tbr: Some(2500.0),
        abr: None,
        language: None,
        language_name: None,
        mime_type: Some("video/mp4".into()),
        init_range: Some("0-740".into()),
        index_range: Some("741-1480".into()),
        asr: None,
        audio_channels: None,
        content_length: Some(50_000_000),
        http_headers: HashMap::new(),
    };
    let audio = StreamFormat {
        format_id: "140".into(),
        url: "https://rr1.googlevideo.com/videoplayback?itag=140&c=IOS".into(),
        ext: "m4a".into(),
        vcodec: "none".into(),
        acodec: "mp4a.40.2".into(),
        width: None,
        height: None,
        fps: None,
        tbr: Some(130.0),
        abr: Some(128.0),
        language: None,
        language_name: None,
        mime_type: Some("audio/mp4".into()),
        init_range: Some("0-631".into()),
        index_range: Some("632-1090".into()),
        asr: Some(44100),
        audio_channels: Some(2),
        content_length: Some(4_557_665),
        http_headers: HashMap::new(),
    };

    let mpd = build_dash_mpd_manifest_for_video(
        240.0,
        &video,
        &audio,
        "http://playzi-stream.localhost/",
        Some("kJQP7kiw5Fk"),
    )
    .expect("should build video+audio MPD with stable URLs");
    assert!(mpd.contains("http://playzi-stream.localhost/yt-stream?v=kJQP7kiw5Fk&amp;itag=137"));
    assert!(mpd.contains("http://playzi-stream.localhost/yt-stream?v=kJQP7kiw5Fk&amp;itag=140"));

    let audio_mpd = build_dash_audio_mpd_manifest_for_video(
        240.0,
        &audio,
        "http://playzi-stream.localhost/",
        Some("kJQP7kiw5Fk"),
    )
    .expect("should build audio-only MPD with stable URL");
    assert!(
        audio_mpd.contains("http://playzi-stream.localhost/yt-stream?v=kJQP7kiw5Fk&amp;itag=140")
    );
}

#[test]
fn stream_registry_upgrades_matching_content_length_and_guards_mismatch() {
    let tmp = std::env::temp_dir().join(format!("playzi_reg_test_{}", Uuid::new_v4()));
    std::fs::create_dir_all(&tmp).unwrap();
    let cfg = ConfigStore::load_from_root(&tmp);
    let st = StateStore::new(cfg.snapshot().state_file.clone());
    let mgr = PlayerManager::new(st, cfg);

    let ios_fmt = StreamFormat {
        format_id: "140".into(),
        url: "https://rr1.googlevideo.com/videoplayback?itag=140&c=IOS".into(),
        ext: "m4a".into(),
        vcodec: "none".into(),
        acodec: "mp4a.40.2".into(),
        width: None,
        height: None,
        fps: None,
        tbr: Some(130.0),
        abr: Some(128.0),
        language: None,
        language_name: None,
        mime_type: Some("audio/mp4".into()),
        init_range: Some("0-631".into()),
        index_range: Some("632-1090".into()),
        asr: Some(44100),
        audio_channels: Some(2),
        content_length: Some(4_557_665),
        http_headers: HashMap::new(),
    };
    mgr.register_stream_urls("kJQP7kiw5Fk", &[ios_fmt.clone()], false);
    let e1 = mgr.resolve_yt_stream_entry("kJQP7kiw5Fk", "140").unwrap();
    assert!(!e1.upgraded);
    assert!(e1.url.contains("c=IOS"));

    // Mismatched content_length must be ignored to protect DASH sidx byte offsets.
    let bad_tv = StreamFormat {
        url: "https://rr1.googlevideo.com/videoplayback?itag=140&c=TVHTML5&bad=1".into(),
        content_length: Some(9_999_999),
        ..ios_fmt.clone()
    };
    mgr.register_stream_urls("kJQP7kiw5Fk", &[bad_tv], true);
    let e2 = mgr.resolve_yt_stream_entry("kJQP7kiw5Fk", "140").unwrap();
    assert!(e2.url.contains("c=IOS"));

    // Identical content_length atomically upgrades to TVHTML5.
    let good_tv = StreamFormat {
        url: "https://rr1.googlevideo.com/videoplayback?itag=140&c=TVHTML5".into(),
        content_length: Some(4_557_665),
        ..ios_fmt.clone()
    };
    mgr.register_stream_urls("kJQP7kiw5Fk", &[good_tv], true);
    let e3 = mgr.resolve_yt_stream_entry("kJQP7kiw5Fk", "140").unwrap();
    assert!(e3.upgraded);
    assert!(e3.url.contains("c=TVHTML5"));

    // Subsequent unverified IOS registration must NOT downgrade a fresh upgraded entry.
    mgr.register_stream_urls("kJQP7kiw5Fk", &[ios_fmt], false);
    let e4 = mgr.resolve_yt_stream_entry("kJQP7kiw5Fk", "140").unwrap();
    assert!(e4.upgraded);
    assert!(e4.url.contains("c=TVHTML5"));

    let _ = std::fs::remove_dir_all(&tmp);
}

#[test]
fn verified_ios_stream_still_allows_403_upgrade_and_respects_url_expire() {
    let tmp = std::env::temp_dir().join(format!("playzi_ver_test_{}", Uuid::new_v4()));
    std::fs::create_dir_all(&tmp).unwrap();
    let cfg = ConfigStore::load_from_root(&tmp);
    let st = StateStore::new(cfg.snapshot().state_file.clone());
    let mgr = PlayerManager::new(st, cfg);

    let future_exp = now_unix_secs() + 3600;
    let ios_fmt = StreamFormat {
        format_id: "137".into(),
        url: format!(
            "https://rr1.googlevideo.com/videoplayback?itag=137&c=IOS&expire={future_exp}"
        ),
        ext: "mp4".into(),
        vcodec: "avc1.640028".into(),
        acodec: "none".into(),
        width: Some(1920),
        height: Some(1080),
        fps: Some(30.0),
        tbr: Some(2500.0),
        abr: None,
        language: None,
        language_name: None,
        mime_type: Some("video/mp4".into()),
        init_range: Some("0-740".into()),
        index_range: Some("741-1480".into()),
        asr: None,
        audio_channels: None,
        content_length: Some(50_000_000),
        http_headers: HashMap::new(),
    };
    mgr.register_stream_urls("abcDEF12345", &[ios_fmt], false);
    mgr.mark_stream_urls_verified("abcDEF12345");
    let entry = mgr.resolve_yt_stream_entry("abcDEF12345", "137").unwrap();
    assert!(entry.verified);
    assert!(!entry.upgraded);
    assert!(entry.can_refresh_on_403());
    assert_eq!(entry.expires_at, Some(future_exp));

    let expired_fmt = StreamFormat {
        format_id: "140".into(),
        url: format!(
            "https://rr1.googlevideo.com/videoplayback?itag=140&c=IOS&expire={}",
            now_unix_secs() + 10
        ),
        ext: "m4a".into(),
        vcodec: "none".into(),
        acodec: "mp4a.40.2".into(),
        width: None,
        height: None,
        fps: None,
        tbr: Some(128.0),
        abr: Some(128.0),
        language: None,
        language_name: None,
        mime_type: Some("audio/mp4".into()),
        init_range: Some("0-631".into()),
        index_range: Some("632-1090".into()),
        asr: Some(44100),
        audio_channels: Some(2),
        content_length: Some(4_000_000),
        http_headers: HashMap::new(),
    };
    mgr.register_stream_urls("abcDEF12345", &[expired_fmt], false);
    assert!(mgr.resolve_yt_stream_entry("abcDEF12345", "140").is_none());

    let _ = std::fs::remove_dir_all(&tmp);
}

#[test]
fn register_stream_urls_upgrades_multi_audio_base_itag_by_content_length() {
    let tmp = std::env::temp_dir().join(format!("playzi-multi-audio-{}", Uuid::new_v4()));
    let cfg = ConfigStore::load_from_root(&tmp);
    let state = StateStore::new(tmp.join("state.json"));
    let mgr = PlayerManager::new(state, cfg);
    let future_exp = now_unix_secs() + 3600;

    let ios_140 = StreamFormat {
        format_id: "140".into(),
        url: format!("https://rr1.googlevideo.com/videoplayback?itag=140&c=IOS&expire={future_exp}"),
        ext: "m4a".into(),
        vcodec: "none".into(),
        acodec: "mp4a.40.2".into(),
        width: None,
        height: None,
        fps: None,
        tbr: Some(128.0),
        abr: Some(128.0),
        language: Some("en".into()),
        language_name: Some("English original".into()),
        mime_type: Some("audio/mp4".into()),
        init_range: Some("0-631".into()),
        index_range: Some("632-1090".into()),
        asr: Some(44100),
        audio_channels: Some(2),
        content_length: Some(11_822_424),
        http_headers: HashMap::new(),
    };
    mgr.register_stream_urls("Ru3wrd08m6E", &[ios_140], false);

    let ytdlp_formats = vec![
        StreamFormat {
            format_id: "140-0".into(),
            url: format!("https://rr2.googlevideo.com/videoplayback?itag=140&c=TVHTML5&lang=en&expire={future_exp}"),
            ext: "m4a".into(),
            vcodec: "none".into(),
            acodec: "mp4a.40.2".into(),
            width: None,
            height: None,
            fps: None,
            tbr: Some(128.0),
            abr: Some(128.0),
            language: Some("en".into()),
            language_name: Some("medium, English original (default)".into()),
            mime_type: Some("audio/mp4".into()),
            init_range: Some("0-631".into()),
            index_range: Some("632-1090".into()),
            asr: Some(44100),
            audio_channels: Some(2),
            content_length: Some(11_822_424),
            http_headers: HashMap::new(),
        },
        StreamFormat {
            format_id: "140-3".into(),
            url: format!("https://rr2.googlevideo.com/videoplayback?itag=140&c=TVHTML5&lang=es&expire={future_exp}"),
            ext: "m4a".into(),
            vcodec: "none".into(),
            acodec: "mp4a.40.2".into(),
            width: None,
            height: None,
            fps: None,
            tbr: Some(128.0),
            abr: Some(128.0),
            language: Some("es".into()),
            language_name: Some("medium, Spanish".into()),
            mime_type: Some("audio/mp4".into()),
            init_range: Some("0-631".into()),
            index_range: Some("632-1090".into()),
            asr: Some(44100),
            audio_channels: Some(2),
            content_length: Some(11_900_000),
            http_headers: HashMap::new(),
        },
    ];
    mgr.register_stream_urls("Ru3wrd08m6E", &ytdlp_formats, true);

    let upgraded = mgr.resolve_yt_stream_entry("Ru3wrd08m6E", "140").unwrap();
    assert!(upgraded.upgraded);
    assert!(upgraded.url.contains("c=TVHTML5&lang=en"));

    let _ = std::fs::remove_dir_all(&tmp);
}

#[test]
fn select_best_audio_prefers_original_over_dubbed_and_respects_audio_lang() {
    let mk_audio = |id: &str, lang: &str, note: &str| StreamFormat {
        format_id: id.into(),
        url: format!("https://rr1.googlevideo.com/videoplayback?id={id}"),
        ext: "m4a".into(),
        vcodec: "none".into(),
        acodec: "mp4a.40.2".into(),
        width: None,
        height: None,
        fps: None,
        tbr: Some(128.0),
        abr: Some(128.0),
        language: Some(lang.into()),
        language_name: Some(note.into()),
        mime_type: Some("audio/mp4".into()),
        init_range: Some("0-631".into()),
        index_range: Some("632-1090".into()),
        asr: Some(44100),
        audio_channels: Some(2),
        content_length: Some(4_000_000),
        http_headers: HashMap::new(),
    };
    let formats = vec![
        mk_audio("140-0", "en", "medium, English original (default)"),
        mk_audio("140-1", "fr", "medium, French"),
        mk_audio("140-3", "es", "medium, Spanish"),
    ];

    let default_pick = select_best_audio_for_lang(&formats, None).unwrap();
    assert_eq!(default_pick.format_id, "140-0");

    let es_pick = select_best_audio_for_lang(&formats, Some("es")).unwrap();
    assert_eq!(es_pick.format_id, "140-3");

    let tracks = extract_audio_tracks(&formats);
    assert_eq!(tracks[0].lang, "en");
    assert!(tracks[0].is_default);
}

#[test]
fn register_len_mismatch_disables_403_refresh_loop_and_skips_storyboards() {
    let tmp = std::env::temp_dir().join(format!("playzi_mismatch_test_{}", Uuid::new_v4()));
    std::fs::create_dir_all(&tmp).unwrap();
    let cfg = ConfigStore::load_from_root(&tmp);
    let st = StateStore::new(cfg.snapshot().state_file.clone());
    let mgr = PlayerManager::new(st, cfg);

    let sb = StreamFormat {
        format_id: "sb0".into(),
        url: "https://i.ytimg.com/sb/abc/storyboard.jpg".into(),
        ext: "mhtml".into(),
        vcodec: "none".into(),
        acodec: "none".into(),
        width: None,
        height: None,
        fps: None,
        tbr: None,
        abr: None,
        language: None,
        language_name: None,
        mime_type: None,
        init_range: None,
        index_range: None,
        asr: None,
        audio_channels: None,
        content_length: None,
        http_headers: HashMap::new(),
    };
    let ios_v = StreamFormat {
        format_id: "401".into(),
        url: "https://rr1.googlevideo.com/videoplayback?itag=401&c=IOS".into(),
        ext: "mp4".into(),
        vcodec: "av01.0.12M.08".into(),
        acodec: "none".into(),
        width: Some(3840),
        height: Some(2160),
        fps: Some(60.0),
        tbr: Some(15000.0),
        abr: None,
        language: None,
        language_name: None,
        mime_type: Some("video/mp4".into()),
        init_range: Some("0-740".into()),
        index_range: Some("741-1480".into()),
        asr: None,
        audio_channels: None,
        content_length: Some(483_090_342),
        http_headers: HashMap::new(),
    };
    mgr.register_stream_urls("ZRtdQ81jPUQ", &[sb, ios_v.clone()], false);
    assert!(mgr.resolve_yt_stream_entry("ZRtdQ81jPUQ", "sb0").is_none());

    let ytdlp_v = StreamFormat {
        url: "https://rr1.googlevideo.com/videoplayback?itag=401&c=TVHTML5".into(),
        content_length: Some(482_941_611),
        ..ios_v
    };
    mgr.register_stream_urls("ZRtdQ81jPUQ", &[ytdlp_v], true);
    let entry = mgr.resolve_yt_stream_entry("ZRtdQ81jPUQ", "401").unwrap();
    assert!(entry.len_mismatch);
    assert!(!entry.can_refresh_on_403());

    let _ = std::fs::remove_dir_all(&tmp);
}

#[test]
fn register_stream_urls_aliases_cbr_140_multi_lang_by_language_not_first_same_len() {
    let tmp = std::env::temp_dir().join(format!("playzi_lang140_test_{}", Uuid::new_v4()));
    std::fs::create_dir_all(&tmp).unwrap();
    let cfg = ConfigStore::load_from_root(&tmp);
    let st = StateStore::new(cfg.snapshot().state_file.clone());
    let mgr = PlayerManager::new(st, cfg);

    let mk = |id: &str, url: &str, lang: Option<&str>| StreamFormat {
        format_id: id.into(),
        url: url.into(),
        ext: "m4a".into(),
        vcodec: "none".into(),
        acodec: "mp4a.40.2".into(),
        width: None,
        height: None,
        fps: None,
        tbr: Some(128.0),
        abr: Some(128.0),
        language: lang.map(str::to_string),
        language_name: None,
        mime_type: Some("audio/mp4".into()),
        init_range: Some("0-631".into()),
        index_range: Some("632-1090".into()),
        asr: Some(44100),
        audio_channels: Some(2),
        content_length: Some(4_000_000),
        http_headers: HashMap::new(),
    };

    let ios_formats = vec![
        mk("140-en-US", "https://rr1.googlevideo.com/ios?l=en", Some("en-US")),
        mk("140-pt-BR", "https://rr1.googlevideo.com/ios?l=pt", Some("pt-BR")),
        mk("140-ar", "https://rr1.googlevideo.com/ios?l=ar", Some("ar")),
    ];
    mgr.register_stream_urls("JOvZDAp-2UQ", &ios_formats, false);

    let ytdlp_formats = vec![
        mk("140-0", "https://rr1.googlevideo.com/tv?i=0&l=en", Some("en-US")),
        mk("140-1", "https://rr1.googlevideo.com/tv?i=1&l=pt", Some("pt-BR")),
        mk("140-2", "https://rr1.googlevideo.com/tv?i=2&l=ar", Some("ar")),
    ];
    mgr.register_stream_urls("JOvZDAp-2UQ", &ytdlp_formats, true);

    let en = mgr.resolve_yt_stream_entry("JOvZDAp-2UQ", "140-en-US").unwrap();
    let pt = mgr.resolve_yt_stream_entry("JOvZDAp-2UQ", "140-pt-BR").unwrap();
    let ar = mgr.resolve_yt_stream_entry("JOvZDAp-2UQ", "140-ar").unwrap();
    assert!(en.url.contains("i=0&l=en"));
    assert!(pt.url.contains("i=1&l=pt"));
    assert!(ar.url.contains("i=2&l=ar"));

    let _ = std::fs::remove_dir_all(&tmp);
}

#[test]
fn parse_loudness_db_from_html_prefers_perceptual_over_shifted_loudness() {
    let shifted = r#"{"audioConfig":{"loudnessDb":-1.29,"perceptualLoudnessDb":-8.29}}"#;
    let ldb = parse_loudness_db_from_html(shifted).expect("should parse shifted HTML");
    assert!((ldb - 5.71).abs() < 1e-5);
}

#[test]
fn register_stream_urls_preserves_http_user_agent() {
    let tmp = std::env::temp_dir().join(format!("playzi_ua_test_{}", Uuid::new_v4()));
    std::fs::create_dir_all(&tmp).unwrap();
    let cfg = ConfigStore::load_from_root(&tmp);
    let st = StateStore::new(cfg.snapshot().state_file.clone());
    let mgr = PlayerManager::new(st, cfg);

    let mut headers = HashMap::new();
    headers.insert("user-agent".into(), "Mozilla/5.0 Safari/605.1.15".into());
    let fmt = StreamFormat {
        format_id: "137".into(),
        url: "https://rr1.googlevideo.com/videoplayback?itag=137&c=WEB_SAFARI".into(),
        ext: "mp4".into(),
        vcodec: "avc1.640028".into(),
        acodec: "none".into(),
        width: Some(1920),
        height: Some(1080),
        fps: Some(30.0),
        tbr: Some(4000.0),
        abr: None,
        language: None,
        language_name: None,
        mime_type: Some("video/mp4".into()),
        init_range: Some("0-740".into()),
        index_range: Some("741-1480".into()),
        asr: None,
        audio_channels: None,
        content_length: Some(10_000_000),
        http_headers: headers,
    };
    mgr.register_stream_urls("mWxP-sQmNMU", &[fmt], true);
    let entry = mgr.resolve_yt_stream_entry("mWxP-sQmNMU", "137").unwrap();
    assert_eq!(
        entry.user_agent.as_deref(),
        Some("Mozilla/5.0 Safari/605.1.15")
    );

    let _ = std::fs::remove_dir_all(&tmp);
}

#[tokio::test]
async fn raw_cache_hit_rehydrates_evicted_stream_urls_without_downgrading() {
    let tmp = std::env::temp_dir().join(format!("playzi_rehydrate_test_{}", Uuid::new_v4()));
    std::fs::create_dir_all(&tmp).unwrap();
    let cfg = ConfigStore::load_from_root(&tmp);
    let st = StateStore::new(cfg.snapshot().state_file.clone());
    let mgr = PlayerManager::new(st, cfg);

    let vid = "YcxhmHEykPg";
    let url = format!("https://www.youtube.com/watch?v={vid}");
    let ios_fmt = StreamFormat {
        format_id: "400".into(),
        url: "https://rr1.googlevideo.com/videoplayback?itag=400&c=IOS".into(),
        ext: "mp4".into(),
        vcodec: "av01.0.12M.08".into(),
        acodec: "none".into(),
        width: Some(2560),
        height: Some(1440),
        fps: Some(60.0),
        tbr: Some(9000.0),
        abr: None,
        language: None,
        language_name: None,
        mime_type: Some("video/mp4".into()),
        init_range: Some("0-740".into()),
        index_range: Some("741-1480".into()),
        asr: None,
        audio_channels: None,
        content_length: Some(96_408_896),
        http_headers: HashMap::new(),
    };
    mgr.put_cached_raw(
        format!("yt:{vid}"),
        CachedRawVideo {
            item: json!({ "id": vid, "title": "Test", "url": url }),
            duration: 200.0,
            formats: vec![ios_fmt.clone()],
            direct_url: None,
            loudness_db: None,
            expires_at: None,
            cached_at: Instant::now(),
            from_ytdlp: false,
        },
    );

    // Simulate stream_urls eviction while raw_cache still holds the video.
    assert!(mgr.resolve_yt_stream_entry(vid, "400").is_none());
    let _ = mgr.resolve_raw_video(&url, false, true).await.unwrap();
    let rehydrated = mgr.resolve_yt_stream_entry(vid, "400").unwrap();
    assert!(!rehydrated.upgraded);

    // Upgrade in-place to mismatched length -> len_mismatch=true; subsequent raw_cache hit
    // must NOT clobber len_mismatch back to false.
    let mismatched = StreamFormat {
        url: "https://rr1.googlevideo.com/videoplayback?itag=400&c=TVHTML5".into(),
        content_length: Some(96_000_000),
        ..ios_fmt
    };
    mgr.register_stream_urls(vid, &[mismatched], true);
    assert!(mgr.resolve_yt_stream_entry(vid, "400").unwrap().len_mismatch);

    let _ = mgr.resolve_raw_video(&url, false, true).await.unwrap();
    let after_hit = mgr.resolve_yt_stream_entry(vid, "400").unwrap();
    assert!(after_hit.len_mismatch);

    let _ = std::fs::remove_dir_all(&tmp);
}

#[tokio::test]
async fn force_refresh_clears_len_mismatch_and_reuses_fresh_ytdlp_cache() {
    let tmp = std::env::temp_dir().join(format!("playzi_recovery_test_{}", Uuid::new_v4()));
    std::fs::create_dir_all(&tmp).unwrap();
    let cfg = ConfigStore::load_from_root(&tmp);
    let st = StateStore::new(cfg.snapshot().state_file.clone());
    let mgr = PlayerManager::new(st, cfg);

    let vid = "ZRtdQ81jPUQ";
    let url = format!("https://www.youtube.com/watch?v={vid}");
    let ios_v = StreamFormat {
        format_id: "401".into(),
        url: "https://rr1.googlevideo.com/videoplayback?itag=401&c=IOS".into(),
        ext: "mp4".into(),
        vcodec: "av01.0.12M.08".into(),
        acodec: "none".into(),
        width: Some(3840),
        height: Some(2160),
        fps: Some(60.0),
        tbr: Some(15000.0),
        abr: None,
        language: None,
        language_name: None,
        mime_type: Some("video/mp4".into()),
        init_range: Some("0-740".into()),
        index_range: Some("741-1480".into()),
        asr: None,
        audio_channels: None,
        content_length: Some(483_090_342),
        http_headers: HashMap::new(),
    };
    let ytdlp_v = StreamFormat {
        url: "https://rr1.googlevideo.com/videoplayback?itag=401&c=WEB_SAFARI".into(),
        content_length: Some(482_941_611),
        ..ios_v.clone()
    };

    // Initial IOS registration + background yt-dlp upgrade with mismatched content_length.
    mgr.register_stream_urls(vid, &[ios_v], false);
    mgr.register_stream_urls(vid, &[ytdlp_v.clone()], true);
    assert!(mgr.resolve_yt_stream_entry(vid, "401").unwrap().len_mismatch);

    // Background upgrade also populated raw_cache with from_ytdlp=true.
    mgr.put_cached_raw(
        format!("yt:{vid}"),
        CachedRawVideo {
            item: json!({ "id": vid, "title": "Test", "url": url }),
            duration: 210.0,
            formats: vec![ytdlp_v],
            direct_url: None,
            loudness_db: None,
            expires_at: None,
            cached_at: Instant::now(),
            from_ytdlp: true,
        },
    );

    // force_refresh recovery must clear old IOS len_mismatch and reuse fresh yt-dlp formats.
    let recovered = mgr.resolve_raw_video(&url, true, false).await.unwrap();
    assert!(recovered.from_ytdlp);
    let entry = mgr.resolve_yt_stream_entry(vid, "401").unwrap();
    assert!(entry.upgraded);
    assert!(!entry.len_mismatch);
    assert!(entry.url.contains("c=WEB_SAFARI"));
    assert_eq!(entry.content_length, Some(482_941_611));

    let _ = std::fs::remove_dir_all(&tmp);
}

#[test]
fn has_unupgraded_stream_for_video_skips_upgraded_and_len_mismatch_entries() {
    let tmp = std::env::temp_dir().join(format!("playzi_unupgraded_test_{}", Uuid::new_v4()));
    std::fs::create_dir_all(&tmp).unwrap();
    let cfg = ConfigStore::load_from_root(&tmp);
    let st = StateStore::new(cfg.snapshot().state_file.clone());
    let mgr = PlayerManager::new(st, cfg);

    let vid_ok = "UnupgOk1234";
    let vid_mm = "UnupgMm1234";
    let base_fmt = StreamFormat {
        format_id: "137".into(),
        url: "https://rr1.googlevideo.com/videoplayback?itag=137&c=IOS".into(),
        ext: "mp4".into(),
        vcodec: "avc1.640028".into(),
        acodec: "none".into(),
        width: Some(1920),
        height: Some(1080),
        fps: Some(30.0),
        tbr: Some(4000.0),
        abr: None,
        language: None,
        language_name: None,
        mime_type: Some("video/mp4".into()),
        init_range: Some("0-740".into()),
        index_range: Some("741-1480".into()),
        asr: None,
        audio_channels: None,
        content_length: Some(50_000_000),
        http_headers: HashMap::new(),
    };

    assert!(!mgr.has_unupgraded_stream_for_video(vid_ok));

    // Fresh IOS entry needs background upgrade.
    mgr.register_stream_urls(vid_ok, &[base_fmt.clone()], false);
    assert!(mgr.has_unupgraded_stream_for_video(vid_ok));

    // Once upgraded with matching content_length, background upgrade is no longer needed.
    let upgraded_fmt = StreamFormat {
        url: "https://rr1.googlevideo.com/videoplayback?itag=137&c=TVHTML5".into(),
        ..base_fmt.clone()
    };
    mgr.register_stream_urls(vid_ok, &[upgraded_fmt], true);
    assert!(!mgr.has_unupgraded_stream_for_video(vid_ok));

    // Once marked len_mismatch, background upgrade must not re-run.
    mgr.register_stream_urls(vid_mm, &[base_fmt.clone()], false);
    assert!(mgr.has_unupgraded_stream_for_video(vid_mm));
    let mismatch_fmt = StreamFormat {
        url: "https://rr1.googlevideo.com/videoplayback?itag=137&c=WEB_SAFARI".into(),
        content_length: Some(49_999_000),
        ..base_fmt
    };
    mgr.register_stream_urls(vid_mm, &[mismatch_fmt], true);
    assert!(!mgr.has_unupgraded_stream_for_video(vid_mm));

    let _ = std::fs::remove_dir_all(&tmp);
}

#[tokio::test]
async fn register_stream_urls_marks_missing_ytdlp_itag_unrefreshable_and_recovers_from_cache() {
    let tmp = std::env::temp_dir().join(format!("playzi_missing_itag_test_{}", Uuid::new_v4()));
    std::fs::create_dir_all(&tmp).unwrap();
    let cfg = ConfigStore::load_from_root(&tmp);
    let st = StateStore::new(cfg.snapshot().state_file.clone());
    let mgr = PlayerManager::new(st, cfg);

    let vid = "Missing401X";
    let url = format!("https://www.youtube.com/watch?v={vid}");
    let mk_v = |id: &str, h: u32, len: u64, c: &str| StreamFormat {
        format_id: id.into(),
        url: format!("https://rr1.googlevideo.com/videoplayback?itag={id}&c={c}"),
        ext: "mp4".into(),
        vcodec: if id == "401" { "av01.0.12M.08" } else { "avc1.640028" }.into(),
        acodec: "none".into(),
        width: Some(if h == 2160 { 3840 } else { 1920 }),
        height: Some(h),
        fps: Some(30.0),
        tbr: Some(if h == 2160 { 15000.0 } else { 4000.0 }),
        abr: None,
        language: None,
        language_name: None,
        mime_type: Some("video/mp4".into()),
        init_range: Some("0-740".into()),
        index_range: Some("741-1480".into()),
        asr: None,
        audio_channels: None,
        content_length: Some(len),
        http_headers: HashMap::new(),
    };
    let mk_a = |c: &str| StreamFormat {
        format_id: "140".into(),
        url: format!("https://rr1.googlevideo.com/videoplayback?itag=140&c={c}"),
        ext: "m4a".into(),
        vcodec: "none".into(),
        acodec: "mp4a.40.2".into(),
        width: None,
        height: None,
        fps: None,
        tbr: Some(128.0),
        abr: Some(128.0),
        language: None,
        language_name: None,
        mime_type: Some("audio/mp4".into()),
        init_range: Some("0-631".into()),
        index_range: Some("632-1090".into()),
        asr: Some(44100),
        audio_channels: Some(2),
        content_length: Some(3_000_000),
        http_headers: HashMap::new(),
    };

    let ios_401 = mk_v("401", 2160, 200_000_000, "IOS");
    let ios_137 = mk_v("137", 1080, 50_000_000, "IOS");
    let ios_140 = mk_a("IOS");
    mgr.register_stream_urls(vid, &[ios_401, ios_137, ios_140], false);

    let ytdlp_137 = mk_v("137", 1080, 50_000_000, "WEB_SAFARI");
    let ytdlp_140 = mk_a("WEB_SAFARI");
    mgr.register_stream_urls(vid, &[ytdlp_137.clone(), ytdlp_140.clone()], true);

    let e137 = mgr.resolve_yt_stream_entry(vid, "137").unwrap();
    assert!(e137.upgraded);
    assert!(!e137.len_mismatch);
    let e140 = mgr.resolve_yt_stream_entry(vid, "140").unwrap();
    assert!(e140.upgraded);
    assert!(!e140.len_mismatch);

    let e401 = mgr.resolve_yt_stream_entry(vid, "401").unwrap();
    assert!(e401.len_mismatch);
    assert!(!e401.can_refresh_on_403());
    assert!(mgr.has_len_mismatch_for_video(vid));
    assert!(!mgr.has_unupgraded_stream_for_video(vid));

    mgr.put_cached_raw(
        format!("yt:{vid}"),
        CachedRawVideo {
            item: json!({ "id": vid, "title": "Test 4K", "url": url }),
            duration: 210.0,
            formats: vec![ytdlp_137, ytdlp_140],
            direct_url: None,
            loudness_db: None,
            expires_at: None,
            cached_at: Instant::now(),
            from_ytdlp: true,
        },
    );

    let recovered = mgr.resolve_raw_video(&url, true, false).await.unwrap();
    assert!(recovered.from_ytdlp);
    assert!(mgr.resolve_yt_stream_entry(vid, "401").is_none());
    assert!(!mgr.has_len_mismatch_for_video(vid));
    assert!(mgr.resolve_yt_stream_entry(vid, "137").unwrap().upgraded);

    let _ = std::fs::remove_dir_all(&tmp);
}
