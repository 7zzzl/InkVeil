use tauri::{
    AppHandle, Emitter, Manager, WindowEvent,
    menu::{Menu, MenuItem},
    tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent},
};
use tauri_plugin_global_shortcut::{Code, GlobalShortcutExt, Modifiers, Shortcut, ShortcutState};
use tauri_plugin_autostart::MacosLauncher;

const MAIN_WINDOW: &str = "main";
const HOTKEY_EVENT: &str = "hotkey-triggered";
const SETTINGS_EVENT: &str = "open-settings";

fn show_main_window(app: &AppHandle) {
    if let Some(window) = app.get_webview_window(MAIN_WINDOW) {
        let _ = window.show();
        let _ = window.unminimize();
        let _ = window.set_focus();
    }
}

fn emit_shortcut(app: &AppHandle, action: &str) {
    if let Some(window) = app.get_webview_window(MAIN_WINDOW) {
        // The webview stays alive while the window is hidden, so the frontend can
        // run the silent or editor action without Rust needing to show the window.
        let _ = window.emit(HOTKEY_EVENT, action);
    }
}

fn open_settings(app: &AppHandle) {
    show_main_window(app);
    if let Some(window) = app.get_webview_window(MAIN_WINDOW) {
        let _ = window.emit(SETTINGS_EVENT, ());
    }
}

fn create_tray(app: &AppHandle) -> tauri::Result<()> {
    let chinese = sys_locale::get_locale()
        .map(|locale| locale.to_lowercase().starts_with("zh"))
        .unwrap_or(false);
    let (open_label, settings_label, quit_label, tooltip) = if chinese {
        ("打开主窗口", "设置", "退出", "墨隐 InkVeil — 截图隐私打码助手")
    } else {
        ("Open InkVeil", "Settings", "Quit", "InkVeil — local screenshot redaction")
    };
    let open_item = MenuItem::with_id(app, "open", open_label, true, None::<&str>)?;
    let settings_item =
        MenuItem::with_id(app, "settings", settings_label, true, None::<&str>)?;
    let quit_item = MenuItem::with_id(app, "quit", quit_label, true, None::<&str>)?;
    let menu = Menu::with_items(app, &[&open_item, &settings_item, &quit_item])?;

    let mut builder = TrayIconBuilder::with_id("inkveil-tray")
        .menu(&menu)
        .tooltip(tooltip)
        .show_menu_on_left_click(false)
        .on_menu_event(|app, event| match event.id.as_ref() {
            "open" => show_main_window(app),
            "settings" => open_settings(app),
            "quit" => app.exit(0),
            _ => {}
        })
        .on_tray_icon_event(|tray, event| {
            if let TrayIconEvent::Click {
                button: MouseButton::Left,
                button_state: MouseButtonState::Up,
                ..
            } = event
            {
                show_main_window(tray.app_handle());
            }
        });

    if let Some(icon) = app.default_window_icon() {
        builder = builder.icon(icon.clone());
    }

    builder.build(app)?;
    Ok(())
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_clipboard_manager::init())
        .plugin(tauri_plugin_autostart::init(
            MacosLauncher::LaunchAgent,
            None,
        ))
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_fs::init())
        .plugin(tauri_plugin_notification::init())
        .plugin(tauri_plugin_global_shortcut::Builder::new().build())
        .setup(|app| {
            create_tray(app.handle())?;

            let shortcuts = [
                (Shortcut::new(Some(Modifiers::ALT), Code::KeyQ), "primary"),
                (
                    Shortcut::new(Some(Modifiers::ALT | Modifiers::SHIFT), Code::KeyQ),
                    "secondary",
                ),
            ];

            for (shortcut, action) in shortcuts {
                let action = action.to_string();
                if let Err(error) = app.global_shortcut().on_shortcut(
                    shortcut,
                    move |app, _shortcut, event| {
                        if event.state() == ShortcutState::Pressed {
                            emit_shortcut(app, &action);
                        }
                    },
                ) {
                    eprintln!("无法注册全局快捷键 Alt+Q / Alt+Shift+Q：{error}");
                }
            }

            Ok(())
        })
        .on_window_event(|window, event| {
            if let WindowEvent::CloseRequested { api, .. } = event {
                if window.label() == MAIN_WINDOW {
                    // Closing the main window only hides it; quitting happens from
                    // the tray menu so the app keeps living in the background.
                    api.prevent_close();
                    let _ = window.hide();
                }
            }
        })
        .run(tauri::generate_context!())
        .expect("error while running InkVeil");
}
