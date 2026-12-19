# 06.1 configuration screens and navigation (proposal)

**Status** Proposal for the owner's review, 2026-12-18, together with the POS reference screens ([README](README.md)).
Nothing here is built yet.

This proposal covers the screens needed to run the roadmap's §9.2 demonstration end to end without touching the
database: branch, menu, ingredients, recipes, stock receipts, stock and the daily figures. Only the counter screens
use the POS scale (W8). Everything else is an ordinary staff screen in the compact scale, built from what the
application already has:

- the shell and its sidebar (`features/shell/navigation.ts`);
- `PageHeader`, `nz-table` with the cursor footer, and `FormFieldFrame` forms;
- `ConfirmDialog` and the loading, empty, error, permission-denied and session-expired states (`shared/ui`);
- the staff route table with one permission per route (`core/routing/staff-routes.ts`).

The existing product pages are the model: a list page, a separate create page, and a detail page.

## 1. Navigation

Two new sidebar sections. Each item is shown only to holders of its permission. As now, this is a UX check only; the
server authorizes every call. Until 06.2 only Global grants exist, so the existing `hasGlobalPermission` check is
enough. When branch-scoped grants arrive in 06.2, the check becomes "held at any scope".

| Section | Item | Route | Permission |
| --- | --- | --- | --- |
| Bán hàng & vận hành | Bán hàng (POS) | `/pos` | `operations.orders.create` |
| | Pha chế | `/pos/:branch/preparation` (reached from `/pos`) | `operations.orders.prepare` |
| | Doanh thu trong ngày | `/operations/figures` | `operations.reports.sales` |
| | Tồn kho | `/operations/stock` | `operations.stock.read` |
| Thiết lập cửa hàng | Chi nhánh | `/operations/branches` | `operations.branches.read` |
| | Thực đơn | `/operations/menu` | `operations.menu.read` |
| | Nguyên liệu | `/operations/ingredients` | `operations.ingredients.read` |
| | Công thức | `/operations/recipes` | `operations.recipes.read` |

The dashboard gains the same destinations as quick links. Quick search gains "Nhập kho", "Thêm món" and "Thêm chi
nhánh".

**The POS frame** opens from "Bán hàng (POS)" and leaves the shell: no sidebar, the 48 px POS bar, and "Thoát POS"
back to the dashboard.

- `/pos` lists the active branches. If there is exactly one, it goes straight to `/pos/:branch` (the branch code,
  for example `/pos/Q1`), so a counter device can bookmark its branch.
- `/pos/:branch` shows the opening-shift screen while no shift is open, and the order screen once one is.
- `/pos/:branch/preparation` is the preparation list.
- The POS bar switches between "Bán hàng" and "Pha chế" for users holding both permissions.

## 2. Configuration screens (compact scale)

Every screen shows only actions the 06.1 backend implements. Nothing can be edited or deactivated yet, so no screen
shows those actions.

| Screen | Contents | Calls |
| --- | --- | --- |
| **Chi nhánh** `/operations/branches` | Table: code (mono), name, address, status tag. "Thêm chi nhánh" opens the create page | `ListBranches` |
| **Thêm chi nhánh** `/operations/branches/new` | Form: code (2–10 capitals or digits), name, address. The time zone is shown read-only (Giờ Việt Nam, UTC+07:00) | `CreateBranch` |
| **Chi nhánh Q1** `/operations/branches/:code` | Details, then "Thực đơn tại chi nhánh": every company item with its sizes and a status, "Đang bán" or "Chưa bán". An item whose sizes all have recipes offers "Bán tại chi nhánh". Otherwise the action is disabled with "Cỡ L chưa có công thức" and a link to the recipe | `ListBranches`, `GetMenu`, `GetBranchMenu`, `GetRecipe` per size, `ListBranchMenuItem` |
| **Thực đơn** `/operations/menu` | Categories as table groups, then items with their sizes and default prices. "Thêm danh mục" is a one-field `nz-modal`. "Thêm món" opens the create page | `GetMenu`, `CreateMenuCategory` |
| **Thêm món** `/operations/menu/items/new` | Category, name, and 1 to 10 sizes (name and price). "Một cỡ" hides the size name | `CreateMenuItem` |
| **Nguyên liệu** `/operations/ingredients` | Table: name, base unit (g, ml, cái), status. "Thêm nguyên liệu" is an `nz-modal` with name and base unit; the unit is fixed after creation, and the modal says so | `ListIngredients`, `CreateIngredient` |
| **Công thức** `/operations/recipes` | Table of every size: item, size, recipe status ("Phiên bản 2" or "Chưa có"). A row opens the editor | `GetMenu`, `GetRecipe` per size |
| **Công thức: Cà phê sữa đá · M** `/operations/recipes/:variantId` | The current version read-only, then "Ban hành phiên bản mới": lines of ingredient, quantity and unit (only units that convert to the ingredient's base unit: g or kg, ml or l, cái). A new version applies from the next preparation; earlier consumption keeps its version | `GetRecipe`, `ListIngredients`, `PublishRecipe` |
| **Tồn kho** `/operations/stock` | Branch selector. Balances table: ingredient, quantity in its base unit, and a "Âm" tag when negative. Movements table below: time, ingredient, type (Nhập kho / Pha chế), signed quantity, balance after, reference. Server-side filters and cursor footer. "Nhập kho" opens the receipt page | `ListBranches`, `ListStockBalances`, `ListStockMovements`, `ListIngredients` |
| **Nhập kho** `/operations/stock/receive` | Branch, ingredient, quantity and unit (for example `0,1` kg), unit price per entered unit in VND, received at (not in the future), supplier reference, note. A summary line repeats the entry before saving ("0,1 kg = 100 g") | `ReceiveStock` |
| **Doanh thu trong ngày** `/operations/figures` | Branch and business date. Three figure groups on their own dated bases: orders booked and booked value; gross sales (served); cash collections, prepayments not yet served and unpaid served sales. Then the expected drawer cash of the open shift, if one is open, and the stock balances. Each total expands to the lines it adds up | `GetDailyFigures` |

**Not shown, because 06.1 cannot back them:**

- cost of goods, margin or profit;
- valuation of stock;
- editing or deactivating anything;
- closing a shift;
- a person's name on stock movements (the contract carries the actor's id only).

