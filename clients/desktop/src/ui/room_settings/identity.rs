//! The room itself: its name and topic, its picture, its banner, its tint; and deleting it.
use super::*;
use crate::ui::pieces::button::icon_button;

pub(super) fn render_identity(
    app: &mut RooftopApp,
    ch: &Channel,
    caps: &ChannelCapabilities,
    t: ThemeTokens,
    cx: &mut Context<RooftopApp>,
) -> Option<gpui::AnyElement> {
    let w = Words::new(app.store.lang);
    let afk = app.is_afk_channel(ch);
    let picture = app.may_edit_room_image(ch);
    let writes = caps.edit || caps.rename;
    if !writes && !picture {
        return None;
    }
    let mut save = Vec::new();
    if writes {
        let cid = ch.id.clone();
        save.push(
            btn("rs-save", t.c(t.main_hover))
                .bg(t.c(t.accent))
                .border_color(t.c(t.accent))
                .text_color(on_fill())
                .on_click(cx.listener(move |this, _, _, cx| this.save_room_settings(&cid, cx)))
                .child(w.t("Enregistrer", "Save"))
                .into_any_element(),
        );
    }
    let mut form = div().flex_1().min_w_0().flex().flex_col().gap_2();
    if writes {
        if caps.rename {
            form = form.child(
                styled_text_input(
                    "rs-name",
                    app.room_cfg_name_input.downgrade(),
                    w.t("Nom du salon", "Room name"),
                    t.c(t.input_well),
                    t.c(t.border),
                    t.c(t.t1),
                    t.c(t.t3),
                )
                .w_full()
                .h(px(34.))
                .py(px(8.))
                .px_3()
                .rounded(px(8.)),
            );
        } else if caps.permanent_lobby {
            form = form.child(
                div()
                    .w_full()
                    .h(px(34.))
                    .px_3()
                    .rounded(px(8.))
                    .bg(t.c(t.s2))
                    .border_1()
                    .border_color(t.hairline())
                    .flex()
                    .items_center()
                    .justify_between()
                    .gap_2()
                    .text_xs()
                    .text_color(t.c(t.t3))
                    .child(ch.name.clone())
                    .child(
                        div()
                            .flex()
                            .items_center()
                            .gap(px(4.))
                            .child(icon("lock", 11., t.c(t.t3)))
                            .child(w.t("Salon permanent", "Permanent room")),
                    ),
            );
        }
        if caps.edit {
            form = form.child(
                styled_text_input(
                    "rs-topic",
                    app.room_cfg_topic_input.downgrade(),
                    w.t("De quoi on parle ici ?", "What's this room about?"),
                    t.c(t.input_well),
                    t.c(t.border),
                    t.c(t.t1),
                    t.c(t.t3),
                )
                .w_full()
                .h(px(34.))
                .py(px(8.))
                .px_3()
                .rounded(px(8.)),
            );
        }
    } else {
        form = form.child(div().text_sm().font_weight(FontWeight::SEMIBOLD).text_color(t.c(t.t1)).child(ch.name.clone()));
    }
    let mut sec = part(w.t("Salon", "Room"), save, t)
        .child(div().flex().items_center().gap_3().child(room_tile(app, ch, 78., t)).child(form));

    let mut look = div().flex().flex_wrap().items_center().gap_2();
    if picture {
        let has = ch.image.as_deref().is_some_and(|s| !s.trim().is_empty());
        let (set, rm) = (ch.id.clone(), ch.id.clone());
        look = look.child(
            soft_btn("rs-pic-set", t)
                .on_click(cx.listener(move |this, _, _, cx| {
                    this.upload_room_picture(set.clone());
                    cx.notify();
                }))
                .child(icon("image-plus", 13., t.c(t.t1)))
                .child(if has { w.t("Changer l'image", "Change image") } else { w.t("Choisir une image", "Choose image") }),
        );
        if has {
            look = look.child(bin("rs-pic-rm", w.t("Retirer", "Remove"), t).on_click(cx.listener(move |this, _, _, cx| {
                this.remove_room_picture(&rm);
                cx.notify();
            })));
        }
    }
    if caps.edit && !afk {
        let has = ch.banner.as_deref().is_some_and(|s| !s.trim().is_empty());
        let (set, rm) = (ch.id.clone(), ch.id.clone());
        let mark = match app.resolve_room_banner(ch) {
            Some(im) => div()
                .w(px(40.))
                .h(px(18.))
                .rounded(px(4.))
                .overflow_hidden()
                .child(gpui::img(im).size_full().object_fit(gpui::ObjectFit::Cover))
                .into_any_element(),
            None => icon("image-plus", 13., t.c(t.t1)).into_any_element(),
        };
        look = look.child(
            soft_btn("rs-banner-set", t)
                .on_click(cx.listener(move |this, _, _, cx| {
                    this.pick_room_banner(set.clone());
                    cx.notify();
                }))
                .child(mark)
                .child(if has { w.t("Changer la bannière", "Change banner") } else { w.t("Ajouter une bannière", "Add banner") }),
        );
        if has {
            look = look.child(bin("rs-banner-rm", w.t("Retirer", "Remove"), t).on_click(cx.listener(move |this, _, _, cx| {
                this.remove_room_banner(&rm);
                cx.notify();
            })));
        }
        let now = ch.bg.as_deref().map(str::to_ascii_uppercase);
        let mut tints = div().ml_auto().flex().items_center().gap(px(8.));
        let presets = crate::profiles::PROFILE_BG_PRESETS.iter().map(|&(code, fr, en)| (Some(code), fr, en));
        for (code, fr, en) in std::iter::once((None, "Par défaut", "Default")).chain(presets) {
            let hex = code.map(crate::profiles::hex_string);
            let on = now == hex;
            let cid = ch.id.clone();
            let id = code.map_or_else(|| "rs-bg-clear".to_string(), |c| format!("rs-bg-{c:06x}"));
            tints = tints.child(
                div()
                    .id(SharedString::from(id))
                    .w(px(24.))
                    .h(px(24.))
                    .rounded_full()
                    .bg(code.map_or(t.c(t.s2), rgb))
                    .border_2()
                    .border_color(if on { t.c(t.accent) } else { t.hairline_strong() })
                    .cursor_pointer()
                    .tooltip(crate::ui::tooltip_pill(w.t(fr, en), t))
                    .on_click(cx.listener(move |this, _, _, cx| {
                        if !on {
                            this.set_room_bg(&cid, hex.clone());
                        }
                        cx.notify();
                    })),
            );
        }
        look = look.child(tints);
    }
    sec = sec.child(look);
    if let Some(draft) = app.room_banner_draft.as_ref().filter(|d| app.accepts_room_banner(d)) {
        for (label, width) in [(w.t("Ordinateur", "Desktop"), 1.), (w.t("Mobile", "Mobile"), 0.55)] {
            sec = sec.child(div().text_sm().child(label)).child(
                div().w(gpui::relative(width)).aspect_ratio(8.).flex_shrink_0().overflow_hidden()
                    .child(gpui::img(draft.preview.clone()).size_full().object_fit(gpui::ObjectFit::Cover))
            );
        }
        sec = sec.child(div().flex().gap(px(8.))
            .child(soft_btn("rs-banner-cancel", t).on_click(cx.listener(|this, _, _, cx| {
                this.clear_room_banner_preview();
                cx.notify();
            })).child(w.t("Annuler", "Cancel")))
            .child(soft_btn("rs-banner-apply", t).on_click(cx.listener(|this, _, _, cx| {
                this.apply_room_banner();
                cx.notify();
            })).child(w.t("Appliquer", "Apply"))));
    }

    let legacy = if caps.edit && !afk { legacy_modes(ch) } else { Vec::new() };
    if !legacy.is_empty() {
        let fr = legacy.iter().map(|(fr, _)| *fr).collect::<Vec<_>>().join(", ");
        let en = legacy.iter().map(|(_, en)| *en).collect::<Vec<_>>().join(", ");
        let line = match app.store.lang {
            crate::i18n::Lang::Fr => format!("Ce salon a d'anciens réglages ({fr})."),
            crate::i18n::Lang::En => format!("This room has old settings ({en})."),
        };
        let cid = ch.id.clone();
        sec = sec.child(
            div()
                .flex()
                .items_center()
                .justify_between()
                .gap_3()
                .child(div().flex_1().min_w_0().text_xs().text_color(t.c(t.t3)).child(line))
                .child(
                    soft_btn("rs-legacy-reset", t)
                        .on_click(cx.listener(move |this, _, _, cx| this.reset_room_to_normal(&cid, cx)))
                        .child(w.t("Repasser en salon normal", "Back to a normal room")),
                ),
        );
        }
    Some(sec.into_any_element())
}

fn bin(id: &'static str, label: &'static str, t: ThemeTokens) -> gpui::Stateful<gpui::Div> {
    icon_button(id, 30., icon("trash-2", 13., t.c(t.red_hi)), t.ca(t.red, 0x22))
        .role(gpui::Role::Button)
        .aria_label(label)
        .rounded(px(8.))
        .tooltip(crate::ui::tooltip_pill(label, t))
}

pub(super) fn render_delete(app: &RooftopApp, ch: &Channel, t: ThemeTokens, cx: &mut Context<RooftopApp>) -> gpui::AnyElement {
    let w = Words::new(app.store.lang);
    let sure = app.room_cfg_delete_armed;
    let cid = ch.id.clone();
    div()
        .flex_none()
        .flex()
        .child(
            danger_btn("rs-delete", sure, t)
                .on_click(cx.listener(move |this, _, _, cx| this.delete_room_from_settings(&cid, cx)))
                .child(icon("trash-2", 13., if sure { on_fill() } else { t.c(t.red_hi) }))
                .child(if sure { w.t("Sûr ? Supprimer ce salon", "Sure? Delete this room") } else { w.t("Supprimer ce salon", "Delete this room") }),
        )
        .into_any_element()
}
