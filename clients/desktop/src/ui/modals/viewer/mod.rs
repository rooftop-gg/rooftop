//! The viewer: a picture, a video, a PDF or a text over the whole window. Its bars, and where a picture lies.

mod gestures;
mod image;
pub(in crate::ui) mod pdf;
mod scrollbar;
mod text;
mod video;

use gpui::{
    AnimationExt, AnyElement, Context, Div, FontWeight, IntoElement, Rgba, SharedString, Stateful, Window, div, prelude::*, px, rgb, rgba,
};

use crate::{
    assets::icon,
    i18n::Words,
    theme::{ThemeTokens, fsz},
    ui::{RooftopApp, ViewFail, ViewKind, ViewerSaveState, a11y::TipButton, album_step, motion, pieces::button::icon_button},
};

pub(in crate::ui) const VIEWER_MIN_ZOOM: f32 = 1.0;
pub(in crate::ui) const VIEWER_MAX_ZOOM: f32 = 8.0;
/// Above and below what is shown: the bars' room.
pub(in crate::ui) const TOP: f32 = 68.;
pub(in crate::ui) const BOTTOM: f32 = 76.;

// The viewer is dark on every theme, as a cinema is.
fn dark() -> Rgba {
    rgba(0x05050AEE) // design-ok: the dark behind what is shown, on every theme
}
/// Nothing of the app is seen around a video on the whole screen.
fn opaque(color: Rgba) -> Rgba {
    Rgba { alpha: 1., ..color }
}
fn bar_bg() -> Rgba {
    rgba(0x141418F0) // design-ok: a bar over a picture, on every theme
}
fn bar_line() -> Rgba {
    rgba(0xFFFFFF28) // design-ok: the edge of a bar over a picture, on every theme
}
fn lit() -> Rgba {
    rgba(0xFFFFFF24) // design-ok: a button of a bar under the mouse, on every theme
}
fn ink() -> Rgba {
    rgb(0xFFFFFF) // design-ok: the words over a picture, on every theme
}
fn soft_ink() -> Rgba {
    rgba(0xFFFFFFA6) // design-ok: the quiet words over a picture, on every theme
}
fn done() -> Rgba {
    rgb(0x4ADE80) // design-ok: the green of what is done, over a picture
}

/// How long the mouse rests before the controls leave a video on the whole screen.
const REST: std::time::Duration = std::time::Duration::from_millis(2500);

/// The room beside what is shown: the arrows stand there, off the picture, when the window is wide enough.
fn side_room(vp_w: f32) -> f32 {
    if vp_w >= 900. { 176. } else { 96. }
}

