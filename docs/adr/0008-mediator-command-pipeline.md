# ADR 0008 — Mediator and FluentValidation for the command and query pipeline

**Status** Accepted with ADR 0007 (cutover 2026-12-15; stack frozen in Phase 05.7).

The legacy `crates/database/src/command.rs` ran every command in one transaction: validate, authorize (also
on replay), acquire the idempotency receipt, run the handler, write the audit and outbox records, commit.
The owner required a maintained mediator instead of a home-made dispatcher, with no weaker guarantees.

## Decision

- **martinothamar/Mediator 3.0.2** (MIT, source generator) and **FluentValidation 12.2.0**. Not MediatR.
  - Missing-handler and duplicate-handler diagnostics (MSG0005, MSG0001) are build errors.
  - The generator reads the pipeline behaviors only from a **literal array** written inside `AddMediator`,
    so every composition root repeats it. Tests compare each registration with
    `DatabaseServiceCollectionExtensions.PipelineBehaviors`.
- **Messages.** Commands implement `IAppCommand<T>` and queries implement `IAppQuery<T>`.
  - Each declares `static abstract string Name`, the legacy command label that receipts are keyed by.
  - Idempotent commands also implement `IIdempotentCommand`, with a serde_json-compatible canonical request.
- **Order.** Behaviors run outermost first:
  1. `ValidationBehavior`: FluentValidation, input rules only, before any database access.
  2. One of:
     - `CommandTransactionBehavior`, the **only** transaction boundary for writes. It runs BEGIN (READ
       COMMITTED), authorizes, acquires the receipt (a replay re-authorizes, then returns the stored
       response), runs the handler, writes the outbox and audit, completes the receipt, and commits with no
       cancellation token. On failure it rolls back, and an unknown commit outcome is classified explicitly.
     - `QueryBehavior`: REPEATABLE READ READ ONLY, then authorization. Queries never pass through the write
       pipeline.
- **No bypass.**
  - Handlers are `internal sealed`.
  - Every request has exactly one `IRequestAuthorizer<T>`. Public requests subclass `AllowAnonymous<T>`
    explicitly. A request without an authorizer is refused at run time (fail-closed) and by an
    architecture test.
  - The transport sends Mediator messages and never references a `DbContext` or Npgsql.
  - An IL-scanning architecture test proves that only `DatabaseSession`, the pipeline behaviors, the outbox
    engine and the schema migrator begin, commit or roll back transactions.
- **Cancellation.** After admission, handlers run on the server lifetime token, not the request token. A
  commit that has started is never cancelled.
- **Integration events** go through the PostgreSQL outbox. Mediator's in-memory notifications are not used
  for them.

## Evidence

`tests/Vietstar.Foundation.Tests` proves the pipeline guarantees on PostgreSQL:
- order, atomicity of the domain write, receipt, audit and outbox;
- re-authorization on replay, conflicts and per-caller keys;
- cancellation, and refusal of transaction control.

`tests/Vietstar.Architecture.Tests` enforces the structure.
