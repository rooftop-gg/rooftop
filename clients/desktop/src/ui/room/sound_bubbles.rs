//! Soundboard sounds shown above the people who played them.
use super::*;

/// `#talk.dropping::after` hover drop veil over the chat surface.
/// A Soundbox cue's identity: who played it and when it expires, so a new sound from the same
/// person starts a fresh bubble animation.
pub(super) fn sound_cue_key(cue: &crate::ui::ActiveSoundCue) -> u64 {
    use std::hash::{Hash, Hasher};
    let mut h = std::collections::hash_map::DefaultHasher::new();
    cue.member_id.hash(&mut h);
    cue.expires.hash(&mut h);
    h.finish()
}

pub(super) fn same_sound_cue(a: &crate::ui::ActiveSoundCue, b: &crate::ui::ActiveSoundCue) -> bool {
    a.member_id == b.member_id && a.expires == b.expires
}

/// The sounds playing whose player has no seat on the stage: they float over the top of the
/// stage instead, so a sound never goes unseen.
pub(super) fn unseated_sound_cues<'a>(
    playing: Vec<&'a crate::ui::ActiveSoundCue>,
    on_seats: &[&crate::ui::ActiveSoundCue],
) -> Vec<&'a crate::ui::ActiveSoundCue> {
    playing
        .into_iter()
        .filter(|cue| !on_seats.iter().any(|seat_cue| same_sound_cue(cue, seat_cue)))
        .collect()
}

/// The small bubble of a sound being played (« 📯 Klaxon »), laid over its seat or the stage in
/// absolute position so nothing around it moves. It rises and fades in, then fades out as its
/// cue expires.
pub(super) fn sound_bubble(
    cue: &crate::ui::ActiveSoundCue,
    sender: Option<&str>,
    max_w: f32,
) -> impl IntoElement {
    let expires = cue.expires;
    div()
        .relative()
        .max_w(px(max_w))
        .px(px(8.))
        .py(px(3.))
        .rounded_full()
        .bg(rgba(0x7E22CEEA))
        .border_1()
        .border_color(rgb(0xC084FC))
        .shadow(vec![BoxShadow {
            color: gpui::rgb_to_hsla(rgba(0xA855F755)).into(),
            offset: point(px(0.), px(2.)),
            blur_radius: px(12.),
            spread_radius: px(0.),
            inset: false,
        }])
        .flex()
        .items_center()
        .gap(px(4.))
        .text_size(crate::theme::fsz(10.5))
        .font_weight(FontWeight::BOLD)
        .text_color(rgb(0xFAF5FF))
        .child(icon("volume-2", 10., rgb(0xE9D5FF)))
        .child(
            div()
                .truncate()
                .child(match sender {
                    Some(name) => format!("{} {} · {}", cue.emoji, cue.label, name),
                    None => format!("{} {}", cue.emoji, cue.label),
                }),
        )
        .with_animation(
            ("sound-bubble", sound_cue_key(cue)),
            motion::anim_sound_bubble(),
            move |el, d| {
                let shown_ms = d * motion::SOUND_BUBBLE_FRAMES_MS as f32;
                let remaining_ms =
                    expires.saturating_duration_since(std::time::Instant::now()).as_secs_f32() * 1000.0;
                let (opacity, y) = motion::sound_bubble_state(shown_ms, remaining_ms);
                el.opacity(opacity).top(px(y))
            },
        )
}
