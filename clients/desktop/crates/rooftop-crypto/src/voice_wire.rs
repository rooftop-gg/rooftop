//! What a call's encryption says on the wire and shows on screen, the same in every app: `shared/mls.ts`, 1:1.

use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MlsPendingPeer {
    pub id: String,
    #[serde(default)]
    pub key_package: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "op", rename_all = "snake_case")]
pub enum MlsClientOp {
    Join {
        suite: String,
        #[serde(rename = "keyPackage")]
        key_package: String,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        ask: Option<u64>,
    },
    Commit {
        epoch: u64,
        commit: String,
        #[serde(skip_serializing_if = "Option::is_none")]
        welcome: Option<String>,
        #[serde(default, skip_serializing_if = "Vec::is_empty")]
        added: Vec<String>,
        #[serde(default, skip_serializing_if = "Vec::is_empty")]
        removed: Vec<String>,
        #[serde(default, skip_serializing_if = "Vec::is_empty")]
        rejected: Vec<String>,
    },
    Reject {
        rejected: Vec<String>,
    },
    Rekey {
        suite: String,
        #[serde(rename = "keyPackage")]
        key_package: String,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        ask: Option<u64>,
    },
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "op", rename_all = "snake_case")]
pub enum MlsServerOp {
    State {
        #[serde(default)]
        suite: String,
        #[serde(default)]
        epoch: u64,
        #[serde(default)]
        committer: String,
        #[serde(rename = "inGroup", default)]
        in_group: Vec<String>,
        #[serde(default)]
        pending: Vec<MlsPendingPeer>,
        #[serde(rename = "pendingRemoves", default)]
        pending_removes: Vec<String>,
        #[serde(rename = "legacyPeers", default)]
        legacy_peers: Vec<String>,
        #[serde(default)]
        reset: Option<bool>,
    },
    Pending {
        id: String,
        #[serde(rename = "keyPackage", default)]
        key_package: String,
    },
    Left {
        id: String,
    },
    CommitAck {
        epoch: u64,
    },
    Commit {
        epoch: u64,
        commit: String,
        from: String,
    },
    Welcome {
        epoch: u64,
        welcome: String,
        from: String,
    },
    CasConflict {
        epoch: u64,
    },
    Rejected {
        #[serde(default)]
        reason: String,
    },
    LegacyPeers {
        #[serde(rename = "legacyPeers", default)]
        legacy_peers: Vec<String>,
    },
}

/// What the server says, with the number of the last request it had read from us (`ask` in `shared/mls.ts`): said with
/// another number than our last, it is about who we were before. Absent when the server is older.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct MlsServerMsg {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub ask: Option<u64>,
    #[serde(flatten)]
    pub op: MlsServerOp,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum VoiceE2eeStatus {
    #[default]
    Off,
    Negotiating,
    Active,
    Warning,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum VoiceE2eeWarning {
    GhostPeer,
    DowngradeBlocked,
    LegacyMixed,
    E2eeUnavailable,
}

#[derive(Debug, Clone, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct VoiceE2eeState {
    pub status: VoiceE2eeStatus,
    pub suite: Option<String>,
    pub epoch: u64,
    pub privacy_code: String,
    pub verified_members: Vec<String>,
    pub unverified_peers: Vec<String>,
    pub legacy_peers: Vec<String>,
    pub warning_reason: Option<VoiceE2eeWarning>,
}
