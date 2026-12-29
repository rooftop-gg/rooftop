//! Pure-Rust, memory-safe, bounded in-app PDF reader backend powered by `hayro` (`Apache-2.0 OR MIT`).
//! Renders single pages on demand into GPUI `RenderImage` bitmaps (BGRA on opaque white paper) with
//! strict byte, dimension, pixel, and LRU page-cache caps so untrusted chat PDFs can never OOM or crash the app.

use std::{
    collections::{HashMap, HashSet, VecDeque},
    sync::Arc,
};

use gpui::RenderImage;
use hayro::{
    PixmapSettings, RenderCache, RenderSettings,
    hayro_interpret::InterpreterSettings,
    hayro_syntax::{LoadPdfError, Pdf},
    vello_cpu::color::palette::css::WHITE,
};
use smallvec::smallvec;

/// Maximum PDF download/parse size accepted by the in-app reader (50 MiB).
pub const MAX_PDF_BYTES: usize = crate::assets::MAX_REMOTE_PDF_BYTES;
/// Default rasterization scale (2x = 144 DPI) for crisp text on standard and HiDPI screens.
pub const PDF_RENDER_SCALE: f32 = 2.0;
/// Maximum rendered edge length in pixels for a single page (guards `hayro::render` `u16` allocation).
pub const MAX_PAGE_DIM_PX: f32 = 2400.0;
/// Maximum total pixels for a single rasterized page (~16 MiB BGRA).
pub const MAX_PAGE_PIXELS: f32 = 4_000_000.0;
/// Maximum number of rasterized page bitmaps retained in memory for the open document (~96 MiB worst-case).
pub const MAX_CACHED_PAGES: usize = 6;
/// Hard ceiling on navigable page count to bound UI/state work on adversarial documents.
pub const MAX_PDF_PAGES: usize = 2000;

/// Returns `true` when an attachment is a PDF by MIME type or `.pdf` filename extension
/// (excluding explicit image, audio, or video MIME types).
pub fn is_pdf_attachment(mime: &str, name: Option<&str>) -> bool {
    let m = mime
        .split(';')
        .next()
        .unwrap_or("")
        .trim()
        .to_ascii_lowercase();
    if m.starts_with("image/") || m.starts_with("video/") || m.starts_with("audio/") {
        return false;
    }
    if m == "application/pdf" {
        return true;
    }
    name.map(str::trim)
        .filter(|n| n.len() > 4)
        .is_some_and(|n| n.to_ascii_lowercase().ends_with(".pdf"))
}

/// Computes a safe `(width_px, height_px, clamped_scale)` for rasterizing a PDF page of size `pt_w x pt_h`.
/// Returns `None` if dimensions or scale are non-finite or non-positive.
pub fn compute_render_scale(pt_w: f32, pt_h: f32, desired_scale: f32) -> Option<(u16, u16, f32)> {
    if !pt_w.is_finite()
        || !pt_h.is_finite()
        || !desired_scale.is_finite()
        || pt_w <= 0.0
        || pt_h <= 0.0
        || desired_scale <= 0.0
    {
        return None;
    }
    let max_by_dim = (MAX_PAGE_DIM_PX / pt_w).min(MAX_PAGE_DIM_PX / pt_h);
    let max_by_area = (MAX_PAGE_PIXELS / (pt_w * pt_h)).sqrt();
    let scale = desired_scale.min(max_by_dim).min(max_by_area);
    if !scale.is_finite() || scale <= 0.0 || pt_w * scale < 1.0 || pt_h * scale < 1.0 {
        return None;
    }
    let w = (pt_w * scale).floor().min(MAX_PAGE_DIM_PX) as u16;
    let h = (pt_h * scale).floor().min(MAX_PAGE_DIM_PX) as u16;
    Some((w, h, scale))
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum PdfError {
    DownloadFailed,
    TooLarge,
    Encrypted,
    Invalid,
    Empty,
}

pub struct PdfDocument {
    pub raw: Arc<Vec<u8>>,
    pdf: Pdf,
    pub page_count: usize,
    /// Width and height of each page, in points.
    pub sizes: Vec<(f32, f32)>,
    pub truncated: bool,
}

impl std::fmt::Debug for PdfDocument {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("PdfDocument")
            .field("bytes", &self.raw.len())
            .field("page_count", &self.page_count)
            .field("truncated", &self.truncated)
            .finish()
    }
}

