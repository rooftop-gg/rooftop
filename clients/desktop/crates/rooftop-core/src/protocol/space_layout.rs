//! The servers column kept on the account, as the friends link says it (`shared/home.ts`).
use crate::store::SpaceFolder;
use serde::{Deserialize, Serialize};

/// The account's servers column: `welcome.spaceLayout`, and what a `space_layout` message holds.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(default)]
pub struct SpaceLayout {
    pub order: Vec<String>,
    pub folders: Vec<SpaceFolder>,
    /// When the account saved it, by the server's clock, later at each write; 0: it never did.
    pub at: u64,
}

impl SpaceLayout {
    /// The layout in a `welcome`; `None` from an older server, which keeps none: this device's own stays, and nothing is sent.
    pub fn in_welcome(welcome: &serde_json::Value) -> Option<Self> {
        Self::deserialize(welcome.get("spaceLayout")?).ok()
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn the_servers_column_reads_as_the_hub_sends_it() {
        let games = json!({ "id": "k3x", "name": "Games", "color": "#2EE69C", "slugs": ["b", "c"] });
        let welcome = json!({ "t": "welcome", "spaceLayout": { "order": ["a", "b", "c"], "folders": [games], "at": 1_790_000_000_000u64 } });
        let kept = SpaceLayout::in_welcome(&welcome).unwrap();
        assert_eq!((kept.order.join(" ").as_str(), kept.at), ("a b c", 1_790_000_000_000));
        assert_eq!(serde_json::to_value(&kept.folders[0]).unwrap(), games);
        // The live message holds the same, and what a later server adds to it is harmless.
        let live = json!({
            "t": "space_layout", "order": ["a", "b", "c"], "at": 1_790_000_000_000u64, "new": {},
            "folders": [{ "id": "k3x", "name": "Games", "color": "#2EE69C", "slugs": ["b", "c"], "new": 1 }],
        });
        assert_eq!(serde_json::from_value::<SpaceLayout>(live).unwrap(), kept);
    }

    #[test]
    fn never_saved_is_not_an_older_server() {
        let never = json!({ "spaceLayout": { "order": [], "folders": [], "at": 0 } });
        assert_eq!(SpaceLayout::in_welcome(&never), Some(SpaceLayout::default()));
        assert_eq!(SpaceLayout::in_welcome(&json!({ "t": "welcome", "friends": [] })), None);
        assert_eq!(SpaceLayout::in_welcome(&json!({ "spaceLayout": null })), None);
    }
}
