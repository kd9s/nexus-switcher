use aes_gcm::aead::{Aead, KeyInit};
use aes_gcm::{Aes256Gcm, Nonce};
use base64::engine::general_purpose::STANDARD as BASE64;
use base64::Engine;
use rand::RngCore;
use std::fs;
use std::path::Path;
use std::ptr;
use windows_sys::Win32::Security::Cryptography::{
    CryptProtectData, CryptUnprotectData, CRYPTPROTECT_UI_FORBIDDEN, CRYPT_INTEGER_BLOB,
};
use windows_sys::Win32::Foundation::LocalFree;

pub fn encryption_available() -> bool {
    cfg!(windows)
}

pub fn dpapi_encrypt(plaintext: &[u8]) -> Result<Vec<u8>, String> {
    let mut in_blob = CRYPT_INTEGER_BLOB {
        cbData: plaintext.len() as u32,
        pbData: plaintext.as_ptr() as *mut u8,
    };
    let mut out_blob = CRYPT_INTEGER_BLOB {
        cbData: 0,
        pbData: ptr::null_mut(),
    };
    let ok = unsafe {
        CryptProtectData(
            &mut in_blob,
            ptr::null(),
            ptr::null(),
            ptr::null_mut(),
            ptr::null(),
            CRYPTPROTECT_UI_FORBIDDEN,
            &mut out_blob,
        )
    };
    if ok == 0 {
        return Err("DPAPI CryptProtectData failed".to_string());
    }
    let result = unsafe { std::slice::from_raw_parts(out_blob.pbData, out_blob.cbData as usize) }.to_vec();
    unsafe {
        LocalFree(out_blob.pbData as _);
    }
    Ok(result)
}

pub fn dpapi_decrypt(ciphertext: &[u8]) -> Result<Vec<u8>, String> {
    let mut in_blob = CRYPT_INTEGER_BLOB {
        cbData: ciphertext.len() as u32,
        pbData: ciphertext.as_ptr() as *mut u8,
    };
    let mut out_blob = CRYPT_INTEGER_BLOB {
        cbData: 0,
        pbData: ptr::null_mut(),
    };
    let ok = unsafe {
        CryptUnprotectData(
            &mut in_blob,
            ptr::null_mut(),
            ptr::null(),
            ptr::null_mut(),
            ptr::null(),
            CRYPTPROTECT_UI_FORBIDDEN,
            &mut out_blob,
        )
    };
    if ok == 0 {
        return Err("DPAPI CryptUnprotectData failed".to_string());
    }
    let result = unsafe { std::slice::from_raw_parts(out_blob.pbData, out_blob.cbData as usize) }.to_vec();
    unsafe {
        LocalFree(out_blob.pbData as _);
    }
    Ok(result)
}

/// Reads Chromium/Electron's os_crypt AES-256 master key from `%APPDATA%/nexus-switcher/Local State`
/// so files encrypted by Electron's `safeStorage` remain 100% readable & interoperable.
fn load_electron_os_crypt_key(user_data_dir: &Path) -> Option<[u8; 32]> {
    let local_state = user_data_dir.join("Local State");
    let raw = fs::read_to_string(local_state).ok()?;
    let json: serde_json::Value = serde_json::from_str(&raw).ok()?;
    let enc_b64 = json
        .get("os_crypt")?
        .get("encrypted_key")?
        .as_str()?;
    let decoded = BASE64.decode(enc_b64).ok()?;
    if decoded.len() <= 5 || !decoded.starts_with(b"DPAPI") {
        return None;
    }
    let key_bytes = dpapi_decrypt(&decoded[5..]).ok()?;
    if key_bytes.len() != 32 {
        return None;
    }
    let mut key = [0u8; 32];
    key.copy_from_slice(&key_bytes);
    Some(key)
}

/// Encrypts UTF-8 plaintext to base64. Uses Electron-compatible `v10` AES-256-GCM if
/// `Local State` exists, otherwise native Windows DPAPI (also readable by Electron).
pub fn encrypt_string(plaintext: &str, user_data_dir: &Path) -> Result<String, String> {
    if let Some(key) = load_electron_os_crypt_key(user_data_dir) {
        let cipher = Aes256Gcm::new_from_slice(&key).map_err(|e| e.to_string())?;
        let mut nonce_bytes = [0u8; 12];
        rand::thread_rng().fill_bytes(&mut nonce_bytes);
        let nonce = Nonce::from_slice(&nonce_bytes);
        let ct = cipher
            .encrypt(nonce, plaintext.as_bytes())
            .map_err(|e| e.to_string())?;
        let mut out = Vec::with_capacity(3 + 12 + ct.len());
        out.extend_from_slice(b"v10");
        out.extend_from_slice(&nonce_bytes);
        out.extend_from_slice(&ct);
        return Ok(BASE64.encode(&out));
    }

    let encrypted = dpapi_encrypt(plaintext.as_bytes())?;
    Ok(BASE64.encode(&encrypted))
}

/// Decrypts base64 data encrypted by either Electron `safeStorage` (`v10` AES-GCM) or raw Windows DPAPI.
pub fn decrypt_string(base64_data: &str, user_data_dir: &Path) -> Result<String, String> {
    let raw = BASE64
        .decode(base64_data.trim())
        .map_err(|e| format!("base64 decode error: {}", e))?;

    if raw.len() > 15 && &raw[..3] == b"v10" {
        if let Some(key) = load_electron_os_crypt_key(user_data_dir) {
            let cipher = Aes256Gcm::new_from_slice(&key).map_err(|e| e.to_string())?;
            let nonce = Nonce::from_slice(&raw[3..15]);
            let plain = cipher
                .decrypt(nonce, &raw[15..])
                .map_err(|e| format!("AES-GCM decrypt error: {}", e))?;
            return String::from_utf8(plain).map_err(|e| e.to_string());
        }
    }

    let plain = dpapi_decrypt(&raw)?;
    String::from_utf8(plain).map_err(|e| e.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::path::PathBuf;

    #[test]
    fn dpapi_roundtrip_preserves_unicode() {
        let sample = r#"{"note":"حساب ستيم الأساسي — Nexus Switcher 2.0"}"#;
        let enc = dpapi_encrypt(sample.as_bytes()).expect("dpapi encrypt");
        assert_ne!(enc, sample.as_bytes());
        let dec = dpapi_decrypt(&enc).expect("dpapi decrypt");
        assert_eq!(String::from_utf8(dec).unwrap(), sample);
    }

    #[test]
    fn string_encrypt_decrypt_roundtrip_without_local_state() {
        let dummy_dir = PathBuf::from("nonexistent_nexus_test_dir_12345");
        let sample = "hello-عربي-123";
        let b64 = encrypt_string(sample, &dummy_dir).expect("encrypt_string");
        let plain = decrypt_string(&b64, &dummy_dir).expect("decrypt_string");
        assert_eq!(plain, sample);
    }
}
