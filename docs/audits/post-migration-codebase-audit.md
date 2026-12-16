# Vietstar One: post-migration codebase audit

- **Scope:** `main` at `e2d9353` (2026-12-15), compared with the last Rust/React `main`, `213da57`.
- **Kind:** read-only. No application code, infrastructure, database, branch or worktree was changed. Nothing was
  deployed or merged.
- **Files written:** the five documents under `docs/audits/`, none of them committed.

Companion documents:

- `post-migration-findings.md`: the findings register (48 findings with IDs, evidence, effort and risk).
- `post-migration-architecture.md`: diagrams reconstructed from the code.
- `post-migration-simplification-plan.md`: the remediation batches and their outcome.
- `post-migration-source-metrics.json`: machine-readable metrics, with a `remediation` section measured after the
  batches by the same method.

**Remediation (2026-12-16).** This document describes the code at `e2d9353` and is not rewritten. The batches B1 to
B11 that followed are summarised in the plan's [Outcome](post-migration-simplification-plan.md#outcome-2026-12-16),
and each finding in the register ends with a **Status** line: fixed, verified false positive, accepted trade-off,
deferred with justification, or blocked by an owner decision, with the pull request and the evidence. When this was written, #26, #27
and #29 were merged (`8314ce1`, `2a18615`, `ab1fbf7`) and #28 and #30 to #34 were open.

**Evidence conventions.**

- **Verified:** read in the code, or reproduced by a command during this audit.
- **Suspected:** plausible from the code but not reproduced.
- **Judgement:** an assessment, not a measurement.
- **Measured** and **recorded** are kept apart. Measured means taken during this audit (2026-12-15). Recorded means
  taken from earlier documents, chiefly `docs/plans/phase-05.6-benchmarks.md`, and not re-measured.
- **Method.** Three read-only review passes (backend, frontend, infrastructure/CI/tests) ran in parallel. Their key
  claims were checked again against the source before they were used. Graphify was not used as evidence.

---

## 1. Executive summary for the owner

### Overall health

The codebase is **correct, well tested, and stricter than most**. No P0 defect was confirmed.

- Every .NET suite passed on disposable resources: 323 tests, 0 failures, 0 skips (section 15).
- Compiler and lint settings are strict, with warnings as errors.
- The command pipeline is genuinely single-path and atomic.
- Security design follows the approved decisions: Keycloak authenticates, PBAC is recomputed from the database on
  every request, and tokens stay on the server.

It is **not simpler than the Rust/React code it replaced**, and that is the owner's real concern.

- The backend was ported crate for crate. It is the same size as the Rust backend without its website: 16,636 lines
  against about 16,039.
- It keeps the Rust infrastructure: the outbox engine, byte-compatible receipts, an environment-variable settings
  reader, and a "detach layer".
- EF Core describes the schema, while hand-written SQL does the work (85 `Sql()` calls, 1 `SaveChanges`).
- The frontend re-creates TanStack Query and React's patterns in Angular syntax.
- Authored lines grew 17 % overall (60,926 → 71,385). Runtime memory grew about 4× (216 → 848 MiB idle).

### Migration completion

- **Functionally complete.**
  - Legacy code is removed (`ab04da3`).
  - The parity matrix has 71 rows with evidence. 18 sampled rows were checked: every cited test exists and asserts
    the claim.
  - DEMO runs the new stack (fresh, empty DEMO as decided on 2026-12-15).
- **Not finished operationally.**
  - Release publishing on `main` is failing; the fix is open as PR #21.
  - DEMO runs images built on the laptop, not published digests (REL-01).
  - The Rust rollback-compatibility layer is still in the code and the rules (ARC-03).
  - AGENTS.md still says DEMO runs Rust (DOC-01).

### Does the architecture match the approved decisions?

Mostly yes.

**Matches:**
- Mediator is the only dispatcher.
- There is exactly one authorizer per request.
- Only the pipeline, the outbox and the migrator control transactions; architecture tests enforce it.
- Modules are isolated.
- Keycloak is used as a BFF, with `(issuer, subject)` mapping and file-only Keycloak credentials.
- NG-ZORRO is the staff UI library, and the design tokens are shared.

**Deviates:**
- Audit records are written by each handler, not by the pipeline (ARC-04).
- Staff screens use a second set of primitives beside NG-ZORRO (WEB-02).
- A UI selector offers permission scopes the server rejects (ARC-09). AGENTS.md forbids presenting unimplemented
  operations.
- One credential passes through Terraform and a container environment (SEC-03).
- The Vite+ override puts the Angular build on a Vite fork (DEP-02).

### Source size

| Group | Rust/React `213da57` | .NET/Angular `e2d9353` | Change |
|---|---|---|---|
| Backend production | 17,865* (incl. 1,826 website) | 16,636 | −7 % (about +4 % without the website) |
| Backend tests | 9,364* | 9,807 | +5 % |
| Web app incl. UI package | 14,555 | 16,013 | +10 % (absorbed the Rust-rendered website) |
| Keycloak theme | — | 4,786 | new |
| Infrastructure (Terraform, Docker) | 2,415 | 3,983 | +65 % |
| Build and operator scripts | 7,773 | 9,044 | +16 % |
| All authored lines | 60,926 | 71,385 | +17 % |

\* Rust inline `#[cfg(test)]` modules (2,779 lines) are moved from production to tests. Section 3 gives the method.

### Major problems, by kind

- **Security:**
  - SEC-01 (P1): sign-out does not end the server-side session when Keycloak is unreachable and the session is due for
    refresh. This is a narrow regression against the Rust behaviour.
  - SEC-02: IdP-initiated revocations have no audit record.
  - SEC-03: the tunnel token is in Terraform state.
  - SEC-04: a dead native-session authentication path remains.
- **Architecture:**
  - ARC-01: Rust infrastructure was ported instead of replaced.
  - ARC-02: EF Core is a schema mirror over hand-written SQL.
  - ARC-04: audit is a convention, not something the pipeline enforces.
  - ARC-05: client cancellation is ignored.
- **Duplication:**
  - Two schema sources: legacy SQL plus the EF model.
  - Two or three UI primitive sets.
  - Three form patterns.
  - Two JavaScript formatters.
  - The request-scope dispatch is written six times.
  - Backup helpers exist in three copies.
  - Images are built two or three times per pipeline.
- **Over-engineering:**
  - A 590-line query cache clone (WEB-01).
  - 574 lines of multi-tab session machinery (WEB-05).
  - A Rust-grade outbox engine for one consumer type.
  - A custom settings system (ARC-08).
  - Speculative permission scopes (ARC-09).
- **Unnecessary abstractions:** `IReceiptCodec<>` resolved by service locator, `IRequestContext`, the 2-file
  `Vietstar.Hosting` project, and unused EF contexts.
- **Obsolete implementations:**
  - The rollback-compatibility layer: legacy SQLx baseline, `_sqlx_migrations` fabrication, legacy password import,
    password and throttle tables.
  - Six deprecated RPCs and the native bearer sessions.
  - The dead Terraform `application` module.
  - An unused Caddyfile template that is still tested.
  - The stale Vite origin.
  - React-era E2E selectors.

### Test and verification status

All .NET suites pass locally. The fitness checks pass. The last CI run on `main` passed every job. The frontend unit
tests, E2E, theme tests and Terraform checks were **not** re-run locally (section 15.4 explains why); for those, the
historical CI result is reported separately. One assertion was weakened by the migration: the E2E `settle()` wait
(WEB-03).

### Top 10 recommended simplifications (remove first)

1. Fix sign-out revocation, and merge PR #21 so DEMO runs published digests (SEC-01, REL-01).
2. Correct AGENTS.md and the stale operating documents (DOC-01).
3. Delete dead code and unused pins: seven NuGet versions, FsCheck, `Money`, the native sessions, the Terraform
   `application` module, the unused Caddyfile and NG-ZORRO styles (DEP-01, ARC-10, SEC-04, INF-01, INF-02, WEB-07).
4. With the owner's decision, retire the Rust compatibility layer and squash the migration baseline (ARC-03, ARC-16).
5. Pick one persistence rule: EF for writes and simple reads, or SQL-first with EF only as the migration model.
   Remove the unused contexts either way (ARC-02).
6. Shrink the custom query cache to keyed `resource()` loaders and a page-token stack, after giving it direct tests
   (WEB-01).
7. Use NG-ZORRO for staff selects, menus, drawers and loading states, and one form pattern (WEB-02, WEB-04).
8. Replace the hand-written settings reader with `IConfiguration` + Options, and fold `Vietstar.Hosting` away
   (ARC-08, ARC-12).
9. Drop the Vite+ override, use one formatter, and build each image once per pipeline (DEP-02, CI-01).
10. Merge the six request-scope copies into one helper per host, and move IdP revocations into audited commands
    (ARC-07, SEC-02).

### Remediation scope and recommendation

