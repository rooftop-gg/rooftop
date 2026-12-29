//! Friends: adding, accepting, removing, my friend link.
use crate::ui::*;

/// Percent-encode a handle for use inside `/i/@<handle>` URLs without adding a crate dependency.
fn encode_handle_path_segment(handle: &str) -> String {
    let mut out = String::with_capacity(handle.len());
    for &b in handle.as_bytes() {
        if b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_' | b'.' | b'~') {
            out.push(b as char);
        } else {
            out.push_str(&format!("%{b:02X}"));
        }
    }
    out
}

impl RooftopApp {
    pub fn copy_my_friend_link(&mut self, cx: &mut Context<Self>) {
        let handle = encode_handle_path_segment(&self.account_handle());
        let link = format!("{}/i/@{handle}", self.http.site_url.trim_end_matches('/'));
        cx.write_to_clipboard(ClipboardItem::new_string(link));
        self.send_telemetry("ux_invite_funnel", "copied_friend".to_string());
        let w = Words::new(self.store.lang);
        self.push_toast(w.t(
            "Lien d'ami copié · Partage-le pour qu'on t'ajoute",
            "Friend link copied · Share it so others can add you",
        ));
    }

    pub fn submit_add_friend(&mut self, cx: &mut Context<Self>) {
        let raw = self.friend_add_input.read(cx).as_str().trim().trim_start_matches('@').to_string();
        if raw.is_empty() {
            return;
        }
        self.add_friend_by_name(&raw);
        self.friend_add_input.update(cx, |s, cx| s.emplace("", cx));
        self.add_friend_open = false;
    }

    pub fn add_friend_by_name(&mut self, name: &str) {
        let w = Words::new(self.store.lang);
        if !self.home_live {
            self.push_toast(w.t(
                "Connexion en cours… Réessaie dans un instant.",
                "Connecting… Please try again in a moment.",
            ));
            return;
        }
        let _ = self.home_cmd_tx.send(HomeCommand::AddFriend(name.to_string()));
        self.push_toast(format!("{} @{name}", w.t("Demande envoyée à", "Request sent to")));
    }

    pub fn accept_friend(&mut self, id: &str) {
        self.friend_asks.retain(|p| p.id != id);
        let _ = self.home_cmd_tx.send(HomeCommand::AcceptFriend(id.to_string()));
    }

    pub fn remove_friend(&mut self, id: &str) {
        let _ = self.home_cmd_tx.send(HomeCommand::RemoveFriend(id.to_string()));
    }
}
