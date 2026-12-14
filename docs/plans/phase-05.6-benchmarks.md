# Phase 05.6 benchmarks: legacy Rust/React against the .NET/Angular/Keycloak candidate

Measured on 2026-12-14 on the owner's laptop (Windows 11, Docker Desktop VM with 8 GB and 16 CPUs), both stacks in
Docker with the DEMO container limits, production mode, and the same front as DEMO: a TLS Caddy (`tls internal`,
0.25 CPU) in front of the edge Caddy (0.25 CPU). The legacy stack is the release image of `main` at `213da57`, run on
disposable containers next to the candidate and removed afterwards; the candidate is `task candidate:up`. The legacy
run and the candidate run (`bench-2`) were taken back to back, so they share host conditions; an earlier candidate run
(`bench-1`) shows how much a run varies. No M0 baseline was recorded at the start of the phase: this is that baseline.

Load: 20 sequential sign-ins; sign-in at concurrency 8 for 30 s; GetCurrentUser, ListUsers (with CSRF) and anonymous
ListPublishedProducts at concurrency 16 for 30 s each; the public `/` and `/products` pages at concurrency 8 for 30 s
each; `docker stats` every 2 s throughout, with 20 s of idle before and after. Legacy data: 101 users (9 active), 30
published products with a photograph. The candidate holds the data its Playwright runs created.

## Latency and throughput

p50 / p95 / p99 in milliseconds, then requests per second.

| Phase | Legacy | Candidate (bench-2) | Candidate (bench-1) |
| --- | --- | --- | --- |
| Sign-in, sequential | 24 / 62 / 62 | 173 / 3479 / 3479 (one outlier) | 96 / 145 / 145 |
| Sign-in, c8 | 101 / 139 / 160, 76.6/s (27 throttled) | 682 / 975 / 1097, 11.4/s | 457 / 707 / 900, 17.0/s |
| GetCurrentUser, c16 | 12 / 85 / 96, 482/s | 58 / 97 / 119, 305/s | 19 / 89 / 101, 369/s |
| ListUsers, c16 | 14 / 86 / 97, 453/s | 70 / 98 / 114, 287/s | 58 / 98 / 140, 297/s |
| ListPublishedProducts, c16 | 8 / 83 / 93, 605/s | 14 / 91 / 99, 406/s | 14 / 100 / 141, 388/s |
| Page `/`, c8 | 5 / 73 / 79, 550/s | 237 / 378 / 736, 31.6/s | 192 / 294 / 403, 40.6/s |
| Page `/products`, c8 | 5 / 74 / 80, 553/s | 200 / 287 / 317, 39.5/s | 161 / 238 / 283, 49.3/s |

Not like for like:

- **Sign-in.** Legacy is one Login RPC that hashes with Argon2id in the server. The candidate is the whole OIDC code
  flow: the redirect to Keycloak, the sign-in page, the credential post, the callback, the token exchange (with PAR)
  and the application session. Legacy also throttles per account and address, which refused 27 of the concurrent
  sign-ins to one account; with eight accounts it made 71.4/s with no refusals.
- **Public pages.** Legacy pages are rendered by the Rust server in-process. The candidate renders them with Angular
  SSR in a separate container (1 CPU) that calls the API over the network: about 14 times less throughput, and p50
  around 200 ms instead of 5 ms.
- **The front is a ceiling.** Both Caddy containers peaked at their 0.25 CPU limit; the p95 of about 80–100 ms in
  every fast phase, in both stacks, is the front, so the fastest legacy numbers understate legacy.

Regressions found by this first run (both fixed since: see "After the performance work" below): API calls that
check the session were 1.6–5 times slower at the median (GetCurrentUser 12 → 19–58 ms) with 23–37 % less
throughput; public pages were an order of magnitude slower. Not fixed, inherent to the OIDC flow: a
sign-in takes 100–700 ms instead of 25–100 ms. The DEMO load (a few staff users and visitors) is far below every
measured throughput; none of these phases produced an error on the candidate.

Other latencies on the candidate:

- Token refresh: the first request after the 5-minute access token expires refreshes it at Keycloak: 28–50 ms (269 ms
  for the first, cold one), against 8–11 ms before and after (5 sessions).
- Logout propagation: an account disabled in the application is refused on the next request, 209–484 ms after the
  click (median 344); a sign-out at Keycloak reaches the application by back-channel logout in 234–1093 ms (median
  563), 5 runs each.

## After the performance work (2026-12-15)

The owner asked for the public pages and the session-checked calls to be improved before the cutover. Two changes:

- **Page cache in the web renderer** (`apps/web/src/page-cache.ts`). Rendering a page costs about 20 ms of CPU; the
  API calls behind it about 3 ms. The renderer now keeps rendered pages per address and catalog revision. The
  revision (`GetPublicRevision`: product count, the sum of product versions and the site settings' version) is read
  from the backend's internal `/internal/catalog-revision` after each request arrives, one read shared by the
  requests waiting for it, so a page is never older than the last committed catalog change: an archived product is
  gone on the next load, as with the Rust server. Caddy never routes that path to the backend, and the backend
  refuses it when it carries X-Forwarded-For.
- **Prepared statements** (`DatabaseOptions.MaxAutoPrepare`, 128 per connection, after two uses). sqlx prepared
  every statement for the Rust server; Npgsql parsed and planned the session check and the PBAC queries again on
  every request. PostgreSQL's peak CPU under GetCurrentUser fell from 211 % to 93 %.

Same machine and front, candidate only (`bench-perf-2.json`, `bench-perf-listusers.json`); the legacy column is the
run above. p50 / p95 / p99 in milliseconds, then requests per second.

| Phase | Legacy | Candidate before | Candidate after |
| --- | --- | --- | --- |
| Page `/`, c8 | 5 / 73 / 79, 550/s | 237 / 378 / 736, 31.6/s | 7.3 / 57 / 66, 567/s |
| Page `/products`, c8 | 5 / 74 / 80, 553/s | 200 / 287 / 317, 39.5/s | 7.5 / 59 / 69, 551/s |
| Page `/contact`, c8 | — | — | 7.2 / 57 / 66, 585/s |
| GetCurrentUser, c16 | 12 / 85 / 96, 482/s | 58 / 97 / 119, 305/s | 9.8 / 84 / 95, 520/s |
| ListUsers, c16 | 14 / 86 / 97, 453/s | 70 / 98 / 114, 287/s | 11.8 / 85 / 95, 468/s |
| ListPublishedProducts, c16 | 8 / 83 / 93, 605/s | 14 / 91 / 99, 406/s | 7.2 / 82 / 91, 659/s |
| `/healthz` at the edge, c8 | — | — | 1.6 / 62 / 75, 1449/s |

The pages and calls are now bound by the front (both Caddy containers at their 0.25 CPU limit, as `/healthz`
shows), as the legacy ones were. The web renderer peaked at 62 % of one CPU and 99 MiB during the page phases (178
MiB before). Sign-in is unchanged.

## Memory and CPU

MiB, idle mean / peak during the run; peak CPU in percent of one core.

| Container | Limit legacy / candidate | Legacy | Candidate (bench-2) |
| --- | --- | --- | --- |
| server | 1024 / 1024 | 78 / 81, 202 % | 94 / 141, 148 % |
| worker | 128 / 192 | 6 / 6 | 42 / 44 |
| web (Angular SSR) | — / 256 | — | 60 / 178, 104 % |
| keycloak | — / 768 | — | 492 / 588, 156 % |
| postgres | 384 / 384 | 58 / 67, 97 % | 48 / 82, 212 % |
| garage | 192 / 192 | 18 / 19 | 58 / 62 |
| caddy (edge) | 64 / 64 | 55 / 62 | 23 / 56 |
| pod (pause) | 16 / 16 | 1 / 1 | 1 / 1 |
| **total, DEMO containers** | **1808 / 2896** | **216 idle, 236 peak** | **818 idle, 1152 peak** |

Totals leave out the test mailbox and the TLS front, which DEMO does not run (Tailscale Serve terminates TLS).
Keycloak is most of the difference: a JVM at about 500 MiB idle. Its 768 MiB limit is the tested configuration
(peak 588 MiB under concurrent sign-ins); it is not lowered.

**Resource budget: approved on 2026-12-15.** DEMO's limits totalled 1808 MiB. The candidate's tested limits total
2896 MiB (+1088 MiB: Keycloak 768, web 256, worker +64), and the measured peak is 1152 MiB. The owner approved
2896 MiB for the cutover, after the performance work above (`docs/deployment/cutover.md`).

## Startup, stop and images

| | Legacy | Candidate |
| --- | --- | --- |
| Server: restart until `/api/readyz` answers 200 through the front | 0.43–0.54 s | 1.8–2.0 s |
| Worker: restart until its first log line | 0.81–0.85 s | 1.5–1.6 s |
| Web: restart until `/` answers 200 | — (server renders) | 1.6–2.3 s (16.3–16.6 s before the SIGTERM fix) |
| Keycloak: restart until the realm's discovery document answers | — | 13.8–16.0 s |
| Server stop | 0.29–0.35 s, exit 0 | 0.40 s, exit 0 |
| Web stop | — | 0.43 s, exit 0 (15 s and killed before the fix) |
| Images (content size, compressed layers) | one image, 24 MB | backend 89 MB, web 63 MB, Keycloak 270 MB |

## Raw results

Kept outside the repository with the session's scratch files: `bench-1.json`, `bench-2.json`,
`legacy-bench/bench-legacy.json`, `legacy-bench/bench-legacy-extra.json`, `bench-refresh.log`, `startup2.log`,
`legacy-bench/startup-legacy.log`. The scripts sign in over HTTP (OIDC for the candidate, Login for legacy) with
synthetic accounts and never print credentials.
