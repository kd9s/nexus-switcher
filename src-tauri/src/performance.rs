use crate::steam::find_steam_path;
use crate::storage::{hidden_cmd, local_appdata, roaming_appdata};
use serde_json::{json, Value};
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::{Mutex, OnceLock};
use std::thread;
use std::time::Duration;
use sysinfo::{ProcessesToUpdate, System};
use windows::core::{w, Interface};
use windows::Win32::Graphics::Dxgi::{
    CreateDXGIFactory1, IDXGIFactory1, IDXGIAdapter3, DXGI_ADAPTER_DESC1,
    DXGI_ADAPTER_FLAG_SOFTWARE, DXGI_MEMORY_SEGMENT_GROUP_LOCAL, DXGI_QUERY_VIDEO_MEMORY_INFO,
};
use windows::Win32::System::Performance::{
    PdhAddEnglishCounterW, PdhCollectQueryData, PdhGetFormattedCounterArrayW, PdhOpenQueryW,
    PDH_FMT_COUNTERVALUE_ITEM_W, PDH_FMT_DOUBLE, PDH_MORE_DATA,
};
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

// ===== Native Win32 PDH GPU Utilization Monitor (zero PowerShell subprocesses) =====

struct PdhGpuMonitor {
    query: isize,
    counter: isize,
    primed: bool,
}

impl PdhGpuMonitor {
    fn open() -> Option<Self> {
        let mut query: isize = 0;
        let status = unsafe { PdhOpenQueryW(None, 0, &mut query) };
        if status != 0 || query == 0 {
            return None;
        }
        let mut counter: isize = 0;
        let add_status = unsafe {
            PdhAddEnglishCounterW(
                query,
                w!("\\GPU Engine(*engtype_3D)\\Utilization Percentage"),
                0,
                &mut counter,
            )
        };
        if add_status != 0 || counter == 0 {
            return None;
        }
        let _ = unsafe { PdhCollectQueryData(query) };
        Some(Self {
            query,
            counter,
            primed: false,
        })
    }

    fn sample_utilization(&mut self) -> Option<i64> {
        if !self.primed {
            thread::sleep(Duration::from_millis(80));
            self.primed = true;
        }
        let status = unsafe { PdhCollectQueryData(self.query) };
        if status != 0 {
            return None;
        }

        let mut buf_size: u32 = 0;
        let mut item_count: u32 = 0;
        let first = unsafe {
            PdhGetFormattedCounterArrayW(
                self.counter,
                PDH_FMT_DOUBLE,
                &mut buf_size,
                &mut item_count,
                None,
            )
        };
        if first != PDH_MORE_DATA && first != 0 {
            return None;
        }
        if buf_size == 0 || item_count == 0 {
            return Some(0);
        }

        let elem_size = std::mem::size_of::<PDH_FMT_COUNTERVALUE_ITEM_W>();
        let alloc_elems = (buf_size as usize + elem_size - 1) / elem_size;
        let mut items: Vec<PDH_FMT_COUNTERVALUE_ITEM_W> = vec![Default::default(); alloc_elems.max(item_count as usize)];
        let second = unsafe {
            PdhGetFormattedCounterArrayW(
                self.counter,
                PDH_FMT_DOUBLE,
                &mut buf_size,
                &mut item_count,
                Some(items.as_mut_ptr()),
            )
        };
        if second != 0 {
            return None;
        }

        let mut sum = 0.0_f64;
        for item in items.iter().take(item_count as usize) {
            if item.FmtValue.CStatus == 0 {
                let val = unsafe { item.FmtValue.Anonymous.doubleValue };
                if val.is_finite() && val > 0.0 {
                    sum += val;
                }
            }
        }
        Some(sum.round().clamp(0.0, 100.0) as i64)
    }
}

fn query_pdh_gpu_usage() -> Option<i64> {
    static MONITOR: OnceLock<Mutex<Option<PdhGpuMonitor>>> = OnceLock::new();
    let lock = MONITOR.get_or_init(|| Mutex::new(PdhGpuMonitor::open()));
    let mut guard = lock.lock().ok()?;
    if guard.is_none() {
        *guard = PdhGpuMonitor::open();
    }
    guard.as_mut()?.sample_utilization()
}

// ===== Native Win32 DXGI GPU Name & VRAM =====

struct DxgiGpuInfo {
    name: String,
    mem_used_mb: u64,
    mem_total_mb: u64,
}