pub(in crate::ui::modals) fn render(app: &mut RooftopApp, vp_w: f32, vp_h: f32, t: ThemeTokens, window: &mut Window, cx: &mut Context<RooftopApp>) -> impl IntoElement + use<> {
    app.viewing.window = (vp_w, vp_h);
    if app.viewer_glide_step(cx) {
        window.request_animation_frame();
    }
    let w = Words::new(app.store.lang);
    let kind = app.viewing.kind();
    if kind == Some(ViewKind::Video) && app.viewing.fail.is_none() {
        let snap = app.inline_video.snapshot();
        if snap.failed && snap.active_url.is_some() && snap.active_url == app.viewing.playing_url {
            app.viewer_failed(ViewFail::Play);
        }
    }
    let shown = match (kind, failure(app, w)) {
        (_, Some(said)) => fail_card(app, said, w, t, cx),
        (Some(ViewKind::Image), None) => image::render(app, w, cx),
        (Some(ViewKind::Video), None) => video::stage(app, w, cx),
        (Some(ViewKind::Pdf), None) => pdf::render(app, w, cx),
        (Some(ViewKind::Text), None) => text::render(app, w, t, cx),
        (None, None) => div().into_any_element(),
    };
    let failed = failure(app, w).is_some();
    let tool = match kind {
        _ if failed => None,
        Some(ViewKind::Image) => app.viewed_picture_size().map(|_| capsule("viewer-tool", cx).children(zoom_buttons(app, w, t, cx))),
        Some(ViewKind::Pdf) => pdf::tool(app, w, t, cx),
        Some(ViewKind::Video) => Some(video::player(app, w, t, cx)),
        _ => None,
    };
    // On the whole screen a video is alone: the page has its own controls, ours leave when the mouse rests.
    let in_video_fs = app.video_viewer_os_fullscreen && window.is_fullscreen();
    let alone = !failed && kind == Some(ViewKind::Video) && in_video_fs && video::alone(app);
    // macOS window traffic lights stay visible over the fullscreen viewer overlay whenever the window
    // is not in native macOS fullscreen, so rely on `!window.is_fullscreen()` directly.
    let reserve_mac_lights = cfg!(target_os = "macos") && !window.is_fullscreen();
    let scroll = if failed || alone { None } else { scrollbar::render(app, t, cx) };
    gestures::backdrop(div().id("fullscreen-viewer").bg(if in_video_fs { opaque(dark()) } else { dark() }), app, cx)
        .child(shown)
        .children(scroll)
        .when(!alone, |el| {
            el.children(title(app, vp_w, reserve_mac_lights, w, cx))
                .children(actions(app, failed, w, t, cx))
                .children(arrow(app, -1, w, cx))
                .children(arrow(app, 1, w, cx))
        })
        .when_some(tool.filter(|_| !alone), |el, tool| {
            el.child(div().absolute().bottom(px(16.)).left_0().right_0().flex().justify_center().child(tool))
        })
        .children(save_notice(app, vp_w, reserve_mac_lights, w, cx))
        .with_animation(("viewer-bg-in", app.modal_open_seq), motion::anim_modal_backdrop(), |el, d| el.opacity(d))
}

/// A dark bar over what is shown.
fn capsule(id: &'static str, cx: &mut Context<RooftopApp>) -> Stateful<Div> {
    div()
        .id(id)
        .h(px(44.))
        .px(px(6.))
        .rounded_full()
        .bg(bar_bg())
        .border_1()
        .border_color(bar_line())
        .shadow_lg()
        .flex()
        .items_center()
        .gap(px(2.))
        .map(|el| gestures::keep_open(el, cx))
        .on_click(|_, _, cx| cx.stop_propagation())
}

/// A round button of a bar.
fn sign(id: &'static str, name: &'static str, label: impl Into<SharedString>, on: bool, t: ThemeTokens) -> Stateful<Div> {
    let color = if name == "check" { done() } else { ink() };
    icon_button(id, 34., icon(name, 16., color), if on { lit() } else { Rgba::default() })
        .rounded_full()
        .tip_button(label, t)
        .when(!on, |el| el.opacity(0.35).cursor_default())
}

/// Horizontal frame `(left_px, max_width_px)` for the viewer's top-left filename capsule.
/// Reserves 84 px on windowed macOS so the capsule clears the traffic light buttons (`x = 14..66`)
/// without colliding with the top-right action bar.
pub(in crate::ui) fn viewer_title_frame(vp_w: f32, reserve_mac_lights: bool) -> (f32, f32) {
    let left = if reserve_mac_lights { 84.0 } else { 14.0 };
    let max_w = (vp_w - left - 246.0).clamp(140.0, 520.0);
    (left, max_w)
}

