# Application performance quick wins

Implementation plan for the findings of the
[application performance audit](../audits/application-performance-audit.md) of 2026-12-21 (`a2946f9`). The owner
approved it in principle and batches B0 to B9 are implemented on the branch, with M3 and M2's bundle and
first-view measurements (the checklist below, and the
[results](../audits/application-performance-results.md)). Still open: M1's CPU profile and GC measurements, and
M2's Lighthouse run and load run from a DEMO verify instance. Nothing has been applied to DEMO: that apply, B8's
health-check settings included, waits for the owner.

## Scope

In scope: application source, runtime and build configuration, the Caddy templates, the existing Terraform
modules, PostgreSQL queries and indexes, frontend assets and rendering, and a repeatable benchmark.

Out of scope, as the audit brief set it: new infrastructure (cache servers, replicas, brokers, CDN), operating
system or hardware changes, architectural rewrites, paid services. Resource limits are not raised to hide a cost.

## Goals and non-goals

Goals:

1. Send text compressed: at least 75 % fewer bytes for scripts, stylesheet and pages on a first visit.
2. Remove database round trips that check or lock nothing new: at least two per authenticated query and three
   per idempotent command.
3. Bring the idle worker under three statements a second.
4. Make the first view of each public page fetch only what it shows first.
5. Leave a benchmark in the repository that reproduces the audit's numbers, so each batch reports before and
   after.

Non-goals:

- Raising the throughput ceiling. The edge's CPU limit sets it, and that is an owner decision.
- Changing any guarantee: authorization recomputed on every request, immediate catalog consistency of rendered
  pages, immediate effect of unpublishing on media, idempotency receipts, the outbox, the audit trail.
- Indexes or query rewrites for data sizes the application does not have. Those are measured first (M3).

## Prioritized batches

Each batch is one pull request. Every batch runs the checks of `AGENTS.md` that apply to what it touches; the
"Regression checks" line names the ones that matter most.

### B0 Benchmark harness

- **Objective**: a script that reproduces the audit's baseline on the candidate stack and writes one JSON file.
- **Findings**: none; it serves all of them.
- **Files**: new `scripts/perf/baseline.ts` and `scripts/perf/baseline.test.ts`; `Taskfile.yml` (a `perf:baseline`
  task); `scripts/ci/rules.ts` (so the new directory maps to the scripts job);
  `docs/infrastructure/application-development.md` (how to run it).
- **Steps**:
  1. Transfer check: for `/`, `/products`, `/contact` and every script, stylesheet and font the homepage names,
     record bytes received, `Content-Encoding`, `Cache-Control` and `ETag` for `gzip`, `br`, `zstd` and none.
  2. Latency: reuse `infra/scripts/tests/load-client.ts` for cached pages, uncached pages (unique query
     strings), a public image and anonymous `ListPublishedProducts`; report p50, p95, p99 and requests per
     second at concurrency 1 and 8.
  3. Idle: `docker stats` samples for 60 s, and the `pg_stat_database` commit delta over the same 60 s, read
     inside the PostgreSQL container with its mounted password file (never printed).
  4. Optional staff phases (`GetCurrentUser`, `ListUsers`, upload of a 10 MiB JPEG) when the environment names
     an E2E administrator, as `scripts/ci/e2e.sh` does.
- **Tests**: unit tests for the percentile and report code.
- **Benchmark command**: `task perf:baseline`, with `PERF_OUT=<file>.json` in the environment for the report
  file (the task forwards no arguments).
- **Acceptance**: two runs on an idle candidate agree within 15 % on every p50; the transfer table matches the
  audit's.
- **Regression checks**: `task test:scripts`, `task check:architecture`.
- **Effort**: 1 day. **Rollback**: delete the script and the task.
- **Not a CI gate**: it needs the candidate stack and a quiet machine. No build, lint or test may depend on it.

### B1 Compress text responses

Done on 2026-12-21. The owner asked for Zstandard and gzip at the edge to be evaluated first; the measurements
(`docs/audits/application-performance-results.md`) decided the split below.

