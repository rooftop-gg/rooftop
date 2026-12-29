//! The top of the home screen: what is live now, or how to start.
use super::*;
use crate::ui::a11y::TipButton;
use crate::ui::pieces::button::{Kind, icon_button, on_fill, sign_button};

/// Zone 2A: Netflix / Clubhouse-inspired Cinematic Hero Live Card for the #1 active room.
pub(super) fn render_hero_live(
    app: &RooftopApp,
    room: &DiscoverRoom,
    friend_names: &HashSet<String>,
    t: ThemeTokens,
    w: Words,
    cx: &mut Context<RooftopApp>,
) -> AnyElement {
    let rid_join = room.id.clone();
    let rid_read = room.id.clone();
    let rid_fav = room.id.clone();
    let rid_cfg = room.id.clone();
    let pinned = room.pinned;
    let can_manage = app
        .channels
        .iter()
        .find(|c| c.id == room.id)
        .is_some_and(|c| app.can_manage_room(c) || app.may_delete_room(c));
    let in_this = room.in_this_room;
    let has_stream = room.has_stream;
    let count = room.active_members.len();
    let friends_here = room
        .active_members
        .iter()
        .filter(|(n, _)| friend_names.contains(&n.to_lowercase()))
        .count();

    let accent_hex = if has_stream { t.red } else { t.green };
    let badge_txt = if has_stream {
        w.t("STREAM EN DIRECT", "LIVE STREAM")
    } else {
        w.t("EN DIRECT", "LIVE NOW")
    };
    let count_txt = if app.store.lang == crate::i18n::Lang::En {
        format!("{count} in voice")
    } else {
        format!("{count} en vocal")
    };

    let speaker_names: Vec<String> = room.active_members.iter().map(|(n, _)| n.clone()).collect();
    let who_sentence = if speaker_names.is_empty() {
        w.t("Salon actif maintenant", "Active room right now").to_string()
    } else if speaker_names.len() <= 4 {
        names_list(&speaker_names, w)
    } else {
        let head = names_list(&speaker_names[..3], w);
        let more = speaker_names.len() - 3;
        format!("{head} +{more}")
    };

    let mut faces = div().flex().items_center();
    for (i, (name, avatar)) in room.active_members.iter().take(6).enumerate() {
        let mut fc = room_avatar_circle(app, name, avatar.as_deref(), 42., t.s1, t);
        if i > 0 {
            fc = fc.ml(px(-10.));
        }
        faces = faces.child(fc);
    }
    if count > 6 {
        faces = faces.child(
            div()
                .ml(px(-10.))
                .w(px(42.))
                .h(px(42.))
                .rounded_full()
                .bg(t.c(t.s3))
                .border_2()
                .border_color(t.c(t.s1))
                .flex()
                .items_center()
                .justify_center()
                .text_size(crate::theme::fsz(12.))
                .font_weight(FontWeight::BOLD)
                .text_color(t.c(t.t2))
                .child(format!("+{}", count - 6)),
        );
    }

    div()
        .id("home-hero-live")
        .role(gpui::Role::Group)
        .aria_label(room.name.clone())
        .relative()
        .w_full()
        .p(px(24.))
        .rounded(px(20.))
        .bg(gpui::linear_gradient(
            135.,
            gpui::linear_color_stop(t.c(crate::ui::chrome::blend_hex(t.s1, accent_hex, 0.14)), 0.0),
            gpui::linear_color_stop(t.c(t.s1), 0.72),
        ))
        .border_1()
        .border_color(t.ca(accent_hex, 0x55))
        .hover(|s| s.border_color(t.ca(accent_hex, 0x88)))
        .transitions(motion::tr_btn)
        .cursor_pointer()
        .on_click(cx.listener(move |this, _, _, cx| {
            this.peek_room(&rid_read);
            cx.notify();
        }))
        .flex()
        .flex_col()
        .gap(px(16.))
        // Top metadata pills
        .child(
            div()
                .flex()
                .items_center()
                .flex_wrap()
                .gap(px(8.))
                .child(
                    div()
                        .px(px(9.))
                        .py(px(3.))
                        .rounded_full()
                        .bg(t.ca(accent_hex, 0x2A))
                        .border_1()
                        .border_color(t.ca(accent_hex, 0x66))
                        .flex()
                        .items_center()
                        .gap(px(6.))
                        .child(div().w(px(6.)).h(px(6.)).rounded_full().bg(t.c(accent_hex)))
                        .child(
                            div()
                                .text_size(crate::theme::fsz(10.5))
                                .font_weight(FontWeight::BOLD)
                                .text_color(if has_stream { t.c(t.red_hi) } else { t.c(t.green) })
                                .child(badge_txt),
                        ),
                )
                .child(
                    div()
                        .px(px(9.))
                        .py(px(3.))
                        .rounded_full()
                        .bg(t.ca(t.s0, 0x80))
                        .border_1()
                        .border_color(t.hairline())
                        .text_size(crate::theme::fsz(11.5))
                        .font_weight(FontWeight::SEMIBOLD)
                        .text_color(t.c(t.t2))
                        .child(count_txt),
                )
                .when(friends_here > 0, |row| {
                    row.child(
                        div()
                            .px(px(9.))
                            .py(px(3.))
                            .rounded_full()
                            .bg(t.ca(t.accent, 0x22))
                            .border_1()
                            .border_color(t.ca(t.accent, 0x55))
                            .text_size(crate::theme::fsz(11.5))
                            .font_weight(FontWeight::SEMIBOLD)
                            .text_color(t.c(t.accent_soft))
                            .child(if app.store.lang == crate::i18n::Lang::En {
                                if friends_here == 1 { "1 friend inside".to_string() } else { format!("{friends_here} friends inside") }
                            } else if friends_here == 1 {
                                "1 ami dedans".to_string()
                            } else {
                                format!("{friends_here} amis dedans")
                            }),
                    )
                })
                .when(app.room_mention_count(&room.id) > 0, |row| {
                    let n = app.room_mention_count(&room.id);
                    row.child(
                        div()
                            .px(px(8.))
                            .py(px(2.))
                            .rounded_full()
                            .bg(t.c(t.red))
                            .text_size(crate::theme::fsz(11.))
                            .font_weight(FontWeight::BOLD)
                            .text_color(rgb(0xFFFFFF))
                            .child(if n > 99 { "@99+".to_string() } else { format!("@{n}") }),
                    )
                }),
        )
        // Main editorial identity: rounded-square room cover + title + description/topic
        .child(
            div()
                .flex()
                .items_center()
                .gap(px(16.))
                .child(render_room_cover(app, room, 56., 14., true, t))
                .child(
                    div()
                        .flex_1()
                        .min_w_0()
                        .flex()
                        .flex_col()
                        .gap(px(4.))
                        .child(
                            div()
                                .min_w_0()
                                .flex()
                                .items_center()
                                .gap(px(8.))
                                .child(
                                    div()
                                        .min_w_0()
                                        .text_size(crate::theme::fsz(24.))
                                        .font_weight(FontWeight::BOLD)
                                        .text_color(t.c(t.t1))
                                        .truncate()
                                        .child(room.name.clone()),
                                )
                                .when(room.closed == Some(true), |el| {
                                    el.child(
                                        div()
                                            .flex_shrink_0()
                                            .flex()
                                            .items_center()
                                            .gap(px(4.))
                                            .px(px(8.))
                                            .py(px(3.))
                                            .rounded_full()
                                            .bg(t.ca(t.accent, 0x1E))
                                            .border_1()
                                            .border_color(t.ca(t.accent, 0x45))
                                            .child(icon("lock", 11., t.c(t.accent_soft)))
                                            .child(
                                                div()
                                                    .text_size(crate::theme::fsz(11.))
                                                    .font_weight(FontWeight::SEMIBOLD)
                                                    .text_color(t.c(t.accent_soft))
                                                    .child(w.t("Privé", "Private")),
                                            ),
                                    )
                                }),
                        )
                        .child(
                            div()
                                .text_size(crate::theme::fsz(13.5))
                                .text_color(if room.topic.is_some() { t.c(t.t2) } else { t.c(t.t3) })
                                .truncate()
                                .child(
                                    room.topic
                                        .clone()
                                        .unwrap_or_else(|| {
                                            if room.closed == Some(true) {
                                                w.t("Salon privé", "Private room").to_string()
                                            } else {
                                                w.t("Salon vocal ouvert", "Open voice room").to_string()
                                            }
                                        }),
                                ),
                        ),
                )
                .child(
                    icon_button("home-hero-fav", 30., icon("star", 15., if pinned { t.c(t.amber) } else { t.c(t.t3) }), if pinned { t.ca(t.amber, 0x36) } else { t.c(t.s2) })
                        .relative()
                        .flex_shrink_0()
                        .rounded(px(8.))
                        .bg(if pinned { t.ca(t.amber, 0x24) } else { gpui::rgba(0) })
                        .border_1()
                        .border_color(if pinned { t.ca(t.amber, 0x66) } else { gpui::rgba(0) })
                        .tip_button(
                            if pinned {
                                w.t("Retirer des favoris", "Remove from favorites")
                            } else {
                                w.t("Ajouter aux favoris", "Add to favorites")
                            },
                            t,
                        )
                        .on_click(cx.listener(move |this, _, _, cx| {
                            cx.stop_propagation();
                            this.toggle_room_pin(&rid_fav);
                            cx.notify();
                        })),
                )
                .when(can_manage, |row| {
                    row.child(
                        icon_button("home-hero-more", 30., icon("more", 16., t.c(t.t2)), t.c(t.s2))
                            .flex_shrink_0()
                            .rounded(px(8.))
                            .tip_button(w.t("Réglages du salon", "Room settings"), t)
                            .on_click(cx.listener(move |this, _, _, cx| {
                                cx.stop_propagation();
                                this.open_room_settings(&rid_cfg, cx);
                            })),
                    )
                }),
        )
        // Bottom row: speaker cluster + single crisp primary CTA (clicking card opens/peeks room)
        .child(
            div()
                .flex()
                .items_center()
                .justify_between()
                .flex_wrap()
                .gap(px(14.))
                .child(
                    div()
                        .flex()
                        .items_center()
                        .gap(px(12.))
                        .child(faces)
                        .child(
                            div()
                                .text_size(crate::theme::fsz(13.))
                                .font_weight(FontWeight::MEDIUM)
                                .text_color(t.c(t.t2))
                                .child(who_sentence),
                        ),
                )
                .child(
                    div()
                        .id("home-hero-join")
                        .role(gpui::Role::Button)
                        .aria_label(format!("{} {}", if in_this { w.t("Revenir", "Return") } else { w.t("Rejoindre", "Join") }, room.name))
                        .h(px(38.))
                        .px(px(18.))
                        .rounded(px(10.))
                        .bg(t.c(t.green))
                        .hover(|s| s.opacity(0.92))
                        .transitions(motion::tr_btn)
                        .cursor_pointer()
                        .flex()
                        .items_center()
                        .gap(px(7.))
                        .text_size(crate::theme::fsz(13.5))
                        .font_weight(FontWeight::BOLD)
                        .text_color(rgb(0x06160C))
                        .on_click(cx.listener(move |this, _, _, cx| {
                            cx.stop_propagation();
                            if in_this {
                                this.open_active_voice_room();
                            } else {
                                this.request_join_voice(&rid_join);
                            }
                            cx.notify();
                        }))
                        .child(icon(if in_this { "arrow-right" } else { "audio-lines" }, 15., rgb(0x06160C)))
                        .child(if in_this {
                            w.t("Revenir", "Return")
                        } else {
                            w.t("Rejoindre", "Join")
                        }),
                ),
        )
        .into_any_element()
}

