//! The rail of servers: dragging in order, folders made, filled, opened, emptied.
use super::*;
use crate::store::{SpaceRailItem, space_rail_slugs};

fn rail_bench() -> Bench {
    let mut b = open_room_sized(1, 1200., 800.);
    b.frame(|this| {
        let front = || "https://new.rooftop.gg".to_string();
        this.http = RooftopHttp::new(front(), front(), front(), None);
        this.store.account_cookie = Some("bench-session".into());
        this.active_view = ActiveView::Home;
        this.spaces = ["Alpha", "Bravo", "Charlie", "Delta"]
            .into_iter()
            .map(|name| crate::home::SpaceEntry {
                slug: name.to_lowercase(),
                name: name.into(),
                kind: "mine".into(),
                talked: 0,
                added: 0,
                access: "public".into(),
                owner: None,
                icon: None,
                banner: None,
                unread: 0,
                mentions: 0,
            })
            .collect();
    });
    b
}

/// « alpha [bravo charlie] delta hub ».
fn rail(b: &Bench) -> String {
    b.window.read(|this, _| assert_eq!(space_rail_slugs(&this.rail_items()), if this.store.space_order.is_empty() { space_rail_slugs(&this.rail_items()) } else { this.store.space_order.clone() }));
    rail_shown(b)
}

/// The same while the list of servers is not all there: what is kept is more than what shows.
fn rail_shown(b: &Bench) -> String {
    b.window.read(|this, _| {
        let one = |item: &SpaceRailItem| match item {
            SpaceRailItem::Server(slug) => slug.clone(),
            SpaceRailItem::Folder(f) => format!("[{}]", f.slugs.join(" ")),
        };
        let items = this.rail_items();
        items.iter().map(one).collect::<Vec<_>>().join(" ")
    })
}

/// The tile of the rail with this name (a menu or the page may say it too, further right).
fn tile(b: &mut Bench, name: &str) -> Bounds<Pixels> {
    labelled_bounds(b, name).into_iter().find(|(_, r)| f32::from(r.origin.x) < 60.).unwrap_or_else(|| panic!("no tile {name}")).1
}

/// Drags a tile onto another, let go so far down it.
fn drag(b: &mut Bench, from: &str, to: &str, down: f32) {
    let (from, to) = (tile(b, from), tile(b, to));
    let start = from.center();
    let end = point(to.center().x, to.origin.y + to.size.height * down);
    b.window.simulate_mouse_move(start);
    b.window.simulate_mouse_down(start, MouseButton::Left);
    for step in 1..=8 {
        let t = step as f32 / 8.;
        b.window.simulate_event(gpui::MouseMoveEvent {
            position: point(start.x + (end.x - start.x) * t, start.y + (end.y - start.y) * t),
            pressed_button: Some(MouseButton::Left),
            modifiers: gpui::Modifiers::default(),
        });
        b.frame(|_| {});
    }
    b.window.simulate_mouse_up(end, MouseButton::Left);
    b.frame(|_| {});
}

fn click(b: &mut Bench, name: &str) {
    let at = tile(b, name).center();
    b.window.simulate_click(at, MouseButton::Left);
    b.frame(|_| {});
}

/// The folder whose settings are open.
fn settings_of(b: &Bench) -> Option<String> {
    b.window.read(|this, _| match &this.active_modal {
        Some(ModalKind::SpaceFolder { id, .. }) => Some(id.clone()),
        _ => None,
    })
}

/// The settings a folder just made opens, left without a name.
fn unnamed(b: &mut Bench) {
    assert!(settings_of(b).is_some(), "a folder just made asks its name");
    click_button(b, "Annuler");
    assert!(settings_of(b).is_none());
}

fn new_folder(b: &mut Bench, slug: &str) {
    b.window.update(|this, _, cx| this.put_space_in_new_folder(slug, cx));
    b.frame(|_| {});
    unnamed(b);
}

