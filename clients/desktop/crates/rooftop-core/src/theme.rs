use gpui::{Background, BoxShadow, Rems, Rgba, linear_color_stop, linear_gradient, point, px, rems, rgb, rgba};

use crate::ambiance::{AmbianceCurve, AmbianceSettings, compute_ambiance_curve};

/// Convert a baseline pixel font size (at the 14 px default chat font) into GPUI `rems`
/// so every UI text scales automatically with `window.set_rem_size(px(16.0 * store.font_scale()))`.
#[inline]
pub fn fsz(base_px: f32) -> Rems {
    rems(base_px / 16.0)
}
use serde::{Deserialize, Serialize};

// <rail> written by tools/design-tokens.mjs
/// The left rail, the same on the web (`--rail-*`).
pub mod rail {
    pub const WIDTH: f32 = 60.0;
    pub const PAD_Y: f32 = 8.0;
    pub const GAP: f32 = 8.0;
    pub const TILE: f32 = 40.0;
    pub const RADIUS: f32 = 20.0;
    pub const RADIUS_ON: f32 = 13.0;
    pub const ICON: f32 = 18.0;
    pub const MARK_WIDTH: f32 = 4.0;
    pub const MARK_ON: f32 = 30.0;
    pub const MARK_UNREAD: f32 = 10.0;
    pub const TOP_BAR: f32 = 40.0;
}
// </rail>

// <glyph> written by tools/design-tokens.mjs
/// Canonical channel-icon and emoji sizes, shared across all four apps (`--glyph-*`).
pub mod glyph {
    pub const CHANNEL_TYPE: f32 = 17.0;
    pub const CHANNEL_ICON: f32 = 15.0;
    pub const CHANNEL_HEADER_ICON: f32 = 16.0;
    pub const EMOJI_INLINE: f32 = 18.0;
    pub const EMOJI_REACT: f32 = 15.0;
    pub const EMOJI_QUICK: f32 = 16.0;
    pub const EMOJI_SUGGEST: f32 = 17.0;
    pub const EMOJI_PICKER: f32 = 20.0;
}
// </glyph>

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Default)]
#[serde(rename_all = "lowercase")]
pub enum PaletteId {
    #[default]
    Obsidian,
    Onyx,
    Sumi,
    Ruri,
    Hinoki,
    Paper,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Default)]
#[serde(rename_all = "lowercase")]
pub enum ThemeChoice {
    #[default]
    Obsidian,
    Onyx,
    Sumi,
    Ruri,
    Hinoki,
    Paper,
    System,
}

impl ThemeChoice {
    pub const ALL: [ThemeChoice; 7] = [
        ThemeChoice::Obsidian,
        ThemeChoice::Onyx,
        ThemeChoice::Sumi,
        ThemeChoice::Ruri,
        ThemeChoice::Hinoki,
        ThemeChoice::Paper,
        ThemeChoice::System,
    ];

    pub fn resolve(self, system_light: bool) -> PaletteId {
        match self {
            ThemeChoice::Obsidian => PaletteId::Obsidian,
            ThemeChoice::Onyx => PaletteId::Onyx,
            ThemeChoice::Sumi => PaletteId::Sumi,
            ThemeChoice::Ruri => PaletteId::Ruri,
            ThemeChoice::Hinoki => PaletteId::Hinoki,
            ThemeChoice::Paper => PaletteId::Paper,
            ThemeChoice::System => {
                if system_light {
                    PaletteId::Paper
                } else {
                    PaletteId::Obsidian
                }
            }
        }
    }

    pub fn swatch(self) -> (u32, u32) {
        match self {
            ThemeChoice::Obsidian => (0x0A0A0C, 0x6554FA),
            ThemeChoice::Onyx => (0x000000, 0x6D5CFF),
            ThemeChoice::Sumi => (0x1A1D1E, 0x6E95AB),
            ThemeChoice::Ruri => (0x10172C, 0x4470EE),
            ThemeChoice::Hinoki => (0x1B1713, 0xC7925B),
            ThemeChoice::Paper => (0xF4F2ED, 0x5645E8),
            ThemeChoice::System => (0x131317, 0xF4F2ED),
        }
    }
}

#[derive(Debug, Clone, Copy)]
pub struct ThemeAmbiance {
    pub active: bool,
    pub tint: u32,
    pub panel_alpha: u8,
    pub rail_alpha: u8,
    pub head_alpha: u8,
    pub composer_alpha: u8,
}

impl Default for ThemeAmbiance {
    fn default() -> Self {
        Self {
            active: false,
            tint: 0x0B0A14,
            panel_alpha: 0xFF,
            rail_alpha: 0xFF,
            head_alpha: 0xFF,
            composer_alpha: 0xFF,
        }
    }
}

#[derive(Debug, Clone, Copy)]
pub struct ThemeTokens {
    pub is_light: bool,
    pub ambiance: ThemeAmbiance,
    pub s0: u32,
    pub s1: u32,
    pub s2: u32,
    pub s3: u32,
    pub s4: u32,
    pub t1: u32,
    pub t2: u32,
    pub t3: u32,
    pub accent: u32,
    pub accent_ink: u32,
    pub accent_soft: u32,
    pub main_hover: u32,
    pub red: u32,
    pub red_hi: u32,
    pub green: u32,
    pub amber: u32,
    pub chosen: u32,
    pub input_well: u32,
    pub border: u32,
    pub border_subtle: u32,
    pub rank_op: u32,
    pub rank_mod: u32,
}

