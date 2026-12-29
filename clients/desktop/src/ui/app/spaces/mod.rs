//! Servers, channels and rooms, and who may do what in them.
pub(in crate::ui) mod add_server;
mod channels;
mod folders;
mod home_feed;
pub(in crate::ui) mod hosting;
mod invites;
mod moderation;
mod permissions;
pub(in crate::ui) use permissions::is_trusted_rooftop_host;
pub(in crate::ui) mod room_options;
mod room_prefs;
mod rooms;
mod server_assets;
mod servers;
