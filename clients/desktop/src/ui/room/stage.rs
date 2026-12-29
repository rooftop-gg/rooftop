//! A room's stage seen from outside: peeking in, stream thumbnails, the lobby's welcome guide.
use super::*;
use crate::ui::pieces::button::{Kind, text_button};
use crate::ui::pieces::badge::part_title;

/// A small stream under the one put big: its picture when watched, else the streamer's face.
pub(super) fn stream_thumb(
    id: String,
    picture: Option<Arc<RenderImage>>,
    face: Option<Arc<RenderImage>>,
    name: String,
    t: ThemeTokens,
) -> gpui::Stateful<gpui::Div> {
    let initial: String = name.chars().take(1).collect::<String>().to_uppercase();
    div()
        .id(SharedString::from(id))
        .relative()
        .flex_shrink_0()
        .w(px(136.))
        .h_full()
        .rounded(px(10.))
        .overflow_hidden()
        .bg(rgb(0x050507))
        .border_1()
        .border_color(t.hairline_strong())
        .hover(|s| s.border_color(t.c(t.accent_soft)))
        .cursor_pointer()
        .flex()
        .items_center()
        .justify_center()
        .map(|d| match (picture, face) {
            (Some(im), _) => d.child(img(im).size_full().object_fit(ObjectFit::Cover)),
            (None, Some(im)) => d.child(
                div()
                    .w(px(30.))
                    .h(px(30.))
                    .rounded_full()
                    .overflow_hidden()
                    .child(img(im).size_full().rounded_full()),
            ),
            (None, None) => d.child(
                div()
                    .text_size(crate::theme::fsz(14.))
                    .font_weight(FontWeight::BOLD)
                    .text_color(t.c(t.t2))
                    .child(initial),
            ),
        })
        .child(
            div()
                .absolute()
                .top(px(5.))
                .left(px(5.))
                .max_w(px(124.))
                .flex()
                .items_center()
                .gap(px(4.))
                .child(
                    div()
                        .flex_shrink_0()
                        .px(px(4.))
                        .py(px(2.5))
                        .rounded(px(4.))
                        .bg(t.c(t.red))
                        .text_size(crate::theme::fsz(8.5))
                        .font_weight(FontWeight::EXTRA_BOLD)
                        .text_color(rgb(0xFFFFFF))
                        .child("LIVE"),
                )
                .child(
                    div()
                        .min_w_0()
                        .px(px(5.))
                        .py(px(2.))
                        .rounded(px(5.))
                        .bg(rgba(0x0000009E))
                        .truncate()
                        .text_size(crate::theme::fsz(10.5))
                        .font_weight(FontWeight::BOLD)
                        .text_color(rgb(0xFFFFFF))
                        .child(name),
                ),
        )
}

