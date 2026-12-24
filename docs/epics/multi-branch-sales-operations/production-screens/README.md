# Increment 06.1 — production screens

Screenshots of the production frontend taken by the E2E flow `apps/web/e2e/operations-sales.spec.ts` on the candidate
stack (`E2E_SCREENSHOTS=1`), during the automated run of the roadmap's section 9.2 demonstration. Every screen also
passed axe (WCAG 2.1 A and AA) at the size shown. Compare them with the approved
[reference screens](../reference-screens/README.md); names, codes and times come from the test run.

Later: [the screens of pull request #111, before and after](before-after-111/README.md).

## POS

| Screen | Desktop 1280×800 | Landscape tablet 1024×768 | Portrait tablet 768×1024 |
| --- | --- | --- | --- |
| Open shift | [open-shift](pos-open-shift-1280x800.png) | [open-shift](pos-open-shift-1024x768.png) | [open-shift](pos-open-shift-768x1024.png) |
| Order, empty | [order-empty](pos-order-empty-1280x800.png) | [order-empty](pos-order-empty-1024x768.png) | [order-empty](pos-order-empty-768x1024.png) |
| Add item | [add-item](pos-add-item-1280x800.png) | [add-item](pos-add-item-1024x768.png) | [add-item](pos-add-item-768x1024.png) |
| Order with a line | [order](pos-order-1280x800.png) | [order](pos-order-1024x768.png) | [order](pos-order-768x1024.png) |
| Cash payment | [cash-payment](pos-cash-payment-1280x800.png) | [cash-payment](pos-cash-payment-1024x768.png) | [cash-payment](pos-cash-payment-768x1024.png) |
| Payment confirmed | [cash-paid](pos-cash-paid.png) | | |
| Preparation | [preparation](pos-preparation-1280x800.png) | [preparation](pos-preparation-1024x768.png) | [preparation](pos-preparation-768x1024.png) |

## Shop set-up (desktop)

| Screen | File |
| --- | --- |
| New branch | [operations-branch-create](operations-branch-create.png) |
| Branch and its menu | [operations-branch-detail](operations-branch-detail.png) |
| Menu | [operations-menu](operations-menu.png) |
| New menu item | [operations-menu-item](operations-menu-item.png) |
| Ingredients | [operations-ingredients](operations-ingredients.png) |
| Recipe | [operations-recipe-editor](operations-recipe-editor.png) |
| Stock receipt | [operations-stock-receive](operations-stock-receive.png) |
| Stock and history | [operations-stock](operations-stock.png) |
| Order behind a consumption | [operations-stock-source](operations-stock-source.png) |
| Daily figures, after service | [operations-figures](operations-figures.png) |

## Differences from the references

- The server-unreachable banner reads "Mất kết nối máy chủ. Thao tác vừa rồi chưa được xác nhận; làm lại sẽ không bị
  ghi trùng." instead of "Chưa có gì được lưu": when only the answer was lost, the server did save (`DESIGN.md` "POS
  screens").
- The stock history lists one ingredient at a time, chosen from its balance row, because `ListStockMovements` returns
  the movements behind one balance (AC-US-POS-022). A consumption's "Xem đơn" opens the order and marks the line it was deducted for
  (AC-US-POS-022-05).
- The order screen's search is a visible field rather than an icon, and the bar switches between selling and
  preparation for a user who may do both.
