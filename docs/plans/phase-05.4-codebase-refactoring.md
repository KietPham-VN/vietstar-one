# Phase 05.4 — Codebase Refactoring & Architecture Fitness (plan for owner review)

Status: **audit complete, plan proposed, no structural change made.** This
document was prepared after Phase 05.3 closed with CI green (CI run
[49016433935](https://github.com/KietPham-VN/vietstar-one/actions/runs/49016433935)
and release run
[49016937703](https://github.com/KietPham-VN/vietstar-one/actions/runs/49016937703)
on `0909cc8`). Implementation starts only after the owner approves the
batches below. Phase 06 is not started.

Method: read-only inspection of the whole repository with tokei 15.0,
ast-grep, ripgrep, `cargo metadata`, Clippy's complexity lints in advisory
mode (`cognitive_complexity`, `too_many_lines`, `too_many_arguments` with a
scratch `clippy.toml`), oxlint's `complexity`, `max-lines-per-function`,
`max-depth` and `max-params` rules with a scratch config, an import-cycle
scan, a normalized-window duplicate scan, and three focused read-only reviews
(Rust backend, frontend, infrastructure and tests) consolidated here. Every
problem below names its evidence; claims the reviewers made were spot-checked
before inclusion. "Lines" means code lines as tokei counts them (no blanks or
comments) unless "raw" is stated.

---

## 1. Executive summary

Vietstar One is **not** in bad shape. The architecture the ADRs describe is
the architecture in the code: domain types have no SQLx, Tonic, Axum or
object-storage dependencies; transport handlers are thin and leave
authorization to the modules; the internal crate graph is acyclic; the
frontend has no import cycles, no broad contexts and no feature logic in
`packages/ui`; Terraform modules are shared correctly between DEV and DEMO.

The problems are the ones that grow with every new ERP module:

1. **Plumbing copied per module.** The command pipeline (authorize, replay an
   idempotent receipt, handle, record events, commit) exists twice, almost
   line for line (`identity/src/lib.rs:178-322`, `catalog/src/lib.rs:139-243`),
   plus seven hand-rolled transactions. SQL error mapping is copied and
   already inconsistent between modules. A third module would copy both again.
2. **A handful of files hold several sub-domains each.** `identity/src/admin.rs`
   (1 202 lines: users, roles, assignments, grants), `catalog/src/commands.rs`
   (951: products, images, uploads, site contact), `identity/src/auth.rs`
   (753, with a 120-line `login`), `transport-grpc/src/identity_services.rs`
   (796), `apps/web/src/pages/admin/user-detail-page.tsx` (772, ten components
   calling six services), and the two operator scripts `demo.ps1` (1 076) and
   `local.ps1` (984), which share about 19 helpers by copy, some with the same
   name and different behaviour.
3. **Composition roots that every module edits**: `apps/server/src/main.rs`,
   `transport-grpc/src/lib.rs::serve_with` (131 lines), the worker's
   `clean_up` (cognitive complexity 61), the frontend router, navigation,
   command palette and dashboard (the same route facts in four places).
4. **Integration-test harnesses copied across three crates** (admin bootstrap,
   test mailbox, sign-in, staff user), inside test files of 1 854 and 1 156
   lines.

The plan is twelve small, behaviour-preserving batches (section 10), each
independently verifiable by the existing test suites, plus lightweight fitness
checks that ratchet (section 16). No public contract, schema, migration,
authorization rule, session semantic, URL or infrastructure resource changes.
Eighteen defects and risks found during the audit are listed separately
(section 5.4); they are **not** mixed into the refactoring.

Estimated scope: about 60–80 focused commits over the twelve batches, moving
roughly 9 000 lines and deleting an estimated 1 200–1 800 duplicated lines.
The largest risk is in batches that touch authentication timing, idempotency
receipts and the untested Windows branch of the operator scripts; each has a
named safety net.

---

## 2. Current architecture map

### 2.1 Rust workspace (from `cargo metadata`)

| Crate | Owns | Internal dependencies | External deps |
|---|---|---|---|
| `shared-kernel` | IDs, versions, money, `ExecutionContext`, event metadata | — | 5 |
| `observability` | `command_span` (33 lines) | shared-kernel | 1 |
| `application` | `Command`/`CommandHandler`/`Query`, `ApplicationError`, `PendingEvents`, cursors | shared-kernel, observability | 5 |
| `database` | `MIGRATOR`, `transaction()`, `require_updated`, `append_audit` | — | 5 |
| `idempotency` | receipt acquire/complete/cleanup | application | 5 |
| `outbox` | enqueue, worker, delivery guard, operator recovery, retention | application, database | 8 |
| `identity` | users, roles, grants, sessions, throttle, mail, policy, the permission catalog for all modules | application, database, idempotency, shared-kernel | 15 |
| `catalog` | products, images, media store, sweep, site contact | application, database, idempotency, **identity** (authorization API only), outbox, shared-kernel | 13 |
| `transport-grpc` | generated protobuf, all gRPC services, cookie/CSRF/bearer `Authenticator` | application, catalog, identity, shared-kernel | 16 |
| `apps/server` | composition, Axum media route, SEO website | application, catalog, identity, shared-kernel, transport-grpc | 14 |
| `apps/worker` | outbox loop and periodic cleanup | idempotency, identity, outbox | 5 |
| `apps/admin` | migrate, permission sync, bootstrap and recover administrator | database, identity, shared-kernel | 4 |
| `foundation-tests` | foundation integration tests | application, database, idempotency, outbox, shared-kernel | 5 |

```
apps/server ──► transport-grpc ──► catalog ──► identity ──► idempotency ──► application ──► shared-kernel
     │                │               │            │                             ▲   └──► observability
     └────────────────┴───────────────┴────────────┴──► database                  │
apps/worker ──► outbox ──► database, application                                  │
apps/admin  ──► identity, database ───────────────────────────────────────────────┘
```

- No cycles. Catalog imports only `identity::{domain::Permission, ResourceScopes, policy::{require, Lock}}`
  (`catalog/src/lib.rs:82-85`, `commands.rs:16`, `queries.rs:15`) and never reads `identity_*` tables.
- `transport-grpc` reaches `identity::session::authenticate` and `secret::SecretToken`
  (`web_security.rs:27-31`): acceptable, it is the session adapter.
- No `[workspace.dependencies]`: versions are repeated per crate with drift (tokio `"1"` vs `"1.54.2"`,
  different sqlx feature sets).
- Public surface: identity has 167 `pub` items and 54 `pub(crate)`; catalog 82 and 22. Both re-export
  whole modules with globs (`identity/src/lib.rs:17-20`, `catalog/src/lib.rs:66-69`).

### 2.2 Frontend

- `main.tsx` → `create-app.ts` (QueryClient, Connect transport with CSRF and session-expiry
  interceptors, router) → `app-root.tsx` (error boundary, i18n, `ThemeProvider`, providers, lazy
  `Toaster`).
- Code-based routes in `router.tsx`, every page through `lazyRouteComponent`, staff routes wrapped in
  `gated()` → `RequirePermission` (UX only; the server enforces).
- Entry chunk: `require-permission`, `states`, `current-user-context`, `lib/permissions`,
  `route-error`, `search-params`, `not-found-page`, `site-layout`, `i18n/vi.ts`. `check-bundle.ts`
  keeps the authenticated shell, Radix DropdownMenu, TanStack Form/Table and sonner out of it
  (budget 212 000 B gzip; current 193 241 B).
- Folders are organised by technical layer (`pages/`, `components/`, `lib/`) with feature code mixed
  into `components/` (`identity-labels.tsx`, `scope-fields.tsx`, `components/catalog/*`) and `lib/`
  (`catalog.ts`, `catalog-cache.ts`, `product-form-values.ts`, `permission-catalog.ts`, `labels.ts`,
  `scope.ts`, `user-agent.ts`). `pages/public` already keeps helpers next to pages — the precedent to
  follow.
- 101 modules, **0 import cycles**; most imported: `ui/lib/cn.ts` (17), `components/states.tsx` (17),
  `lib/catalog.ts` (12), `lib/permissions.ts` (11).
- State: only the TanStack Query cache and a narrow, memoised `CurrentUserContext`.

### 2.3 Infrastructure and tooling

- Terraform roots: `environments/local` (DEV, state in the git-ignored repo directory),
  `environments/demo` (state outside the repo, one workspace per instance), `tailnet` and
  `cloudflare-tunnel` (disabled). Modules `network`, `postgres`, `garage`, `mailpit`, `caddy` are
  shared; `application` and `cloudflared` are DEMO-only (DEV runs the server natively — correct).
- Scripts: `demo.ps1` (1 243 raw lines, 75 functions, `switch` dispatch), `local.ps1` (1 110 raw,
  47 functions, dispatch inside an operation lock), `backup-crypt.ps1`, `garage.ps1`,
  `app-database.ps1`, `mailpit-smoke.ps1`.
- Taskfile: 30 root tasks plus four one-line-delegating includes (`infra`, `db`, `grpc`, `demo`).
- CI: five required jobs (rust, contracts-and-web, web-e2e, infrastructure, supply-chain), 4.75 min
  warm wall clock after the 05.3 optimization; release workflow builds, scans, attests and publishes.

---

## 3. Codebase size and complexity baseline (2026-12-13, `0909cc8`)

### 3.1 Size by category (tracked files)

| Category | Files | Code lines | Treated as |
|---|---|---|---|
| Authored source and configuration | 246 | 30 893 | subject of this audit |
| Tests (Rust `tests/`, foundation-tests, vitest, Playwright) | 35 | 7 282 | audited for structure, not size |
| Inline Rust `#[cfg(test)]` modules inside authored files | 25 files | 1 877 raw | counted in authored above; reported separately |
| Localization dictionaries (`i18n/vi.ts`, `en.ts`) | 2 | 1 255 | data |
| Generated protobuf clients (`packages/api-client/src/gen`) | 12 | 1 146 | generated; Rust protobuf code is generated at build time and not tracked |
| SQL migrations | 11 | 365 | immutable once applied |
| Lockfiles, data, docs | 36 | — | excluded |

Authored code by language: Rust 15 663 (55 files), TSX 7 492 (67), PowerShell 2 427 (6), HCL 1 553
(29), TypeScript 1 302 (38), YAML 910 (9), Protobuf 634 (12), TOML 331, CSS 259, Dockerfile 80.

### 3.2 Functions and blocks

| Measure | Count | Threshold | Over |
|---|---|---|---|
| Rust functions (authored, ast-grep) | 725 | 60 lines | 30 (1 over 150) |
| Rust functions in tests | 162 | 60 lines | 26 (4 over 150; acceptable for scenario tests) |
| Rust `impl` blocks | 145 | 150 lines | 8 |
| Rust cognitive complexity (Clippy) | — | 25 (Clippy default) | 7 |
| Rust functions with more than 5 parameters (Clippy, threshold 5) | — | 7 (default) | 0 over the default; 12 at 6–7 |
| TS/TSX functions and components | 893 | 150 lines | 4 |
| TS cyclomatic complexity (oxlint) | — | 15 | 5 |
| TS parameters (oxlint) | — | 4 | 2 |
| Import cycles (frontend) | — | 0 | 0 |
| Large constructors | — | 50 lines | 1: `Worker::new` (`outbox/src/worker.rs:118-171`, validation inline) |
| Dead code | — | — | Rust: none reported (the compiler denies unused private items under `-D warnings`), but one unused public type (`UserStatus`, D18); TypeScript: 13 exports unused or used only in their own file (F8) |
| Internal crate cycles | — | 0 | 0 |

Largest Rust functions (lines, approximate cyclomatic complexity from decision points, Clippy cognitive
complexity where it exceeds 15):

| Lines | cc~ | Cognitive | Location |
|---|---|---|---|
| 156 | 21 | 20 | `apps/server/src/website/render.rs:392` `product` |
| 131 | 15 | — | `crates/transport-grpc/src/lib.rs:100` `serve_with` |
| 120 | 30 | 17 | `crates/modules/identity/src/auth.rs:126` `login` |
| 118 | 16 | — | `crates/modules/identity/src/maintenance.rs:44` `sync_permissions` |
| 101 | 27 | — | `apps/server/src/main.rs:24` `main` |
| 99 | 8 | — | `apps/server/src/website/render.rs:144` `head` |
| 96 | 25 | 33 | `apps/server/src/identity_config.rs:201` `identity` |
| 96 | 21 | 20 | `crates/modules/catalog/src/commands.rs:191` `upload_image` |
| 95 | 34 | — | `apps/admin/src/main.rs:119` `run` |
| 89 | 15 | — | `crates/modules/identity/src/auth.rs:426` `redeem` |
| 87 | 28 | — | `apps/worker/src/main.rs:52` `main` |
| 79 | 19 | 26 | `apps/server/src/identity_config.rs:119` `web_security` |
| 79 | 8 | — | `crates/outbox/src/store.rs:342` `reap_exhausted` |
| 78 | 24 | **61** | `apps/worker/src/main.rs:203` `clean_up` |
| 78 | 21 | — | `crates/modules/identity/src/maintenance.rs:218` `bootstrap_admin` |
| 78 | 15 | 31 | `crates/modules/catalog/src/maintenance.rs:83` `sweep_locked` |
| 75 | 6 | — | `crates/modules/identity/src/policy.rs:179` `effective_grants` |
| 71 | 18 | 24 | `crates/outbox/src/worker.rs:197` `run_once` |
| 67 | 20 | 38 | `crates/outbox/src/worker.rs:306` `process` |
| — | — | 31 | `crates/outbox/src/worker.rs:270` |
| — | — | 29 | `apps/worker/src/main.rs:140` |

Largest `impl` blocks: `impl Identity` in `auth.rs:122` (394 lines), `impl Catalog` in
`commands.rs:133` (316), `impl Worker<C>` in `outbox/worker.rs:116` (308), `impl Catalog` in
`queries.rs:118` (237), `impl ProductService` in `catalog_services.rs:324` (236), `impl AuthService`
in `identity_services.rs:181` (197), `impl Authenticator` in `web_security.rs:327` (183).

Largest React components: `ProductForm` (`components/catalog/product-form.tsx:21`, 296 lines,
cyclomatic ~62 by decision count), `RoleForm` (`role-editor-page.tsx:85`, 229 lines, oxlint complexity
25), `ProductEditor` (`product-edit-page.tsx:33`, 164 lines, complexity 30), `ContactForm`
(`site-contact-page.tsx:39`, 153), `SessionsPage` (149), `CommandPalette` (`packages/ui`, 138),
`LoginPage` (133), `ProductsTable` (126, complexity 20), `ProductPhotos` (122), `UserCreatePage` (119),
`UserHeader` (115), `PermissionMatrix` (111, nesting depth 8).

Nesting: the deepest Rust bodies reach brace depth 7 (`outbox/worker.rs:116`,
`apps/worker/src/main.rs:203`); the deepest TSX is `PermissionMatrix` (depth 8).

Change frequency: only 53 commits exist, made per phase, so churn is a weak signal. The files changed
most are the composition roots (`ci.yml` 12, `Taskfile.yml` 10, `apps/server/src/main.rs` 8,
`transport-grpc/src/lib.rs` 7) — the places every new module touches, which supports batch 6.

### 3.3 Duplication scan (8-line normalized windows; generated code excluded)

| Area | Clone groups | Notable |
|---|---|---|
| Rust | 23 | command pipeline `catalog/src/lib.rs:163` = `identity/src/lib.rs:203` (26 lines); product `touch`/lock sequence 5× in `catalog/src/commands.rs` (557, 748, 811, 880, 956); `shutdown_signal` in server and worker; test arrange blocks |
| TS/TSX | 27 | filter forms (`products-list-page.tsx:230` = `site/products-page.tsx:135`), assign-role vs grant-permission forms (`user-detail-page.tsx:487` = `:652`), confirm dialogs, column headers; vi/en dictionaries (557 lines, by design) |
| PowerShell | 4 by text, ~19 helpers by AST | Garage snapshot copy (`demo.ps1:826` = `local.ps1:791`), owner-only ACL code in three files |

---

## 4. Largest 30 authored files

| # | File | Code | Raw | Verdict |
|---|---|---|---|---|
| 1 | `crates/modules/identity/src/admin.rs` | 1 202 | 1 327 | **Split** by sub-domain (R3) |
| 2 | `infra/scripts/demo.ps1` | 1 076 | 1 243 | **Extract shared helpers**; dispatch stays (I1) |
| 3 | `infra/scripts/local.ps1` | 984 | 1 110 | **Extract shared helpers** (I1) |
| 4 | `crates/modules/catalog/src/commands.rs` | 951 | 1 055 | **Split** by aggregate (R5) |
| 5 | `apps/server/src/website/render.rs` | 852 | 923 | **Split** (214 raw lines are tests) (R11) |
| 6 | `crates/transport-grpc/src/identity_services.rs` | 796 | 852 | **Split** per service (R8) |
| 7 | `apps/web/src/pages/admin/user-detail-page.tsx` | 772 | 812 | **Split** into a feature folder (F1) |
| 8 | `crates/modules/identity/src/auth.rs` | 753 | 850 | **Split**, keeping throttle order (R4) |
| 9 | `crates/transport-grpc/src/web_security.rs` | 672 | 778 | **Split** marker / cookies / authenticator (R8); 205 raw lines are tests |
| 10 | `crates/modules/identity/src/queries.rs` | 610 | 694 | Optional split; consistent today (R3) |
| 11 | `crates/outbox/src/store.rs` | 571 | 660 | **Split** by responsibility; SQL untouched (R10) |
| 12 | `crates/transport-grpc/src/catalog_services.rs` | 542 | 590 | **Split** per service (R8) |
| 13 | `apps/server/src/website/mod.rs` | 535 | 609 | Shrinks with R7/R11; 151 raw lines are tests |
| 14 | `crates/modules/identity/src/password.rs` | 426 | 497 | **Keep** (exception E3) |
| 15 | `crates/outbox/src/worker.rs` | 421 | 470 | Extract pure decision function (R10) |
| 16 | `apps/web/src/pages/admin/role-editor-page.tsx` | 417 | 441 | **Split** (F3) |
| 17 | `crates/modules/identity/src/maintenance.rs` | 411 | 456 | Pipeline only (R1); keep `sync_permissions` linear (E4) |
| 18 | `crates/modules/identity/src/policy.rs` | 407 | 463 | **Keep** (E2); narrow visibility (R6) |
| 19 | `crates/modules/identity/src/domain.rs` | 390 | 458 | Move permission catalog to `domain/permissions.rs` (R6) |
| 20 | `apps/server/src/identity_config.rs` | 374 | 429 | **Split** general config and pool out (R9) |
| 21 | `crates/modules/identity/src/lib.rs` | 354 | 417 | Shrinks with R1 and R6 |
| 22 | `.github/workflows/ci.yml` | 344 | 372 | **Keep** (E8) |
| 23 | `crates/modules/catalog/src/domain.rs` | 336 | 383 | Gains `Transition` (R5); fine |
| 24 | `apps/worker/src/main.rs` | 322 | 354 | One function per cleanup job (R10) |
| 25 | `apps/web/src/components/catalog/product-form.tsx` | 310 | 320 | Extract validators and specifications field only (F4) |
| 26 | `crates/modules/catalog/src/queries.rs` | 308 | 354 | Fine; snapshot defect D9 |
| 27 | `apps/web/src/components/app-shell.tsx` | 307 | 334 | **Split** shell concerns (F6) |
| 28 | `crates/modules/catalog/src/media.rs` | 304 | 367 | **Keep**; 104 raw lines are tests |
| 29 | `apps/web/src/pages/catalog/products-list-page.tsx` | 300 | 308 | Shrinks with shared pagination and filters (F2) |
| 30 | `crates/modules/catalog/src/lib.rs` | 293 | — | Shrinks with R1 |

Largest test files (structure findings in section 8): `identity/tests/postgres.rs` 1 854 code / 2 003
raw, `catalog/tests/postgres.rs` 1 156 / 1 254, `foundation-tests/tests/foundation.rs` 1 069 / 1 147,
`foundation-tests/tests/support/mod.rs` 485, `transport-grpc/tests/catalog.rs` 417,
`transport-grpc/tests/identity.rs` 412.

---

## 5. Confirmed architectural problems

Each item: problem · evidence · affected files · target · benefit · risks · tests. IDs: R = Rust,
F = frontend, I = infrastructure, T = tests.

### 5.1 Rust backend

**R1. The command pipeline and transaction boilerplate are copied per module** (highest value)
- Evidence: `identity/src/lib.rs:178-322` (`execute`, `execute_idempotent`, `run`, `Receipt`, `begin`,
  `settle`) ≈ `catalog/src/lib.rs:139-243` (duplicate scan: 26 identical normalized lines). Seven more
  hand-rolled `begin … settle` blocks: `identity/src/auth.rs:179, 364, 454`,
  `identity/src/maintenance.rs:49, 240, 322`. `vietstar_database::transaction` and `require_updated`
  (`database/src/lib.rs:20-63`) are used only by foundation-tests although
  `docs/infrastructure/application-development.md` prescribes them. Audit-record construction exists
  three times (`identity/src/lib.rs:358-382`, `catalog/src/lib.rs:295-318`, `outbox/src/store.rs:186-210`).
- Target: `crates/database/src/{audit.rs, command.rs}` holding `audit(tx, ctx, …)`,
  `Receipt::idempotent::<C>(…)`, and one `run_command(pool, ctx, cmd, receipt, on_events)` where the
  module supplies `on_events` (identity: reject events, deliver mail after commit; catalog:
  `vietstar_outbox::enqueue`). If adding `application` and `idempotency` as dependencies of
  `database` is unwanted, `idempotency` is the alternative home. No new crate.
- Benefit: one audited path for authorize → replay → handle → events → receipt → commit; about
  100 lines not copied into each future module.
- Risks: keep the module semantics (a failed rollback is logged and the original error returned;
  `database::transaction` currently returns the rollback error); log messages change; every idempotent
  path is touched.
- Tests: foundation `command_rollback_replay_and_projection`; identity
  `idempotent_replay_revalidates_authorization`; catalog `versions_slugs_and_idempotency_are_enforced`,
  `uploads_consume_their_intent_and_rejected_uploads_store_nothing`; transport-grpc identity and
  catalog suites; Playwright.

**R2. SQL error mapping is repeated and inconsistent**
- Evidence: two `database()` mappers — `catalog/src/lib.rs:248-261` maps SQLSTATE 23505 to `Conflict`,
  `identity/src/policy.rs:360-372` does not; identity compensates with the same `is_unique_violation`
  closure eight times (`admin.rs:440, 524, 736, 860, 1041, 1241`, twice in `maintenance.rs`); SQLSTATE
  extraction repeated in `catalog/src/commands.rs:395, 406`, `apps/worker/src/main.rs`,
  `outbox/src/worker.rs:283, 325`.
- Target: `database/src/error.rs` with `sqlstate(&sqlx::Error)` and an explicit
  `application_error(err, on_unique: Conflict | Infrastructure)`; each module keeps today's policy.
- Benefit: no silent divergence for the next module. Risk: low if behaviour is kept. Tests: the
  conflict and uniqueness assertions in both PostgreSQL suites.

**R3. `identity/src/admin.rs` holds four sub-domains**
- Evidence: one file for users, roles, assignments and grants: the facade (`admin.rs:220-400`) and
  their handlers (`:402-1327` raw); six facade methods over the argument threshold (`:249, 291, 316,
  348, 375, 1138`); it imports `auth::{consume_tokens, issue_token}` (`admin.rs:12`), as does
  `maintenance.rs:6`, coupling token logic across slices.
- Target (vertical slices, facade method next to its handler):
  ```
  identity/src/admin/mod.rs          command! macro use, actor, require*, require_dominates,
                                     require_may_remove, retire_expired, lock_roles_of,
                                     parse_codes, validate_expiry
  identity/src/admin/users.rs        CreateUser, UpdateUser, SetUserEnabled, RevokeUserSessions
  identity/src/admin/roles.rs        CreateRole, UpdateRole, DeleteRole, set_role_permissions
  identity/src/admin/assignments.rs  AssignRole, RemoveRoleAssignment
  identity/src/admin/grants.rs       GrantPermission, RevokePermission
  identity/src/tokens.rs             issue_token, consume_tokens (from auth.rs:551-587)
  identity/src/queries/{users,roles,grants,audit}.rs   optional, low priority
  ```
- Benefit: a change to grants no longer loads 1 200 lines of users and roles into a reviewer's or an
  agent's context. Risks: pure moves; lock-order comments (`admin.rs:181-187, 978`) must travel with
  their code. Tests: `delegation_never_exceeds_the_actors_own_authority`,
  `removing_access_requires_delegation_and_dominance`, `dominance_checks_lock_the_targets_roles`,
  `the_last_administrator_survives_concurrent_removal`,
  `temporary_authority_cannot_be_made_permanent_or_self_conferred`.

**R4. `identity/src/auth.rs`: `login` interleaves four concerns**
- Evidence: `login` (`auth.rs:126-245`, 120 lines, cyclomatic ~30) combines four throttle buckets, key
  derivation, Argon2 verification and an inline transaction; the same key building and clearing is
  repeated in `change_password` (`:287-316`) and `redeem` (`:508-512`).
- Target:
  ```
  identity/src/auth/mod.rs          Account, find_account, source_key, account_key, user_key
  identity/src/auth/throttling.rs   LoginKeys { pair, account, source, user }:
                                    reserve_before_lookup, reserve_user, clear_after_success
  identity/src/auth/login.rs        login + establish_session(tx, …)
  identity/src/auth/sessions.rs     Logout, RevokeOwnSession
  identity/src/auth/credentials.rs  change_password, request_password_reset, send_reset_link, redeem
  ```
- Risks: **security-relevant ordering** — the reservation order, timing equalisation and detached audit
  must stay identical; the batch is a move plus extraction, reviewed line by line.
- Tests: `login_is_generic_throttled_and_never_locks_out_permanently`,
  `concurrent_guesses_cannot_overrun_the_throttle`, `username_and_email_share_one_account_limit`,
  `throttle_cleanup_failures_do_not_undo_committed_successes`,
  `outdated_hash_parameters_are_upgraded_on_login`,
  `password_reset_links_are_single_use_expire_and_revoke_sessions`, inline `auth::tests`, `login-page`
  vitest, Playwright session specs.

**R5. `catalog/src/commands.rs` holds three aggregates and a domain rule**
- Evidence: products, images, uploads and site contact in one file; `upload_image` 96 lines with
  cognitive complexity 20 plus `check_upload`/`discard_upload` (`:191-397`); the lifecycle state
  machine `Transition::target` (`:596`) is a domain rule in the command layer; `require_staff`
  (`:97-110`) calls `policy::require` twice, so the principal is verified two or three times per
  command (same in `check_upload`, `:291-340`); the `command!` macro is a copy of `identity/src/admin.rs:201`;
  the lock-and-touch sequence repeats five times (`:557, 748, 811, 880, 956`).
- Target:
  ```
  catalog/src/commands/mod.rs       lock_product, touch, lock_editable, require_staff, image_count, reload
  catalog/src/commands/products.rs  CreateProduct, UpdateProduct, ChangeStatus
  catalog/src/commands/images.rs    AddImage, UpdateImage, ReorderImages, DeleteImage
  catalog/src/commands/upload.rs    upload_image orchestration, check_upload, discard_upload
  catalog/src/commands/site.rs      UpdateSiteContact
  catalog/src/domain.rs             + Transition and its target() state machine
  identity access API               + require_all(conn, ctx, &[Permission], scopes, lock)
  application                       + the shared command! macro
  ```
- Risks: `require_all` must take the same row locks in the same order as two `require` calls. Tests:
  `staff_operations_require_catalog_permissions`,
  `photographs_and_live_products_need_their_own_permissions`,
  `writes_need_read_access_and_archiving_live_products_needs_publish`,
  `images_are_ordered_captioned_and_removed_from_storage`,
  `uploads_consume_their_intent_and_rejected_uploads_store_nothing`,
  `live_upload_intents_protect_objects_until_they_expire`, transport
  `catalog_permissions_are_enforced_on_every_request`, Playwright `catalog.spec.ts`.

**R6. Identity's public surface is wider than its contract**
- Evidence: `pub mod policy, session, secret, throttle, password, mail` and glob re-exports
  (`identity/src/lib.rs:4-20`); `throttle::{reserve, release, clear}` and
  `policy::{lock_administrator_role, ensure_administrator_remains, effective_grants, dominates}` are
  public but used only inside identity; catalog's permission codes live in
  `identity/src/domain.rs:225-231`, so each module edits identity's domain file.
- Target: `identity/src/access.rs` re-exporting the cross-module authorization contract
  (`Permission`, `ResourceScopes`, `Lock`, `require`, `require_all`, `Principal`); catalog imports only
  that; throttle and policy internals become `pub(crate)` (`allowed_scopes`, `push_scope_filter` stay
  public for tests); the permission catalog moves to `identity/src/domain/permissions.rs` with one
  section per module (the central catalog itself stays — ADR 0004); explicit instead of glob
  re-exports.
- Risks: compile-time only; integration tests may need import updates. Tests: full workspace build and
  test run; fitness check F5 then guards the contract.

**R7. Views carry raw database strings**
- Evidence: `UserView.status` (`identity/src/views.rs:17`), `SessionView.kind` (`session.rs:231`),
  `category`/`condition`/`status` (`catalog/src/views.rs:26-32, 49-53`) force string-to-enum code in
  transport (`identity_services.rs:51-55, 396`; `catalog_services.rs:79-141`), in the website
  (`render.rs:40-69`; `website/mod.rs:422` hard-codes `"new" | "refurbished" | "used"`) and in
  `auth.rs:775`; `UserStatus` (`identity/src/domain.rs:152-174`) exists but is unused.
- Target: typed enums decoded at the row boundary; transport maps enum → protobuf; the website matches
  on `Category`/`Condition`.
- Risks: **idempotency receipts** serialise `UserView`, `RoleView`, `ProductView` and `UploadedImage`;
  the serde representation must stay byte-identical (same snake_case strings) or replays within the
  24 h retention fail. Required test: decode a receipt JSON recorded before the change.

**R8. `transport-grpc`: copied helpers and a growing `serve_with`**
- Evidence: `status`, `timestamp`, `page_size`, `idempotency_key` copied between
  `identity_services.rs:28-169`, `catalog_services.rs:49-77`, `web_security.rs:323`; `serve_with`
  (`lib.rs:100-230`, 131 lines) gains a field, health lines and service lines per module;
  `web_security.rs` mixes the tower marker (`:41-140`), cookie configuration (`:144-293`) and the
  `Authenticator` (`:296-572`).
- Target:
  ```
  transport-grpc/src/lib.rs, convert.rs, server.rs
  transport-grpc/src/identity/{mod,auth,sessions,users,roles,permissions,audit}.rs
  transport-grpc/src/catalog/{mod,public,products,site}.rs
  transport-grpc/src/web_security/{mod,marker,authenticator}.rs
  ```
  Each module contributes one registration function. Whether tonic 0.14's `RoutesBuilder` supports
  this without changing layer order must be confirmed first; otherwise keep one explicit list in
  `server.rs`.
- Risks: layer order (detach, concurrency, web security) must not change. Tests:
  `browser_sessions_require_cookie_origin_and_csrf`, `native_sessions_accept_bearer_tokens_only`,
  transport catalog suite, inline web_security and detach tests, gRPC-Web smoke, Playwright.

**R9. `apps/server` composition is misplaced**
- Evidence: general environment helpers and `Environment` live in `identity_config.rs:37-98` although
  `main.rs` and the website use them; the shared `PgPool` is built there (`:256-267`), so catalog can
  only be wired inside identity's `Some` branch (`main.rs:57-80`); `identity` (`:201`, cognitive 33)
  and `web_security` (`:119`, cognitive 26).
- Target: `apps/server/src/{main.rs, config.rs, database.rs, identity_config.rs, catalog_config.rs,
  media.rs, website/}`. Tests: inline config tests move with the code; DEMO smoke; Playwright.

**R10. Outbox and worker readability** (stable, well encapsulated — medium-low)
- Evidence: `Worker::new` validation (`outbox/src/worker.rs:118-171`), the failure-to-state fold in
  `process` (`:299-354`, cognitive 38); `store.rs` mixes producer API (`:14`), operator recovery
  (`:58-210`), registry (`:213-318`), delivery protocol (`:320-607`) and retention (`:609+`); worker
  `clean_up` (`apps/worker/src/main.rs:203`, cognitive 61) grows with every module.
- Target: `WorkerConfig::validate`, `Routes::from_subscriptions`, a pure
  `decide(failure, attempt, config, entropy) -> (state, outcome, delay)` with unit tests;
  `outbox/src/store/{enqueue,operations,registry,delivery,retention}.rs`; worker cleanup as one small
  function per module job. `deliver` and `claim` SQL are not touched (exception E5).
- Tests: all 23 foundation tests; the infrastructure job's outbox checks.

**R11. Website renderer**
- Evidence: `render.rs::product` (`:392-547`, 156 lines) builds meta, JSON-LD and body together;
  `head` 99 lines; the media path format appears four times (`render.rs:36, 532`,
  `catalog_services.rs:34`, `apps/server/src/media.rs:30`).
- Target: `website/render/{mod.rs (Page, Site, escape, excerpt, script_json, head, document),
  product.rs, pages.rs, sitemap.rs}`; `media_path` exported once from catalog.
- Risks: SEO output must be byte-identical — add snapshot tests of the rendered HTML for home,
  product list, product, contact, sitemap and robots **before** moving. Tests: inline render tests,
  smoke (canonical, noindex), Playwright `@website`.

**R12. Small items**: `[workspace.dependencies]` for shared versions and features; `shutdown_signal`
and `log_filter` copied across three binaries — low value, left as is.

### 5.2 Frontend

**F1. `user-detail-page.tsx` does everything** (high value, low–medium risk)
- Evidence: ten components (`UserHeader 123-237`, `ProfileTab 239`, `UserEditForm 267-347`,
  `RoleAssignmentsPanel 352-449`, `ExpiresField 451`, `AssignRoleForm 463-535`,
  `DirectGrantsPanel 540-626`, `GrantPermissionForm 628-701`, `EffectiveTab 706`,
  `PermissionInspector 745-811`), six RPC services, forms, validation, columns, four confirm dialogs,
  permission checks and tabs; line 754 re-implements `hasGlobalPermission` (`lib/permissions.ts:33`).
- Target:
  ```
  apps/web/src/features/identity/users/
    users-list-page.tsx  user-filters.tsx  user-create-page.tsx  user-status.ts
    detail/user-detail-page.tsx  user-header.tsx  profile-tab.tsx  user-edit-form.tsx
    detail/role-assignments-panel.tsx  assign-role-form.tsx  expires-field.tsx
    detail/direct-grants-panel.tsx  grant-permission-form.tsx
    detail/effective-tab.tsx  permission-inspector.tsx  use-refresh-access.ts
  apps/web/src/features/identity/access/
    identity-labels.tsx  scope-fields.tsx  scope.ts  labels.ts
  ```
  The two panels stay separate: they differ in data, gating and labels.
- Risks: route keeps the same `UserDetailPage` export; lazy, so bundle-neutral. No vitest covers this
  page today — add characterization tests first (batch 0). Tests: `role-access.spec.ts`,
  `user-activation.spec.ts`, `design-system.spec.ts` (user-detail screenshots).

**F2. Repeated interaction patterns**
- Confirm-then-mutate dialog copied about nine times (`user-detail-page.tsx:205, 222, 434, 611`,
  `role-editor-page.tsx:308`, `product-edit-page.tsx:184`, `product-photos.tsx:116`,
  `sessions-page.tsx:188, 201`) with inconsistent reset timing → `components/mutation-confirm-dialog.tsx`
  and `useConfirmTarget<T>()`.
- Cursor pagination copied three times (`users-list-page.tsx:81-99, 152-168`,
  `products-list-page.tsx:91-111, 179-195`, `audit-page.tsx:46-59, 106-120`) →
  `components/cursor-pages.tsx` (`useCursorPages`, `CursorPaginationFooter`), never in the entry chunk.
- Filter select (label + `NativeSelect` + "All" + submit-on-change) five times → presentational
  `FilterSelect` in `packages/ui` next to `FilterToolbar` (a design-system primitive, not a filter
  engine).
- Idempotency `keyFor` → `settle()` copied four times (`role-editor-page.tsx:116-124`,
  `user-create-page.tsx:30-39`, `product-create-page.tsx:32-42`, `product-photos.tsx:179-197`) →
  `run(fingerprint, fn)` on the existing hook, with its first unit test.
- Local sign-out sequence copied (`app-shell.tsx:277-287`, `sessions-page.tsx:80-85`) →
  `auth/use-sign-out-locally.ts`.
- Site contact query copied five times (`site-layout.tsx:91`, `site-meta.ts:9`, `home-page.tsx:23`,
  `product-page.tsx:37`, `contact-page.tsx:16`) → `use-site-contact.ts`, kept light (entry chunk).
- `DateTime`/`Expiry` live in `identity-labels.tsx`, so catalog imports an identity module
  (`products-list-page.tsx:28`) → `components/date-time.tsx`; `states.tsx` `EmptyState` pass-through
  removed.

**F3. Role editor** — `RoleForm` (`role-editor-page.tsx:85-324`, complexity 25) holds three mutations,
idempotency, delete, the read-only rule (`:97-98`), extra-code logic (`:153-156`) and error branches;
`PermissionMatrix` (`:331-441`, depth 8); `lib/permission-catalog.ts` is used only here and untested.
Target: `features/identity/roles/{roles-list-page, role-editor-page, role-form, role-header,
role-permissions-panel, permission-matrix}.tsx`, `permission-catalog.ts` (+ tests for `buildMatrix`
and a `groupRows` helper), `role-access.ts` (`roleReadOnly`). Tests: `role-access.spec`,
`catalog.spec.ts:236-245`, role screenshots, new vitest for a system role and group toggles.

**F4. Catalog admin business rules inside components** — `product-edit-page.tsx:48-55` derives the
live/editable/photos-editable rules inline; `ProductEditor` complexity 30; `product-form.tsx` keeps
`lengthError` (`:11-15`), slug (`:78-82`) and specification rules (`:240-245`) inline; the phone rule
sits in `site-contact-page.tsx:29-37` while email and map rules are in `lib/validation.ts:68-91`.
Target: `features/catalog/admin/{products-list-page, product-filters, product-create-page,
product-edit-page, product-status-actions, product-form, specifications-field}.tsx`,
`product-capabilities.ts`, `product-validation.ts`, `product-form-values.ts` (each with tests),
`photos/{product-photos, upload-form, alt-text-form}.tsx`, `use-store-product.ts`,
`site-contact-page.tsx`, `site-contact-validation.ts`; `features/catalog/shared/{catalog.ts,
product-detail.tsx, product-status.tsx}`. Fields stay inline in `ProductForm` (passing a typed TanStack
Form instance down is worse). Risk: `product-detail.tsx` is shared with the public product page and
must not gain TanStack Form/Table or sonner imports; `check-bundle` guards only the entry, so the
public product chunk size is recorded before and after. Tests: `catalog.spec.ts`,
`product-photos.test.tsx` (import path changes), product screenshots.

**F5. Route facts in four or five places** — search-parameter lists in `router.tsx` copy
`lib/catalog.ts:6-31` (categories `:99`, conditions `:106`, statuses `:187`) and
`users-list-page.tsx:32-36` (`:136`); tab lists copy hand-written `UserDetailTab` and
`ProductEditorTab` types; permissions and destinations repeat in `gated()` (`router.tsx:137-213`),
navigation (`app-shell.tsx:70-86`), command palette (`:195-213`) and dashboard links
(`dashboard-page.tsx:17-24`); breadcrumbs are an if/else chain (`app-shell.tsx:248-266`). Target:
dependency-free `search.ts` tuples per feature (router and pages import them; tab types derived; a unit
test asserts coverage of every code) and `features/shell/navigation.ts` (destination, label key, icon,
permission, hint) consumed by navigation, quick search, dashboard and breadcrumbs. Risk: **entry
chunk** — `navigation.ts` imports Lucide icons and must never be imported by `router.tsx` or
`site-layout`; `search.ts` must not import api-client enum modules. Tests: `app-shell.test.tsx`,
`design-system.spec.ts`, `catalog.spec.ts:214`, `check:bundle`.

**F6. App shell mixes five concerns** — `app-shell.tsx` combines current-user loading, navigation,
`QuickSearch` (`:184-225`), breadcrumbs (`:228-269`) and `UserMenu` (`:271-334`). Target:
`features/shell/{app-shell, quick-search, route-breadcrumbs, user-menu}.tsx` plus `navigation.ts`
(F5). The DropdownMenu marker stays in the lazy shell chunk. Tests: `app-shell.test.tsx`,
`session.spec`, keyboard test, `theme.spec`.

**F7. i18n organisation** — typed and key-synced (`i18n.test.ts`), but a catch-all `ui.*` tree
(`en.ts:279-404`) splits features across two roots (`users.*` and `ui.users.*`). Folding each
`ui.<feature>` into its feature root is mechanical (compiler-checked); e2e specs reading `text.ui.*`
change too. Optional, low priority.

**F8. Housekeeping** — exported but unused: `ErrorMessageKey`, `OptionalSearch`, `SessionExpiryDeps`,
`DEFAULT_TIMEOUT_MS`, `PASSWORD_MIN_LENGTH`, several `*Props`; exported but used only in their own
file: `MAX_PRICE_VND`, `parseCode`, `PUBLIC_PATHS`, `WEBSITE_PATHS`, `isWebsitePath`,
`csrfInterceptor`, `createSessionExpiryInterceptor`. `buttonVariants`, `controlClasses` and
`tableFeaturesConfig` leak from `packages/ui` (optional to un-export).

### 5.3 Infrastructure and tooling

**I1. Operator scripts duplicate helpers, some with diverging behaviour**
- Evidence (PowerShell AST): byte-identical `Format-Duration`, `Format-Size`, `Get-CurrentUserSid`
  (3 copies), `Get-FileSha256`, `Invoke-Docker`, `New-HexSecret`, `Resolve-UserPath`,
  `Protect-PrivateFile`; same idea, different names: `Assert-IgnoredPath` (`local.ps1:197`) and
  `Assert-OutsideGit` (`backup-crypt.ps1:66`); **same name, different behaviour**:
  `New-PrivateDirectory` returns quietly when the directory exists in `demo.ps1:110` but throws in
  `local.ps1:152` and `backup-crypt.ps1:39`; `Invoke-Checked` splits stderr in `demo.ps1:80` but not in
  `local.ps1:43`; `Assert-FreePort` and `Write-DatabaseTarget` differ in signature. Correctness-critical
  copies: the Garage snapshot copy script (`local.ps1:797-806` = `demo.ps1:828-837`), the disposable
  Garage loader and health loop (`local.ps1:864-898`, `demo.ps1:936-963`), the owner-only ACL code
  (three copies, Windows branch never run in CI).
- Target (dot-sourced so `$script:` state and plan output stay unchanged):
  ```
  infra/scripts/lib/Common.ps1          Invoke-Checked (one documented behaviour), Format-*, New-HexSecret,
                                        Resolve-UserPath, Get-FileSha256
  infra/scripts/lib/PrivateFiles.ps1    Get-CurrentUserSid, New-PrivateDirectory [-AllowExisting],
                                        Protect-PrivateFile, Assert-PrivateDirectory, Assert-GitIgnoredPath
  infra/scripts/lib/Docker.ps1          Select-DockerEndpoint, Wait-ContainersReady, Assert-FreePort -Ip
  infra/scripts/lib/PlanSafety.ps1      Get-ResourceChanges, Write-PlanReport, Assert-NoStorageDeletion
  infra/scripts/lib/GarageBackup.ps1    snapshot copy, disposable Garage start/wait, label-checked cleanup
  infra/scripts/lib/PostgresRestore.ps1 Get-ArchiveMigrationVersions, Assert-RestoreNotOlder
  infra/scripts/local.ps1, demo.ps1     parameters, dispatch, environment-specific actions only
  infra/scripts/demo-tailscale.ps1      optional: demo.ps1:1066-1207, same task names
  ```
- Risks: the two semantic differences above; the untested Windows ACL branch. Required safety nets
  first (batch 0): a CI step that runs `demo.ps1 init` + `plan` for a throwaway instance (plan pulls no
  image), and a small `windows-latest` job that exercises `PrivateFiles.ps1` on temp directories.
  Manual check on the owner machine: `task demo:plan` shows no changes for `default`, DEV
  `terraform plan -detailed-exitcode` exits 0, and a full deploy/backup/restore-verify/remove cycle on
  `-Instance verify`.

**I2. DEMO and DEV backup/restore have drifted** — DEV refuses a restore older than the database
(`local.ps1:635-643`) and verifies migration checksums, schema, per-table digests and sequences
(`:660-746`); DEMO checks only the latest migration and table count (`demo.ps1:930-933`) and has no
age check (defect D2). Target: the shared `PostgresRestore.ps1` (I1) used by both. This is a visible
behaviour change for DEMO and is delivered as its own commit.

**I3. Image pins maintained by hand in four or five places** — Garage `v2.6.0` (`modules/garage`,
`demo.ps1:70`, `local.ps1:36`, `ci.yml:222`), `postgres:17.12-alpine3.24` (module, both scripts,
`ci.yml:33, 152`), Mailpit (module, `modules/application:152`, `ci.yml:163`), Bun digest
(`Dockerfile:12`, `demo.ps1:69`). Target: `infra/config/images.json` read by Terraform
(`jsondecode(file())`), by the scripts, and checked against `ci.yml`/`Dockerfile` by a consistency
step. Identical values give a no-op plan.

**I4. Scripts hard-code Terraform names and addresses** — `demo.ps1:208-228` (`Get-State`),
`demo.ps1:494` (`-target` addresses), `local.ps1:35` (allowed replacements), `local.ps1:1024`
(destroy guard greps module sources). Rule for every refactor: **no Terraform address changes**; if one
is ever unavoidable, a `moved` block and the script regexes change in the same commit.

**I5. Inconsistent error handling** — `Set-StrictMode` missing in `garage.ps1`, `app-database.ps1`,
`mailpit-smoke.ps1`; `#Requires -Version 7.4` missing in `backup-crypt.ps1`, `garage.ps1`,
`mailpit-smoke.ps1`; `$PSNativeCommandUseErrorActionPreference` differs; DEMO has no operation lock;
`demo logs` does not redact secrets (`local logs` does, `local.ps1:1051-1065`).

**I6. Taskfile and CI define gates twice** — `verify:infra` lacks CI's provider-lock and script-parse
checks; `test` (`Taskfile.yml:168`) and `build` (`:205`) lack `--locked`; `check` overlaps
`verify:rust`; `demo validate` has no task. Target: `Taskfile.yml` + `tasks/{app,verify}.yml`
included with `flatten: true` so every task name stays; CI calls the same task targets where the
runner allows.

**I7. Terraform hygiene** (no functional impact) — file layout varies (outputs in `main.tf`,
`network` declares variables inline, no `versions.tf` in `application`, `caddy`, `cloudflared`);
DEMO secret variables lack DEV's validations (`demo/variables.tf:137-160`); redundant
`max_connections = 30` (`demo/main.tf:38`). Module boundaries and the 24 explicit `application`
arguments are fine.

### 5.4 Defects and risks found during the audit (reported separately; not refactoring)

These are fixed — if the owner agrees — in their own commits, before or apart from the structural
batches, each with a regression test. None is known to be exploited; severities are the auditor's.

| ID | Severity | Finding | Evidence |
|---|---|---|---|
| D1 | Medium (verify) | `ProductService` accepts 11 MiB messages on **every** method; Tonic decodes before the handler authenticates, the detach layer allows 512 handlers in flight, and neither Caddy nor the server caps gRPC bodies, so anonymous clients could pin several GiB (DEMO server memory is 1 GiB). Fix: apply the 11 MiB cap only to the upload RPC or add a proxy body limit | `transport-grpc/src/lib.rs:216-219`, `catalog_services.rs:30`, `detach.rs:26`; no `request_body` in either Caddyfile |
| D2 | Medium | DEMO restore has no schema-age check and no `finally` that restarts server, worker and Caddy when a restore fails midway; restoring an older backup over a migrated database leaves newer tables while `_sqlx_migrations` rolls back | `demo.ps1` `Invoke-Restore` (984-1029) vs `local.ps1:635-643` |
| D3 | Medium-low | `backup-crypt.ps1` relies on PowerShell 7.4 byte-exact native pipes (`tar \| age`) without `#Requires -Version 7.4`; `pwsh` is not pinned in `mise.toml` | `backup-crypt.ps1:110-111, 134` |
| D4 | Low (confirm intent) | DEMO server trusts `X-Forwarded-For` from the Docker gateway and Caddy trusts the gateway too: any local process calling the loopback port can forge the client IP and sidestep the per-IP sign-in throttle (per-account limit still applies) | `environments/demo/main.tf:119`, `Caddyfile.demo.tftpl:10` |
| D5 | Low-medium | List pagination advances the page index even when `fetchNextPage` fails, so Retry can leave an empty table | `users-list-page.tsx:96-99`, `products-list-page.tsx:108-111`, `audit-page.tsx:56-59` |
| D6 | Low-medium | Unsaved product edits are discarded without warning on tab switch, photo upload or status change (form keyed by `product.version`, inactive tabs unmount); same on user detail | `product-edit-page.tsx:149` |
| D7 | Low | Audit summary says "{{count}} records" for one page of 50; English lacks plurals ("1 products") and the key-sync test makes `_one` keys impossible until a plural strategy is chosen | `audit-page.tsx:96`, `en.ts:330, 395, 400, 440` |
| D8 | Low (perf) | Public image revalidation downloads the full object before checking `If-None-Match` | `apps/server/src/media.rs`, `catalog/src/queries.rs:286-292` |
| D9 | Low | Catalog staff queries authorize on one pooled connection and read on another (identity uses one REPEATABLE READ transaction); a just-revoked reader can win a race | `catalog/src/queries.rs:190-208, 217-227` vs `identity/src/queries.rs:39-63` |
| D10 | Low | Catalog maps every 23505 to `Conflict`, including audit and outbox inserts, which would mask bugs; identity maps it to `Infrastructure` | `catalog/src/lib.rs:248-261`, `identity/src/policy.rs:360-372` |
| D11 | Low | DEV secrets file and state on Windows get only a Unix mode, not an owner-only ACL | `local.ps1:136-141` |
| D12 | Low | DEMO has no operation lock (concurrent deploy/backup/restore can interleave); `demo logs` is not redacted | `demo.ps1:591-601` |
| D13 | Low, latent | Terraform `urlencode` turns a space into `+` in database URL user-info; DEMO passwords are hex today | `modules/application/main.tf:16`, `demo/outputs.tf:58` |
| D14 | Low | Two fixed 200 ms "no further mail" sleeps can pass falsely | `identity/tests/postgres.rs:887, 1839` |
| D15 | Low | Transport identity tests hash with production Argon2 cost (others use 2 iterations) — slow, not wrong | `transport-grpc/tests/identity.rs:42` |
| D16 | Hardening | `safeRedirectTarget` rejects `//` and `/\` but not tab/newline (`/\t/evil.example`); not exploitable today because `replaceState` refuses cross-origin URLs | `lib/public-paths.ts:25-31` |
| D17 | Test gap | CI applies migrations with a raw `psql` loop instead of `vietstar-admin migrate`, so the production migration path is not exercised | `ci.yml:212, 336` |
| D18 | Documentation | ADR 0002 and `application-development.md` prescribe `database::transaction` and `UPDATE … WHERE version = $expected`; modules use `SELECT … FOR UPDATE` then compare (correct under the lock). `UserStatus` is dead and maps unknown values to `PendingActivation`. Stale comments: `Dockerfile:7` (`task image:build`), `demo.ps1:491` (server migration check) | `admin.rs:503-513`, `commands.rs:38-47`, `domain.rs:152-174` |

---

## 6. Dependency and coupling findings

- **Crate graph**: acyclic; depth 5 from `apps/server` to `shared-kernel`. The changes proposed
  (`database → application, idempotency` for R1) stay acyclic because `idempotency` depends only on
  `application`.
- **Cross-module coupling**: catalog → identity is limited to the authorization API and is the
  intended direction (ADR 0004 central permission catalog). R6 makes that contract explicit
  (`identity::access`) and F5 (fitness) enforces it.
- **Composition-root coupling**: every new module edits `apps/server/src/main.rs`,
  `transport-grpc/src/lib.rs::serve_with`, `apps/worker/src/main.rs::clean_up`, the permission catalog
  in `identity/src/domain.rs`, the frontend router, navigation, command palette and dashboard. R8, R9,
  R10, R6 and F5 reduce each to one registration line or one table entry per module.
- **Transport → module internals**: `transport-grpc` uses `identity::session::authenticate` and
  `secret::SecretToken`; acceptable for the session adapter, kept public deliberately.
- **Frontend**: one-way imports (`lib` never imports `components`, `pages` or `auth`; no page imports
  another area). The only cross-feature leak is catalog importing `DateTime` from an identity file
  (F2). `packages/ui` imports nothing from the app or the API client.
- **Unused dependencies**: none found (each declared Rust dependency is referenced; `prost` and
  `tonic-prost` are used by generated code).
- **Version drift**: no `[workspace.dependencies]` (R12).

---

## 7. Duplication findings

| Duplication | Kind | Decision |
|---|---|---|
| Command pipeline, transactions, audit records (R1) | shared infrastructure behaviour | **Extract** once into `database` |
| SQL error mapping (R2) | shared infrastructure, already diverging | **Extract** with explicit per-module policy |
| `command!` macro (identity, catalog) | shared infrastructure | **Extract** to `application` |
| `require_staff` double verification (R5) | shared authorization behaviour | **Extract** `require_all` |
| gRPC helpers (R8) | shared transport behaviour | **Extract** `convert.rs` |
| Media path format ×4 (R11) | shared business rule (public URL) | **Extract** one function |
| Confirm dialog ×9, pagination ×3, filter select ×5, idempotency run ×4, sign-out ×2, site contact query ×5 (F2) | shared UI behaviour | **Extract** thin helpers; no generic page or filter engine |
| Script helpers ×2–3, Garage backup, ACL code (I1) | shared operational behaviour | **Extract** dot-sourced libraries |
| Integration-test harnesses ×4 (T1) | shared test infrastructure | **Extract** `test-support` crate |
| `RoleAssignmentsPanel` vs `DirectGrantsPanel`, `AssignRoleForm` vs `GrantPermissionForm` | coincidental similarity (different data, gating, labels) | **Keep separate** |
| View structs with the same fields (`catalog/src/views.rs:21, 44, 167`) | coincidental (different read models) | **Keep** |
| SQL column lists and binds repeated within a module | coincidental, explicit SQL is the convention | **Keep** |
| `shutdown_signal`/`log_filter` in three binaries | trivial | **Keep** |
| vi/en dictionaries | by design, key-synced by test | **Keep** |
| Test arrange blocks inside one test file | readability of each scenario | **Keep**, unless a helper already exists |

No `BaseService`, `BaseRepository`, generic handler or generic CRUD page is proposed.

---

## 8. Test architecture findings

| File | Code / raw lines | Tests | Notes |
|---|---|---|---|
| `identity/tests/postgres.rs` | 1 854 / 2 003 | 19 `sqlx::test` | 300-line harness (26–338) |
| `catalog/tests/postgres.rs` | 1 156 / 1 254 | 14 | 225-line harness (26–250); one test inserts 100 000 rows |
| `foundation-tests/tests/foundation.rs` + `support/mod.rs` | 1 069 + 485 | 23 | already uses `mod support` |
| `transport-grpc/tests/{identity,catalog}.rs` | 412, 417 | 2, 1 | two separate test binaries |
| `transport-grpc/tests/system.rs` | 121 raw | 3 | not feature-gated |

Every Rust test gets its own database (`sqlx::test`); there is no ordering dependency. Inline test
modules are 16–214 raw lines and fine. Vitest files are 18–114 lines. Playwright runs one worker with
one CI retry and depends on the `website` project running first because specs share a database and the
sign-in throttle (`playwright.config.ts:31-35`; two workers measured slower in 05.3, run 49015167062).

**T1. Harness copied across three crates** — test mailbox (`identity:32-76`, `catalog:31-38`,
transport `catalog:42-48`), anonymous context (×4), admin bootstrap + `Identity::new`
(`identity:193-228`, `catalog:84-125`, transport `identity:41-67`, transport `catalog:68-97`),
activate-and-assign staff user (×3), sign-in to context (×3), PNG fixture (×2), server start/stop (×3).
Target: `crates/test-support` (`publish = false`, dev-dependency only): `anonymous()`,
`fast_hasher()`, `Mailbox` (count, last, wait_for, next), `IdentityFixture::bootstrap`, `login_ctx`,
`staff(name, codes)`, `png(w, h)`, `GrpcServer::start/stop`. A separate crate rather than an identity
feature, so a token-capturing mail sink can never be compiled into production (`--all-features` is
used in CI). Not usable from identity's inline `#[cfg(test)]` modules (it would be a second copy of the
crate).

**T2. Oversized test files** — keep **one test binary per crate and feature gate** (each `tests/*.rs`
file is its own link; splitting into many files would multiply link time):
```
crates/modules/identity/tests/postgres/{main,harness,bootstrap,sessions,login_throttle,
                                        password_reset,authorization,delegation,scoped_grants}.rs
crates/modules/catalog/tests/postgres/{main,harness,products,images,search,media_sweep,permissions}.rs
crates/foundation-tests/tests/foundation/{main,support,ordering,failures,leases,registry,
                                          retention,projection}.rs
crates/transport-grpc/tests/postgres/{main,identity,catalog}.rs   (two binaries → one)
crates/transport-grpc/tests/system.rs                              (unchanged)
```
Test function names stay identical — `docs/security/identity-threat-model.md:60-79` cites them, and
`--test foundation` / `--test system` invocations keep working.

**T3. Timing and cost** — replace the two 200 ms sleeps with deterministic mail waits (D14); lower the
hashing cost in transport identity tests (D15).

**T4. E2E duplication** — create-role (`role-access.spec.ts:6-14` = `catalog.spec.ts:236-245`),
assign-role, sign-in-as-second-user (×4) and about six inline alert-dialog confirmations →
`e2e/flows/{identity,catalog}.ts` and `confirmAlertDialog` in `support.ts`; `design-system.spec.ts`
shadows the `adminPage` fixture name; the 148-line first test in `catalog.spec.ts` uses `test.step`
rather than dependent tests (shared state and throttle).

**T5. CI migration path** — use `vietstar-admin migrate` in web-e2e and infrastructure (D17).

---

## 9. Exact files proposed for decomposition

| File | Becomes | Batch |
|---|---|---|
| `crates/modules/identity/src/lib.rs` | pipeline moves to `database`; explicit re-exports; `access.rs` added | B1, B3 |
| `crates/modules/catalog/src/lib.rs` | pipeline moves to `database` | B1 |
| `crates/database/src/lib.rs` | + `audit.rs`, `command.rs`, `error.rs` | B1 |
| `crates/modules/identity/src/admin.rs` | `admin/{mod,users,roles,assignments,grants}.rs` + `tokens.rs` | B2 |
| `crates/modules/identity/src/auth.rs` | `auth/{mod,throttling,login,sessions,credentials}.rs` | B2 |
| `crates/modules/identity/src/domain.rs` | + `domain/permissions.rs` | B3 |
| `crates/modules/identity/src/queries.rs` | optional `queries/{users,roles,grants,audit}.rs` | B2 (optional) |
| `crates/modules/catalog/src/commands.rs` | `commands/{mod,products,images,upload,site}.rs`; `Transition` → `domain.rs` | B3 |
| `crates/transport-grpc/src/identity_services.rs` | `identity/{mod,auth,sessions,users,roles,permissions,audit}.rs` | B5 |
| `crates/transport-grpc/src/catalog_services.rs` | `catalog/{mod,public,products,site}.rs` | B5 |
| `crates/transport-grpc/src/web_security.rs` | `web_security/{mod,marker,authenticator}.rs` | B5 |
| `crates/transport-grpc/src/lib.rs` | `server.rs` + `convert.rs` | B5 |
| `apps/server/src/identity_config.rs` | `config.rs`, `database.rs`, slimmer `identity_config.rs` | B6 |
| `apps/server/src/website/render.rs` | `website/render/{mod,product,pages,sitemap}.rs` | B6 |
| `crates/outbox/src/store.rs` | `store/{enqueue,operations,registry,delivery,retention}.rs` | B7 |
| `crates/outbox/src/worker.rs` | + `decide()` and `WorkerConfig::validate` | B7 |
| `apps/worker/src/main.rs` | one cleanup function per module job | B7 |
| `apps/web/src/pages/admin/user-detail-page.tsx` | `features/identity/users/detail/*` (12 files) | B9 |
| `apps/web/src/pages/admin/role-editor-page.tsx` | `features/identity/roles/*` | B9 |
| `apps/web/src/pages/catalog/product-edit-page.tsx`, `product-photos.tsx`, `components/catalog/product-form.tsx` | `features/catalog/admin/*` | B9 |
| `apps/web/src/components/app-shell.tsx` | `features/shell/*` | B10 |
| `apps/web/src/router.tsx` | imports per-feature `search.ts` tuples | B10 |
| `infra/scripts/demo.ps1`, `local.ps1`, `backup-crypt.ps1` | `infra/scripts/lib/*.ps1` + slim entry scripts | B11 |
| `Taskfile.yml` | + `infra/tasks/{app,verify}.yml` (flattened) | B11 |
| `crates/modules/identity/tests/postgres.rs`, `catalog/tests/postgres.rs`, `foundation-tests/tests/foundation.rs`, `transport-grpc/tests/{identity,catalog}.rs` | `tests/<name>/main.rs` + modules; `crates/test-support` | B12 |

---

## 10. Refactoring priorities and batches

Priority = value for future modules × confidence ÷ risk. Every batch is a series of small commits:
mechanical moves first (no logic change, `git diff -M` shows renames), logic consolidation second,
never in the same commit; defects are separate commits.

| Batch | Content | Value | Risk | Size (estimate) |
|---|---|---|---|---|
| **B0** | Safety nets and baseline: fitness scripts in advisory mode (F1–F10), `cargo test -- --list` and vitest/Playwright test inventories recorded, HTML snapshot tests for the website, characterization vitest for user detail / role editor / product capabilities, DEMO `init`+`plan` CI step, Windows ACL job, `#Requires`/StrictMode | enables everything | very low | 8–10 commits |
| **B1** | Rust foundation: `database::{error, audit, command}` (R2, R1), `command!` in `application`, `[workspace.dependencies]` (R12) | **highest** | medium | 6–8 commits, ~−400 lines |
| **B2** | Identity slices: `admin/`, `auth/`, `tokens.rs` (R3, R4) | high | medium (auth ordering) | 6–8 commits, moves ~2 000 lines |
| **B3** | Identity public surface and catalog slices: `access.rs`, `pub(crate)`, `domain/permissions.rs` (R6); `commands/`, `Transition`, `require_all` (R5) | high | low–medium | 6–8 commits |
| **B4** | Typed views with receipt compatibility test (R7) | medium | medium (receipts) | 3–4 commits |
| **B5** | `transport-grpc` restructure (R8) | medium | low–medium (layer order) | 4–5 commits |
| **B6** | `apps/server` composition and website renderer (R9, R11) | medium | low (snapshots in B0) | 4 commits |
| **B7** | Outbox and worker readability (R10) | medium-low | low | 3–4 commits |
| **B8** | Frontend shared helpers (F2) | medium | low | 5–6 commits |
| **B9** | Frontend feature folders: users, roles, catalog admin (F1, F3, F4) | high | low–medium | 8–10 commits |
| **B10** | Route facts and shell (F5, F6); optional i18n (F7); housekeeping (F8); e2e flows (T4) | medium | medium (entry chunk) | 5–7 commits |
| **B11** | Operator scripts library, DEMO restore parity, image pins, Taskfile split, Terraform hygiene (I1–I7) | high for operations | medium (Windows branch, DEMO untested in CI before B0) | 8–10 commits |
| **B12** | Test organization: `test-support`, `tests/<name>/main.rs`, sleeps, hashing cost, CI migrate (T1–T3, T5) | medium | low | 5–6 commits |
| **B13** | Switch fitness checks from advisory to ratchet (section 16) | guards the result | low | 1–2 commits |

Recommended order of value if the owner wants a shorter phase: **B0 → B1 → B2 → B3 → B8 → B9 →
B11 → B13**, deferring B4–B7, B10 and B12.

## 11. Dependency order between batches

```
B0 ──► B1 ──► B2 ──► B3 ──► B4 ──► B5 ──► B6 (renderer part)
 │             └──────┴──► B12 (harness after module APIs settle)
 ├──► B7 (independent)
 ├──► B8 ──► B9 ──► B10
 ├──► B11 (needs B0's DEMO plan step and Windows job)
 └────────────────────────────────────────────────► B13 (last)
```

- B1 before B2/B3 so identity and catalog code is not moved twice.
- B2 and B3's catalog part can run in parallel worktrees (disjoint files); only the orchestrator
  integrates.
- B4 after B3 (imports settle) and before B5 (conversion code shrinks first).
- B6's renderer part after B4 (labels match on enums); `config.rs`/`database.rs` any time after B0.
- B8 before B9 (features use the shared helpers); B10 last on the frontend (entry-chunk risk).
- Defect fixes D1–D18 are independent and may land before the related batch (preferred for D1, D2,
  D3, D5).

## 12. Risk assessment

| Risk | Where | Likelihood | Impact | Mitigation |
|---|---|---|---|---|
| Authentication timing or throttle order changes | B2 (`auth/`) | low | high | move-only commits; line-by-line review of reservation order; throttle tests named in R4 |
| Idempotent replays fail after a serde change | B1, B4 | medium | high (24 h of receipts) | receipt round-trip test with JSON recorded before the change; serde names fixed |
| Lock order or row locks differ after `require_all` | B3 | low | high | same lock calls in the same order; concurrency tests (`dominance_checks_lock_the_targets_roles`, catalog permission tests) |
| gRPC layer order changes | B5 | low | high | `serve_with` diffed layer by layer; web-security and detach tests; gRPC-Web smoke |
| SEO output changes | B6 | low | medium | HTML snapshot tests added in B0 |
| Public entry chunk grows | B8–B10 | medium | medium | `check:bundle` per commit; public product chunk recorded |
| Screenshot or a11y regressions | B8–B10 | low | medium | `E2E_SCREENSHOTS=1` review against approved references in both themes |
| Windows-only ACL code breaks silently | B11 | medium | high (secret files) | Windows CI job added in B0 before moving the code |
| DEMO operations break (no CI coverage today) | B11 | medium | high | DEMO `init`+`plan` CI step (B0); full cycle on `-Instance verify` on the owner machine; never on `default` first |
| Terraform resource replacement | B11 | low | high | no address changes; `terraform plan` shows no changes for DEV and DEMO `default` |
| Test count silently drops during splits | B12 | low | high | test inventory diff (names and count) before/after |
| Uncommitted owner edits overwritten | all | low | medium | the three BOM-stripped `Cargo.toml` files in the working tree are preserved; never `git reset`/`clean` |

## 13. Expected changes to public interfaces

- **None** to protobuf contracts (`buf breaking` against `main` stays clean), gRPC/HTTP semantics,
  database schema, applied migrations, authentication, authorization, session semantics, product data,
  object-storage keys, public URLs, SEO output, Terraform resources or Task names.
- **Internal Rust APIs (workspace-only)**: identity narrows its public surface (R6); catalog and
  transport import from `identity::access`; `database` gains `audit`, `command`, `error`;
  `application` gains `command!`. All callers are inside the workspace and change in the same commit.
- **Frontend module paths**: files move into `features/*`; route paths, component behaviour and the
  i18n keys used by the UI stay (F7 renames keys only if chosen, compiler-checked).
- **Operator scripts**: same commands and parameters; DEMO restore gains DEV's safety checks (I2, a
  deliberate behaviour change, announced in its commit and in `docs/deployment/demo.md`).

