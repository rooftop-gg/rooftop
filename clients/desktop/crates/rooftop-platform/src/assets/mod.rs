use anyhow::Result;
use gpui::{App, AssetSource, RenderImage, Rgba, SharedString, Styled, Svg, px, svg};
use image::Frame;
use parking_lot::Mutex;
use smallvec::smallvec;
use std::{borrow::Cow, collections::HashMap, sync::Arc};

use rooftop_core::assets_gen::{AVATAR_ASSETS, FONT_ASSETS, SVG_ASSETS};

// One file per subject (they were here: what was private is pub(super)).
mod avatar_cache;
mod bundled;
mod decode;
mod original;
mod uploads;
mod remote;
pub use self::{
    avatar_cache::*,
    bundled::*,
    decode::*,
    original::*,
    uploads::*,
    remote::*,
};

/// Bundled Rooftop color emoji font (picker emojis + all 259 ISO country flags, 136x128 CBDT/CBLC, cross-platform).
pub const ROOFTOP_EMOJI_FONT: &[u8] = include_bytes!("../../../../assets/fonts/rooftop-emoji.ttf");

const AMBIANCE_BOKEH_MAX_W: u32 = 800;
const AMBIANCE_BOKEH_MAX_H: u32 = 450;
/// Six discrete bokeh radii mirroring the 6 native intensity steps `[0, 25, 50, 65, 85, 100]`.
/// Keeps GPUI sprite-atlas IDs strictly finite (`4 presets * 6 = 24` max) with zero eviction/leak churn.
const AMBIANCE_BOKEH_STEPS_PX: [f32; 6] = [15.0, 12.1, 9.3, 7.5, 5.2, 3.5];

fn bokeh_step_index(blur_px: f32) -> usize {
    let clamped = blur_px.clamp(0.0, 20.0);
    AMBIANCE_BOKEH_STEPS_PX
        .iter()
        .enumerate()
        .min_by(|(_, a), (_, b)| {
            (*a - clamped)
                .abs()
                .total_cmp(&(*b - clamped).abs())
        })
        .map(|(i, _)| i)
        .unwrap_or(3)
}

fn downscale_for_bokeh(img: &image::DynamicImage) -> image::RgbaImage {
    let (w, h) = (img.width().max(1), img.height().max(1));
    let scale = (AMBIANCE_BOKEH_MAX_W as f32 / w as f32)
        .min(AMBIANCE_BOKEH_MAX_H as f32 / h as f32)
        .min(1.0);
    let tw = ((w as f32 * scale).round() as u32).max(1);
    let th = ((h as f32 * scale).round() as u32).max(1);
    if tw != w || th != h {
        img.resize_exact(tw, th, image::imageops::FilterType::Triangle).to_rgba8()
    } else {
        img.to_rgba8()
    }
}

fn render_bokeh_image(small_rgba: &image::RgbaImage, blur_px: f32) -> Arc<RenderImage> {
    let scale = (small_rgba.width() as f32 / 1600.0).clamp(0.25, 1.0);
    let sigma = (blur_px * scale).clamp(0.5, 18.0);
    let mut blurred = image::imageops::fast_blur(small_rgba, sigma);
    rgba_to_bgra_in_place(&mut blurred);
    Arc::new(RenderImage::new(smallvec![Frame::new(blurred)]))
}

fn dynamic_image_to_render_image(dyn_img: &image::DynamicImage) -> Arc<RenderImage> {
    let mut rgba = if dyn_img.width() > 4096 || dyn_img.height() > 4096 {
        dyn_img
            .resize(4096, 4096, image::imageops::FilterType::Triangle)
            .to_rgba8()
    } else {
        dyn_img.to_rgba8()
    };
    rgba_to_bgra_in_place(&mut rgba);
    Arc::new(RenderImage::new(smallvec![Frame::new(rgba)]))
}

/// Pre-blurred full-window bokeh backdrop for a built-in preset, stably cached by `(preset, step_idx)`
/// across the finite 4x6 grid so GPUI sprite-atlas IDs are reused and never leaked.
pub fn ambiance_preset_backdrop_image(
    kind: rooftop_core::ambiance::AmbianceKind,
    blur_px: f32,
) -> Option<Arc<RenderImage>> {
    use rooftop_core::ambiance::AmbianceKind;
    let (kind_idx, bytes) = match kind {
        AmbianceKind::Nuit => (0usize, AMBIANCE_NUIT_BYTES),
        AmbianceKind::Crepuscule => (1usize, AMBIANCE_CREPUSCULE_BYTES),
        AmbianceKind::Pluie => (2usize, AMBIANCE_PLUIE_BYTES),
        AmbianceKind::Matin => (3usize, AMBIANCE_MATIN_BYTES),
        AmbianceKind::None | AmbianceKind::Custom => return None,
    };
    let step_idx = bokeh_step_index(blur_px);
    static BLUR_GRID: std::sync::OnceLock<[[std::sync::OnceLock<Option<Arc<RenderImage>>>; 6]; 4]> =
        std::sync::OnceLock::new();
    let grid = BLUR_GRID.get_or_init(|| std::array::from_fn(|_| std::array::from_fn(|_| std::sync::OnceLock::new())));

    static SMALL_PRESETS: [std::sync::OnceLock<Option<image::RgbaImage>>; 4] = [
        std::sync::OnceLock::new(),
        std::sync::OnceLock::new(),
        std::sync::OnceLock::new(),
        std::sync::OnceLock::new(),
    ];
    grid[kind_idx][step_idx]
        .get_or_init(|| {
            let small = SMALL_PRESETS[kind_idx]
                .get_or_init(|| image::load_from_memory(bytes).ok().map(|d| downscale_for_bokeh(&d)))
                .as_ref()?;
            Some(render_bokeh_image(small, AMBIANCE_BOKEH_STEPS_PX[step_idx]))
        })
        .clone()
}

