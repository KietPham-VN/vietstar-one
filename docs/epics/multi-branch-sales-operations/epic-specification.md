# EPIC-POS-001 — Multi-branch Sales & Operations Management: epic specification

**Status** Proposed; revision 2 of 2026-12-18 after the owner's first review (changes are listed in the [README](README.md#revision-2-2026-12-18)). Specification only: nothing here is implemented, and implementation needs the owner's explicit approval ([README](README.md)). This document is the authoritative location of the scope, the business rules (`BR-POS-*`), the reporting definitions and the non-functional requirements. Decisions are in the [decision register](decision-register.md) (`CBD` confirmed, `PBD` proposed business, `PTD` proposed technical, `OQ` open question, `DEF` deferred).

## 1. Business context

Vietstar Coffee sells beverages over the counter at one branch today and intends to open more. Orders, payments, ingredient use, stock and the end-of-shift cash count are currently recorded by hand in separate places. Vietstar One already runs the public equipment website, staff identity and authorization (Keycloak sign-in, PBAC), and a command pipeline with audit, idempotency and an outbox; it has no sales, inventory or branch concept yet (`README.md` lists them as business domains; `DESIGN.md` keeps them out of navigation until their backend exists).

## 2. Problem statement

- The same sale is written down several times (order, cash book, stock sheet), so figures disagree and nobody can say which one is right.
- Ingredient stock is known only after a manual count; shortages and losses are noticed late.
- The owner cannot see sales, cash and stock without being in the shop.
- Cash discrepancies at the end of a shift cannot be traced to transactions.

## 3. Objectives

