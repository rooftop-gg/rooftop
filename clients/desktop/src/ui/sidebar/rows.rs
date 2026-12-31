//! A room's row in the column: text or voice, who is in it, its marks, dragging rooms and people.
use super::*;
use crate::ui::pieces::badge::{capped, count_badge};

#[derive(Clone, Debug)]
pub(super) struct ChannelDrag {
    pub(super) id: String,
    pub(super) name: String,
}

#[derive(Clone, Debug)]
pub(super) struct MemberDrag {
    pub(super) member_id: String,
    pub(super) from_channel: String,
    pub(super) name: String,
    pub(super) is_me: bool,
}

pub(super) struct MemberDragPreview {
    pub(super) name: String,
    pub(super) t: ThemeTokens,
}

impl Render for MemberDragPreview {
    fn render(&mut self, _window: &mut Window, _cx: &mut Context<Self>) -> impl IntoElement {
        div()
            .px(px(10.))
            .h(px(28.))
            .rounded_full()
            .bg(self.t.c(self.t.s2))
            .border_1()
            .border_color(self.t.c(self.t.green))
            .shadow_md()
            .opacity(0.94)
            .flex()
            .items_center()
            .gap(px(6.))
            .text_size(crate::theme::fsz(12.5))
            .font_weight(FontWeight::SEMIBOLD)
            .text_color(self.t.c(self.t.t1))
            .child(icon("arrow-right", 12., self.t.c(self.t.green)))
            .child(self.name.clone())
    }
}

#[derive(Clone, Debug)]
pub(super) struct CategoryDrag {
    pub(super) id: String,
    pub(super) name: String,
}

pub(super) struct CategoryDragPreview {
    pub(super) name: String,
    pub(super) t: ThemeTokens,
}

impl Render for CategoryDragPreview {
    fn render(&mut self, _window: &mut Window, _cx: &mut Context<Self>) -> impl IntoElement {
        div()
            .px(px(10.))
            .h(px(26.))
            .rounded(px(6.))
            .bg(self.t.c(self.t.s2))
            .border_1()
            .border_color(self.t.c(self.t.accent))
            .shadow_md()
            .opacity(0.92)
            .flex()
            .items_center()
            .gap(px(6.))
            .text_size(crate::theme::fsz(11.))
            .font_weight(FontWeight::BOLD)
            .text_color(self.t.c(self.t.t1))
            .child(icon("folder", 12., self.t.c(self.t.accent)))
            .child(self.name.to_uppercase())
    }
}

pub(super) struct ChannelDragPreview {
    pub(super) name: String,
    pub(super) is_text: bool,
    pub(super) t: ThemeTokens,
}

impl Render for ChannelDragPreview {
    fn render(&mut self, _window: &mut Window, _cx: &mut Context<Self>) -> impl IntoElement {
        div()
            .px(px(10.))
            .h(px(30.))
            .rounded(px(8.))
            .bg(self.t.c(self.t.s2))
            .border_1()
            .border_color(self.t.c(self.t.accent))
            .shadow_md()
            .opacity(0.92)
            .flex()
            .items_center()
            .gap(px(6.))
            .text_size(crate::theme::fsz(13.))
            .font_weight(FontWeight::SEMIBOLD)
            .text_color(self.t.c(self.t.t1))
            .child(icon(
                if self.is_text { "hash" } else { "volume-2" },
                13.,
                self.t.c(self.t.accent),
            ))
            .child(self.name.clone())
    }
}

pub(super) fn is_text_visible_when_collapsed(
    app: &RooftopApp,
    viewing: Option<&str>,
    ch: &crate::protocol::Channel,
) -> bool {
    let on = viewing == Some(ch.id.as_str());
    if on {
        return true;
    }
    if app.store.notify_badges
        && app.room_notify_now(&ch.id).as_deref() != Some("muted")
        && (app.room_has_new(&ch.id) || app.room_mention_count(&ch.id) > 0)
    {
        return true;
    }
    false
}

pub(super) fn is_voice_visible_when_collapsed(
    app: &RooftopApp,
    viewing: Option<&str>,
    ch: &crate::protocol::Channel,
) -> bool {
    if viewing == Some(ch.id.as_str()) {
        return true;
    }
    if !app.active_voice_is_home && app.active_voice_channel.as_deref() == Some(ch.id.as_str()) {
        return true;
    }
    if app
        .members
        .values()
        .any(|m| m.voice.as_ref().map(|v| v.channel.as_str()) == Some(ch.id.as_str()))
    {
        return true;
    }
    if app.store.notify_badges
        && app.room_notify_now(&ch.id).as_deref() != Some("muted")
        && (app.room_has_new(&ch.id) || app.room_mention_count(&ch.id) > 0)
    {
        return true;
    }
    false
}

