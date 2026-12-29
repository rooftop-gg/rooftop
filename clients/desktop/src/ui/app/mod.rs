//! What the main window does: `RooftopApp`'s methods, one file per area. Its state is in
//! `ui/state.rs`, its types in `ui/mod.rs`. A method that was private there is `pub(in crate::ui)` here: the same callers, ui and
//! everything inside it.
mod async_results;
pub(in crate::ui) mod chat;
mod connect;
pub(in crate::ui) mod e2ee;
mod feedback;
mod focus;
pub(in crate::ui) mod friends;
mod home_events;
mod media_events;
mod menus;
pub(in crate::ui) mod nav_history;
mod net_events;
mod preferences;
mod pump;
pub(in crate::ui) mod render;
mod resume;
mod shell_input;
pub(in crate::ui) mod sign_in;
pub(in crate::ui) mod spaces;
mod start;
mod updates;
pub(in crate::ui) mod voice;
pub(in crate::ui) mod window;
