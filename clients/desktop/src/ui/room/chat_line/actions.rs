//! A line's reactions and the actions shown on hover.
use super::*;
use crate::ui::pieces::button::icon_button;

/// The reactions under a line, ours lit, and the « + » that adds one.
pub(in super::super) fn message_reactions(
    app: &RooftopApp,
    m: &UnifiedMsg,
    t: ThemeTokens,
    is_dm: bool,
    dm_bubble_max_w: f32,
    target_id: &String,
    my_id_for_rx: &Option<String>,
    mid: u64,
    cx: &mut Context<RooftopApp>,
) -> Option<AnyElement> {
    if !m.reactions.is_empty() {
        let mut rrow = div()
            .id(SharedString::from(format!("rx-row-{mid}")))
            .w_full()
            .min_w_0()
            .when(is_dm, |d| d.max_w(px(dm_bubble_max_w)))
            .flex()
            .flex_wrap()
            .items_center()
            .when(is_dm && m.is_mine, |d| d.justify_end())
            .gap(px(5.))
            .pt(px(4.))
            .pb(px(3.));
        for r in &m.reactions {
            let em = r.emoji.clone();
            let custom_img = if !is_dm {
                crate::protocol::custom_emoji_token_name(&r.emoji)
                    .and_then(|name| app.custom_emoji_by_name(name).map(|ce| ce.file_id.clone()))
                    .and_then(|fid| app.custom_emoji_image(&fid))
            } else {
                None
            };
            let mine = my_id_for_rx
                .as_deref()
                .map(|id| r.by.iter().any(|b| b == id))
                .unwrap_or(false);
            let t_rx = target_id.clone();
            let reactor_names: Vec<String> = r
                .by
                .iter()
                .map(|uid| {
                    if my_id_for_rx.as_deref() == Some(uid.as_str()) {
                        let prof = app.active_profile_for(is_dm);
                        if !prof.name.trim().is_empty() {
                            return prof.name;
                        }
                    }
                    if is_dm {
                        app.home_person_name(uid)
                    } else {
                        app.members
                            .get(uid)
                            .map(|mem| mem.name.clone())
                            .unwrap_or_else(|| "?".to_string())
                    }
                })
                .collect();
            let rx_tooltip = if reactor_names.len() <= 6 {
                reactor_names.join(", ")
            } else {
                format!(
                    "{} +{}",
                    reactor_names[..6].join(", "),
                    reactor_names.len() - 6
                )
            };
            let glyph_el: AnyElement = if let Some(im) = custom_img {
                div()
                    .w(crate::theme::fsz(16.)) // design-ok: matches Unicode reaction glyph slot
                    .h(crate::theme::fsz(18.)) // design-ok: matches Unicode reaction line_height
                    .flex()
                    .items_center()
                    .justify_center()
                    .child(
                        img(im)
                            .w(crate::theme::fsz(15.)) // design-ok: scales reaction icon with font_scale
                            .h(crate::theme::fsz(15.)) // design-ok: scales reaction icon with font_scale
                            .object_fit(ObjectFit::Contain),
                    )
                    .into_any_element()
            } else {
                div()
                    .font(crate::theme::rooftop_emoji_font())
                    .text_size(crate::theme::fsz(14.))
                    .line_height(crate::theme::fsz(18.))
                    .child(r.emoji.clone())
                    .into_any_element()
            };
            rrow = rrow.child(
                div()
                    .id(SharedString::from(format!("rx-{mid}-{em}")))
                    .min_h(crate::theme::fsz(26.)) // design-ok: scales reaction pill with font_scale
                    .py(px(2.))
                    .px(px(8.))
                    .rounded_full()
                    .bg(if mine { t.ca(t.accent, 0x2C) } else { t.c(t.s2) })
                    .border_1()
                    .border_color(if mine { t.c(t.accent) } else { t.c(t.border) })
                    .hover(|s| s.border_color(t.c(t.accent_soft)))
                    .flex()
                    .items_center()
                    .gap(px(4.))
                    .cursor_pointer()
                    .tooltip(tooltip_pill(rx_tooltip, t))
                    .on_click(cx.listener(move |this, _, _, cx| {
                        cx.stop_propagation();
                        if is_dm {
                            this.react_dm(&t_rx, mid, &em);
                        } else {
                            this.react_room(mid, &em);
                        }
                        cx.notify();
                    }))
                    .child(glyph_el)
                    .child(
                        div()
                            .text_size(crate::theme::fsz(12.))
                            .line_height(crate::theme::fsz(16.))
                            .font_weight(FontWeight::SEMIBOLD)
                            .text_color(if mine { t.c(t.t1) } else { t.c(t.t2) })
                            .child(r.by.len().to_string()),
                    ),
            );
        }
        let t_add = target_id.clone();
        rrow = rrow.child(
            div()
                .id(SharedString::from(format!("rx-add-{mid}")))
                .min_w(crate::theme::fsz(26.)) // design-ok: scales reaction add button with font_scale
                .min_h(crate::theme::fsz(26.)) // design-ok: scales reaction add button with font_scale
                .px(px(6.))
                .py(px(2.))
                .rounded_full()
                .bg(t.c(t.s2))
                .border_1()
                .border_color(t.c(t.border))
                .hover(|s| s.border_color(t.c(t.s4)))
                .flex()
                .items_center()
                .justify_center()
                .cursor_pointer()
                .on_click(cx.listener(move |this, ev: &gpui::ClickEvent, _, cx| {
                    cx.stop_propagation();
                    this.react_target = Some((is_dm, t_add.clone(), mid));
                    this.open_picker_board_at(&At::Main, BoardTab::Emoji, Some(ev.position()), cx);
                }))
                .child(icon("smile-plus", 13., t.c(t.t3))),
        );
        Some(rrow.into_any_element())
    } else {
        None
    }
}

