# EPIC-POS-001 — Features and user stories

**Status** Proposed; revision 2 of 2026-12-18 after the owner's first review. This document is the authoritative location of the features (`FEAT-POS-*`), user stories (`US-POS-*`) and acceptance criteria (`AC-US-POS-*`). Business rules (`BR-POS-*`), invariants (`INV-*`) and non-functional requirements (`NFR-*`) are defined once in the [epic specification](epic-specification.md) and only referenced here; decisions are in the [decision register](decision-register.md).

## How to read a story

- **Priority**: Must (the MVP is not usable without it), Should (in the MVP unless the owner removes it), Could (not planned for the MVP; built only if the owner asks for it).
- **Rules** lists the business rules the story implements. **Depends** lists stories that must exist first.
- Acceptance criteria are Given/When/Then. A criterion marked *(negative)* describes a refusal, a failure or an exception; "refused" always means the server refuses and nothing changes.
- Unless a criterion says otherwise: the acting user is signed in, holds the named permission at the branch concerned, and (for sales operations) participates in that branch's open shift (BR-POS-069). Every successful command is audited (BR-POS-201) and idempotent (BR-POS-085); these two are tested once per command and not repeated in each story.
- Refusal categories use the existing error codes: invalid input, permission denied, unauthenticated, conflict (already exists), concurrency conflict, failed precondition; step-up adds one proposed code, `step_up_required` (PTD-08).

## Feature decomposition

The decomposition proposed in the brief holds against the codebase; the features do not map one-to-one to technical modules (one module is proposed, PTD-01).

| Feature | Stories | Priority of the feature | Depends on |
| --- | --- | --- | --- |
| FEAT-POS-001 Branch Management | US-POS-001 to 003 | Must | — |
| FEAT-POS-002 Branch-scoped Access Control | US-POS-004 to 006 | Must | FEAT-POS-001 |
| FEAT-POS-003 Menu Management | US-POS-007 to 010 | Must | FEAT-POS-001, 002 |
| FEAT-POS-004 Ingredient Management | US-POS-011 to 012 | Must | FEAT-POS-002 |
| FEAT-POS-005 Recipe Management | US-POS-013 to 016 | Must | FEAT-POS-003, 004 |
| FEAT-POS-006 Inventory Management | US-POS-017 to 023 | Must | FEAT-POS-004 |
| FEAT-POS-007 Production Management | US-POS-024 to 026 | Must | FEAT-POS-005, 006 |
| FEAT-POS-008 Point of Sale | US-POS-027 to 037 | Must | FEAT-POS-003, 005, 006, 012 (open and join) |
| FEAT-POS-009 Table Management | US-POS-038 to 040 | Must | FEAT-POS-008 |
| FEAT-POS-010 Payment Management | US-POS-041 to 045 | Must | FEAT-POS-008, 012 |
| FEAT-POS-011 Cancellation and Refund Management | US-POS-046 to 049 | Must | FEAT-POS-010 |
| FEAT-POS-012 Shift and Cash Drawer Management | US-POS-050 to 055 | Must | FEAT-POS-002 |
| FEAT-POS-013 Promotion Management | US-POS-056 to 059 | Must | FEAT-POS-008 |
| FEAT-POS-014 Sales Receipt Printing | US-POS-060 to 061 | Must | FEAT-POS-008, 010 |
| FEAT-POS-015 Sales, Cost and Inventory Reporting | US-POS-062 to 067 | Must | all of the above |
| Cross-cutting | US-POS-068 to 070 | Must | — |

## Story review of 2026-12-18

All 70 stories were reviewed for unnecessary scope, overengineering, duplication and wrong priorities, as the owner asked. No story was removed. The owner approved the three priority changes and the revised sequence on 2026-12-18 (second review).

| Finding | Stories | Change |
| --- | --- | --- |
| Wrong priority: the expected-cash formula the owner confirmed (CBD-17) contains cash additions and removals, and a shop that banks cash during a shift has no other way to keep expected cash right | US-POS-052 | Should → **Must** |
| Unnecessary for one branch: a branch's own recipe matters only when a second branch prepares differently. The model keeps the company-or-branch scope, so adding it later needs no redesign | US-POS-015 | Must → **Should** |
| Unnecessary for one branch: nothing is deactivated while one branch operates | US-POS-003 | Should → **Could** |
| Overengineering: three promotion types were specified, and the owner has one promotion | US-POS-056, 057 | Only "buy N get M free" is built (BR-POS-152, PBD-26); the percentage and fixed-amount types are named, not built |
| Wrong sequence: resolving a reconciliation item needs step-up authentication, which the first draft delivered after QR payments | US-POS-045, 046 | Step-up and cash refunds now come before QR payments (roadmap 06.6b, 06.6c); US-POS-047 moves with QR |
| Wrong basis: criteria counted an order as a sale when it was created | US-POS-037, 040, 054, 059, 062, 063, 066 | Reworded to the five bases of PBD-31 |
| Gap: a refund could cover an item that was neither served nor canceled, and a paid order with one canceled line had no defined amount to return | US-POS-046, 048, 049 | BR-POS-209, 213 and the revised BR-POS-126; new criteria 046-15, 048-06, 048-07, 049-06 |
| Gap: a cash refund of a QR payment was an ordinary choice | US-POS-047 | An explicit exception (BR-POS-210); new criteria 047-09, 047-10 |
| A criterion promised what the system cannot know (every bank difference becomes a queue item) | US-POS-063 | AC-US-POS-063-04 reworded to the transactions the provider reports |
| Duplication, kept on purpose: these add no capability and exist to prove a critical scenario | US-POS-026, 059, 069 | None. They are verification stories; their criteria become tests of the stories they depend on |
| Overlap, kept: the shift report already shows per-participant totals (AC-US-POS-051-03) | US-POS-067 | None; it stays Should and is the first candidate to drop |
| Reviewed, no change: the remaining Must stories each trace to a confirmed decision or a critical scenario | — | — |

US-POS-048 stays Should as the owner directed. One consequence must be known when deciding whether to build it: without line refunds, a paid order on which one item is canceled while the others are served has no correct way to return that item's money, because refunding everything would give the served items away and re-entering them would deduct their ingredients twice.

Priorities after the review: 65 Must, 4 Should (US-POS-015, 037, 048, 067), 1 Could (US-POS-003).

---

## FEAT-POS-001 Branch Management

### US-POS-001 — Register and edit a branch

- **Actor** Owner · **Priority** Must · **Depends** — · **Rules** BR-POS-001, 002, 010, 012
- **Story** As the Owner, I want to register a branch with its code, name, address and time zone, so that operations can be recorded for it.
- **Business value** A second branch is configuration, not development (OBJ-5).
- **Acceptance criteria**
  - AC-US-POS-001-01 Given a user with `operations.branches.manage` at Global scope, when they create a branch with a new code, a name and an address, then the branch exists as active with time zone Asia/Ho_Chi_Minh and an audit record of the creation.
  - AC-US-POS-001-02 Given an existing branch, when its name or address is changed with the current version, then the change is stored and the audit record shows the values before and after.
  - AC-US-POS-001-03 *(negative)* Given a branch with code `Q1`, when another branch is created with code `Q1`, then it is refused as a conflict.
  - AC-US-POS-001-04 *(negative)* Given an existing branch, when a change of its code is requested, then it is refused as invalid input.
  - AC-US-POS-001-05 *(negative)* Given a user who holds `operations.branches.manage` only at one branch, when they create a branch, then it is refused with permission denied.
  - AC-US-POS-001-06 *(negative)* Given two users editing the same branch from the same version, when the second saves, then it is refused with a concurrency conflict and the screen offers to reload.

### US-POS-002 — Configure branch operating settings

- **Actor** Branch Manager · **Priority** Must · **Depends** US-POS-001 · **Rules** BR-POS-010, 011, 086, 107
- **Story** As a Branch Manager, I want to set my branch's operating settings (quick service, receipt header and footer text, QR request expiry), so that the POS matches how the branch works.
- **Business value** Branches differ without code changes.
- **Acceptance criteria**
  - AC-US-POS-002-01 Given `operations.branch_settings.update` at branch A, when quick service is switched on, then orders of branch A paid afterwards start preparation on payment (US-POS-035) and the change is audited with before and after.
  - AC-US-POS-002-02 Given no branch value for a setting that has a company default, when the setting is read, then the company default is the effective value.
  - AC-US-POS-002-03 *(negative)* Given a manager of branch A, when they change a setting of branch B, then it is refused with permission denied.
  - AC-US-POS-002-04 *(negative)* Given a QR expiry outside 1 to 60 minutes, when it is saved, then it is refused as invalid input.

### US-POS-003 — Deactivate a branch

- **Actor** Owner · **Priority** Could · **Depends** US-POS-001 · **Rules** BR-POS-009, 010
- **Story** As the Owner, I want to deactivate a branch that stopped operating, so that nobody records new operations for it while its history stays available.
- **Business value** Closed branches cannot receive entries by mistake.
- **Acceptance criteria**
  - AC-US-POS-003-01 Given a branch with no open shift and no unpaid or unfinished order, when it is deactivated, then new orders, shifts, receipts and movements for it are refused and its reports remain readable.
  - AC-US-POS-003-02 *(negative)* Given a branch with an open shift, when deactivation is requested, then it is refused with a failed precondition that names the open shift.
  - AC-US-POS-003-03 *(negative)* Given a branch with an unpaid order, when deactivation is requested, then it is refused with a failed precondition that names the number of open orders.
  - AC-US-POS-003-04 Given a deactivated branch, when it is reactivated by the Owner, then operations are accepted again and both changes are in the audit trail.

## FEAT-POS-002 Branch-scoped Access Control

### US-POS-004 — Give a user access to a branch

- **Actor** Owner · **Priority** Must · **Depends** US-POS-001 · **Rules** BR-POS-003, 006, 007, 208
- **Story** As the Owner, I want to assign roles to an employee for one or more branches, so that they can work only where they are authorized.
- **Business value** Staff access follows the business structure and uses the existing role administration.
- **Acceptance criteria**
  - AC-US-POS-004-01 Given an active branch A and a role "Thu ngân" containing cashier permissions, when the Owner assigns the role to a user at scope Branch A, then the user's effective permissions show those permissions with scope "Chi nhánh A".
  - AC-US-POS-004-02 Given a user with the cashier role at branch A, when the barista role is also assigned at branch A, then the user holds the union of both permission sets at branch A.
  - AC-US-POS-004-03 Given a user with a role at branch A, when the same role is assigned at branch B, then the user can work at both branches and at no other.
  - AC-US-POS-004-04 *(negative)* Given a branch identifier that does not exist or is deactivated, when a role is assigned at that branch scope, then it is refused as invalid input.
  - AC-US-POS-004-05 *(negative)* Given a role assignment at warehouse or resource scope, when it is requested, then it is refused as today.
  - AC-US-POS-004-06 *(negative)* Given the existing delegation rules, when a user assigns a role containing a permission they do not hold at a covering scope, then it is refused with permission denied.
  - AC-US-POS-004-07 Given a role assignment at branch A that is revoked, when the user's next request for branch A arrives, then it is refused with permission denied.

### US-POS-005 — Branch isolation

- **Actor** Any staff member · **Priority** Must · **Depends** US-POS-004 · **Rules** BR-POS-003, 004, 005 · **Invariants** INV-13
- **Story** As the Owner, I want every operation and every list limited to the branches a user is authorized for, so that staff of one branch cannot see or change another branch's data.
- **Business value** Confidentiality and accountability across branches.
- **Acceptance criteria**
  - AC-US-POS-005-01 *(negative)* Given a user authorized only for branch A, when they call any command with an order, shift, table, stock or payment identifier of branch B, then it is refused with permission denied and nothing about the resource is returned.
  - AC-US-POS-005-02 Given a user authorized only for branch A, when they list orders, movements, shifts, alerts or reports without a branch filter, then only rows of branch A are returned and counts cover branch A only.
  - AC-US-POS-005-03 *(negative)* Given a cursor obtained by a user of branch B, when a user of branch A presents it, then no row of branch B is returned.
  - AC-US-POS-005-04 Given a user holding the permission at Global scope, when they list without a branch filter, then rows of all branches are returned, each with its branch.
  - AC-US-POS-005-05 *(negative)* Given a user of branch A who hides nothing in the UI, when they call the API directly with a branch B filter, then the result is refused with permission denied (the UI restriction is not the control).
  - AC-US-POS-005-06 Given the automated isolation test, when it runs over every list, report and command of the module, then each is proven to refuse or exclude branch B for a branch A user.

### US-POS-006 — Choose the working branch

- **Actor** Any staff member · **Priority** Must · **Depends** US-POS-004 · **Rules** BR-POS-003, 007
- **Story** As a staff member authorized for more than one branch, I want to choose the branch I am working at, so that the POS shows that branch's menu, tables and shift.
- **Business value** One account serves staff who work at several branches.
- **Acceptance criteria**
  - AC-US-POS-006-01 Given a user authorized for exactly one branch, when they open the POS, then that branch is selected without a question.
  - AC-US-POS-006-02 Given a user authorized for branches A and B, when they open the POS, then they choose one of exactly A and B, and the choice is shown on every POS screen.
  - AC-US-POS-006-03 *(negative)* Given a user with no branch permission, when they open the POS address, then the permission-denied state is shown and no branch name is listed.
  - AC-US-POS-006-04 Given the chosen branch is kept in the browser, when the user's access to it is revoked, then the next request is refused and the user is asked to choose among the branches that remain.

## FEAT-POS-003 Menu Management

### US-POS-007 — Maintain the menu master

