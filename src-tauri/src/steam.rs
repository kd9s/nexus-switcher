use crate::storage::{hidden_cmd, read_app_json, write_atomic};
use crate::vdf::{get_ci, get_str_ci, parse_vdf, read_text_file, remove_vdf_user_block};
use base64::engine::general_purpose::STANDARD as BASE64;
use base64::Engine;
use serde_json::{json, Map, Value};
use std::collections::{HashMap, HashSet};
use std::env;
use std::fs;
use std::path::{Path, PathBuf};
use std::process::Command;
use std::sync::{Mutex, OnceLock};
use std::time::{Duration, SystemTime};
use winreg::enums::*;
use winreg::RegKey;

const STEAM_ID64_BASE: u64 = 76561197960265728;

fn steam_launch_mode_state() -> &'static Mutex<String> {
    static MODE: OnceLock<Mutex<String>> = OnceLock::new();
    MODE.get_or_init(|| Mutex::new("normal".to_string()))
}

pub fn get_saved_steam_launch_mode() -> String {
    steam_launch_mode_state()
        .lock()
        .map(|g| g.clone())
        .unwrap_or_else(|_| "normal".to_string())
}

#[tauri::command]
pub fn set_steam_launch_mode(mode: String) {
    let valid = match mode.as_str() {
        "silent" | "bigpicture" | "nofriends" => mode,
        _ => "normal".to_string(),
    };
    if let Ok(mut guard) = steam_launch_mode_state().lock() {
        *guard = valid;
    }
}

/// Returns sorted (account_name, display_label) pairs for Tray Quick-Switch.
pub fn list_steam_accounts_for_tray() -> Vec<(String, String)> {
    let mut by_account: HashMap<String, (String, String)> = HashMap::new();

    // 1. Persisted catalog
    let catalog = read_app_json("steam-accounts-catalog.json".to_string());
    if let Some(obj) = catalog.as_object() {
        for (_id, u) in obj {
            let acc = get_str_ci(u, "AccountName").unwrap_or_default().trim().to_string();
            if acc.is_empty() {
                continue;
            }
            let persona = get_str_ci(u, "PersonaName").unwrap_or_default().trim().to_string();
            let label = if !persona.is_empty() && !persona.eq_ignore_ascii_case(&acc) {
                format!("{} ({})", persona, acc)
            } else {
                acc.clone()
            };
            by_account.insert(acc.to_ascii_lowercase(), (acc, label));
        }
    }

    // 2. Live loginusers.vdf
    if let Some(steam_path) = find_steam_path() {
        let vdf_path = Path::new(&steam_path).join("config").join("loginusers.vdf");
        if let Ok(content) = read_text_file(&vdf_path) {
            for (_id, u) in parse_loginusers_map(&content) {
                let acc = get_str_ci(&u, "AccountName").unwrap_or_default().trim().to_string();
                if acc.is_empty() {
                    continue;
                }
                let persona = get_str_ci(&u, "PersonaName").unwrap_or_default().trim().to_string();
                let label = if !persona.is_empty() && !persona.eq_ignore_ascii_case(&acc) {
                    format!("{} ({})", persona, acc)
                } else {
                    acc.clone()
                };
                by_account.insert(acc.to_ascii_lowercase(), (acc, label));
            }
        }
    }

    let mut list: Vec<(String, String)> = by_account.into_values().collect();
    list.sort_by_key(|a| a.1.to_ascii_lowercase());
    list
}

fn resolve_steam_install(candidate: &str) -> Option<String> {
    let cleaned = candidate.trim().trim_end_matches(&['\\', '/'][..]);
    if cleaned.is_empty() {
        return None;
    }
    let exe = Path::new(cleaned).join("steam.exe");
    if exe.exists() {
        Some(cleaned.to_string())
    } else {
        None
    }
}

