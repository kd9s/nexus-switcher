use crate::crypto;
use serde_json::{json, Value};
use std::collections::HashMap;
use std::env;
use std::fs;
use std::io::Write;
use std::os::windows::process::CommandExt;
use std::path::{Path, PathBuf};
use std::process::Command;
use std::sync::atomic::{AtomicU64, Ordering};
use std::thread;
use std::time::Duration;
use winreg::enums::*;
use winreg::RegKey;

pub const CREATE_NO_WINDOW: u32 = 0x0800_0000;
pub const ENCRYPTED_PREFIX: &str = "NEXUS_ENC:";

const ALLOWED_DATA_FILES: &[&str] = &[
    "customCovers.json",
    "gameAccounts.json",
    "accountNotes.json",
    "playtime.json",
    "steam-accounts-catalog.json",
    "platform-accounts-catalog.json",
];

pub fn roaming_appdata() -> PathBuf {
    env::var("APPDATA")
        .map(PathBuf::from)
        .unwrap_or_else(|_| home_dir().join("AppData").join("Roaming"))
}

pub fn local_appdata() -> PathBuf {
    env::var("LOCALAPPDATA")
        .map(PathBuf::from)
        .unwrap_or_else(|_| home_dir().join("AppData").join("Local"))
}

pub fn home_dir() -> PathBuf {
    env::var("USERPROFILE")
        .map(PathBuf::from)
        .unwrap_or_else(|_| PathBuf::from("C:\\Users\\Default"))
}

pub fn documents_dir() -> PathBuf {
    home_dir().join("Documents")
}

pub fn programdata_dir() -> PathBuf {
    env::var("PROGRAMDATA")
        .map(PathBuf::from)
        .unwrap_or_else(|_| PathBuf::from("C:\\ProgramData"))
}

/// Uses `%APPDATA%\nexus-switcher` so the standalone Rust build shares existing
/// PlatformSessions and nexus-data seamlessly with the installed app.
pub fn user_data_dir() -> PathBuf {
    roaming_appdata().join("nexus-switcher")
}

pub fn nexus_data_dir() -> PathBuf {
    user_data_dir().join("nexus-data")
}

pub fn sessions_dir() -> PathBuf {
    user_data_dir().join("PlatformSessions")
}

pub fn platform_active_state_path() -> PathBuf {
    nexus_data_dir().join("platform-active.json")
}

pub fn backup_root_dir() -> PathBuf {
    home_dir().join("Documents").join("NexusSteamBackup")
}

pub fn hidden_cmd(program: &str) -> Command {
    let mut cmd = Command::new(program);
    cmd.creation_flags(CREATE_NO_WINDOW);
    cmd
}

pub fn is_safe_account_name(name: &str) -> bool {
    if name.is_empty() || name == "." || name == ".." || name.len() > 80 {
        return false;
    }
    if name
        .chars()
        .any(|c| matches!(c, '<' | '>' | ':' | '"' | '/' | '\\' | '|' | '?' | '*') || (c as u32) <= 0x1F)
    {
        return false;
    }
    if name.ends_with('.') || name.ends_with(' ') {
        return false;
    }
    let upper = name.to_ascii_uppercase();
    let stem = upper.split('.').next().unwrap_or("");
    if matches!(
        stem,
        "CON" | "PRN" | "AUX" | "NUL"
            | "COM1" | "COM2" | "COM3" | "COM4" | "COM5" | "COM6" | "COM7" | "COM8" | "COM9"
            | "LPT1" | "LPT2" | "LPT3" | "LPT4" | "LPT5" | "LPT6" | "LPT7" | "LPT8" | "LPT9"
    ) {
        return false;
    }
    true
}

pub fn remove_path_safe(target: &Path) {
    if !target.exists() {
        return;
    }
    for attempt in 0..6 {
        let res = if target.is_dir() {
            fs::remove_dir_all(target)
        } else {
            fs::remove_file(target)
        };
        if res.is_ok() || !target.exists() {
            return;
        }
        if attempt < 5 {
            thread::sleep(Duration::from_millis(250));
        }
    }
    // Fallback item-by-item cleanup
    if target.is_dir() {
        if let Ok(entries) = fs::read_dir(target) {
            for entry in entries.flatten() {
                remove_path_safe(&entry.path());
            }
        }
        let _ = fs::remove_dir(target);
    } else {
        let _ = fs::remove_file(target);
    }
}

fn read_file_with_retry(path: &Path, retries: usize) -> std::io::Result<Vec<u8>> {
    let mut last_err = None;
    for i in 0..retries {
        match fs::read(path) {
            Ok(data) => return Ok(data),
            Err(e) => {
                last_err = Some(e);
                if i + 1 < retries {
                    thread::sleep(Duration::from_millis(200));
                }
            }
        }
    }
    Err(last_err.unwrap_or_else(|| std::io::Error::other("read failed")))
}