- **Actor** Owner · **Priority** Must · **Depends** US-POS-004 · **Rules** BR-POS-006, 013, 014, 020, 021
- **Story** As the Owner, I want to maintain beverage categories, items and their variants with default prices, so that all branches sell from one menu definition.
- **Business value** One place to define what is sold; no coupling with the equipment catalog.
- **Acceptance criteria**
  - AC-US-POS-007-01 Given `operations.menu.manage` at Global scope, when a category "Cà phê" and an item "Cà phê sữa đá" with variants "M" at 29,000 and "L" at 35,000 are created, then the item exists with two variants and their default prices.
  - AC-US-POS-007-02 Given an item created without sizes, when it is saved, then it has exactly one default variant.
  - AC-US-POS-007-03 Given an item used on past orders, when it is deactivated, then it can no longer be added to orders and past orders still show it.
  - AC-US-POS-007-04 *(negative)* Given a variant price that is negative or not a whole number of VND, when it is saved, then it is refused as invalid input.
  - AC-US-POS-007-05 *(negative)* Given an item referenced by an order, when its deletion is requested, then it is refused; only deactivation is offered.
  - AC-US-POS-007-06 Given the public catalog with published products, when menu items are created, changed or deactivated, then the public product list, product pages and catalog administration return the same data as before.
  - AC-US-POS-007-07 Given a default price change from 29,000 to 31,000, when the audit trail is read, then it shows the variant, 29,000 before and 31,000 after, the user and the time.

### US-POS-008 — Maintain modifiers

- **Actor** Owner · **Priority** Must · **Depends** US-POS-007 · **Rules** BR-POS-019, 020, 021
- **Story** As the Owner, I want to define modifier groups such as toppings with prices and attach them to items, so that staff can sell additions consistently.
- **Business value** Additions are priced and consumed correctly instead of being typed as notes.
- **Acceptance criteria**
  - AC-US-POS-008-01 Given a group "Topping" with minimum 0 and maximum 3 containing "Trân châu" at 7,000, when it is attached to an item, then the POS offers it for that item.
  - AC-US-POS-008-02 *(negative)* Given a group with maximum 1, when a line is added with two modifiers of that group, then it is refused as invalid input.
  - AC-US-POS-008-03 *(negative)* Given a group with minimum 1, when a line is added with none of its modifiers, then it is refused as invalid input.
  - AC-US-POS-008-04 Given a deactivated modifier, when the POS menu is loaded, then the modifier is not offered and past order lines still show it.

### US-POS-009 — Set branch availability and prices

- **Actor** Branch Manager · **Priority** Must · **Depends** US-POS-007 · **Rules** BR-POS-011, 015, 016, 017, 018, 021
- **Story** As a Branch Manager, I want to choose which items my branch sells, at which price, and mark an item as sold out, so that the POS reflects my branch.
- **Business value** Branch pricing and availability without copying the menu.
- **Acceptance criteria**
  - AC-US-POS-009-01 Given an item with default price 29,000 and no branch price, when it is listed at branch A, then branch A sells it at 29,000.
  - AC-US-POS-009-02 Given a branch price of 32,000 at branch A, when lines are added at branches A and B, then branch A charges 32,000 and branch B the default.
  - AC-US-POS-009-03 Given an open order at branch A with a line at 29,000, when the price becomes 32,000, then the existing line stays at 29,000 and a line added afterwards is 32,000.
  - AC-US-POS-009-04 Given paid orders of last week at 29,000, when the price changes today, then those orders, their receipts and last week's reports show unchanged totals.
  - AC-US-POS-009-05 Given an item marked sold out at branch A, when the POS menu of branch A is loaded, then the item is shown disabled; when the mark is removed it is sellable again.
  - AC-US-POS-009-06 *(negative)* Given a manager of branch A, when they set a price for branch B, then it is refused with permission denied.
  - AC-US-POS-009-07 *(negative)* Given a variant without an effective recipe, when it is listed at a branch, then it is refused with a failed precondition that names the missing recipe.

### US-POS-010 — See only what can be sold

- **Actor** Cashier · **Priority** Must · **Depends** US-POS-009, US-POS-013 · **Rules** BR-POS-015, 016, 022
- **Story** As a Cashier, I want the POS to show only the items my branch can sell, by category and by search, so that I never offer something unavailable.
- **Business value** Fewer wrong orders; faster selection.
- **Acceptance criteria**
  - AC-US-POS-010-01 Given items listed at branch A and items not listed there, when the POS menu of branch A is loaded, then only listed, active items with a price and a recipe appear, grouped by active category.
  - AC-US-POS-010-02 Given the search text "sua", when the cashier searches, then items whose name matches without regard to accents or case are shown.
  - AC-US-POS-010-03 *(negative)* Given an item removed from branch A's list after the POS loaded, when the cashier adds it from the stale screen, then it is refused with a failed precondition and the menu is refreshed.
  - AC-US-POS-010-04 *(negative)* Given a request that adds a line with a price supplied by the client, when it is processed, then the server's price is used and the supplied one is ignored.

## FEAT-POS-004 Ingredient Management

### US-POS-011 — Maintain ingredients

- **Actor** Owner or Inventory Staff with the master-data permission · **Priority** Must · **Depends** US-POS-004 · **Rules** BR-POS-023, 024, 026, 027, 028, 029, 030
- **Story** As the Owner, I want one list of ingredients with their base unit and kind, so that recipes and stock at every branch refer to the same thing.
- **Business value** Comparable stock and cost figures across branches.
- **Acceptance criteria**
  - AC-US-POS-011-01 Given `operations.ingredients.manage` at Global scope, when "Cà phê hạt" is created as raw with base unit gram, then it can be used in recipes and received at any branch.
  - AC-US-POS-011-02 Given "Hỗn hợp rau má" created as semi-finished with base unit millilitre, when production recipes are edited, then it can be chosen as an output.
  - AC-US-POS-011-03 *(negative)* Given an ingredient with a stock movement or a recipe line, when its base unit is changed, then it is refused with a failed precondition.
  - AC-US-POS-011-04 *(negative)* Given an ingredient used by a current recipe version, when it is deactivated, then it is refused and the recipes using it are named.
  - AC-US-POS-011-05 Given a deactivated ingredient, when receipts or new recipe versions are entered, then it cannot be chosen; its balances and history remain readable.
  - AC-US-POS-011-06 *(negative)* Given two ingredients, when the second is created with the same name as an active one, then it is refused as a conflict.

### US-POS-012 — Configure units and pack conversions

- **Actor** Owner or Inventory Staff with the master-data permission · **Priority** Must · **Depends** US-POS-011 · **Rules** BR-POS-024, 025, 026, 027
- **Story** As Inventory Staff, I want to enter quantities in the unit I buy or count in, so that I do not convert by hand.
- **Business value** Fewer entry errors on receipts and counts.
- **Acceptance criteria**
  - AC-US-POS-012-01 Given an ingredient in grams, when 5 kg is received, then the movement stores 5000 g together with the entered unit and factor.
  - AC-US-POS-012-02 Given a pack unit "Hộp" = 50 pieces configured for "Ống hút", when 3 hộp are received, then the balance rises by 150 pieces.
  - AC-US-POS-012-03 *(negative)* Given an ingredient in grams, when a quantity in millilitres is entered, then it is refused as invalid input: there is no conversion between dimensions.
  - AC-US-POS-012-04 Given the pack factor changes from 50 to 100, when earlier movements are read, then they keep factor 50 and their base quantities.
  - AC-US-POS-012-05 Given a quantity of 0.1 kg entered three times, when the balance is read, then it is exactly 300 g (no floating-point drift).
  - AC-US-POS-012-06 *(negative)* Given a pack factor of zero or less, or a quantity with more than 3 decimals of the base unit, when it is saved, then it is refused as invalid input.

## FEAT-POS-005 Recipe Management

### US-POS-013 — Define the recipe of a variant

- **Actor** Owner · **Priority** Must · **Depends** US-POS-007, US-POS-011 · **Rules** BR-POS-031, 032, 034, 035, 037, 039, 040
- **Story** As the Owner, I want to define which ingredients and quantities each variant uses, including packaging that differs between dine-in and takeaway, so that preparation deducts the right stock.
- **Business value** Stock and cost follow sales automatically (OBJ-1).
- **Acceptance criteria**
  - AC-US-POS-013-01 Given variant "Cà phê sữa đá M", when a recipe with coffee beans 18 g, condensed milk 30 ml and ice 150 g for all service modes and plastic cup, lid and straw 1 piece each for takeaway and delivery is published, then it is the variant's current company recipe, version 1.
  - AC-US-POS-013-02 Given that recipe, when one unit is prepared for a dine-in order, then beans, milk and ice are deducted and cup, lid and straw are not.
  - AC-US-POS-013-03 Given variants M and L with different quantities, when one of each is prepared, then each deducts its own recipe.
  - AC-US-POS-013-04 *(negative)* Given a recipe line with quantity zero, a negative quantity or a unit not valid for the ingredient, when the recipe is published, then it is refused as invalid input.
  - AC-US-POS-013-05 *(negative)* Given a recipe with no line, when it is published, then it is refused as invalid input.
  - AC-US-POS-013-06 *(negative)* Given the same ingredient twice with the same service-mode applicability, when the recipe is published, then it is refused as invalid input.

### US-POS-014 — Define the recipe of a modifier

- **Actor** Owner · **Priority** Must · **Depends** US-POS-008, US-POS-011 · **Rules** BR-POS-031, 035
- **Story** As the Owner, I want each topping or modifier to have its own ingredient use, so that additions are deducted too.
- **Business value** Toppings no longer disappear from stock unexplained.
- **Acceptance criteria**
  - AC-US-POS-014-01 Given modifier "Trân châu" with recipe 40 g of pearls, when a line of 2 drinks with that modifier is prepared, then 80 g of pearls are deducted in addition to the drinks' recipes.
  - AC-US-POS-014-02 Given a modifier that uses no stock (for example "Ít đá"), when it is saved without a recipe, then it is accepted and deducts nothing.
  - AC-US-POS-014-03 Given a line with two different modifiers, when it is prepared, then both modifier recipes are deducted once per unit.

### US-POS-015 — Use a branch-specific recipe

- **Actor** Branch Manager · **Priority** Should · **Depends** US-POS-013 · **Rules** BR-POS-006, 011, 031, 033
- **Story** As a Branch Manager, I want to publish my branch's own recipe for a variant, so that deductions match how my branch prepares it.
- **Business value** Accurate stock where branches differ.
- **Acceptance criteria**
  - AC-US-POS-015-01 Given a company recipe with 18 g beans and a branch A recipe with 20 g, when the variant is prepared at A and at B, then A deducts 20 g and B deducts 18 g.
  - AC-US-POS-015-02 Given branch A's recipe is withdrawn, when the variant is next prepared at A, then the company recipe applies.
  - AC-US-POS-015-03 *(negative)* Given a manager of branch A with `operations.recipes.manage` at A only, when they publish a company recipe or a recipe for branch B, then it is refused with permission denied.

### US-POS-016 — Keep recipe history

- **Actor** Owner, Branch Manager · **Priority** Must · **Depends** US-POS-013 · **Rules** BR-POS-032, 033, 036, 040
- **Story** As the Owner, I want recipe changes to create versions, so that past consumption can always be explained by the recipe in force at the time.
- **Business value** Stock history stays trustworthy after recipes change.
- **Acceptance criteria**
  - AC-US-POS-016-01 Given version 1 with 18 g beans, when version 2 with 20 g is published, then version 1 stays readable and unchanged.
  - AC-US-POS-016-02 Given a line prepared under version 1, when version 2 is published afterwards, then the line's movements still show 18 g and refer to version 1, and stock is not recalculated.
  - AC-US-POS-016-03 Given an order created under version 1 whose line starts preparation after version 2 is published, when it is prepared, then version 2 applies (resolution at preparation start).
  - AC-US-POS-016-04 *(negative)* Given a published version, when a change of its lines is requested, then it is refused; only a new version can be published.
  - AC-US-POS-016-05 Given the audit trail, when a recipe is republished, then the record names the variant, the scope, and the version before and after.

## FEAT-POS-006 Inventory Management

### US-POS-017 — Record opening stock

- **Actor** Inventory Staff · **Priority** Must · **Depends** US-POS-011 · **Rules** BR-POS-041, 042, 044, 050, 173
- **Story** As Inventory Staff, I want to enter the stock and unit cost a branch starts with, so that the ledger begins from the real situation.
- **Business value** Correct balances and costs from the first day.
- **Acceptance criteria**
  - AC-US-POS-017-01 Given no movement for coffee beans at branch A, when opening stock of 3000 g at 200 VND per g is recorded, then the balance is 3000 g, the average cost is 200, and one opening movement exists.
  - AC-US-POS-017-02 *(negative)* Given any movement for that branch and ingredient, when opening stock is recorded, then it is refused with a failed precondition that points to adjustments.
  - AC-US-POS-017-03 *(negative)* Given a user without `operations.stock.receive` at branch A, when they record opening stock, then it is refused with permission denied.

### US-POS-018 — Record a stock receipt

