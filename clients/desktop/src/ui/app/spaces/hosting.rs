//! Owner-only self-hosted VPS settings actions (`/api/server/hosting*`) inside `Server settings`.
use crate::ui::*;
use rooftop_core::protocol::{HostingAuthMethods, HostingSnapshot};
use rooftop_net::hosting::HostingSmtpSaveRequest;

#[derive(Debug, Clone)]
pub struct HostingPanelState {
    pub server_base: String,
    pub req_gen: u64,
    pub loading: bool,
    pub busy: bool,
    pub error: Option<String>,
    /// `(is_error, message)`
    pub notice: Option<(bool, String)>,
    pub snapshot: Option<HostingSnapshot>,
    pub smtp_security: String,
    pub smtp_show_pass: bool,
    pub smtp_expanded: bool,
    pub delete_armed_id: Option<String>,
    pub copied_key: Option<(&'static str, Instant)>,
}

impl Default for HostingPanelState {
    fn default() -> Self {
        Self {
            server_base: String::new(),
            req_gen: 0,
            loading: false,
            busy: false,
            error: None,
            notice: None,
            snapshot: None,
            smtp_security: "starttls".to_string(),
            smtp_show_pass: false,
            smtp_expanded: false,
            delete_armed_id: None,
            copied_key: None,
        }
    }
}

impl RooftopApp {
    /// True only when connected to a standalone self-hosted VPS (`info.standalone == Some(true)`)
    /// as its server owner (`me.admin == true`). Always false on hosted multi-tenant servers.
    pub fn can_manage_hosting(&self) -> bool {
        let standalone = self.server_info.as_ref().and_then(|i| i.standalone) == Some(true);
        let is_owner = self
            .me
            .as_ref()
            .and_then(|id| self.members.get(id))
            .is_some_and(|m| m.admin);
        standalone && is_owner
    }

    pub fn reset_hosting_panel(&mut self) {
        let next_gen = self.hosting_panel.req_gen.wrapping_add(1);
        self.hosting_panel = HostingPanelState {
            req_gen: next_gen,
            ..Default::default()
        };
    }

    pub fn load_hosting_snapshot(&mut self, force: bool, cx: &mut Context<Self>) {
        if !self.can_manage_hosting() {
            return;
        }
        let base = self.active_server_url.trim_end_matches('/').to_string();
        if base.is_empty() {
            return;
        }
        if !force
            && self.hosting_panel.server_base == base
            && (self.hosting_panel.loading || self.hosting_panel.snapshot.is_some())
        {
            return;
        }
        let w = Words::new(self.store.lang);
        let Some(token) = self.server_upload_token.clone().filter(|t| !t.trim().is_empty()) else {
            self.hosting_panel.server_base = base;
            self.hosting_panel.loading = false;
            self.hosting_panel.error = Some(
                w.t(
                    "Session serveur non prête : attends une seconde et réessaie.",
                    "Server session not ready yet: wait a second and try again.",
                )
                .to_string(),
            );
            cx.notify();
            return;
        };
        let req_gen = self.hosting_panel.req_gen.wrapping_add(1);
        self.hosting_panel.req_gen = req_gen;
        self.hosting_panel.server_base = base.clone();
        self.hosting_panel.loading = true;
        self.hosting_panel.error = None;
        let lang = crate::i18n::active_code(self.store.lang).to_string();
        let tx = self.account_tx();
        self.rt_handle.spawn(async move {
            let res = rooftop_net::hosting::fetch_hosting(&base, &token, &lang)
                .await
                .map_err(|e| format!("{e:#}"));
            let _ = tx.send(AsyncResult::HostingLoaded {
                server_base: base,
                req_gen,
                res,
            });
        });
        cx.notify();
    }

