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
