//! A microphone as the system lists it, and which one it uses when none is chosen.

use cpal::{DeviceType, InterfaceType, traits::{DeviceTrait, HostTrait}};

use super::{device_name, name::{classify_mic_label, is_safe_unknown_combo_input, normalize_mic_name, typed_stand_in_rank}};

pub(in crate::audio) struct Input<D> {
    pub(in crate::audio) device: D,
    /// Empty when the system gives none.
    pub(in crate::audio) name: String,
    /// What the system says it is, and how it is plugged in.
    pub(in crate::audio) kind: DeviceType,
    pub(in crate::audio) interface: InterfaceType,
}

impl Input<cpal::Device> {
    pub(in crate::audio) fn of(device: cpal::Device) -> Self {
        let about = device.description().ok();
        Self {
            name: about.as_ref().map(|d| d.name().trim().to_string()).unwrap_or_default(),
            kind: about.as_ref().map(|d| d.device_type()).unwrap_or_default(),
            interface: about.map(|d| d.interface_type()).unwrap_or_default(),
            device,
        }
    }
}

impl<D> Input<D> {
    /// How likely someone speaks into it. None for what is not a voice.
    pub(in crate::audio) fn rank(&self) -> Option<(u8, u8)> {
        typed_stand_in_rank(&self.name, self.kind, self.interface)
    }

    /// The system does not always say it: then its name does, or it is a headset it cannot place, or it plays
    /// (`outputs`) and nothing in its name tells of a cable.
    pub(in crate::audio) fn is_bluetooth(&self, outputs: &dyn Fn() -> Vec<String>) -> bool {
        match self.interface {
            InterfaceType::Bluetooth => true,
            InterfaceType::Unknown | InterfaceType::Virtual => {
                let name = normalize_mic_name(&self.name);
                classify_mic_label(&self.name) == "bluetooth"
                    || self.kind == DeviceType::Headset
                    || (!is_safe_unknown_combo_input(&name) && outputs().contains(&name))
            }
            _ => false,
        }
    }
}

/// The names of what plays, as `normalize_mic_name` gives them.
pub(in crate::audio) fn output_names(host: &cpal::Host) -> Vec<String> {
    let outputs = host.output_devices().into_iter().flatten();
    let names = outputs.filter_map(|d| device_name(&d).map(|name| normalize_mic_name(&name)));
    names.filter(|name| !name.is_empty()).collect()
}

/// The one the system keeps for calls, or the general one when it keeps none. Windows often keeps the headset just
/// connected: a Bluetooth one, whose microphone lowers the sound, gives way to a general one that is a real microphone.
pub(in crate::audio) fn system_input<D>(
    for_calls: Option<Input<D>>,
    general: impl FnOnce() -> Option<Input<D>>,
    outputs: &dyn Fn() -> Vec<String>,
) -> Option<Input<D>> {
    match for_calls {
        Some(for_calls) if for_calls.is_bluetooth(outputs) => general()
            .filter(|general| general.rank().is_some() && !general.is_bluetooth(outputs))
            .or(Some(for_calls)),
        Some(for_calls) => Some(for_calls),
        None => general(),
    }
}
