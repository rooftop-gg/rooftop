//! scheduled server events modal:
//! - List / empty state with "Create event" in header and event cards (Interested toggle, Share,... menu)
//! - 3-step creation/edit wizard: 1. Location -> 2. Event info -> 3. Review preview
//! - Final Share + Personal Calendar screen (Copy invite link + instant Google Calendar, Outlook, Apple/.ics, optional webcal://)

use chrono::{DateTime, Datelike, Local, NaiveDate, NaiveDateTime, NaiveTime, TimeZone, Timelike, Utc};
use gpui::{Context, FontWeight, SharedString, Window, div, prelude::*, px};

use crate::{
    assets::{brand_svg, icon},
    i18n::Words,
    protocol::{
        ClientMessage, EventRecurrence, ServerEvent, percent_encode_query, webcal_url,
    },
    theme::{ThemeTokens, fsz, rooftop_emoji_font},
    ui::{
        ModalKind, RooftopApp,
        pieces::{
            button::{Kind, icon_button, on_fill, sign_button, text_button},
            modal::{choice_chip, labelled_field, modal_box},
        },
        sidebar::hub_gradient,
    },
};

fn ev_emoji(glyph: &'static str, size: f32) -> impl IntoElement {
    div().font(rooftop_emoji_font()).text_size(fsz(size)).child(glyph)
}

fn rooftop_r_badge(size: f32, radius: f32) -> impl IntoElement {
    div()
        .w(px(size))
        .h(px(size))
        .rounded(px(radius)) // design-ok: scaled Rooftop monogram badge
        .bg(hub_gradient())
        .flex()
        .items_center()
        .justify_center()
        .flex_shrink_0()
        .child(brand_svg("rooftop-r-glyph", size * 0.72, size * 0.72))
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub enum EventsModalView {
    #[default]
    List,
    Step1,
    Step2,
    Step3,
    Share,
}

#[derive(Debug, Clone)]
pub struct EventsModalState {
    pub view: EventsModalView,
    pub editing_id: Option<String>,
    pub share_event: Option<ServerEvent>,
    pub pending_match: Option<(String, u64)>,
    pub location_kind: Option<String>,
    pub channel_id: Option<String>,
    pub recurrence_freq: String,
    pub error: Option<String>,
    pub open_picker: Option<&'static str>,
    pub cal_year: i32,
    pub cal_month: u32,
}

impl Default for EventsModalState {
    fn default() -> Self {
        let today = Local::now().date_naive();
        Self {
            view: EventsModalView::List,
            editing_id: None,
            share_event: None,
            pending_match: None,
            location_kind: None,
            channel_id: None,
            recurrence_freq: "none".to_string(),
            error: None,
            open_picker: None,
            cal_year: today.year(),
            cal_month: today.month(),
        }
    }
}

fn month_label(month: u32, w: Words) -> &'static str {
    match month {
        1 => w.t("Janvier", "January"),
        2 => w.t("Février", "February"),
        3 => w.t("Mars", "March"),
        4 => w.t("Avril", "April"),
        5 => w.t("Mai", "May"),
        6 => w.t("Juin", "June"),
        7 => w.t("Juillet", "July"),
        8 => w.t("Août", "August"),
        9 => w.t("Septembre", "September"),
        10 => w.t("Octobre", "October"),
        11 => w.t("Novembre", "November"),
        _ => w.t("Décembre", "December"),
    }
}

fn short_month_label(month: u32, w: Words) -> &'static str {
    match month {
        1 => w.t("janv.", "Jan"),
        2 => w.t("févr.", "Feb"),
        3 => w.t("mars", "Mar"),
        4 => w.t("avr.", "Apr"),
        5 => w.t("mai", "May"),
        6 => w.t("juin", "Jun"),
        7 => w.t("juil.", "Jul"),
        8 => w.t("août", "Aug"),
        9 => w.t("sept.", "Sep"),
        10 => w.t("oct.", "Oct"),
        11 => w.t("nov.", "Nov"),
        _ => w.t("déc.", "Dec"),
    }
}

fn days_in_month(year: i32, month: u32) -> u32 {
    let (ny, nm) = if month == 12 { (year + 1, 1) } else { (year, month + 1) };
    NaiveDate::from_ymd_opt(ny, nm, 1)
        .and_then(|d| d.pred_opt())
        .map(|d| d.day())
        .unwrap_or(30)
}

fn is_off_quarter_hour(hm: &str) -> bool {
    NaiveTime::parse_from_str(hm.trim(), "%H:%M").is_ok_and(|t| t.minute() % 15 != 0)
}

fn is_past_calendar_day(year: i32, month: u32, day: u32, today: NaiveDate) -> bool {
    NaiveDate::from_ymd_opt(year, month, day).is_some_and(|d| d < today)
}

fn format_date_pill(ymd: &str, w: Words) -> String {
    if let Ok(d) = NaiveDate::parse_from_str(ymd.trim(), "%Y-%m-%d") {
        format!("{} {} {}", d.day(), short_month_label(d.month(), w), d.year())
    } else {
        ymd.to_string()
    }
}

fn format_discord_when(start_ms: u64, w: Words) -> String {
    let Some(s_utc) = DateTime::<Utc>::from_timestamp_millis(start_ms as i64) else {
        return String::new();
    };
    let s_loc = s_utc.with_timezone(&Local);
    let today = Local::now().date_naive();
    let target = s_loc.date_naive();
    let time = s_loc.format("%H:%M").to_string();
    if target == today {
        format!("{} {time}", w.t("Aujourd'hui à", "Today at"))
    } else if target == today + chrono::Duration::days(1) {
        format!("{} {time}", w.t("Demain à", "Tomorrow at"))
    } else {
        let date = s_loc.format("%d/%m/%Y").to_string();
        format!("{date} · {time}")
    }
}

fn format_ics_utc(ms: u64) -> String {
    DateTime::<Utc>::from_timestamp_millis(ms as i64)
        .map(|d| d.format("%Y%m%dT%H%M%SZ").to_string())
        .unwrap_or_default()
}

fn format_iso_utc(ms: u64) -> String {
    DateTime::<Utc>::from_timestamp_millis(ms as i64)
        .map(|d| d.format("%Y-%m-%dT%H:%M:%SZ").to_string())
        .unwrap_or_default()
}

fn escape_ics(raw: &str) -> String {
    raw.replace('\\', "\\\\")
        .replace(';', "\\;")
        .replace(',', "\\,")
        .replace("\r\n", "\\n")
        .replace('\n', "\\n")
}

fn recurrence_word(freq: &str, w: Words) -> Option<&'static str> {
    match freq {
        "daily" => Some(w.t("Tous les jours", "Every day")),
        "weekly" => Some(w.t("Toutes les semaines", "Every week")),
        "biweekly" => Some(w.t("Toutes les 2 semaines", "Every 2 weeks")),
        "monthly" => Some(w.t("Tous les mois", "Every month")),
        _ => None,
    }
}

fn rrule_for(rec: &EventRecurrence) -> Option<String> {
    let mut parts: Vec<String> = match rec.freq.as_str() {
        "daily" => vec!["FREQ=DAILY".into()],
        "weekly" => vec!["FREQ=WEEKLY".into()],
        "biweekly" => vec!["FREQ=WEEKLY".into(), "INTERVAL=2".into()],
        "monthly" => vec!["FREQ=MONTHLY".into()],
        _ => return None,
    };
    if let Some(until) = rec.until {
        parts.push(format!("UNTIL={}", format_ics_utc(until)));
    } else if let Some(count) = rec.count.filter(|&c| c > 0) {
        parts.push(format!("COUNT={count}"));
    }
    Some(parts.join(";"))
}

impl RooftopApp {
    pub fn can_manage_events(&self) -> bool {
        if let Some(c) = self.server_caps.as_ref() {
            if c.manage_events || c.manage_server || c.view_audit_log {
                return true;
            }
        }
        self.me
            .as_deref()
            .and_then(|id| self.members.get(id))
            .is_some_and(|m| crate::roles::leads(None, Some(m)))
    }

