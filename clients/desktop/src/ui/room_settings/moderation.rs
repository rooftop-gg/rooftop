//! Moderation: the reports waiting and the log.
use super::*;

/// For its owner and mods: the reports waiting (Delete, Pause, Ignore), and the log (90 days) once unfolded.
pub(super) fn render_moderation(app: &mut RooftopApp, ch: &Channel, t: ThemeTokens, cx: &mut Context<RooftopApp>) -> gpui::AnyElement {
    let w = Words::new(app.store.lang);
    let mut rows = Vec::new();
    let reports = app.room_reports.get(&ch.id).cloned().unwrap_or_default();
    if reports.is_empty() {
        rows.push(line().text_xs().text_color(t.c(t.t3)).child(w.t("Aucun signalement.", "No reports.")).into_any_element());
    }
    for rep in reports {
        let id = rep.id;
        let quote = if rep.text.trim().is_empty() {
            w.t("(pas de message)", "(no message)").to_string()
        } else {
            rep.text.chars().take(140).collect()
        };
        let mut acts = div().flex().flex_wrap().items_center().gap_1();
        if app.room_cfg_report_pausing == Some(id) {
            for minutes in roles::PAUSE_MINUTES {
                acts = acts.child(
                    soft_btn(format!("rs-rep-pause-{id}-{minutes}"), t)
                        .on_click(cx.listener(move |this, _, _, cx| {
                            this.act_on_report(id, "pause", Some(minutes));
                            cx.notify();
                        }))
                        .child(roles::pause_word(minutes, w)),
                );
            }
        } else {
            if rep.message.is_some() {
                acts = acts.child(
                    danger_btn(format!("rs-rep-del-{id}"), false, t)
                        .on_click(cx.listener(move |this, _, _, cx| {
                            this.act_on_report(id, "delete", None);
                            cx.notify();
                        }))
                        .child(icon("trash-2", 12., t.c(t.red_hi)))
                        .child(w.t("Supprimer", "Delete")),
                );
            }
            acts = acts
                .child(
                    soft_btn(format!("rs-rep-pause-{id}"), t)
                        .on_click(cx.listener(move |this, _, _, cx| {
                            this.room_cfg_report_pausing = Some(id);
                            cx.notify();
                        }))
                        .child(icon("clock", 12., t.c(t.t1)))
                        .child(w.t("Pause", "Pause")),
                )
                .child(
                    soft_btn(format!("rs-rep-ign-{id}"), t)
                        .on_click(cx.listener(move |this, _, _, cx| {
                            this.act_on_report(id, "dismiss", None);
                            cx.notify();
                        }))
                        .child(w.t("Ignorer", "Ignore")),
                );
        }
        rows.push(
            line()
                .flex_wrap()
                .child(
                    div()
                        .flex_1()
                        .min_w(px(200.))
                        .child(
                            div()
                                .text_size(crate::theme::fsz(13.))
                                .font_weight(FontWeight::SEMIBOLD)
                                .text_color(t.c(t.t1))
                                .child(format!("{} · {}", rep.target_name, roles::report_why_word(&rep.why, w))),
                        )
                        .child(div().text_xs().text_color(t.c(t.t3)).child(quote)),
                )
                .child(acts)
                .into_any_element(),
        );
    }

    let entries = app.mod_logs.get(&ch.id).cloned().unwrap_or_default();
    let open = app.room_cfg_unfolded.contains("log") && !entries.is_empty();
    let count = if entries.is_empty() { w.t("Rien pour le moment.", "Nothing yet.").to_string() } else { entries.len().to_string() };
    rows.push(
        div()
            .child(
                line()
                    .id("rs-log")
                    .role(gpui::Role::Button)
                    .aria_label(w.t("Journal", "Log"))
                    .when(!entries.is_empty(), |el| {
                        el.cursor_pointer()
                            .hover(|s| s.bg(t.c(t.s3)))
                            .on_click(cx.listener(|this, _, _, cx| this.unfold_room_setting("log", cx)))
                    })
                    .child(
                        div()
                            .flex_1()
                            .text_size(crate::theme::fsz(13.))
                            .font_weight(FontWeight::SEMIBOLD)
                            .text_color(t.c(t.t1))
                            .child(w.t("Journal", "Log")),
                    )
                    .child(div().text_xs().text_color(t.c(t.t3)).child(count))
                    .when(!entries.is_empty(), |el| el.child(icon(if open { "chevron-up" } else { "chevron-down" }, 14., t.c(t.t3)))),
            )
            .when(open, |el| el.child(div().px(px(14.)).pb_3().child(log_list("rs-modlog", &entries, w, t, false))))
            .into_any_element(),
    );
    part(w.t("Modération", "Moderation"), Vec::new(), t).child(lines(rows, t)).into_any_element()
}