impl ThemeTokens {
    pub fn for_palette(id: PaletteId) -> Self {
        match id {
            PaletteId::Obsidian => Self {
                is_light: false,
                ambiance: ThemeAmbiance::default(),
                s0: 0x111216,
                s1: 0x18191F,
                s2: 0x21222A,
                s3: 0x2A2C36,
                s4: 0x353744,
                t1: 0xE8E9EF,
                t2: 0xB8BAC7,
                t3: 0xA6A9B8,
                accent: 0x6554FA,
                accent_ink: 0xFFFFFF,
                accent_soft: 0xA499FF,
                main_hover: 0x5B48F0,
                red: 0xD63042,
                red_hi: 0xFF8F99,
                green: 0x34E58C,
                amber: 0xFFB830,
                chosen: 0x303240,
                input_well: 0x14151B,
                border: 0x2A2C36,
                border_subtle: 0x20222B,
                rank_op: 0xFF8000,
                rank_mod: 0x2E90FF,
            },
            PaletteId::Onyx => Self {
                is_light: false,
                ambiance: ThemeAmbiance::default(),
                s0: 0x000000,
                s1: 0x0A0A0D,
                s2: 0x141419,
                s3: 0x1E1E26,
                s4: 0x2A2A34,
                t1: 0xF2F2F6,
                t2: 0xC2C2CE,
                t3: 0x9C9CAE,
                accent: 0x6D5CFF,
                accent_ink: 0xFFFFFF,
                accent_soft: 0xA59BFF,
                main_hover: 0x5E4DF5,
                red: 0xD63042,
                red_hi: 0xFF8590,
                green: 0x34E58C,
                amber: 0xFFB830,
                chosen: 0x24242E,
                input_well: 0x050507,
                border: 0x1E1E26,
                border_subtle: 0x16161C,
                rank_op: 0xFF8000,
                rank_mod: 0x2E90FF,
            },
            PaletteId::Sumi => Self {
                is_light: false,
                ambiance: ThemeAmbiance::default(),
                s0: 0x131516,
                s1: 0x1A1D1E,
                s2: 0x222628,
                s3: 0x2C3133,
                s4: 0x373D40,
                t1: 0xF0F2EF,
                t2: 0xC1C7C3,
                t3: 0xA2ACA7,
                accent: 0x487088,
                accent_ink: 0xFFFFFF,
                accent_soft: 0x8DB6CC,
                main_hover: 0x40657C,
                red: 0xD63042,
                red_hi: 0xFF8A94,
                green: 0x48DC92,
                amber: 0xF5BE4F,
                chosen: 0x33393B,
                input_well: 0x151819,
                border: 0x2C3133,
                border_subtle: 0x232729,
                rank_op: 0xFF8000,
                rank_mod: 0x2E90FF,
            },
            PaletteId::Ruri => Self {
                is_light: false,
                ambiance: ThemeAmbiance::default(),
                s0: 0x090E1D,
                s1: 0x10172C,
                s2: 0x17213E,
                s3: 0x202E54,
                s4: 0x2A3B6A,
                t1: 0xF2F5FC,
                t2: 0xBDCBE8,
                t3: 0x94A8D1,
                accent: 0x3A64E0,
                accent_ink: 0xFFFFFF,
                accent_soft: 0x8CB0FF,
                main_hover: 0x325AD6,
                red: 0xD63042,
                red_hi: 0xFF8D98,
                green: 0x4AE89B,
                amber: 0xFFC447,
                chosen: 0x24335C,
                input_well: 0x0B1124,
                border: 0x202E54,
                border_subtle: 0x182342,
                rank_op: 0xFF8000,
                rank_mod: 0x2E90FF,
            },
            PaletteId::Hinoki => Self {
                is_light: false,
                ambiance: ThemeAmbiance::default(),
                s0: 0x13100D,
                s1: 0x1B1713,
                s2: 0x251F1A,
                s3: 0x312922,
                s4: 0x3D332B,
                t1: 0xF6F0E8,
                t2: 0xCFC0AD,
                t3: 0xB19F8B,
                accent: 0xC7925B,
                accent_ink: 0x16100A,
                accent_soft: 0xE0B280,
                main_hover: 0xD4A06A,
                red: 0xD63042,
                red_hi: 0xFF919B,
                green: 0x4AE095,
                amber: 0xFFC145,
                chosen: 0x382E26,
                input_well: 0x16120F,
                border: 0x312922,
                border_subtle: 0x26201B,
                rank_op: 0xFF8000,
                rank_mod: 0x2E90FF,
            },
            PaletteId::Paper => Self {
                is_light: true,
                ambiance: ThemeAmbiance::default(),
                s0: 0xF4F2ED,
                s1: 0xFCFBF9,
                s2: 0xECE9E2,
                s3: 0xE2DED5,
                s4: 0xD6D1C6,
                t1: 0x18181B,
                t2: 0x484852,
                t3: 0x585863,
                accent: 0x5645E8,
                accent_ink: 0xFFFFFF,
                accent_soft: 0x4635D2,
                main_hover: 0x4B3AD9,
                red: 0xC42739,
                red_hi: 0xA61B2B,
                green: 0x0A6638,
                amber: 0x824C00,
                chosen: 0xE8E5DE,
                input_well: 0xF7F5F0,
                border: 0xDBD7CE,
                border_subtle: 0xE6E2DA,
                rank_op: 0xC25E00,
                rank_mod: 0x1D5FD6,
            },
        }
    }

    pub fn for_palette_with_ambiance(
        id: PaletteId,
        settings: &AmbianceSettings,
        has_custom_image: bool,
    ) -> Self {
        let mut tokens = Self::for_palette(id);
        if let Some(acc) = settings.accent {
            let ov = acc.tokens(tokens.is_light);
            tokens.accent = ov.accent;
            tokens.accent_soft = ov.accent_soft;
            tokens.main_hover = ov.main_hover;
            tokens.accent_ink = ov.accent_ink;
        }
        if settings.is_backdrop_active(has_custom_image) {
            let luma = settings.effective_luma(tokens.is_light);
            let curve = compute_ambiance_curve(settings.clamped_intensity(), tokens.is_light, luma);
            tokens.ambiance = ThemeAmbiance {
                active: true,
                tint: settings.kind.tint_hex(id),
                panel_alpha: AmbianceCurve::to_alpha_u8(curve.panel_alpha),
                rail_alpha: AmbianceCurve::to_alpha_u8(curve.rail_alpha),
                head_alpha: AmbianceCurve::to_alpha_u8(curve.head_alpha),
                composer_alpha: AmbianceCurve::to_alpha_u8(curve.composer_alpha),
            };
        }
        tokens
    }

