# ADR 0014 — Branch-scoped authorization

**Status** Accepted, 2026-12-18. The owner approved the direction and the authorizer pattern on 2026-12-18 subject to
a final consistency review, recorded below. Proposed during the discovery of EPIC-POS-001 (W3); settles PTD-02 and
PTD-03. Completes what ADR 0003 left for "the branch and warehouse registries". Points 2, 3 and 8 are built in
increment 06.2; increment 06.1 uses points 4 and 9 with Global grants only. The implementation review of 2026-12-19
(below) adds a fourth request kind and limits branch grants to operations permissions.

## Context

ADR 0003 designed scopes (Global, Branch, Warehouse, Resource) and stated that production refuses non-global grants
until a registry exists. The evidence is in the
[discovery paper](../epics/multi-branch-sales-operations/discovery/w3-branch-scoped-authorization.md). In short:

- Evaluation already supports the Branch scope. A grant covers a resource when the grant is Global or names the same
  scope (`src/Vietstar.Identity/Domain/Grants.cs`, `Covers` and `ResourceScopes.IsCoveredBy`). A request checked at
  Global is covered by a Global grant only: a Branch grant never satisfies it.
- A permission code missing from the central list is refused after authentication (`AccessControl.cs`), and
  `IAccessControl` checks run inside the command's transaction against live grants, never token claims.
- The only gate on creating scoped grants is `GlobalScopeOnly`, consulted when a role is assigned or a permission
  granted (`AssignRole.cs`, `CreatePermissionGrant.cs`). Its contract `IScopeRegistry` sits inside Identity, where
  another module cannot implement it.
- Other modules can check a permission at a scope, but cannot ask "in which branches does the caller hold it".

## Decision

1. **The Branch scope is enabled. Warehouse and Resource stay refused.**
2. **The registry contract moves to `Vietstar.Database`** (it takes a `DatabaseSession`). Identity accepts Global
   itself and asks the registered registries about any other scope. `Vietstar.Operations` registers the registry for
   branches: a branch is accepted when it exists and is active. `GlobalScopeOnly` is removed. A host without the
   Operations module refuses Branch scopes, as today.
3. **`IAccessControl` gains one method**: the branches in which the caller holds a permission, either "all" (a Global
   grant) or a list of identifiers; an empty result is `PERMISSION_DENIED`. It serves the branch picker and queries
   that span branches, which bind it as a SQL filter. Every other request names one branch and uses the existing
   check at that branch.
4. **Every request of the Operations module declares its scope** by exactly one of three marker interfaces:
   - *names a branch*: the authorizer checks the permission at `AccessScope.Branch(id)`;
   - *names a resource of a branch* (an order, a line, a shift): the authorizer reads the resource's stored branch
     inside the transaction and checks there. A branch identifier sent by the client is never used for this check;
   - *company-wide* (company master data, cross-branch lists): checked at `AccessScope.Global`.
   An architecture test requires exactly one marker per request and a non-null `branch_id` on every table that holds
   branch data.
5. **Unknown resources fail closed without leaking.** When the resource named by a request does not exist, the
   authorizer checks the permission at Global. A Global holder then gets `NOT_FOUND` from the handler; anyone else
   gets `PERMISSION_DENIED`, the same answer as for a resource of a branch they cannot reach (BR-POS-005). An unknown
   branch is handled the same way.
6. **An employee's branches are their grants** (PTD-03): a role assignment or grant at a Branch scope. There is no
   separate staff-assignment table and no "current branch" on the server; the browser sends the branch with each
   request.
7. **Identity administration stays Global.** A branch manager does not assign roles in the MVP (OQ-07); nothing new
   enforces this, because identity reads and administration already require Global.
8. **The web application** offers "Toàn hệ thống" and "Chi nhánh" in the two access forms, checks permissions per
   branch on branch screens, and derives the working-branch list from the effective permissions it already receives.
   The access forms say that a Global grant covers every branch, including branches created later.
9. **Branches are deactivated, never deleted.** Grants of an inactive branch stay stored; new ones are refused; the
   module refuses commands on an inactive branch with `FAILED_PRECONDITION` and keeps its data readable.

## What a Global grant means

A Global grant of an `operations.*` permission is deliberate company-wide access: it covers every branch, current and
future. The Administrator role receives every permission of the central list on each permission sync, so an
administrator can act in every branch; that is the owner's role. No other role receives an `operations.*`
permission unless an administrator grants it. A Global grant can never be acquired through a branch: Branch grants
cover only their branch, a company-wide request is checked at Global, and identity administration is Global only.

## Consequences

- No migration in Identity and no change to stored grants: existing Global grants and the Administrator role keep
  their exact effect.
