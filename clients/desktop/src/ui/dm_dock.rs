//! Private messages without leaving where one is: a round bubble with the friend's photo in the bottom right corner,
//! one per conversation written in or opened, in place of the message card. A bubble opens a small window (two at
//! most, the oldest folds back into its bubble); closing a window takes its bubble away; the pile of bubbles never
//! grows past the window, it scrolls. The same rules as the site and the phones (src/app/chat/dm-dock-state.ts).

use crate::ui::*;
use crate::ui::a11y::TipButton;
use gpui::{AnyElement, Div, Stateful, relative};
use crate::ui::pieces::badge::{capped, count_badge};
use crate::ui::pieces::button::icon_button;

/// Windows open at once, at most.
pub const DM_WINDOWS_MAX: usize = 2;
const WINDOW_W: f32 = 340.;
const WINDOW_H: f32 = 460.;
const BUBBLE: f32 = 52.;
/// How long the first line of what arrived stays beside the pile.
pub const DM_TIP_SECS: u64 = 4;

/// The bubbles and the windows, as data.
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct DmDock {
    /// The conversations with a bubble, the newest last (nearest the corner).
    pub bubbles: Vec<String>,
    /// The conversations open in a window, the oldest first.
    pub open: Vec<String>,
}

impl DmDock {
    /// A message arrives: its bubble comes nearest the corner. Nothing opens by itself; an open window stays put.
    pub fn arrive(&mut self, id: &str) {
        if self.open.iter().any(|o| o == id) || self.bubbles.last().is_some_and(|b| b == id) {
            return;
        }
        self.bubbles.retain(|b| b != id);
        self.bubbles.push(id.to_string());
    }

    /// A bubble opens its window; past `max`, the oldest window goes back into its bubble. The folded ones come back.
    pub fn open(&mut self, id: &str, max: usize) -> Vec<String> {
        if !self.bubbles.iter().any(|b| b == id) {
            self.bubbles.push(id.to_string());
        }
        self.open.retain(|o| o != id);
        self.open.push(id.to_string());
        let keep = max.max(1);
        let over = self.open.len().saturating_sub(keep);
        self.open.drain(..over).collect()
    }

    /// A window folded back into its bubble.
    pub fn reduce(&mut self, id: &str) {
        self.open.retain(|o| o != id);
    }

    /// A window closed: its bubble goes with it.
    pub fn close(&mut self, id: &str) {
        self.open.retain(|o| o != id);
        self.bubbles.retain(|b| b != id);
    }

    pub fn is_open(&self, id: &str) -> bool {
        self.open.iter().any(|o| o == id)
    }
}

impl RooftopApp {
    fn dm_dock_name(&self, id: &str) -> String {
        if let Some(g) = self.dm_groups.iter().find(|g| g.id == id) {
            return g.display_name(self.home_me.as_deref().unwrap_or(""));
        }
        self.friends.iter().find(|f| f.id == id).map(|f| f.name.clone()).unwrap_or_else(|| "?".into())
    }

    fn dm_dock_unread(&self, id: &str) -> u32 {
        self.friends
            .iter()
            .find(|f| f.id == id)
            .map(|f| f.unread)
            .or_else(|| self.dm_groups.iter().find(|g| g.id == id).map(|g| g.unread))
            .unwrap_or(0)
    }

    fn dm_dock_photo(&self, id: &str) -> crate::assets::ResolvedAvatar {
        let name = self.dm_dock_name(id);
        if let Some(g) = self.dm_groups.iter().find(|g| g.id == id) {
            return self.resolve_avatar_state(g.icon.as_deref(), None, true, &name);
        }
        let avatar = self.friends.iter().find(|f| f.id == id).and_then(|f| f.avatar.clone());
        self.resolve_avatar_state(avatar.as_deref(), None, true, &name)
    }

    /// Nothing of the bubbles stays: signed out, or another account in.
    pub fn dm_dock_forget_all(&mut self) {
        self.dm_dock = DmDock::default();
        self.dm_dock_tip = None;
        self.dm_dock_inputs.clear();
        self.dm_dock_input_views.clear();
        self.dm_dock_replies.clear();
        if self.dm_dock_emoji_target.take().is_some()
            && matches!(self.active_modal, Some(ModalKind::PickerBoard(_)))
        {
            self.active_modal = None;
            self.picker_anchor = None;
            self.emoji_active_cat = None;
        }
        self.dm_dock_scrolls.clear();
        self.dm_dock_pinned.clear();
        self.dm_dock_scroll_max.clear();
        self.dm_dock_loaded.clear();
        if matches!(
            self.msg_selection.as_ref().map(|s| s.scope),
            Some(MsgSelectionScope::DmDock(_))
        ) {
            self.msg_selection = None;
        }
    }

