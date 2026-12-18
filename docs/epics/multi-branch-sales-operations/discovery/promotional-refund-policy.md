# Refunds on orders with a promotion — policy evaluation (PBD-23)

**Status** Discovery result, 2026-12-18. The owner asked for the policy below to be evaluated, its financial and abuse-prevention trade-offs documented, and the result flagged for confirmation. **The final policy is not decided; it needs the owner's confirmation.** The specification text (BR-POS-126, BR-POS-213, AC-US-POS-048-04 to 048-07) currently states the owner's preferred policy as a proposal.

## 1. The preferred policy (P1)

1. Promotions are recalculated on every change **before** payment (BR-POS-156).
2. At payment, each line's price and its allocated discount are frozen.
3. A line refund returns the line's **original net paid amount**.
4. A free item has a net amount of zero: nothing is refunded for it.
5. Remaining lines are **not repriced** after payment.
6. A cancellation or refund that leaves the remaining lines below the promotion's conditions is allowed and **flagged** for audit (BR-POS-213).

## 2. Alternatives

| | Rule | Refund when one paid drink is returned from "buy 3 get 1" (4 × 35,000, paid 105,000) |
| --- | --- | ---: |
| P1 Frozen net amounts (preferred) | Refund the line's stored net amount | 35,000 |
| P2 Recalculated remainder | Refund = amount paid − what the remaining lines would cost under the stored promotion terms | 0 (three drinks cost 105,000 without the promotion) |
| P3 Proportional allocation | The discount is spread over all eligible lines at payment (each drink nets 26,250); refund the line's net | 26,250 |
| P4 Full refund only | Promotional orders are refunded only as a whole | not possible for one line |

## 3. Trade-offs

| Criterion | P1 Frozen net | P2 Recalculated | P3 Proportional | P4 Full only |
| --- | --- | --- | --- | --- |
| Customer whose drink could not be made | Gets that drink's price back; keeps the others at the price paid. Easy to explain | Gets nothing back although one drink is missing; hard to explain at the counter | Gets less than the menu price back | Must take everything back or nothing |
| Abuse: buy four, return one paid drink, keep the free one | **Possible.** The customer ends with three drinks for 70,000 instead of 105,000 | Closed | Reduced: three drinks for 78,750 | Closed |
| Largest loss per order | The value of the free items the order earned (here 35,000) | 0 | A share of it | 0 |
| Free item shown as free on the receipt and in reports | Yes (BR-POS-158) | Yes | No: the receipt shows four discounted drinks, which contradicts "get 1 free" | Yes |
| Past figures | Never change | Never change | Never change | Never change |
| What must be built | Nothing beyond stored line amounts, plus the flag | The pricing engine must re-evaluate a stored promotion version on a subset of lines after payment | A second allocation method; BR-POS-158 and 159 change | Least; leaves a gap: a paid order with one item canceled and the rest served cannot return that item's money correctly |
| Consistency with "pricing is final once paid" | Full | Partial: nothing is rewritten, but the refund amount depends on a new evaluation | Full | Full |

## 4. How P1 limits the abuse it allows

P1 does not prevent the abuse; it bounds it and makes it visible:

- A refund needs the refund permission, step-up authentication with a second factor and a reason, and is attributed to one employee (CBD-14). A customer cannot trigger it alone.
- Only served or canceled lines can be refunded (PBD-39, approved), so a refund is a deliberate act on a finished item, not a side effect of editing.
- The loss per order is capped at the value of the free items of that order.
- Every case is flagged (BR-POS-213) and listed in the refund report per employee and per promotion, so a pattern shows within days.
- Before payment the promotion is recalculated on every change, so the ordinary case, a customer changing their mind at the counter, never reaches this path.

Residual risk: collusion between a customer and an employee who holds the refund permission, bounded as above and visible in the report. P2 would remove that risk at the price of refusing money to honest customers whose drink could not be made.

## 5. Recommendation

**P1, with the flag and the report.** It is the simplest policy, matches how staff and customers reason ("you get back what you paid for that drink"), keeps every stored figure unchanged, and the exposure is small, bounded and visible. If the refund report later shows misuse, P2 can replace it without changing stored data, because both read the same frozen line amounts.

## 6. Design point this raises for increment 06.7

P1 refunds whole order lines. With "buy 3 get 1", the free unit must therefore be identifiable as a line: four units of the same drink entered as one line with quantity 4 would have one net amount (105,000) and could only be refunded together. Two ways to handle it, to be settled with OQ-06 before promotions are built:

- the pricing step keeps a free unit on a line of its own whenever a promotion makes it free; or
- a multi-quantity line stays one line, and refunding a single unit of it needs the line to have been entered separately (already the rule for cancellation, PBD-05).

## 7. For the owner

1. Confirm P1 as the promotional refund policy, or choose P2.
2. Confirm that a flagged refund needs no extra approval step (consistent with CBD-14), only the flag and the report.
