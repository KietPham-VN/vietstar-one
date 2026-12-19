# ADR 0002 — PostgreSQL application foundation

**Status** Accepted for Phase 03. Superseded in its implementation by ADR 0007–0010 (the .NET, Angular and Keycloak stack, cutover 2026-12-15; Rust compatibility retired 2026-12-16): kept as history; where it names Rust, SQLx or React it describes the retired implementation.

## Typed application boundaries

Use direct typed dispatch. A command validates its input, runs explicit authorization against the current execution context, and operates on one caller-owned transaction. `authorize_command` binds the command, handler, context, and transaction before an adapter can look up a receipt. A query validates its input and requires an explicit resource scope. Its handler can use a purpose-built SQLx projection from the shared database. Module policy determines which actors and resources it accepts.

Keep identifiers, versions, clocks, money, and event metadata in the shared kernel. Keep SQL, serialization of transport requests, and policy implementations in their respective adapters. For lists, bind values, use fixed SQL or a whitelist of sort columns, and order by a sortable value plus a unique tie-breaker. Cursor tokens are bounded and tied to the filter and sort shape. They are unsigned and confer no authorization. Offset pagination is reasonable for small, stable administrative lists where the cost of skipping rows and occasional drift are acceptable.

## Commit ownership and optimistic concurrency

The application composition root opens and owns one SQLx transaction. The aggregate repository, required audit records, idempotency receipt, and outbox appends use its connection. Only the outer owner commits or rolls back. A handler collects events in memory and the composition root persists them in the same transaction. PostgreSQL business tables are authoritative. The outbox only supplies asynchronous work after commit.

Write versioned aggregates with `UPDATE ... WHERE id = $id AND version = $expected` and set the next version in that statement. Zero updated rows is a concurrency conflict for a known aggregate. More than one match is an internal invariant violation.

*Amended in Phase 05.4 (audit defect D18):* the Identity and Catalog modules instead lock the aggregate row with `SELECT ... FOR UPDATE` in the owning transaction, compare the stored version with the expected one (`ConcurrencyConflict` when they differ), and then write `version = version + 1`, checking that exactly one row changed (`require_updated`). Under the row lock the two forms are equivalent; the lock also lets a handler read the current state before deciding. Both are accepted. These modules open the owning transaction with `pool.begin()` and commit it themselves rather than through `vietstar_database::transaction`; the ownership rule above (one transaction for state, audit, receipt and outbox, committed only by its owner) holds either way. Use unique and check constraints for invariants PostgreSQL can express. Cross-row rules may need a shared lock target or serializable transactions with an explicit retry policy.

## Command idempotency

Use server-established caller identity, a stable command name, and the key digest as the receipt scope. Fingerprint canonical input including resource or tenant context. Authorization runs before a replay can be returned. Within a READ COMMITTED transaction, a transaction-scoped advisory lock serializes contenders and the exact persisted scope determines replay. A matching fingerprint returns a stored success response. A different fingerprint conflicts. Failed commands roll back their receipts. A retry after an ambiguous commit can use the same key to resolve the outcome while the receipt is live.

Store the minimum non-sensitive success response. Keys expire by the configured retention period. A key reused after expiration can execute again. The worker removes expired receipts in bounded batches that skip locked rows, every `VIETSTAR_RECEIPT_CLEANUP_MS`. Choose retention according to each environment's client retry window. `IdempotencyError` converts to a public `ApplicationError`: a reused key with different input is `Conflict`, a malformed scope is `InvalidInput`, persistence failures are `Infrastructure`, and API misuse is `Internal`.

## Outbox, inbox, and ordering

Workers claim due rows with short PostgreSQL transactions using `SKIP LOCKED`, a lease owner, and a fencing token. The claim commits before handlers start. Limits bound in-process concurrency and prevent claiming more work than can start immediately. After shutdown is requested the worker stops claiming and drains its current batch. Expired leases can be reclaimed. Retries use capped exponential backoff with jitter; permanent failures and exhausted attempts enter the dead state.

Events are ordered per aggregate by version and event ID. Write all events for a completed aggregate version in its transaction and serialize advancing that aggregate before recording a later version. `SKIP LOCKED` alone does not provide this; the claim query refuses an event while an older event of the same aggregate is unfinished. Ordering applies among routed events, meaning event types and schema versions that the worker's registry subscribes to. A pending, leased, retrying, or dead routed predecessor blocks that aggregate's newer routed events; a completed or operator-skipped one does not. An event type nobody subscribes to stays pending and does not block the aggregate. If a subscriber for that type is added later, it receives the backlog in order among its own routed events, but not relative to later events that other subscribers already completed. Independent aggregates can proceed concurrently. There is no global ordering guarantee.

Each subscriber stores its inbox record and PostgreSQL effects in one transaction. A fence check immediately before commit rejects stale attempts. A retry after a subscriber committed its effects but before the outbox was acknowledged sees the existing inbox receipt. A retry after a pre-commit failure runs the rolled-back subscriber again. If the final lease expires and all subscriber receipts exist, the worker reconciles the event as completed. An incomplete final attempt goes to the dead state. Subscribers have independent durable outcomes even though one outbox event drives all of them.

Delivery is **at least once**. A worker judges completion against its own subscriber registry, so every replica must run the same one. Since Phase 05.2 this is enforced rather than documented: the registry (sorted consumer, event type, and schema version triples) is stored in the single-row `outbox_registry` table. The first worker with subscribers records it. A worker whose registry differs claims, fences, acknowledges, and reconciles nothing: every one of those statements requires the stored registry to equal the worker's, so a stale or misdeployed replica cannot complete an event a subscriber never received, even while holding a lease. It logs the mismatch, the binary refuses to start, and an idle worker re-checks, so a superseded one notices. To deploy a changed set of subscriptions, stop the old workers and run `task outbox:adopt-registry -- --confirm` with the new build, which replaces the registry, increments its generation, and writes an `outbox.registry.adopted` audit record. Preserve consumer identity across deployments.

