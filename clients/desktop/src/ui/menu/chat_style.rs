//! How one writes, set beside the writing bar: ready-made styles, colours, text, background.

use gpui::{
    App, ClickEvent, Context, Div, FontWeight, SharedString, Stateful, Window, div,
    prelude::*, px, rgb, rgba,
};

use crate::{
    assets::icon,
    i18n::{Lang, Words},
    profiles::{
        ChatColorMode, ChatFont, ChatFrame, ChatStyle, ChatStyleView, Profile, StylePreset,
        adapt_text_color, default_secondary_color, hex_string, parse_hex,
    },
    theme::{BannerAmbiance, ThemeTokens},
    ui::{RooftopApp, SettingsTab, chrome::Avatar, settings::styled_preview::build_styled_preview_text},
};
use super::pieces::Card;

/// What every part of this menu reads.
struct Look {
    prof: Profile,
    style: ChatStyle,
    /// Around one's picture: the main colour as it is.
    ring: u32,
    /// Around what is chosen: the same, made readable on this theme.
    accent: u32,
}

pub(super) fn chat_style(
    app: &RooftopApp,
    card: Card,
    w: Words,
    t: ThemeTokens,
    cx: &mut Context<RooftopApp>,
) -> Card {
    let prof = app.active_profile_for_context();
    let l = Look {
        style: app.effective_composer_style().unwrap_or_default(),
        ring: parse_hex(&prof.color).unwrap_or(t.accent),
        accent: adapt_text_color(Some(&prof.color), t.is_light, Some(t.s1)),
        prof,
    };
    let two_colours = matches!(
        l.style.mode,
        Some(ChatColorMode::AltChar | ChatColorMode::AltWord | ChatColorMode::Gradient)
    );
    card.child(
        div()
            .p(px(10.))
            .flex()
            .flex_col()
            .gap(px(8.))
            .child(title(app, &l, w, t, cx))
            .child(preview(app, &l, w, t, cx))
            .child(presets(app, &l, w, t, cx))
            .child(main_colour(&l, w, t, cx))
            .child(formats(&l, w, t, cx))
            .child(effects(&l, w, t, cx))
            .when(two_colours, |el| el.child(second_colour(&l, w, t, cx)))
            .child(fonts(&l, w, t, cx))
            .child(frames(&l, w, t, cx))
            .child(reader_display(app, &l, w, t, cx))
            .child(footer(w, t, cx)),
    )
}

/// The name of the menu, and the way back to a plain style once it is not.
fn title(app: &RooftopApp, l: &Look, w: Words, t: ThemeTokens, cx: &mut Context<RooftopApp>) -> Div {
    let changed = app.composer_style_override.is_some() || l.style.is_expressive();
    div()
        .flex()
        .items_center()
        .justify_between()
        .gap(px(6.))
        .child(
            div()
                .text_size(crate::theme::fsz(12.5))
                .font_weight(FontWeight::SEMIBOLD)
                .text_color(t.c(t.t1))
                .child(w.t("Style d'écriture", "Chat Style")),
        )
        .when(changed, |row| {
            let pid_rst = l.prof.id.clone();
            row.child(
                div()
                    .id("mcs-reset")
                    .px(px(7.))
                    .py(px(3.))
                    .rounded(px(6.))
                    .bg(t.c(t.s2))
                    .hover(|s| s.bg(t.c(t.s3)))
                    .text_size(crate::theme::fsz(11.))
                    .text_color(t.c(t.t2))
                    .cursor_pointer()
                    .on_click(cx.listener(move |this, _, _, cx| {
                        cx.stop_propagation();
                        this.composer_style_override = None;
                        this.save_profile_patch(&pid_rst, serde_json::json!({ "style": null }));
                        cx.notify();
                    }))
                    .child(w.t("Réinitialiser", "Reset")),
            )
        })
}