/// Hover leave grace window (ms) so moving the pointer slightly off a message row while reaching
/// for its floating action toolbar never flickers or drops hover.
const MSG_HOVER_LEAVE_GRACE_MS: u64 = 140;

/// Defers prepaint/paint of a floating message toolbar above sibling chat list rows while
/// preserving the enclosing scroll container's clip mask so the toolbar never bleeds over
/// the header or composer and never loses hit-testing to the next compact line below.
struct ClippedDeferred {
    child: Option<AnyElement>,
}

impl ClippedDeferred {
    fn new(child: impl IntoElement) -> Self {
        Self {
            child: Some(child.into_any_element()),
        }
    }
}

impl gpui::Element for ClippedDeferred {
    type RequestLayoutState = ();
    type PrepaintState = ();

    fn id(&self) -> Option<gpui::ElementId> {
        None
    }

    fn source_location(&self) -> Option<&'static core::panic::Location<'static>> {
        None
    }

    fn request_layout(
        &mut self,
        _id: Option<&gpui::GlobalElementId>,
        _inspector_id: Option<&gpui::InspectorElementId>,
        window: &mut gpui::Window,
        cx: &mut gpui::App,
    ) -> (gpui::LayoutId, ()) {
        let layout_id = self.child.as_mut().unwrap().request_layout(window, cx);
        (layout_id, ())
    }

    fn prepaint(
        &mut self,
        _id: Option<&gpui::GlobalElementId>,
        _inspector_id: Option<&gpui::InspectorElementId>,
        _bounds: gpui::Bounds<gpui::Pixels>,
        _request_layout: &mut (),
        window: &mut gpui::Window,
        _cx: &mut gpui::App,
    ) {
        let child = self.child.take().unwrap();
        let offset = window.element_offset();
        let mask = window.content_mask();
        window.defer_draw(child, offset, crate::ui::overlay_layer::z::INLINE_HOVER, Some(mask));
    }

    fn paint(
        &mut self,
        _id: Option<&gpui::GlobalElementId>,
        _inspector_id: Option<&gpui::InspectorElementId>,
        _bounds: gpui::Bounds<gpui::Pixels>,
        _request_layout: &mut (),
        _prepaint: &mut (),
        _window: &mut gpui::Window,
        _cx: &mut gpui::App,
    ) {
    }
}

impl gpui::IntoElement for ClippedDeferred {
    type Element = Self;

    fn into_element(self) -> Self::Element {
        self
    }
}

impl RooftopApp {
    /// Immediately clears message hover ownership and cancels any pending leave timer.
    pub(in crate::ui) fn clear_hovered_msg(&mut self) {
        if self.hovered_msg.is_some()
            || self.hovered_msg_row_active
            || self.hovered_msg_bridge_active
            || self.hovered_msg_bar_active
        {
            self.hovered_msg = None;
            self.hovered_msg_row_active = false;
            self.hovered_msg_bridge_active = false;
            self.hovered_msg_bar_active = false;
            self.hovered_msg_seq = self.hovered_msg_seq.wrapping_add(1);
        }
    }

