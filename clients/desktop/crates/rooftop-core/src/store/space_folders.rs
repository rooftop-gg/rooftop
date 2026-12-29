//! Folders of servers in the servers column. The same functions as `shared/space-folders.ts`, where what is kept is
//! described, and the same cases (`shared/space-folders.cases.json`).

use serde::{Deserialize, Serialize};
use std::collections::{HashMap, HashSet};

use super::apply_custom_space_order;

pub const SPACE_FOLDER_NAME_MAX: usize = 32;
/// How much of a tile, from its top, means « above it » rather than « with it » (the gap above it does too).
pub const SPACE_DROP_EDGE: f32 = 1. / 3.;
/// A tooltip stays small: so many characters of names, so many servers with a line of their own.
pub const SPACE_FOLDER_NAMES_CUT: usize = 64;
pub const SPACE_FOLDER_LINES_MAX: usize = 5;

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(default)]
pub struct SpaceFolder {
    pub id: String,
    /// Empty when nobody named it: it is called by its servers.
    pub name: String,
    /// `#RRGGBB`, or empty for the plain one.
    pub color: String,
    pub slugs: Vec<String>,
}

/// One place of the column: a server, or a folder with its servers in order.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum SpaceRailItem {
    Server(String),
    Folder(SpaceFolder),
}

/// What is dragged, or dropped on.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum SpaceRef {
    Server(String),
    Folder(String),
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum SpaceDrop {
    Before,
    After,
    Into,
}

/// A folder goes with its last server, not before.
fn settled(mut items: Vec<SpaceRailItem>) -> Vec<SpaceRailItem> {
    items.retain(|one| !matches!(one, SpaceRailItem::Folder(f) if f.slugs.is_empty()));
    items
}

/// The column: the servers one has now, in the kept order and folders. A server just joined comes last, in no folder.
pub fn space_rail(slugs: &[String], order: &[String], folders: &[SpaceFolder]) -> Vec<SpaceRailItem> {
    let mut folder_of: HashMap<&str, &SpaceFolder> = HashMap::new();
    let mut ids = HashSet::new();
    for folder in folders.iter().filter(|f| !f.id.is_empty()) {
        if ids.insert(folder.id.as_str()) {
            for slug in &folder.slugs {
                folder_of.entry(slug).or_insert(folder);
            }
        }
    }
    let mut items = Vec::new();
    let mut shown: HashMap<&str, usize> = HashMap::new();
    for slug in apply_custom_space_order(slugs, order) {
        let Some(folder) = folder_of.get(slug.as_str()).copied() else {
            items.push(SpaceRailItem::Server(slug));
            continue;
        };
        if let Some(SpaceRailItem::Folder(here)) = shown.get(folder.id.as_str()).and_then(|at| items.get_mut(*at)) {
            here.slugs.push(slug);
        } else {
            shown.insert(&folder.id, items.len());
            items.push(SpaceRailItem::Folder(SpaceFolder { slugs: vec![slug], ..folder.clone() }));
        }
    }
    items
}

/// Every server of the column, from top to bottom, folders open or not: what follows the order on screen reads this.
pub fn space_rail_slugs(items: &[SpaceRailItem]) -> Vec<String> {
    items
        .iter()
        .flat_map(|one| match one {
            SpaceRailItem::Server(slug) => std::slice::from_ref(slug),
            SpaceRailItem::Folder(f) => f.slugs.as_slice(),
        })
        .cloned()
        .collect()
}

/// What to keep of a column: the order, and the folders.
pub fn space_layout(items: &[SpaceRailItem]) -> (Vec<String>, Vec<SpaceFolder>) {
    let folders = items
        .iter()
        .filter_map(|one| match one {
            SpaceRailItem::Folder(f) => Some(f.clone()),
            SpaceRailItem::Server(_) => None,
        })
        .collect();
    (space_rail_slugs(items), folders)
}

