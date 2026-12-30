//! Files added to a message: dropped, pasted, picked, their alt text and spoiler.
use crate::ui::*;

/// Detect when a pasted clipboard string is strictly one or more existing local file paths
/// (e.g. `file://...` URIs, `x-special/gnome-copied-files`, or absolute file paths copied from
/// a file manager) so pasting uploads the file instead of dumping `/home/.../doc.pdf` as text.
pub fn parse_clipboard_file_paths(raw: &str) -> Vec<std::path::PathBuf> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return Vec::new();
    }
    let mut paths = Vec::new();
    for line in trimmed.lines() {
        let s = line.trim();
        if s.is_empty() || s.starts_with('#') {
            continue;
        }
        if paths.is_empty() && (s.eq_ignore_ascii_case("copy") || s.eq_ignore_ascii_case("cut")) {
            continue;
        }
        let unquoted = if (s.starts_with('"') && s.ends_with('"') && s.len() >= 2)
            || (s.starts_with('\'') && s.ends_with('\'') && s.len() >= 2)
        {
            &s[1..s.len() - 1]
        } else {
            s
        };
        let candidate = if unquoted.starts_with("file://") {
            match url::Url::parse(unquoted).ok().and_then(|u| u.to_file_path().ok()) {
                Some(p) => p,
                None => return Vec::new(),
            }
        } else {
            let is_abs_unix = unquoted.starts_with('/');
            let bytes = unquoted.as_bytes();
            let is_abs_win = bytes.len() >= 3
                && bytes[0].is_ascii_alphabetic()
                && bytes[1] == b':'
                && (bytes[2] == b'\\' || bytes[2] == b'/');
            if !is_abs_unix && !is_abs_win {
                return Vec::new();
            }
            std::path::PathBuf::from(unquoted)
        };
        if !candidate.is_file() {
            return Vec::new();
        }
        paths.push(candidate);
    }
    paths
}

/// Files being read for a message: whatever happens, their end is told once, and a send that waits for them leaves.
struct FilesAdding {
    tx: AccountTx,
    target_key: String,
    ticket: u64,
    batch: StagedBatch,
}

impl FilesAdding {
    fn done(mut self, batch: StagedBatch) {
        self.batch = batch;
    }
}

impl Drop for FilesAdding {
    fn drop(&mut self) {
        let (target_key, batch) = (std::mem::take(&mut self.target_key), std::mem::take(&mut self.batch));
        let _ = self.tx.send(AsyncResult::FilesStaged { target_key, ticket: self.ticket, batch });
    }
}

impl RooftopApp {
    pub fn can_accept_chat_drop(&self) -> bool {
        if self.active_modal.is_some() || self.chat_focus_blocked() {
            return false;
        }
        match &self.active_view {
            ActiveView::Dm { .. } => true,
            ActiveView::Room { channel_id, .. } => self.may_write_room(channel_id),
            _ => false,
        }
    }

    pub fn is_file_drag_active(&self, cx: &Context<Self>) -> bool {
        self.can_accept_chat_drop()
            && (self.file_drag_over
                || cx
                    .active_drag()
                    .is_some_and(|d| d.value.is::<gpui::ExternalPaths>()))
    }

    pub fn has_active_staged_files(&self) -> bool {
        !self.staged_files.is_empty() && self.staged_for == self.active_thread_draft_key()
    }

    pub fn remove_staged_file(&mut self, id: u64, cx: &mut Context<Self>) {
        self.staged_files.retain(|f| f.id != id);
        if self.editing_staged_id == Some(id) {
            self.editing_staged_id = None;
        }
        if self.staged_files.is_empty() {
            self.staged_for = None;
        }
        self.auto_focus_chat = true;
        cx.notify();
    }

    pub fn clear_staged_files(&mut self, cx: &mut Context<Self>) {
        self.staged_files.clear();
        self.staged_for = None;
        self.editing_staged_id = None;
        self.auto_focus_chat = true;
        cx.notify();
    }

    pub fn toggle_staged_spoiler(&mut self, id: u64, cx: &mut Context<Self>) {
        if let Some(item) = self.staged_files.iter_mut().find(|f| f.id == id) {
            item.spoiler = !item.spoiler;
            cx.notify();
        }
    }

    pub fn toggle_staged_hd(&mut self, id: u64, cx: &mut Context<Self>) {
        if let Some(item) = self.staged_files.iter_mut().find(|f| f.id == id) {
            if item.can_toggle_hd() {
                item.hd = !item.hd;
                cx.notify();
            }
        }
    }

    pub fn toggle_all_staged_hd(&mut self, cx: &mut Context<Self>) {
        let all_hd = self
            .staged_files
            .iter()
            .filter(|f| f.can_toggle_hd())
            .all(|f| f.hd);
        let next = !all_hd;
        for item in &mut self.staged_files {
            if item.can_toggle_hd() {
                item.hd = next;
            }
        }
        cx.notify();
    }

