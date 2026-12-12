//! Identity value objects and the permission catalog. No SQL or transport types.

use std::fmt;
use uuid::Uuid;
use vietstar_application::ApplicationError;
use vietstar_shared_kernel::PrincipalId;

/// Users are principals; the identifier is the same UUIDv7.
pub type UserId = PrincipalId;

macro_rules! uuid_newtype {
    ($name:ident) => {
        #[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, PartialOrd, Ord)]
        pub struct $name(pub Uuid);

        impl $name {
            pub fn generate() -> Self {
                Self(Uuid::now_v7())
            }

            pub fn parse(value: &str) -> Result<Self, ApplicationError> {
                Uuid::try_parse(value)
                    .map(Self)
                    .map_err(|_| ApplicationError::InvalidInput)
            }
        }

        impl fmt::Display for $name {
            fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
                self.0.fmt(f)
            }
        }
    };
}

uuid_newtype!(RoleId);
uuid_newtype!(AssignmentId);
uuid_newtype!(GrantId);

/// Normalization: surrounding whitespace removed, ASCII letters lowercased.
/// Allowed: 3 to 64 of `a-z`, `0-9`, `.`, `_`, `-`, starting with a letter or digit.
/// Usernames never contain `@`, so a login identifier is unambiguous.
#[derive(Debug, Clone, PartialEq, Eq, Hash)]
pub struct Username(String);

impl Username {
    pub fn parse(raw: &str) -> Result<Self, ApplicationError> {
        let value = raw.trim().to_ascii_lowercase();
        let mut bytes = value.bytes();
        let valid = (3..=64).contains(&value.len())
            && bytes
                .next()
                .is_some_and(|first| first.is_ascii_lowercase() || first.is_ascii_digit())
            && bytes.all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b"._-".contains(&b));
        if !valid {
            return Err(ApplicationError::InvalidInput);
        }
        Ok(Self(value))
    }

    pub fn as_str(&self) -> &str {
        &self.0
    }
}

/// Normalization: surrounding whitespace removed and the whole address
/// lowercased. Vietstar treats the local part case-insensitively, as almost all
/// providers do. Only ASCII addresses up to 254 characters are accepted;
/// internationalized domains must be supplied in their ASCII (punycode) form.
#[derive(Debug, Clone, PartialEq, Eq, Hash)]
pub struct EmailAddress(String);

impl EmailAddress {
    pub fn parse(raw: &str) -> Result<Self, ApplicationError> {
        let value = raw.trim().to_ascii_lowercase();
        let Some((local, domain)) = value.split_once('@') else {
            return Err(ApplicationError::InvalidInput);
        };
        let local_ok = (1..=64).contains(&local.len())
            && local
                .bytes()
                .all(|b| b.is_ascii_graphic() && !b"@\"(),:;<>[\\]".contains(&b));
        let labels: Vec<&str> = domain.split('.').collect();
        let domain_ok = domain.len() <= 253
            && labels.len() >= 2
            && labels.iter().all(|label| {
                (1..=63).contains(&label.len())
                    && !label.starts_with('-')
                    && !label.ends_with('-')
                    && label
                        .bytes()
                        .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'-')
            });
        if value.len() > 254 || !local_ok || !domain_ok {
            return Err(ApplicationError::InvalidInput);
        }
        Ok(Self(value))
    }

    pub fn as_str(&self) -> &str {
        &self.0
    }
}

/// Trimmed, 1 to 200 characters, no control characters.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct DisplayName(String);

impl DisplayName {
    pub fn parse(raw: &str) -> Result<Self, ApplicationError> {
        let value = raw.trim();
        if value.is_empty() || value.chars().count() > 200 || value.chars().any(char::is_control) {
            return Err(ApplicationError::InvalidInput);
        }
        Ok(Self(value.to_owned()))
    }

    pub fn as_str(&self) -> &str {
        &self.0
    }
}

/// A login identifier is an email address when it contains `@`, otherwise a username.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum LoginIdentifier {
    Username(Username),
    Email(EmailAddress),
}

impl LoginIdentifier {
    pub fn parse(raw: &str) -> Result<Self, ApplicationError> {
        if raw.len() > 254 {
            return Err(ApplicationError::InvalidInput);
        }
        if raw.contains('@') {
            EmailAddress::parse(raw).map(Self::Email)
        } else {
            Username::parse(raw).map(Self::Username)
        }
    }

