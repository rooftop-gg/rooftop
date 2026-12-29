//! The devices one is signed in on.

use gpui::{Context, Div, FontWeight, SharedString, div, prelude::*, px, rgb};

use crate::{
    assets::icon,
    i18n::Words,
    theme::ThemeTokens,
    ui::{RooftopApp, styled_text_input},
};
use crate::ui::pieces::button::icon_button;

/// This computer, and the others one is signed in on.
fn device_rows(app: &RooftopApp, w: Words, t: ThemeTokens, cx: &mut Context<RooftopApp>) -> Div {
    let active_room_name = app.active_voice_channel.as_ref().map(|id| {
        app.voice_channels()
            .iter()
            .find(|c| &c.id == id)
            .map(|c| c.name.clone())
            .unwrap_or_else(|| id.clone())
    });
    let current_device_sub = match active_room_name {
        Some(room) => format!("{} · {room} · v{}", w.t("En vocal", "In voice"), crate::version::app_version()),
        None => format!("{} · v{}", w.connected(), crate::version::app_version()),
    };

    let mut devices_list = div().flex().flex_col().gap_2();
    if app.devices.is_empty() {
        devices_list = devices_list
            .child(
                div()
                    .px_3()
                    .py_2()
                    .rounded(px(9.))
                    .bg(t.c(t.s2))
                    .flex()
                    .items_center()
                    .justify_between()
                    .child(
                        div()
                            .flex()
                            .items_center()
                            .gap_3()
                            .child(
                                div()
                                    .w(px(30.))
                                    .h(px(30.))
                                    .rounded(px(8.))
                                    .bg(t.c(t.s1))
                                    .border_1()
                                    .border_color(t.c(t.border))
                                    .flex()
                                    .items_center()
                                    .justify_center()
                                    .child(icon("monitor", 14., t.c(t.t2))),
                            )
                            .child(
                                div()
                                    .flex()
                                    .flex_col()
                                    .gap(px(2.))
                                    .child(
                                        div()
                                            .flex()
                                            .items_center()
                                            .gap_2()
                                            .child(
                                                div()
                                                    .text_xs()
                                                    .font_weight(FontWeight::SEMIBOLD)
                                                    .text_color(t.c(t.t1))
                                                    .child(format!(
                                                        "Rooftop Desktop · {}",
                                                        if cfg!(target_os = "windows") {
                                                            "Windows"
                                                        } else if cfg!(target_os = "macos") {
                                                            "macOS"
                                                        } else {
                                                            "Linux"
                                                        }
                                                    )),
                                            )
                                            .child(
                                                div()
                                                    .px(px(6.))
                                                    .py(px(1.))
                                                    .rounded(px(5.))
                                                    .bg(t.ca(t.accent, 0x26))
                                                    .text_size(crate::theme::fsz(10.))
                                                    .font_weight(FontWeight::SEMIBOLD)
                                                    .text_color(t.c(t.accent_soft))
                                                    .child(w.t("Cet appareil", "This device")),
                                            ),
                                    )
                                    .child(
                                        div()
                                            .flex()
                                            .items_center()
                                            .gap_1()
                                            .child(div().w(px(6.)).h(px(6.)).rounded_full().bg(t.c(t.green)))
                                            .child(div().text_size(crate::theme::fsz(11.)).text_color(t.c(t.t3)).child(current_device_sub)),
                                    ),
                            ),
                    ),
            )
            .child(
                div()
                    .pt_1()
                    .text_xs()
                    .text_color(t.c(t.t3))
                    .child(w.t("Aucun autre appareil connecté.", "No other device signed in.")),
            );
    } else {
        for dev in app.devices.clone() {
            let did = dev.id.clone();
            let did_ren = dev.id.clone();
            let cur_lbl = if dev.label.is_empty() {
                dev.os.clone()
            } else {
                dev.label.clone()
            };
            let is_editing = app.editing_device_id.as_deref() == Some(dev.id.as_str());
            let dev_ico = match dev.kind.as_str() {
                "ios" | "android" => "smartphone",
                "web" => "globe",
                "agent" => "bot",
                _ => "monitor",
            };
            devices_list = devices_list.child(
                div()
                    .px_3()
                    .py_2()
                    .rounded(px(9.))
                    .bg(t.c(t.s2))
                    .flex()
                    .items_center()
                    .justify_between()
                    .gap_2()
                    .child(
                        div()
                            .flex_1()
                            .min_w_0()
                            .flex()
                            .items_center()
                            .gap_3()
                            .child(icon(dev_ico, 14., t.c(t.t2)))
                            .child(
                                div()
                                    .flex_1()
                                    .min_w_0()
                                    .flex()
                                    .flex_col()
                                    .child(if is_editing {
                                        div()
                                            .flex()
                                            .items_center()
                                            .gap_1()
                                            .child(
                                                styled_text_input(
                                                    "dev-ren-input",
                                                    app.device_rename_input.downgrade(),
                                                    w.t("Nom de l'appareil", "Device name"),
                                                    t.c(t.input_well),
                                                    t.c(t.accent),
                                                    t.c(t.t1),
                                                    t.c(t.t3),
                                                )
                                                .flex_1()
                                                .rounded(px(6.)),
                                            )
                                            .child(
                                                div()
                                                    .id("dev-ren-save")
                                                    .role(gpui::Role::Button)
                                                    .aria_label("OK")
                                                    .h(px(26.))
                                                    .px_2()
                                                    .rounded(px(6.))
                                                    .bg(t.c(t.accent))
                                                    .flex()
                                                    .items_center()
                                                    .text_size(crate::theme::fsz(11.))
                                                    .font_weight(FontWeight::SEMIBOLD)
                                                    .text_color(rgb(0xFFFFFF))
                                                    .cursor_pointer()
                                                    .on_click(cx.listener(|this, _, _, cx| {
                                                        this.submit_rename_device(cx);
                                                    }))
                                                    .child("OK"),
                                            )
                                            .into_any_element()
                                    } else {
                                        div()
                                            .flex()
                                            .items_center()
                                            .gap_2()
                                            .child(
                                                div()
                                                    .text_xs()
                                                    .font_weight(FontWeight::SEMIBOLD)
                                                    .text_color(t.c(t.t1))
                                                    .child(cur_lbl.clone()),
                                            )
                                            .when(dev.current, |row| {
                                                row.child(
                                                    div()
                                                        .px(px(6.))
                                                        .py(px(1.))
                                                        .rounded(px(5.))
                                                        .bg(t.ca(t.accent, 0x26))
                                                        .text_size(crate::theme::fsz(10.))
                                                        .font_weight(FontWeight::SEMIBOLD)
                                                        .text_color(t.c(t.accent_soft))
                                                        .child(w.t("Cet appareil", "This device")),
                                                )
                                            })
                                            .into_any_element()
                                    })
                                    .child(div().text_size(crate::theme::fsz(11.)).text_color(t.c(t.t3)).child(if dev.current {
                                        current_device_sub.clone()
                                    } else {
                                        w.connected().to_string()
                                    })),
                            ),
                    )
                    .child(
                        div()
                            .flex()
                            .items_center()
                            .gap_1()
                            .when(!is_editing, |row| {
                                row.child(
                                    icon_button(SharedString::from(format!("ren-btn-{did_ren}")), 26., icon("pencil", 12., t.c(t.t3)), t.c(t.s3))
                                        .rounded(px(6.))
                                        .on_click(cx.listener(move |this, _, _, cx| {
                                            this.start_rename_device(did_ren.clone(), cur_lbl.clone(), cx);
                                        })),
                                )
                            })
                            .when(!dev.current, |row| {
                                row.child(
                                    div()
                                        .id(SharedString::from(format!("rev-{did}")))
                                        .px_2()
                                        .py_1()
                                        .rounded(px(6.))
                                        .bg(t.ca(t.red, 0x24))
                                        .text_size(crate::theme::fsz(11.))
                                        .text_color(t.c(t.red_hi))
                                        .cursor_pointer()
                                        .on_click(cx.listener(move |this, _, _, cx| {
                                            this.revoke_device(&did, cx);
                                        }))
                                        .child(w.t("Déconnecter", "Sign out")),
                                )
                            }),
                    ),
            );
        }
    }
    devices_list
}

