# W3 — Branch-scoped authorization (DISC-10)

**Status** Discovery result, 2026-12-18. Basis of [ADR 0014](../../../adr/0014-branch-scoped-authorization.md). Every statement under "Verified in code" was read in this repository at commit `9f32987`; nothing was changed.

## 1. Result in one paragraph

The authorization engine already evaluates Branch scopes correctly, and a Global grant already covers every branch. The only thing that stops branch-scoped access today is one class, `GlobalScopeOnly`, consulted in two handlers when a grant is created. Enabling the Branch scope needs no change to the Identity schema and no change to how permissions are evaluated. It needs: a home for the registry contract that a second module can implement, one new method on `IAccessControl` for lists that span branches, an authorizer pattern for the new module, and the scope selector back in two web forms.

## 2. Verified in code

| # | Fact | Where |
| --- | --- | --- |
| 1 | A Global grant covers a Branch request; a Branch grant covers only its own branch; there is no hierarchy between Branch, Warehouse and Resource | `src/Vietstar.Identity/Domain/Grants.cs:72-79` (`IsCoveredBy`), `:53` (`Covers`); unit test `tests/Vietstar.Identity.Tests/DomainTests.cs:42-49` |
| 2 | Other modules already check permissions at a scope through `IAccessControl.RequireAsync(context, permission, scope, lock)`; Catalog always passes `AccessScope.Global` | `src/Vietstar.Application/Authorization.cs:61-72`; `src/Vietstar.Catalog/Features/CatalogAccess.cs:25, 37` |
| 3 | `GlobalScopeOnly` is the only production implementation of `IScopeRegistry`, registered with `TryAddSingleton`, and has exactly two call sites, both at grant creation | `src/Vietstar.Identity/Features/Shared.cs:11-22`; `IdentityModule.cs:26`; `AssignRole.cs:57`; `CreatePermissionGrant.cs:39` |
| 4 | `IScopeRegistry` is declared inside `Vietstar.Identity` and takes a `DatabaseSession`. Modules may not reference each other, and `Vietstar.Application` (rank 1) may not reference `Vietstar.Database` (rank 2) | `Shared.cs:11-15`; `tests/Vietstar.Architecture.Tests/Production.cs:9-27`; `LayeringTests.cs:16-51` |
| 5 | The database already stores and constrains all four scope kinds on role assignments and direct grants; there is no foreign key on `scope_id` | `src/Vietstar.Migrations/Legacy/20261213000000_identity.sql:60-108` |
| 6 | The transport accepts all four scope kinds; the registry is the only gate | `src/Vietstar.Transport.Grpc/Identity/IdentityProto.cs:53-67` |
| 7 | Delegation already works per scope: assigning a role at a scope needs `identity.roles.assign` at a covering scope and every permission of the role at a covering scope with an expiry at least as long | `Grants.cs:144-161`; `AssignRole.cs:38-52`; `IdentityAccess.cs:211-218` |
| 8 | Identity's own reads and administration are hard-wired to Global: a Branch grant of an `identity.*` permission authorizes nothing | `IdentityAccess.cs:95`; asserted by `ScopedGrantsTests.cs:82-83` |
| 9 | A list of allowed scopes can be computed (`IdentityAccess.AllowedScopesAsync`, `AllowedScopes`), but it is internal to Identity, has no production caller, and no SQL filter builder exists | `IdentityAccess.cs:98-105`; `Grants.cs:93-125`; `ScopedGrantsTests.cs:16-18` |
| 10 | An authorizer runs inside the command transaction (after `BeginAsync`) and again on a replay, so it can read the row it protects | `src/Vietstar.Database/Pipeline/CommandTransactionBehavior.cs:27-37` |
| 11 | The browser already receives the scope of every effective permission, but counts only Global ones | `contracts/proto/vietstar/identity/v1/identity.proto:61-70`; `apps/web/src/app/core/identity/permissions.ts:59-65`; `core/session/current-user.ts:73` |
| 12 | The access forms send only the Global scope since audit finding ARC-09; the labels for the other kinds still exist | `apps/web/src/app/features/identity/shared/access.ts:25-30`; `users/user-access.ts:39, 44`; `docs/audits/post-migration-findings.md:261-270` |
| 13 | The system role Administrator is Global only and without expiry; the administrator count considers Global assignments only | `AssignRole.cs:53-56`; `IdentityAccess.cs:340` |