    pub(in crate::ui) fn on_hosting_loaded(
        &mut self,
        server_base: String,
        req_gen: u64,
        res: Result<HostingSnapshot, String>,
        cx: &mut Context<Self>,
    ) {
        if req_gen != self.hosting_panel.req_gen
            || !crate::store::same_server_url(&self.active_server_url, &server_base)
        {
            return;
        }
        self.hosting_panel.loading = false;
        match res {
            Ok(snap) => {
                self.hosting_panel.error = None;
                self.hosting_smtp_host_input.update(cx, |s, cx| s.emplace(&snap.smtp.host, cx));
                let port_str = if snap.smtp.port > 0 {
                    snap.smtp.port.to_string()
                } else {
                    "587".to_string()
                };
                self.hosting_smtp_port_input.update(cx, |s, cx| s.emplace(&port_str, cx));
                self.hosting_smtp_from_input.update(cx, |s, cx| s.emplace(&snap.smtp.from, cx));
                self.hosting_smtp_user_input.update(cx, |s, cx| s.emplace(&snap.smtp.user, cx));
                self.hosting_smtp_pass_input.update(cx, |s, cx| s.emplace("", cx));
                let limit_mb = snap
                    .upload_limit
                    .as_ref()
                    .map(|l| l.max_mb)
                    .unwrap_or(500);
                self.hosting_upload_limit_input.update(cx, |s, cx| s.emplace(&limit_mb.to_string(), cx));
                self.hosting_panel.smtp_security = if snap.smtp.secure {
                    "tls".to_string()
                } else if snap.smtp.require_tls == Some(true) {
                    "starttls".to_string()
                } else if snap.smtp.require_tls == Some(false) || snap.smtp.port == 25 {
                    "plain".to_string()
                } else {
                    "starttls".to_string()
                };
                self.hosting_panel.smtp_show_pass = false;
                self.hosting_panel.snapshot = Some(snap);
            }
            Err(err) => {
                self.hosting_panel.error = Some(self.friendly_hosting_error(&err));
            }
        }
        cx.notify();
    }

    pub(in crate::ui) fn on_hosting_action_done(
        &mut self,
        server_base: String,
        req_gen: u64,
        notice_ok: String,
        reload: bool,
        res: Result<(), String>,
        cx: &mut Context<Self>,
    ) {
        if req_gen != self.hosting_panel.req_gen
            || !crate::store::same_server_url(&self.active_server_url, &server_base)
        {
            return;
        }
        self.hosting_panel.busy = false;
        self.hosting_panel.delete_armed_id = None;
        match res {
            Ok(()) => {
                self.hosting_panel.notice = Some((false, notice_ok));
                if reload {
                    self.load_hosting_snapshot(true, cx);
                }
            }
            Err(err) => {
                self.hosting_panel.notice = Some((true, self.friendly_hosting_error(&err)));
            }
        }
        cx.notify();
    }

    fn friendly_hosting_error(&self, raw: &str) -> String {
        let w = Words::new(self.store.lang);
        match raw.trim() {
            "no_account_method" => w
                .t(
                    "Garde au moins une méthode de connexion active.",
                    "Keep at least one sign-in method enabled.",
                )
                .to_string(),
            "not_configured" => w
                .t(
                    "Configure et enregistre le SMTP avant d'envoyer un e-mail de test.",
                    "Save an SMTP server before sending a test email.",
                )
                .to_string(),
            "smtp_test_failed" => w
                .t(
                    "L’envoi de l’e-mail test a échoué. Vérifie tes identifiants SMTP.",
                    "Test email delivery failed. Check your SMTP credentials.",
                )
                .to_string(),
            "invalid_host" => w
                .t("Indique un serveur SMTP valide.", "Enter a valid SMTP host.")
                .to_string(),
            "invalid_port" => w
                .t("Port SMTP invalide (1 à 65535).", "Invalid SMTP port (1 to 65535).")
                .to_string(),
            "invalid_from" => w
                .t(
                    "Indique une adresse expéditrice valide.",
                    "Enter a valid sender email address.",
                )
                .to_string(),
            "invalid_to" => w
                .t(
                    "Indique une adresse destinataire valide pour le test.",
                    "Enter a valid recipient email for the test.",
                )
                .to_string(),
            "self_action" => w
                .t(
                    "Impossible sur ton propre compte.",
                    "Cannot perform this action on your own account.",
                )
                .to_string(),
            "protected_owner" => w
                .t(
                    "Le compte propriétaire est protégé.",
                    "The owner account is protected.",
                )
                .to_string(),
            "invalid_upload_limit" => w
                .t(
                    "Limite invalide (1 à 10 240 Mo).",
                    "Invalid limit (1 to 10,240 MB).",
                )
                .to_string(),
            "owner_required" | "forbidden" => w
                .t("Réservé au propriétaire de ce VPS.", "Owner access required on this VPS.")
                .to_string(),
            "unauthorized" => w
                .t("Session expirée : reconnecte-toi au serveur.", "Session expired: reconnect to this server.")
                .to_string(),
            other => other.to_string(),
        }
    }

