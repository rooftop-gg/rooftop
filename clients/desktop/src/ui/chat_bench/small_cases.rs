//! The small windows that joined a page (lot 10): a category in « Nouveau salon », one info panel for a friend or a
//! group, the friends on Messages, the crate on the Loots page, drawing in the feedback window, a picture's description.
use super::*;
use crate::ui::group_ask::{GroupAct, GroupAsk};
use crate::ui::room::{FriendsFilter, friends_for};
use crate::ui::room_rules::{RoomDraft, RoomKind};
use crate::ui::shot_marks::{Mark, MarkTool};

/// Someone signed in who manages the channels of a place with two categories, or who does not.
fn place(manages: bool) -> Bench {
    let mut b = open_room(3);
    b._app.update(|cx| {
        cx.bind_keys([
            gpui::KeyBinding::new("enter", SubmitInput, Some(DEFAULT_INPUT_CONTEXT)),
            gpui::KeyBinding::new("escape", ClosePop, None),
        ])
    });
    b.frame(move |this| {
        (this.me, this.home_me) = (None, Some("me".into()));
        this.server_caps = Some(crate::protocol::PlaceCapabilities { manage_channels: manages, ..Default::default() });
        this.categories = [("c1", "Jeux"), ("c2", "Travail")]
            .map(|(id, name)| serde_json::from_value(serde_json::json!({ "id": id, "name": name })).unwrap())
            .to_vec();
    });
    b
}

fn commands(b: &mut Bench) -> Vec<NetCommand> {
    std::iter::from_fn(|| b.net_rx.try_recv().ok()).collect()
}

fn asked_home(b: &mut Bench) -> Vec<HomeCommand> {
    std::iter::from_fn(|| b.home_rx.try_recv().ok()).collect()
}

fn field(b: &Bench, of: impl Fn(&RooftopApp) -> Entity<EditableTextState>) -> String {
    b.window.read(|this, cx| of(this).read(cx).as_str().to_string())
}

fn draft(b: &Bench) -> RoomDraft {
    b.window.read(|this, _| this.room_draft.clone())
}

fn channel(id: &str, name: &str, kind: &str) -> Channel {
    serde_json::from_value(serde_json::json!({ "id": id, "name": name, "kind": kind })).unwrap()
}

#[test]
fn a_cancelled_room_leaves_nothing_to_the_next_one() {
    on_big_stack(|| {
        let mut b = place(true);
        b.window.update(|this, _, cx| this.open_create_room_in_category(Some("c2".into()), true, cx));
        b.frame(|_| {});
        b.window.simulate_keystrokes("r a i d");
        b.window.update(|this, _, cx| this.room_topic_input.update(cx, |s, cx| s.emplace("ce soir", cx)));
        assert_eq!(field(&b, |this| this.room_name_input.clone()), "raid");
        assert_eq!(draft(&b).category.as_deref(), Some("c2"), "the category of the + touched is picked");
        assert_eq!(draft(&b).kind, RoomKind::Text);
        click_button(&mut b, "Annuler");
        assert!(b.window.read(|this, _| this.active_modal.is_none()));
        assert!(!commands(&mut b).iter().any(|c| matches!(c, NetCommand::CreateRoom { .. })));

        b.window.update(|this, _, cx| this.open_create_room(cx));
        b.frame(|_| {});
        assert_eq!(field(&b, |this| this.room_name_input.clone()), "");
        assert_eq!(field(&b, |this| this.room_topic_input.clone()), "", "the topic of the cancelled room came back");
        assert_eq!(draft(&b), RoomDraft::default());
    });
}

