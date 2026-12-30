//! Who may write in private, and hiding what a stream should not show.

use gpui::{Context, Div, FontWeight, Role, SharedString, div, prelude::*, px, rgb};

use crate::{
    assets::icon,
    i18n::Words,
    theme::ThemeTokens,
    ui::{
        RooftopApp, styled_text_input,
        pieces::settings::{card, card_title_icon, hint, row_below, setting_label, setting_text, soft_button, toggle_pill},
    },
};
use rooftop_core::e2ee_store::NativeVaultState;
use crate::ui::pieces::button::{Kind, button, text_button};

/// Post-quantum E2EE Account Key Vault card: status, reveal/copy 256-bit Recovery Key, and new-device unlock.
pub(super) fn e2ee_vault(
    app: &RooftopApp,
    w: Words,
    t: ThemeTokens,
    cx: &mut Context<RooftopApp>,
) -> Div {
    let state = app.e2ee_vault_state();
    let init_failed = app
        .home_e2ee
        .as_ref()
        .is_some_and(|m| m.vault_init_failed());
    let (badge_lbl, badge_col) = match state {
        Some(NativeVaultState::Ready) => (w.t("Protégé", "Protected"), t.green),
        Some(NativeVaultState::Locked) => (w.t("Verrouillé", "Locked"), t.amber),
        Some(NativeVaultState::Initializing) if init_failed => {
            (w.t("Échec synchro", "Sync failed"), t.red)
        }
        Some(NativeVaultState::Initializing) => (w.t("Initialisation", "Initializing"), t.accent_soft),
        None if app.home_e2ee_failed => (w.t("Indisponible", "Unavailable"), t.red),
        None if app.home_me.is_none() => (w.t("Connexion…", "Connecting…"), t.accent_soft),
        None => (w.t("Indisponible", "Unavailable"), t.red),
    };
    let rec_key = app.e2ee_recovery_key_string();
    let streamer = app.is_streamer_mode_active();
    let revealed = app.e2ee_recovery_reveal && !streamer;

    let mut body = div()
        .px_5()
        .py_4()
        .flex()
        .flex_col()
        .gap_3()
        .child(
            div()
                .flex()
                .items_center()
                .justify_between()
                .gap_2()
                .child(
                    div()
                        .flex()
                        .items_center()
                        .gap(px(8.))
                        .child(icon("shield", 15., t.c(badge_col)))
                        .child(
                            div()
                                .text_size(crate::theme::fsz(13.))
                                .font_weight(FontWeight::SEMIBOLD)
                                .text_color(t.c(t.t1))
                                .child(w.t(
                                    "Chiffrement post-quantique (MLS X-Wing)",
                                    "Post-quantum encryption (MLS X-Wing)",
                                )),
                        ),
                )
                .child(
                    div()
                        .px(px(8.))
                        .py(px(2.))
                        .rounded(px(6.))
                        .bg(t.ca(badge_col, 0x22))
                        .border_1()
                        .border_color(t.ca(badge_col, 0x55))
                        .text_size(crate::theme::fsz(11.))
                        .font_weight(FontWeight::BOLD)
                        .text_color(t.c(badge_col))
                        .child(badge_lbl),
                ),
        )
        .child(hint(
            w.t(
                "Protège les appels vocaux et vidéo (chiffrés de bout en bout sur serveurs compatibles) ainsi que les messages privés et salons chiffrés activés à la demande. Ta clé de récupération 256 bits restaure l'historique sur un nouvel appareil sans exposer tes clés au serveur.",
                "Protects voice and video calls (end-to-end encrypted on compatible servers) plus opt-in encrypted DMs and encrypted private channels. Your 256-bit recovery key restores history on a new device without exposing keys to the server.",
            ),
            t,
        ));

    match state {
        None if app.home_e2ee_failed => {
            body = body.child(
                div()
                    .w_full()
                    .p(px(10.))
                    .rounded(px(9.))
                    .bg(t.ca(t.red, 0x16))
                    .border_1()
                    .border_color(t.ca(t.red, 0x55))
                    .text_size(crate::theme::fsz(12.))
                    .text_color(t.c(t.t1))
                    .child(w.t(
                        "Le coffre de clés local E2EE n'a pas pu être chargé (état local corrompu ou inaccessible). Déconnecte-toi puis reconnecte-toi avec ta clé de récupération pour repartir d'un état sain.",
                        "Local E2EE key store failed to load (corrupt or unreadable local state). Sign out and sign back in with your recovery key to restore a clean state.",
                    )),
            );
        }
        None if app.home_me.is_none() => {
            body = body.child(hint(
                w.t(
                    "Connexion au serveur de compte en cours…",
                    "Connecting to the account server…",
                ),
                t,
            ));
        }
        None => {
            body = body.child(hint(
                w.t(
                    "Le coffre de clés E2EE n'est pas disponible sur ce serveur.",
                    "E2EE key vault is unavailable on this server.",
                ),
                t,
            ));
        }
        Some(NativeVaultState::Initializing) if init_failed => {
            body = body.child(
                div()
                    .w_full()
                    .p(px(10.))
                    .rounded(px(9.))
                    .bg(t.ca(t.red, 0x16))
                    .border_1()
                    .border_color(t.ca(t.red, 0x55))
                    .flex()
                    .items_center()
                    .justify_between()
                    .gap(px(8.))
                    .child(
                        div()
                            .flex_1()
                            .text_size(crate::theme::fsz(12.))
                            .text_color(t.c(t.t1))
                            .child(w.t(
                                "La synchronisation du coffre E2EE avec le serveur a échoué.",
                                "E2EE key vault sync with the server failed.",
                            )),
                    )
                    .child(
                        text_button("e2ee-vault-retry-btn", Kind::Quiet, w.t("Réessayer", "Retry"), t)
                            .flex_shrink_0()
                            .rounded(px(7.))
                            .border_1()
                            .border_color(t.hairline())
                            .text_color(t.c(t.t1))
                            .on_click(cx.listener(|this, _, _, cx| {
                                this.retry_home_e2ee_vault_sync(cx);
                            })),
                    ),
            );
        }
        Some(NativeVaultState::Initializing) => {
            body = body.child(hint(
                w.t(
                    "Synchronisation initiale du coffre de clés avec le serveur en cours…",
                    "Initial key vault sync with the server is in progress…",
                ),
                t,
            ));
        }
        Some(NativeVaultState::Locked) if streamer => {
            body = body.child(
                div()
                    .w_full()
                    .p(px(10.))
                    .rounded(px(9.))
                    .bg(t.ca(t.amber, 0x16))
                    .border_1()
                    .border_color(t.ca(t.amber, 0x55))
                    .text_size(crate::theme::fsz(12.))
                    .text_color(t.c(t.amber))
                    .child(w.t(
                        "Champ de clé de récupération masqué par le mode streamer : désactive le mode streamer pour déverrouiller ton coffre en toute sécurité.",
                        "Recovery key input hidden by streamer mode: disable streamer mode to unlock your vault safely.",
                    )),
            );
        }
        Some(NativeVaultState::Locked) => {
            body = body.child(
                div()
                    .w_full()
                    .p(px(10.))
                    .rounded(px(9.))
                    .bg(t.ca(t.amber, 0x16))
                    .border_1()
                    .border_color(t.ca(t.amber, 0x55))
                    .flex()
                    .flex_col()
                    .gap(px(8.))
                    .child(
                        div()
                            .text_size(crate::theme::fsz(12.))
                            .font_weight(FontWeight::SEMIBOLD)
                            .text_color(t.c(t.t1))
                            .child(w.t(
                                "Nouvel appareil : tu peux déjà envoyer et recevoir de nouveaux messages chiffrés. Colle ta clé de récupération pour déchiffrer ton ancien historique.",
                                "New device: you can already send and receive new encrypted messages. Paste your recovery key to decrypt past history.",
                            )),
                    )
                    .child(
                        div()
                            .text_size(crate::theme::fsz(11.5))
                            .text_color(t.c(t.t2))
                            .child(w.t(
                                "Où trouver ta clé : ouvre Réglages > Compte sur ton autre appareil (Windows, Mac, Linux ou téléphone).",
                                "Where to find your key: open Settings > Account on your other device (Windows, Mac, Linux, or phone).",
                            )),
                    )
                    .child(
                        div()
                            .flex()
                            .items_center()
                            .gap(px(8.))
                            .child(
                                styled_text_input(
                                    "e2ee-recovery-unlock-input",
                                    app.e2ee_recovery_input.downgrade(),
                                    "XXXXX-XXXXX-XXXXX-...",
                                    t.c(t.input_well),
                                    t.c(t.border),
                                    t.c(t.t1),
                                    t.c(t.t3),
                                )
                                .flex_1()
                                .h(px(34.))
                                .py(px(7.))
                                .px_3()
                                .rounded(px(8.)),
                            )
                            .child(
                                div()
                                    .id("e2ee-recovery-unlock-btn")
                                    .flex_shrink_0()
                                    .h(px(34.))
                                    .px_3()
                                    .rounded(px(8.))
                                    .bg(t.c(t.green))
                                    .hover(|s| s.opacity(0.9))
                                    .flex()
                                    .items_center()
                                    .cursor_pointer()
                                    .text_size(crate::theme::fsz(12.))
                                    .font_weight(FontWeight::BOLD)
                                    .text_color(rgb(0x06160C))
                                    .on_click(cx.listener(|this, _, _, cx| {
                                        this.submit_recovery_key_unlock(cx);
                                    }))
                                    .child(w.t("Déverrouiller", "Unlock")),
                            ),
                    )
                    .child(
                        div()
                            .pt_2()
                            .mt_1()
                            .border_t_1()
                            .border_color(t.ca(t.amber, 0x33))
                            .flex()
                            .flex_col()
                            .gap_2()
                            .when(!app.confirm_reset_e2ee_vault, |col| {
                                col.child(
                                    div()
                                        .flex()
                                        .items_center()
                                        .justify_between()
                                        .gap_3()
                                        .child(hint(
                                            w.t(
                                                "Tu n'as plus ton ancienne clé de récupération ?",
                                                "Lost your old recovery key?",
                                            ),
                                            t,
                                        ))
                                        .child(
                                            soft_button("e2ee-vault-reset-ask", t)
                                                .gap_1p5()
                                                .text_xs()
                                                .font_weight(FontWeight::MEDIUM)
                                                .text_color(t.c(t.t1))
                                                .cursor_pointer()
                                                .on_click(cx.listener(|this, _, _, cx| {
                                                    this.confirm_reset_e2ee_vault = true;
                                                    cx.notify();
                                                }))
                                                .child(icon("refresh-cw", 12., t.c(t.t2)))
                                                .child(w.t("Réinitialiser le coffre", "Reset key vault")),
                                        ),
                                )
                            })
                            .when(app.confirm_reset_e2ee_vault, |col| {
                                col.child(
                                    div()
                                        .text_xs()
                                        .text_color(t.c(t.red_hi))
                                        .child(w.t(
                                            "Crée un nouveau coffre de sauvegarde pour cet appareil. L'ancien historique chiffré sur d'anciens appareils ne pourra plus être restauré.",
                                            "Creates a fresh backup vault for this device. Locked history from previous devices will no longer be recoverable.",
                                        )),
                                )
                                .child(
                                    div()
                                        .flex()
                                        .items_center()
                                        .justify_end()
                                        .gap_2()
                                        .child(
                                            soft_button("e2ee-vault-reset-cancel", t)
                                                .text_xs()
                                                .font_weight(FontWeight::MEDIUM)
                                                .text_color(t.c(t.t1))
                                                .cursor_pointer()
                                                .on_click(cx.listener(|this, _, _, cx| {
                                                    this.confirm_reset_e2ee_vault = false;
                                                    cx.notify();
                                                }))
                                                .child(w.t("Annuler", "Cancel")),
                                        )
                                        .child(
                                            div()
                                                .id("e2ee-vault-reset-confirm")
                                                .role(Role::Button)
                                                .aria_label(w.t("Confirmer la réinitialisation", "Confirm reset"))
                                                .min_h(px(30.))
                                                .px_3()
                                                .py(px(5.))
                                                .rounded(px(8.))
                                                .bg(t.c(t.red))
                                                .hover(|s| s.bg(t.c(t.red_hi)))
                                                .flex()
                                                .items_center()
                                                .gap_1p5()
                                                .text_xs()
                                                .font_weight(FontWeight::SEMIBOLD)
                                                .text_color(rgb(0xFFFFFF))
                                                .cursor_pointer()
                                                .on_click(cx.listener(|this, _, _, cx| {
                                                    this.reset_home_e2ee_vault(cx);
                                                }))
                                                .child(icon("refresh-cw", 12., rgb(0xFFFFFF)))
                                                .child(w.t("Confirmer la réinitialisation", "Confirm reset")),
                                        ),
                                )
                            }),
                    ),
            );
        }
        Some(NativeVaultState::Ready) => {
            if streamer && app.e2ee_recovery_reveal {
                body = body.child(
                    div()
                        .w_full()
                        .px(px(10.))
                        .py(px(8.))
                        .rounded(px(8.))
                        .bg(t.c(t.s0))
                        .border_1()
                        .border_color(t.ca(t.amber, 0x55))
                        .text_size(crate::theme::fsz(11.5))
                        .text_color(t.c(t.amber))
                        .child(w.t(
                            "Masquée par le mode streamer.",
                            "Hidden by streamer mode.",
                        )),
                );
            } else if revealed {
                if let Some(ref key_str) = rec_key {
                    body = body.child(
                        div()
                            .w_full()
                            .px(px(10.))
                            .py(px(8.))
                            .rounded(px(8.))
                            .bg(t.c(t.s0))
                            .border_1()
                            .border_color(t.ca(t.green, 0x55))
                            .font(crate::theme::rooftop_mono_font(gpui::FontWeight::NORMAL))
                            .text_size(crate::theme::fsz(11.5))
                            .text_color(t.c(t.t1))
                            .child(key_str.clone()),
                    );
                } else {
                    body = body.child(
                        div()
                            .w_full()
                            .px(px(10.))
                            .py(px(8.))
                            .rounded(px(8.))
                            .bg(t.c(t.s0))
                            .border_1()
                            .border_color(t.ca(t.red, 0x55))
                            .text_size(crate::theme::fsz(11.5))
                            .text_color(t.c(t.red))
                            .child(w.t(
                                "Clé de récupération indisponible localement. Clique sur « Afficher » pour tenter de la générer ou réessaie après redémarrage.",
                                "Recovery key unavailable locally. Click \"Show\" to generate it or retry after restart.",
                            )),
                    );
                }
            }
            let showing_key = revealed && rec_key.is_some();
            body = body.child(
                div()
                    .flex()
                    .items_center()
                    .gap(px(8.))
                    .flex_wrap()
                    .child(
                        div()
                            .id("e2ee-recovery-reveal-btn")
                            .role(Role::Button)
                            .aria_label(if showing_key {
                            w.t("Masquer la clé", "Hide recovery key")
                        } else {
                            w.t("Afficher la clé de récupération", "Show recovery key")
                        })
                            .px_3()
                            .py(px(6.))
                            .rounded(px(8.))
                            .bg(t.c(t.s2))
                            .border_1()
                            .border_color(t.hairline_strong())
                            .hover(|s| s.bg(t.c(t.s3)))
                            .text_size(crate::theme::fsz(12.))
                            .font_weight(FontWeight::SEMIBOLD)
                            .text_color(t.c(t.t1))
                            .cursor_pointer()
                            .on_click(cx.listener(|this, _, _, cx| {
                                this.toggle_reveal_recovery_key(cx);
                            }))
                            .child(if showing_key {
                                w.t("Masquer la clé", "Hide recovery key")
                            } else {
                                w.t("Afficher la clé de récupération", "Show recovery key")
                            }),
                    )
                    .child(
                        div()
                            .id("e2ee-recovery-copy-btn")
                            .px_3()
                            .py(px(6.))
                            .rounded(px(8.))
                            .bg(t.ca(t.green, 0x22))
                            .border_1()
                            .border_color(t.ca(t.green, 0x55))
                            .hover(|s| s.bg(t.ca(t.green, 0x33)))
                            .text_size(crate::theme::fsz(12.))
                            .font_weight(FontWeight::SEMIBOLD)
                            .text_color(t.c(t.green))
                            .cursor_pointer()
                            .on_click(cx.listener(|this, _, _, cx| {
                                this.copy_recovery_key(cx);
                            }))
                            .child(w.t("Copier la clé 256 bits", "Copy 256-bit key")),
                    ),
            );
        }
    }

    card(t)
        .child(card_title_icon("shield", w.t("Coffre de clés E2EE", "E2EE Key Vault"), t))
        .child(body)
}

