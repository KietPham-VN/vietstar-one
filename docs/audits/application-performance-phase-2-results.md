# Application performance, phase 2: results

Measurements of batches B10 to B17 ([plan](../plans/application-performance-phase-2.md)), 2026-12-22. Only
measured numbers are stated; what was not measured is marked. Phase 1 is in
[the first results](application-performance-results.md).

## How it was measured

- One disposable candidate instance (`candidate.ps1 -Instance bench`) on the development laptop (i5-12500H,
  16 GB, Windows 11, Docker Desktop with Linux containers), production configuration, DEMO's limits, synthetic
  data and credentials generated for it. DEV, DEMO and the shared candidate stack were not touched.
- The load generator runs on the same machine as the stack. Every figure below therefore includes the client's
  share of the processor; a run reports the client's own CPU use and its worst event-loop delay so that a
  client-limited stage can be told from a server-limited one.
- The database measurements of B11 ran in a separate disposable PostgreSQL 18 container with the migrated
  schema and generated orders.
- A throughput difference under about 20 % between two runs of the same configuration is run-to-run variation
  on this machine (the same configuration measured twice differed by up to 20 % on two rows) and is not
  attributed to a change.

## B10: the edge's budget

**Changed**: the Caddy module takes `cpus` and `memory` instead of fixing 0.25 CPU and 64 MiB; DEMO's and the
candidate's defaults are the approved 1.0 CPU and 96 MiB (`caddy_cpus`, `caddy_memory`; `edge_cpus`,
`edge_memory`, `tls_cpus` for the candidate). Not applied to DEMO.

Fifteen-second closed loops through the edge (`scripts/perf/baseline.ts`), the TLS front held at 1.0 CPU so
that only the edge varies. "Throttled" is the share of the edge's 100 ms scheduler periods in which the kernel
stopped it for having used its budget.

| Workload (connections) | 0.25 CPU / 64 MiB | 0.25 / 96 | 0.50 / 96 | 1.00 / 64 | 1.00 / 96 |
| --- | --- | --- | --- | --- | --- |
| Cached home page (8): requests/s | 627 | 738 | 1,215 | 1,163 | 1,246 |
| p95 / p99, ms | 50 / 69 | 47 / 56 | 8.5 / 11 | 9.4 / 24 | 8.3 / 10 |
| throttled | 97 % | 99 % | 3 % | 0 % | 0 % |
| Main script, Brotli (8): requests/s | 560 | 644 | 1,075 | 1,107 | 1,096 |
| p95 / p99, ms | 58 / 77 | 46 / 69 | 15 / 17 | 15 / 16 | 15 / 16 |
| Public product list RPC (16): requests/s | 679 | 691 | 1,355 | 2,391 | 2,398 |
| p95 / p99, ms | 82 / 88 | 81 / 87 | 51 / 59 | 10 / 18 | 9.9 / 15 |
| throttled | 99 % | 99 % | 99 % | 3 % | 3 % |
| `ListUsers`, signed in (16): requests/s | 526 | 583 | 1,053 | 1,920 | 1,923 |
| p95 / p99, ms | 83 / 92 | 82 / 89 | 54 / 62 | 12 / 18 | 12 / 23 |
| `GetCurrentUser` (16): requests/s | 471 | 517 | 932 | 1,485 | 1,433 |
| p95 / p99, ms | 84 / 94 | 83 / 92 | 50 / 58 | 15 / 32 | 16 / 35 |
| Edge's own `/healthz` (8): requests/s | 2,936 | 2,980 | 6,130 | 7,933 | 8,104 |

The 1.00 / 96 column is the second of two runs; the first gave the same figures within 3 % except the product
list RPC and `GetCurrentUser`, where one of the two runs was 20 % lower.

What the numbers say:

- **CPU is the constraint, memory is not.** The edge's peak memory over all measurements of the eight runs was 46 MiB,
  the same at 64 and at 96 MiB, and no run had an error or a restart. The 96 MiB budget buys headroom (the edge
  was 72 % full at 64), not speed.