    pub fn hosting_toggle_auth(&mut self, next: HostingAuthMethods, cx: &mut Context<Self>) {
        if !self.can_manage_hosting() || self.hosting_panel.busy {
            return;
        }
        let w = Words::new(self.store.lang);
        if !next.email_password && !next.email_code {
            self.hosting_panel.notice = Some((
                true,
                w.t(
                    "Garde au moins une méthode de connexion active.",
                    "Keep at least one sign-in method enabled.",
                )
                .to_string(),
            ));
            cx.notify();
            return;
        }
        let Some(token) = self.server_upload_token.clone().filter(|t| !t.trim().is_empty()) else {
            return;
        };
        let base = self.active_server_url.trim_end_matches('/').to_string();
        let req_gen = self.hosting_panel.req_gen.wrapping_add(1);
        self.hosting_panel.req_gen = req_gen;
        self.hosting_panel.busy = true;
        self.hosting_panel.notice = None;
        let lang = crate::i18n::active_code(self.store.lang).to_string();
        let ok_msg = w
            .t("Méthodes de connexion enregistrées.", "Sign-in methods saved.")
            .to_string();
        let tx = self.account_tx();
        self.rt_handle.spawn(async move {
            let res = rooftop_net::hosting::save_hosting_auth(&base, &token, &lang, &next)
                .await
                .map(|_| ())
                .map_err(|e| format!("{e:#}"));
            let _ = tx.send(AsyncResult::HostingActionDone {
                server_base: base,
                req_gen,
                notice_ok: ok_msg,
                reload: true,
                res,
            });
        });
        cx.notify();
    }

    pub fn hosting_save_upload_limit(&mut self, cx: &mut Context<Self>) {
        if !self.can_manage_hosting() || self.hosting_panel.busy {
            return;
        }
        let w = Words::new(self.store.lang);
        let raw = self.hosting_upload_limit_input.read(cx).as_str().trim().to_string();
        let Ok(max_mb) = raw.parse::<u32>() else {
            self.hosting_panel.notice = Some((
                true,
                w.t("Limite invalide (1 à 10 240 Mo).", "Invalid limit (1 to 10,240 MB).").to_string(),
            ));
            cx.notify();
            return;
        };
        if !(1..=10_240).contains(&max_mb) {
            self.hosting_panel.notice = Some((
                true,
                w.t("Limite invalide (1 à 10 240 Mo).", "Invalid limit (1 to 10,240 MB).").to_string(),
            ));
            cx.notify();
            return;
        }
        let Some(token) = self.server_upload_token.clone().filter(|t| !t.trim().is_empty()) else {
            return;
        };
        let base = self.active_server_url.trim_end_matches('/').to_string();
        let req_gen = self.hosting_panel.req_gen.wrapping_add(1);
        self.hosting_panel.req_gen = req_gen;
        self.hosting_panel.busy = true;
        self.hosting_panel.notice = None;
        if let Some(ref mut info) = self.server_info {
            info.upload_max_bytes = Some(u64::from(max_mb) * 1024 * 1024);
        }
        let lang = crate::i18n::active_code(self.store.lang).to_string();
        let ok_msg = w
            .t("Limite de fichier mise à jour.", "Upload limit updated.")
            .to_string();
        let tx = self.account_tx();
        self.rt_handle.spawn(async move {
            let res = rooftop_net::hosting::save_hosting_upload_limit(&base, &token, &lang, max_mb)
                .await
                .map(|_| ())
                .map_err(|e| format!("{e:#}"));
            let _ = tx.send(AsyncResult::HostingActionDone {
                server_base: base,
                req_gen,
                notice_ok: ok_msg,
                reload: true,
                res,
            });
        });
        cx.notify();
    }

