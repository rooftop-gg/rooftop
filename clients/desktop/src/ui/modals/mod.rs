//! The window that opens over the app: which one shows, and the frame around it. One file per window.

mod add_space;
pub(in crate::ui) mod avatar_crop;
mod clips_library;
pub(in crate::ui) mod events;
mod feedback;
mod group_dm;
mod picker;
mod report;
mod rooms;
mod screen_picker;
mod server_options;
mod user_profile;
pub(crate) use user_profile::verified_member_handle;
pub(in crate::ui) mod viewer;
mod video_clip;
mod whats_new;

use gpui::{AnimationExt, Context, MouseButton, Window, div, prelude::*, px, rgba};

use crate::{
    theme::ThemeTokens,
    ui::{ModalKind, RooftopApp, motion},
};

pub fn render_active_modal(
    app: &mut RooftopApp,
    t: ThemeTokens,
    window: &mut Window,
    cx: &mut Context<RooftopApp>,
) -> Option<impl IntoElement> {
    let modal = app.active_modal.clone()?;
    let vp_size = window.viewport_size();
    let vp_w: f32 = vp_size.width.into();
    let vp_h: f32 = vp_size.height.into();
    let max_w = (vp_w - 20.0).max(280.0);
    let block_backdrop_close = matches!(modal, ModalKind::FirstLaunchChoice | ModalKind::ServerRules { .. });

    if matches!(modal, ModalKind::Viewer) {
        return Some(viewer::render(app, vp_w, vp_h, t, window, cx).into_any_element());
    }
    // Floating anchored popover directly beside the clicked reaction/composer button (falls back to
    // bottom-right above the composer when opened without a pointer anchor): transparent click-outside
    // backdrop keeps the main chat bright and readable (no full-screen dimmed modal).
    if let ModalKind::PickerBoard(tab) = modal {
        let reacting_mode = app.react_target.is_some();
        let max_popover_w = (vp_w - 24.0).max(280.0);
        let max_popover_h = (vp_h - 24.0).max(240.0);
        let card_w = (if reacting_mode { 360.0_f32 } else { 424.0_f32 }).min(max_popover_w);
        let card_h = (if reacting_mode { 396.0_f32 } else { 448.0_f32 }).min(max_popover_h);
        let anchor_xy = app.picker_anchor.map(|p| (f32::from(p.x), f32::from(p.y)));
        let (pos_x, pos_y) = compute_picker_popover_pos(anchor_xy, vp_w, vp_h, card_w, card_h);
        let card = picker::render_picker_board(app, tab, card_w, card_h, t, cx).into_any_element();
        let modal_seq = app.modal_open_seq;
        return Some(
            div()
                .id("picker-popover-backdrop")
                .absolute()
                .inset_0()
                .occlude()
                .on_mouse_down(
                    MouseButton::Right,
                    cx.listener(|this, _, _, cx| {
                        cx.stop_propagation();
                        this.close_active_modal(cx);
                    }),
                )
                .on_click(cx.listener(|this, _, _, cx| {
                    this.close_active_modal(cx);
                }))
                .child(
                    div()
                        .id("modal-card-stop")
                        .absolute()
                        .left(px(pos_x))
                        .top(px(pos_y))
                        .occlude()
                        .on_mouse_down(MouseButton::Right, |_, _, cx| cx.stop_propagation())
                        .on_click(|_, _, cx| cx.stop_propagation())
                        .child(card)
                        .with_animation(
                            ("picker-popover-in", modal_seq),
                            motion::anim_modal_card(),
                            move |el, d| el.opacity(d).top(px(pos_y + 6.0 * (1.0 - d))),
                        ),
                )
                .into_any_element(),
        );
    }

    let card = match modal {
        ModalKind::PickerBoard(_) => unreachable!(),
        ModalKind::ScreenPicker => screen_picker::render_screen_picker(app, max_w, vp_h, t, cx).into_any_element(),
        ModalKind::CreateRoom => rooms::render_create_room(app, max_w, t, window, cx).into_any_element(),
        ModalKind::SpaceFolder { id, color } => {
            rooms::render_space_folder_modal(app, id, color, max_w, t, cx).into_any_element()
        }
        ModalKind::AddSpace => add_space::render_add_space(app, false, max_w, vp_h, t, window, cx).into_any_element(),
        ModalKind::FirstLaunchChoice => add_space::render_add_space(app, true, max_w, vp_h, t, window, cx).into_any_element(),
        ModalKind::ClipsLibrary => clips_library::render_clips_library(app, max_w, t, cx).into_any_element(),
        ModalKind::Events => events::render_events_modal(app, max_w, vp_h, t, window, cx).into_any_element(),
        ModalKind::VideoClip => video_clip::render_video_clip(app, max_w, t, cx),
        ModalKind::Feedback => feedback::render_feedback_modal(app, max_w, vp_h, t, cx).into_any_element(),
        ModalKind::WhatsNew => whats_new::render_whats_new(app, max_w, t, cx).into_any_element(),
        ModalKind::ServerOptions => {
            server_options::render_server_options(app, max_w, vp_h, t, window, cx).into_any_element()
        }
        ModalKind::ServerRules { server_url } => {
            if !crate::store::same_server_url(&server_url, &app.active_server_url) {
                app.active_modal = None;
                return None;
            }
            crate::ui::server_card::render_rules(app, max_w, (vp_h - 24.0).max(200.0), t, cx)
        }
        ModalKind::UserProfile {
            member_id,
            friend_id,
            server_url,
        } => {
            let stale_server = server_url
                .as_deref()
                .is_some_and(|u| !crate::store::same_server_url(u, &app.active_server_url));
            let missing_target = if let Some(ref mid) = member_id {
                !app.members.contains_key(mid)
            } else if let Some(ref fid) = friend_id {
                app.profile_person(fid).is_none()
            } else {
                true
            };
            if stale_server || missing_target {
                app.active_modal = None;
                return None;
            }
            user_profile::render_user_profile(
                app,
                member_id.as_deref(),
                friend_id.as_deref(),
                max_w,
                vp_h,
                t,
                cx,
            )
            .into_any_element()
        }
        ModalKind::GroupDm(mode) => {
            group_dm::render_group_dm_modal(app, mode, max_w, t, cx).into_any_element()
        }
        ModalKind::Viewer => unreachable!(),
        ModalKind::Report {
            account_id,
            target_name,
            message_id,
            reason,
        } => report::render_report_modal(
            app,
            &account_id,
            &target_name,
            message_id,
            &reason,
            max_w,
            t,
            cx,
        )
        .into_any_element(),
        ModalKind::RoomSettings { channel } => {
            // The room went (deleted, or an ephemeral one closed): its window goes with it, so nothing waits on it.
            if !app.channels.iter().any(|c| c.id == channel) {
                app.active_modal = None;
                return None;
            }
            crate::ui::room_settings::render_room_settings(app, &channel, max_w, vp_h, t, cx)
        }
    };

    let mut backdrop = div()
        .id("modal-backdrop")
        .absolute()
        .inset_0()
        .occlude()
        .bg(rgba(0x000000A8))
        .flex()
        .justify_center()
        .on_mouse_down(MouseButton::Right, |_, _, cx| cx.stop_propagation())
        .on_click(cx.listener(move |this, _, _, cx| {
            if !block_backdrop_close {
                this.close_active_modal(cx);
            }
        }));
    backdrop = backdrop.items_center();

    let modal_seq = app.modal_open_seq;
    let lift_start = 10.0_f32;
    Some(
        backdrop
            .child(
                div()
                    .id("modal-card-stop")
                    .relative()
                    // A click in the window must never reach what is under it (the chat composer
                    // took the focus that way, and the rest of the feedback went into the chat).
                    .occlude()
                    .on_click(|_, _, cx| cx.stop_propagation())
                    .child(card)
                    .with_animation(
                        ("modal-card-in", modal_seq),
                        motion::anim_modal_card(),
                        move |el, d| el.opacity(d).top(px(lift_start * (1.0 - d))),
                    ),
            )
            .with_animation(
                ("modal-bg-in", modal_seq),
                motion::anim_modal_backdrop(),
                |el, d| el.opacity(d),
            )
            .into_any_element(),
    )
}

