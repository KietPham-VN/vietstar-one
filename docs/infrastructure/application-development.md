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

These tasks run PowerShell 7 (`pwsh`). The worker and outbox tasks use `DATABASE_URL` if supplied. Otherwise they load the connection from the local Terraform state without printing credentials. Status shows counts for pending, processing, completed, dead, and skipped events. `task outbox:dead` lists dead events without payloads. `task outbox:replay -- <event-id> --reason '<why>' --confirm` requeues one of them and `task outbox:skip` gives up on one; both are audited (see [ADR 0002](../adr/0002-postgresql-application-foundation.md#retry-dead-letters-and-recovery)). `task outbox:adopt-registry -- --confirm` records a changed set of subscribers after the old workers have stopped. The worker starts with an empty consumer registry and, on a schedule, removes expired command receipts, outbox events past retention (`VIETSTAR_OUTBOX_RETENTION_HOURS`, default 168) and expired identity records, then waits for shutdown. Register consumers (`IOutboxConsumer`) and housekeeping tasks in `src/Vietstar.Worker/Composition/WorkerComposition.cs` as modules introduce subscriptions.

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

Modules are vertical slices: each use case is one folder under `src/Vietstar.<Module>/Features/` holding its message, validator, authorizer and handler (ADR 0008). The Mediator pipeline behaviors in `src/Vietstar.Database/Pipeline` are the only command path; do not open a second one.

1. Define the message: `IAppCommand<TResponse>` for a change, with a stable `Name` such as `catalog.product.change_status`, or `IAppQuery<TResponse>` for a read. A command that clients may retry also implements `IIdempotentCommand`: the client key, the canonical request bytes (`CanonicalJson`, covering every input that affects the result) and the receipt retention. Its response is stored as `ReceiptJson` (snake_case JSON).
2. Validate input with a FluentValidation `AbstractValidator<T>`. Validation runs before the transaction opens and before authorization.
3. Register exactly one `IRequestAuthorizer<T>` per message; a message without one is refused. Authorize through `IAccessControl` (`RequireAsync`, `RequireAllAsync`, `HoldsAsync`), which reads live grants in the request's transaction, with `GrantLock.Shared` for commands so a concurrent revocation waits. Public requests derive from `AllowAnonymous<T>`, an explicit, reviewable decision. A module's permissions live beside its domain (for example `CatalogPermissions` in `src/Vietstar.Catalog/Domain/Lifecycle.cs`) and reach the database with `task iam:sync-permissions`.
4. The handler (`ICommandHandler<T, TResponse>`) works only through the scoped `DatabaseSession`. `CommandTransactionBehavior` owns the transaction: BEGIN, authorization (again before every replay), the receipt lookup, the handler, the outbox events and the receipt, then COMMIT only when all of them succeeded; any failure rolls everything back. A handler that tries to commit, roll back or start a nested command is refused.
5. Persist business state with an expected aggregate version: lock the row (`SELECT ... FOR UPDATE`), compare the version and raise `ErrorCode.ConcurrencyConflict` on a mismatch, then update with `version = version + 1` (see `ProductStore.LockAsync` and `TouchAsync`). Append audit records with `AuditLog.AppendAsync(action, resourceType, resourceId)` and record events with `session.Events.Record(...)`; both are written in the same transaction.
6. Let `DatabaseErrors` classify database failures: deadlocks and serialization failures become retryable conflicts, anything else an unavailable infrastructure failure logged with its SQLSTATE. A module that reports a particular unique constraint as the caller's conflict checks for it first (Catalog's duplicate slug).
7. Subscribers implement `IOutboxConsumer` under a stable `OutboxSubscription` (consumer name, event type, schema version). Database effects go only through the supplied `DeliveryTransaction`; external effects must be idempotent. Throw `RetryableConsumerException` to retry with backoff or `PermanentConsumerException` to dead-letter.
8. At the gRPC boundary, throw `VietstarException` with an `ErrorCode`; `GrpcErrorInterceptor` maps it to a status with the stable category in the `vietstar-error-code` trailer and a fixed message. Diagnostics stay in the server log.

`src/Vietstar.Catalog/Features/ChangeProductStatus/ChangeProductStatus.cs` is a complete command slice. The Rust foundation this pipeline replaces (`vietstar_database::run_command`) is in history at `213da57:crates/database`.

An aggregate may emit event types that nothing subscribes to yet. They stay pending without blocking its subscribed events.

Illustrative future uses include auditing an Identity permission change without persisting credential material, updating a Machine record with an expected version, and projecting Inventory stock movements from committed events. Repair can publish committed work-order transitions for a status projection. Sales can scope an order-submission idempotency key to its authenticated caller and include the relevant customer and scope in its fingerprint. Each module owns its policies, schema, events, and invariants.

## Integration tests

```powershell
task test:integration
```

This runs `dotnet test` for `tests/Vietstar.Foundation.Tests`, `Vietstar.Migrations.Tests`, `Vietstar.Outbox.Tests` and `Vietstar.Catalog.Tests`. It connects to the local PostgreSQL maintenance database and creates a separate temporary database per test. It requires a login with database creation rights. To use a disposable PostgreSQL server of your own, set `VIETSTAR_TEST_DATABASE_URL` to its test administrator connection. Use this variable exclusively with development or test instances. The fixture's sample aggregate and projection tables are created only in the test databases.

The integration tests validate the pipeline order (validate, authorize, handle), command receipts and replay with re-authorization, rollback of domain, audit, outbox and receipt together, refusal of handlers that control the transaction or nest commands, read-only query snapshots, the forward-only migrations and the adoption of a Rust-migrated database, queue contention, subscriber deduplication, retry and dead-letter transitions, confirmed dead-letter replay, routing of unsubscribed event types, detection of consumers that end their own transaction, expired leases and graceful shutdown, and the catalog against a real database. `task test` (architecture and host tests) needs no database. GitHub Actions runs the integration suite against a disposable PostgreSQL service.

`task coverage:dotnet` runs every .NET test project with code coverage, as the CI `dotnet` job does, and merges the reports into `artifacts/coverage/dotnet/report/index.html`. It needs `VIETSTAR_TEST_DATABASE_URL` and Docker; see [Code coverage](ci-pipeline.md#code-coverage).

For consistency guarantees, operational limitations, and retention requirements, see [ADR 0002](../adr/0002-postgresql-application-foundation.md).

## Performance baseline

`scripts/perf` measures one running candidate stack: what each page, script and image weighs on the wire for each
`Accept-Encoding`, latency and throughput of pages, assets and RPCs under a closed-loop load, CPU, memory and
throttling of the stack's containers during each load, and the idle database activity. It is a measuring tool for a
change's before and after, not a CI gate: the numbers depend on the machine. The deterministic checks that guard the
same properties in CI are the bundle budget, the edge routing test (compression), the statement-count tests
(`Keyed_command_takes_the_receipt_lock_once`, `IdleTests`) and the SSR smoke test.

Run it against a named candidate instance only (`docs/deployment/candidate.md`), never the shared candidate, DEV or
DEMO: it seeds synthetic products, uploads images and loads the stack.

```powershell
pwsh -File infra/scripts/candidate.ps1 build -Instance bench
pwsh -File infra/scripts/candidate.ps1 up -Instance bench
pwsh -File infra/scripts/candidate.ps1 seed -Instance bench
$env:PERF_USERNAME = 'admin'; $env:PERF_OUT = 'artifacts/perf/baseline.json'
(Get-Content -Raw <state>-bench\accounts.json | ConvertFrom-Json).first_password | task perf:baseline
pwsh -File infra/scripts/candidate.ps1 remove -Instance bench -Confirm
```

It measures the instance on the container runtime that holds it, Docker or rootless Podman
([Tasks and container runtimes](container-runtime.md#tasks-and-container-runtimes)). The password arrives on standard input only. Without `PERF_USERNAME` the anonymous phases run alone. The other
settings (`PERF_PHASES`, `PERF_DURATION_MS`, `PERF_CONCURRENCY`, `PERF_ACCEPT_ENCODING`, `PERF_LABEL`) are listed at
the top of `scripts/perf/baseline.ts`. The candidate's edge and TLS front run with
DEMO's edge budget (`edge_cpus`, `edge_memory` and `tls_cpus` in `infra/terraform/environments/candidate`). To compare
budgets without changing the deployment, set a limit on the running containers of the named instance
(`docker update --cpus 0.5 vietstar-candidate-bench-caddy`, or the same with `podman`); `up` restores the configured limits. Measure a change on the same machine, with the same settings, before and after it, and record
both in `docs/audits/application-performance-results.md`.

`node scripts/perf/first-view.ts` measures a first visit in the Playwright Chromium against the same instance:
requests, transferred bytes by kind, first and largest contentful paint and layout shift on an emulated slow phone
(`PERF_PAGES`, `PERF_RUNS`, `PERF_ACCEPT_ENCODING`, `PERF_OUT`).
