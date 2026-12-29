//! Folders of servers in the rail: opening them, moving servers in and out, their name and colour.
use crate::store::{
    SPACE_FOLDER_NAME_MAX, SpaceDrop, SpaceRailItem, SpaceRef, SpaceSync, keep_hidden_spaces, move_in_space_rail, new_space_folder,
    out_of_space_folder, space_folder_of, space_layout, space_rail, space_sync, ungroup_spaces,
};
use crate::protocol::space_layout::SpaceLayout;
use crate::ui::*;

fn new_folder_id() -> String {
    format!("{:x}", std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map_or(0, |d| d.as_micros()))
}

impl RooftopApp {
    /// The servers the rail shows, the shared one included unless it was left. In no order.
    pub fn rail_spaces(&self) -> Vec<crate::home::SpaceEntry> {
        let mut spaces = self.spaces.clone();
        if self.has_rooftop_account() && !self.store.hub_left && !spaces.iter().any(|s| s.slug == "hub") {
            spaces.push(crate::home::SpaceEntry {
                slug: "hub".to_string(),
                name: "Rooftop".to_string(),
                kind: "recent".to_string(),
                talked: 0,
                added: 0,
                access: "public".to_string(),
                owner: None,
                icon: None,
                banner: None,
                unread: 0,
                mentions: 0,
            });
        }
        for cs in &self.store.custom_servers {
            spaces.push(crate::home::SpaceEntry {
                slug: cs.slug(),
                name: cs.name.clone(),
                kind: "custom".to_string(),
                talked: 0,
                added: cs.added_at_ms,
                access: "custom".to_string(),
                owner: None,
                icon: cs.icon.clone(),
                banner: cs.banner.clone(),
                unread: 0,
                mentions: 0,
            });
        }
        let mut seen = HashSet::new();
        spaces.retain(|s| self.space_url(&s.slug).is_some() && seen.insert(s.slug.clone()));
        spaces
    }

    /// The rail from top to bottom, folders included.
    pub fn rail_items(&self) -> Vec<SpaceRailItem> {
        let slugs: Vec<String> = self.rail_spaces().into_iter().map(|s| s.slug).collect();
        space_rail(&slugs, &self.store.space_order, &self.store.space_folders)
    }

    fn save_rail(&mut self, next: Option<Vec<SpaceRailItem>>) {
        // Before the list of servers came, the rail is not one's own yet.
        let Some(next) = next.filter(|_| !self.spaces.is_empty() || !self.store.custom_servers.is_empty()) else { return };
        let (order, folders) = space_layout(&keep_hidden_spaces(&next, &self.store.space_order, &self.store.space_folders));
        self.store.space_order = order;
        self.store.space_folders = folders;
        let kept: HashSet<&str> = self.store.space_folders.iter().map(|f| f.id.as_str()).collect();
        self.store.space_folders_open.retain(|id| kept.contains(id.as_str()));
        self.space_layout_changed();
    }

    /// The person changed the column: the account hears of it once they are done, or at the next connection.
    fn space_layout_changed(&mut self) {
        self.store.space_layout_changed = true;
        self.store.save();
        self.space_layout_due = Some(Instant::now() + Duration::from_millis(500));
    }

    pub(in crate::ui) fn send_space_layout_if_due(&mut self, now: Instant) {
        if self.space_layout_due.is_some_and(|due| due <= now) {
            self.space_layout_due = None;
            self.send_space_layout();
        }
    }

    fn send_space_layout(&self) {
        if !self.home_live {
            return;
        }
        // Never leak private local self-hosted server slugs (`ext:...`) to rooftop.gg Home sync.
        let order: Vec<String> = self
            .store
            .space_order
            .iter()
            .filter(|s| !crate::store::is_custom_space_slug(s))
            .cloned()
            .collect();
        let folders: Vec<crate::store::SpaceFolder> = self
            .store
            .space_folders
            .iter()
            .filter_map(|f| {
                let slugs: Vec<String> = f
                    .slugs
                    .iter()
                    .filter(|s| !crate::store::is_custom_space_slug(s))
                    .cloned()
                    .collect();
                if slugs.is_empty() {
                    None
                } else {
                    Some(crate::store::SpaceFolder { slugs, ..f.clone() })
                }
            })
            .collect();
        // An older server keeps the order alone: the folders stay on this device.
        let _ = self.home_cmd_tx.send(if self.space_layout_on_account {
            HomeCommand::SpaceLayout { order, folders }
        } else {
            HomeCommand::SpaceOrder(order)
        });
    }

