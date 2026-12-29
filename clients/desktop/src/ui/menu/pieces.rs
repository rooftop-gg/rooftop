//! What every menu is made of: its card, its head, its titles, its rows.

use gpui::{
    AnyElement, Context, Div, FontWeight, RenderImage, SharedString, Stateful, Window, div,
    prelude::*, px, rgb, rgba,
};
use std::sync::Arc;

use crate::{
    assets::icon,
    theme::ThemeTokens,
    ui::{ModalKind, RooftopApp, SettingsTab, motion},
};
use super::{MenuSub, new_anchor_slot, track_anchor_bounds};
use crate::ui::pieces::badge::caps_title;

/// The card of a menu: its rows go in one after the other.
pub(super) type Card = Stateful<Div>;

pub(super) fn menu_surface(t: ThemeTokens) -> Div {
    div()
        .rounded(px(14.))
        .bg(t.c(t.s2))
        .border_1()
        .border_color(t.hairline_strong())
        .shadow(t.floating_shadow())
        .p(px(6.))
        .flex()
        .flex_col()
        .gap(px(2.))
}

pub(super) fn menu_sep(t: ThemeTokens) -> AnyElement {
    div()
        .my(px(4.))
        .mx(px(6.))
        .h(px(1.))
        .bg(t.c(t.border_subtle))
        .into_any_element()
}

pub(super) fn menu_sec(label: &str, t: ThemeTokens) -> AnyElement {
    caps_title(label.to_uppercase(), t)
        .px(px(10.))
        .pt(px(6.))
        .pb(px(3.))
        .into_any_element()
}

/// The top of a menu about someone: their picture, their name, a word below and a badge.
pub(super) fn menu_head(
    avatar: Option<Arc<RenderImage>>,
    fallback_ico: &'static str,
    title: String,
    subtitle: Option<String>,
    badge: Option<(String, u32)>,
    t: ThemeTokens,
) -> AnyElement {
    let face = match avatar {
        Some(im) => crate::ui::chrome::Avatar::from_image(Some(im), 36.)
            .border(1., t.ca(t.t1, 0x1A))
            .render(t),
        None => div()
            .w(px(36.))
            .h(px(36.))
            .rounded_full()
            .bg(t.c(t.s3))
            .border_1()
            .border_color(t.hairline())
            .flex_shrink_0()
            .flex()
            .items_center()
            .justify_center()
            .child(icon(fallback_ico, 17., t.c(t.t2)))
            .into_any_element(),
    };
    head(face, title, subtitle, badge, t)
}

/// The top of a menu about something: an icon, its name, a word below.
pub(super) fn menu_head_icon(
    ico: &'static str,
    title: String,
    subtitle: Option<String>,
    t: ThemeTokens,
) -> AnyElement {
    let face = div()
        .flex_shrink_0()
        .w(px(34.))
        .h(px(34.))
        .rounded(px(9.))
        .bg(t.c(t.s3))
        .border_1()
        .border_color(t.ca(t.t1, 0x16))
        .flex()
        .items_center()
        .justify_center()
        .child(icon(ico, 16., t.c(t.accent_soft)))
        .into_any_element();
    head(face, title, subtitle, None, t)
}

fn head(
    face: AnyElement,
    title: String,
    subtitle: Option<String>,
    badge: Option<(String, u32)>,
    t: ThemeTokens,
) -> AnyElement {
    let line = || div().truncate();
    div()
        .px(px(10.))
        .py(px(8.))
        .mb(px(4.))
        .border_b_1()
        .border_color(t.c(t.border_subtle))
        .flex()
        .items_center()
        .gap(px(10.))
        .child(face)
        .child(
            div()
                .flex_1()
                .min_w_0()
                .flex()
                .flex_col()
                .gap(px(1.))
                .child(
                    div()
                        .flex()
                        .items_center()
                        .gap(px(6.))
                        .child(
                            line()
                                .text_size(crate::theme::fsz(13.))
                                .font_weight(FontWeight::BOLD)
                                .text_color(t.c(t.t1))
                                .child(title),
                        )
                        .when_some(badge, |row, (txt, col)| {
                            row.child(
                                div()
                                    .px(px(6.))
                                    .py(px(1.))
                                    .rounded_full()
                                    .bg(t.ca(col, 0x24))
                                    .border_1()
                                    .border_color(t.ca(col, 0x55))
                                    .text_size(crate::theme::fsz(10.))
                                    .font_weight(FontWeight::SEMIBOLD)
                                    .text_color(t.c(col))
                                    .child(txt),
                            )
                        }),
                )
                .when_some(subtitle.filter(|s| !s.is_empty()), |col, sub| {
                    col.child(line().text_size(crate::theme::fsz(11.5)).text_color(t.c(t.t3)).child(sub))
                }),
        )
        .into_any_element()
}