/// Who may write to one, whom one blocked, and what one hides while streaming.
pub(super) fn privacy(
    app: &RooftopApp,
    w: Words,
    t: ThemeTokens,
    cx: &mut Context<RooftopApp>,
) -> Div {
    card(t)
        .child(card_title_icon("lock", w.t("Confidentialité", "Privacy"), t))
        .when(app.home_me.is_some(), |c| c.child(dm_privacy(app, w, t, cx)).child(blocked_people(app, w, t, cx)))
        .child(streamer_mode(app, w, t, cx))
}

/// Everyone one blocked, each with the way back.
fn blocked_people(app: &RooftopApp, w: Words, t: ThemeTokens, cx: &mut Context<RooftopApp>) -> Div {
    if app.blocked_users.is_empty() {
        return row_below(12., t).child(setting_label(
            w.t("Personnes bloquées", "Blocked people"),
            w.t("Personne n'est bloqué.", "No one is blocked."),
            t,
        ));
    }
    let mut list = div().flex().flex_col();
    for person in &app.blocked_users {
        let id = person.id.clone();
        list = list.child(
            row_below(12., t)
                .child(setting_text(person.name.clone(), w.t("Personne bloquée", "Blocked person"), 13.5, t))
                .child(
                    button(SharedString::from(format!("acc-unblock-{id}")), Kind::Quiet, SharedString::from(format!("{} {}", w.t("Débloquer", "Unblock"), person.name)), t)
                        .flex_shrink_0()
                        .border_1()
                        .border_color(t.hairline())
                        .font_weight(FontWeight::MEDIUM)
                        .text_color(t.c(t.t1))
                        .on_click(cx.listener(move |this, _, _, cx| {
                            this.send_block(&id, false);
                            cx.notify();
                        }))
                        .child(w.t("Débloquer", "Unblock")),
                ),
        );
    }
    list
}

