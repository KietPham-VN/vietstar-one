# Application performance, phase 2: plan and checklist

Continues [the quick wins](application-performance-quick-wins.md) (pull request 96, batches B0 to B9) with the
batches the owner approved on 2026-12-22: B10 to B17. Measured results are in
[the phase 2 results](../audits/application-performance-phase-2-results.md); what the laptop can carry is in
[the capacity report](../audits/application-capacity-report.md); which reads could leave the primary database
one day is in [CQRS read scalability](../architecture/cqrs-read-scalability.md).

## Rules of the phase

- Branch `claude/perf-phase-2`, based on the head of pull request 96 and merged with it when it moves. It is
  reviewed after 96 and is not merged by an agent.
- Every measurement runs on a disposable candidate instance (`candidate.ps1 -Instance bench`) or a disposable
  PostgreSQL container, with synthetic data and credentials generated for it. DEV, DEMO and the shared candidate
  stack are not touched, and nothing is applied to DEMO.
- A change ships only with a measurement before and after it under the same conditions, and a test that pins the
  behaviour it must keep. A number that was not measured is not stated.
- Limits: only the edge's budget was approved (1.0 CPU, 96 MiB). No other limit changes, no new infrastructure.

## Review of pull request 96 before starting

| Area | Result |
| --- | --- |
| Authorization in one batch | No regression found: order of refusals, `FOR SHARE` locks and parameters unchanged |
| Receipt lock | No regression: the lock is still taken before the receipt is read, in the same transaction |
| Transaction ownership, outbox polling | No regression: the idle probe sees at least what the locking read sees |
| SSR cache key | **Regression, fixed** in `5f909ca` on the branch of pull request 96 (see below) |
| Conditional responses | No regression: validators differ per encoding, `Vary` is set, `304` only for `200` pages |
| Stock ledger batching | No regression: same lock order, same movements |
| Shared state | No regression |

The regression: the page cache's key read the query with `URLSearchParams`, Angular's router reads it with its own
parser, and the two disagree on a second `?`, on a piece that starts with `=` and on a broken escape.
`/products?a?&category=grinder` rendered the unfiltered list and stored it under the key of the category page,
for every visitor, until the catalog changed or five minutes passed. Such an address now keeps its whole text as
its key. `cache-key.spec.ts` compares the key with the router's own parser over 512 combinations and failed on
the previous code.

Left as it was, and recorded: a render shared by several requests answers all of them `404` when the first
requester disconnects before Angular finishes (the same on `main`; pull request 96 lets more addresses share one
render).

## Batches

Status: `[x]` done and measured, `[~]` investigated and deliberately not changed, `[ ]` open.

| Batch | What | Status |
| --- | --- | --- |
| B10 | Edge budget configurable; 1.0 CPU and 96 MiB by default | `[x]` `25ba2ba`; measured at five budgets; not applied to DEMO |
| B11 | POS order board from two partial indexes (PERF-024) | `[x]` `687f0d8`; 167 ms to 0.9 ms at a million orders, equivalence tested |
| B12 | CPU, GC and allocation profile of the server (M1) | `[~]` profiled (counters, CPU samples, heap dump); no hot spot and no switch with evidence, nothing changed |
| B13 | Homepage Core Web Vitals | `[x]` LCP 3,240 to 1,892 ms on the slow phone profile (AVIF hero, smaller steps); CLS 0.043 |
| B14 | Bundle and icon chunk (PERF-035) | `[~]` icon chunk costs 0.6 ms and about 9 KB: rewrite deferred with evidence; script and stylesheet budgets added |
| B15 | Database round trips and read scalability | `[x]` classification and thresholds written; no change justified by a measurement |
| B16 | Load and capacity on the laptop | `[x]` ladders to 200 users, spike, stress to saturation, soak; first limit is server and PostgreSQL CPU at about 450 requests/s |
| B17 | Regression checks in CI | `[x]` equivalence, revision, budget and migration guards run in CI; no timing assertion |

## How to reproduce

Everything runs against the named instance `bench`; `docs/infrastructure/application-development.md`
(Performance baseline) has the set-up. `<password>` is the instance's first administrator password, piped on
standard input, never an argument.

| Measurement | Command |
| --- | --- |
| Stack | `pwsh -File infra/scripts/candidate.ps1 build -Instance bench`, then `up` and `seed`; remove with `remove -Instance bench -Confirm` |
| Another edge budget | `TF_VAR_edge_cpus=0.5 TF_VAR_edge_memory=96` before `up` |
| Closed-loop baseline (B10) | `<password> \| PERF_USERNAME=admin PERF_PHASES=load,staff node scripts/perf/baseline.ts`; `PERF_ACCEPT_ENCODING=identity` for the uncompressed runs |
| Order board at scale (B11) | `psql -X -v orders=1000000 -f scripts/perf/board-scale.sql` on a disposable, migrated database |
| User journeys (B16) | `<password> \| PERF_USERNAME=admin PERF_MIX=public=70,staff=15,pos=10,upload=5 PERF_STAGES=1,5,10,25,50,100,200 bun scripts/perf/journeys.ts` |
| First view (B13, B14) | `PERF_PROFILE=phone-slow PERF_WATERFALL=1 PERF_SCRIPTS=1 node scripts/perf/first-view.ts` |
| Runtime counters, CPU samples, heap dump (B12) | a diagnostics side container in the server's process namespace; the exact commands are in the results |
| One interaction (B13) | `PERF_PROFILE=phone-slow PERF_CLICK='button[aria-controls="site-navigation-panel"]' node scripts/perf/first-view.ts` |
