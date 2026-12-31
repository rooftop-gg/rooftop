//! Writing Style v2 Studio (Settings > Profile & shared with composer `+` popover).
//! Decoupled 1-3 colors, 3 clean rhythms (Solid/Gradient/AltWord), 1-char custom signs
//! with auto-mirror, 4 readable fonts, Bold/Italic, 3 saved styles, Remix, and non-destructive Pause.

use gpui::{
    Context, Div, FontWeight, SharedString, Stateful, div, prelude::*, px, rgb, rgba,
};

use crate::{
    assets::icon,
    i18n::{Lang, Words},
    profiles::{
        ChatColorMode, ChatFont, ChatStyle, Profile, STYLE_MAX_COLORS, STYLE_MAX_SAVED,
        STYLE_SIGN_SYMBOLS, StylePreset, hex_string, mirror_style_sign, parse_hex,
        resolve_style_palette,
    },
    theme::{BannerAmbiance, ThemeTokens},
    ui::{RooftopApp, pieces::settings::small},
};

/// Commit a writing-style mutation with undo history; NEVER touches `profile.color` (banner).
pub(crate) fn commit_style(
    this: &mut RooftopApp,
    pid: &str,
    next: Option<ChatStyle>,
    cx: &mut Context<RooftopApp>,
) {
    let prev = this.effective_composer_style();
    this.style_editor_undo.push(prev);
    if this.style_editor_undo.len() > 20 {
        this.style_editor_undo.remove(0);
    }
    this.composer_style_override = None;
    let val = next
        .as_ref()
        .and_then(|s| serde_json::to_value(s).ok())
        .unwrap_or(serde_json::Value::Null);
    this.save_profile_patch(pid, serde_json::json!({ "style": val }));
    cx.notify();
}

pub(crate) fn undo_style(this: &mut RooftopApp, pid: &str, cx: &mut Context<RooftopApp>) {
    if let Some(prev) = this.style_editor_undo.pop() {
        this.composer_style_override = None;
        let val = prev
            .as_ref()
            .and_then(|s| serde_json::to_value(s).ok())
            .unwrap_or(serde_json::Value::Null);
        this.save_profile_patch(pid, serde_json::json!({ "style": val }));
        cx.notify();
    }
}

fn mutate_style(
    pid: String,
    base: ChatStyle,
    f: impl Fn(&mut ChatStyle) + 'static,
    cx: &mut Context<RooftopApp>,
) -> impl Fn(&gpui::ClickEvent, &mut gpui::Window, &mut gpui::App) + 'static {
    cx.listener(move |this, _, _, cx| {
        cx.stop_propagation();
        let mut st = base.clone();
        f(&mut st);
        commit_style(this, &pid, st.cleaned(), cx);
    })
}

fn ensure_palette(st: &mut ChatStyle, fallback_hex: &str) -> Vec<String> {
    let pal = resolve_style_palette(Some(st), Some(fallback_hex));
    st.colors = Some(pal.clone());
    st.color2 = None;
    pal
}

fn named(name: &'static str, hint_right: &'static str, t: ThemeTokens) -> Div {
    div()
        .flex()
        .flex_col()
        .gap(px(6.))
        .child(
            div()
                .flex()
                .items_center()
                .justify_between()
                .gap(px(6.))
                .child(small(name, t))
                .when(!hint_right.is_empty(), |r| {
                    r.child(
                        div()
                            .text_size(crate::theme::fsz(10.5))
                            .text_color(t.c(t.t3))
                            .child(hint_right),
                    )
                }),
        )
}

fn tab_bar(
    prefix_id: &'static str,
    active_tab: u8,
    accent: u32,
    w: Words,
    t: ThemeTokens,
    cx: &mut Context<RooftopApp>,
) -> Div {
    let tabs = [
        (0u8, w.t("Couleurs", "Colors")),
        (1u8, w.t("Signes", "Signs")),
        (2u8, w.t("Texte", "Text")),
        (3u8, w.t("Styles", "Styles")),
    ];
    let mut row = div()
        .p(px(3.))
        .rounded(px(10.))
        .bg(t.c(t.s0))
        .border_1()
        .border_color(t.c(t.border))
        .flex()
        .items_center()
        .gap(px(3.));
    for (idx, lbl) in tabs {
        let on = active_tab == idx;
        row = row.child(
            div()
                .id(SharedString::from(format!("{prefix_id}-tab-{idx}")))
                .flex_1()
                .h(px(30.))
                .rounded(px(8.))
                .bg(if on { t.c(t.s2) } else { rgba(0) })
                .border_1()
                .border_color(if on { t.ca(accent, 0x99) } else { rgba(0) })
                .flex()
                .items_center()
                .justify_center()
                .text_size(crate::theme::fsz(11.5))
                .font_weight(if on { FontWeight::SEMIBOLD } else { FontWeight::MEDIUM })
                .text_color(if on { t.c(t.t1) } else { t.c(t.t3) })
                .hover(|s| s.text_color(t.c(t.t1)))
                .cursor_pointer()
                .on_click(cx.listener(move |this, _, _, cx| {
                    cx.stop_propagation();
                    this.style_editor_tab = idx;
                    cx.notify();
                }))
                .child(lbl),
        );
    }
    row
}

