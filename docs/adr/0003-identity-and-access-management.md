# ADR 0003 — Identity and access management

**Status** Accepted for Phase 04. Superseded in its implementation by ADR 0007–0010 (the .NET, Angular and Keycloak stack, cutover 2026-12-15; Rust compatibility retired 2026-12-16): kept as history; where it names Rust, SQLx or React it describes the retired implementation. Authentication is now Keycloak with the BFF (ADR 0009); local passwords and native bearer sessions are gone.

Vietstar One authenticates its own users and authorizes every request in the
application, without an external identity provider. This ADR records the
choices; the [threat model](../security/identity-threat-model.md) records what
they defend against and [identity administration](../infrastructure/identity-administration.md)
covers operations.

## Context and constraints

- First-party login only: username or email plus password. No self-registration,
  MFA, SSO, OAuth authorization server or federation in this phase.
- One PostgreSQL database, a modular monolith, no Redis, no external IdP.
- Two kinds of client: the browser SPA over gRPC-Web, and native gRPC clients
  (tools, services, future mobile) over HTTP/2.
- Branch, warehouse and resource registries arrive in Phase 05; authorization
  must already understand scopes without pretending those registries exist.

## Decision

### Credentials

Passwords are hashed with Argon2id (RustCrypto `argon2`), m = 19456 KiB, t = 2,
p = 1 by default (the OWASP minimum). Parameters are configurable within fixed
bounds (memory 19456–262144 KiB, t 2–10, p 1–4). Hashing runs in
`spawn_blocking` behind a semaphore, with a queue timeout that reports
`RESOURCE_EXHAUSTED`. When a login succeeds against outdated parameters, the
hash is replaced in the same transaction.

New passwords are 12–128 characters after NFKC normalization, with no
composition rules. The checks reject:

- a built-in list of common passwords, including Vietnamese ones;
- keyboard and alphabet sequences;
- low-variety strings: fewer than five distinct characters, or one character
  making up half the password;
- passwords that contain the username, email local part or display name.

Unknown accounts are verified against a dummy hash so their timing matches.

### Sessions, not JWTs

Sessions are stateful rows in `identity_sessions`:

- **Token:** 32 random bytes from the OS RNG, base64url encoded. Only the
  SHA-256 digest is stored, so a database leak yields no usable tokens.
- **Expiry:** an idle timeout (30 minutes) and an absolute lifetime (12 hours),
  both configurable. The idle deadline slides at most once a minute.
  `GetCurrentUser` returns both, relative to the response, so the web client
  can send an idle user to the sign-in page when the session ends. It checks
  only once the deadline has passed since the last call in any tab: polling
  would itself be activity and keep an unused session alive.
- **Kind:** each session is `browser` or `native`. A token is accepted only on
  its own transport, so a stolen cookie cannot be replayed as a bearer token,
  and a bearer token cannot be planted as a cookie.
- **Revocation:** sessions are revoked with a recorded reason, synchronously in
  the same transaction as the event that ends them: logout, a password change
  or reset, disabling the account, or an administrator.
- **Cleanup:** the worker purges ended sessions after seven days.

Stateful sessions make revocation immediate and keep authorization on live
data. JWTs would need a deny list to do the same.

### Browser authentication

The session token travels only in this cookie:

```
__Host-vietstar_session=<token>; HttpOnly; Secure; SameSite=Lax; Path=/; Max-Age=<absolute lifetime>
```

The `__Host-` prefix forces Secure, `Path=/` and no `Domain`, so sibling
subdomains cannot set or shadow the cookie. JavaScript cannot read it. The
token is never returned in a response body.

**SameSite=Lax rather than Strict:** links to the app from email (password
reset, activation) or other sites would open signed out under Strict. Lax
withholds the cookie from cross-site subrequests and POSTs, which are the CSRF
vectors. gRPC-Web calls are POSTs, so Lax gives the same protection for API
calls. SameSite is still not the only defence:

1. **Trusted Origin.** Every gRPC-Web call, including Login, must carry an
   `Origin` exactly matching `VIETSTAR_TRUSTED_ORIGINS`. A missing or other
   origin returns `PERMISSION_DENIED`. There are no wildcards.
