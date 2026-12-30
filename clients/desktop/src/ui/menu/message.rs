//! A message's menu: react, edit, answer, forward, copy, translate, keep, pin, delete, report.

use gpui::{AnyElement, Context, Div, Focusable, SharedString, div, prelude::*, px};

use crate::{
    assets::icon,
    i18n::Words,
    protocol::{Channel, ClientMessage, FileRef},
    store::BookmarkItem,
    theme::ThemeTokens,
    ui::{ActiveView, BoardTab, RooftopApp},
};
use super::{person::{friendship, report}, pieces::{Card, RowSpec, menu_row, menu_sep}};

/// The line the menu is about, from a room or from a conversation.
struct Line {
    is_dm: bool,
    /// The conversation, or the text channel of the room.
    target: String,
    id: u64,
    at: u64,
    author_id: String,
    author: String,
    text: String,
    mine: bool,
    /// Something written or sent: not a nudge, a sound or a call.
    words: bool,
    files: Vec<FileRef>,
}

impl Line {
    fn find(app: &RooftopApp, is_dm: bool, target: &str, msg_id: u64) -> Option<Self> {
        let target_id = target.to_string();
        if is_dm {
            let n = app.dm_notes.get(target)?.iter().find(|n| n.id == msg_id)?;
            return Some(Self {
                is_dm,
                target: target_id,
                id: n.id,
                at: n.at,
                author_id: n.from.clone(),
                author: n.name.clone(),
                text: n.text.clone(),
                mine: app.home_me.as_deref() == Some(n.from.as_str()),
                words: n.wizz.is_none() && n.sound.is_none() && n.heard.is_none() && n.call.is_none(),
                files: n.files.clone().unwrap_or_default(),
            });
        }
        let m = app.messages.get(target)?.iter().find(|m| m.id == msg_id)?;
        Some(Self {
            is_dm,
            target: target_id,
            id: m.id,
            at: m.at,
            author_id: m.author.clone(),
            author: m.name.clone(),
            text: m.text.clone(),
            mine: app.me.as_deref() == Some(m.author.as_str()),
            words: m.wizz.is_none() && m.sound.is_none() && m.heard.is_none(),
            files: m.files.clone().unwrap_or_default(),
        })
    }

    fn has_text(&self) -> bool {
        !self.text.trim().is_empty()
    }
}

#[allow(clippy::too_many_arguments)]
pub(super) fn message(
    app: &RooftopApp,
    mut card: Card,
    is_dm: bool,
    target: &str,
    msg_id: u64,
    clicked_file_id: Option<&str>,
    w: Words,
    t: ThemeTokens,
    cx: &mut Context<RooftopApp>,
) -> Card {
    let Some(l) = Line::find(app, is_dm, target, msg_id) else {
        return card;
    };
    let room = match &app.active_view {
        ActiveView::Room { channel_id, .. } if !is_dm => app.channels.iter().find(|c| &c.id == channel_id),
        _ => None,
    };
    let target_file = clicked_file_id
        .and_then(|fid| l.files.iter().find(|f| f.id == fid))
        .or_else(|| l.files.first());
    let image_first = clicked_file_id.is_some()
        && target_file.is_some_and(|f| f.mime.starts_with("image/"));
    card = card.child(reactions(app, &l, t, cx)).child(menu_sep(t));
    if image_first {
        if let Some(file) = target_file {
            card = file_rows(app, card, is_dm, file, w, t, cx).child(menu_sep(t));
        }
    }
    if l.mine && l.words && (is_dm || room.is_none_or(|ch| app.may_write_room(&ch.id))) {
        card = card.child(edit(&l, w, t, cx));
    }
    card = card.child(reply(&l, w, t, cx));
    let selected = app.msg_selection_includes(l.id).then(|| app.selected_msg_text()).flatten();
    if let Some(copy_txt) = selected.or_else(|| l.has_text().then(|| l.text.clone())) {
        card = card.child(copy("mmsg-copy", w.t("Copier le texte", "Copy text"), "copy", copy_txt, t, cx));
    }
    if l.words && app.translate_available() && l.has_text() {
        card = card.child(translate(app, &l, w, t, cx));
    }
    // A link that opens the room's text on this very line, for whoever may read it.
    if let Some(link) = line_link(app, &l) {
        let label = w.t("Copier le lien du message", "Copy message link");
        card = card.child(copy("mmsg-copy-link", label, "link", link, t, cx));
    }
    card = card.child(bookmark(app, &l, w, t, cx)).child(mark_unread(&l, w, t, cx));
    if !image_first {
        if let Some(file) = target_file {
            card = file_rows(app, card, is_dm, file, w, t, cx);
        }
    }
    if is_dm {
        card = card.child(pin_in_dm(app, &l, w, t, cx));
    } else if let Some(ch) = room.filter(|c| app.may_pin_in_room(c)) {
        card = card.child(pin_in_room(ch, l.id, w, t, cx));
    }
    if !is_dm && !l.mine {
        card = card.child(friendship(app, "mmsg", &l.author, w, t, cx));
    }

    let can_delete = l.mine || (!is_dm && app.may_delete_others_msg(room));
    if can_delete || !l.mine {
        card = card.child(menu_sep(t));
    }
    if can_delete {
        card = card.child(delete(&l, w, t, cx));
    }
    if !l.mine {
        let spec = RowSpec::new("mmsg-rep", w.t("Signaler", "Report")).danger();
        card = card.child(report(spec, &l.author_id, &l.author, Some(l.id), t, cx));
    }
    card
}