- **Objective**: scripts, stylesheet and pages reach the browser compressed, without spending the edge's CPU on
  files that never change.
- **Findings**: PERF-001.
- **What was built**:
  1. `apps/web/scripts/precompress.ts` writes `.br` (quality 11) and `.gz` (level 9) beside each text file over
     1 KB in `dist/web/browser`; `docker/web.Dockerfile` and `task verify:web` run it after the build.
  2. `apps/web/src/precompressed.ts`, in front of `express.static`, sends the copy the browser accepts (Brotli,
     then gzip) with the file's own content type, `Vary: Accept-Encoding` and the same `Cache-Control`.
  3. `apps/web/src/compressed-page.ts` gives each rendered HTML page a gzip copy, made once; `PageCache` keeps
     it with the page and counts it in `maxBytes`. A client that accepts gzip gets the copy; every page carries
     `Vary: Accept-Encoding`. The CSP is still computed on the uncompressed page.
  4. The edge (`infra/config/caddy/Caddyfile.candidate.tftpl`, used by the candidate and DEMO) has `encode gzip`
     for the renderer's route as the fallback for text that arrives uncompressed. An answer that already has a
     `Content-Encoding` is left alone, so the edge compresses almost nothing itself. gRPC-Web, `/api`, `/media`,
     Keycloak, images and fonts are outside the directive.
- **Not built, and why**: Zstandard at the edge (no smaller than gzip at Caddy's levels, two to three times the
  memory, a third of the page throughput under 48 connections); compression of cached pages at the edge alone
  (correct, but the 0.25-CPU edge then served 193 to 258 cached pages a second instead of 527 to 585); compression in the DEV edge
  (`Caddyfile.tftpl` proxies the Vite development server).
- **Tests**: `apps/web/src/precompressed.spec.ts` (negotiation, `q=0`, `Vary`, pass-through);
  `compressed-page.spec.ts` and `page-cache.spec.ts` (the copy, its selection, the byte bound); the SSR smoke
  (Brotli, gzip and plain for `main-*.js`; gzip and plain for `/`); `infra/scripts/tests/candidate-routing.tests.ps1` (gzip with `Vary`
  for pages, pass-through for precompressed answers, images, fonts, small answers, `/api`, `/media`, sitemaps,
  Keycloak and gRPC-Web frames).
- **Regression checks**: `task verify:web`, `task test:e2e`, `task test:proxy:candidate`.
- **Rollback**: revert the commit and deploy the previous release; the edge block and the renderer part are
  independent of each other.
- **Deployment note**: the edge template change recreates the Caddy container when the owner applies it to
  DEMO. Nothing was applied to DEMO.

### B2 Receipt lock and idle worker

- **Objective**: remove statements that do nothing.
- **Findings**: PERF-002, PERF-003.
- **Files**: `src/Vietstar.Database/Pipeline/Receipts.cs`, `CommandTransactionBehavior.cs`;
  `src/Vietstar.Outbox/OutboxWorker.cs`, `OutboxStore.cs`; `tests/Vietstar.Foundation.Tests/CommandPipelineTests.cs`
  and the outbox tests (additions only).
- **Steps**:
  1. `CompleteAsync` no longer takes the advisory lock; it becomes reachable only after `AcquireAsync` (internal
     to the behavior).
  2. While idle, the worker confirms the registry when `OutboxWorkerOptions.RegistryCheckInterval` (30 s) has
     elapsed since the last confirmation, not on every empty poll.
  3. The exhausted-event probe is one autocommit statement; the locking transaction opens only when it returned
     rows.
- **Tests to add**: a test that counts statements for one keyed command; a test that a superseded idle worker
  reports the mismatch within `RegistryRetry` and moves no event in between; a test that exhausted events are
  still reaped.
- **Benchmark**: `task perf:baseline` idle phase (508 commits a minute before).
- **Acceptance**: the receipt row and its fingerprint bytes identical for a fixed request; replay and concurrent
  duplicates behave as before; idle commits per minute down by at least 150.
