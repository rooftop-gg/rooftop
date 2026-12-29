//! Audio files and clips in messages: their player card, format and duration.
use super::*;

pub(crate) fn is_playable_audio_attachment(mime: &str, name: Option<&str>) -> bool {
    let m = mime.split(';').next().unwrap_or("").trim().to_ascii_lowercase();
    if m.starts_with("video/") || m.starts_with("image/") {
        return false;
    }
    if m.starts_with("audio/") || m == "application/ogg" {
        return true;
    }
    let ext = name
        .and_then(|n| n.rsplit('.').next())
        .filter(|e| Some(*e) != name)
        .unwrap_or("")
        .to_ascii_lowercase();
    matches!(
        ext.as_str(),
        "mp3" | "mp2" | "mp1" | "wav" | "ogg" | "oga" | "opus" | "m4a" | "aac" | "flac" | "weba" | "aif" | "aiff" | "caf"
    )
}

pub(crate) fn audio_probe_ext(mime: &str, name: Option<&str>) -> String {
    if let Some(ext) = name
        .and_then(|n| n.rsplit('.').next())
        .filter(|e| Some(*e) != name && !e.is_empty() && e.len() <= 5)
    {
        return ext.to_ascii_lowercase();
    }
    let m = mime.split(';').next().unwrap_or("").trim().to_ascii_lowercase();
    match m.as_str() {
        "audio/mpeg" => "mp3",
        "audio/wav" | "audio/x-wav" => "wav",
        "audio/ogg" | "application/ogg" => "ogg",
        "audio/opus" => "opus",
        "audio/mp4" | "audio/x-m4a" => "m4a",
        "audio/flac" => "flac",
        "audio/aac" => "aac",
        "audio/webm" => "weba",
        "audio/aiff" | "audio/x-aiff" => "aiff",
        _ => "",
    }
    .to_string()
}

pub(crate) fn audio_format_badge(mime: &str, name: Option<&str>) -> String {
    let ext = audio_probe_ext(mime, name);
    if matches!(
        ext.as_str(),
        "mp3" | "mp2" | "mp1" | "wav" | "ogg" | "oga" | "opus" | "m4a" | "aac" | "flac" | "weba" | "aif" | "aiff" | "caf"
    ) {
        ext.to_ascii_uppercase()
    } else {
        "AUD".to_string()
    }
}

pub(crate) fn format_clip_clock(ms: u64) -> String {
    let total_secs = ms / 1000;
    let mins = total_secs / 60;
    let secs = total_secs % 60;
    if mins >= 60 {
        let hrs = mins / 60;
        let rem_m = mins % 60;
        format!("{hrs}:{rem_m:02}:{secs:02}")
    } else {
        format!("{mins}:{secs:02}")
    }
}

