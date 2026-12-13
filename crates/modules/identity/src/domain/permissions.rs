//! The central permission catalog (ADR 0004). Every module's permissions are
//! listed here, one section per module, so a code can never authorize
//! anything identity does not know about.

use std::fmt;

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
    // Identity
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
    // Catalog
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
