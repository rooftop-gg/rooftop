//! The picture of a screen that a game holds in exclusive fullscreen (Windows).
//!
//! Such a game does not go through the desktop: Windows Graphics Capture and GDI give black, or
//! nothing, and libwebrtc leaves its screen out of its list. Desktop duplication, asked of the
//! graphics card that owns the screen, does give it (measured on Counter-Strike 2: black with the
//! others, the game with this one).
//!
//! A shared window is only ever read this way while it holds the screen itself and is in front:
//! nothing else is on that screen then. The pointer is not in these pictures.

use super::desktop_capture::Grab;
use super::pixels::packed4_to_scaled_i420;
use livekit::webrtc::video_frame::{I420Buffer, VideoBuffer};
use std::time::{Duration, Instant};
use windows::Win32::Foundation::{HMODULE, HWND, RECT};
use windows::Win32::Graphics::Direct3D::D3D_DRIVER_TYPE_UNKNOWN;
use windows::Win32::Graphics::Direct3D11::{
    D3D11_CPU_ACCESS_READ, D3D11_CREATE_DEVICE_BGRA_SUPPORT, D3D11_MAP_READ,
    D3D11_MAPPED_SUBRESOURCE, D3D11_SDK_VERSION, D3D11_TEXTURE2D_DESC, D3D11_USAGE_STAGING,
    D3D11CreateDevice, ID3D11Device, ID3D11DeviceContext, ID3D11Texture2D,
};
use windows::Win32::Graphics::Dxgi::Common::{
    DXGI_FORMAT_B8G8R8A8_UNORM, DXGI_MODE_ROTATION_IDENTITY, DXGI_MODE_ROTATION_UNSPECIFIED,
    DXGI_SAMPLE_DESC,
};
use windows::Win32::Graphics::Dxgi::{
    CreateDXGIFactory1, DXGI_ERROR_WAIT_TIMEOUT, DXGI_OUTDUPL_FRAME_INFO, IDXGIAdapter1,
    IDXGIFactory1, IDXGIOutput1, IDXGIOutputDuplication, IDXGIResource,
};
use windows::Win32::Graphics::Gdi::{
    GetMonitorInfoW, MONITOR_DEFAULTTONEAREST, MONITORINFOEXW, MonitorFromWindow,
};
use windows::Win32::UI::Shell::{QUNS_RUNNING_D3D_FULL_SCREEN, SHQueryUserNotificationState};
use windows::Win32::UI::WindowsAndMessaging::{GetForegroundWindow, GetWindowRect};
use windows::core::Interface;

/// A game that runs has a new picture well before this: longer would hold the capture's beat.
const NEW_PICTURE_WITHIN_MS: u32 = 5;
/// The screen is lost for a moment when the game changes its size: asked again this often.
const ASK_AGAIN_EVERY: Duration = Duration::from_millis(250);

fn name_of(device: &[u16]) -> String {
    let len = device.iter().position(|&c| c == 0).unwrap_or(device.len());
    String::from_utf16_lossy(&device[..len])
}

/// Whether a window as large as this fills its screen.
fn fills(window: &RECT, screen: &RECT) -> bool {
    window.left <= screen.left
        && window.top <= screen.top
        && window.right >= screen.right
        && window.bottom >= screen.bottom
        && screen.right > screen.left
        && screen.bottom > screen.top
}

/// The device name (`\\.\DISPLAY1`) of the screen this window fills, if it does.
fn screen_filled_by(window: HWND) -> Option<String> {
    let mut at = RECT::default();
    unsafe { GetWindowRect(window, &mut at) }.ok()?;
    let mut info = MONITORINFOEXW::default();
    info.monitorInfo.cbSize = std::mem::size_of::<MONITORINFOEXW>() as u32;
    let monitor = unsafe { MonitorFromWindow(window, MONITOR_DEFAULTTONEAREST) };
    if !unsafe { GetMonitorInfoW(monitor, &mut info as *mut _ as *mut _) }.as_bool() {
        return None;
    }
    fills(&at, &info.monitorInfo.rcMonitor).then(|| name_of(&info.szDevice))
}

/// The screen held right now by the game in front, in exclusive fullscreen.
fn held_screen() -> Option<(HWND, String)> {
    if unsafe { SHQueryUserNotificationState() }.ok()? != QUNS_RUNNING_D3D_FULL_SCREEN {
        return None;
    }
    let front = unsafe { GetForegroundWindow() };
    if front.is_invalid() {
        return None;
    }
    Some((front, screen_filled_by(front)?))
}

/// The screen this window holds in exclusive fullscreen, if it is the one in front that does.
pub(super) fn screen_held_by(window_id: u64) -> Option<String> {
    held_screen()
        .filter(|(front, _)| front.0 as usize as u32 as u64 == window_id)
        .map(|(_, screen)| screen)
}

/// Whether a game holds this screen in exclusive fullscreen.
pub(super) fn is_held(screen: &str) -> bool {
    held_screen().is_some_and(|(_, held)| held == screen)
}