/// The last five emojis used, then all of them.
fn reactions(app: &RooftopApp, l: &Line, t: ThemeTokens, cx: &mut Context<RooftopApp>) -> Div {
    let cell = |id: String| {
        div()
            .id(SharedString::from(id))
            .w(px(34.))
            .h(px(32.))
            .rounded(px(8.))
            .bg(t.c(t.s3))
            .hover(|s| s.bg(t.c(t.chosen)))
            .flex()
            .items_center()
            .justify_center()
            .cursor_pointer()
    };
    let (is_dm, mid) = (l.is_dm, l.id);
    let mut row = div()
        .px(px(6.))
        .py(px(4.))
        .flex()
        .items_center()
        .justify_between()
        .gap(px(4.));
    for (idx, em) in app.frequent_emojis_for_context(5, is_dm).into_iter().enumerate() {
        let target = l.target.clone();
        let em_c = em.clone();
        let glyph_el: AnyElement = if let Some(cn) = crate::protocol::custom_emoji_token_name(&em)
            && let Some(ce) = app.custom_emojis.iter().find(|c| c.name == cn)
            && let Some(im) = app.custom_emoji_image(&ce.file_id)
        {
            gpui::img(im)
                .w(px(18.))
                .h(px(18.))
                .object_fit(gpui::ObjectFit::Contain)
                .into_any_element()
        } else {
            div()
                .text_size(crate::theme::fsz(16.))
                .child(em)
                .into_any_element()
        };
        row = row.child(
            cell(format!("mmsg-em-{idx}"))
                .on_click(cx.listener(move |this, _, _, cx| {
                    cx.stop_propagation();
                    this.bump_recent_emoji(&em_c);
                    if is_dm {
                        this.react_dm(&target, mid, &em_c);
                    } else {
                        this.react_room(mid, &em_c);
                    }
                    this.close_menu();
                    cx.notify();
                }))
                .child(glyph_el),
        );
    }
    let target = l.target.clone();
    row.child(
        cell("mmsg-em-more".to_string())
            .on_click(cx.listener(move |this, ev: &gpui::ClickEvent, _, cx| {
                cx.stop_propagation();
                this.react_target = Some((is_dm, target.clone(), mid));
                this.open_picker_board_at(BoardTab::Emoji, Some(ev.position()), cx);
                this.close_menu();
            }))
            .child(icon("smile-plus", 15., t.c(t.t2))),
    )
}

