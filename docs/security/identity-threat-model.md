# Identity threat model

This threat model covers identity and access management with Keycloak as the identity provider and the ASP.NET
Core server as a backend-for-frontend (BFF). The design is in [ADR 0009](../adr/0009-keycloak-identity-provider-bff.md);
authorization (PBAC) is unchanged from [ADR 0003](../adr/0003-identity-and-access-management.md). It uses STRIDE per
asset. Each threat names its mitigation and the test that checks it: `I/` is `tests/Vietstar.Identity.Tests`,
`H/` is `tests/Vietstar.Hosts.Tests`, `E2E/` is the Playwright suite against the candidate stack.

## Assets and trust boundaries

| Asset | Where it lives |
| --- | --- |
| Passwords, MFA and passkey credentials | Keycloak's `keycloak` database only (Argon2id, memory 19456 KiB, 2 iterations, parallelism 1) |
| Keycloak tokens (ID, access, refresh) | Server side only: the authentication ticket of the application session, encrypted with Data Protection |
| Application session key | `__Host-vietstar_session` cookie (HttpOnly, Secure, SameSite=Lax); the server keeps a SHA-256 digest |
| Identity links | `identity_external_identities (issuer, subject) → user_id` |
| Authorization data | Roles, assignments, grants and the permission catalog in the application database |
| OIDC client and provisioner secrets, Data Protection key | Owner-only files mounted read-only at `/run/secrets` |
| Audit trail | `audit_records`, actions prefixed `identity.` |

```mermaid
flowchart LR
    subgraph Internet
        BR[Browser]
        NC[Native client]
        AT[Attacker site]
    end
    subgraph Edge
        CA[Caddy]
    end
    subgraph Containers
        WEB[Angular SSR]
        SRV[Server: BFF, gRPC, gRPC-Web]
        WRK[Worker: provisioning]
        KC[Keycloak]
    end
    DB[(PostgreSQL: app + keycloak)]
    MAIL[SMTP relay]
    OP[Operator shell: vietstar-admin]
    BR -- cookie + Origin + CSRF --> CA --> SRV
    BR -- /auth/realms, /auth/resources only --> CA --> KC
    CA --> WEB
    NC -- anonymous calls only, HTTP/2 --> SRV
    AT -. cross-site requests .-> CA
    SRV -- discovery, tokens, JWKS, PAR on the internal network --> KC
    KC -- back-channel logout --> SRV
    WRK -- Admin REST, user management only --> KC
    SRV --> DB
    KC --> DB
    KC --> MAIL
    OP -- password via stdin --> DB
```

The trust boundaries are:

1. The browser and native networks. All headers are untrusted, including `Origin`, `Cookie`, `Authorization` and
   `X-Forwarded-For`.
2. The edge proxy. Only it is trusted to set `X-Forwarded-For` (`VIETSTAR_TRUSTED_PROXIES`, required in production);
   it answers 404 for Keycloak's admin console, the master realm, health and metrics.
3. Keycloak. Trusted to authenticate; never trusted to authorize. Its tokens are checked for issuer, audience,
   signature and lifetime, and permissions always come from the application database.
4. The databases. Trusted, but leaked contents must not yield usable credentials: the application stores session
   digests and encrypted tickets, Keycloak stores Argon2id hashes.
5. The operator shell. Trusted, and the only way to bootstrap or recover administrators.

## Threats and mitigations

