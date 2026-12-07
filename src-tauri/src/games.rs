use crate::steam::{find_steam_path, steam_library_roots};
use crate::storage::hidden_cmd;
use crate::vdf::{get_ci, get_str_ci, parse_vdf, read_text_file};
use base64::engine::general_purpose::STANDARD as BASE64;
use base64::Engine;
use serde_json::{json, Value};
use std::collections::{HashMap, HashSet};
use std::fs;
use std::path::{Path, PathBuf};
use std::process::Command;
use winreg::enums::HKEY_LOCAL_MACHINE;
use winreg::RegKey;

#[tauri::command]
pub fn get_installed_games() -> Vec<Value> {
    let mut games: Vec<Value> = Vec::new();

    // 1. Steam Games
    if let Some(steam_path) = find_steam_path() {
        let mut seen: HashSet<String> = HashSet::new();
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
                    || !seen.insert(app_id.clone())
                {
                    continue;
                }
                let owner_id = get_str_ci(state, "LastOwner");
                games.push(json!({
                    "name": name,
                    "id": app_id,
                    "platform": "steam",
                    "icon": "<i class=\"fa-brands fa-steam\"></i>",
                    "color": "#1e293b, #000",
                    "ownerId": owner_id
                }));
            }
        }
    }

    // 2. Epic Games
    let epic_manifests = Path::new("C:\\ProgramData\\Epic\\EpicGamesLauncher\\Data\\Manifests");
    if let Ok(entries) = fs::read_dir(epic_manifests) {
        for entry in entries.flatten() {
            let fname = entry.file_name().to_string_lossy().into_owned();
            if !fname.ends_with(".item") {
                continue;
            }
            if let Ok(raw) = fs::read_to_string(entry.path()) {
                if let Ok(item) = serde_json::from_str::<Value>(&raw) {
                    let display = item.get("DisplayName").and_then(|v| v.as_str()).unwrap_or("");
                    let app_name = item.get("AppName").and_then(|v| v.as_str()).unwrap_or("");
                    if !display.is_empty() && !app_name.is_empty() {
                        games.push(json!({
                            "name": display,
                            "id": app_name,
                            "platform": "epic",
                            "icon": "<i class=\"fa-solid fa-e\"></i>",
                            "color": "#1e293b, #313131"
                        }));
                    }
                }
            }
        }
    }

    // 3. Xbox Games
    let xbox_dir = Path::new("C:\\XboxGames");
    if let Ok(entries) = fs::read_dir(xbox_dir) {
        for entry in entries.flatten() {
            let folder = entry.file_name().to_string_lossy().into_owned();
            let lower = folder.to_ascii_lowercase();
            if lower.contains("dlc")
                || lower.contains("stub")
                || lower.contains("gamesave")
                || lower.contains("pack")
                || lower.contains("tracker")
            {
                continue;
            }
            let game_dir = entry.path();
            if !game_dir.is_dir() {
                continue;
            }
            let mut exe_path = game_dir.join("Content").join("gamelaunchhelper.exe");
            if !exe_path.exists() {
                exe_path = game_dir.join("gamelaunchhelper.exe");
            }
            if exe_path.exists() {
                games.push(json!({
                    "name": folder,
                    "id": folder,
                    "platform": "xbox",
                    "icon": "<i class=\"fa-brands fa-xbox\" style=\"color: #107c10; font-size: 2.5rem;\"></i>",
                    "color": "#1e293b, #107c10",
                    "exe": exe_path.to_string_lossy().into_owned()
                }));
            }
        }
    }

    // 4. Battle.net Games (Heuristic Scan)
    let bnet_games = [
        ("Call of Duty", "Call of Duty Launcher.exe"),
        ("Overwatch", "Overwatch Launcher.exe"),
        ("World of Warcraft", "World of Warcraft Launcher.exe"),
        ("Diablo IV", "Diablo IV Launcher.exe"),
        ("Hearthstone", "Hearthstone.exe"),
    ];
    for base in ["C:\\Program Files (x86)", "C:\\Program Files"] {
        let base_dir = Path::new(base);
        if !base_dir.exists() {
            continue;
        }
        for (folder, exe) in bnet_games {
            let exe_path = base_dir.join(folder).join(exe);
            if exe_path.exists() {
                games.push(json!({
                    "id": folder,
                    "name": folder,
                    "platform": "battlenet",
                    "exe": exe_path.to_string_lossy().into_owned(),
                    "icon": "<i class=\"fa-brands fa-battle-net\" style=\"color: #00a4e4; font-size: 2.5rem;\"></i>"
                }));
            }
        }
    }

    // 5. EA App Games
    let ea_dir = Path::new("C:\\Program Files\\EA Games");
    if let Ok(entries) = fs::read_dir(ea_dir) {
        for entry in entries.flatten() {
            let game_path = entry.path();
            if !game_path.is_dir() {
                continue;
            }
            let folder = entry.file_name().to_string_lossy().into_owned();
            if let Ok(files) = fs::read_dir(&game_path) {
                let exe = files.flatten().map(|e| e.path()).find(|p| {
                    let name = p
                        .file_name()
                        .and_then(|s| s.to_str())
                        .unwrap_or("")
                        .to_ascii_lowercase();
                    name.ends_with(".exe")
                        && !name.contains("cleanup")
                        && !name.contains("touchup")
                });
                if let Some(exe_path) = exe {
                    games.push(json!({
                        "id": folder,
                        "name": folder,
                        "platform": "ea",
                        "exe": exe_path.to_string_lossy().into_owned(),
                        "icon": "<strong style=\"color: #ff4747; font-size: 2rem;\">EA</strong>"
                    }));
                }
            }
        }
    }

    // 6. GOG Galaxy Games (via Windows Registry)
    let hklm = RegKey::predef(HKEY_LOCAL_MACHINE);
    let mut seen_gog: HashSet<String> = HashSet::new();
    for sub in [
        "SOFTWARE\\WOW6432Node\\GOG.com\\Games",
        "SOFTWARE\\GOG.com\\Games",
    ] {
        if let Ok(games_key) = hklm.open_subkey(sub) {
            for child in games_key.enum_keys().flatten() {
                if !seen_gog.insert(child.clone()) {
                    continue;
                }
                if let Ok(gkey) = games_key.open_subkey(&child) {
                    let name = gkey.get_value::<String, _>("gameName").unwrap_or_default();
                    let exe = gkey.get_value::<String, _>("exe").unwrap_or_default();
                    let game_id = gkey.get_value::<String, _>("gameID").unwrap_or(child);
                    if !name.is_empty() && !exe.is_empty() && Path::new(&exe).exists() {
                        games.push(json!({
                            "id": game_id,
                            "name": name,
                            "platform": "gog",
                            "exe": exe,
                            "icon": "<strong style=\"color: #a855f7; font-size: 1.45rem;\">GOG</strong>",
                            "color": "#1e293b, #6b21a8"
                        }));
                    }
                }
            }
        }
    }

    // 7. Rockstar Games (via Windows Registry)
    let mut seen_rockstar: HashSet<String> = HashSet::new();
    for sub in [
        "SOFTWARE\\WOW6432Node\\Rockstar Games",
        "SOFTWARE\\Rockstar Games",
    ] {
        if let Ok(rk) = hklm.open_subkey(sub) {
            for child in rk.enum_keys().flatten() {
                let lower = child.to_ascii_lowercase();
                if lower == "launcher" || lower.contains("social club") || !seen_rockstar.insert(lower) {
                    continue;
                }
                if let Ok(gkey) = rk.open_subkey(&child) {
                    let folder = gkey.get_value::<String, _>("InstallFolder").unwrap_or_default();
                    if folder.is_empty() {
                        continue;
                    }
                    let dir_path = Path::new(&folder);
                    if let Ok(files) = fs::read_dir(dir_path) {
                        let exe = files.flatten().map(|e| e.path()).find(|p| {
                            let fname = p
                                .file_name()
                                .and_then(|s| s.to_str())
                                .unwrap_or("")
                                .to_ascii_lowercase();
                            fname.ends_with(".exe")
                                && !fname.contains("unins")
                                && !fname.contains("redist")
                                && !fname.contains("setup")
                                && !fname.contains("launcher")
                        });
                        if let Some(exe_path) = exe {
                            games.push(json!({
                                "id": child.clone(),
                                "name": child,
                                "platform": "rockstar",
                                "exe": exe_path.to_string_lossy().into_owned(),
                                "icon": "<strong style=\"color: #f59e0b; font-size: 1.65rem;\">R★</strong>",
                                "color": "#1e293b, #b45309"
                            }));
                        }
                    }
                }
            }
        }
    }

    games.sort_by(|a, b| {
        let na = a.get("name").and_then(|v| v.as_str()).unwrap_or("").to_ascii_lowercase();
        let nb = b.get("name").and_then(|v| v.as_str()).unwrap_or("").to_ascii_lowercase();
        na.cmp(&nb)
    });
    games
}

