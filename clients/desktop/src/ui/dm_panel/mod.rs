//! Helpers and collapsible right info panel for 1-on-1 DMs, plus long-message folding.

use gpui::{
    AnyElement, Context, FontWeight, IntoElement, MouseButton, ObjectFit, SharedString, div, img,
    prelude::*, px, rgb, rgba,
};

use crate::{
    assets::icon,
    i18n::Words,
    theme::ThemeTokens,
    ui::{
        RooftopApp,
        a11y::TipButton,
        chrome::{AvatarStatus, render_avatar},
        motion,
        room::{format_bytes, line_gif},
    },
};

mod encryption;
mod info_panel;
mod shared_items;
pub(crate) use self::info_panel::*;
use self::{encryption::*, shared_items::*};

/// Maximum width of the centered reading column in 1-on-1 DMs.
pub(crate) const DM_READING_COLUMN_MAX_W: f32 = 820.0;
/// Viewport width at or above which the 1-on-1 DM right info panel opens automatically when unset.
pub(crate) const DM_INFO_PANEL_AUTO_MIN_VP: f32 = 1600.0;
/// Maximum number of expanded long-message entries retained in memory per session.
pub(crate) const EXPANDED_LONG_MSGS_CAP: usize = 256;
/// Line-wrap estimate width (characters) for folding long chat messages.
const LONG_MSG_WRAP_COLS: usize = 72;
/// Minimum estimated lines before showing a "Show more" fold.
const LONG_MSG_FOLD_LINES: usize = 14;
/// Minimum character count before showing a "Show more" fold.
const LONG_MSG_FOLD_CHARS: usize = 850;
/// Target visual lines kept in the collapsed preview.
const LONG_MSG_PREVIEW_LINES: usize = 10;

/// Effective open state of the collapsible 1-on-1 DM right info panel.
pub(crate) fn dm_info_panel_effective_open(pref: Option<bool>, vp_w: f32) -> bool {
    pref.unwrap_or(vp_w >= DM_INFO_PANEL_AUTO_MIN_VP)
}

/// Responsive max width of a 1-on-1 DM bubble inside the centered reading track.
pub(crate) fn compute_dm_bubble_max_width(avail_chat_w: f32) -> f32 {
    let track_w = avail_chat_w.min(DM_READING_COLUMN_MAX_W) - 24.0;
    ((track_w - 42.0) * 0.78).clamp(180.0, 560.0)
}

/// Blend two 24-bit RGB colors (`base` toward `tint` by `alpha` in `0.0..=1.0`).
fn blend_hex(base: u32, tint: u32, alpha: f32) -> u32 {
    let a = alpha.clamp(0.0, 1.0);
    let mix = |shift: u32| -> u32 {
        let b = ((base >> shift) & 0xFF) as f32;
        let t = ((tint >> shift) & 0xFF) as f32;
        (b * (1.0 - a) + t * a).round().clamp(0.0, 255.0) as u32
    };
    (mix(16) << 16) | (mix(8) << 8) | mix(0)
}

/// Accessible self-bubble fill and hairline border harmonized with the active theme palette.
pub(crate) fn dm_mine_bubble_colors(t: ThemeTokens) -> (u32, u32) {
    if t.is_light {
        (blend_hex(t.s2, t.accent, 0.13), blend_hex(t.s3, t.accent, 0.28))
    } else {
        (blend_hex(t.s2, t.accent, 0.22), blend_hex(t.s3, t.accent, 0.38))
    }
}

/// Toggle an entry in the bounded expanded long-message set, scoped by `(is_dm, msg_id)`.
pub(crate) fn toggle_expanded_long_msg(
    set: &mut std::collections::HashSet<(bool, u64)>,
    is_dm: bool,
    mid: u64,
    expanded_now: bool,
) {
    if expanded_now {
        set.remove(&(is_dm, mid));
    } else {
        if set.len() >= EXPANDED_LONG_MSGS_CAP {
            set.clear();
        }
        set.insert((is_dm, mid));
    }
}

/// Estimate visual line count of `text` wrapped at `cols` characters per line.
pub(crate) fn estimate_wrapped_lines(text: &str, cols: usize) -> usize {
    let cols = cols.max(1);
    let mut total = 0usize;
    for raw_line in text.split('\n') {
        let count = raw_line.chars().count();
        if count == 0 {
            total += 1;
        } else {
            total += count.div_ceil(cols);
        }
    }
    total
}

