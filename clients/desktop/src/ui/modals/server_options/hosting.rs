//! Self-hosted VPS owner tabs inside `Server settings` (`hosting_auth`, `hosting_accounts`, `hosting_health`).
//! Shown exclusively on standalone self-hosted instances (`info.standalone == Some(true)`) for the server owner.

use std::time::{Duration, Instant};

use gpui::{
    ClipboardItem, Context, Div, Focusable, FontWeight, MouseButton, Stateful, Window, div,
    prelude::*, px, rgba,
};

use crate::{
    assets::icon,
    i18n::Words,
    protocol::{HostingAccount, HostingAuthMethods, HostingSnapshot},
    theme::{ThemeTokens, fsz},
    ui::{
        RooftopApp,
        pieces::{
            button::{Kind, icon_button, text_button},
            settings::{segment, segments, toggle_pill},
        },
        styled_text_input,
    },
};

use super::{count_pill, heading, line, section_card, soft};

fn notice_banner(is_err: bool, text: String, t: ThemeTokens) -> Div {
    div()
        .w_full()
        .px_3()
        .py(px(8.))
        .rounded(px(8.))
        .bg(if is_err { t.ca(t.red, 0x1A) } else { t.ca(t.green, 0x1A) })
        .border_1()
        .border_color(if is_err { t.ca(t.red, 0x55) } else { t.ca(t.green, 0x55) })
        .text_xs()
        .font_weight(FontWeight::MEDIUM)
        .text_color(if is_err { t.c(t.red_hi) } else { t.c(t.green) })
        .child(text)
}

fn state_guard(
    pane: Stateful<Div>,
    app: &RooftopApp,
    w: Words,
    t: ThemeTokens,
    cx: &mut Context<RooftopApp>,
) -> Result<(Stateful<Div>, HostingSnapshot), Stateful<Div>> {
    if let Some((is_err, msg)) = app.hosting_panel.notice.clone() {
        let pane = pane.child(notice_banner(is_err, msg, t));
        return state_guard_inner(pane, app, w, t, cx);
    }
    state_guard_inner(pane, app, w, t, cx)
}

fn state_guard_inner(
    pane: Stateful<Div>,
    app: &RooftopApp,
    w: Words,
    t: ThemeTokens,
    cx: &mut Context<RooftopApp>,
) -> Result<(Stateful<Div>, HostingSnapshot), Stateful<Div>> {
    if let Some(snap) = app.hosting_panel.snapshot.clone() {
        return Ok((pane, snap));
    }
    if let Some(err) = app.hosting_panel.error.clone() {
        let card = section_card("so-host-err", t)
            .child(heading(w.t("Impossible de charger ce VPS", "Could not load this VPS"), t))
            .child(line(err, t))
            .child(
                div().flex().items_center().child(
                    text_button("so-host-retry", Kind::Soft, w.t("Réessayer", "Retry"), t)
                        .on_click(cx.listener(|this, _, _, cx| this.load_hosting_snapshot(true, cx))),
                ),
            );
        return Err(pane.child(card));
    }
    let loading = section_card("so-host-loading", t).child(line(
        w.t("Chargement des paramètres du VPS…", "Loading VPS settings…").to_string(),
        t,
    ));
    Err(pane.child(loading))
}

fn input_field(
    id: &'static str,
    label: &'static str,
    hint: &'static str,
    state: &gpui::Entity<crate::ui::EditableTextState>,
    t: ThemeTokens,
) -> Div {
    div()
        .flex_1()
        .min_w_0()
        .flex()
        .flex_col()
        .gap(px(4.))
        .child(
            div()
                .text_size(fsz(11.))
                .font_weight(FontWeight::SEMIBOLD)
                .text_color(t.c(t.t2))
                .child(label),
        )
        .child(
            div()
                .w_full()
                .px(px(10.))
                .py(px(6.))
                .rounded(px(8.))
                .bg(t.c(t.input_well))
                .border_1()
                .border_color(t.c(t.border))
                .child(
                    styled_text_input(
                        id,
                        state.downgrade(),
                        hint,
                        t.c(t.input_well),
                        t.ca(t.accent, 0),
                        t.c(t.t1),
                        t.c(t.t3),
                    )
                    .text_xs(),
                ),
        )
}

