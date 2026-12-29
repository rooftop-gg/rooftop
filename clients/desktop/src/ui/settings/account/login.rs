//! Who is signed in, and their @handle.

use gpui::{Context, Div, Focusable, FontWeight, Role, div, prelude::*, px, rgb};

use crate::{
    assets::icon,
    i18n::Words,
    theme::ThemeTokens,
    ui::{
        RooftopApp, pieces::settings::{card, card_title_icon, hint, label, row, setting_label},
        styled_text_input, tooltip_pill,
    },
};
use crate::ui::pieces::button::icon_button;

pub(super) fn login(
    app: &RooftopApp,
    w: Words,
    t: ThemeTokens,
    cx: &mut Context<RooftopApp>,
) -> Div {
    let cloud_signed_in = app.has_rooftop_account();
    card(t)
        .child(card_title_icon("user", w.t("Connexion", "Sign in"), t))
        .child(
            row(8.)
                .child(setting_label(
                    w.sec_account(),
                    if !cloud_signed_in {
                        w.t("Serveurs auto-hébergés uniquement", "Self-hosted servers only").to_string()
                    } else if app.store.saved_email.is_empty() {
                        w.t("Session locale", "Local session").to_string()
                    } else if app.is_streamer_mode_active() {
                        crate::store::mask_email(&app.store.saved_email)
                    } else {
                        app.store.saved_email.clone()
                    },
                    t,
                ))
                .child(
                    div()
                        .flex()
                        .items_center()
                        .gap_2()
                        .when(!cloud_signed_in, |r| {
                            r.child(
                                crate::ui::pieces::button::text_button(
                                    "acc-signin-cloud",
                                    crate::ui::pieces::button::Kind::Soft,
                                    w.t("Se connecter à rooftop.gg", "Sign in to rooftop.gg"),
                                    t,
                                )
                                .flex_shrink_0()
                                .on_click(cx.listener(|this, _, _, cx| {
                                    this.leave_settings_if_needed();
                                    this.active_view = crate::ui::ActiveView::Door;
                                    this.door_step = crate::ui::DoorStep::Email;
                                    this.door_error = None;
                                    cx.notify();
                                })),
                            )
                        })
                        .child(
                            div()
                                .id("acc-signout")
                                .role(Role::Button)
                                .aria_label(if app.confirm_sign_out { w.t("Sûr ?", "Sure?") } else { w.t("Se déconnecter", "Log out") })
                                .flex_shrink_0()
                                .h(px(30.))
                                .px_3()
                                .rounded(px(8.))
                                .bg(t.ca(t.red, if app.confirm_sign_out { 0x55 } else { 0x18 }))
                                .border_1()
                                .border_color(t.ca(t.red, 0x55))
                                .when(!app.confirm_sign_out, |d| d.hover(|s| s.bg(t.ca(t.red, 0x28)).border_color(t.ca(t.red, 0x77))))
                                .flex()
                                .items_center()
                                .gap_2()
                                .text_xs()
                                .font_weight(FontWeight::MEDIUM)
                                .text_color(t.c(t.red_hi))
                                .cursor_pointer()
                                .on_click(cx.listener(|this, _, _, cx| {
                                    // Asks once more, as on every other app.
                                    if this.confirm_sign_out {
                                        this.confirm_sign_out = false;
                                        this.request_sign_out(cx);
                                    } else {
                                        this.confirm_sign_out = true;
                                        cx.notify();
                                    }
                                }))
                                .child(icon("log-out", 13., t.c(t.red_hi)))
                                .child(if app.confirm_sign_out { w.t("Sûr ?", "Sure?") } else { w.t("Se déconnecter", "Log out") }),
                        ),
                ),
        )
        .when(cloud_signed_in, |c| {
            c.child(div().h(px(1.)).mx_4().bg(t.c(t.border)))
                .child(handle(app, w, t, cx))
        })
}