const _: () = {
    fn assert_send_sync<T: Send + Sync>() {}
    let _ = assert_send_sync::<PdfDocument>;
};

/// Validate and parse raw PDF bytes off the UI thread.
pub fn open_pdf(bytes: Vec<u8>) -> Result<Arc<PdfDocument>, PdfError> {
    if bytes.len() > MAX_PDF_BYTES {
        return Err(PdfError::TooLarge);
    }
    if !bytes.starts_with(b"%PDF-") {
        return Err(PdfError::Invalid);
    }
    let raw = Arc::new(bytes);
    let raw_for_parse = Arc::clone(&raw);
    let parsed = std::panic::catch_unwind(std::panic::AssertUnwindSafe(move || {
        Pdf::new(raw_for_parse)
    }))
    .map_err(|_| PdfError::Invalid)?;
    let pdf = parsed.map_err(|err| match err {
        LoadPdfError::Decryption(_) => PdfError::Encrypted,
        LoadPdfError::Invalid => PdfError::Invalid,
    })?;
    let total = pdf.pages().len();
    if total == 0 {
        return Err(PdfError::Empty);
    }
    let truncated = total > MAX_PDF_PAGES;
    let page_count = total.min(MAX_PDF_PAGES);
    // An A4 sheet stands for a page whose size cannot be read: it says itself that it cannot be shown.
    let sizes = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
        pdf.pages().iter().take(page_count).map(|p| p.render_dimensions()).collect::<Vec<_>>()
    }))
    .unwrap_or_else(|_| vec![(0., 0.); page_count])
    .into_iter()
    .map(|(w, h)| if w.is_finite() && h.is_finite() && w >= 1. && h >= 1. { (w, h) } else { (595., 842.) })
    .collect();
    Ok(Arc::new(PdfDocument {
        raw,
        pdf,
        page_count,
        sizes,
        truncated,
    }))
}

/// Rasterize one PDF page into a GPUI `RenderImage` (opaque white background, BGRA byte order).
/// Panics inside `hayro` on malformed inputs are caught and turned into `None`.
pub fn render_page(
    doc: &PdfDocument,
    page_index: usize,
    desired_scale: f32,
) -> Option<Arc<RenderImage>> {
    if page_index >= doc.page_count {
        return None;
    }
    let page = doc.pdf.pages().get(page_index)?;
    let (pt_w, pt_h) = page.render_dimensions();
    let (w, h, scale) = compute_render_scale(pt_w, pt_h, desired_scale)?;
    if w == 0 || h == 0 {
        return None;
    }
    let pixmap = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
        let cache = RenderCache::new();
        let interpreter = InterpreterSettings::default();
        let render_settings = RenderSettings::default();
        let pixmap_settings = PixmapSettings {
            x_scale: scale,
            y_scale: scale,
            bg_color: WHITE,
        };
        hayro::render(page, &cache, &interpreter, &render_settings, &pixmap_settings)
    }))
    .ok()?;
    let pw = u32::from(pixmap.width());
    let ph = u32::from(pixmap.height());
    if pw == 0 || ph == 0 {
        return None;
    }
    // `bg_color: WHITE` is opaque, so premultiplied RGBA equals straight RGBA (`a == 255`).
    let raw_rgba = pixmap.data_as_u8_slice().to_vec();
    let mut img = image::RgbaImage::from_raw(pw, ph, raw_rgba)?;
    crate::assets::rgba_to_bgra_in_place(&mut img);
    Some(Arc::new(RenderImage::new(smallvec![image::Frame::new(img)])))
}

