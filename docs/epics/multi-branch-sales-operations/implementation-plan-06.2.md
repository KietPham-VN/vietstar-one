# EPIC-POS-001 — Increment 06.2 implementation plan

**Status** Complete. Started 2026-12-19 after increment 06.1 closed (section 1); the backend was merged in pull
request #71 and the frontend in pull request #72 on 2026-12-19, and the owner closed the increment the same day
([06.3 plan](implementation-plan-06.3.md), section 1). Section 12 traces the acceptance criteria. Scope is the 06.2 row of the [implementation roadmap](implementation-roadmap.md), section 8: branch scope
registry, branch-scoped role assignment, working-branch selection, branch-filtered lookups with per-branch checks in
the web application, audit detail and the operational audit view, branch management and the complete isolation
harness. Stories US-POS-001 to 006, 068 and 069; decisions PTD-02, 03, 07 and PBD-33. Design rules come from
[ADR 0014](../../adr/0014-branch-scoped-authorization.md) and [ADR 0015](adr/0015-audit-record-detail.md).

## 1. Closing increment 06.1

Increment 06.1 is complete. The backend was merged in pull request #67 (`3130e7e`) and the production frontend in
pull request #68 (`a03dd1c`), both on 2026-12-18. Its [plan](implementation-plan-06.1.md) traces every criterion it
delivered (section 12) and lists the limits it carries forward (section 10). Those limits are resolved here or remain
assigned to later increments:

| 06.1 limit | Resolution |
| --- | --- |
| Global grants only; branch lookups checked at Global | This increment (sections 3 and 4) |
| Audit records without branch, outcome, reason or detail | This increment (section 5) |
| Only the shift opener sells; no line editing; no shift closing | 06.5 and 06.6a, unchanged |
| No negative-stock alert | 06.4, unchanged |

## 2. Pull requests