2. **CSRF token.** Every cookie-authenticated call except `GetCurrentUser`
   must send `x-vietstar-csrf`. Its value is
   `base64url(SHA-256("vietstar-csrf-v1\0" ‖ session token))`, compared in
   constant time. Login and `GetCurrentUser` return it in the response body,
   and the SPA keeps it in memory only. Because it is derived from the
   session, it rotates when the session does, and the server stores no state
   for it.
3. **No CORS.** The SPA and API share an origin: Caddy or Vite route
   `application/grpc-web*` to the gRPC listener. The server sends no
   `Access-Control-Allow-*` headers, so a credentialed cross-origin call
   cannot succeed.

Login revokes any session cookie already presented and issues a new token,
which prevents session fixation. Logout revokes the session and clears the
cookie (`Max-Age=0`). Authentication responses carry `Cache-Control: no-store`.

**Development exception.** Browsers treat `http://localhost` as a secure
context, so the `__Host-` cookie works on the local stack. For other plain-HTTP
loopback setups, `VIETSTAR_INSECURE_DEV_COOKIES=1` switches to a non-Secure
`vietstar_session` cookie. The server refuses this mode unless:

- the gRPC listener is loopback;
- every trusted origin is `http://` on a loopback host.

It is off by default.

### Native authentication

Native clients call `NativeLogin` and send `authorization: Bearer <token>`.
The transport decides which credential is accepted:

- **Transport:** a tower layer marks each request as gRPC-Web or native before
  the gRPC-Web translation runs. Cookies count only on gRPC-Web and bearer
  tokens only on native.
- **Both credentials:** a request carrying a session cookie and an
  `authorization` header together is rejected as ambiguous
  (`UNAUTHENTICATED`). Duplicate cookies or headers are rejected the same way.
- **Login methods:** `Login` is gRPC-Web only and `NativeLogin` is native only.
  The other combination fails with `FAILED_PRECONDITION`.
- **Reflection:** it remains loopback-only. It exposes descriptors only, and
  calls made through gRPCui authenticate like any other native client.

```mermaid
flowchart TD
    R[Request] --> T{Transport marker}
    T -- gRPC-Web --> O{Origin trusted?}
    O -- no --> D1[PERMISSION_DENIED]
    O -- yes --> A1{Authorization header present?}
    A1 -- yes --> U1[UNAUTHENTICATED: ambiguous]
    A1 -- no --> C{Exactly one session cookie?}
    C -- no --> U2[UNAUTHENTICATED]
    C -- yes --> X{CSRF required?}
    X -- yes, mismatch --> D2[PERMISSION_DENIED]
    X -- matches or exempt --> S1[Load browser session]
    T -- native --> K{Session cookie present?}
    K -- yes --> U3[UNAUTHENTICATED: ambiguous]
    K -- no --> B{One Bearer header?}
    B -- no --> U4[UNAUTHENTICATED]
    B -- yes --> S2[Load native session]
    S1 --> H[Handler authorizes inside its transaction]
    S2 --> H
```

### Policy-based access control

The permission catalog is defined in code (`domain::Permission`):

| Area | Permissions |
| --- | --- |
| Users | `identity.users.read`, `create`, `update`, `disable` |
| Roles | `identity.roles.read`, `create`, `update`, `delete`, `assign` |
| Permissions | `identity.permissions.read`, `grant`, `revoke` |
| Sessions | `identity.sessions.revoke` |
| Audit | `identity.audit.read` |

Every permission code carries the `identity.` prefix shown in the first row.

**Catalog sync.** `sync_permissions` copies the catalog into
`identity_permissions` under an advisory lock and is idempotent. The server
runs it at startup, and it is also available as `task iam:sync-permissions`.
Codes that are no longer in the catalog are marked deprecated, never deleted.
A code is honoured only when all three hold: it is defined in code, exists in
the table, and is not deprecated. An unknown string can never authorize, and
there are no wildcards.

**Grants.** A user holds permissions in two ways, and both can have an expiry:

- role assignments: many roles per user, many permissions per role;
- direct grants of one permission.

The effective set is the union of the live grants, each with its scope:

| Scope | Meaning |
| --- | --- |
| Global | every resource |
| Branch(id) | rows of that branch |
| Warehouse(id) | rows of that warehouse |
| Resource(type, id) | one record |

Global covers every scope. Any other scope covers only itself.

**Default deny.** No grant means `PERMISSION_DENIED`. An empty set of allowed
scopes also denies; it never means "all".

