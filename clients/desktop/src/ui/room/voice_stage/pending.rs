//! Streams not watched yet: waiting, or live cards to join.
use super::*;
use crate::ui::pieces::badge::live_badge;
use crate::ui::pieces::button::{Kind, sign_button, text_button};

/// A stream asked for whose picture has not come yet: its waiting cell, or a thumbnail.
pub(in super::super) fn place_pending_stream(
    app: &RooftopApp,
    t: ThemeTokens,
    w: Words,
    big_peer: &Option<String>,
    cells: &mut Vec<(String, AnyElement)>,
    thumbs: &mut Vec<AnyElement>,
    peer_id: String,
    peer_name: String,
    pidx: usize,
    cx: &mut Context<RooftopApp>,
) {
    if big_peer.is_some() {
        thumbs.push(
            stream_thumb(format!("big-thumb-{peer_id}"), None, None, peer_name, t)
                .into_any_element(),
        );
        return;
    }
    let elapsed_secs = app
        .watching_since
        .get(&peer_id)
        .map(|at| at.elapsed().as_secs())
        .unwrap_or(0);
    let peer_has_lk_screen = app
        .live_peers
        .iter()
        .any(|p| p.id == peer_id && p.sharing_screen);
    let status_msg = if elapsed_secs < 8 {
        w.t("Connexion au stream…", "Connecting to stream…")
    } else if app.livekit_connected && !peer_has_lk_screen {
        w.t(
            "Flux indisponible ou en redémarrage…",
            "Stream unavailable or restarting…",
        )
    } else {
        w.t(
            "Connexion lente au stream…",
            "Stream is taking longer than expected…",
        )
    };
    let show_retry = elapsed_secs >= 8;
    let peer_retry = peer_id.clone();
    let peer_leave = peer_id.clone();
    let mut tile = div()
        .id(SharedString::from(format!("stage-video-loading-{pidx}")))
        .rounded(px(14.))
        .overflow_hidden()
        .bg(rgb(0x050507))
        .border_1()
        .border_color(t.hairline_strong())
        .relative()
        .flex()
        .flex_col()
        .items_center()
        .justify_center()
        .gap_3();
    tile = tile.size_full();

    let cell_key = format!("pending:{peer_id}");
    cells.push((
        cell_key,
        tile.child(
            div()
                .absolute()
                .top_2()
                .left_3()
                .max_w(px(320.))
                .px_2()
                .py_1()
                .rounded_full()
                .bg(rgba(0x0A0A0CCC))
                .border_1()
                .border_color(t.hairline_strong())
                .flex()
                .items_center()
                .gap(px(6.))
                .child(
                    live_badge(t),
                )
                .child(
                    div()
                        .min_w_0()
                        .truncate()
                        .text_size(crate::theme::fsz(11.5))
                        .font_weight(FontWeight::SEMIBOLD)
                        .text_color(rgb(0xFFFFFF))
                        .child(peer_name.clone()),
                ),
        )
        .child(icon("monitor", 28., t.c(t.t3)))
        .child(
            div()
                .flex()
                .flex_col()
                .items_center()
                .gap_1()
                .child(
                    div()
                        .text_size(crate::theme::fsz(14.))
                        .font_weight(FontWeight::SEMIBOLD)
                        .text_color(rgb(0xFFFFFF))
                        .child(peer_name),
                )
                .child(
                    div()
                        .text_size(crate::theme::fsz(12.))
                        .text_color(t.c(t.t3))
                        .child(status_msg),
                ),
        )
        .child(
            div()
                .flex()
                .items_center()
                .gap_2()
                .when(show_retry, |row| {
                    row.child(
                        text_button(SharedString::from(format!("stage-loading-retry-{pidx}")), Kind::Flat, w.t("Réessayer", "Retry"), t)
                            .rounded(px(7.))
                            .text_size(crate::theme::fsz(11.5))
                            .font_weight(FontWeight::BOLD)
                            .on_click(cx.listener(move |this, _, _, cx| {
                                this.retry_watch_stream(&peer_retry);
                                cx.notify();
                            })),
                    )
                })
                .child(
                    div()
                        .id(SharedString::from(format!("stage-loading-leave-{pidx}")))
                        .role(gpui::Role::Button)
                        .aria_label(w.t("Quitter", "Leave"))
                        .h(px(30.))
                        .px_3()
                        .rounded(px(7.))
                        .bg(t.btn_danger_bg())
                        .hover(|s| s.opacity(0.9))
                        .flex()
                        .items_center()
                        .gap_1()
                        .text_size(crate::theme::fsz(11.5))
                        .font_weight(FontWeight::BOLD)
                        .text_color(rgb(0xFFFFFF))
                        .cursor_pointer()
                        .on_click(cx.listener(move |this, _, _, cx| {
                            this.unwatch_stream(&peer_leave);
                            cx.notify();
                        }))
                        .child(w.t("Quitter", "Leave")),
                ),
        )
        .into_any_element(),
    ));
}

