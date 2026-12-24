# W8 — POS design requirements (DISC-05)

**Status** Proposal, 2026-12-18. This is the draft of a "Point of sale" section for `DESIGN.md`. `DESIGN.md` itself was not changed: it is the authoritative design contract, and the section enters it through a reviewed pull request after the owner approves it. The layouts below are wireframes for discussion. Approved reference screenshots do not exist yet and are still needed before the screens of increment 06.1 are built.

## 1. Why a section is needed

Verified in `DESIGN.md` and `packages/design-tokens/tokens.json` at commit `9f32987`:

| Fact | Where |
| --- | --- |
| Staff screens use a compact scale: 36 px controls, 32 and 36 px buttons, 13 px body text, 44 px table rows | `DESIGN.md:90-100, 134-144`; tokens `control`, `control-sm`, `table-row` |
| A larger scale exists for the public website: 48 px controls, icon buttons of at least 44 px, 18 px body text. It is scoped to `vs-storefront`, and "staff screens … keep the compact scale" | `DESIGN.md:104-123`; tokens `reading-*`; `apps/web/src/styles/storefront.css` |
| There is no spacing scale and no breakpoint token; breakpoints in use are 640, 768 and 1024 px | `DESIGN.md:124-140, 187`; `tokens.json` groups |
| Future modules, POS named among them, stay out of navigation until they exist | `DESIGN.md:230-233` |
| The application has no print stylesheet and no service worker | search of `apps/web` |

A cashier or barista works standing, by touch, at arm's length, often on a 768 × 1024 tablet. The compact scale fails NFR-03 (touch targets of at least 44 px). The contract currently forbids anything else on staff screens, so it must be amended before a POS screen is built.

## 2. Proposal: a third scope, no new visual language

