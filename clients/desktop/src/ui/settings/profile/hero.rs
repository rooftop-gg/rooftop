//! The card at the top, as the others see it: what one clicks in it changes there, the photo and its frame, the
//! colour, the name, the status.

use gpui::{Context, Div, Focusable, FontWeight, div, img, prelude::*, px, rgb, rgba};

use crate::{
    assets::{early26_front_image, icon, o4b_badge_front_image, werewolf_badge_front_image},
    i18n::Words,
    profiles::{Profile, adapt_text_color},
    theme::{BannerAmbiance, ThemeTokens},
    ui::{RooftopApp, pieces::settings::hint, styled_text_input, tooltip_pill},
};
use crate::ui::pieces::button::{icon_button, on_fill};

pub(super) fn hero(
    app: &RooftopApp,
    editing: &Profile,
    kept: BannerAmbiance,
    shown_amb: BannerAmbiance,
    w: Words,
    t: ThemeTokens,
    cx: &mut Context<RooftopApp>,
) -> Div {
    let real_handle = app.account_handle();
    let av = app.profile_avatar_state(editing);
    let change = w.t("Changer la photo et la couleur", "Change photo and color");
    let shown = shown_amb.gradient();
    let (b_start, b_end) = (shown.mid, shown.bottom);

    div()
        .w_full()
        .rounded(px(16.))
        .bg(t.c(t.s1))
        .border_1()
        .border_color(t.c(t.border))
        .flex()
        .flex_col()
        .child(
            div()
                .when(editing.profile_banner.is_none(), |el| el.h(px(98.)))
                .when(editing.profile_banner.is_some(), |el| el.aspect_ratio(3.))
                .w_full()
                .rounded_t(px(15.))
                .bg(gpui::linear_gradient(
                    180.,
                    gpui::linear_color_stop(rgb(b_start), 0.0),
                    gpui::linear_color_stop(rgb(b_end), 1.0),
                ))
                .relative()
                .overflow_hidden()
                .when_some(app.profile_banner_image(editing.profile_banner.as_deref()), |el, im| {
                    el.child(gpui::img(im).absolute().inset_0().size_full().object_fit(gpui::ObjectFit::Cover))
                })
                .p_3()
                .flex()
                .justify_end()
                .items_start()
                .child(
                    icon_button("prof-palette", 32., icon("palette", 16., on_fill()), t.c(t.s0))
                        .role(gpui::Role::Button)
                        .aria_label(change)
                        .bg(rgba(0x0A0A0CD6))
                        .rounded_full()
                        .tooltip(tooltip_pill(change, t))
                        .on_click(cx.listener(|this, _, _, cx| toggle_panel(this, cx))),
                ),
        )
        .child(
            div()
                .px_5()
                .pb_3()
                .pt_2()
                .flex()
                .items_end()
                .justify_between()
                .gap_4()
                .child(
                    div()
                        .flex()
                        .items_end()
                        .gap_4()
                        .child(
                            div()
                                .id("prof-avatar")
                                .role(gpui::Role::Button)
                                .aria_label(change)
                                .tooltip(tooltip_pill(change, t))
                                .cursor_pointer()
                                .on_click(cx.listener(|this, _, _, cx| toggle_panel(this, cx)))
                                .relative()
                                .mt(px(-42.))
                                .w(px(80.))
                                .h(px(80.))
                                .child(
                                    crate::ui::chrome::Avatar::user(av, 80.)
                                        .border(4., t.c(t.s1))
                                        .render(t),
                                )
                                .child(
                                    div()
                                        .absolute()
                                        .bottom(px(-2.))
                                        .right(px(-2.))
                                        .size(px(26.))
                                        .rounded_full()
                                        .border_2()
                                        .border_color(t.c(t.s1))
                                        .bg(t.c(t.accent))
                                        .flex()
                                        .items_center()
                                        .justify_center()
                                        .child(icon("image-plus", 13., on_fill())),
                                ),
                        )
                        .child(
                            div()
                                .flex()
                                .flex_col()
                                .gap(px(4.))
                                .pb_1()
                                .child(if app.editing_display_name {
                                    name_box(app, w, t, cx)
                                } else {
                                    name_line(app, editing, w, t, cx)
                                })
                                .child(if app.editing_display_name {
                                    hint(w.t(
                                        "32 caractères au plus. Ton @identifiant ne change pas.",
                                        "32 characters at most. Your @handle does not change.",
                                    ), t)
                                } else {
                                    handle_line(&real_handle, w, t, cx)
                                }),
                        ),
                ),
        )
        .child(if app.profile_crop() {
            crate::ui::modals::avatar_crop::render_profile_crop(app, t, cx)
        } else if app.profile_panel {
            super::avatars::photo_and_colour(app, editing, kept, shown_amb, w, t, cx).into_any_element()
        } else {
            super::presence::presence(app, editing, w, t, cx).into_any_element()
        })
}

/// Opens or closes the photo and the colour; a photo being framed is left there.
fn toggle_panel(this: &mut RooftopApp, cx: &mut Context<RooftopApp>) {
    let open = this.profile_panel || this.profile_crop();
    this.leave_profile_crop();
    this.profile_panel = !open;
    cx.notify();
}