#[tauri::command]
pub fn launch_game(platform: String, id: String, exe_path: Option<String>) -> Value {
    match platform.as_str() {
        "steam" => {
            let digits: String = id.chars().filter(|c| c.is_ascii_digit()).collect();
            if digits.is_empty() {
                return json!({ "success": false });
            }
            let uri = format!("steam://rungameid/{}", digits);
            let ok = hidden_cmd("cmd").args(["/C", "start", "", &uri]).spawn().is_ok();
            json!({ "success": ok })
        }
        "epic" => {
            if id.is_empty() || id.contains('"') || id.contains('&') {
                return json!({ "success": false });
            }
            let uri = format!(
                "com.epicgames.launcher://apps/{}?action=launch&silent=true",
                id.replace(' ', "%20")
            );
            let ok = hidden_cmd("cmd").args(["/C", "start", "", &uri]).spawn().is_ok();
            json!({ "success": ok })
        }
        _ => {
            let Some(exe) = exe_path else {
                return json!({ "success": false });
            };
            let p = PathBuf::from(exe.trim());
            if !p.exists() {
                return json!({ "success": false });
            }
            let ok = Command::new(&p).spawn().is_ok();
            json!({ "success": ok })
        }
    }
}

#[tauri::command]
pub fn pick_cover_image() -> Option<String> {
    rfd::FileDialog::new()
        .add_filter("Images", &["png", "jpg", "jpeg", "webp"])
        .pick_file()
        .map(|p| p.to_string_lossy().into_owned())
}

#[tauri::command]
pub fn resolve_cover_urls(covers: HashMap<String, String>) -> HashMap<String, String> {
    let mut out = HashMap::new();
    for (game_id, raw_path) in covers {
        let p = Path::new(raw_path.trim());
        if !p.exists() {
            continue;
        }
        let Ok(bytes) = fs::read(p) else {
            continue;
        };
        if bytes.is_empty() || bytes.len() > 15 * 1024 * 1024 {
            continue;
        }
        let ext = p
            .extension()
            .and_then(|s| s.to_str())
            .unwrap_or("png")
            .to_ascii_lowercase();
        let mime = match ext.as_str() {
            "jpg" | "jpeg" => "image/jpeg",
            "webp" => "image/webp",
            "gif" => "image/gif",
            _ => "image/png",
        };
        out.insert(
            game_id,
            format!("data:{};base64,{}", mime, BASE64.encode(&bytes)),
        );
    }
    out
}
