//! Managed in-process `libmpv` playback host for Playzi Desktop (P6 Prototype C).
//!
//! Strictly gated behind `PLAYZI_EXPERIMENTAL_LIBMPV=1` (opt-in) with automatic
//! fallback to the WebView2 player when `libmpv-2.dll` is unavailable.

use std::collections::HashMap;
use std::path::Path;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use playzi_core::player::libmpv::{
    LibmpvConfig, LibmpvEngine, LibmpvEvent, discover_libmpv_library, loopback_proxy,
};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use tauri::{AppHandle, Emitter, Manager};

use crate::runtime::AppRuntime;
use playzi_core::diagnostics::EngineCapabilities;
use playzi_core::player::libmpv::controls::{Adjustment, Output};

fn rust_audio_enabled() -> bool {
    cfg!(feature = "p7-audio")
        && std::env::var("PLAYZI_DEV").as_deref() == Ok("1")
        && std::env::var("PLAYZI_P7_AUDIO").as_deref() == Ok("1")
        && std::env::var_os("PLAYZI_P7_AUDIO_FILE").is_none()
        && std::env::var_os("PLAYZI_EXPERIMENTAL_LIBMPV_BENCH").is_none()
        && !is_experimental_libmpv_requested()
}

pub fn is_experimental_libmpv_requested() -> bool {
    std::env::var("PLAYZI_EXPERIMENTAL_LIBMPV")
        .map(|v| matches!(v.trim().to_ascii_lowercase().as_str(), "1" | "true" | "yes"))
        .unwrap_or(false)
}

pub fn diag_log(msg: &str) {
    let Ok(base) = std::env::var("PLAYZI_EXPERIMENTAL_LIBMPV_LOG") else {
        return;
    };
    let trimmed = base.trim();
    if trimmed.is_empty() {
        return;
    }
    let diag_path = format!("{trimmed}.host.log");
    if let Ok(mut f) = std::fs::OpenOptions::new()
        .create(true)
        .append(true)
        .open(&diag_path)
    {
        use std::io::Write;
        let ts = chrono::Local::now().format("%H:%M:%S%.3f");
        let _ = writeln!(f, "[{ts}] {msg}");
    }
}

