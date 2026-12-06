use serde_json::{Map, Value};
use std::fs;
use std::path::Path;

/// Reads a text file supporting UTF-16LE (BOM or heuristic), UTF-8 BOM, and UTF-8.
pub fn read_text_file(path: &Path) -> Result<String, String> {
    let bytes = fs::read(path).map_err(|e| e.to_string())?;
    Ok(decode_text_bytes(&bytes))
}

pub fn decode_text_bytes(bytes: &[u8]) -> String {
    if bytes.len() >= 2 && bytes[0] == 0xFF && bytes[1] == 0xFE {
        let u16s: Vec<u16> = bytes[2..]
            .chunks_exact(2)
            .map(|c| u16::from_le_bytes([c[0], c[1]]))
            .collect();
        return String::from_utf16_lossy(&u16s);
    }
    if bytes.len() >= 3 && bytes[0] == 0xEF && bytes[1] == 0xBB && bytes[2] == 0xBF {
        return String::from_utf8_lossy(&bytes[3..]).into_owned();
    }
    if bytes.len() > 8 && bytes[1] == 0 && bytes[3] == 0 && bytes[5] == 0 {
        let u16s: Vec<u16> = bytes
            .chunks_exact(2)
            .map(|c| u16::from_le_bytes([c[0], c[1]]))
            .collect();
        return String::from_utf16_lossy(&u16s);
    }
    let s = String::from_utf8_lossy(bytes).into_owned();
    s.trim_start_matches('\u{FEFF}').to_string()
}

/// Parses Valve KeyValues (VDF / ACF) format into a JSON object tree.
/// Keeps all leaf values as strings so numeric-looking names are preserved verbatim.
pub fn parse_vdf(input: &str) -> Value {
    let chars: Vec<char> = input.chars().collect();
    let mut pos = 0usize;
    let map = parse_block(&chars, &mut pos, false);
    Value::Object(map)
}

fn skip_ws_and_comments(chars: &[char], pos: &mut usize) {
    let len = chars.len();
    while *pos < len {
        let c = chars[*pos];
        if c.is_whitespace() {
            *pos += 1;
            continue;
        }
        if c == '/' && *pos + 1 < len && chars[*pos + 1] == '/' {
            *pos += 2;
            while *pos < len && chars[*pos] != '\n' {
                *pos += 1;
            }
            continue;
        }
        break;
    }
}

fn parse_token(chars: &[char], pos: &mut usize) -> Option<String> {
    skip_ws_and_comments(chars, pos);
    if *pos >= chars.len() {
        return None;
    }
    let c = chars[*pos];
    if c == '{' || c == '}' {
        return None;
    }
    if c == '"' {
        *pos += 1;
        let mut out = String::new();
        while *pos < chars.len() {
            let ch = chars[*pos];
            if ch == '\\' && *pos + 1 < chars.len() {
                let next = chars[*pos + 1];
                match next {
                    '"' => out.push('"'),
                    '\\' => out.push('\\'),
                    'n' => out.push('\n'),
                    'r' => out.push('\r'),
                    't' => out.push('\t'),
                    other => {
                        out.push('\\');
                        out.push(other);
                    }
                }
                *pos += 2;
                continue;
            }
            if ch == '"' {
                *pos += 1;
                break;
            }
            out.push(ch);
            *pos += 1;
        }
        return Some(out);
    }

    let mut out = String::new();
    while *pos < chars.len() {
        let ch = chars[*pos];
        if ch.is_whitespace() || ch == '{' || ch == '}' || ch == '"' {
            break;
        }
        if ch == '/' && *pos + 1 < chars.len() && chars[*pos + 1] == '/' {
            break;
        }
        out.push(ch);
        *pos += 1;
    }
    if out.is_empty() {
        None
    } else {
        Some(out)
    }
}