    /// Stable throttling key that does not depend on whether the account exists.
    pub fn throttle_key(&self) -> &str {
        match self {
            Self::Username(value) => value.as_str(),
            Self::Email(value) => value.as_str(),
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum UserStatus {
    PendingActivation,
    Active,
    Disabled,
}

impl UserStatus {
    pub const fn as_str(self) -> &'static str {
        match self {
            Self::PendingActivation => "pending_activation",
            Self::Active => "active",
            Self::Disabled => "disabled",
        }
    }

    pub fn from_db(value: &str) -> Self {
        match value {
            "active" => Self::Active,
            "disabled" => Self::Disabled,
            _ => Self::PendingActivation,
        }
    }
}

macro_rules! catalog {
    ($($variant:ident => $code:literal, $description:literal;)+) => {
        /// The permission catalog. Only these codes can authorize anything; codes
        /// read from the database are parsed against it and unknown ones are ignored.
        #[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, PartialOrd, Ord)]
        pub enum Permission {
            $($variant,)+
        }

        impl Permission {
            pub const ALL: &'static [Permission] = &[$(Permission::$variant,)+];

            pub const fn code(self) -> &'static str {
                match self {
                    $(Permission::$variant => $code,)+
                }
            }

            pub const fn description(self) -> &'static str {
                match self {
                    $(Permission::$variant => $description,)+
                }
            }

            pub fn parse(code: &str) -> Option<Self> {
                match code {
                    $($code => Some(Permission::$variant),)+
                    _ => None,
                }
            }
        }
    };
}

catalog! {
    UsersRead => "identity.users.read", "View user accounts";
    UsersCreate => "identity.users.create", "Create user accounts";
    UsersUpdate => "identity.users.update", "Edit user profiles and email addresses";
    UsersDisable => "identity.users.disable", "Disable and re-enable user accounts";
    RolesRead => "identity.roles.read", "View roles and role assignments";
    RolesCreate => "identity.roles.create", "Create roles";
    RolesUpdate => "identity.roles.update", "Edit roles and their permissions";
    RolesDelete => "identity.roles.delete", "Delete unassigned roles";
    RolesAssign => "identity.roles.assign", "Assign roles to and remove roles from users";
    PermissionsRead => "identity.permissions.read", "View the permission catalog and user grants";
    PermissionsGrant => "identity.permissions.grant", "Grant permissions directly to users";
    PermissionsRevoke => "identity.permissions.revoke", "Revoke direct permission grants";
    SessionsRevoke => "identity.sessions.revoke", "Revoke other users' sessions";
    AuditRead => "identity.audit.read", "View the security audit trail";
    CatalogProductsRead => "catalog.products.read", "View catalog products, including drafts and archived products";
    CatalogProductsCreate => "catalog.products.create", "Create catalog products";
    CatalogProductsUpdate => "catalog.products.update", "Edit catalog product details; published products also need catalog.products.publish";
    CatalogProductsPublish => "catalog.products.publish", "Publish and unpublish catalog products";
    CatalogProductsArchive => "catalog.products.archive", "Archive and restore catalog products";
    CatalogPhotosManage => "catalog.photos.manage", "Upload, describe, reorder and delete product photographs; published products also need catalog.products.publish";
    CatalogSiteUpdate => "catalog.site.update", "Edit the contact details shown on the public website";
}

impl fmt::Display for Permission {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(self.code())
    }
}

/// Where a grant applies. Branch, warehouse and resource scopes require a
/// registry that can confirm the referenced resource exists.
#[derive(
    Debug, Clone, PartialEq, Eq, Hash, PartialOrd, Ord, serde::Serialize, serde::Deserialize,
)]
#[serde(tag = "kind", content = "value", rename_all = "snake_case")]
pub enum Scope {
    Global,
    Branch(Uuid),
    Warehouse(Uuid),
    Resource { resource_type: String, id: Uuid },
}

impl Scope {
    pub fn resource(resource_type: &str, id: Uuid) -> Result<Self, ApplicationError> {
        let valid = resource_type.split_once('.').is_some_and(|(module, kind)| {
            [module, kind].iter().all(|part| {
                !part.is_empty()
                    && part.len() <= 64
                    && part.starts_with(|c: char| c.is_ascii_lowercase())
                    && part
                        .bytes()
                        .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'_')
            })
        });
        if !valid {
            return Err(ApplicationError::InvalidInput);
        }
        Ok(Self::Resource {
            resource_type: resource_type.to_owned(),
            id,
        })
    }

    pub fn to_db(&self) -> (&'static str, Option<&str>, Option<Uuid>) {
        match self {
            Self::Global => ("global", None, None),
            Self::Branch(id) => ("branch", None, Some(*id)),
            Self::Warehouse(id) => ("warehouse", None, Some(*id)),
            Self::Resource { resource_type, id } => ("resource", Some(resource_type), Some(*id)),
        }
    }

    pub fn from_db(kind: &str, resource_type: Option<String>, id: Option<Uuid>) -> Option<Self> {
        match (kind, resource_type, id) {
            ("global", None, None) => Some(Self::Global),
            ("branch", None, Some(id)) => Some(Self::Branch(id)),
            ("warehouse", None, Some(id)) => Some(Self::Warehouse(id)),
            ("resource", Some(resource_type), Some(id)) => {
                Some(Self::Resource { resource_type, id })
            }
            _ => None,
        }
    }

    /// Delegation: a holder can only pass on a grant at the same or a narrower
    /// scope. Without a resource hierarchy, only Global covers other scopes.
    pub fn covers(&self, other: &Self) -> bool {
        matches!(self, Self::Global) || self == other
    }
}

/// The scopes a protected resource belongs to. A grant authorizes access to the
/// resource only when its own scope matches one of them, or it is Global.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct ResourceScopes {
    pub branch: Option<Uuid>,
    pub warehouse: Option<Uuid>,
    pub resource: Option<(String, Uuid)>,
}