/// The voice side of a room read from outside: who is in its voice, or « Vocal express » when
/// nobody is, and the button to enter.
#[allow(clippy::too_many_arguments)]
pub(super) fn render_peek_stage(
    app: &RooftopApp,
    room_id: &str,
    stacked: bool,
    min_w: f32,
    muted: bool,
    deafened: bool,
    head: Option<AnyElement>,
    playing: Option<AnyElement>,
    playing_fills: bool,
    t: ThemeTokens,
    w: Words,
    cx: &mut Context<RooftopApp>,
) -> gpui::Div {
    let mut occupants: Vec<_> = app
        .members
        .values()
        .filter(|m| m.voice.as_ref().map(|v| v.channel.as_str()) == Some(room_id))
        .cloned()
        .collect();
    occupants.sort_by(|a, b| {
        a.name.to_lowercase().cmp(&b.name.to_lowercase()).then_with(|| a.id.cmp(&b.id))
    });
    let rid = room_id.to_string();

    let round_btn = |id: &'static str, on: bool, ico_on: &'static str, ico_off: &'static str| {
        div()
            .id(id)
            .w(px(34.))
            .h(px(34.))
            .rounded(px(9.))
            .bg(if on { gpui::Background::from(t.ca(t.red, 0x26)) } else { t.btn_soft_bg() })
            .border_1()
            .border_color(if on { t.ca(t.red, 0x66) } else { t.hairline_strong() })
            .flex()
            .items_center()
            .justify_center()
            .cursor_pointer()
            .hover(|s| s.opacity(0.88))
            .child(icon(if on { ico_on } else { ico_off }, 15., if on { t.c(t.red_hi) } else { t.c(t.t2) }))
    };

    let middle = if occupants.is_empty() {
        div()
            .max_w(px(360.))
            .flex()
            .flex_col()
            .items_center()
            .gap_2()
            .child(icon("audio-lines", 22., t.c(t.accent_soft)))
            .child(
                div()
                    .text_size(crate::theme::fsz(15.))
                    .font_weight(FontWeight::SEMIBOLD)
                    .text_color(t.c(t.t1))
                    .child(w.t("Vocal express", "Quick voice")),
            )
            .child(
                div()
                    .text_size(crate::theme::fsz(12.5))
                    .text_color(t.c(t.t3))
                    .text_center()
                    .child(w.t(
                        "Personne en vocal ici. Entre, puis invite tes amis : ils te rejoignent en un clic.",
                        "Nobody in voice here. Step in, then invite your friends: they join in one click.",
                    )),
            )
            .when(app.can_create_room(), |el| {
                el.child(
                    text_button("peek-quick-voice", Kind::Soft, w.t("+ Lancer un vocal", "+ Start a voice call"), t)
                        .mt_1()
                        .px(px(12.))
                        .rounded(px(9.))
                        .text_size(crate::theme::fsz(12.5))
                        .on_click(cx.listener(|this, _, _, cx| this.open_create_room(cx))),
                )
            })
    } else {
        let mut tiles = div().flex().flex_wrap().justify_center().gap_3().max_w(px(520.));
        for m in occupants.iter().take(12) {
            let av = app.resolve_avatar(m.avatar.as_deref(), false, &m.name);
            let is_me = app.me.as_deref() == Some(m.id.as_str());
            let speaking = app.is_speaking(&m.id, is_me);
            let m_muted = m.voice.as_ref().is_some_and(|v| v.muted);
            tiles = tiles.child(
                div()
                    .w(px(84.))
                    .flex()
                    .flex_col()
                    .items_center()
                    .gap(px(6.))
                    .child(
                        div()
                            .relative()
                            .w(px(56.))
                            .h(px(56.))
                            .rounded_full()
                            .overflow_hidden()
                            .bg(t.c(t.s3))
                            .border_2()
                            .border_color(if speaking { t.c(t.green) } else { t.hairline() })
                            .when_some(av, |el, im| el.child(img(im).size_full().rounded_full())),
                    )
                    .child(
                        div()
                            .flex()
                            .items_center()
                            .gap(px(4.))
                            .max_w_full()
                            .child(
                                div()
                                    .truncate()
                                    .text_size(crate::theme::fsz(12.5))
                                    .font_weight(FontWeight::MEDIUM)
                                    .text_color(t.c(t.t1))
                                    .child(m.name.clone()),
                            )
                            .when(m_muted, |r| r.child(icon("mic-off", 11., t.c(t.red_hi)))),
                    ),
            );
        }
        if occupants.len() > 12 {
            tiles = tiles.child(
                part_title(format!("+{}", occupants.len() - 12), t)
                    .w(px(56.))
                    .h(px(56.))
                    .rounded_full()
                    .bg(t.c(t.s2))
                    .flex()
                    .items_center()
                    .justify_center(),
            );
        }
        div()
            .flex()
            .flex_col()
            .items_center()
            .gap_3()
            .child(tiles)
    };

    let enter = div()
        .id("peek-join-voice-cta")
        .role(gpui::Role::Button)
        .aria_label(w.t("Rejoindre", "Join"))
        .h(px(42.))
        .px_5()
        .rounded(px(12.))
        .bg(t.c(t.green))
        .hover(|s| s.opacity(0.92))
        .transitions(motion::tr_btn)
        .flex()
        .items_center()
        .justify_center()
        .gap(px(8.))
        .text_size(crate::theme::fsz(14.))
        .font_weight(FontWeight::BOLD)
        .text_color(rgb(0xFFFFFF))
        .cursor_pointer()
        .on_click(cx.listener(move |this, _, _, cx| {
            this.request_join_voice(&rid);
            cx.notify();
        }))
        .child(icon("audio-lines", 16., rgb(0xFFFFFF)))
        .child(w.t("Rejoindre", "Join"));

    // Under « Rejoindre »: the call it leaves, and who stays there (no « Es-tu sûr ? »).
    let leaving = app.voice_spot().map(|spot| {
        let mates = app.voice_mates();
        let names: Vec<String> = mates.iter().map(|m| m.name.clone()).collect();
        let who = names_list(&names, w);
        let faces: Vec<_> = mates
            .iter()
            .take(3)
            .map(|m| app.resolve_avatar(m.avatar.as_deref(), false, &m.name))
            .collect();
        div()
            .flex()
            .items_center()
            .gap(px(8.))
            .when(!faces.is_empty(), |row| {
                row.child(div().flex().children(faces.into_iter().enumerate().map(|(i, av)| {
                    div()
                        .w(px(22.))
                        .h(px(22.))
                        .when(i > 0, |d| d.ml(px(-7.)))
                        .rounded_full()
                        .overflow_hidden()
                        .bg(t.c(t.s3))
                        .border_2()
                        .border_color(t.c(t.s1))
                        .when_some(av, |el, im| el.child(img(im).size_full().rounded_full()))
                })))
            })
            .child(
                div()
                    .flex()
                    .flex_col()
                    .text_size(crate::theme::fsz(12.))
                    .text_color(t.c(t.t3))
                    .child(
                        div()
                            .flex()
                            .gap(px(4.))
                            .child(w.t("Tu quittes", "You leave"))
                            .child(
                                div()
                                    .font_weight(FontWeight::SEMIBOLD)
                                    .text_color(t.c(t.green))
                                    .child(spot.label.clone()),
                            )
                            .when(names.is_empty(), |d| d.child(w.t(", où tu es seul", ", where you are alone"))),
                    )
                    .when(!names.is_empty(), |d| {
                        d.child(format!(
                            "{who} {}",
                            if names.len() > 1 {
                                w.t("y restent", "stay there")
                            } else {
                                w.t("y reste", "stays there")
                            }
                        ))
                    }),
            )
    });
    let leaving = leaving.filter(|_| app.server_voice_here() != Some(room_id));

    let is_universal_lobby = app.is_viewing_universal_lobby();

    // The room's head at the top of the card (`room_head`), what plays in the room, then who is there and the way in.
    // A video takes the room it needs and the people sit under it; a Watch / Radio card stays a band under the head.
    let playing = playing.map(|el| {
        div()
            .w_full()
            .px_3()
            .pt_2()
            .when(playing_fills, |d| d.flex_1().min_h(px(220.)).flex().flex_col())
            .when(!playing_fills, |d| d.flex_shrink_0().flex().justify_center())
            .child(el)
    });
    let body = div()
        .when(!playing_fills, |d| d.flex_1().min_h_0())
        .when(playing_fills, |d| d.flex_shrink_0())
        .w_full()
        .p_4()
        .flex()
        .flex_col()
        .items_center()
        .justify_center()
        .gap_5()
        .child(middle)
        .child(
            div()
                .flex()
                .flex_col()
                .items_center()
                .gap_2()
                .child(
                    div()
                        .flex()
                        .items_center()
                        .gap_2()
                        .child(enter)
                        .child(round_btn("peek-pre-mic", muted, "mic-off", "mic").on_click(cx.listener(
                            |this, _, _, cx| {
                                this.toggle_mute();
                                cx.notify();
                            },
                        )))
                        .child(round_btn("peek-pre-deaf", deafened, "headphone-off", "headphones").on_click(
                            cx.listener(|this, _, _, cx| {
                                this.toggle_deafen();
                                cx.notify();
                            }),
                        )),
                )
                .when(is_universal_lobby, |d| {
                    d.child(
                        div()
                            .max_w(px(360.))
                            .text_center()
                            .text_size(crate::theme::fsz(12.))
                            .text_color(t.c(t.t3))
                            .child(w.t(
                                "Tu es en mode aperçu — ton micro est coupé tant que tu ne rejoins pas.",
                                "Preview mode — your mic stays off until you join.",
                            )),
                    )
                }),
        )
        .children(leaving);
    let flush_peek = !stacked;
    div()
        .when(stacked, |d| d.w_full().flex_shrink_0().pb_2())
        .when(!stacked, |d| d.flex_1().min_w(px(min_w)).h_full())
        .rounded(if flush_peek { px(0.) } else { px(14.) })
        .bg(if flush_peek {
            t.shell_chat_bg()
        } else {
            t.shell_panel_bg(t.s1)
        })
        .when(!flush_peek, |el| el.border_1().border_color(t.hairline()))
        .flex()
        .flex_col()
        .overflow_hidden()
        .children(head)
        .when(is_universal_lobby, |d| d.child(render_lobby_welcome_guide(app, t, w, cx)))
        .children(playing)
        .child(body)
}

