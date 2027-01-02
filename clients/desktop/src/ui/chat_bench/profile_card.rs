//! One's profile card in the settings: everything changes in it, no window opens.
use super::*;

fn profile_bench(lang: crate::i18n::Lang, w: f32, h: f32) -> Bench {
    let mut b = open_room_sized(1, w, h);
    b.frame(|this| {
        this.store.lang = lang;
        this.open_settings(SettingsTab::Profile);
    });
    b
}

fn shown(b: &mut Bench, label: &str) -> bool {
    labelled_bounds(b, label).iter().any(|(l, _)| l == label)
}

/// Gives the app what the picture chooser hands over.
fn pick_a_photo(b: &mut Bench) {
    let _rt_guard = b._rt.enter();
    b.window.update(|this, window, cx| {
        let photo = crate::assets::decode_avatar_crop_preview(this.images.preset_bytes(0).to_vec()).expect("a picture");
        let _ = this.async_tx.send(AsyncResult::AvatarCropLoaded { target: AvatarCropTarget::Profile, res: Ok(photo) });
        this.drain_async_results(window, cx);
    });
    b.window.draw();
}

fn an_avatar(pick: u64) -> AsyncResult {
    AsyncResult::AvatarUploaded {
        pick,
        fid: "mine".into(),
        profile_id: crate::profiles::DEFAULT_PROFILE_ID.into(),
        server_base: None,
    }
}

fn arrives(b: &mut Bench, res: AsyncResult) {
    let _rt_guard = b._rt.enter();
    b.window.update(|this, window, cx| {
        this.home_live = true;
        let _ = this.async_tx.send(res);
        this.drain_async_results(window, cx);
    });
    b.window.draw();
}

#[test]
fn the_photo_and_the_colour_open_inside_the_card() {
    on_big_stack(|| {
        for (lang, w, change, done, all, fewer) in [
            (crate::i18n::Lang::Fr, 1280., "Changer la photo et la couleur", "Terminé", "Voir les 32 avatars", "Afficher moins"),
            (crate::i18n::Lang::En, 860., "Change photo and color", "Done", "See all 32 avatars", "Show fewer"),
        ] {
            let mut b = profile_bench(lang, w, 1000.);
            assert!(!shown(&mut b, done));
            click_button(&mut b, change);
            assert!(shown(&mut b, done));
            assert_eq!(labelled_bounds(&mut b, "Avatar ").len(), 12);
            click_button(&mut b, all);
            assert_eq!(labelled_bounds(&mut b, "Avatar ").len(), 32);
            click_button(&mut b, fewer);
            click_button(&mut b, "Avatar 9");
            b.window.read(|this, _| assert_eq!(this.editing_profile().avatar.as_deref(), Some("preset:8")));
            for (label, at) in labelled_bounds(&mut b, "") {
                assert!(f32::from(at.right()) <= w + 0.5, "{lang:?} {w}: {label:?} leaves the window, {at:?}");
            }
            click_button(&mut b, done);
            assert!(!shown(&mut b, done));
            b.window.read(|this, _| assert!(this.active_modal.is_none()));
        }
    });
}

#[test]
fn profile_banner_has_a_wide_frame_and_cancel_keeps_the_avatar() {
    on_big_stack(|| {
        let mut b = profile_bench(crate::i18n::Lang::Fr, 1280., 900.);
        let before = b.window.read(|this, _| this.my_avatar.clone());
        let photo = b.window.read(|this, _| crate::assets::decode_avatar_crop_preview(this.images.preset_bytes(0).to_vec()).unwrap());
        arrives(&mut b, AsyncResult::AvatarCropLoaded { target: AvatarCropTarget::ProfileBanner, res: Ok(photo) });
        b.window.read(|this, _| {
            assert!(this.profile_crop() && this.active_modal.is_none());
            assert_eq!(this.avatar_crop.as_ref().unwrap().view_height(240.), 80.);
        });
        click_button(&mut b, "Annuler");
        b.window.read(|this, _| {
            assert!(!this.profile_crop());
            assert_eq!(this.my_avatar, before);
        });
    });
}