fn tab_colors(
    prefix_id: &'static str,
    app: &RooftopApp,
    editing: &Profile,
    edit_style: &ChatStyle,
    accent: u32,
    w: Words,
    t: ThemeTokens,
    cx: &mut Context<RooftopApp>,
) -> Div {
    let pid = editing.id.clone();
    let fallback_hex = editing.color.clone();
    let palette = resolve_style_palette(Some(edit_style), Some(&editing.color));
    let active_slot = app.style_editor_color_slot.min(palette.len().saturating_sub(1));
    let active_hex = palette
        .get(active_slot)
        .cloned()
        .unwrap_or_else(|| editing.color.clone());
    let cur_mode = edit_style.mode.unwrap_or(ChatColorMode::Plain);

    // 1) Palette slots (1 to 3 decoupled colors + Add + Rotate)
    let mut slots = div().flex().items_center().gap(px(6.));
    for (idx, hex) in palette.iter().enumerate() {
        let on = idx == active_slot;
        let code = parse_hex(hex).unwrap_or(accent);
        let can_del = palette.len() > 1;
        let pid_del = pid.clone();
        let base_del = edit_style.clone();
        let fb_del = fallback_hex.clone();

        let mut slot = div()
            .id(SharedString::from(format!("{prefix_id}-cslot-{idx}")))
            .flex_1()
            .h(px(34.))
            .px(px(8.))
            .rounded(px(8.))
            .bg(if on { t.c(t.s3) } else { t.c(t.s2) })
            .border_1()
            .border_color(if on { t.c(t.t1) } else { t.c(t.border) })
            .flex()
            .items_center()
            .gap(px(6.))
            .cursor_pointer()
            .on_click(cx.listener(move |this, _, _, cx| {
                cx.stop_propagation();
                this.style_editor_color_slot = idx;
                cx.notify();
            }))
            .child(
                div()
                    .w(px(15.))
                    .h(px(15.))
                    .rounded(px(4.))
                    .bg(rgb(code))
                    .border_1()
                    .border_color(t.hairline_strong()),
            )
            .child(
                div()
                    .text_size(crate::theme::fsz(11.5))
                    .font_weight(FontWeight::SEMIBOLD)
                    .text_color(t.c(t.t1))
                    .child(format!("C{}", idx + 1)),
            );

        if can_del {
            slot = slot.child(
                div()
                    .id(SharedString::from(format!("{prefix_id}-cdel-{idx}")))
                    .ml_auto()
                    .w(px(16.))
                    .h(px(16.))
                    .rounded_full()
                    .bg(t.c(t.s3))
                    .hover(|s| s.bg(t.ca(t.red, 0x55)))
                    .flex()
                    .items_center()
                    .justify_center()
                    .text_size(crate::theme::fsz(10.5))
                    .text_color(t.c(t.t2))
                    .cursor_pointer()
                    .on_click(cx.listener(move |this, _, _, cx| {
                        cx.stop_propagation();
                        let mut st = base_del.clone();
                        let mut pal = ensure_palette(&mut st, &fb_del);
                        if idx < pal.len() && pal.len() > 1 {
                            pal.remove(idx);
                            st.colors = Some(pal.clone());
                            if pal.len() == 1 && matches!(st.mode, Some(ChatColorMode::Gradient | ChatColorMode::AltWord | ChatColorMode::AltChar)) {
                                st.mode = Some(ChatColorMode::Solid);
                            }
                            this.style_editor_color_slot = this.style_editor_color_slot.min(pal.len().saturating_sub(1));
                            commit_style(this, &pid_del, st.cleaned(), cx);
                        }
                    }))
                    .child("×"),
            );
        }
        slots = slots.child(slot);
    }

    if palette.len() < STYLE_MAX_COLORS {
        let pid_add = pid.clone();
        let base_add = edit_style.clone();
        let fb_add = fallback_hex.clone();
        slots = slots.child(
            div()
                .id(SharedString::from(format!("{prefix_id}-cadd")))
                .h(px(34.))
                .px(px(10.))
                .rounded(px(8.))
                .bg(rgba(0))
                .border_1()
                .border_color(t.c(t.border))
                .hover(|s| s.bg(t.ca(accent, 0x20)).border_color(t.c(accent)))
                .flex()
                .items_center()
                .justify_center()
                .text_size(crate::theme::fsz(11.5))
                .font_weight(FontWeight::SEMIBOLD)
                .text_color(t.c(t.t2))
                .cursor_pointer()
                .on_click(cx.listener(move |this, _, _, cx| {
                    cx.stop_propagation();
                    let mut st = base_add.clone();
                    let mut pal = ensure_palette(&mut st, &fb_add);
                    if pal.len() < STYLE_MAX_COLORS {
                        let pool = ["#34E58C", "#38BDF8", "#9E92FF", "#F6D277", "#EC4899"];
                        let pick = pool
                            .iter()
                            .copied()
                            .find(|c| !pal.iter().any(|p| p.eq_ignore_ascii_case(c)))
                            .unwrap_or("#F6D277");
                        pal.push(pick.to_string());
                        this.style_editor_color_slot = pal.len() - 1;
                        st.colors = Some(pal);
                        st.paused = None;
                        if matches!(st.mode, None | Some(ChatColorMode::Plain | ChatColorMode::Solid)) {
                            st.mode = Some(ChatColorMode::Gradient);
                        }
                        commit_style(this, &pid_add, st.cleaned(), cx);
                    }
                }))
                .child(w.t("+ Couleur", "+ Color")),
        );
    }

    if palette.len() > 1 {
        let pid_sw = pid.clone();
        let base_sw = edit_style.clone();
        let fb_sw = fallback_hex.clone();
        slots = slots.child(
            div()
                .id(SharedString::from(format!("{prefix_id}-cswap")))
                .w(px(34.))
                .h(px(34.))
                .rounded(px(8.))
                .bg(t.c(t.s2))
                .border_1()
                .border_color(t.c(t.border))
                .hover(|s| s.border_color(t.c(accent)))
                .flex()
                .items_center()
                .justify_center()
                .text_size(crate::theme::fsz(13.))
                .text_color(t.c(t.t2))
                .cursor_pointer()
                .on_click(mutate_style(pid_sw, base_sw, move |st| {
                    let mut pal = ensure_palette(st, &fb_sw);
                    if pal.len() > 1 {
                        pal.rotate_left(1);
                        st.colors = Some(pal);
                    }
                }, cx))
                .child("⇄"),
        );
    }

    // 2) 12 quick swatches + 36-step clickable rainbow hue bar for active color slot
    let mut swatches = div().flex().flex_wrap().gap(px(5.));
    for &code in BannerAmbiance::COLORS.iter().take(12) {
        let hex = hex_string(code);
        let on = active_hex.eq_ignore_ascii_case(&hex);
        let pid_c = pid.clone();
        let base_c = edit_style.clone();
        let fb_c = fallback_hex.clone();
        let hex_pick = hex.clone();
        swatches = swatches.child(
            div()
                .id(SharedString::from(format!("{prefix_id}-sw-{code:06X}")))
                .w(px(26.))
                .h(px(24.))
                .rounded(px(6.))
                .bg(rgb(code))
                .border_2()
                .border_color(if on { t.c(t.t1) } else { t.hairline_strong() })
                .flex()
                .items_center()
                .justify_center()
                .when(on, |el| el.child(icon("check", 11., t.c(t.accent_ink))))
                .cursor_pointer()
                .on_click(mutate_style(pid_c, base_c, move |st| {
                    let mut pal = ensure_palette(st, &fb_c);
                    let idx = active_slot.min(pal.len().saturating_sub(1));
                    if let Some(slot) = pal.get_mut(idx) {
                        *slot = hex_pick.clone();
                    }
                    st.colors = Some(pal);
                    st.paused = None;
                    if matches!(st.mode, None | Some(ChatColorMode::Plain)) {
                        st.mode = Some(ChatColorMode::Solid);
                    }
                }, cx)),
        );
    }

    let mut rainbow = div()
        .h(px(16.))
        .rounded_full()
        .overflow_hidden()
        .border_1()
        .border_color(t.hairline_strong())
        .flex()
        .w_full();
    const STEPS: usize = 36;
    for i in 0..STEPS {
        let amb = BannerAmbiance::from_hue(i as f64 / STEPS as f64);
        let hex_pick = hex_string(amb.0);
        let pid_h = pid.clone();
        let base_h = edit_style.clone();
        let fb_h = fallback_hex.clone();
        rainbow = rainbow.child(
            div()
                .id(SharedString::from(format!("{prefix_id}-hue-{i}")))
                .flex_1()
                .h_full()
                .bg(rgb(amb.0))
                .cursor_pointer()
                .on_click(mutate_style(pid_h, base_h, move |st| {
                    let mut pal = ensure_palette(st, &fb_h);
                    let idx = active_slot.min(pal.len().saturating_sub(1));
                    if let Some(slot) = pal.get_mut(idx) {
                        *slot = hex_pick.clone();
                    }
                    st.colors = Some(pal);
                    st.paused = None;
                    if matches!(st.mode, None | Some(ChatColorMode::Plain)) {
                        st.mode = Some(ChatColorMode::Solid);
                    }
                }, cx)),
        );
    }

    // 3) 3 clean color rhythms (Uni / Dégradé / Par mot)
    let mut modes = div().flex().items_center().gap(px(6.));
    for mode in ChatColorMode::EDITOR_ALL {
        let on = cur_mode == mode;
        let lbl = match (mode, app.store.lang == Lang::En) {
            (ChatColorMode::Solid, false) => "Uni",
            (ChatColorMode::Solid, true) => "Solid",
            (ChatColorMode::Gradient, false) => "Dégradé",
            (ChatColorMode::Gradient, true) => "Gradient",
            (ChatColorMode::AltWord, false) => "Par mot",
            (ChatColorMode::AltWord, true) => "By word",
            _ => mode.label(app.store.lang == Lang::En),
        };
        let pid_m = pid.clone();
        let base_m = edit_style.clone();
        let fb_m = fallback_hex.clone();
        modes = modes.child(
            div()
                .id(SharedString::from(format!("{prefix_id}-mode-{}", mode.as_str())))
                .flex_1()
                .h(px(32.))
                .rounded(px(8.))
                .bg(if on { t.ca(accent, 0x2A) } else { t.c(t.s2) })
                .border_1()
                .border_color(if on { t.c(accent) } else { t.c(t.border) })
                .flex()
                .items_center()
                .justify_center()
                .text_size(crate::theme::fsz(12.))
                .font_weight(if on { FontWeight::SEMIBOLD } else { FontWeight::MEDIUM })
                .text_color(if on { t.c(t.t1) } else { t.c(t.t2) })
                .cursor_pointer()
                .on_click(mutate_style(pid_m, base_m, move |st| {
                    let mut pal = ensure_palette(st, &fb_m);
                    if matches!(mode, ChatColorMode::Gradient | ChatColorMode::AltWord) && pal.len() < 2 {
                        pal.push(crate::profiles::default_secondary_color(&pal[0]));
                        st.colors = Some(pal);
                    }
                    st.mode = Some(mode);
                    st.paused = None;
                }, cx))
                .child(lbl),
        );
    }

    div()
        .flex()
        .flex_col()
        .gap(px(10.))
        .child(
            named(
                w.t("Couleurs d'écriture (1 à 3)", "Writing colors (1 to 3)"),
                w.t("Bannière intacte", "Banner untouched"),
                t,
            )
            .child(slots),
        )
        .child(
            named(
                w.t("Teinte libre ou pastilles", "Free hue or swatches"),
                "",
                t,
            )
            .child(swatches)
            .child(rainbow),
        )
        .child(named(w.t("Rendu couleur", "Color style"), "", t).child(modes))
}

