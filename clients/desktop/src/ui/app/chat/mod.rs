//! Messages: reading, writing, sending, finding them.
pub(crate) mod attachments;
mod composer;
mod history;
mod images;
mod inbox;
pub(in crate::ui) mod media;
mod message_actions;
pub(in crate::ui) mod outbox;
pub(in crate::ui) mod scroll;
mod search;
mod send;
pub(in crate::ui) mod suggestions;
mod toasts;
mod translate;
mod unread;
pub(in crate::ui) mod viewer;
mod wizz;
