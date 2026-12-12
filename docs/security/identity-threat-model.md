# Identity threat model

This threat model covers Phase 04 identity and access management. For the
design, see [ADR 0003](../adr/0003-identity-and-access-management.md). It uses
STRIDE per asset. Each threat links to its mitigation and to the test that
checks it.

## Assets and trust boundaries

| Asset | Where it lives |
| --- | --- |
| Passwords | Argon2id PHC strings in `identity_users.password_hash` |
| Session tokens | Browser cookie or native client memory. The server keeps only SHA-256 digests. |
| Reset and activation tokens | Email links. The server keeps only digests. |
| Authorization data | Roles, assignments and grants, plus the permission catalog |
| Audit trail | `audit_records`, actions prefixed `identity.` |

```mermaid
flowchart LR
    subgraph Internet
        BR[Browser]
        NC[Native client]
        AT[Attacker site]
    end
    subgraph Edge
        CA[Caddy / reverse proxy]
    end
    subgraph Server
        GW[gRPC + gRPC-Web listener]
        ID[Identity module]
    end
    DB[(PostgreSQL)]
    MAIL[SMTP relay]
    OP[Operator shell: vietstar-admin]
    BR -- cookie + Origin + CSRF --> CA --> GW
    NC -- Bearer over HTTP/2 --> GW
    AT -. cross-site requests .-> CA
    GW --> ID --> DB
    ID -- links built from configured base URL --> MAIL
    OP -- DATABASE_URL, password via prompt or stdin --> DB
```

The trust boundaries are:

1. The browser and native networks. All headers are untrusted, including
   `Origin`, `Cookie`, `Authorization` and `X-Forwarded-For`.
2. The reverse proxy. It is trusted only when its address is listed in
   `VIETSTAR_TRUSTED_PROXIES`.
3. The database. It is trusted, but leaked contents must not yield usable
   credentials.
4. The operator shell. It is trusted. It is the only way to bootstrap or
   recover administrators.

## Threats and mitigations