pub fn find_steam_path() -> Option<String> {
    let hkcu = RegKey::predef(HKEY_CURRENT_USER);
    if let Ok(key) = hkcu.open_subkey("Software\\Valve\\Steam") {
        if let Ok(val) = key.get_value::<String, _>("SteamPath") {
            let normalized = val.replace('/', "\\");
            if let Some(found) = resolve_steam_install(&normalized) {
                return Some(found);
            }
        }
    }
    let pf86 = env::var("ProgramFiles(x86)").unwrap_or_else(|_| "C:\\Program Files (x86)".to_string());
    let pf = env::var("ProgramFiles").unwrap_or_else(|_| "C:\\Program Files".to_string());
    resolve_steam_install(&format!("{}\\Steam", pf86))
        .or_else(|| resolve_steam_install(&format!("{}\\Steam", pf)))
}

pub fn steam_library_roots(steam_path: &str) -> Vec<PathBuf> {
    let mut roots: Vec<PathBuf> = Vec::new();
    let mut push_unique = |candidate: &str| {
        let cleaned = candidate.trim().trim_end_matches(&['\\', '/'][..]).replace('/', "\\");
        if cleaned.is_empty() {
            return;
        }
        let p = PathBuf::from(&cleaned);
        if !p.exists() {
            return;
        }
        let lower = cleaned.to_ascii_lowercase();
        if !roots.iter().any(|r| r.to_string_lossy().to_ascii_lowercase() == lower) {
            roots.push(p);
        }
    };

    push_unique(steam_path);
    let lib_vdf_path = Path::new(steam_path).join("steamapps").join("libraryfolders.vdf");
    if let Ok(content) = read_text_file(&lib_vdf_path) {
        let parsed = parse_vdf(&content);
        if let Some(folders) = get_ci(&parsed, "libraryfolders").and_then(|v| v.as_object()) {
            for (_k, lib) in folders {
                if let Some(s) = lib.as_str() {
                    push_unique(s);
                } else if let Some(p) = get_str_ci(lib, "path") {
                    push_unique(&p);
                }
            }
        }
    }
    roots
}

fn normalize_steam_users(raw: &Value) -> Map<String, Value> {
    let mut out = Map::new();
    let Some(obj) = raw.as_object() else {
        return out;
    };
    for (steam_id, entry) in obj {
        let Some(u) = entry.as_object() else {
            continue;
        };
        let account_name = get_str_ci(entry, "AccountName")
            .unwrap_or_default()
            .trim()
            .to_string();
        if account_name.is_empty() {
            continue;
        }
        let persona = get_str_ci(entry, "PersonaName")
            .unwrap_or_default()
            .trim()
            .to_string();
        let persona_name = if persona.is_empty() {
            account_name.clone()
        } else {
            persona
        };
        let mut norm = u.clone();
        norm.insert("AccountName".into(), Value::String(account_name));
        norm.insert("PersonaName".into(), Value::String(persona_name));
        norm.insert(
            "MostRecent".into(),
            Value::String(get_str_ci(entry, "MostRecent").unwrap_or_default()),
        );
        norm.insert(
            "RememberPassword".into(),
            Value::String(get_str_ci(entry, "RememberPassword").unwrap_or_default()),
        );
        norm.insert(
            "AllowAutoLogin".into(),
            Value::String(get_str_ci(entry, "AllowAutoLogin").unwrap_or_default()),
        );
        out.insert(steam_id.clone(), Value::Object(norm));
    }
    out
}

fn parse_loginusers_map(vdf_content: &str) -> Map<String, Value> {
    let parsed = parse_vdf(vdf_content);
    if let Some(users) = get_ci(&parsed, "users") {
        return normalize_steam_users(users);
    }
    normalize_steam_users(&parsed)
}

// ===== Tauri Commands =====

#[tauri::command]
pub fn get_steam_path() -> Option<String> {
    find_steam_path()
}

#[tauri::command]
pub fn get_current_steam_account() -> Option<String> {
    let hkcu = RegKey::predef(HKEY_CURRENT_USER);
    let key = hkcu.open_subkey("Software\\Valve\\Steam").ok()?;
    let val = key.get_value::<String, _>("AutoLoginUser").ok()?;
    let trimmed = val.trim().to_string();
    if trimmed.is_empty() { None } else { Some(trimmed) }
}

#[tauri::command]
pub fn load_steam_vdf_users() -> Value {
    let Some(steam_path) = find_steam_path() else {
        return json!({});
    };
    let vdf_path = Path::new(&steam_path).join("config").join("loginusers.vdf");
    let Ok(content) = read_text_file(&vdf_path) else {
        return json!({});
    };
    Value::Object(parse_loginusers_map(&content))
}

