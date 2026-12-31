//! Where one writes: the field and its tooltips, @ names and #rooms typed in it, the commands, the scroll of a long text.
use super::*;

pub(super) struct TooltipView {
    pub(super) label: SharedString,
    pub(super) bg: Rgba,
    pub(super) border: Rgba,
    pub(super) fg: Rgba,
}

impl Render for TooltipView {
    fn render(&mut self, _window: &mut Window, _cx: &mut Context<Self>) -> impl IntoElement {
        div()
            .px(px(8.))
            .py(px(4.))
            .rounded(px(7.))
            .bg(self.bg)
            .border_1()
            .border_color(self.border)
            .shadow_md()
            .font(rooftop_ui_font(FontWeight::MEDIUM))
            .text_size(crate::theme::fsz(12.))
            .text_color(self.fg)
            .whitespace_nowrap()
            .child(self.label.clone())
    }
}

/// Crisp Rooftop hover tooltip matching Electron native button titles.
pub fn tooltip_pill(
    label: impl Into<SharedString>,
    t: ThemeTokens,
) -> impl Fn(&mut Window, &mut App) -> AnyView + 'static {
    let label = label.into();
    let bg = t.c(t.s2);
    let border = t.hairline_strong();
    let fg = t.c(t.t1);
    move |_window, cx| {
        let label = label.clone();
        cx.new(move |_| TooltipView {
            label,
            bg,
            border,
            fg,
        })
        .into()
    }
}

/// Pure, idempotent vertical scroll solver for the chat composer viewport.
/// Given the current positive scroll offset (`current_scroll_y >= 0`), the caret's vertical span
/// `[caret_top, caret_bottom]` in content coordinates, the viewport height `viewport_h`, and the
/// maximum scroll offset `max_scroll_y >= 0`, returns the minimal new `scroll_y` in
/// `[0.0, max_scroll_y]` that keeps the caret visible without ever oscillating.
pub(crate) fn clamp_composer_scroll_y(
    current_scroll_y: f32,
    caret_top: f32,
    caret_bottom: f32,
    viewport_h: f32,
    max_scroll_y: f32,
) -> f32 {
    let max_y = max_scroll_y.max(0.0);
    if viewport_h <= 0.0 || max_y <= 0.0 {
        return 0.0;
    }
    let mut y = current_scroll_y.clamp(0.0, max_y);
    if caret_bottom > y + viewport_h {
        y = caret_bottom - viewport_h;
    }
    if caret_top < y {
        y = caret_top;
    }
    y.clamp(0.0, max_y)
}

/// Clamped line-count bucket for the inline message edit row so `gpui::list()` only remeasures
/// Keeps a dismissed autocomplete token (`@word`, `#slug`, `:code`) suppressed only while that
/// exact token remains untouched in `text`; any edit to the token immediately clears dismissal
/// so re-typing after `Escape` reopens suggestions cleanly while post-apply `@Name ` stays quiet.
pub(crate) fn should_keep_dismissed(text: &str, sigil: char, start: usize, word: &str) -> bool {
    let expected_end = start.saturating_add(sigil.len_utf8()).saturating_add(word.len());
    let Some(slice) = text.get(start..expected_end) else {
        return false;
    };
    let Some(rest) = slice.strip_prefix(sigil) else {
        return false;
    };
    if rest != word {
        return false;
    }
    if word.ends_with(' ') {
        return true;
    }
    text.get(expected_end..)
        .and_then(|tail| tail.chars().next())
        .is_none_or(|c| c.is_whitespace())
}

/// when a short edited message actually grows/shrinks across lines, and stays locked at `11`
/// (matching `max_h = 220px`) while editing longer messages without per-keystroke flicker.
pub(crate) fn msg_edit_height_bucket(text: &str) -> u8 {
    let lines: usize = text
        .split('\n')
        .map(|line| (line.chars().count() / 64) + 1)
        .sum();
    lines.clamp(1, 11) as u8
}

/// Active writing style synchronized from the room/DM composer so `ChatInputView` renders colors,
/// fonts, gradients, pill highlights, RP spans, and inline frames directly inside the writing box.
#[derive(Clone, PartialEq)]
pub struct ComposerStyleConfig {
    pub style: crate::profiles::ChatStyle,
    pub primary_hex: String,
    pub surfaces: Vec<u32>,
    pub is_light: bool,
    pub t2: u32,
    pub t3: u32,
    pub font: Option<gpui::Font>,
}

const MAX_INLINE_PER_CHAR_STYLE_CHARS: usize = 600;

