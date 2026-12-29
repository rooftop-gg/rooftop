//! Where a stream goes: the device chosen, a Bluetooth card switched and restored, latency.
use super::*;

#[derive(Debug, Clone)]
pub(super) enum ResolvedTarget {
    SystemDefault,
    Node {
        node_name: String,
        label: String,
        is_bluetooth: bool,
        bt_card_name: Option<String>,
        open_how: &'static str,
    },
    StrictMissing,
}

pub(super) fn resolve_target(
    devices: &[PipeWireDevice],
    wanted: &str,
    strict_missing: bool,
) -> ResolvedTarget {
    let trimmed = wanted.trim();
    if is_legacy_system_default_alias(trimmed) {
        return ResolvedTarget::SystemDefault;
    }
    if let Some(dev) = devices.iter().find(|d| {
        d.label.eq_ignore_ascii_case(trimmed)
            || (!d.node_name.is_empty() && d.node_name == trimmed)
    }) {
        return ResolvedTarget::Node {
            node_name: dev.node_name.clone(),
            label: dev.label.clone(),
            is_bluetooth: dev.is_bluetooth,
            bt_card_name: dev.bt_card_name.clone(),
            open_how: "mic_open_saved",
        };
    }
    // Bluetooth sinks/sources change suffix (`.1` <-> `.2`, A2DP <-> HFP) across profile switches;
    // match by normalized 12-hex BlueZ MAC before falling back so saved BT outputs stay bound.
    if let Some(wanted_mac) = bluez_mac_key(trimmed) {
        let mut mac_matches: Vec<&PipeWireDevice> = devices
            .iter()
            .filter(|d| {
                !d.node_name.is_empty()
                    && bluez_mac_key(&d.node_name).as_deref() == Some(wanted_mac.as_str())
            })
            .collect();
        if mac_matches.len() == 1 {
            let dev = mac_matches.pop().unwrap();
            return ResolvedTarget::Node {
                node_name: dev.node_name.clone(),
                label: dev.label.clone(),
                is_bluetooth: dev.is_bluetooth,
                bt_card_name: dev.bt_card_name.clone(),
                open_how: "mic_rebound_label",
            };
        }
    }
    let wanted_norm = normalize_mic_name(trimmed);
    if !wanted_norm.is_empty() && !is_generic_mic_name(&wanted_norm) {
        let mut matches: Vec<&PipeWireDevice> = devices
            .iter()
            .filter(|d| normalize_mic_name(&d.label) == wanted_norm)
            .collect();
        if matches.len() == 1 {
            let dev = matches.pop().unwrap();
            return ResolvedTarget::Node {
                node_name: dev.node_name.clone(),
                label: dev.label.clone(),
                is_bluetooth: dev.is_bluetooth,
                bt_card_name: dev.bt_card_name.clone(),
                open_how: "mic_rebound_label",
            };
        }
    }
    if strict_missing {
        ResolvedTarget::StrictMissing
    } else {
        ResolvedTarget::SystemDefault
    }
}

/// If a Bluetooth headset has no `bluez_input.*` source yet (WirePlumber autoswitch disabled),
/// switch its BlueZ card to wideband HFP (mSBC, falling back to CVSD) and wait for the source.
/// Returns `(activated_device, restore_card_name)` so the caller can restore A2DP after capture.
pub(super) fn activate_bt_card_and_wait(card_name: &str, stop: &AtomicBool) -> Option<(PipeWireDevice, String)> {
    let mac = bluez_mac_key(card_name)?;
    let mut switched = false;
    for profile in ["headset-head-unit", "headset-head-unit-cvsd"] {
        if let Ok(status) = std::process::Command::new("pactl")
            .args(["set-card-profile", card_name, profile])
            .status()
        {
            if status.success() {
                switched = true;
                break;
            }
        }
    }
    if !switched {
        return None;
    }
    let deadline = Instant::now() + Duration::from_millis(2000);
    while Instant::now() < deadline && !stop.load(Ordering::Relaxed) {
        if let Some(list) = list_devices() {
            if let Some(dev) = list.inputs.into_iter().find(|d| {
                !d.node_name.is_empty() && bluez_mac_key(&d.node_name).as_deref() == Some(&mac)
            }) {
                return Some((dev, card_name.to_string()));
            }
        }
        std::thread::sleep(Duration::from_millis(120));
    }
    restore_bt_card_a2dp(card_name);
    None
}

pub(super) struct RestoreBtCardGuard(pub(super) Option<String>);

impl Drop for RestoreBtCardGuard {
    fn drop(&mut self) {
        if let Some(card) = self.0.take() {
            restore_bt_card_a2dp(&card);
        }
    }
}

pub(super) fn restore_bt_card_a2dp(card_name: &str) {
    for profile in ["a2dp-sink", "a2dp-sink-sbc_xq", "a2dp-sink-sbc"] {
        if let Ok(status) = std::process::Command::new("pactl")
            .args(["set-card-profile", card_name, profile])
            .status()
        {
            if status.success() {
                break;
            }
        }
    }
}

pub(super) fn set_stream_target(props: &mut pw::properties::PropertiesBox, target: &str) {
    // `target.object` is canonical since PipeWire 0.3.64; `node.target` preserves explicit device
    // routing on older PipeWire 0.3.48-0.3.63 hosts (e.g. Ubuntu 22.04) where `target.object` is ignored.
    props.insert("target.object", target);
    props.insert("node.target", target);
}

pub(super) fn set_explicit_output_target(props: &mut pw::properties::PropertiesBox, target: &str) {
    set_stream_target(props, target);
    // Prevent WirePlumber from silently redirecting an explicit speaker selection (e.g. Bluetooth earbuds)
    // to another sink while Rooftop's UI reports the chosen device as active. If the target vanishes or
    // transitions profiles, PipeWire reports an error and Rooftop cleanly re-resolves or falls back.
    props.insert("node.dont-fallback", "true");
    props.insert("node.dont-reconnect", "true");
}

/// PipeWire output quantum requested for `rooftop-speaker`.
/// Wired USB/PCI sinks run cleanly at 10 ms (`480/48000`), whereas BlueZ5 A2DP sinks drop HCI packets
/// and terminate the media transport (`Missing completion reports`) when forced down to 10 ms;
/// 40 ms (`1920/48000` = 4 exact 10 ms voice frames) keeps Bluetooth playback rock-solid.
pub(super) fn pipewire_output_latency(is_bluetooth: bool) -> &'static str {
    if is_bluetooth {
        "1920/48000"
    } else {
        "480/48000"
    }
}

pub(super) fn is_bluetooth_output_node(target_node: Option<&str>, resolved_bt: bool, outputs: &[PipeWireDevice]) -> bool {
    if resolved_bt {
        return true;
    }
    if let Some(node) = target_node {
        return node.starts_with("bluez_") || bluez_mac_key(node).is_some();
    }
    // System Default: if the highest-priority PipeWire sink is a Bluetooth headset, avoid forcing
    // a 10 ms quantum that destabilizes A2DP even when no explicit output was pinned.
    outputs.first().is_some_and(|d| d.is_bluetooth)
}

pub(super) fn is_transient_pw_target_error(msg: &str) -> bool {
    let low = msg.to_ascii_lowercase();
    low.contains("no target node") || low.contains("target not found") || low.contains("unlinked")
}
