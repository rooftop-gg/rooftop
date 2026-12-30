//! Cards in messages: webhook embeds, invites, link previews.
use super::*;
use crate::ui::pieces::badge::caps_title;

pub(super) fn safe_webhook_icon(raw: &str) -> Option<&'static str> {
    match raw.trim() {
        "rocket" => Some("rocket"),
        "server" => Some("server"),
        "package" => Some("package"),
        "terminal" => Some("terminal"),
        "globe" => Some("globe"),
        "bar-chart" => Some("bar-chart"),
        "shield" => Some("shield"),
        "sparkles" => Some("sparkles"),
        "download" => Some("download"),
        "gamepad-2" => Some("gamepad-2"),
        "zap" => Some("zap"),
        "bot" => Some("bot"),
        "bell" => Some("bell"),
        "info" => Some("info"),
        "flag" => Some("flag"),
        _ => None,
    }
}

fn workflow_pill_icon(state: &str) -> &'static str {
    match state {
        "passed" => "check",
        "failed" => "x",
        "cancelled" => "clock",
        _ => "refresh-cw",
    }
}

fn workflow_step_icon(state: &str) -> &'static str {
    match state {
        "done" => "check",
        "failed" => "x",
        "running" => "refresh-cw",
        _ => "circle",
    }
}

fn format_workflow_dur(secs: u32) -> String {
    if secs < 60 {
        format!("{secs}s")
    } else {
        let m = secs / 60;
        let rem = secs % 60;
        if rem > 0 {
            format!("{m}m {rem:02}s")
        } else {
            format!("{m}m")
        }
    }
}

fn workflow_pill_label(wf: &crate::protocol::WebhookWorkflow) -> String {
    let total: u32 = wf.steps.iter().filter_map(|s| s.seconds).sum();
    match wf.state.as_str() {
        "failed" => match wf.steps.iter().find(|s| s.state == "failed") {
            Some(s) => format!("Failed · {}", s.name),
            None => "Failed".into(),
        },
        "passed" => {
            if total > 0 {
                format!("Live · {}", format_workflow_dur(total))
            } else {
                "Live".into()
            }
        }
        "cancelled" => {
            if total > 0 {
                format!("Cancelled · {}", format_workflow_dur(total))
            } else {
                "Cancelled".into()
            }
        }
        _ => {
            let done = wf.steps.iter().filter(|s| s.state == "done").count();
            match wf.steps.iter().find(|s| s.state == "running") {
                Some(s) => format!("{done}/{} · {}", wf.steps.len(), s.name),
                None => format!("{done}/{}", wf.steps.len()),
            }
        }
    }
}

fn workflow_step_meta(s: &crate::protocol::WebhookWorkflowStep) -> String {
    if s.state == "skipped" {
        return "skipped".into();
    }
    if s.state == "running" {
        return s.info.clone().unwrap_or_else(|| "running".into());
    }
    let mut parts: Vec<String> = Vec::new();
    if let Some(info) = s.info.as_deref().filter(|v| !v.is_empty()) {
        parts.push(info.to_string());
    }
    if let Some(secs) = s.seconds.filter(|&v| v > 0) {
        parts.push(format_workflow_dur(secs));
    }
    parts.join(" · ")
}

const WEBHOOK_WORKFLOW_STALE_MS: u64 = 60 * 60 * 1000;

fn effective_workflow(
    raw: &crate::protocol::WebhookWorkflow,
    msg_at_ms: u64,
) -> crate::protocol::WebhookWorkflow {
    let now_ms = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0);
    let stale = raw.state == "running"
        && msg_at_ms > 0
        && now_ms.saturating_sub(msg_at_ms) > WEBHOOK_WORKFLOW_STALE_MS;
    let state = if stale { "cancelled".to_string() } else { raw.state.clone() };
    let has_explicit_failed = state == "failed" && raw.steps.iter().any(|s| s.state == "failed");
    let steps = raw
        .steps
        .iter()
        .map(|s| {
            let st = if state != "running" && s.state == "running" {
                match state.as_str() {
                    "passed" => "done".to_string(),
                    "failed" if !has_explicit_failed => "failed".to_string(),
                    _ => "skipped".to_string(),
                }
            } else {
                s.state.clone()
            };
            crate::protocol::WebhookWorkflowStep {
                name: s.name.clone(),
                state: st,
                seconds: s.seconds,
                info: s.info.clone(),
            }
        })
        .collect();
    crate::protocol::WebhookWorkflow {
        state,
        steps,
        error: raw.error.clone(),
    }
}