/// The streams one does not watch yet: a LIVE card each, or a thumbnail beside a stream put big.
pub(in super::super) fn place_live_cards(
    app: &RooftopApp,
    rc: &RoomCtx,
    unwatched_live: Vec<&SeatInfo>,
    cells: &mut Vec<(String, AnyElement)>,
    thumbs: &mut Vec<AnyElement>,
    cx: &mut Context<RooftopApp>,
) {
    let RoomCtx { t, w, big_peer, .. } = *rc;
    for (widx, st) in unwatched_live.iter().enumerate() {
        let st_id = st.id.clone();
        if big_peer.is_some() {
            thumbs.push(
                stream_thumb(
                    format!("big-thumb-{st_id}"),
                    None,
                    st.avatar.clone(),
                    st.name.clone(),
                    t,
                )
                .on_click(cx.listener(move |this, _, _, cx| {
                    this.watch_stream(&st_id);
                    cx.notify();
                }))
                .into_any_element(),
            );
            continue;
        }
        let st_has_audio = app
            .live_peers
            .iter()
            .any(|p| p.id == st.id && p.has_screen_audio);
        let n_viewers = app.viewers_for_stream(&st.id).len();
        let sub = match n_viewers {
            0 => w.t("Personne ne regarde", "Nobody watching").to_string(),
            1 => w.t("1 regarde", "1 watching").to_string(),
            n => format!("{n} {}", w.t("regardent", "watching")),
        };
        let st_id_card = st_id.clone();
        let card_key = format!("card:{}", st.id);
        cells.push((
            card_key,
            div()
                .id(SharedString::from(format!("stage-watch-preview-{widx}")))
                .relative()
                .size_full()
                .rounded(px(14.))
                .overflow_hidden()
                .bg(gpui::linear_gradient(
                    180.,
                    gpui::linear_color_stop(rgb(0x1F1B33), 0.0),
                    gpui::linear_color_stop(t.c(t.s1), 0.75),
                ))
                .border_1()
                .border_color(t.hairline_strong())
                .hover(|s| s.border_color(t.c(t.accent_soft)))
                .cursor_pointer()
                .on_click(cx.listener(move |this, _, _, cx| {
                    this.watch_stream(&st_id_card);
                    cx.notify();
                }))
                .flex()
                .flex_col()
                .items_center()
                .justify_center()
                .gap(px(9.))
                .child(
                    div()
                        .absolute()
                        .top(px(8.))
                        .left(px(8.))
                        .px(px(5.))
                        .py(px(3.))
                        .rounded(px(5.))
                        .bg(t.c(t.red))
                        .text_size(crate::theme::fsz(10.))
                        .font_weight(FontWeight::EXTRA_BOLD)
                        .text_color(rgb(0xFFFFFF))
                        .child("LIVE"),
                )
                .when(st_has_audio, |card| {
                    card.child(
                        div()
                            .absolute()
                            .top(px(8.))
                            .right(px(8.))
                            .px(px(7.))
                            .py(px(2.))
                            .rounded_full()
                            .bg(t.ca(t.s1, 0xCC))
                            .border_1()
                            .border_color(t.c(t.border))
                            .flex()
                            .items_center()
                            .gap(px(4.))
                            .text_size(crate::theme::fsz(10.5))
                            .font_weight(FontWeight::SEMIBOLD)
                            .text_color(t.c(t.t2))
                            .child(icon("volume-2", 11., t.c(t.t2)))
                            .child(w.t("Avec son", "With audio")),
                    )
                })
                .child(
                    div()
                        .w(px(56.))
                        .h(px(56.))
                        .rounded_full()
                        .overflow_hidden()
                        .bg(t.c(t.s3))
                        .border_3()
                        .border_color(t.ca(t.red, 0x8C))
                        .flex()
                        .items_center()
                        .justify_center()
                        .text_size(crate::theme::fsz(22.))
                        .font_weight(FontWeight::BOLD)
                        .text_color(t.c(t.t2))
                        .map(|e| match st.avatar.clone() {
                            Some(im) => e.child(img(im).size_full().rounded_full()),
                            None => e.child(
                                st.name.chars().take(1).collect::<String>().to_uppercase(),
                            ),
                        }),
                )
                .child(
                    div()
                        .max_w(gpui::relative(0.9))
                        .truncate()
                        .text_size(crate::theme::fsz(15.))
                        .font_weight(FontWeight::BOLD)
                        .text_color(t.c(t.t1))
                        .child(st.name.clone()),
                )
                .child(
                    div()
                        .text_size(crate::theme::fsz(12.5))
                        .text_color(t.c(t.t3))
                        .child(sub),
                )
                .child(
                    sign_button(SharedString::from(format!("stage-watch-btn-{widx}")), Kind::Primary, icon("eye", 14., rgb(0xFFFFFF)), w.t("Regarder", "Watch"), t)
                        .h(px(32.))
                        .px(px(14.))
                        .rounded(px(9.))
                        .transitions(motion::tr_btn)
                        .gap(px(6.))
                        .text_size(crate::theme::fsz(13.))
                        .on_click(cx.listener(move |this, _, _, cx| {
                            this.watch_stream(&st_id);
                            cx.notify();
                        })),
                )
                .into_any_element(),
        ));
    }
}