/// Build sorted, non-overlapping per-byte-range highlights for the live composer text area.
pub(crate) fn build_composer_highlights(
    text: &str,
    cfg: &ComposerStyleConfig,
) -> Vec<(std::ops::Range<usize>, gpui::HighlightStyle)> {
    use crate::profiles::{
        ChatColorMode, ChatStyleView, RpKind, colorize_spans_with_palette, hex_string, parse_rp_spans,
        resolve_style_for_view, resolve_style_palette,
    };

    if text.is_empty() {
        return Vec::new();
    }
    let resolved = resolve_style_for_view(
        Some(&cfg.style),
        Some(&cfg.primary_hex),
        ChatStyleView::Full,
        cfg.is_light,
        &cfg.surfaces,
    );
    if !resolved.expressive {
        return Vec::new();
    }

    let palette = resolve_style_palette(Some(&cfg.style), Some(&cfg.primary_hex));
    let tail_hex = palette.last().cloned().unwrap_or_else(|| hex_string(resolved.secondary));
    let base_surface = cfg.surfaces.first().copied();
    let tail_color = match resolved.mode {
        ChatColorMode::Gradient => {
            crate::profiles::adapt_text_color(Some(&tail_hex), cfg.is_light, base_surface)
        }
        _ => resolved.accent,
    };

    let make_span_style = |span_color: Option<u32>| -> gpui::HighlightStyle {
        let mut hs = gpui::HighlightStyle::default();
        if let Some(ps) = resolved.pill {
            hs.color = Some(gpui::rgb_to_hsla(rgb(ps.pill_text)));
            hs.background_color = Some(gpui::rgb_to_hsla(rgb(ps.pill_bg)));
        } else if let Some(col) = span_color {
            hs.color = Some(gpui::rgb_to_hsla(rgb(col)));
        }
        if resolved.bold {
            hs.font_weight = Some(FontWeight::BOLD);
        }
        if resolved.italic {
            hs.font_style = Some(gpui::FontStyle::Italic);
        }
        if resolved.underline {
            hs.underline = Some(gpui::UnderlineStyle {
                thickness: px(1.5),
                color: Some(gpui::rgb_to_hsla(rgb(resolved.accent))),
                wavy: false,
            });
        }
        if resolved.strike {
            hs.strikethrough = Some(gpui::StrikethroughStyle {
                thickness: px(1.2),
                color: None,
            });
        }
        hs
    };

    let mut out = Vec::new();
    for seg in parse_rp_spans(text) {
        if seg.start >= seg.end {
            continue;
        }
        match seg.kind {
            RpKind::Action => {
                out.push((
                    seg.start..seg.end,
                    gpui::HighlightStyle {
                        font_style: Some(gpui::FontStyle::Italic),
                        color: Some(gpui::rgb_to_hsla(rgb(cfg.t2))),
                        ..Default::default()
                    },
                ));
            }
            RpKind::Ooc => {
                out.push((
                    seg.start..seg.end,
                    gpui::HighlightStyle {
                        color: Some(gpui::rgb_to_hsla(rgb(cfg.t3))),
                        ..Default::default()
                    },
                ));
            }
            RpKind::Normal => {
                let slice = &text[seg.start..seg.end];
                let per_char_mode = matches!(resolved.mode, ChatColorMode::AltChar | ChatColorMode::Gradient);
                let split_at = if per_char_mode {
                    slice
                        .char_indices()
                        .nth(MAX_INLINE_PER_CHAR_STYLE_CHARS)
                        .map(|(byte_idx, _)| byte_idx)
                } else {
                    None
                };
                let (head, tail) = match split_at {
                    Some(idx) => (&slice[..idx], Some((seg.start + idx)..seg.end)),
                    None => (slice, None),
                };
                let spans = colorize_spans_with_palette(
                    head,
                    seg.start,
                    resolved.mode,
                    &palette,
                    cfg.is_light,
                    &cfg.surfaces,
                );
                for sp in spans {
                    let hs = make_span_style(sp.color);
                    if hs != gpui::HighlightStyle::default() {
                        out.push((sp.start..sp.end, hs));
                    }
                }
                if let Some(tail_range) = tail {
                    let hs = make_span_style(Some(tail_color));
                    if hs != gpui::HighlightStyle::default() {
                        out.push((tail_range, hs));
                    }
                }
            }
        }
    }
    out
}

/// Optional inline frame glyphs (`«`/`»`, `✦`/`✦`, `»`, etc.) shown flush inside the writing row.
pub(crate) fn composer_frame_decor(cfg: &ComposerStyleConfig) -> Option<(String, String, u32)> {
    let resolved = crate::profiles::resolve_style_for_view(
        Some(&cfg.style),
        Some(&cfg.primary_hex),
        crate::profiles::ChatStyleView::Full,
        cfg.is_light,
        &cfg.surfaces,
    );
    if !resolved.expressive {
        return None;
    }
    let open = resolved.frame_open.trim().to_string();
    let close = resolved.frame_close.trim().to_string();
    if open.is_empty() && close.is_empty() {
        return None;
    }
    Some((open, close, resolved.frame_color))
}

/// Isolated child view for a multiline chat textarea (composer, stream overlay, or inline message
/// edit) so normal keystrokes only re-render this tiny view instead of rebuilding the entire
/// `RooftopApp` tree and keep a persistent vertical `ScrollHandle`.
pub struct ChatInputView {
    pub(super) input: Entity<EditableTextState>,
    pub(super) scroll_handle: gpui::ScrollHandle,
    pub(super) pending_scroll_to_caret: bool,
    pub(super) scroll_id: &'static str,
    pub(super) input_id: &'static str,
    pub(super) min_h: f32,
    pub(super) max_h: f32,
    pub(super) text_px: f32,
    pub(super) pad_x: f32,
    pub(super) key_ctx_base: &'static str,
    pub(super) key_ctx_mention: &'static str,
    pub(super) placeholder: SharedString,
    pub(super) font_scale: f32,
    pub(super) mention_open: bool,
    pub(super) focused: bool,
    pub(super) window_active: bool,
    pub(super) fg: Rgba,
    pub(super) ph: Rgba,
    pub(super) sel: Rgba,
    pub(super) composer_style: Option<ComposerStyleConfig>,
    pub(super) _obs: Subscription,
}