| # | Threat | Mitigation | Verified by |
| --- | --- | --- | --- |
| S1 | Credential stuffing, online guessing, concurrent bursts | Atomic reservation before verification; per-(account, source), account and source throttles with expiring, doubling blocks; generic `UNAUTHENTICATED`; common-password and low-variety rejection | `login_is_generic_throttled_and_never_locks_out_permanently`, `concurrent_guesses_cannot_overrun_the_throttle`, password unit tests |
| S2 | Account enumeration through login, reset or timing | Dummy Argon2 verify for unknown accounts; identical errors for unknown, wrong-password, pending and disabled accounts; failure audits and reset work run after the response; reset always succeeds; throttled reset sends no mail | same tests, `password_reset_links_are_single_use_expire_and_revoke_sessions` |
| S3 | Session token theft from the database | Only SHA-256 digests are stored; tokens carry 256 bits of entropy | `sessions_expire_rotate_and_revoke` (digest check) |
| S4 | Session token theft through XSS | HttpOnly cookie; the token never appears in response bodies; the CSRF token is kept in memory only, with no local or session storage | `browser_sessions_require_cookie_origin_and_csrf`; frontend review |
| S5 | Replaying a browser cookie as a bearer token, or the reverse | Session kind must match the transport; cookies are accepted only on gRPC-Web and bearer tokens only on native. Outside a browser every header is attacker-controlled, so a *stolen* cookie can still be replayed over gRPC-Web with a forged `Origin` and the CSRF token derived from it; Origin and CSRF checks defend browsers, not against theft. HttpOnly, `__Host-`, idle and absolute expiry and revocation bound that risk | both transport tests |
| S6 | Session fixation | Login revokes any presented cookie session and always issues a new token | `browser_sessions_require_cookie_origin_and_csrf` |
| S7 | Stale sessions after a credential change | Change, reset, disable and admin revocation all revoke sessions in the same transaction | `sessions_expire_rotate_and_revoke`, reset test |
| T1 | CSRF, including login CSRF | Trusted-Origin check on every gRPC-Web call; session-bound CSRF header; SameSite=Lax; no CORS | `browser_sessions_require_cookie_origin_and_csrf` |
| T2 | Ambiguous credentials confusing the server | Cookie plus `Authorization` is rejected, as are duplicate cookies, duplicate `Authorization` headers and non-Bearer schemes | transport tests, `web_security` unit tests |
| T3 | Spoofed client IP evading throttles | `X-Forwarded-For` is honoured only from configured proxy CIDRs, using the rightmost untrusted hop | `web_security` unit tests |
| T4 | Reset link poisoning through the Host header | Links are built only from `VIETSTAR_APP_BASE_URL` (https, or http on loopback) | `mail` unit tests |
| T5 | SQL injection | Static SQL and bound parameters only (SQLx refuses dynamic strings); scope filters use `QueryBuilder` binds | code review, clippy |
| R1 | Repudiation of administrative changes | Every identity mutation, bootstrap, recovery and login result writes an audit record in its transaction | audit assertions in the PostgreSQL tests |
| I1 | Leaking secrets in logs, audit or receipts | Tokens have a redacted `Debug`. Passwords and tokens are never logged, never put in audit payloads, and never stored in idempotency receipts, which hold only user and role views | code review |
| I2 | Cross-scope data exposure | Scope filters are applied in SQL to rows, pages and counts; an empty scope denies; cursors cannot widen the filter | `scoped_grants_filter_rows_and_counts_in_sql` |
| D1 | Argon2 CPU or memory exhaustion | Bounded parameters, a hashing semaphore with a queue timeout, throttles in front of hashing, 64 KiB message limit, 30 s request timeout, input length caps | password unit tests |
| D2 | Lockout as a denial of service | Blocks expire and never change account status; the account-wide block needs 20 failures per 15 minutes, while guessing from one source is stopped after 5 | `concurrent_guesses_cannot_overrun_the_throttle` |
| E1 | Privilege escalation through delegation, including making temporary access permanent or conferring it on oneself | `may_delegate` (covering scope, lasting at least as long), no self-conferral, `dominates` (cover the target's grants for as long as it holds them, target row locked first), permanent global hold required for role edits | `delegation_never_exceeds_the_actors_own_authority`, `temporary_authority_cannot_be_made_permanent_or_self_conferred` |
| E2 | Removing the last administrator, including concurrently | Administrator role row locked `FOR UPDATE`, then an active-administrator count inside the lock | `the_last_administrator_survives_concurrent_removal` |
| E3 | Unknown or legacy permission codes, wildcards | Only catalog codes that are present and not deprecated authorize; client codes are validated | `catalog_sync_is_idempotent_and_unknown_codes_never_authorize` |
| E4 | Revoked permission still honoured (TOCTOU or cache) | No caching; authorization in the handler transaction with `FOR SHARE` locks; replays authorize again | `authorization_defaults_to_deny_and_unions_live_grants`, `idempotent_replay_revalidates_authorization` |
| E5 | Public or default administrator | No bootstrap endpoint and no default credentials; CLI only; password never in argv; bootstrap is idempotent and concurrency-safe | `bootstrap_is_idempotent_concurrency_safe_and_recoverable` |
| E6 | Development weakening in production | `VIETSTAR_ENVIRONMENT=production` requires explicit public https origins, declared trusted proxies and a public URL, and refuses insecure cookies and reflection, whatever the listener address; SMTP must use TLS off loopback | `web_security` and `identity_config` unit tests |

## Residual risks and accepted trade-offs

- **XSS** can still make authenticated calls from the page, including reading
  the in-memory CSRF token. An HttpOnly cookie only stops the session token
  itself being stolen. A strict CSP and dependency hygiene in the frontend
  remain necessary.
- **Mail delivery** is best effort after commit and is not durable. A lost mail
  means the user must request a new link. An outbox-backed mailer is future
  work.
- **Distributed guessing** from many IPs against many accounts is bounded per
  account (5 per 15 minutes), but it is not detected globally. No CAPTCHA or
  breached-password API is integrated; both would add external dependencies.
- **A compromised database** writer can grant itself access. The database is
  inside the trust boundary.
- **The common-password list** is a curated subset, not a full breach corpus.
- **Audit gaps.** Denied administrative attempts, failed password changes and
  throttle blocks are not audited, because the transaction that would record
  them rolls back. Logs record them instead. Failed logins for unknown
  identifiers are not audited either, since there is no account to attach
  them to.
- **Correlation IDs** are accepted from clients, if they are valid UUIDv7, to
  link requests across systems. They are hints for tracing, not evidence, and
  can be spoofed.
- **Detached work** (failure audits, reset links) runs after the response. If
  the process stops at that moment, the record or the link is lost; the user
  can request another link.
- **Lock-order conflicts** between two administrators acting on each other at
  once are possible. PostgreSQL detects the deadlock, and the request fails
  with a retryable `ABORTED`, never with a wrong result.
- **No MFA** in this phase, by scope.
- **Native bearer tokens** are as strong as the client's storage of them.
  Native clients must keep tokens in the platform keystore.

## Review checklist for changes

- New RPCs call `Authenticator::caller` with `Csrf::Required`, unless the call
  is read-only and must be exempt like `GetCurrentUser`, and authorize inside
  the handler.
- New list queries call `policy::allowed_scopes` and `push_scope_filter` on
  the rows and on the count.
- New permissions are added to the catalog in code, never as strings in SQL.
- No secrets in `tracing` fields, audit rows, receipts or events.
