//! Blocking someone from their card: asked first, true once the server says it, and heard in the call.
use super::*;
use crate::home::FriendPerson;
use crate::ui::app::friends::blocking::CardAsk;

const ASK: &str = "Bloquer";

fn person(id: &str, name: &str) -> FriendPerson {
    serde_json::from_value(serde_json::json!({ "id": id, "name": name, "online": true })).expect("a person")
}

/// Theo, of the server on screen, known by his handle and not a friend; Anna, a friend.
fn bench() -> Bench {
    let mut b = open_room_sized(1, 1280., 900.);
    b.frame(|this| {
        this.store.lang = crate::i18n::Lang::Fr;
        this.home_live = true;
        this.home_me = Some("moi-id".into());
        this.friends = vec![person("anna-id", "Anna")];
        this.members.insert(
            "m-theo".into(),
            serde_json::from_value(serde_json::json!({
                "id": "m-theo", "name": "Le chat", "accountHandle": "Theo", "player": true, "admin": false, "online": true,
                "voice": { "channel": "vc", "muted": false, "deafened": false },
            }))
            .expect("a member"),
        );
        assert!(this.is_trusted_rooftop_server());
    });
    while b.home_rx.try_recv().is_ok() {}
    b
}

fn shown(b: &mut Bench, label: &str) -> bool {
    labelled_bounds(b, label).iter().any(|(l, _)| l == label)
}

/// A line of the room on screen says it (the 1 px node beside them holds what a screen reader already said).
fn reads(b: &mut Bench, words: &str) -> bool {
    labelled_bounds(b, "Le chat").iter().any(|(label, at)| label.contains(words) && at.size.width > px(1.))
}

fn card(b: &mut Bench, member: Option<&str>, friend: Option<&str>) {
    let (member, friend) = (member.map(str::to_string), friend.map(str::to_string));
    b.window.update(|this, _, cx| this.open_user_profile(member, friend, cx));
    b.window.draw();
}

fn says(b: &mut Bench, evt: HomeEvent) {
    let _rt_guard = b._rt.enter();
    let _ = b.home_evt_tx.send(evt);
    b.window.update(|this, window, cx| this.drain_home_events(window, cx));
    b.window.draw();
}

fn block_sent(b: &mut Bench) -> Option<(String, bool, String)> {
    while let Ok(cmd) = b.home_rx.try_recv() {
        if let HomeCommand::BlockFriend { id, on, nonce } = cmd {
            return Some((id, on, nonce));
        }
    }
    None
}

#[test]
fn someone_who_is_not_a_friend_is_blocked_once_confirmed_and_once_the_server_says_so() {
    on_big_stack(|| {
        let mut b = bench();
        card(&mut b, Some("m-theo"), None);
        assert!(shown(&mut b, "Ajouter en ami") && !shown(&mut b, "Appeler"));
        click_button(&mut b, ASK);
        b.window.read(|this, _| assert_eq!(this.profile_card.asking, Some(CardAsk::Block)));
        assert!(block_sent(&mut b).is_none(), "nothing leaves before the yes");
        click_button(&mut b, "Annuler");
        b.window.read(|this, _| assert_eq!(this.profile_card.asking, None));

        click_button(&mut b, ASK);
        click_button(&mut b, ASK);
        let (id, on, nonce) = block_sent(&mut b).expect("a block");
        assert!(id == "name:Theo" && on && nonce.starts_with("block-"));
        assert!(!shown(&mut b, "Débloquer"), "not blocked before the server says so");

        // Refused: said in the card, which can ask again.
        says(&mut b, HomeEvent::BlockRefused(nonce));
        b.window.read(|this, _| assert!(this.profile_card.refused && this.blocked_users.is_empty()));
        click_button(&mut b, ASK);
        assert!(block_sent(&mut b).is_some());
        says(&mut b, HomeEvent::Blocked(vec![person("theo-id", "Theo")]));
        assert!(shown(&mut b, "Débloquer") && shown(&mut b, "Signaler") && !shown(&mut b, ASK));

        click_button(&mut b, "Débloquer");
        assert!(block_sent(&mut b).is_some_and(|(id, on, _)| id == "theo-id" && !on));
        says(&mut b, HomeEvent::Blocked(vec![]));
        assert!(shown(&mut b, ASK));
    });
}