- **Estimated scope:** about 3–5 weeks of focused work for B1–B10 in the simplification plan, plus an optional
  authentication spike. The expected result is 2,700–4,200 fewer authored lines.
- **Recommendation: keep feature development paused** until B1–B4 are done (correctness, security, documents, tests,
  dead code; about 1–1.5 weeks).
- Phase 06 can start after B1–B4 if the owner accepts the remaining debt knowingly. Otherwise start it after B5–B8.
  Adding a module now would copy today's patterns (per-handler audit, SQL-plus-EF, the custom query cache) into more
  code.

---

## 2. Repository state

| Item | Value (verified) |
|---|---|
| Current branch | `main` |
| HEAD | `e2d9353e750c0078d25f3c0c5dda58c651d4b376`, "Merge pull request #20 from KietPham-VN/feat/demo-cutover" |
| Migration baseline | `213da57` (PR #15, last Rust/React `main`; parent of the first .NET commit `ef967b1`, 2026-12-14 00:31 +07) |
| Commits since baseline | 122 (`git rev-list --count 213da57..HEAD`); 9 first-parent merges since 2026-12-13 |
| Diff since baseline | `git diff --shortstat 10d6ef3 HEAD`: 1,033 files changed, +65,594 / −44,598 |
| Uncommitted changes | `.gitignore` (+`/target/`), the owner's; plus the five audit documents |
| Open pull requests | #21 `fix(docker): keep restored NuGet packages in the backend build layer` (`fix/release-nuget-cache`, CI green) |
| CI on `main` | Last `CI` run passed all 13 jobs. Last `Release images` run **failed** (NETSDK1064 in the backend publish; 3 of the last 4 failed). See REL-01 |
| Worktrees | 15: the main checkout, 2 in an old session's scratchpad, 12 under `D:\Projects\vietstar-one-worktrees`. All on branches merged into `main` except `fix/release-nuget-cache` (PR #21). None has uncommitted changes |
| Local branches not merged | `fix/release-nuget-cache` (1 ahead), `phase-05.5-attempt1` (5 ahead, an abandoned attempt) |

### 2.1 Migration batch progress

According to `docs/plans/phase-05.6-migration-progress.md`, checked against `git log`:

- **M0–M8 are complete.** M0 foundation, M1 EF mapping, pipeline and transport, M2 identity, M3 outbox, worker and
  admin, M4 catalog, M5/M6 Angular and theme, M7 images, Terraform, candidate stack, E2E, drills, M8 security gaps,
  legacy removal and docs.
- **After M8:**
  - PostgreSQL 18.7 pin (PR #18).
  - Performance work: SSR page cache and prepared statements (PR #17).
  - DEMO cutover (PR #20), applied to a fresh DEMO.

### 2.2 Incomplete work and temporary implementation

| Item | Kind | Evidence | Finding |
|---|---|---|---|
| Release publishing | Incomplete | Release runs failing; DEMO on local images | REL-01 |
| Rust rollback compatibility | Temporary, became permanent | Legacy tables and columns, SQLx adoption, password import | ARC-03 |
| Deprecated RPCs and native sessions | Temporary compatibility | `auth.proto:21-44`, `CallerAuthenticator.cs:59-62` | ARC-16, SEC-04 |
| Branch/Warehouse/Resource scopes | Speculative feature | `access.ts:38-87`, `Features/Shared.cs:8-18` | ARC-09 |
| Progress log "Pending / next action" | Stale record | Lists finished work | DOC-02 |
| Known flaky test | Open | `ProvisioningTests.Recovery_with_a_temporary_password…` | TST-02 |
| Keycloak image CVEs gated at critical | Temporary | progress log, open findings; `keycloak-theme.yml:31-39` | none (tracked by the owner) |

### 2.3 Legacy implementation still present

- **Tracked:** none in Rust or React. Compatibility code remains in .NET (ARC-03).
- **Untracked on the workstation (INF-05):** `crates/`, `deploy/`, `migrations/`, `packages/ui/node_modules`,
  `target/` (37 GB), and empty `tests/e2e` and `tests/integration`.

### 2.4 Changes outside the intended migration scope

These are judgement calls, each with evidence. The migration plan (`phase-05.6-dotnet-angular-migration.md`) asked
for parity, so all three were scope additions, though each is defensible:

- The SSR page cache and its internal revision endpoint were added after the migration, at the owner's request, for
  performance (WEB-10).
- PostgreSQL moved from 17.12 to 18.7 (PR #18). That was a separate, approved change.
- The multi-tab session machinery grew beyond parity, partly to stop E2E flakiness (WEB-05, commit `c1b04bf`).

### 2.5 Conflicting patterns from parallel agents

Five parallel worktrees were used (identity, catalog, web-angular, keycloak-theme, outbox-tests). Inconsistencies
traceable to that split:

- **Identity is SQL-only while Catalog uses EF LINQ (ARC-02).** Different worktrees.
- **Identity depends on Outbox; Catalog does not.**
- **The Keycloak theme has its own lockfile, Prettier and `vs-btn` button family** (DEP-02, WEB-02).
- **Different cancellation choices** between the gRPC services (`Execution.Token`) and the BFF HTTP endpoints
  (`RequestAborted`) (ARC-05).
- **The same request-scope dispatch** was re-implemented in six places (ARC-07).

No two competing implementations of one framework role were found. There is one dispatcher, one pipeline, one
authentication flow service and one query cache.

---

## 3. Source inventory

**Method.** `git ls-tree` plus `git cat-file` over each revision. Lines are physical lines. The exact rules are in
`post-migration-source-metrics.json` → `method`.

**Excluded from authored lines:**
- binaries;
- lockfiles: 9,715 lines at HEAD (`packages.lock.json` ×20 is 6,868 of them; `bun.lock` ×2 is 2,734);
- generated code: 8,055 lines at HEAD:
  - Protobuf-ES clients: 4,044
  - EF designer and snapshot files: 3,694
  - design-token outputs: 93
  - `kc.gen.ts`: 93
  - a test-inventory text file.

### 3.1 Current inventory (`e2d9353`)

| Group | Files | Lines | Production | Test | Generated | Avg lines/file | Largest files |
|---|---|---|---|---|---|---|---|
| Backend C# (`src`, `tests`) | 281 | 26,443 | 16,636 | 9,807 | 3,694 | 94 | `OutboxWorker.cs` 394, `OidcTests.cs` 398, `IdentityAccess.cs` 360, `TransportLayerTests.cs` 351 |
| Angular web (`apps/web`) | 186 | 16,013 | 11,168 | 4,845 | 0 | 86 | `user-access.ts` 385, `catalog-ui.ts` 373, `product-photos.ts` 360, `role-editor-page.ts` 305, `query.ts` 302 |
| Frontend packages | 5 | 436 | 374 | 62 | 4,137 | 87 | `design-tokens/src/generate.ts` 243 |
| Keycloak theme | 68 | 4,786 | 4,448 | 338 | 93 | 70 | `styles.css` 836, `messages_vi.ts` 499, `mocks.ts` 272 |
| Protobuf contracts | 14 | 916 | 916 | 0 | 0 | 65 | `identity/v1/*.proto` |
| Infrastructure (Terraform, Docker, config) | 64 | 3,983 | 3,728 | 255 | 0 | 62 | `modules/application/main.tf` 206 (dead) |
| Build and operator scripts | 72 | 9,044 | 7,371 | 1,673 | 0 | 126 | `demo.ps1` 894, `local.ps1` 465, `demo/backup.ps1` 433 |
| CI workflows | 6 | 770 | 770 | 0 | 0 | 128 | `ci.yml` 295 |
| Configuration | 17 | 690 | 690 | 0 | 0 | 41 | `Directory.Packages.props`, `angular.json` |
| Documentation | 47 | 8,304 | — | — | 131 | 177 | `phase-05.4-codebase-refactoring.md` 1,080 |
| Legacy Rust/React | 0 | 0 | — | — | — | — | (untracked folders only) |
| **Total** | **760** | **71,385** | 54,405 | 16,980 | 8,055 | 94 | |

**Dependencies:**

| Area | Count |
|---|---|
| NuGet central versions | 33 (7 unreferenced, DEP-01) |
| npm, `apps/web` | 23 runtime + 20 dev |
| npm, `apps/keycloak-theme` | 10 + 13 (separate lockfile) |
| npm, root | 4 dev |
| npm, `packages/api-client` | 1 |
| Toolchain (`mise.toml`) | 16 pinned tools |

### 3.2 Baseline inventory (`213da57`)

| Group | Files | Lines | Production | Test | Generated |
|---|---|---|---|---|---|
| Backend Rust (crates, apps/server, worker, admin) | 160 | 27,229 | 20,644 (17,865 with inline tests moved) | 6,585 (9,364) | 419 (insta snapshots) |
| React web (`apps/web`, `packages/ui`) | 206 | 14,555 | 10,856 | 3,699 | 0 |
| Frontend packages | 1 | 23 | 23 | 0 | 3,812 |
| Protobuf | 14 | 899 | 899 | 0 | 0 |
| Infrastructure | 43 | 2,415 | 2,236 | 179 | 0 |
| Build and operator scripts | 66 | 7,773 | 6,329 | 1,444 | 0 |
| CI | 2 | 623 | 623 | 0 | 0 |
| Configuration | 9 | 307 | 307 | 0 | 0 |
| Documentation | 35 | 7,102 | — | — | 131 |
| **Total** | **536** | **60,926** | 49,019 | 11,907 | 4,362 |

**Baseline dependencies:**

| Area | Count |
|---|---|
| Rust workspace dependencies | 22 |
| npm, `apps/web` | 12 runtime + 14 dev |
| npm, `packages/ui` | 9 + 6 |

### 3.3 Why the sizes moved

- **Backend about equal (−7 %).** The Rust server rendered the public website in-process (1,826 lines,
  `apps/server/src/website`). Angular SSR now does that. Without it, the C# backend is slightly larger than the Rust
  one. Framework adoption did not remove backend code, because the Rust subsystems were ported rather than replaced
  (ARC-01). The BFF/OIDC code (Server/Identity, about 1,200 lines) replaced the Rust password, Argon2 and reset code
  of similar size.
- **Web +10 %.** The Angular app absorbed the public website, previously rendered by Rust, and gained a 590-line query
  cache (WEB-01) and 574 lines of session machinery (WEB-05). `packages/ui` (React components) is gone. NG-ZORRO
  replaces most of it, but the `vs-*` primitives re-create part of it (WEB-02).
- **Keycloak theme +4,786.** This is new. 836 lines of CSS and 499 lines of message catalog are data and
  presentation, not logic.
- **Infrastructure +65 % and scripts +16 %.** Three new Terraform modules (backend, keycloak, web), a candidate
  environment, the Keycloak image, and candidate operator scripts. One dead module (206 + 130 lines, INF-01) and
  three copies of the backup helpers (INF-03) inflate this.
- **Tests +43 % overall** (11,907 → 16,980, or 15,128 with Rust inline tests added). The suites run against real
  PostgreSQL, Garage and Keycloak. This growth is wanted.

Fewer lines would not automatically be better. The judgement in section 17 rests on duplication and custom
infrastructure, not on the totals.

---

## 4. Actual architecture

The full diagrams, reconstructed from project references, composition roots, routes, Terraform and `docker ps`, are in
`post-migration-architecture.md`. Section 12 of that document lists where the documented architecture differs from
the actual one. In short:

- **13 production projects** with an acyclic graph that mirrors the 14 Rust crates and apps.
- **3 host composition roots**, each calling `AddMediator` with the same literal behavior list.
- **8 DEMO containers**: server, worker, web SSR, Keycloak, PostgreSQL, Garage, Caddy and a pause pod.
- **One BFF.** Tokens stay on the server. The browser holds one `__Host-` cookie.
- **One write path:** gRPC service → Mediator → validation → command transaction → handler.
- **Reads:** gRPC service → Mediator → validation → read-only snapshot → handler.
- **One outbox worker** delivers Keycloak provisioning.
- **Angular SSR** renders four public routes with a page cache. Staff routes render on the client with NG-ZORRO.

---

## 5. Technology adoption

Versions come from `Directory.Packages.props`, the `package.json` files, `mise.toml` and the image pins. Licenses are
those of the upstream projects as generally published. They were **not** read from package metadata in this audit.

| Technology | Version | Actual usage (verified) | Layer | Configuration | Replaces | Overlap or issue | License |
|---|---|---|---|---|---|---|---|
| ASP.NET Core | 11.0.1 (SDK 11.0.101) | Server host, minimal endpoints, hosted services | Host | `ServerApplication.cs` | axum/tower | Authentication used only for the OIDC callback; custom session layer (ARC-06); custom settings (ARC-08) | MIT |
| gRPC / gRPC-Web | Grpc.AspNetCore 2.85.0 | All RPCs; gRPC-Web for the browser; reflection and health | Transport | `GrpcTransportExtensions.cs` | tonic + tonic-web | Manual `auth.CallerAsync` per RPC; caller cancellation ignored (ARC-05) | Apache-2.0 |
| EF Core | 11.0.1 | Migrations; Catalog LINQ (14 uses); 1 `SaveChanges` | Persistence | `ModuleDbContexts.cs`, `*Configurations.cs` | sqlx | Mostly a schema mirror; unused Identity/Foundation contexts (ARC-02) | MIT |
| Npgsql | 11.0.0 | Data source; 85 `Sql()` + about 45 raw commands | Persistence | `DatabaseServiceCollectionExtensions.cs`, `DatabaseOptions.cs` | sqlx | Carries most data access | PostgreSQL |
| martinothamar/Mediator | 3.0.2 | Only dispatcher; source-generated; 27 commands, 22 queries | Application | `AddMediator` in 3 hosts | custom Rust dispatcher | None. Genuinely the single path | MIT |
| FluentValidation | 12.2.0 | Input validators via `ValidationBehavior` | Application | `AddApplicationModule` | Rust validators | Settings validated by hand elsewhere (ARC-08) | Apache-2.0 |
| Keycloak | 26.8.2 (image) | Authentication, account flows, mail, brute-force protection | IdP | `infra/config/keycloak`, `modules/keycloak` | Rust password, Argon2 and reset code | Argon2 parameters pinned to legacy values though accounts are reset (judgement) | Apache-2.0 |
| ASP.NET Core OIDC / BFF | 11.0.1 | Code + PKCE + PAR, query response mode, nonce re-check | Server | `IdentityServer.cs` | — | Non-authenticating default scheme workaround; sessions custom (ARC-06) | MIT |
| Angular | 22.3.3 | Standalone, zoneless, signals, strict templates | Web | `angular.json`, `tsconfig*.json` | React 19 | React patterns re-created (WEB-01, WEB-06) | MIT |
| Angular SSR | 22.3.1 | 4 server-rendered public routes; Express server; hydration | Web | `app.routes.server.ts`, `src/server.ts` | Rust-rendered website | Custom page cache (WEB-10, justified) | MIT |
| NG-ZORRO | 22.2.1 | Staff UI: button, table, tag, alert, select, tabs, checkbox, message | Web | `zorro.ts`, `zorro.less` | `packages/ui` | Second primitive set in staff (WEB-02); ~14 unused style imports (WEB-07) | MIT |
| Keycloakify Angular | keycloakify 11.16.4, @keycloakify/angular 22.1.2 | Login, account-action and email theme | IdP theme | `apps/keycloak-theme` | Rust login page | Own lockfile and formatter (DEP-02) | MIT |
| Tailwind CSS | 4.3.5 | Utilities on tokens; `vs-*` primitives | Web | `app.css`, generated `tailwind.css` | Tailwind (React) | Overlaps NG-ZORRO in staff (WEB-02) | MIT |
| Angular CDK | 22.3.3 | Dialog (confirm, drawer), Menu | Web | 4 files | Radix | Drawer and menu duplicate NG-ZORRO (WEB-02) | MIT |
| Angular ESLint | 22.8.0 (+ typescript-eslint 8.75.0) | `strictTypeChecked`, import rules | Tooling | `eslint.config.js` | ESLint (React) | None | MIT |
| Oxfmt | via vite-plus 1.10.0 | `vp fmt` for apps/web and packages | Tooling | root `vite.config.ts` | same (Phase 05.5) | Pulls a Vite fork into the Angular build; Prettier in the theme (DEP-02) | MIT |
| Vitest | 5.1.2 | Unit tests through `@angular/build:unit-test`, jsdom | Tests | `angular.json` | Vitest | Runs on the Vite+ fork (DEP-02) | MIT |
| Playwright | 1.66.0 | 31 E2E tests with axe on the candidate stack | Tests | `apps/web/e2e/playwright.config.ts` | Playwright | Root pins `^1.66.0` too; `settle()` weakened (WEB-03) | Apache-2.0 |
| xUnit | xunit.v3 4.0.4 | 244 test methods | Tests | `Directory.Build.targets` | cargo test | None | Apache-2.0 |
| ArchUnitNET | not installed | Removed on purpose; reflection plus IL scanner instead | Tests | `tests/Vietstar.Architecture.Tests` | — | Documented decision (progress log) | n/a |
| Roslyn analyzers | SDK, `AnalysisLevel` latest-recommended | Warnings as errors; Mediator MSG0001/MSG0005 as errors | Build | `Directory.Build.props`, `.editorconfig` | clippy | 8 rules disabled in `.editorconfig` (CA1062, CA2007, CA2000, …), all reasonable | MIT |
| Buf / Protobuf | buf 1.76.0, Google.Protobuf 3.37.0, protobuf-es 2.17.0 | Lint, breaking, generation for C# (Grpc.Tools) and TS | Contracts | `buf.yaml`, `buf.gen.yaml` | same | Deprecated RPCs kept (ARC-16) | Apache-2.0 / BSD-3 |
| OpenTelemetry | 1.21.0 pinned | **Not used.** No project references it | — | `Directory.Packages.props` only | Rust `observability` crate | Unused pin (DEP-01) | Apache-2.0 |

**Installed but barely or not used:**
- NuGet: JwtBearer, Mvc.Testing, Bcl.Cryptography, Options.DataAnnotations, the two OpenTelemetry packages, FsCheck.
- npm: about 14 NG-ZORRO component styles.
- `@ant-design/icons-angular` (2 files) next to `@lucide/angular` (24 files). Two icon sets, kept because NG-ZORRO
  needs its own icons.

**Compatibility issues:**
- The Vite+ fork against Angular's pinned Vite (DEP-02).
- Keycloak 26.8.2 limits PostgreSQL to 14–18 (recorded; that is why 19 was dropped).
- Keycloak's upstream image has fixable high CVEs, so the theme image is gated at critical.

---

## 6. Duplicate implementation audit

| # | Area | Implementations | Classification | Keep | Finding |
|---|---|---|---|---|---|
| 1 | CQRS dispatch | Mediator only | — (no duplicate) | Mediator | — |
| 2 | Validation | FluentValidation for requests; hand-written settings validation in 5 settings classes | Accidental duplication | FluentValidation, and Options validation for settings | ARC-08 |
| 3 | Repositories | `ProductStore`, `SessionStore` are module helpers, not generic repositories | Necessary separation | as is | — |
| 4 | Unit of work | `DatabaseSession` only | — | — | — |
| 5 | Transaction pipelines | Command and query behaviors; outbox engine; migrator | Necessary separation | as is | — |
| 6 | Schema description | Legacy SQLx files + EF model | Temporary migration compatibility, now debt | One EF migration history | ARC-02, ARC-03 |
| 7 | Authentication | Keycloak + BFF; custom session layer; dead native bearer path | Partly necessary; bearer path is confirmed debt | Keycloak + one session mechanism | ARC-06, SEC-04 |
| 8 | Session management | Server sessions table; browser session machinery (7 modules) | Server: necessary. Browser: partly unnecessary | Server sessions; minimal client handling | WEB-05 |
| 9 | Authorization | PBAC in the pipeline; some handlers re-check state-dependent rules; UI `can` checks in three places | Necessary (server); UI repetition accidental | Server PBAC + one UI permission source | WEB-08 |
| 10 | Angular auth services | One `AuthFlow`; user state in `AppShell` and `CurrentUser` | Accidental duplication (state) | `CurrentUser` | WEB-08 |
| 11 | Frontend stores / caching | Custom `QueryClient` (one store) + SSR page cache | Query cache: unnecessary abstraction (React port). Page cache: justified | Smaller query layer; page cache | WEB-01, WEB-10 |
| 12 | UI primitives | NG-ZORRO; `vs-*` Tailwind primitives; Keycloak `vs-btn`; CDK menu and drawer | Public site: necessary. Staff use: accidental duplication | NG-ZORRO in staff; `vs-*` public only | WEB-02 |
| 13 | Wrappers | `ErrorAlert`, `ConfirmDialog`, `CursorFooter`, `FormFieldFrame` | Useful app-specific | as is | — |
| 14 | Design tokens | One `tokens.json` → CSS, Tailwind, Less; theme imports the CSS | No duplicate | as is | — |
| 15 | Routing | Angular router; permission table shared by routes, server routes and post-login | No duplicate; gating in the shell instead of guards | Guards | WEB-06 |
| 16 | SSR | One Express server | No duplicate | — | — |
| 17 | Migration mechanisms | EF migrations via `vietstar-admin migrate`; legacy SQL replay and `_sqlx_migrations` adoption inside it | Temporary migration compatibility | EF only after D1 | ARC-03 |
| 18 | Formatters and linters | Oxfmt (web), Prettier (theme), dotnet format, ESLint ×2 | Accidental duplication (two JS formatters) | One JS formatter | DEP-02 |
| 19 | Configuration loading | Custom env/`_FILE` reader + `IConfiguration` (framework defaults) | Unnecessary abstraction | Options | ARC-08 |
| 20 | Infrastructure scripts | Garage backup ×3, psql helper ×3; Terraform application vs backend module | Accidental duplication; dead module | `lib/` helpers; `backend` module | INF-03, INF-01 |
| 21 | Request-scope dispatch in hosts | 6 copies | Accidental duplication | one helper | ARC-07 |
| 22 | Receipt cleanup SQL | 2 copies (one used by tests only) | Accidental duplication | one | ARC-07 |
| 23 | Image builds | 2–3 builds per pipeline | Accidental duplication | one build | CI-01 |

---

## 7. Backend architecture

| Aspect | Assessment (verified unless marked) |
|---|---|
| Modular monolith | Holds. Identity and Catalog are isolated. Architecture tests enforce layering, module isolation and transport-without-persistence |
| DDD | Light. Domain types raise `VietstarException` for invariants (`Catalog/Domain`, `Identity/Domain/Grants.cs`). Much logic lives in SQL inside handlers and `IdentityAccess` (judgement: transaction-script style, consistent with the sqlx origin) |
| Hexagonal | Partial. The transport is an adapter, and modules expose Mediator messages. Persistence is not behind ports, which is acceptable for a modular monolith |
| Vertical slices | Consistent. One folder per feature (`Features/<Name>/<Name>.cs`) holds request, validator, authorizer and handler. 32 identity and 18 catalog feature files |
| CQRS | Correct and single-path (section 8) |
| Dependency injection | Composition roots per host; reflection only for authorizer discovery; service locator only for receipt codecs and scope creation (ARC-13, ARC-07) |
| Domain independence | Domain-purity tests pass (`tests/Vietstar.Architecture.Tests`) |
| Error handling | Coherent error codes and gRPC mapping (`GrpcErrors.cs`); a few swallowed exceptions (ARC-11) |
| Async and cancellation | Async throughout; caller cancellation not honoured on gRPC (ARC-05) |
| Background processing | Outbox engine and two housekeeping services; robust, heavy (ARC-01) |

**Classes and abstractions:**

- **God classes.** `IdentityAccess` (360 lines) mixes principal checks, grant locking, delegation, the administrator
  invariant and expiry retirement. `OutboxWorker` (394) is large but cohesive. These are mild cases.
- **Interfaces.** Single-implementation interfaces are few; two are pointless (ARC-13).
- **Generic bases and inheritance.** No generic base classes and no deep inheritance.
- **Factories.** `IModuleDbContextFactory` has a real purpose: contexts exist only inside a pipeline transaction.
- **Business logic outside handlers.** There is none in the transport. The Server host holds identity persistence
  logic in `OidcSessionRefresher` (SEC-02).
- **Naming and folders.** Consistent.

**Does the application benefit from ASP.NET Core and EF Core conventions, or does it recreate Rust in C#?**
(judgement on verified facts) Both. It benefits from ASP.NET Core hosting, Kestrel, gRPC, OIDC and Data Protection,
from Mediator's source-generated pipeline, and from FluentValidation. It recreates the Rust infrastructure for data
access (sqlx-style SQL), configuration, sessions, cancellation, idempotency encoding and the outbox. ARC-01 and the
simplification plan list each of these with the framework capability that could replace it.

---

## 8. CQRS and transactions

Every request was traced from its entry point. The full list of 27 commands and 22 queries, with authorizer,
validator and entry point, is in the backend review notes summarised here (all verified):

- **One dispatcher.** Every gRPC service, BFF endpoint, worker and admin command calls `ISender.Send`. No handler is
  called directly. A missing handler is a build error (MSG0005 raised to error).
- **One handler and exactly one authorizer per request.** Enforced at runtime (`Pipeline/Authorizers.cs:8-18`) and by
  `RequestRulesTests.Every_request_has_exactly_one_authorizer_and_handler`.
- **Behavior order is deterministic:** Validation → CommandTransaction, or Validation → Query. It is a literal array
  in each `AddMediator` call (`ServerApplication.cs:44-55`, `WorkerComposition.cs:22-34`,
  `AdminIdentityCommands.cs:75-87`), compared by tests with `PipelineBehaviors`.
- **Validation** runs before the transaction and reports only the error category.
- **Authorization** runs inside the transaction, before a replay too (`CommandTransactionBehavior.cs:35`).
- **Idempotency.** Receipts are protected by an advisory transaction lock. A replay returns the stored response and
  re-authorizes.
- **Optimistic concurrency** is manual: `FOR UPDATE` plus a version compare. EF concurrency tokens are unused (ARC-02).
- **Audit records** are written in the same transaction by each handler. 26 of 27 commands do; `CleanupSessions` is a
  maintenance task and does not. This is not enforced (ARC-04).
- **Transactional outbox.** Events are recorded by the handler and written by the behavior in the same transaction.
- **Commit and rollback.** Any exception rolls back. Commit is never cancelled; an unknown commit outcome becomes
  UNAVAILABLE and is not retried.
- **Cancellation.** Handlers run on `ApplicationStopping`, not the caller's token (ARC-05).
- **Query consistency.** Queries run in REPEATABLE READ READ ONLY snapshots.

**Commands that bypass the pipeline:** none. **Writes that bypass it on purpose:**
- session touch;
- OIDC refresh bookkeeping and IdP revocation (no audit, SEC-02);
- upload intents;
- media sweep;
- admin reconcile linking (SEC-02);
- outbox operator commands, which write their own audit.

**Handlers committing transactions they do not own:** none. The IL-scanning architecture test and the EF
`TransactionGuardInterceptor` enforce this.

**Is Mediator simplifying the architecture?** Yes, here. It replaced the Rust dispatcher instead of being stacked on
one, and its source generator turns a missing or duplicate handler into a build error. One caveat: the behavior list
must be written out as a literal in each composition root. That is a known Mediator limitation, handled by a test.

---

## 9. EF Core

| Check | Result (verified) |
|---|---|
| Schema compatibility | `Migrations.Tests` (9 tests, passed) proves the EF schema equals the SQLx schema |
| DbContext boundaries | Foundation, Identity, Catalog, Schema (migrations), DataProtectionKeys. Identity and Foundation are never used at runtime |
| Lifetimes | Created per scope on the session's connection by a singleton factory; DataProtection uses `AddDbContext` |
| Migration ownership | One mechanism: `vietstar-admin migrate`. The baseline replays legacy SQL (ARC-03) |
| Fluent API | Consistent snake_case mapping (`SnakeCaseNames.cs`); CHECKs, generated columns and trigram indexes only in SQL |
| Concurrency tokens | Configured, never exercised |
| Transaction sharing | Contexts enlist in the session's transaction; EF begin and commit refused by an interceptor |
| PostgreSQL-specific SQL | Needed and used: `FOR SHARE`/`FOR UPDATE`/`SKIP LOCKED`, advisory locks, `pg_current_xact_id`, lateral joins, trigram search |
| Change tracking | Query contexts are NoTracking |
| N+1 | None in lists (lateral join). Single-product hydrate is 2 queries per product. Authorization is 1 + 2 per permission (judgement: acceptable at DEMO scale; the benchmark recorded 9.8 ms p50 for GetCurrentUser) |
| Unbounded queries | None. Lists are capped, but identity lists truncate silently at 500 (ARC-14) |
| SaveChanges | 1 call in the whole codebase |
| Raw SQL where EF would do | Most Identity CRUD (ARC-02) |
| Duplicate migration ownership | None at run time; two schema descriptions in source (ARC-02) |

---

## 10. Authentication and authorization

**Separation of responsibilities (verified):**

| Responsibility | Owner |
|---|---|
| Credentials, password policy, brute force, MFA, resets, mail | Keycloak, through the Keycloakify theme (presentation only; field names, form actions and hidden inputs unchanged; one `maxlength` addition, UX-01) |
| Application authentication | ASP.NET Core OIDC handler at `/api/auth/callback`: code, PKCE, PAR, query mode, issuer and audience pinned, nonce re-checked |
| Application sessions | `identity_sessions`, opaque 256-bit token, SHA-256 stored, `__Host-vietstar_session` HttpOnly, Lax, Secure; idle 30 min and absolute 12 h |
| Provider tokens | Refresh and ID tokens stored server-side, encrypted with Data Protection; access token discarded |
| Business identity | Users mapped by `(issuer, subject)` only (`CompleteOidcLogin.cs:70-84`) |
| Business authorization | PBAC recomputed from the database on every request (`IdentityAccess.cs`); no token claims used |
| Account administration | Commands, then outbox, then the worker's provisioner (realm user-management roles only) |
| CSRF | Origin allow-list + `x-vietstar-csrf` derived from the session secret, constant-time compare; form CSRF on logout |
| Data Protection | Key ring in PostgreSQL, wrapped with a custom AES-GCM encryptor (SEC-06) |
| Expiry and revocation | Session deadlines in SQL; refresh at expiry; `invalid_grant` revokes; IdP unreachable fails closed; back-channel logout validated thoroughly with `jti` replay protection |
| Failure recovery | Keycloak down: staff fail closed with UNAVAILABLE, public pages unaffected (recorded drills, `da97fdd`) |

**Stale identity-provider claims cannot bypass authorization.** No authorization decision reads token claims, and
disabling a user or changing permissions takes effect on the next request (`I/TransportTests::Local_disable_or_permission_change_takes_effect_on_the_next_request`, passed).

**Security logic duplicated across Angular, ASP.NET Core and Keycloak:**
- The UI checks permissions in three places (WEB-08). These checks are presentation only; the server authorizes
  everything.
- The browser keeps session timers (WEB-05). They mirror the server deadlines and are not authoritative.

**Obsolete custom authentication code:**
- No password hashing remains.
- The native bearer path (SEC-04) and the deprecated credential RPCs (ARC-16) remain.
- Legacy password columns and throttle tables are maintained for rollback (ARC-03).

**Security findings:**

| ID | Severity | Summary |
|---|---|---|
| SEC-01 | P1 | Logout skips revocation when Keycloak is down and the session is due for refresh. A regression in a narrow case |
| SEC-02 | P2 | IdP-initiated revocations and reconcile linking have no audit record |
| SEC-03 | P2 | Cloudflare tunnel token in Terraform state and a container environment |
| SEC-04 | P2 | Dead native-session path |
| SEC-05 | P3 | Client-chosen correlation ID in audit records |
| SEC-06 | P3 | Custom key wrapping without a rotation path (suspected) |

Also, as a judgement: OIDC back-channel calls use internal plain HTTP to a container alias in production. This is by
design; the owner should accept it explicitly.

---

## 11. Angular architecture

The detailed results are in the findings register. Summary (verified):

- **Standalone components, zoneless, signals.** `strict` + `noUncheckedIndexedAccess`, `strictTemplates`,
  `extendedDiagnostics: error`. ESLint `strictTypeChecked`. No `any`, no `eslint-disable`, no `@ts-ignore` in app
  code; 12 `as` casts, mostly in the query layer.
- **Feature boundaries and lazy loading.** Barrel-only cross-feature imports are enforced. Staff features load lazily.
  There is one intentional cross-feature edge, `catalog → site`.
- **Router.** No guards or resolvers; the shell gates instead (WEB-06).
- **Signals and RxJS.**
  - 18 effects in 14 files. Several only copy one signal into another (WEB-08).
  - RxJS appears only in router events and CDK dialog observables.
  - 4 `subscribe` calls, all completing. No unmanaged subscriptions.
- **Forms.** Three patterns (WEB-04).
- **State and data fetching.** A custom query cache (WEB-01). No HttpClient, `resource()` or `httpResource`. Repeated
  `ListPermissions`/`ListRoles` calls are deduplicated by the cache.
- **Authentication state.** Split between `AppShell` and `CurrentUser` (WEB-08). Large session subsystem (WEB-05).
- **SSR and hydration.** Event replay; TransferState for public data; staff routes client-only; CSP per document.
- **React patterns carried over (verified by comments citing "the legacy QueryClient", "the legacy router", "as the
  legacy form's key did"):**
  - hook-style `inject*` helpers;
  - an infinite query for pagination;
  - effects emulating React's `key` remount;
  - several components per file;
  - shell gating in place of guards;
  - a test that checks "stable callbacks".
- **God components.** `AppShell` handles user loading, CSRF bootstrap, permission gating, the expiry watch, landing
  redirection, the drawer, collapse persistence and breadcrumbs. No component is over 400 lines.

---

## 12. NG-ZORRO and design system

- **NG-ZORRO is the primary staff library.** Usage counts: `nz-button` 38, `nz-tag` 24, `nz-alert` 12, `nz-table` 11,
  `nz-select` 5, plus message, tabs and checkbox.
- **Tables follow the rules.** Every list table sets `nzFrontPagination` off and uses the cursor footer. Roles and
  sessions are unpaginated APIs; roles are filtered in the browser (UX-01).
- **The public site is free of NG-ZORRO on purpose**, and the bundle check enforces it.

**Shared wrappers:**

| Classification | Wrappers |
|---|---|
| Useful app-specific | `PageHeader`, `QueryState`, permission-denied, error and session-expired states, `ErrorAlert`, `CursorFooter`, `FormFieldFrame`, `Can` |
| Necessary adapter | `ConfirmDialog` (CDK `alertdialog`), `SkipLink` |
| Duplicate of an NG-ZORRO component | `LoadingState`, `TableSkeleton`, `EmptyState` when used in staff. They are needed for the public site |
| Pass-through | `DateTime`, `Expiry` formatters (could be pipes) |

**Duplicated primitives:** `vs-button`, `vs-native-select`, `vs-spinner`, `vs-skeleton`, `vs-menu-item`, plus CDK
menu and drawer in staff screens (WEB-02). The Keycloak theme has its own `vs-btn` family. This is the start of an
internal UI kit, which AGENTS.md warns against.

**DESIGN.md compliance:**

| Rule | Result |
|---|---|
| Fixed light appearance | Yes (`color-scheme: light`, no dark CSS) |
| Vietnamese copy, no i18n layer | Yes; one exclamation mark (UX-01) |
| Token ownership | Single source, `tokens.json` |
| Hex colours, deep selectors, gradients, blur, radii over 8 px | None |
| `!important` | 7 through Tailwind `!` (WEB-07) |
| Arbitrary values | About 20, mostly grid templates; three magic-number nudges |
| Unused styles | About 14 NG-ZORRO style imports (WEB-07) |
| Keycloak theme | Shares tokens via a relative CSS import, with a contrast test; its own 836-line stylesheet |

**Not measured in this audit:**
- **Responsive behaviour, horizontal overflow, flashes of unstyled content.** Covered by the E2E specs
  `responsive-layout`, `website-first-paint` and `fixed-appearance`. These were not re-run.
- **Accessibility.** Covered by axe in E2E, with the WEB-03 caveat.

---

## 13. Code quality and maintainability

**Tools.** No complexity tool is installed: no Roslyn metrics, SonarAnalyzer, or ESLint `complexity` rule. **No
cyclomatic or cognitive complexity figure is reported.** The figures below are either measured (sizes, counts) or
labelled as manual assessment.

**Measured hygiene:**

| Item | Count |
|---|---|
| TODO / FIXME / HACK in code | 0 |
| `#pragma warning disable` | 1, in a test, for the deprecated RPCs |
| `SuppressMessage` | 0 |
| `NoWarn` | CS1591 only |
| Analyzer rules disabled in `.editorconfig` | 8 |
| Null-forgiving `!` in C# | About 20 |
| `any` / `eslint-disable` in TypeScript | 0 outside generated code and Keycloakify mocks |
| Duplicate blocks (fitness F10, advisory) | 78 clone groups of 8+ normalized lines |
| File-size exceptions | 2 (`demo.ps1`, `messages_vi.ts`) |
| Frontend import cycles (F7) | 0 reported; WEB-09 is a runtime-broken cycle the check does not see |
| Dead code | ARC-10, WEB-08, INF-01, INF-02, SEC-04, ARC-16 |
| Test-only workarounds in production code | None found. `InternalsVisibleTo` to missing projects (ARC-10) |

### 13.1 Top 30 largest authored files (measured, physical lines; documentation, lockfiles and generated files excluded)

| # | Lines | File |
|---|---|---|
| 1 | 894 | `infra/scripts/demo.ps1` |
| 2 | 836 | `apps/keycloak-theme/src/styles.css` |
| 3 | 499 | `apps/keycloak-theme/src/login/i18n/messages_vi.ts` |
| 4 | 465 | `infra/scripts/local.ps1` |
| 5 | 433 | `infra/scripts/demo/backup.ps1` |
| 6 | 398 | `tests/Vietstar.Identity.Tests/OidcTests.cs` |
| 7 | 394 | `src/Vietstar.Outbox/OutboxWorker.cs` |
| 8 | 385 | `apps/web/src/app/features/identity/users/user-access.ts` |
| 9 | 373 | `apps/web/src/app/features/site/catalog-ui.ts` |
| 10 | 360 | `src/Vietstar.Identity/Access/IdentityAccess.cs` |
| 11 | 360 | `apps/web/src/app/features/catalog/products/product-photos.ts` |
| 12 | 351 | `tests/Vietstar.Hosts.Tests/TransportLayerTests.cs` |
| 13 | 323 | `infra/scripts/local/postgres.ps1` |
| 14 | 318 | `infra/scripts/candidate.ps1` |
| 15 | 305 | `apps/web/src/app/features/identity/roles/role-editor-page.ts` |
| 16 | 302 | `tests/Vietstar.Catalog.Tests/Support/CatalogHost.cs` |
| 17 | 302 | `apps/web/src/app/core/query/query.ts` |
| 18 | 301 | `apps/web/e2e/catalog.spec.ts` |
| 19 | 300 | `tests/Vietstar.Identity.Tests/Harness/IdentityHost.cs` |
| 20 | 297 | `src/Vietstar.Identity/Keycloak/KeycloakProvisioner.cs` |
| 21 | 295 | `.github/workflows/ci.yml` |
| 22 | 289 | `infra/scripts/candidate/backup.ps1` |
| 23 | 288 | `apps/web/src/app/core/query/query-client.ts` |
| 24 | 282 | `infra/scripts/lib/secret-sync.ps1` |
| 25 | 279 | `Taskfile.yml` |
| 26 | 277 | `src/Vietstar.Server/Catalog/WebsiteEndpoints.cs` |
| 27 | 276 | `apps/web/src/app/features/catalog/products/product-form.ts` |
| 28 | 274 | `tests/Vietstar.Identity.Tests/TransportTests.cs` |
| 29 | 272 | `apps/keycloak-theme/src/login/mocks.ts` |
| 30 | 262 | `infra/scripts/tests/secrets.tests.ps1` |

Only `demo.ps1` (code lines 732, recorded exception) and `messages_vi.ts` (data) are above their thresholds. Splitting
files to satisfy the thresholds is **not** recommended; the size issues that matter are about responsibilities
(`IdentityAccess`, `AppShell`).

### 13.2 Most complex methods (manual assessment, no tool; ranked by branching and state, not measured)

The register asked for 30. Without a tool, only those clearly identifiable by reading are listed, rather than
inventing a ranking.

| # | Method | Why |
|---|---|---|
| 1 | `OutboxWorker.ProcessAsync` / `RunAsync` (`src/Vietstar.Outbox/OutboxWorker.cs`) | Parallel claims, per-consumer transactions, fence, escape detection, backoff |
| 2 | `CallerAuthenticator.ResolveAsync` (`CallerAuthenticator.cs:42-76`) | Transport × bearer × cookie matrix, CSRF, Origin |
| 3 | `CommandTransactionBehavior.Handle` | Receipt, replay, rollback and commit-unknown paths |
| 4 | `OidcSessionRefresher.RefreshAsync` | Claim, block, refresh, revoke, in-memory state |
| 5 | `IdentityAccess` grant evaluation and delegation | Scopes, expiry, administrator invariant |
| 6 | `KeycloakProvisioner` find/adopt/link | Link, attribute and 409-adopt races |
| 7 | `AuthEndpoints.LogoutAsync` | Origin, CSRF, outage, provider and end-session branches (SEC-01) |
| 8 | `QueryClient.fetch`/subscribe (`query-client.ts`) | Dedup, abort, retry, TransferState |
| 9 | `injectInfiniteQuery` refetch (`query.ts:158-260`) | Sequential refetch of all pages |
| 10 | `SessionExpiry.expired` + `SessionExpiryWatch` | Cross-tab events, timers, navigation once |
| 11 | `PageCache` (`apps/web/src/page-cache.ts`) | LRU by count, bytes and age; single-flight revision |
| 12 | `DeliveryTransaction` SQL keyword guard (`Consumers.cs:50-191`) | Hand-written SQL lexing |
| 13 | `demo.ps1` lifecycle dispatch | Plan safety, state, backups, smoke |

### 13.3 Top 20 duplicated implementation areas (measured by F10 where marked, otherwise by reading)

1. Schema in legacy SQL and in the EF model (ARC-02).
2. UI primitives: NG-ZORRO, `vs-*` and Keycloak `vs-btn` (WEB-02).
3. Form patterns: Signal Forms and `ngModel` with hand validation (WEB-04).
4. Request-scope dispatch ×6 (ARC-07).
5. Garage backup ×3 (F10, ~15 lines) (INF-03).
6. psql helpers ×3 (INF-03).
7. Terraform `application` vs `backend` module (F10, ~33 lines) (INF-01).
8. Candidate vs DEMO pod and Garage wiring (F10, ~17 lines).
9. Terraform module `variables.tf` blocks ×4 (F10, ~14 lines).
10. `ci.yml` job preambles (F10, ~17 lines) (CI-01).
11. Image builds in CI ×2, plus the release (CI-01).
12. `products-admin-page.ts` vs `users-page.ts` list scaffolding (F10, ~17 lines).
13. `product-form.ts` vs `site-contact-page.ts` field blocks (F10, ~13 lines).
14. `user-access.ts` role and grant forms (F10, ~16 lines).
15. User state and permission checks ×3 in the UI (WEB-08).
16. `ClientInfo` construction ×3 and cookie parsing ×2 (ARC-07).
17. Receipt cleanup SQL ×2 (ARC-07).
18. Settings validation in five settings classes (ARC-08).
19. Two JavaScript formatters (DEP-02).
20. `garage-inventory.ts` vs `garage-smoke.ts` (F10, ~14 lines).

### 13.4 Top 20 highest-risk architectural hotspots (manual assessment)

| # | Hotspot | Why it is risky | Findings |
|---|---|---|---|
| 1 | `AuthEndpoints.LogoutAsync` | Security-relevant outage branch | SEC-01 |
| 2 | Release pipeline and DEMO images | Unreproducible deploys | REL-01 |
| 3 | `CallerAuthenticator` + `WebSecurity` | Custom security code on every request | ARC-06 |
| 4 | `OidcSessionRefresher` | Host-owned identity SQL, unaudited revocation, in-memory state | SEC-02, ARC-15 |
| 5 | Migrations baseline + legacy SQL | Two schema truths; rollback fabrication | ARC-02, ARC-03 |
| 6 | `IdentityAccess` | All authorization in one class, raw SQL | ARC-02 |
| 7 | `QueryClient` / `query.ts` | Shared by every page, weakly tested | WEB-01 |
| 8 | Outbox engine | Bespoke concurrency protocol | ARC-01 |
| 9 | Per-handler audit convention | Silent omissions in future handlers | ARC-04 |
| 10 | `DataProtectionSetup` custom wrapping | Custom crypto, rotation | SEC-06 |
| 11 | `KeycloakProvisioner` | Link and adopt races (fixed once, `9440af9`) | — |
| 12 | Browser session subsystem | Multi-tab state machine | WEB-05 |
| 13 | `AppShell` | Many responsibilities, gate for all staff pages | WEB-06 |
| 14 | `demo.ps1` | 894 lines of operator logic for DEMO | — |
| 15 | Settings readers | Start-up validation scattered across 5 classes | ARC-08 |
| 16 | Vite+ override | Build runs on a forked Vite | DEP-02 |
| 17 | `Execution` token | Divergent cancellation semantics | ARC-05 |
| 18 | Backup scripts ×3 | Divergence in a recovery path | INF-03 |
| 19 | AGENTS.md DEMO rule | Misdirects every agent session | DOC-01 |
| 20 | E2E `settle()` | Accessibility checks may test loading states | WEB-03 |

---

## 14. AI-generated over-engineering audit

Each confirmed case below gives what was implemented, why it is a problem, what could replace it, the expected
benefit, the regression risk and the recommended action.

| Case | What | Why it is a problem | Replacement | Benefit (estimate) | Risk | Action |
|---|---|---|---|---|---|---|
| Multiple solutions to one problem | Schema ×2, primitives ×2–3, forms ×3, formatters ×2 | Every change touches two models | One of each | Large consistency gain | Medium | B5, B7, B8, B9 |
| Unnecessary layers | `Vietstar.Hosting` (2 files) | Pulls the ASP.NET Core framework into Worker and Admin | Fold into hosts | Small | Low | B9 |
| Wrappers that forward | `invalidateServices(client, …)`; `IReceiptCodec<>` | Indirection only | Call directly | Small | Low | B4, B6 |
| Premature generalization | Branch, Warehouse and Resource scopes; `IScopeRegistry` | Unused, shown in the UI | Global scope only | Removes a misleading UI | Low | B5, B8 |
| Interfaces without a boundary | `IRequestContext`, `IReceiptCodec<>` | One implementation | Concrete types | Small | Low | B6 |
| Utilities with one caller | `withDeadline` (zero callers), `Money`/`Currency` (tests only) | Dead code | Delete | Small | Low | B4 |
| Defensive code for impossible states | Native bearer sessions; `_blockedUntil` map; SQL keyword lexer for a single consumer | Surface without use | Delete or simplify | Medium | Low–Medium | B5, B6 |
| Repeated mapping and configuration | `ClientInfo` ×3, five settings classes | Divergence | One factory; Options | Medium | Medium | B6, B9 |
| Speculative features | Scope kinds; the 'signed-in' event | Unused | Delete | Small | Low | B4, B8 |
| Temporary compatibility made permanent | Legacy SQL baseline, password import, deprecated RPCs, byte-compatible encodings | Retains Rust constraints | Retire after D1 | Large | Medium | B5 |
| Framework abstractions wrapped again | Query cache over Connect; custom settings over `IConfiguration`; custom session cookie over ASP.NET Core authentication | Custom infrastructure the framework provides | `resource()`, Options, an authentication handler | Large | Medium–High | B8, B9, B11 |
| Code without tests | Query cache (1 direct test); logout outage path; audit completeness | Regressions undetected | Targeted tests | — | Low | B3 |
| Boilerplate | Request-scope dispatch ×6 | Repetition | One helper | Small | Low | B6 |

Not over-engineering (verified, keep):
- the Mediator pipeline and its architecture tests;
- PBAC per request;
- the test harnesses on real PostgreSQL and Keycloak;
- the SSR page cache, which was measured and owner-requested;
- the CSP with script hashes;
- the redirect hardening.

---

## 15. Test quality

### 15.1 Inventory (measured)

| Suite | Count | Infrastructure |
|---|---|---|
| .NET | 244 methods (232 `[Fact]`, 12 `[Theory]`) in 7 projects | Real PostgreSQL per test (a database from a migrated template), real Garage, real Keycloak 26.8.2 |
| Web unit | 141 `it`/`test` in 39 spec files | Vitest, jsdom |
| Playwright | 31 tests in 15 specs | Candidate stack, OIDC sign-in, Mailpit, axe WCAG 2.1 AA |
| Keycloak theme | 23 | Vitest + contrast test + a real-Keycloak smoke script |
| CI planner (bun) | 37 | — |
| PowerShell | 11 suites | — |

### 15.2 Quality (verified)

- **No skipped tests:** no `Skip=`, `.skip`, `fixme` or `.only`. A missing test database fails the run rather than
  skipping it (`TestDatabase.cs:33-37`).
- **No EF InMemory or SQLite.**
- **Light mocking:** no Moq or NSubstitute; 15 `vi.fn`/`spyOn`/`mock` calls in 7 web spec files.
- **One assertion-free test:** `SessionGuardTests.Ordinary_sql_is_allowed`, an implicit "does not throw" check.
- **Implementation-detail assertions:** `HandlerRuns` counts (defensible: idempotency); "stable callbacks"
  (`confirm-dialog.spec.ts:77-89`, a React concern).
- **Weakened during migration:** E2E `settle()` (WEB-03).
- **Flaky:** one recorded provisioning test; Playwright `retries: 1` in CI (TST-02).
- **Missing:** the logout-outage test (SEC-01), audit completeness (ARC-04), direct query-cache tests (WEB-01). No
  property-based tests although FsCheck is referenced (DEP-01).

### 15.3 Parity

`docs/plans/phase-05.6-parity-matrix.md` has 71 table rows. 18 named tests were checked: all exist. Six were read in
full; each asserts the claimed behaviour (brute-force lockout, foreign nonce, replay re-authorization, readiness
budget, catalog PBAC, back-channel logout). Row 17 (ID-token issuer and audience) is marked partial, relying on the
framework. Row 29 (backup and restore) is marked partial, as an operator command. One cited path is wrong and one
section is stale (TST-02, DOC-02). **No unverified feature was found among the sampled rows.**

### 15.4 Executed during this audit (2026-12-15, owner's workstation)

| Check | Result | Duration |
|---|---|---|
| `task check:architecture` | Pass (2 recorded size exceptions, 0 problems, 78 advisory clone groups, image pins consistent) | 5 s |
| `task verify:dotnet` (whitespace format, Release build with warnings as errors, Architecture + Hosts tests) | Pass: build 35 s; Architecture 11/11; Hosts 32/32 | 121 s |
| `task test:integration` on the disposable PostgreSQL 18.7 test container (`127.0.0.1:25433`, synthetic credentials, a database per test) | Pass: Foundation 62, Migrations 9, Outbox 62, Catalog 61 (Garage container started by the tests) | 75 s |
| `task test:security` (same database; disposable Keycloak started by the tests) | Pass: Identity 86 | 68 s |
| **.NET total** | **323 passed, 0 failed, 0 skipped** | about 4.5 min |

**Not executed locally, and why:**
- `task verify:web`, `task test:web`, `task verify:theme`: the main checkout has no `node_modules`, and installing
  them was outside the audit's no-install rule.
- `task test:e2e`: needs the candidate stack rebuilt and restarted, which is a change to a running environment.
- `task verify:infra`: `terraform init` writes provider directories.
- `task test:scripts`, `verify:deps`.

**Historical CI result for those suites.** On the last `CI` run on `main`, every job passed:

| Job | Duration |
|---|---|
| web | 292 s |
| web-e2e | 457 s |
| keycloak-theme | 220 s |
| infrastructure | 259 s |
| windows-scripts | 92 s |
| dotnet | 404 s |
| supply-chain | 56 s |
| contracts | 17 s |

The test containers the suites started were removed afterwards. Long-lived leftovers from earlier sessions are listed
in INF-05.

---

## 16. Infrastructure and CI

**Verified:**

| Area | Result | Findings |
|---|---|---|
| Dockerfiles | 3 multi-stage images, base images pinned by digest, all non-root. Backend 292 MB, web 257 MB, Keycloak 762 MB locally (recorded compressed: 89 / 63 / 270 MB) | — |
| Terraform | 5 roots, 10 modules. One module is dead (`application`, still tested in CI). Live `backend` and `keycloak` modules have no secret-file tests | INF-01 |
| Caddy | The deployed template is `Caddyfile.candidate.tftpl`; the tested one is `Caddyfile.demo.tftpl` | INF-02 |
| Keycloak deployment | `--config-file` from `/run/secrets`; realm mounted read-only; no secrets in the environment. Argon2 parameters pinned to the legacy values | judgement only |
| Angular SSR deployment | Distroless Node; host allow-list; SIGTERM handled | — |
| PostgreSQL | 18.7 pinned; one volume per major version; `max_connections = 50`; Keycloak database on the same instance | — |
| Garage | In the server's pod; S3 on loopback | — |
| Doppler | Unchanged design. The secrets document contradicts itself on whether DEMO's Keycloak credentials are managed | DOC-01 |
| Tailscale | Serve terminates TLS on the host | — |
| Backup and restore | Host scripts with age encryption. Verified in CI (local stack) and recorded on the candidate | INF-03 |
| GitHub Actions | Change-aware planner. Images built two or three times per pipeline; three `bun install`s; release path untested in CI | CI-01, REL-01 |
| Go Task / mise | No obsolete Rust or React tasks; all 36 referenced script paths exist; drift from CI in two places | CI-02 |
| Secrets | Keycloak and backend credentials are file-only. The Cloudflare token is the exception | SEC-03 |
| Resource budget | DEMO limits total 2,896 MiB, as approved on 2026-12-15. Idle use measured at 848.5 MiB (Keycloak 532) | — |
| Unused environment variables | `RUST_LOG`, `VIETSTAR_WEB_DIST`, `VIETSTAR_PASSWORD_HASH_CONCURRENCY` in the dead module only | INF-01 |
| Dead deployment paths | `modules/application`, `Caddyfile.demo.tftpl`, the `local` root's `caddy_native_routes` (proxies to Vite's 5173) | INF-01, INF-02, CI-02 |

**CI duration (measured from `gh run list`):** the median successful `CI` run was 5.1 min before the migration (60
runs) and 9.0 min after (5 runs). The two sets run different jobs, so this is not like for like. The critical path is
web-e2e (about 7.5 min) and dotnet (about 6.7 min).

**Runtime on the host now:** three full stacks are running (DEMO, DEMO verify, candidate), plus leftover test
containers and about 20 stale image tags (INF-05). Nothing was changed.

---

## 17. Before and after

| Measure | Rust/React (`213da57`) | .NET/Angular (`e2d9353`) | Source |
|---|---|---|---|
| Authored lines (all) | 60,926 | 71,385 (+17 %) | measured |
| Authored code lines (backend, web, packages, theme, proto) | 42,706 | 48,594 (+14 %) | measured |
| Files (authored) | 536 | 760 | measured |
| Backend production lines | about 17,865 (about 16,039 without the website) | 16,636 | measured; Rust inline tests estimated |
| Test lines | 11,907 (15,128 with inline Rust tests) | 16,980 | measured |
| Backend projects | 14 crates and apps | 13 production + 8 test projects | measured |
| Dependencies | 22 Rust workspace; web 26; ui 15 | 33 NuGet versions (26 used); web 43; theme 23 | measured |
| Complexity | not measured | not measured | no tool (section 13) |
| Duplicate code | not measured at baseline | 78 F10 clone groups (advisory) | measured |
| Architecture-rule violations | — | 0 fitness failures; AGENTS.md breaks: SEC-03, ARC-09, WEB-07, UX-01 | measured |
| Runtime services (DEMO) | 6 containers | 8 containers | recorded / measured |
| Images | one image, 24 MB compressed | backend 89, web 63, Keycloak 270 MB compressed | recorded |
| Runtime RAM, idle | 216 MiB | 818 MiB (recorded), 848.5 MiB (measured 2026-12-15) | recorded / measured |
| Memory limits | 1,808 MiB | 2,896 MiB (approved) | recorded |
| Build duration | not measured | .NET Release build 35 s (local, warm) | measured |
| Test duration | not measured | .NET 323 tests about 4.5 min (local); CI dotnet job 404 s | measured |
| CI duration (median successful run) | 5.1 min | 9.0 min | measured from GitHub |
| API latency p50, GetCurrentUser c16 | 12 ms | 9.8 ms (after performance work) | recorded |
| API latency p50, public page `/` c8 | 5 ms | 7.3 ms (with page cache) | recorded |
| Sign-in | 24 ms (local password) | 96–173 ms p50 (full OIDC flow; not like for like) | recorded |
| Feature parity | — | 71 matrix rows with evidence; sampled rows hold | measured sample |

**Answers.** Each answer is a judgement based on the evidence above. No subjective score is presented as a
measurement.

1. **Is the codebase easier to understand?** For security and identity, yes: Keycloak and the BFF are standard
   patterns, and the Rust password and reset code is gone. Elsewhere, no: the same bespoke subsystems exist in another
   language, and two schema descriptions, two or three UI primitive sets and three form patterns add to it.
2. **Is it easier to maintain?** Not yet. Strict builds, real-infrastructure tests and architecture tests make change
   safe. The amount and kind of custom code to maintain are about the same, and the runtime has two more services.
3. **Is the architecture more consistent?** In the backend pipeline, yes: one dispatcher, one transaction owner,
   tests enforcing it. Across modules and the frontend, it is less consistent than it should be. See section 2.5 and
   the duplication table.
4. **Does the new stack reduce custom infrastructure?** Partly. Authentication, credential handling, mail and the
   login UI moved to Keycloak, which is a real reduction. Data access, configuration, sessions, idempotency encoding,
   the outbox and the query cache remain custom (ARC-01, WEB-01).
5. **Does it reduce AI-generated boilerplate?** No measurable reduction. Repetition such as the six dispatch copies
   and per-handler audit, speculative code (scopes, the native path) and compatibility code persist (section 14).
6. **Has accidental complexity increased?** Slightly. +17 % authored lines, +2 runtime services, about 4× idle
   memory. The new complexity is mostly duplication (schema, primitives, forms, formatters) and kept compatibility,
   not new capability.
7. **Has security improved or regressed?** Improved overall. There is a standard IdP with brute-force protection,
   MFA capability and reset flows, tokens stay server-side, back-channel logout is validated, PBAC is per request,
   and there is a CSP. It regressed in one narrow case (SEC-01). Smaller gaps: SEC-02 to SEC-06.
8. **Are the new libraries used as intended?** Mediator, FluentValidation, the ASP.NET Core OIDC handler, Angular
   SSR, Keycloakify and the design tokens are used as intended. EF Core, ASP.NET Core authentication and
   configuration, NG-ZORRO in parts of staff, and Angular's own data and route primitives are under-used in favour of
   custom code. OpenTelemetry and FsCheck are installed but not used.
9. **Are the original reasons for migrating being achieved?** The Keycloak and NG-ZORRO goals are largely met. The
   "framework first, less custom code" goal is not yet met on the backend data layer or in the frontend data layer.
   The simplification plan targets that gap without a rewrite.
10. **Is the codebase ready for Phase 06?** Not yet. Do batches B1–B4 first: the sign-out fix, release publishing,
    true operating rules, tests for the shared layers, and dead-code removal. Ideally also settle B5 (retire the Rust
    compatibility) and B7 (the persistence rule), so the new module does not copy patterns that are about to change.

---

## 18. Severity summary

| Severity | Count | IDs |
|---|---|---|
| P0 | 0 | — |
| P1 | 6 | SEC-01, REL-01, ARC-01, ARC-02, WEB-01, ARC-03 |
| P2 | 21 | SEC-02, SEC-03, SEC-04, ARC-04 to ARC-09, DEP-01, DEP-02, WEB-02 to WEB-05, INF-01 to INF-03, CI-01, DOC-01, TST-01 |
| P3 | 21 | ARC-10 to ARC-17, SEC-05, SEC-06, WEB-06 to WEB-10, INF-04, INF-05, CI-02, TST-02, DOC-02, UX-01 |

The audit stops here. No remediation will start without the owner's explicit approval.