/// Who may write in private.
fn dm_privacy(
    app: &RooftopApp,
    w: Words,
    t: ThemeTokens,
    cx: &mut Context<RooftopApp>,
) -> Div {
    let cur_priv = app.dm_privacy.clone();
    let options = [
        ("friends", w.t("Amis uniquement", "Friends only")),
        ("private_servers", w.t("Serveurs privés", "Private servers")),
        ("servers", w.t("Tous mes serveurs", "All shared servers")),
        ("everyone", w.t("Tout le monde", "Everyone")),
    ];
    let mut pills = div().flex().items_center().gap(px(8.)).flex_wrap();
    for (val, label) in options {
        let selected = cur_priv == val;
        let val_str = val.to_string();
        pills = pills.child(
            div()
                .id(SharedString::from(format!("dm-priv-{val}")))
                .px_3()
                .py(px(6.))
                .rounded(px(8.))
                .bg(if selected { t.c(t.accent) } else { t.c(t.s2) })
                .border_1()
                .border_color(if selected { t.c(t.accent) } else { t.hairline() })
                .text_size(crate::theme::fsz(12.5))
                .font_weight(if selected { FontWeight::SEMIBOLD } else { FontWeight::NORMAL })
                .text_color(if selected { rgb(0xFFFFFF) } else { t.c(t.t2) })
                .cursor_pointer()
                .hover(|s| s.bg(if selected { t.c(t.accent_soft) } else { t.c(t.s3) }))
                .on_click(cx.listener(move |this, _, _, cx| {
                    this.set_dm_privacy(&val_str);
                    cx.notify();
                }))
                .child(label),
        );
    }
            div()
                .px_5()
                .py_4()
                .flex()
                .flex_col()
                .gap_2p5()
                .child(div().text_size(crate::theme::fsz(13.5)).font_weight(FontWeight::MEDIUM).text_color(t.c(t.t1)).child(w.t(
                    "Qui peut m'écrire ?",
                    "Who can send you a direct message?",
                )))
                .child(hint(
                    w.t(
                        "Les messages des autres arrivent en demande de message.",
                        "Messages from non-friends arrive as message requests.",
                    ),
                    t,
                ))
                .child(div().pt_1().child(pills))
}