| ID | Objective | Measured by |
| --- | --- | --- |
| OBJ-1 | A customer order is recorded once; payment records, ingredient consumption, stock movements, shift reconciliation, sales reports and estimated gross profit derive from it | No report or ledger needs manual entry of a sale (BR-POS-196); the [first vertical slice](implementation-roadmap.md#9-first-vertical-slice-061) proves the chain end to end |
| OBJ-2 | Stock per branch is visible at any time, including shortages | Balance equals the sum of movements (INV-03); alerts open in the transaction that causes them (BR-POS-047) |
| OBJ-3 | Fewer operational errors | Exactly-once consumption, payment and refund (BR-POS-054, 097, 120) |
| OBJ-4 | Remote oversight for the owner and branch managers | Reports of section 9 available to authorized users from any signed-in browser |
| OBJ-5 | A second branch needs configuration, not redesign | Every operational record carries its branch (BR-POS-001); authorization is branch-scoped (BR-POS-003) |

## 4. Stakeholders and actors

| Stakeholder | Interest |
| --- | --- |
| Owner | Company-wide figures, control of losses, decisions in the decision register |
| Branch staff | Fast service with few steps, no duplicate entry |
| Customers | Correct charge, correct promotion, quick refund when needed (no account or data collected) |
| Repository maintainers | The existing architecture, quality gates and DEMO operations stay intact |

Actors are business roles, not hard-coded application roles (CBD-03). A person may act in several; the proposed permission sets are in the [domain design](process-and-domain-design.md#11-authorization-and-permission-matrix).

| Actor | Responsibility |
| --- | --- |
| Owner | Company master data, all branches, all reports, decisions on exceptions |
| Branch Manager | Configuration, stock control, shifts and reports of the branches they are authorized for |
| Cashier | Orders, payments, receipts, refunds when permitted, shift cash |
| Barista | Preparation and hand-over of order items |
| Inventory Staff | Receipts, counts, waste, adjustments, production |
| System (payment gateway, scheduled jobs) | Payment notifications, expiry and reconciliation, always traceable to a business reference (BR-POS-205) |

## 5. Scope

In scope for the MVP: the fifteen features of section 8 with audit as a cross-cutting requirement. Out of scope (CBD-24; recorded as `DEF-*` in the decision register, never as placeholder UI): CRM and customer master records; loyalty and points; customer profiling; mixed payment methods; complex bill splitting; table merging and transfer; supplier management; supplier payables; purchase orders; ingredient lot tracking; expiry-date tracking; operating expense management; payroll; accounting or general ledger; net profit; electronic tax invoices; inter-branch stock transfer; delivery dispatch; offline-first POS and synchronization; kitchen display system; kitchen ticket printing; multi-tenant SaaS architecture.

Also not in the MVP because nobody asked for them: manual discounts and price overrides at the POS (PBD-34), tax lines on orders (PBD-35), tips and service charges, customer-facing ordering.

## 6. Terminology

| Term | Meaning (Vietnamese UI term in parentheses is a suggestion) |
| --- | --- |
| Branch (chi nhánh) | A shop of the one company; owner of orders, stock, tables and shifts |
| Menu item, variant, modifier (món, cỡ, topping) | The sellable beverage, its size or version, and an optional addition with its own price and recipe |
| Ingredient (nguyên liệu) | Anything stock is kept of: raw ingredient, packaging or semi-finished ingredient |
| Base unit | The single unit (g, ml or piece) in which an ingredient's stock and recipes are stored |
| Sale recipe, modifier recipe, production recipe (công thức) | Ingredient quantities for one variant, one modifier, or one batch of a semi-finished ingredient |
| Stock movement (biến động kho) | One immutable entry of the stock ledger; the balance is their sum |
| Theoretical stock / counted stock | The balance according to the ledger / the quantity found by a physical count |
| Order, order line (đơn, dòng món) | A customer order at one branch and one item on it with quantity, modifiers and note |
| Service mode / channel | Dine-in (tại chỗ), takeaway (mang đi) or delivery (giao hàng) |
| Fulfillment status | Where a line is in preparation: created, preparing, prepared, served, canceled |
| Payment status | Where the order is financially: unpaid, payment pending, paid, refund pending, partially refunded, refunded |
| Shift (ca bán hàng) | The period one shared cash drawer of a branch is open, with its participants and cash ledger |
| Cash ledger | Immutable entries of cash entering or leaving the drawer during a shift |
| Booking | An order that was created and not canceled; what was ordered, as opposed to what was sold |
| Fulfilled sale | An order line that was served; the only event reported as sales (BR-POS-211) |
| Collection | Money actually received (successful payments), as opposed to sales |
| Sales refund / returned prepayment | A refund for something that was served / for something canceled before it was served (BR-POS-212) |
| Step-up authentication | A fresh second-factor sign-in at Keycloak required just before a sensitive action |
| MWA | Moving weighted average cost per branch and ingredient |
| Provisional cost | A cost recorded while stock was negative; an estimate until a later receipt settles it |
| Preparation waste | Consumption of a line canceled after preparation began (no new stock deduction) |
| Business date | The calendar date of an event in the branch's time zone (Asia/Ho_Chi_Minh) |

## 7. Business processes (summary)

The diagrams and state tables are in the [domain design](process-and-domain-design.md).

1. **Configure**: the owner maintains branches, the menu master, ingredients, recipes and promotions; a branch manager overrides availability, prices, recipes and thresholds for a branch.
2. **Stock in**: inventory staff record opening stock and receipts with their cost; production turns raw ingredients into semi-finished stock.
3. **Sell**: staff open or join the branch shift, create an order (dine-in with a table, takeaway or delivery), the system prices it and applies the best promotion; payment happens before or after preparation; preparation start deducts ingredients once; items are handed over, and each item counts as a sale when it is served.
4. **Correct**: items or orders are canceled; payments are refunded after step-up authentication; stock is corrected by counts, adjustments and waste entries, always as new ledger entries.
5. **Close**: the shift is closed with a cash count; the discrepancy is recorded; unpaid orders are handed over.
6. **Review**: the owner and managers read booking, sales, collection, stock, cost and shift reports that reconcile to the transactions.

## 8. Feature overview

Details, user stories and acceptance criteria are in [features and user stories](features-and-user-stories.md).

| ID | Feature | Summary |
| --- | --- | --- |
| FEAT-POS-001 | Branch Management | Branch registry, branch settings, deactivation |
| FEAT-POS-002 | Branch-scoped Access Control | Branch scope in PBAC, permission catalog, isolation |
| FEAT-POS-003 | Menu Management | POS menu master with variants and modifiers; branch availability and prices |
| FEAT-POS-004 | Ingredient Management | Ingredient master, base units, pack conversions |
| FEAT-POS-005 | Recipe Management | Versioned sale, modifier and branch recipes |
| FEAT-POS-006 | Inventory Management | Ledger, receipts, adjustments, counts, waste, alerts |
| FEAT-POS-007 | Production Management | Semi-finished recipes and batches |
| FEAT-POS-008 | Point of Sale | Orders, lines, preparation, cancellation |
| FEAT-POS-009 | Table Management | Tables, occupancy, orders per table |
| FEAT-POS-010 | Payment Management | Cash and QR payments, verification, reconciliation |
| FEAT-POS-011 | Cancellation and Refund Management | Refunds with step-up authentication |
| FEAT-POS-012 | Shift and Cash Drawer Management | Shared drawer, cash ledger, closing, handover |
| FEAT-POS-013 | Promotion Management | Typed promotions, automatic best-benefit selection |
| FEAT-POS-014 | Sales Receipt Printing | Thermal receipts and reprints |
| FEAT-POS-015 | Sales, Cost and Inventory Reporting | Management reports and reconciliation |
| — | Audit Trail (cross-cutting) | BR-POS-201 to 208 apply to every feature |

## 9. Reporting definitions

Reports are computed from the transaction tables with these definitions (PBD-31, revised 2026-12-18 on the owner's direction; the wording awaits approval). All amounts are whole VND; all dates are business dates in the branch time zone (BR-POS-186). Every figure is filtered to the branches the caller may read (BR-POS-004).

### 9.1 Five bases

An order passes through events that happen at different times and may fall on different dates or shifts. Each event feeds its own figures, and no figure borrows another basis's name. Creating an order is a booking; it becomes a sale only as its items are served.

| Basis | Event that is counted | Dated by | What it answers |
| --- | --- | --- | --- |
| 1. Order bookings (đơn đã nhận) | An order was created and still has a line that is not canceled | Order creation | How much was ordered. An operational indicator; never labelled sales or revenue |
| 2. Fulfilled sales (doanh số đã phục vụ) | An order line reached served | The line's served time | What the branch actually sold. The only basis called sales |
| 3. Collections (thực thu) | A payment succeeded | Payment success | Money received, by cash and QR |
| 4. Refunds (hoàn tiền) | A refund succeeded | Refund success | Money returned, by channel |
| 5. Inventory cost (giá vốn, hao hụt) | A stock movement was recorded | The movement | What stock was used and what it cost |

### 9.2 Metrics

| Metric | Definition | Basis |
| --- | --- | --- |
| Orders booked, booked value | Number of orders with at least one non-canceled line; Σ their amounts after discounts | 1 |
| Gross sales (doanh số gộp) | Σ list price × quantity, modifiers included, of served lines. A line that is created, preparing or prepared is not yet a sale; a canceled line never is | 2 |
| Discounts (giảm giá, khuyến mãi) | Σ promotion discounts stored on those served lines, the full price of free items included | 2 |
| Sales after discounts | Gross sales − discounts | 2 |
| Sales refunds | Σ succeeded refund amounts allocated to served lines (BR-POS-212) | 4 |
| Net sales (doanh số thuần) | Gross sales − discounts − sales refunds | 2 and 4, each by its own date |
| Orders served, average order value | Orders with at least one line served in the period; sales after discounts ÷ that number | 2 |
| Best sellers | Quantity and sales after discounts per item and per category, served lines | 2 |
| Collections (thực thu) | Σ succeeded payments, split into cash and QR | 3 |
| Refunds | Σ succeeded refunds by channel, split into sales refunds and returned prepayments (refund amounts allocated to canceled lines) | 4 |
| Net collections | Collections − refunds | 3 and 4 |
| Unpaid served sales (phải thu) | Σ amount after discounts of served lines on orders with no succeeded payment, as of now | Balance |
| Prepayments not yet served (đã thu, chưa phục vụ) | Σ amount after discounts of lines that are created, preparing or prepared on paid orders, as of now | Balance |
| Ingredient consumption | Σ quantity and cost of sale-consumption movements per ingredient | 5 |
| Cost of goods sold (giá vốn nguyên liệu) | Σ cost of sale-consumption movements of lines that are not preparation waste; free items included | 5 |
| Waste cost (hao hụt) | Σ cost of stock waste movements + cost of preparation waste + production yield loss, each shown separately | 5 |
| Inventory adjustments | Σ quantity and cost of adjustment and count-adjustment movements, gains and losses separately | 5 |
| Estimated gross profit (lợi nhuận gộp ước tính) | Net sales − cost of goods sold − negative-stock cost variance. Shown with waste cost beside it and a marker when any cost in the range is provisional or uncosted (BR-POS-183) | 2, 4, 5 |
| Shift cash reconciliation | Opening cash + cash sales − cash refunds + cash additions − cash removals = expected; counted − expected = discrepancy (BR-POS-136, 138). "Cash sales" is the brief's term for cash payments collected in the shift | Shift |

### 9.3 Recognition rules

These follow from the tables (BR-POS-187 to 198, 211, 212).

- **Created, nothing served**: a booking only. No sale, whatever its payment status.
- **Prepaid, not yet served**: a booking and a collection on the day it was paid, and a prepayment not yet served. It becomes a sale line by line as it is served, on that date; serving changes no collection figure.
- **Served, unpaid**: a sale on the date it was served and unpaid served sales (a receivable); not in collections until it is paid.
- **Paid, then canceled before service**: never a sale. The payment stays in collections; the refund, when it succeeds, is a returned prepayment and does not reduce net sales.
- **Refund of something served**: the sale stays on its date; the refund reduces net sales and net collections on the date the refund succeeded. Past dates are not rewritten.
- **Canceled after preparation began**: never a sale; its ingredient cost is preparation waste.
- **Cost timing**: ingredients are deducted when preparation starts and the sale is recognized when the line is served. A line still in preparation at the end of a period carries its cost in that period and its sale in the next; the profit report shows the cost of such lines so the difference is visible.
- **Shifts**: bookings belong to the shift in which the order was created, fulfilled sales to the shift in which the line was served, collections and cash refunds to the shift in which they happened (BR-POS-195).
- **What can still change**: a served line cannot be canceled (BR-POS-074), so fulfilled sales of a past date change only through refunds, which are dated when they happen. Reports show the booked orders not yet fully served and the two balances above, so the reader sees what is still open (BR-POS-198).
- **Never labelled**: bookings and collections are not called sales or revenue, and no figure is called net profit: rent, payroll, utilities, marketing and other operating expenses are not recorded (CBD-22, DEF-12).

### 9.4 Worked example

One branch, business date 20/12 (prices in VND).

| Event | Effect on 20/12 |
| --- | --- |
| Order A (takeaway): 2 × cà phê sữa đá at 29,000, paid in cash, prepared and served | Booked 58,000; gross sales 58,000; collections cash 58,000; cost of goods 2 × 7,400 = 14,800 |
| Order B (delivery, 13:10): 4 × trà đào at 35,000, promotion "buy 3 get 1" gives one free, paid by QR, served | Booked 105,000; gross sales 140,000; discounts 35,000; collections QR 105,000; cost of goods 4 × 9,000 = 36,000 (the free one included) |
| Order C (dine-in, table 4): 1 × bạc xỉu at 32,000, served, unpaid at day end | Booked 32,000; gross sales 32,000; unpaid served sales 32,000; cost of goods 8,100 |
| Order D: 1 × matcha latte at 45,000, canceled after preparation began, never paid | Not booked, no sale; preparation waste cost 12,500 |
| Order E (takeaway, 21:50): 1 × trà sữa at 39,000, paid in cash, to be collected the next morning; nothing prepared | Booked 39,000; collections cash 39,000; prepayment not yet served 39,000; no sale, no cost |
| Refund on 20/12 of a drink served and paid in cash on 19/12, 29,000 | Sales refunds 29,000; cash drawer −29,000 |

Result for 20/12:

- Bookings: 4 orders, booked value 234,000.
- Fulfilled sales: gross sales 230,000; discounts 35,000; sales after discounts 195,000; sales refunds 29,000; net sales 166,000; orders served 3; average order value 65,000.
- Money: collections 202,000 (cash 97,000, QR 105,000); refunds 29,000 in cash, all sales refunds; net collections 173,000.
- Balances at day end: unpaid served sales 32,000; prepayments not yet served 39,000.
- Cost: cost of goods sold 58,900; waste cost 12,500; estimated gross profit 166,000 − 58,900 = 107,100.

Checks: sales after discounts 195,000 = served and paid 163,000 + served and unpaid 32,000. Collections 202,000 = 163,000 for what was served + 39,000 prepaid.

On 21/12, order E is prepared and served: gross sales +39,000 and its ingredient cost on 21/12, no collection. Order C is paid: collections +32,000 on 21/12, no sale.

## 10. Business rule catalog

Each rule has one authoritative entry here. "Source" names the decision it rests on; rules resting on a `PBD` or `PTD` are proposals until the owner approves that decision.

### 10.1 Branches and access

| ID | Rule | Source |
| --- | --- | --- |
| BR-POS-001 | Every order, payment, refund, shift, cash ledger entry, table, stock balance, stock movement, production batch, stock count and stock alert belongs to exactly one branch, set at creation and never changed | CBD-04 |
| BR-POS-002 | There is one company. Branches are its organizational units; no tenant model, tenant key or per-tenant configuration exists | CBD-01 |
| BR-POS-003 | Every command and query is authorized on the server with the existing PBAC: a branch operation needs its permission at a scope covering the target branch (Global, or that Branch). No grant means denial | CBD-03 |
| BR-POS-004 | Lists, searches, counts, cursors and reports are filtered to the caller's allowed branches in the database query; a cursor or an identifier supplied by the client never widens the scope | CBD-03 |
| BR-POS-005 | A request for a resource of a branch the caller has no access to is denied with the standard permission-denied answer and reveals nothing about the resource | CBD-03 |
| BR-POS-006 | Company master data (menu master, ingredient master, company default recipes, promotions) needs the managing permission at Global scope; a branch override needs it at that branch | PBD-01 |
| BR-POS-007 | A user may hold several roles and grants at different scopes; the effective permissions are their union, recomputed from the database on every request (existing behaviour) | CBD-03 |
| BR-POS-008 | Every state-changing action records the individual authenticated user. Shared user accounts are not supported; a shared cash drawer does not imply a shared account | CBD-03, CBD-17 |
| BR-POS-009 | A branch with an open shift or an order that is unpaid or unfinished cannot be deactivated. A deactivated branch keeps its history readable and accepts no new operation | PBD-01 |
| BR-POS-010 | Changes to a branch and its settings are audited with the values before and after | CBD-23 |
| BR-POS-011 | The effective value of a branch-overridable setting (price, availability, recipe, threshold) is the branch's own value when one exists, otherwise the company default | PBD-01 |
| BR-POS-012 | A branch has a unique immutable code, a name, an address for receipts and a time zone (default Asia/Ho_Chi_Minh) | PBD-32 |

### 10.2 Menu

| ID | Rule | Source |
| --- | --- | --- |
| BR-POS-013 | The POS menu has its own data. It shares no table, type or contract with the public equipment catalog, and no catalog product becomes a menu item | CBD-05 |
| BR-POS-014 | A menu item has at least one variant; an item without sizes has one default variant. A price belongs to a variant and is a whole VND amount ≥ 0 | CBD-05 |
| BR-POS-015 | A variant is sellable at a branch only when the item, its category and the variant are active, the item is listed at the branch, an effective price exists and an effective published recipe with at least one line exists | PBD-02 |
| BR-POS-016 | An item not listed at a branch does not appear on that branch's POS. An item marked temporarily sold out appears disabled and cannot be added | PBD-03 |
| BR-POS-017 | An order line stores the item name, variant, modifiers and unit prices as they were when it was added. Later menu or price changes never alter an existing line | CBD-05 |
| BR-POS-018 | A price change applies to lines added after it; lines already on open orders keep their stored price | PBD-01 |
| BR-POS-019 | Modifiers belong to modifier groups with a minimum and maximum selection; a modifier has a price ≥ 0 and may be unavailable at a branch | CBD-05 |
| BR-POS-020 | Menu categories, items, variants and modifiers are deactivated, never deleted, once referenced by an order | CBD-05 |
| BR-POS-021 | Menu and price changes are audited with the values before and after | CBD-23 |
| BR-POS-022 | The server decides sellability and price when a line is added; prices sent by a client are ignored. The POS may show a labelled reference amount before a line is added; it is never sent, stored or payable (owner's decision of 2026-12-24) | CBD-03 |

### 10.3 Ingredients and units

| ID | Rule | Source |
| --- | --- | --- |
| BR-POS-023 | Ingredients are one shared master for the company; stock balances exist per branch and ingredient | CBD-06 |
| BR-POS-024 | An ingredient has one base unit of a fixed dimension: gram (mass), millilitre (volume) or piece (count). Stock and recipe quantities are stored in the base unit | PBD-15 |
| BR-POS-025 | Standard conversions are fixed (1 kg = 1000 g, 1 l = 1000 ml). Pack units (box, bag, carton) exist only where configured for an ingredient with a factor > 0. There is no conversion between dimensions | CBD-06 |
| BR-POS-026 | Quantities, conversion factors, costs and money use exact decimal arithmetic, never binary floating point. Quantities keep 3 decimals of the base unit, unit costs 6 decimals of VND, cost amounts 4 decimals; sales amounts are whole VND. Rounding is half away from zero and happens once, at the stored precision | PBD-15 |
| BR-POS-027 | The base unit cannot change once an ingredient has a movement or a recipe line. A changed pack factor applies to later entries; each movement keeps the entered unit, factor and base quantity | PBD-15 |
| BR-POS-028 | An ingredient is raw or semi-finished. Only a semi-finished ingredient can be the output of a production recipe. Packaging is a raw ingredient with a category label | CBD-26 |
| BR-POS-029 | An ingredient is deactivated, not deleted. It cannot be deactivated while a current recipe version uses it, and cannot be used in new recipe versions or receipts once deactivated | CBD-06 |
| BR-POS-030 | No lot, expiry date or supplier batch is recorded | CBD-06 |

### 10.4 Recipes

| ID | Rule | Source |
| --- | --- | --- |
| BR-POS-031 | A recipe belongs to one variant (sale recipe), one modifier (modifier recipe) or one semi-finished ingredient (production recipe), either as the company default or for one branch | PBD-01 |
| BR-POS-032 | A published recipe version is immutable. A change creates a new version that takes effect when it is published; earlier versions stay readable | PBD-09 |
| BR-POS-033 | The effective recipe is resolved when preparation starts: the branch's current version, otherwise the company default's current version | PBD-09 |
| BR-POS-034 | A recipe line names an ingredient, a quantity > 0 in a unit valid for it, and the service modes it applies to: all, dine-in only, or takeaway and delivery | PBD-10 |
| BR-POS-035 | The consumption of an order line is the sum of its variant's recipe lines applicable to the order's service mode and the recipe lines of each selected modifier, multiplied by the line quantity | CBD-08 |
| BR-POS-036 | Each consumption movement records the recipe version used and the actual quantity. Later recipe changes never alter recorded consumption | CBD-08 |
| BR-POS-037 | A sale or modifier recipe may use raw and semi-finished ingredients. A semi-finished ingredient is consumed as itself; its own inputs are not deducted again | CBD-26 |
| BR-POS-038 | Production recipes must not form a cycle, directly or through other semi-finished ingredients, and nest at most 3 levels. A version that would break this cannot be published | CBD-26 |
| BR-POS-039 | The current recipe version of an active variant can be superseded but not removed, so a sellable variant always has a recipe | PBD-02 |
| BR-POS-040 | Recipe changes are audited with the version before and after | CBD-23 |

### 10.5 Inventory

| ID | Rule | Source |
| --- | --- | --- |
| BR-POS-041 | Stock changes only through stock movements. A movement is never updated or deleted; a correction is a new movement that refers to what it corrects | PTD-04 |
| BR-POS-042 | The balance of a branch and ingredient equals the sum of its movements and is updated in the same transaction as each movement | PTD-04 |
| BR-POS-043 | Movement types are: opening stock, receipt, sale consumption, production consumption, production output, manual adjustment, count adjustment, waste, and cost adjustment (value only) | PTD-04 |
| BR-POS-044 | A movement records branch, ingredient, signed base quantity, type, source reference, acting user or system actor with its originating reference, business time, recording time, unit cost, cost amount and cost status; manual types also record a reason | CBD-23 |
| BR-POS-045 | A sale, a preparation, a production batch, a waste entry or an adjustment is never refused because recorded stock is insufficient | CBD-07 |
| BR-POS-046 | A balance may be negative and is stored and shown as it is; it is never clamped to zero | CBD-07 |
| BR-POS-047 | A minimum threshold may be set per branch and ingredient. When a movement leaves the balance at or below the threshold a low-stock alert is opened or updated; below zero it is a negative-stock alert. This happens in the movement's transaction; the alert closes itself when the condition ends, and its history is kept | CBD-07 |
| BR-POS-048 | A stock receipt records branch, ingredient, quantity > 0 with its unit, unit acquisition cost ≥ 0, the time received (not in the future), the employee, and an optional reference or note | CBD-06 |
| BR-POS-049 | A posted receipt is immutable. A mistake is corrected by a reversing movement that refers to the receipt, followed by a new receipt | PTD-04 |
| BR-POS-050 | Opening stock is recorded once per branch and ingredient, with quantity and unit cost, and only while that pair has no movement | PBD-14 |
| BR-POS-051 | A manual adjustment needs the adjusting permission, a reason code and a note, and produces one movement | CBD-07 |
| BR-POS-052 | A stock count records the counted quantity per ingredient. Posting it compares each with the theoretical balance at that moment and creates a count-adjustment movement for every difference; a posted count is immutable | PBD-11 |
| BR-POS-053 | Waste and spoilage are recorded as waste movements with a reason; they reduce stock and are valued at the current average cost | CBD-07 |
| BR-POS-054 | The ingredients of an order line are deducted exactly once, when its preparation starts, however often the request is repeated and however many staff act at once | CBD-08 |
| BR-POS-055 | Canceling a line after preparation began restores nothing and deducts nothing further; its existing consumption is classified as preparation waste | CBD-08 |
| BR-POS-056 | A refund never changes stock; a physical correction is a separate inventory operation | CBD-16 |
| BR-POS-057 | Stock cannot be moved between branches | DEF-17 |
| BR-POS-058 | Movement history can be read by branch, ingredient, type, period and source document | CBD-06 |
| BR-POS-059 | Average cost is advanced in recording order. A movement entered with an earlier business time does not recalculate movements already recorded | PBD-14 |

### 10.6 Production

| ID | Rule | Source |
| --- | --- | --- |
| BR-POS-061 | A production batch records branch, production recipe version, number of recipe batches, the quantity actually consumed of each input (defaulting to the recipe quantity), the quantity actually produced (≥ 0), the employee and the time | CBD-26 |
| BR-POS-062 | Posting a batch deducts the inputs, adds the output and records the cost in one transaction, exactly once | CBD-26 |
| BR-POS-063 | The unit cost of the output is the total cost of the consumed inputs divided by the quantity produced. A batch that produced nothing records the input cost as production loss | CBD-21 |
| BR-POS-064 | The difference between the produced and the theoretical quantity is stored as yield variance | CBD-26 |
| BR-POS-065 | A posted batch is immutable; a mistake is corrected with inventory adjustments that refer to it | PTD-04 |
| BR-POS-066 | A beverage that uses a semi-finished ingredient deducts only that ingredient, in the quantity of its recipe | CBD-26 |
| BR-POS-067 | When an input was costed provisionally, the output's cost is marked provisional | PBD-14 |
| BR-POS-068 | Production batches are audited | CBD-23 |

### 10.7 Orders and fulfillment

| ID | Rule | Source |
| --- | --- | --- |
| BR-POS-069 | Creating or changing an order, preparing, taking a payment and paying a cash refund need an open shift at the branch in which the acting user participates | CBD-17 |
| BR-POS-070 | An order has one service mode (dine-in, takeaway, delivery), chosen at creation. It can be changed only while no line has started preparation; pricing and promotions are then recalculated | PBD-05 |
| BR-POS-071 | A dine-in order may refer to one table of its branch; takeaway and delivery orders refer to none | PBD-08 |
| BR-POS-072 | An order needs no customer data. Staff may add a free-text label of at most 40 characters to recognize the customer; it is not a customer record and is not searchable across orders | CBD-10 |
| BR-POS-073 | An order has a number unique within its branch and a short ticket number that restarts each business date, shown on screen and on the receipt | PBD-04 |
| BR-POS-074 | Fulfillment is tracked per order line: created → preparing → prepared → served. A line can be canceled from created (no consumption) or from preparing or prepared (preparation waste). A served line cannot be canceled | PBD-05 |
| BR-POS-075 | The order's fulfillment status is derived from its lines: canceled when every line is canceled, served when every remaining line is served, otherwise the least advanced state of the remaining lines | PBD-05 |
| BR-POS-076 | Quantity, variant, modifiers and note of a line can be changed, and the line removed, only while it is in created and the order's pricing is not frozen (BR-POS-156) | CBD-08 |
| BR-POS-077 | Starting preparation changes the line's state and records its consumption in one transaction | CBD-08 |
| BR-POS-078 | Fulfillment and payment are independent: every fulfillment status can occur with every payment status, and neither changes the other | CBD-09 |
| BR-POS-079 | Lines can be added to an order that is unpaid, not canceled and has no payment pending. A paid order takes no new lines; the customer's further items go on a new order | PBD-06 |
| BR-POS-080 | The order total is Σ (variant price + modifier prices) × quantity of non-canceled lines − discounts, in whole VND, never negative. Prices include any tax; no tax or service-charge line is calculated | PBD-35 |
| BR-POS-081 | Canceling an order cancels every line that can be canceled under BR-POS-074, needs a reason, and for a paid order leaves a refund to be made under section 10.10 | CBD-14 |
| BR-POS-082 | An order with a served line cannot be canceled as a whole; its remaining lines are canceled individually and the served ones are refunded if needed | PBD-05 |
| BR-POS-084 | Two staff changing the same order line or the same order state at once never both succeed silently: the later one is refused with a conflict and sees the current state | CBD-08 |
| BR-POS-085 | Every order, preparation, payment, refund, shift and inventory command is idempotent: a repeated request with the same key returns the first result and has no further effect | CBD-08 |
| BR-POS-086 | A branch may enable quick service: taking payment for an order starts preparation of its created lines in the same action, and one action moves a line from preparing to served. Both transitions are still recorded | PBD-07 |
| BR-POS-088 | An order that was served and will not be paid is closed only by the explicit write-off action (permission, reason); its served lines stay sales that were not collected | PBD-36 |

### 10.8 Tables

| ID | Rule | Source |
| --- | --- | --- |
| BR-POS-091 | A table belongs to one branch and has an identifier unique within it; it is deactivated, not deleted | CBD-11 |
| BR-POS-092 | Table occupancy is derived: a table is occupied while it has an order that is unpaid or has an unfinished line | PBD-08 |
| BR-POS-093 | A table may have several independent open orders at the same time; customers paying separately get separate orders | CBD-11 |
| BR-POS-094 | Orders are not split, merged or moved to another table | CBD-11 |
| BR-POS-095 | A table with an open order cannot be deactivated | PBD-08 |

### 10.9 Payments

| ID | Rule | Source |
| --- | --- | --- |
| BR-POS-096 | The payment methods are cash and QR bank transfer. A payment uses one method and covers the whole order total; there are no partial, mixed or installment payments | CBD-12 |
| BR-POS-097 | An order has at most one payment that is pending or succeeded at any time; the database enforces it | CBD-13 |
| BR-POS-098 | A payment's amount is the order total at the moment the payment is started | PBD-30 |
| BR-POS-099 | A cash payment records the amount payable and, when entered, the amount received (not less than the amount payable); change is received − payable. Confirming it records the cashier and the shift and adds a cash-sale entry to the cash ledger in the same transaction | CBD-17 |
| BR-POS-101 | A QR payment request belongs to one order and carries the expected amount, the branch, a unique transfer reference and an expiry time | CBD-13 |
| BR-POS-102 | A QR payment becomes succeeded only on a provider notification whose authenticity was verified, or on an authoritative answer from the provider's own interface. Showing the QR code, a customer's screenshot or a staff statement never confirms it | CBD-13 |
| BR-POS-103 | A notification that fails authentication changes nothing and is recorded as rejected | CBD-13 |
| BR-POS-104 | A transfer is matched by its reference and must equal the expected amount and arrive in the configured account. Anything else is not confirmed and goes to the reconciliation queue | CBD-13 |
| BR-POS-105 | Notifications are deduplicated by the provider's transaction identifier; a repeated notification has no effect | CBD-13 |
| BR-POS-106 | A verified transfer for a request that has expired or was canceled is never discarded: when the order is still unpaid and the amount matches, it pays the order with its real time; otherwise it is recorded as an unallocated receipt in the reconciliation queue | PBD-19 |
| BR-POS-107 | A pending QR request expires after the configured time (proposed 15 minutes); the order returns to unpaid | PBD-20 |
| BR-POS-108 | A cashier may cancel a pending QR request, for example to take cash instead; a transfer that still arrives is handled by BR-POS-106 | CBD-13 |
| BR-POS-109 | A payment is never updated in place or deleted; every status change is kept with its time and cause | CBD-15 |
| BR-POS-110 | A QR payment stores the provider's transaction time and the time it was confirmed here. It is attributed to the shift open at its branch when it is confirmed; with no open shift it is attributed to none and listed for review | PBD-19 |
| BR-POS-111 | QR payments and QR refunds never add entries to the cash ledger | CBD-17 |
| BR-POS-112 | Provider credentials are secrets under `docs/security/secrets-management.md`; they never appear in audit records, logs, contracts or the browser | CBD-23 |
| BR-POS-114 | Pending QR payments are checked against the provider on a schedule until they reach a final state; uncertain outcomes are listed for an authorized user to resolve | CBD-13 |
| BR-POS-115 | An unallocated receipt or an unresolved payment is resolved only by a user with the reconciliation permission after step-up authentication, with a reason and the bank reference; the resolution is audited and marked as manual in reports | PBD-21 |

### 10.10 Cancellation and refunds

| ID | Rule | Source |
| --- | --- | --- |
| BR-POS-116 | A refund needs the refund permission at the order's branch and a step-up authentication at Keycloak with a second factor, completed in the current session within the configured period (proposed 5 minutes). No second person approves it | CBD-14 |
| BR-POS-117 | Step-up authentication never replaces the permission: a user without the refund permission is denied even after it | CBD-14 |
| BR-POS-118 | A refund records a reason code and a note | CBD-14 |
| BR-POS-119 | A refund refers to one succeeded payment. The sum of that payment's pending and succeeded refunds never exceeds its amount | CBD-15 |
| BR-POS-120 | A repeated or concurrent refund request cannot refund the same amount twice | CBD-14 |
| BR-POS-121 | A cash refund needs an open shift in which the refunding user participates, succeeds when recorded, and adds a cash-refund entry to that shift's cash ledger in the same transaction | CBD-15 |
| BR-POS-122 | A refund sent to the payment provider stays pending until the provider's outcome is known. A failed refund is shown as failed; a new attempt is a new refund record linked to it | CBD-15 |
| BR-POS-123 | A refund is paid through the original payment method where that is possible: cash for a cash payment; for a QR payment a refund through the provider. When the provider cannot refund a QR payment, or its refund failed, the refund is a manual bank transfer that stays pending until a user with the reconciliation permission confirms it with the bank reference after step-up authentication | PBD-22 |
| BR-POS-124 | A refund never deletes or changes the original payment | CBD-15 |
| BR-POS-125 | Only succeeded refunds count in report totals; pending and failed refunds are listed separately | CBD-15 |
| BR-POS-126 | A full refund of an order's payment is supported. A refund of individual lines covers whole lines; its amount is the sum of their stored net amounts (price less the discount allocated to the line), as frozen when the order was paid. A free item has a net amount of zero and nothing is refunded for it. The lines that remain keep their stored prices and discounts: nothing is repriced after payment | PBD-23 |
| BR-POS-127 | A refund changes neither fulfillment status nor stock | CBD-16 |
| BR-POS-128 | Canceling a paid order records the cancellation and marks the order as having a refund due; the money is returned only by a refund under these rules | CBD-14 |
| BR-POS-129 | A payment can be refunded within the configured number of days after it succeeded (proposed 7), including after its shift closed | PBD-24 |
| BR-POS-209 | A refund names the order lines it covers and the amount of each. It covers only lines that are served or canceled, and a line is covered by at most one pending or succeeded refund. Money for an item that is not yet served is returned by canceling the line first | PBD-39 |
| BR-POS-210 | Paying a refund of a QR payment in cash from the drawer is an exception, never the default channel: it needs the additional cash-for-QR permission and an exception reason beside the refund reason, follows every rule of a cash refund (BR-POS-121), and is flagged in its audit record, in the shift report and in the collections report | PBD-22 |
| BR-POS-213 | When a line of a paid order with an applied promotion is canceled or refunded and the lines that remain would no longer have qualified for that promotion, the cancellation and the refund are still allowed, and both are recorded with a "promotion eligibility invalidated" marker that is shown in the audit trail and listed in the refund report | PBD-23 |
| BR-POS-130 | Every refund request that reaches the refund command is audited with its outcome; requests denied for a missing permission or missing step-up are recorded as denied | CBD-23 |

### 10.11 Shifts and cash

| ID | Rule | Source |
| --- | --- | --- |
| BR-POS-131 | A branch has one cash drawer and at most one open shift | PBD-16 |
| BR-POS-132 | Opening a shift needs the opening permission and the counted opening cash (≥ 0) | CBD-17 |
| BR-POS-133 | A user takes part in a shift by joining it, which needs the joining permission at that branch. Participants and the times they joined are recorded | CBD-17 |
| BR-POS-134 | Inventory, production and configuration work needs no shift | PBD-16 |
| BR-POS-135 | The cash ledger of a shift is append-only: opening cash, cash sale, cash refund, cash addition, cash removal | CBD-17 |
| BR-POS-136 | Expected closing cash = opening cash + cash sales − cash refunds + cash additions − cash removals | CBD-17 |
| BR-POS-137 | A cash addition or removal needs its permission and a reason | CBD-17 |
| BR-POS-138 | Closing a shift records the counted cash, the expected cash and their difference. The difference is stored as it is and never adjusted away | CBD-17 |
| BR-POS-139 | The expected cash is not shown to the person counting until the count is submitted | PBD-17 |
| BR-POS-140 | A shift cannot be closed while one of its QR payment requests is pending; each must first succeed, expire or be canceled. It can be closed with unpaid orders and unfinished preparation, which are listed for the next shift and must be acknowledged | PBD-18 |
| BR-POS-141 | A closed shift and its stored totals are never changed. Events that arrive later are recorded with their own time and shown as events after closing | CBD-18 |
| BR-POS-143 | An unpaid order stays open at its branch after its shift closes. When it is paid, the payment belongs to the collecting cashier and shift; the order keeps its creation time and creation shift | CBD-18 |
| BR-POS-144 | An order that is paid is never a receivable of a later shift; finishing its preparation later has no financial effect | CBD-18 |
| BR-POS-145 | A shift is never closed automatically. A shift open for more than 24 hours is flagged to users who may close it | PBD-18 |
| BR-POS-146 | When a shift opens, the difference between its opening cash and the previous shift's counted closing cash is recorded | PBD-18 |
| BR-POS-147 | The report of any past shift can be retrieved with its stored totals, ledger, participants, handover list and events after closing | CBD-17 |
| BR-POS-149 | A closed shift cannot be reopened | CBD-18 |
| BR-POS-150 | A discrepancy other than zero needs a note from the person closing | PBD-17 |

### 10.12 Promotions

| ID | Rule | Source |
| --- | --- | --- |
| BR-POS-151 | The server evaluates promotions whenever an order is priced. Staff cannot apply, choose or remove a promotion by hand | CBD-19 |
| BR-POS-152 | Promotions are typed rules with parameters. The MVP builds one type: buy N eligible items and get M eligible items free. A percentage off eligible items and a fixed amount off the order are possible later types and are not built until one is needed. There is no script or expression language | PBD-26 |
| BR-POS-153 | A promotion may restrict: eligible items or categories, minimum quantity, minimum order amount, service modes, branches, start and end date, time of day, and active status | CBD-19 |
| BR-POS-154 | At most one promotion applies to an order | CBD-19 |
| BR-POS-155 | Among the promotions an order qualifies for, the one with the largest discount in VND applies. Ties go to the higher configured priority, then to the promotion created first | PBD-29 |
| BR-POS-156 | An order is repriced on every change while it is unpaid and has no payment pending. Its pricing is frozen while a payment is pending and final once it is paid | PBD-30 |
| BR-POS-157 | Date and time-of-day conditions are evaluated against the order's creation time in the branch time zone | PBD-28 |
| BR-POS-158 | A free item is an ordinary order line that keeps its price and carries a discount equal to it. It is prepared, consumes its recipe and incurs cost like any other line | CBD-19 |
| BR-POS-159 | For "buy N get M free" the free units are the lowest-priced eligible units on the order; modifiers on a free unit are charged | PBD-27 |
| BR-POS-160 | The order stores the applied promotion's identity, version, terms and the discount per line. Later promotion changes never alter it | CBD-19 |
| BR-POS-161 | A promotion change creates a new version and is audited. A promotion that was applied to an order is deactivated, never deleted | CBD-23 |
| BR-POS-164 | A discount never exceeds the amount of the lines it applies to and is always stored per line. Should an order-level type be added, its discount is allocated to lines in proportion to their amounts, the remainder to the largest line | PBD-26 |
| BR-POS-165 | Canceled lines do not count toward a promotion's conditions | PBD-26 |

### 10.13 Receipts

| ID | Rule | Source |
| --- | --- | --- |
| BR-POS-166 | A receipt is produced from the stored order and payment data and shows: branch name and address, order and ticket number, date and time, item names with variant and modifiers, quantities, unit prices, discounts and free items, total payable, payment method and payment status | CBD-20 |
| BR-POS-167 | Printing is not part of the payment transaction. A print failure never changes an order or a payment | CBD-20 |
| BR-POS-168 | A reprint creates no order, sale or payment and is marked as a copy | CBD-20 |
| BR-POS-169 | Each print and reprint request is recorded with the user, the time and its kind | CBD-20 |
| BR-POS-170 | A receipt printed for an unpaid order states that it is unpaid | PBD-37 |
| BR-POS-171 | A receipt is an operational sales receipt and is not presented as a tax invoice | CBD-20 |

### 10.14 Costing

| ID | Rule | Source |
| --- | --- | --- |
| BR-POS-173 | Stock is valued by moving weighted average per branch and ingredient | PBD-14 |
| BR-POS-174 | A receipt into a positive balance sets the average to (balance × average + received quantity × received unit cost) ÷ (balance + received quantity) | PBD-14 |
| BR-POS-175 | A movement out of stock is valued at the average at that moment. The cost is stored on the movement and never recalculated | CBD-21 |
| BR-POS-176 | The part of a movement that takes the balance below zero is valued at the last known unit cost and marked provisional; the balance carries the provisional value of the outstanding shortage | PBD-14 |
| BR-POS-177 | A receipt into a negative balance first covers the shortage: the difference between the receipt cost and the provisional value of the covered quantity is posted on the receipt's own movement as a cost variance dated at the receipt, the shortage's provisional value is reduced in proportion, no earlier movement changes, and the rest of the receipt becomes stock at the receipt's unit cost | PBD-14 |
| BR-POS-178 | An ingredient that was never received has no known cost: its movements are valued at zero, provisional and shown as uncosted; the first receipt or opening stock posts the cost of the covered quantity as a variance, so no cost is lost | PBD-14 |
| BR-POS-179 | The ingredient cost of an order line is the sum of the costs of its consumption movements, packaging, modifiers and semi-finished ingredients included | CBD-21 |
| BR-POS-181 | A cost is corrected only by an explicit cost adjustment with permission and reason; it is audited and dated when it is made | CBD-21 |
| BR-POS-182 | Waste cost is reported apart from the cost of beverages sold | CBD-21 |
| BR-POS-183 | Any figure that includes a provisional or uncosted amount is marked as estimated in every report that shows it | CBD-21 |
| BR-POS-184 | A free promotional item has the same ingredient cost as a paid one | CBD-21 |
| BR-POS-185 | Stock gained by an adjustment or a count is valued at the current average, or at the last known average when the balance is not positive | PBD-14 |

### 10.15 Reporting

| ID | Rule | Source |
| --- | --- | --- |
| BR-POS-186 | Reports use the branch time zone, Asia/Ho_Chi_Minh; the business date is the calendar date in it. Times are stored in UTC | PBD-32 |
| BR-POS-187 | Order bookings (orders booked and their value) are dated by order creation. They are an operational indicator and are never labelled or added up as sales | PBD-31 |
| BR-POS-188 | Collections are dated by payment success and refunds by refund success | PBD-31 |
| BR-POS-189 | Costs are dated by the stock movement that carries them | PBD-31 |
| BR-POS-190 | Net sales = gross sales − discounts − sales refunds; estimated gross profit = net sales − cost of goods sold − negative-stock cost variance of the period, which is always shown as its own line | PBD-31, PBD-14 |
| BR-POS-191 | Bookings, sales and collections are separate figures with separate labels in every report | CBD-22 |
| BR-POS-195 | By shift, bookings belong to the shift in which the order was created, fulfilled sales to the shift in which the line was served, and collections and cash refunds to the shift in which they happened | CBD-18 |
| BR-POS-196 | Every report total equals the sum of the transactions it is drawn from, and the report lets an authorized user list those transactions | CBD-02 |
| BR-POS-197 | No report shows a figure named net profit, and estimated gross profit is always labelled as estimated | CBD-22 |
| BR-POS-198 | Reports show the booked orders of the selected period that are not yet fully served, the unpaid served sales and the prepayments not yet served | PBD-31 |
| BR-POS-211 | Fulfilled sales (gross sales, discounts, sales after discounts, orders served, best sellers) are recognized per order line when the line is served, and dated by that time. Creating or paying an order recognizes no sale | PBD-31 |
| BR-POS-212 | A succeeded refund amount allocated to a served line is a sales refund and reduces net sales on the date of the refund. An amount allocated to a canceled line is a returned prepayment: it is in refunds and net collections and never reduces sales | PBD-31 |
| BR-POS-200 | Employee activity is reported as counts and totals of recorded actions per user: orders created, payments collected, refunds, cancellations, adjustments | CBD-23 |

### 10.16 Audit

| ID | Rule | Source |
| --- | --- | --- |
| BR-POS-201 | Every command of this epic appends its audit record through the existing `AuditLog` in the transaction of the change | CBD-23 |
| BR-POS-202 | An audit record holds the acting user or system actor, branch, time, action, affected entity, correlation identifier, outcome and, where they apply, the values before and after and the reason | PTD-07 |
| BR-POS-203 | Audit records never contain passwords, one-time codes, tokens, provider credentials or full bank account details | CBD-23 |
| BR-POS-204 | No business operation edits or deletes an audit record | CBD-23 |
| BR-POS-205 | An automated action is recorded under a named system actor together with the order, payment notification, production batch or other event that caused it | CBD-23 |
| BR-POS-206 | Cancellation, refund, adjustment, count, waste, cash addition and removal, write-off and manual reconciliation always carry a reason | CBD-23 |
| BR-POS-207 | Operational audit records can be read with a branch-scoped permission and are filtered to the reader's branches | PTD-07 |
| BR-POS-208 | Permission and role changes that affect branch access are audited by the existing identity audit | CBD-23 |

Rule numbers are identifiers only: they are never reused or renumbered, and the gaps in the sequence carry no meaning.

## 11. Domain invariants

These must hold after every committed transaction and are the basis of the integration tests.

| ID | Invariant |
| --- | --- |
| INV-01 | Every operational row has exactly one branch, equal to the branch of its parent (a line's order, a payment's order, a refund's payment, a movement's source document) |
| INV-02 | No stock movement, cash ledger entry, payment status record, refund or audit record is ever updated or deleted |
| INV-03 | For every branch and ingredient: balance quantity = Σ movement quantities |
| INV-04 | For every order line: it has consumption movements if and only if it reached preparing, and at most one per ingredient |
| INV-05 | For every order: at most one payment is pending or succeeded |
| INV-06 | For every payment: Σ pending and succeeded refunds ≤ payment amount |
| INV-07 | For every provider transaction identifier: at most one payment notification record and at most one effect |
| INV-08 | For every branch: at most one open shift |
| INV-09 | For every shift: expected cash = Σ its cash ledger entries with their sign; every cash payment and cash refund has exactly one ledger entry |
| INV-10 | For every order: total = Σ non-canceled line amounts − discounts ≥ 0, and at most one promotion is applied |
| INV-11 | The production recipe graph has no cycle |
| INV-12 | A closed shift's stored totals equal the totals computed from its ledger and payments as they were at closing |
| INV-13 | No query returns a row of a branch outside the caller's allowed scopes |

## 12. Non-functional requirements

| ID | Area | Requirement |
| --- | --- | --- |
| NFR-01 | POS responsiveness | On the candidate stack with one branch, 200 menu items and 500 orders a day: the server answers add-line, start-preparation and confirm-cash-payment within 300 ms at the 95th percentile; the POS screen reacts to a tap within 100 ms (pressed state or progress); the branch menu is usable within 2 s of opening the POS |
| NFR-02 | Interaction count | A one-item takeaway sale paid in exact cash needs at most 5 taps from an open POS screen to "paid", and with quick service no further tap to start preparation |
| NFR-03 | Tablet and desktop | The POS, preparation and table screens work at 768 × 1024 and wider, in both orientations, with touch targets of at least 44 px; configuration and report screens follow the existing shell and breakpoints |
| NFR-04 | Vietnamese copy | All UI text is Vietnamese with vi-VN formats, written directly in components; amounts as `29.000 ₫`, dates as `dd/mm/yyyy HH:mm` |
| NFR-05 | Keyboard | Every POS action is reachable by keyboard in layout order; search has a shortcut; dialogs close with `Escape`; focus returns to the opener |
| NFR-06 | Accessibility | WCAG 2.1 AA on every new screen, checked by axe in the E2E suite as for existing screens |
| NFR-07 | Authorization and isolation | Every new command and query has one authorizer that checks the permission at the target branch; a test proves for every list and report that a user of branch A gets no row of branch B (INV-13) |
| NFR-08 | Transaction integrity | The effects listed as atomic in the domain design commit or roll back together; no financial or inventory effect is produced by an outbox consumer |
| NFR-09 | Idempotency | Every command of BR-POS-085 accepts a client idempotency key through the existing receipt mechanism and also enforces its exactly-once effect by a state check or unique constraint, so a retry after the receipt expires is still safe |
| NFR-10 | Concurrency | Concurrency tests run on PostgreSQL with parallel callers for: start preparation, confirm payment, refund, close shift, post count, and stock movements on the same ingredient. None may deadlock persistently, lose an update or double an effect |
| NFR-11 | Payment notifications | Duplicate, delayed, reordered, forged and wrong-amount notifications are each covered by a test with the outcome defined in BR-POS-102 to 106 |
| NFR-12 | External reconciliation | A pending QR payment reaches a final state within 2 minutes of its expiry without staff action; a verified transfer that fits no open request appears in the reconciliation queue within 2 minutes of its notification |
| NFR-13 | Recovery and auditability | Operational data is covered by the existing backup and restore procedures; after a restore the invariants INV-03, 05, 06, 08 and 09 can be verified by one administrative check |
| NFR-14 | Error and loading states | Every data view has the loading, empty, error-with-retry, permission-denied and session-expired states of `DESIGN.md`; a failed command says what did not happen and whether retrying is safe |
| NFR-15 | Observability | Each command is traceable by request and correlation identifier from the UI error to the server log and audit record; counters exist for payment notifications by outcome, pending payments, reconciliation queue length, open stock alerts and refund outcomes |
| NFR-16 | Maintainability | New code passes `task check:architecture` without raising a baseline entry; one test project for the new module; no new framework, broker, dispatcher or UI library |
| NFR-17 | Unavailability | When the server or network is unavailable the POS states it plainly, keeps nothing as if it were saved, and offers retry. Sales made on paper during an outage are entered afterwards as ordinary orders with a note; they carry the time of entry (PBD-38) |
| NFR-18 | Honest availability claims | Blue-green deployment removes downtime caused by deployments only. It does not protect against failure of the host, the network, PostgreSQL or the payment provider, and no document or screen may claim otherwise |

## 13. Business risks

| ID | Risk | Consequence | Mitigation |
| --- | --- | --- | --- |
| RISK-01 | The only running environment is DEMO on the owner's laptop, reachable through the tailnet | A shop cannot depend on it for daily sales; payment webhooks cannot reach it | A production environment and its availability target are an owner decision before go-live (OQ-03) |
| RISK-02 | No QR payment provider is chosen; capabilities differ, especially for refunds and test environments | The payment and refund design may need changes | Technical discovery before the payment increment (OQ-01); provider behind a port (PTD-09) |
| RISK-03 | Negative stock makes average cost an estimate | Gross profit could be read as exact | Provisional marking (BR-POS-176, 183); the costing ADR after DISC-04 before any cost figure is built (PBD-14) |
| RISK-04 | Recipes and opening stock are entered wrongly at the start | Stock and cost figures are wrong from day one | A guided opening count and a recipe review before go-live; counts correct the ledger without rewriting it |
| RISK-05 | Staff bypass the system when it is slow or down | Sales without records | NFR-01, NFR-02, NFR-17; quick-service mode |
| RISK-06 | Refund-capable staff have no second factor enrolled, or lose it | Refunds are blocked at the counter | Enrolment before go-live and a recovery procedure (OQ-09) |
| RISK-07 | Receipts and cash-register sales may fall under electronic invoice rules | Legal exposure outside this epic's scope | Legal evaluation by the owner (OQ-11); receipts are not presented as tax invoices (BR-POS-171) |
| RISK-08 | Delivery orders placed and paid through delivery platforms do not fit "cash or QR" | Such orders cannot be recorded as paid | Owner decision on how they are recorded (OQ-12) |
| RISK-09 | Thermal printing from a browser depends on the device and driver | Receipts may need a confirmation dialog or not print at all | Printer discovery (OQ-02); printing never blocks a sale (BR-POS-167) |
| RISK-10 | The epic is large | A long-running branch or an oversized pull request | A first vertical slice, then increments with their own gates ([roadmap](implementation-roadmap.md)) |

## 14. Decisions

The [decision register](decision-register.md) is the authoritative list. In summary:

- **Confirmed business decisions** (CBD-01 to 27) restate what the brief decided: negative stock is allowed, consumption happens once at preparation start, payment and fulfillment are independent, payment is by cash or QR with automatic QR verification, refunds need the permission and step-up authentication but no manager, the cash drawer is shared, one promotion applies per order, and the listed capabilities are out of the MVP.
- **Proposed decisions** (PBD-01 to 39, PTD-01 to 20) fill the choices the brief left open; each carries a status in the register. After the owner's review of 2026-12-18: per-line fulfillment (PBD-05) and no lines on paid orders (PBD-06) are approved; one new module (PTD-01) and the Phase 06 roadmap (PTD-19) are approved in principle; moving weighted average keeps its direction while negative-stock costing is settled in discovery (PBD-14); the refund channels (PBD-22) and the reporting basis (PBD-31) were revised as directed; line refunds stay a Should under stated invariants (PBD-23). After the second review of the same day: the revised sequence (PTD-19), the three priority changes, which lines a refund may cover (PBD-39) and the dedicated permission for a cash refund of a QR payment are approved; the refund policy for promotional orders follows the owner's preferred policy as a proposal that awaits confirmation (BR-POS-126, 213). Still proposals with a wide effect, each now with a proposed ADR from discovery: the default-and-override model (PBD-01), enabling the existing branch scope (PTD-02), extending the audit record (PTD-07), step-up through the existing OIDC client (PTD-08) and negative-stock costing (PBD-14).
- **Open questions** (OQ-01 to 14) need the owner and are not assumed (the register lists every outstanding owner decision): the payment provider (OQ-01), the printer and devices (OQ-02), where the system will run for daily use (OQ-03), second-factor enrolment (OQ-09), the legal evaluation of receipts (OQ-11) and platform-paid delivery orders (OQ-12).

## 15. Epic-level Definition of Done

- Every user story marked Must is implemented and its acceptance criteria pass as automated tests on PostgreSQL (and Keycloak where identity is involved); the 30 critical scenarios of the [traceability matrix](features-and-user-stories.md#traceability-critical-scenarios) pass end to end on the candidate stack.
- Every invariant of section 11 has a test, and the administrative consistency check of NFR-13 reports no violation after the full E2E run.
- Every blocking decision in the decision register is approved or replaced by the owner, and the documents are updated to match.
- `task verify`, `task test:integration`, `task test:security`, `task check:architecture`, `task test:scripts` and `task test:e2e` pass; `CI status` is green on the pull request of each increment.
- The public website, sign-in, identity administration and catalog administration behave as before (US-POS-069).
- `DESIGN.md`, `AGENTS.md`, the ADRs named in the roadmap, the permission documentation and the operator runbooks are updated; navigation shows only what works.
- No deferred capability (`DEF-*`) appears as a screen, a control or a placeholder.
- Deployment to DEMO or any other environment happened only with the owner's approval for that deployment.