    /// Connected (again): another account finds none of the bubbles; the open windows' lines are reloaded before
    /// anything in them is marked read (what came while away stays unread until it is shown).
    pub fn dm_dock_welcome(&mut self, me: &str) {
        if self.dm_dock_account.as_deref() != Some(me) {
            self.dm_dock_forget_all();
            self.dm_dock_account = Some(me.to_string());
        }
        self.dm_dock_loaded.clear();
        if self.last_window_focused {
            let open_ids = self.dm_dock.open.clone();
            for id in open_ids {
                self.send_dm_history(id, None);
            }
        }
    }

    /// The app back in front: its open windows are read, those not reloaded since the connection came back are
    /// reloaded instead (the server reads them as it sends them, and they show then).
    pub fn dm_dock_back_in_front(&mut self) {
        let open_ids = self.dm_dock.open.clone();
        for id in open_ids {
            if self.dm_dock_loaded.contains(&id) {
                let _ = self.home_cmd_tx.send(HomeCommand::MarkRead(id));
            } else {
                self.send_dm_history(id, None);
            }
        }
    }

    /// A private message came while its conversation is not on screen: its bubble, and its first line for a moment.
    pub fn dm_dock_arrive(&mut self, id: &str, preview: String, quiet: bool) {
        // Signed out, what was on its way for the account gone makes no bubble.
        if self.home_me.is_none() {
            return;
        }
        if self.dm_dock.is_open(id) {
            // Its window shows it, but read only when the app is in front: away, it stays unread.
            if self.last_window_focused && self.dm_dock_loaded.contains(id) {
                let _ = self.home_cmd_tx.send(HomeCommand::MarkRead(id.to_string()));
            }
            if self.dm_dock_pinned.contains(id)
                && let Some(s) = self.dm_dock_scrolls.get(id)
            {
                s.scroll_to_bottom();
            }
            return;
        }
        self.dm_dock.arrive(id);
        self.dm_dock_tip = (!quiet).then(|| (id.to_string(), preview, Instant::now() + Duration::from_secs(DM_TIP_SECS)));
        self.dm_dock_pile.scroll_to_bottom();
    }

    /// A bubble opens its window: its lines asked for and read, its line to write ready.
    pub fn dm_dock_open(&mut self, id: &str, cx: &mut Context<Self>) {
        for folded in self.dm_dock.open(id, DM_WINDOWS_MAX) {
            self.dm_dock_forget_view(&folded);
        }
        if self.dm_dock_tip.as_ref().is_some_and(|t| t.0 == id) {
            self.dm_dock_tip = None;
        }
        let input = self
            .dm_dock_inputs
            .entry(id.to_string())
            .or_insert_with(|| cx.new(|cx| EditableTextState::new(StringStorage::default(), cx)))
            .clone();
        let slot_idx = self.dm_dock.open.iter().position(|w| w == id).unwrap_or(0);
        let (scroll_id, field_id): (&'static str, &'static str) = if slot_idx == 0 {
            ("dm-dock-say-scroll-0", "dm-dock-say-0")
        } else {
            ("dm-dock-say-scroll-1", "dm-dock-say-1")
        };
        self.dm_dock_input_views.entry(id.to_string()).or_insert_with(|| {
            let inp = input.clone();
            cx.new(|cx| super::ChatInputView::new_for_dm_dock(inp, scroll_id, field_id, cx))
        });
        let scroll = self.dm_dock_scrolls.entry(id.to_string()).or_insert_with(gpui::ScrollHandle::new);
        self.dm_dock_pinned.insert(id.to_string());
        self.dm_dock_scroll_max.remove(id);
        scroll.scroll_to_bottom();
        self.send_dm_history(id.to_string(), None);
        let _ = self.home_cmd_tx.send(HomeCommand::MarkRead(id.to_string()));
        self.audio_shared.push_telemetry("feat_dm_bubble", "bubble_open".to_string());
    }