- **At 0.25 CPU the edge is throttled in 97 to 99 % of periods** under any of these loads, which is where the
  p95 of 50 to 85 ms comes from: a request waits for the next period. At 1.0 CPU the same requests have a p95 of
  8 to 16 ms.
- **0.5 CPU is enough for the pages and files** (3 % throttled, same latency as 1.0) **but not for the API**:
  the RPC rows are still throttled in 99 % of periods and reach about half of the 1.0 throughput. This is the
  figure for a two-core VPS (`caddy_cpus = "0.5"`), with that limit known.
- **At 1.0 CPU the edge is no longer the limit**: it uses 0.4 to 0.9 CPU and is throttled in at most 3 % of
  periods; the application behind it is what bounds the RPC rows.
- No error in any configuration: a too-small budget shows as latency, not as failures.

**Compression.** The same loads with `Accept-Encoding: identity`:

| Workload (8 connections) | Compressed | Identity |
| --- | --- | --- |
| Cached home page at 1.0 CPU: requests/s, edge CPU-seconds | 1,219, 6.8 | 807, 5.4 |
| Main script at 1.0 CPU | 1,083, 6.0 | 399, 5.0 |
| Cached home page at 0.25 CPU | 627 | 575 |
| Catalogue thumbnail (never compressed) at 1.0 CPU | 1,492 | 1,501 |

Serving the stored compressed copies costs the edge no more CPU per request than passing the larger identity
bodies through (0.37 against 0.45 ms of CPU per home page), and the smaller responses move faster.
Compression is not a cost to budget for at the edge since phase 1 stores the encoded pages and files.

**Memory budget.** DEMO's limits add up to 2,928 MiB in normal operation and 4,208 MiB while a blue-green
deployment runs both colours (`docs/deployment/demo.md`); the change adds 32 MiB to each.

## B11: the POS order board

**Changed**: `ListActiveOrders` takes the union of the branch's unpaid orders and of its orders with a line not
yet served, each read from a new partial index (`operations_orders_unpaid`, `operations_order_lines_unserved`),
instead of one `OR` predicate that no index serves. Same rows, same order, same limit of 200.

`scripts/perf/board-scale.sql`, second execution of each statement, four branches unless said otherwise, one
order in 5,003 never paid and one in 5,005 with a line never served (plus the last orders of each branch):

| Orders | Before: one predicate | Buffers | One predicate with the indexes | Union (shipped) | Buffers | `UNION ALL` |
| --- | --- | --- | --- | --- | --- | --- |
| 1,000 | 0.25 ms | — | — | 0.39 ms | — | — |
| 10,000 | 1.8 ms | 799 | — | 0.82 ms | 244 | — |
| 100,000 | 27.5 ms | 7,978 | 3.9 ms | 0.28 ms | 231 | 0.21 ms |
| 100,000 in one branch | 26.8 ms | — | 12.3 ms | 0.31 ms | — | 0.29 ms |
| 1,000,000 | 167 ms | 79,764 | 105 ms | 0.93 ms | 697 | 0.58 ms |
| 100,000, a third never paid | 16.7 ms | — | 4.2 ms | 14.4 ms | — | 20.8 ms |

- The target (5 ms at 100,000 orders) is met with a wide margin on a realistic history: 0.28 ms, and 0.93 ms at
  a million.
- **The last row is the case the union does not help**: when a third of all orders ever taken were never paid,
  the union has 33,000 identifiers to merge before it can sort and cut at 200, and takes as long as the old
  statement did (14.4 against 16.7 ms). It is not slower than before, and such a history is itself a business
  problem; the board is not optimised for it.
- `UNION` is kept over `UNION ALL`: the difference is inside the noise at realistic sizes, `UNION ALL` is slower
  in the last row, and the outer `IN` makes duplicates harmless either way.
- **Index cost**: 32 kB and 40 kB at a million orders (166 MB and 446 MB of table). Building both took 0.07 and
  0.15 s at a million orders, inside the migration's transaction. A burst of 20,000 orders taken, served and
  paid: inserts of orders 157 → 152 ms, of lines 536 → 546 ms, serving 518 → 467 ms, paying 228 → 207 ms with
  the indexes; no measurable write cost (the indexes hold only the rows still open).
