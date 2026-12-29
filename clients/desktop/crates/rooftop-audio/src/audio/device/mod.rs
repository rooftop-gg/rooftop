//! Microphones and speakers: the ones there are, and the one the system would pick.

pub(super) mod input;
pub(super) mod name;
pub(super) mod saved;
pub(super) mod stream;

use cpal::traits::{DeviceTrait, HostTrait};

use input::{Input, output_names, system_input};
use name::{is_real_audio_device, match_device_index, prioritize_default_devices};

/// The microphone or the speaker Windows keeps for calls: its id and its name.
#[cfg(not(target_os = "windows"))]
fn communications_endpoint(_is_capture: bool) -> Option<(String, String)> {
    None
}

/// The microphone or the speaker Windows keeps for calls: its id and its name.
#[cfg(target_os = "windows")]
fn communications_endpoint(is_capture: bool) -> Option<(String, String)> {
    use windows::Win32::Foundation::{PROPERTYKEY, RPC_E_CHANGED_MODE};
    use windows::Win32::Media::Audio::{
        IMMDeviceEnumerator, MMDeviceEnumerator, eCapture, eCommunications, eRender,
    };
    use windows::Win32::System::Com::{
        CLSCTX_ALL, COINIT_APARTMENTTHREADED, CoCreateInstance, CoInitializeEx, CoTaskMemFree,
        CoUninitialize, STGM_READ,
    };
    use windows_core::GUID;

    struct ComGuard(bool);
    impl Drop for ComGuard {
        fn drop(&mut self) {
            if self.0 {
                unsafe { CoUninitialize() };
            }
        }
    }

    const PKEY_DEVICE_FRIENDLY_NAME: PROPERTYKEY = PROPERTYKEY {
        fmtid: GUID::from_u128(0xa45c254e_df1c_4efd_8020_67d146a850e0),
        pid: 14,
    };

    // Match cpal's STA (COINIT_APARTMENTTHREADED) COM model so threads shared with WASAPI
    // never trip a threading-model mismatch; still accept RPC_E_CHANGED_MODE on MTA threads.
    let hr = unsafe { CoInitializeEx(None, COINIT_APARTMENTTHREADED) };
    let need_uninit = if hr.is_ok() {
        true
    } else if hr == RPC_E_CHANGED_MODE {
        false
    } else {
        return None;
    };
    let _com = ComGuard(need_uninit);

    let flow = if is_capture { eCapture } else { eRender };
    let enumerator: IMMDeviceEnumerator =
        unsafe { CoCreateInstance(&MMDeviceEnumerator, None, CLSCTX_ALL) }.ok()?;
    let device = unsafe { enumerator.GetDefaultAudioEndpoint(flow, eCommunications) }.ok()?;
    let raw_id = unsafe { device.GetId() }.ok()?;
    let id = unsafe { raw_id.to_string() };
    unsafe { CoTaskMemFree(Some(raw_id.0.cast())) };
    let store = unsafe { device.OpenPropertyStore(STGM_READ) }.ok()?;
    let val = unsafe { store.GetValue(&PKEY_DEVICE_FRIENDLY_NAME) }.ok()?;
    Some((id.ok()?, val.to_string().trim().to_string()))
}

/// The microphone Windows keeps for calls, which is not always its general one.
pub(super) fn communications_input(host: &cpal::Host) -> Option<cpal::Device> {
    let (id, _) = communications_endpoint(true)?;
    host.input_devices().ok()?.find(|d| d.id().is_ok_and(|found| found.id() == id))
}

/// The name the system gives to a device.
pub(crate) fn device_name(device: &cpal::Device) -> Option<String> {
    device.description().ok().map(|d| d.name().to_string())
}

/// The device with this name. True when only the number Windows gives to a socket changed, which is
/// accepted as long as one single device fits.
pub(super) fn find_device(
    devices: Option<impl Iterator<Item = cpal::Device>>,
    wanted: &str,
    is_generic: fn(&str) -> bool,
) -> Option<(cpal::Device, bool)> {
    let mut devices: Vec<cpal::Device> = devices?.collect();
    let names: Vec<String> = devices.iter().map(|d| device_name(d).unwrap_or_default()).collect();
    let (found, renamed) = match_device_index(wanted, &names, is_generic)?;
    Some((devices.swap_remove(found), renamed))
}