#[test]
fn servers_are_dragged_in_order_and_into_folders() {
    on_big_stack(|| {
        let mut b = rail_bench();
        assert_eq!(rail(&b), "alpha bravo charlie delta hub");
        drag(&mut b, "Delta", "Bravo", 0.1);
        assert_eq!(rail(&b), "alpha delta bravo charlie hub", "the top of a server: above it");
        drag(&mut b, "Delta", "Ajouter un serveur", 0.5);
        assert_eq!(rail(&b), "alpha bravo charlie hub delta", "the « + »: under everything");

        drag(&mut b, "Charlie", "Bravo", 0.7);
        unnamed(&mut b);
        assert_eq!(rail(&b), "alpha [bravo charlie] hub delta", "lower on a server: a folder of both");
        drag(&mut b, "Alpha", "Dossier Bravo, Charlie", 0.7);
        assert_eq!(rail(&b), "[bravo charlie alpha] hub delta", "in a closed folder, last");
        assert!(labelled_bounds(&mut b, "Alpha").is_empty(), "closed: its servers have no tile");

        click(&mut b, "Dossier Bravo, Charlie, Alpha");
        drag(&mut b, "Alpha", "Bravo", 0.1);
        assert_eq!(rail(&b), "[alpha bravo charlie] hub delta", "in order within it");
        drag(&mut b, "Bravo", "Delta", 0.1);
        assert_eq!(rail(&b), "[alpha charlie] hub bravo delta", "out of it");
        drag(&mut b, "Dossier Alpha, Charlie", "Delta", 0.8);
        assert_eq!(rail(&b), "hub bravo delta [alpha charlie]", "a whole folder, open");

        drag(&mut b, "Alpha", "Bravo", 0.1);
        drag(&mut b, "Charlie", "Bravo", 0.1);
        assert_eq!(rail(&b), "hub alpha charlie bravo delta", "gone with its last server");
        b.window.read(|this, _| assert!(this.store.space_folders.is_empty() && this.store.space_folders_open.is_empty()));
    });
}

#[test]
fn a_closed_folder_says_what_its_servers_show_and_its_settings_wait_for_a_yes() {
    on_big_stack(|| {
        let mut b = rail_bench();
        drag(&mut b, "Bravo", "Alpha", 0.7);
        unnamed(&mut b);
        b.frame(|this| {
            this.store.notify_badges = true;
            this.spaces.iter_mut().find(|s| s.slug == "bravo").unwrap().mentions = 3;
        });
        assert_eq!(labelled_bounds(&mut b, "Dossier")[0].0, "Dossier Alpha, Bravo, 3 mentions, Bravo · 3 mentions");
        let id = b.window.read(|this, _| this.store.space_folders[0].id.clone());

        b.window.update(|this, _, cx| this.open_space_folder_settings(&id, cx));
        b.frame(|_| {});
        b.window.update(|this, _, cx| this.room_name_input.update(cx, |s, cx| s.emplace("  Jeux ", cx)));
        click_button(&mut b, "Jade");
        b.frame(|_| {});
        b.window.read(|this, _| assert_eq!((this.store.space_folders[0].name.as_str(), this.store.space_folders[0].color.as_str()), ("", "")));
        b.window.update(|this, _, cx| this.submit_space_folder_settings(cx));
        b.window.read(|this, _| assert_eq!((this.store.space_folders[0].name.as_str(), this.store.space_folders[0].color.as_str()), ("Jeux", "#2EE69C")));
        assert_eq!(labelled_bounds(&mut b, "Dossier")[0].0, "Dossier Jeux, 3 mentions, Bravo · 3 mentions, Alpha");

        b.window.update(|this, _, cx| this.mark_space_folder_read(&["alpha".into(), "bravo".into()], cx));
        b.frame(|this| this.take_space_out_of_folder("bravo"));
        assert_eq!(rail(&b), "[alpha] bravo charlie delta hub", "a folder of one stays");
        new_folder(&mut b, "bravo");
        b.frame(|this| this.ungroup_space_folder(&id));
        assert_eq!(rail(&b), "alpha [bravo] charlie delta hub");
    });
}

