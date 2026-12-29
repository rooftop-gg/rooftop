//! Adding a server, in one focused window: a voice room in one click, a new server, an invitation or self-hosted
//! server address, plus a quick link to the full-pane `/list` Discover directory.

use gpui::{Context, Focusable, FontWeight, MouseButton, SharedString, Window, div, prelude::*, px, rgb, rgba};

use crate::{
    assets::icon,
    i18n::Words,
    theme::ThemeTokens,
    ui::{
        AddServerPart, EditableTextState, RooftopApp,
        styled_text_input,
    },
};
use crate::ui::pieces::badge::part_title;
use crate::ui::pieces::modal::modal_card;

/// One part: its name, what acts on it at the right, then its content.
fn part(name: &'static str, right: Option<gpui::AnyElement>, t: ThemeTokens) -> gpui::Div {
    div().flex_none().flex().flex_col().gap(px(8.)).child(
        div()
            .h(px(20.))
            .flex()
            .items_center()
            .gap_2()
            .child(
                part_title(name, t)
                    .flex_1()
                    .min_w_0(),
            )
            .children(right),
    )
}

fn error(app: &RooftopApp, at: AddServerPart, t: ThemeTokens) -> Option<gpui::AnyElement> {
    let (part, text) = app.add_server_error.as_ref()?;
    (*part == at).then(|| {
        div()
            .id("add-space-error")
            .role(gpui::Role::Alert)
            .aria_label(text.clone())
            .flex_none()
            .text_xs()
            .font_weight(FontWeight::MEDIUM)
            .text_color(t.c(t.red))
            .child(text.clone())
            .into_any_element()
    })
}

fn field(id: &'static str, state: &gpui::Entity<EditableTextState>, hint: &'static str, t: ThemeTokens) -> impl IntoElement + Styled {
    styled_text_input(id, state.downgrade(), hint, t.c(t.input_well), t.c(t.border), t.c(t.t1), t.c(t.t3))
        .text_size(crate::theme::fsz(13.))
        .h(px(36.))
        .py(px(9.))
        .px_3()
        .rounded(px(10.))
}

/// Password input masked with bullets (`•`) by default, plus a show/hide eye toggle button.
#[allow(clippy::too_many_arguments)]
fn password_field(
    id: &'static str,
    toggle_id: &'static str,
    state: &gpui::Entity<EditableTextState>,
    hint: &'static str,
    shown: bool,
    w: Words,
    t: ThemeTokens,
    window: &Window,
    cx: &mut Context<RooftopApp>,
) -> gpui::Div {
    let raw_len = state.read(cx).as_str().chars().count();
    let focused = state.focus_handle(cx).is_focused(window);
    let toggle_label = if shown {
        w.t("Masquer le mot de passe", "Hide password")
    } else {
        w.t("Afficher le mot de passe", "Show password")
    };
    let input = if shown {
        styled_text_input(id, state.downgrade(), hint, rgba(0), rgba(0), t.c(t.t1), t.c(t.t3))
            .text_size(crate::theme::fsz(13.))
            .size_full()
            .py(px(9.))
            .pl_3()
            .pr(px(34.))
    } else {
        styled_text_input(id, state.downgrade(), "", rgba(0), rgba(0), rgba(0), rgba(0))
            .caret_color(gpui::rgb_to_hsla(rgba(0)))
            .selection_color(gpui::rgb_to_hsla(rgba(0)))
            .text_size(crate::theme::fsz(13.))
            .size_full()
            .py(px(9.))
            .pl_3()
            .pr(px(34.))
    };
    div()
        .relative()
        .w_full()
        .h(px(36.))
        .rounded(px(10.))
        .bg(t.c(t.input_well))
        .border_1()
        .border_color(if focused { t.c(t.accent_soft) } else { t.c(t.border) })
        .when(!shown, |box_el| {
            box_el.child(
                div()
                    .absolute()
                    .inset_0()
                    .pl_3()
                    .pr(px(36.))
                    .flex()
                    .items_center()
                    .overflow_hidden()
                    .text_size(crate::theme::fsz(13.))
                    .when(raw_len == 0, |row| {
                        row.text_color(t.c(t.t3))
                            .child(hint)
                    })
                    .when(raw_len > 0, |row| {
                        row.text_color(t.c(t.t1))
                            .child("•".repeat(raw_len.min(64)))
                    })
                    .when(focused, |row| {
                        row.child(div().w(px(1.5)).h(px(15.)).ml(px(1.)).bg(t.c(t.t1)))
                    }),
            )
        })
        .child(input)
        .child(
            div()
                .absolute()
                .right(px(5.))
                .top(px(5.))
                .child(
                    crate::ui::pieces::button::icon_button(
                        toggle_id,
                        26.,
                        icon(if shown { "eye-off" } else { "eye" }, 14., t.c(t.t3)),
                        t.c(t.s3),
                    )
                    .role(gpui::Role::Button)
                    .aria_label(toggle_label)
                    .on_mouse_down(MouseButton::Left, |_, _, cx| cx.stop_propagation())
                    .on_click(cx.listener(|this, _, _, cx| {
                        this.selfhost_show_password = !this.selfhost_show_password;
                        cx.notify();
                    })),
                ),
        )
}

