//! Pictures: avatars and icons with their crop, remote images.
use crate::ui::*;

impl RooftopApp {
    pub(in crate::ui) fn start_image_crop_picker(&mut self, target: AvatarCropTarget) {
        let tx = self.account_tx();
        let lang = self.store.lang;
        std::thread::spawn(move || {
            let Some(path) = os_shell::pick_image_file() else {
                return;
            };
            let w = Words::new(lang);
            let Ok(bytes) = std::fs::read(&path) else {
                let _ = tx.send(AsyncResult::AvatarCropLoaded {
                    target,
                    res: Err(w
                        .t("Impossible de lire cette image.", "Could not read this image.")
                        .to_string()),
                });
                return;
            };
            let res = crate::assets::decode_avatar_crop_preview(bytes).ok_or_else(|| {
                w.t(
                    "Format d'image non supporté (PNG, JPEG ou WebP).",
                    "Unsupported image format (PNG, JPEG, or WebP).",
                )
                .to_string()
            });
            let _ = tx.send(AsyncResult::AvatarCropLoaded { target, res });
        });
    }

    pub fn upload_avatar_photo(&mut self, _cx: &mut Context<Self>) {
        if self.home_upload_token.is_none() && self.server_upload_token.is_none() {
            let w = Words::new(self.store.lang);
            self.push_toast(w.t(
                "Connecte-toi d'abord pour importer un avatar",
                "Sign in first to upload an avatar",
            ));
            return;
        }
        self.start_image_crop_picker(AvatarCropTarget::Profile);
    }

    pub fn upload_server_icon(&mut self, _cx: &mut Context<Self>) {
        let w = Words::new(self.store.lang);
        if !self.is_self_admin() {
            self.push_toast(w.t(
                "Seul l’administrateur peut changer le logo.",
                "Only the admin can change the server icon.",
            ));
            return;
        }
        if self.server_upload_token.is_none() {
            self.push_toast(w.t(
                "Upload indisponible sur ce serveur.",
                "Upload unavailable on this server.",
            ));
            return;
        }
        let origin_base = self.active_server_url.clone();
        self.start_image_crop_picker(AvatarCropTarget::ServerIcon { base: origin_base });
    }

    pub fn remove_server_icon(&mut self, cx: &mut Context<Self>) {
        if !self.is_self_admin() {
            return;
        }
        self.send_server_raw(ClientMessage::Server {
            name: None,
            icon: Some(None),
            about: None,
            new_invite: None,
            remove: None,
            access: None,
            tags: None,
            banner: None,
            site: None,
            rules: None,
        });
        let w = Words::new(self.store.lang);
        self.push_toast(w.t("Logo du serveur retiré", "Server icon removed"));
        cx.notify();
    }

    /// Whether one's own photo is being framed, in the profile card.
    pub fn profile_crop(&self) -> bool {
        self.avatar_crop.as_ref().is_some_and(|c| matches!(c.target, AvatarCropTarget::Profile | AvatarCropTarget::ProfileBanner))
    }

    /// Leaves one's own photo; one already applied still goes on.
    pub fn leave_profile_crop(&mut self) {
        if self.profile_crop() {
            self.avatar_crop = None;
        }
    }

    /// Nothing framed is kept: back to « Général » from the server's logo or banner, or to one's photo and colour.
    pub fn close_avatar_crop(&mut self, cx: &mut Context<Self>) {
        self.server_icon_upload_gen = self.server_icon_upload_gen.wrapping_add(1);
        if self.profile_crop() {
            self.avatar_pick += 1;
        }
        self.avatar_crop = None;
        cx.notify();
    }

    /// Leaves the framing step of the server's settings, when it is there; one's own photo is left alone.
    pub(in crate::ui) fn leave_server_crop(&mut self) {
        if self.avatar_crop.as_ref().is_some_and(|c| !matches!(c.target, AvatarCropTarget::Profile | AvatarCropTarget::ProfileBanner)) {
            self.server_icon_upload_gen = self.server_icon_upload_gen.wrapping_add(1);
            self.avatar_crop = None;
        }
    }