#[allow(clippy::too_many_arguments)]
fn smtp_password_field(
    state: &gpui::Entity<crate::ui::EditableTextState>,
    hint: &'static str,
    shown: bool,
    w: Words,
    t: ThemeTokens,
    window: &Window,
    cx: &mut Context<RooftopApp>,
) -> Div {
    let raw_len = state.read(cx).as_str().chars().count();
    let focused = state.focus_handle(cx).is_focused(window);
    let toggle_label = if shown {
        w.t("Masquer le mot de passe", "Hide password")
    } else {
        w.t("Afficher le mot de passe", "Show password")
    };
    let input = if shown {
        styled_text_input(
            "so-host-smtp-pass",
            state.downgrade(),
            hint,
            rgba(0),
            rgba(0),
            t.c(t.t1),
            t.c(t.t3),
        )
        .text_xs()
        .size_full()
        .py(px(6.))
        .pl(px(10.))
        .pr(px(32.))
    } else {
        styled_text_input(
            "so-host-smtp-pass",
            state.downgrade(),
            "",
            rgba(0),
            rgba(0),
            rgba(0),
            rgba(0),
        )
        .caret_color(gpui::rgb_to_hsla(rgba(0)))
        .selection_color(gpui::rgb_to_hsla(rgba(0)))
        .text_xs()
        .size_full()
        .py(px(6.))
        .pl(px(10.))
        .pr(px(32.))
    };

    div()
        .flex_1()
        .min_w_0()
        .flex()
        .flex_col()
        .gap(px(4.))
        .child(
            div()
                .text_size(fsz(11.))
                .font_weight(FontWeight::SEMIBOLD)
                .text_color(t.c(t.t2))
                .child(w.t("Mot de passe SMTP", "SMTP password")),
        )
        .child(
            div()
                .relative()
                .w_full()
                .h(px(31.))
                .rounded(px(8.))
                .bg(t.c(t.input_well))
                .border_1()
                .border_color(if focused { t.c(t.accent_soft) } else { t.c(t.border) })
                .when(!shown, |box_el| {
                    box_el.child(
                        div()
                            .absolute()
                            .inset_0()
                            .pl(px(10.))
                            .pr(px(34.))
                            .flex()
                            .items_center()
                            .overflow_hidden()
                            .text_xs()
                            .when(raw_len == 0, |row| row.text_color(t.c(t.t3)).child(hint))
                            .when(raw_len > 0, |row| {
                                row.text_color(t.c(t.t1))
                                    .child("•".repeat(raw_len.min(64)))
                            })
                            .when(focused, |row| {
                                row.child(div().w(px(1.5)).h(px(13.)).ml(px(1.)).bg(t.c(t.t1)))
                            }),
                    )
                })
                .child(input)
                .child(
                    div().absolute().right(px(3.)).top(px(3.)).child(
                        icon_button(
                            "so-host-smtp-pass-eye",
                            24.,
                            icon(if shown { "eye-off" } else { "eye" }, 13., t.c(t.t3)),
                            t.c(t.s3),
                        )
                        .role(gpui::Role::Button)
                        .aria_label(toggle_label)
                        .on_mouse_down(MouseButton::Left, |_, _, cx| cx.stop_propagation())
                        .on_click(cx.listener(|this, _, _, cx| {
                            this.hosting_panel.smtp_show_pass = !this.hosting_panel.smtp_show_pass;
                            cx.notify();
                        })),
                    ),
                ),
        )
}