/// Combined vertical + horizontal Ambiance reading scrim, pre-baked once into a compact 128x128
/// BGRA texture stretched with `ObjectFit::Fill` so frames draw 1 textured quad instead of 6
/// full-window linear-gradient passes (exact Porter-Duff `source-over` alpha composition).
pub fn ambiance_scrim_image(
    tint_rgb: u32,
    top_veil: f32,
    mid_veil: f32,
    bot_veil: f32,
    left_veil: f32,
) -> Arc<RenderImage> {
    const W: u32 = 128;
    const H: u32 = 128;
    const MAX_CACHED: usize = 16;

    let q = |v: f32| (v.clamp(0.0, 1.0) * 1000.0).round() as u16;
    let key = (tint_rgb & 0x00FF_FFFF, q(top_veil), q(mid_veil), q(bot_veil), q(left_veil));

    static CACHE: std::sync::OnceLock<Mutex<Vec<((u32, u16, u16, u16, u16), Arc<RenderImage>)>>> =
        std::sync::OnceLock::new();
    let cache = CACHE.get_or_init(|| Mutex::new(Vec::with_capacity(MAX_CACHED)));
    {
        let mut guard = cache.lock();
        if let Some(pos) = guard.iter().position(|(k, _)| *k == key) {
            let entry = guard.remove(pos);
            let img = entry.1.clone();
            guard.push(entry);
            return img;
        }
    }

    let r = ((tint_rgb >> 16) & 0xFF) as u8;
    let g = ((tint_rgb >> 8) & 0xFF) as u8;
    let b = (tint_rgb & 0xFF) as u8;
    let floor_veil = (bot_veil + 0.16).min(0.94);

    let mut v_alphas = [0.0f32; H as usize];
    for y in 0..H {
        let v = (y as f32 + 0.5) / H as f32;
        v_alphas[y as usize] = if v <= 0.46 {
            let t = v / 0.46;
            top_veil + (mid_veil - top_veil) * t
        } else if v <= 0.78 {
            let t = (v - 0.46) / 0.32;
            mid_veil + (bot_veil - mid_veil) * t
        } else {
            let t = ((v - 0.78) / 0.22).clamp(0.0, 1.0);
            bot_veil + (floor_veil - bot_veil) * t
        }
        .clamp(0.0, 1.0);
    }

    let mut h_alphas = [0.0f32; W as usize];
    let left_mid = left_veil * 0.78;
    let left_fade = left_veil * 0.16;
    for x in 0..W {
        let u = (x as f32 + 0.5) / W as f32;
        h_alphas[x as usize] = if u <= 0.52 {
            let t = u / 0.52;
            left_veil + (left_mid - left_veil) * t
        } else if u <= 0.78 {
            let t = (u - 0.52) / 0.26;
            left_mid + (left_fade - left_mid) * t
        } else {
            let t = ((u - 0.78) / 0.22).clamp(0.0, 1.0);
            left_fade * (1.0 - t)
        }
        .clamp(0.0, 1.0);
    }

    let mut bgra = image::RgbaImage::new(W, H);
    let raw = bgra.as_mut();
    for y in 0..H as usize {
        let inv_v = 1.0 - v_alphas[y];
        let row_off = y * W as usize * 4;
        for x in 0..W as usize {
            let a = 1.0 - inv_v * (1.0 - h_alphas[x]);
            let a_u8 = (a.clamp(0.0, 1.0) * 255.0).round() as u8;
            let off = row_off + x * 4;
            raw[off] = b;
            raw[off + 1] = g;
            raw[off + 2] = r;
            raw[off + 3] = a_u8;
        }
    }
    let img = Arc::new(RenderImage::new(smallvec![Frame::new(bgra)]));
    let mut guard = cache.lock();
    if let Some(pos) = guard.iter().position(|(k, _)| *k == key) {
        return guard[pos].1.clone();
    }
    if guard.len() >= MAX_CACHED {
        guard.remove(0);
    }
    guard.push((key, img.clone()));
    img
}

/// Decoded custom wallpaper holding its crisp tile thumbnail and a finite 6-step bokeh cache
/// so switching intensity reuses stable GPUI image IDs, and replacing the image retires all GPU textures.
pub struct CustomAmbianceImage {
    thumb: Arc<RenderImage>,
    small_rgba: image::RgbaImage,
    bokeh_steps: [std::sync::OnceLock<Arc<RenderImage>>; 6],
}

impl CustomAmbianceImage {
    fn from_encoded_bytes(bytes: &[u8]) -> Option<Self> {
        let dyn_img = load_oriented_image(bytes).or_else(|| image::load_from_memory(bytes).ok())?;
        let thumb = dynamic_image_to_render_image(&dyn_img);
        let small_rgba = downscale_for_bokeh(&dyn_img);
        let bokeh_steps: [std::sync::OnceLock<Arc<RenderImage>>; 6] =
            std::array::from_fn(|_| std::sync::OnceLock::new());
        // Pre-warm default bokeh step (7.5 px -> index 3) while running on background executor.
        let _ = bokeh_steps[3].set(render_bokeh_image(&small_rgba, AMBIANCE_BOKEH_STEPS_PX[3]));
        Some(Self {
            thumb,
            small_rgba,
            bokeh_steps,
        })
    }

    pub fn thumb(&self) -> Arc<RenderImage> {
        self.thumb.clone()
    }

    pub fn backdrop_for_blur(&self, blur_px: f32) -> Arc<RenderImage> {
        let idx = bokeh_step_index(blur_px);
        self.bokeh_steps[idx]
            .get_or_init(|| render_bokeh_image(&self.small_rgba, AMBIANCE_BOKEH_STEPS_PX[idx]))
            .clone()
    }

    /// Collect every GPUI `RenderImage` owned by this wallpaper so replacing it drops all GPU atlas entries.
    pub fn all_render_images(&self) -> Vec<Arc<RenderImage>> {
        let mut out = Vec::with_capacity(7);
        out.push(self.thumb.clone());
        for slot in &self.bokeh_steps {
            if let Some(img) = slot.get() {
                out.push(img.clone());
            }
        }
        out
    }
}

pub struct RooftopAssets;

/// Icons only the desktop app uses, kept beside the synced ones (`tools/sync-assets.mjs` would remove them there).
const NATIVE_SVG_ASSETS: &[(&str, &[u8])] = &[("icons/house.svg", include_bytes!("../../../../assets/icons-native/house.svg"))];

impl AssetSource for RooftopAssets {
    fn load(&self, path: &str) -> Result<Option<Cow<'static, [u8]>>> {
        for &(key, bytes) in SVG_ASSETS.iter().chain(NATIVE_SVG_ASSETS) {
            if key == path {
                return Ok(Some(Cow::Borrowed(bytes)));
            }
        }
        Ok(None)
    }

    fn list(&self, path: &str) -> Result<Vec<SharedString>> {
        Ok(SVG_ASSETS
            .iter()
            .chain(NATIVE_SVG_ASSETS)
            .filter(|(k, _)| path.is_empty() || k.starts_with(path))
            .map(|(k, _)| SharedString::from(*k))
            .collect())
    }
}

