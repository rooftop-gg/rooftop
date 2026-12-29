//! Under the name: the few words others read, one's status, and the bio from before the two became one.

use gpui::{Context, Div, FontWeight, Stateful, div, prelude::*, px, rgba};

use crate::{
    i18n::Words,
    profiles::Profile,
    store::PresenceStatus,
    theme::ThemeTokens,
    ui::{
        RooftopApp,
        pieces::{button::{Kind, text_button}, settings::{segments, status_dot}},
        styled_text_input,
    },
};

pub(super) fn presence(
    app: &RooftopApp,
    editing: &Profile,
    w: Words,
    t: ThemeTokens,
    cx: &mut Context<RooftopApp>,
) -> Div {
    let changed = app.prof_alt_mood_input.read(cx).as_str().trim() != editing.mood.as_deref().unwrap_or_default().trim();
    div()
        .px_5()
        .pb_4()
        .flex()
        .flex_col()
        .gap_3()
        .child(
            div()
                .flex()
                .flex_wrap()
                .items_center()
                .gap_3()
                .child(
                    div()
                        .flex_1()
                        .min_w(px(220.))
                        .flex()
                        .items_center()
                        .gap_2()
                        .child(
                            styled_text_input(
                                "prof-alt-mood",
                                app.prof_alt_mood_input.downgrade(),
                                w.mood_placeholder(),
                                t.c(t.input_well),
                                t.c(t.border),
                                t.c(t.t1),
                                t.c(t.t3),
                            )
                            .flex_1()
                            .h(px(34.))
                            .px_3()
                            .py(px(7.))
                            .rounded(px(8.)),
                        )
                        .when(changed, |line| {
                            line.child(text_button("prof-save-mood", Kind::Flat, "OK", t).on_click(cx.listener(
                                |this, _, _, cx| {
                                    this.save_editing_profile_fields(cx);
                                    cx.notify();
                                },
                            )))
                        }),
                )
                .child(
                    segments(360., 10., t)
                        .id("prof-status")
                        .role(gpui::Role::RadioGroup)
                        .aria_label(w.my_status())
                        .child(status_seg("prof-st-on", PresenceStatus::Online, t.green, w.status_online(), app, t, cx))
                        .child(status_seg("prof-st-aw", PresenceStatus::Away, t.amber, w.status_away(), app, t, cx))
                        .child(status_seg("prof-st-bu", PresenceStatus::Busy, t.red, w.status_busy(), app, t, cx))
                        .child(status_seg("prof-st-inv", PresenceStatus::Invisible, t.t3, w.status_invisible(), app, t, cx)),
                ),
        )
}

fn status_seg(
    id: &'static str,
    st: PresenceStatus,
    dot: u32,
    label: &'static str,
    app: &RooftopApp,
    t: ThemeTokens,
    cx: &mut Context<RooftopApp>,
) -> Stateful<Div> {
    let on = app.store.status == st;
    div()
        .id(id)
        .role(gpui::Role::RadioButton)
        .aria_label(label)
        .flex_1()
        .h(px(28.))
        .rounded(px(8.))
        .bg(if on { t.c(t.chosen) } else { rgba(0) })
        .flex()
        .items_center()
        .justify_center()
        .gap_2()
        .text_xs()
        .font_weight(if on { FontWeight::SEMIBOLD } else { FontWeight::MEDIUM })
        .text_color(if on { t.c(t.t1) } else { t.c(t.t2) })
        .cursor_pointer()
        .on_click(cx.listener(move |this, _, _, cx| {
            this.set_presence_status(st);
            cx.notify();
        }))
        .child(status_dot(st, dot, 9., t))
        .child(label)
}
