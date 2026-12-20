//! Standalone Stage 1 probe for Playzi's dynamic-FFI `libmpv` prototype.
//!
//! Usage:
//!   cargo run --release --example libmpv_probe -- --target <url-or-file> [--quality 1080p] [--audio-only] [--vo gpu] [--duration 45]

use std::collections::HashMap;
use std::path::PathBuf;
use std::time::{Duration, Instant};

use playzi_core::config::ConfigStore;
use playzi_core::player::PlayerManager;
use playzi_core::player::libmpv::{LibmpvConfig, LibmpvEngine, LibmpvEvent};
use playzi_core::state::StateStore;
use playzi_core::youtube::is_youtube_url;

struct Args {
    target: String,
    quality: String,
    audio_only: bool,
    vo: String,
    hwdec: String,
    cache: String,
    back_cache: String,
    duration_secs: u64,
    dll: Option<PathBuf>,
    log: Option<PathBuf>,
    volume: f64,
    test_controls: bool,
}

fn parse_args() -> Args {
    let mut args = Args {
        target: String::new(),
        quality: "1080p".into(),
        audio_only: false,
        vo: "gpu".into(),
        hwdec: "auto-safe".into(),
        cache: "24MiB".into(),
        back_cache: "8MiB".into(),
        duration_secs: 45,
        dll: None,
        log: None,
        volume: 20.0,
        test_controls: false,
    };

    let mut it = std::env::args().skip(1);
    while let Some(arg) = it.next() {
        match arg.as_str() {
            "--target" => args.target = it.next().unwrap_or_default(),
            "--quality" => args.quality = it.next().unwrap_or_else(|| "1080p".into()),
            "--audio-only" => args.audio_only = true,
            "--vo" => args.vo = it.next().unwrap_or_else(|| "gpu".into()),
            "--hwdec" => args.hwdec = it.next().unwrap_or_else(|| "auto-safe".into()),
            "--cache" => args.cache = it.next().unwrap_or_else(|| "24MiB".into()),
            "--back-cache" => args.back_cache = it.next().unwrap_or_else(|| "8MiB".into()),
            "--duration" => {
                args.duration_secs = it.next().and_then(|v| v.parse().ok()).unwrap_or(45)
            }
            "--dll" => args.dll = it.next().map(PathBuf::from),
            "--log" => args.log = it.next().map(PathBuf::from),
            "--volume" => args.volume = it.next().and_then(|v| v.parse().ok()).unwrap_or(20.0),
            "--test-controls" => args.test_controls = true,
            _ => {}
        }
    }
    args
}

