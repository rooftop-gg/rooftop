//! Results of background HTTP calls, applied each tick: sign-in, updates, uploads, translations,
//! feedback, staff panel, spaces, PDF and image viewers.
use crate::ui::*;

// One file per subject (they were here: what was private is pub(super)).
mod account;
mod updates;
mod messages;
mod feedback;
mod spaces;
mod documents;

impl RooftopApp {
    /// Applies the results background HTTP calls sent back since the last tick; true when any came.
    pub(in crate::ui) fn drain_async_results(&mut self, window: &mut Window, cx: &mut Context<Self>) -> bool {
        let mut dirty = false;
        while let Ok(res) = self.async_rx.try_recv() {
            dirty = true;
            let res = match res {
                AsyncResult::OfAccount { account_gen, res } if account_gen == self.account_gen.load(Ordering::Relaxed) => *res,
                AsyncResult::OfAccount { res, .. } => {
                    if let AsyncResult::FeedbackSent(leaving) | AsyncResult::FeedbackFailed { leaving, .. } = *res {
                        self.retired_images.extend(leaving.shots.into_iter().map(|s| s.thumb));
                    }
                    continue;
                }
                res => res,
            };
            match res {
                AsyncResult::OfAccount { .. } => {}
                AsyncResult::AccountLoaded(info) => self.on_account_loaded(info, window, cx),
                AsyncResult::OtpSent { signout_epoch, res } => self.on_otp_sent(signout_epoch, res, cx),
                AsyncResult::OtpVerified { signout_epoch, res } => self.on_otp_verified(signout_epoch, res, cx),
                AsyncResult::PseudoSaved { signout_epoch, res } => self.on_pseudo_saved(signout_epoch, res, cx),
                AsyncResult::AccountHandleSaved {
                    requested,
                    old_handle,
                    signout_epoch,
                    res,
                } => self.on_account_handle_saved(requested, old_handle, signout_epoch, res),
                AsyncResult::DevicesLoaded(list) => self.devices = list,
                AsyncResult::SpaceDiskCacheLoaded { url, conn_id, snap } => {
                    let pri = snap
                        .last_room
                        .as_deref()
                        .and_then(|rid| room_text_in(&snap.channels, rid))
                        .or_else(|| snap.last_room.clone());
                    let snap_val = *snap;
                    self.space_cache.insert(&url, snap_val.clone(), pri.as_deref());
                    if conn_id != 0
                        && self.active_conn_id == conn_id
                        && crate::store::same_server_url(&self.active_server_url, &url)
                        && !self.rooms_synced
                        && self.channels.is_empty()
                    {
                        self.apply_cached_space_snapshot(snap_val, &url);
                        if !self.channels.is_empty() && matches!(self.active_view, ActiveView::Place) {
                            let target = self
                                .last_room
                                .clone()
                                .filter(|id| self.channels.iter().any(|c| &c.id == id))
                                .or_else(|| self.standalone_text_channels().first().map(|c| c.id.clone()))
                                .or_else(|| self.lobby_room_id());
                            if let Some(rid) = target {
                                self.pending_open_lobby = false;
                                self.pending_space_landing = false;
                                self.pending_cached_landing = true;
                                self.active_view = ActiveView::Room {
                                    channel_id: rid,
                                    read_only: true,
                                };
                            }
                        }
                        dirty = true;
                    }
                }
                AsyncResult::UpdateManifestChecked { kind, seq, res } => {
                    self.handle_update_manifest_checked(kind, seq, res, cx);
                }
                AsyncResult::UpdateProgress { version, percent } => {
                    if !matches!(self.update_status, UpdateStatus::Installing { .. }) {
                        self.update_status = UpdateStatus::Downloading { version, percent };
                    }
                }
                AsyncResult::UpdateReady {
                    version,
                    artifact_path,
                } => self.on_update_ready(version, artifact_path, cx),
                AsyncResult::UpdateFailed { err, gone } => self.on_update_failed(err, gone),
                AsyncResult::ReleaseNotesLoaded(res) => {
                    self.release_notes_fetched = true;
                    match res {
                        Ok(notes) if !notes.is_empty() => {
                            self.remote_release_notes = notes;
                            self.release_notes_failed = false;
                        }
                        Ok(_) => {
                            self.release_notes_failed = false;
                        }
                        Err(_) => {
                            self.release_notes_failed = true;
                        }
                    }
                }
                AsyncResult::PairChecked(res) => self.on_pair_checked(res),
                AsyncResult::PairApproved(res) => {
                    let w = Words::new(self.store.lang);
                    match res {
                        Ok(()) => self.push_toast(w.t("Agent mis à jour", "Agent updated")),
                        Err(e) => self.push_toast(format!("Erreur : {e}")),
                    }
                }
                AsyncResult::GifsLoaded {
                    req_seq,
                    query,
                    lang,
                    list,
                } => self.on_gifs_loaded(req_seq, query, lang, list, cx),
                AsyncResult::GifsFailed { req_seq } => {
                    if req_seq == self.gif_in_flight_seq {
                        self.gif_loading = false;
                    }
                }
                AsyncResult::LinkPreviewLoaded { url, preview } => {
                    if preview.is_none() {
                        self.link_preview_failed_at.insert(url.clone(), Instant::now());
                    } else {
                        self.link_preview_failed_at.remove(&url);
                    }
                    self.link_previews.insert(url, preview);
                    self.chat_list_remeasure = true;
                    if self.chat_pinned_bottom {
                        self.chat_list.scroll_to_end();
                    }
                }
                AsyncResult::InviteServerInfoLoaded { key, info } => self.on_invite_server_info_loaded(key, info),
                AsyncResult::FrontServices { translate, gifs } => {
                    self.front_translate_available = translate;
                    self.front_gifs_available = Some(gifs);
                    if translate {
                        self.backfill_active_scope_if_enabled();
                    }
                }
                AsyncResult::HubBootFallback(fallback_gen) => {
                    if fallback_gen == self.hub_boot_fallback_gen
                        && !self.home_synced
                        && !self.store.hub_left
                        && (self.active_server_url.trim().is_empty()
                            || (self.conn_status == ConnStatus::Idle && !self.rooms_synced))
                        && !matches!(self.active_view, ActiveView::Door)
                    {
                        let hub = self.place_url.lock().clone();
                        if !hub.trim().is_empty() {
                            let name = self.display_name();
                            self.connect_server(hub, name, None);
                        }
                    }
                }
                AsyncResult::DraftReady {
                    seq,
                    scope,
                    server_base,
                    source_text,
                    target,
                    pass,
                } => self.on_draft_ready(seq, scope, server_base, source_text, target, pass),
                AsyncResult::DraftTranslated {
                    seq,
                    scope,
                    source_text,
                    res,
                } => self.on_draft_translated(seq, scope, source_text, res, cx),
                AsyncResult::ClipFrames { nonce, frames } => self.on_clip_frames(nonce, frames),
                AsyncResult::ClipSavedHere { nonce, part, clip } => {
                    self.on_clip_saved_here(nonce, part, clip.map(|c| *c));
                }
                AsyncResult::ClipReadyToSend {
                    nonce,
                    target,
                    title,
                    caption,
                    res,
                } => self.on_clip_ready_to_send(nonce, target, title, caption, res, cx),
                AsyncResult::MessageTranslated {
                    key,
                    source_text,
                    target,
                    manual,
                    is_e2ee,
                    res,
                } => self.on_message_translated(key, source_text, target, manual, is_e2ee, res),
                AsyncResult::AgentCreated(res) => match res {
                    Ok(token) => {
                        self.agent_allow_servers = false;
                        cx.write_to_clipboard(ClipboardItem::new_string(token));
                        self.push_toast("Clé d'agent créée et copiée dans le presse-papiers");
                    }
                    Err(e) => self.push_toast(format!("Création agent impossible : {e}")),
                },
                AsyncResult::GoodbyeRead(goodbye) => self.goodbye.asked = goodbye,
                AsyncResult::AccountDeleted { answered, res } => self.on_account_deleted(answered, res, cx),
                AsyncResult::FilesPicked { target_key, ticket } => self.files_adding.push((ticket, target_key)),
                AsyncResult::FilesStaged { target_key, ticket, batch } => self.on_files_staged(target_key, ticket, batch, window, cx),
                AsyncResult::Outbox(news) => self.on_outbox_news(news),
                AsyncResult::EncryptedAttachmentOpened { e2ee_gen, path, saved_only, error } => {
                    self.on_encrypted_attachment_opened(e2ee_gen, path, saved_only, error);
                }
                AsyncResult::AvatarUploaded { pick, fid, profile_id, server_base } => {
                    self.on_avatar_uploaded(pick, fid, profile_id, server_base)
                }
                AsyncResult::SoundUploaded { file, name } => {
                    self.pending_sound_add = Some((file.clone(), Instant::now()));
                    let _ = self.home_cmd_tx.send(HomeCommand::AddSound {
                        name,
                        emoji: Some("🔊".into()),
                        file,
                    });
                }
                AsyncResult::ServerIconUploaded { upload_gen, base, fid } => self.on_server_icon_uploaded(upload_gen, base, fid, cx),
                AsyncResult::ServerIconUploadFailed { upload_gen, msg } => self.on_server_icon_upload_failed(upload_gen, msg),
                AsyncResult::AvatarCropLoaded { target, res } => self.on_avatar_crop_loaded(target, res, cx),
                AsyncResult::AvatarCropFailed(err) => {
                    if let Some(c) = self.avatar_crop.as_mut() {
                        c.uploading = false;
                    }
                    self.push_toast(err);
                }
                AsyncResult::StreamerAppDetected(detected) => {
                    self.streamer_probe_in_flight = false;
                    let was_active = self.is_streamer_mode_active();
                    if !detected {
                        self.streamer_manual_override = false;
                    }
                    self.streamer_auto_detected = detected;
                    let now_active = self.is_streamer_mode_active();
                    if was_active != now_active {
                        os_shell::set_streamer_mode(now_active);
                        dirty = true;
                    }
                }
                AsyncResult::ClipSaved { account_gen, clip, is_instant } => {
                    self.on_clip_saved(clip, is_instant, account_gen == self.account_gen.load(Ordering::Relaxed))
                },
                AsyncResult::RemoteImageReady { remeasure_chat } => {
                    if remeasure_chat {
                        self.chat_list_remeasure = true;
                        if self.chat_pinned_bottom {
                            self.chat_list.scroll_to_end();
                        }
                    }
                }
                AsyncResult::ProfileBannerUploaded { pick, id } => {
                    if pick == self.profile_banner_pick {
                        self.save_profile_patch(crate::profiles::DEFAULT_PROFILE_ID, serde_json::json!({ "profileBanner": id }));
                    }
                }
                AsyncResult::ServerBannerUploaded { server_base, file_id } => {
                    let w = Words::new(self.store.lang);
                    if !crate::store::same_server_url(&self.active_server_url, &server_base) || !self.place_caps().manage_server {
                        self.push_toast(w.t(
                            "La bannière n'a pas été appliquée (serveur changé ou droits modifiés).",
                            "The banner was not applied (server changed or permissions updated).",
                        ));
                    } else if self.conn_status != ConnStatus::Online {
                        self.push_toast(upload_cut_off_text(w));
                    } else {
                        self.send_server_raw(ClientMessage::Server {
                            name: None,
                            icon: None,
                            about: None,
                            new_invite: None,
                            remove: None,
                            access: None,
                            tags: None,
                            banner: Some(Some(file_id)),
                            site: None,
                            rules: None,
                        });
                        self.push_toast(w.t("Bannière du serveur mise à jour", "Server banner updated"));
                    }
                }
                AsyncResult::ServerFileReady { server_base, msg, done } => {
                    let w = Words::new(self.store.lang);
                    if !crate::store::same_server_url(&self.active_server_url, &server_base) {
                        self.push_toast(upload_left_behind_text(w));
                    } else if self.conn_status != ConnStatus::Online {
                        self.push_toast(upload_cut_off_text(w));
                    } else {
                        self.send_server_raw(*msg);
                        self.push_toast(done);
                    }
                }
                AsyncResult::RoomBannerUploaded {
                    server_base,
                    channel_id,
                    file_id,
                } => {
                    let w = Words::new(self.store.lang);
                    let valid = self.active_server_url == server_base
                        && self.channels.iter().any(|c| {
                            c.id == channel_id
                                && self.can_manage_room(c)
                                && !self.is_afk_channel(c)
                        });
                    if !valid {
                        self.push_toast(w.t(
                            "Impossible d'appliquer la bannière sur ce salon.",
                            "Could not apply banner to this room.",
                        ));
                    } else if self.conn_status == ConnStatus::Online && self
                        .net_cmd_tx
                        .send(NetCommand::SendRaw(ClientMessage::Roomcfg {
                            channel: channel_id,
                            closed: None,
                            grant: None,
                            revoke: None,
                            rotate_key: None,
                            readonly: None,
                            no_invite: None,
                            mute_on_join: None,
                            mic_locked: None,
                            mod_kick_only: None,
                            bitrate: None,
                            pin: None,
                            unpin: None,
                            image: None,
                            bg: None,
                            banner: Some(Some(file_id)),
                        }))
                        .is_ok()
                    {
                        self.push_toast(w.t(
                            "Bannière du salon mise à jour",
                            "Room banner updated",
                        ));
                    } else {
                        self.push_toast(w.t(
                            "Connexion serveur indisponible.",
                            "Server connection unavailable.",
                        ));
                    }
                }
                AsyncResult::WebhookAvatarUploaded {
                    server_base,
                    channel_id,
                    hook_id,
                    file_id,
                } => {
                    let w = Words::new(self.store.lang);
                    let valid = crate::store::same_server_url(&self.active_server_url, &server_base)
                        && self
                            .channels
                            .iter()
                            .any(|c| c.id == channel_id && self.owns_room(c));
                    if !valid {
                        self.push_toast(w.t(
                            "Impossible d'appliquer le logo sur ce webhook.",
                            "Could not apply logo to this webhook.",
                        ));
                    } else if self.conn_status == ConnStatus::Online && self
                        .net_cmd_tx
                        .send(NetCommand::SendRaw(ClientMessage::WebhookUpdate {
                            channel: channel_id,
                            id: hook_id,
                            name: None,
                            color: None,
                            avatar: Some(Some(file_id)),
                            enabled: None,
                            github_secret: None,
                        }))
                        .is_ok()
                    {
                        self.push_toast(w.t(
                            "Logo du webhook mis à jour.",
                            "Webhook logo updated.",
                        ));
                    } else {
                        self.push_toast(w.t(
                            "Connexion serveur indisponible.",
                            "Server connection unavailable.",
                        ));
                    }
                }
                AsyncResult::AudioClipLoaded {
                    url,
                    load_gen,
                    result,
                } => self.on_audio_clip_loaded(url, load_gen, result),
                AsyncResult::StreamPreviewLoaded { key, request, image } => {
                    if self.stream_preview_inflight.get(&key) != Some(&request) {
                        continue;
                    }
                    self.stream_preview_inflight.remove(&key);
                    if let Some(img) = image {
                        if let Some((prev, _)) =
                            self.stream_preview_cache.insert(key, (img, Instant::now()))
                        {
                            self.retired_images.push(prev);
                        }
                        dirty = true;
                    }
                }
                AsyncResult::DesktopNotifTested(res) => self.on_desktop_notif_tested(res),
                AsyncResult::CatchupLoaded {
                    epoch,
                    requested_server,
                    fallback_slug,
                    res,
                } => self.on_catchup_loaded(epoch, requested_server, fallback_slug, res),
                AsyncResult::FeedbackOpenCaptured { session, res } => self.on_feedback_open_captured(session, res, cx),
                AsyncResult::FeedbackShotCaptured { session, res } => self.on_feedback_shot_captured(session, res, cx),
                AsyncResult::FeedbackImagesLoaded {
                    session,
                    loaded,
                    failed,
                } => self.on_feedback_images_loaded(session, loaded, failed),
                AsyncResult::FeedbackVideoLoaded { session, res } => {
                    self.on_feedback_video_loaded(session, res);
                }
                AsyncResult::Toast(t) => self.push_toast(t),
                AsyncResult::DirectoryLoaded { asked, searched, places } => self.on_directory_loaded(asked, searched, places),
                AsyncResult::SelfHostChecked {
                    signout_epoch,
                    req_gen,
                    base,
                    invite,
                    admin,
                    probe,
                } => self.on_self_host_checked(signout_epoch, req_gen, base, invite, admin, probe, cx),
                AsyncResult::SelfHostOtpSent {
                    signout_epoch,
                    req_gen,
                    res,
                } => self.on_self_host_otp_sent(signout_epoch, req_gen, res, cx),
                AsyncResult::SelfHostAuthed {
                    signout_epoch,
                    req_gen,
                    res,
                } => self.on_self_host_authed(signout_epoch, req_gen, res, cx),
                AsyncResult::HostingLoaded {
                    server_base,
                    req_gen,
                    res,
                } => self.on_hosting_loaded(server_base, req_gen, res, cx),
                AsyncResult::HostingActionDone {
                    server_base,
                    req_gen,
                    notice_ok,
                    reload,
                    res,
                } => self.on_hosting_action_done(server_base, req_gen, notice_ok, reload, res, cx),
                AsyncResult::SpaceCreated {
                    signout_epoch,
                    req_gen,
                    from_onboarding,
                    quick_voice,
                    name,
                    res,
                } => self.on_space_created(signout_epoch, req_gen, from_onboarding, quick_voice, name, res, cx),
                AsyncResult::SpaceLeft { slug, auth_epoch, res } => self.on_space_left(slug, auth_epoch, res),
                AsyncResult::ViewerLoaded { load_gen, res } => self.on_viewer_loaded(load_gen, res, cx),
                AsyncResult::PdfPageRendered { req_gen, page, img } => self.on_pdf_page_rendered(req_gen, page, img, cx),
                AsyncResult::ViewerSaved { key, kind, res } => self.on_viewer_saved(key, kind, res, cx),
                AsyncResult::FeedbackSent(leaving) => self.on_feedback_sent(leaving),
                AsyncResult::FeedbackFailed {
                    id,
                    text,
                    leaving,
                    title,
                    subtitle,
                } => self.on_feedback_failed(id, text, leaving, title, subtitle, cx),
            }
        }
        dirty
    }

}
