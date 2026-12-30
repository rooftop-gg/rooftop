//! Floating popup menu for a scheduled server event (`···` button on event cards).

use gpui::{ClipboardItem, Context, prelude::*};

use crate::{
    i18n::Words,
    protocol::ClientMessage,
    theme::ThemeTokens,
    ui::RooftopApp,
};
use super::pieces::{Card, RowSpec, menu_row, menu_sep};

pub(super) fn event(
    app: &RooftopApp,
    card: Card,
    event_id: &str,
    w: Words,
    t: ThemeTokens,
    cx: &mut Context<RooftopApp>,
) -> Card {
    let Some(ev) = app.server_events.iter().find(|e| e.id == event_id).cloned() else {
        return card;
    };
    let ev_edit = ev.clone();
    let share_url = app.event_share_url(&ev.id);
    let eid_del = ev.id.clone();

    card.child(menu_row(
        RowSpec::new("ev-menu-edit", w.t("Modifier", "Edit")).ico("pencil"),
        t,
        move |this, _, cx| {
            this.close_menu();
            this.start_edit_event_wizard(&ev_edit, cx);
            cx.notify();
        },
        cx,
    ))
    .child(menu_row(
        RowSpec::new("ev-menu-copy", w.t("Copier le lien", "Copy link")).ico("link"),
        t,
        move |this, _, cx| {
            cx.write_to_clipboard(ClipboardItem::new_string(share_url.clone()));
            let ww = Words::new(this.store.lang);
            this.push_toast(ww.t("Lien de l’événement copié.", "Event link copied."));
            this.close_menu();
            cx.notify();
        },
        cx,
    ))
    .child(menu_sep(t))
    .child(menu_row(
        RowSpec::new("ev-menu-del", w.t("Supprimer", "Delete"))
            .ico("trash-2")
            .danger(),
        t,
        move |this, _, cx| {
            this.send_server_raw(ClientMessage::EventDelete { id: eid_del.clone() });
            let ww = Words::new(this.store.lang);
            this.push_toast(ww.t("Événement supprimé.", "Event deleted."));
            this.close_menu();
            cx.notify();
        },
        cx,
    ))
}
