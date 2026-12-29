//! Canonical wire types & scope derivation for SOTA 2027 E2EE Messaging
//! (1:1 DMs, Group DMs, Opt-in Encrypted Private Channels, Encrypted Attachments, and Account Key Vaults).
//!
//! Mirrors `shared/e2ee.ts` 1:1.

use serde::{Deserialize, Deserializer, Serialize};

fn deserialize_double_option<'de, T, D>(de: D) -> Result<Option<Option<T>>, D::Error>
where
    T: Deserialize<'de>,
    D: Deserializer<'de>,
{
    Option::<T>::deserialize(de).map(Some)
}

pub const DM_MLS_SUITE: &str = "mls-xwing-dm-v1";

fn normalize_origin(server_origin: &str) -> String {
    let trimmed = server_origin.trim();
    if trimmed.is_empty() {
        return String::new();
    }
    let candidate = if trimmed.contains("://") {
        trimmed.to_string()
    } else {
        format!("https://{trimmed}")
    };
    if let Ok(u) = url::Url::parse(&candidate) {
        if let Some(host) = u.host_str() {
            let host = host.to_lowercase();
            let port_part = match u.port() {
                Some(p) => format!(":{p}"),
                None => String::new(),
            };
            return format!("{}://{host}{port_part}", u.scheme().to_lowercase());
        }
    }
    trimmed.to_lowercase().trim_end_matches('/').to_string()
}

/// Origin-bound, length-prefixed MLS scope for a 1:1 DM (`sorted pair a:b`; account IDs contain no colons)
/// or Group DM (`g:...`), matching `shared/e2ee.ts::dmMlsScope` byte-for-byte.
pub fn dm_mls_scope(server_origin: &str, conv_key: &str) -> String {
    let normalized = normalize_origin(server_origin);
    format!(
        "rooftop-dm-v1:{}:{normalized}:{}",
        normalized.len(),
        conv_key.trim()
    )
}

/// Canonical DM conversation key matching `shared/e2ee.ts::canonicalDmConvKey`.
pub fn canonical_dm_conv_key(a: &str, b_or_group: &str) -> String {
    if a.starts_with("g:") {
        a.to_string()
    } else if b_or_group.starts_with("g:") {
        b_or_group.to_string()
    } else if a <= b_or_group {
        format!("{a}:{b_or_group}")
    } else {
        format!("{b_or_group}:{a}")
    }
}

/// Collision-free MLS scope for an opt-in Encrypted Private Channel,
/// matching `shared/e2ee.ts::channelMlsScope` byte-for-byte.
pub fn channel_mls_scope(server_origin: &str, channel_id: &str) -> String {
    let normalized = normalize_origin(server_origin);
    format!(
        "rooftop-ch-v1:{}:{normalized}:{}",
        normalized.len(),
        channel_id.trim()
    )
}

