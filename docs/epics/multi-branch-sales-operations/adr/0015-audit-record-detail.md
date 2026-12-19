# ADR 0015 — Audit record detail

**Status** Accepted, 2026-12-19, with increment 06.2 after the consistency review below (EPIC-POS-001, discovery W4; settles PTD-07 and DISC-09). Proposed 2026-12-18 and revised the same day for the owner's direction on reasons (structured reason codes, a bounded note only where operationally necessary). Amends one sentence of ADR 0002.

## Context

An audit record today holds who, what action, which resource and when (`src/Vietstar.Migrations/Legacy/20261212030000_command_idempotency_and_audit.sql:15-31`). The epic needs, for operational actions: the branch, the reason an employee gave, values before and after a change, and a record of refused refund attempts (CBD-23). ADR 0002 excludes request bodies, responses, credentials and raw SQL errors from audit records. A refused command leaves no record at all, because the pipeline rolls its transaction back (`CommandTransactionBehavior.cs:27-59`). Facts, options and the sizing estimate are in the [discovery paper](../discovery/w4-audit-extension.md).

## Decision

1. **One audit system.** `audit_records` gains five columns: `branch_id` (nullable), `outcome` (`succeeded` by default, or `denied`), `reason_code` (nullable text from a closed list), `note` (nullable text, at most 200 characters) and `detail` (nullable `jsonb`, at most 4 kB), and one partial index by branch and time. The migration is an expansion.
2. **`AuditLog` gains one method** that takes an entry with these fields. The existing two methods and their 30 call sites are unchanged.
3. **Detail is typed.** Each action that carries detail declares one sealed record whose properties are identifiers, whole-VND amounts, decimal quantities, integers, booleans, dates, enumerations and bounded master-data labels (`AuditText`, at most 300 characters), each optionally as a before-and-after pair. String properties are not allowed. An architecture test enforces it for every detail type, present and future.
4. **Reasons are structured.** Where a rule demands a reason, the employee picks a reason code from a closed list per action (for example `customer_changed_mind`, `wrong_item`, `spillage`), validated by the command. A bounded note is accepted only for actions where the codes cannot cover the case (a manual stock adjustment, a cash removal, a refund with the code `other`), and is the only free text in the record. The screen warns that the note must not contain personal data or secrets; the server trims it and refuses more than 200 characters.
5. **Never stored**: request or response bodies, passwords, one-time codes, tokens, session identifiers, payment-provider payloads or credentials, bank account numbers, customer personal data, raw SQL errors.
6. **Denied attempts** A command may opt in to having its refusal recorded. When such a command is refused with `PERMISSION_DENIED` or `step_up_required` for an authenticated caller, the pipeline, after the rollback, writes one record with outcome `denied` in a transaction of its own. Refunds opt in first (06.6b).
7. **Reading** A query in the Operations module lists records of `operations.*` resources, filtered by branch, under a new permission `operations.audit.read` checked at the branch. Records without a branch are visible to Global holders. The identity audit screen is unchanged.

**ADR 0002, amended sentence** Audit records store identifiers, action and resource labels, a timestamp, and optionally the branch, the outcome, a structured reason code with a short note entered by the actor, and a typed detail of non-secret business values.
 Request bodies, responses, credentials, tokens, one-time codes, payment-provider payloads, customer personal data and raw SQL errors are excluded.

## Consequences

- Increment 06.1 writes today's record; the columns and the reading query arrive in 06.2; denial recording in 06.6b.
- Growth is estimated at about 2.2 million rows and 1 to 1.5 GB a year per branch at 500 orders a day. No partitioning or archive in the MVP; measured before 06.8.
- The pipeline gains a second, small responsibility (point 6), inside the namespace that is already allowed to control transactions.

## Alternatives rejected

- **A second audit table for operations**: a duplicate system (against CBD-25).
- **A free-form detail with a reviewed allow-list per action**: relies on review; one mistake stores a secret permanently.
- **Recording denials from each transport entry point**: easy to forget.
- **Details in outbox events**: events are for delivery, not an audit trail (ADR 0002).

## Open points

- Whether a second transaction can be started on the same `DatabaseSession` after a rollback was not tested; it is the first task of the denial recording in 06.6b.
- Whether denied cash and stock adjustments are recorded too is the owner's choice.

## Findings outside this decision

- Catalog and outbox audit records cannot be read through any screen: the only audit query returns `identity.*` resources (`ListAuditRecords.cs:90-97`).
- ADR 0008 lines 23-24 say the pipeline writes the audit record; each handler does.

## Consistency review, 2026-12-19

Checked against the epic's approved requirements, `AGENTS.md` and the code of increment 06.2.

| Requirement | Result |
| --- | --- |
| One audit system (CBD-25) | `audit_records` gains the columns by an expansion migration (`OperationsBranchAccess`); records the previous release wrote stay valid (outcome defaults to `succeeded`, the other columns are null) |
| Every command records its own audit in its transaction (`AGENTS.md`) | Unchanged: handlers call `AuditLog.AppendAsync(AuditEntry)`; `AuditRecordTests` still fails a handler without it; a rolled-back command leaves no record (AC-US-POS-068-02) |
| Values before and after (BR-POS-010, AC-US-POS-001-02, 068-03) | A branch's name and address are master-data labels, not codes, so the detail needs text. **Amendment**: `AuditText`, a value type holding at most 300 characters, is allowed in detail, for the names and addresses of company master data only. What staff type at the counter (order labels, line notes, receipt references, notes) never enters the detail; `OperationalAuditTests` scans the records for it |
| No secrets or unnecessary personal data (BR-POS-163, AC-US-POS-068-06) | Point 5 holds; the architecture rule refuses `string`, `object` and collections in detail; actor names are resolved at read time from the identity module, never stored in the record |
| Branch-scoped reading (AC-US-POS-005-05, 068-08) | `ListOperationalAudit` filters in SQL by the branches where the caller holds `operations.audit.read`; a branch filter outside them is `PERMISSION_DENIED`; company records without a branch are for Global readers |
| Correlation and actor | The existing `correlation_id` and `actor_id` columns, filled by the pipeline's request context as before |
| Refused attempts (point 6) | Not built in 06.2: the first command that opts in is the refund (06.6b). The `outcome` column and its check already accept `denied` |