/// The folder a server is in: its place in the column, and the server's place in it.
fn holder_of(items: &[SpaceRailItem], slug: &str) -> Option<(usize, usize)> {
    items.iter().enumerate().find_map(|(at, one)| match one {
        SpaceRailItem::Folder(f) => f.slugs.iter().position(|s| s == slug).map(|in_it| (at, in_it)),
        SpaceRailItem::Server(_) => None,
    })
}

/// The folder a server is in.
pub fn space_folder_of<'a>(items: &'a [SpaceRailItem], slug: &str) -> Option<&'a SpaceFolder> {
    match &items[holder_of(items, slug)?.0] {
        SpaceRailItem::Folder(f) => Some(f),
        SpaceRailItem::Server(_) => None,
    }
}

fn place_of(items: &[SpaceRailItem], what: &SpaceRef) -> Option<usize> {
    items.iter().position(|one| match (one, what) {
        (SpaceRailItem::Server(a), SpaceRef::Server(b)) => a == b,
        (SpaceRailItem::Folder(f), SpaceRef::Folder(id)) => &f.id == id,
        _ => false,
    })
}

/// The column as it was changed on screen, with the servers and folders this device knows and does not show now (a list
/// not all there yet, a server away): each stays in its folder, or under what it was under. Only shown ones move.
pub fn keep_hidden_spaces(items: &[SpaceRailItem], order: &[String], folders: &[SpaceFolder]) -> Vec<SpaceRailItem> {
    let shown: HashSet<String> = space_rail_slugs(items).into_iter().collect();
    let mut seen = HashSet::new();
    let known: Vec<String> =
        order.iter().chain(folders.iter().flat_map(|f| &f.slugs)).filter(|slug| seen.insert(*slug)).cloned().collect();
    let mut out = items.to_vec();
    let mut next = 0;
    for one in space_rail(&known, order, folders) {
        let slugs = space_rail_slugs(std::slice::from_ref(&one));
        let still = match &one {
            SpaceRailItem::Folder(f) => place_of(&out, &SpaceRef::Folder(f.id.clone())),
            SpaceRailItem::Server(_) => None,
        };
        let place = still.or_else(|| {
            out.iter().position(|x| space_rail_slugs(std::slice::from_ref(x)).iter().any(|slug| slugs.contains(slug)))
        });
        next = place.map_or(next, |at| at + 1);
        if let Some(SpaceRailItem::Folder(folder)) = still.and_then(|at| out.get_mut(at)) {
            let mut at = 0;
            for slug in slugs {
                if let Some(here) = folder.slugs.iter().position(|s| *s == slug) {
                    at = here + 1;
                } else if !shown.contains(&slug) {
                    folder.slugs.insert(at, slug);
                    at += 1;
                }
            }
            continue;
        }
        let all = slugs.len();
        let hidden: Vec<String> = slugs.into_iter().filter(|slug| !shown.contains(slug)).collect();
        // A folder of hidden servers alone stays one; one undone on screen is undone for them too.
        let kept = if hidden.len() == all { vec![one] } else { hidden.into_iter().map(SpaceRailItem::Server).collect() };
        let count = kept.len();
        out.splice(next..next, kept);
        next += count;
    }
    out
}

