//! Audio and video: the microphone, the keys, what one hears, the picture.

mod hotkeys;
mod microphone;
mod output;
mod video;

use gpui::{AnyElement, Context, Div, SharedString, Stateful, div, prelude::*, px, rgba};

use crate::{
    assets::icon,
    i18n::Words,
    theme::ThemeTokens,
    ui::{
        RooftopApp, pieces::settings::page_header,
        settings::search::{KW_AUD_ADVANCED, KW_AUD_HOTKEYS, KW_AUD_MIC, KW_AUD_OUTPUT, KW_AUD_VIDEO, card_matches},
    },
};

pub(super) fn render_tab_audio(
    app: &mut RooftopApp,
    t: ThemeTokens,
    tokens: &[String],
    cx: &mut Context<RooftopApp>,
) -> Option<(usize, AnyElement)> {
    let show_mic = card_matches(tokens, KW_AUD_MIC);
    let show_hotkeys = card_matches(tokens, KW_AUD_HOTKEYS);
    let show_output = card_matches(tokens, KW_AUD_OUTPUT);
    let show_video = card_matches(tokens, KW_AUD_VIDEO);
    let matched = [show_mic, show_hotkeys, show_output, show_video]
        .into_iter()
        .filter(|&b| b)
        .count();
    if matched == 0 {
        return None;
    }
    let adv_open = app.audio_advanced_open || (!tokens.is_empty() && card_matches(tokens, KW_AUD_ADVANCED));

    let w = Words::new(app.store.lang);

    let mut sec = div()
        .flex()
        .flex_col()
        .gap_5()
        .child(page_header(
            "mic",
            0x16A34A,
            w.sec_audio_video(),
            w.t(
                "Micro, sons, caméra, partage et clips.",
                "Mic, sounds, camera, sharing and clips.",
            ),
            t,
        ));
    if show_mic {
        sec = sec.child(microphone::microphone(app, adv_open, w, t, cx));
    }
    if show_hotkeys {
        sec = sec.child(hotkeys::hotkeys(app, w, t, cx));
    }
    if show_output {
        sec = sec.child(output::output(app, w, t, cx));
    }
    if show_video {
        sec = sec.child(video::video(app, w, t, cx));
    }
    Some((matched, sec.into_any_element()))
}

/// The microphones or the speakers to choose from, the system's own first.
fn device_list(
    prefix: &'static str,
    selected: &str,
    devices: &[String],
    is_in: bool,
    system_default: &'static str,
    t: ThemeTokens,
    cx: &mut Context<RooftopApp>,
) -> Stateful<Div> {
    let mut list = div()
        .id(SharedString::from(format!("{prefix}-list")))
        .mt_1()
        .p_1()
        .max_h(px(240.))
        .overflow_x_hidden()
        .overflow_y_scroll()
        .rounded(px(9.))
        .bg(t.c(t.s0))
        .border_1()
        .border_color(t.c(t.border))
        .flex()
        .flex_col()
        .gap(px(2.));

    let sys_active = selected.is_empty();
    list = list.child(
        div()
            .id(SharedString::from(format!("{prefix}-sys")))
            .px_2()
            .py(px(6.))
            .rounded(px(6.))
            .bg(if sys_active { t.c(t.chosen) } else { rgba(0) })
            .hover(|s| s.bg(t.c(t.s2)))
            .text_xs()
            .text_color(if sys_active { t.c(t.t1) } else { t.c(t.t2) })
            .cursor_pointer()
            .on_click(cx.listener(move |this, _, _, cx| {
                if is_in {
                    this.select_input_device(String::new());
                    this.in_dev_menu_open = false;
                } else {
                    this.select_output_device(String::new());
                    this.out_dev_menu_open = false;
                }
                cx.notify();
            }))
            .child(system_default),
    );

    for (idx, dev) in devices.iter().enumerate() {
        let name = dev.clone();
        let active = selected == dev;
        list = list.child(
            div()
                .id(SharedString::from(format!("{prefix}-{idx}")))
                .px_2()
                .py(px(6.))
                .rounded(px(6.))
                .bg(if active { t.c(t.chosen) } else { rgba(0) })
                .hover(|s| s.bg(t.c(t.s2)))
                .text_xs()
                .text_color(if active { t.c(t.t1) } else { t.c(t.t2) })
                .cursor_pointer()
                .on_click(cx.listener(move |this, _, _, cx| {
                    if is_in {
                        this.select_input_device(name.clone());
                        this.in_dev_menu_open = false;
                    } else {
                        this.select_output_device(name.clone());
                        this.out_dev_menu_open = false;
                    }
                    cx.notify();
                }))
                .child(dev.clone()),
        );
    }
    list
}

/// The device in use. A click opens the list under it.
fn device_picker(id: &'static str, chosen: String, t: ThemeTokens) -> Stateful<Div> {
    div()
        .id(id)
        .flex_shrink_0()
        .w(px(260.))
        .min_h(px(32.))
        .py(px(5.))
        .px_3()
        .rounded(px(8.))
        .bg(t.c(t.s2))
        .border_1()
        .border_color(t.c(t.border))
        .hover(move |s| s.border_color(t.c(t.s4)))
        .flex()
        .items_center()
        .justify_between()
        .gap_2()
        .cursor_pointer()
        .child(div().flex_1().min_w_0().truncate().text_xs().text_color(t.c(t.t1)).child(chosen))
        .child(div().flex_shrink_0().child(icon("chevron-down", 13., t.c(t.t3))))
}
