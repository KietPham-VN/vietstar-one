# Database migrations

Place SQLx migrations for the shared local PostgreSQL database here. Run
`task db:migrate:info` to inspect the current version and `task db:migrate`
to apply pending migrations.

Phase 03 introduces separate tables for successful command receipts, audit,
the transactional outbox, and consumer inbox. Business tables remain owned
by their modules. Command receipts expire according to the command's
retention policy. Cleanup removes expired receipts in bounded batches.
Audit records have no automatic deletion policy.
