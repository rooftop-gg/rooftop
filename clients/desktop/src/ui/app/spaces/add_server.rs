//! Adding a server: the public ones, an address typed, and what the window says when something fails.
use crate::ui::*;
use rooftop_net::account::PublicPlace;

/// The part of the window an error is said under.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum AddServerPart {
    Quick,
    Create,
    Join,
}

/// Local `/account` authentication mode for a standalone self-hosted Rooftop server.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum SelfHostAuthMode {
    PasswordSignIn,
    PasswordSignUp,
    EmailCode,
}

/// A verified standalone self-hosted Rooftop server awaiting local account sign-in and/or server password inside Add Server.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct PendingSelfHost {
    pub base: String,
    pub name: String,
    pub icon: Option<String>,
    pub invite: Option<String>,
    pub admin: Option<String>,
    pub auth: rooftop_net::account::SelfHostAuthMethods,
    pub require_server_password: bool,
    pub require_account: bool,
    pub mode: SelfHostAuthMode,
    pub otp_sent: bool,
    pub busy: bool,
    /// Isolated session cookie already issued by this server while awaiting a valid 3-16 char handle.
    pub pending_cookie: Option<String>,
}

impl PendingSelfHost {
    pub fn default_mode(auth: &rooftop_net::account::SelfHostAuthMethods, is_owner_claim: bool) -> SelfHostAuthMode {
        if auth.email_code && auth.email_code_ready && !auth.email_password {
            SelfHostAuthMode::EmailCode
        } else if auth.email_password {
            if is_owner_claim {
                SelfHostAuthMode::PasswordSignUp
            } else {
                SelfHostAuthMode::PasswordSignIn
            }
        } else {
            SelfHostAuthMode::EmailCode
        }
    }
}

/// How many public servers are shown before « Tout voir » (`DIRECTORY_FEW` in `shared/spaces.ts`).
#[cfg(test)]
const DIRECTORY_FEW: usize = 3;

/// What « Découvrir » shows (`directoryShown` in `shared/spaces.ts`): without a search, those one is not in yet, a few
/// of them; with one, every match. And whether some are left out.
#[cfg(test)]
pub(in crate::ui) fn directory_shown(
    places: &[PublicPlace],
    is_mine: impl Fn(&str) -> bool,
    searching: bool,
    all: bool,
) -> (Vec<PublicPlace>, bool) {
    let left: Vec<PublicPlace> = places.iter().filter(|p| searching || !is_mine(&p.slug)).cloned().collect();
    let shown = if searching || all { left.len() } else { left.len().min(DIRECTORY_FEW) };
    let more = shown < left.len();
    (left.into_iter().take(shown).collect(), more)
}

/// Sort & filter modes for the full-pane Discover (`/list`) view (`DiscoverSort` in `shared/spaces.ts`).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub enum DiscoverSort {
    #[default]
    Active,
    Voice,
    Popular,
}

/// Filtered & sorted directory result for the full Discover (`/list`) view.
pub struct DiscoverViewData {
    pub rows: Vec<PublicPlace>,
    pub tags: Vec<String>,
    pub total_servers: usize,
    pub total_online: u32,
    pub total_voice: u32,
}

