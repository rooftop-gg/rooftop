//! Faces: the single reusable Rooftop `Avatar` component (user, official, webhook),
//! status indicators, official/team/bot badges, and the trust banner.
use super::*;
use crate::assets::ResolvedAvatar;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum AvatarStatus {
    Online,
    Away,
    Busy,
    Bot,
    Offline,
}

impl AvatarStatus {
    pub fn from_presence(p: PresenceStatus) -> Self {
        match p {
            PresenceStatus::Online => Self::Online,
            PresenceStatus::Away => Self::Away,
            PresenceStatus::Busy => Self::Busy,
            PresenceStatus::Invisible => Self::Offline,
        }
    }

    pub fn from_friend(online: bool, status: Option<&str>) -> Self {
        if !online {
            return Self::Offline;
        }
        match status {
            Some("away") => Self::Away,
            Some("busy") => Self::Busy,
            _ => Self::Online,
        }
    }

    pub fn from_member(online: bool, is_bot: bool, status: Option<&str>) -> Self {
        if !online {
            return Self::Offline;
        }
        if is_bot {
            return Self::Bot;
        }
        Self::from_friend(true, status)
    }
}

/// Geometry of an `Avatar` frame.
#[derive(Debug, Clone, Copy, PartialEq)]
pub enum AvatarShape {
    /// Circular user / friend / member / official avatar.
    Circle,
    /// Rounded square (squircle) used for webhooks, deploys, and spaces.
    Squircle(f32),
}

/// Visual kind rendered by the unified `Avatar` component.
#[derive(Clone)]
pub enum AvatarKind {
    /// User / member / friend portrait (custom photo, preset, neutral loading surface, or optional initial).
    User {
        resolved: ResolvedAvatar,
        fallback_initial: Option<String>,
        fallback_bg: Option<Rgba>,
        fallback_fg: Option<Rgba>,
    },
    /// Verified official Rooftop system account (brand R glyph on accent circle).
    Official,
    /// Webhook / deploy bot avatar (custom logo -> neutral loading surface -> colored icon tile).
    Webhook {
        resolved: ResolvedAvatar,
        color: u32,
        icon_name: &'static str,
    },
}

/// Single canonical, reusable Rooftop Avatar component across every Desktop surface.
///
/// Guarantees:
/// - Strict 2-sibling layering inside a borderless `relative` wrapper so borders NEVER paint over
///   presence dots.
/// - Consistent `ObjectFit::Cover` clipping on every image (zero distortion).
/// - Zero Flash-of-Wrong-Avatar (FOWA): `ResolvedAvatar::Loading` renders a clean neutral surface
///   rather than a wrong default anime portrait or generic icon.
#[derive(Clone)]
pub struct Avatar {
    kind: AvatarKind,
    size: f32,
    shape: AvatarShape,
    status: Option<AvatarStatus>,
    ring: bool,
    solid_offline_dot: bool,
    cutout_bg: Option<Rgba>,
    border_width: f32,
    border_color: Option<Rgba>,
}

impl Avatar {
    /// Standard circular user avatar (no presence dot unless `.status(...)` is set).
    pub fn user(resolved: ResolvedAvatar, size: f32) -> Self {
        Self {
            kind: AvatarKind::User {
                resolved,
                fallback_initial: None,
                fallback_bg: None,
                fallback_fg: None,
            },
            size,
            shape: AvatarShape::Circle,
            status: None,
            ring: false,
            solid_offline_dot: false,
            cutout_bg: None,
            border_width: 1.0,
            border_color: None,
        }
    }

    /// Circular user avatar from a raw optional `RenderImage` (convenience wrapper).
    pub fn from_image(image: Option<Arc<RenderImage>>, size: f32) -> Self {
        let resolved = match image {
            Some(im) => ResolvedAvatar::Image(im),
            None => ResolvedAvatar::Loading,
        };
        Self::user(resolved, size)
    }

    /// Official Rooftop system account avatar (e.g. Support Rooftop).
    pub fn official(size: f32) -> Self {
        Self {
            kind: AvatarKind::Official,
            size,
            shape: AvatarShape::Circle,
            status: None,
            ring: false,
            solid_offline_dot: false,
            cutout_bg: None,
            border_width: 1.0,
            border_color: None,
        }
    }