/// The streams asked for whose picture has not come yet, with the name of who shares.
pub(in super::super) fn stage_pending_streams(
    app: &RooftopApp,
    is_fullscreen_active: bool,
    seats_data: &[SeatInfo],
    watched_list: &Vec<&crate::video::DecodedVideoFrame>,
) -> Vec<(String, String)> {
    let mut pending_watched: Vec<(String, String)> = Vec::new();
    if !is_fullscreen_active {
        let mut pending_keys: Vec<&String> = app
            .watching_streams
            .iter()
            .filter(|k| {
                k.as_str() != "self"
                    && !app.stream_popouts.contains_key(k.as_str())
                    && app.me.as_deref() != Some(k.as_str())
                    && app.home_me.as_deref() != Some(k.as_str())
                    && stream_view::stream_cell(true, app.watched_videos.contains_key(k.as_str()))
                        == StreamCell::Connecting
            })
            .collect();
        pending_keys.sort();
        let slots_left = stream_view::MAX_WATCHED_STREAMS.saturating_sub(watched_list.len());
        for k in pending_keys.into_iter().take(slots_left) {
            let display_name = seats_data
                .iter()
                .find(|s| s.id == *k)
                .map(|s| s.name.clone())
                .or_else(|| {
                    app.live_peers
                        .iter()
                        .find(|p| p.id == *k)
                        .map(|p| p.name.clone())
                })
                .or_else(|| app.members.get(k).map(|m| m.name.clone()))
                .unwrap_or_else(|| if app.active_voice_is_home { app.home_person_name(k) } else { "?".to_string() });
            pending_watched.push((k.clone(), display_name));
        }
    }
    pending_watched
}
