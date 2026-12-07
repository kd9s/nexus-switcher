use crate::steam::{find_steam_path, steam_library_roots};
use crate::storage::{hidden_cmd, local_appdata, programdata_dir, roaming_appdata};
use crate::vdf::{get_ci, get_str_ci, parse_vdf, read_text_file};
use serde_json::{json, Value};
use std::collections::{BTreeMap, HashSet};
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::{Mutex, OnceLock};
use std::thread;
use std::time::Duration;
use sysinfo::{Disks, System};
use windows::core::{w, Interface, GUID};
use windows::Win32::Foundation::{
    LocalFree, ERROR_MORE_DATA, ERROR_NO_MORE_ITEMS, ERROR_SUCCESS, HLOCAL,
};
use windows::Win32::Graphics::Dxgi::{
    CreateDXGIFactory1, IDXGIFactory1, IDXGIAdapter3, DXGI_ADAPTER_DESC1,
    DXGI_ADAPTER_FLAG_SOFTWARE, DXGI_MEMORY_SEGMENT_GROUP_LOCAL, DXGI_QUERY_VIDEO_MEMORY_INFO,
};
use windows::Win32::System::Performance::{
    PdhAddEnglishCounterW, PdhCollectQueryData, PdhGetFormattedCounterArrayW, PdhOpenQueryW,
    PDH_FMT_COUNTERVALUE_ITEM_W, PDH_FMT_DOUBLE, PDH_MORE_DATA,
};
use windows::Win32::System::Power::{
    PowerEnumerate, PowerGetActiveScheme, PowerReadFriendlyName, PowerSetActiveScheme,
    ACCESS_SCHEME,
};
use windows_sys::Win32::Foundation::{CloseHandle, INVALID_HANDLE_VALUE};
use windows_sys::Win32::System::Diagnostics::ToolHelp::{
    CreateToolhelp32Snapshot, Process32FirstW, Process32NextW, PROCESSENTRY32W, TH32CS_SNAPPROCESS,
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

/// Ultra-lightweight Win32 ToolHelp32 snapshot check (avoids refreshing every process's CPU/RAM/cmdline via sysinfo).
pub fn is_process_running_sync(image_name: &str) -> bool {
    let target = image_name.trim().trim_matches('"');
    if target.is_empty() {
        return false;
    }
    unsafe {
        let snap = CreateToolhelp32Snapshot(TH32CS_SNAPPROCESS, 0);
        if snap == INVALID_HANDLE_VALUE || snap.is_null() {
            return false;
        }
        let mut entry: PROCESSENTRY32W = std::mem::zeroed();
        entry.dwSize = std::mem::size_of::<PROCESSENTRY32W>() as u32;
        let mut found = false;
        if Process32FirstW(snap, &mut entry) != 0 {
            loop {
                let len = entry
                    .szExeFile
                    .iter()
                    .position(|&c| c == 0)
                    .unwrap_or(entry.szExeFile.len());
                let name = String::from_utf16_lossy(&entry.szExeFile[..len]);
                if name.eq_ignore_ascii_case(target) {
                    found = true;
                    break;
                }
                if Process32NextW(snap, &mut entry) == 0 {
                    break;
                }
            }
        }
        let _ = CloseHandle(snap);
        found
    }
}

pub fn running_processes_lower_and_mem() -> (HashSet<String>, u64) {
    let mut names = HashSet::new();
    unsafe {
        let snap = CreateToolhelp32Snapshot(TH32CS_SNAPPROCESS, 0);
        if snap != INVALID_HANDLE_VALUE && !snap.is_null() {
            let mut entry: PROCESSENTRY32W = std::mem::zeroed();
            entry.dwSize = std::mem::size_of::<PROCESSENTRY32W>() as u32;
            if Process32FirstW(snap, &mut entry) != 0 {
                loop {
                    let len = entry
                        .szExeFile
                        .iter()
                        .position(|&c| c == 0)
                        .unwrap_or(entry.szExeFile.len());
                    names.insert(String::from_utf16_lossy(&entry.szExeFile[..len]).to_ascii_lowercase());
                    if Process32NextW(snap, &mut entry) == 0 {
                        break;
                    }
                }
            }
            let _ = CloseHandle(snap);
        }
    }
    let mut sys = shared_sys().lock().unwrap_or_else(|e| e.into_inner());
    sys.refresh_memory();
    (names, sys.used_memory())
}

pub fn current_used_memory_bytes() -> u64 {
    let mut sys = shared_sys().lock().unwrap_or_else(|e| e.into_inner());
    sys.refresh_memory();
    sys.used_memory()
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
        let alloc_elems = (buf_size as usize).div_ceil(elem_size);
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
    let mut sys = shared_sys().lock().unwrap_or_else(|e| e.into_inner());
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
    let (names, _) = running_processes_lower_and_mem();
    names.into_iter().collect()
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

    let used_before = current_used_memory_bytes();

    let mut args = vec!["/F".to_string()];
    for name in &valid {
        args.push("/IM".to_string());
        args.push(name.clone());
    }
    let _ = hidden_cmd("taskkill").args(&args).output();

    tokio::time::sleep(Duration::from_millis(1200)).await;

    let used_after = current_used_memory_bytes();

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
            ("Rockstar Games", local.join("Rockstar Games").join("Launcher").join("Logs")),
            ("GOG Galaxy", programdata_dir().join("GOG.com").join("Galaxy").join("webcache")),
            ("GOG Galaxy", local.join("GOG.com").join("Galaxy").join("logs")),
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

// ===== Native Windows Power Plans (PowrProf API — UTF-16LE, zero codepage issues) =====

const GUID_BALANCED: &str = "381b4222-f694-41f0-9685-ff5bb260df2e";
const GUID_HIGH_PERFORMANCE: &str = "8c5e7fda-e8bf-4a96-9a85-a6e23a8c635c";
const GUID_POWER_SAVER: &str = "a1841308-3541-4fab-bc81-f71556f20b4a";
const GUID_ULTIMATE_PERFORMANCE: &str = "e9a42b02-d5df-448d-aa00-03f14749eb61";

#[derive(Clone, Debug)]
struct PowerSchemeInfo {
    guid: GUID,
    guid_str: String,
    name: String,
    preset: String,
}

fn guid_to_string(g: &GUID) -> String {
    format!(
        "{:08x}-{:04x}-{:04x}-{:02x}{:02x}-{:02x}{:02x}{:02x}{:02x}{:02x}{:02x}",
        g.data1,
        g.data2,
        g.data3,
        g.data4[0],
        g.data4[1],
        g.data4[2],
        g.data4[3],
        g.data4[4],
        g.data4[5],
        g.data4[6],
        g.data4[7]
    )
}

fn parse_guid_str(raw: &str) -> Option<GUID> {
    let hex: String = raw
        .trim()
        .trim_matches(|c| c == '{' || c == '}')
        .chars()
        .filter(|c| *c != '-')
        .collect();
    if hex.len() != 32 {
        return None;
    }
    u128::from_str_radix(&hex, 16).ok().map(GUID::from_u128)
}

pub(crate) fn classify_power_plan(guid_str: &str, friendly_name: &str) -> &'static str {
    let g = guid_str.trim().to_ascii_lowercase();
    if g == GUID_BALANCED {
        return "balanced";
    }
    if g == GUID_HIGH_PERFORMANCE {
        return "high";
    }
    if g == GUID_POWER_SAVER {
        return "saver";
    }
    if g == GUID_ULTIMATE_PERFORMANCE {
        return "ultimate";
    }
    let lower = friendly_name.trim().to_lowercase();
    if lower.contains("ultimate")
        || lower.contains("الأداء الأمثل")
        || lower.contains("الأداء الفائق")
        || lower.contains("الأمثل")
    {
        return "ultimate";
    }
    if lower.contains("high performance")
        || lower.contains("أداء عال")
        || lower.contains("الأداء العالي")
    {
        return "high";
    }
    if lower.contains("balanced") || lower.contains("متوازن") {
        return "balanced";
    }
    if lower.contains("power saver") || lower.contains("موفر الطاقة") {
        return "saver";
    }
    "custom"
}

fn read_scheme_friendly_name(guid: &GUID) -> String {
    let mut size: u32 = 0;
    let first = unsafe {
        PowerReadFriendlyName(None, Some(guid), None, None, None, &mut size)
    };
    if (first != ERROR_SUCCESS && first != ERROR_MORE_DATA) || size == 0 {
        return guid_to_string(guid);
    }
    let mut buf = vec![0u8; size as usize];
    let second = unsafe {
        PowerReadFriendlyName(
            None,
            Some(guid),
            None,
            None,
            Some(buf.as_mut_ptr()),
            &mut size,
        )
    };
    if second != ERROR_SUCCESS {
        return guid_to_string(guid);
    }
    let u16s: Vec<u16> = buf[..size as usize]
        .chunks_exact(2)
        .map(|c| u16::from_le_bytes([c[0], c[1]]))
        .take_while(|&ch| ch != 0)
        .collect();
    let s = String::from_utf16_lossy(&u16s).trim().to_string();
    if s.is_empty() {
        guid_to_string(guid)
    } else {
        s
    }
}

fn enumerate_power_schemes() -> Vec<PowerSchemeInfo> {
    let mut out = Vec::new();
    let mut index: u32 = 0;
    loop {
        let mut guid = GUID::default();
        let mut size = std::mem::size_of::<GUID>() as u32;
        let status = unsafe {
            PowerEnumerate(
                None,
                None,
                None,
                ACCESS_SCHEME,
                index,
                Some(&mut guid as *mut GUID as *mut u8),
                &mut size,
            )
        };
        if status == ERROR_NO_MORE_ITEMS {
            break;
        }
        if status != ERROR_SUCCESS {
            break;
        }
        let guid_str = guid_to_string(&guid);
        let name = read_scheme_friendly_name(&guid);
        let preset = classify_power_plan(&guid_str, &name).to_string();
        out.push(PowerSchemeInfo {
            guid,
            guid_str,
            name,
            preset,
        });
        index += 1;
        if index > 64 {
            break;
        }
    }
    out
}

fn get_active_power_guid() -> Option<GUID> {
    let mut ptr: *mut GUID = std::ptr::null_mut();
    let status = unsafe { PowerGetActiveScheme(None, &mut ptr) };
    if status != ERROR_SUCCESS || ptr.is_null() {
        return None;
    }
    let guid = unsafe { *ptr };
    unsafe {
        let _ = LocalFree(HLOCAL(ptr as *mut _));
    }
    Some(guid)
}

fn build_power_plan_payload() -> Value {
    let active_guid = get_active_power_guid();
    let active_guid_str = active_guid.as_ref().map(guid_to_string).unwrap_or_default();
    let schemes = enumerate_power_schemes();

    let active_info = schemes
        .iter()
        .find(|s| s.guid_str.eq_ignore_ascii_case(&active_guid_str));

    let active_name = active_info
        .map(|s| s.name.clone())
        .or_else(|| active_guid.as_ref().map(read_scheme_friendly_name))
        .unwrap_or_default();

    let active_preset = active_info
        .map(|s| s.preset.clone())
        .unwrap_or_else(|| classify_power_plan(&active_guid_str, &active_name).to_string());

    // Deduplicate plans per preset for a clean UI list while keeping active first
    let mut seen_presets: HashSet<String> = HashSet::new();
    let mut plans_json: Vec<Value> = Vec::new();
    for s in &schemes {
        let is_active = s.guid_str.eq_ignore_ascii_case(&active_guid_str);
        if s.preset != "custom" && !is_active && !seen_presets.insert(s.preset.clone()) {
            continue;
        }
        if is_active && s.preset != "custom" {
            seen_presets.insert(s.preset.clone());
        }
        plans_json.push(json!({
            "guid": s.guid_str,
            "name": s.name,
            "preset": s.preset,
            "active": is_active
        }));
    }

    json!({
        "available": !active_guid_str.is_empty(),
        "activeGuid": active_guid_str,
        "activeName": active_name,
        "activePreset": active_preset,
        "plans": plans_json
    })
}

#[tauri::command]
pub async fn get_power_plan() -> Value {
    tauri::async_runtime::spawn_blocking(build_power_plan_payload)
        .await
        .unwrap_or_else(|_| json!({ "available": false }))
}

#[tauri::command]
pub async fn set_power_plan(preset: String) -> Value {
    let preset_clean = preset.trim().to_ascii_lowercase();
    tauri::async_runtime::spawn_blocking(move || {
        let canonical_str = match preset_clean.as_str() {
            "balanced" => GUID_BALANCED,
            "high" | "high_performance" => GUID_HIGH_PERFORMANCE,
            "ultimate" | "ultimate_performance" => GUID_ULTIMATE_PERFORMANCE,
            "saver" | "power_saver" => GUID_POWER_SAVER,
            other => {
                if let Some(custom_guid) = parse_guid_str(other) {
                    let status = unsafe { PowerSetActiveScheme(None, Some(&custom_guid)) };
                    let mut payload = build_power_plan_payload();
                    payload["success"] = json!(status == ERROR_SUCCESS);
                    if status != ERROR_SUCCESS {
                        payload["error"] = json!(format!("Windows rejected scheme switch (code {})", status.0));
                    }
                    return payload;
                }
                return json!({ "success": false, "error": "Unknown power plan preset." });
            }
        };

        let schemes = enumerate_power_schemes();
        let target_preset_key = match preset_clean.as_str() {
            "high_performance" => "high",
            "ultimate_performance" => "ultimate",
            "power_saver" => "saver",
            p => p,
        };

        // 1. Prefer exact canonical GUID if already installed, else any existing scheme matching this preset
        //    (avoids creating duplicate Ultimate Performance plans!)
        let existing = schemes
            .iter()
            .find(|s| s.guid_str.eq_ignore_ascii_case(canonical_str))
            .or_else(|| schemes.iter().find(|s| s.preset == target_preset_key));

        let target_guid = if let Some(found) = existing {
            Some(found.guid)
        } else {
            // Try activating canonical GUID directly first, then duplicate once if hidden
            let direct = parse_guid_str(canonical_str);
            if let Some(g) = direct {
                let status = unsafe { PowerSetActiveScheme(None, Some(&g)) };
                if status == ERROR_SUCCESS {
                    let mut payload = build_power_plan_payload();
                    payload["success"] = json!(true);
                    return payload;
                }
            }
            // Duplicate hidden scheme (e.g. Ultimate Performance on Windows 10/11)
            let dup = hidden_cmd("powercfg")
                .args(["-duplicatescheme", canonical_str])
                .output();
            if let Ok(out) = dup {
                if out.status.success() {
                    let text = String::from_utf8_lossy(&out.stdout);
                    // Extract GUID from output: "Power Scheme GUID: xxxxxxxx-xxxx-xxxx-xxxx-xxxxxxxxxxxx ..."
                    text.split_whitespace()
                        .find_map(parse_guid_str)
                        .or_else(|| {
                            enumerate_power_schemes()
                                .into_iter()
                                .find(|s| s.preset == target_preset_key)
                                .map(|s| s.guid)
                        })
                } else {
                    None
                }
            } else {
                None
            }
        };

        let Some(guid) = target_guid else {
            let mut payload = build_power_plan_payload();
            payload["success"] = json!(false);
            payload["error"] = json!("This power plan is not supported by your Windows power mode (e.g. Modern Standby).");
            return payload;
        };

        let status = unsafe { PowerSetActiveScheme(None, Some(&guid)) };
        let mut payload = build_power_plan_payload();
        if status == ERROR_SUCCESS {
            payload["success"] = json!(true);
        } else {
            payload["success"] = json!(false);
            payload["error"] = json!(format!("Failed to switch power plan (code {}).", status.0));
        }
        payload
    })
    .await
    .unwrap_or_else(|e| json!({ "success": false, "error": e.to_string() }))
}

// ===== Disk Space & Top Games Storage Breakdown =====

fn extract_drive_letter(path_str: &str) -> String {
    let bytes = path_str.as_bytes();
    if bytes.len() >= 2 && bytes[0].is_ascii_alphabetic() && bytes[1] == b':' {
        format!("{}:", (bytes[0] as char).to_ascii_uppercase())
    } else {
        String::new()
    }
}

#[tauri::command]
pub async fn get_storage_overview() -> Value {
    tauri::async_runtime::spawn_blocking(|| {
        let gb = 1_073_741_824.0_f64;

        // 1. Local Disks via sysinfo
        let disks_list = Disks::new_with_refreshed_list();
        let mut disk_map: BTreeMap<String, Value> = BTreeMap::new();
        for d in disks_list.list() {
            let total = d.total_space();
            if total == 0 {
                continue;
            }
            let mount = d.mount_point().to_string_lossy().into_owned();
            if mount.is_empty() {
                continue;
            }
            let avail = d.available_space();
            let used = total.saturating_sub(avail);
            let pct = ((used as f64 / total as f64) * 100.0).round() as u64;
            let key = mount.to_ascii_uppercase();
            disk_map.entry(key).or_insert_with(|| {
                json!({
                    "mount": mount,
                    "drive": extract_drive_letter(&mount),
                    "name": d.name().to_string_lossy().into_owned(),
                    "fs": d.file_system().to_string_lossy().into_owned(),
                    "totalBytes": total,
                    "usedBytes": used,
                    "availableBytes": avail,
                    "usagePercent": pct,
                    "totalGB": format!("{:.1}", total as f64 / gb),
                    "usedGB": format!("{:.1}", used as f64 / gb),
                    "availableGB": format!("{:.1}", avail as f64 / gb)
                })
            });
        }
        let disks: Vec<Value> = disk_map.into_values().collect();

        // 2. Installed Game Sizes (fast manifest reads: Steam .acf + Epic .item)
        struct GameSizeEntry {
            name: String,
            id: String,
            platform: &'static str,
            size_bytes: u64,
            drive: String,
            install_path: String,
        }

        let mut games: Vec<GameSizeEntry> = Vec::new();
        let mut seen_steam: HashSet<String> = HashSet::new();

        if let Some(steam_path) = find_steam_path() {
            for root in steam_library_roots(&steam_path) {
                let apps_dir = root.join("steamapps");
                let Ok(entries) = fs::read_dir(&apps_dir) else {
                    continue;
                };
                for entry in entries.flatten() {
                    let fname = entry.file_name().to_string_lossy().into_owned();
                    if !fname.starts_with("appmanifest_") || !fname.ends_with(".acf") {
                        continue;
                    }
                    let Ok(content) = read_text_file(&entry.path()) else {
                        continue;
                    };
                    let parsed = parse_vdf(&content);
                    let Some(state) = get_ci(&parsed, "AppState") else {
                        continue;
                    };
                    let name = get_str_ci(state, "name").unwrap_or_default();
                    let app_id = get_str_ci(state, "appid").unwrap_or_default();
                    if name.is_empty()
                        || app_id.is_empty()
                        || name == "Steamworks Common Redistributables"
                        || !seen_steam.insert(app_id.clone())
                    {
                        continue;
                    }
                    let size_bytes = get_str_ci(state, "SizeOnDisk")
                        .and_then(|s| s.parse::<u64>().ok())
                        .unwrap_or(0);
                    let install_dir = get_str_ci(state, "installdir").unwrap_or_default();
                    let full_path = if !install_dir.is_empty() {
                        apps_dir.join("common").join(&install_dir)
                    } else {
                        apps_dir.clone()
                    };
                    let path_str = full_path.to_string_lossy().into_owned();
                    let drive = extract_drive_letter(&path_str);
                    if size_bytes > 0 {
                        games.push(GameSizeEntry {
                            name,
                            id: app_id,
                            platform: "steam",
                            size_bytes,
                            drive,
                            install_path: path_str,
                        });
                    }
                }
            }
        }

        // Epic Games manifests
        let epic_manifests = programdata_dir()
            .join("Epic")
            .join("EpicGamesLauncher")
            .join("Data")
            .join("Manifests");
        if let Ok(entries) = fs::read_dir(&epic_manifests) {
            for entry in entries.flatten() {
                let fname = entry.file_name().to_string_lossy().into_owned();
                if !fname.ends_with(".item") {
                    continue;
                }
                if let Ok(raw) = fs::read_to_string(entry.path()) {
                    if let Ok(item) = serde_json::from_str::<Value>(&raw) {
                        let display = item.get("DisplayName").and_then(|v| v.as_str()).unwrap_or("");
                        let app_name = item.get("AppName").and_then(|v| v.as_str()).unwrap_or("");
                        let size_bytes = item
                            .get("InstallSize")
                            .and_then(|v| v.as_u64())
                            .unwrap_or(0);
                        let loc = item
                            .get("InstallLocation")
                            .and_then(|v| v.as_str())
                            .unwrap_or("");
                        if !display.is_empty() && !app_name.is_empty() && size_bytes > 0 {
                            games.push(GameSizeEntry {
                                name: display.to_string(),
                                id: app_name.to_string(),
                                platform: "epic",
                                size_bytes,
                                drive: extract_drive_letter(loc),
                                install_path: loc.to_string(),
                            });
                        }
                    }
                }
            }
        }

        games.sort_by_key(|a| std::cmp::Reverse(a.size_bytes));
        let total_games_bytes: u64 = games.iter().map(|g| g.size_bytes).sum();
        let total_games_count = games.len();
        let max_game_bytes = games.first().map(|g| g.size_bytes).unwrap_or(1).max(1);

        let top_games: Vec<Value> = games
            .into_iter()
            .take(10)
            .map(|g| {
                let share_pct = ((g.size_bytes as f64 / max_game_bytes as f64) * 100.0).round() as u64;
                json!({
                    "name": g.name,
                    "id": g.id,
                    "platform": g.platform,
                    "sizeBytes": g.size_bytes,
                    "sizeGB": format!("{:.1}", g.size_bytes as f64 / gb),
                    "drive": g.drive,
                    "installPath": g.install_path,
                    "barPercent": share_pct.max(4)
                })
            })
            .collect();

        json!({
            "success": true,
            "disks": disks,
            "topGames": top_games,
            "totalGamesBytes": total_games_bytes,
            "totalGamesGB": format!("{:.1}", total_games_bytes as f64 / gb),
            "totalGamesCount": total_games_count
        })
    })
    .await
    .unwrap_or_else(|e| json!({ "success": false, "error": e.to_string() }))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn classifies_standard_and_localized_power_plans() {
        assert_eq!(classify_power_plan(GUID_BALANCED, "متوازن"), "balanced");
        assert_eq!(classify_power_plan(GUID_HIGH_PERFORMANCE, "أداء عالٍ"), "high");
        assert_eq!(classify_power_plan(GUID_POWER_SAVER, "Power saver"), "saver");
        assert_eq!(
            classify_power_plan("34a65880-1c2b-4d2c-9468-52ac910a83c6", "الأداء الأمثل"),
            "ultimate"
        );
        assert_eq!(
            classify_power_plan("11111111-2222-3333-4444-555555555555", "Ultimate Performance"),
            "ultimate"
        );
        assert_eq!(
            classify_power_plan("11111111-2222-3333-4444-555555555555", "My Laptop Plan"),
            "custom"
        );
    }

    #[test]
    fn parses_and_formats_guids_roundtrip() {
        let g = parse_guid_str(GUID_BALANCED).expect("valid guid");
        assert_eq!(guid_to_string(&g), GUID_BALANCED);
        assert!(parse_guid_str("not-a-guid").is_none());
    }

    #[test]
    fn toolhelp_process_check_detects_self_and_rejects_missing() {
        let self_exe = std::env::current_exe()
            .ok()
            .and_then(|p| p.file_name().map(|n| n.to_string_lossy().into_owned()))
            .expect("current_exe name");
        assert!(is_process_running_sync(&self_exe));
        assert!(!is_process_running_sync("definitely_not_a_real_process_99999.exe"));
    }
}