/// What a channel's line in the left column says of its text: written since you last read it (`fresh`),
/// lines that tag you (`mentions`, the red number), and how that shows.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) struct RoomRowMark {
    pub fresh: bool,
    pub mentions: u32,
    /// The small white bar at the line's left edge (unread channel indicator).
    pub bar: bool,
    pub(super) voice: bool,
}

impl RoomRowMark {
    pub fn lit(&self) -> bool {
        self.fresh || self.mentions > 0
    }

    /// Uniform font weight for BOTH text and voice channels:
    /// grey normal = read, bold white = unread, semibold white = active.
    pub fn name_weight(&self, on: bool) -> FontWeight {
        if self.lit() {
            FontWeight::BOLD
        } else if on {
            FontWeight::SEMIBOLD
        } else {
            FontWeight::NORMAL
        }
    }
}

/// Uniform channel name color for BOTH text and voice channels:
/// green = currently connected voice room, white = active or unread, grey = read.
pub(super) fn room_row_name_color(
    in_voice_here: bool,
    on: bool,
    unread: bool,
    t: ThemeTokens,
) -> gpui::Rgba {
    if in_voice_here {
        t.c(t.green)
    } else if on || unread {
        t.c(t.t1)
    } else {
        t.c(t.t3)
    }
}

/// One rule for every channel's line, voice or text: unread voice-channel chat messages must light the
/// channel row just like text channels; nothing on the active channel or when muted or badges are off,
/// otherwise reuse the existing counters (`room_unread`, `room_mentions`).
pub(super) fn room_row_mark_of(voice: bool, on: bool, muted: bool, badges_on: bool, has_new: bool, mentions: u32) -> RoomRowMark {
    let marks = !on && !muted && badges_on;
    let fresh = marks && has_new;
    let mentions = if marks { mentions } else { 0 };
    RoomRowMark { fresh, mentions, bar: fresh || mentions > 0, voice }
}

pub(super) fn room_row_mark(app: &RooftopApp, ch: &crate::protocol::Channel, on: bool, voice: bool) -> RoomRowMark {
    let muted = app.room_notify_now(&ch.id).as_deref() == Some("muted");
    let reading_chat = !voice && on;
    room_row_mark_of(
        voice,
        reading_chat,
        muted,
        app.store.notify_badges,
        app.room_has_new(&ch.id),
        app.room_mention_count(&ch.id),
    )
}

/// The small white bar of an unread line, on the column's left edge.
pub(super) fn unread_bar(top: gpui::Pixels, t: ThemeTokens) -> gpui::Div {
    div()
        .absolute()
        .left(px(-8.))
        .top(top)
        .w(px(4.))
        .h(px(8.))
        .rounded_r(px(4.))
        .bg(t.c(t.t1))
}