fn quiet_btn(id: impl Into<SharedString>, h: f32, t: ThemeTokens) -> gpui::Stateful<gpui::Div> {
    div()
        .id(id.into())
        .role(gpui::Role::Button)
        .flex_none()
        .h(px(h))
        .px(px(if h > 32. { 14. } else { 12. }))
        .rounded(px(if h > 32. { 10. } else { 8. }))
        .bg(t.c(t.s2))
        .border_1()
        .border_color(t.hairline())
        .hover(move |s| s.bg(t.c(t.s3)))
        .flex()
        .items_center()
        .justify_center()
        .text_size(crate::theme::fsz(12.5))
        .font_weight(FontWeight::SEMIBOLD)
        .text_color(t.c(t.t1))
        .cursor_pointer()
}

fn discover_shortcut(w: Words, t: ThemeTokens, cx: &mut Context<RooftopApp>) -> gpui::AnyElement {
    div()
        .id("add-space-open-discover")
        .role(gpui::Role::Button)
        .aria_label(w.t("Parcourir les serveurs publics", "Browse public servers"))
        .w_full()
        .h(px(44.))
        .px(px(13.))
        .rounded(px(12.))
        .bg(t.c(t.s0))
        .border_1()
        .border_color(t.hairline())
        .hover(move |s| s.bg(t.c(t.s2)))
        .cursor_pointer()
        .flex()
        .items_center()
        .gap(px(10.))
        .on_click(cx.listener(|this, _, _, cx| {
            this.leave_add_server("discover_open", cx);
            this.open_discover(cx);
        }))
        .child(icon("globe", 16., t.c(t.accent_soft)))
        .child(
            div()
                .flex_1()
                .min_w_0()
                .text_size(crate::theme::fsz(13.))
                .font_weight(FontWeight::SEMIBOLD)
                .text_color(t.c(t.t1))
                .child(w.t("Parcourir les serveurs publics", "Browse public servers")),
        )
        .child(
            div()
                .px(px(6.))
                .py(px(1.))
                .rounded(px(6.))
                .bg(t.c(t.s2))
                .text_size(crate::theme::fsz(11.))
                .font_weight(FontWeight::SEMIBOLD)
                .text_color(t.c(t.accent_soft))
                .child("/list"),
        )
        .child(icon("chevron-right", 16., t.c(t.t3)))
        .into_any_element()
}