fn parse_block(chars: &[char], pos: &mut usize, expect_close: bool) -> Map<String, Value> {
    let mut map = Map::new();
    while *pos < chars.len() {
        skip_ws_and_comments(chars, pos);
        if *pos >= chars.len() {
            break;
        }
        if chars[*pos] == '}' {
            if expect_close {
                *pos += 1;
            }
            break;
        }
        let Some(key) = parse_token(chars, pos) else {
            // Skip stray character to guarantee forward progress
            *pos += 1;
            continue;
        };
        skip_ws_and_comments(chars, pos);
        if *pos < chars.len() && chars[*pos] == '{' {
            *pos += 1;
            let child = parse_block(chars, pos, true);
            map.insert(key, Value::Object(child));
        } else if let Some(val) = parse_token(chars, pos) {
            // Optional conditional token like [$WIN32]
            skip_ws_and_comments(chars, pos);
            if *pos < chars.len() && chars[*pos] == '[' {
                while *pos < chars.len() && chars[*pos] != ']' {
                    *pos += 1;
                }
                if *pos < chars.len() {
                    *pos += 1;
                }
            }
            map.insert(key, Value::String(val));
        } else {
            break;
        }
    }
    map
}

/// Case-insensitive object lookup.
pub fn get_ci<'a>(val: &'a Value, key: &str) -> Option<&'a Value> {
    let obj = val.as_object()?;
    if let Some(v) = obj.get(key) {
        return Some(v);
    }
    let lower = key.to_ascii_lowercase();
    obj.iter()
        .find(|(k, _)| k.to_ascii_lowercase() == lower)
        .map(|(_, v)| v)
}

pub fn get_str_ci(val: &Value, key: &str) -> Option<String> {
    let v = get_ci(val, key)?;
    match v {
        Value::String(s) => Some(s.clone()),
        Value::Number(n) => Some(n.to_string()),
        Value::Bool(b) => Some(b.to_string()),
        _ => None,
    }
}

/// Line-based safe removal of a user block from loginusers.vdf preserving original line endings.
pub fn remove_vdf_user_block(content: &str, steam_id: &str) -> Option<String> {
    let id: String = steam_id.chars().filter(|c| c.is_ascii_digit()).collect();
    if id.is_empty() {
        return None;
    }
    let nl = if content.contains("\r\n") { "\r\n" } else { "\n" };
    let target = format!("\"{}\"", id);
    let mut out: Vec<&str> = Vec::new();
    let mut skipping = false;
    let mut depth: i32 = 0;
    let mut removed = false;

    for line in content.lines() {
        if !skipping && line.trim() == target {
            skipping = true;
            depth = 0;
            removed = true;
            continue;
        }
        if skipping {
            for ch in line.chars() {
                if ch == '{' {
                    depth += 1;
                } else if ch == '}' {
                    depth -= 1;
                }
            }
            if depth <= 0 && line.contains('}') {
                skipping = false;
            }
            continue;
        }
        out.push(line);
    }

    if removed {
        let mut joined = out.join(nl);
        if content.ends_with('\n') {
            joined.push_str(nl);
        }
        Some(joined)
    } else {
        None
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_loginusers_and_removes_block() {
        let sample = "\"users\"\n{\n\t\"76561198000000001\"\n\t{\n\t\t\"AccountName\"\t\t\"123456\"\n\t\t\"PersonaName\"\t\t\"Alpha\"\n\t\t\"MostRecent\"\t\t\"1\"\n\t}\n\t\"76561198000000002\"\n\t{\n\t\t\"AccountName\"\t\t\"beta\"\n\t\t\"PersonaName\"\t\t\"Beta\"\n\t\t\"MostRecent\"\t\t\"0\"\n\t}\n}\n";
        let parsed = parse_vdf(sample);
        let users = get_ci(&parsed, "users").unwrap().as_object().unwrap();
        assert_eq!(users.len(), 2);
        assert_eq!(
            get_str_ci(&users["76561198000000001"], "AccountName").unwrap(),
            "123456"
        );

        let next = remove_vdf_user_block(sample, "76561198000000001").unwrap();
        let parsed2 = parse_vdf(&next);
        let users2 = get_ci(&parsed2, "users").unwrap().as_object().unwrap();
        assert_eq!(users2.len(), 1);
        assert!(users2.contains_key("76561198000000002"));
    }
}