/// The column after `dragged` is dropped before, after or into `target` (`None`: at the very end, in no folder). A
/// server into a server makes the folder `new_id`. A folder never goes into another: dropped by a server of one, it
/// goes beside that folder. `None` when nothing changes.
pub fn move_in_space_rail(
    items: &[SpaceRailItem],
    dragged: &SpaceRef,
    target: Option<&SpaceRef>,
    place: SpaceDrop,
    new_id: &str,
) -> Option<Vec<SpaceRailItem>> {
    let mut next = items.to_vec();
    let moving = match dragged {
        SpaceRef::Folder(_) => {
            let from = place_of(&next, dragged)?;
            if target.is_some() && place == SpaceDrop::Into {
                return None;
            }
            next.remove(from)
        }
        SpaceRef::Server(slug) => {
            if let Some((at, in_it)) = holder_of(&next, slug) {
                if let SpaceRailItem::Folder(f) = &mut next[at] {
                    f.slugs.remove(in_it);
                }
            } else {
                let from = place_of(&next, dragged)?;
                next.remove(from);
            }
            SpaceRailItem::Server(slug.clone())
        }
    };
    let holder = match target {
        Some(SpaceRef::Server(slug)) => holder_of(&next, slug),
        _ => None,
    };
    match (target, holder, moving) {
        (None, _, moving) => next.push(moving),
        (Some(_), Some((at, in_it)), SpaceRailItem::Server(slug)) => {
            if let SpaceRailItem::Folder(f) = &mut next[at] {
                f.slugs.insert(in_it + usize::from(place != SpaceDrop::Before), slug);
            }
        }
        (Some(target), holder, moving) => {
            let at = match holder {
                Some((at, _)) => at,
                None => place_of(&next, target)?,
            };
            match (place, moving) {
                (SpaceDrop::Into, SpaceRailItem::Server(slug)) => match &mut next[at] {
                    SpaceRailItem::Server(on) => {
                        let slugs = vec![on.clone(), slug];
                        next[at] = SpaceRailItem::Folder(SpaceFolder { id: new_id.to_string(), slugs, ..Default::default() });
                    }
                    // Already in this folder: it keeps its place there.
                    SpaceRailItem::Folder(on) if space_folder_of(items, &slug).is_some_and(|f| f.id == on.id) => return None,
                    SpaceRailItem::Folder(on) => on.slugs.push(slug),
                },
                (place, moving) => next.insert(at + usize::from(place != SpaceDrop::Before), moving),
            }
        }
    }
    let done = settled(next);
    (done != items).then_some(done)
}

/// A server out of its folder, right under it.
pub fn out_of_space_folder(items: &[SpaceRailItem], slug: &str) -> Option<Vec<SpaceRailItem>> {
    let folder = SpaceRef::Folder(space_folder_of(items, slug)?.id.clone());
    move_in_space_rail(items, &SpaceRef::Server(slug.to_string()), Some(&folder), SpaceDrop::After, "")
}

/// A server in a new folder, there where it is; right under its folder when it was in one with others.
pub fn new_space_folder(items: &[SpaceRailItem], slug: &str, new_id: &str) -> Option<Vec<SpaceRailItem>> {
    if space_folder_of(items, slug).is_some_and(|f| f.slugs.len() == 1) {
        return None;
    }
    let mut next = out_of_space_folder(items, slug).unwrap_or_else(|| items.to_vec());
    let at = place_of(&next, &SpaceRef::Server(slug.to_string()))?;
    next[at] = SpaceRailItem::Folder(SpaceFolder { id: new_id.to_string(), slugs: vec![slug.to_string()], ..Default::default() });
    Some(next)
}

/// A folder's servers, each by itself again.
pub fn ungroup_spaces(items: &[SpaceRailItem], id: &str) -> Option<Vec<SpaceRailItem>> {
    let at = place_of(items, &SpaceRef::Folder(id.to_string()))?;
    let mut next = items.to_vec();
    if let SpaceRailItem::Folder(f) = next.remove(at) {
        next.splice(at..at, f.slugs.into_iter().map(SpaceRailItem::Server));
    }
    Some(next)
}

