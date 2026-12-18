# EPIC-POS-001 — Increment 06.1 implementation plan

**Status** Approved for the backend on 2026-12-18; the production frontend waits for the owner's review of the
reference screens. Scope is section 9 of the [implementation roadmap](implementation-roadmap.md); this plan does not
widen it. Design rules come from [ADR 0012](../../adr/0012-operations-module-boundary.md),
[ADR 0013](../../adr/0013-decimal-quantities-and-costs.md) and [ADR 0014](../../adr/0014-branch-scoped-authorization.md).

## 1. Scope

The slice proves one coffee sale end to end: branch, beverage, ingredients, recipe, receipt, shift, takeaway order,
cash payment, preparation consumption, and one figures view. The acceptance criteria are those listed in roadmap
section 9.1.

Not in 06.1, by the owner's direction of 2026-12-18: costing (average cost, cost of goods, profit), QR payments,
refunds, printing, promotions, the full reports, branch-scoped grants (06.2), audit detail columns (06.2), modifiers,
branch prices, dine-in and delivery. No cost or profit figure is computed or shown; the receipt's entered unit cost is
stored as entered.

## 2. Branches and pull requests

| Branch | Content | Pull request |
| --- | --- | --- |
| `claude/vietstar-multibranch-sales-ops-5eb6c9` | The specification, discovery, accepted ADRs 0012 to 0014 and this plan | Documentation only |
| `claude/operations-06.1-slice` (from the documentation commit) | The backend slice; later the frontend after the screen review | Implementation |

Nothing is merged, pushed to `main` or deployed without the owner's approval.

## 3. Module layout

`src/Vietstar.Operations` (rank 4, references `Vietstar.Database` only):

| Area | Owns tables | Use cases in 06.1 |
| --- | --- | --- |
| `Branches` | `operations_branches` | `CreateBranch`, `ListBranches` |
| `Menu` | `operations_menu_categories`, `operations_menu_items`, `operations_menu_variants`, `operations_branch_menu_items` | `CreateMenuCategory`, `CreateMenuItem`, `GetMenu`, `ListBranchMenuItem`, `GetBranchMenu`; the internal `MenuCatalog` service |
| `Inventory` | `operations_ingredients`, `operations_stock_movements`, `operations_stock_balances` | `CreateIngredient`, `ListIngredients`, `ReceiveStock`, `ListStockBalances`, `ListStockMovements`; the internal `StockLedger`, `IngredientCatalog` and `StockViews` services |
| `Recipes` | `operations_recipes`, `operations_recipe_lines` | `PublishRecipe`, `GetRecipe`; the internal `RecipeBook` service |
| `Shifts` | `operations_shifts`, `operations_shift_participants`, `operations_cash_entries` | `OpenShift`, `GetCurrentShift`; the internal `CashLedger` and `ShiftGate` services |
| `Sales` | `operations_orders`, `operations_order_lines`, `operations_order_counters` | `CreateOrder`, `AddOrderLine`, `StartLinePreparation`, `MarkLinePrepared`, `MarkLineServed`, `GetOrder`, `ListActiveOrders`; the internal `SalesBook` service |
| `Payments` | `operations_payments` | `CollectCashPayment` |
| `Reporting` | none | `GetDailyFigures` |

Shared module code (`Operations` root): `OperationsAccess` (scope markers and authorizer helpers), `BusinessDate`,
the value types `Quantity`, `UnitCost`, `BaseUnit`, `EnteredUnit`, and `OperationsPermissions`.

## 4. Data design

- Every table holding branch data has `branch_id uuid NOT NULL` with a foreign key to `operations_branches`.
- Money is `bigint` whole VND. Quantities are `numeric(18,3)`, unit costs `numeric(18,6)` (ADR 0013).
- Optimistic versions (`version bigint`) on branches, menu rows, ingredients, orders and lines.
- Constraints that must never break: `operations_branches.code` unique; one open shift per branch (partial unique
  index); one succeeded payment per order (partial unique index); order number unique per branch; ticket unique per
  branch and business date; line quantity 1 to 99; stock movement quantity non-zero; a balance row per branch and
  ingredient.
- Business date (`date`) is stored on shifts, orders, served lines and payments when the event happens.
- One EF migration, classified as an expansion: new tables only, nothing existing changes.

## 5. Transactions and concurrency

| Command | Lock and check | Effects in the same transaction |
| --- | --- | --- |
| `OpenShift` | Branch row `FOR UPDATE`; refuse when an open shift exists (`CONFLICT`) | Shift, opener as participant, opening cash entry, audit |
| `CreateOrder` | Shift gate: an open shift at the branch in which the caller participates (`FAILED_PRECONDITION`) | Order number from the branch counter, ticket from the daily counter (atomic upserts), audit |
| `AddOrderLine` | Order row `FOR UPDATE`; unpaid; variant sellable at the branch (`FAILED_PRECONDITION`) | Line with server price and stored names, order total, audit |
| `StartLinePreparation` | Conditional update `status = 'created'` on the line; zero rows is `FAILED_PRECONDITION` | Recipe resolved, one movement per recipe line, balances updated in ingredient order, audit |
| `CollectCashPayment` | Order row `FOR UPDATE`; unpaid; received ≥ total; shift gate | Payment, order paid, cash-sale entry, audit |
| `ReceiveStock` | none beyond the ledger | Movement, balance upsert, audit |

