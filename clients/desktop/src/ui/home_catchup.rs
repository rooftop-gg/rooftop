//! Multi-server Home Catch-up (« Rattrapage ») UI and sorting/filtering helpers.
//! 1:1 parity with Web & Mobile (`src/app/shell/feed.ts`, `shared/home-catchup.ts`).

use std::collections::HashSet;

use gpui::{AnyElement, Context, FontWeight, MouseButton, SharedString, div, img, prelude::*, px, rgb};

use crate::{
    account::CatchupChannelItem,
    assets::icon,
    i18n::Words,
    theme::ThemeTokens,
    ui::{RooftopApp, motion, names_list},
};

/// Format a timestamp as a compact relative time label (`à l'instant`, `5m`, `2h`, `3j` / `3d`).
fn format_feed_rel_time(at_ms: u64, now_ms: u64, lang: crate::i18n::Lang) -> String {
    let diff_secs = now_ms.saturating_sub(at_ms) / 1000;
    let en = lang == crate::i18n::Lang::En;
    if diff_secs < 60 {
        if en { "now".into() } else { "à l'instant".into() }
    } else if diff_secs < 3600 {
        let m = diff_secs / 60;
        format!("{m}m")
    } else if diff_secs < 86_400 {
        let h = diff_secs / 3600;
        format!("{h}h")
    } else {
        let d = (diff_secs / 86_400).max(1);
        if en { format!("{d}d") } else { format!("{d}j") }
    }
}

/// Collapse whitespace and cleanly clamp a preview snippet to `max_chars` characters.
fn truncate_feed_text(text: &str, max_chars: usize) -> String {
    let clean = text.split_whitespace().collect::<Vec<_>>().join(" ");
    let mut out = String::new();
    for (idx, ch) in clean.chars().enumerate() {
        if idx >= max_chars {
            out.push('…');
            break;
        }
        out.push(ch);
    }
    out
}

/// Priority tier matching `shared/home-catchup.ts` `sortCatchupItems`:
/// 0 = @mentions, 1 = unread, 2 = live voice, 3 = recent read, 4 = muted.
fn catchup_tier(item: &CatchupChannelItem) -> u8 {
    if item.muted {
        return 4;
    }
    if item.mentions > 0 {
        return 0;
    }
    if item.unread > 0 {
        return 1;
    }
    if item.live_count > 0 {
        return 2;
    }
    3
}

/// Sort Catch-up items deterministically across merged server responses (matching `shared/home-catchup.ts`).
pub fn sort_catchup_items(items: &mut [CatchupChannelItem]) {
    items.sort_by(|a, b| {
        catchup_tier(a)
            .cmp(&catchup_tier(b))
            .then_with(|| b.last_at.cmp(&a.last_at))
            .then_with(|| a.server_slug.cmp(&b.server_slug))
            .then_with(|| a.channel_name.to_lowercase().cmp(&b.channel_name.to_lowercase()))
    });
}

/// Filter multi-server Catch-up items by optional server slug, hidden servers (in "All"), and unread-only toggle.
pub fn filter_catchup_items<'a>(
    items: &'a [CatchupChannelItem],
    server_slug: Option<&str>,
    unread_only: bool,
    hidden_servers: &HashSet<&str>,
) -> Vec<&'a CatchupChannelItem> {
    items
        .iter()
        .filter(|it| {
            if let Some(slug) = server_slug {
                if it.server_slug != slug {
                    return false;
                }
            } else if hidden_servers.contains(it.server_slug.as_str()) {
                return false;
            }
            if unread_only && it.unread == 0 && it.mentions == 0 {
                return false;
            }
            true
        })
        .collect()
}

/// Localized compact media badge label for Catch-up preview rows.
fn catchup_media_label(kind: &str, w: Words) -> Option<&'static str> {
    match kind {
        "image" => Some(w.t("Photo", "Photo")),
        "video" => Some(w.t("Vidéo", "Video")),
        "audio" => Some(w.t("Vocal", "Voice note")),
        "file" => Some(w.t("Fichier", "File")),
        _ => None,
    }
}

/// Resolve a Catch-up inline image reference (place file ID or direct HTTPS image URL) to a fetchable URL.
fn resolve_catchup_media_url(app: &RooftopApp, server_slug: &str, raw: &str) -> Option<String> {
    let clean = raw.trim();
    if clean.is_empty() {
        return None;
    }
    if clean.starts_with("https://") {
        return Some(clean.to_string());
    }
    if clean
        .bytes()
        .all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_')
    {
        return app
            .space_url(server_slug)
            .map(|base| format!("{}/files/{clean}", base.trim_end_matches('/')));
    }
    None
}

