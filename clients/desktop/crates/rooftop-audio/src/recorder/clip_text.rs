//! What the Studio wrote about a recording, before it left: put once in a text file beside the sound.
use super::*;

pub(super) fn format_clock_ms(ms: u64) -> String {
    let total_sec = ms / 1000;
    let hours = total_sec / 3600;
    let mins = (total_sec % 3600) / 60;
    let secs = total_sec % 60;
    if hours > 0 {
        format!("{hours}:{mins:02}:{secs:02}")
    } else {
        format!("{mins:02}:{secs:02}")
    }
}

/// The summary, notes, links, marked moments and transcript of a recording, in one text.
pub(super) fn format_clip_markdown(clip: &SavedClip, lang: Lang) -> String {
    let fr = lang == Lang::Fr;
    let mut out = String::new();
    out.push_str(&format!("# {}\n", clip.title));
    if let Some(ref ch) = clip.channel_name {
        out.push_str(&format!(
            "{} : #{} · {}\n",
            if fr { "Salon" } else { "Room" },
            ch,
            format_clock_ms(clip.duration_secs * 1000)
        ));
    } else {
        out.push_str(&format!(
            "{} : {}\n",
            if fr { "Durée" } else { "Duration" },
            format_clock_ms(clip.duration_secs * 1000)
        ));
    }
    if !clip.participants.is_empty() {
        out.push_str(&format!("Participants : {}\n", clip.participants.join(", ")));
    }
    if !clip.recap.trim().is_empty() {
        out.push('\n');
        out.push_str(clip.recap.trim());
        out.push('\n');
    }
    if !clip.quick_notes.trim().is_empty() {
        out.push_str(if fr { "\n## Notes rapides\n" } else { "\n## Quick notes\n" });
        out.push_str(clip.quick_notes.trim());
        out.push('\n');
    }
    if !clip.chat_links.is_empty() && !clip.recap.contains(&clip.chat_links[0].url) {
        out.push_str(if fr { "\n## Ressources partagées\n" } else { "\n## Shared resources\n" });
        for r in &clip.chat_links {
            out.push_str(&format!("- {} ({})\n", r.url, r.author));
        }
    }
    if !clip.bookmarks.is_empty() {
        out.push_str(if fr { "\n## Repères\n" } else { "\n## Bookmarks\n" });
        for &sec in &clip.bookmarks {
            out.push_str(&format!("- [{}]\n", format_clock_ms(sec * 1000)));
        }
    }
    if !clip.transcript.trim().is_empty() {
        out.push_str(if fr { "\n## Transcript\n" } else { "\n## Transcript\n" });
        out.push_str(clip.transcript.trim());
        out.push('\n');
    }
    out.replace(['—', '–'], "-")
}

/// Moves the texts of the old recordings out of the settings, into a file each. A text leaves the settings only once its
/// file is written: what fails is tried again at the next launch. Says whether anything changed.
pub fn keep_saved_texts(clips: &mut [SavedClip], lang: Lang) -> bool {
    let mut changed = false;
    for clip in clips {
        if clip.has_old_text() {
            match write_text_beside(clip, &format_clip_markdown(clip, lang)) {
                Ok(path) => {
                    clip.text_path = Some(path.to_string_lossy().to_string());
                    clip.forget_old_text();
                    changed = true;
                }
                Err(e) => {
                    rooftop_core::diag::log(format!("saved text of a recording not written: {e}"));
                    continue;
                }
            }
        }
        // The voices cut one by one only fed the transcript; the whole call stays in its own file.
        if let Some(voices) = clip.segments_path.take() {
            let _ = std::fs::remove_file(voices);
            changed = true;
        }
    }
    changed
}

/// Writes `text` beside the sound, under its name. A file already there with other words is left alone.
fn write_text_beside(clip: &SavedClip, text: &str) -> std::io::Result<PathBuf> {
    let sound = Path::new(&clip.path);
    let dir = sound.parent().filter(|dir| dir.is_dir()).map_or_else(clips_dir, Path::to_path_buf);
    let stem = sound.file_stem().and_then(|s| s.to_str()).filter(|s| !s.is_empty()).unwrap_or(&clip.id);
    for n in 0..100 {
        let path = dir.join(if n == 0 { format!("{stem}.md") } else { format!("{stem}-{n}.md") });
        match File::create_new(&path) {
            Ok(mut file) => {
                return match file.write_all(text.as_bytes()).and_then(|()| file.sync_all()) {
                    Ok(()) => Ok(path),
                    Err(e) => {
                        let _ = std::fs::remove_file(&path);
                        Err(e)
                    }
                };
            }
            Err(e) if e.kind() == std::io::ErrorKind::AlreadyExists => {
                if std::fs::read(&path).is_ok_and(|there| there == text.as_bytes()) {
                    return Ok(path);
                }
            }
            Err(e) => return Err(e),
        }
    }
    Err(std::io::Error::other("no free name"))
}
