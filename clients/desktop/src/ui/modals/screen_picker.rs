//! Sharing a screen, a window or a game: choosing it, its sound and its quality.

use gpui::{
    AnyElement, Context, Div, FontWeight, ObjectFit, SharedString, Stateful, div, img, prelude::*,
    px, rgb,
};

use crate::{
    assets::icon,
    i18n::Words,
    store::ShareSound,
    theme::ThemeTokens,
    ui::{RooftopApp, share_source::{self, PickerTab}, styled_text_input},
    video::CaptureTarget,
};
use crate::ui::pieces::button::icon_button;
use crate::ui::pieces::badge::caps_title;

pub(super) fn render_screen_picker(app: &mut RooftopApp, max_w: f32, vp_h: f32, t: ThemeTokens, cx: &mut Context<RooftopApp>) -> impl IntoElement {
    let w = Words::new(app.store.lang);
    let en = app.store.lang == crate::i18n::Lang::En;
    let tab = app.screen_picker_tab;
    let query = app.screen_picker_search_input.read(cx).as_str().to_string();

    let listed: Vec<crate::video::CaptureTarget> = share_source::tab_targets(&app.capture_targets, tab, &query)
        .into_iter()
        .cloned()
        .collect();
    let selected = app
        .screen_picker_sel
        .and_then(|(id, is_win)| listed.iter().find(|t| t.id == id && t.is_window == is_win))
        .or_else(|| listed.first())
        .cloned();
    let game = share_source::running_game(&app.capture_targets).cloned();
    let reshare = app
        .store
        .last_share
        .as_ref()
        .and_then(|last| share_source::find_last_share(&app.capture_targets, last))
        .cloned();

    let grid = source_grid(app, &listed, tab, selected.as_ref(), w, t, cx);

    let monitor_map_el = monitor_map(app, tab, selected.as_ref(), max_w, w, t, cx);

    let mut tabs = div().flex().items_center().gap_1();
    for &(key, fr, en_label) in &[
        (PickerTab::Games, "Jeux", "Games"),
        (PickerTab::Windows, "Fenêtres", "Windows"),
        (PickerTab::Screens, "Écrans", "Screens"),
    ] {
        let id = match key {
            PickerTab::Games => "pick-tab-games",
            PickerTab::Windows => "pick-tab-windows",
            PickerTab::Screens => "pick-tab-screens",
        };
        tabs = tabs.child(chip(id, tab == key, true, w.t(fr, en_label).to_string(), t).on_click(cx.listener(
            move |this, _, _, cx| {
                this.screen_picker_tab = key;
                this.screen_picker_sel = None;
                cx.notify();
            },
        )));
    }

    // ---- Head: running game and « Repartager » ----
    let mut head = div().flex().flex_col().gap_2().px_4().pt_3();
    if let Some(g) = game.clone() {
        head = head.child(game_card(app, g, w, t, cx));
    }
    if let Some(last) = reshare.clone().filter(|r| game.as_ref().is_none_or(|g| g.id != r.id || g.is_window != r.is_window)) {
        let last_share = last.clone();
        head = head.child(
            chip(
                "pick-reshare",
                false,
                true,
                if en { format!("Reshare: {}", last.name) } else { format!("Repartager : {}", last.name) },
                t,
            )
            .flex()
            .items_center()
            .gap(px(6.))
            .self_start()
            .on_click(cx.listener(move |this, _, _, cx| {
                this.share_capture_target(&last_share);
                this.active_modal = None;
                cx.notify();
            })),
        );
    }
    let settings = sound_and_quality(app, selected.as_ref(), w, t, cx);

    let footer = footer(app, selected.as_ref(), w, t, cx);

    div()
        .w(px(760.0_f32.min(max_w)))
        .max_h(px((vp_h - 40.0).clamp(320.0, 680.0)))
        .rounded(px(16.))
        .bg(t.c(t.s1))
        .border_1()
        .border_color(t.c(t.s4))
        .shadow_lg()
        .flex()
        .flex_col()
        .overflow_hidden()
        .child(
            div()
                .px_4()
                .py_3()
                .border_b_1()
                .border_color(t.c(t.border))
                .flex()
                .items_center()
                .justify_between()
                .child(
                    div()
                        .text_sm()
                        .font_weight(FontWeight::BOLD)
                        .text_color(t.c(t.t1))
                        .child(if app.sharing_screen {
                            w.t("Changer de partage", "Switch screen share")
                        } else {
                            w.t("Partager", "Share")
                        }),
                )
                .child(
                    icon_button("pick-close", 28., icon("x", 14., t.c(t.t3)), t.c(t.s3))
                        .role(gpui::Role::Button)
                        .aria_label(w.t("Fermer", "Close"))
                        .rounded(px(8.))
                        .on_click(cx.listener(|this, _, _, cx| {
                            this.active_modal = None;
                            cx.notify();
                        })),
                ),
        )
        // One body that scrolls between the title and the buttons: on a short window the pictures keep
        // their height instead of being squeezed to a strip.
        .child(
            div()
                .id("pick-body")
                .flex_1()
                .min_h_0()
                .overflow_y_scroll()
                .flex()
                .flex_col()
            .child(head)
            .child(
                div()
                    .px_4()
                    .pt_3()
                    .flex()
                    .items_center()
                    .justify_between()
                    .gap_3()
                    .child(tabs)
                    .child(
                        div()
                            .w(px(220.))
                            .flex()
                            .items_center()
                            .gap_2()
                            .child(icon("search", 14., t.c(t.t3)))
                            .child(
                                styled_text_input(
                                    "pick-search-input",
                                    app.screen_picker_search_input.downgrade(),
                                    w.t("Chercher…", "Search…"),
                                    t.c(t.input_well),
                                    t.c(t.border),
                                    t.c(t.t1),
                                    t.c(t.t3),
                                )
                                .flex_1()
                                .h(px(30.))
                                .py(px(7.))
                                .px_3()
                                .rounded(px(8.)),
                            ),
                    ),
            )
            .when_some(monitor_map_el, |el, map| el.child(map))
            .child(
                div()
                    .id("pick-sources")
                    .role(gpui::Role::Group)
                    .aria_label(w.t("Sources à partager", "Sources to share"))
                    .flex_shrink_0()
                    .min_h(px(220.))
                    .child(grid),
            )
            .child(settings),
        )
        .child(footer)
}

