//! What the chat shows while it loads.
use super::*;

/// Bottom-anchored structural chat skeletons while room or DM history is loading (zero premature empty-state flash).
pub(super) fn render_chat_loading_skeleton(t: ThemeTokens, win_active: bool) -> impl IntoElement {
    let rows: [(f32, f32, Option<f32>); 5] = [
        (78.0, 210.0, Some(148.0)),
        (64.0, 168.0, None),
        (92.0, 240.0, Some(122.0)),
        (70.0, 186.0, None),
        (84.0, 152.0, None),
    ];
    let mut wrap = div()
        .flex_1()
        .w_full()
        .min_w_0()
        .flex()
        .flex_col()
        .justify_end()
        .gap(px(14.))
        .px(px(6.))
        .pt(px(16.))
        .pb(px(10.));
    for (idx, (author_w, line1_w, line2_w)) in rows.iter().enumerate() {
        let mut lines = div()
            .flex_1()
            .min_w_0()
            .flex()
            .flex_col()
            .gap(px(6.))
            .child(
                div()
                    .flex()
                    .items_center()
                    .gap(px(8.))
                    .child(div().w(px(*author_w)).h(px(11.)).rounded(px(5.)).bg(t.c(t.s4)))
                    .child(div().w(px(34.)).h(px(9.)).rounded(px(4.)).bg(t.c(t.s3))),
            )
            .child(div().w(px(*line1_w)).max_w_full().h(px(11.)).rounded(px(5.)).bg(t.c(t.s3)));
        if let Some(w2) = line2_w {
            lines = lines.child(div().w(px(*w2)).max_w_full().h(px(11.)).rounded(px(5.)).bg(t.c(t.s3)));
        }
        let item = div()
            .w_full()
            .flex()
            .items_start()
            .gap(px(10.))
            .child(div().w(px(32.)).h(px(32.)).flex_shrink_0().rounded_full().bg(t.c(t.s3)))
            .child(lines);
        if win_active {
            wrap = wrap.child(item.with_animation(
                SharedString::from(format!("skel-msg-{idx}")),
                motion::anim_live_pulse(),
                |el, p| el.opacity(motion::pulse_wave(p, 0.42, 0.92)),
            ));
        } else {
            wrap = wrap.child(item.opacity(0.65));
        }
    }
    wrap
}