/// What the file is: its name, its size, its place among those of the message.
fn title(app: &RooftopApp, vp_w: f32, reserve_mac_lights: bool, w: Words, cx: &mut Context<RooftopApp>) -> Option<Div> {
    let file = app.viewing.file()?;
    let count = app.viewing.files.len();
    let mut facts: Vec<String> = file.size.map(crate::ui::room::format_bytes).into_iter().collect();
    if count > 1 {
        facts.push(w.t("{0} sur {1}", "{0} of {1}").replace("{0}", &(app.viewing.at + 1).to_string()).replace("{1}", &count.to_string()));
    }
    // The server does not know the name of an older picture; a video of the web has none.
    let name = file.name.clone().filter(|n| !n.trim().is_empty()).unwrap_or_else(|| match file.kind {
        ViewKind::Image => w.t("Image", "Image").to_string(),
        ViewKind::Video => w.t("Vidéo", "Video").to_string(),
        ViewKind::Pdf | ViewKind::Text => file.shown_name(),
    });
    let (left, max_w) = viewer_title_frame(vp_w, reserve_mac_lights);
    Some(div().absolute().top(px(14.)).left(px(left)).max_w(px(max_w)).child(
        capsule("viewer-title", cx)
            .px(px(18.))
            .gap(px(8.))
            .child(div().min_w_0().truncate().text_size(fsz(13.)).font_weight(FontWeight::SEMIBOLD).text_color(ink()).child(name))
            .when(!facts.is_empty(), |el| {
                el.child(div().flex_shrink_0().text_size(fsz(13.)).text_color(soft_ink()).child(facts.join(" · ")))
            }),
    ))
}

/// Copying, saving, opening elsewhere, closing.
fn actions(app: &RooftopApp, failed: bool, w: Words, t: ThemeTokens, cx: &mut Context<RooftopApp>) -> Option<Div> {
    let file = app.viewing.file()?;
    let key = file.picture_key();
    let copied = |key: &str| app.copied_code_key.as_ref().is_some_and(|(k, at)| k == key && at.elapsed().as_millis() < 1650);
    let saving = matches!(app.viewer_save, Some(ViewerSaveState::Saving));
    let saved = matches!(app.viewer_save, Some(ViewerSaveState::Saved { .. }));
    let public = file.is_public().then(|| file.url.clone());
    let fetched = file.url.starts_with("http");
    let copy = match file.kind {
        ViewKind::Image if !failed && (fetched || app.images.get_remote_bytes(&key).is_some()) => {
            let yes = copied(&format!("img-copy:{key}"));
            let label = if yes { w.copied() } else { w.t("Copier l’image", "Copy image") };
            Some(sign("viewer-copy", if yes { "check" } else { "copy" }, label, true, t).on_click(cx.listener(move |this, _, _, cx| {
                cx.stop_propagation();
                this.copy_remote_image_to_clipboard(&key, None, cx);
            })))
        }
        ViewKind::Text if app.viewing.text.is_some() => {
            let yes = copied("viewer-text");
            let label = if yes { w.copied() } else { w.t("Copier le texte", "Copy text") };
            Some(sign("viewer-copy", if yes { "check" } else { "copy" }, label, true, t).on_click(cx.listener(|this, _, _, cx| {
                cx.stop_propagation();
                this.copy_viewed_text(true, cx);
            })))
        }
        _ => None,
    };
    let md_toggle = (file.kind == ViewKind::Text)
        .then(|| app.viewing.text.as_ref().filter(|read| read.is_markdown()))
        .flatten()
        .map(|read| {
            let raw = read.raw;
            let (glyph, label) = if raw {
                ("file-text", w.t("Rendu", "Rendered"))
            } else {
                ("terminal", w.t("Brut", "Raw"))
            };
            div()
                .id("viewer-md-toggle")
                .tip_button(label, t)
                .h(px(34.))
                .px(px(10.))
                .rounded_full()
                .hover(|s| s.bg(lit()))
                .flex()
                .items_center()
                .gap(px(6.))
                .cursor_pointer()
                .text_size(fsz(12.5))
                .font_weight(FontWeight::SEMIBOLD)
                .text_color(ink())
                .on_click(cx.listener(|this, _, _, cx| {
                    cx.stop_propagation();
                    if let Some(read) = this.viewing.text.as_mut() {
                        read.raw = !read.raw;
                        read.picked = None;
                        read.picking = false;
                        this.viewing.glide = 0.0;
                        cx.notify();
                    }
                }))
                .child(icon(glyph, 15., ink()))
                .child(label)
        });
    let bar = capsule("viewer-bar", cx)
        .children(md_toggle)
        .children(copy)
        .when(fetched, |bar| {
            bar.child(
                sign("viewer-save", if saved { "check" } else { "download" }, w.t("Télécharger", "Download"), !saving, t)
                    .on_click(cx.listener(|this, _, _, cx| {
                        cx.stop_propagation();
                        this.save_viewed_file(cx);
                    })),
            )
        })
        .children(public.map(|url| {
            sign("viewer-open", "external-link", w.t("Ouvrir dans le navigateur", "Open in browser"), true, t).on_click(move |_, _, cx| {
                cx.stop_propagation();
                crate::os_shell::open_external(&url);
            })
        }))
        .child(
            icon_button("viewer-close", 34., icon("x", 16., ink()), bar_line())
                .rounded_full()
                .bg(lit())
                .role(gpui::Role::Button)
                .aria_label(w.t("Fermer", "Close"))
                .on_click(cx.listener(|this, _, _, cx| {
                    cx.stop_propagation();
                    this.close_active_modal(cx);
                })),
        );
    Some(div().absolute().top(px(14.)).right(px(14.)).child(bar))
}

