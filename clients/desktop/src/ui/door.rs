//! The door: one screen for the three steps of the sign-in (the address, the code, the handle). The logo holds still,
//! and the address once given stays on one line above the step at hand, with the way back to it.
use gpui::{
    BoxShadow, Context, Entity, Focusable, FontWeight, MouseButton, Role, Window, WindowControlArea,
    accesskit::Live, div, point, prelude::*, px, rgb, rgba,
};
use gpui_ce_elements::editable_text::EditableTextState;

use crate::{
    assets::{brand_svg, icon},
    i18n::{self, Words},
    theme::{PaletteId, ThemeTokens},
    ui::{
        DoorStep, ModalKind, RooftopApp,
        app::sign_in::CODE_LENGTH,
        chrome::{BarSide, render_window_buttons},
        menu::{MenuKind, new_anchor_slot, track_anchor_bounds},
        styled_text_input,
    },
};

/// The bar the window is dragged by, over the door.
const BAR_H: f32 = 44.;

/// Where the logo starts, from the top of the window: the same measure as `--door-top` on the web.
fn door_top(window_h: f32) -> f32 {
    ((window_h - 540.) * 0.7).clamp(20., 200.)
}

/// A field of the door, its text in the middle.
fn door_input(
    id: &'static str,
    entity: &Entity<EditableTextState>,
    placeholder: &'static str,
    t: ThemeTokens,
    cx: &Context<RooftopApp>,
) -> impl IntoElement + use<> {
    let is_empty = entity.read(cx).as_str().is_empty();
    div()
        .relative()
        .w_full()
        .h(px(40.))
        .rounded(px(10.))
        .bg(t.c(t.input_well))
        .border_1()
        .border_color(t.c(t.accent_soft))
        .when(is_empty, |box_el| {
            box_el.child(
                div()
                    .absolute()
                    .inset_0()
                    .flex()
                    .items_center()
                    .justify_center()
                    .text_size(crate::theme::fsz(14.))
                    .text_color(t.c(t.t3))
                    .child(placeholder),
            )
        })
        .child(
            styled_text_input(id, entity.downgrade(), "", rgba(0), rgba(0), t.c(t.t1), rgba(0))
                .size_full()
                .px(if id == "door-email" { px(34.) } else { px(16.) })
                .py(px(9.))
                .text_center()
                .text_size(crate::theme::fsz(14.)),
        )
}

/// What the step at hand asks for, and the line that explains it.
fn step_heading(title: &'static str, line: &'static str, t: ThemeTokens) -> impl IntoElement {
    div()
        .w_full()
        .flex()
        .flex_col()
        .items_center()
        .gap(px(7.))
        .child(
            div()
                .text_size(crate::theme::fsz(24.))
                .line_height(crate::theme::fsz(28.))
                .font_weight(FontWeight::BOLD)
                .text_color(t.c(t.t1))
                .child(title),
        )
        .child(
            div()
                .w_full()
                .mb(px(4.))
                .text_center()
                .text_size(crate::theme::fsz(14.))
                .text_color(t.c(t.t3))
                .child(line),
        )
}

/// The one main button of the step.
fn main_button(id: &'static str, label: &'static str, off: bool, t: ThemeTokens) -> gpui::Stateful<gpui::Div> {
    div()
        .id(id)
        .role(Role::Button)
        .aria_label(label)
        .w_full()
        .h(px(40.))
        .rounded(px(10.))
        .bg(t.c(t.accent))
        .when(off, |d| d.opacity(0.5).cursor_default())
        .when(!off, |d| d.cursor_pointer().hover(move |s| s.bg(t.c(t.main_hover))))
        .flex()
        .items_center()
        .justify_center()
        .text_size(crate::theme::fsz(14.))
        .font_weight(FontWeight::SEMIBOLD)
        .text_color(t.c(t.accent_ink))
        .child(label)
}

/// Why it was refused, under the field it is about.
fn refusal(app: &RooftopApp, t: ThemeTokens) -> Option<impl IntoElement + use<>> {
    app.door_error.clone().map(|err| {
        div()
            .id("door-error")
            .role(Role::Status)
            .aria_live(Live::Polite)
            .aria_label(err.clone())
            .w_full()
            .text_center()
            .text_size(crate::theme::fsz(13.))
            .text_color(t.c(t.red_hi))
            .child(err)
    })
}