/// Clean, restrained rich card for incoming webhook embeds.
/// Only allows validated `https://` links and always displays the target hostname visibly to prevent phishing.
pub(super) fn render_webhook_embed_card(
    msg_id: u64,
    idx: usize,
    emb: &crate::protocol::WebhookEmbed,
    default_col: u32,
    msg_at_ms: u64,
    hide_icon: bool,
    thumb_av: crate::assets::ResolvedAvatar,
    author_av: crate::assets::ResolvedAvatar,
    t: ThemeTokens,
) -> gpui::AnyElement {
    let wf_owned = emb
        .workflow
        .as_ref()
        .filter(|w| !w.steps.is_empty())
        .map(|w| effective_workflow(w, msg_at_ms));
    let wf = wf_owned.as_ref();
    let accent = if let Some(w) = wf {
        match w.state.as_str() {
            "passed" => 0x22C55E,
            "failed" => 0xEF4444,
            "cancelled" => 0xF59E0B,
            _ => 0x71717A,
        }
    } else {
        emb.color.map(|c| c & 0xFFFFFF).unwrap_or(default_col)
    };
    let is_wf_failed = wf.is_some_and(|w| w.state == "failed");
    let safe_link: Option<(String, String)> = emb.url.as_deref().and_then(|raw| {
        let trimmed = raw.trim();
        if trimmed.len() > 1024 {
            return None;
        }
        let parsed = url::Url::parse(trimmed).ok()?;
        if parsed.scheme() != "https" || !parsed.username().is_empty() || parsed.password().is_some() {
            return None;
        }
        match parsed.host()? {
            url::Host::Ipv6(_) => return None,
            url::Host::Ipv4(ip) => {
                let [a, b, ..] = ip.octets();
                if ip.is_loopback()
                    || ip.is_private()
                    || ip.is_link_local()
                    || ip.is_unspecified()
                    || ip.is_broadcast()
                    || ip.is_multicast()
                    || (a == 100 && (64..=127).contains(&b))
                {
                    return None;
                }
            }
            url::Host::Domain(dom) => {
                let d = dom.to_ascii_lowercase();
                if !d.contains('.')
                    || d == "localhost"
                    || d.ends_with(".localhost")
                    || d.ends_with(".local")
                    || d.ends_with(".internal")
                    || d.ends_with(".home.arpa")
                {
                    return None;
                }
            }
        }
        let host = parsed.host_str()?.to_string();
        Some((parsed.to_string(), host))
    });

    let mut content = div()
        .flex_1()
        .min_w_0()
        .px(px(13.))
        .py(px(11.))
        .flex()
        .flex_col()
        .gap(px(7.));

    let has_title = emb.title.as_deref().is_some_and(|s| !s.is_empty());
    let has_thumb = !matches!(thumb_av, crate::assets::ResolvedAvatar::Empty);
    let card_icon = if has_thumb || hide_icon {
        None
    } else {
        emb.icon.as_deref().and_then(safe_webhook_icon)
    };
    if has_title || wf.is_some() || has_thumb || card_icon.is_some() || safe_link.is_some() {
        let mut left = div().flex_1().min_w_0().flex().flex_wrap().items_center().gap_x(px(8.)).gap_y(px(4.));
        match thumb_av {
            crate::assets::ResolvedAvatar::Image(im) => {
                left = left.child(
                    div()
                        .flex_none()
                        .w(px(22.))
                        .h(px(22.))
                        .rounded(px(6.))
                        .overflow_hidden()
                        .bg(t.c(t.s3))
                        .border_1()
                        .border_color(t.hairline())
                        .child(img(im).size_full().rounded(px(6.)).object_fit(ObjectFit::Cover)),
                );
            }
            crate::assets::ResolvedAvatar::Loading => {
                left = left.child(
                    div()
                        .flex_none()
                        .w(px(22.))
                        .h(px(22.))
                        .rounded(px(6.))
                        .bg(t.c(t.s3))
                        .border_1()
                        .border_color(t.hairline()),
                );
            }
            crate::assets::ResolvedAvatar::Empty => {
                if let Some(ico_name) = card_icon {
                    left = left.child(
                        div()
                            .flex_none()
                            .w(px(22.))
                            .h(px(22.))
                            .rounded(px(6.))
                            .bg(t.ca(accent, 0x24))
                            .border_1()
                            .border_color(t.ca(accent, 0x4D))
                            .flex()
                            .items_center()
                            .justify_center()
                            .child(icon(ico_name, 12., rgb(accent))),
                    );
                }
            }
        }
        if let Some(title) = emb.title.as_deref().filter(|s| !s.is_empty()) {
            left = left.child(
                div()
                    .text_size(crate::theme::fsz(13.5))
                    .font_weight(FontWeight::SEMIBOLD)
                    .text_color(t.c(t.t1))
                    .child(title.to_string()),
            );
        }
        if let Some(w) = wf {
            let (pill_fg, pill_bg, pill_border) = match w.state.as_str() {
                "passed" => (rgb(0x34D399), rgba(0x22C55E20), rgba(0x22C55E48)),
                "failed" => (rgb(0xFB7185), rgba(0xEF444424), rgba(0xEF444452)),
                "cancelled" => (rgb(0xFBBF24), rgba(0xF59E0B20), rgba(0xF59E0B48)),
                _ => (t.c(t.t2), t.c(t.s3), t.hairline()),
            };
            left = left.child(
                div()
                    .flex_none()
                    .px(px(7.))
                    .py(px(2.))
                    .rounded(px(999.))
                    .bg(pill_bg)
                    .border_1()
                    .border_color(pill_border)
                    .flex()
                    .items_center()
                    .gap(px(4.))
                    .text_size(crate::theme::fsz(10.5))
                    .font_weight(FontWeight::SEMIBOLD)
                    .text_color(pill_fg)
                    .child(icon(workflow_pill_icon(w.state.as_str()), 10.5, pill_fg))
                    .child(workflow_pill_label(w)),
            );
        }
        let mut head = div().flex().items_center().justify_between().gap_2().child(left);
        if let Some((open_u, host)) = safe_link {
            head = head.child(
                div()
                    .id(SharedString::from(format!("whe-link-{msg_id}-{idx}")))
                    .flex_none()
                    .px(px(8.))
                    .py(px(3.))
                    .rounded(px(6.))
                    .bg(t.c(t.s3))
                    .border_1()
                    .border_color(t.hairline())
                    .hover(|s| s.border_color(t.c(t.s4)))
                    .flex()
                    .items_center()
                    .gap(px(4.))
                    .text_size(crate::theme::fsz(10.5))
                    .font_weight(FontWeight::MEDIUM)
                    .text_color(t.c(t.t2))
                    .cursor_pointer()
                    .on_click(move |_, _, cx| {
                        cx.stop_propagation();
                        crate::os_shell::open_external(&open_u);
                    })
                    .child(host)
                    .child(icon("external-link", 10., t.c(t.t2))),
            );
        }
        content = content.child(head);
    }

    if let Some(desc) = emb.description.as_deref().filter(|s| !s.is_empty()) {
        content = content.child(
            div()
                .text_size(crate::theme::fsz(12.5))
                .line_height(crate::theme::fsz(18.))
                .text_color(t.c(t.t2))
                .child(desc.to_string()),
        );
    }

    if let Some(w) = wf {
        let mut segs = div().flex().gap(px(4.)).py(px(1.));
        for s in &w.steps {
            let seg_bg = match s.state.as_str() {
                "done" if w.state == "passed" => rgb(0x22C55E),
                "done" => t.ca(t.t1, 0xAD),
                "running" => t.c(t.t1),
                "failed" => rgb(0xEF4444),
                _ => t.ca(t.t3, 0x42),
            };
            segs = segs.child(div().flex_1().h(px(3.)).rounded(px(999.)).bg(seg_bg));
        }
        content = content.child(segs);

        let all_cleanly_finished = w.state == "passed"
            && w.steps.iter().all(|s| s.state == "done" || s.state == "skipped");
        if all_cleanly_finished {
            let mut strip = div().flex().flex_wrap().items_center().gap_x(px(12.)).gap_y(px(4.));
            let mut any = false;
            for s in &w.steps {
                if s.state == "skipped" {
                    continue;
                }
                any = true;
                let meta = workflow_step_meta(s);
                let ico_col = match s.state.as_str() {
                    "failed" => rgb(0xEF4444),
                    "running" => t.c(t.t1),
                    "done" => t.c(t.t2),
                    _ => t.c(t.t3),
                };
                let mut chip = div()
                    .flex()
                    .items_center()
                    .gap(px(4.))
                    .text_size(crate::theme::fsz(11.5))
                    .font_weight(FontWeight::MEDIUM)
                    .text_color(t.c(t.t2))
                    .child(icon(workflow_step_icon(s.state.as_str()), 11., ico_col))
                    .child(s.name.clone());
                if !meta.is_empty() {
                    chip = chip.child(
                        div()
                            .text_size(crate::theme::fsz(11.))
                            .font_weight(FontWeight::NORMAL)
                            .text_color(t.c(t.t3))
                            .child(meta),
                    );
                }
                strip = strip.child(chip);
            }
            if any {
                content = content.child(strip);
            }
        } else {
            let mut list = div().flex().flex_col().gap(px(4.));
            for s in &w.steps {
                let (mark_col, name_col, weight) = match s.state.as_str() {
                    "done" => (t.c(t.t2), t.c(t.t1), FontWeight::MEDIUM),
                    "failed" => (rgb(0xEF4444), rgb(0xFB7185), FontWeight::SEMIBOLD),
                    "running" => (t.c(t.t1), t.c(t.t1), FontWeight::MEDIUM),
                    _ => (t.c(t.t3), t.c(t.t3), FontWeight::NORMAL),
                };
                let meta = workflow_step_meta(s);
                let mut row = div()
                    .flex()
                    .items_center()
                    .gap(px(7.))
                    .child(icon(workflow_step_icon(s.state.as_str()), 11.5, mark_col))
                    .child(
                        div()
                            .flex_1()
                            .min_w_0()
                            .text_size(crate::theme::fsz(12.))
                            .font_weight(weight)
                            .text_color(name_col)
                            .child(s.name.clone()),
                    );
                if !meta.is_empty() {
                    row = row.child(
                        div()
                            .flex_none()
                            .text_size(crate::theme::fsz(11.))
                            .text_color(t.c(t.t3))
                            .child(meta),
                    );
                }
                list = list.child(row);
            }
            content = content.child(list);
        }

        if w.state == "failed" {
            if let Some(err) = w.error.as_deref().filter(|e| !e.is_empty()) {
                content = content.child(
                    div()
                        .mt(px(2.))
                        .px(px(10.))
                        .py(px(8.))
                        .rounded(px(7.))
                        .bg(rgba(0xEF44441A))
                        .border_1()
                        .border_color(rgba(0xEF44444D))
                        .font(crate::theme::rooftop_mono_font(gpui::FontWeight::NORMAL))
                        .text_size(crate::theme::fsz(11.5))
                        .line_height(crate::theme::fsz(16.5))
                        .text_color(t.c(t.t1))
                        .child(err.to_string()),
                );
            }
        }
    }

    if let Some(fields) = emb.fields.as_ref().filter(|f| !f.is_empty()) {
        let mut grid = div().flex().flex_wrap().gap_x(px(14.)).gap_y(px(6.)).pt(px(2.));
        for field in fields {
            let mut item = div().flex().flex_col().gap(px(1.));
            item = if field.inline == Some(true) {
                item.min_w(px(110.))
            } else {
                item.w_full()
            };
            grid = grid.child(
                item.child(
                    div()
                        .text_size(crate::theme::fsz(10.))
                        .font_weight(FontWeight::SEMIBOLD)
                        .text_color(t.c(t.t3))
                        .child(field.name.to_uppercase()),
                )
                .child(
                    div()
                        .text_size(crate::theme::fsz(12.))
                        .text_color(t.c(t.t1))
                        .child(field.value.clone()),
                ),
            );
        }
        content = content.child(grid);
    }

    if let Some(footer) = emb.footer.as_deref().filter(|s| !s.is_empty()) {
        let mut foot = div()
            .pt(px(5.))
            .border_t_1()
            .border_color(t.hairline())
            .flex()
            .items_center()
            .gap(px(6.))
            .text_size(crate::theme::fsz(11.))
            .text_color(t.c(t.t3));
        match author_av {
            crate::assets::ResolvedAvatar::Image(im) => {
                foot = foot.child(
                    div()
                        .flex_none()
                        .w(px(18.))
                        .h(px(18.))
                        .rounded_full()
                        .overflow_hidden()
                        .bg(t.c(t.s3))
                        .border_1()
                        .border_color(t.hairline())
                        .child(img(im).size_full().rounded_full().object_fit(ObjectFit::Cover)),
                );
            }
            crate::assets::ResolvedAvatar::Loading => {
                foot = foot.child(
                    div()
                        .flex_none()
                        .w(px(18.))
                        .h(px(18.))
                        .rounded_full()
                        .bg(t.c(t.s3))
                        .border_1()
                        .border_color(t.hairline()),
                );
            }
            crate::assets::ResolvedAvatar::Empty => {
                if wf.is_some() {
                    foot = foot.child(icon("git-commit", 11.5, t.ca(t.t3, 0xC0)));
                }
            }
        }
        content = content.child(foot.child(footer.to_string()));
    }

    div()
        .id(SharedString::from(format!("whe-{msg_id}-{idx}")))
        .mt(px(4.))
        .max_w(px(480.))
        .rounded(px(10.))
        .bg(if is_wf_failed { rgba(0xEF444410) } else { t.c(t.s2) })
        .border_1()
        .border_color(if is_wf_failed { rgba(0xEF444442) } else { t.hairline() })
        .overflow_hidden()
        .flex()
        .child(div().flex_none().w(px(3.)).bg(rgb(accent)))
        .child(content)
        .into_any_element()
}

