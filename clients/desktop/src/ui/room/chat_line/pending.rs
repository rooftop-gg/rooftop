//! One of our messages the server has not written yet (`outbox.rs`, `docs/sending.md`): there at once, its files
//! shown from this computer, its state under it. A tap on a file sends it again, a refused one is taken off.
use super::*;
use crate::outbox::{LineState, OutFile, Pending};
use crate::ui::friendly_upload_error;

fn state_words(one: &Pending, w: Words) -> &'static str {
    match one.state {
        LineState::Sending => w.t("Envoi…", "Sending…"),
        LineState::Offline => w.t("En attente de connexion", "Waiting for connection"),
        LineState::Ours => w.t("Souci de notre côté, ça partira tout seul", "Problem on our side, it will send by itself"),
        LineState::NotSent | LineState::Refused => w.t("Pas envoyé", "Not sent"),
    }
}

/// Its state in full, for the line and for a screen reader.
fn state_said(one: &Pending, w: Words) -> String {
    let refused = one.files.iter().find_map(|file| Some((file, file.refused.as_deref()?)));
    match refused {
        Some((file, why)) => format!("{}, {}", file.name, friendly_upload_error(why, w)),
        None if one.state == LineState::Sending && !one.files.is_empty() && one.percent() < 100 => {
            format!("{} {} %", state_words(one, w), one.percent())
        }
        None => state_words(one, w).to_string(),
    }
}

/// Tells a screen reader, once each time, that a message on screen changed its state.
#[derive(Debug, Default)]
pub struct OutboxAnnouncer {
    seen: Vec<(String, LineState)>,
    said: u64,
    current: Option<String>,
}

impl OutboxAnnouncer {
    pub(in crate::ui) fn update(&mut self, pending: &[Pending], w: Words) -> Option<(u64, String)> {
        for one in pending {
            // What is there when one opens the conversation is read with its line.
            let was = self.seen.iter().find(|(nonce, _)| *nonce == one.nonce).map(|(_, state)| *state);
            if was.is_some_and(|was| was != one.state) {
                self.said += 1;
                self.current = Some(match one.state {
                    LineState::Refused => state_said(one, w),
                    _ => state_words(one, w).to_string(),
                });
            }
        }
        self.seen = pending.iter().map(|one| (one.nonce.clone(), one.state)).collect();
        if pending.is_empty() {
            self.current = None;
        }
        // Counted down from the top: message ids, which the other announcer uses, count up.
        self.current.clone().map(|line| (u64::MAX - self.said, line))
    }
}

/// Who a line of a room is from, when the one above is not already ours.
pub(in super::super) struct PendingHead {
    name: String,
    color: gpui::Rgba,
    avatar: crate::assets::ResolvedAvatar,
}

pub(in super::super) fn pending_head(
    app: &RooftopApp,
    pending: &[Pending],
    pi: usize,
    lines: &[UnifiedMsg],
    t: ThemeTokens,
) -> Option<PendingHead> {
    let name_of = |one: &Pending| {
        one.persona.as_ref().and_then(|p| p.shown_name()).map(str::to_string).unwrap_or_else(|| app.display_name())
    };
    let one = &pending[pi];
    let name = name_of(one);
    let follows = one.reply.is_none()
        && match pi.checked_sub(1) {
            Some(above) => name_of(&pending[above]) == name,
            None => lines.last().is_some_and(|m| {
                m.is_mine && m.author_name == name && m.system_event.is_none() && one.at_ms.saturating_sub(m.at) <= GROUP_GAP_MS
            }),
        };
    if follows {
        return None;
    }
    let persona = one.persona.as_ref();
    let face = persona.and_then(|p| p.avatar.as_deref()).filter(|face| !face.is_empty());
    let avatar = if face.is_some() || persona.is_some_and(|p| p.is_alt()) {
        app.resolve_avatar_state(face, None, app.home_me.is_some(), &name)
    } else {
        app.account_avatar_state()
    };
    let color = lines.iter().rev().find(|m| m.is_mine && m.author_name == name).map_or(t.c(t.t1), |m| m.author_color);
    Some(PendingHead { name, color, avatar })
}