/// What one hides while streaming.
fn streamer_mode(
    app: &RooftopApp,
    w: Words,
    t: ThemeTokens,
    cx: &mut Context<RooftopApp>,
) -> Div {
    let active = app.is_streamer_mode_active();
    div()
        .child(
            row_below(12., t)
                .gap_4()
                .child(setting_label(
                    w.t("Mode Streamer", "Streamer Mode"),
                    w.t(
                        "Masque l'email et les liens d'invitation, coupe les notifications, sons et Wizz.",
                        "Masks email and invite links, suppresses notifications, sounds, and nudges.",
                    ),
                    t,
                ))
                .child(toggle_pill("streamer-mode-toggle", active, t).on_click(cx.listener(|this, _, _, cx| {
                    let next = !this.is_streamer_mode_active();
                    this.set_streamer_mode(next);
                    cx.notify();
                }))),
        )
        .child(
            row_below(12., t)
                .gap_4()
                .child(setting_label(
                    w.t("Activer automatiquement avec OBS/Streamlabs", "Automatically enable with OBS/Streamlabs"),
                    w.t(
                        "Détecte OBS Studio, Streamlabs ou XSplit en arrière-plan.",
                        "Detects OBS Studio, Streamlabs, or XSplit running in the background.",
                    ),
                    t,
                ))
                .child(toggle_pill("streamer-mode-auto", app.store.streamer_mode_auto, t).on_click(cx.listener(|this, _, _, cx| {
                    this.set_streamer_mode_auto(!this.store.streamer_mode_auto);
                    cx.notify();
                }))),
        )
}
