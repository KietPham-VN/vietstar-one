# ADR 0009 — Keycloak as identity provider behind an ASP.NET Core BFF

**Status** Accepted with ADR 0007 (cutover 2026-12-15; stack frozen in Phase 05.7). Migrating real accounts or invalidating real sessions needs owner approval.

## Decision

- **Keycloak 26.8.2** (Apache-2.0), pinned by tag and digest, is the identity provider. It handles:
  authentication, password hashing and policy, email verification, password recovery, MFA,
  passkeys/WebAuthn, brute-force protection, the IdP session and OIDC.
  - It has its own `keycloak` database and role on the same PostgreSQL instance.
  - Keycloak supports PostgreSQL 14–18, so PostgreSQL 19 is dropped from the target.
  - Nothing writes to Keycloak's tables directly.
- **Vietstar One keeps authorization**: internal user IDs, profile, account status, PBAC (permissions, roles,
  grants, scopes, delegation and dominance, last-administrator protection), audit and permission
  synchronization. All of it runs in the application transaction, and permissions are recomputed from the
  database on every request. No token claims are trusted for authorization.
- **BFF flow.** ASP.NET Core is a confidential OIDC client using the Authorization Code flow with PKCE
  (S256), state and nonce.
  - The callback maps `(issuer, subject)` to the business user. Accounts are **never linked by email**.
  - An unknown or disabled user gets no session.
  - A server-side application session is stored in PostgreSQL, using the existing opaque-token
    `identity_sessions`.
  - Keycloak tokens are stored server-side, encrypted with Data Protection, and never reach the browser.
  - The cookie is `__Host-vietstar_session` (HttpOnly, Secure, SameSite=Lax).
  - CSRF (`x-vietstar-csrf`) and Origin checks are unchanged. gRPC never redirects: it returns
    UNAUTHENTICATED or PERMISSION_DENIED.
- **Revocation.**
  - Local revocation (disable, permission change, revoke, logout) stays synchronous and immediate.
  - Keycloak-side events arrive by Back-Channel Logout. The logout token is validated, and its `jti` is
    replay-protected.
  - A bounded refresh check covers the rest: `invalid_grant` revokes the session. If Keycloak is
    unreachable, authenticated requests are denied (fail-closed).
- **Provisioning.**
  - Account changes record outbox events in the same transaction.
  - The first worker consumer calls the Keycloak Admin REST API idempotently, keyed by the
    `vietstar_user_id` attribute, using a narrowly scoped `vietstar-provisioner` service account (user
    management only, never realm-admin or the master realm).
  - It stores the `(issuer, subject)` link.
  - Failures retry, then dead-letter, and a reconciliation pass detects drift.
  - Self-registration is off.
- **Network paths.** Browsers reach Keycloak only through the edge proxy at `/auth/realms/*` and
  `/auth/resources/*`; the admin console, the master realm, health and metrics answer 404 there.
  - The server and worker call Keycloak on the internal container network (`VIETSTAR_KEYCLOAK_INTERNAL_URL`,
    e.g. `http://keycloak:8080/auth/`) for discovery, tokens, keys, PAR and the Admin REST API.
  - Keycloak runs with `hostname` set to the public URL and `hostname-backchannel-dynamic=true`. Verified on
    26.8.2: the discovery document fetched internally keeps the public issuer, authorization and end-session
    endpoints and names internal token, JWKS, userinfo and PAR endpoints.
  - Plain HTTP is accepted only to a single-label container alias, never to an IP address, `localhost` or a
    dotted name; the issuer and public URL must be HTTPS in production.
  - Only the worker (provisioning) and `vietstar-admin` (bootstrap, recovery, reconciliation) hold the
    provisioner secret; the server does not.
- **Credential RPCs.** `Login`, `NativeLogin`, `ChangePassword`, `RequestPasswordReset`,
  `CompletePasswordReset` and `ActivateAccount` are deprecated and return `UNIMPLEMENTED`.

## Intentional differences from the legacy release

Each needs owner sign-off and is in the cutover runbook:
- Existing sessions end.
- Old activation and reset links stop working.
- PostgreSQL throttling is replaced by Keycloak brute-force detection.
- Password policy differences, including the NFKC normalization the legacy release applied.
- Accounts created after cutover cannot sign in to a rolled-back Rust release.

Argon2id hash import is proven with synthetic golden vectors before any real account is considered. The
fallback is a controlled password reset. Both paths are `vietstar-admin reconcile-keycloak`: with
`--import-legacy-passwords`, active accounts keep their legacy hash; without it, every account gets the set-password
email. Which one runs is the owner's decision ([cutover runbook](../deployment/cutover.md)).

## Evidence

Every row of the 29 security and integration scenarios is in
[the parity matrix](../plans/phase-05.6-parity-matrix.md) with its test, against the pinned Keycloak and PostgreSQL,
and the threats are in [the identity threat model](../security/identity-threat-model.md). Measured on the candidate
stack: account disable refused the open session after 209–484 ms (median 344), a Keycloak sign-out after 234–1093 ms
(median 563); a request that has to refresh an expired access token took 28–50 ms (269 ms on the first, cold one)
against 8–11 ms otherwise. With Keycloak stopped, public pages stayed up and open sessions were refused once their
token was due, then recovered without restarts.