fn small_button(id: SharedString, label: &'static str, color: gpui::Rgba) -> gpui::Stateful<gpui::Div> {
    div()
        .id(id)
        .role(gpui::Role::Button)
        .aria_label(label)
        .flex_shrink_0()
        .cursor_pointer()
        .font_weight(FontWeight::SEMIBOLD)
        .text_color(color)
        .hover(|s| s.underline())
        .child(label)
}

fn progress(percent: u8, t: ThemeTokens) -> gpui::Div {
    div()
        .absolute()
        .left_0()
        .right_0()
        .bottom_0()
        .h(px(3.))
        .bg(t.ca(t.s0, 0x99))
        .child(div().h_full().w(gpui::relative(f32::from(percent.min(100)) / 100.)).bg(t.c(t.accent)))
}

/// One file as it was picked: its picture, else its name and weight.
fn pending_file(
    one: &Pending,
    file: &OutFile,
    media_max_w: f32,
    t: ThemeTokens,
    w: Words,
    cx: &mut Context<RooftopApp>,
) -> gpui::Div {
    let sending = one.state == LineState::Sending;
    let again = matches!(one.state, LineState::NotSent | LineState::Ours);
    let moves = sending && file.up.is_none();
    let refused = file.refused.as_deref().map(|why| friendly_upload_error(why, w));
    let said = refused.map_or_else(|| state_words(one, w).to_string(), str::to_string);
    let nonce = one.nonce.clone();
    let tile = div()
        .id(SharedString::from(format!("pending-file-{}", file.key)))
        .relative()
        .max_w_full()
        .rounded(px(10.))
        .overflow_hidden()
        .border_1()
        .border_color(if refused.is_some() { t.c(t.red) } else { t.c(t.border) })
        .bg(t.c(t.s2))
        .when(again, |el| {
            el.role(gpui::Role::Button)
                .aria_label(format!("{}, {said}, {}", file.name, w.t("Réessayer", "Retry")))
                .cursor_pointer()
                .hover(|s| s.border_color(t.c(t.accent)))
                .on_click(cx.listener(move |this, _, _, cx| {
                    cx.stop_propagation();
                    this.retry_pending(&nonce);
                    cx.notify();
                }))
        })
        .when(!again, |el| el.role(gpui::Role::Image).aria_label(format!("{}, {said}", file.name)));
    let tile = if let Some(picture) = file.thumb.clone() {
        let nat = picture.size(0);
        let (wide, high) = if file.width > 0 && file.height > 0 {
            (file.width, file.height)
        } else {
            (nat.width.0.max(0) as u32, nat.height.0.max(0) as u32)
        };
        let (wide, high) = image_preview_box(wide, high, media_max_w);
        let badge = |words: &'static str| {
            div()
                .absolute()
                .left(px(6.))
                .bottom(px(8.))
                .px(px(6.))
                .py(px(2.))
                .rounded(px(4.))
                .bg(t.ca(t.s0, 0xD8))
                .text_size(crate::theme::fsz(9.5))
                .font_weight(FontWeight::BOLD)
                .text_color(t.c(t.t1))
                .child(words)
        };
        tile.w(px(wide))
            .h(px(high))
            .when(!file.spoiler, |el| {
                el.child(
                    img(picture)
                        .size_full()
                        .rounded(px(10.))
                        .object_fit(ObjectFit::Contain)
                        .opacity(if sending { 0.6 } else if refused.is_some() { 0.45 } else { 0.85 }),
                )
            })
            .when(file.spoiler, |el| el.child(badge("SPOILER")))
            .when(file.alt.is_some() && !file.spoiler, |el| el.child(badge("ALT")))
    } else {
        let mark = if file.mime.starts_with("audio/") {
            "mic"
        } else if file.mime.starts_with("image/") {
            "image-plus"
        } else {
            "file-text"
        };
        tile.w(px(media_max_w.clamp(180., 280.)))
            .px(px(12.))
            .py(px(10.))
            .flex()
            .items_center()
            .gap(px(10.))
            .child(icon(mark, 16., t.c(t.t2)))
            .child(
                div()
                    .flex_1()
                    .min_w_0()
                    .child(div().truncate().text_size(crate::theme::fsz(13.)).text_color(t.c(t.t1)).child(file.name.clone()))
                    .child(
                        div()
                            .text_size(crate::theme::fsz(11.))
                            .text_color(t.c(t.t3))
                            .child(format_bytes(file.bytes.len() as u64)),
                    ),
            )
    };
    let (nonce, key) = (one.nonce.clone(), file.key.clone());
    div()
        .max_w_full()
        .min_w_0()
        .flex()
        .flex_col()
        .gap(px(4.))
        .child(tile.when(moves, |el| el.child(progress(file.percent, t))))
        .when_some(refused, |el, why| {
            el.child(
                div()
                    .max_w(px(media_max_w.clamp(220., 420.)))
                    .flex()
                    .flex_wrap()
                    .gap_x(px(8.))
                    .text_size(crate::theme::fsz(11.5))
                    .line_height(crate::theme::fsz(16.))
                    .text_color(t.c(t.red_hi))
                    .child(why)
                    .child(small_button(format!("pending-remove-{key}").into(), w.t("Retirer", "Remove"), t.c(t.t1)).on_click(cx.listener(
                        move |this, _, _, cx| {
                            cx.stop_propagation();
                            this.remove_pending_file(&nonce, &key);
                            cx.notify();
                        },
                    ))),
            )
        })
}

