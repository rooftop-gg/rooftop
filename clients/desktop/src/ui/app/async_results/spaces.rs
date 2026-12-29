//! What comes back about a server created or left.
use super::*;

impl RooftopApp {
    /// Opens a newly created space, or says why it was not created.
    pub(super) fn on_space_created(&mut self, signout_epoch: u64, req_gen: u64, from_onboarding: bool, quick_voice: bool, name: String, res: Result<String, String>, cx: &mut Context<Self>) {
        if self.http.current_signout_epoch() != signout_epoch {
            return;
        }
        self.space_creating = false;
        let w = Words::new(self.store.lang);
        let modal_open = self.adding_server() && self.first_launch_req_gen == req_gen;
        match res {
            Ok(address) => self.on_place_made(address, modal_open, from_onboarding, quick_voice, cx),
            Err(e) => {
                let is_timeout = e.to_ascii_lowercase().contains("timed out");
                // The answer was lost, or the first launch was asked twice: the server may be there already.
                if (is_timeout || (from_onboarding && e == "name"))
                    && let Some(address) = self
                        .spaces
                        .iter()
                        .find(|s| s.owner == Some(true) && s.name.trim().eq_ignore_ascii_case(name.trim()))
                        .and_then(|s| crate::store::space_base(&self.http.front_url, &s.slug))
                {
                    self.on_place_made(address, modal_open, from_onboarding, quick_voice, cx);
                    return;
                }
                let limit_max: Option<u64> = if let Some(rest) = e.strip_prefix("limit:") {
                    rest.parse::<u64>().ok().filter(|&n| n > 0)
                } else if e == "limit" {
                    Some(5)
                } else {
                    None
                };
                let limit_msg = limit_max.map(|max| {
                    if self.store.lang == Lang::En {
                        format!("You reached the limit of {max} servers. Delete one of your servers to create a new one.")
                    } else {
                        format!("Limite de {max} serveurs atteinte. Supprime un de tes serveurs pour en créer un nouveau.")
                    }
                });
                self.send_telemetry("ux_onboarding_choice", "error".to_string());
                if !is_timeout && limit_max.is_none() && !matches!(e.as_str(), "name" | "full" | "slow" | "account") {
                    self.http.report_error_async(
                        if from_onboarding { "onboarding_create" } else { "add_space_create" },
                        if e == "place" { "place" } else { "request_failed" },
                    );
                }
                let msg: String = if is_timeout {
                    w.t(
                        "Délai dépassé : vérifie si ton serveur apparaît dans la barre à gauche.",
                        "Request timed out: check if your server appears in the left sidebar.",
                    )
                    .to_string()
                } else if let Some(m) = limit_msg {
                    m
                } else {
                    match e.as_str() {
                        "name" => w.t("Ce nom est pris ou ne va pas : essaie un autre.", "That name is taken or not valid: try another."),
                        "full" => w.t("Plus de place pour un nouveau serveur pour l'instant.", "No room for a new server right now."),
                        "slow" => w.t("Doucement : réessaie dans un moment.", "Slow down: try again in a moment."),
                        "account" => w.t("Connecte-toi pour créer un serveur.", "Sign in to create a server."),
                        _ => w.t("Le serveur n'a pas pu être créé.", "The server could not be created."),
                    }
                    .to_string()
                };
                if modal_open {
                    self.add_server_error = Some((if quick_voice { AddServerPart::Quick } else { AddServerPart::Create }, msg));
                } else {
                    self.push_toast(msg);
                }
            }
        }
    }

    /// A server of one's own is there: its window closes on it. Closed meanwhile, one is only told, unless it is the voice
    /// room asked for in one click.
    fn on_place_made(&mut self, address: String, modal_open: bool, from_onboarding: bool, quick_voice: bool, cx: &mut Context<Self>) {
        self.space_name_input.update(cx, |s, cx| s.emplace("", cx));
        self.add_server_error = None;
        if from_onboarding {
            self.mark_first_launch_done("created");
        }
        if modal_open {
            self.leave_add_server("created", cx);
        }
        self.play_ui_cue("tick");
        if modal_open || quick_voice {
            self.pending_first_voice_copy = quick_voice.then(|| address.clone());
            self.open_space(address);
        } else {
            let w = Words::new(self.store.lang);
            self.push_toast(w.t("Serveur créé.", "Server created."));
        }
    }

    /// Drops a space we left, or says why it cannot be left.
    pub(in crate::ui) fn on_space_left(&mut self, slug: String, auth_epoch: u64, res: Result<(), String>) {
        // Drop stale leave completions from a prior signed-in account after sign-out / account switch.
        if auth_epoch != self.http.current_auth_epoch() {
            return;
        }
        if self.leaving_space_slug.as_deref() == Some(slug.as_str()) {
            self.leaving_space_slug = None;
        }
        let w = Words::new(self.store.lang);
        match res {
            Ok(()) => {
                let is_hub = slug == "hub";
                self.spaces.retain(|e| e.slug != slug);
                if let Some(url) = self.space_url(&slug) {
                    self.evict_warm_space_by_url(&url);
                    self.space_cache.remove(&url);
                    self.remove_space_disk_cache(&url);
                }
                if is_hub {
                    self.store.hub_left = true;
                    self.store.save();
                } else {
                    let _ = self.home_cmd_tx.send(HomeCommand::SpaceDrop(slug.clone()));
                }
                if self.current_space_slug().as_deref() == Some(slug.as_str()) {
                    self.disconnect_viewed_space();
                    if is_hub {
                        self.go_home();
                    } else if !self.store.hub_left {
                        let hub = self.place_url.lock().clone();
                        if !hub.trim().is_empty() {
                            self.open_space(hub);
                        } else {
                            self.go_home();
                        }
                    } else if let Some(next_url) = self
                        .spaces
                        .iter()
                        .find(|s| s.slug != "hub")
                        .and_then(|s| self.space_url(&s.slug))
                    {
                        self.open_space(next_url);
                    } else {
                        self.go_home();
                    }
                }
                self.refresh_home_feed();
                self.push_toast(w.t("Tu as quitté le serveur.", "You left the server."));
            }
            Err(e) if e == "owner" => self.push_toast(w.t(
                "Tu diriges ce serveur : il ne se quitte pas.",
                "You lead this server: it can't be left.",
            )),
            Err(_) => self.push_toast(w.t("Impossible de quitter le serveur.", "Could not leave the server.")),
        }
    }
}