pub(super) fn is_safe_opaque_file_id(id: &str) -> bool {
    let s = id.trim();
    !s.is_empty()
        && s.len() <= 128
        && !s.contains("..")
        && s.bytes()
            .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_' | b'.'))
}

pub(super) fn invite_host_label(base: Option<&str>) -> Option<String> {
    let raw = base?.trim();
    if raw.is_empty() {
        return None;
    }
    let parsed = reqwest::Url::parse(raw).ok()?;
    let host = parsed.host_str()?;
    Some(match parsed.port() {
        Some(p) => format!("{host}:{p}"),
        None => host.to_string(),
    })
}

/// Standardized `.invitecard` (flat card, matching `src/app/chat/lines.css`) for Room,
/// Server, and Friend invite links inside both DM and Room chats.
#[allow(clippy::too_many_arguments)]
pub(super) fn render_invite_card(
    app: &mut RooftopApp,
    inv: &crate::os_shell::ParsedInvite,
    msg_id: u64,
    idx: usize,
    is_dm: bool,
    max_w: f32,
    t: ThemeTokens,
    cx: &mut Context<RooftopApp>,
) -> AnyElement {
    use crate::os_shell::InviteKind;
    let w = Words::new(app.store.lang);
    let href = inv.href.clone();
    let href_btn = inv.href.clone();

    #[derive(Clone, Copy, PartialEq, Eq)]
    enum CardState {
        Open,
        Live,
        Here,
        Ended,
    }

    let mut state = CardState::Open;
    let mut has_stream = false;
    let kicker: String;
    let title: String;
    let mut sub_text = String::new();
    let mut server_stats: Vec<(bool, String)> = Vec::new(); // (is_online_green, label)
    let mut topic: Option<String> = None;
    let mut seats_av: Vec<Option<Arc<RenderImage>>> = Vec::new();
    let mut left_icon_img: Option<Arc<RenderImage>> = None;
    let mut left_friend_status: Option<AvatarStatus> = None;
    let mut is_hub_brand = false;
    let mut use_server_initial = false;
    let mut cta_label: Option<String> = None;
    let mut cta_style: &'static str = "main"; // "main" | "here" | "soft"
    let mut status_pill: Option<String> = None;

    let norm_base = |s: &str| s.trim().trim_end_matches('/').to_ascii_lowercase();
    let find_space_and_info = |app: &mut RooftopApp| -> (Option<crate::home::SpaceEntry>, Option<crate::protocol::ServerInfo>, Option<String>, bool) {
        let base_str = inv
            .base
            .as_deref()
            .map(|b| b.trim().trim_end_matches('/').to_string())
            .filter(|s| !s.is_empty());
        // Require strict origin match on `base` so a foreign host can never spoof a joined space by slug alone.
        let known_space = base_str.as_deref().and_then(|b| {
            app.spaces
                .iter()
                .find(|sp| {
                    app.space_url(&sp.slug)
                        .is_some_and(|u| crate::store::same_server_url(&u, b))
                })
                .cloned()
        });
        let trusted = base_str
            .as_deref()
            .is_some_and(|b| app.is_trusted_invite_base(b));
        let cached_info = if trusted {
            if let Some(ref b) = base_str {
                let key = norm_base(b);
                if !crate::store::same_server_url(&app.active_server_url, b) {
                    app.ensure_invite_server_info(b);
                }
                app.invite_server_infos.get(&key).and_then(|e| e.info.clone())
            } else {
                None
            }
        } else {
            None
        };
        (known_space, cached_info, base_str, trusted)
    };

    match inv.kind {
        InviteKind::Friend => {
            let pseudo = inv.pseudo.as_deref().unwrap_or("Ami");
            let pseudo_low = pseudo.to_lowercase();
            kicker = w.t("PROFIL ROOFTOP", "ROOFTOP PROFILE").to_string();
            let is_self = !app.account_handle().is_empty()
                && app.account_handle().to_lowercase() == pseudo_low;
            let friend_match = app
                .friends
                .iter()
                .find(|f| f.name.to_lowercase() == pseudo_low)
                .cloned();
            let already_asked = app
                .friend_asked
                .iter()
                .any(|f| f.name.to_lowercase() == pseudo_low);
            let already_asked_us = app
                .friend_asks
                .iter()
                .any(|f| f.name.to_lowercase() == pseudo_low);
            if let Some(f) = friend_match {
                let shown_name = crate::ui::friend_shown_name(&f);
                let presence = app.presence_for_friend(&f);
                title = shown_name.to_string();
                left_icon_img = app.resolve_avatar(f.avatar.as_deref(), true, shown_name);
                left_friend_status = Some(presence.status);
                if presence.online {
                    state = CardState::Live;
                }
                sub_text = if presence.online
                    && let Some(ref r) = f.room
                {
                    format!("{} · {r}", w.t("En vocal", "In voice"))
                } else {
                    presence.label(app.store.status, w).to_string()
                };
                cta_label = Some(w.t("Écrire", "Message").to_string());
                cta_style = "soft";
            } else {
                title = format!("@{pseudo}");
                sub_text = if is_self {
                    w.t("C'est ton profil", "This is your profile").to_string()
                } else if already_asked_us {
                    w.t("Veut t'ajouter en ami", "Sent you a friend request").to_string()
                } else if already_asked {
                    w.t("Demande envoyée", "Request sent").to_string()
                } else {
                    w.t("Ajouter sur Rooftop", "Add on Rooftop").to_string()
                };
                if is_self {
                    status_pill = Some(w.t("Toi", "You").to_string());
                } else if already_asked_us {
                    cta_label = Some(w.t("Accepter", "Accept").to_string());
                    cta_style = "main";
                } else if already_asked {
                    status_pill = Some(w.t("Demande envoyée", "Request sent").to_string());
                } else {
                    cta_label = Some(w.t("Ajouter", "Add").to_string());
                    cta_style = "main";
                }
            }
        }
        InviteKind::Room => {
            let (known_space, cached_info, resolved_base, trusted) = find_space_and_info(app);
            let same_server = resolved_base
                .as_deref()
                .is_some_and(|b| crate::store::same_server_url(&app.active_server_url, b));
            let srv_name = if same_server {
                app.server_info
                    .as_ref()
                    .map(|i| i.name.clone())
                    .filter(|s| !s.is_empty())
                    .or_else(|| known_space.as_ref().map(|s| s.name.clone()))
                    .or_else(|| inv.server_name.clone())
                    .unwrap_or_else(|| "Rooftop".to_string())
            } else {
                cached_info
                    .as_ref()
                    .map(|i| i.name.clone())
                    .filter(|s| !s.is_empty())
                    .or_else(|| known_space.as_ref().map(|s| s.name.clone()))
                    .or_else(|| inv.server_name.clone())
                    .or_else(|| inv.slug.clone())
                    .unwrap_or_else(|| "Rooftop".to_string())
            };
            if let Some(ref sp) = known_space {
                left_icon_img = app.resolve_space_icon(&sp.slug, sp.icon.as_deref());
            }
            if left_icon_img.is_none() && (same_server || trusted) {
                let icon_id = if same_server {
                    app.server_info.as_ref().and_then(|i| i.icon.clone())
                } else {
                    cached_info.as_ref().and_then(|i| i.icon.clone())
                }
                .filter(|s| is_safe_opaque_file_id(s));
                if let (Some(iid), Some(b)) = (icon_id, resolved_base.as_deref()) {
                    let u = format!("{b}/files/{iid}");
                    app.fetch_remote_image(u.clone());
                    left_icon_img = app.images.get_remote(&u);
                }
            }
            let room_ch = if same_server && app.conn_status == crate::net::ConnStatus::Online {
                inv.room_id.as_deref().and_then(|rid| {
                    app.channels
                        .iter()
                        .find(|c| c.id == rid && matches!(c.kind.as_str(), "voice" | "text"))
                        .cloned()
                })
            } else {
                None
            };
            let text_room = room_ch.as_ref().is_some_and(|ch| ch.kind == "text");
            if let Some(ch) = room_ch.as_ref().filter(|ch| ch.kind == "text") {
                title = format!("# {}", ch.name);
                sub_text = ch.topic.clone().unwrap_or_default();
                cta_label = Some(w.t("Ouvrir", "Open").to_string());
                cta_style = "main";
            } else if let Some(ch) = room_ch {
                title = ch.name.clone();
                topic = ch.topic.clone().filter(|s| !s.is_empty());
                if let Some(rim) = app.resolve_room_image(&ch) {
                    left_icon_img = Some(rim);
                }
                let in_this_room = app.server_voice_here() == Some(ch.id.as_str());
                let occupants: Vec<crate::protocol::Member> = app
                    .members
                    .values()
                    .filter(|m| {
                        m.voice.as_ref().map(|v| v.channel.as_str()) == Some(ch.id.as_str())
                    })
                    .cloned()
                    .collect();
                has_stream = occupants.iter().any(|m| {
                    m.voice.as_ref().and_then(|v| v.screen) == Some(true)
                        || (in_this_room
                            && ((app.me.as_deref() == Some(m.id.as_str()) && app.sharing_screen)
                                || app
                                    .live_peers
                                    .iter()
                                    .any(|p| p.id == m.id && p.sharing_screen)))
                });
                for occ in occupants.iter().take(3) {
                    let av = if app.me.as_deref() == Some(occ.id.as_str()) {
                        app.active_avatar_image(false)
                    } else {
                        app.resolve_avatar(occ.avatar.as_deref(), false, &occ.name)
                    };
                    seats_av.push(av);
                }
                if in_this_room {
                    state = CardState::Here;
                    cta_label = Some(w.t("En vocal", "In voice").to_string());
                    cta_style = "here";
                } else if !occupants.is_empty() {
                    state = CardState::Live;
                    cta_label = Some(w.t("Rejoindre", "Join").to_string());
                    cta_style = "main";
                } else {
                    state = CardState::Open;
                    cta_label = Some(w.t("Rejoindre", "Join").to_string());
                    cta_style = "main";
                }
                if occupants.is_empty() {
                    sub_text = w.t("Salon vide", "Empty room").to_string();
                } else {
                    let names: Vec<String> = occupants
                        .iter()
                        .take(3)
                        .map(|m| m.name.clone())
                        .collect();
                    sub_text = format!(
                        "{} {} · {}",
                        occupants.len(),
                        w.t("en vocal", "in voice"),
                        names.join(", ")
                    );
                }
            } else if inv.room_key.is_some() {
                if app.is_streamer_mode_active() {
                    title = w.t("Invitation masquée", "Invite hidden").to_string();
                    sub_text = w.t("Mode Streamer actif · Clé masquée", "Streamer Mode active · Key hidden").to_string();
                } else {
                    title = inv
                        .room_name
                        .clone()
                        .unwrap_or_else(|| w.t("Salon privé", "Private room").to_string());
                    sub_text = w.t("Salon privé sur invitation", "Private room by invite").to_string();
                    cta_label = Some(w.t("Rejoindre", "Join").to_string());
                    cta_style = "main";
                }
            } else if same_server
                && app.conn_status == crate::net::ConnStatus::Online
                && !app.channels.is_empty()
            {
                state = CardState::Ended;
                title = inv
                    .room_name
                    .clone()
                    .unwrap_or_else(|| w.t("Salon vocal", "Voice room").to_string());
                sub_text = w.t("Ce salon est fermé", "This room has ended").to_string();
                status_pill = Some(w.t("Terminé", "Ended").to_string());
            } else {
                title = inv
                    .room_name
                    .clone()
                    .unwrap_or_else(|| w.t("Salon vocal", "Voice room").to_string());
                sub_text = srv_name.clone();
                cta_label = Some(w.t("Rejoindre", "Join").to_string());
                cta_style = "main";
            }
            kicker = if text_room {
                srv_name.to_uppercase()
            } else {
                format!("{} · {}", w.t("SALON VOCAL", "VOICE ROOM"), srv_name.to_uppercase())
            };
        }
        InviteKind::Server => {
            let (known_space, cached_info, resolved_base, trusted) = find_space_and_info(app);
            let same_server = resolved_base
                .as_deref()
                .is_some_and(|b| crate::store::same_server_url(&app.active_server_url, b));
            let is_member = same_server || known_space.is_some();
            kicker = w.t("INVITATION SERVEUR", "SERVER INVITE").to_string();
            title = if same_server {
                app.server_info
                    .as_ref()
                    .map(|i| i.name.clone())
                    .filter(|s| !s.is_empty())
                    .or_else(|| known_space.as_ref().map(|s| s.name.clone()))
                    .or_else(|| inv.server_name.clone())
                    .unwrap_or_else(|| "Rooftop".to_string())
            } else {
                cached_info
                    .as_ref()
                    .map(|i| i.name.clone())
                    .filter(|s| !s.is_empty())
                    .or_else(|| known_space.as_ref().map(|s| s.name.clone()))
                    .or_else(|| inv.server_name.clone())
                    .or_else(|| inv.slug.clone())
                    .unwrap_or_else(|| "Rooftop".to_string())
            };
            is_hub_brand = known_space.as_ref().is_some_and(|s| s.slug == "hub")
                || resolved_base.as_deref().is_some_and(|b| {
                    app.space_url("hub")
                        .is_some_and(|h| crate::store::same_server_url(&h, b))
                });
            use_server_initial = true;
            if let Some(ref sp) = known_space {
                left_icon_img = app.resolve_space_icon(&sp.slug, sp.icon.as_deref());
            }
            if left_icon_img.is_none() && (same_server || trusted) {
                let icon_id = if same_server {
                    app.server_info.as_ref().and_then(|i| i.icon.clone())
                } else {
                    cached_info.as_ref().and_then(|i| i.icon.clone())
                }
                .filter(|s| is_safe_opaque_file_id(s));
                if let (Some(iid), Some(b)) = (icon_id, resolved_base.as_deref()) {
                    let u = format!("{b}/files/{iid}");
                    app.fetch_remote_image(u.clone());
                    left_icon_img = app.images.get_remote(&u);
                }
            }
            let (online_n, members_n) = if same_server {
                (
                    Some(app.members.values().filter(|m| m.online).count()),
                    Some(app.members.len()),
                )
            } else {
                (
                    cached_info.as_ref().and_then(|i| i.online).map(|n| n as usize),
                    cached_info.as_ref().and_then(|i| i.members).map(|n| n as usize),
                )
            };
            if let Some(on) = online_n {
                server_stats.push((true, format!("{on} {}", w.t("en ligne", "online"))));
            }
            if let Some(mem) = members_n.filter(|&n| n > 0) {
                let lbl = if mem == 1 {
                    w.t("membre", "member")
                } else {
                    w.t("membres", "members")
                };
                server_stats.push((false, format!("{mem} {lbl}")));
            }
            if server_stats.is_empty() {
                sub_text = invite_host_label(resolved_base.as_deref())
                    .unwrap_or_else(|| w.t("Serveur Rooftop", "Rooftop server").to_string());
            }
            topic = if same_server {
                app.server_info.as_ref().and_then(|i| i.about.clone())
            } else {
                cached_info.as_ref().and_then(|i| i.about.clone())
            }
            .filter(|s| !s.trim().is_empty());
            if is_member {
                state = CardState::Here;
                cta_label = Some(w.t("Ouvrir", "Open").to_string());
                cta_style = "soft";
            } else {
                if online_n.is_some_and(|n| n > 0) {
                    state = CardState::Live;
                }
                cta_label = Some(w.t("Rejoindre", "Join").to_string());
                cta_style = "main";
            }
        }
    }

    let clickable = state != CardState::Ended && cta_label.is_some();
    let fallback_ico = match inv.kind {
        InviteKind::Friend => "user",
        InviteKind::Server => "users",
        InviteKind::Room => "audio-lines",
    };

    let left_badge = if let Some(fst) = left_friend_status {
        render_avatar(left_icon_img, 44., fst, false, false, t.c(t.s2), t).into_any_element()
    } else if let Some(im) = left_icon_img {
        div()
            .flex_shrink_0()
            .w(px(44.))
            .h(px(44.))
            .rounded(px(12.))
            .overflow_hidden()
            .bg(t.c(t.s3))
            .child(img(im).size_full().rounded(px(12.)).object_fit(ObjectFit::Cover))
            .into_any_element()
    } else if is_hub_brand {
        let hub_grad = gpui::linear_gradient(
            135.,
            gpui::linear_color_stop(rgb(0x7665FF), 0.0),
            gpui::linear_color_stop(rgb(0x4435CC), 1.0),
        );
        div()
            .flex_shrink_0()
            .w(px(44.))
            .h(px(44.))
            .rounded(px(12.))
            .bg(hub_grad)
            .flex()
            .items_center()
            .justify_center()
            .child(brand_svg("rooftop-r-glyph", 28., 28.))
            .into_any_element()
    } else if use_server_initial {
        let (from, to) = space_tint_of(&title);
        let grad = gpui::linear_gradient(
            145.,
            gpui::linear_color_stop(rgb(from), 0.0),
            gpui::linear_color_stop(rgb(to), 1.0),
        );
        div()
            .flex_shrink_0()
            .w(px(44.))
            .h(px(44.))
            .rounded(px(12.))
            .bg(grad)
            .flex()
            .items_center()
            .justify_center()
            .text_size(crate::theme::fsz(17.))
            .font_weight(FontWeight::BOLD)
            .text_color(rgb(0xFFFFFF))
            .child(space_initial_of(&title))
            .into_any_element()
    } else {
        div()
            .flex_shrink_0()
            .w(px(44.))
            .h(px(44.))
            .rounded(px(12.))
            .bg(t.c(t.s3))
            .border_1()
            .border_color(t.hairline())
            .flex()
            .items_center()
            .justify_center()
            .child(icon(fallback_ico, 19., t.c(t.t2)))
            .into_any_element()
    };

    let has_faces = !seats_av.is_empty();
    let mut faces = div().flex().items_center();
    for (fidx, fav) in seats_av.into_iter().enumerate() {
        let mut slot = div()
            .w(px(18.))
            .h(px(18.))
            .rounded_full()
            .bg(t.c(t.s3))
            .border_2()
            .border_color(t.c(t.s2))
            .overflow_hidden()
            .when_some(fav, |e, im| e.child(img(im).size_full().rounded_full()));
        if fidx > 0 {
            slot = slot.ml(px(-5.));
        }
        faces = faces.child(slot);
    }

    let card_w = (if is_dm { 344.0_f32 } else { 380.0_f32 }).min(max_w.max(206.0));
    let compact = card_w < 290.0;
    let mut card = div()
        .id(SharedString::from(format!("invcard-{msg_id}-{idx}")))
        .mt(px(if is_dm { 2. } else { 4. }))
        .mb(px(if is_dm { 0. } else { 2. }))
        .w(px(card_w))
        .max_w_full()
        .px(px(if compact { 10. } else { 14. }))
        .py(px(if compact { 9. } else { 12. }))
        .rounded(px(12.))
        .bg(t.c(t.s2))
        .border_1()
        .border_color(t.hairline_strong())
        .flex()
        .flex_col()
        .gap(px(if compact { 8. } else { 10. }));

    if state == CardState::Ended {
        card = card.opacity(0.78);
    }
    if clickable {
        let friend_card_pseudo = (inv.kind == InviteKind::Friend)
            .then(|| inv.pseudo.clone())
            .flatten();
        card = card
            .cursor_pointer()
            .hover(|s| s.bg(t.c(t.s3)).border_color(t.c(t.s4)))
            .on_click(cx.listener(move |this, _, _, cx| {
                if let Some(ref pseudo) = friend_card_pseudo {
                    if !this.home_synced || !this.home_live {
                        this.handle_deep_link(&href, cx);
                    } else {
                        this.open_friend_link(pseudo, true, cx);
                        cx.notify();
                    }
                } else {
                    this.handle_deep_link(&href, cx);
                }
            }));
    }

    let sub_el: AnyElement = if !server_stats.is_empty() {
        let mut row = div().flex().items_center().flex_wrap().gap_x(px(10.)).gap_y(px(2.));
        for (is_green, lbl) in server_stats {
            row = row.child(
                div()
                    .flex()
                    .items_center()
                    .gap(px(5.))
                    .child(
                        div()
                            .flex_shrink_0()
                            .w(px(7.))
                            .h(px(7.))
                            .rounded_full()
                            .bg(if is_green { t.c(t.green) } else { t.c(t.t3) }),
                    )
                    .child(
                        div()
                            .text_size(crate::theme::fsz(12.))
                            .font_weight(FontWeight::MEDIUM)
                            .text_color(t.c(t.t2))
                            .child(lbl),
                    ),
            );
        }
        row.into_any_element()
    } else {
        div()
            .flex()
            .items_center()
            .gap(px(6.))
            .when(has_faces, |row| row.child(faces))
            .child(
                div()
                    .min_w_0()
                    .truncate()
                    .text_size(crate::theme::fsz(12.))
                    .text_color(t.c(t.t2))
                    .child(sub_text),
            )
            .into_any_element()
    };

    card = card
        .child(
            div()
                .flex()
                .items_center()
                .justify_between()
                .gap_2()
                .child(
                    caps_title(kicker, t)
                        .min_w_0()
                        .truncate()
                        .font_weight(FontWeight::BOLD),
                )
                .when(has_stream, |row| {
                    row.child(
                        div()
                            .flex_shrink_0()
                            .h(px(18.))
                            .px(px(7.))
                            .rounded_full()
                            .bg(t.c(t.red))
                            .flex()
                            .items_center()
                            .text_size(crate::theme::fsz(10.5))
                            .font_weight(FontWeight::BOLD)
                            .text_color(rgb(0xFFFFFF))
                            .child(w.t("EN DIRECT", "LIVE")),
                    )
                }),
        )
        .child(
            div()
                .flex()
                .items_center()
                .gap(px(12.))
                .child(left_badge)
                .child(
                    div()
                        .flex_1()
                        .min_w_0()
                        .flex()
                        .flex_col()
                        .gap(px(3.))
                        .child(
                            div()
                                .truncate()
                                .text_size(crate::theme::fsz(15.))
                                .font_weight(FontWeight::BOLD)
                                .text_color(t.c(t.t1))
                                .child(title),
                        )
                        .child(sub_el)
                        .when_some(topic, |col, tp| {
                            col.child(
                                div()
                                    .truncate()
                                    .text_size(crate::theme::fsz(12.))
                                    .text_color(t.c(t.t3))
                                    .child(tp),
                            )
                        }),
                )
                .when_some(cta_label, |row, lbl| {
                    row.child(
                        div()
                            .id(SharedString::from(format!("invcta-{msg_id}-{idx}")))
                            .flex_shrink_0()
                            .h(px(34.))
                            .px(px(15.))
                            .rounded(px(8.))
                            .bg(match cta_style {
                                "here" => t.btn_live_bg(),
                                "soft" => t.btn_soft_bg(),
                                _ => t.btn_pri_bg(),
                            })
                            .when(cta_style == "here", |b| {
                                b.border_1().border_color(t.ca(t.green, 0x70))
                            })
                            .when(cta_style == "soft", |b| {
                                b.border_1().border_color(t.hairline_strong())
                            })
                            .flex()
                            .items_center()
                            .gap(px(5.))
                            .text_size(crate::theme::fsz(13.))
                            .font_weight(FontWeight::SEMIBOLD)
                            .text_color(match cta_style {
                                "here" => t.c(t.green),
                                "soft" => t.c(t.t1),
                                _ => rgb(0xFFFFFF),
                            })
                            .cursor_pointer()
                            .on_click(cx.listener(move |this, _, _, cx| {
                                cx.stop_propagation();
                                this.handle_deep_link(&href_btn, cx);
                            }))
                            .when(cta_style == "here", |b| {
                                b.child(icon("check", 14., t.c(t.green)))
                            })
                            .child(lbl),
                    )
                })
                .when_some(status_pill, |row, st| {
                    row.child(
                        div()
                            .flex_shrink_0()
                            .h(px(26.))
                            .px(px(10.))
                            .rounded_full()
                            .bg(t.c(t.s3))
                            .flex()
                            .items_center()
                            .text_size(crate::theme::fsz(12.))
                            .font_weight(FontWeight::SEMIBOLD)
                            .text_color(t.c(t.t3))
                            .child(st),
                    )
                }),
        );

    card.into_any_element()
}

