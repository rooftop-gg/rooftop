use super::*;
use crate::account::{SelfHostAuthMethods, SelfHostAuthOutcome, SelfHostProbe};
use crate::protocol::space_layout::SpaceLayout;

#[test]
fn self_hosted_server_connects_natively_isolates_credentials_and_cleans_up_on_remove_and_signout() {
    on_big_stack(|| {
        let mut b = open_room(2);
        let hub_url = "https://hub.rooftop.gg".to_string();
        let custom_url = "https://clan.example.com".to_string();
        let expected_slug = crate::store::custom_space_slug(&custom_url).expect("custom slug");

        // Configure a signed-in Rooftop session with a real hosted hub + cookie.
        b.window.update(|this, _, _| {
            this.http = RooftopHttp::new(
                "https://rooftop.gg".into(),
                "https://new.rooftop.gg".into(),
                "https://updates.rooftop.gg".into(),
                Some("rooftop.session_token=SECRET_ROOFTOP_COOKIE".into()),
            );
            *this.place_url.lock() = hub_url.clone();
            this.store.account_cookie = Some("rooftop.session_token=SECRET_ROOFTOP_COOKIE".into());
            this.home_me = Some("acc-1".into());
            this.home_live = true;
            this.active_server_url = hub_url.clone();
            assert!(this.is_trusted_rooftop_server(), "official hub must be trusted");
        });
        while b.net_rx.try_recv().is_ok() {}
        while b.home_rx.try_recv().is_ok() {}

        // 1. Open AddSpace and receive verified self-hosted server probe (open, with invite & admin key).
        //    Under zero-guest policy, first connect prompts for a sovereign local account on that server.
        b.window.update(|this, _, cx| {
            this.open_add_space_modal(cx);
            assert_eq!(this.active_modal, Some(ModalKind::AddSpace));
            let req_gen = this.first_launch_req_gen;
            let sep = this.http.current_signout_epoch();
            this.on_self_host_checked(
                sep,
                req_gen,
                custom_url.clone(),
                Some("invKey42".into()),
                Some("admKey99".into()),
                Some(SelfHostProbe {
                    name: "Clan Paul".into(),
                    icon: Some("ico_clan".into()),
                    password: false,
                    access: Some("private".into()),
                    auth: SelfHostAuthMethods::default(),
                }),
                cx,
            );
            assert_eq!(this.active_modal, Some(ModalKind::AddSpace), "modal opens sovereign local account sign-in");
            assert!(this.selfhost_pending_password.as_ref().is_some_and(|p| p.require_account));
            assert!(this.store.custom_servers.is_empty());
        });

        // Draw a real GPUI frame with the sovereign self-hosted sign-in card rendered inside AddSpace.
        b.window.draw();

        // Complete local `/account` sign-in on the self-hosted server -> saves isolated cookie & connects natively.
        b.window.update(|this, _, cx| {
            let req_gen = this.first_launch_req_gen;
            let sep = this.http.current_signout_epoch();
            this.on_self_host_authed(
                sep,
                req_gen,
                Ok(SelfHostAuthOutcome {
                    cookie: "rooftop.session_token=LOCAL_SELFHOST_COOKIE".into(),
                    name: Some("PaulLocal".into()),
                    pass: Some("local.es256.pass".into()),
                    handle_error: None,
                }),
                cx,
            );
            assert_eq!(this.active_modal, None, "modal closes after sovereign self-hosted sign-in");
            assert_eq!(this.store.custom_servers.len(), 1);
            assert_eq!(
                this.store.custom_server_by_url(&custom_url).unwrap().account_cookie.as_deref(),
                Some("rooftop.session_token=LOCAL_SELFHOST_COOKIE")
            );
            assert_eq!(
                this.store.account_cookie.as_deref(),
                Some("rooftop.session_token=SECRET_ROOFTOP_COOKIE"),
                "rooftop.gg cookie must remain completely untouched"
            );
            assert_eq!(this.current_space_slug().as_deref(), Some(expected_slug.as_str()));
            assert_eq!(this.space_url(&expected_slug).as_deref(), Some(custom_url.as_str()));
            assert!(
                this.rail_spaces().iter().any(|s| s.slug == expected_slug && s.name == "Clan Paul"),
                "self-hosted server must appear natively in the left rail"
            );
            assert!(
                !this.is_trusted_rooftop_server(),
                "untrusted third-party self-hosted server must NEVER pass is_trusted_rooftop_server()"
            );
        });

        // 2. Verify NetCommand::Connect NEVER uses rooftop.gg pass (`use_account_pass=false`) and carries ONLY
        //    the sovereign self-hosted server's own isolated `local_cookie` & minted `account_pass`!
        let mut saw_connect = false;
        while let Ok(cmd) = b.net_rx.try_recv() {
            if let NetCommand::Connect {
                server_url,
                invite,
                admin,
                password,
                account_pass,
                use_account_pass,
                local_cookie,
                ..
            } = cmd
            {
                assert_eq!(server_url, custom_url);
                assert_eq!(invite.as_deref(), Some("invKey42"));
                assert_eq!(admin.as_deref(), Some("admKey99"));
                assert_eq!(password, None);
                assert_eq!(account_pass.as_deref(), Some("local.es256.pass"));
                assert_eq!(local_cookie.as_deref(), Some("rooftop.session_token=LOCAL_SELFHOST_COOKIE"));
                assert!(!use_account_pass, "must set use_account_pass=false so rooftop.gg passes NEVER leak");
                saw_connect = true;
            }
        }
        assert!(saw_connect, "must connect natively over WS instead of opening external browser");

        // 3. Simulate Welcome as device-key member (`player: None`) + admin:
        //    - Name/icon refresh in store
        //    - `can_delete_server()` stays false (hosted-only)
        //    - `open_add_space_modal` still opens while viewing the self-hosted server
        //    - `copy_space_link` copies `<custom_url>/join?...`, never `rooftop.gg/i/ext:...`
        b.window.update(|this, window, cx| {
            let welcome_info: ServerInfo = serde_json::from_value(serde_json::json!({
                "app": "rooftop",
                "protocol": 2,
                "name": "Clan Paul Renamed",
                "icon": "ico_v2",
                "removable": true
            }))
            .unwrap();
            let member: Member = serde_json::from_value(serde_json::json!({
                "id": "dev-1",
                "name": "Moi",
                "admin": true,
                "online": true
            }))
            .unwrap();
            let ch: Channel = serde_json::from_value(serde_json::json!({
                "id": "gen",
                "name": "général",
                "kind": "text",
                "position": 0
            }))
            .unwrap();
            this.on_net_event(
                NetEvent::Welcome {
                    server_url: custom_url.clone(),
                    me: "dev-1".into(),
                    info: welcome_info,
                    channels: vec![ch],
                    categories: vec![],
                    roles: vec![],
                    members: vec![member],
                    emojis: vec![],
                    events: vec![],
                    upload_token: Some("tok-1".into()),
                    invite: Some("invKey42".into()),
                    staff: false,
                    caps: None,
                },
                window,
                cx,
            );
            assert_eq!(
                this.store.custom_server_by_slug(&expected_slug).unwrap().name,
                "Clan Paul Renamed"
            );
            assert_eq!(
                this.store.custom_server_by_slug(&expected_slug).unwrap().icon.as_deref(),
                Some("ico_v2")
            );
            assert!(!this.can_delete_server(), "self-hosted server must never expose hosted Delete server");
            assert_eq!(
                this.server_invite_url(),
                format!("{custom_url}/join?lang=fr#i=invKey42")
            );
            // Clicking `+` must still work while viewing a self-hosted server.
            this.open_add_space_modal(cx);
            assert_eq!(this.active_modal, Some(ModalKind::AddSpace));
            this.close_active_modal(cx);
        });

        // Draw a real GPUI frame with the self-hosted server active in the rail.
        b.window.draw();

        // 4. Home space layout sync MUST NEVER leak `ext:` custom slugs to rooftop.gg,
        //    and incoming Home layout MUST preserve local custom slugs!
        b.window.update(|this, _, _| {
            this.store.space_order = vec!["hub".into(), expected_slug.clone()];
            this.space_layout_on_account = true;
            this.space_layout_due = Some(Instant::now() - Duration::from_secs(1));
            this.send_space_layout_if_due(Instant::now());
        });
        while let Ok(cmd) = b.home_rx.try_recv() {
            match cmd {
                HomeCommand::SpaceLayout { order, folders } => {
                    assert!(
                        order.iter().all(|s| !crate::store::is_custom_space_slug(s)),
                        "SpaceLayout must never leak custom slugs to rooftop.gg: {order:?}"
                    );
                    for f in folders {
                        assert!(f.slugs.iter().all(|s| !crate::store::is_custom_space_slug(s)));
                    }
                }
                HomeCommand::SpaceOrder(order) => {
                    assert!(order.iter().all(|s| !crate::store::is_custom_space_slug(s)));
                }
                _ => {}
            }
        }
        b.window.update(|this, _, _| {
            this.on_space_layout(
                SpaceLayout {
                    at: 9999,
                    order: vec!["hub".into()],
                    folders: vec![],
                },
                true,
            );
            assert!(
                this.store.space_order.contains(&expected_slug),
                "incoming Home layout must preserve local custom server order"
            );
        });

        // 4b. Identity refusal on the self-hosted server clears ONLY that server's local cookie (never rooftop.gg's!)
        //     and re-opens the inline sovereign sign-in card cleanly.
        b.window.update(|this, window, cx| {
            this.on_net_event(
                NetEvent::Status {
                    server_url: Some(custom_url.clone()),
                    state: ConnStatus::Refused,
                    detail: "identity".into(),
                },
                window,
                cx,
            );
            assert_eq!(this.store.custom_server_by_url(&custom_url).unwrap().account_cookie, None);
            assert_eq!(
                this.store.account_cookie.as_deref(),
                Some("rooftop.session_token=SECRET_ROOFTOP_COOKIE"),
                "rooftop.gg session must stay intact after self-hosted identity refusal"
            );
            assert_eq!(this.active_modal, Some(ModalKind::AddSpace));
            assert!(this.selfhost_pending_password.as_ref().is_some_and(|p| p.require_account));
            this.close_active_modal(cx);
        });

        // 5. Removing the custom server works locally with zero rooftop.gg calls and returns Home.
        let _rt_guard = b._rt.enter();
        b.window.update(|this, _, _| {
            this.remove_custom_server(&expected_slug);
            assert!(this.store.custom_servers.is_empty());
            assert!(!this.rail_spaces().iter().any(|s| s.slug == expected_slug));
            assert!(this.active_server_url.is_empty());
            assert_eq!(this.active_view, ActiveView::Home);
        });
    });
}