#[derive(Clone)]
struct CachedAvatar {
    modified: Option<SystemTime>,
    len: u64,
    data_url: String,
}

fn avatar_cache() -> &'static Mutex<HashMap<PathBuf, CachedAvatar>> {
    static CACHE: OnceLock<Mutex<HashMap<PathBuf, CachedAvatar>>> = OnceLock::new();
    CACHE.get_or_init(|| Mutex::new(HashMap::new()))
}

fn load_avatar_data_url(img_path: &Path) -> Option<String> {
    let meta = fs::metadata(img_path).ok()?;
    let len = meta.len();
    if len == 0 {
        return None;
    }
    let modified = meta.modified().ok();

    if let Some(hit) = avatar_cache()
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .get(img_path)
        .filter(|entry| entry.len == len && entry.modified == modified)
        .map(|entry| entry.data_url.clone())
    {
        return Some(hit);
    }

    let bytes = fs::read(img_path).ok()?;
    if bytes.is_empty() {
        return None;
    }
    let data_url = format!("data:image/png;base64,{}", BASE64.encode(&bytes));
    let mut cache = avatar_cache().lock().unwrap_or_else(|e| e.into_inner());
    if cache.len() >= 256 {
        cache.clear();
    }
    cache.insert(
        img_path.to_path_buf(),
        CachedAvatar {
            modified,
            len,
            data_url: data_url.clone(),
        },
    );
    Some(data_url)
}

#[tauri::command]
pub fn get_steam_avatars(steam_ids: Vec<String>) -> HashMap<String, String> {
    let mut map = HashMap::new();
    let Some(steam_path) = find_steam_path() else {
        return map;
    };
    let cache_dir = Path::new(&steam_path).join("config").join("avatarcache");
    for id in steam_ids {
        let clean: String = id.chars().filter(|c| c.is_ascii_digit()).collect();
        if clean.is_empty() {
            continue;
        }
        let img_path = cache_dir.join(format!("{}.png", clean));
        if let Some(data_url) = load_avatar_data_url(&img_path) {
            map.insert(id, data_url);
        }
    }
    map
}

#[tauri::command]
pub fn build_game_ownership_map(id_to_account: HashMap<String, String>) -> Value {
    let mut ownership_map: HashMap<String, String> = HashMap::new();
    let mut account_stats = Map::new();

    let Some(steam_path) = find_steam_path() else {
        return json!({ "ownershipMap": ownership_map, "accountStats": account_stats });
    };
    if id_to_account.is_empty() {
        return json!({ "ownershipMap": ownership_map, "accountStats": account_stats });
    }

    let userdata_dir = Path::new(&steam_path).join("userdata");
    let Ok(entries) = fs::read_dir(&userdata_dir) else {
        return json!({ "ownershipMap": ownership_map, "accountStats": account_stats });
    };

    for entry in entries.flatten() {
        let folder = entry.file_name().to_string_lossy().into_owned();
        let Ok(id32) = folder.parse::<u64>() else {
            continue;
        };
        if id32 == 0 {
            continue;
        }
        let steam_id64 = (id32 + STEAM_ID64_BASE).to_string();
        let Some(account_name) = id_to_account.get(&steam_id64) else {
            continue;
        };
        let user_path = entry.path();
        if !user_path.is_dir() {
            continue;
        }

        let mut game_ids: HashSet<String> = HashSet::new();
        let mut wallet_balance: Option<String> = None;
        let mut wallet_currency: Option<String> = None;

        // Method 1: Scan app subfolders in userdata/<id32>/
        if let Ok(app_entries) = fs::read_dir(&user_path) {
            for app_e in app_entries.flatten() {
                let app_id = app_e.file_name().to_string_lossy().into_owned();
                if app_id != "0" && app_id != "7" && app_id.chars().all(|c| c.is_ascii_digit()) {
                    game_ids.insert(app_id.clone());
                    ownership_map
                        .entry(app_id)
                        .or_insert_with(|| account_name.clone());
                }
            }
        }

        // Method 2: Parse localconfig.vdf
        let local_cfg = user_path.join("config").join("localconfig.vdf");
        if let Ok(content) = read_text_file(&local_cfg) {
            let parsed = parse_vdf(&content);
            if let Some(root) = get_ci(&parsed, "UserLocalConfigStore") {
                let steam_node = get_ci(root, "Software")
                    .and_then(|v| get_ci(v, "Valve"))
                    .and_then(|v| get_ci(v, "Steam"));

                if let Some(apps) = steam_node
                    .and_then(|v| get_ci(v, "apps"))
                    .and_then(|v| v.as_object())
                {
                    for app_id in apps.keys() {
                        if app_id != "0" {
                            game_ids.insert(app_id.clone());
                            ownership_map
                                .entry(app_id.clone())
                                .or_insert_with(|| account_name.clone());
                        }
                    }
                }

                wallet_balance = get_str_ci(root, "WalletBalance")
                    .or_else(|| steam_node.and_then(|s| get_str_ci(s, "WalletBalance")))
                    .or_else(|| {
                        get_ci(root, "System").and_then(|sys| get_str_ci(sys, "WalletBalance"))
                    })
                    .or_else(|| {
                        steam_node
                            .and_then(|s| get_ci(s, "News"))
                            .and_then(|n| get_str_ci(n, "WalletBalance"))
                    });

                wallet_currency = get_ci(root, "System")
                    .and_then(|sys| get_str_ci(sys, "PreferredCurrency"))
                    .or_else(|| {
                        steam_node
                            .and_then(|s| get_ci(s, "News"))
                            .and_then(|n| get_str_ci(n, "WalletCurrency"))
                    })
                    .or_else(|| {
                        steam_node
                            .and_then(|s| get_ci(s, "NotifyAvailableGames"))
                            .and_then(|n| get_str_ci(n, "Currency"))
                    });
            }
        }

        account_stats.insert(
            steam_id64,
            json!({
                "gameCount": game_ids.len(),
                "walletBalance": wallet_balance,
                "walletCurrency": wallet_currency
            }),
        );
    }

    json!({
        "ownershipMap": ownership_map,
        "accountStats": account_stats
    })
}

