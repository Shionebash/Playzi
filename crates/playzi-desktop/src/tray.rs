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
        let _ = tokio::time::timeout(Duration::from_secs(3), async {
            runtime.player.shutdown().await;
            runtime.discord.shutdown().await;
            runtime.party.leave_or_stop().await;
            runtime.social.shutdown_notify().await;
        })
        .await;
        app_handle.exit(0);
    });
}

pub fn toggle_main_window(app: &AppHandle) {
    if let Some(win) = app.get_webview_window("main") {
        let visible = win.is_visible().unwrap_or(true);
        let minimized = win.is_minimized().unwrap_or(false);
        if visible && !minimized {
            let _ = win.hide();
        } else {
            let _ = win.show();
            let _ = win.unminimize();
            let _ = win.set_focus();
        }
    }
}

pub fn emit_media_action(app: &AppHandle, action: &str) {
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
    let play_item = MenuItem::with_id(app, "tray_play_pause", "Play / Pausa", true, None::<&str>)?;
    let next_item = MenuItem::with_id(app, "tray_next", "Siguiente pista", true, None::<&str>)?;
    let prev_item = MenuItem::with_id(app, "tray_prev", "Pista anterior", true, None::<&str>)?;
    let sep = PredefinedMenuItem::separator(app)?;
    let quit_item = MenuItem::with_id(app, "tray_quit", "Salir de Playzi", true, None::<&str>)?;

    let menu = Menu::with_items(
        app,
        &[&show_item, &companion_item, &play_item, &next_item, &prev_item, &sep, &quit_item],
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
                    let _ = win.maximize();
                } else {
                    let _ = win.set_size(Size::Physical(prev.inner_size));
                    if let Some(pos) = prev.position {
                        let _ = win.set_position(pos);
                    }
                }
            }
            Ok(false)
        }
    }
}