    pub fn toggle_editing_staged(&mut self, id: u64, cx: &mut Context<Self>) {
        self.editing_staged_id = if self.editing_staged_id == Some(id) { None } else { Some(id) };
        cx.notify();
    }

    /// Each file about to be sent has its own field for its description, over the composer; the field of a file that
    /// left goes with it. Before each paint: however the files came or went.
    pub(in crate::ui) fn sync_alt_inputs(&mut self, cx: &mut Context<Self>) {
        self.alt_inputs.retain(|id, _| self.staged_files.iter().any(|f| f.id == *id));
        let new: Vec<(u64, String)> = self
            .staged_files
            .iter()
            .filter(|f| !self.alt_inputs.contains_key(&f.id))
            .map(|f| (f.id, f.alt.clone().unwrap_or_default()))
            .collect();
        for (id, alt) in new {
            let input = cx.new(|cx| EditableTextState::new(StringStorage::default(), cx));
            input.update(cx, |s, cx| s.emplace(&alt, cx));
            cx.subscribe(&input, move |this, input, _: &TextChanged, cx| {
                let alt = crate::protocol::clean_file_alt(input.read(cx).as_str());
                if let Some(file) = this.staged_files.iter_mut().find(|f| f.id == id) {
                    file.alt = alt;
                }
                cx.notify();
            })
            .detach();
            self.alt_inputs.insert(id, input);
        }
    }

    /// Whether one is writing a file's description.
    pub(in crate::ui) fn describing_a_file(&self, window: &Window, cx: &App) -> bool {
        self.alt_inputs.values().any(|input| input.focus_handle(cx).is_focused(window))
    }

    fn files_adding(&mut self, target_key: String, ticket: u64) -> FilesAdding {
        self.files_adding.push((ticket, target_key.clone()));
        FilesAdding { tx: self.account_tx(), target_key, ticket, batch: StagedBatch::default() }
    }

    pub(in crate::ui) fn alloc_staged_ids(&mut self, count: usize) -> u64 {
        let start = self.staged_seq;
        self.staged_seq = self.staged_seq.wrapping_add(count.max(1) as u64);
        start
    }

    /// How many more files the message being written in `target_key` can take; says so when it is full.
    fn staged_slots(&mut self, target_key: &str, cx: &mut Context<Self>) -> Option<usize> {
        let existing = if self.staged_for.as_deref() == Some(target_key) {
            self.staged_files.len()
        } else {
            0
        };
        let slots = MAX_STAGED_FILES.saturating_sub(existing);
        if slots == 0 {
            let w = Words::new(self.store.lang);
            self.push_toast(w.t(
                "10 fichiers maximum par message.",
                "Up to 10 files per message.",
            ));
            cx.notify();
            return None;
        }
        Some(slots)
    }

    pub fn stage_paths_for_chat(&mut self, paths: Vec<std::path::PathBuf>, cx: &mut Context<Self>) {
        self.stage_paths_for_chat_with_spoiler(paths, false, cx);
    }

    pub fn stage_paths_for_chat_with_spoiler(
        &mut self,
        paths: Vec<std::path::PathBuf>,
        force_spoiler: bool,
        cx: &mut Context<Self>,
    ) {
        if paths.is_empty() {
            return;
        }
        let w = Words::new(self.store.lang);
        if !self.can_accept_chat_drop() {
            if matches!(self.active_view, ActiveView::Room { .. }) {
                self.push_toast(w.t(
                    "Ce salon est en lecture seule.",
                    "This room is read-only.",
                ));
                cx.notify();
            }
            return;
        }
        let Some(target_key) = self.active_thread_draft_key() else {
            return;
        };
        let Some(slots) = self.staged_slots(&target_key, cx) else {
            return;
        };
        let start_id = self.alloc_staged_ids(paths.len());
        let adding = self.files_adding(target_key, start_id);
        tokio::runtime::Handle::current().spawn_blocking(move || {
            let mut batch = prepare_staged_attachments_from_paths(&paths, start_id, slots);
            if force_spoiler {
                for item in &mut batch.items {
                    item.spoiler = true;
                }
            }
            adding.done(batch);
        });
    }