/// The @handle, and the box to change it.
fn handle(app: &RooftopApp, w: Words, t: ThemeTokens, cx: &mut Context<RooftopApp>) -> Div {
    let cur_handle = app.account_handle();
    let cur_handle_btn = cur_handle.clone();
    row(10.)
        .gap_3()
        .child(
            div()
                .flex_1()
                .min_w_0()
                .flex()
                .flex_col()
                .gap(px(2.))
                .child(
                    div()
                        .flex()
                        .items_center()
                        .gap_2()
                        .child(label(w.t("@identifiant", "@handle"), t))
                        .when(!app.editing_account_handle, |r| {
                            r.child(
                                div()
                                    .px(px(6.))
                                    .py(px(1.))
                                    .rounded(px(5.))
                                    .bg(t.c(t.s2))
                                    .text_xs()
                                    .font_weight(FontWeight::MEDIUM)
                                    .text_color(t.c(t.t2))
                                    .child(format!("@{cur_handle}")),
                            )
                        }),
                )
                .child(hint(
                    w.t(
                        "Modifier ton @identifiant change aussi ton lien d'invitation.",
                        "Changing your @handle also updates your invite link.",
                    ),
                    t,
                )),
        )
        .child(if app.editing_account_handle {
            div()
                .flex()
                .items_center()
                .gap_2()
                .child(
                    styled_text_input(
                        "acc-edit-handle",
                        app.name_input.downgrade(),
                        w.t("Nouvel @identifiant", "New @handle"),
                        t.c(t.input_well),
                        t.c(t.accent),
                        t.c(t.t1),
                        t.c(t.t3),
                    )
                    .w(px(180.))
                    .h(px(30.))
                    .px_2()
                    .py(px(5.))
                    .rounded(px(7.)),
                )
                .child(
                    div()
                        .id("acc-save-handle")
                        .role(Role::Button)
                        .aria_label(if app.saving_account_handle { "..." } else { "OK" })
                        .h(px(30.))
                        .px_3()
                        .rounded(px(7.))
                        .bg(t.c(t.accent))
                        .hover(|s| s.bg(t.c(t.main_hover)))
                        .flex()
                        .items_center()
                        .text_xs()
                        .font_weight(FontWeight::SEMIBOLD)
                        .text_color(rgb(0xFFFFFF))
                        .when(app.saving_account_handle, |d| d.opacity(0.6))
                        .cursor_pointer()
                        .on_click(cx.listener(|this, _, _, cx| {
                            this.save_account_handle(cx);
                            cx.notify();
                        }))
                        .child(if app.saving_account_handle { "..." } else { "OK" }),
                )
                .child(
                    icon_button("acc-cancel-handle", 28., icon("x", 13., t.c(t.t3)), t.c(t.s2))
                        .role(Role::Button)
                        .aria_label(w.t("Annuler", "Cancel"))
                        .tooltip(tooltip_pill(w.t("Annuler", "Cancel").to_string(), t))
                        .on_click(cx.listener(|this, _, _, cx| {
                            this.editing_account_handle = false;
                            cx.notify();
                        })),
                )
                .into_any_element()
        } else {
            div()
                .id("acc-edit-handle-btn")
                .role(Role::Button)
                .aria_label(w.t("Modifier", "Change"))
                .h(px(30.))
                .px_3()
                .rounded(px(8.))
                .bg(t.c(t.s2))
                .border_1()
                .border_color(t.c(t.border))
                .hover(|s| s.border_color(t.c(t.s4)).text_color(t.c(t.t1)))
                .flex()
                .items_center()
                .gap_2()
                .text_xs()
                .font_weight(FontWeight::MEDIUM)
                .text_color(t.c(t.t2))
                .cursor_pointer()
                .on_click(cx.listener(move |this, _, _, cx| {
                    let cur = cur_handle_btn.clone();
                    this.name_input.update(cx, |s, cx| {
                        s.emplace(&cur, cx);
                        s.select_document(cx);
                    });
                    this.pending_focus = Some(this.name_input.focus_handle(cx));
                    this.editing_account_handle = true;
                    cx.notify();
                }))
                .child(icon("pencil", 12., t.c(t.t2)))
                .child(w.t("Modifier", "Change"))
                .into_any_element()
        })
}
