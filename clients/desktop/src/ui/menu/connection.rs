//! How the call holds: the delay, the losses, the codecs.

use gpui::{Div, FontWeight, Rgba, div, prelude::*, px};

use crate::{
    assets::icon,
    i18n::Words,
    theme::ThemeTokens,
    ui::RooftopApp,
};
use rooftop_core::mls::{VoiceE2eeStatus, VoiceE2eeWarning};
use super::pieces::{Card, menu_sep};

pub(super) fn connection(app: &RooftopApp, card: Card, w: Words, t: ThemeTokens) -> Card {
    let stats = app.voice_conn_stats.as_ref();
    let loss = stats.and_then(|s| s.packet_loss_pct);
    let up_kbps = stats
        .and_then(|s| s.upload_kbps)
        .or_else(|| (app.store.last_upload_kbps > 0).then_some(app.store.last_upload_kbps));
    let (verdict, colour) = verdict(app, w, t);
    let calm = t.c(t.t1);

    let rtt = figure(stats.and_then(|s| s.rtt_ms).map(|v| format!("{v} ms")));
    let jitter = figure(stats.and_then(|s| s.jitter_ms).map(|v| format!("{v:.1} ms")));
    let up = figure(up_kbps.map(|v| format!("{v} kbps")));
    let lost = figure(loss.map(|v| format!("{v:.1}%")));
    let lost_colour = if loss.is_some_and(|l| l >= 2.0) { t.c(t.amber) } else { calm };
    let pair = || div().flex().items_center().gap(px(6.));

    let video_codec = stats.and_then(|s| s.video_codec.as_deref());
    let voice_timer = app.active_voice_timer_label();
    card.child(title(verdict, colour, w, t))
        .child(
            div()
                .px(px(8.))
                .pb(px(6.))
                .flex()
                .items_center()
                .justify_between()
                .gap(px(8.))
                .child(
                    div()
                        .flex_1()
                        .min_w_0()
                        .truncate()
                        .text_size(crate::theme::fsz(11.5))
                        .text_color(t.c(t.t3))
                        .child(place(app, w)),
                )
                .when_some(voice_timer, |row, timer| {
                    row.child(
                        div()
                            .flex_shrink_0()
                            .text_size(crate::theme::fsz(11.5))
                            .font_weight(FontWeight::SEMIBOLD)
                            .text_color(t.c(t.t2))
                            .child(timer),
                    )
                }),
        )
        .child(
            div()
                .px(px(6.))
                .pb(px(6.))
                .flex()
                .flex_col()
                .gap(px(6.))
                .child(
                    pair()
                        .child(stat_cell(w.t("Latence (RTT)", "Ping (RTT)"), rtt, colour, t))
                        .child(stat_cell(w.t("Perte paquets", "Packet loss"), lost, lost_colour, t)),
                )
                .child(
                    pair()
                        .child(stat_cell("Jitter", jitter, calm, t))
                        .child(stat_cell(w.t("Débit montant", "Upload"), up, calm, t)),
                ),
        )
        .child(menu_sep(t))
        .child({
            let audio = stats.and_then(|s| s.audio_codec.as_deref()).unwrap_or("Opus");
            codec_row(w.t("Codec audio", "Audio codec"), audio, t).pt(px(6.))
        })
        .when(video_codec.is_some() || app.cam_on || app.sharing_screen, |el| {
            el.child(codec_row(w.t("Codec vidéo", "Video codec"), video_codec.unwrap_or(UNKNOWN), t))
        })
        .child(menu_sep(t))
        .child(e2ee_section(app, w, t))
}

