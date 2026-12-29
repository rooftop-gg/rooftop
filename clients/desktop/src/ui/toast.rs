//! Unified in-app notification ("toast") design system for Rooftop Native.
//!
//! Every transient in-app notification (feedback sent/error, friend online, DM/@mention,
//! LIVE screen share, update ready, mic-switch undo, voice rejoin, call moved, copied/saved)
//! renders through these shared primitives so geometry, surface, elevation, typography,
//! action pills, dismiss buttons, and entrance motion stay 100% consistent across all themes.

use gpui::{
    AnimationExt, Div, FontWeight, MouseButton, Rgba, SharedString, Stateful, div, prelude::*, px,
    rgb,
};
use std::time::Instant;

use crate::{assets::icon, theme::ThemeTokens};

use super::motion;

/// Canonical toast card geometry shared by every in-app notification.
pub const TOAST_WIDTH: f32 = 344.0;
pub const TOAST_RADIUS: f32 = 14.0;
pub const TOAST_PAD_X: f32 = 12.0;
pub const TOAST_PAD_Y: f32 = 10.0;
pub const TOAST_GAP: f32 = 10.0;
pub const TOAST_BADGE_SIZE: f32 = 32.0;
pub const TOAST_BADGE_RADIUS: f32 = 10.0;
pub const TOAST_CLOSE_SIZE: f32 = 24.0;
pub const TOAST_CLOSE_RADIUS: f32 = 7.0;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ToastTone {
    Info,
    Success,
    Warn,
    Error,
    Live,
}

impl ToastTone {
    pub fn border(self, t: ThemeTokens) -> Rgba {
        match self {
            Self::Info => t.ca(t.accent, 0x66),
            Self::Success => t.ca(t.green, 0x66),
            Self::Warn => t.ca(t.amber, 0x70),
            Self::Error | Self::Live => t.ca(t.red, 0x78),
        }
    }

    pub fn hover_border(self, t: ThemeTokens) -> Rgba {
        match self {
            Self::Info => t.ca(t.accent, 0x9E),
            Self::Success => t.ca(t.green, 0x99),
            Self::Warn => t.ca(t.amber, 0xA8),
            Self::Error | Self::Live => t.ca(t.red, 0xAD),
        }
    }

    pub fn badge_bg(self, t: ThemeTokens) -> Rgba {
        match self {
            Self::Info => t.ca(t.accent, 0x24),
            Self::Success => t.ca(t.green, 0x22),
            Self::Warn => t.ca(t.amber, 0x24),
            Self::Error | Self::Live => t.ca(t.red, 0x24),
        }
    }