## 14. Regression test strategy

For every commit: the gates in AGENTS.md (`cargo fmt`, Clippy `-D warnings`, `cargo test --workspace
--all-features` with PostgreSQL, Buf lint/build/generation, `task lint:web`, vitest, build,
`check:bundle`, Terraform fmt/validate). For every batch additionally:

| Batch | Extra verification |
|---|---|
| all Rust batches | test inventory: `cargo test --workspace --all-features -- --list` names and count unchanged (only additions) |
| B1, B4 | receipt round-trip test; transport-grpc suites |
| B2 | throttle and session tests named in R4; Playwright `session.spec`, `login` |
| B3 | catalog and identity authorization suites; transport `catalog_permissions_are_enforced_on_every_request` |
| B5 | gRPC-Web, reflection, health and gRPCui smoke (`task grpc:smoke`) |
| B6 | website HTML snapshots; DEMO smoke (canonical, noindex, cache headers) on `-Instance verify` |
| B7 | all 23 foundation tests; infrastructure job outbox checks |
| B8–B10 | Playwright + axe in both themes with `E2E_SCREENSHOTS=1` reviewed; `check:bundle`; public chunk sizes |
| B11 | CI infrastructure job; DEMO plan step; Windows job; owner machine: `task demo:plan` no changes for `default`, DEV plan exit 0, full cycle on `-Instance verify` |
| B12 | test inventory diff; `task test:security`, `task test:integration` |

