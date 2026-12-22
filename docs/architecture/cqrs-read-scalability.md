# CQRS read scalability

Which reads of Vietstar One could one day be answered by something other than the primary database, which could
not, and what would have to be measured before anyone builds it. Written on 2026-12-22 for performance phase 2
(batch B15, [plan](../plans/application-performance-phase-2.md)).

**Decision today: one PostgreSQL instance, one connection pool, no replica, no read-only pool, no distributed
cache.** Nothing measured in the [capacity report](../audits/application-capacity-report.md) is limited by the
database's read capacity, so nothing here is built. This document records the classification, so that the day a
threshold below is crossed the work starts from facts instead of a search.

## What the code guarantees today

- Every query is an `IAppQuery<T>` that runs in one `REPEATABLE READ`, `READ ONLY` transaction
  (`DatabaseSession.cs`, `QueryBehavior`): one snapshot for its authorization and its data. No query takes a row
  lock, writes, draws from a sequence or takes an advisory lock (all 47 were checked; every query authorizer asks
  for `GrantLock.None`). A query is therefore *technically* able to run on a hot standby.
- Every command runs in one `READ COMMITTED` transaction that holds its authorization (with `FOR SHARE` locks on
  the grants it relied on), its idempotency receipt, its reads, its writes, its audit row and its outbox events.
  A command's reads are part of its decision and stay on the primary, always.
- Authorization is recomputed from the database on every request (PBAC). A revoked permission or an ended session
  takes effect on the next request. This is the property a replica endangers most.

## Classification

### 1. Primary only

| Workload | Why |
| --- | --- |
| Every command, with all of its reads | Decisions on locked rows: stock balance upserts, the branch's order number, payment (`FOR UPDATE` on the order, the one-active-payment index), shift opening, grants and revocation, product versions, the idempotency receipt |
| The session check of every authenticated call (`SessionAuthenticator`) | One statement that also refreshes the session's last use (a data-modifying CTE); and the place where an ended session must be seen at once |
| The permission check of every authorized request (`IdentityAccess`) | Revocation must take effect on the next request; a lagging copy would honour a removed grant for the length of the lag |
| The outbox engine and the worker's clean-up | Claims with `SKIP LOCKED`, deletes |
| `CheckImageUpload` | It is the first half of a write: the upload follows with the version it returned |
| POS reads at the counter: `GetOrder`, `ListActiveOrders`, `GetCurrentShift`, `GetBranchMenu` (sold-out flags), `ListStockBalances` when used to decide | The screen issues a command and reads again within the same second; a stale board shows a served line as waiting or sells what was just marked sold out |

### 2. Replica-eligible as they are

Reads whose consumers already tolerate minutes of staleness, and that carry no authorization decision:

| Workload | Today's tolerance |
| --- | --- |
| The public catalogue: `ListPublishedProducts`, `GetPublishedProduct`, the sitemap queries, `GetSiteSettings` | The server-rendered pages are cached for up to five minutes and revalidated by the catalogue revision |
| `GetPublicRevision` | It is the freshness signal itself; read from a replica it delays every page by the lag, no more |
| Anonymous media access (`GetMediaAccess` for published photographs) | Immutable objects under content-derived keys |

These are also the reads that the page cache and the conditional responses of pull request 96 already keep away
from the database: at the measured cache hit rates they are the least valuable to move.

### 3. Replica-eligible with safeguards

| Workload | Safeguard it would need |
| --- | --- |
| Staff lists and reports: `ListProducts`, `ListUsers`, `ListRoles`, `ListPermissionGrants`, `ListOrders`, `GetDailyFigures`, `ListStockMovements`, `ListLeads`, both audit lists | **Authorization stays on the primary** (the permission check and the data read would no longer share a snapshot, so the check must be the fresh one); and **read-your-writes**: the screens reload a list right after their own command (products, identity administration, stock receipt), so a request must not be routed to a copy older than the caller's last write (the caller's last commit position, or simply "primary for N seconds after a command") |
| `GetDailyFigures` and the stock reports specifically | Figures "as of now" (drawer, outstanding balances) must be labelled with the copy's time, or stay on the primary; the closed business days are safe |
| Unpublished media access | Reads a permission: same rule as the staff lists |

## What it would cost

A read replica is not a configuration switch here. It needs a second data source and a routing rule in
`DatabaseSession`, a split of each routed query into "authorize on the primary, read on the copy" (two
connections and two snapshots where there is one today), a lag measurement the router can trust, the
read-your-writes rule above, a second PostgreSQL container with its memory (the primary's budget again), its
backup and blue-green story, and tests for every stale-read case. None of it is justified by a measurement yet.

## Thresholds for reopening the question

Reopen it when **all three** hold on the production host, over days rather than in a burst:

1. The primary's CPU is the first limit: it stays above about 70 % of its budget while the application and edge
   containers have headroom (the capacity report shows the opposite today: the edge and the application
   processes saturate first).
2. Reads of class 2 and 3 are the cause: `pg_stat_statements` attributes more than half of the database's
   execution time to them, after the cheaper measures are exhausted (an index, a narrower projection, the page
   cache's lifetime, a larger `shared_buffers` within the host's memory).
3. The host can carry a second PostgreSQL in normal operation *and* during a blue-green deployment
   (`docs/deployment/demo.md` budget), or a second host exists.

Signals that are **not** reasons: slow single statements (fix the statement), connection pool waits (the pool is
16 connections by choice; raise it within PostgreSQL's `max_connections` first), and lock waits (a replica does
not shorten a write's lock).

A distributed cache (Redis, Dragonfly) is reopened only when a second application instance must share state
that today lives in one process: the server-side page cache and the in-flight render sharing of the web
container. With one web container per colour the in-process cache is the cheaper and fresher choice.

## Cheaper steps that come first

Recorded from the round-trip review of phase 2 (results, B15); each is a code change on the primary:

- The session row is read twice per authenticated call: once by the transport (by token hash) and once by the
  authorization batch (by user and session). Carrying the transport's result into the pipeline would remove one
  join per call, but it would also move the revocation check from the command's own transaction to a moment
  before it; left as it is, deliberately.
- Branch-scoped queries read the branch row once more to tell "no such branch" from "nothing there"
  (`BranchDirectory.RequireExistingAsync`); `GetOrder` reads the order row for its branch and again for its view.
  One extra indexed read each; candidates for a batch only if a profile shows them.
- `ListBranches` and the operational audit list compute the caller's branches twice (authorizer and handler).
