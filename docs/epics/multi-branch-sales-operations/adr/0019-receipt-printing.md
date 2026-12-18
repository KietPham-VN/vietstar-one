# ADR 0019 — Receipt printing

**Status** Proposed, 2026-12-18 (EPIC-POS-001, discovery W2; settles PTD-14, addresses OQ-02). A proposal inside the epic folder. It cannot be accepted before a test receipt was printed on the shop's printer.

## Context

Receipts are printed on 80 mm thermal paper (CBD-20). Printing is never part of the payment transaction (BR-POS-167). The shop's printer and devices are not known. The options and their documented limits are in the [discovery paper](../discovery/w2-receipt-printing.md).

## Decision

1. **Receipts are printed by the browser through the operating system's printer driver**: a print-only receipt view, 80 mm wide, and `window.print()`.
2. **No print dialog where the owner wants none**: the browser's silent-printing policy on the counter device (documented for Edge on Windows and macOS from version 144), with the receipt printer as the default printer. This is device configuration, not application code.
3. **The application never talks to printer hardware** in the MVP: no WebUSB, Web Serial or Web Bluetooth, no printer command language, no local agent, no signing key.
4. **The receipt is produced from stored data** and can be reprinted as a copy; each print request is recorded (BR-POS-166 to 171).
5. **The first task of increment 06.7 is a static test receipt printed on the shop's device.** If the result is not acceptable, this ADR is revised before receipt code is written. The fallbacks, in order: a printer that fetches its jobs from the server or offers its own network service; a local print agent.

## Consequences

- Works with any printer that has a driver for the counter device; Vietnamese text is rendered by the operating system.
- An Android tablet as the only counter device is the weak case: it prints through a print service with a dialog. The owner's answer to OQ-02 decides whether a fallback is needed.
- A cash drawer, kitchen tickets and label printers are not covered (out of scope, CBD-20).

## Alternatives rejected

- **WebUSB with printer commands**: on Windows it requires replacing the printer's driver; it needs our own rendering, with Vietnamese text sent as an image.
- **A local print agent from the start**: a component to install, update and secure on every device before knowing that it is needed.

## The owner supplies (blocks 06.7 only)

Printer model and connection; the counter device and browser; whether a dialog per receipt is acceptable; whether a cash drawer is attached.