Real PostgreSQL integration tests, Garage verification (infrastructure job and web-e2e), IAM/PBAC
tests, Playwright with axe, infrastructure smoke and backup/restore verification all stay required.
No test is removed; moved tests keep their names.

## 15. Estimated implementation scope

| Area | Files touched | Lines moved | Lines removed (est.) |
|---|---|---|---|
| Rust (B1–B7) | ~45 | ~6 000 | 600–900 |
| Frontend (B8–B10) | ~45 | ~2 300 | 300–500 |
| Infrastructure (B11) | ~15 | ~900 | 250–350 |
| Tests (B12) | ~12 | ~4 000 | 150–250 |
| Fitness (B0, B13) | ~8 new | — | — (+400 new) |

About 60–80 commits. At the project's recent pace each batch is one to three working sessions; B1, B2,
B9 and B11 are the largest. These are estimates, not commitments, and will be re-measured after B1.

## 16. Architecture fitness checks

Principle: measure first, ratchet second, hard-fail only where the signal is exact. Every check runs
inside a job that already exists, off the critical path (contracts-and-web finishes in 0.6 min while
web-e2e takes 4.7 min), so CI wall clock does not grow — consistent with the 05.3 CI optimization.

| # | Check | Tool | Job | Mode at introduction | Cost |
|---|---|---|---|---|---|
| F1 | File-size ratchet: authored files stay under their category threshold (section 3 of the brief) or under their recorded baseline | `scripts/fitness/size.ts` (Bun, `git ls-files`, no dependency) + `scripts/fitness/baseline.json` | contracts-and-web | Fail on a **new** file over threshold or a baselined file growing > 5 % without a baseline update in the same commit; advisory otherwise | < 1 s |
| F2 | Rust function length and cognitive complexity | Clippy `too_many_lines` (60) and `cognitive_complexity` (25) via `clippy.toml`; existing offenders carry `#[expect(clippy::…, reason = "…")]` | rust (existing Clippy step) | Fail for new code (Clippy already runs `-D warnings`); the `expect` disappears when a function is refactored | 0 s |
| F3 | Rust argument count | Clippy `too_many_arguments` (default 7) | rust | already enforced | 0 s |
| F4 | TS complexity, component length, nesting, parameters | oxlint `complexity` 15, `max-lines-per-function` 150, `max-depth` 4, `max-params` 4 in the existing config, per-file overrides for the 9 current offenders | contracts-and-web (`bun run lint`) | Fail for new code | 0 s |
| F5 | Crate dependency direction: module crates never depend on `transport-grpc` or `apps/*`; `shared-kernel`, `application`, `database` depend on no module; cross-module imports only through `identity::access` | `scripts/fitness/crates.ts` over `cargo metadata --no-deps` + ast-grep rule on `use vietstar_identity::` | rust | Fail (exact) | 1 s |
| F6 | Domain purity: `domain.rs`/`domain/` import no `sqlx`, `tonic`, `axum`, `object_store`, `aws_sdk_s3`, `reqwest` | ast-grep rule in `sgconfig.yml` | rust | Fail (exact) | < 1 s |
| F7 | Frontend layering and cycles: `packages/ui` never imports the app, generated clients or Connect-Query; features import each other only through `index.ts`; `router.tsx` never imports `features/shell`; no import cycles | ast-grep rules + `scripts/fitness/imports.ts` | contracts-and-web | Fail (exact) | < 1 s |
| F8 | Public surface: `packages/ui` exports and Rust `pub` item counts per module | `scripts/fitness/exports.ts` | contracts-and-web, rust | Advisory: diff in the job summary | < 1 s |
| F9 | Unused dependencies | 20-line script checking each declared Rust dependency is referenced (no `cargo-machete`/`udeps` download); Bun `knip` not adopted (heavy) | rust | Advisory for a month, then fail | < 1 s |
| F10 | Duplicate blocks | the normalized-window scan used in this audit, ported to Bun; excludes generated code, dictionaries and tests | contracts-and-web | Advisory only (similarity ≠ shared responsibility, section 7) | 2 s |
| F11 | Bundle growth | existing `check:bundle` (212 000 B gzip, Radix out of the public entry) | contracts-and-web, Docker build | hard gate, kept | existing |
| F12 | Generated-code drift | existing Buf generation diff | contracts-and-web | hard gate, kept | existing |

