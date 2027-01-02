//! My photo on a server somebody runs themselves: Rooftop's own servers read it from the account, that one has to be given it.
use crate::ui::*;

impl RooftopApp {
    /// Gives the open server my account's photo when it lacks it, or takes off the one given before.
    /// Called whenever either side may have changed; does nothing when they already agree.
    pub(in crate::ui) fn carry_photo(&mut self) {
        if !self.home_live || self.in_parked_voice_event || self.conn_status != ConnStatus::Online || self.is_trusted_rooftop_server() {
            return;
        }
        let Some(me) = self.me.as_ref().and_then(|id| self.members.get(id)) else { return };
        let shown = me.avatar.as_deref().is_some_and(|a| !a.is_empty());
        let Some(saved) = self.store.custom_server_by_url(&self.active_server_url) else { return };
        let (base, carried) = (saved.url.clone(), saved.carried_photo.clone());
        let Some(photo) = self.active_profile_for_server().avatar.filter(|a| !a.is_empty() && a != "none") else {
            self.photos_going.remove(&base);
            // Only what came from here is taken off: a photo put on by other means is not ours to remove.
            if carried.is_some() {
                self.send_server_raw(ClientMessage::Avatar { file: None });
                self.keep_carried_photo(&base, None);
            }
            return;
        };
        if (shown && carried.as_deref() == Some(&photo)) || self.photos_going.get(&base) == Some(&photo) {
            return;
        }
        let Some(token) = self.server_upload_token.clone() else { return };
        self.photos_going.insert(base.clone(), photo.clone());
        let ready = crate::profiles::preset_avatar_index(Some(&photo)).map(|idx| self.images.preset_bytes(idx).to_vec());
        let from = self.home_file_url(&photo);
        let http = self.http.clone();
        let tx = self.account_tx();
        self.rt_handle.spawn(async move {
            let bytes = match ready {
                Some(bytes) => Some(bytes),
                None => crate::assets::fetch_remote_image_bytes(&from).await,
            };
            let kind = bytes.as_deref().and_then(crate::os_shell::detect_image_extension);
            let file = match (bytes, kind) {
                (Some(bytes), Some(ext)) => {
                    let mime = if ext == "jpg" { "image/jpeg".to_string() } else { format!("image/{ext}") };
                    http.upload_file(&base, false, &token, bytes, &format!("avatar.{ext}"), &mime, 512, 512)
                        .await
                        .map(|sent| sent.id)
                        .map_err(|e| e.to_string())
                }
                _ => Err("not read from the account".into()),
            };
            if let Err(why) = &file {
                rooftop_core::diag::log(format!("photo not carried to a self-hosted server: {why}"));
            }
            let _ = tx.send(AsyncResult::PhotoCarried { base, photo, file: file.ok() });
        });
    }

    /// The photo is on that server: put on, unless another was chosen or another server opened meanwhile.
    pub(in crate::ui) fn on_photo_carried(&mut self, base: String, photo: String, file: Option<String>) {
        if self.photos_going.get(&base) != Some(&photo) {
            return;
        }
        let here = !self.in_parked_voice_event
            && self.conn_status == ConnStatus::Online
            && crate::store::same_server_url(&self.active_server_url, &base);
        match file {
            Some(file) if here => {
                self.send_server_raw(ClientMessage::Avatar { file: Some(file) });
                self.keep_carried_photo(&base, Some(photo));
            }
            // Tried again the next time that server is open.
            _ => {
                self.photos_going.remove(&base);
            }
        }
    }

    fn keep_carried_photo(&mut self, base: &str, photo: Option<String>) {
        if let Some(saved) = self.store.custom_servers.iter_mut().find(|s| crate::store::same_server_url(&s.url, base)) {
            saved.carried_photo = photo;
            self.store.save();
        }
    }
}