Every command is idempotent through the pipeline's receipt, and every handler appends its audit record with
`AuditLog` (ADR 0008). The branch of a resource is read inside the transaction by the authorizer (ADR 0014).

## 6. Permissions in 06.1

`operations.branches.read`, `operations.branches.manage`, `operations.menu.read`, `operations.menu.manage`,
`operations.branch_menu.manage`, `operations.ingredients.read`, `operations.ingredients.manage`,
`operations.recipes.read`, `operations.recipes.manage`, `operations.stock.read`, `operations.stock.receive`,
`operations.orders.read`, `operations.orders.create`, `operations.orders.prepare`, `operations.payments.collect`,
`operations.shifts.read`, `operations.shifts.open`, `operations.reports.sales`. They are added to Identity's central
list; codes for later increments are added with those increments.

## 7. Test list (written before the code)

| Test class | Proves |
| --- | --- |
| `ValueTypeTests` | 0.1 kg × 3 is exactly 300 g; more than three base decimals is refused; canonical forms are scale-free |
| `BusinessDateTests` | UTC 16:59:59 and 17:00:00 fall on two dates; equals PostgreSQL's `AT TIME ZONE` |
| `BranchTests` | AC-US-POS-001-01, 001-03; denial without the permission |
| `MenuTests` | AC-US-POS-007-01, 007-02, 007-04, 009-01, 009-07, 010-01 |
| `InventoryTests` | AC-US-POS-011-01, 012-01, 012-05, 018-03, 018-04, 018-06, 018-08, 022-02 to 022-05 |
| `RecipeTests` | AC-US-POS-013-01 (without packaging by service mode), 013-04, 013-05 |
| `ShiftTests` | AC-US-POS-050-01, 050-02, 050-03 (two concurrent openings), 050-05 |
| `OrderTests` | AC-US-POS-027-01, 027-02, 027-04, 027-08, 028-01 (without modifier), 028-02, 028-03, 028-04, 028-06, 010-04 |
| `PreparationTests` | AC-US-POS-030-01 (quantities), 030-02, 030-03, 030-04 (concurrent), 030-05, 030-07, 030-10; 031-01, 031-03 |
| `CashPaymentTests` | AC-US-POS-041-01 to 041-05, 041-07, 041-08 |
| `FiguresTests` | The demonstration of roadmap section 9.2; every total equals the sum of its listed transactions (066-01) |
| `AuthorizationTests` | Every request denied without its permission; unknown resources give `PERMISSION_DENIED` to non-Global callers; audit records written once per command and none on rollback (068-01, 068-02) |
| Architecture tests | Area rule; one scope marker per Operations request; `operations.*` constants in the central list; no `double` or `float` in the module |
| Migration tests | The new migration is an expansion; model and migrations agree (existing tests) |

Tests run on a disposable PostgreSQL container (the image pinned in `infra/config/images.json`), never on DEV or
DEMO. The identity suite runs with its own disposable Keycloak container.

## 8. Order of work

1. Module skeleton, value types, business date, registration in every place ADR 0012 lists, the architecture tests.
2. Branches, menu, ingredients, recipes.
3. Stock receipt and ledger; shift opening; order and lines; preparation; cash payment.
4. Daily figures query.
5. Contracts `vietstar.operations.v1`, gRPC transport, generated TypeScript client.
6. Checks: build with warnings as errors, format, `task check:architecture`, Operations, Foundation, Migrations,
   Catalog, Hosts and Architecture tests, the identity suite; `task verify` parts that apply.
7. Production frontend only after the owner approves the reference screens.

## 9. Reference screens

Four static reference screens built from the design tokens and the proposed POS section
([W8](discovery/w8-pos-design-requirements.md)): the order screen (landscape counter tablet), cash payment, the
preparation list, and opening a shift. They are visual references for the owner's review, never code to paste
(`AGENTS.md`). They show only the slice's capabilities and no cost or profit figure. They are in
[reference-screens](reference-screens/README.md), waiting for the owner's review. The production screens are not built
before that review.

## 10. Known limits carried to later increments

- Audit records hold actor, action, entity and time; the branch and reason columns arrive in 06.2 (ADR 0015).
- Only Global grants exist until 06.2, so the slice is used by Global-scope staff; the authorizers already check at
  the branch.
- Only the shift opener participates in a shift until joining arrives (06.5).
- A negative balance is stored and shown; the alert arrives in 06.4.