fn edit(l: &Line, w: Words, t: ThemeTokens, cx: &mut Context<RooftopApp>) -> AnyElement {
    let (is_dm, target, mid, text) = (l.is_dm, l.target.clone(), l.id, l.text.clone());
    menu_row(
        RowSpec::new("mmsg-edit", w.t("Modifier", "Edit")).ico("pencil"),
        t,
        move |this, _, cx| {
            this.close_menu();
            if is_dm
                && !matches!(&this.active_view, ActiveView::Dm { with } if with == &target)
                && !this.dm_dock.is_open(&target)
            {
                this.dm_dock_grow(&target);
                this.commit_thread_view_switch(cx);
            }
            this.start_msg_edit(is_dm, target.clone(), mid, &text, cx);
        },
        cx,
    )
}

fn reply(l: &Line, w: Words, t: ThemeTokens, cx: &mut Context<RooftopApp>) -> AnyElement {
    let (is_dm, is_mine, target, rep_id, rep_name) = (l.is_dm, l.mine, l.target.clone(), l.id, l.author.clone());
    let rep_snip: String = l.text.chars().take(80).collect();
    menu_row(
        RowSpec::new("mmsg-reply", w.t("Répondre", "Reply")).ico("reply"),
        t,
        move |this, window, cx| {
            let in_dock = is_dm
                && !matches!(&this.active_view, ActiveView::Dm { with } if with == &target)
                && this.dm_dock.is_open(&target);
            if in_dock {
                this.dm_dock_replies
                    .insert(target.clone(), (rep_id, rep_name.clone(), rep_snip.clone()));
                if let Some(input) = this.dm_dock_inputs.get(&target) {
                    window.focus(&input.focus_handle(cx), cx);
                }
            } else {
                if is_dm && !matches!(&this.active_view, ActiveView::Dm { with } if with == &target) {
                    this.dm_dock_grow(&target);
                    this.commit_thread_view_switch(cx);
                }
                this.reply_to = Some((rep_id, rep_name.clone(), rep_snip.clone()));
                this.reply_quiet = (!is_dm && !is_mine).then_some(false);
                this.auto_focus_chat = true;
            }
            this.close_menu();
        },
        cx,
    )
}

/// Puts words on the clipboard: the message's own, or its link.
fn copy(
    id: &str,
    label: &str,
    ico: &str,
    what: String,
    t: ThemeTokens,
    cx: &mut Context<RooftopApp>,
) -> AnyElement {
    menu_row(
        RowSpec::new(id, label).ico(ico),
        t,
        move |this, _, cx| {
            cx.write_to_clipboard(gpui::ClipboardItem::new_string(what.clone()));
            this.push_toast(Words::new(this.store.lang).copied());
            this.close_menu();
        },
        cx,
    )
}

fn translate(
    app: &RooftopApp,
    l: &Line,
    w: Words,
    t: ThemeTokens,
    cx: &mut Context<RooftopApp>,
) -> AnyElement {
    let (tr_is_dm, tr_target, tr_mid, tr_raw) = (l.is_dm, l.target.clone(), l.id, l.text.clone());
    let tr_key = RooftopApp::translate_msg_key(tr_is_dm, &tr_target, tr_mid);
    let tr_lang = app.translate_target_lang();
    let tr_entry = app
        .translated_msgs
        .get(&tr_key)
        .filter(|e| e.source_text == tr_raw && e.target == tr_lang && !e.same_language);
    let (tr_label, do_toggle) = match tr_entry {
        Some(e) if !e.show_original => (w.t("Voir l'original", "Show original"), true),
        Some(_) => (w.t("Afficher la traduction", "Show translation"), true),
        None => (w.t("Traduire", "Translate"), false),
    };
    menu_row(
        RowSpec::new("mmsg-translate", tr_label).ico("globe"),
        t,
        move |this, _, _| {
            if do_toggle {
                this.toggle_msg_original(&tr_key);
            } else {
                this.request_translate_message(tr_is_dm, &tr_target, tr_mid, tr_raw.clone(), true);
            }
            this.close_menu();
        },
        cx,
    )
}

/// The address of this line in its room; a conversation has none.
fn line_link(app: &RooftopApp, l: &Line) -> Option<String> {
    if l.is_dm {
        return None;
    }
    let target = l.target.as_str();
    let room = app
        .channels
        .iter()
        .find(|c| c.kind == "voice" && app.text_channel_for_room(&c.id).as_deref() == Some(target))
        .or_else(|| app.channels.iter().find(|c| c.kind == "text" && c.id == target))?;
    Some(format!("{}&m={}", app.room_invite_url(&room.id), l.id))
}