/// Copies a file or directory recursively, skipping LOCK/lockfile and tolerating transient locks.
pub fn copy_tree_safe(src: &Path, dest: &Path) -> usize {
    if !src.exists() {
        return 0;
    }
    let base = src.file_name().and_then(|s| s.to_str()).unwrap_or("");
    if base == "LOCK" || base == "lockfile" {
        return 0;
    }
    if src.is_file() {
        if let Some(parent) = dest.parent() {
            let _ = fs::create_dir_all(parent);
        }
        return match read_file_with_retry(src, 3) {
            Ok(data) => {
                if fs::write(dest, data).is_ok() { 1 } else { 0 }
            }
            Err(_) => 0,
        };
    }

    let _ = fs::create_dir_all(dest);
    let mut copied = 0usize;
    let Ok(entries) = fs::read_dir(src) else {
        return 0;
    };
    for entry in entries.flatten() {
        let name = entry.file_name();
        let name_str = name.to_string_lossy();
        if name_str == "LOCK" || name_str == "lockfile" {
            continue;
        }
        let from = entry.path();
        let to = dest.join(&name);
        if from.is_dir() {
            copied += copy_tree_safe(&from, &to);
        } else if from.is_file() {
            if let Ok(data) = read_file_with_retry(&from, 3) {
                if fs::write(&to, data).is_ok() {
                    copied += 1;
                }
            }
        }
    }
    copied
}

pub fn read_platform_active_state() -> HashMap<String, String> {
    let p = platform_active_state_path();
    if let Ok(raw) = fs::read_to_string(p) {
        if let Ok(map) = serde_json::from_str::<HashMap<String, String>>(&raw) {
            return map;
        }
    }
    HashMap::new()
}

pub fn write_atomic(path: &Path, content: impl AsRef<[u8]>) -> std::io::Result<()> {
    static TMP_COUNTER: AtomicU64 = AtomicU64::new(0);

    if let Some(parent) = path.parent() {
        if !parent.as_os_str().is_empty() {
            fs::create_dir_all(parent)?;
        }
    }

    let file_name = path
        .file_name()
        .and_then(|s| s.to_str())
        .unwrap_or("file");
    let seq = TMP_COUNTER.fetch_add(1, Ordering::Relaxed);
    let tmp_name = format!(".{}.{}.{}.tmp", file_name, std::process::id(), seq);
    let tmp_path = match path.parent() {
        Some(p) if !p.as_os_str().is_empty() => p.join(tmp_name),
        _ => PathBuf::from(tmp_name),
    };

    {
        let mut f = fs::File::create(&tmp_path)?;
        f.write_all(content.as_ref())?;
        f.sync_all()?;
    }

    let mut last_err = None;
    for attempt in 0..4 {
        match fs::rename(&tmp_path, path) {
            Ok(()) => return Ok(()),
            Err(e) => {
                last_err = Some(e);
                if attempt < 3 {
                    thread::sleep(Duration::from_millis(40));
                }
            }
        }
    }
    let _ = fs::remove_file(&tmp_path);
    Err(last_err.unwrap_or_else(|| std::io::Error::other("atomic rename failed")))
}

pub fn write_platform_active_state(state: &HashMap<String, String>) {
    let p = platform_active_state_path();
    if let Ok(json_str) = serde_json::to_string_pretty(state) {
        let _ = write_atomic(&p, json_str);
    }
}

// ===== Tauri Commands =====

#[tauri::command]
pub fn user_data_path() -> String {
    user_data_dir().to_string_lossy().into_owned()
}

#[tauri::command]
pub fn read_app_json(file_name: String) -> Value {
    if !ALLOWED_DATA_FILES.contains(&file_name.as_str()) {
        return json!({});
    }
    let dir = nexus_data_dir();
    let _ = fs::create_dir_all(&dir);
    let path = dir.join(&file_name);
    let Ok(raw) = fs::read_to_string(&path) else {
        return json!({});
    };
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return json!({});
    }
    if let Some(enc) = trimmed.strip_prefix(ENCRYPTED_PREFIX) {
        match crypto::decrypt_string(enc, &user_data_dir()) {
            Ok(plain) => serde_json::from_str(&plain).unwrap_or_else(|_| json!({})),
            Err(_) => json!({}),
        }
    } else {
        serde_json::from_str(trimmed).unwrap_or_else(|_| json!({}))
    }
}

