//! The microphone, through cpal.

use crate::Mic;
use crate::feedback::Feed;
use cpal::traits::{DeviceTrait, HostTrait, StreamTrait};
use cpal::{ErrorKind, FromSample, Sample, SampleFormat, SizedSample};
use std::sync::mpsc::{Receiver, Sender};
use std::time::Duration;

/// A microphone that opened and gives nothing for this long gives nothing at all.
pub(crate) const SILENT: Duration = Duration::from_secs(4);

/// Open for as long as it lives. Must be dropped on the thread that opened it.
pub(crate) struct Open {
    _stream: cpal::Stream,
    pub rate: u32,
    pub channels: u16,
}

fn state_of(error: &cpal::Error) -> Mic {
    match error.kind() {
        ErrorKind::PermissionDenied => Mic::Denied,
        _ => Mic::Unavailable,
    }
}

/// `wanted` turns false when the person gave up while the system was asking.
pub(crate) fn open(
    name: Option<&str>,
    line: &Sender<Feed>,
    sound: &Receiver<Feed>,
    wanted: &dyn Fn() -> bool,
) -> Result<Open, Mic> {
    let host = cpal::default_host();
    let named = name.and_then(|name| {
        host.input_devices()
            .ok()?
            .find(|d| d.description().is_ok_and(|d| d.name() == name))
    });
    let device = named
        .or_else(|| host.default_input_device())
        .ok_or(Mic::Unavailable)?;
    #[cfg(target_os = "macos")]
    match permission::state() {
        permission::State::Granted => {}
        permission::State::Refused => return Err(Mic::Denied),
        permission::State::NotAsked => {
            // Opening the device is what makes the system ask. Until the person answers it gives
            // silence, and may go on after a yes: it is opened again then.
            let asking = start(&device, line)?;
            loop {
                if !wanted() {
                    return Err(Mic::Off);
                }
                match permission::state() {
                    permission::State::Granted => break,
                    permission::State::Refused => return Err(Mic::Denied),
                    permission::State::NotAsked => {}
                }
                match sound.recv_timeout(Duration::from_millis(100)) {
                    Ok(Feed::Samples(s)) if s.iter().any(|s| *s != 0.0) => return Ok(asking),
                    Ok(Feed::Broken(why)) => return Err(why),
                    _ => {}
                }
            }
        }
    }
    #[cfg(not(target_os = "macos"))]
    let _ = (sound, wanted);
    start(&device, line)
}

fn start(device: &cpal::Device, line: &Sender<Feed>) -> Result<Open, Mic> {
    let config = device.default_input_config().map_err(|e| state_of(&e))?;
    let (rate, channels) = (config.sample_rate(), config.channels());
    let format = config.sample_format();
    let config = config.config();
    let stream = match format {
        SampleFormat::F32 => stream::<f32>(device, config, line),
        SampleFormat::I16 => stream::<i16>(device, config, line),
        SampleFormat::U16 => stream::<u16>(device, config, line),
        SampleFormat::I24 => stream::<cpal::I24>(device, config, line),
        SampleFormat::I32 => stream::<i32>(device, config, line),
        _ => return Err(Mic::Unavailable),
    }
    .map_err(|e| state_of(&e))?;
    stream.play().map_err(|e| state_of(&e))?;
    Ok(Open {
        _stream: stream,
        rate,
        channels,
    })
}

fn stream<T>(
    device: &cpal::Device,
    config: cpal::StreamConfig,
    line: &Sender<Feed>,
) -> Result<cpal::Stream, cpal::Error>
where
    T: SizedSample,
    f32: FromSample<T>,
{
    let (samples, errors) = (line.clone(), line.clone());
    device.build_input_stream(
        config,
        move |data: &[T], _: &cpal::InputCallbackInfo| {
            let data = data.iter().map(|s| f32::from_sample(*s)).collect();
            let _ = samples.send(Feed::Samples(data));
        },
        move |error| match error.kind() {
            // The stream goes on after these.
            ErrorKind::Xrun | ErrorKind::RealtimeDenied | ErrorKind::DeviceChanged => {}
            _ => {
                let _ = errors.send(Feed::Broken(state_of(&error)));
            }
        },
        None,
    )
}

/// What macOS says about this app and the microphone. Reading it asks the person nothing.
#[cfg(target_os = "macos")]
mod permission {
    use objc2::msg_send;
    use objc2::runtime::{AnyClass, AnyObject};

    #[link(name = "AVFoundation", kind = "framework")]
    unsafe extern "C" {
        static AVMediaTypeAudio: Option<&'static AnyObject>;
    }

    pub enum State {
        NotAsked,
        Refused,
        Granted,
    }

    pub fn state() -> State {
        let Some(class) = AnyClass::get(c"AVCaptureDevice") else {
            return State::Granted;
        };
        // SAFETY: a class method that takes an AVMediaType and returns an NSInteger.
        let status: isize =
            unsafe { msg_send![class, authorizationStatusForMediaType: AVMediaTypeAudio] };
        match status {
            0 => State::NotAsked,
            3 => State::Granted,
            _ => State::Refused,
        }
    }
}
