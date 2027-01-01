//! The viewer: pictures, videos, PDFs and texts over the whole window. What opens it, moves it, saves from it, closes it.
use crate::ui::modals::viewer::{self as frame, pdf::Pages};
use crate::ui::*;
use crate::pdf_viewer::PdfViewerStatus;

/// A file as it arrived for the viewer.
pub enum ViewerFile {
    Text(Vec<u8>),
    Video(Arc<Vec<u8>>),
    Pdf(Arc<crate::pdf_viewer::PdfDocument>),
}

/// Reads a file whole, its encryption taken off.
async fn read_file(file: ViewFile, seal: Option<rooftop_core::e2ee::E2eeAttachmentDescriptor>, max: usize) -> Result<Vec<u8>, ViewFail> {
    if file.size.is_some_and(|n| n > max as u64) {
        return Err(ViewFail::TooLarge);
    }
    if file.sealed.is_some() && seal.is_none() {
        return Err(ViewFail::Unseal);
    }
    // What is encrypted is a little longer than the file.
    let bytes = crate::assets::fetch_remote_file_bytes(&file.url, max + 64).await.ok_or(ViewFail::Fetch)?;
    let Some(seal) = seal else { return Ok(bytes) };
    tokio::task::spawn_blocking(move || {
        rooftop_crypto::attachment::decrypt_attachment(&bytes, &seal.key_b64, &seal.iv_b64, &seal.sha256_hex)
    })
    .await
    .ok()
    .and_then(Result::ok)
    .ok_or(ViewFail::Unseal)
}

impl RooftopApp {
    /// A file of a message as the viewer reads it, or `None` when it is not read there.
    pub(in crate::ui) fn view_file(&self, is_dm: bool, f: &FileRef) -> Option<ViewFile> {
        let url = self.attachment_file_url(is_dm, &f.id);
        let seal = self.e2ee_attachments.get(&self.attachment_descriptor_key(is_dm, &f.id));
        let sealed = f.encrypted == Some(true) || seal.is_some();
        let kind = view_kind(&f.mime, f.name.as_deref())
            .or_else(|| seal.and_then(|s| view_kind(&s.mime, Some(&s.name))))?;
        Some(ViewFile {
            kind,
            url,
            name: f.name.clone().filter(|n| !n.trim().is_empty()).or_else(|| seal.map(|s| s.name.clone())),
            mime: f.mime.clone(),
            size: f.size,
            width: f.width,
            height: f.height,
            sealed: sealed.then(|| (is_dm, f.id.clone())),
        })
    }

    /// Opens the file `file_id` of a message: a picture or a video with the others of the message, a document alone.
    /// `false`: the viewer does not read this file.
    pub(in crate::ui) fn open_attachment(&mut self, is_dm: bool, msg_id: u64, files: &[FileRef], file_id: &str, cx: &mut Context<Self>) -> bool {
        let Some(file) = files.iter().find(|f| f.id == file_id).and_then(|f| self.view_file(is_dm, f)) else {
            return false;
        };
        if matches!(file.kind, ViewKind::Pdf | ViewKind::Text) {
            self.open_viewer([file].into(), 0, cx);
            return true;
        }
        let album = album_of(files.iter().filter_map(|f| {
            let hidden = f.spoiler == Some(true) && !self.shown_file_spoilers.contains(&format!("{msg_id}:{}", f.id));
            self.view_file(is_dm, f).map(|v| (v, hidden))
        }));
        let at = album.iter().position(|v| v.url == file.url);
        match at {
            Some(at) => self.open_viewer(album, at, cx),
            None => self.open_viewer([file].into(), 0, cx),
        }
        true
    }

    /// Opens one picture of the web or of the app.
    pub fn open_picture(&mut self, url: String, cx: &mut Context<Self>) {
        self.open_viewer([ViewFile::at(ViewKind::Image, url, None)].into(), 0, cx);
    }

