//! Clickable Member / Friend Profile Card:
//! colored banner, enlarged clickable avatar, status/mood, bio, all badges, server roles,
//! mutual servers & mutual friends, and primary quick actions.

use gpui::{Context, Div, FontWeight, SharedString, Stateful, div, img, prelude::*, px, relative, rgb, rgba};

use crate::{
    assets::{
        early26_front_image, early26_spin_image, icon, o4b_badge_front_image, o4b_badge_spin_image,
        werewolf_badge_front_image, werewolf_badge_spin_image,
    },
    home::{FriendPerson, HomeCommand},
    i18n::Words,
    protocol::Member,
    theme::ThemeTokens,
    ui::{
        ModalKind, RooftopApp, SettingsTab,
        chrome::{Avatar, AvatarStatus, render_avatar, render_official_avatar},
        mentions_word_eq,
    },
};
use crate::ui::app::friends::blocking::{CardAsk, ProfileCard, block_target, blocked_as, blocked_entry};
use crate::ui::pieces::button::{Kind, button, icon_button, on_fill, sign_button};
use crate::ui::pieces::modal::modal_card;

fn fallback_banner_rgb(seed: &str) -> u32 {
    const PALETTE: &[u32] = &[
        0x6C5BFF, 0x2563EB, 0x0891B2, 0x059669, 0xD97706, 0xDC2626, 0x9333EA, 0xDB2777,
    ];
    let mut h: u32 = 0;
    for ch in seed.trim().to_lowercase().chars() {
        h = h.wrapping_mul(37).wrapping_add(ch as u32);
    }
    PALETTE[(h as usize) % PALETTE.len()]
}

fn darken_rgb(hex: u32, factor: f32) -> u32 {
    let r = (((hex >> 16) & 0xFF) as f32 * factor).clamp(0.0, 255.0) as u32;
    let g = (((hex >> 8) & 0xFF) as f32 * factor).clamp(0.0, 255.0) as u32;
    let b = ((hex & 0xFF) as f32 * factor).clamp(0.0, 255.0) as u32;
    (r << 16) | (g << 8) | b
}

/// Returns the ES256-verified canonical account handle of a server member ONLY when the server
/// is a trusted Rooftop server and the member carries an explicit `account_handle`.
/// Never falls back to mutable `m.name`, preventing guests or renamed members from spoofing another account.
pub(crate) fn verified_member_handle(m: &Member, trusted_server: bool) -> Option<&str> {
    if !trusted_server || m.player != Some(true) || m.bot == Some(true) {
        return None;
    }
    m.account_handle
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
}

pub(crate) fn profile_mutual_key(
    is_self: bool,
    is_official: bool,
    is_bot: bool,
    trusted_server: bool,
    friend: Option<&FriendPerson>,
    member: Option<&Member>,
) -> Option<String> {
    if is_self || is_official || is_bot {
        return None;
    }
    if member.is_none() {
        return friend.map(|f| f.id.clone());
    }
    if let Some(f) = friend {
        return Some(f.id.clone());
    }
    let handle = verified_member_handle(member?, trusted_server)?;
    Some(format!("name:{handle}"))
}

impl RooftopApp {
    /// Opens the clickable Member / Friend Profile Card modal and fetches fresh mutuals once.
    pub fn open_user_profile(
        &mut self,
        member_id: Option<String>,
        friend_id: Option<String>,
        cx: &mut Context<Self>,
    ) {
        self.close_menu();
        let trusted = self.is_trusted_rooftop_server();
        let member = member_id.as_deref().and_then(|id| self.members.get(id));
        let friend = friend_id
            .as_deref()
            .and_then(|id| self.known_person(id))
            .or_else(|| {
                let handle = verified_member_handle(member?, trusted)?;
                self.friends.iter().find(|f| mentions_word_eq(&f.name, handle)).cloned()
            });
        let friend = friend.as_ref();
        if member.is_none() && friend.is_none() {
            return;
        }
        let is_self = member.is_some_and(|m| self.me.as_deref() == Some(m.id.as_str()))
            || (member.is_none()
                && friend.is_some_and(|f| self.home_me.as_deref() == Some(f.id.as_str())));
        let is_official = member.is_none() && friend.is_some_and(|f| f.official);
        let is_bot = member.is_some_and(|m| m.bot == Some(true));
        if let Some(mkey) =
            profile_mutual_key(is_self, is_official, is_bot, trusted, friend, member)
        {
            self.dm_mutuals.remove(&mkey);
            let _ = self.home_cmd_tx.send(HomeCommand::Mutuals(mkey));
        }
        let shown_person = friend.filter(|_| member.is_none()).cloned();
        self.profile_card = ProfileCard { person: shown_person, ..ProfileCard::default() };
        let server_url = member_id
            .is_some()
            .then(|| self.active_server_url.clone());
        self.modal_open_seq = self.modal_open_seq.wrapping_add(1);
        self.active_modal = Some(ModalKind::UserProfile {
            member_id,
            friend_id,
            server_url,
        });
        cx.notify();
    }

    /// Their card, already asking whether to block them.
    pub fn ask_to_block(&mut self, member_id: Option<String>, friend_id: Option<String>, cx: &mut Context<Self>) {
        self.active_modal = None;
        self.open_user_profile(member_id, friend_id, cx);
        if matches!(self.active_modal, Some(ModalKind::UserProfile { .. })) {
            self.profile_card.asking = Some(CardAsk::Block);
        }
    }

    /// Who a card opened from the friends is about: as they are now, else as they were when it opened.
    pub(super) fn profile_person(&self, id: &str) -> Option<FriendPerson> {
        self.known_person(id).or_else(|| {
            let seen = self.profile_card.person.as_ref().filter(|one| one.id == id)?;
            Some(FriendPerson { online: false, status: None, room: None, mood: None, ..seen.clone() })
        })
    }
}

/// A title inside the card.
fn part_title(words: impl Into<SharedString>, t: ThemeTokens) -> Div {
    div()
        .text_size(crate::theme::fsz(12.))
        .font_weight(FontWeight::SEMIBOLD)
        .text_color(t.c(t.t3))
        .child(words.into())
}

/// A wide button of the card.
fn wide(button: Stateful<Div>) -> Stateful<Div> {
    button.flex_1().h(px(36.)).px(px(12.)).rounded(px(9.)).gap(px(8.)).text_size(crate::theme::fsz(13.))
}