- **Deployment**: two plain `CREATE INDEX` in an expand migration; the previous release neither needs nor is
  disturbed by them, so blue-green and rollback are unaffected. The build blocks writes to the two tables for
  its duration (a fraction of a second here).

**Equivalence**: `ActiveOrderBoardTests` runs the old predicate and the shipped query in one snapshot and
compares the lists: on three seeded branches (the limit reached, a partial page, an empty branch) and after every
step of four tills that create, extend, prepare, serve and pay orders concurrently. Breaking the query on purpose
fails both tests. The scale script compares the two forms for every branch and fails when they differ. The
application has no operation to cancel an order or to complete one explicitly: an order leaves the board when
it is paid and all its lines are served, which is what the tests exercise.

## B16: load and capacity

`scripts/perf/journeys.ts` runs simulated users with think time: a visitor (home, product list, a product, a
search, the public RPC, images), a manager (current user, users, roles, permissions, products, the daily
report, stock balances), a cashier (create an order, add lines, start and finish preparation, serve, take cash,
read the order and the board) and a photographer (a product photograph of about 300 KB). Each user signs in
through Keycloak as a browser does. Stages last 45 s after 8 s of settling; the mixed workload is 70 % visitors,
15 % managers, 10 % cashiers, 5 % photographers. The capacity report
([application-capacity-report.md](application-capacity-report.md)) reads these numbers for sizing.

Two properties of the test bed, not of the application, shaped the runs and are stated here once:

- **A published Docker Desktop port accepted about 1,000 connections at once on this laptop.** A probe that
  opens TLS connections and holds them got 1,021 and then resets; the containers' own file limits are 1,048,576
  and neither Caddy logged an error. The first visitor ladder, with six HTTP/1.1 connections a user, therefore
  failed at 200 users with 42.6 % `ECONNRESET` while every container was under 15 % of its CPU. The harness now
  keeps two connections a user (`PERF_USER_CONNECTIONS`; a browser needs one, over HTTP/2) and the ladder was
  run again. No run here says anything about more than about 1,000 concurrent connections; a Linux host has no
  such forwarder and must be measured on its own.
- **The TLS front of the candidate stands in for Tailscale Serve and had 48 MiB.** It restarted under 200 users
  in the first chain. For the capacity runs it was given 192 MiB on the disposable instance
  (`TF_VAR_tls_memory=192`); the default stays 48 MiB and DEMO has no such container.

### Ladders with think time (phase 2 build, edge 1.0 CPU and 96 MiB)

Latencies are the worst step of the kind in the stage, p95 in milliseconds; CPU is the mean over the stage as
a share of one core.

| Workload | Users | Requests/s | Errors | Pages p95 | Reads p95 | Writes p95 | Server CPU | PostgreSQL CPU | Web CPU |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| A visitors | 25 | 6.8 | 0 | 29 | 9 | | 2 % | 8 % | 2 % |
| | 100 | 25.9 | 0 | 14 | 9 | | 4 % | 10 % | 5 % |
| | 200 | 51.7 | 0 | 10 | 8 | | 8 % | 11 % | 8 % |
| B managers | 25 | 6.9 | 0 | | 48 | | 5 % | 9 % | |
| | 100 | 28.3 | 0 | | 48 | | 15 % | 16 % | |
| | 200 | 55.5 | 0 | | 59 | | 29 % | 26 % | |
| C cashiers | 25 | 13.0 | 0 | | 15 | 23 | 8 % | 11 % | |
| | 100 | 54.1 | 0 | | 16 | 22 | 30 % | 21 % | |
| | 200 | 106.9 | 0 | | 18 | 23 | 59 % | 40 % | |
| D mixed | 25 | 7.6 | 0 | 10 | 54 | 25 | 4 % | 7 % | 1 % |
| | 100 | 27.4 | 0 | 26 | 70 | 27 | 13 % | 11 % | 5 % |
| | 200 | 55.6 | 0 | 14 | 58 | 28 | 23 % | 16 % | 6 % |

- Every stage from 1 to 200 users finished without an error, a deadlock, a statement waiting on a lock or an
  outbox backlog. 200 cashiers complete 517 orders a minute (455 commits a second) with a write p95 of 23 ms.
