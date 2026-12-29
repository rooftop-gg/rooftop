//! What screen readers hear: the sentence of a room row and of a message, and which new
//! message to read aloud. How it plugs into gpui-ce is in `docs/accessibility.md`.

use gpui::{Role, SharedString, Stateful, Div, accesskit::Live, div, prelude::*, px};

use crate::{i18n::Words, theme::ThemeTokens, ui::tooltip_pill};

/// A button whose name is the words of its tooltip, so the eye and the ear get the same thing.
pub trait TipButton: StatefulInteractiveElement {
    fn tip_button(self, label: impl Into<SharedString>, t: ThemeTokens) -> Self {
        let label = label.into();
        self.role(Role::Button)
            .aria_label(label.clone())
            .tooltip(tooltip_pill(label, t))
    }
}

impl<E: StatefulInteractiveElement> TipButton for E {}

/// The 1 px node that makes a screen reader say `line` without cutting its speech. A new `id`
/// is a new node, and a live node is announced when it appears (see `ChatAnnouncer`).
pub fn announcer(id: u64, line: String) -> Stateful<Div> {
    div()
        .id(SharedString::from(format!("chat-announce-{id}")))
        .role(Role::Status)
        .aria_live(Live::Polite)
        .aria_label(line)
        .absolute()
        .top_0()
        .left_0()
        .size(px(1.))
        .overflow_hidden()
}

/// A room row read as one sentence: « Général, fermé, 2 en vocal, tu y es, 3 mentions ».
pub fn room_label(
    w: Words,
    name: &str,
    in_voice: usize,
    you_are_in: bool,
    fresh: bool,
    mentions: u32,
) -> String {
    let mut parts = vec![name.to_string()];
    if in_voice > 0 {
        parts.push(format!("{in_voice} {}", w.t("en vocal", "in voice")));
    }
    if you_are_in {
        parts.push(w.t("tu y es", "you are in").to_string());
    }
    if mentions > 0 {
        let word = if mentions > 1 {
            w.t("mentions", "mentions")
        } else {
            w.t("mention", "mention")
        };
        parts.push(format!("{mentions} {word}"));
    } else if fresh {
        parts.push(w.t("nouveaux messages", "new messages").to_string());
    }
    parts.join(", ")
}

/// A message read as one sentence: « Liam, 18:43 : on y va ? ».
pub fn message_label(
    w: Words,
    author: &str,
    hhmm: &str,
    text: &str,
    files: usize,
    edited: bool,
    reply_to: Option<&str>,
) -> String {
    let mut head = author.to_string();
    if let Some(to) = reply_to {
        head.push_str(", ");
        head.push_str(w.t("en réponse à ", "replying to "));
        head.push_str(to);
    }
    if !hhmm.is_empty() {
        head.push_str(", ");
        head.push_str(hhmm);
    }
    let mut body = text.trim().to_string();
    if files > 0 {
        let word = if files > 1 {
            w.t("fichiers", "files")
        } else {
            w.t("fichier", "file")
        };
        if !body.is_empty() {
            body.push_str(", ");
        }
        body.push_str(&format!("{files} {word}"));
    }
    if edited {
        body.push_str(w.t(" (modifié)", " (edited)"));
    }
    format!("{head}{}{body}", w.t(" : ", ": "))
}

/// Picks the message a screen reader should read aloud in the open conversation.
///
/// A live node is announced when it appears with a name, so the chat renders one node per
/// announced message (`("chat-announce", id)`). Opening a conversation reads nothing: only a
/// message from someone else that arrives while it is open is announced, once. (The very first
/// message of an empty conversation is taken for its history and not read.)
#[derive(Debug, Default)]
pub struct ChatAnnouncer {
    open: Option<(bool, String)>,
    last_seen: u64,
    current: Option<(u64, String)>,
}