    pub fn open_viewer(&mut self, files: Arc<[ViewFile]>, at: usize, cx: &mut Context<Self>) {
        if files.is_empty() {
            return;
        }
        self.leave_viewed_file();
        self.viewing.files = files;
        self.active_modal = Some(ModalKind::Viewer);
        self.viewer_show(at, cx);
    }

    /// The next picture or video of the message, or the one before.
    pub fn viewer_step(&mut self, by: isize, cx: &mut Context<Self>) {
        if let Some(at) = album_step(self.viewing.at, self.viewing.files.len(), by) {
            self.leave_viewed_file();
            self.viewer_show(at, cx);
        }
    }

    pub fn reset_viewer_transform(&mut self) {
        self.viewer_zoom = 1.0;
        self.viewer_pan_x = 0.0;
        self.viewer_pan_y = 0.0;
        self.viewer_drag = None;
        self.viewing.glide = 0.0;
        self.viewing.thumb_held = None;
    }

    fn viewer_show(&mut self, at: usize, cx: &mut Context<Self>) {
        self.viewing.at = at.min(self.viewing.files.len().saturating_sub(1));
        self.viewing.load_gen = self.viewing.load_gen.wrapping_add(1);
        self.reset_viewer_transform();
        self.viewer_save = None;
        cx.notify();
        let Some(file) = self.viewing.file().cloned() else { return };
        match file.kind {
            ViewKind::Image => self.fetch_viewed_picture(&file),
            ViewKind::Video if file.sealed.is_none() => {
                self.viewing.playing_url = Some(file.url);
                self.viewer_play();
            }
            ViewKind::Pdf => {
                self.pdf_viewer.begin_load(file.url.clone(), file.shown_name());
                self.load_viewed_file(file);
            }
            ViewKind::Video | ViewKind::Text => self.load_viewed_file(file),
        }
        // The one before and the one after are ready when asked for.
        for by in [-1, 1] {
            if let Some(near) = album_step(self.viewing.at, self.viewing.files.len(), by).map(|i| self.viewing.files[i].clone())
                && near.kind == ViewKind::Image
            {
                self.fetch_viewed_picture(&near);
            }
        }
    }

    pub(in crate::ui) fn fetch_viewed_picture(&self, file: &ViewFile) {
        match &file.sealed {
            Some((is_dm, id)) => self.fetch_attachment_image_flagged(*is_dm, true, id, file.url.clone(), crate::assets::PictureSize::Whole),
            None => self.fetch_remote_image(file.url.clone()),
        }
    }

    fn seal_of(&self, file: &ViewFile) -> Option<rooftop_core::e2ee::E2eeAttachmentDescriptor> {
        let (is_dm, id) = file.sealed.as_ref()?;
        self.e2ee_attachments.get(&self.attachment_descriptor_key(*is_dm, id)).cloned()
    }

    fn load_viewed_file(&mut self, file: ViewFile) {
        let (load_gen, seal, tx) = (self.viewing.load_gen, self.seal_of(&file), self.async_tx.clone());
        self.rt_handle.spawn(async move {
            let max = match file.kind {
                ViewKind::Text => MAX_TEXT_BYTES,
                ViewKind::Pdf => crate::pdf_viewer::MAX_PDF_BYTES,
                ViewKind::Image | ViewKind::Video => MAX_FILE_BYTES,
            };
            let kind = file.kind;
            let res = match read_file(file, seal, max).await {
                Ok(bytes) => match kind {
                    ViewKind::Text => Ok(ViewerFile::Text(bytes)),
                    ViewKind::Pdf => tokio::task::spawn_blocking(move || crate::pdf_viewer::open_pdf(bytes))
                        .await
                        .unwrap_or(Err(crate::pdf_viewer::PdfError::Invalid))
                        .map(ViewerFile::Pdf)
                        .map_err(ViewFail::Pdf),
                    ViewKind::Image | ViewKind::Video => Ok(ViewerFile::Video(Arc::new(bytes))),
                },
                Err(why) => Err(why),
            };
            let _ = tx.send(AsyncResult::ViewerLoaded { load_gen, res });
        });
    }

