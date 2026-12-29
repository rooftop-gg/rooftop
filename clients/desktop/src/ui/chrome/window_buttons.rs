//! The window's own buttons (close, minimize, maximize), on the side each system puts them.
use super::*;

/// The Mac draws its own close/minimize/zoom lights at the top left (Electron `titleBarStyle: 'hidden'`,
/// `trafficLightPosition` 14,14): the bar leaves them room and draws no buttons of its own there.
pub(super) const MAC: bool = cfg!(target_os = "macos");

/// Windows' caption buttons sit flush in the window's top-right corner, 46 px wide, the close one red under the mouse.
pub(super) const WINDOWS: bool = cfg!(target_os = "windows");

/// Which end of the bar.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum BarSide {
    Left,
    Right,
}

/// The window's own buttons on one end of the bar, as the system shows them (Electron `electron/window-buttons.ts`):
/// none on the Mac (its lights), minimize, maximize and close on the right on Windows, and on Linux the desktop's
/// own buttons and order (`button-layout`, read by gpui), less what the compositor cannot do.
/// `ROOFTOP_WINDOW_BUTTONS` says a layout for this app alone.
pub fn window_buttons_on(side: BarSide, window: &Window, cx: &gpui::App) -> Vec<gpui::WindowButton> {
    #[cfg(target_os = "macos")]
    {
        let _ = (side, window, cx);
        Vec::new()
    }
    #[cfg(target_os = "windows")]
    {
        let _ = (window, cx);
        match side {
            BarSide::Right => vec![gpui::WindowButton::Minimize, gpui::WindowButton::Maximize, gpui::WindowButton::Close],
            BarSide::Left => Vec::new(),
        }
    }
    #[cfg(not(any(target_os = "macos", target_os = "windows")))]
    {
        use gpui::{WindowButton, WindowButtonLayout};
        let some = |l: &WindowButtonLayout| l.left.iter().chain(l.right.iter()).any(Option::is_some);
        let layout = std::env::var("ROOFTOP_WINDOW_BUTTONS")
            .ok()
            .and_then(|said| WindowButtonLayout::parse(&said).ok())
            .filter(some)
            .or_else(|| cx.button_layout().filter(some))
            .unwrap_or_else(WindowButtonLayout::linux_default);
        let can = window.window_controls();
        let row = match side {
            BarSide::Left => layout.left,
            BarSide::Right => layout.right,
        };
        row.into_iter()
            .flatten()
            .filter(|button| match button {
                WindowButton::Minimize => can.minimize,
                WindowButton::Maximize => can.maximize,
                WindowButton::Close => true,
            })
            .collect()
    }
}

/// The part of a Windows caption button the system handles itself (`WM_NCHITTEST`), `None` for a plain button.
/// « Réduire » is a plain button: as a system one too, its click went two ways (the system's, which our
/// mouse-down stops, and ours) and testers saw it do nothing at times. Maximize keeps the system's part
/// for its snap layouts.
pub(crate) fn os_control_area(button: gpui::WindowButton) -> Option<WindowControlArea> {
    match button {
        gpui::WindowButton::Minimize => None,
        gpui::WindowButton::Maximize => Some(WindowControlArea::Max),
        gpui::WindowButton::Close => Some(WindowControlArea::Close),
    }
}

/// The window's own buttons on one end of the bar, drawn as the system draws them: thin glyphs (the ones Electron
/// draws, `assets/window/*.svg`), a quiet rounded button on Linux, Windows' flat caption buttons with the red close.
/// On Windows maximize and close are the system's own caption areas, so a pause on maximize offers its snap layouts.
/// `show_max` is false where the window does not maximize (the small column, the door).
pub fn render_window_buttons(
    side: BarSide,
    show_max: bool,
    w: Words,
    t: ThemeTokens,
    window: &Window,
    cx: &mut Context<RooftopApp>,
) -> Option<AnyElement> {
    let buttons: Vec<gpui::WindowButton> = window_buttons_on(side, window, cx)
        .into_iter()
        .filter(|button| show_max || *button != gpui::WindowButton::Maximize)
        .collect();
    if buttons.is_empty() {
        return None;
    }
    let maximized = window.is_maximized();
    let mut row = div()
        .flex_shrink_0()
        .flex()
        .items_center()
        .when(WINDOWS, |row| row.h_full())
        .when(!WINDOWS, |row| row.gap_1())
        .on_mouse_down(MouseButton::Left, |_, _, cx| cx.stop_propagation());
    for button in buttons {
        let (glyph, aria_name) = match button {
            gpui::WindowButton::Minimize => ("minimize", w.t("Réduire la fenêtre", "Minimize window")),
            gpui::WindowButton::Maximize if maximized => ("restore", w.t("Restaurer la fenêtre", "Restore window")),
            gpui::WindowButton::Maximize => ("maximize", w.t("Agrandir la fenêtre", "Maximize window")),
            gpui::WindowButton::Close => ("close", w.t("Fermer la fenêtre", "Close window")),
        };
        let close = button == gpui::WindowButton::Close;
        let group = SharedString::from(format!("winbtn-{}", button.id()));
        let el = div()
            .id(SharedString::from(format!("win-{}", button.id())))
            .role(gpui::Role::Button)
            .aria_label(aria_name)
            .group(group.clone())
            .flex()
            .items_center()
            .justify_center()
            .when(WINDOWS, |el| {
                el.w(px(46.))
                    .h_full()
                    .occlude()
                    .when_some(os_control_area(button), |el, area| el.window_control_area(area))
                    .hover(move |s| if close { s.bg(rgb(0xC42B1C)) } else { s.bg(t.btn_soft_bg()) })
            })
            .when(!WINDOWS, |el| {
                el.w(px(28.))
                    .h(px(28.))
                    .rounded(px(8.))
                    .hover(|s| s.bg(t.btn_soft_bg()).border_1().border_color(t.hairline_strong()))
            })
            .transitions(motion::tr_btn)
            .on_click(move |_, window, cx| {
                cx.stop_propagation();
                match button {
                    gpui::WindowButton::Minimize => {
                        window.dispatch_action(Box::new(super::super::MinimizeWindow), cx);
                    }
                    gpui::WindowButton::Maximize => window.zoom_window(),
                    gpui::WindowButton::Close => {
                        window.dispatch_action(Box::new(super::super::CloseWindow), cx);
                    }
                }
            })
            .child(
                svg()
                    .path(SharedString::from(format!("window/{glyph}.svg")))
                    .size(px(10.))
                    .text_color(t.c(t.t2))
                    .group_hover(group, move |s| s.text_color(if WINDOWS && close { rgb(0xFFFFFF) } else { t.c(t.t1) })),
            );
        row = row.child(el);
    }
    Some(row.into_any_element())
}

pub(crate) fn window_buttons_width(count: usize, windows: bool) -> f32 {
    if count == 0 {
        0.0
    } else if windows {
        (count as f32) * 46.0
    } else {
        (count as f32) * 28.0 + ((count - 1) as f32) * 4.0
    }
}