/// Pure filter, tag-extraction, summary, and sort for the full Discover (`/list`) view
/// (`discoverFilterAndSort` in `shared/spaces.ts`).
pub(in crate::ui) fn discover_filter_and_sort(
    places: &[PublicPlace],
    query: &str,
    sort: DiscoverSort,
    active_tag: Option<&str>,
) -> DiscoverViewData {
    let q = query.trim().to_lowercase();
    let tag_filter = active_tag.map(|t| t.trim().to_lowercase()).filter(|t| !t.is_empty());

    let mut tag_counts: std::collections::HashMap<String, (String, usize)> = std::collections::HashMap::new();
    let mut total_online = 0u32;
    let mut total_voice = 0u32;
    for p in places {
        total_online = total_online.saturating_add(p.online);
        total_voice = total_voice.saturating_add(p.voice);
        for raw in &p.tags {
            let clean = raw.trim();
            if clean.is_empty() {
                continue;
            }
            let key = clean.to_lowercase();
            tag_counts
                .entry(key)
                .and_modify(|(_, c)| *c += 1)
                .or_insert_with(|| (clean.to_string(), 1));
        }
    }
    let mut tag_vec: Vec<(String, usize)> = tag_counts.into_values().collect();
    tag_vec.sort_by(|a, b| b.1.cmp(&a.1).then_with(|| a.0.to_lowercase().cmp(&b.0.to_lowercase())));
    let tags: Vec<String> = tag_vec.into_iter().take(12).map(|(label, _)| label).collect();

    let mut rows: Vec<PublicPlace> = places
        .iter()
        .filter(|p| {
            if sort == DiscoverSort::Voice && p.voice == 0 {
                return false;
            }
            if let Some(ref tf) = tag_filter {
                if !p.tags.iter().any(|t| t.trim().to_lowercase() == *tf) {
                    return false;
                }
            }
            if q.is_empty() {
                return true;
            }
            p.name.to_lowercase().contains(&q)
                || p.slug.to_lowercase().contains(&q)
                || p.about.as_deref().is_some_and(|a| a.to_lowercase().contains(&q))
                || p.tags.iter().any(|t| t.to_lowercase().contains(&q))
        })
        .cloned()
        .collect();

    rows.sort_by(|a, b| match sort {
        DiscoverSort::Popular => b
            .members
            .cmp(&a.members)
            .then_with(|| b.online.cmp(&a.online))
            .then_with(|| b.voice.cmp(&a.voice))
            .then_with(|| a.name.to_lowercase().cmp(&b.name.to_lowercase())),
        DiscoverSort::Active | DiscoverSort::Voice => b
            .voice
            .cmp(&a.voice)
            .then_with(|| b.online.cmp(&a.online))
            .then_with(|| b.members.cmp(&a.members))
            .then_with(|| a.name.to_lowercase().cmp(&b.name.to_lowercase())),
    });

    DiscoverViewData {
        rows,
        tags,
        total_servers: places.len(),
        total_online,
        total_voice,
    }
}

/// The public servers of the Discover directory.
#[derive(Default)]
pub struct Directory {
    /// The last answer; none before the first one.
    pub places: Option<Vec<PublicPlace>>,
    /// The last list without a search, shown at once the next time.
    pub(in crate::ui) known: Option<Vec<PublicPlace>>,
    pub failed: bool,
    pub sort: DiscoverSort,
    pub tag: Option<String>,
    asked: u64,
}

impl RooftopApp {
    /// The window, whether it was asked for or is the first one of a new account.
    pub(in crate::ui) fn adding_server(&self) -> bool {
        matches!(self.active_modal, Some(ModalKind::AddSpace | ModalKind::FirstLaunchChoice))
    }

    /// Empties the window's fields before it opens.
    pub(in crate::ui) fn reset_add_server(&mut self, cx: &mut Context<Self>) {
        if !self.space_creating {
            self.space_private = true;
            self.space_name_input.update(cx, |s, cx| s.emplace("", cx));
        }
        self.space_invite_input.update(cx, |s, cx| s.emplace("", cx));
        self.selfhost_password_input.update(cx, |s, cx| s.emplace("", cx));
        self.selfhost_email_input.update(cx, |s, cx| s.emplace("", cx));
        self.selfhost_account_pw_input.update(cx, |s, cx| s.emplace("", cx));
        self.selfhost_otp_input.update(cx, |s, cx| s.emplace("", cx));
        self.selfhost_handle_input.update(cx, |s, cx| s.emplace("", cx));
        self.selfhost_pending_password = None;
        self.selfhost_show_password = false;
        self.add_server_error = None;
        self.selfhost_checking = false;
        self.first_launch_req_gen = self.first_launch_req_gen.wrapping_add(1);
    }

