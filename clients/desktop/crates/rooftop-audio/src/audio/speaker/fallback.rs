//! Finds the closest speaker that works when the system's one does not.

use cpal::traits::{DeviceTrait, HostTrait};

use crate::audio::device::{device_name, name::is_real_audio_device};

fn fallback_output_device_rank(broken_name: &str, candidate_name: &str) -> u8 {
    let cand_low = candidate_name.to_ascii_lowercase();
    let is_hfp = cand_low.contains("hands-free")
        || cand_low.contains("hands free")
        || cand_low.contains("hfp")
        || cand_low.contains("ag audio");
    let extract_tokens = |s: &str| -> Vec<String> {
        s.to_ascii_lowercase()
            .split(|c: char| !c.is_ascii_alphanumeric())
            .filter(|w| {
                w.len() >= 3
                    && !matches!(
                        *w,
                        "casque"
                            | "headphones"
                            | "headset"
                            | "speakers"
                            | "speaker"
                            | "haut"
                            | "parleurs"
                            | "stereo"
                            | "audio"
                            | "device"
                            | "default"
                            | "hands"
                            | "free"
                            | "hfp"
                            | "a2dp"
                            | "usb"
                            | "bluetooth"
                    )
            })
            .map(str::to_string)
            .collect()
    };
    let broken_tokens = extract_tokens(broken_name);
    let cand_tokens = extract_tokens(candidate_name);
    let shares_model = !broken_tokens.is_empty()
        && broken_tokens.iter().any(|bt| cand_tokens.iter().any(|ct| ct == bt));

    if shares_model && is_hfp {
        0
    } else if shares_model {
        1
    } else if is_real_audio_device(candidate_name) && !is_hfp {
        2
    } else if is_real_audio_device(candidate_name) {
        3
    } else {
        4
    }
}

pub(super) fn find_working_fallback_output_device(
    host: &cpal::Host,
    broken_name: &str,
) -> Option<(cpal::Device, String, cpal::SupportedStreamConfig)> {
    let devs = host.output_devices().ok()?;
    let mut best: Option<(u8, cpal::Device, String, cpal::SupportedStreamConfig)> = None;
    for dev in devs {
        let name = device_name(&dev).unwrap_or_default();
        if name.is_empty() || name == broken_name {
            continue;
        }
        let Ok(cfg) = dev.default_output_config() else {
            continue;
        };
        let rank = fallback_output_device_rank(broken_name, &name);
        if best.as_ref().is_none_or(|(best_rank, _, _, _)| rank < *best_rank) {
            best = Some((rank, dev, name, cfg));
            if rank == 0 {
                break;
            }
        }
    }
    best.map(|(_, dev, name, cfg)| (dev, name, cfg))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn output_health_fallback_ranking_prefers_matching_bt_hands_free() {
        let broken = "Casque (WH-1000XM4 Stereo)";
        let r_hfp = fallback_output_device_rank(broken, "Casque (WH-1000XM4 Hands-Free AG Audio)");
        let r_spk = fallback_output_device_rank(broken, "Speakers (Realtek(R) Audio)");
        let r_other_hfp = fallback_output_device_rank(broken, "Headset (AirPods Hands-Free)");
        assert_eq!(r_hfp, 0);
        assert!(r_hfp < r_spk);
        assert!(r_spk < r_other_hfp);
    }
}