- **Regression checks**: `task test:integration`, `task check:architecture`.
- **Effort**: 0.75 day. **Rollback**: revert. The two findings are separate commits and can be reverted apart.

### B3 First view of public pages

- **Objective**: prioritise the largest image and stop preloading unused fonts.
- **Findings**: PERF-004, PERF-005.
- **Files**: `apps/web/src/app/features/site/catalog-ui.ts`, `products-page.ts`, `site-pages.spec.ts`;
  `apps/web/src/styles/fonts.css`, `app.css`; `apps/web/scripts/ssr-smoke.ts`; `scripts/perf/first-view.ts`.
- **Steps**:
  1. `ProductCard` gets an `eager` input (no `loading="lazy"`); the products page sets it for the first four.
     The product page's main photograph gets `fetchpriority="high"`.
  2. Declare only the Vietnamese and Latin subsets of Be Vietnam Pro (`styles/fonts.css`, with the package's
     `unicode-range` values). Removing the Latin Extended preload tags was tried first and saved nothing: that
     subset's range overlaps ă, đ, ơ and ư, so Vietnamese pages still downloaded it.
- **Tests**: specs for the attributes; SSR smoke counts six font preloads.
- **Benchmark**: `node scripts/perf/first-view.ts` (Chromium, emulated slow phone) with
  `PERF_PAGES=/,/products,/products/<slug>` (the default is the first two) for `/`, `/products` and one
  product page, five runs each, before and after; the transfer table of B0.
- **Acceptance**: six font preloads, about 40 KB fewer font bytes on a first view; LCP not worse on any page;
  e2e screenshots unchanged, with Vietnamese copy and `₫` in Be Vietnam Pro.
- **Regression checks**: `task verify:web`, `task test:e2e` with `E2E_SCREENSHOTS=1`.
- **Effort**: 0.5 day. **Rollback**: revert.
- **Owner input**: confirm that copy in other languages is not expected (audit, decision 6).

### B4 Authorization in one round trip

- **Objective**: the principal check and the grant statements travel together.
- **Findings**: PERF-006.
- **Files**: `src/Vietstar.Database/DatabaseSession.cs` (a guarded batch entry point);
  `src/Vietstar.Identity/Access/IdentityAccess.cs`; `tests/Vietstar.Architecture.Tests` (allow the entry point,
  nothing else); `tests/Vietstar.Identity.Tests/AuthorizationTests.cs` (additions);
  `docs/architecture/persistence.md`.
- **Steps**:
  1. `DatabaseSession.Batch()` returns an `NpgsqlBatch` on the session's connection and transaction, under the
     same statement guard as `Sql()`.
  2. `RequireAllAsync`, `AllowedScopesAsync` and `GrantScopesAsync` add the existing SQL strings to one batch,
     in the present order, and read the result sets in that order. The first failing result throws what it
     throws today.
- **Dependencies**: none. B9 uses the entry point.
- **Tests to add**: statement and round-trip counts for a one-permission and a two-permission request; denial
  on the principal, on the first and on the second permission each give the same error code as before.
- **Benchmark**: the staff phases of B0 (`GetCurrentUser`, `ListUsers`), and PostgreSQL CPU during them.
- **Acceptance**: every existing Identity, security and Catalog permission test passes unchanged; `ListUsers`
  costs 5 round trips; no change in which rows are share-locked by a command.
- **Regression checks**: `task test:security`, `task test:integration`, `task check:architecture`.
- **Effort**: 1.5 days. **Rollback**: revert.

### B5 Page cache keys, validators and the render deadline

- **Objective**: campaign links hit the cache, repeat views revalidate, a hung backend fails fast.
- **Findings**: PERF-011, PERF-012, PERF-013.
- **Files**: `apps/web/src/server.ts`; `apps/web/src/page-cache.ts` and spec; new `apps/web/src/cache-key.ts`
  and spec; `apps/web/src/app/core/api/server-transport.ts`; `apps/web/scripts/ssr-smoke.ts`;
  `apps/web/public/images/storefront` and the templates that name those files, if hashed names are chosen.
