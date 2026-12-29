//! The chat's wheel and scrollbar.
use super::*;

/// A mouse wheel glides the thread (`motion::Glide`); a touchpad scrolls the list itself.
/// Caught before the list, which would otherwise jump by the wheel's coarse steps.
pub(super) fn chat_wheel_catcher(app: gpui::WeakEntity<RooftopApp>) -> impl IntoElement {
    gpui::canvas(
        |bounds, window, _| window.insert_hitbox(bounds, HitboxBehavior::Normal),
        move |_, hitbox, window, _| {
            window.on_mouse_event(move |ev: &gpui::ScrollWheelEvent, phase, window, cx| {
                if phase == DispatchPhase::Capture && hitbox.should_handle_scroll(window) {
                    let _ = app.update(cx, |this, cx| this.handle_chat_wheel(ev, window, cx));
                }
            });
        },
    )
    .absolute()
    .inset_0()
}

/// The thread's scrollbar, always clearly visible whenever the thread is taller than its view:
/// the wheel is not the only way back through a conversation (a touchpad-less mouse, a trackball,
/// a long jump to the start of the day). A crisp 6 px thumb inside a subtle rail at rest, widening
/// to 8 px under the pointer or while dragged, on a 14 px wide hitbox so it is effortless to grab.
pub(super) fn chat_scrollbar(app: &RooftopApp, t: ThemeTokens, entity: gpui::WeakEntity<RooftopApp>) -> impl IntoElement {
    let list = app.chat_list.clone();
    let held = app.chat_scrollbar_drag.is_some();
    let hover = app.chat_scrollbar_hover;
    let track_rest = t.ca(t.t1, 0x0E);
    let track_lit = t.ca(t.t1, 0x1A);
    let rest = t.ca(t.t2, 0xA8);
    let lit = t.ca(t.t1, 0xE6);
    let edge = t.ca(t.s0, 0x66);
    gpui::canvas(
        |bounds, window, _| window.insert_hitbox(bounds, HitboxBehavior::Normal),
        move |bounds, hitbox, window, _| {
            let track_top = f32::from(bounds.origin.y) + 4.0;
            let track_h = (f32::from(bounds.size.height) - 8.0).max(0.0);
            let metrics = crate::ui::chat_thumb(&list, track_h);
            if let Some((top, thumb_h, _)) = metrics {
                let wide = held || hover;
                let rail_w = if wide { 10.0 } else { 8.0 };
                let rail = Bounds::new(
                    point(bounds.origin.x + bounds.size.width - px(rail_w + 2.0), px(track_top)),
                    gpui::size(px(rail_w), px(track_h)),
                );
                window.paint_quad(
                    gpui::PaintQuad::new(rail)
                        .background(if wide { track_lit } else { track_rest })
                        .corner_radii(px(rail_w / 2.0)),
                );
                let w = if wide { 8.0 } else { 6.0 };
                let inset = (rail_w - w) * 0.5;
                let thumb = Bounds::new(
                    point(
                        bounds.origin.x + bounds.size.width - px(rail_w + 2.0) + px(inset),
                        px(track_top + top),
                    ),
                    gpui::size(px(w), px(thumb_h)),
                );
                window.paint_quad(
                    gpui::PaintQuad::new(thumb)
                        .background(if wide { lit } else { rest })
                        .border_widths(1.0)
                        .border_color(edge)
                        .corner_radii(px(w / 2.0)),
                );
                window.set_cursor_style(CursorStyle::Arrow, &hitbox);

                let (down_box, down_app) = (hitbox.clone(), entity.clone());
                window.on_mouse_event(move |ev: &MouseDownEvent, phase, window, cx| {
                    if phase == DispatchPhase::Capture && ev.button == MouseButton::Left && down_box.is_hovered(window) {
                        cx.stop_propagation();
                        let y = f32::from(ev.position.y);
                        let _ = down_app.update(cx, |this, cx| this.chat_scrollbar_down(y, track_top, track_h, cx));
                    }
                });
            }

            let has_thumb = metrics.is_some();
            let (move_box, move_app) = (hitbox.clone(), entity.clone());
            window.on_mouse_event(move |ev: &MouseMoveEvent, phase, window, cx| {
                if phase != DispatchPhase::Bubble {
                    return;
                }
                let over = has_thumb && move_box.is_hovered(window);
                let left_pressed = ev.pressed_button == Some(MouseButton::Left);
                let y = f32::from(ev.position.y);
                let _ = move_app.update(cx, |this, cx| {
                    let mut changed = false;
                    if this.chat_scrollbar_hover != over {
                        this.chat_scrollbar_hover = over;
                        changed = true;
                    }
                    if !left_pressed && this.chat_scrollbar_drag.is_some() {
                        this.chat_scrollbar_up(cx);
                        return;
                    }
                    if changed {
                        cx.notify();
                    }
                    this.chat_scrollbar_move(y, track_top, track_h, cx);
                });
            });
            let up_app = entity.clone();
            window.on_mouse_event(move |ev: &MouseUpEvent, phase, _, cx| {
                if phase == DispatchPhase::Bubble && ev.button == MouseButton::Left {
                    let _ = up_app.update(cx, |this, cx| this.chat_scrollbar_up(cx));
                }
            });
        },
    )
    .absolute()
    .top_0()
    .bottom_0()
    .right_0()
    .w(px(14.))
}
