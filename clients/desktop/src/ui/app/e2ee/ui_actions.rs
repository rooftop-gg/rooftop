//! Native UI actions for the E2EE Key Vault, Safety Codes, and encrypted attachment viewing/opening.
use std::hash::{Hash, Hasher};
use std::path::PathBuf;

use crate::ui::*;

/// True when another process owning `pid` appears dead (safe to clean its leftover crash temp dir).
/// Never removes directories belonging to the current PID or to another still-running Rooftop instance.
fn e2ee_temp_owner_is_stale(pid: u32, path: &std::path::Path) -> bool {
    if pid == std::process::id() {
        return false;
    }
    #[cfg(target_os = "linux")]
    {
        let _ = path;
        !std::path::Path::new(&format!("/proc/{pid}")).exists()
    }
    #[cfg(not(target_os = "linux"))]
    {
        // On macOS/Windows without /proc, only reap other-PID directories untouched for > 12 hours.
        std::fs::metadata(path)
            .and_then(|m| m.modified())
            .ok()
            .and_then(|mt| mt.elapsed().ok())
            .is_some_and(|age| age > std::time::Duration::from_secs(12 * 3600))
    }
}

/// Remove leftover `rooftop-e2ee-*` temporary directories left behind by crashed/dead processes
/// in BOTH the OS temp dir (current ephemeral path) and the legacy user cache dir.
fn cleanup_stale_e2ee_temp_dirs(keep: Option<&std::path::Path>) {
    let mut roots = vec![std::env::temp_dir()];
    if let Some(cache) = dirs::cache_dir() {
        if !roots.iter().any(|r| r == &cache) {
            roots.push(cache);
        }
    }
    for root in roots {
        let Ok(entries) = std::fs::read_dir(&root) else {
            continue;
        };
        for ent in entries.flatten() {
            let path = ent.path();
            if keep.is_some_and(|k| k == path) {
                continue;
            }
            let name = ent.file_name();
            let Some(name_str) = name.to_str() else {
                continue;
            };
            let owner_pid = if let Some(rest) = name_str.strip_prefix("rooftop-e2ee-open-") {
                rest.parse::<u32>().ok()
            } else if let Some(rest) = name_str.strip_prefix("rooftop-e2ee-") {
                rest.split('-').next().and_then(|s| s.parse::<u32>().ok())
            } else {
                None
            };
            if let Some(pid) = owner_pid {
                if e2ee_temp_owner_is_stale(pid, &path) {
                    let _ = std::fs::remove_dir_all(&path);
                }
            }
        }
    }
}

fn sanitize_filename(name: &str) -> String {
    let base = std::path::Path::new(name)
        .file_name()
        .and_then(|s| s.to_str())
        .unwrap_or("attachment.bin");
    let clean: String = base
        .chars()
        .map(|c| {
            if c.is_ascii_alphanumeric() || matches!(c, '.' | '-' | '_') {
                c
            } else {
                '_'
            }
        })
        .take(96)
        .collect();
    if clean.is_empty() || clean == "." || clean == ".." {
        "attachment.bin".to_string()
    } else {
        clean
    }
}

fn is_safe_open_extension(filename: &str) -> bool {
    crate::os_shell::is_safe_open_extension(filename)
}

fn normalized_ext(filename: &str) -> Option<String> {
    std::path::Path::new(filename)
        .extension()
        .and_then(|s| s.to_str())
        .map(|s| s.to_ascii_lowercase())
}

impl RooftopApp {
    pub(super) fn cleanup_stale_e2ee_temp_dirs_if_any(&self) {
        cleanup_stale_e2ee_temp_dirs(self.e2ee_temp_dir.as_deref());
    }

    pub(super) fn clear_e2ee_media_and_temp_caches(&mut self) {
        self.images.clear_decrypted_cache();
    }

    pub(super) fn clear_decrypted_attachment_failure(&self, is_dm: bool, file_id: &str) {
        let url = if is_dm {
            format!("{}/home/files/{file_id}", self.http.front_url.trim_end_matches('/'))
        } else {
            format!("{}/files/{file_id}", self.active_server_url.trim_end_matches('/'))
        };
        self.images.clear_decrypted_failure(&url);
    }