fn e2ee_section(app: &RooftopApp, w: Words, t: ThemeTokens) -> Div {
    let e2ee = &app.voice_e2ee;
    let (badge_lbl, badge_col) = match (e2ee.status, e2ee.warning_reason) {
        (VoiceE2eeStatus::Active, _) => (w.t("E2EE · Post-quantique", "E2EE · Post-quantum"), t.c(t.green)),
        (VoiceE2eeStatus::Negotiating, _) => (w.t("Négociation…", "Negotiating…"), t.c(t.amber)),
        (VoiceE2eeStatus::Warning, Some(VoiceE2eeWarning::GhostPeer)) => (w.t("Pair non vérifié", "Unverified peer"), t.c(t.red_hi)),
        (VoiceE2eeStatus::Warning, Some(VoiceE2eeWarning::DowngradeBlocked)) => (w.t("Clés E2EE en attente", "E2EE key sync"), t.c(t.amber)),
        (VoiceE2eeStatus::Warning, Some(VoiceE2eeWarning::E2eeUnavailable)) => (w.t("E2EE indisponible", "E2EE unavailable"), t.c(t.amber)),
        (VoiceE2eeStatus::Warning, _) => (w.t("Client sans E2EE", "Non-E2EE peer"), t.c(t.amber)),
        (VoiceE2eeStatus::Off, _) => ("TLS / DTLS", t.c(t.t3)),
    };
    let mut box_div = div()
        .px(px(8.))
        .pt(px(6.))
        .pb(px(6.))
        .flex()
        .flex_col()
        .gap(px(5.))
        .child(
            div()
                .flex()
                .items_center()
                .justify_between()
                .gap(px(6.))
                .child(
                    div()
                        .flex()
                        .items_center()
                        .gap(px(5.))
                        .child(icon("shield", 12., badge_col))
                        .child(
                            div()
                                .text_size(crate::theme::fsz(11.5))
                                .font_weight(FontWeight::SEMIBOLD)
                                .text_color(t.c(t.t1))
                                .child(w.t("Chiffrement vocal", "Voice encryption")),
                        ),
                )
                .child(
                    div()
                        .px(px(6.))
                        .py(px(1.5))
                        .rounded_full()
                        .bg(t.c(t.s1))
                        .border_1()
                        .border_color(t.hairline())
                        .text_size(crate::theme::fsz(10.))
                        .font_weight(FontWeight::SEMIBOLD)
                        .text_color(badge_col)
                        .child(badge_lbl),
                ),
        );

    if !e2ee.privacy_code.is_empty() {
        let count = e2ee.verified_members.len();
        let meta = if matches!(w.lang, crate::i18n::Lang::Fr) {
            format!(
                "OpenMLS X-Wing (ML-KEM-768) · Époque {} · {} vérifié{}",
                e2ee.epoch,
                count,
                if count > 1 { "s" } else { "" }
            )
        } else {
            format!(
                "OpenMLS X-Wing (ML-KEM-768) · Epoch {} · {} verified",
                e2ee.epoch, count
            )
        };
        let parts: Vec<&str> = e2ee.privacy_code.split(' ').collect();
        let row1 = parts.iter().take(3).copied().collect::<Vec<_>>().join("   ");
        let row2 = parts.iter().skip(3).take(3).copied().collect::<Vec<_>>().join("   ");
        box_div = box_div
            .child(
                div()
                    .text_size(crate::theme::fsz(10.))
                    .text_color(t.c(t.t3))
                    .child(meta),
            )
            .child(
                div()
                    .text_size(crate::theme::fsz(10.))
                    .font_weight(FontWeight::MEDIUM)
                    .text_color(t.c(t.t2))
                    .child(w.t("Code de confidentialité vocal", "Voice privacy code")),
            )
            .child(
                div()
                    .id("ci-e2ee-code")
                    .role(gpui::Role::Status)
                    .aria_label(e2ee.privacy_code.clone())
                    .px(px(8.))
                    .py(px(6.))
                    .rounded(px(8.))
                    .bg(t.c(t.s1))
                    .border_1()
                    .border_color(t.hairline())
                    .flex()
                    .flex_col()
                    .items_center()
                    .gap(px(2.))
                    .font(crate::theme::rooftop_mono_font(gpui::FontWeight::NORMAL))
                    .text_size(crate::theme::fsz(11.5))
                    .font_weight(FontWeight::SEMIBOLD)
                    .text_color(t.c(t.t1))
                    .child(row1)
                    .child(row2),
            );
    }

    if e2ee.status == VoiceE2eeStatus::Warning {
        let warn_msg = if e2ee.warning_reason == Some(VoiceE2eeWarning::GhostPeer) {
            if matches!(w.lang, crate::i18n::Lang::Fr) {
                format!(
                    "{} participant(s) média absent(s) de l'arbre cryptographique MLS.",
                    e2ee.unverified_peers.len()
                )
            } else {
                format!(
                    "{} media participant(s) missing from the MLS cryptographic tree.",
                    e2ee.unverified_peers.len()
                )
            }
        } else if e2ee.warning_reason == Some(VoiceE2eeWarning::DowngradeBlocked) {
            w.t(
                "Chiffrement actif maintenu ; resynchronisation des clés E2EE en cours…",
                "Active encryption held; resyncing E2EE keys…",
            )
            .to_string()
        } else if e2ee.warning_reason == Some(VoiceE2eeWarning::E2eeUnavailable) {
            w.t(
                "Le chiffrement vocal E2EE n'est pas disponible sur cet appareil. Dans un salon chiffré, l'audio sera bloqué.",
                "Voice E2EE is unavailable on this device. Audio in encrypted rooms will be blocked.",
            )
            .to_string()
        } else {
            w.t(
                "Un participant sans E2EE (client ancien ou navigateur non compatible) est dans le salon. Le chiffrement actif reste verrouillé (son audio est bloqué).",
                "A participant without E2EE (older client or unsupported browser) joined this room. Active encryption stays locked (their audio is blocked).",
            )
            .to_string()
        };
        box_div = box_div.child(
            div()
                .px(px(7.))
                .py(px(5.))
                .rounded(px(7.))
                .bg(t.c(t.s1))
                .border_1()
                .border_color(badge_col)
                .text_size(crate::theme::fsz(10.5))
                .text_color(badge_col)
                .child(warn_msg),
        );
    }

    box_div
}