impl ChatAnnouncer {
    /// `newest` is the newest message of the open conversation: its id and whether it is ours.
    /// `label` is only built for a message that is announced.
    pub fn update(
        &mut self,
        is_dm: bool,
        target: &str,
        newest: Option<(u64, bool)>,
        label: impl FnOnce() -> String,
    ) -> Option<&(u64, String)> {
        let newest_id = newest.map(|(id, _)| id).unwrap_or(0);
        let same = self
            .open
            .as_ref()
            .is_some_and(|(d, t)| *d == is_dm && t == target);
        if !same {
            self.open = Some((is_dm, target.to_string()));
            self.last_seen = newest_id;
            self.current = None;
            return None;
        }
        // Opened before its history arrived: the history that lands is not news.
        if self.last_seen == 0 {
            self.last_seen = newest_id;
            return None;
        }
        // Ids only grow; an older one (deleted newest, history loaded) is not news.
        if newest_id > self.last_seen {
            self.last_seen = newest_id;
            self.current = match newest {
                Some((id, false)) => Some((id, label())),
                _ => None,
            };
        }
        self.current.as_ref()
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::i18n::Lang;

    fn fr() -> Words {
        Words::new(Lang::Fr)
    }

    fn en() -> Words {
        Words::new(Lang::En)
    }

    #[test]
    fn a_message_reads_author_time_then_words() {
        assert_eq!(
            message_label(fr(), "Liam", "18:43", "on y va ?", 0, false, None),
            "Liam, 18:43 : on y va ?"
        );
        assert_eq!(
            message_label(en(), "Liam", "18:43", "let's go?", 0, false, None),
            "Liam, 18:43: let's go?"
        );
    }

    #[test]
    fn a_message_says_its_reply_files_and_edit() {
        assert_eq!(
            message_label(fr(), "Liam", "18:43", "voilà", 2, true, Some("Léa")),
            "Liam, en réponse à Léa, 18:43 : voilà, 2 fichiers (modifié)"
        );
        assert_eq!(
            message_label(en(), "Liam", "", "  ", 1, false, None),
            "Liam: 1 file"
        );
    }

    #[test]
    fn a_room_reads_its_state() {
        assert_eq!(room_label(fr(), "Général", 0, false, false, 0), "Général");
        assert_eq!(
            room_label(fr(), "Général", 2, true, true, 3),
            "Général, 2 en vocal, tu y es, 3 mentions"
        );
        assert_eq!(
            room_label(en(), "Lounge", 0, false, true, 0),
            "Lounge, new messages"
        );
        assert_eq!(room_label(en(), "Lounge", 0, false, true, 1), "Lounge, 1 mention");
    }

    #[test]
    fn opening_a_conversation_reads_nothing() {
        let mut a = ChatAnnouncer::default();
        assert!(a.update(false, "general", Some((10, false)), || "old".into()).is_none());
        // Same frame again: still nothing.
        assert!(a.update(false, "general", Some((10, false)), || "old".into()).is_none());
    }

    #[test]
    fn a_new_message_from_someone_else_is_read_once_and_kept() {
        let mut a = ChatAnnouncer::default();
        a.update(false, "general", Some((10, false)), String::new);
        let got = a.update(false, "general", Some((11, false)), || "Liam, 18:43 : salut".into());
        assert_eq!(got, Some(&(11, "Liam, 18:43 : salut".to_string())));
        // The next frames keep the same node (same id): no second announcement.
        let mut built = false;
        let again = a.update(false, "general", Some((11, false)), || {
            built = true;
            String::new()
        });
        assert_eq!(again.map(|(id, _)| *id), Some(11));
        assert!(!built);
    }

    #[test]
    fn our_own_message_and_older_ones_are_not_read() {
        let mut a = ChatAnnouncer::default();
        a.update(true, "u1", Some((5, false)), String::new);
        assert!(a.update(true, "u1", Some((6, true)), || "me".into()).is_none());
        // The newest was deleted: the previous one is not news.
        assert!(a.update(true, "u1", Some((4, false)), || "old".into()).is_none());
        assert!(a.update(true, "u1", None, || "none".into()).is_none());
    }

    /// A tiny view built from the same pieces as the chat: a button named by its tooltip, a list
    /// row with its sentence, and the announcer, read back from the real AccessKit tree.
    struct Probe {
        clicks: usize,
        announce: Option<(u64, String)>,
    }

    impl gpui::Render for Probe {
        fn render(&mut self, _w: &mut gpui::Window, cx: &mut gpui::Context<Self>) -> impl IntoElement {
            let t = ThemeTokens::for_palette(crate::theme::PaletteId::default());
            div()
                .size_full()
                .relative()
                .child(
                    div()
                        .id("send")
                        .tip_button("Envoyer", t)
                        .on_click(cx.listener(|this, _, _, cx| {
                            this.clicks += 1;
                            cx.notify();
                        }))
                        .child("➤"),
                )
                .child(
                    div()
                        .id("msgs")
                        .role(Role::List)
                        .aria_label("Messages")
                        .child(
                            div()
                                .id("msg-row-1")
                                .role(Role::ListItem)
                                .aria_label(message_label(fr(), "Liam", "18:43", "on y va ?", 0, false, None))
                                .child("on y va ?"),
                        ),
                )
                .when_some(self.announce.clone(), |el, (id, line)| el.child(announcer(id, line)))
        }
    }

    fn find(tree: &gpui::accesskit::TreeUpdate, label: &str) -> Option<(gpui::accesskit::NodeId, gpui::accesskit::Node)> {
        tree.nodes
            .iter()
            .find(|(_, n)| n.label() == Some(label))
            .map(|(id, n)| (*id, n.clone()))
    }

    #[test]
    fn the_screen_reader_tree_has_named_button_row_and_live_announcer() {
        let mut app = gpui::TestApp::new();
        let mut window = app.open_window(|_, _| Probe { clicks: 0, announce: None });
        window.update(|_, window, _| window.set_a11y_forced(true));
        window.draw();

        let (button, row, announced) = window.update(|_, window, _| {
            let tree = window.a11y_tree().expect("tree built while forced");
            (
                find(tree, "Envoyer"),
                find(tree, "Liam, 18:43 : on y va ?"),
                tree.nodes.iter().any(|(_, n)| n.role() == Role::Status),
            )
        });
        let (button_id, button) = button.expect("the send button is in the tree");
        assert_eq!(button.role(), Role::Button);
        assert!(button.supports_action(gpui::accesskit::Action::Click));
        assert_eq!(row.expect("the message row is in the tree").1.role(), Role::ListItem);
        assert!(!announced, "nothing is announced before a message arrives");

        // The screen reader's Click runs the same handler as the mouse.
        let handle: gpui::AnyWindowHandle = window.handle().into();
        app.update(|cx| {
            handle
                .update(cx, |_, window, cx| {
                    window.perform_a11y_action(button_id, gpui::accesskit::Action::Click, None, cx)
                })
                .unwrap()
        });
        window.read(|probe, _| assert_eq!(probe.clicks, 1));

        // A message arrives: one polite live node carrying its sentence.
        window.update(|probe, _, cx| {
            probe.announce = Some((2, "Léa, 18:44 : j'arrive".into()));
            cx.notify();
        });
        window.draw();
        let live = window.update(|_, window, _| {
            let tree = window.a11y_tree().expect("tree built while forced");
            find(tree, "Léa, 18:44 : j'arrive").map(|(_, n)| (n.role(), n.live()))
        });
        assert_eq!(live, Some((Role::Status, Some(Live::Polite))));
    }

    #[test]
    fn history_landing_after_opening_is_not_read() {
        let mut a = ChatAnnouncer::default();
        assert!(a.update(false, "general", None, || "x".into()).is_none());
        assert!(a.update(false, "general", Some((30, false)), || "old".into()).is_none());
        assert_eq!(
            a.update(false, "general", Some((31, false)), || "new".into()).map(|(id, _)| *id),
            Some(31)
        );
    }

    #[test]
    fn switching_conversation_resets_without_reading() {
        let mut a = ChatAnnouncer::default();
        a.update(false, "general", Some((10, false)), String::new);
        a.update(false, "general", Some((11, false)), || "x".into());
        // Same id space, other room: nothing, and the old announcement is gone.
        assert!(a.update(false, "music", Some((40, false)), || "y".into()).is_none());
        // A room and a private conversation with the same key are different.
        assert!(a.update(true, "music", Some((41, false)), || "z".into()).is_none());
        assert_eq!(
            a.update(true, "music", Some((42, false)), || "z".into()).map(|(id, _)| *id),
            Some(42)
        );
    }
}