fn tab_signs(
    prefix_id: &'static str,
    app: &RooftopApp,
    editing: &Profile,
    edit_style: &ChatStyle,
    accent: u32,
    w: Words,
    t: ThemeTokens,
    cx: &mut Context<RooftopApp>,
) -> Div {
    let pid = editing.id.clone();
    let palette = resolve_style_palette(Some(edit_style), Some(&editing.color));
    let cur_pre = edit_style.prefix.clone().unwrap_or_default();
    let cur_suf = edit_style.suffix.clone().unwrap_or_default();
    let mirror = app.style_editor_mirror;
    let side = app.style_editor_sign_side;

    let side_box = |id: String, label: &'static str, val: String, idx: u8| -> Stateful<Div> {
        let on = !mirror && side == idx;
        div()
            .id(SharedString::from(id))
            .flex_1()
            .h(px(38.))
            .px(px(10.))
            .rounded(px(8.))
            .bg(t.c(t.s0))
            .border_1()
            .border_color(if on { t.c(accent) } else { t.c(t.border) })
            .flex()
            .items_center()
            .justify_between()
            .cursor_pointer()
            .on_click(cx.listener(move |this, _, _, cx| {
                cx.stop_propagation();
                this.style_editor_sign_side = idx;
                cx.notify();
            }))
            .child(
                div()
                    .text_size(crate::theme::fsz(10.5))
                    .text_color(t.c(t.t3))
                    .child(label),
            )
            .child(
                div()
                    .text_size(crate::theme::fsz(15.))
                    .font_weight(FontWeight::SEMIBOLD)
                    .text_color(if val.is_empty() { t.c(t.t3) } else { t.c(t.t1) })
                    .child(if val.is_empty() { "—".to_string() } else { val }),
            )
    };

    let pair = div()
        .flex()
        .items_center()
        .gap(px(8.))
        .child(side_box(format!("{prefix_id}-side-pre"), w.t("Devant", "Before"), cur_pre.clone(), 0))
        .child(div().text_size(crate::theme::fsz(11.)).text_color(t.c(t.t3)).child(w.t("texte", "text")))
        .child(side_box(format!("{prefix_id}-side-suf"), w.t("Derrière", "After"), cur_suf.clone(), 1));

    let mirror_row = div()
        .id(SharedString::from(format!("{prefix_id}-mirror")))
        .px(px(10.))
        .py(px(7.))
        .rounded(px(8.))
        .bg(t.c(t.s0))
        .border_1()
        .border_color(if mirror { t.ca(accent, 0x88) } else { t.c(t.border) })
        .flex()
        .items_center()
        .justify_between()
        .cursor_pointer()
        .on_click(cx.listener(move |this, _, _, cx| {
            cx.stop_propagation();
            this.style_editor_mirror = !this.style_editor_mirror;
            cx.notify();
        }))
        .child(
            div()
                .text_size(crate::theme::fsz(11.5))
                .text_color(t.c(t.t2))
                .child(w.t("Miroir auto (« → » · ✦ → ✦)", "Auto-mirror (« → » · ✦ → ✦)")),
        )
        .child(
            div()
                .px(px(8.))
                .py(px(2.))
                .rounded_full()
                .bg(if mirror { t.c(accent) } else { t.c(t.s3) })
                .text_size(crate::theme::fsz(10.5))
                .font_weight(FontWeight::SEMIBOLD)
                .text_color(if mirror { t.c(t.accent_ink) } else { t.c(t.t3) })
                .child(if mirror { "ON" } else { "OFF" }),
        );

    let mut tray = div().flex().flex_wrap().gap(px(5.));
    for (i, &sym) in STYLE_SIGN_SYMBOLS.iter().enumerate() {
        let on = cur_pre == sym || cur_suf == sym;
        let pid_s = pid.clone();
        let base_s = edit_style.clone();
        tray = tray.child(
            div()
                .id(SharedString::from(format!("{prefix_id}-sym-{i}")))
                .w(px(34.))
                .h(px(32.))
                .rounded(px(8.))
                .bg(if on { t.ca(accent, 0x2A) } else { t.c(t.s2) })
                .border_1()
                .border_color(if on { t.c(accent) } else { t.c(t.border) })
                .flex()
                .items_center()
                .justify_center()
                .text_size(crate::theme::fsz(14.))
                .text_color(t.c(t.t1))
                .cursor_pointer()
                .on_click(mutate_style(pid_s, base_s, move |st| {
                    st.frame = None;
                    st.paused = None;
                    if mirror {
                        st.prefix = Some(sym.to_string());
                        st.suffix = Some(mirror_style_sign(sym));
                    } else if side == 1 {
                        st.suffix = Some(sym.to_string());
                    } else {
                        st.prefix = Some(sym.to_string());
                    }
                }, cx))
                .child(sym),
        );
    }

    // Sign color row (Auto / C1 / C2 / C3 / Aucun)
    let mut sc_row = div().flex().items_center().gap(px(5.));
    let pid_auto = pid.clone();
    let base_auto = edit_style.clone();
    sc_row = sc_row.child(
        div()
            .id(SharedString::from(format!("{prefix_id}-sc-auto")))
            .px(px(9.))
            .py(px(5.))
            .rounded(px(8.))
            .bg(if edit_style.sign_color.is_none() { t.ca(accent, 0x2A) } else { t.c(t.s2) })
            .border_1()
            .border_color(if edit_style.sign_color.is_none() { t.c(accent) } else { t.c(t.border) })
            .text_size(crate::theme::fsz(11.5))
            .text_color(t.c(t.t1))
            .cursor_pointer()
            .on_click(mutate_style(pid_auto, base_auto, |st| {
                st.sign_color = None;
            }, cx))
            .child("Auto"),
    );
    for (idx, hex) in palette.iter().enumerate() {
        let on = edit_style.sign_color == Some(idx as u8);
        let code = parse_hex(hex).unwrap_or(accent);
        let pid_sc = pid.clone();
        let base_sc = edit_style.clone();
        sc_row = sc_row.child(
            div()
                .id(SharedString::from(format!("{prefix_id}-sc-{idx}")))
                .px(px(8.))
                .py(px(5.))
                .rounded(px(8.))
                .bg(if on { t.ca(accent, 0x2A) } else { t.c(t.s2) })
                .border_1()
                .border_color(if on { t.c(accent) } else { t.c(t.border) })
                .flex()
                .items_center()
                .gap(px(5.))
                .text_size(crate::theme::fsz(11.5))
                .text_color(t.c(t.t1))
                .cursor_pointer()
                .on_click(mutate_style(pid_sc, base_sc, move |st| {
                    st.sign_color = Some(idx as u8);
                }, cx))
                .child(div().w(px(10.)).h(px(10.)).rounded(px(4.)).bg(rgb(code)))
                .child(format!("C{}", idx + 1)),
        );
    }
    let pid_clr = pid.clone();
    let base_clr = edit_style.clone();
    sc_row = sc_row.child(
        div()
            .id(SharedString::from(format!("{prefix_id}-sc-none")))
            .ml_auto()
            .px(px(9.))
            .py(px(5.))
            .rounded(px(8.))
            .bg(t.c(t.s2))
            .border_1()
            .border_color(t.c(t.border))
            .text_size(crate::theme::fsz(11.5))
            .text_color(t.c(t.t2))
            .cursor_pointer()
            .on_click(mutate_style(pid_clr, base_clr, |st| {
                st.prefix = None;
                st.suffix = None;
                st.frame = None;
            }, cx))
            .child(w.t("Aucun", "None")),
    );

    div()
        .flex()
        .flex_col()
        .gap(px(9.))
        .child(
            named(
                w.t("Tes propres signes", "Your own signs"),
                w.t("1 par côté · 1× par bloc", "1 per side · once per group"),
                t,
            )
            .child(pair)
            .child(mirror_row),
        )
        .child(named(w.t("Insérer en 1 clic", "Insert in 1 click"), "", t).child(tray))
        .child(named(w.t("Couleur des signes", "Sign color"), "", t).child(sc_row))
}