/// The arrow to the picture before or after, when there is one.
fn arrow(app: &RooftopApp, by: isize, w: Words, cx: &mut Context<RooftopApp>) -> Option<Div> {
    album_step(app.viewing.at, app.viewing.files.len(), by)?;
    // The whole screen is the video's: the keys still turn.
    if app.video_viewer_os_fullscreen && app.viewing.kind() == Some(ViewKind::Video) {
        return None;
    }
    let (id, name, label) = if by < 0 {
        ("viewer-before", "chevron-left", w.t("Précédent", "Previous"))
    } else {
        ("viewer-after", "chevron-right", w.t("Suivant", "Next"))
    };
    let button = icon_button(id, 44., icon(name, 18., ink()), rgba(0x2A2A32F0)) // design-ok: an arrow over a picture, under the mouse
        .rounded_full()
        .bg(bar_bg())
        .border_1()
        .border_color(bar_line())
        .shadow_lg()
        .role(gpui::Role::Button)
        .aria_label(label)
        .map(|el| gestures::keep_open(el, cx))
        .on_click(cx.listener(move |this, _, _, cx| {
            cx.stop_propagation();
            this.viewer_step(by, cx);
        }));
    let side = div().absolute().top(px(app.viewing.window.1 * 0.5 - 22.));
    let inset = px(if side_room(app.viewing.window.0) > 100. { 22. } else { 2. });
    Some(if by < 0 { side.left(inset) } else { side.right(inset) }.child(button))
}

/// Less, how much, more. A click on how much comes back to the whole picture.
fn zoom_buttons(app: &RooftopApp, w: Words, t: ThemeTokens, cx: &mut Context<RooftopApp>) -> [AnyElement; 3] {
    let zoom = app.viewer_zoom;
    let to = |by: f32| move |this: &mut RooftopApp, _: &gpui::ClickEvent, _: &mut gpui::Window, cx: &mut Context<RooftopApp>| {
        cx.stop_propagation();
        this.viewer_zoom_to(this.viewer_zoom * by, None, cx);
    };
    [
        sign("viewer-zoom-out", "minus", w.t("Dézoomer", "Zoom out"), zoom > 1.001, t).on_click(cx.listener(to(0.8))).into_any_element(),
        div()
            .id("viewer-zoom-reset")
            .tip_button(w.t("Réinitialiser le zoom", "Reset zoom"), t)
            .min_w(px(52.))
            .h(px(34.))
            .rounded_full()
            .hover(|s| s.bg(lit()))
            .flex()
            .items_center()
            .justify_center()
            .cursor_pointer()
            .text_size(fsz(13.))
            .font_weight(FontWeight::SEMIBOLD)
            .text_color(ink())
            .on_click(cx.listener(|this, _, _, cx| {
                cx.stop_propagation();
                this.viewer_zoom_to(1.0, None, cx);
            }))
            .child(format!("{} %", (zoom * 100.0).round() as i32))
            .into_any_element(),
        sign("viewer-zoom-in", "plus", w.t("Zoomer", "Zoom in"), zoom < VIEWER_MAX_ZOOM - 0.001, t).on_click(cx.listener(to(1.25))).into_any_element(),
    ]
}