/// Length-prefixed multi-device credential matching `shared/e2ee.ts::encodeDeviceCredential`.
pub fn encode_device_credential(owner_id: &str, device_id: &str) -> String {
    format!(
        "{}:{}:{}:{}",
        owner_id.len(),
        owner_id,
        device_id.len(),
        device_id
    )
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct SealedVaultBlob {
    pub v: u8,
    pub iv_b64: String,
    pub ct_b64: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct EncryptedMessageEnvelope {
    pub v: u8,
    pub suite: String,
    pub epoch: u64,
    pub sender_device: String,
    pub iv_b64: String,
    pub ct_b64: String,
    pub sig_b64: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct E2eeAttachmentDescriptor {
    pub id: String,
    pub key_b64: String,
    pub iv_b64: String,
    pub sha256_hex: String,
    pub name: String,
    pub mime: String,
    pub size: u64,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub width: Option<u32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub height: Option<u32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub spoiler: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub alt: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct MessageAppearance {
    #[serde(skip_serializing_if = "Option::is_none")]
    color: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    style: Option<crate::profiles::ChatStyle>,
}

impl MessageAppearance {
    fn cleaned(self) -> Option<Self> {
        let color = self.color.as_deref().and_then(crate::profiles::clean_hex_str);
        let style = self.style.as_ref().and_then(crate::profiles::ChatStyle::cleaned);
        (color.is_some() || style.is_some()).then_some(Self { color, style })
    }

    pub fn from_persona(p: &crate::profiles::MessagePersona) -> Option<Self> {
        Self { color: p.color.clone(), style: p.style.clone() }.cleaned()
    }

    /// The sender identity still comes from the conversation, never from the style.
    pub fn into_persona(self) -> crate::profiles::MessagePersona {
        crate::profiles::MessagePersona {
            id: None, name: String::new(), handle: None, avatar: None,
            color: self.color, style: self.style,
        }
    }
}

// Unsupported fonts or malformed presentation data must not hide readable text.
fn read_appearance<'de, D: Deserializer<'de>>(de: D) -> Result<Option<MessageAppearance>, D::Error> {
    let value = serde_json::Value::deserialize(de)?;
    Ok(serde_json::from_value::<MessageAppearance>(value).ok().and_then(MessageAppearance::cleaned))
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct E2eeDecryptedMessage {
    #[serde(default, deserialize_with = "read_appearance", skip_serializing_if = "Option::is_none")]
    pub appearance: Option<MessageAppearance>,
    pub v: u8,
    pub text: String,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub attachments: Vec<E2eeAttachmentDescriptor>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub edit_msg_id: Option<u64>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct E2eeDeviceBundle {
    pub owner_id: String,
    pub device_id: String,
    pub identity_pub: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub key_package: Option<String>,
    pub remaining_kps: usize,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct E2eeMlsStoredEvent {
    pub id: i64,
    pub scope: String,
    pub epoch: u64,
    pub kind: String,
    pub sender_owner: String,
    pub sender_device: String,
    pub payload: String,
    pub created_at: i64,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct E2eeVaultRecord {
    pub version: u64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub prf_cred_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub wrapped_by_prf: Option<SealedVaultBlob>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub wrapped_by_recovery: Option<SealedVaultBlob>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub keyring: Option<SealedVaultBlob>,
    pub updated_at: i64,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "op", rename_all = "snake_case")]
pub enum E2eeClientOp {
    #[serde(rename_all = "camelCase")]
    PublishDevice {
        device_id: String,
        identity_pub: String,
        key_packages: Vec<String>,
    },
    #[serde(rename_all = "camelCase")]
    RevokeDevice { device_id: String },
    #[serde(rename_all = "camelCase")]
    FetchDevices { scope: String, target: String },
    #[serde(rename_all = "camelCase")]
    Commit {
        scope: String,
        target: String,
        expected_epoch: u64,
        commit: String,
        #[serde(skip_serializing_if = "Option::is_none")]
        welcome: Option<String>,
        #[serde(default, skip_serializing_if = "Vec::is_empty")]
        added_credentials: Vec<String>,
        #[serde(default, skip_serializing_if = "Vec::is_empty")]
        removed_credentials: Vec<String>,
        #[serde(skip_serializing_if = "Option::is_none")]
        is_bootstrap: Option<bool>,
    },
    #[serde(rename_all = "camelCase")]
    Sync {
        scope: String,
        target: String,
        after_epoch: i64,
        #[serde(skip_serializing_if = "Option::is_none")]
        device_id: Option<String>,
    },
    VaultGet,
    #[serde(rename_all = "camelCase")]
    VaultPut {
        expected_version: u64,
        #[serde(
            default,
            deserialize_with = "deserialize_double_option",
            skip_serializing_if = "Option::is_none"
        )]
        prf_cred_id: Option<Option<String>>,
        #[serde(
            default,
            deserialize_with = "deserialize_double_option",
            skip_serializing_if = "Option::is_none"
        )]
        wrapped_by_prf: Option<Option<SealedVaultBlob>>,
        #[serde(
            default,
            deserialize_with = "deserialize_double_option",
            skip_serializing_if = "Option::is_none"
        )]
        wrapped_by_recovery: Option<Option<SealedVaultBlob>>,
        #[serde(
            default,
            deserialize_with = "deserialize_double_option",
            skip_serializing_if = "Option::is_none"
        )]
        keyring: Option<Option<SealedVaultBlob>>,
    },
    #[serde(rename_all = "camelCase")]
    KtProof {
        owner_id: String,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        from_tree_size: Option<u64>,
    },
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "op", rename_all = "snake_case")]
pub enum E2eeServerOp {
    #[serde(rename_all = "camelCase")]
    DevicePublished {
        device_id: String,
        remaining_kps: usize,
    },
    #[serde(rename_all = "camelCase")]
    KpLow {
        device_id: String,
        remaining_kps: usize,
    },
    #[serde(rename_all = "camelCase")]
    DeviceRevoked {
        owner_id: String,
        device_id: String,
        #[serde(default)]
        scope: Option<String>,
    },
    #[serde(rename_all = "camelCase")]
    RejoinRequested {
        scope: String,
        target: String,
        owner_id: String,
        device_id: String,
    },
    #[serde(rename_all = "camelCase")]
    Devices {
        scope: String,
        target: String,
        group_epoch: Option<u64>,
        devices: Vec<E2eeDeviceBundle>,
        events: Vec<E2eeMlsStoredEvent>,
        #[serde(default)]
        has_more: bool,
    },
    #[serde(rename_all = "camelCase")]
    CommitAck {
        scope: String,
        target: String,
        epoch: u64,
    },
    #[serde(rename_all = "camelCase")]
    CasConflict {
        scope: String,
        target: String,
        current_epoch: u64,
        events: Vec<E2eeMlsStoredEvent>,
        #[serde(default)]
        has_more: bool,
    },
    #[serde(rename_all = "camelCase")]
    Commit {
        scope: String,
        target: String,
        epoch: u64,
        sender_owner: String,
        sender_device: String,
        commit: String,
    },
    #[serde(rename_all = "camelCase")]
    Welcome {
        scope: String,
        target: String,
        epoch: u64,
        sender_owner: String,
        sender_device: String,
        welcome: String,
        target_credential: String,
    },
    #[serde(rename_all = "camelCase")]
    SyncEvents {
        scope: String,
        target: String,
        current_epoch: Option<u64>,
        events: Vec<E2eeMlsStoredEvent>,
        #[serde(default)]
        has_more: bool,
        #[serde(default)]
        epoch_gap: bool,
    },
    Vault {
        vault: Option<E2eeVaultRecord>,
    },
    VaultConflict {
        vault: E2eeVaultRecord,
    },
    #[serde(rename_all = "camelCase")]
    KtProof {
        owner_id: String,
        sth: rooftop_crypto::kt::KtSignedTreeHead,
        #[serde(default)]
        from_tree_size: Option<u64>,
        #[serde(default)]
        consistency_proof: Vec<String>,
        #[serde(default)]
        leaves: Vec<rooftop_crypto::kt::KtLogLeaf>,
    },
    #[serde(rename_all = "camelCase")]
    E2eeError {
        code: String,
        #[serde(default)]
        detail: Option<String>,
        #[serde(default)]
        scope: Option<String>,
        #[serde(default)]
        op_name: Option<String>,
    },
    #[serde(other)]
    Unknown,
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn dm_and_channel_scopes_match_typescript_byte_for_byte() {
        assert_eq!(
            dm_mls_scope("https://ROOFTOP.GG/", &canonical_dm_conv_key("a-2", "a-1")),
            "rooftop-dm-v1:18:https://rooftop.gg:a-1:a-2"
        );
        assert_eq!(
            dm_mls_scope("https://rooftop.gg", &canonical_dm_conv_key("a-1", "g:grp1")),
            "rooftop-dm-v1:18:https://rooftop.gg:g:grp1"
        );
        assert_eq!(
            channel_mls_scope("https://hub.rooftop.gg/", "ch-secret"),
            "rooftop-ch-v1:22:https://hub.rooftop.gg:ch-secret"
        );
        assert_ne!(
            channel_mls_scope("https://h:8080", "r"),
            channel_mls_scope("https://h", "8080:r")
        );
    }