    /// Updates single-owner message hover state when the pointer enters or leaves a message row.
    pub(in crate::ui) fn set_msg_row_hovered(
        &mut self,
        scope: String,
        msg_id: u64,
        hovered: bool,
        cx: &mut Context<Self>,
    ) {
        if hovered {
            if self.overlays().suppresses_background_hover() {
                if self.hovered_msg.is_some() {
                    self.clear_hovered_msg();
                    cx.notify();
                }
                return;
            }
            let same = self
                .hovered_msg
                .as_ref()
                .is_some_and(|(k, id)| k == &scope && *id == msg_id);
            self.hovered_msg_seq = self.hovered_msg_seq.wrapping_add(1);
            self.hovered_msg_row_active = true;
            if !same {
                self.hovered_msg_bridge_active = false;
                self.hovered_msg_bar_active = false;
                self.hovered_msg = Some((scope, msg_id));
                cx.notify();
            } else {
                // Re-entering the row guarantees stale flags from a previously unmounted bar cannot linger.
                self.hovered_msg_bridge_active = false;
                self.hovered_msg_bar_active = false;
            }
        } else if self
            .hovered_msg
            .as_ref()
            .is_some_and(|(k, id)| k == &scope && *id == msg_id)
        {
            self.hovered_msg_row_active = false;
            if !self.hovered_msg_bridge_active && !self.hovered_msg_bar_active {
                self.schedule_clear_hovered_msg(cx);
            }
        }
    }

    /// Tracks pointer presence over the 6 px wide-DM hover bridge between a bubble and its toolbar.
    pub(in crate::ui) fn set_msg_bridge_hovered(
        &mut self,
        scope: String,
        msg_id: u64,
        hovered: bool,
        cx: &mut Context<Self>,
    ) {
        if !self
            .hovered_msg
            .as_ref()
            .is_some_and(|(k, id)| k == &scope && *id == msg_id)
        {
            return;
        }
        if hovered {
            if self.overlays().suppresses_background_hover() {
                self.clear_hovered_msg();
                cx.notify();
                return;
            }
            self.hovered_msg_seq = self.hovered_msg_seq.wrapping_add(1);
            self.hovered_msg_bridge_active = true;
        } else {
            self.hovered_msg_bridge_active = false;
            if !self.hovered_msg_row_active && !self.hovered_msg_bar_active {
                self.schedule_clear_hovered_msg(cx);
            }
        }
    }

    /// Keeps the floating message action toolbar alive while the pointer interacts with its buttons,
    /// and schedules clean teardown once row, bridge, and bar are all left.
    pub(in crate::ui) fn set_msg_bar_hovered(
        &mut self,
        scope: String,
        msg_id: u64,
        hovered: bool,
        cx: &mut Context<Self>,
    ) {
        if !self
            .hovered_msg
            .as_ref()
            .is_some_and(|(k, id)| k == &scope && *id == msg_id)
        {
            return;
        }
        if hovered {
            if self.overlays().suppresses_background_hover() {
                self.clear_hovered_msg();
                cx.notify();
                return;
            }
            self.hovered_msg_seq = self.hovered_msg_seq.wrapping_add(1);
            self.hovered_msg_bar_active = true;
        } else {
            self.hovered_msg_bar_active = false;
            if !self.hovered_msg_row_active && !self.hovered_msg_bridge_active {
                self.schedule_clear_hovered_msg(cx);
            }
        }
    }

    /// Activates message actions for assistive technologies (screen readers / keyboard activation)
    /// without requiring pointer hover.
    pub(in crate::ui) fn activate_msg_actions_a11y(
        &mut self,
        scope: String,
        msg_id: u64,
        cx: &mut Context<Self>,
    ) {
        if self.overlays().suppresses_background_hover() {
            return;
        }
        self.hovered_msg_seq = self.hovered_msg_seq.wrapping_add(1);
        self.hovered_msg = Some((scope, msg_id));
        self.hovered_msg_row_active = true;
        self.hovered_msg_bridge_active = false;
        self.hovered_msg_bar_active = false;
        cx.notify();
    }