- The slowest read in B and D is the daily report, not a list: see PERF-036 below.
- A photograph upload takes 70 to 100 ms (p95 103 to 134 ms) at every level.
- With one or five users the p95 is the first request of a cold connection (30 to 60 ms); it is not load.

### Spike, stress, soak

| Run | Stage | Requests/s | Errors | Pages p95 | Reads p95 | Writes p95 | Server | PostgreSQL | Web |
| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| Spike (mixed) | 10 users | 3.4 | 0 | 32 | 52 | 18 | 3 % | 8 % | 1 % |
| | 200 users at once | 76.2 | 0 | 15 | 74 | 24 | 29 % | 19 % | 6 % |
| | back to 10 | 2.7 | 0 | 15 | 60 | 18 | 3 % | 8 % | 2 % |
| Stress (mixed, a tenth of the think time) | 50 users | 126 | 0 | 21 | 79 | 30 | 48 % | 30 % | 11 % |
| | 100 | 243 | 0 | 30 | 96 | 43 | 83 % | 54 % | 20 % |
| | 150 | 352 | 0 | 45 | 126 | 57 | 120 % | 89 % | 26 % |
| | 200 | 448 to 467 | 0 | 83 | 197 to 221 | 95 to 105 | 145 % | 127 % | 31 % |
| | 300 | 598 | 0.01 % | 174 | 418 | 184 | 176 % | 187 % | 28 % |
| | 400 | 562 | 0.18 % | 672 | 1,090 | 839 | 168 % | 194 % | 29 % |

- **Spike**: 190 users signing in within a few seconds take a p95 of 3.0 s to sign in (Keycloak, 1.5 CPU,
  throttled in 4 of 126 periods); nothing fails, and the stage after it is back to the first stage's latencies.
- **Stress**: the read target (p95 200 ms) holds to about 450 requests a second, the write target (400 ms) to
  about 600. At 200 users the server uses 1.45 of its 2.0 CPUs and PostgreSQL 1.3 cores (it has a memory limit
  of 384 MiB and no CPU limit); at 300 they use 1.75 and 1.9. The web container stays under a third of its
  CPU. **Above 200 users the load generator is itself a limit**: it is one event loop using 1.2 cores with
  delays of 130 to 190 ms, so the rows for 300 and 400 are a lower bound on the stack and their latencies
  include the generator's delay; the fall from 598 to 562 requests a second at 400 is not attributed to the
  stack alone (the TLS stand-in was also throttled in 52 of 630 periods there). What is established: the first
  resources to run out are the server's CPU budget and PostgreSQL's processor time, together, somewhere past
  450 requests a second. The few failures at 300 and 400 users are photograph uploads refused with
  `RESOURCE_EXHAUSTED` by the upload limit of phase 1, which is that limit working.
- **Recovery** was measured in the spike (above) and after the stress run by the soak that followed it.
- **Soak**: ten minutes at 25 mixed users, started one minute after the stress run: no errors, 6.2 to 7.0
  requests a second throughout, server memory 352 to 373 MiB after the first minute (469 MiB at the start,
  left from the stress run and released), managed heap 113 MiB committed in the first two minutes and 121 MiB
  in the last two with the same collection rates. Ten minutes bound what this says: no growth in ten minutes.

### What phase 2 changed under load

The first chain ran the build of pull request 96 with the same mix. At 200 users with a tenth of the think
time it reached 256 requests a second with a page p95 of 8.3 s and was stopped by the harness: every
photograph uploaded to a draft product changed the catalogue revision, which emptied the page cache, and the
web container (1.0 CPU) rendered pages at 100 % of its budget. With the revision counting published products
only (`1a38227`) the same stage serves 448 to 467 requests a second with a page p95 of 83 ms and the web
container at 31 %. The first chain's figures carry two harness faults fixed since (a stall of 0.6 s at stage
boundaries, six connections a user), so only this difference, far outside both, is attributed to the change.

### PERF-036 The daily report grows with the day's orders (recorded, not changed)