    pub fn stage_pasted_image(
        &mut self,
        bytes: Vec<u8>,
        name: String,
        mime: &'static str,
        cx: &mut Context<Self>,
    ) {
        let w = Words::new(self.store.lang);
        if !self.can_accept_chat_drop() {
            return;
        }
        if bytes.is_empty() {
            return;
        }
        // Raw clipboard screenshots on Windows arrive as uncompressed BMP (which can exceed 25 MB
        // before PNG compression). Guard against runaway allocations up front, then enforce the
        // exact 25 MB upload cap on the normalized PNG payload inside `spawn_blocking`.
        if bytes.len() as u64 > MAX_UPLOAD_BYTES.saturating_mul(4) {
            self.push_toast(w.t(
                "Image trop lourde (25 Mo max).",
                "Image too large (25 MB max).",
            ));
            cx.notify();
            return;
        }
        let Some(target_key) = self.active_thread_draft_key() else {
            return;
        };
        if self.staged_slots(&target_key, cx).is_none() {
            return;
        }
        let id = self.alloc_staged_ids(1);
        let lang = self.store.lang;
        let adding = self.files_adding(target_key, id);
        tokio::runtime::Handle::current().spawn_blocking(move || {
            let orig_len = bytes.len() as u64;
            let orig_backup = if orig_len > 600_000 && orig_len <= 25 * 1024 * 1024 && mime != "image/gif" {
                Some((Arc::new(bytes.clone()), name.clone(), mime))
            } else {
                None
            };
            let (bytes, name, mime) =
                match crate::assets::normalize_image_for_upload(bytes, name, mime) {
                    Ok(norm) => norm,
                    Err(e) => {
                        crate::diag::log(format!("clipboard image normalize failed: {e}"));
                        let w = Words::new(lang);
                        let _ = adding.tx.send(AsyncResult::Toast(
                            w.t(
                                "Format d'image non pris en charge.",
                                "Unsupported image format.",
                            )
                            .to_string(),
                        ));
                        return;
                    }
                };
            if bytes.len() as u64 > MAX_STANDARD_UPLOAD_BYTES {
                adding.done(StagedBatch { skipped_too_big: 1, ..Default::default() });
                return;
            }
            let (thumb, width, height) =
                match crate::assets::decode_thumbnail_to_render_image(&bytes) {
                    Some((im, w, h)) => (Some(im), w, h),
                    None => (None, 0, 0),
                };
            let size = bytes.len() as u64;
            let spoiler = crate::protocol::is_spoiler_filename(&name);
            let keep_orig = orig_backup.filter(|(b, _, _)| (b.len() as u64) > size);
            let item = StagedAttachment {
                id,
                name,
                mime,
                bytes: Arc::new(bytes),
                disk_path: None,
                size,
                is_image: true,
                is_video: false,
                thumb,
                width,
                height,
                duration_sec: None,
                spoiler,
                alt: None,
                hd: false,
                orig_bytes: keep_orig.as_ref().map(|(b, _, _)| b.clone()),
                orig_name: keep_orig.as_ref().map(|(_, n, _)| n.clone()),
                orig_mime: keep_orig.as_ref().map(|(_, _, m)| *m),
                orig_size: orig_len,
            };
            adding.done(StagedBatch { items: vec![item], ..Default::default() });
        });
    }

    pub fn handle_chat_paste(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        if let Some(item) = cx.read_from_clipboard() {
            for entry in item.entries() {
                match entry {
                    ClipboardEntry::Image(img) => {
                        // Windows screenshots arrive as ImageFormat::Bmp and macOS can deliver
                        // ImageFormat::Tiff; `stage_pasted_image` inspects magic bytes and
                        // transcodes non-PNG/JPEG/GIF/WebP payloads to PNG before staging.
                        let (ext, mime) = match img.format {
                            ImageFormat::Jpeg => ("jpg", "image/jpeg"),
                            ImageFormat::Webp => ("webp", "image/webp"),
                            ImageFormat::Gif => ("gif", "image/gif"),
                            _ => ("png", "image/png"),
                        };
                        let fname = format!("clipboard.{ext}");
                        self.stage_pasted_image(img.bytes.clone(), fname, mime, cx);
                        cx.notify();
                        return;
                    }
                    ClipboardEntry::ExternalPaths(ext_paths) => {
                        let paths = ext_paths.paths().to_vec();
                        if !paths.is_empty() {
                            self.stage_paths_for_chat(paths, cx);
                            cx.notify();
                            return;
                        }
                    }
                    ClipboardEntry::String(s) => {
                        let paths = parse_clipboard_file_paths(s.text());
                        if !paths.is_empty() {
                            self.stage_paths_for_chat(paths, cx);
                            cx.notify();
                            return;
                        }
                    }
                }
            }
        }
        if let Some(md) = crate::os_shell::read_clipboard_html()
            .and_then(|html| crate::format::html_to_markdown(&html))
            .filter(|md| !md.is_empty())
        {
            self.chat_input.update(cx, |s, cx| {
                gpui::EntityInputHandler::replace_text_in_range(s, None, &md, window, cx);
            });
            if !self.chat_input.focus_handle(cx).is_focused(window) {
                window.focus(&self.chat_input.focus_handle(cx), cx);
            }
            cx.notify();
            return;
        }
        if let Some(raw) = cx.read_from_clipboard().and_then(|item| item.text()) {
            let clean = sanitize_pasted_chat_text(&raw);
            self.chat_input.update(cx, |s, cx| {
                gpui::EntityInputHandler::replace_text_in_range(s, None, &clean, window, cx);
            });
            if !self.chat_input.focus_handle(cx).is_focused(window) {
                window.focus(&self.chat_input.focus_handle(cx), cx);
            }
            cx.notify();
            return;
        }
        window.dispatch_action(Box::new(edit_actions::Paste), cx);
    }