    /// Webhook / deploy bot squircle avatar.
    ///
    /// Renders:
    /// - `ResolvedAvatar::Image(im)`: crisp custom logo inside rounded frame
    /// - `ResolvedAvatar::Loading`: neutral surface (never flashes fallback rocket/zap icon!)
    /// - `ResolvedAvatar::Empty`: colored icon badge (`icon_name` tinted with `color`)
    pub fn webhook(resolved: ResolvedAvatar, color: u32, icon_name: &'static str, size: f32) -> Self {
        let radius = if size <= 20.0 {
            5.0
        } else if size <= 32.0 {
            9.0
        } else {
            10.0
        };
        Self {
            kind: AvatarKind::Webhook {
                resolved,
                color,
                icon_name,
            },
            size,
            shape: AvatarShape::Squircle(radius),
            status: None,
            ring: false,
            solid_offline_dot: false,
            cutout_bg: None,
            border_width: 1.0,
            border_color: None,
        }
    }

    #[cfg(test)]
    pub fn shape(mut self, shape: AvatarShape) -> Self {
        self.shape = shape;
        self
    }

    pub fn status(mut self, status: AvatarStatus, cutout_bg: Rgba) -> Self {
        self.status = Some(status);
        self.cutout_bg = Some(cutout_bg);
        self
    }

    pub fn ring(mut self, ring: bool) -> Self {
        self.ring = ring;
        self
    }

    pub fn solid_offline_dot(mut self, solid: bool) -> Self {
        self.solid_offline_dot = solid;
        self
    }

    pub fn border(mut self, width: f32, color: Rgba) -> Self {
        self.border_width = width;
        self.border_color = Some(color);
        self
    }

    pub fn borderless(mut self) -> Self {
        self.border_width = 0.0;
        self.border_color = None;
        self
    }

    /// Optional initial fallback shown ONLY when `ResolvedAvatar::Empty` (never while `Loading`).
    pub fn fallback_initial(mut self, initial: impl Into<String>, bg: Rgba, fg: Rgba) -> Self {
        if let AvatarKind::User {
            ref mut fallback_initial,
            ref mut fallback_bg,
            ref mut fallback_fg,
            ..
        } = self.kind
        {
            *fallback_initial = Some(initial.into());
            *fallback_bg = Some(bg);
            *fallback_fg = Some(fg);
        }
        self
    }

    fn apply_radius(&self, el: gpui::Div) -> gpui::Div {
        match self.shape {
            AvatarShape::Circle => el.rounded_full(),
            AvatarShape::Squircle(r) => el.rounded(px(r)),
        }
    }

    fn apply_img_radius(&self, el: gpui::Img) -> gpui::Img {
        match self.shape {
            AvatarShape::Circle => el.rounded_full(),
            AvatarShape::Squircle(r) => el.rounded(px(r)),
        }
    }

    fn apply_border(&self, el: gpui::Div, color: Rgba) -> gpui::Div {
        if self.border_width <= 0.0 {
            el
        } else if self.border_width >= 3.5 {
            el.border_4().border_color(color)
        } else if self.border_width >= 1.75 {
            el.border_2().border_color(color)
        } else {
            el.border_1().border_color(color)
        }
    }