    pub(in crate::ui) fn on_viewer_loaded(&mut self, load_gen: u64, res: Result<ViewerFile, ViewFail>, cx: &mut Context<Self>) {
        if load_gen != self.viewing.load_gen || !self.viewer_open() {
            return;
        }
        match res {
            Ok(ViewerFile::Text(bytes)) => {
                let is_md = self.viewing.file().is_some_and(ViewFile::is_markdown);
                self.viewing.text = Some(ReadText::new(&bytes, is_md));
            }
            Ok(ViewerFile::Pdf(doc)) => {
                self.pdf_viewer.status = PdfViewerStatus::Ready(doc);
                self.pdf_viewer.page = 0;
            }
            Ok(ViewerFile::Video(bytes)) => {
                let mime = self.viewing.file().map(|f| f.mime.clone()).unwrap_or_default();
                let secret = rooftop_crypto::vault::generate_amk().map(|word| word.iter().map(|b| format!("{b:02x}")).collect::<String>());
                match secret.ok().and_then(|word| crate::local_file::LocalFile::lend(bytes, &mime, &word).ok()) {
                    Some(lent) => {
                        self.viewing.playing_url = Some(lent.url.clone());
                        self.viewing.lent = Some(lent);
                        self.viewer_play();
                    }
                    None => self.viewer_failed(ViewFail::Play),
                }
            }
            Err(why) => self.viewer_failed(why),
        }
        cx.notify();
    }

    /// Says on the screen why the file does not show, and tells us without naming it.
    pub(in crate::ui) fn viewer_failed(&mut self, why: ViewFail) {
        self.viewing.fail = Some(why);
        if !matches!(why, ViewFail::TooLarge | ViewFail::Pdf(crate::pdf_viewer::PdfError::Encrypted | crate::pdf_viewer::PdfError::TooLarge)) {
            let kind = self.viewing.kind();
            self.http.report_error_async("viewer", format!("{kind:?}: {why:?}"));
        }
    }

    pub fn viewer_open(&self) -> bool {
        matches!(self.active_modal, Some(ModalKind::Viewer))
    }

    pub(in crate::ui) fn viewing_kind(&self) -> Option<ViewKind> {
        if self.viewer_open() { self.viewing.kind() } else { None }
    }

    /// The address of the video on screen in the viewer.
    pub(in crate::ui) fn viewed_video(&self) -> Option<&str> {
        (self.viewing_kind() == Some(ViewKind::Video)).then_some(self.viewing.playing_url.as_deref()).flatten()
    }

    /// Plays the video of the viewer; one already playing in the chat goes on from where it is.
    pub(in crate::ui) fn viewer_play(&mut self) {
        let Some(url) = self.viewing.playing_url.clone() else { return };
        self.viewing.page = None;
        self.inline_video.set_stays_in(true);
        if !crate::inline_video::is_safe_video_url(&url) {
            self.viewer_failed(ViewFail::Play);
        } else if self.uses_webview_for_video(&url) {
            self.inline_video.stop();
            let same_url = self.inline_video_embed_url.as_deref() == Some(url.as_str());
            self.inline_video_embed_from_modal = !same_url;
            self.inline_video_embed_url = Some(url);
            self.inline_video_embed_view = Some(self.active_view.clone());
            if !same_url {
                self.inline_video_embed_rect.set(None);
            }
        } else {
            self.inline_video_embed_url = None;
            self.inline_video_embed_view = None;
            self.inline_video_embed_rect.set(None);
            let snap = self.inline_video.snapshot();
            let was_active = snap.active_url.as_deref() == Some(url.as_str()) && (snap.playing || snap.loading || snap.frame.is_some());
            self.inline_video_embed_from_modal = !was_active;
            let tx = self.async_tx.clone();
            if !self.inline_video.ensure_started(url, move || {
                let _ = tx.send(AsyncResult::RemoteImageReady { remeasure_chat: false });
            }) {
                self.inline_video_embed_from_modal = false;
                self.viewer_failed(ViewFail::Play);
            }
        }
    }

