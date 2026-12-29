//! The player on Linux: a real browser in a hidden screen of its own, whose picture is drawn inside the app,
//! or in a window of its own when there is no hidden screen.

mod app_window;
mod inline;
mod process;
mod profile;
mod x11;

pub use app_window::ManagedLinuxPlayer;
pub use inline::{ManagedLinuxInlineSurface, can_use_linux_inline_surface};
pub use process::{shutdown_all_watch_browsers_from_panic, shutdown_all_watch_browsers_sync};
pub use profile::reap_orphaned_watch_browsers;

#[cfg(test)]
static LINUX_SUPERVISOR_TEST_LOCK: parking_lot::Mutex<()> = parking_lot::Mutex::new(());