/// Inline playable chat audio card: click anywhere on the card to play/pause immediately,
/// click/drag the real waveform scrubber to seek, plus volume popover and immediate download.
/// Fixed height keeps the virtualized message list from jumping.
pub(super) fn render_inline_audio_card(
    msg_id: u64,
    file_index: usize,
    f: &FileRef,
    file_url: String,
    app: &RooftopApp,
    t: ThemeTokens,
    cx: &mut Context<RooftopApp>,
) -> AnyElement {
    let w = Words::new(app.store.lang);
    let snap = app.sounds.clip_snapshot();
    let meta = app.sounds.clip_meta(&file_url);
    let is_active = snap.active_url.as_deref() == Some(file_url.as_str());
    let is_playing = is_active && snap.playing;
    let is_loading = snap.loading_url.as_deref() == Some(file_url.as_str());
    let is_error = snap
        .error
        .as_ref()
        .is_some_and(|(u, _)| u == &file_url);
    let progress = if is_active { snap.progress } else { 0.0 };

    let fname = f.name.clone().unwrap_or_else(|| f.id.clone());
    let probe_ext = audio_probe_ext(&f.mime, f.name.as_deref());
    let badge_txt = audio_format_badge(&f.mime, f.name.as_deref());
    let sz_txt = f.size.map(format_bytes).unwrap_or_else(|| badge_txt.clone());
    let dl_u = if file_url.contains('?') {
        format!("{file_url}&download=1")
    } else {
        format!("{file_url}?download=1")
    };

    let play_url = file_url.clone();
    let play_ext = probe_ext.clone();
    let scrub_url = file_url.clone();
    let scrub_ext = probe_ext.clone();
    let scrub_rect = new_anchor_slot();
    let scrub_rect_c = scrub_rect.clone();
    let vol_rect = new_anchor_slot();
    let vol_rect_c = vol_rect.clone();
    let active_ink = if t.is_light { rgb(0xFFFFFF) } else { rgb(0x0A0A0C) };

    let readout = if is_error {
        w.t("Impossible", "Can't play").to_string()
    } else if is_loading {
        "…".to_string()
    } else if is_active {
        format!(
            "{} / {}",
            format_clip_clock(snap.position_ms),
            format_clip_clock(snap.duration_ms)
        )
    } else if let Some(ref m) = meta {
        format_clip_clock(m.duration_ms)
    } else {
        sz_txt
    };

    let waveform_bars = meta.as_ref().map(|m| m.waveform);
    let scrubber_visual: AnyElement = if let Some(peaks) = waveform_bars {
        let mut bars = div()
            .size_full()
            .flex()
            .items_center()
            .gap(px(1.5));
        let n = peaks.len() as f32;
        let unplayed_col = t.ca(t.t3, if t.is_light { 0x66 } else { 0x4C });
        for (i, &p) in peaks.iter().enumerate() {
            let frac = (i as f32 + 0.5) / n;
            let lit = is_active && frac <= progress && progress > 0.0;
            let bar_h = 3.0 + (p as f32 / 255.0) * 15.0;
            bars = bars.child(
                div()
                    .flex_1()
                    .min_w(px(2.))
                    .h(px(bar_h))
                    .rounded_full()
                    .bg(if lit { t.c(t.green) } else { unplayed_col }),
            );
        }
        bars.into_any_element()
    } else {
        div()
            .size_full()
            .flex()
            .items_center()
            .child(
                div()
                    .relative()
                    .w_full()
                    .h(px(4.))
                    .rounded_full()
                    .bg(t.c(t.s4))
                    .overflow_hidden()
                    .when(is_loading, |track| {
                        track.child(
                            div()
                                .h_full()
                                .w(gpui::relative(0.35))
                                .rounded_full()
                                .bg(t.ca(t.green, 0x88)),
                        )
                    })
                    .when(is_active, |track| {
                        track.child(
                            div()
                                .h_full()
                                .w(gpui::relative(progress))
                                .rounded_full()
                                .bg(t.c(t.green)),
                        )
                    }),
            )
            .into_any_element()
    };

    let card_key = format!("{msg_id}-{file_index}-{}", f.id);
    div()
        .id(SharedString::from(format!("aud-{}", card_key)))
        .w_full()
        .max_w(px(344.))
        .px(px(10.))
        .py(px(9.))
        .rounded(px(12.))
        .bg(t.c(t.s2))
        .border_1()
        .border_color(if is_active {
            t.ca(t.green, 0x80)
        } else if is_error {
            t.ca(t.red, 0x70)
        } else {
            t.c(t.border)
        })
        .hover(|s| {
            s.border_color(if is_active {
                t.c(t.green)
            } else {
                t.c(t.s4)
            })
        })
        .cursor_pointer()
        .on_click(cx.listener(move |this, _, _, cx| {
            cx.stop_propagation();
            this.toggle_audio_clip(play_url.clone(), play_ext.clone(), cx);
        }))
        .flex()
        .items_center()
        .gap(px(10.))
        .child(
            div()
                .flex_shrink_0()
                .w(px(38.))
                .h(px(38.))
                .rounded_full()
                .bg(if is_playing {
                    t.c(t.green)
                } else {
                    t.ca(t.green, 0x24)
                })
                .border_1()
                .border_color(if is_playing {
                    t.c(t.green)
                } else {
                    t.ca(t.green, 0x55)
                })
                .flex()
                .items_center()
                .justify_center()
                .child(if is_loading {
                    icon("audio-lines", 15., t.c(t.green)).into_any_element()
                } else if is_playing {
                    icon("pause", 15., active_ink).into_any_element()
                } else {
                    div()
                        .pl(px(1.5))
                        .child(icon("play", 15., t.c(t.green)))
                        .into_any_element()
                }),
        )
        .child(
            div()
                .flex_1()
                .min_w_0()
                .flex()
                .flex_col()
                .gap(px(4.))
                .child(
                    div()
                        .h(px(22.))
                        .flex()
                        .items_center()
                        .gap(px(5.))
                        .child(
                            div()
                                .flex_1()
                                .min_w_0()
                                .truncate()
                                .text_size(crate::theme::fsz(12.5))
                                .font_weight(FontWeight::SEMIBOLD)
                                .text_color(t.c(t.t1))
                                .child(fname),
                        )
                        .child(
                            div()
                                .flex_shrink_0()
                                .px(px(4.5))
                                .py(px(1.))
                                .rounded(px(4.))
                                .bg(t.ca(t.green, 0x20))
                                .text_size(crate::theme::fsz(9.))
                                .font_weight(FontWeight::BOLD)
                                .text_color(t.c(t.green))
                                .child(badge_txt),
                        )
                        .when(is_active, |row| {
                            let vol_ico = if snap.muted || snap.volume <= 0.001 {
                                "volume-x"
                            } else {
                                "volume-2"
                            };
                            let vol_tag = format!("clip-vol-{}", card_key);
                            row.child(
                                div()
                                    .id(SharedString::from(format!("aud-vol-{}", card_key)))
                                    .relative()
                                    .flex_shrink_0()
                                    .w(px(22.))
                                    .h(px(22.))
                                    .rounded(px(6.))
                                    .bg(t.c(t.s3))
                                    .hover(|s| s.bg(t.c(t.chosen)))
                                    .flex()
                                    .items_center()
                                    .justify_center()
                                    .cursor_pointer()
                                    .on_mouse_down(
                                        MouseButton::Left,
                                        cx.listener(move |this, ev: &MouseDownEvent, _, cx| {
                                            cx.stop_propagation();
                                            this.open_menu_from(
                                                vol_tag.clone(),
                                                MenuKind::ClipVolume,
                                                vol_rect_c.get(),
                                                ev.position,
                                                true,
                                            );
                                            cx.notify();
                                        }),
                                    )
                                    .on_click(|_, _, cx| cx.stop_propagation())
                                    .child(track_anchor_bounds(vol_rect))
                                    .child(icon(vol_ico, 11.5, t.c(t.t1))),
                            )
                        })
                        .child({
                            let rate = snap.playback_rate;
                            let is_fast = rate > 1.05;
                            let rate_label = crate::sounds::format_clip_playback_rate(rate);
                            div()
                                .id(SharedString::from(format!("aud-spd-{}", card_key)))
                                .flex_shrink_0()
                                .h(px(22.))
                                .px(px(6.))
                                .rounded_full()
                                .bg(if is_fast { t.ca(t.accent, 0x38) } else { t.c(t.s3) })
                                .hover(|s| s.bg(t.c(t.chosen)))
                                .flex()
                                .items_center()
                                .justify_center()
                                .cursor_pointer()
                                .text_size(crate::theme::fsz(10.))
                                .font_weight(FontWeight::BOLD)
                                .text_color(if is_fast { t.c(t.t1) } else { t.c(t.t2) })
                                .tooltip(crate::ui::tooltip_pill(
                                    w.t("Vitesse de lecture", "Playback speed").to_string(),
                                    t,
                                ))
                                .on_click(cx.listener(|this, _, _, cx| {
                                    cx.stop_propagation();
                                    this.cycle_audio_clip_speed(cx);
                                }))
                                .child(rate_label)
                        })
                        .child(
                            div()
                                .id(SharedString::from(format!("adl-{}", card_key)))
                                .flex_shrink_0()
                                .w(px(22.))
                                .h(px(22.))
                                .rounded(px(6.))
                                .bg(t.c(t.s3))
                                .hover(|s| s.bg(t.c(t.chosen)))
                                .flex()
                                .items_center()
                                .justify_center()
                                .cursor_pointer()
                                .on_click(move |_, _, cx| {
                                    cx.stop_propagation();
                                    crate::os_shell::open_external(&dl_u);
                                })
                                .child(icon("download", 11.5, t.c(t.t1))),
                        ),
                )
                .child(
                    div()
                        .h(px(20.))
                        .flex()
                        .items_center()
                        .gap(px(8.))
                        .child(
                            div()
                                .id(SharedString::from(format!("aud-scrub-{}", card_key)))
                                .relative()
                                .flex_1()
                                .min_w_0()
                                .h(px(20.))
                                .cursor_pointer()
                                .on_mouse_down(
                                    MouseButton::Left,
                                    cx.listener(move |this, ev: &MouseDownEvent, _, cx| {
                                        cx.stop_propagation();
                                        if let Some(b) = scrub_rect_c.get() {
                                            let w_px: f32 = b.size.width.into();
                                            let frac = if w_px > 1.0 {
                                                let x_px: f32 = (ev.position.x - b.origin.x).into();
                                                (x_px / w_px).clamp(0.0, 1.0)
                                            } else {
                                                0.0
                                            };
                                            this.clip_scrub_drag = Some((
                                                scrub_url.clone(),
                                                scrub_ext.clone(),
                                                b,
                                            ));
                                            this.seek_audio_clip(
                                                scrub_url.clone(),
                                                scrub_ext.clone(),
                                                frac,
                                                cx,
                                            );
                                        } else {
                                            this.toggle_audio_clip(
                                                scrub_url.clone(),
                                                scrub_ext.clone(),
                                                cx,
                                            );
                                        }
                                    }),
                                )
                                .on_click(|_, _, cx| cx.stop_propagation())
                                .child(scrubber_visual)
                                .child(track_anchor_bounds(scrub_rect)),
                        )
                        .child(
                            div()
                                .flex_shrink_0()
                                .text_size(crate::theme::fsz(11.))
                                .text_color(if is_error {
                                    t.c(t.red_hi)
                                } else if is_active {
                                    t.c(t.t2)
                                } else {
                                    t.c(t.t3)
                                })
                                .child(readout),
                        ),
                ),
        )
        .into_any_element()
}
