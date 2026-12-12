//! Argon2id password hashing with bounded parameters and concurrency.

use argon2::{
    Algorithm, Argon2, Params, PasswordHash, PasswordHasher as _, PasswordVerifier, Version,
    password_hash::{SaltString, rand_core::OsRng},
};
use std::{fmt, sync::Arc, time::Duration};
use tokio::sync::Semaphore;
use unicode_normalization::UnicodeNormalization;
use vietstar_application::ApplicationError;

pub const MIN_PASSWORD_CHARS: usize = 12;
pub const MAX_PASSWORD_CHARS: usize = 128;
/// Raw input cap applied before normalization, so oversized input never reaches Argon2.
const MAX_PASSWORD_BYTES: usize = 1024;

/// A plaintext password held only for hashing or verification. Never printed.
pub struct Password(String);

impl fmt::Debug for Password {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str("Password(<redacted>)")
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum PasswordRejection {
    TooShort,
    TooLong,
    Common,
    ContainsAccountName,
}

impl PasswordRejection {
    pub const fn code(self) -> &'static str {
        match self {
            Self::TooShort => "too_short",
            Self::TooLong => "too_long",
            Self::Common => "common",
            Self::ContainsAccountName => "contains_account_name",
        }
    }
}

impl Password {
    /// For verification only. Normalizes (NFKC) but applies no policy, so a
    /// password set under an older policy can still be checked.
    pub fn candidate(raw: &str) -> Result<Self, ApplicationError> {
        if raw.is_empty() || raw.len() > MAX_PASSWORD_BYTES {
            return Err(ApplicationError::InvalidInput);
        }
        let normalized: String = raw.nfkc().collect();
        if normalized.chars().count() > MAX_PASSWORD_CHARS {
            return Err(ApplicationError::InvalidInput);
        }
        Ok(Self(normalized))
    }

    /// For new passwords: 12 to 128 characters after NFKC normalization, any
    /// characters including spaces, no composition rules. Rejects common
    /// passwords, simple sequences and passwords containing the account's names.
    pub fn new_secret(raw: &str, account_names: &[&str]) -> Result<Self, PasswordRejection> {
        if raw.len() > MAX_PASSWORD_BYTES {
            return Err(PasswordRejection::TooLong);
        }
        let normalized: String = raw.nfkc().collect();
        let length = normalized.chars().count();
        if length < MIN_PASSWORD_CHARS {
            return Err(PasswordRejection::TooShort);
        }
        if length > MAX_PASSWORD_CHARS {
            return Err(PasswordRejection::TooLong);
        }
        let folded = normalized.to_lowercase();
        if is_common(&folded) {
            return Err(PasswordRejection::Common);
        }
        if account_names
            .iter()
            .map(|name| name.to_lowercase())
            .any(|name| name.chars().count() >= 4 && folded.contains(&name))
        {
            return Err(PasswordRejection::ContainsAccountName);
        }
        Ok(Self(normalized))
    }

    fn as_bytes(&self) -> &[u8] {
        self.0.as_bytes()
    }
}

const COMMON_PASSWORDS: &str = include_str!("common_passwords.txt");
const SEQUENCES: [&str; 4] = [
    "0123456789012345678901234567890123456789",
    "9876543210987654321098765432109876543210",
    "abcdefghijklmnopqrstuvwxyzabcdefghijklmnopqrstuvwxyz",
    "qwertyuiopasdfghjklzxcvbnmqwertyuiopasdfghjklzxcvbnm",
];

/// Low-variety passwords such as `aaaaaaaaaaaa`, `abababababab` or
/// `x-AAAAAAAAAAAAAAAA`: fewer than five distinct characters, or one character
/// making up half or more of the password.
fn repetitive(compact: &str) -> bool {
    let mut counts = std::collections::HashMap::<char, usize>::new();
    for c in compact.chars() {
        *counts.entry(c).or_default() += 1;
    }
    let total: usize = counts.values().sum();
    let most = counts.values().copied().max().unwrap_or(0);
    counts.len() < 5 || most * 2 >= total
}

fn is_common(folded: &str) -> bool {
    let compact: String = folded.chars().filter(|c| !c.is_whitespace()).collect();
    repetitive(&compact)
        || SEQUENCES
            .iter()
            .any(|sequence| sequence.contains(compact.as_str()))
        || COMMON_PASSWORDS
            .lines()
            .map(str::trim)
            .filter(|line| !line.is_empty() && !line.starts_with('#'))
            .any(|common| common == compact)
}