- **Actor** Inventory Staff · **Priority** Must · **Depends** US-POS-012 · **Rules** BR-POS-041, 044, 048, 049, 059, 134, 174, 177
- **Story** As Inventory Staff, I want to record what was received with its quantity and cost, so that stock and average cost are up to date.
- **Business value** Stock visibility and actual costs without a purchasing module.
- **Acceptance criteria**
  - AC-US-POS-018-01 Given a balance of 5000 g at average 200, when 5000 g at 230 per g is received, then the balance is 10,000 g and the average is 215.
  - AC-US-POS-018-02 Given a receipt entered as 5 kg at 230,000 per kg, when it is posted, then the movement stores 5000 g at 230 per g with the entered unit and cost.
  - AC-US-POS-018-03 Given a receipt, when it is posted, then it records branch, ingredient, quantity, unit, unit cost, time received, the posting user and the optional reference and note.
  - AC-US-POS-018-04 *(negative)* Given a quantity of zero or less, a negative unit cost or a time received in the future, when the receipt is posted, then it is refused as invalid input.
  - AC-US-POS-018-05 Given a posted receipt with a wrong quantity, when it is reversed, then a reversing movement referring to it is added, the original stays unchanged, and a correct receipt can be posted.
  - AC-US-POS-018-06 Given the same receipt submitted twice with the same idempotency key, when both are processed, then one movement exists.
  - AC-US-POS-018-07 Given a balance of −200 g, when a receipt arrives, then stock rises by the full received quantity and the cost is handled by BR-POS-177 (see US-POS-065).
  - AC-US-POS-018-08 Given no open shift at the branch, when a receipt, count, adjustment, waste entry or production batch is posted, then it is accepted: inventory work needs no shift.
  - AC-US-POS-018-09 Given a receipt posted today with a time received three days ago, when it is posted, then the average cost advances from its current value and no movement recorded in those three days changes its cost.

### US-POS-019 — Adjust stock manually

- **Actor** Inventory Staff, Branch Manager · **Priority** Must · **Depends** US-POS-017 · **Rules** BR-POS-041, 044, 045, 051, 057, 185, 206
- **Story** As an authorized user, I want to correct a balance with a stated reason, so that known errors are fixed without hiding what happened.
- **Business value** Corrections are explainable.
- **Acceptance criteria**
  - AC-US-POS-019-01 Given a balance of 800 g, when an adjustment of −50 g with reason "Đổ vỡ" and a note is posted, then the balance is 750 g and the movement shows quantity, reason, note, user and time.
  - AC-US-POS-019-02 Given earlier movements, when an adjustment is posted, then no earlier movement changes.
  - AC-US-POS-019-03 *(negative)* Given no reason code or an empty note, when the adjustment is posted, then it is refused as invalid input.
  - AC-US-POS-019-04 *(negative)* Given a user without `operations.stock.adjust` at the branch, when they post an adjustment, then it is refused with permission denied.
  - AC-US-POS-019-05 Given a balance of 20 g, when an adjustment of −50 g is posted, then it is accepted, the balance is −30 g and a negative-stock alert is open.
  - AC-US-POS-019-06 Given branches A and B, when the stock screens and commands are inspected, then none moves stock from one branch to the other, and no adjustment reason is offered for that purpose.

### US-POS-020 — Count stock and post the difference

- **Actor** Inventory Staff, Branch Manager · **Priority** Must · **Depends** US-POS-017 · **Rules** BR-POS-041, 052, 185, 206
- **Story** As an authorized user, I want to enter what I counted and let the system post the difference, so that recorded stock matches the shelf.
- **Business value** Theoretical and actual stock are reconciled with a trace.
- **Acceptance criteria**
  - AC-US-POS-020-01 Given a theoretical balance of 800 g, when a count of 750 g is posted, then the count shows theoretical 800, counted 750, difference −50, one count-adjustment movement of −50 g exists and the balance is 750 g.
  - AC-US-POS-020-02 Given a count equal to the theoretical balance, when it is posted, then no movement is created and the count still records that the ingredient was counted.
  - AC-US-POS-020-03 Given a count saved as a draft at 800 g theoretical and a sale that consumes 18 g before posting, when the count of 750 g is posted, then the difference is computed against 782 g.
  - AC-US-POS-020-04 Given a posted count, when it is opened, then it cannot be edited and shows who counted, who posted and when.
  - AC-US-POS-020-05 *(negative)* Given a user without `operations.stock.count` at the branch, when they post a count, then it is refused with permission denied.
  - AC-US-POS-020-06 *(negative)* Given two users posting the same draft count at once, when both requests arrive, then one posts and the other is refused with a conflict; the difference is posted once.
  - AC-US-POS-020-07 *(negative)* Given a negative counted quantity, when the count is saved, then it is refused as invalid input.

### US-POS-021 — Record waste and spoilage

- **Actor** Inventory Staff, Barista · **Priority** Must · **Depends** US-POS-017 · **Rules** BR-POS-045, 053, 182, 206
- **Story** As staff, I want to record ingredients thrown away with the reason, so that losses are visible and not mistaken for sales.
- **Business value** Waste is measured apart from consumption.
- **Acceptance criteria**
  - AC-US-POS-021-01 Given 2000 ml of fresh milk at average 30 VND per ml, when 500 ml is recorded as waste with reason "Hỏng", then the balance is 1500 ml and a waste movement of 15,000 VND exists.
  - AC-US-POS-021-02 Given that movement, when cost reports are read, then it appears under waste cost and not under cost of goods sold.
  - AC-US-POS-021-03 *(negative)* Given no reason, when waste is recorded, then it is refused as invalid input.

### US-POS-022 — See balances and movement history

- **Actor** Inventory Staff, Branch Manager, Owner · **Priority** Must · **Depends** US-POS-017 · **Rules** BR-POS-004, 042, 043, 046, 058 · **Invariants** INV-03
- **Story** As an authorized user, I want to see current stock per ingredient and every movement behind it, so that I can explain any balance.
- **Business value** Stock visibility (OBJ-2).
- **Acceptance criteria**
  - AC-US-POS-022-01 Given `operations.stock.read` at branch A, when the balances are opened, then each ingredient of branch A shows quantity in its base unit, average cost, threshold and alert state.
  - AC-US-POS-022-02 Given an ingredient, when its history is opened, then movements are listed newest first with type, quantity, resulting balance, source document, user and time, filterable by type and period, with cursor pagination.
  - AC-US-POS-022-03 Given a balance of −30 g, when it is shown, then it reads −30 g and is marked as negative.
  - AC-US-POS-022-04 Given any moment, when the sum of an ingredient's movements is compared with its balance, then they are equal.
  - AC-US-POS-022-05 Given a sale-consumption movement, when its source is opened, then the order and line that caused it are shown.

### US-POS-023 — Thresholds and stock alerts

- **Actor** Branch Manager, Inventory Staff · **Priority** Must · **Depends** US-POS-022 · **Rules** BR-POS-045, 046, 047
- **Story** As a Branch Manager, I want to set a minimum level per ingredient and be shown what is low or negative, so that I reorder in time and see discrepancies.
- **Business value** Shortages are noticed before service fails.
- **Acceptance criteria**
  - AC-US-POS-023-01 Given a threshold of 1000 g and a balance of 1010 g, when a movement leaves 990 g, then a low-stock alert for that ingredient is open after the same transaction.
  - AC-US-POS-023-02 Given an open low-stock alert, when a receipt brings the balance above the threshold, then the alert is closed with the time and remains in the alert history.
  - AC-US-POS-023-03 Given a balance of 10 g, when a movement leaves −8 g, then a negative-stock alert is open and visible to users with `operations.stock.read` at that branch.
  - AC-US-POS-023-04 Given an open alert, when further movements keep the condition, then the same alert is updated; no second alert is opened.
  - AC-US-POS-023-05 Given no threshold for an ingredient, when its balance falls, then no low-stock alert is raised, and a negative-stock alert is still raised below zero.
  - AC-US-POS-023-06 *(negative)* Given a manager of branch A, when they set a threshold for branch B, then it is refused with permission denied.

## FEAT-POS-007 Production Management

### US-POS-024 — Define a production recipe

- **Actor** Owner, Branch Manager · **Priority** Must · **Depends** US-POS-011 · **Rules** BR-POS-028, 031, 032, 037, 038 · **Invariants** INV-11
- **Story** As the Owner, I want to define what a batch of a semi-finished ingredient consumes and yields, so that production can be recorded consistently.
- **Business value** Prepared bases are tracked like any other stock.
- **Acceptance criteria**
  - AC-US-POS-024-01 Given semi-finished "Hỗn hợp rau má", when a production recipe with rau má 500 g, mung beans 200 g and sugar 150 g yielding 2000 ml is published, then it is the current version for that ingredient.
  - AC-US-POS-024-02 *(negative)* Given a raw ingredient, when it is chosen as the output of a production recipe, then it is refused as invalid input.
  - AC-US-POS-024-03 *(negative)* Given semi-finished X whose recipe uses Y, when a recipe for Y that uses X is published, then it is refused with a failed precondition that names the cycle.
  - AC-US-POS-024-04 *(negative)* Given a recipe that lists its own output as an input, when it is published, then it is refused.
  - AC-US-POS-024-05 *(negative)* Given a chain of semi-finished ingredients 3 levels deep, when a fourth level is published, then it is refused.

### US-POS-025 — Record a production batch

- **Actor** Inventory Staff, Barista · **Priority** Must · **Depends** US-POS-024, US-POS-017 · **Rules** BR-POS-045, 061, 062, 063, 064, 065, 067, 068
- **Story** As staff, I want to record that a batch was made with what was actually produced, so that raw stock goes down and semi-finished stock goes up.
- **Business value** Semi-finished stock and its cost are known.
- **Acceptance criteria**
  - AC-US-POS-025-01 Given the recipe of US-POS-024 and average costs of 40, 60 and 20 VND per g, when one batch producing 2000 ml is posted, then rau má falls by 500 g, mung beans by 200 g, sugar by 150 g, the mixture rises by 2000 ml, and its unit cost is (20,000 + 12,000 + 3,000) ÷ 2000 = 17.5 VND per ml.
  - AC-US-POS-025-02 Given the same batch producing 1800 ml, when it is posted, then the mixture rises by 1800 ml at 35,000 ÷ 1800 per ml and a yield variance of −200 ml is recorded.
  - AC-US-POS-025-03 Given actual sugar use of 170 g instead of 150 g entered on the batch, when it is posted, then 170 g is deducted and costed.
  - AC-US-POS-025-04 Given a batch, when it is posted, then it records branch, recipe version, employee and time, and all its movements refer to it.
  - AC-US-POS-025-05 Given the same batch submitted twice with the same idempotency key, or by two users at once, when processed, then inputs are deducted once and output is added once.
  - AC-US-POS-025-06 Given inputs with less stock than the batch needs, when it is posted, then it is accepted, the input balances are negative and alerts are open.
  - AC-US-POS-025-07 Given a batch that produced nothing, when it is posted with output 0, then inputs are deducted and their cost is recorded as production loss.
  - AC-US-POS-025-08 *(negative)* Given a failure while posting, when the transaction ends, then neither inputs nor output changed.

### US-POS-026 — Sell a beverage made with a semi-finished ingredient

- **Actor** Barista · **Priority** Must · **Depends** US-POS-025, US-POS-030 · **Rules** BR-POS-037, 066, 179
- **Story** As the Owner, I want a beverage that uses a prepared mixture to deduct only the mixture, so that raw ingredients are not counted twice.
- **Business value** Correct stock and cost for prepared bases.
- **Acceptance criteria**
  - AC-US-POS-026-01 Given a beverage whose recipe uses 250 ml of the mixture and a stock of 2000 ml, when one is prepared, then the mixture falls to 1750 ml and rau má, mung beans and sugar do not change.
  - AC-US-POS-026-02 Given the mixture's unit cost of 17.5, when that beverage is prepared, then the mixture's part of the line's cost is 4,375 VND.
  - AC-US-POS-026-03 Given no stock of the mixture, when the beverage is prepared, then it is accepted, the mixture's balance is −250 ml, an alert is open and no raw ingredient is deducted in its place.

## FEAT-POS-008 Point of Sale

### US-POS-027 — Create an order

- **Actor** Cashier · **Priority** Must · **Depends** US-POS-010, US-POS-051 · **Rules** BR-POS-001, 069, 070, 071, 072, 073, 085
- **Story** As a Cashier, I want to start an order for dine-in, takeaway or delivery in one step, so that I can serve quickly without asking for customer details.
- **Business value** Fast service; one record per sale.
- **Acceptance criteria**
  - AC-US-POS-027-01 Given an open shift at branch A in which the cashier participates, when they start a takeaway order, then an order exists at branch A with service mode takeaway, status created and unpaid, a branch-unique number, today's next ticket number, the creating user and the shift.
  - AC-US-POS-027-02 Given a new order, when it is saved without any customer name or phone number, then it is accepted; an optional label of up to 40 characters may be added.
  - AC-US-POS-027-03 Given a dine-in order, when a table of the same branch is chosen, then the order refers to it; a takeaway or delivery order refers to no table.
  - AC-US-POS-027-04 *(negative)* Given no open shift at the branch, when an order is created, then it is refused with a failed precondition and the POS offers to open a shift.
  - AC-US-POS-027-05 *(negative)* Given an open shift the user has not joined, when they create an order, then it is refused with a failed precondition and the POS offers to join.
  - AC-US-POS-027-06 *(negative)* Given a table of another branch or an inactive table, when it is chosen, then it is refused as invalid input.
  - AC-US-POS-027-07 Given the first order after midnight in the branch time zone, when it is created, then its ticket number starts again at 1 and its order number remains unique.
  - AC-US-POS-027-08 Given the create request is sent twice with the same idempotency key after a network error, when both arrive, then one order exists.

### US-POS-028 — Add items with size, modifiers and notes

