mod backup;
mod crypto;
mod games;
mod network;
mod notifications;
mod performance;
mod platforms;
mod steam;
mod storage;
mod vdf;

use serde::{Deserialize, Serialize};
use serde_json::json;
use std::collections::HashMap;
use std::fs;
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Mutex, OnceLock};
use tauri::menu::{Menu, MenuBuilder, MenuItemBuilder, SubmenuBuilder};
use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};
use tauri::{AppHandle, Emitter, Manager, PhysicalPosition, PhysicalSize, WebviewWindow, WindowEvent};

static IS_QUITTING: AtomicBool = AtomicBool::new(false);

#[derive(Clone)]
enum TraySwitchTarget {
    Steam(String),
    Platform(String, String),
}

fn tray_lang_path() -> PathBuf {
    storage::nexus_data_dir().join("tray-lang.txt")
}

pub(crate) fn normalize_tray_lang(raw: &str) -> &'static str {
    if raw.trim().eq_ignore_ascii_case("en") {
        "en"
    } else {
        "ar"
    }
}

fn load_saved_tray_lang() -> String {
    fs::read_to_string(tray_lang_path())
        .map(|s| normalize_tray_lang(&s).to_string())
        .unwrap_or_else(|_| "ar".to_string())
}

fn tray_lang_state() -> &'static Mutex<String> {
    static LANG: OnceLock<Mutex<String>> = OnceLock::new();
    LANG.get_or_init(|| Mutex::new(load_saved_tray_lang()))
}

fn tray_actions_state() -> &'static Mutex<HashMap<String, TraySwitchTarget>> {
    static ACTIONS: OnceLock<Mutex<HashMap<String, TraySwitchTarget>>> = OnceLock::new();
    ACTIONS.get_or_init(|| Mutex::new(HashMap::new()))
}

pub fn request_clean_exit(app: &AppHandle) {
    if let Some(win) = app.get_webview_window("main") {
        capture_window_state(&win);
    }
    flush_window_state_to_disk();
    IS_QUITTING.store(true, Ordering::SeqCst);
    app.exit(0);
}

#[derive(Clone, Debug, Serialize, Deserialize)]
struct WindowState {
    width: u32,
    height: u32,
    x: Option<i32>,
    y: Option<i32>,
    maximized: bool,
}

fn window_state_path() -> PathBuf {
    storage::nexus_data_dir().join("window-state.json")
}

fn window_state_cache() -> &'static Mutex<Option<WindowState>> {
    static CACHE: OnceLock<Mutex<Option<WindowState>>> = OnceLock::new();
    CACHE.get_or_init(|| Mutex::new(None))
}

pub(crate) fn clamp_window_dims(width: u32, height: u32) -> (u32, u32) {
    (width.clamp(800, 3840), height.clamp(600, 2160))
}

fn capture_window_state(win: &WebviewWindow) {
    if win.is_minimized().unwrap_or(false) {
        return;
    }
    let maximized = win.is_maximized().unwrap_or(false);
    let mut guard = window_state_cache()
        .lock()
        .unwrap_or_else(|e| e.into_inner());
    if maximized {
        if let Some(prev) = guard.as_mut() {
            prev.maximized = true;
            return;
        }
    }
    if let Ok(size) = win.inner_size() {
        let (w, h) = clamp_window_dims(size.width, size.height);
        let pos = win.outer_position().ok();
        *guard = Some(WindowState {
            width: w,
            height: h,
            x: pos.map(|p| p.x),
            y: pos.map(|p| p.y),
            maximized,
        });
    }
}

fn flush_window_state_to_disk() {
    let state = window_state_cache()
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .clone();
    if let Some(s) = state {
        let p = window_state_path();
        if let Ok(text) = serde_json::to_string_pretty(&s) {
            let _ = storage::write_atomic(&p, text);
        }
    }
}