/// OWASP's minimum Argon2id configuration is m=19456 KiB, t=2, p=1. Raise it
/// after benchmarking on the deployment host; values outside these bounds are refused.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct HashingConfig {
    pub memory_kib: u32,
    pub iterations: u32,
    pub parallelism: u32,
    pub max_concurrent: usize,
    pub queue_timeout: Duration,
}

impl Default for HashingConfig {
    fn default() -> Self {
        Self {
            memory_kib: 19_456,
            iterations: 2,
            parallelism: 1,
            max_concurrent: std::thread::available_parallelism().map_or(2, |n| n.get().clamp(1, 4)),
            queue_timeout: Duration::from_secs(5),
        }
    }
}

#[derive(Debug, thiserror::Error)]
#[error(
    "password hashing parameters must satisfy 19456..=262144 KiB, 2..=10 iterations, 1..=4 lanes and 1..=16 concurrent hashes"
)]
pub struct InvalidHashingConfig;

/// Hashes and verifies passwords on Tokio's blocking pool. A semaphore bounds
/// concurrent Argon2 work, and therefore its peak memory use, to
/// `max_concurrent * memory_kib`.
pub struct PasswordHasher {
    params: Params,
    permits: Arc<Semaphore>,
    queue_timeout: Duration,
    dummy_hash: String,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Verification {
    pub valid: bool,
    /// A replacement hash when the stored one uses outdated parameters.
    pub rehash: Option<String>,
}

impl PasswordHasher {
    pub fn new(config: HashingConfig) -> Result<Self, InvalidHashingConfig> {
        if !(19_456..=262_144).contains(&config.memory_kib)
            || !(2..=10).contains(&config.iterations)
            || !(1..=4).contains(&config.parallelism)
            || !(1..=16).contains(&config.max_concurrent)
        {
            return Err(InvalidHashingConfig);
        }
        let params = Params::new(
            config.memory_kib,
            config.iterations,
            config.parallelism,
            None,
        )
        .map_err(|_| InvalidHashingConfig)?;
        let dummy_hash = hash_blocking(&params, b"vietstar-dummy-password-for-timing")
            .map_err(|_| InvalidHashingConfig)?;
        Ok(Self {
            params,
            permits: Arc::new(Semaphore::new(config.max_concurrent)),
            queue_timeout: config.queue_timeout,
            dummy_hash,
        })
    }

    pub async fn hash(&self, password: Password) -> Result<String, ApplicationError> {
        let params = self.params.clone();
        self.run(move || hash_blocking(&params, password.as_bytes()))
            .await?
            .map_err(|_| ApplicationError::Internal)
    }

    /// Verifies against `stored`, or against a dummy hash when the account does
    /// not exist or has no password, so both cases cost the same time.
    pub async fn verify(
        &self,
        password: Password,
        stored: Option<String>,
    ) -> Result<Verification, ApplicationError> {
        let params = self.params.clone();
        let exists = stored.is_some();
        let hash = stored.unwrap_or_else(|| self.dummy_hash.clone());
        self.run(move || {
            verify_blocking(&params, password.as_bytes(), &hash, exists)
                .map(|(verification, _)| verification)
        })
        .await?
    }

    async fn run<T: Send + 'static>(
        &self,
        work: impl FnOnce() -> T + Send + 'static,
    ) -> Result<T, ApplicationError> {
        let permit = tokio::time::timeout(self.queue_timeout, self.permits.clone().acquire_owned())
            .await
            .map_err(|_| ApplicationError::ResourceExhausted)?
            .map_err(|_| ApplicationError::Internal)?;
        tokio::task::spawn_blocking(move || {
            let result = work();
            drop(permit);
            result
        })
        .await
        .map_err(|_| ApplicationError::Internal)
    }
}