/// The duplication of one screen, with what it takes to read its pictures.
struct Session {
    device: ID3D11Device,
    context: ID3D11DeviceContext,
    duplication: IDXGIOutputDuplication,
    /// The copy the processor can read, kept from one picture to the next.
    readable: Option<(ID3D11Texture2D, u32, u32)>,
}

impl Session {
    fn open(screen: &str) -> Option<Self> {
        let factory: IDXGIFactory1 = unsafe { CreateDXGIFactory1() }.ok()?;
        for a in 0.. {
            let Ok(adapter) = (unsafe { factory.EnumAdapters1(a) }) else {
                break;
            };
            for o in 0.. {
                let Ok(output) = (unsafe { adapter.EnumOutputs(o) }) else {
                    break;
                };
                let is_it = unsafe { output.GetDesc() }
                    .is_ok_and(|desc| name_of(&desc.DeviceName) == screen);
                if is_it {
                    return Self::on(&adapter, &output.cast().ok()?);
                }
            }
        }
        None
    }

    /// Only the card that owns the screen can duplicate it.
    fn on(adapter: &IDXGIAdapter1, output: &IDXGIOutput1) -> Option<Self> {
        let (mut device, mut context) = (None, None);
        unsafe {
            D3D11CreateDevice(
                adapter,
                D3D_DRIVER_TYPE_UNKNOWN,
                HMODULE::default(),
                D3D11_CREATE_DEVICE_BGRA_SUPPORT,
                None,
                D3D11_SDK_VERSION,
                Some(&mut device),
                None,
                Some(&mut context),
            )
        }
        .ok()?;
        let device: ID3D11Device = device?;
        let duplication = unsafe { output.DuplicateOutput(&device) }.ok()?;
        // A screen turned on its side is given lying down: left to the other ways.
        let turned = unsafe { duplication.GetDesc() }.Rotation;
        if turned != DXGI_MODE_ROTATION_IDENTITY && turned != DXGI_MODE_ROTATION_UNSPECIFIED {
            return None;
        }
        Some(Self {
            device,
            context: context?,
            duplication,
            readable: None,
        })
    }

    /// Copies the newest picture where the processor can read it. `Ok(false)`: nothing new.
    fn take(&mut self) -> windows::core::Result<bool> {
        let mut info = DXGI_OUTDUPL_FRAME_INFO::default();
        let mut resource: Option<IDXGIResource> = None;
        match unsafe {
            self.duplication.AcquireNextFrame(NEW_PICTURE_WITHIN_MS, &mut info, &mut resource)
        } {
            Err(e) if e.code() == DXGI_ERROR_WAIT_TIMEOUT => return Ok(false),
            other => other?,
        }
        // Without a time of its own, only the pointer moved.
        let copied = match resource {
            Some(r) if info.LastPresentTime != 0 => self.copy(&r).map(|()| true),
            _ => Ok(false),
        };
        unsafe { self.duplication.ReleaseFrame() }?;
        copied
    }

    fn copy(&mut self, resource: &IDXGIResource) -> windows::core::Result<()> {
        let picture: ID3D11Texture2D = resource.cast()?;
        let mut desc = D3D11_TEXTURE2D_DESC::default();
        unsafe { picture.GetDesc(&mut desc) };
        if !matches!(&self.readable, Some((_, w, h)) if (*w, *h) == (desc.Width, desc.Height)) {
            let wanted = D3D11_TEXTURE2D_DESC {
                Width: desc.Width,
                Height: desc.Height,
                MipLevels: 1,
                ArraySize: 1,
                // What `DuplicateOutput` always gives, whatever the game draws in.
                Format: DXGI_FORMAT_B8G8R8A8_UNORM,
                SampleDesc: DXGI_SAMPLE_DESC { Count: 1, Quality: 0 },
                Usage: D3D11_USAGE_STAGING,
                CPUAccessFlags: D3D11_CPU_ACCESS_READ.0 as u32,
                ..Default::default()
            };
            let mut made = None;
            unsafe { self.device.CreateTexture2D(&wanted, None, Some(&mut made)) }?;
            self.readable = made.map(|t| (t, desc.Width, desc.Height));
        }
        if let Some((readable, _, _)) = &self.readable {
            unsafe { self.context.CopyResource(readable, &picture) };
        }
        Ok(())
    }

    /// The picture copied last, scaled, with the height it had.
    fn read(&self, max_w: u32, max_h: u32, scratch: &mut Vec<u8>) -> Option<(I420Buffer, u32)> {
        let (readable, w, h) = self.readable.as_ref()?;
        let mut mapped = D3D11_MAPPED_SUBRESOURCE::default();
        unsafe { self.context.Map(readable, 0, D3D11_MAP_READ, 0, Some(&mut mapped)) }.ok()?;
        let i420 = readable_len(mapped.RowPitch, *w, *h).filter(|_| !mapped.pData.is_null()).and_then(|len| {
            let raw = unsafe { std::slice::from_raw_parts(mapped.pData as *const u8, len) };
            packed4_to_scaled_i420(raw, mapped.RowPitch, *w, *h, max_w, max_h, true, scratch)
        });
        unsafe { self.context.Unmap(readable, 0) };
        Some((i420?, *h))
    }
}