fn bookmark(
    app: &RooftopApp,
    l: &Line,
    w: Words,
    t: ThemeTokens,
    cx: &mut Context<RooftopApp>,
) -> AnyElement {
    let space = if l.is_dm { String::new() } else { app.active_server_url.clone() };
    let chan_id = match &app.active_view {
        ActiveView::Room { channel_id, .. } if !l.is_dm => channel_id.clone(),
        _ => l.target.clone(),
    };
    let chan_name = if l.is_dm {
        app.dm_name(&l.target)
    } else {
        app.channels
            .iter()
            .find(|c| c.id == chan_id)
            .map(|c| c.name.clone())
            .unwrap_or_else(|| "salon".to_string())
    };
    let saved = app.store.is_bookmarked(&space, &chan_id, l.id);
    let bm_item = BookmarkItem {
        space_base: space,
        channel_id: chan_id,
        channel_name: chan_name,
        msg_id: l.id,
        author: l.author.clone(),
        text: if !l.has_text() && !l.files.is_empty() {
            w.t("Pièce jointe", "Attachment").to_string()
        } else {
            l.text.clone()
        },
        at: l.at,
        is_dm: l.is_dm,
    };
    menu_row(
        RowSpec::new(
            "mmsg-bookmark",
            if saved {
                w.t("Retirer des favoris", "Remove bookmark")
            } else {
                w.t("Enregistrer dans les favoris", "Save bookmark")
            },
        )
        .ico("star"),
        t,
        move |this, _, cx| {
            this.toggle_bookmark(bm_item.clone(), cx);
            this.close_menu();
        },
        cx,
    )
}

fn mark_unread(l: &Line, w: Words, t: ThemeTokens, cx: &mut Context<RooftopApp>) -> AnyElement {
    let (unread_is_dm, unread_ch, unread_mid) = (l.is_dm, l.target.clone(), l.id);
    menu_row(
        RowSpec::new("mmsg-mark-unread", w.t("Marquer comme non lu", "Mark as unread")).ico("eye-off"),
        t,
        move |this, _, _| {
            if unread_is_dm {
                this.mark_dm_message_unread(&unread_ch, unread_mid);
            } else {
                this.mark_message_unread(&unread_ch, unread_mid);
            }
            this.close_menu();
        },
        cx,
    )
}

/// What to do with its first file: copy and download a picture, open anything else.
fn file_rows(
    app: &RooftopApp,
    card: Card,
    is_dm: bool,
    file: &FileRef,
    w: Words,
    t: ThemeTokens,
    cx: &mut Context<RooftopApp>,
) -> Card {
    let url = app.attachment_file_url(is_dm, &file.id);
    if !file.mime.starts_with("image/") {
        return card.child(menu_row(
            RowSpec::new("mmsg-save", w.t("Ouvrir le fichier", "Open media")).ico("download"),
            t,
            move |this, _, _| {
                crate::os_shell::open_external(&url);
                this.close_menu();
            },
            cx,
        ));
    }
    let copy_url = url.clone();
    let copy_mime = file.mime.clone();
    let dl_url = if url.contains('?') {
        format!("{url}&download=1")
    } else {
        format!("{url}?download=1")
    };
    card.child(menu_row(
        RowSpec::new("mmsg-copy-img", w.t("Copier l’image", "Copy image")).ico("copy"),
        t,
        move |this, _, cx| {
            this.copy_remote_image_to_clipboard(&copy_url, Some(&copy_mime), cx);
            this.close_menu();
        },
        cx,
    ))
    .child(menu_row(
        RowSpec::new("mmsg-dl-img", w.t("Télécharger l’image", "Download image")).ico("download"),
        t,
        move |this, _, _| {
            crate::os_shell::open_external(&dl_url);
            this.close_menu();
        },
        cx,
    ))
}