**Placement.** Authorization runs in the handler, on the same transaction as
the work. Permissions are not cached:

- Commands lock the caller's user, session and grant rows `FOR SHARE`, so a
  concurrent revocation either waits for the command or wins before it starts.
  A revocation therefore applies to the next request.
- Queries run in a `REPEATABLE READ READ ONLY` transaction and authorize
  inside it.
- An idempotent replay authorizes again before it returns a stored result.

**Scopes in SQL.** `policy::push_scope_filter` turns allowed scopes into a
`WHERE` clause with bound parameters, for example `branch_id = ANY($n)`. Lists,
pagination cursors, searches and counts all apply it, so a cursor cannot leave
the scope: it only narrows within the filter. The identity module's own data is
global, so identity reads require the Global scope.

**Scope registries.** A `ScopeRegistry` validates scope targets when grants
are created. Production uses `GlobalScopeOnly`, which rejects non-global
grants with `INVALID_ARGUMENT` until Phase 05 adds the branch and warehouse
registries. The PostgreSQL tests use a fixture registry and table to show
scoped filtering of rows, pages and counts.

### Escalation prevention

- **Delegation.** Granting a permission at a scope, or assigning a role,
  requires the actor to hold each of those permissions at a covering scope,
  through a grant that lasts at least as long as the one being conferred
  (`may_delegate`). Temporary authority therefore cannot be turned into
  permanent or longer-lived access. Roles never expire, so creating a role or
  changing its permissions requires holding every old and new permission
  globally and permanently.
- **No self-conferral.** Nobody grants permissions or assigns roles to
  themselves, administrators included.
- **Dominance.** Acting on another user requires the actor's grants to cover
  all of the target's grants for as long as the target holds them
  (`dominates`). This applies to update, disable/enable and revoking their
  sessions, so a user manager cannot lock out an administrator. The target's
  row is locked `FOR UPDATE` before its grants are read. New assignments and
  grants need a `KEY SHARE` lock on that row. Since Phase 05.2 the target's
  live roles are also locked `FOR SHARE`, before and after the row lock,
  which conflicts with a role update's `FOR UPDATE`. The target's access
  therefore cannot grow between the check and commit, either directly or
  through a role it already holds.
- **Removal (Phase 05.2).** Removing another user's role assignment or
  direct grant requires what conferring it would have required: `may_delegate`
  for each affected permission at that scope and expiry, plus dominance over
  the holder. Temporary authority therefore cannot permanently strip an
  administrator. Removing one's own access keeps the earlier rule: hold each
  permission at that scope. The last-administrator check still applies.
- **Lapsed access.** An expired assignment or grant leaves the live
  uniqueness key when the same user next receives access, so it can be
  conferred again.
- **System role.** The Administrator role (`system_key = 'administrator'`)
  holds the whole catalog, cannot be edited or deleted, and is only assigned
  globally and without expiry.
- **Last administrator.** Commands that could remove administrator access
  first lock the Administrator role row (`FOR UPDATE`). Role assignment takes
  the same row `FOR SHARE` first, so every command follows one lock order. Inside that lock they
  check that at least one other active, globally assigned administrator would
  remain, so two administrators removing each other concurrently cannot leave
  zero.
- **Client input.** User IDs, role names, permission lists and scopes from the
  client are inputs to validate, never facts. The actor's identity comes from
  the session only.

### Bootstrap and recovery

There is no public bootstrap endpoint and no default account. The
`vietstar-admin` CLI uses the `DATABASE_URL` the operator supplies and offers
three tasks:

| Task | Effect |
| --- | --- |
| `task iam:bootstrap-admin` | Creates the first administrator. |
| `task iam:recover-admin -- --username <name> --confirm` | Re-enables an administrator, sets a new password, revokes their sessions and restores the role. |
| `task iam:sync-permissions` | Synchronizes the permission catalog. |

Password handling:

- Passwords come from a hidden prompt (entered twice) or `--password-stdin`.
- `--password` is refused.

Bootstrap behaviour:

- It takes an advisory lock and locks the Administrator role.
- If any active administrator exists, it reports so and changes nothing, so it
  is idempotent and concurrency-safe.

Both bootstrap and recovery are audited.

### Password reset and activation

New users are created `pending`. They activate through an emailed link that
sets their first password.

**Tokens:**

