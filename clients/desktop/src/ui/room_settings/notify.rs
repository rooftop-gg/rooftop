//! What rings for oneself in this room, and bringing friends in: for everyone.
use super::*;

pub(super) fn render_mine(
    app: &mut RooftopApp,
    ch: &Channel,
    caps: &ChannelCapabilities,
    t: ThemeTokens,
    cx: &mut Context<RooftopApp>,
) -> gpui::AnyElement {
    let w = Words::new(app.store.lang);
    let cur_now = app.room_notify_now(&ch.id).unwrap_or_else(|| app.default_room_notify_mode().to_string());
    let cur = cur_now.as_str();
    let now_ms = chrono::Utc::now().timestamp_millis().max(0) as u64;
    let cut_until = app.store.room_cut_until(&ch.id, now_ms);
    let mut seg = seg_row(t);
    for (val, fr, en) in [
        ("all", "Tous les messages", "All messages"),
        ("mentions", "@mentions uniquement", "@mentions only"),
        ("muted", "Muet", "Muted"),
    ] {
        let cid = ch.id.clone();
        seg = seg.child(
            seg_btn(format!("rs-notif-{val}"), cur == val, t)
                .on_click(cx.listener(move |this, _, _, cx| {
                    this.set_room_notify(&cid, val);
                    cx.notify();
                }))
                .child(w.t(fr, en)),
        );
    }
    let cut = {
                // Cut for a while (a match night): back by itself to what it was.
                let is_muted_or_snoozed = cut_until.is_some() || cur == "muted";
                let mut row = div().flex().flex_wrap().items_center().gap_1().text_xs().text_color(t.c(t.t3));
                row = match cut_until {
                    Some(until) => {
                        let today = chrono::Local::now().date_naive();
                        let when = match super::super::room::local_date_and_hhmm(until) {
                            Some((date, hhmm)) if date == today => hhmm,
                            Some((_, hhmm)) => format!("{} {hhmm}", w.t("demain", "tomorrow")),
                            None => String::new(),
                        };
                        row.child(
                            div()
                                .mr_1()
                                .font_weight(FontWeight::SEMIBOLD)
                                .text_color(t.c(t.t1))
                                .child(format!("{} {when}", w.t("Muet jusqu'à", "Muted until"))),
                        )
                    }
                    None => row.child(div().mr_1().child(w.t("Couper pendant", "Mute for"))),
                };
                if is_muted_or_snoozed {
                    let cid_unmute = ch.id.clone();
                    row = row.child(
                        div()
                            .id("rs-unmute")
                            .mr_1()
                            .px(px(8.))
                            .h(px(24.))
                            .rounded(px(6.))
                            .bg(t.ca(t.accent, 0x24))
                            .border_1()
                            .border_color(t.ca(t.accent, 0x55))
                            .hover(|s| s.bg(t.ca(t.accent, 0x38)))
                            .flex()
                            .items_center()
                            .gap(px(5.))
                            .font_weight(FontWeight::SEMIBOLD)
                            .text_color(t.c(t.accent_soft))
                            .cursor_pointer()
                            .on_click(cx.listener(move |this, _, _, cx| {
                                this.unmute_room(&cid_unmute);
                                cx.notify();
                            }))
                            .child(icon("bell", 12., t.c(t.accent_soft)))
                            .child(w.t("Réactiver", "Unmute")),
                    );
                }
                for (choice, fr, en) in [
                    ("15m", "15 min", "15 min"),
                    ("1h", "1 h", "1 hour"),
                    ("8h", "8 h", "8 hours"),
                    ("tomorrow", "Jusqu'à demain 8 h", "Until tomorrow 8 AM"),
                ] {
                    let cid = ch.id.clone();
                    row = row.child(
                        div()
                            .id(SharedString::from(format!("rs-cut-{choice}")))
                            .px_2()
                            .h(px(24.))
                            .rounded(px(6.))
                            .flex()
                            .items_center()
                            .hover(|s| s.bg(t.c(t.s3)).text_color(t.c(t.t1)))
                            .cursor_pointer()
                            .on_click(cx.listener(move |this, _, _, cx| {
                                this.cut_room_until(&cid, snooze_end(choice, chrono::Local::now()));
                                cx.notify();
                            }))
                            .child(w.t(fr, en)),
                    );
                }
                row
    };

    // A room made before its members could no longer invite keeps that rule: only who leads it hands its link out.
    let mut share = Vec::new();
    if !app.is_afk_channel(ch) && (ch.no_invite != Some(true) || caps.moderate) {
        let slot = new_anchor_slot();
        let slot_c = slot.clone();
        let cid_inv = ch.id.clone();
        let link = app.room_invite_url(&ch.id);
        share.push(
                    soft_btn("rs-invite", t)
                        .relative()
                        .on_mouse_down(
                            MouseButton::Left,
                            cx.listener(move |this, ev: &gpui::MouseDownEvent, _, cx| {
                                cx.stop_propagation();
                                this.open_menu_from(
                                    format!("rs-invite-{cid_inv}"),
                                    MenuKind::Invite(cid_inv.clone()),
                                    slot_c.get(),
                                    ev.position,
                                    false,
                                );
                                cx.notify();
                            }),
                        )
                        .on_click(|_, _, cx| cx.stop_propagation())
                        .child(track_anchor_bounds(slot))
                        .child(icon("user-plus", 13., t.c(t.t1)))
                        .child(w.t("Inviter des amis", "Invite friends"))
                .into_any_element(),
        );
        share.push(
                    soft_btn("rs-copy", t)
                        .when(!app.is_streamer_mode_active(), |el| {
                            el.on_click(cx.listener(move |this, _, _, cx| {
                                cx.write_to_clipboard(gpui::ClipboardItem::new_string(link.clone()));
                                this.play_ui_cue("tick");
                                this.push_toast(Words::new(this.store.lang).copied());
                                cx.notify();
                            }))
                        })
                        .when(app.is_streamer_mode_active(), |el| el.opacity(0.45))
                        .child(icon(if app.is_streamer_mode_active() { "eye-off" } else { "copy" }, 13., t.c(t.t1)))
                        .child(if app.is_streamer_mode_active() {
                            w.t("Lien masqué", "Link hidden")
                        } else {
                            w.t("Copier le lien", "Copy link")
                        })
                .into_any_element(),
        );
    }
    part(w.t("Mes notifications", "My notifications"), share, t).child(seg).child(cut).into_any_element()
}
