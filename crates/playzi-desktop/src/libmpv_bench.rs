//! Gated P6 prototype C harness: embeds `libmpv-2.dll` inside `playzi-desktop`
//! when `PLAYZI_EXPERIMENTAL_LIBMPV_BENCH` is set (`video` or `audio`).
//!
//! No-op during normal Playzi operation.

use tauri::App;

#[cfg(windows)]
mod win_embed {
    use std::collections::HashMap;
    use std::ffi::c_void;
    use std::path::PathBuf;
    use std::time::{Duration, Instant};

    use playzi_core::player::libmpv::{LibmpvConfig, LibmpvEngine, LibmpvEvent};
    use tauri::{App, Manager};

    use crate::media_controls;

    const WS_CHILD: u32 = 0x4000_0000;
    const WS_VISIBLE: u32 = 0x1000_0000;
    const WS_CLIPSIBLINGS: u32 = 0x0400_0000;
    const SWP_NOACTIVATE: u32 = 0x0010;
    const SWP_SHOWWINDOW: u32 = 0x0040;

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
    }

    fn create_child_host_hwnd(parent_hwnd: isize) -> Option<isize> {
        let class_name: Vec<u16> = "STATIC\0".encode_utf16().collect();
        let title: Vec<u16> = "PlayziLibmpvHost\0".encode_utf16().collect();
        let child = unsafe {
            CreateWindowExW(
                0,
                class_name.as_ptr(),
                title.as_ptr(),
                WS_CHILD | WS_VISIBLE | WS_CLIPSIBLINGS,
                280,
                96,
                854,
                480,
                parent_hwnd,
                0,
                std::ptr::null_mut(),
                std::ptr::null_mut(),
            )
        };
        if child == 0 {
            return None;
        }
        // Place at top of sibling Z-order so D3D11 swapchain is actively composited.
        unsafe {
            let _ = SetWindowPos(child, 0, 280, 96, 854, 480, SWP_NOACTIVATE | SWP_SHOWWINDOW);
        }
        Some(child)
    }

    pub(super) fn maybe_start(app: &App) {
        let Ok(mode_raw) = std::env::var("PLAYZI_EXPERIMENTAL_LIBMPV_BENCH") else {
            return;
        };
        let mode = mode_raw.trim().to_ascii_lowercase();
        if mode != "video" && mode != "audio" {
            return;
        }
        let target = std::env::var("PLAYZI_EXPERIMENTAL_LIBMPV_TARGET")
            .unwrap_or_default()
            .trim()
            .to_string();
        if target.is_empty() {
            eprintln!("[libmpv-bench] PLAYZI_EXPERIMENTAL_LIBMPV_TARGET is empty; skipping");
            return;
        }
        let vo = std::env::var("PLAYZI_EXPERIMENTAL_LIBMPV_VO")
            .ok()
            .filter(|v| !v.trim().is_empty())
            .unwrap_or_else(|| "gpu-next".to_string());
        let log_file = std::env::var("PLAYZI_EXPERIMENTAL_LIBMPV_LOG")
            .ok()
            .filter(|v| !v.trim().is_empty())
            .map(PathBuf::from);
        let audio_only = mode == "audio";
        #[cfg(feature = "ui-bench")]
        let combined = {
            let root = app.state::<crate::runtime::AppRuntime>().root_dir.clone();
            (root.ends_with("target/benchmarks/ui-profile")
                && std::env::var("PLAYZI_DEV").as_deref() == Ok("1")
                && std::env::var("PLAYZI_UI_BENCH").as_deref() == Ok("combined"))
                .then(|| (app.handle().clone(), root.join("floating.flag")))
        };

        let wid = if audio_only {
            None
        } else {
            app.get_webview_window("main")
                .and_then(|win| media_controls::window_hwnd_isize(&win))
                .and_then(create_child_host_hwnd)
                .map(|h| h as i64)
        };
        #[cfg(feature = "ui-bench")]
        if combined.is_some() && let Some(hwnd) = wid {
            // Leave the embedded model unobstructed on the left.
            unsafe { SetWindowPos(hwnd as isize, 0, 760, 180, 480, 270, SWP_NOACTIVATE | SWP_SHOWWINDOW); }
        }

        std::thread::Builder::new()
            .name("playzi-libmpv-bench".into())
            .spawn(move || {
                // Allow main WebView2 UI to finish initial render before starting playback.
                std::thread::sleep(Duration::from_secs(3));
                let cfg = LibmpvConfig {
                    wid,
                    audio_only,
                    vo: vo.clone(),
                    log_file,
                    initial_volume: 10.0,
                    ..Default::default()
                };
                let engine = match LibmpvEngine::new(&cfg) {
                    Ok(e) => e,
                    Err(err) => {
                        eprintln!("[libmpv-bench] init failed: {err}");
                        return;
                    }
                };
                let _ = engine.set_property_string("loop-file", "inf");
                if let Err(err) = engine.load_url(&target, None, &HashMap::new()) {
                    eprintln!("[libmpv-bench] load_url failed: {err}");
                    return;
                }
                eprintln!(
                    "[libmpv-bench] started mode={mode} vo={} wid={wid:?}",
                    if audio_only { "null" } else { &vo }
                );
                let mut last_log = Instant::now() - Duration::from_secs(15);
                #[cfg(feature = "ui-bench")]
                let mut last_ui = Instant::now();
                loop {
                    match engine.poll_event(0.5) {
                        LibmpvEvent::Shutdown => break,
                        _ => {}
                    }
                    #[cfg(feature = "ui-bench")]
                    if let Some((handle, flag)) = &combined
                        && last_ui.elapsed() >= Duration::from_millis(500)
                    {
                        use tauri::Emitter;
                        last_ui = Instant::now();
                        let s = engine.snapshot();
                        let _ = handle.emit_to("main", "ui-bench-media", (
                            audio_only, s.position_secs, s.duration_secs, s.paused || s.idle_active,
                            s.width, s.height, flag.is_file(), s.hwdec_current,
                        ));
                    }
                    if last_log.elapsed() >= Duration::from_secs(10) {
                        last_log = Instant::now();
                        let s = engine.snapshot();
                        #[cfg(feature = "ui-bench")]
                        if combined.is_some() && !audio_only && s.vo_configured {
                            eprintln!(
                                "[video-quality] decoder={:?} output={:?} late={:?}",
                                engine.get_property_i64("decoder-frame-drop-count"),
                                engine.get_property_i64("frame-drop-count"),
                                engine.get_property_i64("mistimed-frame-count"),
                            );
                        }
                        eprintln!(
                            "[libmpv-bench] t={:.1}/{:.1}s hwdec={} vo={} vcodec={} acodec={} res={}x{}",
                            s.position_secs,
                            s.duration_secs,
                            if s.hwdec_current.is_empty() { "-" } else { &s.hwdec_current },
                            s.vo_configured,
                            if s.video_codec.is_empty() { "-" } else { &s.video_codec },
                            if s.audio_codec.is_empty() { "-" } else { &s.audio_codec },
                            s.width,
                            s.height,
                        );
                    }
                }
            })
            .ok();
    }
}

pub fn maybe_start(app: &App) {
    #[cfg(windows)]
    win_embed::maybe_start(app);
    #[cfg(not(windows))]
    let _ = app;
}