impl ChatInputView {
    pub fn new(input: Entity<EditableTextState>, cx: &mut Context<Self>) -> Self {
        Self::with_config(
            input,
            "room-chat-input-scroll",
            "room-chat-input",
            36.0,
            260.0,
            15.0,
            14.0,
            "ChatComposer EditableText",
            "ChatMentionOpen ChatComposer EditableText",
            cx,
        )
    }

    pub fn new_for_edit(input: Entity<EditableTextState>, cx: &mut Context<Self>) -> Self {
        Self::with_config(
            input,
            "msg-edit-scroll",
            "msg-edit-input",
            36.0,
            220.0,
            14.0,
            10.0,
            "ChatEditComposer EditableText",
            "ChatMentionOpen ChatEditComposer EditableText",
            cx,
        )
    }

    /// Past this height, its text scrolls.
    pub fn no_taller_than(mut self, max_h: f32) -> Self {
        self.max_h = max_h;
        self
    }

    /// The space at both ends of its words, which its bar chooses.
    pub fn sync_pad(&mut self, pad_x: f32, cx: &mut Context<Self>) {
        if self.pad_x != pad_x {
            self.pad_x = pad_x;
            cx.notify();
        }
    }

    #[allow(clippy::too_many_arguments)]
    pub(super) fn with_config(
        input: Entity<EditableTextState>,
        scroll_id: &'static str,
        input_id: &'static str,
        min_h: f32,
        max_h: f32,
        text_px: f32,
        pad_x: f32,
        key_ctx_base: &'static str,
        key_ctx_mention: &'static str,
        cx: &mut Context<Self>,
    ) -> Self {
        let obs = cx.observe(&input, |this, _, cx| {
            this.pending_scroll_to_caret = true;
            cx.notify();
        });
        Self {
            input,
            scroll_handle: gpui::ScrollHandle::new(),
            pending_scroll_to_caret: false,
            scroll_id,
            input_id,
            min_h,
            max_h,
            text_px,
            pad_x,
            key_ctx_base,
            key_ctx_mention,
            placeholder: SharedString::from(""),
            font_scale: 1.0,
            mention_open: false,
            focused: false,
            window_active: true,
            fg: rgb(0xF7F7FA),
            ph: rgb(0xA2A2B2),
            sel: rgba(0x6554FA55),
            composer_style: None,
            _obs: obs,
        }
    }

    pub fn sync_style(
        &mut self,
        composer_style: Option<ComposerStyleConfig>,
        cx: &mut Context<Self>,
    ) {
        if self.composer_style != composer_style {
            self.composer_style = composer_style;
            cx.notify();
        }
    }

    pub fn reset_scroll(&mut self, cx: &mut Context<Self>) {
        self.scroll_handle.set_offset(point(px(0.), px(0.)));
        self.pending_scroll_to_caret = true;
        cx.notify();
    }

    #[allow(clippy::too_many_arguments)]
    pub fn sync(
        &mut self,
        placeholder: &str,
        font_scale: f32,
        mention_open: bool,
        focused: bool,
        window_active: bool,
        fg: Rgba,
        ph: Rgba,
        sel: Rgba,
        cx: &mut Context<Self>,
    ) {
        if self.placeholder.as_ref() != placeholder
            || (self.font_scale - font_scale).abs() > 0.001
            || self.mention_open != mention_open
            || self.focused != focused
            || self.window_active != window_active
            || self.fg != fg
            || self.ph != ph
            || self.sel != sel
        {
            self.placeholder = SharedString::from(placeholder.to_string());
            self.font_scale = font_scale;
            self.mention_open = mention_open;
            self.focused = focused;
            self.window_active = window_active;
            self.fg = fg;
            self.ph = ph;
            self.sel = sel;
            cx.notify();
        }
    }
}