pub fn is_experimental_libmpv_enabled(data_dir: Option<&Path>) -> bool {
    if !cfg!(windows) || !is_experimental_libmpv_requested() {
        return false;
    }
    let found = discover_libmpv_library(data_dir);
    diag_log(&format!(
        "is_experimental_libmpv_enabled data_dir={:?} found={:?}",
        data_dir, found
    ));
    found.is_some()
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LibmpvStatusPayload {
    pub engine_capabilities: EngineCapabilities,
    pub rust_audio: bool,
    pub requested: bool,
    pub available: bool,
    pub enabled: bool,
    pub library_path: Option<String>,
    pub active: bool,
    pub audio_only: bool,
}

#[derive(Debug, Clone, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LibmpvStatePayload {
    pub active: bool,
    pub audio_only: bool,
    pub paused: bool,
    pub buffering: bool,
    pub idle_active: bool,
    pub position_secs: f64,
    pub duration_secs: f64,
    pub volume: f64,
    pub muted: bool,
    pub speed: f64,
    pub width: i64,
    pub height: i64,
    pub hwdec: String,
    pub video_codec: String,
    pub audio_codec: String,
    pub dropped_frames: i64,
    pub demuxer_cache_duration: f64,
    pub eof: bool,
    pub error: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub audio_levels: Option<playzi_core::companion::NativeAudioLevels>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LibmpvLoadRequest {
    pub url: String,
    pub quality: Option<String>,
    pub audio_lang: Option<String>,
    #[serde(default)]
    pub audio_only: bool,
    #[serde(default)]
    pub force_refresh: bool,
    pub resume_time: Option<f64>,
    #[serde(default)]
    pub resume_paused: bool,
    pub resume_rate: Option<f64>,
    pub volume: Option<f64>,
    pub muted: Option<bool>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(tag = "action", rename_all = "camelCase")]
pub enum LibmpvControlCommand {
    Pause { paused: bool },
    TogglePause,
    Seek { seconds: f64 },
    SetVolume { volume: f64 },
    SetMute { muted: bool },
    SetSpeed { speed: f64 },
    Stop,
}

#[cfg(windows)]
mod win_child {
    use std::ffi::c_void;

    const WS_CHILD: u32 = 0x4000_0000;
    const WS_CLIPSIBLINGS: u32 = 0x0400_0000;
    const HWND_TOP: isize = 0;
    const HWND_BOTTOM: isize = 1;
    const SWP_NOACTIVATE: u32 = 0x0010;
    const SWP_SHOWWINDOW: u32 = 0x0040;
    const SWP_HIDEWINDOW: u32 = 0x0080;
    const SW_HIDE: i32 = 0;

    #[link(name = "user32")]
    unsafe extern "system" {
        fn CreateWindowExW(
            dw_ex_style: u32,
            lp_class_name: *const u16,
            lp_window_name: *const u16,
            dw_style: u32,
            x: i32,
            y: i32,
            n_width: i32,
            n_height: i32,
            h_wnd_parent: isize,
            h_menu: isize,
            h_instance: *mut c_void,
            lp_param: *mut c_void,
        ) -> isize;
        fn SetWindowPos(
            h_wnd: isize,
            h_wnd_insert_after: isize,
            x: i32,
            y: i32,
            cx: i32,
            cy: i32,
            u_flags: u32,
        ) -> i32;
        fn ShowWindow(h_wnd: isize, n_cmd_show: i32) -> i32;
        fn DestroyWindow(h_wnd: isize) -> i32;
    }

    fn insert_after_hwnd() -> isize {
        if std::env::var("PLAYZI_LIBMPV_ZORDER")
            .map(|v| v.trim().eq_ignore_ascii_case("bottom"))
            .unwrap_or(false)
        {
            HWND_BOTTOM
        } else {
            HWND_TOP
        }
    }

    pub fn create_child_hwnd(parent_hwnd: isize) -> Option<isize> {
        let class_name: Vec<u16> = "STATIC\0".encode_utf16().collect();
        let title: Vec<u16> = "PlayziLibmpvHost\0".encode_utf16().collect();
        let child = unsafe {
            CreateWindowExW(
                0,
                class_name.as_ptr(),
                title.as_ptr(),
                WS_CHILD | WS_CLIPSIBLINGS,
                0,
                0,
                1,
                1,
                parent_hwnd,
                0,
                std::ptr::null_mut(),
                std::ptr::null_mut(),
            )
        };
        if child == 0 {
            return None;
        }
        unsafe {
            let _ = SetWindowPos(
                child,
                insert_after_hwnd(),
                0,
                0,
                1,
                1,
                SWP_NOACTIVATE | SWP_HIDEWINDOW,
            );
        }
        Some(child)
    }

    pub fn set_child_bounds(child: isize, x: i32, y: i32, width: i32, height: i32, visible: bool) {
        unsafe {
            if !visible || width <= 0 || height <= 0 {
                let _ = ShowWindow(child, SW_HIDE);
            } else {
                let _ = SetWindowPos(
                    child,
                    insert_after_hwnd(),
                    x,
                    y,
                    width,
                    height,
                    SWP_NOACTIVATE | SWP_SHOWWINDOW,
                );
            }
        }
    }

    pub fn hide_child(child: isize) {
        unsafe {
            let _ = ShowWindow(child, SW_HIDE);
        }
    }

    pub fn destroy_child(child: isize) {
        unsafe {
            let _ = DestroyWindow(child);
        }
    }
}

#[cfg(not(windows))]
mod win_child {
    pub fn create_child_hwnd(_parent_hwnd: isize) -> Option<isize> {
        None
    }
    pub fn set_child_bounds(
        _child: isize,
        _x: i32,
        _y: i32,
        _width: i32,
        _height: i32,
        _visible: bool,
    ) {
    }
    pub fn hide_child(_child: isize) {}
    pub fn destroy_child(_child: isize) {}
}

#[path = "native_continuity.rs"]
mod continuity;

struct ActiveSession {
    prepared: Option<continuity::Prepared>,
    preload_epoch: u64,
    output: Arc<Mutex<Output>>,
    generation: u64,
    engine: Arc<LibmpvEngine>,
    audio_only: bool,
    stop_flag: Arc<AtomicBool>,
    pump_handle: Option<std::thread::JoinHandle<()>>,
}

impl ActiveSession {
    fn shutdown(mut self) {
        self.stop_flag.store(true, Ordering::SeqCst);
        let _ = self.engine.stop();
        let _ = self.engine.command(&["quit"]);
        if let Some(handle) = self.pump_handle.take() {
            let _ = handle.join();
        }
        drop(self.engine);
    }
}

#[derive(Default)]
struct HostInner {
    child_hwnd: Option<isize>,
    #[cfg(feature = "p7-audio")]
    rust: Option<crate::p7::Session>,
    session: Option<ActiveSession>,
    last_bounds: Option<(i32, i32, i32, i32, bool)>,
    load_generation: u64,
    proxy: Option<loopback_proxy::ProxyHandle>,
}

#[derive(Clone, Default)]
pub struct LibmpvHost {
    inner: Arc<Mutex<HostInner>>,
}

impl LibmpvHost {
    pub fn new() -> Self {
        Self::default()
    }

    pub fn status(&self, data_dir: &Path) -> LibmpvStatusPayload {
        let requested = is_experimental_libmpv_requested();
        let lib_path = discover_libmpv_library(Some(data_dir));
        let available = cfg!(windows) && lib_path.is_some();
        let guard = self.inner.lock().unwrap();
        let (active, audio_only) = match guard.session.as_ref() {
            #[cfg(feature = "p7-audio")]
            None if guard.rust.is_some() => (true, true),
            Some(s) => (true, s.audio_only),
            None => (false, false),
        };
        let engine_capabilities = match guard.session.as_ref() {
            Some(s) => s.output.lock().unwrap().capabilities(&s.engine, audio_only),
            None if active => EngineCapabilities::for_session("rust_audio", true),
            None if requested && available => EngineCapabilities::for_session("libmpv", false),
            None => EngineCapabilities::for_engine("webview"),
        };
        let payload = LibmpvStatusPayload {
            engine_capabilities,
            rust_audio: rust_audio_enabled(),
            requested,
            available,
            enabled: requested && available,
            library_path: lib_path.map(|p| p.to_string_lossy().into_owned()),
            active,
            audio_only,
        };
        diag_log(&format!("status active={active} enabled={}", payload.enabled));
        payload
    }

    pub fn scene_jpeg(&self) -> Result<Vec<u8>, String> {
        // mpv writes only the decoded video, never the desktop or the OSD.
        let dir = tempfile::tempdir().map_err(|e| e.to_string())?;
        let path = dir.path().join("frame.jpg");
        {
            let guard = self.inner.lock().map_err(|_| "Motor ocupado")?;
            let session = guard.session.as_ref()
                .filter(|s| !s.audio_only && s.generation == guard.load_generation)
                .ok_or("Sin vídeo activo")?;
            session.engine.command(&["screenshot-to-file", path.to_str().ok_or("Ruta no válida")?, "video"])
                .map_err(|e| e.to_string())?;
        }
        if std::fs::metadata(&path).map_err(|e| e.to_string())?.len() > 8_000_000 {
            return Err("Fotograma demasiado grande".into());
        }
        std::fs::read(path).map_err(|e| e.to_string())
    }

    pub fn panel(&self) -> Result<Value, String> {
        let guard = self.inner.lock().unwrap();
        let session = guard.session.as_ref().ok_or("Motor nativo inactivo")?;
        let mut panel = session.output.lock().unwrap().panel(&session.engine, session.audio_only);
        panel["generation"] = json!(session.generation);
        Ok(panel)
    }

    pub fn adjust(&self, generation:u64, action:Adjustment, dir:&Path) -> Result<Value,String> {
        let guard = self.inner.lock().unwrap();
        let s = guard.session.as_ref().filter(|s| s.generation == generation && generation == guard.load_generation)
            .ok_or("La pista cambió. Abre los controles de nuevo.")?;
        let mut out = s.output.lock().unwrap();
        let file = out.adjust(&s.engine, s.audio_only, action, dir)?;
        let mut panel = out.panel(&s.engine, s.audio_only);
        panel["generation"] = json!(generation);
        panel["file"] = json!(file);
        Ok(panel)
    }

    pub fn current_state(&self) -> Option<LibmpvStatePayload> {
        let guard = self.inner.lock().ok()?;
        let session = guard.session.as_ref()?;
        Some(build_state_payload(&session.engine, session.audio_only, false, None))
    }

    fn ensure_child_hwnd(&self, app: &AppHandle) -> Option<isize> {
        let mut guard = self.inner.lock().unwrap();
        if let Some(hwnd) = guard.child_hwnd {
            return Some(hwnd);
        }
        let parent_hwnd = app
            .get_webview_window("main")
            .and_then(|win| crate::media_controls::window_hwnd_isize(&win))?;
        let child = win_child::create_child_hwnd(parent_hwnd)?;
        guard.child_hwnd = Some(child);
        Some(child)
    }

    pub fn set_bounds(
        &self,
        app: &AppHandle,
        x: i32,
        y: i32,
        width: i32,
        height: i32,
        visible: bool,
    ) -> Result<(), String> {
        let clamped_w = width.max(0);
        let clamped_h = height.max(0);
        let effective_visible = visible && clamped_w > 0 && clamped_h > 0;

        let child = {
            let guard = self.inner.lock().unwrap();
            if guard.last_bounds == Some((x, y, clamped_w, clamped_h, effective_visible)) {
                return Ok(());
            }
            guard.child_hwnd
        };

        let child = match child {
            Some(c) => c,
            None if effective_visible => self
                .ensure_child_hwnd(app)
                .ok_or_else(|| "Unable to create Win32 child HWND for libmpv".to_string())?,
            None => return Ok(()),
        };

        win_child::set_child_bounds(child, x, y, clamped_w, clamped_h, effective_visible);
        let mut guard = self.inner.lock().unwrap();
        guard.last_bounds = Some((x, y, clamped_w, clamped_h, effective_visible));
        Ok(())
    }

    pub async fn load(
        &self,
        app: &AppHandle,
        runtime: &AppRuntime,
        req: LibmpvLoadRequest,
    ) -> Result<Value, String> {
        diag_log(&format!(
            "load() start url={} quality={:?} audio_only={}",
            req.url, req.quality, req.audio_only
        ));
        let data_dir = runtime.config.snapshot().data_dir.clone();
        let profile = std::env::var("PLAYZI_P8_VIDEO").unwrap_or_default();
        let fast = !req.audio_only && matches!(profile.as_str(), "fast" | "balanced");
        let compact = !req.audio_only && matches!(profile.as_str(), "compact" | "balanced");
        let rust = req.audio_only && rust_audio_enabled();
        if !rust && !is_experimental_libmpv_enabled(Some(&data_dir)) {
            return Err("libmpv experimental host is not enabled or libmpv-2.dll is missing".into());
        }

        let target_url = req.url.trim().to_string();
        if target_url.is_empty() {
            return Err("Missing stream URL".into());
        }

        let load_gen = {
            let mut guard = self.inner.lock().unwrap();
            #[cfg(feature = "p7-audio")]
            drop(guard.rust.take());
            guard.load_generation += 1;
            let generation = guard.load_generation;
            if let Some(s) = guard.session.as_mut() {
                if let Some(res) = s.adopt(runtime, &req, generation) {
                    return Ok(res);
                }
                s.cancel_prepared();
            }
            guard.load_generation
        };

        let info = runtime
            .player
            .resolve_stream_with_prefetch(
                &target_url,
                req.quality.as_deref(),
                req.audio_only,
                req.force_refresh,
                req.audio_lang.as_deref(),
                false,
            )
            .await
            .map_err(|e| e.to_string())?;

        // Check if a newer load superseded this one while resolving.
        {
            let guard = self.inner.lock().unwrap();
            if guard.load_generation != load_gen {
                return Err("superseded".into());
            }
        }

        let (mut primary_url, mut audio_url, mut headers, mode) =
            select_libmpv_sources(&info, req.audio_only)
                .ok_or_else(|| "No playable stream URL resolved for libmpv".to_string())?;

        // Route registered YouTube DASH streams through our local streaming loopback proxy
        // so c=IOS Range requirements and 60s yt-dlp upgrades work transparently in libmpv.
        let mut proxied = false;
        if let Some(vid) = playzi_core::youtube::extract_video_id(&target_url) {
            let primary_itag = if req.audio_only {
                info.audio.as_ref().map(|a| a.format_id.as_str())
            } else {
                info.video.as_ref().map(|v| v.format_id.as_str())
            };
            let audio_itag = if !req.audio_only && audio_url.is_some() {
                info.audio.as_ref().map(|a| a.format_id.as_str())
            } else {
                None
            };
            let primary_registered = primary_itag
                .filter(|id| !id.is_empty() && !is_hls_url(&primary_url))
                .is_some_and(|id| runtime.player.resolve_yt_stream_entry(&vid, id).is_some());
            let audio_registered = audio_itag
                .filter(|id| !id.is_empty() && audio_url.as_deref().is_some_and(|u| !is_hls_url(u)))
                .is_some_and(|id| runtime.player.resolve_yt_stream_entry(&vid, id).is_some());

            if primary_registered || audio_registered {
                let existing_proxy = { self.inner.lock().unwrap().proxy.clone() };
                let proxy = match existing_proxy {
                    Some(p) => p,
                    None => {
                        let started = loopback_proxy::start(runtime.player.clone()).await?;
                        let mut guard = self.inner.lock().unwrap();
                        guard.proxy.get_or_insert(started).clone()
                    }
                };
                if primary_registered && let Some(itag) = primary_itag {
                    primary_url = proxy.yt_stream_url(&vid, itag);
                    if fast { primary_url.push_str("&p8=1"); }
                    headers.clear();
                    proxied = true;
                }
                if audio_registered && let Some(itag) = audio_itag {
                    let mut url = proxy.yt_stream_url(&vid, itag);
                    if fast { url.push_str("&p8=1"); }
                    audio_url = Some(url);
                    proxied = true;
                }
            }
        }
        diag_log(&format!(
            "load() selected mode={} has_audio={} headers={} proxied={}",
            mode,
            audio_url.is_some(),
            headers.len(),
            proxied
        ));

        #[cfg(feature = "p7-audio")]
        if rust {
            if !proxied || !info.audio.as_ref().is_some_and(|a| a.format_id == "140") {
                return Err("P7 requires DASH AAC itag 140".into());
            }
            let wait = {
                let mut guard = self.inner.lock().unwrap();
                if guard.load_generation != load_gen { return Err("superseded".into()); }
                let (session, wait) = crate::p7::start(app.clone(), primary_url, req)?;
                guard.rust = Some(session);
                wait
            };
            let result = wait.await.unwrap_or_else(|_| Err("P7 worker stopped".into()));
            let mut guard = self.inner.lock().unwrap();
            if guard.load_generation != load_gen { return Err("superseded".into()); }
            if let Err(e) = result {
                guard.rust.take();
                return Err(e);
            }
            return Ok(json!({"info":info,"libmpv":{"active":true,"audioOnly":true,"mode":"rust-aac"}}));
        }

        let wid = if req.audio_only {
            None
        } else {
            let child = self
                .ensure_child_hwnd(app)
                .ok_or_else(|| "Failed to create Win32 child HWND for libmpv".to_string())?;
            Some(child as i64)
        };

        // Reuse existing engine only if mode (video vs audio_only) matches;
        // switching between video and audio_only tears down D3D11 to reclaim ~160 MiB GPU/RAM.
        let existing_to_drop: Option<ActiveSession>;
        let engine: Arc<LibmpvEngine>;
        {
            let mut guard = self.inner.lock().unwrap();
            if guard.load_generation != load_gen {
                return Err("superseded".into());
            }
            if req.audio_only
                && let Some(child) = guard.child_hwnd
            {
                win_child::hide_child(child);
                guard.last_bounds = None;
            }

            let can_reuse = guard
                .session
                .as_ref()
                .is_some_and(|s| s.audio_only == req.audio_only);
            if can_reuse {
                existing_to_drop = None;
                engine = guard.session.as_ref().unwrap().engine.clone();
            } else {
                existing_to_drop = guard.session.take();
                let lib_path = discover_libmpv_library(Some(&data_dir));
                let vo = std::env::var("PLAYZI_EXPERIMENTAL_LIBMPV_VO")
                    .ok()
                    .filter(|v| !v.trim().is_empty())
                    .unwrap_or_else(|| "gpu-next".to_string());
                let log_file = std::env::var("PLAYZI_EXPERIMENTAL_LIBMPV_LOG")
                    .ok()
                    .filter(|v| !v.trim().is_empty())
                    .map(std::path::PathBuf::from);
                let cfg = LibmpvConfig {
                    library_path: lib_path,
                    wid,
                    audio_only: req.audio_only,
                    vo,
                    hwdec: "auto-safe".to_string(),
                    compact_video: compact,
                    demuxer_max_bytes: if compact { "6MiB" } else { "24MiB" }.into(),
                    demuxer_max_back_bytes: if compact { "2MiB" } else { "8MiB" }.into(),
                    log_file,
                    initial_volume: req.volume.unwrap_or(100.0).clamp(0.0, 150.0),
                    keep_open: false,
                };
                let created = Arc::new(LibmpvEngine::new(&cfg).map_err(|e| e.to_string())?);
                let _ = created.set_property_string(
                    "stream-lavf-o",
                    "reconnect=1,reconnect_streamed=1,reconnect_delay_max=5",
                );
                let db = runtime.state.db().map_err(|e| e.to_string())?;
                let output = Arc::new(Mutex::new(Output::new(&created, db, cfg.initial_volume)));
                let pump_output = output.clone();
                let stop_flag = Arc::new(AtomicBool::new(false));
                let pump_engine = created.clone();
                let pump_stop = stop_flag.clone();
                let pump_app = app.clone();
                let pump_audio_only = req.audio_only;
                let pump_handle = std::thread::Builder::new()
                    .name("playzi-libmpv-events".into())
                    .spawn(move || {
                        run_event_pump(pump_app, pump_engine, pump_audio_only, pump_stop, pump_output);
                    })
                    .ok();
                guard.session = Some(ActiveSession {
                    output,
                    prepared: None,
                    preload_epoch: 0,
                    generation: load_gen,
                    engine: created.clone(),
                    audio_only: req.audio_only,
                    stop_flag,
                    pump_handle,
                });
                engine = created;
            }
        }

        if let Some(old) = existing_to_drop {
            tokio::task::spawn_blocking(move || old.shutdown())
                .await
                .ok();
        }

        // Keep the live device gain across tracks. A global WebView value may be louder.
        let mut guard = self.inner.lock().unwrap();
        if guard.load_generation != load_gen { return Err("superseded".into()); }
        let session = guard.session.as_mut().ok_or("superseded")?;
        session.generation = load_gen;
        let caps = session.output.lock().unwrap().capabilities(&engine, req.audio_only);
        if let Some(muted) = req.muted {
            let _ = engine.set_mute(muted);
        }
        if let Some(rate) = req.resume_rate.filter(|r| r.is_finite() && *r > 0.0) {
            let _ = engine.set_speed(rate);
        } else {
            let _ = engine.set_speed(1.0);
        }
        if let Some(resume) = req.resume_time.filter(|t| t.is_finite() && *t > 0.5) {
            let _ = engine.set_property_string("start", &format!("{resume:.3}"));
        } else {
            let _ = engine.set_property_string("start", "none");
        }
        let _ = engine.set_pause(req.resume_paused);

        engine
            .load_url(&primary_url, audio_url.as_deref(), &headers)
            .map_err(|e| e.to_string())?;

        drop(guard);
        runtime.player.log_web_player(
            "libmpv",
            "load",
            &format!(
                "mode={mode} audio_only={} separate_audio={} q={} resume={:.1}",
                req.audio_only,
                audio_url.is_some(),
                info.quality,
                req.resume_time.unwrap_or(0.0)
            ),
        );

        let info_value = serde_json::to_value(&info).map_err(|e| e.to_string())?;
        Ok(json!({
            "info": info_value,
            "libmpv": {
                "active": true,
                "audioOnly": req.audio_only,
                "generation": load_gen,
                "engineCapabilities": caps,
                "mode": mode,
                "separateAudio": audio_url.is_some(),
            }
        }))
    }

    pub fn control(&self, cmd: LibmpvControlCommand) -> Result<LibmpvStatePayload, String> {
        if matches!(cmd, LibmpvControlCommand::Stop) {
            self.stop();
            return Ok(LibmpvStatePayload::default());
        }
        #[cfg(feature = "p7-audio")]
        if let Some(session) = self.inner.lock().unwrap().rust.as_ref() {
            return session.control(cmd);
        }
        let (engine, audio_only, output) = {
            let guard = self.inner.lock().unwrap();
            let Some(session) = guard.session.as_ref() else {
                return Ok(LibmpvStatePayload::default());
            };
            (session.engine.clone(), session.audio_only, session.output.clone())
        };

        match cmd {
            LibmpvControlCommand::Pause { paused } => {
                engine.set_pause(paused).map_err(|e| e.to_string())?;
            }
            LibmpvControlCommand::TogglePause => {
                let paused = engine.get_property_bool("pause").unwrap_or(false);
                engine.set_pause(!paused).map_err(|e| e.to_string())?;
            }
            LibmpvControlCommand::Seek { seconds } => {
                engine.seek_absolute(seconds).map_err(|e| e.to_string())?;
            }
            LibmpvControlCommand::SetVolume { volume } => {
                output.lock().unwrap().volume(&engine, volume)?;
            }
            LibmpvControlCommand::SetMute { muted } => {
                engine.set_mute(muted).map_err(|e| e.to_string())?;
            }
            LibmpvControlCommand::SetSpeed { speed } => {
                engine.set_speed(speed).map_err(|e| e.to_string())?;
            }
            LibmpvControlCommand::Stop => unreachable!(),
        }

        Ok(build_state_payload(&engine, audio_only, false, None))
    }

    pub fn stop(&self) {
        let old_session = {
            let mut guard = self.inner.lock().unwrap();
            #[cfg(feature = "p7-audio")]
            drop(guard.rust.take());
            guard.load_generation += 1;
            if let Some(child) = guard.child_hwnd {
                win_child::hide_child(child);
                guard.last_bounds = None;
            }
            guard.session.take()
        };
        if let Some(session) = old_session {
            session.shutdown();
        }
    }

    pub fn shutdown(&self) {
        self.stop();
        let child = {
            let mut guard = self.inner.lock().unwrap();
            guard.child_hwnd.take()
        };
        if let Some(hwnd) = child {
            win_child::destroy_child(hwnd);
        }
    }
}

fn select_libmpv_sources(
    info: &playzi_core::player::ResolvedStreamInfo,
    audio_only: bool,
) -> Option<(String, Option<String>, HashMap<String, String>, &'static str)> {
    if audio_only {
        if let Some(audio) = info.audio.as_ref().filter(|a| !a.url.trim().is_empty()) {
            let mode = if is_hls_url(&audio.url) { "hls" } else { "dash-audio" };
            return Some((audio.url.clone(), None, audio.http_headers.clone(), mode));
        }
        if let Some(hls) = info.hls_audio.as_ref().filter(|a| !a.url.trim().is_empty()) {
            return Some((hls.url.clone(), None, hls.http_headers.clone(), "hls"));
        }
        let url = info.stream_url.as_ref()?.trim().to_string();
        if url.is_empty() {
            return None;
        }
        let mode = if is_hls_url(&url) { "hls" } else { "direct" };
        return Some((url, None, HashMap::new(), mode));
    }

    let video_url = info
        .video
        .as_ref()
        .map(|v| v.url.trim().to_string())
        .filter(|u| !u.is_empty())
        .or_else(|| {
            info.stream_url
                .as_ref()
                .map(|s| s.trim().to_string())
                .filter(|u| !u.is_empty())
        })?;

    let mut headers = info
        .video
        .as_ref()
        .map(|v| v.http_headers.clone())
        .unwrap_or_default();

    let video_has_audio = info
        .video
        .as_ref()
        .is_some_and(|v| !v.acodec.is_empty() && !v.acodec.eq_ignore_ascii_case("none"));

    if video_has_audio {
        let mode = if is_hls_url(&video_url) { "hls" } else { "direct" };
        return Some((video_url, None, headers, mode));
    }

    let is_hls = is_hls_url(&video_url);
    let separate_audio = if is_hls {
        info.hls_audio
            .as_ref()
            .filter(|a| !a.url.trim().is_empty())
            .or_else(|| info.audio.as_ref().filter(|a| !a.url.trim().is_empty()))
    } else {
        info.audio
            .as_ref()
            .filter(|a| !a.url.trim().is_empty())
            .or_else(|| info.hls_audio.as_ref().filter(|a| !a.url.trim().is_empty()))
    };

    if let Some(aud) = separate_audio {
        for (k, v) in &aud.http_headers {
            headers.entry(k.clone()).or_insert_with(|| v.clone());
        }
        let mode = if is_hls { "hls" } else { "dash" };
        return Some((video_url, Some(aud.url.clone()), headers, mode));
    }

    let mode = if is_hls { "hls" } else { "direct" };
    Some((video_url, None, headers, mode))
}

fn is_hls_url(url: &str) -> bool {
    url.contains(".m3u8") || url.contains("hls_playlist") || url.contains("/manifest/hls")
}

fn build_state_payload(
    engine: &LibmpvEngine,
    audio_only: bool,
    eof: bool,
    error: Option<String>,
) -> LibmpvStatePayload {
    let snap = engine.snapshot();
    let muted = engine.get_property_bool("mute").unwrap_or(false);
    let volume = engine.get_property_f64("volume").unwrap_or(100.0);
    let audio_levels = if !snap.paused && !snap.idle_active && !muted && volume > 0.0 {
        engine
            .get_property_string("af-metadata/astats")
            .and_then(|raw| playzi_core::companion::parse_mpv_astats_rms_db(&raw))
    } else {
        None
    };
    LibmpvStatePayload {
        active: true,
        audio_only,
        paused: snap.paused,
        buffering: engine.get_property_bool("paused-for-cache").unwrap_or(false),
        idle_active: snap.idle_active,
        position_secs: snap.position_secs,
        duration_secs: snap.duration_secs,
        volume,
        muted,
        speed: engine.get_property_f64("speed").unwrap_or(1.0),
        width: snap.width,
        height: snap.height,
        hwdec: snap.hwdec_current,
        video_codec: snap.video_codec,
        audio_codec: snap.audio_codec,
        dropped_frames: if audio_only { 0 } else { engine.get_property_i64("frame-drop-count").unwrap_or(-1) },
        demuxer_cache_duration: snap.demuxer_cache_duration,
        eof,
        error,
        audio_levels,
    }
}

fn run_event_pump(
    app: AppHandle,
    engine: Arc<LibmpvEngine>,
    audio_only: bool,
    stop_flag: Arc<AtomicBool>,
    output: Arc<Mutex<Output>>,
) {
    let mut last_device_check = Instant::now();
    let mut last_emit = Instant::now() - Duration::from_secs(1);
    while !stop_flag.load(Ordering::SeqCst) {
        let ev = engine.poll_event(0.25);
        // MPV_EVENT_AUDIO_RECONFIG (client.h), with a fallback for backends
        // which do not report hot-plug events for an explicit device.
        if matches!(ev, LibmpvEvent::Other(18)) || last_device_check.elapsed() >= Duration::from_secs(1) {
            if let Ok(mut out) = output.try_lock() { out.check_disconnect(&engine); }
            last_device_check = Instant::now();
        }
        match ev {
            LibmpvEvent::Shutdown => break,
            LibmpvEvent::EndFile { reason, error } => {
                // MPV_END_FILE_REASON_EOF == 0, MPV_END_FILE_REASON_ERROR == 4
                let is_eof = reason == 0;
                let err_msg = if reason == 4 || error < 0 {
                    Some(format!("libmpv playback error (reason={reason}, code={error})"))
                } else {
                    None
                };
                if is_eof || err_msg.is_some() {
                    let payload = build_state_payload(&engine, audio_only, is_eof, err_msg);
                    // The visible WebView and the tray must never both own this EOF.
                    let autonomous = !crate::session_controller::is_main_webview_alive(&app);
                    let mut event = json!(payload);
                    event["autonomous"] = json!(autonomous);
                    let _ = app.emit_to("main", "libmpv-state", &event);
                    if autonomous {
                        crate::session_controller::handle_background_state(&app, &payload);
                    }
                    last_emit = Instant::now();
                }
            }
            LibmpvEvent::FileLoaded | LibmpvEvent::PlaybackRestart => {
                let payload = build_state_payload(&engine, audio_only, false, None);
                let _ = app.emit_to("main", "libmpv-state", &payload);
                crate::session_controller::handle_libmpv_state_side_effects(&app, &payload);
                last_emit = Instant::now();
            }
            LibmpvEvent::StartFile | LibmpvEvent::None | LibmpvEvent::Other(_) => {
                if last_emit.elapsed() >= Duration::from_millis(250) {
                    let payload = build_state_payload(&engine, audio_only, false, None);
                    let _ = app.emit_to("main", "libmpv-state", &payload);
                    crate::session_controller::handle_libmpv_state_side_effects(&app, &payload);
                    last_emit = Instant::now();
                }
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use playzi_core::player::{ResolvedStreamInfo, StreamFormat};

    #[test]
    fn selects_dash_video_plus_separate_audio_and_merges_headers() {
        let mut v_headers = HashMap::new();
        v_headers.insert("User-Agent".into(), "UA-Video".into());
        let mut a_headers = HashMap::new();
        a_headers.insert("Referer".into(), "https://www.youtube.com/".into());

        let info = ResolvedStreamInfo {
            item: json!({}),
            duration: 180.0,
            quality: "1080p".into(),
            stream_url: Some("https://cdn.example/video.mp4".into()),
            video: Some(StreamFormat {
                url: "https://cdn.example/video.mp4".into(),
                vcodec: "avc1".into(),
                acodec: "none".into(),
                http_headers: v_headers,
                ..Default::default()
            }),
            audio: Some(StreamFormat {
                url: "https://cdn.example/audio.m4a".into(),
                vcodec: "none".into(),
                acodec: "mp4a".into(),
                http_headers: a_headers,
                ..Default::default()
            }),
            hls_audio: None,
            audio_tracks: vec![],
            available_qualities: vec![],
            loudness_db: None,
            expires_at: None,
        };

        let (v, a, hdrs, mode) = select_libmpv_sources(&info, false).expect("sources");
        assert_eq!(v, "https://cdn.example/video.mp4");
        assert_eq!(a.as_deref(), Some("https://cdn.example/audio.m4a"));
        assert_eq!(mode, "dash");
        assert_eq!(hdrs.get("User-Agent").map(String::as_str), Some("UA-Video"));
        assert_eq!(
            hdrs.get("Referer").map(String::as_str),
            Some("https://www.youtube.com/")
        );

        let (ao_url, ao_sep, _, ao_mode) = select_libmpv_sources(&info, true).expect("audio-only");
        assert_eq!(ao_url, "https://cdn.example/audio.m4a");
        assert!(ao_sep.is_none());
        assert_eq!(ao_mode, "dash-audio");
    }
}