#[test]
fn a_blocked_friend_stays_on_the_card_though_no_longer_a_friend() {
    on_big_stack(|| {
        let mut b = bench();
        card(&mut b, None, Some("anna-id"));
        for label in ["Écrire", "Appeler", "Retirer des amis", "Signaler", ASK] {
            assert!(shown(&mut b, label), "{label}");
        }
        click_button(&mut b, ASK);
        click_button(&mut b, ASK);
        assert!(block_sent(&mut b).is_some_and(|(id, ..)| id == "anna-id"));
        // The friendship ends first, then comes the list.
        b.frame(|this| this.friends.clear());
        b.window.read(|this, _| assert!(matches!(this.active_modal, Some(ModalKind::UserProfile { .. }))));
        says(&mut b, HomeEvent::Blocked(vec![person("anna-id", "Anna")]));
        assert!(shown(&mut b, "Débloquer"));
    });
}

#[test]
fn a_friend_is_taken_off_only_once_confirmed() {
    on_big_stack(|| {
        let mut b = bench();
        card(&mut b, None, Some("anna-id"));
        click_button(&mut b, "Retirer des amis");
        assert!(removed(&mut b).is_none());
        click_button(&mut b, "Retirer");
        assert_eq!(removed(&mut b).as_deref(), Some("anna-id"));
    });
}

fn removed(b: &mut Bench) -> Option<String> {
    while let Ok(cmd) = b.home_rx.try_recv() {
        if let HomeCommand::RemoveFriend(id) = cmd {
            return Some(id);
        }
    }
    None
}

#[test]
fn the_volume_shows_only_in_the_same_call() {
    on_big_stack(|| {
        let mut b = bench();
        card(&mut b, Some("m-theo"), None);
        assert!(!shown(&mut b, "Couper pour moi"));
        b.frame(|this| this.active_voice_channel = Some("elsewhere".into()));
        assert!(!shown(&mut b, "Couper pour moi"));
        b.frame(|this| {
            this.active_voice_channel = Some("vc".into());
            this.set_peer_volume("m-theo", 1.4);
        });
        assert!(shown(&mut b, "Couper pour moi"));
        click_button(&mut b, "Revenir à 100 %");
        b.window.read(|this, _| assert_eq!(this.audio_shared.get_peer_listen("m-theo").volume, 1.0));
        click_button(&mut b, "Couper pour moi");
        b.window.read(|this, _| assert!(this.audio_shared.get_peer_listen("m-theo").muted));
    });
}

#[test]
fn a_block_from_any_device_silences_the_voice_and_keeps_the_volume() {
    on_big_stack(|| {
        let mut b = bench();
        b.frame(|this| {
            this.active_voice_channel = Some("vc".into());
            this.set_peer_volume("m-theo", 0.4);
        });
        let silenced = |b: &mut Bench| b.window.read(|this, _| this.audio_shared.silenced_peers.lock().contains("m-theo"));
        assert!(!silenced(&mut b));
        says(&mut b, HomeEvent::Blocked(vec![person("theo-id", "Theo")]));
        assert!(silenced(&mut b));
        card(&mut b, Some("m-theo"), None);
        assert!(!shown(&mut b, "Couper pour moi"));
        says(&mut b, HomeEvent::Blocked(vec![]));
        assert!(!silenced(&mut b));
        b.window.read(|this, _| {
            let kept = this.audio_shared.get_peer_listen("m-theo");
            assert!(kept.volume == 0.4 && !kept.muted && !this.store.peer_listen["m-theo"].muted);
        });
    });
}

#[test]
fn on_any_server_a_blocked_person_is_neither_read_nor_heard() {
    on_big_stack(|| {
        let mut b = bench();
        b.frame(|this| {
            *this.place_url.lock() = "https://chez-moi.example".into();
            assert!(!this.is_trusted_rooftop_server());
            this.active_voice_channel = Some("vc".into());
            let room = this.messages.keys().next().cloned().expect("a room");
            let mut line = this.messages[&room][0].clone();
            (line.id, line.author, line.name, line.text) = (9_999, "m-theo".into(), "Le chat".into(), "Coucou".into());
            this.messages.get_mut(&room).expect("a room").push(line);
        });
        let kept_from = |b: &mut Bench| {
            b.window.read(|this, _| (this.is_member_blocked("m-theo"), this.audio_shared.silenced_peers.lock().contains("m-theo")))
        };
        assert_eq!(kept_from(&mut b), (false, false));
        // Naming someone to block still asks for a server that verifies its handles.
        card(&mut b, Some("m-theo"), None);
        assert!(!shown(&mut b, ASK));
        says(&mut b, HomeEvent::Blocked(vec![person("theo-id", "Theo")]));
        assert_eq!(kept_from(&mut b), (true, true));
        assert!(shown(&mut b, "Débloquer"), "and can be unblocked from here");
        b.frame(|this| this.active_modal = None);
        assert!(!reads(&mut b, "Coucou"));
        says(&mut b, HomeEvent::Blocked(vec![]));
        assert!(reads(&mut b, "Coucou"));
    });
}