#[test]
fn self_hosted_password_prompt_refusal_recovery_and_signout_wipe() {
    on_big_stack(|| {
        let mut b = open_room(1);
        let pw_url = "https://locked.example.com".to_string();

        b.window.update(|this, _, cx| {
            this.http = RooftopHttp::new(
                "https://rooftop.gg".into(),
                "https://new.rooftop.gg".into(),
                "https://updates.rooftop.gg".into(),
                Some("rooftop.session_token=TOK".into()),
            );
            *this.place_url.lock() = "https://hub.rooftop.gg".into();
            this.store.account_cookie = Some("rooftop.session_token=TOK".into());
            this.home_me = Some("acc-2".into());
            this.open_add_space_modal(cx);
            let req_gen = this.first_launch_req_gen;
            let sep = this.http.current_signout_epoch();
            // Server requires both a server password and a local account -> modal prompts inline.
            this.on_self_host_checked(
                sep,
                req_gen,
                pw_url.clone(),
                None,
                Some("adm-key-1".into()),
                Some(SelfHostProbe {
                    name: "Locked Guild".into(),
                    icon: None,
                    password: true,
                    access: Some("private".into()),
                    auth: SelfHostAuthMethods::default(),
                }),
                cx,
            );
            assert_eq!(this.active_modal, Some(ModalKind::AddSpace));
            assert!(this.selfhost_pending_password.as_ref().is_some_and(|p| p.require_server_password && p.require_account));
            assert!(this.store.custom_servers.is_empty());
        });

        // Draw a real GPUI frame with the inline password + local account prompt rendered inside the AddSpace modal.
        b.window.draw();

        // Empty server password is rejected inline; valid password + local auth saves & connects with use_account_pass=false.
        while b.net_rx.try_recv().is_ok() {}
        b.window.update(|this, _, cx| {
            this.submit_selfhost_password(cx);
            assert!(this.add_server_error.is_some());
            assert!(this.store.custom_servers.is_empty());

            this.selfhost_password_input.update(cx, |s, cx| s.emplace("hunter2", cx));
            let req_gen = this.first_launch_req_gen;
            let sep = this.http.current_signout_epoch();
            this.on_self_host_authed(
                sep,
                req_gen,
                Ok(SelfHostAuthOutcome {
                    cookie: "rooftop.session_token=LOCKED_LOCAL".into(),
                    name: Some("Alex".into()),
                    pass: Some("locked.local.pass".into()),
                    handle_error: None,
                }),
                cx,
            );
            assert_eq!(this.active_modal, None);
            assert!(this.selfhost_pending_password.is_none());
            assert_eq!(
                this.store.custom_server_by_url(&pw_url).unwrap().password.as_deref(),
                Some("hunter2")
            );
            assert_eq!(
                this.store.custom_server_by_url(&pw_url).unwrap().account_cookie.as_deref(),
                Some("rooftop.session_token=LOCKED_LOCAL")
            );
        });
        let mut saw_pw_connect = false;
        while let Ok(cmd) = b.net_rx.try_recv() {
            if let NetCommand::Connect {
                server_url,
                password,
                use_account_pass,
                account_pass,
                local_cookie,
                ..
            } = cmd
            {
                assert_eq!(server_url, pw_url);
                assert_eq!(password.as_deref(), Some("hunter2"));
                assert!(!use_account_pass);
                assert_eq!(account_pass.as_deref(), Some("locked.local.pass"));
                assert_eq!(local_cookie.as_deref(), Some("rooftop.session_token=LOCKED_LOCAL"));
                saw_pw_connect = true;
            }
        }
        assert!(saw_pw_connect);

        // Wrong password refusal clears bad saved password and re-opens the inline password prompt.
        b.window.update(|this, window, cx| {
            this.on_net_event(
                NetEvent::Status {
                    server_url: Some(pw_url.clone()),
                    state: ConnStatus::Refused,
                    detail: "password".into(),
                },
                window,
                cx,
            );
            assert_eq!(this.store.custom_server_by_url(&pw_url).unwrap().password, None);
            assert_eq!(this.active_modal, Some(ModalKind::AddSpace));
            assert_eq!(
                this.selfhost_pending_password.as_ref().and_then(|p| p.admin.as_deref()),
                Some("adm-key-1"),
                "one-shot admin claim key must survive a password typo retry"
            );
            assert!(this.pending_selfhost_added_url.is_none());
        });

        // Self-hosted servers with `gifs: false` deserialize cleanly while older servers omitting `gifs` default to true.
        let bare: rooftop_core::protocol::ServerInfo = serde_json::from_value(serde_json::json!({
            "app": "rooftop",
            "protocol": 2,
            "name": "Clan Paul",
            "password": false,
            "gifs": false
        }))
        .expect("ServerInfo with gifs=false");
        assert!(!bare.gifs);
        let legacy: rooftop_core::protocol::ServerInfo = serde_json::from_value(serde_json::json!({
            "app": "rooftop",
            "protocol": 2,
            "name": "Legacy",
            "password": false
        }))
        .expect("ServerInfo omitting gifs");
        assert!(legacy.gifs);

        // Sign-out wipes custom servers so no private server URLs/credentials leak to another user on the same machine.
        let _rt_guard = b._rt.enter();
        b.window.update(|this, _, cx| {
            this.sign_out(cx);
            assert!(this.store.custom_servers.is_empty());
            assert!(this.selfhost_pending_password.is_none());
            assert!(this.pending_selfhost_admin.is_none());
            assert!(this.pending_selfhost_added_url.is_none());
        });
    });
}

