# ADR 0002 — PostgreSQL application foundation

**Status** Accepted for Phase 03

## Typed application boundaries

Use direct typed dispatch. A command validates its input, runs explicit authorization against the current execution context, and operates on one caller-owned transaction. `authorize_command` binds the command, handler, context, and transaction before an adapter can look up a receipt. A query validates its input and requires an explicit resource scope. Its handler can use a purpose-built SQLx projection from the shared database. Module policy determines which actors and resources it accepts.

Keep identifiers, versions, clocks, money, and event metadata in the shared kernel. Keep SQL, serialization of transport requests, and policy implementations in their respective adapters. For lists, bind values, use fixed SQL or a whitelist of sort columns, and order by a sortable value plus a unique tie-breaker. Cursor tokens are bounded and tied to the filter and sort shape. They are unsigned and confer no authorization. Offset pagination is reasonable for small, stable administrative lists where the cost of skipping rows and occasional drift are acceptable.

## Commit ownership and optimistic concurrency

The application composition root opens and owns one SQLx transaction. The aggregate repository, required audit records, idempotency receipt, and outbox appends use its connection. Only the outer owner commits or rolls back. A handler collects events in memory and the composition root persists them in the same transaction. PostgreSQL business tables are authoritative. The outbox only supplies asynchronous work after commit.

Write versioned aggregates with `UPDATE ... WHERE id = $id AND version = $expected` and set the next version in that statement. Zero updated rows is a concurrency conflict for a known aggregate. More than one match is an internal invariant violation. Use unique and check constraints for invariants PostgreSQL can express. Cross-row rules may need a shared lock target or serializable transactions with an explicit retry policy.

## Command idempotency

Use server-established caller identity, a stable command name, and the key digest as the receipt scope. Fingerprint canonical input including resource or tenant context. Authorization runs before a replay can be returned. Within a READ COMMITTED transaction, a transaction-scoped advisory lock serializes contenders and the exact persisted scope determines replay. A matching fingerprint returns a stored success response. A different fingerprint conflicts. Failed commands roll back their receipts. A retry after an ambiguous commit can use the same key to resolve the outcome while the receipt is live.

Store the minimum non-sensitive success response. Keys expire by the configured retention period. A key reused after expiration can execute again. The worker removes expired receipts in bounded batches that skip locked rows, every `VIETSTAR_RECEIPT_CLEANUP_MS`. Choose retention according to each environment's client retry window. `IdempotencyError` converts to a public `ApplicationError`: a reused key with different input is `Conflict`, a malformed scope is `InvalidInput`, persistence failures are `Infrastructure`, and API misuse is `Internal`.

## Outbox, inbox, and ordering

Workers claim due rows with short PostgreSQL transactions using `SKIP LOCKED`, a lease owner, and a fencing token. The claim commits before handlers start. Limits bound in-process concurrency and prevent claiming more work than can start immediately. After shutdown is requested the worker stops claiming and drains its current batch. Expired leases can be reclaimed. Retries use capped exponential backoff with jitter; permanent failures and exhausted attempts enter the dead state.

Events are ordered per aggregate by version and event ID. Write all events for a completed aggregate version in its transaction and serialize advancing that aggregate before recording a later version. `SKIP LOCKED` alone does not provide this; the claim query refuses an event while an older event of the same aggregate is unfinished. Ordering applies among routed events, meaning event types and schema versions that the worker's registry subscribes to. A pending, leased, retrying, or dead routed predecessor blocks that aggregate's newer routed events. An event type nobody subscribes to stays pending and does not block the aggregate. If a subscriber for that type is added later, it receives the backlog in order among its own routed events, but not relative to later events that other subscribers already completed. Independent aggregates can proceed concurrently. There is no global ordering guarantee.

Each subscriber stores its inbox record and PostgreSQL effects in one transaction. A fence check immediately before commit rejects stale attempts. A retry after a subscriber committed its effects but before the outbox was acknowledged sees the existing inbox receipt. A retry after a pre-commit failure runs the rolled-back subscriber again. If the final lease expires and all subscriber receipts exist, the worker reconciles the event as completed. An incomplete final attempt goes to the dead state. Subscribers have independent durable outcomes even though one outbox event drives all of them.

Delivery is **at least once**. All replicas that claim a particular event type and schema version must use the same complete subscriber registry. A worker judges completion only against its own registry, so a replica missing a subscriber can mark an event completed that the subscriber never received. When adding or removing a subscription, stop every old worker before starting workers with the new registry. Do not run a rolling deployment with mixed registries. Preserve consumer identity across deployments.

A consumer receives a connection that is already inside its delivery transaction. It must not commit or roll back that transaction itself. The worker compares the PostgreSQL transaction ID before and after the handler. If they differ, it logs an error and dead-letters the event as `handler_permanent`, because those effects escaped the lease fence. Every subscriber's handler is bounded by the claim's lease deadline rather than by a fresh timeout. During Phase 03 the production worker registry is empty because no business consumers exist. Events with no registered handler remain queued.

Transactional database consumers must keep their database work short and must avoid external network effects inside the inbox transaction. Use a separate delivery boundary and a downstream idempotency key when external systems support it. A PostgreSQL receipt cannot atomically cover an external request. Completed and dead events and their inbox receipts have no automatic purge policy. Retention must preserve inbox deduplication and ordering for the full replay window.

## Retry, dead letters, and recovery

Each claim increments the attempt count. A retryable or database failure schedules the next attempt after `base * 2^(attempt-1)`, capped, with jitter in the upper half of that delay. A permanent failure, or a failure on the last allowed attempt, moves the event to `dead`. A dead event keeps blocking its aggregate's later routed events, so failures cannot silently reorder history. A crashed worker's lease expires and another worker reclaims the event. An expired final attempt is reconciled from inbox receipts: completed if every subscriber committed, otherwise dead with `lease_expired`.

Operators inspect dead events with `task outbox:dead`, which lists identifiers, types, attempts, and the failure category without payloads. `task outbox:replay -- <event-id> --confirm` returns one dead event to `pending` with a fresh attempt budget. Without `--confirm` the command changes nothing. Subscribers that already committed keep their inbox receipts and are skipped on replay. These commands are local CLI operations that require database credentials. There is no network API for them.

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

Not guaranteed: exactly-once delivery, global ordering, atomic external side effects, and ordering across aggregates.

## Observability and audit

Trace requests, commands, transactions, and worker deliveries through request, correlation, causation, and event IDs. Operational logs report safe failure categories and SQLSTATE where available. gRPC maps application failures to status codes and a stable `vietstar-error-code` metadata value. Audit records are explicit and separate from delivery events. They store identifiers, action and resource labels, and a timestamp. Request bodies, responses, credentials, and raw SQL errors are excluded.
