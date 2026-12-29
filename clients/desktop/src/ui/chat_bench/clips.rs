//! The library of clips and recordings, where a recorded call goes, and the ambiances on their page (lot 11).
use super::*;
use crate::store::SavedClip;

fn clip(id: &str, title: &str, file: &str) -> SavedClip {
    SavedClip { id: id.into(), title: title.into(), path: file.into(), duration_secs: 90, size_bytes: 2_000_000, is_clip: id.starts_with("clip"), ..Default::default() }
}

fn saved(b: &mut Bench, clip: SavedClip, is_instant: bool) {
    let _rt_guard = b._rt.enter();
    b.window.update(|this, window, cx| {
        let account_gen = this.account_gen.load(Ordering::Relaxed);
        let _ = this.async_tx.send(AsyncResult::ClipSaved { account_gen, clip: Some(clip), is_instant });
        this.drain_async_results(window, cx);
    });
    b.window.draw();
}

#[test]
fn a_recorded_call_goes_to_the_library_with_nothing_between() {
    on_big_stack(|| {
        let mut b = open_room(1);
        saved(&mut b, clip("clip-1", "Clip 30s", "/nowhere/clip-1.ogg"), true);
        assert!(b.window.read(|this, _| this.active_modal.is_none()), "a clip of the sound leaves the screen as it is");
        saved(&mut b, clip("rec-1", "Réunion #Salon", "/nowhere/rec-1.ogg"), false);
        assert!(b.window.read(|this, _| this.active_modal == Some(ModalKind::ClipsLibrary)));
        let said = buttons(&mut b);
        for name in ["Lire", "Envoyer", "Télécharger", "Supprimer"] {
            assert_eq!(said.iter().filter(|l| *l == name).count(), 2, "{name} on each row: {said:?}");
        }
        for gone in ["Transcri", "Résum", "Récap", "Studio", "texte"] {
            assert!(!said.iter().any(|l| l.contains(gone)), "{gone} is gone: {said:?}");
        }
    });
}

#[test]
fn a_summary_made_before_opens_from_its_row_and_leaves_with_its_recording() {
    on_big_stack(|| {
        let dir = std::env::temp_dir().join(format!("rooftop-library-text-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let (sound, text) = (dir.join("rec-1.ogg"), dir.join("rec-1.md"));
        std::fs::write(&sound, "son").unwrap();
        let mut old = clip("rec-1", "Réunion #Salon", &sound.to_string_lossy());
        old.recap = "On part lundi.".into();
        let mut clips = vec![old];
        assert!(crate::recorder::keep_saved_texts(&mut clips, crate::i18n::Lang::Fr));
        assert!(std::fs::read_to_string(&text).unwrap().contains("On part lundi."));

        let mut b = open_room(1);
        b.frame(move |this| {
            this.store.clips = clips;
            this.active_modal = Some(ModalKind::ClipsLibrary);
        });
        assert!(buttons(&mut b).iter().any(|l| l == "Ouvrir le texte (résumé, transcription)"));
        click_button(&mut b, "Supprimer");
        assert!(text.exists() && sound.exists(), "one click asks first");
        click_button(&mut b, "Confirmer ?");
        assert!(b.window.read(|this, _| this.store.clips.is_empty()));
        assert!(!text.exists() && !sound.exists());
        let _ = std::fs::remove_dir_all(&dir);
    });
}

#[test]
fn every_ambiance_setting_is_in_appearance() {
    fn page(this: &mut RooftopApp) {
        this.store.ambiance.kind = rooftop_core::ambiance::AmbianceKind::Nuit;
        this.open_settings(SettingsTab::Appearance);
    }
    on_big_stack(|| {
        let seen = shaped_sizes(14, (1280., 2400.), page);
        for text in ["Aucune", "Nuit", "Crépuscule", "Pluie", "Matin", "+ Image", "Intensité du fond", "Accent"] {
            assert!(seen.contains_key(text), "{text} is on the page: {:?}", seen.keys().collect::<Vec<_>>());
        }
    });
}