    fn schedule_clear_hovered_msg(&mut self, cx: &mut Context<Self>) {
        self.hovered_msg_seq = self.hovered_msg_seq.wrapping_add(1);
        let seq = self.hovered_msg_seq;
        cx.spawn(async move |this, cx| {
            cx.background_executor()
                .timer(std::time::Duration::from_millis(MSG_HOVER_LEAVE_GRACE_MS))
                .await;
            let _ = this.update(cx, |app, cx| {
                if app.hovered_msg_seq == seq
                    && !app.hovered_msg_row_active
                    && !app.hovered_msg_bridge_active
                    && !app.hovered_msg_bar_active
                    && app.hovered_msg.is_some()
                {
                    app.hovered_msg = None;
                    cx.notify();
                }
            });
        })
        .detach();
    }
}

/// The actions that show over a line under the pointer: react, answer, thread, edit, more.
#[allow(clippy::too_many_arguments)]
pub(in super::super) fn message_hover_actions(
    app: &RooftopApp,
    m: &UnifiedMsg,
    t: ThemeTokens,
    w: Words,
    is_dm: bool,
    dm_bubble_max_w: f32,
    text_channel_id: &String,
    may_delete_others: bool,
    may_edit_mine: bool,
    editing_id: Option<u64>,
    mid: u64,
    more_target: String,
    rep_name: String,
    rep_snip: String,
    rep_ping: Option<bool>,
    hover_scope: String,
    react_target_id: String,
    quick_reacts: &[String],
    at: &At,
    cx: &mut Context<RooftopApp>,
) -> AnyElement {
    // Mounted strictly on the single hovered message row (`app.hovered_msg`), deferred above sibling
    // rows within the chat scroll clip mask so adjacent compact lines never steal hit-testing.
    // `.block_mouse_except_scroll()` blocks clicks/hover behind the bar while keeping wheel scroll smooth.
    // In a bubble the whole bar would cover the line, and the picture one means to open: answer, react and edit stay,
    // the rest is in « … ».
    let narrow = matches!(at, At::Dock(_));
    let quick_reacts = if narrow { &[] } else { quick_reacts };
    let dm_beside_bubble = is_dm && dm_bubble_max_w >= 540.0;
    let dm_inline_hover = is_dm && !dm_beside_bubble;
    let bar_scope = hover_scope.clone();
    let mut bar = div()
        .id(SharedString::from(format!("mact-wrap-{mid}")))
        .role(gpui::Role::Toolbar)
        .aria_label(format!("Message actions {mid}"))
        .block_mouse_except_scroll()
        .on_hover(cx.listener(move |this, hovered: &bool, _, cx| {
            this.set_msg_bar_hovered(bar_scope.clone(), mid, *hovered, cx);
        }))
        .when(!dm_beside_bubble, |d| {
            d.absolute()
                .when(!is_dm, |d| d.top(px(2.)).right(px(6.)))
                .when(dm_inline_hover && m.is_mine, |d| {
                    d.top(px(2.)).left(px(6.))
                })
                .when(dm_inline_hover && !m.is_mine, |d| {
                    d.top(px(2.)).right(px(6.))
                })
        })
        .px(px(4.))
        .py(px(3.))
        .rounded(px(9.))
        .bg(t.ca(t.s2, 0xF5))
        .border_1()
        .border_color(t.hairline_strong())
        .shadow(t.floating_shadow())
        .flex()
        .items_center()
        .gap(px(3.));

    for (qidx, qem) in quick_reacts.iter().enumerate() {
        let q_target = react_target_id.clone();
        let q_em = qem.clone();
        let q_tip = if matches!(app.store.lang, crate::i18n::Lang::Fr) {
            format!("Réagir avec {qem}")
        } else {
            format!("React with {qem}")
        };
        let glyph_el: AnyElement = if let Some(cn) = crate::protocol::custom_emoji_token_name(qem)
            && let Some(ce) = app.custom_emojis.iter().find(|c| c.name == cn)
            && let Some(im) = app.custom_emoji_image(&ce.file_id)
        {
            img(im)
                .w(crate::theme::fsz(16.)) // design-ok: matches Unicode quick-react emoji size
                .h(crate::theme::fsz(16.)) // design-ok: matches Unicode quick-react emoji size
                .object_fit(ObjectFit::Contain)
                .into_any_element()
        } else {
            div()
                .font(crate::theme::rooftop_emoji_font())
                .text_size(crate::theme::fsz(15.))
                .child(qem.clone())
                .into_any_element()
        };
        bar = bar.child(
            div()
                .id(SharedString::from(format!("mact-qr-{mid}-{qidx}")))
                .w(px(28.))
                .h(px(28.))
                .rounded(px(7.))
                .hover(|s| s.bg(t.c(t.s3)))
                .transitions(motion::tr_btn)
                .flex()
                .items_center()
                .justify_center()
                .cursor_pointer()
                .tip_button(q_tip, t)
                .on_click(cx.listener(move |this, _, _, cx| {
                    cx.stop_propagation();
                    this.bump_recent_emoji(&q_em);
                    if is_dm {
                        this.react_dm(&q_target, mid, &q_em);
                    } else {
                        this.react_room(mid, &q_em);
                    }
                    this.clear_hovered_msg();
                    cx.notify();
                }))
                .child(glyph_el),
        );
    }

    if !narrow {
        bar = bar.child(div().w(px(1.)).h(px(18.)).mx(px(1.)).bg(t.hairline()));
    }

    let bar = bar
        .child({
            let at = at.clone();
            icon_button(SharedString::from(format!("mact-rep-{mid}")), 28., icon("reply", 15., t.c(t.t2)), t.c(t.s3))
                .transitions(motion::tr_btn)
                .tip_button(w.t("Répondre", "Reply"), t)
                .on_click(cx.listener(move |this, _, _, cx| {
                    cx.stop_propagation();
                    this.start_reply(&at, (mid, rep_name.clone(), rep_snip.clone()), rep_ping);
                    cx.notify();
                }))
        })
        .child(
            icon_button(SharedString::from(format!("mact-react-{mid}")), 28., icon("smile-plus", 15., t.c(t.t2)), t.c(t.s3))
                .transitions(motion::tr_btn)
                .tip_button(w.t("Réagir", "Add reaction"), t)
                .on_click(cx.listener(move |this, ev: &gpui::ClickEvent, _, cx| {
                    cx.stop_propagation();
                    this.clear_hovered_msg();
                    this.react_target = Some((is_dm, react_target_id.clone(), mid));
                    this.open_picker_board_at(&At::Main, BoardTab::Emoji, Some(ev.position()), cx);
                })),
        )
        .when(
            !narrow
                && !m.text.trim().is_empty()
                && !m.wizz
                && m.sound.is_none()
                && !m.call_event
                && editing_id != Some(mid),
            |bar| {
                let copy_key = format!("msg-{mid}");
                let is_copied = app
                    .copied_code_key
                    .as_ref()
                    .is_some_and(|(k, at)| k == &copy_key && at.elapsed().as_millis() < 1650);
                let copy_text = m.text.clone();
                let copy_key_click = copy_key.clone();
                bar.child(
                    icon_button(SharedString::from(format!("mact-copy-{mid}")), 22., icon(if is_copied { "check" } else { "copy" }, 15., if is_copied { t.c(t.green) } else { t.c(t.t2) }), t.c(t.s3))
                        .rounded(px(6.))
                        .when(is_copied, |d| d.bg(t.ca(t.green, 0x26)))
                        .transitions(motion::tr_btn)
                        .tip_button(
                            if is_copied {
                                w.t("Copié", "Copied")
                            } else {
                                w.t("Copier le message", "Copy message")
                            },
                            t,
                        )
                        .on_click(cx.listener(move |this, _, _, cx| {
                            cx.stop_propagation();
                            let to_copy = this
                                .msg_selection_includes(mid)
                                .then(|| this.selected_msg_text())
                                .flatten()
                                .unwrap_or_else(|| copy_text.clone());
                            cx.write_to_clipboard(gpui::ClipboardItem::new_string(to_copy));
                            this.push_toast(Words::new(this.store.lang).copied());
                            this.flash_copied(copy_key_click.clone(), cx);
                        })),
                )
            },
        )
        .when(
            app.translate_available()
                && !m.text.trim().is_empty()
                && !m.wizz
                && m.sound.is_none()
                && !m.call_event
                && editing_id != Some(mid)
                && is_gif_url(&m.text).is_none()
                && !is_jumbo_emoji(&m.text),
            |bar| {
                let tr_target_ch = text_channel_id.clone();
                let tr_raw = m.text.clone();
                let tr_key = RooftopApp::translate_msg_key(is_dm, text_channel_id, mid);
                let tr_lang = app.translate_target_lang();
                let already_shown = app
                    .translated_msgs
                    .get(&tr_key)
                    .is_some_and(|e| {
                        e.source_text == m.text
                            && e.target == tr_lang
                            && !e.same_language
                            && !e.show_original
                    });
                bar.child(
                    icon_button(SharedString::from(format!("mact-tr-{mid}")), 22., icon("globe", 15., if already_shown { t.c(t.accent_soft) } else { t.c(t.t2) }), t.c(t.s3))
                        .rounded(px(6.))
                        .when(already_shown, |d| d.bg(t.ca(t.accent, 0x26)))
                        .transitions(motion::tr_btn)
                        .tip_button(
                            if already_shown {
                                w.t("Voir l'original", "Show original")
                            } else {
                                w.t("Traduire", "Translate")
                            },
                            t,
                        )
                        .on_click(cx.listener(move |this, _, _, cx| {
                            cx.stop_propagation();
                            if already_shown {
                                this.toggle_msg_original(&tr_key);
                            } else {
                                this.request_translate_message(
                                    is_dm,
                                    &tr_target_ch,
                                    mid,
                                    tr_raw.clone(),
                                    true,
                                );
                            }
                            cx.notify();
                        })),
                )
            },
        )
        .child({
            let more_rect = new_anchor_slot();
            let more_rect_c = more_rect.clone();
            div()
                .id(SharedString::from(format!("mact-more-{mid}")))
                .relative()
                .w(px(28.))
                .h(px(28.))
                .rounded(px(7.))
                .hover(|s| s.bg(t.c(t.s3)))
                .transitions(motion::tr_btn)
                .flex()
                .items_center()
                .justify_center()
                .cursor_pointer()
                .tooltip(tooltip_pill(w.t("Plus d'actions", "More actions"), t))
                .on_mouse_down(
                    MouseButton::Left,
                    cx.listener(move |this, ev: &gpui::MouseDownEvent, _, cx| {
                        cx.stop_propagation();
                        this.open_menu_from(
                            format!("msg-{mid}"),
                            MenuKind::Message {
                                is_dm,
                                target: more_target.clone(),
                                msg_id: mid,
                                file_id: None,
                            },
                            more_rect_c.get(),
                            ev.position,
                            false,
                        );
                        cx.notify();
                    }),
                )
                .child(track_anchor_bounds(more_rect))
                .child(icon("more", 15., t.c(t.t2)))
        })
        .when(m.is_mine && may_edit_mine && !m.wizz && m.sound.is_none() && !m.call_event && editing_id != Some(mid), |bar| {
            let edit_target = text_channel_id.clone();
            let edit_text = m.text.clone();
            let edit_at = at.clone();
            bar.child(
                icon_button(SharedString::from(format!("mact-edit-{mid}")), 22., icon("pencil", 15., t.c(t.t2)), t.c(t.s3))
                    .rounded(px(6.))
                    .transitions(motion::tr_btn)
                    .tip_button(w.t("Modifier", "Edit"), t)
                    .on_click(cx.listener(move |this, _, _, cx| {
                        cx.stop_propagation();
                        this.start_msg_edit(&edit_at, is_dm, edit_target.clone(), mid, &edit_text, cx);
                        cx.notify();
                    })),
            )
        })
        .when(!narrow && (m.is_mine || may_delete_others), |bar| {
            let del_target = text_channel_id.clone();
            bar.child(
                icon_button(SharedString::from(format!("mact-del-{mid}")), 22., icon("trash-2", 15., t.c(t.t2)), t.ca(t.red, 0x26))
                    .rounded(px(6.))
                    .transitions(motion::tr_btn)
                    .tip_button(
                        w.t("Supprimer", "Delete"),
                        t,
                    )
                    .on_click(cx.listener(move |this, _, _, cx| {
                        cx.stop_propagation();
                        this.delete_with_undo(is_dm, del_target.clone(), mid);
                        cx.notify();
                    })),
            )
        });

    if dm_beside_bubble {
        let bridge_scope = hover_scope;
        ClippedDeferred::new(
            div()
                .id(SharedString::from(format!("mact-bridge-{mid}")))
                .absolute()
                .top(px(2.))
                .when(m.is_mine, |d| d.right(gpui::relative(1.0)).pr(px(6.)))
                .when(!m.is_mine, |d| d.left(gpui::relative(1.0)).pl(px(6.)))
                .on_hover(cx.listener(move |this, hovered: &bool, _, cx| {
                    this.set_msg_bridge_hovered(bridge_scope.clone(), mid, *hovered, cx);
                }))
                .child(bar),
        )
        .into_any_element()
    } else {
        ClippedDeferred::new(bar).into_any_element()
    }
}
