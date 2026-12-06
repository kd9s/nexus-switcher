use reqwest::Client;
use serde_json::{json, Map, Value};
use std::env;
use std::fs::File;
use std::io::Write;
use std::process::Command;
use std::time::{Duration, Instant};
use tauri::{AppHandle, Emitter};

const ALLOWED_RELEASE_DOWNLOAD_PREFIX: &str =
    "https://github.com/kd9s/nexus-switcher/releases/download/";

fn compare_versions(a: &str, b: &str) -> i32 {
    let pa: Vec<i32> = a.split('.').map(|s| s.parse::<i32>().unwrap_or(0)).collect();
    let pb: Vec<i32> = b.split('.').map(|s| s.parse::<i32>().unwrap_or(0)).collect();
    let max_len = pa.len().max(pb.len());
    for i in 0..max_len {
        let diff = *pa.get(i).unwrap_or(&0) - *pb.get(i).unwrap_or(&0);
        if diff != 0 {
            return diff;
        }
    }
    0
}

fn pick_installer_asset(release: &Value) -> Option<(String, String, u64)> {
    let assets = release.get("assets")?.as_array()?;
    let mut fallback: Option<(String, String, u64)> = None;
    for asset in assets {
        let name = asset.get("name").and_then(|v| v.as_str()).unwrap_or("");
        let url = asset
            .get("browser_download_url")
            .and_then(|v| v.as_str())
            .unwrap_or("");
        let size = asset.get("size").and_then(|v| v.as_u64()).unwrap_or(0);
        let lower = name.to_ascii_lowercase();
        if !lower.ends_with(".exe") || !url.starts_with(ALLOWED_RELEASE_DOWNLOAD_PREFIX) {
            continue;
        }
        if lower.contains("setup") {
            return Some((name.to_string(), url.to_string(), size));
        }
        if fallback.is_none() {
            fallback = Some((name.to_string(), url.to_string(), size));
        }
    }
    fallback
}

#[tauri::command]
pub async fn check_updates() -> Value {
    let current = env!("CARGO_PKG_VERSION").to_string();
    let Ok(client) = Client::builder()
        .timeout(Duration::from_secs(6))
        .user_agent("NexusSwitcher")
        .build()
    else {
        return json!({ "success": false, "error": "client", "current": current });
    };

    let resp = match client
        .get("https://api.github.com/repos/kd9s/nexus-switcher/releases/latest")
        .send()
        .await
    {
        Ok(r) => r,
        Err(e) => {
            let err = if e.is_timeout() { "timeout" } else { "network" };
            return json!({ "success": false, "error": err, "current": current });
        }
    };

    let Ok(release) = resp.json::<Value>().await else {
        return json!({ "success": false, "error": "parse_error", "current": current });
    };
    let latest = release
        .get("tag_name")
        .and_then(|v| v.as_str())
        .unwrap_or("")
        .trim_start_matches('v')
        .to_string();
    if latest.is_empty() {
        return json!({ "success": false, "error": "no_release", "current": current });
    }
    let has_update = compare_versions(&latest, &current) > 0;
    let installer = pick_installer_asset(&release);

    json!({
        "success": true,
        "current": current,
        "latest": latest,
        "hasUpdate": has_update,
        "url": release.get("html_url").and_then(|v| v.as_str()).unwrap_or(""),
        "notes": release.get("body").and_then(|v| v.as_str()).unwrap_or(""),
        "installerName": installer.as_ref().map(|(n, _, _)| n.clone()),
        "installerUrl": installer.as_ref().map(|(_, u, _)| u.clone()),
        "installerSize": installer.as_ref().map(|(_, _, s)| *s).unwrap_or(0)
    })
}

