//! The viewer and the avatar cropper: what they hold while open.
use super::*;

/// The largest text read in the viewer, the web's.
pub const MAX_TEXT_BYTES: usize = 512 * 1024;
/// The largest file fetched for the viewer.
pub const MAX_FILE_BYTES: usize = 100 * 1024 * 1024;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ViewKind {
    Image,
    Video,
    Pdf,
    Text,
}

/// What the viewer makes of a file, the same as the web (`canPreviewFile`); `None`: it is not read here.
pub fn view_kind(mime: &str, name: Option<&str>) -> Option<ViewKind> {
    let mime = mime.split(';').next().unwrap_or("").trim().to_ascii_lowercase();
    if mime.starts_with("image/") {
        return Some(ViewKind::Image);
    }
    if mime.starts_with("video/") {
        return Some(ViewKind::Video);
    }
    if crate::pdf_viewer::is_pdf_attachment(&mime, name) {
        return Some(ViewKind::Pdf);
    }
    let ext = name.and_then(|n| n.trim().rsplit_once('.')).map(|(_, e)| e.to_ascii_lowercase()).unwrap_or_default();
    let text = mime.starts_with("text/")
        || mime == "application/json"
        || (!mime.starts_with("audio/")
            && matches!(ext.as_str(), "txt" | "md" | "markdown" | "json" | "csv" | "log" | "yaml" | "yml" | "toml" | "xml" | "ini"));
    text.then_some(ViewKind::Text)
}

/// A file as the viewer shows it.
#[derive(Debug, Clone, PartialEq)]
pub struct ViewFile {
    pub kind: ViewKind,
    pub url: String,
    pub name: Option<String>,
    pub mime: String,
    pub size: Option<u64>,
    pub width: u32,
    pub height: u32,
    /// An encrypted attachment: whether it is a private conversation's, and its id. Its address holds nothing readable.
    pub sealed: Option<(bool, String)>,
}

impl ViewFile {
    pub fn at(kind: ViewKind, url: String, name: Option<String>) -> Self {
        Self { kind, url, name, mime: String::new(), size: None, width: 0, height: 0, sealed: None }
    }

    /// Where its picture is kept (`attachment_cache_key`).
    pub fn picture_key(&self) -> String {
        if self.sealed.is_some() { format!("e2ee:{}", self.url) } else { self.url.clone() }
    }

    /// A browser could open its address.
    pub fn is_public(&self) -> bool {
        self.sealed.is_none() && (self.url.starts_with("https://") || self.url.starts_with("http://"))
    }

    pub fn is_markdown(&self) -> bool {
        rooftop_core::markdown_doc::is_markdown_file(self.name.as_deref(), &self.mime)
    }

    pub fn shown_name(&self) -> String {
        self.name.as_deref().map(str::trim).filter(|n| !n.is_empty()).map(str::to_string).unwrap_or_else(|| {
            match self.kind {
                ViewKind::Image => "image",
                ViewKind::Video => "video.mp4",
                ViewKind::Pdf => "document.pdf",
                ViewKind::Text => "document.txt",
            }
            .to_string()
        })
    }
}

/// The pictures and videos of one message, in its order. A file still hidden as a spoiler is not among them.
pub fn album_of(files: impl IntoIterator<Item = (ViewFile, bool)>) -> Arc<[ViewFile]> {
    files
        .into_iter()
        .filter(|(f, hidden)| !hidden && matches!(f.kind, ViewKind::Image | ViewKind::Video))
        .map(|(f, _)| f)
        .collect()
}