#[test]
fn a_category_is_made_and_renamed_in_the_room_window_by_who_manages_channels() {
    on_big_stack(|| {
        let mut b = place(true);
        b.window.update(|this, _, cx| this.open_create_room(cx));
        click_button(&mut b, "Catégorie");
        let seen = buttons(&mut b);
        assert!(seen.iter().any(|l| l == "Créer la catégorie") && !seen.iter().any(|l| l == "Aucune"), "{seen:?}");
        b.window.simulate_keystrokes("enter");
        assert!(b.window.read(|this, _| this.active_modal.is_some()), "a category needs a name");
        b.window.update(|this, _, cx| this.room_name_input.update(cx, |s, cx| s.emplace("Films", cx)));
        click_button(&mut b, "Créer la catégorie");
        let sent = format!("{:?}", commands(&mut b));
        assert!(sent.contains("create") && sent.contains("Films") && !sent.contains("CreateRoom"), "{sent}");

        b.window.update(|this, _, cx| this.open_category_modal(Some(("c1".into(), "Jeux".into())), cx));
        let seen = buttons(&mut b);
        assert!(seen.iter().any(|l| l == "Renommer") && !seen.iter().any(|l| l == "Texte" || l == "Vocal"), "no kind to choose: {seen:?}");
        assert_eq!(field(&b, |this| this.room_name_input.clone()), "Jeux");
        b.window.update(|this, _, cx| this.room_name_input.update(cx, |s, cx| s.emplace("Parties", cx)));
        click_button(&mut b, "Renommer");
        let sent = format!("{:?}", commands(&mut b));
        assert!(sent.contains("rename") && sent.contains("c1") && sent.contains("Parties"), "{sent}");

        let mut b = place(false);
        b.window.update(|this, _, cx| this.open_create_room(cx));
        let seen = buttons(&mut b);
        assert!(!seen.iter().any(|l| l == "Catégorie"), "no category without the right: {seen:?}");
    });
}

#[test]
fn a_topic_goes_to_the_text_room_of_a_category_and_a_refused_room_forgets_it() {
    on_big_stack(|| {
        for refused in [None, Some(("name_taken", None)), Some(("slow_down", Some(5)))] {
            let mut b = place(true);
            b.window.update(|this, _, cx| this.open_create_room_in_category(Some("c1".into()), true, cx));
            b.frame(|_| {});
            b.window.update(|this, _, cx| {
                this.room_name_input.update(cx, |s, cx| s.emplace("raid", cx));
                this.room_topic_input.update(cx, |s, cx| s.emplace("ce soir", cx));
            });
            b.window.simulate_keystrokes("enter");
            let made = commands(&mut b);
            assert!(
                made.iter().any(|c| matches!(c, NetCommand::CreateRoom { name, text_only: true, closed: false, category_id: Some(cat), .. } if name == "raid" && cat == "c1")),
                "Enter creates it: {made:?}"
            );
            assert!(!made.iter().any(|c| matches!(c, NetCommand::SetTopic { .. })), "no room yet to give a topic to");
            let _rt_guard = b._rt.enter();
            b.window.update(|this, window, cx| {
                if let Some((code, wait)) = refused {
                    this.on_net_event(NetEvent::ServerError { code: code.into(), wait, channel: None }, window, cx);
                }
                this.on_channels(vec![channel(ROOM, "Général", "text"), channel("new", "raid", "text")], cx);
            });
            drop(_rt_guard);
            let after = commands(&mut b);
            let given = after.iter().any(|c| matches!(c, NetCommand::SetTopic { channel, topic } if channel == "new" && topic == "ce soir"));
            assert_eq!(given, refused.is_none(), "refused: {refused:?}, {after:?}");
        }
    });
}

#[test]
fn only_text_rooms_can_be_encrypted() {
    let mut d = RoomDraft::default();
    d.set_kind(RoomKind::Text);
    d.set_encrypted(true);
    assert!(d.encrypted);
    d.set_kind(RoomKind::Voice);
    assert!(!d.encrypted);
}

/// A group of three that `owner` runs, on screen with its panel.
fn group(owner: &str) -> Bench {
    let mut b = dm_dock_bench();
    let owner = owner.to_string();
    b._app.update(|cx| {
        cx.bind_keys([
            gpui::KeyBinding::new("enter", SubmitInput, Some(DEFAULT_INPUT_CONTEXT)),
            gpui::KeyBinding::new("escape", ClosePop, None),
        ])
    });
    b.frame(move |this| {
        this.dm_groups = vec![
            serde_json::from_value(serde_json::json!({
                "id": "g:1", "name": "Soirée", "owner": owner,
                "people": [{ "id": "me", "name": "Moi" }, { "id": "f0", "name": "Ami 0" }, { "id": "f1", "name": "Ami 1" }],
            }))
            .unwrap(),
        ];
        this.active_view = ActiveView::Dm { with: "g:1".into() };
        this.store.dm_info_panel = Some(true);
    });
    b.frame(|_| {});
    asked_home(&mut b);
    b
}

fn left_or_changed(b: &mut Bench) -> Vec<HomeCommand> {
    asked_home(b)
        .into_iter()
        .filter(|c| matches!(c, HomeCommand::LeaveGroup(_) | HomeCommand::KickGroup { .. } | HomeCommand::TransferGroup { .. }))
        .collect()
}