    /// Puts away what the file on screen held: its video, its PDF, its decrypted bytes.
    fn leave_viewed_file(&mut self) {
        if self.viewing.kind() == Some(ViewKind::Video) && self.viewing.playing_url.is_some() {
            let started_here = self.inline_video_embed_from_modal || self.viewing.lent.is_some();
            if self.inline_video_embed_url.is_some() {
                if started_here || !self.chat_list_can_fit_video() || self.inline_video_embed_view.as_ref() != Some(&self.active_view) {
                    self.inline_video_embed_url = None;
                    self.inline_video_embed_view = None;
                    self.inline_video_embed_rect.set(None);
                }
            } else if self.viewing.lent.is_some() {
                // Not a picture of an encrypted video stays in memory.
                self.inline_video.forget();
            } else if started_here {
                self.inline_video.stop();
            }
            self.inline_video_embed_from_modal = false;
        }
        self.inline_video.set_stays_in(false);
        self.pdf_viewer.clear();
        self.viewing.playing_url = None;
        self.viewing.lent = None;
        self.viewing.text = None;
        self.viewing.fail = None;
        self.viewing.page = None;
    }

    /// Empties the viewer. What closes a window does it, as does what changes account.
    pub(in crate::ui) fn clear_viewer(&mut self) {
        self.leave_viewed_file();
        // The chat keeps its own: the whole ones, 20 MB each, are for the viewer alone.
        for file in self.viewing.files.iter().filter(|f| f.kind == ViewKind::Image) {
            self.images.forget_whole(&file.picture_key());
        }
        self.viewing.files = Arc::default();
        self.viewing.at = 0;
        self.viewing.load_gen = self.viewing.load_gen.wrapping_add(1);
        self.reset_viewer_transform();
        self.viewer_save = None;
    }

    /// The size of the picture on screen, once it is here.
    pub(in crate::ui) fn viewed_picture_size(&self) -> Option<(f32, f32)> {
        let file = self.viewing.file().filter(|f| f.kind == ViewKind::Image)?;
        let (w, h) = self.images.natural_size(&file.picture_key())?;
        Some(((w as f32).max(1.0), (h as f32).max(1.0)))
    }

    pub(in crate::ui) fn viewed_pages(&self, zoom: f32) -> Option<Pages> {
        let PdfViewerStatus::Ready(doc) = &self.pdf_viewer.status else { return None };
        Some(Pages::new(&doc.sizes, self.viewing.window, zoom))
    }

    /// Zooms to `to`, the point `at` of the window staying where it is; the middle of the window without one.
    pub(in crate::ui) fn viewer_zoom_to(&mut self, to: f32, at: Option<(f32, f32)>, cx: &mut Context<Self>) {
        let (vp_w, vp_h) = self.viewing.window;
        let (ax, ay) = at.unwrap_or((vp_w * 0.5, vp_h * 0.5));
        let to = if to < 1.02 { 1.0 } else { to.min(frame::VIEWER_MAX_ZOOM) };
        match self.viewing.kind() {
            Some(ViewKind::Image) => {
                let Some((nw, nh)) = self.viewed_picture_size() else { return };
                (self.viewer_zoom, self.viewer_pan_x, self.viewer_pan_y) =
                    frame::viewer_zoom_at(nw, nh, vp_w, vp_h, self.viewer_zoom, self.viewer_pan_x, self.viewer_pan_y, to, ax, ay);
            }
            Some(ViewKind::Pdf) => {
                let (Some(old), Some(new)) = (self.viewed_pages(self.viewer_zoom), self.viewed_pages(to)) else { return };
                (self.viewer_pan_x, self.viewer_pan_y) = old.zoomed_to(&new, (self.viewer_pan_x, self.viewer_pan_y), (ax, ay));
                self.viewer_zoom = to;
                self.pdf_viewer.page = new.page_at(-self.viewer_pan_y);
            }
            _ => return,
        }
        if let Some(drag) = self.viewer_drag.as_mut() {
            (drag.start_x, drag.start_y, drag.orig_pan_x, drag.orig_pan_y) = (ax, ay, self.viewer_pan_x, self.viewer_pan_y);
        }
        cx.notify();
    }

