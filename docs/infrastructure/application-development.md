# Application foundation development

Phase 03 adds the reusable application and database building blocks. PostgreSQL is shared by command and read paths, the outbox, the inbox, audit records, and command receipts.

```powershell
task infra:up
task db:migrate:info
task db:migrate
task outbox:status
task outbox:dead
task dev:worker
```

These tasks run PowerShell 7 (`pwsh`). The worker and outbox tasks use `DATABASE_URL` if supplied. Otherwise they load the connection from the local Terraform state without printing credentials. Status shows counts for pending, processing, completed, dead, and skipped events. `task outbox:dead` lists dead events without payloads. `task outbox:replay -- <event-id> --reason '<why>' --confirm` requeues one of them and `task outbox:skip` gives up on one; both are audited (see [ADR 0002](../adr/0002-postgresql-application-foundation.md#retry-dead-letters-and-recovery)). `task outbox:adopt-registry -- --confirm` records a changed set of subscribers after the old workers have stopped. The worker starts with an empty consumer registry and, on a schedule, removes expired command receipts, outbox events past retention (`VIETSTAR_OUTBOX_RETENTION_HOURS`, default 168) and expired identity records, then waits for shutdown. Register real handlers in the worker composition root as future modules introduce subscriptions.

| Worker setting | Default |
| --- | ---: |
| `VIETSTAR_WORKER_BATCH_SIZE` | 4 |
| `VIETSTAR_WORKER_CONCURRENCY` | 4 |
| `VIETSTAR_WORKER_MAX_ATTEMPTS` | 8 |
| `VIETSTAR_WORKER_POLL_MS` | 1000 |
| `VIETSTAR_WORKER_LEASE_MS` | 30000 |
| `VIETSTAR_WORKER_RETRY_BASE_MS` | 1000 |
| `VIETSTAR_WORKER_RETRY_CAP_MS` | 300000 |
| `VIETSTAR_RECEIPT_CLEANUP_MS` | 300000 |

The worker can claim at most the lower of the batch size and concurrency. Its pool opens concurrency plus two connections: one per delivery, one for claiming, and one for receipt cleanup. Keep transactional subscriber work short enough to finish within the lease, including time consumed by earlier subscribers on the same event.

## Using the foundation from a module

1. Define a typed `Command` and explicit `CommandHandler` policy, implemented for the module's handler type with the transaction type `vietstar_database::CommandTransaction`.
   Authorize through `vietstar_identity::access` (`require`, `require_all`, `allowed_scopes`, `Permission`, `Lock`): it is the only part of identity another module may import, and `task check:architecture` rejects any other `vietstar_identity::` path in a module's sources. New permissions go into the module's section of `crates/modules/identity/src/domain/permissions.rs`.
2. Implement `vietstar_database::CommandModule` for the same handler type: a name for logs and `persist_events`, which runs in the command's transaction after the handler. Catalog enqueues events to the outbox there; Identity refuses any event, because its effects must not wait for delivery.
3. Run every command through `vietstar_database::run_command`. It owns the transaction: validation and authorization first (again on every replay), then the receipt lookup, the handler, `persist_events` and the receipt, and it commits only when all of them succeeded. Work that must happen after commit, such as Identity's emails, is collected by the handler and done by the module once `run_command` returns. For an idempotency key, pass `Receipt::new::<C>(context, key, canonical_request, retention)`: it refuses callers that are not signed-in principals, scopes the key to the caller and command, and fingerprints the canonical request, which must cover every input that affects the result.
4. Persist business state with an expected aggregate version: either `UPDATE ... WHERE id = $id AND version = $expected`, or, as the existing modules do, `SELECT ... FOR UPDATE`, compare the version, then update with `version = version + 1` and `require_updated` (see ADR 0002). Append audit records with `append_audit(tx, &AuditRecord::new(context, actor, action, resource_type, resource_id))` through the same transaction.
5. Map database failures with `vietstar_database::application_error(&error, module)`: deadlocks and serialization failures become retryable conflicts, anything else an infrastructure failure logged with its SQLSTATE. A module that reports a particular unique constraint as the caller's conflict checks for it first (Catalog's duplicate slug), or tests `is_unique_violation` where it expects one.
6. Register each transactional `Consumer` under a stable name, event type, and schema version. Use only the supplied connection for database side effects. Access the projection through a `QueryHandler` with an explicit resource scope.
7. At the gRPC boundary, return `vietstar_transport_grpc::application_status(error)`. Log SQLSTATE or other diagnostics server-side only.

A module's command entry points, condensed from Catalog (`crates/modules/catalog/src/lib.rs`) and the fixture in `crates/foundation-tests/tests/foundation/support.rs`:

```rust
impl CommandModule for Handlers {
    const NAME: &'static str = "machines";

    async fn persist_events(&self, tx: &mut CommandTransaction, events: &PendingEvents)
        -> Result<(), ApplicationError> {
        for event in events.iter() {
            vietstar_outbox::enqueue(tx, event).await.map_err(database)?;
        }
        Ok(())
    }
}

let receipt = Receipt::new::<RelocateMachine>(&context, key, &canonical_request, retention)?;
let output = run_command(&pool, &Handlers, &context, command, Some(receipt)).await?;
```

Code outside the command pipeline that needs its own transaction (Identity's sign-in and maintenance, for example) commits it with `vietstar_database::settle`, which logs a failed rollback and returns the original error. `vietstar_database::transaction` remains for code that wants a closure and the rollback error itself.

An aggregate may emit event types that nothing subscribes to yet. They stay pending without blocking its subscribed events.

Illustrative future uses include auditing an Identity permission change without persisting credential material, updating a Machine record with an expected version, and projecting Inventory stock movements from committed events. Repair can publish committed work-order transitions for a status projection. Sales can scope an order-submission idempotency key to its authenticated caller and include the relevant customer and scope in its fingerprint. Each module owns its policies, schema, events, and invariants.

## Integration tests

```powershell
task test:integration
```

This uses the local PostgreSQL maintenance database for SQLx test bookkeeping and creates a separate temporary database per test. It requires a login with database creation rights. To use a disposable PostgreSQL server of your own, set `VIETSTAR_TEST_DATABASE_URL` to its test administrator connection. Use this variable exclusively with development or test instances. The fixture's sample aggregate and projection tables are created only in the test databases.

The integration tests validate the shared command pipeline, command receipts, rollback, optimistic concurrency, queue contention, subscriber deduplication, retry and dead-letter transitions, confirmed dead-letter replay, routing of unsubscribed event types, detection of consumers that end their own transaction, expired leases, graceful shutdown, and a typed SQLx read projection. Its list query binds filters, selects fixed ascending or descending SQL, and pages on an indexed `(amount, id)` key. Ordinary workspace tests do not require a database. GitHub Actions runs the integration suite against a disposable PostgreSQL service.

For consistency guarantees, operational limitations, and retention requirements, see [ADR 0002](../adr/0002-postgresql-application-foundation.md).