    pub fn open_events_modal(&mut self, cx: &mut Context<Self>) {
        self.events_ui.view = EventsModalView::List;
        self.events_ui.error = None;
        self.active_modal = Some(ModalKind::Events);
        self.modal_open_seq = self.modal_open_seq.wrapping_add(1);
        self.send_server_raw(ClientMessage::Events);
        cx.notify();
    }

    fn start_create_event_wizard(&mut self, cx: &mut Context<Self>) {
        let now = Local::now() + chrono::Duration::hours(1);
        let date_str = now.format("%Y-%m-%d").to_string();
        let time_str = now.format("%H:00").to_string();
        let first_voice = self.channels.iter().find(|c| c.kind == "voice").map(|c| c.id.clone());
        self.events_ui.editing_id = None;
        self.events_ui.location_kind = None;
        self.events_ui.channel_id = first_voice;
        self.events_ui.recurrence_freq = "none".into();
        self.events_ui.error = None;
        self.events_ui.open_picker = None;
        self.events_ui.cal_year = now.date_naive().year();
        self.events_ui.cal_month = now.date_naive().month();
        self.event_title_input.update(cx, |s, cx| s.emplace("", cx));
        self.event_desc_input.update(cx, |s, cx| s.emplace("", cx));
        self.event_date_input.update(cx, |s, cx| s.emplace(&date_str, cx));
        self.event_time_input.update(cx, |s, cx| s.emplace(&time_str, cx));
        self.event_location_input.update(cx, |s, cx| s.emplace("", cx));
        self.events_ui.view = EventsModalView::Step1;
    }

    pub(in crate::ui) fn start_edit_event_wizard(&mut self, ev: &ServerEvent, cx: &mut Context<Self>) {
        let loc_dt = DateTime::<Utc>::from_timestamp_millis(ev.start_at as i64)
            .map(|d| d.with_timezone(&Local))
            .unwrap_or_else(Local::now);
        let date_str = loc_dt.format("%Y-%m-%d").to_string();
        let time_str = loc_dt.format("%H:%M").to_string();
        self.events_ui.editing_id = Some(ev.id.clone());
        self.events_ui.location_kind = Some(ev.location_kind.clone());
        self.events_ui.channel_id = ev
            .channel_id
            .clone()
            .or_else(|| self.channels.iter().find(|c| c.kind == "voice").map(|c| c.id.clone()));
        self.events_ui.recurrence_freq = ev
            .recurrence
            .as_ref()
            .map(|r| r.freq.clone())
            .unwrap_or_else(|| "none".into());
        self.events_ui.error = None;
        self.events_ui.open_picker = None;
        self.events_ui.cal_year = loc_dt.date_naive().year();
        self.events_ui.cal_month = loc_dt.date_naive().month();
        let title = ev.title.clone();
        let desc = ev.description.clone();
        let loc = ev.location.clone().unwrap_or_default();
        self.event_title_input.update(cx, |s, cx| s.emplace(&title, cx));
        self.event_desc_input.update(cx, |s, cx| s.emplace(&desc, cx));
        self.event_date_input.update(cx, |s, cx| s.emplace(&date_str, cx));
        self.event_time_input.update(cx, |s, cx| s.emplace(&time_str, cx));
        self.event_location_input.update(cx, |s, cx| s.emplace(&loc, cx));
        self.events_ui.view = EventsModalView::Step1;
    }

    fn open_event_share_view(&mut self, ev: ServerEvent) {
        self.events_ui.share_event = Some(ev);
        self.events_ui.view = EventsModalView::Share;
        let has_cal = self
            .events_calendar_urls
            .as_ref()
            .is_some_and(|(srv, _, _)| crate::store::same_server_url(srv, &self.active_server_url));
        if !has_cal {
            self.send_server_raw(ClientMessage::EventCalendarToken { rotate: false });
        }
    }

