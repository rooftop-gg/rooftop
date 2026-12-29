//! How one writes: ready-made styles, the colours, the text, the background, with the preview above.

use gpui::{
    App, ClickEvent, Context, Div, FontWeight, SharedString, Stateful, Window, div,
    prelude::*, px, rgb,
};

use crate::{
    assets::icon,
    i18n::{Lang, Words},
    profiles::{
        ChatColorMode, ChatFont, ChatFrame, ChatStyle, Profile, StylePreset,
        default_secondary_color, hex_string,
    },
    theme::{BannerAmbiance, ThemeTokens},
    ui::{RooftopApp, pieces::settings::{hint, small}},
};

/// The ready-made styles; one is won in a game.
fn presets(
    app: &RooftopApp,
    editing: &Profile,
    edit_style: &ChatStyle,
    kept: BannerAmbiance,
    shown_amb: BannerAmbiance,
    t: ThemeTokens,
    cx: &mut Context<RooftopApp>,
) -> Div {
    let is_en = app.store.lang == Lang::En;
    let edit_id = editing.id.clone();
    let mut preset_row = div().flex().flex_wrap().gap(px(6.));
    let has_o4b_reward = app
        .me
        .as_ref()
        .and_then(|id| app.members.get(id))
        .is_some_and(|m| m.o4b == Some(true))
        || app.inventory.badges.iter().any(|b| b.id == "o4b");
    let has_wolf_reward = app
        .me
        .as_ref()
        .and_then(|id| app.members.get(id))
        .is_some_and(|m| m.werewolf == Some(true))
        || app.inventory.badges.iter().any(|b| b.id == "werewolf");
    let has_o4b_crate = !has_o4b_reward
        && app.inventory.crates.iter().any(|c| c.reward_id == "o4b" && c.opened_at.is_none());
    let has_wolf_crate = !has_wolf_reward
        && app.inventory.crates.iter().any(|c| c.reward_id == "werewolf" && c.opened_at.is_none());
    for pr in StylePreset::ALL {
        if pr.reward_game == Some("out-4-blood") && !has_o4b_reward && !has_o4b_crate {
            continue;
        }
        if pr.reward_game == Some("werewolf") && !has_wolf_reward && !has_wolf_crate {
            continue;
        }
        let locked = (pr.reward_game == Some("out-4-blood") && !has_o4b_reward)
            || (pr.reward_game == Some("werewolf") && !has_wolf_reward);
        let reward_game = pr.reward_game;
        let pid_pr = edit_id.clone();
        let dot_hex = pr.color.unwrap_or(shown_amb.0);
        let pr_style = pr.to_chat_style();
        let same_color = pr.color.map_or(true, |c| kept.0 == c);
        let matches_now = !locked && edit_style.cleaned() == pr_style && same_color;
        let patch_val = {
            let mut obj = serde_json::Map::new();
            if let Some(c) = pr.color {
                obj.insert("color".into(), hex_string(c).into());
            }
            obj.insert(
                "style".into(),
                pr_style
                    .and_then(|s| serde_json::to_value(s).ok())
                    .unwrap_or(serde_json::Value::Null),
            );
            serde_json::Value::Object(obj)
        };
        preset_row = preset_row.child(
            div()
                .id(SharedString::from(format!("ps-preset-{}", pr.id)))
                .h(px(28.))
                .px(px(10.))
                .rounded_full()
                .bg(if matches_now { t.ca(dot_hex, 0x2C) } else { t.c(t.s2) })
                .border_1()
                .border_color(if matches_now { t.c(dot_hex) } else { t.c(t.border) })
                .when(!locked, |el| el.hover(|s| s.border_color(t.c(dot_hex))))
                .when(locked, |el| el.opacity(0.55))
                .flex()
                .items_center()
                .gap(px(6.))
                .text_xs()
                .font_weight(if matches_now { FontWeight::SEMIBOLD } else { FontWeight::MEDIUM })
                .text_color(if locked { t.c(t.t3) } else { t.c(t.t1) })
                .cursor_pointer()
                .on_click(cx.listener(move |this, _, _, cx| {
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
                    if let Some(c) = pr.color {
                        if this.editing_profile().is_default_profile() {
                            this.store.banner = BannerAmbiance(c);
                            this.store.save();
                        }
                    }
                    this.save_profile_patch(&pid_pr, patch_val.clone());
                    cx.notify();
                }))
                .child(if locked {
                    icon("lock", 11., t.c(t.t3)).into_any_element()
                } else {
                    div().w(px(8.)).h(px(8.)).rounded_full().bg(rgb(dot_hex)).into_any_element()
                })
                .child(if is_en { pr.en } else { pr.fr }),
        );
    }
    preset_row
}