#[test]
fn the_column_is_the_account_s() {
    use crate::protocol::space_layout::SpaceLayout;
    on_big_stack(|| {
        let mut b = rail_bench();
        let said = |order: &str, at: u64| SpaceLayout {
            order: order.split(' ').map(String::from).collect(),
            folders: vec![crate::store::SpaceFolder { id: "f".into(), name: "Jeux".into(), color: String::new(), slugs: vec!["bravo".into(), "charlie".into()] }],
            at,
        };
        // An older front desk keeps the order alone.
        drag(&mut b, "Delta", "Alpha", 0.1);
        b.frame(|this| {
            assert!(this.store.space_layout_changed && !this.space_layout_on_account);
            this.space_layout_due = None;
            this.space_layout_on_account = true;
            this.on_space_layout(said("hub bravo charlie alpha delta", 50), true);
        });
        assert_eq!(rail(&b), "hub [bravo charlie] alpha delta", "the account's, over this device's");
        b.window.read(|this, _| assert!(!this.store.space_layout_changed && this.store.space_layout_at == 50));

        b.home_evt_tx.send(HomeEvent::SpaceLayout(said("alpha bravo charlie hub delta", 60))).unwrap();
        b.window.update(|this, window, cx| this.drain_home_events(window, cx));
        assert_eq!(rail(&b), "alpha [bravo charlie] hub delta", "changed on another device");
        b.home_evt_tx.send(HomeEvent::Spaces { list: b.window.read(|this, _| this.spaces.clone()), space_order: vec!["delta".into()], hub_left: false }).unwrap();
        b.window.update(|this, window, cx| this.drain_home_events(window, cx));
        assert_eq!(rail(&b), "alpha [bravo charlie] hub delta", "the order alone is for apps without folders");
        b.frame(|this| this.on_space_layout(said("hub bravo charlie alpha delta", 40), false));
        assert_eq!(rail(&b), "alpha [bravo charlie] hub delta", "an older one, late");
        drag(&mut b, "Delta", "Alpha", 0.1);
        b.frame(|this| this.on_space_layout(said("hub bravo charlie alpha delta", 70), false));
        assert_eq!(rail(&b), "delta alpha [bravo charlie] hub", "a change just made here is the last word");

        b.frame(|this| this.forget_space_layout());
        b.window.read(|this, _| assert!(this.store.space_order.is_empty() && this.store.space_folders.is_empty() && this.store.space_layout_at == 0));
    });
}

#[test]
fn a_change_loses_nothing_the_rail_does_not_show() {
    on_big_stack(|| {
        let mut b = rail_bench();
        let mine = b.window.read(|this, _| this.spaces.clone());
        drag(&mut b, "Charlie", "Bravo", 0.7);
        unnamed(&mut b);
        // At the start only the shared server is there.
        b.frame(|this| {
            this.spaces.clear();
            this.space_layout_due = None;
        });
        b.window.update(|this, _, cx| this.put_space_in_new_folder("hub", cx));
        b.frame(|this| {
            assert!(this.space_layout_due.is_none() && this.active_modal.is_none(), "nothing changed before the list came");
            this.spaces = mine[..1].to_vec();
        });
        assert_eq!(rail_shown(&b), "alpha hub");
        new_folder(&mut b, "alpha");
        b.frame(|this| this.spaces = mine);
        assert_eq!(rail(&b), "[alpha] [bravo charlie] delta hub");

        // An older front desk says the order alone: not over a change about to go.
        let list = b.window.read(|this, _| this.spaces.clone());
        b.home_evt_tx.send(HomeEvent::Spaces { list, space_order: vec!["hub".into()], hub_left: false }).unwrap();
        b.window.update(|this, window, cx| this.drain_home_events(window, cx));
        assert_eq!(rail(&b), "[alpha] [bravo charlie] delta hub");
    });
}

#[test]
fn a_folder_name_left_unfinished_is_not_the_next_room_s() {
    on_big_stack(|| {
        let mut b = rail_bench();
        drag(&mut b, "Bravo", "Alpha", 0.7);
        unnamed(&mut b);
        b.window.update(|this, _, cx| {
            // Signed in: a guest makes no room.
            (this.me, this.home_me) = (None, Some("me".into()));
            let id = this.store.space_folders[0].id.clone();
            this.store.space_folders[0].name = "Jeux".into();
            this.open_space_folder_settings(&id, cx);
            this.active_modal = None;
            this.open_create_room(cx);
            assert!(matches!(this.active_modal, Some(ModalKind::CreateRoom)));
            assert_eq!(this.room_name_input.read(cx).as_str(), "");
        });
    });
}

