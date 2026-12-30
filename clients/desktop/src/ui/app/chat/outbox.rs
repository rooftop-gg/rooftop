//! What is written leaves by way of the outbox (`outbox.rs`, `docs/sending.md`): on screen at once, its files sent up
//! behind it, said again by itself until the server has it, kept across a restart.
use crate::outbox::{Draft, Link, OutFile, Pending, Up};
use crate::ui::*;
use rooftop_net::account::{UploadFate, compute_upload_percent, upload_fate};

/// The longest side of a picture in its line, on a dense screen.
const PREVIEW: u32 = 1040;

pub(in crate::ui) fn outbox_file(item: StagedAttachment) -> OutFile {
    let use_hd = item.hd && item.orig_bytes.is_some();
    let bytes = if use_hd { item.orig_bytes.unwrap() } else { item.bytes };
    let name = if use_hd { item.orig_name.unwrap_or(item.name) } else { item.name };
    let mime = if use_hd { item.orig_mime.unwrap_or(item.mime) } else { item.mime };
    let mut file = OutFile::new(name, mime.to_string(), bytes);
    file.disk_path = item.disk_path;
    file.size_hint = if use_hd { item.orig_size } else { item.size };
    (file.width, file.height, file.spoiler, file.alt, file.thumb) = (item.width, item.height, item.spoiler, item.alt, item.thumb);
    file
}

fn now_ms() -> u64 {
    chrono::Utc::now().timestamp_millis().max(0) as u64
}

impl RooftopApp {
    /// The server a message goes to: none for a conversation.
    pub(in crate::ui) fn outbox_place(&self, is_dm: bool) -> String {
        if is_dm { String::new() } else { self.active_server_url.trim().trim_end_matches('/').to_ascii_lowercase() }
    }

    /// Either connection being there says this computer is online: the other one missing is then ours.
    pub(in crate::ui) fn outbox_link(&self, is_dm: bool) -> Link {
        let room = self.conn_status == ConnStatus::Online;
        Link { up: if is_dm { self.home_live } else { room }, device: self.home_live || room }
    }

    /// Our messages of a room's text or a conversation the server has not written yet, each with what its line says.
    pub(in crate::ui) fn pending_of(&self, is_dm: bool, target: &str) -> Vec<Pending> {
        self.outbox.of(is_dm, &self.outbox_place(is_dm), target, Instant::now(), now_ms(), self.outbox_link(is_dm))
    }

    #[allow(clippy::too_many_arguments)]
    pub(in crate::ui) fn queue_say_with_files(
        &mut self,
        is_dm: bool,
        target: &str,
        text: &str,
        files: Vec<OutFile>,
        reply: Option<u64>,
        quiet: bool,
        persona: Option<crate::profiles::MessagePersona>,
    ) {
        let draft = self.outbox_draft(is_dm, target, text, reply, quiet, persona);
        self.queue_draft(Draft { files, ..draft });
    }

    /// What is sent, as things are now: its server and its encryption do not change if it waits for its files.
    pub(in crate::ui) fn outbox_draft(
        &self,
        is_dm: bool,
        target: &str,
        text: &str,
        reply: Option<u64>,
        quiet: bool,
        persona: Option<crate::profiles::MessagePersona>,
    ) -> Draft {
        let owner = if is_dm {
            self.home_me.clone().unwrap_or_default()
        } else {
            self.me.clone().unwrap_or_default()
        };
        Draft {
            dm: is_dm,
            place: self.outbox_place(is_dm),
            owner,
            target: target.to_string(),
            text: text.to_string(),
            files: Vec::new(),
            reading: Vec::new(),
            reply,
            quiet: quiet && !is_dm,
            sealed: if is_dm { self.is_dm_e2ee_enabled(target) } else { self.is_channel_encrypted(target) },
            persona,
        }
    }

    pub(in crate::ui) fn queue_draft(&mut self, draft: Draft) {
        let pictures = draft.files.clone();
        let online = self.outbox_link(draft.dm).up;
        let nonce = self.outbox.push(draft, now_ms(), online, Instant::now());
        self.draw_outbox_pictures(vec![(nonce, pictures)]);
        self.pump_outbox();
    }

    /// Files read after their message was sent: they join it, and it leaves.
    pub(in crate::ui) fn join_files_read(&mut self, ticket: u64, items: Vec<StagedAttachment>) {
        let files: Vec<OutFile> = items.into_iter().map(outbox_file).collect();
        let pictures = files.clone();
        if let Some(nonce) = self.outbox.files_read(ticket, files) {
            self.draw_outbox_pictures(vec![(nonce, pictures)]);
        }
        self.pump_outbox();
    }

