# EPIC-POS-001 — Decision register

**Status** Proposed; revision 4 of 2026-12-18 after the owner's approval of increment 06.1 (revision 3 followed the owner's second review and the Phase 06.0 discovery). The single place where every decision of the epic is classified. Other documents refer to these identifiers and do not restate the decisions.

| Class | Prefix | Meaning |
| --- | --- | --- |
| Confirmed business decision | `CBD` | Stated by the owner in the epic brief. Preserved as given; changing one needs the owner |
| Proposed business decision | `PBD` | A business rule this specification proposes where the brief left a choice. Not in force until its status says "Approved" |
| Proposed technical decision | `PTD` | A design choice proposed after inspecting the codebase. Fixed by an ADR in increment 06.0 or the increment named |
| Open question | `OQ` | Needs information or a decision only the owner can give |
| Deferred capability | `DEF` | Explicitly outside the MVP; not built, not stubbed, not shown |

**Blocks** names the first increment of the [roadmap](implementation-roadmap.md) that cannot start, or cannot finish, without the decision. "—" means the proposal can be adjusted later without rework.

## Owner review of 2026-12-18

The owner reviewed the first draft. What that review decided, and what it did not:

| Subject | Outcome | Still needed |
| --- | --- | --- |
| Phase 06 roadmap (PTD-19) | Approved in principle | Confirmation of the revised sequence: a first vertical slice as 06.1, and cash refunds before QR payments ([roadmap](implementation-roadmap.md) section 8) |
| `Vietstar.Operations` as one module (PTD-01) | Approved in principle, subject to discovery and ADR review | The ADR of 06.0 |
| PBD-05, PBD-06 | Approved | — |
| PBD-14 | Direction retained (moving weighted average) | Negative-stock costing and variance handling resolved in DISC-04 and its ADR before any financial costing is implemented |
| PBD-22 | Revised as directed: original method first, verified manual transfer second, cash for a QR payment only as an explicit exception | Approval of the wording; whether the exception has its own permission |
| PBD-23 | Retained as a Should capability | Approval of the invariants listed in the entry; which refund rule applies to orders with a promotion |
| PBD-31 | Revised as directed: bookings, fulfilled sales, collections, refunds and cost movements are separate bases | Approval of the definitions in section 9 of the epic specification |
| Every other `PBD`, `PTD` | Reviewed again; unchanged unless marked "Revised" | Approval; the specification assumes each recommendation until then and says so |

Nothing below is treated as decided unless its status says "Approved". A recommendation is the working assumption of the documents, never the owner's answer.

## Owner's second review of 2026-12-18 and Phase 06.0 discovery

The owner approved starting Phase 06.0 and decided the points below. Discovery then ran for every workstream that needed no further owner input. Nothing was implemented, and increment 06.1 has not started.

| Subject | Outcome |
| --- | --- |
| Start of Phase 06.0 (discovery) | **Approved** |
| Revised implementation sequence (PTD-19) | **Approved** |
| US-POS-052 Must, US-POS-015 Should, US-POS-003 Could | **Approved** |
| Cancel unserved items before refunding them (PBD-39) | **Approved** |
| A dedicated `operations.refunds.cash_for_qr` permission (PBD-22) | **Approved** |
| Item-level refunds stay a Should capability (PBD-23) | **Approved** |
| Refunds on promotional orders | The owner's preferred policy was evaluated ([policy evaluation](discovery/promotional-refund-policy.md)) and written into BR-POS-126 and BR-POS-213 as a proposal. **The final policy awaits the owner's confirmation** |

Results of discovery. A recommendation is in force only when its ADR is accepted.

| Workstream | Result | Proposal | State |
| --- | --- | --- | --- |
| W3 Branch-scoped authorization (DISC-10) | [Findings](discovery/w3-branch-scoped-authorization.md): evaluation already supports branches; one class refuses branch grants | [ADR 0014](../../adr/0014-branch-scoped-authorization.md) | Complete; accepted 2026-12-18 |
| W4 Audit extension (DISC-11, DISC-09) | [Findings](discovery/w4-audit-extension.md) | [ADR 0015](adr/0015-audit-record-detail.md) | Complete; accepted 2026-12-19 |
| W5 Keycloak step-up (DISC-03) | [Findings](discovery/w5-step-up-authentication.md) | [ADR 0017](adr/0017-step-up-authentication.md) | Spike complete on Keycloak 26.8.2 (disposable container); the token's authentication time proved unusable and the design was corrected; awaits approval; OQ-09 is the owner's |
| W6 Inventory costing (DISC-04) | [Simulation](discovery/w6-inventory-costing.md) of four options | [ADR 0016](adr/0016-inventory-costing.md) | Complete; awaits approval |
| W1 Payment provider and ingress (DISC-01, DISC-06) | [Comparison](discovery/w1-payment-provider.md) from published documentation | [ADR 0018](adr/0018-qr-payment-provider.md) | Research complete; the provider is the owner's choice (OQ-01); no spike without the owner's test account |
| W8 POS design (DISC-05) | [Proposed `DESIGN.md` section](discovery/w8-pos-design-requirements.md) with wireframes | — | Requirements complete; reference screens not produced |
| W2 Receipt printing (DISC-02) | [Options](discovery/w2-receipt-printing.md) from published documentation | [ADR 0019](adr/0019-receipt-printing.md) | Research complete; no test print without the shop's hardware (OQ-02) |
| W7 Hosting and reachability (DISC-12) | [Options paper](discovery/w7-hosting-options.md) | — | Complete; the owner decides (OQ-03) |
| W0 Module boundary | — | [ADR 0012](../../adr/0012-operations-module-boundary.md) | Complete; accepted 2026-12-18 |
| W9 Decimal representation (DISC-07) | — | [ADR 0013](../../adr/0013-decimal-quantities-and-costs.md) | Complete; accepted 2026-12-18; the round trip is asserted by a test of 06.1 |
| First vertical slice | [Readiness assessment](discovery/slice-readiness.md) | — | Backend ready to start once the owner approves; the four POS screens wait for reference screens |
| DISC-08 Report and polling cost | — | — | Deferred to 06.5 and 06.8 as planned |

## Owner's approval of increment 06.1, 2026-12-18

The owner approved the backend vertical slice of increment 06.1 within the approved architecture and business requirements, and gave the directions below. ADRs 0012 to 0014 passed a final consistency review against `AGENTS.md`, the accepted ADRs, the fitness rules and the code (recorded in each ADR) and are now accepted in the repository's ADR folder.