**Existing evidence that a Branch scope works end to end** `ScopedGrantsTests.Scoped_grants_filter_rows_and_counts_in_sql` replaces the registry with a fixture that knows two branches, grants a permission at branch A, and asserts: rows of A only are visible, pagination stays inside A, a user without grants is denied, a Global holder sees everything, a branch grant does not authorize global identity administration, and a grant for an unknown branch is refused. This is the spike the discovery plan asked for; it already exists as a maintained test. See section 8 for whether it was run.

## 3. Answers to the questions of the discovery plan

| Question | Answer |
| --- | --- |
| Where does the registry contract live? | In `Vietstar.Database` (rank 2), beside `DatabaseSession`, which its signature needs. Identity (rank 4) consumes it; `Vietstar.Operations` (rank 4) implements it for the Branch kind. Identity accepts Global itself and asks the registered registries about any other scope; with no registry for a kind the scope is refused, which is today's behaviour. `GlobalScopeOnly` is removed. Rejected: an adapter in each host (three composition roots to keep in step); Identity reading `operations_*` tables (crosses the module boundary) |
| What does "contains" mean for a branch? | The branch exists and is active. Warehouse and Resource have no registry and stay refused |
| How does a Global grant cover a branch request? | It already does (fact 1). Existing Global grants keep their exact effect, and the Administrator role covers every branch without any data change |
| How do authorizers use the Branch scope? | Section 4 |
| How does `AllowedScopes` become a SQL filter? | One method is added to `IAccessControl`: the branches in which the caller holds a permission, as "all" or a list of identifiers, denied when empty. A query binds it as `($1 OR branch_id = ANY($2))`. Only the branch picker and cross-branch reports need it; every other request names one branch and uses `RequireAsync` at that branch |
| How do delegation and dominance behave? | Unchanged (fact 7). A holder can pass on, at a branch, only what they hold at that branch or globally |
| May a branch manager assign roles (OQ-07)? | Not in the MVP, and no code is needed to prevent it: identity administration requires Global (fact 8), so the Branch Manager template simply contains no `identity.*` permission |
| What happens to grants of a deactivated branch? | They stay as stored. New grants at that branch are refused by the registry. The module refuses every command on an inactive branch by its own rule, and reads stay available for reports. Branches are never deleted, because nothing in the database ties a grant to its branch (fact 5) |
| How do the role and grant screens offer the scope again? | A second option "Chi nhánh" with a branch picker fed by the module's branch list, beside "Toàn hệ thống". Warehouse and Resource are not offered. This reverses ARC-09 for the one kind that now has a registry |
| What changes in the browser? | `currentUser.can(code)` keeps its Global meaning for identity and catalog. A second check takes a branch: held globally or at that branch. The working-branch list is derived from the effective permissions (PTD-03). The selected branch is kept in the browser and sent explicitly with every request; the server stores no "current branch" |

## 4. Authorizer pattern for `Vietstar.Operations`

Every request is exactly one of three kinds, marked by an interface so that a test can enforce it:

| Kind | Example | Authorizer |
| --- | --- | --- |
| Names its branch | Open a shift, create an order, list a branch's orders | `RequireAsync(permission, AccessScope.Branch(request.BranchId))` |
| Names a resource that belongs to a branch | Add a line to an order, take a payment, start preparation | Reads the resource's branch inside the transaction (fact 10), then requires the permission at that branch. An unknown identifier answers `NOT_FOUND` after the caller is authenticated. A resource's branch never changes, so there is no race between the check and the handler |
| Company-wide | Create a menu item, publish a company recipe, create a branch | `RequireAsync(permission, AccessScope.Global)` |