#[test]
fn leaving_a_group_taking_out_or_giving_it_away_asks_first() {
    on_big_stack(|| {
        let mut b = group("me");
        click_button(&mut b, "Quitter le groupe");
        assert!(left_or_changed(&mut b).is_empty(), "nothing leaves before the answer");
        click_button(&mut b, "Annuler");
        assert!(b.window.read(|this, _| this.group_ask.is_none()));
        assert!(left_or_changed(&mut b).is_empty());
        click_button(&mut b, "Quitter le groupe");
        click_button(&mut b, "Quitter");
        assert!(matches!(&left_or_changed(&mut b)[..], [HomeCommand::LeaveGroup(g)] if g == "g:1"));

        b.window.update(|this, _, cx| this.ask_group(GroupAsk { group: "g:1".into(), what: GroupAct::Remove("f0".into()) }, cx));
        click_button(&mut b, "Retirer");
        assert!(matches!(&left_or_changed(&mut b)[..], [HomeCommand::KickGroup { group, who }] if group == "g:1" && who == "f0"));
        b.window.update(|this, _, cx| this.ask_group(GroupAsk { group: "g:1".into(), what: GroupAct::Give("f1".into()) }, cx));
        click_button(&mut b, "Transférer");
        assert!(matches!(&left_or_changed(&mut b)[..], [HomeCommand::TransferGroup { group, to }] if group == "g:1" && to == "f1"));
    });
}

#[test]
fn a_question_about_someone_gone_or_a_panel_closed_is_no_longer_asked() {
    on_big_stack(|| {
        let mut b = group("me");
        b.window.update(|this, _, cx| this.ask_group(GroupAsk { group: "g:1".into(), what: GroupAct::Remove("f0".into()) }, cx));
        assert!(buttons(&mut b).iter().any(|l| l == "Retirer"));
        b.frame(|this| this.dm_groups[0].people.retain(|p| p.id != "f0"));
        assert!(!buttons(&mut b).iter().any(|l| l == "Retirer"), "Ami 0 left meanwhile");
        b.window.update(|this, _, cx| {
            this.ask_group(GroupAsk { group: "g:1".into(), what: GroupAct::Leave }, cx);
            this.close_info_panel(cx);
            assert!(this.group_ask.is_none());
        });

        // Someone who does not run it can only leave.
        let mut b = group("f0");
        let seen = buttons(&mut b);
        assert!(seen.iter().any(|l| l == "Quitter le groupe"), "{seen:?}");
        assert!(!seen.iter().any(|l| l.starts_with("Retirer du groupe") || l.starts_with("Transférer la gestion")), "{seen:?}");
    });
}

#[test]
fn a_group_is_renamed_in_its_panel_with_enter() {
    on_big_stack(|| {
        let mut b = group("me");
        click_button(&mut b, "Renommer le groupe");
        b.frame(|_| {});
        b.window.update(|this, _, cx| this.group_rename_input.update(cx, |s, cx| s.emplace("Raid", cx)));
        b.window.simulate_keystrokes("enter");
        let sent = format!("{:?}", asked_home(&mut b));
        assert!(sent.contains("Raid"), "{sent}");
        assert!(b.window.read(|this, _| this.group_renaming.is_none()));
    });
}

#[test]
fn messages_with_nothing_open_lists_the_friends_and_keeps_its_two_buttons() {
    on_big_stack(|| {
        let mut b = dm_dock_bench();
        b.frame(|this| {
            this.friends[1].online = false;
            (this.active_view, this.left_tab) = (ActiveView::Place, LeftTab::Friends);
            (this.home_synced, this.home_live) = (true, true);
            this.blocked_users = vec![serde_json::from_value(serde_json::json!({ "id": "x", "name": "Pénible" })).unwrap()];
        });
        let seen = buttons(&mut b);
        for word in ["En ligne (2)", "Tous (3)", "En attente (0)", "Bloqués (1)", "Lancer un salon vocal", "Ajouter un ami"] {
            assert!(seen.iter().any(|l| l == word), "{word} in {seen:?}");
        }
        click_button(&mut b, "Bloqués (1)");
        click_button(&mut b, "Débloquer Pénible");
        let sent = format!("{:?}", asked_home(&mut b));
        assert!(sent.contains("\"x\""), "{sent}");

        b.frame(|this| {
            this.friends.clear();
            this.blocked_users.clear();
        });
        let seen = buttons(&mut b);
        assert!(!seen.iter().any(|l| l.starts_with("En ligne (")), "nobody to sort: {seen:?}");
        assert!(seen.iter().any(|l| l == "Lancer un salon vocal") && seen.iter().any(|l| l == "Ajouter un ami"), "{seen:?}");
    });
}