    fn parse_draft_times(&self, cx: &Context<Self>) -> Result<(u64, u64), &'static str> {
        let w = Words::new(self.store.lang);
        let date_raw = self.event_date_input.read(cx).as_str().trim().to_string();
        let time_raw = self.event_time_input.read(cx).as_str().trim().to_string();
        let date = NaiveDate::parse_from_str(&date_raw, "%Y-%m-%d")
            .map_err(|_| w.t("Format de date attendu : AAAA-MM-JJ.", "Expected date format: YYYY-MM-DD."))?;
        let time = NaiveTime::parse_from_str(&time_raw, "%H:%M")
            .map_err(|_| w.t("Format d'heure attendu : HH:MM.", "Expected time format: HH:MM."))?;
        let naive = NaiveDateTime::new(date, time);
        let local_dt = Local
            .from_local_datetime(&naive)
            .earliest()
            .ok_or_else(|| w.t("Date ou heure invalide.", "Invalid date or time."))?;
        let start_at = local_dt.timestamp_millis().max(0) as u64;
        Ok((start_at, start_at + 60 * 60_000))
    }

    fn draft_event_preview(&self, cx: &Context<Self>) -> ServerEvent {
        let (start_at, end_at) = self.parse_draft_times(cx).unwrap_or_else(|_| {
            let s = (Utc::now().timestamp_millis().max(0) as u64) + 3_600_000;
            (s, s + 3_600_000)
        });
        let kind = self.events_ui.location_kind.clone().unwrap_or_else(|| "voice".into());
        let title = self.event_title_input.read(cx).as_str().trim().to_string();
        let desc = self.event_desc_input.read(cx).as_str().trim().to_string();
        let loc = self.event_location_input.read(cx).as_str().trim().to_string();
        ServerEvent {
            id: self.events_ui.editing_id.clone().unwrap_or_else(|| "preview".into()),
            title,
            description: desc,
            start_at,
            end_at,
            location_kind: kind.clone(),
            channel_id: if kind == "voice" { self.events_ui.channel_id.clone() } else { None },
            location: if kind == "external" && !loc.is_empty() { Some(loc) } else { None },
            recurrence: if self.events_ui.recurrence_freq != "none" {
                Some(EventRecurrence {
                    freq: self.events_ui.recurrence_freq.clone(),
                    until: None,
                    count: None,
                    cancelled_dates: Vec::new(),
                })
            } else {
                None
            },
            status: "scheduled".into(),
            created_by: self.me.clone().unwrap_or_default(),
            created_at: 0,
            invited_member_ids: Vec::new(),
            invited_role_ids: Vec::new(),
            rsvps: Vec::new(),
            next_start_at: Some(start_at),
            next_end_at: Some(end_at),
        }
    }

    pub fn event_share_url(&self, event_id: &str) -> String {
        let base = self.active_server_url.trim_end_matches('/');
        let hash = match self.server_invite.as_deref().filter(|s| !s.is_empty()) {
            Some(inv) => format!("#i={inv}&e={event_id}"),
            None => format!("#e={event_id}"),
        };
        if let Some(slug) = crate::store::space_slug(&self.http.front_url, base) {
            format!("https://rooftop.gg/i/{slug}{hash}")
        } else {
            format!("{base}/join{hash}")
        }
    }

    fn event_location_label(&self, ev: &ServerEvent) -> String {
        let place_name = self.server_info.as_ref().map(|i| i.name.as_str()).unwrap_or("Rooftop");
        if ev.location_kind == "voice" {
            ev.channel_id
                .as_deref()
                .and_then(|cid| self.channels.iter().find(|c| c.id == cid))
                .map(|c| format!("{place_name} · {}", c.name))
                .unwrap_or_else(|| place_name.to_string())
        } else {
            ev.location.clone().unwrap_or_else(|| place_name.to_string())
        }
    }

    fn google_calendar_event_url(&self, ev: &ServerEvent) -> String {
        let start = format_ics_utc(ev.effective_start());
        let end = format_ics_utc(ev.effective_end());
        let loc = self.event_location_label(ev);
        let share = self.event_share_url(&ev.id);
        let details = if ev.description.trim().is_empty() {
            share
        } else {
            format!("{}\n\n{share}", ev.description.trim())
        };
        let mut url = format!(
            "https://calendar.google.com/calendar/render?action=TEMPLATE&text={}&dates={start}/{end}&details={}&location={}",
            percent_encode_query(&ev.title),
            percent_encode_query(&details),
            percent_encode_query(&loc),
        );
        if let Some(rrule) = ev.recurrence.as_ref().and_then(rrule_for) {
            url.push_str("&recur=");
            url.push_str(&percent_encode_query(&format!("RRULE:{rrule}")));
        }
        url
    }

    fn outlook_calendar_event_url(&self, ev: &ServerEvent) -> String {
        let start = format_iso_utc(ev.effective_start());
        let end = format_iso_utc(ev.effective_end());
        let loc = self.event_location_label(ev);
        let share = self.event_share_url(&ev.id);
        let body = if ev.description.trim().is_empty() {
            share
        } else {
            format!("{}\n\n{share}", ev.description.trim())
        };
        format!(
            "https://outlook.live.com/calendar/0/action/compose?path=%2Fcalendar%2Faction%2Fcompose&rru=addevent&subject={}&startdt={}&enddt={}&body={}&location={}",
            percent_encode_query(&ev.title),
            percent_encode_query(&start),
            percent_encode_query(&end),
            percent_encode_query(&body),
            percent_encode_query(&loc),
        )
    }

    fn open_event_ics_locally(&self, ev: &ServerEvent) {
        let now_ics = format_ics_utc(Utc::now().timestamp_millis().max(0) as u64);
        let start = format_ics_utc(ev.effective_start());
        let end = format_ics_utc(ev.effective_end());
        let loc = self.event_location_label(ev);
        let share = self.event_share_url(&ev.id);
        let desc = if ev.description.trim().is_empty() {
            share.clone()
        } else {
            format!("{}\n\n{share}", ev.description.trim())
        };
        let mut lines = vec![
            "BEGIN:VCALENDAR".to_string(),
            "VERSION:2.0".to_string(),
            "PRODID:-//Rooftop//Server Events//EN".to_string(),
            "BEGIN:VEVENT".to_string(),
            format!("UID:rooftop-event-{}@rooftop.gg", ev.id),
            format!("DTSTAMP:{now_ics}"),
            format!("DTSTART:{start}"),
            format!("DTEND:{end}"),
            format!("SUMMARY:{}", escape_ics(&ev.title)),
            format!("DESCRIPTION:{}", escape_ics(&desc)),
            format!("LOCATION:{}", escape_ics(&loc)),
            format!("URL:{share}"),
        ];
        if let Some(rrule) = ev.recurrence.as_ref().and_then(rrule_for) {
            lines.push(format!("RRULE:{rrule}"));
        }
        lines.extend([
            "BEGIN:VALARM".to_string(),
            "ACTION:DISPLAY".to_string(),
            "TRIGGER:-PT15M".to_string(),
            format!("DESCRIPTION:{}", escape_ics(&ev.title)),
            "END:VALARM".to_string(),
            "END:VEVENT".to_string(),
            "END:VCALENDAR".to_string(),
        ]);
        let content = format!("{}\r\n", lines.join("\r\n"));
        let path = std::env::temp_dir().join(format!("rooftop-event-{}.ics", ev.id));
        if std::fs::write(&path, content).is_ok() {
            let _ = open::that(&path);
        }
    }

    pub fn submit_event_wizard(&mut self, cx: &mut Context<Self>) {
        let w = Words::new(self.store.lang);
        let (start_at, end_at) = match self.parse_draft_times(cx) {
            Ok(t) => t,
            Err(err) => {
                self.events_ui.error = Some(err.into());
                self.events_ui.view = EventsModalView::Step2;
                cx.notify();
                return;
            }
        };
        let title = self.event_title_input.read(cx).as_str().trim().to_string();
        if title.is_empty() {
            self.events_ui.error = Some(w.t("Ajoute un sujet pour ton événement.", "Please enter a topic for your event.").into());
            self.events_ui.view = EventsModalView::Step2;
            cx.notify();
            return;
        }
        let desc = self.event_desc_input.read(cx).as_str().trim().to_string();
        let kind = self.events_ui.location_kind.clone().unwrap_or_else(|| "voice".into());
        let channel_id = if kind == "voice" { self.events_ui.channel_id.clone() } else { None };
        let location = if kind == "external" {
            Some(self.event_location_input.read(cx).as_str().trim().to_string())
        } else {
            None
        };
        let recurrence = if self.events_ui.recurrence_freq != "none" {
            Some(EventRecurrence {
                freq: self.events_ui.recurrence_freq.clone(),
                until: None,
                count: None,
                cancelled_dates: Vec::new(),
            })
        } else {
            None
        };
        if let Some(edit_id) = self.events_ui.editing_id.clone() {
            self.send_server_raw(ClientMessage::EventUpdate {
                id: edit_id,
                title: Some(title),
                description: Some(desc),
                start_at: Some(start_at),
                end_at: Some(end_at),
                location_kind: Some(kind),
                channel_id,
                location,
                recurrence: Some(recurrence),
                invited_member_ids: None,
                invited_role_ids: None,
                status: None,
                cancel_occurrence_at: None,
            });
            self.push_toast(w.t("Événement mis à jour.", "Event updated."));
            self.events_ui.editing_id = None;
            self.events_ui.view = EventsModalView::List;
            cx.notify();
            return;
        }
        let preview = self.draft_event_preview(cx);
        self.send_server_raw(ClientMessage::EventCreate {
            title: title.clone(),
            description: if desc.is_empty() { None } else { Some(desc) },
            start_at,
            end_at: Some(end_at),
            location_kind: kind,
            channel_id,
            location,
            recurrence,
            invited_member_ids: None,
            invited_role_ids: None,
            share_channel_id: None,
        });
        self.events_ui.pending_match = Some((title, start_at));
        self.open_event_share_view(preview);
        cx.notify();
    }
}

pub(super) fn render_events_modal(
    app: &mut RooftopApp,
    max_w: f32,
    vp_h: f32,
    t: ThemeTokens,
    window: &mut Window,
    cx: &mut Context<RooftopApp>,
) -> impl IntoElement {
    let w = Words::new(app.store.lang);
    let max_body_h = (vp_h - 140.0).max(260.0);
    match app.events_ui.view {
        EventsModalView::List => render_list_modal(app, max_w, max_body_h, w, t, cx).into_any_element(),
        EventsModalView::Step1 => render_step1_modal(app, max_w, max_body_h, w, t, window, cx).into_any_element(),
        EventsModalView::Step2 => render_step2_modal(app, max_w, max_body_h, w, t, window, cx).into_any_element(),
        EventsModalView::Step3 => render_step3_modal(app, max_w, max_body_h, w, t, cx).into_any_element(),
        EventsModalView::Share => render_share_modal(app, max_w, w, t, cx).into_any_element(),
    }
}

fn render_progress_steps(active: u8, w: Words, t: ThemeTokens) -> impl IntoElement {
    let items = [
        (1u8, w.t("Emplacement", "Location")),
        (2, w.t("Infos de l'événement", "Event info")),
        (3, w.t("Vérification", "Review")),
    ];
    div()
        .w_full()
        .flex()
        .gap_2()
        .children(items.into_iter().map(|(idx, lbl)| {
            let is_active = idx == active;
            let bar_col = if is_active {
                t.c(t.accent)
            } else {
                t.c(t.s3)
            };
            div()
                .flex_1()
                .flex()
                .flex_col()
                .gap(px(5.))
                .child(div().h(px(4.)).rounded_full().bg(bar_col))
                .child(
                    div()
                        .text_size(fsz(11.5))
                        .font_weight(if is_active { FontWeight::SEMIBOLD } else { FontWeight::NORMAL })
                        .text_color(if is_active { t.c(t.accent_soft) } else { t.c(t.t3) })
                        .child(lbl),
                )
        }))
}