    pub fn accent_fg(self, t: ThemeTokens) -> Rgba {
        match self {
            Self::Info => t.c(t.accent_soft),
            Self::Success => {
                if t.is_light {
                    rgb(0x0A5E34)
                } else {
                    t.c(t.green)
                }
            }
            Self::Warn => t.c(t.amber),
            Self::Error | Self::Live => t.c(t.red_hi),
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ToastActionKind {
    Primary,
    Soft,
    Success,
    Danger,
}

#[derive(Debug, Clone)]
pub struct AppToast {
    pub id: u64,
    pub tone: ToastTone,
    pub icon_name: &'static str,
    pub title: String,
    pub subtitle: Option<String>,
    pub expires: Instant,
    /// What its button does.
    pub act: Option<ToastAct>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum ToastAct {
    /// Brings back the message just deleted.
    UndoDelete(u64),
}

/// Infer a clean semantic tone and leading icon for legacy single-line `push_toast(...)` messages.
pub fn infer_toast_meta(text: &str) -> (ToastTone, &'static str) {
    let low = text.to_ascii_lowercase();
    if low.contains("échoué")
        || low.contains("echoue")
        || low.contains("erreur")
        || low.contains("impossible")
        || low.contains("introuvable")
        || low.contains("refusé")
        || low.contains("failed")
        || low.contains("error")
        || low.contains("could not")
        || low.contains("unable")
        || low.contains("not found")
        || low.contains("unsupported")
        || low.contains("non pris en charge")
        || low.contains("not sent")
        || low.contains("pas été envoyé")
        || low.contains("n'avons pas pu")
        || low.contains("not accepted")
        || low.contains("pas accepté")
    {
        return (ToastTone::Error, "ban");
    }
    if low.contains("aucun")
        || low.contains("vide")
        || low.contains("minimum")
        || low.contains("rejoins le vocal")
        || low.contains("plus d'")
        || low.contains("no longer")
        || low.contains("n'existe plus")
        || low.contains("not in voice")
        || low.contains("empty")
        || low.contains("at least")
        || low.contains("connecte-toi")
        || low.contains("sign in")
        || low.contains("maximum")
        || low.contains("trop ")
    {
        return (ToastTone::Warn, "info");
    }
    if low.contains("copié")
        || low.contains("copie")
        || low.contains("copied")
    {
        return (ToastTone::Success, "copy");
    }
    if low.contains("envoyé")
        || low.contains("envoye")
        || low.contains("enregistré")
        || low.contains("ajouté")
        || low.contains("mis à jour")
        || low.contains("déconnectés")
        || low.contains("sent")
        || low.contains("saved")
        || low.contains("added")
        || low.contains("updated")
        || low.contains("created")
        || low.contains("créée")
    {
        return (ToastTone::Success, "check");
    }
    (ToastTone::Info, "info")
}

/// Standardized outer notification card shell shared by every toast variant.
pub fn toast_card(
    id: impl Into<SharedString>,
    tone: ToastTone,
    clickable: bool,
    t: ThemeTokens,
) -> Stateful<Div> {
    let border = tone.border(t);
    let hover_border = tone.hover_border(t);
    let base = div()
        .id(id.into())
        .relative()
        .occlude()
        .w(px(TOAST_WIDTH))
        .max_w(px(TOAST_WIDTH))
        .px(px(TOAST_PAD_X))
        .py(px(TOAST_PAD_Y))
        .rounded(px(TOAST_RADIUS))
        .bg(t.c(t.s1))
        .border_1()
        .border_color(border)
        .shadow(t.floating_shadow())
        .flex()
        .items_center()
        .gap(px(TOAST_GAP))
        .transitions(motion::tr_card)
        .on_mouse_down(MouseButton::Left, |_, _, cx| cx.stop_propagation())
        .on_mouse_down(MouseButton::Right, |_, _, cx| cx.stop_propagation());
    if clickable {
        base.cursor_pointer()
            .hover(move |s| s.bg(t.c(t.s2)).border_color(hover_border))
    } else {
        base
    }
}

/// Standardized 32x32 leading tinted icon badge (matches the 32px avatar optical anchor).
pub fn toast_icon_badge(icon_name: &'static str, tone: ToastTone, t: ThemeTokens) -> Div {
    div()
        .flex_shrink_0()
        .w(px(TOAST_BADGE_SIZE))
        .h(px(TOAST_BADGE_SIZE))
        .rounded(px(TOAST_BADGE_RADIUS))
        .bg(tone.badge_bg(t))
        .border_1()
        .border_color(tone.border(t))
        .flex()
        .items_center()
        .justify_center()
        .child(icon(icon_name, 15., tone.accent_fg(t)))
}

/// Standardized title + optional subtitle copy block inside a toast card.
pub fn toast_copy(
    title: impl Into<SharedString>,
    subtitle: Option<String>,
    subtitle_color: Option<Rgba>,
    t: ThemeTokens,
) -> Div {
    let title_str = title.into();
    let has_sub = subtitle.as_ref().is_some_and(|s| !s.trim().is_empty());
    let title_el = if has_sub {
        div()
            .truncate()
            .text_size(crate::theme::fsz(13.))
            .font_weight(FontWeight::SEMIBOLD)
            .text_color(t.c(t.t1))
            .child(title_str)
    } else {
        div()
            .text_size(crate::theme::fsz(12.5))
            .font_weight(FontWeight::SEMIBOLD)
            .text_color(t.c(t.t1))
            .child(title_str)
    };
    let mut col = div()
        .flex_1()
        .min_w_0()
        .flex()
        .flex_col()
        .gap(px(1.5))
        .child(title_el);
    if let Some(sub) = subtitle {
        if !sub.trim().is_empty() {
            col = col.child(
                div()
                    .truncate()
                    .text_size(crate::theme::fsz(11.5))
                    .font_weight(FontWeight::MEDIUM)
                    .text_color(subtitle_color.unwrap_or_else(|| t.c(t.t2)))
                    .child(sub),
            );
        }
    }
    col
}

/// Standardized 24x24 dismiss (`x`) button used across every toast card.
pub fn toast_close_btn(
    id: impl Into<SharedString>,
    label: impl Into<SharedString>,
    t: ThemeTokens,
) -> Stateful<Div> {
    div()
        .id(id.into())
        .role(gpui::Role::Button)
        .aria_label(label.into())
        .flex_shrink_0()
        .w(px(TOAST_CLOSE_SIZE))
        .h(px(TOAST_CLOSE_SIZE))
        .rounded(px(TOAST_CLOSE_RADIUS))
        .hover(move |s| s.bg(t.c(t.s3)))
        .transitions(motion::tr_btn)
        .flex()
        .items_center()
        .justify_center()
        .cursor_pointer()
        .on_mouse_down(MouseButton::Left, |_, _, cx| cx.stop_propagation())
        .on_mouse_down(MouseButton::Right, |_, _, cx| cx.stop_propagation())
        .child(icon("x", 12., t.c(t.t3)))
}

/// Standardized pill action button used on interactive toast cards.
pub fn toast_action_pill(
    id: impl Into<SharedString>,
    kind: ToastActionKind,
    label: impl Into<SharedString>,
    t: ThemeTokens,
) -> Stateful<Div> {
    let label: SharedString = label.into();
    let base = div()
        .id(id.into())
        .role(gpui::Role::Button)
        .aria_label(label.clone())
        .flex_shrink_0()
        .h(px(26.))
        .px(px(10.))
        .rounded_full()
        .flex()
        .items_center()
        .justify_center()
        .gap(px(4.))
        .text_size(crate::theme::fsz(11.5))
        .font_weight(FontWeight::SEMIBOLD)
        .transitions(motion::tr_btn)
        .cursor_pointer()
        .on_mouse_down(MouseButton::Left, |_, _, cx| cx.stop_propagation())
        .on_mouse_down(MouseButton::Right, |_, _, cx| cx.stop_propagation());
    match kind {
        ToastActionKind::Primary => base
            .bg(t.btn_pri_bg())
            .shadow(t.btn_pri_shadow())
            .hover(move |s| s.bg(t.btn_pri_hover_bg()))
            .text_color(rgb(0xFFFFFF))
            .child(label.clone()),
        ToastActionKind::Soft => base
            .bg(t.c(t.s2))
            .border_1()
            .border_color(t.hairline_strong())
            .hover(move |s| s.bg(t.c(t.s3)).border_color(t.c(t.accent)))
            .text_color(t.c(t.t1))
            .child(label.clone()),
        ToastActionKind::Success => base
            .bg(t.c(t.green))
            .hover(|s| s.opacity(0.9))
            .text_color(rgb(0x0A0A0C))
            .child(label.clone()),
        ToastActionKind::Danger => base
            .bg(t.c(t.red))
            .hover(|s| s.opacity(0.9))
            .text_color(rgb(0xFFFFFF))
            .child(label.clone()),
    }
}

/// Attach the canonical 220ms Rooftop glide-in animation to a toast card.
pub fn animate_toast_in<E>(el: E, anim_id: impl Into<gpui::ElementId>) -> impl IntoElement
where
    E: Styled + IntoElement + 'static,
{
    el.with_animation(anim_id, motion::anim_toast_in(), |el, d| {
        el.opacity(d).mt(px((1.0 - d) * 10.0))
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::theme::PaletteId;

    #[test]
    fn infers_semantic_tones_and_icons_for_fr_and_en() {
        assert_eq!(infer_toast_meta("Envoyé. Merci, on le lit."), (ToastTone::Success, "check"));
        assert_eq!(infer_toast_meta("Lien copié"), (ToastTone::Success, "copy"));
        assert_eq!(infer_toast_meta("Envoi échoué : timeout"), (ToastTone::Error, "ban"));
        assert_eq!(infer_toast_meta("Send failed: 500"), (ToastTone::Error, "ban"));
        assert_eq!(infer_toast_meta("Aucun téléphone enregistré"), (ToastTone::Warn, "info"));
        assert_eq!(infer_toast_meta("Connexion au salon…"), (ToastTone::Info, "info"));
    }

    #[test]
    fn tones_produce_distinct_translucent_borders_on_dark_and_light() {
        for pal in [PaletteId::Obsidian, PaletteId::Paper] {
            let t = ThemeTokens::for_palette(pal);
            for tone in [
                ToastTone::Info,
                ToastTone::Success,
                ToastTone::Warn,
                ToastTone::Error,
                ToastTone::Live,
            ] {
                let border = tone.border(t);
                assert!(border.alpha > 0.25 && border.alpha < 0.65, "border should stay translucent, got {}", border.alpha);
                let bg = tone.badge_bg(t);
                assert!(bg.alpha > 0.08 && bg.alpha < 0.25, "badge tint should stay subtle, got {}", bg.alpha);
            }
        }
    }
}