#[tauri::command]
pub fn write_app_json(file_name: String, data: Value, use_encryption: bool) -> Value {
    if !ALLOWED_DATA_FILES.contains(&file_name.as_str()) {
        return json!({ "success": false, "error": "Invalid file name" });
    }
    let dir = nexus_data_dir();
    if let Err(e) = fs::create_dir_all(&dir) {
        return json!({ "success": false, "error": e.to_string() });
    }
    let path = dir.join(&file_name);
    let json_str = match serde_json::to_string_pretty(&data) {
        Ok(s) => s,
        Err(e) => return json!({ "success": false, "error": e.to_string() }),
    };

    let content = if use_encryption && crypto::encryption_available() {
        match crypto::encrypt_string(&json_str, &user_data_dir()) {
            Ok(enc) => format!("{}{}", ENCRYPTED_PREFIX, enc),
            Err(_) => json_str,
        }
    } else {
        json_str
    };

    match write_atomic(&path, content) {
        Ok(_) => json!({ "success": true }),
        Err(e) => json!({ "success": false, "error": e.to_string() }),
    }
}

#[tauri::command]
pub fn encrypt_data(plaintext: String) -> Value {
    match crypto::encrypt_string(&plaintext, &user_data_dir()) {
        Ok(data) => json!({ "success": true, "data": data }),
        Err(e) => json!({ "success": false, "error": e, "data": plaintext }),
    }
}

#[tauri::command]
pub fn decrypt_data(base64data: String) -> Value {
    match crypto::decrypt_string(&base64data, &user_data_dir()) {
        Ok(data) => json!({ "success": true, "data": data }),
        Err(e) => json!({ "success": false, "error": e, "data": null }),
    }
}

#[tauri::command]
pub fn is_encryption_available() -> bool {
    crypto::encryption_available()
}

#[tauri::command]
pub fn get_autostart() -> bool {
    if cfg!(debug_assertions) {
        return false;
    }
    let hkcu = RegKey::predef(HKEY_CURRENT_USER);
    let Ok(run) = hkcu.open_subkey("Software\\Microsoft\\Windows\\CurrentVersion\\Run") else {
        return false;
    };
    run.get_value::<String, _>("NexusSwitcher").is_ok()
}

#[tauri::command]
pub fn set_autostart(enable: bool) -> bool {
    if cfg!(debug_assertions) {
        return false;
    }
    let hkcu = RegKey::predef(HKEY_CURRENT_USER);
    let Ok((run, _)) = hkcu.create_subkey("Software\\Microsoft\\Windows\\CurrentVersion\\Run") else {
        return !enable;
    };
    if enable {
        let Ok(exe) = env::current_exe() else {
            return false;
        };
        let val = format!("\"{}\"", exe.to_string_lossy());
        if run.set_value("NexusSwitcher", &val).is_err() {
            return false;
        }
        true
    } else {
        let _ = run.delete_value("NexusSwitcher");
        false
    }
}

#[tauri::command]
pub fn open_external(url: String) -> Value {
    let trimmed = url.trim();
    if !(trimmed.starts_with("https://") || trimmed.starts_with("http://")) {
        return json!({ "success": false });
    }
    let status = hidden_cmd("cmd").args(["/C", "start", "", trimmed]).spawn();
    json!({ "success": status.is_ok() })
}

#[tauri::command]
pub fn open_folder(path: String) -> Value {
    let p = PathBuf::from(path.trim());
    if !p.exists() {
        return json!({ "success": false });
    }
    let status = Command::new("explorer").arg(&p).spawn();
    json!({ "success": status.is_ok() })
}

#[tauri::command]
pub fn app_version() -> String {
    env!("CARGO_PKG_VERSION").to_string()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn validates_safe_account_names() {
        assert!(is_safe_account_name("MainAccount"));
        assert!(is_safe_account_name("حسابي الأول"));
        assert!(is_safe_account_name("user_123-ok"));

        assert!(!is_safe_account_name(""));
        assert!(!is_safe_account_name("."));
        assert!(!is_safe_account_name(".."));
        assert!(!is_safe_account_name("../evil"));
        assert!(!is_safe_account_name("bad/name"));
        assert!(!is_safe_account_name("bad\\name"));
        assert!(!is_safe_account_name("CON"));
        assert!(!is_safe_account_name("nul.txt"));
        assert!(!is_safe_account_name("trailing."));
        assert!(!is_safe_account_name("trailing "));
        assert!(!is_safe_account_name(&"a".repeat(81)));
    }

    #[test]
    fn writes_and_replaces_files_atomically() {
        let dir = env::temp_dir().join(format!("nexus_atomic_test_{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        let file = dir.join("state.json");

        write_atomic(&file, r#"{"v":1}"#).expect("initial atomic write");
        assert_eq!(fs::read_to_string(&file).unwrap(), r#"{"v":1}"#);

        write_atomic(&file, r#"{"v":2,"ok":true}"#).expect("overwrite atomic write");
        assert_eq!(fs::read_to_string(&file).unwrap(), r#"{"v":2,"ok":true}"#);

        let leftover_tmps: Vec<_> = fs::read_dir(&dir)
            .unwrap()
            .flatten()
            .filter(|e| e.file_name().to_string_lossy().ends_with(".tmp"))
            .collect();
        assert!(leftover_tmps.is_empty());

        let _ = fs::remove_dir_all(&dir);
    }
}
