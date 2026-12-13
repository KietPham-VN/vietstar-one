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

1. Define a typed `Command` and explicit `CommandHandler` policy. Run the operation in one transaction that the composition root owns: `vietstar_database::transaction` does this for you, and the Identity and Catalog modules open one with `pool.begin()` and commit it themselves. Pass the same transaction through authorization, optional idempotency, and persistence.
2. If accepting an idempotency key, check the receipt after authorization with `authorize_command` and `vietstar_idempotency::acquire`. Use caller identity supplied by the host, a stable command name, and a fingerprint of the canonical request. Return a verified replay or run `execute_authorized`. Complete the receipt in the same transaction.
3. Persist business state with an expected aggregate version: either `UPDATE ... WHERE id = $id AND version = $expected`, or, as the existing modules do, `SELECT ... FOR UPDATE`, compare the version, then update with `version = version + 1` and `require_updated` (see ADR 0002). Append required audit metadata and enqueue collected events through the same transaction. Return from the transaction wrapper to commit.
4. Register each transactional `Consumer` under a stable name, event type, and schema version. Use only the supplied connection for database side effects. Access the projection through a `QueryHandler` with an explicit resource scope.
5. At the gRPC boundary, convert failures to `ApplicationError` (`IdempotencyError` already converts) and return `vietstar_transport_grpc::application_status(error)`. Log SQLSTATE or other diagnostics server-side only.

A command composition root, condensed from the tested fixture in `crates/foundation-tests/tests/support/mod.rs`:

```rust
transaction(&pool, async |tx| {
    let mut authorized = authorize_command(&handler, command, &context, tx).await?;
    let scope = Scope::new(caller_id, RelocateMachine::NAME, &idempotency_key)?;
    let fingerprint = Fingerprint::sha256(&canonical_request_bytes);
    if let Acquisition::Replay(stored) = acquire(authorized.transaction_mut(), &scope, &fingerprint).await? {
        return Ok(serde_json::from_value(stored).map_err(|_| ApplicationError::Internal)?);
    }
    let mut events = PendingEvents::default();
    let output = execute_authorized(authorized, &mut events).await?; // versioned UPDATE inside
    for event in events.iter() {
        enqueue(tx, event).await?;
    }
    append_audit(tx, &audit_record).await?;
    complete(tx, &scope, &fingerprint, &serde_json::to_value(&output)?, retention).await?;
    Ok(output) // returning Ok commits, any Err rolls back every write above
})
.await
```

An aggregate may emit event types that nothing subscribes to yet. They stay pending without blocking its subscribed events.

Illustrative future uses include auditing an Identity permission change without persisting credential material, updating a Machine record with an expected version, and projecting Inventory stock movements from committed events. Repair can publish committed work-order transitions for a status projection. Sales can scope an order-submission idempotency key to its authenticated caller and include the relevant customer and scope in its fingerprint. Each module owns its policies, schema, events, and invariants.

## Integration tests

```powershell
task test:integration
```

This uses the local PostgreSQL maintenance database for SQLx test bookkeeping and creates a separate temporary database per test. It requires a login with database creation rights. To use a disposable PostgreSQL server of your own, set `VIETSTAR_TEST_DATABASE_URL` to its test administrator connection. Use this variable exclusively with development or test instances. The fixture's sample aggregate and projection tables are created only in the test databases.

The 14 tests validate command receipts, rollback, optimistic concurrency, queue contention, subscriber deduplication, retry and dead-letter transitions, confirmed dead-letter replay, routing of unsubscribed event types, detection of consumers that end their own transaction, expired leases, graceful shutdown, and a typed SQLx read projection. Its list query binds filters, selects fixed ascending or descending SQL, and pages on an indexed `(amount, id)` key. Ordinary workspace tests do not require a database. GitHub Actions runs the integration suite against a disposable PostgreSQL service.

For consistency guarantees, operational limitations, and retention requirements, see [ADR 0002](../adr/0002-postgresql-application-foundation.md).