#[test]
fn cold_start_door_connects_to_self_hosted_server_without_rooftop_account_and_supports_enter() {
    on_big_stack(|| {
        let mut b = open_room(1);
        let custom_url = "https://selfhost.acme.test".to_string();
        let expected_slug = crate::store::custom_space_slug(&custom_url).expect("custom slug");

        // Simulate brand-new cold start on the sign-in Door with ZERO rooftop.gg account.
        let _rt_guard = b._rt.enter();
        b.window.update(|this, _, cx| {
            this.http = RooftopHttp::new(
                "https://rooftop.gg".into(),
                "https://new.rooftop.gg".into(),
                "https://updates.rooftop.gg".into(),
                None,
            );
            *this.place_url.lock() = "https://hub.rooftop.gg".into();
            this.sign_out(cx);
            assert_eq!(this.active_view, ActiveView::Door);
            assert!(!this.has_rooftop_account());
            assert!(this.store.custom_servers.is_empty());
            assert!(this.rail_spaces().is_empty(), "official hub must NOT appear in rail without a rooftop.gg account");
        });
        while b.net_rx.try_recv().is_ok() {}
        while b.home_rx.try_recv().is_ok() {}

        // Draw Door screen with the "Connect to a self-hosted server" button visible.
        b.window.draw();

        // 1. Opening AddSpace from the Door MUST work even with zero rooftop.gg account and focus the URL field.
        b.window.update(|this, _, cx| {
            this.open_add_space_modal(cx);
            assert_eq!(this.active_modal, Some(ModalKind::AddSpace));
            assert!(this.pending_focus.is_some());
        });
        b.window.draw();

        // 2. Pasting a hosted rooftop.gg link while signed out shows an inline error (never runs a cloud deep link).
        b.window.update(|this, window, cx| {
            this.space_invite_input.update(cx, |s, cx| s.emplace("https://rooftop.gg/i/hub", cx));
            window.focus(&this.space_invite_input.focus_handle(cx), cx);
            this.handle_submit_input(window, cx);
            assert_eq!(this.active_modal, Some(ModalKind::AddSpace));
            assert!(!this.door_busy, "Enter inside AddSpace on Door must NOT submit the background Door OTP form");
            assert!(
                matches!(this.add_server_error, Some((AddServerPart::Join, _))),
                "hosted rooftop.gg invite without cloud account must show inline error"
            );
        });

        // 3. Pressing Enter with a self-hosted URL triggers self-host probe via handle_submit_input.
        b.window.update(|this, window, cx| {
            this.space_invite_input.update(cx, |s, cx| s.emplace(&custom_url, cx));
            window.focus(&this.space_invite_input.focus_handle(cx), cx);
            this.handle_submit_input(window, cx);
            assert!(this.selfhost_checking, "Enter in AddSpace invite field must trigger self-host probe");
            assert!(!this.door_busy, "background Door email OTP must never fire while modal is open");
        });

        // 4. Probe succeeds -> sovereign Local Account prompt opens with EMPTY handle (never "Guest").
        b.window.update(|this, _, cx| {
            let req_gen = this.first_launch_req_gen;
            let sep = this.http.current_signout_epoch();
            this.on_self_host_checked(
                sep,
                req_gen,
                custom_url.clone(),
                None,
                None,
                Some(SelfHostProbe {
                    name: "Acme Private".into(),
                    icon: None,
                    password: false,
                    access: Some("private".into()),
                    auth: SelfHostAuthMethods::default(),
                }),
                cx,
            );
            assert!(this.selfhost_pending_password.as_ref().is_some_and(|p| p.require_account));
            assert!(!this.selfhost_show_password, "password input must start masked by default");
            assert!(
                this.selfhost_handle_input.read(cx).as_str().is_empty(),
                "handle input must stay empty on cold start (never pre-fill Guest)"
            );
            this.selfhost_show_password = true;
        });
        b.window.draw();
        b.window.update(|this, _, cx| {
            this.selfhost_show_password = false;
            this.selfhost_account_pw_input.update(cx, |s, cx| s.emplace("StrongPass#2026!", cx));
        });
        b.window.draw();

        // 5. Completing sovereign local auth leaves Door, enters Place, shows ONLY the custom server in rail.
        b.window.update(|this, _, cx| {
            let req_gen = this.first_launch_req_gen;
            let sep = this.http.current_signout_epoch();
            this.on_self_host_authed(
                sep,
                req_gen,
                Ok(SelfHostAuthOutcome {
                    cookie: "rooftop.session_token=ACME_ONLY_COOKIE".into(),
                    name: Some("AlexFounder".into()),
                    pass: Some("acme.es256.pass".into()),
                    handle_error: None,
                }),
                cx,
            );
            assert_eq!(this.active_modal, None);
            assert!(!this.selfhost_show_password, "password reveal state must reset on auth completion");
            assert_eq!(this.active_view, ActiveView::Place);
            assert_eq!(this.left_tab, LeftTab::Rooms);
            assert!(!this.has_rooftop_account());
            let rail = this.rail_spaces();
            assert_eq!(rail.len(), 1, "only self-hosted server must appear in rail (no rooftop.gg hub)");
            assert_eq!(rail[0].slug, expected_slug);
            assert_eq!(rail[0].name, "Acme Private");
        });
        b.window.draw();

        // 6. Removing the last self-hosted server in self-host-only mode returns cleanly to Door (never empty cloud Home).
        b.window.update(|this, _, _| {
            this.remove_custom_server(&expected_slug);
            assert!(this.store.custom_servers.is_empty());
            assert_eq!(this.active_view, ActiveView::Door);
        });
    });
}

