mod backup;
mod crypto;
mod games;
mod network;
mod performance;
mod platforms;
mod steam;
mod storage;
mod vdf;

use std::sync::atomic::{AtomicBool, Ordering};
use tauri::menu::{Menu, MenuBuilder, MenuItemBuilder};
use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};
use tauri::{AppHandle, Manager, WindowEvent};

static IS_QUITTING: AtomicBool = AtomicBool::new(false);

fn build_tray_menu(app: &AppHandle, lang: &str) -> tauri::Result<Menu<tauri::Wry>> {
    let (open_label, quit_label) = if lang == "en" {
        ("Open Nexus Switcher", "Quit")
    } else {
        ("فتح Nexus Switcher", "إغلاق البرنامج")
    };
    let open_item = MenuItemBuilder::with_id("open", open_label).build(app)?;
    let quit_item = MenuItemBuilder::with_id("quit", quit_label).build(app)?;
    MenuBuilder::new(app)
        .item(&open_item)
        .separator()
        .item(&quit_item)
        .build()
}

fn show_main_window(app: &AppHandle) {
    if let Some(win) = app.get_webview_window("main") {
        let _ = win.unminimize();
        let _ = win.show();
        let _ = win.set_focus();
    }
}

#[tauri::command]
fn set_tray_lang(app: AppHandle, lang: String) {
    if lang != "ar" && lang != "en" {
        return;
    }
    if let Some(tray) = app.tray_by_id("main-tray") {
        if let Ok(menu) = build_tray_menu(&app, &lang) {
            let _ = tray.set_menu(Some(menu));
        }
    }
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_single_instance::init(|app, _args, _cwd| {
            show_main_window(app);
        }))
        .setup(|app| {
            let handle = app.handle().clone();
            let menu = build_tray_menu(&handle, "ar")?;
            let mut tray_builder = TrayIconBuilder::with_id("main-tray")
                .tooltip("Nexus Switcher")
                .menu(&menu)
                .show_menu_on_left_click(false)
                .on_menu_event(|app, event| match event.id().as_ref() {
                    "open" => show_main_window(app),
                    "quit" => {
                        IS_QUITTING.store(true, Ordering::SeqCst);
                        app.exit(0);
                    }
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
                tray_builder = tray_builder.icon(icon.clone());
            }
            tray_builder.build(app)?;
            Ok(())
        })
        .on_window_event(|window, event| {
            if let WindowEvent::CloseRequested { api, .. } = event {
                if !IS_QUITTING.load(Ordering::SeqCst) {
                    api.prevent_close();
                    let _ = window.hide();
                }
            }
        })
        .invoke_handler(tauri::generate_handler![
            set_tray_lang,
            // Storage / Crypto / System
            storage::user_data_path,
            storage::read_app_json,
            storage::write_app_json,
            storage::encrypt_data,
            storage::decrypt_data,
            storage::is_encryption_available,
            storage::get_autostart,
            storage::set_autostart,
            storage::open_external,
            storage::open_folder,
            storage::app_version,
            // Steam
            steam::get_steam_path,
            steam::get_current_steam_account,
            steam::load_steam_vdf_users,
            steam::get_steam_avatars,
            steam::build_game_ownership_map,
            steam::switch_steam_account,
            steam::delete_steam_account_vdf,
            steam::read_steam_acf_data,
            // Games
            games::get_installed_games,
            games::launch_game,
            games::pick_cover_image,
            games::resolve_cover_urls,
            // Platforms (Epic, Riot, EA, Ubisoft, Battle.net, Discord, Discord Canary)
            platforms::save_platform_session,
            platforms::switch_platform_session,
            platforms::launch_platform,
            platforms::platform_prepare_new_account,
            platforms::is_platform_running,
            platforms::get_platform_active_state,
            platforms::set_platform_active_state,
            platforms::get_platform_sessions,
            platforms::delete_platform_session,
            platforms::rename_platform_session,
            // Performance / VRAM
            performance::get_system_stats,
            performance::get_gpu_stats,
            performance::is_process_running,
            performance::list_running_games,
            performance::run_game_boost,
            performance::clear_shader_cache,
            performance::restart_gpu_driver,
            // Backup
            backup::open_backup_folder,
            backup::run_auto_backup,
            backup::restore_backup,
            // Network
            network::check_updates,
            network::get_steam_status,
            network::fetch_free_games,
        ])
        .run(tauri::generate_context!())
        .expect("error while running Nexus Switcher (Tauri)");
}