impl ResourceScopes {
    /// Resources with no scoped placement, such as identity administration.
    pub const GLOBAL_ONLY: Self = Self {
        branch: None,
        warehouse: None,
        resource: None,
    };

    pub fn is_covered_by(&self, scope: &Scope) -> bool {
        match scope {
            Scope::Global => true,
            Scope::Branch(id) => self.branch == Some(*id),
            Scope::Warehouse(id) => self.warehouse == Some(*id),
            Scope::Resource { resource_type, id } => self
                .resource
                .as_ref()
                .is_some_and(|(kind, resource)| kind == resource_type && resource == id),
        }
    }
}

/// Scopes in which a principal may read rows for one permission. Each comes
/// from a single grant of that permission. Empty means no access.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct AllowedScopes {
    pub global: bool,
    pub branches: Vec<Uuid>,
    pub warehouses: Vec<Uuid>,
    pub resources: Vec<(String, Uuid)>,
}

impl AllowedScopes {
    pub fn from_scopes<'a>(scopes: impl IntoIterator<Item = &'a Scope>) -> Self {
        let mut allowed = Self::default();
        for scope in scopes {
            match scope {
                Scope::Global => allowed.global = true,
                Scope::Branch(id) => allowed.branches.push(*id),
                Scope::Warehouse(id) => allowed.warehouses.push(*id),
                Scope::Resource { resource_type, id } => {
                    allowed.resources.push((resource_type.clone(), *id))
                }
            }
        }
        allowed.branches.sort_unstable();
        allowed.branches.dedup();
        allowed.warehouses.sort_unstable();
        allowed.warehouses.dedup();
        allowed.resources.sort_unstable();
        allowed.resources.dedup();
        allowed
    }

    pub fn is_empty(&self) -> bool {
        !self.global
            && self.branches.is_empty()
            && self.warehouses.is_empty()
            && self.resources.is_empty()
    }

    pub fn permits(&self, resource: &ResourceScopes) -> bool {
        self.global
            || resource
                .branch
                .is_some_and(|id| self.branches.contains(&id))
            || resource
                .warehouse
                .is_some_and(|id| self.warehouses.contains(&id))
            || resource
                .resource
                .as_ref()
                .is_some_and(|resource| self.resources.contains(resource))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn usernames_and_emails_normalize_and_reject_invalid_values() {
        assert_eq!(
            Username::parse("  Nguyen.An ").unwrap().as_str(),
            "nguyen.an"
        );
        for invalid in ["ab", "-abc", "an@b", "nguyễn", &"a".repeat(65)] {
            assert!(Username::parse(invalid).is_err(), "{invalid}");
        }
        assert_eq!(
            EmailAddress::parse(" An.Nguyen@Example.COM ")
                .unwrap()
                .as_str(),
            "an.nguyen@example.com"
        );
        for invalid in [
            "a@b",
            "@example.com",
            "a@-x.com",
            "a b@x.com",
            "a@x..com",
            "nguyễn@x.vn",
        ] {
            assert!(EmailAddress::parse(invalid).is_err(), "{invalid}");
        }
        assert!(matches!(
            LoginIdentifier::parse("Admin@Example.com").unwrap(),
            LoginIdentifier::Email(_)
        ));
        assert!(matches!(
            LoginIdentifier::parse("admin").unwrap(),
            LoginIdentifier::Username(_)
        ));
        assert!(DisplayName::parse("Nguyễn Văn An").is_ok());
        assert!(DisplayName::parse(" \t").is_err());
    }

    #[test]
    fn catalog_codes_round_trip_and_unknown_codes_are_rejected() {
        for permission in Permission::ALL {
            assert_eq!(Permission::parse(permission.code()), Some(*permission));
        }
        assert_eq!(Permission::parse("identity.users.*"), None);
        assert_eq!(Permission::parse("identity.superuser"), None);
    }

    #[test]
    fn scopes_never_widen_and_empty_allowed_scope_denies() {
        let branch = Uuid::now_v7();
        let other = Uuid::now_v7();
        let resource = ResourceScopes {
            branch: Some(branch),
            ..ResourceScopes::default()
        };
        assert!(resource.is_covered_by(&Scope::Global));
        assert!(resource.is_covered_by(&Scope::Branch(branch)));
        assert!(!resource.is_covered_by(&Scope::Branch(other)));
        assert!(!resource.is_covered_by(&Scope::Warehouse(branch)));
        assert!(!ResourceScopes::GLOBAL_ONLY.is_covered_by(&Scope::Branch(branch)));
        assert!(Scope::Global.covers(&Scope::Branch(branch)));
        assert!(!Scope::Branch(branch).covers(&Scope::Global));
        assert!(!Scope::Branch(branch).covers(&Scope::Branch(other)));
        let none = AllowedScopes::from_scopes([]);
        assert!(none.is_empty() && !none.permits(&resource));
        assert!(AllowedScopes::from_scopes([&Scope::Branch(branch)]).permits(&resource));
        assert!(Scope::resource("repair.work_order", branch).is_ok());
        assert!(Scope::resource("Repair", branch).is_err());
    }
}