/// Zone 2C: Focused single-action Hero card when a signed-in user has zero friends yet.
/// Works on every server (including the Hub where regular members cannot create channels)
/// by opening or creating a private voice room in one click and copying its Web invite link.
pub(super) fn render_hero_zero_friend_voice(
    app: &RooftopApp,
    t: ThemeTokens,
    w: Words,
    cx: &mut Context<RooftopApp>,
) -> AnyElement {
    let busy = app.space_creating;
    let cta_label = if busy {
        w.t("Création…", "Creating…")
    } else {
        w.t("Invite un ami en vocal", "Invite a friend to voice")
    };
    let mut actions = div()
        .pt_1()
        .flex()
        .items_center()
        .flex_wrap()
        .gap(px(8.))
        .child(
            sign_button(
                "home-zero-friend-voice",
                Kind::Primary,
                icon("audio-lines", 14., on_fill()),
                cta_label,
                t,
            )
            .h(px(36.))
            .px(px(15.))
            .rounded(px(999.))
            .gap(px(7.))
            .text_size(crate::theme::fsz(13.))
            .when(busy, |el| el.opacity(0.65))
            .on_click(cx.listener(|this, _, _, cx| {
                if this.space_creating {
                    return;
                }
                this.send_telemetry("ux_feed_action", "zero_friend_voice".to_string());
                this.launch_quick_voice_room(false, false, cx);
            })),
        )
        .child(
            sign_button(
                "home-zero-friend-server",
                Kind::Soft,
                icon("globe", 13., t.c(t.t1)),
                w.t("Rejoindre ou créer un serveur", "Join or create a server"),
                t,
            )
            .h(px(36.))
            .px(px(14.))
            .rounded(px(999.))
            .gap(px(6.))
            .text_size(crate::theme::fsz(12.5))
            .on_click(cx.listener(|this, _, _, cx| {
                this.send_telemetry("ux_feed_action", "zero_friend_server".to_string());
                this.open_add_space_modal(cx);
            })),
        );

    if app.can_create_room() {
        actions = actions.child(
            sign_button(
                "home-starter-custom",
                Kind::Soft,
                icon("plus", 13., t.c(t.t1)),
                w.t("Nom personnalisé…", "Custom name…"),
                t,
            )
            .h(px(36.))
            .px(px(14.))
            .rounded(px(999.))
            .gap(px(6.))
            .text_size(crate::theme::fsz(12.5))
            .on_click(cx.listener(|this, _, _, cx| {
                this.open_create_room(cx);
            })),
        );
    }

    div()
        .id("home-hero-launch")
        .relative()
        .w_full()
        .p(px(24.))
        .rounded(px(20.))
        .bg(gpui::linear_gradient(
            135.,
            gpui::linear_color_stop(
                t.c(crate::ui::chrome::blend_hex(t.s1, t.accent, 0.14)),
                0.0,
            ),
            gpui::linear_color_stop(t.c(t.s1), 0.75),
        ))
        .border_1()
        .border_color(t.ca(t.accent, 0x4C))
        .flex()
        .flex_col()
        .gap(px(12.))
        .child(
            div()
                .text_size(crate::theme::fsz(24.))
                .font_weight(FontWeight::BOLD)
                .text_color(t.c(t.t1))
                .child(w.t("Invite un ami en vocal", "Invite a friend to voice")),
        )
        .child(
            div()
                .text_size(crate::theme::fsz(13.5))
                .text_color(t.c(t.t2))
                .child(w.t(
                    "Un clic ouvre un salon privé en vocal et copie le lien d'invitation Web.",
                    "One click opens a private voice room and copies the Web invite link.",
                )),
        )
        .child(actions)
        .into_any_element()
}