fn render_event_card(
    app: &mut RooftopApp,
    ev: &ServerEvent,
    interactive: bool,
    can_manage: bool,
    w: Words,
    t: ThemeTokens,
    cx: &mut Context<RooftopApp>,
) -> impl IntoElement {
    let eid = ev.id.clone();
    let is_live = ev.status == "live";
    let my_id = app.me.clone().unwrap_or_default();
    let is_interested = ev
        .rsvps
        .iter()
        .any(|r| r.member_id == my_id && (r.status == "interested" || r.status == "going"));
    let count = ev
        .rsvps
        .iter()
        .filter(|r| r.status == "interested" || r.status == "going")
        .count();
    let when_str = if is_live {
        w.t("En cours maintenant", "Happening now").to_string()
    } else {
        format_discord_when(ev.effective_start(), w)
    };

    let mut top_left = div()
        .flex()
        .items_center()
        .gap_2()
        .flex_wrap()
        .child(ev_emoji(if is_live { "🔴" } else { "📅" }, 14.))
        .child(
            div()
                .text_size(fsz(13.))
                .font_weight(FontWeight::SEMIBOLD)
                .text_color(t.c(t.t1))
                .child(when_str),
        );
    if let Some(rec_lbl) = ev.recurrence.as_ref().and_then(|r| recurrence_word(&r.freq, w)) {
        top_left = top_left.child(
            div()
                .px_2()
                .py(px(2.))
                .rounded_full()
                .bg(t.c(t.s3))
                .text_size(fsz(11.))
                .text_color(t.c(t.t2))
                .child(rec_lbl),
        );
    }
    let count_pill = div()
        .px_2()
        .py(px(2.))
        .rounded_full()
        .bg(t.c(t.s1))
        .flex()
        .items_center()
        .gap_1()
        .child(icon("users", 12., t.c(t.t3)))
        .child(
            div()
                .text_size(fsz(12.))
                .font_weight(FontWeight::SEMIBOLD)
                .text_color(t.c(t.t2))
                .child(count.to_string()),
        );

    let mut card = div()
        .p_3()
        .rounded(px(12.))
        .bg(t.c(t.s2))
        .border_1()
        .border_color(if is_live { t.c(t.green) } else { t.hairline() })
        .flex()
        .flex_col()
        .gap_2()
        .child(
            div()
                .flex()
                .items_center()
                .justify_between()
                .gap_2()
                .child(top_left)
                .child(count_pill),
        )
        .child(
            div()
                .text_size(fsz(16.))
                .font_weight(FontWeight::BOLD)
                .text_color(t.c(t.t1))
                .child(ev.title.clone()),
        );

    if !ev.description.is_empty() {
        card = card.child(
            div()
                .text_size(fsz(13.))
                .text_color(t.c(t.t2))
                .child(ev.description.clone()),
        );
    }

    let voice_ch = ev
        .channel_id
        .as_deref()
        .and_then(|cid| app.channels.iter().find(|c| c.id == cid))
        .map(|c| (c.id.clone(), c.name.clone()));
    let loc_label = voice_ch
        .as_ref()
        .map(|(_, n)| n.clone())
        .or_else(|| ev.location.clone())
        .unwrap_or_else(|| w.t("Salon vocal", "Voice channel").to_string());

    let loc_el: gpui::AnyElement = if let (Some((cid, cname)), true) = (voice_ch, interactive) {
        sign_button(
            SharedString::from(format!("ev-join-{eid}")),
            Kind::Quiet,
            rooftop_r_badge(18., 5.),
            cname,
            t,
        )
        .gap(px(6.))
        .on_click(cx.listener(move |this, _, _, cx| {
            this.close_active_modal(cx);
            this.request_join_voice(&cid);
            cx.notify();
        }))
        .into_any_element()
    } else {
        let mark: gpui::AnyElement = if ev.location_kind == "voice" {
            rooftop_r_badge(18., 5.).into_any_element()
        } else {
            ev_emoji("📍", 14.).into_any_element()
        };
        div()
            .flex()
            .items_center()
            .gap_2()
            .child(mark)
            .child(div().text_size(fsz(13.)).text_color(t.c(t.t2)).child(loc_label))
            .into_any_element()
    };

    let mut foot = div()
        .pt_2()
        .border_t_1()
        .border_color(t.hairline())
        .flex()
        .items_center()
        .justify_between()
        .gap_2()
        .flex_wrap()
        .child(loc_el);

    if interactive {
        let mut acts = div().flex().items_center().gap_2();
        if can_manage {
            let eid_m = eid.clone();
            acts = acts.child(
                icon_button(SharedString::from(format!("ev-more-{eid}")), 28., icon("more", 14., t.c(t.t2)), t.c(t.s3))
                    .on_click(cx.listener(move |this, ev: &gpui::ClickEvent, _, cx| {
                        this.open_menu_at(
                            format!("ev-more-{eid_m}"),
                            crate::ui::menu::MenuKind::Event(eid_m.clone()),
                            ev.position(),
                            false,
                        );
                        cx.notify();
                    })),
            );
        }
        let ev_share = ev.clone();
        acts = acts.child(
            sign_button(
                SharedString::from(format!("ev-share-{eid}")),
                Kind::Soft,
                icon("external-link", 13., t.c(t.t2)),
                w.t("Partager", "Share"),
                t,
            )
            .gap(px(6.))
            .on_click(cx.listener(move |this, _, _, cx| {
                this.open_event_share_view(ev_share.clone());
                cx.notify();
            })),
        );
        let eid_int = eid.clone();
        let next_status = if is_interested { "none" } else { "interested" };
        let mut int_btn = sign_button(
            SharedString::from(format!("ev-int-{eid}")),
            if is_interested { Kind::Flat } else { Kind::Soft },
            icon(
                if is_interested { "check" } else { "bell" },
                13.,
                if is_interested { t.c(t.s0) } else { t.c(t.t2) },
            ),
            w.t("Intéressé(e)", "Interested"),
            t,
        )
        .gap(px(6.))
        .on_click(cx.listener(move |this, _, _, cx| {
            this.send_server_raw(ClientMessage::EventRsvp {
                id: eid_int.clone(),
                status: next_status.into(),
            });
            cx.notify();
        }));
        if is_interested {
            int_btn = int_btn
                .bg(t.c(t.green))
                .text_color(t.c(t.s0))
                .hover(move |s| s.opacity(0.92));
        }
        acts = acts.child(int_btn);
        foot = foot.child(acts);
    }

    card.child(foot)
}

fn render_list_modal(
    app: &mut RooftopApp,
    max_w: f32,
    max_body_h: f32,
    w: Words,
    t: ThemeTokens,
    cx: &mut Context<RooftopApp>,
) -> impl IntoElement {
    let can_manage = app.can_manage_events();
    let upcoming: Vec<ServerEvent> = app
        .server_events
        .iter()
        .filter(|e| e.is_upcoming_or_live())
        .cloned()
        .collect();
    let heading = match upcoming.len() {
        0 => w.t("Événements", "Events").to_string(),
        1 => w.t("1 événement", "1 event").to_string(),
        n => format!("{n} {}", w.t("événements", "events")),
    };

    let mut head_left = div()
        .flex()
        .items_center()
        .gap_3()
        .child(ev_emoji("📅", 16.))
        .child(
            div()
                .text_size(fsz(16.))
                .font_weight(FontWeight::BOLD)
                .text_color(t.c(t.t1))
                .child(heading),
        );
    if can_manage {
        head_left = head_left
            .child(div().w(px(1.)).h(px(18.)).bg(t.hairline_strong()))
            .child(
                text_button("ev-create-btn", Kind::Primary, w.t("Créer un événement", "Create event"), t)
                    .on_click(cx.listener(|this, _, _, cx| {
                        this.start_create_event_wizard(cx);
                        cx.notify();
                    })),
            );
    }
    let header = div()
        .flex()
        .items_center()
        .justify_between()
        .gap_2()
        .child(head_left)
        .child(
            icon_button("ev-close", 28., icon("x", 14., t.c(t.t2)), t.c(t.s2))
                .on_click(cx.listener(|this, _, _, cx| this.close_active_modal(cx))),
        );

    let body: gpui::AnyElement = if upcoming.is_empty() {
        div()
            .py_6()
            .px_4()
            .flex()
            .flex_col()
            .items_center()
            .gap_2()
            .child(
                div()
                    .text_size(fsz(18.))
                    .font_weight(FontWeight::BOLD)
                    .text_color(t.c(t.t1))
                    .child(w.t("Aucun événement à venir.", "No upcoming events.")),
            )
            .child(
                div()
                    .text_size(fsz(13.))
                    .text_color(t.c(t.t3))
                    .child(w.t(
                        "Programme un événement pour n’importe quelle activité prévue sur ton serveur.",
                        "Schedule an event for any planned activity on your server.",
                    )),
            )
            .into_any_element()
    } else {
        let mut list = div().flex().flex_col().gap_2();
        for ev in &upcoming {
            list = list.child(render_event_card(app, ev, true, can_manage, w, t, cx));
        }
        list.into_any_element()
    };

    modal_box(560.0, max_w, t).child(header).child(
        div()
            .id("ev-scroll")
            .max_h(px(max_body_h))
            .overflow_y_scroll()
            .flex()
            .flex_col()
            .gap_2()
            .child(body),
    )
}

