//! Opaque bearer secrets: session, password-reset and activation tokens.

use base64::{Engine, engine::general_purpose::URL_SAFE_NO_PAD};
use rand_core::{OsRng, RngCore};
use sha2::{Digest, Sha256};
use std::fmt;
use subtle::ConstantTimeEq;

const TOKEN_BYTES: usize = 32;
const TOKEN_CHARS: usize = 43;

/// 256 bits from the operating system CSPRNG, base64url without padding.
/// Only its SHA-256 digest is stored. Never printed.
#[derive(Clone, PartialEq, Eq)]
pub struct SecretToken(String);

impl fmt::Debug for SecretToken {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str("SecretToken(<redacted>)")
    }
}

impl SecretToken {
    pub fn generate() -> Self {
        let mut bytes = [0u8; TOKEN_BYTES];
        OsRng.fill_bytes(&mut bytes);
        Self(URL_SAFE_NO_PAD.encode(bytes))
    }

    /// Accepts only well-formed tokens, so arbitrary input is never hashed or queried.
    pub fn parse(value: &str) -> Option<Self> {
        let well_formed = value.len() == TOKEN_CHARS
            && URL_SAFE_NO_PAD
                .decode(value)
                .is_ok_and(|bytes| bytes.len() == TOKEN_BYTES);
        well_formed.then(|| Self(value.to_owned()))
    }

    pub fn expose(&self) -> &str {
        &self.0
    }

    pub fn digest(&self) -> [u8; 32] {
        Sha256::digest(self.0.as_bytes()).into()
    }

    /// The CSRF token bound to a browser session. It is derived one way from
    /// the session secret, so the server stores nothing extra and the CSRF
    /// value reveals nothing about the session token.
    pub fn csrf_token(&self) -> String {
        let mut hash = Sha256::new();
        hash.update(b"vietstar-csrf-v1\0");
        hash.update(self.0.as_bytes());
        URL_SAFE_NO_PAD.encode(hash.finalize())
    }

    pub fn csrf_matches(&self, presented: &str) -> bool {
        bool::from(self.csrf_token().as_bytes().ct_eq(presented.as_bytes()))
    }
}

/// Keyed digest for throttling buckets, so identifiers and addresses are not stored.
pub fn throttle_key(bucket: &str, value: &str) -> [u8; 32] {
    let mut hash = Sha256::new();
    hash.update(b"vietstar-throttle-v1\0");
    hash.update(bucket.as_bytes());
    hash.update([0]);
    hash.update(value.as_bytes());
    hash.finalize().into()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn tokens_are_unique_well_formed_and_redacted() {
        let first = SecretToken::generate();
        let second = SecretToken::generate();
        assert_ne!(first, second);
        assert_eq!(first.expose().len(), TOKEN_CHARS);
        assert_eq!(SecretToken::parse(first.expose()), Some(first.clone()));
        assert!(SecretToken::parse("short").is_none());
        assert!(SecretToken::parse(&"*".repeat(TOKEN_CHARS)).is_none());
        assert!(!format!("{first:?}").contains(first.expose()));
        assert_ne!(first.digest(), second.digest());
        assert!(first.csrf_matches(&first.csrf_token()));
        assert!(!first.csrf_matches(&second.csrf_token()));
        assert!(!first.csrf_token().contains(first.expose()));
    }
}
