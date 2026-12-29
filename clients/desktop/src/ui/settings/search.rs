//! The settings' search: what is typed, and the words each card answers to.

/// Splits a Settings search query into accent-folded lowercase tokens (multi-token AND match).
pub(super) fn settings_query_tokens(query: &str) -> Vec<String> {
    query
        .split(|c: char| c.is_whitespace() || matches!(c, '-' | '/' | '\'' | '’' | ',' | '.'))
        .map(crate::ui::fold_mention_str)
        .filter(|tok| !tok.is_empty())
        .collect()
}

/// Returns `true` when `tokens` is empty or every token appears in the accent-folded `haystack`.
pub(super) fn card_matches(tokens: &[String], haystack: &str) -> bool {
    if tokens.is_empty() {
        return true;
    }
    let folded = crate::ui::fold_mention_str(haystack);
    tokens.iter().all(|tok| folded.contains(tok.as_str()))
}

pub(super) const KW_PROF_HERO: &str = "profil profile identite identity pseudo username nom name banniere banner statut status petite phrase mood bio titre note humeur en ligne online occupe busy ne pas deranger dnd absent away invisible avatar avatars photo image icone icon photo de profil profile picture upload televerser recadrer crop couleur color couleurs colors";

pub(super) const KW_PROF_STYLE: &str = "style chat couleur color couleurs colors texte text police font gras bold italique italic souligne underline barre strikethrough fond background wash preset theme message messages bulle";

pub(super) const KW_PROF_READING: &str = "lecture reading presence vue sobre sober view minimaliste minimalist absent auto away";

pub(super) const KW_AUD_ADVANCED: &str = "reglages avances advanced settings volume micro mic volume gain echo annulation echo aec niveau auto auto level agc";

pub(super) const KW_AUD_MIC: &str = "micro microphone entree input voix voice parler speak test micro mic test detection vocale voice activity vad appuyer pour parler push to talk ptt touche keybind sensibilite auto sensitivity reduction de bruit noise suppression rnnoise krisp reglages avances advanced settings volume micro mic volume gain echo annulation echo aec niveau auto auto level agc";

pub(super) const KW_AUD_HOTKEYS: &str = "raccourcis clavier keyboard shortcuts hotkeys keybind bind touche couper micro mute unmute sourdine deafen undeafen en jeu in game global";

pub(super) const KW_AUD_OUTPUT: &str = "sortie output ce que tu entends what you hear casque headphones haut parleur speaker ecouteurs volume audio son sound voix voices appel call";

pub(super) const KW_AUD_VIDEO: &str = "camera webcam video flou arriere plan background blur bokeh partage ecran screen share stream qualite quality fps resolution 720p 1080p 60fps clips enregistrement recording capture apercu preview bibliotheque library av1 codec hardware materiel gpu encodage nvenc vaapi";

pub(super) const KW_NOTIF_DESKTOP: &str = "notifications notification systeme desktop bureau alertes alerts messages mentions mp dm prive ne pas deranger dnd do not disturb occupe busy badge bandeau popup toast";

pub(super) const KW_NOTIF_SOUNDS: &str = "sons sounds pack volume audio alertes sonores soundboard soundbox effets effects bruitages mute deafen ptt join leave appel call ringtone sonnerie message mention rooftop msn wizz zumbido nudge";

pub(super) const KW_NOTIF_ROOMS: &str = "salons rooms par salon per room overrides exceptions muet mute silencieux silent notifications salon";

pub(super) const KW_APP_THEME: &str = "apparence appearance theme themes palette obsidian onyx papier nuit pluie matin ambiance ambiances fond wallpaper backdrop background accent sombre dark clair light couleur color couleurs colors taille police font size texte text zoom echelle scale compact standard confort grand";

pub(super) const KW_APP_LANG: &str = "langue language langage idioma sprache francais english french anglais espanol portugues deutsch traduction traduire translate translation chat message";

pub(super) const KW_APP_STARTUP: &str = "demarrage startup lancement launch application app minimiser minimized reduire tray barre systeme system tray fermer close quitter quit guide demarrage onboarding presentation tutoriel tour";