/// Compute screen-space `(left, top)` for the floating emoji/GIF/soundbox popover so it opens right
/// beside the clicked button (zero long mouse travel) and stays fully inside the viewport.
pub fn compute_picker_popover_pos(
    anchor: Option<(f32, f32)>,
    vp_w: f32,
    vp_h: f32,
    card_w: f32,
    card_h: f32,
) -> (f32, f32) {
    let margin = 12.0_f32;
    let max_x = (vp_w - card_w - margin).max(margin);
    let max_y = (vp_h - card_h - margin).max(margin);
    let Some((ax, ay)) = anchor else {
        let x = (vp_w - card_w - 20.0).clamp(margin, max_x);
        let y = (vp_h - card_h - 76.0).clamp(margin, max_y);
        return (x, y);
    };
    let x = if ax + card_w + margin <= vp_w {
        (ax - 28.0).clamp(margin, max_x)
    } else {
        (ax - card_w + 28.0).clamp(margin, max_x)
    };
    let above_y = ay - card_h - 10.0;
    let below_y = ay + 18.0;
    let y = if above_y >= margin {
        above_y
    } else if below_y + card_h <= vp_h - margin {
        below_y
    } else if ay >= vp_h - ay {
        margin
    } else {
        max_y
    };
    (x, y)
}

#[cfg(test)]
mod tests {
    use super::compute_picker_popover_pos;

    #[test]
    fn picker_popover_opens_right_beside_top_left_reaction_click() {
        let (x, y) = compute_picker_popover_pos(Some((180.0, 90.0)), 1440.0, 900.0, 360.0, 396.0);
        // Must sit right near the top-left click (not far bottom-right at x > 1000).
        assert!((x - 152.0).abs() < 1.0, "expected x ~ 152, got {x}");
        assert!((y - 108.0).abs() < 1.0, "expected y ~ 108, got {y}");
    }

    #[test]
    fn picker_popover_opens_above_bottom_composer_and_stays_in_viewport() {
        let (x, y) = compute_picker_popover_pos(Some((1320.0, 860.0)), 1440.0, 900.0, 424.0, 448.0);
        assert!(x >= 12.0 && x + 424.0 <= 1440.0 - 12.0);
        assert!((y - (860.0 - 448.0 - 10.0)).abs() < 1.0);

        // Top-right message hover react button: flips below without clipping right edge.
        let (rx, ry) = compute_picker_popover_pos(Some((1380.0, 72.0)), 1440.0, 900.0, 360.0, 396.0);
        assert!(rx >= 12.0 && rx + 360.0 <= 1440.0 - 12.0);
        assert!((ry - 90.0).abs() < 1.0);
    }

    #[test]
    fn picker_popover_none_anchor_falls_back_to_bottom_right() {
        let (x, y) = compute_picker_popover_pos(None, 1440.0, 900.0, 424.0, 448.0);
        assert!((x - (1440.0 - 424.0 - 20.0)).abs() < 1.0);
        assert!((y - (900.0 - 448.0 - 76.0)).abs() < 1.0);
    }
}
