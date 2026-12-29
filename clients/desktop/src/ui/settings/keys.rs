//! A keyboard shortcut: what its button shows, and choosing another key.

use gpui::{Context, Div, FontWeight, Stateful, div, prelude::*, px, rgb};

use crate::{
    i18n::{Lang, Words},
    ptt::VoiceToggleAction,
    theme::ThemeTokens,
    ui::{HotkeyCapture, RooftopApp},
};

/// Where a shortcut stands right now.
pub(super) struct KeyState {
    /// The next key pressed will be the one.
    pub capturing: bool,
    /// It has just been pressed.
    flashed: bool,
    /// Why the last key was refused.
    pub notice: Option<String>,
    /// The key as it is written on the button, empty when there is none.
    label: String,
}

impl KeyState {
    /// `action`: what it does, for those that flash when pressed.
    pub(super) fn of(app: &RooftopApp, target: HotkeyCapture, action: Option<VoiceToggleAction>, stored: &str) -> Self {
        let now = std::time::Instant::now();
        Self {
            capturing: app.hotkey_capture == Some(target),
            flashed: app.hotkey_flash.as_ref().is_some_and(|(a, until)| Some(*a) == action && *until > now),
            notice: app
                .hotkey_notice
                .as_ref()
                .and_then(|(a, msg, until)| (Some(*a) == action && *until > now).then(|| msg.clone())),
            label: crate::ptt::format_hotkey_label(stored, app.store.lang == Lang::En),
        }
    }

    /// There is a key to take away.
    pub(super) fn can_clear(&self) -> bool {
        !self.label.is_empty() && !self.capturing
    }
}

/// Click, then press the key. `empty` is written when there is none.
pub(super) fn key_button(
    id: &'static str,
    target: HotkeyCapture,
    state: &KeyState,
    empty: &'static str,
    w: Words,
    t: ThemeTokens,
    cx: &mut Context<RooftopApp>,
) -> Stateful<Div> {
    let KeyState { capturing, flashed, ref label, .. } = *state;
    let has_key = !label.is_empty();
    div()
        .id(id)
        .px_3()
        .py(px(5.))
        .rounded(px(7.))
        .bg(if capturing {
            t.c(t.amber)
        } else if flashed {
            t.c(t.accent)
        } else {
            t.c(t.s2)
        })
        .border_1()
        .border_color(if capturing {
            t.c(t.amber)
        } else if flashed {
            t.c(t.accent)
        } else {
            t.c(t.border)
        })
        .hover(|s| s.border_color(t.c(t.s4)))
        .text_xs()
        .font_weight(if capturing || has_key { FontWeight::SEMIBOLD } else { FontWeight::MEDIUM })
        .text_color(if capturing {
            rgb(0x0A0A0C)
        } else if flashed {
            rgb(0xFFFFFF)
        } else if has_key {
            t.c(t.t1)
        } else {
            t.c(t.t2)
        })
        .cursor_pointer()
        .on_click(cx.listener(move |this, _, window, cx| {
            let next = if this.hotkey_capture == Some(target) { None } else { Some(target) };
            this.set_hotkey_capture(next);
            if next.is_some() {
                window.focus(&this.root_focus, cx);
            }
            cx.notify();
        }))
        .child(if capturing {
            w.t("Appuie sur une touche…", "Press a key…").to_string()
        } else if has_key {
            label.clone()
        } else {
            empty.to_string()
        })
}