    /// Frames the banner the server has again, from the picture it keeps.
    pub fn reposition_server_banner(&mut self, cx: &mut Context<Self>) {
        let Some(id) = self.server_info.as_ref().and_then(|i| i.banner.clone()).filter(|b| !b.trim().is_empty()) else {
            return;
        };
        if !self.place_caps().manage_server {
            return;
        }
        let url = self.server_file_url(id.trim());
        let target = AvatarCropTarget::ServerBanner { base: self.active_server_url.clone() };
        let tx = self.account_tx();
        let w = Words::new(self.store.lang);
        self.rt_handle.spawn(async move {
            let res = match crate::assets::fetch_remote_image_bytes(&url).await {
                None => Err(w.t("Impossible de lire cette image.", "Could not read this image.").to_string()),
                Some(bytes) if bytes.starts_with(b"GIF8") => {
                    Err(w.t("Le recadrage des GIF animés est indisponible.", "Animated GIFs cannot be cropped.").to_string())
                }
                Some(bytes) => crate::assets::decode_avatar_crop_preview(bytes)
                    .ok_or_else(|| w.t("Impossible de lire cette image.", "Could not read this image.").to_string()),
            };
            let _ = tx.send(AsyncResult::AvatarCropLoaded { target, res });
        });
        cx.notify();
    }

    pub(in crate::ui) fn next_banner_pick(&mut self) -> u64 {
        self.profile_banner_pick = self.profile_banner_pick.wrapping_add(1);
        self.profile_banner_pick
    }

    pub fn confirm_avatar_crop(&mut self, cx: &mut Context<Self>) {
        let Some((uploading, target)) = self.avatar_crop.as_ref().map(|c| (c.uploading, c.target.clone())) else {
            return;
        };
        if uploading {
            return;
        }
        if matches!(target, AvatarCropTarget::ProfileBanner | AvatarCropTarget::ServerBanner { .. }) {
            let profile = target == AvatarCropTarget::ProfileBanner;
            let (base, token) = match target {
                AvatarCropTarget::ServerBanner { base } => (base, self.server_upload_token.clone()),
                _ => (self.http.front_url.clone(), self.home_upload_token.clone()),
            };
            let w = Words::new(self.store.lang);
            if !profile && (!crate::store::same_server_url(&base, &self.active_server_url) || !self.place_caps().manage_server) {
                self.close_avatar_crop(cx);
                self.push_toast(w.t("Recadrage annulé, serveur ou droits modifiés.", "Crop canceled, server or permissions changed."));
                return;
            }
            let Some(token) = token else {
                self.push_toast(w.t("Upload indisponible sur ce serveur.", "Upload unavailable on this server."));
                return;
            };
            let Some(crop) = self.avatar_crop.as_ref() else { return };
            let bytes = crop.source_bytes.clone();
            let frame = crop.layout(AvatarCropState::VIEW_SIZE);
            let pick = if profile { self.next_banner_pick() } else { 0 };
            let http = self.http.clone();
            let tx = self.account_tx();
            let rt = self.rt_handle.clone();
            self.close_avatar_crop(cx);
            tokio::task::spawn_blocking(move || {
                let Some(encoded) = crate::assets::encode_server_banner(&bytes, frame, AvatarCropState::VIEW_SIZE) else {
                    let _ = tx.send(AsyncResult::Toast(w.t("Échec du recadrage de l'image.", "Could not crop image.").to_string()));
                    return;
                };
                rt.spawn(async move {
                    let result = http.upload_file(&base, profile, &token, encoded, "banner.png", "image/png", 1200, 400).await;
                    let _ = tx.send(match result {
                        Ok(file) if profile => AsyncResult::ProfileBannerUploaded { pick, id: file.id },
                        Ok(file) => AsyncResult::ServerBannerUploaded { server_base: base, file_id: file.id },
                        Err(e) => AsyncResult::Toast(friendly_upload_error(&format!("{e:#}"), w).to_string()),
                    });
                });
            });
            return;
        }
        let is_server_icon = matches!(target, AvatarCropTarget::ServerIcon { .. });
        if let AvatarCropTarget::ServerIcon { ref base } = target {
            if !crate::store::same_server_url(base, &self.active_server_url) || !self.is_self_admin() {
                let w = Words::new(self.store.lang);
                self.avatar_crop = None;
                self.push_toast(w.t(
                    "Le logo n'a pas été appliqué (serveur changé ou droits modifiés).",
                    "Server icon was not applied (server changed or permissions updated).",
                ));
                cx.notify();
                return;
            }
        }
        let token = if is_server_icon {
            self.server_upload_token.clone()
        } else {
            self.home_upload_token
                .clone()
                .or_else(|| self.server_upload_token.clone())
        };
        let Some(token) = token else {
            let w = Words::new(self.store.lang);
            self.push_toast(w.t(
                "Connecte-toi d'abord pour importer une image",
                "Sign in first to upload an image",
            ));
            return;
        };
        let upload_gen = if is_server_icon {
            self.server_icon_upload_gen = self.server_icon_upload_gen.wrapping_add(1);
            self.server_icon_upload_gen
        } else {
            0
        };
        if !is_server_icon {
            self.avatar_pick += 1;
        }
        let pick = self.avatar_pick;
        let Some(crop) = self.avatar_crop.as_mut() else {
            return;
        };
        crop.uploading = true;
        let bytes = crop.source_bytes.clone();
        let zoom = crop.zoom;
        let pan_x = crop.pan_x;
        let pan_y = crop.pan_y;
        let is_home = !is_server_icon && self.home_upload_token.is_some();
        let target_profile_id = crate::profiles::DEFAULT_PROFILE_ID.to_string();
        let base = if is_home {
            self.http.front_url.clone()
        } else {
            self.active_server_url.clone()
        };
        let http = self.http.clone();
        let tx = self.account_tx();
        let lang = self.store.lang;
        let rt_handle = self.rt_handle.clone();
        tokio::task::spawn_blocking(move || {
            let w = Words::new(lang);
            let Some((encoded, fname, mime)) = crate::assets::crop_and_encode_avatar(
                &bytes,
                AvatarCropState::VIEW_SIZE,
                zoom,
                pan_x,
                pan_y,
            ) else {
                let msg = w
                    .t("Échec du recadrage de l'image.", "Could not crop image.")
                    .to_string();
                let ev = if is_server_icon {
                    AsyncResult::ServerIconUploadFailed { upload_gen, msg }
                } else {
                    AsyncResult::AvatarCropFailed(msg)
                };
                let _ = tx.send(ev);
                return;
            };
            rt_handle.spawn(async move {
                match http
                    .upload_file(&base, is_home, &token, encoded, fname, mime, 512, 512)
                    .await
                {
                    Ok(fref) => {
                        let fid = fref.id.clone();
                        if is_server_icon {
                            let _ = tx.send(AsyncResult::ServerIconUploaded {
                                upload_gen,
                                base: base.clone(),
                                fid,
                            });
                        } else {
                            let _ = tx.send(AsyncResult::AvatarUploaded {
                                pick,
                                fid,
                                profile_id: target_profile_id,
                                server_base: (!is_home).then_some(base),
                            });
                        }
                    }
                    Err(e) => {
                        let msg = format!("{} {e}", w.t("Échec de l’envoi :", "Upload failed:"));
                        let ev = if is_server_icon {
                            AsyncResult::ServerIconUploadFailed { upload_gen, msg }
                        } else {
                            AsyncResult::AvatarCropFailed(msg)
                        };
                        let _ = tx.send(ev);
                    }
                }
            });
        });
        cx.notify();
    }

