//! A text, code, or rendered Markdown document in the viewer: read, scrolled, selected, copied.

use std::{ops::Range, rc::Rc};

use gpui::{
    AnyElement, Context, FontStyle, FontWeight, HighlightStyle, MouseButton, SharedString,
    StrikethroughStyle, StyledText, UnderlineStyle, div, prelude::*, px,
};
use rooftop_core::markdown_doc::{MdAlign, MdBlock, MdInline};

use crate::{
    assets::icon,
    i18n::Words,
    theme::{ThemeTokens, fsz, rooftop_mono_font},
    ui::{RooftopApp, room::word_range_at, viewer::{DrawnRow, ReadText}},
};

use super::{TOP, bar_line, gestures, waiting};

pub(super) fn render(app: &RooftopApp, w: Words, t: ThemeTokens, cx: &mut Context<RooftopApp>) -> AnyElement {
    let Some(read) = app.viewing.text.clone() else { return waiting(w) };
    let (vp_w, vp_h) = app.viewing.window;
    let width = (vp_w - 48.).min(860.);
    if read.showing_markdown() {
        return render_markdown(&read, width, vp_w, vp_h, t, cx);
    }
    let entity = cx.entity();
    let picked = read.picked.map(|(a, b)| a.min(b)..a.max(b));
    let color = gpui::rgb_to_hsla(t.ca(t.accent, 0x66));
    let (text, rows) = (read.text.clone(), read.rows.clone());
    let lines = gpui::list(read.list.clone(), move |i, _, _| {
        let row = rows[i].clone();
        let drawn = Rc::new(DrawnRow::new(&text[row.clone()]));
        let seen = |at: usize| drawn.drawn(at.clamp(row.start, row.end) - row.start);
        let lit = picked.as_ref().map(|p| seen(p.start)..seen(p.end));
        let styled = StyledText::new(SharedString::from(drawn.words.clone()))
            .with_highlights(lit.filter(|r| !r.is_empty()).map(|r| (r, HighlightStyle { background_color: Some(color), ..Default::default() })));
        let layout = styled.layout().clone();
        let place = move |at| row.start + drawn.read(match layout.index_for_position(at) { Ok(i) | Err(i) => i }).min(row.len());
        let (down, over) = (entity.clone(), entity.clone());
        let (text, place_down) = (text.clone(), place.clone());
        div()
            .id(("viewer-row", i))
            // A flex box around the text: alone in a block it is not measured, and cannot be selected.
            .flex()
            .w_full()
            .min_h(px(20.))
            .px(px(24.))
            .cursor_text()
            .on_mouse_down(MouseButton::Left, move |ev, _, cx| {
                cx.stop_propagation();
                let at = place_down(ev.position);
                down.update(cx, |this, cx| {
                    this.viewer_drag = None;
                    let Some(read) = this.viewing.text.as_mut() else { return };
                    read.picking = ev.click_count == 1;
                    read.picked = Some(match (ev.click_count, read.picked) {
                        (1, Some((from, _))) if ev.modifiers.shift => (from, at),
                        (1, _) => (at, at),
                        (2, _) => word_range_at(&text, at, &[]),
                        _ => {
                            let line = read.rows[i].clone();
                            (line.start, line.end)
                        }
                    });
                    cx.notify();
                });
            })
            .on_mouse_move(move |ev, _, cx| {
                if ev.pressed_button != Some(MouseButton::Left) {
                    return;
                }
                let at = place(ev.position);
                over.update(cx, |this, cx| {
                    if let Some(read) = this.viewing.text.as_mut().filter(|read| read.picking)
                        && let Some((from, to)) = read.picked
                        && to != at
                    {
                        read.picked = Some((from, at));
                        cx.notify();
                    }
                });
            })
            .child(div().flex().flex_col().flex_1().min_w_0().child(styled))
            .into_any_element()
    })
    .size_full();
    gestures::keep_open(div().id("viewer-text"), cx)
        .role(gpui::Role::Document)
        .absolute()
        .left(px(((vp_w - width) * 0.5).round()))
        .top(px(TOP + 6.))
        .w(px(width))
        .h(px(vp_h - TOP - 6. - 24.))
        .py(px(20.))
        .rounded(px(12.))
        .overflow_hidden()
        .bg(t.c(t.s1))
        .border_1()
        .border_color(bar_line())
        .shadow_lg()
        .font(rooftop_mono_font(FontWeight::NORMAL))
        .text_size(fsz(13.))
        .line_height(gpui::relative(1.55))
        .text_color(t.c(t.t1))
        .child(lines)
        // Above the list: the wheel is the viewer's, which glides.
        .child(super::scrollbar::wheel_catcher(cx.entity().downgrade()))
        .into_any_element()
}

