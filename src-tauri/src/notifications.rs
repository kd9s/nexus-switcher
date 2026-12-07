use crate::storage::user_data_dir;
use serde_json::{json, Value};
use std::fs;
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, Ordering};
use windows::core::HSTRING;
use windows::Data::Xml::Dom::XmlDocument;
use windows::UI::Notifications::{ToastNotification, ToastNotificationManager};
use windows::Win32::System::Com::{CoInitializeEx, COINIT_MULTITHREADED};
use winreg::enums::*;
use winreg::RegKey;

pub const APP_AUMID: &str = "com.darkg.nexusswitcher";

static TRAY_NOTIFICATIONS_ENABLED: AtomicBool = AtomicBool::new(true);

const EMBEDDED_ICON_PNG: &[u8] = include_bytes!("../icons/128x128.png");

fn ensure_toast_icon_path() -> Option<PathBuf> {
    let dir = user_data_dir();
    let _ = fs::create_dir_all(&dir);
    let icon_path = dir.join("nexus-icon.png");
    if !icon_path.exists() {
        let _ = fs::write(&icon_path, EMBEDDED_ICON_PNG);
    }
    if icon_path.exists() {
        Some(icon_path)
    } else {
        None
    }
}

/// Registers HKCU AppUserModelId so Windows 10/11 displays "Nexus Switcher"
/// with the app icon in Action Center for both NSIS-installed and portable builds.
pub fn register_app_aumid() {
    let hkcu = RegKey::predef(HKEY_CURRENT_USER);
    let subkey = format!("Software\\Classes\\AppUserModelId\\{}", APP_AUMID);
    if let Ok((key, _)) = hkcu.create_subkey(&subkey) {
        let _ = key.set_value("DisplayName", &"Nexus Switcher");
        let _ = key.set_value("ShowInSettings", &1u32);
        if let Some(icon_path) = ensure_toast_icon_path() {
            let icon_str = icon_path.to_string_lossy().into_owned();
            let _ = key.set_value("IconUri", &icon_str);
        }
    }
}

pub(crate) fn xml_escape(input: &str) -> String {
    let mut out = String::with_capacity(input.len());
    for ch in input.chars() {
        match ch {
            '&' => out.push_str("&amp;"),
            '<' => out.push_str("&lt;"),
            '>' => out.push_str("&gt;"),
            '"' => out.push_str("&quot;"),
            '\'' => out.push_str("&apos;"),
            _ => out.push(ch),
        }
    }
    out
}

pub(crate) fn build_toast_xml(title: &str, body: &str, icon_path: Option<&str>) -> String {
    let escaped_title = xml_escape(title);
    let escaped_body = xml_escape(body);
    let image_tag = match icon_path {
        Some(p) if !p.is_empty() => {
            let file_uri = format!("file:///{}", p.replace('\\', "/"));
            format!(
                "<image placement=\"appLogoOverride\" hint-crop=\"circle\" src=\"{}\"/>",
                xml_escape(&file_uri)
            )
        }
        _ => String::new(),
    };
    format!(
        "<toast><visual><binding template=\"ToastGeneric\">{}<text>{}</text><text>{}</text></binding></visual></toast>",
        image_tag, escaped_title, escaped_body
    )
}

pub fn show_windows_toast(title: &str, body: &str) -> Result<(), String> {
    register_app_aumid();
    let icon_path = ensure_toast_icon_path().map(|p| p.to_string_lossy().into_owned());
    let xml = build_toast_xml(title, body, icon_path.as_deref());

    unsafe {
        // Safe to call even if thread already initialized COM (RPC_E_CHANGED_MODE is fine)
        let _ = CoInitializeEx(None, COINIT_MULTITHREADED);
    }

    let doc = XmlDocument::new().map_err(|e| format!("XmlDocument::new failed: {}", e))?;
    doc.LoadXml(&HSTRING::from(&xml))
        .map_err(|e| format!("XmlDocument::LoadXml failed: {}", e))?;

    let toast = ToastNotification::CreateToastNotification(&doc)
        .map_err(|e| format!("CreateToastNotification failed: {}", e))?;

    let notifier = ToastNotificationManager::CreateToastNotifierWithId(&HSTRING::from(APP_AUMID))
        .map_err(|e| format!("CreateToastNotifierWithId failed: {}", e))?;

    notifier
        .Show(&toast)
        .map_err(|e| format!("ToastNotifier::Show failed: {}", e))?;

    Ok(())
}