    fn dm_dock_forget_view(&mut self, id: &str) {
        self.dm_dock_inputs.remove(id);
        self.dm_dock_input_views.remove(id);
        self.dm_dock_replies.remove(id);
        if self.dm_dock_emoji_target.as_deref() == Some(id) {
            self.dm_dock_emoji_target = None;
            if matches!(self.active_modal, Some(ModalKind::PickerBoard(_))) {
                self.active_modal = None;
                self.picker_anchor = None;
                self.emoji_active_cat = None;
            }
        }
        self.dm_dock_scrolls.remove(id);
        self.dm_dock_pinned.remove(id);
        self.dm_dock_scroll_max.remove(id);
        let scope = MsgSelectionScope::DmDock(dm_dock_scope_id(id));
        if self.msg_selection.as_ref().is_some_and(|s| s.scope == scope) {
            self.msg_selection = None;
        }
    }

    pub fn dm_dock_reduce(&mut self, id: &str) {
        self.dm_dock.reduce(id);
        self.dm_dock_forget_view(id);
    }

    pub fn dm_dock_close(&mut self, id: &str) {
        self.dm_dock.close(id);
        self.dm_dock_forget_view(id);
        if self.dm_dock_tip.as_ref().is_some_and(|t| t.0 == id) {
            self.dm_dock_tip = None;
        }
    }

    /// The window grows into Messages: the conversation opens there, its bubble goes.
    pub fn dm_dock_grow(&mut self, id: &str) {
        self.audio_shared.push_telemetry("feat_dm_bubble", "bubble_grow".to_string());
        self.dm_dock_close(id);
        self.open_dm(id);
    }

    /// Enter in a window's line: its words go by way of the outbox, as in Messages.
    pub fn dm_dock_send_focused(&mut self, window: &Window, cx: &mut Context<Self>) -> bool {
        let Some((id, input)) = self
            .dm_dock_inputs
            .iter()
            .find(|(_, input)| input.focus_handle(cx).is_focused(window))
            .map(|(id, input)| (id.clone(), input.clone()))
        else {
            return false;
        };
        self.dm_dock_send(&id, &input, cx);
        true
    }

    /// Open Rooftop's Emoji Picker targeting a floating minichat window's input.
    pub fn open_dm_dock_emoji_picker(
        &mut self,
        id: &str,
        anchor: Option<gpui::Point<gpui::Pixels>>,
        cx: &mut Context<Self>,
    ) {
        self.react_target = None;
        self.open_picker_board_at(BoardTab::Emoji, anchor, cx);
        self.dm_dock_emoji_target = Some(id.to_string());
    }

    fn dm_dock_send(&mut self, id: &str, input: &Entity<EditableTextState>, cx: &mut Context<Self>) {
        let text = input.read(cx).as_str().trim().to_string();
        if text.is_empty() {
            return;
        }
        input.update(cx, |s, cx| {
            s.emplace("", cx);
            s.move_to(0, cx);
        });
        if let Some(view) = self.dm_dock_input_views.get(id).cloned() {
            view.update(cx, |v, cx| v.reset_scroll(cx));
        }
        let reply_id = self.dm_dock_replies.remove(id).map(|(rid, _, _)| rid);
        self.queue_say(true, id, &text, reply_id, false, None);
        self.audio_shared.push_telemetry("feat_dm_bubble", "bubble_send".to_string());
        self.dm_dock_pinned.insert(id.to_string());
        if let Some(s) = self.dm_dock_scrolls.get(id) {
            s.scroll_to_bottom();
        }
    }
}

fn face(resolved: crate::assets::ResolvedAvatar, name: &str, size: f32, t: ThemeTokens) -> AnyElement {
    let initial = name
        .chars()
        .next()
        .unwrap_or('?')
        .to_uppercase()
        .to_string();
    chrome::Avatar::user(resolved, size)
        .borderless()
        .fallback_initial(initial, t.c(t.s3), t.c(t.t1))
        .render(t)
}

fn badge(n: u32, t: ThemeTokens) -> Div {
    // Two concentric pills so GPUI never bleeds or slices border strokes across the unread badge.
    div()
        .absolute()
        .top(px(-4.))
        .right(px(-4.))
        .rounded_full()
        .bg(t.c(t.s0))
        .p(px(2.))
        .flex()
        .items_center()
        .justify_center()
        .child(
            count_badge(capped(n as usize), t),
        )
}

/// Bottom offset of the DM dock so bubbles and whisper previews clear the bottom chat composer
/// on text channels and DMs instead of covering composer buttons.
pub fn dm_dock_bottom_px(app: &RooftopApp) -> f32 {
    let has_bottom_composer = match &app.active_view {
        ActiveView::Dm { .. } => true,
        ActiveView::Room { channel_id, .. } => app
            .channels
            .iter()
            .any(|c| c.id == *channel_id && c.kind == "text"),
        _ => false,
    };
    if has_bottom_composer && app.dm_dock_right == 0. {
        88.
    } else {
        42.
    }
}