/// Context menu for right-clicking a picture inside the fullscreen image lightbox.
pub(super) fn image_menu(
    mut card: Card,
    url: &str,
    mime: Option<&str>,
    w: Words,
    t: ThemeTokens,
    cx: &mut Context<RooftopApp>,
) -> Card {
    let copy_url = url.to_string();
    let copy_mime = mime.map(str::to_string);
    let open_url = url.to_string();
    // The address of an encrypted picture (`e2ee:`) holds nothing a browser could read.
    let is_public = url.starts_with("http://") || url.starts_with("https://");
    card = card.child(menu_row(
        RowSpec::new("img-ctx-copy", w.t("Copier l’image", "Copy image")).ico("copy"),
        t,
        move |this, _, cx| {
            this.copy_remote_image_to_clipboard(&copy_url, copy_mime.as_deref(), cx);
            this.close_menu();
        },
        cx,
    ));
    if is_public || url.starts_with("e2ee:") {
        card = card.child(menu_row(
            RowSpec::new("img-ctx-save", w.t("Télécharger l’image", "Download image")).ico("download"),
            t,
            |this, _, cx| {
                this.save_viewed_file(cx);
                this.close_menu();
            },
            cx,
        ));
    }
    if is_public {
        card = card.child(menu_row(
                RowSpec::new("img-ctx-open", w.t("Ouvrir dans le navigateur", "Open in browser")).ico("external-link"),
                t,
                move |this, _, _| {
                    crate::os_shell::open_external(&open_url);
                    this.close_menu();
                },
                cx,
            ));
    }
    card
}

fn pin_in_dm(
    app: &RooftopApp,
    l: &Line,
    w: Words,
    t: ThemeTokens,
    cx: &mut Context<RooftopApp>,
) -> AnyElement {
    let (dm_target, mid) = (l.target.clone(), l.id);
    let pinned_now = app
        .dm_notes
        .get(&dm_target)
        .and_then(|v| v.iter().find(|n| n.id == mid))
        .and_then(|n| n.pinned)
        .unwrap_or(false)
        || app.dm_pins.get(&dm_target).is_some_and(|v| v.iter().any(|n| n.id == mid));
    menu_row(
        RowSpec::new(
            "mmsg-dm-pin",
            if pinned_now { w.t("Désépingler", "Unpin") } else { w.t("Épingler", "Pin") },
        )
        .ico("pin"),
        t,
        move |this, _, _| {
            this.pin_dm_message(&dm_target, mid, !pinned_now);
            this.close_menu();
        },
        cx,
    )
}

/// For who leads the room.
fn pin_in_room(
    ch: &Channel,
    mid: u64,
    w: Words,
    t: ThemeTokens,
    cx: &mut Context<RooftopApp>,
) -> AnyElement {
    let room_id = ch.id.clone();
    let pinned_now = ch.pins.as_ref().map_or(ch.pinned_msg == Some(mid), |p| p.contains(&mid));
    menu_row(
        RowSpec::new(
            "mmsg-pin",
            if pinned_now {
                w.t("Désépingler le message", "Unpin message")
            } else {
                w.t("Épingler dans le salon", "Pin message")
            },
        )
        .ico("pin"),
        t,
        move |this, _, _| {
            this.send_server_raw(ClientMessage::Roomcfg {
                channel: room_id.clone(),
                closed: None,
                grant: None,
                revoke: None,
                rotate_key: None,
                readonly: None,
                no_invite: None,
                mute_on_join: None,
                mic_locked: None,
                mod_kick_only: None,
                bitrate: None,
                pin: (!pinned_now).then_some(Some(mid)),
                unpin: pinned_now.then_some(mid),
                image: None,
                bg: None,
                banner: None,
            });
            this.close_menu();
        },
        cx,
    )
}

/// Deleted at once, with a few seconds to bring it back.
fn delete(l: &Line, w: Words, t: ThemeTokens, cx: &mut Context<RooftopApp>) -> AnyElement {
    let (is_dm_del, target_del, mid) = (l.is_dm, l.target.clone(), l.id);
    menu_row(
        RowSpec::new("mmsg-del", w.t("Supprimer", "Delete")).ico("trash-2").danger(),
        t,
        move |this, _, _| {
            this.close_menu();
            this.delete_with_undo(is_dm_del, target_del.clone(), mid);
        },
        cx,
    )
}