/// Register bundled Barlow, Barlow Condensed, Anton, and Rooftop Emoji TTF fonts into GPUI's text system.
pub fn load_rooftop_fonts(cx: &mut App) {
    let mut fonts: Vec<Cow<'static, [u8]>> =
        FONT_ASSETS.iter().map(|b| Cow::Borrowed(*b)).collect();
    fonts.push(Cow::Borrowed(ROOFTOP_EMOJI_FONT));
    if let Err(err) = cx.text_system().add_fonts(fonts) {
        eprintln!("[rooftop-native] font load warning: {err}");
    }
}

pub use rooftop_core::media_url::is_safe_remote_media_url;

/// Exact deterministic slot (0..7) matching Electron `tintOf(name)` in `src/main.ts`.
pub fn tint_of(name: &str) -> usize {
    let mut hash: u32 = 0;
    for ch in name.trim().to_lowercase().chars() {
        hash = hash.wrapping_mul(73).wrapping_add(ch as u32);
    }
    (((hash >> 5) ^ hash) % 8) as usize
}

/// Exact deterministic preset avatar slot (0..AVATAR_ASSETS.len()-1) matching Electron `avatarSlotOf(name)`.
pub fn avatar_slot_of(name: &str) -> usize {
    let mut hash: u32 = 0;
    for ch in name.trim().to_lowercase().chars() {
        hash = hash.wrapping_mul(73).wrapping_add(ch as u32);
    }
    (((hash >> 5) ^ hash) as usize) % AVATAR_ASSETS.len().max(1)
}

/// Shared cache for the preset avatars + asynchronously fetched remote avatars/chat images/GIF previews.
pub struct ImageLibrary {
    presets: Vec<Option<Arc<RenderImage>>>,
    remote_avatars: Mutex<RemoteImageCache>,
    remote_media: Mutex<RemoteImageCache>,
    failed: Mutex<FailedFetchCache>,
    retired: Mutex<Vec<Arc<RenderImage>>>,
    /// Bounded cache of raw bytes for recently fetched chat images (for native "Copy image").
    remote_bytes: Mutex<HashMap<String, Vec<u8>>>,
    /// Contrast tone for decoded square avatars/icons (dark-on-transparent vs light-on-transparent).
    remote_tones: Mutex<HashMap<String, ImageTone>>,
    /// Optional bounded local disk cache directory for remote square-cropped avatars.
    disk_avatar_dir: Option<std::path::PathBuf>,
    /// Serializes disk-cache writes and sign-out clears with `avatar_epoch` checks so an in-flight
    /// task can neither persist a previous account's avatar after sign-out nor delete a new one.
    disk_cache_lock: Mutex<()>,
    /// Monotonic generation incremented on sign-out while holding `remote_avatars` lock so
    /// in-flight avatar tasks never repopulate RAM or disk with a previous account's private avatars.
    avatar_epoch: std::sync::atomic::AtomicU64,
    /// Monotonic revision bumped whenever a remote avatar becomes ready, fails, or clears so
    /// render caches invalidate immediately without polling.
    avatar_revision: std::sync::atomic::AtomicU64,
    /// Serializes decrypted E2EE cache writes and sign-out clears with `e2ee_epoch` checks so an
    /// in-flight decrypt task can never repopulate RAM after `clear_decrypted_cache()` runs.
    e2ee_cache_lock: Mutex<()>,
    /// Monotonic generation incremented when purging decrypted E2EE media on logout/account switch
    /// so in-flight decrypt tasks from a previous session can never repopulate the cache.
    e2ee_epoch: std::sync::atomic::AtomicU64,
    /// Pending `on_ready` callbacks for deduplicated in-flight avatar fetches (strictly bounded per key).
    avatar_waiters: Mutex<HashMap<String, Vec<Box<dyn FnOnce() + Send>>>>,
    /// Pixels of the screen for one of the window, whole: what a picture of the chat is kept for.
    chat_density: std::sync::atomic::AtomicU32,
}

/// How much of a picture is kept in memory.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum PictureSize {
    /// All of it: the viewer, a banner.
    Whole,
    /// What the chat shows of it. The apps send photos of 2560 px, 20 MB each once decoded, for a
    /// place of 347 x 260.
    Chat,
}

/// The largest place a picture has in the chat (`image_preview_box`).
pub const CHAT_PICTURE_MAX: (f32, f32) = (520.0, 260.0);
/// What is kept of it, for a density of one. A hair under the place: at a density of two, two photos
/// share a texture of the graphics card (1024 x 1024), where 520 px high each would take a whole one.
const CHAT_PICTURE_KEPT: (u32, u32) = (512, 256);
/// About two pixels kept for one shown, at least: drawn at any fraction of a pixel, it stays sharp.
const CHAT_DENSITY: std::ops::RangeInclusive<u32> = 2..=3;

const MAX_REMOTE_BYTES_ENTRIES: usize = 24;
const MAX_REMOTE_BYTES_SINGLE: usize = 8 * 1024 * 1024;
const MAX_AVATAR_WAITERS_PER_KEY: usize = 512;

impl ImageLibrary {
    /// In-memory library (no persistent disk cache; hermetic default for tests and callers without sign-out hooks).
    pub fn new() -> Arc<Self> {
        Self::with_disk_cache(None)
    }

    /// Production library backed by the bounded local SHA-256 avatar disk cache; callers MUST
    /// invoke `clear_avatar_cache()` on sign-out. Disables disk cache if OS cache dir is unavailable.
    pub fn with_default_disk_cache() -> Arc<Self> {
        Self::with_disk_cache(default_avatar_disk_cache_dir())
    }

