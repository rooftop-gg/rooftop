//! What a server or a friend server answers when it refuses, in words.
use super::*;

pub(crate) fn is_transient_app_borrow_error(err: &anyhow::Error) -> bool {
    err.chain()
        .any(|cause| cause.is::<std::cell::BorrowMutError>())
}

pub(super) fn server_error_fallback(w: Words) -> &'static str {
    w.t(
        "Action refusée par le serveur.",
        "Request refused by the server.",
    )
}

pub(super) fn server_error_text(code: &str, w: Words) -> Option<&'static str> {
    match code {
        "forbidden" => Some(w.t(
            "Refusé : tu n'as pas le droit de faire ça.",
            "Refused: you are not allowed to do that.",
        )),
        "name_taken" => Some(w.t("Ce nom est déjà pris.", "That name is already taken.")),
        "paused" => Some(w.t("Tu es en pause dans ce salon.", "You are paused in this room.")),
        "no_guests" => Some(w.t("Ce salon n'accepte pas les invités.", "This room turns guests away.")),
        "banned_room" => Some(w.t("Tu es banni de ce salon.", "You are banned from this room.")),
        "private_room" => Some(w.t(
            "Ce salon est privé : demande son lien d'invitation pour entrer.",
            "This room is private: ask for its invite link to enter.",
        )),
        "readonly" => Some(w.t("Ce salon est en lecture seule.", "This room is read-only.")),
        "pins_max" => Some(w.t(
            "Ce salon a déjà 50 messages épinglés : désépingles-en un d’abord.",
            "This room already has 50 pinned messages: unpin one first.",
        )),
        "webhooks_max" => Some(w.t(
            "Limite de webhooks atteinte (10 par salon, 30 par serveur).",
            "Webhook limit reached (10 per room, 30 per server).",
        )),
        "emojis_max" => Some(w.t(
            "Limite de 50 emojis atteinte sur ce serveur.",
            "50 custom emojis limit reached on this server.",
        )),
        "roles_max" => Some(w.t(
            "Limite de 32 rôles atteinte sur ce serveur.",
            "32 roles limit reached on this server.",
        )),
        "events_max" => Some(w.t(
            "Limite de 100 événements atteinte sur ce serveur.",
            "100 events limit reached on this server.",
        )),
        "call_full" => Some(w.t("Ce salon vocal est plein.", "This voice room is full.")),
        "no_media" => Some(w.t(
            "Le vocal est indisponible sur ce serveur.",
            "Voice calls are unavailable on this server.",
        )),
        "slow_down" => Some(w.t(
            "Trop vite : attends une seconde.",
            "Too fast: wait a second.",
        )),
        "detail_required" => Some(w.t(
            "Précise brièvement la raison du signalement (5 caractères minimum).",
            "Please add a brief reason for your report (at least 5 characters).",
        )),
        "closed" => Some(w.t("Ce salon est fermé.", "This room is closed.")),
        "e2ee_required" => Some(w.t(
            "Chiffrement de bout en bout actif : message en clair refusé par le serveur.",
            "End-to-end encryption is active: plaintext message rejected by server.",
        )),
        "request_pending" => Some(w.t(
            "Demande déjà envoyée : attends que la personne accepte.",
            "Request already sent: wait for them to accept.",
        )),
        "request_text_only" => Some(w.t(
            "Une demande de message ne peut contenir que du texte (sans lien ni fichier).",
            "Message requests allow plain text only (no links or attachments).",
        )),
        "request_too_new" => Some(w.t(
            "Les nouveaux comptes doivent attendre 48 h avant d'envoyer une demande de message.",
            "New accounts must wait 48 hours before sending message requests.",
        )),
        "bad" => Some(server_error_fallback(w)),
        _ => None,
    }
}