/// The address given, folded into one line; « Change » goes back to it.
fn given_address(id: &'static str, email: &str, app: &RooftopApp, t: ThemeTokens, cx: &Context<RooftopApp>) -> impl IntoElement + use<> {
    let w = Words::new(app.store.lang);
    let shown = if app.store.streamer_mode { crate::store::mask_email(email) } else { email.to_string() };
    div()
        .w_full()
        .h(px(38.))
        .px(px(13.))
        .rounded(px(10.))
        .bg(t.c(t.s2))
        .flex()
        .items_center()
        .gap(px(9.))
        .text_size(crate::theme::fsz(14.))
        .child(icon("check", 16., t.c(t.green)))
        .child(div().flex_1().min_w_0().truncate().text_color(t.c(t.t2)).child(shown))
        .child(
            div()
                .id(id)
                .role(Role::Button)
                .aria_label(w.t("Changer", "Change"))
                .flex_none()
                .h_full()
                .flex()
                .items_center()
                .font_weight(FontWeight::SEMIBOLD)
                .text_color(t.c(t.accent_soft))
                .cursor_pointer()
                .hover(move |s| s.text_color(t.c(t.t1)))
                .on_click(cx.listener(|this, _, _, cx| this.door_back(cx)))
                .child(w.t("Changer", "Change")),
        )
}