The receipt's unit price is shown only on the receipt movement it was entered with. It is the staff member's own
input, not a computed cost.

## 3. Rules every screen follows

- **Decimal quantities.** They are typed with a comma (`0,018`) and converted to the contract's scaled integers by
  string arithmetic, never through a JavaScript `number` (ADR 0013). Display uses the `vi-VN` format, with up to
  three decimals in the entered unit.
- **Money.** Whole VND with `vi-VN` grouping. Totals and change come from the server. The cash dialog's change before
  confirmation is labelled as a check, and the server's figure replaces it after confirmation.
- **Idempotency.** Every command button creates its idempotency key when the action starts and reuses it on a retry.
  A double tap or a resend after a timeout therefore cannot consume stock or take payment twice. The button stays
  busy (`aria-busy`) until the server answers.
- **States.**
  - Every data view has the loading, empty, error-with-retry, permission-denied and session-expired states from
    `shared/ui`.
  - The POS adds W8's persistent server-unreachable banner, worded "Mất kết nối máy chủ. Thao tác vừa rồi chưa được xác nhận; làm lại sẽ không bị ghi trùng." (DESIGN.md "POS screens").
  - A refused command shows the server's reason, for example "Chi nhánh đã có ca đang mở" or "Món chưa có công thức".
- **Keyboard.** Every action is reachable by keyboard, with the existing focus ring. Forms submit with Enter and
  dialogs close with Escape.

## 4. The demonstration through these screens

| §9.2 step | Where |
| --- | --- |
| 1. Create a branch | Chi nhánh → Thêm chi nhánh |
| 2. Beverage, ingredients, recipe | Thực đơn → Thêm danh mục, Thêm món; Nguyên liệu → Thêm nguyên liệu; Công thức → Ban hành phiên bản mới; Chi nhánh Q1 → Bán tại chi nhánh |
| 3. Receive stock | Tồn kho → Nhập kho |
| 4. Open a shift with 500.000 | POS → Mở ca |
| 5. Order two iced condensed milk coffees | POS → tile → add-item sheet (M, 2) |
| 6–7. Collect 58.000 from 100.000, change 42.000 | POS → Thu tiền mặt |
| 8–10. Prepare, consume, no double consumption, serve | Pha chế → Bắt đầu pha, Pha xong, Đã giao khách; Tồn kho shows one consumption movement per line |
| 11. Daily figures, stock and drawer | Doanh thu trong ngày; Tồn kho |

## 5. Permission labels (Vietnamese) for the role editor

| Code | Label |
| --- | --- |
| `operations.branches.read` | Xem chi nhánh |
| `operations.branches.manage` | Tạo và quản lý chi nhánh |
| `operations.tables.manage` | Quản lý bàn của chi nhánh |
| `operations.menu.read` | Xem thực đơn chung và thực đơn chi nhánh |
| `operations.menu.manage` | Quản lý danh mục, món, cỡ, giá mặc định và tùy chọn |
| `operations.branch_menu.manage` | Quản lý thực đơn, giá và món hết của chi nhánh |
| `operations.ingredients.read` | Xem nguyên liệu |
| `operations.ingredients.manage` | Quản lý danh sách nguyên liệu |
| `operations.recipes.read` | Xem công thức |
| `operations.recipes.manage` | Ban hành công thức của công ty hoặc của chi nhánh |
| `operations.stock.read` | Xem tồn kho và lịch sử kho |
| `operations.stock.receive` | Ghi nhận nhập kho |
| `operations.orders.read` | Xem đơn hàng |
| `operations.orders.create` | Tạo đơn và thêm món |
| `operations.orders.prepare` | Pha chế và giao món (trừ nguyên liệu) |
| `operations.payments.collect` | Thu tiền |
| `operations.shifts.read` | Xem ca và két tiền |
| `operations.shifts.open` | Mở ca |
| `operations.reports.sales` | Xem doanh thu và số thu trong ngày |

The role editor's groups:

| Group | Label |
| --- | --- |
| `operations.branches` | Chi nhánh |
| `operations.menu` | Thực đơn |
| `operations.branch_menu` | Thực đơn chi nhánh |
| `operations.ingredients` | Nguyên liệu |
| `operations.recipes` | Công thức |
| `operations.stock` | Kho |
| `operations.orders` | Đơn hàng |
| `operations.payments` | Thanh toán |
| `operations.shifts` | Ca làm việc |
| `operations.reports` | Báo cáo |

The new actions:

| Action | Label |
| --- | --- |
| `manage` | Quản lý |
| `receive` | Nhập kho |
| `prepare` | Pha chế |
| `collect` | Thu tiền |
| `open` | Mở ca |
| `sales` | Doanh thu |

## 6. Limits the screens make visible

These limits are the backend's, recorded in the implementation plan §10:

- An order line cannot be changed or removed until 06.5. The add-item sheet is the safeguard: size, quantity and
  note are confirmed before the line is added.
- The waiting time on a preparation card counts from the order's creation, because a line carries no time of its own
  before preparation starts.
- Only the person who opens a shift takes part in it, and no shift can be closed in 06.1. The figures show the
  expected drawer cash of the open shift.