impl Render for ChatInputView {
    fn render(&mut self, window: &mut Window, cx: &mut Context<Self>) -> impl IntoElement {
        let active = self.window_active && window.is_window_active();
        let raw_text = self.input.read(cx).as_str();
        let is_empty = raw_text.is_empty();
        let highlights = if !is_empty {
            self.composer_style
                .as_ref()
                .map(|cfg| build_composer_highlights(raw_text, cfg))
                .unwrap_or_default()
        } else {
            Vec::new()
        };
        let active_font = (!is_empty)
            .then(|| self.composer_style.as_ref().and_then(|cfg| cfg.font.clone()))
            .flatten();
        let frame_decor = self.composer_style.as_ref().and_then(composer_frame_decor);
        let has_open_frame = frame_decor.as_ref().is_some_and(|(open, _, _)| !open.is_empty());
        let has_close_frame = frame_decor.as_ref().is_some_and(|(_, close, _)| !close.is_empty());
        let pad_left = if has_open_frame { 2.0 } else { self.pad_x };
        let pad_right = if has_close_frame { 2.0 } else { self.pad_x };
        let line_h = 20.0 * self.font_scale;
        let pad_y = 8.0_f32;
        let do_scroll = std::mem::take(&mut self.pending_scroll_to_caret);
        let input_for_scroll = self.input.clone();
        let scroll_handle_for_prepaint = self.scroll_handle.clone();
        let key_ctx = if self.mention_open {
            self.key_ctx_mention
        } else {
            self.key_ctx_base
        };
        let scroll_box = div()
            .id(self.scroll_id)
            .w_full()
            .min_w_0()
            .min_h(px(self.min_h))
            .max_h(px(self.max_h))
            .overflow_hidden()
            .overflow_y_scroll()
            .track_scroll(&self.scroll_handle)
            .when(do_scroll, |el| {
                el.on_prepaint(move |payload, window, cx| {
                    let viewport_h = f32::from(payload.bounds.size.height);
                    let content_h = f32::from(payload.content_size.height);
                    let max_scroll_y = (content_h - viewport_h).max(0.0);
                    if max_scroll_y <= 0.0 || viewport_h <= 0.0 {
                        if f32::from(scroll_handle_for_prepaint.offset().y) != 0.0 {
                            scroll_handle_for_prepaint.set_offset(point(px(0.), px(0.)));
                        }
                        return;
                    }
                    let caret_span = window.with_text_style(
                        Some(gpui::TextStyleRefinement {
                            line_height: Some(px(line_h).into()),
                            ..Default::default()
                        }),
                        |window| {
                            input_for_scroll.update(cx, |state, cx| {
                                let sel = gpui::EntityInputHandler::selected_text_range(
                                    state, false, window, cx,
                                )?;
                                let pos = if sel.reversed {
                                    sel.range.start
                                } else {
                                    sel.range.end
                                };
                                if let Some(b) = gpui::EntityInputHandler::bounds_for_range(
                                    state,
                                    pos..pos,
                                    gpui::Bounds::default(),
                                    window,
                                    cx,
                                ) {
                                    let top = f32::from(b.origin.y) + pad_y;
                                    Some((top, top + line_h + pad_y))
                                } else if pos >= state.as_str().encode_utf16().count() {
                                    Some(((content_h - line_h - pad_y).max(0.0), content_h))
                                } else {
                                    None
                                }
                            })
                        },
                    );
                    let Some((caret_top, caret_bottom)) = caret_span else {
                        return;
                    };
                    let cur_scroll_y = -f32::from(scroll_handle_for_prepaint.offset().y);
                    let next_scroll_y = clamp_composer_scroll_y(
                        cur_scroll_y,
                        caret_top,
                        caret_bottom,
                        viewport_h,
                        max_scroll_y,
                    );
                    if (next_scroll_y - cur_scroll_y).abs() > 0.5 {
                        scroll_handle_for_prepaint.set_offset(point(px(0.), px(-next_scroll_y)));
                    }
                })
            })
            .child(
                text_area(self.input_id)
                    .state(self.input.downgrade())
                    .aria_label(self.placeholder.clone())
                    .placeholder(self.placeholder.clone())
                    .placeholder_color(self.ph)
                    .caret_color(gpui::rgb_to_hsla(if active { self.fg } else { rgba(0) }))
                    .caret_w(px(1.5))
                    .caret_blink_interval(if active {
                        Duration::from_millis(500)
                    } else {
                        Duration::ZERO
                    })
                    .selection_color(gpui::rgb_to_hsla(self.sel))
                    .highlights(highlights)
                    .key_context(key_ctx)
                    .min_w_0()
                    .w_full()
                    .min_h(px(self.min_h))
                    .when(is_empty, |el| el.whitespace_nowrap().overflow_hidden())
                    .when(!is_empty, |el| el.whitespace_normal())
                    .when_some(active_font, |el, f| el.font(f))
                    .text_size(px(self.text_px * self.font_scale))
                    .line_height(px(line_h))
                    .text_color(self.fg)
                    .py(px(pad_y))
                    .pl(px(pad_left))
                    .pr(px(pad_right)),
            );

        let Some((open, close, color_u32)) = frame_decor else {
            return scroll_box.into_any_element();
        };
        let frame_color = if is_empty {
            rgba((color_u32 << 8) | 0x70)
        } else {
            rgb(color_u32)
        };
        let mut row = div().w_full().min_w_0().flex().items_start();
        if !open.is_empty() {
            row = row.child(
                div()
                    .id("composer-frame-open")
                    .flex_shrink_0()
                    .pl(px(self.pad_x))
                    .pr(px(2.))
                    .pt(px(pad_y))
                    .text_size(px(self.text_px * self.font_scale))
                    .line_height(px(line_h))
                    .font_weight(FontWeight::SEMIBOLD)
                    .text_color(frame_color)
                    .child(open),
            );
        }
        row = row.child(div().flex_1().min_w_0().child(scroll_box));
        if !close.is_empty() {
            row = row.child(
                div()
                    .id("composer-frame-close")
                    .flex_shrink_0()
                    .pl(px(2.))
                    .pr(px(self.pad_x))
                    .pt(px(pad_y))
                    .text_size(px(self.text_px * self.font_scale))
                    .line_height(px(line_h))
                    .font_weight(FontWeight::SEMIBOLD)
                    .text_color(frame_color)
                    .child(close),
            );
        }
        row.into_any_element()
    }
}