/// The system's microphone, for a call as for a voice message: the one Windows keeps for calls, or the
/// general one (`system_input`), also when that one cannot be used.
pub fn resolve_default_input_device(host: &cpal::Host) -> Option<cpal::Device> {
    let for_calls = communications_input(host).filter(|device| device.default_input_config().is_ok());
    let general = || general_input_device(host).map(Input::of);
    system_input(for_calls.map(Input::of), general, &|| output_names(host)).map(|input| input.device)
}

/// Resolves the OS default input device to a concrete enumerated `cpal::Device` on Windows.
///
/// Workaround for `cpal` 0.18 WASAPI bug (RustAudio/cpal#1402): `host.default_input_device()`
/// returns a virtual `DeviceHandle::DefaultInput` that activates via `ActivateAudioInterfaceAsync`
/// and registers a `DefaultDeviceMonitor` (`IMMNotificationClient`). When a Bluetooth headset or
/// HDMI monitor disconnects/reconnects, MMDevAPI runs that callback on Windows thread-pool
/// threads where cpal's `com_initialized()` pins the thread to STA, causing subsequent
/// `ActivateAudioInterfaceAsync` calls to fail permanently with `RPC_E_CHANGED_MODE`
/// (`os error -2147417850`). Resolving to a concrete `DeviceHandle::Specific` via `Device::id()`
/// (with name fallback) uses `IMMDevice::Activate` directly and avoids both the thread-pool taint
/// and `ActivateAudioInterfaceAsync`; our own 2 s default-device polling still follows OS switches.
pub(super) fn general_input_device(host: &cpal::Host) -> Option<cpal::Device> {
    let default = host.default_input_device()?;
    #[cfg(target_os = "windows")]
    let default = find_same_device(&default, host.input_devices().ok()).unwrap_or(default);
    Some(default)
}

/// The same for the output.
pub(super) fn resolve_default_output_device(host: &cpal::Host) -> Option<cpal::Device> {
    let default = host.default_output_device()?;
    #[cfg(target_os = "windows")]
    let default = find_same_device(&default, host.output_devices().ok()).unwrap_or(default);
    Some(default)
}

/// The device of the list with the same id, or else the same name.
#[cfg(target_os = "windows")]
fn find_same_device(
    wanted: &cpal::Device,
    devices: Option<impl Iterator<Item = cpal::Device>>,
) -> Option<cpal::Device> {
    let name_of = |d: &cpal::Device| device_name(d).map(|n| n.trim().to_string()).filter(|n| !n.is_empty());
    let mut devices: Vec<cpal::Device> = devices?.collect();
    let found = wanted
        .id()
        .ok()
        .and_then(|id| devices.iter().position(|d| d.id().ok().as_ref() == Some(&id)))
        .or_else(|| {
            let name = name_of(wanted)?;
            devices.iter().position(|d| name_of(d).as_ref() == Some(&name))
        })?;
    Some(devices.swap_remove(found))
}

pub fn list_audio_devices() -> (Vec<String>, Vec<String>) {
    #[cfg(target_os = "linux")]
    if let Some(devs) = crate::pipewire_audio::list_audio_devices() {
        return devs;
    }
    let host = cpal::default_host();
    let names = |devices: Vec<cpal::Device>, default: Option<cpal::Device>, is_capture: bool| {
        let mut names: Vec<String> = Vec::new();
        for name in devices.iter().filter_map(device_name) {
            let name = name.trim();
            if is_real_audio_device(name) && !names.iter().any(|x| x.eq_ignore_ascii_case(name)) {
                names.push(name.to_string());
            }
        }
        let general = default.as_ref().and_then(device_name);
        let for_calls = communications_endpoint(is_capture).map(|(_, name)| name);
        // First the one that is opened when none is chosen.
        let used = if is_capture { resolve_default_input_device(&host) } else { None };
        let system = [used.as_ref().and_then(device_name), general, for_calls];
        let mut names = prioritize_default_devices(names, &system.each_ref().map(Option::as_deref));
        names.truncate(48);
        names
    };
    let inputs = host.input_devices().map(Iterator::collect).unwrap_or_default();
    let outputs = host.output_devices().map(Iterator::collect).unwrap_or_default();
    (
        names(inputs, host.default_input_device(), true),
        names(outputs, host.default_output_device(), false),
    )
}