/// Verifies `password` against `hash` under the current `params`. Also
/// returns the parameters of any padding work done, for tests.
///
/// A wrong password checked against a hash with outdated, cheaper parameters
/// would finish faster than one checked against a current hash or the dummy
/// hash, revealing that the account exists and has not signed in since the
/// parameters were raised. Such failures are padded with Argon2 work making up
/// the difference (memory blocks times passes), so they take about as long as
/// any other failure. A correct password is rehashed instead, which costs at
/// least as much.
fn verify_blocking(
    params: &Params,
    password: &[u8],
    hash: &str,
    exists: bool,
) -> Result<(Verification, Option<Params>), ApplicationError> {
    let parsed = PasswordHash::new(hash).map_err(|_| ApplicationError::Internal)?;
    let valid = argon2(params).verify_password(password, &parsed).is_ok() && exists;
    let stored = Params::try_from(&parsed).ok();
    let outdated = parsed.algorithm != argon2::ARGON2ID_IDENT
        || stored.as_ref().is_none_or(|stored| {
            stored.m_cost() != params.m_cost()
                || stored.t_cost() != params.t_cost()
                || stored.p_cost() != params.p_cost()
        });
    if valid && outdated {
        let rehash = hash_blocking(params, password)?;
        return Ok((
            Verification {
                valid,
                rehash: Some(rehash),
            },
            None,
        ));
    }
    let padding = if outdated {
        padding(stored.as_ref(), params)
    } else {
        None
    };
    if let Some(padding) = &padding {
        let mut output = [0u8; 32];
        argon2(padding)
            .hash_password_into(password, b"vietstar-timing-padding", &mut output)
            .map_err(|_| ApplicationError::Internal)?;
    }
    Ok((
        Verification {
            valid,
            rehash: None,
        },
        padding,
    ))
}

/// Argon2 parameters whose work makes up what `stored` costs less than
/// `current`, using no more memory than `current`; `None` when `stored` costs
/// at least as much. Unknown stored parameters are padded with a full `current`
/// computation.
fn padding(stored: Option<&Params>, current: &Params) -> Option<Params> {
    let cost = |params: &Params| u64::from(params.m_cost()) * u64::from(params.t_cost());
    let Some(stored) = stored else {
        return Some(current.clone());
    };
    let deficit = cost(current).checked_sub(cost(stored)).filter(|d| *d > 0)?;
    let memory = u64::from(current.m_cost());
    let passes = deficit.div_ceil(memory);
    let blocks = deficit.div_ceil(passes).max(u64::from(Params::MIN_M_COST));
    Params::new(
        u32::try_from(blocks).ok()?,
        u32::try_from(passes).ok()?,
        1,
        None,
    )
    .ok()
}

fn argon2(params: &Params) -> Argon2<'static> {
    Argon2::new(Algorithm::Argon2id, Version::V0x13, params.clone())
}

