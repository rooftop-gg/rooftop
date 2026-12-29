//! Clips kept on disk, within a size.
use super::*;

/// Maximum total local storage kept for recorded audio and video (512 MB).
pub const MAX_CLIPS_STORAGE_BYTES: u64 = 512 * 1024 * 1024;

#[derive(Debug, Clone, Serialize, Deserialize, Default, PartialEq, Eq)]
#[serde(default)]
pub struct ClipChatResource {
    pub at_ms: u64,
    pub author: String,
    pub text: String,
    pub url: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(default)]
pub struct SavedClip {
    pub id: String,
    pub title: String,
    pub path: String,
    pub duration_secs: u64,
    pub size_bytes: u64,
    pub created_at: u64,
    pub is_clip: bool,
    /// True when this saved clip is a video clip (`.mp4` or `.webm`) rather than an audio-only `.ogg`.
    pub has_video: bool,
    pub is_dm: bool,
    pub server_url: Option<String>,
    pub channel_id: Option<String>,
    pub channel_name: Option<String>,
    pub started_at_ms: u64,
    pub ended_at_ms: u64,
    /// The summary and transcript an older version made, in a file beside the sound.
    pub text_path: Option<String>,
    // Written by the Studio of older versions, only read: `keep_saved_texts` moves them to `text_path`.
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub bookmarks: Vec<u64>,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub participants: Vec<String>,
    #[serde(skip_serializing_if = "String::is_empty")]
    pub quick_notes: String,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub chat_links: Vec<ClipChatResource>,
    #[serde(skip_serializing_if = "String::is_empty")]
    pub transcript: String,
    #[serde(skip_serializing_if = "String::is_empty")]
    pub recap: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub segments_path: Option<String>,
}

impl SavedClip {
    /// True while the settings still hold words of the old Studio about this recording.
    pub fn has_old_text(&self) -> bool {
        [&self.recap, &self.transcript, &self.quick_notes].iter().any(|text| !text.trim().is_empty())
            || !self.bookmarks.is_empty()
            || !self.chat_links.is_empty()
    }

    /// Once they are in a file.
    pub fn forget_old_text(&mut self) {
        self.bookmarks.clear();
        self.participants.clear();
        self.quick_notes.clear();
        self.chat_links.clear();
        self.transcript.clear();
        self.recap.clear();
    }

    pub fn is_video(&self) -> bool {
        self.has_video || self.path.ends_with(".mp4") || self.path.ends_with(".webm")
    }
}

/// Bound local storage for compressed `.ogg` recordings and `.mp4`/`.webm` video clips to `max_bytes`.
/// - Never auto-deletes legacy `.wav` recordings (protects pre-upgrade meetings from surprise eviction).
/// - Prunes the oldest managed clips (keeping at least the newest one) and returns
///   how many clips were pruned so the UI can notify the user transparently.
pub fn enforce_clips_storage_cap(clips: &mut Vec<SavedClip>, max_bytes: u64) -> usize {
    let is_managed = |path: &str| {
        let lower = path.to_ascii_lowercase();
        lower.ends_with(".ogg") || lower.ends_with(".mp4") || lower.ends_with(".webm")
    };
    let managed_bytes = |items: &[SavedClip]| -> u64 {
        items
            .iter()
            .map(|c| if is_managed(&c.path) { c.size_bytes } else { 0 })
            .sum()
    };

    // Prune oldest managed clips (`.ogg`/`.mp4`/`.webm`) while leaving legacy `.wav` untouched.
    let mut removed = 0usize;
    while managed_bytes(clips) > max_bytes {
        let managed_positions: Vec<usize> = clips
            .iter()
            .enumerate()
            .filter(|(_, c)| is_managed(&c.path))
            .map(|(i, _)| i)
            .collect();
        if managed_positions.len() <= 1 {
            break;
        }
        let oldest_idx = managed_positions[0];
        let oldest = clips.remove(oldest_idx);
        let _ = std::fs::remove_file(&oldest.path);
        if let Some(seg) = oldest.segments_path {
            let _ = std::fs::remove_file(&seg);
        }
        removed += 1;
    }
    removed
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn enforces_storage_cap_across_mp4_and_webm_video_clips() {
        let dir = std::env::temp_dir().join(format!("rooftop-clip-cap-{}", std::process::id()));
        let _ = std::fs::create_dir_all(&dir);
        let p1 = dir.join("clip-1.mp4");
        let p2 = dir.join("clip-2.mp4");
        let p3 = dir.join("legacy.wav");
        std::fs::write(&p1, [0u8; 8]).unwrap();
        std::fs::write(&p2, [0u8; 8]).unwrap();
        std::fs::write(&p3, [0u8; 8]).unwrap();

        let mut clips = vec![
            SavedClip { id: "1".into(), path: p1.to_string_lossy().into(), size_bytes: 20_000_000, has_video: true, ..Default::default() },
            SavedClip { id: "3".into(), path: p3.to_string_lossy().into(), size_bytes: 50_000_000, ..Default::default() },
            SavedClip { id: "2".into(), path: p2.to_string_lossy().into(), size_bytes: 20_000_000, has_video: true, ..Default::default() },
        ];
        let removed = enforce_clips_storage_cap(&mut clips, 25_000_000);
        assert_eq!(removed, 1);
        assert!(!p1.exists(), "oldest mp4 must be removed");
        assert!(p2.exists(), "newest mp4 must stay");
        assert!(p3.exists(), "legacy wav must never be auto-deleted");
        let _ = std::fs::remove_dir_all(&dir);
    }
}