    /// The pictures of these messages, made for their lines away from the window.
    fn draw_outbox_pictures(&self, files: Vec<(String, Vec<OutFile>)>) {
        let todo: Vec<_> = files
            .into_iter()
            .flat_map(|(nonce, files)| files.into_iter().map(move |file| (nonce.clone(), file.key, file.mime, file.bytes)))
            .filter(|(_, _, mime, _)| mime.starts_with("image/"))
            .collect();
        if todo.is_empty() {
            return;
        }
        let tx = self.account_tx();
        std::thread::spawn(move || {
            for (nonce, key, _, bytes) in todo {
                if let Some((thumb, ..)) = crate::assets::decode_preview_to_render_image(&bytes, PREVIEW) {
                    let _ = tx.send(AsyncResult::Outbox(OutboxNews::Thumb { nonce, key, thumb }));
                }
            }
        });
    }

    /// Sends what is due, words and files, and keeps the queue on the disk. True when a line has to be drawn again.
    pub(in crate::ui) fn pump_outbox(&mut self) -> bool {
        let now = Instant::now();
        self.outbox.tick(now);
        for is_dm in [true, false] {
            if self.outbox_link(is_dm).up {
                self.say_what_is_due(is_dm);
                self.upload_what_is_due(is_dm);
            }
        }
        self.keep_outbox();
        self.retired_images.extend(self.outbox.take_freed());
        let look = self.outbox.look(now, now_ms(), |is_dm| self.outbox_link(is_dm));
        std::mem::replace(&mut self.outbox_look, look) != look
    }

    /// Sends due messages, sending up to [`OUTBOX_RESEND_BURST`] immediately and staggering any larger reconnect
    /// backlog ~80 ms apart so a large offline burst never trips server `slow_down`.
    pub(in crate::ui) fn say_what_is_due(&mut self, is_dm: bool) {
        let now = Instant::now();
        let due = self.outbox.due_says(is_dm, &self.outbox_place(is_dm), now, now_ms());
        for (idx, one) in due.into_iter().enumerate() {
            if idx < crate::outbox::OUTBOX_RESEND_BURST {
                self.post_pending(&one);
            } else {
                let delay = Duration::from_millis(
                    crate::outbox::OUTBOX_RESEND_PACE_MS
                        * (idx - crate::outbox::OUTBOX_RESEND_BURST + 1) as u64,
                );
                self.outbox.pace_at(&one.nonce, now + delay);
            }
        }
    }

    /// A connection is there again: nothing waits its turn any longer.
    pub(in crate::ui) fn outbox_connection_back(&mut self, is_dm: bool) {
        self.outbox.connection_back(is_dm, &self.outbox_place(is_dm));
        self.say_what_is_due(is_dm);
    }

    fn upload_what_is_due(&mut self, is_dm: bool) {
        let Some(token) = (if is_dm { self.home_upload_token.clone() } else { self.server_upload_token.clone() }) else { return };
        let Ok(rt) = tokio::runtime::Handle::try_current() else { return };
        let base = if is_dm { self.http.front_url.clone() } else { self.active_server_url.clone() };
        for (nonce, file) in self.outbox.due_uploads(is_dm, &self.outbox_place(is_dm), Instant::now(), now_ms()) {
            let Some((target, sealed)) = self.outbox.find(&nonce).map(|one| (one.target.clone(), one.sealed)) else { continue };
            let encrypted = sealed || if is_dm { self.is_dm_e2ee_enabled(&target) } else { self.is_channel_encrypted(&target) };
            let (http, tx) = (self.http.clone(), self.account_tx());
            let (base, token) = (base.clone(), token.clone());
            rt.spawn(async move {
                let began = Instant::now();
                let key = file.key.clone();
                let sent = if encrypted {
                    upload_sealed(&http, &base, is_dm, &token, &file).await
                } else {
                    let (moves, name, of) = (tx.clone(), nonce.clone(), key.clone());
                    let mut last = 0;
                    let payload_bytes = if file.disk_path.is_some() { None } else { Some((*file.bytes).clone()) };
                    http.upload_file_source_with_progress(&base, is_dm, &token, payload_bytes, file.disk_path.clone(), &file.name, &file.mime, file.width, file.height, move |done, total| {
                        let percent = compute_upload_percent(done, total, false);
                        if percent > last {
                            last = percent;
                            let _ = moves.send(AsyncResult::Outbox(OutboxNews::Moves { nonce: name.clone(), key: of.clone(), percent }));
                        }
                    })
                    .await
                    .map(|sent| Up { id: sent.id, encrypted: None })
                };
                let _ = tx.send(AsyncResult::Outbox(match sent {
                    Ok(up) => OutboxNews::Up { nonce, key, up },
                    Err(error) => OutboxNews::Failed { nonce, key, began, error: format!("{error:#}") },
                }));
            });
        }
    }