- **Steps**:
  1. `cacheKey(host, url)`: the path plus the parameters each server-rendered route reads, sorted; one key for
     client-rendered routes; `HEAD` uses the `GET` entry.
  2. One shared render per key when the revision is unavailable.
  3. A strong `ETag` per stored variant; `If-None-Match` answered with `304` after the revision check.
  4. A 3 s deadline on the server transport.
- **Dependencies**: B1.
- **Tests to add**: a spec that enumerates the server-rendered routes and fails when a route reads a query
  parameter the key drops; `304` at the same revision and `200` after it changes; a delayed stub backend fails
  the render in about 3 s.
- **Benchmark**: 20 requests to `/?utm_source=<unique>`: cached latency after, about 28 ms p50 before.
- **Acceptance**: the consistency test of the page cache passes unchanged; `/products?q=a` and `?q=b` remain
  distinct; canonical links unchanged; the smoke check "Documents revalidate" passes.
- **Regression checks**: `task verify:web`, `task test:e2e`.
- **Effort**: 1.75 days. **Rollback**: revert.

### B6 Image bytes copied once

- **Objective**: no second copy of an image on upload or download.
- **Findings**: PERF-008, PERF-009 (first step only).
- **Files**: `src/Vietstar.Transport.Grpc/Catalog/CatalogGrpcServices.cs`;
  `src/Vietstar.Catalog/Media/ProductImages.cs`, `ImageProcessor.cs`, `MediaStore.cs`;
  `src/Vietstar.Server/Catalog/MediaEndpoints.cs`; their tests.
- **Steps**:
  1. Confirm in Magick.NET 15.1.2 that the calls in use accept a span. If one does not, stop and report: no
     workaround that copies elsewhere.
  2. Pass `ReadOnlyMemory<byte>` from the protobuf message to the processor.
  3. `MediaStore.GetAsync` returns the buffer it filled, not a copy of it.
- **Tests**: the existing image tests unchanged; a test that the stored renditions of a fixed input are
  byte-identical to the current ones.
- **Benchmark**: `dotnet-counters monitor System.Runtime` on the candidate server during 20 uploads of a
  10 MiB JPEG and during 200 image downloads: allocated bytes, gen-2 count, large-object heap size.
- **Acceptance**: allocation per upload lower by about the file's size; responses identical.
- **Regression checks**: `task verify:dotnet`, `task test:integration`, `task test:e2e` (upload flow).
- **Effort**: 1.25 days. **Rollback**: revert.

### B7 Staff screens: shared lookups and the board's poll

- **Objective**: one lookup per screen; a poll that cannot starve itself.
- **Findings**: PERF-017, PERF-018.
- **Files**: `apps/web/src/app/features/identity/shared/access.ts`, `users/user-access.ts`,
  `users/user-effective.ts`; `apps/web/src/app/features/pos/preparation-page.ts`; their specs.
- **Steps**:
  1. A page-scoped provider holds the branch list and the permission list; the scope label and the fields read
     from it.
  2. The board skips a tick while a request is in flight, stops while `document.hidden` and refetches on
     `visibilitychange`.
- **Tests to add**: one `ListBranches` for a table of several scoped grants; the board updates when a response
  takes longer than the interval; no request while hidden.
- **Acceptance**: the network panel shows one `ListBranches` and one `ListPermissions` on a user's access tab.
- **Regression checks**: `task verify:web`, `task test:e2e`.
- **Effort**: 0.75 day. **Rollback**: revert.

### B8 Health probes and the edge log

- **Objective**: containers report healthy when they are; the access log holds requests.
- **Findings**: PERF-014, PERF-015.
- **Files**: `infra/terraform/modules/backend/main.tf`, `modules/web/main.tf`, `modules/keycloak/main.tf`;
  `infra/config/caddy/Caddyfile.candidate.tftpl`; `infra/scripts/tests/edge-template.ps1` or
  `candidate-routing.tests.ps1` (an assertion for the skipped log).