A consumer receives a `DeliveryTx`, not a connection. It runs single, statically known statements through the extended protocol with bound parameters. Transaction and session control (`COMMIT`, `ROLLBACK`, `SAVEPOINT`, `SET`, `RESET`, `LISTEN`, `COPY`, `PREPARE`, and similar) is refused before it reaches PostgreSQL, and a refused attempt dead-letters the event as `handler_permanent` even if the consumer ignores the error. The worker also compares the PostgreSQL transaction ID after every outcome, success or failure, as a second line of defence, and resets session state (`RESET ALL`, advisory locks) before the fence. The boundary cannot stop effects through a pool the consumer captured itself or through SQL functions with their own side effects; atomicity covers only work done through `DeliveryTx`.

Every subscriber's handler is bounded by the claim's lease deadline rather than by a fresh timeout. The remaining lease is also set as the transaction's `statement_timeout`, `lock_timeout`, and `idle_in_transaction_session_timeout`, so PostgreSQL cancels a stuck statement when the lease ends instead of leaving it running behind a dropped future. The production worker registry is still empty because no business consumers exist; events nobody subscribes to are removed by retention (below).

Transactional database consumers must keep their database work short and must avoid external network effects inside the inbox transaction. Use a separate delivery boundary and a downstream idempotency key when external systems support it. A PostgreSQL receipt cannot atomically cover an external request.

Retention runs in the worker's cleanup loop in batches (`VIETSTAR_OUTBOX_RETENTION_HOURS`, default 168). It removes completed and skipped events older than the retention period together with their inbox receipts. Both states are terminal and event IDs are never reused, so nothing removed can be delivered again. It also removes events that were never attempted and that no route of the stored registry covers (all of them when no registry exists), which bounds the backlog of types nobody subscribes to. A subscriber registered later therefore receives only the unrouted backlog younger than the retention period. Pending, processing, and dead events of routed types, and their receipts, are never removed, so deduplication and ordering hold for everything still in flight or awaiting an operator.

## Retry, dead letters, and recovery

Each claim increments the attempt count. A retryable or database failure schedules the next attempt after `base * 2^(attempt-1)`, capped, with jitter in the upper half of that delay. A permanent failure, or a failure on the last allowed attempt, moves the event to `dead`. A dead event keeps blocking its aggregate's later routed events, so failures cannot silently reorder history. A crashed worker's lease expires and another worker reclaims the event. An expired final attempt is reconciled from inbox receipts: completed if every subscriber committed, otherwise dead with `lease_expired`.

Operators inspect dead events with `task outbox:dead`, which lists identifiers, types, attempts, replays, and the failure category without payloads. Both recovery commands need a reason and `--confirm`, and each writes an audit record (with no actor, since the CLI runs with database credentials and no application principal) in the same transaction as the change:

- `task outbox:replay -- <event-id> --reason '<why>' --confirm` (`outbox.event.replayed`) returns one dead event to `pending` with a fresh attempt budget and increments its replay count. Subscribers that already committed keep their inbox receipts and are skipped.
- `task outbox:skip -- <event-id> --reason '<why>' --confirm` (`outbox.event.skipped`) moves one dead event to the terminal `skipped` state, so it stops blocking its aggregate's later events. Subscribers that had not processed it never will; this deliberately breaks their ordering for that one event, which is why it is an explicit, audited operator decision and never automatic.

These commands are local CLI operations. There is no network API for them. Per-subscriber delivery state (so that one subscriber's dead letter does not block the others) was considered and deferred: it would replace the event-level state machine and every query above, and no production subscriber exists yet to justify it.

## Consistency guarantees

| Guarantee | Scope |
| --- | --- |
| Aggregate write, audit record, command receipt, and outbox events commit or roll back together | One command transaction |
| A stale expected version updates nothing and maps to `ConcurrencyConflict` (gRPC `ABORTED`) | One aggregate row |
| Concurrent duplicates of one idempotent command execute once, and later duplicates replay the stored result | One caller, command, and key while the receipt is live |
| Events are delivered after commit, at least once, and never before the producing transaction commits | Per routed subscriber |
| A transactional subscriber's database effects commit at most once | Per subscriber name and event ID |
| Routed events of one aggregate are handled in version and event ID order | Per aggregate |
| Read projections are eventually consistent with business tables | Per subscriber |

| Only workers running the stored subscriber registry claim, fence, or acknowledge events | All replicas |

Not guaranteed: exactly-once delivery, global ordering, atomic external side effects, ordering across aggregates, ordering for subscribers of an event an operator skipped, and delivery of unrouted events older than the retention period to subscribers added later.

## Observability and audit

Trace requests, commands, transactions, and worker deliveries through request, correlation, causation, and event IDs. Operational logs report safe failure categories and SQLSTATE where available. gRPC maps application failures to status codes and a stable `vietstar-error-code` metadata value. Audit records are explicit and separate from delivery events. They store identifiers, action and resource labels, and a timestamp. Request bodies, responses, credentials, and raw SQL errors are excluded.

*Amended by [ADR 0015](../epics/multi-branch-sales-operations/adr/0015-audit-record-detail.md) (2026-12-19):* audit records store identifiers, action and resource labels, a timestamp, and optionally the branch, the outcome, a structured reason code with a short note entered by the actor, and a typed detail of non-secret business values. Request bodies, responses, credentials, tokens, one-time codes, payment-provider payloads, customer personal data and raw SQL errors are excluded.
