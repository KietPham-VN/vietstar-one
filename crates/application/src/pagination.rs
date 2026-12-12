use crate::ApplicationError;
use base64::{Engine, engine::general_purpose::URL_SAFE_NO_PAD};
use serde::{Deserialize, Serialize, de::DeserializeOwned};
use std::num::NonZeroU32;

const CURSOR_VERSION: u8 = 1;
const MAX_CURSOR_LENGTH: usize = 2048;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct PageSize(NonZeroU32);

impl PageSize {
    pub fn new(value: u32, maximum: u32) -> Result<Self, ApplicationError> {
        NonZeroU32::new(value)
            .filter(|value| value.get() <= maximum)
            .map(Self)
            .ok_or(ApplicationError::InvalidInput)
    }

    pub const fn get(self) -> u32 {
        self.0.get()
    }

    /// Request one extra row to decide whether to include a next cursor.
    pub fn fetch_limit(self) -> i64 {
        i64::from(self.get()) + 1
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum SortDirection {
    Ascending,
    Descending,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct KeysetCursor<K, I> {
    pub sort_key: K,
    pub tie_breaker: I,
}

#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct CursorEnvelope<S, C> {
    version: u8,
    scope: S,
    cursor: C,
}

impl<K, I> KeysetCursor<K, I> {
    /// Scope identifies the query's filter and sort shape. Keep authorization
    /// in the query policy because cursors are client-controlled and unsigned.
    pub fn encode(&self, scope: &str) -> Result<String, ApplicationError>
    where
        K: Serialize,
        I: Serialize,
    {
        if scope.is_empty() || scope.len() > MAX_CURSOR_LENGTH {
            return Err(ApplicationError::InvalidInput);
        }
        let bytes = serde_json::to_vec(&CursorEnvelope {
            version: CURSOR_VERSION,
            scope,
            cursor: self,
        })
        .map_err(|_| ApplicationError::Internal)?;
        let token = URL_SAFE_NO_PAD.encode(bytes);
        if token.len() > MAX_CURSOR_LENGTH {
            return Err(ApplicationError::InvalidInput);
        }
        Ok(token)
    }

    pub fn decode(token: &str, expected_scope: &str) -> Result<Self, ApplicationError>
    where
        K: DeserializeOwned,
        I: DeserializeOwned,
    {
        if expected_scope.is_empty() || token.len() > MAX_CURSOR_LENGTH {
            return Err(ApplicationError::InvalidInput);
        }
        let bytes = URL_SAFE_NO_PAD
            .decode(token)
            .map_err(|_| ApplicationError::InvalidInput)?;
        let envelope: CursorEnvelope<String, Self> =
            serde_json::from_slice(&bytes).map_err(|_| ApplicationError::InvalidInput)?;
        if envelope.version != CURSOR_VERSION || envelope.scope != expected_scope {
            return Err(ApplicationError::InvalidInput);
        }
        Ok(envelope.cursor)
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct PageRequest<C> {
    pub size: PageSize,
    pub after: Option<C>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Page<T, C> {
    pub rows: Vec<T>,
    pub next_cursor: Option<C>,
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn validates_size_and_supports_lookahead() {
        assert!(PageSize::new(0, 100).is_err());
        assert!(PageSize::new(101, 100).is_err());
        assert_eq!(PageSize::new(100, 100).unwrap().fetch_limit(), 101);
        assert_eq!(
            PageSize::new(u32::MAX, u32::MAX).unwrap().fetch_limit(),
            i64::from(u32::MAX) + 1
        );
    }

    #[test]
    fn cursor_round_trip_rejects_bad_scope_malformed_or_oversized_tokens() {
        let cursor = KeysetCursor {
            sort_key: 42,
            tie_breaker: "stable-id".to_owned(),
        };
        let token = cursor.encode("list-v1|ascending|filter:\"a\"").unwrap();
        assert_eq!(
            KeysetCursor::decode(&token, "list-v1|ascending|filter:\"a\""),
            Ok(cursor)
        );
        assert!(KeysetCursor::<i64, String>::decode(&token, "list-v1|descending").is_err());
        assert!(KeysetCursor::<i64, String>::decode("###", "list-v1").is_err());
        assert!(
            KeysetCursor::<i64, String>::decode(&"A".repeat(MAX_CURSOR_LENGTH + 1), "list-v1")
                .is_err()
        );
    }
}
