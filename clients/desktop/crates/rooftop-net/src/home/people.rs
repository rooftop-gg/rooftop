//! What the friends link knows: friends, servers, groups, requests, rings, preferences, the inventory.
use super::*;

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct FriendPerson {
    #[serde(default, rename = "profileBanner", skip_serializing_if = "Option::is_none")]
    pub profile_banner: Option<String>,
    pub id: String,
    pub name: String,
    #[serde(default, rename = "displayName")]
    pub display_name: Option<String>,
    #[serde(default)]
    pub online: bool,
    #[serde(default)]
    pub status: Option<String>,
    #[serde(default)]
    pub mood: Option<String>,
    #[serde(default, rename = "moodEmoji")]
    pub mood_emoji: Option<String>,
    #[serde(default, rename = "moodUntil")]
    pub mood_until: Option<u64>,
    #[serde(default)]
    pub color: Option<String>,
    #[serde(default)]
    pub avatar: Option<String>,
    #[serde(default)]
    pub room: Option<String>,
    #[serde(default)]
    pub base: Option<String>,
    #[serde(default)]
    pub unread: u32,
    #[serde(default, rename = "lastAt")]
    pub last_at: u64,
    #[serde(default)]
    pub blocked: bool,
    #[serde(default)]
    pub official: bool,
    #[serde(default, rename = "rooftopTeam")]
    pub rooftop_team: bool,
    #[serde(default)]
    pub early26: bool,
    #[serde(default)]
    pub o4b: bool,
    #[serde(default)]
    pub werewolf: bool,
}

/// A space on one's list, as the hub keeps it (`shared/spaces.ts`): « Tes espaces », then « Récents ».
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct SpaceEntry {
    /// The name in its address: `slug.rooftop.gg`.
    pub slug: String,
    pub name: String,
    /// `mine` (created, or come in by a friend's link) or `recent` (a public one where one talked).
    #[serde(default)]
    pub kind: String,
    /// When one last talked in its voice (0: never).
    #[serde(default)]
    pub talked: u64,
    #[serde(default)]
    pub added: u64,
    /// `public` (in the directory) or `private` (by its link only).
    #[serde(default)]
    pub access: String,
    /// One leads it (Propriétaire).
    #[serde(default)]
    pub owner: Option<bool>,
    /// Optional custom server icon file id (`<spaceBase>/files/<icon>`).
    #[serde(default)]
    pub icon: Option<String>,
    /// Optional custom server banner file id (`<spaceBase>/files/<banner>`).
    #[serde(default)]
    pub banner: Option<String>,
    /// Unread messages while away from this space.
    #[serde(default)]
    pub unread: u32,
    /// Unread mentions/replies while away from this space.
    #[serde(default)]
    pub mentions: u32,
}

impl SpaceEntry {
    pub fn is_recent(&self) -> bool {
        self.kind == "recent"
    }
    pub fn is_public(&self) -> bool {
        self.access != "private"
    }
}

pub const GROUP_MAX: usize = 10;

