//! Pictures that ship with the app: badges, crates, ambiances.
use super::*;

/// Bundled Early Adopter '26 double-sided pixel-art badge (front R, hover flip, continuous spin).
pub(super) const EARLY26_FRONT_BYTES: &[u8] = include_bytes!("../../../../assets/badges-native/early26-front-r-64px.png");

pub(super) const EARLY26_HOVER_BYTES: &[u8] = include_bytes!("../../../../assets/badges-native/early26-flip-hover-64px.webp");

pub(super) const EARLY26_SPIN_BYTES: &[u8] = include_bytes!("../../../../assets/badges-native/early26-spin-64px.webp");

/// Bundled Out 4 Blood double-sided pixel-art badge (front O4B, hover flip to zombie, continuous spin).
pub(super) const O4B_BADGE_FRONT_BYTES: &[u8] = include_bytes!("../../../../assets/badges-native/o4b-front-64px.png");

pub(super) const O4B_BADGE_HOVER_BYTES: &[u8] = include_bytes!("../../../../assets/badges-native/o4b-flip-hover-64px.webp");

pub(super) const O4B_BADGE_SPIN_BYTES: &[u8] = include_bytes!("../../../../assets/badges-native/o4b-spin-64px.webp");

/// Bundled Werewolf double-sided pixel-art badge (Moon Silver bezel, chibi wolf front, Full Moon verso).
pub(super) const WEREWOLF_BADGE_FRONT_BYTES: &[u8] = include_bytes!("../../../../assets/badges-native/werewolf-front-64px.png");

pub(super) const WEREWOLF_BADGE_HOVER_BYTES: &[u8] = include_bytes!("../../../../assets/badges-native/werewolf-flip-hover-64px.webp");

pub(super) const WEREWOLF_BADGE_SPIN_BYTES: &[u8] = include_bytes!("../../../../assets/badges-native/werewolf-spin-64px.webp");

/// Bundled Rooftop Collector Lootbox 3D stills (single source shared with the web app).
pub(super) const LOOTBOX_CLOSED_BYTES: &[u8] = include_bytes!("../../../../../../clients/web/public/assets/loot/lootbox-closed.webp");

pub(super) const LOOTBOX_CRACKED_BYTES: &[u8] = include_bytes!("../../../../../../clients/web/public/assets/loot/lootbox-cracked.webp");

pub(super) const LOOTBOX_OPEN_BYTES: &[u8] = include_bytes!("../../../../../../clients/web/public/assets/loot/lootbox-open.webp");

pub(super) const LOOTBOX_OPEN_EMPTY_BYTES: &[u8] = include_bytes!("../../../../../../clients/web/public/assets/loot/lootbox-open-empty.webp");

/// Bundled Rooftop 3D DA Ambiance wallpapers (single canonical source shared with Web/Mobile).
pub(super) const AMBIANCE_NUIT_BYTES: &[u8] = include_bytes!("../../../../../../clients/web/public/assets/ambiances/nuit.webp");

pub(super) const AMBIANCE_CREPUSCULE_BYTES: &[u8] = include_bytes!("../../../../../../clients/web/public/assets/ambiances/crepuscule.webp");

pub(super) const AMBIANCE_PLUIE_BYTES: &[u8] = include_bytes!("../../../../../../clients/web/public/assets/ambiances/pluie.webp");

pub(super) const AMBIANCE_MATIN_BYTES: &[u8] = include_bytes!("../../../../../../clients/web/public/assets/ambiances/matin.webp");

/// Crisp preset thumbnail used inside Settings and the Ambiances live preview popover.
pub fn ambiance_preset_image(kind: rooftop_core::ambiance::AmbianceKind) -> Option<Arc<RenderImage>> {
    use rooftop_core::ambiance::AmbianceKind;
    static NUIT: std::sync::OnceLock<Option<Arc<RenderImage>>> = std::sync::OnceLock::new();
    static CREPUSCULE: std::sync::OnceLock<Option<Arc<RenderImage>>> = std::sync::OnceLock::new();
    static PLUIE: std::sync::OnceLock<Option<Arc<RenderImage>>> = std::sync::OnceLock::new();
    static MATIN: std::sync::OnceLock<Option<Arc<RenderImage>>> = std::sync::OnceLock::new();
    match kind {
        AmbianceKind::Nuit => cached_badge(&NUIT, AMBIANCE_NUIT_BYTES),
        AmbianceKind::Crepuscule => cached_badge(&CREPUSCULE, AMBIANCE_CREPUSCULE_BYTES),
        AmbianceKind::Pluie => cached_badge(&PLUIE, AMBIANCE_PLUIE_BYTES),
        AmbianceKind::Matin => cached_badge(&MATIN, AMBIANCE_MATIN_BYTES),
        AmbianceKind::None | AmbianceKind::Custom => None,
    }
}