pub(super) const KW_APP_OVERLAY: &str = "overlay en jeu in game hud superposition coin corner position taille size opacite opacity transparence transparency qui parle speaking vocal voice jeu game jeux games raccourci shortcut hotkey notification notifications mention dm";

pub(super) const KW_AGENT_API: &str = "agent ia ai assistant personnel personal assistant connexion rapide quick setup cle api key token mcp claude codex cursor instructions integration bot";

pub(super) const KW_ACC_LOGIN: &str = "compte account connexion login email mail adresse handle identifiant serveur server session securite security";

pub(super) const KW_ACC_STREAMER: &str = "mode streamer obs streamlabs xsplit live confidentialite privacy masquer email invitations notifications sons wizz dm mp messages prives demandes requests amis serveurs personnes bloquees blocked block debloquer unblock";

pub(super) const KW_ACC_E2EE: &str = "chiffrement encryption e2ee post quantique quantum coffre vault cle recovery recuperation clefs securite security mls xwing verrouille locked deverrouiller unlock reinitialiser reset perdue lost passkey key transparency merkle dm mp";


pub(super) const KW_ACC_DEVICES: &str = "appareils devices sessions connectees connected telephone phone mobile ordinateur desktop pc deconnecter revoke";

pub(super) const KW_ACC_APP: &str = "application app version mise a jour update updates nouveautes whats new changelog regles communaute community rules diagnostics logs debug support";

pub(super) const KW_ACC_DANGER: &str = "zone sensible danger zone supprimer compte delete account effacer deconnexion sign out log out quitter";

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn settings_search_empty_matches_everything() {
        let tokens = settings_query_tokens("   ");
        assert!(tokens.is_empty());
        assert!(card_matches(&tokens, KW_AUD_MIC));
        assert!(card_matches(&tokens, KW_APP_THEME));
    }

    #[test]
    fn settings_search_accent_insensitive_fr_and_en() {
        let t_fr = settings_query_tokens("Thème police");
        assert!(card_matches(&t_fr, KW_APP_THEME));
        assert!(!card_matches(&t_fr, KW_AUD_MIC));

        let t_lang = settings_query_tokens("Langue");
        assert!(card_matches(&t_lang, KW_APP_LANG));
        assert!(!card_matches(&t_lang, KW_APP_THEME));
        assert!(card_matches(&settings_query_tokens("traduction"), KW_APP_LANG));

        let t_en = settings_query_tokens("font size");
        assert!(card_matches(&t_en, KW_APP_THEME));
        assert!(!card_matches(&t_en, KW_APP_OVERLAY));

        let t_acc = settings_query_tokens("écho");
        assert!(card_matches(&t_acc, KW_AUD_MIC));
        assert!(card_matches(&t_acc, KW_AUD_ADVANCED));

        let t_cam = settings_query_tokens("caméra");
        assert!(card_matches(&t_cam, KW_AUD_VIDEO));
        assert!(!card_matches(&t_cam, KW_AUD_OUTPUT));
    }

    #[test]
    fn settings_search_gamer_synonyms_and_multi_token_and() {
        let ptt = settings_query_tokens("push-to-talk");
        assert!(card_matches(&ptt, KW_AUD_MIC));
        assert!(!card_matches(&ptt, KW_AUD_OUTPUT));

        let hotkeys = settings_query_tokens("deafen hotkey");
        assert!(card_matches(&hotkeys, KW_AUD_HOTKEYS));
        assert!(!card_matches(&hotkeys, KW_AUD_MIC));

        let dnd = settings_query_tokens("dnd");
        assert!(card_matches(&dnd, KW_NOTIF_DESKTOP));
        assert!(card_matches(&dnd, KW_PROF_HERO));

        let agc = settings_query_tokens("niveau auto");
        assert!(card_matches(&agc, KW_AUD_ADVANCED));
        assert!(card_matches(&agc, KW_AUD_MIC));

        let nomatch = settings_query_tokens("micro overlay");
        assert!(!card_matches(&nomatch, KW_AUD_MIC));
        assert!(!card_matches(&nomatch, KW_APP_OVERLAY));
    }
}