struct InlineBuilt {
    text: String,
    highlights: Vec<(Range<usize>, HighlightStyle)>,
    links: Vec<(Range<usize>, String)>,
}

fn flatten_inlines(items: &[MdInline], t: ThemeTokens, bold: bool, italic: bool, strike: bool, out: &mut InlineBuilt) {
    let accent_ink = gpui::rgb_to_hsla(t.c(t.accent_soft));
    let code_bg = gpui::rgb_to_hsla(t.c(t.s2));
    let img_bg = gpui::rgb_to_hsla(t.c(t.s2));
    let muted_ink = gpui::rgb_to_hsla(t.c(t.t2));
    for item in items {
        match item {
            MdInline::Text(s) => {
                let start = out.text.len();
                out.text.push_str(s);
                let end = out.text.len();
                if bold || italic || strike {
                    out.highlights.push((
                        start..end,
                        HighlightStyle {
                            font_weight: bold.then_some(FontWeight::BOLD),
                            font_style: italic.then_some(FontStyle::Italic),
                            strikethrough: strike.then_some(StrikethroughStyle { thickness: px(1.), color: None }),
                            ..Default::default()
                        },
                    ));
                }
            }
            MdInline::Code(s) => {
                let start = out.text.len();
                out.text.push(' ');
                out.text.push_str(s);
                out.text.push(' ');
                let end = out.text.len();
                out.highlights.push((
                    start..end,
                    HighlightStyle {
                        background_color: Some(code_bg),
                        font_weight: bold.then_some(FontWeight::BOLD),
                        ..Default::default()
                    },
                ));
            }
            MdInline::Bold(children) => flatten_inlines(children, t, true, italic, strike, out),
            MdInline::Italic(children) => flatten_inlines(children, t, bold, true, strike, out),
            MdInline::Strike(children) => flatten_inlines(children, t, bold, italic, true, out),
            MdInline::Link { label, href } => {
                let start = out.text.len();
                out.text.push_str(label);
                let end = out.text.len();
                out.highlights.push((
                    start..end,
                    HighlightStyle {
                        color: Some(accent_ink),
                        font_weight: bold.then_some(FontWeight::BOLD),
                        underline: Some(UnderlineStyle { thickness: px(1.), color: Some(accent_ink), wavy: false }),
                        ..Default::default()
                    },
                ));
                out.links.push((start..end, href.clone()));
            }
            MdInline::Image { alt } => {
                let start = out.text.len();
                out.text.push('[');
                out.text.push_str(alt);
                out.text.push(']');
                let end = out.text.len();
                out.highlights.push((
                    start..end,
                    HighlightStyle {
                        color: Some(muted_ink),
                        background_color: Some(img_bg),
                        ..Default::default()
                    },
                ));
            }
        }
    }
}

