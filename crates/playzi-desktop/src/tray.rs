use std::sync::Mutex;
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::Duration;

use playzi_core::player::PlayerControlCommand;
use tauri::menu::{Menu, MenuItem, PredefinedMenuItem};
use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};
use tauri::{App, AppHandle, Emitter, LogicalSize, Manager, PhysicalPosition, PhysicalSize, Size};
use tauri_plugin_global_shortcut::{Code, GlobalShortcutExt, Modifiers, Shortcut, ShortcutState};

use crate::runtime::AppRuntime;

static FORCE_QUIT: AtomicBool = AtomicBool::new(false);
static CLOSING: AtomicBool = AtomicBool::new(false);

pub fn is_force_quitting() -> bool {
    FORCE_QUIT.load(Ordering::SeqCst)
}

pub fn request_graceful_quit(app_handle: AppHandle) {
    FORCE_QUIT.store(true, Ordering::SeqCst);
    if CLOSING.swap(true, Ordering::SeqCst) {
        return;
    }
    tauri::async_runtime::spawn(async move {
        let runtime = app_handle.state::<AppRuntime>().inner().clone();
        let libmpv_host = app_handle.state::<crate::libmpv_host::LibmpvHost>().inner().clone();
        runtime.persist_session_snapshot();
        let _ = tokio::time::timeout(Duration::from_secs(3), async {
            let _ = tokio::task::spawn_blocking(move || libmpv_host.shutdown()).await;
            runtime.player.shutdown().await;
            runtime.discord.shutdown().await;
            runtime.party.leave_or_stop().await;
            runtime.social.shutdown_notify().await;
        })
        .await;
        app_handle.exit(0);
    });
}

pub fn notify_tray_visibility(app: &AppHandle, hidden_in_tray: bool) {
    TRAY_WEBVIEW_RUNNING.store(false, Ordering::SeqCst);
    TRAY_GENERATION.fetch_add(1, Ordering::SeqCst);
    let _ = app.emit(
        "tray-visibility-changed",
        serde_json::json!({ "hidden": hidden_in_tray }),
    );
}

// Minimizing the HWND does not reliably hide the child WebView2. Keep its
// event loop alive for playback, IPC and the floating companion.
#[cfg(windows)]
pub fn track_main_minimization(win: &tauri::WebviewWindow) {
    use webview2_com::Microsoft::Web::WebView2::Win32::{
        COREWEBVIEW2_MEMORY_USAGE_TARGET_LEVEL_LOW,
        COREWEBVIEW2_MEMORY_USAGE_TARGET_LEVEL_NORMAL, ICoreWebView2_19,
    };
    use windows_core::Interface;

    let app = win.app_handle().clone();
    let was_minimized = AtomicBool::new(false);
    win.on_window_event(move |event| {
        if !matches!(event, tauri::WindowEvent::Resized(_)) {
            return;
        }
        let Some(main) = app.get_webview_window("main") else { return };
        let Ok(minimized) = main.is_minimized() else { return };
        if was_minimized.swap(minimized, Ordering::Relaxed) == minimized {
            return;
        }
        let visible = !minimized && main.is_visible().unwrap_or(true);
        let _ = main.with_webview(move |wv| unsafe {
            let controller = wv.controller();
            let _ = controller.SetIsVisible(visible);
            if let Ok(core) = controller.CoreWebView2()
                && let Ok(memory) = core.cast::<ICoreWebView2_19>()
            {
                let target = if minimized {
                    COREWEBVIEW2_MEMORY_USAGE_TARGET_LEVEL_LOW
                } else {
                    COREWEBVIEW2_MEMORY_USAGE_TARGET_LEVEL_NORMAL
                };
                let _ = memory.SetMemoryUsageTargetLevel(target);
            }
        });
    });
}

