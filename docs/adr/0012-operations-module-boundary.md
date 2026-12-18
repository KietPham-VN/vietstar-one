# ADR 0012 — The Operations module and its boundary

**Status** Accepted, 2026-12-18. The owner approved the direction on 2026-12-18 subject to a final consistency
review, which is recorded below. Proposed during the discovery of EPIC-POS-001 (W0, PTD-01). Builds on ADR 0007
(.NET, EF Core and Angular) and ADR 0008 (command and query pipeline).

## Context

EPIC-POS-001 ([specification](../epics/multi-branch-sales-operations/README.md)) adds branches, a sales menu,
ingredients, recipes, stock, orders, payments, shifts, promotions and reports. Modules may not reference each other,
and integration between modules goes through the outbox (`AGENTS.md`). Several effects of the epic must happen in one
transaction: preparation and stock consumption, cash payment and the cash ledger, refund and the cash ledger. Split
across modules, each would become an outbox hand-off, and stock and money effects would be written by consumers.

Verified in the code at commit `9f32987`:

- Module assemblies have rank 4 and are listed in `tests/Vietstar.Architecture.Tests/Production.cs:9-27`; an
  assembly may reference only strictly lower ranks (`LayeringTests.cs`).
- A module is registered in the server's `ModuleComposition.cs`; the worker's `WorkerComposition.cs` only when it has
  consumers or housekeeping; `SchemaDbContext.cs` and `Vietstar.Migrations.csproj`; the transport project;
  `Vietstar.slnx`; `docker/backend.Dockerfile` (one `COPY` per project); `infra/scripts/app-database.ps1` (the
  integration test projects); and the architecture tests (`Production.Ranks`, `Production.Modules`, the assembly list
  of `LayeringTests`, the discovery counts of `RequestRulesTests`). The change-aware CI already maps `src/**`,
  `tests/**` and `contracts/**` to its jobs (`scripts/ci/rules.ts`), so a new module needs no CI rule.
- Permission codes of every module live in one list inside Identity (`src/Vietstar.Identity/Domain/Permissions.cs`),
  which the permission sync writes to the database and gives to the Administrator role. A code missing from that list
  never authorizes (`AccessControl.cs` denies unknown codes). Catalog repeats its codes as constants; no test keeps
  the two lists equal.
- Commands run in one READ COMMITTED transaction opened by `CommandTransactionBehavior`; queries run in a REPEATABLE
  READ, read-only snapshot (`DatabaseSession.BeginAsync`). Serialization failures and deadlocks become
  `CONCURRENCY_CONFLICT`; other database errors become `INFRASTRUCTURE` unless the module maps its own constraints
  (`DatabaseErrors.Classify`). Modules guard concurrent changes with `SELECT … FOR UPDATE` and an expected version
  (`ProductStore.cs`, Identity `Shared.cs`).
- There is no time-zone or business-date handling anywhere, and `IClock` returns UTC only. The runtime image is the
  distroless ASP.NET image (`docker/backend.Dockerfile`), and the server sets `InvariantGlobalization`.

## Decision

1. **One module, `Vietstar.Operations`**, rank 4: tables `operations_*`, contracts `vietstar.operations.v1`,
   permission codes `operations.*`, one `OperationsDbContext`, one test project `tests/Vietstar.Operations.Tests` on
   real PostgreSQL. It references `Vietstar.Database` only, as Catalog does: never Identity, Catalog, the contracts or
   the transport.
2. **Areas inside the module**, one folder and namespace each: `Branches`, `Menu`, `Inventory`, `Recipes`, `Sales`,
   `Payments`, `Shifts`, `Promotions`, `Reporting`. Each area has `Domain`, `Features/<UseCase>` and `Persistence`.
   An area is created in the increment that first needs it; no empty folders.
3. **Rule between areas.** Code outside an area never touches that area's `Features` or `Persistence` namespace. An
   area offers what others need as internal services and views in its root namespace (for example the stock ledger's
   "post movements"), called inside the caller's transaction. One exception: an EF Core mapping
   (`IEntityTypeConfiguration`) in `<B>.Persistence` may name a row type of `<A>.Persistence`, so that the schema
   declares the foreign key. `OperationsRulesTests` fails the build on any other reference from
   `Vietstar.Operations.<B>` to `Vietstar.Operations.<A>.Features` or `.Persistence`; it walks signatures, members,
   locals and IL operands, generic arguments included.