    pub fn shell_rail_bg(&self) -> Rgba {
        if self.ambiance.active {
            self.ca(self.ambiance.tint, self.ambiance.rail_alpha)
        } else {
            self.c(self.s0)
        }
    }

    pub fn shell_panel_bg(&self, fallback_hex: u32) -> Rgba {
        if self.ambiance.active {
            self.ca(self.ambiance.tint, self.ambiance.panel_alpha)
        } else {
            self.c(fallback_hex)
        }
    }

    pub fn shell_header_bg(&self, fallback_hex: u32) -> Rgba {
        if self.ambiance.active {
            self.ca(self.ambiance.tint, self.ambiance.head_alpha)
        } else {
            self.c(fallback_hex)
        }
    }

    pub fn shell_chat_bg(&self) -> Rgba {
        if self.ambiance.active {
            rgba(0x00000000)
        } else {
            self.c(self.s0)
        }
    }

    pub fn c(&self, hex: u32) -> Rgba {
        rgb(hex)
    }

    pub fn ca(&self, hex: u32, alpha: u8) -> Rgba {
        rgba((hex << 8) | (alpha as u32))
    }

    /// Recessed track well (darker than `s0` on dark themes, subtle warm tint on Paper).
    pub fn track_well(&self) -> Rgba {
        if self.is_light {
            rgba(0x18181B0F)
        } else {
            rgba(0x05050890)
        }
    }

    pub fn hairline(&self) -> Rgba {
        if self.is_light {
            rgba(0x18181B16)
        } else {
            rgba(0xFFFFFF14)
        }
    }

    pub fn hairline_strong(&self) -> Rgba {
        if self.is_light {
            rgba(0x18181B26)
        } else {
            rgba(0xFFFFFF24)
        }
    }

    pub fn rim_top(&self) -> Rgba {
        if self.is_light {
            rgba(0xFFFFFFCC)
        } else {
            rgba(0xFFFFFF36)
        }
    }

    /// Tier 1: Primary Accent Machined Keycap (`src/app/shell/finish.css`).
    pub fn btn_pri_bg(&self) -> Background {
        linear_gradient(
            180.,
            linear_color_stop(self.c(self.accent), 0.0),
            linear_color_stop(self.c(self.main_hover), 1.0),
        )
    }

    pub fn btn_pri_hover_bg(&self) -> Background {
        linear_gradient(
            180.,
            linear_color_stop(self.c(self.accent_soft), 0.0),
            linear_color_stop(self.c(self.accent), 1.0),
        )
    }

    pub fn btn_pri_shadow(&self) -> Vec<BoxShadow> {
        vec![
            BoxShadow {
                color: gpui::rgb_to_hsla(rgba(0xEBE8FF40)).into(),
                offset: point(px(0.), px(1.)),
                blur_radius: px(0.),
                spread_radius: px(0.),
                inset: true,
            },
            BoxShadow {
                color: gpui::rgb_to_hsla(rgba(0x00000062)).into(),
                offset: point(px(0.), px(1.)),
                blur_radius: px(2.),
                spread_radius: px(0.),
                inset: false,
            },
        ]
    }

    /// Tier 2: Secondary Machined Keycap (`src/app/shell/finish.css`).
    pub fn btn_soft_bg(&self) -> Background {
        if self.is_light {
            linear_gradient(
                180.,
                linear_color_stop(rgb(0xFFFFFF), 0.0),
                linear_color_stop(self.c(self.s2), 1.0),
            )
        } else {
            linear_gradient(
                180.,
                linear_color_stop(rgba(0xFFFFFF17), 0.0),
                linear_color_stop(rgba(0xFFFFFF0A), 1.0),
            )
        }
    }

    pub fn btn_soft_hover_bg(&self) -> Background {
        if self.is_light {
            linear_gradient(
                180.,
                linear_color_stop(rgb(0xFFFFFF), 0.0),
                linear_color_stop(self.c(self.s3), 1.0),
            )
        } else {
            linear_gradient(
                180.,
                linear_color_stop(rgba(0xFFFFFF22), 0.0),
                linear_color_stop(rgba(0xFFFFFF11), 1.0),
            )
        }
    }

    pub fn btn_soft_shadow(&self) -> Vec<BoxShadow> {
        vec![
            BoxShadow {
                color: gpui::rgb_to_hsla(if self.is_light { rgba(0xFFFFFFCC) } else { rgba(0xFFFFFF18) }).into(),
                offset: point(px(0.), px(1.)),
                blur_radius: px(0.),
                spread_radius: px(0.),
                inset: true,
            },
            BoxShadow {
                color: gpui::rgb_to_hsla(if self.is_light { rgba(0x18181B18) } else { rgba(0x00000048) }).into(),
                offset: point(px(0.), px(1.)),
                blur_radius: px(1.5),
                spread_radius: px(0.),
                inset: false,
            },
        ]
    }

    /// Tier 3: Danger Machined Keycap (`src/app/shell/finish.css`).
    pub fn btn_danger_bg(&self) -> Background {
        linear_gradient(
            180.,
            linear_color_stop(rgb(0xE33B4D), 0.0),
            linear_color_stop(rgb(0xC52638), 1.0),
        )
    }

    /// Live Green Machined surface (`src/app/shell/finish.css`).
    pub fn btn_live_bg(&self) -> Background {
        linear_gradient(
            180.,
            linear_color_stop(self.ca(self.green, 0x30), 0.0),
            linear_color_stop(self.ca(self.green, 0x1A), 1.0),
        )
    }

