# Persistence: EF Core first, raw SQL when necessary

Owner decision D5 (B7 of the post-migration simplification plan). Handlers reach PostgreSQL only through the scoped
`DatabaseSession`, inside the transaction the pipeline owns:

- **EF Core first.** Use the module context from `session.Db<TContext>()` (`IdentityDbContext`, `CatalogDbContext`):
  LINQ projections for reads, `ExecuteUpdateAsync`/`ExecuteDeleteAsync` for set-based writes, `Add` and
  `SaveChangesAsync` for inserts that take the application clock.
- **Raw SQL when necessary.** `session.Sql(...)` (or a data-source command outside the pipeline) only for the classes
  3–5 below, or where EF would change the behaviour. Every statement that stays SQL is listed in the table below; a new
  one adds a row with its class and reason.
- **Statements that always run together travel together.** `session.Batch([...])` sends several such statements in
  one round trip on the request's transaction. PostgreSQL still runs them in order, each as its own statement with
  its own snapshot and locks, and each is held to the same guard as `session.Sql`. It is used for the authorization
  statements of a request (the principal, then the grants); nothing else builds a batch, which
  `TransactionOwnershipTests.Batches_are_made_by_the_session` enforces.

## Rules that do not change

- Only the command pipeline, the outbox engine and the migrator begin, commit or roll back
  (`tests/Vietstar.Architecture.Tests`). EF contexts are enlisted in the session's transaction and refuse transaction
  control (`ModuleDbContexts.cs`).
- Optimistic concurrency stays an explicit row lock plus a version check (`SELECT … FOR UPDATE`, then
  `CONCURRENCY_CONFLICT` on a mismatch), followed by the EF write that advances `version`. The `IsConcurrencyToken`
  mappings are not used at run time: a `DbUpdateConcurrencyException` is not mapped to `CONCURRENCY_CONFLICT`, and an
  optimistic check would replace the lock that the multi-row invariants (an administrator remains) rely on.
- Clocks: the Identity tables are stamped with the database clock, `clock_timestamp()`. LINQ uses
  `PostgresFunctions.ClockTimestamp()` (mapped in `IdentityDbContext` only, so the schema model is unchanged), never
  `DateTimeOffset.UtcNow`, which EF translates to `now()`, the transaction start. Catalog rows take the application
  clock (`IClock`). Inserts that need the database clock stay SQL: the columns have no default.
- Ordering and collation: byte order is explicit (`EF.Functions.Collate(x, "C")` or `COLLATE "C"`); keyset cursors,
  receipt fingerprints and event payloads keep their byte format.
- Unique violations are mapped by constraint name (`Rules.ConflictOnUniqueAsync`, `ProductStore.IsSlugConflict`);
  `DatabaseErrors.Postgres` unwraps EF exceptions, so EF and SQL writes map the same way.

## Model gaps found

- `identity_roles.system_key` is nullable in the database (NULL for custom roles) but the EF model maps it as a
  required alternate key. EF would fold `system_key IS NULL` to a constant, so the role views stay SQL. Fixing the
  mapping changes the model snapshot and needs a migration (not done in B7).
- CHECK constraints, generated columns, expression and trigram indexes exist only in the baseline SQL
  (`IdentityConfigurations.cs`, `CatalogConfigurations.cs`).

## Classes

1. Ordinary CRUD suitable for EF Core.
2. Read-only projection suitable for LINQ.
3. PostgreSQL-specific: advisory locks, explicit row locks, `SKIP LOCKED`, `ON CONFLICT`, `unnest`, window functions,
   trigram/unaccent search, row-value keysets, database-clock semantics.
4. Transaction-critical atomic SQL: outbox leasing, receipts, PBAC grant locks, single conditional revocations.
5. Measured performance-critical SQL (`docs/plans/phase-05.6-benchmarks.md`).
6. Obsolete or duplicated.

Counted per call site (a loop over several statements counts once) in `src/`, excluding EF migrations:

| Class | 1 | 2 | 3 | 4 | 5 | 6 | Total |
|---|---|---|---|---|---|---|---|
| Before B7 (`e740039`) | 23 | 22 | 38 | 38 | 2 | 11 | 134 |
| After B7 | 8 | 11 | 38 | 38 | 2 | 7 | 104 |
| After B5 | 7 | 11 | 38 | 37 | 2 | 0 | 95 |

The class 1 and 2 statements that stay are outside the pipeline (no `Db<T>()` there by design), in files another
change owns (PR #26), or single statements EF would split in two (`RETURNING`). B5 (retiring the Rust compatibility
layer) removed the seven class 6 statements, the SQLx adoption script and moved the re-enable update to EF Core (see
the last section).

## Statements that stay SQL

| File | Line | Statement | Class | Why it stays SQL |
|---|---|---|---|---|
| `Vietstar.Database/DatabaseSession.cs` | 100 | Query snapshot `SET TRANSACTION READ ONLY` | 4 | transaction setup by the session itself |
| `Vietstar.Database/Pipeline/AuditLog.cs` | 24, 55 | Insert the audit row; the second adds branch, reason, note and typed detail (ADR 0015) | 1 | runs in every command; `SaveChanges` would add change tracking and a savepoint round trip |
| `Vietstar.Database/Pipeline/OutboxWriter.cs` | 16 | Insert the recorded events | 4 | outbox rows commit with the change; payload bytes are a contract |
| `Vietstar.Database/Pipeline/Receipts.cs` | 75 | Load a receipt | 4 | idempotency receipt; file changes in PR #26 (B6) |
| `Vietstar.Database/Pipeline/Receipts.cs` | 105 | Store a receipt (`ON CONFLICT … DO UPDATE`) | 4 | idempotency receipt; file changes in PR #26 (B6) |
| `Vietstar.Database/Pipeline/Receipts.cs` | 143 | Delete expired receipts | 3 | `FOR UPDATE SKIP LOCKED` batch; file changes in PR #26 (B6) |
| `Vietstar.Database/Pipeline/Receipts.cs` | 155 | Lock one receipt key | 4 | `pg_advisory_xact_lock` serializes replays; file changes in PR #26 (B6) |
| `Vietstar.Outbox/OutboxStore.cs` | 25 | Pick due events | 4 | outbox leasing |
| `Vietstar.Outbox/OutboxStore.cs` | 58 | Resolve events against the consumer registry | 4 | outbox leasing |
| `Vietstar.Outbox/OutboxStore.cs` | 103 | Claim a lease (`SKIP LOCKED`, `RETURNING`) | 4 | outbox leasing |
| `Vietstar.Outbox/OutboxStore.cs` | 166 | Delivery time-outs (`set_config`) | 3 | session settings |
| `Vietstar.Outbox/OutboxStore.cs` | 177 | `RESET ALL`, `pg_advisory_unlock_all()` | 3 | connection hygiene |
| `Vietstar.Outbox/OutboxStore.cs` | 188 | Inbox receipt | 4 | conditional on the lease (fence) |
| `Vietstar.Outbox/OutboxStore.cs` | 203 | Transaction-id fence | 4 | `pg_current_xact_id_if_assigned()` |
| `Vietstar.Outbox/OutboxStore.cs` | 191 | Is the lease still held? | 4 | lease fence |
| `Vietstar.Outbox/OutboxStore.cs` | 226 | Finish an event | 4 | conditional on the lease |
| `Vietstar.Outbox/OutboxOperations.cs` | 32 | Outbox statistics | 2 | outside the pipeline: `Db<T>()` exists only inside a pipeline transaction |
| `Vietstar.Outbox/OutboxOperations.cs` | 51 | List dead events | 2 | outside the pipeline: `Db<T>()` exists only inside a pipeline transaction |
| `Vietstar.Outbox/OutboxOperations.cs` | 92 | Create the consumer registry | 3 | `ON CONFLICT DO NOTHING` |
| `Vietstar.Outbox/OutboxOperations.cs` | 102 | Compare the registry | 4 | registry generation check |
| `Vietstar.Outbox/OutboxOperations.cs` | 121 | Bump the registry generation | 3 | atomic upsert |
| `Vietstar.Outbox/OutboxOperations.cs` | 145 | Replay or dead-letter events | 4 | one atomic statement |
| `Vietstar.Outbox/OutboxOperations.cs` | 186 | Receipt clean-up (worker) | 3 | `SKIP LOCKED` batch |
| `Vietstar.Outbox/OutboxOperations.cs` | 213 | Operator replay or dead-letter | 4 | same transaction as its audit row |
| `Vietstar.Outbox/OutboxOperations.cs` | 232 | Operator audit row | 4 | same transaction as the operator change |
| `Vietstar.Outbox/Consumers.cs` | 107 | Consumer SQL in a delivery transaction | 4 | under the lease fence, outside the pipeline |
| `Vietstar.Migrations/SchemaMigrator.cs` | 93 | Migrator statement helper | 3 | advisory locks, DDL |
| `Vietstar.Migrations/SchemaMigrator.cs` | 99 | Migrator scalar helper | 3 | catalog checks |
| `Vietstar.Server/ServerApplication.cs` | 86 | Readiness probe | 3 | connection probe, no table |
| `Vietstar.Server/Identity/OidcSessionRefresher.cs` | 75 | Claim a token refresh | 4 | atomic conditional claim; file changes in PR #26 (B6) |
| `Vietstar.Server/Identity/OidcSessionRefresher.cs` | 91 | Session and token state | 2 | outside the pipeline: `Db<T>()` exists only inside a pipeline transaction; file changes in PR #26 (B6) |
| `Vietstar.Server/Identity/OidcSessionRefresher.cs` | 130 | Store refreshed tokens | 4 | conditional on the claim; file changes in PR #26 (B6) |
| `Vietstar.Server/Identity/OidcSessionRefresher.cs` | 187 | Revoke the session | 4 | single conditional UPDATE; file changes in PR #26 (B6) |
| `Vietstar.Server/Identity/OidcSessionRefresher.cs` | 197 | Back off the refresh claim | 1 | outside the pipeline: `Db<T>()` exists only inside a pipeline transaction; file changes in PR #26 (B6) |
| `Vietstar.Catalog/Media/MediaSweep.cs` | 56 | Try the sweep lock | 3 | session advisory lock |
| `Vietstar.Catalog/Media/MediaSweep.cs` | 72 | Release the sweep lock | 3 | session advisory lock |
| `Vietstar.Catalog/Media/MediaSweep.cs` | 89 | Expire upload intents | 1 | outside the pipeline: `Db<T>()` exists only inside a pipeline transaction; file changes in PR #26 (B6) |
| `Vietstar.Catalog/Media/MediaSweep.cs` | 95 | Any image recorded? | 2 | outside the pipeline: `Db<T>()` exists only inside a pipeline transaction; file changes in PR #26 (B6) |
| `Vietstar.Catalog/Media/MediaSweep.cs` | 146 | Which stored objects are known | 2 | outside the pipeline: `Db<T>()` exists only inside a pipeline transaction; file changes in PR #26 (B6) |
| `Vietstar.Catalog/Media/ProductImages.cs` | 171 | Record an upload intent | 4 | commits on its own before any object is written |
| `Vietstar.Catalog/Media/ProductImages.cs` | 186 | Was the image recorded? | 2 | outside the pipeline: `Db<T>()` exists only inside a pipeline transaction |
| `Vietstar.Catalog/Media/ProductImages.cs` | 193 | Forget an intent | 4 | runs after the command rolled back |
| `Vietstar.Catalog/Persistence/ProductStore.cs` | 31 | Lock a product, check its version | 3 | explicit row lock |
| `Vietstar.Catalog/Persistence/ProductStore.cs` | 76 | Advance the product version (`RETURNING`) | 1 | one statement returns the new version; `ExecuteUpdate` cannot |
| `Vietstar.Catalog/Persistence/ProductListing.cs` | 120 | Product list and search | 3 | trigram/unaccent search (`catalog_search_normalize`, `LIKE ALL`), row-value keyset |
| `Vietstar.Catalog/Features/DeleteProductImage/DeleteProductImage.cs` | 50 | Delete an image (`RETURNING` keys) | 1 | one statement; EF needs a read and a delete |
| `Vietstar.Catalog/Features/DeleteProductImage/DeleteProductImage.cs` | 65 | Renumber positions | 3 | window function in `UPDATE … FROM` |
| `Vietstar.Catalog/Features/ReorderProductImages/ReorderProductImages.cs` | 57 | Reorder images | 3 | `unnest … WITH ORDINALITY`, deferrable key |
| `Vietstar.Catalog/Features/UpdateSiteContact/UpdateSiteContact.cs` | 45 | Save site contact | 3 | atomic upsert with a version predicate |
| `Vietstar.Catalog/Features/PublicRevision/GetPublicRevision.cs` | 26 | Public catalog revision | 5 | read for every public page; one round trip (`docs/plans/phase-05.6-benchmarks.md`, "After the performance work") |
| `Vietstar.Identity/Access/IdentityAccess.cs` | 68 | Verify principal and session | 4 | PBAC (`FOR SHARE OF`); measured hot path (phase 05.6) |
| `Vietstar.Identity/Access/IdentityAccess.cs` | 122 | Scopes of one permission (role, direct) | 4 | PBAC (`FOR SHARE OF`) |
| `Vietstar.Identity/Access/IdentityAccess.cs` | 156 | Lock assignments, role permissions, grants | 4 | PBAC grant locks (`FOR SHARE`) |
| `Vietstar.Identity/Access/IdentityAccess.cs` | 162 | Effective grants (`UNION ALL`) | 4 | PBAC recomputation, `statement_timestamp()` |
| `Vietstar.Identity/Access/IdentityAccess.cs` | 255 | Lock the roles of a user | 4 | PBAC grant locks |
| `Vietstar.Identity/Access/IdentityAccess.cs` | 272 | Lock the target account | 4 | PBAC lock order (dominance) |
| `Vietstar.Identity/Access/IdentityAccess.cs` | 312 | Lock the administrator role | 4 | "an administrator remains" |
| `Vietstar.Identity/Access/IdentityAccess.cs` | 321 | Share the administrator role lock | 4 | lock order |
| `Vietstar.Identity/Features/AssignRole/AssignRole.cs` | 42 | Is the role a system role? | 4 | PBAC lock in the authorizer |
| `Vietstar.Identity/Features/AssignRole/AssignRole.cs` | 76 | Insert an assignment | 3 | `clock_timestamp()` on insert: `SaveChanges` would send the application clock, and the column has no default |
| `Vietstar.Identity/Features/BootstrapAdministrator/BootstrapAdministrator.cs` | 54 | Bootstrap lock | 3 | `pg_advisory_xact_lock` |
| `Vietstar.Identity/Features/BootstrapAdministrator/BootstrapAdministrator.cs` | 68 | Insert the first administrator | 3 | `clock_timestamp()` on insert: `SaveChanges` would send the application clock, and the column has no default |
| `Vietstar.Identity/Features/BootstrapAdministrator/BootstrapAdministrator.cs` | 86 | Assign the administrator role | 3 | `ON CONFLICT DO NOTHING`; `clock_timestamp()` on insert: `SaveChanges` would send the application clock, and the column has no default |
| `Vietstar.Identity/Features/CleanupSessions/CleanupSessions.cs` | 35 | Delete ended sessions | 1 | `COALESCE`/`LEAST`/interval predicate with a batch `LIMIT`; LINQ reads worse |
| `Vietstar.Identity/Features/CleanupSessions/CleanupSessions.cs` | 41 | Delete expired logout tokens | 1 | kept with the other batched deletes of this command |
| `Vietstar.Identity/Features/CompleteOidcLogin/CompleteOidcLogin.cs` | 77 | Find and lock the linked account | 3 | explicit row locks (`FOR UPDATE OF`) |
| `Vietstar.Identity/Features/CompleteOidcLogin/CompleteOidcLogin.cs` | 100 | Bind the provider session | 3 | `clock_timestamp()` on insert: `SaveChanges` would send the application clock, and the column has no default |
| `Vietstar.Identity/Features/CreatePermissionGrant/CreatePermissionGrant.cs` | 58 | Insert a grant | 3 | `clock_timestamp()` on insert: `SaveChanges` would send the application clock, and the column has no default |
| `Vietstar.Identity/Features/CreateRole/CreateRole.cs` | 67 | Insert a role | 3 | `clock_timestamp()` on insert: `SaveChanges` would send the application clock, and the column has no default |
| `Vietstar.Identity/Features/CreateRole/CreateRole.cs` | 90 | Add missing role permissions | 3 | `unnest` + `ON CONFLICT DO NOTHING` |
| `Vietstar.Identity/Features/CreateUser/CreateUser.cs` | 60 | Insert an account | 3 | `clock_timestamp()` on insert: `SaveChanges` would send the application clock, and the column has no default |
| `Vietstar.Identity/Features/EndProviderSession/EndProviderSession.cs` | 48 | Remember a logout token | 4 | replay detection by the `ON CONFLICT DO NOTHING` row count |
| `Vietstar.Identity/Features/EndProviderSession/EndProviderSession.cs` | 71 | Revoke matching sessions (`UPDATE … FROM … RETURNING`) | 4 | single conditional revocation |
| `Vietstar.Identity/Features/ListAuditRecords/ListAuditRecords.cs` | 92 | Audit list | 3 | row-value keyset; RFC 3339 cursor |
| `Vietstar.Identity/Features/ListUsers/ListUsers.cs` | 87 | User list | 3 | row-value keyset over `"C"` collation, `lower()` search |
| `Vietstar.Identity/Features/RecoverAdministrator/RecoverAdministrator.cs` | 46 | Find and lock the account | 3 | explicit row lock |
| `Vietstar.Identity/Features/Shared.cs` | 60 | Lock an account, check its version | 3 | explicit row lock; one helper replacing the copies in `UpdateUser` and `SetUserEnabled` |
| `Vietstar.Identity/Features/SyncPermissionCatalog/SyncPermissionCatalog.cs` | 43 | Catalog sync lock | 3 | `pg_advisory_xact_lock` |
| `Vietstar.Identity/Features/SyncPermissionCatalog/SyncPermissionCatalog.cs` | 48 | Lock returning codes | 3 | explicit row locks |
| `Vietstar.Identity/Features/SyncPermissionCatalog/SyncPermissionCatalog.cs` | 61 | Revoke grants of returning codes | 3 | one `clock_timestamp()` inside `GREATEST` |
| `Vietstar.Identity/Features/SyncPermissionCatalog/SyncPermissionCatalog.cs` | 65 | Drop role permissions, bump role versions | 4 | one statement (`DELETE … RETURNING` CTE) |
| `Vietstar.Identity/Features/SyncPermissionCatalog/SyncPermissionCatalog.cs` | 73 | Upsert the permission catalog | 3 | `unnest` + `ON CONFLICT … DO UPDATE … WHERE` |
| `Vietstar.Identity/Features/SyncPermissionCatalog/SyncPermissionCatalog.cs` | 96 | Ensure the administrator role | 3 | `ON CONFLICT DO NOTHING` |
| `Vietstar.Identity/Features/UpdateRole/UpdateRole.cs` | 90 | Lock a role, check its version | 3 | explicit row lock |
| `Vietstar.Identity/Keycloak/KeycloakProvisioner.cs` | 47 | Load account and link | 2 | outside the pipeline: `Db<T>()` exists only inside a pipeline transaction (also run in outbox delivery) |
| `Vietstar.Identity/Keycloak/KeycloakProvisioner.cs` | 56 | Store the link | 3 | `ON CONFLICT DO NOTHING` on either key |
| `Vietstar.Identity/Keycloak/KeycloakProvisioner.cs` | 63 | Verify the link | 4 | separate statement must see a concurrent link |
| `Vietstar.Identity/Maintenance/IdentityMaintenance.cs` | 31 | Count active administrators (CLI) | 2 | outside the pipeline: `Db<T>()` exists only inside a pipeline transaction |
| `Vietstar.Identity/Maintenance/IdentityMaintenance.cs` | 85 | Reconciliation page | 2 | outside the pipeline: `Db<T>()` exists only inside a pipeline transaction |
| `Vietstar.Identity/Sessions/SessionAuthenticator.cs` | 70 | Authenticate and touch a session (CTE) | 5 | every session-checked call; measured (phase 05.6, GetCurrentUser) |
| `Vietstar.Identity/Sessions/SessionAuthenticator.cs` | 109 | Find the session for sign-out | 2 | outside the pipeline: `Db<T>()` exists only inside a pipeline transaction |
| `Vietstar.Identity/Sessions/SessionStore.cs` | 32 | Create a session | 3 | database-clock deadlines (interval arithmetic), `RETURNING` |
| `Vietstar.Identity/Sessions/SessionStore.cs` | 47 | Revoke one session | 4 | single conditional revocation (CTE) |
| `Vietstar.Identity/Sessions/SessionStore.cs` | 66 | Revoke all sessions of a user | 4 | single conditional revocation |
| `Vietstar.Identity/Views/IdentityViews.cs` | 80 | Role views (`array_agg` of codes) | 2 | model mismatch: `system_key` is mapped as a required alternate key but is nullable, so EF would fold `system_key IS NULL` |

