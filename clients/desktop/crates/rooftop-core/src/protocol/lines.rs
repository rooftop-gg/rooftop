//! A line and what it carries: files, replies, reactions, sounds, webhooks, polls, threads, events, GIFs, links, private notes, emojis.
use super::*;

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct FileRef {
    #[serde(default)]
    pub id: String,
    #[serde(default, rename = "type")]
    pub mime: String,
    #[serde(default)]
    pub width: u32,
    #[serde(default)]
    pub height: u32,
    #[serde(default)]
    pub name: Option<String>,
    #[serde(default)]
    pub size: Option<u64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub spoiler: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub alt: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub poster: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub encrypted: Option<bool>,
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct FileAttachmentMeta {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub spoiler: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub alt: Option<String>,
    /// The name of a picture, said by who sends it: the same bytes are kept once for everyone, under nobody's name.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub name: Option<String>,
}

impl FileAttachmentMeta {
    /// What a message says of one of its files, or `None` when there is nothing to say. Only a picture's name is said:
    /// the server keeps the others'.
    pub fn of(mime: &str, name: Option<&str>, spoiler: bool, alt: Option<&str>) -> Option<Self> {
        let name = name.map(str::trim).filter(|n| !n.is_empty() && mime.starts_with("image/"));
        let meta = Self { spoiler: spoiler.then_some(true), alt: alt.map(str::to_string), name: name.map(str::to_string) };
        (meta != Self::default()).then_some(meta)
    }
}

#[cfg(test)]
mod file_meta_tests {
    use super::FileAttachmentMeta;

    #[test]
    fn a_message_says_the_name_of_its_pictures_and_of_nothing_else() {
        let said = |mime, name, spoiler, alt| FileAttachmentMeta::of(mime, name, spoiler, alt).map(|m| serde_json::to_string(&m).unwrap());
        assert_eq!(said("image/png", Some("toit.png"), false, None).as_deref(), Some(r#"{"name":"toit.png"}"#));
        assert_eq!(said("video/mp4", Some("toit.mp4"), false, None), None);
        assert_eq!(said("image/png", Some(" "), false, None), None);
        assert_eq!(said("application/pdf", Some("a.pdf"), true, Some("un plan")).as_deref(), Some(r#"{"spoiler":true,"alt":"un plan"}"#));
    }
}

/// Discord-compatible spoiler filename prefix detection (`SPOILER_...`).
pub fn is_spoiler_filename(name: &str) -> bool {
    name.starts_with("SPOILER_")
}

/// Clean optional attachment alt-text description, clamped to 1000 chars.
pub fn clean_file_alt(raw: &str) -> Option<String> {
    let cleaned: String = raw
        .chars()
        .map(|c| if c.is_control() { ' ' } else { c })
        .collect::<String>()
        .split_whitespace()
        .collect::<Vec<_>>()
        .join(" ");
    let trimmed: String = cleaned.chars().take(1000).collect();
    if trimmed.is_empty() { None } else { Some(trimmed) }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Reaction {
    #[serde(default)]
    pub emoji: String,
    #[serde(default)]
    pub by: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ReplyRef {
    pub id: u64,
    #[serde(default)]
    pub author: String,
    #[serde(default)]
    pub name: String,
    #[serde(default)]
    pub text: String,
    #[serde(default)]
    pub image: Option<String>,
    #[serde(default)]
    pub gone: Option<bool>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct PlayedSound {
    #[serde(default, rename = "box", alias = "id", skip_serializing_if = "Option::is_none")]
    pub id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub file: Option<String>,
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub name: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub emoji: Option<String>,
}

impl PlayedSound {
    /// Canonical wire representation matching `shared/soundbox.ts`:
    /// starter sounds carry only `id` (`box`), custom sounds carry `file` + `name`.
    pub fn canonical(&self) -> Self {
        if let Some(id) = &self.id {
            Self {
                id: Some(id.clone()),
                file: None,
                name: String::new(),
                emoji: None,
            }
        } else if let Some(file) = &self.file {
            Self {
                id: None,
                file: Some(file.clone()),
                name: self.name.clone(),
                emoji: None,
            }
        } else {
            self.clone()
        }
    }

    /// Wire format matching `shared/soundbox.ts`: `{ box: Starter }` or `{ file, name }`.
    pub fn to_wire_json(&self) -> serde_json::Value {
        if let Some(id) = &self.id {
            serde_json::json!({ "box": id })
        } else if let Some(file) = &self.file {
            serde_json::json!({ "file": file, "name": self.name })
        } else {
            serde_json::json!({ "name": self.name })
        }
    }

    /// Resolve emoji + human-readable label for built-in starter sounds (`{"box": "..."}`) and custom sounds.
    pub fn display_parts(&self, is_en: bool) -> (&str, String) {
        if let Some(id) = self.id.as_deref() {
            if let Some(st) = crate::soundbox::SOUNDBOX_STARTERS.iter().find(|s| s.id == id) {
                let em_out = self.emoji.as_deref().unwrap_or(st.emoji);
                let name_out = if self.name.trim().is_empty() {
                    if is_en { st.label_en } else { st.label_fr }.to_string()
                } else {
                    self.name.clone()
                };
                return (em_out, name_out);
            }
        }
        let em = self.emoji.as_deref().unwrap_or("🔊");
        let name = if self.name.trim().is_empty() {
            self.id.clone().unwrap_or_else(|| "Son".to_string())
        } else {
            self.name.clone()
        };
        (em, name)
    }
}

/// Where a member stopped reading a text channel, kept by the server for all their devices (`shared/protocol.ts`).
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct ChannelRead {
    pub channel: String,
    #[serde(rename = "upTo")]
    pub up_to: u64,
    #[serde(default)]
    pub unread: u32,
    #[serde(default)]
    pub tagged: u32,
    #[serde(default)]
    pub rewind: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct WebhookEmbedField {
    pub name: String,
    pub value: String,
    #[serde(default)]
    pub inline: Option<bool>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct WebhookWorkflowStep {
    pub name: String,
    pub state: String,
    #[serde(default)]
    pub seconds: Option<u32>,
    #[serde(default)]
    pub info: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct WebhookWorkflow {
    pub state: String,
    #[serde(default)]
    pub steps: Vec<WebhookWorkflowStep>,
    #[serde(default)]
    pub error: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct WebhookEmbed {
    #[serde(default)]
    pub title: Option<String>,
    #[serde(default)]
    pub description: Option<String>,
    #[serde(default)]
    pub url: Option<String>,
    #[serde(default)]
    pub color: Option<u32>,
    #[serde(default)]
    pub icon: Option<String>,
    #[serde(default)]
    pub thumbnail: Option<String>,
    #[serde(default, rename = "authorAvatar")]
    pub author_avatar: Option<String>,
    #[serde(default)]
    pub fields: Option<Vec<WebhookEmbedField>>,
    #[serde(default)]
    pub workflow: Option<WebhookWorkflow>,
    #[serde(default)]
    pub footer: Option<String>,
    #[serde(default)]
    pub timestamp: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct WebhookMeta {
    pub id: String,
    #[serde(default)]
    pub color: Option<String>,
    #[serde(default)]
    pub avatar: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct WebhookSummary {
    pub id: String,
    pub channel: String,
    pub name: String,
    pub color: String,
    #[serde(default)]
    pub avatar: Option<String>,
    pub enabled: bool,
    pub created_by: String,
    pub created_at: u64,
    #[serde(default)]
    pub last_used_at: Option<u64>,
    #[serde(default)]
    pub message_count: u64,
    #[serde(default)]
    pub token_hint: String,
    #[serde(default)]
    pub has_github_secret: Option<bool>,
}

/// Discreet room system event kind (voice join/leave, kick, ban, move).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum SystemEventKind {
    Join,
    Leave,
    Kick,
    Ban,
    Move,
    /// « X pinned a message »: `target` is who pinned it, the line's `reply` the message pinned.
    Pin,
    #[serde(other)]
    Unknown,
}

/// Structured room system event attached to a `Message` (backward-compatible with older clients via `text`).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct SystemEvent {
    pub kind: SystemEventKind,
    #[serde(default)]
    pub target: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub actor: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub reason: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub to: Option<String>,
}

impl SystemEvent {
    /// Format into a concise human-readable line localized in FR or EN.
    pub fn format(&self, is_en: bool) -> String {
        let suffix = self
            .reason
            .as_deref()
            .filter(|r| !r.is_empty())
            .map(|r| format!(" ({r})"))
            .unwrap_or_default();
        let target = self.target.as_str();
        let actor = self.actor.as_deref().filter(|a| !a.is_empty());
        let to = self.to.as_deref().filter(|d| !d.is_empty());
        match self.kind {
            SystemEventKind::Join => {
                if is_en {
                    format!("{target} joined the room")
                } else {
                    format!("{target} a rejoint le salon")
                }
            }
            SystemEventKind::Leave => {
                if is_en {
                    format!("{target} left the room")
                } else {
                    format!("{target} a quitté le salon")
                }
            }
            SystemEventKind::Kick => match (actor, is_en) {
                (Some(a), true) => format!("{a} kicked {target}{suffix}"),
                (Some(a), false) => format!("{a} a expulsé {target}{suffix}"),
                (None, true) => format!("{target} was kicked{suffix}"),
                (None, false) => format!("{target} a été expulsé{suffix}"),
            },
            SystemEventKind::Ban => match (actor, is_en) {
                (Some(a), true) => format!("{a} banned {target}{suffix}"),
                (Some(a), false) => format!("{a} a banni {target}{suffix}"),
                (None, true) => format!("{target} was banned{suffix}"),
                (None, false) => format!("{target} a été banni{suffix}"),
            },
            SystemEventKind::Move => match (actor, to, is_en) {
                (Some(a), Some(d), true) => format!("{a} moved {target} to {d}"),
                (Some(a), Some(d), false) => format!("{a} a déplacé {target} vers {d}"),
                (None, Some(d), true) => format!("{target} was moved to {d}"),
                (None, Some(d), false) => format!("{target} a été déplacé vers {d}"),
                (Some(a), None, true) => format!("{a} moved {target}"),
                (Some(a), None, false) => format!("{a} a déplacé {target}"),
                (None, None, true) => format!("{target} was moved"),
                (None, None, false) => format!("{target} a été déplacé"),
            },
            SystemEventKind::Pin => {
                if is_en {
                    format!("{target} pinned a message.")
                } else {
                    format!("{target} a épinglé un message.")
                }
            }
            SystemEventKind::Unknown => String::new(),
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Message {
    pub id: u64,
    #[serde(default)]
    pub channel: String,
    #[serde(default)]
    pub author: String,
    #[serde(default)]
    pub name: String,
    #[serde(default)]
    pub text: String,
    #[serde(default)]
    pub at: u64,
    #[serde(default)]
    pub files: Option<Vec<FileRef>>,
    #[serde(default)]
    pub reactions: Option<Vec<Reaction>>,
    #[serde(default)]
    pub reply: Option<ReplyRef>,
    /// A reply that does not tell the one it answers: « @ prévenir » turned off by its author.
    #[serde(default)]
    pub quiet: Option<bool>,
    #[serde(default)]
    pub wizz: Option<bool>,
    #[serde(default)]
    pub sound: Option<PlayedSound>,
    #[serde(default)]
    pub heard: Option<PlayedSound>,
    #[serde(default)]
    pub event: Option<SystemEvent>,
    #[serde(default)]
    pub embeds: Option<Vec<WebhookEmbed>>,
    #[serde(default)]
    pub webhook: Option<WebhookMeta>,
    /// When its author last changed its words (ms): shown as « edited ».
    #[serde(default)]
    pub edited: Option<u64>,
    /// Our `nonce` of the `say` that wrote it, on the live message only.
    #[serde(default)]
    pub nonce: Option<String>,
    #[serde(default)]
    pub persona: Option<crate::profiles::MessagePersona>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub e2ee: Option<crate::e2ee::EncryptedMessageEnvelope>,
}

/// A line of a chat, a room's message or a conversation's note: what an edit or a deletion from the server changes.
pub trait ChatLine {
    fn line_id(&self) -> u64;
    fn line_text(&self) -> &str;
    fn reply_mut(&mut self) -> Option<&mut ReplyRef>;
}

impl ChatLine for Message {
    fn line_id(&self) -> u64 {
        self.id
    }
    fn line_text(&self) -> &str {
        &self.text
    }
    fn reply_mut(&mut self) -> Option<&mut ReplyRef> {
        self.reply.as_mut()
    }
}

/// `edited`: the whole line in place of the one with its id, and the replies to it quote its new words. A line not
/// loaded here stays unloaded. Says whether it was on screen.
pub fn apply_edited<T: ChatLine>(list: &mut [T], line: T) -> bool {
    let id = line.line_id();
    for other in list.iter_mut() {
        if let Some(r) = other.reply_mut().filter(|r| r.id == id) {
            r.text = line.line_text().to_string();
        }
    }
    match list.iter_mut().find(|x| x.line_id() == id) {
        Some(slot) => {
            *slot = line;
            true
        }
        None => false,
    }
}

/// `unsaid` / `unnoted`: the line off the screen, and the replies to it say it is gone. Says whether it was there.
pub fn apply_unsaid<T: ChatLine>(list: &mut Vec<T>, id: u64) -> bool {
    let before = list.len();
    list.retain(|x| x.line_id() != id);
    for other in list.iter_mut() {
        if let Some(r) = other.reply_mut().filter(|r| r.id == id) {
            r.gone = Some(true);
            r.text.clear();
        }
    }
    list.len() != before
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Gif {
    pub url: String,
    pub preview: String,
    #[serde(default)]
    pub width: u32,
    #[serde(default)]
    pub height: u32,
    #[serde(default)]
    pub title: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct LinkQuote {
    pub author: String,
    pub text: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct LinkPreview {
    #[serde(default)]
    pub photos: Vec<String>,
    #[serde(default)]
    pub video: Option<String>,
    #[serde(default)]
    pub quote: Option<LinkQuote>,
    #[serde(default)]
    pub url: String,
    #[serde(default)]
    pub title: Option<String>,
    #[serde(default)]
    pub description: Option<String>,
    #[serde(default, alias = "siteName")]
    pub site: Option<String>,
    #[serde(default)]
    pub domain: Option<String>,
    #[serde(default)]
    pub image: Option<String>,
    #[serde(default)]
    pub author: Option<String>,
    #[serde(default)]
    pub handle: Option<String>,
    #[serde(default)]
    pub avatar: Option<String>,
    #[serde(default)]
    pub stats: Option<Vec<String>>,
    #[serde(default)]
    pub layout: Option<String>,
    #[serde(default)]
    pub badge: Option<String>,
    #[serde(default)]
    pub live: Option<bool>,
    #[serde(default)]
    pub kind: Option<String>,
}

/// A custom emoji uploaded to a server (max 50 per server, rendered inline via `:name:`).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct CustomEmoji {
    pub id: String,
    pub name: String,
    #[serde(rename = "fileId")]
    pub file_id: String,
    #[serde(default, rename = "createdBy")]
    pub created_by: String,
    #[serde(default, rename = "createdAt")]
    pub created_at: u64,
}

pub const CUSTOM_EMOJIS_MAX: usize = 50;

/// Normalize and validate a custom emoji shortcode name (`[a-z0-9_]{2,32}`).
pub fn clean_custom_emoji_name(raw: &str) -> Option<String> {
    let trimmed = raw.trim().trim_matches(':').to_ascii_lowercase();
    if !(2..=32).contains(&trimmed.len()) {
        return None;
    }
    if trimmed
        .bytes()
        .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'_')
    {
        Some(trimmed)
    } else {
        None
    }
}

/// Extract the custom emoji name from a `:name:` reaction/inline token.
pub fn custom_emoji_token_name(raw: &str) -> Option<&str> {
    let inner = raw.strip_prefix(':')?.strip_suffix(':')?;
    if !(2..=32).contains(&inner.len()) {
        return None;
    }
    if inner
        .bytes()
        .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'_')
    {
        Some(inner)
    } else {
        None
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct DirectNote {
    pub id: u64,
    #[serde(default)]
    pub from: String,
    #[serde(default)]
    pub name: String,
    #[serde(default)]
    pub text: String,
    #[serde(default)]
    pub at: u64,
    #[serde(default)]
    pub files: Option<Vec<FileRef>>,
    #[serde(default)]
    pub reactions: Option<Vec<Reaction>>,
    #[serde(default)]
    pub reply: Option<ReplyRef>,
    #[serde(default)]
    pub wizz: Option<bool>,
    #[serde(default)]
    pub sound: Option<PlayedSound>,
    #[serde(default)]
    pub heard: Option<PlayedSound>,
    #[serde(default)]
    pub call: Option<bool>,
    #[serde(default, rename = "callDurationSec")]
    pub call_duration_sec: Option<u64>,
    #[serde(default, rename = "callMissed")]
    pub call_missed: Option<bool>,
    #[serde(default)]
    pub system: Option<bool>,
    /// With `system`: « X pinned a message », written by who pinned it; its `reply` is the note pinned.
    #[serde(default)]
    pub pin: Option<bool>,
    /// When its author last changed its words (ms): shown as « edited ».
    #[serde(default)]
    pub edited: Option<u64>,
    /// Our `nonce` of the `say` that wrote it, on the live note only.
    #[serde(default)]
    pub nonce: Option<String>,
    #[serde(default)]
    pub persona: Option<crate::profiles::MessagePersona>,
    #[serde(default)]
    pub pinned: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub e2ee: Option<crate::e2ee::EncryptedMessageEnvelope>,
}

/// Scope for unified cross-DM / cross-server search (`search_all`).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum GlobalSearchScope {
    All,
    Dms,
    Servers,
}

impl GlobalSearchScope {
    pub fn as_wire(self) -> &'static str {
        match self {
            GlobalSearchScope::All => "all",
            GlobalSearchScope::Dms => "dms",
            GlobalSearchScope::Servers => "servers",
        }
    }

    pub fn from_wire(raw: &str) -> Self {
        match raw {
            "dms" => GlobalSearchScope::Dms,
            "servers" => GlobalSearchScope::Servers,
            _ => GlobalSearchScope::All,
        }
    }
}

/// One message hit returned by unified cross-DM / cross-server search (`search_all_results`).
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct GlobalSearchHit {
    #[serde(default)]
    pub kind: String,
    #[serde(default)]
    pub with: String,
    #[serde(default, rename = "chatName")]
    pub chat_name: String,
    #[serde(default, rename = "serverSlug")]
    pub server_slug: Option<String>,
    #[serde(default, rename = "serverName")]
    pub server_name: Option<String>,
    #[serde(default, rename = "serverUrl")]
    pub server_url: Option<String>,
    #[serde(default, rename = "parentChannelId")]
    pub parent_channel_id: Option<String>,
    pub id: u64,
    #[serde(default)]
    pub from: String,
    #[serde(default)]
    pub name: String,
    #[serde(default)]
    pub text: String,
    #[serde(default)]
    pub at: u64,
    #[serde(default)]
    pub files: Option<Vec<FileRef>>,
    #[serde(default)]
    pub embeds: Option<Vec<WebhookEmbed>>,
    #[serde(default)]
    pub pinned: Option<bool>,
}

impl ChatLine for DirectNote {
    fn line_id(&self) -> u64 {
        self.id
    }
    fn line_text(&self) -> &str {
        &self.text
    }
    fn reply_mut(&mut self) -> Option<&mut ReplyRef> {
        self.reply.as_mut()
    }
}