    pub fn render(self, t: ThemeTokens) -> AnyElement {
        match &self.kind {
            AvatarKind::Official => {
                let glyph = (self.size * 0.56).round();
                return self
                    .apply_radius(div())
                    .w(px(self.size))
                    .h(px(self.size))
                    .flex_shrink_0()
                    .bg(t.c(t.accent))
                    .border_1()
                    .border_color(t.ca(t.accent_soft, 0x66))
                    .flex()
                    .items_center()
                    .justify_center()
                    .child(brand_svg("rooftop-r-glyph", glyph, glyph).text_color(rgb(0xFFFFFF)))
                    .into_any_element();
            }
            AvatarKind::Webhook {
                resolved,
                color,
                icon_name,
            } => {
                let col = *color;
                let ico = *icon_name;
                return match resolved {
                    ResolvedAvatar::Image(im) => {
                        let base = self
                            .apply_radius(div())
                            .flex_shrink_0()
                            .w(px(self.size))
                            .h(px(self.size))
                            .overflow_hidden()
                            .bg(t.c(t.s2));
                        let border_col = self.border_color.unwrap_or_else(|| t.hairline());
                        self.apply_border(base, border_col)
                            .child(
                                self.apply_img_radius(img(im.clone()).size_full())
                                    .object_fit(ObjectFit::Cover),
                            )
                            .into_any_element()
                    }
                    ResolvedAvatar::Loading => {
                        let base = self
                            .apply_radius(div())
                            .flex_shrink_0()
                            .w(px(self.size))
                            .h(px(self.size))
                            .overflow_hidden()
                            .bg(t.c(t.s3));
                        let border_col = self.border_color.unwrap_or_else(|| t.hairline());
                        self.apply_border(base, border_col).into_any_element()
                    }
                    ResolvedAvatar::Empty => {
                        let ico_sz = (self.size * 0.45).clamp(9.5, 22.0);
                        let base = self
                            .apply_radius(div())
                            .flex_shrink_0()
                            .w(px(self.size))
                            .h(px(self.size))
                            .bg(t.ca(col, 0x22))
                            .flex()
                            .items_center()
                            .justify_center();
                        let border_col = self.border_color.unwrap_or_else(|| t.ca(col, 0x66));
                        self.apply_border(base, border_col)
                            .child(icon(ico, ico_sz, rgb(col)))
                            .into_any_element()
                    }
                };
            }
            AvatarKind::User { .. } => {}
        }

        let AvatarKind::User {
            resolved,
            fallback_initial,
            fallback_bg,
            fallback_fg,
        } = &self.kind
        else {
            unreachable!();
        };

        let offline = self.status == Some(AvatarStatus::Offline);
        let inner_content = |box_el: gpui::Div| -> gpui::Div {
            match resolved {
                ResolvedAvatar::Image(im) => box_el.child(
                    self.apply_img_radius(img(im.clone()).size_full())
                        .object_fit(ObjectFit::Cover),
                ),
                ResolvedAvatar::Loading => box_el,
                ResolvedAvatar::Empty => {
                    if let Some(ini) = fallback_initial.as_ref() {
                        box_el
                            .flex()
                            .items_center()
                            .justify_center()
                            .bg(fallback_bg.unwrap_or_else(|| t.c(t.s3)))
                            .text_size(px((self.size * 0.42).max(9.0)))
                            .font_weight(FontWeight::BOLD)
                            .text_color(fallback_fg.unwrap_or_else(|| t.c(t.t1)))
                            .child(ini.clone())
                    } else {
                        box_el
                    }
                }
            }
        };

        // Layer 1: circular/squircle avatar image + optional presence ring
        let avatar_layer: AnyElement = if self.ring {
            let ring_col = match self.status.unwrap_or(AvatarStatus::Online) {
                AvatarStatus::Online => t.c(t.green),
                AvatarStatus::Away => t.c(t.amber),
                AvatarStatus::Busy => t.c(t.red),
                AvatarStatus::Bot => rgb(if t.is_light { 0x0891B2 } else { 0x22D3EE }),
                AvatarStatus::Offline => t.ca(t.t1, 0x22),
            };
            let inner = inner_content(
                self.apply_radius(div())
                    .size_full()
                    .overflow_hidden()
                    .bg(t.c(t.s3)),
            );
            self.apply_radius(div())
                .size_full()
                .p(px(2.))
                .bg(t.c(t.s2))
                .border_1()
                .border_color(ring_col)
                .when(offline, |el| el.opacity(0.72))
                .child(inner)
                .into_any_element()
        } else {
            let border_col = self.border_color.unwrap_or_else(|| t.ca(t.t1, 0x1E));
            let base = self.apply_border(
                self.apply_radius(div())
                    .size_full()
                    .overflow_hidden()
                    .bg(t.c(t.s3)),
                border_col,
            );
            inner_content(base)
                .when(offline, |el| el.opacity(0.76))
                .into_any_element()
        };

        // No presence dot requested -> return the single framed avatar directly.
        let Some(status) = self.status else {
            return div()
                .flex_shrink_0()
                .w(px(self.size))
                .h(px(self.size))
                .child(avatar_layer)
                .into_any_element();
        };

        let cutout_bg = self.cutout_bg.unwrap_or_else(|| t.c(t.s1));
        let dot_sz = if self.size >= 38.0 {
            11.0
        } else if self.size >= 32.0 {
            10.0
        } else {
            9.5
        };
        let inset = -1.0;

        // Layer 2: presence indicator dot painted strictly AFTER Layer 1 so it sits cleanly on top
        let dot_layer = render_presence_dot(status, dot_sz, cutout_bg, self.solid_offline_dot, t)
            .absolute()
            .bottom(px(inset))
            .right(px(inset));

        div()
            .relative()
            .flex_shrink_0()
            .w(px(self.size))
            .h(px(self.size))
            .child(avatar_layer)
            .child(dot_layer)
            .into_any_element()
    }
}