#[tokio::main]
async fn main() -> Result<(), Box<dyn std::error::Error>> {
    let args = parse_args();
    if args.target.trim().is_empty() {
        eprintln!("Missing --target <url-or-file>");
        std::process::exit(2);
    }

    let dll_path = args.dll.or_else(|| {
        let candidate = PathBuf::from(env!("CARGO_MANIFEST_DIR"))
            .join("..")
            .join("..")
            .join("target")
            .join("libmpv")
            .join("libmpv-2.dll");
        candidate.is_file().then_some(candidate)
    });

    let (primary_url, audio_url, headers) = if is_youtube_url(&args.target) {
        let tmp_dir = std::env::temp_dir().join("playzi-libmpv-probe");
        std::fs::create_dir_all(&tmp_dir)?;
        let config = ConfigStore::load_from_root(&tmp_dir);
        let state = StateStore::new(tmp_dir.join("probe.db"));
        let manager = PlayerManager::new(state, config);
        let t0 = Instant::now();
        let resolved = manager
            .resolve_stream(&args.target, Some(&args.quality), args.audio_only)
            .await?;
        eprintln!(
            "[probe] resolved in {:.2}s (quality={}, audio_only={}, has_video={}, has_audio={}, has_stream_url={})",
            t0.elapsed().as_secs_f64(),
            resolved.quality,
            args.audio_only,
            resolved.video.is_some(),
            resolved.audio.is_some(),
            resolved.stream_url.is_some()
        );
        if args.audio_only {
            let audio = resolved
                .audio
                .as_ref()
                .or(resolved.hls_audio.as_ref())
                .ok_or("no audio format resolved")?;
            (audio.url.clone(), None, audio.http_headers.clone())
        } else if let Some(video) = resolved.video.as_ref() {
            let audio_u = resolved.audio.as_ref().map(|a| a.url.clone());
            (video.url.clone(), audio_u, video.http_headers.clone())
        } else if let Some(stream_url) = resolved.stream_url.as_ref() {
            (stream_url.clone(), None, HashMap::new())
        } else {
            return Err("resolver returned no playable URL".into());
        }
    } else {
        (args.target.clone(), None, HashMap::new())
    };

    let cfg = LibmpvConfig {
        library_path: dll_path,
        audio_only: args.audio_only,
        vo: args.vo.clone(),
        hwdec: args.hwdec.clone(),
        demuxer_max_bytes: args.cache.clone(),
        demuxer_max_back_bytes: args.back_cache.clone(),
        log_file: args.log.clone(),
        initial_volume: args.volume,
        ..Default::default()
    };

    let engine = LibmpvEngine::new(&cfg)?;
    eprintln!(
        "[probe] libmpv initialized (api=0x{:x}, vo={}, hwdec={}, audio_only={}, cache={}/{}, pid={})",
        engine.api_version(),
        if args.audio_only { "null" } else { &args.vo },
        args.hwdec,
        args.audio_only,
        args.cache,
        args.back_cache,
        std::process::id()
    );

    engine.load_url(&primary_url, audio_url.as_deref(), &headers)?;

    let start = Instant::now();
    let deadline = Duration::from_secs(args.duration_secs);
    let mut last_log = Instant::now() - Duration::from_secs(10);
    let mut controls_tested = false;

    while start.elapsed() < deadline {
        match engine.poll_event(0.25) {
            LibmpvEvent::FileLoaded => {
                eprintln!("[probe] event=file-loaded at {:.2}s", start.elapsed().as_secs_f64());
            }
            LibmpvEvent::PlaybackRestart => {
                eprintln!(
                    "[probe] event=playback-restart at {:.2}s",
                    start.elapsed().as_secs_f64()
                );
            }
            LibmpvEvent::EndFile { reason, error } => {
                eprintln!(
                    "[probe] event=end-file reason={reason} error={error} at {:.2}s",
                    start.elapsed().as_secs_f64()
                );
                break;
            }
            LibmpvEvent::Shutdown => {
                eprintln!("[probe] event=shutdown");
                break;
            }
            _ => {}
        }

        if args.test_controls && !controls_tested && start.elapsed() >= Duration::from_secs(8) {
            controls_tested = true;
            let before = engine.snapshot().position_secs;
            engine.set_pause(true)?;
            std::thread::sleep(Duration::from_millis(600));
            let paused_state = engine.snapshot().paused;
            engine.set_pause(false)?;
            engine.seek_absolute(before + 10.0)?;
            engine.set_volume(15.0)?;
            engine.set_mute(true)?;
            engine.set_mute(false)?;
            eprintln!(
                "[probe] controls-check: paused_ok={paused_state}, seek_from={before:.2}s -> {:.2}s",
                before + 10.0
            );
        }

        if last_log.elapsed() >= Duration::from_secs(5) {
            last_log = Instant::now();
            let s = engine.snapshot();
            eprintln!(
                "[probe] t={:.1}/{:.1}s paused={} hwdec={} vo={} vcodec={} acodec={} res={}x{} cache={:.1}s/{:.1}MiB",
                s.position_secs,
                s.duration_secs,
                s.paused,
                if s.hwdec_current.is_empty() { "-" } else { &s.hwdec_current },
                s.vo_configured,
                if s.video_codec.is_empty() { "-" } else { &s.video_codec },
                if s.audio_codec.is_empty() { "-" } else { &s.audio_codec },
                s.width,
                s.height,
                s.demuxer_cache_duration,
                (s.demuxer_cache_bytes as f64) / (1024.0 * 1024.0)
            );
        }
    }

    let _ = engine.stop();
    drop(engine);
    eprintln!("[probe] clean teardown complete");
    Ok(())
}