- **Actor** Cashier · **Priority** Must · **Depends** US-POS-027 · **Rules** BR-POS-015, 017, 019, 022, 080, 151
- **Story** As a Cashier, I want to add items with their size, toppings, quantity and a preparation note, so that the order says exactly what to make and what to charge.
- **Business value** Correct charge and correct preparation from one entry.
- **Acceptance criteria**
  - AC-US-POS-028-01 Given an open order, when "Cà phê sữa đá" size M, quantity 2, with "Trân châu" and note "Ít ngọt" is added, then a line exists in status created with the stored names, unit price 29,000, modifier price 7,000, quantity 2 and line amount 72,000, and the order total is recalculated.
  - AC-US-POS-028-02 Given an item with one variant, when it is tapped, then the line is added without a size question.
  - AC-US-POS-028-03 *(negative)* Given a quantity of zero, a negative quantity or a quantity above 99, when the line is added, then it is refused as invalid input.
  - AC-US-POS-028-04 *(negative)* Given a variant not sellable at the branch, when it is added, then it is refused with a failed precondition.
  - AC-US-POS-028-05 *(negative)* Given a note longer than 200 characters, when the line is added, then it is refused as invalid input.
  - AC-US-POS-028-06 Given an order total, when it is shown, then it equals Σ (unit price + modifier prices) × quantity of non-canceled lines minus discounts, in whole VND.

### US-POS-029 — Edit an order before preparation

- **Actor** Cashier · **Priority** Must · **Depends** US-POS-028 · **Rules** BR-POS-070, 076, 084, 156
- **Story** As a Cashier, I want to change quantity, size, toppings or note, or remove an item, before it is prepared, so that mistakes cost nothing.
- **Business value** Corrections without waste or refunds.
- **Acceptance criteria**
  - AC-US-POS-029-01 Given a line in created on an unpaid order, when its quantity changes from 2 to 3, then the line and the order total are updated and promotions are re-evaluated.
  - AC-US-POS-029-02 Given a line in created, when it is removed, then it is canceled with no stock movement and the total is updated.
  - AC-US-POS-029-03 *(negative)* Given a line in preparing, prepared or served, when a change of quantity, variant or modifiers is requested, then it is refused with a failed precondition.
  - AC-US-POS-029-04 *(negative)* Given an order with a pending payment, when a line is changed, then it is refused with a failed precondition that names the pending payment.
  - AC-US-POS-029-05 *(negative)* Given two cashiers changing the same line from the same version, when the second saves, then it is refused with a concurrency conflict and shown the current line.
  - AC-US-POS-029-06 Given an order with no line in preparation, when its service mode changes from dine-in to takeaway, then the table reference is cleared and the order is repriced; with a line in preparation the change is refused.

### US-POS-030 — Start preparation

- **Actor** Barista · **Priority** Must · **Depends** US-POS-028, US-POS-013, US-POS-017 · **Rules** BR-POS-033, 035, 036, 045, 046, 047, 054, 077, 085, 175, 176 · **Invariants** INV-03, INV-04
- **Story** As a Barista, I want to mark an item as being prepared, so that its ingredients are deducted at that moment, once.
- **Business value** Stock follows what is actually made (OBJ-1, OBJ-3).
- **Acceptance criteria**
  - AC-US-POS-030-01 Given a created line of 2 × "Cà phê sữa đá M" on a takeaway order and the recipe of US-POS-013, when preparation starts, then the line is preparing and movements of −36 g beans, −60 ml milk, −300 g ice, −2 cups, −2 lids and −2 straws exist, each referring to the line and the recipe version, each with its cost.
  - AC-US-POS-030-02 Given the start request is repeated with the same idempotency key, when it arrives again, then the stored result is returned and no movement is added.
  - AC-US-POS-030-03 Given the start request is repeated with a different key after the first succeeded, when it arrives, then it is refused with a failed precondition (the line is already preparing) and no movement is added.
  - AC-US-POS-030-04 Given two baristas start the same line at the same moment, when both requests are processed, then exactly one succeeds and the ingredients are deducted once.
  - AC-US-POS-030-05 Given 10 g of beans in stock, when a line needing 18 g starts preparation, then it succeeds, the balance is −8 g, a negative-stock alert is open and the sale is not blocked.
  - AC-US-POS-030-06 Given an order with three created lines, when "start all" is used, then every created line starts in one transaction; lines already started are left as they are.
  - AC-US-POS-030-07 Given an order that is unpaid, when preparation starts, then it succeeds: payment is not a precondition.
  - AC-US-POS-030-08 *(negative)* Given a canceled line, when preparation is started, then it is refused with a failed precondition.
  - AC-US-POS-030-09 *(negative)* Given a user without `operations.orders.prepare` at the branch, when they start preparation, then it is refused with permission denied.
  - AC-US-POS-030-10 *(negative)* Given a database failure while recording movements, when the transaction ends, then the line is still created and no movement or balance changed.
  - AC-US-POS-030-11 Given two lines on different orders that use the same ingredients and start at the same moment, when both are processed, then both succeed and the balance equals the sum of both deductions.

### US-POS-031 — Mark items prepared and served

- **Actor** Barista, Cashier · **Priority** Must · **Depends** US-POS-030 · **Rules** BR-POS-074, 075, 078
- **Story** As staff, I want to mark an item ready and then handed over, so that everyone sees what is waiting and what is done.
- **Business value** Customers are not forgotten; status is shared.
- **Acceptance criteria**
  - AC-US-POS-031-01 Given a preparing line, when it is marked prepared and then served, then each change is stored with user and time and creates no stock movement.
  - AC-US-POS-031-02 Given all non-canceled lines served, when the order is read, then its fulfillment status is served whatever its payment status.
  - AC-US-POS-031-03 *(negative)* Given a created line, when it is marked prepared or served, then it is refused with a failed precondition: preparation must start first.
  - AC-US-POS-031-04 Given a paid order with all lines served, when it is read, then it no longer appears among active orders.

### US-POS-032 — Add items to an existing order

- **Actor** Cashier · **Priority** Must · **Depends** US-POS-030 · **Rules** BR-POS-054, 079, 156
- **Story** As a Cashier, I want to add items to an order that is not yet paid, so that a table's later items go on the same bill and are prepared separately.
- **Business value** Natural dine-in service without duplicate orders.
- **Acceptance criteria**
  - AC-US-POS-032-01 Given an unpaid order whose first two lines are served, when a third line is added, then it is created, the total rises, and the first two lines and their movements are unchanged.
  - AC-US-POS-032-02 Given that third line, when its preparation starts, then only its ingredients are deducted.
  - AC-US-POS-032-03 *(negative)* Given a paid order, when a line is added, then it is refused with a failed precondition and the POS offers a new order for the same table.
  - AC-US-POS-032-04 *(negative)* Given an order with a pending QR payment, when a line is added, then it is refused until the request is paid, canceled or expired.
  - AC-US-POS-032-05 *(negative)* Given a canceled order, when a line is added, then it is refused.

### US-POS-033 — Cancel before preparation

- **Actor** Cashier · **Priority** Must · **Depends** US-POS-028 · **Rules** BR-POS-074, 081, 165, 206
- **Story** As a Cashier, I want to cancel an item or a whole order that has not been prepared, so that nothing is deducted or charged for it.
- **Business value** No false consumption.
- **Acceptance criteria**
  - AC-US-POS-033-01 Given a created line of an unpaid order, when it is canceled with a reason, then it is canceled, no stock movement exists for it, and the order total and promotion are recalculated. On a paid order the stored prices and discounts do not change (BR-POS-156), and the cancellation is flagged when it leaves the promotion unearned (BR-POS-213).
  - AC-US-POS-033-02 Given an unpaid order whose lines are all created, when the order is canceled with a reason, then all lines and the order are canceled and no stock changed.
  - AC-US-POS-033-03 *(negative)* Given a user without `operations.orders.cancel` at the branch, when they cancel, then it is refused with permission denied.
  - AC-US-POS-033-04 *(negative)* Given no reason, when a cancellation is requested, then it is refused as invalid input.
  - AC-US-POS-033-05 Given a cancel request and a start-preparation request for the same line at the same moment, when both are processed, then exactly one takes effect: either the line is canceled with no movement, or it is preparing with its movements.

### US-POS-034 — Cancel after preparation began

- **Actor** Cashier, Barista · **Priority** Must · **Depends** US-POS-030 · **Rules** BR-POS-055, 074, 081, 082, 182, 206
- **Story** As staff, I want to cancel an item that was already started, so that the customer is not charged while the used ingredients are recorded as waste.
- **Business value** Losses are visible; stock stays correct.
- **Acceptance criteria**
  - AC-US-POS-034-01 Given a preparing or prepared line, when it is canceled with a reason, then it is canceled, its consumption movements remain, no new stock movement is created, and the line is classified as preparation waste.
  - AC-US-POS-034-02 Given that line, when reports are read, then its ingredient cost appears under waste cost and not under cost of goods sold, and its price is not in gross sales.
  - AC-US-POS-034-03 Given that line, when balances are read, then they equal the balances before the cancellation.
  - AC-US-POS-034-04 *(negative)* Given a served line, when cancellation is requested, then it is refused with a failed precondition that points to refund.
  - AC-US-POS-034-05 Given an unpaid order with one served and one preparing line, when the preparing line is canceled, then the order remains with the served line payable.
  - AC-US-POS-034-06 Given the cancel request is repeated, when it arrives again, then the line stays canceled once and is counted as waste once.

### US-POS-035 — Quick service for one person at the counter

- **Actor** An employee who is both Cashier and Barista · **Priority** Must · **Depends** US-POS-041, US-POS-030 · **Rules** BR-POS-054, 086 · **NFR** NFR-02
- **Story** As an employee doing both jobs, I want payment to start preparation and one tap to finish the order, so that I do not walk through steps that add nothing.
- **Business value** Speed at the counter; staff keep using the system when busy.
- **Acceptance criteria**
  - AC-US-POS-035-01 Given quick service on at the branch and a user holding both the payment and the preparation permission, when a cash payment is confirmed for an order with created lines, then the payment succeeds and those lines start preparation with their consumption in the same transaction.
  - AC-US-POS-035-02 Given a preparing line under quick service, when "Hoàn tất" is tapped, then the line is recorded as prepared and served with the same user and time.
  - AC-US-POS-035-03 Given a one-item takeaway order paid in exact cash, when the taps are counted from the open POS screen, then at most 5 are needed to reach paid and preparing.
  - AC-US-POS-035-04 Given quick service on and a user holding the payment permission but not the preparation permission, when they confirm a payment, then the payment succeeds and the lines stay created.
  - AC-US-POS-035-05 Given quick service off, when a payment is confirmed, then no line changes fulfillment status.

### US-POS-036 — See active orders and their status

- **Actor** Cashier, Barista · **Priority** Must · **Depends** US-POS-027 · **Rules** BR-POS-004, 073, 075, 078
- **Story** As staff, I want one view of the branch's active orders with ticket number, table or label, items and both statuses, so that I can find a customer's order without remembering faces.
- **Business value** Orders are identified by number, table and label.
- **Acceptance criteria**
  - AC-US-POS-036-01 Given active orders at branch A, when the view is opened, then each shows ticket number, service mode, table or label, lines with their fulfillment status, payment status and age, oldest waiting first.
  - AC-US-POS-036-02 Given a change made on another device, when at most 5 seconds pass, then the view shows it without a manual reload.
  - AC-US-POS-036-03 Given the view, when it is filtered to unpaid, to waiting for preparation or to ready for hand-over, then only matching orders are shown.
  - AC-US-POS-036-04 Given a ticket number or label typed into the search, when it matches, then the order is shown.
  - AC-US-POS-036-05 Given a paid order waiting for preparation and a served order waiting for payment, when the view is read, then both are shown with their two statuses stated separately.

### US-POS-037 — Write off an unpaid served order

- **Actor** Branch Manager · **Priority** Should · **Depends** US-POS-031 · **Rules** BR-POS-088, 206
- **Story** As a Branch Manager, I want to close an order that was served and will never be paid, with a reason, so that it stops appearing as open and the loss is recorded.
- **Business value** Receivables stay meaningful; losses are attributable. (PBD-36, needs approval.)
- **Acceptance criteria**
  - AC-US-POS-037-01 Given a served, unpaid order, when a user with `operations.orders.write_off` writes it off with a reason, then it is closed as uncollected, leaves the active and unpaid lists, and keeps its lines, consumption and history.
  - AC-US-POS-037-02 Given a written-off order, when reports are read, then its served lines are in fulfilled sales on the dates they were served and in an "uncollected" total, and in no collection figure.
  - AC-US-POS-037-03 *(negative)* Given an order with a line not yet served or canceled, when a write-off is requested, then it is refused with a failed precondition.
  - AC-US-POS-037-04 *(negative)* Given a cashier without the permission, when they request a write-off, then it is refused with permission denied.

## FEAT-POS-009 Table Management

### US-POS-038 — Configure tables

- **Actor** Branch Manager · **Priority** Must · **Depends** US-POS-001 · **Rules** BR-POS-091, 095
- **Story** As a Branch Manager, I want to define my branch's tables and their identifiers, so that dine-in orders can be attached to them.
- **Business value** Orders are found by table.
- **Acceptance criteria**
  - AC-US-POS-038-01 Given `operations.tables.manage` at branch A, when table "B4" is created, then it is available for dine-in orders at branch A only.
  - AC-US-POS-038-02 *(negative)* Given table "B4" at branch A, when another "B4" is created at branch A, then it is refused as a conflict; "B4" at branch B is accepted.
  - AC-US-POS-038-03 *(negative)* Given a table with an unpaid or unfinished order, when it is deactivated, then it is refused with a failed precondition.
  - AC-US-POS-038-04 Given a deactivated table, when the table view is opened, then it is not offered, and past orders still show it.

### US-POS-039 — See tables and their orders

