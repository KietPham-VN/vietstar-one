# Application performance: measured results

Consolidated before-and-after report for the work in the
[audit](application-performance-audit.md) and the [plan](../plans/application-performance-quick-wins.md).
Updated after each milestone. Only measured numbers are stated; estimates and gaps are marked.

## Milestone 1 (2026-12-21): batches B0 to B3

Findings completed: PERF-001 (compression), PERF-002 (receipt lock), PERF-003 (idle worker), PERF-004 (photo
priority), PERF-005 (fonts). New finding recorded and deferred: PERF-034 (icon chunk).

### How it was measured

- A disposable candidate instance (`candidate.ps1 -Instance bench`) on the development laptop (i5-12500H, 16 GB,
  Docker Desktop), built from this branch, with 24 synthetic products and its own generated credentials. DEV,
  DEMO and the shared candidate stack were not touched. The stack was removed after verification.
- `scripts/perf/baseline.ts`: closed-loop load, 15 s a row, 8 clients unless noted, through the TLS front and the
  edge, with container peaks, cgroup throttling counters and the database's commit counter.
- `scripts/perf/first-view.ts`: Chromium with an empty cache, emulated slow phone (150 ms round trip, 1.6 Mbit/s,
  CPU slowed four times), median of five runs.
- "Before" for transfer sizes and the first view is the build at `6daf1ad`. For throughput, "control" is the same
  build and session asked with `Accept-Encoding: identity`, which is served exactly as before the change.

Limits of these numbers:

- One laptop, client and server on the same machine, 15 s rows. Rows vary by about 15 % between runs.
- At 0.25 CPU the edge is throttled in about 98 % of its scheduling periods, and rows bound by it varied by up to
  40 % between sessions, including rows the changes cannot affect (thumbnails, search). Read the 0.25 CPU rows as
  "edge-bound", not as a comparison. The 0.5 and 1.0 CPU rows are stable.
- The first full baseline was taken in a slower session than the later controls (pages 296 to 384 a second
  against 377 to 585), so throughput is compared only within a session.
- The synthetic catalog is small (24 products); database timings do not predict a large catalog.

### Bytes on the wire

| Response | Before | After (browser default) | Change |
| --- | ---: | ---: | ---: |
| `/` | 107,948 | 18,137 gzip | -83.2 % |
| `/products` | 72,249 | 13,185 gzip | -81.8 % |
| Product page | 54,256 | 11,440 gzip | -78.9 % |
| `/contact` | 47,211 | 10,822 gzip | -77.1 % |
| Main script | 495,162 | 129,500 Brotli (151,045 gzip) | -73.8 % |
| Stylesheet | 261,159 | 28,535 Brotli (34,796 gzip) | -89.1 % |
| Icon chunk | 240,317 | 9,017 Brotli | -96.2 % |
| Images, fonts, gRPC-Web, `/api`, `/auth` | unchanged | unchanged, no `Content-Encoding` | 0 |

Every compressed response carries `Vary: Accept-Encoding`; a request without `Accept-Encoding` gets the identity
bytes. Scripts and styles keep `immutable` and their ETag; pages keep `no-cache`.

### First view in Chromium (empty cache, slow phone)

| Page | | Requests | Transferred bytes | FCP | LCP | CLS |
| --- | --- | ---: | ---: | ---: | ---: | ---: |
| `/` | before | 33 | 1,769,322 | 656 ms | 4,276 ms | 0.043 |
| | after | 30 | 671,974 (-62.0 %) | 604 ms | 3,232 ms (-24.4 %) | 0.043 |
| `/products` | before | 31 | 1,310,654 | 560 ms | 864 ms | 0.004 |
| | after | 28 | 330,645 (-74.8 %) | 556 ms | 572 ms (-33.8 %) | 0.004 |
| Product page | before | 25 | 1,281,061 | 560 ms | 672 ms | 0.019 |
| | after | 22 | 322,069 (-74.9 %) | 544 ms | 560 ms (-16.7 %) | 0.019 |