pub fn render_door(
    app: &mut RooftopApp,
    window: &mut Window,
    cx: &mut Context<RooftopApp>,
) -> impl IntoElement {
    let w = Words::new(app.store.lang);
    let lang_rect = new_anchor_slot();
    let lang_rect_c = lang_rect.clone();
    // The door is always dark, whatever the theme of the account.
    let t = ThemeTokens::for_palette(PaletteId::Obsidian);
    let (t1, t2, t3, border) = (t.c(t.t1), t.c(t.t2), t.c(t.t3), t.c(t.border));

    let step = div().w_full().flex().flex_col().items_center().gap(px(11.));
    let form_content = match app.door_step {
        DoorStep::Email => {
            let current_email_trimmed = app.email_input.read(cx).as_str().trim().to_string();
            let current_email_norm = current_email_trimmed.to_ascii_lowercase();
            let recent_emails = app.store.recent_emails.clone();
            let masked = app.store.streamer_mode;
            step
                .child(step_heading(w.account_title(), w.account_line(), t))
                .when(!recent_emails.is_empty(), |col| {
                    col.child(
                        div()
                            .w_full()
                                                        .flex()
                            .flex_col()
                            .gap(px(5.))
                            .child(
                                div()
                                    .w_full()
                                    .text_center()
                                    .text_size(crate::theme::fsz(11.5))
                                    .font_weight(FontWeight::SEMIBOLD)
                                    .text_color(t3)
                                    .child(w.t("Comptes récents sur cet appareil", "Recent on this device")),
                            )
                            .children(recent_emails.into_iter().enumerate().map(|(idx, saved)| {
                                let active = saved.eq_ignore_ascii_case(&current_email_norm);
                                let display = if masked {
                                    crate::store::mask_email(&saved)
                                } else {
                                    saved.clone()
                                };
                                let pick_email = saved.clone();
                                let forget_email = saved;
                                div()
                                    .w_full()
                                    .flex()
                                    .items_center()
                                    .gap(px(4.))
                                    .child(
                                        div()
                                            .id(("door-recent-pick", idx))
                                            .flex_1()
                                            .min_w_0()
                                            .h(px(32.))
                                            .px_3()
                                            .rounded(px(8.))
                                            .bg(if active { t.ca(t.accent, 0x2E) } else { t.c(t.s1) })
                                            .border_1()
                                            .border_color(if active { t.c(t.accent_soft) } else { border })
                                            .hover(move |s| s.bg(t.c(t.s3)).text_color(t1))
                                            .cursor_pointer()
                                            .flex()
                                            .items_center()
                                            .text_size(crate::theme::fsz(12.5))
                                            .text_color(if active { t1 } else { t2 })
                                            .truncate()
                                            .on_click(cx.listener(move |this, _, window, cx| {
                                                if this.store.streamer_mode {
                                                    if !this.door_busy {
                                                        this.email_input.update(cx, |s, cx| s.emplace("", cx));
                                                        this.submit_email_otp_for(pick_email.clone(), cx);
                                                    }
                                                    return;
                                                }
                                                let val = pick_email.clone();
                                                this.email_input.update(cx, |s, cx| s.emplace(&val, cx));
                                                this.door_error = None;
                                                window.focus(&this.email_input.focus_handle(cx), cx);
                                                cx.notify();
                                            }))
                                            .child(display),
                                    )
                                    .child(
                                        div()
                                            .id(("door-recent-forget", idx))
                                            .w(px(28.))
                                            .h(px(32.))
                                            .rounded(px(8.))
                                            .bg(t.c(t.s1))
                                            .border_1()
                                            .border_color(border)
                                            .hover(move |s| s.bg(t.ca(t.red, 0x30)).border_color(t.c(t.red)).text_color(t1))
                                            .cursor_pointer()
                                            .flex()
                                            .items_center()
                                            .justify_center()
                                            .text_size(crate::theme::fsz(13.))
                                            .text_color(t3)
                                            .on_click(cx.listener(move |this, _, window, cx| {
                                                let cur = this.email_input.read(cx).as_str().trim().to_string();
                                                this.store.forget_recent_email(&forget_email);
                                                if this.store.account_cookie.is_none()
                                                    && this.store.saved_email.eq_ignore_ascii_case(&forget_email)
                                                {
                                                    this.store.saved_email.clear();
                                                }
                                                this.store.save();
                                                if cur.eq_ignore_ascii_case(&forget_email) {
                                                    this.email_input.update(cx, |s, cx| s.emplace("", cx));
                                                    window.focus(&this.email_input.focus_handle(cx), cx);
                                                }
                                                cx.notify();
                                            }))
                                            .child("×"),
                                    )
                            })),
                    )
                })
                .child(
                    div()
                        .relative()
                        .w_full()
                        .child(door_input("door-email", &app.email_input, w.email_placeholder(), t, cx))
                        .when(!current_email_trimmed.is_empty(), |wrap| {
                            wrap.child(
                                div()
                                    .id("door-email-clear")
                                    .absolute()
                                    .right(px(7.))
                                    .top(px(7.))
                                    .w(px(26.))
                                    .h(px(26.))
                                    .rounded(px(8.))
                                    .hover(move |s| s.bg(t.c(t.s3)).text_color(t1))
                                    .cursor_pointer()
                                    .flex()
                                    .items_center()
                                    .justify_center()
                                    .text_size(crate::theme::fsz(16.))
                                    .text_color(t3)
                                    .on_mouse_down(
                                        MouseButton::Left,
                                        cx.listener(|this, _, window, cx| {
                                            cx.stop_propagation();
                                            this.email_input.update(cx, |s, cx| s.emplace("", cx));
                                            this.door_error = None;
                                            window.focus(&this.email_input.focus_handle(cx), cx);
                                            cx.notify();
                                        }),
                                    )
                                    .child("×"),
                            )
                        }),
                )
                .children(refusal(app, t))
                .when_some(
                    if masked {
                        None
                    } else {
                        crate::store::suggest_email_typo(&current_email_trimmed)
                    },
                    |col, suggested| {
                        let apply_email = suggested.clone();
                        col.child(
                            div()
                                .id("door-email-typo")
                                .w_full()
                                .px_3()
                                .py(px(6.))
                                .rounded(px(8.))
                                .bg(t.ca(t.accent, 0x20))
                                .border_1()
                                .border_color(t.ca(t.accent_soft, 0x58))
                                .flex()
                                .flex_wrap()
                                .items_center()
                                .justify_center()
                                .gap_1()
                                .text_size(crate::theme::fsz(13.))
                                .text_color(t2)
                                .child(w.t("Tu voulais dire", "Did you mean"))
                                .child(
                                    div()
                                        .id("door-email-typo-apply")
                                        .font_weight(FontWeight::BOLD)
                                        .underline()
                                        .text_color(t.c(t.accent_soft))
                                        .hover(move |s| s.text_color(t1))
                                        .cursor_pointer()
                                        .on_click(cx.listener(move |this, _, window, cx| {
                                            let val = apply_email.clone();
                                            this.email_input.update(cx, |s, cx| s.emplace(&val, cx));
                                            this.door_error = None;
                                            window.focus(&this.email_input.focus_handle(cx), cx);
                                            cx.notify();
                                        }))
                                        .child(suggested),
                                )
                                .child("?"),
                        )
                    },
                )
                .child(
                    div()
                        .id("door-remember-email")
                        .flex()
                        .items_center()
                        .justify_center()
                        .gap_2()
                        .py(px(2.))
                        .cursor_pointer()
                        .text_size(crate::theme::fsz(13.))
                        .text_color(t2)
                        .hover(move |s| s.text_color(t1))
                        .on_click(cx.listener(|this, _, _, cx| {
                            this.door_remember_email = !this.door_remember_email;
                            cx.notify();
                        }))
                        .child(
                            div()
                                .w(px(16.))
                                .h(px(16.))
                                .rounded(px(4.5))
                                .bg(t.c(if app.door_remember_email { t.accent } else { t.input_well }))
                                .border_1()
                                .border_color(t.c(if app.door_remember_email { t.accent_soft } else { t.border }))
                                .flex()
                                .items_center()
                                .justify_center()
                                .when(app.door_remember_email, |box_el| {
                                    box_el.child(icon("check", 11., t.c(t.accent_ink)))
                                }),
                        )
                        .child(w.t(
                            "Mémoriser mon e-mail sur cet appareil",
                            "Remember my email on this device",
                        )),
                )
                .child(
                    main_button(
                        "door-send-code",
                        if app.door_busy { w.t("Envoi…", "Sending…") } else { w.send_code() },
                        app.door_busy,
                        t,
                    )
                    .on_click(cx.listener(|this, _, _, cx| this.submit_email_otp(cx))),
                )
                .child(
                    div()
                        .flex()
                        .flex_wrap()
                        .items_center()
                        .justify_center()
                        .text_size(crate::theme::fsz(13.))
                        .text_color(t3)
                        .child(w.t("En continuant, tu acceptes les ", "By continuing, you accept the "))
                        .child(
                            div()
                                .id("door-rules-link")
                                .underline()
                                .text_color(t1)
                                .cursor_pointer()
                                .hover(move |s| s.text_color(t.c(t.accent_soft)))
                                .on_click(|_, _, _| crate::os_shell::open_external("https://rooftop.gg/rules"))
                                .child(w.t("règles de la communauté", "community rules")),
                        )
                        .child("."),
                )
                .child(
                    div()
                        .pt(px(8.))
                        .flex()
                        .flex_wrap()
                        .items_center()
                        .justify_center()
                        .gap(px(12.))
                        .child(
                            div()
                                .id("door-selfhost")
                                .role(Role::Button)
                                .aria_label(w.t(
                                    "Serveur auto-hébergé uniquement ?",
                                    "Self-hosted server only?",
                                ))
                                .cursor_pointer()
                                .text_xs()
                                .text_color(t3)
                                .hover(move |s| s.text_color(t1).underline())
                                .on_click(cx.listener(|this, _, _, cx| this.open_add_space_modal(cx)))
                                .child(w.t(
                                    "Serveur auto-hébergé uniquement ?",
                                    "Self-hosted server only?",
                                )),
                        )
                        .when(!app.store.custom_servers.is_empty(), |row| {
                            row.child(
                                div()
                                    .id("door-back-servers")
                                    .role(Role::Button)
                                    .aria_label(w.t("Retourner à mes serveurs", "Back to my servers"))
                                    .cursor_pointer()
                                    .text_xs()
                                    .font_weight(FontWeight::SEMIBOLD)
                                    .text_color(t.c(t.accent_soft))
                                    .hover(move |s| s.text_color(t1))
                                    .on_click(cx.listener(|this, _, _, cx| {
                                        if let Some(first_custom) = this.store.custom_servers.first().cloned() {
                                            this.open_space(first_custom.url);
                                            cx.notify();
                                        }
                                    }))
                                    .child(w.t("Retourner à mes serveurs", "Back to my servers")),
                            )
                        }),
                )
        }

        DoorStep::Code => {
            let email = if app.door_active_email.trim().is_empty() {
                app.email_input.read(cx).as_str().trim().to_string()
            } else {
                app.door_active_email.trim().to_string()
            };
            let webmail_hint = if app.store.streamer_mode { None } else { crate::store::webmail_hint_for(&email) };
            let digits: Vec<char> = app.door_code.typed.chars().collect();
            let refused = app.door_code.refused();
            let focused = app.otp_input.focus_handle(cx).is_focused(window);
            let cooldown_left = app
                .door_otp_cooldown_until
                .and_then(|until| until.checked_duration_since(std::time::Instant::now()))
                .map(|d| d.as_secs() + u64::from(d.subsec_nanos() > 0))
                .unwrap_or(0);
            step
                .child(step_heading(w.code_title(), w.code_line(), t))
                .child(given_address("door-back-email", &email, app, t, cx))
                // The six boxes show the code; the one field over them takes the keys and the paste.
                .child(
                    div()
                        .relative()
                        .w_full()
                        .h(px(46.))
                        .child(
                            div().size_full().flex().items_center().gap(px(7.)).children((0..CODE_LENGTH).map(|idx| {
                                let ch = digits.get(idx).copied();
                                div()
                                    .id(("door-otp-slot", idx))
                                    .flex_1()
                                    .h_full()
                                    .rounded(px(10.))
                                    .bg(t.c(t.input_well))
                                    .border_1()
                                    .border_color(t.c(if refused {
                                        t.red
                                    } else if focused && idx == digits.len() {
                                        t.accent_soft
                                    } else if ch.is_some() {
                                        t.s4
                                    } else {
                                        t.border
                                    }))
                                    .flex()
                                    .items_center()
                                    .justify_center()
                                    .text_size(crate::theme::fsz(20.))
                                    .font_weight(FontWeight::BOLD)
                                    .text_color(t1)
                                    .child(ch.map(String::from).unwrap_or_default())
                            })),
                        )
                        .child(
                            div().absolute().inset_0().child(
                                styled_text_input("door-otp", app.otp_input.downgrade(), "", rgba(0), rgba(0), rgba(0), rgba(0))
                                    .selection_color(gpui::rgb_to_hsla(rgba(0)))
                                    .size_full(),
                            ),
                        ),
                )
                .children(refusal(app, t))
                .child(
                    main_button(
                        "door-verify-otp",
                        if app.door_busy { w.t("Vérification…", "Verifying…") } else { w.send_code() },
                        app.door_busy || !app.door_code.can_send(),
                        t,
                    )
                    .on_click(cx.listener(|this, _, _, cx| this.submit_verify_otp(cx))),
                )
                .when_some(webmail_hint, |col, (provider, url)| {
                    let open_label = match app.store.lang {
                        i18n::Lang::Fr => format!("Ouvrir {provider}"),
                        i18n::Lang::En => crate::i18n::say("Open {0}").replace("{0}", provider),
                    };
                    col.child(
                        div()
                            .id("door-open-webmail")
                            .h(px(22.))
                            .cursor_pointer()
                            .flex()
                            .items_center()
                            .gap(px(7.))
                            .text_size(crate::theme::fsz(13.))
                            .font_weight(FontWeight::SEMIBOLD)
                            .text_color(t.c(t.accent_soft))
                            .hover(move |s| s.text_color(t1))
                            .on_click(move |_, _, _| crate::os_shell::open_external(url))
                            .child(icon("external-link", 13., t.c(t.accent_soft)))
                            .child(open_label),
                    )
                })
                .child(
                    div()
                        .flex()
                        .flex_wrap()
                        .items_center()
                        .justify_center()
                        .gap(px(4.))
                        .text_size(crate::theme::fsz(13.))
                        .text_color(t3)
                        .child(if cooldown_left > 0 {
                            match app.store.lang {
                                i18n::Lang::Fr => format!("Renvoyer le code dans {cooldown_left} s"),
                                i18n::Lang::En => crate::i18n::say("Resend the code in {0}s").replace("{0}", &cooldown_left.to_string()),
                            }
                        } else {
                            w.t("Rien reçu ? Vérifie tes spams.", "Nothing yet? Check your spam.").to_string()
                        })
                        .when(cooldown_left == 0, |row| {
                            row.child(
                                div()
                                    .id("door-resend-otp")
                                    .font_weight(FontWeight::SEMIBOLD)
                                    .text_color(t.c(t.accent_soft))
                                    .when(app.door_busy, |d| d.opacity(0.55).cursor_default())
                                    .when(!app.door_busy, |d| d.cursor_pointer().hover(move |s| s.text_color(t1)))
                                    .on_click(cx.listener(|this, _, _, cx| this.submit_email_otp(cx)))
                                    .child(w.t("Renvoyer le code", "Resend code")),
                            )
                        }),
                )
        }

        DoorStep::Pseudo => {
            let email = [app.store.saved_email.trim(), app.door_active_email.trim()]
                .into_iter()
                .find(|e| !e.is_empty())
                .map(str::to_string)
                .unwrap_or_else(|| app.email_input.read(cx).as_str().trim().to_string());
            step
                .child(step_heading(w.choose_name(), w.name_rule(), t))
                .child(given_address("door-back-pseudo", &email, app, t, cx))
                .child(door_input("door-pseudo", &app.name_input, w.t("Ton pseudo", "Your handle"), t, cx))
                .children(refusal(app, t))
                .child(
                    main_button(
                        "door-save-pseudo",
                        if app.door_busy { w.t("Enregistrement…", "Saving…") } else { w.enter() },
                        app.door_busy,
                        t,
                    )
                    .on_click(cx.listener(|this, _, _, cx| this.submit_choose_pseudo(cx))),
                )
        }
    };

    div()
        .size_full()
        .relative()
        .flex()
        .flex_col()
        .items_center()
        .bg(t.c(t.s0))
        .text_color(t1)
        // Smooth atmospheric top indigo wash + faint bottom emerald tint
        .child(
            div()
                .absolute()
                .top_0()
                .left_0()
                .right_0()
                .h(px(440.))
                .bg(gpui::linear_gradient(
                    180.,
                    gpui::linear_color_stop(rgba(0x6C5BFF38), 0.0),
                    gpui::linear_color_stop(t.ca(t.s0, 0), 1.0),
                )),
        )
        .child(
            div()
                .absolute()
                .bottom_0()
                .left_0()
                .right_0()
                .h(px(260.))
                .bg(gpui::linear_gradient(
                    0.,
                    gpui::linear_color_stop(rgba(0x2ECC711C), 0.0),
                    gpui::linear_color_stop(t.ca(t.s0, 0), 1.0),
                )),
        )
        // Frameless draggable 44px top strip with the window's own buttons
        .child(
            div()
                .id("door-drag-bar")
                .relative()
                .flex_none()
                .h(px(BAR_H))
                .w_full()
                .px_3()
                .when(cfg!(target_os = "windows"), |bar| bar.pr(px(0.)))
                .flex()
                .items_center()
                .justify_between()
                .window_control_area(WindowControlArea::Drag)
                .on_mouse_down(MouseButton::Left, move |ev, window, _| {
                    if ev.click_count >= 2 {
                        window.zoom_window();
                    } else {
                        window.start_window_move();
                    }
                })
                .child(div().h_full().flex().items_center().children(render_window_buttons(BarSide::Left, false, w, t, window, cx)))
                .child(div().h_full().flex().items_center().children(render_window_buttons(BarSide::Right, false, w, t, window, cx))),
        )
        // Hung from its top: the logo keeps its place while the step under it changes.
        .child(
            div()
                .id("door-column")
                .relative()
                .flex_1()
                .min_h_0()
                .w_full()
                .overflow_y_scroll()
                .child(
                    div()
                        .w_full()
                        .flex()
                        .flex_col()
                        .items_center()
                        .pt(px((door_top(window.viewport_size().height.into()) - BAR_H).max(0.)))
                        .pb(px(12.))
                        .child(
                            div()
                                .w(px(62.))
                                .h(px(62.))
                                .rounded(px(17.)) // design-ok: the mark's own shape
                                .bg(gpui::linear_gradient(
                                    135.,
                                    gpui::linear_color_stop(rgb(0x7665FF), 0.0),
                                    gpui::linear_color_stop(rgb(0x4435CC), 1.0),
                                ))
                                .shadow(vec![BoxShadow {
                                    color: gpui::rgb_to_hsla(rgba(0x6C5BFF66)).into(),
                                    offset: point(px(0.), px(8.)),
                                    blur_radius: px(32.),
                                    spread_radius: px(0.),
                                    inset: false,
                                }])
                                .flex()
                                .items_center()
                                .justify_center()
                                .child(brand_svg("rooftop-r-glyph", 62., 62.)),
                        )
                        .child(
                            div()
                                .mt(px(12.))
                                .mb(px(19.))
                                .flex()
                                .text_size(crate::theme::fsz(15.))
                                .line_height(crate::theme::fsz(18.))
                                .font_weight(FontWeight::BOLD)
                                .text_color(t1)
                                .child("ROOFTOP")
                                .child(div().text_color(t.c(t.accent_soft)).child(".GG")),
                        )
                        .child(div().w(px(304.)).child(form_content)),
                ),
        )
        // Bottom 2-tier stack (zero overlap at any window size)
        .child(
            div()
                .relative()
                .flex_none()
                .w_full()
                .flex()
                .flex_col()
                .items_center()
                .child(
                    div()
                        .id("door-lang")
                        .relative()
                        .mb_2()
                        .w(px(220.))
                        .flex()
                        .items_center()
                        .justify_between()
                        .gap_2()
                        .py(px(6.))
                        .px(px(12.))
                        .rounded(px(10.))
                        .bg(t.c(t.s1))
                        .border_1()
                        .border_color(border)
                        .hover(move |s| s.bg(t.c(t.s3)))
                        .cursor_pointer()
                        .on_mouse_down(
                            MouseButton::Left,
                            cx.listener(move |this, ev: &gpui::MouseDownEvent, _, cx| {
                                cx.stop_propagation();
                                this.open_menu_from("door-lang", MenuKind::AppLang, lang_rect_c.get(), ev.position, true);
                                cx.notify();
                            }),
                        )
                        .child(track_anchor_bounds(lang_rect))
                        .child(
                            div()
                                .flex()
                                .items_center()
                                .gap_2()
                                .child(icon("globe", 13., t3))
                                .child(
                                    div()
                                        .text_xs()
                                        .font_weight(FontWeight::SEMIBOLD)
                                        .text_color(t1)
                                        .child(i18n::lang_name(app.read_lang()).to_string()),
                                ),
                        )
                        .child(icon("chevron-down", 13., t3)),
                )
                .child(
                    div()
                        .w_full()
                        .h(px(30.))
                        .px_4()
                        .flex()
                        .items_center()
                        .justify_end()
                        .gap_3()
                        .child(
                            div()
                                .id("door-feedback")
                                .flex()
                                .items_center()
                                .gap_1()
                                .text_xs()
                                .text_color(t3)
                                .cursor_pointer()
                                .hover(move |s| s.text_color(t1))
                                .on_click(cx.listener(|this, _, _, cx| {
                                    this.active_modal = Some(ModalKind::Feedback);
                                    cx.notify();
                                }))
                                .child(icon("message-square", 13., t3))
                                .child(w.feedback()),
                        )
                        .child(
                            div()
                                .text_xs()
                                .text_color(t3)
                                .child(format!("Rooftop {}", crate::version::app_version())),
                        ),
                ),
        )
}

#[cfg(test)]
mod tests {
    use super::door_top;

    /// Kept beside `--door-top` in `src/app/shell/window.css`: the two apps hang the logo at the same height.
    #[test]
    fn the_logo_hangs_where_the_web_hangs_it() {
        assert_eq!(door_top(480.), 20.);
        assert!((door_top(750.) - 147.).abs() < 0.01);
        assert_eq!(door_top(1400.), 200.);
        let web = include_str!("../../../../clients/web/app/shell/window.css");
        assert!(web.contains("--door-top: clamp(20px, calc((100dvh - 540px) * .7), 200px)"));
    }
}