/// Zone 2B: Quick-Launch Studio Hero Card when nobody is live yet.
/// When online friends are available and the user isn't in voice, explicitly proposes launching a room with them!
pub(super) fn render_hero_launch(
    app: &RooftopApp,
    avail_friends: &[&FriendPerson],
    t: ThemeTokens,
    w: Words,
    cx: &mut Context<RooftopApp>,
) -> AnyElement {
    let syncing = !app.home_synced && app.audit_scene.is_none();
    let starters: [(&'static str, &'static str, &'static str); 4] = [
        ("Chill", "Chill", "Discussion détendue"),
        ("Gaming", "Gaming", "On lance une game"),
        ("Watch party", "Watch party", "Partage d'écran en direct"),
        ("Build", "Build", "Session focus & code"),
    ];

    let mut chips = div().flex().items_center().flex_wrap().gap(px(8.));

    // If online friends are available, offer 1-click direct DM call pills FIRST!
    for f in avail_friends.iter().take(3) {
        let fid = f.id.clone();
        let fname = super::super::friend_shown_name(f).to_string();
        let av = app.resolve_avatar(f.avatar.as_deref(), true, &fname);
        let lbl = if app.store.lang == crate::i18n::Lang::En {
            format!("Call {fname}")
        } else {
            format!("Appeler {fname}")
        };
        chips = chips.child(
            div()
                .id(SharedString::from(format!("home-launch-friend-{}", f.id)))
                .h(px(34.))
                .pl(px(5.))
                .pr(px(13.))
                .rounded(px(999.))
                .bg(t.ca(t.green, 0x20))
                .border_1()
                .border_color(t.ca(t.green, 0x66))
                .hover(|s| s.bg(t.ca(t.green, 0x34)))
                .transitions(motion::tr_btn)
                .cursor_pointer()
                .flex()
                .items_center()
                .gap(px(7.))
                .text_size(crate::theme::fsz(12.5))
                .font_weight(FontWeight::SEMIBOLD)
                .text_color(t.c(t.t1))
                .on_click(cx.listener(move |this, _, _, cx| {
                    this.start_dm_call(&fid);
                    cx.notify();
                }))
                .child(render_avatar(av, 24., app.presence_for_friend(f).status, false, false, t.c(t.s1), t))
                .child(icon("phone", 12., t.c(t.green)))
                .child(lbl),
        );
    }

    // Only whoever may make a room sees the ways to make one (20 Dec. 2026); a friend's call stays for everyone.
    let can_create = app.can_create_room();
    let starters: &[_] = if can_create { &starters } else { &[] };
    for (idx, (fr_name, en_name, topic)) in starters.iter().enumerate() {
        let name = if app.store.lang == crate::i18n::Lang::En { *en_name } else { *fr_name };
        let topic_str = *topic;
        chips = chips.child(
            div()
                .id(SharedString::from(format!("home-starter-{idx}")))
                .h(px(34.))
                .px(px(13.))
                .rounded(px(999.))
                .bg(t.btn_soft_bg())
                .border_1()
                .border_color(t.hairline_strong())
                .hover(|s| s.bg(t.ca(t.accent, 0x26)).border_color(t.ca(t.accent, 0x77)))
                .transitions(motion::tr_btn)
                .cursor_pointer()
                .flex()
                .items_center()
                .gap(px(6.))
                .text_size(crate::theme::fsz(12.5))
                .font_weight(FontWeight::SEMIBOLD)
                .text_color(t.c(t.t1))
                .on_click(cx.listener(move |this, _, _, cx| {
                    this.create_quick_room(name, Some(topic_str), cx);
                }))
                .child(icon("audio-lines", 13., t.c(t.accent_soft)))
                .child(name),
        );
    }

    if can_create {
        chips = chips.child(
            div()
                .id("home-starter-custom")
                .relative()
                .h(px(34.))
                .px(px(13.))
                .rounded(px(999.))
                .bg(t.c(t.accent))
                .hover(|s| s.opacity(0.92))
                .transitions(motion::tr_btn)
                .cursor_pointer()
                .flex()
                .items_center()
                .gap(px(6.))
                .text_size(crate::theme::fsz(12.5))
                .font_weight(FontWeight::SEMIBOLD)
                .text_color(rgb(0xFFFFFF))
                .on_click(cx.listener(|this, _, _, cx| {
                    this.open_create_room(cx);
                }))
                .child(icon("plus", 13., rgb(0xFFFFFF)))
                .child(w.t("Nom personnalisé…", "Custom name…")),
        );
    }

    let avail_names: Vec<String> = avail_friends
        .iter()
        .take(3)
        .map(|f| super::super::friend_shown_name(f).to_string())
        .collect();
    let heading = if syncing {
        w.t("Connexion aux salons…", "Connecting to rooms…").to_string()
    } else if !can_create {
        let who = names_list(&avail_names, w);
        match (app.store.lang == crate::i18n::Lang::En, avail_friends.len() == 1) {
            (true, true) => format!("{who} is online"),
            (true, false) => format!("{who} are online"),
            (false, true) => format!("{who} est dispo"),
            (false, false) => format!("{who} sont dispo"),
        }
    } else if avail_friends.len() == 1 {
        if app.store.lang == crate::i18n::Lang::En {
            format!("{} is online · Start a room", avail_names[0])
        } else {
            format!("{} est dispo · Lance un salon", avail_names[0])
        }
    } else if !avail_friends.is_empty() {
        let who = names_list(&avail_names, w);
        if app.store.lang == crate::i18n::Lang::En {
            format!("{who} are online · Start a room")
        } else {
            format!("{who} sont dispo · Lance un salon")
        }
    } else {
        w.t("Lance un salon en un clic", "Start a room in one click").to_string()
    };

    let sub = if syncing {
        w.t("Tes amis et les salons actifs arrivent.", "Your friends and live rooms are loading.").to_string()
    } else if !can_create {
        w.t(
            "Personne en vocal pour le moment. Appelle un ami pour lancer la conversation.",
            "Quiet right now. Call a friend to get talking.",
        ).to_string()
    } else if !avail_friends.is_empty() {
        w.t(
            "Tes amis sont en ligne mais personne n'est encore en vocal. Ouvre un salon en un clic pour les rassembler.",
            "Your friends are online and free. Open a room in one click to hang out.",
        ).to_string()
    } else {
        w.t(
            "Personne en vocal pour le moment. Choisis une ambiance ou ouvre un salon pour tes amis.",
            "Quiet right now. Pick a vibe or open a room for your friends.",
        ).to_string()
    };

    div()
        .id("home-hero-launch")
        .relative()
        .w_full()
        .p(px(24.))
        .rounded(px(20.))
        .bg(gpui::linear_gradient(
            135.,
            gpui::linear_color_stop(
                t.c(crate::ui::chrome::blend_hex(
                    t.s1,
                    if !avail_friends.is_empty() && !syncing { t.green } else { t.accent },
                    0.12,
                )),
                0.0,
            ),
            gpui::linear_color_stop(t.c(t.s1), 0.75),
        ))
        .border_1()
        .border_color(if !avail_friends.is_empty() && !syncing { t.ca(t.green, 0x4C) } else { t.ca(t.accent, 0x44) })
        .flex()
        .flex_col()
        .gap(px(12.))
        .child(
            div()
                .text_size(crate::theme::fsz(24.))
                .font_weight(FontWeight::BOLD)
                .text_color(t.c(t.t1))
                .child(heading),
        )
        .child(
            div()
                .text_size(crate::theme::fsz(13.5))
                .text_color(t.c(t.t2))
                .child(sub),
        )
        .when(!syncing, |el| el.child(div().pt_1().child(chips)))
        .into_any_element()
}