/// Single shared presence indicator dot (green / amber / red+bar / cyan bot / hollow or solid gray)
/// reused by `Avatar` and floating DM dock bubbles so presence visuals never drift across surfaces.
pub fn render_presence_dot(
    status: AvatarStatus,
    dot_sz: f32,
    cutout_bg: Rgba,
    solid_offline_dot: bool,
    t: ThemeTokens,
) -> gpui::Div {
    let (inner, side, corner) = match status {
        AvatarStatus::Online => (div().rounded_full().bg(t.c(t.green)), dot_sz + 3., None),
        AvatarStatus::Away => (div().rounded_full().bg(t.c(t.amber)), dot_sz + 3., None),
        AvatarStatus::Busy => (
            div()
                .rounded_full()
                .bg(t.c(t.red))
                .flex()
                .items_center()
                .justify_center()
                .child(
                    div()
                        .w(px(f32::max((dot_sz - 1.) * 0.55, 5.)))
                        .h(px(1.5))
                        .rounded_full()
                        .bg(rgb(0xFFFFFF)),
                ),
            dot_sz + 3.,
            None,
        ),
        AvatarStatus::Bot => (
            div()
                .rounded(px(2.5))
                .bg(rgb(if t.is_light { 0x0891B2 } else { 0x22D3EE })),
            dot_sz + 3.,
            Some(4.),
        ),
        AvatarStatus::Offline if solid_offline_dot => {
            (div().rounded_full().bg(t.c(t.t3)), dot_sz + 3., None)
        }
        AvatarStatus::Offline => (
            div()
                .rounded_full()
                .bg(cutout_bg)
                .border_2()
                .border_color(t.c(t.t3)),
            dot_sz + 4.,
            None,
        ),
    };
    div()
        .w(px(side))
        .h(px(side))
        .map(|d| match corner {
            Some(corner) => d.rounded(px(corner)),
            None => d.rounded_full(),
        })
        .bg(cutout_bg)
        .p(px(2.))
        .flex()
        .items_center()
        .justify_center()
        .child(inner.size_full())
}

/// Canonical round avatar + presence indicator (delegates to the unified `Avatar` component).
pub fn render_avatar(
    image: Option<Arc<RenderImage>>,
    size: f32,
    status: AvatarStatus,
    ring: bool,
    solid_offline_dot: bool,
    cutout_bg: Rgba,
    t: ThemeTokens,
) -> AnyElement {
    Avatar::from_image(image, size)
        .status(status, cutout_bg)
        .ring(ring)
        .solid_offline_dot(solid_offline_dot)
        .render(t)
}

/// Official Rooftop system account avatar (e.g. Support Rooftop): brand R glyph on accent badge.
pub fn render_official_avatar(size: f32, t: ThemeTokens) -> AnyElement {
    Avatar::official(size).render(t)
}

/// Crisp verified "Officiel" / "Official" badge shown next to official system accounts (e.g. Support Rooftop).
pub fn render_official_badge(w: Words, t: ThemeTokens) -> gpui::Div {
    div()
        .flex_shrink_0()
        .flex()
        .items_center()
        .gap(px(3.))
        .px(px(5.5))
        .py(px(1.))
        .rounded(px(5.))
        .bg(t.c(t.accent))
        .border_1()
        .border_color(t.ca(0xFFFFFF, 0x33))
        .text_size(crate::theme::fsz(10.))
        .font_weight(FontWeight::BOLD)
        .text_color(rgb(0xFFFFFF))
        .child(icon("shield", 10.5, rgb(0xFFFFFF)))
        .child(w.t("Officiel", "Official"))
}

