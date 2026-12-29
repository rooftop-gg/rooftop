//! Cross-platform Ambiances contract mirrored from `shared/ambiances.ts`.
//!
//! One ambiance binds a built-in Rooftop 3D scene (or bounded local custom image) with its base
//! palette, a curated status-safe accent, and a single calibrated Intensity curve (`0..=100`) that
//! preserves WCAG AA+ chat readability even on bright or dark custom uploads.

use serde::{Deserialize, Serialize};
use std::path::PathBuf;

use crate::{
    store::config_root,
    theme::{PaletteId, ThemeChoice},
};

pub const AMBIANCE_DEFAULT_INTENSITY: u8 = 65;
pub const AMBIANCE_CUSTOM_MAX_BYTES: usize = 2 * 1024 * 1024;
pub const AMBIANCE_CUSTOM_MAX_INPUT_BYTES: usize = 25 * 1024 * 1024;
pub const AMBIANCE_CUSTOM_MAX_WIDTH: u32 = 1920;
pub const AMBIANCE_CUSTOM_MAX_HEIGHT: u32 = 1080;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Default)]
#[serde(rename_all = "lowercase")]
pub enum AmbianceKind {
    #[default]
    None,
    Nuit,
    Crepuscule,
    Pluie,
    Matin,
    Custom,
}

impl AmbianceKind {
    pub const PRESETS: [AmbianceKind; 4] = [
        AmbianceKind::Nuit,
        AmbianceKind::Crepuscule,
        AmbianceKind::Pluie,
        AmbianceKind::Matin,
    ];