- **Steps**: `start_interval = "1s"` for the server and the renderer, `"2s"` for Keycloak; `log_skip /healthz`.
- **Benchmark**: time from container start to first healthy state (`docker inspect`), and the duration of the
  blue-green rehearsal, before and after.
- **Acceptance**: first healthy state within 3 s of readiness; no `/healthz` line in a minute of idle edge log;
  real requests still logged.
- **Regression checks**: `task verify:infra`, `task test:proxy`, `task test:proxy:candidate`,
  `task test:blue-green:rehearsal`.
- **Effort**: 0.5 day. **Rollback**: revert the files; an apply recreates the containers once more.
- **Approval**: the change to DEMO is applied by the owner, not by an agent.

### B9 Starting a line in fewer round trips

- **Objective**: resolve recipes and write stock movements in batches, under the same locks.
- **Findings**: PERF-019.
- **Files**: `src/Vietstar.Operations/Recipes/RecipeBook.cs`; `src/Vietstar.Operations/Inventory/StockLedger.cs`;
  `src/Vietstar.Operations/Sales/Features/StartLinePreparation.cs`; the Operations tests.
- **Steps**:
  1. One statement resolves the newest branch and company recipe for every subject of the line; one loads their
     lines. The fallback rule stays in C#.
  2. The stock statements go out unchanged, in ascending ingredient order, as one batch.
- **Dependencies**: B4.
- **Tests to add**: the balances and movements of a fixed scenario equal the current ones row for row; two
  concurrent line starts sharing ingredients complete without a deadlock; a statement count.
- **Benchmark**: statements and duration of `StartLinePreparation` for a line with three modifiers and eight
  ingredients.
- **Acceptance**: about 12 round trips where there were about 40; every existing Operations test unchanged.
- **Regression checks**: `task test:integration`, `task check:architecture`.
- **Effort**: 2 days. **Rollback**: revert.

### Measurement batches

These produce numbers and a recommendation, not a change. Each ends with a short addendum to the audit.

| Batch | Measures | Findings | Effort |
|---|---|---|---|
| M1 | A CPU profile of `GetCurrentUser` and `ListUsers` after B4 (`dotnet-trace`); GC pauses and resident memory during concurrent large uploads after B6 | PERF-021, 022, 028 | 1 day |
| M2 | A fresh production build's `browser-stats.json` and a Lighthouse run after B1 and B3; a load run on a DEMO verify instance against the candidate | PERF-016, 020, 030, 031, 032 | 1 day |
| M3 | `EXPLAIN (ANALYZE, BUFFERS)` on a disposable database seeded with 100,000 products, 100,000 orders for one branch and 2,000,000 audit rows, for the statements the audit names | PERF-023, 024, 025, 026 | 1.5 days |

M3 needs a seeding script for a disposable database (`task db:*` on the local stack). It is the one piece of new
tooling in the measurement work and stays out of CI.

## Dependency graph

```mermaid
flowchart LR
  B0[B0 benchmark] --> B1[B1 compression]
  B0 --> B2[B2 receipt lock, idle worker]
  B0 --> B3[B3 first view]
  B0 --> B4[B4 authorization batch]
  B1 --> B5[B5 cache keys, ETag, deadline]
  B4 --> B9[B9 line start]
  B4 --> M1[M1 profile]
  B6[B6 image copies] --> M1
  B1 --> M2[M2 bundle and vitals]
  B3 --> M2
  B7[B7 staff screens]
  B8[B8 probes, edge log]
  M3[M3 plans at scale]
```

B2, B3, B4, B6, B7, B8 and M3 are independent of each other. B0 is a dependency only in the sense that each batch
reports against it; a batch may start before B0 merges if its numbers are taken by hand.

## Recommended order

1. B0, then B1: the largest measured gain, and the harness that proves it.
2. B2 and B3: small, low risk, independent.
3. B4: the largest server-side gain per authenticated call.
4. B5, B7, B8: each under two days.
5. B6, then M1.
6. B9 once B4 is in.
7. M2 and M3 when convenient. M3 before any branch accumulates months of orders.