    /// Floating dialog/menu/toast elevation shadow + 1px top specular rim (`src/app/shell/finish.css`).
    pub fn floating_shadow(&self) -> Vec<BoxShadow> {
        vec![
            BoxShadow {
                color: gpui::rgb_to_hsla(self.rim_top()).into(),
                offset: point(px(0.), px(1.)),
                blur_radius: px(0.),
                spread_radius: px(0.),
                inset: true,
            },
            BoxShadow {
                color: gpui::rgb_to_hsla(if self.is_light { rgba(0x18181B1E) } else { rgba(0x0000006B) }).into(),
                offset: point(px(0.), px(2.)),
                blur_radius: px(6.),
                spread_radius: px(-1.),
                inset: false,
            },
            BoxShadow {
                color: gpui::rgb_to_hsla(if self.is_light { rgba(0x18181B2C) } else { rgba(0x000000A3) }).into(),
                offset: point(px(0.), px(18.)),
                blur_radius: px(40.),
                spread_radius: px(-12.),
                inset: false,
            },
        ]
    }
}

/// The colour of the banner at the top of the profile card, kept as one 0xRRGGBB code: one of the 24 ready
/// colours or any hue from the rainbow bar. The gradient is worked out from it with the same rule as the web
/// (shared/banners.ts), so white text always keeps at least 4.5:1 on the bottom of the banner.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct BannerAmbiance(pub u32);

impl Default for BannerAmbiance {
    fn default() -> Self {
        BannerAmbiance(0x5643F0)
    }
}

/// The banner's gradient: top, middle, bottom, the white text's contrast on the bottom, and the check mark colour.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct BannerGradient {
    pub top: u32,
    pub mid: u32,
    pub bottom: u32,
    pub ratio: f64,
    pub tick: u32,
}

/// White text needs at least this contrast on the bottom of the banner.
pub const BANNER_MIN_CONTRAST: f64 = 4.5;

impl BannerAmbiance {
    /// Vivid row, then deep row and greys. The same 24 codes as shared/banners.ts (shared/banners.test.ts checks it).
    pub const COLORS: [u32; 24] = [
        0xC72844, 0xE85D3F, 0xD98422, 0xC9A227, 0x7CB518, 0x18A866, 0x14B8A6, 0x1D8FD8, 0x3B5BDB, 0x5643F0, 0x9D4EDD,
        0xD9468F, 0x8B1E3F, 0xA4452C, 0xA86B32, 0x6B7A2A, 0x1F6B4A, 0x0F6E78, 0x1E5A8C, 0x25306B, 0x8B7CF6, 0xA2668F,
        0x4B5563, 0x24242E,
    ];

    /// The colour at a place on the rainbow bar, 0 (left) to 1 (right).
    pub fn from_hue(x: f64) -> Self {
        BannerAmbiance(rgb_code(hsl_rgb(x.clamp(0.0, 1.0) * 360.0, 0.68, 0.5)))
    }

    /// Where this colour sits on the rainbow bar, 0 to 1.
    pub fn hue(self) -> f64 {
        rgb_hsl(code_rgb(self.0)).0 / 360.0
    }

    /// One of the 24 ready colours (not a hue picked on the bar).
    pub fn is_ready(self) -> bool {
        Self::COLORS.contains(&self.0)
    }

    /// "#RRGGBB", as kept in the settings file and on the web.
    pub fn code(self) -> String {
        format!("#{:06X}", self.0 & 0xFF_FFFF)
    }

    /// Hue kept, lightness held between 18 % and 72 %, the bottom darkened towards the app's background until
    /// white text has at least 4.5:1 on it.
    pub fn gradient(self) -> BannerGradient {
        let (h, s, l0) = rgb_hsl(code_rgb(self.0));
        let l = l0.clamp(0.18, 0.72);
        let mid = hsl_rgb(h, s, l);
        let top = hsl_rgb(h, (s * 1.05).min(1.0), (l + 0.14).min(0.72));
        let to = code_rgb(0x0A0A0C);
        let mix = |t: f64| rgb_code([0, 1, 2].map(|i| mid[i] + (to[i] - mid[i]) * t));
        let mut step = 0;
        let mut bottom = mix(0.7);
        while contrast(0xFFFFFF, bottom) < BANNER_MIN_CONTRAST && step < 15 {
            step += 1;
            bottom = mix((0.7 + step as f64 * 0.02).min(1.0));
        }
        let mid = rgb_code(mid);
        BannerGradient {
            top: rgb_code(top),
            mid,
            bottom,
            ratio: contrast(0xFFFFFF, bottom),
            tick: if contrast(0xFFFFFF, mid) >= 3.0 { 0xFFFFFF } else { 0x0A0A0C },
        }
    }
}

pub(crate) fn code_rgb(code: u32) -> [f64; 3] {
    [(code >> 16) & 0xFF, (code >> 8) & 0xFF, code & 0xFF].map(|v| v as f64 / 255.0)
}

pub(crate) fn rgb_code(c: [f64; 3]) -> u32 {
    let [r, g, b] = c.map(|v| (v.clamp(0.0, 1.0) * 255.0).round() as u32);
    (r << 16) | (g << 8) | b
}

pub(crate) fn rgb_hsl([r, g, b]: [f64; 3]) -> (f64, f64, f64) {
    let mx = r.max(g).max(b);
    let mn = r.min(g).min(b);
    let l = (mx + mn) / 2.0;
    if mx == mn {
        return (0.0, 0.0, l);
    }
    let d = mx - mn;
    let s = if l > 0.5 { d / (2.0 - mx - mn) } else { d / (mx + mn) };
    let h = if mx == r {
        (g - b) / d + if g < b { 6.0 } else { 0.0 }
    } else if mx == g {
        (b - r) / d + 2.0
    } else {
        (r - g) / d + 4.0
    };
    (h * 60.0, s, l)
}

pub(crate) fn hsl_rgb(h: f64, s: f64, l: f64) -> [f64; 3] {
    let a = s * l.min(1.0 - l);
    let f = |n: f64| {
        let k = (n + h / 30.0) % 12.0;
        l - a * (k - 3.0).min(9.0 - k).min(1.0).max(-1.0)
    };
    [f(0.0), f(8.0), f(4.0)]
}