    pub(in crate::ui) fn on_outbox_news(&mut self, news: OutboxNews) {
        match news {
            OutboxNews::Moves { nonce, key, percent } => self.outbox.upload_moves(&nonce, &key, percent),
            OutboxNews::Up { nonce, key, up } => self.outbox.upload_done(&nonce, &key, up),
            OutboxNews::Failed { nonce, key, began, error } => {
                crate::diag::log(format!("chat upload failed: {error}"));
                match upload_fate(&error) {
                    UploadFate::Refused => self.outbox.upload_refused(&nonce, &key, &error),
                    UploadFate::Later => self.outbox.upload_failed(&nonce, &key, began, Instant::now()),
                    UploadFate::Forbidden => {
                        self.outbox.upload_failed(&nonce, &key, began, Instant::now());
                        self.outbox.refuse(&nonce, Some("forbidden".into()), None);
                    }
                }
            }
            OutboxNews::Thumb { nonce, key, thumb } => self.outbox.set_thumb(&nonce, &key, thumb),
            OutboxNews::Kept { owner, items } => {
                if self.outbox_owner.as_ref().is_some_and(|(who, _)| *who == owner) {
                    self.outbox_owner = Some((owner, true));
                    self.draw_outbox_pictures(items.iter().map(|one| (one.nonce.clone(), one.files.clone())).collect());
                    self.outbox.restore(items);
                    if self.rooms_synced {
                        let valid: HashSet<String> = self.channels.iter().map(|c| c.id.clone()).collect();
                        self.outbox.prune_channels(&self.active_server_url, &valid);
                    }
                }
            }
        }
        self.pump_outbox();
    }

    /// Reads back what this account had not sent when the app closed.
    pub(in crate::ui) fn open_outbox(&mut self, owner: &str) {
        if self.outbox_owner.as_ref().is_some_and(|(who, _)| who == owner) {
            return;
        }
        let Some(disk) = self.outbox_disk.as_ref() else { return };
        self.outbox_owner = Some((owner.to_string(), false));
        let (read, tx, owner) = (disk.reader(owner, now_ms()), self.account_tx(), owner.to_string());
        std::thread::spawn(move || {
            let _ = tx.send(AsyncResult::Outbox(OutboxNews::Kept { owner, items: read() }));
        });
    }

    /// Once what was kept is read: before, the queue here is not whole.
    fn keep_outbox(&mut self) {
        if let (Some((owner, true)), Some(disk)) = (&self.outbox_owner, self.outbox_disk.as_mut())
            && self.outbox.take_dirty()
        {
            disk.save(owner, self.outbox.all());
        }
    }

    /// Persist dirty outbox state to the encrypted on-disk store (`disk.rs`).
    pub(in crate::ui) fn persist_outbox(&mut self) {
        self.keep_outbox();
    }