fn hash_blocking(params: &Params, password: &[u8]) -> Result<String, ApplicationError> {
    let salt = SaltString::generate(&mut OsRng);
    argon2(params)
        .hash_password(password, &salt)
        .map(|hash| hash.to_string())
        .map_err(|_| ApplicationError::Internal)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn policy_uses_length_and_blocklists_not_composition() {
        assert_eq!(
            Password::new_secret("short pass", &[]).unwrap_err(),
            PasswordRejection::TooShort
        );
        assert_eq!(
            Password::new_secret(&"x".repeat(129), &[]).unwrap_err(),
            PasswordRejection::TooLong
        );
        for common in [
            "password1234",
            "123456789012",
            "aaaaaaaaaaaaaaaa",
            "QWERTYUIOPASDF",
        ] {
            assert_eq!(
                Password::new_secret(common, &[]).unwrap_err(),
                PasswordRejection::Common,
                "{common}"
            );
        }
        assert_eq!(
            Password::new_secret("my name is nguyen.an ok", &["nguyen.an"]).unwrap_err(),
            PasswordRejection::ContainsAccountName
        );
        assert!(Password::new_secret("cà phê sữa đá buổi sáng", &["an"]).is_ok());
        assert!(format!("{:?}", Password::candidate("secret").unwrap()).contains("redacted"));
    }
    #[test]
    fn low_variety_passwords_are_rejected() {
        for weak in [
            "abababababab",
            "e2e-AAAAAAAAAAAAAAAAAAAAAAAA",
            "1212 1212 1212",
            "zzzzzzzzzzzzzzz",
        ] {
            assert_eq!(
                Password::new_secret(weak, &[]).unwrap_err(),
                PasswordRejection::Common,
                "{weak}"
            );
        }
        for strong in [
            "correct horse battery staple",
            "a quiet harbour at dawn",
            "Mưa rơi trên phố cổ Hà Nội",
        ] {
            assert!(Password::new_secret(strong, &[]).is_ok(), "{strong}");
        }
    }

    #[tokio::test]
    async fn hashes_are_salted_phc_argon2id_and_outdated_parameters_rehash() {
        let config = HashingConfig {
            max_concurrent: 2,
            ..HashingConfig::default()
        };
        let hasher = PasswordHasher::new(config).unwrap();
        let first = hasher
            .hash(Password::candidate("correct horse battery").unwrap())
            .await
            .unwrap();
        let second = hasher
            .hash(Password::candidate("correct horse battery").unwrap())
            .await
            .unwrap();
        assert!(first.starts_with("$argon2id$v=19$m=19456,t=2,p=1$"));
        assert_ne!(first, second, "salts must differ");
        let ok = hasher
            .verify(
                Password::candidate("correct horse battery").unwrap(),
                Some(first.clone()),
            )
            .await
            .unwrap();
        assert_eq!(
            ok,
            Verification {
                valid: true,
                rehash: None
            }
        );
        let wrong = hasher
            .verify(
                Password::candidate("wrong horse").unwrap(),
                Some(first.clone()),
            )
            .await
            .unwrap();
        assert!(!wrong.valid);
        let missing = hasher
            .verify(Password::candidate("anything").unwrap(), None)
            .await
            .unwrap();
        assert!(!missing.valid);

        let stronger = PasswordHasher::new(HashingConfig {
            iterations: 3,
            ..config
        })
        .unwrap();
        let upgraded = stronger
            .verify(
                Password::candidate("correct horse battery").unwrap(),
                Some(first.clone()),
            )
            .await
            .unwrap();
        assert!(upgraded.valid);
        assert!(upgraded.rehash.unwrap().contains("m=19456,t=3,p=1"));
        // A wrong password against the outdated hash is padded up to the
        // current cost, so it fails no faster than against a current hash.
        let wrong_outdated = stronger
            .verify(Password::candidate("wrong horse").unwrap(), Some(first))
            .await
            .unwrap();
        assert!(!wrong_outdated.valid && wrong_outdated.rehash.is_none());
        assert!(
            PasswordHasher::new(HashingConfig {
                memory_kib: 4096,
                ..config
            })
            .is_err()
        );
    }

    #[test]
    fn failures_against_outdated_hashes_are_padded_to_the_current_cost() {
        let old = Params::new(19_456, 2, 1, None).unwrap();
        let current = Params::new(19_456, 3, 1, None).unwrap();
        let stored = hash_blocking(&old, b"correct horse battery").unwrap();
        let current_hash = hash_blocking(&current, b"correct horse battery").unwrap();

        let (wrong, padded) = verify_blocking(&current, b"wrong horse", &stored, true).unwrap();
        assert!(!wrong.valid && wrong.rehash.is_none());
        let padded = padded.expect("a cheaper stored hash is padded");
        assert_eq!(
            u64::from(padded.m_cost()) * u64::from(padded.t_cost()),
            19_456,
            "the padding makes up exactly the missing pass"
        );
        assert!(padded.m_cost() <= current.m_cost());

        // Correct passwords are rehashed instead; current hashes need nothing.
        let (right, padded) =
            verify_blocking(&current, b"correct horse battery", &stored, true).unwrap();
        assert!(right.valid && right.rehash.is_some() && padded.is_none());
        let (_, padded) = verify_blocking(&current, b"wrong horse", &current_hash, true).unwrap();
        assert!(padded.is_none());
        // A costlier stored hash is never padded further.
        let (_, padded) = verify_blocking(&old, b"wrong horse", &current_hash, true).unwrap();
        assert!(padded.is_none());

        // Memory-heavier current settings are made up in passes, never more memory.
        let big = Params::new(65_536, 2, 1, None).unwrap();
        let pad = padding(Some(&old), &big).unwrap();
        assert!(pad.m_cost() <= big.m_cost());
        let made_up = u64::from(pad.m_cost()) * u64::from(pad.t_cost());
        let deficit = 65_536 * 2 - 19_456 * 2;
        assert!(made_up >= deficit && made_up < deficit + u64::from(pad.t_cost()));
        assert_eq!(padding(None, &current), Some(current.clone()));
    }
}