    pub fn handle_chat_file_drop_with_spoiler(
        &mut self,
        paths: &[std::path::PathBuf],
        force_spoiler: bool,
        cx: &mut Context<Self>,
    ) {
        self.file_drag_over = false;
        self.file_drag_count = 0;
        self.stage_paths_for_chat_with_spoiler(paths.to_vec(), force_spoiler, cx);
        cx.notify();
    }

    pub fn attach_file_to_chat(&mut self, cx: &mut Context<Self>) {
        let w = Words::new(self.store.lang);
        if !self.can_accept_chat_drop() {
            return;
        }
        let token_ok = match &self.active_view {
            ActiveView::Room { .. } => self.server_upload_token.is_some(),
            ActiveView::Dm { .. } => self.home_upload_token.is_some(),
            _ => false,
        };
        if !token_ok {
            self.push_toast(w.t(
                "Upload indisponible sur cette session.",
                "Uploads unavailable on this session.",
            ));
            cx.notify();
            return;
        }
        let Some(target_key) = self.active_thread_draft_key() else {
            return;
        };
        let Some(slots) = self.staged_slots(&target_key, cx) else {
            return;
        };
        let start_id = self.alloc_staged_ids(MAX_STAGED_FILES);
        let tx = self.account_tx();
        std::thread::spawn(move || {
            let paths = os_shell::pick_attachment_files();
            if paths.is_empty() {
                return;
            }
            let _ = tx.send(AsyncResult::FilesPicked { target_key: target_key.clone(), ticket: start_id });
            let adding = FilesAdding { tx, target_key, ticket: start_id, batch: StagedBatch::default() };
            adding.done(prepare_staged_attachments_from_paths(&paths, start_id, slots));
        });
    }
}

/// Normalize pasted chat text line endings and drop trailing newlines so copying a sentence
/// from a browser or translator never leaves a hidden trailing line break before an emoji.
pub(crate) fn sanitize_pasted_chat_text(raw: &str) -> String {
    raw.replace("\r\n", "\n")
        .replace('\r', "\n")
        .trim_end_matches('\n')
        .to_string()
}

#[cfg(test)]
mod attachment_paste_tests {
    use super::*;

    #[test]
    fn sanitize_pasted_chat_text_trims_trailing_newlines_and_keeps_internal_breaks() {
        assert_eq!(
            sanitize_pasted_chat_text("Una vez más, tengo una sonrisa.\r\n"),
            "Una vez más, tengo una sonrisa."
        );
        assert_eq!(
            sanitize_pasted_chat_text("Ligne 1\r\nLigne 2\n\n"),
            "Ligne 1\nLigne 2"
        );
        assert_eq!(sanitize_pasted_chat_text("Bonjour "), "Bonjour ");
    }

    #[test]
    fn detects_existing_file_paths_and_ignores_regular_text() {
        let dir = std::env::temp_dir().join(format!("rooftop-paste-test-{}", std::process::id()));
        let _ = std::fs::create_dir_all(&dir);
        let f1 = dir.join("doc with spaces.pdf");
        std::fs::write(&f1, b"%PDF-1.4\n").unwrap();

        let p1 = parse_clipboard_file_paths(&f1.to_string_lossy());
        assert_eq!(p1, vec![f1.clone()]);

        let quoted = format!("\"{}\"", f1.to_string_lossy());
        assert_eq!(parse_clipboard_file_paths(&quoted), vec![f1.clone()]);

        let uri = url::Url::from_file_path(&f1).unwrap().to_string();
        assert_eq!(parse_clipboard_file_paths(&format!("copy\n{uri}\n")), vec![f1.clone()]);

        // Regular prose, URLs, and non-existent paths must NOT be hijacked as attachments.
        assert!(parse_clipboard_file_paths("hello world").is_empty());
        assert!(parse_clipboard_file_paths("https://rooftop.gg/i/hub").is_empty());
        assert!(parse_clipboard_file_paths("/definitely/does/not/exist/file.pdf").is_empty());
        assert!(parse_clipboard_file_paths(&format!("@Castella {}", f1.to_string_lossy())).is_empty());

        let _ = std::fs::remove_dir_all(&dir);
    }
}