`GetDailyFigures` returns the day's bookings, served lines, payments and drawer entries, one message each. The
bench's single business day held 10,297 orders at the end of the runs: the response was 5.1 MB and took 98 to
315 ms in the server, about 500 bytes an order; it is the slowest read in every ladder above (48 to 70 ms p95
early in the runs). A branch that takes 300 orders in a day gets about 150 KB. The report is correct, a day is
bounded by what a branch can sell, and paging it is a contract change, so nothing was changed. It becomes
worth paging or summarising when a real branch day passes a few thousand orders.

## B12: CPU, garbage collection and allocation in the server

**Method.** A side container in the server's process namespace runs the diagnostics tools, so the application
image is unchanged (`<tools>` is a `dotnet tool install --tool-path` directory of `dotnet-counters`,
`dotnet-trace` and `dotnet-gcdump` 10.0; `<image>` is the server's own image, which supplies the runtime):

```
docker run --rm --pid=container:vietstar-candidate-bench-server-blue --network none --user 1654:1654 \
  -v <tools>:/tools:ro -v <out>:/out -e DOTNET_ROLL_FORWARD=LatestMajor -e TMPDIR=/proc/1/root/tmp \
  -e HOME=/out -e DOTNET_CLI_HOME=/out --entrypoint dotnet <image> /tools/dotnet-counters.dll collect -p 1 \
  --refresh-interval 5 --counters System.Runtime,Microsoft.AspNetCore.Hosting,Npgsql --format csv -o /out/server.csv
... /tools/dotnet-trace.dll collect -p 1 --duration 00:00:00:25 --profile dotnet-sampled-thread-time -o /out/pos.nettrace
... /tools/dotnet-trace.dll report /out/pos.nettrace topN -n 45
... /tools/dotnet-gcdump.dll collect -p 1 -o /out/server.gcdump
```

Counters during the capacity runs of the phase 2 build (means over the stage; the server runs workstation,
non-concurrent collection with a heap limit of 75 % of its 1,024 MiB):

| Stage | CPU cores | Allocated MB/s | Gen 0 / 1 / 2 a minute | Time paused | Longest pauses in 5 s | Heap committed | Working set | Threads | Pool in use (of 16) |
| --- | ---: | ---: | --- | ---: | ---: | ---: | ---: | ---: | ---: |
| 100 visitors | 0.08 | 2.6 | 17 / 0 / 0 | 0.04 % | 9 ms | 29 MB | 233 MB | 8 | 0 |
| 200 managers | 0.25 | 45 | 11 / 72 / 0 | 0.91 % | 95 ms | 70 MB | 301 MB | 5 | 2 |
| 200 cashiers | 0.51 | 34 | 125 / 51 / 0 | 0.40 % | 35 ms | 40 MB | 291 MB | 7 | 3 |
| 200 mixed | 0.19 | 17 | 23 / 26 / 5 | 0.42 % | 40 ms | 78 MB | 374 MB | 4 | 1 |
| Stress, 100 | 0.85 | 91 | 66 / 14 / 48 | 4.8 % | 279 ms | 163 MB | 475 MB | 5 | 4 |
| Stress, 150 | 1.18 | 142 | 92 / 33 / 58 | 7.6 % | 409 ms | 153 MB | 527 MB | 5 | 3 |
| Stress, 200 | 1.45 | 184 | 115 / 52 / 76 | 11.0 % | 614 ms | 160 MB | 519 MB | 5 | 4 |
| Soak, first 2 min | 0.03 | 3.3 | 10 / 2 / 2 | 0.28 % | 56 ms | 113 MB | 425 MB | 5 | 0 |
| Soak, last 2 min | 0.03 | 3.2 | 10 / 2 / 2 | 0.25 % | 38 ms | 121 MB | 443 MB | 5 | 0 |

What the profile shows:

- **Normal and peak load cost almost nothing in the runtime**: up to 200 users of any kind the server spends
  under 1 % of its time in collection, never queues work on the thread pool, uses at most 3 of its 16 database
  connections and has no lock contention worth the name (under 1 a second).
- **Allocation follows response size, not request count.** The managers' stage allocates 45 MB a second at
  55 requests a second because each daily report is 4 to 5 MB on this bench (PERF-036); in the first chain,
  with a smaller day, the same stage allocated 4 MB a second.
- **The second-generation collections under stress come from the large object heap**: photograph uploads at
  270 to 390 a minute (5 % of users with almost no think time) allocate large buffers, and with non-concurrent
  collection each such collection pauses the process. At 200 stressed users that is 11 % of the time and up to
  0.6 s of pauses in five seconds; the cashier stage, without uploads, has none at twice the order rate. This
  is where latency would be recovered first if uploads ever ran at that rate; they do not in any workload with
  think time (0.4 % paused at 200 mixed users).
- **No application hot spot.** In 25 s of samples under a closed loop of eight cashiers (485 requests a
  second), about three quarters of thread time is threads waiting (pool workers parked, the socket engine, the finalizer);
  the busiest application frame is `DatabaseSession.Db()` at 1.1 % inclusive, and the rest is spread over
  Kestrel, EF Core's compiled query cache and command creation, Npgsql and protobuf sizing, each under 0.5 %.
  Nothing there is worth a change.
- **The heap is small and holds nothing of the application's that grows**: 42.9 MB in 226,561 objects after
  all the runs; the largest objects are Kestrel's memory pool, the dependency injection and routing tables
  and Npgsql's type maps. The soak's last two minutes equal its first two.
- The pool of 16 connections is never the limit (at most 7 in use at the top of the stress run); processor
  time in the server and in PostgreSQL is.

Runtime switches, evaluated against this profile. None was changed, because none has comparative evidence
behind it and the brief forbids enabling one without it; no A/B run of a switch was made.

| Switch | Evidence | Decision |
| --- | --- | --- |
| Server GC | Pauses matter only in the upload-heavy stress stages; Server GC keeps a heap per core and would raise memory inside a 1,024 MiB limit shared with image decoding | Keep workstation |
| Concurrent GC | Would shorten the stress run's second-generation pauses at the cost of a background thread on a 2 CPU budget; under 1 % paused in every workload with think time | Keep off; the first switch to A/B if uploads become frequent |
| Heap hard limit (75 %) | Heap committed 29 to 163 MB of the 768 MB allowed | Keep |
| Dynamic PGO, tiered compilation | On by default in this runtime; no start-up or steady-state problem measured | Keep defaults |
| ReadyToRun | Start-up was not a measured problem; it enlarges the image and lowers steady-state code quality until re-jitted | Not adopted |
| Thread pool minimums | Queue length 0 to 2 up to 150 stressed users; 47 only at saturation | Keep defaults |
| Buffer pooling, DbContext pooling | No frame of either in the profile above 0.5 % | Not adopted |
| Native AOT, trimming | Excluded by the brief | Not considered |

Not measured: the worker (it was idle in every run: 43 to 48 MiB, under 0.3 % CPU), BenchmarkDotNet
micro-benchmarks (no method stood out to benchmark), and start-up time.

## B13: the homepage's first view

**Changed**: the showroom photograph (the largest contentful paint on every profile) is served as AVIF with
the existing WebP as fallback, with an 800-pixel step between 640 and 1,200; the four category photographs
have a 256-pixel step for the two-column phone grid. Same pictures, dimensions, `alt`, `sizes`,
`fetchpriority` and layout; encodings and sources are in the images' `README.md`.

`scripts/perf/first-view.ts`, Chromium, empty cache, five runs, median (range). "Slow phone" is the profile of
phase 1, unchanged: 412 × 915 at 2.625×, 1.6 Mbit/s down, 150 ms round trip, CPU slowed four times.

| `/`, slow phone | PR 96 | Phase 2 |
| --- | ---: | ---: |
| Largest contentful paint | 3,240 ms (3,224 to 5,952) | **1,892 ms** (1,876 to 2,228) |
| of which: first byte / load delay / load time / render delay | 158 / 83 / 2,984 / 14 | 160 / 70 / 1,646 / 13 |
| Cumulative layout shift | 0.043 | 0.043 |
| Transferred (images) | 672 KB (328 KB) | 444 KB (100 KB) |
| Total blocking time | 222 ms | 248 ms |
| Repeat view, LCP | 280 ms | 268 ms |

| Profile, phase 2 build | LCP | CLS |
| --- | ---: | ---: |
| `/` phone, no throttling | 104 ms | 0 |
| `/` desktop 1440 × 900 | 120 ms | 0 |
| `/products`, slow phone | 576 ms | 0.004 |

- The target (2,500 ms on the same profile) is met by changing what is downloaded, not the conditions: the
  paint was waiting 3.0 s for a 98 KB photograph on a 1.6 Mbit/s line shared with the scripts and fonts; the
  phone now takes the 39 KB AVIF at 800 pixels.
- **Interaction**: opening the navigation menu takes 32 ms from input to the next paint and following the
  hero's link 16 ms, on the slow phone profile (one click each, five runs). This is one measured interaction of
  each kind in a laboratory, not the field metric INP, which needs real visitors; it is far under 200 ms.
- Lighthouse was not run: its score adds nothing to the trace-based parts above and it would be one more
  tool with different throttling.
- Blocking time did not change (the scripts did not); it is within run-to-run variation.

## B14: what the scripts cost (PERF-035)

Sizes of the production build (`check-bundle.ts`) and main-thread compile and evaluate time from a trace of
the homepage at four times CPU slow-down (`PERF_SCRIPTS=1`):

| Script | Raw | Brotli | Compile and evaluate, slow phone |
| --- | ---: | ---: | ---: |
| Main (one file) | 495 KB | 129.5 KB | 117 ms |
| Largest home-route chunk | | | 29 ms |
| Icon chunk | 240 KB | about 9 KB | **0.6 ms** |
| All script on the page | | | 303 ms (blocking 233 ms) |

- PERF-035 said every page loads the whole icon library. The chunk holds the 72 icons the application uses,
  each a small component carrying the shared SVG template, not the library; it compresses to about 9 KB because
  the template repeats. It costs under a millisecond of main thread on the slow profile.
- Rewriting the icons (a sprite, or one component with path data) would save about 9 KB of transfer and
  nothing measurable in execution, against a change to every screen. **Deferred with this evidence**; every
  icon stays as it is.
- Budgets added to the existing bundle check, which already runs in `task verify:web` and CI: public scripts
  240,000 bytes with gzip (measured 232,240) and the stylesheet 36,000 (measured 34,611), beside the existing
  initial-script budget.

## B15: database efficiency and read scalability

The classification of every read, the decision (one PostgreSQL, no replica, no distributed cache) and the
thresholds that would reopen it are in
[cqrs-read-scalability.md](../architecture/cqrs-read-scalability.md). An inventory of 47 queries found no read
that takes locks or writes except the session check (a data-modifying statement, primary only), and a few
repeated reads inside one request that cost under a millisecond each. One change had a measured value and was
made: the catalogue revision no longer counts drafts (B16 above). Nothing else was changed.

## B17: regression checks

Deterministic checks that run in the change-aware CI; none asserts a duration.

| Guard | Where | Fails when |
| --- | --- | --- |
| Board equals the old predicate | `ActiveOrderBoardTests` (Operations tests, PostgreSQL) | the two-index query and the original condition differ, seeded or under concurrent tills |
| Draft changes keep the page cache | `WebsiteTests.the_catalog_revision_changes_with_every_public_change_and_is_internal` | a draft changes the revision, or a public change does not |
| Indexes exist and are expand-only | `SchemaTests`, `SchemaCompatibilityTests` | the migration list or its classification changes |
| Edge budget is what is configured | `modules/caddy/tests/budget.tftest.hcl` (`task verify:infra`) | the module ignores `cpus` or `memory` |
| Script and stylesheet size | `apps/web/scripts/check-bundle.ts` (`task verify:web`) | initial script, public script or stylesheet passes its budget |
| Fonts preloaded, pages compressed | `apps/web/scripts/ssr-smoke.ts` (phase 1) | a font subset or the compression is lost |
| Page cache key | `cache-key.spec.ts` (phase 1 and its review) | two addresses share a cached page |
| Round trips of an authorized request | `AuthorizationRoundTripTests`, `PreparationRoundTripTests` (phase 1) | a request makes more statements than recorded |

`scripts/ci/rules.ts` already routes each path to the job that runs its guard; the harness in `scripts/perf`
is deliberately not run in CI (its numbers depend on the machine) and only its statistics tests are.

## Targets

| Target | Result | Met |
| --- | --- | --- |
| Homepage LCP ≤ 2,500 ms, same conditions | 1,892 ms (was 3,240) | Yes |
| CLS ≤ 0.1 | 0.043 | Yes |
| INP ≤ 200 ms | 16 and 32 ms for two laboratory interactions; no field data | Laboratory only |
| Read API p95 ≤ 200 ms | 8 to 70 ms to 200 users with think time; holds to about 450 requests/s | Yes, to that load |
| Write p95 ≤ 400 ms | 22 to 28 ms to 200 users; 184 ms at 598 requests/s | Yes, to that load |
| Cached page p95 ≤ 50 ms | 8.3 ms (closed loop of 8); 10 to 29 ms in the ladders | Yes |
| Error rate < 0.1 % | 0 to 200 users and to 300 stressed users (0.01 %); 0.18 % at 400 | Yes, below saturation |
| Board query ≤ 5 ms at 100,000 orders | 0.28 ms | Yes |
| No unexplained memory growth | none in a ten-minute soak | Yes, for ten minutes |
| No consistency or authorization regression | equivalence, authorization and migration tests pass | Yes |

"Normal load" is defined in the capacity report: 25 concurrent users of the mixed workload.

## Before and after

Laptop, same stack. "N/A" where the column was not measured under the same conditions; no value is estimated.

| Metric | Before PR #96 | After PR #96 | After Phase 2 | Improvement |
| --- | ---: | ---: | ---: | --- |
| Homepage LCP, slow phone | 4,276 ms | 3,240 ms | 1,892 ms | -56 % overall, -42 % in phase 2 |
| Homepage bytes, first view | 1,769 KB | 672 KB | 444 KB | -75 % overall |
| Homepage CLS | 0.043 | 0.043 | 0.043 | unchanged |
| Cached home page, 8 connections | 296 /s, p95 64 ms | 627 /s, p95 50 ms (edge 0.25 CPU) | 1,246 /s, p95 8.3 ms (edge 1.0 CPU) | ×4.2 overall; the last step is the budget |
| Public product list RPC, 16 connections | N/A | 679 /s, p95 82 ms | 2,398 /s, p95 9.9 ms | ×3.5 from the edge budget |
| `ListUsers`, 16 connections | 360 /s, p95 94 ms | 526 /s (0.25 CPU) | 1,923 /s (1.0 CPU) | ×5.3 overall |
| Board query, 100,000 orders | 27.5 ms | 27.5 ms | 0.28 ms | ×98 |
| Board query, 1,000,000 orders | 167 ms | 167 ms | 0.93 ms | ×180 |
| Mixed load, 200 users, a tenth of the think time | N/A | 256 /s, page p95 8.3 s, stopped | 448 to 467 /s, page p95 83 ms, 0 errors | pages stay cached |
| Mixed load, 200 users with think time | N/A | 56 /s, 0 errors | 55.6 /s, 0 errors, write p95 28 ms | same (not limited at this load) |
| Orders a minute, 200 cashiers | N/A | 528 | 517 | same (not limited) |
| Icon chunk on the main thread | N/A | N/A | 0.6 ms | measured, no change |
| Idle commits a minute | 572 | 355 | N/A | phase 1 only |

Rows that compare the edge at 0.25 and 1.0 CPU show the budget, which is configuration approved for the
laptop and not applied to DEMO.

## Not done, and why

- Applying anything to DEMO or production: not approved.
- A/B runs of runtime switches, BenchmarkDotNet, a worker profile, Lighthouse: no measurement asked for them
  (reasons in their sections).
- A soak longer than ten minutes and any run beyond about 1,000 concurrent connections: bounded by the session
  and by the laptop's port forwarding.
- Field Core Web Vitals: there are no real visitors on the bench.
- A measurement on a Linux VPS: none is available; the capacity report's VPS section is a recommendation to
  verify, not a result.