    pub fn hosting_save_smtp(&mut self, cx: &mut Context<Self>) {
        if !self.can_manage_hosting() || self.hosting_panel.busy {
            return;
        }
        let w = Words::new(self.store.lang);
        let host = self.hosting_smtp_host_input.read(cx).as_str().trim().to_string();
        let port = self
            .hosting_smtp_port_input
            .read(cx)
            .as_str()
            .trim()
            .parse::<u16>()
            .unwrap_or(587);
        let from = self.hosting_smtp_from_input.read(cx).as_str().trim().to_string();
        let user = self.hosting_smtp_user_input.read(cx).as_str().trim().to_string();
        let raw_pass = self.hosting_smtp_pass_input.read(cx).as_str().to_string();
        if host.is_empty() {
            self.hosting_panel.notice = Some((
                true,
                w.t("Indique un serveur SMTP valide.", "Enter a valid SMTP host.")
                    .to_string(),
            ));
            cx.notify();
            return;
        }
        let Some(token) = self.server_upload_token.clone().filter(|t| !t.trim().is_empty()) else {
            return;
        };
        let req = HostingSmtpSaveRequest {
            host,
            port,
            secure: self.hosting_panel.smtp_security == "tls",
            require_tls: self.hosting_panel.smtp_security == "starttls",
            from,
            user,
            pass: raw_pass,
            clear_pass: false,
        };
        let base = self.active_server_url.trim_end_matches('/').to_string();
        let req_gen = self.hosting_panel.req_gen.wrapping_add(1);
        self.hosting_panel.req_gen = req_gen;
        self.hosting_panel.busy = true;
        self.hosting_panel.notice = None;
        let lang = crate::i18n::active_code(self.store.lang).to_string();
        let ok_msg = w
            .t("Configuration SMTP enregistrée.", "SMTP settings saved.")
            .to_string();
        let tx = self.account_tx();
        self.rt_handle.spawn(async move {
            let res = rooftop_net::hosting::save_hosting_smtp(&base, &token, &lang, &req)
                .await
                .map(|_| ())
                .map_err(|e| format!("{e:#}"));
            let _ = tx.send(AsyncResult::HostingActionDone {
                server_base: base,
                req_gen,
                notice_ok: ok_msg,
                reload: true,
                res,
            });
        });
        cx.notify();
    }

    pub fn hosting_clear_smtp(&mut self, cx: &mut Context<Self>) {
        if !self.can_manage_hosting() || self.hosting_panel.busy {
            return;
        }
        let Some(token) = self.server_upload_token.clone().filter(|t| !t.trim().is_empty()) else {
            return;
        };
        let w = Words::new(self.store.lang);
        let base = self.active_server_url.trim_end_matches('/').to_string();
        let req_gen = self.hosting_panel.req_gen.wrapping_add(1);
        self.hosting_panel.req_gen = req_gen;
        self.hosting_panel.busy = true;
        self.hosting_panel.smtp_expanded = false;
        self.hosting_panel.notice = None;
        let lang = crate::i18n::active_code(self.store.lang).to_string();
        let ok_msg = w.t("Configuration SMTP effacée.", "SMTP settings cleared.").to_string();
        let tx = self.account_tx();
        self.rt_handle.spawn(async move {
            let res = rooftop_net::hosting::clear_hosting_smtp(&base, &token, &lang)
                .await
                .map(|_| ())
                .map_err(|e| format!("{e:#}"));
            let _ = tx.send(AsyncResult::HostingActionDone {
                server_base: base,
                req_gen,
                notice_ok: ok_msg,
                reload: true,
                res,
            });
        });
        cx.notify();
    }