/// Resolve a cross-server author avatar for Catch-up rows through the unified `Avatar` component
/// (checks the target space `/files/<hash>`, handles webhooks with custom logos or colored icon tiles,
/// and never flashes a wrong default portrait while loading).
fn render_catchup_author_avatar(
    app: &RooftopApp,
    item: &CatchupChannelItem,
    author: &str,
    t: ThemeTokens,
) -> AnyElement {
    let space_base = app.space_url(&item.server_slug);
    if item.last_author_is_webhook {
        let col = item
            .last_author_color
            .as_deref()
            .and_then(|s| u32::from_str_radix(s.trim().trim_start_matches('#'), 16).ok())
            .unwrap_or(t.accent);
        let resolved = app.resolve_webhook_avatar_state(
            item.last_author_avatar.as_deref(),
            space_base.as_deref(),
        );
        return crate::ui::chrome::Avatar::webhook(resolved, col, "rocket", 16.).render(t);
    }
    let resolved = app.resolve_avatar_state(
        item.last_author_avatar.as_deref(),
        space_base.as_deref(),
        false,
        author,
    );
    crate::ui::chrome::Avatar::user(resolved, 16.)
        .borderless()
        .render(t)
}

/// Single horizontal server filter strip for Catch-up (shown only when >= 2 servers exist).
fn render_catchup_server_strip(
    app: &RooftopApp,
    t: ThemeTokens,
    w: Words,
    cx: &mut Context<RooftopApp>,
) -> Option<AnyElement> {
    let servers = app.home_feed_servers();
    if servers.len() < 2 {
        return None;
    }
    let active_slug = app.home_feed_server_filter.as_deref();
    let mut strip = div()
        .flex()
        .items_center()
        .flex_wrap()
        .gap(px(6.));

    let all_active = active_slug.is_none();
    strip = strip.child(
        div()
            .id("home-catchup-server-all")
            .h(px(28.))
            .px(px(11.))
            .rounded_full()
            .bg(if all_active { t.ca(t.accent, 0x26) } else { t.c(t.s1) })
            .border_1()
            .border_color(if all_active { t.ca(t.accent, 0x80) } else { t.hairline() })
            .hover(move |s| {
                if all_active {
                    s.bg(t.ca(t.accent, 0x32))
                } else {
                    s.bg(t.c(t.s2)).border_color(t.hairline_strong())
                }
            })
            .transitions(motion::tr_btn)
            .cursor_pointer()
            .flex()
            .items_center()
            .gap(px(5.))
            .text_size(crate::theme::fsz(12.))
            .font_weight(if all_active { FontWeight::BOLD } else { FontWeight::SEMIBOLD })
            .text_color(if all_active { t.c(t.t1) } else { t.c(t.t2) })
            .on_click(cx.listener(|this, _, _, cx| {
                this.select_home_feed_server(None);
                cx.notify();
            }))
            .child(icon("globe", 12., if all_active { t.c(t.accent_soft) } else { t.c(t.t3) }))
            .child(w.t("Tous", "All")),
    );

    let hidden_set: HashSet<&str> = app.store.catchup_hidden_servers.iter().map(|s| s.as_str()).collect();
    for (slug, name, icon_id) in servers {
        let is_active = active_slug == Some(slug.as_str());
        let is_hidden_in_all = all_active && hidden_set.contains(slug.as_str());
        let slug_click = slug.clone();
        let slug_rclick = slug.clone();
        let summary = app.catchup_servers.iter().find(|s| s.slug == slug);
        let has_mentions = summary.is_some_and(|s| s.mentions > 0);
        let has_unread = summary.is_some_and(|s| s.unread > 0);
        let has_live = summary.is_some_and(|s| s.live_count > 0);

        let space_img = app.resolve_space_icon(&slug, icon_id.as_deref());
        let (from, to) = super::sidebar::space_tint_of(&name);
        let initial = super::sidebar::space_initial_of(&name);
        let badge = match space_img {
            Some(im) => div()
                .flex_shrink_0()
                .w(px(16.))
                .h(px(16.))
                .rounded_full()
                .overflow_hidden()
                .child(img(im).size_full().rounded_full()),
            None => div()
                .flex_shrink_0()
                .w(px(16.))
                .h(px(16.))
                .rounded_full()
                .bg(gpui::linear_gradient(
                    145.,
                    gpui::linear_color_stop(rgb(from), 0.0),
                    gpui::linear_color_stop(rgb(to), 1.0),
                ))
                .flex()
                .items_center()
                .justify_center()
                .text_size(crate::theme::fsz(9.5))
                .font_weight(FontWeight::BOLD)
                .text_color(rgb(0xFFFFFF))
                .child(initial),
        };
        strip = strip.child(
            div()
                .id(SharedString::from(format!("home-catchup-server-{slug}")))
                .h(px(28.))
                .pl(px(6.))
                .pr(px(10.))
                .rounded_full()
                .bg(if is_active { t.ca(t.accent, 0x26) } else { t.c(t.s1) })
                .border_1()
                .border_color(if is_active { t.ca(t.accent, 0x80) } else { t.hairline() })
                .hover(move |s| {
                    if is_active {
                        s.bg(t.ca(t.accent, 0x32))
                    } else {
                        s.bg(t.c(t.s2)).border_color(t.hairline_strong())
                    }
                })
                .transitions(motion::tr_btn)
                .cursor_pointer()
                .flex()
                .items_center()
                .gap(px(6.))
                .text_size(crate::theme::fsz(12.))
                .font_weight(if is_active { FontWeight::BOLD } else { FontWeight::SEMIBOLD })
                .text_color(if is_active { t.c(t.t1) } else { t.c(t.t2) })
                .when(is_hidden_in_all, |el| el.opacity(0.48))
                .on_click(cx.listener(move |this, _, _, cx| {
                    this.select_home_feed_server(Some(slug_click.clone()));
                    cx.notify();
                }))
                .on_mouse_down(
                    MouseButton::Right,
                    cx.listener(move |this, _, _, cx| {
                        cx.stop_propagation();
                        this.toggle_catchup_hidden_server(&slug_rclick);
                        cx.notify();
                    }),
                )
                .child(badge)
                .child(name)
                .when(is_hidden_in_all, |el| el.child(icon("eye-off", 11., t.c(t.t3))))
                .when(!is_hidden_in_all && (has_mentions || has_unread || has_live), |el| {
                    let dot_color = if has_mentions {
                        t.c(t.red)
                    } else if has_unread {
                        t.c(t.accent_soft)
                    } else {
                        t.c(t.green)
                    };
                    el.child(
                        div()
                            .flex_shrink_0()
                            .w(px(6.))
                            .h(px(6.))
                            .rounded_full()
                            .bg(dot_color),
                    )
                }),
        );
    }

    Some(strip.into_any_element())
}

