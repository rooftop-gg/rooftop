use anyhow::{Context, Result};
use futures_util::{SinkExt, StreamExt};
use serde::{Deserialize, Serialize};
use std::time::Duration;
use tokio::sync::mpsc;
use tokio_tungstenite::tungstenite::Message as WsMessage;

use crate::account::RooftopHttp;
use rooftop_core::{profiles::{MessagePersona, Profile}, protocol::{space_layout::SpaceLayout, PlayedSound, Reaction, home_ws_url, resolve_media_url}};

pub use rooftop_core::protocol::{DirectNote, GlobalSearchHit, GlobalSearchScope};

// One file per subject (they were here: what was private is pub(super)).
mod people;
mod commands;
mod events;
pub use self::{
    people::*,
    commands::*,
    events::*,
};

pub fn spawn_home_task(
    http: RooftopHttp,
    mut cmd_rx: mpsc::UnboundedReceiver<HomeCommand>,
    evt_tx: mpsc::UnboundedSender<HomeEvent>,
) -> tokio::task::JoinHandle<()> {
    tokio::spawn(async move {
        let mut active: Option<tokio::task::JoinHandle<()>> = None;
        let mut refresh_task: Option<tokio::task::JoinHandle<()>> = None;
        let mut out_tx: Option<mpsc::UnboundedSender<serde_json::Value>> = None;
        let mut active_front_url: Option<String> = None;

        while let Some(cmd) = cmd_rx.recv().await {
            match cmd {
                HomeCommand::Connect { front_url, pass } => {
                    active_front_url = Some(front_url.clone());
                    if let Some(h) = refresh_task.take() {
                        h.abort();
                    }
                    if let Some(h) = active.take() {
                        h.abort();
                    }
                    let (tx, mut rx) = mpsc::unbounded_channel();
                    out_tx = Some(tx);
                    let etx = evt_tx.clone();
                    let http_c = http.clone();
                    active = Some(tokio::spawn(async move {
                        let mut tries: u32 = 0;
                        let mut cur_pass = pass;
                        let mut attempt: u32 = 0;
                        let mut absence = crate::ws::Absence::default();
                        loop {
                            if attempt > 0 || cur_pass.is_none() {
                                if http_c.current_cookie().is_none() {
                                    rooftop_core::diag::log("home ws stopped: account cookie cleared");
                                    let _ = etx.send(HomeEvent::Disconnected);
                                    break;
                                }
                                match http_c.get_pass(&front_url, "fr").await {
                                    Ok(fresh) => {
                                        cur_pass = Some(fresh);
                                    }
                                    Err(err) => {
                                        rooftop_core::diag::log(format!(
                                            "home get_pass failed url={front_url} err='{err:#}' try={tries}"
                                        ));
                                        let lasts = absence.failed(std::time::Instant::now());
                                        if lasts {
                                            http_c.report_error_async(
                                                "home_pass",
                                                format!("url={front_url} err={err:#}"),
                                            );
                                        }
                                        if http_c.current_cookie().is_none() {
                                            rooftop_core::diag::log("home session invalidated (401); returning to sign-in");
                                            let _ = etx.send(HomeEvent::Revoked);
                                            let _ = etx.send(HomeEvent::Disconnected);
                                            break;
                                        }
                                        if cur_pass.is_none() {
                                            tokio::time::sleep(crate::ws::come_back_in(tries)).await;
                                            tries = tries.saturating_add(1);
                                            attempt = attempt.saturating_add(1);
                                            continue;
                                        }
                                    }
                                }
                            }
                            let Some(active_pass) = cur_pass.as_deref() else {
                                continue;
                            };
                            attempt = attempt.saturating_add(1);
                            let mut welcomed = false;
                            match run_home_ws(&front_url, active_pass, &mut rx, &etx, &mut welcomed)
                                .await
                            {
                                Ok(HomeOutcome::Revoked) => {
                                    rooftop_core::diag::log("home ws revoked by server");
                                    let _ = etx.send(HomeEvent::Disconnected);
                                    break;
                                }
                                Ok(HomeOutcome::Disconnected) => {
                                    rooftop_core::diag::log(format!(
                                        "home ws disconnected url={front_url} welcomed={welcomed} try={tries}"
                                    ));
                                    if welcomed {
                                        tries = 0;
                                        absence.over();
                                    } else {
                                        let lasts = absence.failed(std::time::Instant::now());
                                        if lasts {
                                            http_c.report_error_async(
                                                "home_ws",
                                                format!("url={front_url} closed before welcome"),
                                            );
                                        }
                                    }
                                    let _ = etx.send(HomeEvent::Disconnected);
                                }
                                Err(err) => {
                                    rooftop_core::diag::log(format!(
                                        "home ws error url={front_url} welcomed={welcomed} err='{err:#}' try={tries}"
                                    ));
                                    if welcomed {
                                        tries = 0;
                                        absence.over();
                                    } else {
                                        let lasts = absence.failed(std::time::Instant::now());
                                        let err_str = format!("{err:#}");
                                        if lasts
                                            && !crate::ws::is_transient_network_error(&err_str)
                                        {
                                            http_c.report_error_async(
                                                "home_ws",
                                                format!("url={front_url} err={err_str}"),
                                            );
                                        }
                                    }
                                    let _ = etx.send(HomeEvent::Error(format!("Home WS : {err}")));
                                    let _ = etx.send(HomeEvent::Disconnected);
                                }
                            }
                            let sleep = tokio::time::sleep(crate::ws::come_back_in(tries));
                            tokio::pin!(sleep);
                            loop {
                                tokio::select! {
                                    _ = &mut sleep => break,
                                    msg = rx.recv() => {
                                        let Some(val) = msg else { return };
                                        let tag = val["t"].as_str().unwrap_or("");
                                        // Passive read/sync commands are replayed automatically on Welcome; only surface
                                        // an offline error toast when a user-initiated mutation cannot be delivered.
                                        if !matches!(
                                            tag,
                                            "typing"
                                                | "ping"
                                                | "hello"
                                                | "_refresh_reconnect"
                                                | "open"
                                                | "older"
                                                | "read"
                                                | "dm_pins"
                                                | "mutuals"
                                                | "where"
                                                | "desk"
                                                | "inventory_refresh"
                                                | "space_read"
                                                | "e2ee"
                                        ) {
                                            let _ = etx.send(HomeEvent::Error(
                                                "Hors-ligne : action non envoyée, reconnexion en cours…".to_string(),
                                            ));
                                        }
                                    }
                                }
                            }
                            tries = tries.saturating_add(1);
                        }
                    }));
                }
                HomeCommand::RefreshPass => {
                    if let Some(h) = refresh_task.take() {
                        h.abort();
                    }
                    if let (Some(tx), Some(front_url)) = (out_tx.clone(), active_front_url.clone()) {
                        let http_c = http.clone();
                        refresh_task = Some(tokio::spawn(async move {
                            for delay_secs in [0u64, 2, 5] {
                                if delay_secs > 0 {
                                    tokio::time::sleep(Duration::from_secs(delay_secs)).await;
                                }
                                if tx.is_closed() {
                                    return;
                                }
                                match http_c.get_pass(&front_url, "fr").await {
                                    Ok(fresh) => {
                                        if !tx.is_closed() {
                                            let _ = tx.send(serde_json::json!({ "t": "hello", "pass": fresh }));
                                        }
                                        return;
                                    }
                                    Err(err) => {
                                        rooftop_core::diag::log(format!(
                                            "home refresh_pass failed url={front_url} err='{err:#}'"
                                        ));
                                    }
                                }
                            }
                            if !tx.is_closed() {
                                let _ = tx.send(serde_json::json!({ "t": "_refresh_reconnect" }));
                            }
                        }));
                    }
                }
                HomeCommand::Disconnect => {
                    active_front_url = None;
                    if let Some(h) = refresh_task.take() {
                        h.abort();
                    }
                    if let Some(h) = active.take() {
                        h.abort();
                    }
                    out_tx = None;
                    let _ = evt_tx.send(HomeEvent::Disconnected);
                }
                other => {
                    if let Some(tx) = &out_tx {
                        if let Some(val) = home_command_to_json(other) {
                            let _ = tx.send(val);
                        }
                    }
                }
            }
        }
    })
}