pub(super) fn detect_embed_provider(url: &str) -> EmbedProvider {
    let low = url.to_ascii_lowercase();
    if low.contains("://youtube.com")
        || low.contains("://www.youtube.com")
        || low.contains("://m.youtube.com")
        || low.contains("://music.youtube.com")
        || low.contains("://youtu.be/")
    {
        EmbedProvider::YouTube
    } else if low.contains("://open.spotify.com/") {
        EmbedProvider::Spotify
    } else if low.contains("://twitch.tv/")
        || low.contains("://www.twitch.tv/")
        || low.contains("://clips.twitch.tv/")
    {
        EmbedProvider::Twitch
    } else if low.contains("://x.com/")
        || low.contains("://www.x.com/")
        || low.contains("://mobile.x.com/")
        || low.contains("://twitter.com/")
        || low.contains("://www.twitter.com/")
        || low.contains("://mobile.twitter.com/")
        || low.contains("://fxtwitter.com/")
        || low.contains("://vxtwitter.com/")
    {
        EmbedProvider::X
    } else if low.contains("://tiktok.com/")
        || low.contains("://www.tiktok.com/")
        || low.contains("://m.tiktok.com/")
        || low.contains("://vm.tiktok.com/")
        || low.contains("://vt.tiktok.com/")
    {
        EmbedProvider::TikTok
    } else if low.contains("://github.com/") {
        EmbedProvider::GitHub
    } else {
        EmbedProvider::Generic
    }
}