#[tauri::command]
pub async fn switch_steam_account(
    account_name: String,
    app_id: Option<String>,
    launch_mode: Option<String>,
) -> Value {
    let clean_name: String = account_name
        .chars()
        .filter(|c| !matches!(c, '"' | '\r' | '\n' | '&' | '%'))
        .collect();
    if clean_name.is_empty() {
        return json!({ "success": false, "error": "Invalid account name" });
    }
    let Some(steam_path) = find_steam_path() else {
        return json!({ "success": false, "error": "Steam path not found" });
    };
    let exe_path = Path::new(&steam_path).join("steam.exe");
    if !exe_path.exists() {
        return json!({ "success": false, "error": "steam.exe not found" });
    }

    let _ = hidden_cmd("taskkill")
        .args(["/F", "/IM", "steam.exe", "/IM", "steamwebhelper.exe", "/T"])
        .output();

    tokio::time::sleep(Duration::from_millis(1500)).await;

    let hkcu = RegKey::predef(HKEY_CURRENT_USER);
    let Ok((steam_key, _)) = hkcu.create_subkey("Software\\Valve\\Steam") else {
        return json!({ "success": false, "error": "Failed to open Steam registry key" });
    };
    let _ = steam_key.delete_value("StartupModeTmp");
    let _ = steam_key.delete_value("StartupModeTmpIsValid");
    if let Err(e) = steam_key.set_value("AutoLoginUser", &clean_name) {
        return json!({ "success": false, "error": e.to_string() });
    }
    let _ = steam_key.set_value("RememberPassword", &1u32);
    let _ = steam_key.set_value("StartupMode", &0u32);

    let mode = launch_mode.unwrap_or_else(get_saved_steam_launch_mode);
    let mut cmd = Command::new(&exe_path);
    match mode.as_str() {
        "silent" => {
            cmd.arg("-silent");
        }
        "bigpicture" => {
            cmd.arg("-bigpicture");
        }
        "nofriends" => {
            cmd.args(["-nochatui", "-nofriendsui"]);
        }
        _ => {}
    }
    if let Some(aid) = app_id {
        let digits: String = aid.chars().filter(|c| c.is_ascii_digit()).collect();
        if !digits.is_empty() {
            cmd.args(["-applaunch", &digits]);
        }
    }
    match cmd.spawn() {
        Ok(_) => json!({ "success": true, "accountName": clean_name, "launchMode": mode }),
        Err(e) => json!({ "success": false, "error": e.to_string() }),
    }
}