/// One grouped channel row inside the Home Catch-up (« Rattrapage ») list.
fn render_catchup_row(
    app: &RooftopApp,
    item: &CatchupChannelItem,
    idx: usize,
    show_server_badge: bool,
    now_ms: u64,
    t: ThemeTokens,
    w: Words,
    cx: &mut Context<RooftopApp>,
) -> AnyElement {
    let is_unread = item.unread > 0 || item.mentions > 0;
    let is_live = item.live_count > 0;
    let is_voice = item.channel_kind == "voice";
    let voice_slug = app
        .voice_space
        .as_ref()
        .and_then(|vs| crate::store::space_slug(&app.http.front_url, &vs.url))
        .or_else(|| app.current_space_slug());
    let in_this_voice = is_voice
        && !app.active_voice_is_home
        && voice_slug.as_deref() == Some(item.server_slug.as_str())
        && app.active_voice_channel.as_deref() == Some(item.channel_id.as_str());

    let slug_open = item.server_slug.clone();
    let ch_open = item.channel_id.clone();
    let slug_join = item.server_slug.clone();
    let ch_join = item.channel_id.clone();
    let rel_time = format_feed_rel_time(item.last_at, now_ms, app.store.lang);

    let space_img = app.resolve_space_icon(&item.server_slug, item.server_icon.as_deref());
    let (from, to) = super::sidebar::space_tint_of(&item.server_name);
    let initial = super::sidebar::space_initial_of(&item.server_name);
    let server_icon_el = match space_img {
        Some(im) => div()
            .size_full()
            .rounded(px(9.))
            .overflow_hidden()
            .child(img(im).size_full().rounded(px(9.)))
            .into_any_element(),
        // Rooftop's own server without a picture: its mark, as on the rail.
        None if item.server_slug == "hub" => div()
            .size_full()
            .rounded(px(9.)) // design-ok: as the pictures of the other servers
            .bg(super::sidebar::hub_gradient())
            .flex()
            .items_center()
            .justify_center()
            .child(crate::assets::brand_svg("rooftop-r-glyph", 30., 30.))
            .into_any_element(),
        None => div()
            .size_full()
            .rounded(px(9.))
            .bg(gpui::linear_gradient(
                145.,
                gpui::linear_color_stop(rgb(from), 0.0),
                gpui::linear_color_stop(rgb(to), 1.0),
            ))
            .flex()
            .items_center()
            .justify_center()
            .text_size(px(13.)) // an initial in its fixed tile
            .font_weight(FontWeight::BOLD)
            .text_color(rgb(0xFFFFFF))
            .child(initial)
            .into_any_element(),
    };

    let left_icon = div()
        .relative()
        .flex_shrink_0()
        .w(px(36.))
        .h(px(36.))
        .child(server_icon_el)
        .when(is_live, |el| {
            el.child(
                div()
                    .absolute()
                    .bottom(px(-2.))
                    .right(px(-2.))
                    .w(px(11.))
                    .h(px(11.))
                    .rounded_full()
                    .bg(t.c(t.green))
                    .border_2()
                    .border_color(t.c(t.s1)),
            )
        });

    let media_tag = item
        .last_media_kind
        .as_deref()
        .and_then(|k| catchup_media_label(k, w));
    let snippet_text = item
        .last_snippet
        .as_deref()
        .map(|s| truncate_feed_text(s, 140))
        .unwrap_or_default();

    let preview_line: AnyElement = if let Some(author) = item.last_author.as_deref().filter(|s| !s.trim().is_empty()) {
        let mut line = div()
            .min_w_0()
            .w_full()
            .flex()
            .items_center()
            .gap(px(6.))
            .child(render_catchup_author_avatar(app, item, author, t))
            .child(
                div()
                    .flex_shrink_0()
                    .text_size(crate::theme::fsz(12.5))
                    .font_weight(if is_unread { FontWeight::SEMIBOLD } else { FontWeight::MEDIUM })
                    .text_color(if is_unread { t.c(t.t1) } else { t.c(t.t2) })
                    .child(format!("{author} :")),
            );
        if let Some(tag) = media_tag {
            line = line.child(
                div()
                    .flex_shrink_0()
                    .px(px(6.))
                    .py(px(1.))
                    .rounded(px(5.))
                    .bg(t.ca(t.accent, 0x1E))
                    .text_size(crate::theme::fsz(11.))
                    .font_weight(FontWeight::SEMIBOLD)
                    .text_color(t.c(t.accent_soft))
                    .child(tag),
            );
        }
        if !snippet_text.is_empty() {
            line = line.child(
                div()
                    .min_w_0()
                    .flex_1()
                    .truncate()
                    .text_size(crate::theme::fsz(12.5))
                    .text_color(if is_unread { t.c(t.t2) } else { t.c(t.t3) })
                    .child(snippet_text),
            );
        }
        if let Some(extra) = item.unread_authors.filter(|n| *n > 1) {
            let others = extra - 1;
            line = line.child(
                div()
                    .flex_shrink_0()
                    .text_size(crate::theme::fsz(11.5))
                    .text_color(t.c(t.t3))
                    .child(if app.store.lang == crate::i18n::Lang::En {
                        format!("+{others} other{}", if others == 1 { "" } else { "s" })
                    } else {
                        format!("+{others} autre{}", if others == 1 { "" } else { "s" })
                    }),
            );
        }
        line.into_any_element()
    } else if is_live {
        let names: Vec<String> = item.live_members.iter().map(|m| m.name.clone()).collect();
        let who = if names.is_empty() {
            if app.store.lang == crate::i18n::Lang::En {
                format!("{} in voice right now", item.live_count)
            } else {
                format!("{} en vocal en ce moment", item.live_count)
            }
        } else {
            let joined = names_list(&names, w);
            if app.store.lang == crate::i18n::Lang::En {
                format!("{joined} in voice")
            } else {
                format!("{joined} en vocal")
            }
        };
        div()
            .min_w_0()
            .truncate()
            .text_size(crate::theme::fsz(12.5))
            .text_color(t.c(t.green))
            .child(who)
            .into_any_element()
    } else {
        div()
            .text_size(crate::theme::fsz(12.5))
            .text_color(t.c(t.t3))
            .child(w.t("Ouvrir le salon", "Open channel"))
            .into_any_element()
    };

    let mut right_col = div()
        .flex_shrink_0()
        .flex()
        .items_center()
        .gap(px(8.));
    if !is_live || item.last_author.as_deref().is_some_and(|s| !s.trim().is_empty()) {
        right_col = right_col.child(
            div()
                .text_size(crate::theme::fsz(11.5))
                .text_color(if is_unread { t.c(t.t2) } else { t.c(t.t3) })
                .child(rel_time),
        );
    }

    if item.mentions > 0 {
        right_col = right_col.child(
            div()
                .h(crate::theme::fsz(20.))
                .px(px(7.))
                .rounded_full()
                .bg(t.c(t.red))
                .flex()
                .items_center()
                .justify_center()
                .text_size(crate::theme::fsz(11.))
                .font_weight(FontWeight::BOLD)
                .text_color(rgb(0xFFFFFF))
                .child(if item.mentions > 99 {
                    "@99+".to_string()
                } else {
                    format!("@{}", item.mentions)
                }),
        );
    } else if item.unread > 0 {
        right_col = right_col.child(
            div()
                .h(crate::theme::fsz(20.))
                .min_w(crate::theme::fsz(20.))
                .px(px(6.))
                .rounded_full()
                .bg(t.c(t.accent))
                .flex()
                .items_center()
                .justify_center()
                .text_size(crate::theme::fsz(11.))
                .font_weight(FontWeight::BOLD)
                .text_color(rgb(0xFFFFFF))
                .child(if item.unread > 99 {
                    "99+".to_string()
                } else {
                    item.unread.to_string()
                }),
        );
    }

    if is_live {
        right_col = right_col.child(
            div()
                .id(SharedString::from(format!("home-catchup-join-{idx}")))
                .role(gpui::Role::Button)
                .aria_label(format!("{} {}", if in_this_voice { w.t("Revenir", "Return") } else { w.t("Rejoindre", "Join") }, item.channel_name))
                .h(px(28.))
                .px(px(10.))
                .rounded(px(8.))
                .bg(t.c(t.green))
                .hover(|s| s.opacity(0.92))
                .transitions(motion::tr_btn)
                .cursor_pointer()
                .flex()
                .items_center()
                .gap(px(5.))
                .text_size(crate::theme::fsz(12.))
                .font_weight(FontWeight::BOLD)
                .text_color(rgb(0x06160C))
                .on_click(cx.listener(move |this, _, _, cx| {
                    cx.stop_propagation();
                    if in_this_voice {
                        this.open_active_voice_room();
                    } else {
                        this.join_catchup_voice(&slug_join, &ch_join);
                    }
                    cx.notify();
                }))
                .child(icon(
                    if in_this_voice { "arrow-right" } else { "audio-lines" },
                    12.,
                    rgb(0x06160C),
                ))
                .child(if in_this_voice {
                    w.t("Revenir", "Return")
                } else {
                    w.t("Rejoindre", "Join")
                }),
        );
    }

    let media_preview_url = item
        .last_media_url
        .as_deref()
        .and_then(|u| resolve_catchup_media_url(app, &item.server_slug, u));
    let media_preview_el: Option<AnyElement> = media_preview_url.map(|url| {
        let loaded = app.remote_picture(url.clone(), false);
        let extra_photos = item.last_media_count.unwrap_or(1).saturating_sub(1);
        let open_url = url.clone();
        div()
            .id(SharedString::from(format!("home-catchup-media-{idx}")))
            .relative()
            .mt(px(6.))
            .w(px(210.))
            .h(px(118.))
            .rounded(px(9.))
            .overflow_hidden()
            .bg(t.c(t.s2))
            .border_1()
            .border_color(t.hairline())
            .hover(|s| s.border_color(t.hairline_strong()))
            .cursor_pointer()
            .on_click(cx.listener(move |this, _, _, cx| {
                cx.stop_propagation();
                this.open_picture(open_url.clone(), cx);
            }))
            .child(match loaded {
                Some(im) => img(im)
                    .size_full()
                    .object_fit(gpui::ObjectFit::Cover)
                    .into_any_element(),
                None => div()
                    .size_full()
                    .flex()
                    .items_center()
                    .justify_center()
                    .child(icon("image", 18., t.c(t.t3)))
                    .into_any_element(),
            })
            .when(extra_photos > 0, |el| {
                el.child(
                    div()
                        .absolute()
                        .right(px(6.))
                        .bottom(px(6.))
                        .px(px(6.))
                        .py(px(2.))
                        .rounded(px(6.))
                        .bg(gpui::rgba(0x090A0FD0))
                        .text_size(crate::theme::fsz(11.))
                        .font_weight(FontWeight::BOLD)
                        .text_color(rgb(0xFFFFFF))
                        .child(format!("+{extra_photos}")),
                )
            })
            .into_any_element()
    });
    let has_media_preview = media_preview_el.is_some();

    div()
        .id(SharedString::from(format!("home-catchup-row-{idx}")))
        .role(gpui::Role::Button)
        .aria_label(item.channel_name.clone())
        .w_full()
        .px(px(14.))
        .py(px(11.))
        .when(idx > 0, |el| el.border_t_1().border_color(t.hairline()))
        .hover(|s| s.bg(t.c(t.s2)))
        .transitions(motion::tr_btn)
        .cursor_pointer()
        .flex()
        .when(has_media_preview, |el| el.items_start())
        .when(!has_media_preview, |el| el.items_center())
        .gap(px(12.))
        .on_click(cx.listener(move |this, _, _, cx| {
            this.open_feed_post_room(&slug_open, &ch_open);
            cx.notify();
        }))
        .child(left_icon)
        .child(
            div()
                .min_w_0()
                .flex_1()
                .flex()
                .flex_col()
                .gap(px(3.))
                .child(
                    div()
                        .min_w_0()
                        .flex()
                        .items_center()
                        .gap(px(6.))
                        .child(icon(
                            if is_voice { "volume-2" } else { "hash" },
                            13.,
                            if is_live {
                                t.c(t.green)
                            } else if is_unread {
                                t.c(t.accent_soft)
                            } else {
                                t.c(t.t3)
                            },
                        ))
                        .child(
                            div()
                                .min_w_0()
                                .truncate()
                                .text_size(crate::theme::fsz(14.))
                                .font_weight(if is_unread {
                                    FontWeight::BOLD
                                } else {
                                    FontWeight::SEMIBOLD
                                })
                                .text_color(if is_unread { t.c(t.t1) } else { t.c(t.t2) })
                                .child(item.channel_name.clone()),
                        )
                        .when(show_server_badge, |el| {
                            el.child(
                                div()
                                    .max_w(px(140.))
                                    .truncate()
                                    .flex_shrink_0()
                                    .px(px(6.))
                                    .py(px(1.))
                                    .rounded(px(5.))
                                    .bg(t.c(t.s2))
                                    .border_1()
                                    .border_color(t.hairline())
                                    .text_size(crate::theme::fsz(11.))
                                    .font_weight(FontWeight::MEDIUM)
                                    .text_color(t.c(t.t3))
                                    .child(item.server_name.clone()),
                            )
                        })
                        .when(is_live, |el| {
                            el.child(
                                div()
                                    .flex_shrink_0()
                                    .px(px(6.))
                                    .py(px(1.))
                                    .rounded_full()
                                    .bg(t.ca(t.green, 0x1E))
                                    .text_size(crate::theme::fsz(10.5))
                                    .font_weight(FontWeight::BOLD)
                                    .text_color(t.c(t.green))
                                    .child(if app.store.lang == crate::i18n::Lang::En {
                                        format!("● {} in voice", item.live_count)
                                    } else {
                                        format!("● {} en vocal", item.live_count)
                                    }),
                            )
                        }),
                )
                .child(preview_line)
                .when_some(media_preview_el, |col, el| col.child(el)),
        )
        .child(right_col)
        .into_any_element()
}