    pub fn with_disk_cache(disk_avatar_dir: Option<std::path::PathBuf>) -> Arc<Self> {
        let presets = AVATAR_ASSETS
            .iter()
            .map(|bytes| decode_bytes_to_render_image(bytes))
            .collect();
        Arc::new(Self {
            presets,
            remote_avatars: Mutex::new(RemoteImageCache::new(
                MAX_REMOTE_AVATAR_CACHE_ENTRIES,
                MAX_REMOTE_AVATAR_CACHE_BYTES,
            )),
            remote_media: Mutex::new(RemoteImageCache::new(
                MAX_REMOTE_MEDIA_CACHE_ENTRIES,
                MAX_REMOTE_MEDIA_CACHE_BYTES,
            )),
            failed: Mutex::new(FailedFetchCache::new(MAX_FAILED_CACHE_ENTRIES)),
            retired: Mutex::new(Vec::new()),
            remote_bytes: Mutex::new(HashMap::new()),
            remote_tones: Mutex::new(HashMap::new()),
            disk_avatar_dir,
            disk_cache_lock: Mutex::new(()),
            e2ee_cache_lock: Mutex::new(()),
            avatar_epoch: std::sync::atomic::AtomicU64::new(0),
            avatar_revision: std::sync::atomic::AtomicU64::new(0),
            e2ee_epoch: std::sync::atomic::AtomicU64::new(0),
            avatar_waiters: Mutex::new(HashMap::new()),
            chat_density: std::sync::atomic::AtomicU32::new(*CHAT_DENSITY.start()),
        })
    }

    /// Monotonic revision bumped whenever remote avatar state changes.
    pub fn avatar_revision(&self) -> u64 {
        self.avatar_revision
            .load(std::sync::atomic::Ordering::Acquire)
    }

    fn bump_avatar_revision(&self) {
        self.avatar_revision
            .fetch_add(1, std::sync::atomic::Ordering::Release);
    }

    pub fn preset_avatar(&self, idx: usize) -> Option<Arc<RenderImage>> {
        self.presets.get(idx % self.presets.len().max(1))?.clone()
    }

    pub fn preset_count(&self) -> usize {
        self.presets.len()
    }

