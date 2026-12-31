//! Leaving a server, from its menu and from « Découvrir », against a small server of this test.
use super::*;
use std::io::{BufRead, BufReader, Read, Write};
use std::sync::Mutex;

const HUB_TEXT: &str = "Tu ne recevras plus ses notifications. Tu peux revenir quand tu veux.";
const PRIVATE_TEXT: &str = "Tu ne recevras plus ses notifications. Il faudra une invitation pour revenir.";
const ROLE_TEXT: &str = "Tu perdras ton rôle.";

/// Gives a pass, lets anyone leave, and keeps the name of each server left (the first word of its address).
fn service() -> (String, Arc<Mutex<Vec<String>>>) {
    let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
    let url = format!("http://localhost:{}", listener.local_addr().unwrap().port());
    let left = Arc::new(Mutex::new(Vec::new()));
    let kept = left.clone();
    std::thread::spawn(move || {
        for sock in listener.incoming().flatten() {
            let mut sock = BufReader::new(sock);
            let (mut first, mut host, mut long) = (String::new(), String::new(), 0usize);
            sock.read_line(&mut first).unwrap();
            loop {
                let mut head = String::new();
                if sock.read_line(&mut head).unwrap() == 0 || head == "\r\n" {
                    break;
                }
                let head = head.to_ascii_lowercase();
                if let Some(n) = head.strip_prefix("content-length:") {
                    long = n.trim().parse().unwrap();
                } else if let Some(h) = head.strip_prefix("host:") {
                    host = h.trim().split('.').next().unwrap().to_string();
                }
            }
            sock.read_exact(&mut vec![0; long]).unwrap();
            let answer = if first.starts_with("POST /account/token ") { r#"{"token":"pass"}"# } else { "{}" };
            if first.starts_with("POST /api/leave ") {
                kept.lock().unwrap().push(host);
            }
            let _ = write!(sock.get_mut(), "HTTP/1.1 200 OK\r\ncontent-length: {}\r\nconnection: close\r\n\r\n{answer}", answer.len());
        }
    });
    (url, left)
}

fn me(admin: bool, roles: &[&str]) -> Member {
    serde_json::from_value(serde_json::json!({ "id": "me", "name": "Moi", "admin": admin, "player": true, "roleIds": roles })).expect("a member")
}

fn entry(slug: &str, name: &str, kind: &str, access: &str) -> crate::home::SpaceEntry {
    serde_json::from_value(serde_json::json!({ "slug": slug, "name": name, "kind": kind, "access": access })).expect("a server of the list")
}

/// Signed in, looking at the server `slug`, with the shared one, a private one and a public one on the list.
fn at_server(url: &str, slug: &str, who: Member) -> Bench {
    let mut b = open_room_sized(1, 1200., 800.);
    let public = |slug: &str, name: &str| rooftop_net::account::PublicPlace {
        slug: slug.into(),
        name: name.into(),
        address: format!("http://{slug}.localhost"),
        ..Default::default()
    };
    let places = vec![public("hub", "Rooftop"), public("jardin", "Jardin"), public("ailleurs", "Ailleurs")];
    b.frame(|this| {
        this.http = RooftopHttp::new(url.into(), url.into(), url.into(), Some("rooftop.session_token=a".into()));
        this.store.account_cookie = Some("rooftop.session_token=a".into());
        this.store.hub_left = false;
        this.spaces = vec![entry("hub", "Rooftop", "mine", "public"), entry("atelier", "Atelier", "mine", "private"), entry("jardin", "Jardin", "recent", "public")];
        this.active_server_url = this.space_url(slug).unwrap();
        this.members.insert("me".into(), who);
        this.directory.places = Some(places);
    });
    b
}

fn menu_of(b: &mut Bench, slug: &str) {
    let kind = menu::MenuKind::SpaceMenu(slug.into());
    b.frame(|this| this.open_menu_at("space", kind, point(px(64.), px(120.)), false));
}

fn seen(b: &mut Bench, label: &str) -> bool {
    labelled_bounds(b, label).iter().any(|(l, _)| l == label)
}

fn press(b: &mut Bench, label: &str) {
    let _rt_guard = b._rt.enter();
    let at = labelled_bounds(b, label).into_iter().rfind(|(l, _)| l == label).unwrap_or_else(|| panic!("no {label}")).1.center();
    b.window.simulate_click(at, MouseButton::Left);
    b.window.draw();
}

fn wait_left(b: &mut Bench, slug: &'static str) {
    assert!(b.settle(|this| this.leaving_space_slug.is_none() && !this.is_in_space(slug)), "{slug} was not left");
    b.frame(|_| {});
}

/// The row of `name` in « Découvrir »: whether one may leave it, and enter it again.
fn discover_row(b: &mut Bench, name: &str) -> (bool, bool) {
    b.frame(|this| this.active_view = ActiveView::Discover);
    (seen(b, &format!("Plus : {name}")), seen(b, &format!("Rejoindre : {name}")))
}

#[test]
fn members_and_admins_may_leave_any_server_and_its_owner_none() {
    on_big_stack(|| {
        for slug in ["hub", "atelier"] {
            for (who, may, role) in [(me(false, &[]), true, false), (me(false, &["admin"]), true, true), (me(false, &["mod"]), true, true), (me(true, &[]), false, false)] {
                let mut b = at_server("http://localhost:9", slug, who.clone());
                let case = format!("{slug} {:?} admin={}", who.role_ids, who.admin);
                menu_of(&mut b, slug);
                assert_eq!(seen(&mut b, "Quitter le serveur"), may, "menu: {case}");
                b.frame(|this| this.close_menu());
                if slug == "hub" {
                    assert_eq!(discover_row(&mut b, "Rooftop"), (may, false), "Découvrir: {case}");
                }
                // The same from another server, by what was last seen of this one.
                b.frame(|this| {
                    let url = std::mem::take(&mut this.active_server_url);
                    let snap = CachedSpace { me: Some("me".into()), members: std::mem::take(&mut this.members), ..CachedSpace::default() };
                    this.space_cache.insert(&url, snap, None);
                });
                menu_of(&mut b, slug);
                assert_eq!(seen(&mut b, "Quitter le serveur"), may, "menu, from elsewhere: {case}");
                if may {
                    press(&mut b, "Quitter le serveur");
                    assert_eq!(seen(&mut b, ROLE_TEXT), role, "{case}");
                    assert!(seen(&mut b, if slug == "hub" { HUB_TEXT } else { PRIVATE_TEXT }), "{case}");
                }
            }
        }
        // Never seen here, but the list says it is ours.
        let mut b = at_server("http://localhost:9", "atelier", me(false, &[]));
        b.frame(|this| this.spaces[0].owner = Some(true));
        menu_of(&mut b, "hub");
        assert!(!seen(&mut b, "Quitter le serveur"));
        // Signed out, there is nothing to leave.
        b.frame(|this| {
            this.close_menu();
            this.spaces[0].owner = None;
            this.store.account_cookie = None;
        });
        assert!(!discover_row(&mut b, "Rooftop").0);
    });
}

#[test]
fn net_loopback_an_admin_leaves_the_shared_server_from_its_menu_once_sure() {
    on_big_stack(|| {
        let (url, left) = service();
        let mut b = at_server(&url, "hub", me(false, &["admin"]));
        menu_of(&mut b, "hub");
        press(&mut b, "Quitter le serveur");
        assert!(seen(&mut b, "Quitter Rooftop ?"));
        press(&mut b, "Annuler");
        assert!(!seen(&mut b, "Quitter Rooftop ?"));
        assert!(b.window.read(|this, _| this.active_modal.is_none() && this.leaving_space_slug.is_none() && this.is_in_space("hub")));

        menu_of(&mut b, "hub");
        press(&mut b, "Quitter le serveur");
        press(&mut b, "Quitter");
        wait_left(&mut b, "hub");
        assert_eq!(*left.lock().unwrap(), ["hub"]);
        b.window.read(|this, _| {
            assert!(this.store.hub_left && this.active_modal.is_none() && this.active_server_url.is_empty());
            assert_eq!(this.active_view, ActiveView::Home);
            assert!(!this.rail_spaces().iter().any(|s| s.slug == "hub"));
        });
        assert_eq!(discover_row(&mut b, "Rooftop"), (false, true));
    });
}

#[test]
fn net_loopback_discover_leaves_a_server_and_stays_on_the_list() {
    on_big_stack(|| {
        let (url, left) = service();
        let mut b = at_server(&url, "hub", me(false, &[]));
        assert_eq!(discover_row(&mut b, "Ailleurs"), (false, true));
        for (slug, name) in [("jardin", "Jardin"), ("hub", "Rooftop")] {
            assert_eq!(discover_row(&mut b, name), (true, false));
            press(&mut b, &format!("Plus : {name}"));
            press(&mut b, "Quitter le serveur");
            assert!(seen(&mut b, HUB_TEXT) && !seen(&mut b, ROLE_TEXT));
            press(&mut b, "Quitter");
            wait_left(&mut b, slug);
            assert_eq!(b.window.read(|this, _| this.active_view.clone()), ActiveView::Discover);
            assert_eq!(discover_row(&mut b, name), (false, true));
        }
        assert_eq!(*left.lock().unwrap(), ["jardin", "hub"]);
        // Asked again, it opens again.
        press(&mut b, "Rejoindre : Rooftop");
        assert!(b.window.read(|this, _| this.pending_hub_rejoin && this.is_in_space("hub")));
    });
}

#[test]
fn a_public_server_entered_without_an_invite_is_one_to_leave_too() {
    on_big_stack(|| {
        // The account keeps no line for it: only the server we are on says that we are in.
        let mut b = at_server("http://localhost:9", "ailleurs", me(false, &[]));
        assert_eq!(discover_row(&mut b, "Ailleurs"), (true, false));
        menu_of(&mut b, "ailleurs");
        assert!(seen(&mut b, "Quitter le serveur"));
    });
}

#[test]
fn net_loopback_a_server_one_only_talked_in_is_left_for_good_from_its_menu() {
    on_big_stack(|| {
        let (url, left) = service();
        let mut b = at_server(&url, "hub", me(false, &[]));
        menu_of(&mut b, "jardin");
        assert!(!seen(&mut b, "Retirer de la liste"));
        press(&mut b, "Quitter le serveur");
        assert!(seen(&mut b, "Quitter Jardin ?") && seen(&mut b, HUB_TEXT));
        press(&mut b, "Quitter");
        wait_left(&mut b, "jardin");
        assert_eq!(*left.lock().unwrap(), ["jardin"]);
    });
}

/// The list of the account, as Home tells it: without the servers `gone`.
fn list_without(b: &mut Bench, gone: &[&str]) {
    let _rt_guard = b._rt.enter();
    let list = b.window.read(|this, _| this.spaces.iter().filter(|s| !gone.contains(&s.slug.as_str())).cloned().collect());
    b.home_evt_tx.send(HomeEvent::Spaces { list, space_order: vec![], hub_left: false }).unwrap();
    b.window.update(|this, window, cx| this.drain_home_events(window, cx));
}

/// The servers whose kept connection was closed, by its number.
fn closed(b: &mut Bench) -> Vec<u64> {
    std::iter::from_fn(|| b.net_rx.try_recv().ok()).filter_map(|c| match c { NetCommand::DropWarm { conn_id } => Some(conn_id), _ => None }).collect()
}

#[test]
fn a_server_left_from_another_device_is_not_kept_connected() {
    on_big_stack(|| {
        let mut b = at_server("http://localhost:9", "hub", me(false, &[]));
        b.frame(|this| {
            for (conn_id, url) in [(1, this.space_url("atelier")), (2, this.space_url("jardin")), (3, this.space_url("ailleurs")), (4, Some("https://chez-moi.example".into()))] {
                this.warm_spaces.push(VoiceSpace { url: url.unwrap(), conn_id, status: Some(ConnStatus::Offline), ..VoiceSpace::default() });
            }
        });
        closed(&mut b);
        // The same list again closes nothing, nor does it for a server that never was on it: a public one, one at home.
        list_without(&mut b, &[]);
        assert_eq!(closed(&mut b), [0; 0]);
        list_without(&mut b, &["atelier"]);
        assert_eq!(closed(&mut b), [1]);
        assert_eq!(b.window.read(|this, _| this.warm_spaces.iter().map(|s| s.conn_id).collect::<Vec<_>>()), [2, 3, 4]);
        assert!(!b.window.read(|this, _| this.is_in_space("atelier")));
    });
}

#[test]
fn a_server_gone_from_the_list_stays_while_one_looks_at_it_or_talks_in_it() {
    on_big_stack(|| {
        for (view, talks, stays) in [(ActiveView::Place, false, true), (ActiveView::Discover, true, true), (ActiveView::Discover, false, false)] {
            let mut b = at_server("http://localhost:9", "atelier", me(false, &[]));
            b.frame(|this| {
                this.active_view = view.clone();
                this.active_voice_channel = talks.then(|| "v1".into());
            });
            list_without(&mut b, &["atelier"]);
            assert_eq!(b.window.read(|this, _| this.current_space_slug().is_some()), stays, "{view:?} talks={talks}");
            assert_eq!(b.window.read(|this, _| this.active_view.clone()), view);
        }
        // The call goes on in a server while one looks at another.
        let mut b = at_server("http://localhost:9", "hub", me(false, &[]));
        b.frame(|this| {
            this.active_voice_channel = Some("v1".into());
            this.voice_space = Some(VoiceSpace { url: this.space_url("atelier").unwrap(), conn_id: 1, ..VoiceSpace::default() });
        });
        list_without(&mut b, &["atelier"]);
        assert!(b.window.read(|this, _| this.voice_space.is_some() && this.active_voice_channel.is_some()));
    });
}