    /// Moves what is on screen to `(x, y)`, its edges never coming inside the window.
    pub(in crate::ui) fn viewer_pan_to(&mut self, x: f32, y: f32, cx: &mut Context<Self>) {
        let (vp_w, vp_h) = self.viewing.window;
        match self.viewing.kind() {
            Some(ViewKind::Image) => {
                let Some((nw, nh)) = self.viewed_picture_size() else { return };
                let l = frame::compute_viewer_layout(nw, nh, vp_w, vp_h, self.viewer_zoom, x, y);
                (self.viewer_pan_x, self.viewer_pan_y) = (l.pan_x, l.pan_y);
            }
            Some(ViewKind::Pdf) => {
                let Some(pages) = self.viewed_pages(self.viewer_zoom) else { return };
                let next = pages.held((x, y));
                if next.1 != self.viewer_pan_y {
                    self.pdf_viewer.page = pages.page_at(-next.1);
                }
                (self.viewer_pan_x, self.viewer_pan_y) = next;
            }
            _ => return,
        }
        cx.notify();
    }

    /// How far a PDF or a text is scrolled, and how far it can be.
    pub(in crate::ui) fn viewer_scroll(&self) -> Option<(f32, f32)> {
        if let Some(read) = self.viewing.text.as_ref() {
            let list = read.active_list();
            return Some((-f32::from(list.scroll_px_offset_for_scrollbar().y), f32::from(list.max_offset_for_scrollbar().y)));
        }
        let pages = self.viewed_pages(self.viewer_zoom)?;
        Some((-self.viewer_pan_y, pages.max_scroll()))
    }

    pub(in crate::ui) fn viewer_scroll_to(&mut self, to: f32, cx: &mut Context<Self>) {
        self.viewing.glide = 0.0;
        match self.viewing.text.as_ref() {
            Some(read) => read.active_list().set_offset_from_scrollbar(gpui::point(px(0.), px(-to))),
            None => self.viewer_pan_to(self.viewer_pan_x, -to, cx),
        }
        cx.notify();
    }

    /// One notch of a mouse wheel over a PDF or a text: it glides there.
    pub(in crate::ui) fn viewer_glide_by(&mut self, by: f32, cx: &mut Context<Self>) {
        self.viewing.glide += by;
        self.viewing.glided_at.get_or_insert_with(Instant::now);
        cx.notify();
    }

    /// One frame of the glide; `true` while it goes on.
    pub(in crate::ui) fn viewer_glide_step(&mut self, cx: &mut Context<Self>) -> bool {
        let Some(at) = self.viewing.glided_at else { return false };
        let (left, now) = (self.viewing.glide, Instant::now());
        let part = 1.0 - (-18.0 * now.duration_since(at).as_secs_f32().clamp(0.001, 0.05)).exp();
        let by = if left.abs() < 0.5 { left } else { left * part };
        let before = self.viewer_scroll().map(|s| s.0);
        self.viewer_pan_by(0., -by, cx);
        let stuck = by.abs() >= 0.5 && self.viewer_scroll().map(|s| s.0) == before;
        self.viewing.glide = if stuck { 0.0 } else { left - by };
        self.viewing.glided_at = (self.viewing.glide != 0.0).then_some(now);
        self.viewing.glided_at.is_some()
    }