/// The red button that does what the card asked.
fn danger(id: &'static str, sign: &str, word: &str, t: ThemeTokens) -> Stateful<Div> {
    wide(sign_button(id, Kind::Accent, icon(sign, 16., on_fill()), word.to_string(), t)).bg(t.c(t.red))
}

/// A quiet action at the foot of the card.
fn quiet(id: &'static str, sign: &str, word: &str, ink: gpui::Rgba, t: ThemeTokens) -> Stateful<Div> {
    sign_button(id, Kind::Quiet, icon(sign, 15., ink), word.to_string(), t)
        .h(px(28.))
        .px(px(8.))
        .bg(t.c(t.s1))
        .gap(px(7.))
        .text_size(crate::theme::fsz(13.))
        .text_color(ink)
}

/// Text on a plate: what they say of themselves, what blocking changes.
fn plate(words: String, t: ThemeTokens) -> Div {
    div()
        .px(px(12.))
        .py(px(8.))
        .rounded(px(10.))
        .bg(t.c(t.s2))
        .text_size(crate::theme::fsz(13.))
        .text_color(t.c(t.t2))
        .child(words)
}

/// How loud one hears them, for oneself alone. Shown only while in the same call.
fn sound(app: &RooftopApp, peer: &str, w: Words, t: ThemeTokens, cx: &mut Context<RooftopApp>) -> Div {
    let heard = app.audio_shared.get_peer_listen(peer);
    let part = (heard.volume / 2.0).clamp(0.0, 1.0);
    let ink = if heard.muted { t.c(t.t3) } else { t.c(t.accent) };
    let set = peer.to_string();
    let bar = div()
        .relative()
        .flex_1()
        .h(px(20.))
        .child(div().absolute().left_0().right_0().top(px(7.5)).h(px(5.)).rounded(px(3.)).bg(t.c(t.s4)))
        .child(div().absolute().left_0().top(px(7.5)).h(px(5.)).w(relative(part)).rounded(px(3.)).bg(ink))
        .child(div().absolute().top(px(3.5)).left(relative(0.5)).ml(px(-1.)).w(px(2.)).h(px(13.)).bg(t.c(t.t3)))
        .child(div().absolute().top(px(1.5)).left(relative(part)).ml(px(-8.)).size(px(17.)).rounded_full().bg(on_fill()).border_1().border_color(t.hairline_strong()))
        .child(crate::ui::menu::draggable_range_hits("up-vol", 100, 0.0, 2.0, move |this, v| this.set_peer_volume(&set, v), cx));
    let (back, cut) = (peer.to_string(), peer.to_string());
    let percent = format!("{}%", (heard.volume * 100.0).round() as i32);
    div()
        .p(px(12.))
        .rounded(px(12.))
        .bg(t.c(t.s2))
        .flex()
        .flex_col()
        .gap(px(10.))
        .child(
            div()
                .flex()
                .items_center()
                .justify_between()
                .child(part_title(w.t("Volume pour toi", "Volume for you"), t))
                .child(
                    div()
                        .id("up-vol-back")
                        .role(gpui::Role::Button)
                        .aria_label(w.t("Revenir à 100 %", "Back to 100%"))
                        .tooltip(crate::ui::tooltip_pill(w.t("Revenir à 100 %", "Back to 100%"), t))
                        .cursor_pointer()
                        .text_size(crate::theme::fsz(12.))
                        .font_weight(FontWeight::SEMIBOLD)
                        .text_color(t.c(t.t1))
                        .on_click(cx.listener(move |this, _, _, cx| {
                            this.set_peer_volume(&back, 1.0);
                            cx.notify();
                        }))
                        .child(percent),
                ),
        )
        .child(div().flex().items_center().gap(px(12.)).child(icon("volume-2", 18., t.c(t.t1))).child(bar))
        .child(
            div().flex().child(
                wide(sign_button(
                    "up-mute",
                    Kind::Soft,
                    icon(if heard.muted { "volume-2" } else { "volume-x" }, 16., t.c(t.t1)),
                    if heard.muted { w.t("Rétablir son son", "Unmute for me") } else { w.t("Couper pour moi", "Mute for me") },
                    t,
                ))
                .on_click(cx.listener(move |this, _, _, cx| {
                    this.toggle_peer_mute(&cut);
                    cx.notify();
                })),
            ),
        )
}

/// What the card asks before blocking someone, or before taking them off the friends.
#[allow(clippy::too_many_arguments)]
fn question(
    app: &RooftopApp,
    ask: CardAsk,
    name: &str,
    target: String,
    is_friend: bool,
    w: Words,
    t: ThemeTokens,
    cx: &mut Context<RooftopApp>,
) -> Div {
    let title = match ask {
        CardAsk::Block => w.t("Bloquer {0} ?", "Block {0}?"),
        CardAsk::Unfriend => w.t("Retirer {0} de tes amis ?", "Remove {0} from your friends?"),
    };
    let sending = app.profile_card.sending.is_some();
    let go = match ask {
        CardAsk::Block => danger("up-block-sure", "ban", w.t("Bloquer", "Block"), t),
        CardAsk::Unfriend => danger("up-unfriend-sure", "user-minus", w.t("Retirer", "Remove"), t),
    };
    div()
        .p(px(14.))
        .rounded(px(12.))
        .bg(t.c(t.s2))
        .border_1()
        .border_color(t.c(t.red))
        .flex()
        .flex_col()
        .child(
            div()
                .text_size(crate::theme::fsz(15.))
                .font_weight(FontWeight::BOLD)
                .text_color(t.c(t.t1))
                .child(title.replace("{0}", name)),
        )
        .when(ask == CardAsk::Block, |el| {
            let mut words = w
                .t(
                    "Vous ne pourrez plus vous lire. Tu ne l'entendras plus en vocal.",
                    "You will no longer be able to read each other. You will no longer hear them in voice.",
                )
                .to_string();
            if is_friend {
                words = format!("{words} {}", w.t("Vous ne serez plus amis.", "You will no longer be friends."));
            }
            el.child(div().mt(px(6.)).text_size(crate::theme::fsz(13.)).text_color(t.c(t.t2)).child(words))
        })
        .when(app.profile_card.refused, |el| {
            el.child(
                div()
                    .mt(px(8.))
                    .text_size(crate::theme::fsz(13.))
                    .text_color(t.c(t.red_hi))
                    .child(w.t("Blocage impossible pour le moment. Réessaie.", "Could not block right now. Try again.")),
            )
        })
        .child(
            div()
                .mt(px(14.))
                .flex()
                .gap(px(8.))
                .child(
                    wide(sign_button("up-ask-no", Kind::Soft, icon("x", 16., t.c(t.t1)), w.t("Annuler", "Cancel"), t)).on_click(cx.listener(
                        |this, _, _, cx| {
                            this.profile_card.asking = None;
                            this.profile_card.refused = false;
                            cx.notify();
                        },
                    )),
                )
                .child(go.when(sending, |b| b.opacity(0.6)).on_click(cx.listener(move |this, _, _, cx| {
                    match ask {
                        CardAsk::Block if this.profile_card.sending.is_some() => {}
                        CardAsk::Block => this.send_block(&target, true),
                        CardAsk::Unfriend => {
                            this.remove_friend(&target);
                            this.profile_card.asking = None;
                        }
                    }
                    cx.notify();
                }))),
        )
}