- 256-bit random values; only the SHA-256 digest is stored.
- Lifetimes: reset 30 minutes, activation 72 hours.
- Redemption is a single
  `UPDATE … SET consumed_at = now() WHERE … AND consumed_at IS NULL RETURNING`,
  so concurrent redemptions succeed once.
- Redemption consumes the user's other tokens and revokes all of their sessions.
- Issuing a link does not invalidate earlier unexpired links of the same
  purpose (Phase 05.2). Otherwise an anonymous reset request could cancel the
  link a user, or an administrator's activation mail, had just delivered. An
  email change still retires every outstanding link.
- A password that fails the policy leaves the token unused.

**Responses:**

- `RequestPasswordReset` always succeeds, whether or not the account exists.
- Unknown, expired and used tokens all fail alike (`FAILED_PRECONDITION`).

**Links and delivery:**

- Links are built from `VIETSTAR_APP_BASE_URL` (https, or http only on
  loopback), never from the request's Host header.
- Mail is sent after commit, with a 10-second timeout, and the token is never
  logged.
- SMTP must use TLS unless the server is loopback. Mailpit is only the local
  development target.

### Abuse controls

Throttle buckets live in `identity_auth_throttle`, keyed by a SHA-256 digest of
the account or source:

| Bucket | Attempts | Window | Block |
| --- | --- | --- | --- |
| Login per account and source IP | 5 | 15 min | 30 s doubling up to 15 min |
| Login per account | 20 | 15 min | 60 s doubling up to 15 min |
| Login per resolved user (username and email share it) | 20 | 15 min | 60 s doubling up to 15 min |
| Login per source IP (failures) | 50 | 15 min | 60 s doubling up to 30 min |
| Reset per account and source IP | 3 | 60 min | 15 min doubling up to 60 min |
| Reset per account | 10 | 60 min | 15 min doubling up to 60 min |
| Reset per source IP | 20 | 60 min | 15 min doubling up to 60 min |

"Source IP" is the address for IPv4 (IPv4-mapped IPv6 included) and the /64
prefix for IPv6, so rotating addresses inside one allocation does not escape
the limit. The per-user login bucket is reserved after the account lookup.
For unknown accounts it is keyed by the typed identifier, so behaviour is
the same either way.

Each attempt is reserved atomically before the password is verified or a link
is issued, in one `INSERT … ON CONFLICT DO UPDATE … RETURNING` statement. A
burst of concurrent requests therefore gets exactly the window's attempts.
Guessing from one place trips the per-(account, source) bucket. The
account-wide bucket needs four times as many failures, so a distributed
attacker cannot cheaply keep someone locked out. Blocks always expire, and
account status never changes, so there are no permanent lockouts. A
successful login clears the account buckets and returns the source bucket's
attempt.

**Timing.** Account lookups that differ in cost run off the response path,
so response time does not reveal whether an account exists:

- the audit record of a failed login is written by a background task;
- a reset request returns once its throttle is reserved, and the lookup,
  token, audit and mail follow in a background task;
- background identity work runs in at most 64 slots; when they are full the
  work is dropped with a warning rather than queued without bound;
- a wrong password checked against a stored hash with older, cheaper Argon2
  parameters is padded with extra work up to the current cost, so it takes
  as long as a check against current parameters.

Throttle cleanup after a committed login, password change or reset is
best-effort. A failure is logged and never turns the committed success into
an error.

**Source address.** The source address is the TCP peer. `X-Forwarded-For` is
read only when that peer is in `VIETSTAR_TRUSTED_PROXIES` (CIDRs), and then the
rightmost address not in that list is used.

**Environment (Phase 05.2).** `VIETSTAR_ENVIRONMENT` is `development` (the
default) or `production`. A loopback listener no longer implies development,
since production also listens on loopback behind a local proxy. Production
refuses to start without all of the following:

- explicit `VIETSTAR_TRUSTED_ORIGINS`, all https and none on a loopback host;
- `VIETSTAR_TRUSTED_PROXIES`, either CIDRs or the literal `none` for direct
  exposure;
- `VIETSTAR_PUBLIC_URL`.

It also refuses `VIETSTAR_INSECURE_DEV_COOKIES=1` and
`VIETSTAR_GRPC_REFLECTION=1`. Without a declared proxy, every client would
share the proxy's throttle buckets.