fn render_step1_modal(
    app: &mut RooftopApp,
    max_w: f32,
    max_body_h: f32,
    w: Words,
    t: ThemeTokens,
    window: &mut Window,
    cx: &mut Context<RooftopApp>,
) -> impl IntoElement {
    let voice_selected = app.events_ui.location_kind.as_deref() == Some("voice");
    let ext_selected = app.events_ui.location_kind.as_deref() == Some("external");
    let voice_chans: Vec<(String, String)> = app
        .channels
        .iter()
        .filter(|c| c.kind == "voice")
        .map(|c| (c.id.clone(), c.name.clone()))
        .collect();

    let radio_card = |id: &'static str, selected: bool, mark: gpui::AnyElement, title: &'static str, sub: &'static str| {
        div()
            .id(id)
            .role(gpui::Role::Button)
            .aria_label(title)
            .p_3()
            .rounded(px(10.))
            .bg(t.c(t.s2))
            .border_1()
            .border_color(if selected { t.c(t.accent) } else { t.hairline() })
            .hover(move |s| s.bg(t.c(t.s3)))
            .flex()
            .items_start()
            .gap_3()
            .cursor_pointer()
            .child(
                div()
                    .w(px(18.))
                    .h(px(18.))
                    .mt(px(2.))
                    .rounded_full()
                    .border_2()
                    .border_color(if selected { t.c(t.accent) } else { t.c(t.t3) })
                    .flex()
                    .items_center()
                    .justify_center()
                    .when(selected, |el| el.child(div().w(px(8.)).h(px(8.)).rounded_full().bg(t.c(t.accent)))),
            )
            .child(
                div()
                    .flex_1()
                    .flex()
                    .flex_col()
                    .gap(px(3.))
                    .child(
                        div()
                            .flex()
                            .items_center()
                            .gap_2()
                            .child(mark)
                            .child(
                                div()
                                    .text_size(fsz(14.))
                                    .font_weight(FontWeight::SEMIBOLD)
                                    .text_color(t.c(t.t1))
                                    .child(title),
                            ),
                    )
                    .child(div().text_size(fsz(12.5)).text_color(t.c(t.t3)).child(sub)),
            )
    };

    let mut body = div()
        .id("ev-step1-scroll")
        .max_h(px(max_body_h))
        .overflow_y_scroll()
        .flex()
        .flex_col()
        .gap_3()
        .child(render_progress_steps(1, w, t))
        .child(
            div()
                .flex()
                .flex_col()
                .gap(px(3.))
                .child(
                    div()
                        .text_size(fsz(18.))
                        .font_weight(FontWeight::BOLD)
                        .text_color(t.c(t.t1))
                        .child(w.t("Où se trouve ton événement ?", "Where is your event?")),
                )
                .child(
                    div()
                        .text_size(fsz(13.))
                        .text_color(t.c(t.t3))
                        .child(w.t("Ainsi, personne ne se perd en chemin.", "So no one gets lost on the way.")),
                ),
        )
        .child(
            radio_card(
                "ev-loc-voice",
                voice_selected,
                rooftop_r_badge(18., 5.).into_any_element(),
                w.t("Salon vocal", "Voice channel"),
                w.t(
                    "Rejoins tes ami(e)s en vocal, vidéo, partage d'écran et Go Live.",
                    "Hang out with voice, video, screen sharing, and Go Live.",
                ),
            )
            .on_click(cx.listener(|this, _, _, cx| {
                this.events_ui.location_kind = Some("voice".into());
                if this.events_ui.channel_id.is_none() {
                    this.events_ui.channel_id = this.channels.iter().find(|c| c.kind == "voice").map(|c| c.id.clone());
                }
                cx.notify();
            })),
        )
        .child(
            radio_card(
                "ev-loc-ext",
                ext_selected,
                ev_emoji("📍", 15.).into_any_element(),
                w.t("Ailleurs", "Somewhere else"),
                w.t("Salon textuel, lien externe ou en personne.", "Text channel, external link, or in person."),
            )
            .on_click(cx.listener(|this, _, _, cx| {
                this.events_ui.location_kind = Some("external".into());
                cx.notify();
            })),
        );

    if voice_selected {
        body = body.child(
            div()
                .flex()
                .flex_col()
                .gap_2()
                .child(
                    div()
                        .text_size(fsz(12.5))
                        .font_weight(FontWeight::SEMIBOLD)
                        .text_color(t.c(t.t1))
                        .child(w.t("Choisis un salon vocal", "Select a channel")),
                )
                .child(
                    div()
                        .flex()
                        .items_center()
                        .gap_2()
                        .flex_wrap()
                        .children(voice_chans.into_iter().map(|(cid, cname)| {
                            let on = app.events_ui.channel_id.as_deref() == Some(cid.as_str());
                            let id_c = cid.clone();
                            sign_button(
                                SharedString::from(format!("ev-vch-{cid}")),
                                if on { Kind::Primary } else { Kind::Soft },
                                rooftop_r_badge(16., 4.),
                                cname,
                                t,
                            )
                            .gap(px(6.))
                            .on_click(cx.listener(move |this, _, _, cx| {
                                this.events_ui.channel_id = Some(id_c.clone());
                                cx.notify();
                            }))
                        })),
                ),
        );
    } else if ext_selected {
        body = body.child(labelled_field(
            "ev-ext-loc",
            w.t("Indique un lieu", "Enter a location"),
            w.t("Ajoute un lieu, un lien ou autre chose.", "Add a location, link, or something."),
            &app.event_location_input,
            t,
            window,
            cx,
        ));
    }

    let can_next = (voice_selected && app.events_ui.channel_id.is_some())
        || (ext_selected && !app.event_location_input.read(cx).as_str().trim().is_empty());

    let foot = div()
        .pt_2()
        .border_t_1()
        .border_color(t.hairline())
        .flex()
        .justify_end()
        .gap_2()
        .child(
            text_button("ev-s1-cancel", Kind::Soft, w.t("Annuler", "Cancel"), t)
                .on_click(cx.listener(|this, _, _, cx| {
                    this.events_ui.view = EventsModalView::List;
                    this.events_ui.editing_id = None;
                    cx.notify();
                })),
        )
        .child(
            text_button("ev-s1-next", if can_next { Kind::Primary } else { Kind::Soft }, w.t("Suivant", "Next"), t)
                .on_click(cx.listener(move |this, _, _, cx| {
                    if !can_next {
                        return;
                    }
                    this.events_ui.error = None;
                    this.events_ui.view = EventsModalView::Step2;
                    cx.notify();
                })),
        );

    modal_box(460.0, max_w, t).child(body).child(foot)
}

