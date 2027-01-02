//! The pieces every screen is built from: how they look, what the mouse does to them, the name a screen reader says.
//! They know neither rooms nor messages: the screen puts them together and says what a click does.
//! Before drawing a button, a cross, a window's frame, a badge or a switch, look here
//! (`shared/pieces.test.ts` counts the ones made by hand).

pub mod badge;
pub mod button;
pub mod modal;
pub mod moving;
pub mod settings;
