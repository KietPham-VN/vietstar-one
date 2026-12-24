# EPIC-POS-001 — Increment 06.1 implementation plan

**Status** Complete, 2026-12-19. The backend was merged in pull request #67 and the production frontend in pull
request #68 (`a03dd1c`); the owner closed the increment when starting 06.2. The criteria are traced in section 12;
the limits it leaves are listed in section 1 of the [06.2 plan](implementation-plan-06.2.md). Scope is section 9 of the [implementation roadmap](implementation-roadmap.md); this plan does not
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
| `claude/operations-06.1-slice` (from the documentation commit) | The backend slice and the reference screens | Implementation, merged as #67 |
| `claude/operations-06.1-frontend` (from `main` after #67) | The production frontend, the POS conventions in `DESIGN.md` and the design tokens, the E2E demonstration | Implementation |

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

### Minimum permission sets per role

The smallest sets with which each role does its 06.1 work through the production screens. Each set includes the reads
its pages make, which `core/routing/staff-routes.ts` lists and `features/shell/role-permissions.spec.ts` checks: the role's pages
open (with the read-only lists its lookups also open, such as the branch list), every other Operations page is
refused by navigation and by direct address, and each code either opens one of its pages or serves an action inside
one (open a shift, take cash, list an item on the branch menu). They describe roles an administrator creates; nothing
seeds them.

| Role | Work pages | Permissions |
| --- | --- | --- |
| Cashier (Thu ngân) | `/pos`, `/pos/:branch` (open the shift, sell, take cash) | `branches.read`, `menu.read`, `shifts.read`, `shifts.open`, `orders.read`, `orders.create`, `payments.collect` |
| Barista (Pha chế) | `/pos`, `/pos/:branch/preparation` | `branches.read`, `orders.read`, `orders.prepare` |
| Inventory staff (Nhân viên kho) | `/operations/stock`, `/operations/stock/receive` | `branches.read`, `ingredients.read`, `stock.read`, `stock.receive` |
| Branch manager (Quản lý chi nhánh) | `/operations/branches`, `/:code` (list items on the branch menu), `/operations/stock` with the source orders, `/operations/figures` | `branches.read`, `menu.read`, `branch_menu.manage`, `stock.read`, `orders.read`, `reports.sales` |

All codes carry the `operations.` prefix. The cashier needs `shifts.open` because only the opener of a shift sells in
it until joining arrives (06.5). Company master data (`branches.manage`, `menu.manage`, `ingredients.manage`,
`recipes.manage`) belongs to none of these roles.

### Global grants only until 06.2

Only Global grants can be assigned in 06.1 (`GlobalScopeOnly` refuses any other scope), and a Global grant covers
every branch, current and future ([ADR 0014](../../adr/0014-branch-scoped-authorization.md), "What a Global grant
means"). The sets above are therefore company-wide in 06.1. The branch lookups the branch pages make are company-wide
too: `ListBranches` and `ListIngredients` are checked at Global, so a Branch grant could not load the counter, the
preparation board, stock, receiving or figures even where one existed.

- **Do not give these roles to an employee who must be restricted to one branch in a live environment**, and never grant
  Global permissions to such an employee as a workaround. Until 06.2 they are for the owner, company-wide staff, a
  single-branch shop, and the candidate and test environments.
- Authorization stays fail-closed: the web application counts Global grants only (`hasGlobalPermission`), so a Branch
  grant opens no page, and the server refuses a branch it does not cover (`OperationsAccess`).
- Branch-filtered lookups, Branch-scoped grants and cross-branch authorization arrive together in 06.2 under DISC-10
  and ADR 0014: the branch list from the method of point 3, per-branch checks in the web application (point 8), and a
  decision on how branch staff read company master data such as the ingredient list, which receiving needs and ADR 0014
  still checks at Global.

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
| `AuthorizationTests` | Every request denied without its permission; a grant at another branch reaches no request, and a Branch grant loads no company-wide lookup; unknown resources give `PERMISSION_DENIED` to non-Global callers; audit records written once per command and none on rollback (068-01, 068-02) |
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
7. Production frontend after the owner approved the reference screens (done; section 11).

## 9. Reference screens

Four static reference screens built from the design tokens and the proposed POS section
([W8](discovery/w8-pos-design-requirements.md)): the order screen (landscape counter tablet), cash payment, the
preparation list, and opening a shift. They are visual references for the owner's review, never code to paste
(`AGENTS.md`). They show only the slice's capabilities and no cost or profit figure. They are in
[reference-screens](reference-screens/README.md). The owner approved them on 2026-12-18 together with the add-item
sheet, the POS typography and 44 px minimum targets, the tokens `pos-gap` 8 px, `pos-tile` 96 px and `pos-key` 64 px,
the [configuration and navigation proposal](reference-screens/configuration-and-navigation.md) and its Vietnamese
permission labels. Desktop and landscape tablet are the primary layouts and portrait tablet is fully supported; the
counter device is not chosen, so nothing assumes particular hardware.

## 10. Known limits carried to later increments

- Audit records hold actor, action, entity and time; the branch and reason columns arrive in 06.2 (ADR 0015).
- Only Global grants exist until 06.2, so the slice is used by Global-scope staff; the authorizers already check at
  the branch. Branch-restricted employees get no Operations role in a live environment until then (section 6, "Global
  grants only until 06.2").
- Only the shift opener participates in a shift until joining arrives (06.5).
- A negative balance is stored and shown; the alert arrives in 06.4.
- **An order line cannot be changed or removed once added.** The add-item sheet confirms size, quantity and note
  before the line is sent and says so, and a double tap sends one line, but a wrong line stays on the order: the
  only way out in 06.1 is not to collect payment for it. Editing and canceling lines (US-POS-029, 06.5) **must be
  delivered before any operational rollout**.
- A shift cannot be closed, and the drawer is not counted at the end of a shift (06.6a).
- Figures are not refreshed while the page is open; the preparation list polls every 10 seconds.

## 11. Production frontend

Screenshots of every screen at the three sizes are in [production-screens](production-screens/README.md). Built on
`apps/web` with the existing conventions: standalone components, signals, NG-ZORRO per component, the shared
UI, the generated `vietstar.operations.v1` clients (exported from `@vietstar/api-client/operations/*`), and the
loading, empty, error, permission-denied and session-expired states on every screen.

| Area | Routes | Notes |
| --- | --- | --- |
| Shop set-up (`features/operations`) | `/operations/branches`, `/new`, `/:code`; `/operations/menu`, `/menu/items/new`; `/operations/ingredients`; `/operations/recipes`, `/:variantId`; `/operations/stock`, `/stock/receive`; `/operations/figures` | In the staff shell, in two navigation groups ("Bán hàng & vận hành", "Thiết lập cửa hàng"), each entry behind its read permission. Decimals are typed with a comma (`0,018 kg`), converted to exact thousandths in the browser and shown from the server's values |
| POS (`features/pos`) | `/pos` (branch and mode), `/pos/:branch` (open shift, then the order screen), `/pos/:branch/preparation` | Outside the shell in the `vs-pos` scale (`DESIGN.md` "POS screens"). The order is created with its first line and its id kept in the address, so a reload continues it |

- **Server-authoritative.** Prices, line amounts, totals, the amount due, change, stock and figures are always the
  server's. The cash dialog shows the change it expects only as a check value, labelled as such, and replaces it with
  the server's change after confirmation.
- **No duplicates.** Every command carries an idempotency key, kept across a transient failure and renewed for a new
  intent, also through a closed and reopened dialog or sheet; buttons are disabled and `aria-busy` while their command
  runs. A double tap on "add" sends one line; a lost answer to "start preparation" is retried with the same key and
  consumes the recipe once (E2E). The keys live in the POS session, so a screen replaced after a failed reload keeps them.
  A payment whose answer was lost leaves the order shown as paid with "Xem lại lần thu tiền", which sends it again
  with its key and shows the server's change without collecting twice (E2E). An answer about an order never replaces a
  newer one (by its version).
- **Routine sale.** A tile with one size, or a size chip on a tile, opens the sheet with that size chosen and quantity
  1, so a routine sale is two taps. The focus starts on the chosen size, or on the heading, not on the add button
  (issue #110, which replaces the first version's "one tap and Enter"): an Enter held or repeated from the tile adds
  nothing, and neither does the second click of a double tap. A tile with several sizes and no chip chosen does not
  guess a size.
- **Reference amount.** The sheet shows "Tạm tính", the unit price of the size and its modifiers times the quantity,
  labelled as a reference (owner's decision of 2026-12-24, [decision register](decision-register.md)). It is not sent:
  the request holds the size, modifiers, quantity and note, and the server prices the line (BR-POS-022).
- **Permissions.** The 18 `operations.*` codes have Vietnamese labels and group names in the role editor. A user
  without them sees no Operations entry and gets the permission-denied page at their addresses. A page is offered
  only to a user who also holds the reads it makes (`core/routing/staff-routes.ts`): the counter needs
  `operations.branches.read`, `operations.shifts.read`, `operations.menu.read` and `operations.orders.read` besides
  `operations.orders.create`; figures and stock need `operations.branches.read`; recipes need
  `operations.menu.read`. Section 6 gives the minimum set of each role; the E2E cashier role holds all of these.
- **Server unreachable.** The POS shows a persistent banner "Mất kết nối máy chủ. Thao tác vừa rồi chưa được xác nhận;
  làm lại sẽ không bị ghi trùng." with a retry. W8's wording "Chưa có gì được lưu" is not used: when only the answer
  is lost the server did save, and the retry returns that result.

## 12. Acceptance traceability

Every criterion of roadmap section 9.1 with the test that proves it. PostgreSQL tests are in
`tests/Vietstar.Operations.Tests` (classes named), the E2E flow is `apps/web/e2e/operations-sales.spec.ts` (OIDC
sign-in, axe on every screen, desktop 1280×800, landscape tablet 1024×768, portrait tablet 768×1024).

| Step | Criteria | PostgreSQL | Through the production screens (E2E) |
| --- | --- | --- | --- |
| 1. Branch | AC-US-POS-001-01, 001-03 | `BranchTests` | Branch created at `/operations/branches/new` with a run-unique code |
| 2. Beverage | AC-US-POS-007-01, 007-02, 007-04; 009-01, 009-07; 010-01, 010-04 | `MenuTests`, `OrderTests` | Category, item with size M at 29.000, listed at the branch only once its recipe exists; the POS shows only listed items |
| 3. Ingredients | AC-US-POS-011-01; 012-01, 012-05 | `InventoryTests`, `ValueTypeTests` | Four ingredients in g, ml and pieces; quantities typed in kg and l |
| 4. Recipe | AC-US-POS-013-01, 013-04, 013-05 | `RecipeTests` | Recipe published with 0,018 kg, shown back as 18 g (DISC-07 decimal round trip) |
| 5. Receive | AC-US-POS-018-03, 018-04, 018-06, 018-08; 022-02 to 022-05 | `InventoryTests`, `PreparationTests` | 5 kg, 2 l, 10 kg, 100 pieces with unit costs; balances 5.000 g, 2.000 ml, 10.000 g, 100 cái; movements listed per ingredient, filtered by type and period; a consumption opens to its order and line |
| 6. Shift | AC-US-POS-050-01, 050-02, 050-03, 050-05 | `ShiftTests` | Shift opened with 500.000 from the number pad; a second screen's opening refused |
| 7. Order | AC-US-POS-027-01, 027-02, 027-04, 027-08; 028-01 to 028-04, 028-06 | `OrderTests` | 2 × M, "Tạm tính" 58.000 as a reference and total 58.000 from the server; one line after a double tap; the order survives a reload |
| 8. Cash payment | AC-US-POS-041-01 to 041-05, 041-07, 041-08 | `CashPaymentTests` | 100.000 received, server change 42.000; figures before preparation: booked 58.000, collections 58.000, prepayments 58.000, gross sales 0, drawer 558.000 |
| 9. Consume | AC-US-POS-030-01, 030-02, 030-03, 030-04, 030-05, 030-07, 030-10; 031-01, 031-03 | `PreparationTests` | Start preparation with a lost answer and a retry: balances 4.964 g, 1.940 ml, 9.700 g, 98 cái and four consumption movements, not eight; prepared and served |
| 10. Figures | AC-US-POS-062-05; 066-01 | `FiguresTests` | Gross sales 58.000, prepayments 0, collections 58.000, drawer 558.000; served lines and collections open to the order `CODE-0001`; bookings, sales and collections in separate panels |
| Cross-cutting | AC-US-POS-068-01, 068-02 | `AuthorizationTests` | — |
| | AC-US-POS-069-01, 069-02 | Every existing suite unchanged | The whole E2E suite, the website project, the public bundle check and the SSR smoke pass |
| | AC-US-POS-069-04 | Migration tests (#67) | — |
| | AC-US-POS-069-05 | — | A user without `operations.*` sees no Operations entry and is refused at `/pos` and `/operations/*`; with "Xem chi nhánh" and "Xem đơn hàng" only, the POS entry appears but selling and set-up stay refused |
| | AC-US-POS-070-01 to 070-03 | `AuthorizationTests` (a replay writes nothing), `PreparationTests` (a repeated start deducts nothing more) | Lost answer: banner shown, card kept, retry with the same key takes effect once; nothing is queued |
| | AC-US-POS-005-06 | `OrderTests` (for the requests that exist) | — (branch-scoped grants arrive in 06.2) |

Unit tests in `apps/web` cover the decimal parsing and formatting, the cash pad and quick amounts, the size default,
the search, the preparation list merge, the recipe draft checks, the menu item checks and the figure rows.