- Fonts: 141,923 to 101,490 bytes and nine files to six. The first attempt (removing three preload tags) changed
  nothing in the browser: Latin Extended's `unicode-range` overlaps ă, đ, ơ and ư, so Vietnamese text still
  downloaded those files. The stylesheet now declares only the Vietnamese and Latin subsets. Checked in Chromium:
  all Vietnamese letters, the accented Latin vowels, ₫, € and the typographic punctuation render from Be Vietnam
  Pro in weights 400, 500 and 600. Letters outside both subsets (ł, ā) fall back to the system font.
- Layout shift is unchanged. The homepage's LCP element is the showroom photograph (98 KB, 328 KB of images in
  all); it is now the largest part of that page.
- The bench product photos are tiny synthetic images, so the catalog LCP numbers understate real photographs.

### Throughput and latency by edge CPU budget

Requests a second and p95 / p99 in milliseconds; "control" is the uncompressed path in the same session.

| Row | Budget | Control | After |
| --- | --- | --- | --- |
| `/` cached, 1 client | 0.25 | 73 /s, 18 / 20 | 262 /s, 5.8 / 8.1 |
| `/` cached | 0.25 | 405 /s, 53 / 71 | 525 /s, 61 / 75 |
| | 0.50 | 630 /s, 21 / 40 | 772 /s, 14 / 42 |
| | 1.00 | 697 /s, 22 / 40 | 1,145 /s, 9.7 / 20 |
| `/products` cached | 0.25 | 377 /s, 59 / 78 | 523 /s, 63 / 79 |
| | 0.50 | 664 /s, 18 / 47 | 903 /s, 12 / 19 |
| | 1.00 | 939 /s, 17 / 29 | 1,264 /s, 8.8 / 19 |
| Main script | 0.25 | 232 /s, 84 / 95 | 326 /s, 78 / 91 |
| | 0.50 | 228 /s, 94 / 145 | 748 /s, 23 / 39 |
| | 1.00 | 401 /s, 67 / 82 | 943 /s, 15 / 17 |
| `ListPublishedProducts` (gRPC-Web, not compressed) | 0.25 | 511 /s, 75 / 81 | 502 /s, 75 / 83 |
| | 0.50 | 678 /s, 47 / 58 | 678 /s, 48 / 60 |
| | 1.00 | 2,011 /s, 5.6 / 7.2 | 2,087 /s, 5.4 / 6.5 |
| Uncached search page (renderer-bound) | 1.00 | 48 /s, 213 / 249 | 50 /s, 200 / 255 |

- Precompressed files and the gzip copy kept with each rendered page cost the edge nothing: it forwards fewer
  bytes, so every budget serves more pages than the uncompressed control.
- The gain from the code and the gain from the budget are separate: at 0.25 CPU the changes give +30 to +39 % on
  cached pages with the same p95 (the edge is still the limit); raising the budget alone gives +56 to +76 % at
  0.5 CPU and takes p95 from about 55 ms to about 20 ms; together they reach 772 to 903 pages a second at p95
  12 to 14 ms.
- API calls gain nothing from these batches and everything from the budget: 511, 678 and 2,011 requests a second
  at 0.25, 0.5 and 1.0 CPU. At 0.5 CPU the edge is still throttled in 97 % of periods under this load.

### Compression at the edge: Zstandard and gzip

Measured with `encode zstd gzip` and with `encode gzip` on the uncompressed build, before choosing the design.

| | Zstandard | gzip |
| --- | --- | --- |
| `/` | 19,244 | 18,906 |
| Main script | 159,357 | 157,682 |
| Stylesheet | 39,756 | 38,108 |
| Cached pages at 0.25 CPU (control 527 to 585 /s) | 215 to 284 /s | 210 to 302 /s |
| Main script at 0.25 CPU (control 282 /s) | 55 /s | 46 /s |
| Edge memory under load (limit 64 MiB; 22 to 32 uncompressed) | 57 to 63 MiB | 39 to 41 MiB |
| 48 clients at 0.25 CPU, pages | 74 to 79 /s, p50 0.6 s | 175 to 229 /s |

- Compressing on every request costs the edge 4.6 to 5.5 ms of CPU a script and halves cached-page throughput at
  the current budget. Zstandard was no smaller than gzip at Caddy's default levels, used all of the edge's memory
  limit, and collapsed under 48 clients even with 128 MiB.
