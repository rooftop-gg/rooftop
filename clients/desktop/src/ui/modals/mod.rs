//! The window that opens over the app: which one shows, and the frame around it. One file per window.

mod add_space;
pub(in crate::ui) mod avatar_crop;
mod clips_library;
pub(in crate::ui) mod delete_account;
pub(in crate::ui) mod events;
mod feedback;
mod group_dm;
mod leave_space;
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

use gpui::{AnimationExt, Bounds, Context, MouseButton, Pixels, Size, Window, div, point, prelude::*, px, rgba};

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
        let card_w = (if reacting_mode { 352.0_f32 } else { 424.0_f32 }).min(max_popover_w);
        let card_h = (if reacting_mode { 360.0_f32 } else { 440.0_f32 }).min(max_popover_h);
        let anchor_xy = app.picker_anchor.map(|p| (f32::from(p.x), f32::from(p.y)));
        let bar = (!reacting_mode && !app.soundbox_opened_from_voice).then(|| app.writing_at(&app.picker_for).and_then(|wr| wr.bar_rect.get())).flatten();
        let (pos_x, pos_y) = match bar {
            Some(bar) => place_over_bar(bar, vp_w, vp_h, card_w, card_h),
            None => compute_picker_popover_pos(anchor_xy, vp_w, vp_h, card_w, card_h),
        };
        use gpui::Focusable as _;
        let searching = [&app.gif_input, &app.emoji_search_input, &app.soundbox_search_input]
            .into_iter()
            .any(|field| field.focus_handle(cx).is_focused(window));
        let card = picker::render_picker_board(app, tab, (card_w, card_h), searching, t, cx).into_any_element();
        let modal_seq = app.modal_open_seq;
        // The buttons that open its tabs stay live under it: one more click changes the tab, or closes it.
        let live = (!reacting_mode).then(|| app.writing_at(&app.picker_for).and_then(|wr| wr.boards_rect.get())).flatten();
        return Some(
            div()
                .id("picker-popover")
                .absolute()
                .inset_0()
                .children(around(live, vp_size).into_iter().enumerate().map(|(i, place)| {
                    div()
                        .id(("picker-popover-backdrop", i))
                        .absolute()
                        .left(place.origin.x)
                        .top(place.origin.y)
                        .w(place.size.width)
                        .h(place.size.height)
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
        ModalKind::DeleteAccount => delete_account::render(app, max_w, t, cx).into_any_element(),
        ModalKind::LeaveSpace { slug, name } => {
            // Left meanwhile from another device, or ours now: nothing to ask any more.
            if !app.can_leave_space(&slug) {
                app.active_modal = None;
                return None;
            }
            leave_space::render(app, slug, &name, max_w, t, cx).into_any_element()
        }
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
            message,
            reason,
        } => report::render_report_modal(
            app,
            &account_id,
            &target_name,
            message,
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

/// The window but for this place: above it, below it, on its left, on its right.
fn around(hole: Option<Bounds<Pixels>>, window: Size<Pixels>) -> Vec<Bounds<Pixels>> {
    let whole = Bounds::new(point(px(0.), px(0.)), window);
    let Some(hole) = hole else { return vec![whole] };
    let (right, bottom) = (hole.right(), hole.bottom());
    vec![
        Bounds::from_corners(whole.origin, point(window.width, hole.top())),
        Bounds::from_corners(point(px(0.), bottom), point(window.width, window.height)),
        Bounds::from_corners(point(px(0.), hole.top()), point(hole.left(), bottom)),
        Bounds::from_corners(point(right, hole.top()), point(window.width, bottom)),
    ]
}

/// From a bar, over it, its right side on the bar's: the same place whichever button opened it (`placeBoard` of the site).
fn place_over_bar(bar: gpui::Bounds<gpui::Pixels>, vp_w: f32, vp_h: f32, card_w: f32, card_h: f32) -> (f32, f32) {
    let margin = 8.0_f32;
    let x = (f32::from(bar.right()) - card_w).clamp(margin, (vp_w - card_w - margin).max(margin));
    let above = f32::from(bar.top()) - card_h - margin;
    let y = if above >= margin { above } else { (f32::from(bar.bottom()) + margin).clamp(margin, (vp_h - card_h - margin).max(margin)) };
    (x, y)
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
    use super::{compute_picker_popover_pos, place_over_bar};
    use gpui::{bounds, point, px, size};

    #[test]
    fn the_board_of_a_bar_stands_over_it_right_side_on_right_side() {
        let bar = |x: f32, y: f32, w: f32| bounds(point(px(x), px(y)), size(px(w), px(44.)));
        assert_eq!(place_over_bar(bar(364., 700., 792.), 1200., 780., 424., 440.), (732., 252.));
        // A bubble's bar, narrower than the board: still inside the window.
        assert_eq!(place_over_bar(bar(4., 600., 322.), 1200., 780., 424., 440.), (8., 152.));
        // No room above: under it, never off the window.
        assert_eq!(place_over_bar(bar(364., 100., 792.), 1200., 780., 424., 440.), (732., 152.));
    }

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