    /// Return (or lazily create with `0o700` and unguessable random suffix) this session's private
    /// ephemeral temp directory (under `std::env::temp_dir()`, cleared across reboots on tmpfs) for
    /// decrypted attachment opens — refusing pre-existing dirs or symlinks and sweeping stale crash dirs.
    fn ensure_private_e2ee_temp_dir(&mut self) -> Option<PathBuf> {
        if let Some(ref existing) = self.e2ee_temp_dir {
            if existing.is_dir() && !existing.is_symlink() {
                return Some(existing.clone());
            }
        }
        cleanup_stale_e2ee_temp_dirs(None);
        let base = std::env::temp_dir();
        let _ = std::fs::create_dir_all(&base);
        for _ in 0..8 {
            let Ok(rnd) = rooftop_crypto::vault::generate_amk() else {
                return None;
            };
            let suffix: String = rnd[..12].iter().map(|b| format!("{b:02x}")).collect();
            let candidate = base.join(format!("rooftop-e2ee-{}-{suffix}", std::process::id()));
            #[cfg_attr(not(unix), allow(unused_mut))]
            let mut builder = std::fs::DirBuilder::new();
            #[cfg(unix)]
            {
                use std::os::unix::fs::DirBuilderExt;
                builder.mode(0o700);
            }
            if builder.create(&candidate).is_ok() {
                self.e2ee_temp_dir = Some(candidate.clone());
                return Some(candidate);
            }
        }
        None
    }

    pub fn attachment_cache_key(&self, is_encrypted: bool, url: &str) -> String {
        if is_encrypted {
            format!("e2ee:{url}")
        } else {
            url.to_string()
        }
    }

    pub fn is_encrypted_attachment(&self, is_dm: bool, file_id: &str) -> bool {
        let key = self.attachment_descriptor_key(is_dm, file_id);
        self.e2ee_attachments.contains_key(&key)
    }

    /// Fetch an attachment image (transparently AES-256-GCM decrypting into memory if E2EE;
    /// never falls back to raw `fetch_remote_image` on encrypted blobs whose descriptor is missing).
    pub fn fetch_attachment_image_flagged(
        &self,
        is_dm: bool,
        encrypted_flag: bool,
        file_id: &str,
        url: String,
        size: crate::assets::PictureSize,
    ) {
        let key = self.attachment_descriptor_key(is_dm, file_id);
        if let Some(desc) = self.e2ee_attachments.get(&key).cloned() {
            let tx = self.async_tx.clone();
            self.images.ensure_remote_decrypted(
                url,
                size,
                self.http.client.clone(),
                move |ct| {
                    rooftop_crypto::attachment::decrypt_attachment(
                        &ct,
                        &desc.key_b64,
                        &desc.iv_b64,
                        &desc.sha256_hex,
                    )
                    .ok()
                },
                move || {
                    let _ = tx.send(AsyncResult::RemoteImageReady { remeasure_chat: true });
                },
            );
            return;
        }
        if encrypted_flag {
            // Encrypted attachment whose descriptor is not yet available: never fetch raw ciphertext as an image.
            return;
        }
        match size {
            crate::assets::PictureSize::Whole => self.fetch_remote_image(url),
            crate::assets::PictureSize::Chat => self.fetch_chat_picture(url),
        }
    }