fn head_button(id: String, ico: &'static str, label: &'static str, t: ThemeTokens) -> Stateful<Div> {
    icon_button(SharedString::from(id), 26., icon(ico, 14., t.c(t.t2)), t.c(t.s3))
        .rounded(px(6.))
        .tip_button(label, t)
}

fn render_window(app: &mut RooftopApp, id: &str, slot: usize, a11y_on: bool, t: ThemeTokens, cx: &mut Context<RooftopApp>) -> AnyElement {
    let w = Words::new(app.store.lang);
    let name = app.dm_dock_name(id);
    let friend_opt = app.friends.iter().find(|f| f.id == id);
    let is_official = friend_opt.is_some_and(|f| f.official);
    let is_team = !is_official && friend_opt.is_some_and(|f| f.rooftop_team);
    let head_av: AnyElement = if is_official {
        chrome::render_official_avatar(28., t)
    } else {
        face(app.dm_dock_photo(id), &name, 28., t).into_any_element()
    };
    let head = div()
        .flex_none()
        .flex()
        .items_center()
        .gap(px(8.))
        .px(px(10.))
        .py(px(8.))
        .border_b_1()
        .border_color(t.hairline())
        .child(head_av)
        .child(
            div()
                .flex_1()
                .min_w_0()
                .flex()
                .items_center()
                .gap(px(5.))
                .child(
                    div()
                        .min_w_0()
                        .truncate()
                        .text_size(crate::theme::fsz(14.))
                        .font_weight(FontWeight::SEMIBOLD)
                        .text_color(t.c(t.t1))
                        .child(name.clone()),
                )
                .when(is_official, |el| {
                    el.child(
                        chrome::render_official_badge(w, t)
                            .id(SharedString::from(format!("dm-dock-official-badge-{slot}")))
                            .role(gpui::Role::Label)
                            .aria_label(w.t(
                                "Compte officiel Rooftop vérifié",
                                "Verified official Rooftop account",
                            )),
                    )
                })
                .when(is_team, |el| {
                    el.child(
                        chrome::render_team_badge(w, t)
                            .id(SharedString::from(format!("dm-dock-team-badge-{slot}")))
                            .role(gpui::Role::Label)
                            .aria_label(w.t(
                                "Membre vérifié de l'équipe Rooftop",
                                "Verified Rooftop team member",
                            )),
                    )
                }),
        )
        .child({
            let id = id.to_string();
            head_button(format!("dm-dock-grow-{slot}"), "maximize-2", w.t("Ouvrir dans Messages", "Open in Messages"), t)
                .on_click(cx.listener(move |this, _, _, cx| {
                    this.dm_dock_grow(&id);
                    cx.notify();
                }))
        })
        .child({
            let id = id.to_string();
            head_button(format!("dm-dock-fold-{slot}"), "minus", w.t("Réduire", "Minimize"), t).on_click(cx.listener(
                move |this, _, _, cx| {
                    this.dm_dock_reduce(&id);
                    cx.notify();
                },
            ))
        })
        .child({
            let id = id.to_string();
            head_button(format!("dm-dock-close-{slot}"), "x", w.t("Fermer", "Close"), t).on_click(cx.listener(
                move |this, _, _, cx| {
                    this.dm_dock_close(&id);
                    cx.notify();
                },
            ))
        });
    let dock_scroll = app.dm_dock_scrolls.get(id).cloned();
    let wheel_id = id.to_string();
    let mut lines = div()
        .id(SharedString::from(format!("dm-dock-lines-{slot}")))
        .size_full()
        .overflow_y_scroll()
        .pl(px(10.))
        .pr(px(14.))
        .py(px(10.))
        .on_scroll_wheel(cx.listener(move |this, ev: &gpui::ScrollWheelEvent, window, _| {
            let delta_y = f32::from(ev.delta.pixel_delta(window.line_height()).y);
            if delta_y > 0.0 {
                this.dm_dock_pinned.remove(&wheel_id);
            } else if delta_y < 0.0
                && let Some(s) = this.dm_dock_scrolls.get(&wheel_id)
            {
                let max_y = f32::from(s.max_offset().y).max(0.0);
                let scroll_top = (-f32::from(s.offset().y)).max(0.0);
                if (max_y - scroll_top) + delta_y <= 24.0 {
                    this.dm_dock_pinned.insert(wheel_id.clone());
                }
            }
        }));
    if let Some(ref scroll) = dock_scroll {
        lines = lines.track_scroll(scroll);
    }
    let stack = crate::ui::room::render_dm_dock_thread(app, id, slot, WINDOW_W - 68., a11y_on, t, cx);
    lines = lines.child(stack);
    let show_wizz = !app.is_self_guest() && !is_official;
    let wizz_key = format!("dm:{id}");
    let wizz_cd = app.wizz_cooldown_secs(&wizz_key);
    let wizz_block = if crate::home::is_group_id(id) {
        None
    } else {
        app.dm_wizz_blocked_reason(id)
    };
    let wizz_disabled = wizz_cd.is_some() || wizz_block.is_some();
    let wizz_tip: String = match (wizz_block, wizz_cd) {
        (Some("offline"), _) => w.t("Hors ligne, impossible d'envoyer un wizz", "Offline, can't send a nudge").to_string(),
        (Some("busy"), _) => w.t("Ne pas déranger, impossible d'envoyer un wizz", "Do not disturb, can't send a nudge").to_string(),
        (_, Some(secs)) => format!("{} ({secs} s)", w.t("Envoyer un wizz", "Send a nudge")),
        _ => w.t("Envoyer un wizz", "Send a nudge").to_string(),
    };
    let placeholder = match app.store.lang {
        Lang::Fr => format!("Écrire à {name}"),
        Lang::En => format!("Message {name}"),
    };
    let dock_input_view = app.dm_dock_input_views.get(id).cloned();
    if let Some(ref view) = dock_input_view {
        view.update(cx, |v, cx| {
            v.sync(
                &placeholder,
                app.store.font_scale(),
                false,
                false,
                true,
                t.c(t.t1),
                t.c(t.t3),
                t.ca(t.accent, 0x55),
                cx,
            );
        });
    }
    let foot = div()
        .flex_none()
        .flex()
        .items_end()
        .gap(px(4.))
        .px(px(8.))
        .pt(px(8.))
        .pb(px(10.))
        .border_t_1()
        .border_color(t.hairline())
        .when_some(app.dm_dock_inputs.get(id), |e, input| {
            let input_send = input.clone();
            let send_id = id.to_string();
            let emoji_id = id.to_string();
            let wizz_id = id.to_string();
            let field_wrap = div()
                .flex_1()
                .min_w_0()
                .rounded(px(10.))
                .bg(t.c(t.input_well))
                .border_1()
                .border_color(t.hairline_strong())
                .overflow_hidden();
            let field_el = if let Some(view) = dock_input_view.clone() {
                field_wrap.child(view)
            } else {
                let field_id: &'static str = if slot == 0 { "dm-dock-say-0" } else { "dm-dock-say-1" };
                field_wrap.child(
                    styled_text_input(field_id, input.downgrade(), "", t.c(t.input_well), gpui::rgba(0), t.c(t.t1), t.c(t.t3))
                        .placeholder(placeholder.clone())
                        .py(px(8.)),
                )
            };
            e.child(field_el)
            .child(
                icon_button(SharedString::from(format!("dm-dock-emoji-{slot}")), 28., icon("smile", 14., t.c(t.t2)), t.c(t.s3))
                    .flex_none()
                    .tip_button(w.t("Émojis", "Emojis"), t)
                    .on_click(cx.listener(move |this, ev: &gpui::ClickEvent, _, cx| {
                        this.open_dm_dock_emoji_picker(&emoji_id, Some(ev.position()), cx);
                        cx.notify();
                    })),
            )
            .when(show_wizz, |row| {
                row.child(
                    div()
                        .id(SharedString::from(format!("dm-dock-wizz-{slot}")))
                        .flex_none()
                        .size(px(28.))
                        .rounded(px(7.))
                        .flex()
                        .items_center()
                        .justify_center()
                        .when(wizz_disabled, |d| d.opacity(0.42).cursor_default())
                        .when(!wizz_disabled, |d| {
                            let wizz_key_t = wizz_key.clone();
                            d.cursor_pointer()
                                .hover(|s| s.bg(t.c(t.s3)))
                                .on_click(cx.listener(move |this, _, _, cx| {
                                    this.send_wizz(&wizz_id, true);
                                    cx.notify();
                                    let key = wizz_key_t.clone();
                                    cx.spawn(async move |this, cx| {
                                        for _ in 0..11 {
                                            cx.background_executor()
                                                .timer(Duration::from_secs(1))
                                                .await;
                                            let done = this
                                                .update(cx, |this, cx| {
                                                    cx.notify();
                                                    this.wizz_cooldown_secs(&key).is_none()
                                                })
                                                .unwrap_or(true);
                                            if done {
                                                break;
                                            }
                                        }
                                    })
                                    .detach();
                                }))
                        })
                        .tip_button(wizz_tip, t)
                        .child(icon("zap", 14., if wizz_disabled { t.c(t.t3) } else { t.c(t.amber) })),
                )
            })
            .child(
                icon_button(SharedString::from(format!("dm-dock-send-{slot}")), 28., icon("send", 14., t.c(t.t2)), t.c(t.s3))
                    .flex_none()
                    .tip_button(w.t("Envoyer", "Send"), t)
                    .on_click(cx.listener(move |this, _, _, cx| {
                        this.dm_dock_send(&send_id, &input_send, cx);
                        cx.notify();
                    })),
            )
        });
    let dock_scroll_key: &'static str = match slot {
        0 => "dm-dock-0",
        1 => "dm-dock-1",
        2 => "dm-dock-2",
        3 => "dm-dock-3",
        4 => "dm-dock-4",
        _ => "dm-dock-other",
    };
    let lines_wrap = div()
        .relative()
        .flex_1()
        .min_h_0()
        .w_full()
        .child(lines)
        .when_some(dock_scroll, |el, scroll| {
            el.child(crate::ui::scrollbar::overlay_scrollbar_always(
                dock_scroll_key,
                scroll,
                t,
                app,
                cx.entity().downgrade(),
            ))
        });
    let reply_bar = app.dm_dock_replies.get(id).cloned().map(|(_, rep_name, rep_snip)| {
        let cancel_id = id.to_string();
        div()
            .flex_none()
            .flex()
            .items_center()
            .gap(px(6.))
            .px(px(10.))
            .py(px(5.))
            .border_t_1()
            .border_color(t.hairline())
            .bg(t.c(t.s2))
            .child(icon("reply", 12., t.c(t.accent_soft)))
            .child(
                div()
                    .flex_1()
                    .min_w_0()
                    .truncate()
                    .text_size(crate::theme::fsz(11.5))
                    .text_color(t.c(t.t2))
                    .child(format!(
                        "{} {rep_name}{}",
                        w.t("Réponse à", "Replying to"),
                        if rep_snip.is_empty() { String::new() } else { format!(" · {rep_snip}") }
                    )),
            )
            .child(
                icon_button(
                    SharedString::from(format!("dm-dock-reply-x-{slot}")),
                    20.,
                    icon("x", 11., t.c(t.t3)),
                    t.c(t.s3),
                )
                .rounded(px(6.))
                .tip_button(w.t("Annuler la réponse", "Cancel reply"), t)
                .on_click(cx.listener(move |this, _, _, cx| {
                    this.dm_dock_replies.remove(&cancel_id);
                    cx.notify();
                })),
            )
    });
    div()
        .id(SharedString::from(format!("dm-dock-win-{slot}")))
        .relative()
        .role(gpui::Role::Dialog)
        .aria_label(format!("{} {name}", w.t("Conversation avec", "Conversation with")))
        .w(px(WINDOW_W))
        .h(px(WINDOW_H))
        .max_h(relative(1.))
        .flex_none()
        .flex()
        .flex_col()
        .overflow_hidden()
        .rounded(px(14.))
        .bg(t.c(t.s1))
        .border_1()
        .border_color(t.hairline())
        .shadow_lg()
        .occlude()
        .on_hover(cx.listener({
            let dock_scope = format!("dm-dock-{id}");
            move |this, hovered: &bool, _, cx| {
                if *hovered
                    && this
                        .hovered_msg
                        .as_ref()
                        .is_some_and(|(k, _)| k != &dock_scope)
                {
                    this.clear_hovered_msg();
                    cx.notify();
                }
            }
        }))
        .child(head)
        .child(lines_wrap)
        .when_some(reply_bar, |el, bar| el.child(bar))
        .child(foot)
        .child(menu::track_overlay_cutout(
            app.overlay_cutouts.clone(),
            14.0,
        ))
        .into_any_element()
}