    pub(in crate::ui) fn say_add_server_error(&mut self, part: AddServerPart, text: impl Into<String>, cx: &mut Context<Self>) {
        self.add_server_error = Some((part, text.into()));
        cx.notify();
    }

    /// Closes the window once something was done in it: at the first launch, that also ends the welcome.
    pub(in crate::ui) fn leave_add_server(&mut self, action: &'static str, cx: &mut Context<Self>) {
        if matches!(self.active_modal, Some(ModalKind::FirstLaunchChoice)) {
            self.complete_first_launch_choice(action, cx);
        } else {
            self.first_launch_req_gen = self.first_launch_req_gen.wrapping_add(1);
            self.selfhost_checking = false;
            self.selfhost_pending_password = None;
            self.selfhost_show_password = false;
            if matches!(self.active_modal, Some(ModalKind::AddSpace)) {
                self.active_modal = None;
            }
            self.send_telemetry("ux_onboarding_choice", action.to_string());
        }
        cx.notify();
    }

    pub(in crate::ui) fn directory_visible(&self) -> bool {
        self.active_view == ActiveView::Discover || self.adding_server()
    }

    pub fn load_directory(&mut self, cx: &mut Context<Self>) {
        self.directory.asked = self.directory.asked.wrapping_add(1);
        self.directory.failed = false;
        let asked = self.directory.asked;
        let query = self.directory_input.read(cx).as_str().trim().to_string();
        let (http, tx) = (self.http.clone(), self.async_tx.clone());
        self.rt_handle.spawn(async move {
            let places = http.public_places(&query).await.ok();
            let _ = tx.send(AsyncResult::DirectoryLoaded { asked, searched: !query.is_empty(), places });
        });
        cx.notify();
    }

    /// Asks again once the typing rests, as the web does.
    pub(in crate::ui) fn directory_typed(&mut self, cx: &mut Context<Self>) {
        self.directory.asked = self.directory.asked.wrapping_add(1);
        let asked = self.directory.asked;
        cx.spawn(async move |this, cx| {
            cx.background_executor().timer(Duration::from_millis(250)).await;
            let _ = this.update(cx, |app, cx| {
                if app.directory.asked == asked && app.directory_visible() {
                    app.load_directory(cx);
                }
            });
        })
        .detach();
        cx.notify();
    }

    pub(in crate::ui) fn on_directory_loaded(&mut self, asked: u64, searched: bool, places: Option<Vec<PublicPlace>>) {
        if asked != self.directory.asked {
            return;
        }
        self.directory.failed = places.is_none();
        if places.is_some() {
            if !searched {
                self.directory.known = places.clone();
            }
            self.directory.places = places;
        }
    }

    pub fn open_directory_place(&mut self, address: String, cx: &mut Context<Self>) {
        if self.space_creating {
            return;
        }
        if let Some(slug) = crate::store::space_slug(&self.http.front_url, &address)
            && slug != "hub"
            && !self.spaces.iter().any(|s| s.slug == slug)
        {
            let _ = self.home_cmd_tx.send(HomeCommand::SpaceJoin(slug));
        }
        self.leave_add_server("directory_join", cx);
        self.open_space(address);
    }

    /// Rooftop's own server: for who left it, and who just arrived.
    pub fn open_official_server(&mut self, cx: &mut Context<Self>) {
        let Some(url) = self.space_url("hub") else {
            return;
        };
        self.leave_add_server("explore", cx);
        if self.store.hub_left {
            self.pending_open_lobby = true;
            self.open_space_rejoin(url);
        } else {
            self.open_space(url);
        }
    }

