# ADR 0015 — Website leads: a public write, consent and retention

**Status** Proposed, 2026-12-20. Built on branch `claude/verify-zalo-number-web-d7ee51`; the owner approved the plan
(revision 2) on 2026-12-20. The business decisions listed at the end are still open and use the defaults below.

## Context

Visitors could read the website but not ask to be called back: the site showed only the shop's own numbers. A few
dozen visitors a day leave a number, and staff want to know whether each number has a Zalo account before they call.

- Zalo offers no public API that answers "does this number have an account", and automating a staff member's
  personal Zalo account breaks Zalo's terms. Staff therefore check by hand: the staff page opens `zalo.me/<number>` in a
  new tab, and the staff member records what they saw.
- This is the first command an anonymous caller can send. Until now the repository had no rate limit or anti-spam
  measure, and the command pipeline refuses idempotency keys without a principal
  (`CommandTransactionBehavior`).
- The numbers are personal data under Law 91/2025/QH15 on personal data protection and Decree 356/2025/NĐ-CP. Six
  months is the business's retention policy, not a period the law prescribes.

## Decision

1. **Data.** `catalog_leads` holds the name, the number as digits (a Vietnamese number in its national form,
   `PhoneNumbers.Digits`), the note, the page the form was on, the consent version and time, the expiry, the Zalo
   status (`unchecked`, `found`, `not_found`) and whether and when someone contacted the visitor, with who did it.
   `catalog_lead_consents` keeps every consent wording ever shown, by version. A wording is added only by a migration
   (the first, `2026-12-v1`, by `CatalogLeads`) and never edited, so each lead points to the exact text its visitor
   accepted.
2. **Use cases** (Mediator, one authorizer each): `GetLeadConsent` and `SubmitLead` are anonymous; `ListLeads` needs
   `catalog.leads.read`, `UpdateLead` `catalog.leads.manage` and `EraseLead` `catalog.leads.delete`, a separate
   permission so that deleting a visitor's data is not part of everyday work. `ExpireLeads` is for the catalog's
   maintenance principal only. A lead past `expires_at` is treated as gone by every staff request (not listed;
   update and erase answer NOT_FOUND), before the worker deletes it.
3. **Order of checks for `SubmitLead`.**
   1. Transport: the method's body limit is 8 KiB (other methods 256 KiB), refused before it is read; a declared
      gRPC frame over 8 KiB is refused with RESOURCE_EXHAUSTED. Then a per-address limit (5 per 10 minutes by
      default) refuses with RESOURCE_EXHAUSTED before the module is reached. IPv6 addresses share one limit per /64.
   2. Validation of the fields; consent must be true.
   3. In the handler, inside the command's transaction: a filled honeypot field (`website`, hidden from people and
      screen readers) ends the request with the normal success answer and stores nothing. Then a transaction-level
      advisory lock serializes submissions; the hourly quota (100 by default) is checked **before** anything that
      depends on the number, so a full quota refuses a known and a new number alike; then the consent version must be
      the one in effect (FAILED_PRECONDITION otherwise, and the form shows the new wording); then a resubmission (same
      number, same name and note apart from spacing and case, within 10 minutes) succeeds without a new row. A
      different note from the same number is a new lead.
   4. Every accepted outcome (stored, resubmitted, trapped) gets the same empty answer.
4. **Retention.** `expires_at` is set when the lead is stored (`VIETSTAR_LEADS_RETENTION_DAYS`, 180 days by default,
   so that the consent's "at most six months" holds whatever the month: six calendar months are at least 181 days);
   a changed setting applies to new leads only. The worker's housekeeping (the existing `CleanupService` and
   `IHousekeepingTask`, no scheduler library) deletes expired leads in batches of 500, oldest expiry first, with
   `FOR UPDATE SKIP LOCKED`, so several workers neither wait for nor delete the same rows. A pass drains every full
   batch, so the first pass after start-up (or after a restore) catches up; shutdown is checked between batches,
   never inside one. The worker composes the catalog's maintenance commands without the media store.
5. **Privacy.** Audit records of leads hold the action, `catalog.lead`, the lead's id and the actor; erasure adds a
   reason code (`customer_request`, `consent_withdrawn`, `spam`, `mistake`) and never free text. No log line holds a
   name, number or note, and no outbox event is written for leads. Consent withdrawal and erasure requests are
   handled by staff (`EraseLead`): the website offers no self-service erasure, since it cannot prove who owns a number.
6. **Settings** (environment, with defaults in code): `VIETSTAR_LEADS_RETENTION_DAYS` (180, 1–3650),
   `VIETSTAR_LEADS_HOURLY_QUOTA` (100, 1–100000), `VIETSTAR_LEADS_DEDUP_MINUTES` (10, 0–1440),
   `VIETSTAR_LEADS_IP_LIMIT` (5, 1–1000) and `VIETSTAR_LEADS_IP_WINDOW_MINUTES` (10, 1–1440). The first wording names
   six months: changing the retention needs a new consent version (a migration) that says so.

## Consequences

- The per-address counters live in each server process. During a blue-green switch two servers run, and an address
  may send up to twice the limit; the hourly quota and the resubmission check are in PostgreSQL and hold across
  instances.
- The hourly quota counts stored leads. A resubmission stores nothing, so it takes no slot: when exactly one slot is
  left, a caller who already knows the name, number and note of a request sent in the last 10 minutes can tell from
  the next refusal whether it was sent. This is accepted at this volume; closing it needs a counter of accepted
  requests (a table and its clean-up), not only of stored leads.
- The global advisory lock runs submissions one at a time. At a few dozen a day this costs nothing; at much higher
  volume, replace it with a lock per number and an hourly counter row updated with `INSERT … ON CONFLICT`.
- Expiry writes no audit record (an exemption in `AuditRecordTests`): it deletes only what the retention policy already
  hides. `CleanupService` logs how many leads each pass deleted; there is no metrics pipeline yet.
- The worker now references the catalog module, so its image also carries the catalog's S3 and image packages,
  although the worker never registers or calls them.
- Backups keep deleted leads until the backup itself expires (about three months, see
  [Backup and recovery](../infrastructure/backup-and-recovery.md#website-leads-in-backups)), and a restore brings back
  leads erased after the backup was taken.

## Open business decisions

1. The final consent wording, and whether it links to a privacy policy page.
2. How quickly an erasure or withdrawal request is handled, and who in the shop receives it.
3. The thresholds: 100 leads an hour, 5 per address every 10 minutes, a 10-minute resubmission window.
4. Whether erasures are re-applied after a restore by a task or by the manual step documented now.
5. Whether keeping erased leads in backups for up to three months is acceptable, or the backup schedule is shortened.
6. Who may erase: the Administrator role only (as now, through the permission synchronization), or another role.