    pub fn preset_bytes(&self, idx: usize) -> &'static [u8] {
        AVATAR_ASSETS[idx % AVATAR_ASSETS.len().max(1)]
    }

    /// Pick the exact same deterministic default gaming avatar as Electron `defaultAvatar(name)`.
    pub fn avatar_for_name(&self, name: &str) -> Option<Arc<RenderImage>> {
        self.preset_avatar(avatar_slot_of(name))
    }

    /// Whether the last try to fetch or decode this picture failed, and it is not being tried again.
    pub fn remote_failed(&self, key: &str) -> bool {
        !self.has_media_slot(key) && self.failed.lock().entries.contains_key(key)
    }

    /// Whether fetching or decoding this picture previously failed and has not since succeeded.
    /// Unlike `remote_failed`, stays true while a retry is in flight so banners never re-flash a skeleton.
    pub fn has_failed_before(&self, key: &str) -> bool {
        self.failed.lock().entries.contains_key(key)
    }

    /// Record a failed remote image attempt directly (used by tests to verify retry collapse behavior).
    pub fn record_remote_failure(&self, url: String, permanent: bool) {
        self.drop_media_slot(&url);
        let kind = if permanent {
            FetchFailureKind::Permanent
        } else {
            FetchFailureKind::Transient
        };
        self.failed.lock().record_failure(url, kind, std::time::Instant::now());
    }

    pub fn get_remote_tone(&self, url: &str) -> ImageTone {
        let key = canonical_avatar_cache_key(url);
        let tones = self.remote_tones.lock();
        tones
            .get(&key)
            .or_else(|| tones.get(url))
            .copied()
            .unwrap_or(ImageTone::Normal)
    }

    fn record_remote_tone(&self, key: &str, tone: ImageTone) {
        let mut tones = self.remote_tones.lock();
        if tones.len() >= MAX_REMOTE_AVATAR_CACHE_ENTRIES * 2 && !tones.contains_key(key) {
            tones.clear();
        }
        tones.insert(key.to_string(), tone);
    }

    pub fn get_remote(&self, url: &str) -> Option<Arc<RenderImage>> {
        self.get_avatar(url).or_else(|| self.remote_media.lock().get(url))
    }

    fn get_avatar(&self, url: &str) -> Option<Arc<RenderImage>> {
        let key = canonical_avatar_cache_key(url);
        let mut av = self.remote_avatars.lock();
        av.get(&key).or_else(|| if key != url { av.get(url) } else { None })
    }

    /// The picture as the chat shows it: the one made for it, or the whole one when only that is here.
    pub fn get_remote_chat(&self, key: &str) -> Option<Arc<RenderImage>> {
        let small = self.remote_media.lock().get(&self.slot_of(key, PictureSize::Chat));
        small.or_else(|| self.get_remote(key))
    }

    /// The picture's own size, known as soon as either of its two sizes is here.
    pub fn natural_size(&self, key: &str) -> Option<(u32, u32)> {
        // The same order as `get_remote`: the size given is the one of the picture given.
        if let Some(face) = self.get_avatar(key) {
            let size = face.size(0);
            return Some((u32::from(size.width), u32::from(size.height)));
        }
        let chat_slot = self.slot_of(key, PictureSize::Chat);
        let media = self.remote_media.lock();
        media.natural_size(key).or_else(|| media.natural_size(&chat_slot))
    }

    /// Lets go of the whole picture, when the chat has its own of it.
    pub fn forget_whole(&self, key: &str) {
        let is_in_chat = self.remote_media.lock().natural_size(&self.slot_of(key, PictureSize::Chat)).is_some();
        if is_in_chat {
            self.drop_media_slot(key);
        }
    }

    /// Says how dense the screen is. On a denser one, the pictures of the chat are made again.
    pub fn set_screen_scale(&self, scale: f32) {
        let density = (scale.ceil() as u32).clamp(*CHAT_DENSITY.start(), *CHAT_DENSITY.end());
        self.chat_density.store(density, std::sync::atomic::Ordering::Relaxed);
    }

    fn chat_density(&self) -> u32 {
        self.chat_density.load(std::sync::atomic::Ordering::Relaxed)
    }

    /// Whether either size of this picture is here or on its way.
    fn has_media_slot(&self, key: &str) -> bool {
        let chat_slot = self.slot_of(key, PictureSize::Chat);
        let media = self.remote_media.lock();
        media.contains_key(key) || media.contains_key(&chat_slot)
    }

    /// Where a picture is kept. What failed and the raw bytes are under `key` alone, for both sizes.
    fn slot_of(&self, key: &str, size: PictureSize) -> String {
        Self::slot_at(key, size, self.chat_density())
    }

    fn slot_at(key: &str, size: PictureSize, density: u32) -> String {
        match size {
            PictureSize::Whole => key.to_string(),
            PictureSize::Chat => format!("{key}#chat{density}"),
        }
    }

    fn bounds_at(size: PictureSize, density: u32) -> Option<(u32, u32)> {
        (size == PictureSize::Chat).then(|| (CHAT_PICTURE_KEPT.0 * density, CHAT_PICTURE_KEPT.1 * density))
    }

    /// Takes the place of a picture about to be fetched; `None` when it is here or on its way. The
    /// whole picture serves the chat too. Gives the place and what the picture must fit in, both for the
    /// same density: the window may go to another screen at any moment.
    fn claim_media_slot(&self, key: &str, size: PictureSize) -> Option<(String, Option<(u32, u32)>)> {
        let density = self.chat_density();
        let slot = Self::slot_at(key, size, density);
        let mut evicted = Vec::new();
        {
            let mut media = self.remote_media.lock();
            if media.contains_key(key) || media.contains_key(&slot) {
                return None;
            }
            media.insert(slot.clone(), None, &mut evicted);
        }
        self.retire(evicted);
        Some((slot, Self::bounds_at(size, density)))
    }

    /// Keeps a fetched picture. One that was small enough, or that moves, is the whole one already.
    /// One let go while it was on its way, the viewer closed, is not kept.
    fn settle_media_slot(&self, key: &str, slot: String, decoded: Decoded) {
        self.failed.lock().clear(key);
        let to = if decoded.is_reduced { slot.clone() } else { key.to_string() };
        let mut evicted = Vec::new();
        {
            let mut media = self.remote_media.lock();
            if !media.contains_key(&slot) {
                return;
            }
            if to != slot {
                media.remove(&slot, &mut evicted);
            }
            media.insert(to.clone(), Some(decoded.image), &mut evicted);
            if let Some(entry) = media.entries.get_mut(&to) {
                entry.natural = Some(decoded.natural);
            }
        }
        self.retire(evicted);
    }

    /// Keeps pictures pushed out of a cache until the window lets go of them (`take_retired_images`).
    fn retire(&self, evicted: Vec<Arc<RenderImage>>) {
        if !evicted.is_empty() {
            self.retired.lock().extend(evicted);
        }
    }

    /// Forgets that a picture was asked for, so it can be asked again.
    fn drop_media_slot(&self, key: &str) {
        let mut evicted = Vec::new();
        self.remote_media.lock().remove(key, &mut evicted);
        self.retire(evicted);
    }

    /// Ends an avatar's download: its picture kept, or its place freed when there is none. False, and nothing changed,
    /// when the avatars were cleared (`epoch`) since it was asked.
    fn settle_avatar_slot(&self, epoch: u64, key: &str, image: Option<Arc<RenderImage>>) -> bool {
        let mut cache = self.remote_avatars.lock();
        if self.avatar_epoch.load(std::sync::atomic::Ordering::SeqCst) != epoch {
            return false;
        }
        let mut evicted = Vec::new();
        match image {
            Some(image) => cache.insert(key.to_string(), Some(image), &mut evicted),
            None => cache.remove(key, &mut evicted),
        }
        self.bump_avatar_revision();
        self.retire(evicted);
        true
    }

    pub fn cache_remote(&self, url: String, image: Arc<RenderImage>) {
        self.failed.lock().clear(&url);
        let mut evicted = Vec::new();
        self.remote_media.lock().insert(url, Some(image), &mut evicted);
        self.retire(evicted);
    }

    pub fn cache_remote_avatar(&self, url_or_key: String, image: Arc<RenderImage>) {
        let key = canonical_avatar_cache_key(&url_or_key);
        {
            let mut failed = self.failed.lock();
            failed.clear(&url_or_key);
            if key != url_or_key {
                failed.clear(&key);
            }
        }
        let mut evicted = Vec::new();
        self.remote_avatars.lock().insert(key, Some(image), &mut evicted);
        self.bump_avatar_revision();
        self.retire(evicted);
    }

    /// Drain evicted GPU images so the UI pump can release their atlas entries via `window.drop_image`.
    pub fn take_retired_images(&self) -> Vec<Arc<RenderImage>> {
        std::mem::take(&mut *self.retired.lock())
    }

    /// Clear transient network failure backoffs (called on reconnect) while keeping permanent 404 entries.
    pub fn clear_transient_failures(&self) {
        self.failed.lock().clear_transient();
    }

    /// Purge all decrypted E2EE images & raw bytes from memory on logout or account switch and advance
    /// `e2ee_epoch` under `e2ee_cache_lock` so in-flight decrypt tasks from the prior session can never
    /// repopulate the cache after logout (zero TOCTOU race).
    pub fn clear_decrypted_cache(&self) {
        let _e2ee_guard = self.e2ee_cache_lock.lock();
        self.e2ee_epoch
            .fetch_add(1, std::sync::atomic::Ordering::SeqCst);
        let mut evicted = Vec::new();
        {
            let mut media = self.remote_media.lock();
            let keys: Vec<String> = media
                .entries
                .keys()
                .filter(|k| k.starts_with("e2ee:"))
                .cloned()
                .collect();
            for k in keys {
                media.remove(&k, &mut evicted);
            }
        }
        self.retire(evicted);
        self.remote_bytes
            .lock()
            .retain(|k, _| !k.starts_with("e2ee:"));
        self.failed
            .lock()
            .entries
            .retain(|k, _| !k.starts_with("e2ee:"));
    }

    pub fn cache_remote_bytes(&self, url: String, raw: Vec<u8>) {
        if raw.len() > MAX_REMOTE_BYTES_SINGLE {
            return;
        }
        let mut bmap = self.remote_bytes.lock();
        if bmap.len() >= MAX_REMOTE_BYTES_ENTRIES && !bmap.contains_key(&url) {
            if let Some(evict) = bmap.keys().find(|k| *k != &url).cloned() {
                bmap.remove(&evict);
            }
        }
        bmap.insert(url, raw);
    }

    /// Whether this picture was asked for, here already or not.
    pub fn remote_asked(&self, url: &str) -> bool {
        self.has_media_slot(url) || self.failed.lock().should_skip(url, std::time::Instant::now())
    }

    pub fn get_remote_bytes(&self, url: &str) -> Option<Vec<u8>> {
        self.remote_bytes.lock().get(url).cloned()
    }

    /// Synchronously read a cached avatar from RAM or the bounded local disk cache (no network I/O).
    /// Used by one-shot OS notifications so cold-start alerts reuse persisted custom avatars immediately.
    pub fn get_or_load_cached_avatar(&self, url: &str) -> Option<Arc<RenderImage>> {
        let cache_key = canonical_avatar_cache_key(url);
        let epoch = {
            let mut av = self.remote_avatars.lock();
            if let Some(im) = av.get(&cache_key) {
                return Some(im);
            }
            if cache_key != url {
                if let Some(im) = av.get(url) {
                    return Some(im);
                }
            }
            self.avatar_epoch.load(std::sync::atomic::Ordering::SeqCst)
        };
        if !is_content_addressed_avatar_key(&cache_key) {
            return None;
        }
        let dir = self.disk_avatar_dir.as_ref()?;
        let raw = {
            let _disk_guard = self.disk_cache_lock.lock();
            if self.avatar_epoch.load(std::sync::atomic::Ordering::SeqCst) != epoch {
                return None;
            }
            read_avatar_disk_cache(dir, &cache_key)?
        };
        match decode_avatar_to_render_image(&raw) {
            Some(im) => {
                let mut evicted = Vec::new();
                let mut inserted = false;
                {
                    let mut av = self.remote_avatars.lock();
                    if self.avatar_epoch.load(std::sync::atomic::Ordering::SeqCst) == epoch {
                        av.insert(cache_key, Some(im.clone()), &mut evicted);
                        self.bump_avatar_revision();
                        inserted = true;
                    }
                }
                self.retire(evicted);
                inserted.then_some(im)
            }
            None => {
                let _disk_guard = self.disk_cache_lock.lock();
                if self.avatar_epoch.load(std::sync::atomic::Ordering::SeqCst) == epoch {
                    remove_avatar_disk_cache(dir, &cache_key);
                }
                None
            }
        }
    }

    /// Clear cached remote avatars in RAM and on disk (invoked on sign-out for account privacy).
    /// Holds `disk_cache_lock` across the `avatar_epoch` bump and disk wipe (consistent lock order:
    /// `disk_cache_lock` -> `remote_avatars`) so no new-epoch reader can read an un-wiped file and
    /// no old-epoch writer can persist after sign-out, then wakes all pending waiters.
    pub fn clear_avatar_cache(&self) {
        let mut evicted = Vec::new();
        let drained_waiters: Vec<Box<dyn FnOnce() + Send>>;
        {
            let _disk_guard = self.disk_cache_lock.lock();
            {
                let mut cache = self.remote_avatars.lock();
                self.avatar_epoch
                    .fetch_add(1, std::sync::atomic::Ordering::SeqCst);
                self.bump_avatar_revision();
                drained_waiters = self
                    .avatar_waiters
                    .lock()
                    .drain()
                    .flat_map(|(_, list)| list)
                    .collect();
                let keys: Vec<String> = cache.entries.keys().cloned().collect();
                for k in keys {
                    cache.remove(&k, &mut evicted);
                }
            }
            if let Some(dir) = self.disk_avatar_dir.as_ref() {
                clear_avatar_disk_cache_dir(dir);
            }
        }
        self.retire(evicted);
        self.failed.lock().entries.clear();
        for cb in drained_waiters {
            cb();
        }
    }

    fn wake_avatar_waiters(&self, cache_key: &str) {
        let callbacks = self.avatar_waiters.lock().remove(cache_key);
        if let Some(list) = callbacks {
            for cb in list {
                cb();
            }
        }
    }

    /// Register an `on_ready` callback for an in-flight key. Returns `false` if the bounded cap
    /// is full so the caller degrades cleanly instead of staying in `Loading` without a wakeup.
    fn register_avatar_waiter<F>(&self, cache_key: String, on_ready: F) -> bool
    where
        F: FnOnce() + Send + 'static,
    {
        let mut waiters = self.avatar_waiters.lock();
        let list = waiters.entry(cache_key).or_default();
        if list.len() >= MAX_AVATAR_WAITERS_PER_KEY {
            return false;
        }
        list.push(Box::new(on_ready));
        true
    }

    /// Query or start a deduplicated disk-backed + HTTP fetch for a remote avatar URL.
    ///
    /// Returns:
    /// - `AvatarFetchState::Ready(img)` when already decoded in RAM (including cross-server hits).
    /// - `AvatarFetchState::Loading` while disk/HTTP fetch is in flight (caller renders a neutral
    ///   surface instead of flashing a wrong default portrait or icon).
    /// - `AvatarFetchState::Failed` when the URL is rejected or currently in failure backoff.
    pub fn avatar_fetch_state<F>(
        self: &Arc<Self>,
        url: String,
        client: reqwest::Client,
        on_ready: F,
    ) -> AvatarFetchState
    where
        F: FnOnce() + Send + 'static,
    {
        if !is_safe_remote_media_url(&url) {
            return AvatarFetchState::Failed;
        }
        let cache_key = canonical_avatar_cache_key(&url);
        let epoch: u64;
        {
            let mut cache = self.remote_avatars.lock();
            // Sample `avatar_epoch` strictly inside the `remote_avatars` lock (same lock taken by
            // `clear_avatar_cache`) so a placeholder can NEVER be tagged with a stale epoch.
            epoch = self.avatar_epoch.load(std::sync::atomic::Ordering::SeqCst);
            if let Some(im) = cache.get(&cache_key) {
                return AvatarFetchState::Ready(im);
            }
            if cache.contains_key(&cache_key) {
                return if self.register_avatar_waiter(cache_key, on_ready) {
                    AvatarFetchState::Loading
                } else {
                    AvatarFetchState::Failed
                };
            }
            // Key failure backoff strictly by exact URL so a 404 or outage on one space NEVER
            // poisons another space or Home serving the same 32-hex file ID.
            if self.failed.lock().should_skip(&url, std::time::Instant::now()) {
                return AvatarFetchState::Failed;
            }
            let mut evicted = Vec::new();
            cache.insert(cache_key.clone(), None, &mut evicted);
            let _ = self.register_avatar_waiter(cache_key.clone(), on_ready);
            drop(cache);
            self.retire(evicted);
        }
        let Ok(rt_handle) = tokio::runtime::Handle::try_current() else {
            let mut evicted = Vec::new();
            self.remote_avatars.lock().remove(&cache_key, &mut evicted);
            self.avatar_waiters.lock().remove(&cache_key);
            self.retire(evicted);
            return AvatarFetchState::Failed;
        };
        let lib = self.clone();
        let disk_dir = self.disk_avatar_dir.clone();
        rt_handle.spawn(async move {
            let is_current = || {
                lib.avatar_epoch.load(std::sync::atomic::Ordering::SeqCst) == epoch
            };
            let disk_eligible = is_content_addressed_avatar_key(&cache_key);
            // 1. Sub-millisecond bounded local disk cache hit for content-addressed 32-hex IDs.
            if disk_eligible {
                if let Some(dir) = disk_dir.clone() {
                    let key_for_disk = cache_key.clone();
                    let lib_for_disk = lib.clone();
                    let disk_decoded = tokio::task::spawn_blocking(move || {
                        let raw = {
                            let _disk_guard = lib_for_disk.disk_cache_lock.lock();
                            if lib_for_disk
                                .avatar_epoch
                                .load(std::sync::atomic::Ordering::SeqCst)
                                != epoch
                            {
                                return None;
                            }
                            read_avatar_disk_cache(&dir, &key_for_disk)?
                        };
                        match decode_avatar_with_tone(&raw) {
                            Some(pair) => Some(pair),
                            None => {
                                let _disk_guard = lib_for_disk.disk_cache_lock.lock();
                                if lib_for_disk
                                    .avatar_epoch
                                    .load(std::sync::atomic::Ordering::SeqCst)
                                    == epoch
                                {
                                    remove_avatar_disk_cache(&dir, &key_for_disk);
                                }
                                None
                            }
                        }
                    })
                    .await
                    .ok()
                    .flatten();
                    if let Some((img, tone)) = disk_decoded {
                        lib.record_remote_tone(&cache_key, tone);
                        if lib.settle_avatar_slot(epoch, &cache_key, Some(img)) {
                            lib.failed.lock().clear(&url);
                            lib.wake_avatar_waiters(&cache_key);
                        }
                        return;
                    }
                }
            }

            // 2. Network fetch under global concurrency semaphore, persisted atomically to disk.
            let Ok(_permit) = REMOTE_IMAGE_SEM.acquire().await else {
                if lib.settle_avatar_slot(epoch, &cache_key, None) {
                    lib.wake_avatar_waiters(&cache_key);
                }
                return;
            };
            if !is_current() {
                return;
            }
            let fetched = fetch_bounded_image(&client, &url).await;
            if !is_current() {
                return;
            }
            match fetched {
                Ok(bytes) => {
                    let disk_dir_save = disk_dir.clone();
                    let key_for_save = cache_key.clone();
                    let lib_for_save = lib.clone();
                    let decoded = tokio::task::spawn_blocking(move || {
                        let (im, tone) = decode_avatar_with_tone(&bytes)?;
                        if disk_eligible {
                            if let Some(dir) = disk_dir_save {
                                // Hold `disk_cache_lock` across epoch check + write so a concurrent
                                // `clear_avatar_cache` never races with disk persistence.
                                let _disk_guard = lib_for_save.disk_cache_lock.lock();
                                if lib_for_save
                                    .avatar_epoch
                                    .load(std::sync::atomic::Ordering::SeqCst)
                                    != epoch
                                {
                                    return None;
                                }
                                let _ = write_avatar_disk_cache_bounded(
                                    &dir,
                                    &key_for_save,
                                    &bytes,
                                    AVATAR_DISK_CACHE_MAX_FILES,
                                    AVATAR_DISK_CACHE_MAX_BYTES,
                                );
                            }
                        }
                        Some((im, tone))
                    })
                    .await
                    .ok()
                    .flatten();
                    if let Some((img, tone)) = decoded {
                        lib.record_remote_tone(&cache_key, tone);
                        if lib.settle_avatar_slot(epoch, &cache_key, Some(img)) {
                            lib.failed.lock().clear(&url);
                            lib.wake_avatar_waiters(&cache_key);
                        }
                    } else {
                        if lib.settle_avatar_slot(epoch, &cache_key, None) {
                            lib.failed.lock().record_failure(
                                url,
                                FetchFailureKind::Permanent,
                                std::time::Instant::now(),
                            );
                            lib.wake_avatar_waiters(&cache_key);
                        }
                    }
                }
                Err(kind) => {
                    if lib.settle_avatar_slot(epoch, &cache_key, None) {
                        lib.failed
                            .lock()
                            .record_failure(url, kind, std::time::Instant::now());
                        lib.wake_avatar_waiters(&cache_key);
                    }
                }
            }
        });
        AvatarFetchState::Loading
    }

    /// Trigger a background HTTP fetch for a remote avatar URL (square-cropped) and invoke `on_ready` to repaint.
    pub fn ensure_remote_avatar<F>(self: &Arc<Self>, url: String, client: reqwest::Client, on_ready: F)
    where
        F: FnOnce() + Send + 'static,
    {
        let _ = self.avatar_fetch_state(url, client, on_ready);
    }

    /// Trigger a background HTTP fetch for a remote image URL (if not already requested) and invoke `on_ready` to repaint.
    pub fn ensure_remote<F>(self: &Arc<Self>, url: String, client: reqwest::Client, on_ready: F)
    where
        F: FnOnce() + Send + 'static,
    {
        self.ensure_remote_sized(url, PictureSize::Whole, client, on_ready);
    }

    /// The same, for the size it is shown at. Its bytes are not asked twice while they are kept.
    pub fn ensure_remote_sized<F>(self: &Arc<Self>, url: String, size: PictureSize, client: reqwest::Client, on_ready: F)
    where
        F: FnOnce() + Send + 'static,
    {
        if !is_safe_remote_media_url(&url) {
            return;
        }
        if self.failed.lock().should_skip(&url, std::time::Instant::now()) {
            return;
        }
        let Some((slot, bounds)) = self.claim_media_slot(&url, size) else {
            return;
        };
        let lib = self.clone();
        tokio::spawn(async move {
            let Ok(_permit) = REMOTE_IMAGE_SEM.acquire().await else {
                lib.drop_media_slot(&slot);
                return;
            };
            let fetched = match lib.get_remote_bytes(&url) {
                Some(kept) => Ok(kept),
                None => fetch_bounded_image(&client, &url).await,
            };
            match fetched {
                Ok(bytes) => {
                    let for_decode = bytes.clone();
                    let decoded = tokio::task::spawn_blocking(move || {
                        decode_within(&for_decode, bounds)
                    })
                    .await
                    .ok()
                    .flatten();
                    if let Some(decoded) = decoded {
                        lib.cache_remote_bytes(url.clone(), bytes);
                        lib.settle_media_slot(&url, slot, decoded);
                        on_ready();
                    } else {
                        lib.drop_media_slot(&slot);
                        lib.failed.lock().record_failure(
                            url,
                            FetchFailureKind::Permanent,
                            std::time::Instant::now(),
                        );
                        on_ready();
                    }
                }
                Err(kind) => {
                    lib.drop_media_slot(&slot);
                    lib.failed
                        .lock()
                        .record_failure(url, kind, std::time::Instant::now());
                    on_ready();
                }
            }
        });
    }

    /// Clear cached failure state for a specific media cache key so user retry re-fetches immediately.
    pub fn clear_failed_key(&self, key: &str) {
        self.failed.lock().clear(key);
    }

    /// Clear any cached failure state for a decrypted attachment URL (e.g. after epoch keys arrive).
    pub fn clear_decrypted_failure(&self, url: &str) {
        let cache_key = format!("e2ee:{url}");
        self.failed.lock().clear(&cache_key);
    }

    /// Trigger a background HTTP fetch for an E2EE opaque attachment URL, decrypt its ciphertext bytes
    /// on a blocking worker via `decrypt`, decode the plaintext image into a GPU `RenderImage`,
    /// and cache both decrypted raw bytes and GPU texture strictly in memory under an isolated
    /// `e2ee:` cache namespace (so plain fetches can never collide with or poison decrypted images).
    pub fn ensure_remote_decrypted<D, F>(
        self: &Arc<Self>,
        url: String,
        size: PictureSize,
        client: reqwest::Client,
        decrypt: D,
        on_ready: F,
    ) where
        D: FnOnce(Vec<u8>) -> Option<Vec<u8>> + Send + 'static,
        F: FnOnce() + Send + 'static,
    {
        if !is_safe_remote_media_url(&url) {
            return;
        }
        let cache_key = format!("e2ee:{url}");
        if self
            .failed
            .lock()
            .should_skip(&cache_key, std::time::Instant::now())
        {
            return;
        }
        let (epoch, slot, bounds) = {
            let _e2ee_guard = self.e2ee_cache_lock.lock();
            let ep = self.e2ee_epoch.load(std::sync::atomic::Ordering::SeqCst);
            let Some((slot, bounds)) = self.claim_media_slot(&cache_key, size) else {
                return;
            };
            (ep, slot, bounds)
        };
        let lib = self.clone();
        tokio::spawn(async move {
            let Ok(_permit) = REMOTE_IMAGE_SEM.acquire().await else {
                let _e2ee_guard = lib.e2ee_cache_lock.lock();
                if lib.e2ee_epoch.load(std::sync::atomic::Ordering::SeqCst) == epoch {
                    lib.drop_media_slot(&slot);
                }
                drop(_e2ee_guard);
                on_ready();
                return;
            };
            // Kept bytes are the picture itself, decrypted already.
            let kept = lib.get_remote_bytes(&cache_key);
            let is_kept = kept.is_some();
            let fetched = match kept {
                Some(plain) => Ok(plain),
                None => fetch_bounded_image(&client, &url).await,
            };
            if lib.e2ee_epoch.load(std::sync::atomic::Ordering::SeqCst) != epoch {
                on_ready();
                return;
            }
            match fetched {
                Ok(bytes) => {
                    let joined = tokio::task::spawn_blocking(move || {
                        let plain = if is_kept { bytes } else { decrypt(bytes)? };
                        let img = decode_within(&plain, bounds)?;
                        Some((plain, img))
                    })
                    .await;
                    match joined {
                        Ok(Some((plain, img))) => {
                            let _e2ee_guard = lib.e2ee_cache_lock.lock();
                            if lib.e2ee_epoch.load(std::sync::atomic::Ordering::SeqCst) == epoch {
                                lib.cache_remote_bytes(cache_key.clone(), plain);
                                lib.settle_media_slot(&cache_key, slot, img);
                            }
                            drop(_e2ee_guard);
                            on_ready();
                        }
                        Ok(None) | Err(_) => {
                            let _e2ee_guard = lib.e2ee_cache_lock.lock();
                            if lib.e2ee_epoch.load(std::sync::atomic::Ordering::SeqCst) == epoch {
                                lib.drop_media_slot(&slot);
                                // Treat decrypt/decode failure as Transient so attachments rendered before
                                // MLS epoch keys finish syncing recover cleanly without a full restart.
                                lib.failed.lock().record_failure(
                                    cache_key,
                                    FetchFailureKind::Transient,
                                    std::time::Instant::now(),
                                );
                            }
                            drop(_e2ee_guard);
                            on_ready();
                        }
                    }
                }
                Err(kind) => {
                    let _e2ee_guard = lib.e2ee_cache_lock.lock();
                    if lib.e2ee_epoch.load(std::sync::atomic::Ordering::SeqCst) == epoch {
                        lib.drop_media_slot(&slot);
                        lib.failed
                            .lock()
                            .record_failure(cache_key, kind, std::time::Instant::now());
                    }
                    drop(_e2ee_guard);
                    on_ready();
                }
            }
        });
    }
}

/// Render one of the embedded Rooftop Blade SVG icons at an exact pixel size and tint color (`flex: none`).
pub fn icon(name: &str, size_px: f32, color: Rgba) -> Svg {
    svg()
        .path(SharedString::from(format!("icons/{name}.svg")))
        .flex_shrink_0()
        .size(px(size_px))
        .text_color(color)
}

/// Render a Rooftop brand SVG asset (`rooftop-r-glyph`, `rooftop-logo-light`, `rooftop-logo-dark`, `rooftop-mark`).
pub fn brand_svg(name: &str, w: f32, h: f32) -> Svg {
    svg()
        .path(SharedString::from(format!("brand/{name}.svg")))
        .w(px(w))
        .h(px(h))
        .text_color(gpui::rgb(0xFFFFFF))
}

#[cfg(test)]
mod tests;