fn restore_window_state(win: &WebviewWindow) {
    let Ok(raw) = fs::read_to_string(window_state_path()) else {
        return;
    };
    let Ok(saved) = serde_json::from_str::<WindowState>(&raw) else {
        return;
    };
    let (w, h) = clamp_window_dims(saved.width, saved.height);
    let _ = win.set_size(PhysicalSize::new(w, h));

    if let (Some(x), Some(y)) = (saved.x, saved.y) {
        let on_any_monitor = win
            .available_monitors()
            .map(|monitors| {
                monitors.iter().any(|m| {
                    let mp = m.position();
                    let ms = m.size();
                    let right = mp.x + ms.width as i32;
                    let bottom = mp.y + ms.height as i32;
                    x >= mp.x - 40 && x < right - 120 && y >= mp.y - 20 && y < bottom - 80
                })
            })
            .unwrap_or(false);
        if on_any_monitor {
            let _ = win.set_position(PhysicalPosition::new(x, y));
        }
    }

    if saved.maximized {
        let _ = win.maximize();
    }
    *window_state_cache()
        .lock()
        .unwrap_or_else(|e| e.into_inner()) = Some(saved);
}

fn platform_display_name(platform: &str) -> &'static str {
    match platform {
        "epic" => "Epic Games",
        "discord" => "Discord",
        "discord_canary" => "Discord Canary",
        "riot" => "Riot Games",
        "ea" => "EA App",
        "ubisoft" => "Ubisoft Connect",
        "battlenet" => "Battle.net",
        "rockstar" => "Rockstar Games",
        "gog" => "GOG Galaxy",
        _ => "Platform",
    }
}

fn build_tray_menu(app: &AppHandle, lang: &str) -> tauri::Result<Menu<tauri::Wry>> {
    let (open_label, quit_label, quick_switch_label, kill_launchers_label) = if lang == "en" {
        (
            "Open Nexus Switcher",
            "Quit",
            "Quick Switch",
            "Kill All Launchers",
        )
    } else {
        (
            "فتح Nexus Switcher",
            "إغلاق البرنامج",
            "التبديل السريع",
            "إغلاق جميع اللانشرات",
        )
    };

    let open_item = MenuItemBuilder::with_id("open", open_label).build(app)?;
    let kill_launchers_item =
        MenuItemBuilder::with_id("kill-all-launchers", kill_launchers_label).build(app)?;
    let quit_item = MenuItemBuilder::with_id("quit", quit_label).build(app)?;

    let mut actions: HashMap<String, TraySwitchTarget> = HashMap::new();
    let mut next_id: usize = 0;

    let mut builder = MenuBuilder::new(app).item(&open_item).separator();

    // Quick-Switch Submenu containing Steam + saved platform sessions
    let steam_accounts = steam::list_steam_accounts_for_tray();
    let current_steam = steam::get_current_steam_account();
    let steam_running = performance::is_process_running_sync("steam.exe");

    let platform_sessions = platforms::get_platform_sessions();
    let platform_active = storage::read_platform_active_state();
    let platform_order = [
        "epic",
        "discord",
        "discord_canary",
        "riot",
        "ea",
        "ubisoft",
        "battlenet",
        "rockstar",
        "gog",
    ];

    let has_any_platform = platform_order
        .iter()
        .any(|p| platform_sessions.get(*p).map(|v| !v.is_empty()).unwrap_or(false));

    if !steam_accounts.is_empty() || has_any_platform {
        let mut quick_sub = SubmenuBuilder::new(app, quick_switch_label);

        if !steam_accounts.is_empty() {
            let mut steam_sub = SubmenuBuilder::new(app, "Steam");
            for (acc_name, display_label) in steam_accounts {
                let is_active = steam_running
                    && current_steam
                        .as_deref()
                        .map(|c| c.eq_ignore_ascii_case(&acc_name))
                        .unwrap_or(false);
                let title = if is_active {
                    format!("● {}", display_label)
                } else {
                    display_label
                };
                let id = format!("sw:{}", next_id);
                next_id += 1;
                actions.insert(id.clone(), TraySwitchTarget::Steam(acc_name));
                let item = MenuItemBuilder::with_id(id, title).build(app)?;
                steam_sub = steam_sub.item(&item);
            }
            let built_steam = steam_sub.build()?;
            quick_sub = quick_sub.item(&built_steam);
        }

        for plat in platform_order {
            let Some(list) = platform_sessions.get(plat) else {
                continue;
            };
            if list.is_empty() {
                continue;
            }
            let mut sorted = list.clone();
            sorted.sort_by_key(|a| a.to_ascii_lowercase());

            let active_acc = platform_active.get(plat).cloned();
            let mut plat_sub = SubmenuBuilder::new(app, platform_display_name(plat));
            for acc in sorted {
                let is_active = active_acc.as_deref() == Some(acc.as_str());
                let title = if is_active {
                    format!("● {}", acc)
                } else {
                    acc.clone()
                };
                let id = format!("sw:{}", next_id);
                next_id += 1;
                actions.insert(
                    id.clone(),
                    TraySwitchTarget::Platform(plat.to_string(), acc),
                );
                let item = MenuItemBuilder::with_id(id, title).build(app)?;
                plat_sub = plat_sub.item(&item);
            }
            let built_plat = plat_sub.build()?;
            quick_sub = quick_sub.item(&built_plat);
        }

        let built_quick = quick_sub.build()?;
        builder = builder.item(&built_quick).separator();
    }

    if let Ok(mut guard) = tray_actions_state().lock() {
        *guard = actions;
    }

    builder
        .item(&kill_launchers_item)
        .separator()
        .item(&quit_item)
        .build()
}

