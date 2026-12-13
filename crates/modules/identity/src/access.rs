//! The authorization contract other modules use (ADR 0004): the central
//! permission catalog, resource scopes and the checks that lock what they
//! rely on until commit. Everything else in identity is its own business.

pub use crate::{
    domain::{Permission, ResourceScopes, Scope},
    policy::{Lock, Principal, allowed_scopes, push_scope_filter, require, require_all},
};