/// The next place in the album, `None` at its ends: it does not turn round.
pub fn album_step(at: usize, count: usize, by: isize) -> Option<usize> {
    at.checked_add_signed(by).filter(|&n| n < count && n != at)
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ViewFail {
    /// It did not arrive.
    Fetch,
    /// It arrived and could not be read with its key.
    Unseal,
    TooLarge,
    /// It is here, and does not play on this computer.
    Play,
    Pdf(crate::pdf_viewer::PdfError),
}

/// A text open in the viewer, cut into rows so that only those on screen are drawn.
#[derive(Clone)]
pub struct ReadText {
    pub text: Arc<str>,
    pub rows: Arc<Vec<std::ops::Range<usize>>>,
    pub list: gpui::ListState,
    /// Parsed Markdown blocks when viewing a `.md` / `.markdown` file (`None` for plain text).
    pub md: Option<Arc<Vec<rooftop_core::markdown_doc::MdBlock>>>,
    /// Scrollable list state for the rendered Markdown view.
    pub md_list: Option<gpui::ListState>,
    /// True when showing raw source text (always true for non-Markdown; toggleable for `.md`).
    pub raw: bool,
    /// Where a selection began and where it is now, in bytes.
    pub picked: Option<(usize, usize)>,
    pub picking: bool,
}

/// The most of a line drawn in one row: a file on a single line stays fluid.
const ROW_BYTES: usize = 2000;

/// The rows of `text`: its lines, the longest ones cut.
pub fn text_rows(text: &str) -> Vec<std::ops::Range<usize>> {
    let mut rows = Vec::new();
    let mut start = 0;
    for line in text.split_inclusive('\n') {
        let end = start + line.trim_end_matches(['\n', '\r']).len();
        let mut from = start;
        while end - from > ROW_BYTES {
            let mut cut = from + ROW_BYTES;
            while !text.is_char_boundary(cut) {
                cut -= 1;
            }
            rows.push(from..cut);
            from = cut;
        }
        rows.push(from..end);
        start += line.len();
    }
    rows
}

/// A row as it is drawn, its tabs opened to the next of every four columns, and where each byte drawn comes from.
pub struct DrawnRow {
    pub words: String,
    /// For each tab: where it is in the row, where it is drawn, how many spaces it takes.
    tabs: Vec<(usize, usize, usize)>,
}

const TAB: usize = 4;

impl DrawnRow {
    pub fn new(row: &str) -> Self {
        let (mut words, mut tabs, mut column) = (String::with_capacity(row.len()), Vec::new(), 0);
        for (at, c) in row.char_indices() {
            if c == '\t' {
                let wide = TAB - column % TAB;
                tabs.push((at, words.len(), wide));
                words.extend(std::iter::repeat_n(' ', wide));
                column += wide;
            } else {
                words.push(c);
                column += 1;
            }
        }
        Self { words, tabs }
    }

    /// Where byte `at` of the row is drawn.
    pub fn drawn(&self, at: usize) -> usize {
        at + self.tabs.iter().take_while(|(from, ..)| *from < at).map(|(.., wide)| wide - 1).sum::<usize>()
    }

    /// The byte of the row under byte `at` of what is drawn: a tab is taken whole.
    pub fn read(&self, at: usize) -> usize {
        let mut extra = 0;
        for &(from, drawn, wide) in &self.tabs {
            if at <= drawn {
                break;
            }
            if at < drawn + wide {
                return if (at - drawn) * 2 < wide { from } else { from + 1 };
            }
            extra += wide - 1;
        }
        at - extra
    }
}

impl ReadText {
    pub fn new(bytes: &[u8], markdown: bool) -> Self {
        let read = String::from_utf8_lossy(bytes);
        let text: Arc<str> = read.strip_prefix('\u{feff}').unwrap_or(&read).into();
        let rows = Arc::new(text_rows(&text));
        let list = gpui::ListState::new(rows.len(), gpui::ListAlignment::Top, px(400.));
        // The whole of a text of ordinary length is measured, so that its scrollbar is right from the start.
        let list = if rows.len() <= 2000 { list.measure_all() } else { list.with_uniform_item_height(px(20.)) };
        let (md, md_list) = if markdown {
            let blocks = Arc::new(rooftop_core::markdown_doc::parse_markdown_doc(&text));
            let ml = gpui::ListState::new(blocks.len(), gpui::ListAlignment::Top, px(400.));
            let ml = if blocks.len() <= 2000 { ml.measure_all() } else { ml.with_uniform_item_height(px(28.)) };
            (Some(blocks), Some(ml))
        } else {
            (None, None)
        };
        Self { text, rows, list, md, md_list, raw: !markdown, picked: None, picking: false }
    }

    pub fn is_markdown(&self) -> bool {
        self.md.is_some()
    }

    pub fn showing_markdown(&self) -> bool {
        !self.raw && self.md.is_some()
    }

    pub fn active_list(&self) -> &gpui::ListState {
        if !self.raw {
            if let Some(l) = &self.md_list {
                return l;
            }
        }
        &self.list
    }

    /// The words selected, or `None`.
    pub fn picked_text(&self) -> Option<&str> {
        let (a, b) = self.picked?;
        self.text.get(a.min(b)..a.max(b)).filter(|s| !s.is_empty())
    }
}

/// What the viewer shows, and how far it got.
#[derive(Default)]
pub struct Viewing {
    pub files: Arc<[ViewFile]>,
    pub at: usize,
    /// Changes with each file shown: an answer about another one is left aside.
    pub load_gen: u64,
    pub fail: Option<ViewFail>,
    pub text: Option<ReadText>,
    /// A decrypted video, lent to the player while it is on screen.
    pub lent: Option<crate::local_file::LocalFile>,
    /// The address the player reads: the file's own, or that of `lent`.
    pub playing_url: Option<String>,
    /// What the page of the video last told (Windows, Mac).
    pub page: Option<crate::inline_video::PageSays>,
    /// What the wheel still has to scroll, in pixels toward the end, and when it last moved.
    pub glide: f32,
    pub glided_at: Option<Instant>,
    /// The held thumb of the scrollbar: where it was taken, from its top.
    pub thumb_held: Option<f32>,
    /// When the mouse last moved: a video on the whole screen hides its controls after a while.
    pub stirred: Option<Instant>,
    /// The size of the window, as last drawn.
    pub window: (f32, f32),
}

impl Viewing {
    pub fn file(&self) -> Option<&ViewFile> {
        self.files.get(self.at)
    }

    pub fn kind(&self) -> Option<ViewKind> {
        self.file().map(|f| f.kind)
    }
}

/// What a key does in the viewer.
#[derive(Debug, Clone, Copy, PartialEq)]
pub enum ViewKey {
    Close,
    /// The next picture or video of the message, or the one before.
    Step(isize),
    Page(isize),
    Pan(f32, f32),
    Zoom(f32),
    Rest,
    PlayPause,
    /// Forward or back in the video, in seconds.
    Seek(i32),
}

/// `album`: the message holds other pictures or videos. `None`: the key does nothing here.
pub fn view_key(key: &str, kind: ViewKind, zoomed: bool, album: bool) -> Option<ViewKey> {
    use ViewKind::{Image, Pdf, Text, Video};
    const STEP: f32 = 96.;
    Some(match (key, kind) {
        ("escape", _) => ViewKey::Close,
        ("space", Video) => ViewKey::PlayPause,
        ("left", Image | Pdf) if zoomed => ViewKey::Pan(STEP, 0.),
        ("right", Image | Pdf) if zoomed => ViewKey::Pan(-STEP, 0.),
        ("up", Image) if zoomed => ViewKey::Pan(0., STEP),
        ("down", Image) if zoomed => ViewKey::Pan(0., -STEP),
        ("left", Image | Video) if album => ViewKey::Step(-1),
        ("right", Image | Video) if album => ViewKey::Step(1),
        ("left", Video) => ViewKey::Seek(-5),
        ("right", Video) => ViewKey::Seek(5),
        ("left" | "pageup", Pdf) | ("pageup", Text) => ViewKey::Page(-1),
        ("right" | "pagedown" | "space", Pdf) | ("pagedown" | "space", Text) => ViewKey::Page(1),
        ("home", Pdf | Text) => ViewKey::Page(isize::MIN),
        ("end", Pdf | Text) => ViewKey::Page(isize::MAX),
        ("up", Pdf | Text) => ViewKey::Pan(0., STEP),
        ("down", Pdf | Text) => ViewKey::Pan(0., -STEP),
        ("+" | "=", Image | Pdf) => ViewKey::Zoom(1.25),
        ("-", Image | Pdf) => ViewKey::Zoom(0.8),
        ("0", Image | Pdf) => ViewKey::Rest,
        _ => return None,
    })
}

#[derive(Debug, Clone, Copy)]
pub struct ViewerDrag {
    pub start_x: f32,
    pub start_y: f32,
    pub orig_pan_x: f32,
    pub orig_pan_y: f32,
    pub moved: bool,
    /// Pressed beside what is shown.
    pub on_dark: bool,
}

#[derive(Debug, Clone)]
pub enum ViewerSaveState {
    Saving,
    Saved {
        at: Instant,
        filename: String,
        path: String,
    },
    Failed {
        at: Instant,
    },
}

#[derive(Debug, Clone, PartialEq, Eq, Default)]
pub enum AvatarCropTarget {
    ProfileBanner,
    #[default]
    Profile,
    ServerIcon { base: String },
    ServerBanner { base: String },
}

#[derive(Clone)]
pub struct AvatarCropState {
    pub target: AvatarCropTarget,
    pub src_w: u32,
    pub src_h: u32,
    pub preview: Arc<RenderImage>,
    pub source_bytes: Arc<Vec<u8>>,
    pub zoom: f32,
    pub pan_x: f32,
    pub pan_y: f32,
    pub drag_start: Option<(Point<Pixels>, f32, f32)>,
    pub uploading: bool,
}

impl AvatarCropState {
    pub const VIEW_SIZE: f32 = 240.0;

    pub fn view_height(&self, width: f32) -> f32 {
        if matches!(self.target, AvatarCropTarget::ServerBanner { .. } | AvatarCropTarget::ProfileBanner) { width / 3. } else { width }
    }

    pub fn clamp_pan(&mut self) {
        self.zoom = self.zoom.clamp(1.0, 3.5);
        let sw = self.src_w.max(1) as f32;
        let sh = self.src_h.max(1) as f32;
        let height = self.view_height(Self::VIEW_SIZE);
        let scale = (Self::VIEW_SIZE / sw).max(height / sh) * self.zoom;
        let max_px = ((sw * scale - Self::VIEW_SIZE) * 0.5).max(0.0);
        let max_py = ((sh * scale - height) * 0.5).max(0.0);
        self.pan_x = self.pan_x.clamp(-max_px, max_px);
        self.pan_y = self.pan_y.clamp(-max_py, max_py);
    }

    pub fn layout(&self, view: f32) -> (f32, f32, f32, f32) {
        let ratio = view / Self::VIEW_SIZE;
        let sw = self.src_w.max(1) as f32;
        let sh = self.src_h.max(1) as f32;
        let height = self.view_height(view);
        let scale = (view / sw).max(height / sh) * self.zoom.clamp(1.0, 3.5);
        let disp_w = sw * scale;
        let disp_h = sh * scale;
        let left = (view - disp_w) * 0.5 + self.pan_x * ratio;
        let top = (height - disp_h) * 0.5 + self.pan_y * ratio;
        (disp_w, disp_h, left, top)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn file(kind: ViewKind, name: &str) -> ViewFile {
        ViewFile::at(kind, format!("https://a.test/files/{name}"), Some(name.into()))
    }

    #[test]
    fn the_same_files_are_read_here_as_on_the_web() {
        assert_eq!(view_kind("image/gif", Some("a.gif")), Some(ViewKind::Image));
        assert_eq!(view_kind("video/mp4", None), Some(ViewKind::Video));
        assert_eq!(view_kind("application/octet-stream", Some("Plan.PDF")), Some(ViewKind::Pdf));
        assert_eq!(view_kind("text/x-rust; charset=utf-8", Some("main.rs")), Some(ViewKind::Text));
        for name in ["a.txt", "a.md", "a.markdown", "a.json", "a.csv", "a.log", "a.yaml", "a.yml", "a.toml", "a.xml", "a.INI"] {
            assert_eq!(view_kind("application/octet-stream", Some(name)), Some(ViewKind::Text), "{name}");
        }
        for (mime, name) in [("application/zip", "a.zip"), ("audio/mpeg", "a.txt"), ("application/msword", "a.doc"), ("", "txt")] {
            assert_eq!(view_kind(mime, Some(name)), None, "{name}");
        }
    }

    #[test]
    fn the_album_is_the_pictures_and_videos_of_the_message_in_order() {
        let album = album_of([
            (file(ViewKind::Image, "1.png"), false),
            (file(ViewKind::Pdf, "2.pdf"), false),
            (file(ViewKind::Video, "3.mp4"), false),
            (file(ViewKind::Image, "spoiler.png"), true),
            (file(ViewKind::Text, "4.txt"), false),
            (file(ViewKind::Image, "5.png"), false),
        ]);
        assert_eq!(album.iter().map(ViewFile::shown_name).collect::<Vec<_>>(), ["1.png", "3.mp4", "5.png"]);
    }

    #[test]
    fn the_album_stops_at_its_ends() {
        assert_eq!(album_step(0, 3, 1), Some(1));
        assert_eq!(album_step(2, 3, 1), None);
        assert_eq!(album_step(0, 3, -1), None);
        assert_eq!(album_step(0, 1, 1), None);
    }

    #[test]
    fn keys_follow_what_is_on_screen() {
        use ViewKind::{Image, Pdf, Text, Video};
        assert_eq!(view_key("space", Video, false, true), Some(ViewKey::PlayPause));
        assert_eq!(view_key("space", Image, false, true), None);
        assert_eq!(view_key("right", Image, false, true), Some(ViewKey::Step(1)));
        assert_eq!(view_key("right", Image, false, false), None);
        // Zoomed, the arrows move the picture: they never change it.
        assert_eq!(view_key("right", Image, true, true), Some(ViewKey::Pan(-96., 0.)));
        assert_eq!(view_key("left", Video, false, true), Some(ViewKey::Step(-1)));
        assert_eq!(view_key("left", Video, false, false), Some(ViewKey::Seek(-5)));
        assert_eq!(view_key("pagedown", Pdf, true, false), Some(ViewKey::Page(1)));
        assert_eq!(view_key("0", Pdf, true, false), Some(ViewKey::Rest));
        assert_eq!(view_key("+", Video, false, true), None);
        assert_eq!(view_key("+", Text, false, false), None);
        for kind in [Image, Pdf, Text, Video] {
            assert_eq!(view_key("escape", kind, true, true), Some(ViewKey::Close));
        }
    }

    #[test]
    fn a_text_is_cut_into_rows_without_losing_a_byte() {
        let long = "é".repeat(3000);
        let text = format!("un\r\n\ndeux\n{long}\nfin");
        let rows = text_rows(&text);
        let read: Vec<&str> = rows.iter().map(|r| &text[r.clone()]).collect();
        assert_eq!(&read[..3], ["un", "", "deux"]);
        assert_eq!(read.last(), Some(&"fin"));
        assert_eq!(read[3..read.len() - 1].concat(), long);
        assert!(rows.iter().all(|r| r.len() <= ROW_BYTES));
        assert!(text_rows("").is_empty());
    }

    #[test]
    fn a_selection_is_the_words_between_its_two_ends_whichever_came_first() {
        let mut read = ReadText::new("\u{feff}un deux trois".as_bytes(), false);
        assert_eq!(&*read.text, "un deux trois");
        assert!(!read.is_markdown());
        assert!(!read.showing_markdown());
        read.picked = Some((7, 3));
        assert_eq!(read.picked_text(), Some("deux"));
        read.picked = Some((3, 3));
        assert_eq!(read.picked_text(), None);
    }

    #[test]
    fn markdown_files_open_rendered_and_toggle_to_raw() {
        let md = b"# Guide\n\n- [x] Ready\n- [ ] Todo\n\n`code` & [link](https://rooftop.gg)";
        let mut read = ReadText::new(md, true);
        assert!(read.is_markdown());
        assert!(read.showing_markdown());
        assert!(!read.raw);
        assert_eq!(read.md.as_ref().map(|b| b.len()), Some(3));
        read.raw = true;
        assert!(!read.showing_markdown());
    }

    #[test]
    fn an_encrypted_file_is_never_offered_to_a_browser() {
        let mut f = file(ViewKind::Video, "a.mp4");
        assert!(f.is_public());
        f.sealed = Some((true, "id".into()));
        assert!(!f.is_public());
        assert_eq!(f.picture_key(), "e2ee:https://a.test/files/a.mp4");
        assert!(!ViewFile::at(ViewKind::Image, "preset:4".into(), None).is_public());
    }

    #[test]
    fn a_tab_is_drawn_wide_and_copied_as_a_tab() {
        let row = DrawnRow::new("\tif é\tx");
        assert_eq!(row.words, "    if é    x", "each to the next of every four columns");
        for at in [0, 1, 2, 4, 6, 7, 8] {
            assert_eq!(row.read(row.drawn(at)), at, "byte {at}");
        }
        assert_eq!((row.read(1), row.read(3)), (0, 1), "a click in a tab lands on its nearest side");
        assert_eq!(DrawnRow::new("ab\tc").words, "ab  c");
        assert_eq!(DrawnRow::new("plain").read(3), 3);
    }
}
