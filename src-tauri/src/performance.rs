use crate::steam::find_steam_path;
use crate::storage::{hidden_cmd, local_appdata};
use serde_json::{json, Value};
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::{Mutex, OnceLock};
use std::time::Duration;
use sysinfo::{ProcessesToUpdate, System};
use windows_sys::Win32::UI::Input::KeyboardAndMouse::{keybd_event, KEYEVENTF_KEYUP};

fn shared_sys() -> &'static Mutex<System> {
    static SYS: OnceLock<Mutex<System>> = OnceLock::new();
    SYS.get_or_init(|| {
        let mut s = System::new();
        s.refresh_cpu_all();
        s.refresh_memory();
        Mutex::new(s)
    })
}

pub fn is_process_running_sync(image_name: &str) -> bool {
    let target = image_name.trim().trim_matches('"').to_ascii_lowercase();
    if target.is_empty() {
        return false;
    }
    let Ok(mut sys) = shared_sys().lock() else {
        return false;
    };
    sys.refresh_processes(ProcessesToUpdate::All, true);
    sys.processes().values().any(|p| {
        p.name().to_string_lossy().to_ascii_lowercase() == target
    })
}

fn folder_size_sync(dir: &Path) -> u64 {
    let mut total = 0u64;
    let Ok(entries) = fs::read_dir(dir) else {
        return 0;
    };
    for entry in entries.flatten() {
        let p = entry.path();
        if p.is_dir() {
            total = total.saturating_add(folder_size_sync(&p));
        } else if let Ok(meta) = entry.metadata() {
            total = total.saturating_add(meta.len());
        }
    }
    total
}

fn delete_folder_contents(dir: &Path) -> usize {
    let mut deleted = 0usize;
    let Ok(entries) = fs::read_dir(dir) else {
        return 0;
    };
    for entry in entries.flatten() {
        let p = entry.path();
        let res = if p.is_dir() {
            fs::remove_dir_all(&p)
        } else {
            fs::remove_file(&p)
        };
        if res.is_ok() {
            deleted += 1;
        }
    }
    deleted
}

// ===== Tauri Commands =====

#[tauri::command]
pub fn get_system_stats() -> Value {
    let mut sys = shared_sys().lock().unwrap();
    sys.refresh_cpu_usage();
    sys.refresh_memory();

    let cpu_usage = sys.global_cpu_usage().clamp(0.0, 100.0).round() as u64;
    let cpus = sys.cpus();
    let cores = cpus.len();
    let model = cpus
        .first()
        .map(|c| c.brand().trim().to_string())
        .unwrap_or_default();

    let total_mem = sys.total_memory();
    let used_mem = sys.used_memory();
    let free_mem = total_mem.saturating_sub(used_mem);
    let usage_pct = if total_mem > 0 {
        ((used_mem as f64 / total_mem as f64) * 100.0).round() as u64
    } else {
        0
    };
    let gb = 1_073_741_824.0_f64;

    json!({
        "cpu": {
            "usage": cpu_usage,
            "cores": cores,
            "model": model
        },
        "ram": {
            "total": total_mem,
            "used": used_mem,
            "free": free_mem,
            "usagePercent": usage_pct,
            "totalGB": format!("{:.1}", total_mem as f64 / gb),
            "usedGB": format!("{:.1}", used_mem as f64 / gb),
            "freeGB": format!("{:.1}", free_mem as f64 / gb)
        },
        "uptime": System::uptime(),
        "platform": "win32",
        "hostname": System::host_name().unwrap_or_default()
    })
}

#[tauri::command]
pub async fn get_gpu_stats() -> Value {
    tauri::async_runtime::spawn_blocking(|| {
        if let Ok(out) = hidden_cmd("nvidia-smi")
            .args([
                "--query-gpu=name,utilization.gpu,memory.used,memory.total,temperature.gpu",
                "--format=csv,noheader,nounits",
            ])
            .output()
        {
            if out.status.success() {
                let stdout = String::from_utf8_lossy(&out.stdout);
                if let Some(first) = stdout.lines().next() {
                    let parts: Vec<&str> = first.split(',').map(|s| s.trim()).collect();
                    if parts.len() >= 5 {
                        return json!({
                            "available": true,
                            "name": parts[0],
                            "usage": parts[1].parse::<i64>().unwrap_or(0),
                            "memUsed": parts[2].parse::<i64>().unwrap_or(0),
                            "memTotal": parts[3].parse::<i64>().unwrap_or(0),
                            "temp": parts[4].parse::<i64>().unwrap_or(0),
                            "type": "nvidia"
                        });
                    }
                }
            }
        }

        if let Ok(out) = hidden_cmd("powershell")
            .args([
                "-NoProfile",
                "-Command",
                "(Get-Counter '\\GPU Engine(*engtype_3D)\\Utilization Percentage' -ErrorAction SilentlyContinue).CounterSamples | Where-Object {$_.CookedValue -gt 0} | Measure-Object -Property CookedValue -Sum | Select-Object -ExpandProperty Sum",
            ])
            .output()
        {
            if out.status.success() {
                let s = String::from_utf8_lossy(&out.stdout).trim().to_string();
                if let Ok(val) = s.parse::<f64>() {
                    return json!({
                        "available": true,
                        "name": "GPU",
                        "usage": val.round().clamp(0.0, 100.0) as i64,
                        "type": "generic"
                    });
                }
            }
        }

        json!({ "available": false })
    })
    .await
    .unwrap_or_else(|_| json!({ "available": false }))
}