#[allow(clippy::too_many_arguments)]
pub(super) fn render_text_channel_row(
    app: &RooftopApp,
    ch: &crate::protocol::Channel,
    viewing: Option<&str>,
    can_reorder: bool,
    active_channel_drag_id: Option<&str>,
    drag_target: Option<&(String, String, bool)>,
    t: ThemeTokens,
    w: Words,
    cx: &mut Context<RooftopApp>,
) -> gpui::AnyElement {
    let on = viewing == Some(ch.id.as_str());
    let muted = app.room_notify_now(&ch.id).as_deref() == Some("muted");
    let mark = room_row_mark(app, ch, on, false);
    let (fresh, mentions, unread) = (mark.fresh, mark.mentions, mark.lit());
    let row_group = SharedString::from(format!("room-row-{}", ch.id));
    let cid_open = ch.id.clone();
    let cid_more = ch.id.clone();
    let cid_rclick = ch.id.clone();
    let more_rect = new_anchor_slot();
    let more_rect_c = more_rect.clone();
    let room_img = app.resolve_room_image_with_tone(ch);
    let name_color = room_row_name_color(false, on, unread, t);
    let hash_color = if unread { t.c(t.t1) } else if on { t.c(t.t2) } else { t.c(t.t3) };
    let name_weight = mark.name_weight(on);
    let row_label = a11y::room_label(w, &ch.name, 0, false, fresh, mentions);
    let is_being_dragged = active_channel_drag_id == Some(ch.id.as_str());
    let drop_before = drag_target
        .is_some_and(|(k, id, before)| k == "text" && id == &ch.id && *before);
    let drop_after = drag_target
        .is_some_and(|(k, id, before)| k == "text" && id == &ch.id && !*before);
    let cid_move = ch.id.clone();
    let cid_can = ch.id.clone();
    let cid_drop = ch.id.clone();
    let target_cat = ch.category_id.clone();
    let drag_payload = ChannelDrag {
        id: ch.id.clone(),
        name: ch.name.clone(),
    };
    div()
        .id(SharedString::from(format!("room-row-{}", ch.id)))
        .relative()
        .role(gpui::Role::ListItem)
        .aria_label(row_label)
        .aria_selected(on)
        .group(row_group.clone())
        .h(px(36.))
        .pl(px(8.))
        .pr(px(4.))
        .rounded(px(8.))
        .when(on, |el| el.bg(t.c(t.chosen)))
        .when(muted && !is_being_dragged, |el| el.opacity(0.48))
        .when(is_being_dragged, |el| el.opacity(0.42))
        .hover(move |s| if muted { s.bg(t.c(t.s2)).opacity(0.82) } else { s.bg(t.c(t.s2)) })
        .when(mark.bar, |el| el.child(unread_bar(px(12.), t)))
        .flex()
        .items_center()
        .gap(px(8.))
        .cursor_pointer()
        .when(can_reorder, |el| {
            el.on_drag(drag_payload, move |drag, _offset, _window, cx| {
                cx.new(|_| ChannelDragPreview {
                    name: drag.name.clone(),
                    is_text: true,
                    t,
                })
            })
            .on_drag_move::<ChannelDrag>(cx.listener({
                move |this, ev: &gpui::DragMoveEvent<ChannelDrag>, _, cx| {
                    if ev.bounds.contains(&ev.event.position) {
                        let drag = ev.drag(cx);
                        if drag.id != cid_move {
                            let before = ev.event.position.y < ev.bounds.center().y;
                            let next_target = Some(("text".to_string(), cid_move.clone(), before));
                            if this.channel_drag_target != next_target || this.category_drag_target.is_some() {
                                this.channel_drag_target = next_target;
                                this.category_drag_target = None;
                                cx.notify();
                            }
                        }
                    } else if this
                        .channel_drag_target
                        .as_ref()
                        .is_some_and(|(k, id, _)| k == "text" && id == &cid_move)
                    {
                        this.channel_drag_target = None;
                        cx.notify();
                    }
                }
            }))
            .can_drop(move |drag_any, _, _| {
                drag_any
                    .downcast_ref::<ChannelDrag>()
                    .is_some_and(|d| d.id != cid_can)
            })
            .on_drop::<ChannelDrag>(cx.listener(
                move |this, drag: &ChannelDrag, _, cx| {
                    let insert_before = this
                        .channel_drag_target
                        .as_ref()
                        .filter(|(k, id, _)| k == "text" && id == &cid_drop)
                        .map(|(_, _, before)| *before)
                        .unwrap_or(true);
                    this.channel_drag_target = None;
                    this.category_drag_target = None;
                    if drag.id != cid_drop {
                        this.set_channel_category(&drag.id, target_cat.clone());
                        this.reorder_channel_drop("all", &drag.id, &cid_drop, insert_before);
                    }
                    cx.notify();
                },
            ))
        })
        .when(drop_before, |el| {
            el.child(
                div()
                    .absolute()
                    .top(px(-1.))
                    .left(px(6.))
                    .right(px(6.))
                    .h(px(2.))
                    .rounded_full()
                    .bg(t.c(t.accent)),
            )
        })
        .when(drop_after, |el| {
            el.child(
                div()
                    .absolute()
                    .bottom(px(-1.))
                    .left(px(6.))
                    .right(px(6.))
                    .h(px(2.))
                    .rounded_full()
                    .bg(t.c(t.accent)),
            )
        })
        .on_mouse_down(
            MouseButton::Right,
            cx.listener(move |this, ev: &gpui::MouseDownEvent, _, cx| {
                cx.stop_propagation();
                this.open_menu_at(
                    format!("room-{cid_rclick}"),
                    MenuKind::Room(cid_rclick.clone()),
                    ev.position,
                    false,
                );
                cx.notify();
            }),
        )
        .on_click(cx.listener(move |this, _, _, cx| {
            this.peek_room(&cid_open);
            cx.notify();
        }))
        .child(icon("hash", crate::theme::glyph::CHANNEL_TYPE, hash_color))
        .child(
            div()
                .flex_1()
                .min_w_0()
                .flex()
                .items_center()
                .gap(px(5.))
                .when_some(room_img, |row, (im, tone)| {
                    let plate = crate::ui::icon_contrast_plate(tone, t);
                    row.child(
                        div()
                            .flex_shrink_0()
                            .w(px(crate::theme::glyph::CHANNEL_ICON))
                            .h(px(crate::theme::glyph::CHANNEL_ICON))
                            .rounded(px(4.))
                            .overflow_hidden()
                            .when_some(plate, |el, bg_hex| el.bg(rgb(bg_hex)).p(px(1.5)))
                            .child(img(im).size_full().object_fit(if plate.is_some() {
                                gpui::ObjectFit::Contain
                            } else {
                                gpui::ObjectFit::Cover
                            })),
                    )
                })
                .child(
                    div()
                        .flex_1()
                        .min_w_0()
                        .truncate()
                        .text_size(crate::theme::fsz(14.5))
                        .font_weight(name_weight)
                        .text_color(name_color)
                        .child(ch.name.clone()),
                ),
        )
        .when(muted, |row| {
            row.child(icon("bell-off", 12., t.c(t.t3)))
        })
        .when(mentions > 0, |row| {
            row.child(
                count_badge(capped(mentions as usize), t)
                    .text_size(crate::theme::fsz(11.))
                    .font_weight(FontWeight::SEMIBOLD),
            )
        })
        .child(
            div()
                .id(SharedString::from(format!("room-more-{}", ch.id)))
                .role(gpui::Role::Button)
                .aria_label(w.t("Gérer le salon", "Manage room"))
                .relative()
                .w(px(28.))
                .h(px(28.))
                .rounded(px(7.))
                .flex()
                .items_center()
                .justify_center()
                .when(!on, |el| el.invisible().group_hover(row_group.clone(), |s| s.visible()))
                .hover(|s| s.bg(t.c(t.s3)))
                .tooltip(tooltip_pill(w.t("Gérer le salon", "Manage room"), t))
                .on_mouse_down(
                    MouseButton::Left,
                    cx.listener(move |this, ev: &gpui::MouseDownEvent, _, cx| {
                        cx.stop_propagation();
                        this.open_menu_from(
                            format!("room-{cid_more}"),
                            MenuKind::Room(cid_more.clone()),
                            more_rect_c.get(),
                            ev.position,
                            false,
                        );
                        cx.notify();
                    }),
                )
                .on_click(|_, _, cx| cx.stop_propagation())
                .child(track_anchor_bounds(more_rect))
                .child(icon("more", 16., t.c(t.t2))),
        )
        .into_any_element()
}