/// Downloads a verified release installer from kd9s/nexus-switcher, emits live progress,
/// launches the installer, and exits the app cleanly so files aren't locked.
#[tauri::command]
pub async fn download_and_install_update(app: AppHandle, url: String) -> Value {
    let trimmed = url.trim();
    if !trimmed.starts_with(ALLOWED_RELEASE_DOWNLOAD_PREFIX)
        || !trimmed.to_ascii_lowercase().ends_with(".exe")
    {
        return json!({ "success": false, "error": "Invalid update download URL" });
    }

    let Ok(client) = Client::builder()
        .timeout(Duration::from_secs(120))
        .user_agent("NexusSwitcher")
        .build()
    else {
        return json!({ "success": false, "error": "HTTP client error" });
    };

    let mut resp = match client.get(trimmed).send().await {
        Ok(r) if r.status().is_success() => r,
        Ok(r) => {
            return json!({ "success": false, "error": format!("HTTP {}", r.status().as_u16()) })
        }
        Err(e) => return json!({ "success": false, "error": e.to_string() }),
    };

    let total = resp.content_length().unwrap_or(0);
    let dest = env::temp_dir().join("NexusSwitcher-Update-Setup.exe");
    let mut file = match File::create(&dest) {
        Ok(f) => f,
        Err(e) => return json!({ "success": false, "error": e.to_string() }),
    };

    let mut downloaded: u64 = 0;
    let mut last_emit = Instant::now();
    let _ = app.emit(
        "update-download-progress",
        json!({ "downloaded": 0, "total": total, "percent": 0 }),
    );

    loop {
        match resp.chunk().await {
            Ok(Some(chunk)) => {
                if let Err(e) = file.write_all(&chunk) {
                    return json!({ "success": false, "error": e.to_string() });
                }
                downloaded = downloaded.saturating_add(chunk.len() as u64);
                if last_emit.elapsed() >= Duration::from_millis(120) {
                    let percent = if total > 0 {
                        ((downloaded as f64 / total as f64) * 100.0).round().min(100.0) as u64
                    } else {
                        0
                    };
                    let _ = app.emit(
                        "update-download-progress",
                        json!({ "downloaded": downloaded, "total": total, "percent": percent }),
                    );
                    last_emit = Instant::now();
                }
            }
            Ok(None) => break,
            Err(e) => return json!({ "success": false, "error": e.to_string() }),
        }
    }

    if let Err(e) = file.flush() {
        return json!({ "success": false, "error": e.to_string() });
    }
    drop(file);

    let _ = app.emit(
        "update-download-progress",
        json!({ "downloaded": downloaded, "total": total.max(downloaded), "percent": 100 }),
    );

    if let Err(e) = Command::new(&dest).spawn() {
        return json!({ "success": false, "error": e.to_string() });
    }

    let app_clone = app.clone();
    tauri::async_runtime::spawn(async move {
        tokio::time::sleep(Duration::from_millis(500)).await;
        crate::request_clean_exit(&app_clone);
    });

    json!({ "success": true, "path": dest.to_string_lossy() })
}

async fn probe_service(client: &Client, url: &str) -> Value {
    let start = Instant::now();
    match client.head(url).send().await {
        Ok(res) => {
            let latency = start.elapsed().as_millis() as u64;
            let code = res.status().as_u16();
            let status = if (200..400).contains(&code) {
                if latency > 2000 { "minor" } else { "normal" }
            } else if code >= 500 {
                "major"
            } else {
                "minor"
            };
            let title = match status {
                "normal" => format!("{}ms", latency),
                "minor" => format!("Slow ({}ms)", latency),
                _ => "Issues".to_string(),
            };
            json!({ "status": status, "title": title, "latency": latency })
        }
        Err(_) => {
            let latency = start.elapsed().as_millis() as u64;
            json!({ "status": "offline", "title": "Offline", "latency": latency })
        }
    }
}

