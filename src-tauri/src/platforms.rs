use crate::performance::{
    current_used_memory_bytes, is_process_running_sync, running_processes_lower_and_mem,
};
use crate::storage::{
    copy_tree_safe, documents_dir, hidden_cmd, is_safe_account_name, local_appdata,
    programdata_dir, read_platform_active_state, remove_path_safe, roaming_appdata, sessions_dir,
    write_platform_active_state,
};
use chrono::Utc;
use regex::Regex;
use serde_json::{json, Value};
use std::collections::{HashMap, HashSet};
use std::fs;
use std::path::{Path, PathBuf};
use std::process::Command;
use std::sync::{Mutex, OnceLock};
use std::time::{Duration, Instant};
use tauri::{AppHandle, Emitter};
use winreg::enums::*;
use winreg::RegKey;

const EPIC_LAUNCHER_NAMESPACE_ID: &str = "680103d77ecd4944a13f2a06af3b034e";
const EPIC_REG_KEY: &str = "Software\\Epic Games\\Unreal Engine\\Identifiers";
const EPIC_REG_VALUE: &str = "AccountId";

struct SessionRoot {
    slot: &'static str,
    path: PathBuf,
}

struct PlatformSpec {
    process: &'static str,
    kill: &'static [&'static str],
    kill_delay_ms: u64,
    launch_delay_ms: u64,
    use_tcno_style: bool,
    roots: Vec<SessionRoot>,
}

const KNOWN_PLATFORMS: &[&str] = &[
    "epic",
    "riot",
    "ea",
    "ubisoft",
    "battlenet",
    "rockstar",
    "gog",
    "discord",
    "discord_canary",
];

fn get_platform_spec(platform: &str) -> Option<PlatformSpec> {
    let local = local_appdata();
    let roaming = roaming_appdata();
    match platform {
        "epic" => Some(PlatformSpec {
            process: "EpicGamesLauncher.exe",
            kill: &[
                "EpicGamesLauncher.exe",
                "EpicWebHelper.exe",
                "EpicOnlineServicesUserHelper.exe",
                "EpicOnlineServicesHost.exe",
                "EpicOnlineServices.exe",
                "CEFProcess.exe",
            ],
            kill_delay_ms: 4500,
            launch_delay_ms: 2000,
            use_tcno_style: true,
            roots: vec![
                SessionRoot { slot: "Saved", path: local.join("EpicGamesLauncher").join("Saved") },
                SessionRoot { slot: "Intermediate", path: local.join("EpicGamesLauncher").join("Intermediate") },
                SessionRoot { slot: "EpicRoaming", path: roaming.join("Epic") },
            ],
        }),
        "riot" => Some(PlatformSpec {
            process: "RiotClientServices.exe",
            kill: &["RiotClientServices.exe", "RiotClientUx.exe", "RiotClientCrashHandler.exe"],
            kill_delay_ms: 2000,
            launch_delay_ms: 800,
            use_tcno_style: false,
            roots: vec![SessionRoot {
                slot: "Data",
                path: local.join("Riot Games").join("Riot Client").join("Data"),
            }],
        }),
        "ea" => Some(PlatformSpec {
            process: "EADesktop.exe",
            kill: &["EADesktop.exe", "EABackgroundService.exe", "Link2EA.exe"],
            kill_delay_ms: 2500,
            launch_delay_ms: 1000,
            use_tcno_style: false,
            roots: vec![SessionRoot {
                slot: "EADesktop",
                path: local.join("Electronic Arts").join("EA Desktop"),
            }],
        }),
        "ubisoft" => Some(PlatformSpec {
            process: "upc.exe",
            kill: &["upc.exe", "UplayWebCore.exe", "UbisoftGameLauncher.exe"],
            kill_delay_ms: 2000,
            launch_delay_ms: 800,
            use_tcno_style: false,
            roots: vec![SessionRoot {
                slot: "Main",
                path: local.join("Ubisoft Game Launcher"),
            }],
        }),
        "battlenet" => Some(PlatformSpec {
            process: "Battle.net.exe",
            kill: &["Battle.net.exe", "Agent.exe", "Battle.net Launcher.exe"],
            kill_delay_ms: 2000,
            launch_delay_ms: 800,
            use_tcno_style: false,
            roots: vec![SessionRoot {
                slot: "Main",
                path: roaming.join("Battle.net"),
            }],
        }),
        "rockstar" => {
            let docs = documents_dir();
            Some(PlatformSpec {
                process: "Launcher.exe",
                kill: &[
                    "Launcher.exe",
                    "LauncherPatcher.exe",
                    "SocialClubHelper.exe",
                    "RockstarErrorHandler.exe",
                ],
                kill_delay_ms: 2500,
                launch_delay_ms: 1000,
                use_tcno_style: false,
                roots: vec![
                    SessionRoot {
                        slot: "SocialClub",
                        path: docs.join("Rockstar Games").join("Social Club"),
                    },
                    SessionRoot {
                        slot: "LauncherDocs",
                        path: docs.join("Rockstar Games").join("Launcher"),
                    },
                    SessionRoot {
                        slot: "LauncherLocal",
                        path: local.join("Rockstar Games").join("Launcher"),
                    },
                ],
            })
        }
        "gog" => {
            let progdata = programdata_dir();
            Some(PlatformSpec {
                process: "GalaxyClient.exe",
                kill: &[
                    "GalaxyClient.exe",
                    "GalaxyClient Helper.exe",
                    "GOG Galaxy Notifications Renderer.exe",
                    "GalaxyCommunication.exe",
                ],
                kill_delay_ms: 2500,
                launch_delay_ms: 1000,
                use_tcno_style: false,
                roots: vec![
                    SessionRoot {
                        slot: "Config",
                        path: progdata.join("GOG.com").join("Galaxy").join("config.json"),
                    },
                    SessionRoot {
                        slot: "Storage",
                        path: progdata.join("GOG.com").join("Galaxy").join("storage"),
                    },
                    SessionRoot {
                        slot: "LocalConfig",
                        path: local.join("GOG.com").join("Galaxy").join("Configuration"),
                    },
                ],
            })
        }
        "discord" | "discord_canary" => {
            let (proc_name, dir_name) = if platform == "discord_canary" {
                ("DiscordCanary.exe", "discordcanary")
            } else {
                ("Discord.exe", "discord")
            };
            let base = roaming.join(dir_name);
            Some(PlatformSpec {
                process: proc_name,
                kill: if platform == "discord_canary" {
                    &["DiscordCanary.exe"]
                } else {
                    &["Discord.exe"]
                },
                kill_delay_ms: 2000,
                launch_delay_ms: 800,
                use_tcno_style: false,
                roots: vec![
                    SessionRoot { slot: "Local Storage", path: base.join("Local Storage") },
                    SessionRoot { slot: "Session Storage", path: base.join("Session Storage") },
                    SessionRoot { slot: "Network", path: base.join("Network") },
                    SessionRoot { slot: "Local State", path: base.join("Local State") },
                    SessionRoot { slot: "sentry", path: base.join("sentry") },
                    SessionRoot { slot: "Preferences", path: base.join("Preferences") },
                    SessionRoot { slot: "settings.json", path: base.join("settings.json") },
                ],
            })
        }
        _ => None,
    }
}