fn handle_line(handle: &str, w: Words, t: ThemeTokens, cx: &mut Context<RooftopApp>) -> Div {
    div()
        .flex()
        .items_center()
        .gap_2()
        .child(hint(format!("@{handle}"), t))
        .child(
            div()
                .id("prof-copy-link")
                .role(gpui::Role::Button)
                .aria_label(w.copy_my_link())
                .px_2()
                .py(px(2.))
                .rounded(px(8.))
                .bg(t.c(t.s2))
                .border_1()
                .border_color(t.c(t.border))
                .hover(|s| s.border_color(t.c(t.s4)))
                .text_size(crate::theme::fsz(11.))
                .text_color(t.c(t.t2))
                .cursor_pointer()
                .on_click(cx.listener(|this, _, _, cx| {
                    this.copy_my_friend_link(cx);
                }))
                .child(w.copy_my_link()),
        )
}

/// The badges worn, as the others see them beside the name.
fn badges(app: &RooftopApp) -> impl Iterator<Item = gpui::Img> {
    app.inventory
        .badges
        .iter()
        .filter(|b| b.equipped)
        .filter_map(|b| match b.id.as_str() {
            "early26" => early26_front_image(),
            "o4b" => o4b_badge_front_image(),
            "werewolf" => werewolf_badge_front_image(),
            _ => None,
        })
        .take(3)
        .map(|im| img(im).size(px(20.)))
}

/// The name, and the two ways to start changing it: the name itself, or the button beside it.
fn name_line(app: &RooftopApp, editing: &Profile, w: Words, t: ThemeTokens, cx: &mut Context<RooftopApp>) -> Div {
    div()
        .flex()
        .items_center()
        .gap_2()
        .child(
            div()
                .id("prof-hero-name-click")
                .text_lg()
                .font_weight(FontWeight::BOLD)
                .text_color(t.c(adapt_text_color(Some(&editing.color), t.is_light, Some(t.s1))))
                .rounded(px(6.))
                .px(px(3.))
                .mx(px(-3.))
                .hover(|s| s.bg(t.c(t.s2)))
                .cursor_pointer()
                .on_click(cx.listener(|this, _, _, cx| rename(this, cx)))
                .child(editing.name.clone()),
        )
        .children(badges(app))
        .child(
            div()
                .id("prof-edit-name-btn")
                .role(gpui::Role::Button)
                .aria_label(w.t("Modifier", "Edit"))
                .px_2()
                .py(px(3.))
                .rounded(px(8.))
                .bg(t.c(t.s2))
                .border_1()
                .border_color(t.c(t.border))
                .hover(|s| s.border_color(t.c(t.s4)).text_color(t.c(t.t1)))
                .flex()
                .items_center()
                .gap_1()
                .text_xs()
                .text_color(t.c(t.t2))
                .cursor_pointer()
                .on_click(cx.listener(|this, _, _, cx| rename(this, cx)))
                .child(icon("pencil", 12., t.c(t.t2)))
                .child(w.t("Modifier", "Edit")),
        )
}

/// Opens the box with the current name in it, selected.
fn rename(this: &mut RooftopApp, cx: &mut Context<RooftopApp>) {
    let name = this.editing_profile().name;
    this.prof_alt_name_input.update(cx, |s, cx| {
        s.emplace(&name, cx);
        s.select_document(cx);
    });
    this.pending_focus = Some(this.prof_alt_name_input.focus_handle(cx));
    this.editing_display_name = true;
    cx.notify();
}

fn name_box(app: &RooftopApp, w: Words, t: ThemeTokens, cx: &mut Context<RooftopApp>) -> Div {
    let edit_input = app.prof_alt_name_input.downgrade();
    let placeholder = w.t("Pseudo affiché", "Display name");
    div()
        .flex()
        .items_center()
        .gap_2()
        .child(
            styled_text_input(
                "prof-edit-name",
                edit_input,
                placeholder,
                t.c(t.input_well),
                t.c(t.accent),
                t.c(t.t1),
                t.c(t.t3),
            )
            .w(px(200.))
            .h(px(30.))
            .px_2()
            .py(px(5.))
            .rounded(px(8.)),
        )
        .child(
            div()
                .id("prof-save-name")
                .role(gpui::Role::Button)
                .aria_label("OK")
                .h(px(30.))
                .px_3()
                .rounded(px(8.))
                .bg(t.c(t.accent))
                .hover(|s| s.bg(t.c(t.main_hover)))
                .flex()
                .items_center()
                .text_xs()
                .font_weight(FontWeight::SEMIBOLD)
                .text_color(on_fill())
                .cursor_pointer()
                .on_click(cx.listener(move |this, _, _, cx| {
                    this.save_editing_profile_name(cx);
                    cx.notify();
                }))
                .child("OK"),
        )
        .child(
            icon_button("prof-cancel-name", 28., icon("x", 13., t.c(t.t3)), t.c(t.s2))
                .role(gpui::Role::Button)
                .aria_label(w.t("Annuler", "Cancel"))
                .tooltip(tooltip_pill(w.t("Annuler", "Cancel").to_string(), t))
                .on_click(cx.listener(|this, _, _, cx| {
                    this.editing_display_name = false;
                    cx.notify();
                })),
        )
}
