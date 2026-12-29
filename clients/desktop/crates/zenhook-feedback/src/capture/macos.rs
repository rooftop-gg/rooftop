//! macOS: the window server's image of one window. Reading one's own needs no permission,
//! where ScreenCaptureKit would ask the person to let the app record their screen.

use super::{Frame, NotPossible};
use objc2::rc::Retained;
use objc2::runtime::AnyObject;
use objc2::{MainThreadMarker, msg_send};
use objc2_core_foundation::{
    CFDictionary, CFNumber, CFRetained, CFString, CFType, CGPoint, CGRect, CGSize,
};
use objc2_core_graphics::{
    CGBitmapContextCreate, CGColorSpace, CGContext, CGImage, CGWindowListCopyWindowInfo,
    CGWindowListOption, kCGWindowOwnerPID,
};
use std::ffi::{c_char, c_void};
use std::ptr::NonNull;

/// The window alone, without its shadow, at the resolution it is drawn.
const IGNORE_FRAMING: u32 = 1;
const BEST_RESOLUTION: u32 = 8;
/// Red, green, blue, then alpha already applied.
const RGBA: u32 = 1 | (4 << 12);

type CreateImage =
    unsafe extern "C-unwind" fn(CGRect, CGWindowListOption, u32, u32) -> Option<NonNull<CGImage>>;

/// Looked up when needed: Apple marks the function as old, and an app linked to it would not
/// start on a system that no longer has it.
fn create_image() -> Option<CreateImage> {
    unsafe extern "C" {
        fn dlsym(handle: *mut c_void, name: *const c_char) -> *mut c_void;
    }
    const ANYWHERE: *mut c_void = -2isize as *mut c_void;
    // SAFETY: the name ends with a zero, and the type is the documented one of that function.
    unsafe {
        let found = dlsym(ANYWHERE, c"CGWindowListCreateImage".as_ptr());
        (!found.is_null()).then(|| std::mem::transmute::<*mut c_void, CreateImage>(found))
    }
}

/// The window server's own word on whose window this is.
fn owner(number: u32) -> Option<i32> {
    let list = CGWindowListCopyWindowInfo(CGWindowListOption::OptionIncludingWindow, number)?;
    // SAFETY: documented as an array of dictionaries with text keys.
    let list = unsafe { list.cast_unchecked::<CFDictionary<CFString, CFType>>() };
    // SAFETY: a constant of the system.
    let pid = list.get(0)?.get(unsafe { kCGWindowOwnerPID })?;
    pid.downcast_ref::<CFNumber>()?.as_i32()
}

/// # Safety
/// `view` is a live `NSView`.
pub(super) unsafe fn capture(view: NonNull<c_void>) -> Result<Frame, NotPossible> {
    if MainThreadMarker::new().is_none() {
        return Err(NotPossible::WrongThread);
    }
    // SAFETY: a live view on the main thread, and AppKit's documented signatures.
    let (visible, number): (bool, isize) = unsafe {
        let view: &AnyObject = view.cast().as_ref();
        let window: Option<Retained<AnyObject>> = msg_send![view, window];
        let window = window.ok_or(NotPossible::Hidden)?;
        (
            msg_send![&*window, isVisible],
            msg_send![&*window, windowNumber],
        )
    };
    let number = u32::try_from(number).ok().filter(|n| visible && *n > 0);
    let number = number.ok_or(NotPossible::Hidden)?;
    if owner(number) != i32::try_from(std::process::id()).ok() {
        return Err(NotPossible::NotOurs);
    }
    let create = create_image().ok_or(NotPossible::Unsupported)?;
    let of_the_window = CGRect {
        origin: CGPoint {
            x: f64::INFINITY,
            y: f64::INFINITY,
        },
        size: CGSize {
            width: 0.0,
            height: 0.0,
        },
    };
    // SAFETY: the null rectangle means the bounds of the window; the image is ours to release.
    let image = unsafe {
        create(
            of_the_window,
            CGWindowListOption::OptionIncludingWindow,
            number,
            IGNORE_FRAMING | BEST_RESOLUTION,
        )
        .map(|i| CFRetained::from_raw(i))
    }
    .ok_or(NotPossible::Hidden)?;

    let (width, height) = (CGImage::width(Some(&image)), CGImage::height(Some(&image)));
    if width == 0 || height == 0 {
        return Err(NotPossible::Hidden);
    }
    let mut rgba = vec![0u8; width * height * 4];
    let space = CGColorSpace::new_device_rgb();
    // SAFETY: `rgba` holds `height` rows of `width * 4` bytes and outlives the context.
    let context = unsafe {
        CGBitmapContextCreate(
            rgba.as_mut_ptr().cast(),
            width,
            height,
            8,
            width * 4,
            space.as_deref(),
            RGBA,
        )
    }
    .ok_or_else(|| NotPossible::Failed("no drawing context".into()))?;
    let whole = CGRect {
        origin: CGPoint { x: 0.0, y: 0.0 },
        size: CGSize {
            width: width as f64,
            height: height as f64,
        },
    };
    CGContext::draw_image(Some(&context), whole, Some(&image));
    drop(context);
    Ok(Frame {
        width: width as u32,
        height: height as u32,
        rgba,
    })
}
