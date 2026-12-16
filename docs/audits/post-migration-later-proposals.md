# Post-migration audit: proposals for the later batches

**Status: carried out on 2026-12-16 (see [Outcome](#outcome-2026-12-16)); originally proposals only.** Each area waits for the owner to approve its batch and, where named, an owner decision (D1–D7 in [the simplification plan](post-migration-simplification-plan.md)). The stack stays frozen: none of the proposals introduces a framework, an ORM, an authentication provider, a UI library, a state-management library or a build system.

Baseline: `main` at `e2d9353`, read-only, 2026-12-15. The proposals refine batches B6 to B10 of the simplification plan. The findings they cite are in [the findings register](post-migration-findings.md).

Markers: **[V]** means verified in the code during this review, with file:line. **[E]** means an estimate, with its method given. **[A]** means an assumption about framework behaviour that still has to be checked. Line counts come from `wc -l` on the real files.

## Summary

| # | Area | Keep | Remove | Framework replacement | Est. reduction [E] | Risk | Gate |
|---|---|---|---|---|---|---|---|
| 1 | EF Core vs raw SQL | SQL for PBAC, keyset lists, sessions hot path, outbox, advisory locks, upserts | Hand-written single-row CRUD with reader plumbing (≈35 of 77 call sites), or the unused runtime contexts | EF tracked entities + `IsConcurrencyToken`, `ExecuteUpdate/DeleteAsync` | A: 150–300; B: 20–40 | A high, B low | D5 (+D1 via B5) |
| 2 | Query cache (590 lines) | TransferState for public calls, clear on sign-out, retry policy, idempotent mutations | Ref-counted keyed cache, infinite-query refetch, `cursor-pages.ts` | `resource()` / `linkedSignal`, `PendingTasks`, `TransferState` | 300–450 | Medium | B3 first |
| 3 | Session (574 lines) | Interceptor, POST sign-out, expired/signed-out broadcast, Web Lock, pending sign-in | Dead `signed-in` event, duplicated local teardown, API↔session cycle; more only if D6 allows | DI token, `DestroyRef`, plain effects | 30–60 (D6 keep) / 170–200 (D6 minimal) | Medium | D6 |
| 4 | Form patterns | Signal Forms (5 files) and `ngModel` for filter bars | `ngModel` + hand validation in 4 submitted forms | Signal Forms `form()`, `validate`, `submit`, `[formField]` | 40–100 | Medium | B3 |
| 5 | NG-ZORRO vs `vs-*` | `vs-*` on public pages and shared states, CDK `alertdialog` confirm | `vs-native-select`, CdkMenu, CDK drawer, `vs-button` in staff screens | `nz-select`, `nz-dropdown`+`nz-menu`, `nz-drawer`, `nz-button` | 20–80 | Medium (visual) | none |
| 6 | Request dispatch | Fresh scope per dispatch, server-built actors, the pipeline | 5 ad-hoc scope/Set/Send copies, 3 `ClientInfo` copies, `Execution` | DI scopes + one helper; `ServerCallContext.CancellationToken` | 30–60 | Low | B6 |
| 7 | Backup scripts | Per-environment orchestration, age sealing, restore drills | 3 Garage inventory copies, 4 psql helpers | One `lib/` module (PowerShell 7 dot-sourcing) | 40–90 | Medium | B10 |
| 8 | Formatters | One formatter with today's style | Vite+ override (root `package.json:19-28`), second config | Prettier (both projects) or Oxfmt standalone | 40–60 + one dependency | Medium | D4 |
| 9 | CI image builds | Grype scan + SBOM per image, change-aware rules | Second build of each image in web-e2e | BuildKit `gha` cache, one build job, image artifact | ≈0 (time, not lines) | Low | B1 (REL-01) |

## Outcome (2026-12-16)

| # | Area | Pull request | Result against the proposal |
|---|---|---|---|
| 1 | EF Core vs raw SQL | #29 (B7) | Done as “EF Core first” (D5): raw SQL call sites 134 to 104; CRUD 23 to 8 and projections 22 to 11 move to EF; the rest is classified in `docs/architecture/persistence.md`. Lines: production +271/−268, so no line saving, but one data-access style for ordinary work. |
| 2 | Query cache | #31 (B8) | Done: `resource()` plus `linkedSignal`, cursor stack; 665 to 424 lines; the response cache is gone, every listed guarantee kept and tested. |
| 3 | Session | #31 (B8) | Partly: `session-lifetime` merged, one `endLocalSession()`; the folder grew to 714 lines because route guards and the current-user load moved in. The cross-tab guarantees stay. |
| 4 | Form patterns | #31 (B8) | Done: Signal Forms for every submitted form; filters keep `[ngModel]`. |
| 5 | NG-ZORRO vs `vs-*` | #31 (B8) | Partly: shell and dashboard buttons are `nz-button`. NG-ZORRO 22.2.1's select, menu and drawer have no ARIA roles, so the native select and CDK menu and drawer stay (accessibility). |
| 6 | Request dispatch | #26 (B6) | Done except the helper: one `ClientInfo` builder, one cookie reader, one receipt cleanup, `Execution` removed. No “send as actor” wrapper (it would only hide Mediator). |
| 7 | Backup scripts | #30 (B10) | Done: `lib/backup.ps1` and `lib/postgres.ps1` with 11 new tests; scripts −70 lines net. |
| 8 | Formatters | #32 (B9) | Done: standalone Oxfmt for the app and the Keycloak theme, Vite+ override and Prettier removed. |
| 9 | CI image builds | #30 (B10) | Done: one `images` job, artifacts to web-e2e, 6 to 3 builds per full pipeline. Wall time not yet measured (GitHub Actions billing stopped jobs). |

## Corrections to the audit found during this review

- **Sql() count.** The audit says 85 runtime `Sql()` calls. In fact 77 are runtime `DatabaseSession.Sql` calls (Identity 61, Catalog 10, Database 6). The other 8 are `migrationBuilder.Sql` inside EF migrations, which is EF's own API (`20261213173853_LegacyBaseline.cs:18,20`; `20261213180643_ExternalIdentity.cs:17-132`) [V]. The figure of ≈45 `CreateCommand`/`NpgsqlCommand`/`NpgsqlBatch` uses is correct: 45 [V].
- **Form patterns (WEB-04).** The audit names 2 Signal Forms files. There are 5: `product-form.ts`, `site-contact-page.ts`, `role-editor-page.ts`, `user-create-page.ts` and `user-profile.ts` [V]. The README claim is false for 4 submitted forms only.
- **Dispatch (ARC-07).** "Six copies" means five ad-hoc copies in `Vietstar.Server`, plus one helper that already exists in Identity (`IdentityMaintenance.cs:162-168`), which Admin, Worker and Server share. Worker and Admin hold no copy [V]. The larger repetition is in the transport: 39 manual `auth.CallerAsync/Anonymous` calls and 39 `execution.Token` uses [V].
- **Primitives (WEB-02).** The audit lists `states.ts` spinner and skeleton as staff duplication. The public site renders `states.ts`, and it must stay free of NG-ZORRO (`states.ts:1-2`, enforced by `check:bundle`) [V]. The real staff duplication is two select looks: `nz-select` in 3 filter bars and `vs-native-select` in 4 staff forms. NG-ZORRO dropdown, drawer, spin and skeleton are used nowhere [V].
- **CI-01.** CI builds each image twice: once in its component job, once in web-e2e through `candidate.ps1 build` (`candidate.ps1:221-235`). A third build happens only on `main`, in `release.yml` [V].
- **Confirmed as stated:** the query layer (288+302 lines, one `it`), the session layer (574 source and 397 spec lines), 14 `Db<CatalogDbContext>` uses, a single `SaveChangesAsync`, and the Identity and Foundation contexts registered but never used at runtime [V].

---

## 1. EF Core underutilization and excessive raw SQL

Inventory of the 77 runtime `DatabaseSession.Sql` calls, plus the raw commands, by category [V]:

- **Must stay SQL:**
  - PBAC recomputation with `FOR SHARE OF` locks: `IdentityAccess.cs` (11; `:65,116,144-158,248-253`).
  - Session lookup, touch and revocation on the hot path: `SessionStore.cs` (5) and `SessionAuthenticator.cs:30-46` (a CTE).
  - Keyset lists: `ListUsers.cs:86-91`, `ListAuditRecords.cs`, `ProductListing.cs:52,120`.
  - Receipts with `pg_advisory_xact_lock`: `Receipts.cs:155`; also `AuditLog`, `OutboxWriter`.
  - Advisory locks: `BootstrapAdministrator.cs:54`, `SyncPermissionCatalog.cs:39`, `MediaSweep.cs:56-72`, `SchemaMigrator.cs:57,75`.
  - The outbox engine: 20 raw commands.
  - Grouped views: `IdentityViews.cs`, with 4 calls.
- **EF can own (about 35 calls):** Identity CRUD handlers that lock a row, compare the version and update it:
  - `SetUserEnabled` (4), `UpdateUser` (3), `CreateRole` (3), `UpdateRole` (2), `DeleteRole` (2), `AssignRole` (2).
  - `RemoveRoleAssignment`, `RevokePermissionGrant`, `CreatePermissionGrant`, `CreateUser`, `GetProviderSession` (1 each).
  - `EndProviderSession` (3), `RecoverAdministrator` (3), `CleanupSessions` (1).
  - Catalog: `ProductStore.TouchAsync`, `DeleteProductImage`, `ReorderProductImages`, `UpdateSiteContact`.
- **Moves in B6, not here:** `OidcSessionRefresher` (5 raw commands in the Server host, SEC-02).

**What should remain.**
- `DatabaseSession` with `Db<T>()` and `Sql()` (`DatabaseSession.cs:54-86`), and the interceptors that refuse transaction control (`ModuleDbContexts.cs`).
- SQL for every category in the "must stay" list.
- The EF model (`IdentityConfigurations.cs`, `IdentityRows.cs`) as the schema source for migrations.

**What should be removed.**
- Option A (D5 = EF for writes and simple reads): the `SELECT … FOR UPDATE` + `GetInt64` + version-compare + `UPDATE` blocks in the handlers listed above, for example `SetUserEnabled.cs:44-55,76-81` and `UpdateUser.cs:43-65`.
- Option B (D5 = EF as the migration model only):
  - The runtime registrations `IdentityModule.cs:23` and `DatabaseServiceCollectionExtensions.cs:38`, the `IdentityDbContext` class and the `FoundationDbContext` DbSets.
  - The unused `IsConcurrencyToken` calls (`IdentityConfigurations.cs:18,42`).
  - Then a SQL-first rule in AGENTS.md. Keep `IdentityModel.Configure` for `SchemaDbContext`.

**Which framework capability replaces it.**
- Under option A:
  - Tracked load, then `SaveChangesAsync` with the existing `Version` concurrency token, which becomes `UPDATE … WHERE id=@id AND version=@orig`.
  - `ExecuteUpdateAsync`/`ExecuteDeleteAsync` for set-based changes; Catalog already does this (`UpdateProduct.cs:44`, `ChangeProductStatus.cs:55`, `AddProductImage.cs:105`).
  - `FromSql("… FOR UPDATE")` only where a lock must be held across several statements.

**Guarantees to preserve.**
- One transaction per command, begun and committed only by `CommandTransactionBehavior` (`CommandTransactionBehavior.cs:29,66`). The `TransactionGuardInterceptor` must keep refusing EF transactions.
- Authorization before the handler and on replay (`:35-38`). Audit and outbox in the same transaction (`:44`). The non-cancellable `CommitAsync()` (`:66`).
- Concurrency must still surface as `ConcurrencyConflict`. **[V] gap:** `DatabaseErrors.Classify` maps only SQLSTATE 40001/40P01 (`DatabaseErrors.cs:30-38`). A `DbUpdateConcurrencyException` would become `Infrastructure`. Map it first.
- Row locks that protect multi-row invariants stay SQL: for example "an administrator remains" (`SetUserEnabled.cs:25,86-87`, which locks the administrator role).
- Keyset cursor byte format, receipt fingerprints and object keys stay unchanged (AGENTS.md), unless D1 relaxes the rule.
- Unique-violation mapping by constraint name (`ProductStore.IsSlugConflict`, `Rules.ConflictOnUniqueAsync`).

**Expected source-code reduction.**
- Option A: 150–300 lines [E]. The 18 convertible handler files total ≈1,410 lines (wc). Persistence plumbing is about 30–40 % of each (reader loops, parameters), and EF roughly halves it.
- Option B: 20–40 lines [E], counted from the two context classes, two registrations and four token lines.
- After B5, the 16 references to `password_tokens`, `password_hash` and `auth_throttle` in 6 Identity files go anyway [V].

**Regression risks.**
- Option A changes pessimistic `FOR UPDATE` into optimistic checks. A status read and then an update without a lock is safe only because the version predicate is in the `UPDATE`.
- EF-generated SQL changes the timing of the session-checked calls.
- A behaviour can drift silently where the EF model differs from the SQL-only CHECK constraints (`CatalogConfigurations.cs:6-7`).
- Option B carries almost no risk, but it locks in SQL-first.

**Required tests.**
- Existing: `task test:integration`, `task test:security`, `Vietstar.Migrations.Tests` (schema equality), `Vietstar.Architecture.Tests` (transaction ownership), and the session-call benchmark scripts.
- Add first:
  - Identity stale-version tests. **[V] none exist:** no `ConcurrencyConflict` assertion in `tests/Vietstar.Identity.Tests`. Cover `UpdateUser`, `SetUserEnabled`, `UpdateRole` and `DeleteRole`.
  - Two concurrent updates of one user or role.
  - A `Classify` unit test for `DbUpdateConcurrencyException`.

**Dependencies.** D5 decides A or B. B5 must land first (D1, D2), so that legacy tables and the `LegacyBaseline` squash do not move twice.

**Effort.** Option A: L. Option B: S.

---

## 2. Custom frontend query cache (`apps/web/src/app/core/query/`)

[V] `query-client.ts` 288 and `query.ts` 302 lines (590), plus `core/forms/cursor-pages.ts` 81. `query.spec.ts` has one `it`. Consumers: 18 `injectQuery`, 4 `injectInfiniteQuery`, 25 `injectMutation`, 5 `invalidateServices`, 1 `invalidateMethods`, 1 `setData` (`store-product.ts:16`). Nothing calls `getData`.

Infinite queries refetch every loaded page in sequence (`query.ts:182-194`). Three staff lists show one page at a time through `cursorPagesFor`. Only the public `/products` page accumulates pages ("load more", `products-page.ts:148-164`).

Real cross-component sharing exists only for a few keys:
- `listPermissions` (3 components)
- `listRoles` (2)
- `getSiteContact` (2)

**What should remain.**
- TransferState hydration for public services only (`query-client.ts:114,118,138`).
- One `PendingTasks` entry per server request (`:186`).
- Transient-only retry in the browser (`:171`, `shouldRetry`).
- Abort on destroy, and `clear()` on sign-out or expiry (`:270`).
- `injectMutation`, which is about 40 lines and never retries, or plain client calls with a pending signal.
- The `QueryState` component contract (`shared/ui/query-state.ts`), adapted.

**What should be removed.**
- The keyed entry map, subscriber ref-counting, staleness bookkeeping and the generation signal.
- The infinite-query machinery (`query.ts:125-254`) and `CursorPages`.
- The `invalidateServices` pass-through (`query.ts:300-302`).

**Which framework capability replaces it.**
- Angular `resource({ params, loader: ({ params, abortSignal }) => … })` per page. It gives abort on param change, plus `reload()`, `value`, `status` and `isLoading`.
- `linkedSignal` for a page-token stack in staff lists, and an accumulating list for public "load more".
- A root service exposing a per-service revision `signal`. Resources include it in `params`, so a mutation's `bump(service)` replaces invalidation.
- Shared catalogs (permissions, roles, site contact, current user) become root services holding one resource each, which also removes the duplicated user state in `AppShell` and `CurrentUser` (WEB-08).
- TransferState stays as a small `transferred(key, codec, loader)` wrapper.
- [V] `resource()` adds a `PendingTasks` entry for each load (Angular 22.3.3, `_resource-chunk.mjs`), so server rendering waits for it as it waits for the query client today. A spike must still confirm the TransferState hand-over.

**Guarantees to preserve.**
- Staff responses are never serialized into HTML: only `PUBLIC_SERVICES` (`transport.ts:11-14`) use TransferState.
- Each TransferState value is consumed once (`takeTransferred` removes it).
- No state is shared between SSR requests.
- Nothing from the previous session stays in memory after sign-out or expiry. Resources must reset on a session-generation signal, as `clear()` does today.
- Mutations are never retried automatically. Idempotency keys stay (`core/forms/idempotency.ts`).
- Keyset only: no offset pagination. The page index advances only after the next page loads (`cursor-pages.ts:37-51`).

**Expected source-code reduction.** 300–450 lines [E]. Removing 671 (590 + 81) and adding back a helper of about 200–260 lines (resource wrapper with TransferState ≈80, revision registry ≈25, retry ≈15, page stack ≈50, mutation ≈40). Call-site churn (`data()` becomes `value()`) is about neutral.

**Regression risks.**
- Losing the 15 s stale cache means returning to a list shows a skeleton instead of cached rows; a UX change.
- Dedup of simultaneous identical requests is lost unless the shared catalogs move to root services.
- The SSR hydration flash comes back if the TransferState wrapper or `PendingTasks` integration is wrong.
- The public "load more" behaviour, and the 503 status on error (`products-page.ts:171-173`), must survive.

**Required tests.**
- Existing: `task test:web`, `task verify:web` (`check:bundle`, `smoke:ssr`), and `task test:e2e` with `E2E_SCREENSHOTS=1`, in particular `website-first-paint.spec.ts`, `catalog.spec.ts` and `session*.spec.ts`.
- Add first (B3):
  - Direct tests of today's behaviour: dedup, abort on last unsubscribe, retry policy, invalidation refetch, `clear()` and the TransferState one-shot.
  - Port them to the new helper and keep them.

**Dependencies.** B3 (tests first). Coordinate with area 3, because `clear()` is called from `auth-flow.ts:154` and `session-expiry.ts:55`. No owner decision is needed.

**Effort.** M.

---

## 3. Multi-tab session management (`apps/web/src/app/core/session/`)

[V] 574 source lines in 8 files:

| File | Lines |
|---|---|
| `auth-flow.ts` | 158 |
| `session-expiry.ts` | 101 |
| `session-activity.ts` | 70 |
| `session-expiry-watch.ts` | 60 |
| `session-broadcast.ts` | 58 |
| `pending-sign-in.ts` | 56 |
| `session-lifetime.ts` | 43 |
| `current-user.ts` | 28 |

Spec files add 397 lines. Parity row 14 ("Cross-tab session synchronization") is marked covered by `session.spec.ts` and `session-expiry.spec.ts` (`docs/plans/phase-05.6-parity-matrix.md:28`).

What the E2E tests exercise [V]:
- The `expired` broadcast: the second tab has no installed clock (`session-expiry.spec.ts:10-36`).
- The `signed-out` broadcast (`session.spec.ts:44-49`).
- The Web Lock: one tab at a time leaves for Keycloak, added in `c1b04bf` against a one-in-three flake.

What they do not exercise [V]:
- The shared localStorage activity clock. Only `session-activity.spec.ts` covers it.

**What should remain.**
- The Unauthenticated interceptor (`transport.ts:52-54`), the POST sign-out with a CSRF field (`auth-flow.ts:137-157`), and `pending-sign-in` with its single retry.
- The Web Lock, and the `expired` and `signed-out` broadcasts, as long as parity row 14 stays.
- The activity clock, unless D6 drops idle-expiry UX. **[V] reason:** every authenticated call touches the server session (`SessionAuthenticator.cs:36-44`), and the expiry check is itself a `GetCurrentUser` call (`app-shell.ts:181`). The shared clock is what keeps an idle tab from checking early and extending the idle timeout without user activity.

**What should be removed.**
- The dead `'signed-in'` event (`session-broadcast.ts:12-14`).
- The duplicated local teardown: `csrf.clear()` plus `queries.clear()` exists in both `auth-flow.ts:153-155` and `session-expiry.ts:54-55`. Make it one `endLocalSession()`.
- The static API↔session import cycle (WEB-09).
- Fold `session-lifetime.ts` into the watch.
- Under a minimal D6 ("server is authoritative; no proactive expiry"), also remove `session-activity.ts`, `session-expiry-watch.ts`, `session-lifetime.ts`, the activity interceptor (`transport.ts:66-83`) and the shell effect (`app-shell.ts:175-182`).

**Which framework capability replaces it.**
- An `InjectionToken<() => void>` for the expiry callback, provided by `core/api`, replaces `injector.get`.
- `DestroyRef` and effect cleanup stay. Nothing new is added.

**Guarantees to preserve.**
- Fail closed: any Unauthenticated answer from a staff RPC leads to sign-in.
- The browser holds the `__Host-` session cookie only. No token goes to JS storage; `session.spec.ts` checks localStorage and sessionStorage. The CSRF token stays in memory only (`csrf.ts`).
- Sign-out is a POST with CSRF, never a GET.
- Background checks must not extend the idle timeout: see the activity-clock reason above.
- A forged landing link must not broadcast sign-out; it is checked with `getCurrentUser` first (`login-page.ts:42-48`).
- Cached data is cleared on every session end.

**Expected source-code reduction.** [E]
- D6 keeps parity: 30–60 lines (dead event ≈5, merged teardown ≈15, lifetime fold ≈10–20, cycle neutral).
- D6 minimal: 170–200 lines (`session-activity` 70 + `session-expiry-watch` 60 + `session-lifetime` 43 + wiring ≈20, less ≈10 added). About 150 spec lines would go with them.

**Regression risks.**
- The Web Lock flake returning, if it is touched.
- Under minimal D6, an idle staff screen keeps showing data until the next interaction. That is a confidentiality UX regression even though the server refuses every call.
- The `session-expiry.spec.ts` expectations change, and so does parity row 14.

**Required tests.**
- Existing: `session.spec.ts`, `session-expiry.spec.ts`, `account-revocation.spec.ts`, `session-expiry-app.spec.ts`, the `core/session/*.spec.ts` files, and `task test:security`.
- Add first: an E2E with one active tab and one idle tab. Assert that the idle tab neither signs out early nor keeps the session alive past the idle timeout after the active tab stops.

**Dependencies.** D6 (bounds this area). Area 2, for `clear()`. WEB-08 dead code is in B4.

**Effort.** S if D6 keeps parity; M if minimal.

---

## 4. Angular form patterns

[V] Four patterns:

1. **Signal Forms** with `[formField]` and `vs-form-field`, in 5 files: `product-form.ts`, `site-contact-page.ts`, `role-editor-page.ts`, `user-create-page.ts`, `user-profile.ts`.
2. **`[ngModel]`/`(ngModelChange)` into signals, with hand validation, in submitted forms:**
   - `user-access.ts`: `GrantForm` with `choiceError` (`:24-49`), `AssignRoleForm` (`:64-104`) and `GrantPermissionForm` (`:131-171`). These rewrite the `vs-form-field` markup by hand (`:73-96`).
   - `product-photos.ts`: the upload form (`:48-78`) and the alt-text form (`:169-176`).
   - Field components in `identity/shared/access.ts`: `ScopeFields` (`:52-84`) and `ExpiresField` (`:188`).
3. **`ngModel` in filter bars:** `roles-page`, `users-page`, `audit-page`, `products-admin-page`, `user-effective`, `cursor-footer`.
4. **Native `(input)`/`(change)` bindings:** the public `products-page.ts:39-65` (no forms module on public pages), `quick-search.ts:63`, and the slug and file handling in `product-form.ts:34,47` and `product-photos.ts:63`.

**What should remain.**
- Pattern 1.
- Pattern 3 for filters, as the README already states (`apps/web/README.md:32-37`).
- Pattern 4 on public pages and for file inputs.

**What should be removed.**
- Pattern 2: `GrantForm.choiceError` and `submitWith` hand validation, and the hand-written label, error and `aria-describedby` markup in `user-access.ts` and `product-photos.ts`.
- `ScopeFields` and `ExpiresField` become Signal Forms fields. After ARC-09, the scope selector shrinks to Global only.

**Which framework capability replaces it.** Signal Forms (`@angular/forms/signals`): `form()`, `required`/`validate`, `submit()`, `[formField]` on NG-ZORRO controls. The two-way binding is already proven in `signal-forms-zorro.spec.ts`. The shared `FormFieldFrame` and `describedBy` come from `shared/ui/form-field.ts`.

**Guarantees to preserve.**
- One idempotency key per submitted intent (`core/forms/idempotency.ts`).
- No double submit while pending.
- Server errors stay shown (`vs-error-alert`).
- Accessible errors: `aria-invalid`, `aria-describedby`, `role="alert"`.
- Vietnamese copy, and keyboard operation.

**Expected source-code reduction.** 40–100 lines [E]. About 20–25 lines of hand markup and validation per form, times 4 forms, less the Signal Forms schema lines.

**Regression risks.** Changed validation timing (on submit versus on touch), lost focus-on-error behaviour, the role select's disabled-while-loading state (`user-access.ts:83`), and axe findings.

**Required tests.**
- Existing: `task test:web` (form-field and signal-forms specs), `role-access.spec.ts`, `catalog.spec.ts` and the axe checks in `task test:e2e`.
- Add first: component tests for `AssignRoleForm`, `GrantPermissionForm` and both photo forms (required error, submit-once, server error shown).

**Dependencies.** B3. Combine with area 5 (`nz-select` replaces `vs-native-select` in the same forms) and with ARC-09. No owner decision.

**Effort.** M.

---

## 5. Duplicate NG-ZORRO and custom `vs-*` UI

[V] Primitive definitions are in `apps/web/src/styles/app.css` (190 lines): `vs-button*` `:69-122`, `vs-skeleton`, `vs-spinner`, `vs-native-select` `:151-166`, `vs-menu-item` `:169-190`.

Staff use:
- `vs-native-select` in `product-form.ts`, `identity/shared/access.ts`, `user-access.ts` and `user-effective.ts`, while `nz-select` is used in `products-admin-page.ts`, `users-page.ts` and `cursor-footer.ts`.
- `CdkMenu` with `vs-menu-item` for the user menu (`app-shell.html:58,82-95`).
- A CDK `Dialog` as the navigation drawer (`app-shell.ts:202-219`).
- `vs-button` in `app-shell.html` and `dashboard-page.ts`.
- No `nz-dropdown`, `nz-drawer`, `nz-spin` or `nz-skeleton` anywhere.

**What should remain.**
- `vs-*` primitives on public pages, plus `states.ts`, `login-page` and `not-found-page`, which render outside the NG-ZORRO route provider.
- The CDK `ConfirmDialog`, because it needs `role="alertdialog"` (`confirm-dialog.ts:20-22,96`). [V] NG-ZORRO 22.2.1's modal container binds `role="dialog"` with no option to change it (`ng-zorro-antd-modal.mjs`).
- The CDK quick-search overlay.

**What should be removed.**
- `vs-native-select` in the 4 staff files.
- `CdkMenu`, `vs-menu-item` and the drawer code in `AppShell`.
- `vs-button` in staff templates.
- The README sentence that NG-ZORRO has no equivalent for the user menu and drawer (`apps/web/README.md:38-42`).

**Which framework capability replaces it.** `nz-select` (already themed and imported), `nz-dropdown` with `nz-menu`, `nz-drawer` (480–560 px per `DESIGN.md:122`) and `nz-button`. Import them per component; their Less is already in `zorro.less`, which B4 trims to the components in use.

**Guarantees to preserve.**
- `check:bundle`: no NG-ZORRO in the public closure.
- Fixed light appearance, design tokens only, no deep selectors or `!important` (AGENTS.md).
- Keyboard operation of the menu and drawer: Escape, focus return, arrow keys (`DESIGN.md:191`).
- The `native-select.spec.ts` check still holds for the public `/products` page.

**Expected source-code reduction.** 20–80 lines [E]. The `vs-menu-item` CSS is 22 lines; the drawer and menu template and TS shrink slightly; `nz-*` markup is about the same length as what it replaces. The gain is consistency, not lines.

**Regression risks.** Visual drift from the approved references, focus trapping in the drawer, select search and clear behaviour, and an increase in the staff bundle (budget check).

**Required tests.** `task verify:web` (bundle budget), `task test:e2e` with `E2E_SCREENSHOTS=1` reviewed against the references, `header-navigation.spec.ts`, `design-system.spec.ts` and axe. Add first: an E2E for keyboard use of the drawer and user menu (open, arrow keys, Escape, focus return).

**Dependencies.** B3 (WEB-03 settle selector fixed first, so screenshots are not taken on loading states). B4 trims `zorro.less` first. No owner decision.

**Effort.** M.

---

## 6. Repeated request-dispatch code

[V] There are five ad-hoc "create scope → `RequestContext.Set` → `ISender.Send`" copies, all in `Vietstar.Server`:

| Location | Context used |
|---|---|
| `AuthEndpoints.cs:126-133` | principal + session |
| `OidcCallback.cs:56-58` | `BffContext` |
| `BackchannelLogout.cs:56-58` | `BffContext` |
| `MediaEndpoints.cs:102-110` | anonymous, then the request scope |
| `WebsiteEndpoints.cs:244-254` | the request scope, with `IsSet` |

- One helper already exists, `IdentityMaintenance.SendAsync` (`:162-168`), shared by Admin (`AdminIdentityCommands.cs:37-113`), Worker (`IdentityHousekeeping.cs:15`) and Server (`IdentityServer.cs:159`).
- `ClientInfo` is built three times: `CallerAuthenticator.cs:128-134`, `AuthEndpoints.cs:195-200`, `OidcCallback.cs:92-97`.
- `Execution` (`Execution.cs:5-14`) hands every gRPC handler `ApplicationStopping` (39 uses). Its doc comment's promise is not implemented.

**What should remain.**
- A fresh DI scope per dispatched message, so each gets its own `DatabaseSession` and `RequestContext`.
- `RequestContext.Set` once per scope (`RequestContext.cs:24-31`).
- Server-built actors: `BffContext`, `MaintenanceContext`, `Actor.Anonymous`, and the session principal.
- `CallerAuthenticator` for gRPC until B11 decides otherwise.

**What should be removed.**
- The five inline copies: replace them with one helper, `SendAsAsync(IServiceScopeFactory, OperationContext, request, ct)`, in `Vietstar.Application` beside `RequestContext`. `IdentityMaintenance.SendAsync` calls it.
- The three `ClientInfo` copies: one factory.
- `Execution` and its DI registration (`GrpcTransportExtensions.cs:13`).

**Which framework capability replaces it.**
- `IServiceScopeFactory.CreateAsyncScope` (already used) behind one helper.
- `ServerCallContext.CancellationToken` and `HttpContext.RequestAborted` for cancellation (ARC-05).

**Guarantees to preserve.**
- The helper must call `ISender.Send`, never a handler. Authorization then still runs inside the pipeline, before the handler and on replay (`CommandTransactionBehavior.cs:35-38`).
- One transaction per command. The commit stays non-cancellable (`CommitAsync()` takes no token, `:66`), so passing the caller's token can only roll back work that is not yet committed.
- The actor is never taken from client input.
- MediaEndpoints keeps two steps: the anonymous attempt in its own scope, then the authenticated attempt in the request scope after `BrowserContextAsync`.
- WebsiteEndpoints keeps its `IsSet` reuse.

**Expected source-code reduction.** 30–60 lines [E]: 5 copies of 3–6 lines become one 10–15-line helper, ≈15 from `ClientInfo`, and ≈16 from `Execution`. The 39 token replacements are line-neutral.

**Regression risks.**
- Queries cancelled on client disconnect: intended, but it changes logs and metrics.
- If any gRPC handler does non-transactional work after `Send` (object storage in `ProductGrpcService` image upload), cancellation semantics there need checking [A].

**Required tests.**
- Existing: `task test:security` (`Vietstar.Identity.Tests` `TransportTests`, OIDC and backchannel scenarios), `Vietstar.Hosts.Tests`, `task test:integration`.
- Add first:
  - A test that a cancelled gRPC query stops.
  - A test that a command cancelled before commit rolls back, with no receipt, audit or outbox rows.
  - An architecture test that no host calls `RequestContext.Set` outside the helper and `CallerAuthenticator`.

**Dependencies.** Part of B6. No owner decision. Independent of D5.

**Effort.** S.

---

## 7. Duplicated backup scripts (`infra/scripts`)

[V] Sizes: `candidate/backup.ps1` 289, `demo/backup.ps1` 433, `local/garage-backup.ps1` 175, `local/postgres.ps1` 323. `lib/` has no backup or Postgres helper.

Copies:
- **Garage inventory, three times:** `candidate/backup.ps1:43-56` (`Get-Inventory`), `demo/backup.ps1:13-28` and `local/garage-backup.ps1:5-16`. The local copy runs `bun` on the host against an endpoint; the others run a pinned bun container in Garage's network namespace.
- **psql helpers, four of them:** `candidate/backup.ps1:31-41` (`Invoke-Psql`), `demo/backup.ps1:30-35` (`Invoke-Pg`), `local/postgres.ps1:5-15` (`Invoke-Pg`) and `:17-28` (`Invoke-PgQuery`).

**What should remain.**
- Per-environment orchestration: what is dumped, manifests, `age` sealing (`backup-crypt.ps1`), restore-verify into disposable containers, and DEMO rollback (`Restore-PreviousService`).
- `scripts/ci/backup-restore.sh` in the infrastructure job.

**What should be removed.** The three inventory and four psql helper copies. They are replaced by `lib/backup.ps1` (`Get-GarageInventory -Container|-Endpoint`) and `lib/postgres.ps1` (`Invoke-Psql` with stdin SQL and `-v` variables, `Invoke-PgTool` for `pg_dump` and `pg_restore`), dot-sourced as AGENTS.md requires.

**Which framework capability replaces it.** PowerShell 7 dot-sourcing of `infra/scripts/lib/`, the existing pattern (`lib/common.ps1`, `lib/postgres-version.ps1`).

**Guarantees to preserve.**
- Secrets never go on argv. `PGPASSWORD` and the Garage keys are set in the host environment, passed by name (`-e PGPASSWORD`) and removed in `finally`.
- The Garage S3 API stays on loopback inside the container namespace and is never published. The container runs with `--read-only --cap-drop ALL --user bun` and a pinned image from `infra/config/images.json`.
- `ON_ERROR_STOP=1` and an exit-code check on every call.
- Backups go to owner-only directories outside Git, and are sealed with age.
- Destructive DEMO restore steps still need explicit owner authorization.

**Expected source-code reduction.** 40–90 lines [E]. The duplicated helpers total ≈82 lines (counted from the line ranges above); a shared lib of ≈35–45 lines replaces them. More is possible if the restore-wait helpers merge.

**Regression risks.**
- The local copy's host-bun mode versus the container mode.
- Differences in psql flags: the `-q -F '|'` filter of empty lines in `local/postgres.ps1:22-24` versus the candidate copy.
- Dot-source order, and script-scope variables (`$dockerArgs`, `$State`) leaking into lib functions.

**Required tests.**
- Existing: `task test:scripts` (`backup-crypt.tests.ps1`, `demo-operations.tests.ps1`, `parse.tests.ps1`, `private-files.tests.ps1`), the infrastructure CI job (backup and restore), `task candidate:backup` and `task candidate:restore-verify`.
- Add first: Pester tests for the new lib functions with a fake `docker`. Assert that no secret value appears in the argument list and that the environment is cleared after a throw.

**Dependencies.** B10. No owner decision for local or candidate. Any DEMO backup or restore run needs owner approval.

**Effort.** M.

---

## 8. Duplicate formatting tools

[V]
- The root `package.json` pins `vite` to `npm:@voidzero-dev/vite-plus-core@8.4.2000` and overrides `vite` workspace-wide (`:19-28`). `@angular/build` 22.3.1 declares `vite 8.3.8` (`bun.lock:109`).
- `vp` is used only for formatting: `fmt:check` in the root and `apps/web/package.json:13-14`, configured in `vite.config.ts` (39 lines).
- The Keycloak theme has its own lockfile and uses Prettier 3.10.2 (`.prettierrc.json` 11 lines, `.prettierignore` 12). Both configurations have the same style: `singleQuote`, no `semi`, `printWidth` 140.
- AGENTS.md:37 currently mandates "Oxfmt formats through the project-local `vp`".

**What should remain.** One formatter with today's style settings, one `fmt:check` in `task verify:web`, the theme's own lockfile, and ESLint unchanged.

**What should be removed.** The `overrides.vite`, the root `vite` and `vite-plus` devDependencies and catalog entries, and either `vite.config.ts` or the theme's Prettier files. Update `web.yml:31-33`, `Taskfile.yml:265-269`, `infra/tasks/theme.yml:38`, AGENTS.md:37 and `docs/architecture/technology-stack.md`.

**Which framework capability replaces it.** Either option keeps Angular's own Vite and Vitest resolution.
- Option P: Prettier for both projects; Angular and Keycloakify expect it.
- Option O: Oxfmt as a standalone CLI. [A] That a standalone `oxfmt` package exists, and how it handles Angular `.html` templates, is not verified. Prettier uses the `angular` parser for `.html` today (`.prettierrc.json:5-9`).

**Guarantees to preserve.**
- Builds and tests run on the Vite that `@angular/build` was released against.
- No global formatter (AGENTS.md).
- Generated clients (`packages/api-client/src/gen/**`) stay unformatted.
- The format check stays in CI's web job.

**Expected source-code reduction.** 40–60 config lines [E]: `vite.config.ts` 39 or the Prettier files 23, plus ≈8 `package.json` lines. Also one dependency tree and the RC `tsrs` transitive dependency. A one-time reformat diff is likely for option P.

**Regression risks.** Formatting churn across the frontend; dev server, SSR build or Vitest behaviour changes once the fork is gone (a positive risk, but it must be verified); editor integration.

**Required tests.** `task verify:web` (build, bundle budget, `smoke:ssr`), `task test:web`, `task lint:web`, `task verify:theme`, and `task test:e2e` on the candidate stack, since the build toolchain changes.

**Dependencies.** D4 (which formatter) and an AGENTS.md change. Part of B9.

**Effort.** S.

---

## 9. Redundant container builds in CI

[V]
- The backend image is built in `dotnet.yml:62`, web in `web.yml:43`, and Keycloak in `keycloak-theme.yml:30`. Each job then runs a Grype scan and an SBOM.
- web-e2e builds all three again through `candidate.ps1 build` (`web-e2e.yml:35-45`; plain `docker build`, `candidate.ps1:221-235`), in parallel with the Chromium install.
- At the baseline none of the CI builds used buildx or the `gha` cache; only `release.yml:121-140` did (`cache-from/to type=gha`, scope `release-<image>`). PR #22 (B1) moves the three component jobs to buildx, reading the release cache without writing to it. The web-e2e builds are unchanged. The Dockerfiles already use BuildKit cache mounts (`backend.Dockerfile:37,45`, `web.Dockerfile:28`, `keycloak.Dockerfile:36,40`).
- `scripts/ci/rules.ts` (219 lines) maps paths to `dotnet`, `web`, `keycloak-theme` and `web-e2e` independently.

**What should remain.**
- Grype scans with today's severity cut-offs (high, high, critical) and the SPDX SBOMs.
- The candidate stack E2E on the images of this commit.
- `rules.ts` as the only path-to-job map, and `CI status` as the single required check.

**What should be removed.** The duplicate builds:
- Add one `images` job (matrix over backend, web, keycloak) with the buildx settings the component jobs use after PR #22, so the images are built once.
- That job outputs `docker save` artifacts.
- The scans move into it, or into the component jobs consuming the artifact.
- web-e2e `docker load`s the images, and `candidate.ps1` gains a mode that records pre-built references in its `images.json` instead of building.

**Which framework capability replaces it.** BuildKit/buildx with the GitHub Actions cache backend, and `actions/upload-artifact` and `download-artifact`, which are already pinned in the workflows.

**Guarantees to preserve.**
- A failing scan still fails CI.
- Images are built from the PR's commit, never from a registry tag.
- No push of PR images: artifacts only.
- Actions stay pinned by SHA.
- `rules.ts` must schedule `images` whenever `dotnet`, `web`, `keycloak-theme` or `web-e2e` runs; preview with `task ci:plan`.
- E2E failure artifacts still exclude traces (`web-e2e.yml:63-67`).

**Expected source-code reduction.** About 0 lines (−20 to +30 in workflows and `candidate.ps1`) [E]. The value is CI time, not lines. Do not count on it before measuring: web-e2e already overlaps the builds with the Chromium install, and a separate `images` job adds a dependency edge before web-e2e. The saving comes mainly from `gha` cache hits shared with the release.

**Regression risks.** Artifact size and transfer time (three images), cache-scope collisions with the release, and web-e2e then waiting on `images` (a longer critical path when the cache misses).

**Required tests.** `scripts/ci` tests and `task ci:plan` on representative diffs (backend-only, web-only, theme-only, docs-only), a green `CI status` on the branch, a green `Release images` run on `main`, and CI wall time compared with the audit's 9.0 min median.

**Dependencies.** B1 (REL-01 release fix) first; part of B10. No owner decision.

**Effort.** M.