fn luminance(code: u32) -> f64 {
    let [r, g, b] = code_rgb(code).map(|v| if v <= 0.03928 { v / 12.92 } else { ((v + 0.055) / 1.055).powf(2.4) });
    0.2126 * r + 0.7152 * g + 0.0722 * b
}

/// WCAG contrast ratio between two colours.
pub fn contrast(a: u32, b: u32) -> f64 {
    let (x, y) = (luminance(a), luminance(b));
    (x.max(y) + 0.05) / (x.min(y) + 0.05)
}

#[cfg(test)]
mod banner_tests {
    use super::*;

    #[test]
    fn white_text_stays_readable_on_every_swatch_and_the_whole_bar() {
        for code in BannerAmbiance::COLORS {
            assert!(BannerAmbiance(code).gradient().ratio >= BANNER_MIN_CONTRAST, "{code:06X}");
        }
        for step in 0..=360 {
            let g = BannerAmbiance::from_hue(step as f64 / 360.0).gradient();
            assert!(g.ratio >= BANNER_MIN_CONTRAST, "hue {step}");
        }
        for code in [0xFFFFFF, 0x000000, 0xFFFF00, 0x00FFFF, 0xFFE4F0] {
            assert!(BannerAmbiance(code).gradient().ratio >= BANNER_MIN_CONTRAST, "{code:06X}");
        }
    }

    #[test]
    fn banner_gradient_matches_web() {
        // The same values as shared/banners.test.ts.
        let g = BannerAmbiance(0x5643F0).gradient();
        assert_eq!((g.top, g.mid, g.bottom, g.tick), (0x8678F7, 0x5643F0, 0x211B50, 0xFFFFFF));
        assert_eq!(BannerAmbiance::from_hue(0.0).0, 0xD62929);
        assert!((BannerAmbiance::from_hue(0.5).hue() - 0.5).abs() < 0.01);
    }

    #[test]
    fn twenty_four_different_colours() {
        let mut codes = BannerAmbiance::COLORS.to_vec();
        codes.sort();
        codes.dedup();
        assert_eq!(codes.len(), 24);
        assert!(BannerAmbiance::default().is_ready());
    }

    #[test]
    fn ui_font_keeps_rooftop_emoji_first_and_includes_script_fallbacks() {
        let font = rooftop_ui_font(gpui::FontWeight::MEDIUM);
        let list = font
            .fallbacks
            .as_ref()
            .expect("ui font fallbacks must be set")
            .fallback_list();
        assert_eq!(
            list.first().map(String::as_str),
            Some("Rooftop Emoji"),
            "bundled Rooftop Emoji must stay first in fallback chain"
        );
        assert!(
            list.len() >= 5,
            "ui font must declare OS script fallbacks for CJK/Arabic/symbols, got {list:?}"
        );
        assert!(
            list.iter().any(|f| f == "Noto Sans Devanagari"),
            "ui font must declare bundled Noto Sans Devanagari for Hindi across all platforms, got {list:?}"
        );
    }

    #[test]
    fn ui_fallbacks_keep_the_order_of_each_system_and_language() {
        let order = |f: &UiFallbacks, code: &str| f.for_code(code).join("|");
        assert_eq!(
            order(&WINDOWS_UI_FALLBACKS, "ar"),
            "Rooftop Emoji|Segoe UI|Tahoma|Arial|Microsoft YaHei UI|Microsoft JhengHei UI|Yu Gothic UI|Meiryo|Malgun Gothic|Leelawadee UI|Noto Sans Devanagari|Nirmala UI|Segoe UI Symbol|Segoe UI Emoji"
        );
        assert_eq!(
            order(&WINDOWS_UI_FALLBACKS, "zh-TW"),
            "Rooftop Emoji|Segoe UI|Microsoft JhengHei UI|Microsoft YaHei UI|Yu Gothic UI|Meiryo|Malgun Gothic|Leelawadee UI|Noto Sans Devanagari|Nirmala UI|Segoe UI Symbol|Segoe UI Emoji|Arial"
        );
        assert_eq!(
            order(&WINDOWS_UI_FALLBACKS, "ja"),
            "Rooftop Emoji|Segoe UI|Yu Gothic UI|Meiryo|Microsoft YaHei UI|Microsoft JhengHei UI|Malgun Gothic|Leelawadee UI|Noto Sans Devanagari|Nirmala UI|Segoe UI Symbol|Segoe UI Emoji|Arial"
        );
        assert_eq!(
            order(&WINDOWS_UI_FALLBACKS, "fr"),
            "Rooftop Emoji|Segoe UI|Microsoft YaHei UI|Microsoft JhengHei UI|Yu Gothic UI|Meiryo|Malgun Gothic|Leelawadee UI|Noto Sans Devanagari|Nirmala UI|Segoe UI Symbol|Segoe UI Emoji|Arial"
        );
        assert_eq!(
            order(&MACOS_UI_FALLBACKS, "ar"),
            "Rooftop Emoji|Geeza Pro|.AppleSystemUIFont|PingFang SC|PingFang TC|Hiragino Sans|Apple SD Gothic Neo|Noto Sans Devanagari|Kohinoor Devanagari|Devanagari Sangam MN|Apple Symbols|Apple Color Emoji"
        );
        assert_eq!(
            order(&MACOS_UI_FALLBACKS, "zh-TW"),
            "Rooftop Emoji|.AppleSystemUIFont|PingFang TC|PingFang SC|Hiragino Sans|Apple SD Gothic Neo|Geeza Pro|Noto Sans Devanagari|Kohinoor Devanagari|Devanagari Sangam MN|Apple Symbols|Apple Color Emoji"
        );
        assert_eq!(
            order(&MACOS_UI_FALLBACKS, "ja"),
            "Rooftop Emoji|.AppleSystemUIFont|Hiragino Sans|Hiragino Kaku Gothic ProN|PingFang SC|PingFang TC|Apple SD Gothic Neo|Geeza Pro|Noto Sans Devanagari|Kohinoor Devanagari|Devanagari Sangam MN|Apple Symbols|Apple Color Emoji"
        );
        assert_eq!(
            order(&MACOS_UI_FALLBACKS, "fr"),
            "Rooftop Emoji|.AppleSystemUIFont|PingFang SC|PingFang TC|Hiragino Sans|Apple SD Gothic Neo|Geeza Pro|Noto Sans Devanagari|Kohinoor Devanagari|Devanagari Sangam MN|Apple Symbols|Apple Color Emoji"
        );
        assert_eq!(
            order(&LINUX_UI_FALLBACKS, "ar"),
            "Rooftop Emoji|Noto Sans Arabic|Noto Sans|DejaVu Sans|Noto Sans Devanagari|Noto Sans Devanagari UI|Lohit Devanagari|Noto Sans CJK SC|Noto Sans CJK TC|Noto Sans CJK JP|Noto Sans CJK KR|Noto Sans Symbols|Noto Sans Symbols 2|Noto Color Emoji"
        );
        assert_eq!(
            order(&LINUX_UI_FALLBACKS, "zh-TW"),
            "Rooftop Emoji|Noto Sans|Noto Sans Devanagari|Noto Sans Devanagari UI|Lohit Devanagari|Noto Sans CJK TC|Noto Sans TC|Noto Sans CJK SC|Noto Sans CJK JP|Noto Sans CJK KR|Noto Sans Arabic|Noto Sans Symbols|Noto Sans Symbols 2|Noto Color Emoji|DejaVu Sans"
        );
        assert_eq!(
            order(&LINUX_UI_FALLBACKS, "ja"),
            "Rooftop Emoji|Noto Sans|Noto Sans Devanagari|Noto Sans Devanagari UI|Lohit Devanagari|Noto Sans CJK JP|Noto Sans CJK SC|Noto Sans CJK TC|Noto Sans CJK KR|Noto Sans Arabic|Noto Sans Symbols|Noto Sans Symbols 2|Noto Color Emoji|DejaVu Sans"
        );
        assert_eq!(
            order(&LINUX_UI_FALLBACKS, "fr"),
            "Rooftop Emoji|Noto Sans|Noto Sans Devanagari|Noto Sans Devanagari UI|Lohit Devanagari|Noto Sans CJK SC|Noto Sans CJK TC|Noto Sans CJK JP|Noto Sans CJK KR|Noto Sans Arabic|Noto Sans Symbols|Noto Sans Symbols 2|Noto Color Emoji|DejaVu Sans"
        );
        assert_eq!(order(&LINUX_UI_FALLBACKS, "ar-EG"), order(&LINUX_UI_FALLBACKS, "ar"));
        assert_eq!(order(&LINUX_UI_FALLBACKS, "zh-CN"), order(&LINUX_UI_FALLBACKS, "fr"));
    }