    /// Handles a `rooftop://<custom-host>` deep link for a standalone self-hosted server:
    /// - Already bookmarked & signed in (without a pending `#admin=` owner claim): switches straight into it in the rail.
    /// - New server or `#admin=` owner setup: opens the focused Add Server sheet pre-probing `/api/info` for explicit 1-click sign-in.
    /// Never sends Rooftop cloud credentials or silently joins an unknown foreign server.
    pub(in crate::ui) fn open_selfhost_deep_link(
        &mut self,
        base: String,
        invite: Option<String>,
        admin: Option<String>,
        room: Option<String>,
        room_key: Option<String>,
        cx: &mut Context<Self>,
    ) {
        let w = Words::new(self.store.lang);
        let Some((clean_base, _, _)) = parse_self_host_target(&base)
            .filter(|(b, _, _)| !crate::store::same_server_url(b, &self.http.front_url) && !self.is_place_server(b))
        else {
            self.push_toast(foreign_server_link_toast(self.store.lang));
            cx.notify();
            return;
        };

        // Fast path: already bookmarked with a local session cookie and no owner-claim override.
        if admin.is_none() {
            if let Some(saved) = self.store.custom_server_by_url(&clean_base).cloned() {
                if saved.account_cookie.is_some() {
                    self.active_modal = None;
                    if let (Some(rid), Some(rk)) = (&room, &room_key) {
                        self.pending_room_key = Some((saved.url.clone(), rid.clone(), rk.clone()));
                    }
                    self.pending_join_room = room;
                    self.left_tab = LeftTab::Rooms;
                    self.pending_space_landing = self.pending_join_room.is_none();
                    self.active_view = ActiveView::Place;
                    let display = saved
                        .account_name
                        .clone()
                        .unwrap_or_else(|| self.display_name());
                    let label = saved.name.clone();
                    self.connect_server_with_options(
                        saved.url.clone(),
                        display,
                        invite.or(saved.invite),
                        None,
                        saved.password,
                        None,
                        false,
                    );
                    self.push_toast(format!(
                        "{} {label}…",
                        w.t("Ouverture de", "Opening"),
                    ));
                    cx.notify();
                    return;
                }
            }
        }

        // First-time server or owner claim: open the focused AddSpace sheet and probe `/api/info` immediately.
        let mut frag_parts: Vec<String> = Vec::new();
        if let Some(ref k) = invite {
            frag_parts.push(format!("i={k}"));
        }
        if let Some(ref a) = admin {
            frag_parts.push(format!("owner={a}"));
        }
        let target = if frag_parts.is_empty() {
            clean_base.clone()
        } else {
            format!("{clean_base}/#{}", frag_parts.join("&"))
        };
        if let (Some(rid), Some(rk)) = (&room, &room_key) {
            self.pending_room_key = Some((clean_base.clone(), rid.clone(), rk.clone()));
        }
        self.pending_join_room = room;
        self.add_server_error = None;
        self.selfhost_checking = false;
        self.selfhost_pending_password = None;
        self.active_modal = Some(ModalKind::AddSpace);
        // Display the clean host URL in the field without leaking raw `#admin=` tokens on screen.
        self.space_invite_input.update(cx, |s, cx| s.emplace(&clean_base, cx));
        self.find_own_server(&target, cx);
    }