    pub(in crate::ui) fn post_pending(&mut self, one: &Pending) {
        let encrypted = if one.dm { self.is_dm_e2ee_enabled(&one.target) } else { self.is_channel_encrypted(&one.target) };
        let clear_files = one.files.iter().any(|file| file.up.as_ref().is_some_and(|up| up.encrypted.is_none()));
        if encrypted && clear_files {
            // Sent up in clear, and encrypted since: they go up again, encrypted.
            self.outbox.seal_again(&one.nonce);
            return;
        }
        let ids: Vec<String> = one.files.iter().filter_map(|file| file.up.as_ref()).map(|up| up.id.clone()).collect();
        let attachments: Vec<_> = one.files.iter().filter_map(|file| file.up.as_ref()?.encrypted.clone()).collect();
        if (one.sealed || !attachments.is_empty()) && !encrypted {
            // Written in an encrypted conversation or with encrypted files: never in clear.
            self.outbox.refuse(&one.nonce, Some("e2ee_required".into()), None);
            self.persist_outbox();
            return;
        }
        let meta: HashMap<String, crate::protocol::FileAttachmentMeta> = one
            .files
            .iter()
            .filter(|_| !encrypted)
            .filter_map(|file| {
                let meta = crate::protocol::FileAttachmentMeta::of(&file.mime, Some(&file.name), file.spoiler, file.alt.as_deref())?;
                Some((file.up.as_ref()?.id.clone(), meta))
            })
            .collect();
        let files = (!ids.is_empty()).then(|| ids.clone());
        let file_meta = (!meta.is_empty()).then_some(meta);
        let nonce = Some(one.nonce.clone());
        if encrypted {
            // Parked voice server's `place_e2ee` is bound to the viewed server: hold until returning.
            if !one.dm && self.in_parked_voice_event && !self.place_e2ee_matches_active() {
                self.outbox.hold_pending(&one.nonce);
                return;
            }
            let said = if one.dm {
                self.send_dm_e2ee_say(&one.target, &one.text, attachments, ids, one.reply, nonce, one.persona.clone())
            } else {
                self.send_channel_e2ee_say(&one.target, &one.text, attachments, ids, one.reply, one.quiet, nonce, one.persona.clone())
            };
            // Why it cannot go is told where it was found out.
            if !matches!(said, crate::ui::app::e2ee::E2eeSendResult::Handled) {
                self.outbox.refuse(&one.nonce, Some("e2ee_required".into()), None);
                self.persist_outbox();
            }
        } else if one.dm {
            let _ = self.home_cmd_tx.send(HomeCommand::Say {
                to: one.target.clone(),
                text: one.text.clone(),
                files,
                file_meta,
                reply: one.reply,
                sound: None,
                call: None,
                streamed: None,
                nonce,
                persona: one.persona.clone(),
            });
        } else {
            self.send_net_cmd_for_current(NetCommand::Say {
                channel: one.target.clone(),
                text: one.text.clone(),
                files,
                file_meta,
                reply: one.reply,
                nonce,
                quiet: one.quiet,
                persona: one.persona.clone(),
            });
        }
    }

    fn forget_pending_keys(&mut self, nonce: &str) {
        for keys in [self.home_e2ee.as_mut(), self.place_e2ee.as_mut()].into_iter().flatten() {
            keys.drop_pending_nonce(nonce);
        }
    }

    /// « Supprimer » on a line not sent: gone, from what waits for its keys too.
    pub(in crate::ui) fn drop_pending(&mut self, nonce: &str) {
        self.outbox.drop_one(nonce);
        self.forget_pending_keys(nonce);
        self.pump_outbox();
    }

    /// « Réessayer » on a line not sent.
    pub fn retry_pending(&mut self, nonce: &str) {
        self.outbox.retry(nonce, now_ms());
        self.pump_outbox();
    }

    /// « Retirer » on a file the server refused: the rest of its message leaves.
    pub(in crate::ui) fn remove_pending_file(&mut self, nonce: &str, key: &str) {
        self.outbox.remove_file(nonce, key);
        self.pump_outbox();
    }
}

async fn upload_sealed(http: &RooftopHttp, base: &str, is_dm: bool, token: &str, file: &OutFile) -> anyhow::Result<Up> {
    let plaintext: std::borrow::Cow<'_, [u8]> = if let Some(ref disk_path) = file.disk_path {
        let meta = tokio::fs::metadata(disk_path)
            .await
            .map_err(|e| anyhow::anyhow!("E2EE file missing: {e}"))?;
        if meta.len() as usize > rooftop_crypto::attachment::MAX_ATTACHMENT_BYTES {
            return Err(anyhow::anyhow!(
                "upload failed (413): {{\"error\":\"file too large\",\"code\":\"file_too_large\",\"max\":{}}}",
                rooftop_crypto::attachment::MAX_ATTACHMENT_BYTES
            ));
        }
        let raw = tokio::fs::read(disk_path)
            .await
            .map_err(|e| anyhow::anyhow!("E2EE file read failed: {e}"))?;
        std::borrow::Cow::Owned(raw)
    } else {
        std::borrow::Cow::Borrowed(file.bytes.as_slice())
    };
    let sealed = rooftop_crypto::attachment::encrypt_attachment(&plaintext).map_err(|error| anyhow::anyhow!("E2EE encrypt failed: {error}"))?;
    let sent = http.upload_encrypted_blob(base, is_dm, token, sealed.ciphertext).await?;
    let encrypted = rooftop_core::e2ee::E2eeAttachmentDescriptor {
        id: sent.id.clone(),
        key_b64: sealed.meta.key_b64,
        iv_b64: sealed.meta.iv_b64,
        sha256_hex: sealed.meta.sha256_hex,
        name: file.name.clone(),
        mime: file.mime.clone(),
        size: sealed.meta.plaintext_size,
        width: (file.width > 0).then_some(file.width),
        height: (file.height > 0).then_some(file.height),
        spoiler: file.spoiler.then_some(true),
        alt: file.alt.clone(),
    };
    Ok(Up { id: sent.id, encrypted: Some(encrypted) })
}
