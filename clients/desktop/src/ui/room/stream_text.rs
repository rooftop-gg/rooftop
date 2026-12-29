//! Over a fullscreen stream: the faces of who is in the voice, top right.
use super::*;

/// The faces of who is in the voice, small and round, top right of a fullscreen stream; who talks lights up.
pub(super) fn stream_voice_dots(rc: &RoomCtx, seats: &[SeatInfo]) -> gpui::Div {
    let RoomCtx { t, fullscreen_peer, .. } = *rc;
    // A camera in fullscreen keeps its buttons top right: the faces go just under them.
    let under_cam_buttons = fullscreen_peer.as_deref().is_some_and(|p| p.starts_with("cam:"));
    div()
        .absolute()
        .top(px(if under_cam_buttons { 56. } else { 16. }))
        .right(px(16.))
        .flex()
        .gap(px(8.))
        .children(seats.iter().map(|s| {
            div()
                .id(SharedString::from(format!("stream-voice-dot-{}", s.id)))
                .role(gpui::Role::Image)
                .aria_label(format!("En vocal {}", s.name))
                .child(seat_avatar(s, t, false, px(34.), rgb(0x000000)))
        }))
}