pub(super) fn devices(
    app: &RooftopApp,
    w: Words,
    t: ThemeTokens,
    cx: &mut Context<RooftopApp>,
) -> Div {
    let device_count = app.devices.len().max(1);
    let device_count_label = if device_count == 1 {
        w.t("1 appareil", "1 device").to_string()
    } else {
        format!("{device_count} {}", w.t("appareils", "devices"))
    };
    let devices_list = device_rows(app, w, t, cx);

    div()
        .px_5()
        .py_4()
        .rounded(px(16.))
        .bg(t.shell_header_bg(t.s1))
        .border_1()
        .border_color(t.c(t.border))
        .flex()
        .flex_col()
        .gap_3()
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
                                .child(icon("smartphone", 13.5, t.c(t.t2))),
                        )
                        .child(
                            div()
                                .text_size(crate::theme::fsz(13.5))
                                .font_weight(FontWeight::SEMIBOLD)
                                .text_color(t.c(t.t1))
                                .child(w.t("Appareils", "Devices")),
                        )
                        .child(
                            div()
                                .px(px(8.))
                                .py(px(2.))
                                .rounded_full()
                                .bg(t.c(t.s2))
                                .text_size(crate::theme::fsz(11.))
                                .font_weight(FontWeight::MEDIUM)
                                .text_color(t.c(t.t2))
                                .child(device_count_label),
                        ),
                )
                .child(
                    div()
                        .flex()
                        .items_center()
                        .gap_2()
                        .when(app.devices.len() > 1, |row| {
                            row.child(
                                div()
                                    .id("acc-revoke-others")
                                    .px_2()
                                    .py_1()
                                    .rounded(px(7.))
                                    .bg(t.c(t.s2))
                                    .text_size(crate::theme::fsz(11.))
                                    .text_color(t.c(t.red))
                                    .cursor_pointer()
                                    .on_click(cx.listener(|this, _, _, cx| {
                                        this.revoke_other_devices();
                                        cx.notify();
                                    }))
                                    .child(w.t("Déconnecter les autres", "Sign out others")),
                            )
                        })
                        .child(
                            icon_button("acc-refresh-devs", 26., icon("refresh-cw", 13., t.c(t.t3)), t.c(t.s2))
                                .rounded(px(6.))
                                .on_click(cx.listener(|this, _, _, cx| {
                                    this.fetch_devices_and_updates(cx);
                                })),
                        ),
                ),
        )
        .child(devices_list)
}