    /// A standalone self-hosted server at the address typed: probed via `/api/info`, then added natively to the rail.
    pub(in crate::ui) fn find_own_server(&mut self, typed: &str, cx: &mut Context<Self>) {
        if self.selfhost_checking {
            return;
        }
        let w = Words::new(self.store.lang);
        let own = parse_self_host_target(typed)
            .filter(|(base, _, _)| !crate::store::same_server_url(base, &self.http.front_url) && !self.is_place_server(base));
        let Some((base, invite, admin)) = own else {
            self.say_add_server_error(
                AddServerPart::Join,
                w.t(
                    "Lien d'invitation invalide (ex. rooftop.gg/i/mon-serveur).",
                    "Invalid invite link (e.g. rooftop.gg/i/my-server).",
                ),
                cx,
            );
            return;
        };
        self.add_server_error = None;
        self.selfhost_pending_password = None;
        self.selfhost_password_input.update(cx, |s, cx| s.emplace("", cx));
        self.selfhost_email_input.update(cx, |s, cx| s.emplace("", cx));
        self.selfhost_account_pw_input.update(cx, |s, cx| s.emplace("", cx));
        self.selfhost_otp_input.update(cx, |s, cx| s.emplace("", cx));
        self.selfhost_handle_input.update(cx, |s, cx| s.emplace("", cx));
        self.selfhost_checking = true;
        let (req_gen, signout_epoch) = (self.first_launch_req_gen, self.http.current_signout_epoch());
        let (http, tx) = (self.http.clone(), self.async_tx.clone());
        cx.notify();
        self.rt_handle.spawn(async move {
            let probe = http.probe_self_host(&base).await.ok();
            let _ = tx.send(AsyncResult::SelfHostChecked {
                signout_epoch,
                req_gen,
                base,
                invite,
                admin,
                probe,
            });
        });
    }

    /// Switches the local authentication mode inside the self-hosted sign-in card.
    pub fn set_selfhost_auth_mode(&mut self, mode: SelfHostAuthMode, cx: &mut Context<Self>) {
        if let Some(pending) = self.selfhost_pending_password.as_mut() {
            if pending.busy {
                return;
            }
            pending.mode = mode;
            pending.otp_sent = false;
            pending.pending_cookie = None;
            self.add_server_error = None;
            cx.notify();
        }
    }

    /// Pre-fills the self-hosted sign-in inputs cleanly from the user's current local defaults.
    pub(in crate::ui) fn prime_selfhost_inputs(&mut self, require_account: bool, cx: &mut Context<Self>) {
        self.selfhost_password_input.update(cx, |s, cx| s.emplace("", cx));
        self.selfhost_account_pw_input.update(cx, |s, cx| s.emplace("", cx));
        self.selfhost_otp_input.update(cx, |s, cx| s.emplace("", cx));
        let default_email = self.store.saved_email.clone();
        self.selfhost_email_input.update(cx, |s, cx| s.emplace(&default_email, cx));
        let default_handle = if self.has_rooftop_account() {
            self.display_name()
        } else {
            self.store.saved_name.clone()
        };
        self.selfhost_handle_input.update(cx, |s, cx| s.emplace(&default_handle, cx));
        self.pending_focus = Some(if require_account {
            if default_email.trim().is_empty() {
                self.selfhost_email_input.focus_handle(cx)
            } else {
                self.selfhost_account_pw_input.focus_handle(cx)
            }
        } else {
            self.selfhost_password_input.focus_handle(cx)
        });
    }