pub(super) fn fold_mention_search(s: &str) -> String {
    s.chars()
        .map(|ch| match ch {
            'à' | 'á' | 'â' | 'ã' | 'ä' | 'å' | 'À' | 'Á' | 'Â' | 'Ã' | 'Ä' | 'Å' => 'a',
            'ç' | 'Ç' => 'c',
            'è' | 'é' | 'ê' | 'ë' | 'È' | 'É' | 'Ê' | 'Ë' => 'e',
            'ì' | 'í' | 'î' | 'ï' | 'Ì' | 'Í' | 'Î' | 'Ï' => 'i',
            'ñ' | 'Ñ' => 'n',
            'ò' | 'ó' | 'ô' | 'õ' | 'ö' | 'Ò' | 'Ó' | 'Ô' | 'Õ' | 'Ö' => 'o',
            'ù' | 'ú' | 'û' | 'ü' | 'Ù' | 'Ú' | 'Û' | 'Ü' => 'u',
            'ý' | 'ÿ' | 'Ý' | 'Ÿ' => 'y',
            other => other.to_ascii_lowercase(),
        })
        .collect()
}

/// Enriched `@mention` autocomplete candidate (member with avatar/role/voice badge or `@here`/`@everyone`).
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct MentionCandidate {
    pub name: String,
    pub online: bool,
    pub status: crate::ui::chrome::AvatarStatus,
    pub avatar_id: Option<String>,
    pub avatar_is_home: bool,
    pub badge: Option<&'static str>,
    pub badge_is_voice: bool,
    pub special: Option<&'static str>,
    pub desc: Option<&'static str>,
}

/// `#channel` autocomplete candidate (standalone text channels and voice rooms).
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct ChannelCandidate {
    pub id: String,
    pub name: String,
    pub is_voice: bool,
    pub slug: String,
}

pub fn channel_mention_slug(name: &str) -> String {
    name.split_whitespace().collect::<Vec<_>>().join("-")
}

/// Where the last `mark` (`@` or `#`) before the caret stands, and what follows it up to the caret.
/// Nothing when it is glued to the word before it.
fn after_mark(text: &str, caret_byte: usize, mark: char) -> Option<(usize, &str)> {
    let mut clamped = caret_byte.min(text.len());
    while clamped > 0 && !text.is_char_boundary(clamped) {
        clamped -= 1;
    }
    let before = &text[..clamped];
    let pos = before.rfind(mark)?;
    if pos > 0 {
        let prev = before[..pos].chars().next_back()?;
        if !prev.is_whitespace() {
            return None;
        }
    }
    Some((pos, &before[pos + mark.len_utf8()..]))
}

/// Matches `(?:^|\s)#([^\s#]{0,100})$` immediately before `caret_byte`.
/// Rejects `##` / `###` headings, `foo#bar`, URL fragments, and `# ` (space after `#`).
pub fn parse_channel_at_caret(text: &str, caret_byte: usize) -> Option<(usize, String)> {
    let (hash_pos, word) = after_mark(text, caret_byte, '#')?;
    if word.chars().count() > 100 || word.chars().any(|c| c.is_whitespace() || c == '#') {
        return None;
    }
    Some((hash_pos, word.to_string()))
}

/// Replaces `#word` with `#slug `, strips a duplicate leading space in tail, returns `(text, caret)`.
pub fn apply_channel_replacement(
    text: &str,
    hash_start: usize,
    word_len: usize,
    slug: &str,
) -> (String, usize) {
    let head = format!("{}#{} ", &text[..hash_start], slug);
    let after_idx = (hash_start + 1 + word_len).min(text.len());
    let tail = text[after_idx..]
        .strip_prefix(' ')
        .unwrap_or(&text[after_idx..]);
    let caret = head.len();
    (format!("{head}{tail}"), caret)
}

/// Precomputed O(N) lookup index for `#channel` mentions with O(1) resolution across 3 precision
/// tiers (exact lowercase name, exact whitespace-to-hyphen slug, then accent-folded name/slug).
/// Within each tier, paired text channels (matching a voice room's trimmed lowercase name) are
/// inserted last so a paired chat channel never shadows its voice room.
pub(super) struct ChannelMentionIndex<'a> {
    pub(super) channels: &'a [Channel],
    pub(super) by_exact: HashMap<String, usize>,
    pub(super) by_slug: HashMap<String, usize>,
    pub(super) by_fold: HashMap<String, usize>,
    pub(super) max_chan_bytes: usize,
}