| Pull request | Content |
| --- | --- |
| Backend (this branch) | Scope registry, allowed-branches method, branch-filtered lookups, branch editing and deactivation, audit columns and detail, operational audit query, isolation harness, documents |
| Frontend (stacked on the backend) | Per-branch permission checks, working-branch selection, the scope selector in the access forms with role templates, branch editing, the operational audit page, E2E |
| Separate fixes | Candidate administrator bootstrap (pull request #69, already open); `/admin/users/new` and `/admin/roles/new` route defect if reproduced |

## 3. Decisions taken in this plan

Each is consistent with ADR 0014 and the business rules; the ADR records the first one in its consistency review.

1. **A fourth request kind, "any branch"** (`IAnyBranchRequest`). ADR 0014 point 3 introduces the allowed-branches
   method for "the branch picker and queries that span branches"; point 4 listed three markers. A request of the
   fourth kind is authorized when the caller holds the permission at Global or at one or more branches, and binds the
   allowed branches as its SQL filter. It is used by `ListBranches` (filtered), the operational audit list (filtered)
   and the reads of company master data below.
2. **Company master data is read from any branch, managed at Global.** The ingredient list, the company menu and
   company recipes are the same for every branch and contain no branch data. Their reads (`ListIngredients`,
   `GetMenu`, `GetRecipe`) are any-branch requests that also require one active branch among the caller's branches.
   Managing them stays Global (BR-POS-006). This resolves the 06.1 lookup limitation without a Global grant: an
   inventory employee of branch A receives stock at A with `ingredients.read` at A.
3. **Branch management is Global.** Editing, deactivating and reactivating a branch need `operations.branches.manage`
   at Global, as creating one does (permission matrix; US-POS-001, 003).
4. **Branch operating settings (US-POS-002) move to the increments that implement their effect.** Quick service is
   built in 06.6a, the receipt header and footer in 06.7 and the QR expiry in 06.6c. A setting stored before its
   behaviour exists would present an unimplemented operation as working (`AGENTS.md`, frontend rules), so the
   settings, `operations.branch_settings.update` and AC-US-POS-002-01 to 04 are delivered with those increments.
   "Branch configuration" in 06.2 is the branch's name, address and status.
5. **Text in audit detail.** ADR 0015 forbids string properties in detail. AC-US-POS-001-02 requires the values
   before and after a branch's name or address change. Detail may therefore hold one bounded text type,
   `AuditText` (at most 300 characters), for labels of company master data (branch, menu item and ingredient names
   and addresses). It is never used for people, credentials or free input from customers, and the architecture test
   still refuses `string`. ADR 0015 records this in its consistency review.
6. **Actor names through a directory port.** The audit view shows who acted. `Vietstar.Application` gains
   `IStaffDirectory` (display names by user identifier), implemented by Identity, as ADR 0012 foresaw; Operations
   never reads Identity's tables.
7. **Role templates are offered by the role form**, not seeded. They are ordinary roles an administrator creates and
   assigns (PBD-33): the form pre-fills the name and permissions of a template, and the administrator can change
   them before saving. Nothing in a live database changes until an administrator saves a role.
8. **Deactivation counts orders that have lines.** BR-POS-009 refuses deactivation while an order is unpaid or
   unfinished. An order without lines has nothing to pay or prepare and cannot be canceled until 06.5, so it does not
   block deactivation; adding a line then checks that the branch is active.
9. **Branch grants carry branch permissions only.** The branch registry refuses a Branch scope for a grant or
   role that contains an identity or catalog permission, or one of the four company-wide operations codes
   (`branches.manage`, `menu.manage`, `ingredients.manage`, `recipes.manage`). Those are checked at Global, so such a
   grant would do nothing; refusing it keeps identity administration with the Owner and Global administrators (OQ-07) and rules out
   branch-level delegation. ADR 0014 records it in its implementation review.

## 4. Branch-scoped authorization (ADR 0014, DISC-10)

| Place | Change |
| --- | --- |
| `Vietstar.Database` | `IScopeRegistry` moves here; Identity accepts Global itself and asks every registered registry about any other scope |
| `Vietstar.Identity` | `GlobalScopeOnly` is removed; `AssignRole` and `CreatePermissionGrant` consult the registries; `IAccessControl.BranchesAsync` is implemented with the existing allowed-scopes computation |
| `Vietstar.Application` | `IAccessControl.BranchesAsync(context, permission)` returns `BranchAccess` (all branches, or a list); an empty result is `PERMISSION_DENIED`. `IStaffDirectory` |
| `Vietstar.Operations` | `BranchScopeRegistry` accepts an existing, active branch for branch permissions only (`operations.*` except the company-wide codes); the fourth marker and its helper; `ListBranches` filtered |
| `contracts/proto` | Identity: the comment on scopes is corrected (no field changes). Operations: branch editing, deactivation, reactivation and the audit list |

Warehouse and Resource scopes stay refused: no registry answers for them. A host without the Operations module
(the administration CLI) refuses Branch scopes as before.

**Effect on existing data** None. No migration in Identity; stored grants, receipts, cursors and events are unchanged.
The Administrator role's Global grants keep covering every branch.

## 5. Audit extension (ADR 0015, PTD-07)

- Migration `OperationsBranchAccess` (an expansion): `audit_records` gains `branch_id`, `outcome` (default
  `succeeded`), `reason_code`, `note` (at most 200 characters) and `detail` (`jsonb`, at most 4 kB), with checks and
  the partial index by branch and time.
- `AuditLog.AppendAsync(AuditEntry)`; the two existing methods and their callers are unchanged.
- Detail types implement `IAuditDetail`; their properties are identifiers, whole-VND amounts, decimal quantities,
  integers, booleans, dates, enumerations, `AuditText` and `Change<T>` of those. An architecture test enforces it.
- Every Operations command writes its branch and the detail of ADR 0015's table (W4, section 2.3).
- `ListOperationalAudit` (any branch, `operations.audit.read`): records of `operations.*` resources, newest first,
  filtered by branch, action and time, with the keyset cursor. A branch filter outside the caller's branches is
  `PERMISSION_DENIED` (AC-US-POS-005-05); records without a branch are returned to Global holders only.
- Recording denied attempts (point 6 of the ADR) stays with 06.6b, where refunds opt in first. No 06.2 action
  demands a reason; the reason code and note are accepted by `AuditLog` and validated there.

## 6. Branch management (US-POS-001, 003)

`UpdateBranch` (name and address, with the expected version), `DeactivateBranch` and `ReactivateBranch`, all Global.
The code cannot be changed: the request has no code field. Deactivation is refused with `FAILED_PRECONDITION` while
the branch has an open shift or an order with lines that is unpaid or not fully served, and the message names the
shift or the number of orders. `GetBranchActivity` tells the screen in advance. A deactivated branch keeps its data
readable; its commands are refused with `FAILED_PRECONDITION` (the existing `BranchDirectory` checks, and adding a
line), new grants at it are refused, and existing grants stay stored. Every change is audited with the values before
and after.

## 7. Role templates (PBD-33)

The permission matrix of the [process and domain design](process-and-domain-design.md), section 11, restricted to
the codes that exist after 06.2, and for the counter and preparation roles to the codes their screens use (the 06.1
minimum sets). Templates of later increments gain their codes with those increments.

| Template | Scope | Permissions (`operations.` omitted) |
| --- | --- | --- |
| Chủ cửa hàng (Owner) | Global | every `operations.*` code |
| Quản lý chi nhánh (Branch Manager) | Branch | `branches.read`, `menu.read`, `branch_menu.manage`, `ingredients.read`, `stock.read`, `stock.receive`, `orders.read`, `orders.create`, `orders.prepare`, `payments.collect`, `shifts.read`, `shifts.open`, `reports.sales`, `audit.read` |
| Thu ngân (Cashier) | Branch | `branches.read`, `menu.read`, `shifts.read`, `shifts.open`, `orders.read`, `orders.create`, `payments.collect` |
| Pha chế (Barista) | Branch | `branches.read`, `orders.read`, `orders.prepare` |
| Nhân viên kho (Inventory Staff) | Branch | `branches.read`, `ingredients.read`, `stock.read`, `stock.receive` |

The Owner may instead hold the Administrator system role, which already receives every permission. Identity
administration stays with the Owner and Global administrators (OQ-07); no template contains an `identity.*` code.

## 8. Frontend

- `CurrentUser` keeps `can(code)` with its Global meaning and gains `canAt(code, branchId)` and
  `branchesWith(code)` (all, or a set of branch identifiers). Navigation and route guards of Operations pages open
  when the page's permissions are held at Global or at one branch; each page checks at its working branch.
- **Working branch** Each branch page (stock, stock receipt, figures, the POS) has a branch control listing the
  branches where the user holds that page's permission (active ones only where the page writes). One branch is
  selected automatically; with several, the user chooses, and the choice is kept per user in the browser
  (`core/operations/working-branch.ts`). It is revalidated on every use against the permissions and the branch list;
  a revoked, inactive or unknown branch shows a notice and the user chooses among the remaining ones
  (AC-US-POS-006-04). The server never stores it and checks every request itself. As built, the control sits on the
  page rather than in the shell: a page's branches depend on that page's permission.
- **Access forms** "Toàn hệ thống" or "Chi nhánh" with a branch picker, for roles and direct grants; Warehouse and
  Resource are not offered. The forms say that a Global grant covers every branch, including future ones.
- **Branch detail** gains editing, deactivation and reactivation for Global managers.
- **Nhật ký vận hành** (`/operations/audit`): the operational audit list with branch, action and date filters and the
  values before and after.

## 9. Test list (written before the code)

| Test | Proves |
| --- | --- |
| `ScopedGrantsTests` (Identity) | Production registers the Operations registry only; Branch (unknown), Warehouse and Resource are refused; Global grants keep their effect |
| `BranchAccessTests` (Operations, real policy) | The registry accepts an active branch and refuses an unknown or inactive one, Warehouse, Resource and non-operations codes at a branch; a role assigned at branch A works at A and is refused at B; two roles at A are a union; the same role at A and B works at both; revocation takes effect on the next request; a branch holder cannot assign or grant at B or Global; company master data is read from an active branch and managed at Global; a Global holder works everywhere |
| `AuthorizationTests` (isolation harness) | For every request: refused or excluded at another branch with the fixture unchanged; branch, resource and any-branch requests allowed at the own branch; company requests refused for a branch holder; a request without a case fails the suite |
| `BranchLifecycleTests` | Editing with version, conflict and audit before and after; deactivation waits for the open shift and unfinished orders; a deactivated branch refuses new work, keeps its history and can be reactivated; no line is added at an inactive branch; management needs Global |
| `OperationalAuditTests` | Branch, outcome, actor and typed detail stored; no typed counter text or secret in any record; branch readers see their branches only and a foreign filter is refused; a page token carries no access; pages, filters and token binding |
| `OperationsRulesTests.Audit_detail_holds_no_free_text` (architecture) | Detail types hold no `string`, `object` or collection; `AuditRecordTests` still requires every handler to append audit |
| `TransportTests.Branch_changes_and_their_audit_over_the_wire` | The new RPCs over gRPC-Web with the real policy: statuses, versions, pages, detail |
| Web unit tests | `canAt`, `branchesWith`, working-branch selection and revalidation, guards and navigation with Branch-only users, access forms with the scope selector and templates |
| E2E | S2: the owner assigns a branch-scoped role, the employee works at A and is refused at B, a branch change shows before and after in the audit page; the 06.1 flow unchanged |

## 10. Order of work

1. Documents: this plan, 06.1 closure, ADR 0015 accepted, decision register.
2. Registry and allowed-branches method (Identity and Database tests first).
3. Any-branch marker, filtered lookups, isolation harness.
4. Branch editing and lifecycle.
5. Audit columns, `AuditLog` entry, detail per command, audit query.
6. Transport and contracts; backend pull request.
7. Frontend pieces in the order of section 8; E2E and screenshots; frontend pull request.

## 11. Known limits

- Branch operating settings arrive with their behaviour (section 3, point 4).
- Denied attempts are recorded from 06.6b.
- Audit growth is estimated, not measured (ADR 0015).
- AC-US-POS-001-04 (a code change is refused) holds by contract: no request carries a code, so none can change it.
- Price changes with values before and after (AC-US-POS-068-03) arrive with menu editing in 06.3; 06.2 proves the
  mechanism on branch changes.

## 12. Acceptance traceability

PostgreSQL tests are in `tests/Vietstar.Operations.Tests` unless named otherwise; web unit tests in
`apps/web/src/app/features/operations/branch-access.spec.ts` and `features/shell/role-permissions.spec.ts`; the E2E
flow S2 is `apps/web/e2e/operations-branch-access.spec.ts` (OIDC sign-in, axe on every screen it visits).

| Criteria | PostgreSQL and transport | Web and E2E |
| --- | --- | --- |
| AC-US-POS-001-01, 001-02 | `BranchLifecycleTests.An_edit_stores_the_name_and_address_and_audits_them_before_and_after`, `TransportTests.Branch_changes_and_their_audit_over_the_wire` | S2: rename, then the audit page shows the name before and after |
| AC-US-POS-001-03, 001-05 | 06.1 tests (unchanged); `BranchLifecycleTests.Managing_a_branch_needs_the_permission_at_Global`, `AuthorizationTests.Company_only_permissions_guard_company_requests_only` | S2: the branch employee is refused `/operations/branches/new` |
| AC-US-POS-001-04 | By contract: no request carries a code (section 11) | The settings form has no code field |
| AC-US-POS-001-06 | `BranchLifecycleTests.An_edit_from_an_old_version_is_a_concurrency_conflict` | Settings form with the changed-elsewhere notice |
| AC-US-POS-003-01, 003-04 | `BranchLifecycleTests.A_deactivated_branch_accepts_no_new_work_keeps_its_history_and_can_be_reactivated`, `No_line_is_added_to_an_order_of_an_inactive_branch` | S2: deactivate and reactivate branch B |
| AC-US-POS-003-02, 003-03 | `BranchLifecycleTests.Deactivation_waits_for_the_open_shift_and_unfinished_orders` | The status panel lists the open shift and the number of open orders |
| AC-US-POS-004-01 | `BranchAccessTests.A_role_assigned_at_a_branch_works_there_and_nowhere_else` | S2: assignment at branch A shown as "A · name" |
| AC-US-POS-004-02, 004-03 | `BranchAccessTests.Roles_at_one_branch_add_up_and_a_role_at_two_branches_reaches_both` | — |
| AC-US-POS-004-04, 004-05 | `BranchAccessTests.A_grant_needs_an_active_known_branch_and_an_operations_permission`; Identity `ScopedGrantsTests` | Access forms offer Global and active branches only |
| AC-US-POS-004-06 | `BranchAccessTests.Only_what_is_held_at_a_branch_can_be_passed_on_there` | — |
| AC-US-POS-004-07 | `BranchAccessTests.A_revoked_assignment_stops_the_next_request` | S2: after removal the employee's next page is refused |
| AC-US-POS-005-01 to 005-06 | `AuthorizationTests` (isolation harness over every request), `OperationalAuditTests.A_page_token_carries_no_access`, `BranchAccessTests.Global_grants_keep_their_meaning` | `branch-access.spec.ts`: POS and stock at another branch; S2: branch B by address |
| AC-US-POS-006-01 | — (UX only) | `branch-access.spec.ts`: the only reachable branch is chosen; S2 |
| AC-US-POS-006-02 | — | The branch control lists exactly the reachable branches; the POS frame names the branch |
| AC-US-POS-006-03 | 06.1 route guards | `app-shell.spec.ts` POS route guards |
| AC-US-POS-006-04 | `BranchAccessTests.A_revoked_assignment_stops_the_next_request` | The unavailable-branch notice; S2 revocation |
| AC-US-POS-068-01, 068-02 | `OperationalAuditTests.Each_operation_records_its_branch_outcome_and_typed_detail`; `AuditRecordTests` (every handler appends) | — |
| AC-US-POS-068-03 | Branch changes: `BranchLifecycleTests` (prices arrive in 06.3, section 11) | S2 audit page |
| AC-US-POS-068-06 | `OperationalAuditTests.The_trail_holds_no_free_text_typed_at_the_counter`, `OperationsRulesTests.Audit_detail_holds_no_free_text` | — |
| AC-US-POS-068-08 | `OperationalAuditTests.A_branch_reader_sees_its_branches_only`, `Pages_follow_each_other_and_filters_bind_the_token` | `branch-access.spec.ts`: the audit page offers own branches and names another as not found |
| PBD-33 role templates | — | `role-permissions.spec.ts` (each template opens exactly its pages, at Global and at a branch); S2 creates a role from "Nhân viên kho" |