    /// Submits local account authentication and/or server door password for a verified self-hosted server.
    pub fn submit_selfhost_password(&mut self, cx: &mut Context<Self>) {
        let Some(pending) = self.selfhost_pending_password.clone() else {
            return;
        };
        if pending.busy {
            return;
        }
        let w = Words::new(self.store.lang);
        let server_pw = if pending.require_server_password {
            let pass = self.selfhost_password_input.read(cx).as_str().to_string();
            if pass.trim().is_empty() {
                self.pending_focus = Some(self.selfhost_password_input.focus_handle(cx));
                self.say_add_server_error(
                    AddServerPart::Join,
                    w.t(
                        "Mot de passe requis pour ce serveur.",
                        "A password is required for this server.",
                    ),
                    cx,
                );
                return;
            }
            Some(pass)
        } else {
            self.store
                .custom_server_by_url(&pending.base)
                .and_then(|s| s.password.clone())
        };

        // Fast path: already has a local account cookie on this server (only server door password was needed).
        if !pending.require_account {
            self.add_server_error = None;
            let existing = self.store.custom_server_by_url(&pending.base).cloned();
            self.finish_add_custom_server(
                pending.base,
                pending.name,
                pending.icon,
                pending.invite,
                pending.admin,
                server_pw,
                existing.as_ref().and_then(|s| s.account_cookie.clone()),
                existing.as_ref().and_then(|s| s.account_name.clone()),
                None,
                cx,
            );
            return;
        }

        let req_gen = self.first_launch_req_gen;
        let signout_epoch = self.http.current_signout_epoch();
        let lang = self.store.lang.code().to_string();
        let (http, tx) = (self.http.clone(), self.async_tx.clone());
        let base = pending.base.clone();

        // Step B: already signed in on this self-hosted server, just picking a valid 3-16 char handle.
        if let Some(cookie) = pending.pending_cookie.clone() {
            let handle = self.selfhost_handle_input.read(cx).as_str().trim().to_string();
            if handle.chars().count() < 3 || handle.chars().count() > 16 {
                self.pending_focus = Some(self.selfhost_handle_input.focus_handle(cx));
                self.say_add_server_error(
                    AddServerPart::Join,
                    w.t("Le pseudo doit faire 3 à 16 caractères.", "Handle must be 3 to 16 characters."),
                    cx,
                );
                return;
            }
            self.add_server_error = None;
            if let Some(p) = self.selfhost_pending_password.as_mut() {
                p.busy = true;
            }
            cx.notify();
            self.rt_handle.spawn(async move {
                let res = http
                    .selfhost_set_handle(&base, &cookie, &handle, &lang)
                    .await
                    .map_err(|e| e.to_string());
                let _ = tx.send(AsyncResult::SelfHostAuthed { signout_epoch, req_gen, res });
            });
            return;
        }

        let email = self.selfhost_email_input.read(cx).as_str().trim().to_string();
        if email.is_empty() || !email.contains('@') {
            self.pending_focus = Some(self.selfhost_email_input.focus_handle(cx));
            self.say_add_server_error(
                AddServerPart::Join,
                w.t("Entre une adresse e-mail valide.", "Enter a valid email address."),
                cx,
            );
            return;
        }

        match pending.mode {
            SelfHostAuthMode::PasswordSignIn | SelfHostAuthMode::PasswordSignUp => {
                let sign_up = pending.mode == SelfHostAuthMode::PasswordSignUp;
                let acct_pw = self.selfhost_account_pw_input.read(cx).as_str().to_string();
                if acct_pw.trim().is_empty() || (sign_up && acct_pw.chars().count() < 8) {
                    self.pending_focus = Some(self.selfhost_account_pw_input.focus_handle(cx));
                    self.say_add_server_error(
                        AddServerPart::Join,
                        if sign_up {
                            w.t("Mot de passe : 8 caractères minimum.", "Password must be at least 8 characters.")
                        } else {
                            w.t("Entre ton mot de passe.", "Enter your password.")
                        },
                        cx,
                    );
                    return;
                }
                let handle_raw = self.selfhost_handle_input.read(cx).as_str().trim().to_string();
                let desired_handle = (!handle_raw.is_empty()).then_some(handle_raw);
                self.add_server_error = None;
                if let Some(p) = self.selfhost_pending_password.as_mut() {
                    p.busy = true;
                }
                cx.notify();
                self.rt_handle.spawn(async move {
                    let res = http
                        .selfhost_password_auth(&base, &email, &acct_pw, sign_up, desired_handle.as_deref(), &lang)
                        .await
                        .map_err(|e| e.to_string());
                    let _ = tx.send(AsyncResult::SelfHostAuthed { signout_epoch, req_gen, res });
                });
            }
            SelfHostAuthMode::EmailCode if !pending.otp_sent => {
                self.add_server_error = None;
                if let Some(p) = self.selfhost_pending_password.as_mut() {
                    p.busy = true;
                }
                cx.notify();
                self.rt_handle.spawn(async move {
                    let res = http.selfhost_send_otp(&base, &email, &lang).await.map_err(|e| e.to_string());
                    let _ = tx.send(AsyncResult::SelfHostOtpSent { signout_epoch, req_gen, res });
                });
            }
            SelfHostAuthMode::EmailCode => {
                let otp = self.selfhost_otp_input.read(cx).as_str().trim().to_string();
                let digits: String = otp.chars().filter(|c| c.is_ascii_digit()).collect();
                if digits.len() != 6 {
                    self.pending_focus = Some(self.selfhost_otp_input.focus_handle(cx));
                    self.say_add_server_error(
                        AddServerPart::Join,
                        w.t("Entre le code à 6 chiffres reçu par e-mail.", "Enter the 6-digit code sent by email."),
                        cx,
                    );
                    return;
                }
                let handle_raw = self.selfhost_handle_input.read(cx).as_str().trim().to_string();
                let desired_handle = (!handle_raw.is_empty()).then_some(handle_raw);
                self.add_server_error = None;
                if let Some(p) = self.selfhost_pending_password.as_mut() {
                    p.busy = true;
                }
                cx.notify();
                self.rt_handle.spawn(async move {
                    let res = http
                        .selfhost_verify_otp(&base, &email, &digits, desired_handle.as_deref(), &lang)
                        .await
                        .map_err(|e| e.to_string());
                    let _ = tx.send(AsyncResult::SelfHostAuthed { signout_epoch, req_gen, res });
                });
            }
        }
    }