fn render_step2_modal(
    app: &mut RooftopApp,
    max_w: f32,
    max_body_h: f32,
    w: Words,
    t: ThemeTokens,
    window: &mut Window,
    cx: &mut Context<RooftopApp>,
) -> impl IntoElement {
    let freqs = [
        ("none", w.t("Ne recommence pas", "Does not repeat")),
        ("daily", w.t("Tous les jours", "Every day")),
        ("weekly", w.t("Toutes les semaines", "Every week")),
        ("biweekly", w.t("Toutes les 2 semaines", "Every 2 weeks")),
        ("monthly", w.t("Tous les mois", "Every month")),
    ];

    let mut body = div()
        .id("ev-step2-scroll")
        .max_h(px(max_body_h))
        .overflow_y_scroll()
        .flex()
        .flex_col()
        .gap_3()
        .child(render_progress_steps(2, w, t))
        .child(
            div()
                .flex()
                .flex_col()
                .gap(px(3.))
                .child(
                    div()
                        .text_size(fsz(18.))
                        .font_weight(FontWeight::BOLD)
                        .text_color(t.c(t.t1))
                        .child(w.t("C'est quoi, ton événement ?", "What's your event about?")),
                )
                .child(
                    div()
                        .text_size(fsz(13.))
                        .text_color(t.c(t.t3))
                        .child(w.t("Décris en détail ton événement.", "Fill out the details of your event.")),
                ),
        );

    if let Some(err) = app.events_ui.error.clone() {
        body = body.child(
            div()
                .p_2()
                .rounded(px(8.))
                .bg(t.c(t.s2))
                .text_size(fsz(12.5))
                .text_color(t.c(t.red_hi))
                .child(err),
        );
    }

    let cur_date = app.event_date_input.read(cx).as_str().trim().to_string();
    let cur_time = app.event_time_input.read(cx).as_str().trim().to_string();
    let date_open = app.events_ui.open_picker == Some("date");
    let time_open = app.events_ui.open_picker == Some("time");

    body = body
        .child(labelled_field(
            "ev-title",
            w.t("Sujet de l'événement *", "Event topic *"),
            w.t("En quoi consiste ton événement ?", "What's your event?"),
            &app.event_title_input,
            t,
            window,
            cx,
        ))
        .child(
            div()
                .flex()
                .gap_2()
                .child(
                    div()
                        .flex_1()
                        .flex()
                        .flex_col()
                        .gap(px(5.))
                        .child(
                            div()
                                .text_size(fsz(12.5))
                                .font_weight(FontWeight::SEMIBOLD)
                                .text_color(t.c(t.t1))
                                .child(w.t("Date de début *", "Start date *")),
                        )
                        .child(
                            div() // piece-ok: clickable date field trigger
                                .id("ev-date-btn")
                                .role(gpui::Role::Button)
                                .aria_label(w.t("Date de début *", "Start date *"))
                                .px_3()
                                .py(px(8.))
                                .rounded(px(8.))
                                .bg(t.c(t.s0))
                                .border_1()
                                .border_color(if date_open { t.c(t.accent) } else { t.hairline_strong() })
                                .hover(move |s| s.bg(t.c(t.s2)))
                                .flex()
                                .items_center()
                                .justify_between()
                                .gap_2()
                                .cursor_pointer()
                                .on_click(cx.listener(|this, _, _, cx| {
                                    if this.events_ui.open_picker == Some("date") {
                                        this.events_ui.open_picker = None;
                                    } else {
                                        let raw = this.event_date_input.read(cx).as_str().trim().to_string();
                                        if let Ok(d) = NaiveDate::parse_from_str(&raw, "%Y-%m-%d") {
                                            this.events_ui.cal_year = d.year();
                                            this.events_ui.cal_month = d.month();
                                        }
                                        this.events_ui.open_picker = Some("date");
                                    }
                                    cx.notify();
                                }))
                                .child(
                                    div()
                                        .text_size(fsz(13.))
                                        .text_color(t.c(t.t1))
                                        .child(format_date_pill(&cur_date, w)),
                                )
                                .child(icon("calendar", 14., t.c(t.t2))),
                        ),
                )
                .child(
                    div()
                        .flex_1()
                        .flex()
                        .flex_col()
                        .gap(px(5.))
                        .child(
                            div()
                                .text_size(fsz(12.5))
                                .font_weight(FontWeight::SEMIBOLD)
                                .text_color(t.c(t.t1))
                                .child(w.t("Heure de début *", "Start time *")),
                        )
                        .child(
                            div() // piece-ok: clickable time field trigger
                                .id("ev-time-btn")
                                .role(gpui::Role::Button)
                                .aria_label(w.t("Heure de début *", "Start time *"))
                                .px_3()
                                .py(px(8.))
                                .rounded(px(8.))
                                .bg(t.c(t.s0))
                                .border_1()
                                .border_color(if time_open { t.c(t.accent) } else { t.hairline_strong() })
                                .hover(move |s| s.bg(t.c(t.s2)))
                                .flex()
                                .items_center()
                                .justify_between()
                                .gap_2()
                                .cursor_pointer()
                                .on_click(cx.listener(|this, _, _, cx| {
                                    this.events_ui.open_picker = if this.events_ui.open_picker == Some("time") {
                                        None
                                    } else {
                                        Some("time")
                                    };
                                    cx.notify();
                                }))
                                .child(
                                    div()
                                        .text_size(fsz(13.))
                                        .text_color(t.c(t.t1))
                                        .child(if cur_time.is_empty() { "21:00".to_string() } else { cur_time.clone() }),
                                )
                                .child(icon("chevron-down", 14., t.c(t.t2))),
                        ),
                ),
        );

    if date_open {
        let yr = app.events_ui.cal_year;
        let mo = app.events_ui.cal_month;
        let today = Local::now().date_naive();
        let selected = NaiveDate::parse_from_str(&cur_date, "%Y-%m-%d").ok();
        let first_dow = NaiveDate::from_ymd_opt(yr, mo, 1)
            .map(|d| d.weekday().num_days_from_monday())
            .unwrap_or(0);
        let total_days = days_in_month(yr, mo);
        let wk_labels = [
            w.t("Lun", "Mon"),
            w.t("Mar", "Tue"),
            w.t("Mer", "Wed"),
            w.t("Jeu", "Thu"),
            w.t("Ven", "Fri"),
            w.t("Sam", "Sat"),
            w.t("Dim", "Sun"),
        ];
        let mut cal_box = div()
            .p_2()
            .rounded(px(10.))
            .bg(t.c(t.s0))
            .border_1()
            .border_color(t.hairline_strong())
            .flex()
            .flex_col()
            .gap_2()
            .child(
                div()
                    .flex()
                    .items_center()
                    .justify_between()
                    .child(
                        icon_button("ev-cal-prev", 26., icon("chevron-left", 14., t.c(t.t2)), t.c(t.s3))
                            .on_click(cx.listener(|this, _, _, cx| {
                                if this.events_ui.cal_month <= 1 {
                                    this.events_ui.cal_month = 12;
                                    this.events_ui.cal_year -= 1;
                                } else {
                                    this.events_ui.cal_month -= 1;
                                }
                                cx.notify();
                            })),
                    )
                    .child(
                        div()
                            .text_size(fsz(13.))
                            .font_weight(FontWeight::SEMIBOLD)
                            .text_color(t.c(t.t1))
                            .child(format!("{} {yr}", month_label(mo, w))),
                    )
                    .child(
                        icon_button("ev-cal-next", 26., icon("chevron-right", 14., t.c(t.t2)), t.c(t.s3))
                            .on_click(cx.listener(|this, _, _, cx| {
                                if this.events_ui.cal_month >= 12 {
                                    this.events_ui.cal_month = 1;
                                    this.events_ui.cal_year += 1;
                                } else {
                                    this.events_ui.cal_month += 1;
                                }
                                cx.notify();
                            })),
                    ),
            )
            .child(
                div()
                    .flex()
                    .gap_1()
                    .children(wk_labels.into_iter().map(|lbl| {
                        div()
                            .flex_1()
                            .flex()
                            .justify_center()
                            .text_size(fsz(11.))
                            .font_weight(FontWeight::SEMIBOLD)
                            .text_color(t.c(t.t3))
                            .child(lbl)
                    })),
            );

        let mut cells: Vec<Option<u32>> = vec![None; first_dow as usize];
        for d in 1..=total_days {
            cells.push(Some(d));
        }
        while cells.len() % 7 != 0 {
            cells.push(None);
        }
        for row_chunk in cells.chunks(7) {
            let mut row = div().flex().gap_1();
            for &cell in row_chunk {
                if let Some(day) = cell {
                    let dt = NaiveDate::from_ymd_opt(yr, mo, day);
                    let is_past = is_past_calendar_day(yr, mo, day, today);
                    let is_today = dt == Some(today);
                    let is_sel = dt.is_some() && dt == selected;
                    let ymd = format!("{yr:04}-{mo:02}-{day:02}");
                    let mut btn = div() // piece-ok: calendar day cell
                        .id(SharedString::from(format!("ev-day-{ymd}")))
                        .flex_1()
                        .h(px(28.))
                        .rounded(px(6.))
                        .border_1()
                        .border_color(if is_sel || is_today { t.c(t.accent) } else { t.c(t.s0) })
                        .when(is_sel, |el| el.bg(t.c(t.accent)))
                        .when(!is_sel && !is_past, |el| el.hover(move |s| s.bg(t.c(t.s3))))
                        .flex()
                        .items_center()
                        .justify_center()
                        .text_size(fsz(12.5))
                        .font_weight(if is_sel { FontWeight::BOLD } else { FontWeight::NORMAL })
                        .text_color(if is_sel { on_fill() } else { t.c(t.t1) })
                        .when(is_past, |el| el.opacity(0.32))
                        .when(!is_past, |el| el.cursor_pointer())
                        .child(day.to_string());
                    if !is_past {
                        btn = btn.on_click(cx.listener(move |this, _, _, cx| {
                            this.event_date_input.update(cx, |s, cx| s.emplace(&ymd, cx));
                            this.events_ui.open_picker = None;
                            cx.notify();
                        }));
                    }
                    row = row.child(btn);
                } else {
                    row = row.child(div().flex_1().h(px(28.)));
                }
            }
            cal_box = cal_box.child(row);
        }
        body = body.child(cal_box);
    } else if time_open {
        let mut slots_box = div()
            .id("ev-time-slots")
            .max_h(px(180.))
            .overflow_y_scroll()
            .p_2()
            .rounded(px(10.))
            .bg(t.c(t.s0))
            .border_1()
            .border_color(t.hairline_strong())
            .flex()
            .flex_col()
            .gap_1();
        if is_off_quarter_hour(&cur_time) {
            let v_keep = cur_time.clone();
            slots_box = slots_box.child(
                div() // piece-ok: custom off-boundary time slot cell
                    .id("ev-ts-custom")
                    .py(px(6.))
                    .rounded(px(6.))
                    .border_1()
                    .border_color(t.c(t.accent))
                    .bg(t.c(t.accent))
                    .flex()
                    .items_center()
                    .justify_center()
                    .text_size(fsz(12.5))
                    .font_weight(FontWeight::BOLD)
                    .text_color(on_fill())
                    .cursor_pointer()
                    .on_click(cx.listener(move |this, _, _, cx| {
                        this.event_time_input.update(cx, |s, cx| s.emplace(&v_keep, cx));
                        this.events_ui.open_picker = None;
                        cx.notify();
                    }))
                    .child(cur_time.clone()),
            );
        }
        for hour in 0u32..24 {
            let mut row = div().flex().gap_1();
            for min in [0u32, 15, 30, 45] {
                let val = format!("{hour:02}:{min:02}");
                let is_sel = val == cur_time;
                let v_click = val.clone();
                row = row.child(
                    div() // piece-ok: time slot cell
                        .id(SharedString::from(format!("ev-ts-{val}")))
                        .flex_1()
                        .py(px(6.))
                        .rounded(px(6.))
                        .border_1()
                        .border_color(if is_sel { t.c(t.accent) } else { t.hairline() })
                        .bg(if is_sel { t.c(t.accent) } else { t.c(t.s2) })
                        .when(!is_sel, |el| el.hover(move |s| s.bg(t.c(t.s3))))
                        .flex()
                        .items_center()
                        .justify_center()
                        .text_size(fsz(12.5))
                        .font_weight(if is_sel { FontWeight::BOLD } else { FontWeight::NORMAL })
                        .text_color(if is_sel { on_fill() } else { t.c(t.t1) })
                        .cursor_pointer()
                        .on_click(cx.listener(move |this, _, _, cx| {
                            this.event_time_input.update(cx, |s, cx| s.emplace(&v_click, cx));
                            this.events_ui.open_picker = None;
                            cx.notify();
                        }))
                        .child(val),
                );
            }
            slots_box = slots_box.child(row);
        }
        body = body.child(slots_box);
    }

    body = body
        .child(
            div()
                .flex()
                .flex_col()
                .gap_2()
                .child(
                    div()
                        .text_size(fsz(12.5))
                        .font_weight(FontWeight::SEMIBOLD)
                        .text_color(t.c(t.t1))
                        .child(w.t("Fréquence de l'événement *", "Event frequency *")),
                )
                .child(
                    div()
                        .flex()
                        .items_center()
                        .gap_2()
                        .flex_wrap()
                        .children(freqs.into_iter().map(|(val, lbl)| {
                            let v = val.to_string();
                            choice_chip(
                                SharedString::from(format!("ev-freq-{val}")),
                                lbl,
                                app.events_ui.recurrence_freq == val,
                                t,
                            )
                            .on_click(cx.listener(move |this, _, _, cx| {
                                this.events_ui.recurrence_freq = v.clone();
                                cx.notify();
                            }))
                        })),
                ),
        )
        .child(labelled_field(
            "ev-desc",
            w.t("Description", "Description"),
            w.t("Donne un peu plus de détails sur ton événement.", "Tell people a little more about your event."),
            &app.event_desc_input,
            t,
            window,
            cx,
        ));

    let foot = div()
        .pt_2()
        .border_t_1()
        .border_color(t.hairline())
        .flex()
        .items_center()
        .justify_between()
        .gap_2()
        .child(
            text_button("ev-s2-back", Kind::Quiet, w.t("Retour", "Back"), t)
                .on_click(cx.listener(|this, _, _, cx| {
                    this.events_ui.view = EventsModalView::Step1;
                    cx.notify();
                })),
        )
        .child(
            div()
                .flex()
                .gap_2()
                .child(
                    text_button("ev-s2-cancel", Kind::Soft, w.t("Annuler", "Cancel"), t)
                        .on_click(cx.listener(|this, _, _, cx| {
                            this.events_ui.view = EventsModalView::List;
                            this.events_ui.editing_id = None;
                            cx.notify();
                        })),
                )
                .child(
                    text_button("ev-s2-next", Kind::Primary, w.t("Suivant", "Next"), t)
                        .on_click(cx.listener(|this, _, _, cx| {
                            let ww = Words::new(this.store.lang);
                            if this.event_title_input.read(cx).as_str().trim().is_empty() {
                                this.events_ui.error = Some(ww.t("Ajoute un sujet pour ton événement.", "Please enter a topic for your event.").into());
                                cx.notify();
                                return;
                            }
                            if let Err(err) = this.parse_draft_times(cx) {
                                this.events_ui.error = Some(err.into());
                                cx.notify();
                                return;
                            }
                            this.events_ui.error = None;
                            this.events_ui.view = EventsModalView::Step3;
                            cx.notify();
                        })),
                ),
        );

    modal_box(460.0, max_w, t).child(body).child(foot)
}