#[tauri::command]
pub fn delete_steam_account_vdf(steam_id: String) -> Value {
    let Some(steam_path) = find_steam_path() else {
        return json!({ "success": true });
    };
    let vdf_path = Path::new(&steam_path).join("config").join("loginusers.vdf");
    if !vdf_path.exists() {
        return json!({ "success": true });
    }
    let backup_path = PathBuf::from(format!("{}.nexus.bak", vdf_path.to_string_lossy()));
    let Ok(original) = read_text_file(&vdf_path) else {
        return json!({ "success": false });
    };
    let before = parse_loginusers_map(&original);
    let still_there = before.contains_key(&steam_id);
    if fs::write(&backup_path, &original).is_err() {
        return json!({ "success": false });
    }

    if let Some(next) = remove_vdf_user_block(&original, &steam_id) {
        let after = parse_loginusers_map(&next);
        if after.len() + 1 == before.len()
            && !after.contains_key(&steam_id)
            && write_atomic(&vdf_path, &next).is_ok()
        {
            return json!({ "success": true });
        }
    }

    if backup_path.exists() {
        let _ = fs::copy(&backup_path, &vdf_path);
    }
    json!({ "success": !still_there })
}

#[tauri::command]
pub fn read_steam_acf_data(game_id: String) -> Value {
    let app_id: String = game_id.chars().filter(|c| c.is_ascii_digit()).collect();
    if app_id.is_empty() {
        return Value::Null;
    }
    let Some(steam_path) = find_steam_path() else {
        return Value::Null;
    };
    for root in steam_library_roots(&steam_path) {
        let acf_path = root
            .join("steamapps")
            .join(format!("appmanifest_{}.acf", app_id));
        if !acf_path.exists() {
            continue;
        }
        let Ok(content) = read_text_file(&acf_path) else {
            continue;
        };
        let parsed = parse_vdf(&content);
        let Some(state) = get_ci(&parsed, "AppState") else {
            continue;
        };
        let install_name = get_str_ci(state, "installdir").unwrap_or_default();
        let install_dir = if install_name.is_empty() {
            Value::Null
        } else {
            Value::String(
                root.join("steamapps")
                    .join("common")
                    .join(&install_name)
                    .to_string_lossy()
                    .into_owned(),
            )
        };
        let size = get_str_ci(state, "SizeOnDisk")
            .and_then(|s| s.parse::<u64>().ok())
            .unwrap_or(0);
        let updated = get_str_ci(state, "LastUpdated")
            .and_then(|s| s.parse::<u64>().ok())
            .unwrap_or(0);
        return json!({
            "name": get_str_ci(state, "name").unwrap_or_default(),
            "installDir": install_dir,
            "sizeOnDisk": size,
            "lastUpdated": updated,
            "lastOwner": get_str_ci(state, "LastOwner").unwrap_or_default(),
            "buildId": get_str_ci(state, "buildid").unwrap_or_default()
        });
    }
    Value::Null
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn caches_and_invalidates_steam_avatars_by_metadata() {
        let dir = env::temp_dir().join(format!("nexus_avatar_cache_test_{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        let img = dir.join("76561198000000001.png");

        fs::write(&img, b"PNG_V1").unwrap();
        let first = load_avatar_data_url(&img).expect("first load");
        assert_eq!(first, format!("data:image/png;base64,{}", BASE64.encode(b"PNG_V1")));

        // Second call hits cache with identical result
        let second = load_avatar_data_url(&img).expect("cached load");
        assert_eq!(second, first);

        // Changing file content/length invalidates cache
        fs::write(&img, b"PNG_UPDATED_V2").unwrap();
        let updated = load_avatar_data_url(&img).expect("invalidated load");
        assert_eq!(
            updated,
            format!("data:image/png;base64,{}", BASE64.encode(b"PNG_UPDATED_V2"))
        );

        let _ = fs::remove_dir_all(&dir);
    }
}