enum HomeOutcome {
    Revoked,
    Disconnected,
}

async fn run_home_ws(
    front_url: &str,
    pass: &str,
    out_rx: &mut mpsc::UnboundedReceiver<serde_json::Value>,
    evt_tx: &mpsc::UnboundedSender<HomeEvent>,
    welcomed: &mut bool,
) -> Result<HomeOutcome> {
    let url = home_ws_url(front_url);
    let ws = tokio::time::timeout(Duration::from_secs(15), crate::ws::connect_ws(&url))
        .await
        .map_err(|_| anyhow::anyhow!("timeout home ws {url}"))?
        .with_context(|| format!("connect home ws {url}"))?;
    let (mut sink, mut stream) = ws.split();

    let hello = serde_json::json!({
        "t": "hello",
        "pass": pass,
        "device": {
            "kind": "desktop",
            "os": std::env::consts::OS,
            "engine": "rust",
            "version": rooftop_core::protocol::app_version().to_string(),
        }
    });
    sink.send(WsMessage::Text(hello.to_string().into())).await?;

    let mut ping = tokio::time::interval(Duration::from_secs(20));
    ping.tick().await;
    let mut awaiting_pong_since: Option<std::time::Instant> = None;

    loop {
        tokio::select! {
            _ = ping.tick() => {
                if let Some(since) = awaiting_pong_since {
                    if since.elapsed() >= Duration::from_secs(35) {
                        anyhow::bail!("home ping timeout");
                    }
                }
                awaiting_pong_since.get_or_insert_with(std::time::Instant::now);
                sink.send(WsMessage::Text(r#"{"t":"ping"}"#.into())).await?;
            }
            msg = out_rx.recv() => {
                let Some(msg) = msg else {
                    return Ok(HomeOutcome::Revoked);
                };
                if msg["t"].as_str() == Some("_refresh_reconnect") {
                    break;
                }
                sink.send(WsMessage::Text(msg.to_string().into())).await?;
            }
            incoming = stream.next() => {
                let Some(frame) = incoming else { break };
                let frame = frame?;
                match frame {
                    WsMessage::Text(raw) => {
                        let Ok(v) = serde_json::from_str::<serde_json::Value>(&raw) else { continue };
                        let tag = v["t"].as_str().unwrap_or("");
                        match tag {
                            "pong" => {
                                awaiting_pong_since = None;
                            }
                            "welcome" => {
                                *welcomed = true;
                                awaiting_pong_since = None;
                                let me = v["me"].as_str().unwrap_or("").to_string();
                                let friends = people_from_wire(&v["friends"], "friend");
                                let asks = people_from_wire(&v["asks"], "ask");
                                let asked = people_from_wire(&v["asked"], "asked");
                                let blocked = people_from_wire(&v["blocked"], "blocked");
                                let groups = parse_vec_lossy(&v["groups"], "group");
                                let sounds = parse_vec_lossy(&v["sounds"], "sound");
                                let room_prefs = parse_vec_lossy(&v["roomPrefs"], "roomPref");
                                let dm_prefs = parse_vec_lossy(&v["dmPrefs"], "dmPref");
                                let dm_e2ee: Vec<String> = v["dmE2ee"]
                                    .as_array()
                                    .map(|arr| {
                                        arr.iter()
                                            .filter_map(|x| x.as_str().map(String::from))
                                            .collect()
                                    })
                                    .unwrap_or_default();
                                let push_phones = parse_push_phones(&v["pushPhones"]);
                                let profiles: Vec<Profile> = parse_vec_lossy(&v["profiles"], "profile");
                                rooftop_core::diag::log(format!(
                                    "home welcome me={me} friends={} blocked={} groups={} sounds={} profiles={}",
                                    friends.len(),
                                    blocked.len(),
                                    groups.len(),
                                    sounds.len(),
                                    profiles.len(),
                                ));
                                let _ = evt_tx.send(HomeEvent::Welcome {
                                    me,
                                    friends,
                                    asks,
                                    asked,
                                    blocked,
                                    groups,
                                    upload_token: v["upload"].as_str().map(String::from),
                                    sounds,
                                    status: v["status"].as_str().map(String::from),
                                    mood: v["mood"].as_str().map(String::from),
                                    mood_emoji: v["moodEmoji"].as_str().map(String::from),
                                    mood_until: v["moodUntil"].as_u64(),
                                    avatar: v["avatar"].as_str().map(String::from),
                                    room_prefs,
                                    dm_prefs,
                                    dm_e2ee,
                                    onboarded_at: v["onboardedAt"].as_u64().filter(|&n| n > 0),
                                    push_phones,
                                    staff: v["staff"].as_bool().unwrap_or(false),
                                    spaces: parse_vec_lossy(&v["spaces"], "space"),
                                    space_order: parse_vec_lossy(&v["spaceOrder"], "spaceOrder"),
                                    space_layout: SpaceLayout::in_welcome(&v),
                                    hub_left: v["hubLeft"].as_bool().unwrap_or(false),
                                    profiles,
                                    dm_privacy: v["dmPrivacy"].as_str().unwrap_or("private_servers").to_string(),
                                    friend_privacy: v["friendPrivacy"].as_str().unwrap_or("everyone").to_string(),
                                    dm_requests: {
                                        let mut rows: Vec<DmRequest> = parse_vec_lossy(&v["dmRequests"], "dmRequest");
                                        rows.extend(parse_vec_lossy::<DmRequest>(&v["dmHistory"], "dmHistory"));
                                        rows
                                    },
                                    inventory: v
                                        .get("inventory")
                                        .map(parse_inventory_lossy)
                                        .unwrap_or_default(),
                                });
                            }
                            "space_layout" => {
                                if let Ok(layout) = serde_json::from_value::<SpaceLayout>(v) {
                                    let _ = evt_tx.send(HomeEvent::SpaceLayout(layout));
                                }
                            }
                            "inventory" => {
                                if v.get("inventory").is_some_and(|inv| inv.is_object()) {
                                    let _ = evt_tx.send(HomeEvent::Inventory(parse_inventory_lossy(&v["inventory"])));
                                }
                            }
                            "loot_opened" => {
                                if let Ok(crate_item) = serde_json::from_value::<LootCrate>(v["crate"].clone()) {
                                    let inventory = parse_inventory_lossy(&v["inventory"]);
                                    let _ = evt_tx.send(HomeEvent::LootOpened {
                                        crate_item,
                                        inventory,
                                    });
                                }
                            }
                            "self" => {
                                let avatar = v.get("avatar").map(|a| a.as_str().map(String::from));
                                let _ = evt_tx.send(HomeEvent::SelfState {
                                    status: v["status"].as_str().map(String::from),
                                    mood: v["mood"].as_str().map(String::from),
                                    mood_emoji: v["moodEmoji"].as_str().map(String::from),
                                    mood_until: v["moodUntil"].as_u64(),
                                    avatar,
                                });
                            }
                            "blocked" => {
                                let blocked = people_from_wire(&v["blocked"], "blocked");
                                let _ = evt_tx.send(HomeEvent::Blocked(blocked));
                            }
                            "dm_pref" => {
                                if let Ok(dp) = serde_json::from_value::<DmPref>(v["pref"].clone()) {
                                    let _ = evt_tx.send(HomeEvent::DmPref(dp));
                                }
                            }
                            "dm_e2ee" => {
                                if let Some(with) = v["with"].as_str() {
                                    let enabled = v["enabled"].as_bool().unwrap_or(false);
                                    let by = v["by"].as_str().unwrap_or("").to_string();
                                    let device_id = v["deviceId"].as_str().map(String::from);
                                    let ts = v["ts"].as_u64();
                                    let sig = v["sig"].as_str().map(String::from);
                                    let _ = evt_tx.send(HomeEvent::DmE2ee {
                                        with: with.to_string(),
                                        enabled,
                                        by,
                                        device_id,
                                        ts,
                                        sig,
                                    });
                                }
                            }
                            "privacy" => {
                                let dm_privacy = v["dmPrivacy"].as_str().unwrap_or("private_servers").to_string();
                                let friend_privacy = v["friendPrivacy"].as_str().unwrap_or("everyone").to_string();
                                let _ = evt_tx.send(HomeEvent::Privacy { dm_privacy, friend_privacy });
                            }
                            "dm_requests" => {
                                let mut requests: Vec<DmRequest> = parse_vec_lossy(&v["requests"], "dmRequest");
                                requests.extend(parse_vec_lossy::<DmRequest>(&v["dmHistory"], "dmHistory"));
                                if let Ok(start) = serde_json::from_value::<DmRequest>(v["start"].clone()) {
                                    requests.retain(|r| r.from != start.from);
                                    requests.push(start);
                                }
                                let _ = evt_tx.send(HomeEvent::DmRequests(requests));
                            }
                            "profiles" => {
                                let profiles: Vec<Profile> = parse_vec_lossy(&v["profiles"], "profile");
                                let _ = evt_tx.send(HomeEvent::Profiles { profiles });
                            }
                            "spaces" => {
                                let _ = evt_tx.send(HomeEvent::Spaces {
                                    list: parse_vec_lossy(&v["list"], "space"),
                                    space_order: parse_vec_lossy(&v["spaceOrder"], "spaceOrder"),
                                    hub_left: v["hubLeft"].as_bool().unwrap_or(false),
                                });
                            }
                            "push_phones" => {
                                let (ios, android) = parse_push_phones(&v);
                                let _ = evt_tx.send(HomeEvent::PushPhones { ios, android });
                            }
                            "push_tested" => {
                                let sent = v["sent"].as_u64().unwrap_or(0) as u32;
                                let failed = v["failed"].as_u64().unwrap_or(0) as u32;
                                let gone = v["gone"].as_u64().unwrap_or(0) as u32;
                                let count = v["count"].as_u64().unwrap_or(0) as u32;
                                let detail = v["detail"].as_str().map(String::from);
                                let _ = evt_tx.send(HomeEvent::PushTested {
                                    sent,
                                    failed,
                                    gone,
                                    count,
                                    detail,
                                });
                            }
                            "person" => {
                                if let Ok(person) = person_from_wire(&v["person"]) {
                                    let role = v["as"].as_str().unwrap_or("friend").to_string();
                                    let _ = evt_tx.send(HomeEvent::Person { role, person });
                                }
                            }
                            "gone" => {
                                if let Some(id) = v["id"].as_str() {
                                    let _ = evt_tx.send(HomeEvent::Gone(id.to_string()));
                                }
                            }
                            "group" => {
                                if let Ok(group) = serde_json::from_value::<DmGroup>(v["group"].clone()) {
                                    let open = v["open"].as_bool().unwrap_or(false);
                                    let _ = evt_tx.send(HomeEvent::Group { group, open });
                                }
                            }
                            "ungroup" => {
                                if let Some(id) = v["id"].as_str() {
                                    let kicked = v["kicked"].as_bool().unwrap_or(false);
                                    let _ = evt_tx.send(HomeEvent::GroupLeft {
                                        id: id.to_string(),
                                        kicked,
                                    });
                                }
                            }
                            "note" => {
                                let with = v["with"].as_str().unwrap_or("").to_string();
                                if let Ok(note) = serde_json::from_value::<DirectNote>(v["note"].clone()) {
                                    let _ = evt_tx.send(HomeEvent::Note { with, note });
                                }
                            }
                            "notes" => {
                                let _ = evt_tx.send(parse_home_notes_frame(&v));
                            }
                            "wizz" => {
                                let with = v["with"].as_str().unwrap_or("").to_string();
                                let from = v["from"].as_str().unwrap_or("").to_string();
                                let _ = evt_tx.send(HomeEvent::Wizz { with, from });
                            }
                            "sound" => {
                                let with = v["with"].as_str().unwrap_or("").to_string();
                                let from = v["from"].as_str().unwrap_or("").to_string();
                                if let Ok(sound) = serde_json::from_value::<PlayedSound>(v["sound"].clone()) {
                                    let _ = evt_tx.send(HomeEvent::Sound { with, from, sound });
                                }
                            }
                            "sound_ui" => {
                                let with = v["with"].as_str().unwrap_or("").to_string();
                                let from = v["from"].as_str().unwrap_or("").to_string();
                                if let Ok(sound) = serde_json::from_value::<PlayedSound>(v["sound"].clone()) {
                                    let _ = evt_tx.send(HomeEvent::SoundUi { with, from, sound });
                                }
                            }
                            "typing" => {
                                let with = v["with"].as_str().unwrap_or("").to_string();
                                let from = v["from"].as_str().unwrap_or("").to_string();
                                let _ = evt_tx.send(HomeEvent::Typing { with, from });
                            }
                            "reactions" => {
                                let with = v["with"].as_str().unwrap_or("").to_string();
                                let note = v["note"].as_u64().unwrap_or(0);
                                let reactions = serde_json::from_value(v["reactions"].clone()).unwrap_or_default();
                                let _ = evt_tx.send(HomeEvent::Reactions { with, note, reactions });
                            }
                            "edited" => {
                                let with = v["with"].as_str().unwrap_or("").to_string();
                                if let Ok(note) = serde_json::from_value::<DirectNote>(v["note"].clone()) {
                                    let _ = evt_tx.send(HomeEvent::Edited { with, note });
                                }
                            }
                            "unnoted" => {
                                let with = v["with"].as_str().unwrap_or("").to_string();
                                if let Some(id) = v["id"].as_u64() {
                                    let _ = evt_tx.send(HomeEvent::Unnoted { with, id });
                                }
                            }
                            "read" => {
                                let with = v["with"].as_str().unwrap_or("").to_string();
                                let unread = v["unread"].as_u64().map(|n| n.min(u32::MAX as u64) as u32);
                                let up_to = v["upTo"].as_u64();
                                let _ = evt_tx.send(HomeEvent::Read { with, unread, up_to });
                            }
                            "dm_search_results" => {
                                let with = v["with"].as_str().unwrap_or("").to_string();
                                let q = v["q"].as_str().unwrap_or("").to_string();
                                let results = parse_vec_lossy(&v["results"], "dm_search_result");
                                let _ = evt_tx.send(HomeEvent::DmSearchResults { with, q, results });
                            }
                            "search_all_results" => {
                                let q = v["q"].as_str().unwrap_or("").to_string();
                                let scope = GlobalSearchScope::from_wire(
                                    v["scope"].as_str().unwrap_or("all"),
                                );
                                let sort = v["sort"].as_str().unwrap_or("newest").to_string();
                                let words = parse_vec_lossy(&v["words"], "search_all_word");
                                let results = parse_vec_lossy(&v["results"], "search_all_result");
                                let _ = evt_tx.send(HomeEvent::SearchAllResults {
                                    q,
                                    scope,
                                    sort,
                                    words,
                                    results,
                                });
                            }
                            "dm_pinned" => {
                                let with = v["with"].as_str().unwrap_or("").to_string();
                                if let Some(id) = v["id"].as_u64() {
                                    let on = v["on"].as_bool().unwrap_or(false);
                                    let _ = evt_tx.send(HomeEvent::DmPinned { with, id, on });
                                }
                            }
                            "dm_pins" => {
                                let with = v["with"].as_str().unwrap_or("").to_string();
                                let notes = parse_vec_lossy(&v["notes"], "dm_pin");
                                let _ = evt_tx.send(HomeEvent::DmPins { with, notes });
                            }
                            "mutuals" => {
                                let person = v["person"].as_str().unwrap_or("").to_string();
                                let friends = parse_vec_lossy(&v["friends"], "mutual_friend");
                                let servers = parse_vec_lossy(&v["servers"], "mutual_server");
                                let _ = evt_tx.send(HomeEvent::Mutuals {
                                    profile_banner: v["profileBanner"].as_str().map(str::to_owned),
                                    person,
                                    friends,
                                    servers,
                                });
                            }
                            "ring" => {
                                // Named by the app, which knows its friends: an empty name here.
                                let _ = evt_tx.send(HomeEvent::Ring(IncomingRing::from_wire(&v, &[], "")));
                            }
                            "moved" => {
                                if let Some(w) = v["with"].as_str() {
                                    let _ = evt_tx.send(HomeEvent::CallMoved(w.to_string()));
                                }
                            }
                            "unring" => {
                                if let Some(w) = v["with"].as_str() {
                                    let _ = evt_tx.send(HomeEvent::Unring(w.to_string()));
                                }
                            }
                            "call" => {
                                let with = v["with"].as_str().unwrap_or("").to_string();
                                let mut people: Vec<String> = Vec::new();
                                let mut no_clips: Vec<String> = Vec::new();
                                let mut recorders: Vec<String> = Vec::new();
                                if let Some(a) = v["people"].as_array() {
                                    for x in a {
                                        if let Some(id) = x.as_str().or_else(|| x["id"].as_str()) {
                                            people.push(id.to_string());
                                            if x["noClips"].as_bool() == Some(true) {
                                                no_clips.push(id.to_string());
                                            }
                                            if x["recording"].as_bool() == Some(true) {
                                                recorders.push(id.to_string());
                                            }
                                        }
                                    }
                                }
                                let started_at = v["startedAt"].as_u64().filter(|&ts| ts > 0);
                                let _ = evt_tx.send(HomeEvent::CallState {
                                    with,
                                    people,
                                    no_clips,
                                    recorders,
                                    started_at,
                                });
                            }
                            "media" => {
                                let with = v["with"].as_str().unwrap_or("").to_string();
                                let raw_url = v["url"].as_str().unwrap_or("");
                                let token = v["token"].as_str().unwrap_or("").to_string();
                                let e2ee_suite = v["e2eeSuite"].as_str().map(String::from);
                                let livekit_url = resolve_media_url(front_url, raw_url);
                                let _ = evt_tx.send(HomeEvent::MediaPass { with, livekit_url, token, e2ee_suite });
                            }
                            "mls" => {
                                let with = v["with"].as_str().unwrap_or("").to_string();
                                if with.is_empty() {
                                    rooftop_core::diag::log("home mls parse error: empty `with` field");
                                } else {
                                    match serde_json::from_value::<rooftop_core::mls::MlsServerMsg>(v.clone()) {
                                        Ok(op) => {
                                            let _ = evt_tx.send(HomeEvent::Mls { with, op });
                                        }
                                        Err(err) => {
                                            rooftop_core::diag::log(format!(
                                                "home mls parse error with={with}: {err}"
                                            ));
                                        }
                                    }
                                }
                            }
                            "e2ee" => {
                                match serde_json::from_value::<rooftop_core::e2ee::E2eeServerOp>(v.clone()) {
                                    Ok(op) => {
                                        let _ = evt_tx.send(HomeEvent::E2ee(op));
                                    }
                                    Err(err) => {
                                        rooftop_core::diag::log(format!("home e2ee parse error: {err}"));
                                    }
                                }
                            }
                            "sounds" => {
                                let sounds = serde_json::from_value(v["sounds"].clone()).unwrap_or_default();
                                let _ = evt_tx.send(HomeEvent::Sounds(sounds));
                            }
                            "roompref" => {
                                if let Ok(rp) = serde_json::from_value::<RoomPref>(v["pref"].clone()) {
                                    let _ = evt_tx.send(HomeEvent::RoomPref(rp));
                                }
                            }
                            "tagged" => {
                                let base = v["base"].as_str().unwrap_or("").to_string();
                                let room_id = v["roomId"].as_str().unwrap_or("").to_string();
                                if !base.is_empty() && !room_id.is_empty() {
                                    let _ = evt_tx.send(HomeEvent::Tagged {
                                        base,
                                        server: v["server"].as_str().unwrap_or("").to_string(),
                                        room: v["room"].as_str().unwrap_or("").to_string(),
                                        room_id,
                                        channel: v["channel"].as_str().unwrap_or("").to_string(),
                                        message: v["message"].as_u64().unwrap_or(0),
                                        from: v["from"].as_str().unwrap_or("").to_string(),
                                        text: v["text"].as_str().unwrap_or("").to_string(),
                                        reply: v["reply"].as_bool().unwrap_or(false),
                                    });
                                }
                            }
                            "space_activity" => {
                                let base = v["base"].as_str().unwrap_or("").to_string();
                                let slug = v["slug"].as_str().unwrap_or("").to_string();
                                let room_id = v["roomId"].as_str().unwrap_or("").to_string();
                                if !base.is_empty() && !slug.is_empty() {
                                    let _ = evt_tx.send(HomeEvent::SpaceActivity {
                                        base,
                                        slug,
                                        room_id,
                                        unread: v["unread"].as_u64().unwrap_or(0).min(u32::MAX as u64) as u32,
                                        mentions: v["mentions"].as_u64().unwrap_or(0).min(u32::MAX as u64) as u32,
                                    });
                                }
                            }
                            "staff" => {
                                let _ = evt_tx.send(HomeEvent::Staff(
                                    v["staff"].as_bool().unwrap_or(false),
                                ));
                            }
                            "rate_ask" | "rate_none" => {
                                if let Some(rate) = rooftop_core::rate::RateIn::from_json(&v) {
                                    let _ = evt_tx.send(HomeEvent::Rate(rate));
                                }
                            }
                            "revoked" => {
                                let _ = evt_tx.send(HomeEvent::Revoked);
                                return Ok(HomeOutcome::Revoked);
                            }
                            "server_reboot" => {
                                let at = v["at"].as_u64().unwrap_or(0);
                                let seconds = v["seconds"].as_u64().unwrap_or(10) as u32;
                                let reason = v["reason"].as_str().map(str::to_string);
                                let _ = evt_tx.send(HomeEvent::ServerReboot {
                                    at,
                                    seconds,
                                    reason,
                                });
                            }
                            // Emitted by every Rooftop Home server (`shared/home.ts`) on accepted DM reports.
                            "reported" => {
                                let nonce = v["nonce"].as_str().map(str::to_string);
                                let _ = evt_tx.send(HomeEvent::Reported { nonce });
                            }
                            "error" => {
                                let code = v["code"].as_str().unwrap_or("error").to_string();
                                let wait = v["wait"].as_u64().map(|n| n as u32);
                                let _ = evt_tx.send(match v["nonce"].as_str() {
                                    Some(nonce) if nonce.starts_with("rep-") => HomeEvent::ReportRefused {
                                        nonce: nonce.to_string(),
                                        code,
                                        wait,
                                    },
                                    Some(nonce) if nonce.starts_with("block-") => HomeEvent::BlockRefused(nonce.to_string()),
                                    Some(nonce) => HomeEvent::SayRefused {
                                        nonce: nonce.to_string(),
                                        code,
                                        wait,
                                    },
                                    None => HomeEvent::Error(code),
                                });
                            }
                            _ => {}
                        }
                    }
                    WsMessage::Ping(p) => {
                        let _ = sink.send(WsMessage::Pong(p)).await;
                    }
                    WsMessage::Pong(_) => {
                        awaiting_pong_since = None;
                    }
                    WsMessage::Close(cf) => {
                        if let Some(frame) = cf {
                            if u16::from(frame.code) == 4002u16 {
                                let _ = evt_tx.send(HomeEvent::Revoked);
                                return Ok(HomeOutcome::Revoked);
                            }
                        }
                        break;
                    }
                    _ => {}
                }
            }
        }
    }
    Ok(HomeOutcome::Disconnected)
}

fn parse_push_phones(v: &serde_json::Value) -> (u32, u32) {
    let ios = v["ios"].as_u64().unwrap_or(0) as u32;
    let android = v["android"].as_u64().unwrap_or(0) as u32;
    (ios, android)
}

pub(crate) fn parse_home_notes_frame(v: &serde_json::Value) -> HomeEvent {
    let with = v["with"].as_str().unwrap_or("").to_string();
    let notes = parse_vec_lossy(&v["notes"], "note");
    let more = v["more"].as_bool().unwrap_or(false);
    let newer = v["newer"].as_bool().unwrap_or(false);
    let before = v["before"].as_u64();
    let after = v["after"].as_u64();
    HomeEvent::Notes {
        with,
        notes,
        more,
        newer,
        before,
        after,
    }
}

#[cfg(test)]
mod tests;
