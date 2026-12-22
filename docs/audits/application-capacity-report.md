# Application capacity report

What one host can carry, from the measurements of 2026-12-22
([phase 2 results](application-performance-phase-2-results.md), section B16). Everything measured here was
measured on the development laptop with the load generator on the same machine; the VPS section is a
recommendation to verify on the VPS, not a result.

## What was measured, and what was not

- Stack: a disposable candidate instance with the production configuration and DEMO's limits, the phase 2
  build, the edge at the approved 1.0 CPU and 96 MiB, synthetic data (one branch, 10,297 orders by
  the end).
- Machine: i5-12500H (12 cores, 16 threads), 16 GB, Windows 11, Docker Desktop with Linux containers. The
  generator used up to 1.2 cores of the same processor.
- Not measured: more than about 1,000 concurrent connections (the laptop's port forwarding refuses them), more
  than ten minutes of continuous load, real photographs and real visitor networks, a blue-green switch under
  load, and any Linux host.

## Allocation on the laptop (as configured)

| Container | CPU limit | Memory limit | Peak memory in the runs | Peak CPU (mean of a stage) |
| --- | ---: | ---: | ---: | ---: |
| server | 2.0 | 1,024 MiB | 683 MiB (stress) / 311 MiB (200 mixed users) | 1.76 |
| web (renderer) | 1.0 | 256 MiB | 106 MiB | 0.48 |
| postgres | none | 384 MiB | 184 MiB | 1.94 |
| keycloak | 1.5 | 768 MiB | 591 MiB | 0.25 (sign-in burst) |
| garage | none | 192 MiB | 64 MiB | 0.20 |
| worker | 0.5 | 192 MiB | 48 MiB | under 0.01 |
| caddy (edge) | 1.0 | 96 MiB | 77 MiB | 0.49 |
| **total limits** | | **2,928 MiB** | | |

During a blue-green deploy a second server and renderer run: 1,280 MiB more in limits, 4,208 MiB in all
(`docs/deployment/blue-green.md`). The edge used up to 77 MiB at saturation, which is why 96 MiB and not 64 is
the budget.

## Load levels

A "user" is a simulated person with think time (a visitor reads for 3 to 8 s between pages; a cashier takes an
order in about 25 s). The mix is 70 % visitors, 15 % managers, 10 % cashiers, 5 % photograph uploads.

| Level | Definition | Measured |
| --- | --- | --- |
| **Normal** | 25 concurrent users of the mix: about 7 requests a second, 8 orders and 40 storefront visits a minute | 0 errors, page p95 10 ms, read p95 54 ms, write p95 25 ms; server 4 % of a core, PostgreSQL 7 % |
| **Peak** | 100 concurrent users: 27 requests a second, 25 orders a minute | 0 errors, page p95 26 ms, read p95 70 ms, write p95 27 ms; server 13 %, PostgreSQL 11 % |
| **Demonstrated** | 200 concurrent users: 56 requests a second; or 200 cashiers alone: 517 orders a minute | 0 errors, write p95 28 ms; server 23 % (59 % for 200 cashiers) |
| **Maximum sustainable** | about 450 requests a second of the mix (200 users with a tenth of the think time) | 0 errors, page p95 83 ms, read p95 197 to 221 ms (at the 200 ms target), write p95 95 to 105 ms |
| **Saturated** | 600 requests a second and above | read p95 418 ms and rising; errors 0.01 to 0.18 %, all of them uploads refused by the upload limit |

"Normal" is this report's definition, chosen as a busy single-branch business with a public site; the owner
may know better numbers, and the table lets them be read off.

Headroom: the maximum sustainable request rate is about 60 times the normal one and 8 times the demonstrated
200-user one. The 450 requests a second were produced by 200 connections; the same rate from thousands of
slower users was not measured.

## First bottleneck at each level

| Level | What limits | Evidence |
| --- | --- | --- |
| Normal to 200 users | Nothing | every container under 30 % of its budget (59 % for the server with 200 cashiers); no throttling of the edge, no lock waits, at most 3 of 16 database connections in use |
| A burst of sign-ins | Keycloak (1.5 CPU) | 190 users signing in at once: sign-in p95 3.0 s, nothing fails; password hashing is deliberately expensive and is not to be weakened |
| About 450 requests/s | Server CPU budget (1.45 of 2.0) and PostgreSQL (1.3 cores) together | reads reach their 200 ms target; collection pauses reach 11 % because of uploads at 270 a minute |
| 600 requests/s and above | The same two, and the load generator itself | server 1.75 of 2.0, PostgreSQL 1.9 cores; the generator at 1.2 cores with 130 to 190 ms of delay, so the stack's true ceiling is at or above this |
| Before phase 2, same mix | The renderer (1.0 CPU) | draft uploads emptied the page cache: page p95 8.3 s at 256 requests/s; fixed in `1a38227` |

Not limits anywhere in the runs: the database pool (16), the thread pool, memory of any container, the edge at
1.0 CPU, the object store, the worker and the outbox (backlog 0 throughout).

## Recommended allocation for a small VPS

Not measured. Derived from the laptop's per-request costs, to be verified with
`scripts/perf/journeys.ts` on the VPS before it is relied on.

| | 2 vCPU, 4 GB | 4 vCPU, 8 GB |
| --- | --- | --- |
| Fits normal operation (2,928 MiB of limits) | Yes | Yes |
| Fits a blue-green deploy (4,208 MiB) | **No**: it exceeds the memory; needs swap, lower limits or a short single-slot window, each of which is an owner decision | Yes |
| Edge | `caddy_cpus = "0.5"`, 96 MiB: enough for pages and files (1,215 cached pages a second at 0.5 CPU on the laptop), and it leaves the two cores to the server and PostgreSQL | 1.0 CPU, 96 MiB |
| Server | 1.5 CPU, 1,024 MiB | 2.0 CPU, 1,024 MiB |
| Expected first bottleneck | CPU, shared by server, PostgreSQL and Keycloak; sign-in bursts will be slower than on the laptop | as on the laptop |

The laptop's cores are faster than most VPS cores, so absolute rates will be lower; the ratios (normal load
uses a few percent of a core) leave room for a factor of several. Memory, not CPU, decides whether a 4 GB host
can deploy blue-green.

