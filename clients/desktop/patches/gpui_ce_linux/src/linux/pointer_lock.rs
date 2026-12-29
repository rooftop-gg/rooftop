use std::{
    cell::RefCell,
    sync::{
        Arc,
        atomic::{AtomicBool, Ordering},
    },
};

/// Callback receiving relative pointer motion `(dx, dy)` in logical pixels
/// (unaccelerated on Wayland, scale-adjusted relative window motion on X11)
/// while OS pointer lock is active.
pub type PointerDeltaCallback = Arc<dyn Fn(f64, f64) + Send + Sync>;

type PointerLockHandler = Box<dyn FnMut(bool, Option<PointerDeltaCallback>) -> bool>;

static POINTER_LOCKED: AtomicBool = AtomicBool::new(false);

thread_local! {
    static HANDLER: RefCell<Option<PointerLockHandler>> = const { RefCell::new(None) };
}

pub(crate) fn register_pointer_lock_handler(handler: PointerLockHandler) {
    POINTER_LOCKED.store(false, Ordering::SeqCst);
    HANDLER.with(|cell| {
        *cell.borrow_mut() = Some(handler);
    });
}

pub(crate) fn clear_pointer_lock_handler() {
    POINTER_LOCKED.store(false, Ordering::SeqCst);
    HANDLER.with(|cell| {
        *cell.borrow_mut() = None;
    });
}

pub(crate) fn mark_pointer_locked() {
    POINTER_LOCKED.store(true, Ordering::SeqCst);
}

pub(crate) fn mark_pointer_unlocked() {
    POINTER_LOCKED.store(false, Ordering::SeqCst);
}

/// Locks or unlocks the OS pointer on the currently focused Linux window (Wayland
/// `zwp_pointer_constraints_v1` + `zwp_relative_pointer_manager_v1`, or X11 pointer grab+warp).
/// Must be called from the main GPUI UI thread.
pub fn set_pointer_lock(locked: bool, on_delta: Option<PointerDeltaCallback>) -> bool {
    let ok = HANDLER.with(|cell| {
        let mut guard = cell.borrow_mut();
        match guard.as_mut() {
            Some(handler) => handler(locked, on_delta),
            None => false,
        }
    });
    if !locked || !ok {
        POINTER_LOCKED.store(false, Ordering::SeqCst);
    }
    ok
}

/// Returns true while the Linux backend currently holds an active OS pointer lock.
pub fn is_pointer_locked() -> bool {
    POINTER_LOCKED.load(Ordering::SeqCst)
}