/// Where a drop would go, from how far down the tile the pointer is (0 the top, 1 the bottom). `open`: the target is
/// a folder, open. `None`: nothing can be dropped there.
pub fn space_drop_at(
    items: &[SpaceRailItem],
    dragged: &SpaceRef,
    target: &SpaceRef,
    down: f32,
    open: bool,
) -> Option<SpaceDrop> {
    if dragged == target {
        return None;
    }
    let half = if down < 0.5 { SpaceDrop::Before } else { SpaceDrop::After };
    let holder = match target {
        SpaceRef::Server(slug) => space_folder_of(items, slug).map(|f| (f, slug)),
        SpaceRef::Folder(_) => None,
    };
    if let SpaceRef::Folder(id) = dragged {
        return match (target, holder) {
            (SpaceRef::Folder(_), _) => Some(if open { SpaceDrop::Before } else { half }),
            (_, None) => Some(half),
            (_, Some((f, slug))) => (&f.id != id && f.slugs.last() == Some(slug)).then_some(SpaceDrop::After),
        };
    }
    if holder.is_some() {
        return Some(half);
    }
    if down < SPACE_DROP_EDGE {
        return Some(SpaceDrop::Before);
    }
    let into_its_own = matches!((dragged, target), (SpaceRef::Server(slug), SpaceRef::Folder(id))
        if space_folder_of(items, slug).is_some_and(|f| &f.id == id));
    (!into_its_own).then_some(SpaceDrop::Into)
}

/// What a server shows in the rail now. `mine`: one is in voice there; `live`: how many are, oneself included.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct SpaceShows {
    pub name: String,
    pub mentions: u32,
    pub unread: bool,
    pub mine: bool,
    pub live: u32,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum FolderVoice {
    None,
    Mine,
    Others,
}

/// What a closed folder shows for its servers.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct FolderShows {
    pub mentions: u32,
    pub unread: bool,
    /// Oneself there comes before the others.
    pub voice: FolderVoice,
    pub title: String,
    /// The servers with mentions or people in voice: a line each in the tooltip.
    pub lines: Vec<SpaceShows>,
    /// The names of the others, empty when the title says them already.
    pub rest: String,
}

fn cut<'a>(names: impl Iterator<Item = &'a str>) -> String {
    let all = names.collect::<Vec<_>>().join(", ");
    if all.chars().count() <= SPACE_FOLDER_NAMES_CUT {
        return all;
    }
    let short: String = all.chars().take(SPACE_FOLDER_NAMES_CUT - 1).collect();
    format!("{}…", short.trim_end())
}

/// What a folder is called: its name, else its servers' names.
pub fn space_folder_title(name: &str, servers: &[String]) -> String {
    if name.is_empty() { cut(servers.iter().map(String::as_str)) } else { name.to_string() }
}

