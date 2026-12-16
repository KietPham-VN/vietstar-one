# Post-migration findings register

Audit of `main` at `e2d9353` (2026-12-15) against the Rust/React baseline `213da57`. Read-only: nothing in this
register had been fixed when it was written. Remediation is recorded afterwards as a **Status** line in each finding
(batches of `post-migration-simplification-plan.md`); the evidence above each line is the audit's, unchanged. Companion documents: `post-migration-codebase-audit.md` (the full audit),
`post-migration-architecture.md`, `post-migration-simplification-plan.md`, `post-migration-source-metrics.json`.

Each status starts with one classification: **Fixed**, **Verified false positive**, **Accepted trade-off**,
**Deferred with justification** or **Blocked by owner decision**. A finding that was partly fixed carries the label of
the part that is still open, followed by what was fixed. "Fixed" means changed in code with a test or a check that shows
it. Every remediation pull request (#21 to #36) is merged on `main`. A status names the kind of remediation it rests
on: the source change (merged code with its test), the runtime (behaviour observed on the deployed DEMO), the deployment
(what DEMO runs), secret management, or documentation. A merged pull request alone never makes an operational finding
Fixed: the Phase 05.7 reconciliation (`phase-05.7-operational-closure.md`, 2026-12-16) deployed the verified release to
DEMO and checked each such finding there. No status claims a change to DEV, live credentials or Terraform state.

Severity: **P0** security, data integrity or fundamental correctness failure; **P1** architectural violation, major
duplication or serious maintainability risk; **P2** significant technical debt or inconsistent implementation; **P3**
localized improvement. Evidence status: **Verified** means read in the code or reproduced by a command during this
audit; **Suspected** means plausible from the code but not reproduced. Effort: S (under a day), M (1-3 days), L (a
week or more). Regression risk is for the recommended change, not for leaving the code as it is.

**No P0 finding was confirmed.** Counts: P1 6, P2 21, P3 21 (48 findings).

## Summary

| ID | Sev | Category | Title | Effort | Risk |
|---|---|---|---|---|---|
| SEC-01 | P1 | Security | Logout does not revoke the server-side session when the session needs a refresh and Keycloak is unreachable | S | Low |
| REL-01 | P1 | CI / release | Release images fail on `main` (3 of the last 4 runs); CI never builds the release path; DEMO runs local images | S | Low |
| ARC-01 | P1 | Architecture | The Rust infrastructure was ported crate for crate instead of replaced by framework features | L | High |
| ARC-02 | P1 | Persistence | EF Core is a schema mirror; the runtime data layer is hand-written SQL, with two sources of schema truth | L | High |
| WEB-01 | P1 | Frontend | Hand-written TanStack Query clone is the data backbone of every page, with one direct unit test | M | Medium |
| ARC-03 | P1 | Migration debt | Rust rollback-compatibility layer is still live after a fresh-DEMO, reset-accounts cutover | M | Medium |
| SEC-02 | P2 | Security / boundaries | Session revocations and identity links written outside the pipeline without audit; Server host runs raw SQL on identity tables | M | Medium |
| SEC-03 | P2 | Secrets | Cloudflare tunnel token passes through a Terraform variable, state and container environment | S | Low |
| SEC-04 | P2 | Security / dead code | Native bearer-session authentication path accepts sessions nothing can create | S | Low |
| ARC-04 | P2 | CQRS | Audit records and outbox events are a per-handler convention, not enforced by the pipeline | M | Medium |
| ARC-05 | P2 | Correctness | Every gRPC handler runs on the server-lifetime token; client cancellation and deadlines are ignored, HTTP endpoints differ | S | Low |
| ARC-06 | P2 | Authentication | Custom session, cookie and CSRF layer beside a non-authenticating ASP.NET Core scheme | L | High |
| ARC-07 | P2 | Duplication | Request-scope dispatch written six times; ClientInfo three times; cookie parsing and receipt cleanup twice | S | Low |
| ARC-08 | P2 | Configuration | Custom environment/`_FILE` settings reader replaces `IConfiguration`/Options, and lives in the Database project | M | Medium |
| ARC-09 | P2 | Speculative features | Branch/Warehouse/Resource scopes exist in domain, contracts and a UI selector, but the server rejects them | S | Low |
| DEP-01 | P2 | Dependencies | Seven unreferenced central NuGet versions (including OpenTelemetry); FsCheck referenced but unused | S | Low |
| DEP-02 | P2 | Toolchain | Vite+ override replaces Angular's Vite with a fork (RC dependency) to run a formatter; two JS formatters | S | Medium |
| WEB-02 | P2 | Design system | Second primitive set (button, select, spinner, skeleton, menu, drawer) used in staff screens next to NG-ZORRO | M | Medium |
| WEB-03 | P2 | Tests | E2E `settle()` waits on React-era classes, so axe checks and screenshots can run during loading | S | Low |
| WEB-04 | P2 | Frontend | Three competing form patterns; README claims Signal Forms everywhere | M | Medium |
| WEB-05 | P2 | Frontend | Session subsystem: 574 lines in 7 modules of multi-tab machinery beyond what the BFF needs | M | Medium |
| INF-01 | P2 | Infrastructure | Dead Rust-era Terraform module still tested in CI; live backend and keycloak modules lack secret-file tests | S | Low |
| INF-02 | P2 | Infrastructure | `test:proxy` tests a Caddyfile template DEMO no longer deploys; the DEMO doc says it is the real one | S | Low |
| INF-03 | P2 | Scripts | Garage backup and psql helpers implemented three times outside `lib/` | M | Medium |
| CI-01 | P2 | CI | Each image built two or three times per pipeline without shared cache; `bun install` three times | M | Low |
| DOC-01 | P2 | Documentation | AGENTS.md DEMO rule and six documents still describe Rust on DEMO; secrets doc contradicts itself | S | Low |
| TST-01 | P2 | Tests | Gaps against the owner's rules: no property-based tests, no test of the logout-outage path, audit not asserted for every command | M | Low |
| ARC-10 | P3 | Dead code | `Money`/`Currency`, `SessionMode.Maintenance`, `InternalsVisibleTo` for missing projects | S | Low |
| ARC-11 | P3 | Error handling | Silent 503s without logging in website and media endpoints; type-name-only logging in sweeps | S | Low |
| ARC-12 | P3 | Structure | Project fragmentation: Hosting (2 files) drags ASP.NET Core into Worker and Admin; SharedKernel and Application are tiny | M | Low |
| ARC-13 | P3 | Abstraction | Single-implementation abstractions: `IReceiptCodec<>` resolved by service locator, `IRequestContext` | S | Low |
| ARC-14 | P3 | Correctness | Identity list queries silently truncate at 500 rows | S | Low |
| ARC-15 | P3 | Concurrency | Static admission semaphores; refresher block map never pruned; possible torn read of the Keycloak admin token | S | Low |
| ARC-16 | P3 | Contracts | Six deprecated RPCs kept "for wire compatibility" with no client left | S | Low |
| ARC-17 | P3 | Configuration | `PublicSite.DevelopmentOrigin` points at Vite's 5173; hand-written origin parsing | S | Low |
| SEC-05 | P3 | Security | Client-supplied `x-correlation-id` is stored in audit records | S | Low |
| SEC-06 | P3 | Security | Custom AES-GCM Data Protection key wrapper without a wrapping-key rotation path (suspected) | M | Medium |
| WEB-06 | P3 | Frontend | No route guards: authentication and permission gating live in the shell component (React pattern) | M | Medium |
| WEB-07 | P3 | Styling | `!important` through Tailwind `!` (7 places); ~14 unused NG-ZORRO Less imports; unused modal config | S | Low |
| WEB-08 | P3 | Frontend | Dead code and small duplications (`withDeadline`, `'signed-in'` event, `initials()` ×3, signal-copying effects, user state ×2) | S | Low |
| WEB-09 | P3 | Frontend | `core/api` and `core/session` import each other, broken at runtime with `injector.get` | S | Low |
| WEB-10 | P3 | Frontend | SSR page cache plus an internal backend endpoint: justified by measurement, but extra moving parts | — | — |
| INF-04 | P3 | Infrastructure | Image-pin check ignores `.cs`, does not require digests; four images tag-only; Node/Keycloak bases outside `images.json` | S | Low |
| INF-05 | P3 | Hygiene | 37 GB Rust `target/`, empty and untracked legacy folders, 15 worktrees of merged branches, three stacks and leftover test containers | S | Low |
| CI-02 | P3 | CI | Taskfile and CI drift (`verify:infra` misses candidate, `test:e2e:public` unwired); stale references | S | Low |
| TST-02 | P3 | Tests | Known flaky provisioning test with Playwright `retries: 1` in CI; parity matrix has stale items | S | Low |
| DOC-02 | P3 | Documentation | Migration progress "Pending" section lists finished work; parity matrix §6 describes the React E2E job | S | Low |
| UX-01 | P3 | Design contract | Exclamation mark in dashboard copy; roles filtered in the browser; Keycloak password `maxlength` addition | S | Low |

---

## P1

### SEC-01: Logout does not revoke the server-side session during a Keycloak outage

- **Files:** `src/Vietstar.Server/Identity/AuthEndpoints.cs:103-124`, `:170-182`; `src/Vietstar.Server/Identity/OidcSessionRefresher.cs:110-123`; `src/Vietstar.Transport.Grpc/CallerAuthenticator.cs:30-76`.
- **Evidence (verified):**
  - `LogoutAsync` clears the cookie first (`:117`).
  - It then calls `SessionOfAsync`, which authenticates the session through `ISessionAuthenticator` and catches every `VietstarException` (`:177-181`).
  - When the session's access token is due, authentication refreshes at Keycloak. If Keycloak is unreachable, the refresher blocks the session and throws UNAVAILABLE (`OidcSessionRefresher.cs:119-122`).
  - `SessionOfAsync` turns that into `null`, and `LogoutAsync` returns the signed-out redirect without sending `Logout`. The comment on `:118` states the behaviour.
  - The row in `identity_sessions` stays unrevoked. When Keycloak returns, the next request with the old cookie refreshes successfully and the session lives on.
  - The gRPC `AuthService.Logout` path fails earlier at `CallerAsync` with UNAVAILABLE.
- **Root cause:** logout reuses the full authentication path, refresh included, instead of revoking by the cookie's token hash.
- **Impact:** an explicit sign-out can be silently ineffective. That matters on a shared or stolen device: anyone holding the cookie value keeps a working session after the owner signed out. It needs an IdP outage at sign-out time and access to the cookie, so it is not P0. The legacy Rust logout always revoked, so this is a **security regression** in a narrow case. The owner may raise it to P0.
- **Recommendation:** for logout, look the session up by `SHA-256(token)` without refresh, CSRF and Origin still checked, and revoke it with the `Logout` command under the session's principal. Add a test with Keycloak stopped.
- **Effort:** S. **Risk:** low. **Depends on:** none.
- **Status:** Fixed by B1, PR #22 (merged as `3886dd5`). Sign-out finds the session by token hash without revalidating it at Keycloak and revokes it; a database outage keeps the cookie and explains instead of reporting a sign-out. Regression test `OidcTests.Signing_out_while_keycloak_is_unreachable_still_revokes_the_session` fails on the old endpoint and passes on the fix.

### REL-01: Release images fail on `main`; CI never exercises the release build; DEMO runs local images

- **Files:** `docker/backend.Dockerfile:37-48`, `.github/workflows/release.yml:125-140`, `.github/workflows/dotnet.yml:62`.
- **Evidence (verified):**
  - `gh run view` of the latest `Release images` run on `main` fails with `error NETSDK1064: Package AWSSDK.Core, version 4.1.3.1 was not found` during `dotnet publish --no-restore`. Three of the last four release runs failed the same way.
  - CI builds images with plain `docker build` and no `gha` cache, so CI stayed green.
  - `docker inspect` shows DEMO's server, web and Keycloak running local image IDs (`vietstar-one-backend:local-98d11f9f59bd` and similar), not GHCR digests.
  - Open PR #21 (`fix/release-nuget-cache`) changes the Dockerfile.
- **Root cause:** the restore goes into a BuildKit cache mount, while publish runs `--no-restore` in a later layer. A cached restore layer restored from `gha` on a fresh runner leaves the mount empty.
- **Impact:** nothing reproducible is published from `main`. DEMO depends on images built on the owner's laptop, contrary to the cutover decision "the release workflow publishes the three images to GHCR".
- **Recommendation:** merge #21 after review. Make CI build images exactly as the release does (same Dockerfile, buildx and `gha` cache). Deploy DEMO from published digests.
- **Effort:** S. **Risk:** low. **Depends on:** CI-01.
- **Status:** Fixed. In the repository by B1: the release failure (NETSDK1064) by PR #21 (merged, `7502ebb`); PR #22 (merged as `3886dd5`) makes CI build the images with BuildKit reading the release's cache, so a layer that needs a warm cache mount fails in CI. B10, PR #30 (merged as `beb54d0`), builds each image once per pipeline and hands it to web-e2e. Deployment (Phase 05.7, owner decision): DEMO runs the published images of DEMO release `d7fecbf` (deployed 2026-12-16 03:12 UTC by `task demo:deploy`; see `phase-05.7-operational-closure.md`), the three images pinned by digest after CI run 49703425318 and Release run 49707042717 succeeded for that commit; no local image remains in use.

### ARC-01: Rust infrastructure ported crate for crate

- **Files:**
  - Projects: `Vietstar.slnx`. The 13 production projects mirror `crates/{shared-kernel,application,database,outbox,transport-grpc,idempotency,observability}` and `apps/{server,worker,admin}` at `213da57`.
  - Pipeline and engine: `src/Vietstar.Outbox/*` (1,186 lines: registry generations, xact-id fence, SQL keyword lexer `Consumers.cs:50-191`), `src/Vietstar.Database/Pipeline/Receipts.cs` (byte-compatible advisory-lock keys), `src/Vietstar.Application/CanonicalJson.cs` (serde_json-compatible JSON), `src/Vietstar.Database/Settings.cs` (env reader), `src/Vietstar.Transport.Grpc/Execution.cs` ("legacy detach layer"), `src/Vietstar.Database/DatabaseSession.cs:188-208` (SQL guard).
- **Evidence (verified):**
  - Code comments name the legacy origin: "in the legacy order" (`CommandTransactionBehavior.cs:10`), "legacy detach layer" (`Execution.cs:8`), "serde_json 1.0.157 golden vectors" (progress log).
  - The backend has about the same production size as the Rust backend without its website: 16,636 lines of C# against about 16,039 lines of Rust. (Rust total is 20,644 lines, less 2,779 inline test lines, less 1,826 website lines.)
  - The framework-heavy stack did not reduce custom backend code (`post-migration-source-metrics.json`).
- **Root cause:** the migration's parity strategy was byte- and behaviour-compatible porting, to keep rollback to the Rust release possible. Nothing was replaced by framework equivalents afterwards.
- **Impact:** the migration's stated aim of reducing custom infrastructure (ADR 0007) is largely unmet on the backend. Correctness is good, as the tests show, but every subsystem is bespoke and must be understood from its own source. That is the cost the owner wanted to remove.
- **Recommendation:** no rewrite. Retire compatibility first (ARC-03), then shrink subsystem by subsystem where a framework feature exists (ARC-02, ARC-06, ARC-08). Keep the outbox engine, which has no framework equivalent in the stack, but simplify it once the Rust worker can no longer share the database (registry generations, xact fence).
- **Effort:** L (spread across the plan). **Risk:** high if done at once, medium per batch. **Depends on:** ARC-03.
- **Status:** Accepted trade-off for the rest. The compatibility porting is retired where a framework or a simpler form exists: `Execution` (B6, #26), the receipt codec (B6), EF Core for ordinary reads and writes (B7, #29), the SQLx history, password import, native sessions and deprecated RPCs (B5, #33 draft, needs D1/D2). Accepted trade-off: the outbox engine, `CanonicalJson` and the receipt formats stay, because they have no framework equivalent in the stack and live databases depend on their byte formats. Measured: backend production C# 16,636 lines at the audit, 16,366 with every open PR merged locally (the original method, `post-migration-source-metrics.json` `remediation`).

### ARC-02: EF Core is a schema mirror, not the data layer

- **Files:** `src/Vietstar.Database/ModuleDbContexts.cs`, `src/Vietstar.Identity/Persistence/*`, `src/Vietstar.Catalog/Persistence/*`, `src/Vietstar.Migrations/*`.
- **Evidence (verified):**
  - The runtime code has 85 `Sql(...)` calls and about 45 more `CreateCommand`/`NpgsqlCommand` uses.
  - It has 14 `Db<CatalogDbContext>` uses, no `Db<IdentityDbContext>` or `Db<FoundationDbContext>` use, and exactly one `SaveChangesAsync` (`src/Vietstar.Catalog/Features/CreateProduct/CreateProduct.cs:67`).
  - Concurrency tokens are configured (`CatalogConfigurations.cs:18,64`, `IdentityConfigurations.cs:18,42`) but never exercised. Optimistic concurrency is done by hand with `FOR UPDATE` and version compares (`ProductStore.cs:29-84`, `SetUserEnabled.cs:44-55`).
  - Schema truth exists twice: the replayed SQLx files (`Migrations/Legacy/*.sql`, `LegacyBaseline.cs:14-21`) and the EF model. CHECK constraints, generated columns and trigram indexes exist only in SQL (`CatalogConfigurations.cs:6-7`).
- **Root cause:** the handlers were ported from sqlx queries. EF was added to satisfy "schema changes are EF migrations".
- **Impact:** developers maintain hand-written SQL, an EF model they rarely run, and legacy SQL. The model can drift from the database without any query noticing; only `Migrations.Tests` schema equality protects it. AGENTS.md's "handlers use `DatabaseSession` (`Db<TContext>()`, `Sql()`)" permits this, so it is consistent with the rules, but not with "Framework First".
- **Recommendation:** decide per module. Either use EF for writes and simple reads (keep SQL for PBAC, keyset listing and outbox), or drop the unused Identity and Foundation runtime contexts and keep EF purely as the migration model. Do not do both. Squash `LegacyBaseline` once ARC-03 is closed.
- **Effort:** L. **Risk:** high. **Depends on:** ARC-03.
- **Status:** Fixed by B7, PR #29 (merged as `ab1fbf7`), following owner decision D5 ("EF Core first, raw SQL when necessary"): ordinary Identity and Catalog reads and writes use EF Core (`ExecuteUpdateAsync`, `SaveChangesAsync`, mapped `clock_timestamp()`); raw SQL call sites go from 134 to 104 (CRUD 23 to 8, projections 22 to 11, obsolete 11 to 7), and the 104 that stay are classified with reasons in `docs/architecture/persistence.md` (PostgreSQL-specific, atomic multi-row, measured hot paths, legacy pending B5). New tests cover expected-version checks of account and role commands. Deferred with justification: the role views keep SQL until a migration fixes the `system_key` mapping; the schema squash waits for D2.

### WEB-01: Hand-written TanStack Query clone

- **Files:** `apps/web/src/app/core/query/query-client.ts:20-288`, `apps/web/src/app/core/query/query.ts:99-302`, `apps/web/src/app/core/forms/cursor-pages.ts:18-81`, `apps/web/src/app/core/query/query.spec.ts`.
- **Evidence (verified):**
  - The header calls it "the application's replacement for TanStack Query / Connect-Query".
  - It provides key-based dedup, ref-counted subscribers, abort, staleness, retry, invalidation by service, infinite queries and TransferState.
  - `injectQuery`, `injectInfiniteQuery` and `injectMutation` are hook-style APIs.
  - There is one direct `it` in `query.spec.ts`; other behaviour is covered only through page tests.
  - Pagination is built on an accumulating infinite query that refetches every loaded page in sequence (`query.ts:181-194`).
- **Root cause:** the React data layer was re-created in Angular syntax instead of choosing an Angular idiom.
- **Impact:** 590 lines of the least-tested, most-shared custom infrastructure in the frontend. Every staff and public page depends on it.
- **Recommendation:** first add direct tests for dedup, abort, retry, invalidation and TransferState. Then reduce it to what the app needs: keyed `resource()`/`linkedSignal` per page, a page-token stack instead of infinite queries, and invalidation on mutation. Keep the TransferState handling, which Angular's HttpClient cache cannot do for Connect.
- **Effort:** M. **Risk:** medium. **Depends on:** none.
- **Status:** Fixed by B8, PR #31 (merged as `d7fecbf`): pages load through Angular `resource()` plus `linkedSignal`, and keyset paging through a stack of loaded pages. Kept: cancellation, stale-response protection, invalidation that keeps data visible, browser-only retries, the wipe at sign-out (auth isolation), and public-only TransferState read once. Removed: the ref-counted 15-second response cache (a list is refetched when revisited). The 22 B3 tests are ported. `core/query` plus `cursor-pages`: 665 to 424 lines. Verified on the candidate stack: `task test:e2e` with axe and screenshots, 39 of 39.

### ARC-03: Rust rollback-compatibility layer still live

- **Files:**
  - Migrations: `src/Vietstar.Migrations/LegacyMigrations.cs`, `Migrations/LegacyBaselineSql.cs:12-31` (writes `_sqlx_migrations` rows), `Legacy/*.sql`.
  - Identity: `src/Vietstar.Identity/Keycloak/LegacyPassword.cs`, `src/Vietstar.Identity/Persistence/IdentityRows.cs:86,98` ("kept for rollback"), `SetUserEnabled.cs:67,78-82`, `CleanupSessions.cs:31-60`.
  - Admin: `src/Vietstar.Admin/AdminIdentityCommands.cs:65,103-113` (`--import-legacy-passwords`).
  - Encoding and rules: `src/Vietstar.Application/CanonicalJson.cs`, and the AGENTS.md rule "fingerprints, cursors, event payloads and object keys keep their byte-compatible format".
- **Evidence (verified):**
  - `docs/deployment/cutover.md` records two decisions of 2026-12-15: "Accounts: reset" and "a fresh DEMO … no adoption of the SQLx migrations, no `reconcile-keycloak`".
  - The same document keeps the rollback path and says dropping legacy tables "needs the owner's approval".
  - Untracked `crates/`, `deploy/` and `migrations/` folders and the 37 GB `target/` remain locally.
- **Root cause:** compatibility required during the migration has no retirement date.
- **Impact:** legacy tables, password columns, a password importer and byte-compatibility constraints stay in the code and the rules for a rollback target that DEMO no longer has data for.
- **Recommendation (owner decision first):** close the rollback window. Then remove the password import, legacy password and throttle maintenance, the native session path (SEC-04) and the deprecated RPCs (ARC-16). Squash the baseline into a normal initial EF migration. Drop the legacy tables with an EF migration. Relax the byte-compatibility rule. If DEV holds Rust-era data, migrate it once first.
- **Effort:** M. **Risk:** medium (schema change; needs a backup). **Depends on:** the owner's approval (AGENTS.md: data deletion and irreversible changes).
- **Status:** Deferred with justification for the rest (the D2 squash). Fixed by B5, PR #33 (merged as `7ef45b8`): removes the SQLx history adoption, the password import, legacy password and throttle maintenance and the native session path, and drops the legacy tables and columns with the EF migration `RetireRustCompatibility` (tests: a pre-retirement database with legacy rows migrates forward; a Rust-only database is refused). `cutover.md` gains the owner's pre-merge checklist (legacy source `213da57` in history, the Rust image digest on GHCR, a fresh encrypted DEMO backup restore-verified, a read-only legacy-row query, a rehearsed .NET rollback). Not done until D2: squashing `LegacyBaseline` and `Legacy/*.sql` into one initial migration. Evidence gathered for the checklist without touching DEMO: `213da57` is in main's history; the Rust image digest was read from GHCR; on the candidate stack an age-sealed backup was restore-verified into disposable PostgreSQL 18.7, Keycloak and Garage (36 identity links, 14 objects, schema recognised). Runtime (Phase 05.7): the owner decided D1 (retire), confirmed that DEMO holds no business data and waived the extra pre-cutover backup and the pre-B5 restore rehearsal. The read-only query before the deploy found 1 user, 0 products, 0 password hashes, 0 password tokens and no native session (every session is a browser session); `task demo:deploy` took its usual sealed `pre-deploy` backup and applied `RetireRustCompatibility` on DEMO release `d7fecbf` (deployed 2026-12-16 03:12 UTC by `task demo:deploy`; see `phase-05.7-operational-closure.md`). Afterwards `__EFMigrationsHistory` lists it and `_sqlx_migrations`, `identity_password_tokens`, `identity_auth_throttle`, `identity_users.password_hash` and `password_changed_at` no longer exist. Deferred: squashing `LegacyBaseline` and `Legacy/*.sql` into one initial migration (D2) changes the migration ids that DEV and DEMO record, for no behaviour change.

## P2

### SEC-02: Writes outside the pipeline without audit; host SQL on identity tables

- **Files:** `src/Vietstar.Server/Identity/OidcSessionRefresher.cs:73-200` (`RevokeAsync` `:184-191`), `src/Vietstar.Identity/Maintenance/IdentityMaintenance.cs:28-38,79-160`, `src/Vietstar.Identity/Keycloak/KeycloakProvisioner.cs:43-71`.
- **Evidence (verified):**
  - The Server host opens its own commands against `identity_sessions` and `identity_oidc_sessions` and revokes sessions with no audit row.
  - `reconcile-keycloak` writes `identity_external_identities` directly.
  - `SetTemporaryPasswordAsync` writes to Keycloak outside the pipeline.
- **Impact:** an IdP-initiated revocation leaves no audit trail. The identity schema is known outside its module, against "transport never touches persistence" in spirit; the host is not the transport.
- **Recommendation:** move refresh bookkeeping behind an Identity-module API, and send revocation as a command (`RevokeOwnSession`-like with an IdP principal) so it is audited. Run reconcile linking through a maintenance command.
- **Effort:** M. **Risk:** medium.
- **Status:** Accepted trade-off for the rest. Fixed by B6, PR #26 (merged as `8314ce1`): IdP-initiated revocation is the audited `EndRefusedSession` command (asserted in `Refresh_extends_a_session_and_its_failure_revokes`) and the refresh SQL moved into the Identity module (`ProviderSessionStore`). B5, PR #33 (merged as `7ef45b8`, running on DEMO since 2026-12-16): the legacy password-import path of `reconcile-keycloak` is removed; the command stays as the provisioning repair tool and shares the outbox provisioner's code. Accepted trade-off: `SetTemporaryPasswordAsync` is an operator action on the host after the audited recover or bootstrap command.

### SEC-03: Cloudflare tunnel token through Terraform variable, state and environment

- **Files:** `infra/terraform/modules/cloudflared/main.tf:26`, `infra/terraform/environments/demo/variables.tf:115-120`, `infra/terraform/environments/cloudflare-tunnel/main.tf:120-124`, `docs/deployment/cloudflare-tunnel.md:55`.
- **Evidence (verified):** `env = ["TUNNEL_TOKEN=${var.tunnel_token}"]`. The token is not listed in `docs/security/secrets-management.md`.
- **Impact:** a violation of the AGENTS.md secrets rules ("No credential in Terraform variables, tfvars, outputs, state or container environments"). It is latent: the connector is disabled by default (`demo/main.tf:194`).
- **Recommendation:** mount a token file and use `--token-file` (cloudflared supports it), drop the output, and list the credential in the secrets document.
- **Effort:** S. **Risk:** low.
- **Status:** Accepted trade-off (owner decision, Phase 05.7): the Cloudflare Tunnel stays disabled and Tailscale Serve remains the only access to DEMO (`task demo:tailscale:doctor`: Funnel disabled); no token was fetched or stored and no live remediation is claimed. In the repository, B1 (merged) delivers the token to the connector only as a mounted file; PR #27 (merged as `2a18615`) removes the `cloudflare_zero_trust_tunnel_cloudflared_token` data source and the `tunnel_token` output, so Terraform never reads or stores the token (the operator fetches it with `cloudflared tunnel token <id>` into the secret store). Verified: the `cloudflare-tunnel` root was never applied; no state file or backup of it exists in any checkout, so no token was exposed. `cloudflare-tunnel.md` has the post-apply state check and a rotation procedure.

### SEC-04: Native bearer-session path with no way to create a native session

- **Files:** `src/Vietstar.Transport.Grpc/CallerAuthenticator.cs:59-62,166-178`; `contracts/proto/vietstar/identity/v1/auth.proto:17-20`; `src/Vietstar.Identity/Features/CompleteOidcLogin/CompleteOidcLogin.cs:100`.
- **Evidence (verified):** the only session creation uses `SessionKind.Browser`. `NativeLogin` answers UNIMPLEMENTED. After the fresh-DEMO cutover no native session exists anywhere.
- **Impact:** an authentication branch that cannot be legitimately used is still attack surface and test burden.
- **Recommendation:** remove it with ARC-03. If native clients are planned, design them with Keycloak (device or token exchange), not legacy sessions.
- **Effort:** S. **Risk:** low.
- **Status:** Fixed by B5, PR #33 (merged as `7ef45b8`): `CallerAuthenticator` accepts only the browser session cookie on gRPC-Web; any `Authorization` header is refused; native gRPC (50051) serves anonymous calls, reflection and health only. Tested on both transports in `Vietstar.Identity.Tests`. Runtime: on DEMO release `d7fecbf` (deployed 2026-12-16 03:12 UTC by `task demo:deploy`; see `phase-05.7-operational-closure.md`), a gRPC-Web `GetCurrentUser` with an `Authorization: Bearer` header gets `grpc-status 16`, the same as one without credentials.

### ARC-04: Audit and outbox are not enforced by the pipeline

- **Files:** `src/Vietstar.Database/Pipeline/CommandTransactionBehavior.cs:43-48`, `src/Vietstar.Database/Pipeline/AuditLog.cs:17-37`, every command handler.
- **Evidence (verified):**
  - The behavior writes whatever events the handler recorded and the receipt; it never writes or requires an audit row.
  - Each of the 26 business handlers calls `AuditLog.AppendAsync` itself; `CleanupSessions` does not.
  - AGENTS.md lists "audit and outbox in the same transaction" as part of the command transaction.
- **Impact:** atomicity holds, verified by the shared connection and transaction. Completeness depends on every future handler remembering it.
- **Recommendation:** make the behavior assert that a command recorded an audit entry, or opt out explicitly with an attribute. An architecture test can check that every command handler references `AuditLog`. Correct the AGENTS.md wording.
- **Effort:** M. **Risk:** medium.
- **Status:** Fixed: wording by B2, enforcement by B3, PR #24 (merged as `f4fc714`): `AuditRecordTests` fails for a command handler that never appends an audit record unless it is listed with a reason. B6 adds the audited `EndRefusedSession`. B5 (`7ef45b8`) removes the unaudited legacy revocation from `CleanupSessions`; its exemption stays as housekeeping of ended records.

### ARC-05: Client cancellation and deadlines ignored on gRPC

- **Files:** `src/Vietstar.Transport.Grpc/Execution.cs:5-14`; every `sender.Send(..., execution.Token)` in `src/Vietstar.Transport.Grpc/**`; HTTP endpoints using `http.RequestAborted` (`AuthEndpoints.cs:131-132`, `OidcCallback.cs:58`, `BackchannelLogout.cs:58`).
- **Evidence (verified):**
  - `Execution.Token => lifetime.ApplicationStopping`.
  - The doc comment claims "the caller still gets its cancellation immediately"; nothing implements that.
  - The commit itself already ignores cancellation (`DatabaseSession.CommitAsync`, `CommandTransactionBehavior.cs:66`).
- **Impact:** queries keep running after a client leaves or its deadline passes. The two transports behave differently. The protection it was ported for is already provided by the non-cancellable commit.
- **Recommendation:** pass `context.CancellationToken` for queries. For commands, keep the non-cancellable commit and pass the caller's token, or document one rule for both transports.
- **Effort:** S. **Risk:** low.
- **Status:** Fixed by B6, PR #26 (merged as `8314ce1`): gRPC handlers use `ServerCallContext.CancellationToken`; `Execution` is removed. COMMIT still takes no token. `A_dropped_request_rolls_back_its_uncommitted_command` (Identity.Tests) shows an abandoned command leaves no row and no audit record.

### ARC-06: Custom session, cookie and CSRF layer

- **Files:** `src/Vietstar.Transport.Grpc/CallerAuthenticator.cs`, `src/Vietstar.Transport.Grpc/WebSecurity.cs`, `src/Vietstar.Identity/Sessions/*`, `src/Vietstar.Server/Identity/IdentityServer.cs:31-47,129-152` (`NoAuthenticationHandler`), `AuthEndpoints.cs:184-193`.
- **Evidence (verified):**
  - ASP.NET Core authentication is used only for the OIDC callback, with a non-authenticating default scheme added to stop a recursion the framework would otherwise cause.
  - Sessions are opaque app tokens. Cookies are parsed by hand twice; CSRF is a token derived from the session secret. Every RPC must call `auth.CallerAsync`/`auth.Anonymous` by hand.
- **Classification:** partly a necessary separation. Server-side revocable sessions and per-request PBAC are owner requirements. Partly a re-creation of framework features: cookie authentication with an `ITicketStore`, antiforgery, and authorization middleware or gRPC interceptors.
- **Impact:** the most security-sensitive code in the system is custom. Forgetting the manual call is caught only if the request context's anonymous actor is then refused by the authorizer (it is, fail-closed).
- **Recommendation:** after SEC-01 and SEC-04, evaluate replacing the cookie parsing and caller resolution with an ASP.NET Core authentication handler for the session cookie, so `HttpContext.User` and `[Authorize]`/interceptor checks are framework-driven. Keep the session table and PBAC. Decide only with a spike; do not change it blindly.
- **Effort:** L. **Risk:** high.
- **Status:** Deferred with justification (B11 assessment, see the plan): with the native path gone (B5) the remaining custom layer is the session cookie, CSRF and caller resolution (CallerAuthenticator, WebSecurity, the Identity session store, AuthEndpoints, IdentityServer: 1,227 lines with B5) and 39 explicit `CallerAsync`/`Anonymous` calls. An ASP.NET Core authentication handler would replace only the cookie parsing and caller lookup (about 150 lines) and add a handler, an interceptor and per-RPC metadata; the session table, PBAC, CSRF for gRPC-Web and the fail-closed rules stay. No code spike was run: the expected saving is small against a high-risk change to the most security-sensitive code, and the owner ruled out another broad refactor.

### ARC-07: Repeated request-scope dispatch and helpers

- **Files:**
  - Dispatch: `AuthEndpoints.cs:126-133`, `OidcCallback.cs:56-58`, `BackchannelLogout.cs:56-58`, `MediaEndpoints.cs:102-117`, `WebsiteEndpoints.cs:247-254`, `IdentityMaintenance.cs:162-168`.
  - `ClientInfo`: `CallerAuthenticator.cs:128-134`, `AuthEndpoints.cs:195-200`, `OidcCallback.cs:92-97`.
  - Receipt cleanup: `Receipts.cs:129-151` (tests only) and `OutboxOperations.cs:179-199` (production).
- **Evidence (verified):** the same "create scope, `RequestContext.Set`, `ISender.Send`" sequence six times; the helpers listed above.
- **Recommendation:** one internal helper per host for "send as this actor", one `ClientInfo` factory, one cookie reader, and one receipt cleanup in the Database project.
- **Effort:** S. **Risk:** low.
- **Status:** Accepted trade-off for the rest. Fixed by B6, PR #26 (merged as `8314ce1`): one `WebSecurity.Client` (was three `ClientInfo` builders), one `WebSecurity.CookieValues` (was two readers), one receipt cleanup (`OutboxOperations.CleanupExpiredReceiptsAsync`). Accepted trade-off: the per-host "send as actor" helper is not added; each remaining copy is three lines and a helper would only wrap Mediator, which the owner ruled out.

### ARC-08: Custom settings reader instead of the configuration system

- **Files:** `src/Vietstar.Database/Settings.cs`, `src/Vietstar.Hosting/HostSettings.cs`, `src/Vietstar.Server/ServerSettings.cs`, `src/Vietstar.Identity/Sessions/IdentityOptions.cs`, `src/Vietstar.Worker/WorkerSettings.cs`.
- **Evidence (verified):** settings are read from environment variables and `*_FILE` paths by hand, modelled on the Rust env parsing. `Microsoft.Extensions.Options.DataAnnotations` is pinned but unused (DEP-01).
- **Impact:** a parallel configuration system with its own validation in five places. Settings code sits in the Database project.
- **Recommendation:** bind options from `IConfiguration` (environment variables plus a small key-per-file provider for `/run/secrets`), validate with `ValidateOnStart`, and keep the production-only rules as validators. The file-only rule for credentials still holds.
- **Effort:** M. **Risk:** medium (start-up validation semantics).
- **Status:** Accepted trade-off (B9 review). The reader is one 58-line `Settings` class in `Vietstar.Database` (modules read their own settings and may not reference a host) plus one typed record per host. It enforces rules the configuration system does not have: `NAME` or `NAME_FILE` but not both, empty or non-UTF-8 secret files refused, messages that name the variable and never the value, and cross-setting production rules. Binding through `IConfiguration`, a key-per-file provider and `IValidateOptions` would move the same rules into more code and change start-up error semantics that `Hosts.Tests` pins. The unused `Options.DataAnnotations` pin was removed by B4.

### ARC-09: Speculative scope kinds

- **Files:** `src/Vietstar.Application/Authorization.cs:36-55`, `src/Vietstar.Identity/Domain/Grants.cs`, `src/Vietstar.Identity/Features/Shared.cs:8-18` (`GlobalScopeOnly`), `apps/web/src/app/features/identity/shared/access.ts:38-87`.
- **Evidence (verified):**
  - The UI offers Branch, Warehouse and Resource scopes with a `repair.work_order` placeholder.
  - It then warns: "Hiện máy chủ chỉ chấp nhận phạm vi toàn hệ thống; các phạm vi khác sẽ bị từ chối." (The server currently accepts only the system-wide scope; other scopes will be rejected.)
- **Impact:** this breaks AGENTS.md: "Never present … unimplemented business operations as working features; future modules stay out of navigation until their backend exists." It also leaves dead domain branches.
- **Recommendation:** remove the selector options and keep `Global` only in the UI. Keep the domain enum only if the repair module is scheduled.
- **Effort:** S. **Risk:** low.
- **Status:** Fixed. Frontend by B8, PR #31 (merged as `d7fecbf`): the access forms send only the system-wide scope, existing grants still show their scope label, and the duplicate `core/identity/scope.ts` is removed. The backend already accepts only `GlobalScopeOnly`; the domain enum stays for stored grants.

### DEP-01: Unused NuGet versions and packages

- **Files:** `Directory.Packages.props`, `tests/Vietstar.Foundation.Tests/Vietstar.Foundation.Tests.csproj:8`.
- **Evidence (verified):**
  - No `PackageReference` uses `Microsoft.AspNetCore.Authentication.JwtBearer`, `Microsoft.AspNetCore.Mvc.Testing`, `Microsoft.Bcl.Cryptography`, `Microsoft.Extensions.Options.DataAnnotations`, `OpenTelemetry.Extensions.Hosting` or `OpenTelemetry.Instrumentation.AspNetCore`. `Microsoft.EntityFrameworkCore` is transitive only.
  - `FsCheck.Xunit.v3` is referenced, but no `.cs` file uses FsCheck.
  - The fitness F9 check reports "0 unused dependencies" because it checks project references, not central versions or code usage.
- **Impact:** the audit list's OpenTelemetry and property-based testing are **not in use**: there is no tracing or metrics export, and no property tests. Unused pins still get advisories and upgrades.
- **Recommendation:** remove the unused versions and FsCheck. Decide separately whether observability is required; if so, add OpenTelemetry deliberately with an exporter.
- **Effort:** S. **Risk:** low.
- **Status:** Fixed by B4, PR #25 (merged as `e740039`): five unreferenced central versions (JwtBearer, Mvc.Testing, Options.DataAnnotations and the two OpenTelemetry packages) and FsCheck are removed, and F9 now fails on a central version that no project references and no lock file pins. Correction: `Microsoft.EntityFrameworkCore` and `Microsoft.Bcl.Cryptography` are not unused; every lock file resolves them as transitive pins (`CentralPackageTransitivePinningEnabled`), the second for an advisory. Both stay.

### DEP-02: Vite+ override and two JavaScript formatters

- **Files:** `package.json` (`overrides.vite: "catalog:"`, catalog `npm:@voidzero-dev/vite-plus-core@8.4.2000`), `bun.lock:109,627,1431`, `vite.config.ts`, `apps/keycloak-theme/.prettierrc.json`.
- **Evidence (verified):**
  - The workspace resolves exactly one `vite`, the vite-plus-core fork, although `@angular/build` 22.3.1 declares `vite 8.3.8`. vite-plus pulls `tsrs 7.1.0-rc.1`.
  - The only use of Vite+ is `vp fmt` (Oxfmt). The Keycloak theme uses Prettier.
  - The `vite.config.ts` comment "Lint settings live in each package's vite.config.ts" is stale.
- **Impact:** the Angular dev server, build and Vitest run on a Vite fork that Angular does not test against, to support a formatter. Two formatter configurations.
- **Recommendation:** pick one formatter for both Angular projects (Prettier is what Angular and Keycloakify expect, or Oxfmt standalone without the Vite override). Remove the override.
- **Effort:** S. **Risk:** medium (formatting churn; verify the build).
- **Status:** Fixed by B9, PR #32 (merged as `7d562af`), owner decision D4 taken as "Oxfmt if demonstrated": standalone `oxfmt` 0.82.0 (the engine `vp fmt` bundled) formats the app, the packages and the Keycloak theme (nested config). Demonstrated on copies first: it formats Angular templates with control flow, a second pass changes nothing, and its output equals `vp fmt` on the app; against Prettier one theme template differs (separate mechanical commit). Vite+, the `vite` override and Prettier are removed; `@angular/build` uses its own Vite 8.3.8 again. `verify:web` (170 tests, bundle budget, SSR 56/56) and `theme:test` pass on it.

### WEB-02: Second primitive set beside NG-ZORRO

- **Files:**
  - Primitive definitions: `apps/web/src/styles/app.css:69-190` (`vs-button*`, `vs-native-select`, `vs-spinner`, `vs-skeleton`, `vs-menu-item`).
  - Staff screens: `apps/web/src/app/features/shell/app-shell.html:31,58,81-95`, `app-shell.ts:202-215` (CDK Dialog drawer), `shared/ui/states.ts:14,97,124`, `features/catalog/products/product-form.ts:71,85`, `features/identity/users/user-access.ts:78,145`.
  - Keycloak theme: `apps/keycloak-theme/src/styles.css` (`vs-btn`).
- **Evidence (verified):** the public site must stay free of NG-ZORRO, which the bundle check enforces, and that justifies the primitives there. Staff screens nevertheless use native selects and CDK menus and drawers while `nz-select`, `nz-dropdown` and `nz-drawer` exist and their Less is already imported. `apps/web/README.md:38-42` claims NG-ZORRO has no equivalent.
- **Impact:** two or three looks for one control, and a growing internal UI kit. AGENTS.md warns against exactly that.
- **Recommendation:** in staff routes, use NG-ZORRO for selects, menus, drawers, spinners and skeletons. Keep `vs-*` primitives only in public pages and shared states that render there.
- **Effort:** M. **Risk:** medium (visual; needs E2E screenshots).
- **Status:** Accepted trade-off for the rest. Fixed by B8, PR #31 (merged as `d7fecbf`): the shell toggle, the user-menu trigger and the dashboard button are `nz-button`. Accepted trade-off, verified in NG-ZORRO 22.2.1's compiled templates: `nz-select`, `nz-menu`/`nz-dropdown` and `nz-drawer` carry no ARIA roles (no combobox or listbox, no menu or menuitem with arrow keys, no dialog or `aria-modal`, and the drawer traps focus before its content exists), so the native select and the CDK menu and drawer stay to meet DESIGN.md's keyboard and WCAG rules; the spinner and skeleton stay because the public pages must not load NG-ZORRO. The README records why. The screenshot review found every icon `nz-button` broken (label wrapped under the icon and out of the button: NG-ZORRO's `inline-block` button with the base layer's block `svg`), the same on main; fixed in the `zorro` layer (`beb9256`). Also fixed: the photo upload panel touching the photo list (`3c0797a`).

### WEB-03: E2E settle waits on selectors the app no longer renders

- **Files:** `apps/web/e2e/a11y.ts:23` (`.animate-pulse, [role="status"] .animate-spin`); `apps/web/src/app/shared/ui/states.ts:14,30` (`vs-spinner`, `vs-skeleton`).
- **Evidence (verified):** the locator matches nothing in the Angular app, so the `toHaveCount(0)` wait passes immediately.
- **Impact:** axe checks and screenshots can run on loading states unless each test waits for content. The migration silently weakened this assertion.
- **Recommendation:** wait for `.vs-spinner, .vs-skeleton, [aria-busy="true"]`, or a test id, to disappear.
- **Effort:** S. **Risk:** low.
- **Status:** Fixed by B3, PR #24 (merged as `f4fc714`): `settle()` waits for `.vs-skeleton` and `vs-loading-state`, and `shared/ui/states.spec.ts` keeps the selector and the markup in step.

### WEB-04: Three form patterns

- **Files:** Signal Forms (`product-form.ts:2`, `user-create-page.ts:2`); `ngModel` with hand validation for submitted forms (`user-access.ts:24-191`, `product-photos.ts:48-78,166-176`, `identity/shared/access.ts:41-191`); `apps/web/README.md:32-37`.
- **Evidence (verified):** the README says Signal Forms are used "for every form that is submitted". `AssignRoleForm` re-writes the `vs-form-field` markup by hand.
- **Recommendation:** move submitted forms to Signal Forms and keep `ngModel` for filter bars only.
- **Effort:** M. **Risk:** medium.
- **Status:** Fixed by B8, PR #31 (merged as `d7fecbf`): every submitted form uses Signal Forms (`@publicApi` in Angular 22.3.3; `signal-forms-zorro.spec.ts` shows `[formField]` driving nz-input, nz-select and nz-checkbox both ways, disabled included); list filters stay single `[ngModel]` bindings. Server errors, Vietnamese messages, `aria-invalid`/`aria-describedby` and the upload's idempotency key are kept; `strictTemplates` stays on. Verified on the candidate stack: `task test:e2e` with axe and screenshots, 39 of 39.

### WEB-05: Session subsystem size

- **Files:** `apps/web/src/app/core/session/*` (574 source and 397 spec lines): `session-activity.ts`, `session-broadcast.ts`, `session-expiry*.ts`, `session-lifetime.ts`, `pending-sign-in.ts`, `auth-flow.ts`.
- **Evidence (verified):**
  - There is a shared activity clock in localStorage, a BroadcastChannel, idle and absolute timers, a per-tab pending sign-in with retry, and a Web Lock so that only one tab goes to Keycloak.
  - The Web Lock was added in `c1b04bf` to stop the session-expiry E2E flow failing about one run in three.
- **Judgement:** the server is authoritative, so an interceptor, a redirect and a POST sign-out would be correct on their own. The rest is multi-tab UX polish. Parity row 14 ("cross-tab session synchronization") is the requirement it serves.
- **Recommendation:** keep what the parity matrix requires, then measure which parts the E2E tests actually exercise. Remove `'signed-in'` and other unused events (WEB-08).
- **Effort:** M. **Risk:** medium.
- **Status:** Accepted trade-off for the rest. Fixed by B8, PR #31 (merged as `d7fecbf`): `session-lifetime.ts` is merged into the expiry watch and sign-out and expiry share one `endLocalSession()`. Accepted trade-off (D6 read as "keep the guarantees"): BroadcastChannel logout, shared activity, the pending sign-in and the Web Lock carry cross-tab logout and expiry and stay. Measured honestly: `core/session` grew from 573 to 714 lines, because loading the current user moved there from the shell and the route guards were added (WEB-06).

### INF-01: Dead Terraform module tested in CI; live modules untested

- **Files:** `infra/terraform/modules/application/*` (`main.tf:16` `RUST_LOG`), `scripts/ci/demo-plan.sh:14-17`, `infra/terraform/modules/{backend,keycloak}`.
- **Evidence (verified):** no environment references `modules/application`, yet CI runs `terraform test` on it. `backend` and `keycloak` have no `tests/secret_files.tftest.hcl`.
- **Recommendation:** delete the module and its test, and port the secret-file test to `backend` and `keycloak`.
- **Effort:** S. **Risk:** low.
- **Status:** Fixed: B4, PR #25 (merged as `e740039`), added secret-file tests for the backend and Keycloak modules and runs every module's tests; B5, PR #33 (merged as `7ef45b8`), deletes `modules/application`.

### INF-02: Proxy test covers a template DEMO does not deploy

- **Files:** `infra/scripts/tests/proxy-chain.tests.ps1:43-48` (`Caddyfile.demo.tftpl`), `infra/terraform/environments/demo/main.tf:180` (`Caddyfile.candidate.tftpl`), `docs/deployment/demo.md:350`.
- **Evidence (verified):** the test renders `Caddyfile.demo.tftpl`; DEMO renders `Caddyfile.candidate.tftpl`.
- **Recommendation:** point the test at the deployed template, delete the unused one, and fix the doc.
- **Effort:** S. **Risk:** low.
- **Status:** Fixed: documentation by B2; B5, PR #33 (merged as `7ef45b8`), deletes `Caddyfile.demo.tftpl`, and `test:proxy` now renders `Caddyfile.candidate.tftpl`, the template DEMO deploys.

### INF-03: Backup and psql helpers in three copies

- **Files:** `infra/scripts/candidate/backup.ps1:31,71`, `infra/scripts/demo/backup.ps1:13,30`, `infra/scripts/local/garage-backup.ps1:5,22`, `infra/scripts/local/postgres.ps1:5`.
- **Evidence (verified):** the F10 duplicate check reports a 15-line clone across the three backup scripts, and there are three `Invoke-Psql`/`Invoke-Pg` helpers.
- **Recommendation:** one `lib/backup.ps1` and one `lib/postgres.ps1`, parameterized by instance.
- **Effort:** M. **Risk:** medium (backup path; run `task test:scripts` and a restore drill).
- **Status:** Fixed by B10, PR #30 (merged as `beb54d0`): `infra/scripts/lib/backup.ps1` and `lib/postgres.ps1` replace 3 Garage inventories, 3 snapshot copies, 3 disposable-Garage restores, 2 disposable-PostgreSQL starts, 3 `pg_dump` copy-outs and 4 psql helpers. Kept: secrets by variable name cleared in `finally`, dumps written in the container and copied with `docker cp` (binary-safe), age sealing, manifests, owner-only files and the DEV/DEMO guards. New `backup-lib.tests.ps1` (11 cases). Scripts without tests: +266/-336.

### CI-01: Repeated image builds and installs

- **Files:** `.github/workflows/dotnet.yml:62`, `web.yml:43`, `keycloak-theme.yml:30`, `web-e2e.yml:39` (`candidate.ps1 build`), `release.yml:125-140`, `ci.yml:142` (supply-chain without NuGet cache).
- **Evidence (verified):**
  - The median successful CI run was 5.1 min over 60 runs before the migration and 9.0 min over 5 runs after (`gh run list`). This is not like for like, because the jobs differ.
  - web-e2e (about 7 min) and dotnet (about 6.7 min) are the critical path.
- **Recommendation:** build each image once per pipeline (buildx with the `gha` cache, as the release does), hand it to web-e2e as an artifact, cache `node_modules` and NuGet across jobs. This also closes REL-01's gap.
- **Effort:** M. **Risk:** low.
- **Status:** Fixed by B10, PR #30 (merged as `beb54d0`): one `images` job builds the three images in parallel from the release's cache and passes them to web-e2e as artifacts; `image-scan` keeps Grype and the SBOM. Builds per full pipeline 6 to 3, per component change 4 to 3. The dotnet job no longer builds an image, so its disk clean-up step is removed. CI wall time not yet measured: GitHub Actions refused to start jobs (account billing) after the first run.

### DOC-01: Stale and contradictory operating documents

- **Files:**
  - Still describe Rust on DEMO: `AGENTS.md:9`, `README.md:117-120`, `docs/architecture/technology-stack.md:4-5`, `docs/deployment/tailscale.md:7`, `docs/deployment/windows-host.md:3-4`, `docs/infrastructure/identity-administration.md:113`, `docs/security/dependency-advisories.md:44`.
  - Describes the removed Rust mailer: `docs/deployment/smtp.md:3-20`.
  - Self-contradictory: `docs/security/secrets-management.md:75-78` against `:115-121`.
- **Evidence (verified):** AGENTS.md says DEMO runs the Rust images until the owner approves the cutover. `cutover.md` records the approval, PR #20 is merged, and `docker ps` shows the .NET stack on DEMO.
- **Impact:** agents follow AGENTS.md literally. This rule now blocks legitimate DEMO work and misleads about what runs.
- **Recommendation:** update AGENTS.md first, then the listed documents.
- **Effort:** S. **Risk:** low.
- **Status:** Fixed by B2: AGENTS.md states that DEMO runs the .NET stack, that DEMO changes need the owner's approval and that the Rust rollback layer stays until decision D1; the seven documents, `smtp.md` and the secrets document are corrected (also `release-images.md` and `postgres-upgrade.md`).

### TST-01: Test gaps against the owner's rules

- **Evidence (verified):**
  - No property-based tests exist (DEP-01).
  - No test stops Keycloak and then signs out (SEC-01).
  - No architecture test asserts that every command writes an audit record (ARC-04).
  - The query cache has one direct test (WEB-01).
  - The test suites are otherwise strong: real PostgreSQL and Keycloak, a database per test, no skips, light mocking. Eighteen parity rows were sampled and every cited test exists and asserts the claimed behaviour.
- **Recommendation:** add the three targeted tests with their fixes. Do not add property-based testing unless a domain rule benefits.
- **Effort:** M. **Risk:** low.
- **Status:** Deferred with justification for property-based tests. B1 and B3 (merged) added the sign-out outage test, the audit-record rule and direct query tests; B6 adds rollback-on-cancel and refresh-revocation audit tests; B7 expected-version tests; B5 (`7ef45b8`) migration-forward tests. Property-based tests are deferred: none were added and FsCheck was removed as unused; the fingerprint encoding is pinned instead by golden outputs from the legacy encoder (`CanonicalJsonTests`).

## P3

### ARC-10: Dead code

- `Money`/`Currency` are used only in tests (`src/Vietstar.SharedKernel/Values.cs:26-58`, `KernelTests.cs:53-58`).
- `SessionMode.Maintenance` is never used (`DatabaseSession.cs:20`).
- `InternalsVisibleTo` names `Vietstar.Database.Tests`, `Vietstar.Hosting.Tests`, `Vietstar.Server.Tests` and `Vietstar.Transport.Grpc.Tests`, none of which exist (`Vietstar.Database.csproj:17`, `Vietstar.Identity.csproj:19`, `Vietstar.Server.csproj:19`).

Verified. **Recommendation:** delete. **Effort:** S.

- **Status:** Fixed by B4, PR #25 (merged as `e740039`): `Money`, `Currency` and their error kinds, `SessionMode.Maintenance` and the four stale `InternalsVisibleTo` entries are removed.

### ARC-11: Swallowed errors

`WebsiteEndpoints.cs:256-259` and `MediaEndpoints.cs:38-41,73-78` turn any exception into a 503 with no log. `WorkerServices.cs:53-56` and `MediaSweep.cs:207-210` log only the exception type. A non-database exception in `OutboxWorker.RunAsync` (`:156-171`) ends the hosted service; the .NET default then stops the host and the container restarts. Verified. **Recommendation:** log with the exception, keep the response codes. **Effort:** S.

- **Status:** Accepted trade-off for the rest. Fixed by B6, PR #26 (merged as `8314ce1`): the 503 paths, housekeeping and the media sweep log the exception. Accepted: an unexpected non-database exception still ends `OutboxWorker`; the host logs it and the container restarts.

### ARC-12: Project fragmentation

- `Vietstar.Hosting` is 2 files and about 90 lines, yet it gives Worker and Admin the ASP.NET Core framework reference.
- `Vietstar.SharedKernel` (367 lines) and `Vietstar.Application` (438 lines) are split along the Rust crate line.
- `Vietstar.Contracts` has no `.cs` file.

Verified (see the `.csproj` references). **Recommendation:** fold Hosting into a shared source file or Database, and merge SharedKernel into Application only if the domain-purity tests still hold. Leave Contracts. **Effort:** M.

- **Status:** Deferred with justification for the rest. Fixed by B9, PR #34 (merged as `9ed27d9`): `Vietstar.Hosting` references `Microsoft.Extensions.Logging.Console` instead of the ASP.NET Core framework, so vietstar-worker and vietstar-admin run on `Microsoft.NETCore.App` alone (checked in their `runtimeconfig.json`). Deferred: folding Hosting into the hosts or merging SharedKernel into Application would move files without removing behaviour; Contracts stays.

### ARC-13: Single-implementation abstractions

`IReceiptCodec<>` has one open-generic implementation, resolved through `IServiceProvider` inside the behavior (`CommandTransactionBehavior.cs:92`). `IRequestContext` has one implementation, and the hosts resolve the concrete type anyway. Verified. **Recommendation:** inline the codec and keep `IRequestContext` only if tests need the seam. **Effort:** S.

- **Status:** Fixed by B6, PR #26 (merged as `8314ce1`): `IReceiptCodec<>` is replaced by `ReceiptJson.Encode/Decode` (same options and bytes). `IRequestContext` stays: the pipeline and handlers depend on it.

### ARC-14: Silent truncation

`src/Vietstar.Identity/Views/IdentityViews.cs:86,117,141` cap lists with `LIMIT 500`, and `SessionStore.cs:76` with `LIMIT 100`, without telling the caller. Verified. **Recommendation:** cursor-page them like users and products, or return a "truncated" flag. **Effort:** S.

- **Status:** Deferred with justification (B6): fixing it needs a contract field or cursor and UI work; the bounds (500 roles, 500 grants or assignments per user, 100 live sessions per user) are far above realistic sizes.

### ARC-15: Process-wide state

- `AdmissionMiddleware.cs:27-28` uses static semaphores. Verified.
- `OidcSessionRefresher.cs:26-27,140` removes entries from `_blockedUntil` only after a successful refresh. Verified.
- `KeycloakAdminClient.cs:191` reads its token outside the lock, so a torn read is possible. Suspected.

**Recommendation:** use instance fields, prune expired entries, and read the token under the lock. **Effort:** S.

- **Status:** Fixed by B6, PR #26 (merged as `8314ce1`): admission limits are per middleware instance (`Abandoned_handlers_count_against_the_limit` checks both), expired refresh blocks are pruned, and the admin token and its expiry are one immutable value.

### ARC-16: Deprecated RPCs kept for wire compatibility

`contracts/proto/vietstar/identity/v1/auth.proto:21-44`: `Login`, `NativeLogin`, `ChangePassword`, `RequestPasswordReset`, `CompletePasswordReset` and `ActivateAccount` answer UNIMPLEMENTED. The React client was removed in `ab04da3`. Verified. **Recommendation:** remove with ARC-03, using `reserved` field and method numbers. **Effort:** S.

- **Status:** Fixed by B5, PR #33 (merged as `7ef45b8`): the six deprecated RPCs and their 12 messages are removed from `auth.proto` (names listed as do-not-reuse; `SESSION_KIND_NATIVE` reserved). Old clients get UNIMPLEMENTED, tested on both transports. The repository does not run `buf breaking`; run by hand it reports exactly these removals. Runtime: on DEMO release `d7fecbf` (deployed 2026-12-16 03:12 UTC by `task demo:deploy`; see `phase-05.7-operational-closure.md`), `Login`, `NativeLogin`, `ChangePassword`, `RequestPasswordReset`, `CompletePasswordReset` and `ActivateAccount` return `grpc-status 12`.

### ARC-17: Stale development origin

`src/Vietstar.Server/Catalog/WebsiteEndpoints.cs:20-56` sets `DevelopmentOrigin = "http://localhost:5173"`, which is Vite; the Angular dev server is on 4200 (`Taskfile.yml` `dev:web`). It also parses the origin by hand instead of with `Uri`. Verified. **Effort:** S.

- **Status:** Fixed by B4, PR #25 (merged as `e740039`): the development defaults name the Angular dev server (`http://localhost:4200`) for both the public origin and the trusted origins; the trusted-origin default was also stale, so `ng serve` requests were refused. The hand-written origin parser stays: `Uri` normalizes and accepts inputs the current tests refuse, for no gain.

### SEC-05: Client-chosen correlation ID in audit

`src/Vietstar.Transport.Grpc/CallerAuthenticator.cs:186-189` takes `x-correlation-id` from the client and writes it into audit records. It is length- and format-checked, but an attacker can choose it. Verified. **Recommendation:** accept it only from trusted proxies, or store it separately from the server-generated ID. **Effort:** S.

- **Status:** Fixed by B6, PR #26 (merged as `8314ce1`): `x-correlation-id` is accepted only when a trusted proxy is the direct peer; otherwise the server generates it. No client or proxy sends it today.

### SEC-06: Custom Data Protection key wrapping

`src/Vietstar.Server/Identity/DataProtectionSetup.cs:48-110` implements `IXmlEncryptor` with AES-256-GCM, keyed by `VIETSTAR_DATA_PROTECTION_KEY`. The decryptor always uses the current key and binds no associated data, so rotating the wrapping key would make the stored key ring unreadable. The rotation gap is suspected, not reproduced. This is custom cryptography where the framework offers certificate-based `ProtectKeysWithCertificate` and `UnprotectKeysWithAnyCertificate`. **Recommendation:** document a rotation procedure or move to certificate wrapping. Have it reviewed as part of the security review. **Effort:** M. **Risk:** medium.

- **Status:** Accepted trade-off, documented; not reproduced as a defect. Reading `DataProtectionSetup.cs` confirms the decryptor uses only the current wrapping key, so rotating `VIETSTAR_DATA_PROTECTION_KEY` makes the stored key ring unreadable and signs everyone out; `docs/security/secrets-management.md` already says to schedule that rotation for this reason. Blocked by owner decision: moving to certificate wrapping (`ProtectKeysWithCertificate`, `UnprotectKeysWithAnyCertificate`) needs a new secret type and a rotation runbook. Keep it in the security review.

### WEB-06: No route guards

`apps/web/src/app/staff.routes.ts:16-38` and `features/shell/app-shell.ts:110-165,141-145`. `AppShell` waits for `GetCurrentUser` and swaps the outlet for a permission-denied state, a port of React's `require-permission.tsx`. Verified. The server authorizes everything, so this is a structure issue, not a security one. **Recommendation:** use `canMatch` guards reading the cached current user. **Effort:** M.

- **Status:** Fixed by B8, PR #31 (merged as `d7fecbf`): `requireSession` (`canMatch` on the shell) loads the user before any staff code and redirects to `/login?redirect=` (same-origin, query and fragment kept); `requirePermission` per page shows the 403 state at the same address; a permission change reruns the guards, so revocation shows at once. The server still authorizes every call. Tests cover the guards, retry and sign-out. The e2e run found one regression in the first version (a reload with unchanged permissions re-navigated and cancelled the role editor's move to the new role); fixed in `6443d02` with a test that fails on the earlier code. Verified on the candidate stack: `task test:e2e` with axe and screenshots, 39 of 39.

### WEB-07: Styling rule breaks and unused styles

- Tailwind `!` modifiers produce `!important` in `app-shell.html:31,128,155`, `dashboard-page.ts:68` and `site-layout.ts:70`.
- `apps/web/src/styles/zorro.less:15-40` imports styles for about 14 NG-ZORRO components that are never used.
- `core/ui-config/zorro.ts:54` configures a modal that is never used.

Verified. **Effort:** S.

- **Status:** Fixed by B4, PR #25 (merged as `e740039`): 14 unused NG-ZORRO stylesheets and the modal configuration are removed (global CSS 389 KB to 249 KB, no remaining rule changed). All nine `!` modifiers (the seven listed here and two on the product page) are replaced by `aria-[current=page]:` variants, utility order and a wrapper; the built CSS has no authored `!important` left.

### WEB-08: Dead code and small duplications

- `withDeadline` has no callers (`core/api/transport.ts:116-123`).
- The `'signed-in'` event is never sent or handled (`session-broadcast.ts:3,12-14`).
- `invalidateServices` is a pass-through wrapper (`query.ts:300-302`).
- `initials()` is written three times (`app-shell.ts:53`, `users-page.ts:170`, `dashboard-page.ts:94-102`).
- Effects only copy one signal into another (`app-shell.ts:162-165`, `product-photos.ts:196-203`, `cursor-pages.ts:71-79`).
- User state is held twice, by `AppShell` and `CurrentUser`.

Verified. **Effort:** S.

- **Status:** Accepted trade-off for the rest. Fixed: B4 (merged) removed `withDeadline`, the `'signed-in'` event and the `invalidateServices` wrapper and kept one `initials()`; B8, PR #31 (merged as `d7fecbf`), removes the duplicate user state, the remaining `initials()` copies and the effect that copied the photo caption. Accepted: the other signal-copying effects stay.

### WEB-09: Import cycle broken at runtime

`core/api/transport.ts:2` and `browser-transport.ts:3,19-22` import `core/session`, while `session-expiry.ts:3-4` imports `core/api` back. `injector.get` breaks the cycle at runtime, and the F7 fitness check reports 0 cycles. Verified (static imports). **Recommendation:** move the expiry callback behind an injection token owned by `core/api`. **Effort:** S.

- **Status:** Fixed by B8, PR #31 (merged as `d7fecbf`): `core/api` reaches the session code through a `SESSION_HOOKS` injection token and no longer imports `core/session`; the import check reports 0 cycles.

### WEB-10: SSR page cache

`apps/web/src/page-cache.ts` (135 lines), `apps/web/src/server.ts:75-124` and `src/Vietstar.Server/Catalog/WebsiteEndpoints.cs:182-203` (`/internal/catalog-revision`). The owner asked for it, and `docs/plans/phase-05.6-benchmarks.md` measured it (public pages from 31.6/s to 567/s), so it is a necessary, justified extra moving part. Recorded so later work keeps the revision endpoint internal. **No action.**

- **Status:** Accepted trade-off (unchanged): the SSR page cache was requested and is justified by measurement (public pages from 31.6/s to 567/s, `phase-05.6-benchmarks.md`). The revision endpoint stays internal.

### INF-04: Image-pin check gaps

`scripts/fitness/images.ts:13,25-33` ignores `.cs` test harnesses (`Garage.cs:19`, `KeycloakServer.cs:18`) and does not require digests. `infra/config/images.json:2-5` pins postgres, garage, mailpit and caddy by tag only. Verified. **Effort:** S.

- **Status:** Fixed by B10, PR #30 (merged as `beb54d0`): postgres, garage, mailpit and caddy are pinned by tag and digest; the pin check requires a digest, scans `.cs` and `.mjs`, and treats Dockerfile `ARG *_IMAGE` defaults as pins. A digest-only PostgreSQL image is named `postgres:<PG_VERSION>@<digest>` for the DEMO upgrade script (tested). The next DEMO apply replaces the four `docker_image` resources (same content); owner to read that plan.

### INF-05: Workstation hygiene

Verified with `du`, `git worktree list` and `docker ps -a`:
- the 37 GB Rust `target/` (the owner's uncommitted `.gitignore` change covers it);
- untracked `crates/`, `deploy/`, `migrations/`, `packages/ui/` (only `node_modules`), and empty `tests/e2e` and `tests/integration`;
- 15 worktrees, all for merged branches except `fix/release-nuget-cache`;
- branch `phase-05.5-attempt1`, unmerged and 5 commits ahead;
- three full stacks running (DEMO, DEMO verify, candidate);
- leftover test containers `vietstar-migration-pg`, `-pg18` and `-keycloak`;
- about 20 stale local image tags.

**Recommendation:** clean up with the owner's approval. Nothing here may be deleted without it. **Effort:** S.

- **Status:** Deferred with justification for the rest. Cleaned with the owner's approval (2026-12-16, and Phase 05.7, which asked for a classified clean-up): this remediation's own 16 worktrees and 15 merged branches, its test container `vietstar-b6-test-pg`, 6 unused candidate images, 21.44 GB of Docker build cache, 22 superseded local image tags of this project (0.56 GB once shared layers are counted) and the empty untracked `crates/`, `deploy/`, `migrations/`, `tests/e2e` and `tests/integration`. Kept, because they are not established as this remediation's or are still in use: the 37 GB `target/` (besides Cargo output it holds `ci-tree`, `exp`, `gate` and `phase-gate.log`; it is ignored since `3baf383`), 14 worktrees of other Claude Code sessions (all clean and contained in `main`; the app holds 10 of them for their sessions and reclaims them after inactivity), the unmerged branch `phase-05.5-attempt1`, the `vietstar-migration-*` containers, 8 anonymous volumes of unknown origin, another project's `merge-pr-957-*` stack, the DEMO verify instance and the `local-98d11f9f59bd` images (the release DEMO ran before Phase 05.7). The owner decides on those.

### CI-02: Taskfile and CI drift

- `Taskfile.yml:188-191` (`verify:infra`) does not validate the `candidate` root that CI validates (`ci.yml:208`).
- `apps/web/package.json:19` `test:e2e:public` is not run by any task or job.
- The `contracts` and `web` CI jobs inline the commands of `verify:contracts` and `verify:web`.
- `scripts/ci/rules.ts:4` cites a missing `rules.test.ts`.

Verified. **Effort:** S.

- **Status:** Deferred with justification for the rest. Fixed by B4, PR #25 (merged as `e740039`): `verify:infra` validates the `candidate` root and runs the module tests, and `rules.ts` cites the test that checks job ids (`workflow.test.ts`). `test:e2e:public` stays: it is the documented local entry point (`apps/web/README.md`). Deferred: the contracts and web jobs still inline their commands; moving them behind tasks changes no behaviour, and the owner asked for no further refactoring cycle.

### TST-02: Flaky test masked by retries

`ProvisioningTests.Recovery_with_a_temporary_password_from_stdin_requires_a_new_password_at_keycloak` is recorded as flaky (`docs/plans/phase-05.6-migration-progress.md`, Open findings). Playwright `retries: process.env.CI ? 1 : 0` (`apps/web/e2e/playwright.config.ts:25`) can hide E2E flakes. The parity matrix cites `W/core/query.spec.ts` (the real path is `core/query/query.spec.ts`). Verified. **Effort:** S.

- **Status:** Accepted trade-off. parity-matrix path fixed by B2; in B3 the full Identity suite ran 15 times with no retries (86 of 86 each time). Two other intermittent failures were found and fixed during this remediation: a bare "eyJ" token assertion (PR #28, `03872c4`) and a test-port race (PR #30, `3ddfbed`). The Playwright CI retry stays.

### DOC-02: Stale migration records

The "Pending / next action" section of `docs/plans/phase-05.6-migration-progress.md` lists legacy removal, AGENTS.md and Angular E2E in CI, all done. `docs/plans/phase-05.6-parity-matrix.md` §6 describes the React E2E job against Rust. Verified. **Effort:** S.

- **Status:** Fixed by B2: the progress log is marked historical with its real status; the parity matrix's CI note is corrected.

### UX-01: Small design-contract breaks

- `apps/web/src/app/features/shell/dashboard-page.ts:19` uses an exclamation mark ("Xin chào, …!"), which DESIGN.md forbids.
- `roles-page.ts:108-112` filters roles in the browser.
- `apps/keycloak-theme/src/login/shared/password-input.component.ts:26` adds `maxlength="1024"`. That is a behaviour change, however small, in a theme that should change presentation only.

Verified. **Effort:** S.

- **Status:** Deferred with justification for the rest. Fixed by B4, PR #25 (merged as `e740039`): the greeting's exclamation mark and the theme's `maxlength` are removed. Deferred: filtering roles on the server needs a contract field (same work as ARC-14); the role list is small and loaded whole.