fn render_inline_text(items: &[MdInline], t: ThemeTokens, base_bold: bool) -> AnyElement {
    let mut built = InlineBuilt { text: String::new(), highlights: Vec::new(), links: Vec::new() };
    flatten_inlines(items, t, base_bold, false, false, &mut built);
    if built.text.is_empty() {
        return div().into_any_element();
    }
    let styled = StyledText::new(SharedString::from(built.text)).with_highlights(built.highlights);
    if built.links.is_empty() {
        return styled.into_any_element();
    }
    let layout = styled.layout().clone();
    let links = Rc::new(built.links);
    div()
        .w_full()
        .on_mouse_down(MouseButton::Left, move |ev, _, cx| {
            let idx = match layout.index_for_position(ev.position) {
                Ok(i) | Err(i) => i,
            };
            if let Some((_, href)) = links.iter().find(|(range, _)| range.contains(&idx)) {
                cx.stop_propagation();
                crate::os_shell::open_external(href);
            }
        })
        .child(styled)
        .into_any_element()
}

fn render_md_block(block: &MdBlock, idx: usize, t: ThemeTokens) -> AnyElement {
    let inner: AnyElement = match block {
        MdBlock::Heading { level, children } => {
            let (size, mb, rule) = match level {
                1 => (24., 10., true),
                2 => (20., 8., true),
                3 => (16., 6., false),
                _ => (14., 6., false),
            };
            div()
                .w_full()
                .pt(px(if idx == 0 { 0. } else { 10. }))
                .pb(px(if rule { 8. } else { mb }))
                .mb(px(if rule { 10. } else { 4. }))
                .when(rule, |el| el.border_b_1().border_color(t.hairline()))
                .text_size(fsz(size))
                .line_height(gpui::relative(1.3))
                .font_weight(FontWeight::BOLD)
                .text_color(if *level >= 4 { t.c(t.t2) } else { t.c(t.t1) })
                .child(render_inline_text(children, t, true))
                .into_any_element()
        }
        MdBlock::Paragraph(children) => div()
            .w_full()
            .mb(px(12.))
            .text_size(fsz(14.))
            .line_height(gpui::relative(1.6))
            .text_color(t.c(t.t1))
            .child(render_inline_text(children, t, false))
            .into_any_element(),
        MdBlock::Code { lang, text } => div()
            .w_full()
            .mb(px(12.))
            .rounded(px(10.))
            .border_1()
            .border_color(t.hairline())
            .bg(t.c(t.s0))
            .overflow_hidden()
            .when_some(lang.as_ref(), |el, l| {
                el.child(
                    div()
                        .px(px(12.))
                        .py(px(6.))
                        .border_b_1()
                        .border_color(t.hairline())
                        .font(rooftop_mono_font(FontWeight::SEMIBOLD))
                        .text_size(fsz(11.))
                        .text_color(t.c(t.t3))
                        .child(l.to_ascii_uppercase()),
                )
            })
            .child(
                div()
                    .px(px(14.))
                    .py(px(12.))
                    .font(rooftop_mono_font(FontWeight::NORMAL))
                    .text_size(fsz(13.))
                    .line_height(gpui::relative(1.55))
                    .text_color(t.c(t.t1))
                    .child(text.clone()),
            )
            .into_any_element(),
        MdBlock::Quote(lines) => div()
            .w_full()
            .mb(px(12.))
            .pl(px(14.))
            .pr(px(12.))
            .py(px(8.))
            .rounded_r(px(8.))
            .border_l_4()
            .border_color(t.c(t.accent))
            .bg(t.c(t.s2))
            .flex()
            .flex_col()
            .gap(px(4.))
            .text_size(fsz(14.))
            .line_height(gpui::relative(1.55))
            .text_color(t.c(t.t2))
            .children(lines.iter().map(|line| render_inline_text(line, t, false)))
            .into_any_element(),
        MdBlock::List { ordered, items } => div()
            .w_full()
            .mb(px(12.))
            .flex()
            .flex_col()
            .gap(px(6.))
            .children(items.iter().map(|item| {
                let indent_px = f32::from(item.indent) * 18.;
                let marker: AnyElement = if let Some(checked) = item.checked {
                    div()
                        .flex_none()
                        .mt(px(3.))
                        .w(px(16.))
                        .h(px(16.))
                        .rounded(px(4.))
                        .border_1()
                        .border_color(if checked { t.c(t.green) } else { t.hairline() })
                        .bg(if checked { t.c(t.green) } else { t.c(t.s0) })
                        .flex()
                        .items_center()
                        .justify_center()
                        .when(checked, |el| el.child(icon("check", 11., t.c(t.accent_ink))))
                        .into_any_element()
                } else {
                    let glyph = if *ordered {
                        item.marker.clone().unwrap_or_else(|| "1.".to_string())
                    } else {
                        "•".to_string()
                    };
                    div()
                        .flex_none()
                        .min_w(px(16.))
                        .text_size(fsz(14.))
                        .font_weight(FontWeight::SEMIBOLD)
                        .text_color(t.c(t.t3))
                        .child(glyph)
                        .into_any_element()
                };
                div()
                    .w_full()
                    .pl(px(indent_px))
                    .flex()
                    .items_start()
                    .gap(px(8.))
                    .text_size(fsz(14.))
                    .line_height(gpui::relative(1.55))
                    .text_color(t.c(t.t1))
                    .child(marker)
                    .child(div().flex_1().min_w_0().child(render_inline_text(&item.children, t, false)))
            }))
            .into_any_element(),
        MdBlock::Table { align, headers, rows } => {
            let align_row = |cells: &[Vec<MdInline>], header: bool, last: bool| {
                div()
                    .w_full()
                    .flex()
                    .when(header, |el| el.bg(t.c(t.s2)))
                    .when(!last, |el| el.border_b_1().border_color(t.hairline()))
                    .children(cells.iter().enumerate().map(|(cidx, cell)| {
                        let al = align.get(cidx).copied().unwrap_or(MdAlign::Left);
                        let cell_el = div()
                            .flex_1()
                            .min_w_0()
                            .px(px(12.))
                            .py(px(8.))
                            .text_size(fsz(13.))
                            .line_height(gpui::relative(1.45))
                            .text_color(t.c(t.t1))
                            .when(header, |el| el.font_weight(FontWeight::SEMIBOLD))
                            .child(render_inline_text(cell, t, header));
                        match al {
                            MdAlign::Center => cell_el.text_center(),
                            MdAlign::Right => cell_el.text_right(),
                            MdAlign::Left => cell_el,
                        }
                    }))
            };
            div()
                .w_full()
                .mb(px(12.))
                .rounded(px(10.))
                .border_1()
                .border_color(t.hairline())
                .overflow_hidden()
                .flex()
                .flex_col()
                .child(align_row(headers, true, rows.is_empty()))
                .children(rows.iter().enumerate().map(|(ridx, row)| align_row(row, false, ridx + 1 == rows.len())))
                .into_any_element()
        }
        MdBlock::Hr => div()
            .w_full()
            .my(px(12.))
            .h(px(1.))
            .bg(t.hairline())
            .into_any_element(),
    };
    div()
        .id(("viewer-md-block", idx))
        .w_full()
        .px(px(32.))
        .child(inner)
        .into_any_element()
}

fn render_markdown(read: &ReadText, width: f32, vp_w: f32, vp_h: f32, t: ThemeTokens, cx: &mut Context<RooftopApp>) -> AnyElement {
    let Some(blocks) = read.md.clone() else { return div().into_any_element() };
    let Some(md_list) = read.md_list.clone() else { return div().into_any_element() };
    let list = gpui::list(md_list, move |i, _, _| render_md_block(&blocks[i], i, t)).size_full();
    gestures::keep_open(div().id("viewer-markdown"), cx)
        .role(gpui::Role::Document)
        .absolute()
        .left(px(((vp_w - width) * 0.5).round()))
        .top(px(TOP + 6.))
        .w(px(width))
        .h(px(vp_h - TOP - 6. - 24.))
        .py(px(24.))
        .rounded(px(12.))
        .overflow_hidden()
        .bg(t.c(t.s1))
        .border_1()
        .border_color(bar_line())
        .shadow_lg()
        .text_color(t.c(t.t1))
        .child(list)
        .child(super::scrollbar::wheel_catcher(cx.entity().downgrade()))
        .into_any_element()
}