#[cfg(windows)]
pub fn suspend_main_webview(win: &tauri::WebviewWindow) {
    use webview2_com::Microsoft::Web::WebView2::Win32::ICoreWebView2_3;
    use webview2_com::TrySuspendCompletedHandler;
    use windows_core::Interface;

    let _ = win.with_webview(|wv| unsafe {
        let controller = wv.controller();
        let _ = controller.SetIsVisible(false);
        if let Ok(core) = controller.CoreWebView2()
            && let Ok(core3) = core.cast::<ICoreWebView2_3>()
        {
            let handler = TrySuspendCompletedHandler::create(Box::new(|_, _| Ok(())));
            let _ = core3.TrySuspend(&handler);
        }
    });
}

#[cfg(not(windows))]
pub fn suspend_main_webview(_win: &tauri::WebviewWindow) {}

#[cfg(windows)]
pub fn resume_main_webview(win: &tauri::WebviewWindow) {
    use webview2_com::Microsoft::Web::WebView2::Win32::ICoreWebView2_3;
    use windows_core::Interface;

    let _ = win.with_webview(|wv| unsafe {
        let controller = wv.controller();
        let _ = controller.SetIsVisible(true);
        if let Ok(core) = controller.CoreWebView2()
            && let Ok(core3) = core.cast::<ICoreWebView2_3>()
        {
            let _ = core3.Resume();
        }
    });
}

#[cfg(not(windows))]
pub fn resume_main_webview(_win: &tauri::WebviewWindow) {}

// A late reply from an earlier hide must never suspend a restored window.
static TRAY_WEBVIEW_RUNNING: AtomicBool = AtomicBool::new(false);

pub fn tray_webview_running() -> bool {
    TRAY_WEBVIEW_RUNNING.load(Ordering::SeqCst)
}

static TRAY_GENERATION: std::sync::atomic::AtomicU32 = std::sync::atomic::AtomicU32::new(0);

pub fn hide_or_hibernate_main_window(app: &AppHandle) {
    let Some(win) = app.get_webview_window("main") else { return };
    if win.hide().is_err() {
        return;
    }
    TRAY_WEBVIEW_RUNNING.store(true, Ordering::SeqCst);
    let generation = TRAY_GENERATION.fetch_add(1, Ordering::SeqCst).wrapping_add(1);
    // Without a reply from the player, keep the WebView alive.
    let _ = win.emit("tray-visibility-changed", serde_json::json!({
        "hidden": true, "generation": generation
    }));
}

#[tauri::command]
pub fn hibernate_idle_window(window: tauri::WebviewWindow, generation: u32) {
    if window.label() != "main"
        || TRAY_GENERATION.load(Ordering::SeqCst) != generation
        || window.is_visible().unwrap_or(true)
    {
        return;
    }
    let app = window.app_handle();
    let cfg = app.state::<AppRuntime>().config.snapshot();
    if app.try_state::<crate::libmpv_host::LibmpvHost>()
        .is_some_and(|host| {
            let status = host.status(&cfg.data_dir);
            status.active && !status.audio_only
        })
    {
        return;
    }
    match cfg.tray_webview_mode.as_str() {
        "destroy" => {
            if window.destroy().is_ok() {
                TRAY_WEBVIEW_RUNNING.store(false, Ordering::SeqCst);
            }
        }
        "suspend" => {
            TRAY_WEBVIEW_RUNNING.store(false, Ordering::SeqCst);
            suspend_main_webview(&window);
        }
        _ => {}
    }
}

pub fn toggle_main_window(app: &AppHandle) {
    if let Some(win) = app.get_webview_window("main") {
        let visible = win.is_visible().unwrap_or(true);
        let minimized = win.is_minimized().unwrap_or(false);
        if visible && !minimized {
            hide_or_hibernate_main_window(app);
            return;
        }
    }
    let _ = crate::ensure_main_window(app);
}

