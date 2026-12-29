//! A PDF in the viewer: its pages one under the other.

use gpui::{AnyElement, Context, Div, FontWeight, ObjectFit, Stateful, div, img, prelude::*, px};

use crate::{
    i18n::Words,
    pdf_viewer::PdfViewerStatus,
    theme::{ThemeTokens, fsz},
    ui::{RooftopApp, pieces::button::on_fill},
};

use super::{BOTTOM, TOP, bar_line, capsule, gestures, ink, side_room, sign, waiting, zoom_buttons};

/// Between two pages.
const GAP: f32 = 16.;
/// The most a page is enlarged at rest: a small one is not blown up.
const MAX_FIT: f32 = 2.;
/// How many pages are drawn at once: fewer than the reader keeps, or it would draw them again and again.
const DRAWN: usize = 5;

/// Where each page lies at one zoom. A scroll of 0 is the top of the document.
#[derive(Debug, Clone, PartialEq)]
pub(in crate::ui) struct Pages {
    /// Top, width, height.
    pages: Vec<(f32, f32, f32)>,
    window: (f32, f32),
    height: f32,
    width: f32,
}

impl Pages {
    /// `sizes` in points. At rest a whole page is seen.
    pub(in crate::ui) fn new(sizes: &[(f32, f32)], window: (f32, f32), zoom: f32) -> Self {
        let (vp_w, vp_h) = window;
        let (max_w, max_h) = sizes.iter().fold((1f32, 1f32), |(w, h), p| (w.max(p.0), h.max(p.1)));
        let fit = ((vp_w - side_room(vp_w)).max(200.) / max_w).min((vp_h - TOP - BOTTOM).max(160.) / max_h).min(MAX_FIT);
        let scale = fit * zoom;
        let content = sizes.iter().map(|p| p.1 * scale).sum::<f32>() + GAP * sizes.len().saturating_sub(1) as f32;
        // A document shorter than the window stands in its middle.
        let mut top = TOP + ((vp_h - TOP - BOTTOM - content) * 0.5).max(0.);
        let height = (content + TOP + BOTTOM).max(vp_h);
        let pages = sizes
            .iter()
            .map(|&(w, h)| {
                let page = (top, w * scale, h * scale);
                top += h * scale + GAP;
                page
            })
            .collect();
        Self { pages, window, height, width: max_w * scale }
    }

    pub(in crate::ui) fn max_scroll(&self) -> f32 {
        self.height - self.window.1
    }

    /// `pan` kept within the document.
    pub(in crate::ui) fn held(&self, (x, y): (f32, f32)) -> (f32, f32) {
        let side = ((self.width - self.window.0) * 0.5 + 16.).max(0.);
        let side = if self.width > self.window.0 { side } else { 0. };
        (x.clamp(-side, side), y.clamp(-self.max_scroll(), 0.))
    }

    /// The page read at `scroll`: the one in the middle of the window; the last one at the end.
    pub(in crate::ui) fn page_at(&self, scroll: f32) -> usize {
        let last = self.pages.len().saturating_sub(1);
        if scroll <= 0.5 {
            return 0;
        }
        if scroll >= self.max_scroll() - 0.5 {
            return last;
        }
        let middle = scroll + self.window.1 * 0.5;
        self.pages.partition_point(|&(top, _, h)| top + h + GAP * 0.5 < middle).min(last)
    }

    /// The scroll that shows `page`: whole in the middle when it fits, else from its top.
    pub(in crate::ui) fn scroll_to(&self, page: usize) -> f32 {
        let Some(&(top, _, h)) = self.pages.get(page) else { return 0. };
        let room = self.window.1 - TOP - BOTTOM;
        (top - TOP - ((room - h) * 0.5).max(0.)).clamp(0., self.max_scroll())
    }

