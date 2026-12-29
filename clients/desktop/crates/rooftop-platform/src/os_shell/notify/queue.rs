//! Linux and Mac: one thread shows the notifications and takes them away, in the order asked
//! (Windows has its own, in `windows.rs`). Each on a thread of its own, one read while it was being
//! sent stayed on screen, and two at once lost track of each other.

use std::sync::mpsc::{Receiver, Sender};
use std::time::{Duration, Instant};

use super::{DesktopNotifyOpts, dismiss_tags_now, is_still_unread, show_now};

/// A notification that waited this long (the Mac asking for permission, a desktop that no longer answers) is old news.
const TOO_LATE: Duration = Duration::from_secs(15);

pub(super) struct Shown {
    pub title: String,
    pub body: String,
    pub target: Option<(bool, String)>,
    pub opts: DesktopNotifyOpts,
    pub asked: Instant,
}

pub(super) enum NotifCmd {
    Show(Shown),
    Dismiss(Vec<String>),
}

pub(super) fn notif_sender() -> &'static Sender<NotifCmd> {
    static TX: std::sync::OnceLock<Sender<NotifCmd>> = std::sync::OnceLock::new();
    TX.get_or_init(|| {
        let (tx, rx) = std::sync::mpsc::channel();
        let _ = std::thread::Builder::new()
            .name("rooftop-notif".into())
            .spawn(move || in_order(rx, is_still_unread, show_now, dismiss_tags_now));
        tx
    })
}

fn in_order(
    rx: Receiver<NotifCmd>,
    still_unread: impl Fn(&str) -> bool,
    mut show: impl FnMut(Shown),
    mut dismiss: impl FnMut(Vec<String>),
) {
    while let Ok(cmd) = rx.recv() {
        match cmd {
            NotifCmd::Show(n) => {
                let read = n.opts.replace_tag.as_deref().is_some_and(|tag| !still_unread(tag));
                if !read && n.asked.elapsed() < TOO_LATE {
                    show(n);
                }
            }
            NotifCmd::Dismiss(tags) => dismiss(tags),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::cell::RefCell;

    fn ask(tag: &str, body: &str) -> Shown {
        Shown {
            title: "Nina".into(),
            body: body.into(),
            target: None,
            opts: DesktopNotifyOpts {
                replace_tag: Some(tag.into()),
                ..Default::default()
            },
            asked: Instant::now(),
        }
    }

    /// What is on screen once everything asked is done; `during` is asked while the first one is being sent.
    fn screen(asked: Vec<NotifCmd>, unread: &[&str], during: Option<NotifCmd>) -> Vec<String> {
        let (tx, rx) = std::sync::mpsc::channel();
        for cmd in asked {
            tx.send(cmd).unwrap();
        }
        let mut during = during.map(|cmd| (tx, cmd));
        let on_screen = RefCell::new(Vec::<(String, String)>::new());
        in_order(
            rx,
            |tag| unread.contains(&tag),
            |n| {
                if let Some((tx, cmd)) = during.take() {
                    tx.send(cmd).unwrap();
                }
                let tag = n.opts.replace_tag.unwrap();
                on_screen.borrow_mut().retain(|(t, _)| *t != tag);
                on_screen.borrow_mut().push((tag, n.body));
            },
            |tags| on_screen.borrow_mut().retain(|(t, _)| !tags.contains(t)),
        );
        on_screen.into_inner().into_iter().map(|(_, body)| body).collect()
    }

    #[test]
    fn read_while_it_is_sent_it_is_taken_away() {
        let asked = vec![NotifCmd::Show(ask("dm:nina", "salut"))];
        let read = NotifCmd::Dismiss(vec!["dm:nina".into()]);
        let left = screen(asked, &["dm:nina"], Some(read));
        assert!(left.is_empty(), "still on screen: {left:?}");
    }

    #[test]
    fn read_or_too_old_before_its_turn_it_is_never_shown() {
        let mut old = ask("dm:paul", "il y a longtemps");
        old.asked = Instant::now().checked_sub(TOO_LATE).unwrap();
        let asked = vec![NotifCmd::Show(ask("dm:nina", "lu")), NotifCmd::Show(old)];
        assert!(screen(asked, &["dm:paul"], None).is_empty());
    }

    #[test]
    fn two_at_once_stay_in_order_and_the_others_stay() {
        let asked = vec![
            NotifCmd::Show(ask("dm:nina", "un")),
            NotifCmd::Show(ask("dm:nina", "deux")),
            NotifCmd::Show(ask("dm:paul", "trois")),
        ];
        assert_eq!(screen(asked, &["dm:nina", "dm:paul"], None), ["deux", "trois"]);
    }
}