| # | Threat | Mitigation | Verified by |
| --- | --- | --- | --- |
| S1 | Online guessing, credential stuffing | Keycloak brute-force detection: temporary lockout after 5 failures, growing wait, never permanent; generic error | `I/RealmTests::Brute_force_protection_locks_after_five_failures`, `I/OidcHardeningTests::A_wrong_password_never_reaches_the_callback_or_creates_a_session` |
| S2 | Account enumeration | Keycloak shows the same error for unknown and wrong credentials, and the same confirmation for a reset of an unknown account; self-registration is off | `E2E/password-reset.spec.ts` (same confirmation), `I/RealmTests::Realm_as_code_applies_the_security_settings` |
| S3 | Session theft from the database | Only SHA-256 digests of session keys are stored; Keycloak tokens are inside a Data Protection–encrypted ticket | `I/SessionTests::Sessions_expire_touch_and_revoke_immediately`, `I/OidcTests::Oidc_login_creates_a_session_and_tokens_never_reach_the_browser` |
| S4 | Token or session theft through XSS | Tokens never reach the browser; HttpOnly `__Host-` cookie; CSRF token in memory only; a per-document CSP allows only hashed inline scripts | `I/OidcTests::Oidc_login_creates_a_session_and_tokens_never_reach_the_browser`, `E2E/content-security-policy.spec.ts`, `apps/web/scripts/ssr-smoke.ts` |
| S5 | Session key replayed as a bearer token, or sent over native gRPC | Only browser sessions exist and only gRPC-Web with the cookie authenticates; any `Authorization` header is refused, and native gRPC accepts no session credential | `I/TransportTests::Browser_sessions_require_cookie_origin_and_csrf`, `::Native_grpc_accepts_no_session_credentials` |
| S6 | Forged or replayed sign-in responses | Authorization Code with PKCE (S256), state and nonce bound to correlation cookies, exact redirect URI, single-use callback | `I/OidcTests::Invalid_state_nonce_or_replayed_callbacks_are_rejected`, `I/OidcHardeningTests::A_nonce_from_another_sign_in_is_refused`, `I/OidcTests::The_redirect_uri_is_the_public_callback_whatever_host_the_request_names` |
| S7 | Accounts linked by a matching email, or across issuers | The callback maps only `(issuer, subject)`; unknown subjects, disabled users and email matches get no session | `I/OidcTests::Unknown_subject_disabled_user_and_email_matches_are_refused`, `I/OidcHardeningTests::The_same_subject_under_another_issuer_is_a_different_person` |
| S8 | Stale sessions after a credential or account change | Local disable, permission change, revocation, logout and logout-all apply on the next request; Keycloak-side sign-out, admin logout and password change with "sign out other devices" (ticked by default) arrive by back-channel logout; an expired access token is refreshed and a failed refresh revokes | `I/TransportTests::Local_disable_or_permission_change_takes_effect_on_the_next_request`, `I/OidcTests::Backchannel_logout_revokes_and_a_replayed_logout_token_is_rejected`, `::Admin_logout_at_keycloak_ends_every_bound_session`, `::Refresh_extends_a_session_and_its_failure_revokes`, `I/OidcHardeningTests::Changing_the_password_and_signing_out_elsewhere_ends_the_other_sessions`, `E2E/account-revocation.spec.ts`, `E2E/password-reset.spec.ts` |
| S9 | Forged logout tokens (denial of service by sign-out) | Signature from the realm's keys, issuer, audience, `iat` window, `events`, `sid` or `sub`, `jti` replay protection | `I/OidcHardeningTests::Logout_tokens_for_another_issuer_or_audience_or_outside_their_lifetime_are_refused`, `I/OidcTests::Backchannel_logout_revokes_and_a_replayed_logout_token_is_rejected` |
| T1 | CSRF, including login and logout CSRF | Trusted-Origin check on every gRPC-Web call; session-bound `x-vietstar-csrf`; SameSite=Lax; logout is a POST with the CSRF token; no CORS | `I/TransportTests::Browser_sessions_require_cookie_origin_and_csrf`, `I/OidcTests::Logout_clears_the_cookie_and_ends_the_sso_session` |
| T2 | Open redirect after sign-in | `returnUrl` accepts only same-origin, non-public application paths; anything else lands on the dashboard | `I/OidcTests::Returning_to_an_open_redirect_target_lands_on_the_dashboard`, `I/ReturnUrlTests`; trailing-slash redirects never leave the site (`ssr-smoke.ts`) |
| T3 | Spoofed client address | `X-Forwarded-For` is read only from trusted proxies, rightmost untrusted hop | `H/TransportLayerTests::Forwarded_addresses_are_read_only_from_trusted_proxies` |
| T4 | Host header poisoning of links | Keycloak's hostname is the configured public URL; the redirect URI is fixed | `I/OidcTests::The_redirect_uri_is_the_public_callback_whatever_host_the_request_names` |
| T5 | SQL injection | Bound parameters only, EF Core LINQ or parameterized raw SQL | code review, analyzers |
| R1 | Repudiation of administrative changes | Every identity mutation, bootstrap, recovery and OIDC sign-in writes an audit record in its transaction | `I/AuthorizationTests::Authorization_defaults_to_deny_and_unions_live_grants` (audit query), PostgreSQL tests |
| I1 | Secrets in logs, audit or receipts | Tokens and secrets are never logged or stored in audit payloads or receipts; credential RPCs are gone | `I/TransportTests::Removed_credential_rpcs_are_unimplemented_and_native_sessions_are_not_in_the_contract`, code review |
| I2 | Keycloak administration exposed | The edge serves only `/auth/realms/*` and `/auth/resources/*`; the admin console, master realm, health and metrics answer 404; the management port is not published; the provisioner can manage users only | candidate routing checks, `I/ProvisioningTests::Provisioner_gets_403_on_realm_admin_endpoints` |
| D1 | Keycloak or database outage | Fail closed: an authenticated request whose token is due for refresh is denied while Keycloak is down; public pages and RPCs keep working; sign-in shows "temporarily unavailable" instead of an error | `I/OidcTests::Keycloak_down_denies_due_sessions_but_public_calls_still_work`, `I/AuthenticationPipelineTests::Sign_in_while_keycloak_is_unreachable_is_explained_not_a_server_error`, candidate outage drills |
| D2 | Lockout as denial of service | Keycloak lockouts are temporary (at most 15 minutes) and never change the account's status | `I/RealmTests::Brute_force_protection_locks_after_five_failures` |
| D3 | Request floods | 64 KiB message limit, bounded uploads and handler concurrency, deadlines | `H/TransportLayerTests::Concurrent_uploads_are_bounded_and_slots_are_released`, `::Abandoned_handlers_count_against_the_limit` |
| E1 | Privilege escalation through delegation | Unchanged PBAC rules: covering scope, no self-conferral, dominance, permanent hold for role edits | `I/DelegationTests`, `I/AuthorizationTests::Temporary_authority_cannot_be_made_permanent_or_self_conferred`, `I/DomainTests::Delegation_requires_the_same_permission_at_a_covering_scope` |
| E2 | Removing the last administrator | Administrator role locked, active-administrator count inside the lock | `I/DelegationTests::The_last_administrator_survives_concurrent_removal` |
| E3 | Authorization from token claims | No token claim authorizes: permissions are recomputed from the database on every request, also on idempotent replay | `I/AuthorizationTests::Idempotent_replay_revalidates_authorization` |
| E4 | Unprovisioned Keycloak users | A Keycloak account without a Vietstar user and link gets no session; self-registration is off | `I/OidcTests::Unknown_subject_disabled_user_and_email_matches_are_refused` |
| E5 | Public or default administrator | No bootstrap endpoint or default credentials; CLI only, password from stdin; recovery forces a new password at Keycloak | `I/MaintenanceTests::Bootstrap_is_idempotent_concurrency_safe_and_recoverable`, `I/ProvisioningTests::Recovery_with_a_temporary_password_from_stdin_requires_a_new_password_at_keycloak` |
| E6 | Development weakening in production | Production requires https origins, declared proxies, secure cookies, https issuer; reflection only on loopback | `H/ServerSettingsTests::Production_requires_explicit_public_https_origins_proxies_and_secure_cookies`, `H/TransportLayerTests::Production_requires_secure_cookies_and_public_https_origins` |

## Residual risks and accepted trade-offs

- **Revocation from Keycloak is not transactional.** Back-channel logout arrives in well under a second on the
  candidate (median 563 ms after a Keycloak sign-out, 5 runs); if it is lost, the session still ends at the next
  token refresh, within the 5-minute access-token lifetime.
- **Two consistency boundaries.** Provisioning to Keycloak happens after the application commit, through the outbox:
  retried, dead-lettered and reconciled, but not atomic with the account change.
- **Keycloak availability.** While Keycloak is down nobody can sign in, and sessions whose token needs a refresh are
  denied. Public pages are unaffected.
- **XSS** can still make authenticated calls from the page. Tokens cannot be stolen, and the CSP blocks injected
  scripts; styles allow `'unsafe-inline'` because NG-ZORRO sets inline styles.
- **A compromised database writer** can grant itself access; the databases are inside the trust boundary.
- **No MFA is required** yet; Keycloak offers OTP and passkeys when the owner enables them.

## Review checklist for changes

- New RPCs authorize through the request's authorizer in the pipeline; public ones declare it explicitly.
- No permission is read from a token; no account is linked by email.
- New Keycloak calls go to the internal URL; nothing writes to Keycloak's tables.
- No secrets in logs, audit rows, receipts or events.