    #[test]
    fn japanese_ui_font_prioritizes_japanese_cjk_over_chinese_hanzi() {
        let ja_font = rooftop_ui_font_for_code(gpui::FontWeight::NORMAL, "ja");
        let ja_list = ja_font.fallbacks.expect("fallbacks").fallback_list().to_vec();
        let zh_font = rooftop_ui_font_for_code(gpui::FontWeight::NORMAL, "zh-CN");
        let zh_list = zh_font.fallbacks.expect("fallbacks").fallback_list().to_vec();
        #[cfg(target_os = "windows")]
        let (jp_idx, sc_idx, zh_jp_idx, zh_sc_idx) = (
            ja_list.iter().position(|f| f == "Yu Gothic UI").expect("Yu Gothic UI"),
            ja_list.iter().position(|f| f == "Microsoft YaHei UI").expect("Microsoft YaHei UI"),
            zh_list.iter().position(|f| f == "Yu Gothic UI").expect("Yu Gothic UI"),
            zh_list.iter().position(|f| f == "Microsoft YaHei UI").expect("Microsoft YaHei UI"),
        );
        #[cfg(target_os = "macos")]
        let (jp_idx, sc_idx, zh_jp_idx, zh_sc_idx) = (
            ja_list.iter().position(|f| f == "Hiragino Sans").expect("Hiragino Sans"),
            ja_list.iter().position(|f| f == "PingFang SC").expect("PingFang SC"),
            zh_list.iter().position(|f| f == "Hiragino Sans").expect("Hiragino Sans"),
            zh_list.iter().position(|f| f == "PingFang SC").expect("PingFang SC"),
        );
        #[cfg(not(any(target_os = "windows", target_os = "macos")))]
        let (jp_idx, sc_idx, zh_jp_idx, zh_sc_idx) = (
            ja_list.iter().position(|f| f == "Noto Sans CJK JP").expect("Noto Sans CJK JP"),
            ja_list.iter().position(|f| f == "Noto Sans CJK SC").expect("Noto Sans CJK SC"),
            zh_list.iter().position(|f| f == "Noto Sans CJK JP").expect("Noto Sans CJK JP"),
            zh_list.iter().position(|f| f == "Noto Sans CJK SC").expect("Noto Sans CJK SC"),
        );
        assert!(
            jp_idx < sc_idx,
            "Japanese locale must prefer JP kanji font before Chinese Hanzi font, got {ja_list:?}"
        );
        assert!(
            zh_sc_idx < zh_jp_idx,
            "Simplified Chinese locale must keep SC Hanzi font before JP font, got {zh_list:?}"
        );
        assert!(text_has_japanese_kana("直す"));
        assert!(text_has_japanese_kana("カタカナ"));
        assert!(text_has_japanese_kana("ﾃｽﾄ中"));
        assert!(!text_has_japanese_kana("修复"));
        assert!(!text_has_japanese_kana("(・ω・)"));
        assert!(!text_has_japanese_kana("阿尔伯特・爱因斯坦"));
        assert!(!text_has_japanese_kana("Hello 123"));
    }