    /// The pan at the zoom of `new` that leaves what is under `(ax, ay)` where it is.
    pub(in crate::ui) fn zoomed_to(&self, new: &Self, (x, y): (f32, f32), (ax, ay): (f32, f32)) -> (f32, f32) {
        let at = ay - y;
        let i = self.pages.partition_point(|&(top, _, h)| top + h < at).min(self.pages.len().saturating_sub(1));
        let (Some(&(top, _, h)), Some(&(new_top, _, new_h))) = (self.pages.get(i), new.pages.get(i)) else { return (0., 0.) };
        let ratio = new_h / h.max(0.001);
        let new_at = new_top + (at - top).clamp(-GAP, h) * ratio;
        let from_middle = ax - self.window.0 * 0.5;
        new.held((from_middle - (from_middle - x) * ratio, ay - new_at))
    }

    /// The pages in the window at `scroll`, at most `DRAWN`, from the one read.
    fn seen(&self, scroll: f32, read: usize) -> Vec<usize> {
        let first = self.pages.partition_point(|&(top, _, h)| top + h < scroll);
        let end = self.pages.partition_point(|&(top, _, _)| top < scroll + self.window.1);
        let mut seen: Vec<usize> = (first..end).collect();
        seen.sort_by_key(|&i| i.abs_diff(read));
        seen.truncate(DRAWN);
        seen
    }
}

/// The pages where they have been scrolled, or what to say while they load.
pub(super) fn render(app: &mut RooftopApp, w: Words, cx: &mut Context<RooftopApp>) -> AnyElement {
    let Some(pages) = app.viewed_pages(app.viewer_zoom) else { return waiting(w) };
    (app.viewer_pan_x, app.viewer_pan_y) = pages.held((app.viewer_pan_x, app.viewer_pan_y));
    let scroll = -app.viewer_pan_y;
    let seen = pages.seen(scroll, app.pdf_viewer.page);
    for &i in &seen {
        app.pdf_viewer.touch_page(i);
        app.request_pdf_page_render(i);
    }
    if seen.len() < DRAWN {
        app.request_pdf_page_render(seen.iter().max().map_or(0, |i| i + 1));
    }
    let left = |width: f32| (pages.window.0 - width) * 0.5 + app.viewer_pan_x;
    let drawn: Vec<AnyElement> = seen
        .iter()
        .map(|&i| {
            let (top, width, height) = pages.pages[i];
            let paper = div()
                .id(("viewer-page", i))
                .absolute()
                .left(px(left(width).round()))
                .top(px((top - scroll).round()))
                .w(px(width.round()))
                .h(px(height.round()))
                .rounded(px(4.))
                .bg(on_fill())
                .shadow_lg();
            gestures::grab(paper, app, cx)
                .map(|el| match app.pdf_viewer.get_page(i) {
                    Some(page) => el.child(img(page).size_full().rounded(px(4.)).object_fit(ObjectFit::Fill)),
                    None => {
                        let said = if app.pdf_viewer.failed_pages.contains(&i) {
                            w.t("Impossible d’afficher cette page.", "Could not render this page.")
                        } else {
                            w.t("Chargement…", "Loading…")
                        };
                        el.flex().items_center().justify_center().text_size(fsz(13.)).text_color(bar_ink()).child(said)
                    }
                })
                .into_any_element()
        })
        .collect();
    div().absolute().inset_0().children(drawn).into_any_element()
}

/// The words on the white of a page.
fn bar_ink() -> gpui::Rgba {
    gpui::rgb(0x6B6B76) // design-ok: the words on the white of a page, on every theme
}

