//! Silence for a while: everything muted for some time, or the reminder that one is busy.

use gpui::{Context, Div, FontWeight, div, prelude::*, px};

use crate::{
    assets::icon,
    i18n::{Lang, Words},
    store::PresenceStatus,
    theme::ThemeTokens,
    ui::{RooftopApp, pieces::settings::{hint, small}},
};
use crate::ui::pieces::button::{Kind, text_button};

pub(super) fn mute_all(
    app: &RooftopApp,
    w: Words,
    t: ThemeTokens,
    cx: &mut Context<RooftopApp>,
) -> Div {
    let now_ms = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0);
    let global_mute_rem = app
        .store
        .notify_mute_remaining_label(now_ms, app.store.lang == Lang::En);

    let mut pills = div().flex().items_center().gap(px(6.)).flex_wrap();
    for (id, label, dur_ms) in [
        ("set-gm-15m", "15 min", 15 * 60_000u64),
        ("set-gm-1h", "1 h", 3_600_000u64),
        ("set-gm-2h", "2 h", 2 * 3_600_000u64),
        ("set-gm-8h", "8 h", 8 * 3_600_000u64),
        ("set-gm-inf", w.t("Jusqu'à réactivation", "Until unmuted"), u64::MAX),
    ] {
        pills = pills.child(
            div()
                .id(id)
                .role(gpui::Role::Button)
                .aria_label(label)
                .h(px(28.))
                .px(px(10.))
                .rounded(px(8.))
                .bg(t.c(t.s2))
                .border_1()
                .border_color(t.hairline())
                .hover(|s| s.bg(t.c(t.s3)).border_color(t.c(t.accent)))
                .cursor_pointer()
                .flex()
                .items_center()
                .text_xs()
                .font_weight(FontWeight::MEDIUM)
                .text_color(t.c(t.t1))
                .on_click(cx.listener(move |this, _, _, cx| {
                    this.set_global_notify_mute(Some(dur_ms), cx);
                    cx.notify();
                }))
                .child(label),
        );
    }
    div()
        .px_4()
        .py_3()
        .rounded(px(12.))
        .bg(if global_mute_rem.is_some() { t.ca(t.amber, 0x16) } else { t.c(t.s2) })
        .border_1()
        .border_color(if global_mute_rem.is_some() { t.ca(t.amber, 0x4A) } else { t.hairline() })
        .flex()
        .flex_col()
        .gap(px(10.))
        .child(
            div()
                .flex()
                .items_center()
                .justify_between()
                .gap_3()
                .child(
                    div()
                        .flex()
                        .items_center()
                        .gap(px(8.))
                        .child(icon("bell-off", 15., if global_mute_rem.is_some() { t.c(t.amber) } else { t.c(t.t2) }))
                        .child(
                            div()
                                .flex()
                                .flex_col()
                                .gap(px(1.))
                                .child(
                                    div()
                                        .text_size(crate::theme::fsz(13.))
                                        .font_weight(FontWeight::SEMIBOLD)
                                        .text_color(t.c(t.t1))
                                        .child(match &global_mute_rem {
                                            Some(r) => format!("{} ({r})", w.t("Toutes les notifications sont coupées", "All notifications are muted")),
                                            None => w.t("Mute temporaire global des notifications", "Temporary global notification mute").to_string(),
                                        }),
                                )
                                .child(hint(
                                    w.t(
                                        "Coupe bannières, toasts et sons d'alerte tout en restant En ligne.",
                                        "Silences banners, toasts, and alert sounds while keeping your Online status.",
                                    ),
                                    t,
                                )),
                        ),
                )
                .when(global_mute_rem.is_some(), |r| {
                    r.child(
                        div()
                            .id("set-gm-clear")
                            .h(px(28.))
                            .px(px(10.))
                            .rounded(px(8.))
                            .bg(t.ca(t.amber, 0x24))
                            .hover(|s| s.bg(t.ca(t.amber, 0x3A)))
                            .cursor_pointer()
                            .flex()
                            .items_center()
                            .text_xs()
                            .font_weight(FontWeight::SEMIBOLD)
                            .text_color(t.c(t.amber))
                            .on_click(cx.listener(|this, _, _, cx| {
                                this.set_global_notify_mute(None, cx);
                                cx.notify();
                            }))
                            .child(w.t("Réactiver", "Unmute")),
                    )
                }),
        )
        .child(pills)
}

/// One is busy: the alerts wait, and one click ends it.
pub(super) fn busy_notice(w: Words, t: ThemeTokens, cx: &mut Context<RooftopApp>) -> Div {
    div()
        .px_4()
        .py_3()
        .rounded(px(12.))
        .bg(t.ca(t.red, 0x16))
        .border_1()
        .border_color(t.ca(t.red, 0x44))
        .flex()
        .items_center()
        .justify_between()
        .gap_3()
        .child(
            div()
                .flex_1()
                .min_w_0()
                .flex()
                .items_center()
                .gap_3()
                .child(icon("bell-off", 16., t.c(t.red_hi)))
                .child(
                    div()
                        .flex_1()
                        .min_w_0()
                        .flex()
                        .flex_col()
                        .gap(px(1.))
                        .child(
                            div()
                                .text_size(crate::theme::fsz(13.))
                                .font_weight(FontWeight::SEMIBOLD)
                                .text_color(t.c(t.t1))
                                .child(w.t("Mode Ne pas déranger actif", "Do Not Disturb is active")),
                        )
                        .child(small(
                            w.t(
                                "Ton statut Occupé met en pause les notifications système et les sons de messages.",
                                "Your Busy status pauses system notifications and message sounds.",
                            ),
                            t,
                        )),
                ),
        )
        .child(
            text_button("notif-busy-resume", Kind::Soft, w.t("Repasser en ligne", "Switch to Online"), t)
                .flex_shrink_0()
                .on_click(cx.listener(|this, _, _, cx| {
                    this.set_presence_status(PresenceStatus::Online);
                    cx.notify();
                })),
        )
}