/// A choice among a few: a tab, a sound, a quality.
fn chip(id: &'static str, active: bool, enabled: bool, label: String, t: ThemeTokens) -> Stateful<Div> {
    div()
        .id(id)
        .role(gpui::Role::Button)
        .aria_label(label.clone())
        .px(px(12.))
        .py(px(6.))
        .rounded(px(8.))
        .bg(if active { t.c(t.chosen) } else { t.c(t.s2) })
        .border_1()
        .border_color(if active { t.c(t.accent) } else { t.c(t.border) })
        .text_xs()
        .font_weight(if active { FontWeight::SEMIBOLD } else { FontWeight::MEDIUM })
        .text_color(if !enabled {
            t.c(t.t3)
        } else if active {
            t.c(t.t1)
        } else {
            t.c(t.t2)
        })
        .when(enabled, |el| el.cursor_pointer().hover(|s| s.border_color(t.c(t.accent))))
        .when(!enabled, |el| el.opacity(0.5))
        .child(label)
}

fn section_title(label: &'static str, t: ThemeTokens) -> Div {
    caps_title(label, t)
        .font_weight(FontWeight::BOLD)
}

/// What can be shared under the open tab, with a picture of each.
fn source_grid(
    app: &RooftopApp,
    listed: &[CaptureTarget],
    tab: PickerTab,
    selected: Option<&CaptureTarget>,
    w: Words,
    t: ThemeTokens,
    cx: &mut Context<RooftopApp>,
) -> Div {
    let en = app.store.lang == crate::i18n::Lang::En;
    let query = app.screen_picker_search_input.read(cx).as_str().to_string();
    let current_target = app.share_target_id;
    let mut grid = div().flex().flex_wrap().gap_3().p_4();
    if listed.is_empty() {
        let q = query.trim();
        let empty_line = if !q.is_empty() {
            if en {
                format!("Nothing matches « {q} »")
            } else {
                format!("Rien ne correspond à « {q} »")
            }
        } else {
            match tab {
                PickerTab::Games => w.t("Aucun jeu ouvert pour l'instant.", "No game running right now.").to_string(),
                PickerTab::Windows => w.t("Aucune fenêtre à partager.", "No window to share.").to_string(),
                PickerTab::Screens => String::new(),
            }
        };
        if tab == PickerTab::Screens && q.is_empty() {
            grid = grid.child(
                div()
                    .id("pick-default-screen")
                    .w(px(220.))
                    .p_3()
                    .rounded(px(12.))
                    .bg(t.c(t.s2))
                    .border_1()
                    .border_color(t.c(t.accent))
                    .cursor_pointer()
                    .on_click(cx.listener(|this, _, _, cx| {
                        let label = Words::new(this.store.lang).t("Écran principal", "Primary screen").to_string();
                        this.start_screen_share_target(None, false, label);
                        this.active_modal = None;
                        cx.notify();
                    }))
                    .child(div().text_xs().font_weight(FontWeight::BOLD).text_color(t.c(t.t1)).child(w.t("Écran principal", "Primary screen"))),
            );
        } else {
            grid = grid.child(div().w_full().py_6().flex().justify_center().text_xs().text_color(t.c(t.t3)).child(empty_line));
        }
    }
    for target in listed.iter().cloned() {
        let tid = target.id;
        let is_win = target.is_window;
        let is_sel = selected.as_ref().is_some_and(|s| s.id == tid && s.is_window == is_win);
        let is_live_src = app.sharing_screen && current_target == Some((Some(tid), is_win));
        let share_now = target.clone();
        grid = grid.child(
            div()
                .id(gpui::SharedString::from(format!("pick-{is_win}-{tid}")))
                .role(gpui::Role::Button)
                .aria_label(target.name.clone())
                .relative()
                .w(px(220.))
                .rounded(px(12.))
                .overflow_hidden()
                .bg(t.c(t.s2))
                .border_2()
                .border_color(if is_sel {
                    t.c(t.accent)
                } else if is_live_src {
                    t.c(t.red)
                } else {
                    t.c(t.border)
                })
                .hover(|s| s.border_color(t.c(t.accent)))
                .flex()
                .flex_col()
                .cursor_pointer()
                .on_click(cx.listener(move |this, ev: &gpui::ClickEvent, _, cx| {
                    if ev.click_count() >= 2 {
                        this.share_capture_target(&share_now);
                        this.active_modal = None;
                    } else {
                        this.screen_picker_sel = Some((tid, is_win));
                    }
                    cx.notify();
                }))
                .child(
                    div()
                        .w_full()
                        .h(px(124.))
                        .bg(rgb(0x050507))
                        .overflow_hidden()
                        .relative()
                        .flex()
                        .items_center()
                        .justify_center()
                        .when_some(target.thumbnail.clone(), |el, im| {
                            el.child(img(im).size_full().rounded_t(px(11.)).object_fit(ObjectFit::Contain))
                        })
                        .when(target.thumbnail.is_none() && !target.minimized, |el| el.child(icon("monitor", 26., t.c(t.t3))))
                        .when(target.minimized, |el| {
                            el.child(
                                div()
                                    .w_full()
                                    .px_3()
                                    .pt(px(18.))
                                    .flex()
                                    .flex_col()
                                    .items_center()
                                    .gap(px(6.))
                                    .child(icon("gamepad-2", 26., rgb(0xB9B9C3))) // design-ok: on the picture's black, on every theme
                                    .child(
                                        div()
                                            .id(SharedString::from(format!("pick-down-{tid}")))
                                            .role(gpui::Role::Label)
                                            .aria_label(minimized_game_line(w))
                                            .w_full()
                                            .text_size(crate::theme::fsz(10.5))
                                            .text_center()
                                            .text_color(rgb(0xD6D6DE)) // design-ok: on the picture's black, on every theme
                                            .child(minimized_game_line(w)),
                                    ),
                            )
                        })
                        .when(is_live_src || target.is_game, |el| {
                            el.child(
                                div()
                                    .absolute()
                                    .top_2()
                                    .left_2()
                                    .px(px(6.))
                                    .py(px(1.))
                                    .rounded_full()
                                    .bg(if is_live_src {
                                        t.c(t.red)
                                    } else if target.minimized {
                                        rgb(0xD6D6DE) // design-ok: on the picture's black, on every theme
                                    } else {
                                        t.c(t.green)
                                    })
                                    .text_size(crate::theme::fsz(9.5))
                                    .font_weight(FontWeight::BOLD)
                                    .text_color(if is_live_src { rgb(0xFFFFFF) } else { rgb(0x06140C) })
                                    .child(if is_live_src {
                                        "LIVE"
                                    } else if target.minimized {
                                        w.t("RÉDUIT", "MINIMIZED")
                                    } else {
                                        w.t("EN COURS", "RUNNING")
                                    }),
                            )
                        }),
                )
                .child(
                    div()
                        .p_2()
                        .flex()
                        .flex_col()
                        .child(
                            div()
                                .truncate()
                                .text_xs()
                                .font_weight(FontWeight::SEMIBOLD)
                                .text_color(t.c(t.t1))
                                .child(target.name.clone()),
                        )
                        .child(div().text_size(crate::theme::fsz(10.)).text_color(t.c(t.t3)).child(format!(
                            "{}{} · {}×{}{}",
                            if !is_win {
                                w.t("Écran", "Screen")
                            } else if target.is_game {
                                w.t("Jeu", "Game")
                            } else {
                                w.t("Fenêtre", "Window")
                            },
                            if !is_win && target.is_primary {
                                if en { " (Main)" } else { " (Principal)" }
                            } else {
                                ""
                            },
                            target.width,
                            target.height,
                            target.refresh_hz.map(|hz| format!(" · {hz} Hz")).unwrap_or_default()
                        ))),
                ),
        );
    }
    grid
}