#[test]
fn older_banner_uploads_cannot_replace_a_newer_choice_or_undo_removal() {
    on_big_stack(|| {
        let mut b = profile_bench(crate::i18n::Lang::Fr, 1280., 900.);
        let upload = |pick, id: &str| AsyncResult::ProfileBannerUploaded { pick, id: id.into() };
        b.frame(|this| { this.next_banner_pick(); });
        let first = b.window.read(|this, _| this.profile_banner_pick);
        b.frame(|this| { this.next_banner_pick(); });
        let second = b.window.read(|this, _| this.profile_banner_pick);
        arrives(&mut b, upload(second, "new"));
        arrives(&mut b, upload(first, "old"));
        b.window.read(|this, _| assert_eq!(this.editing_profile().profile_banner.as_deref(), Some("new")));

        b.frame(|this| { this.next_banner_pick(); });
        let pending = b.window.read(|this, _| this.profile_banner_pick);
        b.frame(|this| this.save_profile_patch(crate::profiles::DEFAULT_PROFILE_ID, serde_json::json!({ "profileBanner": null })));
        arrives(&mut b, upload(pending, "removed"));
        b.window.read(|this, _| assert!(this.editing_profile().profile_banner.is_none()));
    });
}

#[test]
fn a_photo_is_framed_in_the_card_and_a_replaced_one_is_let_go() {
    on_big_stack(|| {
        let mut b = profile_bench(crate::i18n::Lang::Fr, 1280., 900.);
        pick_a_photo(&mut b);
        b.window.read(|this, _| assert!(this.profile_crop() && this.active_modal.is_none()));
        for label in ["Autre image", "Annuler", "Appliquer", "Recentrer"] {
            assert!(shown(&mut b, label), "{label}");
        }
        click_button(&mut b, "Zoomer");
        b.window.read(|this, _| assert_eq!(this.avatar_crop.as_ref().map(|c| c.zoom), Some(1.25)));
        click_button(&mut b, "Recentrer");
        b.window.read(|this, _| assert_eq!(this.avatar_crop.as_ref().map(|c| c.zoom), Some(1.)));

        // Cancelled while it was leaving: it comes too late, and the photo and the colour are there again.
        let gone = b.window.read(|this, _| this.avatar_pick);
        click_button(&mut b, "Annuler");
        assert!(shown(&mut b, "Importer une photo"));
        arrives(&mut b, an_avatar(gone));
        b.window.read(|this, _| assert_ne!(this.my_avatar.as_deref(), Some("mine")));

        let now = b.window.read(|this, _| this.avatar_pick);
        click_button(&mut b, "Avatar 1");
        arrives(&mut b, an_avatar(now));
        b.window.read(|this, _| assert_eq!(this.my_avatar.as_deref(), Some("preset:0"), "the last choice stays"));

        let now = b.window.read(|this, _| this.avatar_pick);
        arrives(&mut b, an_avatar(now));
        b.window.read(|this, _| assert_eq!(this.editing_profile().avatar.as_deref(), Some("mine")));

        // Taken off while a picture is still leaving: it does not come back.
        click_button(&mut b, "Retirer");
        arrives(&mut b, an_avatar(now));
        b.window.read(|this, _| assert!(this.my_avatar.is_none() && this.editing_profile().avatar.is_none()));
        assert!(!shown(&mut b, "Retirer"));
    });
}

#[test]
fn the_name_the_message_and_the_status_change_in_the_card() {
    on_big_stack(|| {
        let mut b = profile_bench(crate::i18n::Lang::Fr, 1280., 900.);
        click_button(&mut b, "Modifier");
        b.window.update(|this, _, cx| this.prof_alt_name_input.update(cx, |s, cx| s.emplace("Capitaine", cx)));
        b.window.draw();
        click_button(&mut b, "OK");
        b.window.read(|this, _| assert!(this.editing_profile().name == "Capitaine" && !this.editing_display_name));

        assert!(!shown(&mut b, "OK"), "nothing to keep yet");
        b.window.update(|this, _, cx| this.prof_alt_mood_input.update(cx, |s, cx| s.emplace("sur le toit", cx)));
        b.window.draw();
        click_button(&mut b, "OK");
        b.window.read(|this, _| assert_eq!(this.editing_profile().mood.as_deref(), Some("sur le toit")));
        assert!(!shown(&mut b, "OK"));

        let busy = b.window.read(|this, _| Words::new(this.store.lang).status_busy());
        click_button(&mut b, busy);
        b.window.read(|this, _| assert!(this.store.status == PresenceStatus::Busy));

        // Leaving the settings closes the step that was open.
        click_button(&mut b, "Changer la photo et la couleur");
        b.frame(|this| {
            this.leave_settings_if_needed();
            this.open_settings(SettingsTab::Profile);
        });
        assert!(!shown(&mut b, "Terminé"));
    });
}