    /// Fetch, verify SHA-256, decrypt, and open a non-image E2EE attachment via a private owner-only temp file
    /// (cleaned up automatically on `sign_out` and `Drop`). Strictly hashes `file_id` so peer data cannot traverse paths.
    pub fn open_encrypted_attachment(
        &mut self,
        is_dm: bool,
        file_id: &str,
        fallback_name: &str,
        url: String,
    ) {
        let w = Words::new(self.store.lang);
        let key = self.attachment_descriptor_key(is_dm, file_id);
        let Some(desc) = self.e2ee_attachments.get(&key).cloned() else {
            self.push_toast(w.t(
                "Clé de déchiffrement de la pièce jointe indisponible.",
                "Attachment decryption key unavailable.",
            ));
            return;
        };
        let safe_name = sanitize_filename(if desc.name.is_empty() {
            fallback_name
        } else {
            &desc.name
        });
        // Prevent displayed-name vs decrypted-descriptor extension spoofing (e.g. card shows `plan.pdf`
        // while descriptor names `plan.pdf.bat`): require BOTH allowlisted extension AND matching
        // displayed extension before direct OS viewer launch; otherwise save inertly to Downloads!
        let displayed_ext = normalized_ext(&sanitize_filename(fallback_name));
        let desc_ext = normalized_ext(&safe_name);
        let ext_matches_card =
            fallback_name.trim().is_empty() || displayed_ext == desc_ext;
        let allow_direct_open = is_safe_open_extension(&safe_name) && ext_matches_card;
        let mut hasher = std::collections::hash_map::DefaultHasher::new();
        file_id.hash(&mut hasher);
        desc.sha256_hex.hash(&mut hasher);
        let fid_hash = format!("{:016x}", hasher.finish());
        let client = self.http.client.clone();
        let tx = self.async_tx.clone();
        let e2ee_gen = self.e2ee_gen;
        let w_err = w
            .t(
                "Impossible de déchiffrer cette pièce jointe.",
                "Could not decrypt this attachment.",
            )
            .to_string();
        let private_dir = if allow_direct_open {
            let Some(dir) = self.ensure_private_e2ee_temp_dir() else {
                self.push_toast(w_err);
                return;
            };
            Some(dir)
        } else {
            None
        };
        let Ok(rt_handle) = tokio::runtime::Handle::try_current() else {
            self.push_toast(w_err);
            return;
        };
        rt_handle.spawn(async move {
            let resp = match client.get(&url).send().await {
                Ok(r) if r.status().is_success() => r,
                _ => {
                    let _ = tx.send(AsyncResult::EncryptedAttachmentOpened {
                        e2ee_gen,
                        path: None,
                        saved_only: !allow_direct_open,
                        error: Some(w_err),
                    });
                    return;
                }
            };
            let ct = match resp.bytes().await {
                Ok(b) => b.to_vec(),
                Err(_) => {
                    let _ = tx.send(AsyncResult::EncryptedAttachmentOpened {
                        e2ee_gen,
                        path: None,
                        saved_only: !allow_direct_open,
                        error: Some(w_err),
                    });
                    return;
                }
            };
            let decrypted = tokio::task::spawn_blocking(move || {
                use std::io::Write;
                let plain = rooftop_crypto::attachment::decrypt_attachment(
                    &ct,
                    &desc.key_b64,
                    &desc.iv_b64,
                    &desc.sha256_hex,
                )
                .ok()?;
                if !allow_direct_open {
                    // Non-allowlisted or potentially executable file: save inertly to Downloads and NEVER auto-open!
                    let dl_dir = dirs::download_dir().or_else(dirs::home_dir)?;
                    return crate::os_shell::save_bytes_unique_in_dir(&dl_dir, &safe_name, &plain).ok();
                }
                let private_dir = private_dir?;
                let rnd = rooftop_crypto::vault::generate_amk().ok()?;
                let nhex: String = rnd[..6].iter().map(|b| format!("{b:02x}")).collect();
                let out_path: PathBuf = private_dir.join(format!("{fid_hash}-{nhex}-{safe_name}"));
                if out_path.parent() != Some(private_dir.as_path()) {
                    return None;
                }
                let mut oo = std::fs::OpenOptions::new();
                oo.write(true).create_new(true);
                #[cfg(unix)]
                {
                    use std::os::unix::fs::OpenOptionsExt;
                    oo.mode(0o600);
                }
                let mut f = oo.open(&out_path).ok()?;
                if f.write_all(&plain).is_err() {
                    drop(f);
                    let _ = std::fs::remove_file(&out_path);
                    return None;
                }
                drop(f);
                crate::os_shell::mark_internet_origin(&out_path);
                Some(out_path)
            })
            .await
            .ok()
            .flatten();
            match decrypted {
                Some(path) => {
                    let _ = tx.send(AsyncResult::EncryptedAttachmentOpened {
                        e2ee_gen,
                        path: Some(path),
                        saved_only: !allow_direct_open,
                        error: None,
                    });
                }
                None => {
                    let _ = tx.send(AsyncResult::EncryptedAttachmentOpened {
                        e2ee_gen,
                        path: None,
                        saved_only: !allow_direct_open,
                        error: Some(w_err),
                    });
                }
            }
        });
    }

    pub(in crate::ui) fn on_encrypted_attachment_opened(
        &mut self,
        e2ee_gen: u64,
        path: Option<PathBuf>,
        saved_only: bool,
        error: Option<String>,
    ) {
        if e2ee_gen != self.e2ee_gen {
            if !saved_only {
                if let Some(p) = path {
                    let _ = std::fs::remove_file(&p);
                }
            }
            return;
        }
        if let Some(p) = path {
            if saved_only {
                let w = Words::new(self.store.lang);
                self.push_toast(w.t(
                    "Fichier déchiffré enregistré dans Téléchargements (non exécuté automatiquement).",
                    "Decrypted file saved to Downloads (not auto-executed).",
                ));
                return;
            }
            if let Some(s) = p.to_str() {
                crate::os_shell::open_local_path(s);
            }
            if self.e2ee_temp_files.len() >= 64 {
                if let Some(old) = self.e2ee_temp_files.first().cloned() {
                    let _ = std::fs::remove_file(&old);
                    self.e2ee_temp_files.remove(0);
                }
            }
            self.e2ee_temp_files.push(p);
        } else if let Some(err) = error {
            self.push_toast(err);
        }
    }

    // ---- Vault & Safety Code UI actions ----

