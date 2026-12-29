//! Starting with the computer, closing, hiding in the tray.

use gpui::{Context, Div, div, prelude::*, px};

use crate::{
    assets::icon,
    i18n::Words,
    store::CloseAction,
    theme::ThemeTokens,
    ui::{
        RooftopApp,
        pieces::settings::{card, card_title_icon, hint, label, row, segment, segments, toggle_pill},
    },
};

pub(super) fn startup(
    app: &RooftopApp,
    w: Words,
    t: ThemeTokens,
    cx: &mut Context<RooftopApp>,
) -> Div {
    card(t)
        .child(card_title_icon("rocket", w.group_startup(), t))
        .child(autostart(app, w, t, cx))
        .child(line(t))
        .child(minimized(app, w, t, cx))
        .child(line(t))
        .child(closing(app, w, t, cx))
        .child(line(t))
        .child(tray(app, w, t, cx))
}

/// A thin line between two rows.
fn line(t: ThemeTokens) -> Div {
    div().h(px(1.)).mx_4().bg(t.c(t.border_subtle))
}

/// What a setting is, with its picture, and what it does now.
fn named(picture: &'static str, name: &'static str, about: &'static str, t: ThemeTokens) -> Div {
    div()
        .flex_1()
        .min_w_0()
        .flex()
        .flex_col()
        .gap(px(2.))
        .child(div().flex().items_center().gap_2().child(icon(picture, 14., t.c(t.t2))).child(label(name, t)))
        .child(hint(about, t))
}

fn autostart(app: &RooftopApp, w: Words, t: ThemeTokens, cx: &mut Context<RooftopApp>) -> Div {
    row(8.)
        .gap_3()
        .child(
            named(
                "monitor",
                w.launch_at_startup(),
                if app.store.launch_at_startup { w.launch_at_startup_on() } else { w.launch_at_startup_off() },
                t,
            ),
        )
        .child(
            toggle_pill("set-launch-at-startup", app.store.launch_at_startup, t)
                .on_click(cx.listener(|this, _, _, cx| {
                    this.apply_launch_at_startup(!this.store.launch_at_startup);
                    cx.notify();
                })),
        )
}

fn minimized(app: &RooftopApp, w: Words, t: ThemeTokens, cx: &mut Context<RooftopApp>) -> Div {
    let startup_on = app.store.launch_at_startup;
    let min_on = startup_on && app.store.start_minimized;
    div()
        .pl(px(28.))
        .pr_4()
        .py(px(8.))
        .flex()
        .items_center()
        .justify_between()
        .gap_3()
        .when(!startup_on, |el| el.opacity(0.48))
        .child(
            named(
                "eye-off",
                w.start_minimized(),
                if app.store.start_minimized { w.start_minimized_on() } else { w.start_minimized_off() },
                t,
            ),
        )
        .child(
            toggle_pill("set-start-minimized", min_on, t)
                .when(!startup_on, |el| el.cursor_default())
                .when(startup_on, |el| {
                    el.on_click(cx.listener(|this, _, _, cx| {
                        this.apply_start_minimized(!this.store.start_minimized);
                        cx.notify();
                    }))
                }),
        )
}

fn closing(app: &RooftopApp, w: Words, t: ThemeTokens, cx: &mut Context<RooftopApp>) -> Div {
    row(8.)
        .gap_3()
        .child(
            div()
                .flex_1()
                .min_w_0()
                .flex()
                .items_center()
                .gap_2()
                .child(icon("app-window", 14., t.c(t.t2)))
                .child(label(w.t("Quand je clique sur la croix", "When I click the cross"), t)),
        )
        .child({
            let current = app.store.close_action;
            let mut seg = segments(160., 9., t);
            for (id, action, label) in [
                ("set-close-minimize", CloseAction::Minimize, w.t("Réduire", "Minimize")),
                ("set-close-quit", CloseAction::Quit, w.t("Quitter", "Quit")),
            ] {
                let on = current == action;
                seg = seg.child(
                    segment(id, on, t)
                        .cursor_pointer()
                        .on_click(cx.listener(move |this, _, _, cx| {
                            this.apply_close_action(action);
                            cx.notify();
                        }))
                        .child(label),
                );
            }
            seg
        })
}

fn tray(app: &RooftopApp, w: Words, t: ThemeTokens, cx: &mut Context<RooftopApp>) -> Div {
    row(8.)
        .gap_3()
        .child(
            named(
                "minimize-2",
                w.minimize_to_tray(),
                if app.store.minimize_to_tray { w.minimize_to_tray_on() } else { w.minimize_to_tray_off() },
                t,
            ),
        )
        .child(
            toggle_pill("set-minimize-to-tray", app.store.minimize_to_tray, t)
                .on_click(cx.listener(|this, _, _, cx| {
                    this.apply_minimize_to_tray(!this.store.minimize_to_tray);
                    cx.notify();
                })),
        )
}