- **Actor** Cashier · **Priority** Must · **Depends** US-POS-038, US-POS-027 · **Rules** BR-POS-092, 093, 094
- **Story** As a Cashier, I want to see which tables are occupied and open a table's orders, so that I can add items or take payment for the right customers.
- **Business value** Dine-in service without paper slips.
- **Acceptance criteria**
  - AC-US-POS-039-01 Given table B4 with one unpaid order, when the table view is opened, then B4 is shown as occupied with the number of open orders and the unpaid total.
  - AC-US-POS-039-02 Given table B4 with an open order, when a second order is created for B4, then both orders exist independently, each with its own lines, total, payment and ticket number.
  - AC-US-POS-039-03 Given two open orders at B4, when one is paid, then the other stays unpaid and B4 stays occupied.
  - AC-US-POS-039-04 Given all orders of B4 paid and served or canceled, when the table view is read, then B4 is free without any manual step.
  - AC-US-POS-039-05 Given the table view, when it is inspected, then it offers no control to merge tables, move an order to another table or split a bill.

### US-POS-040 — Serve first, pay later

- **Actor** Cashier · **Priority** Must · **Depends** US-POS-039, US-POS-031, US-POS-041 · **Rules** BR-POS-078, 079, 143
- **Story** As a Cashier, I want dine-in customers to receive their drinks and pay when they leave, so that the system supports how the shop serves tables.
- **Business value** Payment after service without losing track of what is owed.
- **Acceptance criteria**
  - AC-US-POS-040-01 Given a dine-in order at table B4, when its lines are prepared and served before any payment, then the order is served and unpaid and is listed under unpaid orders of B4.
  - AC-US-POS-040-02 Given that order, when the customer pays in cash, then the payment is for the current total, the order becomes paid and the table is freed.
  - AC-US-POS-040-03 Given that order still unpaid, when more items are added, prepared and served, then the amount to pay is the new total.
  - AC-US-POS-040-04 Given that order, when reports are read before payment, then its served lines count in fulfilled sales and in unpaid served sales, and not in collections.

## FEAT-POS-010 Payment Management

### US-POS-041 — Take a cash payment

- **Actor** Cashier · **Priority** Must · **Depends** US-POS-028, US-POS-050 · **Rules** BR-POS-069, 096, 097, 098, 099, 135 · **Invariants** INV-05, INV-09
- **Story** As a Cashier, I want to record cash received and see the change, so that the order is paid and the drawer record is right.
- **Business value** Cash sales reconcile to the drawer.
- **Acceptance criteria**
  - AC-US-POS-041-01 Given a takeaway order of 58,000 with created lines, when the cashier chooses cash, enters 100,000 and confirms, then a succeeded cash payment of 58,000 exists with received 100,000 and change 42,000, the order is paid, a cash-sale entry of +58,000 is in the shift's ledger, and the cashier and shift are recorded.
  - AC-US-POS-041-02 Given the exact-amount shortcut, when it is used, then received equals payable and change is 0.
  - AC-US-POS-041-03 *(negative)* Given an amount received below the amount payable, when it is confirmed, then it is refused as invalid input.
  - AC-US-POS-041-04 Given the confirm request is sent twice, with the same idempotency key or with a new one, when both are processed, then one succeeded payment and one ledger entry exist; the second with a new key is refused because the order is already paid.
  - AC-US-POS-041-05 Given two cashiers confirm cash for the same order at the same moment, when both are processed, then exactly one payment succeeds.
  - AC-US-POS-041-06 *(negative)* Given an order with no payable line or a canceled order, when payment is started, then it is refused with a failed precondition.
  - AC-US-POS-041-07 *(negative)* Given a user without `operations.payments.collect` at the branch, when they confirm a payment, then it is refused with permission denied.
  - AC-US-POS-041-08 Given a cash payment for an order whose lines are not yet prepared, when it succeeds, then the order is paid and its fulfillment status is unchanged (unless quick service applies, US-POS-035).

### US-POS-042 — Take a QR payment with automatic confirmation

- **Actor** Cashier, System (payment gateway) · **Priority** Must · **Depends** US-POS-028 · **Rules** BR-POS-096, 097, 098, 101, 102, 104, 110, 111
- **Story** As a Cashier, I want to show a QR code for the exact order amount and have the system confirm the transfer itself, so that I do not check screenshots or bank apps.
- **Business value** No false "paid" orders; no waiting on manual checks.
- **Acceptance criteria**
  - AC-US-POS-042-01 Given an unpaid order of 105,000, when the cashier chooses QR, then a pending payment request exists with amount 105,000, the order, the branch, a unique reference and an expiry time; the QR code is shown and the order is payment pending.
  - AC-US-POS-042-02 Given that request, when a verified provider notification arrives with the same reference and 105,000 into the configured account, then the payment is succeeded with the provider's transaction identifier and time, the order is paid, and the POS shows it within 5 seconds without a reload.
  - AC-US-POS-042-03 Given that payment succeeds before any line is prepared, when the order is read, then it is paid with fulfillment status created (payment before preparation).
  - AC-US-POS-042-04 Given a pending request, when the QR code is displayed or the customer shows a screenshot, then the order stays payment pending: the POS offers no control that marks a QR payment as paid.
  - AC-US-POS-042-05 Given a QR payment succeeds, when the shift's cash ledger is read, then it has no entry for it and expected cash is unchanged.
  - AC-US-POS-042-06 *(negative)* Given an order with a pending request, when a second request or a cash payment is started, then it is refused until the first is canceled, expired or paid.
  - AC-US-POS-042-07 *(negative)* Given the provider cannot be reached when the request is created, when the cashier chooses QR, then no pending payment remains, the order stays unpaid and the POS says the QR code could not be created.

### US-POS-043 — Handle payment notifications safely

- **Actor** System (payment gateway) · **Priority** Must · **Depends** US-POS-042 · **Rules** BR-POS-102, 103, 104, 105, 109, 112, 205 · **Invariants** INV-07 · **NFR** NFR-11
- **Story** As the Owner, I want only authentic, matching notifications to confirm a payment, once, so that revenue is neither invented nor doubled.
- **Business value** Financial integrity against duplicates, delays and forgery.
- **Acceptance criteria**
  - AC-US-POS-043-01 Given a succeeded QR payment, when the same notification (same provider transaction identifier) arrives again, then nothing changes: one payment, one status change, the same report totals; the duplicate is recorded as a duplicate.
  - AC-US-POS-043-02 Given the same notification delivered twice at the same moment, when both are processed, then exactly one confirms the payment.
  - AC-US-POS-043-03 *(negative)* Given a notification whose signature or secret is invalid or missing, when it arrives, then it is rejected, no payment changes and the rejection is recorded without its secret material.
  - AC-US-POS-043-04 *(negative)* Given a verified notification with the right reference and 100,000 instead of 105,000, when it arrives, then the payment is not confirmed, the order stays payment pending, and an item appears in the reconciliation queue with both amounts.
  - AC-US-POS-043-05 *(negative)* Given a verified notification with an unknown reference, when it arrives, then no order changes and an unallocated receipt appears in the reconciliation queue.
  - AC-US-POS-043-06 Given a verified notification, when it is processed, then the audit record names the system actor, the payment, the provider transaction identifier and the outcome, and contains no credential.
  - AC-US-POS-043-07 Given the provider retries after the server answered with an error, when the retry arrives, then it is processed as if it were the first delivery.
  - AC-US-POS-043-08 *(negative)* Given a notification endpoint call from a browser session or with staff credentials, when it arrives without valid provider authentication, then it is rejected: staff permissions do not authenticate a notification.

### US-POS-044 — Expiry, cancellation and late transfers

- **Actor** Cashier, System · **Priority** Must · **Depends** US-POS-042 · **Rules** BR-POS-106, 107, 108, 110, 114, 141 · **NFR** NFR-12
- **Story** As a Cashier, I want an unused QR request to end and a late transfer to be handled without losing money or rewriting records, so that unusual timing does not cause errors.
- **Business value** No lost transfers, no double charges.
- **Acceptance criteria**
  - AC-US-POS-044-01 Given a pending request and no transfer, when its expiry time passes, then within 2 minutes the payment is expired and the order is unpaid again; where the provider offers a status query, it is asked first.
  - AC-US-POS-044-02 Given a pending request, when the cashier cancels it and takes cash, then the request is canceled and the cash payment succeeds.
  - AC-US-POS-044-03 Given an expired request whose order is still unpaid with the same total, when a verified transfer for it arrives later, then the order becomes paid with a payment that carries the transfer's real time, and the late arrival is recorded.
  - AC-US-POS-044-04 Given a canceled request whose order was then paid in cash, when a verified transfer for the request arrives, then the order's cash payment is unchanged, no second payment is attached to the order, and an unallocated receipt for the amount appears in the reconciliation queue so that the money can be returned.
  - AC-US-POS-044-05 Given a transfer confirmed after the shift of its request was closed, when it is processed, then the closed shift's stored totals are unchanged, the payment is attributed to the shift open at that moment (or to none), and the closed shift's report lists it under events after closing.
  - AC-US-POS-044-06 Given a notification was lost, when the scheduled check asks the provider about a pending request and the provider reports it paid, then the payment is confirmed exactly as a notification would.
  - AC-US-POS-044-07 Given the provider cannot be asked when a request reaches its expiry, when the scheduled check runs, then the request expires by time and the order is unpaid again; a transfer reported later is handled as a late transfer (AC-US-POS-044-03, AC-US-POS-044-04), so no money is lost and nothing is confirmed without verification.

### US-POS-045 — Resolve uncertain payments

- **Actor** Branch Manager, Owner · **Priority** Must · **Depends** US-POS-043, US-POS-046 · **Rules** BR-POS-114, 115, 130, 206
- **Story** As a Branch Manager, I want a list of payments the system could not settle on its own and a controlled way to resolve each, so that every transfer ends up explained.
- **Business value** Money received always matches a record.
- **Acceptance criteria**
  - AC-US-POS-045-01 Given unallocated receipts, amount mismatches and uncertain requests at branch A, when a user with `operations.payments.reconcile` at A opens the queue, then each item shows type, amounts, reference, provider transaction identifier, times and the related order if any.
  - AC-US-POS-045-02 Given an unallocated receipt and an unpaid order of the same amount, when the user allocates it after step-up authentication with a reason and the bank reference, then the order is paid by a payment marked as manually reconciled and the item is closed.
  - AC-US-POS-045-03 Given an unallocated receipt that belongs to no order, when the user marks it as to be returned, then it stays in the queue until a user with the same permission confirms the return transfer with its bank reference after step-up authentication; it is never counted in sales or collections.
  - AC-US-POS-045-04 *(negative)* Given a user without step-up authentication in the last 5 minutes, when they resolve an item, then it is refused with `step_up_required`.
  - AC-US-POS-045-05 *(negative)* Given a cashier without `operations.payments.reconcile`, when they open or resolve the queue, then it is refused with permission denied.
  - AC-US-POS-045-06 Given a resolution, when reports are read, then the payment appears in collections marked as manually reconciled.

## FEAT-POS-011 Cancellation and Refund Management

### US-POS-046 — Refund an order in full with step-up authentication

- **Actor** Cashier or any employee with the refund permission · **Priority** Must · **Depends** US-POS-041, US-POS-050 · **Rules** BR-POS-056, 116, 117, 118, 119, 120, 121, 124, 127, 129, 130, 209 · **Invariants** INV-06, INV-09
- **Story** As an employee with the refund permission, I want to refund a paid order after confirming my identity with my authenticator, without waiting for a manager, so that the customer is served at once and the refund is attributable to me.
- **Business value** Fast customer service with strong accountability.
- **Acceptance criteria**
  - AC-US-POS-046-01 Given an order paid 58,000 in cash whose lines are all served, a user with `operations.refunds.create` at the branch who participates in the open shift and completed step-up authentication one minute ago, when they refund it in full with a reason, then a succeeded refund of 58,000 referring to the payment exists, a cash-refund entry of −58,000 is in the current shift's ledger, the order is refunded, and no other person's approval was involved.
  - AC-US-POS-046-02 *(negative)* Given the same user without step-up authentication in the last 5 minutes, when they request the refund, then it is refused with `step_up_required`, nothing changes, and the POS offers to authenticate; after authenticating the refund can be completed without re-entering the order.
  - AC-US-POS-046-03 *(negative)* Given a user without `operations.refunds.create` who has just completed step-up authentication, when they request a refund, then it is refused with permission denied.
  - AC-US-POS-046-04 *(negative)* Given a user with the refund permission at branch A only, when they refund an order of branch B, then it is refused with permission denied.
  - AC-US-POS-046-05 Given the refund request is sent twice, with the same idempotency key or with a new one, when both are processed, then one refund and one ledger entry exist; the second with a new key is refused because nothing remains refundable.
  - AC-US-POS-046-06 Given two users refund the same payment at the same moment, when both are processed, then the refunded total does not exceed 58,000.
  - AC-US-POS-046-07 *(negative)* Given no reason, when the refund is requested, then it is refused as invalid input.
  - AC-US-POS-046-08 Given a refund, when the original payment is read, then it is unchanged and shows 58,000 refunded against it.
  - AC-US-POS-046-09 Given a refund, when stock and fulfillment are read, then neither changed.
  - AC-US-POS-046-10 Given a refund of an order paid yesterday in a closed shift, when it succeeds today, then yesterday's shift and reports are unchanged and the refund is in today's shift and today's refunds.
  - AC-US-POS-046-11 *(negative)* Given a payment older than the refund period, when a refund is requested, then it is refused with a failed precondition.
  - AC-US-POS-046-12 Given any refund request that reached the command, when the audit trail is read, then it shows the user, branch, payment, amount, reason, time and outcome, including requests denied for permission or step-up, and no authentication code.
  - AC-US-POS-046-13 *(negative)* Given a cash refund and no open shift, or a user not in the shift, when it is requested, then it is refused with a failed precondition.
  - AC-US-POS-046-14 Given the step-up screen, when it is inspected, then authentication happens at Keycloak; the application never receives or stores the one-time code.
  - AC-US-POS-046-15 *(negative)* Given a paid order with a line that is neither served nor canceled, when a refund that covers that line is requested, then it is refused with a failed precondition and the POS offers to cancel the line first (BR-POS-209).