/// One's next message as the others will see it: what is being written, or an example.
fn preview(app: &RooftopApp, l: &Look, w: Words, t: ThemeTokens, cx: &mut Context<RooftopApp>) -> Div {
    let typed_raw = app.chat_input.read(cx).as_str().trim().to_string();
    let preview_txt = if typed_raw.is_empty() {
        w.t("On tient la ligne ! *regarde* (( hrp ))", "Hold the line! *looks* (( ooc ))").to_string()
    } else {
        typed_raw.chars().take(72).collect()
    };
    let real_handle = app.account_handle();
    let name_colour = crate::profiles::readable_on(Some(&l.prof.color), t.is_light, &crate::profiles::chat_text_surfaces(&t, None));
    let font = l.style.font.unwrap_or(ChatFont::Modern);
    let words = build_styled_preview_text(&preview_txt, &l.prof.color, &l.style, t);
    div()
        .p(px(7.))
        .rounded(px(10.))
        .bg(t.c(t.s0))
        .border_1()
        .border_color(t.c(t.border_subtle))
        .child(
            div()
                .px(px(8.))
                .py(px(6.))
                .flex()
                .items_start()
                .gap(px(8.))
                .child(
                    Avatar::user(app.profile_avatar_state(&l.prof), 28.)
                        .border(2.0, t.ca(l.ring, 0xCC))
                        .render(t),
                )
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
                                .gap(px(5.))
                                .child(
                                    div()
                                        .text_size(crate::theme::fsz(12.))
                                        .font_weight(FontWeight::SEMIBOLD)
                                        .text_color(t.c(name_colour))
                                        .child(l.prof.name.clone()),
                                )
                                .when(!l.prof.name.eq_ignore_ascii_case(&real_handle), |r| {
                                    r.child(
                                        div()
                                            .px(px(4.))
                                            .py(px(1.))
                                            .rounded(px(4.))
                                            .bg(t.c(t.s2))
                                            .text_size(crate::theme::fsz(9.5))
                                            .text_color(t.c(t.t3))
                                            .child(format!("@{real_handle}")),
                                    )
                                }),
                        )
                        .child(
                            div()
                                .w_full()
                                .min_w_0()
                                .text_size(crate::theme::fsz(13.))
                                .text_color(t.c(t.t1))
                                .when_some(font.gpui_font(FontWeight::NORMAL, w.lang), |d, f| d.font(f))
                                .child(words),
                        ),
                ),
        )
}

/// The ready-made styles; retired collector styles only show for accounts that unlocked them or still hold their crate.
fn presets(app: &RooftopApp, l: &Look, w: Words, t: ThemeTokens, cx: &mut Context<RooftopApp>) -> Div {
    let cur_clean = l.style.cleaned();
    let has_o4b_reward = app.my_member().is_some_and(|m| m.o4b == Some(true))
        || app.inventory.badges.iter().any(|b| b.id == "o4b");
    let has_wolf_reward = app.my_member().is_some_and(|m| m.werewolf == Some(true))
        || app.inventory.badges.iter().any(|b| b.id == "werewolf");
    let has_o4b_crate = !has_o4b_reward
        && app.inventory.crates.iter().any(|c| c.reward_id == "o4b" && c.opened_at.is_none());
    let has_wolf_crate = !has_wolf_reward
        && app.inventory.crates.iter().any(|c| c.reward_id == "werewolf" && c.opened_at.is_none());
    let chips = StylePreset::ALL.into_iter().filter(|preset| {
        if preset.reward_game == Some("out-4-blood") {
            return has_o4b_reward || has_o4b_crate;
        }
        if preset.reward_game == Some("werewolf") {
            return has_wolf_reward || has_wolf_crate;
        }
        true
    }).map(|preset| {
        let locked = (preset.reward_game == Some("out-4-blood") && !has_o4b_reward)
            || (preset.reward_game == Some("werewolf") && !has_wolf_reward);
        let reward_game = preset.reward_game;
        let target_style = preset.to_chat_style();
        let colour = preset.color.map(hex_string);
        let on = !locked
            && cur_clean == target_style
            && colour.as_deref().is_none_or(|c| l.prof.color.eq_ignore_ascii_case(c));
        let mut patch = serde_json::json!({ "style": target_style });
        if let Some(c) = colour {
            patch["color"] = c.into();
        }
        let pid_p = l.prof.id.clone();
        div()
            .id(SharedString::from(format!("mcs-pre-{}", preset.id)))
            .px(px(8.))
            .py(px(4.))
            .rounded_full()
            .bg(if on { t.ca(l.accent, 0x28) } else { t.c(t.s2) })
            .border_1()
            .border_color(if on { t.c(l.accent) } else { t.c(t.border) })
            .when(locked, |el| el.opacity(0.55))
            .flex()
            .items_center()
            .gap(px(5.))
            .text_size(crate::theme::fsz(11.))
            .font_weight(if on { FontWeight::SEMIBOLD } else { FontWeight::MEDIUM })
            .text_color(t.c(if locked { t.t3 } else if on { t.t1 } else { t.t2 }))
            .cursor_pointer()
            .on_click(cx.listener(move |this, _, _, cx| {
                cx.stop_propagation();
                if locked {
                    let w = Words::new(this.store.lang);
                    let msg = if reward_game == Some("werewolf") {
                        w.t(
                            "Ouvre ton coffre Werewolf dans Inventaire & Loots pour activer ce style.",
                            "Open your Werewolf crate in Loot & Inventory to equip this style.",
                        )
                    } else {
                        w.t(
                            "Ouvre ton coffre Out 4 Blood dans Inventaire & Loots pour activer ce style.",
                            "Open your Out 4 Blood crate in Loot & Inventory to equip this style.",
                        )
                    };
                    this.push_toast(msg);
                    cx.notify();
                    return;
                }
                this.composer_style_override = None;
                this.save_profile_patch(&pid_p, patch.clone());
                cx.notify();
            }))
            .child(if locked {
                icon("lock", 10., t.c(t.t3)).into_any_element()
            } else {
                let dot = preset.color.unwrap_or(l.ring);
                div().w(px(7.)).h(px(7.)).rounded_full().bg(rgb(dot)).into_any_element()
            })
            .child(w.t(preset.fr, preset.en))
    });
    let row = div().flex().flex_wrap().gap(px(5.)).children(chips);
    section(w.t("STYLES RAPIDES (1 CLIC)", "QUICK STYLES (1 CLICK)"), row, t)
}