    pub(in crate::ui) fn viewer_pan_by(&mut self, dx: f32, dy: f32, cx: &mut Context<Self>) {
        if let Some(read) = self.viewing.text.as_ref() {
            read.active_list().scroll_by(px(-dy));
            cx.notify();
            return;
        }
        self.viewer_pan_to(self.viewer_pan_x + dx, self.viewer_pan_y + dy, cx);
    }

    /// Turns `by` pages; past the ends, the first or the last one.
    pub fn viewer_turn(&mut self, by: isize, cx: &mut Context<Self>) {
        if let Some(read) = self.viewing.text.as_ref() {
            let list = read.active_list();
            match by {
                isize::MIN => list.scroll_to(gpui::ListOffset { item_ix: 0, offset_in_item: px(0.) }),
                isize::MAX => list.scroll_to_end(),
                _ => list.scroll_by(list.viewport_bounds().size.height * (0.9 * by as f32)),
            }
            cx.notify();
            return;
        }
        let count = self.pdf_viewer.page_count();
        let Some(pages) = self.viewed_pages(self.viewer_zoom).filter(|_| count > 0) else { return };
        let page = (self.pdf_viewer.page as isize).saturating_add(by).clamp(0, count as isize - 1) as usize;
        self.viewer_drag = None;
        self.viewing.glide = 0.0;
        (self.viewer_pan_x, self.viewer_pan_y) = pages.held((self.viewer_pan_x, -pages.scroll_to(page)));
        self.pdf_viewer.page = page;
        cx.notify();
    }

    pub(in crate::ui) fn request_pdf_page_render(&mut self, page: usize) {
        if !self.pdf_viewer.should_render_page(page) {
            return;
        }
        let PdfViewerStatus::Ready(ref doc) = self.pdf_viewer.status else {
            return;
        };
        let doc = Arc::clone(doc);
        let req_gen = self.pdf_viewer.req_gen;
        self.pdf_viewer.rendering.insert(page);
        let tx = self.async_tx.clone();
        self.rt_handle.spawn(async move {
            let img = tokio::task::spawn_blocking(move || {
                crate::pdf_viewer::render_page(&doc, page, crate::pdf_viewer::PDF_RENDER_SCALE)
            })
            .await
            .ok()
            .flatten();
            let _ = tx.send(AsyncResult::PdfPageRendered { req_gen, page, img });
        });
    }

    /// Whether the video on screen is played by a page put over the window, which is told what to do.
    fn viewer_plays_page(&self) -> bool {
        self.viewed_video().is_some_and(|url| self.inline_video_embed_url.as_deref() == Some(url))
    }

    pub fn viewer_play_pause(&mut self, cx: &mut Context<Self>) {
        if self.viewer_plays_page() {
            self.video_page_asks.push("rtv.toggle()".into());
        } else if let Some(url) = self.viewed_video().map(str::to_string) {
            self.toggle_inline_video(url, cx);
        }
    }

    pub fn viewer_seek(&mut self, frac: f32, cx: &mut Context<Self>) {
        if self.viewer_plays_page() {
            self.video_page_asks.push(format!("rtv.seek({:.5})", frac.clamp(0., 1.)));
        } else if let Some(url) = self.viewed_video().map(str::to_string) {
            self.seek_inline_video(url, frac, cx);
        }
    }

    /// Goes `secs` seconds forward, or back.
    pub fn viewer_seek_by(&mut self, secs: i32, cx: &mut Context<Self>) {
        if self.viewer_plays_page() {
            self.video_page_asks.push(format!("rtv.step({secs})"));
            return;
        }
        let snap = self.inline_video.snapshot();
        if snap.duration_ms > 0 {
            let to = (snap.position_ms as f32 + secs as f32 * 1000.) / snap.duration_ms as f32;
            self.viewer_seek(to.clamp(0., 1.), cx);
        }
    }

    pub fn viewer_mute(&mut self, cx: &mut Context<Self>) {
        if self.viewer_plays_page() {
            self.video_page_asks.push("rtv.mute()".into());
        } else {
            self.toggle_inline_video_mute(cx);
            let vol = self.inline_video.volume();
            if (self.store.sounds.video_volume - vol).abs() > 0.005 {
                self.store.sounds.video_volume = vol;
                self.store.save();
            }
        }
    }