    pub fn home_file_url(&self, file_id: &str) -> String {
        format!(
            "{}/home/files/{}",
            self.http.front_url.trim_end_matches('/'),
            file_id
        )
    }

    pub fn server_file_url(&self, file_id: &str) -> String {
        format!(
            "{}/files/{}",
            self.active_server_url.trim_end_matches('/'),
            file_id
        )
    }

    /// Resolve a webhook's custom avatar with 3-state load separation (`Image` / `Loading` / `Empty`).
    /// Never flashes the fallback rocket/zap icon while a configured custom logo is still loading.
    pub fn resolve_webhook_avatar_state(
        &self,
        file_id: Option<&str>,
        space_base: Option<&str>,
    ) -> crate::assets::ResolvedAvatar {
        let Some(id) = file_id
            .map(str::trim)
            .filter(|s| s.len() == 32 && s.bytes().all(|b| b.is_ascii_hexdigit()))
        else {
            return crate::assets::ResolvedAvatar::Empty;
        };
        let url = match space_base.map(str::trim).filter(|s| !s.is_empty()) {
            Some(base) => format!("{}/files/{id}", base.trim_end_matches('/')),
            None => self.server_file_url(id),
        };
        let tx = self.async_tx.clone();
        match self
            .images
            .avatar_fetch_state(url, self.http.client.clone(), move || {
                let _ = tx.send(AsyncResult::RemoteImageReady {
                    remeasure_chat: false,
                });
            }) {
            crate::assets::AvatarFetchState::Ready(im) => crate::assets::ResolvedAvatar::Image(im),
            crate::assets::AvatarFetchState::Loading => crate::assets::ResolvedAvatar::Loading,
            crate::assets::AvatarFetchState::Failed => crate::assets::ResolvedAvatar::Empty,
        }
    }