/// The colour of one's name, in the rooms and on one's tile too.
fn main_colour(l: &Look, w: Words, t: ThemeTokens, cx: &mut Context<RooftopApp>) -> Div {
    let swatches = quick_colours().map(|code| {
        let hex = hex_string(code);
        let on = l.prof.color.eq_ignore_ascii_case(&hex);
        swatch(format!("mcs-c1-{code:06X}"), code, on, t)
            .on_click(save(l, serde_json::json!({ "color": hex }), cx))
    });
    section(w.t("COULEUR PRINCIPALE", "MAIN COLOR"), row().children(swatches), t)
}

/// Bold, italic, underlined, struck.
fn formats(l: &Look, w: Words, t: ThemeTokens, cx: &mut Context<RooftopApp>) -> Div {
    let button = |id: &'static str, label: &'static str, on: Option<bool>| {
        let on = on == Some(true);
        div()
            .id(id)
            .flex_1()
            .h(px(28.))
            .rounded(px(7.))
            .bg(if on { t.ca(l.accent, 0x28) } else { t.c(t.s2) })
            .border_1()
            .border_color(if on { t.c(l.accent) } else { t.c(t.border) })
            .hover(|s| s.border_color(t.c(t.s4)))
            .flex()
            .items_center()
            .justify_center()
            .text_size(crate::theme::fsz(12.5))
            .font_weight(FontWeight::SEMIBOLD)
            .text_color(if on { t.c(t.t1) } else { t.c(t.t2) })
            .cursor_pointer()
            .child(label)
    };
    let flip = |v: &mut Option<bool>| *v = if *v == Some(true) { None } else { Some(true) };
    div()
        .flex()
        .items_center()
        .gap(px(5.))
        .child(
            button("mcs-bold", w.t("G", "B"), l.style.bold)
                .font_weight(FontWeight::BOLD)
                .on_click(change(move |s| flip(&mut s.bold), cx)),
        )
        .child(
            button("mcs-italic", "I", l.style.italic)
                .italic()
                .on_click(change(move |s| flip(&mut s.italic), cx)),
        )
        .child(
            button("mcs-underline", w.t("S", "U"), l.style.underline)
                .underline()
                .on_click(change(move |s| flip(&mut s.underline), cx)),
        )
        .child(
            button("mcs-strike", w.t("B", "S"), l.style.strike)
                .line_through()
                .on_click(change(move |s| flip(&mut s.strike), cx)),
        )
}

/// How the colours run along the text.
fn effects(l: &Look, w: Words, t: ThemeTokens, cx: &mut Context<RooftopApp>) -> Div {
    let current = l.style.mode.unwrap_or(ChatColorMode::Plain);
    let chips = ChatColorMode::ALL.into_iter().map(|mode| {
        let on = current == mode;
        chip(format!("mcs-m-{}", mode.as_str()), on, l, t)
            .font_weight(if on { FontWeight::SEMIBOLD } else { FontWeight::MEDIUM })
            .on_click(change(move |s| s.mode = (mode != ChatColorMode::Plain).then_some(mode), cx))
            .child(mode.label(w.lang == Lang::En))
    });
    section(w.t("EFFET SUR LE TEXTE", "TEXT EFFECT"), row().children(chips), t)
}

