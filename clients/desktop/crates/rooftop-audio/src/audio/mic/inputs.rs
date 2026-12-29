//! The microphones there are and how one opens: the system's, or made-up ones in the tests.

use cpal::traits::{DeviceTrait, HostTrait};
use std::sync::{Arc, atomic::{AtomicU32, Ordering}, mpsc::SyncSender};

use crate::audio::device::{
    communications_input, general_input_device, input::{Input, output_names}, stream::Heartbeat,
};

/// Where an open microphone gives its sound. Several can be open, and only the one on the air is sent.
#[derive(Clone)]
pub(super) struct Outlet {
    pub(super) tx: SyncSender<Vec<f32>>,
    on_air: Arc<AtomicU32>,
    number: u32,
}

impl Outlet {
    pub(super) fn new(tx: SyncSender<Vec<f32>>) -> Self {
        Self { tx, on_air: Arc::default(), number: 0 }
    }

    /// The one of another microphone, not on the air.
    pub(super) fn next(&mut self) -> Self {
        self.number += 1;
        self.clone()
    }

    pub(super) fn take_air(&self) {
        self.on_air.store(self.number, Ordering::Release);
    }

    pub(super) fn is_on_air(&self) -> bool {
        self.on_air.load(Ordering::Acquire) == self.number
    }

    pub(super) fn send(&self, sound: &[f32]) {
        if self.is_on_air() {
            let _ = self.tx.try_send(sound.to_vec());
        }
    }
}

pub(super) trait Inputs {
    type Device;
    type Stream;

    fn list(&self) -> Vec<Input<Self::Device>>;
    /// The one the system keeps for calls, when it has one.
    fn for_calls(&self) -> Option<Input<Self::Device>>;
    /// The one it picks for everything else.
    fn general(&self) -> Option<Input<Self::Device>>;
    /// The names of what plays, to tell a Bluetooth headset.
    fn outputs(&self) -> Vec<String>;
    /// Does it at least say how it wants to be opened?
    fn is_usable(&self, device: &Self::Device) -> bool;
    /// Opens it and gives its sound to `outlet`. Tells what was opened, for the log.
    fn open(
        &self,
        device: &Self::Device,
        outlet: &Outlet,
    ) -> anyhow::Result<(Self::Stream, Arc<Heartbeat>, String)>;
    /// Is the system still asking the user whether the app may listen?
    fn is_permission_asked(&self) -> bool;
}

/// The microphones of this computer.
pub(super) struct SystemInputs;

impl Inputs for SystemInputs {
    type Device = cpal::Device;
    type Stream = cpal::Stream;

    fn list(&self) -> Vec<Input<cpal::Device>> {
        cpal::default_host().input_devices().into_iter().flatten().map(Input::of).collect()
    }

    fn for_calls(&self) -> Option<Input<cpal::Device>> {
        communications_input(&cpal::default_host()).map(Input::of)
    }

    fn general(&self) -> Option<Input<cpal::Device>> {
        general_input_device(&cpal::default_host()).map(Input::of)
    }

    fn outputs(&self) -> Vec<String> {
        output_names(&cpal::default_host())
    }

    fn is_usable(&self, device: &cpal::Device) -> bool {
        device.default_input_config().is_ok()
    }

    fn open(
        &self,
        device: &cpal::Device,
        outlet: &Outlet,
    ) -> anyhow::Result<(cpal::Stream, Arc<Heartbeat>, String)> {
        Ok(super::input::open(device, outlet)?)
    }

    #[cfg(not(target_os = "macos"))]
    fn is_permission_asked(&self) -> bool {
        false
    }

    #[cfg(target_os = "macos")]
    fn is_permission_asked(&self) -> bool {
        use objc2::{msg_send, runtime::{AnyClass, AnyObject}};

        #[link(name = "AVFoundation", kind = "framework")]
        unsafe extern "C" {
            static AVMediaTypeAudio: Option<&'static AnyObject>;
        }

        let Some(class) = AnyClass::get(c"AVCaptureDevice") else {
            return false;
        };
        // SAFETY: a class method that takes an AVMediaType and returns an NSInteger. It asks nothing.
        let status: isize = unsafe { msg_send![class, authorizationStatusForMediaType: AVMediaTypeAudio] };
        status == 0
    }
}