pub(super) fn home_error_text(code: &str, w: Words) -> Option<&'static str> {
    match code {
        "nobody" => Some(w.t(
            "Aucun compte trouvé avec ce pseudo.",
            "No account found with that name.",
        )),
        "self" => Some(w.t(
            "Tu ne peux pas t'ajouter toi-même.",
            "You cannot add yourself.",
        )),
        "friends" => Some(w.t("Vous n'êtes plus amis.", "You are no longer friends.")),
        "slow" | "slow_down" => Some(w.t(
            "Trop vite : attends une seconde.",
            "Too fast: wait a second.",
        )),
        "detail_required" => Some(w.t(
            "Précise brièvement la raison du signalement (5 caractères minimum).",
            "Please add a brief reason for your report (at least 5 characters).",
        )),
        "unsure" => Some(w.t("Action refusée : réessaie.", "Action refused: try again.")),
        "full" => Some(w.t("Cet appel est plein.", "This call is full.")),
        "no_media" => Some(w.t(
            "Les appels sont temporairement indisponibles.",
            "Calls are temporarily unavailable.",
        )),
        "forbidden" => Some(w.t(
            "Refusé : tu n'as pas le droit de faire ça.",
            "Refused: you are not allowed to do that.",
        )),
        "sound_limit" => Some(w.t(
            "Limite de 24 sons atteinte. Supprime un son pour en ajouter un autre.",
            "Limit of 24 sounds reached. Remove a sound to add another.",
        )),
        "e2ee_required" => Some(w.t(
            "Chiffrement de bout en bout actif : message en clair refusé par le serveur.",
            "End-to-end encryption is active: plaintext message rejected by server.",
        )),
        "request_pending" => Some(w.t(
            "Demande déjà envoyée : attends que la personne accepte.",
            "Request already sent: wait for them to accept.",
        )),
        "request_text_only" => Some(w.t(
            "Une demande de message ne peut contenir que du texte (sans lien ni fichier).",
            "Message requests allow plain text only (no links or attachments).",
        )),
        "request_too_new" => Some(w.t(
            "Les nouveaux comptes doivent attendre 48 h avant d'envoyer une demande de message.",
            "New accounts must wait 48 hours before sending message requests.",
        )),
        "bad" => Some(server_error_fallback(w)),
        _ if code.starts_with("Home WS :") => Some(w.t(
            "Connexion aux amis interrompue, reconnexion…",
            "Friends connection interrupted, reconnecting…",
        )),
        _ if code.starts_with("Hors-ligne") => Some(w.t(
            "Hors-ligne : action non envoyée, reconnexion en cours…",
            "Offline: action not sent, reconnecting…",
        )),
        _ => None,
    }
}

/// Localized toast shown when the server refuses a chat message (`SayRefused`).
pub(super) fn say_refused_toast(is_dm: bool, code: &str, wait: Option<u32>, w: Words) -> String {
    if matches!(code, "slow_down" | "slow")
        && let Some(secs) = wait.filter(|&s| s > 0)
    {
        return match w.lang {
            Lang::Fr => format!("Trop vite : attends {secs} s."),
            Lang::En => format!("Too fast: wait {secs} s."),
        };
    }
    if is_dm {
        home_error_text(code, w)
    } else {
        server_error_text(code, w)
    }
    .unwrap_or_else(|| server_error_fallback(w))
    .to_string()
}

/// Concise inline failure reason displayed beside « Pas envoyé » / « Not sent » on a failed outbox row.
pub(crate) fn pending_failure_reason(code: Option<&str>, wait: Option<u32>, w: Words) -> Option<String> {
    match code? {
        "readonly" => Some(w.t("Salon en lecture seule", "Read-only room").to_string()),
        "paused" => Some(w.t("Tu es en pause", "You are paused").to_string()),
        "forbidden" => Some(w.t("Accès refusé", "Not allowed").to_string()),
        "slow_down" | "slow" => Some(match wait.filter(|&s| s > 0) {
            Some(secs) => match w.lang {
                Lang::Fr => format!("Attends {secs} s"),
                Lang::En => format!("Wait {secs} s"),
            },
            None => w.t("Trop vite", "Too fast").to_string(),
        }),
        "friends" => Some(w.t("Plus amis", "No longer friends").to_string()),
        "e2ee_required" => Some(w.t("Chiffrement requis", "Encryption required").to_string()),
        "request_pending" => Some(w.t("En attente d'acceptation", "Waiting for acceptance").to_string()),
        "request_text_only" => Some(w.t("Texte seul (sans lien ni fichier)", "Plain text only (no links or files)").to_string()),
        "request_too_new" => Some(w.t("Compte trop récent (48 h)", "Account too new (48 h)").to_string()),
        "timeout" => Some(w.t("Délai dépassé", "Timed out").to_string()),
        "banned_room" => Some(w.t("Banni du salon", "Banned from room").to_string()),
        "closed" => Some(w.t("Salon fermé", "Room closed").to_string()),
        "no_guests" => Some(w.t("Invités refusés", "Guests not allowed").to_string()),
        _ => None,
    }
}