/// Turning the pages, and the zoom.
pub(super) fn tool(app: &RooftopApp, w: Words, t: ThemeTokens, cx: &mut Context<RooftopApp>) -> Option<Stateful<Div>> {
    let PdfViewerStatus::Ready(doc) = &app.pdf_viewer.status else { return None };
    let (page, count) = (app.pdf_viewer.page, doc.page_count);
    let turn = |by: isize| move |this: &mut RooftopApp, _: &gpui::ClickEvent, _: &mut gpui::Window, cx: &mut Context<RooftopApp>| {
        cx.stop_propagation();
        this.viewer_turn(by, cx);
    };
    let bar = capsule("viewer-tool", cx).when(count > 1, |bar| {
        bar.child(sign("viewer-page-before", "chevron-left", w.t("Page précédente", "Previous page"), page > 0, t).on_click(cx.listener(turn(-1))))
            .child(
                div()
                    .px(px(8.))
                    .text_size(fsz(13.))
                    .font_weight(FontWeight::SEMIBOLD)
                    .text_color(ink())
                    .child(format!("{} / {count}{}", page + 1, if doc.truncated { "+" } else { "" })),
            )
            .child(sign("viewer-page-after", "chevron-right", w.t("Page suivante", "Next page"), page + 1 < count, t).on_click(cx.listener(turn(1))))
            .child(div().w(px(1.)).h(px(16.)).mx(px(6.)).bg(bar_line()))
    });
    Some(bar.children(zoom_buttons(app, w, t, cx)))
}

#[cfg(test)]
mod tests {
    use super::*;

    const A4: (f32, f32) = (595., 842.);
    const WINDOW: (f32, f32) = (1200., 800.);

    #[test]
    fn at_rest_a_whole_page_is_seen_between_the_bars() {
        let p = Pages::new(&[A4; 3], WINDOW, 1.);
        let (top, w, h) = p.pages[0];
        assert_eq!(top, TOP);
        assert!((h - (800. - TOP - BOTTOM)).abs() < 0.01 && w < 1200. - 176.);
        // A small page is not blown up, and stands in the middle.
        let small = Pages::new(&[(100., 50.)], WINDOW, 1.);
        assert_eq!(small.pages[0].1, 200.);
        assert_eq!(small.max_scroll(), 0.);
        assert!((small.pages[0].0 + 50. - (TOP + (800. - TOP - BOTTOM) * 0.5)).abs() < 0.01);
    }

    #[test]
    fn every_page_can_be_reached_and_is_the_one_read() {
        for zoom in [1., 2.5, 8.] {
            let p = Pages::new(&[A4; 5], WINDOW, zoom);
            for page in 0..5 {
                assert_eq!(p.page_at(p.scroll_to(page)), page, "zoom {zoom}");
            }
        }
        let p = Pages::new(&[A4; 5], WINDOW, 1.);
        assert_eq!(p.page_at(p.max_scroll()), 4);
    }

    #[test]
    fn zooming_keeps_what_is_under_the_pointer() {
        let sizes = [A4, (842., 595.), A4, A4];
        let (old, new) = (Pages::new(&sizes, WINDOW, 2.), Pages::new(&sizes, WINDOW, 3.));
        let (pan, at) = ((40., -old.scroll_to(2) - 120.), (500., 420.));
        let (top, _, h) = old.pages[2];
        let before = (at.1 - pan.1 - top) / h;
        let after = old.zoomed_to(&new, pan, at);
        let (top, _, h) = new.pages[2];
        assert!(((at.1 - after.1 - top) / h - before).abs() < 0.001);
        // Back to rest, the document is centred again.
        let rest = Pages::new(&sizes, WINDOW, 1.);
        assert_eq!(new.zoomed_to(&rest, after, at).0, 0.);
    }

    #[test]
    fn a_document_never_leaves_the_window_and_few_pages_are_drawn() {
        let p = Pages::new(&[A4; 40], WINDOW, 1.);
        assert_eq!(p.held((300., 500.)), (0., 0.));
        assert_eq!(p.held((0., -1e9)).1, -p.max_scroll());
        assert!(p.seen(p.scroll_to(20), 20).contains(&20));
        let mixed: Vec<_> = std::iter::once((600., 8000.)).chain(std::iter::repeat_n((600., 60.), 100)).collect();
        let p = Pages::new(&mixed, WINDOW, 1.);
        assert_eq!(p.seen(p.scroll_to(50), 50).len(), DRAWN);
    }
}