4. **Transaction boundaries.** One command is one transaction, as for every module (ADR 0008):
   - An effect that must be atomic with another (preparation and its consumption, a payment and its cash-ledger
     entry) is written by the same command through the owning area's service, never by an outbox consumer.
   - A state change that two staff may attempt at once locks the row it changes (`SELECT … FOR UPDATE`, or a
     conditional `UPDATE … WHERE status = …` that reports zero rows) and refuses the loser with `FAILED_PRECONDITION`
     or `CONFLICT`. Opening a shift locks the branch row first, so two openings are serialized.
   - Stock balances change only by an atomic `INSERT … ON CONFLICT … DO UPDATE SET quantity = quantity + …`, in
     ascending ingredient order so that two commands never wait on each other in opposite order. A movement and its
     balance change are in the same transaction (BR-POS-042).
   - Database constraints back each rule that must never break (one open shift per branch, one succeeded payment
     per order); a module-mapped violation is a `CONFLICT`, never an `INFRASTRUCTURE` error.
5. **Reporting reads, never writes.** Its queries read the other areas' tables in the read-only snapshot through the
   views those areas expose; it owns no tables until a measurement shows a need (PTD-11).
6. **Permissions.** The module's codes are added to Identity's central list, as Catalog's are, and repeated as
   constants in the module. An architecture test requires every `operations.*` constant to be in the central list.
7. **Business date.** One function converts the clock's UTC time to the calendar date of the branch. The MVP accepts
   one time zone, `Asia/Ho_Chi_Minh` (PBD-32), which has had a fixed offset of UTC+07:00 without daylight saving
   since 1975; the function applies that offset and does not depend on the time-zone data of the operating system,
   which the distroless image is not relied on to contain. A test compares it with PostgreSQL's
   `AT TIME ZONE 'Asia/Ho_Chi_Minh'` around midnight. The date is stored on the row when the business event happens;
   reports never recompute it. A second time zone is a new decision.
8. **Staff names.** When the module first needs an employee's name (shift documents in 06.6a, receipts in 06.7, the
   operational audit screen in 06.2), it asks a small directory port declared in `Vietstar.Application` and
   implemented by Identity, as `IAccessControl` is. The module stores user identifiers, never copies of names, except
   on documents that must stay as printed.
9. **No events between modules** are introduced by this epic. Catalog and the storefront are not touched (CBD-05).

## Consequences

- Effects that must be atomic stay in one transaction on the existing pipeline; nothing new controls transactions.
- The module will be large. The area rule and its test keep it from tangling; the file-size ratchet applies as
  everywhere.
- Adding the module touches the places listed under Context. That is part of increment 06.1 and goes through a
  reviewed pull request.

## Alternatives rejected

- **A module per area**: atomic effects become outbox hand-offs (against CBD-25 and INV-03 to 05).
- **Extending `Vietstar.Catalog`**: couples the sales menu to the storefront (against CBD-05).
- **One flat module without areas**: nothing would stop orders from writing stock rows directly.
- **The operating system's time-zone database**: not guaranteed in the distroless image, and the zone's offset is
  fixed.

## Final consistency review, 2026-12-18

Checked against `AGENTS.md`, ADRs 0002, 0003, 0007, 0008 and 0009, the fitness rules and the code:

| Requirement | Result |
| --- | --- |
| Cohesive modular-monolith module | One assembly with areas and an enforced area rule; no shared kernel types added |
| No unnecessary cross-module dependency | References `Vietstar.Database` only; the staff-name port is deferred to the increment that needs it |
| Transaction boundaries of stock and money | Point 4 added: same-command effects, row locks, atomic balance updates in a fixed order, constraint mapping |
| Time zone | Point 7 changed: fixed offset instead of the system time-zone data |
| Fitness rules | No baseline entry is needed; new files stay under the size thresholds |
| CI | No rule change: the module lives under paths already mapped |