pub fn is_group_id(id: &str) -> bool {
    id.starts_with("g:")
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct DmGroupMember {
    pub id: String,
    pub name: String,
    #[serde(default)]
    pub avatar: Option<String>,
    #[serde(default, rename = "rooftopTeam")]
    pub rooftop_team: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct DmGroup {
    pub id: String,
    #[serde(default)]
    pub name: String,
    #[serde(default)]
    pub icon: Option<String>,
    #[serde(default)]
    pub owner: Option<String>,
    #[serde(default)]
    pub people: Vec<DmGroupMember>,
    #[serde(default)]
    pub unread: u32,
    #[serde(default, rename = "lastAt")]
    pub last_at: u64,
}

impl DmGroup {
    pub fn display_name(&self, me_id: &str) -> String {
        let trimmed = self.name.trim();
        if !trimmed.is_empty() {
            return trimmed.to_string();
        }
        let names: Vec<&str> = self
            .people
            .iter()
            .filter(|p| p.id != me_id)
            .map(|p| p.name.as_str())
            .collect();
        if names.is_empty() {
            "Groupe".to_string()
        } else {
            names.join(", ")
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct DmRequest {
    #[serde(default)]
    pub mode: Option<String>,
    pub from: String,
    #[serde(default)]
    pub name: String,
    #[serde(default)]
    pub avatar: Option<String>,
    #[serde(default)]
    pub preview: String,
    #[serde(default)]
    pub at: u64,
    #[serde(default)]
    pub unread: u32,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct MutualFriend {
    pub id: String,
    pub name: String,
    #[serde(default)]
    pub avatar: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct MutualServer {
    pub address: String,
    pub name: String,
    #[serde(default)]
    pub icon: Option<String>,
}

pub(super) fn parse_inventory_lossy(val: &serde_json::Value) -> InventorySnapshot {
    if !val.is_object() {
        return InventorySnapshot::default();
    }
    InventorySnapshot {
        crates: parse_vec_lossy(&val["crates"], "lootCrate"),
        badges: parse_vec_lossy(&val["badges"], "ownedBadge"),
        early26_voice_ms: val["early26VoiceMs"].as_u64().unwrap_or(0),
    }
}

/// Someone as the server says them: where they talk comes apart (`where: { base, room }`, `shared/home.ts`).
pub(super) fn person_from_wire(val: &serde_json::Value) -> Result<FriendPerson, serde_json::Error> {
    let mut person = serde_json::from_value::<FriendPerson>(val.clone())?;
    let said = |key: &str| val["where"][key].as_str().filter(|s| !s.trim().is_empty()).map(str::to_string);
    person.room = said("room").or(person.room);
    person.base = said("base").or(person.base);
    Ok(person)
}

/// A list of people, those who cannot be read left out.
pub(super) fn people_from_wire(val: &serde_json::Value, label: &str) -> Vec<FriendPerson> {
    val.as_array()
        .into_iter()
        .flatten()
        .filter_map(|one| {
            person_from_wire(one)
                .map_err(|err| eprintln!("[rooftop-home] skipped malformed {label} entry: {err}"))
                .ok()
        })
        .collect()
}

/// Deserialize a JSON array item-by-item so one unexpected/corrupt record never wipes an entire history page.
pub(super) fn parse_vec_lossy<T: serde::de::DeserializeOwned>(val: &serde_json::Value, label: &str) -> Vec<T> {
    let Some(arr) = val.as_array() else {
        return Vec::new();
    };
    let mut out = Vec::with_capacity(arr.len());
    for item in arr {
        match serde_json::from_value::<T>(item.clone()) {
            Ok(parsed) => out.push(parsed),
            Err(err) => eprintln!("[rooftop-home] skipped malformed {label} entry: {err}"),
        }
    }
    out
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct CustomSound {
    pub file: String,
    pub name: String,
    #[serde(default)]
    pub emoji: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct IncomingRing {
    pub with: String,
    /// Who rings: their account id (the server sends no name, it is read from one's friends).
    #[serde(default)]
    pub from: String,
    pub from_name: String,
}

impl IncomingRing {
    /// The ring as the front desk says it: `{ t: 'ring', with, from }`, the caller named from one's friends
    /// (the caller of a 1:1 call is the conversation itself), « Ami » / « Friend » only for someone unknown.
    pub fn from_wire(v: &serde_json::Value, friends: &[FriendPerson], unknown: &str) -> Self {
        let with = v["with"].as_str().unwrap_or("").to_string();
        let from = v["from"].as_str().unwrap_or("").to_string();
        let from_name = v["name"]
            .as_str()
            .filter(|s| !s.trim().is_empty())
            .map(str::to_string)
            .or_else(|| {
                friends
                    .iter()
                    .find(|f| f.id == from)
                    .or_else(|| friends.iter().find(|f| f.id == with))
                    .map(|f| f.name.clone())
            })
            .unwrap_or_else(|| unknown.to_string());
        Self { with, from, from_name }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
pub struct DmPref {
    pub with: String,
    #[serde(default)]
    pub pinned: Option<bool>,
    #[serde(default)]
    pub hidden: Option<bool>,
    #[serde(default)]
    pub muted: Option<bool>,
    #[serde(default, rename = "mutedUntil")]
    pub muted_until: Option<u64>,
}

impl DmPref {
    pub fn is_pinned(&self) -> bool {
        self.pinned == Some(true)
    }
    pub fn is_hidden(&self) -> bool {
        self.hidden == Some(true)
    }
    pub fn is_muted_now(&self, now_ms: u64) -> bool {
        self.muted == Some(true) || self.muted_until.is_some_and(|u| u > now_ms)
    }
    pub fn is_empty(&self, now_ms: u64) -> bool {
        !self.is_pinned() && !self.is_hidden() && !self.is_muted_now(now_ms)
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct LootCrate {
    pub id: String,
    pub kind: String,
    pub reward_type: String,
    pub reward_id: String,
    #[serde(default)]
    pub granted_at: u64,
    #[serde(default)]
    pub opened_at: Option<u64>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct OwnedBadge {
    pub id: String,
    #[serde(default)]
    pub earned_at: u64,
    #[serde(default = "default_badge_equipped")]
    pub equipped: bool,
}

pub(super) fn default_badge_equipped() -> bool {
    true
}

#[derive(Debug, Clone, Serialize, Deserialize, Default, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct InventorySnapshot {
    #[serde(default)]
    pub crates: Vec<LootCrate>,
    #[serde(default)]
    pub badges: Vec<OwnedBadge>,
    #[serde(default)]
    pub early26_voice_ms: u64,
}

impl InventorySnapshot {
    pub fn unopened_count(&self) -> usize {
        self.crates.iter().filter(|c| c.opened_at.is_none()).count()
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct RoomPref {
    pub room: String,
    #[serde(default)]
    pub pinned: Option<bool>,
    #[serde(default)]
    pub notify: Option<String>,
    /// Set for a while: `notify` holds until then (ms), then the room is back to `back`.
    #[serde(default)]
    pub until: Option<u64>,
    #[serde(default)]
    pub back: Option<String>,
}
