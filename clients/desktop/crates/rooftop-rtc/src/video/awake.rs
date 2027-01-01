//! The computer stays awake while it shares: nobody touches it during a film, its screen would go to sleep, and the
//! picture of the share with it.

use std::time::{Duration, Instant};

/// Whether the screen is off or locked is asked this often.
const LOOK_EVERY: Duration = Duration::from_millis(500);

/// The screen stays on while this is kept. To be dropped on the thread that took it.
pub(super) struct KeepAwake {
    #[cfg(target_os = "macos")]
    assertion: Option<u32>,
}

impl KeepAwake {
    pub(super) fn acquire() -> Self {
        #[cfg(target_os = "windows")]
        unsafe {
            use windows_sys::Win32::System::Power::{
                ES_CONTINUOUS, ES_DISPLAY_REQUIRED, ES_SYSTEM_REQUIRED, SetThreadExecutionState,
            };
            SetThreadExecutionState(ES_CONTINUOUS | ES_DISPLAY_REQUIRED | ES_SYSTEM_REQUIRED);
        }
        Self {
            #[cfg(target_os = "macos")]
            assertion: mac::keep_screen_on(),
        }
    }
}

impl Drop for KeepAwake {
    fn drop(&mut self) {
        #[cfg(target_os = "windows")]
        unsafe {
            use windows_sys::Win32::System::Power::{ES_CONTINUOUS, SetThreadExecutionState};
            SetThreadExecutionState(ES_CONTINUOUS);
        }
        #[cfg(target_os = "macos")]
        if let Some(assertion) = self.assertion {
            mac::let_screen_sleep(assertion);
        }
    }
}

/// A Mac whose screen is off, or locked, gives no picture at all: the share waits for it. Windows keeps its pictures
/// coming, and its errors have their own way back.
#[derive(Default)]
pub(super) struct ScreenOff {
    looked: Option<Instant>,
    off: bool,
}

impl ScreenOff {
    pub(super) fn is_off(&mut self, now: Instant) -> bool {
        self.look(now, screen_is_off)
    }

    /// The capture has just ended: was it that? Asked at once.
    pub(super) fn is_off_now(&mut self) -> bool {
        self.looked = None;
        self.is_off(Instant::now())
    }

    fn look(&mut self, now: Instant, ask: impl FnOnce() -> bool) -> bool {
        if self.looked.is_none_or(|at| now.duration_since(at) >= LOOK_EVERY) {
            self.looked = Some(now);
            self.off = ask();
        }
        self.off
    }
}

fn screen_is_off() -> bool {
    #[cfg(target_os = "macos")]
    return mac::screen_is_off();
    #[cfg(not(target_os = "macos"))]
    false
}

#[cfg(target_os = "macos")]
mod mac {
    use core::ffi::{CStr, c_char, c_void};

    #[link(name = "IOKit", kind = "framework")]
    unsafe extern "C" {
        fn IOPMAssertionCreateWithName(kind: *const c_void, level: u32, name: *const c_void, id: *mut u32) -> i32;
        fn IOPMAssertionRelease(id: u32) -> i32;
    }
    #[link(name = "CoreGraphics", kind = "framework")]
    unsafe extern "C" {
        fn CGMainDisplayID() -> u32;
        fn CGDisplayIsAsleep(display: u32) -> u32;
        fn CGSessionCopyCurrentDictionary() -> *const c_void;
    }
    #[link(name = "CoreFoundation", kind = "framework")]
    unsafe extern "C" {
        static kCFBooleanTrue: *const c_void;
        fn CFStringCreateWithCString(alloc: *const c_void, text: *const c_char, encoding: u32) -> *const c_void;
        fn CFDictionaryGetValue(dictionary: *const c_void, key: *const c_void) -> *const c_void;
        fn CFRelease(cf: *const c_void);
    }

    const UTF8: u32 = 0x0800_0100;
    const LEVEL_ON: u32 = 255;

    /// Calls `with` with `text` as the system's own string. None: no memory for it.
    fn with_string<R>(text: &CStr, with: impl FnOnce(*const c_void) -> R) -> Option<R> {
        unsafe {
            let string = CFStringCreateWithCString(core::ptr::null(), text.as_ptr(), UTF8);
            if string.is_null() {
                return None;
            }
            let result = with(string);
            CFRelease(string);
            Some(result)
        }
    }

    pub(super) fn keep_screen_on() -> Option<u32> {
        let mut id = 0;
        let told = with_string(c"PreventUserIdleDisplaySleep", |kind| {
            with_string(c"Rooftop is sharing", |name| unsafe {
                IOPMAssertionCreateWithName(kind, LEVEL_ON, name, &mut id)
            })
        });
        if told.flatten() == Some(0) {
            return Some(id);
        }
        rooftop_core::diag::log("screen capture: the Mac does not promise to stay awake");
        None
    }

    pub(super) fn let_screen_sleep(assertion: u32) {
        unsafe { IOPMAssertionRelease(assertion) };
    }

    pub(super) fn screen_is_off() -> bool {
        if unsafe { CGDisplayIsAsleep(CGMainDisplayID()) } != 0 {
            return true;
        }
        let session = unsafe { CGSessionCopyCurrentDictionary() };
        if session.is_null() {
            return false;
        }
        let locked = with_string(c"CGSSessionScreenIsLocked", |key| unsafe {
            CFDictionaryGetValue(session, key) == kCFBooleanTrue
        });
        unsafe { CFRelease(session) };
        locked == Some(true)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_screen_is_looked_at_twice_a_second_not_at_every_picture() {
        let (mut screen, start) = (ScreenOff::default(), Instant::now());
        assert!(screen.look(start, || true));
        assert!(screen.look(start + Duration::from_millis(16), || panic!("asked at each picture")));
        assert!(!screen.look(start + LOOK_EVERY, || false));
    }
}