/// Import a user image into an explicit bounded destination (`<= 1920x1080`, `<= 2 MB`),
/// measuring bottom-45% luminance for automatic contrast protection.
pub fn import_custom_ambiance_file_to(
    src: &std::path::Path,
    dest: &std::path::Path,
) -> Result<(Arc<CustomAmbianceImage>, f32), String> {
    use rooftop_core::ambiance::{
        AMBIANCE_CUSTOM_MAX_BYTES, AMBIANCE_CUSTOM_MAX_INPUT_BYTES,
        fit_custom_dimensions, measure_message_zone_luminance,
    };
    let meta = std::fs::metadata(src).map_err(|e| format!("read_meta: {e}"))?;
    if meta.len() as usize > AMBIANCE_CUSTOM_MAX_INPUT_BYTES {
        return Err("input_too_large".to_string());
    }
    let raw = std::fs::read(src).map_err(|e| format!("read_file: {e}"))?;
    if raw.len() > AMBIANCE_CUSTOM_MAX_INPUT_BYTES {
        return Err("input_too_large".to_string());
    }
    let dyn_img = load_oriented_image(&raw)
        .or_else(|| image::load_from_memory(&raw).ok())
        .ok_or_else(|| "decode_failed".to_string())?;
    let (tw, th) = fit_custom_dimensions(dyn_img.width(), dyn_img.height());
    let resized = if tw != dyn_img.width() || th != dyn_img.height() {
        dyn_img.resize_exact(tw, th, image::imageops::FilterType::Lanczos3)
    } else {
        dyn_img
    };

    // Measure bottom-45% luminance on a compact 64x36 sample.
    let sample = resized
        .resize_exact(64, 36, image::imageops::FilterType::Triangle)
        .to_rgba8();
    let luma = measure_message_zone_luminance(sample.as_raw(), 64, 36);

    // Encode bounded JPEG <= 2 MB stepping quality down if needed.
    let rgb_img = resized.to_rgb8();
    let mut encoded: Option<Vec<u8>> = None;
    for q in [86u8, 76, 64, 50] {
        let mut out = Vec::new();
        let mut enc = image::codecs::jpeg::JpegEncoder::new_with_quality(&mut out, q);
        if enc.encode_image(&rgb_img).is_ok() && !out.is_empty() && out.len() <= AMBIANCE_CUSTOM_MAX_BYTES {
            encoded = Some(out);
            break;
        }
    }
    let bytes = encoded.ok_or_else(|| "encode_too_large".to_string())?;
    let custom_img = Arc::new(
        CustomAmbianceImage::from_encoded_bytes(&bytes)
            .ok_or_else(|| "render_decode_failed".to_string())?,
    );

    if let Some(parent) = dest.parent() {
        std::fs::create_dir_all(parent).map_err(|e| format!("mkdir: {e}"))?;
    }
    let tmp = dest.with_extension("jpg.tmp");
    std::fs::write(&tmp, &bytes).map_err(|e| format!("write_tmp: {e}"))?;
    std::fs::rename(&tmp, dest).map_err(|e| {
        let _ = std::fs::remove_file(&tmp);
        format!("rename: {e}")
    })?;

    Ok((custom_img, luma))
}

/// Import a user image as a bounded custom ambiance backdrop (`<= 1920x1080`, `<= 2 MB`),
/// measuring bottom-45% luminance for automatic contrast protection and saving atomically to config.
pub fn import_custom_ambiance_file(src: &std::path::Path) -> Result<(Arc<CustomAmbianceImage>, f32), String> {
    import_custom_ambiance_file_to(src, &rooftop_core::ambiance::custom_ambiance_path())
}

/// Outcome of loading a previously saved custom ambiance wallpaper from disk.
pub enum SavedAmbianceLoad {
    Loaded(Arc<CustomAmbianceImage>),
    NotFound,
    /// Permanent corruption or oversize file: caller should clear and reset to `None`.
    Corrupt(String),
    /// Transient OS I/O error (e.g. file lock): preserve user setting without wiping it.
    TransientError(String),
}

/// Load a previously saved custom ambiance image, distinguishing absent, permanently corrupt,
/// and transient I/O errors so transient locks never wipe user settings while corrupt files recover cleanly.
pub fn load_saved_custom_ambiance() -> SavedAmbianceLoad {
    let path = rooftop_core::ambiance::custom_ambiance_path();
    let meta = match std::fs::metadata(&path) {
        Ok(m) => m,
        Err(err) if err.kind() == std::io::ErrorKind::NotFound => return SavedAmbianceLoad::NotFound,
        Err(err) => return SavedAmbianceLoad::TransientError(format!("meta: {err}")),
    };
    if meta.len() == 0 || (meta.len() as usize) > rooftop_core::ambiance::AMBIANCE_CUSTOM_MAX_BYTES {
        return SavedAmbianceLoad::Corrupt(format!("invalid_size: {}", meta.len()));
    }
    let bytes = match std::fs::read(&path) {
        Ok(b) => b,
        Err(err) if err.kind() == std::io::ErrorKind::NotFound => return SavedAmbianceLoad::NotFound,
        Err(err) => return SavedAmbianceLoad::TransientError(format!("read: {err}")),
    };
    match CustomAmbianceImage::from_encoded_bytes(&bytes) {
        Some(img) => SavedAmbianceLoad::Loaded(Arc::new(img)),
        None => SavedAmbianceLoad::Corrupt("decode_failed".to_string()),
    }
}