impl<'a> ChannelMentionIndex<'a> {
    pub(super) fn new(channels: &'a [Channel]) -> Self {
        let mut voice_names: HashSet<String> = HashSet::new();
        let mut entries: Vec<(usize, u8, String)> = Vec::new();
        for (idx, c) in channels.iter().enumerate() {
            if c.kind == "voice" {
                let lower = c.name.trim().to_lowercase();
                if !lower.is_empty() {
                    voice_names.insert(lower.clone());
                    entries.push((idx, 1, lower));
                }
            }
        }
        for (idx, c) in channels.iter().enumerate() {
            if c.kind == "text" {
                let lower = c.name.trim().to_lowercase();
                if !lower.is_empty() {
                    let rank = if voice_names.contains(&lower) { 2 } else { 0 };
                    entries.push((idx, rank, lower));
                }
            }
        }
        entries.sort_by_key(|&(idx, rank, _)| (rank, idx));
        let mut by_exact = HashMap::with_capacity(entries.len());
        let mut by_slug = HashMap::with_capacity(entries.len());
        let mut by_fold = HashMap::with_capacity(entries.len() * 2);
        let mut max_chan_bytes = 0usize;
        for (idx, _, lower) in entries {
            max_chan_bytes = max_chan_bytes.max(channels[idx].name.len());
            let slug = channel_mention_slug(&lower);
            let folded = fold_mention_search(&lower);
            let folded_slug = channel_mention_slug(&folded);
            by_exact.entry(lower).or_insert(idx);
            by_slug.entry(slug).or_insert(idx);
            by_fold.entry(folded).or_insert(idx);
            by_fold.entry(folded_slug).or_insert(idx);
        }
        Self {
            channels,
            by_exact,
            by_slug,
            by_fold,
            max_chan_bytes,
        }
    }

    pub(super) fn resolve(&self, raw_name: &str) -> Option<&'a Channel> {
        let raw_lower = raw_name.trim().to_lowercase();
        if raw_lower.is_empty() {
            return None;
        }
        let idx = self
            .by_exact
            .get(&raw_lower)
            .or_else(|| self.by_slug.get(&raw_lower))
            .or_else(|| {
                let rf = fold_mention_search(&raw_lower);
                self.by_fold
                    .get(&rf)
                    .or_else(|| self.by_fold.get(&rf.replace('-', " ")))
            })?;
        Some(&self.channels[*idx])
    }
}

pub(super) fn is_channel_trailing_punct(c: char) -> bool {
    matches!(c, '.' | ',' | ';' | ':' | '!' | '?' | ')' | ']' | '}' | '>' | '"' | '\'')
}

/// Scans `text` for whitespace-delimited `#channel` tokens that resolve against `channels`,
/// trimming up to 8 trailing sentence-punctuation chars only when needed so names containing
/// punctuation/symbols/emojis (`Maki & Nada`, `C++ help`, `Alex's room`, `dev.ops`, `🎮 gaming`,
/// `C#`) round-trip without truncating into a shorter channel name.
pub fn find_channel_mention_spans(text: &str, channels: &[Channel]) -> Vec<(std::ops::Range<usize>, String)> {
    const MAX_TRIM: usize = 8;
    let mut out = Vec::new();
    if !text.contains('#') || channels.is_empty() {
        return out;
    }
    let index = ChannelMentionIndex::new(channels);
    if index.max_chan_bytes == 0 {
        return out;
    }
    let mut i = 0usize;
    while let Some(rel) = text[i..].find('#') {
        let start = i + rel;
        let prev_ok = start == 0
            || !text[..start]
                .chars()
                .next_back()
                .is_some_and(|c| c.is_alphanumeric() || c == '_' || c == '#');
        let mut ws_end = start + 1;
        while ws_end < text.len() {
            let ch = text[ws_end..].chars().next().unwrap_or(' ');
            if ch.is_whitespace() {
                break;
            }
            ws_end += ch.len_utf8();
        }
        let mut matched_end = None;
        if prev_ok && ws_end > start + 1 && ws_end - (start + 1) <= index.max_chan_bytes + MAX_TRIM * 4 {
            let mut end = ws_end;
            for _ in 0..=MAX_TRIM {
                if end <= start + 1 {
                    break;
                }
                if let Some(ch) = index.resolve(&text[start + 1..end]) {
                    out.push((start..end, ch.id.clone()));
                    matched_end = Some(end);
                    break;
                }
                let Some(last) = text[start + 1..end].chars().next_back() else {
                    break;
                };
                if !is_channel_trailing_punct(last) {
                    break;
                }
                end -= last.len_utf8();
            }
        }
        i = matched_end.unwrap_or(ws_end).max(start + 1);
    }
    out
}

/// `@` suggestions in a room, grouped in this order: people in its voice, people who wrote in its
/// text lately (most recent first), then my friends. Only names matching `query` stay; a name keeps
/// its best group, then prefix matches come before inner matches. `excluded` holds lowercase names
/// never offered (me, banned members).
pub(super) fn rank_mention_candidates<const N: usize>(
    groups: [Vec<(String, bool)>; N],
    excluded: &HashSet<String>,
    query: &str,
    limit: usize,
) -> Vec<(String, bool)> {
    let q = fold_mention_search(query);
    let mut scored: Vec<(usize, u8, usize, String, bool)> = Vec::new();
    for (group, people) in groups.into_iter().enumerate() {
        for (order, (name, online)) in people.into_iter().enumerate() {
            if name.trim().is_empty() || excluded.contains(&name.to_lowercase()) {
                continue;
            }
            let folded = fold_mention_search(&name);
            let where_rank = if folded.starts_with(&q) {
                0u8
            } else if folded.contains(&q) {
                1u8
            } else {
                continue;
            };
            scored.push((group, where_rank, order, name, online));
        }
    }
    scored.sort_by(|a, b| a.0.cmp(&b.0).then(a.1.cmp(&b.1)).then(a.2.cmp(&b.2)));
    let mut seen = HashSet::new();
    let mut out = Vec::new();
    for (_, _, _, name, online) in scored {
        if seen.insert(name.to_lowercase()) {
            out.push((name, online));
            if out.len() >= limit {
                break;
            }
        }
    }
    out
}

