# Reference screens of increment 06.1

**Status** For the owner's review, revision 2, 2026-12-18. These are static pages for the decision in
[W8](../discovery/w8-pos-design-requirements.md) section 7. They are visual references and never code to paste
(`AGENTS.md`). The production screens will be Angular with NG-ZORRO on the same tokens, built after the owner approves
these pages and the POS tokens.

The configuration screens the demonstration also needs (branch, menu, ingredients, recipes, stock receipts and daily
figures) are proposed in [configuration-and-navigation.md](configuration-and-navigation.md).

| Page | Shows |
| --- | --- |
| [order.html](order.html) | The order screen. At 1024 px and wider the menu and the order sit side by side. On a portrait tablet the order collapses into a bar fixed at the bottom |
| [order.html#them-mon](order.html#them-mon) | Adding an item: size, quantity (1 to 99) and note (up to 140 characters) are confirmed before the line is added |
| [order.html#thanh-toan](order.html#thanh-toan) | Cash payment: amount due, amount received, change, quick amounts and number pad |
| [preparation.html](preparation.html) | The preparation list: one card per order line, oldest first, one action per card. It also shows a card that another employee changed |
| [open-shift.html](open-shift.html) | Opening a shift with the opening cash |

## Screenshots

These are Chromium (Playwright 1.66.0) captures at device scale 1, taken from the pages in this folder.

| Screen | Desktop 1280 × 800 | Landscape tablet 1024 × 768 | Portrait tablet 768 × 1024 |
| --- | --- | --- | --- |
| Order | [order-desktop](screenshots/order-desktop.png) | [order-tablet-landscape](screenshots/order-tablet-landscape.png) | [order-tablet-portrait](screenshots/order-tablet-portrait.png) |
| Add item | [add-item-desktop](screenshots/add-item-desktop.png) | [add-item-tablet-landscape](screenshots/add-item-tablet-landscape.png) | [add-item-tablet-portrait](screenshots/add-item-tablet-portrait.png) |
| Cash payment | [cash-payment-desktop](screenshots/cash-payment-desktop.png) | [cash-payment-tablet-landscape](screenshots/cash-payment-tablet-landscape.png) | [cash-payment-tablet-portrait](screenshots/cash-payment-tablet-portrait.png) |
| Preparation | [preparation-desktop](screenshots/preparation-desktop.png) | [preparation-tablet-landscape](screenshots/preparation-tablet-landscape.png) | [preparation-tablet-portrait](screenshots/preparation-tablet-portrait.png) |
| Opening a shift | [open-shift-desktop](screenshots/open-shift-desktop.png) | [open-shift-tablet-landscape](screenshots/open-shift-tablet-landscape.png) | [open-shift-tablet-portrait](screenshots/open-shift-tablet-portrait.png) |

## Review (revision 2)

Each page was measured at each of the three sizes. The measurements covered:

- touch targets;
- horizontal overflow and clipped text;
- controls outside the viewport;
- the smallest font size;
- whether a dialog fits;
- a visible focus ring on the first Tab;
- axe-core 4.14.1 with the WCAG 2.1 A and AA rules, as in `task test:e2e`.

In the final pages, every interactive target is at least 44 × 44 px and no page overflows or clips. Every dialog fits
inside 768 px of height, the smallest text is 14 px, and axe reports no violation.

| Topic | Finding | Change in revision 2 |
| --- | --- | --- |
| Vietnamese typography | Be Vietnam Pro's Vietnamese subset renders every diacritic (ả, ữ, ỉ, ố). The order code `Q1-0042` used the staff 12 px mono size, below the POS minimum of 14 px | The order code now uses 14 px |
| Responsiveness | At 1024 px the search box pushed the last category tab out of view. On a portrait tablet the preparation toolbar clipped the "Chờ giao" tab | Below 1280 px the search becomes an icon button. Below 1024 px the preparation toolbar takes two rows |
| Keyboard | On the opening-shift screen the submit button came before the amount field, in the tab order and in the portrait layout | The order is now facts, amount, number pad, then the button, at every size |
| Information density | A wrong tap could add a line that 06.1 cannot change or remove | New add-item sheet: size, quantity and note are confirmed first, with the warning shown |
| Money | The change before confirmation is computed in the browser. BR-POS-022 reserves totals for the server | It stays as a check value with that explanation; the server's change replaces it after confirmation (production rule). Since 2026-12-24 the add-item sheet also shows a reference "Tạm tính" by the owner's decision |
| Design tokens | Colors, fonts, font sizes, radii, motion and the overlay shadow all come from the tokens. Raw pixel values remain only for spacing and layout widths, since the token package has no spacing scale, and for the three proposed POS sizes | One control width now uses `--size-reading-control` |

The static pages cannot show two things, and the production screens provide them: `nz-modal` traps focus in a dialog
(the reference dialogs are CSS-only), and the loading, empty, error, permission-denied, session-expired and
server-unreachable states come from `shared/ui` and W8 §4.

## What they follow

- Colors, fonts, radii, motion and sizes come from `packages/design-tokens/generated/tokens.css`, and the fonts are the
  self-hosted Be Vietnam Pro from `apps/web`.
- The POS uses the existing `reading-*` scale under W8's proposed `vs-pos` scope. The three size tokens W8 proposes
  (`pos-gap` 8 px, `pos-tile` 96 px, `pos-key` 64 px) are declared only in [pos.css](pos.css) and are not in the token
  package yet.
- Payment status and preparation status are two separate tags, each with text and an icon.
- Money is shown in whole VND with `vi-VN` grouping and `tabular-nums`.

## What they leave out

They show only what the 06.1 backend does:

- takeaway orders;
- a line note;
- cash payment;
- the three preparation steps.

They show no table service, line editing or cancellation, discounts, QR payment, receipt, or cost or profit figure.
The names, prices, people and times are illustrative and do not come from a database.

## Viewing them

The pages load the token file and the fonts by relative path, so they open straight from disk in Chromium or from any
local server on the repository root. The fonts need `bun install`, because they come from `apps/web/node_modules`;
without them the pages fall back to the system font.

## For the owner

1. Approve the four screens (and the add-item sheet), or say what to change.
2. Approve the POS scale under the `vs-pos` scope and the three size tokens. They then enter `DESIGN.md` and
   `packages/design-tokens` with the frontend pull request.
3. Say which device the counter uses: a landscape tablet, a portrait tablet or a desktop. The answer decides which
   order-screen layout the production screen is tuned for first. Both are built.
4. Review the configuration and navigation proposal and the Vietnamese permission labels in
   [configuration-and-navigation.md](configuration-and-navigation.md).