fn tab_text(
    prefix_id: &'static str,
    app: &RooftopApp,
    editing: &Profile,
    edit_style: &ChatStyle,
    accent: u32,
    w: Words,
    t: ThemeTokens,
    cx: &mut Context<RooftopApp>,
) -> Div {
    let pid = editing.id.clone();
    let is_en = app.store.lang == Lang::En;
    let cur_font = edit_style.font.unwrap_or(ChatFont::Modern);

    let mut font_rows = div().flex().flex_col().gap(px(6.));
    for pair in ChatFont::EDITOR_ALL.chunks(2) {
        let mut r = div().flex().gap(px(6.));
        for &font in pair {
            let on = cur_font == font;
            let pid_f = pid.clone();
            let base_f = edit_style.clone();
            r = r.child(
                div()
                    .id(SharedString::from(format!("{prefix_id}-font-{}", font.as_str())))
                    .flex_1()
                    .h(px(36.))
                    .px(px(11.))
                    .rounded(px(8.))
                    .bg(if on { t.ca(accent, 0x2A) } else { t.c(t.s2) })
                    .border_1()
                    .border_color(if on { t.c(accent) } else { t.c(t.border) })
                    .flex()
                    .items_center()
                    .justify_between()
                    .text_size(crate::theme::fsz(12.5))
                    .text_color(if on { t.c(t.t1) } else { t.c(t.t2) })
                    .when_some(font.gpui_font(FontWeight::MEDIUM, app.store.lang), |d, f| d.font(f))
                    .cursor_pointer()
                    .on_click(mutate_style(pid_f, base_f, move |st| {
                        st.font = (font != ChatFont::Modern).then_some(font);
                        st.paused = None;
                    }, cx))
                    .child(font.label(is_en))
                    .child(div().opacity(0.55).child("Aa")),
            );
        }
        font_rows = font_rows.child(r);
    }

    let bold_on = edit_style.bold == Some(true);
    let italic_on = edit_style.italic == Some(true);
    let pid_b = pid.clone();
    let base_b = edit_style.clone();
    let pid_i = pid.clone();
    let base_i = edit_style.clone();

    let fmt_row = div()
        .flex()
        .gap(px(6.))
        .child(
            div()
                .id(SharedString::from(format!("{prefix_id}-bold")))
                .flex_1()
                .h(px(34.))
                .rounded(px(8.))
                .bg(if bold_on { t.ca(accent, 0x2A) } else { t.c(t.s2) })
                .border_1()
                .border_color(if bold_on { t.c(accent) } else { t.c(t.border) })
                .flex()
                .items_center()
                .justify_center()
                .text_size(crate::theme::fsz(12.5))
                .font_weight(FontWeight::BOLD)
                .text_color(if bold_on { t.c(t.t1) } else { t.c(t.t2) })
                .cursor_pointer()
                .on_click(mutate_style(pid_b, base_b, |st| {
                    st.bold = (st.bold != Some(true)).then_some(true);
                    st.paused = None;
                }, cx))
                .child(w.t("Gras", "Bold")),
        )
        .child(
            div()
                .id(SharedString::from(format!("{prefix_id}-italic")))
                .flex_1()
                .h(px(34.))
                .rounded(px(8.))
                .bg(if italic_on { t.ca(accent, 0x2A) } else { t.c(t.s2) })
                .border_1()
                .border_color(if italic_on { t.c(accent) } else { t.c(t.border) })
                .flex()
                .items_center()
                .justify_center()
                .text_size(crate::theme::fsz(12.5))
                .italic()
                .text_color(if italic_on { t.c(t.t1) } else { t.c(t.t2) })
                .cursor_pointer()
                .on_click(mutate_style(pid_i, base_i, |st| {
                    st.italic = (st.italic != Some(true)).then_some(true);
                    st.paused = None;
                }, cx))
                .child(w.t("Italique", "Italic")),
        );

    div()
        .flex()
        .flex_col()
        .gap(px(10.))
        .child(named(w.t("Police d'écriture", "Font"), w.t("4 voix lisibles", "4 readable fonts"), t).child(font_rows))
        .child(
            named(w.t("Format permanent", "Permanent format"), "", t)
                .child(fmt_row)
                .child(
                    div()
                        .text_size(crate::theme::fsz(10.5))
                        .text_color(t.c(t.t3))
                        .child(w.t(
                            "Souligné et barré restent ponctuels dans un message.",
                            "Underline and strike stay per-message in Markdown.",
                        )),
                ),
        )
}