/// Queries GPU name and live dedicated VRAM usage via Windows DXGI (works for NVIDIA, AMD, and Intel).
fn query_dxgi_gpu() -> Option<DxgiGpuInfo> {
    let factory: IDXGIFactory1 = unsafe { CreateDXGIFactory1().ok()? };
    let mut best: Option<(u64, DxgiGpuInfo)> = None;

    for idx in 0..16u32 {
        let Ok(adapter) = (unsafe { factory.EnumAdapters1(idx) }) else {
            break;
        };
        let mut desc = DXGI_ADAPTER_DESC1::default();
        if unsafe { adapter.GetDesc1(&mut desc) }.is_err() {
            continue;
        }
        if (desc.Flags & (DXGI_ADAPTER_FLAG_SOFTWARE.0 as u32)) != 0 {
            continue;
        }
        let end = desc
            .Description
            .iter()
            .position(|&c| c == 0)
            .unwrap_or(desc.Description.len());
        let name = String::from_utf16_lossy(&desc.Description[..end])
            .trim()
            .to_string();
        if name.is_empty() {
            continue;
        }

        let dedicated_bytes = desc.DedicatedVideoMemory as u64;
        let mem_total_mb = if dedicated_bytes > 0 {
            dedicated_bytes / (1024 * 1024)
        } else {
            (desc.SharedSystemMemory as u64) / (1024 * 1024)
        };

        let mut mem_used_mb = 0u64;
        if let Ok(adapter3) = adapter.cast::<IDXGIAdapter3>() {
            let mut info = DXGI_QUERY_VIDEO_MEMORY_INFO::default();
            if unsafe {
                adapter3.QueryVideoMemoryInfo(0, DXGI_MEMORY_SEGMENT_GROUP_LOCAL, &mut info)
            }
            .is_ok()
            {
                mem_used_mb = info.CurrentUsage / (1024 * 1024);
            }
        }

        let score = dedicated_bytes;
        if best.as_ref().map(|(s, _)| score > *s).unwrap_or(true) {
            best = Some((
                score,
                DxgiGpuInfo {
                    name,
                    mem_used_mb,
                    mem_total_mb,
                },
            ));
        }
    }

    best.map(|(_, info)| info)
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
        let dxgi = query_dxgi_gpu();

        // NVIDIA: gives utilization + temperature + exact VRAM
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

        // Pure native Win32 DXGI (name + VRAM) + Win32 PDH (3D engine utilization) — zero PowerShell
        let usage = query_pdh_gpu_usage();

        if let Some(d) = dxgi {
            return json!({
                "available": true,
                "name": d.name,
                "usage": usage.unwrap_or(0),
                "memUsed": d.mem_used_mb,
                "memTotal": d.mem_total_mb,
                "temp": null,
                "type": "dxgi_pdh"
            });
        }

        if let Some(u) = usage {
            return json!({
                "available": true,
                "name": "GPU",
                "usage": u,
                "type": "pdh"
            });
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

/// Safely clears launcher web/media/code caches without touching login tokens, cookies, or session data.
#[tauri::command]
pub async fn clear_launcher_caches() -> Value {
    tauri::async_runtime::spawn_blocking(|| {
        let local = local_appdata();
        let roaming = roaming_appdata();

        let mut targets: Vec<(&str, PathBuf)> = vec![
            // Steam browser caches (keeps loginusers.vdf / userdata intact)
            ("Steam", local.join("Steam").join("htmlcache").join("Cache")),
            ("Steam", local.join("Steam").join("htmlcache").join("Code Cache")),
            ("Steam", local.join("Steam").join("htmlcache").join("GPUCache")),
            // Discord & Discord Canary media/code caches (never touches Local Storage / Network / Local State)
            ("Discord", roaming.join("discord").join("Cache").join("Cache_Data")),
            ("Discord", roaming.join("discord").join("Code Cache")),
            ("Discord", roaming.join("discord").join("GPUCache")),
            ("Discord Canary", roaming.join("discordcanary").join("Cache").join("Cache_Data")),
            ("Discord Canary", roaming.join("discordcanary").join("Code Cache")),
            ("Discord Canary", roaming.join("discordcanary").join("GPUCache")),
            // Epic Games logs & EOS helper caches (keeps Config / RememberMe / webcache cookies intact)
            ("Epic Games", local.join("EpicGamesLauncher").join("Saved").join("Logs")),
            ("Epic Games", local.join("Epic Games").join("Epic Online Services").join("UI Helper").join("Cache").join("Cache")),
            ("Epic Games", local.join("Epic Games").join("Epic Online Services").join("UI Helper").join("Cache").join("GPUCache")),
            ("Epic Games", local.join("Epic Games").join("EOSOverlay").join("BrowserCache").join("Cache")),
            // Other launchers safe caches/logs
            ("Battle.net", local.join("Battle.net").join("BrowserCache")),
            ("EA App", local.join("Electronic Arts").join("EA Desktop").join("Logs")),
            ("Ubisoft Connect", local.join("Ubisoft Game Launcher").join("cache").join("http2")),
            ("Riot Games", local.join("Riot Games").join("Riot Client").join("Logs")),
        ];

        if let Some(steam) = find_steam_path() {
            targets.push(("Steam", Path::new(&steam).join("appcache").join("httpcache")));
        }

        let mut total_freed: u64 = 0;
        let mut cleaned_count: usize = 0;
        let mut by_launcher: std::collections::BTreeMap<&str, u64> = std::collections::BTreeMap::new();

        for (launcher, path) in targets {
            if !path.exists() {
                continue;
            }
            let before = folder_size_sync(&path);
            if before == 0 {
                continue;
            }
            let _ = delete_folder_contents(&path);
            let after = folder_size_sync(&path);
            let freed = before.saturating_sub(after);
            if freed > 0 {
                total_freed = total_freed.saturating_add(freed);
                cleaned_count += 1;
                *by_launcher.entry(launcher).or_insert(0) += freed;
            }
        }

        let breakdown: Vec<Value> = by_launcher
            .into_iter()
            .map(|(name, bytes)| {
                json!({
                    "launcher": name,
                    "freedBytes": bytes,
                    "freedMB": format!("{:.1}", bytes as f64 / (1024.0 * 1024.0))
                })
            })
            .collect();

        json!({
            "success": true,
            "freedBytes": total_freed,
            "freedMB": format!("{:.1}", total_freed as f64 / (1024.0 * 1024.0)),
            "cleanedCount": cleaned_count,
            "breakdown": breakdown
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