**Transport classification.** The native transport accepts only
`application/grpc`, `application/grpc+…` and `application/grpc;…`. Any other
non-gRPC-Web content type gets HTTP 415, and a native request carrying
`Origin`, or a `Sec-Fetch-Site` other than `none`, is refused. A browser
therefore cannot reach the native anonymous calls, even through a proxy that
forwards all HTTP/2.

**Catalog sync.** A permission code that returns after being deprecated
comes back empty. Its old direct grants stay revoked and it is removed from
custom roles, so re-adding a code never silently restores old access.

**Request limits:**

- Messages are capped at 64 KiB and requests time out after 30 seconds.
- Inputs have length limits: passwords at most 1024 bytes, search at most 100
  characters, page size at most 200, user agent truncated to 256.

### CQRS, events and audit

Commands use the Phase 03 `Command` / `CommandHandler` / `authorize_command` /
`execute_authorized` path. Creating a user or role accepts an idempotency key.

The identity module emits **no outbox events** in this phase. Nothing
subscribes to them yet, and the Phase 03 worker keeps unsubscribed events
pending forever, so publishing them would only grow a backlog. Every
state-changing action writes an `audit_records` row in its transaction, named
`identity.*`. The new `audit_records_recent` index supports `ListAuditRecords`.

Audit records never contain passwords, tokens or token digests. When Phase 05
needs integration events, it should add subscribers first.

**Phase 03 consumer review.** The worker detects a consumer that commits or
rolls back its delivery transaction by comparing transaction IDs, then
dead-letters the event. This is detection only. Effects the consumer already
committed stay committed, outside the lease fence. The guard reports the bug;
it cannot undo it. Consumers must keep treating the connection as borrowed.

## Schema

```mermaid
erDiagram
    identity_users ||--o{ identity_sessions : has
    identity_users ||--o{ identity_password_tokens : has
    identity_users ||--o{ identity_role_assignments : holds
    identity_users ||--o{ identity_permission_grants : holds
    identity_roles ||--o{ identity_role_assignments : "assigned via"
    identity_roles ||--o{ identity_role_permissions : contains
    identity_permissions ||--o{ identity_role_permissions : "listed in"
    identity_permissions ||--o{ identity_permission_grants : "granted as"
    identity_users {
        uuid id PK
        text username UK
        text email UK
        text status "pending|active|disabled"
        text password_hash "Argon2id PHC, null while pending"
        bigint version
    }
    identity_sessions {
        uuid id PK
        bytea token_hash UK "SHA-256"
        text kind "browser|native"
        timestamptz idle_expires_at
        timestamptz absolute_expires_at
        text revoked_reason
    }
    identity_role_assignments {
        uuid id PK
        text scope_kind "global|branch|warehouse|resource"
        timestamptz expires_at
        timestamptz revoked_at
    }
```

Migrations `20261213000000_identity.sql` and
`20261213001000_identity_throttle_account_source.sql` are forward-only. Live assignments and
grants are unique per user, role or permission, and scope. Scope columns are
check-constrained for each scope kind.

## Login sequence

```mermaid
sequenceDiagram
    participant B as Browser SPA
    participant G as gRPC-Web listener
    participant I as Identity module
    participant P as PostgreSQL
    B->>G: Login(identifier, password), Origin, [old cookie]
    G->>G: Origin trusted? gRPC-Web transport?
    G->>I: login
    I->>P: throttle check (account, source)
    I->>P: find account
    I->>I: Argon2id verify (dummy hash if unknown)
    alt invalid
        I->>P: record failure, audit identity.login.failed
        I-->>B: UNAUTHENTICATED (generic)
    else valid
        I->>P: BEGIN, recheck hash FOR UPDATE, rehash if outdated
        I->>P: revoke presented session, insert session(digest)
        I->>P: audit identity.login.succeeded, COMMIT, clear throttle
        G-->>B: Set-Cookie __Host-vietstar_session, body {user, csrf_token}
    end
```

## Consequences

- Every authenticated request reads PostgreSQL, and the session touch writes
  at most once a minute per session. This is acceptable at the planned scale
  and keeps revocation immediate.
- Browser clients must be served from a trusted origin and send the CSRF
  header. Third-party browser integrations are not supported.
- Email delivery is best effort after commit. If the mail is lost, the user
  requests another link.
- Phase 05 must add `ScopeRegistry` implementations, and the
  `push_scope_filter` columns, before granting branch or warehouse scopes.
