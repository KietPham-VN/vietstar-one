use crate::DomainError;
use serde::{Deserialize, Serialize};
use std::fmt;
use uuid::{Uuid, Variant, Version};

macro_rules! uuid_v7_id {
    ($name:ident) => {
        #[derive(
            Debug, Clone, Copy, PartialEq, Eq, Hash, PartialOrd, Ord, Serialize, Deserialize,
        )]
        #[serde(try_from = "Uuid", into = "Uuid")]
        pub struct $name(Uuid);

        impl $name {
            pub fn generate() -> Self {
                Self(Uuid::now_v7())
            }

            pub const fn as_uuid(self) -> Uuid {
                self.0
            }
        }

        impl TryFrom<Uuid> for $name {
            type Error = DomainError;

            fn try_from(value: Uuid) -> Result<Self, Self::Error> {
                if value.get_variant() != Variant::RFC4122
                    || value.get_version() != Some(Version::SortRand)
                {
                    return Err(DomainError::InvalidIdentifier);
                }
                Ok(Self(value))
            }
        }

        impl From<$name> for Uuid {
            fn from(value: $name) -> Self {
                value.0
            }
        }

        impl fmt::Display for $name {
            fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
                self.0.fmt(f)
            }
        }
    };
}

uuid_v7_id!(AggregateId);
uuid_v7_id!(RequestId);
uuid_v7_id!(CorrelationId);
uuid_v7_id!(EventId);
uuid_v7_id!(CausationId);
uuid_v7_id!(PrincipalId);
uuid_v7_id!(SessionId);

impl From<EventId> for CausationId {
    fn from(id: EventId) -> Self {
        Self(id.0)
    }
}

impl From<RequestId> for CausationId {
    fn from(id: RequestId) -> Self {
        Self(id.0)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn ids_enforce_v7_and_preserve_causation() {
        let request = RequestId::generate();
        assert_eq!(request.as_uuid().get_version(), Some(Version::SortRand));
        assert_eq!(RequestId::try_from(request.as_uuid()), Ok(request));
        assert_eq!(CausationId::from(request).as_uuid(), request.as_uuid());
        assert_eq!(
            AggregateId::try_from(Uuid::nil()),
            Err(DomainError::InvalidIdentifier)
        );
    }
}