    /// The picture at `url`, once it is loaded: asked for when it is not, `square` for a face or a logo.
    pub(in crate::ui) fn remote_picture(&self, url: String, square: bool) -> Option<Arc<gpui::RenderImage>> {
        if let Some(im) = self.images.get_remote(&url) {
            return Some(im);
        }
        let tx = self.async_tx.clone();
        let client = self.http.client.clone();
        let ready = move || {
            let _ = tx.send(AsyncResult::RemoteImageReady { remeasure_chat: false });
        };
        if square {
            self.images.ensure_remote_avatar(url, client, ready);
        } else {
            self.images.ensure_remote(url, client, ready);
        }
        None
    }

    fn room_image_url(&self, ch: &Channel) -> Option<String> {
        let img_id = ch.image.as_deref().map(str::trim).filter(|s| !s.is_empty())?;
        Some(if img_id.starts_with("http://") || img_id.starts_with("https://") {
            img_id.to_string()
        } else {
            self.server_file_url(img_id)
        })
    }

    pub fn resolve_room_image(&self, ch: &Channel) -> Option<Arc<gpui::RenderImage>> {
        let url = self.room_image_url(ch)?;
        self.remote_picture(url, true)
    }

    pub fn resolve_room_image_with_tone(
        &self,
        ch: &Channel,
    ) -> Option<(Arc<gpui::RenderImage>, crate::assets::ImageTone)> {
        let url = self.room_image_url(ch)?;
        let im = self.remote_picture(url.clone(), true)?;
        let tone = self.images.get_remote_tone(&url);
        Some((im, tone))
    }

    pub fn profile_banner_image(&self, id: Option<&str>) -> Option<Arc<gpui::RenderImage>> {
        let id = id.filter(|id| id.len() == 32 && id.bytes().all(|c| c.is_ascii_hexdigit()))?;
        self.remote_picture(self.home_file_url(id), false)
    }

    pub fn resolve_room_banner(&self, ch: &Channel) -> Option<Arc<gpui::RenderImage>> {
        let ban_id = ch.banner.as_deref().map(str::trim).filter(|s| !s.is_empty())?;
        let url = if ban_id.starts_with("http://") || ban_id.starts_with("https://") {
            ban_id.to_string()
        } else {
            self.server_file_url(ban_id)
        };
        self.remote_picture(url, false)
    }

    pub fn attachment_file_url(&self, is_dm: bool, file_id: &str) -> String {
        if file_id.starts_with("http://") || file_id.starts_with("https://") {
            return file_id.to_string();
        }
        if is_dm {
            self.home_file_url(file_id)
        } else {
            self.server_file_url(file_id)
        }
    }

    /// Fetches a remote image without invalidating chat row measurements (safe for fixed-size
    /// slots such as avatars, thumbnails, banners, pickers, and pre-sized attachments).
    pub fn fetch_remote_image(&self, url: String) {
        let tx = self.async_tx.clone();
        self.images.ensure_remote(url, self.http.client.clone(), move || {
            let _ = tx.send(AsyncResult::RemoteImageReady { remeasure_chat: false });
        });
    }

    /// Fetches a picture at the size the chat shows it: read with `get_remote_chat`.
    pub fn fetch_chat_picture(&self, url: String) {
        let tx = self.async_tx.clone();
        self.images.ensure_remote_sized(url, crate::assets::PictureSize::Chat, self.http.client.clone(), move || {
            let _ = tx.send(AsyncResult::RemoteImageReady { remeasure_chat: false });
        });
    }

    /// Fetches an unsized inline chat image/GIF whose decoded dimensions may change row height.
    pub fn fetch_remote_image_for_chat(&self, url: String) {
        let tx = self.async_tx.clone();
        self.images.ensure_remote(url, self.http.client.clone(), move || {
            let _ = tx.send(AsyncResult::RemoteImageReady { remeasure_chat: true });
        });
    }