pub(super) fn auth_pane(
    pane: Stateful<Div>,
    app: &RooftopApp,
    w: Words,
    t: ThemeTokens,
    window: &Window,
    cx: &mut Context<RooftopApp>,
) -> Stateful<Div> {
    let (mut pane, snap) = match state_guard(pane, app, w, t, cx) {
        Ok(ok) => ok,
        Err(out) => return out,
    };

    let auth = snap.auth_methods.clone();
    let smtp = snap.smtp.clone();
    let busy = app.hosting_panel.busy;

    let toggle_row = |id: &'static str,
                      title: &'static str,
                      desc: &'static str,
                      on: bool,
                      next: HostingAuthMethods| {
        div()
            .w_full()
            .py(px(6.))
            .flex()
            .items_center()
            .justify_between()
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
                            .text_xs()
                            .font_weight(FontWeight::SEMIBOLD)
                            .text_color(t.c(t.t1))
                            .child(title),
                    )
                    .child(
                        div()
                            .text_size(fsz(11.))
                            .text_color(t.c(t.t3))
                            .child(desc),
                    ),
            )
            .child(
                toggle_pill(id, on, t).on_click(cx.listener(move |this, _, _, cx| {
                    this.hosting_toggle_auth(next.clone(), cx);
                })),
            )
    };

    let methods_card = section_card("so-host-auth-card", t)
        .child(heading(w.t("Méthodes de connexion", "Sign-in methods"), t))
        .child(line(
            w.t(
                "Choisis comment tes membres créent leur compte local sur ce VPS.",
                "Choose how members create and sign in to their local account on this VPS.",
            )
            .to_string(),
            t,
        ))
        .child(toggle_row(
            "so-host-toggle-pw",
            w.t("E-mail + mot de passe", "Email + password"),
            w.t(
                "Fonctionne immédiatement sans serveur SMTP.",
                "Works out of the box with zero SMTP configuration.",
            ),
            auth.email_password,
            HostingAuthMethods {
                email_password: !auth.email_password,
                ..auth.clone()
            },
        ))
        .child(toggle_row(
            "so-host-toggle-otp",
            w.t("Code par e-mail (6 chiffres)", "Email + 6-digit code"),
            if smtp.configured {
                w.t(
                    "Envoie un code unique via ton serveur SMTP.",
                    "Sends a one-time code through your SMTP server.",
                )
            } else {
                w.t(
                    "Optionnel. Configure un SMTP ci-dessous pour envoyer les codes.",
                    "Optional. Configure SMTP below to send email codes.",
                )
            },
            auth.email_code,
            HostingAuthMethods {
                email_code: !auth.email_code,
                ..auth.clone()
            },
        ))
        .child(toggle_row(
            "so-host-toggle-pk",
            w.t("Clé d'accès (Passkey)", "Passkey"),
            w.t(
                "Connexion sans mot de passe sur les appareils compatibles.",
                "Passwordless sign-in on supported browsers and devices.",
            ),
            auth.passkey,
            HostingAuthMethods {
                passkey: !auth.passkey,
                ..auth.clone()
            },
        ));

    let cur_sec = app.hosting_panel.smtp_security.as_str();
    let sec_bar = segments(210., 8., t)
        .child(
            segment("so-host-sec-starttls", cur_sec == "starttls", t)
                .cursor_pointer()
                .on_click(cx.listener(|this, _, _, cx| {
                    this.hosting_panel.smtp_security = "starttls".to_string();
                    cx.notify();
                }))
                .child("STARTTLS"),
        )
        .child(
            segment("so-host-sec-tls", cur_sec == "tls", t)
                .cursor_pointer()
                .on_click(cx.listener(|this, _, _, cx| {
                    this.hosting_panel.smtp_security = "tls".to_string();
                    cx.notify();
                }))
                .child("TLS"),
        )
        .child(
            segment("so-host-sec-plain", cur_sec == "plain", t)
                .cursor_pointer()
                .on_click(cx.listener(|this, _, _, cx| {
                    this.hosting_panel.smtp_security = "plain".to_string();
                    cx.notify();
                }))
                .child(w.t("Aucun", "Plain")),
        );

    let pass_hint = if smtp.has_pass {
        w.t("Enregistré (laisser vide pour conserver)", "Saved (leave blank to keep)")
    } else {
        w.t("Mot de passe ou clé SMTP", "SMTP password or API key")
    };

    let smtp_badge = div()
        .px(px(8.))
        .py(px(2.))
        .rounded_full()
        .bg(if smtp.configured { t.ca(t.green, 0x22) } else { t.c(t.s3) })
        .text_size(fsz(10.5))
        .font_weight(FontWeight::SEMIBOLD)
        .text_color(if smtp.configured { t.c(t.green) } else { t.c(t.t3) })
        .child(if smtp.configured {
            w.t("Actif", "Configured")
        } else {
            w.t("Optionnel", "Optional")
        });

    let smtp_open = smtp.configured || app.hosting_panel.smtp_expanded;

    let mut smtp_card = section_card("so-host-smtp-card", t)
        .child(
            div()
                .flex()
                .items_center()
                .justify_between()
                .gap_2()
                .child(heading(
                    if smtp.configured {
                        w.t("Serveur SMTP sortant", "Outgoing SMTP")
                    } else {
                        w.t("Serveur SMTP (optionnel)", "Outgoing SMTP (optional)")
                    },
                    t,
                ))
                .child(smtp_badge),
        )
        .child(line(
            w.t(
                "Facultatif. Utile uniquement pour les codes par e-mail : les mots de passe fonctionnent sans SMTP.",
                "Optional. Only needed for email login codes: password sign-in works with zero SMTP.",
            )
            .to_string(),
            t,
        ));

    if !smtp_open {
        smtp_card = smtp_card.child(
            div().pt_1().flex().items_center().child(
                text_button(
                    "so-host-smtp-expand",
                    Kind::Soft,
                    w.t("Configurer un SMTP", "Configure SMTP"),
                    t,
                )
                .on_click(cx.listener(|this, _, _, cx| {
                    this.hosting_panel.smtp_expanded = true;
                    cx.notify();
                })),
            ),
        );
    } else {
        smtp_card = smtp_card
        .child(
            div()
                .w_full()
                .flex()
                .items_end()
                .gap_2()
                .child(input_field(
                    "so-host-smtp-host",
                    w.t("Hôte SMTP", "SMTP host"),
                    "smtp.resend.com",
                    &app.hosting_smtp_host_input,
                    t,
                ))
                .child(
                    div().w(px(96.)).flex_none().child(input_field(
                        "so-host-smtp-port",
                        w.t("Port", "Port"),
                        "587",
                        &app.hosting_smtp_port_input,
                        t,
                    )),
                ),
        )
        .child(
            div()
                .w_full()
                .flex()
                .items_end()
                .gap_2()
                .child(input_field(
                    "so-host-smtp-from",
                    w.t("Adresse expéditrice", "From address"),
                    "Rooftop <noreply@example.com>",
                    &app.hosting_smtp_from_input,
                    t,
                ))
                .child(
                    div()
                        .flex_none()
                        .flex()
                        .flex_col()
                        .gap(px(4.))
                        .child(
                            div()
                                .text_size(fsz(11.))
                                .font_weight(FontWeight::SEMIBOLD)
                                .text_color(t.c(t.t2))
                                .child(w.t("Sécurité", "Security")),
                        )
                        .child(sec_bar),
                ),
        )
        .child(
            div()
                .w_full()
                .flex()
                .items_end()
                .gap_2()
                .child(input_field(
                    "so-host-smtp-user",
                    w.t("Utilisateur SMTP", "SMTP username"),
                    "resend",
                    &app.hosting_smtp_user_input,
                    t,
                ))
                .child(smtp_password_field(
                    &app.hosting_smtp_pass_input,
                    pass_hint,
                    app.hosting_panel.smtp_show_pass,
                    w,
                    t,
                    window,
                    cx,
                )),
        )
        .child(
            div()
                .pt_1()
                .flex()
                .items_center()
                .gap_2()
                .child(
                    text_button(
                        "so-host-smtp-save",
                        Kind::Flat,
                        if busy {
                            w.t("Enregistrement…", "Saving…")
                        } else {
                            w.t("Enregistrer le SMTP", "Save SMTP")
                        },
                        t,
                    )
                    .on_click(cx.listener(|this, _, _, cx| this.hosting_save_smtp(cx))),
                )
                .when(smtp.configured, |row| {
                    row.child(
                        text_button(
                            "so-host-smtp-clear",
                            Kind::Soft,
                            w.t("Effacer le SMTP", "Clear SMTP"),
                            t,
                        )
                        .on_click(cx.listener(|this, _, _, cx| this.hosting_clear_smtp(cx))),
                    )
                })
                .when(!smtp.configured, |row| {
                    row.child(
                        text_button(
                            "so-host-smtp-hide",
                            Kind::Soft,
                            w.t("Masquer", "Hide"),
                            t,
                        )
                        .on_click(cx.listener(|this, _, _, cx| {
                            this.hosting_panel.smtp_expanded = false;
                            cx.notify();
                        })),
                    )
                }),
        )
        .when(smtp.configured, |card| {
            card.child(
                div()
                    .pt(px(8.))
                    .border_t_1()
                    .border_color(t.hairline())
                    .flex()
                    .items_end()
                    .gap_2()
                    .child(input_field(
                        "so-host-smtp-test-to",
                        w.t("Envoyer un e-mail de test", "Send a test email"),
                        "you@example.com",
                        &app.hosting_smtp_test_to_input,
                        t,
                    ))
                    .child(
                        text_button(
                            "so-host-smtp-test-btn",
                            Kind::Soft,
                            w.t("Tester", "Send test"),
                            t,
                        )
                        .on_click(cx.listener(|this, _, _, cx| this.hosting_test_smtp(cx))),
                    ),
            )
        });
    }

    pane = pane.child(methods_card).child(smtp_card);
    pane
}