/// One option of the style. A click keeps the style it leads to.
#[allow(clippy::too_many_arguments)]
fn option_chip(
    id: String,
    label: &'static str,
    on: bool,
    next: ChatStyle,
    editing: &Profile,
    shown_amb: BannerAmbiance,
    t: ThemeTokens,
    cx: &mut Context<RooftopApp>,
) -> Stateful<Div> {
    div()
        .id(SharedString::from(id))
        .px(px(10.))
        .py(px(5.))
        .rounded(px(8.))
        .bg(if on { t.ca(shown_amb.0, 0x2A) } else { t.c(t.s2) })
        .border_1()
        .border_color(if on { t.c(shown_amb.0) } else { t.c(t.border) })
        .text_xs()
        .text_color(if on { t.c(t.t1) } else { t.c(t.t2) })
        .cursor_pointer()
        .on_click(keep_style(next, editing, cx))
        .child(label)
}

/// Keeps a style on the profile being edited; one that says nothing is taken away.
fn keep_style(
    next: ChatStyle,
    editing: &Profile,
    cx: &mut Context<RooftopApp>,
) -> impl Fn(&ClickEvent, &mut Window, &mut App) + 'static {
    let id = editing.id.clone();
    let next = next.cleaned().and_then(|s| serde_json::to_value(s).ok()).unwrap_or(serde_json::Value::Null);
    cx.listener(move |this, _, _, cx| {
        this.save_profile_patch(&id, serde_json::json!({ "style": next }));
        cx.notify();
    })
}

/// A few choices under their name.
fn named(name: &'static str, t: ThemeTokens) -> Div {
    div().flex().flex_col().gap(px(6.)).child(small(name, t))
}

fn text_effects(
    app: &RooftopApp,
    editing: &Profile,
    edit_style: &ChatStyle,
    shown_amb: BannerAmbiance,
    w: Words,
    t: ThemeTokens,
    cx: &mut Context<RooftopApp>,
) -> Div {
    let is_en = app.store.lang == Lang::En;
    let cur_mode = edit_style.mode.unwrap_or(ChatColorMode::Plain);
    let mut modes = div().flex().flex_wrap().gap(px(6.));
    for mode in ChatColorMode::ALL {
        let on = cur_mode == mode;
        let next = ChatStyle { mode: (mode != ChatColorMode::Plain).then_some(mode), ..edit_style.clone() };
        let id = format!("ps-mode-{}", mode.as_str());
        modes = modes.child(
            option_chip(id, mode.label(is_en), on, next, editing, shown_amb, t, cx)
                .font_weight(if on { FontWeight::SEMIBOLD } else { FontWeight::MEDIUM }),
        );
    }
    named(w.t("Effet sur le texte", "Text effect"), t)
        .pt_2()
        .border_t_1()
        .border_color(t.c(t.border_subtle))
        .child(modes)
}