fn is_discord_platform(platform: &str) -> bool {
    platform == "discord" || platform == "discord_canary"
}

fn discord_live_dir(platform: &str) -> PathBuf {
    roaming_appdata().join(if platform == "discord_canary" {
        "discordcanary"
    } else {
        "discord"
    })
}

fn epic_saved_dir() -> PathBuf {
    local_appdata().join("EpicGamesLauncher").join("Saved")
}

fn epic_config_dir() -> PathBuf {
    epic_saved_dir().join("Config")
}

fn epic_game_user_settings_paths() -> [PathBuf; 2] {
    let cfg = epic_config_dir();
    [
        cfg.join("Windows").join("GameUserSettings.ini"),
        cfg.join("WindowsEditor").join("GameUserSettings.ini"),
    ]
}

fn epic_cache_paths() -> [PathBuf; 3] {
    let local = local_appdata();
    [
        local.join("Epic Games").join("Epic Online Services").join("UI Helper").join("Cache").join("Cache"),
        local.join("Epic Games").join("Epic Online Services").join("UI Helper").join("Cache").join("GPUCache"),
        local.join("Epic Games").join("EOSOverlay").join("BrowserCache").join("Cache"),
    ]
}

fn session_slot_dir(platform: &str, account_name: &str) -> Result<PathBuf, String> {
    if get_platform_spec(platform).is_none() {
        return Err("Unknown platform.".to_string());
    }
    let trimmed = account_name.trim();
    if !is_safe_account_name(trimmed) {
        return Err("Invalid account name.".to_string());
    }
    Ok(sessions_dir().join(platform).join(trimmed))
}

fn emit_progress(app: &AppHandle, platform: &str, message: &str) {
    let _ = app.emit(
        "platform-session-progress",
        json!({ "platform": platform, "message": message }),
    );
}

fn read_epic_registry_id() -> Option<String> {
    let hkcu = RegKey::predef(HKEY_CURRENT_USER);
    let key = hkcu.open_subkey(EPIC_REG_KEY).ok()?;
    let val = key.get_value::<String, _>(EPIC_REG_VALUE).ok()?;
    let trimmed = val.trim().to_string();
    if trimmed.is_empty() { None } else { Some(trimmed) }
}

fn write_epic_registry_id(account_id: &str) {
    let hkcu = RegKey::predef(HKEY_CURRENT_USER);
    if let Ok((key, _)) = hkcu.create_subkey(EPIC_REG_KEY) {
        let _ = key.set_value(EPIC_REG_VALUE, &account_id.to_string());
    }
}

fn delete_epic_registry_id() {
    let hkcu = RegKey::predef(HKEY_CURRENT_USER);
    if let Ok(key) = hkcu.open_subkey_with_flags(EPIC_REG_KEY, KEY_WRITE) {
        let _ = key.delete_value(EPIC_REG_VALUE);
    }
}

fn clear_epic_caches() {
    for p in epic_cache_paths() {
        remove_path_safe(&p);
    }
}

fn clear_epic_web_caches() {
    let saved = epic_saved_dir();
    if let Ok(entries) = fs::read_dir(&saved) {
        for entry in entries.flatten() {
            let name = entry.file_name().to_string_lossy().to_ascii_lowercase();
            if entry.path().is_dir() && name.starts_with("webcache") {
                remove_path_safe(&entry.path());
            }
        }
    }
}

fn derive_epic_account_id_from_backup(source_dir: &Path) -> Option<String> {
    let data_dir = source_dir.join("Saved").join("Data");
    let entries = fs::read_dir(&data_dir).ok()?;
    let re = Regex::new(r"^OC_([0-9a-fA-F]{32})\.dat$").ok()?;
    let mut ids: HashSet<String> = HashSet::new();
    for entry in entries.flatten() {
        let fname = entry.file_name().to_string_lossy().into_owned();
        if let Some(caps) = re.captures(&fname) {
            let id = caps[1].to_string();
            if id.to_ascii_lowercase() != EPIC_LAUNCHER_NAMESPACE_ID {
                ids.insert(id);
            }
        }
    }
    if ids.len() == 1 {
        ids.into_iter().next()
    } else {
        None
    }
}

fn save_epic_session_tcno(app: &AppHandle, target_dir: &Path, platform: &str) -> usize {
    let mut saved = 0usize;
    let _ = fs::create_dir_all(target_dir);

    let ini_paths = epic_game_user_settings_paths();
    let ini_src = ini_paths
        .iter()
        .find(|p| p.exists())
        .cloned()
        .unwrap_or_else(|| ini_paths[0].clone());

    if ini_src.exists() {
        emit_progress(app, platform, "saving-ini");
        if copy_tree_safe(&ini_src, &target_dir.join("GameUserSettings.ini")) > 0 {
            saved += 1;
        }
    }

    let cfg_dir = epic_config_dir();
    if cfg_dir.exists() {
        emit_progress(app, platform, "saving-config");
        let dest_cfg = target_dir.join("Config");
        remove_path_safe(&dest_cfg);
        if copy_tree_safe(&cfg_dir, &dest_cfg) > 0 {
            saved += 1;
        }
    }

    if let Some(account_id) = read_epic_registry_id() {
        emit_progress(app, platform, "saving-registry");
        let reg_dir = target_dir.join("registry");
        let _ = fs::create_dir_all(&reg_dir);
        let meta = serde_json::to_string_pretty(&json!({ "value": account_id })).unwrap_or_default();
        if fs::write(reg_dir.join("AccountId.json"), meta).is_ok() {
            saved += 1;
        }
    }

    let epic_data = epic_saved_dir().join("Data");
    if epic_data.exists() {
        emit_progress(app, platform, "saving-data");
        let dest_data = target_dir.join("Data");
        remove_path_safe(&dest_data);
        if copy_tree_safe(&epic_data, &dest_data) > 0 {
            saved += 1;
        }
    }

    let meta = json!({
        "savedAt": Utc::now().to_rfc3339(),
        "iniSource": ini_src.to_string_lossy()
    });
    let _ = fs::write(
        target_dir.join("epic-meta.json"),
        serde_json::to_string_pretty(&meta).unwrap_or_default(),
    );

    saved
}