fn is_valid_youtube_id(id: &str) -> bool {
    id.len() == 11
        && id
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'_' || b == b'-')
}

/// Extract an 11-character YouTube video ID from `youtu.be`, `watch?v=`, `/shorts/`, `/live/`, or `/embed/`.
pub(in crate::ui) fn extract_youtube_video_id(raw: &str) -> Option<String> {
    let parsed = url::Url::parse(raw).ok()?;
    let host = parsed.host_str()?.to_ascii_lowercase();
    let host = host.strip_prefix("www.").unwrap_or(&host);
    if host == "youtu.be" {
        let seg = parsed.path_segments()?.next()?;
        return is_valid_youtube_id(seg).then(|| seg.to_string());
    }
    if !matches!(host, "youtube.com" | "m.youtube.com" | "music.youtube.com") {
        return None;
    }
    if let Some((_, v)) = parsed.query_pairs().find(|(k, _)| k == "v") {
        if is_valid_youtube_id(v.as_ref()) {
            return Some(v.into_owned());
        }
    }
    let segs: Vec<&str> = parsed
        .path_segments()
        .map(|it| it.filter(|s| !s.is_empty()).collect())
        .unwrap_or_default();
    if segs.len() >= 2 && matches!(segs[0], "shorts" | "live" | "embed") && is_valid_youtube_id(segs[1]) {
        return Some(segs[1].to_string());
    }
    None
}