pub fn emit_media_action(app: &AppHandle, action: &str) {
    if crate::session_controller::handle_media_action_in_background(app, action) {
        return;
    }
    let _ = app.emit(
        "tray-media-action",
        serde_json::json!({ "action": action }),
    );
    if action == "toggle" {
        let runtime = app.state::<AppRuntime>();
        let st = runtime.player.playback_state();
        if st.active {
            let _ = runtime.player.control(PlayerControlCommand::TogglePause);
        }
    }
}

pub fn setup_tray(app: &App) -> Result<(), Box<dyn std::error::Error>> {
    let show_item = MenuItem::with_id(app, "tray_show", "Mostrar / Ocultar Playzi", true, None::<&str>)?;
    let companion_item = MenuItem::with_id(app, "tray_companion", "Compañera flotante", true, None::<&str>)?;
    let companion_ct_item = MenuItem::with_id(
        app,
        "tray_companion_click_through",
        "Compañera: click-through",
        true,
        None::<&str>,
    )?;
    let play_item = MenuItem::with_id(app, "tray_play_pause", "Play / Pausa", true, None::<&str>)?;
    let next_item = MenuItem::with_id(app, "tray_next", "Siguiente pista", true, None::<&str>)?;
    let prev_item = MenuItem::with_id(app, "tray_prev", "Pista anterior", true, None::<&str>)?;
    let sep = PredefinedMenuItem::separator(app)?;
    let quit_item = MenuItem::with_id(app, "tray_quit", "Salir de Playzi", true, None::<&str>)?;

    let menu = Menu::with_items(
        app,
        &[
            &show_item,
            &companion_item,
            &companion_ct_item,
            &play_item,
            &next_item,
            &prev_item,
            &sep,
            &quit_item,
        ],
    )?;

    let dev = crate::is_dev_isolated();
    let mut builder = TrayIconBuilder::with_id(if dev {
        "playzi-tray-dev"
    } else {
        "playzi-tray"
    })
        .menu(&menu)
        .tooltip(if dev { "Playzi (Dev)" } else { "Playzi" })
        .show_menu_on_left_click(false)
        .on_menu_event(|app, event| match event.id.as_ref() {
            "tray_show" => toggle_main_window(app),
            "tray_companion" => {
                let app_clone = app.clone();
                tauri::async_runtime::spawn(async move {
                    if let Err(err) = crate::commands::toggle_companion_window_inner(&app_clone, None) {
                        eprintln!("[playzi-companion] toggle failed: {err}");
                    }
                });
            }
            "tray_companion_click_through" => {
                let app_clone = app.clone();
                tauri::async_runtime::spawn(async move {
                    if let Err(err) = crate::commands::set_companion_click_through_inner(&app_clone, None) {
                        eprintln!("[playzi-companion] click-through toggle failed: {err}");
                    }
                });
            }
            "tray_play_pause" => emit_media_action(app, "toggle"),
            "tray_next" => emit_media_action(app, "next"),
            "tray_prev" => emit_media_action(app, "prev"),
            "tray_quit" => request_graceful_quit(app.clone()),
            _ => {}
        })
        .on_tray_icon_event(|tray, event| {
            if let TrayIconEvent::Click {
                button: MouseButton::Left,
                button_state: MouseButtonState::Up,
                ..
            } = event
            {
                toggle_main_window(tray.app_handle());
            }
        });

    if let Some(icon) = app.default_window_icon().cloned() {
        builder = builder.icon(icon);
    }

    builder.build(app)?;
    Ok(())
}

