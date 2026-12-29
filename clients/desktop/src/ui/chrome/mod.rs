use gpui::{
    Animation, AnimationExt, AnyElement, BoxShadow, Context, FontWeight, MouseButton, ObjectFit,
    RenderImage, Rgba, SharedString, Window, WindowControlArea, div, img, millis, point,
    prelude::*, px, rgb, rgba, svg,
};
use std::sync::Arc;

use crate::{
    assets::{brand_svg, icon},
    i18n::Words,
    net::ConnStatus,
    store::PresenceStatus,
    theme::ThemeTokens,
    ui::{ActiveView, ModalKind, RooftopApp, StartupUpdateGate, a11y::TipButton, motion},
    updater::{UpdateStatus, count_releases_between, short_ver},
};

#[cfg(test)]
mod tests;

// One file per subject (they were here: what was private is pub(super)).
mod avatars;
mod window_buttons;
mod top_bar;
mod live_dock;
mod banners;
mod status_bar;
mod updates;
pub use self::{
    avatars::*,
    window_buttons::*,
    top_bar::*,
    live_dock::*,
    banners::*,
    status_bar::*,
    updates::*,
};