/// With the app's own binding: Enter in a text field is an action, the window's key listener does not hear it.
#[test]
fn enter_saves_the_folder_s_name_and_colour_and_the_account_hears_of_it() {
    on_big_stack(|| {
        let mut b = rail_bench();
        b._app.update(|cx| cx.bind_keys([gpui::KeyBinding::new("enter", SubmitInput, Some(DEFAULT_INPUT_CONTEXT))]));
        drag(&mut b, "Bravo", "Alpha", 0.7);
        unnamed(&mut b);
        let id = b.window.read(|this, _| this.store.space_folders[0].id.clone());
        let kept = |b: &Bench| b.window.read(|this, _| (this.store.space_folders[0].name.clone(), this.store.space_folders[0].color.clone(), this.active_modal.is_some()));

        b.window.update(|this, _, cx| this.open_space_folder_settings(&id, cx));
        b.frame(|_| {});
        b.window.simulate_keystrokes("j e u x enter");
        assert_eq!(kept(&b), ("jeux".into(), String::new(), false), "typed, then Enter");

        b.window.update(|this, _, cx| this.open_space_folder_settings(&id, cx));
        b.frame(|_| {});
        click_button(&mut b, "Jade");
        b.frame(|_| {});
        b.window.simulate_keystrokes("enter");
        assert_eq!(kept(&b), ("jeux".into(), "#2EE69C".into(), false), "a colour, then Enter");

        b.window.update(|this, _, cx| this.open_space_folder_settings(&id, cx));
        b.frame(|_| {});
        click_button(&mut b, "Sans couleur");
        click_button(&mut b, "Enregistrer");
        assert_eq!(kept(&b), ("jeux".into(), String::new(), false), "the button");

        while b.home_rx.try_recv().is_ok() {}
        b.window.update(|this, _, _| {
            (this.home_live, this.space_layout_on_account) = (true, true);
            this.send_space_layout_if_due(std::time::Instant::now() + std::time::Duration::from_secs(1));
        });
        let Ok(HomeCommand::SpaceLayout { order, folders }) = b.home_rx.try_recv() else { panic!("the account heard nothing") };
        assert_eq!(order.join(" "), "alpha bravo charlie delta hub");
        assert_eq!((folders.len(), folders[0].name.as_str(), folders[0].slugs.join(" ")), (1, "jeux", "alpha bravo".to_string()));
    });
}

/// The account's column, with these folders.
fn said(at: u64, folders: &[(&str, &str)]) -> crate::protocol::space_layout::SpaceLayout {
    crate::protocol::space_layout::SpaceLayout {
        order: "alpha bravo charlie delta hub".split(' ').map(String::from).collect(),
        folders: folders
            .iter()
            .map(|(id, slugs)| crate::store::SpaceFolder { id: (*id).into(), name: String::new(), color: String::new(), slugs: slugs.split(' ').map(String::from).collect() })
            .collect(),
        at,
    }
}

#[test]
fn a_folder_just_made_asks_its_name_and_no_other_change_does() {
    on_big_stack(|| {
        let mut b = rail_bench();
        b._app.update(|cx| cx.bind_keys([gpui::KeyBinding::new("enter", SubmitInput, Some(DEFAULT_INPUT_CONTEXT))]));
        drag(&mut b, "Delta", "Alpha", 0.1);
        assert_eq!(settings_of(&b), None, "put in order");
        drag(&mut b, "Bravo", "Alpha", 0.7);
        let id = b.window.read(|this, _| this.store.space_folders[0].id.clone());
        assert_eq!(settings_of(&b), Some(id.clone()), "a server on another");
        b.window.simulate_keystrokes("j e u x enter");
        b.window.read(|this, _| assert_eq!(this.store.space_folders[0].name, "jeux", "the field had the keys"));
        assert_eq!(settings_of(&b), None);
        b.frame(|_| {});
        b.window.update(|this, window, _| assert!(this.root_focus.is_focused(window), "the keys go back to the app"));

        drag(&mut b, "Charlie", "Dossier jeux", 0.7);
        assert_eq!((rail(&b).as_str(), settings_of(&b)), ("delta [alpha bravo charlie] hub", None), "in a folder already there");
        b.window.update(|this, _, cx| this.move_folder_first(&id, cx));
        b.frame(|this| this.take_space_out_of_folder("charlie"));
        assert_eq!(settings_of(&b), None, "moved, taken out");

        b.window.update(|this, _, cx| this.put_space_in_new_folder("delta", cx));
        b.frame(|_| {});
        let made = b.window.read(|this, _| this.space_folder_id_of("delta"));
        assert!(made.is_some() && settings_of(&b) == made, "« Nouveau dossier »");
        b.window.simulate_keystrokes("x");
        b.window.update(|this, _, cx| this.close_active_modal(cx));
        b.window.read(|this, _| assert!(this.store.space_folders.iter().any(|f| Some(&f.id) == made.as_ref() && f.name.is_empty()), "left: the folder stays, without a name"));

        b.frame(|this| {
            this.space_layout_due = None;
            this.on_space_layout(said(90, &[("other", "bravo charlie")]), false);
        });
        assert_eq!((rail(&b).as_str(), settings_of(&b)), ("alpha [bravo charlie] delta hub", None), "made on another device");
        b.frame(|this| this.on_space_layout(said(95, &[("other2", "bravo charlie")]), true));
        assert_eq!(settings_of(&b), None, "come with the connection");
    });
}