## Testing and benchmarking

- **Environment**: a named candidate instance of its own (`bench`), built from the commit under test
  (`pwsh -File infra/scripts/candidate.ps1 build -Instance bench`, then `up` and `seed`, or the tasks with
  `VIETSTAR_CANDIDATE_INSTANCE=bench`; `docs/infrastructure/application-development.md`, Performance baseline),
  production configuration, DEMO's limits. Never DEV, never DEMO. Before recreating or removing
  the stack, check that no other session is using it.
- **Before and after**: `task perf:baseline` against the base commit's application and against the branch's,
  on an otherwise idle machine, twice each. A pull request quotes both files' figures for the metrics its batch
  names. A base commit older than this plan has neither `-Instance` nor `task perf:baseline`, so neither is
  run from it. `candidate.ps1 build` builds the images from the tree it is in (`docker/<name>.Dockerfile`, the
  repository as context): in a second worktree of the branch, put the base revision's application under the
  branch's tooling (`git restore --source=<base> -- src apps packages contracts docker`, leaving `infra/` and
  `scripts/`), build, `up` and `seed` the `bench` instance there, and run the branch's harness against it. The
  milestones in the results compared two commits of the branch, which both had the tooling.
- **Steady state only**: the harness does not restart a container or record a first request. Each load
  measurement makes `2 × connections` warm-up attempts and then measures, so its figures are no evidence
  about a cold start; time to healthy is measured apart (results, B8).
- **Core Web Vitals**: `node scripts/perf/first-view.ts` in the Playwright Chromium (empty cache, emulated slow
  phone), five runs, median, with `PERF_PAGES` naming `/`, `/products` and one product page. INP needs interaction and is recorded from the Playwright
  flows' traces only as an indication.
- **Database**: round trips are counted by a test helper that wraps the data source (B2, B4, B9); plans are
  read with `EXPLAIN (ANALYZE, BUFFERS)` on seeded disposable databases (M3).
- **Scenarios the harness cannot run without a staff account** (sign-in, staff lists, product update, upload,
  publishing while pages are cached): the optional staff phases of B0. Publishing while cached is already
  covered for correctness by the page-cache tests and the e2e flows.
- **Functional checks**: every batch runs the `AGENTS.md` checks for what it touches; frontend batches run
  `task test:e2e` with screenshots.

## Preventing regressions

- **Bundle**: the existing gate (`apps/web/scripts/check-bundle.ts`, 212,000 bytes gzip) stays. After M2, set
  the stylesheet's own budget in the same script if PERF-016 is taken.
- **Compression**: the SSR smoke asserts `content-encoding` and `vary` (B1), so a build that stops compressing
  fails `task verify:web`.
- **Font preloads**: the SSR smoke counts them (B3).
- **Round trips**: the statement-count tests of B2, B4 and B9 fail when a round trip returns.
- **Idle worker**: the outbox test of B2 bounds statements per idle poll.
- **Cache key**: the route-parameter spec of B5 fails when a route starts reading a parameter the key drops.
- **Latency and throughput** are not gated in CI: shared runners are too noisy for a 15 % threshold. The
  harness is run by hand for a batch that names a latency metric, and its JSON is attached to the pull request.

## Definition of done

For each batch:

- The finding's acceptance criteria hold, shown with before and after figures from the same machine.
- No existing test was changed to pass, removed or skipped.
- The applicable checks pass locally and in CI: `task verify` (or its parts), `task test:integration`,
  `task test:security`, `task check:architecture`, `task test:scripts`, `task test:e2e` for what the stack runs.
- No new dependency, no raised baseline in `scripts/fitness/baseline.json`, no change to a protobuf contract
  that is not additive, no change to stored formats (receipts, cursors, outbox payloads, object keys).
- Documents that described the old behaviour are corrected in the same pull request.
- The rollback was stated in the pull request.

## Implementation checklist

