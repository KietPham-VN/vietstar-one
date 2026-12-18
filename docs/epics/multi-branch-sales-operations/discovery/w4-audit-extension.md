# W4 — Audit record extension (DISC-11, DISC-09)

**Status** Discovery result, 2026-12-18. Basis of [proposed ADR 0015](../adr/0015-audit-record-detail.md). Facts under "Verified in code" were read in this repository at commit `9f32987`; nothing was changed.

## 1. Verified in code

| # | Fact | Where |
| --- | --- | --- |
| 1 | `audit_records` has nine columns: id, request, correlation and causation identifiers, nullable actor, action, resource type, resource identifier, time. No branch, reason, outcome or detail | `src/Vietstar.Migrations/Legacy/20261212030000_command_idempotency_and_audit.sql:15-31` |
| 2 | `AuditLog` has two methods, both `AppendAsync(action, resourceType, resourceId[, actorId])`, and inserts in the command's transaction | `src/Vietstar.Database/Pipeline/AuditLog.cs:17-40` |
| 3 | 30 calls in 27 command handlers (Identity 22, Catalog 8); the outbox operator commands insert with their own SQL | `src/Vietstar.Outbox/OutboxOperations.cs:228-242` |
| 4 | An architecture test requires every command handler to call `AuditLog` (one exemption) | `tests/Vietstar.Architecture.Tests/AuditRecordTests.cs` |
| 5 | Audit records are read by one query in Identity, which requires `identity.audit.read` at Global scope and returns only rows whose resource type starts with `identity.` | `src/Vietstar.Identity/Features/ListAuditRecords/ListAuditRecords.cs:78-97` |
| 6 | A refused command leaves no audit record: the authorizer runs inside the transaction, any exception rolls everything back, and only a debug log line is written | `src/Vietstar.Database/Pipeline/CommandTransactionBehavior.cs:27-59` |
| 7 | The one failure that is recorded today, a sign-in by a disabled account, is recorded because its command returns a refusal as a result instead of throwing, so the transaction commits | `src/Vietstar.Identity/Features/CompleteOidcLogin/CompleteOidcLogin.cs:88-92` |
| 8 | A second existing pattern: a separate command sent by the host after a refusal, to get a committed record | `src/Vietstar.Identity/Features/EndRefusedSession/EndRefusedSession.cs:17-45` |
| 9 | Transaction control is allowed only in the outbox, the migrator, `DatabaseSession` and the namespace `Vietstar.Database.Pipeline` | `tests/Vietstar.Architecture.Tests/TransactionOwnershipTests.cs:17-22` |
| 10 | The content rule today: "They store identifiers, action and resource labels, and a timestamp. Request bodies, responses, credentials, and raw SQL errors are excluded." | `docs/adr/0002-postgresql-application-foundation.md:72` |

**Two findings outside this epic, reported and not acted on**

- Catalog and outbox audit records are written but cannot be read through any screen or API (fact 5).
- `docs/adr/0008-mediator-command-pipeline.md:23-24` says the pipeline writes the audit record; the code and the architecture test say each handler does.

## 2. Proposed extension

### 2.1 Columns

| Column | Type | Content |
| --- | --- | --- |
| `branch_id` | `uuid`, nullable | The branch the action belongs to; null for company-wide and existing records |
| `outcome` | `text`, not null, default `succeeded` | `succeeded` or `denied` |
| `reason` | `text`, nullable, at most 500 characters | What the employee typed or chose when a rule demands a reason (cancellation, refund, adjustment, discrepancy) |
| `detail` | `jsonb`, nullable, at most 4 kB | Values before and after, from a typed record per action (2.2) |

One partial index `(branch_id, occurred_at DESC, id DESC) WHERE branch_id IS NOT NULL`.

The migration is an **expansion**: every column is nullable or has a constant default, so the release before it keeps working, existing rows stay valid, and the outbox's own insert (fact 3) needs no change. The table is empty of operational data until go-live.

### 2.2 What `detail` may contain

The risk is that a handler writes a secret or personal data into a free-form field. The proposal prevents it by construction instead of by review:

- Each action that carries detail declares one sealed record type. Its properties may only be identifiers, whole-VND amounts, decimal quantities, integers, booleans, dates and times, and enumerations. **No string properties.**
- A new architecture test enforces this for every detail type, so an action added later follows the rule or fails the build.
- The only free text in an audit record is `reason`, which is typed by an employee on purpose and shown to audit readers.
- Never stored: request or response bodies, passwords, one-time codes, tokens, session identifiers, payment-provider payloads or credentials, bank account numbers, customer personal data, raw SQL errors. A name that changes is recorded as "name changed", not with its values.

### 2.3 Detail per action for increments 06.1 and 06.2

06.1 writes the existing record only (action, resource, actor, time). The columns arrive in 06.2; the actions of the first slice then carry:

| Action | Branch | Detail |
| --- | --- | --- |
| `operations.branch.created`, `.updated`, `.deactivated` | the branch | status before and after; which settings changed (flags) |
| `operations.menu.item_listed`, `.price_changed` | the branch, or none for the company default | item and variant identifiers; price before and after |
| `operations.recipe.published` | none | variant identifier; version number |
| `operations.stock.received` | the branch | ingredient identifier; quantity; unit cost |
| `operations.shift.opened` | the branch | counted opening cash |
| `operations.order.created` | the branch | order number; service mode |
| `operations.order.line_added` | the branch | line and variant identifiers; quantity; unit price |
| `operations.payment.cash_taken` | the branch | payment identifier; amount; cash received; change |
| `operations.order.line_preparation_started`, `.line_prepared`, `.line_served` | the branch | line identifier; number of stock movements written |

Later increments add their actions to this table in the ADR's appendix when they are built; cancellation, refund, adjustment, count, cash movement and shift closing always carry `reason` where a rule demands one.

### 2.4 Denied attempts (DISC-09)

Three ways to obtain a committed record of a refusal were compared:

| Option | How | Assessment |
| --- | --- | --- |
| A. The command returns the refusal as a result (fact 7) | The handler decides | Cannot cover a refusal by the authorizer, which throws before the handler runs |
| B. The transport sends a second command after a refusal (fact 8) | Each entry point must remember to do it | Easy to forget; three hosts |
| C. The pipeline records it | A command opts in with a marker; when it is refused with `PERMISSION_DENIED` or `step_up_required` for an authenticated caller, the behavior, after the rollback, writes one audit record with outcome `denied` in a transaction of its own | One place; allowed by the ownership rule (fact 9); cannot be forgotten by a caller |

**Recommendation: C, for commands that opt in.** The first to opt in are refunds (06.6b); cash adjustments and stock adjustments can follow. Unauthenticated callers and validation failures are not recorded. If writing the denial fails, the original refusal is still returned and the failure is logged.

Open point for 06.6b: whether `DatabaseSession` can begin a second transaction after a rollback within one request was not tested.

### 2.5 Reading

- A new query in the Operations module lists records whose resource type starts with `operations.`, filtered by branch, time, action, actor and resource, with the keyset cursor already used for audit lists.
- New permission `operations.audit.read`, checked at the branch scope; records without a branch are visible to Global holders only. Both modules read the same foundation table; neither references the other.
- The existing identity audit screen and its permission are unchanged.

### 2.6 Growth (estimate)

Assumptions (OQ-04, not confirmed): 500 orders a day per branch; about 12 audited commands per order (create, three lines, payment, three state changes per line group, and shift and stock actions spread over the day).

| | Per branch |
| --- | --- |
| Rows per day | about 6,000 |
| Rows per year | about 2.2 million |
| Size per row with four indexes | 0.4 to 0.7 kB (estimate, not measured) |
| Size per year | about 1 to 1.5 GB |

This needs no partitioning or archive in the MVP. It is measured with the synthetic year of DISC-08 before 06.8, and retention stays the owner's question (OQ-14). To keep rows small, routine actions carry no detail beyond the few values of 2.3.

## 3. Amendment to ADR 0002

The sentence of fact 10 would read: audit records store identifiers, action and resource labels, a timestamp, and optionally the branch, the outcome, a reason entered by the actor and a typed detail of non-secret business values; request bodies, responses, credentials, tokens, one-time codes, payment-provider payloads, customer personal data and raw SQL errors are excluded.

## 4. For the owner

- Confirm that an employee's typed reason may be stored and shown in the audit trail (it is the only free text).
- Confirm that denied refund attempts are recorded, and whether denied cash and stock adjustments should be too.

## 5. Not verified

- Row size and growth are estimates.
- The second transaction after a rollback (2.4).
- No code was written.