    pub fn viewer_set_volume(&mut self, volume: f32, cx: &mut Context<Self>) {
        let clamped = if volume.is_finite() { volume.clamp(0.0, 1.0) } else { 1.0 };
        let changed = (self.store.sounds.video_volume - clamped).abs() > 0.005;
        self.store.sounds.video_volume = clamped;
        self.inline_video.set_volume(clamped);
        if self.viewer_plays_page() {
            self.video_page_asks.push(format!("rtv.volume({clamped:.3})"));
            if let Some(crate::inline_video::PageSays::State { muted, volume: page_vol, .. }) = self.viewing.page.as_mut() {
                *page_vol = clamped;
                if clamped > 0.0 {
                    *muted = false;
                }
            }
        }
        if changed {
            self.store.save();
        }
        cx.notify();
    }

    /// What the page of the video says: its state, or a key pressed over it.
    pub(in crate::ui) fn hear_video_page(&mut self, said: Vec<String>, window: &mut Window, cx: &mut Context<Self>) {
        for says in said.iter().filter_map(|m| crate::inline_video::page_says(m)) {
            match says {
                crate::inline_video::PageSays::Ready => self.video_page_big = None,
                crate::inline_video::PageSays::Key(key) => {
                    self.viewer_key(&key, window, cx);
                }
                state => {
                    if let crate::inline_video::PageSays::State { volume, .. } = state
                        && (self.store.sounds.video_volume - volume).abs() > 0.005
                    {
                        self.store.sounds.video_volume = volume.clamp(0.0, 1.0);
                        self.inline_video.set_volume(self.store.sounds.video_volume);
                        self.store.save();
                    }
                    self.viewing.page = Some(state);
                }
            }
        }
        cx.notify();
    }

    /// What to ask of the video page now. In the viewer the app draws the controls; in the chat the page has its own.
    pub(in crate::ui) fn take_video_page_asks(&mut self) -> Vec<String> {
        if self.inline_video_embed_url.is_none() {
            self.video_page_big = None;
            self.video_page_asks.clear();
            return Vec::new();
        }
        let big = (self.viewer_plays_page(), self.video_viewer_os_fullscreen);
        let mut asks = std::mem::take(&mut self.video_page_asks);
        if self.video_page_big != Some(big) {
            self.video_page_big = Some(big);
            let vol = self.store.sounds.video_volume.clamp(0.0, 1.0);
            asks.insert(0, format!("rtv.volume({vol:.3})"));
            asks.insert(0, format!("rtv.big({},{})", big.0, big.1));
        }
        asks.into_iter().map(|ask| format!("window.rtv&&{ask}")).collect()
    }

    /// One key in the viewer. `false`: it does nothing here.
    pub(in crate::ui) fn viewer_key(&mut self, key: &str, window: &mut Window, cx: &mut Context<Self>) -> bool {
        let Some(kind) = self.viewing_kind() else { return false };
        let Some(does) = view_key(key, kind, self.viewer_zoom > 1.001, self.viewing.files.len() > 1) else { return false };
        match does {
            // The whole screen first, then the viewer.
            ViewKey::Close if self.video_viewer_os_fullscreen => self.toggle_video_viewer_os_fullscreen(window, cx),
            ViewKey::Close => self.close_active_modal(cx),
            ViewKey::Step(by) => self.viewer_step(by, cx),
            ViewKey::Page(by) => self.viewer_turn(by, cx),
            ViewKey::Pan(dx, dy) => self.viewer_pan_by(dx, dy, cx),
            ViewKey::Zoom(by) => self.viewer_zoom_to(self.viewer_zoom * by, None, cx),
            ViewKey::Rest => self.viewer_zoom_to(1.0, None, cx),
            ViewKey::PlayPause => self.viewer_play_pause(cx),
            ViewKey::Seek(secs) => self.viewer_seek_by(secs, cx),
        }
        true
    }