- [x] Owner approves the batches and answers the decisions below (2026-12-21)
- [x] B0 benchmark harness (`scripts/perf`, `candidate.ps1 -Instance`); baseline recorded at `6daf1ad`
- [x] B1 compression (PERF-001): precompressed scripts and styles, gzip at the edge for pages
- [x] B2 receipt lock and idle worker (PERF-002, 003)
- [x] B3 first view (PERF-004, 005); FCP, LCP and CLS measured in Chromium (results report)
- [x] B4 authorization batch (PERF-006); round trips pinned by tests, staff phases measured before and after
- [x] B5 cache keys, validators, deadline (PERF-011, 012, 013); storefront image names deferred
- [x] B6 image copies (PERF-008, 009); renditions byte-identical
- [x] B7 staff screens (PERF-017, 018)
- [x] B8 probes and edge log (PERF-014, 015) in the modules and the template
- [ ] B8 applied to DEMO by the owner
- [x] B9 line start (PERF-019); 35 round trips to 17
- [x] M2 (bundle contents, first view) and M3 (`scripts/perf/scale-seed.sql`, `scale-explain.sql`) measured; statuses written in the audit
- [ ] M1 CPU profile and GC pauses: needs diagnostic tools beside the server image; Lighthouse and the load run from a DEMO verify instance were not done
- [x] Final baseline recorded and compared with the first (results report, 2026-12-22)

## Summary

| ID | Finding | Layer | Priority | Evidence | Impact | Effort | Risk | Batch |
|---|---|---|---|---|---|---|---|---|
| PERF-001 | Text responses uncompressed | Delivery, SSR | P0 | Measured | High | 1 d | Low | B1 |
| PERF-002 | Receipt lock taken twice | Database | P0 | Verified | Low | 2 h | Low | B2 |
| PERF-003 | Worker idle statements | Worker | P0 | Verified | Low | 0.5 d | Low | B2 |
| PERF-004 | Photographs not prioritised | Frontend | P1 | Verified | Medium | 2 h | Low | B3 |
| PERF-005 | Nine font preloads | Frontend | P1 | Measured | Medium | 2 h | Low | B3 |
| PERF-006 | Authorization round trips | Database | P1 | Verified | Medium | 1.5 d | Low–medium | B4 |
| PERF-008 | Upload copies the image | .NET | P1 | Verified | Low–medium | 1 d | Low | B6 |
| PERF-009 | Media response buffered twice | .NET | P1 | Verified | Low | 2 h | Low | B6 |
| PERF-011 | Page-cache key is the raw address | SSR | P1 | Verified | Medium | 1 d | Low–medium | B5 |
| PERF-012 | Pages have no validator | SSR | P1 | Measured | Medium | 0.5 d | Low | B5 |
| PERF-013 | 15 s render deadline | SSR | P1 | Verified | Low | 1 h | Low | B5 |
| PERF-014 | Probes without `start_interval` | Deployment | P1 | Verified | Medium | 2 h | Low | B8 |
| PERF-015 | Probe fills the access log | Delivery | P2 | Measured | Low | 1 h | Low | B8 |
| PERF-017 | `ListBranches` per row | Frontend, RPC | P1 | Verified | Medium | 0.5 d | Low | B7 |
| PERF-018 | Board poll cancels itself | Frontend | P1 | Verified | Medium | 2 h | Low | B7 |
| PERF-019 | Line start under locks | Database | P1 | Verified | Medium | 2 d | Medium | B9 |
| PERF-016, 020, 030, 031, 032 | Stylesheet split, recipes fan-out, slot file, feature chunks, lead form | Frontend, delivery | P2 | Mixed | Unmeasured | — | — | M2 |
| PERF-021, 022, 028 | Read-only round trip, EF options, decode memory and GC | Database, .NET | P2 | Mixed | Unmeasured | — | — | M1 |
| PERF-023 to 026 | Revision scan, order board, audit list, generic plans | Database | P2 | Hypothesis | At scale | — | — | M3 |
| PERF-007, 010, 027, 029, 033 | Double upload authentication, sequential writes, renditions, ReadyToRun, audit retention | Various | P2–P3 | Verified | Low or owner decision | — | — | none |