/// The screens as they stand on the desk, when there are several.
fn monitor_map(
    app: &RooftopApp,
    tab: PickerTab,
    selected: Option<&CaptureTarget>,
    max_w: f32,
    w: Words,
    t: ThemeTokens,
    cx: &mut Context<RooftopApp>,
) -> Option<AnyElement> {
    let current_target = app.share_target_id;
    let monitors: Vec<crate::video::CaptureTarget> = app
        .capture_targets
        .iter()
        .filter(|c| !c.is_window)
        .cloned()
        .collect();
    if tab == PickerTab::Screens && monitors.len() > 1 {
        let rects: Vec<(u32, i32, i32, u32, u32)> = monitors
            .iter()
            .map(|m| (m.id, m.x, m.y, m.width.max(1), m.height.max(1)))
            .collect();
        let (aspect, boxes) = crate::ui::stream_view::normalize_monitor_map(&rects);
        let map_h = 98.0_f32;
        let map_w = (map_h * aspect).clamp(220.0, (max_w - 64.0).max(240.0));
        let mut canvas = div()
            .relative()
            .w(px(map_w))
            .h(px(map_h))
            .mx_auto();
        for (midx, mb) in boxes.into_iter().enumerate() {
            let Some(mon) = monitors.iter().find(|m| m.id == mb.id).cloned() else {
                continue;
            };
            let is_sel = selected.as_ref().is_some_and(|s| s.id == mon.id && !s.is_window);
            let is_live = app.sharing_screen && current_target == Some((Some(mon.id), false));
            let mon_click = mon.clone();
            let specs = match mon.refresh_hz {
                Some(hz) => format!("{}×{} · {hz} Hz", mon.width, mon.height),
                None => format!("{}×{}", mon.width, mon.height),
            };
            canvas = canvas.child(
                div()
                    .id(SharedString::from(format!("pick-map-mon-{midx}")))
                    .absolute()
                    .left(px(mb.left * map_w + 2.0))
                    .top(px(mb.top * map_h + 2.0))
                    .w(px((mb.width * map_w - 4.0).max(48.0)))
                    .h(px((mb.height * map_h - 4.0).max(40.0)))
                    .rounded(px(8.))
                    .bg(if is_sel { t.c(t.chosen) } else { t.c(t.s2) })
                    .border_2()
                    .border_color(if is_live {
                        t.c(t.red)
                    } else if is_sel {
                        t.c(t.accent)
                    } else {
                        t.c(t.border)
                    })
                    .hover(|s| s.border_color(t.c(t.accent)).bg(t.c(t.s3)))
                    .cursor_pointer()
                    .flex()
                    .flex_col()
                    .items_center()
                    .justify_center()
                    .gap(px(2.))
                    .px(px(4.))
                    .on_click(cx.listener(move |this, ev: &gpui::ClickEvent, _, cx| {
                        if ev.click_count() >= 2 {
                            this.share_capture_target(&mon_click);
                            this.active_modal = None;
                        } else {
                            this.screen_picker_sel = Some((mon_click.id, false));
                        }
                        cx.notify();
                    }))
                    .child(
                        div()
                            .flex()
                            .items_center()
                            .gap(px(4.))
                            .child(
                                div()
                                    .text_xs()
                                    .font_weight(FontWeight::BOLD)
                                    .text_color(t.c(t.t1))
                                    .child(format!("{}", midx + 1)),
                            )
                            .when(mon.is_primary, |row| {
                                row.child(
                                    div()
                                        .px(px(5.))
                                        .py(px(1.))
                                        .rounded_full()
                                        .bg(t.ca(t.accent, 0x33))
                                        .text_size(crate::theme::fsz(9.))
                                        .font_weight(FontWeight::BOLD)
                                        .text_color(t.c(t.accent_soft))
                                        .child(w.t("Principal", "Main")),
                                )
                            }),
                    )
                    .child(
                        div()
                            .max_w_full()
                            .truncate()
                            .text_size(crate::theme::fsz(9.5))
                            .text_color(t.c(t.t2))
                            .child(specs),
                    ),
            );
        }
        Some(
            div()
                .mx_4()
                .mt_3()
                .p_3()
                .rounded(px(12.))
                .bg(t.c(t.s0))
                .border_1()
                .border_color(t.c(t.border))
                .flex()
                .flex_col()
                .gap_2()
                .child(
                    div()
                        .flex()
                        .items_center()
                        .justify_between()
                        .child(section_title(w.t("DISPOSITION DE TES ÉCRANS", "YOUR SCREENS LAYOUT"), t))
                        .child(
                            div()
                                .text_size(crate::theme::fsz(10.5))
                                .text_color(t.c(t.t3))
                                .child(w.t("Double-clique un écran pour partager.", "Double-click a screen to share.")),
                        ),
                )
                .child(canvas)
                .into_any_element(),
        )
    } else {
        None
    }
}