    /// Cancels an in-progress self-hosted sign-in or password prompt inside the Add Server modal.
    pub fn cancel_selfhost_password(&mut self, cx: &mut Context<Self>) {
        self.selfhost_pending_password = None;
        self.selfhost_show_password = false;
        self.pending_selfhost_added_url = None;
        self.pending_selfhost_admin = None;
        self.selfhost_password_input.update(cx, |s, cx| s.emplace("", cx));
        self.selfhost_account_pw_input.update(cx, |s, cx| s.emplace("", cx));
        self.selfhost_otp_input.update(cx, |s, cx| s.emplace("", cx));
        self.add_server_error = None;
        self.pending_focus = Some(self.space_invite_input.focus_handle(cx));
        cx.notify();
    }

    /// Saves a verified standalone self-hosted server in the local rail and connects to it natively.
    #[allow(clippy::too_many_arguments)]
    pub(in crate::ui) fn finish_add_custom_server(
        &mut self,
        base: String,
        name: String,
        icon: Option<String>,
        invite: Option<String>,
        admin: Option<String>,
        password: Option<String>,
        account_cookie: Option<String>,
        account_name: Option<String>,
        initial_pass: Option<String>,
        cx: &mut Context<Self>,
    ) {
        let w = Words::new(self.store.lang);
        let Some(saved) = self.store.upsert_custom_server(crate::store::SavedCustomServer {
            url: base.clone(),
            name,
            icon,
            banner: None,
            invite: invite.clone(),
            password: password.clone(),
            account_cookie: account_cookie.clone(),
            account_name: account_name.clone(),
            carried_photo: None,
            added_at_ms: unix_now_ms(),
        }) else {
            self.say_add_server_error(
                AddServerPart::Join,
                w.t(
                    "Aucun serveur Rooftop détecté à cette adresse.",
                    "No Rooftop server found at that address.",
                ),
                cx,
            );
            return;
        };
        self.store.save();
        self.selfhost_pending_password = None;
        self.pending_selfhost_added_url = Some(saved.url.clone());
        if let Some(ref k) = admin {
            self.pending_selfhost_admin = Some((saved.url.clone(), k.clone()));
        } else if self
            .pending_selfhost_admin
            .as_ref()
            .is_some_and(|(u, _)| !crate::store::same_server_url(u, &saved.url))
        {
            self.pending_selfhost_admin = None;
        }
        self.space_invite_input.update(cx, |s, cx| s.emplace("", cx));
        self.selfhost_password_input.update(cx, |s, cx| s.emplace("", cx));
        self.selfhost_account_pw_input.update(cx, |s, cx| s.emplace("", cx));
        self.selfhost_otp_input.update(cx, |s, cx| s.emplace("", cx));
        self.leave_add_server("selfhost", cx);
        self.left_tab = LeftTab::Rooms;
        self.pending_space_landing = true;
        self.active_view = ActiveView::Place;
        let display = saved
            .account_name
            .clone()
            .unwrap_or_else(|| self.display_name());
        let joined_name = saved.name.clone();
        self.connect_server_with_options(
            saved.url.clone(),
            display,
            invite.or(saved.invite),
            admin,
            password.or(saved.password),
            initial_pass,
            false,
        );
        self.push_toast(format!(
            "{joined_name} {}",
            w.t("connecté dans ta barre gauche.", "connected in your sidebar."),
        ));
        cx.notify();
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn slugs(mine: &str, searching: bool, all: bool) -> (String, bool) {
        let places: Vec<PublicPlace> =
            ["a", "b", "c", "d", "e"].iter().map(|s| PublicPlace { slug: s.to_string(), ..Default::default() }).collect();
        let (rows, more) = directory_shown(&places, |s| s == mine, searching, all);
        (rows.iter().map(|p| p.slug.as_str()).collect(), more)
    }

    #[test]
    fn the_directory_shows_a_few_then_all_and_a_search_shows_every_match() {
        assert_eq!(slugs("b", false, false), ("acd".into(), true));
        assert_eq!(slugs("b", false, true), ("acde".into(), false));
        assert_eq!(slugs("b", true, false), ("abcde".into(), false));
    }

    #[test]
    fn discover_filter_and_sort_ranks_live_voice_and_filters_tags() {
        let list = vec![
            PublicPlace { slug: "hub".into(), name: "Rooftop".into(), online: 21, voice: 0, members: 982, tags: vec!["Community".into()], ..Default::default() },
            PublicPlace { slug: "t4".into(), name: "T4".into(), online: 3, voice: 3, members: 10, tags: vec!["FPS".into(), "Gaming".into()], ..Default::default() },
            PublicPlace { slug: "raid".into(), name: "Raid".into(), about: Some("WoW raids".into()), online: 6, voice: 5, members: 40, tags: vec!["gaming".into()], ..Default::default() },
        ];
        let active = discover_filter_and_sort(&list, "", DiscoverSort::Active, None);
        assert_eq!(active.rows.iter().map(|p| p.slug.as_str()).collect::<Vec<_>>(), vec!["raid", "t4", "hub"]);
        assert_eq!((active.total_servers, active.total_online, active.total_voice), (3, 30, 8));

        let voice = discover_filter_and_sort(&list, "", DiscoverSort::Voice, None);
        assert_eq!(voice.rows.iter().map(|p| p.slug.as_str()).collect::<Vec<_>>(), vec!["raid", "t4"]);

        let pop = discover_filter_and_sort(&list, "", DiscoverSort::Popular, None);
        assert_eq!(pop.rows.iter().map(|p| p.slug.as_str()).collect::<Vec<_>>(), vec!["hub", "raid", "t4"]);

        let tagged = discover_filter_and_sort(&list, "", DiscoverSort::Popular, Some("GAMING"));
        assert_eq!(tagged.rows.iter().map(|p| p.slug.as_str()).collect::<Vec<_>>(), vec!["raid", "t4"]);

        let searched = discover_filter_and_sort(&list, "wow", DiscoverSort::Active, None);
        assert_eq!(searched.rows.iter().map(|p| p.slug.as_str()).collect::<Vec<_>>(), vec!["raid"]);
    }
}