#[tauri::command]
pub async fn get_steam_status() -> Value {
    let Ok(client) = Client::builder()
        .timeout(Duration::from_secs(5))
        .user_agent("NexusSwitcher/1.0")
        .build()
    else {
        return json!({ "success": false, "error": "client init failed" });
    };

    let (r0, r1, r2, r3, r4, r5, r6) = tokio::join!(
        probe_service(&client, "https://store.steampowered.com/"),
        probe_service(&client, "https://steamcommunity.com/"),
        probe_service(&client, "https://api.steampowered.com/ISteamWebAPIUtil/GetServerInfo/v1/"),
        probe_service(&client, "https://cdn.akamai.steamstatic.com/"),
        probe_service(&client, "https://cdn.cloudflare.steamstatic.com/"),
        probe_service(&client, "https://help.steampowered.com/"),
        probe_service(&client, "https://partner.steamgames.com/"),
    );

    let mut services = Map::new();
    services.insert("Steam Store".into(), r0);
    services.insert("Community".into(), r1);
    services.insert("Web API".into(), r2);
    services.insert("CDN (Akamai)".into(), r3);
    services.insert("CDN (Cloudflare)".into(), r4);
    services.insert("Help Site".into(), r5);
    services.insert("Partner Network".into(), r6);

    json!({ "success": true, "services": services })
}

#[tauri::command]
pub async fn fetch_free_games() -> Value {
    let Ok(client) = Client::builder()
        .timeout(Duration::from_secs(8))
        .user_agent("NexusSwitcher/1.0")
        .build()
    else {
        return json!({ "success": false, "error": "client init failed" });
    };

    let resp = match client
        .get("https://www.gamerpower.com/api/giveaways?platform=pc")
        .send()
        .await
    {
        Ok(r) if r.status().is_success() => r,
        Ok(r) => return json!({ "success": false, "error": format!("API Error: {}", r.status().as_u16()) }),
        Err(e) => return json!({ "success": false, "error": e.to_string() }),
    };

    let Ok(list) = resp.json::<Vec<Value>>().await else {
        return json!({ "success": false, "error": "parse_error" });
    };

    let filtered: Vec<Value> = list
        .into_iter()
        .filter(|g| {
            let is_game = g.get("type").and_then(|v| v.as_str()) == Some("Game");
            let plats = g
                .get("platforms")
                .and_then(|v| v.as_str())
                .unwrap_or("")
                .to_ascii_lowercase();
            is_game && (plats.contains("steam") || plats.contains("epic") || plats.contains("gog"))
        })
        .take(10)
        .collect();

    json!({ "success": true, "games": filtered })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn compares_semver_versions_correctly() {
        assert!(compare_versions("2.0.0", "1.0.6") > 0);
        assert!(compare_versions("2.0.10", "2.0.2") > 0);
        assert_eq!(compare_versions("2.0.0", "2.0.0"), 0);
        assert!(compare_versions("1.9.9", "2.0.0") < 0);
    }

    #[test]
    fn picks_only_allowlisted_installer_asset() {
        let release = json!({
            "assets": [
                {
                    "name": "Nexus.Switcher.exe",
                    "browser_download_url": "https://github.com/kd9s/nexus-switcher/releases/download/v2.0.0/Nexus.Switcher.exe",
                    "size": 5000000
                },
                {
                    "name": "Nexus.Switcher_2.0.0_x64-setup.exe",
                    "browser_download_url": "https://github.com/kd9s/nexus-switcher/releases/download/v2.0.0/Nexus.Switcher_2.0.0_x64-setup.exe",
                    "size": 2200000
                }
            ]
        });
        let picked = pick_installer_asset(&release).expect("should pick setup exe");
        assert_eq!(picked.0, "Nexus.Switcher_2.0.0_x64-setup.exe");
        assert_eq!(picked.2, 2200000);

        let untrusted = json!({
            "assets": [
                {
                    "name": "Nexus_setup.exe",
                    "browser_download_url": "https://evil.example.com/Nexus_setup.exe",
                    "size": 100
                }
            ]
        });
        assert!(pick_installer_asset(&untrusted).is_none());
    }
}
