//! The server's card at the top of its column (banner, logo, sentence, numbers, site, rules) and its
//! rules on arrival: 1:1 with the web (`shared/server-card.ts`, `src/app/spaces/server-card.ts`).
//! Each part shows only when the server has it; the rules are read once, again when they change.

use std::sync::Arc;

use gpui::{AnyElement, AnimationExt, Context, FontWeight, ObjectFit, SharedString, div, img, prelude::*, px, rgb};

use crate::{
    assets::{brand_svg, icon},
    i18n::Words,
    theme::ThemeTokens,
    ui::{
        ModalKind, RooftopApp, motion,
        sidebar::{space_initial_of, space_tint_of},
    },
};
use crate::ui::pieces::modal::modal_card;

/// A site as its link reads, in two parts: its host whole (in punycode when it is not plain letters, so a
/// look-alike shows as what it is, without `www.`), then what follows it, which may be cut. Nothing when
/// it is not a site the server would keep (`siteParts` in `shared/server-card.ts`).
pub fn site_parts(site: &str) -> Option<(String, String, String)> {
    let href = clean_site(site).filter(|s| !s.is_empty())?;
    let url = url::Url::parse(&href).ok()?;
    let host = url.host_str()?;
    let host = match url.port() {
        Some(port) => format!("{host}:{port}"),
        None => host.to_string(),
    };
    let host = if host.as_bytes().get(..4).is_some_and(|p| p.eq_ignore_ascii_case(b"www.")) { host[4..].to_string() } else { host };
    let mut rest = url.path().to_string();
    if let Some(q) = url.query() {
        rest.push('?');
        rest.push_str(q);
    }
    if let Some(f) = url.fragment() {
        rest.push('#');
        rest.push_str(f);
    }
    let rest = rest.trim_end_matches('/').to_string();
    Some((href, host, rest))
}

/// What a set of rules is told apart by (FNV-1a, 32 bits, over the rules joined by new lines): the web counts the same.
pub fn rules_stamp(rules: &[String]) -> String {
    let mut hash: u32 = 0x811c_9dc5;
    for byte in rules.join("\n").bytes() {
        hash ^= u32::from(byte);
        hash = hash.wrapping_mul(0x0100_0193);
    }
    format!("{hash:08x}")
}

/// Whether someone arriving is shown the rules: the server wrote some, they did not read these ones, they did not write them.
pub fn rules_due(rules: &[String], read: &str, runs_it: bool) -> bool {
    !runs_it && !rules.is_empty() && read != rules_stamp(rules)
}

/// The longest address a server links as its site (`SITE_MAX`).
const SITE_MAX: usize = 200;
/// The longest rule, in UTF-16 units as the server counts it (`RULE_MAX`), and how many.
const RULE_MAX: usize = 200;
const RULES_MAX: usize = 10;

/// A site as the server keeps it (`cleanSite` in `shared/protocol/text.ts`, the reference): `https://` and a
/// host only (added when left out), nobody's name before an `@`, in canonical form (punycode host, a
/// final dot dropped). `Some("")` is none, `None` is not an address.
pub fn clean_site(raw: &str) -> Option<String> {
    let typed = raw.trim();
    if typed.is_empty() {
        return Some(String::new());
    }
    if typed.chars().any(char::is_whitespace) {
        return None;
    }
    let scheme_end = typed.find(':').filter(|&i| {
        i > 0
            && typed[..i].chars().enumerate().all(|(n, c)| if n == 0 { c.is_ascii_alphabetic() } else { c.is_ascii_alphanumeric() || "+.-".contains(c) })
    });
    let https = typed.get(..8).is_some_and(|p| p.eq_ignore_ascii_case("https://"));
    if let Some(i) = scheme_end {
        let after = &typed[i + 1..];
        // A scheme of its own must be https://; `https:example.org`, `javascript:` or `mailto:` are not a site.
        if after.starts_with("//") && !https {
            return None;
        }
        if !after.starts_with("//") && !after.starts_with(|c: char| c.is_ascii_digit()) {
            return None;
        }
    }
    let full = if https { typed.to_string() } else { format!("https://{typed}") };
    let mut url = url::Url::parse(&full).ok()?;
    if url.scheme() != "https" || !url.username().is_empty() || url.password().is_some() {
        return None;
    }
    let host = url.host_str()?;
    let host = host.strip_suffix('.').unwrap_or(host).to_string();
    let plain = host.split('.').count() >= 2
        && host.split('.').all(|label| !label.is_empty() && label.chars().all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || c == '-'));
    if !plain {
        return None;
    }
    url.set_host(Some(&host)).ok()?;
    let href = url.to_string();
    (href.encode_utf16().count() <= SITE_MAX).then_some(href)
}

