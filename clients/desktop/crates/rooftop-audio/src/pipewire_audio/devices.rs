//! The audio devices PipeWire knows: listed, named, Bluetooth cards told apart.
use super::*;

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct PipeWireDevice {
    pub label: String,
    pub node_name: String,
    pub is_bluetooth: bool,
    /// Set when a connected Bluetooth headset card exposes HFP but WirePlumber autoswitch is off
    /// so no `bluez_input.*` node exists until the card profile is switched to headset mode.
    pub bt_card_name: Option<String>,
    pub priority: i32,
}

#[derive(Debug, Clone, Default)]
pub struct PipeWireDeviceList {
    pub inputs: Vec<PipeWireDevice>,
    pub outputs: Vec<PipeWireDevice>,
    /// True when the running PipeWire daemon is >= 0.3.49 so `pw_buffer.requested` is valid.
    pub supports_requested: bool,
}

pub fn parse_pw_version(raw: &str) -> (u32, u32, u32) {
    let mut parts = raw.trim().split('.');
    let parse = |s: Option<&str>| -> u32 {
        s.and_then(|p| {
            let digits: String = p.chars().take_while(|c| c.is_ascii_digit()).collect();
            digits.parse::<u32>().ok()
        })
        .unwrap_or(0)
    };
    (parse(parts.next()), parse(parts.next()), parse(parts.next()))
}

pub fn pw_supports_requested(version: &str) -> bool {
    parse_pw_version(version) >= (0, 3, 49)
}

#[derive(Debug, Clone)]
pub(super) struct RawNodeEntry {
    pub(super) node_name: String,
    pub(super) description: String,
    pub(super) media_class: String,
    pub(super) is_bluetooth: bool,
    pub(super) priority: i32,
}

#[derive(Debug, Clone)]
pub(super) struct RawBtCard {
    pub(super) card_name: String,
    pub(super) alias: String,
    pub(super) mac_key: String,
}

/// Normalize a BlueZ node/card/address string to a 12-hex-digit lowercase MAC key.
pub fn bluez_mac_key(raw: &str) -> Option<String> {
    let body = raw
        .strip_prefix("bluez_input.")
        .or_else(|| raw.strip_prefix("bluez_output."))
        .or_else(|| raw.strip_prefix("bluez_card."))
        .unwrap_or(raw);
    let head = body.split('.').next()?;
    let hex: String = head
        .chars()
        .filter(|c| c.is_ascii_hexdigit())
        .map(|c| c.to_ascii_lowercase())
        .collect();
    (hex.len() == 12).then_some(hex)
}

/// Strip noisy Linux ALSA/PipeWire channel-layout suffixes while keeping hardware identity intact.
pub fn format_pw_label(raw: &str) -> String {
    let cleaned = raw
        .trim()
        .replace(" Analog Stereo", "")
        .replace(" Analog Mono", "")
        .replace(" Digital Stereo (IEC958)", "")
        .replace(" Digital Stereo (HDMI)", "")
        .replace(" Multichannel", "");
    let trimmed = cleaned.trim();
    let without_mono = trimmed
        .strip_suffix(" Mono")
        .filter(|s| !s.trim().is_empty())
        .unwrap_or(trimmed);
    without_mono.trim().to_string()
}

/// Legacy ALSA/Pulse virtual routing aliases stored in older Rooftop configs map to System Default
/// once native PipeWire audio is active.
pub fn is_legacy_system_default_alias(name: &str) -> bool {
    let low = name.trim().to_ascii_lowercase();
    low.is_empty()
        || matches!(
            low.as_str(),
            "default"
                | "sysdefault"
                | "pipewire"
                | "pulse"
                | "pipewire sound server"
                | "pulseaudio sound server"
                | "default audio device"
                | "default alsa output (currently pipewire media server)"
                | "micro système"
        )
}