    pub fn telemetry_detail(self) -> &'static str {
        match self {
            AmbianceKind::None => "none",
            AmbianceKind::Nuit => "nuit",
            AmbianceKind::Crepuscule => "crepuscule",
            AmbianceKind::Pluie => "pluie",
            AmbianceKind::Matin => "matin",
            AmbianceKind::Custom => "custom",
        }
    }

    pub fn preset_theme(self) -> Option<ThemeChoice> {
        match self {
            AmbianceKind::Nuit => Some(ThemeChoice::Obsidian),
            AmbianceKind::Crepuscule => Some(ThemeChoice::Hinoki),
            AmbianceKind::Pluie => Some(ThemeChoice::Ruri),
            AmbianceKind::Matin => Some(ThemeChoice::Paper),
            AmbianceKind::None | AmbianceKind::Custom => None,
        }
    }

    pub fn is_light_preset(self) -> bool {
        matches!(self, AmbianceKind::Matin)
    }

    pub fn tint_hex(self, palette: PaletteId) -> u32 {
        let palette_is_light = matches!(palette, PaletteId::Paper);
        match self {
            AmbianceKind::Nuit if !palette_is_light => 0x0B0A14,
            AmbianceKind::Crepuscule if !palette_is_light => 0x16100C,
            AmbianceKind::Pluie if !palette_is_light => 0x090F1E,
            AmbianceKind::Matin if palette_is_light => 0xF5F2EB,
            _ => match palette {
                PaletteId::Obsidian => 0x0B0A14,
                PaletteId::Onyx => 0x040408,
                PaletteId::Sumi => 0x131516,
                PaletteId::Ruri => 0x090F1E,
                PaletteId::Hinoki => 0x16100C,
                PaletteId::Paper => 0xF5F2EB,
            },
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum AmbianceAccent {
    Violet,
    Amethyst,
    Cobalt,
    Sky,
    Amber,
    Rose,
    Slate,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct AccentOverride {
    pub accent: u32,
    pub accent_soft: u32,
    pub main_hover: u32,
    pub accent_ink: u32,
}

impl AmbianceAccent {
    pub const ALL: [AmbianceAccent; 7] = [
        AmbianceAccent::Violet,
        AmbianceAccent::Amethyst,
        AmbianceAccent::Cobalt,
        AmbianceAccent::Sky,
        AmbianceAccent::Amber,
        AmbianceAccent::Rose,
        AmbianceAccent::Slate,
    ];

    pub fn wire_id(self) -> &'static str {
        match self {
            AmbianceAccent::Violet => "violet",
            AmbianceAccent::Amethyst => "amethyst",
            AmbianceAccent::Cobalt => "cobalt",
            AmbianceAccent::Sky => "sky",
            AmbianceAccent::Amber => "amber",
            AmbianceAccent::Rose => "rose",
            AmbianceAccent::Slate => "slate",
        }
    }

    pub fn telemetry_detail(self) -> &'static str {
        match self {
            AmbianceAccent::Violet => "accent_violet",
            AmbianceAccent::Amethyst => "accent_amethyst",
            AmbianceAccent::Cobalt => "accent_cobalt",
            AmbianceAccent::Sky => "accent_sky",
            AmbianceAccent::Amber => "accent_amber",
            AmbianceAccent::Rose => "accent_rose",
            AmbianceAccent::Slate => "accent_slate",
        }
    }

    pub fn from_wire(raw: &str) -> Option<Self> {
        match raw.trim().to_ascii_lowercase().as_str() {
            "violet" => Some(AmbianceAccent::Violet),
            "amethyst" => Some(AmbianceAccent::Amethyst),
            "cobalt" => Some(AmbianceAccent::Cobalt),
            "sky" => Some(AmbianceAccent::Sky),
            "amber" => Some(AmbianceAccent::Amber),
            "rose" => Some(AmbianceAccent::Rose),
            "slate" => Some(AmbianceAccent::Slate),
            _ => None,
        }
    }

    pub fn tokens(self, is_light: bool) -> AccentOverride {
        match (self, is_light) {
            (AmbianceAccent::Violet, false) => AccentOverride { accent: 0x6554FA, accent_soft: 0x9E92FF, main_hover: 0x5B48F0, accent_ink: 0xFFFFFF },
            (AmbianceAccent::Violet, true) => AccentOverride { accent: 0x5645E8, accent_soft: 0x4635D2, main_hover: 0x4B3AD9, accent_ink: 0xFFFFFF },
            (AmbianceAccent::Amethyst, false) => AccentOverride { accent: 0x7C4DFF, accent_soft: 0xC4B5FD, main_hover: 0x6D3DF5, accent_ink: 0xFFFFFF },
            (AmbianceAccent::Amethyst, true) => AccentOverride { accent: 0x6D28D9, accent_soft: 0x5B21B6, main_hover: 0x5B21B6, accent_ink: 0xFFFFFF },
            (AmbianceAccent::Cobalt, false) => AccentOverride { accent: 0x3A64E0, accent_soft: 0x8CB0FF, main_hover: 0x325AD6, accent_ink: 0xFFFFFF },
            (AmbianceAccent::Cobalt, true) => AccentOverride { accent: 0x2558D6, accent_soft: 0x1D4ED8, main_hover: 0x1E40AF, accent_ink: 0xFFFFFF },
            (AmbianceAccent::Sky, false) => AccentOverride { accent: 0x0369A1, accent_soft: 0x7DD3FC, main_hover: 0x075985, accent_ink: 0xFFFFFF },
            (AmbianceAccent::Sky, true) => AccentOverride { accent: 0x0369A1, accent_soft: 0x075985, main_hover: 0x075985, accent_ink: 0xFFFFFF },
            (AmbianceAccent::Amber, false) => AccentOverride { accent: 0xC7925B, accent_soft: 0xE0B280, main_hover: 0xD4A06A, accent_ink: 0x16100A },
            (AmbianceAccent::Amber, true) => AccentOverride { accent: 0x9A5B13, accent_soft: 0x7C480D, main_hover: 0x854D0E, accent_ink: 0xFFFFFF },
            (AmbianceAccent::Rose, false) => AccentOverride { accent: 0xB82885, accent_soft: 0xF094D0, main_hover: 0xA42176, accent_ink: 0xFFFFFF },
            (AmbianceAccent::Rose, true) => AccentOverride { accent: 0xA21C74, accent_soft: 0x86155F, main_hover: 0x8E1765, accent_ink: 0xFFFFFF },
            (AmbianceAccent::Slate, false) => AccentOverride { accent: 0x487088, accent_soft: 0x8DB6CC, main_hover: 0x40657C, accent_ink: 0xFFFFFF },
            (AmbianceAccent::Slate, true) => AccentOverride { accent: 0x475569, accent_soft: 0x334155, main_hover: 0x334155, accent_ink: 0xFFFFFF },
        }
    }
}

fn default_intensity() -> u8 {
    AMBIANCE_DEFAULT_INTENSITY
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(default)]
pub struct AmbianceSettings {
    pub kind: AmbianceKind,
    #[serde(default = "default_intensity")]
    pub intensity: u8,
    pub accent: Option<AmbianceAccent>,
    pub custom_luma: Option<f32>,
}

impl Default for AmbianceSettings {
    fn default() -> Self {
        Self {
            kind: AmbianceKind::None,
            intensity: AMBIANCE_DEFAULT_INTENSITY,
            accent: None,
            custom_luma: None,
        }
    }
}

impl AmbianceSettings {
    pub fn clamped_intensity(&self) -> u8 {
        self.intensity.min(100)
    }

    pub fn is_backdrop_active(&self, has_custom_image: bool) -> bool {
        match self.kind {
            AmbianceKind::None => false,
            AmbianceKind::Custom => has_custom_image,
            AmbianceKind::Nuit
            | AmbianceKind::Crepuscule
            | AmbianceKind::Pluie
            | AmbianceKind::Matin => true,
        }
    }

    /// Effective bottom-zone luminance for auto-contrast (custom uploads or mismatched preset/palette polarity).
    pub fn effective_luma(&self, is_light: bool) -> Option<f32> {
        match self.kind {
            AmbianceKind::Custom => self.custom_luma,
            AmbianceKind::Matin if !is_light => Some(0.86),
            AmbianceKind::Nuit | AmbianceKind::Crepuscule | AmbianceKind::Pluie if is_light => {
                Some(0.12)
            }
            _ => None,
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq)]
pub struct AmbianceCurve {
    pub blur_px: f32,
    pub top_veil: f32,
    pub mid_veil: f32,
    pub bot_veil: f32,
    pub left_veil: f32,
    pub panel_alpha: f32,
    pub rail_alpha: f32,
    pub head_alpha: f32,
    pub composer_alpha: f32,
}

impl AmbianceCurve {
    pub fn to_alpha_u8(v: f32) -> u8 {
        (v.clamp(0.0, 1.0) * 255.0).round() as u8
    }
}

/// Exact Rust mirror of `computeAmbianceCurve` in `shared/ambiances.ts`.
pub fn compute_ambiance_curve(
    intensity: u8,
    is_light: bool,
    custom_luma: Option<f32>,
) -> AmbianceCurve {
    let t = (intensity.min(100) as f32) / 100.0;
    let mut top_veil = if is_light { 0.58 - 0.37 * t } else { 0.56 - 0.40 * t };
    let mut mid_veil = if is_light { 0.72 - 0.37 * t } else { 0.68 - 0.37 * t };
    let mut bot_veil = if is_light { 0.88 - 0.25 * t } else { 0.86 - 0.28 * t };
    let mut left_veil = if is_light { 0.64 - 0.18 * t } else { 0.62 - 0.18 * t };
    let mut panel_alpha = if is_light { 0.88 - 0.24 * t } else { 0.86 - 0.34 * t };
    let mut rail_alpha = if is_light { 0.92 - 0.18 * t } else { 0.90 - 0.24 * t };
    let mut head_alpha = if is_light { 0.84 - 0.22 * t } else { 0.82 - 0.30 * t };
    let composer_alpha = if is_light { 0.90 - 0.08 * t } else { 0.82 - 0.12 * t };
    let blur_px = (((15.0 - 11.5 * t) * 10.0).round() / 10.0).clamp(0.0, 20.0);

    if let Some(raw_luma) = custom_luma {
        let luma = raw_luma.clamp(0.0, 1.0);
        if !is_light {
            let excess = ((luma - 0.16) / 0.84).max(0.0);
            bot_veil = bot_veil.max(0.64 + 0.26 * excess);
            mid_veil = mid_veil.max(0.32 + 0.34 * excess);
            top_veil = top_veil.max(0.22 + 0.28 * excess);
            left_veil = left_veil.max(0.54 + 0.18 * excess);
            panel_alpha = panel_alpha.max(0.62 + 0.18 * excess);
            rail_alpha = rail_alpha.max(0.72 + 0.14 * excess);
            head_alpha = head_alpha.max(0.62 + 0.16 * excess);
        } else {
            let deficit = ((0.76 - luma) / 0.76).max(0.0);
            bot_veil = bot_veil.max(0.72 + 0.20 * deficit);
            mid_veil = mid_veil.max(0.40 + 0.32 * deficit);
            top_veil = top_veil.max(0.26 + 0.26 * deficit);
            left_veil = left_veil.max(0.56 + 0.18 * deficit);
            panel_alpha = panel_alpha.max(0.72 + 0.14 * deficit);
            rail_alpha = rail_alpha.max(0.80 + 0.10 * deficit);
            head_alpha = head_alpha.max(0.70 + 0.14 * deficit);
        }
    }

    let c = |v: f32| v.clamp(0.0, 0.96);
    AmbianceCurve {
        blur_px,
        top_veil: c(top_veil),
        mid_veil: c(mid_veil),
        bot_veil: c(bot_veil),
        left_veil: c(left_veil),
        panel_alpha: c(panel_alpha),
        rail_alpha: c(rail_alpha),
        head_alpha: c(head_alpha),
        composer_alpha: c(composer_alpha),
    }
}

/// Measure average WCAG relative luminance (0..1) over the lower 45% chat message zone of an RGBA buffer.
pub fn measure_message_zone_luminance(rgba: &[u8], width: u32, height: u32) -> f32 {
    let total = (width as usize).saturating_mul(height as usize).saturating_mul(4);
    if width == 0 || height == 0 || rgba.len() < total {
        return 0.5;
    }
    let start_y = ((height as f32) * 0.55).floor() as u32;
    let lin = |c: u8| -> f64 {
        let s = (c as f64) / 255.0;
        if s <= 0.03928 {
            s / 12.92
        } else {
            ((s + 0.055) / 1.055).powf(2.4)
        }
    };
    let mut sum = 0.0_f64;
    let mut count = 0_u64;
    for y in start_y..height {
        for x in 0..width {
            let i = ((y as usize) * (width as usize) + (x as usize)) * 4;
            sum += 0.2126 * lin(rgba[i]) + 0.7152 * lin(rgba[i + 1]) + 0.0722 * lin(rgba[i + 2]);
            count += 1;
        }
    }
    if count == 0 {
        0.5
    } else {
        (sum / (count as f64)) as f32
    }
}

/// Bound custom wallpaper target dimensions preserving aspect ratio within 1920x1080.
pub fn fit_custom_dimensions(width: u32, height: u32) -> (u32, u32) {
    if width == 0 || height == 0 {
        return (1, 1);
    }
    let sx = (AMBIANCE_CUSTOM_MAX_WIDTH as f64) / (width as f64);
    let sy = (AMBIANCE_CUSTOM_MAX_HEIGHT as f64) / (height as f64);
    let scale = sx.min(sy).min(1.0);
    let w = ((width as f64) * scale).round().max(1.0) as u32;
    let h = ((height as f64) * scale).round().max(1.0) as u32;
    (w, h)
}

/// Bounded single-file storage path for the user's imported custom ambiance wallpaper.
pub fn custom_ambiance_path() -> PathBuf {
    let mut p = config_root().unwrap_or_else(|| PathBuf::from("."));
    p.push("rooftop-native");
    p.push("ambiance-custom.jpg");
    p
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::theme::contrast;

    #[test]
    fn curated_accents_meet_wcag_aa_contrast() {
        for acc in AmbianceAccent::ALL {
            for is_light in [false, true] {
                let tok = acc.tokens(is_light);
                let ratio = contrast(tok.accent, tok.accent_ink);
                let hover_ratio = contrast(tok.main_hover, tok.accent_ink);
                assert!(ratio >= 4.5, "{acc:?} light={is_light} contrast={ratio:.2}");
                assert!(
                    hover_ratio >= 4.5,
                    "{acc:?} light={is_light} hover contrast={hover_ratio:.2}"
                );
            }
        }
    }

    #[test]
    fn curve_enforces_auto_contrast_on_extreme_custom_images() {
        let dark_white = compute_ambiance_curve(100, false, Some(1.0));
        assert!(dark_white.bot_veil >= 0.88);
        let light_black = compute_ambiance_curve(100, true, Some(0.0));
        assert!(light_black.bot_veil >= 0.90);
        let low = compute_ambiance_curve(0, false, None);
        let mid = compute_ambiance_curve(65, false, None);
        let high = compute_ambiance_curve(100, false, None);
        assert!(low.top_veil > high.top_veil);
        assert!(low.panel_alpha > high.panel_alpha);
        assert!(low.blur_px > mid.blur_px && mid.blur_px > high.blur_px);
        assert!((mid.blur_px - 7.5).abs() < 0.05);
        assert!(mid.left_veil >= 0.45);

        // Mismatched preset polarity (Matin on dark Obsidian) must keep dark tint + auto-contrast veil.
        assert_eq!(AmbianceKind::Matin.tint_hex(PaletteId::Obsidian), 0x0B0A14);
        assert_eq!(AmbianceKind::Nuit.tint_hex(PaletteId::Paper), 0xF5F2EB);
        let matin_on_dark = AmbianceSettings {
            kind: AmbianceKind::Matin,
            intensity: 100,
            accent: None,
            custom_luma: None,
        };
        let mismatched = compute_ambiance_curve(100, false, matin_on_dark.effective_luma(false));
        assert!(mismatched.bot_veil >= 0.85, "mismatched bot_veil={}", mismatched.bot_veil);
    }

    #[test]
    fn luminance_measures_only_bottom_message_zone() {
        let mut buf = vec![0u8; 10 * 10 * 4];
        for y in 0..10 {
            let v = if y < 5 { 255u8 } else { 0u8 };
            for x in 0..10 {
                let i = (y * 10 + x) * 4;
                buf[i] = v;
                buf[i + 1] = v;
                buf[i + 2] = v;
                buf[i + 3] = 255;
            }
        }
        assert!(measure_message_zone_luminance(&buf, 10, 10) < 0.01);
        buf.fill(255);
        assert!(measure_message_zone_luminance(&buf, 10, 10) > 0.99);
    }

    #[test]
    fn custom_dimensions_bounded_inside_1080p() {
        assert_eq!(fit_custom_dimensions(3840, 2160), (1920, 1080));
        assert_eq!(fit_custom_dimensions(1280, 720), (1280, 720));
        assert_eq!(fit_custom_dimensions(1000, 3000), (360, 1080));
    }

    #[test]
    fn old_state_json_deserializes_with_default_ambiance() {
        let parsed: AmbianceSettings = serde_json::from_str("{}").unwrap();
        assert_eq!(parsed, AmbianceSettings::default());
        assert_eq!(parsed.kind, AmbianceKind::None);
        assert_eq!(parsed.intensity, AMBIANCE_DEFAULT_INTENSITY);
    }

    #[test]
    fn accent_wire_and_telemetry_roundtrip() {
        for acc in AmbianceAccent::ALL {
            let wire = acc.wire_id();
            assert_eq!(AmbianceAccent::from_wire(wire), Some(acc));
            assert_eq!(AmbianceAccent::from_wire(&wire.to_uppercase()), Some(acc));
            assert_eq!(acc.telemetry_detail(), format!("accent_{wire}"));
        }
        assert_eq!(AmbianceAccent::from_wire("none"), None);
        assert_eq!(AmbianceAccent::from_wire("evil"), None);
    }
}