    /// The column the account keeps, as the front desk says it.
    pub(in crate::ui) fn on_space_layout(&mut self, layout: SpaceLayout, welcome: bool) {
        if welcome || layout.folders.iter().any(|f| Some(&f.id) == self.space_folder_unsaid.as_ref()) {
            self.space_folder_unsaid = None;
        }
        self.take_space_layout(layout, welcome);
        self.close_gone_space_folder_settings();
    }

    /// A folder undone elsewhere takes its settings with it.
    fn close_gone_space_folder_settings(&mut self) {
        if let Some(ModalKind::SpaceFolder { id, .. }) = &self.active_modal
            && self.space_folder_unsaid.as_ref() != Some(id)
            && !self.store.space_folders.iter().any(|f| &f.id == id)
        {
            self.active_modal = None;
        }
    }

    fn take_space_layout(&mut self, layout: SpaceLayout, welcome: bool) {
        // A change made here is about to go: it is the last word.
        if !welcome && self.space_layout_due.is_some() {
            self.store.space_layout_at = self.store.space_layout_at.max(layout.at);
            self.store.save();
            return;
        }
        let what = space_sync(
            self.store.space_layout_at,
            self.store.space_layout_changed,
            layout.at,
            !layout.order.is_empty(),
            welcome,
            !self.store.space_order.is_empty(),
            !self.store.space_folders.is_empty(),
        );
        match what {
            SpaceSync::Keep => {}
            SpaceSync::Send => {
                self.space_layout_due = None;
                self.send_space_layout();
            }
            SpaceSync::Join => {
                self.space_layout_due = None;
                let local_custom: Vec<String> = self
                    .store
                    .space_order
                    .iter()
                    .filter(|s| crate::store::is_custom_space_slug(s))
                    .cloned()
                    .collect();
                self.store.space_order = layout.order;
                self.store.space_order.extend(local_custom);
                self.store.save();
                self.send_space_layout();
            }
            SpaceSync::Take => {
                self.space_layout_due = None;
                let local_custom: Vec<String> = self
                    .store
                    .space_order
                    .iter()
                    .filter(|s| crate::store::is_custom_space_slug(s))
                    .cloned()
                    .collect();
                let local_custom_folders: Vec<crate::store::SpaceFolder> = self
                    .store
                    .space_folders
                    .iter()
                    .filter_map(|f| {
                        let slugs: Vec<String> = f
                            .slugs
                            .iter()
                            .filter(|s| crate::store::is_custom_space_slug(s))
                            .cloned()
                            .collect();
                        if slugs.is_empty() {
                            None
                        } else {
                            Some(crate::store::SpaceFolder { slugs, ..f.clone() })
                        }
                    })
                    .collect();
                self.store.space_order = layout.order;
                self.store.space_order.extend(local_custom);
                self.store.space_folders = layout.folders;
                for cf in local_custom_folders {
                    if let Some(existing) = self.store.space_folders.iter_mut().find(|f| f.id == cf.id) {
                        for s in cf.slugs {
                            if !existing.slugs.contains(&s) {
                                existing.slugs.push(s);
                            }
                        }
                    } else {
                        self.store.space_folders.push(cf);
                    }
                }
                let kept: HashSet<&str> = self.store.space_folders.iter().map(|f| f.id.as_str()).collect();
                self.store.space_folders_open.retain(|id| kept.contains(id.as_str()));
                self.store.space_layout_at = layout.at;
                self.store.space_layout_changed = false;
                self.store.save();
            }
        }
    }

    /// Someone else on this computer: the column of the last one is not theirs.
    pub(in crate::ui) fn forget_space_layout(&mut self) {
        self.store.space_order.clear();
        self.store.space_folders.clear();
        self.store.space_folders_open.clear();
        self.store.space_layout_at = 0;
        self.store.space_layout_changed = false;
        self.space_layout_due = None;
        self.space_folder_unsaid = None;
        self.close_gone_space_folder_settings();
    }

    /// Saves the rail; a folder this change made has the id `new` and opens its settings at once, so it gets a name.
    fn save_rail_naming(&mut self, next: Option<Vec<SpaceRailItem>>, new: String, cx: &mut Context<Self>) {
        self.save_rail(next);
        if self.store.space_folders.iter().any(|f| f.id == new) {
            self.open_space_folder_settings(&new, cx);
            self.space_folder_unsaid = Some(new);
        }
    }

