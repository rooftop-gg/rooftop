#[test]
fn the_cards_numbers_come_in_a_message_of_their_own() {
    let read: ServerMessage = serde_json::from_str(r#"{"t":"numbers","online":2,"members":3,"voice":1}"#).expect("numbers");
    assert!(matches!(read, ServerMessage::Numbers { online: 2, members: 3, voice: 1 }));
}

#[test]
fn half_an_emoji_in_a_text_does_not_stop_the_whole_message() {
    // What JSON.stringify writes for a rule cut through an emoji (before the server cut by character).
    let raw = r#"{"t":"info","info":{"app":"rooftop","protocol":1,"name":"S","password":false,"rules":["ok \ud83d","\ude00 ok","\ud83d\ude00","a\\ud83d"]}}"#;
    assert!(serde_json::from_str::<ServerMessage>(raw).is_err(), "serde refuses a half alone");
    let read: ServerMessage = serde_json::from_str(&super::mend_lone_halves(raw)).expect("read once mended");
    let ServerMessage::Info { info } = read else { panic!("an info") };
    assert_eq!(info.rules.unwrap(), vec!["ok \u{FFFD}", "\u{FFFD} ok", "😀", "a\\ud83d"]);
    assert!(matches!(super::mend_lone_halves(r#"{"a":"\ud83d\ude00 \u00e9"}"#), std::borrow::Cow::Borrowed(_)));
}

#[test]
fn history_around_a_message() {
    let ask = serde_json::to_value(ClientMessage::History { channel: "c".into(), before: None, after: None, around: Some(7) }).unwrap();
    assert_eq!(ask, serde_json::json!({ "t": "history", "channel": "c", "around": 7 }));
    let raw = r#"{"t":"history","channel":"c","messages":[],"more":true,"newer":true,"around":7}"#;
    match serde_json::from_str::<ServerMessage>(raw).unwrap() {
        ServerMessage::History { newer, around, after, .. } => {
            assert!(newer);
            assert_eq!(around, Some(7));
            assert_eq!(after, None);
        }
        other => panic!("expected History, got {other:?}"),
    }
}

#[test]
fn hello_tells_the_app_version() {
    let hello = ClientMessage::Hello {
        protocol: 1,
        key: serde_json::from_value(serde_json::json!({"kty":"EC","crv":"P-256","x":"x","y":"y"})).unwrap(),
        signature: "s".into(),
        name: "n".into(),
        password: None,
        invite: None,
        admin: None,
        account: None,
        device: DeviceHint::this_app(),
        rejoin: false,
    };
    let v = serde_json::to_value(&hello).unwrap();
    assert_eq!(v["device"]["version"], app_version().to_string());
    assert_eq!(v["device"]["kind"], "desktop");
}

use super::*;

#[test]
fn read_marks_speak_the_servers_words() {
    let read = serde_json::to_value(ClientMessage::Read { channel: "c".into(), up_to: 7, rewind: None }).unwrap();
    assert_eq!(read, serde_json::json!({ "t": "read", "channel": "c", "upTo": 7 }));
    let rewind = serde_json::to_value(ClientMessage::Read { channel: "c".into(), up_to: 2, rewind: Some(true) }).unwrap();
    assert_eq!(rewind, serde_json::json!({ "t": "read", "channel": "c", "upTo": 2, "rewind": true }));
    assert_eq!(serde_json::to_value(ClientMessage::Readall).unwrap(), serde_json::json!({ "t": "readall" }));
    let reads: ServerMessage = serde_json::from_str(r#"{"t":"reads","reads":[{"channel":"c","upTo":3,"unread":2,"tagged":1}]}"#).unwrap();
    assert!(matches!(reads, ServerMessage::Reads { reads } if reads[0] == ChannelRead { channel: "c".into(), up_to: 3, unread: 2, tagged: 1, rewind: false }));
    let one: ServerMessage = serde_json::from_str(r#"{"t":"read","channel":"c","upTo":4,"unread":0,"tagged":0}"#).unwrap();
    assert!(matches!(one, ServerMessage::Read(mark) if mark.up_to == 4 && !mark.rewind));
    let rewound: ServerMessage = serde_json::from_str(r#"{"t":"read","channel":"c","upTo":2,"unread":2,"tagged":0,"rewind":true}"#).unwrap();
    assert!(matches!(rewound, ServerMessage::Read(mark) if mark.up_to == 2 && mark.rewind));
    let taken: ServerMessage = serde_json::from_str(r#"{"t":"taken","nonce":"n"}"#).unwrap();
    assert!(matches!(taken, ServerMessage::Taken { nonce } if nonce == "n"));
}

fn said(id: u64, text: &str, reply: Option<u64>) -> Message {
    serde_json::from_value(serde_json::json!({
        "id": id, "channel": "c1", "author": "m1", "name": "Ana", "text": text, "at": 1,
        "reply": reply.map(|r| serde_json::json!({ "id": r, "author": "m1", "name": "Ana", "text": "old" })),
    }))
    .unwrap()
}

#[test]
fn an_edit_takes_the_place_of_the_message_and_its_quotes() {
    let mut list = vec![said(1, "old", None), said(2, "re", Some(1))];
    let edited: ServerMessage = serde_json::from_value(serde_json::json!({
        "t": "edited", "channel": "c1",
        "message": { "id": 1, "channel": "c1", "author": "m1", "name": "Ana", "text": "new", "at": 1, "edited": 5 },
    }))
    .unwrap();
    let ServerMessage::Edited { message, .. } = edited else { panic!("not edited") };
    assert!(apply_edited(&mut list, message));
    assert_eq!(list[0].text, "new");
    assert_eq!(list[0].edited, Some(5));
    assert_eq!(list[1].reply.as_ref().unwrap().text, "new");
    assert_eq!(list.len(), 2);
    // A message not loaded here is not added.
    assert!(!apply_edited(&mut list, said(9, "far", None)));
    assert_eq!(list.len(), 2);
}

#[test]
fn a_deleted_message_leaves_and_its_replies_say_so() {
    let mut list = vec![said(1, "bye", None), said(2, "re", Some(1)), said(3, "x", None)];
    assert!(apply_unsaid(&mut list, 1));
    assert_eq!(list.iter().map(|m| m.id).collect::<Vec<_>>(), vec![2, 3]);
    let r = list[0].reply.as_ref().unwrap();
    assert_eq!(r.gone, Some(true));
    assert!(r.text.is_empty());
    assert!(!apply_unsaid(&mut list, 42));
}

#[test]
fn edit_and_unsay_go_out_as_the_server_reads_them() {
    assert_eq!(
        serde_json::to_value(ClientMessage::Edit { message: 7, text: "hi".into() }).unwrap(),
        serde_json::json!({ "t": "edit", "message": 7, "text": "hi" })
    );
    assert_eq!(
        serde_json::to_value(ClientMessage::Unsay { message: 7 }).unwrap(),
        serde_json::json!({ "t": "unsay", "message": 7 })
    );
    assert_eq!(
        serde_json::to_value(ClientMessage::Purge { channel: "c1".into(), count: 5 }).unwrap(),
        serde_json::json!({ "t": "purge", "channel": "c1", "count": 5 })
    );
}

#[test]
fn a_talking_client_says_so_at_once_then_every_twenty_seconds() {
    assert_eq!(serde_json::to_value(ClientMessage::VoiceActivity).unwrap(), serde_json::json!({ "t": "voice_activity" }));
    let every = std::time::Duration::from_millis(VOICE_ACTIVITY_EVERY_MS);
    assert_eq!(every, std::time::Duration::from_secs(20));
    let t0 = std::time::Instant::now();
    assert!(voice_activity_due(None, t0));
    assert!(!voice_activity_due(Some(t0), t0));
    assert!(!voice_activity_due(Some(t0), t0 + every - std::time::Duration::from_millis(1)));
    assert!(voice_activity_due(Some(t0), t0 + every));
    let t1 = t0 + every;
    assert!(!voice_activity_due(Some(t1), t1 + std::time::Duration::from_secs(5)));
    assert!(voice_activity_due(Some(t1), t1 + every * 2));
}

#[test]
fn a_name_is_cleaned_as_the_server_keeps_it() {
    assert_eq!(clean_name("  Salon   de\tLéa  "), "Salon de Léa");
    assert_eq!(clean_name(&"a".repeat(40)), "a".repeat(NAME_MAX));
    // 31 units then an emoji of 2: cut before it, never inside.
    assert_eq!(clean_name(&format!("{}😀", "b".repeat(31))), "b".repeat(31));
    assert_eq!(clean_name("   "), "");
}

#[test]
fn afk_room_is_known_by_its_name() {
    assert!(is_afk_room("AFK"));
    assert!(is_afk_room(" afk "));
    assert!(!is_afk_room("Annonces"));
    assert!(!is_afk_room("afk room"));
}

#[test]
fn resolves_relative_media_url() {
    assert_eq!(
        resolve_media_url("http://127.0.0.1:4301", "/media"),
        "ws://127.0.0.1:4301/media"
    );
    assert_eq!(
        resolve_media_url("https://hub.rooftop.gg/", "/media"),
        "wss://hub.rooftop.gg/media"
    );
    assert_eq!(
        resolve_media_url("http://127.0.0.1:4301", "wss://voice.example.com"),
        "wss://voice.example.com"
    );
}

#[test]
fn parses_audience_and_home_ws() {
    assert_eq!(audience_of("https://new.rooftop.gg/"), "new.rooftop.gg");
    assert_eq!(audience_of("http://127.0.0.1:4301"), "127.0.0.1");
    assert_eq!(audience_of("http://new.localhost:4301"), "new.localhost");
    assert_eq!(home_ws_url("https://new.rooftop.gg"), "wss://new.rooftop.gg/api/home");
}

#[test]
fn server_settings_match_the_server_wire_format() {
    let msg = |m: ClientMessage| serde_json::to_value(m).unwrap();
    let none = || ClientMessage::Server {
        name: None,
        icon: None,
        about: None,
        new_invite: None,
        remove: None,
        access: None,
        tags: None,
        banner: None,
        site: None,
        rules: None,
    };
    assert_eq!(msg(none()), serde_json::json!({ "t": "server" }));
    let ClientMessage::Server { .. } = none() else { unreachable!() };
    assert_eq!(
        msg(ClientMessage::Server {
            name: Some("Toit".into()),
            icon: None,
            about: None,
            new_invite: None,
            remove: None,
            access: None,
            tags: None,
            banner: None,
            site: None,
            rules: None,
        }),
        serde_json::json!({ "t": "server", "name": "Toit" })
    );
    // `icon: null` removes the picture; leaving it out keeps it.
    assert_eq!(
        msg(ClientMessage::Server {
            name: None,
            icon: Some(None),
            about: None,
            new_invite: None,
            remove: None,
            access: None,
            tags: None,
            banner: None,
            site: None,
            rules: None,
        }),
        serde_json::json!({ "t": "server", "icon": null })
    );
    assert_eq!(
        msg(ClientMessage::Server {
            name: None,
            icon: None,
            about: None,
            new_invite: Some(true),
            remove: None,
            access: None,
            tags: None,
            banner: None,
            site: None,
            rules: None,
        }),
        serde_json::json!({ "t": "server", "newInvite": true })
    );
    assert_eq!(
        msg(ClientMessage::Server {
            name: None,
            icon: None,
            about: None,
            new_invite: None,
            remove: None,
            access: Some("public".into()),
            tags: Some(vec!["FR".into(), "Gaming".into()]),
            banner: None,
            site: None,
            rules: None,
        }),
        serde_json::json!({ "t": "server", "access": "public", "tags": ["FR", "Gaming"] })
    );
    let info: ServerInfo = serde_json::from_str(
        r#"{"app":"rooftop","protocol":1,"name":"Toit","password":false,"invitation":true,"access":"private","voice":3,"tags":["FR"]}"#,
    )
    .unwrap();
    assert_eq!(info.invitation, Some(true));
    assert_eq!(info.access.as_deref(), Some("private"));
    assert_eq!(info.voice, Some(3));
    assert_eq!(info.tags, Some(vec!["FR".to_string()]));
    // The card: a banner taken away is `null`, a site and rules are sent as written.
    assert_eq!(
        msg(ClientMessage::Server {
            name: None,
            icon: None,
            about: None,
            new_invite: None,
            remove: None,
            access: None,
            tags: None,
            banner: Some(None),
            site: Some("rooftop.gg".into()),
            rules: Some(vec!["Respecte les gens".into()]),
        }),
        serde_json::json!({ "t": "server", "banner": null, "site": "rooftop.gg", "rules": ["Respecte les gens"] })
    );
    let card: ServerInfo = serde_json::from_str(
        r#"{"app":"rooftop","protocol":1,"name":"Toit","banner":"b1","site":"https://rooftop.gg","rules":["Un","Deux"]}"#,
    )
    .unwrap();
    assert_eq!(card.banner.as_deref(), Some("b1"));
    assert_eq!(card.site.as_deref(), Some("https://rooftop.gg"));
    assert_eq!(card.rules, Some(vec!["Un".to_string(), "Deux".to_string()]));
}

#[test]
fn deserializes_unknown_server_events_safely() {
    let raw = r#"{"t":"future_event_xyz","foo":1}"#;
    let parsed: ServerMessage = serde_json::from_str(raw).unwrap();
    assert!(matches!(parsed, ServerMessage::Other));
}

#[test]
fn deserializes_room_history_with_box_sounds_and_heard_lines() {
    let raw = r#"{
            "t": "history",
            "channel": "general",
            "more": true,
            "messages": [
                {"id": 1, "channel": "general", "author": "a1", "name": "Ayk", "text": "salut", "at": 1700000001},
                {"id": 2, "channel": "general", "author": "a1", "name": "Ayk", "text": "", "at": 1700000002, "sound": {"box": "rimshot"}},
                {"id": 3, "channel": "general", "author": "a2", "name": "Heri", "text": "", "at": 1700000003, "heard": {"box": "airhorn"}},
                {"id": 4, "channel": "general", "author": "a2", "name": "Heri", "text": "", "at": 1700000004, "sound": {"file": "0123456789abcdef0123456789abcdef", "name": "GG"}}
            ]
        }"#;
    let parsed: ServerMessage = serde_json::from_str(raw).unwrap();
    match parsed {
        ServerMessage::History {
            channel,
            messages,
            more,
            ..
        } => {
            assert_eq!(channel, "general");
            assert!(more);
            assert_eq!(messages.len(), 4);
            let s2 = messages[1].sound.as_ref().expect("starter sound");
            assert_eq!(s2.id.as_deref(), Some("rimshot"));
            assert_eq!(s2.display_parts(false), ("🥁", "Ba dum tss".to_string()));
            assert_eq!(s2.to_wire_json(), serde_json::json!({ "box": "rimshot" }));
            let s3 = messages[2].heard.as_ref().expect("heard sound");
            assert_eq!(s3.display_parts(false), ("📯", "Klaxon".to_string()));
            let laugh_snd = PlayedSound {
                id: Some("laugh".into()),
                file: None,
                name: String::new(),
                emoji: None,
            };
            assert_eq!(laugh_snd.display_parts(false), ("😂", "Rires".to_string()));
            assert_eq!(laugh_snd.display_parts(true), ("😂", "Laughs".to_string()));
            let retired_snd = PlayedSound {
                id: Some("squad_laugh".into()),
                file: None,
                name: String::new(),
                emoji: None,
            };
            assert_eq!(retired_snd.display_parts(true), ("🔊", "squad_laugh".to_string()));
            let s4 = messages[3].sound.as_ref().expect("custom sound");
            assert_eq!(s4.name, "GG");
        }
        other => panic!("expected History, got {other:?}"),
    }
}

#[test]
fn serializes_set_mood_and_deserializes_member_mood() {
    let wire = serde_json::to_value(ClientMessage::SetMood {
        member: "m42".into(),
        mood: "En raid ce soir".into(),
    })
    .unwrap();
    assert_eq!(
        wire,
        serde_json::json!({ "t": "set_mood", "member": "m42", "mood": "En raid ce soir" })
    );

    let raw = r#"{"t":"member","member":{"id":"m42","name":"Benito","admin":false,"online":true,"mood":"En raid ce soir"}}"#;
    let parsed: ServerMessage = serde_json::from_str(raw).unwrap();
    match parsed {
        ServerMessage::Member { member } => {
            assert_eq!(member.id, "m42");
            assert_eq!(member.name, "Benito");
            assert_eq!(member.mood.as_deref(), Some("En raid ce soir"));
        }
        other => panic!("expected Member, got {other:?}"),
    }
}

#[test]
fn deserializes_server_sound_relay_for_starter_and_custom_sounds() {
    let raw_box = r#"{"t":"sound","channel":"ch1","from":"m1","sound":{"box":"airhorn"}}"#;
    match serde_json::from_str::<ServerMessage>(raw_box).unwrap() {
        ServerMessage::Sound { channel, from, sound } => {
            assert_eq!(channel, "ch1");
            assert_eq!(from, "m1");
            assert_eq!(sound.id.as_deref(), Some("airhorn"));
            assert_eq!(sound.to_wire_json(), serde_json::json!({ "box": "airhorn" }));
        }
        other => panic!("expected Sound, got {other:?}"),
    }
    let fid = "a".repeat(32);
    let raw_custom = format!(
        r#"{{"t":"sound","channel":"ch1","from":"m2","sound":{{"file":"{fid}","name":"GG"}}}}"#
    );
    match serde_json::from_str::<ServerMessage>(&raw_custom).unwrap() {
        ServerMessage::Sound { channel, from, sound } => {
            assert_eq!(channel, "ch1");
            assert_eq!(from, "m2");
            assert_eq!(sound.file.as_deref(), Some(fid.as_str()));
            assert_eq!(sound.name, "GG");
            assert_eq!(
                sound.to_wire_json(),
                serde_json::json!({ "file": fid, "name": "GG" })
            );
        }
        other => panic!("expected Sound, got {other:?}"),
    }
}

#[test]
fn sound_ui_and_streamed_client_message_roundtrip() {
    let starter = PlayedSound {
        id: Some("airhorn".into()),
        file: None,
        name: "Klaxon".into(),
        emoji: Some("📯".into()),
    }
    .canonical();
    let wire = serde_json::to_value(ClientMessage::Sound {
        channel: "ch1".into(),
        sound: starter,
        streamed: Some(true),
    })
    .unwrap();
    assert_eq!(
        wire,
        serde_json::json!({
            "t": "sound",
            "channel": "ch1",
            "sound": { "box": "airhorn" },
            "streamed": true
        })
    );

    let raw = r#"{"t":"sound_ui","channel":"ch1","from":"m1","sound":{"box":"rimshot"}}"#;
    match serde_json::from_str::<ServerMessage>(raw).unwrap() {
        ServerMessage::SoundUi { channel, from, sound } => {
            assert_eq!(channel, "ch1");
            assert_eq!(from, "m1");
            assert_eq!(sound.id.as_deref(), Some("rimshot"));
        }
        other => panic!("expected SoundUi, got {other:?}"),
    }
}

#[test]
fn staff_is_read() {
    match serde_json::from_str::<ServerMessage>(r#"{"t":"staff","staff":false}"#).unwrap() {
        ServerMessage::Staff { staff } => assert!(!staff),
        other => panic!("expected Staff, got {other:?}"),
    }
}

#[test]
fn moderation_messages_read_as_the_server_sends_them() {
    let paused: ServerMessage = serde_json::from_str(r#"{"t":"paused","channel":"r1","until":1700000600000}"#).unwrap();
    assert!(matches!(paused, ServerMessage::Paused { until: Some(1700000600000), .. }));
    let lifted: ServerMessage = serde_json::from_str(r#"{"t":"paused","channel":"r1","until":null}"#).unwrap();
    assert!(matches!(lifted, ServerMessage::Paused { until: None, .. }));
    let slow: ServerMessage = serde_json::from_str(r#"{"t":"error","code":"slow_down","wait":7,"channel":"t1"}"#).unwrap();
    assert!(matches!(slow, ServerMessage::Error { ref code, wait: Some(7), channel: Some(ref ch), nonce: None } if code == "slow_down" && ch == "t1"));
    let log: ServerMessage = serde_json::from_str(
        r#"{"t":"modlog","channel":"r1","entries":[{"id":3,"at":5,"actor":"m1","actorName":"Nora","target":"m2","targetName":"Tom","action":"pause","detail":"10","reason":"cris"}]}"#,
    )
    .unwrap();
    let ServerMessage::Modlog { entries, .. } = log else { panic!("not modlog") };
    assert_eq!(entries[0].actor_name, "Nora");
    assert_eq!(entries[0].target_name.as_deref(), Some("Tom"));
    let reports: ServerMessage = serde_json::from_str(
        r#"{"t":"reports","channel":"r1","entries":[{"id":9,"at":5,"why":"spam","target":"m2","targetName":"Tom","message":42,"text":"achetez"}]}"#,
    )
    .unwrap();
    let ServerMessage::Reports { entries, .. } = reports else { panic!("not reports") };
    assert_eq!((entries[0].id, entries[0].message), (9, Some(42)));
    let unmuted: ServerMessage = serde_json::from_str(r#"{"t":"room_unmuted","channel":"r1"}"#).unwrap();
    assert!(matches!(unmuted, ServerMessage::RoomUnmuted { .. }));
    // Gone from the protocol: a knock now reads as something unknown, never an error.
    let knock: ServerMessage = serde_json::from_str(r#"{"t":"knock","channel":"r1","member":"m2"}"#).unwrap();
    assert!(matches!(knock, ServerMessage::Other));
}

#[test]
fn a_room_carries_slow_mode_pauses_and_reports_not_keys() {
    let ch: Channel = serde_json::from_str(
        r#"{"id":"r1","name":"Raid","kind":"voice","reports":2,"pauses":{"m2":99},"access":"key","closed":true,"keys":["m3"]}"#,
    )
    .unwrap();
    assert_eq!((ch.reports, ch.access.as_deref()), (Some(2), Some("key")));
    assert_eq!(ch.pauses.unwrap().get("m2"), Some(&99));
}

#[test]
fn moderation_requests_go_out_as_the_server_reads_them() {
    let pause = serde_json::to_value(ClientMessage::Room {
        op: "pause".into(),
        channel: "r1".into(),
        member: "m2".into(),
        minutes: Some(10),
        reason: None,
        purge: None,
    })
    .unwrap();
    assert_eq!(pause, serde_json::json!({ "t": "room", "op": "pause", "channel": "r1", "member": "m2", "minutes": 10 }));
    let ban = serde_json::to_value(ClientMessage::Room {
        op: "ban".into(),
        channel: "r1".into(),
        member: "m2".into(),
        minutes: None,
        reason: None,
        purge: Some(true),
    })
    .unwrap();
    assert_eq!(ban["purge"], true);
    assert_eq!(serde_json::to_value(ClientMessage::room("kick", "r1", "m2")).unwrap(), serde_json::json!({ "t": "room", "op": "kick", "channel": "r1", "member": "m2" }));
    assert_eq!(
        serde_json::to_value(ClientMessage::ReportAct { id: 9, act: "pause".into(), minutes: Some(60) }).unwrap(),
        serde_json::json!({ "t": "report_act", "id": 9, "act": "pause", "minutes": 60 })
    );
    assert_eq!(
        serde_json::to_value(ClientMessage::Report {
            why: "hate".into(),
            message: None,
            member: Some("m2".into()),
            channel: Some("r1".into()),
            detail: Some("harassment in voice".into()),
            nonce: Some("rep-7".into()),
        })
        .unwrap(),
        serde_json::json!({ "t": "report", "why": "hate", "member": "m2", "channel": "r1", "detail": "harassment in voice", "nonce": "rep-7" })
    );
    assert_eq!(
        serde_json::to_value(ClientMessage::Report {
            why: "spam".into(),
            message: Some(42),
            member: Some("m2".into()),
            channel: None,
            detail: None,
            nonce: None,
        })
        .unwrap(),
        serde_json::json!({ "t": "report", "why": "spam", "message": 42, "member": "m2" })
    );
    let ack_plain: ServerMessage = serde_json::from_str(r#"{"t":"reported"}"#).unwrap();
    assert!(matches!(ack_plain, ServerMessage::Reported { nonce: None }));
    let ack_nonce: ServerMessage = serde_json::from_str(r#"{"t":"reported","nonce":"rep-7"}"#).unwrap();
    assert!(matches!(ack_nonce, ServerMessage::Reported { nonce: Some(ref n) } if n == "rep-7"));
    assert_eq!(serde_json::to_value(ClientMessage::Modlog { channel: "r1".into() }).unwrap(), serde_json::json!({ "t": "modlog", "channel": "r1" }));
    assert_eq!(serde_json::to_value(ClientMessage::Reports { channel: "r1".into() }).unwrap(), serde_json::json!({ "t": "reports", "channel": "r1" }));
    let cfg = serde_json::to_value(ClientMessage::Roomcfg { channel: "r1".into(), closed: None, grant: Some("m2".into()), revoke: None, rotate_key: None, readonly: None, no_invite: None, mute_on_join: None, mic_locked: None, mod_kick_only: None, bitrate: None, pin: None, unpin: None, image: None, bg: None, banner: None }).unwrap();
    assert_eq!(cfg, serde_json::json!({ "t": "roomcfg", "channel": "r1", "grant": "m2" }));
    let set_img = serde_json::to_value(ClientMessage::Roomcfg { channel: "r1".into(), closed: None, grant: None, revoke: None, rotate_key: None, readonly: None, no_invite: None, mute_on_join: None, mic_locked: None, mod_kick_only: None, bitrate: None, pin: None, unpin: None, image: Some(Some("a".repeat(32))), bg: Some(Some("#1D0C0E".into())), banner: Some(Some("b".repeat(32))) }).unwrap();
    assert_eq!(set_img, serde_json::json!({ "t": "roomcfg", "channel": "r1", "image": "a".repeat(32), "bg": "#1D0C0E", "banner": "b".repeat(32) }));
    let clear_img = serde_json::to_value(ClientMessage::Roomcfg { channel: "r1".into(), closed: None, grant: None, revoke: None, rotate_key: None, readonly: None, no_invite: None, mute_on_join: None, mic_locked: None, mod_kick_only: None, bitrate: None, pin: None, unpin: None, image: Some(None), bg: Some(None), banner: Some(None) }).unwrap();
    assert_eq!(clear_img, serde_json::json!({ "t": "roomcfg", "channel": "r1", "image": null, "bg": null, "banner": null }));
    let lock_kick = serde_json::to_value(ClientMessage::Roomcfg { channel: "r1".into(), closed: None, grant: None, revoke: None, rotate_key: None, readonly: None, no_invite: None, mute_on_join: None, mic_locked: None, mod_kick_only: Some(true), bitrate: None, pin: None, unpin: None, image: None, bg: None, banner: None }).unwrap();
    assert_eq!(lock_kick, serde_json::json!({ "t": "roomcfg", "channel": "r1", "modKickOnly": true }));
    let vctrl = serde_json::to_value(ClientMessage::Roomcfg { channel: "r1".into(), closed: None, grant: None, revoke: None, rotate_key: None, readonly: None, no_invite: None, mute_on_join: None, mic_locked: None, mod_kick_only: None, bitrate: Some(128_000), pin: None, unpin: None, image: None, bg: None, banner: None }).unwrap();
    assert_eq!(vctrl, serde_json::json!({ "t": "roomcfg", "channel": "r1", "bitrate": 128000 }));
    let info_regions: ServerInfo = serde_json::from_str(r#"{"app":"rooftop","protocol":2,"name":"Hub","regions":[{"id":"eu-central","label":"Europe"},{"id":"ap-tokyo","label":"Tokyo"}]}"#).unwrap();
    assert_eq!(info_regions.regions, vec![VoiceRegion { id: "eu-central".into(), label: "Europe".into() }, VoiceRegion { id: "ap-tokyo".into(), label: "Tokyo".into() }]);
    let info_single: ServerInfo = serde_json::from_str(r#"{"app":"rooftop","protocol":2,"name":"Solo"}"#).unwrap();
    assert!(info_single.regions.is_empty());
    let cell = serde_json::to_value(ClientMessage::role_cell("r1", "guest", 16, false)).unwrap();
    assert_eq!(cell, serde_json::json!({ "t": "role", "op": "cell", "channel": "r1", "targetId": "guest", "perm": 16, "on": false }));
    let access = serde_json::to_value(ClientMessage::role_access("r1", "roles")).unwrap();
    assert_eq!(access, serde_json::json!({ "t": "role", "op": "access", "channel": "r1", "who": "roles" }));
}

#[test]
fn a_shared_screen_says_its_layers_and_an_old_state_reads_without_them() {
    let state: VoiceState = serde_json::from_str(
        r#"{"channel":"c","muted":false,"deafened":false,"screen":true,"layers":"360p30,720p60"}"#,
    )
    .unwrap();
    assert_eq!(state.layers.as_deref(), Some("360p30,720p60"));
    let old: VoiceState =
        serde_json::from_str(r#"{"channel":"c","muted":false,"deafened":false}"#).unwrap();
    assert_eq!(old.layers, None);
    assert_eq!(old.no_clips, None);
    assert_eq!(old.recording, None);
    assert!(!serde_json::to_string(&old).unwrap().contains("layers"));
    assert!(!serde_json::to_string(&old).unwrap().contains("noClips"));
    assert!(!serde_json::to_string(&old).unwrap().contains("recording"));

    let no_clips_state: VoiceState = serde_json::from_str(
        r#"{"channel":"c","muted":false,"deafened":false,"noClips":true,"recording":true}"#,
    )
    .unwrap();
    assert_eq!(no_clips_state.no_clips, Some(true));
    assert_eq!(no_clips_state.recording, Some(true));
    assert!(serde_json::to_string(&no_clips_state).unwrap().contains(r#""noClips":true"#));
    assert!(serde_json::to_string(&no_clips_state).unwrap().contains(r#""recording":true"#));
}

#[test]
fn webhook_protocol_messages_and_embeds_roundtrip() {
    let create = serde_json::to_value(ClientMessage::WebhookCreate {
        channel: "r1".into(),
        name: "Releases".into(),
        color: Some("#22C55E".into()),
        avatar: Some("0123456789abcdef0123456789abcdef".into()),
        github_secret: Some("gh_secret_123456".into()),
    })
    .unwrap();
    assert_eq!(
        create,
        serde_json::json!({
            "t": "webhook_create",
            "channel": "r1",
            "name": "Releases",
            "color": "#22C55E",
            "avatar": "0123456789abcdef0123456789abcdef",
            "githubSecret": "gh_secret_123456"
        })
    );
    let clear_av = serde_json::to_value(ClientMessage::WebhookUpdate {
        channel: "r1".into(),
        id: "wh_abc123456789".into(),
        name: None,
        color: None,
        avatar: Some(None),
        enabled: None,
        github_secret: None,
    })
    .unwrap();
    assert_eq!(
        clear_av,
        serde_json::json!({
            "t": "webhook_update",
            "channel": "r1",
            "id": "wh_abc123456789",
            "avatar": null
        })
    );
    let secret: ServerMessage = serde_json::from_str(
        r#"{"t":"webhook_secret","channel":"r1","id":"wh_abc123456789","url":"https://h.rooftop.gg/api/webhooks/wh_abc123456789/tok","githubUrl":"https://h.rooftop.gg/api/webhooks/wh_abc123456789/tok/github","rotated":true}"#,
    )
    .unwrap();
    let ServerMessage::WebhookSecret { id, github_url, rotated, .. } = secret else {
        panic!("not webhook_secret");
    };
    assert_eq!(id, "wh_abc123456789");
    assert!(github_url.ends_with("/github"));
    assert_eq!(rotated, Some(true));

    let av_evt: ServerMessage = serde_json::from_str(
        r#"{"t":"webhook_avatar","channel":"t1","id":"wh_abc123456789","avatar":"0123456789abcdef0123456789abcdef"}"#,
    )
    .unwrap();
    let ServerMessage::WebhookAvatar { channel, id, avatar } = av_evt else {
        panic!("not webhook_avatar");
    };
    assert_eq!(channel, "t1");
    assert_eq!(id, "wh_abc123456789");
    assert_eq!(avatar.as_deref(), Some("0123456789abcdef0123456789abcdef"));

    let msg: Message = serde_json::from_str(
        r##"{"id":42,"channel":"t1","author":"hook:wh_abc123456789","name":"Releases","text":"","at":100,"webhook":{"id":"wh_abc123456789","color":"#22C55E","avatar":"0123456789abcdef0123456789abcdef"},"embeds":[{"title":"Rooftop 1128 live","description":"Ready","url":"https://dl.rooftop.gg","color":2278750,"fields":[{"name":"OS","value":"Linux","inline":true}],"footer":"CI"}]}"##,
    )
    .unwrap();
    assert_eq!(msg.webhook.as_ref().unwrap().id, "wh_abc123456789");
    assert_eq!(
        msg.webhook.as_ref().unwrap().avatar.as_deref(),
        Some("0123456789abcdef0123456789abcdef")
    );
    let emb = &msg.embeds.as_ref().unwrap()[0];
    assert_eq!(emb.title.as_deref(), Some("Rooftop 1128 live"));
    assert_eq!(emb.fields.as_ref().unwrap()[0].name, "OS");
}

#[test]
fn sanction_server_message_deserializes_with_and_without_optional_fields() {
    let full: ServerMessage = serde_json::from_str(
        r#"{"t":"sanction","kind":"ban","channel":"r1","member":"m2","actor":"m1"}"#,
    )
    .unwrap();
    match full {
        ServerMessage::Sanction { kind, channel, member, actor } => {
            assert_eq!(kind, "ban");
            assert_eq!(channel.as_deref(), Some("r1"));
            assert_eq!(member, "m2");
            assert_eq!(actor.as_deref(), Some("m1"));
        }
        other => panic!("expected Sanction, got {other:?}"),
    }

    let minimal: ServerMessage = serde_json::from_str(
        r#"{"t":"sanction","kind":"kick","member":"m3"}"#,
    )
    .unwrap();
    match minimal {
        ServerMessage::Sanction { kind, channel, member, actor } => {
            assert_eq!(kind, "kick");
            assert_eq!(channel, None);
            assert_eq!(member, "m3");
            assert_eq!(actor, None);
        }
        other => panic!("expected Sanction, got {other:?}"),
    }
}

#[test]
fn server_reboot_message_deserializes() {
    let msg: ServerMessage = serde_json::from_str(
        r#"{"t":"server_reboot","at":1797165000000,"seconds":10,"reason":"update"}"#,
    )
    .unwrap();
    match msg {
        ServerMessage::ServerReboot { at, seconds, reason } => {
            assert_eq!(at, 1797165000000);
            assert_eq!(seconds, 10);
            assert_eq!(reason.as_deref(), Some("update"));
        }
        other => panic!("expected ServerReboot, got {other:?}"),
    }
}

#[test]
fn channel_reorder_client_message_serializes() {
    let msg = ClientMessage::Channel {
        op: "reorder".into(),
        id: None,
        name: None,
        kind: Some("text".into()),
        ephemeral: None,
        tag: None,
        readonly: None,
        no_invite: None,
        closed: None,
        mute_on_join: None,
        mic_locked: None,
        mod_kick_only: None,
        ids: Some(vec!["c2".into(), "c1".into()]),
        category_id: None,
    };
    let v: serde_json::Value = serde_json::to_value(&msg).unwrap();
    assert_eq!(v["t"], "channel");
    assert_eq!(v["op"], "reorder");
    assert_eq!(v["kind"], "text");
    assert_eq!(v["ids"], serde_json::json!(["c2", "c1"]));
    assert!(v.get("id").is_none());
    assert!(v.get("name").is_none());
    assert!(v.get("categoryId").is_none());
}

#[test]
fn category_and_channel_clone_messages_serialize() {
    let create = ClientMessage::Category {
        op: "create".into(),
        id: None,
        name: Some("Infos".into()),
        ids: None,
    };
    assert_eq!(
        serde_json::to_value(&create).unwrap(),
        serde_json::json!({ "t": "category", "op": "create", "name": "Infos" })
    );
    let unassign = ClientMessage::Channel {
        op: "set_category".into(),
        id: Some("ch1".into()),
        name: None,
        kind: None,
        ephemeral: None,
        tag: None,
        readonly: None,
        no_invite: None,
        closed: None,
        mute_on_join: None,
        mic_locked: None,
        mod_kick_only: None,
        ids: None,
        category_id: Some(None),
    };
    assert_eq!(
        serde_json::to_value(&unassign).unwrap(),
        serde_json::json!({ "t": "channel", "op": "set_category", "id": "ch1", "categoryId": null })
    );
    let cats: ServerMessage = serde_json::from_str(
        r#"{"t":"categories","categories":[{"id":"k1","name":"Staff","position":1}]}"#,
    )
    .unwrap();
    match cats {
        ServerMessage::Categories { categories } => {
            assert_eq!(categories.len(), 1);
            assert_eq!(categories[0].name, "Staff");
        }
        other => panic!("expected Categories, got {other:?}"),
    }
}

#[test]
fn deserializes_system_event_messages_and_keeps_backward_compat() {
    let raw = r#"{
            "t": "history",
            "channel": "general",
            "more": false,
            "messages": [
                {"id": 1, "channel": "general", "author": "u1", "name": "Ayk", "text": "hello", "at": 1700000001},
                {"id": 2, "channel": "general", "author": "u1", "name": "Ayk", "text": "Ayk a rejoint le salon", "at": 1700000002, "event": {"kind": "join", "target": "Ayk"}},
                {"id": 3, "channel": "general", "author": "u1", "name": "Ayk", "text": "Ayk a quitté le salon", "at": 1700000003, "event": {"kind": "leave", "target": "Ayk"}},
                {"id": 4, "channel": "general", "author": "u2", "name": "Heri", "text": "Heri a expulsé Tom (spam)", "at": 1700000004, "event": {"kind": "kick", "actor": "Heri", "target": "Tom", "reason": "spam"}},
                {"id": 5, "channel": "general", "author": "u2", "name": "Heri", "text": "Heri a banni Tom", "at": 1700000005, "event": {"kind": "ban", "actor": "Heri", "target": "Tom"}},
                {"id": 6, "channel": "general", "author": "u2", "name": "Heri", "text": "Heri a déplacé Ayk vers AFK", "at": 1700000006, "event": {"kind": "move", "actor": "Heri", "target": "Ayk", "to": "AFK"}}
            ]
        }"#;
    let parsed: ServerMessage = serde_json::from_str(raw).expect("valid history json");
    match parsed {
        ServerMessage::History { messages, .. } => {
            assert_eq!(messages.len(), 6);
            assert!(messages[0].event.is_none());

            let e_join = messages[1].event.as_ref().expect("join event");
            assert_eq!(e_join.kind, SystemEventKind::Join);
            assert_eq!(e_join.format(false), "Ayk a rejoint le salon");
            assert_eq!(e_join.format(true), "Ayk joined the room");

            let e_leave = messages[2].event.as_ref().expect("leave event");
            assert_eq!(e_leave.kind, SystemEventKind::Leave);
            assert_eq!(e_leave.format(false), "Ayk a quitté le salon");
            assert_eq!(e_leave.format(true), "Ayk left the room");

            let e_kick = messages[3].event.as_ref().expect("kick event");
            assert_eq!(e_kick.kind, SystemEventKind::Kick);
            assert_eq!(e_kick.actor.as_deref(), Some("Heri"));
            assert_eq!(e_kick.reason.as_deref(), Some("spam"));
            assert_eq!(e_kick.format(false), "Heri a expulsé Tom (spam)");
            assert_eq!(e_kick.format(true), "Heri kicked Tom (spam)");

            let e_ban = messages[4].event.as_ref().expect("ban event");
            assert_eq!(e_ban.kind, SystemEventKind::Ban);
            assert_eq!(e_ban.format(false), "Heri a banni Tom");
            assert_eq!(e_ban.format(true), "Heri banned Tom");

            let e_move = messages[5].event.as_ref().expect("move event");
            assert_eq!(e_move.kind, SystemEventKind::Move);
            assert_eq!(e_move.to.as_deref(), Some("AFK"));
            assert_eq!(e_move.format(false), "Heri a déplacé Ayk vers AFK");
            assert_eq!(e_move.format(true), "Heri moved Ayk to AFK");

            // Roundtrip serialization check
            let rejson = serde_json::to_string(&messages[3]).expect("serialize");
            let reparsed: Message = serde_json::from_str(&rejson).expect("deserialize");
            assert_eq!(reparsed.event, messages[3].event);
        }
        other => panic!("expected History, got {other:?}"),
    }
}

#[test]
fn pin_lines_parse_for_rooms_and_conversations() {
    // A room: « Ada pinned a message », its reply the line pinned.
    let msg: Message = serde_json::from_str(
        r#"{"id": 9, "channel": "general", "author": "u1", "name": "Ada", "text": "Ada a épinglé un message.", "at": 1, "reply": {"id": 4, "author": "u2", "name": "Mat", "text": "gg"}, "event": {"kind": "pin", "target": "Ada"}}"#,
    )
    .expect("pin line");
    let ev = msg.event.as_ref().expect("pin event");
    assert_eq!(ev.kind, SystemEventKind::Pin);
    assert_eq!(ev.format(false), "Ada a épinglé un message.");
    assert_eq!(ev.format(true), "Ada pinned a message.");
    assert_eq!(msg.reply.as_ref().map(|r| r.id), Some(4));
    // A conversation: a system note marked `pin`.
    let note: DirectNote = serde_json::from_str(
        r#"{"id": 12, "from": "ada", "text": "Ada a épinglé un message.", "at": 1, "system": true, "pin": true, "reply": {"id": 3, "author": "mat", "name": "Mat", "text": "gg"}}"#,
    )
    .expect("pin note");
    assert_eq!(note.pin, Some(true));
    assert_eq!(note.system, Some(true));
    assert_eq!(note.reply.as_ref().map(|r| r.id), Some(3));
}

#[test]
fn fileref_poster_is_optional_and_roundtrips() {
    let with_poster: FileRef = serde_json::from_str(
        r#"{"id":"aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa","type":"video/mp4","width":1280,"height":720,"poster":"bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb"}"#,
    )
    .expect("with poster");
    assert_eq!(
        with_poster.poster.as_deref(),
        Some("bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb")
    );
    let serialized = serde_json::to_string(&with_poster).expect("serialize");
    assert!(serialized.contains("\"poster\":\"bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb\""));

    let legacy: FileRef = serde_json::from_str(
        r#"{"id":"aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa","type":"video/mp4","width":1280,"height":720}"#,
    )
    .expect("without poster");
    assert!(legacy.poster.is_none());
    let legacy_json = serde_json::to_string(&legacy).expect("serialize legacy");
    assert!(!legacy_json.contains("poster"));
}
