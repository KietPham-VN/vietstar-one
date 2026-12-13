//! Authentication flows: login, logout, password change, reset and activation.
//!
//! Login and token redemption run before a principal exists, so they are
//! explicit transactional operations rather than authorized commands. Slow
//! Argon2 work always happens outside database transactions; the transaction
//! then confirms the verified state is still current.

use crate::{
    Handlers, Identity, Tx, UserView, actor_id, audit,
    domain::{LoginIdentifier, UserId},
    mail::{LinkMail, LinkPurpose},
    password::{Password, Verification},
    policy::{Lock, Principal, database, verify_principal},
    secret::SecretToken,
    session::{self, ClientInfo, NewSession, RevocationReason, SessionKind},
    throttle::{self, Bucket},
    tokens::{consume_tokens, issue_token},
    views,
};
use sqlx::PgConnection;
use std::net::{IpAddr, Ipv6Addr};
use uuid::Uuid;
use vietstar_application::{ApplicationError, Command, CommandHandler, PendingEvents};
use vietstar_shared_kernel::ExecutionContext;

pub struct LoginInput<'a> {
    pub identifier: &'a str,
    pub password: &'a str,
    pub kind: SessionKind,
    pub client: &'a ClientInfo,
    /// A session presented with the login request. It is revoked so a
    /// pre-set (fixated) session can never become authenticated.
    pub replaces: Option<&'a SecretToken>,
}

#[derive(Debug)]
pub struct LoginOutcome {
    pub user: UserView,
    pub session: NewSession,
}

#[derive(sqlx::FromRow)]
struct Account {
    id: Uuid,
    username: String,
    email: String,
    display_name: String,
    status: String,
    password_hash: Option<String>,
}

macro_rules! account_select {
    () => {
        "SELECT id, username, email, display_name, status, password_hash FROM identity_users"
    };
}

async fn find_account(
    connection: &mut PgConnection,
    identifier: &LoginIdentifier,
) -> Result<Option<Account>, ApplicationError> {
    let (sql, value) = match identifier {
        LoginIdentifier::Username(username) => (
            concat!(account_select!(), " WHERE username = $1"),
            username.as_str(),
        ),
        LoginIdentifier::Email(email) => (
            concat!(account_select!(), " WHERE email = $1"),
            email.as_str(),
        ),
    };
    sqlx::query_as(sql)
        .bind(value)
        .fetch_optional(connection)
        .await
        .map_err(database)
}

/// Throttle source for a client address. IPv4 sources are single addresses.
/// IPv6 sources are /64 prefixes, the smallest block normally routed to one
/// subscriber, because a host can rotate through its /64 at no cost. An
/// IPv4-mapped IPv6 address counts as its IPv4 address.
fn source_key(client: &ClientInfo) -> String {
    match client.address {
        None => "unknown".to_owned(),
        Some(IpAddr::V4(address)) => address.to_string(),
        Some(IpAddr::V6(address)) => match address.to_ipv4_mapped() {
            Some(mapped) => mapped.to_string(),
            None => {
                let [a, b, c, d, ..] = address.segments();
                format!("{}/64", Ipv6Addr::new(a, b, c, d, 0, 0, 0, 0))
            }
        },
    }
}

/// Key of the per-user login bucket: the resolved account, so its username
/// and email share one limit, or the identifier when no account matches, so
/// unknown identifiers cost the same work and throttle the same way.
fn user_key(account: Option<Uuid>, account_key: &str) -> String {
    account.map_or_else(
        || format!("identifier:{account_key}"),
        |id| format!("user:{id}"),
    )
}

/// Throttle key for an identifier even when it is malformed, so malformed
/// input cannot be used to bypass account throttling.
fn account_key(raw: &str, parsed: Option<&LoginIdentifier>) -> String {
    parsed.map_or_else(
        || raw.trim().to_lowercase().chars().take(254).collect(),
        |identifier| identifier.throttle_key().to_owned(),
    )
}

fn user_id(id: Uuid) -> Result<UserId, ApplicationError> {
    UserId::try_from(id).map_err(|_| ApplicationError::Internal)
}

mod credentials;
mod login;
mod sessions;

#[cfg(test)]
mod tests {
    use super::*;

    fn from(address: &str) -> String {
        source_key(&ClientInfo {
            user_agent: String::new(),
            address: Some(address.parse().unwrap()),
        })
    }

    #[test]
    fn ipv6_sources_are_grouped_by_their_64_bit_prefix() {
        assert_eq!(from("192.0.2.10"), "192.0.2.10");
        assert_ne!(from("192.0.2.10"), from("192.0.2.11"));
        assert_eq!(from("2001:db8:1:2:aaaa::1"), "2001:db8:1:2::/64");
        assert_eq!(
            from("2001:db8:1:2:aaaa::1"),
            from("2001:db8:1:2:ffff:1:2:3")
        );
        assert_ne!(from("2001:db8:1:2::1"), from("2001:db8:1:3::1"));
        assert_eq!(from("::ffff:192.0.2.10"), "192.0.2.10");
        assert_eq!(
            source_key(&ClientInfo {
                user_agent: String::new(),
                address: None,
            }),
            "unknown"
        );
    }

    #[test]
    fn user_keys_separate_resolved_accounts_from_identifiers() {
        let id = Uuid::now_v7();
        assert_eq!(user_key(Some(id), "alice"), format!("user:{id}"));
        assert_eq!(
            user_key(Some(id), "alice"),
            user_key(Some(id), "alice@example.vn")
        );
        assert_eq!(user_key(None, "alice"), "identifier:alice");
    }
}
