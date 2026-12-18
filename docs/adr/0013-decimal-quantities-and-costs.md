# ADR 0013 — Decimal quantities and costs

**Status** Accepted, 2026-12-18. The owner approved the direction on 2026-12-18 subject to a final consistency
review, recorded below. Proposed during the discovery of EPIC-POS-001 (W9); settles PTD-06 and the representation
part of PBD-15.

## Context

Until now every number in the system is a whole: money is whole VND, `bigint` in PostgreSQL, `long` in C#, `int64` in
the contracts and `bigint` in TypeScript (`src/Vietstar.Migrations/Legacy/20261214000000_catalog.sql`;
`contracts/proto/vietstar/catalog/v1/catalog.proto`; `packages/api-client/src/gen/vietstar/catalog/v1/catalog_pb.ts`).
There is no `numeric` column, no C# `decimal` and no decimal type in any contract. The epic needs fractions: 18 g of
beans, 0.5 of a pack, a unit cost of 230.4567 VND per gram (BR-POS-026).

Three facts shape the choice:

- A command's request is fingerprinted for idempotency (`IIdempotentCommand.CanonicalRequest`, `CanonicalJson`), and
  stored fingerprints must stay readable (`AGENTS.md`). A decimal written as text has several spellings of one
  value. C# `decimal` keeps its scale, so `0.1m` and `0.10m` are equal but format differently.
- In the browser, `0.1 + 0.1 + 0.1` computed with `number` is `0.30000000000000004`. The same sum on integers scaled
  by 1,000 is exactly 300 (checked with Node during discovery).
- PostgreSQL `numeric` and C# `decimal` (28 significant digits) both hold every value of the scales below exactly.

## Decision

| Value | PostgreSQL | C# | Contract | Browser |
| --- | --- | --- | --- | --- |
| Sales money (prices, totals, payments, cash) | `bigint`, whole VND | `long` | `int64` | `bigint` |
| Quantity in the base unit | `numeric(18,3)` | `Quantity` | message `Quantity { int64 milli = 1; }` | `bigint` of thousandths |
| Unit cost | `numeric(18,6)` | `UnitCost` | message `UnitCost { int64 micro_vnd = 1; }` | `bigint` of millionths |
| Cost amount, stock value | `numeric(20,4)` | `CostAmount` | message `CostAmount { int64 ten_thousandth_vnd = 1; }` | `bigint` |
| Conversion factor of a pack unit | `numeric(18,6)` | `Factor` | message with `int64 micro` | `bigint` |

1. **In the database and the domain, real decimals**: `numeric` columns with check constraints for range, C#
   `decimal` wrapped in one value type per kind. The value types are the only place that rounds, with one function,
   half away from zero (PBD-15). No `double` or `float` anywhere in the module; an architecture test forbids them.
2. **In the contracts and commands, scaled integers.** A contract carries a named message per kind; the name carries
   the scale, so a quantity cannot be passed where a cost is expected. A command's canonical request writes the
   scaled integer (thousandths for a quantity), never a `decimal`, so one value has one fingerprint whatever its
   scale in memory. A test sends `0.1` and `0.100` under one idempotency key and expects a replay.
3. **In the browser, `bigint` only.** One parsing function turns what the user typed ("0,125" or "0.125") into the
   scaled integer without passing through `number`, and one formatting function shows it with a comma.
4. **No silent rounding of input.** A value with more decimals than its kind allows is `INVALID_INPUT`.
   - Units: an ingredient has one base unit (gram, millilitre or piece). Kilogram and litre are entered with the
     fixed factor 1,000. A converted quantity must still fit three decimals in the base unit, otherwise the input is
     refused. Pack units with their own factors arrive with the inventory increment that needs them (06.3).
   - Recipe consumption is a recipe quantity (three decimals) times a whole line quantity, so it is exact.
   - Rounding happens only when a cost is derived from other values (costing, ADR 0016, not in 06.1), at the scale
     of the result, in the value type.
5. **Range.** Check constraints keep quantities within ±10^12 base units and unit costs within 0 to 10^9 VND, far
   inside both types; arithmetic in C# is `checked`, so an overflow fails the command instead of wrapping.
6. Sales amounts stay whole VND. Costs never enter a price or a payment.

## Consequences

- An exact round trip from the form to the database and back (AC-US-POS-012-05) is a property of the representation;
  it is asserted by a test of increment 06.1.
- Three scales exist. The named messages and value types prevent mixing them.
- Changing a scale later is a contract and data change; the scales of PBD-15 are confirmed by this decision.

## Alternatives rejected

- **Decimal strings in contracts**: several spellings of one value, validation of a text format at every boundary,
  and a temptation to call `Number()` in the browser.
- **`google.type.Decimal`**: a string as well, with a new dependency.
- **Scaled integers in the database too**: every query, report and manual check would have to remember each scale.
- **`double`**: not exact.

## Final consistency review, 2026-12-18

| Requirement | Result |
| --- | --- |
| Quantities, conversions, costs, precision and rounding consistent | One value type per kind, one rounding function, fixed unit factors, input never rounded (points 1 and 4) |
| Idempotency fingerprints stable | Point 2 changed: canonical requests write scaled integers; `decimal` scale no longer matters |
| Stored data stays readable | No existing column, receipt, cursor or event payload changes; all new data is new tables |
| No fake cost metrics | Costs are stored where they are entered (receipt unit cost) and are not derived or displayed in 06.1 |