#[test]
fn friends_online_come_first_then_by_name() {
    let person = |id: &str, name: &str, online: bool| -> FriendPerson {
        serde_json::from_value(serde_json::json!({ "id": id, "name": name, "online": online })).unwrap()
    };
    let all = [person("1", "zoé", true), person("2", "Bob", false), person("3", "Anna", true), person("4", "alex", false)];
    let names = |f| friends_for(f, &all).into_iter().map(|p| p.name).collect::<Vec<_>>();
    assert_eq!(names(FriendsFilter::Online), ["Anna", "zoé"]);
    assert_eq!(names(FriendsFilter::All), ["Anna", "zoé", "alex", "Bob"]);
}

#[test]
fn a_crate_opens_on_the_loots_page_with_the_badge_s_name_and_the_collection_under_it() {
    on_big_stack(|| {
        let mut b = dm_dock_bench();
        b.frame(|this| {
            this.active_view = ActiveView::Loot;
            this.inventory = serde_json::from_value(serde_json::json!({ "badges": [{ "id": "o4b", "earnedAt": 1_765_000_000_000u64 }] })).unwrap();
            this.loot_revealed_crate = Some(
                serde_json::from_value(serde_json::json!({
                    "id": "k1", "kind": "badge", "rewardType": "badge", "rewardId": this.inventory.badges[0].id, "openedAt": 1,
                }))
                .unwrap(),
            );
            this.loot_phase = LootPhase::Revealed;
        });
        b.frame(|_| {});
        let seen = buttons(&mut b);
        for word in ["Voir ma collection", "Masquer du profil"] {
            assert!(seen.iter().any(|l| l == word), "{word} in {seen:?}");
        }
        click_button(&mut b, "Voir ma collection");
        b.window.read(|this, _| {
            assert!(this.loot_revealed_crate.is_none());
            assert!(matches!(this.active_view, ActiveView::Loot), "still on the page");
        });
    });
}

/// The feedback window open on a white picture.
fn feedback_with_a_picture() -> Bench {
    let mut b = open_room(3);
    b.window.update(|this, _, cx| {
        this.finish_open_feedback_modal(Err("no screen here".into()), cx);
        let white = image::RgbaImage::from_pixel(400, 200, image::Rgba([255, 255, 255, 255]));
        let (url, thumb) = os_shell::encode_feedback_image(image::DynamicImage::ImageRgba8(white)).unwrap();
        this.push_feedback_shot(url, thumb, true);
    });
    b.frame(|_| {});
    b
}

fn marks(b: &Bench) -> Vec<Mark> {
    b.window.read(|this, _| this.feedback_shots[0].marks.clone())
}

fn drag_on_the_picture(b: &mut Bench, from: (f32, f32), to: (f32, f32)) {
    let at = labelled_bounds(b, "Entourer")
        .into_iter()
        .chain(labelled_bounds(b, "Masquer"))
        .map(|(_, at)| at)
        .max_by(|a, c| f32::from(a.size.height).total_cmp(&f32::from(c.size.height)))
        .expect("the picture one draws on");
    assert!(at.size.height > px(80.), "{at:?}");
    let spot = |(x, y): (f32, f32)| point(at.origin.x + at.size.width * x, at.origin.y + at.size.height * y);
    b.window.simulate_mouse_move(spot(from));
    b.window.simulate_mouse_down(spot(from), MouseButton::Left);
    b.window.simulate_event(gpui::MouseMoveEvent { position: spot(to), pressed_button: Some(MouseButton::Left), modifiers: Default::default() });
    // Nothing painted meanwhile: a quick stroke counts too.
    b.window.simulate_mouse_up(spot(to), MouseButton::Left);
    b.window.draw();
}

#[test]
fn one_circles_and_hides_on_the_capture_inside_the_feedback_window() {
    on_big_stack(|| {
        let mut b = feedback_with_a_picture();
        drag_on_the_picture(&mut b, (0.2, 0.2), (0.4, 0.4));
        click_button(&mut b, "Masquer");
        drag_on_the_picture(&mut b, (0.6, 0.2), (0.9, 0.8));
        let drawn = marks(&b);
        assert_eq!(drawn.iter().map(|m| m.tool).collect::<Vec<_>>(), [MarkTool::Circle, MarkTool::Hide]);
        // A click without a move draws nothing.
        drag_on_the_picture(&mut b, (0.5, 0.5), (0.5, 0.5));
        assert_eq!(marks(&b).len(), 2);
        click_button(&mut b, "Annuler le dernier trait");
        assert_eq!(marks(&b), drawn[..1]);
        click_button(&mut b, "Effacer tout ce qui est dessiné");
        assert!(marks(&b).is_empty());
    });
}