- Decision: compress once, not per request. Scripts and styles are compressed at build (Brotli 11 and gzip 9),
  rendered pages get one gzip copy that lives in the page cache, and the edge keeps `encode gzip` only as a
  fallback for text that arrives uncompressed. No Zstandard.
- Checked by tests (`candidate-routing.tests.ps1`, SSR smoke, specs): `Vary` and identity fallback; no encoding
  on gRPC-Web, `/api`, `/auth`, images or fonts, so authenticated and sensitive responses are never compressed
  (no BREACH exposure) and streams are not buffered; the page cache key is unchanged and each entry holds both
  forms; responses below 1,024 bytes are left alone. Brotli, gzip and identity cover every browser.
- Both deployment templates: the candidate and DEMO share `Caddyfile.candidate.tftpl`, changed here and verified
  on the bench instance only. The DEV template proxies to the Vite dev server and is deliberately unchanged.

### Database round trips and idle activity

| Measure | Before | After |
| --- | ---: | ---: |
| Receipt advisory lock in one keyed command | 2 statements | 1 |
| Worker statements in an idle poll | 5, in a transaction | 2, no transaction |
| Commits a minute on the idle application database | 572 | 394 and 293 (two runs) |
| Worker CPU while idle | 0.29 % | 0.11 % and 0.21 % |

The lock, the fence against a superseded worker and the reaper keep their guarantees; `CommandPipelineTests` and
`IdleTests` pin the counts and the concurrency behaviour.

### Authenticated and upload scenarios

Recorded for reference; no batch so far targets them (B4 and B6 do).

| Row (0.25 CPU edge) | Baseline | After |
| --- | --- | --- |
| Sign-in through Keycloak, p50 | 217 ms | 193 ms |
| `GetCurrentUser`, 16 clients | 352 /s, p95 90 ms | 457 /s, p95 85 ms |
| `ListUsers`, 16 clients | 360 /s, p95 94 ms | 463 /s, p95 86 ms |
| Upload of an 8.55 MB PNG, p50 / p95 | 337 / 419 ms | 294 / 322 ms |
| Server memory peak during uploads | 363 MiB | 346 to 351 MiB |

These rows are edge-bound at 0.25 CPU and the two sessions differ in speed, so the differences are not claimed
as improvements. The baseline upload row also contains 112 rejected uploads (the harness passed the limit of
twelve images a product; fixed in the harness, zero errors since).

### Resource budget recommendation (not applied)

| Host | Edge CPU | Edge memory | Why |
| --- | --- | --- | --- |
| Laptop (12 cores, 16 GB) | 1.0 | 96 MiB | No throttling in any row; API p95 5 to 10 ms against 75 to 88 ms |
| Small Linux VPS (2 vCPU) | 0.5 | 96 MiB | p95 for pages 12 to 14 ms; leaves the server and PostgreSQL their share |

- The TLS front is throttled alongside the edge (up to 148 of 154 periods) and needs the same budget.
- Edge memory peaked at 58 MiB of the 64 MiB limit with the final configuration at 0.25 CPU; no out-of-memory
  kill occurred, but the margin is small.
- These are owner decisions. No deployment limit was changed.

### Not measured

- Real-network Core Web Vitals and Lighthouse scores; the first-view numbers are emulated on a loopback network.
- Brotli against gzip decode time on a phone.
- Statement counts for a whole authenticated request after the changes (unchanged by these batches except the
  receipt lock; B4 targets them).
- Anything on DEMO.

## Milestone 2 (2026-12-21): batch B4

Finding completed: PERF-006 (authorization in one round trip).

| Request | Round trips before | After |
| --- | ---: | ---: |
| `ListUsers` (one permission), inside the pipeline | 6 | 4 |
| `ListUsers`, with the session check | 7 | 5 |
| A command needing two permissions: principal and grants | 5 | 1 |
| An administration command's actor check (principal, three locks, grants) | 5 | 1 |

- "Before" is counted from the code (one statement a round trip); "after" is measured by
  `AuthorizationRoundTripTests` through Npgsql's own log: read-only snapshot, authorization, the page, commit.
