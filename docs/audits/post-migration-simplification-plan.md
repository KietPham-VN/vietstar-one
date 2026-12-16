# Post-migration simplification plan

**Status: carried out; see the closure update below.** Originally a proposal. Each batch needs the owner's explicit approval
before work begins, and Phase 06 stays paused until the owner decides. Finding IDs refer to
`post-migration-findings.md`.

**Update, 2026-12-15:** the owner started B1 to B4; each finding's status line in the register records the
progress. [Proposals for the later batches](post-migration-later-proposals.md) work out B6 to B10 in detail.

**Update, 2026-12-16 (closure):** B1 to B4 are merged. B5 to B11 were carried out on the owner's instruction
(“Final Post-Migration Simplification: B5–B11”, with D5 decided as “EF Core first, raw SQL when necessary”)
and stop here: no further refactoring cycle and no Phase 06. See [Outcome](#outcome-2026-12-16) below; every
finding's status line in the register gives its outcome and evidence.

## Principles

- **Order of value:** correctness, then security, consistency, maintainability, testability, developer productivity,
  and performance last.
- **Remove before adding.** Each batch first deletes what is no longer needed, then replaces custom code with a
  framework feature where one exists. No new framework is introduced to fix a problem caused by too many abstractions.
- **No rewrite.** The pipeline, PBAC, the outbox and the test suites are sound, and they stay.
- **Independently verifiable.** Each batch is one pull request, or a few, on its own branch, with its own checks. It
  leaves `main` green and does not depend on a later batch.
- **Tests first where code is shared and weakly tested** (B3 before B8).
- **Destructive steps need explicit owner authorization**, as AGENTS.md requires. That covers schema drops, DEMO
  changes, deleting worktrees, branches, containers or `target/`, and retiring the Rust images.

## Decisions the owner makes first (no code)

| # | Decision | Why it gates work | Findings |
|---|---|---|---|
| D1 | Close the Rust rollback window: retire the Rust release images and stop guaranteeing that the Rust release can run on the .NET database | Removing legacy tables, the SQLx baseline, the password import, native sessions and the byte-compatibility rule depends on it | ARC-03, SEC-04, ARC-16, ARC-01, ARC-02 |
| D2 | Does DEV (the local stack) hold Rust-era data worth keeping? | If yes, migrate it once before B5 | ARC-03 |
| D3 | Is observability (traces or metrics) a requirement now? | If not, remove the OpenTelemetry pins; if yes, add it deliberately later | DEP-01 |
| D4 | One formatter for the Angular projects: Prettier, or Oxfmt standalone | Removes the Vite+ override | DEP-02 |
| D5 | Persistence direction: EF for writes and simple reads, or EF as the migration model only | Decides B7 | ARC-02 |
| D6 | How much multi-tab session behaviour is required (parity row 14) | Bounds B8's session clean-up | WEB-05 |
| D7 | Approve local clean-up: merged worktrees, `phase-05.5-attempt1`, `target/`, leftover test containers, stale images | Workstation only; no repository change | INF-05 |

## Batches

Effort: S is under a day, M is 1-3 days, L is a week or more. Line counts are rough estimates from the current
files, not measurements of a finished change.

### B1. Security and release correctness (start here)

- **Findings:** SEC-01, REL-01, SEC-03; the part of CI-01 that makes CI build images the way the release does.
- **Remove or replace:**
  - Logout revokes by token hash without going through refresh.
  - Merge PR #21 after review.
  - CI builds images with the release's buildx and `gha` cache settings.
  - The Cloudflare tunnel token moves to a mounted file (`--token-file`); the Terraform variable and output are dropped.
- **Verification:**
  - A new Identity test: Keycloak stopped, session due for refresh, sign-out, then the old cookie is refused after Keycloak returns.
  - `task test:security`.
  - A green `Release images` run on `main`.
  - DEMO redeployed from published digests (needs owner approval).
  - `task verify:infra`.
- **Effort:** S–M. **Risk:** low.

### B2. Make the operating documents true

- **Findings:** DOC-01, DOC-02, the wording part of ARC-04, the README claims in WEB-02 and WEB-04, TST-02 (parity matrix paths), and the documentation part of INF-02.
- **Remove:**
  - The stale DEMO rule in AGENTS.md.
  - Rust references in seven operating documents, and `smtp.md`'s mailer section.
  - The "Pending" list in the progress log.
  - The self-contradiction in the secrets document.
- **Verification:** `scripts/ci/docs.ts` (the docs job), and a review read.
- **Effort:** S. **Risk:** low.

### B3. Strengthen tests before simplifying

- **Findings:** WEB-03, TST-01, WEB-01 (tests only), ARC-04 (enforcement), TST-02.
- **Add (only tests):**
  - Direct `QueryClient` tests: dedup, abort on last unsubscribe, retry policy, invalidation, TransferState.
  - An architecture test that every command handler appends an audit record, or is explicitly exempt.
  - A corrected `settle()` selector.
  - A `retries: 0` run of the provisioning test, to measure flakiness.
- **Verification:** `task test:web`, `task test:e2e` on the candidate stack, `dotnet test` for Architecture.Tests.
- **Effort:** M. **Risk:** low. This batch makes B6 to B9 safe.

### B4. Delete dead code and unused dependencies

- **Findings:** DEP-01, ARC-10, ARC-17, WEB-07, WEB-08, INF-01, INF-02 (code), CI-02, UX-01.
- **Remove:**
  - Seven unused NuGet versions, plus FsCheck.
  - `Money`/`Currency`, `SessionMode.Maintenance`, and stale `InternalsVisibleTo` entries.
  - `withDeadline`, the `'signed-in'` event, the `invalidateServices` wrapper, and duplicated `initials()`.
  - About 14 unused NG-ZORRO Less imports, the modal config, and the `!` modifiers.
  - `modules/application` and its CI test, plus `Caddyfile.demo.tftpl` (the proxy test retargets the deployed template).
- **Add:** a secret-file Terraform test for `backend` and `keycloak`. Extend the fitness F9 check to flag unreferenced central versions.
- **Estimated reduction:** 700–900 lines, about half of it Terraform.
- **Verification:** `task verify`, `task check:architecture`, `task test:scripts`, `task test:proxy`.
- **Effort:** S–M. **Risk:** low.

### B5. Retire the Rust compatibility layer (needs D1, D2)

- **Findings:** ARC-03, SEC-04, ARC-16, part of ARC-09 (scope kinds, if not planned).
- **Remove:**
  - The `--import-legacy-passwords` flag and `LegacyPassword`.
  - Maintenance of `password_hash`, `identity_password_tokens` and `identity_auth_throttle`, then those tables and columns, through an EF migration with a backup first.
  - The native bearer-session path and its listener rules.
  - The six deprecated RPCs (mark them `reserved`).
  - The `_sqlx_migrations` adoption and fabrication.
- **Replace:** squash `LegacyBaseline`, its embedded SQL and the follow-up migrations into one initial EF migration for new databases. Keep an adoption path only if D2 says DEV must keep its data. Relax the AGENTS.md byte-compatibility rule for receipts and cursors.
- **Estimated reduction:** 1,000–1,500 lines across Migrations, Identity, Admin, Transport and contracts.
- **Verification:** `task test:integration`, `task test:security`, `Migrations.Tests` schema equality against a fresh database, a backup and restore drill on the candidate stack, then DEMO only with owner approval.
- **Effort:** M. **Risk:** medium (schema change).

### B6. Make the backend consistent

- **Findings:** ARC-05, ARC-07, SEC-02, ARC-11, ARC-13, ARC-14, ARC-15, SEC-05.
- **Replace or remove:**
  - Pass the caller's `CancellationToken` for queries; keep the non-cancellable commit. Delete `Execution` if it ends up unused.
  - Add one "send as actor" helper per host to replace the six scope/Set/Send copies; one `ClientInfo` factory; one cookie reader; one receipt cleanup.
  - Move IdP-initiated revocation and reconcile linking into Identity commands so they are audited, and take the raw identity SQL out of the Server host.
  - Log the swallowed exceptions.
  - Cursor-page or flag the truncated lists.
  - Inline `IReceiptCodec<>`.
  - Use instance semaphores.
- **Verification:** `task verify:dotnet`, `task test:integration`, `task test:security`.
- **Effort:** M. **Risk:** low–medium.

### B7. Settle persistence (needs D5; after B5)

- **Finding:** ARC-02.
- **Option A (EF for writes and simple reads):** move module writes to EF with its concurrency tokens; keep SQL for PBAC, keyset listing, sitemap and the outbox.
- **Option B (EF as migration model only):** drop the unused Identity and Foundation runtime contexts and the unused concurrency tokens, and state the SQL-first rule in AGENTS.md.
- **Either way:** one source of schema truth after B5's squash.
- **Verification:** the full .NET suite on PostgreSQL 18.7, `Migrations.Tests`, and the benchmark scripts for the session-checked calls (they must not regress).
- **Effort:** L for option A, S for option B. **Risk:** high for A, low for B.

### B8. Simplify the frontend (after B3)

- **Findings:** WEB-01, WEB-02, WEB-04, WEB-05 (bounded by D6), WEB-06, WEB-09, ARC-09 (UI part).
- **Replace or remove:**
  - Reduce the query layer to keyed `resource()`/`linkedSignal` loaders plus TransferState, and replace infinite-query pagination with a page-token stack.
  - Use `canMatch` guards instead of the shell gate.
  - In staff routes, use NG-ZORRO select, dropdown, drawer, spin and skeleton instead of `vs-*` and CDK.
  - Move submitted forms to Signal Forms.
  - Remove the Branch/Warehouse/Resource scope options.
  - Break the api↔session cycle with an injection token.
  - Remove unrequired multi-tab pieces.
- **Estimated reduction:** 500–800 source lines. Some lines move rather than vanish.
- **Verification:** `task verify:web`, `task test:e2e` (axe included) with `E2E_SCREENSHOTS=1` reviewed against the approved references, and the bundle budget.
- **Effort:** M–L. **Risk:** medium.

### B9. Toolchain and configuration

- **Findings:** DEP-02 (needs D4), ARC-08, ARC-12.
- **Replace or remove:**
  - Remove the Vite+ override and use one formatter.
  - Bind settings with `IConfiguration` + Options + `ValidateOnStart`, with a key-per-file provider for `/run/secrets`. Credentials stay file-only.
  - Fold `Vietstar.Hosting` into the hosts or into Database.
- **Verification:** `task verify`, host start-up tests (`Hosts.Tests`: production refuses missing settings), candidate stack up, `task test:e2e`.
- **Effort:** M. **Risk:** medium.

### B10. Infrastructure scripts and CI time

- **Findings:** INF-03, INF-04, CI-01.
- **Replace:**
  - One `lib/backup.ps1` and one `lib/postgres.ps1` instead of three copies.
  - Digest pins for postgres, garage, mailpit and caddy; the pin check covers `.cs` harnesses.
  - Each image built once per pipeline and passed to web-e2e; `node_modules` and NuGet cached across jobs.
- **Verification:**
  - `task test:scripts`.
  - The `infrastructure` CI job, including its backup and restore steps.
  - `task candidate:backup` and `candidate:restore-verify`.
  - CI wall time compared with the 9.0 min median recorded in this audit.
- **Effort:** M. **Risk:** low–medium.

### B11. Authentication on framework primitives (spike first; optional)

- **Findings:** ARC-06, SEC-06.
- **Spike:** a session-cookie `AuthenticationHandler` that fills `HttpContext.User` from the session table. RPCs then declare their requirement through metadata or an interceptor instead of calling `CallerAuthenticator` by hand. Antiforgery stays custom only where gRPC-Web needs it. Data Protection key wrapping moves to certificates, with a documented rotation procedure.
- **Decide after the spike.** Adopt only if it removes code and keeps every `test:security` case green.
- **Effort:** L. **Risk:** high.

## Outcome (2026-12-16)

Findings after the remediation and the Phase 05.7 reconciliation (`post-migration-findings.md`, one classification
each; `phase-05.7-operational-closure.md`): Fixed 28, Accepted trade-off 12, Deferred with justification 8, Blocked by
owner decision 0, Verified false positive 0. Every pull request below is merged; the B5 findings count as fixed because
the release that carries them runs on DEMO, not because the pull request merged.

| Batch | Pull request | State | Result |
|---|---|---|---|
| B1 | #22 | merged `3886dd5` | Sign-out revokes during a Keycloak outage; release builds checked in CI; tunnel token as a file |
| B2 | #23 | merged `df2e428` | Operating documents true; later proposals written |
| B3 | #24 | merged `f4fc714` | Audit-record rule, query and settle tests |
| B4 | #25 | merged `e740039` | Dead code and unused pins removed |
| B5 | #33 | merged `7ef45b8`; deployed to DEMO 2026-12-16 | Rust compatibility layer retired (SQLx history, password import, native sessions, deprecated RPCs, `modules/application`); migration `RetireRustCompatibility`; owner checklist in `cutover.md` |
| B6 | #26 | merged `8314ce1` | Cancellation from the call, audited IdP revocation, one copy of the request helpers, logging, admission limits per instance, correlation id from trusted proxies only |
| B7 | #29 | merged `ab1fbf7` | EF Core first: raw SQL call sites 134 to 104, the rest classified in `docs/architecture/persistence.md` |
| B8 | #31 | merged `d7fecbf`; e2e 39/39 on the candidate stack | `resource()` data loading, route guards, Signal Forms everywhere, global-scope-only forms, no import cycle; the screenshot review fixed icon buttons and a panel gap that were broken on `main` |
| B9 | #28, #32, #34 | merged `0007fc7`, `7d562af`, `9ed27d9` | SMTP modes aligned and verified with Keycloak; one formatter (Oxfmt) and no Vite override; worker and admin without ASP.NET Core |
| B10 | #30 | merged `beb54d0` | Shared backup helpers, digest pins, each image built once per pipeline |
| Cloudflare | #27 | merged `2a18615` | Terraform never reads or stores the tunnel token |
| B11 | none | deferred | See below |

**B11 decision: deferred, with the evidence.** With the native path gone (B5), the custom authentication layer is
the session cookie, CSRF for gRPC-Web and caller resolution: `CallerAuthenticator`, `WebSecurity`, the Identity
session store, `AuthEndpoints` and `IdentityServer`, 1,227 lines, with 39 explicit `CallerAsync`/`Anonymous` calls. An
ASP.NET Core authentication handler would replace only the cookie parsing and caller lookup (about 150 lines) and
add a handler, an interceptor and per-RPC metadata, while the session table, PBAC, CSRF and the fail-closed rules
stay. The saving is small against a high-risk change to the most security-sensitive code, so no spike was run.
SEC-06 (Data Protection wrapping) stays an accepted, documented trade-off until the owner adds a certificate secret.

**Merge order.** #26, #27 and #29 are merged. #28, #34 and #30 merge cleanly in any order; #33 only after D1/D2
(`main` is merged into it in `56be6c5`, resolving its four conflicts with B6, which had renamed the helpers B5 edits). #31 before #32; #32 conflicts
with #30 and #31 in `rules.ts`, `ci-pipeline.md` and the web README (mechanical). A local trial merge of all
branches (`bf269e7`, not pushed), with those conflicts resolved, builds with no warnings and passes every .NET suite
(324 tests), the web unit tests (180), `lint:web`, `verify:contracts`, `check:architecture` and `test:scripts`.

**Size against the estimate** (authored production code, the audit's method; docs and configuration excluded):
45,411 lines at the audit, 44,474 with every open pull request merged locally (−937, of which B5 −860). Tests went
from 16,980 to 18,201 lines. The estimate above (−2,000 to −3,300 for B5–B10) was not reached: B8 added route
guards and kept the multi-tab session guarantees, B7 replaced SQL with EF calls of similar length, and B10 traded
duplicated scripts for tested shared helpers. Simplifications that would have cut lines by weakening correctness
were rejected (see WEB-02, WEB-05, ARC-08).

## Suggested order and dependencies

```mermaid
flowchart LR
  D[Owner decisions D1–D7] --> B5
  B1[B1 security + release] --> B2[B2 docs]
  B2 --> B3[B3 tests first]
  B3 --> B4[B4 dead code]
  B4 --> B5[B5 retire Rust compat]
  B5 --> B6[B6 backend consistency]
  B5 --> B7[B7 persistence]
  B3 --> B8[B8 frontend]
  B4 --> B9[B9 toolchain + config]
  B4 --> B10[B10 scripts + CI]
  B6 --> B11[B11 auth spike, optional]
```

B1 to B4 are safe to do before any Phase 06 work. B5 to B10 can run in parallel worktrees once their prerequisites
are merged; they touch disjoint areas (backend, frontend, infrastructure). One orchestrator integrates, as AGENTS.md
requires.

## Estimated scope

| Batches | Effort | Rough authored-line change |
|---|---|---|
| B1–B4 (correctness, security, docs, tests, dead code) | 5–8 days | −700 to −900, plus about +300 tests |
| B5–B7 (retire compatibility, backend consistency, persistence option B) | 5–8 days | −1,200 to −2,000 |
| B8–B10 (frontend, toolchain, scripts and CI) | 8–12 days | −800 to −1,300 |
| B11 (optional spike) | 3–5 days | unknown until the spike |

These are estimates for planning, not commitments. For scale, the codebase today is 48,594 authored code lines and
71,385 authored lines overall (`post-migration-source-metrics.json`).
