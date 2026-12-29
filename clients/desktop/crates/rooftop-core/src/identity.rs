use anyhow::{Context, Result};
#[cfg(test)]
use anyhow::anyhow;
use base64::{Engine as _, engine::general_purpose::URL_SAFE_NO_PAD};
use p256::{
    ecdsa::{Signature, SigningKey, signature::Signer},
    elliptic_curve::Generate,
};
use serde::{Deserialize, Serialize};
use std::path::PathBuf;

use crate::protocol::PublicKey;

#[derive(Debug, Serialize, Deserialize)]
struct StoredIdentity {
    d: String,
}

#[derive(Clone)]
pub struct Identity {
    signing_key: SigningKey,
    pub public_key: PublicKey,
}

impl Identity {
    pub fn generate_ephemeral() -> Self {
        let signing_key = SigningKey::generate();
        Self::from_signing_key(signing_key)
    }

    pub fn load_or_create() -> Result<Self> {
        let path = identity_path();
        if let Ok(raw) = std::fs::read_to_string(&path) {
            if let Ok(stored) = serde_json::from_str::<StoredIdentity>(&raw) {
                if let Ok(bytes) = URL_SAFE_NO_PAD.decode(&stored.d) {
                    if let Ok(key) = SigningKey::from_slice(&bytes) {
                        #[cfg(unix)]
                        {
                            use std::os::unix::fs::PermissionsExt;
                            let _ = std::fs::set_permissions(
                                &path,
                                std::fs::Permissions::from_mode(0o600),
                            );
                        }
                        return Ok(Self::from_signing_key(key));
                    }
                }
            }
        }
        let fresh = Self::generate_ephemeral();
        let stored = StoredIdentity {
            d: URL_SAFE_NO_PAD.encode(fresh.signing_key.to_bytes()),
        };
        let json = serde_json::to_string_pretty(&stored).context("serialize identity")?;
        if let Err(err) = crate::store::write_atomic_private(&path, json.as_bytes()) {
            eprintln!("[rooftop-native] unable to persist identity.json: {err}");
        }
        Ok(fresh)
    }

    fn from_signing_key(signing_key: SigningKey) -> Self {
        let point = signing_key.verifying_key().to_sec1_point(false);
        let bytes = point.as_bytes();
        let x = URL_SAFE_NO_PAD.encode(&bytes[1..33]);
        let y = URL_SAFE_NO_PAD.encode(&bytes[33..65]);

        Self {
            signing_key,
            public_key: PublicKey {
                kty: "EC".to_string(),
                crv: "P-256".to_string(),
                x,
                y,
            },
        }
    }

    /// Sign a Rooftop server challenge nonce in IEEE P1363 raw `(r || s)` base64url format
    /// (the exact format WebCrypto `crypto.subtle.verify({ name: 'ECDSA', hash: 'SHA-256' })` expects).
    pub fn sign_nonce(&self, nonce: &str) -> String {
        let sig: Signature = self.signing_key.sign(nonce.as_bytes());
        URL_SAFE_NO_PAD.encode(sig.to_bytes())
    }

    #[cfg(test)]
    pub fn verify_nonce(&self, nonce: &str, signature_b64: &str) -> Result<()> {
        use p256::ecdsa::signature::Verifier;
        let bytes = URL_SAFE_NO_PAD
            .decode(signature_b64)
            .map_err(|e| anyhow!("invalid base64url: {e}"))?;
        let sig = Signature::from_slice(&bytes).map_err(|e| anyhow!("invalid sig: {e}"))?;
        self.signing_key
            .verifying_key()
            .verify(nonce.as_bytes(), &sig)
            .map_err(|e| anyhow!("verify failed: {e}"))
    }
}

fn identity_path() -> PathBuf {
    let mut base = crate::store::config_root().unwrap_or_else(|| PathBuf::from("."));
    base.push("rooftop-native");
    base.push("identity.json");
    base
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn p256_jwk_and_raw_signature_roundtrip() {
        let id = Identity::generate_ephemeral();
        assert_eq!(id.public_key.kty, "EC");
        assert_eq!(id.public_key.crv, "P-256");
        assert_eq!(URL_SAFE_NO_PAD.decode(&id.public_key.x).unwrap().len(), 32);
        assert_eq!(URL_SAFE_NO_PAD.decode(&id.public_key.y).unwrap().len(), 32);

        let nonce = "test-challenge-nonce-123456";
        let sig = id.sign_nonce(nonce);
        assert_eq!(URL_SAFE_NO_PAD.decode(&sig).unwrap().len(), 64);
        id.verify_nonce(nonce, &sig).unwrap();
    }
}