pub fn rebuild_tray_menu(app: &AppHandle) {
    let lang = tray_lang_state()
        .lock()
        .map(|g| g.clone())
        .unwrap_or_else(|_| "ar".to_string());
    if let Some(tray) = app.tray_by_id("main-tray") {
        if let Ok(menu) = build_tray_menu(app, &lang) {
            let _ = tray.set_menu(Some(menu));
        }
    }
}

fn show_main_window(app: &AppHandle) {
    if let Some(win) = app.get_webview_window("main") {
        let _ = win.unminimize();
        let _ = win.show();
        let _ = win.set_focus();
    }
}

fn toggle_main_window(app: &AppHandle) {
    if let Some(win) = app.get_webview_window("main") {
        let visible = win.is_visible().unwrap_or(false);
        let minimized = win.is_minimized().unwrap_or(false);
        if visible && !minimized {
            capture_window_state(&win);
            let _ = win.hide();
        } else {
            let _ = win.unminimize();
            let _ = win.show();
            let _ = win.set_focus();
        }
    }
}

#[tauri::command]
fn set_tray_lang(app: AppHandle, lang: String) {
    if lang != "ar" && lang != "en" {
        return;
    }
    let _ = storage::write_atomic(&tray_lang_path(), &lang);
    {
        let mut guard = tray_lang_state().lock().unwrap_or_else(|e| e.into_inner());
        *guard = lang;
    }
    rebuild_tray_menu(&app);
}