pub fn setup_global_shortcuts(app: &App) {
    let shortcuts: [(Shortcut, &'static str); 3] = [
        (
            Shortcut::new(Some(Modifiers::CONTROL | Modifiers::ALT), Code::Space),
            "toggle",
        ),
        (
            Shortcut::new(Some(Modifiers::CONTROL | Modifiers::ALT), Code::ArrowRight),
            "next",
        ),
        (
            Shortcut::new(Some(Modifiers::CONTROL | Modifiers::ALT), Code::ArrowLeft),
            "prev",
        ),
    ];

    let gs = app.global_shortcut();
    for (shortcut, action) in shortcuts {
        let _ = gs.on_shortcut(shortcut, move |app_handle, _sc, ev| {
            if ev.state != ShortcutState::Pressed {
                return;
            }
            let runtime = app_handle.state::<AppRuntime>();
            if !runtime.config.snapshot().global_shortcuts_enabled {
                return;
            }
            emit_media_action(app_handle, action);
        });
    }

    let assistant_shortcut = Shortcut::new(Some(Modifiers::CONTROL | Modifiers::ALT), Code::KeyD);
    let _ = gs.on_shortcut(assistant_shortcut, move |app_handle, _sc, ev| {
        if ev.state != ShortcutState::Pressed {
            return;
        }
        let runtime = app_handle.state::<AppRuntime>();
        if !runtime.config.snapshot().global_shortcuts_enabled {
            return;
        }
        let _ = crate::commands::focus_companion_assistant_inner(app_handle);
    });
}

#[derive(Debug, Clone)]
struct SavedWindowBounds {
    inner_size: PhysicalSize<u32>,
    position: Option<PhysicalPosition<i32>>,
    was_maximized: bool,
}

#[derive(Default)]
pub struct PipWindowState {
    active: AtomicBool,
    saved: Mutex<Option<SavedWindowBounds>>,
}

impl PipWindowState {
    pub fn is_active(&self) -> bool {
        self.active.load(Ordering::SeqCst)
    }

    pub fn set_pip_mode(
        &self,
        app: &AppHandle,
        enabled: bool,
        compact_audio: bool,
        show_queue: bool,
    ) -> Result<bool, String> {
        let win = app
            .get_webview_window("main")
            .ok_or_else(|| "Main window not found".to_string())?;

        if enabled {
            let was_maximized = win.is_maximized().unwrap_or(false);
            if !self.active.swap(true, Ordering::SeqCst) {
                if let Ok(inner_size) = win.inner_size() {
                    let pos = win.outer_position().ok();
                    if let Ok(mut guard) = self.saved.lock() {
                        *guard = Some(SavedWindowBounds {
                            inner_size,
                            position: pos,
                            was_maximized,
                        });
                    }
                }
            }
            if was_maximized {
                let _ = win.unmaximize();
            }
            let _ = win.set_min_size(Some(Size::Logical(LogicalSize::new(320.0, 160.0))));
            let target = match (compact_audio, show_queue) {
                (true, false) => LogicalSize::new(380.0, 192.0),
                (true, true) => LogicalSize::new(650.0, 260.0),
                (false, false) => LogicalSize::new(480.0, 270.0),
                (false, true) => LogicalSize::new(740.0, 270.0),
            };
            let _ = win.set_size(Size::Logical(target));
            let _ = win.set_always_on_top(true);
            Ok(true)
        } else {
            self.active.store(false, Ordering::SeqCst);
            let _ = win.set_always_on_top(false);
            let _ = win.set_min_size(Some(Size::Logical(LogicalSize::new(900.0, 600.0))));
            if let Ok(mut guard) = self.saved.lock()
                && let Some(prev) = guard.take()
            {
                if prev.was_maximized {
                    let _ = win.set_size(Size::Logical(LogicalSize::new(1280.0, 820.0)));
                    let _ = win.maximize();
                } else {
                    let sf = win.scale_factor().unwrap_or(1.0).max(0.5);
                    let lw = (prev.inner_size.width as f64 / sf).max(900.0);
                    let lh = (prev.inner_size.height as f64 / sf).max(600.0);
                    let _ = win.set_size(Size::Logical(LogicalSize::new(lw, lh)));
                    if let Some(pos) = prev.position {
                        let _ = win.set_position(pos);
                    }
                }
            }
            Ok(false)
        }
    }
}