/// The dock: the windows, the newest first line, the pile. Nothing when no conversation has a bubble.
pub fn render_dm_dock(app: &mut RooftopApp, a11y_on: bool, t: ThemeTokens, cx: &mut Context<RooftopApp>) -> Option<AnyElement> {
    if app.dm_dock.bubbles.is_empty() || app.home_me.is_none() || app.active_view == ActiveView::Door {
        return None;
    }
    let w = Words::new(app.store.lang);
    let mut pile = div()
        .id("dm-dock-pile")
        .role(gpui::Role::List)
        .aria_label(w.t("Bulles des messages privés", "Private message bubbles"))
        .flex_none()
        .max_h(relative(1.))
        .overflow_y_scroll()
        .track_scroll(&app.dm_dock_pile)
        .p(px(6.))
        .flex()
        .flex_col()
        .gap(px(10.));
    for (i, id) in app.dm_dock.bubbles.iter().enumerate() {
        let name = app.dm_dock_name(id);
        let open = app.dm_dock.is_open(id);
        let unread = app.dm_dock_unread(id);
        let is_official = app.friends.iter().any(|f| f.id == *id && f.official);
        let bubble_presence = (!is_official)
            .then(|| app.friends.iter().find(|f| f.id == *id).map(|f| app.presence_for_friend(f)))
            .flatten()
            .filter(|p| p.online);
        let id_click = id.clone();
        let id_close = id.clone();
        let bubble_grp = SharedString::from(format!("dm-dock-bubble-grp-{i}"));
        let bubble_face: AnyElement = if is_official {
            chrome::render_official_avatar(BUBBLE - 4., t)
        } else {
            face(app.dm_dock_photo(id), &name, BUBBLE - 4., t).into_any_element()
        };
        let avatar_ring = div()
            .size_full()
            .rounded_full()
            .overflow_hidden()
            .border_2()
            .border_color(if open { t.c(t.accent) } else { t.c(t.s0) })
            .shadow_lg()
            .child(bubble_face);
        pile = pile.child(
            div()
                .id(("dm-dock-bubble", i))
                .group(bubble_grp.clone())
                .role(gpui::Role::Button)
                .aria_label(format!("{} {name}", w.t("Bulle de", "Bubble of")))
                .tooltip(tooltip_pill(name.clone(), t))
                .relative()
                .flex_none()
                .size(px(BUBBLE))
                .cursor_pointer()
                // A press on the bubble stops here: never pass through to the member listed under it.
                .block_mouse_except_scroll()
                .child(avatar_ring)
                .when_some(bubble_presence, |e, p| {
                    e.child(
                        chrome::render_presence_dot(p.status, 11., t.c(t.s0), false, t)
                            .absolute()
                            .bottom(px(0.))
                            .right(px(0.)),
                    )
                })
                .when(unread > 0, |e| {
                    e.child(badge(unread, t).child(menu::track_overlay_cutout(
                        app.overlay_cutouts.clone(),
                        11.0,
                    )))
                })
                .child(menu::track_overlay_cutout(
                    app.overlay_cutouts.clone(),
                    BUBBLE * 0.5,
                ))
                .child(
                    div()
                        .id(("dm-dock-bubble-x", i))
                        .role(gpui::Role::Button)
                        .aria_label(format!("{} {name}", w.t("Fermer la bulle de", "Close bubble of")))
                        .absolute()
                        .top(px(-4.))
                        .left(px(-4.))
                        .size(px(20.))
                        .rounded_full()
                        .bg(t.c(t.s2))
                        .border_1()
                        .border_color(t.hairline_strong())
                        .flex()
                        .items_center()
                        .justify_center()
                        .cursor_pointer()
                        .opacity(0.0)
                        .group_hover(bubble_grp, |s| s.opacity(1.0))
                        .hover(|s| s.bg(t.c(t.red)).opacity(1.0))
                        .on_mouse_down(MouseButton::Left, |_, _, cx| cx.stop_propagation())
                        .on_click(cx.listener(move |this, _, _, cx| {
                            cx.stop_propagation();
                            this.dm_dock_close(&id_close);
                            cx.notify();
                        }))
                        .child(icon("x", 11., t.c(t.t1))),
                )
                .on_click(cx.listener(move |this, _, window, cx| {
                    if this.dm_dock.is_open(&id_click) {
                        this.dm_dock_reduce(&id_click);
                    } else {
                        this.dm_dock_open(&id_click, cx);
                        if let Some(input) = this.dm_dock_inputs.get(&id_click) {
                            window.focus(&input.focus_handle(cx), cx);
                        }
                    }
                    cx.notify();
                })),
        );
    }
    let tip = app.dm_dock_tip.as_ref().filter(|(id, _, _)| !app.dm_dock.is_open(id)).map(|(id, text, _)| {
        let id_click = id.clone();
        div()
            .id("dm-dock-tip")
            .relative()
            .role(gpui::Role::Status)
            .aria_label(format!("{} {}", w.t("Aperçu du message de", "Message preview from"), app.dm_dock_name(id)))
            .flex_none()
            .max_w(px(268.))
            .mb(px(6.))
            .px(px(12.))
            .py(px(9.))
            .rounded_tl(px(14.))
            .rounded_tr(px(14.))
            .rounded_bl(px(14.))
            .rounded_br(px(4.))
            .bg(t.c(t.s2))
            .border_1()
            .border_color(t.hairline_strong())
            .shadow(t.floating_shadow())
            .occlude()
            .cursor_pointer()
            .flex()
            .items_start()
            .gap(px(8.))
            .child(
                div()
                    .flex_1()
                    .min_w_0()
                    .flex()
                    .flex_col()
                    .gap(px(2.))
                    .child(
                        div()
                            .truncate()
                            .text_size(crate::theme::fsz(13.))
                            .font_weight(FontWeight::SEMIBOLD)
                            .text_color(t.c(t.t1))
                            .child(app.dm_dock_name(id)),
                    )
                    .child(
                        div()
                            .truncate()
                            .text_size(crate::theme::fsz(12.5))
                            .text_color(t.c(t.t2))
                            .child(text.clone()),
                    ),
            )
            .child(
                icon_button("dm-dock-tip-close", 20., icon("x", 12., t.c(t.t3)), t.c(t.s3))
                    .role(gpui::Role::Button)
                    .aria_label(w.t("Fermer", "Close"))
                    .flex_shrink_0()
                    .rounded(px(6.))
                    .on_mouse_down(MouseButton::Left, |_, _, cx| cx.stop_propagation())
                    .on_click(cx.listener(|this, _, _, cx| {
                        cx.stop_propagation();
                        this.dm_dock_tip = None;
                        cx.notify();
                    })),
            )
            .on_click(cx.listener(move |this, _, _, cx| {
                this.dm_dock_open(&id_click, cx);
                cx.notify();
            }))
            .child(menu::track_overlay_cutout(
                app.overlay_cutouts.clone(),
                14.0,
            ))
    });
    let open_ids = app.dm_dock.open.clone();
    let mut windows = div().flex().items_end().gap(px(12.)).h_full().min_w_0();
    for (slot, id) in open_ids.iter().enumerate() {
        windows = windows.child(render_window(app, id, slot, a11y_on, t, cx));
    }
    Some(
        div()
            .id("dm-dock")
            .absolute()
            .top(px(60.))
            .bottom(px(dm_dock_bottom_px(app)))
            .right(px(16. + app.dm_dock_right))
            .flex()
            .items_end()
            .gap(px(12.))
            .when(!app.dm_dock.open.is_empty(), |e| e.child(windows))
            .when_some(tip, |e, tip| e.child(tip))
            .child(pile)
            .into_any_element(),
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_message_gives_its_conversation_one_bubble_the_newest_nearest_the_corner() {
        let mut dock = DmDock::default();
        for id in ["ludus", "patrick", "ludus"] {
            dock.arrive(id);
        }
        assert_eq!(dock.bubbles, ["patrick", "ludus"]);
        assert!(dock.open.is_empty(), "nothing opens by itself");
        dock.open("patrick", DM_WINDOWS_MAX);
        let before = dock.clone();
        dock.arrive("patrick");
        assert_eq!(dock, before, "an open window keeps its place");
    }

    #[test]
    fn two_windows_at_most_the_third_folds_the_oldest() {
        let mut dock = DmDock::default();
        let mut folded = Vec::new();
        for id in ["a", "b", "c"] {
            dock.arrive(id);
            folded.extend(dock.open(id, DM_WINDOWS_MAX));
        }
        assert_eq!(dock.open, ["b", "c"]);
        assert_eq!(folded, ["a"]);
        assert_eq!(dock.bubbles, ["a", "b", "c"], "the folded one keeps its bubble");
        dock.open("b", DM_WINDOWS_MAX);
        assert_eq!(dock.open, ["c", "b"]);
    }

    #[test]
    fn closing_a_window_takes_its_bubble_folding_keeps_it() {
        let mut dock = DmDock::default();
        dock.open("a", DM_WINDOWS_MAX);
        dock.open("b", DM_WINDOWS_MAX);
        dock.reduce("a");
        assert_eq!(dock.bubbles, ["a", "b"]);
        assert_eq!(dock.open, ["b"]);
        dock.close("b");
        assert_eq!(dock.bubbles, ["a"]);
        assert!(dock.open.is_empty());
    }
}