#[tauri::command]
fn refresh_tray_menu(app: AppHandle) {
    rebuild_tray_menu(&app);
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_single_instance::init(|app, _args, _cwd| {
            show_main_window(app);
        }))
        .setup(|app| {
            notifications::register_app_aumid();
            if let Some(win) = app.get_webview_window("main") {
                restore_window_state(&win);
            }
            let handle = app.handle().clone();
            let initial_lang = tray_lang_state()
                .lock()
                .unwrap_or_else(|e| e.into_inner())
                .clone();
            let menu = build_tray_menu(&handle, &initial_lang)?;
            let mut tray_builder = TrayIconBuilder::with_id("main-tray")
                .tooltip("Nexus Switcher")
                .menu(&menu)
                .show_menu_on_left_click(false)
                .on_menu_event(|app, event| {
                    let id = event.id().as_ref();
                    if id == "open" {
                        show_main_window(app);
                        return;
                    }
                    if id == "quit" {
                        request_clean_exit(app);
                        return;
                    }
                    if id == "kill-all-launchers" {
                        let app_handle = app.clone();
                        let lang = tray_lang_state()
                            .lock()
                            .map(|g| g.clone())
                            .unwrap_or_else(|_| "ar".to_string());
                        tauri::async_runtime::spawn(async move {
                            let res = platforms::kill_all_launchers().await;
                            let closed: Vec<String> = res
                                .get("closedLaunchers")
                                .and_then(|v| v.as_array())
                                .map(|arr| {
                                    arr.iter()
                                        .filter_map(|x| x.as_str().map(|s| s.to_string()))
                                        .collect()
                                })
                                .unwrap_or_default();
                            let freed_mb =
                                res.get("freedMB").and_then(|v| v.as_u64()).unwrap_or(0);
                            let _ = app_handle.emit("tray-launchers-killed", &res);
                            notifications::notify_launchers_killed(&lang, &closed, freed_mb);
                            rebuild_tray_menu(&app_handle);
                        });
                        return;
                    }
                    let target = tray_actions_state()
                        .lock()
                        .ok()
                        .and_then(|map| map.get(id).cloned());

                    if let Some(target) = target {
                        let app_handle = app.clone();
                        let lang = tray_lang_state()
                            .lock()
                            .map(|g| g.clone())
                            .unwrap_or_else(|_| "ar".to_string());
                        tauri::async_runtime::spawn(async move {
                            match target {
                                TraySwitchTarget::Steam(acc) => {
                                    let res = steam::switch_steam_account(acc.clone(), None, None).await;
                                    let ok = res.get("success").and_then(|v| v.as_bool()).unwrap_or(false);
                                    let _ = app_handle.emit(
                                        "tray-account-switched",
                                        json!({ "platform": "steam", "accountName": acc, "success": ok }),
                                    );
                                    notifications::notify_tray_switch(&lang, "Steam", &acc, ok);
                                    rebuild_tray_menu(&app_handle);
                                }
                                TraySwitchTarget::Platform(plat, acc) => {
                                    let res = platforms::switch_platform_session(
                                        app_handle.clone(),
                                        plat.clone(),
                                        acc.clone(),
                                    )
                                    .await;
                                    let ok = res.get("success").and_then(|v| v.as_bool()).unwrap_or(false);
                                    let _ = app_handle.emit(
                                        "tray-account-switched",
                                        json!({ "platform": plat, "accountName": acc, "success": ok }),
                                    );
                                    notifications::notify_tray_switch(
                                        &lang,
                                        platform_display_name(&plat),
                                        &acc,
                                        ok,
                                    );
                                    rebuild_tray_menu(&app_handle);
                                }
                            }
                        });
                    }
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

            if let Some(icon) = app.default_window_icon() {
                tray_builder = tray_builder.icon(icon.clone());
            }
            tray_builder.build(app)?;
            Ok(())
        })
        .on_window_event(|window, event| match event {
            WindowEvent::Resized(_) | WindowEvent::Moved(_) => {
                if let Some(win) = window.app_handle().get_webview_window("main") {
                    capture_window_state(&win);
                }
            }
            WindowEvent::CloseRequested { api, .. } => {
                if let Some(win) = window.app_handle().get_webview_window("main") {
                    capture_window_state(&win);
                }
                flush_window_state_to_disk();
                if !IS_QUITTING.load(Ordering::SeqCst) {
                    api.prevent_close();
                    let _ = window.hide();
                }
            }
            _ => {}
        })
        .invoke_handler(tauri::generate_handler![
            set_tray_lang,
            refresh_tray_menu,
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
            steam::set_steam_launch_mode,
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
            platforms::kill_all_launchers,
            // Performance / VRAM / Power Plan / Storage
            performance::get_system_stats,
            performance::get_gpu_stats,
            performance::is_process_running,
            performance::list_running_games,
            performance::run_game_boost,
            performance::clear_shader_cache,
            performance::clear_launcher_caches,
            performance::restart_gpu_driver,
            performance::get_power_plan,
            performance::set_power_plan,
            performance::get_storage_overview,
            // Native Windows Toast Notifications
            notifications::set_tray_notifications_enabled,
            notifications::get_tray_notifications_enabled,
            notifications::send_windows_notification,
            // Backup
            backup::open_backup_folder,
            backup::run_auto_backup,
            backup::restore_backup,
            backup::export_backup_file,
            backup::import_backup_file,
            // Network & In-App Updater
            network::check_updates,
            network::download_and_install_update,
            network::get_steam_status,
            network::fetch_free_games,
        ])
        .run(tauri::generate_context!())
        .expect("error while running Nexus Switcher (Tauri)");
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn clamps_saved_window_dimensions_safely() {
        assert_eq!(clamp_window_dims(200, 100), (800, 600));
        assert_eq!(clamp_window_dims(1400, 900), (1400, 900));
        assert_eq!(clamp_window_dims(9999, 9999), (3840, 2160));
    }

    #[test]
    fn normalizes_saved_tray_language() {
        assert_eq!(normalize_tray_lang("en"), "en");
        assert_eq!(normalize_tray_lang(" EN \n"), "en");
        assert_eq!(normalize_tray_lang("ar"), "ar");
        assert_eq!(normalize_tray_lang("fr"), "ar");
        assert_eq!(normalize_tray_lang(""), "ar");
    }
}