- Unchanged, and pinned by tests on PostgreSQL: the SQL text, its order and its `FOR SHARE` locks; an ended
  session is reported before a missing permission; a revocation in flight is waited for and then decides the
  command, whether it commits (denied, nothing written) or rolls back (allowed).
- Trade-off: a caller refused on an early check has also run the later statements. Their locks end with the
  refused transaction. If one of those later statements fails on its own (a deadlock, a timeout), the caller
  sees that failure instead of the refusal.

Staff scenarios on the bench instance, 16 clients, edge and TLS front at 1.0 CPU so that the server is the limit
(it ran at about 200 % CPU in every row). The builds before (`bd85fe8`) and after were swapped twice on the same
stack and database, two 15 s runs each time; the figures are the means of four runs.

| Row | | Requests a second | p50 | p95 | PostgreSQL CPU a request |
| --- | --- | ---: | ---: | ---: | ---: |
| `ListUsers` | before | 1,618 | 9.3 ms | 14.7 ms | 1.77 ms |
| | after | 1,746 (+7.9 %) | 8.7 ms | 13.4 ms (-8.8 %) | 1.67 ms (-5.6 %) |
| `ListProducts` (staff) | before | 1,360 | 11.1 ms | 17.6 ms | 2.19 ms |
| | after | 1,477 (+8.6 %) | 10.2 ms | 15.8 ms (-10.2 %) | 2.07 ms (-5.4 %) |
| `GetCurrentUser` (control) | before | 1,329 | 11.2 ms | 17.7 ms | 1.91 ms |
| | after | 1,343 (+1.1 %) | 11.1 ms | 17.3 ms | 1.94 ms |

- `GetCurrentUser` checks only the caller's own session, which this batch does not change: it is the control and
  did not move. The single runs of a row differ by up to 11 %; one of the four `ListUsers` runs after the change
  (1,626 a second) was no faster than before.
- The gain is smaller than the share of round trips removed (two of seven) because the database is local to the
  server here and the server's CPU, not the waiting, is the limit. On a host where PostgreSQL is a network hop
  away each removed round trip is worth more; that was not measured.
- No errors in any run. `task test:e2e` passed on the build after the change (52 of 52).

## Milestone 3 (2026-12-22): batches B5 to B9 and the measurement batches

Findings completed: PERF-008, 009, 011, 012, 013, 014, 015, 017, 018, 019. Measured without a change: PERF-023 to
026, 028 (partly) and the new PERF-035. Not done: the CPU profile of M1 (PERF-021, 022), Lighthouse, and a load
run from a DEMO verify instance.

### How it was measured

The same disposable `bench` instance as before, built twice: from `b6269e8` (the end of batch B4) and from the
branch with B5 to B9. Unlike milestone 2 the two builds ran one after the other, not alternately. Rows that no
batch touched moved by 4 to 37 % between the two sessions (the edge's own `/healthz` from 5,886 to 8,047 requests
a second, the main script from 1,022 to 1,142), so throughput differences of that size between the builds are
not attributed to the batches. What is reported below is either far outside that range or a count.

### Pages: campaign tags and repeat views (B5)

Forty sequential requests per row on one connection, edge and TLS front at 1.0 CPU, 24 products.

| Request | | Median | p95 | Bytes |
| --- | --- | ---: | ---: | ---: |
| `/` with a unique `utm_source` and `fbclid` each time | before | 42.9 ms | 100.3 ms | 17,843 |
| | after | 3.0 ms (-93 %) | 5.0 ms (-95 %) | 17,858 |
| `/products` with a unique tag each time | before | 25.8 ms | 69.9 ms | 12,917 |
| | after | 3.1 ms (-88 %) | 4.4 ms (-94 %) | 12,908 |
| `/` again with the validator of the first answer | before | | | 17,843 (`200`, no `ETag`) |
| | after | | | 0 (`304`) |
| `/products` again with its validator | before | | | 12,917 (`200`) |
| | after | | | 0 (`304`) |

