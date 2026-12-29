#![cfg(any(target_os = "linux", target_os = "freebsd"))]
mod linux;

pub use linux::{PointerDeltaCallback, current_platform, is_pointer_locked, linux_platform, set_pointer_lock};