const UNKNOWN: &str = "\u{2014}";

fn figure(known: Option<String>) -> String {
    known.unwrap_or_else(|| UNKNOWN.to_string())
}

/// How the call holds, in one word and its colour.
fn verdict(app: &RooftopApp, w: Words, t: ThemeTokens) -> (&'static str, Rgba) {
    let reconnecting = app.media_reconnecting_since.is_some()
        || app.livekit_channel.is_none()
        || (!app.active_voice_is_home
            && app.voice_space.is_none()
            && !matches!(app.conn_status, crate::net::ConnStatus::Online));
    let stats = app.voice_conn_stats.as_ref();
    let loss = stats.and_then(|s| s.packet_loss_pct).unwrap_or(0.0);
    let rtt = stats.and_then(|s| s.rtt_ms).unwrap_or(0);
    if reconnecting {
        (w.t("Reconnexion…", "Reconnecting…"), t.c(t.amber))
    } else if loss >= 5.0 || rtt >= 220 {
        (w.t("Instable", "Poor"), t.c(t.red_hi))
    } else if loss >= 1.5 || rtt >= 110 {
        (w.t("Moyenne", "Fair"), t.c(t.amber))
    } else if rtt >= 55 {
        (w.t("Bonne", "Good"), t.c(t.green))
    } else {
        (w.t("Excellente", "Excellent"), t.c(t.green))
    }
}

/// The room one is in, and the server that holds it.
fn place(app: &RooftopApp, w: Words) -> String {
    let room = app
        .active_voice_label()
        .unwrap_or_else(|| w.t("Salon vocal", "Voice channel").to_string());
    let server = if app.active_voice_is_home {
        w.t("Appel privé", "Direct call")
    } else {
        let info = match app.voice_space.as_ref() {
            Some(vs) => vs.info.as_ref(),
            None => app.server_info.as_ref(),
        };
        info.map(|s| s.name.as_str()).filter(|s| !s.is_empty()).unwrap_or("Rooftop")
    };
    format!("{room} · {server}")
}

fn title(verdict: &'static str, colour: Rgba, w: Words, t: ThemeTokens) -> Div {
    div()
        .px(px(8.))
        .pt(px(6.))
        .pb(px(4.))
        .flex()
        .items_center()
        .justify_between()
        .gap_2()
        .child(
            div()
                .flex()
                .items_center()
                .gap(px(6.))
                .min_w_0()
                .child(icon("audio-lines", 13., colour))
                .child(
                    div()
                        .text_size(crate::theme::fsz(12.5))
                        .font_weight(FontWeight::SEMIBOLD)
                        .text_color(t.c(t.t1))
                        .child(w.t("Infos de connexion", "Connection info")),
                ),
        )
        .child(
            div()
                .px(px(6.))
                .py(px(2.))
                .rounded_full()
                .bg(t.c(t.s1))
                .border_1()
                .border_color(t.hairline())
                .text_size(crate::theme::fsz(10.5))
                .font_weight(FontWeight::SEMIBOLD)
                .text_color(colour)
                .child(verdict),
        )
}

fn codec_row(label: &'static str, codec: &str, t: ThemeTokens) -> Div {
    div()
        .px(px(8.))
        .pb(px(6.))
        .flex()
        .items_center()
        .justify_between()
        .gap_2()
        .child(div().text_size(crate::theme::fsz(11.5)).text_color(t.c(t.t3)).child(label))
        .child(
            div()
                .px(px(6.))
                .py(px(1.5))
                .rounded(px(5.))
                .bg(t.c(t.s1))
                .border_1()
                .border_color(t.hairline())
                .text_size(crate::theme::fsz(11.))
                .font_weight(FontWeight::SEMIBOLD)
                .text_color(t.c(t.t1))
                .child(codec.to_string()),
        )
}

/// One figure under its name.
fn stat_cell(label: &str, value: String, val_col: Rgba, t: ThemeTokens) -> Div {
    div()
        .flex_1()
        .min_w_0()
        .p(px(7.))
        .rounded(px(8.))
        .bg(t.c(t.s1))
        .border_1()
        .border_color(t.hairline())
        .flex()
        .flex_col()
        .gap(px(2.))
        .child(
            div()
                .text_size(crate::theme::fsz(10.5))
                .text_color(t.c(t.t3))
                .child(label.to_string()),
        )
        .child(
            div()
                .text_size(crate::theme::fsz(12.5))
                .font_weight(FontWeight::SEMIBOLD)
                .text_color(val_col)
                .child(value),
        )
}