fn badge_pill(
    icon_el: impl IntoElement,
    label: &str,
    fill: gpui::Rgba,
    edge: gpui::Rgba,
    text_col: gpui::Rgba,
) -> Div {
    div()
        .flex()
        .items_center()
        .gap(px(5.))
        .px(px(8.))
        .py(px(3.5))
        .rounded(px(7.))
        .bg(fill)
        .border_1()
        .border_color(edge)
        .child(icon_el)
        .child(
            div()
                .text_size(crate::theme::fsz(11.))
                .font_weight(FontWeight::SEMIBOLD)
                .text_color(text_col)
                .child(label.to_string()),
        )
}

pub(super) fn render_user_profile(
    app: &mut RooftopApp,
    member_id: Option<&str>,
    friend_id: Option<&str>,
    max_w: f32,
    vp_h: f32,
    t: ThemeTokens,
    cx: &mut Context<RooftopApp>,
) -> impl IntoElement {
    let w = Words::new(app.store.lang);
    let trusted_server = app.is_trusted_rooftop_server();
    let member = member_id.and_then(|id| app.members.get(id)).cloned();
    let viewing_member = member.is_some();
    let verified_handle = member
        .as_ref()
        .and_then(|m| verified_member_handle(m, trusted_server))
        .map(str::to_string);
    let friend = friend_id
        .and_then(|id| app.profile_person(id))
        .or_else(|| {
            let handle = verified_handle.as_deref()?;
            app.friends.iter().find(|f| mentions_word_eq(&f.name, handle)).cloned()
        });
    let account = friend.as_ref().map(|f| f.id.clone());
    // The name the front desk knows them by: verified by the server, or said by the front desk itself.
    let handle = verified_handle.clone().or_else(|| friend.as_ref().map(|f| f.name.clone()));
    let is_friend = account.as_deref().is_some_and(|id| app.friends.iter().any(|f| f.id == id));
    let blocked = blocked_entry(&app.blocked_users, account.as_deref(), None)
        .or_else(|| blocked_as(&app.blocked_users, member.as_ref()?))
        .map(|one| one.id.clone());

    let is_self = member
        .as_ref()
        .is_some_and(|m| app.me.as_deref() == Some(m.id.as_str()))
        || (!viewing_member
            && friend
                .as_ref()
                .is_some_and(|f| app.home_me.as_deref() == Some(f.id.as_str())));
    let self_prof = is_self.then(|| app.active_profile_for_server());

    let display_name = self_prof
        .as_ref()
        .map(|p| p.name.clone())
        .or_else(|| {
            if viewing_member {
                member.as_ref().map(|m| m.name.clone())
            } else {
                friend
                    .as_ref()
                    .map(|f| crate::ui::friend_shown_name(f).to_string())
            }
        })
        .unwrap_or_default();
    let raw_handle = if viewing_member {
        member
            .as_ref()
            .and_then(|m| m.account_handle.clone().or_else(|| m.handle.clone()))
            .unwrap_or_default()
    } else {
        friend.as_ref().map(|f| f.name.clone()).unwrap_or_default()
    };
    let show_handle = !raw_handle.is_empty() && !raw_handle.eq_ignore_ascii_case(&display_name);

    // Anti-impersonation: on server member cards, trust badges, bio, mood, and color come strictly
    // from the server's member record, and Team Rooftop stays gated on trusted Rooftop servers.
    let is_official = !viewing_member && friend.as_ref().is_some_and(|f| f.official);
    let is_bot = member.as_ref().is_some_and(|m| m.bot == Some(true));
    let is_team = !is_official
        && if viewing_member {
            member
                .as_ref()
                .is_some_and(|m| m.rooftop_team == Some(true) && trusted_server)
        } else {
            friend.as_ref().is_some_and(|f| f.rooftop_team)
        };
    let has_early26 = if viewing_member {
        member.as_ref().is_some_and(|m| m.early26 == Some(true))
    } else {
        friend.as_ref().is_some_and(|f| f.early26)
    };
    let has_o4b = if viewing_member {
        member.as_ref().is_some_and(|m| m.o4b == Some(true))
    } else {
        friend.as_ref().is_some_and(|f| f.o4b)
    };
    let has_werewolf = if viewing_member {
        member.as_ref().is_some_and(|m| m.werewolf == Some(true))
    } else {
        friend.as_ref().is_some_and(|f| f.werewolf)
    };

    let mood_text = self_prof
        .as_ref()
        .and_then(|p| p.mood.as_deref())
        .or_else(|| {
            if viewing_member {
                member.as_ref().and_then(|m| m.mood.as_deref())
            } else {
                friend.as_ref().and_then(|f| f.mood.as_deref())
            }
        })
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string);

    let accent_hex = self_prof
        .as_ref()
        .map(|p| p.color.as_str())
        .filter(|s| !s.trim().is_empty())
        .or_else(|| {
            if viewing_member {
                member.as_ref().and_then(|m| m.color.as_deref())
            } else {
                friend.as_ref().and_then(|f| f.color.as_deref())
            }
        })
        .and_then(crate::roles::parse_hex_rgb)
        .unwrap_or_else(|| fallback_banner_rgb(&display_name));

    let av_img = if let Some(ref sp) = self_prof {
        app.profile_avatar_image(sp)
    } else if let Some(ref m) = member {
        app.resolve_avatar(m.avatar.as_deref(), false, &display_name)
    } else if let Some(ref f) = friend {
        app.resolve_avatar(f.avatar.as_deref(), true, &display_name)
    } else {
        None
    };

    let zoom_url: Option<String> = if is_official {
        None
    } else if let Some(fid) = member
        .as_ref()
        .and_then(|m| m.avatar.as_deref())
        .filter(|s| !s.trim().is_empty())
    {
        Some(app.attachment_file_url(false, fid))
    } else if let Some(fid) = friend
        .as_ref()
        .and_then(|f| f.avatar.as_deref())
        .filter(|s| !s.trim().is_empty())
    {
        Some(app.attachment_file_url(true, fid))
    } else {
        None
    };

    let vc_name = member
        .as_ref()
        .and_then(|m| m.voice.as_ref())
        .and_then(|v| app.channels.iter().find(|c| c.id == v.channel))
        .map(|c| c.name.clone())
        .or_else(|| {
            friend
                .as_ref()
                .filter(|f| f.online)
                .and_then(|f| f.room.clone())
        });

    let together = (!is_self && !is_bot && blocked.is_none())
        .then(|| app.voice_with(member.as_ref(), account.as_deref(), handle.as_deref()))
        .flatten();

    let resolved = app.presence_for_person(member.as_ref(), friend.as_ref());
    let (av_status, status_label, status_col) = if blocked.is_some() {
        (
            AvatarStatus::Offline,
            w.t("Tu as bloqué {0}", "You blocked {0}").replace("{0}", &display_name),
            t.c(t.red_hi),
        )
    } else if let Some((_, ref room)) = together {
        let words = w.t("En vocal avec toi", "In voice with you");
        let words = if room.is_empty() { words.to_string() } else { format!("{words} · {room}") };
        (resolved.status, words, t.c(t.green))
    } else if resolved.is_official {
        (
            resolved.status,
            resolved.label(app.store.status, w).to_string(),
            t.c(t.accent_soft),
        )
    } else if resolved.is_bot {
        (
            resolved.status,
            resolved.label(app.store.status, w).to_string(),
            if resolved.online {
                rgb(if t.is_light { 0x0E7490 } else { 0x67E8F9 })
            } else {
                t.c(t.t3)
            },
        )
    } else if let Some(ref rn) = vc_name {
        (resolved.status, format!("{} · {rn}", w.t("En vocal", "In voice")), t.c(t.green))
    } else {
        (resolved.status, resolved.label(app.store.status, w).to_string(), t.c(t.t3))
    };

    let name_col = member
        .as_ref()
        .map(|m| {
            let disp = crate::roles::member_display_role(Some(m), &app.roles);
            if disp.is_custom_or_staff {
                if t.is_light {
                    t.c(crate::profiles::adapt_text_color(
                        Some(&disp.color_hex),
                        true,
                        Some(t.s1),
                    ))
                } else {
                    t.c(disp.color_rgb)
                }
            } else {
                t.c(t.t1)
            }
        })
        .unwrap_or_else(|| t.c(t.t1));

    let av_el = if is_official {
        render_official_avatar(70., t)
    } else if blocked.is_some() {
        // Whether someone blocked is here is not said.
        Avatar::from_image(av_img, 70.).render(t)
    } else {
        render_avatar(av_img, 70., av_status, false, false, t.c(t.s1), t)
    };
    let mut av_box = div()
        .id("up-avatar")
        .p(px(3.))
        .rounded_full()
        .bg(t.c(t.s1))
        .child(av_el);
    if let Some(url) = zoom_url {
        av_box = av_box
            .cursor_pointer()
            .on_click(cx.listener(move |this, _, _, cx| {
                this.open_picture(url.clone(), cx);
            }));
    }

    let mut body = div()
        .id("up-scroll")
        .flex_1()
        .min_h_0()
        .overflow_y_scroll()
        .px(px(18.))
        .pt(px(10.))
        .pb(px(18.))
        .flex()
        .flex_col()
        .gap(px(12.));

    let mut ident = div()
        .flex()
        .flex_col()
        .gap(px(2.))
        .child(
            div()
                .text_size(crate::theme::fsz(18.))
                .font_weight(FontWeight::BOLD)
                .text_color(name_col)
                .child(display_name.clone()),
        );
    if show_handle {
        ident = ident.child(
            div()
                .text_size(crate::theme::fsz(12.5))
                .text_color(t.c(t.t3))
                .child(format!("@{raw_handle}")),
        );
    }
    ident = ident.child(
        div()
            .mt(px(2.))
            .text_size(crate::theme::fsz(12.))
            .font_weight(if vc_name.is_some() || together.is_some() || (is_bot && av_status == AvatarStatus::Bot) {
                FontWeight::SEMIBOLD
            } else {
                FontWeight::MEDIUM
            })
            .text_color(status_col)
            .child(status_label),
    );
    if let Some(mood) = mood_text.filter(|_| blocked.is_none()) {
        ident = ident.child(
            div()
                .mt(px(6.))
                .px(px(10.))
                .py(px(6.))
                .rounded(px(9.))
                .bg(t.c(t.s2))
                .border_1()
                .border_color(t.hairline())
                .text_size(crate::theme::fsz(12.5))
                .text_color(t.c(t.t2))
                .child(mood),
        );
    }
    body = body.child(ident);

    // All badges strip
    let mut badges_row = div().flex().flex_wrap().gap(px(6.));
    let mut has_any_badge = false;
    if is_official {
        has_any_badge = true;
        badges_row = badges_row.child(badge_pill(
            icon("shield", 13., rgb(0xFFFFFF)),
            w.t("Compte officiel Rooftop vérifié", "Verified official Rooftop account"),
            t.c(t.accent),
            t.ca(0xFFFFFF, 0x33),
            rgb(0xFFFFFF),
        ));
    }
    if is_bot {
        has_any_badge = true;
        let base_hex = if t.is_light { 0x0891B2 } else { 0x22D3EE };
        let ink = if t.is_light { rgb(0x0E7490) } else { rgb(0x67E8F9) };
        badges_row = badges_row.child(badge_pill(
            icon("bot", 13.5, ink),
            w.t("Bot automatisé", "Automated bot"),
            t.ca(base_hex, if t.is_light { 0x1C } else { 0x26 }),
            t.ca(base_hex, if t.is_light { 0x55 } else { 0x66 }),
            t.c(t.t1),
        ));
    }
    if is_team {
        has_any_badge = true;
        let ink = if t.is_light { t.c(t.accent) } else { t.c(t.accent_soft) };
        badges_row = badges_row.child(badge_pill(
            icon("shield", 13.5, ink),
            w.t("Membre vérifié · Team Rooftop", "Verified · Rooftop Team"),
            t.ca(t.accent, if t.is_light { 0x1A } else { 0x24 }),
            t.ca(t.accent, if t.is_light { 0x4D } else { 0x62 }),
            t.c(t.t1),
        ));
    }
    if has_early26
        && let Some(im) = early26_spin_image().or_else(early26_front_image)
    {
        has_any_badge = true;
        badges_row = badges_row.child(
            badge_pill(
                img(im).w(px(16.)).h(px(16.)).flex_shrink_0(),
                "Early Adopter '26",
                t.ca(t.accent, 0x22),
                t.ca(t.accent, 0x55),
                t.c(t.t1),
            )
            .id("up-badge-early26")
            .tooltip(crate::ui::tooltip_pill(
                w.t(
                    "Badge Early Adopter '26 : offert après 10 min en vocal à deux avant 2027 (Inventaire & Loots)",
                    "Early Adopter '26 badge: earned after 10+ min in voice together before 2027 (Loot & Inventory)",
                ),
                t,
            )),
        );
    }
    if has_o4b
        && let Some(im) = o4b_badge_spin_image().or_else(o4b_badge_front_image)
    {
        has_any_badge = true;
        badges_row = badges_row.child(
            badge_pill(
                img(im).w(px(16.)).h(px(16.)).flex_shrink_0(),
                "Out 4 Blood",
                t.ca(t.red, 0x24),
                t.ca(t.red, 0x58),
                t.c(t.t1),
            )
            .id("up-badge-o4b")
            .tooltip(crate::ui::tooltip_pill(
                w.t(
                    "Badge collector Out 4 Blood (O4B)",
                    "Out 4 Blood (O4B) collector badge",
                ),
                t,
            )),
        );
    }
    if has_werewolf
        && let Some(im) = werewolf_badge_spin_image().or_else(werewolf_badge_front_image)
    {
        has_any_badge = true;
        badges_row = badges_row.child(
            badge_pill(
                img(im).w(px(16.)).h(px(16.)).flex_shrink_0(),
                "Werewolf",
                t.ca(0x6B74F5, 0x2A),
                t.ca(0x8A96FF, 0x62),
                t.c(t.t1),
            )
            .id("up-badge-werewolf")
            .tooltip(crate::ui::tooltip_pill(
                w.t(
                    "Badge collector Werewolf",
                    "Werewolf collector badge",
                ),
                t,
            )),
        );
    }
    if has_any_badge && blocked.is_none() {
        body = body.child(badges_row);
    }

    let target = (!is_self && !is_bot && !is_official)
        .then(|| block_target(account.as_deref(), verified_handle.as_deref()))
        .flatten();
    let asking = app.profile_card.asking.filter(|ask| match ask {
        CardAsk::Block => target.is_some() && blocked.is_none(),
        CardAsk::Unfriend => is_friend && blocked.is_none(),
    });

    if let Some(id) = blocked.clone() {
        body = body
            .child(plate(
                w.t(
                    "Vous ne pouvez plus vous lire. Tu ne l'entends plus en vocal. Débloquer ne vous remet pas amis.",
                    "You can no longer read each other. You no longer hear them in voice. Unblocking does not make you friends again.",
                )
                .to_string(),
                t,
            ))
            .child(
                div().flex().child(
                    wide(sign_button("up-unblock", Kind::Soft, icon("reply", 16., t.c(t.t1)), w.t("Débloquer", "Unblock"), t))
                        .when(app.profile_card.sending.is_some(), |b| b.opacity(0.6))
                        .on_click(cx.listener(move |this, _, _, cx| {
                            if this.profile_card.sending.is_none() {
                                this.send_block(&id, false);
                            }
                            cx.notify();
                        })),
                ),
            );
    } else if let Some((ask, target)) = asking.zip(target.clone()) {
        body = body.child(question(app, ask, &display_name, target, is_friend, w, t, cx));
    } else {
        // Server roles section (always visible when member holds roles OR viewer may assign roles)
        if let Some(ref m) = member {
            let now = std::time::Instant::now();
            let cur_ids = crate::ui::menu::moderation::effective_pending_role_ids(
                m,
                app.pending_role_assign.as_ref(),
                now,
            );
            let mut assigned: Vec<_> = app
                .roles
                .iter()
                .filter(|r| {
                    r.is_default != Some(true)
                        && ((r.id == "owner"
                            && (m.admin || cur_ids.iter().any(|x| x == "owner")))
                            || cur_ids.iter().any(|x| x == &r.id))
                })
                .cloned()
                .collect();
            assigned.sort_by_key(|r| std::cmp::Reverse(r.position));
            let assignable: Vec<_> = if app.conn_status == crate::net::ConnStatus::Online {
                crate::ui::menu::moderation::assignable_roles_for(app, m)
                    .into_iter()
                    .cloned()
                    .collect()
            } else {
                Vec::new()
            };
            if !assigned.is_empty() || !assignable.is_empty() {
                let mut pills = div().flex().flex_wrap().items_center().gap(px(6.));
                for r in assigned {
                    let col_hex = crate::roles::parse_hex_rgb(&r.color).unwrap_or(crate::roles::WOW_UNCOMMON);
                    pills = pills.child(
                        div()
                            .flex()
                            .items_center()
                            .gap(px(6.))
                            .px(px(9.))
                            .py(px(3.5))
                            .rounded_full()
                            .bg(t.c(t.s2))
                            .border_1()
                            .border_color(t.ca(col_hex, 0x55))
                            .child(div().w(px(8.)).h(px(8.)).rounded_full().bg(rgb(col_hex)))
                            .child(
                                div()
                                    .text_size(crate::theme::fsz(11.5))
                                    .font_weight(FontWeight::SEMIBOLD)
                                    .text_color(t.c(t.t1))
                                    .child(crate::roles::role_display_name(&r, w).to_string()),
                            ),
                    );
                }
                if !assignable.is_empty() {
                    let open = app.profile_card.roles_open;
                    let manage_lbl = w.t("Gérer les rôles", "Manage roles");
                    pills = pills.child(
                        icon_button(
                            "up-roles-add",
                            24.,
                            icon("plus", 13., if open { t.c(t.t1) } else { t.c(t.t2) }),
                            if open { t.ca(t.accent, 0x38) } else { t.c(t.s3) },
                        )
                        .role(gpui::Role::Button)
                        .aria_label(manage_lbl)
                        .rounded_full()
                        .bg(if open { t.ca(t.accent, 0x29) } else { t.c(t.s2) })
                        .border_1()
                        .border_color(if open { t.c(t.accent) } else { t.hairline_strong() })
                        .on_click(cx.listener(|this, _, _, cx| {
                            this.profile_card.roles_open = !this.profile_card.roles_open;
                            cx.notify();
                        })),
                    );
                }
                let mut sec = div()
                    .flex()
                    .flex_col()
                    .gap(px(5.))
                    .child(part_title(w.t("Rôles", "Roles"), t))
                    .child(pills);
                if app.profile_card.roles_open && !assignable.is_empty() {
                    let mut picker = div()
                        .flex()
                        .flex_col()
                        .gap(px(3.))
                        .mt(px(2.))
                        .p(px(6.))
                        .rounded(px(12.))
                        .bg(t.c(t.s1))
                        .border_1()
                        .border_color(t.hairline());
                    for r in assignable {
                        let has = cur_ids.iter().any(|x| x == &r.id);
                        let col_hex = crate::roles::parse_hex_rgb(&r.color).unwrap_or(crate::roles::WOW_UNCOMMON);
                        let role_name = crate::roles::role_display_name(&r, w).to_string();
                        let mid_a = m.id.clone();
                        let rid_a = r.id.clone();
                        let mut row = div()
                            .id(SharedString::from(format!("up-role-opt-{}", r.id)))
                            .role(gpui::Role::CheckBox)
                            .aria_label(format!("{} · {role_name}", m.name))
                            .aria_toggled(if has { gpui::Toggled::True } else { gpui::Toggled::False })
                            .w_full()
                            .px(px(8.))
                            .py(px(6.))
                            .rounded(px(8.))
                            .flex()
                            .items_center()
                            .gap(px(8.))
                            .when(has, |el| el.bg(t.c(t.s2)))
                            .hover(move |s| s.bg(if has { t.c(t.s3) } else { t.c(t.s2) }))
                            .cursor_pointer()
                            .on_click(cx.listener(move |this, _, _, cx| {
                                let Some(cur_m) = this.members.get(&mid_a).cloned() else { return };
                                let Some(cur_r) = this.roles.iter().find(|x| x.id == rid_a).cloned() else { return };
                                if crate::roles::can_assign_role_to(this.my_member(), &cur_m, &cur_r, &this.roles) {
                                    let next_ids = crate::ui::menu::moderation::compose_role_toggle(
                                        &cur_m,
                                        &rid_a,
                                        &mut this.pending_role_assign,
                                        std::time::Instant::now(),
                                    );
                                    this.send_server_raw(crate::protocol::ClientMessage::role_assign(
                                        mid_a.clone(),
                                        next_ids,
                                    ));
                                }
                                cx.notify();
                            }))
                            .child(div().flex_none().w(px(8.)).h(px(8.)).rounded_full().bg(rgb(col_hex)))
                            .child(
                                div()
                                    .flex_1()
                                    .min_w_0()
                                    .truncate()
                                    .text_size(crate::theme::fsz(12.5))
                                    .font_weight(if has { FontWeight::SEMIBOLD } else { FontWeight::MEDIUM })
                                    .text_color(if has { t.c(t.t1) } else { t.c(t.t2) })
                                    .child(role_name),
                            );
                        if has {
                            row = row.child(icon("check", 14., t.c(t.accent)));
                        }
                        picker = picker.child(row);
                    }
                    sec = sec.child(picker);
                }
                body = body.child(sec);
            }
        }
    
        // Mutual servers & mutual friends
        let mkey = profile_mutual_key(
            is_self,
            is_official,
            is_bot,
            trusted_server,
            friend.as_ref(),
            member.as_ref(),
        );
        if let Some((mut_friends, mut_servers, _)) = mkey.as_deref().and_then(|k| app.dm_mutuals.get(k)).cloned() {
            if !mut_servers.is_empty() {
                let mut chips = div().flex().flex_wrap().gap(px(6.));
                for (idx, ms) in mut_servers.iter().take(6).enumerate() {
                    let addr = ms.address.clone();
                    chips = chips.child(
                        div()
                            .id(SharedString::from(format!("up-ms-{idx}")))
                            .px(px(9.))
                            .py(px(5.))
                            .rounded(px(8.))
                            .bg(t.c(t.s2))
                            .border_1()
                            .border_color(t.hairline())
                            .hover(|s| s.bg(t.c(t.s3)))
                            .cursor_pointer()
                            .flex()
                            .items_center()
                            .gap(px(6.))
                            .on_click(cx.listener(move |this, _, _, cx| {
                                this.close_active_modal(cx);
                                this.open_space(addr.clone());
                                cx.notify();
                            }))
                            .child(icon("globe", 12.5, t.c(t.accent_soft)))
                            .child(
                                div()
                                    .text_size(crate::theme::fsz(12.))
                                    .text_color(t.c(t.t1))
                                    .child(ms.name.clone()),
                            ),
                    );
                }
                body = body.child(
                    div()
                        .flex()
                        .flex_col()
                        .gap(px(5.))
                        .child(
                            part_title(format!("{} · {}", w.t("Serveurs en commun", "Mutual servers"), mut_servers.len()), t),
                        )
                        .child(chips),
                );
            }
    
            if !mut_friends.is_empty() {
                let mut chips = div().flex().flex_wrap().gap(px(6.));
                for (idx, mf) in mut_friends.iter().take(8).enumerate() {
                    let fid = mf.id.clone();
                    let mf_av = app.resolve_avatar(mf.avatar.as_deref(), true, &mf.name);
                    let mf_st = app
                        .friends
                        .iter()
                        .find(|x| x.id == mf.id)
                        .map(|x| app.presence_for_friend(x).status)
                        .unwrap_or(AvatarStatus::Offline);
                    chips = chips.child(
                        div()
                            .id(SharedString::from(format!("up-mf-{idx}")))
                            .px(px(9.))
                            .py(px(5.))
                            .rounded(px(8.))
                            .bg(t.c(t.s2))
                            .border_1()
                            .border_color(t.hairline())
                            .hover(|s| s.bg(t.c(t.s3)))
                            .cursor_pointer()
                            .flex()
                            .items_center()
                            .gap(px(6.))
                            .on_click(cx.listener(move |this, _, _, cx| {
                                this.close_active_modal(cx);
                                this.open_dm(&fid);
                                cx.notify();
                            }))
                            .child(render_avatar(mf_av, 18., mf_st, false, false, t.c(t.s2), t))
                            .child(
                                div()
                                    .text_size(crate::theme::fsz(12.))
                                    .text_color(t.c(t.t1))
                                    .child(mf.name.clone()),
                            ),
                    );
                }
                body = body.child(
                    div()
                        .flex()
                        .flex_col()
                        .gap(px(5.))
                        .child(
                            part_title(format!("{} · {}", w.t("Amis en commun", "Mutual friends"), mut_friends.len()), t),
                        )
                        .child(chips),
                );
            }
        }

        if let Some((ref peer, _)) = together {
            body = body.child(sound(app, peer, w, t, cx));
        }

        // What one does with them.
        let mut go = div().flex().gap(px(8.));
        let mut has_go = true;
        if is_self {
            go = go.child(
                wide(sign_button("up-edit-self", Kind::Accent, icon("pencil", 16., on_fill()), w.t("Modifier mon profil", "Edit profile"), t))
                    .on_click(cx.listener(|this, _, _, cx| {
                        this.close_active_modal(cx);
                        this.open_settings(SettingsTab::Profile);
                        cx.notify();
                    })),
            );
        } else if let Some(fid) = account.clone().filter(|_| is_friend) {
            let call = fid.clone();
            go = go.child(
                wide(sign_button("up-dm-btn", Kind::Accent, icon("message-square", 16., on_fill()), w.t("Écrire", "Message"), t))
                    .on_click(cx.listener(move |this, _, _, cx| {
                        this.close_active_modal(cx);
                        this.open_dm(&fid);
                        cx.notify();
                    })),
            );
            let calling = app.active_voice_is_home && app.active_voice_channel.as_deref() == Some(call.as_str());
            if !is_official && !calling {
                go = go.child(
                    wide(sign_button("up-call-btn", Kind::Soft, icon("phone", 16., t.c(t.t1)), w.t("Appeler", "Call"), t))
                        .on_click(cx.listener(move |this, _, _, cx| {
                            this.close_active_modal(cx);
                            this.start_dm_call(&call);
                            cx.notify();
                        })),
                );
            }
        } else if let Some(name) = handle.clone().filter(|_| !is_bot && !is_official) {
            if blocked.is_none() && member.is_some() {
                let target = name.clone();
                go = go.child(
                    wide(sign_button("up-request-btn", Kind::Soft, icon("message-square", 16., t.c(t.t1)), w.t("Écrire", "Message"), t))
                        .on_click(cx.listener(move |this, _, _, cx| {
                            this.close_active_modal(cx);
                            let _ = this.home_cmd_tx.send(crate::home::HomeCommand::StartDm(target.clone()));
                            cx.notify();
                        })),
                );
            }
            let asks = app.friend_asks.iter().find(|f| mentions_word_eq(&f.name, &name)).map(|f| f.id.clone());
            let asked = app.friend_asked.iter().find(|f| mentions_word_eq(&f.name, &name)).map(|f| f.id.clone());
            go = go.child(if let Some(id) = asks {
                wide(sign_button("up-accept-btn", Kind::Accent, icon("check", 16., on_fill()), w.t("Accepter en ami", "Accept friend"), t))
                    .on_click(cx.listener(move |this, _, _, cx| {
                        this.accept_friend(&id);
                        cx.notify();
                    }))
            } else if let Some(id) = asked {
                wide(sign_button("up-cancel-ask-btn", Kind::Soft, icon("x", 16., t.c(t.t1)), w.t("Annuler la demande", "Cancel request"), t))
                    .on_click(cx.listener(move |this, _, _, cx| {
                        this.remove_friend(&id);
                        cx.notify();
                    }))
            } else {
                wide(sign_button("up-add-btn", Kind::Accent, icon("user-plus", 16., on_fill()), w.t("Ajouter en ami", "Add friend"), t))
                    .on_click(cx.listener(move |this, _, _, cx| {
                        this.add_friend_by_name(&name);
                        cx.notify();
                    }))
            });
        } else {
            has_go = false;
        }
        if let Some(m) = member.as_ref().filter(|_| !is_self) {
            has_go = true;
            let more = w.t("Plus d'options", "More options");
            let (mid, room) = (m.id.clone(), m.voice.as_ref().map(|v| v.channel.clone()));
            go = go.child(
                button("up-more", Kind::Soft, more, t)
                    .w(px(44.))
                    .h(px(36.))
                    .px_0()
                    .rounded(px(9.))
                    .child(icon("more", 16., t.c(t.t1)))
                    .on_click(cx.listener(move |this, ev: &gpui::ClickEvent, _, cx| {
                        let channel_id = room.clone().unwrap_or_else(|| match &this.active_view {
                            crate::ui::ActiveView::Room { channel_id, .. } => channel_id.clone(),
                            _ => String::new(),
                        });
                        this.close_active_modal(cx);
                        let kind = crate::ui::menu::MenuKind::Member { member_id: mid.clone(), channel_id };
                        this.open_menu_at(format!("member-{mid}"), kind, ev.position(), false);
                        cx.notify();
                    })),
            );
        }
        if has_go {
            body = body.child(go);
        }
    }

    // At the foot: what one says to nobody but Rooftop, or does once.
    if !is_self && !is_official && asking.is_none() {
        let who = member.as_ref().map(|m| m.id.clone()).or_else(|| account.clone());
        let name = display_name.clone();
        let foot = div()
            .pt(px(12.))
            .border_t_1()
            .border_color(t.c(t.s3))
            .flex()
            .justify_around()
            .when(is_friend && blocked.is_none(), |el| {
                el.child(quiet("up-unfriend", "user-minus", w.t("Retirer des amis", "Remove friend"), t.c(t.t2), t).on_click(cx.listener(
                    |this, _, _, cx| {
                        this.profile_card.asking = Some(CardAsk::Unfriend);
                        cx.notify();
                    },
                )))
            })
            .when_some(who, |el, who| {
                el.child(quiet("up-report", "flag", w.t("Signaler", "Report"), t.c(t.t2), t).on_click(cx.listener(move |this, _, _, cx| {
                    this.close_active_modal(cx);
                    this.open_report(&who, &name, None, cx);
                    cx.notify();
                })))
            })
            .when(target.is_some() && blocked.is_none(), |el| {
                el.child(quiet("up-block", "ban", w.t("Bloquer", "Block"), t.c(t.red_hi), t).on_click(cx.listener(|this, _, _, cx| {
                    this.profile_card.asking = Some(CardAsk::Block);
                    cx.notify();
                })))
            });
        body = body.child(foot);
    }

    let image = if is_self {
        self_prof.as_ref().and_then(|p| p.profile_banner.as_deref())
    } else if blocked.is_none() {
        friend.as_ref().and_then(|p| p.profile_banner.as_deref())
            .or_else(|| member.as_ref().and_then(|m| m.profile_banner.as_deref()))
            .or_else(|| {
                let key = profile_mutual_key(is_self, is_official, is_bot, trusted_server, friend.as_ref(), member.as_ref())?;
                app.dm_mutuals.get(&key)?.2.as_deref()
            })
    } else { None };
    let banner = div()
        .relative()
        .w_full()
        .when(image.is_none(), |el| el.h(px(86.)))
        .when(image.is_some(), |el| el.aspect_ratio(3.))
        .flex_shrink_0()
        // Inside the card's one-pixel edge: its square corners would show past the round ones.
        .rounded_tl(px(17.))
        .rounded_tr(px(17.))
        .bg(gpui::linear_gradient(
            135.,
            gpui::linear_color_stop(rgb(accent_hex), 0.0),
            gpui::linear_color_stop(rgb(darken_rgb(accent_hex, 0.45)), 1.0),
        ))
        .overflow_hidden()
        .when_some(app.profile_banner_image(image), |el, im| {
            el.child(gpui::img(im).absolute().inset_0().size_full().object_fit(gpui::ObjectFit::Cover))
        })
        .child(
            icon_button("up-close", 28., icon("x", 14., rgb(0xFFFFFF)), rgba(0x00000088))
                .role(gpui::Role::Button)
                .aria_label(w.t("Fermer", "Close"))
                .absolute()
                .top(px(10.))
                .right(px(10.))
                .rounded_full()
                .bg(rgba(0x0000005C))
                .on_click(cx.listener(|this, _, _, cx| this.close_active_modal(cx))),
        );

    modal_card(412., max_w, t)
        .id("up-card")
        .max_h(px((vp_h - 40.0).clamp(320.0, 600.0)))
        .rounded(px(18.))
        .child(banner)
        .child(
            div()
                .px(px(18.))
                .mt(px(-38.))
                .flex()
                .items_end()
                .child(av_box),
        )
        .child(body)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn mutual_key_requires_trusted_server_and_explicit_verified_account_handle() {
        let verified: Member = serde_json::from_value(serde_json::json!({
            "id": "m1",
            "name": "Dater RP",
            "handle": "Dater",
            "accountHandle": "Dater",
            "player": true,
            "admin": false,
            "online": true,
        }))
        .unwrap();
        let legacy_no_handle: Member = serde_json::from_value(serde_json::json!({
            "id": "m2",
            "name": "Dater",
            "player": true,
            "admin": false,
            "online": true,
        }))
        .unwrap();
        let guest: Member = serde_json::from_value(serde_json::json!({
            "id": "g1",
            "name": "Dater",
            "player": false,
            "admin": false,
            "online": true,
        }))
        .unwrap();
        assert_eq!(
            profile_mutual_key(false, false, false, true, None, Some(&verified)).as_deref(),
            Some("name:Dater")
        );
        // Untrusted third-party server, un-migrated legacy row without accountHandle, or guest must NEVER match by nickname.
        assert_eq!(profile_mutual_key(false, false, false, false, None, Some(&verified)), None);
        assert_eq!(profile_mutual_key(false, false, false, true, None, Some(&legacy_no_handle)), None);
        assert_eq!(profile_mutual_key(false, false, false, true, None, Some(&guest)), None);
        assert_eq!(profile_mutual_key(true, false, false, true, None, Some(&verified)), None);
        assert_eq!(profile_mutual_key(false, false, true, true, None, Some(&verified)), None);
        assert_eq!(profile_mutual_key(false, true, false, true, None, Some(&verified)), None);
    }

    #[test]
    fn profile_card_roles_picker_starts_closed_and_allows_zero_role_promotion() {
        assert!(!ProfileCard::default().roles_open);
        let owner: Member = serde_json::from_value(serde_json::json!({
            "id": "me", "name": "Alex", "admin": true, "player": true, "online": true
        }))
        .unwrap();
        let jarvis: Member = serde_json::from_value(serde_json::json!({
            "id": "m1", "name": "Jarvis", "admin": false, "player": true, "online": true, "roleIds": []
        }))
        .unwrap();
        let roles: Vec<crate::protocol::Role> = serde_json::from_value(serde_json::json!([
            { "id": "owner", "name": "Owner", "color": "#FF8000", "position": 100, "hoist": true, "perms": 12287, "isSystem": true },
            { "id": "helper", "name": "Helper", "color": "#1EFF00", "position": 11, "hoist": true, "perms": 820 },
            { "id": "member", "name": "Member", "color": "#FFFFFF", "position": 0, "hoist": false, "perms": 820, "isDefault": true, "isSystem": true }
        ]))
        .unwrap();
        assert!(!crate::roles::can_assign_role_to(Some(&owner), &jarvis, &roles[0], &roles));
        assert!(crate::roles::can_assign_role_to(Some(&owner), &jarvis, &roles[1], &roles));
        assert!(!crate::roles::can_assign_role_to(Some(&owner), &jarvis, &roles[2], &roles));
        assert!(!crate::roles::can_assign_role_to(Some(&jarvis), &owner, &roles[1], &roles));
    }
}