The full table, with every finding on its own row, is in the audit.

### Highest-value quick wins

1. **Compress text responses** (PERF-001, B1): 0.9 MB less on a first visit, measured sizes.
2. **Batch the authorization statements** (PERF-006, B4): two to four round trips fewer on every authenticated
   call.
3. **Normalise page-cache keys** (PERF-011, B5): campaign links served in 4 ms, not 28 ms.
4. **Validators on pages** (PERF-012, B5): repeat views transfer headers only.
5. **Six font preloads, not nine** (PERF-005, B3): 40 KB and three requests fewer per first view.
6. **Prioritise product photographs** (PERF-004, B3).
7. **One lookup per staff screen and a safe board poll** (PERF-017, 018, B7).
8. **Receipt lock once, quiet idle worker** (PERF-002, 003, B2).
9. **Probes with a start interval** (PERF-014, B8): about 8 s off each slot start.
10. **Line start in batches** (PERF-019, B9): about 40 round trips to about 12 under stock locks.

### Estimated effort

B0 to B9: about 11 working days for one engineer, review and candidate runs included. M1 to M3: about 3.5 days.
The first three items of the order above (B0, B1, B2, B3) are about 3.25 days and carry most of the measured gain.

### Not to be done yet

- Any index or query rewrite for scale (PERF-023 to 026) before M3.
- The second data source for queries (PERF-021) before B4 and M1.
- Splitting the stylesheet (PERF-016), incremental hydration (PERF-032) or feature chunks (PERF-031) before M2.
- Streaming media from Garage (the second step of PERF-009), JPEG shrink-on-load or a GC mode change
  (PERF-028), ReadyToRun (PERF-029).
- Caching the catalog revision, permissions or sessions; a longer lifetime for catalog media; gRPC-Web
  compression. The audit lists why each is rejected.
- Raising any container limit.

### Decisions requiring the owner

1. Approve the batches, in this order or another.
2. Edge CPU limit: keep 0.25 CPU, or change the approved budget.
3. Apply B8 to DEMO (containers are recreated).
4. Fonts: confirm latin and vietnamese subsets are enough (B3).
5. A staff account for benchmarks: a dedicated candidate stack, or permission to reset the E2E administrator
   on the shared one.
6. Audit retention (PERF-033).
7. A middle image rendition and WebP (PERF-027); client-side resize before upload.

### Metrics to track before and after

| Metric | Baseline (2026-12-21 unless noted) | Source |
|---|---|---|
| Text bytes transferred, first visit to `/` | about 1.13 MB | B0 transfer check |
| `/` HTML bytes, repeat view | 93,148 | B0 |
| Font preloads and bytes | 9, 141,184 | B0 |
| Cached page p50 / p95, kept-alive | 3.7 / 6.1 ms | B0 |
| Uncached page p50 / p95 | 27.8 / 76.6 ms | B0 |
| Pages per second, concurrency 8 | 551–585 (2026-12-15) | B0 |
| `GetCurrentUser` and `ListUsers` p50, requests per second | 9.8 ms, 520; 11.8 ms, 468 (2026-12-15) | B0 staff phases |
| Round trips: `ListUsers`, keyed catalog command, line start | 7, about 19, about 40 | Statement-count tests |
| Idle commits per minute, application database | 508 | B0 idle phase |
| Idle memory: server, worker, web | 111, 42, 24 MiB | B0 idle phase |
| Peak renderer memory under page load | 99 MiB (2026-12-15) | B0 |
| Allocated bytes and gen-2 count per 10 MiB upload | not measured | B6 |
| LCP on `/`, `/products`, a product page (emulated slow phone) | 4,276, 864, 672 ms | `first-view.ts` |
| Time from container start to healthy: server, web, Keycloak | 10 s, 10 s, 20 s (probe interval) | `docker inspect` |
| Initial script, gzip | 151,001 (gate 212,000) | `check:bundle` |
