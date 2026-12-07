use crate::steam::find_steam_path;
use crate::storage::{backup_root_dir, copy_tree_safe, hidden_cmd, write_atomic};
use chrono::Utc;
use serde_json::{json, Value};
use std::fs;
use std::path::Path;
use std::process::Command;

#[tauri::command]
pub fn open_backup_folder() -> Value {
    let dir = backup_root_dir();
    let _ = fs::create_dir_all(&dir);
    let ok = Command::new("explorer").arg(&dir).spawn().is_ok();
    json!({ "success": ok })
}

#[tauri::command]
pub async fn run_auto_backup(
    payload: Value,
    include_steam: bool,
    force_steam: bool,
    do_full_steam_now: bool,
) -> Value {
    tauri::async_runtime::spawn_blocking(move || {
        let backup_dir = backup_root_dir();
        if let Err(e) = fs::create_dir_all(&backup_dir) {
            return json!({ "success": false, "error": e.to_string() });
        }

        let json_str = match serde_json::to_string_pretty(&payload) {
            Ok(s) => s,
            Err(e) => return json!({ "success": false, "error": e.to_string() }),
        };
        if let Err(e) = write_atomic(&backup_dir.join("nexus-auto-backup.json"), json_str) {
            return json!({ "success": false, "error": e.to_string() });
        }

        let mut steam_full_copied = false;
        if let Some(steam_path) = find_steam_path() {
            let cfg_dest = backup_dir.join("config");
            let _ = fs::create_dir_all(&cfg_dest);
            for fname in ["loginusers.vdf", "config.vdf"] {
                let src = Path::new(&steam_path).join("config").join(fname);
                if src.exists() {
                    let _ = fs::copy(&src, cfg_dest.join(fname));
                }
            }

            if (include_steam || force_steam) && (force_steam || do_full_steam_now) {
                let c1 = copy_tree_safe(&Path::new(&steam_path).join("config"), &cfg_dest);
                let c2 = copy_tree_safe(
                    &Path::new(&steam_path).join("userdata"),
                    &backup_dir.join("userdata"),
                );
                if c1 > 0 || c2 > 0 {
                    steam_full_copied = true;
                } else if force_steam {
                    return json!({ "success": false, "error": "nothing copied" });
                }
            }
        }

        json!({
            "success": true,
            "steamFullCopied": steam_full_copied
        })
    })
    .await
    .unwrap_or_else(|e| json!({ "success": false, "error": e.to_string() }))
}

#[tauri::command]
pub async fn restore_backup() -> Value {
    tauri::async_runtime::spawn_blocking(|| {
        let backup_dir = backup_root_dir();
        if !backup_dir.exists() {
            return json!({ "success": false, "error": "no_backup" });
        }

        let mut steam_restored = false;
        if let Some(steam_path) = find_steam_path() {
            let _ = hidden_cmd("taskkill")
                .args(["/F", "/IM", "steam.exe", "/IM", "steamwebhelper.exe", "/T"])
                .output();
            let c1 = copy_tree_safe(
                &backup_dir.join("config"),
                &Path::new(&steam_path).join("config"),
            );
            let c2 = copy_tree_safe(
                &backup_dir.join("userdata"),
                &Path::new(&steam_path).join("userdata"),
            );
            steam_restored = c1 > 0 || c2 > 0;
        }

        let auto_file = backup_dir.join("nexus-auto-backup.json");
        let app_backup_data: Option<Value> = fs::read_to_string(&auto_file)
            .ok()
            .and_then(|s| serde_json::from_str::<Value>(&s).ok())
            .and_then(|v| v.get("data").cloned());

        if !steam_restored && app_backup_data.is_none() {
            return json!({ "success": false, "error": "nothing restored" });
        }

        json!({
            "success": true,
            "steamRestored": steam_restored,
            "appBackupData": app_backup_data
        })
    })
    .await
    .unwrap_or_else(|e| json!({ "success": false, "error": e.to_string() }))
}

/// Exports all app settings, catalogs, notes, playtime, and covers into a single portable JSON file.
#[tauri::command]
pub async fn export_backup_file(payload: Value) -> Value {
    tauri::async_runtime::spawn_blocking(move || {
        let date_tag = Utc::now().format("%Y-%m-%d").to_string();
        let default_name = format!("nexus-switcher-backup-{}.json", date_tag);
        let Some(dest) = rfd::FileDialog::new()
            .set_file_name(&default_name)
            .add_filter("Nexus Backup (*.json)", &["json"])
            .save_file()
        else {
            return json!({ "success": false, "cancelled": true });
        };

        let bundle = json!({
            "format": "nexus-switcher-portable-backup",
            "version": "2.0",
            "appVersion": env!("CARGO_PKG_VERSION"),
            "exportedAt": Utc::now().to_rfc3339(),
            "data": payload.get("data").cloned().unwrap_or(payload)
        });

        let json_str = match serde_json::to_string_pretty(&bundle) {
            Ok(s) => s,
            Err(e) => return json!({ "success": false, "error": e.to_string() }),
        };

        match write_atomic(&dest, json_str) {
            Ok(_) => json!({ "success": true, "path": dest.to_string_lossy() }),
            Err(e) => json!({ "success": false, "error": e.to_string() }),
        }
    })
    .await
    .unwrap_or_else(|e| json!({ "success": false, "error": e.to_string() }))
}

/// Opens a native file picker to import a single-file portable backup JSON.
#[tauri::command]
pub async fn import_backup_file() -> Value {
    tauri::async_runtime::spawn_blocking(|| {
        let Some(src) = rfd::FileDialog::new()
            .add_filter("Nexus Backup (*.json)", &["json"])
            .pick_file()
        else {
            return json!({ "success": false, "cancelled": true });
        };

        let raw = match fs::read_to_string(&src) {
            Ok(s) => s,
            Err(e) => return json!({ "success": false, "error": e.to_string() }),
        };

        let parsed: Value = match serde_json::from_str(&raw) {
            Ok(v) => v,
            Err(e) => return json!({ "success": false, "error": format!("Invalid JSON: {}", e) }),
        };

        let Some(data) = parsed.get("data").filter(|d| d.is_object()).cloned() else {
            return json!({ "success": false, "error": "Invalid backup format: missing data object" });
        };

        json!({
            "success": true,
            "path": src.to_string_lossy(),
            "data": data
        })
    })
    .await
    .unwrap_or_else(|e| json!({ "success": false, "error": e.to_string() }))
}