pub fn is_tray_notifications_enabled() -> bool {
    TRAY_NOTIFICATIONS_ENABLED.load(Ordering::SeqCst)
}

pub fn notify_tray_switch(lang: &str, platform_label: &str, account: &str, success: bool) {
    if !is_tray_notifications_enabled() {
        return;
    }
    let (title, body) = if lang == "en" {
        if success {
            (
                "Nexus Switcher".to_string(),
                format!("Switched {} to: {}", platform_label, account),
            )
        } else {
            (
                "Nexus Switcher".to_string(),
                format!("Failed to switch {} to: {}", platform_label, account),
            )
        }
    } else if success {
        (
            "Nexus Switcher".to_string(),
            format!("تم التبديل في {} إلى: {}", platform_label, account),
        )
    } else {
        (
            "Nexus Switcher".to_string(),
            format!("تعذّر التبديل في {} إلى: {}", platform_label, account),
        )
    };

    let _ = show_windows_toast(&title, &body);
}

pub fn notify_launchers_killed(lang: &str, closed: &[String], freed_mb: u64) {
    if !is_tray_notifications_enabled() {
        return;
    }
    let body = if closed.is_empty() {
        if lang == "en" {
            "No running game launchers found.".to_string()
        } else {
            "لا توجد لانشرات ألعاب مفتوحة حالياً.".to_string()
        }
    } else {
        let names = closed.join(", ");
        if lang == "en" {
            if freed_mb > 0 {
                format!("Closed {} ({}) — freed {} MB RAM", closed.len(), names, freed_mb)
            } else {
                format!("Closed {} launcher(s): {}", closed.len(), names)
            }
        } else if freed_mb > 0 {
            format!("تم إغلاق {} ({}) — تحرير {} MB رام", closed.len(), names, freed_mb)
        } else {
            format!("تم إغلاق {} لانشر: {}", closed.len(), names)
        }
    };
    let _ = show_windows_toast("Nexus Switcher", &body);
}

#[tauri::command]
pub fn set_tray_notifications_enabled(enabled: bool) -> bool {
    TRAY_NOTIFICATIONS_ENABLED.store(enabled, Ordering::SeqCst);
    enabled
}

#[tauri::command]
pub fn get_tray_notifications_enabled() -> bool {
    is_tray_notifications_enabled()
}

#[tauri::command]
pub async fn send_windows_notification(title: String, body: String) -> Value {
    tauri::async_runtime::spawn_blocking(move || match show_windows_toast(&title, &body) {
        Ok(()) => json!({ "success": true }),
        Err(e) => json!({ "success": false, "error": e }),
    })
    .await
    .unwrap_or_else(|e| json!({ "success": false, "error": e.to_string() }))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn escapes_xml_special_characters_for_toast() {
        assert_eq!(
            xml_escape("A & B <tag> \"quote\" 'single'"),
            "A &amp; B &lt;tag&gt; &quot;quote&quot; &apos;single&apos;"
        );
        let xml = build_toast_xml("Nexus <2.2>", "Switched & Ready", Some("C:\\App\\icon.png"));
        assert!(xml.contains("<text>Nexus &lt;2.2&gt;</text>"));
        assert!(xml.contains("<text>Switched &amp; Ready</text>"));
        assert!(xml.contains("file:///C:/App/icon.png"));
    }
}