/// Deterministic YouTube video thumbnail URL usable on frame 0 even before `/api/preview` finishes.
pub(in crate::ui) fn youtube_thumb_url(raw: &str) -> Option<String> {
    extract_youtube_video_id(raw).map(|id| format!("https://i.ytimg.com/vi/{id}/hqdefault.jpg"))
}

/// Extract `@handle` from an X/Twitter tweet or profile URL for instant fallback display.
pub(in crate::ui) fn extract_x_handle(raw: &str) -> Option<String> {
    let parsed = url::Url::parse(raw).ok()?;
    let host = parsed.host_str()?.to_ascii_lowercase();
    let host = host.strip_prefix("www.").unwrap_or(&host);
    if !matches!(
        host,
        "x.com" | "twitter.com" | "mobile.x.com" | "mobile.twitter.com" | "fxtwitter.com" | "vxtwitter.com"
    ) {
        return None;
    }
    let seg = parsed.path_segments()?.find(|s| !s.is_empty())?;
    let low = seg.to_ascii_lowercase();
    if matches!(
        low.as_str(),
        "home" | "explore" | "search" | "i" | "settings" | "messages" | "compose" | "login" | "intent" | "share" | "hashtag"
    ) {
        return None;
    }
    Some(format!("@{seg}"))
}