/// Exact 1:1 port of `typing()` in `shared/mentions.ts`:
/// matches `(?:^|\s)@([^\s@]{0,32})$` immediately before `caret_byte`.
pub fn parse_mention_at_caret(text: &str, caret_byte: usize) -> Option<(usize, String)> {
    let (at_pos, word) = after_mark(text, caret_byte, '@')?;
    if word.chars().count() > 32 || word.chars().any(|c| c.is_whitespace() || c == '@') {
        return None;
    }
    Some((at_pos, word.to_string()))
}

/// Multi-word fallback for `@Name With Spaces` while typing: matches a single-line `@phrase`
/// containing single spaces (no leading space, no double spaces, max 32 chars) immediately before
/// `caret_byte`. Callers filter candidates against the phrase so ordinary text after a mention
/// (like `@Ayk salut`) matches zero candidates and closes the popup.
pub fn parse_spaced_mention_at_caret(text: &str, caret_byte: usize) -> Option<(usize, String)> {
    let (at_pos, phrase) = after_mark(text, caret_byte, '@')?;
    if phrase.is_empty() || phrase.chars().count() > 32 {
        return None;
    }
    let first = phrase.chars().next()?;
    if first.is_whitespace() || !phrase.contains(' ') {
        return None;
    }
    if phrase.contains("  ")
        || phrase
            .chars()
            .any(|c| c == '@' || c == '\n' || c == '\r' || c == '\t')
    {
        return None;
    }
    Some((at_pos, phrase.to_string()))
}

/// Checks whether an active `@mention`, `#channel`, or `:emoji:` autocomplete trigger exists at
/// `caret_byte` (instead of scanning the entire draft for any `@`/`#`/`:` such as URLs or
/// punctuation like `sugerencia:`). Keeps normal typing and backspacing isolated to `ChatInputView`.
pub fn has_active_composer_trigger(
    text: &str,
    caret_byte: usize,
    may_mention: bool,
    may_channel: bool,
) -> (bool, bool, bool) {
    let has_at = may_mention
        && (parse_mention_at_caret(text, caret_byte).is_some()
            || parse_spaced_mention_at_caret(text, caret_byte).is_some());
    let has_hash = may_channel && parse_channel_at_caret(text, caret_byte).is_some();
    let has_colon = crate::emoji_shortcodes::match_shortcode_query(text, caret_byte).is_some();
    (has_at, has_hash, has_colon)
}

/// `/delete N` typed in a room's text (`shared/protocol/messages.ts` parseDeleteCommand): `Some(N)` when it is the command,
/// `Some(0)` when N is missing or not 1 to `PURGE_MAX`, `None` when the words go as a message.
pub fn parse_delete_command(text: &str) -> Option<u32> {
    let mut words = text.split_whitespace();
    if !words.next()?.eq_ignore_ascii_case("/delete") {
        return None;
    }
    let arg = words.next();
    if words.next().is_some() {
        return None;
    }
    let n = arg
        .filter(|a| (1..=3).contains(&a.len()) && a.bytes().all(|b| b.is_ascii_digit()))
        .and_then(|a| a.parse::<u32>().ok())
        .unwrap_or(0);
    Some(if (1..=crate::protocol::PURGE_MAX).contains(&n) { n } else { 0 })
}

/// Parse an Electron-parity `/topic` slash command () safely on UTF-8 input.
/// Returns `Some(next_topic)` when `text` is `/topic` or `/topic <arg>` (`-` clears the topic).
pub fn parse_topic_command(text: &str) -> Option<String> {
    let bytes = text.as_bytes();
    if bytes.len() < 6 || !bytes[..6].eq_ignore_ascii_case(b"/topic") {
        return None;
    }
    if bytes.len() > 6 && !bytes[6].is_ascii_whitespace() {
        return None;
    }
    let raw_arg = text[6..].trim();
    if raw_arg == "-" {
        Some(String::new())
    } else {
        Some(raw_arg.chars().take(120).collect())
    }
}

/// Exact 1:1 port of `choose()` in `shared/mentions.ts`:
/// replaces `@word` with `@Name `, strips a duplicate leading space in tail, returns `(text, caret)`.
pub fn apply_mention_replacement(
    text: &str,
    at_start: usize,
    word_len: usize,
    name: &str,
) -> (String, usize) {
    let head = format!("{}@{} ", &text[..at_start], name);
    let after_idx = (at_start + 1 + word_len).min(text.len());
    let tail = text[after_idx..]
        .strip_prefix(' ')
        .unwrap_or(&text[after_idx..]);
    let caret = head.len();
    (format!("{head}{tail}"), caret)
}