    pub fn hosting_test_smtp(&mut self, cx: &mut Context<Self>) {
        if !self.can_manage_hosting() || self.hosting_panel.busy {
            return;
        }
        let w = Words::new(self.store.lang);
        let to = self.hosting_smtp_test_to_input.read(cx).as_str().trim().to_string();
        if !to.contains('@') {
            self.hosting_panel.notice = Some((
                true,
                w.t(
                    "Indique une adresse destinataire valide pour le test.",
                    "Enter a valid recipient email for the test.",
                )
                .to_string(),
            ));
            cx.notify();
            return;
        }
        let Some(token) = self.server_upload_token.clone().filter(|t| !t.trim().is_empty()) else {
            return;
        };
        let base = self.active_server_url.trim_end_matches('/').to_string();
        let req_gen = self.hosting_panel.req_gen.wrapping_add(1);
        self.hosting_panel.req_gen = req_gen;
        self.hosting_panel.busy = true;
        self.hosting_panel.notice = None;
        let lang = crate::i18n::active_code(self.store.lang).to_string();
        let ok_msg = format!(
            "{} {to}",
            w.t("E-mail de test envoyé à", "Test email sent to")
        );
        let tx = self.account_tx();
        self.rt_handle.spawn(async move {
            let res = rooftop_net::hosting::test_hosting_smtp(&base, &token, &lang, &to)
                .await
                .map_err(|e| format!("{e:#}"));
            let _ = tx.send(AsyncResult::HostingActionDone {
                server_base: base,
                req_gen,
                notice_ok: ok_msg,
                reload: false,
                res,
            });
        });
        cx.notify();
    }

    pub fn hosting_toggle_ban(&mut self, account_id: String, banned: bool, cx: &mut Context<Self>) {
        if !self.can_manage_hosting() || self.hosting_panel.busy {
            return;
        }
        let Some(token) = self.server_upload_token.clone().filter(|t| !t.trim().is_empty()) else {
            return;
        };
        let w = Words::new(self.store.lang);
        let base = self.active_server_url.trim_end_matches('/').to_string();
        let req_gen = self.hosting_panel.req_gen.wrapping_add(1);
        self.hosting_panel.req_gen = req_gen;
        self.hosting_panel.busy = true;
        self.hosting_panel.notice = None;
        let lang = crate::i18n::active_code(self.store.lang).to_string();
        let ok_msg = if banned {
            w.t("Compte banni de ce serveur.", "Account banned from this server.")
        } else {
            w.t("Bannissement levé.", "Ban lifted.")
        }
        .to_string();
        let tx = self.account_tx();
        self.rt_handle.spawn(async move {
            let res = rooftop_net::hosting::set_hosting_account_ban(
                &base,
                &token,
                &lang,
                &account_id,
                banned,
            )
            .await
            .map_err(|e| format!("{e:#}"));
            let _ = tx.send(AsyncResult::HostingActionDone {
                server_base: base,
                req_gen,
                notice_ok: ok_msg,
                reload: true,
                res,
            });
        });
        cx.notify();
    }

    pub fn hosting_delete_account(&mut self, account_id: String, cx: &mut Context<Self>) {
        if !self.can_manage_hosting() || self.hosting_panel.busy {
            return;
        }
        if self.hosting_panel.delete_armed_id.as_deref() != Some(account_id.as_str()) {
            self.hosting_panel.delete_armed_id = Some(account_id);
            cx.notify();
            return;
        }
        let Some(token) = self.server_upload_token.clone().filter(|t| !t.trim().is_empty()) else {
            return;
        };
        let w = Words::new(self.store.lang);
        let base = self.active_server_url.trim_end_matches('/').to_string();
        let req_gen = self.hosting_panel.req_gen.wrapping_add(1);
        self.hosting_panel.req_gen = req_gen;
        self.hosting_panel.busy = true;
        self.hosting_panel.notice = None;
        self.hosting_panel.delete_armed_id = None;
        let lang = crate::i18n::active_code(self.store.lang).to_string();
        let ok_msg = w
            .t("Compte supprimé de ce VPS.", "Account deleted from this VPS.")
            .to_string();
        let tx = self.account_tx();
        self.rt_handle.spawn(async move {
            let res =
                rooftop_net::hosting::delete_hosting_account(&base, &token, &lang, &account_id)
                    .await
                    .map_err(|e| format!("{e:#}"));
            let _ = tx.send(AsyncResult::HostingActionDone {
                server_base: base,
                req_gen,
                notice_ok: ok_msg,
                reload: true,
                res,
            });
        });
        cx.notify();
    }
}