pub(super) struct RowSpec<'a> {
    id: String,
    label: String,
    ico: Option<&'a str>,
    hint: Option<String>,
    badge: Option<String>,
    shortcut: Option<&'a str>,
    checked: bool,
    chevron: bool,
    danger: bool,
    disabled: bool,
    sure_armed: bool,
}

impl<'a> RowSpec<'a> {
    pub(super) fn new(id: impl Into<String>, label: impl Into<String>) -> Self {
        Self {
            id: id.into(),
            label: label.into(),
            ico: None,
            hint: None,
            badge: None,
            shortcut: None,
            checked: false,
            chevron: false,
            danger: false,
            disabled: false,
            sure_armed: false,
        }
    }
    pub(super) fn ico(mut self, i: &'a str) -> Self {
        self.ico = Some(i);
        self
    }
    pub(super) fn hint(mut self, h: impl Into<String>) -> Self {
        self.hint = Some(h.into());
        self
    }
    pub(super) fn badge(mut self, b: impl Into<String>) -> Self {
        self.badge = Some(b.into());
        self
    }
    pub(super) fn shortcut(mut self, k: &'a str) -> Self {
        self.shortcut = Some(k);
        self
    }
    pub(super) fn checked(mut self, on: bool) -> Self {
        self.checked = on;
        self
    }
    pub(super) fn chevron(mut self) -> Self {
        self.chevron = true;
        self
    }
    pub(super) fn danger(mut self) -> Self {
        self.danger = true;
        self
    }
    pub(super) fn disabled(mut self, d: bool) -> Self {
        self.disabled = d;
        self
    }
    pub(super) fn sure(mut self, armed: bool) -> Self {
        self.sure_armed = armed;
        self
    }
}