One shared helper in the module performs these calls, as `CatalogAccess` does for Catalog. Commands use `GrantLock.Shared`, queries `GrantLock.None`, as today.

**Fitness rule (new architecture test)** Every request type in `Vietstar.Operations` implements exactly one of the three marker interfaces, and every table of the module that holds branch data has a non-null `branch_id`. A request that forgets its scope fails the build, not a review.

**In increment 06.1** the pattern is used from the first command while only Global grants can be assigned. Nothing in Identity changes in 06.1.

## 5. Enforcement points to change (increment 06.2)

| Place | Change |
| --- | --- |
| `Vietstar.Identity/Features/Shared.cs` | `IScopeRegistry` moves to `Vietstar.Database`; `GlobalScopeOnly` is deleted |
| `AssignRole.cs:57`, `CreatePermissionGrant.cs:39` | Ask the registered registries; Global is accepted without one |
| `Vietstar.Application/Authorization.cs` | `IAccessControl` gains the allowed-branches method and its small result type |
| `Vietstar.Identity/Access/AccessControl.cs` | Implements it with the existing `AllowedScopesAsync` |
| `Vietstar.Operations` | Implements the Branch registry; the authorizer helper |
| `contracts/proto/vietstar/identity/v1/identity.proto:37-39` | The comment that the server rejects other scopes is corrected; no field changes |
| `apps/web` `shared/access.ts`, `users/user-access.ts`, `core/identity/permissions.ts`, `core/session/current-user.ts`, `shared/ui/can.ts`, `core/routing/staff-routes.ts` | Scope selector with Branch; branch-aware permission check; route guards for branch screens |
| `tests/Vietstar.Architecture.Tests/Production.cs` | The new module in `Modules` and the rank table (already needed in 06.1) |
| `ScopedGrantsTests.cs:85-90` | The assertion "production accepts only the global scope" becomes: Identity without a registry refuses a Branch scope; with the Operations registry it accepts an active branch and refuses an unknown one, an inactive one, a Warehouse and a Resource |

No migration in Identity. No change to stored grants, receipts, cursors or events.

## 6. Test design

1. **Existing grants keep their effect** The identity, catalog and host suites pass unchanged. One new test: a Global holder passes every Operations request on any branch.
2. **Isolation harness** One table-driven test over every Operations request, generated from the marker interfaces: a user holding the permission at branch A sends the request against branch B or a resource of B and gets `PERMISSION_DENIED`, and no row changed. For lists: only A's rows, A's counts, and a cursor obtained in A cannot be used to read B.
3. **Grant creation** The cases of section 5, last row.
4. **Delegation** A user holding a role's permissions only at branch A cannot assign that role at branch B or globally.
5. **Browser** Navigation and guards with a Branch-only user (E2E, 06.2).

## 7. Risks and open points

| Point | Assessment |
| --- | --- |
| A permission granted at a branch that only makes sense globally (for example an `identity.*` code) is accepted and has no effect (fact 8) | Harmless but confusing. The grant form offers the Branch scope only for roles and permissions of the new module. No server change proposed |
| Each authorization costs the principal check plus two scope queries per permission | Same as today for Catalog; measured with the polling load in 06.5 (DISC-08) |
| The module needs staff display names (receipts, shift reports, audit screen), and may not reference Identity | Outside this workstream; recorded in [ADR 0012](../../../adr/0012-operations-module-boundary.md) as a small directory port in `Vietstar.Application`, implemented by Identity |

## 8. Not verified

- The Identity test suite was not run for this workstream, because it uses the local stack's PostgreSQL server and a Keycloak container and the owner asked that DEV not be touched. The test named in section 2 is part of `task test:security`, which CI runs on every change to Identity; its last result on `main` was not checked here.
- No code was written; the method name and shape on `IAccessControl` are settled in the ADR review.