- Before, each tagged address was rendered and stored as a page of its own; after, it is the cached page, at
  the same latency as the untagged address (3.1 and 3.0 ms).
- The first view in Chromium did not change (B5 to B9 do not touch it): `/` 672,061 bytes and LCP 3,236 ms,
  `/products` 330,672 bytes and LCP 580 ms, CLS as before.
- Trade-off: a `304` still costs the revision read; the page's hash is computed once per cached entry.

### Time from container start to healthy (B8)

From Docker's `start` and `health_status` events while the instance came up.

| Container | Before | After |
| --- | ---: | ---: |
| Renderer | 5.2 s | 1.2 s |
| Server | 5.2 s | 2.3 s |
| Keycloak | 10.4 s | 8.5 s |

- One start of each. The audit expected 10 s before; Docker already probes every 5 s during the start period.
- The edge's probe no longer appears in its access log (`candidate-routing.tests.ps1`).
- Trade-off: up to one probe a second per starting container, for its start period only.

### Round trips and calls counted by tests (B7, B9)

| What | Before | After | Pinned by |
| --- | ---: | ---: | --- |
| `StartLinePreparation`, a line with four modifiers and seven movements: round trips | 35 | 17 | `PreparationRoundTripTests` |
| of which recipe versions, recipe lines, balance changes | 10, 4, 7 | 1, 1, 1 | |
| `ListBranches` calls for a user's access tab with five branch-scoped rows | 7 | 1 | `user-access-lookups.spec.ts` |
| `ListPermissions` calls for the same tab | 2 | 1 | |

- The 35 is the new test run against the previous code (it failed on the counts, 10 statements where 1 is
  expected); the other two new preparation tests, the recipe that applies to each subject and twelve overlapping
  lines started at once, pass on the previous code as well, so the stock written is the same.
- The 7 and 2 are counted from the previous code (one query per scope label and scope field), not measured.
- The latency of starting a line was not measured: the bench harness has no point-of-sale scenario.

### Image bytes (B6)

- An upload allocates one array of its own size fewer, and a media response one object-sized array fewer, by
  construction. The renditions of three fixed inputs were hashed before and after the change and are identical.
- Upload phase (one 8.2 MiB photograph at a time beside eight clients): 3.8 to 4.2 uploads a second and a server
  peak of 297 to 309 MiB before against 278 to 295 MiB after, no errors. Both differences are within the drift
  described above. GC pauses were not measured.

### Scale (M3)

A disposable PostgreSQL 18 filled by `scripts/perf/scale-seed.sql`: 100,000 products, 100,000 orders of one
branch with 200,000 lines (50 of the newest orders open), 2,000,000 audit records of which 20,000 are identity
records. `scripts/perf/scale-explain.sql` ran each statement with `EXPLAIN (ANALYZE, BUFFERS)`, second run
reported; "candidate" adds the indexes the audit proposes, on that database only.

| Statement | Now | Buffers | With the candidate index |
| --- | ---: | ---: | ---: |
| Catalog revision (PERF-023) | 28.5 ms | 12,487 | 7.9 ms, 87 buffers |
| Active orders, the board (PERF-024) | 33.6 ms | 8,250 | 12.4 ms; 0.3 ms written as a union |
| Daily report, paid but not served | 10.9 ms | 6,065 | 0.2 ms |
| Daily report, served but unpaid | 5.2 ms | 2,202 | 0.2 ms |
| Identity audit, first page (PERF-025) | 0.8 ms | 122 | 0.07 ms |
| Identity audit, one resource with five old records | 0.1 ms | 24 | 0.08 ms |
| Public list, first page, custom plan (PERF-026) | 0.4 ms | 7 | |
| Public list, first page, forced generic plan | 23.5 ms | 12,519 | |
| Public list, seventh execution, plan mode left to the server | 0.1 ms | 7 | |
| Identity audit by resource, forced generic plan | 295.9 ms | 110,926 | |
| Identity audit by resource, seventh execution, mode left to the server | 0.08 ms | 19 | |

- PERF-024 is the one worth a change: two partial indexes of 16 kB each at this size, and the board's statement
  as a union. It needs a migration and a test that the board lists the same orders.