fn restore_epic_unified(app: &AppHandle, source_dir: &Path, platform: &str) -> usize {
    let mut restored = 0usize;
    clear_epic_caches();

    let is_tcno = source_dir.join("Config").exists()
        || source_dir.join("GameUserSettings.ini").exists()
        || source_dir.join("registry").join("AccountId.json").exists();

    let mut config_restored = false;
    let config_backup = if is_tcno {
        source_dir.join("Config")
    } else {
        source_dir.join("Saved").join("Config")
    };
    if config_backup.exists() {
        emit_progress(app, platform, "restoring-config");
        let live_cfg = epic_config_dir();
        remove_path_safe(&live_cfg);
        copy_tree_safe(&config_backup, &live_cfg);
        config_restored = true;
        restored += 1;
    }

    if !config_restored {
        let ini_candidates = [
            source_dir.join("GameUserSettings.ini"),
            source_dir.join("Saved").join("Config").join("Windows").join("GameUserSettings.ini"),
            source_dir.join("Saved").join("Config").join("WindowsEditor").join("GameUserSettings.ini"),
        ];
        if let Some(ini_backup) = ini_candidates.into_iter().find(|p| p.exists()) {
            emit_progress(app, platform, "restoring-ini");
            for dest in epic_game_user_settings_paths() {
                copy_tree_safe(&ini_backup, &dest);
            }
            restored += 1;
        }
    }

    let mut account_id: Option<String> = None;
    let reg_file = source_dir.join("registry").join("AccountId.json");
    if let Ok(raw) = fs::read_to_string(&reg_file) {
        if let Ok(v) = serde_json::from_str::<Value>(&raw) {
            if let Some(s) = v.get("value").and_then(|x| x.as_str()) {
                if !s.is_empty() {
                    account_id = Some(s.to_string());
                }
            }
        }
    }
    if account_id.is_none() {
        account_id = derive_epic_account_id_from_backup(source_dir);
    }
    if let Some(id) = account_id {
        emit_progress(app, platform, "restoring-registry");
        write_epic_registry_id(&id);
        restored += 1;
    }

    let data_backup = if is_tcno {
        source_dir.join("Data")
    } else {
        source_dir.join("Saved").join("Data")
    };
    if data_backup.exists() {
        emit_progress(app, platform, "restoring-data");
        let live_data = epic_saved_dir().join("Data");
        remove_path_safe(&live_data);
        copy_tree_safe(&data_backup, &live_data);
        restored += 1;
    }

    emit_progress(app, platform, "clearing-webcache");
    clear_epic_web_caches();
    restored
}

// ===== Discord Identity & Login Watcher =====

#[derive(Clone, Debug)]
struct DiscordIdentity {
    id: Option<String>,
    username: Option<String>,
    has_token: bool,
    pending_login: bool,
}