pub(super) fn menu_row(
    spec: RowSpec<'_>,
    t: ThemeTokens,
    on_click: impl Fn(&mut RooftopApp, &mut Window, &mut Context<RooftopApp>) + 'static,
    cx: &mut Context<RooftopApp>,
) -> AnyElement {
    let fg = if spec.sure_armed {
        rgb(0xFFFFFF)
    } else if spec.danger {
        t.c(t.red_hi)
    } else if spec.disabled {
        t.c(t.t3)
    } else {
        t.c(t.t1)
    };
    let ico_fg = if spec.sure_armed {
        rgb(0xFFFFFF)
    } else if spec.danger {
        t.c(t.red_hi)
    } else if spec.checked {
        t.c(t.accent_soft)
    } else {
        t.c(t.t2)
    };
    let bg = if spec.sure_armed {
        t.c(t.red)
    } else if spec.checked {
        t.c(t.chosen)
    } else {
        rgba(0)
    };
    let hover_bg = if spec.disabled {
        rgba(0)
    } else if spec.sure_armed {
        t.c(t.red)
    } else if spec.danger {
        t.ca(t.red, 0x26)
    } else {
        t.c(t.s3)
    };

    let disabled = spec.disabled;
    div()
        .id(SharedString::from(spec.id))
        .role(gpui::Role::MenuItem)
        .aria_label(spec.label.clone())
        .w_full()
        .min_h(px(33.))
        .px(px(10.))
        .py(px(6.))
        .rounded(px(9.))
        .bg(bg)
        .opacity(if disabled { 0.48 } else { 1.0 })
        .flex()
        .items_center()
        .justify_between()
        .gap(px(8.))
        .when(!disabled, |el| {
            el.cursor_pointer()
                .hover(move |s| s.bg(hover_bg))
                .transitions(motion::tr_menu_row)
                .on_click(cx.listener(move |this, _, window, cx| {
                    cx.stop_propagation();
                    on_click(this, window, cx);
                    cx.notify();
                }))
        })
        .child(
            div()
                .flex_1()
                .min_w_0()
                .flex()
                .items_center()
                .gap(px(9.))
                .when_some(spec.ico, |row, name| {
                    row.child(
                        div()
                            .w(px(16.))
                            .flex_shrink_0()
                            .flex()
                            .items_center()
                            .justify_center()
                            .child(icon(name, 14., ico_fg)),
                    )
                })
                .child(
                    div()
                        .flex_1()
                        .min_w_0()
                        .flex()
                        .flex_col()
                        .child(
                            div()
                                .truncate()
                                .text_size(crate::theme::fsz(13.))
                                .font_weight(if spec.checked || spec.sure_armed {
                                    FontWeight::SEMIBOLD
                                } else {
                                    FontWeight::MEDIUM
                                })
                                .text_color(fg)
                                .child(spec.label),
                        )
                        .when_some(spec.hint, |col, h| {
                            col.child(
                                div()
                                    .truncate()
                                    .text_size(crate::theme::fsz(10.5))
                                    .text_color(if spec.sure_armed {
                                        rgba(0xFFFFFFCC)
                                    } else {
                                        t.c(t.t3)
                                    })
                                    .child(h),
                            )
                        }),
                ),
        )
        .child(
            div()
                .flex_shrink_0()
                .flex()
                .items_center()
                .gap(px(6.))
                .when_some(spec.badge, |row, b| {
                    row.child(
                        div()
                            .px(px(6.))
                            .py(px(1.))
                            .rounded_full()
                            .bg(t.c(t.s3))
                            .text_size(crate::theme::fsz(10.5))
                            .font_weight(FontWeight::SEMIBOLD)
                            .text_color(t.c(t.t2))
                            .child(b),
                    )
                })
                .when_some(spec.shortcut, |row, k| {
                    row.child(
                        div()
                            .px(px(5.))
                            .py(px(1.))
                            .rounded(px(4.))
                            .bg(t.c(t.s3))
                            .border_1()
                            .border_color(t.c(t.border))
                            .text_size(crate::theme::fsz(10.))
                            .font_weight(FontWeight::SEMIBOLD)
                            .text_color(t.c(t.t3))
                            .child(k.to_string()),
                    )
                })
                .when(spec.checked, |row| {
                    row.child(icon("check", 13., t.c(t.accent_soft)))
                })
                .when(spec.chevron, |row| {
                    row.child(icon("chevron-right", 13., t.c(t.t3)))
                }),
        )
        .into_any_element()
}