- PERF-026 needs none on this evidence: the server did not switch to the generic plan by itself for either
  statement. The script reads the seventh execution with one fixed set of parameters; later executions and
  other parameter mixes were not measured.
- PERF-025 is fine at one identity record in a hundred; it degrades as that share falls.
- The identity list of users was not seeded at scale.

### Bundle contents (M2)

From `browser-stats.json` of a production build: the main script is Angular core (256 KB), the protobuf runtime
(133 KB) and the router (108 KB); a 260 KB chunk is NG-ZORRO, loaded by staff routes; a 240 KB chunk is the
whole `@lucide/angular` package although 52 icons are imported, and every route imports it, the public pages
included. That chunk is 12.3 KB with gzip. Recorded as PERF-035.

### First baseline against the final build

The full harness at the approved limits (edge and TLS front at 0.25 CPU each), eight clients: the baseline of
2026-12-21 at `6daf1ad` against the branch with B1 to B9. The two were measured a day apart on the same laptop.

| Row | Requests a second | p95 | Bytes a response |
| --- | ---: | ---: | ---: |
| Page `/` (cached) | 296 to 691 (+133 %) | 64.3 to 47.3 ms | 107,948 to 17,858 |
| Page `/products` (cached) | 367 to 767 (+109 %) | 56.8 to 45.1 ms | 72,249 to 12,911 |
| Product page (cached) | 384 to 782 (+104 %) | 55.5 to 44.7 ms | 54,256 to 11,157 |
| `/products?q=` (rendered each time) | 17.4 to 47.9 (+175 %) | 591.9 to 209.6 ms | 48,744 to 10,599 |
| Main script | 163 to 698 (+328 %) | 95.0 to 41.2 ms | 495,162 to 129,500 |
| Catalog thumbnail | 465 to 824 (+77 %) | 63.4 to 45.8 ms | 835 |
| `ListPublishedProducts` | 401 to 726 (+81 %) | 90.1 to 64.2 ms | 4,977 to 4,975 |
| `GetCurrentUser` | 352 to 526 (+49 %) | 90.0 to 80.9 ms | |
| `ListUsers` | 360 to 602 (+67 %) | 93.5 to 81.5 ms | |
| `ListProducts` (staff) | 339 to 504 (+49 %) | 92.5 to 83.0 ms | 9,899 to 7,866 |
| Upload of a large image | 0.8 to 4.2 | 418.7 to 265.6 ms | |
| Page `/products` during uploads | 180 to 559 (+210 %) | 87.3 to 51.1 ms | |
| Idle: commits a minute | 572 to 355 (-38 %) | | |

- The edge at 0.25 CPU is still the limit in every row, so the rows whose bytes did not change (thumbnail, the
  API calls) rose mostly because the edge spends less on everything else and because of the day-to-day drift; of
  the API rows only the batched authorization (+8 %, milestone 2) is attributed to a batch.
- No errors in any run. `task test:e2e` passed on the final build (52 of 52).

### Checks run on the final code

`dotnet build` with warnings as errors and `dotnet format`; on PostgreSQL: Identity 96, Catalog 103, Operations
167, Foundation 62, Outbox 65, Migrations 18, Hosts 41, Architecture 19; `task verify:web` (557 unit tests, bundle
budget, 69 SSR smoke checks), `task lint:web`, `task check:architecture`, `task test:scripts`, `task test:ci`,
`task verify:infra`, `task test:proxy` (proxy chain 6, candidate edge 13, blue-green 7), and the 52 browser flows
on the bench instance. Not run locally: `task verify:deps`, `task verify:theme`, `task test:security`.

### Risks and what is left

- B8 changes DEMO only when the owner applies it; the apply recreates the server, renderer and Keycloak
  containers.
- B5: a page that starts reading a new query parameter must list it in `cache-key.ts`; the spec fails otherwise.
- B4 and B9 rely on a batch being run in order by the server, which the tests pin through the statement log.
- Deferred: hashed names for storefront images (PERF-012), streaming media responses (PERF-009), the partial
  indexes of PERF-024, the icon chunk (PERF-035), M1's profile, and every P2 and P3 finding not listed above.
