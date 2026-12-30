//! A line of a private conversation, as a bubble.
use super::*;

/// A conversation's line as a bubble, left or right, with its meta, reactions and actions.
#[allow(clippy::too_many_arguments)]
pub(in super::super) fn dm_bubble_row(
    app: &mut RooftopApp,
    c: &ChatCtx,
    m: &UnifiedMsg,
    follows: bool,
    hhmm: String,
    t: ThemeTokens,
    w: Words,
    a11y_on: bool,
    is_dm: bool,
    dm_bubble_max_w: f32,
    target_id: &String,
    editing_id: Option<u64>,
    is_flashed: bool,
    mid: u64,
    ctx_target: String,
    body_col: gpui::Div,
    dm_invite_only: bool,
    reactions_el: Option<AnyElement>,
    persona_accent_hex: Option<u32>,
    row_group: SharedString,
    hover_actions: Option<AnyElement>,
    cx: &mut Context<RooftopApp>,
) -> AnyElement {
    let dm_beside_bubble = is_dm && dm_bubble_max_w >= 540.0;
    let narrow = matches!(c.at, At::Dock(_));
    let (mine_bg, mine_border) = dm_mine_bubble_colors(t);
    let pad_x = if narrow { 11. } else { 13. };
    let pad_y = if narrow { 7. } else { 8. };
    let av_sz = if narrow { 24. } else { 30. };
    let row_gap = if narrow { 6. } else { 8. };
    let row_px = if narrow { 2. } else { 4. };
    let row_mt = if follows {
        2.
    } else if narrow {
        5.
    } else {
        10.
    };
    let av_mt = if m.at > 0 {
        if narrow { 16. } else { 18. }
    } else {
        2.
    };
    let mut bubble_box = div()
        .min_w_0()
        .max_w(px(dm_bubble_max_w))
        .overflow_hidden()
        .when(editing_id == Some(mid), |d| d.w(px(dm_bubble_max_w.min(540.))))
        .px(px(pad_x))
        .py(px(pad_y))
        .border_1()
        .bg(if is_flashed {
            t.ca(t.accent, 0x36)
        } else if m.is_mine {
            t.c(mine_bg)
        } else {
            t.c(t.s2)
        })
        .border_color(if is_flashed {
            t.c(t.accent)
        } else if m.is_mine {
            t.c(mine_border)
        } else {
            t.hairline()
        });
    bubble_box = if m.is_mine {
        if follows {
            bubble_box.rounded_tl(px(14.)).rounded_tr(px(4.)).rounded_bl(px(14.)).rounded_br(px(4.))
        } else {
            bubble_box.rounded_tl(px(14.)).rounded_tr(px(14.)).rounded_bl(px(14.)).rounded_br(px(4.))
        }
    } else if follows {
        bubble_box.rounded_tl(px(4.)).rounded_tr(px(14.)).rounded_bl(px(4.)).rounded_br(px(14.))
    } else {
        bubble_box.rounded_tl(px(14.)).rounded_tr(px(14.)).rounded_bl(px(4.)).rounded_br(px(14.))
    };
    let bubble_el: AnyElement = if dm_invite_only {
        body_col.into_any_element()
    } else {
        bubble_box.child(body_col).into_any_element()
    };

    let mut stack = div()
        .min_w_0()
        .max_w(px(dm_bubble_max_w))
        .flex()
        .flex_col()
        .gap(px(3.))
        .when(m.is_mine, |d| d.items_end())
        .when(!m.is_mine, |d| d.items_start());

    let show_dm_verified_badge = m.is_official || (!m.is_mine && m.is_rooftop_team);
    if !follows && (m.at > 0 || m.edited || show_dm_verified_badge) {
        let show_author_name = m.persona.as_ref().is_some()
            || (is_dm && crate::home::is_group_id(target_id) && !m.is_mine);
        stack = stack.child(
            div()
                .px(px(4.))
                .flex()
                .items_center()
                .gap(px(6.))
                .when(show_author_name, |r| {
                    r.child(
                        div()
                            .text_size(crate::theme::fsz(14.5))
                            .font_weight(FontWeight::SEMIBOLD)
                            .text_color(m.author_color)
                            .child(m.author_name.clone()),
                    )
                })
                .when(m.is_official, |r| r.child(render_official_badge(w, t)))
                .when(!m.is_official && !m.is_mine && m.is_rooftop_team, |r| {
                    r.child(render_team_badge(w, t))
                })
                .when(m.at > 0, |r| {
                    r.child(
                        div()
                            .id(SharedString::from(format!("dm-time-{mid}")))
                            .role(gpui::Role::Label)
                            .aria_label(hhmm.clone())
                            .text_size(crate::theme::fsz(11.))
                            .text_color(t.c(t.t3))
                            .child(hhmm.clone()),
                    )
                })
                .when(m.edited && editing_id != Some(mid), |r| {
                    r.child(
                        div()
                            .text_size(crate::theme::fsz(10.5))
                            .text_color(t.c(t.t3))
                            .child(w.t("(modifié)", "(edited)")),
                    )
                }),
        );
    }

    if let Some(ref r) = m.reply {
        let ref_target_id = r.id;
        let gone = r.gone == Some(true);
        let snip: String = resolve_reply_text(r, &c.unified).chars().take(64).collect();
        let thumb_el = (!gone)
            .then(|| resolve_reply_image_id(r, &c.unified))
            .flatten()
            .map(|fid| render_reply_thumb(app, true, fid, 18., t));
        let snip_el = render_reply_snippet(
            mid,
            &snip,
            gone,
            11.5,
            &c.my_aliases,
            &c.known_mention_names,
            t,
            w,
            cx,
        );
        let jump_target_id = target_id.clone();
        let row = div()
            .id(SharedString::from(format!("repref-{mid}")))
            .max_w(px(dm_bubble_max_w))
            .px(px(9.))
            .py(px(3.))
            .rounded(px(8.))
            .bg(t.ca(t.s2, 0xCC))
            .border_1()
            .border_color(t.hairline())
            .when(!gone, |el| {
                el.hover(|s| s.bg(t.c(t.s3)))
                    .cursor_pointer()
                    .role(gpui::Role::Button)
                    .aria_label(w.t("Aller au message", "Jump to message"))
                    .on_click(cx.listener(move |this, _, _, cx| {
                        cx.stop_propagation();
                        this.jump_to_dm_line(&jump_target_id, ref_target_id);
                        cx.notify();
                    }))
            })
            .flex()
            .items_center()
            .gap(px(5.))
            .child(icon("reply", 11., t.c(t.accent_soft)))
            .child(
                div()
                    .flex_shrink_0()
                    .text_size(crate::theme::fsz(11.5))
                    .font_weight(FontWeight::SEMIBOLD)
                    .text_color(t.c(t.t2))
                    .child(r.name.clone()),
            )
            .when_some(thumb_el, |el, th| el.child(th))
            .child(snip_el);
        stack = stack.child(row);
    }

    let (bubble_hover_actions, row_hover_actions) = if dm_beside_bubble {
        (hover_actions, None)
    } else {
        (None, hover_actions)
    };
    let bubble_wrap = div()
        .id(SharedString::from(format!("dm-bubble-wrap-{mid}")))
        .role(gpui::Role::Group)
        .aria_label(format!("DM bubble {mid}"))
        .relative()
        .min_w_0()
        .child(bubble_el)
        .when(editing_id != Some(mid), |w| {
            w.when_some(bubble_hover_actions, |w, bar| w.child(bar))
        });
    stack = stack.child(bubble_wrap);
    if let Some(rrow) = reactions_el {
        stack = stack.child(rrow);
    }

    let border_col = persona_accent_hex
        .map(|hex| t.ca(hex, 0xB8))
        .unwrap_or_else(|| t.hairline_strong());
    let inner_dm = if m.is_mine {
        let av_gutter = if follows {
            div().flex_shrink_0().w(px(av_sz)).into_any_element()
        } else {
            div()
                .id(SharedString::from(format!("dm-face-{mid}")))
                .role(gpui::Role::Image)
                .aria_label(m.author_name.clone())
                .flex_shrink_0()
                .mt(px(av_mt))
                .child(
                    Avatar::user(m.avatar.clone(), av_sz)
                        .border(1., border_col)
                        .render(t),
                )
                .into_any_element()
        };
        div()
            .w_full()
            .flex()
            .items_start()
            .justify_end()
            .gap(px(row_gap))
            .child(stack)
            .child(av_gutter)
    } else {
        let av_gutter = if follows {
            div().flex_shrink_0().w(px(av_sz)).into_any_element()
        } else if m.is_official {
            div()
                .flex_shrink_0()
                .mt(px(av_mt))
                .child(Avatar::official(av_sz).render(t))
                .into_any_element()
        } else {
            div()
                .id(SharedString::from(format!("dm-face-{mid}")))
                .role(gpui::Role::Image)
                .aria_label(m.author_name.clone())
                .flex_shrink_0()
                .mt(px(av_mt))
                .child(
                    Avatar::user(m.avatar.clone(), av_sz)
                        .border(1., border_col)
                        .render(t),
                )
                .into_any_element()
        };
        div()
            .w_full()
            .flex()
            .items_start()
            .justify_start()
            .gap(px(row_gap))
            .child(av_gutter)
            .child(stack)
    };

    let hover_key = format!("{}{}", c.group_prefix, target_id);
    let a11y_scope = hover_key.clone();
    let a11y_target = ctx_target.clone();
    let built_dm = div()
        .id(SharedString::from(format!("{}msg-row-{mid}", c.group_prefix)))
        .role(gpui::Role::ListItem)
        .when(a11y_on, |el| el.aria_label(spoken_line(m, is_dm, w)))
        .group(row_group.clone())
        .relative()
        .flex_shrink_0()
        .w_full()
        .min_w_0()
        .px(px(row_px))
        .pt(px(1.))
        .pb(if !m.reactions.is_empty() { px(5.) } else { px(1.) })
        .mt(px(row_mt))
        .on_hover(cx.listener(move |this, hovered: &bool, _, cx| {
            this.set_msg_row_hovered(hover_key.clone(), mid, *hovered, cx);
        }))
        .on_a11y_action(gpui::accesskit::Action::Click, {
            let entity = cx.entity().downgrade();
            move |_, _, cx| {
                let scope = a11y_scope.clone();
                let _ = entity.update(cx, |this, cx| {
                    this.activate_msg_actions_a11y(scope, mid, cx);
                });
            }
        })
        .on_a11y_action(gpui::accesskit::Action::ShowContextMenu, {
            let entity = cx.entity().downgrade();
            move |_, window, cx| {
                let vp = window.viewport_size();
                let pos = gpui::point(vp.width * 0.5, vp.height * 0.5);
                let target = a11y_target.clone();
                let _ = entity.update(cx, |this, cx| {
                    this.open_menu_at(
                        format!("msg-{mid}"),
                        MenuKind::Message {
                            is_dm,
                            target,
                            msg_id: mid,
                            file_id: None,
                        },
                        pos,
                        false,
                    );
                    cx.notify();
                });
            }
        })
        .on_mouse_down(
            MouseButton::Right,
            cx.listener(move |this, ev: &gpui::MouseDownEvent, _, cx| {
                cx.stop_propagation();
                this.open_menu_at(
                    format!("msg-{mid}"),
                    MenuKind::Message {
                        is_dm,
                        target: ctx_target.clone(),
                        msg_id: mid,
                        file_id: None,
                    },
                    ev.position,
                    false,
                );
                cx.notify();
            }),
        )
        .child(inner_dm)
        .when(editing_id != Some(mid), |el| {
            el.when_some(row_hover_actions, |el, bar| el.child(bar))
        });

    if app.recent_msg_ids.contains(&mid) && editing_id != Some(mid) {
        return div()
            .flex_shrink_0()
            .w_full()
            .relative()
            .child(built_dm)
            .with_animation(("msg-in", mid), motion::anim_msg_in(), |el, d| {
                el.opacity(d).top(px((1.0 - d) * 7.0))
            })
            .into_any_element();
    }
    return built_dm.into_any_element();
}