pub(super) fn finalize_device_list(raw: Vec<RawNodeEntry>, bt_cards: Vec<RawBtCard>) -> PipeWireDeviceList {
    let mut raw_inputs: Vec<PipeWireDevice> = Vec::new();
    let mut raw_outputs: Vec<PipeWireDevice> = Vec::new();
    let mut seen_input_bt_macs: HashSet<String> = HashSet::new();

    for entry in raw {
        let name_low = entry.node_name.to_ascii_lowercase();
        if name_low.is_empty()
            || name_low.ends_with(".monitor")
            || name_low.starts_with("rooftop-")
            || name_low.contains("rooftop-screen-cap")
        {
            continue;
        }
        let label = format_pw_label(&entry.description);
        if label.is_empty() {
            continue;
        }
        match entry.media_class.as_str() {
            "Audio/Source" | "Audio/Source/Virtual" => {
                if is_loopback_input_name(&label) || is_loopback_input_name(&entry.node_name) {
                    continue;
                }
                if entry.is_bluetooth {
                    if let Some(mac) = bluez_mac_key(&entry.node_name) {
                        seen_input_bt_macs.insert(mac);
                    }
                }
                raw_inputs.push(PipeWireDevice {
                    label,
                    node_name: entry.node_name,
                    is_bluetooth: entry.is_bluetooth,
                    bt_card_name: None,
                    priority: entry.priority,
                });
            }
            "Audio/Sink" => {
                raw_outputs.push(PipeWireDevice {
                    label,
                    node_name: entry.node_name,
                    is_bluetooth: entry.is_bluetooth,
                    bt_card_name: None,
                    priority: entry.priority,
                });
            }
            _ => {}
        }
    }

    for card in bt_cards {
        if !seen_input_bt_macs.contains(&card.mac_key) {
            let label = format_pw_label(&card.alias);
            if !label.is_empty() {
                raw_inputs.push(PipeWireDevice {
                    label,
                    node_name: String::new(),
                    is_bluetooth: true,
                    bt_card_name: Some(card.card_name),
                    priority: 1800,
                });
            }
        }
    }

    let dedup_and_sort = |mut list: Vec<PipeWireDevice>| -> Vec<PipeWireDevice> {
        list.sort_by(|a, b| {
            b.priority
                .cmp(&a.priority)
                .then_with(|| a.label.to_ascii_lowercase().cmp(&b.label.to_ascii_lowercase()))
                .then_with(|| a.node_name.cmp(&b.node_name))
        });
        let mut counts: HashMap<String, usize> = HashMap::new();
        for d in &list {
            *counts.entry(d.label.to_ascii_lowercase()).or_insert(0) += 1;
        }
        let mut seen: HashMap<String, usize> = HashMap::new();
        for d in &mut list {
            let key = d.label.to_ascii_lowercase();
            if counts.get(&key).copied().unwrap_or(0) > 1 {
                let idx = seen.entry(key).or_insert(0);
                *idx += 1;
                if *idx > 1 {
                    d.label = format!("{} ({})", d.label, *idx);
                }
            }
        }
        list.truncate(48);
        list
    };

    PipeWireDeviceList {
        inputs: dedup_and_sort(raw_inputs),
        outputs: dedup_and_sort(raw_outputs),
        supports_requested: false,
    }
}