fn render_step3_modal(
    app: &mut RooftopApp,
    max_w: f32,
    max_body_h: f32,
    w: Words,
    t: ThemeTokens,
    cx: &mut Context<RooftopApp>,
) -> impl IntoElement {
    let preview = app.draft_event_preview(cx);
    let submit_label = if app.events_ui.editing_id.is_some() {
        w.t("Enregistrer", "Save")
    } else {
        w.t("Créer un événement", "Create event")
    };

    let body = div()
        .id("ev-step3-scroll")
        .max_h(px(max_body_h))
        .overflow_y_scroll()
        .flex()
        .flex_col()
        .gap_3()
        .child(render_progress_steps(3, w, t))
        .child(render_event_card(app, &preview, false, false, w, t, cx))
        .child(
            div()
                .py_2()
                .flex()
                .flex_col()
                .items_center()
                .gap_1()
                .child(
                    div()
                        .text_size(fsz(18.))
                        .font_weight(FontWeight::BOLD)
                        .text_color(t.c(t.t1))
                        .child(w.t("Voici un aperçu de ton événement.", "Here's a preview of your event.")),
                )
                .child(
                    div()
                        .text_size(fsz(13.))
                        .text_color(t.c(t.t3))
                        .child(w.t(
                            "Cet événement commencera automatiquement lorsqu'il sera l'heure.",
                            "This event will auto-start when it is time.",
                        )),
                ),
        );

    let foot = div()
        .pt_2()
        .border_t_1()
        .border_color(t.hairline())
        .flex()
        .items_center()
        .justify_between()
        .gap_2()
        .child(
            text_button("ev-s3-back", Kind::Quiet, w.t("Retour", "Back"), t)
                .on_click(cx.listener(|this, _, _, cx| {
                    this.events_ui.view = EventsModalView::Step2;
                    cx.notify();
                })),
        )
        .child(
            div()
                .flex()
                .gap_2()
                .child(
                    text_button("ev-s3-cancel", Kind::Soft, w.t("Annuler", "Cancel"), t)
                        .on_click(cx.listener(|this, _, _, cx| {
                            this.events_ui.view = EventsModalView::List;
                            this.events_ui.editing_id = None;
                            cx.notify();
                        })),
                )
                .child(
                    text_button("ev-s3-create", Kind::Primary, submit_label, t)
                        .on_click(cx.listener(|this, _, _, cx| {
                            this.submit_event_wizard(cx);
                        })),
                ),
        );

    modal_box(460.0, max_w, t).child(body).child(foot)
}

