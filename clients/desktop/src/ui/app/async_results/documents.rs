//! What comes back about a page of the PDF on screen.
use super::*;

impl RooftopApp {
    /// Shows a rendered PDF page, or marks it failed.
    pub(super) fn on_pdf_page_rendered(&mut self, req_gen: u64, page: usize, img: Option<Arc<RenderImage>>, cx: &mut Context<Self>) {
        if req_gen == self.pdf_viewer.req_gen && self.viewer_open() {
            match img {
                Some(rendered) => self.pdf_viewer.insert_page(page, rendered),
                None => self.pdf_viewer.mark_page_failed(page),
            }
            cx.notify();
        }
    }
}