/// What is under the words and the files: where the message is, and what one can do about it.
fn pending_state(one: &Pending, t: ThemeTokens, w: Words, cx: &mut Context<RooftopApp>) -> gpui::Div {
    let row = div()
        .flex()
        .flex_wrap()
        .items_center()
        .gap_x(px(6.))
        .text_size(crate::theme::fsz(11.5))
        .line_height(crate::theme::fsz(16.))
        .text_color(t.c(t.t3));
    let (retry, forget) = (one.nonce.clone(), one.nonce.clone());
    let delete = small_button(format!("pending-drop-{}", one.nonce).into(), w.t("Supprimer", "Delete"), t.c(t.t2)).on_click(
        cx.listener(move |this, _, _, cx| {
            cx.stop_propagation();
            this.drop_pending(&forget);
            cx.notify();
        }),
    );
    match one.state {
        LineState::Sending => row.child(state_said(one, w)),
        LineState::Offline | LineState::Ours => row.child(icon("clock", 12., t.c(t.t3))).child(state_words(one, w)).child("·").child(delete),
        LineState::NotSent => {
            let reason = one
                .failure_info()
                .and_then(|(code, wait)| crate::ui::pending_failure_reason(code, wait, w));
            let label = match reason {
                Some(reason) => format!("{} · {reason}", state_words(one, w)),
                None => state_words(one, w).to_string(),
            };
            row
            .child(icon("info", 12., t.c(t.red_hi)))
            .child(div().text_color(t.c(t.red_hi)).child(label))
            .child("·")
            .child(
                small_button(format!("pending-retry-{}", one.nonce).into(), w.t("Réessayer", "Retry"), t.c(t.t1)).on_click(
                    cx.listener(move |this, _, _, cx| {
                        cx.stop_propagation();
                        this.retry_pending(&retry);
                        cx.notify();
                    }),
                ),
            )
            .child("·")
            .child(delete)
        }
        // Each refused file says why, with its own button: taken off, the rest leaves.
        LineState::Refused => div(),
    }
}

