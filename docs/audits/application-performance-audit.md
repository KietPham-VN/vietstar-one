# Application performance audit

Audit of the Vietstar One application as it stood on 2026-12-21 at `a2946f9`. The audit changed nothing in the
source, the configuration or any environment. The proposed batches are in
[application-performance-quick-wins.md](../plans/application-performance-quick-wins.md).

Every statement below is marked by how it is known:

- **Measured**: taken on 2026-12-21 from the running candidate stack, or from the 2026-12-14/15 benchmark
  ([phase-05.6-benchmarks.md](../plans/phase-05.6-benchmarks.md)).
- **Verified**: read in the source at `a2946f9`.
- **Estimate**: calculated from measured parts; not yet tried.
- **Hypothesis**: plausible, with no measurement behind it.

A round trip is one exchange between the application and PostgreSQL. Npgsql sends `BEGIN` with the next statement,
so opening a transaction is not counted as one; that is Npgsql's documented behaviour and was not traced here.

## Executive summary

- **Nothing compresses text on the wire.** The main script (495 KB), the stylesheet (261 KB), a 240 KB shared
  chunk and the 93 KB homepage leave the edge as they are, whatever `Accept-Encoding` says (measured). Gzip would
  make them 151, 35, 13 and 17 KB. Neither Caddy template has `encode`, the renderer has no compression and the
  image holds no pre-compressed files (verified). ADR 0005 says compression is delegated to Caddy; that step was
  never configured. This is the largest single gain and it needs no design change (PERF-001).
- **The server side is already fast for the current load.** A cached public page answers in 3.7 ms at the median
  and an uncached one in 28 ms (measured). The 2026-12-15 benchmark put pages at 551 to 585 requests per second
  and API calls at 468 to 659, all bound by the two Caddy containers at their 0.25 CPU limit, not by the
  application. No finding below changes that ceiling; raising it is a budget decision for the owner.
- **Authenticated calls spend most of their database time on round trips, not on queries.** A one-permission
  query costs 7 round trips, of which one is the handler's own statement; an idempotent catalog command costs
  about 19 (verified). Three changes remove 2 to 6 of them per call without touching what is checked or locked
  (PERF-002, PERF-006, PERF-021).
- **The worker talks to the database five times a second while idle** (verified); the idle candidate database
  commits 508 transactions a minute (measured). Two small changes bring the worker to about two statements a
  second (PERF-003).
- **The first view of a page fetches more than it needs.** The homepage preloads nine font files, 141 KB, three
  of them for a subset Vietnamese text does not use (measured). The first row of product cards and the product
  photograph are not prioritised (verified). Public pages download the whole NG-ZORRO stylesheet, which they
  never use (measured).
- **Several costs grow with data the application does not have yet.** The catalog revision read, the POS order
  board, the daily report and the identity audit list each scan a table that only grows (verified in the SQL;
  the cost is a hypothesis until measured on seeded data). They are in the plan as measure-first work, not as
  quick wins.
- **No finding requires new infrastructure, a new dependency or an architectural change.**

## Baseline

### Where and how

Measured on the owner's laptop (Windows 11, Docker Desktop) against the candidate stack that was already running:
production configuration, DEMO's container limits, a TLS Caddy in front of the edge Caddy. The measurements were
read-only: anonymous `GET` requests, `docker stats`, `docker inspect` and two statistics queries in the
candidate's PostgreSQL container.

| Limit | Effect |
|---|---|
| The candidate ran images built from `b5a709e`, 11 commits behind `a2946f9` | Bundle sizes are that build's. The commits since changed the storefront layout and sign-in, not the build or the edge |
| The candidate holds little data (one published product) | Query timings say nothing about scale. Those findings are hypotheses |
| No load tool is installed (`oha`, `k6`, `hey`, `bombardier` all absent) | Latency is from sequential `curl` requests. Throughput and concurrency figures are the 2026-12-15 benchmark's, not new |
| `curl` on this machine has no HTTP/2 | Every request below is HTTP/1.1 over TLS. Browsers use HTTP/2 to the TLS front |
| Staff scenarios need credentials; `candidate.ps1 e2e-admin` resets an account and signs it out everywhere | Sign-in, staff lists, product updates and image upload were not measured, so as not to disturb a stack another session may be using. The 2026-12-15 figures stand for them |
| DEMO was not touched beyond `docker stats` | Tailscale Serve, which terminates DEMO's TLS, was not checked for compression. It is a plain proxy; this is an assumption until one header check is made |
| Core Web Vitals were not measured on a real network | `scripts/perf/first-view.ts` measures FCP, LCP and CLS in Chromium on an emulated slow phone (results report); no Lighthouse or field data |

### Transfer sizes (measured)

Bytes received with `Accept-Encoding: gzip, br, zstd`. No response carried `Content-Encoding`. The gzip and
Brotli columns are the same files compressed locally (`gzip -6`, `brotli` at its default).

| Response | Sent | gzip | Brotli | `Cache-Control` |
|---|---|---|---|---|
| `main-*.js` (all initial JavaScript) | 495,162 | 151,001 | 129,517 | `public, max-age=31536000, immutable` |
| `styles-*.css` | 261,127 | 35,080 | 28,563 | same |
| Shared icon chunk (73 Lucide icons, preloaded on `/`) | 240,317 | 12,685 | 9,004 | same |
| Seven other chunks preloaded on `/` | 42,894 | not measured | not measured | same |
| `/` HTML | 93,148 | 16,905 | 14,415 | `no-cache`, no `ETag` |
| `/products` HTML | 49,097 | 11,417 | 9,908 | `no-cache`, no `ETag` |
| Nine preloaded fonts | 141,184 | already compressed | | immutable |
| Hero image, 1200 px WebP | 98,334 | already compressed | | `public, max-age=3600` |
| Catalog thumbnail (JPEG) | 2,803 | already compressed | | `public, no-cache`, strong `ETag` |

A first visit to `/` transfers about 1.13 MB of text (HTML, scripts, stylesheet) where gzip would transfer about
0.23 MB (estimate from the rows above, the seven small chunks taken at a typical 2.6 to 1).

The homepage HTML carries 35,276 bytes of inlined critical CSS. `styles-*.css` holds rules for 32 distinct
NG-ZORRO component prefixes (`.ant-select`, `.ant-table`, `.ant-tabs` and others), which public pages never render
(measured).

### Latency (measured, sequential)

| Request | p50 | p95 | Notes |
|---|---|---|---|
| `/`, kept-alive connection, cached page | 3.7 ms | 6.1 ms | n = 40 |
| `/products`, kept-alive, cached page | 3.7 ms | 6.2 ms | n = 40 |
| `/products?q=<unique>`, kept-alive, uncached render | 27.8 ms | 76.6 ms | n = 20; each address is a cache miss |
| `/`, new TLS connection each time | 19.2 ms | 31.6 ms | n = 40; about 15 ms is the handshake |
| `/healthz` at the edge, new connection | 15.8 ms | 32.4 ms | the floor for a new connection |
| Catalog thumbnail, new connection | 20.0 ms | 39.6 ms | includes the access check in PostgreSQL |

From the 2026-12-15 benchmark, concurrency 16 (8 for pages), through the same front: pages 7.2 to 7.5 ms p50 and
551 to 585 requests per second; `GetCurrentUser` 9.8 ms and 520 per second; `ListUsers` 11.8 ms and 468 per
second; `ListPublishedProducts` 7.2 ms and 659 per second; sign-in 96 to 173 ms sequential. p95 was 57 to 100 ms
in every phase, which is the edge at its CPU limit.

### Resources (measured)

Idle, 13 minutes after a host restart; memory in MiB against the limit.

| Container | Candidate | DEMO |
|---|---|---|
| server | 111 / 1024 | 98 (blue), 162 (green) / 1024 |
| worker | 42 / 192 | 41 / 192 |
| web | 24 / 256, 119 after about 250 requests | 89 (blue), 56 (green) / 256 |
| keycloak | 464 / 768 | 515 / 768 |
| postgres | 50 / 384 | 48 / 384 |
| garage | 56 / 192 | 49 / 192 |
| caddy (edge) | 28 / 64 | 32 / 64 |

- Idle CPU is under 0.5 % of a core for every container between health probes. The server shows 8 to 10 % in
  one sample out of five: that is its probe, which starts a .NET process every 10 s. The probe takes about 60 ms
  beyond the `docker exec` overhead (165 ms against 110 ms for `true`), so about 1 % of a core on average.
- The idle candidate application database committed 508 transactions in 60 s and returned 33,000 tuples;
  Keycloak's database committed 525.
- The edge Caddy logged 12 access entries in 60 idle seconds, all its own `/healthz` probe.
- Images: backend 298 MB, web 262 MB, Keycloak 766 MB uncompressed.
- Start-up, from the 2026-12-15 benchmark: server 1.8 to 2.0 s, web 1.6 to 2.3 s, Keycloak 13.8 to 16.0 s.

### Database round trips per operation (verified)

| Operation | Round trips | Of which the handler's own |
|---|---|---|
| Anonymous query (`ListPublishedProducts`, catalog revision, public image check) | 3 | 1 |
| `GetCurrentUser` | 6 | 2 |
| Authenticated query, one permission (`ListUsers`) | 7 | 1 |
| Authenticated query, two permissions | 9 | 1 |
| Idempotent catalog command (`AddProductImage`) | about 19, 22 for a published product | 8 to 10 |
| POS `StartLinePreparation`, 3 modifiers and 8 ingredients | about 40 | most |
| Worker, each idle second | 5 | — |