/// `text` in at most `max` UTF-16 units, cut between two characters as one sees them (`cutText`).
fn cut_text(text: &str, max: usize) -> String {
    let mut out = String::new();
    let mut used = 0;
    for piece in unicode_segmentation::UnicodeSegmentation::graphemes(text, true) {
        let size = piece.encode_utf16().count();
        if used + size > max {
            break;
        }
        used += size;
        out.push_str(piece);
    }
    out
}

/// Rules as the server keeps them (`cleanRules`): one line each, empty ones dropped, ten at most.
pub fn clean_rules(text: &str) -> Vec<String> {
    text.lines()
        .map(|line| cut_text(&line.split_whitespace().collect::<Vec<_>>().join(" "), RULE_MAX).trim_end().to_string())
        .filter(|line| !line.is_empty())
        .take(RULES_MAX)
        .collect()
}

/// The card's numbers (online, members, in voice): the server counts them and says them again when they move.
pub fn card_numbers(info: Option<&crate::protocol::ServerInfo>) -> (u32, u32, u32) {
    info.map_or((0, 0, 0), |i| (i.online.unwrap_or(0), i.members.unwrap_or(0), i.voice.unwrap_or(0)))
}

/// Where the rules read on a server are kept: that server and whoever is signed in there (`rulesReadKey`).
fn rules_key(url: &str, me: Option<&str>) -> String {
    format!("{}|{}", url.trim().trim_end_matches('/').to_ascii_lowercase(), me.unwrap_or(""))
}

impl RooftopApp {
    fn server_rules(&self) -> Vec<String> {
        self.server_info.as_ref().and_then(|i| i.rules.clone()).unwrap_or_default()
    }

    /// On arrival, and when the server's rules change: shown once to whoever has not read these ones.
    pub(in crate::ui) fn show_server_rules_if_due(&mut self) {
        // An event of the server kept for a call elsewhere is not this one: its rules neither open nor close here.
        if self.in_parked_voice_event {
            return;
        }
        if let Some(ModalKind::ServerRules { server_url }) = &self.active_modal {
            if !crate::store::same_server_url(server_url, &self.active_server_url) {
                self.active_modal = None;
            }
        }
        if self.active_modal.is_some() {
            return;
        }
        let read = self.store.rules_read.get(&rules_key(&self.active_server_url, self.me.as_deref())).cloned().unwrap_or_default();
        if rules_due(&self.server_rules(), &read, self.is_self_admin()) {
            self.open_server_rules();
        }
    }

    pub(in crate::ui) fn open_server_rules(&mut self) {
        if self.server_rules().is_empty() {
            return;
        }
        self.active_modal = Some(ModalKind::ServerRules { server_url: self.active_server_url.clone() });
        self.modal_open_seq = self.modal_open_seq.wrapping_add(1);
    }

    /// « J'ai lu, j'entre »: these rules are not shown again until they change.
    pub(in crate::ui) fn accept_server_rules(&mut self, cx: &mut Context<Self>) {
        let stamp = rules_stamp(&self.server_rules());
        self.store.rules_read.insert(rules_key(&self.active_server_url, self.me.as_deref()), stamp);
        self.store.save();
        self.active_modal = None;
        cx.notify();
    }