pub(super) fn accounts_pane(
    pane: Stateful<Div>,
    app: &RooftopApp,
    w: Words,
    t: ThemeTokens,
    cx: &mut Context<RooftopApp>,
) -> Stateful<Div> {
    let (mut pane, snap) = match state_guard(pane, app, w, t, cx) {
        Ok(ok) => ok,
        Err(out) => return out,
    };

    let query = app
        .hosting_account_search_input
        .read(cx)
        .as_str()
        .trim()
        .to_lowercase();
    let filtered: Vec<HostingAccount> = snap
        .accounts
        .iter()
        .filter(|a| {
            query.is_empty()
                || a.name.to_lowercase().contains(&query)
                || a.email.to_lowercase().contains(&query)
        })
        .cloned()
        .collect();

    let mut card = section_card("so-host-accounts-card", t)
        .child(
            div()
                .flex()
                .items_center()
                .justify_between()
                .gap_2()
                .child(
                    div()
                        .flex()
                        .items_center()
                        .gap_2()
                        .child(heading(w.t("Comptes sur ce VPS", "Accounts on this VPS"), t))
                        .child(count_pill(snap.accounts.len(), t)),
                )
                .child(
                    text_button(
                        "so-host-accounts-refresh",
                        Kind::Soft,
                        w.t("Actualiser", "Refresh"),
                        t,
                    )
                    .on_click(cx.listener(|this, _, _, cx| this.load_hosting_snapshot(true, cx))),
                ),
        )
        .child(line(
            w.t(
                "Ces comptes vivent uniquement dans la base locale de ce VPS, isolés de rooftop.gg.",
                "These accounts live strictly inside this VPS's local database, isolated from rooftop.gg.",
            )
            .to_string(),
            t,
        ))
        .child(
            div()
                .w_full()
                .px(px(10.))
                .py(px(6.))
                .rounded(px(8.))
                .bg(t.c(t.input_well))
                .border_1()
                .border_color(t.c(t.border))
                .child(
                    styled_text_input(
                        "so-host-acct-search",
                        app.hosting_account_search_input.downgrade(),
                        w.t("Rechercher par pseudo ou e-mail…", "Search by name or email…"),
                        t.c(t.input_well),
                        t.ca(t.accent, 0),
                        t.c(t.t1),
                        t.c(t.t3),
                    )
                    .text_xs(),
                ),
        );

    if filtered.is_empty() {
        card = card.child(line(
            w.t("Aucun compte ne correspond à cette recherche.", "No accounts match this filter.")
                .to_string(),
            t,
        ));
    } else {
        for acct in filtered {
            let is_owner = acct.role == "owner";
            let delete_armed =
                app.hosting_panel.delete_armed_id.as_deref() == Some(acct.id.as_str());
            let id_ban = acct.id.clone();
            let id_del = acct.id.clone();
            let next_ban = !acct.banned;

            let mut badges = div().flex().items_center().gap(px(5.));
            if is_owner {
                badges = badges.child(
                    div()
                        .px(px(6.))
                        .py(px(1.5))
                        .rounded_full()
                        .bg(t.ca(t.accent, 0x28))
                        .text_size(fsz(10.5))
                        .font_weight(FontWeight::BOLD)
                        .text_color(t.c(t.accent_soft))
                        .child(w.t("Propriétaire", "Owner")),
                );
            }
            if acct.online {
                badges = badges.child(
                    div()
                        .px(px(6.))
                        .py(px(1.5))
                        .rounded_full()
                        .bg(t.ca(t.green, 0x22))
                        .text_size(fsz(10.5))
                        .font_weight(FontWeight::SEMIBOLD)
                        .text_color(t.c(t.green))
                        .child(w.t("En ligne", "Online")),
                );
            }
            if acct.banned {
                badges = badges.child(
                    div()
                        .px(px(6.))
                        .py(px(1.5))
                        .rounded_full()
                        .bg(t.ca(t.red, 0x24))
                        .text_size(fsz(10.5))
                        .font_weight(FontWeight::BOLD)
                        .text_color(t.c(t.red_hi))
                        .child(w.t("Banni", "Banned")),
                );
            }

            let mut row = div()
                .w_full()
                .px(px(10.))
                .py(px(8.))
                .rounded(px(8.))
                .bg(t.c(t.s1))
                .border_1()
                .border_color(t.hairline())
                .flex()
                .items_center()
                .justify_between()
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
                                .gap(px(6.))
                                .child(
                                    div()
                                        .truncate()
                                        .text_xs()
                                        .font_weight(FontWeight::SEMIBOLD)
                                        .text_color(t.c(t.t1))
                                        .child(if acct.name.is_empty() {
                                            acct.email.clone()
                                        } else {
                                            acct.name.clone()
                                        }),
                                )
                                .child(badges),
                        )
                        .child(
                            div()
                                .truncate()
                                .text_size(fsz(11.))
                                .text_color(t.c(t.t3))
                                .child(acct.email.clone()),
                        ),
                );

            if !is_owner {
                row = row.child(
                    div()
                        .flex_none()
                        .flex()
                        .items_center()
                        .gap(px(6.))
                        .child(
                            soft(
                                format!("so-host-ban-{}", acct.id),
                                if acct.banned {
                                    w.t("Débannir", "Unban").to_string()
                                } else {
                                    w.t("Bannir", "Ban").to_string()
                                },
                                !acct.banned,
                                t,
                            )
                            .on_click(cx.listener(move |this, _, _, cx| {
                                this.hosting_toggle_ban(id_ban.clone(), next_ban, cx);
                            })),
                        )
                        .child(
                            soft(
                                format!("so-host-del-{}", acct.id),
                                if delete_armed {
                                    w.t("Confirmer ?", "Confirm?").to_string()
                                } else {
                                    w.t("Supprimer", "Delete").to_string()
                                },
                                true,
                                t,
                            )
                            .on_click(cx.listener(move |this, _, _, cx| {
                                this.hosting_delete_account(id_del.clone(), cx);
                            })),
                        ),
                );
            }
            card = card.child(row);
        }
    }

    pane = pane.child(card);
    pane
}