/// Why the file does not show, in a sentence.
fn failure(app: &RooftopApp, w: Words) -> Option<&'static str> {
    use crate::pdf_viewer::PdfError;
    let file = app.viewing.file()?;
    if file.kind == ViewKind::Image {
        let key = file.picture_key();
        return (app.images.get_remote_chat(&key).is_none() && app.images.remote_failed(&key))
            .then(|| w.t("Impossible d'afficher ce fichier", "Could not preview this file"));
    }
    Some(match app.viewing.fail? {
        ViewFail::Fetch | ViewFail::Pdf(PdfError::DownloadFailed) => w.t("Impossible de télécharger ce fichier", "Could not download this file"),
        ViewFail::Unseal => w.t("Impossible de déchiffrer cette pièce jointe.", "Could not decrypt this attachment."),
        ViewFail::TooLarge | ViewFail::Pdf(PdfError::TooLarge) => {
            w.t("Fichier trop volumineux pour l'aperçu, télécharge-le", "File too large to preview, download it instead")
        }
        ViewFail::Play => w.t("Impossible de lire cette vidéo ici, télécharge-la.", "Cannot play this video here, download it instead."),
        ViewFail::Pdf(PdfError::Encrypted) => w.t("Ce PDF est protégé par mot de passe.", "This PDF is password-protected."),
        ViewFail::Pdf(PdfError::Invalid | PdfError::Empty) => w.t("Impossible d’afficher ce PDF.", "Could not display this PDF."),
    })
}

/// The middle of the window.
fn middle(child: impl IntoElement) -> AnyElement {
    div().absolute().inset_0().flex().items_center().justify_center().child(child).into_any_element()
}

fn waiting(w: Words) -> AnyElement {
    middle(div().text_size(fsz(13.)).text_color(soft_ink()).child(w.t("Chargement…", "Loading…")))
}

fn fail_card(app: &RooftopApp, said: &'static str, w: Words, t: ThemeTokens, cx: &mut Context<RooftopApp>) -> AnyElement {
    use crate::ui::pieces::button::{Kind, sign_button};
    let file = app.viewing.file();
    let name = match file.map(|f| f.kind) {
        Some(ViewKind::Image) => "image",
        Some(ViewKind::Video) => "video",
        _ => "file-text",
    };
    // Nothing to save when it did not arrive or its key is missing.
    let can_save = file.is_some_and(|f| f.url.starts_with("http")) && !matches!(app.viewing.fail, None | Some(ViewFail::Fetch | ViewFail::Unseal));
    middle(
        div()
            .id("viewer-fail")
            .max_w(px(380.))
            .p(px(24.))
            .rounded(px(16.))
            .bg(bar_bg())
            .border_1()
            .border_color(bar_line())
            .shadow_lg()
            .flex()
            .flex_col()
            .items_center()
            .gap(px(14.))
            .map(|el| gestures::keep_open(el, cx))
            .on_click(|_, _, cx| cx.stop_propagation())
            .child(icon(name, 26., soft_ink()))
            .child(div().text_center().text_size(fsz(14.)).text_color(ink()).child(said))
            .when(can_save, |el| {
                el.child(
                    sign_button("viewer-fail-save", Kind::Flat, icon("download", 14., ink()), w.t("Télécharger", "Download"), t)
                        .gap(px(6.))
                        .on_click(cx.listener(|this, _, _, cx| {
                            cx.stop_propagation();
                            this.save_viewed_file(cx);
                        })),
                )
            }),
    )
}