#[test]
fn self_hosted_deep_link_opens_prefilled_modal_or_switches_saved_server() {
    on_big_stack(|| {
        let mut b = open_room(2);
        let hub_url = "https://hub.rooftop.gg".to_string();
        let custom_url = "https://chat.atelier.example".to_string();
        let expected_slug = crate::store::custom_space_slug(&custom_url).expect("slug");

        // 1. Unknown self-hosted `rooftop://` owner link opens focused AddSpace modal, pre-fills clean host
        //    (never exposing raw `#admin=` in the text field), and begins probing without sending cloud cookies.
        b.window.update(|this, _, cx| {
            this.http = RooftopHttp::new(
                "https://rooftop.gg".into(),
                "https://new.rooftop.gg".into(),
                "https://updates.rooftop.gg".into(),
                Some("rooftop.session_token=CLOUD_SECRET".into()),
            );
            *this.place_url.lock() = hub_url.clone();
            this.store.account_cookie = Some("rooftop.session_token=CLOUD_SECRET".into());
            this.home_me = Some("acc-1".into());
            this.home_live = true;
            this.active_server_url = hub_url.clone();

            this.handle_deep_link("rooftop://chat.atelier.example/#admin=OWNER_TOK_99", cx);
            assert_eq!(this.active_modal, Some(ModalKind::AddSpace));
            assert!(this.selfhost_checking, "must probe /api/info immediately on self-host deep link");
            assert_eq!(
                this.space_invite_input.read(cx).as_str(),
                custom_url,
                "visible field must show clean host without leaking raw #admin= token"
            );
            assert!(
                this.store.custom_servers.is_empty(),
                "must never silently bookmark an unknown foreign server before user confirmation"
            );
        });
        b.window.draw();

        // 2. Non-loopback plain http:// deep link is strictly refused (security boundary).
        b.window.update(|this, _, cx| {
            this.active_modal = None;
            this.selfhost_checking = false;
            this.handle_deep_link("http://insecure.example/#admin=BAD", cx);
            assert_eq!(this.active_modal, None, "plain http:// remote host must never open AddSpace");
            assert!(!this.selfhost_checking);
        });

        // 3. Once explicitly saved with a local session cookie, clicking `rooftop://chat.atelier.example`
        //    jumps straight into the self-hosted server in 1 click without reopening AddSpace.
        b.window.update(|this, _, cx| {
            let saved = this
                .store
                .upsert_custom_server(crate::store::SavedCustomServer {
                    url: custom_url.clone(),
                    name: "Atelier".into(),
                    icon: None,
                    banner: None,
                    invite: None,
                    password: None,
                    account_cookie: Some("rooftop.session_token=ATELIER_LOCAL".into()),
                    account_name: Some("Alex".into()),
                    carried_photo: None,
                    added_at_ms: 1_798_000_000_000,
                })
                .expect("saved");
            assert_eq!(saved.slug(), expected_slug);
            this.active_view = ActiveView::Home;
            this.handle_deep_link("rooftop://chat.atelier.example/#r=voice-lobby", cx);
            assert_eq!(this.active_modal, None, "saved server must open directly without modal");
            assert_eq!(this.active_view, ActiveView::Place);
            assert_eq!(this.pending_join_room.as_deref(), Some("voice-lobby"));
        });
    });
}