#[test]
fn a_picture_is_described_beside_it_and_the_files_stay() {
    on_big_stack(|| {
        let mut b = place(true);
        b.frame(|this| {
            this.active_view = ActiveView::Room { channel_id: ROOM.into(), read_only: false };
            let file = |id| StagedAttachment {
                id,
                name: format!("photo{id}.png"),
                mime: "image/png",
                bytes: Arc::new(vec![1, 2, 3]),
                disk_path: None,
                size: 3,
                is_image: true,
                is_video: false,
                thumb: None,
                width: 40,
                height: 30,
                duration_sec: None,
                spoiler: false,
                alt: None,
                hd: false,
                orig_bytes: None,
                orig_name: None,
                orig_mime: None,
                orig_size: 3,
            };
            this.writing.staged_files = vec![file(1), file(2)];
            this.writing.staged_for = this.thread_key_at(&At::Main);
        });
        b.frame(|_| {});
        // Clicking the Edit button opens the on-demand inline editor with the alt-text field.
        let edits = labelled_bounds(&mut b, "Modifier");
        assert_eq!(edits.len(), 2);
        b.window.simulate_click(edits[0].1.center(), MouseButton::Left);
        b.frame(|_| {});
        let focus = |b: &mut Bench| {
            b.window.update(|this, window, cx| {
                let input = this.writing.alt_inputs[&1].clone();
                window.focus(&input.focus_handle(cx), cx);
            });
            b.frame(|_| {});
        };
        let alts = |b: &Bench| b.window.read(|this, _| this.writing.staged_files.iter().map(|f| f.alt.clone()).collect::<Vec<_>>());
        focus(&mut b);
        b.window.simulate_keystrokes("c h a t");
        assert_eq!(alts(&b), [Some("chat".to_string()), None]);
        for key in ["enter", "escape"] {
            focus(&mut b);
            b.window.simulate_keystrokes(key);
            b.frame(|_| {});
            assert_eq!(alts(&b), [Some("chat".to_string()), None], "{key} keeps the files and the words");
            assert!(b.window.update(|this, window, cx| !this.describing_a_file(&At::Main, window, cx)), "{key} goes back to the message");
        }
        assert!(!commands(&mut b).iter().any(|c| format!("{c:?}").contains("chat")), "nothing was sent");
        let spoiler = labelled_bounds(&mut b, "Marquer comme spoiler");
        assert_eq!(spoiler.len(), 2);
        b.window.simulate_click(spoiler[0].1.center(), MouseButton::Left);
        assert_eq!(b.window.read(|this, _| this.writing.staged_files.iter().filter(|f| f.spoiler).count()), 1);
        b.window.update(|this, _, cx| this.remove_staged_file(&At::Main, 1, cx));
        b.frame(|_| {});
        assert_eq!(b.window.read(|this, _| this.writing.alt_inputs.keys().copied().collect::<Vec<_>>()), [2], "its field goes with it");
    });
}

#[test]
fn leaving_from_a_short_window_shows_the_whole_question() {
    on_big_stack(|| {
        let mut b = group("me");
        // The list overflows, but leaving never requires scrolling it.
        b.window.simulate_resize(size(px(1200.), px(560.)));
        b.frame(|_| {});
        b.frame(|_| {});
        assert!(b.window.read(|this, _| this.dm_info_scroll.max_offset().y) > px(0.), "the panel scrolls");
        let list = b.window.read(|this, _| this.dm_info_scroll.bounds());
        let leave = labelled_bounds(&mut b, "Quitter le groupe")[0].1;
        assert!(leave.origin.y >= list.bottom() && leave.bottom() <= px(560.), "{leave:?}");
        click_button(&mut b, "Quitter le groupe");
        b.frame(|_| {});
        b.frame(|_| {});
        assert_eq!(b.window.read(|this, _| this.dm_info_scroll.offset().y), px(0.));
        let panel = b.window.read(|this, _| this.dm_info_scroll.bounds());
        for label in ["Annuler", "Quitter"] {
            let found = labelled_bounds(&mut b, label);
            let (_, at) = found.iter().find(|(l, _)| l == label).unwrap_or_else(|| panic!("{label} in {found:?}"));
            assert!(at.origin.y >= panel.bottom() && at.bottom() <= px(560.), "{label} at {at:?} below {panel:?}");
        }
    });
}
