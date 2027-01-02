//! The step of the card where one's picture and colour are changed, side by side.

use gpui::{Context, Div, SharedString, Stateful, div, img, prelude::*, px, rgb};

use crate::{
    assets::icon,
    i18n::Words,
    profiles::{Profile, preset_avatar_index},
    theme::{BannerAmbiance, ThemeTokens},
    ui::{RooftopApp, pieces::{button::{Kind, on_fill, sign_button, text_button}, settings::{label, step}}},
};

/// The pictures offered at first, spread over the whole set; the others show on demand.
const AVATAR_PREVIEW: [usize; 12] = [0, 3, 6, 8, 11, 14, 17, 19, 22, 25, 28, 30];

/// The ready-made pictures: a few, or all of them.
fn choices(
    app: &RooftopApp,
    editing: &Profile,
    shown_amb: BannerAmbiance,
    t: ThemeTokens,
    cx: &mut Context<RooftopApp>,
) -> Div {
    let preset_total = app.images.preset_count();
    let mut avatars_row = div().flex().flex_wrap().items_center().gap(px(10.));
    let default_slot = crate::assets::avatar_slot_of(&editing.name);
    let edit_preset_idx = preset_avatar_index(editing.avatar.as_deref());
    let active_avatar_idx = (0..preset_total).find(|&i| {
        if let Some(pi) = edit_preset_idx {
            pi == i
        } else if editing.avatar.is_some() {
            false
        } else if app.local_preset_chosen {
            app.store.avatar_preset == i
        } else {
            default_slot == i
        }
    });
    let visible_avatars: Vec<usize> = if app.avatars_expanded || preset_total <= AVATAR_PREVIEW.len() {
        (0..preset_total).collect()
    } else {
        let mut list: Vec<usize> = AVATAR_PREVIEW
            .into_iter()
            .filter(|&i| i < preset_total)
            .collect();
        if let Some(active) = active_avatar_idx {
            if !list.contains(&active) {
                list.pop();
                list.insert(0, active);
            }
        }
        list
    };
    for i in visible_avatars {
        let selected = active_avatar_idx == Some(i);
        let thumb = app.images.preset_avatar(i);
        avatars_row = avatars_row.child(
            div()
                .id(SharedString::from(format!("av-preset-{i}")))
                .role(gpui::Role::Button)
                .aria_label(format!("Avatar {}", i + 1))
                .relative()
                .w(px(46.))
                .h(px(46.))
                .rounded_full()
                .bg(t.c(t.s2))
                .border_2()
                .border_color(if selected { t.c(shown_amb.0) } else { t.c(t.s3) })
                .cursor_pointer()
                .on_click(cx.listener(move |this, _, _, cx| {
                    this.pick_preset_avatar(i, cx);
                }))
                .child(
                    div()
                        .size_full()
                        .rounded_full()
                        .overflow_hidden()
                        .when_some(thumb, |el, im| el.child(img(im).size_full().rounded_full())),
                )
                .when(selected, |el| {
                    el.child(
                        div()
                            .absolute()
                            .right(px(-2.))
                            .bottom(px(-2.))
                            .w(px(18.))
                            .h(px(18.))
                            .rounded_full()
                            .bg(t.c(shown_amb.0))
                            .border_2()
                            .border_color(t.c(t.s1))
                            .flex()
                            .items_center()
                            .justify_center()
                            .child(icon("check", 10., rgb(0xFFFFFF))),
                    )
                }),
        );
    }
    avatars_row
}

/// One of the two halves, under its name; one above the other when the window is narrow.
fn half(name: &'static str, t: ThemeTokens) -> Div {
    div().flex_1().min_w(px(270.)).flex().flex_col().gap_3().child(label(name, t))
}

pub(super) fn photo_and_colour(
    app: &RooftopApp,
    editing: &Profile,
    kept: BannerAmbiance,
    shown_amb: BannerAmbiance,
    w: Words,
    t: ThemeTokens,
    cx: &mut Context<RooftopApp>,
) -> Stateful<Div> {
    let own = editing.avatar.as_deref().is_some_and(|a| !a.is_empty());
    let more = if app.avatars_expanded {
        w.t("Afficher moins", "Show fewer")
    } else {
        w.t("Voir les 32 avatars", "See all 32 avatars")
    };
    let photo = half("Photo", t)
        .child(
            div()
                .flex()
                .flex_wrap()
                .gap_2()
                .child(
                    sign_button("prof-upload-avatar", Kind::Flat, icon("image-plus", 14., on_fill()), w.upload_photo(), t)
                        .gap_2()
                        .on_click(cx.listener(|this, _, _, cx| this.upload_avatar_photo(cx))),
                )
                .when(own, |acts| {
                    acts.child(
                        sign_button("prof-remove-avatar", Kind::Soft, icon("trash-2", 14., t.c(t.t2)), w.t("Retirer", "Remove"), t)
                            .gap_2()
                            .on_click(cx.listener(|this, _, _, cx| this.remove_avatar(cx))),
                    )
                }),
        )
        .child(div().flex().flex_wrap().gap_2()
            .child(sign_button("prof-upload-banner", Kind::Soft, icon("image-plus", 14., t.c(t.t2)), w.t("Bannière du profil", "Profile banner"), t)
                .gap_2()
                .on_click(cx.listener(|this, _, _, _| this.start_image_crop_picker(crate::ui::AvatarCropTarget::ProfileBanner))))
            .when(editing.profile_banner.is_some(), |row| row.child(
                sign_button("prof-remove-banner", Kind::Soft, icon("trash-2", 14., t.c(t.t2)), w.t("Retirer", "Remove"), t)
                    .gap_2().on_click(cx.listener(|this, _, _, cx| {
                        this.save_profile_patch(crate::profiles::DEFAULT_PROFILE_ID, serde_json::json!({ "profileBanner": null }));
                        cx.notify();
                    }))
            )))
        .child(choices(app, editing, shown_amb, t, cx))
        .child(
            div()
                .id("prof-avatars-toggle")
                .role(gpui::Role::Button)
                .aria_label(more)
                .self_start()
                .text_xs()
                .text_color(t.c(t.accent_soft))
                .hover(|s| s.text_color(t.c(t.t1)))
                .cursor_pointer()
                .on_click(cx.listener(|this, _, _, cx| {
                    this.avatars_expanded = !this.avatars_expanded;
                    cx.notify();
                }))
                .child(more),
        );
    let colour = half(w.card_ambiance(), t)
        .child(super::colours::swatches(kept, t, cx))
        .child(super::colours::hue_bar(app, kept, w, cx))
        .child(div().flex_1())
        .child(div().flex().justify_end().child(
            text_button("prof-panel-done", Kind::Soft, w.t("Terminé", "Done"), t).on_click(cx.listener(|this, _, _, cx| {
                this.profile_panel = false;
                cx.notify();
            })),
        ));
    step("prof-panel", t).flex().flex_wrap().gap_5().child(photo).child(colour)
}