/// Compact verified Rooftop Team icon badge so inline rows (members, friends, chat, DM dock)
/// never truncate usernames; full text label lives on profile cards (`render_team_pill`).
pub fn render_team_badge(_w: Words, t: ThemeTokens) -> gpui::Div {
    let ink = if t.is_light { t.c(t.accent) } else { t.c(t.accent_soft) };
    div()
        .flex_shrink_0()
        .w(px(17.))
        .h(px(17.))
        .flex()
        .items_center()
        .justify_center()
        .rounded(px(5.))
        .bg(t.ca(t.accent, if t.is_light { 0x1A } else { 0x24 }))
        .border_1()
        .border_color(t.ca(t.accent, if t.is_light { 0x4D } else { 0x66 }))
        .child(icon("shield", 10.5, ink))
}

/// Full verified Rooftop Team pill for spacious profile cards and info panels.
pub fn render_team_pill(w: Words, t: ThemeTokens) -> gpui::Div {
    let ink = if t.is_light { t.c(t.accent) } else { t.c(t.accent_soft) };
    div()
        .flex_shrink_0()
        .flex()
        .items_center()
        .gap(px(3.))
        .px(px(5.5))
        .py(px(1.))
        .rounded(px(5.))
        .bg(t.ca(t.accent, if t.is_light { 0x1A } else { 0x24 }))
        .border_1()
        .border_color(t.ca(t.accent, if t.is_light { 0x4D } else { 0x66 }))
        .text_size(crate::theme::fsz(10.))
        .font_weight(FontWeight::SEMIBOLD)
        .text_color(ink)
        .child(icon("shield", 10.5, ink))
        .child(w.t("Team Rooftop", "Rooftop Team"))
}

/// Dedicated BOT badge matching Rooftop's badge system for automated bot accounts.
pub fn render_bot_badge(t: ThemeTokens) -> gpui::Div {
    let base_hex = if t.is_light { 0x0891B2 } else { 0x22D3EE };
    let ink = if t.is_light { rgb(0x0E7490) } else { rgb(0x67E8F9) };
    div()
        .flex_shrink_0()
        .flex()
        .items_center()
        .gap(px(3.))
        .px(px(5.5))
        .py(px(1.))
        .rounded(px(5.))
        .bg(t.ca(base_hex, if t.is_light { 0x1E } else { 0x26 }))
        .border_1()
        .border_color(t.ca(base_hex, if t.is_light { 0x5C } else { 0x6B }))
        .text_size(crate::theme::fsz(9.5))
        .font_weight(FontWeight::BOLD)
        .text_color(ink)
        .child(icon("bot", 10.5, ink))
        .child("BOT")
}

/// Slim verified anti-scam notice shown at the top of official Support Rooftop conversations.
pub fn render_official_trust_banner(w: Words, t: ThemeTokens) -> AnyElement {
    let ink = if t.is_light { t.c(t.accent) } else { t.c(t.accent_soft) };
    let msg = w.t(
        "Compte officiel Rooftop vérifié · L'équipe ne te demandera jamais ton code de connexion ni ton mot de passe.",
        "Verified official Rooftop account · Our team will never ask for your login code or password.",
    );
    div()
        .id("official-trust-banner")
        .role(gpui::Role::Status)
        .aria_label(msg)
        .w_full()
        .flex_shrink_0()
        .px(px(14.))
        .py(px(7.))
        .bg(t.ca(t.accent, if t.is_light { 0x10 } else { 0x18 }))
        .border_b_1()
        .border_color(t.hairline())
        .flex()
        .items_center()
        .gap(px(7.))
        .child(icon("shield", 13.5, ink))
        .child(
            div()
                .flex_1()
                .min_w_0()
                .text_size(crate::theme::fsz(11.5))
                .text_color(t.c(t.t2))
                .child(msg),
        )
        .into_any_element()
}