/// Whether the file is being saved, is saved, or could not be.
fn save_notice(app: &RooftopApp, vp_w: f32, reserve_mac_lights: bool, w: Words, cx: &mut Context<RooftopApp>) -> Option<Div> {
    let (name, color, said, path, safe_open) = match app.viewer_save.clone()? {
        ViewerSaveState::Saving => ("download", ink(), w.t("Téléchargement…", "Downloading…").to_string(), None, false),
        ViewerSaveState::Saved { filename, path, .. } => {
            let safe = crate::os_shell::is_safe_open_extension(&filename);
            ("check", done(), format!("{} · {filename}", w.t("Enregistré", "Saved")), Some(path), safe)
        }
        ViewerSaveState::Failed { .. } => {
            ("ban", rgb(0xF87171), w.t("Impossible de télécharger ce fichier", "Could not download this file").to_string(), None, false) // design-ok: the red of what failed, over a picture
        }
    };
    let can_open = path.is_some();
    // Between the two bars; under them when the window is narrow (account for shifted macOS title capsule).
    let inline_min_w = if reserve_mac_lights { 1240. } else { 1100. };
    let (top, width) = if vp_w >= inline_min_w { (14., 340.) } else { (TOP, (vp_w - 48.).min(420.)) };
    Some(div().absolute().top(px(top)).left_0().right_0().flex().justify_center().child(
        capsule("viewer-save-pill", cx)
            .max_w(px(width))
            .px(px(18.))
            .gap(px(8.))
            .when(can_open, |el| el.cursor_pointer().hover(|s| s.border_color(soft_ink())))
            .on_mouse_down(gpui::MouseButton::Left, move |_, _, cx| {
                cx.stop_propagation();
                if let Some(path) = &path {
                    crate::os_shell::open_local_path(path);
                }
            })
            .child(icon(name, 14., color))
            .child(div().min_w_0().truncate().text_size(fsz(13.)).font_weight(FontWeight::MEDIUM).text_color(ink()).child(said))
            .when(can_open, |el| {
                el.child(
                    div().flex_shrink_0().text_size(fsz(13.)).font_weight(FontWeight::SEMIBOLD)
                        .text_color(rgb(0xA5B4FC)) // design-ok: the link of the notice, over a picture
                        .child(if safe_open { w.t("Ouvrir", "Open") } else { w.t("Dossier", "Folder") }),
                )
            }),
    ))
}

#[derive(Debug, Clone, Copy)]
pub(in crate::ui) struct ViewerLayout {
    pub(in crate::ui) draw_w: f32,
    pub(in crate::ui) draw_h: f32,
    pub(in crate::ui) pan_x: f32,
    pub(in crate::ui) pan_y: f32,
    pub(in crate::ui) left: f32,
    pub(in crate::ui) top: f32,
}

pub(in crate::ui) fn compute_viewer_layout(
    nat_w: f32,
    nat_h: f32,
    vp_w: f32,
    vp_h: f32,
    zoom: f32,
    pan_x: f32,
    pan_y: f32,
) -> ViewerLayout {
    let nw = nat_w.max(1.0);
    let nh = nat_h.max(1.0);
    let avail_w = (vp_w - side_room(vp_w)).max(200.0);
    let avail_h = (vp_h - TOP - BOTTOM).max(160.0);
    // Never larger than the picture itself at rest, never out of the window.
    let fit = (avail_w / nw).min(avail_h / nh).min(1.0);
    let z = if zoom.is_finite() {
        zoom.clamp(VIEWER_MIN_ZOOM, VIEWER_MAX_ZOOM)
    } else {
        1.0
    };
    let draw_w = nw * fit * z;
    let draw_h = nh * fit * z;
    // Smaller than the viewport: stay centered. Larger: edges never pull inside the viewport.
    let max_pan_x = ((draw_w - vp_w) * 0.5).max(0.0);
    let max_pan_y = ((draw_h - vp_h) * 0.5).max(0.0);
    let cx_pan = if pan_x.is_finite() {
        pan_x.clamp(-max_pan_x, max_pan_x)
    } else {
        0.0
    };
    let cy_pan = if pan_y.is_finite() {
        pan_y.clamp(-max_pan_y, max_pan_y)
    } else {
        0.0
    };
    ViewerLayout {
        draw_w,
        draw_h,
        pan_x: cx_pan,
        pan_y: cy_pan,
        left: (vp_w - draw_w) * 0.5 + cx_pan,
        top: (vp_h - draw_h) * 0.5 + cy_pan,
    }
}

