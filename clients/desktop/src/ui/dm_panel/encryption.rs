//! A conversation's encryption, in its panel: off, one line that unfolds; on, its state and its safety code.
use super::*;

/// Opt-in Post-Quantum E2EE toggle & security card rendered inside 1:1 DM and Group DM info panels.
/// Standard DMs are cloud-synced by default; enabling encryption turns on strict fail-closed X-Wing E2EE.
pub(super) fn render_dm_e2ee_card(
    app: &RooftopApp,
    target_id: &str,
    t: ThemeTokens,
    w: Words,
    cx: &mut Context<RooftopApp>,
) -> Option<AnyElement> {
    if !app.can_enable_dm_e2ee(target_id) {
        return None;
    }
    let enabled = app.is_dm_e2ee_enabled(target_id);
    if !enabled {
        let open = app.e2ee_unfolded.as_deref() == Some(target_id);
        let row_target = target_id.to_string();
        let row = div()
            .id("dm-e2ee-row")
            .role(gpui::Role::Button)
            .aria_label(w.t("Chiffrement", "Encryption"))
            .aria_expanded(open)
            .w_full()
            .px(px(6.))
            .py(px(7.))
            .rounded(px(8.))
            .hover(|s| s.bg(t.c(t.s2)))
            .flex()
            .items_center()
            .gap(px(12.))
            .cursor_pointer()
            .on_click(cx.listener(move |this, _, _, cx| {
                this.e2ee_unfolded = (!open).then(|| row_target.clone());
                cx.notify();
            }))
            .child(icon("shield", 15., t.c(t.t2)))
            .child(
                div()
                    .flex_1()
                    .min_w_0()
                    .child(div().text_size(crate::theme::fsz(13.)).font_weight(FontWeight::SEMIBOLD).text_color(t.c(t.t1)).child(w.t("Chiffrement", "Encryption")))
                    .child(div().text_size(crate::theme::fsz(12.)).text_color(t.c(t.t2)).child(w.t("Désactivé", "Off"))),
            )
            .child(icon(if open { "chevron-down" } else { "chevron-right" }, 14., t.c(t.t2)));
        if !open {
            return Some(row.into_any_element());
        }
        let toggle_target = target_id.to_string();
        let enable_lbl = w.t("Activer le chiffrement", "Enable encryption");
        let card = div()
            .w_full()
            .p(px(12.))
            .rounded(px(12.))
            .bg(t.c(t.s2))
            .border_1()
            .border_color(t.hairline())
            .flex()
            .flex_col()
            .gap(px(8.))
            .child(
                div()
                    .text_size(crate::theme::fsz(11.))
                    .text_color(t.c(t.t3))
                    .child(w.t(
                        "Messages synchronisés sur tous tes appareils (Web, Bureau, mobile). Active le chiffrement pour passer cette conversation en mode zéro-connaissance.",
                        "Messages sync across all your devices (Web, Desktop, mobile). Enable encryption to switch this chat to zero-knowledge mode.",
                    )),
            )
            .child(
                div()
                    .id(SharedString::from(format!("dm-e2ee-toggle-{target_id}")))
                    .role(gpui::Role::Button)
                    .aria_label(enable_lbl)
                    .w_full()
                    .px(px(10.))
                    .py(px(6.))
                    .rounded(px(8.))
                    .bg(t.c(t.s3))
                    .border_1()
                    .border_color(t.hairline())
                    .hover(|s| s.border_color(t.ca(t.green, 0x66)).bg(t.ca(t.green, 0x16)))
                    .cursor_pointer()
                    .flex()
                    .items_center()
                    .justify_center()
                    .gap(px(6.))
                    .text_size(crate::theme::fsz(11.5))
                    .font_weight(FontWeight::SEMIBOLD)
                    .text_color(t.c(t.t1))
                    .on_click(cx.listener(move |this, _, _, cx| {
                        this.set_dm_e2ee(&toggle_target, true, cx);
                    }))
                    .child(icon("shield", 13., t.c(t.green)))
                    .child(enable_lbl),
            );
        return Some(div().w_full().flex().flex_col().gap(px(6.)).child(row).child(card).into_any_element());
    }

    let session = app.dm_e2ee_session_info(target_id);
    let vault_st = app.e2ee_vault_state();
    let vault_init_failed = app
        .home_e2ee
        .as_ref()
        .is_some_and(|m| m.vault_init_failed());
    let is_pq = session
        .as_ref()
        .is_some_and(|i| i.suite == rooftop_core::e2ee::DM_MLS_SUITE);
    let tone = if session.is_some() {
        t.green
    } else if vault_init_failed || app.home_e2ee_failed {
        t.red
    } else {
        t.amber
    };
    let title = if session.is_some() {
        if is_pq {
            w.t("Chiffrement post-quantique", "Post-quantum E2EE")
        } else {
            w.t("Chiffrement de bout en bout", "End-to-end encrypted")
        }
    } else if matches!(vault_st, Some(rooftop_core::e2ee_store::NativeVaultState::Locked)) {
        w.t("Coffre de clés verrouillé", "Key vault locked")
    } else if vault_init_failed || app.home_e2ee_failed {
        w.t("Échec synchro E2EE", "E2EE sync failed")
    } else {
        w.t("Synchronisation E2EE…", "Syncing E2EE…")
    };
    let mut card = div()
        .w_full()
        .p(px(12.))
        .rounded(px(12.))
        .bg(t.ca(tone, 0x12))
        .border_1()
        .border_color(t.ca(tone, 0x44))
        .flex()
        .flex_col()
        .gap(px(8.))
        .child(
            div()
                .flex()
                .items_center()
                .justify_between()
                .gap(px(6.))
                .child(
                    div()
                        .flex()
                        .items_center()
                        .gap(px(6.))
                        .child(icon("shield", 14., t.c(tone)))
                        .child(
                            div()
                                .text_size(crate::theme::fsz(12.))
                                .font_weight(FontWeight::BOLD)
                                .text_color(t.c(tone))
                                .child(title),
                        ),
                )
                .when_some(session.as_ref(), |row, info| {
                    row.child(
                        div()
                            .px(px(6.))
                            .py(px(1.))
                            .rounded(px(6.))
                            .bg(t.ca(t.green, 0x24))
                            .text_size(crate::theme::fsz(10.5))
                            .font_weight(FontWeight::SEMIBOLD)
                            .text_color(t.c(t.green))
                            .child(format!("E{}", info.epoch)),
                    )
                }),
        );

    if matches!(
        vault_st,
        Some(rooftop_core::e2ee_store::NativeVaultState::Locked)
    ) {
        card = card
            .child(
                div()
                    .text_size(crate::theme::fsz(11.))
                    .text_color(t.c(t.t2))
                    .child(w.t(
                        "Coffre verrouillé sur cet appareil : déverrouille ta clé dans Réglages → Compte pour lire l'ancien historique.",
                        "Vault locked on this device: unlock your key in Settings → Account to read older history.",
                    )),
            )
            .child(
                div()
                    .id(SharedString::from(format!("dm-e2ee-unlock-{target_id}")))
                    .px(px(10.))
                    .py(px(5.))
                    .rounded(px(8.))
                    .bg(t.c(t.amber))
                    .hover(|s| s.opacity(0.9))
                    .cursor_pointer()
                    .text_size(crate::theme::fsz(11.))
                    .font_weight(FontWeight::BOLD)
                    .text_color(rgb(0x160E04)) // design-ok: dark words on amber, on every theme
                    .on_click(cx.listener(|this, _, _, cx| {
                        this.open_settings(crate::ui::SettingsTab::Account);
                        cx.notify();
                    }))
                    .child(w.t("Déverrouiller le coffre", "Unlock key vault")),
            );
    }

    if let Some(info) = session {
        let code_copy = info.safety_code.clone();
        let suite_label = if info.suite == rooftop_core::e2ee::DM_MLS_SUITE {
            "OpenMLS X-Wing (ML-KEM-768 + X25519)"
        } else {
            info.suite.as_str()
        };
        card = card
            .child(
                div()
                    .text_size(crate::theme::fsz(11.))
                    .text_color(t.c(t.t2))
                    .child(format!(
                        "{suite_label} · {} {}",
                        info.device_count,
                        w.t("appareil(s) actif(s)", "active device(s)")
                    )),
            )
            .child(
                div()
                    .id(SharedString::from(format!("dm-e2ee-code-{target_id}")))
                    .w_full()
                    .px(px(8.))
                    .py(px(6.))
                    .rounded(px(8.))
                    .bg(t.c(t.s1))
                    .border_1()
                    .border_color(t.hairline())
                    .hover(|s| s.border_color(t.ca(t.green, 0x66)))
                    .cursor_pointer()
                    .tip_button(
                        w.t("Cliquer pour copier le code de sécurité", "Click to copy safety code"),
                        t,
                    )
                    .on_click(cx.listener(move |this, _, _, cx| {
                        this.copy_e2ee_safety_code(&code_copy, cx);
                    }))
                    .font(crate::theme::rooftop_mono_font(gpui::FontWeight::NORMAL))
                    .text_size(crate::theme::fsz(11.))
                    .text_color(t.c(t.t1))
                    .child(info.safety_code),
            );
        if let Some(kt) = app.dm_kt_status(target_id) {
            if kt.verified {
                card = card.child(
                    div()
                        .text_size(crate::theme::fsz(10.5))
                        .text_color(t.c(t.green))
                        .child(format!(
                            "{} · #{}",
                            w.t("Key Transparency vérifiée", "Key Transparency verified"),
                            kt.tree_size
                        )),
                );
            } else if kt.mismatch.is_some() {
                card = card.child(
                    div()
                        .text_size(crate::theme::fsz(10.5))
                        .font_weight(FontWeight::BOLD)
                        .text_color(t.c(t.red))
                        .child(w.t(
                            "Alerte Key Transparency : incohérence détectée sur le journal des clés.",
                            "Key Transparency alert: cryptographic mismatch detected in key log.",
                        )),
                );
            }
        }
    } else if vault_init_failed {
        card = card
            .child(
                div()
                    .text_size(crate::theme::fsz(11.))
                    .text_color(t.c(t.t2))
                    .child(w.t(
                        "La synchronisation du coffre E2EE avec le serveur a échoué.",
                        "E2EE key vault sync with the server failed.",
                    )),
            )
            .child(
                div()
                    .id(SharedString::from(format!("dm-e2ee-retry-{target_id}")))
                    .px(px(10.))
                    .py(px(5.))
                    .rounded(px(8.))
                    .bg(t.c(t.s2))
                    .border_1()
                    .border_color(t.hairline())
                    .hover(|s| s.bg(t.c(t.s3)))
                    .cursor_pointer()
                    .text_size(crate::theme::fsz(11.))
                    .font_weight(FontWeight::SEMIBOLD)
                    .text_color(t.c(t.t1))
                    .on_click(cx.listener(|this, _, _, cx| {
                        this.retry_home_e2ee_vault_sync(cx);
                    }))
                    .child(w.t("Réessayer", "Retry")),
            );
    } else if !matches!(
        vault_st,
        Some(rooftop_core::e2ee_store::NativeVaultState::Locked)
    ) {
        card = card.child(
            div()
                .text_size(crate::theme::fsz(11.))
                .text_color(t.c(t.t2))
                .child(w.t(
                    "Négociation des clés post-quantiques en cours…",
                    "Negotiating post-quantum keys…",
                )),
        );
    }

    let disable_target = target_id.to_string();
    let disable_lbl = w.t(
        "Désactiver pour les nouveaux messages",
        "Turn off for new messages",
    );
    card = card.child(
        div()
            .id(SharedString::from(format!("dm-e2ee-toggle-{target_id}")))
            .role(gpui::Role::Button)
            .aria_label(disable_lbl)
            .w_full()
            .px(px(8.))
            .py(px(5.))
            .rounded(px(8.))
            .hover(|s| s.bg(t.c(t.s2)))
            .cursor_pointer()
            .flex()
            .items_center()
            .justify_center()
            .text_size(crate::theme::fsz(11.))
            .text_color(t.c(t.t3))
            .on_click(cx.listener(move |this, _, _, cx| {
                this.set_dm_e2ee(&disable_target, false, cx);
            }))
            .child(disable_lbl),
    );

    Some(card.into_any_element())
}
