//! The assistant: the instructions and the key it connects with, and pairing a command line.

use gpui::{AnyElement, Context, Div, FontWeight, div, prelude::*, px, rgb};

use crate::{
    assets::icon,
    i18n::Words,
    theme::ThemeTokens,
    ui::{
        RooftopApp, pieces::settings::{hint, page_header, soft_button},
        settings::search::{KW_AGENT_API, card_matches}, styled_text_input,
    },
};

fn scope_label<'a>(scope: &'a str, w: Words) -> &'a str {
    match scope {
        "servers" => w.t("Serveurs", "Servers"),
        "team" => w.t("Retours et cartes de l'équipe", "Team feedback and cards"),
        "send" => w.t("Envoi", "Send"),
        "draft" => w.t("Brouillons", "Drafts"),
        "read" => w.t("Lecture", "Read"),
        other => other,
    }
}

pub(super) fn render_tab_agent(
    app: &mut RooftopApp,
    t: ThemeTokens,
    tokens: &[String],
    cx: &mut Context<RooftopApp>,
) -> Option<(usize, AnyElement)> {
    if !card_matches(tokens, KW_AGENT_API) {
        return None;
    }
    let w = Words::new(app.store.lang);
    let tier = app.agent_tier;
    let allow_servers = app.agent_allow_servers;

    Some((
        1,
        div()
            .flex()
            .flex_col()
            .gap_5()
            .child(page_header(
                "bot",
                0x0EA5E9,
                w.sec_agent(),
                w.t(
                    "Autorise un assistant personnel à gérer tes messages et créer ou configurer tes serveurs.",
                    "Allow a personal assistant to handle messages and create or configure your servers.",
                ),
                t,
            ))
            .child(
                div()
                    .rounded(px(14.))
                    .bg(t.ca(t.accent, 0x14))
                    .border_1()
                    .border_color(t.ca(t.accent, 0x45))
                    .p_4()
                    .flex()
                    .flex_col()
                    .gap(px(6.))
                    .child(
                        div()
                            .flex()
                            .items_center()
                            .gap(px(7.))
                            .child(icon("info", 14., t.c(t.accent_soft)))
                            .child(
                                div()
                                    .text_size(crate::theme::fsz(13.))
                                    .font_weight(FontWeight::SEMIBOLD)
                                    .text_color(t.c(t.t1))
                                    .child(w.t("À quoi ça sert ?", "What is this for?")),
                            ),
                    )
                    .child(
                        div()
                            .text_size(crate::theme::fsz(12.))
                            .line_height(crate::theme::fsz(17.))
                            .text_color(t.c(t.t2))
                            .child(w.t(
                                "• Connecte un assistant IA (Claude, ChatGPT, Codex…) à ton compte Rooftop.",
                                "• Connect an AI assistant (Claude, ChatGPT, Codex…) to your Rooftop account.",
                            )),
                    )
                    .child(
                        div()
                            .text_size(crate::theme::fsz(12.))
                            .line_height(crate::theme::fsz(17.))
                            .text_color(t.c(t.t2))
                            .child(w.t(
                                "• Choisis exactement ce qu'il peut faire : lire tes messages, préparer des brouillons ou configurer tes serveurs.",
                                "• Choose exactly what it can do: read messages, prepare drafts, or configure your servers.",
                            )),
                    )
                    .child(
                        div()
                            .text_size(crate::theme::fsz(12.))
                            .line_height(crate::theme::fsz(17.))
                            .text_color(t.c(t.t2))
                            .child(w.t(
                                "• Optionnel et révocable en 1 clic à tout moment, aucun mot de passe partagé.",
                                "• Optional and revocable in 1 click anytime, no password is ever shared.",
                            )),
                    ),
            )
        .child(
            div()
                .rounded(px(16.))
                .bg(t.shell_header_bg(t.s1))
                .border_1()
                .border_color(t.c(t.border))
                .p_5()
                .flex()
                .flex_col()
                .gap_3p5()
                .child(
                    div()
                        .pb_3()
                        .border_b_1()
                        .border_color(t.c(t.border_subtle))
                        .flex()
                        .items_center()
                        .gap(px(10.))
                        .child(
                            div()
                                .w(px(26.))
                                .h(px(26.))
                                .rounded(px(7.))
                                .bg(t.c(t.s2))
                                .border_1()
                                .border_color(t.hairline())
                                .flex_shrink_0()
                                .flex()
                                .items_center()
                                .justify_center()
                                .child(icon("bot", 13.5, t.c(t.t2))),
                        )
                        .child(
                            div()
                                .text_size(crate::theme::fsz(13.5))
                                .font_weight(FontWeight::SEMIBOLD)
                                .text_color(t.c(t.t1))
                                .child(w.t("Connexion rapide", "Quick setup")),
                        ),
                )
                .child(hint(
                    w.t(
                        "Copie les instructions pour ton assistant ou génère une clé API dédiée.",
                        "Copy the instructions for your assistant or create a dedicated API key.",
                    ),
                    t,
                ))
                .child(
                    div()
                        .flex()
                        .flex_wrap()
                        .items_center()
                        .gap_1p5()
                        .children([
                            (0u8, w.t("Lecture", "Read")),
                            (1u8, w.t("Brouillons", "Drafts")),
                            (2u8, w.t("Envoi", "Send")),
                        ].into_iter().map(|(idx, label)| {
                            let active = tier == idx;
                            div()
                                .id(("acc-agent-tier", idx as usize))
                                .px_2p5()
                                .py_1()
                                .rounded(px(7.))
                                .bg(if active { t.ca(t.accent, 0x28) } else { t.c(t.s2) })
                                .border_1()
                                .border_color(if active { t.ca(t.accent, 0x80) } else { t.c(t.border) })
                                .text_size(crate::theme::fsz(11.5))
                                .font_weight(if active { FontWeight::SEMIBOLD } else { FontWeight::MEDIUM })
                                .text_color(if active { t.c(t.accent_soft) } else { t.c(t.t2) })
                                .cursor_pointer()
                                .on_click(cx.listener(move |this, _, _, cx| {
                                    this.agent_tier = idx;
                                    cx.notify();
                                }))
                                .child(label)
                        }))
                        .child(
                            div()
                                .id("acc-agent-servers")
                                .px_2p5()
                                .py_1()
                                .rounded(px(7.))
                                .bg(if allow_servers { t.ca(t.green, 0x24) } else { t.c(t.s2) })
                                .border_1()
                                .border_color(if allow_servers { t.ca(t.green, 0x88) } else { t.c(t.border) })
                                .flex()
                                .items_center()
                                .gap_1()
                                .text_size(crate::theme::fsz(11.5))
                                .font_weight(if allow_servers { FontWeight::SEMIBOLD } else { FontWeight::MEDIUM })
                                .text_color(if allow_servers { t.c(t.green) } else { t.c(t.t2) })
                                .cursor_pointer()
                                .on_click(cx.listener(|this, _, _, cx| {
                                    this.agent_allow_servers = !this.agent_allow_servers;
                                    cx.notify();
                                }))
                                .child(icon(
                                    "server",
                                    12.,
                                    if allow_servers { t.c(t.green) } else { t.c(t.t3) },
                                ))
                                .child(w.t("Créer & configurer des serveurs", "Create & configure servers")),
                        ),
                )
                .child(hint(
                    w.t(
                        "Jamais de suppression de serveur, ni d'accès au compte, aux appareils ou aux appels.",
                        "Can never delete a server or touch your account, devices, or calls.",
                    ),
                    t,
                ))
                .child(
                    div()
                        .flex()
                        .flex_wrap()
                        .gap_2()
                        .child(
                            div()
                                .id("acc-copy-agent-prompt")
                                .role(gpui::Role::Button)
                                .aria_label(w.t("Copier les instructions", "Copy instructions"))
                                .px_3()
                                .py_1()
                                .rounded(px(8.))
                                .bg(t.c(t.s2))
                                .border_1()
                                .border_color(t.c(t.border))
                                .hover(|s| s.border_color(t.c(t.s4)))
                                .text_xs()
                                .font_weight(FontWeight::MEDIUM)
                                .text_color(t.c(t.t1))
                                .cursor_pointer()
                                .on_click(cx.listener(|this, _, _, cx| {
                                    let w = Words::new(this.store.lang);
                                    cx.write_to_clipboard(gpui::ClipboardItem::new_string(
                                        w.t(
                                            "Connecte-toi à mon compte Rooftop via https://rooftop.gg/agent/SKILL.md",
                                            "Connect to my Rooftop account by following https://rooftop.gg/agent/SKILL.md",
                                        )
                                        .to_string(),
                                    ));
                                    this.push_toast(w.t(
                                        "Instructions copiées",
                                        "Instructions copied",
                                    ));
                                    cx.notify();
                                }))
                                .child(w.t("Copier les instructions", "Copy instructions")),
                        )
                        .child(
                            div()
                                .id("acc-create-agent")
                                .role(gpui::Role::Button)
                                .aria_label(w.t("Générer une clé", "Create key"))
                                .px_3()
                                .py_1()
                                .rounded(px(8.))
                                .bg(t.c(t.s2))
                                .border_1()
                                .border_color(t.c(t.border))
                                .hover(|s| s.border_color(t.c(t.s4)))
                                .text_xs()
                                .font_weight(FontWeight::MEDIUM)
                                .text_color(t.c(t.t1))
                                .cursor_pointer()
                                .on_click(cx.listener(|this, _, _, cx| {
                                    this.create_agent_key();
                                    cx.notify();
                                }))
                                .child(w.t("Générer une clé", "Create key")),
                        ),
                )
                .child(pairing(app, w, t, cx)),
        )
        .into_any_element(),
    ))
}