/// If `text` exceeds the long-message threshold, return `(clean_preview, total_estimated_lines)`.
pub(crate) fn collapse_long_message(text: &str) -> Option<(String, usize)> {
    let trimmed = text.trim();
    if trimmed.is_empty() {
        return None;
    }
    let total_lines = estimate_wrapped_lines(trimmed, LONG_MSG_WRAP_COLS);
    let total_chars = trimmed.chars().count();
    if total_lines <= LONG_MSG_FOLD_LINES && total_chars <= LONG_MSG_FOLD_CHARS {
        return None;
    }

    let mut preview = String::new();
    let mut used_lines = 0usize;
    for (idx, raw_line) in trimmed.split('\n').enumerate() {
        let line_chars = raw_line.chars().count();
        let line_visual = if line_chars == 0 {
            1
        } else {
            line_chars.div_ceil(LONG_MSG_WRAP_COLS)
        };
        if used_lines + line_visual <= LONG_MSG_PREVIEW_LINES {
            if idx > 0 {
                preview.push('\n');
            }
            preview.push_str(raw_line);
            used_lines += line_visual;
            if used_lines >= LONG_MSG_PREVIEW_LINES {
                break;
            }
        } else {
            let remaining = LONG_MSG_PREVIEW_LINES.saturating_sub(used_lines);
            if remaining > 0 {
                let max_chars = remaining * LONG_MSG_WRAP_COLS;
                let mut slice: String = raw_line.chars().take(max_chars).collect();
                if line_chars > max_chars
                    && let Some(pos) = slice.rfind(|c: char| c.is_whitespace())
                    && pos > slice.len() / 2
                {
                    slice.truncate(pos);
                }
                let slice = slice.trim_end();
                if !slice.is_empty() {
                    if idx > 0 && !preview.is_empty() {
                        preview.push('\n');
                    }
                    preview.push_str(slice);
                }
            }
            break;
        }
    }

    let preview = preview.trim_end().to_string();
    if preview.is_empty() || preview.len() >= trimmed.len() {
        return None;
    }
    Some((preview, total_lines.max(LONG_MSG_FOLD_LINES + 1)))
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct DmSharedImage {
    pub id: String,
    pub url: String,
    pub encrypted: bool,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct DmSharedFile {
    pub id: String,
    pub name: String,
    pub size: Option<u64>,
    pub mime: String,
    pub url: String,
    pub encrypted: bool,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct DmSharedLink {
    pub url: String,
    pub host: String,
    /// Read in an encrypted message: shown by its site's name, never by a preview kept from elsewhere.
    pub encrypted: bool,
}

#[derive(Debug, Default, PartialEq, Eq)]
pub(crate) struct DmSharedItems {
    pub images: Vec<DmSharedImage>,
    pub files: Vec<DmSharedFile>,
    pub links: Vec<DmSharedLink>,
}

/// Extract real shared images/GIFs, files, and deduplicated external links from loaded DM notes (newest first).
pub(crate) fn collect_dm_shared_items(
    notes: &[crate::home::DirectNote],
    front_url: &str,
    resolve_file_url: impl Fn(&str) -> String,
) -> DmSharedItems {
    let mut out = DmSharedItems::default();
    let mut seen_urls = std::collections::HashSet::<String>::new();
    let mut seen_imgs = std::collections::HashSet::<String>::new();

    for note in notes.iter().rev() {
        if let Some(files) = &note.files {
            for f in files.iter().rev() {
                let url = resolve_file_url(&f.id);
                let encrypted = f.encrypted == Some(true);
                if f.mime.starts_with("image/") {
                    if out.images.len() < 12 && seen_imgs.insert(url.clone()) {
                        out.images.push(DmSharedImage {
                            id: f.id.clone(),
                            url,
                            encrypted,
                        });
                    }
                } else if out.files.len() < 8 {
                    out.files.push(DmSharedFile {
                        id: f.id.clone(),
                        name: f.name.clone().unwrap_or_else(|| f.id.clone()),
                        size: f.size,
                        mime: f.mime.clone(),
                        url,
                        encrypted,
                    });
                }
            }
        }
        if !note.text.is_empty() {
            if let Some(gif_url) = line_gif(&note.text, note.e2ee.is_some()) {
                if out.images.len() < 12 && seen_imgs.insert(gif_url.clone()) {
                    out.images.push(DmSharedImage {
                        id: format!("gif-{}", note.id),
                        url: gif_url,
                        encrypted: false,
                    });
                }
                continue;
            }
            let (clean_text, _) = crate::os_shell::extract_invites(&note.text, front_url);
            for tok in clean_text.split_whitespace() {
                if out.links.len() >= 8 {
                    break;
                }
                let raw = tok.trim_matches(|c| c == '<' || c == '>');
                if !(raw.starts_with("https://") || raw.starts_with("http://")) {
                    continue;
                }
                let cleaned = raw.trim_end_matches([',', '.', ')', ']', ';', '!']).to_string();
                if cleaned.is_empty() || line_gif(&cleaned, note.e2ee.is_some()).is_some() {
                    continue;
                }
                if let Ok(parsed) = url::Url::parse(&cleaned)
                    && let Some(host) = parsed.host_str()
                    && seen_urls.insert(cleaned.clone())
                {
                    out.links.push(DmSharedLink {
                        url: cleaned,
                        host: host.trim_start_matches("www.").to_string(),
                        encrypted: note.e2ee.is_some(),
                    });
                }
            }
        }
        if out.images.len() >= 12 && out.files.len() >= 8 && out.links.len() >= 8 {
            break;
        }
    }
    out
}

/// Overlay backdrop + right-docked drawer wrapper when the DM info panel opens on compact widths (< 1040px).
pub(crate) fn render_dm_info_overlay_wrap(
    drawer: AnyElement,
    t: ThemeTokens,
    cx: &mut Context<RooftopApp>,
) -> AnyElement {
    div()
        .id("dm-info-overlay-wrap")
        .absolute()
        .inset_0()
        .occlude()
        .flex()
        .justify_end()
        .child(
            div()
                .id("dm-info-backdrop")
                .flex_1()
                .h_full()
                .occlude()
                .bg(if t.is_light { rgba(0x14141840) } else { rgba(0x0000007A) })
                .cursor_pointer()
                .on_mouse_down(
                    MouseButton::Left,
                    cx.listener(|this, _, _, cx| {
                        cx.stop_propagation();
                        this.close_info_panel(cx);
                    }),
                ),
        )
        .child(drawer)
        .into_any_element()
}

#[cfg(test)]
mod tests;
