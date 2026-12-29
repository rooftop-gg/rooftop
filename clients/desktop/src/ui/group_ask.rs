//! What a group's panel asks before doing it: leaving, taking someone out, giving the group to them.
use super::*;

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum GroupAct {
    Leave,
    Remove(String),
    Give(String),
}

/// A question on screen, about one group.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct GroupAsk {
    pub group: String,
    pub what: GroupAct,
}

impl GroupAsk {
    /// The person it is about, if it is about someone.
    pub fn who(&self) -> Option<&str> {
        match &self.what {
            GroupAct::Leave => None,
            GroupAct::Remove(who) | GroupAct::Give(who) => Some(who),
        }
    }

    /// Still this group, the person still in it, and still mine to run.
    pub fn still_makes_sense(&self, g: &crate::home::DmGroup, me: Option<&str>) -> bool {
        self.group == g.id && self.who().is_none_or(|who| g.owner.as_deref() == me && g.people.iter().any(|p| p.id == who))
    }
}

impl RooftopApp {
    /// The one way to leave a group, take someone out or give it away: the panel asks first.
    pub fn ask_group(&mut self, ask: GroupAsk, cx: &mut Context<Self>) {
        if ask.what == GroupAct::Leave {
            // The question is taller than the button it replaces, at the very foot of the panel.
            self.dm_info_scroll.scroll_to_bottom();
        }
        self.group_ask = Some(ask);
        cx.notify();
    }

    /// « Quitter », « Retirer » or « Transférer » under the question.
    pub fn answer_group_ask(&mut self, cx: &mut Context<Self>) {
        let Some(GroupAsk { group, what }) = self.group_ask.take() else { return };
        let _ = self.home_cmd_tx.send(match what {
            GroupAct::Leave => HomeCommand::LeaveGroup(group),
            GroupAct::Remove(who) => HomeCommand::KickGroup { group, who },
            GroupAct::Give(to) => HomeCommand::TransferGroup { group, to },
        });
        cx.notify();
    }

    /// The panel beside a conversation goes, with what it was asking or renaming.
    pub fn close_info_panel(&mut self, cx: &mut Context<Self>) {
        self.group_ask = None;
        self.group_renaming = None;
        self.store.dm_info_panel = Some(false);
        self.store.save();
        cx.notify();
    }
}
