//! Who may hold the keyboard while something sits over the window. While a window is open over the
//! app (a modal, the « C'était comment ? » card, or the feedback window between its screenshot and
//! its showing), the chat composer never takes the focus and never receives what is typed: the
//! letters belong to the window on top.

/// What is over the window right now.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct Overlays {
    /// A modal (feedback, pickers, settings of a room…) is shown.
    pub modal: Option<ModalOnTop>,
    /// The « C'était comment ? » card is shown.
    pub rate_card: bool,
    /// The feedback window is taking its screenshot (before it opens, or hidden for an extra one).
    pub feedback_pending: bool,
    /// A context menu is open.
    pub menu: bool,
    /// A dismissible window-level popover (message search, inbox, quick switcher) is open.
    pub popover: bool,
    /// A full-window startup or pre-install update gate is covering the app.
    pub system_gate: bool,
}

/// Which kind of modal is on top, as far as the keyboard goes.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum ModalOnTop {
    Feedback,
    /// The emoji / GIF / sound board opened from the composer: it writes into the composer, which
    /// may keep its focus, but a letter typed elsewhere does not start a chat message.
    ComposerBoard,
    Other,
}

/// Where the keyboard goes back when the chat composer took it while it should not.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Reclaim {
    FeedbackText,
    RateText,
    Root,
}

impl Overlays {
    /// Something over the window keeps the chat composer from taking the focus.
    pub fn blocks_chat(&self) -> bool {
        matches!(self.modal, Some(ModalOnTop::Feedback | ModalOnTop::Other))
            || self.rate_card
            || self.feedback_pending
            || self.system_gate
    }

    /// A letter typed with no text field focused may start a chat message.
    pub fn type_anywhere_to_chat(&self) -> bool {
        !self.blocks_chat() && !self.menu && !self.popover && self.modal.is_none()
    }

    /// True whenever any foreground popup, menu, modal, rating card, or system gate sits above the
    /// workspace and must suppress background hover toolbars and hover previews.
    pub fn suppresses_background_hover(&self) -> bool {
        self.modal.is_some()
            || self.rate_card
            || self.menu
            || self.popover
            || self.system_gate
    }

    /// The chat composer holds the focus while something is over it: where the focus goes back.
    pub fn reclaim(&self, chat_focused: bool) -> Option<Reclaim> {
        if !chat_focused || !self.blocks_chat() {
            return None;
        }
        Some(match (self.modal, self.rate_card) {
            (Some(ModalOnTop::Feedback), _) => Reclaim::FeedbackText,
            (Some(ModalOnTop::Other | ModalOnTop::ComposerBoard), _) => Reclaim::Root,
            (None, true) => Reclaim::RateText,
            // Between the screenshot and the feedback window: nobody types anywhere yet.
            (None, false) => Reclaim::Root,
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn nothing_over_the_window_lets_the_chat_type() {
        let o = Overlays::default();
        assert!(!o.blocks_chat());
        assert!(o.type_anywhere_to_chat());
        assert_eq!(o.reclaim(true), None);
    }

    #[test]
    fn open_feedback_keeps_the_chat_away_and_gives_the_keys_back() {
        let o = Overlays { modal: Some(ModalOnTop::Feedback), ..Default::default() };
        assert!(o.blocks_chat());
        assert!(!o.type_anywhere_to_chat());
        // « Tr » in the feedback, then a click or a repaint puts the composer in front: the rest goes back.
        assert_eq!(o.reclaim(true), Some(Reclaim::FeedbackText));
        assert_eq!(o.reclaim(false), None);
    }

    #[test]
    fn feedback_taking_its_screenshot_still_blocks_the_chat() {
        let o = Overlays { feedback_pending: true, ..Default::default() };
        assert!(o.blocks_chat());
        assert!(!o.type_anywhere_to_chat());
        assert_eq!(o.reclaim(true), Some(Reclaim::Root));
    }

    #[test]
    fn rate_card_and_other_modals_block_the_chat() {
        let card = Overlays { rate_card: true, ..Default::default() };
        assert_eq!(card.reclaim(true), Some(Reclaim::RateText));
        let other = Overlays { modal: Some(ModalOnTop::Other), ..Default::default() };
        assert_eq!(other.reclaim(true), Some(Reclaim::Root));
        // The feedback text wins over the card when both are up.
        let both = Overlays { modal: Some(ModalOnTop::Feedback), rate_card: true, ..Default::default() };
        assert_eq!(both.reclaim(true), Some(Reclaim::FeedbackText));
    }

    #[test]
    fn the_composer_board_leaves_the_composer_its_focus() {
        let o = Overlays { modal: Some(ModalOnTop::ComposerBoard), ..Default::default() };
        assert!(!o.blocks_chat());
        assert_eq!(o.reclaim(true), None);
        assert!(!o.type_anywhere_to_chat());
    }

    #[test]
    fn an_open_menu_stops_type_anywhere_but_not_the_composer() {
        let o = Overlays { menu: true, ..Default::default() };
        assert!(!o.blocks_chat());
        assert!(!o.type_anywhere_to_chat());
        assert!(o.suppresses_background_hover());
        assert_eq!(o.reclaim(true), None);
    }

    #[test]
    fn popovers_and_system_gates_suppress_background_hover_and_type_anywhere() {
        let pop = Overlays { popover: true, ..Default::default() };
        assert!(!pop.type_anywhere_to_chat());
        assert!(pop.suppresses_background_hover());

        let gate = Overlays { system_gate: true, ..Default::default() };
        assert!(gate.blocks_chat());
        assert!(!gate.type_anywhere_to_chat());
        assert!(gate.suppresses_background_hover());
    }
}