An authenticated query pays: the session statement on its own connection (1), `BEGIN` with `SET TRANSACTION READ
ONLY` (1), the principal check (1), two grant statements per permission (2), the handler, `COMMIT` (1).

### Database interactions of one request (verified in the code)

Every RPC passes the same stations. The numbers are round trips to PostgreSQL.

| Station | Where | Connection | Round trips | What it guarantees |
|---|---|---|---|---|
| Session | `SessionAuthenticator` | its own, autocommit | 1 | the cookie names a live session; idle and absolute expiry; `last_seen_at` moves at most once per interval, in the same statement |
| Begin | `DatabaseSession.BeginAsync` | the request's | 0 for a command (`BEGIN` travels with the next statement), 1 for a query (`SET TRANSACTION READ ONLY`) | one transaction per request: read committed for a command, a repeatable-read, read-only snapshot for a query |
| Principal and permissions | `IdentityAccess.RequireAllAsync` | the request's | 1 since batch B4 (1 + 2 per permission before) | the account still exists and is active, read in the request's transaction; PBAC from the database on every request; in a command the grant rows are locked `FOR SHARE`, so a revocation either commits before the command reads them or waits for it |
| Receipt, read | `ReceiptStore.AcquireAsync` | the request's | 2, keyed commands only | the advisory lock serialises requests with one key; a stored answer is replayed after authorization |
| Handler | the feature | the request's | 1 for most queries, 3 to 30 for commands | the use case; optimistic concurrency on the aggregate's version |
| Audit, outbox | `AuditLog`, `OutboxWriter` | the request's | 1 each, commands only | the audit row and the events commit with the change or not at all |
| Receipt, write | `ReceiptStore.CompleteAsync` | the request's | 1 since batch B2 (2 before) | the answer is stored under the lock taken at the read |
| End | `CommitAsync` | the request's | 1 | one commit; a failed commit is reported as unknown, never retried |

Anonymous public queries skip the session, principal and permission stations: 3 round trips. Nothing in this list is
cached between requests, by design: a session ended, an account deactivated or a permission revoked takes effect on
the next request. Since batch B4 (PERF-006) the principal and permission statements travel in one batch; none of them is skipped,
cached or reordered.

## Existing optimizations

Verified in the source; none of these is proposed again.

- **Renderer page cache** keyed by address and catalog revision, with one shared revision read, single-flight
  renders and bounds of 512 entries, 16 MiB and 5 minutes (`apps/web/src/page-cache.ts:51-53,77-106`).
- **Prepared statements**: `MaxAutoPrepare` 128 after two uses (`src/Vietstar.Database/DatabaseOptions.cs:35-36`).
- **Session check in one statement**, the last-seen write at most once in 60 s
  (`src/Vietstar.Identity/Sessions/SessionAuthenticator.cs:28-75`); token refresh once per token lifetime.
- **Immutable caching** of content-hashed assets and a plain 404 for a missing chunk
  (`apps/web/src/server.ts:46-64`).
- **TransferState** carries the public RPC responses to the browser: no duplicate request after hydration
  (`apps/web/src/app/core/query/query.ts:80-96`).
- **The public bundle holds no NG-ZORRO or staff script**, enforced with a 212,000-byte gzip gate
  (`apps/web/scripts/check-bundle.ts:15,53-64`). Every route is lazy.
- **Media**: a strong `ETag`, and `304` answered from the access check without reading Garage
  (`src/Vietstar.Server/Catalog/MediaEndpoints.cs:53-61`).
- **Image processing**: dimensions checked from the header before decoding, the thumbnail derived from the
  already resized rendition, ImageMagick resource limits, two job slots, no database connection held during
  processing or the S3 writes (`src/Vietstar.Catalog/Media/ImageProcessor.cs:39-79`, `ProductImages.cs:46-66`).
- **Queries**: no-tracking by default, no `Include`, child rows loaded with one `IN` per level, keyset pagination
  everywhere but the sitemap, no `COUNT(*)` for totals, every keyset served by a matching index.
- **Search**: `unaccent` and lower-casing on both sides through one immutable function, a stored column and a
  trigram GIN index (`src/Vietstar.Migrations/Legacy/20261215000000_catalog_search.sql:13-54`).
- **Outbox**: `SKIP LOCKED` claims, an immediate second poll after a full batch, bounded cleanup batches.
- **Logging** through source-generated `LoggerMessage`, framework categories at Warning.
- **No blocking calls**: no `.Result`, `.Wait()`, `GetAwaiter().GetResult()` or `Thread.Sleep` in `src/`.
- **Runtime**: workstation, non-concurrent GC is a deliberate memory-first choice on a 2-CPU, 1024 MiB server
  (`src/Vietstar.Server/Vietstar.Server.csproj:6-8`); tiered PGO is on by default and untouched; the Node heap
  and the Keycloak heap are tied to their container limits.
- **Images and build**: lock files restored before sources, BuildKit cache mounts for Bun and Maven, allow-list
  `.dockerignore` files, distroless runtimes, ImageMagick libraries for the target platform only.
- **Front**: `flush_interval -1` only on gRPC-Web, body limits at the edge, slot switch without a Caddy reload.

## Confirmed bottlenecks

Measured or verified, and present at the current data size.

| # | Bottleneck | Evidence |
|---|---|---|
| 1 | Text responses are sent uncompressed | Measured (PERF-001) |
| 2 | Round trips per authenticated call: grants, receipt lock, read-only statement | Verified (PERF-002, 006, 021) |
| 3 | Worker idle polling: five statements a second | Verified, idle commits measured (PERF-003) |
| 4 | Nine font preloads, three for an unused subset | Measured (PERF-005) |
| 5 | Product photographs not prioritised; first cards lazy | Verified (PERF-004) |
| 6 | Any query string is a page-cache miss and a new entry | Verified, miss cost measured (PERF-011) |
| 7 | Pages revalidate with nothing to validate against | Measured (PERF-012) |
| 8 | One statement per modifier and ingredient under row locks when a line starts | Verified (PERF-019) |
| 9 | One `ListBranches` per table row on staff access screens | Verified (PERF-017) |
| 10 | Image bytes copied twice on upload and on download | Verified (PERF-008, 009) |