    /// `target` `None`: the end of the rail.
    pub fn move_in_rail(&mut self, dragged: &SpaceRef, target: Option<&SpaceRef>, place: SpaceDrop, cx: &mut Context<Self>) {
        let new = new_folder_id();
        let next = move_in_space_rail(&self.rail_items(), dragged, target, place, &new);
        self.save_rail_naming(next, new, cx);
    }

    pub fn move_folder_first(&mut self, id: &str, cx: &mut Context<Self>) {
        let first = match self.rail_items().first() {
            Some(SpaceRailItem::Server(slug)) => SpaceRef::Server(slug.clone()),
            Some(SpaceRailItem::Folder(f)) => SpaceRef::Folder(f.id.clone()),
            None => return,
        };
        self.move_in_rail(&SpaceRef::Folder(id.to_string()), Some(&first), SpaceDrop::Before, cx);
    }

    pub fn put_space_in_new_folder(&mut self, slug: &str, cx: &mut Context<Self>) {
        let new = new_folder_id();
        let next = new_space_folder(&self.rail_items(), slug, &new);
        self.save_rail_naming(next, new, cx);
    }

    pub fn take_space_out_of_folder(&mut self, slug: &str) {
        let next = out_of_space_folder(&self.rail_items(), slug);
        self.save_rail(next);
    }

    pub fn ungroup_space_folder(&mut self, id: &str) {
        let next = ungroup_spaces(&self.rail_items(), id);
        self.save_rail(next);
    }

    pub fn is_space_folder_open(&self, id: &str) -> bool {
        self.store.space_folders_open.iter().any(|one| one == id)
    }

    pub fn toggle_space_folder(&mut self, id: &str) {
        if self.is_space_folder_open(id) {
            self.store.space_folders_open.retain(|one| one != id);
        } else {
            self.store.space_folders_open.push(id.to_string());
        }
        self.store.save();
    }

    pub fn close_space_folders(&mut self) {
        self.store.space_folders_open.clear();
        self.store.save();
    }

    /// Whether a server has something unread, muted or not.
    pub fn space_has_unread(&self, slug: &str) -> bool {
        if self.current_space_slug().as_deref() == Some(slug) {
            return self.any_room_unread();
        }
        let (unread, mentions) = self.live_space_unread(slug).unwrap_or_else(|| {
            self.spaces.iter().find(|s| s.slug == slug).map_or((0, 0), |s| (s.unread, s.mentions))
        });
        unread > 0 || mentions > 0
    }

    pub fn mark_space_folder_read(&mut self, slugs: &[String], cx: &mut Context<Self>) {
        for slug in slugs.iter().filter(|slug| self.space_has_unread(slug)).cloned().collect::<Vec<_>>() {
            self.mark_space_read(&slug, cx);
        }
    }

    pub fn open_space_folder_settings(&mut self, id: &str, cx: &mut Context<Self>) {
        let Some(folder) = self.store.space_folders.iter().find(|f| f.id == id).cloned() else {
            return;
        };
        self.room_name_input.update(cx, |s, cx| s.emplace(&folder.name, cx));
        self.active_modal = Some(ModalKind::SpaceFolder { id: folder.id, color: folder.color });
        self.pending_focus = Some(self.room_name_input.focus_handle(cx));
        cx.notify();
    }

    pub fn submit_space_folder_settings(&mut self, cx: &mut Context<Self>) {
        let Some(ModalKind::SpaceFolder { id, color }) = self.active_modal.take() else {
            return;
        };
        let name: String = self.room_name_input.read(cx).as_str().trim().chars().take(SPACE_FOLDER_NAME_MAX).collect();
        if let Some(folder) = self.store.space_folders.iter_mut().find(|f| f.id == id) {
            folder.name = name;
            folder.color = color;
            self.space_layout_changed();
        }
        self.room_name_input.update(cx, |s, cx| s.emplace("", cx));
        cx.notify();
    }

    /// The names of a folder's servers, in order.
    pub fn space_names(&self, slugs: &[String]) -> Vec<String> {
        let spaces = self.rail_spaces();
        slugs.iter().filter_map(|slug| spaces.iter().find(|s| &s.slug == slug)).map(|s| s.name.clone()).collect()
    }

    pub fn space_folder_id_of(&self, slug: &str) -> Option<String> {
        space_folder_of(&self.rail_items(), slug).map(|f| f.id.clone())
    }
}