/// The link written at the start of `rest`, without the punctuation that follows it (same rules as `shared/links.ts`):
/// « [link](link) » is two links, « [title](link) » ends where its parenthesis closes, and balanced parentheses stay.
pub(super) fn link_text_at(rest: &str, in_markdown: bool) -> &str {
    let has_link = |s: &str| {
        let s = s.strip_prefix('<').unwrap_or(s);
        ["https://", "http://", "www."].iter().any(|head| s.get(..head.len()).is_some_and(|got| got.eq_ignore_ascii_case(head)))
    };
    let mut open = 0i32;
    let mut end = rest.len();
    for (i, c) in rest.char_indices() {
        match c {
            '(' => open += 1,
            ')' => open -= 1,
            _ => {}
        }
        if c.is_whitespace()
            || matches!(c, '<' | '>')
            || (in_markdown && open < 0)
            || (c == ']' && rest[i + 1..].strip_prefix('(').is_some_and(has_link))
        {
            end = i;
            break;
        }
    }
    let mut url = &rest[..end];
    loop {
        let cut = url.trim_end_matches([',', '.', ']', ';', '!', '?', '"', '\'']);
        let cut = match cut.strip_suffix(')') {
            Some(inner) if cut.matches(')').count() > cut.matches('(').count() => inner,
            _ => cut,
        };
        if cut.len() == url.len() {
            return url;
        }
        url = cut;
    }
}

/// Extract the first previewable HTTP(S) URL in a message, ignoring `<https://...>` suppressed links (v426).
pub(in crate::ui) fn extract_preview_url(text: &str) -> Option<String> {
    let mut skip_to = 0;
    for (i, _) in text.char_indices() {
        let rest = &text[i..];
        if i < skip_to || !(rest.starts_with("https://") || rest.starts_with("http://") || rest.starts_with("www.")) {
            continue;
        }
        let before = &text[..i];
        if !before.chars().next_back().is_none_or(|c| c.is_whitespace() || matches!(c, '(' | '[' | '<' | '"' | '\'')) {
            continue;
        }
        let url = link_text_at(rest, before.ends_with("]("));
        skip_to = i + url.len();
        // « [link](<link>) » turns the preview off for its title too.
        if before.ends_with('<') || text[skip_to..].starts_with("](<") {
            continue;
        }
        if !url.starts_with("www.") {
            return Some(url.to_string());
        }
        if url.len() > 6 && url[4..].contains('.') {
            return Some(format!("https://{url}"));
        }
    }
    None
}
