# ADR 0015 — Audit record detail

**Status** Proposed, 2026-12-18 (EPIC-POS-001, discovery W4; settles PTD-07 and DISC-09). Revised the same day for the owner's direction on reasons (structured reason codes, a bounded note only where operationally necessary). A proposal inside the epic folder until the owner accepts it; needed by increment 06.2. Amends one sentence of ADR 0002.

## Context

An audit record today holds who, what action, which resource and when (`src/Vietstar.Migrations/Legacy/20261212030000_command_idempotency_and_audit.sql:15-31`). The epic needs, for operational actions: the branch, the reason an employee gave, values before and after a change, and a record of refused refund attempts (CBD-23). ADR 0002 excludes request bodies, responses, credentials and raw SQL errors from audit records. A refused command leaves no record at all, because the pipeline rolls its transaction back (`CommandTransactionBehavior.cs:27-59`). Facts, options and the sizing estimate are in the [discovery paper](../discovery/w4-audit-extension.md).

## Decision

1. **One audit system.** `audit_records` gains five columns: `branch_id` (nullable), `outcome` (`succeeded` by default, or `denied`), `reason_code` (nullable text from a closed list), `note` (nullable text, at most 200 characters) and `detail` (nullable `jsonb`, at most 4 kB), and one partial index by branch and time. The migration is an expansion.
2. **`AuditLog` gains one method** that takes an entry with these fields. The existing two methods and their 30 call sites are unchanged.
3. **Detail is typed.** Each action that carries detail declares one sealed record whose properties are identifiers, whole-VND amounts, decimal quantities, integers, booleans, dates and enumerations. String properties are not allowed. An architecture test enforces it for every detail type, present and future.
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
