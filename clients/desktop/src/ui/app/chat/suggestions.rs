//! Suggestions while writing: @names, #channels, :emoji:, recent emoji.
use std::collections::hash_map::DefaultHasher;
use std::hash::{Hash, Hasher};
use std::rc::Rc;

use crate::ui::*;

/// Bounded per-app cache for `my_mention_aliases` and `known_mention_names` so hover/scroll
/// frames avoid folding, hashing, and sorting ~1,000 member + friend display names on every paint.
#[derive(Default)]
pub struct MentionNamesCache {
    aliases_fp: u64,
    aliases: Option<Rc<Vec<String>>>,
    /// Small bounded ring cache keyed by `(base_fp, extra_authors_fp)` covering main chat + DM docks.
    known: Vec<((u64, u64), Rc<Vec<String>>)>,
}

const KNOWN_MENTIONS_CACHE_MAX: usize = 4;

fn hash_member_name_entry(id: &str, name: &str) -> u64 {
    let mut h = DefaultHasher::new();
    id.hash(&mut h);
    name.hash(&mut h);
    h.finish()
}

/// `@here` and `@everyone`, with what each does here, when what is typed (`q`) names them.
fn broad_mentions(items: [(&'static str, &[&'static str], &'static str); 2], q: &str) -> Vec<MentionCandidate> {
    items
        .into_iter()
        .filter(|(_, aliases, _)| q.is_empty() || aliases.iter().any(|a| a.contains(q)))
        .map(|(tok, _, desc)| MentionCandidate {
            name: tok.to_string(),
            online: true,
            status: crate::ui::chrome::AvatarStatus::Online,
            avatar_id: None,
            avatar_is_home: false,
            badge: None,
            badge_is_voice: false,
            special: Some(tok),
            desc: Some(desc),
        })
        .collect()
}

impl RooftopApp {
    pub fn bump_recent_emoji(&mut self, emoji: &str) {
        self.store.record_emoji_use(emoji);
        self.store.save();
    }

    /// Top `limit` frecent emojis valid for the current context (filtering out custom server emojis
    /// in DMs or when they do not belong to the active server).
    pub fn frequent_emojis_for_context(&self, limit: usize, is_dm: bool) -> Vec<String> {
        self.store.frequent_emojis(limit, |em| {
            if let Some(cn) = crate::protocol::custom_emoji_token_name(em) {
                !is_dm && self.custom_emojis.iter().any(|ce| ce.name == cn)
            } else {
                true
            }
        })
    }

    /// Apply an emoji picked from the board (react to target message or insert into composer / minichat).
    pub fn apply_picked_emoji(
        &mut self,
        emoji: &str,
        keep_open: bool,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) {
        self.bump_recent_emoji(emoji);
        if let Some((is_dm, target, mid)) = self.react_target.take() {
            if is_dm {
                self.react_dm(&target, mid, emoji);
            } else {
                self.react_room(mid, emoji);
            }
            self.active_modal = None;
            self.picker_anchor = None;
            self.emoji_active_cat = None;
            self.dm_dock_emoji_target = None;
            self.clear_hovered_msg();
            self.close_menu();
        } else if let Some(dock_id) = self.dm_dock_emoji_target.clone() {
            if let Some(input) = self.dm_dock_inputs.get(&dock_id).cloned() {
                input.update(cx, |s, cx| {
                    gpui::EntityInputHandler::replace_text_in_range(s, None, emoji, window, cx);
                });
                window.focus(&input.focus_handle(cx), cx);
            }
            if !keep_open {
                self.active_modal = None;
                self.picker_anchor = None;
                self.emoji_active_cat = None;
                self.dm_dock_emoji_target = None;
            }
        } else {
            self.insert_emoji_to_chat(emoji, window, cx);
            if !keep_open {
                self.active_modal = None;
                self.picker_anchor = None;
                self.emoji_active_cat = None;
            }
        }
        cx.notify();
    }

    /// Pick the first matching emoji when pressing Enter inside a non-empty Emoji Picker search.
    pub fn pick_first_matching_emoji(
        &mut self,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) -> bool {
        let q = self.emoji_search_input.read(cx).as_str().trim().to_string();
        if q.is_empty() {
            return false;
        }
        let is_dm_ctx = matches!(self.active_view, ActiveView::Dm { .. })
            || self.dm_dock_emoji_target.is_some()
            || self.react_target.as_ref().is_some_and(|(is_dm, _, _)| *is_dm);
        let custom_hit = if is_dm_ctx {
            None
        } else {
            self.custom_emojis
                .iter()
                .find(|ce| crate::emoji_catalog::matches_custom_emoji_query(&ce.name, &q))
                .map(|ce| format!(":{}:", ce.name))
        };
        let picked = custom_hit.or_else(|| {
            crate::emoji_catalog::search_unicode_emojis(&q)
                .first()
                .map(|e| e.glyph.to_string())
        });
        if let Some(em) = picked {
            self.apply_picked_emoji(&em, false, window, cx);
            true
        } else {
            false
        }
    }

    /// Which text field currently owns `@mention`, `#channel`, and `:emoji:` suggestions:
    /// inline message edit when active and focused, otherwise the main chat composer.
    pub fn active_suggestion_input(&self, window: &Window, cx: &App) -> (Entity<EditableTextState>, bool) {
        if self.editing_msg.is_some() && self.msg_edit_input.focus_handle(cx).is_focused(window) {
            (self.msg_edit_input.clone(), true)
        } else {
            (self.chat_input.clone(), false)
        }
    }

    pub fn caret_byte_for(
        &self,
        input: &Entity<EditableTextState>,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) -> usize {
        input.update(cx, |s, cx| {
            s.selected_text_range(true, window, cx)
                .map(|sel| {
                    let utf16_caret = if sel.reversed {
                        sel.range.start
                    } else {
                        sel.range.end
                    };
                    gpui::utf16_to_utf8_offset(s.as_str(), utf16_caret)
                })
                .unwrap_or_else(|| s.as_str().len())
        })
    }

    fn mention_aliases_fingerprint(&self) -> u64 {
        let mut h = DefaultHasher::new();
        self.me.hash(&mut h);
        self.store.saved_name.hash(&mut h);
        std::mem::discriminant(&self.store.lang).hash(&mut h);
        self.profiles.len().hash(&mut h);
        for p in &self.profiles {
            p.name.hash(&mut h);
            p.is_default_profile().hash(&mut h);
        }
        let mut sum: u64 = 0;
        let mut xor: u64 = 0;
        for m in self.members.values() {
            let mh = hash_member_name_entry(&m.id, &m.name);
            sum = sum.wrapping_add(mh);
            xor ^= mh.rotate_left(17);
        }
        (self.members.len(), sum, xor).hash(&mut h);
        h.finish()
    }

    fn mention_base_fingerprint(&self, aliases_fp: u64) -> u64 {
        let mut h = DefaultHasher::new();
        aliases_fp.hash(&mut h);
        self.friends.len().hash(&mut h);
        for f in &self.friends {
            f.name.hash(&mut h);
        }
        h.finish()
    }

    /// Cached local names belonging to the signed-in user (`(fingerprint, Rc<Vec<String>>)`).
    pub fn my_mention_aliases_cached(&self) -> (u64, Rc<Vec<String>>) {
        let fp = self.mention_aliases_fingerprint();
        {
            let cache = self.mention_names_cache.borrow();
            if cache.aliases_fp == fp
                && let Some(ref aliases) = cache.aliases
            {
                return (fp, Rc::clone(aliases));
            }
        }
        let me_id = self.me.as_deref();
        let mut other_canonical: HashSet<String> = HashSet::with_capacity(self.members.len());
        let mut raw_seen: HashSet<&str> = HashSet::with_capacity(self.members.len());
        for m in self.members.values() {
            if Some(m.id.as_str()) == me_id {
                continue;
            }
            let trimmed = m.name.trim();
            if !trimmed.is_empty() && raw_seen.insert(trimmed) {
                other_canonical.insert(fold_mention_str(trimmed));
            }
        }
        let mut seen = HashSet::new();
        let mut out = Vec::new();
        let mut push = |raw: &str, check_collision: bool| {
            let trimmed = raw.trim();
            if trimmed.is_empty() {
                return;
            }
            let folded = fold_mention_str(trimmed);
            if check_collision && other_canonical.contains(&folded) {
                return;
            }
            if seen.insert(folded) {
                out.push(trimmed.to_string());
            }
        };
        if let Some(me) = self.my_member() {
            push(&me.name, false);
        }
        push(&self.display_name(), false);
        push(&self.active_profile_for(false).name, true);
        push(&self.active_profile_for(true).name, true);
        for p in &self.profiles {
            push(&p.name, true);
        }
        let rc = Rc::new(out);
        let mut cache = self.mention_names_cache.borrow_mut();
        cache.aliases_fp = fp;
        cache.aliases = Some(Rc::clone(&rc));
        (fp, rc)
    }

    /// All local names belonging to the signed-in user (server member name, active RP/alt profile names),
    /// excluding any alt name that collides with another real member's canonical name in this place.
    pub fn my_mention_aliases(&self) -> Vec<String> {
        self.my_mention_aliases_cached().1.as_ref().clone()
    }

    /// True if `@here`/`@everyone` should alert/highlight for the given room or text channel.
    /// Private servers always allow broad mentions; on open Hub, only inside a room the user is currently in.
    pub fn is_broad_mention_allowed(&self, room_or_text_id: &str) -> bool {
        if self.server_info.as_ref().and_then(|i| i.open) != Some(true) {
            return true;
        }
        let my_voice = self
            .server_voice_here()
            .or(self.active_voice_channel.as_deref());
        let in_voice = my_voice.is_some_and(|vc| {
            vc == room_or_text_id
                || self.text_channel_for_room(vc).as_deref() == Some(room_or_text_id)
        });
        let viewing = matches!(&self.active_view, ActiveView::Room { channel_id, .. } if {
            channel_id == room_or_text_id
                || self.text_channel_for_room(channel_id).as_deref() == Some(room_or_text_id)
        });
        in_voice || viewing
    }

    /// Cached unique known display names (`(fingerprint, Rc<Vec<String>>)`), sorted longest first so
    /// multi-word `@Name With Spaces` highlights match the full name before prefixes.
    pub fn known_mention_names_cached<'a>(
        &self,
        extra_authors: impl IntoIterator<Item = &'a str> + Clone,
    ) -> (u64, Rc<Vec<String>>) {
        let (aliases_fp, aliases) = self.my_mention_aliases_cached();
        let base_fp = self.mention_base_fingerprint(aliases_fp);
        let mut eh = DefaultHasher::new();
        let mut prev_author: Option<&str> = None;
        for author in extra_authors.clone() {
            let trimmed = author.trim();
            if !trimmed.is_empty() && prev_author != Some(trimmed) {
                trimmed.hash(&mut eh);
                prev_author = Some(trimmed);
            }
        }
        let extra_fp = eh.finish();
        let key = (base_fp, extra_fp);
        {
            let cache = self.mention_names_cache.borrow();
            if let Some((_, names)) = cache.known.iter().find(|(k, _)| *k == key) {
                let mut kh = DefaultHasher::new();
                key.hash(&mut kh);
                return (kh.finish(), Rc::clone(names));
            }
        }
        let mut raw_seen: HashSet<&str> = HashSet::with_capacity(self.members.len() + self.friends.len() + 16);
        let mut seen = HashSet::with_capacity(self.members.len() + self.friends.len() + 16);
        let mut out = Vec::with_capacity(self.members.len() + self.friends.len() + 16);
        for alias in aliases.iter() {
            let trimmed = alias.trim();
            if !trimmed.is_empty() && seen.insert(fold_mention_str(trimmed)) {
                out.push(trimmed.to_string());
            }
        }
        for m in self.members.values() {
            let trimmed = m.name.trim();
            if !trimmed.is_empty() && seen.insert(fold_mention_str(trimmed)) {
                out.push(trimmed.to_string());
            }
        }
        for f in &self.friends {
            let trimmed = f.name.trim();
            if !trimmed.is_empty() && seen.insert(fold_mention_str(trimmed)) {
                out.push(trimmed.to_string());
            }
        }
        for author in extra_authors {
            let trimmed = author.trim();
            if !trimmed.is_empty()
                && raw_seen.insert(trimmed)
                && seen.insert(fold_mention_str(trimmed))
            {
                out.push(trimmed.to_string());
            }
        }
        out.sort_by(|a, b| b.len().cmp(&a.len()).then_with(|| a.cmp(b)));
        let rc = Rc::new(out);
        let mut cache = self.mention_names_cache.borrow_mut();
        // Drop entries from stale base fingerprints before inserting.
        cache.known.retain(|((bfp, _), _)| *bfp == base_fp);
        if cache.known.len() >= KNOWN_MENTIONS_CACHE_MAX {
            cache.known.remove(0);
        }
        cache.known.push((key, Rc::clone(&rc)));
        let mut kh = DefaultHasher::new();
        key.hash(&mut kh);
        (kh.finish(), rc)
    }

    /// Active `@mention` token and enriched suggestions (avatars, badges, `@here`, `@everyone`).
    pub fn active_mention_candidates(
        &self,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) -> (Option<(usize, String)>, Vec<MentionCandidate>) {
        let (input, for_edit) = self.active_suggestion_input(window, cx);
        if self.editing_msg.is_some() && !for_edit && !self.chat_input.focus_handle(cx).is_focused(window) {
            return (None, Vec::new());
        }
        let cur = input.read(cx).as_str().to_string();
        if !cur.contains('@') {
            return (None, Vec::new());
        }
        let caret = self.caret_byte_for(&input, window, cx);
        let at = match parse_mention_at_caret(&cur, caret)
            .or_else(|| parse_spaced_mention_at_caret(&cur, caret))
        {
            Some(at) => at,
            None => return (None, Vec::new()),
        };
        if self.mention_dismissed_at.as_ref() == Some(&at) {
            return (None, Vec::new());
        }
        // 1:1 Web (`src/app/chat/composer.ts`): 1:1 DMs have no `@mention` popup, while Group DMs (`g:...`)
        // offer group members + `@here` / `@everyone`, and rooms offer members + `@here` / `@everyone`.
        let w = Words::new(self.store.lang);
        let q = fold_mention_search(&at.1);
        if let ActiveView::Dm { with } = &self.active_view {
            if !rooftop_net::home::is_group_id(with) {
                return (None, Vec::new());
            }
            let Some(grp) = self.dm_groups.iter().find(|g| g.id == *with) else {
                return (None, Vec::new());
            };
            let me_home = self.home_me.as_deref();
            let mut excluded: HashSet<String> = HashSet::new();
            excluded.insert(self.display_name().to_lowercase());
            let mut group_people: Vec<(String, bool)> = grp
                .people
                .iter()
                .filter(|m| Some(m.id.as_str()) != me_home)
                .map(|m| {
                    let online = self
                        .friends
                        .iter()
                        .find(|f| f.id == m.id)
                        .map(|f| f.online)
                        .unwrap_or(false);
                    (m.name.clone(), online)
                })
                .collect();
            group_people.sort_by_key(|(name, online)| (!*online, name.to_lowercase()));
            let broad_items: [(&'static str, &[&'static str], &'static str); 2] = [
                (
                    "here",
                    &["here", "ici"],
                    w.t("Notifie les membres en ligne", "Notify online members"),
                ),
                (
                    "everyone",
                    &["everyone", "tous"],
                    w.t("Notifie tout le groupe", "Notify everyone in this group"),
                ),
            ];
            let broad_out = broad_mentions(broad_items, &q);
            let member_limit = 8usize.saturating_sub(broad_out.len());
            let ranked = rank_mention_candidates(
                [group_people, Vec::new(), Vec::new(), Vec::new()],
                &excluded,
                &at.1,
                member_limit,
            );
            let mut out: Vec<MentionCandidate> = ranked
                .into_iter()
                .map(|(name, online)| {
                    let gm = grp.people.iter().find(|m| mentions_word_eq(&m.name, &name));
                    let friend = gm.and_then(|m| self.friends.iter().find(|f| f.id == m.id));
                    let avatar_id = friend
                        .and_then(|f| f.avatar.clone())
                        .or_else(|| gm.and_then(|m| m.avatar.clone()));
                    let status = friend
                        .map(|f| self.presence_for_friend(f).status)
                        .unwrap_or_else(|| {
                            if online {
                                crate::ui::chrome::AvatarStatus::Online
                            } else {
                                crate::ui::chrome::AvatarStatus::Offline
                            }
                        });
                    MentionCandidate {
                        name,
                        online: status != crate::ui::chrome::AvatarStatus::Offline,
                        status,
                        avatar_id,
                        avatar_is_home: true,
                        badge: None,
                        badge_is_voice: false,
                        special: None,
                        desc: None,
                    }
                })
                .collect();
            out.extend(broad_out);
            return if out.is_empty() {
                (None, Vec::new())
            } else {
                (Some(at), out)
            };
        }
        // Out-of-voice rooms (including standalone text channels like `#général`) use `read_only: true` for voice state,
        // so gate `@mention` autocomplete on `may_write_room` rather than `read_only: false`.
        let ActiveView::Room { channel_id, .. } = &self.active_view else {
            return (None, Vec::new());
        };
        if !self.may_write_room(channel_id) {
            return (None, Vec::new());
        }
        let me = self.me.as_deref();
        let mut excluded: HashSet<String> = self
            .members
            .values()
            .filter(|m| Some(m.id.as_str()) == me || m.banned == Some(true))
            .map(|m| m.name.to_lowercase())
            .collect();
        excluded.insert(self.display_name().to_lowercase());
        let mut in_voice: Vec<(String, bool)> = self
            .members
            .values()
            .filter(|m| m.voice.as_ref().map(|v| v.channel.as_str()) == Some(channel_id.as_str()))
            .map(|m| (m.name.clone(), m.online))
            .collect();
        in_voice.sort_by_key(|(name, _)| name.to_lowercase());
        // A room's lines live under its text channel, not under the voice room's id.
        let is_private = self.in_private_space();
        let text_id = self.text_channel_for_room(channel_id);
        let writers: Vec<(String, bool)> = text_id
            .as_ref()
            .and_then(|id| self.messages.get(id))
            .map(|msgs| {
                msgs.iter()
                    .rev()
                    .filter(|msg| Some(msg.author.as_str()) != me && !msg.author.starts_with("hook:"))
                    .filter_map(|msg| match self.members.get(&msg.author) {
                        Some(m) if !is_private || (m.left != Some(true) && m.banned != Some(true)) => {
                            Some((m.name.clone(), m.online))
                        }
                        None if !is_private => Some((msg.name.clone(), false)),
                        _ => None,
                    })
                    .collect()
            })
            .unwrap_or_default();
        // On shared hubs the server sends `visitors` on voice rooms and standalone text channels:
        // strictly scope `@mention` suggestions to members who have already joined this room.
        let room = self.channels.iter().find(|c| &c.id == channel_id);
        let paired_voice = room
            .filter(|c| c.kind != "voice")
            .and_then(|tc| {
                self.channels
                    .iter()
                    .find(|c| c.kind == "voice" && c.text_id.as_deref() == Some(tc.id.as_str()))
            });
        let text_ch = text_id
            .as_ref()
            .and_then(|id| self.channels.iter().find(|c| &c.id == id));
        let owner_ch = paired_voice.or(room);
        let room_owner = owner_ch.and_then(|c| c.owner.as_deref());
        let room_bans: Vec<String> = owner_ch.and_then(|c| c.bans.clone()).unwrap_or_default();
        let visitor_list = room
            .and_then(|c| c.visitors.as_ref())
            .or_else(|| paired_voice.and_then(|c| c.visitors.as_ref()))
            .or_else(|| text_ch.and_then(|c| c.visitors.as_ref()));
        let scoped_visitors: Option<HashSet<String>> = visitor_list.map(|list| {
            let mut set: HashSet<String> = list.iter().cloned().collect();
            if let Some(owner) = room_owner {
                set.insert(owner.to_string());
            }
            if let Some(mods) = owner_ch.and_then(|c| c.mods.as_ref()) {
                for m in mods {
                    set.insert(m.clone());
                }
            }
            let voice_room_id = owner_ch.map(|c| c.id.as_str()).unwrap_or(channel_id.as_str());
            for m in self.members.values() {
                if m.voice.as_ref().map(|v| v.channel.as_str()) == Some(voice_room_id) {
                    set.insert(m.id.clone());
                }
            }
            set
        });
        let mut readers: Vec<(String, bool)> = self
            .members
            .values()
            .filter(|m| {
                m.left != Some(true)
                    && !room_bans.contains(&m.id)
                    && scoped_visitors.as_ref().is_none_or(|set| set.contains(&m.id))
            })
            .map(|m| (m.name.clone(), m.online))
            .collect();
        readers.sort_by_key(|(name, online)| (!*online, name.to_lowercase()));
        let mut friends: Vec<(String, bool)> = if scoped_visitors.is_some() || is_private {
            Vec::new()
        } else {
            self.friends.iter().map(|f| (f.name.clone(), f.online)).collect()
        };
        friends.sort_by_key(|(name, online)| (!*online, name.to_lowercase()));
        // Reserve slots for matching `@here` / `@everyone` entries so they never drop off at 7+ members.
        let broad_items: [(&'static str, &[&'static str], &'static str); 2] = [
            (
                "here",
                &["here", "ici"],
                w.t(
                    "Notifie les personnes en ligne dans ce salon",
                    "Notifies online people in this room",
                ),
            ),
            (
                "everyone",
                &["everyone", "tous"],
                w.t(
                    "Notifie tout le monde dans ce salon",
                    "Notifies everyone in this room",
                ),
            ),
        ];
        let broad_out = broad_mentions(broad_items, &q);
        let member_limit = 8usize.saturating_sub(broad_out.len());
        let ranked = rank_mention_candidates([in_voice, writers, readers, friends], &excluded, &at.1, member_limit);
        let mut out: Vec<MentionCandidate> = ranked
            .into_iter()
            .map(|(name, online)| {
                let member = self
                    .members
                    .values()
                    .find(|m| mentions_word_eq(&m.name, &name));
                let friend = self
                    .friends
                    .iter()
                    .find(|f| mentions_word_eq(&f.name, &name));
                let (avatar_id, avatar_is_home) = if let Some(m) = member {
                    (m.avatar.clone(), false)
                } else if let Some(f) = friend {
                    (f.avatar.clone(), true)
                } else {
                    (None, false)
                };
                let in_room_voice = member.is_some_and(|m| {
                    m.voice.as_ref().map(|v| v.channel.as_str()) == Some(channel_id.as_str())
                });
                let is_owner = member.is_some_and(|m| Some(m.id.as_str()) == room_owner);
                let is_mod = member.is_some_and(|m| crate::roles::leads(None, Some(m)));
                let (badge, badge_is_voice) = if in_room_voice {
                    (Some(w.t("En vocal", "In voice")), true)
                } else if is_owner {
                    (Some(w.t("Hôte", "Host")), false)
                } else if is_mod {
                    (Some("Mod"), false)
                } else {
                    (None, false)
                };
                // Security/anti-spoofing: if a server member exists, resolve strictly via
                // `presence_for_member` (which only links a friend on trusted servers via ES256
                // `account_handle`), never merging an unverified display-name match from `friends`.
                let status = if let Some(m) = member {
                    self.presence_for_member(m).status
                } else if let Some(f) = friend {
                    self.presence_for_friend(f).status
                } else if online {
                    crate::ui::chrome::AvatarStatus::Online
                } else {
                    crate::ui::chrome::AvatarStatus::Offline
                };
                MentionCandidate {
                    name,
                    online: status != crate::ui::chrome::AvatarStatus::Offline,
                    status,
                    avatar_id,
                    avatar_is_home,
                    badge,
                    badge_is_voice,
                    special: None,
                    desc: None,
                }
            })
            .collect();
        out.extend(broad_out);
        if out.is_empty() {
            (None, Vec::new())
        } else {
            (Some(at), out)
        }
    }

    pub fn apply_mention_candidate(
        &mut self,
        at: (usize, String),
        name: &str,
        for_edit: bool,
        cx: &mut Context<Self>,
    ) {
        let input = if for_edit {
            self.msg_edit_input.clone()
        } else {
            self.chat_input.clone()
        };
        let cur = input.read(cx).as_str().to_string();
        let (next, caret) = apply_mention_replacement(&cur, at.0, at.1.len(), name);
        if for_edit {
            self.msg_edit_lines_bucket = msg_edit_height_bucket(&next);
        }
        input.update(cx, |s, cx| {
            s.emplace(&next, cx);
            s.move_to(caret, cx);
        });
        self.mention_index = 0;
        // Keep the popup closed on the trailing space just inserted after `@Name ` even if another
        // member's name starts with `Name ` (e.g. `Ayk` vs `Ayk Deux`).
        self.mention_dismissed_at = Some((at.0, format!("{name} ")));
        self.mention_was_open = false;
        cx.notify();
    }

    pub fn active_channel_candidates(
        &self,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) -> (Option<(usize, String)>, Vec<ChannelCandidate>) {
        let (input, _for_edit) = self.active_suggestion_input(window, cx);
        if !input.focus_handle(cx).is_focused(window) {
            return (None, Vec::new());
        }
        let ActiveView::Room { channel_id, .. } = &self.active_view else {
            return (None, Vec::new());
        };
        if !self.may_write_room(channel_id) {
            return (None, Vec::new());
        }
        let cur = input.read(cx).as_str().to_string();
        if !cur.contains('#') {
            return (None, Vec::new());
        }
        let caret = self.caret_byte_for(&input, window, cx);
        let Some(at) = parse_channel_at_caret(&cur, caret) else {
            return (None, Vec::new());
        };
        if self.channel_dismissed_at.as_ref() == Some(&at) {
            return (None, Vec::new());
        }
        let q = fold_mention_search(&at.1.to_lowercase());
        let q_space = q.replace('-', " ");
        let index = ChannelMentionIndex::new(&self.channels);
        let mut prefix: Vec<ChannelCandidate> = Vec::new();
        let mut inner: Vec<ChannelCandidate> = Vec::new();
        for (ch, is_voice) in self
            .standalone_text_channels()
            .into_iter()
            .map(|c| (c, false))
            .chain(self.sorted_voice_channels().into_iter().map(|c| (c, true)))
        {
            let slug = channel_mention_slug(&ch.name);
            if slug.is_empty() {
                continue;
            }
            // Only offer channels whose inserted `#slug` round-trips back to this exact channel ID.
            if index.resolve(&slug).map(|c| c.id.as_str()) != Some(ch.id.as_str()) {
                continue;
            }
            let name_f = fold_mention_search(&ch.name.trim().to_lowercase());
            let slug_f = fold_mention_search(&slug.to_lowercase());
            let cand = ChannelCandidate {
                id: ch.id,
                name: ch.name,
                is_voice,
                slug,
            };
            if q.is_empty()
                || name_f.starts_with(&q)
                || slug_f.starts_with(&q)
                || name_f.starts_with(&q_space)
            {
                prefix.push(cand);
            } else if name_f.contains(&q) || slug_f.contains(&q) || name_f.contains(&q_space) {
                inner.push(cand);
            }
        }
        prefix.extend(inner);
        prefix.truncate(10);
        if prefix.is_empty() {
            (None, Vec::new())
        } else {
            (Some(at), prefix)
        }
    }

    pub fn apply_channel_candidate(
        &mut self,
        at: (usize, String),
        slug: &str,
        for_edit: bool,
        cx: &mut Context<Self>,
    ) {
        let input = if for_edit {
            self.msg_edit_input.clone()
        } else {
            self.chat_input.clone()
        };
        let cur = input.read(cx).as_str().to_string();
        let (next, caret) = apply_channel_replacement(&cur, at.0, at.1.len(), slug);
        if for_edit {
            self.msg_edit_lines_bucket = msg_edit_height_bucket(&next);
        }
        input.update(cx, |s, cx| {
            s.emplace(&next, cx);
            s.move_to(caret, cx);
        });
        self.mention_index = 0;
        self.channel_dismissed_at = None;
        self.mention_was_open = false;
        cx.notify();
    }

    pub fn custom_emoji_by_name(&self, name: &str) -> Option<&CustomEmoji> {
        self.custom_emojis.iter().find(|e| e.name == name)
    }

    pub fn custom_emoji_image(&self, file_id: &str) -> Option<Arc<RenderImage>> {
        let url = self.server_file_url(file_id);
        self.fetch_remote_image(url.clone());
        self.images.get_remote(&url)
    }

    pub fn active_emoji_suggestions(
        &self,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) -> (Option<crate::emoji_shortcodes::ShortcodeMatch>, Vec<crate::emoji_shortcodes::EmojiSuggestion>) {
        let (input, _for_edit) = self.active_suggestion_input(window, cx);
        if !input.focus_handle(cx).is_focused(window) {
            return (None, Vec::new());
        }
        let cur = input.read(cx).as_str().to_string();
        if !cur.contains(':') {
            return (None, Vec::new());
        }
        let caret = self.caret_byte_for(&input, window, cx);
        let Some(m) = crate::emoji_shortcodes::match_shortcode_query(&cur, caret) else {
            return (None, Vec::new());
        };
        if self.emoji_dismissed_at.as_ref() == Some(&(m.start, m.query.clone())) {
            return (None, Vec::new());
        }
        let is_dm = matches!(self.active_view, ActiveView::Dm { .. });
        let custom = if is_dm { &[][..] } else { self.custom_emojis.as_slice() };
        let suggs = crate::emoji_shortcodes::suggest_emojis(&m.query, custom, 10);
        if suggs.is_empty() {
            (None, Vec::new())
        } else {
            (Some(m), suggs)
        }
    }

    pub fn apply_emoji_suggestion_choice(
        &mut self,
        m: crate::emoji_shortcodes::ShortcodeMatch,
        sugg: &crate::emoji_shortcodes::EmojiSuggestion,
        for_edit: bool,
        cx: &mut Context<Self>,
    ) {
        let input = if for_edit {
            self.msg_edit_input.clone()
        } else {
            self.chat_input.clone()
        };
        let cur = input.read(cx).as_str().to_string();
        let (next, caret) = crate::emoji_shortcodes::apply_emoji_suggestion(&cur, &m, sugg);
        if for_edit {
            self.msg_edit_lines_bucket = msg_edit_height_bucket(&next);
        }
        input.update(cx, |s, cx| {
            s.emplace(&next, cx);
            s.move_to(caret, cx);
        });
        self.mention_index = 0;
        self.emoji_dismissed_at = None;
        self.mention_was_open = false;
        cx.notify();
    }

    pub fn complete_chat_mention(&mut self, window: &mut Window, cx: &mut Context<Self>) -> bool {
        let (_, for_edit) = self.active_suggestion_input(window, cx);
        let (mention_at, cands) = self.active_mention_candidates(window, cx);
        if let (Some(at), false) = (mention_at, cands.is_empty()) {
            let idx = self.mention_index.min(cands.len().saturating_sub(1));
            if let Some(cand) = cands.get(idx) {
                let name = cand.name.clone();
                self.apply_mention_candidate(at, &name, for_edit, cx);
                return true;
            }
        }
        let (channel_at, ch_cands) = self.active_channel_candidates(window, cx);
        if let (Some(at), false) = (channel_at, ch_cands.is_empty()) {
            let idx = self.mention_index.min(ch_cands.len().saturating_sub(1));
            if let Some(cand) = ch_cands.get(idx) {
                let slug = cand.slug.clone();
                self.apply_channel_candidate(at, &slug, for_edit, cx);
                return true;
            }
        }
        let (emoji_at, suggs) = self.active_emoji_suggestions(window, cx);
        if let (Some(m), false) = (emoji_at, suggs.is_empty()) {
            let idx = self.mention_index.min(suggs.len().saturating_sub(1));
            if let Some(sugg) = suggs.get(idx).cloned() {
                self.apply_emoji_suggestion_choice(m, &sugg, for_edit, cx);
                return true;
            }
        }
        false
    }

    pub fn step_chat_mention(
        &mut self,
        delta: isize,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) -> bool {
        let (_, cands) = self.active_mention_candidates(window, cx);
        let count = if !cands.is_empty() {
            cands.len()
        } else {
            let (_, ch_cands) = self.active_channel_candidates(window, cx);
            if !ch_cands.is_empty() {
                ch_cands.len()
            } else {
                self.active_emoji_suggestions(window, cx).1.len()
            }
        };
        if count == 0 {
            self.mention_was_open = false;
            cx.notify();
            return false;
        }
        let len = count as isize;
        let cur = (self.mention_index.min(count - 1)) as isize;
        self.mention_index = (cur + delta).rem_euclid(len) as usize;
        cx.notify();
        true
    }

    pub fn dismiss_chat_mention(&mut self, window: &mut Window, cx: &mut Context<Self>) -> bool {
        let mut dismissed = false;
        let (at, _) = self.active_mention_candidates(window, cx);
        if at.is_some() {
            self.mention_dismissed_at = at;
            dismissed = true;
        } else {
            let (ch_at, _) = self.active_channel_candidates(window, cx);
            if ch_at.is_some() {
                self.channel_dismissed_at = ch_at;
                dismissed = true;
            } else {
                let (em, _) = self.active_emoji_suggestions(window, cx);
                if let Some(m) = em {
                    self.emoji_dismissed_at = Some((m.start, m.query));
                    dismissed = true;
                }
            }
        }
        self.mention_index = 0;
        self.mention_was_open = false;
        if dismissed {
            cx.notify();
        }
        dismissed
    }
}