/// A command line asks to connect: its code, then yes or no.
fn pairing(app: &RooftopApp, w: Words, t: ThemeTokens, cx: &mut Context<RooftopApp>) -> Div {
    let pair_servers = app.pair_allow_servers;
    div()
        .pt_3()
        .border_t_1()
        .border_color(t.c(t.border_subtle))
        .flex()
        .flex_col()
        .gap_2()
        .child(
            div()
                .text_xs()
                .font_weight(FontWeight::MEDIUM)
                .text_color(t.c(t.t2))
                .child(w.t("Appairage CLI", "CLI pairing")),
        )
        .child(
            div()
                .flex()
                .items_center()
                .gap_2()
                .child(
                    styled_text_input(
                        "agent-pair-input",
                        app.pair_code_input.downgrade(),
                        w.t(
                            "Code d'appairage CLI (ex. RT-7K4M)",
                            "CLI pairing code (e.g. RT-7K4M)",
                        ),
                        t.c(t.input_well),
                        t.c(t.border),
                        t.c(t.t1),
                        t.c(t.t3),
                    )
                    .flex_1()
                    .rounded(px(8.)),
                )
                .child(
                    soft_button("acc-pair-check", t)
                        .text_xs()
                        .text_color(t.c(t.t1))
                        .cursor_pointer()
                        .on_click(cx.listener(|this, _, _, cx| {
                            this.check_agent_pair_code(cx);
                        }))
                        .child(w.t("Appairer", "Pair")),
                ),
        )
        .when_some(app.pair_pending.clone(), |col, (code, label, scopes)| {
            let msg_scopes: Vec<&str> = scopes
                .iter()
                .filter(|s| s.as_str() != "servers")
                .map(|s| scope_label(s, w))
                .collect();
            col.child(
                div()
                    .p_2p5()
                    .rounded(px(9.))
                    .bg(t.c(t.s2))
                    .border_1()
                    .border_color(t.ca(t.accent, 0x66))
                    .flex()
                    .flex_col()
                    .gap_2()
                    .child(
                        div()
                            .flex()
                            .items_center()
                            .justify_between()
                            .gap_2()
                            .child(
                                div()
                                    .flex()
                                    .flex_col()
                                    .child(
                                        div()
                                            .text_xs()
                                            .font_weight(FontWeight::SEMIBOLD)
                                            .text_color(t.c(t.t1))
                                            .child(format!("{label} ({code})")),
                                    )
                                    .child(
                                        div()
                                            .text_size(crate::theme::fsz(10.5))
                                            .text_color(t.c(t.t3))
                                            .child(msg_scopes.join(" · ")),
                                    ),
                            )
                            .child(
                                div()
                                    .flex()
                                    .items_center()
                                    .gap_1()
                                    .child(
                                        div()
                                            .id("pair-deny-btn")
                                            .h(px(26.))
                                            .px_2()
                                            .rounded(px(6.))
                                            .bg(t.ca(t.red, 0x24))
                                            .flex()
                                            .items_center()
                                            .text_size(crate::theme::fsz(11.))
                                            .text_color(t.c(t.red_hi))
                                            .cursor_pointer()
                                            .on_click(cx.listener(|this, _, _, cx| {
                                                this.approve_agent_pair(true, cx);
                                            }))
                                            .child(w.t("Refuser", "Deny")),
                                    )
                                    .child(
                                        div()
                                            .id("pair-allow-btn")
                                            .h(px(26.))
                                            .px_2()
                                            .rounded(px(6.))
                                            .bg(t.c(t.green))
                                            .flex()
                                            .items_center()
                                            .text_size(crate::theme::fsz(11.))
                                            .font_weight(FontWeight::BOLD)
                                            .text_color(rgb(0x0A1A10))
                                            .cursor_pointer()
                                            .on_click(cx.listener(|this, _, _, cx| {
                                                this.approve_agent_pair(false, cx);
                                            }))
                                            .child(w.t("Autoriser", "Approve")),
                                    ),
                            ),
                    )
                    .child(
                        div()
                            .id("pair-servers-toggle")
                            .px_2()
                            .py_1()
                            .rounded(px(6.))
                            .bg(if pair_servers { t.ca(t.green, 0x20) } else { t.c(t.s1) })
                            .border_1()
                            .border_color(if pair_servers { t.ca(t.green, 0x77) } else { t.c(t.border) })
                            .flex()
                            .items_center()
                            .gap_1p5()
                            .text_size(crate::theme::fsz(11.))
                            .font_weight(if pair_servers { FontWeight::SEMIBOLD } else { FontWeight::MEDIUM })
                            .text_color(if pair_servers { t.c(t.green) } else { t.c(t.t2) })
                            .cursor_pointer()
                            .on_click(cx.listener(|this, _, _, cx| {
                                this.pair_allow_servers = !this.pair_allow_servers;
                                cx.notify();
                            }))
                            .child(icon(
                                "server",
                                12.,
                                if pair_servers { t.c(t.green) } else { t.c(t.t3) },
                            ))
                            .child(w.t(
                                "Autoriser la création et configuration de serveurs",
                                "Allow creating & configuring servers",
                            )),
                    ),
            )
        })
}
