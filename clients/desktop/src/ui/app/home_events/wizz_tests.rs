use super::*;

fn person(id: &str, name: &str) -> FriendPerson {
    serde_json::from_value(serde_json::json!({ "id": id, "name": name })).unwrap()
}

#[test]
fn a_dm_wizz_names_the_friend_who_sent_it_not_rooftop() {
    let friends = [person("lea-id", "Lea")];
    // What the front desk sends for a 1:1 wizz: `{ t: 'wizz', with: 'lea-id' }`, so `from` is empty.
    assert_eq!(wizz_sender(&friends, &[], "lea-id", "", "Ami").0, "Lea");
}

#[test]
fn a_group_wizz_names_its_member_and_a_stranger_is_never_blank() {
    let friends = [person("lea-id", "Lea")];
    let group: DmGroup = serde_json::from_value(serde_json::json!({
        "id": "g:1", "name": "Bande", "people": [{ "id": "max-id", "name": "Max" }]
    }))
    .unwrap();
    assert_eq!(wizz_sender(&friends, &[], "g:1", "lea-id", "Ami").0, "Lea");
    assert_eq!(wizz_sender(&friends, std::slice::from_ref(&group), "g:1", "max-id", "Ami").0, "Max");
    assert_eq!(wizz_sender(&friends, &[], "x", "", "Ami").0, "Ami");
}