    pub fn toggle_reveal_recovery_key(&mut self, cx: &mut Context<Self>) {
        if self.e2ee_recovery_reveal {
            self.e2ee_recovery_reveal = false;
            cx.notify();
            return;
        }
        let w = Words::new(self.store.lang);
        let Some(mgr) = self.home_e2ee.as_mut() else {
            self.push_toast(w.t("Coffre E2EE indisponible.", "E2EE vault unavailable."));
            return;
        };
        match mgr.ensure_recovery_key() {
            Ok((key, maybe_op)) => {
                if let Some(op) = maybe_op {
                    self.send_home_e2ee_ops(vec![op]);
                }
                if !key.is_empty() && self.e2ee_recovery_key_string().is_some() {
                    self.e2ee_recovery_reveal = true;
                } else {
                    self.push_toast(w.t(
                        "Clé de récupération indisponible localement.",
                        "Recovery key is unavailable locally.",
                    ));
                }
            }
            Err(_) => {
                self.push_toast(w.t(
                    "Impossible de générer la clé de récupération.",
                    "Could not generate recovery key.",
                ));
            }
        }
        cx.notify();
    }

    pub fn copy_recovery_key(&mut self, cx: &mut Context<Self>) {
        let w = Words::new(self.store.lang);
        let Some(mgr) = self.home_e2ee.as_mut() else {
            return;
        };
        match mgr.ensure_recovery_key() {
            Ok((key, maybe_op)) => {
                if let Some(op) = maybe_op {
                    self.send_home_e2ee_ops(vec![op]);
                }
                cx.write_to_clipboard(gpui::ClipboardItem::new_string(key));
                self.push_toast(w.t(
                    "Clé de récupération copiée — garde-la hors ligne !",
                    "Recovery key copied — store it safely offline!",
                ));
            }
            Err(_) => {
                self.push_toast(w.t(
                    "Impossible de copier la clé de récupération.",
                    "Could not copy recovery key.",
                ));
            }
        }
        cx.notify();
    }

    pub fn submit_recovery_key_unlock(&mut self, cx: &mut Context<Self>) {
        let w = Words::new(self.store.lang);
        let raw = self
            .e2ee_recovery_input
            .read(cx)
            .as_str()
            .trim()
            .to_string();
        if raw.is_empty() {
            self.push_toast(w.t(
                "Colle ta clé de récupération (55 caractères).",
                "Paste your 55-character recovery key.",
            ));
            return;
        }
        let Some(mgr) = self.home_e2ee.as_mut() else {
            return;
        };
        let result = mgr.unlock_with_recovery_key(&raw);
        // Always clear the pasted recovery secret from the text field after attempt (success or failure).
        self.e2ee_recovery_input.update(cx, |s, cx| {
            s.emplace("", cx);
            s.move_to(0, cx);
        });
        match result {
            Ok(()) => {
                self.redecrypt_all_dm_notes();
                self.push_toast(w.t(
                    "Coffre E2EE déverrouillé : historique synchronisé.",
                    "E2EE vault unlocked: message history synced.",
                ));
            }
            Err(_) => {
                self.push_toast(w.t(
                    "Clé de récupération invalide (vérifie la saisie).",
                    "Invalid recovery key (check for typos).",
                ));
            }
        }
        cx.notify();
    }

    pub fn retry_home_e2ee_vault_sync(&mut self, cx: &mut Context<Self>) {
        if let Some(mgr) = self.home_e2ee.as_mut() {
            if let Some(op) = mgr.retry_vault_init() {
                self.send_home_e2ee_ops(vec![op]);
            }
        }
        cx.notify();
    }

    pub fn reset_home_e2ee_vault(&mut self, cx: &mut Context<Self>) {
        let w = Words::new(self.store.lang);
        let Some(mgr) = self.home_e2ee.as_mut() else {
            self.confirm_reset_e2ee_vault = false;
            self.push_toast(w.t("Coffre E2EE indisponible.", "E2EE vault unavailable."));
            cx.notify();
            return;
        };
        match mgr.reset_vault() {
            Ok((_key, maybe_op)) => {
                if let Some(op) = maybe_op {
                    self.send_home_e2ee_ops(vec![op]);
                }
                self.confirm_reset_e2ee_vault = false;
                self.e2ee_recovery_reveal = true;
                self.push_toast(w.t(
                    "Nouveau coffre E2EE créé : note ta nouvelle clé de récupération.",
                    "New E2EE vault created: save your new recovery key.",
                ));
            }
            Err(_) => {
                self.confirm_reset_e2ee_vault = false;
                self.push_toast(w.t(
                    "Impossible de réinitialiser le coffre E2EE.",
                    "Could not reset the E2EE vault.",
                ));
            }
        }
        cx.notify();
    }

    pub fn copy_e2ee_safety_code(&mut self, code: &str, cx: &mut Context<Self>) {
        let w = Words::new(self.store.lang);
        cx.write_to_clipboard(gpui::ClipboardItem::new_string(code.to_string()));
        self.push_toast(w.t(
            "Code de sécurité post-quantique copié.",
            "Post-quantum safety code copied.",
        ));
        cx.notify();
    }
}