The edge Caddy at 0.25 CPU is the measured throughput ceiling. It is a resource limit, not an inefficiency, and
is listed under [owner decisions](#decisions-for-the-owner).

## Suspected bottlenecks

Read in the SQL or the code; the cost is unmeasured and depends on data or load the application does not have.

| # | Suspected | What would confirm it |
|---|---|---|
| 1 | Catalog revision reads every product row on each public request (PERF-023) | `EXPLAIN (ANALYZE, BUFFERS)` at 10,000 and 100,000 products |
| 2 | POS order board and daily report walk a branch's whole history (PERF-024) | The same on 100,000 orders with 30 active |
| 3 | Identity audit list skips every operations record (PERF-025) | The same on 2,000,000 audit rows, 2 % identity |
| 4 | Optional-filter statements fall to a generic plan without the partial index (PERF-026) | `plan_cache_mode = force_generic_plan` on 50,000 products |
| 5 | Blocking collections during uploads delay other requests (PERF-028) | GC pause histogram during an upload loop |
| 6 | DEMO's edge reads the live-slot file across the Windows file share on each request (PERF-030) | Load run on a DEMO verify instance against the candidate |
| 7 | Entity Framework options are rebuilt for each request (PERF-022) | A CPU profile of `GetCurrentUser` |

## Detailed findings

Fields that do not apply are left out: "Dependencies: none" and "Trade-offs: none" are not written.

### PERF-001 Text responses are sent uncompressed

- **Status**: done on 2026-12-21 (batch B1). Scripts and styles are precompressed at build (Brotli, gzip), pages
  carry a gzip copy made once in the renderer, and the edge has `encode gzip` as the fallback. Zstandard at the
  edge was evaluated and rejected. Numbers: [results](application-performance-results.md).
- **Category**: HTTP delivery. **Priority**: P0. **Evidence**: measured.
- **Where**: `infra/config/caddy/Caddyfile.candidate.tftpl` (no `encode`; DEMO renders this template,
  `infra/terraform/environments/demo/main.tf:216`); `apps/web/src/server.ts:47-55,95-110`;
  `docker/web.Dockerfile:34-36`; `docs/adr/0005-storefront-hardening.md:99`.
- **Current behaviour**: scripts, the stylesheet and rendered pages are sent as identity for any
  `Accept-Encoding`.
- **Root cause**: compression was assigned to "the TLS proxy (Caddy `encode`)" and never configured. The bundle
  gate counts gzip bytes that are never served.
- **Proposed solution**: compress in the renderer, once per file and once per cached page, so the CPU-limited
  edge does no extra work.
  1. At image build, write `.br` and `.gz` beside each `.js`, `.css`, `.svg` and `.txt` in `dist/web/browser`
     with Node's own `zlib` (no dependency).
  2. In the static handler, serve the sibling that `Accept-Encoding` allows, with `Content-Encoding`,
     `Vary: Accept-Encoding` and the present `Cache-Control`.
  3. In the page cache, compress the body once when an entry is stored, count the variants in `maxBytes`, and
     choose the variant when the response is written. Uncached renders compress with gzip at a low level.
  Fallback if the owner prefers configuration to code: `encode zstd gzip` on the renderer route only in the edge
  template. It is smaller, but it compresses each page on the container that is the throughput ceiling, and it
  recreates DEMO's Caddy on apply.
- **Expected benefit**: 0.9 MB less text on a first visit to `/` (estimate from measured sizes); 76 KB less on
  each repeat page view. The effect on LCP is a hypothesis.
- **Metrics**: transferred bytes, LCP and FCP on slow links, page throughput ceiling (must not fall).
- **Effort**: 1 day. **Risk**: low.
- **Trade-offs**: the web image grows by the compressed copies (about 0.4 MB); cached pages take more of the
  16 MiB bound.
- **Acceptance**: `content-encoding` and `vary: Accept-Encoding` on pages and text assets; none on gRPC-Web,
  `/api`, `/auth`, images or fonts; a request without `Accept-Encoding` gets identity; the CSP still validates;
  the page benchmark's throughput is not lower.
- **Verification**: the `curl` loop in the plan's benchmarking section, before and after; SSR smoke; `task
  test:e2e`.
- **Rollback**: revert the commit and deploy the previous release.

### PERF-002 The receipt lock is taken twice in one transaction

- **Status**: done on 2026-12-21 (batch B2); `Keyed_command_takes_the_receipt_lock_once` pins the count.
- **Category**: database. **Priority**: P0. **Evidence**: verified.
- **Where**: `src/Vietstar.Database/Pipeline/Receipts.cs:70,100,126-131`; callers
  `src/Vietstar.Database/Pipeline/CommandTransactionBehavior.cs:35,45`.
- **Current behaviour**: `AcquireAsync` takes `pg_advisory_xact_lock` and reads the receipt; `CompleteAsync`
  takes the same lock again and writes it. Four round trips.
- **Root cause**: a transaction-level advisory lock is held until the transaction ends, and `CompleteAsync` is
  only reached after `AcquireAsync` in that transaction, so the second call acquires a lock already held.
- **Proposed solution**: remove the lock from `CompleteAsync` and make the pairing explicit (an internal method,
  or a flag the behavior sets). Optionally send the lock and the receipt read as one `NpgsqlBatch`.
- **Expected benefit**: one round trip fewer per command that carries an idempotency key, two with the batch
  (verified count; latency gain is an estimate of well under a millisecond each on the pod's loopback).
- **Metrics**: statements per command, command p50.
- **Effort**: 2 hours. **Risk**: low; the stored receipt and its fingerprint are unchanged.
- **Acceptance**: `CommandPipelineTests` pass unchanged, including concurrent duplicates and replay.
- **Verification**: statement log for one keyed command before and after.
- **Rollback**: revert the commit.

### PERF-003 The worker issues five statements a second while idle

- **Status**: done on 2026-12-21 (batch B2): two statements and no transaction per idle poll (`IdleTests`);
  the idle application database went from 572 to 394 commits a minute on the benchmark stack.
- **Category**: background worker. **Priority**: P0. **Evidence**: verified; idle commits measured.
- **Where**: `src/Vietstar.Outbox/OutboxWorker.cs:92-113`; `src/Vietstar.Outbox/OutboxOperations.cs:87-109`;
  `src/Vietstar.Outbox/OutboxStore.cs:19-55,100-139`; `src/Vietstar.Outbox/OutboxWorkerOptions.cs:8`.
- **Current behaviour**: each one-second poll with nothing to deliver registers again (an insert and a compare),
  opens a transaction to look for exhausted events and commits it, then claims. About 430,000 statements a day.
- **Root cause**: `_registered` is cleared after every empty poll, and the exhausted-event probe always opens a
  transaction.
- **Proposed solution**: (a) while idle, confirm the registry at most every `RegistryRetry` (30 s): every
  statement that moves an event already carries the registry fence, so safety does not rest on the per-poll
  check. (b) Probe for exhausted events with one autocommit statement and open the transaction only when it
  returns rows.
- **Expected benefit**: about five statements to two per idle second (verified count). Idle CPU saved is small
  and unmeasured.
- **Metrics**: idle transactions per minute in `pg_stat_database`, worker and PostgreSQL idle CPU.
- **Effort**: half a day. **Risk**: low.
- **Trade-offs**: a superseded worker reports the mismatch up to 30 s later; it still cannot move an event.
- **Acceptance**: outbox tests pass unchanged; idle commits per minute fall by at least 150.
- **Verification**: the `pg_stat_database` delta over 60 idle seconds (508 today on the candidate).
- **Rollback**: revert the commit.

### PERF-004 Product photographs are not prioritised

- **Status**: done on 2026-12-21 (batch B3). In Chromium on an emulated slow phone the products page's LCP went
  from 864 to 572 ms and the product page's from 672 to 560 ms, together with B1
  ([results](application-performance-results.md)); the two were not measured apart.
- **Category**: frontend. **Priority**: P1. **Evidence**: verified; LCP effect is a hypothesis.
- **Where**: `apps/web/src/app/features/site/catalog-ui.ts:40-50` (every card `loading="lazy"`), `:242-251`
  (the product's main photograph has no `fetchpriority`); `apps/web/src/app/features/site/products-page.ts:99-101`.
- **Current behaviour**: on `/products` the first row of cards, and on a product page its main photograph, load
  at default or lazy priority although one of them is the largest element.
- **Proposed solution**: an `eager` input on the card, set for the first four on the products page;
  `fetchpriority="high"` on the product's main photograph. The homepage hero already does this.
- **Expected benefit**: earlier LCP on both pages (hypothesis).
- **Metrics**: LCP, the LCP image's load start.
- **Effort**: 2 hours. **Risk**: low.
- **Acceptance**: rendered HTML carries the attributes on those images only; Lighthouse names the same LCP
  element with an earlier start.
- **Verification**: Lighthouse on both pages before and after; component specs.

### PERF-005 The homepage preloads nine font files

- **Status**: done on 2026-12-21 (batch B3). Removing the three preload tags alone saved nothing: the browser
  still downloaded Latin Extended, whose `unicode-range` overlaps ă, đ, ơ and ư. The stylesheet now declares only
  the Vietnamese and Latin subsets (`apps/web/src/styles/fonts.css`): six files instead of nine, 40,433 bytes
  fewer on a first view, every Vietnamese letter and ₫ verified in Chromium. Letters outside both subsets (ł, ā)
  fall back to the system font.
- **Category**: frontend. **Priority**: P1. **Evidence**: measured.
- **Where**: `apps/web/src/styles/app.css:7-11`; the `<link rel="preload" as="font">` tags are emitted by the
  build's critical-CSS step, not by source in the repository.
- **Current behaviour**: every rendered page preloads Be Vietnam Pro in three weights and three subsets (latin,
  latin-ext, vietnamese): nine requests, 141,184 bytes, all at high priority beside the hero image.
- **Root cause**: `@fontsource/be-vietnam-pro/400.css` declares every subset, the critical CSS keeps the
  `@font-face` rules it sees used, and each kept rule is preloaded. A preload ignores `unicode-range`.
- **Proposed solution**: import the latin and vietnamese subset files only, as the Keycloak theme already
  limits its subsets (`apps/keycloak-theme/src/styles.css:10-24`). Vietnamese letters are in the vietnamese
  subset, not latin-ext.
- **Expected benefit**: three requests and 40,212 bytes fewer on every first view (measured sizes).
- **Metrics**: font requests and bytes, LCP.
- **Effort**: 2 hours. **Risk**: low.
- **Trade-offs**: a character outside both subsets (other European languages) renders in the fallback font.
- **Acceptance**: six font preloads; Vietnamese copy and prices (₫) render in Be Vietnam Pro on every public
  page and in the staff application; e2e screenshots unchanged.
- **Verification**: count of preload tags in the rendered page; screenshot comparison.
- **Rollback**: restore the two-line import.

### PERF-006 Authorization costs three to five sequential round trips

- **Status**: done on 2026-12-21 (batch B4). One batch per request through `DatabaseSession.Batch`: `ListUsers`
  goes from 7 round trips to 5 (4 inside the pipeline, pinned by `AuthorizationRoundTripTests`), and an
  administration command's actor check from 5 to 1. Measured with the server as the limit: `ListUsers` +7.9 %
  requests a second, p95 14.7 to 13.4 ms, PostgreSQL CPU a request -5.6 %
  ([results](application-performance-results.md)).
- **Category**: database, authorization. **Priority**: P1. **Evidence**: verified.
- **Where**: `src/Vietstar.Identity/Access/IdentityAccess.cs:66-75,78-92,115-135`;
  `src/Vietstar.Catalog/CatalogAccess.cs:46-52`.
- **Current behaviour**: the principal check, then for each permission a role-grants statement and a
  direct-grants statement, each awaited on its own.
- **Root cause**: each check is its own command; `DatabaseSession.Sql()` hands out single commands.
- **Proposed solution**: send the same statements, in the same order, as one `NpgsqlBatch` on the same
  transaction, through one guarded batch entry point on `DatabaseSession`. Read the results in order and fail on
  the first denial as today. The SQL text, the `FOR SHARE` locks and the per-request recomputation are
  unchanged. (`FOR SHARE` is not allowed in a `UNION`, so the statements are batched, not merged.)
- **Expected benefit**: `ListUsers` 7 round trips to 5; a two-permission command saves 4 (verified counts).
  Latency and PostgreSQL CPU gain is an estimate until the benchmark is repeated.
- **Metrics**: round trips per authenticated call, `GetCurrentUser` and `ListUsers` p50, PostgreSQL CPU.
- **Effort**: 1 to 1.5 days. **Risk**: low to medium: this is the authorization path.
- **Trade-offs**: on a denial the later statements have already run and taken their share locks; the
  transaction rolls back as before.
- **Dependencies**: the batch entry point is shared with PERF-002 and PERF-019.
- **Acceptance**: `task test:security` and the Identity tests pass unchanged; a denied caller still gets
  `PERMISSION_DENIED` and an ended session `UNAUTHENTICATED`; the architecture tests still find one owner of
  transactions.
- **Verification**: statement log per request; the 2026-12-15 `GetCurrentUser` and `ListUsers` phases.
- **Rollback**: revert the commit.

### PERF-007 An upload authenticates the session twice

- **Category**: authentication. **Priority**: P2. **Evidence**: verified.
- **Where**: `src/Vietstar.Transport.Grpc/AdmissionMiddleware.cs:82-83`;
  `src/Vietstar.Transport.Grpc/Catalog/CatalogGrpcServices.cs:145`; the comment at
  `src/Vietstar.Transport.Grpc/CallerAuthenticator.cs:38-41` acknowledges it.
- **Current behaviour**: the session statement runs before the body is read and again in the service.
- **Proposed solution**: keep the admission result on the request and reuse it in the service, still applying
  the CSRF and origin checks.
- **Expected benefit**: one round trip and one connection acquisition per upload (verified count). Small.
- **Effort**: half a day. **Risk**: low to medium.
- **Trade-offs**: the reused result is as old as the body upload took. The command that follows still checks
  the session inside its transaction, so a revoked session cannot add an image. Listed for completeness; do it
  only with PERF-008.
- **Acceptance**: upload security tests pass unchanged.

### PERF-008 An upload copies the image into a second large array

- **Status**: done on 2026-12-22 (batch B6). The transport passes the message's own buffer and the processor
  reads it in place (`MagickImage.Ping` on the span replaces `MagickImageInfo`, which has no span overload
  with read settings). The renditions of three fixed inputs are byte-identical to the previous code's. One
  array of the upload's size fewer per upload, by construction; the effect on collections was not measured
  ([results](application-performance-results.md)).
- **Category**: .NET memory. **Priority**: P1. **Evidence**: verified; pause effect is a hypothesis.
- **Where**: `src/Vietstar.Transport.Grpc/Catalog/CatalogGrpcServices.cs:149` (`request.Content.ToByteArray()`);
  `src/Vietstar.Catalog/Media/ProductImages.cs:36-47`; `src/Vietstar.Catalog/Media/ImageProcessor.cs:52-69`.
- **Current behaviour**: the protobuf message already holds the image, up to 10 MiB; the copy allocates as much
  again on the large object heap, which the non-concurrent collector frees only in a blocking collection.
- **Proposed solution**: pass `ByteString.Memory` (`ReadOnlyMemory<byte>`) down to the processor. Confirm first
  that Magick.NET 15.1.2 reads from a span for the calls in use; the digest and the signature check already can.
- **Expected benefit**: up to 10 MiB less allocated per upload (verified); fewer blocking collections
  (hypothesis).
- **Metrics**: peak managed memory per upload, gen-2 count.
- **Effort**: 1 day. **Risk**: low. Validation and the stored bytes are unchanged.
- **Acceptance**: `ImageTests`, `MediaProcessingTests` and `MediaEndpointTests` pass unchanged; the stored
  renditions of a fixed input are byte-identical before and after.
- **Verification**: `dotnet-counters` on `System.Runtime` during a loop of 10 MiB uploads.

### PERF-009 A media response buffers the object twice

- **Status**: done on 2026-12-22 (batch B6), first step only: an object whose length is known is read into the
  array that is returned, one object-sized allocation fewer per response. Streaming was not taken, as
  recommended.
- **Category**: .NET memory. **Priority**: P1. **Evidence**: verified.
- **Where**: `src/Vietstar.Catalog/Media/MediaStore.cs:102-119` (a `MemoryStream`, then `ToArray()`);
  `src/Vietstar.Server/Catalog/MediaEndpoints.cs:71-88`.
- **Current behaviour**: two full copies for each image that is not a `304`; a display rendition is above the
  large-object threshold.
- **Proposed solution**: first step, return the stream's own buffer (`TryGetBuffer`) instead of a copy. Full
  step, return the Garage stream with its length and copy it to the response.
- **Expected benefit**: one object-sized allocation fewer per response with the first step, both with the full
  step (verified).
- **Metrics**: allocations per media response.
- **Effort**: 2 hours for the first step, 1 day for streaming. **Risk**: low for the first step; streaming
  cannot turn a Garage failure after the first byte into a clean error status.
- **Acceptance**: `MediaEndpointTests` pass unchanged; status codes, `ETag` and cache headers identical.
- **Recommendation**: take the first step only.

### PERF-010 The two renditions are written one after the other

- **Category**: storage. **Priority**: P2. **Evidence**: verified.
- **Where**: `src/Vietstar.Catalog/Media/ProductImages.cs:55-56`.
- **Proposed solution**: write both with `Task.WhenAll`, wait for both before discarding on a failure.
- **Expected benefit**: one Garage write less of wall time per upload; small on the pod's loopback (hypothesis).
- **Effort**: 2 hours. **Risk**: low. Do it only if the upload benchmark shows the writes matter.

### PERF-011 Any query string is a page-cache miss and a new entry

- **Status**: done on 2026-12-22 (batch B5). The key is the host, the path and only the query parameters the
  page binds (`apps/web/src/cache-key.ts`); a spec fails when a routed page gains an input that is not listed.
  A page with a unique campaign tag went from a 25.8 to 42.9 ms median (rendered each time) to 3.0 to 3.1 ms
  (served from the cache) ([results](application-performance-results.md)).
- **Category**: SSR. **Priority**: P1. **Evidence**: verified; miss cost measured (28 ms against 3.7 ms).
- **Where**: `apps/web/src/server.ts:98`; `apps/web/src/page-cache.ts:29,68`.
- **Current behaviour**: the key is the host and the raw address. A campaign parameter (`utm_*`, `fbclid`)
  renders again and stores a copy; every client-rendered staff address stores its own copy of the same shell;
  `HEAD` renders without the cache; when the revision cannot be read, concurrent requests each render.
- **Proposed solution**: build the key from the path and only the parameters the route reads (`q`, `category`,
  `condition` and the cursor on `/products`), sorted; one key for client-rendered routes; serve `HEAD` from the
  cache; share one render per key when the revision is unavailable. The canonical link does not depend on the
  dropped parameters (`apps/web/src/app/features/site/seo.ts:87-98`).
- **Expected benefit**: campaign traffic is served from the cache; the 512-entry bound is no longer filled by
  noise (verified mechanism; hit rate unmeasured).
- **Metrics**: renders per request, cache entries, renderer CPU.
- **Effort**: 1 day. **Risk**: low to medium: the key must include every input the page depends on.
- **Acceptance**: a spec lists each public route with the parameters it reads and fails when a route reads one
  the key drops; `/products?q=a` and `/products?q=b` stay distinct; the consistency rule (a revision read after
  the request arrived) is unchanged.
- **Verification**: `page-cache.spec.ts`; 20 requests with unique `utm_source` values answer at cached latency.

### PERF-012 Pages revalidate with nothing to validate against

- **Status**: done on 2026-12-22 (batch B5) for pages: a found page carries a strong `ETag` per coding and a
  matching `If-None-Match` gets `304` after the revision check: a repeat view of `/` went from 17,843 bytes to
  none ([results](application-performance-results.md)). The storefront images keep their names and their
  hourly revalidation; hashing them is deferred.
- **Category**: SSR, HTTP. **Priority**: P1. **Evidence**: measured.
- **Where**: `apps/web/src/server.ts:81,105-110`.
- **Current behaviour**: pages are `no-cache` with no `ETag`, so each repeat view receives the whole document.
- **Proposed solution**: a strong `ETag` from the body hash, computed once when the entry is stored and varied
  by encoding; answer `If-None-Match` with `304` after the revision check, with the same headers. The page does
  not depend on cookies, so the tag is the same for every visitor.
- **Expected benefit**: a repeat view of `/` transfers headers only, not 93 KB (17 KB once PERF-001 lands).
- **Metrics**: bytes per repeat view.
- **Effort**: half a day. **Risk**: low.
- **Dependencies**: after PERF-001, which changes how the response is written.
- **Acceptance**: `304` for a matching tag at the same revision, `200` with a new tag after a catalog change;
  `smoke.ps1`'s "Documents revalidate" check still passes.
- **Also here**: storefront photographs (`/images/storefront/*`), the hero among them, are cached for one hour
  because their names carry no hash (measured). Giving them hashed names or a longer lifetime belongs to the
  same batch; a longer lifetime delays a replaced photograph, so hashed names are the safe form.

### PERF-013 A server-side render waits 15 s for the backend

- **Status**: done on 2026-12-22 (batch B5): calls made while rendering give up after 3 s
  (`SERVER_TIMEOUT_MS`), and concurrent requests share one render also when the revision cannot be read.
  Pinned by `server-transport.spec.ts` and `page-cache.spec.ts`; no load measurement.
- **Category**: SSR resilience. **Priority**: P1. **Evidence**: verified.
- **Where**: `apps/web/src/app/core/api/server-transport.ts:30`; `apps/web/src/app/core/api/transport.ts:19`.
- **Current behaviour**: when the backend hangs, each uncached render holds its buffers for 15 s before failing,
  in a 256 MiB container.
- **Proposed solution**: a 3 s deadline for the server transport only.
- **Expected benefit**: bounded TTFB and memory when the backend is slow (verified mechanism).
- **Effort**: 1 hour. **Risk**: low. A healthy render's calls take about 3 ms.
- **Acceptance**: with the stub backend delayed by 5 s, the page fails in about 3 s with the existing error
  page.

### PERF-014 Health probes wait a full interval before their first run

- **Status**: done in the modules on 2026-12-22 (batch B8), not applied to DEMO. Correction to the text below:
  Docker already probes every 5 s during the start period, so the wait before was about 5 s, not 10 s.
  Measured on the bench instance from container start to healthy: renderer 5.2 to 1.2 s, server 5.2 to 2.3 s,
  Keycloak 10.4 to 8.5 s ([results](application-performance-results.md)).
- **Category**: deployment. **Priority**: P1. **Evidence**: verified; the saving is an estimate.
- **Where**: `infra/terraform/modules/backend/main.tf:102-108`, `modules/web/main.tf:49-55`,
  `modules/keycloak/main.tf:92-99`; `modules/mailpit/main.tf:54` already sets `start_interval`.
- **Current behaviour**: the server and the renderer are ready in about 2 s but cannot be healthy before 10 s;
  Keycloak is ready at 14 to 16 s and healthy at 20 s. Terraform and the deploy script wait on that.
- **Proposed solution**: `start_interval = "1s"` (2 s for Keycloak) and leave `interval` as it is.
- **Expected benefit**: about 8 s off each slot start in a 51 s deploy, and off `candidate:up` and the CI
  browser job (estimate).
- **Metrics**: time to first healthy, deploy duration.
- **Effort**: 2 hours plus a rehearsal. **Risk**: low.
- **Dependencies**: a healthcheck change recreates the container. On DEMO this goes through a reviewed pull
  request and an apply the owner approves.
- **Acceptance**: `docker inspect` shows the first healthy state within 3 s of readiness; `task test:proxy`
  and the blue-green rehearsal pass.
- **Rollback**: revert the `.tf` change (recreates the containers once more).

### PERF-015 The edge's own probe fills its access log

- **Status**: done in the template on 2026-12-22 (batch B8), not applied to DEMO: `log_skip /healthz`;
  `candidate-routing.tests.ps1` checks that the probe is answered and not logged while a page request is.
- **Category**: delivery. **Priority**: P2. **Evidence**: measured.
- **Where**: `infra/config/caddy/Caddyfile.candidate.tftpl:65-82,94`; `infra/terraform/modules/caddy/main.tf:78-86`.
- **Current behaviour**: 12 entries a minute, 17,280 a day, in a log that keeps 10 MB.
- **Proposed solution**: `log_skip /healthz` before the `respond`.
- **Expected benefit**: more hours of real requests retained; marginally less edge CPU.
- **Effort**: 1 hour. **Risk**: low. Same DEMO apply condition as PERF-014; do them together.

### PERF-016 Public pages download the NG-ZORRO stylesheet

- **Category**: frontend. **Priority**: P2. **Evidence**: measured.
- **Where**: `apps/web/angular.json:44`; `apps/web/src/styles/zorro.less:13-28`.
- **Current behaviour**: one global stylesheet of 261 KB, about four fifths of it NG-ZORRO rules that public
  pages never match. It is loaded without blocking rendering (the critical rules are inlined).
- **Proposed solution**: build `zorro.less` as a separate bundle that is not injected, and link it from the
  staff and POS shells before they render. The layer-order declaration stays in the always-loaded sheet.
- **Expected benefit**: about 200 KB less CSS to parse on public pages; about 25 KB less transferred once
  PERF-001 lands (estimate from a 2026-12-16 build).
- **Effort**: 1 to 2 days. **Risk**: medium: cascade order and an unstyled flash on the first staff view.
- **Dependencies**: decide after PERF-001; compression removes most of the transfer cost and leaves the parse
  cost.
- **Acceptance**: e2e screenshots of every staff screen unchanged; no `.ant-` rule in the public stylesheet.

### PERF-017 Staff access screens send one `ListBranches` per table row

- **Status**: done on 2026-12-22 (batch B7): the user page and the profile page provide one `AccessLookups`;
  `user-access-lookups.spec.ts` counts one `ListBranches` and one `ListPermissions` for a tab with five
  branch-scoped rows, two scope fields and the grant form, and none for a user who may not list branches.
- **Category**: frontend, RPC. **Priority**: P1. **Evidence**: verified.
- **Where**: `apps/web/src/app/features/identity/shared/access.ts:53,133-137,197`;
  `apps/web/src/app/features/identity/users/user-access.ts:192,271,328`;
  `apps/web/src/app/features/identity/users/user-effective.ts:50,65`.
- **Current behaviour**: each scope label owns its query, so a user with ten branch-scoped grants sends ten
  identical calls, each paying the 7 round trips of an authenticated query. `ListPermissions` is sent twice.
- **Root cause**: `injectQuery` makes one resource per component with no sharing.
- **Proposed solution**: provide the branch and permission lookups once per page, as `SiteContact` is provided
  for the public site (`apps/web/src/app/features/site/site-data.ts:11-15`).
- **Expected benefit**: N calls to 1 per screen (verified count).
- **Effort**: half a day. **Risk**: low.
- **Acceptance**: one `ListBranches` and one `ListPermissions` in the network panel for a user's access tab;
  specs pass.

### PERF-018 The preparation board's poll can cancel itself

- **Status**: done on 2026-12-22 (batch B7): `pollWhileVisible` skips a tick while a load is running or the
  tab is hidden and loads at once when the tab is shown again (`poll.spec.ts`).
- **Category**: frontend. **Priority**: P1. **Evidence**: verified.
- **Where**: `apps/web/src/app/features/pos/preparation-page.ts:17,179-181`;
  `apps/web/src/app/core/query/query.ts:63-73,85-91`.
- **Current behaviour**: a refetch every 10 s changes the resource's parameters, which aborts the request in
  flight. On a link where the response takes longer than 10 s the board never updates. Polling continues in a
  hidden tab.
- **Proposed solution**: skip a tick while a request is in flight; stop while the document is hidden and
  refetch when it becomes visible.
- **Expected benefit**: a correct board on slow links; no requests from background tabs (verified mechanism).
- **Effort**: 2 hours. **Risk**: low.
- **Acceptance**: a spec with a delayed response shows the board updating; no request while hidden.

### PERF-019 Starting a line issues a statement per modifier and ingredient under row locks

- **Status**: done on 2026-12-22 (batch B9). All subjects of a line are resolved by two statements and the
  balance statements travel as one batch in the same ascending order: a line with four modifiers and seven
  movements starts in 17 round trips instead of 35 (`PreparationRoundTripTests`, which also starts twelve
  overlapping lines at once without a deadlock). Command latency was not measured
  ([results](application-performance-results.md)).
- **Category**: database. **Priority**: P1. **Evidence**: verified.
- **Where**: `src/Vietstar.Operations/Sales/Features/StartLinePreparation.cs:50-77`;
  `src/Vietstar.Operations/Recipes/RecipeBook.cs:23-37,65-70`;
  `src/Vietstar.Operations/Inventory/StockLedger.cs:42-54`.
- **Current behaviour**: up to three round trips to resolve each recipe (the variant, then each modifier), and
  one per stock movement, while the line, the order and the stock balances are locked. About 40 for a line with
  three modifiers and eight ingredients.
- **Proposed solution**: resolve all subjects in one statement and load their lines with one `= ANY`; keep the
  "withdrawn falls back to the company recipe" rule in C# as it is. Send the stock statements unchanged, in the
  same ascending ingredient order, as one batch.
- **Expected benefit**: about 40 round trips to about 12, and a shorter hold on stock-balance rows (verified
  count; lock time unmeasured).
- **Metrics**: statements per line start, command p50, lock wait under concurrent sales.
- **Effort**: 1.5 to 2 days. **Risk**: medium: the lock order of ADR 0012 must stay ascending by ingredient.
- **Dependencies**: the batch entry point of PERF-006.
- **Acceptance**: Operations tests pass unchanged; balances and movements of a fixed scenario are identical;
  a concurrent-sales test shows no deadlock.

### PERF-020 The recipes list sends one call per row

- **Category**: RPC. **Priority**: P2. **Evidence**: verified; the count depends on data.
- **Where**: `apps/web/src/app/features/operations/shared/operations-data.ts:117-128`;
  `apps/web/src/app/features/operations/recipes/recipes-page.ts:237-238`.
- **Current behaviour**: one `GetRecipe` per variant and one `GetRecipeHistory` per modifier, in parallel,
  repeated on each invalidation.
- **Proposed solution**: carry the current recipe summary in the list responses (an additive protobuf field) or
  add a batch read.
- **Effort**: 2 to 3 days (contract, backend, frontend). **Risk**: low; the contract change is additive.
- **Dependencies**: measure the call count on a realistic menu first.

### PERF-021 Every query spends a round trip on `SET TRANSACTION READ ONLY`

- **Status**: not changed. Measurement batch M1's CPU profile was not taken: the server image has no
  diagnostic tools and none were added. Still a hypothesis.
- **Category**: database. **Priority**: P2. **Evidence**: verified; the gain needs measurement.
- **Where**: `src/Vietstar.Database/DatabaseSession.cs:95-101`.
- **Current behaviour**: one of the three round trips of every anonymous query, including the revision read
  behind each public page and the access check behind each image.
- **Proposed solution**: a second data source for query mode whose connections start with
  `default_transaction_read_only=on`, so `BEGIN` travels with the first statement. Still `REPEATABLE READ`,
  still read-only.
- **Expected benefit**: 3 round trips to 2 for anonymous queries (verified count).
- **Effort**: 1 to 1.5 days. **Risk**: medium: two pools must share the server's 8 connections under
  `max_connections = 50`, and the architecture tests assume one source.
- **Dependencies**: after PERF-006, and only if the repeated benchmark still shows round trips in the profile.

### PERF-022 Entity Framework options are rebuilt for each request

- **Status**: not changed; not profiled (see PERF-021). Still a hypothesis.
- **Category**: .NET. **Priority**: P2. **Evidence**: hypothesis.
- **Where**: `src/Vietstar.Database/ModuleDbContexts.cs:22-30`.
- **Current behaviour**: each `Db<TContext>()` builds new options and activates the context by reflection.
  Context pooling does not fit a context bound to the session's connection.
- **Proposed solution**: profile `GetCurrentUser` first. If it shows, cache the connection-independent parts (a
  compiled model, a prebuilt factory).
- **Effort**: half a day to profile, 1 day to change. **Risk**: low.

### PERF-023 The catalog revision reads every product row

- **Status**: measured on 2026-12-22 (batch M3), not changed: 28.5 ms and 12,487 buffers at 100,000 products;
  with an index on `(version)` 7.9 ms and 87 buffers. Worth the index only when the catalog approaches that
  size ([results](application-performance-results.md)).
- **Category**: database. **Priority**: P2. **Evidence**: hypothesis at scale.
- **Where**: `src/Vietstar.Catalog/Features/PublicRevision/GetPublicRevision.cs:26-30`;
  `apps/web/src/page-cache.ts:66-67`.
- **Current behaviour**: `count(*)` and `sum(version)` over `catalog_products` with no predicate, once per
  public request (shared by concurrent ones). No index holds `version`, so it reads the heap, whose rows carry
  descriptions and specifications.
- **Proposed solution**: none now. If the measurement shows it, an index on `(version)` lets the aggregate run
  index-only; it costs one index entry per product change and serves this query alone.
- **Not proposed**: caching the revision for any interval. It would break "never older than the last committed
  catalog change".
- **Verification**: seed 10,000 and 100,000 products, `VACUUM ANALYZE`, `EXPLAIN (ANALYZE, BUFFERS)` on the
  statement with and without the index.

### PERF-024 The order board and the daily report walk a branch's whole history

- **Status**: measured on 2026-12-22 (batch M3), not changed: at 100,000 orders the board's statement takes
  33.6 ms (8,250 buffers) and the two report statements 10.9 and 5.2 ms. With the two partial indexes the
  reports take 0.2 ms, the board 12.4 ms, and 0.3 ms when it is also written as a union of its two conditions
  ([results](application-performance-results.md)). Recommended as the next database change, as a migration
  with a result-equality test.
- **Category**: database. **Priority**: P2. **Evidence**: hypothesis at scale.
- **Where**: `src/Vietstar.Operations/Sales/Features/OrderQueries.cs:56-60`;
  `src/Vietstar.Operations/Reporting/Features/GetDailyFigures.cs:60-63`.
- **Current behaviour**: active orders are found by `payment_status = 'unpaid' OR EXISTS (an unserved line)`
  in `number` order. The only index is `(branch_id, number)`, so every finished order is visited first. The
  report's two outstanding-balance statements scan all of a branch's lines.
- **Proposed solution**: two partial indexes (`operations_orders (branch_id, number) WHERE payment_status =
  'unpaid'` and `operations_order_lines (branch_id, order_id) WHERE status <> 'served'`) and the board's
  predicate written as a union of the two, which returns the same rows. A row enters and leaves each index
  once in an order's life.
- **Effort**: 1.5 days. **Risk**: low.
- **Verification**: seed one branch with 100,000 orders, 30 of them active; `EXPLAIN (ANALYZE, BUFFERS)` before
  and after.
- **Dependencies**: do this before a branch has months of orders, not now. The POS polls the board every 10 s.

### PERF-025 The identity audit list skips every other module's records

- **Status**: measured on 2026-12-22 (batch M3), not changed: with 2,000,000 records of which 1 % are identity
  records a page takes 0.8 ms (122 buffers) and a resource with five old records 0.1 ms. Correction to the
  text below: `audit_records_resource_history` is what serves the resource filter, so it is used. The partial
  index brings a page to 0.07 ms; not needed at this density. The cost grows as the share of identity records
  falls ([results](application-performance-results.md)).
- **Category**: database. **Priority**: P2. **Evidence**: hypothesis at scale.
- **Where**: `src/Vietstar.Identity/Features/ListAuditRecords/ListAuditRecords.cs:96-127`.
- **Current behaviour**: rows are read newest first and filtered by `resource_type LIKE 'identity.%'`; a
  resource with fewer records than a page makes the scan reach the end of the table. Every POS action writes an
  audit record, and audit records are never deleted.
- **Proposed solution**: measure first; PostgreSQL 18's skip scan may already serve the resource filter. If
  not, a partial index on `(occurred_at DESC, id DESC) WHERE resource_type LIKE 'identity.%'` adds nothing to
  POS writes. `audit_records_request_history` and `audit_records_resource_history` are read by no query in
  `src/`; check `pg_stat_user_indexes` on DEMO before considering either for removal.
- **Verification**: seed 2,000,000 audit rows, 2 % identity; run the list with and without a resource filter.

### PERF-026 Optional-filter statements can lose their index in a generic plan

- **Status**: measured on 2026-12-22 (batch M3): no change needed. A forced generic plan is as bad as feared
  (public list 23 ms against 0.4 ms; the audit's resource filter 296 ms against 0.1 ms), but left to itself
  PostgreSQL 18 keeps the custom plan: the seventh execution of each statement took 0.1 ms
  ([results](application-performance-results.md)).
- **Category**: database. **Priority**: P2. **Evidence**: hypothesis.
- **Where**: `src/Vietstar.Catalog/Persistence/ProductListing.cs:35-37,53`;
  `src/Vietstar.Identity/Features/ListUsers/ListUsers.cs:95-97`.
- **Current behaviour**: `($1 IS NULL OR p.status = $1)` and an `OR`-wrapped keyset, prepared after two uses.
  In a generic plan the planner cannot use the partial public-listing index or the keyset bound.
- **Proposed solution**: if measured, write `status = 'published'` as a literal in the public statements and
  split first-page and next-page statements, as search and list are already split
  (`ProductListing.cs:14-16`). Results and cursors are unchanged.
- **Verification**: at 50,000 products, `EXPLAIN` under `plan_cache_mode = force_generic_plan` and
  `force_custom_plan`.

### PERF-027 Two JPEG renditions only

- **Category**: images. **Priority**: P3. **Evidence**: verified; byte saving unmeasured.
- **Where**: `src/Vietstar.Catalog/Media/ImageProcessor.cs:32-34,145`;
  `apps/web/src/app/core/catalog/catalog.ts:135-140`; `DESIGN.md:220`.
- **Current behaviour**: 480 px and 1600 px, JPEG quality 85. A card on a high-density phone needs more than
  480 px and receives the 1600 px file.
- **Proposed solution**: a middle rendition (about 960 px), optionally WebP. It needs a backfill or a fallback
  for stored objects, a change to `DESIGN.md` and the owner's decision on format.
- **Effort**: 4 to 5 days. **Risk**: medium (stored object format).

### PERF-028 Image decoding and blocking collections under upload

- **Status**: partly measured on 2026-12-22: during the upload phase (one 8.2 MiB upload at a time beside eight
  clients reading pages or the API) the server's peak memory was 278 to 295 MiB of 1,024 after batch B6 and 297 to
  309 MiB before, with no errors. The two builds ran one after the other, so the difference is within what the
  runs vary by. GC pauses were not measured (no diagnostic tools in the image)
  ([results](application-performance-results.md)).
- **Category**: .NET runtime. **Priority**: P2. **Evidence**: hypothesis.
- **Where**: `src/Vietstar.Catalog/Media/ImageProcessor.cs:39-48,60-69`;
  `src/Vietstar.Server/Vietstar.Server.csproj:6-8`; `docker/backend.Dockerfile:76-78`.
- **Current behaviour**: a 50-megapixel JPEG is decoded whole, in native memory, before it is reduced to
  1600 px; ImageMagick may use 512 MiB across two jobs while the managed heap is capped at 75 % of 1024 MiB.
  Every gen-2 collection blocks.
- **Proposed solution**: measure peak resident memory and the GC pause histogram during two concurrent large
  uploads with `GetCurrentUser` load beside them, after PERF-008 and PERF-009. Only then consider JPEG
  shrink-on-load (it changes output pixels slightly) or concurrent GC on the server.
- **Effort**: half a day to measure.

### PERF-029 The backend is published without ReadyToRun

- **Category**: build, start-up. **Priority**: P3. **Evidence**: hypothesis.
- **Where**: `docker/backend.Dockerfile:49-51`.
- **Current behaviour**: start-up is 1.8 to 2.0 s; a new slot's first requests compile on demand.
- **Proposed solution**: none now. ReadyToRun needs a runtime identifier in the projects, regenerated lock
  files and a larger image, to shorten a start that PERF-014 already stops waiting on.

### PERF-030 DEMO's edge reads the live-slot file on every request

- **Category**: delivery. **Priority**: P2. **Evidence**: hypothesis.
- **Where**: `infra/config/caddy/Caddyfile.candidate.tftpl:56-61`;
  `infra/terraform/environments/demo/main.tf:218-221`; `infra/terraform/modules/caddy/main.tf:58-66`.
- **Current behaviour**: the slot comes from a `{file.…}` placeholder on a host bind mount, read through Docker
  Desktop's file sharing on each proxied request, in the container that is the throughput ceiling. The
  benchmark ran on the candidate, which uses the literal `blue`, so this cost has never been measured.
- **Proposed solution**: measure on a DEMO verify instance against the candidate. If it matters, keep the file
  switch and move the file to a named volume.
- **Effort**: half a day to measure; 2 days to change. **Risk**: medium (the switch mechanism of ADR 0011).

### PERF-031 One chunk per staff feature

- **Category**: frontend. **Priority**: P2. **Evidence**: verified; sizes need a fresh build.
- **Where**: `apps/web/src/app/features/staff.routes.ts:18-19,50-87`.
- **Current behaviour**: each feature is imported through one barrel, so opening any operations page downloads
  every operations page.
- **Proposed solution**: read the sizes from a fresh `browser-stats.json`; split only a feature whose chunk is
  large.

### PERF-032 The lead form hydrates with the homepage

- **Category**: frontend. **Priority**: P2. **Evidence**: verified; the saving needs a fresh build.
- **Where**: `apps/web/src/app/features/site/home-page.ts:26,86`; `apps/web/src/app/app.config.ts:27`.
- **Proposed solution**: `withIncrementalHydration()` and `@defer (hydrate on viewport)` around the form. The
  server still renders the consent wording. First use of incremental hydration in the application: measure the
  script saved before adopting it.

### PERF-033 Audit records are never pruned

- **Category**: data growth. **Priority**: P3. **Evidence**: verified.
- **Where**: no `DELETE` on `audit_records` in `src/`; five indexes on the table.
- **Current behaviour**: unbounded growth, at least one row per command. Dead outbox events are never purged
  either.
- **Proposed solution**: none without the owner. Retention of the audit trail is a business and compliance
  decision. Until then, PERF-025 keeps the reads independent of the table's size.

### PERF-034 Every icon ships its own copy of the icon component

- **Category**: frontend. **Priority**: P2. **Evidence**: measured (2026-12-21, production build of this branch).
- **Where**: `@lucide/angular` 1.91.0, imported as one class per icon (`LucideArrowLeft`, ...) in 40 files under
  `apps/web/src/app`; the shared chunk `chunk-*.js` of the build (240,317 bytes).
- **Current behaviour**: the build keeps only the 73 icons the application imports, so tree shaking works and
  nothing is registered broadly. The size comes from the library: each icon class carries its own compiled
  component definition, a copy of the same template with one block per SVG element kind, about 3.2 KB an icon
  against about 0.2 KB of path data. The chunk is a static import of the main script, so a first visit to the
  storefront downloads and parses all 73, including the icons only staff screens use (the public pages use 27).
- **Cost today**: 240 KB to parse; on the wire 9.0 KB with Brotli (12.2 KB gzip) since batch B1, because the
  repetition compresses 27 to 1. Before B1 it was 240 KB on the wire.
- **Proposed solution**: render icons through the library's single data-driven component
  (`svg[lucideIcon]`, `LucideDynamicIcon`) with the icon's node data, so the template exists once. Needs a short
  spike first: confirm that the icon data can be imported without the per-icon classes, and that the rendered
  SVG (classes, size, stroke width, `aria-hidden`) is identical.
- **Expected benefit**: about 215 KB less script to parse on a first visit and about 5 KB less to download.
  Estimated from the measured sizes, not measured.
- **Effort**: 1 to 1.5 days (40 files, mechanical). **Risk**: low to medium, visual; the e2e screenshots cover it.
- **Verification**: `browser-stats.json` chunk size; e2e screenshots unchanged; Lighthouse script evaluation time.
- **Not recommended**: replacing the icon library, or hand-written SVG sprites: both cost more than the spike.

### PERF-035 Every page loads the whole icon library

- **Status**: found on 2026-12-22 (batch M2); not changed. Measured again in phase 2 (B14): the chunk holds the
  icons the application uses, not the whole library, costs about 9 KB with Brotli and 0.6 ms of main thread on
  the slow phone profile; the rewrite is deferred with that evidence
  ([phase 2 results](application-performance-phase-2-results.md)).
- **Category**: frontend. **Priority**: P3. **Evidence**: measured.
- **Where**: the `@lucide/angular` chunk of the production build (240,317 bytes); 44 components import 52 icons.
- **Current behaviour**: the package is one flat module, and the build keeps all of it in a chunk that every
  route imports, the public pages included. It is very repetitive, so it is 12.3 KB on the wire with gzip; the
  cost is parsing 240 KB on a slow phone, which was not measured separately.
- **Proposed solution**: find why the unused icons survive tree shaking (`sideEffects` is already `false`)
  before choosing between a build setting and another way of importing the 52 icons.
- **Effort**: half a day to investigate. **Risk**: low.

## CQRS and read-replica readiness

Assessed on 2026-12-21 at the owner's request. No replication is built in this phase; this section records how
ready the code is, which reads could move, and what would have to be true first.

### What the code already separates

- **Commands and queries are different types with different transactions.** `IAppCommand<T>` runs in
  `CommandTransactionBehavior` (read committed, writes, audit, outbox, receipt); `IAppQuery<T>` runs in
  `QueryBehavior` on a repeatable-read snapshot that PostgreSQL itself makes read-only
  (`DatabaseSession.BeginAsync`). PostgreSQL refuses a write from a query handler, and `Query_cannot_write`
  (`tests/Vietstar.Foundation.Tests/QueryPipelineTests.cs`) holds that. No query handler writes.
- **One place opens connections for handlers.** Handlers reach the database only through `DatabaseSession`
  (enforced by `tests/Vietstar.Architecture.Tests`), which takes its connection from the one `NpgsqlDataSource`
  singleton registered in `AddVietstarDatabase`. If queries ever had to go elsewhere, `BeginAsync` is the single
  point that would choose; no handler would change. Module `DbContext`s are created on the session's connection, so
  there is nothing to duplicate per context.
- **Command handlers read on the primary, inside their transaction.** They must: version checks, locks
  (`FOR UPDATE`, `FOR SHARE`, the receipt's advisory lock) and the uniqueness checks are only correct there.
- **Connections are labelled per host** (`vietstar-server`, `vietstar-worker`, `vietstar-admin` as the Npgsql
  application name), so `pg_stat_activity` and `pg_stat_statements` already attribute load.

### What does not fit a replica as the code stands

1. **Authorization shares the query's snapshot.** A query checks the principal and its permissions in the same
   transaction that reads the data. On a replica, a revoked permission or a deactivated account would stay
   effective for the replication lag. Keeping the guarantee means authorizing on the primary and reading on the
   replica: two connections per query and two snapshots, which removes most of what a replica would save for
   authenticated calls (5 of their 7 round trips are session and authorization).
2. **Session authentication writes.** `SessionAuthenticator` updates `last_seen_at` in the statement that reads the
   session. It stays on the primary.
3. **Staff screens read their own writes.** After a command the screen reloads the list or the record at once
   (users, roles, products, orders, stock). A lagging replica would show the old state and the stale `version`, and
   the next edit would fail the optimistic-concurrency check. This needs either the primary for a window after a
   write, or waiting for the replica to reach the write's LSN.
4. **The page cache is keyed by the catalog revision.** The renderer reads `GetPublicRevision`, then renders with
   the public queries. If the revision came from the primary and the page data from a lagging replica, an old page
   would be stored under the new revision and served for up to 5 minutes. Revision and page data must come from the
   same node, or the replica must be known to have reached the revision.
5. **Repeatable-read snapshots on a hot standby can be cancelled** by replay (`max_standby_streaming_delay`); the
   pipeline has no retry for a query cancelled that way, and feedback from the standby would bloat the primary.
6. **Operations work is read-then-write on current state**: active orders, the open shift, stock balances, the
   branch menu while taking an order. Stale reads there are wrong sales and wrong stock.
7. **One data source.** There is no second connection string, pool, health check or failover rule, and the
   Terraform environments run one PostgreSQL container. Keycloak has its own database and is not part of this.

### Query workloads

| Class | Queries | Why |
|---|---|---|
| Primary only | every command; session authentication; authorization; `GetCurrentUser`, `GetProviderSession`, `ListOwnSessions`; `CheckImageUpload`, `GetMediaAccess` for unpublished products; `GetOrder`, `ListActiveOrders`, `GetCurrentShift`, `ListTables`, `ListStockBalances`, `GetBranchMenu`, `GetBranchMenuSettings`, `ListBranchMenuItems`, `GetIngredientUse`; receipts; the outbox worker and its maintenance | they write, lock, decide a write that follows, or must see a revocation or the caller's own write at once |
| Replica-eligible | anonymous storefront reads when read together from one node: the published product list, `GetPublishedProduct`, `GetPublishedSummary`, `GetPublishedIndex` (sitemaps), `GetSiteContact`, `GetLeadConsent`, published media access; reporting over closed periods: `GetDailyFigures` for past days, `GetRecipeHistory`, `GetBranchActivity`, the audit lists | no authorization, or data that no longer changes; a visitor cannot tell a few seconds of lag from publication time |
| Replica-eligible with safeguards | `GetPublicRevision` (must come from the node that serves the page data, see 4); staff lists and details (`ListUsers`, `GetUser`, `ListRoles`, `GetRole`, `ListPermissionGrants`, `ListRoleAssignments`, `GetEffectivePermissions`, `GetProduct`, the staff product list, `ListBranches`, `ListIngredients`, `GetMenu`, `GetRecipe`, `GetBranchRecipe`, `GetDailyFigures` for today) | need read-your-writes after a command (3) and authorization on the primary (1) |

### Recommendation

Do not add replicas, a second pool, a second `DbContext` set or a routing layer now. Measured on the benchmark
stack, PostgreSQL uses about half a core at 386 anonymous catalogue calls a second and about one core at 350
authenticated calls a second, and the edge proxy, not the database, is the first limit (Baseline). Real traffic is
orders of magnitude below that. The cheaper levers come first and are already planned: fewer round trips per
authenticated call (B4), the page cache, the catalogue revision read (PERF-023), the report and board queries
(PERF-024).

Low-cost steps that pay off now and also keep the door open:

- Keep the invariant that queries cannot write, and keep it tested (it is).
- Keep all handler database access behind `DatabaseSession` (it is, and the architecture tests enforce it).
- B4 as designed keeps authorization in the request's transaction; it must not introduce a permission cache, which
  would be the first thing a replica design would have to undo.
- When a reporting screen is next changed, give its query an explicit period end, so that "closed period" is a
  property the code can see.

Replicas become worth their operating cost when measurements, not expectations, show one of these on the
production host for a sustained period after B4 has shipped:

- PostgreSQL CPU above 60 % of its budget at the daily peak, with `pg_stat_statements` attributing more than half
  of the time to the replica-eligible queries above;
- connection-pool waits (Npgsql `pending requests` above zero for minutes) caused by long reads, not by writes;
- report or sitemap queries longer than 500 ms that raise POS command p95 while they run;
- a requirement for a warm standby for availability, which would make a replica exist anyway.

If that day comes, the first candidate is the anonymous storefront path (the renderer's server-side calls), because
it needs no authorization and already tolerates the page cache's staleness; it would read the revision and the page
data from the same replica.

## Prioritization matrix

| ID | Finding | Layer | Priority | Evidence | Impact | Effort | Risk | Batch |
|---|---|---|---|---|---|---|---|---|
| PERF-001 | Text responses uncompressed | Delivery, SSR | P0 | Measured | High | 1 d | Low | B1 |
| PERF-002 | Receipt lock taken twice | Database | P0 | Verified | Low | 2 h | Low | B2 |
| PERF-003 | Worker idle statements | Worker | P0 | Verified | Low | 0.5 d | Low | B2 |
| PERF-004 | Photographs not prioritised | Frontend | P1 | Verified | Medium | 2 h | Low | B3 |
| PERF-005 | Nine font preloads | Frontend | P1 | Measured | Medium | 2 h | Low | B3 |
| PERF-006 | Authorization round trips | Database | P1 | Verified | Medium | 1–1.5 d | Low–medium | B4 |
| PERF-007 | Upload authenticates twice | Authentication | P2 | Verified | Low | 0.5 d | Low–medium | — |
| PERF-008 | Upload copies the image | .NET | P1 | Verified | Low–medium | 1 d | Low | B6 |
| PERF-009 | Media response buffered twice | .NET | P1 | Verified | Low | 2 h | Low | B6 |
| PERF-010 | Renditions written in sequence | Storage | P2 | Verified | Low | 2 h | Low | — |
| PERF-011 | Page-cache key is the raw address | SSR | P1 | Verified | Medium | 1 d | Low–medium | B5 |
| PERF-012 | Pages have no validator | SSR | P1 | Measured | Medium | 0.5 d | Low | B5 |
| PERF-013 | 15 s render deadline | SSR | P1 | Verified | Low (resilience) | 1 h | Low | B5 |
| PERF-014 | Probes without `start_interval` | Deployment | P1 | Verified | Medium (deploys) | 2 h | Low | B8 |
| PERF-015 | Probe fills the access log | Delivery | P2 | Measured | Low | 1 h | Low | B8 |
| PERF-016 | NG-ZORRO CSS on public pages | Frontend | P2 | Measured | Low–medium | 1–2 d | Medium | M2 |
| PERF-017 | `ListBranches` per row | Frontend, RPC | P1 | Verified | Medium (staff) | 0.5 d | Low | B7 |
| PERF-018 | Board poll cancels itself | Frontend | P1 | Verified | Medium (POS) | 2 h | Low | B7 |
| PERF-019 | Line start under locks | Database | P1 | Verified | Medium (POS) | 1.5–2 d | Medium | B9 |
| PERF-020 | Recipes list fan-out | RPC | P2 | Verified | Low–medium | 2–3 d | Low | M2 |
| PERF-021 | Read-only round trip | Database | P2 | Verified | Low–medium | 1–1.5 d | Medium | M1 |
| PERF-022 | EF options per request | .NET | P2 | Hypothesis | Unknown | 0.5 d + 1 d | Low | M1 |
| PERF-023 | Revision reads all products | Database | P2 | Hypothesis | At scale | 0.5 d | Low | M3 |
| PERF-024 | Board and report scan history | Database | P2 | Hypothesis | At scale | 1.5 d | Low | M3 |
| PERF-025 | Audit list scans | Database | P2 | Hypothesis | At scale | 1 d | Low | M3 |
| PERF-026 | Generic plans | Database | P2 | Hypothesis | At scale | 1 d | Low | M3 |
| PERF-027 | Middle rendition, WebP | Images | P3 | Verified | Medium (mobile) | 4–5 d | Medium | — |
| PERF-028 | Decode memory, GC pauses | .NET | P2 | Hypothesis | Unknown | 0.5 d | — | M1 |
| PERF-029 | ReadyToRun | Build | P3 | Hypothesis | Low | 1–2 d | Medium | — |
| PERF-030 | Live-slot file read | Delivery | P2 | Hypothesis | Unknown | 0.5 d + 2 d | Medium | M2 |
| PERF-031 | Staff feature chunks | Frontend | P2 | Verified | Unknown | 0.5–1 d | Low | M2 |
| PERF-032 | Lead form hydration | Frontend | P2 | Verified | Low | 1 d | Low–medium | M2 |
| PERF-033 | Audit retention | Data | P3 | Verified | At scale | — | — | — |

Batches B1 to B9 and the measurement batches M1 to M3 are defined in the plan.

## Opportunities rejected

| Opportunity | Reason |
|---|---|
| Cache the catalog revision in the renderer for a short interval | Breaks the guarantee that a page is never older than the last committed catalog change |
| Cache permissions or the session between requests | PBAC is recomputed from the database on every request by rule; a cache would delay a revocation |
| Longer cache lifetime for catalog media | `public, no-cache` with an `ETag` is deliberate: an unpublished image must stop being served at once. The revalidation costs 3 round trips and no Garage read |
| Compress gRPC-Web responses | Responses are small and paged, their sizes unmeasured; compression would cost CPU on the edge or the server and expose responses that carry session material to compression side channels |
| Server GC, or concurrent GC now | The explicit workstation, non-concurrent setting is a memory-first choice inside an approved budget. Revisit only with the pause measurement of PERF-028 |
| DbContext pooling | A context is bound to the request's connection and transaction; pooling does not fit |
| Native AOT, trimming | EF Core, Magick.NET and gRPC reflection are in use; start-up is already 2 s |
| Serve static files from Caddy's disk | Assets belong to a slot's image; the shared edge would break blue-green consistency. Immutable caching makes the renderer hop a once-per-release cost |
| Replace the server's health probe | It costs about 1 % of a core (measured). The distroless image has no smaller HTTP client |
| Sample or lower the per-RPC log line | An observability trade-off with no measured cost at this load |
| Split the Lucide icon chunk | 240 KB raw but 13 KB compressed; PERF-001 removes the cost |
| Client-side image resize before upload | Changes what the server receives (orientation, colour, the source digest) for a gain only on slow uplinks. An owner decision, below |
| Index for session cleanup | It would add an index write to the per-request session touch to speed a 5-minute job on a small table |
| Raise the edge's CPU limit as a fix | A resource limit, not an optimization. Listed for the owner |
| Garage block compression setting | Every stored object is a JPEG; the saving is unmeasured and small |
| Keycloak tuning | Already `--optimized` with a local cache; sign-in cost is the OIDC flow and Argon2id at the approved parameters |

## Decisions for the owner

1. **Edge CPU.** Both Caddy containers at 0.25 CPU are the measured ceiling (about 570 pages and 500 to 650 API
   calls per second) and the source of the 57 to 100 ms p95. DEMO's load is far below it. Raising it changes the
   approved budget.
2. **Applying infrastructure changes to DEMO.** PERF-014 and PERF-015 recreate containers on apply.
3. **Audit retention** (PERF-033): keep everything, or define a retention period.
4. **Image renditions** (PERF-027): whether to add a middle size and WebP, which changes `DESIGN.md` and the
   stored objects.
5. **Client-side resize before upload**: whether the original file must reach the server unchanged.
6. **Fonts** (PERF-005): confirm that copy outside Vietnamese and English is not expected on the site.
7. **Access to a staff test account for benchmarks**: a dedicated candidate stack, or permission to reset the
   E2E administrator on the shared one.