fn tab_styles(
    prefix_id: &'static str,
    app: &RooftopApp,
    editing: &Profile,
    edit_style: &ChatStyle,
    accent: u32,
    w: Words,
    t: ThemeTokens,
    cx: &mut Context<RooftopApp>,
) -> Div {
    let pid = editing.id.clone();
    let is_en = app.store.lang == Lang::En;

    // 1) Up to 3 personal saved styles
    let mut saved_row = div().flex().gap(px(6.));
    for (idx, (name, st)) in app.store.saved_chat_styles.iter().take(STYLE_MAX_SAVED).enumerate() {
        let pid_ap = pid.clone();
        let st_ap = st.clone();
        let dot_hex = st
            .colors
            .as_ref()
            .and_then(|c| c.first())
            .and_then(|h| parse_hex(h))
            .unwrap_or(accent);
        saved_row = saved_row.child(
            div()
                .id(SharedString::from(format!("{prefix_id}-saved-{idx}")))
                .flex_1()
                .px(px(8.))
                .py(px(7.))
                .rounded(px(8.))
                .bg(t.c(t.s2))
                .border_1()
                .border_color(t.c(t.border))
                .hover(|s| s.border_color(t.c(accent)))
                .flex()
                .items_center()
                .gap(px(5.))
                .cursor_pointer()
                .on_click(cx.listener(move |this, _, _, cx| {
                    cx.stop_propagation();
                    let mut next = st_ap.clone();
                    next.paused = None;
                    commit_style(this, &pid_ap, next.cleaned(), cx);
                }))
                .child(div().w(px(7.)).h(px(7.)).rounded_full().bg(rgb(dot_hex)))
                .child(
                    div()
                        .flex_1()
                        .min_w_0()
                        .truncate()
                        .text_size(crate::theme::fsz(11.5))
                        .font_weight(FontWeight::MEDIUM)
                        .text_color(t.c(t.t1))
                        .child(name.clone()),
                )
                .child(
                    div()
                        .id(SharedString::from(format!("{prefix_id}-saved-del-{idx}")))
                        .text_size(crate::theme::fsz(11.))
                        .text_color(t.c(t.t3))
                        .hover(|s| s.text_color(t.c(t.t1)))
                        .cursor_pointer()
                        .on_click(cx.listener(move |this, _, _, cx| {
                            cx.stop_propagation();
                            if idx < this.store.saved_chat_styles.len() {
                                this.store.saved_chat_styles.remove(idx);
                                this.store.save();
                                cx.notify();
                            }
                        }))
                        .child("×"),
                ),
        );
    }
    if app.store.saved_chat_styles.len() < STYLE_MAX_SAVED {
        let cur_snap = edit_style.clone();
        saved_row = saved_row.child(
            div()
                .id(SharedString::from(format!("{prefix_id}-saved-add")))
                .flex_1()
                .px(px(8.))
                .py(px(7.))
                .rounded(px(8.))
                .border_1()
                .border_color(t.c(t.border))
                .hover(|s| s.bg(t.ca(accent, 0x20)).border_color(t.c(accent)))
                .flex()
                .items_center()
                .justify_center()
                .text_size(crate::theme::fsz(11.5))
                .font_weight(FontWeight::SEMIBOLD)
                .text_color(t.c(t.t2))
                .cursor_pointer()
                .on_click(cx.listener(move |this, _, _, cx| {
                    cx.stop_propagation();
                    let mut st = cur_snap.clone();
                    st.paused = None;
                    if let Some(clean) = st.cleaned() {
                        if this.store.saved_chat_styles.len() < STYLE_MAX_SAVED {
                            let n = this.store.saved_chat_styles.len() + 1;
                            this.store.saved_chat_styles.push((format!("Style {n}"), clean));
                            this.store.save();
                            cx.notify();
                        }
                    }
                }))
                .child(w.t("+ Sauver", "+ Save")),
        );
    }

    // 2) Harmonious Remix (keeps custom signs intact!)
    let pid_rmx = pid.clone();
    let base_rmx = edit_style.clone();
    let remix_btn = div()
        .id(SharedString::from(format!("{prefix_id}-remix")))
        .h(px(34.))
        .rounded(px(8.))
        .bg(t.ca(accent, 0x28))
        .border_1()
        .border_color(t.ca(accent, 0x88))
        .hover(|s| s.bg(t.ca(accent, 0x3A)))
        .flex()
        .items_center()
        .justify_center()
        .gap(px(6.))
        .text_size(crate::theme::fsz(12.))
        .font_weight(FontWeight::SEMIBOLD)
        .text_color(t.c(t.t1))
        .cursor_pointer()
        .on_click(mutate_style(pid_rmx, base_rmx, |st| {
            let nanos = std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .map(|d| d.subsec_nanos())
                .unwrap_or(42);
            let base_h = (nanos % 360) as f64 / 360.0;
            let spread = (40 + (nanos / 7) % 40) as f64 / 360.0;
            let count = if (nanos / 13) % 2 == 0 { 3 } else { 2 };
            let cols: Vec<String> = (0..count)
                .map(|i| hex_string(BannerAmbiance::from_hue((base_h + i as f64 * spread) % 1.0).0))
                .collect();
            st.colors = Some(cols);
            st.color2 = None;
            st.mode = Some(if (nanos / 5) % 3 == 0 {
                ChatColorMode::AltWord
            } else {
                ChatColorMode::Gradient
            });
            st.paused = None;
        }, cx))
        .child(icon("sparkles", 12.5, t.c(t.accent_soft)))
        .child(w.t("Remix harmonieux (garde tes signes)", "Harmonious remix (keeps signs)"));

    // 3) Clean inspirations (demoted here, never touch profile banner!) + unlocked game rewards
    let has_o4b = app.me.as_ref().and_then(|id| app.members.get(id)).is_some_and(|m| m.o4b == Some(true))
        || app.inventory.badges.iter().any(|b| b.id == "o4b");
    let has_wolf = app.me.as_ref().and_then(|id| app.members.get(id)).is_some_and(|m| m.werewolf == Some(true))
        || app.inventory.badges.iter().any(|b| b.id == "werewolf");

    let mut insp_row = div().flex().flex_wrap().gap(px(5.));
    for pr in StylePreset::ALL {
        // Skip retired destructive presets (`altchar`, `pill`) from the v2 picker
        if matches!(pr.id, "altchar" | "pill") {
            continue;
        }
        if pr.reward_game == Some("out-4-blood") && !has_o4b {
            continue;
        }
        if pr.reward_game == Some("werewolf") && !has_wolf {
            continue;
        }
        let pid_i = pid.clone();
        let dot_hex = pr.color.unwrap_or(accent);
        insp_row = insp_row.child(
            div()
                .id(SharedString::from(format!("{prefix_id}-insp-{}", pr.id)))
                .px(px(9.))
                .py(px(5.))
                .rounded_full()
                .bg(t.c(t.s2))
                .border_1()
                .border_color(t.c(t.border))
                .hover(|s| s.border_color(t.c(dot_hex)))
                .flex()
                .items_center()
                .gap(px(5.))
                .text_size(crate::theme::fsz(11.))
                .text_color(t.c(t.t2))
                .cursor_pointer()
                .on_click(cx.listener(move |this, _, _, cx| {
                    cx.stop_propagation();
                    let next = if pr.id == "clean" {
                        None
                    } else {
                        let mut st = pr.to_chat_style().unwrap_or_default();
                        let mut cols = Vec::new();
                        if let Some(c1) = pr.color {
                            cols.push(hex_string(c1));
                        }
                        if let Some(c2) = pr.color2 {
                            cols.push(c2.to_string());
                        }
                        if !cols.is_empty() {
                            st.colors = Some(cols);
                            st.color2 = None;
                        }
                        if let Some(fr) = pr.frame {
                            let (o, c) = fr.glyphs();
                            st.prefix = crate::profiles::clean_style_sign(o);
                            st.suffix = crate::profiles::clean_style_sign(c);
                            st.frame = None;
                        }
                        st.underline = None;
                        st.strike = None;
                        st.cleaned()
                    };
                    commit_style(this, &pid_i, next, cx);
                }))
                .child(div().w(px(7.)).h(px(7.)).rounded_full().bg(rgb(dot_hex)))
                .child(if is_en { pr.en } else { pr.fr }),
        );
    }

    div()
        .flex()
        .flex_col()
        .gap(px(10.))
        .child(named(w.t("Mes styles sauvegardés (max 3)", "My saved styles (max 3)"), "", t).child(saved_row))
        .child(remix_btn)
        .child(
            named(
                w.t("Inspirations", "Inspirations"),
                w.t("Bannière intacte", "Banner untouched"),
                t,
            )
            .child(insp_row),
        )
}

