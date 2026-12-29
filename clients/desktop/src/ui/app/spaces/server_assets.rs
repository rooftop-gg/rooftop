//! A server's custom emoji and sounds.
use crate::ui::*;

impl RooftopApp {
    pub fn upload_custom_emoji(&mut self, cx: &mut Context<Self>) {
        let w = Words::new(self.store.lang);
        if !self.place_caps().manage_emojis {
            return;
        }
        if self.custom_emojis.len() >= CUSTOM_EMOJIS_MAX {
            self.push_toast(w.t(
                "Limite de 50 emojis atteinte sur ce serveur.",
                "50 custom emojis limit reached on this server.",
            ));
            cx.notify();
            return;
        }
        let Some(token) = self.server_upload_token.clone() else {
            self.push_toast(w.t(
                "Upload indisponible sur ce serveur.",
                "Upload unavailable on this server.",
            ));
            cx.notify();
            return;
        };
        let typed_name = self.emoji_name_input.read(cx).as_str().to_string();
        let lang = self.store.lang;
        let base = self.active_server_url.clone();
        let http = self.http.clone();
        let tx = self.account_tx();
        let rt_handle = tokio::runtime::Handle::current();
        self.emoji_name_input.update(cx, |s, cx| s.emplace("", cx));
        std::thread::spawn(move || {
            let Some(path) = os_shell::pick_image_file() else {
                return;
            };
            let Ok(bytes) = std::fs::read(&path) else {
                return;
            };
            let fname = path
                .file_name()
                .map(|s| s.to_string_lossy().to_string())
                .unwrap_or_else(|| "emoji.png".into());
            let stem = path
                .file_stem()
                .map(|s| s.to_string_lossy().to_string())
                .unwrap_or_else(|| "emoji".into());
            let raw_name = if typed_name.trim().is_empty() {
                stem.chars()
                    .map(|c| {
                        if c.is_ascii_alphanumeric() || c == '_' {
                            c.to_ascii_lowercase()
                        } else {
                            '_'
                        }
                    })
                    .collect::<String>()
            } else {
                typed_name
            };
            let Some(clean_name) = clean_custom_emoji_name(&raw_name) else {
                let w = Words::new(lang);
                let _ = tx.send(AsyncResult::Toast(
                    w.t(
                        "Nom d'emoji invalide (2 à 32 caractères : a-z, 0-9, _).",
                        "Invalid emoji name (2 to 32 chars: a-z, 0-9, _).",
                    )
                    .to_string(),
                ));
                return;
            };
            let mime = os_shell::guess_mime(&fname);
            let (bytes, fname, mime) = if mime == "image/gif" {
                (bytes, fname, mime.to_string())
            } else {
                match crate::assets::normalize_image_for_upload(bytes, fname, mime) {
                    Ok(norm) => (norm.0, norm.1, norm.2.to_string()),
                    Err(_) => {
                        let w = Words::new(lang);
                        let _ = tx.send(AsyncResult::Toast(
                            w.t(
                                "Format d'image non pris en charge.",
                                "Unsupported image format.",
                            )
                            .to_string(),
                        ));
                        return;
                    }
                }
            };
            rt_handle.spawn(async move {
                let w = Words::new(lang);
                match http
                    .upload_file(&base, false, &token, bytes, &fname, &mime, 128, 128)
                    .await
                {
                    Ok(fref) => {
                        let _ = tx.send(AsyncResult::ServerFileReady {
                            server_base: base,
                            done: format!(":{clean_name}: {}", w.t("ajouté", "added")),
                            msg: Box::new(ClientMessage::Emoji {
                                op: "add".into(),
                                name: Some(clean_name),
                                file_id: Some(fref.id),
                                id: None,
                            }),
                        });
                    }
                    Err(e) => {
                        let raw = format!("{e:#}");
                        let _ = tx.send(AsyncResult::Toast(
                            friendly_upload_error(&raw, w).to_string(),
                        ));
                    }
                }
            });
        });
    }

    pub fn delete_custom_emoji(&mut self, id: String, cx: &mut Context<Self>) {
        if !self.place_caps().manage_emojis {
            return;
        }
        self.send_server_raw(ClientMessage::Emoji {
            op: "delete".into(),
            name: None,
            file_id: None,
            id: Some(id),
        });
        cx.notify();
    }