/// The log as people read it (server and room alike): one card a line, its time, who did it in bold, what, where
/// (`with_room`), and why; at least five lines in view, the rest by scrolling.
pub fn log_list(
    id: &'static str,
    entries: &[crate::protocol::ModLogEntry],
    w: Words,
    t: ThemeTokens,
    with_room: bool,
) -> gpui::Stateful<gpui::Div> {
    let mut list = div().id(id).max_h(px(400.)).overflow_y_scroll().flex().flex_col().gap(px(6.));
    for one in entries.iter().take(100) {
        let ts = crate::ui::room::local_date_and_hhmm(one.at)
            .map(|(d, hhmm)| format!("{} {hhmm}", d.format("%d/%m")))
            .unwrap_or_default();
        let sentence = log_line_body(one, w);
        let rest = sentence.strip_prefix(one.actor_name.as_str()).unwrap_or(&sentence).to_string();
        let room_badge = with_room
            .then(|| one.room_name.as_deref().filter(|s| !s.is_empty()).map(|s| format!("#{s}")))
            .flatten();
        let reason = one
            .reason
            .as_deref()
            .filter(|s| !s.is_empty())
            .map(|r| format!("{} : {r}", w.t("Raison", "Reason")));
        list = list.child(
            div()
                .flex_shrink_0()
                .px(px(10.))
                .py(px(7.))
                .rounded(px(8.))
                .bg(t.c(t.s0))
                .border_1()
                .border_color(t.hairline())
                .flex()
                .flex_col()
                .gap(px(2.))
                .child(
                    div()
                        .flex()
                        .items_center()
                        .gap(px(8.))
                        .when(!ts.is_empty(), |r| {
                            r.child(div().flex_shrink_0().text_size(crate::theme::fsz(12.)).text_color(t.c(t.t2)).child(ts))
                        })
                        .child(
                            div()
                                .flex_1()
                                .min_w_0()
                                .flex()
                                .flex_wrap()
                                .gap(px(4.))
                                .text_size(crate::theme::fsz(13.))
                                .text_color(t.c(t.t1))
                                .child(div().font_weight(FontWeight::BOLD).child(one.actor_name.clone()))
                                .child(div().font_weight(FontWeight::NORMAL).child(rest.trim_start().to_string())),
                        )
                        .when_some(room_badge, |r, rb| {
                            r.child(
                                div()
                                    .flex_shrink_0()
                                    .px(px(6.))
                                    .py(px(1.))
                                    .rounded(px(5.))
                                    .bg(t.ca(t.accent, 0x24))
                                    .text_size(crate::theme::fsz(11.))
                                    .font_weight(FontWeight::SEMIBOLD)
                                    .text_color(t.c(t.accent_soft))
                                    .child(rb),
                            )
                        }),
                )
                .when_some(reason, |r, rt| {
                    r.child(div().text_size(crate::theme::fsz(12.)).text_color(t.c(t.t2)).child(rt))
                }),
        );
    }
    list
}

/// « Nora a mis en pause Tom · 10 min » (without trailing reason, for rows that render reason separately).
pub fn log_line_body(one: &crate::protocol::ModLogEntry, w: Words) -> String {
    if one.action == "purge" {
        let n = one.detail.as_deref().unwrap_or("");
        let plural = if n.parse::<u32>().unwrap_or(0) > 1 { "s" } else { "" };
        return format!("{} {} {n} message{plural}", one.actor_name, roles::log_action_word(&one.action, w));
    }
    let mut line = format!("{} {}", one.actor_name, roles::log_action_word(&one.action, w));
    if let Some(name) = one.target_name.as_deref().filter(|s| !s.is_empty()) {
        line = format!("{line} {name}");
    }
    if one.action == "move" {
        if let Some(dest) = one.detail.as_deref().filter(|s| !s.is_empty()) {
            line = format!("{line} {} {dest}", w.t("vers", "to"));
        }
    } else {
        let detail = match (one.action.as_str(), one.detail.as_deref()) {
            ("pause", Some(min)) => min.parse::<u32>().ok().map(|m| roles::pause_word(m, w).to_string()),
            ("slow", Some(secs)) => secs.parse::<u32>().ok().map(|s| roles::slow_word(s, w).to_string()),
            (_, Some(d)) if !d.is_empty() => Some(format!("« {d} »")),
            _ => None,
        };
        if let Some(d) = detail {
            line = format!("{line} · {d}");
        }
    }
    line
}