    #[test]
    fn unknown_server_op_deserializes_safely() {
        let parsed: E2eeServerOp = serde_json::from_str(r#"{"op":"future_op_v2","x":1}"#).unwrap();
        assert_eq!(parsed, E2eeServerOp::Unknown);
    }

    #[test]
    fn vault_put_preserves_explicit_null_vs_absent_fields() {
        let raw = r#"{"op":"vault_put","expectedVersion":2,"prfCredId":null,"wrappedByPrf":null}"#;
        let parsed: E2eeClientOp = serde_json::from_str(raw).unwrap();
        assert_eq!(
            parsed,
            E2eeClientOp::VaultPut {
                expected_version: 2,
                prf_cred_id: Some(None),
                wrapped_by_prf: Some(None),
                wrapped_by_recovery: None,
                keyring: None,
            }
        );
    }

    #[test]
    fn vault_envelope_and_attachment_wire_json_match_typescript_contract() {
        // Verifies exact mixed casing matching `shared/e2ee.ts`:
        // outer E2eeVaultRecord uses camelCase (`wrappedByPrf`, `wrappedByRecovery`, `updatedAt`),
        // inner SealedVaultBlob / EncryptedMessageEnvelope / E2eeAttachmentDescriptor use snake_case.
        let ts_vault_frame = r#"{
            "op":"vault",
            "vault":{
                "version":3,
                "prfCredId":"cred-abc",
                "wrappedByPrf":{"v":1,"iv_b64":"AAAAAAAAAAAAAAAA","ct_b64":"AQIDBA=="},
                "wrappedByRecovery":{"v":1,"iv_b64":"BBBBBBBBBBBBBBBB","ct_b64":"BQYHCA=="},
                "keyring":{"v":1,"iv_b64":"CCCCCCCCCCCCCCCC","ct_b64":"CQ=="},
                "updatedAt":1700000000000
            }
        }"#;
        let parsed: E2eeServerOp = serde_json::from_str(ts_vault_frame).unwrap();
        let roundtrip = serde_json::to_value(&parsed).unwrap();
        assert_eq!(roundtrip["op"], "vault");
        assert_eq!(roundtrip["vault"]["wrappedByPrf"]["iv_b64"], "AAAAAAAAAAAAAAAA");
        assert_eq!(roundtrip["vault"]["wrappedByRecovery"]["ct_b64"], "BQYHCA==");
        assert_eq!(roundtrip["vault"]["updatedAt"], 1700000000000u64);

        let ts_env = r#"{"v":1,"suite":"mls-xwing-dm-v1","epoch":4,"sender_device":"dev-1","iv_b64":"AAAAAAAAAAAAAAAA","ct_b64":"AQID","sig_b64":"BAUG"}"#;
        let env: EncryptedMessageEnvelope = serde_json::from_str(ts_env).unwrap();
        assert_eq!(env.sender_device, "dev-1");
        assert_eq!(env.sig_b64, "BAUG");
    }

    #[test]
    fn private_message_keeps_font_and_color_across_history_roundtrip() {
        let wire = serde_json::json!({
            "v": 1, "text": "Salut",
            "appearance": {"color": "#123456", "style": {"font": "terminal", "bold": true}}
        });
        let message: E2eeDecryptedMessage = serde_json::from_value(wire.clone()).unwrap();
        assert_eq!(serde_json::to_value(message).unwrap(), wire);
    }

    #[test]
    fn old_and_unsupported_styles_do_not_hide_the_message_or_change_identity() {
        for extra in [serde_json::Value::Null, serde_json::json!({"style":{"font":"future"}}),
                      serde_json::json!({"color":"invalid", "name":"spoof"})] {
            let item: E2eeDecryptedMessage = serde_json::from_value(serde_json::json!({
                "v":1, "text":"hello", "appearance": extra
            })).unwrap();
            assert_eq!(serde_json::to_value(item).unwrap(), serde_json::json!({"v":1, "text":"hello"}));
        }
        let old: E2eeDecryptedMessage = serde_json::from_str(r#"{"v":1,"text":"old"}"#).unwrap();
        assert!(old.appearance.is_none());
    }
}