    #[test]
    fn custom_chat_font_puts_bundled_barlow_before_rooftop_emoji() {
        let font = rooftop_chat_font("Trebuchet MS", &["Liberation Sans"], gpui::FontWeight::NORMAL, "fr");
        let list = font.fallbacks.expect("fallbacks").fallback_list().to_vec();
        let barlow_idx = list.iter().position(|f| f == "Barlow").expect("Barlow fallback");
        let emoji_idx = list.iter().position(|f| f == "Rooftop Emoji").expect("Rooftop Emoji fallback");
        assert!(
            barlow_idx < emoji_idx,
            "bundled Barlow must precede Rooftop Emoji so ASCII digits never fall back to keycap bitmaps: {list:?}"
        );
    }

    #[test]
    fn mono_font_puts_os_mono_and_bundled_barlow_before_rooftop_emoji() {
        let font = rooftop_mono_font(gpui::FontWeight::SEMIBOLD);
        assert_eq!(font.family.as_ref(), "JetBrains Mono");
        assert_eq!(font.weight, gpui::FontWeight::SEMIBOLD);
        let list = font.fallbacks.expect("fallbacks").fallback_list().to_vec();
        let barlow_idx = list.iter().position(|f| f == "Barlow").expect("Barlow fallback");
        let emoji_idx = list.iter().position(|f| f == "Rooftop Emoji").expect("Rooftop Emoji fallback");
        assert!(
            barlow_idx > 0 && barlow_idx < emoji_idx,
            "mono stack must list OS monospace faces and bundled Barlow strictly before Rooftop Emoji so digits like 1440p30 never render as keycap bitmaps: {list:?}"
        );
    }
}

/// True when `text` contains Hiragana or Katakana (fullwidth, phonetic extensions, or halfwidth
/// katakana), excluding shared punctuation like `・` (U+30FB) so Chinese text with middle dots or
/// kaomoji keeps Chinese Hanzi glyphs while Japanese like « 直す » or « ﾃｽﾄ中 » renders with
/// native Japanese glyphs even inside an English/French UI.
pub fn text_has_japanese_kana(text: &str) -> bool {
    text.chars().any(|c| {
        matches!(
            c,
            '\u{3041}'..='\u{3096}'
                | '\u{309D}'..='\u{309F}'
                | '\u{30A1}'..='\u{30FA}'
                | '\u{30FD}'..='\u{30FF}'
                | '\u{31F0}'..='\u{31FF}'
                | '\u{FF66}'..='\u{FF6F}'
                | '\u{FF71}'..='\u{FF9D}'
        )
    })
}

/// The fonts asked of a system, in order, for what Barlow does not draw. A language whose signs others share puts its
/// own fonts forward: at that rank, these ones.
struct UiFallbacks {
    fonts: &'static [&'static str],
    arabic: (usize, &'static [&'static str]),
    traditional_chinese: (usize, &'static [&'static str]),
    japanese: (usize, &'static [&'static str]),
}

#[cfg(any(test, target_os = "windows"))]
const WINDOWS_UI_FALLBACKS: UiFallbacks = UiFallbacks {
    fonts: &[
        "Rooftop Emoji",
        "Segoe UI",
        "Microsoft YaHei UI",
        "Microsoft JhengHei UI",
        "Yu Gothic UI",
        "Meiryo",
        "Malgun Gothic",
        "Leelawadee UI",
        "Noto Sans Devanagari",
        "Nirmala UI",
        "Segoe UI Symbol",
        "Segoe UI Emoji",
        "Arial",
    ],
    arabic: (2, &["Tahoma", "Arial"]),
    traditional_chinese: (2, &["Microsoft JhengHei UI"]),
    japanese: (2, &["Yu Gothic UI", "Meiryo"]),
};

#[cfg(any(test, target_os = "macos"))]
const MACOS_UI_FALLBACKS: UiFallbacks = UiFallbacks {
    fonts: &[
        "Rooftop Emoji",
        ".AppleSystemUIFont",
        "PingFang SC",
        "PingFang TC",
        "Hiragino Sans",
        "Apple SD Gothic Neo",
        "Geeza Pro",
        "Noto Sans Devanagari",
        "Kohinoor Devanagari",
        "Devanagari Sangam MN",
        "Apple Symbols",
        "Apple Color Emoji",
    ],
    arabic: (1, &["Geeza Pro"]),
    traditional_chinese: (2, &["PingFang TC"]),
    japanese: (2, &["Hiragino Sans", "Hiragino Kaku Gothic ProN"]),
};

#[cfg(any(test, not(any(target_os = "windows", target_os = "macos"))))]
const LINUX_UI_FALLBACKS: UiFallbacks = UiFallbacks {
    fonts: &[
        "Rooftop Emoji",
        "Noto Sans",
        "Noto Sans Devanagari",
        "Noto Sans Devanagari UI",
        "Lohit Devanagari",
        "Noto Sans CJK SC",
        "Noto Sans CJK TC",
        "Noto Sans CJK JP",
        "Noto Sans CJK KR",
        "Noto Sans Arabic",
        "Noto Sans Symbols",
        "Noto Sans Symbols 2",
        "Noto Color Emoji",
        "DejaVu Sans",
    ],
    arabic: (1, &["Noto Sans Arabic", "Noto Sans", "DejaVu Sans"]),
    traditional_chinese: (5, &["Noto Sans CJK TC", "Noto Sans TC"]),
    japanese: (5, &["Noto Sans CJK JP"]),
};

impl UiFallbacks {
    fn for_code(&self, lang_code: &str) -> Vec<String> {
        let (rank, first) = match lang_code {
            "ja" => self.japanese,
            "zh-TW" => self.traditional_chinese,
            code if code == "ar" || code.starts_with("ar-") => self.arabic,
            _ => (0, &[][..]),
        };
        let mut fonts: Vec<&str> = self.fonts.iter().copied().filter(|f| !first.contains(f)).collect();
        fonts.splice(rank..rank, first.iter().copied());
        fonts.into_iter().map(String::from).collect()
    }
}