/// A menu row that opens a cascading side-flyout submenu on hover (and immediately on click).
/// Tracks its exact window-space bounds so the flyout aligns cleanly beside this row even when scrolled.
pub(super) fn menu_sub_row(
    app: &RooftopApp,
    spec: RowSpec<'_>,
    sub: MenuSub,
    t: ThemeTokens,
    cx: &mut Context<RooftopApp>,
) -> AnyElement {
    let spec = spec.chevron();
    let active = app
        .open_menu
        .as_ref()
        .and_then(|m| m.sub.as_ref())
        == Some(&sub);
    let active_anchor_slot = active
        .then(|| app.open_menu.as_ref().map(|m| m.sub_anchor_bounds.clone()))
        .flatten();
    let row_slot = new_anchor_slot();
    let fg = if spec.danger {
        t.c(t.red_hi)
    } else if spec.disabled {
        t.c(t.t3)
    } else {
        t.c(t.t1)
    };
    let ico_fg = if spec.danger {
        t.c(t.red_hi)
    } else if active {
        t.c(t.t1)
    } else {
        t.c(t.t2)
    };
    let bg = if active {
        if spec.danger {
            t.ca(t.red, 0x22)
        } else {
            t.c(t.s3)
        }
    } else {
        rgba(0)
    };
    let hover_bg = if spec.disabled {
        rgba(0)
    } else if spec.danger {
        t.ca(t.red, 0x26)
    } else {
        t.c(t.s3)
    };
    let disabled = spec.disabled;
    let sub_hover = sub.clone();
    let sub_click = sub;
    let slot_hover = row_slot.clone();
    let slot_click = row_slot.clone();

    div()
        .id(SharedString::from(spec.id))
        .role(gpui::Role::MenuItem)
        .aria_label(spec.label.clone())
        .relative()
        .w_full()
        .min_h(px(33.))
        .px(px(10.))
        .py(px(6.))
        .rounded(px(9.))
        .bg(bg)
        .opacity(if disabled { 0.48 } else { 1.0 })
        .flex()
        .items_center()
        .justify_between()
        .gap(px(8.))
        .when(!disabled, |el| {
            el.cursor_pointer()
                .hover(move |s| s.bg(hover_bg))
                .transitions(motion::tr_menu_row)
                .on_hover(cx.listener(move |this, hovered: &bool, _, cx| {
                    if *hovered {
                        this.open_menu_sub(sub_hover.clone(), slot_hover.get(), false, cx);
                    } else {
                        this.set_menu_sub_trigger_hovered(&sub_hover, false);
                    }
                }))
                .on_click(cx.listener(move |this, _, _, cx| {
                    cx.stop_propagation();
                    this.open_menu_sub(sub_click.clone(), slot_click.get(), true, cx);
                }))
        })
        .child(track_anchor_bounds(row_slot))
        .when_some(active_anchor_slot, |el, live_slot| {
            el.child(track_anchor_bounds(live_slot))
        })
        .child(
            div()
                .flex_1()
                .min_w_0()
                .flex()
                .items_center()
                .gap(px(9.))
                .when_some(spec.ico, |row, name| {
                    row.child(
                        div()
                            .w(px(16.))
                            .flex_shrink_0()
                            .flex()
                            .items_center()
                            .justify_center()
                            .child(icon(name, 14., ico_fg)),
                    )
                })
                .child(
                    div()
                        .flex_1()
                        .min_w_0()
                        .truncate()
                        .text_size(crate::theme::fsz(13.))
                        .font_weight(if active {
                            FontWeight::SEMIBOLD
                        } else {
                            FontWeight::MEDIUM
                        })
                        .text_color(fg)
                        .child(spec.label),
                ),
        )
        .child(
            div()
                .flex_shrink_0()
                .flex()
                .items_center()
                .gap(px(6.))
                .when_some(spec.badge, |row, b| {
                    row.child(
                        div()
                            .px(px(6.))
                            .py(px(1.))
                            .rounded_full()
                            .bg(if active { t.c(t.s4) } else { t.c(t.s3) })
                            .text_size(crate::theme::fsz(10.5))
                            .font_weight(FontWeight::SEMIBOLD)
                            .text_color(if active { t.c(t.t1) } else { t.c(t.t2) })
                            .child(b),
                    )
                })
                .child(icon(
                    "chevron-right",
                    13.,
                    if active { t.c(t.t1) } else { t.c(t.t3) },
                )),
        )
        .into_any_element()
}

/// The way to one section of the settings.
pub(super) fn settings_row(
    id: &str,
    label: &str,
    tab: SettingsTab,
    t: ThemeTokens,
    cx: &mut Context<RooftopApp>,
) -> AnyElement {
    menu_row(
        RowSpec::new(id, label).ico("settings"),
        t,
        move |this, _, _| {
            this.open_settings(tab);
            this.close_menu();
        },
        cx,
    )
}

/// The way to the clips and the recordings kept, and how many clips there are.
pub(super) fn clips_row(
    app: &RooftopApp,
    id: &str,
    label: &str,
    t: ThemeTokens,
    cx: &mut Context<RooftopApp>,
) -> AnyElement {
    menu_row(
        RowSpec::new(id, label).ico("folder-open").badge(app.store.clips.len().to_string()),
        t,
        |this, _, _| {
            this.active_modal = Some(ModalKind::ClipsLibrary);
            this.close_menu();
        },
        cx,
    )
}
