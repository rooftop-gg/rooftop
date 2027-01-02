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
    pub fn can_accept_chat_drop(&self, at: &At) -> bool {
        self.active_modal.is_none() && !self.chat_focus_blocked() && self.thread_key_at(at).is_some()
    }

    /// Files are being dragged over the window, and let go now they would join what is written there.
    pub fn is_file_drag_active(&self, at: &At, cx: &Context<Self>) -> bool {
        self.file_drag_at == *at
            && self.can_accept_chat_drop(at)
            && (self.file_drag_over
                || cx
                    .active_drag()
                    .is_some_and(|d| d.value.is::<gpui::ExternalPaths>()))
    }

    pub fn has_staged_files(&self, at: &At) -> bool {
        self.writing_at(at).is_some_and(|wr| !wr.staged_files.is_empty() && wr.staged_for == self.thread_key_at(at))
    }

    pub fn remove_staged_file(&mut self, at: &At, id: u64, cx: &mut Context<Self>) {
        let Some(wr) = self.writing_at_mut(at) else { return };
        wr.staged_files.retain(|f| f.id != id);
        if wr.staged_open == Some(id) {
            wr.staged_open = None;
        }
        if wr.staged_files.is_empty() {
            wr.staged_for = None;
        }
        self.auto_focus_chat = Some(at.clone());
        cx.notify();
    }

    pub fn clear_staged_files(&mut self, at: &At, cx: &mut Context<Self>) {
        let Some(wr) = self.writing_at_mut(at) else { return };
        wr.clear_staged();
        self.auto_focus_chat = Some(at.clone());
        cx.notify();
    }

    /// One more file with what is written there; those left from another thread go.
    pub(in crate::ui) fn stage_file(&mut self, at: &At, file: StagedAttachment) {
        let key = self.thread_key_at(at);
        let Some(wr) = self.writing_at_mut(at) else { return };
        if wr.staged_for != key {
            wr.staged_files.clear();
            wr.staged_for = key;
        }
        wr.staged_files.push(file);
    }

    pub fn toggle_staged_spoiler(&mut self, at: &At, id: u64, cx: &mut Context<Self>) {
        let Some(wr) = self.writing_at_mut(at) else { return };
        if let Some(item) = wr.staged_files.iter_mut().find(|f| f.id == id) {
            item.spoiler = !item.spoiler;
            cx.notify();
        }
    }

    pub fn toggle_staged_hd(&mut self, at: &At, id: u64, cx: &mut Context<Self>) {
        let Some(wr) = self.writing_at_mut(at) else { return };
        if let Some(item) = wr.staged_files.iter_mut().find(|f| f.id == id && f.can_toggle_hd()) {
            item.hd = !item.hd;
            cx.notify();
        }
    }

    pub fn toggle_all_staged_hd(&mut self, at: &At, cx: &mut Context<Self>) {
        let Some(wr) = self.writing_at_mut(at) else { return };
        let next = !wr.staged_files.iter().filter(|f| f.can_toggle_hd()).all(|f| f.hd);
        for item in wr.staged_files.iter_mut().filter(|f| f.can_toggle_hd()) {
            item.hd = next;
        }
        cx.notify();
    }

    /// The panel of one of the files written there, opened or closed.
    pub fn toggle_editing_staged(&mut self, at: &At, id: u64, cx: &mut Context<Self>) {
        let Some(wr) = self.writing_at_mut(at) else { return };
        wr.staged_open = if wr.staged_open == Some(id) { None } else { Some(id) };
        cx.notify();
    }

    /// Each file about to be sent has its own field for its description, over the composer; the field of a file that
    /// left goes with it. Before each paint: however the files came or went.
    pub(in crate::ui) fn sync_alt_inputs(&mut self, cx: &mut Context<Self>) {
        for wr in self.writings_mut() {
            wr.alt_inputs.retain(|id, _| wr.staged_files.iter().any(|f| f.id == *id));
            for file in &wr.staged_files {
                let id = file.id;
                if wr.alt_inputs.contains_key(&id) {
                    continue;
                }
                let input = cx.new(|cx| EditableTextState::new(StringStorage::default(), cx));
                let alt = file.alt.clone().unwrap_or_default();
                input.update(cx, |s, cx| s.emplace(&alt, cx));
                // By the file's own number, wherever it is by then: its bubble may have grown into Messages.
                cx.subscribe(&input, move |this, input, _: &TextChanged, cx| {
                    let alt = crate::protocol::clean_file_alt(input.read(cx).as_str());
                    let mut files = this.writings_mut().flat_map(|wr| wr.staged_files.iter_mut());
                    if let Some(file) = files.find(|f| f.id == id) {
                        file.alt = alt;
                    }
                    cx.notify();
                })
                .detach();
                wr.alt_inputs.insert(id, input);
            }
        }
    }

    /// Whether one is writing a file's description there.
    pub(in crate::ui) fn describing_a_file(&self, at: &At, window: &Window, cx: &App) -> bool {
        self.writing_at(at)
            .is_some_and(|wr| wr.alt_inputs.values().any(|input| input.focus_handle(cx).is_focused(window)))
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

    /// How many more files the message being written there can take; says so when it is full.
    fn staged_slots(&mut self, at: &At, cx: &mut Context<Self>) -> Option<usize> {
        let existing = if self.has_staged_files(at) { self.writing_at(at)?.staged_files.len() } else { 0 };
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

    pub fn stage_paths_for_chat(&mut self, at: &At, paths: Vec<std::path::PathBuf>, cx: &mut Context<Self>) {
        self.stage_paths_for_chat_with_spoiler(at, paths, false, cx);
    }

    pub fn stage_paths_for_chat_with_spoiler(
        &mut self,
        at: &At,
        paths: Vec<std::path::PathBuf>,
        force_spoiler: bool,
        cx: &mut Context<Self>,
    ) {
        if paths.is_empty() {
            return;
        }
        let w = Words::new(self.store.lang);
        if !self.can_accept_chat_drop(at) {
            if matches!(self.view_at(at), ActiveView::Room { .. }) {
                self.push_toast(w.t(
                    "Ce salon est en lecture seule.",
                    "This room is read-only.",
                ));
                cx.notify();
            }
            return;
        }
        let Some(target_key) = self.thread_key_at(at) else {
            return;
        };
        let Some(slots) = self.staged_slots(at, cx) else {
            return;
        };
        let start_id = self.alloc_staged_ids(paths.len());
        let max_upload_bytes = self.active_upload_limit_bytes(at);
        let adding = self.files_adding(target_key, start_id);
        tokio::runtime::Handle::current().spawn_blocking(move || {
            let mut batch = prepare_staged_attachments_from_paths_with_limit(&paths, start_id, slots, max_upload_bytes);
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
        at: &At,
        bytes: Vec<u8>,
        name: String,
        mime: &'static str,
        cx: &mut Context<Self>,
    ) {
        let w = Words::new(self.store.lang);
        if !self.can_accept_chat_drop(at) {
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
        let Some(target_key) = self.thread_key_at(at) else {
            return;
        };
        if self.staged_slots(at, cx).is_none() {
            return;
        }
        let id = self.alloc_staged_ids(1);
        let lang = self.store.lang;
        let adding = self.files_adding(target_key, id);
        tokio::runtime::Handle::current().spawn_blocking(move || {
            // Beside the lighter one: a whole screenshot takes 0.2 s to write as a PNG, and few are sent in HD.
            let original = (bytes.len() > 600_000 && bytes.len() <= 25 * 1024 * 1024).then(|| {
                let (raw, name) = (bytes.clone(), name.clone());
                std::thread::spawn(move || crate::assets::original_for_upload(raw, &name))
            });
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
            let original = original
                .and_then(|making| making.join().ok().flatten())
                .filter(|(original, ..)| original.len() as u64 > size);
            let orig_size = original.as_ref().map_or(size, |(original, ..)| original.len() as u64);
            let (orig_bytes, orig_name, orig_mime) =
                original.map_or((None, None, None), |(original, name, mime)| (Some(Arc::new(original)), Some(name), Some(mime)));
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
                orig_bytes,
                orig_name,
                orig_mime,
                orig_size,
            };
            adding.done(StagedBatch { items: vec![item], ..Default::default() });
        });
    }

    pub fn handle_chat_paste(&mut self, at: &At, window: &mut Window, cx: &mut Context<Self>) {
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
                        self.stage_pasted_image(at, img.bytes.clone(), fname, mime, cx);
                        cx.notify();
                        return;
                    }
                    ClipboardEntry::ExternalPaths(ext_paths) => {
                        let paths = ext_paths.paths().to_vec();
                        if !paths.is_empty() {
                            self.stage_paths_for_chat(at, paths, cx);
                            cx.notify();
                            return;
                        }
                    }
                    ClipboardEntry::String(s) => {
                        let paths = parse_clipboard_file_paths(s.text());
                        if !paths.is_empty() {
                            self.stage_paths_for_chat(at, paths, cx);
                            cx.notify();
                            return;
                        }
                    }
                }
            }
        }
        // The tests have a clipboard of their own: never the one of whoever runs them.
        let html = if cfg!(test) { None } else { crate::os_shell::read_clipboard_html() };
        if let Some(md) = html
            .and_then(|html| crate::format::html_to_markdown(&html))
            .filter(|md| !md.is_empty())
        {
            self.paste_words(at, &md, window, cx);
            return;
        }
        if let Some(raw) = cx.read_from_clipboard().and_then(|item| item.text()) {
            let clean = sanitize_pasted_chat_text(&raw);
            self.paste_words(at, &clean, window, cx);
            return;
        }
        window.dispatch_action(Box::new(edit_actions::Paste), cx);
    }

    fn paste_words(&mut self, at: &At, words: &str, window: &mut Window, cx: &mut Context<Self>) {
        let Some(input) = self.writing_at(at).map(|wr| wr.input.clone()) else { return };
        input.update(cx, |s, cx| {
            gpui::EntityInputHandler::replace_text_in_range(s, None, words, window, cx);
        });
        if !input.focus_handle(cx).is_focused(window) {
            window.focus(&input.focus_handle(cx), cx);
        }
        cx.notify();
    }

    /// Where files let go at this point of the window go: the bubble under it, else the room or the conversation shown.
    pub(in crate::ui) fn at_under(&self, point: gpui::Point<gpui::Pixels>) -> At {
        self.dm_dock
            .open
            .iter()
            .find(|id| self.dock_writing.get(*id).and_then(|wr| wr.window_rect.get()).is_some_and(|b| b.contains(&point)))
            .map_or(At::Main, |id| At::Dock(id.clone()))
    }

    pub fn handle_chat_file_drop(&mut self, at: &At, paths: &[std::path::PathBuf], force_spoiler: bool, cx: &mut Context<Self>) {
        self.file_drag_over = false;
        self.file_drag_count = 0;
        self.stage_paths_for_chat_with_spoiler(at, paths.to_vec(), force_spoiler, cx);
        cx.notify();
    }

    pub fn attach_file_to_chat(&mut self, at: &At, cx: &mut Context<Self>) {
        let w = Words::new(self.store.lang);
        if !self.can_accept_chat_drop(at) {
            return;
        }
        let token_ok = match self.view_at(at) {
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
        let Some(target_key) = self.thread_key_at(at) else {
            return;
        };
        let Some(slots) = self.staged_slots(at, cx) else {
            return;
        };
        let start_id = self.alloc_staged_ids(MAX_STAGED_FILES);
        let max_upload_bytes = self.active_upload_limit_bytes(at);
        let tx = self.account_tx();
        std::thread::spawn(move || {
            let paths = os_shell::pick_attachment_files();
            if paths.is_empty() {
                return;
            }
            let _ = tx.send(AsyncResult::FilesPicked { target_key: target_key.clone(), ticket: start_id });
            let adding = FilesAdding { tx, target_key, ticket: start_id, batch: StagedBatch::default() };
            adding.done(prepare_staged_attachments_from_paths_with_limit(&paths, start_id, slots, max_upload_bytes));
        });
    }

    pub(crate) fn active_upload_limit_bytes(&self, at: &At) -> u64 {
        match self.view_at(at) {
            ActiveView::Room { channel_id, .. } => {
                let base = self
                    .server_info
                    .as_ref()
                    .and_then(|i| i.upload_max_bytes)
                    .filter(|&b| b > 0)
                    .unwrap_or(MAX_UPLOAD_BYTES);
                let encrypted = self.channels.iter().any(|c| c.id == channel_id && c.encrypted == Some(true));
                if encrypted { base.min(MAX_STANDARD_UPLOAD_BYTES) } else { base }
            }
            ActiveView::Dm { with } => {
                let encrypted = self.is_dm_e2ee_enabled(&with);
                if encrypted { MAX_STANDARD_UPLOAD_BYTES } else { MAX_UPLOAD_BYTES }
            }
            _ => MAX_UPLOAD_BYTES,
        }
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