pub(in super::super) fn render_pending_line(
    one: &Pending,
    head: Option<PendingHead>,
    is_dm: bool,
    dm_bubble_max_w: f32,
    media_max_w: f32,
    my_avatar: crate::assets::ResolvedAvatar,
    t: ThemeTokens,
    w: Words,
    cx: &mut Context<RooftopApp>,
) -> AnyElement {
    let sending = one.state == LineState::Sending;
    let media_max_w = if is_dm { media_max_w.min(dm_bubble_max_w - 28.) } else { media_max_w };
    // A file still being read holds its place: its message is there from the tap.
    let reading = one.reading.iter().map(|_| {
        div()
            .w(px(media_max_w.min(280.)))
            .h(px(64.))
            .rounded(px(10.))
            .border_1()
            .border_color(t.c(t.border))
            .bg(t.c(t.s2))
            .flex()
            .items_center()
            .justify_center()
            .child(icon("image-plus", 18., t.c(t.t3)))
    });
    let files: Vec<_> = one.files.iter().map(|file| pending_file(one, file, media_max_w, t, w, cx)).chain(reading).collect();
    let row = div()
        .id(SharedString::from(format!("pending-line-{}", one.nonce)))
        .role(gpui::Role::ListItem)
        .aria_label(format!("{}, {}", one.shown(), state_said(one, w)))
        .flex_shrink_0()
        .w_full()
        .flex()
        .items_start();
    let words = (!one.text.is_empty()).then(|| {
        div()
            .max_w_full()
            .text_size(crate::theme::fsz(14.5)) // design-ok: the size of a written line (rich_text.rs), it must not move once sent
            .line_height(crate::theme::fsz(21.)) // design-ok: the same
            .text_color(t.c(t.t1))
            .when(sending, |d| d.opacity(0.62))
            .child(one.text.clone())
    });
    let body = div().min_w_0().flex().flex_col().gap(px(4.));
    if is_dm {
        let (mine_bg, mine_border) = dm_mine_bubble_colors(t);
        let compact = dm_bubble_max_w <= 280.0;
        let av_sz = if compact { 24. } else { 30. };
        return row
            .px(px(if compact { 2. } else { 4. }))
            .py(px(3.))
            .justify_end()
            .gap(px(if compact { 6. } else { 8. }))
            .child(
                body.max_w(px(dm_bubble_max_w))
                    .px(px(if compact { 11. } else { 13. }))
                    .py(px(if compact { 7. } else { 8. }))
                    .rounded_tl(px(14.))
                    .rounded_tr(px(14.))
                    .rounded_bl(px(14.))
                    .rounded_br(px(4.))
                    .bg(t.ca(mine_bg, 0xB8))
                    .border_1()
                    .border_color(t.ca(mine_border, 0xB0))
                    .items_end()
                    .children(words)
                    .children(files)
                    .child(pending_state(one, t, w, cx)),
            )
            .child(
                div()
                    .flex_shrink_0()
                    .mt(px(2.))
                    .child(Avatar::user(my_avatar, av_sz).border(1., t.hairline_strong()).render(t)),
            )
            .into_any_element();
    }
    // The columns of a written line (`message_inner`): nothing moves when the server has it.
    let (name, face) = match head {
        Some(PendingHead { name, color, avatar }) => (
            Some(div().text_size(crate::theme::fsz(13.5)).font_weight(FontWeight::SEMIBOLD).text_color(color).child(name)),
            Some(Avatar::user(avatar, 36.).render(t)),
        ),
        None => (None, None),
    };
    row.px(px(8.))
        .py(if name.is_some() { px(5.) } else { px(3.) })
        .mt(if name.is_some() { px(8.) } else { px(0.) })
        .gap(px(10.))
        .child(div().flex_shrink_0().w(px(36.)).mt(px(2.)).children(face))
        .child(body.flex_1().items_start().children(name).children(words).children(files).child(pending_state(one, t, w, cx)))
        .into_any_element()
}