- Branch scoping is enforced on the backend in three places: the authorizer of every request (point 4), the SQL filter
  of every list (point 3), and the stored branch of every row (`branch_id NOT NULL`). The browser's branch choice is
  only an input to those checks.
- The assertion in `ScopedGrantsTests` that production accepts only the Global scope is replaced in 06.2 by
  assertions for an active, an unknown and an inactive branch and for the two scopes that stay refused.

## Evidence

- `ScopedGrantsTests.Scoped_grants_filter_rows_and_counts_in_sql` already exercises a Branch grant end to end with a
  fixture registry: visibility, pagination, denial without grants, Global coverage, and refusal of an unknown branch.
- `DomainTests.cs` asserts that Global covers a Branch.

## Alternatives rejected

- **An employee-to-branch table checked beside PBAC**: a second authorization system (against CBD-25).
- **Adapting the registry in each host**: three composition roots to keep in step.
- **Identity reading the Operations tables**: crosses the module boundary.
- **Trusting the branch the client sends for resource requests**: a caller could name their own branch and someone
  else's order.

## Final consistency review, 2026-12-18

| Requirement | Result |
| --- | --- |
| Authorization fails closed | Exactly one authorizer per request (existing test); unknown codes, unknown resources and inactive branches are refused (points 4, 5, 9) |
| Global grants do not create unintended branch access | Section "What a Global grant means"; Branch grants never satisfy a company-wide check |
| Branch scoping enforced on the backend | Authorizer, SQL filter and stored branch (Consequences); the client's branch is never trusted for a resource |
| Re-checked on replay | The pipeline authorizes before returning a stored receipt (ADR 0008), so a revoked grant stops a replay |

## Implementation review, increment 06.2, 2026-12-19

Building points 2, 3 and 8 settled two questions the decision left open. Neither adds a parallel access system.

1. **A fourth request kind: any branch.** Point 4 named three kinds. A Cashier needs the menu, a Barista the recipe of
   the line they prepare and Inventory Staff the ingredient list, all company master data that point 4 checked at
   Global; the owner's direction for 06.2 is that a branch employee works without unnecessary Global permissions. An
   *any-branch* request (`IAnyBranchRequest`) passes when the caller holds the permission at Global or at least one
   **active** branch, and then either filters its rows by those branches in SQL (`ListBranches`,
   `ListOperationalAudit`) or returns company data that is the same for every branch (`ListIngredients`, `GetMenu`,
   `GetRecipe`). Changing company master data stays Global. The architecture test now accepts exactly one of four
   markers; the isolation harness proves each kind at a foreign branch and at the caller's own branch.
2. **Branch grants carry branch permissions only.** The branch registry accepts a Branch scope only when every
   permission of the grant, or of the role being assigned, is an `operations.*` code other than the four company-wide
   ones (`branches.manage`, `menu.manage`, `ingredients.manage`, `recipes.manage`). Identity, catalog and company-wide
   permissions are checked at Global, so a branch grant of them would do nothing except mislead the person reading the
   access list; refusing them keeps point 7 (identity administration stays Global) visible in the data and rules out
   branch-level delegation. A test keeps the company-wide codes on company-wide requests only.
3. **Point 9 in detail.** Deactivation, reactivation and editing are company-wide requests under
   `operations.branches.manage`. Deactivation is refused while the branch has an open shift or an order with lines
   that is unpaid or has a line not served (BR-POS-009); an order without lines blocks nothing, so adding a line
   checks the branch too. Every command that starts new work at a branch refuses an inactive branch with
   `FAILED_PRECONDITION`; reads keep working.

| Requirement | Result |
| --- | --- |
| Branch A cannot read or change branch B | `AuthorizationTests.Every_request_stays_inside_the_branches_of_its_grants` runs every request of the module at a foreign branch (all refused or excluded, the fixture unchanged) and at the caller's branch |
| Company-wide codes stay company-wide | `AuthorizationTests.Company_only_permissions_guard_company_requests_only` |
| Lists and lookups follow the grants | `BranchAccessTests`; `OperationalAuditTests.A_branch_reader_sees_its_branches_only` |
| Branch grants never become Global | `BranchAccessTests.Company_master_data_is_read_from_an_active_branch_and_managed_globally`; company-wide requests check Global only |
| Unknown, inactive or unauthorized branches fail closed | `BranchAccessTests.A_grant_needs_an_active_known_branch_and_an_operations_permission`; `BranchLifecycleTests` |
| Global grants keep their meaning | `BranchAccessTests.Global_grants_keep_their_meaning`; existing Identity and Catalog suites unchanged |