/// For the effects that go from one colour to another.
fn second_colour(
    editing: &Profile,
    edit_style: &ChatStyle,
    w: Words,
    t: ThemeTokens,
    cx: &mut Context<RooftopApp>,
) -> Div {
    let cur_c2 = edit_style
        .color2
        .clone()
        .unwrap_or_else(|| default_secondary_color(&editing.color));

    let mut c2_row = div().flex().flex_wrap().gap(px(6.));
    for &code in BannerAmbiance::COLORS.iter().take(12) {
        let hex = hex_string(code);
        let on = cur_c2.eq_ignore_ascii_case(&hex);
        let next = ChatStyle { color2: Some(hex), ..edit_style.clone() };
        c2_row = c2_row.child(
            div()
                .id(SharedString::from(format!("ps-c2-{code:06X}")))
                .w(px(28.))
                .h(px(24.))
                .rounded(px(7.))
                .bg(rgb(code))
                .border_2()
                .border_color(if on { t.c(t.t1) } else { t.c(t.s3) })
                .flex()
                .items_center()
                .justify_center()
                .when(on, |el| el.child(icon("check", 12., rgb(0xFFFFFF))))
                .cursor_pointer()
                .on_click(keep_style(next, editing, cx)),
        );
    }
    named(w.t("Couleur 2", "Second color"), t).child(c2_row)
}

/// Bold, italic, underlined, struck.
fn formats(
    editing: &Profile,
    edit_style: &ChatStyle,
    shown_amb: BannerAmbiance,
    w: Words,
    t: ThemeTokens,
    cx: &mut Context<RooftopApp>,
) -> Div {
    let turned = |now: Option<bool>| (now != Some(true)).then_some(true);
    let mut chip = |id: &str, label: &'static str, now: Option<bool>, next: ChatStyle| {
        option_chip(id.to_string(), label, now == Some(true), next, editing, shown_amb, t, cx).px(px(11.))
    };
    let (bold, italic, underline, strike) =
        (edit_style.bold, edit_style.italic, edit_style.underline, edit_style.strike);
    let was = || edit_style.clone();
    named(w.t("Format", "Format"), t).child(
        div()
            .flex()
            .flex_wrap()
            .gap(px(6.))
            .child(
                chip("ps-bold", w.t("Gras", "Bold"), bold, ChatStyle { bold: turned(bold), ..was() })
                    .font_weight(FontWeight::BOLD),
            )
            .child(
                chip("ps-italic", w.t("Italique", "Italic"), italic, ChatStyle { italic: turned(italic), ..was() })
                    .italic(),
            )
            .child(
                chip("ps-ul", w.t("Souligné", "Underline"), underline, ChatStyle { underline: turned(underline), ..was() })
                    .underline(),
            )
            .child(
                chip("ps-strike", w.t("Barré", "Strike"), strike, ChatStyle { strike: turned(strike), ..was() })
                    .line_through(),
            ),
    )
}

fn fonts(
    app: &RooftopApp,
    editing: &Profile,
    edit_style: &ChatStyle,
    shown_amb: BannerAmbiance,
    w: Words,
    t: ThemeTokens,
    cx: &mut Context<RooftopApp>,
) -> Div {
    let is_en = app.store.lang == Lang::En;
    let cur = edit_style.font.unwrap_or(ChatFont::Modern);
    let mut fonts = div().flex().flex_wrap().gap(px(6.));
    for font in ChatFont::ALL {
        let next = ChatStyle { font: (font != ChatFont::Modern).then_some(font), ..edit_style.clone() };
        let id = format!("ps-font-{}", font.as_str());
        fonts = fonts.child(
            option_chip(id, font.label(is_en), cur == font, next, editing, shown_amb, t, cx)
                .when_some(font.gpui_font(FontWeight::MEDIUM, app.store.lang), |d, f| d.font(f)),
        );
    }
    named(w.t("Police", "Font"), t).child(fonts)
}

