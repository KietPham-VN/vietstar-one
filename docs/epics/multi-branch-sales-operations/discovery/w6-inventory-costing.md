# W6 — Inventory ledger and negative-stock costing (DISC-04)

**Status** Discovery result, 2026-12-18. Recommendation for the owner; it becomes binding only through ADR 0016 ([proposed](../adr/0016-inventory-costing.md)). The owner kept moving weighted average (PBD-14) and asked that negative-stock costing and variance handling be resolved before any financial costing is implemented.

## 1. What had to be decided

Vietstar One never blocks a sale for missing recorded stock (CBD-07), so an ingredient's balance can be below zero when it is issued. Moving weighted average has no defined cost for stock that is not there. Seven questions follow from that; section 4 answers each.

## 2. Options compared

| Option | Issue below zero is valued at | What the next receipt does |
| --- | --- | --- |
| A. Provisional cost and variance (the proposal of PBD-14) | The last known unit cost, marked provisional | Covers the shortage first and posts the difference between the receipt cost and the provisional cost as a variance dated at the receipt. No earlier movement changes |
| B. Restate | The last known unit cost | Rewrites the cost of the earlier provisional issues to the receipt cost |
| C. Plain formula | The current average | Applies `(q × a + r × c) ÷ (q + r)` with a negative `q` |
| D. Zero | Zero | Nothing |

## 3. Simulation

**Data** Invented, not the shop's (no real purchase data was available; the owner may replace it). One ingredient, coffee beans, 30 days: opening 3,000 g at 200 VND per g; five receipts between 210 and 250 VND per g; daily use 900 g, 1,300 g on eight weekend days; two late deliveries that leave the balance negative on days 9, 14, 23 and 24. Total received value 8,955,000 VND; total used 30,200 g; closing stock 7,800 g. Decimal arithmetic throughout. The script is not part of the repository; the figures below are its output.

| | A. Provisional + variance | B. Restate | C. Plain formula | D. Zero |
| --- | ---: | ---: | ---: | ---: |
| Cost on issue movements | 7,039,389.10 | 7,059,331.03 | 7,063,143.42 | 6,554,931.03 |
| Variance posted | 19,941.94 | — | — | — |
| Total cost recognized | 7,059,331.03 | 7,059,331.03 | 7,063,143.42 | 6,554,931.03 |
| Closing stock value | 1,895,668.97 | 1,895,668.97 | 1,891,856.58 | 1,895,668.97 |
| Received value not explained by cost + stock | 0 | 0 | 0 | 504,400.00 |
| Past days whose reported cost changed later | none | 9, 14, 23, 24 | none | none |
| Average cost range (purchases ranged 200 to 250) | 200 to 250 | 200 to 250 | 200 to 250.21 | 200 to 250 |

What the figures show:

- **A and B recognize the same total cost.** They differ only in when: B changes the reported cost of four past days after the fact; A leaves them and posts three variance entries on the receipt days (+25,141.94, +2,800.00, −8,000.00).
- **The largest error A leaves on a single day is 25,142 VND** (day 9: 187,258 reported, 212,400 in hindsight), corrected on the next day by the variance. Over the month the difference is zero.
- **C produces an average that no purchase ever had** (250.21 against a highest price of 250). The effect grows with the shortage: a balance of −5,000 g at 200 followed by a receipt of 5,200 g at 230 gives `(−1,000,000 + 1,196,000) ÷ 200 = 980` VND per g, more than four times the price paid. C is unusable.
- **D loses cost**: 504,400 VND of purchases are never recognized, so cost of goods is understated by 7 %.

## 4. Recommendation: option A, settled in aggregate

A keeps the owner's direction and CBD-21 ("new purchase prices never silently rewrite finalized costs"). B is exact in hindsight but changes closed days and shifts, which contradicts the reporting rule that past dates are not rewritten.

Answers to the seven questions of the discovery plan:

| # | Question | Answer |
| --- | --- | --- |
| 1 | Cost of an issue below zero | The part covered by stock at the average; the rest at the **last known unit cost**, stored with status provisional |
| 2 | What the next receipt does | Covers the shortage first. Variance = covered quantity × receipt unit cost − the provisional value of that quantity. The rest of the receipt becomes stock at the receipt's unit cost |
| 3 | Where a variance appears | As its own line, "Chênh lệch giá vốn do tồn âm", on the receipt's date, beside cost of goods sold and waste, and it reduces estimated gross profit on that date. It is never merged into another figure |
| 4 | Per movement or in aggregate | **In aggregate per branch and ingredient.** The balance row carries the outstanding shortage's provisional value; a receipt reduces it in proportion. Individual movements are not revisited or re-marked, which removes the "settled" status of the first draft and any need to update a movement |
| 5 | Special cases | Never received: last known cost is unknown, so the provisional unit cost is 0 and the status reads "uncosted"; the first receipt posts the full cost of the covered quantity as variance, so nothing is lost. Production: the output's cost is the sum of the input costs as recorded, provisional when any input was; a later variance stays with the input ingredient and is not pushed into the output. Late-dated receipts: processed in recording order; the business time is information only (BR-POS-059). Gains from a count or adjustment: valued at the average, or at the last known cost when the balance is not positive; a gain into a negative balance covers the shortage like a receipt at that cost |
| 6 | The "estimated" marker | A movement keeps the status it was costed with (final, provisional) as a fact. A report shows the provisional amount it contains and the variance of its period. Estimated gross profit is always labelled estimated |
| 7 | Rounding | The balance row stores quantity (3 decimals) and **stock value** (4 decimals); the average is value ÷ quantity, computed when needed and never stored as the source of truth. An issue costs `round(quantity × value ÷ balance, 4)`; an issue that empties the stock takes the whole remaining value. This is what makes the identity below exact |

**Identity that every test checks** For each branch and ingredient at any moment:

`Σ value of receipts and opening stock = Σ cost on issue movements + Σ variances + stock value − provisional value of the outstanding shortage`

In the simulation: 8,955,000 = 7,039,389.10 + 19,941.94 + 1,895,668.97 − 0 (to the cent before rounding).

## 5. What the ledger stores

| Where | Field | Purpose |
| --- | --- | --- |
| Movement | signed quantity, unit cost, cost amount, cost status (final, provisional) | The fact, immutable |
| Movement (receipt into a shortage) | covered quantity, variance amount | The variance is part of the receipt's own movement; no separate correcting row is needed |
| Balance row | quantity, stock value, last known unit cost, provisional value of the shortage | Updated under the row lock in the movement's transaction (PTD-04) |

A movement type "cost adjustment" (value only) stays as specified (BR-POS-181) and is allowed only on a positive balance.

## 6. Worked examples that become test cases

1. Balance 10 g, value 2,000 (average 200). Issue 18 g → cost 10 × 200 final + 8 × 200 provisional = 3,600; balance −8 g, value 0, shortage value 1,600.
2. Then receive 1,000 g at 230 → covered 8 g; variance 8 × 230 − 1,600 = 240; balance 992 g, value 228,160 (average 230), shortage value 0. Matches AC-US-POS-065-03 and 065-04.
3. Balance −8 g (shortage value 1,600), receive 5 g at 230 → covered 5 g; variance 5 × 230 − 1,000 = 150; balance −3 g, shortage value 600, last known cost 230.
4. Never received, issue 50 g → cost 0, provisional ("uncosted"); receive 500 g at 40 → variance 50 × 40 − 0 = 2,000; balance 450 g, value 18,000.
5. Balance 300 g, value 61,000 (average 203.3333…). Issue 100 g → 20,333.3333; issue 200 g → 40,666.6667, the whole remaining value; balance 0, value 0.
6. The month of section 3, with the totals of the table.

## 7. Changes this makes to the specification

Applied as proposals, pending approval of ADR 0016:

- BR-POS-177 no longer says that covered movements are "marked settled"; BR-POS-190 subtracts the negative-stock variance in estimated gross profit; AC-US-POS-065-04 is reworded accordingly.
- The cost status values are final and provisional ("uncosted" is how a provisional cost of zero is shown).

## 8. What the owner is asked

- Confirm option A (reports of past days never change; a variance line appears on delivery days) over option B (past days are corrected in hindsight).
- Confirm that the variance reduces estimated gross profit on the receipt's date as its own line.

Neither blocks increment 06.1, which computes no cost; both block 06.4.

## 9. Not verified

- The simulation uses invented data. Real purchase prices would change the amounts, not the comparison between options.
- No code was written; the lock order and the performance of the balance update under concurrent sales are tested in 06.1 and 06.4 (NFR-10).