fn render_share_modal(
    app: &mut RooftopApp,
    max_w: f32,
    w: Words,
    t: ThemeTokens,
    cx: &mut Context<RooftopApp>,
) -> impl IntoElement {
    let ev = app
        .events_ui
        .share_event
        .clone()
        .unwrap_or_else(|| app.draft_event_preview(cx));
    let share_url = app.event_share_url(&ev.id);
    let copy_url = share_url.clone();
    let gcal_url = app.google_calendar_event_url(&ev);
    let outlook_url = app.outlook_calendar_event_url(&ev);
    let ev_for_ics = ev.clone();
    let feed_url = app
        .events_calendar_urls
        .as_ref()
        .filter(|(srv, _, _)| crate::store::same_server_url(srv, &app.active_server_url))
        .map(|(_, url, _)| url.clone());

    let mut cal_btns = div()
        .flex()
        .gap_2()
        .flex_wrap()
        .child(
            sign_button("ev-sh-gcal", Kind::Soft, ev_emoji("📅", 13.5), "Google Agenda", t)
                .gap(px(6.))
                .on_click(move |_, _, _| { let _ = open::that(&gcal_url); }),
        )
        .child(
            sign_button("ev-sh-outlook", Kind::Soft, ev_emoji("📆", 13.5), "Outlook", t)
                .gap(px(6.))
                .on_click(move |_, _, _| { let _ = open::that(&outlook_url); }),
        )
        .child(
            sign_button("ev-sh-ics", Kind::Soft, ev_emoji("🗓️", 13.5), w.t("Apple / .ics", "Apple / .ics"), t)
                .gap(px(6.))
                .on_click(cx.listener(move |this, _, _, _| {
                    this.open_event_ics_locally(&ev_for_ics);
                })),
        );
    if let Some(u) = feed_url {
        let wcal = webcal_url(&u);
        cal_btns = cal_btns.child(
            sign_button("ev-sh-sub", Kind::Soft, ev_emoji("🔗", 13.5), w.t("Abonner mon agenda", "Subscribe feed"), t)
                .gap(px(6.))
                .on_click(move |_, _, _| { let _ = open::that(&wcal); }),
        );
    }

    modal_box(460.0, max_w, t)
        .child(
            div().flex().justify_end().child(
                icon_button("ev-sh-close", 28., icon("x", 14., t.c(t.t2)), t.c(t.s2))
                    .on_click(cx.listener(|this, _, _, cx| {
                        this.events_ui.view = EventsModalView::List;
                        cx.notify();
                    })),
            ),
        )
        .child(
            div()
                .flex()
                .flex_col()
                .items_center()
                .gap_2()
                .child(
                    div()
                        .flex()
                        .items_center()
                        .justify_center()
                        .gap_3()
                        .child(ev_emoji("✨", 18.))
                        .child(rooftop_r_badge(52., 14.))
                        .child(ev_emoji("✨", 18.)),
                )
                .child(
                    div()
                        .text_size(fsz(18.))
                        .font_weight(FontWeight::BOLD)
                        .text_color(t.c(t.t1))
                        .child(w.t("Tout est ok. Maintenant partage ton événement !", "You are all set. Now share your event!")),
                )
                .child(
                    div()
                        .text_size(fsz(13.))
                        .text_color(t.c(t.t3))
                        .child(w.t(
                            "Copie le lien ci-dessous pour inviter les gens à participer à ton événement.",
                            "Copy the link below to invite people to your event.",
                        )),
                ),
        )
        .child(
            div()
                .p(px(6.))
                .pl_3()
                .rounded(px(10.))
                .bg(t.c(t.s0))
                .border_1()
                .border_color(t.hairline_strong())
                .flex()
                .items_center()
                .justify_between()
                .gap_2()
                .child(
                    div()
                        .flex_1()
                        .min_w_0()
                        .truncate()
                        .text_size(fsz(13.))
                        .text_color(t.c(t.t1))
                        .child(share_url),
                )
                .child(
                    text_button("ev-sh-copy", Kind::Primary, w.t("Copier", "Copy"), t)
                        .on_click(cx.listener(move |this, _, _, cx| {
                            cx.write_to_clipboard(gpui::ClipboardItem::new_string(copy_url.clone()));
                            let ww = Words::new(this.store.lang);
                            this.push_toast(ww.t("Lien de l’événement copié.", "Event link copied."));
                            cx.notify();
                        })),
                ),
        )
        .child(
            div()
                .pt_3()
                .border_t_1()
                .border_color(t.hairline())
                .flex()
                .flex_col()
                .gap_2()
                .child(
                    div()
                        .text_size(fsz(12.5))
                        .font_weight(FontWeight::SEMIBOLD)
                        .text_color(t.c(t.t1))
                        .child(w.t("Ajouter à ton agenda perso", "Add to your personal calendar")),
                )
                .child(cal_btns),
        )
}

#[cfg(test)]
mod tests {
    use super::{days_in_month, is_off_quarter_hour, is_past_calendar_day};
    use chrono::{Datelike, NaiveDate};

    #[test]
    fn off_quarter_hour_preserves_custom_times() {
        assert!(is_off_quarter_hour("21:10"));
        assert!(is_off_quarter_hour("00:01"));
        assert!(is_off_quarter_hour("23:59"));
        assert!(!is_off_quarter_hour("21:00"));
        assert!(!is_off_quarter_hour("21:15"));
        assert!(!is_off_quarter_hour("21:30"));
        assert!(!is_off_quarter_hour("21:45"));
        assert!(!is_off_quarter_hour(""));
        assert!(!is_off_quarter_hour("25:10"));
    }

    #[test]
    fn past_calendar_day_uses_pure_civil_dates_across_dst_and_boundaries() {
        // European & US DST transition days (spring forward / fall back)
        for (y, m, d) in [(2026, 3, 29), (2026, 10, 25), (2026, 3, 8), (2026, 11, 1)] {
            let today = NaiveDate::from_ymd_opt(y, m, d).unwrap();
            let yesterday = today.pred_opt().unwrap();
            let tomorrow = today.succ_opt().unwrap();
            assert!(is_past_calendar_day(yesterday.year(), yesterday.month(), yesterday.day(), today));
            assert!(!is_past_calendar_day(y, m, d, today));
            assert!(!is_past_calendar_day(tomorrow.year(), tomorrow.month(), tomorrow.day(), today));
        }

        // Year rollover and leap day
        let jan1 = NaiveDate::from_ymd_opt(2027, 1, 1).unwrap();
        assert!(is_past_calendar_day(2026, 12, 31, jan1));
        assert!(!is_past_calendar_day(2027, 1, 1, jan1));

        let leap = NaiveDate::from_ymd_opt(2028, 2, 29).unwrap();
        assert!(is_past_calendar_day(2028, 2, 28, leap));
        assert!(!is_past_calendar_day(2028, 2, 29, leap));
        assert!(!is_past_calendar_day(2028, 3, 1, leap));
    }

    #[test]
    fn days_in_month_handles_leap_years_and_year_end() {
        assert_eq!(days_in_month(2026, 2), 28);
        assert_eq!(days_in_month(2028, 2), 29);
        assert_eq!(days_in_month(2026, 4), 30);
        assert_eq!(days_in_month(2026, 12), 31);
    }
}