/// What a closed folder shows for its servers, and what its tooltip says.
pub fn space_folder_shows(name: &str, servers: &[SpaceShows]) -> FolderShows {
    let (mut lines, mut rest) = (Vec::new(), Vec::new());
    for one in servers {
        if (one.mentions > 0 || one.live > 0) && lines.len() < SPACE_FOLDER_LINES_MAX {
            lines.push(one.clone());
        } else {
            rest.push(one.name.as_str());
        }
    }
    let named = !name.is_empty();
    FolderShows {
        mentions: servers.iter().map(|one| one.mentions).sum(),
        unread: servers.iter().any(|one| one.unread || one.mentions > 0),
        voice: if servers.iter().any(|one| one.mine) {
            FolderVoice::Mine
        } else if servers.iter().any(|one| one.live > 0) {
            FolderVoice::Others
        } else {
            FolderVoice::None
        },
        title: space_folder_title(name, &servers.iter().map(|one| one.name.clone()).collect::<Vec<_>>()),
        lines,
        rest: if named { cut(rest.into_iter()) } else { String::new() },
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum SpaceSync {
    Take,
    Keep,
    Send,
    /// The account's order with one's own folders, sent back.
    Join,
}

/// What to do with the account's column of time `at`. `own_at`: the account's time of what this device holds;
/// `changed`: changed here, not said back by the account yet; `ordered`: the account has an order, which an app without
/// folders may have saved; `welcome`: it came with the connection, not from a change just made; `order`, `folders`: this
/// device has some.
pub fn space_sync(own_at: u64, changed: bool, at: u64, ordered: bool, welcome: bool, order: bool, folders: bool) -> SpaceSync {
    if !welcome {
        return if at < own_at { SpaceSync::Keep } else { SpaceSync::Take };
    }
    if at == 0 {
        // The account never kept folders: the first device that has some gives its own.
        return match (folders, ordered) {
            (true, true) => SpaceSync::Join,
            (true, false) => SpaceSync::Send,
            (false, true) => SpaceSync::Take,
            (false, false) if order => SpaceSync::Send,
            (false, false) => SpaceSync::Keep,
        };
    }
    // Changed while away: sent if nobody changed the account's meanwhile.
    if changed && at == own_at { SpaceSync::Send } else { SpaceSync::Take }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::Value;

    fn words(s: &str) -> Vec<String> {
        s.split_whitespace().map(str::to_string).collect()
    }

    /// `a [k: b c] d`, as the cases say it.
    fn read(s: &str) -> Vec<SpaceRailItem> {
        let mut out = Vec::new();
        for piece in s.split_inclusive(']') {
            let (servers, folder) = piece.split_once('[').map_or((piece, None), |(a, b)| (a, Some(b)));
            out.extend(words(servers).into_iter().map(SpaceRailItem::Server));
            if let Some((id, slugs)) = folder.and_then(|f| f.trim_end_matches(']').split_once(':')) {
                out.push(SpaceRailItem::Folder(SpaceFolder { id: id.into(), slugs: words(slugs), ..Default::default() }));
            }
        }
        out
    }

    fn write(items: &[SpaceRailItem]) -> String {
        let one = |item: &SpaceRailItem| match item {
            SpaceRailItem::Server(slug) => slug.clone(),
            SpaceRailItem::Folder(f) => format!("[{}: {}]", f.id, f.slugs.join(" ")),
        };
        items.iter().map(one).collect::<Vec<_>>().join(" ")
    }

    fn what(s: &str) -> SpaceRef {
        s.strip_prefix('#').map_or_else(|| SpaceRef::Server(s.into()), |id| SpaceRef::Folder(id.into()))
    }

    fn place(s: &str) -> SpaceDrop {
        match s {
            "before" => SpaceDrop::Before,
            "after" => SpaceDrop::After,
            "into" => SpaceDrop::Into,
            other => panic!("unknown place {other}"),
        }
    }

    #[test]
    fn the_cases_shared_with_the_web() {
        let cases: Value = serde_json::from_str(include_str!("../../../../../../shared/space-folders.cases.json")).unwrap();
        let each = |part: &str| cases[part].as_array().filter(|list| !list.is_empty()).expect("cases").clone();
        fn text<'a>(c: &'a Value, key: &str) -> &'a str {
            c[key].as_str().unwrap_or_else(|| panic!("{key} missing in {c}"))
        }
        for c in each("rail") {
            let folders = space_layout(&read(text(&c, "folders"))).1;
            let items = space_rail(&words(text(&c, "slugs")), &words(text(&c, "order")), &folders);
            assert_eq!(write(&items), text(&c, "out"), "rail: {}", c["about"]);
            let (order, folders) = space_layout(&items);
            assert_eq!(space_rail(&order, &order, &folders), items, "kept: {}", c["about"]);
        }
        for c in each("move") {
            let target = Some(text(&c, "target")).filter(|t| *t != "end").map(what);
            let items = read(text(&c, "rail"));
            let out = move_in_space_rail(&items, &what(text(&c, "drag")), target.as_ref(), place(text(&c, "where")), "new");
            assert_eq!(out.as_deref().map(write).as_deref(), c["out"].as_str(), "move: {}", c["about"]);
        }
        for c in each("out") {
            let out = out_of_space_folder(&read(text(&c, "rail")), text(&c, "slug"));
            assert_eq!(out.as_deref().map(write).as_deref(), c["out"].as_str(), "out: {}", c["about"]);
        }
        for c in each("new") {
            let out = new_space_folder(&read(text(&c, "rail")), text(&c, "slug"), "new");
            assert_eq!(out.as_deref().map(write).as_deref(), c["out"].as_str(), "new: {}", c["about"]);
        }
        for c in each("hidden") {
            let out = keep_hidden_spaces(&read(text(&c, "rail")), &words(text(&c, "order")), &space_layout(&read(text(&c, "folders"))).1);
            assert_eq!(write(&out), text(&c, "out"), "hidden: {}", c["about"]);
        }
        for c in each("sync") {
            let (own, flag) = (&c["own"], |v: &Value| v.as_bool().unwrap());
            let out = space_sync(
                own["at"].as_u64().unwrap(),
                flag(&own["changed"]),
                c["at"].as_u64().unwrap(),
                flag(&c["ordered"]),
                flag(&c["welcome"]),
                flag(&c["order"]),
                flag(&c["folders"]),
            );
            let out = match out {
                SpaceSync::Take => "take",
                SpaceSync::Keep => "keep",
                SpaceSync::Send => "send",
                SpaceSync::Join => "join",
            };
            assert_eq!(out, text(&c, "out"), "sync: {}", c["about"]);
        }
        for c in each("shows") {
            let servers: Vec<SpaceShows> = c["servers"].as_array().unwrap().iter().map(|one| SpaceShows {
                name: text(one, "name").to_string(),
                mentions: one["mentions"].as_u64().unwrap_or(0) as u32,
                unread: one["unread"] == true,
                mine: one["mine"] == true,
                live: one["live"].as_u64().unwrap_or(0) as u32,
            }).collect();
            let out = space_folder_shows(text(&c, "name"), &servers);
            let voice = match out.voice {
                FolderVoice::None => "",
                FolderVoice::Mine => "mine",
                FolderVoice::Others => "others",
            };
            let lines: Vec<&str> = out.lines.iter().map(|one| one.name.as_str()).collect();
            assert_eq!(serde_json::json!(lines), c["lines"], "shows: {}", c["about"]);
            assert_eq!(
                (u64::from(out.mentions), out.unread, voice, out.title.as_str(), out.rest.as_str()),
                (c["mentions"].as_u64().unwrap(), c["unread"] == true, text(&c, "voice"), text(&c, "title"), text(&c, "rest")),
                "shows: {}", c["about"]
            );
        }
        for c in each("ungroup") {
            let out = ungroup_spaces(&read(text(&c, "rail")), text(&c, "id"));
            assert_eq!(out.as_deref().map(write).as_deref(), c["out"].as_str(), "ungroup: {}", c["about"]);
        }
        for c in each("drop") {
            let items = read(text(&c, "rail"));
            let down = c["down"].as_f64().unwrap() as f32;
            let out = space_drop_at(&items, &what(text(&c, "drag")), &what(text(&c, "target")), down, c["open"] == true);
            assert_eq!(out, c["out"].as_str().map(place), "drop: {}", c["about"]);
        }
    }

    #[test]
    fn folders_are_kept_in_the_shape_shared_with_the_web() {
        let folder = SpaceFolder { id: "k".into(), name: "Games".into(), color: "#2EE69C".into(), slugs: words("a b") };
        assert_eq!(
            serde_json::to_string(&folder).unwrap(),
            r##"{"id":"k","name":"Games","color":"#2EE69C","slugs":["a","b"]}"##
        );
        // A store from before folders keeps its order, and a folder with a field missing does not lose the store.
        let store: super::super::AppStateStore =
            serde_json::from_str(r#"{"space_order":["a","b"],"space_folders":[{"id":"k","slugs":["a","b"]}]}"#).unwrap();
        assert_eq!((store.space_order.len(), store.space_folders[0].slugs.len()), (2, 2));
        let old: super::super::AppStateStore = serde_json::from_str(r#"{"space_order":["b","a"]}"#).unwrap();
        assert_eq!(old.space_order, words("b a"));
        assert!(old.space_folders.is_empty() && old.space_folders_open.is_empty());
    }
}