    /// The server banner's resolved file URL when the active server declares a banner.
    /// Falls back to the home `SpaceEntry` / custom-server bookmark ONLY before `Welcome` (`server_info.is_none()`).
    pub(in crate::ui) fn server_banner_url(&self) -> Option<(String, String)> {
        let raw_id = if let Some(info) = self.server_info.as_ref() {
            info.banner.as_deref()
        } else {
            self.current_space_slug().and_then(|slug| {
                self.spaces
                    .iter()
                    .find(|s| s.slug == slug)
                    .and_then(|s| s.banner.as_deref())
                    .or_else(|| {
                        self.store
                            .custom_servers
                            .iter()
                            .find(|cs| cs.slug() == slug)
                            .and_then(|cs| cs.banner.as_deref())
                    })
            })
        };
        let id = raw_id
            .map(str::trim)
            .filter(|s| !s.is_empty() && s.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_'))?;
        Some((id.to_string(), self.server_file_url(id)))
    }

    /// The banner across the top of the card, once it is loaded.
    pub(in crate::ui) fn resolve_server_banner(&self) -> Option<Arc<gpui::RenderImage>> {
        let (_, url) = self.server_banner_url()?;
        self.remote_picture(url, false)
    }
}

/// The server's logo, `size` px: its picture, else its letter on its colours.
pub(in crate::ui) fn logo(app: &RooftopApp, size: f32, radius: f32) -> gpui::Div {
    let name = app.server_info.as_ref().map(|i| i.name.clone()).unwrap_or_default();
    let icon_id = app.server_info.as_ref().and_then(|i| i.icon.clone());
    let picture = app
        .current_space_slug()
        .and_then(|slug| app.resolve_space_icon(&slug, icon_id.as_deref()));
    let (from, to) = space_tint_of(&name);
    // Rooftop's own server wears its mark, as in the rail.
    let is_hub = app.current_space_slug().as_deref() == Some("hub");
    let tile = div()
        .flex_shrink_0()
        .w(px(size))
        .h(px(size))
        .rounded(px(radius))
        .overflow_hidden()
        .flex()
        .items_center()
        .justify_center();
    match picture {
        Some(im) => tile.child(img(im).size_full().object_fit(ObjectFit::Cover)),
        None if is_hub => tile
            .bg(gpui::linear_gradient(
                135.,
                gpui::linear_color_stop(rgb(0x7665FF), 0.0), // design-ok: Rooftop's mark, as in the rail
                gpui::linear_color_stop(rgb(0x4435CC), 1.0), // design-ok: Rooftop's mark, as in the rail
            ))
            .child(brand_svg("rooftop-r-glyph", size * 0.85, size * 0.85)),
        None => tile
            .bg(gpui::linear_gradient(
                145.,
                gpui::linear_color_stop(rgb(from), 0.0),
                gpui::linear_color_stop(rgb(to), 1.0),
            ))
            .text_size(crate::theme::fsz(size * 0.45))
            .font_weight(FontWeight::BOLD)
            .text_color(rgb(0xFFFFFF))
            .child(space_initial_of(&name)),
    }
}

/// The banner, strictly reserving `h` px from frame 0 while loading so the left column never shifts
/// when the image arrives. Returns `None` when the server has no banner, its URL is not fetchable,
/// or a previous fetch failed (staying collapsed across retries until a background fetch succeeds).
pub(in crate::ui) fn banner(app: &RooftopApp, h: f32, t: ThemeTokens, win_active: bool) -> Option<AnyElement> {
    let (id, url) = app.server_banner_url()?;
    if !rooftop_core::media_url::is_safe_remote_media_url(&url) {
        return None;
    }
    if let Some(im) = app.remote_picture(url.clone(), false) {
        let should_reveal = {
            let mut loading = app.banner_loading_urls.borrow_mut();
            let mut started = app.banner_reveal_started.borrow_mut();
            if loading.remove(&url) {
                if started.len() >= 64 {
                    started.clear();
                }
                started.insert(url.clone(), std::time::Instant::now());
            }
            started
                .get(&url)
                .is_some_and(|at| at.elapsed() < std::time::Duration::from_millis(180))
        };
        let el = div()
            .id(SharedString::from(format!("server-card-banner-{id}")))
            .flex_shrink_0()
            .w_full()
            .h(px(h))
            .overflow_hidden()
            .bg(t.c(t.s2))
            .child(img(im).size_full().object_fit(ObjectFit::Cover));
        return Some(if win_active && should_reveal {
            el.with_animation(
                SharedString::from(format!("srv-banner-reveal-{id}")),
                motion::anim_view_fade(),
                |box_el, p| box_el.opacity(0.35 + 0.65 * p),
            )
            .into_any_element()
        } else {
            el.into_any_element()
        });
    }
    if app.images.has_failed_before(&url) {
        return None;
    }
    {
        let mut loading = app.banner_loading_urls.borrow_mut();
        if loading.len() >= 64 && !loading.contains(&url) {
            loading.clear();
        }
        loading.insert(url);
    }
    let skel = div()
        .id(SharedString::from(format!("server-card-banner-loading-{id}")))
        .flex_shrink_0()
        .w_full()
        .h(px(h))
        .overflow_hidden()
        .bg(t.c(t.s2))
        .border_b_1()
        .border_color(t.hairline());
    Some(if win_active {
        skel.with_animation(
            SharedString::from(format!("srv-banner-pulse-{id}")),
            motion::anim_live_pulse(),
            |box_el, p| box_el.opacity(motion::pulse_wave(p, 0.56, 0.94)),
        )
        .into_any_element()
    } else {
        skel.opacity(0.75).into_any_element()
    })
}

/// Under the name: the sentence, the numbers, then the site and the rules when the server has them.
pub(in crate::ui) fn body(app: &RooftopApp, t: ThemeTokens, w: Words, cx: &mut Context<RooftopApp>) -> AnyElement {
    let info = app.server_info.as_ref();
    let about = info.and_then(|i| i.about.clone()).filter(|s| !s.trim().is_empty());
    let site = info.and_then(|i| i.site.as_deref()).and_then(site_parts);
    let has_rules = info.and_then(|i| i.rules.as_ref()).is_some_and(|r| !r.is_empty());
    let (online, members, voice) = card_numbers(info);
    // The label's first part shows whole (a site's host is never cut), what follows may end in dots.
    let link = |id: &'static str, ico: &'static str, label: String, rest: String| {
        div()
            .id(id)
            .role(gpui::Role::Link)
            .aria_label(format!("{label}{rest}"))
            .min_w_0()
            .max_w_full()
            .flex()
            .flex_wrap()
            .items_center()
            .gap(px(5.))
            .cursor_pointer()
            .text_size(crate::theme::fsz(12.))
            .font_weight(FontWeight::SEMIBOLD)
            .text_color(t.c(t.accent_soft))
            .hover(|s| s.underline())
            .child(icon(ico, 13., t.c(t.accent_soft)))
            .child(div().min_w_0().child(label))
            .when(!rest.is_empty(), |el| el.child(div().min_w_0().truncate().child(rest)))
    };
    div()
        .id("server-card-body")
        .role(gpui::Role::Group)
        .aria_label(info.map(|i| i.name.clone()).unwrap_or_default())
        .flex_shrink_0()
        .px(px(14.))
        .pt(px(10.))
        .pb(px(12.))
        .border_b_1()
        .border_color(t.hairline())
        .flex()
        .flex_col()
        .gap(px(6.))
        .when_some(about, |el, about| {
            el.child(div().text_size(crate::theme::fsz(12.5)).line_height(crate::theme::fsz(17.5)).text_color(t.c(t.t2)).child(super::discover::directory_description(&about, t)))
        })
        .child(
            div()
                .flex()
                .flex_wrap()
                .items_center()
                .gap_x(px(12.))
                .gap_y(px(4.))
                .text_size(crate::theme::fsz(11.5))
                .text_color(t.c(t.t3))
                .child(
                    div()
                        .flex()
                        .items_center()
                        .gap(px(5.))
                        .child(div().w(px(7.)).h(px(7.)).rounded_full().bg(t.c(t.green)))
                        .child(format!("{online} {}", w.t("en ligne", "online"))),
                )
                .child(format!("{members} {}", if members == 1 { w.t("membre", "member") } else { w.t("membres", "members") }))
                .child(format!("{voice} {}", w.t("en vocal", "in voice"))),
        )
        .when(site.is_some() || has_rules, |el| {
            el.child(
                div()
                    .flex()
                    .flex_wrap()
                    .items_center()
                    .gap_x(px(14.))
                    .gap_y(px(4.))
                    .when_some(site, |row, (href, host, rest)| {
                        let open = href.clone();
                        row.child(
                            link("server-card-site", "globe", host, rest)
                                .on_mouse_down(gpui::MouseButton::Left, |_, _, cx| cx.stop_propagation())
                                .on_click(move |_, _, cx| {
                                    cx.stop_propagation();
                                    crate::os_shell::open_external(&open);
                                }),
                        )
                    })
                    .when(has_rules, |row| {
                        row.child(
                            link("server-card-rules", "shield", w.t("Règles", "Rules").to_string(), String::new())
                                .on_mouse_down(gpui::MouseButton::Left, |_, _, cx| cx.stop_propagation())
                                .on_click(cx.listener(|this, _, _, cx| {
                                    cx.stop_propagation();
                                    this.open_server_rules();
                                    cx.notify();
                                })),
                        )
                    }),
            )
        })
        .into_any_element()
}

/// The rules, with one button: « J'ai lu, j'entre ».
pub(in crate::ui) fn render_rules(app: &RooftopApp, max_w: f32, max_h: f32, t: ThemeTokens, cx: &mut Context<RooftopApp>) -> AnyElement {
    let w = Words::new(app.store.lang);
    let name = app.server_info.as_ref().map(|i| i.name.clone()).unwrap_or_default();
    let rules = app.server_rules();
    let mut list = div().flex().flex_col();
    for (i, rule) in rules.into_iter().enumerate() {
        list = list.child(
            div()
                .flex()
                .items_start()
                .gap_3()
                .py(px(10.))
                .border_t_1()
                .border_color(t.hairline())
                .child(
                    div()
                        .flex_shrink_0()
                        .w(px(22.))
                        .h(px(22.))
                        .rounded_full()
                        .bg(t.c(t.s2))
                        .flex()
                        .items_center()
                        .justify_center()
                        .text_size(crate::theme::fsz(11.))
                        .font_weight(FontWeight::SEMIBOLD)
                        .text_color(t.c(t.t2))
                        .child(format!("{}", i + 1)),
                )
                .child(
                    div()
                        .flex_1()
                        .min_w_0()
                        .text_size(crate::theme::fsz(13.))
                        .font_weight(FontWeight::SEMIBOLD)
                        .text_color(t.c(t.t1))
                        .child(rule),
                ),
        );
    }
    // The window fits the window it is in (`max_h`): its words scroll, its button stays under them.
    modal_card(440., max_w, t)
        .id("server-rules")
        .max_h(px(max_h))
        .child(
            div()
                .id("server-rules-scroll")
                .flex_1()
                .min_h_0()
                .overflow_y_scroll()
                .flex()
                .flex_col()
                .children(banner(app, 110., t, app.last_window_focused))
                .child(
                    div()
                        .p_5()
                        .flex()
                        .flex_col()
                        .gap_3()
                        .child(logo(app, 48., 13.))
                        .child(
                            div()
                                .text_size(crate::theme::fsz(20.))
                                .font_weight(FontWeight::BOLD)
                                .text_color(t.c(t.t1))
                                .child(format!("{} {name}", w.t("Bienvenue sur", "Welcome to"))),
                        )
                        .child(list),
                ),
        )
        .child(
            div()
                .flex_shrink_0()
                .px_5()
                .pt_3()
                .pb_5()
                .border_t_1()
                .border_color(t.hairline())
                .child(
                    div()
                        .id("server-rules-enter")
                        .role(gpui::Role::Button)
                        .aria_label(w.t("J'ai lu, j'entre", "I've read them, let me in"))
                        .h(px(40.))
                        .rounded(px(10.))
                        .bg(t.btn_pri_bg())
                        .hover(|s| s.bg(t.btn_pri_hover_bg()))
                        .flex()
                        .items_center()
                        .justify_center()
                        .cursor_pointer()
                        .text_size(crate::theme::fsz(13.))
                        .font_weight(FontWeight::SEMIBOLD)
                        .text_color(rgb(0xFFFFFF))
                        .on_click(cx.listener(|this, _, _, cx| this.accept_server_rules(cx)))
                        .child(w.t("J'ai lu, j'entre", "I've read them, let me in")),
                ),
        )
        .into_any_element()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_site_reads_as_its_host_whole_in_punycode_when_not_plain_letters() {
        let parts = |site: &str| site_parts(site).map(|(_, host, rest)| (host, rest));
        assert_eq!(parts("https://rooftop.gg"), Some(("rooftop.gg".into(), String::new())));
        assert_eq!(parts("https://www.Rooftop.gg/guilde/"), Some(("rooftop.gg".into(), "/guilde".into())));
        assert_eq!(parts("https://café.fr"), Some(("xn--caf-dma.fr".into(), String::new())));
        // A look-alike host shows as what it is (the web says the same: shared/server-card.test.ts).
        assert_eq!(parts("https://аpple.com/"), Some(("xn--pple-43d.com".into(), String::new())));
        assert_eq!(parts("https://paypal.com@evil.example"), None);
        assert_eq!(parts("javascript:alert(1)"), None);
    }

    #[test]
    fn the_rules_are_shown_once_again_when_they_change_never_to_whoever_wrote_them() {
        let rules = vec!["Respecte les gens".to_string(), "Pas de pub".to_string()];
        // The web counts the same (shared/server-card.test.ts).
        assert_eq!(rules_stamp(&rules), "8e3082cf");
        assert!(!rules_due(&[], "", false));
        assert!(rules_due(&rules, "", false));
        assert!(!rules_due(&rules, &rules_stamp(&rules), false));
        let changed = vec!["Respecte les gens".to_string(), "Pas de pub".to_string(), "Le vocal".to_string()];
        assert!(rules_due(&changed, &rules_stamp(&rules), false));
        assert!(!rules_due(&rules, "", true));
        assert_ne!(rules_stamp(&["a b".into(), "c".into()]), rules_stamp(&["a".into(), "b c".into()]));
    }

    #[test]
    fn a_site_and_rules_are_kept_as_the_server_keeps_them() {
        // The same cases as `cleanSite` on the web (shared/server-card.test.ts): the server is the reference.
        assert_eq!(clean_site("").as_deref(), Some(""));
        assert_eq!(clean_site("rooftop.gg").as_deref(), Some("https://rooftop.gg/"));
        assert_eq!(clean_site(" HTTPS://Rooftop.GG./guilde ").as_deref(), Some("https://rooftop.gg/guilde"));
        assert_eq!(clean_site("rooftop.gg:8443/x").as_deref(), Some("https://rooftop.gg:8443/x"));
        assert_eq!(clean_site("café.fr").as_deref(), Some("https://xn--caf-dma.fr/"));
        for bad in [
            "http://rooftop.gg", "https:example.org", "javascript:alert(1)", "mailto:a@b.fr", "https://user@rooftop.gg",
            "paypal.com@evil.example", "https://user:pw@rooftop.gg", "localhost", "pas une adresse", "https://.gg",
            "https://a..gg", "ftp://rooftop.gg", "rooftop.gg..",
        ] {
            assert_eq!(clean_site(bad), None, "{bad}");
        }
        assert_eq!(
            clean_rules("  Respecte   les gens \n\nPas de pub\n"),
            vec!["Respecte les gens".to_string(), "Pas de pub".to_string()]
        );
        assert_eq!(clean_rules(&"r\n".repeat(12)).len(), 10);
        // Cut between two characters as one sees them, never through an emoji.
        let family = "👨‍👩‍👧";
        assert_eq!(clean_rules(&format!("{}{family}", "a".repeat(198))), vec!["a".repeat(198)]);
    }

    #[test]
    fn rules_read_are_kept_for_a_server_and_whoever_is_signed_in_there() {
        assert_eq!(rules_key("https://Squad.rooftop.gg/", Some("m-lea")), "https://squad.rooftop.gg|m-lea");
        assert_ne!(rules_key("https://squad.rooftop.gg", Some("m-lea")), rules_key("https://squad.rooftop.gg", Some("m-ben")));
    }
}