    /// Copies a remote image onto the OS clipboard as a real image (using cached raw bytes or
    /// re-fetching asynchronously when evicted/oversized), flashes the copy button green on
    /// success, and shows an explicit failure toast instead of silently copying a URL.
    pub fn copy_remote_image_to_clipboard(
        &mut self,
        url: &str,
        _mime_hint: Option<&str>,
        cx: &mut Context<Self>,
    ) {
        self.copy_image_gen = self.copy_image_gen.wrapping_add(1);
        let req_gen = self.copy_image_gen;
        if let Some(raw) = self.images.get_remote_bytes(url) {
            self.write_image_bytes_to_clipboard(url, raw, cx);
            return;
        }
        let is_remote = url.starts_with("http://") || url.starts_with("https://");
        if !is_remote {
            let w = Words::new(self.store.lang);
            self.push_toast(w.t("Impossible de copier l’image", "Could not copy image"));
            cx.notify();
            return;
        }
        let fetch_url = url.to_string();
        let clip_before = cx.read_from_clipboard();
        let rt = self.rt_handle.clone();
        cx.spawn(async move |this, cx| {
            let u = fetch_url.clone();
            let raw = rt
                .spawn(async move { crate::assets::fetch_remote_image_bytes(&u).await })
                .await
                .ok()
                .flatten();
            let _ = this.update(cx, |this, cx| {
                if let Some(bytes) = raw {
                    this.images.cache_remote_bytes(fetch_url.clone(), bytes.clone());
                    if this.copy_image_gen != req_gen || cx.read_from_clipboard() != clip_before {
                        return;
                    }
                    this.write_image_bytes_to_clipboard(&fetch_url, bytes, cx);
                } else if this.copy_image_gen == req_gen && cx.read_from_clipboard() == clip_before
                {
                    let w = Words::new(this.store.lang);
                    this.push_toast(w.t("Impossible de copier l’image", "Could not copy image"));
                    cx.notify();
                }
            });
        })
        .detach();
    }

    fn write_image_bytes_to_clipboard(
        &mut self,
        url: &str,
        raw: Vec<u8>,
        cx: &mut Context<Self>,
    ) {
        let prepared = match image::guess_format(&raw) {
            Ok(image::ImageFormat::Png) => Some((gpui::ImageFormat::Png, raw)),
            Ok(image::ImageFormat::Jpeg) => Some((gpui::ImageFormat::Jpeg, raw)),
            Ok(image::ImageFormat::WebP) => Some((gpui::ImageFormat::Webp, raw)),
            Ok(image::ImageFormat::Gif) => Some((gpui::ImageFormat::Gif, raw)),
            _ => image::load_from_memory(&raw).ok().and_then(|decoded| {
                let mut png = Vec::new();
                decoded
                    .write_to(&mut std::io::Cursor::new(&mut png), image::ImageFormat::Png)
                    .ok()
                    .map(|()| (gpui::ImageFormat::Png, png))
            }),
        };
        let Some((fmt, bytes)) = prepared else {
            let w = Words::new(self.store.lang);
            self.push_toast(w.t("Impossible de copier l’image", "Could not copy image"));
            cx.notify();
            return;
        };
        let img = gpui::Image::from_bytes(fmt, bytes);
        cx.write_to_clipboard(gpui::ClipboardItem::new_image(&img));
        let key = format!("img-copy:{url}");
        self.push_toast(Words::new(self.store.lang).copied());
        self.flash_copied(key, cx);
    }

    /// Shows the « Copié » check on the button `key`, for as long as it is read.
    pub(in crate::ui) fn flash_copied(&mut self, key: String, cx: &mut Context<Self>) {
        self.copied_code_key = Some((key.clone(), std::time::Instant::now()));
        cx.notify();
        cx.spawn(async move |this, cx| {
            cx.background_executor()
                .timer(std::time::Duration::from_millis(1650))
                .await;
            let _ = this.update(cx, |this, cx| {
                if this.copied_code_key.as_ref().is_some_and(|(k, _)| k == &key) {
                    this.copied_code_key = None;
                    cx.notify();
                }
            });
        })
        .detach();
    }