#[derive(Debug, Clone, Default)]
pub enum PdfViewerStatus {
    #[default]
    Idle,
    Loading,
    Ready(Arc<PdfDocument>),
    Failed(PdfError),
}

/// Bounded in-memory state for the single active fullscreen PDF viewer modal.
#[derive(Default)]
pub struct PdfViewerState {
    pub req_gen: u64,
    pub url: String,
    pub name: String,
    pub status: PdfViewerStatus,
    pub page: usize,
    pages: HashMap<usize, Arc<RenderImage>>,
    order: VecDeque<usize>,
    pub rendering: HashSet<usize>,
    pub failed_pages: HashSet<usize>,
}

impl PdfViewerState {
    pub fn begin_load(&mut self, url: String, name: String) -> u64 {
        self.clear();
        self.url = url;
        self.name = name;
        self.status = PdfViewerStatus::Loading;
        self.req_gen
    }

    pub fn clear(&mut self) {
        self.req_gen = self.req_gen.wrapping_add(1);
        self.url.clear();
        self.name.clear();
        self.status = PdfViewerStatus::Idle;
        self.page = 0;
        self.pages.clear();
        self.order.clear();
        self.rendering.clear();
        self.failed_pages.clear();
    }

    pub fn page_count(&self) -> usize {
        match &self.status {
            PdfViewerStatus::Ready(doc) => doc.page_count,
            _ => 0,
        }
    }

    pub fn get_page(&self, page: usize) -> Option<Arc<RenderImage>> {
        self.pages.get(&page).cloned()
    }

    pub fn insert_page(&mut self, page: usize, img: Arc<RenderImage>) {
        self.rendering.remove(&page);
        self.failed_pages.remove(&page);
        self.order.retain(|&p| p != page);
        self.order.push_back(page);
        self.pages.insert(page, img);
        while self.order.len() > MAX_CACHED_PAGES {
            if let Some(evicted) = self.order.pop_front() {
                if evicted == self.page {
                    self.order.push_back(evicted);
                    if let Some(other) = self.order.pop_front() {
                        self.pages.remove(&other);
                    }
                } else {
                    self.pages.remove(&evicted);
                }
            }
        }
    }

    pub fn mark_page_failed(&mut self, page: usize) {
        self.rendering.remove(&page);
        if self.failed_pages.len() >= 128 {
            self.failed_pages.clear();
        }
        self.failed_pages.insert(page);
    }

    pub fn should_render_page(&self, page: usize) -> bool {
        page < self.page_count()
            && !self.pages.contains_key(&page)
            && !self.rendering.contains(&page)
            && !self.failed_pages.contains(&page)
    }

