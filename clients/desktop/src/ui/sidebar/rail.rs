//! The rail of servers: their faces, their counts, who is live, dragging them in order.
use super::*;
use crate::theme::rail as rail_size;
use crate::store::{
    FolderVoice, SpaceDrop, SpaceRailItem, SpaceRef, SpaceShows, space_drop_at, space_folder_shows, space_rail_slugs,
};

/// 60px far-left vertical server rail (Option A, shown only when the user belongs to 2+ spaces).
/// Two concentric circles so GPUI never bleeds fill color outside a cutout border.
pub(super) fn rail_cutout_dot(fill: gpui::Rgba, cutout: gpui::Rgba, outer: f32, pad: f32) -> gpui::Div {
    div()
        .w(px(outer))
        .h(px(outer))
        .rounded_full()
        .bg(cutout)
        .p(px(pad))
        .flex()
        .items_center()
        .justify_center()
        .child(div().size_full().rounded_full().bg(fill))
}

/// Two concentric pills so GPUI never bleeds red fill outside the dark cutout ring.
pub(super) fn rail_count_badge(count: u32, cutout: gpui::Rgba, t: ThemeTokens) -> gpui::Div {
    div()
        .rounded_full()
        .bg(cutout)
        .p(px(2.))
        .flex()
        .items_center()
        .justify_center()
        .child(
            div()
                .min_w(px(16.))
                .h(px(16.))
                .px(px(4.))
                .rounded_full()
                .bg(t.c(t.red))
                .flex()
                .items_center()
                .justify_center()
                .text_size(crate::theme::fsz(9.5))
                .font_weight(FontWeight::BOLD)
                .text_color(rgb(0xFFFFFF))
                .child(if count > 99 { "99+".to_string() } else { count.to_string() }),
        )
}

/// Top-right server-rail voice badge (two concentric pills to avoid bleed):
/// solid green speaker when you are in voice here; crisp emerald-ringed speaker (+ count if >1) when others are in voice.
pub(super) fn rail_voice_badge(in_voice: bool, live_count: u32, cutout: gpui::Rgba, t: ThemeTokens) -> gpui::Div {
    let show_count = live_count > 1;
    let inner = if in_voice {
        div()
            .min_w(px(16.))
            .h(px(16.))
            .when(show_count, |el| el.px(px(4.)).gap(px(2.)))
            .rounded_full()
            .bg(t.c(t.green))
            .flex()
            .items_center()
            .justify_center()
            .child(icon("volume-2", 9.5, rgb(0x06160C)))
            .when(show_count, |el| {
                el.child(
                    div()
                        .text_size(crate::theme::fsz(9.))
                        .font_weight(FontWeight::BOLD)
                        .text_color(rgb(0x06160C))
                        .child(if live_count > 99 {
                            "99+".to_string()
                        } else {
                            live_count.to_string()
                        }),
                )
            })
    } else {
        div()
            .min_w(px(16.))
            .h(px(16.))
            .when(show_count, |el| el.px(px(4.)).gap(px(2.)))
            .rounded_full()
            .bg(t.c(t.s2))
            .border_1()
            .border_color(t.ca(t.green, 0xCC))
            .flex()
            .items_center()
            .justify_center()
            .child(icon("volume-2", 9.5, t.c(t.green)))
            .when(show_count, |el| {
                el.child(
                    div()
                        .text_size(crate::theme::fsz(9.))
                        .font_weight(FontWeight::BOLD)
                        .text_color(t.c(t.green))
                        .child(if live_count > 99 {
                            "99+".to_string()
                        } else {
                            live_count.to_string()
                        }),
                )
            })
    };
    div()
        .rounded_full()
        .bg(cutout)
        .p(px(2.))
        .flex()
        .items_center()
        .justify_center()
        .child(inner)
}

#[derive(Clone, Debug)]
pub(super) struct SpaceRailDrag {
    pub(super) what: SpaceRef,
    pub(super) label: String,
}

pub(super) struct SpaceRailDragPreview {
    pub(super) label: String,
    pub(super) t: ThemeTokens,
}

impl Render for SpaceRailDragPreview {
    fn render(&mut self, _window: &mut Window, _cx: &mut Context<Self>) -> impl IntoElement {
        div()
            .px(px(10.))
            .h(px(30.))
            .rounded(px(8.))
            .bg(self.t.c(self.t.s2))
            .border_1()
            .border_color(self.t.c(self.t.accent))
            .shadow_md()
            .opacity(0.92)
            .flex()
            .items_center()
            .gap(px(6.))
            .text_size(crate::theme::fsz(13.))
            .font_weight(FontWeight::SEMIBOLD)
            .text_color(self.t.c(self.t.t1))
            .child(self.label.clone())
    }
}

/// What is above a tile and belongs to it when something is dropped: the gap to the one before.
const RAIL_GAP: f32 = rail_size::GAP;