/// What sharing a game that is down in the taskbar does, said before and after the click.
fn minimized_game_line(w: Words) -> &'static str {
    w.t("L'image démarre quand tu reviens dans le jeu.", "The picture starts when you go back into the game.")
}

/// The game that runs, one click away from being shared.
fn game_card(
    app: &RooftopApp,
    g: CaptureTarget,
    w: Words,
    t: ThemeTokens,
    cx: &mut Context<RooftopApp>,
) -> Div {
    let en = app.store.lang == crate::i18n::Lang::En;
    let g_share = g.clone();
    let g_window_ok = share_source::window_sound_blocker(Some(&g)).is_none();
    let g_sound = share_source::effective_sound(app.store.share_sound, g_window_ok);
    let g_line = match g_sound {
        ShareSound::Window => w.t("Le jeu et son son, rien d'autre.", "The game and its sound, nothing else."),
        ShareSound::System => w.t("Le jeu, avec tout le son de l'ordinateur.", "The game, with the whole computer's sound."),
        ShareSound::Off => w.t("Le jeu, sans le son.", "The game, without sound."),
    };
    div()
        .px(px(14.))
        .py(px(10.))
        .rounded(px(12.))
        .bg(t.ca(t.accent, 0x1A))
        .border_1()
        .border_color(t.ca(t.accent, 0x5A))
        .flex()
        .items_center()
        .justify_between()
        .gap_3()
        .child(
            div()
                .flex_1()
                .min_w_0()
                .flex()
                .items_center()
                .gap_3()
                .child(icon("gamepad-2", 18., t.c(t.accent_soft)))
                .child(
                    div()
                        .flex_1()
                        .min_w_0()
                        .flex()
                        .flex_col()
                        .child(
                            div()
                                .truncate()
                                .text_xs()
                                .font_weight(FontWeight::BOLD)
                                .text_color(t.c(t.t1))
                                .child(if en { format!("{} is open", g.name) } else { format!("{} est ouvert", g.name) }),
                        )
                        .child(div().text_size(crate::theme::fsz(11.)).text_color(t.c(t.t2)).child(g_line))
                        .when(g.minimized, |el| {
                            el.child(div().text_size(crate::theme::fsz(11.)).text_color(t.c(t.t2)).child(minimized_game_line(w)))
                        }),
                ),
        )
        .child(
            div()
                .id("pick-share-game")
                .role(gpui::Role::Button)
                .aria_label(if en { format!("Share {}", g.name) } else { format!("Partager {}", g.name) })
                .flex_shrink_0()
                .max_w(px(240.))
                .px(px(12.))
                .py(px(6.))
                .rounded(px(8.))
                .bg(t.c(t.accent))
                .hover(|s| s.bg(t.c(t.main_hover)))
                .flex()
                .items_center()
                .gap(px(6.))
                .cursor_pointer()
                .on_click(cx.listener(move |this, _, _, cx| {
                    this.share_capture_target(&g_share);
                    this.active_modal = None;
                    cx.notify();
                }))
                .child(icon("screen-share", 14., rgb(0xFFFFFF)))
                .child(
                    div()
                        .truncate()
                        .text_xs()
                        .font_weight(FontWeight::SEMIBOLD)
                        .text_color(rgb(0xFFFFFF))
                        .child(if en { format!("Share {}", g.name) } else { format!("Partager {}", g.name) }),
                ),
        )
}