fn read_discord_identity(base_dir: &Path, ignore_meta: bool) -> Option<DiscordIdentity> {
    if !base_dir.exists() {
        return None;
    }
    let mut meta_id: Option<String> = None;
    let mut meta_username: Option<String> = None;

    if !ignore_meta {
        let meta_path = base_dir.join("discord-meta.json");
        if let Ok(raw) = fs::read_to_string(&meta_path) {
            if let Ok(meta) = serde_json::from_str::<Value>(&raw) {
                if meta.get("pendingLogin").and_then(|v| v.as_bool()) == Some(true) {
                    return Some(DiscordIdentity {
                        id: None,
                        username: None,
                        has_token: false,
                        pending_login: true,
                    });
                }
                if let Some(id_val) = meta.get("id") {
                    let s = match id_val {
                        Value::String(x) => x.clone(),
                        Value::Number(n) => n.to_string(),
                        _ => String::new(),
                    };
                    if !s.is_empty() {
                        meta_id = Some(s);
                        meta_username = meta.get("username").and_then(|v| v.as_str()).map(|s| s.to_string());
                    }
                }
            }
        }
    }

    let mut id: Option<String> = None;
    let mut username: Option<String> = None;
    let mut has_token = false;

    let sentry_path = base_dir.join("sentry").join("scope_v3.json");
    if let Ok(raw) = fs::read_to_string(&sentry_path) {
        if let Ok(s) = serde_json::from_str::<Value>(&raw) {
            if let Some(u) = s.get("scope").and_then(|x| x.get("user")) {
                if let Some(uid) = u.get("id") {
                    let uid_str = match uid {
                        Value::String(x) => x.clone(),
                        Value::Number(n) => n.to_string(),
                        _ => String::new(),
                    };
                    if !uid_str.is_empty() {
                        id = Some(uid_str);
                        username = u.get("username").and_then(|v| v.as_str()).map(|x| x.to_string());
                    }
                }
            }
        }
    }

    let ldb_dir = base_dir.join("Local Storage").join("leveldb");
    if let Ok(entries) = fs::read_dir(&ldb_dir) {
        let mut files: Vec<String> = entries
            .flatten()
            .map(|e| e.file_name().to_string_lossy().into_owned())
            .filter(|f| f.ends_with(".ldb") || f.ends_with(".log"))
            .collect();
        files.sort();
        files.reverse();

        let tok_re = Regex::new(r"dQw4w9WgXcQ:[A-Za-z0-9+/=]{20,}").ok();
        let id_re = Regex::new(r#"\{\\"?(\d{15,22})\\?"#).ok();
        let id_re_simple = Regex::new(r#"\{"(\d{15,22})""#).ok();

        for fname in files {
            let Ok(bytes) = fs::read(ldb_dir.join(&fname)) else {
                continue;
            };
            let content: String = bytes.iter().map(|&b| b as char).collect();
            if let Some(ref re) = tok_re {
                if let Some(m) = re.find(&content) {
                    has_token = true;
                    if id.is_none() {
                        let start = m.end();
                        let end = (start + 220).min(content.len());
                        let after = &content[start..end];
                        if let Some(caps) = id_re_simple
                            .as_ref()
                            .and_then(|r| r.captures(after))
                            .or_else(|| id_re.as_ref().and_then(|r| r.captures(after)))
                        {
                            id = Some(caps[1].to_string());
                        }
                    }
                }
            }
            if username.is_none() {
                if let Some(ref uid) = id {
                    let pat = format!(r#"{}[\s\S]{{0,140}}?name[\s\S]{{0,10}}?"([a-zA-Z0-9_.]{{2,32}})""#, regex::escape(uid));
                    if let Ok(ure) = Regex::new(&pat) {
                        if let Some(caps) = ure.captures(&content) {
                            username = Some(caps[1].to_string());
                        }
                    }
                }
            }
        }
    }

    if id.is_none() {
        id = meta_id;
    }
    if username.is_none() {
        username = meta_username;
    }
    if id.is_none() && !has_token {
        return None;
    }
    Some(DiscordIdentity {
        id,
        username,
        has_token,
        pending_login: false,
    })
}

fn find_discord_slot_by_user_id(platform: &str, user_id: &str, exclude_slot: Option<&str>) -> Option<String> {
    if user_id.is_empty() {
        return None;
    }
    let plat_dir = sessions_dir().join(platform);
    let entries = fs::read_dir(&plat_dir).ok()?;
    for entry in entries.flatten() {
        let name = entry.file_name().to_string_lossy().into_owned();
        if exclude_slot == Some(name.as_str()) {
            continue;
        }
        let slot_dir = entry.path();
        if !slot_dir.is_dir() {
            continue;
        }
        if let Some(ident) = read_discord_identity(&slot_dir, false) {
            if ident.id.as_deref() == Some(user_id) {
                return Some(name);
            }
        }
    }
    None
}

fn get_other_discord_user_ids(platform: &str, exclude_slot: Option<&str>) -> HashSet<String> {
    let mut ids = HashSet::new();
    let plat_dir = sessions_dir().join(platform);
    let Ok(entries) = fs::read_dir(&plat_dir) else {
        return ids;
    };
    for entry in entries.flatten() {
        let name = entry.file_name().to_string_lossy().into_owned();
        if exclude_slot == Some(name.as_str()) {
            continue;
        }
        let slot_dir = entry.path();
        if !slot_dir.is_dir() {
            continue;
        }
        if let Some(ident) = read_discord_identity(&slot_dir, false) {
            if let Some(uid) = ident.id {
                ids.insert(uid);
            }
        }
    }
    ids
}

fn clear_discord_live_session(platform: &str) -> usize {
    let Some(spec) = get_platform_spec(platform) else {
        return 0;
    };
    let mut cleared = 0usize;
    for root in &spec.roots {
        if root.slot == "Local State" || root.slot == "settings.json" {
            continue;
        }
        if root.path.exists() {
            remove_path_safe(&root.path);
            cleared += 1;
        }
    }
    let live = discord_live_dir(platform);
    for rel in [
        "lockfile",
        "userDataCache.json",
        "IndexedDB",
        "WebStorage",
        "SharedStorage",
        "SharedStorage-wal",
        "DIPS",
        "DIPS-wal",
        "Service Worker",
    ] {
        remove_path_safe(&live.join(rel));
    }
    cleared
}

fn discord_watchers() -> &'static Mutex<HashMap<String, tauri::async_runtime::JoinHandle<()>>> {
    static MAP: OnceLock<Mutex<HashMap<String, tauri::async_runtime::JoinHandle<()>>>> = OnceLock::new();
    MAP.get_or_init(|| Mutex::new(HashMap::new()))
}

fn stop_discord_login_watcher(platform: &str) {
    if let Ok(mut map) = discord_watchers().lock() {
        if let Some(handle) = map.remove(platform) {
            handle.abort();
        }
    }
}

fn watch_discord_login_for_slot(
    app: AppHandle,
    platform: String,
    account_name: String,
    excluded_ids: HashSet<String>,
) {
    stop_discord_login_watcher(&platform);
    let plat_key = platform.clone();
    let handle = tauri::async_runtime::spawn(async move {
        let start = Instant::now();
        let max_dur = Duration::from_secs(5 * 60);
        let live_dir = discord_live_dir(&platform);

        loop {
            tokio::time::sleep(Duration::from_millis(2500)).await;
            if start.elapsed() > max_dur {
                break;
            }
            let state = read_platform_active_state();
            if let Some(active) = state.get(&platform) {
                if active != &account_name {
                    break;
                }
            }
            let Some(ident) = read_discord_identity(&live_dir, true) else {
                continue;
            };
            let Some(ref uid) = ident.id else {
                continue;
            };
            if !ident.has_token || excluded_ids.contains(uid) {
                continue;
            }

            tokio::time::sleep(Duration::from_millis(1200)).await;
            if let (Some(spec), Ok(slot_dir)) = (
                get_platform_spec(&platform),
                session_slot_dir(&platform, &account_name),
            ) {
                let _ = fs::create_dir_all(&slot_dir);
                save_session_from_platform(&app, &spec, &slot_dir, &platform);
            }
            break;
        }
    });

    if let Ok(mut map) = discord_watchers().lock() {
        map.insert(plat_key, handle);
    }
}

// ===== Launchers & Process Management =====

fn find_epic_launcher_exe() -> Option<PathBuf> {
    let candidates = [
        "C:\\Program Files (x86)\\Epic Games\\Launcher\\Portal\\Binaries\\Win64\\EpicGamesLauncher.exe",
        "C:\\Program Files (x86)\\Epic Games\\Launcher\\Portal\\Binaries\\Win32\\EpicGamesLauncher.exe",
        "C:\\Program Files\\Epic Games\\Launcher\\Portal\\Binaries\\Win64\\EpicGamesLauncher.exe",
    ];
    candidates.into_iter().map(PathBuf::from).find(|p| p.exists())
}

fn launch_discord_variant(folder_name: &str, exe_name: &str) -> bool {
    let base_dir = local_appdata().join(folder_name);
    let update_exe = base_dir.join("Update.exe");
    if update_exe.exists() {
        let ok = Command::new(&update_exe)
            .args([
                "--processStart",
                exe_name,
                "--process-start-args",
                "--disallow-popups",
            ])
            .env("DISCORD_DISALLOW_POPUPS", "1")
            .spawn()
            .is_ok();
        if ok {
            return true;
        }
    }
    if let Ok(entries) = fs::read_dir(&base_dir) {
        let mut app_dirs: Vec<String> = entries
            .flatten()
            .map(|e| e.file_name().to_string_lossy().into_owned())
            .filter(|d| d.starts_with("app-"))
            .collect();
        app_dirs.sort();
        app_dirs.reverse();
        for dir in app_dirs {
            let candidate = base_dir.join(&dir).join(exe_name);
            if candidate.exists() {
                if Command::new(&candidate)
                    .arg("--disallow-popups")
                    .env("DISCORD_DISALLOW_POPUPS", "1")
                    .spawn()
                    .is_ok()
                {
                    return true;
                }
            }
        }
    }
    false
}

pub fn launch_platform_internal(platform: &str) -> bool {
    match platform {
        "steam" => hidden_cmd("cmd").args(["/C", "start", "", "steam://"]).spawn().is_ok(),
        "xbox" => hidden_cmd("cmd").args(["/C", "start", "", "xbox:"]).spawn().is_ok(),
        "epic" => {
            if let Some(exe) = find_epic_launcher_exe() {
                Command::new(exe).spawn().is_ok()
            } else {
                hidden_cmd("cmd")
                    .args(["/C", "start", "", "com.epicgames.launcher://"])
                    .spawn()
                    .is_ok()
            }
        }
        "ea" => {
            let ea = Path::new("C:\\Program Files\\Electronic Arts\\EA Desktop\\EA Desktop\\EADesktop.exe");
            if ea.exists() {
                Command::new(ea).spawn().is_ok()
            } else {
                hidden_cmd("cmd").args(["/C", "start", "", "origin2://"]).spawn().is_ok()
            }
        }
        "riot" => {
            let riot = Path::new("C:\\Riot Games\\Riot Client\\RiotClientServices.exe");
            if riot.exists() {
                Command::new(riot).spawn().is_ok()
            } else {
                hidden_cmd("cmd").args(["/C", "start", "", "riotclient://"]).spawn().is_ok()
            }
        }
        "ubisoft" => hidden_cmd("cmd").args(["/C", "start", "", "uplay://"]).spawn().is_ok(),
        "battlenet" => hidden_cmd("cmd").args(["/C", "start", "", "battlenet://"]).spawn().is_ok(),
        "rockstar" => {
            let mut candidates: Vec<PathBuf> = Vec::new();
            let hklm = RegKey::predef(HKEY_LOCAL_MACHINE);
            for sub in [
                "SOFTWARE\\WOW6432Node\\Rockstar Games\\Launcher",
                "SOFTWARE\\Rockstar Games\\Launcher",
            ] {
                if let Ok(key) = hklm.open_subkey(sub) {
                    if let Ok(dir) = key.get_value::<String, _>("InstallFolder") {
                        candidates.push(PathBuf::from(&dir).join("LauncherPatcher.exe"));
                        candidates.push(PathBuf::from(&dir).join("Launcher.exe"));
                    }
                }
            }
            candidates.push(PathBuf::from("C:\\Program Files\\Rockstar Games\\Launcher\\LauncherPatcher.exe"));
            candidates.push(PathBuf::from("C:\\Program Files\\Rockstar Games\\Launcher\\Launcher.exe"));
            if let Some(exe) = candidates.into_iter().find(|p| p.exists()) {
                Command::new(exe).spawn().is_ok()
            } else {
                false
            }
        }
        "gog" => {
            let mut candidates: Vec<PathBuf> = Vec::new();
            let hklm = RegKey::predef(HKEY_LOCAL_MACHINE);
            for sub in [
                "SOFTWARE\\WOW6432Node\\GOG.com\\GalaxyClient\\paths",
                "SOFTWARE\\GOG.com\\GalaxyClient\\paths",
            ] {
                if let Ok(key) = hklm.open_subkey(sub) {
                    if let Ok(dir) = key.get_value::<String, _>("client") {
                        candidates.push(PathBuf::from(&dir).join("GalaxyClient.exe"));
                    }
                }
            }
            candidates.push(PathBuf::from("C:\\Program Files (x86)\\GOG Galaxy\\GalaxyClient.exe"));
            candidates.push(PathBuf::from("C:\\Program Files\\GOG Galaxy\\GalaxyClient.exe"));
            if let Some(exe) = candidates.into_iter().find(|p| p.exists()) {
                Command::new(exe).spawn().is_ok()
            } else {
                hidden_cmd("cmd").args(["/C", "start", "", "goggalaxy://"]).spawn().is_ok()
            }
        }
        "discord" => {
            if launch_discord_variant("Discord", "Discord.exe") {
                true
            } else {
                hidden_cmd("cmd").args(["/C", "start", "", "discord://"]).spawn().is_ok()
            }
        }
        "discord_canary" => launch_discord_variant("DiscordCanary", "DiscordCanary.exe"),
        _ => false,
    }
}

async fn kill_platform_processes(spec: &PlatformSpec) {
    for proc_name in spec.kill {
        let _ = hidden_cmd("taskkill")
            .args(["/F", "/IM", proc_name, "/T"])
            .output();
    }
    let max_wait = Duration::from_millis(spec.kill_delay_ms.max(2500));
    let start = Instant::now();
    while start.elapsed() < max_wait {
        tokio::time::sleep(Duration::from_millis(350)).await;
        let mut any_alive = false;
        for proc_name in spec.kill {
            if is_process_running_sync(proc_name) {
                any_alive = true;
                let _ = hidden_cmd("taskkill")
                    .args(["/F", "/IM", proc_name, "/T"])
                    .output();
            }
        }
        if !any_alive {
            break;
        }
    }
    tokio::time::sleep(Duration::from_millis(600)).await;
}

fn save_session_from_platform(
    app: &AppHandle,
    spec: &PlatformSpec,
    target_dir: &Path,
    platform: &str,
) -> usize {
    if platform == "epic" && spec.use_tcno_style {
        return save_epic_session_tcno(app, target_dir, platform);
    }
    let mut saved = 0usize;
    for root in &spec.roots {
        if !root.path.exists() {
            continue;
        }
        let dest_slot = target_dir.join(root.slot);
        emit_progress(app, platform, &format!("saving-{}", root.slot));
        remove_path_safe(&dest_slot);
        if copy_tree_safe(&root.path, &dest_slot) > 0 {
            saved += 1;
        }
    }

    if is_discord_platform(platform) && saved > 0 {
        let live_ident = read_discord_identity(&discord_live_dir(platform), true)
            .or_else(|| read_discord_identity(target_dir, true));
        if let Some(ident) = live_ident {
            if let Some(uid) = ident.id {
                let meta = json!({
                    "id": uid,
                    "username": ident.username,
                    "pendingLogin": false,
                    "savedAt": Utc::now().to_rfc3339()
                });
                let _ = fs::write(
                    target_dir.join("discord-meta.json"),
                    serde_json::to_string_pretty(&meta).unwrap_or_default(),
                );
            }
        }
    }
    saved
}

fn restore_session_to_platform(
    app: &AppHandle,
    spec: &PlatformSpec,
    source_dir: &Path,
    platform: &str,
) -> usize {
    let mut restored = 0usize;
    if is_discord_platform(platform) {
        clear_discord_live_session(platform);
    }

    if let Some(saved_root) = spec.roots.iter().find(|r| r.slot == "Saved") {
        if source_dir.join("Config").exists() && !source_dir.join("Saved").exists() {
            emit_progress(app, platform, "restoring-legacy");
            remove_path_safe(&saved_root.path);
            if copy_tree_safe(source_dir, &saved_root.path) > 0 {
                restored += 1;
            }
        }
    }

    for root in &spec.roots {
        let source_slot = source_dir.join(root.slot);
        if !source_slot.exists() {
            continue;
        }
        emit_progress(app, platform, &format!("restoring-{}", root.slot));
        remove_path_safe(&root.path);
        if copy_tree_safe(&source_slot, &root.path) > 0 {
            restored += 1;
        }
    }
    restored
}

fn resave_current_session_before_switch(
    app: &AppHandle,
    platform: &str,
    spec: &PlatformSpec,
    target_account: &str,
) {
    let plat_dir = sessions_dir().join(platform);
    if !plat_dir.exists() {
        return;
    }
    let mut current_name: Option<String> = None;

    if platform == "epic" {
        if let Some(live_id) = read_epic_registry_id() {
            if let Ok(entries) = fs::read_dir(&plat_dir) {
                for entry in entries.flatten() {
                    let name = entry.file_name().to_string_lossy().into_owned();
                    if name == target_account || !entry.path().is_dir() {
                        continue;
                    }
                    let slot_dir = entry.path();
                    let mut slot_id = fs::read_to_string(slot_dir.join("registry").join("AccountId.json"))
                        .ok()
                        .and_then(|s| serde_json::from_str::<Value>(&s).ok())
                        .and_then(|v| v.get("value").and_then(|x| x.as_str()).map(|s| s.to_string()));
                    if slot_id.is_none() {
                        slot_id = derive_epic_account_id_from_backup(&slot_dir);
                    }
                    if let Some(sid) = slot_id {
                        if sid.eq_ignore_ascii_case(&live_id) {
                            current_name = Some(name);
                            break;
                        }
                    }
                }
            }
        }
    } else if is_discord_platform(platform) {
        let Some(live_ident) = read_discord_identity(&discord_live_dir(platform), true) else {
            return;
        };
        let Some(ref uid) = live_ident.id else {
            return;
        };
        if !live_ident.has_token {
            return;
        }
        if let Some(matched) = find_discord_slot_by_user_id(platform, uid, None) {
            if matched != target_account {
                current_name = Some(matched);
            } else {
                return;
            }
        } else {
            let state = read_platform_active_state();
            if let Some(candidate) = state.get(platform) {
                if candidate != target_account {
                    let cand_dir = plat_dir.join(candidate);
                    if cand_dir.exists() {
                        let cand_ident = read_discord_identity(&cand_dir, false);
                        if cand_ident.is_none()
                            || cand_ident.as_ref().map(|x| x.pending_login || x.id.is_none()).unwrap_or(false)
                        {
                            current_name = Some(candidate.clone());
                        }
                    }
                }
            }
        }
        if current_name.is_none() {
            return;
        }
    } else {
        let state = read_platform_active_state();
        if let Some(active) = state.get(platform) {
            if active != target_account && plat_dir.join(active).exists() {
                current_name = Some(active.clone());
            }
        }
    }

    if let Some(curr) = current_name {
        emit_progress(app, platform, "resaving-current");
        save_session_from_platform(app, spec, &plat_dir.join(curr), platform);
    }
}

// ===== Tauri Commands =====

#[tauri::command]
pub async fn save_platform_session(
    app: AppHandle,
    platform: String,
    account_name: String,
) -> Value {
    let Some(spec) = get_platform_spec(&platform) else {
        return json!({ "success": false, "error": "Unknown platform." });
    };
    let target_dir = match session_slot_dir(&platform, &account_name) {
        Ok(d) => d,
        Err(e) => return json!({ "success": false, "error": e }),
    };
    let trimmed = account_name.trim().to_string();

    if is_discord_platform(&platform) {
        stop_discord_login_watcher(&platform);
    }
    kill_platform_processes(&spec).await;

    if is_discord_platform(&platform) {
        let live_ident = read_discord_identity(&discord_live_dir(&platform), true);
        let existing_owner = live_ident
            .as_ref()
            .and_then(|i| i.id.as_deref())
            .and_then(|uid| find_discord_slot_by_user_id(&platform, uid, Some(&trimmed)));

        let lacks_token = live_ident.as_ref().map(|i| !i.has_token).unwrap_or(true);
        if existing_owner.is_some() || lacks_token {
            if let (Some(ref owner), Some(ref ident)) = (&existing_owner, &live_ident) {
                if ident.has_token {
                    if let Ok(existing_dir) = session_slot_dir(&platform, owner) {
                        save_session_from_platform(&app, &spec, &existing_dir, &platform);
                    }
                }
            }
            remove_path_safe(&target_dir);
            let _ = fs::create_dir_all(&target_dir);
            let meta = json!({ "pendingLogin": true, "createdAt": Utc::now().to_rfc3339() });
            let _ = fs::write(
                target_dir.join("discord-meta.json"),
                serde_json::to_string_pretty(&meta).unwrap_or_default(),
            );
            clear_discord_live_session(&platform);

            let mut state = read_platform_active_state();
            state.insert(platform.clone(), trimmed.clone());
            write_platform_active_state(&state);

            let mut excluded = get_other_discord_user_ids(&platform, Some(&trimmed));
            if let Some(uid) = live_ident.and_then(|i| i.id) {
                excluded.insert(uid);
            }
            launch_platform_internal(&platform);
            watch_discord_login_for_slot(app, platform, trimmed, excluded);

            return json!({
                "success": true,
                "needsNewLogin": true,
                "existingAccount": existing_owner
            });
        }
    }

    let created_dir = !target_dir.exists();
    if created_dir {
        let _ = fs::create_dir_all(&target_dir);
    }
    let saved_count = save_session_from_platform(&app, &spec, &target_dir, &platform);
    if saved_count == 0 {
        if created_dir {
            remove_path_safe(&target_dir);
        }
        return json!({
            "success": false,
            "error": "Platform data not found. Open the launcher, log in, then save the session again."
        });
    }

    let mut state = read_platform_active_state();
    state.insert(platform.clone(), trimmed);
    write_platform_active_state(&state);

    if is_discord_platform(&platform) {
        launch_platform_internal(&platform);
    }
    json!({ "success": true, "savedSlots": saved_count })
}

#[tauri::command]
pub async fn switch_platform_session(
    app: AppHandle,
    platform: String,
    account_name: String,
) -> Value {
    let Some(spec) = get_platform_spec(&platform) else {
        return json!({ "success": false, "error": "Unknown platform." });
    };
    let source_dir = match session_slot_dir(&platform, &account_name) {
        Ok(d) => d,
        Err(e) => return json!({ "success": false, "error": e }),
    };
    if !source_dir.exists() {
        return json!({ "success": false, "error": "Session not found." });
    }
    let trimmed = account_name.trim().to_string();

    if is_discord_platform(&platform) {
        stop_discord_login_watcher(&platform);
    }
    kill_platform_processes(&spec).await;

    resave_current_session_before_switch(&app, &platform, &spec, &trimmed);

    if is_discord_platform(&platform) {
        let target_ident = read_discord_identity(&source_dir, false);
        let duplicate_owner = target_ident
            .as_ref()
            .and_then(|i| i.id.as_deref())
            .and_then(|uid| find_discord_slot_by_user_id(&platform, uid, Some(&trimmed)));

        let is_duplicate = if let (Some(ref dup), Some(ref ident)) = (&duplicate_owner, &target_ident) {
            match ident.username.as_deref() {
                None => true,
                Some(u) => dup.eq_ignore_ascii_case(u) || !trimmed.eq_ignore_ascii_case(u),
            }
        } else {
            false
        };

        let needs_login = target_ident
            .as_ref()
            .map(|i| i.pending_login || !i.has_token)
            .unwrap_or(true)
            || is_duplicate;

        if needs_login {
            remove_path_safe(&source_dir);
            let _ = fs::create_dir_all(&source_dir);
            let meta = json!({ "pendingLogin": true, "createdAt": Utc::now().to_rfc3339() });
            let _ = fs::write(
                source_dir.join("discord-meta.json"),
                serde_json::to_string_pretty(&meta).unwrap_or_default(),
            );
            clear_discord_live_session(&platform);

            let mut state = read_platform_active_state();
            state.insert(platform.clone(), trimmed.clone());
            write_platform_active_state(&state);

            let mut excluded = get_other_discord_user_ids(&platform, Some(&trimmed));
            if let Some(uid) = target_ident.and_then(|i| i.id) {
                excluded.insert(uid);
            }
            tokio::time::sleep(Duration::from_millis(spec.launch_delay_ms)).await;
            launch_platform_internal(&platform);
            watch_discord_login_for_slot(app, platform, trimmed, excluded);

            return json!({
                "success": true,
                "restored": 1,
                "launched": true,
                "needsNewLogin": true
            });
        }
    }

    let restored = if platform == "epic" && spec.use_tcno_style {
        restore_epic_unified(&app, &source_dir, &platform)
    } else {
        restore_session_to_platform(&app, &spec, &source_dir, &platform)
    };
    if restored == 0 {
        return json!({
            "success": false,
            "error": "Session backup is empty or corrupted. Save the session again."
        });
    }

    let mut state = read_platform_active_state();
    state.insert(platform.clone(), trimmed);
    write_platform_active_state(&state);

    tokio::time::sleep(Duration::from_millis(spec.launch_delay_ms)).await;
    launch_platform_internal(&platform);

    json!({ "success": true, "restored": restored, "launched": true })
}

#[tauri::command]
pub fn launch_platform(platform: String) -> Value {
    let ok = launch_platform_internal(&platform);
    json!({ "success": ok })
}

#[tauri::command]
pub async fn platform_prepare_new_account(app: AppHandle, platform: String) -> Value {
    let Some(spec) = get_platform_spec(&platform) else {
        return json!({ "success": false, "error": "Unknown platform." });
    };
    if is_discord_platform(&platform) {
        stop_discord_login_watcher(&platform);
    }
    kill_platform_processes(&spec).await;

    let result = if platform == "epic" && spec.use_tcno_style {
        let mut backed_up: Option<String> = None;
        if let Some(live_id) = read_epic_registry_id() {
            let plat_dir = sessions_dir().join(&platform);
            if let Ok(entries) = fs::read_dir(&plat_dir) {
                for entry in entries.flatten() {
                    let slot_dir = entry.path();
                    if !slot_dir.is_dir() {
                        continue;
                    }
                    let name = entry.file_name().to_string_lossy().into_owned();
                    let mut slot_id = fs::read_to_string(slot_dir.join("registry").join("AccountId.json"))
                        .ok()
                        .and_then(|s| serde_json::from_str::<Value>(&s).ok())
                        .and_then(|v| v.get("value").and_then(|x| x.as_str()).map(|s| s.to_string()));
                    if slot_id.is_none() {
                        slot_id = derive_epic_account_id_from_backup(&slot_dir);
                    }
                    if let Some(sid) = slot_id {
                        if sid.eq_ignore_ascii_case(&live_id) {
                            save_session_from_platform(&app, &spec, &slot_dir, &platform);
                            backed_up = Some(name);
                            break;
                        }
                    }
                }
            }
        }
        for ini in epic_game_user_settings_paths() {
            remove_path_safe(&ini);
        }
        delete_epic_registry_id();
        clear_epic_web_caches();
        clear_epic_caches();
        json!({ "success": true, "backedUp": backed_up })
    } else if is_discord_platform(&platform) {
        if let Some(live_ident) = read_discord_identity(&discord_live_dir(&platform), true) {
            if let Some(uid) = live_ident.id {
                if let Some(matched) = find_discord_slot_by_user_id(&platform, &uid, None) {
                    if let Ok(slot_dir) = session_slot_dir(&platform, &matched) {
                        save_session_from_platform(&app, &spec, &slot_dir, &platform);
                    }
                }
            }
        }
        let cleared = clear_discord_live_session(&platform);
        let mut state = read_platform_active_state();
        if state.remove(&platform).is_some() {
            write_platform_active_state(&state);
        }
        json!({ "success": true, "cleared": cleared })
    } else {
        let mut cleared = 0usize;
        for root in &spec.roots {
            if root.path.exists() {
                remove_path_safe(&root.path);
                cleared += 1;
            }
        }
        let mut state = read_platform_active_state();
        if state.remove(&platform).is_some() {
            write_platform_active_state(&state);
        }
        json!({ "success": true, "cleared": cleared })
    };

    launch_platform_internal(&platform);
    result
}

#[tauri::command]
pub fn is_platform_running(platform: String) -> bool {
    let Some(spec) = get_platform_spec(&platform) else {
        return false;
    };
    is_process_running_sync(spec.process)
}

#[tauri::command]
pub fn get_platform_active_state() -> HashMap<String, String> {
    read_platform_active_state()
}

#[tauri::command]
pub fn set_platform_active_state(
    platform: String,
    account_name: Option<String>,
) -> HashMap<String, String> {
    let mut state = read_platform_active_state();
    match account_name {
        Some(name) if !name.trim().is_empty() => {
            state.insert(platform, name);
        }
        _ => {
            state.remove(&platform);
        }
    }
    write_platform_active_state(&state);
    state
}

#[tauri::command]
pub fn get_platform_sessions() -> HashMap<String, Vec<String>> {
    let mut sessions = HashMap::new();
    let base = sessions_dir();
    for &plat in KNOWN_PLATFORMS {
        let mut list = Vec::new();
        let pdir = base.join(plat);
        if let Ok(entries) = fs::read_dir(&pdir) {
            for entry in entries.flatten() {
                if entry.path().is_dir() {
                    list.push(entry.file_name().to_string_lossy().into_owned());
                }
            }
        }
        sessions.insert(plat.to_string(), list);
    }
    sessions
}

#[tauri::command]
pub fn delete_platform_session(platform: String, account_name: String) -> Value {
    match session_slot_dir(&platform, &account_name) {
        Ok(dir) => {
            remove_path_safe(&dir);
            json!({ "success": true })
        }
        Err(e) => json!({ "success": false, "error": e }),
    }
}

#[tauri::command]
pub fn rename_platform_session(platform: String, old_name: String, new_name: String) -> Value {
    let old_dir = match session_slot_dir(&platform, &old_name) {
        Ok(d) => d,
        Err(e) => return json!({ "success": false, "error": e }),
    };
    let new_dir = match session_slot_dir(&platform, &new_name) {
        Ok(d) => d,
        Err(e) => return json!({ "success": false, "error": e }),
    };
    if old_dir == new_dir {
        return json!({ "success": true });
    }
    if new_dir.exists() {
        return json!({ "success": false, "error": "This name already exists." });
    }
    if old_dir.exists() {
        if let Err(e) = fs::rename(&old_dir, &new_dir) {
            return json!({ "success": false, "error": e.to_string() });
        }
    }
    json!({ "success": true })
}

/// Game launchers closed by "Kill All Launchers".
/// Deliberately excludes Discord / Discord Canary so voice calls are never dropped.
pub(crate) const LAUNCHER_KILL_GROUPS: &[(&str, &[&str])] = &[
    ("Steam", &["steam.exe", "steamwebhelper.exe"]),
    (
        "Epic Games",
        &[
            "EpicGamesLauncher.exe",
            "EpicWebHelper.exe",
            "EpicOnlineServicesUserHelper.exe",
            "EpicOnlineServicesHost.exe",
            "EpicOnlineServices.exe",
        ],
    ),
    (
        "Riot Games",
        &[
            "RiotClientServices.exe",
            "RiotClientUx.exe",
            "RiotClientCrashHandler.exe",
        ],
    ),
    (
        "EA App",
        &["EADesktop.exe", "EABackgroundService.exe", "Link2EA.exe"],
    ),
    (
        "Ubisoft Connect",
        &["upc.exe", "UplayWebCore.exe", "UbisoftGameLauncher.exe"],
    ),
    (
        "Battle.net",
        &["Battle.net.exe", "Agent.exe", "Battle.net Launcher.exe"],
    ),
    (
        "Rockstar Games",
        &[
            "Launcher.exe",
            "LauncherPatcher.exe",
            "SocialClubHelper.exe",
            "RockstarErrorHandler.exe",
        ],
    ),
    (
        "GOG Galaxy",
        &[
            "GalaxyClient.exe",
            "GalaxyClient Helper.exe",
            "GOG Galaxy Notifications Renderer.exe",
            "GalaxyCommunication.exe",
        ],
    ),
    ("Xbox", &["XboxPcApp.exe", "XboxAppServices.exe"]),
];

#[tauri::command]
pub async fn kill_all_launchers() -> Value {
    let (running, used_before) =
        tauri::async_runtime::spawn_blocking(running_processes_lower_and_mem)
            .await
            .unwrap_or_else(|_| (HashSet::new(), 0));

    let mut closed_launchers: Vec<String> = Vec::new();
    let mut to_kill: Vec<&'static str> = Vec::new();

    for &(label, procs) in LAUNCHER_KILL_GROUPS {
        let mut group_running = false;
        for &p in procs {
            if running.contains(&p.to_ascii_lowercase()) {
                group_running = true;
                to_kill.push(p);
            }
        }
        if group_running {
            closed_launchers.push(label.to_string());
        }
    }

    if to_kill.is_empty() {
        return json!({
            "success": true,
            "closedLaunchers": [],
            "closedCount": 0,
            "killedProcesses": 0,
            "freedMB": 0
        });
    }

    let killed_count = to_kill.len();
    let _ = tauri::async_runtime::spawn_blocking(move || {
        for proc_name in to_kill {
            let _ = hidden_cmd("taskkill")
                .args(["/F", "/IM", proc_name, "/T"])
                .output();
        }
    })
    .await;

    tokio::time::sleep(Duration::from_millis(900)).await;

    let used_after = tauri::async_runtime::spawn_blocking(current_used_memory_bytes)
        .await
        .unwrap_or(used_before);
    let freed_mb = used_before.saturating_sub(used_after) / (1024 * 1024);

    json!({
        "success": true,
        "closedLaunchers": closed_launchers,
        "closedCount": closed_launchers.len(),
        "killedProcesses": killed_count,
        "freedMB": freed_mb
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn recognizes_all_supported_platforms_including_rockstar_and_gog() {
        for &plat in KNOWN_PLATFORMS {
            let spec = get_platform_spec(plat).expect("known platform must have spec");
            assert!(!spec.process.is_empty());
            assert!(!spec.roots.is_empty());
        }
        assert!(get_platform_spec("rockstar").is_some());
        assert!(get_platform_spec("gog").is_some());
        assert!(get_platform_spec("nonexistent_launcher").is_none());
    }

    #[test]
    fn kill_all_launchers_covers_game_launchers_and_preserves_discord() {
        assert!(LAUNCHER_KILL_GROUPS.len() >= 9);
        for &(label, procs) in LAUNCHER_KILL_GROUPS {
            assert!(!label.to_ascii_lowercase().contains("discord"));
            for &p in procs {
                assert!(!p.to_ascii_lowercase().contains("discord"));
            }
        }
    }
}