/// A place of the rail where servers and folders are dropped, its tile and the gap above it. `target` `None`: the end.
fn rail_drop_zone(row: gpui::Div, target: Option<SpaceRef>, items: std::rc::Rc<Vec<SpaceRailItem>>, cx: &mut Context<RooftopApp>) -> gpui::Div {
    let dropped = target.clone();
    div()
        .w_full()
        .pt(px(RAIL_GAP))
        .mt(px(-RAIL_GAP))
        .on_drag_move::<SpaceRailDrag>(cx.listener(move |this, ev: &gpui::DragMoveEvent<SpaceRailDrag>, _, cx| {
            if !ev.bounds.contains(&ev.event.position) {
                return;
            }
            let height = f32::from(ev.bounds.size.height) - RAIL_GAP;
            let down = (f32::from(ev.event.position.y - ev.bounds.origin.y) - RAIL_GAP) / height;
            let place = match &target {
                None => Some(SpaceDrop::Before),
                Some(on) => {
                    let open = matches!(on, SpaceRef::Folder(id) if this.is_space_folder_open(id));
                    space_drop_at(&items, &ev.drag(cx).what, on, down, open)
                }
            };
            let next = place.map(|place| (target.clone(), place));
            if this.space_rail_drag_target != next {
                this.space_rail_drag_target = next;
                cx.notify();
            }
        }))
        .on_drop::<SpaceRailDrag>(cx.listener(move |this, drag: &SpaceRailDrag, _, cx| {
            if let Some((target, place)) = this.space_rail_drag_target.take()
                && target == dropped
            {
                this.move_in_rail(&drag.what, target.as_ref(), place, cx);
            }
            cx.notify();
        }))
        .child(row)
}

fn rail_drop_line(t: ThemeTokens) -> gpui::Div {
    div().absolute().left(px(10.)).right(px(10.)).h(px(2.)).rounded_full().bg(t.c(t.accent))
}

/// The tile a drop goes with: a ring, and what it is called beside the rail.
fn rail_drop_with(name: String, t: ThemeTokens) -> gpui::Div {
    div()
        .absolute()
        .left(px(8.))
        .top(px(-2.))
        .w(px(44.))
        .h(px(44.))
        .rounded(px(16.))
        .border_2()
        .border_color(t.c(t.accent))
        .child(crate::ui::overlay_layer::defer(
            div()
                .absolute()
                .left(px(50.))
                .top(px(7.))
                .max_w(px(220.))
                .px(px(9.))
                .py(px(4.))
                .rounded(px(8.))
                .bg(t.c(t.s2))
                .border_1()
                .border_color(t.hairline_strong())
                .truncate()
                .text_size(crate::theme::fsz(12.))
                .text_color(t.c(t.t1))
                .child(name),
            crate::ui::overlay_layer::z::INLINE_HOVER,
        ))
}

pub(crate) fn space_tint_of(name: &str) -> (u32, u32) {
    const TINTS: [(u32, u32); 8] = [
        (0x6554FA, 0x3E2EB8),
        (0xFF9A3D, 0xE8601C),
        (0x4AA3FF, 0x2A6FE0),
        (0xFF5D6C, 0xCF2F45),
        (0x3EE08F, 0x1FA865),
        (0x58607A, 0x393F54),
        (0xC9A24A, 0x9A7428),
        (0x36C5D6, 0x1B8FA0),
    ];
    TINTS[crate::assets::tint_of(name)]
}

/// Behind Rooftop's mark, for its own server.
pub(crate) fn hub_gradient() -> gpui::Background {
    gpui::linear_gradient(
            135.,
            gpui::linear_color_stop(rgb(0x7665FF), 0.0),
            gpui::linear_color_stop(rgb(0x4435CC), 1.0),
        )
}

pub(crate) fn space_initial_of(name: &str) -> String {
    name.trim()
        .chars()
        .find(|c| c.is_alphanumeric())
        .map(|c| c.to_uppercase().to_string())
        .unwrap_or_else(|| "?".into())
}

/// The mark on the outer edge of a tile: tall for where one is, short for what is unread.
fn rail_mark(height: f32, color: gpui::Rgba) -> gpui::Div {
    let rtl = crate::i18n::is_rtl_code(crate::i18n::extra().unwrap_or("en"));
    div()
        .absolute()
        .when(!rtl, |el| el.left_0().rounded_r(px(rail_size::MARK_WIDTH)))
        .when(rtl, |el| {
            el.right_0()
                .rounded_tl(px(rail_size::MARK_WIDTH))
                .rounded_bl(px(rail_size::MARK_WIDTH))
        })
        .w(px(rail_size::MARK_WIDTH))
        .h(px(height))
        .bg(color)
}