/// The sound that goes with the picture, then its size and its rate.
fn sound_and_quality(
    app: &RooftopApp,
    selected: Option<&CaptureTarget>,
    w: Words,
    t: ThemeTokens,
    cx: &mut Context<RooftopApp>,
) -> Div {
    let en = app.store.lang == crate::i18n::Lang::En;
    let blocker = share_source::window_sound_blocker(selected);
    let sound = share_source::effective_sound(app.store.share_sound, blocker.is_none());
    let sel_name = selected.as_ref().map(|s| s.name.clone()).unwrap_or_default();
    let sel_is_screen = selected.as_ref().is_some_and(|s| !s.is_window);

    let sound_line = match (sound, blocker) {
            (ShareSound::Window, _) if sel_is_screen => w
                .t(
                    "Tes amis entendent tout ce qui sort de ton ordinateur, sauf les voix de Rooftop.",
                    "Your friends hear everything your computer plays, except Rooftop's voices.",
                )
                .to_string(),
            (ShareSound::Window, _) => {
                if en {
                    format!("Your friends hear {sel_name}, not your notifications or your music.")
                } else {
                    format!("Tes amis entendent {sel_name}, pas tes notifications ni ta musique.")
                }
            }
            (ShareSound::Off, Some((fr, en_b))) if app.store.share_sound == ShareSound::Window => {
                if en {
                    format!("{en_b} Your friends see the picture, without sound.")
                } else {
                    format!("{fr} Tes amis voient l'image, sans le son.")
                }
            }
            (ShareSound::System, _) => w
                .t("Tes amis entendent tout ce qui sort de ton ordinateur.", "Your friends hear everything your computer plays.")
                .to_string(),
            (ShareSound::Off, _) => w.t("Tes amis voient l'image, sans le son.", "Your friends see the picture, without sound.").to_string(),
        };
    let mut sound_row = div().flex().flex_wrap().items_center().gap_1();
    for &(key, id, fr, en_label) in &[
        (ShareSound::Window, "pick-sound-window", "Le son de ce que je montre", "The sound of what I show"),
        (ShareSound::System, "pick-sound-system", "Tout l'ordinateur", "Whole computer"),
        (ShareSound::Off, "pick-sound-off", "Sans son", "No sound"),
    ] {
        let enabled = key != ShareSound::Window || blocker.is_none();
        let mut el = chip(id, sound == key, enabled, w.t(fr, en_label).to_string(), t);
        if enabled {
            el = el.on_click(cx.listener(move |this, _, _, cx| {
                this.store.share_sound = key;
                this.store.save();
                cx.notify();
            }));
        }
        sound_row = sound_row.child(el);
    }
    // ---- Quality ----
    let picker_height = app.picker_screen_source_height(selected);
    let fit = crate::screen_quality::recommend(app.store.last_upload_kbps, app.hw_encoder, picker_height);
    let now = crate::screen_quality::chosen(app.store.screen_size, app.store.screen_fps, picker_height, fit);
    let rec = |label: String, on: bool| if on { format!("{label} · {}", w.t("Recommandé", "Recommended")) } else { label };
    let mut quality_row = div().flex().flex_wrap().items_center().gap_1();
    for size in crate::screen_quality::offered_sizes(picker_height) {
        let id = match size { 480 => "pick-q-480", 720 => "pick-q-720", 1080 => "pick-q-1080", _ => "pick-q-1440" };
        quality_row = quality_row.child(chip(id, now.size == size, true, rec(format!("{size}p"), size == fit.size), t).on_click(cx.listener(move |this, _, _, cx| {
            this.set_publisher_screen_choice(Some(size), None);
            let _ = this.media_cmd_tx.send(crate::livekit_client::MediaCommand::PrepareScreenShare(this.screen_send()));
            cx.notify();
        })));
    }
    quality_row = quality_row.child(div().w(px(8.)));
    for &fps in crate::screen_quality::fps_choices() {
        let id = if fps == 60 { "pick-fps-60" } else { "pick-fps-30" };
        quality_row = quality_row.child(chip(id, now.fps == fps, true, rec({ let (fr, en) = crate::screen_quality::fps_words(fps); w.t(&fr, &en).to_string() }, fps == fit.fps), t).on_click(cx.listener(move |this, _, _, cx| {
            this.set_publisher_screen_choice(None, Some(fps));
            let _ = this.media_cmd_tx.send(crate::livekit_client::MediaCommand::PrepareScreenShare(this.screen_send()));
            cx.notify();
        })));
    }
    let quality_row = quality_row
        .child(
            div()
                .ml_2()
                .text_size(crate::theme::fsz(11.))
                .text_color(t.c(t.t3))
                .child(w.t("Gardée pour la prochaine fois.", "Kept for next time.")),
        );

    div()
        .px_4()
        .py_3()
        .border_t_1()
        .border_color(t.c(t.border))
        .flex()
        .flex_col()
        .gap_2()
        .child(section_title(w.t("SON", "SOUND"), t))
        .child(sound_row)
        .child(div().text_size(crate::theme::fsz(11.)).text_color(t.c(t.t2)).child(sound_line))
        .child(div().h(px(4.)))
        .child(section_title(w.t("QUALITÉ", "QUALITY"), t))
        .child(quality_row)
}