### US-POS-047 — Refund a QR payment and follow its real outcome

- **Actor** Employee with the refund permission, System · **Priority** Must · **Depends** US-POS-046, US-POS-042 · **Rules** BR-POS-111, 122, 123, 124, 125, 210
- **Story** As an employee with the refund permission, I want a QR refund to show whether the money really went back, so that nobody tells a customer it is done when it is not.
- **Business value** Refund status equals the financial truth.
- **Acceptance criteria**
  - AC-US-POS-047-01 Given a QR payment and a provider that refunds automatically, when a refund is requested, then the refund is pending, the order is refund pending, and reports do not count it.
  - AC-US-POS-047-02 Given that pending refund, when the provider confirms it, then the refund is succeeded with the provider's reference and the order is refunded.
  - AC-US-POS-047-03 *(negative)* Given that pending refund, when the provider reports failure, then the refund is failed, the order shows that the refund failed, reports do not count it, and a new attempt creates a new refund record linked to the failed one.
  - AC-US-POS-047-04 Given a pending refund, when the provider gives no answer, then it stays pending and is listed in the reconciliation queue; nothing marks it succeeded by time alone.
  - AC-US-POS-047-05 Given a QR payment, a user who also holds `operations.refunds.cash_for_qr` and an exception reason, when they choose the cash exception, then it is a cash refund under US-POS-046 that refers to the QR payment, is in the cash ledger and is flagged as a cash refund of a QR payment.
  - AC-US-POS-047-06 Given a QR payment and a provider that cannot refund it, or whose refund failed, when the employee requests the refund, then the POS offers the manual bank transfer as the channel, and the refund is pending as a manual transfer and becomes succeeded only when a user with `operations.payments.reconcile` confirms it after step-up authentication with the bank reference.
  - AC-US-POS-047-07 Given a QR refund through the provider or by bank transfer, when the cash ledger is read, then it has no entry for it.
  - AC-US-POS-047-08 Given a pending or failed refund, when another refund of the same payment is requested, then pending amounts count against the refundable amount and failed ones do not.
  - AC-US-POS-047-09 *(negative)* Given a QR payment and a user with `operations.refunds.create` but without `operations.refunds.cash_for_qr`, or with it but without an exception reason, when a cash refund is requested, then it is refused (permission denied, or invalid input) and the POS never preselects cash for a QR payment.
  - AC-US-POS-047-10 Given a cash refund of a QR payment, when the audit trail, the shift report and the collections report are read, then each shows it as an exception with its exception reason, apart from ordinary cash refunds.

### US-POS-048 — Refund individual items

- **Actor** Employee with the refund permission · **Priority** Should · **Depends** US-POS-046 · **Rules** BR-POS-119, 126, 164, 209, 213
- **Story** As an employee with the refund permission, I want to refund one item of a paid order, so that a single wrong drink does not require refunding everything.
- **Business value** Smaller refunds, less re-ordering; the only correct way to return one item's money when the rest of the order was served. (PBD-23: retained as Should; the invariants need approval.)
- **Acceptance criteria**
  - AC-US-POS-048-01 Given a paid order of 2 served lines at 29,000 and 45,000 without a promotion, when the 45,000 line is refunded, then a refund of 45,000 exists, the order is partially refunded and 29,000 remains refundable.
  - AC-US-POS-048-02 Given that order, when the second line is refunded later, then the order is refunded and nothing remains refundable.
  - AC-US-POS-048-03 *(negative)* Given a line already refunded, when it is refunded again, then it is refused.
  - AC-US-POS-048-04 Given a paid and served order of 4 eligible drinks at 35,000 entered as separate lines under "buy 3 get 1" (one free, 105,000 paid), when one of the three paid drinks is refunded, then the refund is 35,000, its stored net amount; the remaining lines keep their stored prices and discounts, and the free drink stays at a net amount of 0.
  - AC-US-POS-048-05 *(negative)* Given a refund of part of a line's quantity or of an arbitrary amount, when it is requested, then it is refused: whole lines only.
  - AC-US-POS-048-06 Given the refund of AC-US-POS-048-04, when the audit trail and the refund report are read, then the refund carries the "promotion eligibility invalidated" marker, because the three remaining drinks would not have qualified; and given instead a refund of the free drink, then the amount is 0 and the POS states this before anything is confirmed.
  - AC-US-POS-048-07 Given any sequence of line refunds on one payment, when the payment is read, then its pending and succeeded refunds equal the stored net amounts of the refunded lines, never exceed the payment, and no stored price, discount or applied promotion of the order changed after payment.

### US-POS-049 — Cancel a paid order

- **Actor** Cashier · **Priority** Must · **Depends** US-POS-033, US-POS-034, US-POS-046 · **Rules** BR-POS-081, 082, 127, 128
- **Story** As a Cashier, I want to cancel an order that was already paid and return the money, so that a customer who changes their mind is handled in one flow.
- **Business value** Cancellation and refund stay consistent.
- **Acceptance criteria**
  - AC-US-POS-049-01 Given a paid order with all lines created, when it is canceled with a reason, then its lines are canceled without stock movements and the order shows a refund due of the paid amount.
  - AC-US-POS-049-02 Given that order, when the refund is completed under US-POS-046 or US-POS-047, then the order is canceled and refunded.
  - AC-US-POS-049-03 Given a user who may cancel but not refund, when they cancel a paid order, then the cancellation succeeds, the refund due stays visible, and a user with the refund permission can complete it.
  - AC-US-POS-049-04 Given a paid order with a preparing line, when it is canceled, then that line becomes preparation waste, and the refund due is still the full paid amount.
  - AC-US-POS-049-05 Given an order with a refund due, when reports are read, then the payment is still in collections and no refund is counted until one succeeds.
  - AC-US-POS-049-06 Given a paid order on which one line is canceled and the others remain, when the order is read, then the refund due is the amount BR-POS-126 gives for that line, and it is returned by a line refund (US-POS-048).

## FEAT-POS-012 Shift and Cash Drawer Management

### US-POS-050 — Open a shift

- **Actor** Cashier, Branch Manager · **Priority** Must · **Depends** US-POS-004 · **Rules** BR-POS-131, 132, 135, 146 · **Invariants** INV-08
- **Story** As a Cashier, I want to open the branch's shift with the cash counted in the drawer, so that sales can start from a known amount.
- **Business value** Every shift's cash starts from a recorded count.
- **Acceptance criteria**
  - AC-US-POS-050-01 Given no open shift at branch A and `operations.shifts.open` at A, when a shift is opened with 500,000 opening cash, then an open shift exists with an opening entry of 500,000, the opener as its first participant, and the time.
  - AC-US-POS-050-02 *(negative)* Given an open shift at branch A, when another is opened, then it is refused as a conflict.
  - AC-US-POS-050-03 Given two users open a shift at branch A at the same moment, when both are processed, then exactly one shift exists.
  - AC-US-POS-050-04 Given the previous shift closed with 620,000 counted, when the new shift opens with 600,000, then the difference of −20,000 is recorded on the new shift.
  - AC-US-POS-050-05 *(negative)* Given negative opening cash, when the shift is opened, then it is refused as invalid input.
  - AC-US-POS-050-06 Given open shifts at branches A and B, when each is read, then they are independent.

### US-POS-051 — Join a shift and share the drawer

- **Actor** Cashier, Barista · **Priority** Must · **Depends** US-POS-050 · **Rules** BR-POS-008, 069, 133
- **Story** As an employee, I want to join the open shift under my own account, so that several of us use one drawer while each action stays mine.
- **Business value** Shared drawer with individual accountability.
- **Acceptance criteria**
  - AC-US-POS-051-01 Given an open shift at branch A, when a second employee with `operations.shifts.join` at A joins, then they are a participant with their joining time.
  - AC-US-POS-051-02 Given two participants who each take cash payments, when the ledger is read, then each entry names the employee who took it and the expected cash is one total for the drawer.
  - AC-US-POS-051-03 Given the shift report, when it is read, then it lists every participant and, per participant, the number and total of payments, refunds and cash movements they recorded.
  - AC-US-POS-051-04 *(negative)* Given an employee without access to branch A, when they join its shift, then it is refused with permission denied.
  - AC-US-POS-051-05 Given an employee already in the shift, when they join again, then nothing changes.
  - AC-US-POS-051-06 Given two employees, when the POS is inspected, then nothing asks them to share a sign-in: each is signed in individually.

### US-POS-052 — Add or remove drawer cash

- **Actor** Cashier, Branch Manager · **Priority** Must · **Depends** US-POS-050 · **Rules** BR-POS-135, 136, 137, 206
- **Story** As an authorized employee, I want to record cash put into or taken out of the drawer with a reason, so that expected cash stays right.
- **Business value** Cash moves that are not sales are explained.
- **Acceptance criteria**
  - AC-US-POS-052-01 Given an open shift, when a removal of 200,000 with reason "Nộp tiền về két" is recorded, then a ledger entry of −200,000 exists and expected cash falls by 200,000.
  - AC-US-POS-052-02 Given an open shift, when an addition of 100,000 with reason "Bổ sung tiền lẻ" is recorded, then expected cash rises by 100,000.
  - AC-US-POS-052-03 *(negative)* Given no reason, an amount of zero or less, or no `operations.shifts.cash_adjust`, when it is recorded, then it is refused.
  - AC-US-POS-052-04 Given a QR payment and a QR refund in the shift, when expected cash is computed, then neither is included.

### US-POS-053 — Close a shift with a cash count

- **Actor** Cashier, Branch Manager · **Priority** Must · **Depends** US-POS-050, US-POS-041 · **Rules** BR-POS-136, 138, 139, 140, 141, 149, 150 · **Invariants** INV-09, INV-12
- **Story** As the person closing, I want to enter the cash I counted and have the system record the expected amount and the difference, so that discrepancies are visible and nobody can adjust them away.
- **Business value** Cash accountability per shift.
- **Acceptance criteria**
  - AC-US-POS-053-01 Given opening cash 500,000, cash sales 1,250,000, cash refunds 58,000, an addition of 100,000 and a removal of 200,000, when the shift is closed with 1,580,000 counted, then expected cash is 1,592,000, the discrepancy is −12,000, both are stored with the counted amount, the closing user and time, and the shift is closed.
  - AC-US-POS-053-02 Given the closing screen, when the count has not been submitted, then expected cash is not shown.
  - AC-US-POS-053-03 Given a counted amount equal to expected, when the shift is closed, then the discrepancy is 0 and no note is required.
  - AC-US-POS-053-04 *(negative)* Given a discrepancy other than 0 and no note, when closing is confirmed, then it is refused as invalid input.
  - AC-US-POS-053-05 *(negative)* Given a pending QR payment request of the shift, when closing is requested, then it is refused with a failed precondition that lists the pending requests.
  - AC-US-POS-053-06 Given unpaid orders and lines still in preparation, when closing is requested, then the screen lists them, asks for acknowledgement, and closing then succeeds.
  - AC-US-POS-053-07 *(negative)* Given a closed shift, when a payment, cash movement, reopening or change of its count is requested, then it is refused.
  - AC-US-POS-053-08 Given two users close the same shift at the same moment, when both are processed, then it is closed once with one count.
  - AC-US-POS-053-09 *(negative)* Given a user without `operations.shifts.close` at the branch, when they close the shift, then it is refused with permission denied.
  - AC-US-POS-053-10 Given a closed shift, when its stored totals are compared with totals recomputed from its ledger and payments, then they are equal.

### US-POS-054 — Hand unpaid orders over to the next shift

- **Actor** Cashier · **Priority** Must · **Depends** US-POS-053, US-POS-040 · **Rules** BR-POS-143, 144, 195
- **Story** As a Cashier of the next shift, I want the orders that are still unpaid to be waiting for me, so that I can collect them without re-entering anything.
- **Business value** No lost or duplicated sales across shifts.
- **Acceptance criteria**
  - AC-US-POS-054-01 Given a dine-in order created and served in shift 1 and unpaid when shift 1 closes, when shift 2 opens, then the order is in shift 2's unpaid list with its original creation time, lines and fulfillment history.
  - AC-US-POS-054-02 Given that order, when a cashier of shift 2 takes cash for it, then the payment and its ledger entry belong to shift 2 and that cashier, with the actual payment time.
  - AC-US-POS-054-03 Given that payment, when reports are read, then the sale counts once, in shift 1 and on the date it was served, and the collection counts once, in shift 2 and on its payment date.
  - AC-US-POS-054-04 Given an order paid in shift 1 whose lines are still to be prepared, when shift 2 opens, then it appears in the preparation list, not in the unpaid list, and preparing it in shift 2 adds nothing to shift 2's cash or collections.
  - AC-US-POS-054-05 Given shift 1's stored report, when the order is paid in shift 2, then shift 1's stored totals are unchanged and its handover list still shows the order as unpaid at closing.

### US-POS-055 — Read past shift reports