/// For the effects that go from one colour to another.
fn second_colour(l: &Look, w: Words, t: ThemeTokens, cx: &mut Context<RooftopApp>) -> Div {
    let current = l.style.color2.clone().unwrap_or_else(|| default_secondary_color(&l.prof.color));
    let swatches = quick_colours().map(|code| {
        let hex = hex_string(code);
        let on = current.eq_ignore_ascii_case(&hex);
        swatch(format!("mcs-c2-{code:06X}"), code, on, t)
            .on_click(change(move |s| s.color2 = Some(hex.clone()), cx))
    });
    section(w.t("COULEUR 2", "SECOND COLOR"), row().children(swatches), t)
}

fn fonts(l: &Look, w: Words, t: ThemeTokens, cx: &mut Context<RooftopApp>) -> Div {
    let current = l.style.font.unwrap_or(ChatFont::Modern);
    let chips = ChatFont::ALL.into_iter().map(|font| {
        chip(format!("mcs-f-{}", font.as_str()), current == font, l, t)
            .when_some(font.gpui_font(FontWeight::MEDIUM, w.lang), |el, f| el.font(f))
            .on_click(change(move |s| s.font = (font != ChatFont::Modern).then_some(font), cx))
            .child(font.label(w.lang == Lang::En))
    });
    section(w.t("POLICE", "FONT"), row().children(chips), t)
}

/// What goes around each message.
fn frames(l: &Look, w: Words, t: ThemeTokens, cx: &mut Context<RooftopApp>) -> Div {
    let current = l.style.frame.unwrap_or(ChatFrame::None);
    let chips = ChatFrame::ALL.into_iter().map(|frame| {
        chip(format!("mcs-fr-{}", frame.as_str()), current == frame, l, t)
            .on_click(change(move |s| s.frame = (frame != ChatFrame::None).then_some(frame), cx))
            .child(frame.chip_label(w.lang == Lang::En))
    });
    section(w.t("DÉCORATION INLINE", "INLINE DECORATION"), row().children(chips), t)
}

/// Reader-side toggle to soften or hide expressive chat styles sent by others without changing one's own outgoing style.
fn reader_display(
    app: &RooftopApp,
    l: &Look,
    w: Words,
    t: ThemeTokens,
    cx: &mut Context<RooftopApp>,
) -> Div {
    let is_en = w.lang == Lang::En;
    let current = app.store.chat_style_view;
    let seg = |id: &'static str, view: ChatStyleView| {
        let on = current == view;
        div()
            .id(id)
            .flex_1()
            .min_h(px(26.))
            .px(px(6.))
            .py(px(4.))
            .rounded(px(7.))
            .bg(if on { t.ca(l.accent, 0x26) } else { t.c(t.s2) })
            .border_1()
            .border_color(if on { t.c(l.accent) } else { t.c(t.border) })
            .hover(|s| s.border_color(t.c(t.s4)))
            .flex()
            .items_center()
            .justify_center()
            .text_size(crate::theme::fsz(11.5))
            .font_weight(if on { FontWeight::SEMIBOLD } else { FontWeight::MEDIUM })
            .text_color(if on { t.c(t.t1) } else { t.c(t.t2) })
            .cursor_pointer()
            .on_click(cx.listener(move |this, _, _, cx| {
                cx.stop_propagation();
                this.store.chat_style_view = view;
                this.store.save();
                this.chat_list_remeasure = true;
                cx.notify();
            }))
            .child(view.label(is_en))
    };
    div()
        .pt(px(6.))
        .border_t_1()
        .border_color(t.hairline())
        .flex()
        .flex_col()
        .gap(px(5.))
        .child(
            div()
                .flex()
                .items_center()
                .justify_between()
                .gap(px(6.))
                .child(
                    div()
                        .text_size(crate::theme::fsz(10.))
                        .font_weight(FontWeight::SEMIBOLD)
                        .text_color(t.c(t.t3))
                        .child(w.t("STYLES DES AUTRES", "OTHERS' STYLES")),
                )
                .child(
                    div()
                        .text_size(crate::theme::fsz(10.))
                        .text_color(t.c(t.t3))
                        .child(w.t("Lecture seule", "Your view only")),
                ),
        )
        .child(
            div()
                .flex()
                .items_center()
                .gap(px(5.))
                .child(seg("mcs-view-full", ChatStyleView::Full))
                .child(seg("mcs-view-subtle", ChatStyleView::Subtle))
                .child(seg("mcs-view-sober", ChatStyleView::Sober)),
        )
        .child(
            div()
                .text_size(crate::theme::fsz(10.5))
                .text_color(t.c(t.t3))
                .child(w.t(
                    "Sobre masque les couleurs, polices et cadres des autres.",
                    "Sober hides others' colors, fonts, and frames.",
                )),
        )
}