#[tauri::command]
pub fn is_process_running(process_name: String) -> bool {
    is_process_running_sync(&process_name)
}

#[tauri::command]
pub fn list_running_games() -> Vec<String> {
    let Ok(mut sys) = shared_sys().lock() else {
        return Vec::new();
    };
    sys.refresh_processes(ProcessesToUpdate::All, true);
    sys.processes()
        .values()
        .map(|p| p.name().to_string_lossy().to_ascii_lowercase())
        .collect()
}

#[tauri::command]
pub async fn run_game_boost(process_names: Vec<String>) -> Value {
    let valid: Vec<String> = process_names
        .into_iter()
        .map(|s| s.trim().replace('"', ""))
        .filter(|n| {
            let lower = n.to_ascii_lowercase();
            lower.ends_with(".exe")
                && n.chars()
                    .all(|c| c.is_ascii_alphanumeric() || matches!(c, '.' | '_' | '-' | ' '))
        })
        .collect();

    if valid.is_empty() {
        return json!({ "freed": 0, "killed": 0 });
    }

    let used_before = {
        let mut sys = shared_sys().lock().unwrap();
        sys.refresh_memory();
        sys.used_memory()
    };

    let mut args = vec!["/F".to_string()];
    for name in &valid {
        args.push("/IM".to_string());
        args.push(name.clone());
    }
    let _ = hidden_cmd("taskkill").args(&args).output();

    tokio::time::sleep(Duration::from_millis(1200)).await;

    let used_after = {
        let mut sys = shared_sys().lock().unwrap();
        sys.refresh_memory();
        sys.used_memory()
    };

    let freed_mb = used_before.saturating_sub(used_after) / (1024 * 1024);
    json!({
        "freed": freed_mb,
        "killed": valid.len()
    })
}

#[tauri::command]
pub async fn clear_shader_cache() -> Value {
    tauri::async_runtime::spawn_blocking(|| {
        let local = local_appdata();
        let mut cache_paths: Vec<PathBuf> = vec![
            local.join("NVIDIA").join("DXCache"),
            local.join("NVIDIA").join("GLCache"),
            local.join("NVIDIA").join("ComputeCache"),
            local.join("NVIDIA").join("OptixCache"),
            local.join("NVIDIA Corporation").join("NV_Cache"),
            local.join("AMD").join("DxCache"),
            local.join("AMD").join("GLCache"),
            local.join("AMD").join("DxcCache"),
            local.join("D3DSCache"),
            local.join("Microsoft").join("DirectX Shader Cache"),
        ];

        if let Some(steam) = find_steam_path() {
            cache_paths.push(Path::new(&steam).join("appcache").join("shadercache"));
            cache_paths.push(Path::new(&steam).join("steamapps").join("shadercache"));
        }

        let mut total_freed: u64 = 0;
        let mut cleaned_count: usize = 0;
        let mut cleaned_paths: Vec<Value> = Vec::new();

        for p in cache_paths {
            if !p.exists() {
                continue;
            }
            let before = folder_size_sync(&p);
            if before == 0 {
                continue;
            }
            let _ = delete_folder_contents(&p);
            let after = folder_size_sync(&p);
            let freed = before.saturating_sub(after);
            if freed > 0 {
                total_freed = total_freed.saturating_add(freed);
                cleaned_count += 1;
                cleaned_paths.push(json!({
                    "path": p.to_string_lossy(),
                    "freed": freed
                }));
            }
        }

        json!({
            "success": true,
            "freedBytes": total_freed,
            "freedMB": format!("{:.1}", total_freed as f64 / (1024.0 * 1024.0)),
            "cleanedCount": cleaned_count,
            "paths": cleaned_paths
        })
    })
    .await
    .unwrap_or_else(|e| json!({ "success": false, "error": e.to_string() }))
}

/// Native Win32 GPU driver reset via Win + Ctrl + Shift + B — zero PowerShell overhead.
#[tauri::command]
pub async fn restart_gpu_driver() -> Value {
    const VK_LWIN: u8 = 0x5B;
    const VK_CONTROL: u8 = 0x11;
    const VK_SHIFT: u8 = 0x10;
    const VK_B: u8 = 0x42;

    unsafe {
        keybd_event(VK_LWIN, 0, 0, 0);
        keybd_event(VK_CONTROL, 0, 0, 0);
        keybd_event(VK_SHIFT, 0, 0, 0);
        keybd_event(VK_B, 0, 0, 0);
    }
    tokio::time::sleep(Duration::from_millis(80)).await;
    unsafe {
        keybd_event(VK_B, 0, KEYEVENTF_KEYUP, 0);
        keybd_event(VK_SHIFT, 0, KEYEVENTF_KEYUP, 0);
        keybd_event(VK_CONTROL, 0, KEYEVENTF_KEYUP, 0);
        keybd_event(VK_LWIN, 0, KEYEVENTF_KEYUP, 0);
    }
    json!({ "success": true })
}