## Moved to EF Core in B7

| File (at `e740039`) | Line | Statement | Class | Now |
|---|---|---|---|---|
| `Vietstar.Catalog/Features/AddProductImage/AddProductImage.cs` | 83 | Insert an image (position = max + 1) | 1 | `Add` + `SaveChanges`; position read under the product lock |
| `Vietstar.Catalog/Features/Sitemap/SitemapQueries.cs` | 43 | Published count and categories | 2 | two LINQ reads in the query snapshot |
| `Vietstar.Identity/Access/IdentityAccess.cs` | 237 | Does the user exist? | 2 | `AnyAsync` |
| `Vietstar.Identity/Access/IdentityAccess.cs` | 327 | Count active administrators | 2 | `CountAdministratorsAsync` (LINQ), shared with bootstrap |
| `Vietstar.Identity/Access/IdentityAccess.cs` | 344 | Retire expired assignments | 1 | `ExecuteUpdate` |
| `Vietstar.Identity/Access/IdentityAccess.cs` | 345 | Retire expired grants | 1 | `ExecuteUpdate` |
| `Vietstar.Identity/Features/BootstrapAdministrator/BootstrapAdministrator.cs` | 85 | Count administrators (second copy) | 6 | `CountAdministratorsAsync` |
| `Vietstar.Identity/Features/CompleteOidcLogin/CompleteOidcLogin.cs` | 93 | Activate on first login | 1 | `Accounts.SetStatusAsync` (`ExecuteUpdate`) |
| `Vietstar.Identity/Features/CompleteOidcLogin/CompleteOidcLogin.cs` | 111 | Record the login time | 1 | `ExecuteUpdate` |
| `Vietstar.Identity/Features/CreateRole/CreateRole.cs` | 84 | Drop role permissions outside the set | 1 | `ExecuteDelete` |
| `Vietstar.Identity/Features/DeleteRole/DeleteRole.cs` | 34 | Is the role still assigned? | 2 | `AnyAsync` |
| `Vietstar.Identity/Features/DeleteRole/DeleteRole.cs` | 42 | Soft-delete a role | 1 | `ExecuteUpdate` |
| `Vietstar.Identity/Features/EndProviderSession/EndProviderSession.cs` | 41 | Purge expired logout tokens | 1 | `ExecuteDelete` |
| `Vietstar.Identity/Features/GetProviderSession/GetProviderSession.cs` | 29 | The caller's provider session | 2 | LINQ projection |
| `Vietstar.Identity/Features/RecoverAdministrator/RecoverAdministrator.cs` | 51 | Reactivate the account | 1 | `Accounts.SetStatusAsync` |
| `Vietstar.Identity/Features/RemoveRoleAssignment/RemoveRoleAssignment.cs` | 41 | End an assignment | 1 | `ExecuteUpdate` (row count) |
| `Vietstar.Identity/Features/RevokePermissionGrant/RevokePermissionGrant.cs` | 39 | End a grant | 1 | `ExecuteUpdate` (row count) |
| `Vietstar.Identity/Features/SetUserEnabled/SetUserEnabled.cs` | 44 | Lock the account (second copy) | 6 | `Accounts.LockAsync` (SQL, listed above) |
| `Vietstar.Identity/Features/SetUserEnabled/SetUserEnabled.cs` | 79 | Disable the account | 1 | `Accounts.SetStatusAsync` |
| `Vietstar.Identity/Features/SyncPermissionCatalog/SyncPermissionCatalog.cs` | 73 | Deprecate removed codes | 1 | `ExecuteUpdate` |
| `Vietstar.Identity/Features/SyncPermissionCatalog/SyncPermissionCatalog.cs` | 76 | Administrator role: drop extra permissions | 6 | `RolePermissions.SetAsync` (EF delete) |
| `Vietstar.Identity/Features/SyncPermissionCatalog/SyncPermissionCatalog.cs` | 79 | Administrator role: add permissions | 6 | `RolePermissions.SetAsync` (SQL insert, listed above) |
| `Vietstar.Identity/Features/SyncPermissionCatalog/SyncPermissionCatalog.cs` | 103 | Administrator role id | 2 | LINQ (an equality on `system_key` is unaffected by the nullability mismatch) |
| `Vietstar.Identity/Features/UpdateRole/UpdateRole.cs` | 70 | Edit a role | 1 | `ExecuteUpdate` |
| `Vietstar.Identity/Features/UpdateUser/UpdateUser.cs` | 61 | Edit email and display name | 1 | `ExecuteUpdate` |
| `Vietstar.Identity/Sessions/SessionStore.cs` | 75 | Live sessions of a user | 2 | LINQ with `PostgresFunctions.ClockTimestamp()` |
| `Vietstar.Identity/Sessions/SessionStore.cs` | 130 | The user's current version | 2 | LINQ |
| `Vietstar.Identity/Views/IdentityViews.cs` | 70 | User view | 2 | LINQ projection |
| `Vietstar.Identity/Views/IdentityViews.cs` | 50 | Assignment views | 2 | LINQ join |
| `Vietstar.Identity/Views/IdentityViews.cs` | 57 | Grant views | 2 | LINQ, `EF.Functions.Collate(code, "C")` |