    pub fn touch_page(&mut self, page: usize) {
        if self.pages.contains_key(&page) {
            self.order.retain(|&p| p != page);
            self.order.push_back(page);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Build a minimal valid PDF 1.4 with `n` blank/colored letter pages and accurate xref offsets.
    fn build_sample_pdf(n: usize) -> Vec<u8> {
        let mut out = Vec::new();
        out.extend_from_slice(b"%PDF-1.4\n");
        let mut offsets = Vec::new();
        let push_obj = |out: &mut Vec<u8>, offsets: &mut Vec<usize>, id: usize, body: &str| {
            offsets.push(out.len());
            out.extend_from_slice(format!("{id} 0 obj\n{body}\nendobj\n").as_bytes());
        };
        push_obj(&mut out, &mut offsets, 1, "<< /Type /Catalog /Pages 2 0 R >>");
        let kids: String = (0..n)
            .map(|i| format!("{} 0 R", 3 + i))
            .collect::<Vec<_>>()
            .join(" ");
        push_obj(
            &mut out,
            &mut offsets,
            2,
            &format!("<< /Type /Pages /Kids [{kids}] /Count {n} >>"),
        );
        for i in 0..n {
            push_obj(
                &mut out,
                &mut offsets,
                3 + i,
                "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 200 100] >>",
            );
        }
        let xref_pos = out.len();
        out.extend_from_slice(format!("xref\n0 {}\n0000000000 65535 f \n", offsets.len() + 1).as_bytes());
        for off in &offsets {
            out.extend_from_slice(format!("{off:010} 00000 n \n").as_bytes());
        }
        out.extend_from_slice(
            format!(
                "trailer\n<< /Size {} /Root 1 0 R >>\nstartxref\n{xref_pos}\n%%EOF\n",
                offsets.len() + 1
            )
            .as_bytes(),
        );
        out
    }

    #[test]
    fn detects_pdf_attachments_safely() {
        assert!(is_pdf_attachment("application/pdf", None));
        assert!(is_pdf_attachment("application/pdf; charset=utf-8", None));
        assert!(is_pdf_attachment("application/octet-stream", Some("report.PDF")));
        assert!(!is_pdf_attachment("image/png", Some("spoofed.pdf")));
        assert!(!is_pdf_attachment("video/mp4", Some("clip.pdf")));
        assert!(!is_pdf_attachment("text/plain", Some("notes.txt")));
        assert!(!is_pdf_attachment("application/octet-stream", Some(".pdf")));
    }

    #[test]
    fn compute_render_scale_clamps_extreme_pages_and_rejects_invalid() {
        assert_eq!(compute_render_scale(0.0, 100.0, 2.0), None);
        assert_eq!(compute_render_scale(-10.0, 100.0, 2.0), None);
        assert_eq!(compute_render_scale(f32::NAN, 100.0, 2.0), None);
        assert_eq!(compute_render_scale(595.0, 842.0, 0.0), None);
        // Normal A4 at 2x fits cleanly under limits.
        let (w, h, s) = compute_render_scale(595.0, 842.0, 2.0).expect("a4");
        assert_eq!((w, h), (1190, 1684));
        assert!((s - 2.0).abs() < 1e-4);
        // Huge adversarial page is clamped by both edge and area.
        let (hw, hh, _) = compute_render_scale(100_000.0, 100_000.0, 2.0).expect("clamped");
        assert!(f32::from(hw) <= MAX_PAGE_DIM_PX);
        assert!(f32::from(hh) <= MAX_PAGE_DIM_PX);
        assert!((u32::from(hw) * u32::from(hh)) as f32 <= MAX_PAGE_PIXELS);
    }

    #[test]
    fn opens_and_renders_valid_pdf_and_rejects_garbage() {
        assert_eq!(open_pdf(b"not a pdf".to_vec()).unwrap_err(), PdfError::Invalid);
        assert_eq!(open_pdf(b"%PDF-1.4\ngarbage".to_vec()).unwrap_err(), PdfError::Invalid);
        let doc = open_pdf(build_sample_pdf(2)).expect("valid 2-page pdf");
        assert_eq!(doc.page_count, 2);
        assert!(!doc.truncated);
        let img0 = render_page(&doc, 0, 1.0).expect("page 0 renders");
        let sz = img0.size(0);
        assert_eq!((u32::from(sz.width), u32::from(sz.height)), (200, 100));
        assert!(render_page(&doc, 2, 1.0).is_none());
    }

    #[test]
    fn page_cache_evicts_lru_without_dropping_active_page() {
        let doc = open_pdf(build_sample_pdf(MAX_CACHED_PAGES + 3)).expect("pdf");
        let sample = render_page(&doc, 0, 0.25).expect("tiny page");
        let mut st = PdfViewerState::default();
        st.status = PdfViewerStatus::Ready(doc);
        st.page = 0;
        for p in 0..(MAX_CACHED_PAGES + 3) {
            st.insert_page(p, Arc::clone(&sample));
        }
        assert_eq!(st.pages.len(), MAX_CACHED_PAGES);
        assert!(st.get_page(0).is_some(), "active page must never be evicted");
        assert!(st.get_page(1).is_none(), "oldest inactive page evicted");
        st.clear();
        assert_eq!(st.pages.len(), 0);
        assert_eq!(st.page_count(), 0);
    }
}