    /// Resolve a user's avatar into a strict 3-state `ResolvedAvatar` (`Image` / `Loading` / `Empty`).
    ///
    /// - Presets (`preset:N`) resolve synchronously from bundled assets.
    /// - Custom uploaded avatars deduplicate across servers via canonical keys + disk cache, and
    ///   return `ResolvedAvatar::Loading` while fetching so the UI NEVER flashes a wrong default
    ///   anime portrait before the user's real custom photo appears.
    /// - Deterministic default portraits (`avatar_for_name`) are returned ONLY when no custom avatar
    ///   is configured or when fetching permanently fails.
    pub fn resolve_avatar_state(
        &self,
        file: Option<&str>,
        space_base: Option<&str>,
        is_home: bool,
        fallback_name: &str,
    ) -> crate::assets::ResolvedAvatar {
        if let Some(idx) = crate::profiles::preset_avatar_index(file) {
            return self
                .images
                .preset_avatar(idx)
                .map(crate::assets::ResolvedAvatar::Image)
                .unwrap_or(crate::assets::ResolvedAvatar::Empty);
        }
        if let Some(f) = file.map(str::trim).filter(|s| !s.is_empty() && *s != "none") {
            let url = if f.starts_with("http://") || f.starts_with("https://") {
                f.to_string()
            } else if is_home {
                self.home_file_url(f)
            } else if let Some(base) = space_base.map(str::trim).filter(|s| !s.is_empty()) {
                format!("{}/files/{f}", base.trim_end_matches('/'))
            } else {
                self.server_file_url(f)
            };
            let tx = self.async_tx.clone();
            return match self
                .images
                .avatar_fetch_state(url, self.http.client.clone(), move || {
                    let _ = tx.send(AsyncResult::RemoteImageReady {
                        remeasure_chat: false,
                    });
                }) {
                crate::assets::AvatarFetchState::Ready(im) => {
                    crate::assets::ResolvedAvatar::Image(im)
                }
                crate::assets::AvatarFetchState::Loading => crate::assets::ResolvedAvatar::Loading,
                crate::assets::AvatarFetchState::Failed => self
                    .images
                    .avatar_for_name(fallback_name)
                    .map(crate::assets::ResolvedAvatar::Image)
                    .unwrap_or(crate::assets::ResolvedAvatar::Empty),
            };
        }
        self.images
            .avatar_for_name(fallback_name)
            .map(crate::assets::ResolvedAvatar::Image)
            .unwrap_or(crate::assets::ResolvedAvatar::Empty)
    }

    /// Resolve a user's avatar image (`None` while a custom remote avatar is still loading, never
    /// flashing a wrong default portrait before the custom photo arrives).
    pub fn resolve_avatar(
        &self,
        file: Option<&str>,
        is_home: bool,
        fallback_name: &str,
    ) -> Option<Arc<gpui::RenderImage>> {
        self.resolve_avatar_state(file, None, is_home, fallback_name)
            .into_image()
    }

    /// Resolve the account's canonical avatar as a `ResolvedAvatar`.
    pub fn account_avatar_state(&self) -> crate::assets::ResolvedAvatar {
        let name = self.display_name();
        if let Some(def) = self.profiles.iter().find(|p| p.is_default_profile()) {
            if let Some(av) = def.avatar.as_deref().filter(|s| !s.is_empty()) {
                return self.resolve_avatar_state(Some(av), None, true, &name);
            }
            return self
                .images
                .avatar_for_name(&name)
                .map(crate::assets::ResolvedAvatar::Image)
                .unwrap_or(crate::assets::ResolvedAvatar::Empty);
        }
        if let Some(f) = self.my_avatar.as_deref().filter(|s| !s.is_empty()) {
            return self.resolve_avatar_state(Some(f), None, true, &name);
        }
        if let Some(f) = self
            .me
            .as_ref()
            .and_then(|id| self.members.get(id))
            .and_then(|m| m.avatar.as_deref())
            .filter(|s| !s.is_empty())
        {
            return self.resolve_avatar_state(Some(f), None, false, &name);
        }
        if self.local_preset_chosen {
            return self
                .images
                .preset_avatar(self.store.avatar_preset)
                .map(crate::assets::ResolvedAvatar::Image)
                .unwrap_or(crate::assets::ResolvedAvatar::Empty);
        }
        self.images
            .avatar_for_name(&name)
            .map(crate::assets::ResolvedAvatar::Image)
            .unwrap_or(crate::assets::ResolvedAvatar::Empty)
    }

    /// Resolve the active profile's avatar for the given context (`in_dm` vs room server).
    pub fn active_avatar_image(&self, in_dm: bool) -> Option<Arc<gpui::RenderImage>> {
        let active = self.active_profile_for(in_dm);
        self.profile_avatar_image(&active)
    }

    /// Resolve the current user's live avatar (follows active RP alt in current context).
    pub fn my_avatar_image(&self) -> Option<Arc<gpui::RenderImage>> {
        self.active_avatar_image(matches!(self.active_view, ActiveView::Dm { .. }))
    }
}