pub fn render_space_rail(
    app: &mut RooftopApp,
    t: ThemeTokens,
    cx: &mut Context<RooftopApp>,
) -> impl IntoElement {
    let w = Words::new(app.store.lang);
    let in_home = matches!(app.active_view, ActiveView::Home);
    let in_discover = matches!(app.active_view, ActiveView::Discover);
    let in_loot = matches!(app.active_view, ActiveView::Loot);
    let show_discover_icon = !app.http.front_url.trim().is_empty();
    let unopened_loot = app.inventory.unopened_count().min(u32::MAX as usize) as u32;
    let now_ms = chrono::Utc::now().timestamp_millis().max(0) as u64;
    let owned_badges = app.inventory.badges.len();
    let show_loot_icon =
        crate::ui::loot::should_show_loot_rail_icon(unopened_loot, owned_badges, in_loot, now_ms);
    let home_mentions = app.room_mentions_total();
    let in_dm = matches!(app.active_view, ActiveView::Dm { .. })
        || (matches!(app.active_view, ActiveView::Place) && app.left_tab == LeftTab::Friends);
    let dm_unread = app.messages_unread_count();
    let in_space = matches!(app.active_view, ActiveView::Room { .. })
        || (matches!(app.active_view, ActiveView::Place) && app.left_tab == LeftTab::Rooms);
    let current = if in_space { app.current_space_slug() } else { None };
    let voice_slug = if app.active_voice_channel.is_some() && !app.active_voice_is_home {
        app.voice_space_slug().or_else(|| app.current_space_slug())
    } else {
        None
    };
    let cloud_signed_in = app.has_rooftop_account();
    let mut rail = div()
        .id("space-rail")
        .w(px(rail_size::WIDTH))
        .h_full()
        .flex_shrink_0()
        .bg(t.shell_rail_bg())
        .py(px(rail_size::PAD_Y))
        .flex()
        .flex_col()
        .items_center()
        .gap(px(rail_size::GAP))
        .when(cloud_signed_in, |rail| {
            rail.child(
                div()
                    .relative()
                    .w_full()
                    .flex()
                    .items_center()
                    .justify_center()
                    .when(in_home, |el| {
                        el.child(rail_mark(rail_size::MARK_ON, rgb(0xFFFFFF)))
                    })
                    .when(!in_home && home_mentions > 0, |el| {
                        el.child(rail_mark(rail_size::MARK_UNREAD, rgb(0xFFFFFF)))
                    })
                    .child(
                        div()
                            .relative()
                            .w(px(rail_size::TILE))
                            .h(px(rail_size::TILE))
                            .child(
                                div()
                                    .id("rail-home")
                                    .role(gpui::Role::Button)
                                    .aria_label(w.t("Accueil", "Home"))
                                    .size_full()
                                    .rounded(if in_home { px(rail_size::RADIUS_ON) } else { px(rail_size::RADIUS) })
                                    .bg(if in_home { t.c(t.accent) } else { t.c(t.s2) })
                                    .when(!in_home, |el| el.border_1().border_color(t.hairline()))
                                    .hover(|s| s.rounded(px(rail_size::RADIUS_ON)).bg(if in_home { t.c(t.accent) } else { t.c(t.s3) }))
                                    .flex()
                                    .items_center()
                                    .justify_center()
                                    .cursor_pointer()
                                    .tooltip(tooltip_pill(w.t("Accueil", "Home").to_string(), t))
                                    .on_click(cx.listener(|this, _, _, cx| {
                                        this.go_home();
                                        cx.notify();
                                    }))
                                    .child(icon("house", rail_size::ICON, if in_home { rgb(0xFFFFFF) } else { t.c(t.t2) })),
                            )
                            .when(home_mentions > 0, |el| {
                                el.child(rail_count_badge(home_mentions, t.c(t.s0), t).absolute().right(px(-4.)).bottom(px(-4.)))
                            }),
                    ),
            )
            .child(
                div()
                    .relative()
                    .w_full()
                    .flex()
                    .items_center()
                    .justify_center()
                    .when(in_dm, |el| {
                        el.child(rail_mark(rail_size::MARK_ON, rgb(0xFFFFFF)))
                    })
                    .when(!in_dm && dm_unread > 0, |el| {
                        el.child(rail_mark(rail_size::MARK_UNREAD, rgb(0xFFFFFF)))
                    })
                    .child(
                        div()
                            .relative()
                            .w(px(rail_size::TILE))
                            .h(px(rail_size::TILE))
                            .child(
                                div()
                                    .id("rail-dm")
                                    .role(gpui::Role::Button)
                                    .aria_label(w.t("Messages", "Messages"))
                                    .size_full()
                                    .rounded(if in_dm { px(rail_size::RADIUS_ON) } else { px(rail_size::RADIUS) })
                                    .bg(if in_dm { t.c(t.accent) } else { t.c(t.s2) })
                                    .when(!in_dm, |el| el.border_1().border_color(t.hairline()))
                                    .hover(|s| s.rounded(px(rail_size::RADIUS_ON)).bg(if in_dm { t.c(t.accent) } else { t.c(t.s3) }))
                                    .flex()
                                    .items_center()
                                    .justify_center()
                                    .cursor_pointer()
                                    .tooltip(tooltip_pill(w.t("Messages", "Messages").to_string(), t))
                                    .on_click(cx.listener(|this, _, _, cx| {
                                        this.open_messages();
                                        cx.notify();
                                    }))
                                    .child(icon("message-square", rail_size::ICON, if in_dm { rgb(0xFFFFFF) } else { t.c(t.t2) })),
                            )
                            .when(dm_unread > 0, |el| {
                                el.child(rail_count_badge(dm_unread, t.c(t.s0), t).absolute().right(px(-4.)).bottom(px(-4.)))
                            }),
                    ),
            )
            .when(show_discover_icon, |rail| {
                rail.child(
                    div()
                        .relative()
                        .w_full()
                        .flex()
                        .items_center()
                        .justify_center()
                        .when(in_discover, |el| {
                            el.child(rail_mark(rail_size::MARK_ON, rgb(0xFFFFFF)))
                        })
                        .child(
                            div()
                                .relative()
                                .w(px(rail_size::TILE))
                                .h(px(rail_size::TILE))
                                .child(
                                    div()
                                        .id("rail-discover")
                                        .role(gpui::Role::Button)
                                        .aria_label(w.t("Découvrir les serveurs", "Discover servers"))
                                        .size_full()
                                        .rounded(if in_discover { px(rail_size::RADIUS_ON) } else { px(rail_size::RADIUS) })
                                        .bg(if in_discover { t.c(t.accent) } else { t.c(t.s2) })
                                        .when(!in_discover, |el| el.border_1().border_color(t.hairline()))
                                        .hover(|s| s.rounded(px(rail_size::RADIUS_ON)).bg(if in_discover { t.c(t.accent) } else { t.c(t.s3) }))
                                        .flex()
                                        .items_center()
                                        .justify_center()
                                        .cursor_pointer()
                                        .tooltip(tooltip_pill(
                                            format!("{} (/list)", w.t("Découvrir les serveurs", "Discover servers")),
                                            t,
                                        ))
                                        .on_click(cx.listener(|this, _, _, cx| {
                                            this.open_discover(cx);
                                            cx.notify();
                                        }))
                                        .child(icon(
                                            "globe",
                                            rail_size::ICON,
                                            if in_discover { rgb(0xFFFFFF) } else { t.c(t.t2) },
                                        )),
                                ),
                        ),
                )
            })
            .when(show_loot_icon, |rail| {
                rail.child(
                    div()
                        .relative()
                        .w_full()
                        .flex()
                        .items_center()
                        .justify_center()
                        .when(in_loot, |el| {
                            el.child(rail_mark(rail_size::MARK_ON, rgb(0xFFFFFF)))
                        })
                        .when(!in_loot && unopened_loot > 0, |el| {
                            el.child(rail_mark(rail_size::MARK_UNREAD, rgb(0xF5C451)))
                        })
                        .child(
                            div()
                                .relative()
                                .w(px(rail_size::TILE))
                                .h(px(rail_size::TILE))
                                .child(
                                    div()
                                        .id("rail-loot")
                                        .role(gpui::Role::Button)
                                        .aria_label(w.t("Inventaire & Loots", "Loot & Inventory"))
                                        .size_full()
                                        .rounded(if in_loot { px(rail_size::RADIUS_ON) } else { px(rail_size::RADIUS) })
                                        .bg(if in_loot { t.c(t.accent) } else { t.c(t.s2) })
                                        .when(!in_loot, |el| {
                                            el.border_1().border_color(if unopened_loot > 0 {
                                                gpui::rgba(0xF5C45177)
                                            } else {
                                                t.hairline()
                                            })
                                        })
                                        .hover(|s| s.rounded(px(rail_size::RADIUS_ON)).bg(if in_loot { t.c(t.accent) } else { t.c(t.s3) }))
                                        .flex()
                                        .items_center()
                                        .justify_center()
                                        .cursor_pointer()
                                        .tooltip(tooltip_pill(
                                            if unopened_loot > 0 {
                                                if app.store.lang == crate::i18n::Lang::Fr {
                                                    if unopened_loot == 1 {
                                                        "Inventaire & Loots (1 coffre)".to_string()
                                                    } else {
                                                        format!("Inventaire & Loots ({unopened_loot} coffres)")
                                                    }
                                                } else if unopened_loot == 1 {
                                                    "Loot & Inventory (1 crate)".to_string()
                                                } else {
                                                    format!("Loot & Inventory ({unopened_loot} crates)")
                                                }
                                            } else {
                                                w.t("Inventaire & Loots", "Loot & Inventory").to_string()
                                            },
                                            t,
                                        ))
                                        .on_click(cx.listener(|this, _, _, cx| {
                                            this.open_loot();
                                            cx.notify();
                                        }))
                                        .child(icon(
                                            "chest",
                                            rail_size::ICON,
                                            if in_loot {
                                                rgb(0xFFFFFF)
                                            } else if unopened_loot > 0 {
                                                rgb(0xF5C451)
                                            } else {
                                                t.c(t.t2)
                                            },
                                        )),
                                )
                                .when(unopened_loot > 0, |el| {
                                    el.child(
                                        div()
                                            .absolute()
                                            .right(px(-4.))
                                            .bottom(px(-4.))
                                            .rounded_full()
                                            .bg(t.c(t.s0))
                                            .p(px(2.))
                                            .flex()
                                            .items_center()
                                            .justify_center()
                                            .child(
                                                div()
                                                    .min_w(px(16.))
                                                    .h(px(16.))
                                                    .px(px(4.))
                                                    .rounded_full()
                                                    .bg(rgb(0xF5C451))
                                                    .flex()
                                                    .items_center()
                                                    .justify_center()
                                                    .text_size(crate::theme::fsz(9.5))
                                                    .font_weight(FontWeight::BOLD)
                                                    .text_color(rgb(0x16120A))
                                                    .child(if unopened_loot > 99 {
                                                        "99+".to_string()
                                                    } else {
                                                        unopened_loot.to_string()
                                                    }),
                                            ),
                                    )
                                }),
                        ),
                )
            })
            .child(div().w(px(26.)).h(px(1.)).my(px(2.)).bg(t.hairline()))
        });

    let dragged = cx
        .active_drag()
        .and_then(|d| d.value.downcast_ref::<SpaceRailDrag>())
        .map(|d| d.what.clone());
    if dragged.is_none() && app.space_rail_drag_target.is_some() {
        app.space_rail_drag_target = None;
    }
    let drop_target = app.space_rail_drag_target.clone();
    // Whether a drop goes above, under or with this place.
    let drop_on = |what: Option<&SpaceRef>, place: SpaceDrop| {
        drop_target.as_ref().is_some_and(|(on, at)| on.as_ref() == what && *at == place)
    };

    let by_slug: std::collections::HashMap<String, crate::home::SpaceEntry> =
        app.rail_spaces().into_iter().map(|sp| (sp.slug.clone(), sp)).collect();
    let items = std::rc::Rc::new(app.rail_items());
    // Each server's tile, and what it shows, for the folder it may be in.
    let mut tiles = std::collections::HashMap::new();
    for slug in &space_rail_slugs(&items) {
        let Some(sp) = by_slug.get(slug) else {
            continue;
        };
        let Some(url) = app.space_url(&sp.slug) else {
            continue;
        };
        let active = current.as_deref() == Some(sp.slug.as_str());
        let in_voice = voice_slug.as_deref() == Some(sp.slug.as_str());
        let (live_voice_count, live_voice_names) = app.space_live_voice_info(&sp.slug);
        let effective_voice_count = if in_voice {
            live_voice_count.max(1)
        } else {
            live_voice_count
        };
        let space_muted = app.is_space_muted(&sp.slug);
        let (unread, mentions) = if active || space_muted || !app.store.notify_badges {
            (0, 0)
        } else {
            app.live_space_unread(&sp.slug).unwrap_or((sp.unread, sp.mentions))
        };
        let (from, to) = space_tint_of(&sp.name);
        let letter = space_initial_of(&sp.name);
        let base_tip = if let Some(cs) = app.custom_server_by_slug(&sp.slug) {
            format!("{} · {}", sp.name, cs.host())
        } else if !sp.is_public() {
            format!("{} ({})", sp.name, w.t("privé", "private"))
        } else {
            sp.name.clone()
        };
        let muted_suffix = if space_muted {
            format!(" · {}", w.t("muet", "muted"))
        } else {
            String::new()
        };
        let tip = if effective_voice_count > 0 {
            if !live_voice_names.is_empty()
                && live_voice_names.len() <= 2
                && effective_voice_count as usize <= live_voice_names.len()
            {
                format!(
                    "{base_tip} · {} {}{muted_suffix}",
                    live_voice_names.join(", "),
                    w.t("en vocal", "in voice")
                )
            } else {
                format!(
                    "{base_tip} · {effective_voice_count} {}{muted_suffix}",
                    w.t("en vocal", "in voice")
                )
            }
        } else {
            format!("{base_tip}{muted_suffix}")
        };
        let has_icon_id = app.space_icon_id(&sp.slug, sp.icon.as_deref()).is_some();
        let space_img = app.resolve_space_icon(&sp.slug, sp.icon.as_deref());
        let has_img = space_img.is_some();
        let is_hub_brand = !has_img && sp.slug == "hub";
        let rad = if active { px(rail_size::RADIUS_ON) } else { px(rail_size::RADIUS) };
        let slug_rc = sp.slug.clone();
        let tile_group = SharedString::from(format!("rail-tile-{}", sp.slug));
        let what = SpaceRef::Server(sp.slug.clone());
        let is_being_dragged = dragged.as_ref() == Some(&what);
        let drop_before = drop_on(Some(&what), SpaceDrop::Before);
        let drop_after = drop_on(Some(&what), SpaceDrop::After);
        let drop_with = drop_on(Some(&what), SpaceDrop::Into);
        let sp_name = sp.name.clone();
        let url_hover = url.clone();
        let mini_img = space_img.clone();
        let drag_payload = SpaceRailDrag { what: what.clone(), label: sp.name.clone() };
        let hub_grad = hub_gradient();
        let grad = gpui::linear_gradient(
            145.,
            gpui::linear_color_stop(rgb(from), 0.0),
            gpui::linear_color_stop(rgb(to), 1.0),
        );
        let row = div()
                .relative()
                .w_full()
                .flex()
                .items_center()
                .justify_center()
                .when(active, |el| {
                    el.child(rail_mark(rail_size::MARK_ON, rgb(0xFFFFFF)))
                })
                .when(!active && (unread > 0 || mentions > 0), |el| {
                    el.child(rail_mark(rail_size::MARK_UNREAD, rgb(0xFFFFFF)))
                })
                .when(drop_before, |el| el.child(rail_drop_line(t).top(px(-5.))))
                .when(drop_after, |el| el.child(rail_drop_line(t).bottom(px(-5.))))
                .when(drop_with, |el| el.child(rail_drop_with(sp_name.clone(), t)))
                .child(
                    div()
                        .relative()
                        .w(px(rail_size::TILE))
                        .h(px(rail_size::TILE))
                        .when(is_being_dragged, |el| el.opacity(0.42))
                        .when(!is_being_dragged && space_muted && !active, |el| el.opacity(0.62))
                        .child(
                            div()
                                .id(SharedString::from(format!("rail-space-{}", sp.slug)))
                                .role(gpui::Role::Button)
                                .aria_label(tip.clone())
                                .group(tile_group.clone())
                                .size_full()
                                .rounded(rad)
                                .overflow_hidden()
                                .bg(if has_img {
                                    gpui::Background::from(t.c(t.s0))
                                } else if is_hub_brand {
                                    gpui::Background::from(hub_grad)
                                } else if active && !has_icon_id {
                                    gpui::Background::from(grad)
                                } else {
                                    gpui::Background::from(t.c(t.s2))
                                })
                                .when(!active && !has_img && !is_hub_brand, |el| {
                                    el.border_1().border_color(t.hairline())
                                })
                                .hover(move |s| {
                                    s.rounded(px(rail_size::RADIUS_ON)).bg(if has_img {
                                        gpui::Background::from(t.c(t.s0))
                                    } else if is_hub_brand {
                                        gpui::Background::from(hub_grad)
                                    } else if active && !has_icon_id {
                                        gpui::Background::from(grad)
                                    } else {
                                        gpui::Background::from(t.c(t.s3))
                                    })
                                })
                                .flex()
                                .items_center()
                                .justify_center()
                                .cursor_pointer()
                                .text_size(crate::theme::fsz(15.))
                                .font_weight(FontWeight::BOLD)
                                .text_color(if active && !has_icon_id { rgb(0xFFFFFF) } else { t.c(t.t1) })
                                .tooltip(tooltip_pill(tip, t))
                                .on_drag(drag_payload, move |drag, _offset, _window, cx| {
                                    cx.new(|_| SpaceRailDragPreview {
                                        label: drag.label.clone(),
                                        t,
                                    })
                                })
                                .on_hover(cx.listener(move |this, hovered: &bool, _, _| {
                                    if *hovered {
                                        this.prewarm_space(url_hover.clone(), true);
                                    }
                                }))
                                .on_click(cx.listener(move |this, _, _, cx| {
                                    this.open_space(url.clone());
                                    cx.notify();
                                }))
                                .on_mouse_down(
                                    MouseButton::Right,
                                    cx.listener(move |this, ev: &gpui::MouseDownEvent, _, cx| {
                                        cx.stop_propagation();
                                        this.open_menu_at(
                                            format!("rail-space-menu-{slug_rc}"),
                                            MenuKind::SpaceMenu(slug_rc.clone()),
                                            ev.position,
                                            false,
                                        );
                                        cx.notify();
                                    }),
                                )
                                .when_some(space_img, |el, im| {
                                    el.child(
                                        img(im)
                                            .size_full()
                                            .rounded(rad)
                                            .group_hover(tile_group.clone(), |s| s.rounded(px(rail_size::RADIUS_ON)))
                                            .object_fit(gpui::ObjectFit::Cover),
                                    )
                                })
                                .when(is_hub_brand, |el| {
                                    el.child(brand_svg("rooftop-r-glyph", 34., 34.))
                                })
                                .when(!has_img && !is_hub_brand, |el| el.child(letter)),
                        )
                        .when(in_voice || effective_voice_count > 0, |el| {
                            el.child(
                                rail_voice_badge(in_voice, effective_voice_count, t.c(t.s0), t)
                                    .absolute()
                                    .right(px(if effective_voice_count > 1 { -6. } else { -4. }))
                                    .top(px(-4.)),
                            )
                        })
                        .when(space_muted, |el| {
                            el.child(
                                div()
                                    .absolute()
                                    .right(px(-4.))
                                    .bottom(px(-4.))
                                    .w(px(16.))
                                    .h(px(16.))
                                    .rounded_full()
                                    .bg(t.c(t.s2))
                                    .border_2()
                                    .border_color(t.c(t.s0))
                                    .flex()
                                    .items_center()
                                    .justify_center()
                                    .child(icon("bell-off", 9., t.c(t.t3))),
                            )
                        })
                        .when(!space_muted && mentions > 0, |el| {
                            el.child(rail_count_badge(mentions, t.c(t.s0), t).absolute().right(px(-4.)).bottom(px(-4.)))
                        })
                        .when(!space_muted && mentions == 0 && unread > 0, |el| {
                            el.child(rail_cutout_dot(rgb(0xFFFFFF), t.c(t.s0), 12., 2.5).absolute().right(px(-2.)).bottom(px(-2.)))
                        }),
                );
        let shows = SpaceShows {
            name: sp.name.clone(),
            mentions,
            unread: unread > 0,
            mine: in_voice,
            live: effective_voice_count,
        };
        let zone = rail_drop_zone(row, Some(what), items.clone(), cx);
        tiles.insert(sp.slug.clone(), RailTile { zone, shows, active, picture: mini_img });
    }
    for item in items.iter() {
        match item {
            SpaceRailItem::Server(slug) => rail = rail.children(tiles.remove(slug).map(|one| one.zone)),
            SpaceRailItem::Folder(folder) => {
                let inside: Vec<RailTile> = folder.slugs.iter().filter_map(|slug| tiles.remove(slug)).collect();
                let what = SpaceRef::Folder(folder.id.clone());
                let look = FolderLook {
                    dragged: dragged.as_ref() == Some(&what),
                    above: drop_on(Some(&what), SpaceDrop::Before),
                    under: drop_on(Some(&what), SpaceDrop::After),
                    with: drop_on(Some(&what), SpaceDrop::Into),
                };
                rail = rail.child(rail_folder(app, folder, inside, look, items.clone(), w, t, cx));
            }
        }
    }
    let add_tip = w.t("Ajouter un serveur", "Add a server");
    let add = div()
            .relative()
            .w_full()
            .flex()
            .items_center()
            .justify_center()
            .when(drop_on(None, SpaceDrop::Before), |el| el.child(rail_drop_line(t).top(px(-5.))))
            .child(
                div()
                    .id("rail-add-space")
                    .role(gpui::Role::Button)
                    .aria_label(add_tip)
                    .w(px(rail_size::TILE))
                    .h(px(rail_size::TILE))
                    .rounded(px(rail_size::RADIUS))
                    .bg(t.c(t.s1))
                    .border_1()
                    .border_color(t.ca(t.green, 0x40))
                    .hover(|s| {
                        s.rounded(px(rail_size::RADIUS_ON))
                            .bg(t.ca(t.green, 0x22))
                            .border_color(t.ca(t.green, 0x88))
                    })
                    .flex()
                    .items_center()
                    .justify_center()
                    .cursor_pointer()
                    .tooltip(tooltip_pill(add_tip.to_string(), t))
                    .on_click(cx.listener(|this, _, _, cx| {
                        this.open_add_space_modal(cx);
                    }))
                    .child(icon("plus", rail_size::ICON, t.c(t.green))),
            );
    // Dropped on the « + »: under everything, in no folder.
    let cloud_tip = w.t("Se connecter à rooftop.gg", "Sign in to rooftop.gg");
    rail.child(rail_drop_zone(add, None, items, cx))
        .when(!cloud_signed_in, |rail| {
            rail.child(div().flex_1())
                .child(div().w(px(26.)).h(px(1.)).my(px(2.)).bg(t.hairline()))
                .child(
                    crate::ui::pieces::button::icon_button(
                        "rail-sign-in-cloud",
                        rail_size::TILE,
                        icon("user", rail_size::ICON, t.c(t.t2)),
                        t.c(t.s3),
                    )
                    .rounded(px(rail_size::RADIUS))
                    .bg(t.c(t.s1))
                    .border_1()
                    .border_color(t.hairline())
                    .tip_button(cloud_tip, t)
                    .on_click(cx.listener(|this, _, _, cx| {
                        this.active_view = ActiveView::Door;
                        this.door_step = crate::ui::DoorStep::Email;
                        this.door_error = None;
                        cx.notify();
                    })),
                )
        })
}