    /// Copies the words selected in the text on screen, or all of it.
    pub fn copy_viewed_text(&mut self, all: bool, cx: &mut Context<Self>) -> bool {
        let Some(read) = self.viewing.text.as_ref() else { return false };
        let Some(words) = (if all { Some(&*read.text) } else { read.picked_text() }).map(str::to_string) else { return false };
        cx.write_to_clipboard(gpui::ClipboardItem::new_string(words));
        self.push_toast(Words::new(self.store.lang).copied());
        if all {
            self.flash_copied("viewer-text".into(), cx);
        }
        true
    }

    /// Saves the file on screen among the downloads.
    pub fn save_viewed_file(&mut self, cx: &mut Context<Self>) {
        if matches!(self.viewer_save, Some(ViewerSaveState::Saving)) {
            return;
        }
        let Some(file) = self.viewing.file().cloned() else { return };
        self.viewer_save = Some(ViewerSaveState::Saving);
        cx.notify();
        let here = match file.kind {
            ViewKind::Image => self.images.get_remote_bytes(&file.picture_key()).map(Arc::new),
            ViewKind::Video => self.viewing.lent.as_ref().map(|l| Arc::clone(&l.bytes)),
            ViewKind::Pdf => match &self.pdf_viewer.status {
                PdfViewerStatus::Ready(doc) => Some(Arc::clone(&doc.raw)),
                _ => None,
            },
            ViewKind::Text => None,
        };
        let (seal, tx) = (self.seal_of(&file), self.async_tx.clone());
        self.rt_handle.spawn(async move {
            let (kind, url, key, name) = (file.kind, file.url.clone(), file.picture_key(), file.shown_name());
            let given = file.name.clone();
            let bytes = match here {
                Some(bytes) => Some(bytes),
                None => read_file(file, seal, MAX_FILE_BYTES).await.ok().map(Arc::new),
            };
            let res = match bytes {
                Some(raw) => tokio::task::spawn_blocking(move || match kind {
                    ViewKind::Image => os_shell::save_image_to_downloads(given.as_deref(), &url, &raw),
                    _ => os_shell::save_file_to_downloads(&name, &raw),
                })
                .await
                .unwrap_or(Err(())),
                None => Err(()),
            };
            let _ = tx.send(AsyncResult::ViewerSaved { key, kind, res });
        });
    }

    /// Says whether the file was saved: in the viewer when it is still there, else in a toast.
    pub(in crate::ui) fn on_viewer_saved(&mut self, key: String, kind: ViewKind, res: Result<std::path::PathBuf, ()>, cx: &mut Context<Self>) {
        let w = Words::new(self.store.lang);
        let still_here = self.viewer_open() && self.viewing.file().is_some_and(|f| f.picture_key() == key);
        cx.notify();
        match res {
            Ok(path) => {
                let filename = path.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_default();
                if still_here {
                    let path = path.to_string_lossy().into_owned();
                    self.viewer_save = Some(ViewerSaveState::Saved { at: Instant::now(), filename, path });
                    return;
                }
                let said = match kind {
                    ViewKind::Image => w.t("Image enregistrée", "Image saved"),
                    ViewKind::Pdf => w.t("PDF enregistré", "PDF saved"),
                    _ => w.t("Fichier enregistré", "File saved"),
                };
                self.push_toast_card(toast::ToastTone::Success, "check", said, Some(filename));
            }
            Err(()) => {
                self.http.report_error_async("viewer", format!("{kind:?}: save"));
                if still_here {
                    self.viewer_save = Some(ViewerSaveState::Failed { at: Instant::now() });
                    return;
                }
                self.push_toast_card(toast::ToastTone::Error, "ban", w.t("Impossible de télécharger ce fichier", "Could not download this file"), None);
            }
        }
    }
}