#[test]
fn the_account_answering_does_not_disturb_the_name_being_written() {
    on_big_stack(|| {
        let mut b = rail_bench();
        drag(&mut b, "Charlie", "Bravo", 0.7);
        let id = settings_of(&b).expect("open");
        let writing = |b: &Bench| b.window.read(|this, cx| this.room_name_input.read(cx).as_str().to_string());
        b.window.simulate_keystrokes("j e");
        // Sent; an older column was on its way, then the account says this one back, with one from elsewhere first.
        b.frame(|this| {
            this.space_layout_due = None;
            this.on_space_layout(said(50, &[]), false);
        });
        assert_eq!((settings_of(&b), writing(&b)), (Some(id.clone()), "je".into()));
        b.frame(|this| this.on_space_layout(said(60, &[("other", "alpha"), (&id, "bravo charlie")]), false));
        b.window.simulate_keystrokes("u x");
        assert_eq!((settings_of(&b), writing(&b)), (Some(id.clone()), "jeux".into()));
        b.window.update(|this, _, cx| this.submit_space_folder_settings(cx));
        b.window.read(|this, _| {
            let names: Vec<_> = this.store.space_folders.iter().map(|f| (f.id.as_str(), f.name.as_str())).collect();
            assert_eq!(names, [("other", ""), (id.as_str(), "jeux")], "that folder and no other");
        });

        // Undone elsewhere while its settings are open.
        b.window.update(|this, _, cx| this.open_space_folder_settings(&id, cx));
        b.frame(|this| {
            this.space_layout_due = None;
            this.on_space_layout(said(70, &[("other", "alpha")]), false);
        });
        assert_eq!(settings_of(&b), None, "its settings go with it");
        b.window.read(|this, _| assert!(this.space_layout_due.is_none() && this.store.space_folders.len() == 1));
    });
}

#[test]
fn self_hosted_only_rail_hides_hosted_hub_until_signed_in() {
    on_big_stack(|| {
        let mut b = open_room_sized(1, 1200., 800.);
        let custom = crate::store::SavedCustomServer {
            url: "https://chat.selfhosted.example".into(),
            name: "SelfHost".into(),
            icon: None,
            banner: None,
            invite: None,
            password: None,
            account_cookie: None,
            account_name: None,
            carried_photo: None,
            added_at_ms: 1,
        };
        let custom_slug = custom.slug();
        b.frame(|this| {
            let front = || "https://new.rooftop.gg".to_string();
            this.http = RooftopHttp::new(front(), front(), front(), None);
            this.store.account_cookie = None;
            this.home_me = None;
            this.store.custom_servers = vec![custom.clone()];
        });
        assert_eq!(
            rail_shown(&b),
            custom_slug,
            "without a Rooftop account, the hosted hub tile must stay hidden"
        );
        b.frame(|this| {
            this.store.account_cookie = Some("bench-session".into());
        });
        assert_eq!(
            rail_shown(&b),
            format!("hub {custom_slug}"),
            "signing into a Rooftop account reveals the hosted hub alongside self-hosted servers"
        );
    });
}