/// A server's place in the rail, and what a closed folder says of it.
struct RailTile {
    zone: gpui::Div,
    shows: SpaceShows,
    active: bool,
    picture: Option<std::sync::Arc<gpui::RenderImage>>,
}

/// What a drag does to a folder's tile now.
struct FolderLook {
    dragged: bool,
    above: bool,
    under: bool,
    with: bool,
}

/// A folder: closed, its first four servers on its colour; open, its tile then its servers on the same ground.
#[allow(clippy::too_many_arguments)]
fn rail_folder(
    app: &RooftopApp,
    folder: &crate::store::SpaceFolder,
    inside: Vec<RailTile>,
    look: FolderLook,
    items: std::rc::Rc<Vec<SpaceRailItem>>,
    w: Words,
    t: ThemeTokens,
    cx: &mut Context<RooftopApp>,
) -> gpui::Div {
    let open = app.is_space_folder_open(&folder.id);
    let color = crate::roles::parse_hex_rgb(&folder.color).unwrap_or(t.t3);
    let white = rgb(0xFFFFFF); // design-ok: the rail's marks are white on every theme
    let shows = space_folder_shows(&folder.name, &inside.iter().map(|one| one.shows.clone()).collect::<Vec<_>>());
    // Open, its servers show each their own.
    let active = !open && inside.iter().any(|one| one.active);
    let unread = !open && shows.unread;
    let mention_words = |n: u32| if n == 1 { w.t("1 mention", "1 mention").to_string() } else { w.t("{0} mentions", "{0} mentions").replace("{0}", &n.to_string()) };
    let mut details = Vec::new();
    if !open {
        for one in &shows.lines {
            let mut line = one.name.clone();
            if one.mentions > 0 {
                line += &format!(" · {}", mention_words(one.mentions));
            }
            if one.live > 0 {
                line += &format!(" · {} {}", one.live, w.t("en vocal", "in voice"));
            }
            details.push(line);
        }
        details.extend(Some(shows.rest.clone()).filter(|rest| !rest.is_empty()));
    }
    let tip = std::iter::once(shows.title.clone()).chain(details.iter().cloned()).collect::<Vec<_>>().join("\n");
    let mut label = vec![w.t("Dossier {0}", "Folder {0}").replace("{0}", &shows.title)];
    if !open && shows.mentions > 0 {
        label.push(mention_words(shows.mentions));
    }
    label.extend(details);

    let mut tile = div()
        .id(SharedString::from(format!("rail-folder-{}", folder.id)))
        .role(gpui::Role::Button)
        .aria_label(label.join(", "))
        .aria_expanded(open)
        .size_full()
        .rounded(px(rail_size::RADIUS_ON))
        .flex()
        .items_center()
        .justify_center()
        .cursor_pointer()
        .hover(move |s| s.bg(t.ca(color, if open { 0x26 } else { 0x80 })))
        .tooltip(tooltip_pill(tip, t))
        .on_drag(SpaceRailDrag { what: SpaceRef::Folder(folder.id.clone()), label: shows.title.clone() }, move |drag, _, _, cx| {
            cx.new(|_| SpaceRailDragPreview { label: drag.label.clone(), t })
        })
        .on_click(cx.listener({
            let id = folder.id.clone();
            move |this, _, _, cx| {
                this.toggle_space_folder(&id);
                cx.notify();
            }
        }))
        .on_mouse_down(
            MouseButton::Right,
            cx.listener({
                let id = folder.id.clone();
                move |this, ev: &gpui::MouseDownEvent, _, cx| {
                    cx.stop_propagation();
                    this.open_menu_at(format!("rail-folder-menu-{id}"), MenuKind::SpaceFolder(id.clone()), ev.position, false);
                    cx.notify();
                }
            }),
        );
    tile = if open {
        tile.child(icon("folder-open", 20., t.c(color)))
    } else {
        tile.bg(t.ca(color, 0x66)).child(div().w(px(32.)).h(px(32.)).flex().flex_wrap().content_start().gap(px(2.)).children(
            inside.iter().take(4).map(|one| {
                let mini = div().w(px(15.)).h(px(15.)).rounded(px(4.)).overflow_hidden().flex().items_center().justify_center();
                match &one.picture {
                    Some(im) => mini.child(img(im.clone()).size_full().rounded(px(4.)).object_fit(gpui::ObjectFit::Cover)),
                    None => mini
                        .bg(t.c(t.s2))
                        .text_size(crate::theme::fsz(9.))
                        .font_weight(FontWeight::BOLD)
                        .text_color(t.c(t.t1))
                        .child(space_initial_of(&one.shows.name)),
                }
            }),
        ))
    };
    let head = div()
        .relative()
        .w_full()
        .flex()
        .items_center()
        .justify_center()
        .when(active, |el| el.child(rail_mark(rail_size::MARK_ON, white)))
        .when(!active && unread, |el| el.child(rail_mark(rail_size::MARK_UNREAD, white)))
        .when(look.above, |el| el.child(rail_drop_line(t).top(px(-5.))))
        .when(look.under, |el| el.child(rail_drop_line(t).bottom(px(-5.))))
        .when(look.with, |el| el.child(rail_drop_with(shows.title.clone(), t)))
        .child(
            div()
                .relative()
                .w(px(40.))
                .h(px(40.))
                .when(look.dragged, |el| el.opacity(0.42))
                .child(tile)
                .when(!open && shows.voice != FolderVoice::None, |el| {
                    el.child(rail_voice_badge(shows.voice == FolderVoice::Mine, 1, t.c(t.s0), t).absolute().right(px(-4.)).top(px(-4.)))
                })
                .when(!open && shows.mentions > 0, |el| {
                    el.child(rail_count_badge(shows.mentions, t.c(t.s0), t).absolute().right(px(-4.)).bottom(px(-4.)))
                })
                .when(!open && shows.mentions == 0 && shows.unread, |el| {
                    el.child(rail_cutout_dot(white, t.c(t.s0), 12., 2.5).absolute().right(px(-2.)).bottom(px(-2.)))
                }),
        );
    let head = rail_drop_zone(head, Some(SpaceRef::Folder(folder.id.clone())), items, cx);
    div()
        .relative()
        .w_full()
        .flex()
        .flex_col()
        .gap(px(RAIL_GAP))
        .when(open, |el| {
            el.child(div().absolute().top(px(-4.)).bottom(px(-4.)).left(px(6.)).right(px(6.)).rounded(px(16.)).bg(t.ca(color, 0x26)))
        })
        .child(head)
        .when(open, |el| {
            el.child(
                div().w_full().flex().flex_col().gap(px(RAIL_GAP)).children(inside.into_iter().map(|one| one.zone)).with_animation(
                    SharedString::from(format!("rail-folder-open-{}", folder.id)),
                    motion::anim_view_fade(),
                    |el, d| el.opacity(d).relative().top(px(-10. * (1. - d))),
                ),
            )
        })
}