Not adopted: SonarQube, CodeScene, dependency-cruiser, jscpd, lizard, cargo-modules (new services or
downloads for signals the compilers and linters already give), and any hard duplicate-code gate (false
positives on SQL column lists, view structs and test arrange blocks).

Ratchet policy:
1. B0 records today's offenders in `baseline.json` and as reasoned `#[expect]`/oxlint overrides
   (section 20).
2. A new file or function over the threshold fails CI; the fix is to split it or to add a reasoned
   exception in the same commit, visible in review.
3. A baselined file may not grow more than 5 % without updating its entry and giving a reason.
4. Each refactoring batch deletes its entries; the baseline only shrinks.
5. The job summary prints totals (files over threshold, functions over threshold, exceptions left) on
   every run.

## 17. Permanent AGENTS.md rules (proposed text, applied in B0 after approval)

```markdown
## Maintainability is part of the Definition of Done

- Before adding code, read the module you are changing and its neighbours: follow the existing slice
  layout (`commands/`, `queries/`, `admin/…` in Rust; `features/<area>/` in the web app) instead of
  appending to the largest file.
- Respect the boundaries: domain types never import SQLx, Tonic, Axum or object storage; application
  handlers orchestrate authorization, transactions and use cases; SQL stays in the module's
  infrastructure code; transport code maps protocols only. Other modules use identity only through
  `identity::access`.
- Reuse what exists: the shared command pipeline, SQL error mapping and audit helper in `database`,
  the `command!` macro, transport `convert.rs`, the frontend's confirm dialog, cursor pagination,
  filter select, idempotency `run`, and the test-support crate. Extend a shared helper rather than
  copying it; do not introduce speculative base classes or generic frameworks.
- Keep files cohesive and functions focused. Thresholds in `scripts/fitness/baseline.json` are review
  signals: a file or function over them needs either a split along a real responsibility or a written
  reason in the same change. Never split only to satisfy a number, and do not fragment a coherent
  module into many tiny files.
- Before extending a file over its threshold, say why the new code belongs there.
- Preserve contracts and behaviour: protobuf, API semantics, schema, applied migrations,
  authentication, authorization, sessions, URLs and SEO output do not change in a refactor. Mechanical
  moves and logic changes go in separate commits; defects found while refactoring are fixed and
  reported separately.
- Every behaviour change and every bug fix comes with a regression test; moved tests keep their names.
- Explain justified exceptions in the code (`#[expect(…, reason = "…")]`, an oxlint override comment)
  or in the baseline file, never silently.