pub(super) fn is_occupant_streaming(
    voice_screen: Option<bool>,
    is_me: bool,
    in_voice_here: bool,
    local_sharing: bool,
    peer_live_sharing: bool,
) -> bool {
    if is_me && in_voice_here {
        local_sharing
    } else if in_voice_here {
        voice_screen.unwrap_or(false) || peer_live_sharing
    } else {
        voice_screen.unwrap_or(false)
    }
}

/// A voice room's icon in the list: the AFK room shows the speaker struck through, as no one talks there.
pub(super) fn voice_room_icon(is_afk: bool) -> &'static str {
    if is_afk {
        "volume-x"
    } else {
        "volume-2"
    }
}

#[allow(clippy::too_many_arguments)]
pub(super) fn push_voice_channel_rows(
    mut list: gpui::Stateful<gpui::Div>,
    app: &RooftopApp,
    ch: &crate::protocol::Channel,
    viewing: Option<&str>,
    friend_names: &std::collections::HashSet<String>,
    can_reorder: bool,
    active_channel_drag_id: Option<&str>,
    drag_target: Option<&(String, String, bool)>,
    t: ThemeTokens,
    w: Words,
    cx: &mut Context<RooftopApp>,
) -> gpui::Stateful<gpui::Div> {
    let on = viewing == Some(ch.id.as_str());
    let in_voice_here = app.server_voice_here() == Some(ch.id.as_str());
    let muted = app.room_notify_now(&ch.id).as_deref() == Some("muted");
    let mark = room_row_mark(app, ch, on, true);
    let (fresh, mentions, unread) = (mark.fresh, mark.mentions, mark.lit());
    let member_drop_here = app.member_drag_target.as_deref() == Some(ch.id.as_str());
    let mut occupants: Vec<_> = app
        .members
        .values()
        .filter(|m| m.voice.as_ref().map(|v| v.channel.as_str()) == Some(ch.id.as_str()))
        .cloned()
        .collect();
    occupants.sort_by(|a, b| {
        let af = friend_names.contains(&a.name.to_lowercase());
        let bf = friend_names.contains(&b.name.to_lowercase());
        bf.cmp(&af)
            .then_with(|| a.name.to_lowercase().cmp(&b.name.to_lowercase()))
            .then_with(|| a.id.cmp(&b.id))
    });

    let row_group = SharedString::from(format!("room-row-{}", ch.id));
    let cid_open = ch.id.clone();
    let cid_more = ch.id.clone();
    let cid_rclick = ch.id.clone();
    let more_rect = new_anchor_slot();
    let more_rect_c = more_rect.clone();
    let room_img = app.resolve_room_image_with_tone(ch);
    let name_color = room_row_name_color(in_voice_here, on, unread, t);
    let row_label = a11y::room_label(w, &ch.name, occupants.len(), in_voice_here, fresh, mentions);
    let room_timer = app.room_voice_timer_label(ch, occupants.len());
    let is_pinned = app.is_pinned_hub_lobby(ch);
    let is_draggable = can_reorder && !is_pinned;
    let is_being_dragged = active_channel_drag_id == Some(ch.id.as_str());
    let drop_before = drag_target
        .is_some_and(|(k, id, before)| k == "voice" && id == &ch.id && *before);
    let drop_after = drag_target
        .is_some_and(|(k, id, before)| k == "voice" && id == &ch.id && !*before);
    let cid_move = ch.id.clone();
    let cid_can = ch.id.clone();
    let cid_drop = ch.id.clone();
    let target_cat = ch.category_id.clone();
    let drag_payload = ChannelDrag {
        id: ch.id.clone(),
        name: ch.name.clone(),
    };
    list = list.child(
        div()
            .id(SharedString::from(format!("room-row-{}", ch.id)))
            .relative()
            .role(gpui::Role::ListItem)
            .aria_label(row_label)
            .aria_selected(on)
            .group(row_group.clone())
            .min_h(px(36.))
            .pl(px(8.))
            .pr(px(4.))
            .rounded(px(8.))
            .when(on, |el| el.bg(t.c(t.chosen)))
            .when(in_voice_here && !on, |el| el.bg(t.ca(t.green, 0x14)))
            .when(member_drop_here, |el| {
                el.bg(t.ca(t.green, 0x26))
                    .border_1()
                    .border_color(t.c(t.green))
            })
            .when(muted && !on && !is_being_dragged && !in_voice_here, |el| el.opacity(0.48))
            .when(muted && on && !is_being_dragged && !in_voice_here, |el| el.opacity(0.82))
            .when(mark.bar, |el| el.child(unread_bar(px(12.), t)))
            .when(is_being_dragged, |el| el.opacity(0.42))
            .hover(move |s| {
                if muted && !in_voice_here && !is_being_dragged {
                    s.bg(t.c(t.s2)).opacity(0.82)
                } else {
                    s.bg(t.c(t.s2))
                }
            })
            .flex()
            .items_center()
            .gap(px(8.))
            .cursor_pointer()
            .on_drag_move::<MemberDrag>(cx.listener({
                let cid_mm = ch.id.clone();
                let ch_check = ch.clone();
                move |this, ev: &gpui::DragMoveEvent<MemberDrag>, _, cx| {
                    if ev.bounds.contains(&ev.event.position) {
                        let drag = ev.drag(cx);
                        let allowed = drag.from_channel != cid_mm
                            && (drag.is_me
                                || this.members.get(&drag.member_id).is_some_and(|tm| {
                                    let from_ok = this
                                        .channels
                                        .iter()
                                        .find(|c| c.id == drag.from_channel)
                                        .is_none_or(|fc| this.outranks_in(Some(fc), tm));
                                    from_ok && this.outranks_in(Some(&ch_check), tm)
                                }));
                        if allowed {
                            let next = Some(cid_mm.clone());
                            if this.member_drag_target != next {
                                this.member_drag_target = next;
                                cx.notify();
                            }
                        }
                    } else if this.member_drag_target.as_deref() == Some(cid_mm.as_str()) {
                        this.member_drag_target = None;
                        cx.notify();
                    }
                }
            }))
            .can_drop({
                let cid_mc = ch.id.clone();
                let cid_can_c = cid_can.clone();
                move |drag_any, _, _| {
                    drag_any
                        .downcast_ref::<MemberDrag>()
                        .is_some_and(|d| d.from_channel != cid_mc)
                        || (can_reorder
                            && drag_any
                                .downcast_ref::<ChannelDrag>()
                                .is_some_and(|d| d.id != cid_can_c))
                }
            })
            .on_drop::<MemberDrag>(cx.listener({
                let cid_md = ch.id.clone();
                let ch_check = ch.clone();
                move |this, drag: &MemberDrag, _, cx| {
                    this.member_drag_target = None;
                    if drag.from_channel != cid_md {
                        if drag.is_me {
                            this.request_join_voice(&cid_md);
                        } else if this.members.get(&drag.member_id).is_some_and(|tm| {
                            let from_ok = this
                                .channels
                                .iter()
                                .find(|c| c.id == drag.from_channel)
                                .is_none_or(|fc| this.outranks_in(Some(fc), tm));
                            from_ok && this.outranks_in(Some(&ch_check), tm)
                        }) {
                            this.send_server_raw(crate::protocol::ClientMessage::Move {
                                member: drag.member_id.clone(),
                                channel: cid_md.clone(),
                            });
                        }
                    }
                    cx.notify();
                }
            }))
            .when(is_draggable, |el| {
                el.on_drag(drag_payload, move |drag, _offset, _window, cx| {
                    cx.new(|_| ChannelDragPreview {
                        name: drag.name.clone(),
                        is_text: false,
                        t,
                    })
                })
            })
            .when(can_reorder, |el| {
                el.on_drag_move::<ChannelDrag>(cx.listener({
                    move |this, ev: &gpui::DragMoveEvent<ChannelDrag>, _, cx| {
                        if ev.bounds.contains(&ev.event.position) {
                            let drag = ev.drag(cx);
                            if drag.id != cid_move {
                                let before = !is_pinned && ev.event.position.y < ev.bounds.center().y;
                                let next_target = Some(("voice".to_string(), cid_move.clone(), before));
                                if this.channel_drag_target != next_target || this.category_drag_target.is_some() {
                                    this.channel_drag_target = next_target;
                                    this.category_drag_target = None;
                                    cx.notify();
                                }
                            }
                        } else if this
                            .channel_drag_target
                            .as_ref()
                            .is_some_and(|(k, id, _)| k == "voice" && id == &cid_move)
                        {
                            this.channel_drag_target = None;
                            cx.notify();
                        }
                    }
                }))
                .on_drop::<ChannelDrag>(cx.listener(
                    move |this, drag: &ChannelDrag, _, cx| {
                        let insert_before = this
                            .channel_drag_target
                            .as_ref()
                            .filter(|(k, id, _)| k == "voice" && id == &cid_drop)
                            .map(|(_, _, before)| *before)
                            .unwrap_or(!is_pinned);
                        this.channel_drag_target = None;
                        this.category_drag_target = None;
                        if drag.id != cid_drop {
                            this.set_channel_category(&drag.id, target_cat.clone());
                            this.reorder_channel_drop("all", &drag.id, &cid_drop, insert_before);
                        }
                        cx.notify();
                    },
                ))
            })
            .when(drop_before, |el| {
                el.child(
                    div()
                        .absolute()
                        .top(px(-1.))
                        .left(px(6.))
                        .right(px(6.))
                        .h(px(2.))
                        .rounded_full()
                        .bg(t.c(t.accent)),
                )
            })
            .when(drop_after, |el| {
                el.child(
                    div()
                        .absolute()
                        .bottom(px(-1.))
                        .left(px(6.))
                        .right(px(6.))
                        .h(px(2.))
                        .rounded_full()
                        .bg(t.c(t.accent)),
                )
            })
            .on_mouse_down(
                MouseButton::Right,
                cx.listener(move |this, ev: &gpui::MouseDownEvent, _, cx| {
                    cx.stop_propagation();
                    this.open_menu_at(
                        format!("room-{cid_rclick}"),
                        MenuKind::Room(cid_rclick.clone()),
                        ev.position,
                        false,
                    );
                    cx.notify();
                }),
            )
            .on_click(cx.listener(move |this, _, _, cx| {
                if in_voice_here {
                    this.open_active_voice_room();
                } else {
                    this.request_join_voice(&cid_open);
                }
                cx.notify();
            }))
            .child(icon(
                voice_room_icon(app.is_afk_channel(ch)),
                crate::theme::glyph::CHANNEL_TYPE,
                if in_voice_here {
                    t.c(t.green)
                } else if unread {
                    t.c(t.t1)
                } else {
                    t.c(t.t3)
                },
            ))
            .child(
                div()
                    .flex_1()
                    .min_w_0()
                    .flex()
                    .items_center()
                    .gap(px(5.))
                    .when_some(room_img, |row, (im, tone)| {
                        let plate = crate::ui::icon_contrast_plate(tone, t);
                        row.child(
                            div()
                                .flex_shrink_0()
                                .w(px(crate::theme::glyph::CHANNEL_ICON))
                                .h(px(crate::theme::glyph::CHANNEL_ICON))
                                .rounded(px(4.))
                                .overflow_hidden()
                                .when_some(plate, |el, bg_hex| el.bg(rgb(bg_hex)).p(px(1.5)))
                                .child(img(im).size_full().object_fit(if plate.is_some() {
                                    gpui::ObjectFit::Contain
                                } else {
                                    gpui::ObjectFit::Cover
                                })),
                        )
                    })
                    .child(
                        div()
                            .flex_1()
                            .min_w_0()
                            .truncate()
                            .text_size(crate::theme::fsz(14.5))
                            .font_weight(mark.name_weight(on))
                            .text_color(name_color)
                            .child(ch.name.clone()),
                    ),
            )
            .when(muted, |row| {
                row.child(icon("bell-off", 12., t.c(t.t3)))
            })
            .when(mentions > 0, |row| {
                row.child(
                    count_badge(capped(mentions as usize), t)
                        .text_size(crate::theme::fsz(11.))
                        .font_weight(FontWeight::SEMIBOLD),
                )
            })
            .when_some(room_timer, |row, timer| {
                row.child(
                    div()
                        .flex_shrink_0()
                        .text_size(crate::theme::fsz(11.))
                        .font_weight(FontWeight::MEDIUM)
                        .text_color(if in_voice_here {
                            t.c(t.green)
                        } else {
                            t.c(t.t3)
                        })
                        .child(timer),
                )
            })
            .child(
                div()
                    .id(SharedString::from(format!("room-more-{}", ch.id)))
                    .role(gpui::Role::Button)
                    .aria_label(w.t("Gérer le salon", "Manage room"))
                    .relative()
                    .w(px(28.))
                    .h(px(28.))
                    .rounded(px(7.))
                    .flex()
                    .items_center()
                    .justify_center()
                    .when(!on, |el| el.invisible().group_hover(row_group.clone(), |s| s.visible()))
                    .hover(|s| s.bg(t.c(t.s3)))
                    .tooltip(tooltip_pill(w.t("Gérer le salon", "Manage room"), t))
                    .on_mouse_down(
                        MouseButton::Left,
                        cx.listener(move |this, ev: &gpui::MouseDownEvent, _, cx| {
                            cx.stop_propagation();
                            this.open_menu_from(
                                format!("room-{cid_more}"),
                                MenuKind::Room(cid_more.clone()),
                                more_rect_c.get(),
                                ev.position,
                                false,
                            );
                            cx.notify();
                        }),
                    )
                    .on_click(|_, _, cx| cx.stop_propagation())
                    .child(track_anchor_bounds(more_rect))
                    .child(icon("more", 16., t.c(t.t2))),
            ),
    );

    let collapse_limit = if !in_voice_here && !on && occupants.len() > 5 { 4 } else { occupants.len() };
    let hidden_occ = occupants.len().saturating_sub(collapse_limit);
    for m in occupants.into_iter().take(collapse_limit) {
        let av = app.resolve_avatar(m.avatar.as_deref(), false, &m.name);
        let srv_deaf = m.voice.as_ref().is_some_and(|v| v.server_deafened == Some(true));
        let deafened = srv_deaf || m.voice.as_ref().is_some_and(|v| v.deafened);
        let muted = deafened || m.voice.as_ref().is_some_and(|v| v.muted);
        let is_me = app.me.as_deref() == Some(m.id.as_str());
        let speaking = app.is_speaking(&m.id, is_me);
        let streaming = is_occupant_streaming(
            m.voice.as_ref().and_then(|v| v.screen),
            is_me,
            in_voice_here,
            app.sharing_screen,
            in_voice_here && app.live_peers.iter().any(|p| p.id == m.id && p.sharing_screen),
        );
        let mid_l = m.id.clone();
        let cid_l = ch.id.clone();
        let mid_r = m.id.clone();
        let cid_r = ch.id.clone();
        let mid_h = m.id.clone();
        let cid_h = ch.id.clone();
        let name_h = m.name.clone();
        let can_drag_member = is_me || app.outranks_in(Some(ch), &m);
        let member_drag = MemberDrag {
            member_id: m.id.clone(),
            from_channel: ch.id.clone(),
            name: m.name.clone(),
            is_me,
        };
        let occ_rect = new_anchor_slot();
        let occ_rect_c = occ_rect.clone();
        let occ_rect_h = occ_rect.clone();
        let mut occ_label = m.name.clone();
        if muted {
            occ_label.push_str(", ");
            occ_label.push_str(w.t("micro coupé", "muted"));
        }
        if streaming {
            occ_label.push_str(", ");
            occ_label.push_str(w.t("en direct", "live"));
        }
        list = list.child(
            div()
                .id(SharedString::from(format!("room-occ-{}-{}", ch.id, m.id)))
                .relative()
                .role(gpui::Role::ListItem)
                .aria_label(occ_label)
                .h(px(30.))
                .pl(px(28.))
                .pr(px(6.))
                .rounded(px(7.))
                .hover(|s| s.bg(t.c(t.s2)))
                .flex()
                .items_center()
                .gap(px(7.))
                .cursor_pointer()
                .when(streaming, |el| {
                    el.on_hover(cx.listener(move |this, hovered: &bool, _, cx| {
                        if *hovered {
                            this.show_live_preview(
                                cid_h.clone(),
                                mid_h.clone(),
                                name_h.clone(),
                                occ_rect_h.get(),
                            );
                        } else if this
                            .hovered_live_preview
                            .as_ref()
                            .is_some_and(|p| p.channel_id == cid_h && p.member_id == mid_h)
                        {
                            this.schedule_hide_live_preview(cx);
                        }
                        cx.notify();
                    }))
                })
                .when(can_drag_member, |el| {
                    el.on_drag(member_drag, move |drag, _offset, _window, cx| {
                        cx.new(|_| MemberDragPreview {
                            name: drag.name.clone(),
                            t,
                        })
                    })
                })
                .on_drag_move::<MemberDrag>(cx.listener({
                    let cid_om = ch.id.clone();
                    let ch_check = ch.clone();
                    move |this, ev: &gpui::DragMoveEvent<MemberDrag>, _, cx| {
                        if ev.bounds.contains(&ev.event.position) {
                            let drag = ev.drag(cx);
                            let allowed = drag.from_channel != cid_om
                                && (drag.is_me
                                    || this.members.get(&drag.member_id).is_some_and(|tm| {
                                        let from_ok = this
                                            .channels
                                            .iter()
                                            .find(|c| c.id == drag.from_channel)
                                            .is_none_or(|fc| this.outranks_in(Some(fc), tm));
                                        from_ok && this.outranks_in(Some(&ch_check), tm)
                                    }));
                            if allowed {
                                let next = Some(cid_om.clone());
                                if this.member_drag_target != next {
                                    this.member_drag_target = next;
                                    cx.notify();
                                }
                            }
                        }
                    }
                }))
                .can_drop({
                    let cid_oc = ch.id.clone();
                    move |drag_any, _, _| {
                        drag_any
                            .downcast_ref::<MemberDrag>()
                            .is_some_and(|d| d.from_channel != cid_oc)
                    }
                })
                .on_drop::<MemberDrag>(cx.listener({
                    let cid_od = ch.id.clone();
                    let ch_check = ch.clone();
                    move |this, drag: &MemberDrag, _, cx| {
                        this.member_drag_target = None;
                        if drag.from_channel != cid_od {
                            if drag.is_me {
                                this.request_join_voice(&cid_od);
                            } else if this.members.get(&drag.member_id).is_some_and(|tm| {
                                let from_ok = this
                                    .channels
                                    .iter()
                                    .find(|c| c.id == drag.from_channel)
                                    .is_none_or(|fc| this.outranks_in(Some(fc), tm));
                                from_ok && this.outranks_in(Some(&ch_check), tm)
                            }) {
                                this.send_server_raw(crate::protocol::ClientMessage::Move {
                                    member: drag.member_id.clone(),
                                    channel: cid_od.clone(),
                                });
                            }
                        }
                        cx.notify();
                    }
                }))
                .on_click(cx.listener(move |this, ev: &gpui::ClickEvent, _, cx| {
                    cx.stop_propagation();
                    this.open_menu_from(
                        format!("member-{mid_l}"),
                        MenuKind::Member { member_id: mid_l.clone(), channel_id: cid_l.clone() },
                        occ_rect_c.get(),
                        ev.position(),
                        false,
                    );
                    cx.notify();
                }))
                .on_mouse_down(
                    MouseButton::Right,
                    cx.listener(move |this, ev: &gpui::MouseDownEvent, _, cx| {
                        cx.stop_propagation();
                        this.open_menu_at(
                            format!("member-{mid_r}"),
                            MenuKind::Member { member_id: mid_r.clone(), channel_id: cid_r.clone() },
                            ev.position,
                            false,
                        );
                        cx.notify();
                    }),
                )
                .child(track_anchor_bounds(occ_rect))
                .child(
                    div()
                        .w(px(22.))
                        .h(px(22.))
                        .flex_shrink_0()
                        .rounded_full()
                        .overflow_hidden()
                        .bg(t.c(t.s3))
                        .when(speaking, |el| el.border_2().border_color(t.c(t.green)))
                        .when_some(av, |el, im| el.child(img(im).size_full().rounded_full())),
                )
                .child(
                    div()
                        .flex_1()
                        .min_w_0()
                        .truncate()
                        .text_size(crate::theme::fsz(13.5))
                        .font_weight(if is_me { FontWeight::SEMIBOLD } else { FontWeight::MEDIUM })
                        .text_color(t.c(t.t1))
                        .child(m.name.clone()),
                )
                .when(muted && !srv_deaf, |row| row.child(icon("mic-off", 12., t.c(t.red_hi))))
                .when(deafened && !srv_deaf, |row| row.child(icon("headphone-off", 12., t.c(t.red_hi))))
                .when(srv_deaf, |row| {
                    row.child(
                        div()
                            .w(px(18.))
                            .h(px(18.))
                            .rounded_full()
                            .bg(t.c(t.red))
                            .flex()
                            .items_center()
                            .justify_center()
                            .child(icon("headphone-off", 11., rgb(0xFFFFFF))),
                    )
                })
                .when(streaming, |row| {
                    row.child(
                        div()
                            .flex_shrink_0()
                            .px(px(4.))
                            .py(px(2.))
                            .rounded(px(4.))
                            .bg(t.c(t.red))
                            .text_size(crate::theme::fsz(8.5))
                            .font_weight(FontWeight::EXTRA_BOLD)
                            .text_color(rgb(0xFFFFFF))
                            .child("LIVE"),
                    )
                }),
        );
    }
    if hidden_occ > 0 {
        let cid_more_occ = ch.id.clone();
        list = list.child(
            div()
                .id(SharedString::from(format!("room-occ-more-{}", ch.id)))
                .h(px(22.))
                .pl(px(30.))
                .pr(px(8.))
                .rounded(px(6.))
                .hover(|s| s.bg(t.c(t.s2)))
                .flex()
                .items_center()
                .cursor_pointer()
                .text_size(crate::theme::fsz(11.))
                .font_weight(FontWeight::MEDIUM)
                .text_color(t.c(t.t3))
                .on_click(cx.listener(move |this, _, _, cx| {
                    this.peek_room(&cid_more_occ);
                    cx.notify();
                }))
                .child(format!("+{} {}", hidden_occ, w.t("en vocal", "in voice"))),
        );
    }
    list
}