/// Shared v2 4-tab studio controls used in BOTH Settings > Profile and the composer `+` popover.
pub(crate) fn studio_controls(
    prefix_id: &'static str,
    app: &RooftopApp,
    editing: &Profile,
    edit_style: &ChatStyle,
    accent: u32,
    w: Words,
    t: ThemeTokens,
    cx: &mut Context<RooftopApp>,
) -> Div {
    let tab = app.style_editor_tab.min(3);
    let body = match tab {
        1 => tab_signs(prefix_id, app, editing, edit_style, accent, w, t, cx),
        2 => tab_text(prefix_id, app, editing, edit_style, accent, w, t, cx),
        3 => tab_styles(prefix_id, app, editing, edit_style, accent, w, t, cx),
        _ => tab_colors(prefix_id, app, editing, edit_style, accent, w, t, cx),
    };
    div()
        .flex()
        .flex_col()
        .gap(px(10.))
        .child(tab_bar(prefix_id, tab, accent, w, t, cx))
        .child(body)
}

pub(super) fn style(
    app: &RooftopApp,
    editing: &Profile,
    shown_amb: BannerAmbiance,
    _kept: BannerAmbiance,
    w: Words,
    t: ThemeTokens,
    cx: &mut Context<RooftopApp>,
) -> Div {
    let edit_id = editing.id.clone();
    let edit_style = editing.style.clone().unwrap_or_default();
    let paused = edit_style.paused == Some(true);
    let has_saved = edit_style.has_saved_style();
    let has_undo = !app.style_editor_undo.is_empty();
    let live_chat_stage = super::preview::live_preview(app, editing, shown_amb, &edit_style, w, t);

    let mut actions = div().flex().items_center().gap(px(6.));
    if has_undo {
        let pid_u = edit_id.clone();
        actions = actions.child(
            div()
                .id("prof-style-undo")
                .px(px(8.))
                .py(px(4.))
                .rounded(px(8.))
                .bg(t.c(t.s2))
                .hover(|s| s.bg(t.c(t.s3)))
                .text_xs()
                .text_color(t.c(t.t2))
                .cursor_pointer()
                .on_click(cx.listener(move |this, _, _, cx| {
                    undo_style(this, &pid_u, cx);
                }))
                .child(w.t("Annuler", "Undo")),
        );
    }
    if has_saved {
        actions = actions.child(
            div()
                .id("prof-style-pause")
                .px(px(9.))
                .py(px(4.))
                .rounded(px(8.))
                .bg(if paused { t.ca(t.accent, 0x2A) } else { t.c(t.s2) })
                .border_1()
                .border_color(if paused { t.c(t.accent) } else { t.c(t.border) })
                .text_xs()
                .font_weight(FontWeight::SEMIBOLD)
                .text_color(t.c(t.t1))
                .cursor_pointer()
                .on_click(cx.listener(|this, _, _, cx| {
                    this.toggle_pause_writing_style();
                    cx.notify();
                }))
                .child(if paused { w.t("Reprendre", "Resume") } else { w.t("Pause", "Pause") }),
        );
    }

    div()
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
                                .rounded(px(8.))
                                .bg(t.c(t.s2))
                                .border_1()
                                .border_color(t.hairline())
                                .flex_shrink_0()
                                .flex()
                                .items_center()
                                .justify_center()
                                .child(icon("sparkles", 13.5, t.c(t.t2))),
                        )
                        .child(div().w(px(7.)).h(px(7.)).rounded_full().bg(if paused { t.c(t.t3) } else { t.c(t.green) }))
                        .child(
                            div()
                                .text_size(crate::theme::fsz(13.5))
                                .font_weight(FontWeight::SEMIBOLD)
                                .text_color(t.c(t.t1))
                                .child(w.t("Style d'écriture", "Writing style")),
                        ),
                )
                .child(actions),
        )
        .child(live_chat_stage)
        .child(studio_controls("ps", app, editing, &edit_style, shown_amb.0, w, t, cx))
}