#[allow(clippy::too_many_arguments)]
pub(in crate::ui) fn viewer_zoom_at(
    nat_w: f32,
    nat_h: f32,
    vp_w: f32,
    vp_h: f32,
    cur_zoom: f32,
    cur_pan_x: f32,
    cur_pan_y: f32,
    next_zoom: f32,
    anchor_x: f32,
    anchor_y: f32,
) -> (f32, f32, f32) {
    let old_z = if cur_zoom.is_finite() {
        cur_zoom.clamp(VIEWER_MIN_ZOOM, VIEWER_MAX_ZOOM)
    } else {
        1.0
    };
    let old = compute_viewer_layout(nat_w, nat_h, vp_w, vp_h, old_z, cur_pan_x, cur_pan_y);
    let to = if next_zoom.is_finite() {
        next_zoom.clamp(VIEWER_MIN_ZOOM, VIEWER_MAX_ZOOM)
    } else {
        1.0
    };
    let ratio = to / old_z;
    let new_left = anchor_x - (anchor_x - old.left) * ratio;
    let new_top = anchor_y - (anchor_y - old.top) * ratio;
    let new_w = old.draw_w * ratio;
    let new_h = old.draw_h * ratio;
    let raw_pan_x = new_left - (vp_w - new_w) * 0.5;
    let raw_pan_y = new_top - (vp_h - new_h) * 0.5;
    let clamped = compute_viewer_layout(nat_w, nat_h, vp_w, vp_h, to, raw_pan_x, raw_pan_y);
    (to, clamped.pan_x, clamped.pan_y)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn title_pill_clears_macos_traffic_lights_when_windowed_and_resets_otherwise() {
        // macOS traffic lights span x = 14..66 at y = 14..26; windowed macOS must clear them cleanly.
        let (mac_left, mac_max_w) = viewer_title_frame(1280.0, true);
        assert!(mac_left >= 84.0, "expected macOS title pill left >= 84, got {mac_left}");
        assert!(
            mac_left + mac_max_w <= 1280.0 - 246.0 + 0.01,
            "macOS title pill must stay clear of top-right action bar"
        );

        let (narrow_left, narrow_max_w) = viewer_title_frame(640.0, true);
        assert_eq!(narrow_left, 84.0);
        assert!(
            narrow_left + narrow_max_w <= 640.0 - 246.0 + 0.01,
            "narrow macOS window must shrink title pill rather than collide with action bar"
        );

        // Non-macOS or fullscreen macOS keeps the flush 14 px left inset.
        let (other_left, other_max_w) = viewer_title_frame(1280.0, false);
        assert_eq!(other_left, 14.0);
        assert_eq!(other_max_w, 520.0);
    }

    #[test]
    fn fits_large_image_without_overflow_and_never_upscales_small_one() {
        let large = compute_viewer_layout(3040.0, 2210.0, 1440.0, 900.0, 1.0, 500.0, -500.0);
        assert!(large.draw_w <= 1440.0 - 176.0 + 0.01);
        assert!(large.draw_h <= 900.0 - TOP - BOTTOM + 0.01);
        assert_eq!(large.pan_x, 0.0);
        assert_eq!(large.pan_y, 0.0);

        let small = compute_viewer_layout(200.0, 120.0, 1440.0, 900.0, 1.0, 0.0, 0.0);
        assert_eq!(small.draw_w, 200.0);
        assert_eq!(small.draw_h, 120.0);
    }

    #[test]
    fn clamps_pan_so_edges_never_pull_inside_viewport() {
        let l = compute_viewer_layout(3040.0, 2210.0, 1440.0, 900.0, 4.0, 99_999.0, -99_999.0);
        assert!(l.left <= 0.01, "left edge leaked inside viewport: {}", l.left);
        assert!(
            l.top + l.draw_h >= 899.99,
            "bottom edge leaked inside viewport: {}",
            l.top + l.draw_h
        );

        let nan = compute_viewer_layout(
            3040.0,
            2210.0,
            1440.0,
            900.0,
            f32::NAN,
            f32::INFINITY,
            f32::NEG_INFINITY,
        );
        assert_eq!(nan.pan_x, 0.0);
        assert_eq!(nan.pan_y, 0.0);
    }

    #[test]
    fn zoom_at_keeps_anchor_pixel_stationary_and_resets_at_1x() {
        let (z0, px0, py0) = (2.0, 0.0, 0.0);
        let before = compute_viewer_layout(3040.0, 2210.0, 1440.0, 900.0, z0, px0, py0);
        let (ax, ay) = (500.0, 350.0);
        let img_u = (ax - before.left) / before.draw_w;
        let img_v = (ay - before.top) / before.draw_h;

        let (z1, px1, py1) =
            viewer_zoom_at(3040.0, 2210.0, 1440.0, 900.0, z0, px0, py0, 4.0, ax, ay);
        let after = compute_viewer_layout(3040.0, 2210.0, 1440.0, 900.0, z1, px1, py1);
        assert!(((after.left + img_u * after.draw_w) - ax).abs() < 0.01);
        assert!(((after.top + img_v * after.draw_h) - ay).abs() < 0.01);

        let (z2, px2, py2) =
            viewer_zoom_at(3040.0, 2210.0, 1440.0, 900.0, z1, px1, py1, 0.2, ax, ay);
        assert_eq!(z2, 1.0);
        assert_eq!(px2, 0.0);
        assert_eq!(py2, 0.0);
    }

    #[test]
    fn safe_download_filename_sanitizes_and_deduplicates() {
        use crate::os_shell::{
            detect_image_extension, safe_image_download_filename, save_bytes_unique_in_dir,
        };

        let png_bytes: &[u8] = &[0x89, b'P', b'N', b'G', 0x0D, 0x0A, 0x1A, 0x0A, 0, 0, 0, 13];
        assert_eq!(detect_image_extension(png_bytes), Some("png"));
        assert_eq!(detect_image_extension(b"<html>404</html>"), None);

        assert_eq!(
            safe_image_download_filename(
                Some("rooftop-flowchart.png"),
                "https://cdn.example/f/abc",
                "png"
            ),
            "rooftop-flowchart.png"
        );
        assert_eq!(
            safe_image_download_filename(
                Some("../../etc/evil.exe"),
                "https://cdn.example/f/abc",
                "png"
            ),
            "evil.png"
        );
        let reserved =
            safe_image_download_filename(Some("CON.png"), "https://cdn.example/f/abc", "png");
        assert!(reserved.starts_with("rooftop-") && reserved.ends_with(".png"), "got {reserved}");

        let opaque = safe_image_download_filename(
            None,
            "https://cdn.example/files/a1b2c3d4e5f6a7b8c9d0?download=1",
            "jpg",
        );
        assert!(opaque.starts_with("rooftop-") && opaque.ends_with(".jpg"), "got {opaque}");

        let dir = std::env::temp_dir().join(format!("rooftop-dl-test-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        let p1 = save_bytes_unique_in_dir(&dir, "shot.png", png_bytes).unwrap();
        let p2 = save_bytes_unique_in_dir(&dir, "shot.png", png_bytes).unwrap();
        let p3 = save_bytes_unique_in_dir(&dir, "shot.png", png_bytes).unwrap();
        assert_eq!(p1.file_name().unwrap(), "shot.png");
        assert_eq!(p2.file_name().unwrap(), "shot (2).png");
        assert_eq!(p3.file_name().unwrap(), "shot (3).png");
        assert_eq!(std::fs::read(&p1).unwrap(), png_bytes);
        let _ = std::fs::remove_dir_all(&dir);
    }
}