/// What is about to be shared, and the button that does it.
fn footer(
    app: &RooftopApp,
    selected: Option<&CaptureTarget>,
    w: Words,
    t: ThemeTokens,
    cx: &mut Context<RooftopApp>,
) -> Div {
    let en = app.store.lang == crate::i18n::Lang::En;
    let share_sel = selected.cloned();
    div()
        .px_4()
        .py_3()
        .border_t_1()
        .border_color(t.c(t.border))
        .flex()
        .items_center()
        .justify_between()
        .gap_3()
        .child(
            div()
                .flex_1()
                .min_w_0()
                .truncate()
                .text_xs()
                .text_color(t.c(t.t2))
                .when_some(selected, |el, s| {
                    el.child(if en { format!("You will share {}", s.name) } else { format!("Tu vas partager {}", s.name) })
                }),
        )
        .child(
            div()
                .flex()
                .gap_2()
                .child(
                    chip("pick-cancel", false, true, w.t("Annuler", "Cancel").to_string(), t).on_click(cx.listener(|this, _, _, cx| {
                        this.active_modal = None;
                        cx.notify();
                    })),
                )
                .child(
                        div()
                            .id("pick-go")
                            .role(gpui::Role::Button)
                            .aria_label(w.t("Partager", "Share"))
                            .px(px(14.))
                            .py(px(6.))
                            .rounded(px(8.))
                            .bg(t.c(t.accent))
                            .when(share_sel.is_none(), |el| el.opacity(0.5))
                            .when(share_sel.is_some(), |el| el.cursor_pointer().hover(|s| s.bg(t.c(t.main_hover))))
                            .flex()
                            .items_center()
                            .gap(px(6.))
                            .on_click(cx.listener(move |this, _, _, cx| {
                                if let Some(target) = share_sel.as_ref() {
                                    this.share_capture_target(target);
                                    this.active_modal = None;
                                    cx.notify();
                                }
                            }))
                            .child(icon("screen-share", 14., rgb(0xFFFFFF)))
                            .child(
                                div()
                                    .text_xs()
                                    .font_weight(FontWeight::SEMIBOLD)
                                    .text_color(rgb(0xFFFFFF))
                                    .child(w.t("Partager", "Share")),
                            ),
                    ),
        )
}
