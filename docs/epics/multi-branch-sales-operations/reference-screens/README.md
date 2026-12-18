# Reference screens of increment 06.1

**Status** For the owner's review, 2026-12-18. These are static pages for the decision in
[W8](../discovery/w8-pos-design-requirements.md) section 7. They are visual references and never code to paste
(`AGENTS.md`). The production screens will be Angular with NG-ZORRO, built on the same tokens after the owner approves
these pages.

| Page | Shows |
| --- | --- |
| [order.html](order.html) | The order screen. At 1024 px and wider it has the menu and the order side by side. At 768 × 1024 (portrait) the order collapses into a bar fixed at the bottom |
| [order.html#thanh-toan](order.html#thanh-toan) | Cash payment: amount due, amount received, change, quick amounts and number pad |
| [preparation.html](preparation.html) | The preparation list: one card per order line, oldest first, one action per card. It also shows a card that another employee changed |
| [open-shift.html](open-shift.html) | Opening a shift with the opening cash |

## What they follow

- Colors, fonts, radii, motion and sizes come from `packages/design-tokens/generated/tokens.css`. The fonts are the
  self-hosted Be Vietnam Pro from `apps/web`. The POS uses the existing `reading-*` scale under W8's proposed `vs-pos`
  scope. The three size tokens W8 proposes (`pos-gap` 8 px, `pos-tile` 96 px, `pos-key` 64 px) are declared in
  [pos.css](pos.css) only and are not in the token package yet.
- Payment status and preparation status are two separate tags, each with text and an icon.
- Money is shown in whole VND with `vi-VN` grouping and `tabular-nums`. Touch targets are at least 44 px.
- axe-core 4.14.1 (WCAG 2.1 A and AA rules, as in `task test:e2e`) reports no violation on any of the four pages at
  1280 × 800.

## What they leave out

They show only what the 06.1 backend does:

- takeaway orders;
- a line note;
- cash payment;
- the three preparation steps.

They show no table service, line editing or cancellation, discounts, QR payment, receipt, or cost or profit figure.
The names, prices, people and times are illustrative and do not come from a database.

## Viewing them

The pages load the token file and the fonts by relative path. Serve the repository root on a local address and open
`/docs/epics/multi-branch-sales-operations/reference-screens/order.html`. The fonts need `bun install` (they come from
`apps/web/node_modules`); without them the pages fall back to the system font.

## For the owner

1. Do the layouts, sizes and the two-tag rule match how the counter works?
2. Which device does the counter use, a landscape tablet, a portrait tablet or a desktop? The answer decides which
   order-screen layout is primary.
3. After approval: add the `vs-pos` scope and the three size tokens to `DESIGN.md` and `packages/design-tokens`
   through a reviewed pull request, then build the screens.