**Reuse the existing larger scale under a new scope `vs-pos`**, applied the way `vs-storefront` is applied today (a scoped stylesheet on the layout's root). No new colors, fonts, radii, shadows or motion. The only additions to the token package are the few sizes in the table below that have no existing token.

| Role on POS screens | Value | Token |
| --- | --- | --- |
| Buttons, inputs, selects | 48 px high | existing `reading-control` |
| Icon-only buttons, steppers, list rows that are tapped | at least 44 px in both directions | existing `reading-control-sm` |
| Space between two touch targets | at least 8 px | **new** `pos-gap` |
| Menu item tile | at least 96 px high, 2 lines of name plus price | **new** `pos-tile` |
| Number-pad key | 64 px high | **new** `pos-key` |
| Body text, item names, quantities | 16 / 24 | existing `reading-body-sm` |
| Labels and button text | 16 / 24, weight 500 | existing `reading-label-md` |
| Secondary text (modifiers, notes) | 14 / 20 | existing `reading-label-sm` |
| Order total, amount due, change | 28 / 36, weight 600, `tabular-nums` | existing `reading-headline-lg` |
| Section headings | 20 / 28 | existing `reading-headline-sm` |
| Icons | 24 px, stroke 1.75 | existing `reading-icon` |

Everything else in `DESIGN.md` applies unchanged: NG-ZORRO components imported per component, tokens only, radii of at most 8 px, shadows only on transient overlays, no gradients, glass effects, decorative illustration or animation, the fixed light appearance, Vietnamese copy, real data only.

**Scope of the larger scale** The POS order screen, the payment dialog, the preparation list, the table view, and opening and closing a shift. Configuration (menu, recipes, ingredients, promotions, branches), stock administration and reports are ordinary staff screens in the compact scale.

## 3. Layout

The POS layout is a frame of its own inside the staff application, like the website's frame: no sidebar; a 48 px bar with the branch name, the open shift, the signed-in employee, a clock, and a way back to the staff application. The session, permissions and components are the staff application's.

### 3.1 Order screen, landscape and desktop (width from 1024 px)

```text
+--------------------------------------------------------------------------------+
| Q1 · Ca 08:00 · Nguyễn A                                   10:42    Thoát POS  |
+----------------------------------------------------+---------------------------+
| [Tất cả] [Cà phê] [Trà] [Đá xay] [Khác]   [ Tìm ]  | Đơn #0042 · Mang đi       |
|                                                    |---------------------------|
| +-----------+ +-----------+ +-----------+          | 2 × Cà phê sữa đá M       |
| | Cà phê    | | Cà phê    | | Bạc xỉu   |          |     ít đá         58.000  |
| | sữa đá    | | đen đá    | |           |          | 1 × Trà đào L     45.000  |
| | 29.000    | | 25.000    | | 32.000    |          |                           |
| +-----------+ +-----------+ +-----------+          |                           |
| +-----------+ +-----------+ +-----------+          |---------------------------|
| | Trà đào   | | Trà vải   | | Hết hàng  |          | Tạm tính         103.000  |
| | 45.000    | | 45.000    | | (mờ)      |          | Giảm giá               0  |
| +-----------+ +-----------+ +-----------+          | TỔNG             103.000  |
|                                                    |---------------------------|
|                                                    | [  Tiền mặt  ] [   QR   ] |
+----------------------------------------------------+---------------------------+
```

- Two regions: the menu (flexible) and the order (fixed 360 to 420 px). The total and the payment actions stay visible without scrolling; only the line list scrolls.
- Categories are one row of tabs that scrolls horizontally; tiles form a grid whose column count follows the width.

### 3.2 Order screen, portrait (768 × 1024)

```text
+----------------------------------------------+
| Q1 · Ca 08:00 · Nguyễn A       10:42   Thoát |
+----------------------------------------------+
| [Tất cả] [Cà phê] [Trà] [Đá xay] >   [ Tìm ] |
| +----------+ +----------+ +----------+       |
| | Cà phê   | | Cà phê   | | Bạc xỉu  |       |
| | sữa đá   | | đen đá   | |          |       |
| | 29.000   | | 25.000   | | 32.000   |       |
| +----------+ +----------+ +----------+       |
|   (lưới cuộn dọc)                            |
+----------------------------------------------+
| Đơn #0042 · Mang đi · 3 món            ^ mở  |
| TỔNG 103.000      [ Tiền mặt ]  [   QR    ]  |
+----------------------------------------------+
```

- The order collapses to a bar fixed at the bottom with the count, the total and the payment actions; tapping it opens the full order as a drawer from the bottom. Nothing is reached by hover.

### 3.3 Cash payment

```text
+------------------------------------------+
| Thanh toán tiền mặt              [ Đóng ]|
| Cần thu                          103.000 |
| Khách đưa                        200.000 |
| Tiền thối                         97.000 |
| [Đủ tiền] [110.000] [150.000] [200.000]  |
| [ 7 ] [ 8 ] [ 9 ]                        |
| [ 4 ] [ 5 ] [ 6 ]                        |
| [ 1 ] [ 2 ] [ 3 ]                        |
| [ 000 ] [ 0 ] [ Xóa ]                    |
| [           Xác nhận đã thu            ] |
+------------------------------------------+
```

- An `nz-modal` (focus trapped, `Escape` closes when nothing was confirmed). The amount received accepts the on-screen pad and a hardware keyboard. "Đủ tiền" fills the exact amount; the other shortcuts are the next round amounts, computed, never configured.
- The confirm button is disabled until the amount received covers the amount due, shows a spinner while the request runs (`aria-busy`), and cannot be sent twice (the request carries its idempotency key).
- After success the dialog shows the change in the large size until the cashier dismisses it.

### 3.4 Preparation list

Cards per order line, oldest first, each showing ticket number, item, variant, modifiers, note, service mode and waiting time; one primary action per card ("Bắt đầu", then "Xong", then "Đã giao"). Two or three columns by width. The list refreshes by polling (PTD-12) without moving the card under the user's finger: new cards are added at the end, and a card whose state changed elsewhere is marked, not removed, until the next deliberate refresh.

## 4. Rules that apply to every POS screen

| Topic | Rule |
| --- | --- |
| Two statuses of an order | Payment status and fulfillment status are shown as two separate tags, each with text and an icon; color is never the only signal (WCAG 2.1 AA 1.4.1). Tag colors come from the existing status tokens |
| Money | Whole VND with the `vi-VN` thousands separator, right-aligned, `tabular-nums`. Totals are never computed in the browser: the server returns them (BR-POS-022). The one exception is the add-item sheet's "Tạm tính", a reference amount for the line about to be added, by the owner's decision of 2026-12-24 ([decision register](../decision-register.md)); "Tạm tính" in the order panel above is the server's |
| Quantities of ingredients | Scaled `bigint` values shown with a comma as the decimal separator; never JavaScript `number` arithmetic (ADR 0013) |
| States | Loading (skeleton tiles and rows of the final size), empty ("Chưa có món nào trong đơn"), error with retry, permission denied, session expired, and **server unreachable**: a persistent banner "Mất kết nối máy chủ. Chưa có gì được lưu." with a retry action; nothing is shown as saved until the server confirmed it (NFR-17) |
| Sold out and unavailable | The tile stays in place, dimmed with the text "Hết hàng"; it is not removed, so positions do not shift under the finger |
| Keyboard | Every action reachable by keyboard; visible focus ring from the existing tokens; focus order follows reading order: categories, tiles, order lines, total, payment. Search is focused by `/`; a barcode scanner or hardware keyboard is not required |
| Feedback | A tap gives immediate visual feedback (pressed state); success messages auto-dismiss; errors persist until dismissed. No sound, vibration or decorative animation |
| Destructive actions | Cancel a line, cancel an order, refund: `ConfirmDialog`, with the reason field where a rule demands one |
| Orientation and size | Works at 768 × 1024 and wider in both orientations and on desktop. Below 768 px the POS shows a plain message that the screen is too small; phones are out of scope |
| Accessibility | WCAG 2.1 AA, checked by the existing axe run in `task test:e2e`; text contrast from the existing tokens; targets of at least 44 px |
| Navigation | A POS entry appears in the staff navigation only for users holding a POS permission, and only from the increment in which the screen exists |

## 5. Receipt

A print-only surface, 80 mm paper, separate from the application shell and the POS frame: black on white, system font, no logo image required, widths in millimetres. Details and the printing path are in the [printing paper](w2-receipt-printing.md). It is not needed before increment 06.7.

## 6. Screens that need an approved reference before they are built

| Increment | Screens |
| --- | --- |
| 06.1 | Order screen (landscape and portrait), cash payment, preparation list, open shift, the figures view (a compact staff screen) |
| 06.5 | Tables, order editing and cancellation, order list |
| 06.6a to 06.6c | Close shift and handover, cash movements, refund with step-up, QR payment and its waiting state |
| 06.7 | Promotion shown on the order, receipt |
| 06.8 | Reports (compact scale) |

## 7. For the owner

1. Approve the principle: POS screens use the website's larger sizes under their own scope, with three new size tokens, and nothing else changes in the design contract.
2. Say which device the counter uses (it decides whether landscape or portrait is the primary layout).
3. Review the reference screens of increment 06.1 when they are produced. They are the first task of 06.1 and block its screens, not its backend.

## 8. Not done

- No reference screenshots were produced; the wireframes above are text sketches.
- `DESIGN.md` and the token package were not changed.
- The new size tokens' exact values are proposals to be tried on a real tablet.