/// The bytes of a picture that may be read: its last row may stop at its last pixel. `None` for a picture
/// without any pixel, or with rows too short for it.
fn readable_len(row: u32, w: u32, h: u32) -> Option<usize> {
    let line = w as usize * 4;
    (w > 0 && h > 0 && row as usize >= line).then(|| row as usize * (h as usize - 1) + line)
}

/// Reads one screen while a game holds it.
pub(super) struct HeldScreen {
    screen: String,
    /// Set for a shared window: the only one whose pictures may go out.
    window: Option<u64>,
    max_w: u32,
    max_h: u32,
    session: Option<Session>,
    asked_at: Instant,
    last: Option<(I420Buffer, u32)>,
    scratch: Vec<u8>,
}

impl HeldScreen {
    pub(super) fn open(screen: String, window: Option<u64>, max_w: u32, max_h: u32) -> Option<Self> {
        let session = Session::open(&screen)?;
        Some(Self {
            screen,
            window,
            max_w,
            max_h,
            session: Some(session),
            asked_at: Instant::now(),
            last: None,
            scratch: Vec::new(),
        })
    }

    /// Whether the game still holds the screen: once it does not, the usual capture is right.
    pub(super) fn still_held(&self) -> bool {
        match self.window {
            Some(id) => screen_held_by(id).as_deref() == Some(self.screen.as_str()),
            None => is_held(&self.screen),
        }
    }

    pub(super) fn grab(&mut self) -> Grab {
        let asked = Instant::now();
        if self.session.is_none() {
            if asked.duration_since(self.asked_at) < ASK_AGAIN_EVERY {
                return Grab::Temporary;
            }
            self.asked_at = asked;
            self.session = Session::open(&self.screen);
        }
        let Some(session) = self.session.as_mut() else {
            return Grab::Temporary;
        };
        let new = match session.take() {
            Ok(new) => new,
            Err(_) => {
                self.session = None;
                return Grab::Temporary;
            }
        };
        // Asked after the picture was taken: one of the desktop behind a game that has just gone
        // down never leaves in the name of the game.
        if self.window.is_some() && !self.still_held() {
            return Grab::Temporary;
        }
        let taken = Instant::now();
        if new
            && let Some(read) = self
                .session
                .as_ref()
                .and_then(|session| session.read(self.max_w, self.max_h, &mut self.scratch))
        {
            self.last = Some(read);
        }
        // Nothing new is not an absence: a game that waits keeps its picture.
        let Some((picture, source_height)) = self.last.as_mut() else {
            return Grab::Temporary;
        };
        let (w, h) = (picture.width() as i32, picture.height() as i32);
        Grab::Frame {
            i420: picture.scale(w, h),
            source_height: *source_height,
            capture: taken.duration_since(asked),
            convert: taken.elapsed(),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn rect(left: i32, top: i32, right: i32, bottom: i32) -> RECT {
        RECT { left, top, right, bottom }
    }

    #[test]
    fn only_a_window_over_the_whole_screen_can_hold_it() {
        let screen = rect(0, 0, 1280, 960);
        assert!(fills(&rect(0, 0, 1280, 960), &screen));
        assert!(fills(&rect(-8, -8, 1288, 968), &screen), "borders past the edges");
        assert!(!fills(&rect(0, 0, 1280, 920), &screen), "the taskbar is in view");
        assert!(!fills(&rect(1280, 0, 2560, 960), &screen), "on the next screen");
        assert!(!fills(&rect(0, 0, 0, 0), &rect(0, 0, 0, 0)));
    }

    #[test]
    fn a_picture_without_any_pixel_is_not_read() {
        assert_eq!(readable_len(5120, 1280, 960), Some(5120 * 960));
        assert_eq!(readable_len(5376, 1280, 960), Some(5376 * 959 + 5120), "rows longer than the picture");
        assert_eq!(readable_len(5120, 1280, 0), None);
        assert_eq!(readable_len(5120, 0, 960), None);
        assert_eq!(readable_len(5116, 1280, 960), None, "rows too short");
    }

    #[test]
    fn a_device_name_stops_at_its_zero() {
        let mut device = [0u16; 32];
        for (to, c) in device.iter_mut().zip(r"\\.\DISPLAY1".encode_utf16()) {
            *to = c;
        }
        assert_eq!(name_of(&device), r"\\.\DISPLAY1");
    }

    #[test]
    fn a_window_that_is_not_there_holds_nothing() {
        assert_eq!(screen_held_by(0), None);
        assert_eq!(screen_held_by(u64::MAX), None);
        assert!(!is_held("no such screen"));
        assert!(HeldScreen::open("no such screen".into(), None, 1280, 720).is_none());
    }
}
