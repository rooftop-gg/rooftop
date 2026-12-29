use super::*;

fn fresh_input() -> FirstLaunchChoiceInput {
    FirstLaunchChoiceInput {
        is_guest: false,
        is_audit: false,
        from_deep_link: false,
        onboarded_at_server: false,
        already_seen_locally: false,
        just_signed_up: false,
        has_non_hub_space: false,
        has_friends: false,
    }
}

#[test]
fn never_interrupts_new_accounts_with_blocking_modal() {
    assert!(!should_show_first_launch_choice(fresh_input()));
    assert!(!should_show_first_launch_choice(FirstLaunchChoiceInput {
        just_signed_up: true,
        ..fresh_input()
    }));
    assert!(!should_show_first_launch_choice(FirstLaunchChoiceInput { is_guest: true, ..fresh_input() }));
    assert!(!should_show_first_launch_choice(FirstLaunchChoiceInput { from_deep_link: true, ..fresh_input() }));
}

#[test]
fn parses_and_validates_self_host_urls() {
    assert_eq!(parse_self_host_url("voice.example.com"), Some(("https://voice.example.com".into(), None)));
    assert_eq!(parse_self_host_url("https://voice.example.com:8443/join#i=abc123"), Some(("https://voice.example.com:8443".into(), Some("abc123".into()))));
    assert_eq!(parse_self_host_url("https://voice.example.com/#secretKey99"), Some(("https://voice.example.com".into(), Some("secretKey99".into()))));
    assert_eq!(parse_self_host_url("http://localhost:4301"), Some(("http://localhost:4301".into(), None)));
    assert_eq!(parse_self_host_url("http://127.0.0.1:4301/"), Some(("http://127.0.0.1:4301".into(), None)));
    assert_eq!(parse_self_host_url("http://voice.example.com"), None);
    assert_eq!(parse_self_host_url("https://user:pass@voice.example.com"), None);
    assert_eq!(parse_self_host_url("javascript:alert(1)"), None);
    assert_eq!(parse_self_host_url("not a url"), None);
    assert_eq!(parse_self_host_url(""), None);
    assert_eq!(
        parse_self_host_target("https://Voice.Example.COM:8443/join?lang=fr#i=abc123&a=adm999"),
        Some(("https://voice.example.com:8443".into(), Some("abc123".into()), Some("adm999".into())))
    );
    assert_eq!(
        parse_self_host_target("http://127.0.0.1:4301/#admin=claimKey42"),
        Some(("http://127.0.0.1:4301".into(), None, Some("claimKey42".into())))
    );
}

#[test]
fn builds_bounded_quick_voice_room_name() {
    assert_eq!(quick_voice_room_name("Alex", true), "Salon de Alex");
    assert_eq!(quick_voice_room_name("Alex", false), "Alex's room");
    assert_eq!(quick_voice_room_name("   ", true), "Mon salon");
    assert_eq!(quick_voice_room_name("", false), "My room");
    assert!(quick_voice_room_name(&"A".repeat(40), false).chars().count() <= 32);
}