/// Zone 3: Multi-server Catch-up (« Rattrapage ») across every joined server (text + voice channels).
pub(super) fn render_catchup_section(
    app: &RooftopApp,
    t: ThemeTokens,
    w: Words,
    cx: &mut Context<RooftopApp>,
) -> AnyElement {
    let now_ms = super::unix_now_ms();
    let server_filter = app.home_feed_server_filter.as_deref();
    let unread_only = app.catchup_unread_only;
    let hidden_set: HashSet<&str> = app.store.catchup_hidden_servers.iter().map(|s| s.as_str()).collect();
    let all_servers = app.home_feed_servers();
    let active_hidden_count = if server_filter.is_none() {
        all_servers.iter().filter(|(slug, _, _)| hidden_set.contains(slug.as_str())).count()
    } else {
        0
    };
    let visible = filter_catchup_items(&app.catchup_items, server_filter, unread_only, &hidden_set);
    let unread_channels_count = app
        .catchup_items
        .iter()
        .filter(|it| {
            let server_ok = match server_filter {
                Some(s) => it.server_slug == s,
                None => !hidden_set.contains(it.server_slug.as_str()),
            };
            server_ok && (it.unread > 0 || it.mentions > 0)
        })
        .count();

    let distinct_servers: HashSet<&str> = app
        .catchup_items
        .iter()
        .map(|it| it.server_slug.as_str())
        .collect();
    let show_server_badge = server_filter.is_none() && distinct_servers.len() > 1;

    let mut head_row = div()
        .w_full()
        .flex()
        .items_center()
        .justify_between()
        .gap(px(10.))
        .child(super::home_view::section_head(
            w.t("Rattrapage", "Catch-up"),
            (unread_channels_count > 0).then_some(unread_channels_count),
            t,
        ));

    let show_filter_btn = all_servers.len() >= 2 && server_filter.is_none();
    let show_unread_btn = unread_channels_count > 0 || unread_only;
    if show_filter_btn || show_unread_btn {
        let mut actions = div().flex().items_center().gap(px(6.));
        if show_filter_btn {
            let filter_on = app.catchup_filter_open || active_hidden_count > 0;
            let lbl = if active_hidden_count > 0 {
                if w.lang == crate::i18n::Lang::Fr {
                    format!("Masqués ({active_hidden_count})")
                } else {
                    format!("Hidden ({active_hidden_count})")
                }
            } else {
                w.t("Filtrer", "Filter").to_string()
            };
            actions = actions.child(
                div()
                    .id("home-catchup-filter-toggle")
                    .h(px(26.))
                    .px(px(10.))
                    .rounded_full()
                    .bg(if filter_on { t.ca(t.accent, 0x26) } else { t.c(t.s1) })
                    .border_1()
                    .border_color(if filter_on { t.ca(t.accent, 0x80) } else { t.hairline() })
                    .hover(|s| s.bg(t.c(t.s2)))
                    .transitions(motion::tr_btn)
                    .cursor_pointer()
                    .flex()
                    .items_center()
                    .gap(px(5.))
                    .text_size(crate::theme::fsz(11.5))
                    .font_weight(if filter_on { FontWeight::BOLD } else { FontWeight::MEDIUM })
                    .text_color(if filter_on { t.c(t.t1) } else { t.c(t.t3) })
                    .on_click(cx.listener(|this, _, _, cx| {
                        this.catchup_filter_open = !this.catchup_filter_open;
                        cx.notify();
                    }))
                    .child(icon("sliders", 11.5, if filter_on { t.c(t.accent_soft) } else { t.c(t.t3) }))
                    .child(lbl),
            );
        }
        if show_unread_btn {
            actions = actions.child(
                div()
                    .id("home-catchup-unread-toggle")
                    .h(px(26.))
                    .px(px(10.))
                    .rounded_full()
                    .bg(if unread_only { t.ca(t.accent, 0x26) } else { t.c(t.s1) })
                    .border_1()
                    .border_color(if unread_only { t.ca(t.accent, 0x80) } else { t.hairline() })
                    .hover(|s| s.bg(t.c(t.s2)))
                    .transitions(motion::tr_btn)
                    .cursor_pointer()
                    .flex()
                    .items_center()
                    .text_size(crate::theme::fsz(11.5))
                    .font_weight(if unread_only { FontWeight::BOLD } else { FontWeight::MEDIUM })
                    .text_color(if unread_only { t.c(t.t1) } else { t.c(t.t3) })
                    .on_click(cx.listener(|this, _, _, cx| {
                        this.catchup_unread_only = !this.catchup_unread_only;
                        cx.notify();
                    }))
                    .child(w.t("Non lus", "Unread")),
            );
        }
        head_row = head_row.child(actions);
    }

    let mut list_box = div()
        .w_full()
        .rounded(px(14.))
        .bg(t.shell_header_bg(t.s1))
        .border_1()
        .border_color(t.hairline())
        .overflow_hidden()
        .flex()
        .flex_col();

    if visible.is_empty() {
        let show_error = app.catchup_error;
        let show_loading = app.catchup_in_flight && app.catchup_items.is_empty() && !app.feed_loaded_once;
        let msg = if show_error {
            w.t("Impossible de charger le rattrapage.", "Could not load catch-up.")
        } else if show_loading {
            w.t("Chargement du rattrapage…", "Loading catch-up…")
        } else if unread_only {
            w.t("Tout est lu.", "All caught up.")
        } else if server_filter.is_some() {
            w.t("Aucune activité récente sur ce serveur.", "No recent activity on this server.")
        } else if active_hidden_count > 0 {
            w.t("Certains serveurs sont masqués dans « Tous ».", "Some servers are hidden from \"All\".")
        } else {
            w.t("Tout est à jour.", "All caught up.")
        };

        let mut empty_row = div()
            .px(px(16.))
            .py(px(16.))
            .flex()
            .items_center()
            .justify_between()
            .flex_wrap()
            .gap(px(10.))
            .child(
                div()
                    .text_size(crate::theme::fsz(13.))
                    .text_color(t.c(t.t3))
                    .child(msg),
            );
        if show_error {
            empty_row = empty_row.child(
                div()
                    .id("home-catchup-retry")
                    .h(px(26.))
                    .px(px(10.))
                    .rounded_full()
                    .bg(t.c(t.s2))
                    .border_1()
                    .border_color(t.hairline_strong())
                    .hover(|s| s.bg(t.c(t.s3)))
                    .cursor_pointer()
                    .flex()
                    .items_center()
                    .text_size(crate::theme::fsz(11.5))
                    .font_weight(FontWeight::SEMIBOLD)
                    .text_color(t.c(t.t1))
                    .on_click(cx.listener(|this, _, _, cx| {
                        this.catchup_error = false;
                        this.refresh_home_feed();
                        cx.notify();
                    }))
                    .child(w.t("Réessayer", "Retry")),
            );
        } else if !show_loading && (unread_only || server_filter.is_some() || active_hidden_count > 0) {
            empty_row = empty_row.child(
                div()
                    .id("home-catchup-reset")
                    .h(px(26.))
                    .px(px(10.))
                    .rounded_full()
                    .bg(t.c(t.s2))
                    .border_1()
                    .border_color(t.hairline_strong())
                    .hover(|s| s.bg(t.c(t.s3)))
                    .cursor_pointer()
                    .flex()
                    .items_center()
                    .text_size(crate::theme::fsz(11.5))
                    .font_weight(FontWeight::SEMIBOLD)
                    .text_color(t.c(t.t1))
                    .on_click(cx.listener(|this, _, _, cx| {
                        this.catchup_unread_only = false;
                        this.select_home_feed_server(None);
                        this.clear_catchup_hidden_servers();
                        cx.notify();
                    }))
                    .child(w.t("Tout voir", "Show all")),
            );
        }
        list_box = list_box.child(empty_row);
    } else {
        for (idx, item) in visible.iter().take(20).enumerate() {
            list_box = list_box.child(render_catchup_row(
                app,
                item,
                idx,
                show_server_badge,
                now_ms,
                t,
                w,
                cx,
            ));
        }
    }

    let mut section = div()
        .relative()
        .w_full()
        .flex()
        .flex_col()
        .gap(px(10.))
        .child(head_row);
    if let Some(strip) = render_catchup_server_strip(app, t, w, cx) {
        section = section.child(strip);
    }
    if show_filter_btn && app.catchup_filter_open {
        let mut bar = div()
            .w_full()
            .px(px(12.))
            .py(px(10.))
            .rounded(px(12.))
            .bg(t.c(t.s1))
            .border_1()
            .border_color(t.hairline())
            .flex()
            .flex_col()
            .gap(px(8.))
            .child(
                div()
                    .w_full()
                    .flex()
                    .items_center()
                    .justify_between()
                    .gap(px(8.))
                    .child(
                        div()
                            .text_size(crate::theme::fsz(11.5))
                            .font_weight(FontWeight::SEMIBOLD)
                            .text_color(t.c(t.t2))
                            .child(w.t("Serveurs visibles dans « Tous »", "Servers shown in \"All\"")),
                    )
                    .when(active_hidden_count > 0, |row| {
                        row.child(
                            div()
                                .id("home-catchup-filter-reset")
                                .cursor_pointer()
                                .text_size(crate::theme::fsz(11.5))
                                .font_weight(FontWeight::SEMIBOLD)
                                .text_color(t.c(t.accent_soft))
                                .on_click(cx.listener(|this, _, _, cx| {
                                    this.clear_catchup_hidden_servers();
                                    cx.notify();
                                }))
                                .child(w.t("Tout afficher", "Show all")),
                        )
                    }),
            );
        let mut chips = div().flex().items_center().flex_wrap().gap(px(6.));
        for (slug, name, _) in &all_servers {
            let shown = !hidden_set.contains(slug.as_str());
            let slug_toggle = slug.clone();
            chips = chips.child(
                div()
                    .id(SharedString::from(format!("home-catchup-vis-{slug}")))
                    .h(px(26.))
                    .px(px(9.))
                    .rounded_full()
                    .bg(if shown { t.ca(t.accent, 0x1F) } else { t.c(t.s2) })
                    .border_1()
                    .border_color(if shown { t.ca(t.accent, 0x66) } else { t.hairline() })
                    .cursor_pointer()
                    .flex()
                    .items_center()
                    .gap(px(5.))
                    .text_size(crate::theme::fsz(11.5))
                    .font_weight(if shown { FontWeight::SEMIBOLD } else { FontWeight::MEDIUM })
                    .text_color(if shown { t.c(t.t1) } else { t.c(t.t3) })
                    .on_click(cx.listener(move |this, _, _, cx| {
                        this.toggle_catchup_hidden_server(&slug_toggle);
                        cx.notify();
                    }))
                    .child(icon(
                        if shown { "check" } else { "eye-off" },
                        11.5,
                        if shown { t.c(t.accent_soft) } else { t.c(t.t3) },
                    ))
                    .child(name.clone()),
            );
        }
        bar = bar.child(chips);
        section = section.child(bar);
    }
    section.child(list_box).into_any_element()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn mk(slug: &str, ch: &str, unread: u32, mentions: u32, live: u32, muted: bool, at: u64) -> CatchupChannelItem {
        CatchupChannelItem {
            server_slug: slug.into(),
            server_name: slug.into(),
            server_icon: None,
            channel_id: ch.into(),
            text_channel_id: ch.into(),
            channel_name: ch.into(),
            channel_kind: if live > 0 { "voice".into() } else { "text".into() },
            unread,
            mentions,
            muted,
            last_message_id: Some(1),
            last_at: at,
            last_author: Some("Castella".into()),
            last_author_avatar: None,
            last_author_is_webhook: false,
            last_author_color: None,
            last_snippet: Some("On a refait la home".into()),
            last_media_kind: None,
            last_media_url: None,
            last_media_count: None,
            unread_authors: None,
            live_count: live,
            live_members: Vec::new(),
        }
    }

    #[test]
    fn catchup_filter_supports_server_and_unread_toggles() {
        let items = vec![
            mk("squad", "rooftop", 3, 0, 0, false, 1_700_000_000_000),
            mk("squad", "general", 0, 0, 0, false, 1_700_000_000_000),
            mk("nuts", "discussion", 0, 1, 0, false, 1_700_000_000_000),
            mk("hub", "lobby", 0, 0, 0, false, 1_700_000_000_000),
        ];

        assert_eq!(filter_catchup_items(&items, None, false, &HashSet::new()).len(), 4);
        let squad = filter_catchup_items(&items, Some("squad"), false, &HashSet::new());
        assert_eq!(squad.len(), 2);
        assert!(squad.iter().all(|i| i.server_slug == "squad"));

        let unread = filter_catchup_items(&items, None, true, &HashSet::new());
        let unread_ids: Vec<&str> = unread.iter().map(|i| i.channel_id.as_str()).collect();
        assert_eq!(unread_ids, vec!["rooftop", "discussion"]);

        let squad_unread = filter_catchup_items(&items, Some("squad"), true, &HashSet::new());
        assert_eq!(squad_unread.len(), 1);
        assert_eq!(squad_unread[0].channel_id, "rooftop");
    }

    #[test]
    fn catchup_filter_excludes_hidden_servers_from_all() {
        let items = vec![
            mk("hub", "general", 2, 0, 0, false, 200),
            mk("noisy", "spam", 5, 1, 0, false, 300),
            mk("friends", "chat", 0, 0, 0, false, 100),
        ];
        let hidden: HashSet<&str> = ["noisy"].into_iter().collect();
        let in_all = filter_catchup_items(&items, None, false, &hidden);
        let slugs: Vec<&str> = in_all.iter().map(|i| i.server_slug.as_str()).collect();
        assert_eq!(slugs, vec!["hub", "friends"]);

        // Selecting a hidden server explicitly still shows its updates
        let explicit = filter_catchup_items(&items, Some("noisy"), false, &hidden);
        assert_eq!(explicit.len(), 1);
        assert_eq!(explicit[0].channel_id, "spam");
    }

    #[test]
    fn catchup_sort_prioritizes_mentions_unread_live_recent_then_muted() {
        let mut items = vec![
            mk("squad", "muted", 0, 0, 0, true, 500),
            mk("squad", "read", 0, 0, 0, false, 400),
            mk("hub", "voice", 0, 0, 2, false, 100),
            mk("squad", "unread", 2, 0, 0, false, 200),
            mk("nuts", "ping", 1, 1, 0, false, 50),
        ];
        sort_catchup_items(&mut items);
        let ids: Vec<&str> = items.iter().map(|i| i.channel_id.as_str()).collect();
        assert_eq!(ids, vec!["ping", "unread", "voice", "read", "muted"]);
    }
}