pub(super) fn health_pane(
    pane: Stateful<Div>,
    app: &RooftopApp,
    w: Words,
    t: ThemeTokens,
    cx: &mut Context<RooftopApp>,
) -> Stateful<Div> {
    let (mut pane, snap) = match state_guard(pane, app, w, t, cx) {
        Ok(ok) => ok,
        Err(out) => return out,
    };

    let h = snap.health;
    let ver = snap.version;
    let url_copy = snap.url;
    let cmd_copy = snap.upgrade_command;
    let voice_status = if h.voice_ready { "OK" } else { w.t("Hors ligne", "Offline") };
    let is_copied = |key: &'static str| {
        app.hosting_panel
            .copied_key
            .is_some_and(|(k, at)| k == key && at.elapsed() < Duration::from_secs(2))
    };

    let stat_box = |label: &'static str, value: String| {
        div()
            .flex_1()
            .min_w_0()
            .p_3()
            .rounded(px(10.))
            .bg(t.c(t.s1))
            .border_1()
            .border_color(t.hairline())
            .flex()
            .flex_col()
            .gap(px(2.))
            .child(
                div()
                    .text_size(fsz(18.))
                    .font_weight(FontWeight::BOLD)
                    .text_color(t.c(t.t1))
                    .child(value),
            )
            .child(
                div()
                    .text_size(fsz(10.5))
                    .text_color(t.c(t.t3))
                    .child(label),
            )
    };

    let status_card = section_card("so-host-health-card", t)
        .child(
            div()
                .flex()
                .items_center()
                .justify_between()
                .gap_2()
                .child(
                    div()
                        .flex()
                        .items_center()
                        .gap(px(8.))
                        .child(div().w(px(8.)).h(px(8.)).rounded_full().bg(t.c(t.green)))
                        .child(heading(w.t("Serveur en ligne", "Server online"), t))
                        .child(
                            div()
                                .px(px(7.))
                                .py(px(1.5))
                                .rounded_full()
                                .bg(t.c(t.s3))
                                .text_size(fsz(10.5))
                                .font_weight(FontWeight::SEMIBOLD)
                                .text_color(t.c(t.t2))
                                .child(format!("v{ver}")),
                        ),
                )
                .child(
                    text_button(
                        "so-host-health-refresh",
                        Kind::Soft,
                        w.t("Actualiser", "Refresh"),
                        t,
                    )
                    .on_click(cx.listener(|this, _, _, cx| this.load_hosting_snapshot(true, cx))),
                ),
        )
        .child(
            div()
                .w_full()
                .flex()
                .items_stretch()
                .gap_2()
                .child(stat_box(w.t("En ligne", "Online"), h.online.to_string()))
                .child(stat_box(w.t("En vocal", "In voice"), h.voice.to_string()))
                .child(stat_box(w.t("Comptes locaux", "Local accounts"), h.accounts.to_string()))
                .child(stat_box(w.t("Moteur vocal", "Voice engine"), voice_status.to_string())),
        );

    let copy_row = |btn_id: &'static str, key: &'static str, title: &'static str, value: String| {
        let val_for_click = value.clone();
        let copied = is_copied(key);
        div()
            .w_full()
            .flex()
            .flex_col()
            .gap(px(4.))
            .child(
                div()
                    .text_size(fsz(11.))
                    .font_weight(FontWeight::SEMIBOLD)
                    .text_color(t.c(t.t2))
                    .child(title),
            )
            .child(
                div()
                    .w_full()
                    .px(px(10.))
                    .py(px(7.))
                    .rounded(px(8.))
                    .bg(t.c(t.input_well))
                    .border_1()
                    .border_color(t.hairline())
                    .flex()
                    .items_center()
                    .justify_between()
                    .gap_2()
                    .child(
                        div()
                            .flex_1()
                            .min_w_0()
                            .truncate()
                            .text_xs()
                            .text_color(t.c(t.t1))
                            .child(value),
                    )
                    .child(
                        text_button(
                            btn_id,
                            Kind::Soft,
                            if copied {
                                w.t("Copié", "Copied")
                            } else {
                                w.t("Copier", "Copy")
                            },
                            t,
                        )
                        .on_click(cx.listener(move |this, _, _, cx| {
                            cx.write_to_clipboard(ClipboardItem::new_string(val_for_click.clone()));
                            this.hosting_panel.copied_key = Some((key, Instant::now()));
                            cx.notify();
                        })),
                    ),
            )
    };

    let cur_limit_mb = app.hosting_upload_limit_input.read(cx).as_str().trim().parse::<u32>().ok();
    let upload_source = snap.upload_limit.as_ref().map(|l| l.source.as_str()).unwrap_or("default");
    let preset_btn = |id: &'static str, mb: u32, label: &'static str| {
        let active = cur_limit_mb == Some(mb);
        text_button(
            id,
            if active { Kind::Primary } else { Kind::Soft },
            label,
            t,
        )
        .on_click(cx.listener(move |this, _, _, cx| {
            this.hosting_upload_limit_input.update(cx, |s, cx| s.emplace(&mb.to_string(), cx));
            cx.notify();
        }))
    };
    let upload_card = section_card("so-host-upload-card", t)
        .child(
            div()
                .flex()
                .items_center()
                .justify_between()
                .gap_2()
                .child(heading(w.t("Taille max par fichier", "Max upload size"), t))
                .child(
                    div()
                        .px(px(8.))
                        .py(px(2.))
                        .rounded_full()
                        .bg(t.c(t.s3))
                        .text_size(fsz(10.5))
                        .font_weight(FontWeight::SEMIBOLD)
                        .text_color(t.c(t.t2))
                        .child(if upload_source == "admin" {
                            w.t("Personnalisé", "Custom")
                        } else {
                            w.t("Par défaut", "Default")
                        }),
                ),
        )
        .child(line(
            w.t(
                "Taille maximale autorisée par fichier envoyé sur ce serveur (1 à 10 240 Mo). Effet immédiat.",
                "Maximum file size allowed per upload on this server (1 to 10,240 MB). Applies immediately.",
            )
            .to_string(),
            t,
        ))
        .child(
            div()
                .flex()
                .items_center()
                .gap_2()
                .child(preset_btn("so-host-ul-100", 100, "100 MB"))
                .child(preset_btn("so-host-ul-500", 500, "500 MB"))
                .child(preset_btn("so-host-ul-1100", 1100, "1.1 GB"))
                .child(preset_btn("so-host-ul-2048", 2048, "2 GB")),
        )
        .child(
            div()
                .w_full()
                .flex()
                .items_end()
                .gap_2()
                .child(
                    div().w(px(140.)).flex_none().child(input_field(
                        "so-host-upload-limit-mb",
                        w.t("Taille max en Mo", "Max size in MB"),
                        "500",
                        &app.hosting_upload_limit_input,
                        t,
                    )),
                )
                .child(
                    text_button(
                        "so-host-upload-limit-save",
                        Kind::Primary,
                        w.t("Enregistrer", "Save"),
                        t,
                    )
                    .on_click(cx.listener(|this, _, _, cx| this.hosting_save_upload_limit(cx))),
                ),
        );

    let update_card = section_card("so-host-update-card", t)
        .child(heading(w.t("Adresse et mise à jour Docker", "Address & Docker update"), t))
        .child(line(
            w.t(
                "Partage cette adresse pour ajouter ton serveur dans Rooftop, ou lance la commande ci-dessous sur ton VPS pour le mettre à jour.",
                "Share this address so friends can add your server in Rooftop, or run the command below on your VPS to update.",
            )
            .to_string(),
            t,
        ))
        .child(copy_row(
            "so-host-copy-url",
            "url",
            w.t("Adresse du serveur", "Server URL"),
            url_copy,
        ))
        .child(copy_row(
            "so-host-copy-cmd",
            "cmd",
            w.t("Mettre à jour sur le VPS", "Update on VPS"),
            cmd_copy,
        ));

    pane = pane.child(status_card).child(upload_card).child(update_card);
    pane
}