/// Enumerate live PipeWire audio sources and sinks directly through the native registry.
/// Returns `None` when PipeWire is unavailable so callers fall back to ALSA/`cpal`.
pub fn list_devices() -> Option<PipeWireDeviceList> {
    if init_pipewire_once().is_err() {
        return None;
    }
    let main_loop = MainLoopRc::new(None).ok()?;
    let context = ContextRc::new(&main_loop, None).ok()?;
    let core = context.connect_rc(None).ok()?;
    let registry = core.get_registry().ok()?;

    let raw_nodes: Rc<RefCell<Vec<RawNodeEntry>>> = Rc::new(RefCell::new(Vec::new()));
    let bt_cards: Rc<RefCell<Vec<RawBtCard>>> = Rc::new(RefCell::new(Vec::new()));
    let core_version: Rc<RefCell<String>> = Rc::new(RefCell::new(String::new()));
    let done = Rc::new(Cell::new(false));

    let nodes_cb = raw_nodes.clone();
    let cards_cb = bt_cards.clone();
    let _reg_listener = registry
        .add_listener_local()
        .global(move |global| {
            let Some(props) = global.props else {
                return;
            };
            match global.type_ {
                ObjectType::Node => {
                    let Some(media_class) = props.get("media.class") else {
                        return;
                    };
                    if !matches!(
                        media_class,
                        "Audio/Source" | "Audio/Source/Virtual" | "Audio/Sink"
                    ) {
                        return;
                    }
                    let node_name = props.get("node.name").unwrap_or("").trim().to_string();
                    let description = props
                        .get("node.description")
                        .or_else(|| props.get("device.description"))
                        .or_else(|| props.get("node.nick"))
                        .or_else(|| props.get("node.name"))
                        .unwrap_or("")
                        .trim()
                        .to_string();
                    let is_bluetooth = props.get("device.bus") == Some("bluetooth")
                        || props.get("device.api") == Some("bluez5")
                        || node_name.starts_with("bluez_");
                    let priority = props
                        .get("priority.session")
                        .and_then(|s| s.parse::<i32>().ok())
                        .unwrap_or(0);
                    nodes_cb.borrow_mut().push(RawNodeEntry {
                        node_name,
                        description,
                        media_class: media_class.to_string(),
                        is_bluetooth,
                        priority,
                    });
                }
                ObjectType::Device => {
                    if props.get("device.api") != Some("bluez5") {
                        return;
                    }
                    let form = props.get("device.form-factor").unwrap_or("");
                    let icon = props.get("api.bluez5.icon").unwrap_or("");
                    if !matches!(form, "headset" | "hands-free") && icon != "audio-headset" {
                        return;
                    }
                    let card_name = props.get("device.name").unwrap_or("").trim().to_string();
                    let mac_src = props
                        .get("api.bluez5.address")
                        .unwrap_or(card_name.as_str());
                    let Some(mac_key) = bluez_mac_key(mac_src) else {
                        return;
                    };
                    let alias = props
                        .get("device.alias")
                        .or_else(|| props.get("device.description"))
                        .unwrap_or("")
                        .trim()
                        .to_string();
                    if !card_name.is_empty() && !alias.is_empty() {
                        cards_cb.borrow_mut().push(RawBtCard {
                            card_name,
                            alias,
                            mac_key,
                        });
                    }
                }
                _ => {}
            }
        })
        .register();

    let pending = core.sync(0).ok()?;
    let done_cb = done.clone();
    let loop_done = main_loop.clone();
    let ver_cb = core_version.clone();
    let _core_listener = core
        .add_listener_local()
        .info(move |info| {
            *ver_cb.borrow_mut() = info.version().to_string();
        })
        .done(move |id, seq| {
            if id == pw::core::PW_ID_CORE && seq == pending {
                done_cb.set(true);
                loop_done.quit();
            }
        })
        .register();

    // Safety cap: keep registry enumeration crisp so UI refreshes never stall on a wedged daemon.
    let loop_timeout = main_loop.clone();
    let done_timeout = done.clone();
    let timer = main_loop.loop_().add_timer(move |_| {
        done_timeout.set(true);
        loop_timeout.quit();
    });
    let _ = timer.update_timer(Some(Duration::from_millis(350)), None);

    while !done.get() {
        main_loop.run();
    }

    let nodes = raw_nodes.borrow().clone();
    let cards = bt_cards.borrow().clone();
    let mut list = finalize_device_list(nodes, cards);
    list.supports_requested = pw_supports_requested(&core_version.borrow());
    Some(list)
}

/// Return clean `(inputs, outputs)` display names when PipeWire is available.
pub fn list_audio_devices() -> Option<(Vec<String>, Vec<String>)> {
    let list = list_devices()?;
    if list.inputs.is_empty() && list.outputs.is_empty() {
        return None;
    }
    Some((
        list.inputs.into_iter().map(|d| d.label).collect(),
        list.outputs.into_iter().map(|d| d.label).collect(),
    ))
}