/// What goes around each message.
fn frames(
    app: &RooftopApp,
    editing: &Profile,
    edit_style: &ChatStyle,
    shown_amb: BannerAmbiance,
    w: Words,
    t: ThemeTokens,
    cx: &mut Context<RooftopApp>,
) -> Div {
    let is_en = app.store.lang == Lang::En;
    let cur = edit_style.frame.unwrap_or(ChatFrame::None);
    let mut frames = div().flex().flex_wrap().gap(px(6.));
    for frame in ChatFrame::ALL {
        let next = ChatStyle { frame: (frame != ChatFrame::None).then_some(frame), ..edit_style.clone() };
        let id = format!("ps-frame-{}", frame.as_str());
        frames = frames.child(option_chip(id, frame.chip_label(is_en), cur == frame, next, editing, shown_amb, t, cx));
    }
    named(w.t("Décoration inline", "Inline decoration"), t).child(frames)
}

pub(super) fn style(
    app: &RooftopApp,
    editing: &Profile,
    shown_amb: BannerAmbiance,
    kept: BannerAmbiance,
    w: Words,
    t: ThemeTokens,
    cx: &mut Context<RooftopApp>,
) -> Div {
    let edit_id = editing.id.clone();
    let edit_style = editing.style.clone().unwrap_or_default();
    let cur_mode = edit_style.mode.unwrap_or(ChatColorMode::Plain);
    let live_chat_stage = super::preview::live_preview(app, editing, shown_amb, &edit_style, w, t);
    let preset_row = presets(app, editing, &edit_style, kept, shown_amb, t, cx);

    let mut style_card = div()
        .p_5()
        .rounded(px(16.))
        .bg(t.shell_header_bg(t.s1))
        .border_1()
        .border_color(t.c(t.border))
        .flex()
        .flex_col()
        .gap_4()
        .child(
            div()
                .pb_3()
                .border_b_1()
                .border_color(t.c(t.border_subtle))
                .flex()
                .items_center()
                .justify_between()
                .child(
                    div()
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
                                .child(icon("sparkles", 13.5, t.c(t.t2))),
                        )
                        .child(div().w(px(7.)).h(px(7.)).rounded_full().bg(t.c(t.green)))
                        .child(
                            div()
                                .text_size(crate::theme::fsz(13.5))
                                .font_weight(FontWeight::SEMIBOLD)
                                .text_color(t.c(t.t1))
                                .child(w.t("RP & Style d'écriture (mIRC / MSN)", "RP & Chat Style (mIRC / MSN)")),
                        ),
                )
                .when(edit_style.is_expressive(), |r| {
                    let pid_rst = edit_id.clone();
                    r.child(
                        div()
                            .id("prof-style-reset")
                            .role(gpui::Role::Button)
                            .aria_label(w.t("Tout réinitialiser", "Reset all"))
                            .px_2()
                            .py(px(3.))
                            .rounded(px(7.))
                            .bg(t.c(t.s2))
                            .hover(|s| s.bg(t.c(t.s3)))
                            .text_xs()
                            .text_color(t.c(t.t2))
                            .cursor_pointer()
                            .on_click(cx.listener(move |this, _, _, cx| {
                                this.save_profile_patch(&pid_rst, serde_json::json!({ "style": null }));
                                cx.notify();
                            }))
                            .child(w.t("Tout réinitialiser", "Reset all")),
                    )
                }),
        )
        .child(live_chat_stage)
        .child(
            div()
                .flex()
                .flex_col()
                .gap(px(6.))
                .child(hint(w.t("Styles rapides (1 clic)", "Quick styles (1 click)"), t))
                .child(preset_row),
        );

    style_card = style_card.child(text_effects(app, editing, &edit_style, shown_amb, w, t, cx));
    if matches!(cur_mode, ChatColorMode::AltChar | ChatColorMode::AltWord | ChatColorMode::Gradient) {
        style_card = style_card.child(second_colour(editing, &edit_style, w, t, cx));
    }

    style_card = style_card.child(formats(editing, &edit_style, shown_amb, w, t, cx));
    style_card = style_card.child(fonts(app, editing, &edit_style, shown_amb, w, t, cx));
    style_card = style_card.child(frames(app, editing, &edit_style, shown_amb, w, t, cx));

    style_card
}
