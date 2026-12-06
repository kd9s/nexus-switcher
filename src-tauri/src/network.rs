use reqwest::Client;
use serde_json::{json, Map, Value};
use std::time::{Duration, Instant};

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
    json!({
        "success": true,
        "current": current,
        "latest": latest,
        "hasUpdate": has_update,
        "url": release.get("html_url").and_then(|v| v.as_str()).unwrap_or(""),
        "notes": release.get("body").and_then(|v| v.as_str()).unwrap_or("")
    })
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