pub(super) fn render_add_space(app: &mut RooftopApp, first: bool, max_w: f32, vp_h: f32, t: ThemeTokens, window: &Window, cx: &mut Context<RooftopApp>) -> impl IntoElement {
    let w = Words::new(app.store.lang);
    let cloud_signed_in = app.has_rooftop_account();
    let is_priv = app.space_private;
    let busy = app.space_creating;
    let focused_selfhost = app.selfhost_pending_password.is_some() || app.selfhost_checking;
    let title = if first {
        w.t("Bienvenue sur Rooftop", "Welcome to Rooftop")
    } else if focused_selfhost {
        w.t("Connecter un serveur", "Connect a server")
    } else if !cloud_signed_in {
        w.t("Serveur auto-hébergé", "Self-hosted server")
    } else {
        w.t("Ajouter un serveur", "Add a server")
    };

    let out = if first {
        div()
            .id("flc-skip")
            .role(gpui::Role::Button)
            .aria_label(w.t("Passer", "Skip"))
            .h(px(30.))
            .px(px(10.))
            .rounded(px(8.))
            .flex()
            .items_center()
            .text_size(crate::theme::fsz(12.5))
            .font_weight(FontWeight::SEMIBOLD)
            .text_color(t.c(t.t3))
            .hover(move |s| s.bg(t.c(t.s2)).text_color(t.c(t.t1)))
            .on_click(cx.listener(|this, _, _, cx| this.complete_first_launch_choice("skipped", cx)))
            .child(w.t("Passer", "Skip"))
    } else {
        div()
            .id("add-space-close")
            .role(gpui::Role::Button)
            .aria_label(w.t("Fermer", "Close"))
            .w(px(28.))
            .h(px(28.))
            .rounded(px(8.))
            .flex()
            .items_center()
            .justify_center()
            .hover(move |s| s.bg(t.c(t.s2)))
            .on_click(cx.listener(|this, _, _, cx| this.close_active_modal(cx)))
            .child(icon("x", 15., t.c(t.t3)))
    };
    let head = div()
        .flex_none()
        .h(px(56.))
        .pl(px(20.))
        .pr(px(14.))
        .border_b_1()
        .border_color(t.hairline())
        .flex()
        .items_center()
        .child(
            div()
                .flex_1()
                .min_w_0()
                .text_size(crate::theme::fsz(16.))
                .font_weight(FontWeight::BOLD)
                .text_color(t.c(t.t1))
                .truncate()
                .child(title),
        )
        .child(out.flex_none().cursor_pointer());

    let quick_name = if busy { w.t("Création…", "Creating…") } else { w.t("Lancer un salon vocal", "Start a voice room") };
    let quick = div()
        .id("flc-quick-voice")
        .role(gpui::Role::Button)
        .aria_label(quick_name)
        .w_full()
        .px(px(13.))
        .py(px(11.))
        .rounded(px(12.))
        .bg(t.ca(t.accent, 0x24))
        .border_1()
        .border_color(t.ca(t.accent, 0x8C))
        .when(!busy, |s| s.cursor_pointer().hover(move |h| h.border_color(t.c(t.accent)).bg(t.ca(t.accent, 0x38))))
        .flex()
        .items_center()
        .gap_3()
        .on_click(cx.listener(move |this, _, _, cx| this.launch_quick_voice_room(first, true, cx)))
        .child(icon("audio-lines", 18., t.c(t.accent_soft)))
        .child(
            div()
                .flex_1()
                .min_w_0()
                .flex()
                .flex_col()
                .gap(px(2.))
                .child(
                    div()
                        .text_sm()
                        .line_height(crate::theme::fsz(18.))
                        .font_weight(FontWeight::SEMIBOLD)
                        .text_color(t.c(t.t1))
                        .child(quick_name),
                )
                .child(div().text_xs().line_height(crate::theme::fsz(16.)).text_color(t.c(t.t3)).child(w.t(
                    "Salon privé en 1 clic : tu entres en vocal et le lien Web est copié.",
                    "Private room in 1 click: join voice and copy a Web link for a friend.",
                ))),
        )
        .child(icon("chevron-right", 18., t.c(t.t3)));

    let access = |id: &'static str, private: bool, label: &'static str| {
        let on = is_priv == private;
        div()
            .id(id)
            .role(gpui::Role::Button)
            .aria_label(label)
            .aria_selected(on)
            .flex_1()
            .min_w_0()
            .h_full()
            .px(px(6.))
            .rounded(px(8.))
            .bg(if on { t.c(t.s3) } else { gpui::rgba(0) })
            .flex()
            .items_center()
            .justify_center()
            .text_size(crate::theme::fsz(12.5))
            .font_weight(FontWeight::SEMIBOLD)
            .text_color(if on { t.c(t.t1) } else { t.c(t.t3) })
            .hover(move |s| s.text_color(t.c(t.t1)))
            .cursor_pointer()
            .child(div().truncate().child(label))
    };
    let segments = div()
        .flex_1()
        .min_w_0()
        .h(px(36.))
        .p(px(3.))
        .rounded(px(10.))
        .border_1()
        .border_color(t.hairline())
        .bg(t.c(t.input_well))
        .flex()
        .child(
            access("add-space-private", true, w.t("Privé, sur invitation", "Private, invite only")).on_click(cx.listener(
                |this, _, _, cx| {
                    this.space_private = true;
                    cx.notify();
                },
            )),
        )
        .child(access("add-space-public", false, w.t("Public", "Public")).on_click(cx.listener(|this, _, _, cx| {
            this.space_private = false;
            cx.notify();
        })));
    let create = part(w.t("Créer un serveur", "Create a server"), None, t)
        .child(field("add-space-name", &app.space_name_input, w.t("Nom du serveur", "Server name"), t).w_full())
        .child(
            div().flex().items_center().gap(px(8.)).child(segments).child(
                div()
                    .id("add-space-submit")
                    .role(gpui::Role::Button)
                    .aria_label(w.t("Créer", "Create"))
                    .flex_none()
                    .h(px(36.))
                    .px(px(14.))
                    .rounded(px(10.))
                    .bg(if busy { t.ca(t.accent, 0x80) } else { t.c(t.accent) })
                    .when(!busy, |s| s.cursor_pointer().hover(move |h| h.bg(t.c(t.main_hover))))
                    .flex()
                    .items_center()
                    .justify_center()
                    .text_size(crate::theme::fsz(12.5))
                    .font_weight(FontWeight::SEMIBOLD)
                    .text_color(rgb(0xFFFFFF)) // design-ok: white on a filled tile or button, on every theme
                    .on_click(cx.listener(|this, _, _, cx| this.submit_create_space(cx)))
                    .child(if busy { w.t("Création…", "Creating…") } else { w.t("Créer", "Create") }),
            ),
        )
        .children(error(app, AddServerPart::Create, t));

    let pending_pw = app.selfhost_pending_password.clone();
    let join_title = if cloud_signed_in {
        w.t("Rejoindre", "Join")
    } else {
        w.t("Adresse du serveur", "Server address")
    };
    let join_hint = if cloud_signed_in {
        w.t("Lien d'invitation ou adresse d'un serveur", "Invite link or server address")
    } else {
        w.t("https://chat.exemple.com", "https://chat.example.com")
    };
    let join = part(join_title, None, t)
        .when(!cloud_signed_in, |col| {
            col.child(
                div()
                    .text_size(crate::theme::fsz(12.))
                    .text_color(t.c(t.t3))
                    .child(w.t(
                        "Connecte-toi directement avec un compte local sur ton serveur, sans compte rooftop.gg.",
                        "Sign in directly with a local account on your server, no rooftop.gg account required.",
                    )),
            )
        })
        .child(
            div()
                .flex()
                .items_center()
                .gap(px(8.))
                .child(
                    field(
                        "add-space-invite",
                        &app.space_invite_input,
                        join_hint,
                        t,
                    )
                    .flex_1()
                    .min_w_0(),
                )
                .child(
                    quiet_btn("add-space-join", 36., t)
                        .aria_label(if cloud_signed_in { w.t("Rejoindre", "Join") } else { w.t("Continuer", "Continue") })
                        .when(app.selfhost_checking, |s| s.opacity(0.6))
                        .on_click(cx.listener(|this, _, _, cx| this.submit_join_space(cx)))
                        .child(if cloud_signed_in { w.t("Rejoindre", "Join") } else { w.t("Continuer", "Continue") }),
                ),
        )
        .when_some(pending_pw, |box_el, pending| {
            let show_mode_tabs = pending.require_account
                && pending.pending_cookie.is_none()
                && pending.auth.email_password
                && pending.auth.email_code;
            let is_pw_mode = matches!(
                pending.mode,
                crate::ui::SelfHostAuthMode::PasswordSignIn | crate::ui::SelfHostAuthMode::PasswordSignUp
            );
            let is_signup = pending.mode == crate::ui::SelfHostAuthMode::PasswordSignUp;
            let submit_label = if pending.busy {
                w.t("Connexion…", "Signing in…")
            } else if !pending.require_account {
                w.t("Se connecter", "Connect")
            } else if pending.pending_cookie.is_some() {
                w.t("Valider le pseudo", "Save handle")
            } else if pending.mode == crate::ui::SelfHostAuthMode::EmailCode && !pending.otp_sent {
                w.t("Envoyer le code", "Send code")
            } else if is_signup {
                w.t("Créer le compte", "Create account")
            } else {
                w.t("Se connecter", "Sign in")
            };
            let mode_tab = |id: &'static str, active: bool, label: &'static str| {
                div()
                    .id(id)
                    .role(gpui::Role::Button)
                    .aria_label(label)
                    .aria_selected(active)
                    .flex_1()
                    .h_full()
                    .px(px(6.))
                    .rounded(px(8.))
                    .bg(if active { t.c(t.s3) } else { gpui::rgba(0) })
                    .flex()
                    .items_center()
                    .justify_center()
                    .text_size(crate::theme::fsz(12.))
                    .font_weight(FontWeight::SEMIBOLD)
                    .text_color(if active { t.c(t.t1) } else { t.c(t.t3) })
                    .cursor_pointer()
                    .child(div().truncate().child(label))
            };
            box_el.child(
                div()
                    .p(px(12.))
                    .rounded(px(12.))
                    .bg(t.c(t.s1))
                    .border_1()
                    .border_color(t.hairline())
                    .flex()
                    .flex_col()
                    .gap(px(8.))
                    .child(
                        div()
                            .flex()
                            .items_center()
                            .justify_between()
                            .gap(px(8.))
                            .child(
                                div()
                                    .flex_1()
                                    .min_w_0()
                                    .text_size(crate::theme::fsz(12.5))
                                    .font_weight(FontWeight::SEMIBOLD)
                                    .text_color(t.c(t.t1))
                                    .truncate()
                                    .child(format!(
                                        "{} · {}",
                                        pending.name,
                                        crate::store::custom_server_host(&pending.base)
                                    )),
                            )
                            .when(pending.admin.is_some(), |row| {
                                row.child(
                                    div()
                                        .flex_none()
                                        .px(px(7.))
                                        .py(px(2.))
                                        .rounded(px(999.))
                                        .bg(t.ca(t.green, 0x22))
                                        .text_size(crate::theme::fsz(11.))
                                        .font_weight(FontWeight::SEMIBOLD)
                                        .text_color(t.c(t.green))
                                        .child(w.t("Propriétaire", "Owner")),
                                )
                            })
                            .when(pending.require_account && pending.admin.is_none(), |row| {
                                row.child(
                                    div()
                                        .flex_none()
                                        .px(px(7.))
                                        .py(px(2.))
                                        .rounded(px(999.))
                                        .bg(t.ca(t.accent, 0x22))
                                        .text_size(crate::theme::fsz(11.))
                                        .font_weight(FontWeight::SEMIBOLD)
                                        .text_color(t.c(t.accent_soft))
                                        .child(w.t("Compte local", "Local account")),
                                )
                            }),
                    )
                    .when(pending.require_account, |card| {
                        card.child(
                            div()
                                .text_size(crate::theme::fsz(11.5))
                                .text_color(t.c(t.t3))
                                .child(w.t(
                                    "Compte local isolé sur ce serveur (jamais partagé avec rooftop.gg).",
                                    "Isolated local account on this server (never shared with rooftop.gg).",
                                )),
                        )
                    })
                    .when(show_mode_tabs, |card| {
                        card.child(
                            div()
                                .h(px(32.))
                                .p(px(3.))
                                .rounded(px(10.))
                                .border_1()
                                .border_color(t.hairline())
                                .bg(t.c(t.input_well))
                                .flex()
                                .child(mode_tab("selfhost-mode-pw", is_pw_mode, w.t("Mot de passe", "Password")).on_click(cx.listener(|this, _, _, cx| {
                                    this.set_selfhost_auth_mode(crate::ui::SelfHostAuthMode::PasswordSignIn, cx);
                                })))
                                .child(mode_tab("selfhost-mode-otp", !is_pw_mode, w.t("Code e-mail", "Email code")).on_click(cx.listener(|this, _, _, cx| {
                                    this.set_selfhost_auth_mode(crate::ui::SelfHostAuthMode::EmailCode, cx);
                                }))),
                        )
                    })
                    .when(pending.require_account && pending.pending_cookie.is_none() && is_pw_mode, |card| {
                        card.child(
                            div()
                                .h(px(30.))
                                .p(px(2.))
                                .rounded(px(8.))
                                .border_1()
                                .border_color(t.hairline())
                                .bg(t.c(t.input_well))
                                .flex()
                                .child(mode_tab("selfhost-pw-signin", !is_signup, w.t("Connexion", "Sign in")).on_click(cx.listener(|this, _, _, cx| {
                                    this.set_selfhost_auth_mode(crate::ui::SelfHostAuthMode::PasswordSignIn, cx);
                                })))
                                .child(mode_tab("selfhost-pw-signup", is_signup, w.t("Créer un compte", "Create account")).on_click(cx.listener(|this, _, _, cx| {
                                    this.set_selfhost_auth_mode(crate::ui::SelfHostAuthMode::PasswordSignUp, cx);
                                }))),
                        )
                    })
                    .when(pending.require_account && pending.pending_cookie.is_none(), |card| {
                        card.child(
                            field(
                                "add-space-selfhost-email",
                                &app.selfhost_email_input,
                                w.t("ton@email.com", "you@example.com"),
                                t,
                            )
                            .w_full(),
                        )
                    })
                    .when(pending.require_account && pending.pending_cookie.is_none() && is_pw_mode, |card| {
                        card.child(password_field(
                            "add-space-selfhost-acct-pw",
                            "add-space-selfhost-acct-pw-eye",
                            &app.selfhost_account_pw_input,
                            w.t("Mot de passe du compte", "Account password"),
                            app.selfhost_show_password,
                            w,
                            t,
                            window,
                            cx,
                        ))
                    })
                    .when(pending.require_account && pending.pending_cookie.is_none() && pending.mode == crate::ui::SelfHostAuthMode::EmailCode && pending.otp_sent, |card| {
                        card.child(
                            field(
                                "add-space-selfhost-otp",
                                &app.selfhost_otp_input,
                                w.t("Code à 6 chiffres", "6-digit code"),
                                t,
                            )
                            .w_full(),
                        )
                    })
                    .when(
                        pending.require_account
                            && (pending.pending_cookie.is_some()
                                || is_signup
                                || (pending.mode == crate::ui::SelfHostAuthMode::EmailCode && pending.otp_sent)),
                        |card| {
                            card.child(
                                field(
                                    "add-space-selfhost-handle",
                                    &app.selfhost_handle_input,
                                    w.t("Pseudo sur ce serveur (3 à 16 car.)", "Handle on this server (3 to 16 chars)"),
                                    t,
                                )
                                .w_full(),
                            )
                        },
                    )
                    .when(pending.require_server_password, |card| {
                        card.child(password_field(
                            "add-space-selfhost-pw",
                            "add-space-selfhost-pw-eye",
                            &app.selfhost_password_input,
                            w.t("Mot de passe du serveur", "Server password"),
                            app.selfhost_show_password,
                            w,
                            t,
                            window,
                            cx,
                        ))
                    })
                    .child(
                        div()
                            .flex()
                            .items_center()
                            .gap(px(8.))
                            .child(
                                crate::ui::pieces::button::text_button(
                                    "add-space-selfhost-pw-submit",
                                    crate::ui::pieces::button::Kind::Accent,
                                    submit_label,
                                    t,
                                )
                                .flex_1()
                                .h(px(36.))
                                .px(px(14.))
                                .rounded(px(10.))
                                .text_size(crate::theme::fsz(12.5))
                                .when(pending.busy, |b| b.opacity(0.6))
                                .on_click(cx.listener(|this, _, _, cx| this.submit_selfhost_password(cx))),
                            )
                            .child(
                                quiet_btn("add-space-selfhost-pw-cancel", 36., t)
                                    .aria_label(w.t("Annuler", "Cancel"))
                                    .on_click(cx.listener(|this, _, _, cx| this.cancel_selfhost_password(cx)))
                                    .child(w.t("Annuler", "Cancel")),
                            ),
                    ),
            )
        })
        .children(error(app, AddServerPart::Join, t));

    modal_card(480., max_w, t)
        .id("add-space-modal")
        .role(gpui::Role::Dialog)
        .aria_label(title)
        .max_h(px((vp_h - 32.0).max(120.0)))
        .on_mouse_down(MouseButton::Left, |_, _, cx| cx.stop_propagation())
        .child(head)
        .child(
            div()
                .id("add-space-body")
                .min_h_0()
                .overflow_y_scroll()
                .px_5()
                .pt(px(16.))
                .pb(px(20.))
                .flex()
                .flex_col()
                .gap(px(16.))
                .when(cloud_signed_in && !focused_selfhost, |body| {
                    body.child(div().flex_none().flex().flex_col().gap(px(8.)).child(quick).children(error(app, AddServerPart::Quick, t)))
                        .child(create)
                })
                .child(join)
                .when(cloud_signed_in && !focused_selfhost && !app.http.front_url.trim().is_empty(), |el| el.child(discover_shortcut(w, t, cx))),
        )
}