| Subject | Outcome |
| --- | --- |
| Operations module boundary (PTD-01) | **Accepted**: [ADR 0012](../../adr/0012-operations-module-boundary.md). The review added explicit transaction boundaries and a business date that does not depend on the image's time-zone data |
| Decimal quantities and costs (PTD-06, PBD-15) | **Accepted**: [ADR 0013](../../adr/0013-decimal-quantities-and-costs.md). The review added scaled-integer fingerprints, fixed unit factors and range limits |
| Branch-scoped authorization (PTD-02, PTD-03) | **Accepted**: [ADR 0014](../../adr/0014-branch-scoped-authorization.md). The review added fail-closed handling of unknown resources and the meaning of a Global grant. Increment 06.1 uses the authorizer pattern with Global grants; the registry, the branch-list method and the access forms follow in 06.2 |
| Promotional refunds (PBD-23, BR-POS-126, BR-POS-213) | **Approved in principle: P1.** Price and discount allocation are frozen at payment; a refund returns the original net paid amount; remaining items are never repriced; eligibility violations are audited. Built in 06.6b |
| Negative-stock costing (PBD-14) | **Approved in principle: option A.** Finalized reports stay as they are; later cost differences are explicit dated variances. No costing is calculated in 06.1, and no cost or profit figure is shown until costing exists ([ADR 0016](adr/0016-inventory-costing.md) stays proposed until 06.4) |
| Audit detail (PTD-07) | **Direction approved**: structured reason codes, a bounded note only where operationally necessary, no secrets or unnecessary personal data. [ADR 0015](adr/0015-audit-record-detail.md) was revised accordingly and is accepted with increment 06.2 |
| Step-up and MFA (PTD-08, OQ-09) | **Direction approved**: every refund-capable employee enrols an individual second factor. [ADR 0017](adr/0017-step-up-authentication.md) is accepted only after the complete Keycloak, BFF and API step-up flow has been validated in 06.6b. No existing realm or account is changed |
| Payment provider, printer, production hosting, legal receipt (OQ-01, OQ-02, OQ-03, OQ-11) | **Deferred**: stay discovery decisions until the increment that needs them |

## Owner's direction for increment 06.2, 2026-12-19

PR #68 merged; the owner closed increment 06.1 and started 06.2 with the directions below. The decisions the plan
took within them are in the [06.2 plan](implementation-plan-06.2.md), section 3.

| Subject | Outcome |
| --- | --- |
| Branch-scoped authorization (DISC-10) | Built in full: Branch scope registry, branch-scoped roles and grants, accessible branches derived from effective permissions, filtered lookups. The [ADR 0014](../../adr/0014-branch-scoped-authorization.md) implementation review records two additions: an any-branch request kind for company master data and filtered lists, and branch grants limited to branch permissions (`operations.*` except the four company-wide codes) |
| Role templates and staff assignment (PBD-33) | **Approved**: the five templates are ordinary roles with minimum permission sets; staff are assigned by the Owner or an administrator at Global. No branch-level delegation without the owner's approval (OQ-07 stays "not in the MVP") |
| Audit detail (PTD-07) | **Accepted**: [ADR 0015](adr/0015-audit-record-detail.md) passed its consistency review with one amendment (bounded master-data labels, needed by AC-US-POS-001-02 and 068-03). Denial recording stays in 06.6b |
| Branch settings (US-POS-002) | Deferred to the increments that build the behaviour each setting controls (quick service 06.6a, receipt texts 06.7, QR expiry 06.6c): a stored setting that changes nothing would be an unimplemented feature presented as working |


Only the owner can settle these. None has been assumed; where a document needs a value to stay readable it uses the recommendation and names this entry.

| # | Decision | Entry | Needed before |
| --- | --- | --- | --- |
| 1 | ~~Approve the module boundary and the decimal representation~~ Accepted 2026-12-18 | [ADR 0012](../../adr/0012-operations-module-boundary.md), [ADR 0013](../../adr/0013-decimal-quantities-and-costs.md); PTD-01, PTD-06, PBD-15 | — |
| 2 | Approve the revised reporting definitions and the business date | PBD-31, PBD-32 | 06.1 (the slice shows sales figures) |
| 3 | Approve the POS design principle; review the slice's reference screens (now produced, see the [06.1 plan](implementation-plan-06.1.md)) | [POS design requirements](discovery/w8-pos-design-requirements.md); PTD-13 | 06.1 (screens) |
| 4 | Approve the remaining proposals the slice relies on | PTD-04, PTD-05; PBD-02, 04, 09, 16, 30 | 06.1 |
| 5 | ~~Approve branch-scoped authorization~~ Accepted 2026-12-18. ~~Accept the revised audit extension~~ Accepted 2026-12-19 | [ADR 0014](../../adr/0014-branch-scoped-authorization.md), [ADR 0015](adr/0015-audit-record-detail.md); PTD-07 | 06.2 |
| 6 | ~~Costing option~~ Option A approved in principle; accept ADR 0016 before costing is built | [ADR 0016](adr/0016-inventory-costing.md); PBD-14 | 06.4 |
| 7 | ~~Confirm the promotional refund policy~~ P1 approved in principle | [Policy evaluation](discovery/promotional-refund-policy.md); PBD-23, BR-POS-126, BR-POS-213 | — |
| 8 | Individual MFA for refund-capable staff is approved; still open: on whose devices, and who resets a lost device. ADR 0017 is accepted after the full flow is validated | OQ-09; [ADR 0017](adr/0017-step-up-authentication.md); PTD-08, PBD-25 | 06.6b |
| 9 | Approve the refund period and the remaining refund rules | PBD-24, PBD-25 | 06.6b |
| 10 | Legal form, receiving bank and account type; whether manual bank transfer is acceptable as the normal QR refund; the provider | OQ-01; [ADR 0018](adr/0018-qr-payment-provider.md) | 06.6c |
| 11 | Where the system runs for daily use: must the shop sell through it without internet; budget; data location | OQ-03; [hosting options](discovery/w7-hosting-options.md) | Go-live. Not 06.6c, which is correct with polling alone |
| 12 | State the exact meaning of "buy 3 get 1"; confirm that only this promotion type is built now | OQ-06, PBD-26 to 29 | 06.7 |
| 13 | Printer, counter device, dialog or silent printing | OQ-02; [ADR 0019](adr/0019-receipt-printing.md) | 06.7 |
| 14 | Does any branch serve past midnight? | OQ-05 | 06.8 |
| 15 | Legal evaluation of receipts and electronic invoice rules | OQ-11 | Go-live |
| 16 | How delivery orders paid through delivery platforms are recorded | OQ-12 | Go-live |
| 17 | Who prepares go-live data and the opening count | OQ-13 | Go-live |
| 18 | Lower-impact questions with a stated default | OQ-04, 07, 08, 10, 14 | — |