- **Actor** Branch Manager, Owner · **Priority** Must · **Depends** US-POS-053 · **Rules** BR-POS-004, 141, 145, 147
- **Story** As a Branch Manager, I want to open any past shift's report, so that I can review cash, discrepancies and what was handed over.
- **Business value** Cash control after the fact.
- **Acceptance criteria**
  - AC-US-POS-055-01 Given a closed shift, when its report is opened, then it shows opening cash, each ledger total, expected, counted, discrepancy with its note, QR totals apart from cash, cash refunds of QR payments as exceptions, participants, the handover list and events after closing.
  - AC-US-POS-055-02 Given the shift list, when it is filtered by period, then shifts of the reader's branches are listed with their discrepancy, with cursor pagination.
  - AC-US-POS-055-03 Given a shift open for more than 24 hours, when users with `operations.shifts.close` open the POS or the shift list, then it is flagged.
  - AC-US-POS-055-04 *(negative)* Given a manager of branch A, when they open a shift of branch B, then it is refused with permission denied.

## FEAT-POS-013 Promotion Management

### US-POS-056 — Configure a promotion

- **Actor** Owner · **Priority** Must · **Depends** US-POS-007 · **Rules** BR-POS-006, 152, 153, 161
- **Story** As the Owner, I want to define a promotion by choosing its type and conditions, so that the POS applies it without staff remembering it.
- **Business value** Promotions are applied consistently and can be changed without development.
- **Acceptance criteria**
  - AC-US-POS-056-01 Given `operations.promotions.manage` at Global scope, when a promotion "buy 3 get 1 free" is saved for a set of eligible items, service mode delivery, branches A and B, 12:00 to 17:00, from 01/01 to 31/01, active, then it is stored as version 1 with exactly these parameters.
  - AC-US-POS-056-02 Given the engine's code and tests, when they are inspected, then the values 3, 1, 12:00, 17:00 and delivery appear only as configuration data and test fixtures.
  - AC-US-POS-056-03 Given a promotion applied to past orders, when its conditions are changed, then version 2 exists, version 1 stays readable, and the change is audited.
  - AC-US-POS-056-04 *(negative)* Given an end date before the start date, a time window with equal start and end, a buy or get quantity below 1, or no eligible item, when the promotion is saved, then it is refused as invalid input.
  - AC-US-POS-056-05 *(negative)* Given a promotion applied to an order, when its deletion is requested, then it is refused; it can be deactivated.
  - AC-US-POS-056-06 Given a deactivated promotion, when orders are priced, then it is not considered.

### US-POS-057 — Apply the best promotion automatically