/// How one plays a role in the chat, and the way to the whole studio in the settings.
fn footer(w: Words, t: ThemeTokens, cx: &mut Context<RooftopApp>) -> Div {
    div()
        .pt(px(5.))
        .border_t_1()
        .border_color(t.hairline())
        .flex()
        .items_center()
        .justify_between()
        .gap(px(6.))
        .child(
            div()
                .text_size(crate::theme::fsz(10.5))
                .font(crate::theme::rooftop_mono_font(gpui::FontWeight::NORMAL))
                .text_color(t.c(t.t3))
                .child(w.t("*action* · (( hrp ))", "*action* · (( ooc ))")),
        )
        .child(
            div()
                .id("mcs-studio")
                .px(px(9.))
                .py(px(5.))
                .rounded(px(7.))
                .bg(t.c(t.s2))
                .border_1()
                .border_color(t.c(t.border))
                .hover(|s| s.border_color(t.c(t.accent_soft)))
                .text_size(crate::theme::fsz(11.5))
                .font_weight(FontWeight::SEMIBOLD)
                .text_color(t.c(t.t1))
                .cursor_pointer()
                .on_click(cx.listener(|this, _, _, cx| {
                    cx.stop_propagation();
                    let cur_id = this.active_profile_for_context().id;
                    this.load_editing_profile_inputs(&cur_id, cx);
                    this.open_settings(SettingsTab::Profile);
                    this.close_menu();
                    cx.notify();
                }))
                .child(w.t("Studio complet", "Full studio")),
        )
}

/// The colours offered here; the settings have the rest.
fn quick_colours() -> impl Iterator<Item = u32> {
    BannerAmbiance::COLORS.into_iter().take(12)
}

/// A part of the menu under its name.
fn section(name: &str, content: Div, t: ThemeTokens) -> Div {
    div()
        .flex()
        .flex_col()
        .gap(px(4.))
        .child(
            div()
                .text_size(crate::theme::fsz(10.))
                .font_weight(FontWeight::SEMIBOLD)
                .text_color(t.c(t.t3))
                .child(name.to_string()),
        )
        .child(content)
}

fn row() -> Div {
    div().flex().flex_wrap().gap(px(4.))
}

/// One choice among several.
fn chip(id: String, on: bool, l: &Look, t: ThemeTokens) -> Stateful<Div> {
    div()
        .id(SharedString::from(id))
        .px(px(8.))
        .py(px(4.))
        .rounded(px(7.))
        .bg(if on { t.ca(l.accent, 0x28) } else { t.c(t.s2) })
        .border_1()
        .border_color(if on { t.c(l.accent) } else { t.c(t.border) })
        .text_size(crate::theme::fsz(11.5))
        .text_color(if on { t.c(t.t1) } else { t.c(t.t2) })
        .cursor_pointer()
}

/// One colour to pick, ticked when it is the one.
fn swatch(id: String, code: u32, on: bool, t: ThemeTokens) -> Stateful<Div> {
    div()
        .id(SharedString::from(id))
        .w(px(26.))
        .h(px(20.))
        .rounded(px(6.))
        .bg(rgb(code))
        .border_2()
        .border_color(if on { t.c(t.t1) } else { rgba(0) })
        .flex()
        .items_center()
        .justify_center()
        .when(on, |el| el.child(icon("check", 11., rgb(0xFFFFFF))))
        .cursor_pointer()
}

/// A click that changes the style of what one writes and persists it cleanly to the active profile.
fn change<F: Fn(&mut ChatStyle) + 'static>(
    f: F,
    cx: &mut Context<RooftopApp>,
) -> impl Fn(&ClickEvent, &mut Window, &mut App) + 'static {
    cx.listener(move |this, _, _, cx| {
        cx.stop_propagation();
        this.update_composer_style(&f);
        let next = this.effective_composer_style();
        this.composer_style_override = None;
        let val = next
            .as_ref()
            .and_then(|s| serde_json::to_value(s).ok())
            .unwrap_or(serde_json::Value::Null);
        this.save_profile_patch(
            crate::profiles::DEFAULT_PROFILE_ID,
            serde_json::json!({ "style": val }),
        );
        cx.notify();
    })
}

/// A click that changes one's profile.
fn save(
    l: &Look,
    patch: serde_json::Value,
    cx: &mut Context<RooftopApp>,
) -> impl Fn(&ClickEvent, &mut Window, &mut App) + 'static {
    let pid = l.prof.id.clone();
    cx.listener(move |this, _, _, cx| {
        cx.stop_propagation();
        this.save_profile_patch(&pid, patch.clone());
        cx.notify();
    })
}