    pub fn upload_custom_sound(&mut self) {
        let w = Words::new(self.store.lang);
        let Some(token) = self.home_upload_token.clone() else {
            self.push_toast(w.t(
                "Connecte-toi à ton compte pour ajouter des sons perso.",
                "Sign in to your account to add custom sounds.",
            ));
            return;
        };
        if self.custom_sounds.len() >= SOUNDS_MAX {
            self.push_toast(match self.store.lang {
                Lang::Fr => format!(
                    "Limite atteinte ({SOUNDS_MAX} sons perso max) : retire un son pour en ajouter un autre."
                ),
                Lang::En => format!(
                    "Limit reached ({SOUNDS_MAX} custom sounds max): remove one to add another."
                ),
            });
            return;
        }
        let http = self.http.clone();
        let base = self.http.front_url.clone();
        let tx = self.account_tx();
        let lang = self.store.lang;
        let rt_handle = tokio::runtime::Handle::current();
        std::thread::spawn(move || {
            let Some(path) = os_shell::pick_sound_file() else {
                return;
            };
            let w = Words::new(lang);
            let Ok(bytes) = std::fs::read(&path) else {
                let _ = tx.send(AsyncResult::Toast(
                    w.t(
                        "Impossible de lire ce fichier audio.",
                        "Could not read this audio file.",
                    )
                    .to_string(),
                ));
                return;
            };
            if bytes.len() > 25 * 1024 * 1024 {
                let _ = tx.send(AsyncResult::Toast(
                    w.t(
                        "Fichier trop volumineux (25 Mo max).",
                        "File too large (25 MB max).",
                    )
                    .to_string(),
                ));
                return;
            }
            let ext = path
                .extension()
                .map(|s| s.to_string_lossy().to_ascii_lowercase())
                .unwrap_or_default();
            let raw_title = path
                .file_stem()
                .map(|s| s.to_string_lossy().to_string())
                .unwrap_or_else(|| "Mon son".into());
            let title: String = raw_title
                .replace(['_', '-'], " ")
                .split_whitespace()
                .collect::<Vec<_>>()
                .join(" ")
                .chars()
                .take(24)
                .collect();
            let title = if title.is_empty() {
                w.t("Mon son", "My sound").to_string()
            } else {
                title
            };
            let wav = match crate::sounds::encode_soundbox_wav(&bytes, &ext) {
                Ok(w_bytes) => w_bytes,
                Err(msg) => {
                    let friendly = if msg == crate::sounds::SOUND_SILENT_CODE {
                        w.t(
                            "Ce fichier est trop court ou silencieux.",
                            "This audio file is too short or silent.",
                        )
                    } else {
                        w.t(
                            "Format audio non supporté (MP3, WAV, OGG, M4A, WebM, MP4…).",
                            "Unsupported audio format (MP3, WAV, OGG, M4A, WebM, MP4…).",
                        )
                    };
                    let _ = tx.send(AsyncResult::Toast(friendly.to_string()));
                    return;
                }
            };
            rt_handle.spawn(async move {
                let w = Words::new(lang);
                match http.upload_sound(&base, &token, wav).await {
                    Ok(fref) => {
                        let _ = tx.send(AsyncResult::SoundUploaded {
                            file: fref.id,
                            name: title,
                        });
                    }
                    Err(e) => {
                        let raw = format!("{e:#}");
                        crate::diag::log(format!("upload_custom_sound error: {raw}"));
                        let low = raw.to_ascii_lowercase();
                        let msg = if low.contains("(409") || low.contains("sound_limit") {
                            match lang {
                                Lang::Fr => format!(
                                    "Limite atteinte ({SOUNDS_MAX} sons perso max) : retire un son pour en ajouter un autre."
                                ),
                                Lang::En => format!(
                                    "Limit reached ({SOUNDS_MAX} custom sounds max): remove one to add another."
                                ),
                            }
                        } else {
                            friendly_upload_error(&raw, w).to_string()
                        };
                        let _ = tx.send(AsyncResult::Toast(msg));
                    }
                }
            });
        });
    }

    pub fn remove_custom_sound(&mut self, id: &str) {
        let _ = self.home_cmd_tx.send(HomeCommand::RemoveSound(id.to_string()));
    }
}