## Operations, increment 06.3 (menu, tables, ingredients and recipes)

The statements increment 06.3 adds or extends in `Vietstar.Operations`; its ordinary reads and writes (branch menu
settings, sold-out updates, unlisting, a table's branch, ingredients and pack units, recipe versions and their
history, the effective recipe, where an ingredient is used, the order's service mode and line modifiers) use EF Core.
Row locks share `RowLocks` (`VersionAsync`, `ExistingAsync`), which runs the statement the caller gives it.

| File | Line | Statement | Class | Why it stays SQL |
|---|---|---|---|---|
| `Vietstar.Operations/Menu/MenuRecords.cs` | 32, 35, 38 | Lock a category, item or modifier group and read its version | 3 | `FOR UPDATE` plus version check, as the rule above |
| `Vietstar.Operations/Branches/Features/Tables.cs` | 205 | Lock a table and read its version | 3 | `FOR UPDATE` plus version check |
| `Vietstar.Operations/RowLocks.cs` | 41 | Lock a modifier | 3 | `FOR UPDATE` orders sold-out marks and numbers a modifier's recipe versions one at a time |
| `Vietstar.Operations/RowLocks.cs` | 45 | Lock an ingredient and read its version | 3 | `FOR UPDATE` plus version check (edit, status, pack units) |
| `Vietstar.Operations/Menu/MenuCatalog.cs` | 29 | Sellable variant at its effective price (`coalesce` of the branch price and the default), not sold out | 2 | extends the 06.1 statement; one round trip on every line added |
| `Vietstar.Operations/Menu/MenuCatalog.cs` | 115 | Lock a variant | 3 | `FOR UPDATE` numbers recipe versions one at a time (06.1) |
| `Vietstar.Operations/Menu/Features/GetBranchMenu.cs` | 43 | The POS menu at effective prices with sold-out marks | 2 | extends the 06.1 statement (four joins and a `LEFT JOIN`) |
| `Vietstar.Operations/Menu/Features/BranchMenuValues.cs` | 124 | Lock the variant and read the branch price | 3 | `FOR UPDATE OF v` orders two price changes at a branch, so each audit record has the right value before |
| `Vietstar.Operations/Menu/Features/BranchMenuValues.cs` | 143 | Set the branch price | 3 | `ON CONFLICT … DO UPDATE` |
| `Vietstar.Operations/Menu/Features/BranchMenuValues.cs` | 172 | Lock the listing and read its sold-out mark | 3 | `FOR UPDATE` |
| `Vietstar.Operations/Menu/Features/BranchMenuValues.cs` | 204 | Mark a modifier sold out | 3 | `ON CONFLICT DO NOTHING`, its row count decides the audit record |

## Removed or moved in B5

The legacy tables and columns these statements used were dropped by the `RetireRustCompatibility` migration.

| File (before B5) | Line | Statement | Class | Now |
|---|---|---|---|---|
| `Vietstar.Migrations/SchemaMigrator.cs` | 105 | Read the SQLx history | 6 | removed: no SQLx adoption |
| `Vietstar.Migrations/SchemaMigrator.cs` | 132 | Apply the adoption script | 4 | removed: no SQLx adoption |
| `Vietstar.Identity/Features/CleanupSessions/CleanupSessions.cs` | 42 | Revoke legacy (non-OIDC) sessions | 6 | removed (cutover step) |
| `Vietstar.Identity/Features/CleanupSessions/CleanupSessions.cs` | 52 | Delete legacy password tokens | 6 | removed with the table |
| `Vietstar.Identity/Features/CleanupSessions/CleanupSessions.cs` | 56 | Delete legacy throttle rows | 6 | removed with the table |
| `Vietstar.Identity/Features/RecoverAdministrator/RecoverAdministrator.cs` | 53 | Consume legacy tokens | 6 | removed with the table |
| `Vietstar.Identity/Features/SetUserEnabled/SetUserEnabled.cs` | 54 | Re-enable (`CASE` on `password_hash`) | 1 | `ExecuteUpdate`: active when the account has signed in through the provider, else pending activation |
| `Vietstar.Identity/Features/SetUserEnabled/SetUserEnabled.cs` | 68 | Consume legacy tokens | 6 | removed with the table |
| `Vietstar.Identity/Features/UpdateUser/UpdateUser.cs` | 60 | Consume legacy tokens | 6 | removed with the table |
