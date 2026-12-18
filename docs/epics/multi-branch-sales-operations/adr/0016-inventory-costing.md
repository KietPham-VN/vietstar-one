# ADR 0016 — Inventory costing with negative stock

**Status** Proposed, 2026-12-18 (EPIC-POS-001, discovery W6; settles the open part of PBD-14). A proposal inside the epic folder until the owner accepts it. The owner retained moving weighted average and asked that negative-stock costing be resolved before any cost is computed.

## Context

A sale is never blocked by missing recorded stock (CBD-07), so an ingredient can be issued while its balance is zero or negative. Moving weighted average does not define a cost for stock that is not recorded. New purchase prices must never silently rewrite finalized costs (CBD-21). Four options were simulated over one month of invented data; figures and worked examples are in the [discovery paper](../discovery/w6-inventory-costing.md).

| Option | Total cost recognized | Past days changed later | Problem |
| --- | ---: | --- | --- |
| A. Provisional cost, variance at the receipt | 7,059,331 | none | Largest error on one day 25,142 VND, corrected the next day |
| B. Restate earlier issues | 7,059,331 | four days | Closed days and shifts change |
| C. Plain formula with a negative balance | 7,063,143 | none | Produces averages that no purchase had; up to several times the price |
| D. Zero cost below zero | 6,554,931 | none | 504,400 VND of purchases never recognized |

## Decision

1. **Moving weighted average per branch and ingredient** (BR-POS-173 to 175), with the balance row holding the quantity and the **stock value**; the average is value ÷ quantity.
2. **An issue beyond the recorded stock** is valued at the last known unit cost for the part below zero and marked provisional. The balance row carries the provisional value of the outstanding shortage.
3. **A receipt into a shortage covers it first.** The difference between the receipt's cost for the covered quantity and that quantity's provisional value is a **cost variance**, stored on the receipt's own movement and dated at the receipt. The rest of the receipt becomes stock at the receipt's unit cost. **No earlier movement is changed**, and none is re-marked.
4. **Never received** The last known cost is zero and the issue is shown as uncosted; the first receipt posts the whole cost of the covered quantity as variance, so no cost is lost.
5. **Production** An output's cost is the sum of its inputs' recorded costs, provisional if any input was. A later variance stays with the input ingredient.
6. **Reports** The variance is its own line, "Chênh lệch giá vốn do tồn âm", on the receipt's date. Estimated gross profit = net sales − cost of goods sold − that variance. A figure that contains provisional cost says so (BR-POS-183).
7. **Rounding** An issue costs `round(quantity × value ÷ balance, 4)`; an issue that empties the stock takes the whole remaining value.
8. **Identity asserted by tests**, per branch and ingredient at any moment: value of receipts and opening stock = cost on issue movements + variances + stock value − provisional value of the outstanding shortage.

## Consequences

- Reports of past days and closed shifts never change because of a later delivery.
- On a day with a stock-out the cost of goods is an estimate; the correction appears on the delivery day as a visible line.
- BR-POS-176 to 178 and 190 and AC-US-POS-065-04 were reworded to this decision as proposals.
- Increment 06.1 computes no cost; if this ADR is accepted before its ledger migration is written, the cost columns are created in their final form.

## Alternatives rejected

Options B, C and D of the table, for the problems stated there. A standard (planned) cost per ingredient: another figure for the owner to maintain, and a variance on every receipt.

## For the owner

- Confirm option A over option B: stable past reports, with a variance line, instead of costs that are exact in hindsight.
- A month of real purchase prices and volumes, if available, to rerun the simulation; it changes the amounts, not the comparison.
