use super::*;

#[test]
fn every_collector_badge_has_distinct_crate_metadata_and_reveal_copy() {
    let fr = Words::new(Lang::Fr);
    let en = Words::new(Lang::En);
    for (id, expected_name) in [
        (EARLY_26_BADGE, "Early Adopter '26"),
        (O4B_BADGE, "Out 4 Blood"),
        (WEREWOLF_BADGE, "Werewolf"),
    ] {
        assert_eq!(badge_name(id), expected_name);
        assert!(crate_title(id, fr).contains(expected_name));
        assert!(crate_title(id, en).contains(expected_name));
        assert!(!crate_subtitle(id, fr).contains("révéler ta récompense"));
        assert!(!crate_subtitle(id, en).contains("reveal your reward"));
        assert!(!badge_description(id, fr).contains("onglet Jeux"));
        assert!(!badge_description(id, en).contains("Games tab"));
        assert!(badge_reveal_image(id).is_some());
    }
    assert!(badge_worn_line(O4B_BADGE, true, en).contains("Chat style"));
    assert!(badge_worn_line(WEREWOLF_BADGE, true, en).contains("Chat style"));
    assert_eq!(badge_worn_line(EARLY_26_BADGE, true, fr), "Badge équipé sur ton profil.");
    assert_eq!(badge_worn_line(O4B_BADGE, false, fr), "Masqué", "hidden from the reveal: the line says so");
    assert!(lootbox_open_empty_image().is_some());
}

#[test]
fn loot_rail_icon_hides_when_idle_after_campaign_cutoff() {
    let before = EARLY_26_CUTOFF_MS - 1_000;
    let after = EARLY_26_CUTOFF_MS + 1_000;
    assert!(has_active_loot_campaign(before));
    assert!(!has_active_loot_campaign(after));
    assert!(should_show_loot_rail_icon(0, 0, false, before));
    assert!(!should_show_loot_rail_icon(0, 0, false, after));
    assert!(should_show_loot_rail_icon(1, 0, false, after));
    assert!(should_show_loot_rail_icon(0, 1, false, after), "a badge owner keeps the way to their badges");
    assert!(should_show_loot_rail_icon(0, 0, true, after));
}