- **Actor** Cashier (no action), System · **Priority** Must · **Depends** US-POS-056, US-POS-028 · **Rules** BR-POS-151, 154, 155, 157, 158, 159, 160, 164
- **Story** As a Cashier, I want the system to apply the right promotion by itself, so that I never calculate or forget one.
- **Business value** Customers get what was promised; staff make no pricing decisions.
- **Acceptance criteria**
  - AC-US-POS-057-01 Given the promotion of US-POS-056 and a delivery order created at 13:10 at branch A with 4 eligible drinks at 35,000, when it is priced, then one drink carries a discount of 35,000, the total is 105,000, and the order stores the promotion, its version and the discount per line.
  - AC-US-POS-057-02 Given the same order with 3 eligible drinks, when it is priced, then no discount applies and the POS may show that one more eligible drink would be free.
  - AC-US-POS-057-03 *(negative)* Given the same 4 drinks on a takeaway order, on an order created at 17:30, at a branch not configured, or with the promotion inactive, when it is priced, then no discount applies.
  - AC-US-POS-057-04 Given 4 eligible drinks at 45,000, 39,000, 35,000 and 29,000, when the promotion applies, then the 29,000 drink is the free one.
  - AC-US-POS-057-05 Given an order that qualifies for promotion P1 worth 35,000 and promotion P2 worth 20,000, when it is priced, then only P1 applies and the total discount is 35,000.
  - AC-US-POS-057-06 Given two qualifying promotions each worth 35,000, when the order is priced repeatedly, then the same one applies every time: the higher priority, or with equal priority the one created first.
  - AC-US-POS-057-07 Given a free drink with a 7,000 topping, when the order is priced, then the drink's price is discounted and the topping is charged.
  - AC-US-POS-057-08 Given the POS, when it is inspected, then it offers no control to choose, add or remove a promotion or to enter a discount.
  - AC-US-POS-057-09 Given an order created at 16:55 that qualifies, when it is paid at 17:10, then the promotion still applies (conditions are evaluated at the order's creation time).
  - AC-US-POS-057-10 Given a paid order with a promotion, when the promotion is changed or deactivated afterwards, then the order, its receipt and its reports are unchanged.

### US-POS-058 — Recalculate when the order changes

- **Actor** Cashier, System · **Priority** Must · **Depends** US-POS-057, US-POS-029 · **Rules** BR-POS-156, 165
- **Story** As a Cashier, I want the promotion to follow the order as I edit it, so that the total is always right before payment.
- **Business value** No stale discounts.
- **Acceptance criteria**
  - AC-US-POS-058-01 Given an unpaid order with 4 eligible drinks and one free, when one drink is removed before preparation, then the promotion no longer applies and the total is 105,000 for 3 drinks.
  - AC-US-POS-058-02 Given an unpaid order with 3 eligible drinks, when a fourth is added, then the promotion applies.
  - AC-US-POS-058-03 Given an unpaid order with a promotion and a line canceled after preparation, when it is repriced, then the canceled line does not count toward the conditions.
  - AC-US-POS-058-04 Given an order with a pending payment, when prices or promotions change, then the order's total does not change until the request ends.
  - AC-US-POS-058-05 Given a QR request that expired, when the order is next priced, then promotions are evaluated again with the order's creation time.

### US-POS-059 — Free items still use stock and cost

- **Actor** Barista, Owner · **Priority** Must · **Depends** US-POS-057, US-POS-030 · **Rules** BR-POS-158, 179, 184
- **Story** As the Owner, I want a free drink to be prepared and costed like any other, so that promotions show their real cost.
- **Business value** True cost of promotions.
- **Acceptance criteria**
  - AC-US-POS-059-01 Given an order with one free drink, when the order is read, then the free drink is an order line with its price, a discount equal to its price and a net amount of 0.
  - AC-US-POS-059-02 Given that line, when its preparation starts, then its recipe ingredients are deducted like any other line's.
  - AC-US-POS-059-03 Given that line once it is served, when reports are read, then its price is in gross sales and in discounts, and its ingredient cost is in cost of goods sold.
  - AC-US-POS-059-04 Given the receipt of that order, when it is printed, then the free drink is shown with its price and discount.

## FEAT-POS-014 Sales Receipt Printing

### US-POS-060 — Print a sales receipt

- **Actor** Cashier · **Priority** Must · **Depends** US-POS-041 · **Rules** BR-POS-166, 167, 169, 170, 171
- **Story** As a Cashier, I want to print the customer's receipt on the thermal printer, so that they have a record of what they bought and paid.
- **Business value** Customer confidence; proof of the transaction.
- **Acceptance criteria**
  - AC-US-POS-060-01 Given a paid order, when its receipt is printed, then it shows branch name and address, order and ticket number, date and time in `dd/mm/yyyy HH:mm`, each item with variant and modifiers, quantity and unit price, discounts and free items, total payable, payment method and payment status, in Vietnamese on an 80 mm layout.
  - AC-US-POS-060-02 Given an unpaid order, when its receipt is printed, then it states "Chưa thanh toán" and shows no payment method.
  - AC-US-POS-060-03 Given the print request, when it is made, then a print record with user, time and kind "original" exists.
  - AC-US-POS-060-04 *(negative)* Given the printer is off, out of paper or the print dialog is dismissed, when printing fails, then the order and its payment are unchanged, the POS says the receipt was not printed, and printing can be tried again.
  - AC-US-POS-060-05 Given a payment that just succeeded, when the automatic print fails, then the payment is still succeeded and no second payment or order exists.
  - AC-US-POS-060-06 Given the receipt, when it is read, then it does not present itself as a VAT or electronic invoice.
  - AC-US-POS-060-07 Given a refunded order, when its receipt is printed, then the payment status states the refund.

### US-POS-061 — Reprint a receipt

- **Actor** Cashier · **Priority** Must · **Depends** US-POS-060 · **Rules** BR-POS-168, 169
- **Story** As a Cashier, I want to print a receipt again, so that a customer who lost it or a failed print is handled without a new sale.
- **Business value** No duplicate sales caused by printing.
- **Acceptance criteria**
  - AC-US-POS-061-01 Given an order whose receipt was printed, when it is reprinted, then the copy is marked "Bản in lại" with the same order data.
  - AC-US-POS-061-02 Given a reprint, when orders, payments, the cash ledger, stock and reports are read, then none changed.
  - AC-US-POS-061-03 Given a reprint, when the print history is read, then it shows a record with user, time and kind "reprint".
  - AC-US-POS-061-04 *(negative)* Given a user without `operations.orders.read` at the branch, when they request a receipt, then it is refused with permission denied.
  - AC-US-POS-061-05 Given an order from a closed shift, when its receipt is reprinted, then it shows the order as it is stored, with its original date and time.

## FEAT-POS-015 Sales, Cost and Inventory Reporting

### US-POS-062 — Sales report

- **Actor** Owner, Branch Manager · **Priority** Must · **Depends** US-POS-041, US-POS-057 · **Rules** BR-POS-004, 186, 187, 190, 191, 197, 198, 211
- **Story** As the Owner, I want bookings and fulfilled sales by period, branch, shift, item, category and channel, so that I can follow the business without anyone typing figures.
- **Business value** Remote oversight (OBJ-4).
- **Acceptance criteria**
  - AC-US-POS-062-01 Given the transactions of the worked example in the epic specification, when the sales report for that date and branch is opened, then it shows 4 orders booked with a booked value of 234,000 and, as sales, gross sales 230,000, discounts 35,000, sales refunds 29,000, net sales 166,000, 3 orders served and average order value 65,000.
  - AC-US-POS-062-02 Given the report, when it is grouped by item, by category, by channel or by shift, then the groups add up to the ungrouped totals.
  - AC-US-POS-062-03 Given an order created and paid at 23:50 and served at 00:10 in the branch time zone, when the reports of both dates are read, then its booking and its collection are on the first date, its sale is on the second, and the first date shows it as a prepayment not yet served.
  - AC-US-POS-062-04 Given booked orders that are not yet fully served, served lines that are unpaid and paid lines that are not yet served, when the report is read, then it shows the number of open orders, the unpaid served sales and the prepayments not yet served, each under its own label.
  - AC-US-POS-062-05 Given the report, when its labels are read, then bookings are not called sales, sales are not called collections or revenue received, and nothing is called net profit.
  - AC-US-POS-062-06 Given best sellers, when they are listed, then items are ranked by quantity of served lines with their sales after discounts.
  - AC-US-POS-062-07 *(negative)* Given a manager of branch A, when they request the report for branch B or for all branches, then branch B is refused and "all" contains branch A only.
  - AC-US-POS-062-08 *(negative)* Given a period of more than 366 days, when it is requested, then it is refused as invalid input.

### US-POS-063 — Collections and payment report

- **Actor** Owner, Branch Manager · **Priority** Must · **Depends** US-POS-041, US-POS-042, US-POS-046 · **Rules** BR-POS-125, 188, 191, 195, 210, 212
- **Story** As the Owner, I want money actually received and refunded by method, date, shift and cashier, so that I can compare it with the drawer and the bank account.
- **Business value** Cash and bank reconciliation.
- **Acceptance criteria**
  - AC-US-POS-063-01 Given the worked example, when the collections report is opened, then it shows cash 97,000, QR 105,000, collections 202,000, refunds 29,000 in cash and net collections 173,000.
  - AC-US-POS-063-02 Given pending and failed refunds, when the report is read, then they are listed apart and not included in the refund total.
  - AC-US-POS-063-03 Given manually reconciled payments, when the report is read, then they are included and marked.
  - AC-US-POS-063-04 Given the transactions the provider reported for the configured account on a date, when they are compared with the QR payments of that date, then every reported transaction is matched to one payment or is an item in the reconciliation queue.
  - AC-US-POS-063-05 Given the report by shift, when cash sales and cash refunds are read, then they equal the corresponding totals of that shift's cash ledger.
  - AC-US-POS-063-06 Given a refund for a line that was canceled before it was served and a refund for a line that was served, when the reports are read, then both are in refunds and net collections, the first is shown as a returned prepayment and leaves net sales unchanged, and the second is a sales refund that reduces net sales.

### US-POS-064 — Stock and consumption report

- **Actor** Owner, Branch Manager, Inventory Staff · **Priority** Must · **Depends** US-POS-022, US-POS-030 · **Rules** BR-POS-004, 058, 189
- **Story** As a Branch Manager, I want consumption, balances, alerts, adjustments and waste for a period, so that I can plan purchases and find losses.
- **Business value** Inventory control without spreadsheets.
- **Acceptance criteria**
  - AC-US-POS-064-01 Given a period, when the consumption report is opened, then each ingredient shows quantity and cost consumed by sales, by production, by waste and by adjustments, in separate columns.
  - AC-US-POS-064-02 Given the report, when the current balances are shown, then they equal the balances of US-POS-022 and list open low-stock and negative-stock alerts.
  - AC-US-POS-064-03 Given a period, when opening balance + receipts + production output − consumption − waste ± adjustments is computed for an ingredient, then it equals the closing balance.
  - AC-US-POS-064-04 Given count adjustments in the period, when the report is read, then gains and losses are shown separately with their counts.

### US-POS-065 — Cost and estimated gross profit

- **Actor** Owner · **Priority** Must · **Depends** US-POS-018, US-POS-030, US-POS-062 · **Rules** BR-POS-173, 174, 175, 176, 177, 178, 179, 181, 182, 183, 184, 185, 190, 197
- **Story** As the Owner, I want ingredient and beverage costs based on what I paid, and an estimated gross profit, so that I know what my sales cost me without mistaking it for net profit.
- **Business value** Pricing and promotion decisions based on real costs.
- **Acceptance criteria**
  - AC-US-POS-065-01 Given beans received as 5 kg at 200,000 per kg and then 5 kg at 230,000 per kg, when a drink using 18 g is prepared, then the beans' part of its cost is 18 × 215 = 3,870 VND.
  - AC-US-POS-065-02 Given that drink was prepared before the second receipt, when the second receipt is posted, then the drink's stored cost stays 18 × 200 = 3,600 VND.
  - AC-US-POS-065-03 Given a balance of 10 g at average 200, when a drink using 18 g is prepared, then 10 g are costed at 200 as final and 8 g at 200 as provisional, and the balance is −8 g.
  - AC-US-POS-065-04 Given that balance of −8 g, when 1000 g at 230 is received, then a cost variance of 8 × 230 − 1,600 = 240 VND is posted on the receipt's movement at the receipt's date, the earlier movements are unchanged, the shortage's provisional value is 0, the balance is 992 g and the average is 230.
  - AC-US-POS-065-05 Given an ingredient never received, when it is consumed, then its cost is 0 and marked uncosted, and reports mark every total that includes it as estimated.
  - AC-US-POS-065-06 Given the worked example, when the profit report is opened, then it shows net sales 166,000, cost of goods sold 58,900, estimated gross profit 107,100 and, beside it, waste cost 12,500, with the label "Lợi nhuận gộp ước tính".
  - AC-US-POS-065-07 Given the report, when it is inspected, then no figure is named net profit and a note says operating expenses are not included.
  - AC-US-POS-065-08 Given a beverage, when its cost is shown, then it lists every consumed ingredient, packaging, modifiers and semi-finished ingredients included, with quantity, unit cost and amount.
  - AC-US-POS-065-09 Given a wrong receipt cost found later, when a user with `operations.stock.cost_adjust` posts a cost adjustment with a reason, then a cost-adjustment movement dated now exists, the average changes from now on, and no earlier movement's cost changes.
  - AC-US-POS-065-10 *(negative)* Given a user without `operations.reports.cost`, when they open cost or profit figures, then it is refused with permission denied, also where such figures would appear inside other screens.

### US-POS-066 — Reports reconcile to transactions

- **Actor** Owner, Branch Manager · **Priority** Must · **Depends** US-POS-062, US-POS-063, US-POS-064 · **Rules** BR-POS-196 · **Invariants** INV-03, INV-09, INV-12
- **Story** As the Owner, I want to open any report figure and see the transactions behind it, so that I can trust and check the numbers.
- **Business value** Reports are evidence, not estimates.
- **Acceptance criteria**
  - AC-US-POS-066-01 Given any total in the sales, collections, stock or shift reports, when it is opened, then the orders, payments, refunds or movements that make it up are listed, and their sum equals the total.
  - AC-US-POS-066-02 Given a period and a branch, when the served lines of the period are split into paid, unpaid and written off, then every line is in exactly one group and the three amounts add up to sales after discounts; and collections to date less refunds to date equal the paid served lines plus the prepayments not yet served plus refunds due.
  - AC-US-POS-066-03 Given the automated reconciliation test with randomly generated orders, payments, refunds, cancellations and stock movements, when the reports are computed, then every total equals an independent sum over the generated transactions.
  - AC-US-POS-066-04 Given the administrative consistency check, when it runs after the test suite, then it reports no violation of INV-03, INV-05, INV-06, INV-08 and INV-09.

### US-POS-067 — Employee activity

- **Actor** Owner, Branch Manager · **Priority** Should · **Depends** US-POS-062 · **Rules** BR-POS-008, 200
- **Story** As a Branch Manager, I want counts of what each employee recorded, so that I can follow up on unusual patterns.
- **Business value** Individual accountability beyond the shift report.
- **Acceptance criteria**
  - AC-US-POS-067-01 Given a period and a branch, when the activity report is opened, then each employee shows the number and total of orders created, payments collected, refunds, cancellations (before and after preparation), stock adjustments and cash movements.
  - AC-US-POS-067-02 Given a figure, when it is opened, then the underlying transactions are listed.
  - AC-US-POS-067-03 Given the report, when it is inspected, then it contains only recorded actions and no rating, score or estimate.

## Cross-cutting stories

### US-POS-068 — Operational audit trail

- **Actor** Owner, Branch Manager · **Priority** Must · **Depends** — · **Rules** BR-POS-201 to 208
- **Story** As the Owner, I want every relevant change recorded with who, where, when and why, so that any figure or dispute can be traced.
- **Business value** Accountability; a cross-cutting requirement delivered with each feature.
- **Acceptance criteria**
  - AC-US-POS-068-01 Given any command of this epic that succeeds, when the audit trail is read, then one record exists with the actor, branch, time, action, entity, correlation identifier and outcome, written in the command's transaction.
  - AC-US-POS-068-02 Given a command that fails and rolls back, when the audit trail is read, then no record claims the change happened.
  - AC-US-POS-068-03 Given a price, recipe, threshold, branch setting or promotion change, when its record is read, then it shows the values before and after.
  - AC-US-POS-068-04 Given a cancellation, refund, adjustment, count, waste entry, cash movement, write-off or manual reconciliation, when its record is read, then it shows the reason.
  - AC-US-POS-068-05 Given a payment confirmed by a notification or a request expired by the scheduled job, when its record is read, then it names the system actor and the originating payment and provider transaction.
  - AC-US-POS-068-06 Given all audit records produced by the test suite, when they are scanned, then none contains a one-time code, token, provider credential or session cookie.
  - AC-US-POS-068-07 Given the application's commands and contracts, when they are inspected, then none updates or deletes an audit record.
  - AC-US-POS-068-08 Given `operations.audit.read` at branch A, when the operational audit is listed, then only records of branch A are returned; identity audit records keep requiring the existing permission.
  - AC-US-POS-068-09 Given the architecture test, when a command handler of the module does not append an audit record, then the build fails.

### US-POS-069 — Existing website and identity are unaffected

- **Actor** Visitor, Administrator · **Priority** Must · **Depends** — · **Rules** BR-POS-013, 208
- **Story** As the Owner, I want the public website, sign-in and existing administration to behave as before, so that the new module adds without breaking.
- **Business value** No regression for customers or staff.
- **Acceptance criteria**
  - AC-US-POS-069-01 Given each increment, when the existing unit, integration, security, architecture and E2E suites run, then they pass without a weakened assertion, renamed test or raised fitness baseline.
  - AC-US-POS-069-02 Given the public website, when its pages, sitemap and product media are requested, then responses and the SSR first paint are unchanged, and the public bundle contains no POS or NG-ZORRO code beyond today's.
  - AC-US-POS-069-03 Given existing roles and grants at Global scope, when the branch scope is enabled, then their effective permissions are unchanged.
  - AC-US-POS-069-04 Given the existing data, when the new migrations are applied, then they are classified as expansions, existing tables keep their rows and formats, and a rollback to the previous release remains possible under `docs/deployment/blue-green.md`.
  - AC-US-POS-069-05 Given a user with no `operations.*` permission, when they sign in, then navigation and the dashboard show nothing of the new module.
  - AC-US-POS-069-06 Given command receipts, keyset cursors and outbox payloads written before the change, when they are read after it, then they are still valid.

### US-POS-070 — Behaviour when the server or network is unavailable

- **Actor** Cashier · **Priority** Must · **Depends** US-POS-027 · **Rules** BR-POS-085 · **NFR** NFR-14, NFR-17, NFR-18
- **Story** As a Cashier, I want the POS to tell me plainly when it cannot reach the server and to make retrying safe, so that I never believe an unsaved sale was saved or record one twice.
- **Business value** Honest failure handling in place of offline mode, which is deferred.
- **Acceptance criteria**
  - AC-US-POS-070-01 Given the server is unreachable, when a command is sent, then the POS shows that the action did not complete, keeps the entered data on screen and offers retry.
  - AC-US-POS-070-02 Given a command whose response was lost, when the cashier retries, then the same idempotency key is sent and the action takes effect once.
  - AC-US-POS-070-03 Given the server is unreachable, when the POS is inspected, then nothing is queued for later sending and nothing is shown as saved.
  - AC-US-POS-070-04 Given the session expired during service, when a command is sent, then the session-expired flow is shown and, after signing in, the user returns to the same order.
  - AC-US-POS-070-05 Given Keycloak is unavailable, when a signed-in session's token is due, then requests are refused as today (fail closed) and the POS says sign-in is unavailable.
  - AC-US-POS-070-06 Given sales made on paper during an outage, when they are entered afterwards, then they are ordinary orders with a note and the time of entry; no control backdates an order.

---

## Traceability: critical scenarios

The thirty scenarios the brief requires, each with the criteria that cover it.

| # | Scenario | Covered by |
| --- | --- | --- |
| 1 | A cashier creates and sells a takeaway order for cash | AC-US-POS-027-01, 028-01, 041-01, 035-03 |
| 2 | A customer pays through QR before preparation begins | AC-US-POS-042-01, 042-02, 042-03 |
| 3 | A dine-in customer receives beverages before payment | AC-US-POS-040-01, 040-02, 030-07 |
| 4 | Multiple separate orders belong to the same table | AC-US-POS-039-02, 039-03 |
| 5 | Duplicate payment confirmation does not duplicate revenue | AC-US-POS-043-01, 043-02, 041-04 |
| 6 | Duplicate preparation commands do not deduct ingredients twice | AC-US-POS-030-02, 030-03, 030-04 |
| 7 | A sale takes inventory below zero and creates an alert without blocking | AC-US-POS-030-05, 023-03, 026-03 |
| 8 | An authorized employee corrects a stock-count discrepancy | AC-US-POS-020-01, 020-04, 020-05 |
| 9 | Production consumes raw ingredients and creates semi-finished stock | AC-US-POS-025-01, 025-02, 025-05 |
| 10 | A beverage with a semi-finished ingredient consumes only that ingredient | AC-US-POS-026-01, 026-03 |
| 11 | Canceling an item before preparation consumes nothing | AC-US-POS-033-01, 033-05, 029-02 |
| 12 | Canceling after preparation keeps consumption, records waste, no double deduction | AC-US-POS-034-01, 034-02, 034-03, 034-06 |
| 13 | A refund needs the permission and step-up, without manager approval | AC-US-POS-046-01, 046-02, 046-14 |
| 14 | An unauthorized employee cannot refund even after MFA | AC-US-POS-046-03, 046-04 |
| 15 | Duplicate refund requests cannot refund the same amount twice | AC-US-POS-046-05, 046-06, 048-03 |
| 16 | A failed or pending external refund is not marked completed | AC-US-POS-047-01, 047-03, 047-04 |
| 17 | A free promotional item still consumes ingredients and incurs cost | AC-US-POS-059-02, 059-03 |
| 18 | An order eligible for several promotions receives only one | AC-US-POS-057-05, 057-06 |
| 19 | Changing menu prices does not alter historical order totals | AC-US-POS-009-03, 009-04 |
| 20 | Changing recipes does not alter historical ingredient consumption | AC-US-POS-016-02, 016-03 |
| 21 | Several employees use one cash drawer with individual accountability | AC-US-POS-051-01, 051-02, 051-03, 051-06 |
| 22 | Shift closing records actual cash and the difference from expected | AC-US-POS-053-01, 053-04, 053-10 |
| 23 | An unpaid post-payment order is handed over to the next shift | AC-US-POS-054-01, 054-02, 054-03 |
| 24 | A notification after shift closing does not rewrite closed records | AC-US-POS-044-05, 054-05, 053-07 |
| 25 | A user of branch A cannot access branch B | AC-US-POS-005-01, 005-02, 005-03, 005-06 |
| 26 | Reprinting a receipt creates no duplicate payment or sale | AC-US-POS-061-01, 061-02 |
| 27 | A printing failure does not invalidate a successful payment | AC-US-POS-060-04, 060-05 |
| 28 | Management reports reconcile against the transactions | AC-US-POS-066-01, 066-02, 066-03 |
| 29 | Acquisition cost changes follow the valuation policy | AC-US-POS-065-01, 065-02, 065-03, 065-04, 018-01 |
| 30 | Existing storefront and identity functionality remain unaffected | AC-US-POS-069-01 to 069-06, 007-06 |

## Traceability: business rules to stories

Every business rule is implemented by at least one story. Rules that apply to every command (BR-POS-001 to 005, 008, 041, 044, 085, 201 to 206) are tested once per command by shared test helpers and are listed here against the story that introduces them.

| Rules | Stories |
| --- | --- |
| BR-POS-001 to 012 | US-POS-001 to 006, 027 |
| BR-POS-013 to 022 | US-POS-007 to 010, 028, 069 |
| BR-POS-023 to 030 | US-POS-011, 012 |
| BR-POS-031 to 040 | US-POS-013 to 016, 024, 026, 030 |
| BR-POS-041 to 059 | US-POS-017 to 023, 030, 034, 046, 065 |
| BR-POS-061 to 068 | US-POS-025, 026 |
| BR-POS-069 to 088 | US-POS-027 to 037, 049 |
| BR-POS-091 to 095 | US-POS-038 to 040 |
| BR-POS-096 to 115 | US-POS-041 to 045 |
| BR-POS-116 to 130, 209, 210 | US-POS-046 to 049 |
| BR-POS-131 to 150 | US-POS-050 to 055 |
| BR-POS-151 to 165 | US-POS-056 to 059 |
| BR-POS-166 to 171 | US-POS-060, 061 |
| BR-POS-173 to 185 | US-POS-017, 018, 021, 030, 065 |
| BR-POS-186 to 200, 211, 212 | US-POS-054, 062 to 067 |
| BR-POS-201 to 208 | US-POS-068, 004 |