## Owner's direction for increment 06.3, 2026-12-19

Pull requests #69 to #73 merged; the owner closed increment 06.2 and started 06.3 (menu, ingredients and recipes)
with the decisions below. The decisions the plan took within them are in the [06.3 plan](implementation-plan-06.3.md),
section 3.

| Subject | Outcome |
| --- | --- |
| Branch differences (PBD-01) | **Approved**: company-wide master data and defaults; authorized branch-specific overrides; no duplication of menus or recipes; deterministic effective-value resolution |
| Packaging by service mode (PBD-10) | **Approved**: recipe lines may state the service modes they apply to, so dine-in, takeaway and delivery consume different ingredients and packaging without a second recipe |
| Scope | Modifiers and toppings; branch prices; branch availability and sold-out; pack units and exact conversion; ingredient lifecycle and the semi-finished definition; modifier recipes; service-mode lines; branch recipes; recipe versions and history; branch tables. Historical prices, recipe references and movements are preserved. Table-service ordering, production batches and costing stay in later increments |

## Owner's decision on the add-item reference amount, 2026-12-24

The owner approved a reference amount computed in the browser, shown in the POS add-item sheet only (issue #110, pull
request #111). BR-POS-022 stands: the server prices every line.

| Condition | How it is met |
| --- | --- |
| Labelled "Tạm tính" and described as a reference | "Tạm tính (2 × 34.000)" with "Tạm tính chỉ để tham khảo, hệ thống tính giá khi thêm." beside the add button |
| Exact arithmetic, with the size and the modifiers, following the quantity | Whole VND as `bigint`: (size + modifiers) × quantity |
| Never the payable amount, never over server prices or discounts | It is not part of the request; the order's lines, totals and payments show the server's amounts only, and no discount is guessed |

## Decisions that block implementation

An increment cannot start, or cannot finish, without the decisions in its row. Everything else (entries whose "Blocks" is "—") can be settled inside its increment.

| Increment | Blocking decisions |
| --- | --- |
| 06.0 Discovery | Started with the owner's approval of 2026-12-18. Closes when the owner has accepted or returned the proposals listed above |
| 06.1 First vertical slice | PTD-01, PTD-04, PTD-05, PTD-06, PTD-13; PBD-02, 04, 05 (approved), 09, 15, 16, 30, 31, 32 |
| 06.2 Branch and access | PTD-02, PTD-03, PTD-07; PBD-33 |
| 06.3 Menu, ingredients, recipes | ~~PBD-01, PBD-10~~ Approved 2026-12-19 |
| 06.4 Inventory, production, costing | PBD-11, 12, 14 |
| 06.5 POS completion | PBD-06 (approved), PBD-08; PTD-12, PTD-17 |
| 06.6a Cash and shift closing | PBD-07, 17, 18, 36 |
| 06.6b Step-up and cash refunds | PTD-08; OQ-09; PBD-23, 25, 39 |
| 06.6c QR payments and QR refunds | OQ-01; PTD-09, 10, 15, 16; PBD-19, 21, 22 |
| 06.7 Promotions and receipts | OQ-02, OQ-06; PBD-26 to 29; PTD-14 |
| 06.8 Reporting | OQ-05; PTD-11 |
| 06.9 Hardening and go-live readiness | OQ-03, OQ-11, OQ-12, OQ-13 |

## Confirmed business decisions

| ID | Decision | Brief section |
| --- | --- | --- |
| CBD-01 | One company with several branches; one branch operates today; the design must support more without redesign; no multi-tenant SaaS architecture | 2, 4 |
| CBD-02 | An order is recorded once; payment records, ingredient consumption, inventory movements, shift reconciliation, sales reports and estimated gross profit derive from it | 2 |
| CBD-03 | Owner, Branch Manager, Cashier, Barista and Inventory Staff are business roles, not hard-coded application roles. The existing PBAC and Keycloak are reused; a user may hold several responsibilities and branches; authorization is enforced on the backend; every sensitive action is attributable to an individual user; shared user accounts are neither required nor recommended | 3 |
| CBD-04 | Inventory is isolated by branch; orders belong to a branch; staff cannot access unauthorized branch data; historical transactions stay with their branch; branch configuration changes are audited | 4 |
| CBD-05 | A dedicated POS beverage menu with categories, items, active state, sizes, modifiers, prices, branch availability and prices, and recipe associations. The public equipment catalog is not converted or broken. Historical order prices never change. Unavailable items are not offered as available | 5 |
| CBD-06 | A shared ingredient master with branch stock; units and explicit conversions; exact arithmetic; no lot tracking, expiry tracking or supplier batch traceability; no supplier management or payables | 6, 8 |
| CBD-07 | Negative stock is allowed: a sale is never blocked for insufficient recorded stock, the full movement is recorded, the balance may be negative and is never clamped, an alert is raised, thresholds are configurable per branch and ingredient. Adjustments need an authorized user, a reason and an auditable movement, and preserve history | 8 |
| CBD-08 | Ingredients are deducted when preparation begins, exactly once, with the recipe valid at that time. Items added later are tracked independently. Cancel before preparation: no deduction. Cancel after preparation began: no restoration, recorded as waste, never deducted twice | 7, 10 |
| CBD-09 | The fulfillment lifecycle and the payment lifecycle are independent; payment may come before or after preparation and service | 10 |
| CBD-10 | Three order contexts: dine-in, takeaway, delivery. Delivery is a classification for operations and promotions. Orders need no customer account, name or phone number; anonymous walk-in customers by default | 10 |
| CBD-11 | Branch tables; several independent orders per table; customers paying separately get separate orders; no bill splitting, table merging or table transfer | 11 |
| CBD-12 | Payment methods are exactly cash and QR bank transfer (or an integrated QR provider). One method per order; no mixed or installment payments | 12 |
| CBD-13 | QR payments are verified automatically in the MVP: request bound to order, amount, branch and unique reference; authentic notifications only; duplicate, delayed and out-of-order notifications handled; no duplicate payment records; reconciliation of uncertain outcomes; failure, cancellation and expiry handled; no double charge. A displayed QR code or a screenshot is not confirmation. The provider is not chosen before its capabilities are evaluated | 12 |
| CBD-14 | Staff with the permission cancel and refund without a manager's approval. Refunds are protected by PBAC, step-up authentication through Keycloak with a second factor (preferably an authenticator application), a recorded reason, an audit record of the employee, amount and payment references, and protection against duplicates. No separate password system, token issuer or custom authenticator | 13 |
| CBD-15 | A refund refers to its original payment, never exceeds the refundable amount, updates the cash ledger when paid in cash, reflects the real external outcome for QR, is never shown as completed while pending or failed, updates reports consistently, and never deletes or overwrites the payment. If the provider cannot refund automatically, a safe, auditable alternative is defined before implementation. Successful external refunds are never simulated. Full-order refunds are supported | 13 |
| CBD-16 | A refund does not restore ingredients; a financial refund and a physical inventory adjustment are separate operations | 13 |
| CBD-17 | Staff open or join a shift before sales operations. The cash drawer is shared by the employees of a branch; several individually authenticated employees take part in one shift; nobody needs a personal drawer. Expected cash = opening cash + cash sales − cash refunds + cash additions − cash removals. QR never affects the drawer. The counted amount never overwrites the expected amount; the discrepancy stays visible | 14 |
| CBD-18 | A paid order never transfers a collection obligation to another shift. An unpaid order (payment after service) may be handed over, keeping its creation time and shift, fulfillment history, outstanding amount, actual payment time, and collecting employee and shift. Sales and payments are not duplicated by handover. Closed shift history is not silently rewritten | 14 |
| CBD-19 | Promotions are evaluated by the system, not by staff memory. Configurable criteria (items or categories, minimum quantity, minimum amount if required, channels, branches, dates, time of day, benefit, active state). First use case: buy 3 eligible drinks, get 1 free, as configuration and never hard-coded. A free item is an order line, its discount is recorded, it consumes ingredients and counts in cost. Only one promotion per order; no stacking; the most beneficial eligible promotion is preferred. Historical terms and discounts stay auditable. No scripting language or generic rule engine | 15 |
| CBD-20 | Customer sales receipts on thermal printers with the listed content; reprint without a new sale or payment; printing actions recorded where meaningful; a print failure neither rolls back a payment nor duplicates an order; no kitchen printing; not an electronic tax invoice | 16 |
| CBD-21 | Costs come from actual acquisition costs. Enough cost information is kept at transaction time; history stays explainable; new purchase prices never silently rewrite finalized costs; cost adjustments are explicit and audited; free items incur cost; waste cost is distinguishable; estimated or unresolved costs are never presented as final | 17 |
| CBD-22 | Management reports need no manual entry of sales; operational sales and cash collection are distinguished; the reporting basis is defined; gross profit is never labelled net profit; expense management is deferred; reports use a Vietnamese time zone | 18 |
| CBD-23 | Audit is cross-cutting and delivered with each feature through the existing `AuditLog`, with the listed content, traceable automated actions, no secrets, and no editing or deletion through business operations | 19 |
| CBD-24 | The MVP excludes the capabilities listed under `DEF` below; they are recorded as deferred, not partially built or shown, and no speculative infrastructure is built for them | 20 |
| CBD-25 | The existing architecture is preserved and extended as a modular monolith: no microservices, message broker, distributed transactions, generic repository, parallel authorization, alternative dispatcher, duplicate audit system, application-wide event sourcing or new frontend component framework. Outbox processing never duplicates financial or inventory effects. The public storefront keeps working | 21 |
| CBD-26 | Semi-finished production: a production recipe consumes raw ingredients and produces a semi-finished ingredient; actual yield may differ; cost is calculated or retained; a beverage using the semi-finished ingredient deducts only it; recursive dependencies and double counting are prevented; this is not a manufacturing ERP | 9 |
| CBD-27 | This work is documentation and planning only. Implementation, migrations, dependencies, CI/CD changes and deployments wait for the owner's review and explicit approval | 1, 27 |

Marked as preferred but not final by the brief, and therefore registered as proposals: moving weighted average (PBD-14), default-and-override (PBD-01), append-only ledger with a balance (PTD-04), the conceptual state names (PBD-05), partial refunds (PBD-23), tie-breaking (PBD-29). CBD-12 names the method a customer pays with; the channel a refund is paid through is PBD-22.

## Proposed business decisions

Each needs the owner's approval unless its status says "Approved". "Recommendation" is what the specification assumes until then. All 38 entries of the first draft were reviewed again on 2026-12-18; PBD-39 was added by that review.

| ID | Question | Options and trade-offs | Recommendation | Blocks | Status |
| --- | --- | --- | --- | --- | --- |
| PBD-01 | How do branches differ from the company configuration? | (a) Company default with optional branch override for price, listing, recipe, threshold. (b) Every branch owns a full copy of menu and recipes: flexible, but each change is repeated per branch and reports cannot compare items. (c) No branch differences: simplest, contradicts the brief | (a). Validated against the code: nothing existing conflicts; it needs only "effective value" resolution (BR-POS-011) | 06.3 | **Approved** 2026-12-19 |
| PBD-02 | May a variant be sold without a recipe? | (a) No: a published recipe with at least one line is required. (b) Yes, with a warning: faster start, silent zero consumption and zero cost | (a) (BR-POS-015, 039) | 06.1 | Proposed |
| PBD-03 | How does an unavailable item appear? | (a) Not listed at the branch: hidden; temporarily sold out: shown disabled. (b) Always hidden: staff cannot tell "not sold here" from "sold out" | (a) (BR-POS-016) | — | Proposed |
| PBD-04 | How are orders identified without customer data? | (a) Branch-unique order number + ticket number restarting each business date + optional 40-character label + table. (b) Ticket number only. (c) Customer name required: contradicts CBD-10 | (a) (BR-POS-072, 073) | 06.1 | Proposed |
| PBD-05 | At which level is fulfillment tracked? | (a) Per order line, whole line at a time; order status derived. (b) Per order: cannot express items added later (CBD-08). (c) Per unit of quantity: precise, many more taps and rows | (a) (BR-POS-074, 075). To cancel one of three identical drinks after preparation started, staff cancel the line and re-add two, or the line is entered as separate lines | 06.1 | **Approved** 2026-12-18 |
| PBD-06 | Can items be added to a paid order? | (a) No; a new order for the same table. (b) Yes, with a second payment: breaks "one payment per order" and complicates refunds | (a) (BR-POS-079) | 06.5 | **Approved** 2026-12-18 |
| PBD-07 | How is the cashier-barista workflow shortened? | (a) Branch setting "quick service": payment starts preparation, one action completes prepared and served, transitions still recorded. (b) Skip statuses entirely: loses the preparation moment that drives consumption. (c) No shortcut | (a) (BR-POS-086). Consumption is still at preparation start, which here coincides with payment | 06.6a | Proposed |
| PBD-08 | Must a dine-in order have a table, and how is occupancy known? | (a) Table optional; occupancy derived from open orders. (b) Table mandatory and occupancy set by hand: extra steps, stale states | (a) (BR-POS-071, 092) | 06.5 | Proposed |
| PBD-09 | Recipe versioning or transaction snapshot? | (a) Both, minimally: immutable recipe versions, and each consumption movement stores the version and the actual quantities. (b) Versions only: history depends on joining old versions. (c) Snapshot only: no readable recipe history. Resolution moment: order creation or preparation start | (a), resolved at preparation start (BR-POS-032, 033, 036), because that is when consumption happens | 06.1 | Proposed |
| PBD-10 | How do dine-in and takeaway packaging differ? | (a) Each recipe line states the service modes it applies to. (b) Separate recipes per service mode: duplicates every recipe. (c) Packaging added by a branch-wide rule: hidden logic | (a) (BR-POS-034) | 06.3 | **Approved** 2026-12-19 |
| PBD-11 | Against which balance is a count compared? | (a) The theoretical balance at the moment of posting. (b) A balance frozen when counting starts: needs sales to stop or movements to be replayed | (a) (BR-POS-052); counts are best posted when the shop is quiet, and the draft shows when each line was counted | 06.4 | Proposed |
| PBD-12 | Production with insufficient inputs or different actual use | (a) Allowed, like sales (CBD-07 by analogy); actual input quantities may be edited before posting. (b) Blocked: forces counts before every batch | (a) (BR-POS-045, 061) | 06.4 | Proposed |
| PBD-13 | How are stock alerts delivered? | (a) In the application only (alert list, badge on stock screens). (b) Also e-mail or chat: needs a notification channel that does not exist | (a) for the MVP (OQ-10) | — | Proposed |
| PBD-14 | Moving weighted average when stock is negative | (a) Issue beyond stock at the last known average, marked provisional; the next receipt settles the shortage, posts the difference as a cost variance dated at the receipt, and sets the average to the receipt cost; never-received ingredients are uncosted. (b) Recalculate past movements when the receipt arrives: exact, but rewrites reported costs (against CBD-21). (c) Keep the plain formula with negative quantities: produces meaningless averages. (d) Value negative issues at zero: understates cost | (a) (BR-POS-173 to 185); reports mark estimated figures (BR-POS-183). Opening stock sets the first cost (BR-POS-050). Movements entered late do not recalculate (BR-POS-059). Per the owner the direction stands; how negative stock is costed and how variances are posted and reported is settled by DISC-04 and its ADR before any cost figure is implemented, and BR-POS-176 to 178 and 185 are provisional until then | 06.4 | Direction retained 2026-12-18; option A (dated variances, stable past reports) **approved in principle** 2026-12-18; [ADR 0016](adr/0016-inventory-costing.md) accepted before 06.4 |
| PBD-15 | Units, precision and rounding | Base units gram, millilitre, piece; quantities 3 decimals; unit cost 6 decimals; cost amounts 4 decimals; sales whole VND; half away from zero. Alternative: finer or coarser precision | As stated (BR-POS-024 to 027). Finer precision costs nothing; coarser loses small recipe quantities | 06.1 | **Approved** 2026-12-18 with [ADR 0013](../../adr/0013-decimal-quantities-and-costs.md) |
| PBD-16 | Drawers and shifts per branch | (a) One drawer and at most one open shift per branch. (b) Several drawers per branch: needed only with several tills | (a) (BR-POS-131). The shift row can carry a drawer identifier later without redesign; it is not built now | 06.1 | Proposed |
| PBD-17 | Is the closing count blind, and when is a note required? | (a) Expected cash hidden until the count is submitted; a note required for any non-zero discrepancy. (b) Expected shown first: invites matching the number | (a) (BR-POS-139, 150) | 06.6a | Proposed |
| PBD-18 | Closing with unfinished business | Pending QR request: (a) blocks closing until resolved, (b) allowed. Unpaid orders and unfinished preparation: (a) allowed with acknowledgement and handover list, (b) blocked. Automatic closing: none; shifts open longer than 24 hours flagged. Opening cash compared with the previous count | Block on pending QR requests only; allow the rest with acknowledgement (BR-POS-140, 145, 146). A pending request resolves within its expiry, so the block is short | 06.6a | Proposed |
| PBD-19 | A verified transfer arriving late or after closing | Pays the order if it is still unpaid for the same amount; otherwise an unallocated receipt. Attributed to the shift open when confirmed, else to none. Closed shifts never change | As stated (BR-POS-106, 110, 141) | 06.6c | Proposed |
| PBD-20 | Lifetime of a QR request | 5, 10, 15 or 30 minutes; shorter frees the order sooner, longer tolerates slow customers and banks | 15 minutes, configurable per branch between 1 and 60 (BR-POS-107) | — | Proposed |
| PBD-21 | May a person ever resolve a QR payment by hand? | (a) Yes, only a holder of the reconciliation permission after step-up, with reason and bank reference, marked as manual. (b) Never: an order can stay unpaid although the money arrived. (c) Any cashier: defeats CBD-13 | (a) (BR-POS-115). This is reconciliation of an uncertain outcome, not confirmation by screenshot | 06.6c | Proposed |
| PBD-22 | Through which channel is a refund paid? | In order of preference. (1) The original payment method: cash for a cash payment; for a QR payment a refund through the provider to the paying account, where the provider supports it. (2) Where the provider cannot refund, or its refund failed: a manual bank transfer to the customer, pending until a holder of the reconciliation permission confirms it with the bank reference after step-up (verified, never assumed). (3) Cash from the drawer for a QR payment: an explicit exception, never the default; it needs the additional permission `operations.refunds.cash_for_qr`, an exception reason beside the refund reason, and is flagged in the audit record, the shift report and the collections report. Rejected: cash as an ordinary choice for QR refunds (cash leaves the drawer against money that arrived at the bank); no QR refunds in the application | As stated (BR-POS-122, 123, 210). Every channel keeps PBAC, step-up, a reason and the audit record; none needs a second person (CBD-14). For the owner: whether the exception has its own permission (recommended: the owner then chooses per person who may do it) or only the exception reason. Which of (1) and (2) exists depends on OQ-01 | 06.6b (cash payments), 06.6c (QR payments) | Revised 2026-12-18 as directed; the dedicated permission is **approved** (second review). Which channels exist follows the provider ([ADR 0018](adr/0018-qr-payment-provider.md)) |
| PBD-23 | Partial or item-level refunds in the MVP? | (a) Full refunds only: when one item of a paid order is canceled and the rest is served, there is no correct way to return that item's money. (b) Whole lines. (c) Arbitrary amounts: hard to reconcile with items. For orders with a promotion under (b), four policies were compared in the [policy evaluation](discovery/promotional-refund-policy.md): P1 refund the line's net amount as frozen at payment (the owner's preferred policy); P2 refund the amount paid less what the remaining lines cost under the stored terms; P3 spread the discount over all eligible lines; P4 promotional orders in full only | (b) with P1, as a Should (US-POS-048), under these invariants: a refund names its lines and the amount of each (BR-POS-209); whole lines only, each line at most once; only served or canceled lines (PBD-39); Σ refunds ≤ payment (INV-06); the refund of a line is its stored net amount, a free item refunds nothing, and nothing that remains is repriced (BR-POS-126); a refund or cancellation that leaves the promotion unearned is allowed and flagged for audit and in the refund report (BR-POS-213). Known exposure: a customer can return one paid drink and keep the free one; the loss is at most the free items of that order, needs an employee with the refund permission and step-up, and is listed per employee. **For the owner: confirm P1, or choose P2** | 06.6b | Item-level refunds as a Should: **Approved** 2026-12-18. Promotional refund policy P1: **Approved in principle** 2026-12-18 |
| PBD-24 | How long after payment can a refund be made? | No limit; same business date; N days | 7 days, configurable (BR-POS-129) | — | Proposed |
| PBD-25 | How fresh must step-up be, and what else needs it? | 1 to 15 minutes. Other candidates: manual reconciliation, confirmation of manual transfers, cash removals, shift closing | 5 minutes; also for manual reconciliation and manual-transfer confirmation; not for cash movements or closing, which the brief does not ask for | 06.6b | Proposed |
| PBD-26 | Which promotion types exist? | (a) Buy N get M free only. (b) Plus percentage off eligible items and fixed amount off the order with a minimum amount. (c) A generic rule builder: excluded by CBD-19 | (a) is built in the MVP (Must). The two types of (b) are named so the model leaves room for them, and neither is built until the owner has a promotion that needs it (Could); the brief's "minimum purchase amount" stays a condition field (BR-POS-153). Order-level discounts would be allocated to lines (BR-POS-164) | 06.7 | Revised 2026-12-18 (review): narrowed to one built type; awaits approval |
| PBD-27 | Which units are free, and are their toppings free? | Cheapest eligible units, or most expensive, or staff choice; toppings charged or free | Cheapest eligible units; toppings charged (BR-POS-159). Staff choice would contradict automatic evaluation | 06.7 | Proposed |
| PBD-28 | Which time decides a time-of-day condition? | (a) Order creation. (b) Each pricing. (c) Payment | (a) (BR-POS-157): deterministic and fair to a customer who ordered in time. Risk: an order opened inside the window and filled later; visible in the audit trail | 06.7 | Proposed |
| PBD-29 | Which promotion wins a tie? | Highest configured priority, then earliest created | As stated (BR-POS-155) | 06.7 | Proposed |
| PBD-30 | When is pricing final? | Repriced on every change while unpaid with no payment pending; frozen while a payment is pending; final when paid. The payment amount is the total at the start of the payment | As stated (BR-POS-098, 156) | 06.1 | Proposed |
| PBD-31 | Reporting basis | Five separate bases, never merged under one label: (1) order bookings by order creation, an operational indicator and not sales; (2) fulfilled operational sales per order line, when the line is served; (3) collections by payment success; (4) refunds by refund success, split into sales refunds (served lines) and returned prepayments (canceled lines); (5) inventory cost by stock movement. Rejected: sales by order creation (the first draft; it counts an order as a sale before anything is served; rejected by the owner 2026-12-18); sales by payment (hides served unpaid orders and counts prepayments as sales). Possible later: a sales journal with reversing entries | As stated (epic specification section 9; BR-POS-187 to 198, 211, 212). Live queries; the business date of the served time is stored on the line | 06.1 | Revised 2026-12-18 as directed; wording awaits approval |
| PBD-32 | Business date and time zone | Calendar day in Asia/Ho_Chi_Minh per branch; alternative: a business day that ends at a configured hour for shops open past midnight | Calendar day (BR-POS-186); revisit with OQ-05 | 06.1 | Proposed |
| PBD-33 | Role templates and who assigns staff | The five role templates of the permission matrix as ordinary roles; assignment by the Owner or an administrator at Global scope | As stated; branch managers assigning their own staff would need branch-scoped identity permissions (OQ-07) | 06.2 | **Approved** 2026-12-19 |
| PBD-34 | Manual discounts or price overrides at the POS | Not in the MVP: not requested, and they would undermine automatic promotions and price history | None | — | Proposed |
| PBD-35 | Taxes on orders | Menu prices are final amounts; no tax or service-charge line is calculated or printed | As stated (BR-POS-080), subject to OQ-11 | — | Proposed |
| PBD-36 | An order served and never paid | (a) Write-off with permission and reason: stays a sale, shown as uncollected. (b) Stays unpaid forever. (c) Cancel it: would hide a sale that consumed stock | (a) as a Should (US-POS-037, BR-POS-088) | 06.6a | Proposed |
| PBD-37 | Receipt before payment | A receipt may be printed for an unpaid order and states that it is unpaid | As stated (BR-POS-170) | — | Proposed |
| PBD-38 | Sales made during an outage | Entered afterwards as ordinary orders with a note, at the time of entry; no backdating | As stated (NFR-17). Backdated entry would need its own rules for shifts, promotions and costs | — | Proposed |
| PBD-39 | Which lines may a refund cover? | (a) Only lines that are served or canceled; money for an item not yet served is returned by canceling the line first. (b) Any line: a customer could be refunded and still be served, and a refund could not be classified as a sales refund or a returned prepayment | (a) (BR-POS-209). Consequence: a refund of an order with lines still waiting asks for them to be canceled first (AC-US-POS-046-15) | 06.6b | **Approved** 2026-12-18 (second review) |

## Proposed technical decisions

| ID | Decision | Alternatives considered | Blocks | Status |
| --- | --- | --- | --- | --- |
| PTD-01 | One new module `Vietstar.Operations` (tables `operations_*`, contracts `vietstar.operations.v1`, permissions `operations.*`) with internal areas for branches, menu, inventory, recipes and production, sales, payments, shifts, promotions and reporting | Separate modules per area: modules may not reference each other, so preparation → consumption, cash payment → cash ledger and refund → cash ledger would each become outbox hand-offs, which makes "exactly once, in the same transaction" harder and puts inventory and money effects into consumers (against CBD-25). Putting it into `Vietstar.Catalog`: couples the menu to the storefront (against CBD-05) | 06.1 | **Approved** 2026-12-18; [ADR 0012](../../adr/0012-operations-module-boundary.md) accepted |
| PTD-02 | Enable the existing `Branch` scope: the scope-registry contract becomes implementable by the new module (moved to `Vietstar.Application` or adapted in the hosts), validating that a branch exists and is active; `Warehouse` and `Resource` scopes stay refused; authorizers and list filters use `AccessScope.Branch` and `AllowedScopes` | A separate employee-to-branch access table checked beside PBAC: a parallel authorization system (against CBD-25) | 06.2 | **Approved** 2026-12-18; [ADR 0014](../../adr/0014-branch-scoped-authorization.md) accepted |
| PTD-03 | "Employee assigned to a branch" is a role assignment or grant at that Branch scope; the working-branch list is derived from the user's effective scopes | A staff-assignment entity: duplicates what grants already say | 06.2 | **Approved** 2026-12-18; [ADR 0014](../../adr/0014-branch-scoped-authorization.md) accepted |
| PTD-04 | Append-only stock ledger plus one balance row per branch and ingredient, updated under a row lock in the movement's transaction; the same pattern for the cash ledger and shift totals. Validated: it fits the command transaction, the row-lock style of `ProductStore` and "raw SQL when necessary" | Balance only (no history); ledger only with balances computed on read (slow, and no place to hold the average cost); balances projected asynchronously through the outbox (stale balances, and inventory effects in a consumer) | 06.1 | Proposed |
| PTD-05 | Exactly-once effects by three layers: the command receipt, a state check under a row lock, and a unique constraint on the effect (movement per source line and ingredient; one active payment per order; one notification per provider transaction) | Receipts alone: they expire after their retention | 06.1 | Proposed |
| PTD-06 | Quantities and costs as PostgreSQL `numeric` and C# `decimal` behind one value type with a single rounding function; in contracts as decimal strings or scaled integers (DISC-07); never `double` or JavaScript `number` arithmetic. Sales amounts stay whole-VND `bigint` like catalog prices | Scaled integers everywhere: simple, but two scales (quantity, cost) invite mistakes | 06.1 | **Approved** 2026-12-18; [ADR 0013](../../adr/0013-decimal-quantities-and-costs.md) accepted (scaled integers in contracts) |
| PTD-07 | Extend the existing audit record with optional branch, reason, outcome and a structured before/after detail limited to an allow-list of fields per action; branch-filtered reading through a new permission. One audit system | A second audit table for operations (duplicate system, against CBD-25); putting details into outbox events (not an audit trail) | 06.2 | Direction **approved** 2026-12-18 (structured reason codes, bounded note); [ADR 0015](adr/0015-audit-record-detail.md) **accepted** 2026-12-19 |
| PTD-08 | Step-up through the existing OIDC client: a step-up endpoint requests the second-factor level from Keycloak, which asks for the one-time code every time (level maximum age 0); the callback of a step-up the BFF started requires the expected level in the validated ID token for the same user and session, and records the time from the application's clock on the application session (the token's authentication time does not show when the code was entered, [findings](discovery/w5-step-up-authentication.md)); the refund authorizer checks that time after the permission; new error code `step_up_required`. Amends ADR 0009 | Checking a one-time code in the application (a custom authenticator, against CBD-14); a second Keycloak client; forcing a full new sign-in for every refund (slow, and it would end the session's work) | 06.6b | Direction **approved** 2026-12-18 (individual MFA for refund-capable staff); [ADR 0017](adr/0017-step-up-authentication.md) accepted after the full Keycloak, BFF and API flow is validated |

| PTD-09 | A payment-provider port inside the module (create request, verify notification, query status, refund where available) with one adapter per provider and a test double; a notification table as the inbox of provider events and the source of the reconciliation queue; worker housekeeping tasks for expiry and reconciliation | Calling a provider SDK from handlers: ties the domain to one provider | 06.6c | Proposed; [ADR 0018](adr/0018-qr-payment-provider.md), which waits for the owner's provider choice |
| PTD-10 | No external call inside a command transaction: the intent (pending payment or refund) is committed first, the provider is called afterwards with our identifier as its idempotency reference, and the outcome is applied by a second command guarded by status | Calling the provider inside the transaction: holds locks during network calls and cannot be rolled back | 06.6c | Proposed; [ADR 0018](adr/0018-qr-payment-provider.md), which waits for the owner's provider choice |
| PTD-11 | Reports are queries on the transaction tables in the read-only snapshot, with the business date stored on orders, on lines when they are served, and on shifts; no projection tables or outbox consumers until DISC-08 shows a need | Read models fed by the outbox: eventual consistency and more moving parts for one branch's volume | 06.8 | Proposed |
| PTD-12 | Other devices see changes by polling (order list, payment status) every few seconds with the existing unary calls | Server streaming or WebSockets: new transport behaviour through the proxy, session and CSRF handling to design; not needed at this scale | 06.5 | Proposed |
| PTD-13 | POS, preparation and table screens get their own layout inside the staff application (`provideZorro`, same tokens and components) with touch targets of at least 44 px; `DESIGN.md` gains a POS section and approved references before any screen is built; navigation entries appear per increment | Building POS screens in the compact staff scale: fails NFR-03 on tablets; a separate application: duplicates session and shell | 06.1 (screens) | Proposed; [POS design requirements](discovery/w8-pos-design-requirements.md) await approval |
| PTD-14 | Receipts print from the browser with an 80 mm print template first; a direct or agent-based path only after printer discovery shows it is needed (roadmap section 6) | Committing to WebUSB or a print agent before knowing the devices | 06.7 | Proposed; [ADR 0019](adr/0019-receipt-printing.md), which waits for a test print |
| PTD-15 | Provider notifications reach the server on one dedicated path with its own authentication, exposed publicly only for that path; if no public path is approved, scheduled provider queries are the only confirmation channel | Exposing the whole application publicly for the sake of one endpoint | 06.6c | Proposed; [ADR 0018](adr/0018-qr-payment-provider.md), which waits for the owner's provider choice |
| PTD-16 | Named service actors for the payment gateway and for scheduled jobs, like the existing BFF and maintenance actors; their commands have explicit authorizers that accept only that actor | Running system work as an administrator user: breaks attribution | 06.6c | Proposed; [ADR 0018](adr/0018-qr-payment-provider.md), which waits for the owner's provider choice |
| PTD-17 | Orders use the existing optimistic concurrency: edits and state changes of a line carry its expected version; adding a line takes the order's row lock without an expected version so two tablets can add to one table's order | Expected version on every command: frequent false conflicts at busy tables | 06.5 | Proposed |
| PTD-18 | Role templates are documented and created by an administrator with the existing role screens; no roles are seeded by a migration | A seeding command in `vietstar-admin`: possible later if several installations need it | — | Proposed |
| PTD-19 | The epic is Phase 06 with increments 06.0 to 06.9; 06.1 is a first vertical slice | Another number if the owner assigns Phase 06 elsewhere | 06.0 | **Approved** 2026-12-18, including the revised sequence (second review) |
| PTD-20 | Closing a shift stores its totals and handover list as a snapshot in the closing transaction; later events are shown beside it, never merged into it | Recomputing a closed shift on every read: later events would change what a closed shift shows | 06.6a | Proposed |

## Open questions

| ID | Question | Why it matters | Recommendation or default | Blocks |
| --- | --- | --- | --- | --- |
| OQ-01 | Which QR payment provider and which receiving bank account; what is the business's legal form for a merchant contract? | Decides notification authentication, reconciliation, refunds, fees and testing (roadmap section 5) | Run DISC-01 with two or three candidates; decide by ADR | 06.6c, 06.6b |
| OQ-02 | Which thermal printer, interface and paper width; which POS devices, operating systems and browsers? | Decides whether browser printing is enough (roadmap section 6) | Start with browser printing on the main counter device | 06.7 |
| OQ-03 | Where will the system run for daily shop use, and what availability is expected? Today the only instance is DEMO on the owner's laptop, reachable through Tailscale | A shop cannot sell if the laptop is off; provider notifications need a public address | A production environment is a separate owner decision and project; this epic deploys nothing | Go-live |
| OQ-04 | Expected orders per day, concurrent devices and menu size | Sizes NFR-01, polling and report queries | Assumed: 500 orders a day, 4 devices, 200 items per branch | — |
| OQ-05 | Does any branch serve past midnight? | A calendar-day business date would split one evening | Calendar day (PBD-32) unless answered yes | 06.8 |
| OQ-06 | Exact meaning of "buy 3 get 1": is the fourth drink free (four in the order, three paid), does it repeat for eight, are toppings on the free drink free, may the free drink be a different eligible item? | Decides the parameters of the promotion type | Four in the order, one free; repeats; cheapest eligible unit; toppings charged (PBD-27) | 06.7 |
| OQ-07 | Should a branch manager assign roles to their own staff? | Identity permissions are Global today | Not in the MVP; the Owner or an administrator assigns | — |
| OQ-08 | How far back may receipts and waste be dated, and may opening stock be corrected after go-live? | Late entries do not recalculate costs (BR-POS-059) | Any past time, never the future; corrections by adjustment | 06.4 |
| OQ-09 | Which staff enrol a second factor, on whose devices, and how is a lost device handled during service? | Refunds stop if nobody at the counter can step up | Enrol every holder of the refund permission before go-live; recovery by an administrator in Keycloak; at least two refund-capable people per shift | 06.6b |
| OQ-10 | Should stock alerts and large discrepancies also be sent outside the application (e-mail, chat)? | No notification channel exists | In-application only (PBD-13) | — |
| OQ-11 | Do the shop's sales fall under electronic invoice rules for cash-register sales, and must receipts show tax? | Legal exposure; out of this epic's scope by CBD-20, but it can change receipt content and go-live | Legal evaluation by the owner before go-live; receipts never present themselves as tax invoices | Go-live |
| OQ-12 | How are delivery orders that arrive and are paid through delivery platforms recorded, given that payment methods are exactly cash and QR? | Such orders would stay "unpaid" or be recorded with a wrong method | Owner decision; options: keep them out of the POS, or add a third settlement type in a later change (it would change CBD-12) | Go-live |
| OQ-13 | Who prepares the go-live data: menu, recipes, ingredients, thresholds, roles, opening stock with unit costs? | Wrong recipes or opening stock make stock and cost wrong from the first day | A checklist and a supervised opening count in 06.9 | Go-live |
| OQ-14 | How long must orders, payments, movements and audit records be kept? | Storage and backup size; possible legal retention | Keep everything; no deletion job in the MVP | — |

## Deferred capabilities

Not in the MVP (CBD-24). None is implemented in part, shown as a control or prepared by speculative infrastructure. Where the current design leaves a natural extension point, it is named; nothing is built for it.

| ID | Capability | Note |
| --- | --- | --- |
| DEF-01 | CRM and customer master records | Orders carry an optional label only (BR-POS-072) |
| DEF-02 | Customer loyalty and points | — |
| DEF-03 | Complex customer profiling | — |
| DEF-04 | Mixed payment methods | One method per payment (BR-POS-096) |
| DEF-05 | Complex bill splitting | Separate orders instead (BR-POS-093) |
| DEF-06 | Table merging and table transfer | BR-POS-094 |
| DEF-07 | Supplier management | Receipts carry an optional free-text reference |
| DEF-08 | Supplier payable accounting | — |
| DEF-09 | Purchase order management | — |
| DEF-10 | Ingredient lot tracking | BR-POS-030 |
| DEF-11 | Expiration-date tracking | Physical checks stay an operational responsibility |
| DEF-12 | Operating expense management | Hence no net profit (BR-POS-197) |
| DEF-13 | Payroll | — |
| DEF-14 | Full accounting or general ledger | — |
| DEF-15 | Net profit accounting | — |
| DEF-16 | Electronic tax invoice integrations | See OQ-11 |
| DEF-17 | Inter-branch inventory transfer | BR-POS-057; two adjustments are not a substitute and must not be used as one |
| DEF-18 | Full delivery dispatch management | Delivery is a service mode only |
| DEF-19 | Offline-first POS and synchronization | NFR-17 defines behaviour without it |
| DEF-20 | Kitchen display system | The active-orders view (US-POS-036) is a staff list, not a kitchen display |
| DEF-21 | Kitchen receipt printing | — |
| DEF-22 | Multi-tenant SaaS architecture | BR-POS-002 |
| DEF-23 | Manual discounts and price overrides | PBD-34 |
| DEF-24 | Several cash drawers per branch | PBD-16 |
| DEF-25 | Notifications outside the application | PBD-13 |
| DEF-26 | Server streaming for live order updates | PTD-12 |