## When to scale, and with what

Measure these on the running system (`demo:status`, PostgreSQL statistics, the server's counters):

| Signal, sustained over a business day's peak | Step, cheapest first |
| --- | --- |
| Server CPU above 70 % of its budget | Raise the server's CPU limit; then a larger host |
| PostgreSQL above 70 % of a core, or its cache hit rate below 99 % | Raise `shared_buffers` and its memory; then a larger host |
| Edge throttled in more than 5 % of periods | Raise `caddy_cpus` |
| Sign-in p95 above 2 s outside deploys | Raise Keycloak's CPU; never weaken hashing |
| Server paused in collection above 5 % | A/B concurrent collection (results, B12) |
| A branch day above a few thousand orders | Page or summarise the daily report (PERF-036) |
| Board or list p95 above 50 ms at the database | `EXPLAIN (ANALYZE, BUFFERS)` first; an index before any topology change |

A **read replica** is justified only when reads that tolerate staleness (public catalogue, reports) keep the
primary's CPU above 70 % after the steps above, on a host that cannot be enlarged; the eligible reads and the
safeguards are classified in [cqrs-read-scalability.md](../architecture/cqrs-read-scalability.md). At the
measured ceiling the public pages are served from the renderer's cache and cost the database almost nothing,
so a replica would relieve little today.

A **distributed cache** (Redis or similar) is justified only with more than one server or renderer instance
that must share cached state, or a measured hot read that the in-process and page caches cannot hold. Neither
exists: there is one instance of each, and no read stood out in the profile.

Neither is recommended now. No additional infrastructure is justified by these measurements.
