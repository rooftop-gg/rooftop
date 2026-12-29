//! Notification overrides stay on this device. Persist bounded 48 kHz mono PCM only.
use super::{Arc, HashMap, SAMPLE_RATE, SoundPlayer, decode_audio_bytes_any};
use rooftop_core::store::{data_root, write_atomic_private};
use std::{fs, io::{self, Read}, path::{Path, PathBuf}};

const GROUPS: [&str; 7] = ["message", "mention", "chat", "join", "mute", "online", "wizz"];
const LIMIT: usize = 512 * 1024;
const MAX_SAMPLES: usize = 5 * SAMPLE_RATE as usize;

pub(super) fn group(key: &str) -> Option<&str> {
    match key {
        "leave" | "enter" | "out" | "hangup" | "moved" => Some("join"),
        "unmute" | "deafen" | "undeafen" | "pttOn" | "pttOff" | "tick"
        | "shareOn" | "shareOff" | "shareSwitch" => Some("mute"),
        _ => GROUPS.contains(&key).then_some(key),
    }
}

fn location(key: &str) -> io::Result<PathBuf> {
    if !GROUPS.contains(&key) { return Err(io::ErrorKind::InvalidInput.into()); }
    Ok(data_root().ok_or(io::ErrorKind::NotFound)?
        .join("rooftop-native").join("notifications").join(format!("{key}.pcm")))
}

fn read(path: &Path) -> io::Result<Vec<u8>> {
    let mut bytes = Vec::new();
    let file = fs::File::open(path)?;
    if !file.metadata()?.is_file() { return Err(io::ErrorKind::InvalidInput.into()); }
    file.take(LIMIT as u64 + 1).read_to_end(&mut bytes)?;
    if bytes.is_empty() || bytes.len() > LIMIT { return Err(io::ErrorKind::InvalidData.into()); }
    Ok(bytes)
}

pub(super) fn load() -> HashMap<String, Arc<Vec<i16>>> {
    GROUPS.into_iter().filter_map(|key| {
        let bytes = read(&location(key).ok()?).ok()?;
        if bytes.len() > MAX_SAMPLES * 2 || bytes.len() % 2 != 0 { return None; }
        let pcm = bytes.chunks_exact(2).map(|p| i16::from_le_bytes([p[0], p[1]])).collect();
        Some((key.to_owned(), Arc::new(pcm)))
    }).collect()
}

impl SoundPlayer {
    pub fn has_custom_sound(&self, key: &str) -> bool {
        self.custom.lock().contains_key(key)
    }

    pub fn set_custom_sound(&self, key: &str, path: Option<&Path>) -> io::Result<()> {
        let target = location(key)?;
        if let Some(path) = path {
            let bytes = read(path)?;
            let ext = path.extension().and_then(|e| e.to_str()).unwrap_or_default();
            let pcm = decode_audio_bytes_any(&bytes, ext)
                .filter(|pcm| !pcm.is_empty() && pcm.len() <= MAX_SAMPLES)
                .ok_or(io::ErrorKind::InvalidData)?;
            let encoded: Vec<_> = pcm.iter().flat_map(|v| v.to_le_bytes()).collect();
            write_atomic_private(&target, &encoded)?;
            self.custom.lock().insert(key.to_owned(), Arc::new(pcm));
        } else {
            match fs::remove_file(target) {
                Err(e) if e.kind() != io::ErrorKind::NotFound => return Err(e),
                _ => {}
            }
            self.custom.lock().remove(key);
        }
        Ok(())
    }
}

#[test]
fn overrides_exclude_system_and_soundbox() {
    assert_eq!(group("pttOff"), Some("mute"));
    assert_eq!(group("leave"), Some("join"));
    assert_eq!(group("ring"), None);
    assert_eq!(group("box/horn"), None);
    assert!(location("../other").is_err());
}