/// Single collapsible Welcome Guide card rendered at the top of the permanent `#Lobby` Stage.
pub(super) fn render_lobby_welcome_guide(
    app: &RooftopApp,
    t: ThemeTokens,
    w: Words,
    cx: &mut Context<RooftopApp>,
) -> AnyElement {
    if app.store.lobby_guide_collapsed {
        return div()
            .w_full()
            .px_3()
            .pt_2()
            .flex_shrink_0()
            .flex()
            .items_center()
            .child(
                div()
                    .id("lobby-guide-show")
                    .h(px(28.))
                    .px(px(11.))
                    .rounded_full()
                    .bg(t.ca(t.accent, 0x16))
                    .border_1()
                    .border_color(t.ca(t.accent, 0x44))
                    .hover(|s| {
                        s.bg(t.ca(t.accent, 0x26))
                            .border_color(t.ca(t.accent, 0x77))
                    })
                    .transitions(motion::tr_btn)
                    .cursor_pointer()
                    .flex()
                    .items_center()
                    .gap(px(6.))
                    .text_size(crate::theme::fsz(11.5))
                    .font_weight(FontWeight::MEDIUM)
                    .text_color(t.c(t.t2))
                    .on_click(cx.listener(|this, _, _, cx| {
                        this.store.lobby_guide_collapsed = false;
                        this.store.save();
                        this.send_telemetry("ux_lobby_guide_action", "toggle_guide".to_string());
                        cx.notify();
                    }))
                    .child(w.t(
                        "✦ Guide rapide du Lobby · Afficher",
                        "✦ Lobby Quick Guide · Show",
                    )),
            )
            .into_any_element();
    }

    let guide_card = |id: &'static str, title: &'static str, body: &'static str, cta: &'static str| {
        div()
            .id(id)
            .role(gpui::Role::Button)
            .aria_label(title)
            .flex_1()
            .min_w_0()
            .p(px(10.))
            .rounded(px(10.))
            .bg(t.c(t.s1))
            .border_1()
            .border_color(t.hairline())
            .hover(|s| {
                s.bg(t.c(t.s3))
                    .border_color(t.ca(t.accent, 0x66))
            })
            .transitions(motion::tr_btn)
            .cursor_pointer()
            .flex()
            .flex_col()
            .justify_between()
            .gap(px(6.))
            .child(
                div()
                    .flex()
                    .flex_col()
                    .gap(px(3.))
                    .child(
                        div()
                            .text_size(crate::theme::fsz(12.5))
                            .font_weight(FontWeight::SEMIBOLD)
                            .text_color(t.c(t.t1))
                            .child(title),
                    )
                    .child(
                        div()
                            .text_size(crate::theme::fsz(11.5))
                            .text_color(t.c(t.t3))
                            .child(body),
                    ),
            )
            .child(
                div()
                    .text_size(crate::theme::fsz(11.5))
                    .font_weight(FontWeight::SEMIBOLD)
                    .text_color(t.c(t.accent_soft))
                    .child(cta),
            )
    };

    div()
        .w_full()
        .px_3()
        .pt_2()
        .flex_shrink_0()
        .child(
            div()
                .w_full()
                .p(px(12.))
                .rounded(px(12.))
                .bg(t.c(t.s2))
                .border_1()
                .border_color(t.ca(t.accent, 0x44))
                .flex()
                .flex_col()
                .gap(px(10.))
                .child(
                    div()
                        .flex()
                        .items_center()
                        .justify_between()
                        .gap_2()
                        .child(
                            div()
                                .flex()
                                .items_center()
                                .gap(px(8.))
                                .min_w_0()
                                .child(
                                    div()
                                        .text_size(crate::theme::fsz(13.))
                                        .font_weight(FontWeight::SEMIBOLD)
                                        .text_color(t.c(t.t1))
                                        .child(w.t(
                                            "✦ Bienvenue dans le Lobby",
                                            "✦ Welcome to the Lobby",
                                        )),
                                )
                                .child(
                                    div()
                                        .px(px(7.))
                                        .py(px(2.))
                                        .rounded_full()
                                        .bg(t.ca(t.accent, 0x22))
                                        .text_size(crate::theme::fsz(10.5))
                                        .font_weight(FontWeight::SEMIBOLD)
                                        .text_color(t.c(t.accent_soft))
                                        .child(w.t("Guide rapide", "Quick guide")),
                                ),
                        )
                        .child(
                            div()
                                .id("lobby-guide-hide")
                                .role(gpui::Role::Button)
                                .aria_label(w.t("Masquer", "Hide"))
                                .h(px(24.))
                                .px(px(8.))
                                .rounded(px(7.))
                                .hover(|s| s.bg(t.c(t.s3)))
                                .cursor_pointer()
                                .flex()
                                .items_center()
                                .text_size(crate::theme::fsz(11.5))
                                .font_weight(FontWeight::MEDIUM)
                                .text_color(t.c(t.t3))
                                .on_click(cx.listener(|this, _, _, cx| {
                                    this.store.lobby_guide_collapsed = true;
                                    this.store.save();
                                    this.send_telemetry(
                                        "ux_lobby_guide_action",
                                        "toggle_guide".to_string(),
                                    );
                                    cx.notify();
                                }))
                                .child(w.t("Masquer", "Hide")),
                        ),
                )
                .child(
                    div()
                        .flex()
                        .gap_2()
                        .w_full()
                        .child(
                            guide_card(
                                "lobby-guide-card-profile",
                                w.t("Ton profil", "Your profile"),
                                w.t(
                                    "Règle ta photo, ton pseudo et teste ton micro.",
                                    "Set your avatar, name, and test your mic.",
                                ),
                                w.t("Ouvrir mon profil →", "Open my profile →"),
                            )
                            .on_click(cx.listener(|this, _, _, cx| {
                                this.open_settings(crate::ui::SettingsTab::Profile);
                                this.send_telemetry(
                                    "ux_lobby_guide_action",
                                    "profile".to_string(),
                                );
                                cx.notify();
                            })),
                        )
                        .when(app.can_create_room(), |el| el.child(
                            guide_card(
                                "lobby-guide-card-create",
                                w.t("Privé ou Public", "Private or Public"),
                                w.t(
                                    "Public : ouvert à tous. Privé : uniquement via ton lien.",
                                    "Public: open to everyone. Private: invite link only.",
                                ),
                                w.t("+ Créer un salon →", "+ Create a room →"),
                            )
                            .on_click(cx.listener(|this, _, _, cx| {
                                this.open_create_room(cx);
                                this.send_telemetry(
                                    "ux_lobby_guide_action",
                                    "create_room".to_string(),
                                );
                            })),
                        ))
                        .child(
                            guide_card(
                                "lobby-guide-card-feedback",
                                w.t("Feedback vocal", "Voice feedback"),
                                w.t(
                                    "Parle ou écris : on reçoit ton retour + screen et on te répond en DM.",
                                    "Speak or type: we get your note + screenshot and reply via DM.",
                                ),
                                w.t("Envoyer un retour →", "Send feedback →"),
                            )
                            .on_click(cx.listener(|this, _, window, cx| {
                                this.open_feedback_modal(window, cx);
                                this.send_telemetry(
                                    "ux_lobby_guide_action",
                                    "feedback".to_string(),
                                );
                            })),
                        ),
                ),
        )
        .into_any_element()
}