/// Remove any stored custom ambiance image from local config.
pub fn clear_saved_custom_ambiance() {
    let _ = std::fs::remove_file(rooftop_core::ambiance::custom_ambiance_path());
}

pub fn lootbox_closed_image() -> Option<Arc<RenderImage>> {
    static IMG: std::sync::OnceLock<Option<Arc<RenderImage>>> = std::sync::OnceLock::new();
    cached_badge(&IMG, LOOTBOX_CLOSED_BYTES)
}

pub fn lootbox_cracked_image() -> Option<Arc<RenderImage>> {
    static IMG: std::sync::OnceLock<Option<Arc<RenderImage>>> = std::sync::OnceLock::new();
    cached_badge(&IMG, LOOTBOX_CRACKED_BYTES)
}

pub fn lootbox_open_image() -> Option<Arc<RenderImage>> {
    static IMG: std::sync::OnceLock<Option<Arc<RenderImage>>> = std::sync::OnceLock::new();
    cached_badge(&IMG, LOOTBOX_OPEN_BYTES)
}

pub fn lootbox_open_empty_image() -> Option<Arc<RenderImage>> {
    static IMG: std::sync::OnceLock<Option<Arc<RenderImage>>> = std::sync::OnceLock::new();
    cached_badge(&IMG, LOOTBOX_OPEN_EMPTY_BYTES)
}

pub(super) fn cached_badge(slot: &'static std::sync::OnceLock<Option<Arc<RenderImage>>>, bytes: &'static [u8]) -> Option<Arc<RenderImage>> {
    slot.get_or_init(|| decode_bytes_to_render_image(bytes)).clone()
}

/// Static front frame (`R` collector pin) for idle rows in the member list.
pub fn early26_front_image() -> Option<Arc<RenderImage>> {
    static IMG: std::sync::OnceLock<Option<Arc<RenderImage>>> = std::sync::OnceLock::new();
    cached_badge(&IMG, EARLY26_FRONT_BYTES)
}

/// Immediate flip (`R -> 1st`) animated WebP shown while hovering a member row.
pub fn early26_hover_image() -> Option<Arc<RenderImage>> {
    static IMG: std::sync::OnceLock<Option<Arc<RenderImage>>> = std::sync::OnceLock::new();
    cached_badge(&IMG, EARLY26_HOVER_BYTES)
}

/// Continuous slow double-sided spin (`R <-> 1st`) animated WebP shown on profile cards.
pub fn early26_spin_image() -> Option<Arc<RenderImage>> {
    static IMG: std::sync::OnceLock<Option<Arc<RenderImage>>> = std::sync::OnceLock::new();
    cached_badge(&IMG, EARLY26_SPIN_BYTES)
}

/// Static front frame (`O4B` crimson iron pin) for idle rows in the member list.
pub fn o4b_badge_front_image() -> Option<Arc<RenderImage>> {
    static IMG: std::sync::OnceLock<Option<Arc<RenderImage>>> = std::sync::OnceLock::new();
    cached_badge(&IMG, O4B_BADGE_FRONT_BYTES)
}

/// Immediate flip (`O4B -> Zombie`) animated WebP shown while hovering a member row.
pub fn o4b_badge_hover_image() -> Option<Arc<RenderImage>> {
    static IMG: std::sync::OnceLock<Option<Arc<RenderImage>>> = std::sync::OnceLock::new();
    cached_badge(&IMG, O4B_BADGE_HOVER_BYTES)
}

/// Continuous slow double-sided spin (`O4B <-> Zombie`) animated WebP shown on profile cards and Loot.
pub fn o4b_badge_spin_image() -> Option<Arc<RenderImage>> {
    static IMG: std::sync::OnceLock<Option<Arc<RenderImage>>> = std::sync::OnceLock::new();
    cached_badge(&IMG, O4B_BADGE_SPIN_BYTES)
}

/// Static front frame (`Werewolf` Moon Silver pin) for idle rows in the member list.
pub fn werewolf_badge_front_image() -> Option<Arc<RenderImage>> {
    static IMG: std::sync::OnceLock<Option<Arc<RenderImage>>> = std::sync::OnceLock::new();
    cached_badge(&IMG, WEREWOLF_BADGE_FRONT_BYTES)
}

/// Immediate flip (`Wolf -> Full Moon`) animated WebP shown while hovering a member row.
pub fn werewolf_badge_hover_image() -> Option<Arc<RenderImage>> {
    static IMG: std::sync::OnceLock<Option<Arc<RenderImage>>> = std::sync::OnceLock::new();
    cached_badge(&IMG, WEREWOLF_BADGE_HOVER_BYTES)
}

/// Continuous slow double-sided spin (`Wolf <-> Full Moon`) animated WebP shown on profile cards and Loot.
pub fn werewolf_badge_spin_image() -> Option<Arc<RenderImage>> {
    static IMG: std::sync::OnceLock<Option<Arc<RenderImage>>> = std::sync::OnceLock::new();
    cached_badge(&IMG, WEREWOLF_BADGE_SPIN_BYTES)
}
