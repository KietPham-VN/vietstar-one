# Phase 05.6 parity matrix

Status of every legacy behaviour in the .NET 11 / Keycloak / Angular 22 candidate, with the evidence that proves it.
Statuses: **covered** (a test proves it), **partial** (part of the assertion is proven; the rest is named),
**replaced** (an intentional difference, recorded in the migration plan), **open** (no evidence yet).
Paths: `I` = `tests/Vietstar.Identity.Tests`, `C` = `tests/Vietstar.Catalog.Tests`, `F` = `tests/Vietstar.Foundation.Tests`,
`O` = `tests/Vietstar.Outbox.Tests`, `K` = `tests/Vietstar.Foundation.Tests/Kernel`, `E2E` = `apps/web/e2e`,
`W` = `apps/web/src/app`. Real Keycloak means the pinned Keycloak 26.8.2 container (`I/Harness/KeycloakServer.cs`) or
the candidate stack (E2E).

## 1. Identity and Keycloak: mandatory security and integration tests

| # | Scenario | Evidence | Status |
| --- | --- | --- | --- |
| 1 | Successful OIDC login | `I/OidcTests::Oidc_login_creates_a_session_and_tokens_never_reach_the_browser`; `E2E/session.spec.ts` | covered |
| 2 | Invalid credentials | `I/OidcHardeningTests::A_wrong_password_never_reaches_the_callback_or_creates_a_session`; `I/RealmTests::Brute_force_protection_locks_after_five_failures` | covered |
| 3 | Disabled users | `I/OidcTests::Unknown_subject_disabled_user_and_email_matches_are_refused`, `::Refresh_extends_a_session_and_its_failure_revokes`; `I/TransportTests::Local_disable_or_permission_change_takes_effect_on_the_next_request`; `E2E/account-revocation.spec.ts` | covered |
| 4 | Unprovisioned users | `I/OidcTests::Unknown_subject_disabled_user_and_email_matches_are_refused` | covered |
| 5 | Account activation | `I/ProvisioningTests::Provisioning_is_idempotent_on_retry_and_sends_the_set_password_email`; `E2E/user-activation.spec.ts` | covered |
| 6 | Password reset | `E2E/password-reset.spec.ts` (Keycloak's "forgot password", new password works, old refused, the session signed in with the old password ends; unknown accounts get the same confirmation) | covered |
| 7 | Email delivery through Mailpit | `E2E/user-activation.spec.ts`, `E2E/password-reset.spec.ts` (links read from the Mailpit API) | covered |
| 8 | Session expiration | `I/SessionTests::Sessions_expire_touch_and_revoke_immediately`, `::Session_lifetimes_come_from_the_settings`; `E2E/session-expiry.spec.ts` | covered |
| 9 | Explicit logout | `I/OidcTests::Logout_clears_the_cookie_and_ends_the_sso_session`; `E2E/session.spec.ts` | covered |
| 10 | Administrative logout | `I/SessionTests` (`RevokeUserSessions`); `I/ProvisioningTests::Updates_disable_enable_and_revocation_are_mirrored`; `I/OidcTests::Admin_logout_at_keycloak_ends_every_bound_session` | covered |
| 11 | Back-channel logout | `I/OidcTests::Backchannel_logout_revokes_and_a_replayed_logout_token_is_rejected`; `E2E/account-revocation.spec.ts` (234-1093 ms, median 563, 5 runs) | covered |
| 12 | Password-change revocation | `I/OidcHardeningTests::Changing_the_password_and_signing_out_elsewhere_ends_the_other_sessions` (Keycloak update-password with "sign out other devices"; the other session ends through back-channel logout) | covered |
| 13 | Permission-change revocation | `I/TransportTests::Local_disable_or_permission_change_takes_effect_on_the_next_request`; `E2E/role-access.spec.ts` | covered |
| 14 | Cross-tab session synchronization | `E2E/session.spec.ts`, `E2E/session-expiry.spec.ts`; `W/core/session/session-expiry.spec.ts`, `W/features/auth/login-page.spec.ts` | covered |
| 15 | Safe return-route restoration | `E2E/session-expiry.spec.ts`; `I/ReturnUrlTests`; `W/core/routing/staff-routes.spec.ts`; `W/core/session/pending-sign-in.spec.ts` | covered |
| 16 | CSRF rejection | `I/OidcTests::Logout_clears_the_cookie_and_ends_the_sso_session`; `I/TransportTests::Browser_sessions_require_cookie_origin_and_csrf` | covered |
| 17 | Invalid issuer and audience | `I/OidcHardeningTests::Logout_tokens_for_another_issuer_or_audience_or_outside_their_lifetime_are_refused` (a realm-signed logout token checked against another issuer and another audience). ID-token issuer and audience are checked by ASP.NET Core's OpenID Connect handler with `ValidIssuer`/`ValidAudience` set (`src/Vietstar.Server/Identity/IdentityServer.cs`) | partial: ID-token refusal relies on the framework handler; no forged ID token is possible without the realm's key |
| 18 | Invalid callback state | `I/OidcTests::Invalid_state_nonce_or_replayed_callbacks_are_rejected` | covered |
| 19 | Invalid nonce | `I/OidcTests::Invalid_state_nonce_or_replayed_callbacks_are_rejected` (missing nonce); `I/OidcHardeningTests::A_nonce_from_another_sign_in_is_refused` | covered |
| 20 | Expired token rejection | `I/OidcTests::Refresh_extends_a_session_and_its_failure_revokes` (expired access token, `invalid_grant`); `I/OidcHardeningTests::Logout_tokens_for_another_issuer_or_audience_or_outside_their_lifetime_are_refused` (stale and future `iat`) | covered |
| 21 | Open-redirect prevention | `I/OidcTests::Returning_to_an_open_redirect_target_lands_on_the_dashboard`; `I/ReturnUrlTests` | covered |
| 22 | Unauthorized administrative operations | `I/AuthorizationTests`, `I/DelegationTests`, `I/MaintenanceTests::Maintenance_commands_refuse_every_other_actor`, `I/ProvisioningTests::Provisioner_gets_403_on_realm_admin_endpoints`; `E2E/user-activation.spec.ts` | covered |
| 23 | Identity mapping by (issuer, subject) | `I/OidcTests::Unknown_subject_disabled_user_and_email_matches_are_refused` (never by email); `I/OidcHardeningTests::The_same_subject_under_another_issuer_is_a_different_person` | covered |
| 24 | Keycloak unavailability | `I/OidcTests::Keycloak_down_denies_due_sessions_but_public_calls_still_work`; `I/AuthenticationPipelineTests::Sign_in_while_keycloak_is_unreachable_is_explained_not_a_server_error`; candidate drill (Keycloak stopped 485 s: storefront 200, staff UNAVAILABLE after the token lifetime, recovery without restarts) | covered |
| 25 | gRPC-Web authentication | `I/OidcTests::Oidc_login_creates_a_session_and_tokens_never_reach_the_browser`; `I/TransportTests::Browser_sessions_require_cookie_origin_and_csrf` | covered |
| 26 | Native gRPC authentication | `I/TransportTests::Native_sessions_accept_bearer_tokens_only`, `::Credential_rpcs_are_deprecated_and_unimplemented` | covered (no realm client issues native tokens: by design, plan §4.4) |
| 27 | PBAC enforcement | `I/AuthorizationTests`, `I/DelegationTests`, `C/PermissionTests`, `C/TransportTests::catalog_permissions_are_enforced_on_every_request`; `E2E/role-access.spec.ts` | covered |
| 28 | Authorization revalidation on idempotent replay | `I/AuthorizationTests::Idempotent_replay_revalidates_authorization`; `F/CommandPipelineTests::Replay_checks_authorization_again` | covered |
| 29 | Backup and restore | `task candidate:backup` / `candidate:restore-verify` (both databases, Garage, Data Protection keys, identity links against Keycloak accounts, schema, Keycloak serving the realm), run on PostgreSQL 17.12 and 18.7; `infra/scripts/tests/backup-crypt.tests.ps1` | partial: an operator command with recorded runs, not a CI test (needs the stack) |

## 2. RPCs (49)

43 implemented, 6 retired by design (`Login`, `NativeLogin`, `ChangePassword`, `RequestPasswordReset`,
`CompletePasswordReset`, `ActivateAccount`: `deprecated` in `auth.proto`, UNIMPLEMENTED on gRPC-Web and native gRPC,
`I/TransportTests::Credential_rpcs_are_deprecated_and_unimplemented`). Every implemented RPC is in
`src/Vietstar.Transport.Grpc`, maps one request to `ISender` and is covered by its handler's tests; 24 are also called
over a real gRPC channel (`C/TransportTests`, `I/TransportTests`, `I/OidcTests`), and the Playwright suite calls most
of the rest through the UI.

| Service | RPCs | Evidence | Status |
| --- | --- | --- | --- |
| ProductService | 12 | `C/ProductTests`, `C/ImageTests`, `C/PermissionTests`, `C/TransportTests`; `E2E/catalog.spec.ts` | covered |
| PublicCatalogService | 3 | `C/SearchTests`, `C/ProductTests`, `C/TransportTests`; `ssr-smoke.ts`; `E2E/catalog.spec.ts` | covered |
| SiteSettingsService | 1 | `C/ProductTests::site_contact_is_versioned_and_public`; `E2E/catalog.spec.ts` | covered |
| AuditService | 1 | `I/AuthorizationTests::Authorization_defaults_to_deny_and_unions_live_grants` (permission, newest first, action, resource and actor, resource filter) | covered |
| AuthService | 9 (6 retired) | see above; `Logout`: `I/TransportTests`, `I/SessionTests`; `LogoutAll`: `I/TransportTests::Logout_all_revokes_every_session_of_the_caller_and_only_theirs`; `GetCurrentUser`: `I/OidcTests`, `I/TransportTests` | covered |
| PermissionService | 5 | `I/AuthorizationTests`, `I/DelegationTests`, `I/TransportTests::Permission_catalog_and_grants_are_listed_over_grpc_web` | covered |
| RoleService | 8 | `I/DelegationTests`, `I/AuthorizationTests`, `I/MaintenanceTests`; `E2E/role-access.spec.ts` | covered |
| SessionService | 3 | `I/SessionTests`, `I/DelegationTests`, `I/ProvisioningTests` | covered |
| UserService | 6 | `I/ProvisioningTests`, `I/AuthorizationTests`, `I/TransportTests`; `E2E/user-activation.spec.ts`, `E2E/account-revocation.spec.ts` | covered |
| SystemService | 1 | `I/OidcTests::Keycloak_down_denies_due_sessions_but_public_calls_still_work` | covered |

## 3. HTTP routes outside the RPCs

| Legacy route | Candidate | Evidence | Status |
| --- | --- | --- | --- |
| `/api/healthz` | ASP.NET Core; Angular `/healthz` for the container | `I/AuthenticationPipelineTests`; `ssr-smoke.ts` | covered |
| `/api/readyz` | ASP.NET Core (`ServerApplication.cs`) | `tests/Vietstar.Hosts.Tests/TransportLayerTests.cs::Readiness_needs_a_reachable_database_and_is_never_cached`; `I/AuthenticationPipelineTests::The_openid_connect_handler_is_never_the_default_scheme` (200); candidate drill | covered |
| `/media/catalog/{image}/{variant}` | `MediaEndpoints.cs` (ETag/304, draft visibility) | `C/MediaEndpointTests` | covered |
| `/robots.txt`, `/sitemap.xml`, `/sitemaps/{file}` | `WebsiteEndpoints.cs` | `C/WebsiteTests` (byte-for-byte legacy snapshots) | covered |
| Server-rendered `/`, `/products`, `/products/{slug}`, `/contact` | Angular SSR | `ssr-smoke.ts`, `E2E/website-first-paint.spec.ts`, `E2E/catalog.spec.ts` | covered |
| 404 + noindex for unknown pages and products | Angular SSR | `ssr-smoke.ts` | covered |
| Staff pages noindex | `X-Robots-Tag` (`app.routes.server.ts`) | `ssr-smoke.ts` | covered |
| `/api/site/page` (the Rust server's page data for its own renderer) | not needed: Angular SSR calls the public RPCs | — | replaced |
| Document Content-Security-Policy | `apps/web/src/csp.ts` (per-document SHA-256 of inline scripts, as the Rust server did; `X-Frame-Options: DENY`) | `ssr-smoke.ts`; `E2E/content-security-policy.spec.ts` (no violation on public and staff pages) | covered |
| Trailing-slash 301 | `apps/web/src/server.ts` (query kept; leading slashes collapse, never off-site) | `ssr-smoke.ts` | covered |
| Build-file caching | `apps/web/src/server.ts` (hashed files a year, immutable; others an hour; a missing build file is a plain 404) | `ssr-smoke.ts` | covered |

## 4. Legacy Rust tests (156)

135 ported (the 28 the parity review found without an equivalent are now in `F/CommandPipelineTests`,
`I/DomainTests`, `I/ScopedGrantsTests`, `I/TransportTests`, `tests/Vietstar.Hosts.Tests/TransportLayerTests.cs`,
`ServerSettingsTests.cs`, and `ssr-smoke.ts` for the website), 21 replaced. Replaced: 19 by Keycloak (password
hashing and rules, login throttle, mail transport, password reset and activation tokens: `I/RealmTests`,
`I/ProvisioningTests`); `versioned_update::exactly_one_aggregate_version_must_be_updated` (versioned writes lock the
row and update by primary key, so more than one row cannot change); the sign-in identifier half of
`usernames_and_emails_normalize` (Keycloak reads the identifier). `scoped_grants_filter_rows_and_counts_in_sql` keeps
its assertion with the scopes a registry allows: only Global is registered, and any other scope is refused. Ported
tests keep the Rust names (PascalCase in identity) and assertions; the outbox and foundation suites
(`O/FailureTests`, `LeaseTests`, `OrderingTests`, `RegistryTests`, `RetentionTests`, `F/CommandPipelineTests`,
`F/QueryPipelineTests`) and the catalog suites (`C/DomainTests`, `MediaProcessingTests`, `ImageTests`,
`MediaSweepTests`, `PermissionTests`, `ProductTests`, `SearchTests`) map one to one.

## 5. Frontend

Every React route has an Angular route (`W/app.routes.ts`, `W/features/site/site.routes.ts`, `W/staff.routes.ts`);
the credential pages (`/login` form, `/forgot-password`, `/reset-password`, `/activate`) are Keycloak theme pages
(`apps/keycloak-theme/src/login/pages`). 117 of 135 React unit tests are ported, 18 dropped with a reason
(`apps/web/README.md`); the Playwright specs are ported to Keycloak sign-in and extended.

| Check | Evidence | Status |
| --- | --- | --- |
| Strict templates, zoneless, AOT | `apps/web/tsconfig.json`; `W/app.config.ts` (`provideZonelessChangeDetection`) | covered |
| Forms | Signal Forms for submitted forms (`W/shared/ui/signal-forms-zorro.spec.ts`); filters use `[ngModel]` | covered |
| SSR and hydration | `ssr-smoke.ts`, `W/core/query/query.spec.ts`, `E2E/website-first-paint.spec.ts` | covered |
| CSP compatibility | `E2E/content-security-policy.spec.ts` | covered |
| Overlays, keyboard, focus | `W/shared/ui/confirm-dialog.spec.ts`, `skip-link.spec.ts`; `E2E/design-system.spec.ts`, `site-header.spec.ts` | covered |
| Accessibility | axe WCAG 2.1 A/AA on every `check()` (`E2E/a11y.ts`) | covered |
| Mobile | `E2E/design-system.spec.ts`, `site-header.spec.ts`, `catalog.spec.ts` | covered |
| Vietnamese only | `E2E/vietnamese-only.spec.ts`; Keycloak theme `i18n.spec.ts` | covered (public pages and theme) |
| Keyset pagination, server-side filtering | `W/list-pagination.spec.ts`, `W/core/query/query.ts` (`injectCursorPages`) | covered (no list had server-side sorting in the legacy app either) |
| Design tokens | `packages/design-tokens/src/generate.test.ts` (sync, radius, flat colours, AA contrast) | covered |
| No FOUC | `E2E/website-first-paint.spec.ts`, `fixed-appearance.spec.ts` | covered |
| Bundle budget, code splitting | `apps/web/scripts/check-bundle.ts` (212,000 B gzip initial; no staff or NG-ZORRO code in public JS) | covered |
| Native select styling | `E2E/native-select.spec.ts` | covered |

## 6. Open items

- Backup and restore (scenario 29) is an operator command with recorded runs, not a CI test.
- The CI end-to-end job (`web-e2e`) runs the Angular Playwright suite, axe checks included, against a candidate stack
  built from the commit under test.
