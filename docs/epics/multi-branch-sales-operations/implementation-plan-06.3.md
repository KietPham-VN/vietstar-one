# EPIC-POS-001 — Increment 06.3 implementation plan

**Status** In progress, started 2026-12-19 after increment 06.2 closed (section 1). Scope is the 06.3 row of the
[implementation roadmap](implementation-roadmap.md), section 8: modifiers; branch prices, listing rules and sold-out;
pack units; modifier recipes, service-mode lines, recipe versions and history; table configuration. Stories US-POS-007
to 016 and 038; decisions PBD-01 and PBD-10, both approved by the owner on 2026-12-19
([decision register](decision-register.md#owners-direction-for-increment-063-2026-12-19)). Section 13 traces the
acceptance criteria.

## 1. Closing increment 06.2

Increment 06.2 is complete. The backend was merged in pull request #71 and the frontend in pull request #72
(`09f9340`), both on 2026-12-19, with the candidate administrator bootstrap (#69) and the `/admin/*/new` route fix (#70).
Its [plan](implementation-plan-06.2.md) traces every criterion it delivered (section 12). The quality gates added since
(pull request #73: SonarQube rules in the build and lint, CodeQL, OSV-Scanner and zizmor) apply to this increment. The
06.2 limits are resolved here or remain assigned:

| 06.2 limit | Resolution |
| --- | --- |
| Price changes with values before and after (AC-US-POS-068-03) | This increment: default and branch prices are audited before and after (section 4) |
| Branch operating settings, denied-attempt records, audit growth | Unchanged: 06.6a to 06.7, 06.6b, measured in 06.8 |

## 2. Pull requests

Each is reviewed on its own; none mixes two increments.

| Pull request | Content |
| --- | --- |
| Menu and tables (`claude/operations-06.3-menu`) | This plan; menu editing and deactivation; modifier groups; branch prices, listing and sold-out; order lines with modifiers; tables |
| Ingredients and recipes (stacked on the first) | Ingredient kind, editing, deactivation and pack units; receipts in pack units; service-mode recipe lines; modifier recipes; branch recipes; version history; consumption by service mode with modifiers |
| Frontend (stacked on the second) | The screens of sections 4 to 8, the POS modifier choice, the S3 end-to-end flow |

## 3. Decisions taken in this plan

Each follows the approved business decisions and the business rules; none adds a capability of a later increment.

1. **Effective values (PBD-01, BR-POS-011).** Company master data stays one definition. A branch stores only what
   differs: its listing of an item, a sold-out mark on an item or a modifier, a price per variant, its own recipe of a
   variant or modifier. The effective value is the branch's own value when one exists, otherwise the company default,
   resolved by one function per kind on the server at the moment it is used: the price when a line is added, the recipe
   when preparation starts (BR-POS-033). Nothing is copied when a branch starts selling an item.
2. **Service modes of a recipe line (PBD-10, BR-POS-034).** A line states the set of service modes it applies to,
   any non-empty subset of dine-in, takeaway and delivery; "all" is the full set. One recipe therefore holds the drink and
   its packaging for every mode. The same ingredient may appear twice only with disjoint sets (ice 150 g for dine-in,
   120 g for takeaway and delivery), so no order line ever consumes an ingredient twice from one recipe; overlapping sets
   are invalid input (AC-US-POS-013-06).
3. **Modifier groups are company master data** attached to items in an order (BR-POS-019). A modifier has a price of
   at least 0. A branch may mark a modifier sold out; it has no branch price (the brief asks for branch prices of
   variants only).
4. **Line pricing.** A line's unit price is the variant's effective price plus the prices of its modifiers, all stored
   on the line when it is added (BR-POS-017, 018, 022). The line keeps each modifier's name and price, so later changes
   never alter it. A request that adds a line without modifiers keeps its 06.1 canonical form, so stored receipts and
   their fingerprints stay valid.
5. **Branch listing, sold-out and prices.** Unlisting removes the item from the branch's POS; a sold-out item is shown
   disabled and refused when added (BR-POS-016, PBD-03). A branch price is kept per branch and variant whether or not
   the item is listed, so relisting restores it; removing it returns the variant to the default. Every change is audited
   with the effective value before and after.
6. **Recipe scope and history.** A recipe is identified by its subject (a variant or a modifier) and its scope (the
   company or one branch); each pair has its own versions 1, 2, ... (BR-POS-031, 032). A branch withdraws its own recipe
   by recording the withdrawal on its current version; the company recipe then applies (AC-US-POS-015-02), and a later
   branch version starts a new current recipe. The company recipe of a variant cannot be withdrawn (BR-POS-039); a
   modifier's company recipe can be superseded but, like the variant's, not removed. A modifier without a recipe
   consumes nothing (AC-US-POS-014-02).
7. **`operations.recipes.manage` becomes a branch permission.** The permission matrix gives it at Global for company
   recipes and at a branch for that branch's recipes. It leaves the company-only set of 06.2 (plan 06.2, section 3,
   point 9), so a branch-scoped grant of it is accepted; publishing a company recipe still checks Global. The two are
   separate requests with one scope marker each (ADR 0014, point 4).
8. **Pack units (BR-POS-025, 027).** A pack unit belongs to one ingredient, with a name and a factor greater than 0 in
   base units, three decimals. A receipt may be entered in a pack unit; the movement stores the unit, the factor in force
   and the base quantity, so a later factor change never alters it (AC-US-POS-012-04). A pack unit is removed by
   deactivating it. Recipes stay in base or standard units.
9. **Ingredient lifecycle (BR-POS-027 to 029).** Kind is raw or semi-finished. Production recipes and batches, which
   give the semi-finished kind its stock, belong to 06.4; in 06.3 a semi-finished ingredient can be defined, used in
   sale and modifier recipes (BR-POS-037) and received. The base unit cannot change once a movement or a recipe line
   uses the ingredient; deactivation is refused while a current recipe version uses it and names those recipes.
10. **Tables (BR-POS-091, 095).** A table belongs to one branch with a code unique there; it is deactivated, never
    deleted. Orders do not reference tables before dine-in orders arrive in 06.5, so in 06.3 no table has an open order:
    the deactivation check of AC-US-POS-038-03 and the history of AC-US-POS-038-04 are completed with 06.5, which adds
    the reference (section 12). A new permission `operations.tables.manage` is checked at the table's branch.

## 4. Menu (US-POS-007 to 010)

| Request | Scope and permission | Effect |
| --- | --- | --- |
| `UpdateMenuCategory`, `SetMenuCategoryActive` | Company, `menu.manage` | Name and position; deactivation and reactivation; version checked |
| `UpdateMenuItem` | Company, `menu.manage` | Name, category, sizes: rename, price, add, deactivate (at least one active); each price change audited before and after (AC-US-POS-007-07) |
| `SetMenuItemActive` | Company, `menu.manage` | A deactivated item is not sold anywhere; past lines keep their names (AC-US-POS-007-03). There is no delete request (AC-US-POS-007-05) |
| `CreateModifierGroup`, `UpdateModifierGroup`, `SetModifierGroupActive` | Company, `menu.manage` | Group with minimum and maximum and its modifiers with prices; deactivation of a modifier or a group |
| `SetItemModifierGroups` | Company, `menu.manage` | The groups an item offers, in order |
| `SetBranchVariantPrice` | Branch, `branch_menu.manage` | Branch price or none; effective price before and after in the audit trail |
| `SetBranchItemSoldOut`, `SetBranchModifierSoldOut` | Branch, `branch_menu.manage` | Sold-out mark on and off |
| `UnlistBranchMenuItem` | Branch, `branch_menu.manage` | The item leaves the branch's POS |
| `GetBranchMenuSettings` | Branch, `menu.read` | The branch's own values: listing, sold-out marks, prices |
| `GetMenu`, `GetBranchMenu` | Extended | Modifier groups and attachments; the POS menu with effective prices, sold-out items and modifiers marked |
| `AddOrderLine` | Extended | Optional modifiers, checked against the item's groups, minimum and maximum (AC-US-POS-008-02, 008-03), active and not sold out |

## 5. Tables (US-POS-038)

`CreateTable` (branch), `UpdateTable` and `SetTableActive` (the table's branch), all with `operations.tables.manage`;
`ListTables` with `operations.branches.read` at the branch. Codes are 1 to 10 characters, unique within the branch.

## 6. Ingredients and pack units (US-POS-011, 012)

`CreateIngredient` gains the kind; `UpdateIngredient` (name, kind, base unit with the BR-POS-027 check) and
`SetIngredientActive`; `SetIngredientPackUnits` with `operations.ingredients.manage` at Global. `ReceiveStock` accepts a
pack unit instead of a standard unit; the movement gains the pack unit and the factor. `ListIngredients` returns kind
and pack units.

## 7. Recipes (US-POS-013 to 016)

| Request | Scope and permission | Effect |
| --- | --- | --- |
| `PublishRecipe` | Company, `recipes.manage` | Extended: subject is a variant or a modifier; lines carry service modes |
| `PublishBranchRecipe`, `WithdrawBranchRecipe` | Branch, `recipes.manage` | A branch version of a variant's or modifier's recipe; its withdrawal |
| `GetRecipe` | Any branch, `recipes.read` | The company recipe of a subject: current version or a named one, and the list of versions |
| `GetBranchRecipe` | Branch, `recipes.read` | The branch's own recipe of a subject with its versions, and the effective recipe |

`StartLinePreparation` resolves, at the order's branch, the effective recipe of the variant and of each modifier on the
line, keeps the lines that apply to the order's service mode and deducts each quantity times the line quantity
(BR-POS-035, 036). Each movement names the recipe version it came from; the consumption key becomes source line,
ingredient and recipe, so a modifier and a drink that use the same ingredient write two movements.

## 8. Frontend

Following `DESIGN.md`, the existing tokens and NG-ZORRO, with the loading, empty, error, permission-denied and
session-expired states:

- **Thực đơn** (company menu): item editing with sizes and prices, deactivation; modifier groups and their attachment.
- **Thực đơn chi nhánh**: at the working branch, listing, sold-out marks and branch prices, with the effective price.
- **POS**: sold-out items disabled; the modifier choice with the group limits; the line shows its modifiers.
- **Nguyên liệu**: kind, editing, deactivation with the recipes that block it, pack units; receipts in pack units.
- **Công thức**: service-mode columns per line, modifier recipes, the branch's own recipe with withdrawal, and the
  version history with each version readable.
- **Bàn** (branch settings): tables of the working branch.

## 9. Migrations

One migration per backend pull request, each an expansion (ADR 0011, `SchemaCompatibility`): new tables (modifier
groups, modifiers, item groups, line modifiers, branch prices, branch modifier marks, tables, pack units), nullable or
defaulted columns (sold-out mark, recipe subject and scope, service modes, movement pack unit and factor), the
ingredient kind check widened and the consumption and recipe-version keys replaced by wider ones. A migration that
alters a column or adds a unique index to an existing table declares its phase with the reason, as the classifier
requires.

## 10. Test list (written before the code)

| Test | Proves |
| --- | --- |
| `MenuEditingTests` | Item, size and category editing with versions and audit before and after; deactivation stops sales and keeps past lines; at least one active size |
| `ModifierTests` | Groups with limits; attachment; a line with modifiers is priced and stored; minimum and maximum refused; inactive and sold-out modifiers refused; canonical form without modifiers unchanged |
| `BranchMenuTests` | Effective price; branch price at A only; open lines keep their price; sold-out shown disabled and refused; unlisting; stale add refused; settings read; isolation |
| `TableTests` | Codes unique per branch; deactivation and reactivation; scope |
| `IngredientLifecycleTests`, `PackUnitTests` | Kind; base unit locked by use; deactivation refused with the recipes named; pack receipts and factor history; exact decimals |
| `RecipeScopeTests`, `RecipeHistoryTests` | Service-mode lines and their overlap rule; modifier recipes; branch recipes and withdrawal; versions immutable; consumption by version (scenario 20) |
| `AuthorizationTests` (harness) | Every new request registered, refused without its permission and outside its branch |
| `TransportTests` | The new RPCs over gRPC-Web |
| Web unit tests and E2E | The screens and S3: two sizes, a topping, a branch price and takeaway packaging sold; a new recipe version leaves earlier consumption unchanged |

## 11. Order of work

1. Documents: this plan, 06.2 closure, decision register.
2. Menu editing, modifiers, branch values, order lines with modifiers, tables; transport and contracts; first pull
   request.
3. Ingredients, pack units, recipes and consumption; transport and contracts; second pull request.
4. Frontend, E2E with screenshots; third pull request.

## 12. Known limits

- AC-US-POS-038-03 and 038-04 need orders that reference a table, which arrive with dine-in orders in 06.5; until then
  no table has an order, so deactivation is always allowed and there is no history to show.
- AC-US-POS-011-02 ("can be chosen as an output of a production recipe") needs production recipes, built in 06.4; 06.3
  defines the semi-finished kind that 06.4 requires.
- AC-US-POS-013-02 is proved by the recipe resolution for every service mode; the POS creates dine-in and delivery
  orders from 06.5.

## 13. Acceptance traceability

Tests in `tests/Vietstar.Operations.Tests` run on PostgreSQL; the transport tests call the real gRPC-Web listener. Web
specs are in `apps/web/src/app/features` (named without `.spec.ts`); the E2E specs in `apps/web/e2e` run with axe
(WCAG 2.1 AA) on the candidate stack, as do the 06.1 and 06.2 specs.

| Criterion | PostgreSQL and transport tests | Web and E2E |
| --- | --- | --- |
| AC-US-POS-007-01, 007-02, 007-04 | 06.1 `MenuTests`; editing: `MenuEditingTests.Editing_from_an_old_version_or_dropping_a_size_is_refused` | `menu-item-edit-page`, `menu-item-create-page`; `operations-menu` (E2E) |
| AC-US-POS-007-03 | `MenuEditingTests.A_deactivated_item_is_not_sold_and_past_lines_keep_it` | `menu-item-edit-page`, `menu-page`; `operations-menu` (E2E) (a category stopped and resumed) |
| AC-US-POS-007-05 | No request deletes a menu item, size, modifier or group (contract); `MenuEditingTests.Editing_from_an_old_version_or_dropping_a_size_is_refused` | `menu-page`, `menu-item-edit-page`: deactivation only, no delete action |
| AC-US-POS-007-06 | The catalog suites (`Vietstar.Catalog.Tests`) run unchanged | The catalog specs run unchanged |
| AC-US-POS-007-07, 068-03 | `MenuEditingTests.A_default_price_change_is_audited_before_and_after` | `menu-item-edit-page`; `operations-menu` (E2E) (a size price changed) |
| AC-US-POS-008-01 | `ModifierTests.An_attached_group_is_offered_and_a_line_with_modifiers_is_priced_and_stored`, `TransportTests.Menu_branch_values_and_tables_over_the_wire` | `modifier-group-page`, `order-screen`; `operations-menu` (E2E) (a topping sold on the POS) |
| AC-US-POS-008-02, 008-03 | `ModifierTests.Group_limits_are_enforced` | `modifier-group-page`, `pos-logic`; `operations-menu` (E2E) |
| AC-US-POS-008-04 | `ModifierTests.A_deactivated_modifier_is_not_offered_and_past_lines_keep_it` | `modifier-group-page` |
| AC-US-POS-009-01, 009-07 | 06.1 `MenuTests` | 06.1 `operations-sales` (E2E) |
| AC-US-POS-009-02 | `BranchMenuTests.A_branch_price_applies_at_its_branch_only` | `branch-menu-page`; `operations-menu` (E2E) (a branch price set and removed) |
| AC-US-POS-009-03, 009-04 (scenario 19) | `BranchMenuTests.A_price_change_leaves_open_lines_and_past_orders_unchanged` | Server rule only: the screens show the effective price |
| AC-US-POS-009-05 | `BranchMenuTests.A_sold_out_item_is_shown_disabled_and_refused_until_the_mark_is_removed` | `branch-menu-page`, `order-screen`; `operations-menu` (E2E) (an item and a topping sold out) |
| AC-US-POS-009-06 | `BranchMenuTests.A_manager_of_one_branch_cannot_set_another_branch_s_values`, `AuthorizationTests` | `branch-menu-page` (actions only with the permission at the branch) |
| AC-US-POS-010-01, 010-04 | 06.1 `MenuTests`; sold-out and modifiers: `BranchMenuTests`, `ModifierTests` | `order-screen`; 06.1 `operations-sales` (E2E) |
| AC-US-POS-010-03 | `BranchMenuTests.An_item_removed_from_the_list_is_refused_from_a_stale_screen` | `branch-menu-page` |
| AC-US-POS-038-01, 038-02 | `TableTests.A_table_belongs_to_its_branch_with_a_code_unique_there`, `TableTests.Tables_are_managed_at_their_own_branch_only` | `branch-tables` |
| AC-US-POS-038-03, 038-04 | Deactivation and reactivation: `TableTests.A_table_is_renamed_deactivated_and_reactivated_never_deleted`; the open-order check and past orders with 06.5 (section 12) | `branch-tables` |
| AC-US-POS-011-01, 011-02 | `IngredientLifecycleTests.Raw_and_semi_finished_ingredients_are_created_and_edited`, `TransportTests.Ingredients_and_recipes_over_the_wire`; output of a production recipe with 06.4 (section 12) | `ingredients-page`; `operations-recipes` (E2E) |
| AC-US-POS-011-03 | `IngredientLifecycleTests.The_base_unit_is_locked_once_the_ingredient_is_used` | `ingredients-page`; `operations-recipes` (E2E) (base unit locked) |
| AC-US-POS-011-04, 011-05 | `IngredientLifecycleTests.Deactivation_is_refused_while_a_current_recipe_uses_the_ingredient`; the screen reads the blocking recipes with `GetIngredientUse`: `TransportTests.Ingredients_and_recipes_over_the_wire` | `ingredients-page`; `operations-recipes` (E2E) (deactivation refused, naming the recipe) |
| AC-US-POS-011-06 | `IngredientLifecycleTests.Raw_and_semi_finished_ingredients_are_created_and_edited` | `ingredients-page`; `operations-recipes` (E2E) |
| AC-US-POS-012-01, 012-03, 012-05 | `PackUnitTests.Standard_units_convert_exactly`; 06.1 `InventoryTests` | `receipt-unit`; 06.1 `operations-sales` (E2E) |
| AC-US-POS-012-02, 012-04 | `PackUnitTests.A_receipt_in_a_pack_unit_adds_its_base_quantity_and_keeps_the_factor`, `TransportTests.Ingredients_and_recipes_over_the_wire` | `receipt-unit`, `stock-packs`; `operations-recipes` (E2E) (a receipt in packs) |
| AC-US-POS-012-06 | `PackUnitTests.Invalid_pack_units_and_pack_receipts_are_refused`; 06.1 `InventoryTests.Invalid_receipts_are_refused` | `receipt-unit` |
| AC-US-POS-013-01, 013-02, 013-03 | `RecipeScopeTests.A_line_applies_to_its_service_modes_only` (takeaway orders; dine-in and delivery orders with 06.5, section 12) | `recipe-draft`, `recipe-editor-page`; `operations-recipes` (E2E) (takeaway packaging consumed) |
| AC-US-POS-013-04, 013-05 | 06.1 `RecipeTests.Invalid_recipe_lines_are_refused` | `recipe-draft` |
| AC-US-POS-013-06 | `RecipeScopeTests.Overlapping_or_empty_service_modes_are_refused` | `recipe-draft`; `operations-recipes` (E2E) |
| AC-US-POS-014-01, 014-02, 014-03 | `RecipeScopeTests.Modifier_recipes_are_deducted_per_unit_besides_the_drink` | `recipe-editor-page`, `recipes-page`; `operations-recipes` (E2E) (a topping recipe) |
| AC-US-POS-015-01, 015-02 | `RecipeScopeTests.A_branch_recipe_applies_at_its_branch_until_withdrawn`, `RecipeScopeTests.A_branch_recipe_needs_the_company_recipe_of_its_variant` | `recipe-branch-panel`; `operations-recipes` (E2E) (a branch recipe and its withdrawal) |
| AC-US-POS-015-03 | `RecipeScopeTests.Branch_recipes_are_managed_at_their_branch_only`, `AuthorizationTests` | `recipe-branch-panel` |
| AC-US-POS-016-01, 016-02, 016-03 (scenario 20) | `RecipeHistoryTests.A_new_version_leaves_earlier_consumption_unchanged` | `recipe-editor-page`; `operations-recipes` (E2E) (two versions and their history) |
| AC-US-POS-016-04 | No request changes a published version's lines (contract); `RecipeHistoryTests.A_new_version_leaves_earlier_consumption_unchanged` | `recipe-editor-page`: versions are shown read-only |
| AC-US-POS-016-05 | `RecipeHistoryTests.Each_version_is_audited_with_its_subject_scope_and_versions` | Server rule only |
| Every new command (roadmap section 13) | One authorizer and scope: `AuthorizationTests` (registered, refused without the permission, outside the branch, to anonymous callers and services); replay: `MenuReplayTests` (including the ingredient and recipe commands and the canonical forms of requests without the new inputs) | Every command screen sends an idempotency key and, for edits, the version read: the specs above check the requests |
