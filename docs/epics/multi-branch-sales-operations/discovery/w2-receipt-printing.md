# W2 — Thermal receipt printing (DISC-02)

**Status** Discovery result, 2026-12-18, from published documentation. Basis of [proposed ADR 0019](../adr/0019-receipt-printing.md). The shop's printer and POS devices are not known (OQ-02), so no test print was made; the recommendation is conditional on the hardware facts listed in section 5.

"Verified" means read today on the cited page. "Unverified" means a search result, a page that could not be opened, or general knowledge.

## 1. Options

| Option | How it works | Facts | Fit |
| --- | --- | --- | --- |
| A. Browser print through the operating system's driver | A print-only receipt view and `window.print()`; the printer is installed in the operating system with an 80 mm paper size | CSS `@page size` takes lengths or a named size; `80mm auto` is not valid, so the template sets the width and lets the driver's paper size govern (verified [1]). Edge has a supported policy `SilentPrintingEnabled` that prints to the default printer without the dialog, on Windows and macOS from version 144 (verified [2]); the same policy in Chrome 144 is unverified. The old `--kiosk-printing` switch has no official documentation and Chromium developers call such switches unsupported (verified, dated [3]) | **Best for a Windows or macOS counter device.** No new component, Vietnamese text is rendered by the system, works with any printer that has a driver |
| B. WebUSB or Web Serial with printer commands | The page sends ESC/POS bytes to the printer after a one-time permission | Secure context and user gesture required (verified [4]). On Windows the default printer driver blocks WebUSB; replacing it with WinUSB needs a tool and a self-signed driver (verified, third party [5]), after which normal printing to that printer presumably stops. Web Serial is not available natively on Android (verified [6]) | Poor on Windows. Possible on Android Chrome. Needs our own ESC/POS rendering, and Vietnamese text as an image (see section 2) |
| C. Web Bluetooth | Bluetooth Low Energy printers only | Classic Bluetooth serial printers are not supported (verified [7]) | Only for specific printers |
| D. Printer's own web service on the shop network (Epson ePOS, Star WebPRNT) | The page calls the printer over the local network | A secure page calling a local device needs either a certificate on the printer or Chrome's local-network permission, available from Chromium 142 (verified [8][9]); vendor details unverified | Only for those brands, and one permission prompt per device |
| E. Printer polls the server (Star CloudPRNT) | The printer fetches its jobs from our server | Verified for Star [10] | No device software at all, but one brand, and a new server endpoint and queue |
| F. Local print agent (for example QZ Tray) | An installed program receives jobs from the page; requests are signed with a key kept on our server (verified [11]) | Price unverified | Silent and reliable; a new component to install, update and secure on every device, and a signing key to manage |
| G. Android print service or a tablet with a built-in printer | `window.print()` through an installed print service, always with a dialog (assumed); vendor apps and bridges | Unverified | Depends entirely on the device |

## 2. Vietnamese text

With option A the operating system renders the page, so diacritics print correctly without any work. With every raw-command option (B, C, parts of D and F) the printer's code pages matter: support for Vietnamese code pages varies by model (unverified), and the usual workaround is to send the receipt as an image. That is a second rendering path to build and test.

## 3. Recommendation

**Option A first, as already proposed in PTD-14**: a print-only 80 mm receipt view printed through the system driver, with the browser's silent-printing policy on the counter device when the owner wants no dialog. Reasons: no new component, no key, correct Vietnamese, and it does not tie the shop to a printer brand.

Printing stays outside the transaction in every option (BR-POS-167): the payment is complete before the receipt is requested, a failed print changes nothing, and a receipt can be reprinted.

**When A is not enough**

| Situation | Then |
| --- | --- |
| The counter device is an Android tablet | Check its print service with the actual printer; if the dialog or the output is unacceptable, option D or E with a supporting printer, or a tablet with a built-in printer |
| The owner wants a kitchen ticket printed at another station without a device there | Option E, as a later change |
| A cash drawer must open with the receipt | With A it is a driver setting on most receipt printers (unverified); otherwise F |

## 4. What the receipt template must respect

- A separate print-only surface, not a screen in the application shell; tokens from the design system where they apply; black on white only.
- Width 72 mm of printable area on 80 mm paper (assumed, common for these printers; to be confirmed on the device); system font; no images required for the text.
- Content as specified in BR-POS-166 to 171; it never presents itself as a tax invoice (BR-POS-171, OQ-11).

## 5. What the owner is asked (OQ-02)

1. Printer brand and model, and how it connects (USB, network, Bluetooth).
2. The counter device: Windows or macOS computer, or Android or iPad tablet, and which browser.
3. Whether the cashier may see a print dialog for each receipt, or printing must be silent.
4. Whether a cash drawer is connected to the printer.

This blocks increment 06.7 only. A static test receipt is printed on the shop's device as the first step of 06.7, before any receipt code is written.

## 6. Not verified

- Nothing was printed. Dialog behaviour, speed, margins, paper cut and diacritics on the shop's hardware are untested.
- The Chrome policy, vendor details for Epson and Star, agent pricing, Android behaviour and printable width are unverified as marked.

## 7. Sources (read 2026-12-18)

1. https://developer.mozilla.org/en-US/docs/Web/CSS/@page/size
2. https://learn.microsoft.com/en-us/deployedge/microsoft-edge-browser-policies/silentprintingenabled
3. https://groups.google.com/a/chromium.org/g/chromium-dev/c/f_VXrJAd_D0
4. https://developer.chrome.com/docs/capabilities/usb
5. https://cellivar.github.io/WebZLP/docs/windows_driver
6. https://developer.chrome.com/docs/capabilities/serial
7. https://developer.chrome.com/docs/capabilities/bluetooth
8. https://developer.chrome.com/blog/local-network-access
9. https://www.odoo.com/documentation/19.0/applications/sales/point_of_sale/hardware_network/epos_ssc.html
10. https://star-m.jp/products/s_print/sdk/StarCloudPRNT/manual/en/about.html
11. https://qz.io/docs/signing