- The architecture fitness checks in CI are part of the gate; do not weaken them to pass.
```

## 18. Acceptance criteria (for the eventual implementation)

1. All five CI jobs and the release workflow green after every batch; no `continue-on-error`, no added
   retries, no test removed.
2. Test inventory: Rust test names and count ≥ the B0 baseline (130 tests today, 29 result lines in
   CI), vitest ≥ 55, Playwright ≥ 25, all in both themes with axe.
3. `buf breaking` against the pre-phase commit is clean; `terraform plan` shows no changes for DEV and
   DEMO `default`; the DEMO smoke (26 checks) passes on a verification instance after B6 and B11.
4. Public entry ≤ the B0 measurement (193 241 B gzip) and the public product chunk ≤ its B0 size.
5. Metrics after the planned batches:
   - no production Rust file over 500 code lines without a recorded exception (today: 10);
   - no production Rust function over 60 lines without a reasoned `expect` (today: 21), and none over
     cognitive complexity 25 (today: 7);
   - no React component over 150 lines (today: 4) or over complexity 15 (today: 5) without an override;
   - no operator-script helper defined in more than one script (today: about 19), and each entry
     script holds only parameters, dispatch and environment-specific actions;
   - command pipeline, SQL error mapping and test harness exist once.
6. F1–F7 are hard gates (ratchet), F8–F10 publish advisory reports; the baseline file has fewer
   entries after each batch.
7. AGENTS.md contains the rules of section 17.
8. Defects D1–D18 are either fixed with a regression test or explicitly deferred by the owner.

Passing tests alone does not satisfy these criteria; the metrics and boundary checks must hold too.

## 19. Before-and-after measurement strategy

- Baseline: this document (commit of this plan, code at `0909cc8`).
- Tools: tokei 15 per-file code lines with the category rules of section 3.1; ast-grep function and
  `impl` spans; Clippy complexity lints (same thresholds); oxlint complexity rules (same config); the
  import-cycle and duplicate scans; `cargo metadata` dependency graph; test inventories. B0 turns these
  into `scripts/fitness/*.ts` so the same numbers come out of CI.
- After each batch: rerun and append a row per batch to a "Progress" table at the end of this file
  (files over threshold, functions over threshold, cognitive offenders, duplicate groups, exceptions
  remaining, test counts, bundle sizes, CI wall clock).
- Final report: before/after table for the 30 files of section 4 and the function list of section 3.2,
  with commit hashes and CI run URLs.
- CI time: the fitness steps are measured in the first runs; target ≤ +10 s in contracts-and-web and
  0 s on the critical path (web-e2e).

## 20. Justified exceptions

| ID | Item | Why it stays as is |
|---|---|---|
| E1 | `Identity` and `Catalog` facades | not god services: each method parses and dispatches to one `CommandHandler` per command; the facade is the module's public API |
| E2 | `identity/src/policy.rs` (407) | cohesive authorization core; splitting scatters lock-order reasoning |
| E3 | `identity/src/password.rs` (426, 168 raw lines tests) | one responsibility (hashing policy, common-password check, rehash); tests belong next to it |
| E4 | `identity/maintenance.rs::sync_permissions` (118 lines) | one linear transaction with deliberate lock order; extraction would hide the sequence |
| E5 | outbox `deliver` and `claim` SQL | the statement order is the safety property; covered by 23 foundation tests |
| E6 | `catalog/src/media.rs` (304, 104 raw lines tests) | cohesive media store adapter |
| E7 | `apps/admin/src/main.rs::run` (95 lines) | a CLI subcommand match; splitting adds indirection only |
| E8 | `.github/workflows/ci.yml` (344) | five required jobs with explained steps, under the 400-line review threshold; splitting into reusable workflows would hide the gate |
| E9 | `transport-grpc` depending on all modules | acceptable at two modules; R8's per-module folders make a later split mechanical |
| E10 | Generated protobuf (TypeScript in `gen/`, Rust in `OUT_DIR`) | generated; size is not a defect (Clippy's long generated functions excluded) |
| E11 | i18n dictionaries (~600 lines each) | data, key-synced by test; `vi` intentionally in the entry chunk |
| E12 | Integration scenario tests over 60 lines (26 functions) | each is one end-to-end security scenario; readability comes from each binary's `harness` module (T1 was not adopted, see §21), not from splitting scenarios |
| E13 | `ProductForm` fields inline | extracting fields would require passing a typed form instance around; validators and the specifications field are extracted instead |
| E14 | `RoleAssignmentsPanel`/`DirectGrantsPanel` kept separate | similar shape, different data, gating and labels |
| E15 | Terraform `application` module's 24 explicit arguments; separate `tailnet`/`cloudflare-tunnel` roots; DEV state in the git-ignored repo directory | explicit plans are easier to inspect than grouped objects; independent lifecycles |
| E16 | Playwright one worker, `website` project first | shared database and sign-in throttle; two workers measured slower (05.3) |
| E17 | `packages/ui` primitives unused by the app (`Dialog`, `Drawer`, `Tooltip`, `Spinner`, `Kbd`, …) | design-system building blocks used internally or reserved for the design contract |
| E18 | `shutdown_signal`/`log_filter` copied in three binaries | a few lines each; a shared crate would cost more than it saves |

Current offenders to record in the B0 baseline (removed batch by batch):
- Rust functions over 60 lines (production): `render.rs:144, 392`, `transport-grpc/lib.rs:100`,
  `auth.rs:126, 426`, `identity/maintenance.rs:44, 218`, `server/main.rs:24`,
  `identity_config.rs:119, 201`, `catalog/commands.rs:191, 701`, `admin/main.rs:119`,
  `worker/main.rs:52, 203`, `catalog/maintenance.rs:83`, `policy.rs:179`, `outbox/store.rs:342`,
  `outbox/worker.rs:197, 306`, `website/mod.rs:392` (21).
- Rust cognitive complexity over 25: `worker/main.rs:203` (61), `:140` (29), `outbox/worker.rs:306`
  (38), `:270` (31), `identity_config.rs:201` (33), `:119` (26), `catalog/maintenance.rs:83` (31) (7).
- TypeScript: `ProductForm`, `RoleForm`, `ProductEditor`, `ContactForm` (length); `ProductEditor`,
  `RoleForm`, `ProductsTable`, `ProductPage`, `describeUserAgent` (complexity); `lib/transport.ts:91,
  93` (parameters) (9 entries).


## 21. Formal plan updates at the Final Closure

Six targets of this plan were delivered differently or not at all. Each was re-checked against the
code at the Final Closure; files were not moved only to match the plan, and no abstraction was added
without a second user. These decisions replace the corresponding targets above.

| ID | Plan target | Delivered | Decision and reason |
|---|---|---|---|
| U1 | F4: `features/catalog/shared/{catalog.ts, product-detail.tsx, product-status.tsx}` | `lib/catalog.ts` and `lib/catalog-codes.ts`; `components/catalog/{product-detail, product-card, contact-actions, contact-details}.tsx`; admin code in `features/catalog/admin/` | **Plan updated.** These modules serve the public website (`pages/site`), the router in the entry chunk (search validation through `lib/catalog-codes.ts`) and the admin feature. Under `features/catalog` the public site and the entry chunk would depend on the admin feature folder, whose `index.ts` is the only allowed entry for other features, and a barrel mixing admin pages with public pieces is the bundling risk F4 names. `product-status.tsx` was admin-only and moved to `features/catalog/admin/` at the closure. |
| U2 | F4: phone rule in a new `site-contact-validation.ts` | `isContactPhone` in `lib/validation.ts`, beside the e-mail and map rules, tested in `lib/validation.test.ts` against the server rule (`SiteContact::parse`) | **Plan updated.** The three contact rules mirror one server parser and now have one owner; a one-function file next to the page would split them again. |
| U3 | F5: permissions and destinations from one `navigation.ts`, including the router | `features/shell/navigation.ts` feeds navigation, quick search, dashboard links and breadcrumbs; `router.tsx` keeps `gated(code, Page)` around `auth/require-permission.tsx` | **Plan updated.** `navigation.ts` imports Lucide icons and lives in the authenticated shell, which the fitness rule keeps out of the entry chunk (`router.tsx` must not import `features/shell/`). Create and edit routes are not navigation destinations either. The gate is UX only; the server authorizes every call. |
| U4 | F7: fold `ui.<feature>` keys into feature roots | Unchanged: one `ui.*` tree, key-synced by `i18n.test.ts` | **Dropped from 05.4.** The plan marked it optional and low priority; it is a mechanical rename across every screen and the E2E specs with no behaviour change, and the Final Closure excludes another broad refactoring cycle. Revisit when a feature's keys are reorganised anyway. |
| U5 | T1: `crates/test-support` shared by the identity, catalog and transport tests | Each test binary keeps its own `harness` module (T2's one-binary layout) | **Not adopted.** What is identical is about 25 lines (`Mailbox` with its `MailSink`, the anonymous context, two password constants). The rest differs: identity's mailbox has `count`/`last`/`wait_for` for reset and activation flows, catalog wires `Identity` + `Catalog` + `MediaStore`, transport starts a gRPC server. A crate would add a workspace member, a public surface and a dependency edge for that, and carry identity-only helpers into the others (AGENTS.md: extract only shared behaviour). Reconsider when a third module needs the same fixtures. |
| U6 | I2: one shared `PostgresRestore.ps1` for DEV and DEMO | DEV: `local/postgres.ps1` restores a dump into a disposable database and compares migration checksums, schema, per-table digests and sequences. DEMO: `demo/backup.ps1` restores database and objects into disposable containers, checks the backup against the release image's migrations (D2) and compares its manifest | **Plan updated.** The drift I2 reported (DEMO had no compatibility check or recovery) is closed by D2. The two procedures restore different things into different targets, so a shared library would share little beyond `pg_restore` itself; both keep their own verification. |

---

## Appendix: commands used for the baseline

```text
tokei -o json $(git ls-files)                                    # per-file code lines
ast-grep scan --inline-rules '{kind: function_item | impl_item}' --json apps crates
ast-grep scan --inline-rules '{kind: function_declaration | arrow_function | method_definition}' apps/web/src packages
CLIPPY_CONF_DIR=<dir with cognitive-complexity-threshold=15, too-many-lines-threshold=60,
                 too-many-arguments-threshold=5> cargo clippy --workspace --all-targets --all-features \
  -- -W clippy::cognitive_complexity -W clippy::too_many_lines -W clippy::too_many_arguments
bun x oxlint -c <config: complexity 15, max-lines-per-function 150, max-depth 4, max-params 4> src
cargo metadata --format-version 1 --no-deps                      # internal dependency graph
git log --format= --name-only                                    # change frequency
```

The audit scripts (classification, function spans, duplicate and cycle scans) were scratch tools; B0
ports them into `scripts/fitness/` so CI reproduces these numbers.