/// Platform UI font fallback chain ordered for the active locale code (`"ja"` prefers native
/// Japanese Kanji faces ahead of Simplified/Traditional Chinese Hanzi faces; `"zh-TW"` prioritizes
/// Traditional Chinese faces; `"ar"` prioritizes native Arabic faces).
pub fn rooftop_ui_fallbacks_for_code(lang_code: &str) -> Vec<String> {
    #[cfg(target_os = "windows")]
    let fallbacks = &WINDOWS_UI_FALLBACKS;
    #[cfg(target_os = "macos")]
    let fallbacks = &MACOS_UI_FALLBACKS;
    #[cfg(not(any(target_os = "windows", target_os = "macos")))]
    let fallbacks = &LINUX_UI_FALLBACKS;
    fallbacks.for_code(lang_code)
}

/// Locale-aware Rooftop UI font stack: bundled Barlow with bundled Rooftop Emoji color fallback
/// followed by bundled Devanagari and locale-ordered OS script fallbacks (JP Kanji before Chinese
/// Hanzi when `lang_code == "ja"`) so non-Latin scripts render accurately on every OS.
pub fn rooftop_ui_font_for_code(weight: gpui::FontWeight, lang_code: &str) -> gpui::Font {
    gpui::Font {
        family: "Barlow".into(),
        fallbacks: Some(gpui::FontFallbacks::from_fonts(rooftop_ui_fallbacks_for_code(lang_code))),
        weight,
        ..Default::default()
    }
}

/// Locale-aware Rooftop UI font stack reading the active extra language code (`"ja"`, `"zh-CN"`, etc.).
pub fn rooftop_ui_font_for_lang(weight: gpui::FontWeight, lang: crate::i18n::Lang) -> gpui::Font {
    rooftop_ui_font_for_code(weight, crate::i18n::active_code(lang))
}

/// Default Rooftop UI font stack (automatically respects an active extra UI language like `"ja"`).
pub fn rooftop_ui_font(weight: gpui::FontWeight) -> gpui::Font {
    rooftop_ui_font_for_code(weight, crate::i18n::extra().unwrap_or("en"))
}

/// Cross-platform monospace font stack for stream quality pills, clocks, counters, and code blocks.
/// Keeps native OS monospace faces AND bundled `"Barlow"` strictly BEFORE `"Rooftop Emoji"` so
/// systems without `JetBrains Mono` installed never fall back to emoji keycap bitmaps for ASCII
/// digits (`0-9`), `#`, or `*`.
pub fn rooftop_mono_font_for_code(weight: gpui::FontWeight, lang_code: &str) -> gpui::Font {
    #[cfg(target_os = "windows")]
    let mono_fallbacks: &[&str] = &["Cascadia Mono", "Consolas", "Courier New"];
    #[cfg(target_os = "macos")]
    let mono_fallbacks: &[&str] = &["SF Mono", "Menlo", "Monaco"];
    #[cfg(not(any(target_os = "windows", target_os = "macos")))]
    let mono_fallbacks: &[&str] = &["DejaVu Sans Mono", "Liberation Mono", "Noto Sans Mono", "Ubuntu Mono"];
    rooftop_chat_font("JetBrains Mono", mono_fallbacks, weight, lang_code)
}

/// Default cross-platform monospace font stack for Rooftop UI elements.
pub fn rooftop_mono_font(weight: gpui::FontWeight) -> gpui::Font {
    rooftop_mono_font_for_code(weight, crate::i18n::extra().unwrap_or("en"))
}

/// Custom chat typography stack that always keeps bundled `"Barlow"` strictly BEFORE
/// `"Rooftop Emoji"`: when an optional OS font (e.g. `Trebuchet MS`, `Georgia`, `Arial Black`)
/// is absent on Linux/minimal systems, ASCII digits `0-9`, `#`, and `*` fall back to crisp
/// bundled Latin text instead of `Rooftop Emoji` standalone keycap bitmap glyphs, while real
/// emojis still resolve directly to `Rooftop Emoji`.
pub fn rooftop_chat_font(
    family: &'static str,
    extra_before_barlow: &[&str],
    weight: gpui::FontWeight,
    lang_code: &str,
) -> gpui::Font {
    let mut fallbacks: Vec<String> = Vec::with_capacity(extra_before_barlow.len() + 16);
    for &extra in extra_before_barlow {
        fallbacks.push(extra.into());
    }
    fallbacks.push("Barlow".into());
    fallbacks.extend(rooftop_ui_fallbacks_for_code(lang_code));
    gpui::Font {
        family: family.into(),
        fallbacks: Some(gpui::FontFallbacks::from_fonts(fallbacks)),
        weight,
        ..Default::default()
    }
}

/// Emoji-first color font stack for the Emoji Picker and reaction buttons: prefers the bundled
/// Rooftop Emoji bitmap font, then immediately falls back to the host OS color emoji font
/// (before monochrome symbol fonts like Noto Sans Symbols / Apple Symbols / Segoe UI Symbol)
/// so every Unicode 16.0 emoji renders in full color.
pub fn rooftop_emoji_font() -> gpui::Font {
    #[cfg(target_os = "windows")]
    let fallbacks: Vec<String> = vec![
        "Segoe UI Emoji".into(),
        "Segoe UI".into(),
        "Segoe UI Symbol".into(),
    ];
    #[cfg(target_os = "macos")]
    let fallbacks: Vec<String> = vec![
        "Apple Color Emoji".into(),
        ".AppleSystemUIFont".into(),
        "Apple Symbols".into(),
    ];
    #[cfg(not(any(target_os = "windows", target_os = "macos")))]
    let fallbacks: Vec<String> = vec![
        "Noto Color Emoji".into(),
        "Twemoji".into(),
        "EmojiOne Color".into(),
        "Noto Sans".into(),
        "DejaVu Sans".into(),
    ];
    gpui::Font {
        family: "Rooftop Emoji".into(),
        fallbacks: Some(gpui::FontFallbacks::from_fonts(fallbacks)),
        weight: gpui::FontWeight::NORMAL,
        ..Default::default()
    }
}