pub fn styled_text_input(
    id: &'static str,
    state: WeakEntity<EditableTextState>,
    placeholder: impl Into<SharedString>,
    bg: Rgba,
    border: Rgba,
    fg: Rgba,
    ph: Rgba,
) -> EditableTextElement {
    let el = text_input(id)
        .state(state)
        .placeholder(placeholder)
        .placeholder_color(ph)
        .caret_color(gpui::rgb_to_hsla(fg))
        .caret_w(px(1.5))
        .caret_blink_interval_500ms()
        .selection_color(gpui::rgb_to_hsla(rgba(0x7C6AF666)))
        .min_w_0()
        .overflow_x_scroll()
        .whitespace_nowrap()
        .py(px(4.))
        .px(px(8.))
        .line_height(crate::theme::fsz(16.))
        .font_weight(FontWeight::NORMAL)
        .bg(bg)
        .text_xs()
        .text_color(fg);
    if border.alpha > 0.0 {
        el.border_1().border_color(border)
    } else {
        el
    }
}

pub fn styled_text_area(
    id: &'static str,
    state: WeakEntity<EditableTextState>,
    placeholder: &'static str,
    bg: Rgba,
    border: Rgba,
    fg: Rgba,
    ph: Rgba,
) -> EditableTextElement {
    let el = text_area(id)
        .state(state)
        .placeholder(placeholder)
        .placeholder_color(ph)
        .caret_color(gpui::rgb_to_hsla(fg))
        .caret_w(px(1.5))
        .caret_blink_interval_500ms()
        .selection_color(gpui::rgb_to_hsla(rgba(0x7C6AF666)))
        .flex()
        .flex_col()
        .min_w_0()
        .w_full()
        .whitespace_normal()
        .overflow_y_scroll()
        .font_weight(FontWeight::NORMAL)
        .bg(bg)
        .text_size(crate::theme::fsz(14.))
        .line_height(crate::theme::fsz(20.))
        .text_color(fg);
    if border.alpha > 0.0 {
        el.border_1().border_color(border)
    } else {
        el
    }
}

#[cfg(test)]
mod style_tests {
    use super::*;
    use crate::profiles::{ChatColorMode, ChatFrame, ChatStyle};
    use std::collections::HashSet;

    fn cfg_with(style: ChatStyle) -> ComposerStyleConfig {
        let t = ThemeTokens::for_palette(crate::theme::PaletteId::Obsidian);
        ComposerStyleConfig {
            style,
            primary_hex: crate::profiles::hex_string(t.accent),
            surfaces: vec![t.input_well],
            is_light: t.is_light,
            t2: t.t2,
            t3: t.t3,
            font: None,
        }
    }

    #[test]
    fn gradient_highlights_render_multiple_colors_and_rp_spans_in_place() {
        let t = ThemeTokens::for_palette(crate::theme::PaletteId::Obsidian);
        let cfg = cfg_with(ChatStyle {
            mode: Some(ChatColorMode::Gradient),
            color2: Some(crate::profiles::hex_string(t.red)),
            bold: Some(true),
            underline: Some(true),
            frame: Some(ChatFrame::Guillemets),
            ..Default::default()
        });
        let text = "Bonjour café *regarde* (( hrp ))";
        let hls = build_composer_highlights(text, &cfg);
        assert!(!hls.is_empty());
        // Ranges must stay sorted, non-overlapping, and on UTF-8 char boundaries.
        let mut prev_end = 0;
        let mut distinct_colors = HashSet::new();
        for (r, hs) in &hls {
            assert!(r.start >= prev_end && r.start < r.end && r.end <= text.len());
            assert!(text.is_char_boundary(r.start) && text.is_char_boundary(r.end));
            prev_end = r.end;
            if let Some(c) = hs.color {
                distinct_colors.insert(format!("{c:?}"));
            }
        }
        assert!(distinct_colors.len() > 3, "expected gradient + RP colors, got {}", distinct_colors.len());
        let (open, close, _) = composer_frame_decor(&cfg).expect("guillemets frame decor");
        assert_eq!((open.as_str(), close.as_str()), ("«", "»"));
    }

    #[test]
    fn huge_paste_caps_per_char_runs_without_dropping_tail_style() {
        let t = ThemeTokens::for_palette(crate::theme::PaletteId::Obsidian);
        let cfg = cfg_with(ChatStyle {
            mode: Some(ChatColorMode::AltChar),
            color2: Some(crate::profiles::hex_string(t.amber)),
            ..Default::default()
        });
        let text = "é".repeat(1200);
        let hls = build_composer_highlights(&text, &cfg);
        assert!(hls.len() <= MAX_INLINE_PER_CHAR_STYLE_CHARS + 2);
        assert_eq!(hls.last().map(|(r, _)| r.end), Some(text.len()));
    }

    #[test]
    fn pill_mode_applies_background_color_and_no_frame_returns_none() {
        let cfg = cfg_with(ChatStyle {
            mode: Some(ChatColorMode::Pill),
            ..Default::default()
        });
        let hls = build_composer_highlights("salut", &cfg);
        assert_eq!(hls.len(), 1);
        assert!(hls[0].1.background_color.is_some());
        assert!(composer_frame_decor(&cfg).is_none());
    }
}
