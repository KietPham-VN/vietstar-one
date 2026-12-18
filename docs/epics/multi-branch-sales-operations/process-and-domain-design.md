# EPIC-POS-001 — Business process and domain design

**Status** Proposed; revision 2 of 2026-12-18 after the owner's first review. Design specification, not a database schema or an API contract: names of entities, states and permissions are proposals to be fixed in the ADRs and pull requests of each increment. Business rules (`BR-POS-*`) and invariants (`INV-*`) are defined in the [epic specification](epic-specification.md); decisions in the [decision register](decision-register.md).

## 1. End-to-end processes

### 1.1 Counter sale, payment before preparation

```mermaid
flowchart TD
    A[Staff signed in individually] --> B{Open shift at the branch?}
    B -- no --> B1[Open shift with counted cash]
    B -- yes, not joined --> B2[Join shift]
    B1 --> C
    B2 --> C
    B -- yes, joined --> C[Create order: takeaway, delivery or dine-in]
    C --> D[Add items, sizes, modifiers, notes]
    D --> E[Server prices the order and applies the best promotion]
    E --> F{Payment method}
    F -- cash --> G[Enter amount received, confirm]
    G --> H[Payment succeeded + cash ledger entry]
    F -- QR --> I[Create payment request, show QR]
    I --> J{Verified transfer for the reference and amount?}
    J -- yes --> K[Payment succeeded]
    J -- expired or canceled --> D
    J -- mismatch --> R[Reconciliation queue]
    H --> L[Start preparation: ingredients deducted once]
    K --> L
    L --> M[Prepared] --> N[Served or handed over]
    H -.-> P[Print receipt, outside the payment transaction]
    K -.-> P
```

With quick service on (BR-POS-086) the step from payment to "start preparation" happens in the payment's transaction, and one action records prepared and served.

### 1.2 Table service, payment after service

```mermaid
flowchart TD
    A[Create dine-in order for a table] --> B[Add items]
    B --> C[Start preparation: ingredients deducted]
    C --> D[Prepared] --> E[Served, order still unpaid]
    E --> F{More items?}
    F -- yes --> B
    F -- no --> G{Customer pays in this shift?}
    G -- yes --> H[Cash or QR payment for the current total]
    G -- no, shift closes --> I[Listed in the handover of the closing shift]
    I --> J[Next shift collects: payment belongs to the collecting cashier and shift]
    H --> K[Order paid, table freed when all its orders are settled]
    J --> K
    E -- never paid --> W[Write-off with permission and reason]
```

### 1.3 Stock in, production and correction

```mermaid
flowchart LR
    O[Opening stock] --> L[(Stock ledger, append-only)]
    R[Receipt with unit cost] --> L
    P[Production batch] -- consumes inputs --> L
    P -- adds semi-finished output with rolled-up cost --> L
    S[Preparation start of an order line] -- sale consumption --> L
    W[Waste or spoilage] --> L
    A[Manual adjustment with reason] --> L
    C[Stock count: counted versus theoretical] -- count adjustment for each difference --> L
    L --> B[Balance and average cost per branch and ingredient]
    B --> T{At or below threshold, or below zero?}
    T -- yes --> AL[Open or update stock alert]
    T -- no --> AC[Close open alert]
```

### 1.4 QR payment confirmation

```mermaid
sequenceDiagram
    participant POS as POS (browser)
    participant S as Server
    participant DB as PostgreSQL
    participant PV as Payment provider
    participant W as Worker
    POS->>S: StartQrPayment(order, idempotency key)
    S->>DB: payment pending, reference, amount, expiry (commit)
    S->>PV: create request keyed by our reference (only if the provider needs it)
    S-->>POS: QR content, expiry
    POS->>S: poll payment status
    PV->>S: notification (signature, provider transaction id, reference, amount)
    S->>S: verify authenticity
    S->>DB: one transaction: record notification (unique provider transaction id), match reference, amount and account, payment succeeded, order paid, audit
    S-->>PV: acknowledged
    POS->>S: poll payment status
    S-->>POS: paid
    W->>PV: scheduled check of pending requests (lost notification, expiry)
    W->>DB: same confirmation command, same unique key
```

### 1.5 Refund with step-up authentication

```mermaid
sequenceDiagram
    participant U as Employee (POS)
    participant S as Server (BFF)
    participant KC as Keycloak
    participant DB as PostgreSQL
    U->>S: CreateRefund(payment, reason, idempotency key)
    S->>DB: authorize: refund permission at the branch
    alt no permission
        S-->>U: permission denied
    else permission, no fresh step-up on the session
        S-->>U: step_up_required
        U->>S: GET step-up endpoint (return address = the order)
        S->>KC: authorization request asking for the second-factor level and a fresh authentication
        KC->>U: authenticator code prompt (Keycloak page)
        U->>KC: one-time code
        KC->>S: callback with code, ID token states the level reached
        S->>DB: store step-up time and level on the application session
        S-->>U: back to the order
        U->>S: CreateRefund again
    end
    S->>DB: one transaction: lock payment, check refundable amount, refund record, cash ledger entry (cash) or pending (provider), audit
    S-->>U: refund succeeded or pending
```

### 1.6 What each event feeds in the reports

The five reporting bases of the epic specification (section 9, PBD-31). Creating an order books it; only serving a line makes a sale.

```mermaid
flowchart LR
    OC[Order created] --> B1[Basis 1: order booking]
    PST[Preparation started] --> B5[Basis 5: consumption movement and its cost]
    LS[Line served] --> B2[Basis 2: fulfilled sale]
    PS[Payment succeeded] --> B3[Basis 3: collection]
    RS[Refund succeeded] --> B4[Basis 4: refund]
    B4 --> Q{Refunded line was served?}
    Q -- yes --> SR[Sales refund: reduces net sales]
    Q -- no, it was canceled --> RP[Returned prepayment: sales unchanged]
    LC[Line canceled after preparation began] --> WA[Preparation waste: cost, never a sale]
```

### 1.7 Choosing the refund channel

The channel follows the original payment method (PBD-22, BR-POS-123, 210). Every path needs the refund permission, step-up authentication and a reason, and none needs a second person's approval.

```mermaid
flowchart TD
    A[Refund requested: permission, step-up, reason, lines served or canceled] --> B{Original payment method}
    B -- cash --> C[Cash refund: succeeded, cash ledger entry]
    B -- QR --> D{Provider can refund this payment?}
    D -- yes --> E[Provider refund: pending until the provider's outcome]
    E -- confirmed --> S[Succeeded]
    E -- failed --> F[Failed, shown as failed]
    F --> G
    D -- no --> G[Manual bank transfer: pending]
    G -- confirmed with bank reference, reconcile permission, step-up --> S
    B -- QR, exception --> X{Cash-for-QR permission and exception reason?}
    X -- yes --> Y[Cash refund flagged as an exception: cash ledger entry, shown apart in reports]
    X -- no --> Z[Refused]
```

## 2. Order fulfillment lifecycle

Fulfillment is tracked per order line (BR-POS-074); the order's status is derived (BR-POS-075).

```mermaid
stateDiagram-v2
    [*] --> Created: line added
    Created --> Preparing: start preparation (consumption recorded)
    Created --> Canceled: cancel (no consumption)
    Preparing --> Prepared: mark prepared
    Preparing --> Canceled: cancel (preparation waste)
    Prepared --> Served: mark served or handed over
    Prepared --> Canceled: cancel (preparation waste)
    Served --> [*]
    Canceled --> [*]
```

| From | Action | To | Permission | Preconditions | Effects in the same transaction |
| --- | --- | --- | --- | --- | --- |
| — | Add line | Created | `orders.create` | Order unpaid, not canceled, no payment pending; variant sellable (BR-POS-015, 079) | Line with price snapshot; order repriced; audit |
| Created | Edit or remove line | Created / Canceled | `orders.create` | Pricing not frozen (BR-POS-076) | Order repriced; audit |
| Created | Start preparation | Preparing | `orders.prepare` | — (payment is not a precondition) | Recipe resolved; consumption movements; balances, costs, alerts; audit |
| Created | Cancel | Canceled | `orders.cancel` | Reason | Order repriced if unpaid; audit |
| Preparing | Mark prepared | Prepared | `orders.prepare` | — | Audit |
| Preparing, Prepared | Cancel | Canceled | `orders.cancel` | Reason | Line classified as preparation waste; no stock movement; order repriced if unpaid; audit |
| Prepared | Mark served | Served | `orders.prepare` | — | Served time and its business date stored: the line becomes a fulfilled sale (BR-POS-211); audit |
| Served | Cancel | — | — | Not allowed (BR-POS-074); refund instead | — |

Permission names in this and the following tables omit the `operations.` prefix. All actions on an order need an open shift in which the user participates (BR-POS-069).

## 3. Payment lifecycle

Two levels: the status of one payment attempt, and the payment status of the order derived from its attempts and refunds.

```mermaid
stateDiagram-v2
    [*] --> Pending: QR request created
    [*] --> Succeeded: cash confirmed
    Pending --> Succeeded: verified transfer matches
    Pending --> Expired: expiry time passed, no verified transfer
    Pending --> Canceled: cashier cancels the request
    Pending --> Failed: provider reports failure
    Expired --> Succeeded: verified late transfer, order still unpaid, same amount
    Succeeded --> [*]
    Canceled --> [*]
    Failed --> [*]
```

| Payment attempt | Action | Result | Who | Preconditions |
| --- | --- | --- | --- | --- |
| — | Confirm cash | Succeeded | `payments.collect` | Order has a payable total, no pending or succeeded payment (BR-POS-097); received ≥ payable |
| — | Start QR | Pending | `payments.collect` | As above; provider reachable when it must create the request |
| Pending | Verified matching notification or provider query | Succeeded | System actor | Reference, amount and account match (BR-POS-104) |
| Pending | Expiry | Expired | System actor | Expiry passed and no verified transfer is known; the provider is asked first where it offers a status query (BR-POS-107) |
| Pending | Cancel request | Canceled | `payments.collect` | — |
| Expired | Verified late transfer | Succeeded | System actor | Order unpaid and total equals the transfer (BR-POS-106); otherwise an unallocated receipt |
| Canceled, or order paid otherwise | Verified late transfer | Unallocated receipt | System actor | Listed in the reconciliation queue (BR-POS-106) |
| Any | Mismatched amount or unknown reference | Reconciliation item | System actor | BR-POS-104 |

| Order payment status | Meaning | Allowed next |
| --- | --- | --- |
| Unpaid | No pending or succeeded payment | Start cash or QR payment; edit; cancel |
| Payment pending | One QR request pending; pricing frozen | Succeeded → Paid; expired, canceled or failed → Unpaid |
| Paid | One succeeded payment, nothing refunded | Refund; cancel (refund due) |
| Refund pending | A refund is pending at the provider or as a manual transfer | Succeeded → Refunded or Partially refunded; failed → back to the status before, with the failure shown |
| Partially refunded | Succeeded refunds below the payment amount | Further refunds up to the remainder |
| Refunded | Succeeded refunds equal the payment amount | None |
| Uncollected | Served order written off (BR-POS-088) | None |

"Payment failed or expired" is a state of the attempt, kept in the order's payment history; the order itself returns to unpaid so another attempt can be made.

## 4. Refund lifecycle

```mermaid
stateDiagram-v2
    [*] --> Succeeded: cash refund recorded
    [*] --> Pending: sent to provider, or manual bank transfer awaiting confirmation
    Pending --> Succeeded: provider confirms / authorized user confirms the transfer with its bank reference
    Pending --> Failed: provider reports failure / manual transfer abandoned with reason
    Failed --> [*]
    Succeeded --> [*]
```

| Action | Result | Who | Preconditions | Effects |
| --- | --- | --- | --- | --- |
| Create cash refund | Succeeded | `refunds.create` + fresh step-up | Cash payment succeeded, within the refund period, amount ≤ refundable; the lines covered are served or canceled (BR-POS-209); open shift, user participates | Refund record with its amount per line, cash ledger entry, order payment status, audit — one transaction |
| Create provider refund | Pending | `refunds.create` + fresh step-up | QR payment; the provider can refund it; otherwise as above without the shift conditions | Refund record pending; request to the provider keyed by the refund identifier after commit |
| Provider outcome | Succeeded or Failed | System actor | Refund pending | Status, provider reference, order payment status, audit |
| Create manual transfer refund | Pending | `refunds.create` + fresh step-up | QR payment; the provider cannot refund it, or its refund failed (BR-POS-123) | Refund record pending |
| Create cash refund of a QR payment (exception) | Succeeded | `refunds.create` + `refunds.cash_for_qr` + fresh step-up | QR payment; exception reason beside the refund reason; the conditions of a cash refund (BR-POS-210) | As a cash refund, with the exception marker and reason; shown apart in the shift and collections reports |
| Confirm manual transfer | Succeeded | `payments.reconcile` + fresh step-up | Bank reference | Status, audit |
| New attempt after failure | New refund | As create | Failed refund exists | New record linked to the failed one |

A refund never changes fulfillment or stock (BR-POS-127). Its amount for a set of lines is given by BR-POS-126: the sum of their net amounts as frozen at payment; nothing that remains is repriced, and a refund that leaves a promotion unearned is flagged (BR-POS-213).

## 5. Shift lifecycle

```mermaid
stateDiagram-v2
    [*] --> Open: open with counted opening cash
    Open --> Open: join, sales, cash refunds, cash additions and removals
    Open --> Closed: close with counted cash (no QR request pending)
    Closed --> [*]
```

| Action | Who | Preconditions | Effects |
| --- | --- | --- | --- |
| Open | `shifts.open` | No open shift at the branch (INV-08) | Shift, opening ledger entry, first participant, difference to the previous closing count, audit |
| Join | `shifts.join` | Shift open | Participant record, audit |
| Cash addition or removal | `shifts.cash_adjust` | Shift open, participant, reason | Ledger entry, audit |
| Close | `shifts.close` | Shift open, participant or branch manager; no pending QR request; unpaid orders and unfinished preparation acknowledged; note when the discrepancy is not zero | Counted, expected and discrepancy stored; totals snapshot; handover list; shift closed; audit |
| Any change to a closed shift | — | Not allowed (BR-POS-141, 149) | — |

### Closing and handover rules

| Situation at closing | Rule |
| --- | --- |
| QR payment request pending | Closing is refused until each request has succeeded, expired or been canceled (BR-POS-140). The cashier can always cancel a request; a transfer that still arrives is handled by BR-POS-106 |
| Unpaid order (payment after service) | Closing is allowed after acknowledgement. The order stays open at the branch and is listed in the handover; whoever collects it later owns the collection (BR-POS-143) |
| Paid order with unfinished preparation | Closing is allowed after acknowledgement. The collection stays with the closing shift; preparing it later has no financial effect (BR-POS-144) |
| Refund pending at the provider | Closing is allowed; QR refunds never touch the drawer (BR-POS-111) |
| Verified transfer arriving after closing | Recorded with its real time; attributed to the shift open when it is confirmed, or to none; the closed shift's stored totals do not change and its report lists the event (BR-POS-110, 141) |
| Cash refund of an order from a closed shift | Belongs to the shift in which the refund is paid (BR-POS-121) |
| No next shift opened | The handover list stays readable on the closed shift and in the branch's unpaid orders |

## 6. Inventory and production lifecycle

Stock has no state machine: its lifecycle is the ledger. Documents that write to it have simple states.

| Document | States | Posting effect |
| --- | --- | --- |
| Opening stock, receipt, adjustment, waste | Posted (immutable) | One movement each; balance, average cost, alert |
| Receipt reversal | Posted | One reversing movement referring to the receipt |
| Stock count | Draft → Posted (immutable) | One count-adjustment movement per difference, computed against the balance at posting |
| Production batch | Posted (immutable) | Input movements, one output movement, rolled-up cost, yield variance |
| Recipe (sale, modifier, production) | Draft → Published version (immutable) → Superseded | No stock effect |
| Stock alert | Open → Closed (automatic) | — |

Costing on each movement (BR-POS-173 to 185), with `q` the balance before, `a` the average before. The rows for a balance at or below zero show the proposed direction of PBD-14; they follow the result of DISC-04 ([costing analysis](discovery/w6-inventory-costing.md)) and stay proposals until ADR 0016 is accepted:

| Movement | Balance | Cost stored on the movement | Average afterwards |
| --- | --- | --- | --- |
| Receipt of `r` at unit cost `c`, `q` > 0 | `q + r` | `r × c` | `(q × a + r × c) ÷ (q + r)` |
| Receipt of `r` at `c`, `q` ≤ 0 | `q + r` | `r × c`; plus, on the same movement, a cost variance of `min(r, −q) × c` less the same share of the shortage's provisional value; earlier movements do not change | `c` |
| Issue of `x`, `q` ≥ `x` | `q − x` | `x × a`, final | `a` |
| Issue of `x`, `q` < `x` | `q − x` | `max(q, 0) × a` final + the rest × last known average, provisional (or uncosted when no cost is known) | `a` |
| Production output of `p` with input cost `C` | as receipt | `C` (provisional when an input was) | as a receipt at `C ÷ p` |
| Gain from adjustment or count | `q + g` | `g × a` (last known average when `q` ≤ 0) | `a` |
| Cost adjustment | unchanged | Signed amount, dated now | recalculated from the adjusted value, positive balances only |

## 7. Conceptual domain model

```mermaid
erDiagram
    BRANCH ||--o{ BRANCH_MENU_ITEM : lists
    BRANCH ||--o{ DINING_TABLE : has
    BRANCH ||--o{ SHIFT : runs
    BRANCH ||--o{ ORDER : owns
    BRANCH ||--o{ STOCK_BALANCE : holds
    BRANCH ||--o{ STOCK_MOVEMENT : records
    BRANCH ||--o{ PRODUCTION_BATCH : records
    BRANCH ||--o{ STOCK_COUNT : records

    MENU_CATEGORY ||--o{ MENU_ITEM : groups
    MENU_ITEM ||--|{ MENU_VARIANT : "sold as"
    MENU_ITEM }o--o{ MODIFIER_GROUP : offers
    MODIFIER_GROUP ||--|{ MODIFIER : contains
    MENU_ITEM ||--o{ BRANCH_MENU_ITEM : "listed at"
    BRANCH_MENU_ITEM ||--o{ BRANCH_VARIANT_PRICE : overrides

    INGREDIENT ||--o{ PACK_UNIT : "may be entered in"
    INGREDIENT ||--o{ STOCK_BALANCE : "balance of"
    INGREDIENT ||--o{ STOCK_MOVEMENT : "moved as"
    INGREDIENT ||--o{ STOCK_THRESHOLD : "minimum for"
    INGREDIENT ||--o{ STOCK_ALERT : "alert for"

    RECIPE ||--|{ RECIPE_VERSION : "versioned as"
    RECIPE_VERSION ||--|{ RECIPE_LINE : contains
    RECIPE_LINE }o--|| INGREDIENT : uses
    MENU_VARIANT ||--o{ RECIPE : "sale recipe (company or branch)"
    MODIFIER ||--o{ RECIPE : "modifier recipe"
    INGREDIENT ||--o{ RECIPE : "production recipe (semi-finished)"
    PRODUCTION_BATCH }o--|| RECIPE_VERSION : follows
    PRODUCTION_BATCH ||--|{ STOCK_MOVEMENT : produces

    SHIFT ||--|{ SHIFT_PARTICIPANT : includes
    SHIFT ||--|{ CASH_LEDGER_ENTRY : records
    SHIFT ||--o{ ORDER : "created in"
    SHIFT ||--o{ PAYMENT : "collected in"

    DINING_TABLE ||--o{ ORDER : seats
    ORDER ||--|{ ORDER_LINE : contains
    ORDER_LINE ||--o{ ORDER_LINE_MODIFIER : "with"
    ORDER_LINE ||--o{ STOCK_MOVEMENT : "consumed by"
    ORDER ||--o| APPLIED_PROMOTION : "priced with"
    PROMOTION ||--|{ PROMOTION_VERSION : "versioned as"
    APPLIED_PROMOTION }o--|| PROMOTION_VERSION : snapshot

    ORDER ||--o{ PAYMENT : "paid by"
    PAYMENT ||--o{ REFUND : "refunded by"
    PAYMENT ||--o| CASH_LEDGER_ENTRY : "cash sale"
    REFUND ||--o| CASH_LEDGER_ENTRY : "cash refund"
    PAYMENT_NOTIFICATION }o--o| PAYMENT : "matched to"
    ORDER ||--o{ RECEIPT_PRINT : "printed as"
    STOCK_COUNT ||--|{ STOCK_COUNT_LINE : contains
```

Entity notes (attributes are indicative):

| Entity | Key content | Notes |
| --- | --- | --- |
| Branch | code, name, address, time zone, settings, active, version | Target of the PBAC branch scope |
| Menu category, item, variant, modifier group, modifier | names, order, active, default price per variant and modifier | Company master; no link to `catalog_*` (BR-POS-013) |
| Branch menu item, branch variant price | listed, sold out, price override | Absence of a price row means the default applies (BR-POS-011) |
| Ingredient, pack unit | name, kind, base unit, category label; unit name and factor | — |
| Recipe, recipe version, recipe line | subject (variant, modifier or semi-finished ingredient), scope (company or branch); version number, published at, theoretical yield for production; ingredient, quantity, service-mode applicability | Versions immutable (BR-POS-032) |
| Stock movement | branch, ingredient, signed quantity, type, source type and identifiers, recipe version, entered unit and factor, unit cost, cost amount, cost status (final, provisional), covered quantity and cost variance on a receipt into a shortage, reason, actor, business time, recording time | Append-only (INV-02); unique per source line, ingredient and type |
| Stock balance | branch, ingredient, quantity, stock value (the average is value ÷ quantity), last known unit cost, provisional value of the outstanding shortage, version | Updated with each movement (INV-03) |
| Stock threshold, stock alert | minimum quantity; kind (low, negative), opened, closed | — |
| Stock count, count line | status, counted by, posted by; ingredient, counted, theoretical at posting, difference | — |
| Production batch | recipe version, batches, actual inputs, actual output, theoretical output, yield variance, total cost | — |
| Shift, participant, cash ledger entry | branch, status, opened and closed by and at, opening cash, counted cash, expected cash, discrepancy, note, totals snapshot, handover snapshot; user, joined at; type, signed amount, reference, actor, reason | Ledger append-only |
| Dining table | branch, identifier, active | Occupancy derived |
| Order | branch, number, ticket number, business date, service mode, table, label, creation shift, created by, fulfillment status (derived, stored for filtering), payment status, totals, pricing frozen flag, version | — |
| Order line, line modifier | item, variant and modifier identifiers and names, unit prices, quantity, note, discount, fulfillment status with user and time per transition, business date served, waste flag, recipe version used, version | Price snapshot (BR-POS-017) |
| Promotion, promotion version, applied promotion | name, priority, active; type and parameters, conditions; version reference, terms snapshot, discount per line | — |
| Payment | order, method, amount, status, status history, cashier, collection shift, received and change (cash), reference, expiry, provider transaction identifier and time (QR), manual reconciliation marker | At most one pending or succeeded per order (INV-05) |
| Payment notification | provider, provider transaction identifier (unique), reference, amount, account, received at, authentication result, processing outcome, matched payment | The inbox of provider events; unmatched rows are the reconciliation queue |
| Refund | payment, amount, amount per covered line, channel (cash, provider, manual transfer), cash-for-QR exception marker and reason, status, reason, actor, shift (cash), provider or bank reference, linked failed refund | Σ ≤ payment amount (INV-06) |
| Receipt print | order, kind (original, reprint), user, time | — |

## 8. State invariants

The invariants `INV-01` to `INV-13` of the epic specification, with the mechanism proposed to guarantee each:

| Invariant | Mechanism |
| --- | --- |
| INV-01 one branch per row | `branch_id` not null on every operational table; set by the handler from the parent row, never from client input alone; composite foreign keys where a child refers to a parent of the same branch |
| INV-02 append-only records | No update or delete statement for these tables in the module (architecture test); status changes of payments and refunds are rows of a history table |
| INV-03 balance = Σ movements | Balance row locked `FOR UPDATE` and updated in the movement's transaction; rows locked in ingredient-identifier order to avoid deadlocks; consistency check command |
| INV-04 consumption exactly once | Line state check under the order row lock, plus a unique constraint on (source line, ingredient, movement type), plus the command receipt |
| INV-05 one active payment | Partial unique index on the order for payments in pending or succeeded |
| INV-06 refunds ≤ payment | Payment row locked `FOR UPDATE` before the sum is checked |
| INV-07 one effect per provider transaction | Unique constraint on (provider, provider transaction identifier) in the notification table; the insert decides whether the effect runs |
| INV-08 one open shift | Partial unique index on the branch for shifts with status open |
| INV-09 ledger completeness | The cash payment or cash refund and its ledger entry are written by the same handler in one transaction; unique constraint on the ledger's reference |
| INV-10 totals and one promotion | Totals recomputed on the server in every pricing; check constraints for non-negative amounts; one applied-promotion row per order |
| INV-11 acyclic production recipes | Graph check when a production recipe version is published, under an advisory lock on the recipe graph |
| INV-12 closing snapshot | Totals computed and stored by the closing command in its transaction |
| INV-13 branch isolation | Authorizer per request with the branch scope; list queries filtered by `AllowedScopes` in SQL; isolation test over every query |

## 9. Transactional boundaries

Everything in the left column commits or rolls back as one command transaction of the existing pipeline (authorize, receipt, handler, outbox, audit). Nothing in it calls an external system.

| Atomic (one command transaction) | Why |
| --- | --- |
| Start preparation: line state + all consumption movements + balances + average cost + alerts + audit | Exactly-once consumption (BR-POS-054, 077) |
| Cash payment: payment + order payment status + cash ledger entry + (quick service) preparation start + audit | Drawer and sales cannot diverge (BR-POS-099) |
| QR confirmation: notification record + payment status + order payment status + audit | One effect per provider transaction (BR-POS-105) |
| Refund: refund record + payment's refundable check + cash ledger entry (cash) + order payment status + audit | No double refund (BR-POS-120) |
| Shift close: counted, expected, discrepancy, snapshot, status + audit | Closed shift is consistent (BR-POS-138) |
| Production batch: input movements + output movement + cost + audit | No half batch (BR-POS-062) |
| Stock count posting: all count adjustments + count status + audit | One correction per count (BR-POS-052) |
| Order edit: line change + repricing + applied promotion + audit | Total always matches lines (INV-10) |
| Receipt, adjustment, waste, opening stock: movement + balance + cost + alert + audit | Ledger integrity (BR-POS-042) |

| Asynchronous or outside the transaction | Mechanism | Duplicate safety |
| --- | --- | --- |
| Creating a payment request at a provider that requires it | Payment committed as pending first; provider call after commit, keyed by our reference; result stored by a second command | Provider-side idempotency on our reference; a request that could not be created is canceled |
| Sending a refund to the provider | Refund committed as pending first; provider call after commit or by an outbox consumer, keyed by the refund identifier | Provider-side idempotency; outcome applied by a command guarded by refund status |
| Receiving provider notifications | Anonymous HTTP endpoint verifies authenticity, then sends one Mediator command under a service actor | Unique provider transaction identifier (INV-07) |
| Expiry and reconciliation of pending payments | Worker housekeeping task on a schedule | Same confirmation and expiry commands, guarded by payment status |
| Receipt printing | Browser, after the response | A print record is a log entry; it has no financial effect |
| Order board refresh on other devices | Polling of a branch revision or list (PTD-12) | Read-only |
| Reports | Queries on the transaction tables in the read-only query snapshot (PTD-11) | Read-only |

The outbox carries no financial or inventory effect in this design. Events such as `operations.order.paid` may be recorded for future subscribers, as the catalog does today, but no consumer of this epic changes money or stock (NFR-08).

## 10. Proposed module responsibilities

One new module, `Vietstar.Operations`, beside `Vietstar.Identity` and `Vietstar.Catalog` (PTD-01). The nine candidate boundaries of the brief become areas (folders and namespaces) inside it, because the rules that matter most cross them inside one transaction and modules may not reference each other.

| Area | Owns | Uses from other areas |
| --- | --- | --- |
| Branches | Branch registry, settings, tables; the branch scope registry for PBAC | — |
| Menu | Categories, items, variants, modifiers, branch listing and prices | Branches |
| Inventory | Ingredients, units, ledger, balances, costing, thresholds, alerts, counts, waste | Branches |
| Recipes and production | Recipe versions, resolution, production batches | Menu (subjects), Inventory (movements) |
| Sales | Orders, lines, fulfillment, pricing | Menu (prices), Recipes (resolution), Inventory (consumption), Shifts, Promotions |
| Payments | Payments, refunds, notifications, reconciliation, provider port | Sales, Shifts (cash ledger) |
| Shifts | Shifts, participants, cash ledger, closing | Branches |
| Promotions | Promotion versions and evaluation | Menu |
| Reporting | Read-only queries and the consistency check | All (reads) |

| Existing component | Change |
| --- | --- |
| `Vietstar.Application` | Branch-scope helpers for authorizers and list filters; a decimal quantity and cost type; the scope-registry contract if it has to move so that a module other than Identity can implement it (PTD-02) |
| `Vietstar.Identity` | Accepts `Branch` scopes validated by the registry; application session gains step-up time and level; nothing else |
| `Vietstar.Database` | `AuditLog` gains optional branch, reason, outcome and before/after detail (PTD-07) |
| `Vietstar.Server` | Step-up endpoint and callback handling; provider notification endpoint; composition of the new module |
| `Vietstar.Worker` | Housekeeping tasks for payment expiry and reconciliation; consumers only if a provider call is routed through the outbox |
| `Vietstar.Transport.Grpc`, `contracts/proto` | New services in `vietstar.operations.v1` |
| `Vietstar.Catalog` | None |
| `apps/web` | New staff feature areas and a POS layout; new permissions in `core/identity/permissions.ts`, routes in `staff.routes.ts` and `core/routing/staff-routes.ts`, navigation entries as each increment ships |
| `infra/keycloak/realm` | Second-factor step-up flow and required enrolment for refund-capable staff (owner approval) |

## 11. Authorization and permission matrix

Permissions follow the existing convention `<module>.<resource>.<action>` and join the central catalog through the permission sync. "Scope" is the narrowest scope at which the permission is meaningful: a Global grant always covers every branch (BR-POS-003).

| Permission | Allows | Scope |
| --- | --- | --- |
| `operations.branches.read` | See branches | Branch |
| `operations.branches.manage` | Create, edit, deactivate branches | Global |
| `operations.branch_settings.update` | Branch operating settings | Branch |
| `operations.tables.manage` | Tables of a branch | Branch |
| `operations.menu.read` | Read menu master and branch menu | Branch |
| `operations.menu.manage` | Menu master, modifiers, default prices | Global |
| `operations.branch_menu.manage` | Branch listing, sold-out mark, branch prices | Branch |
| `operations.ingredients.read` | Read ingredients and units | Branch |
| `operations.ingredients.manage` | Ingredient master and pack units | Global |
| `operations.recipes.read` | Read recipes | Branch |
| `operations.recipes.manage` | Company recipes (Global) or branch recipes (Branch) | Global or Branch |
| `operations.stock.read` | Balances, movements, alerts, counts, batches | Branch |
| `operations.stock.receive` | Opening stock, receipts, receipt reversal | Branch |
| `operations.stock.adjust` | Manual adjustments | Branch |
| `operations.stock.count` | Stock counts | Branch |
| `operations.stock.waste` | Waste and spoilage | Branch |
| `operations.stock.set_thresholds` | Minimum thresholds | Branch |
| `operations.stock.cost_adjust` | Cost adjustments | Branch |
| `operations.production.record` | Production batches | Branch |
| `operations.orders.read` | Orders, active-order view, receipts and reprints | Branch |
| `operations.orders.create` | Create and edit orders and lines | Branch |
| `operations.orders.prepare` | Start preparation, prepared, served | Branch |
| `operations.orders.cancel` | Cancel lines and orders | Branch |
| `operations.orders.write_off` | Write off unpaid served orders | Branch |
| `operations.payments.read` | Payments, refunds, reconciliation queue (read) | Branch |
| `operations.payments.collect` | Cash and QR payments, cancel a QR request | Branch |
| `operations.payments.reconcile` | Resolve queue items, confirm manual transfers (step-up) | Branch |
| `operations.refunds.create` | Refunds (step-up) | Branch |
| `operations.refunds.cash_for_qr` | Pay the refund of a QR payment in cash, as an exception (with `refunds.create` and step-up) | Branch |
| `operations.shifts.read` | Shift list and reports | Branch |
| `operations.shifts.open` | Open a shift | Branch |
| `operations.shifts.join` | Join a shift | Branch |
| `operations.shifts.cash_adjust` | Cash additions and removals | Branch |
| `operations.shifts.close` | Close a shift | Branch |
| `operations.promotions.read` | Read promotions | Branch |
| `operations.promotions.manage` | Create and change promotions | Global |
| `operations.reports.sales` | Sales and collections reports, employee activity | Branch |
| `operations.reports.inventory` | Stock and consumption reports | Branch |
| `operations.reports.cost` | Costs and estimated gross profit | Branch |
| `operations.audit.read` | Operational audit trail | Branch |

Proposed role templates (PBD-33). They are ordinary custom roles an administrator creates and assigns with the existing role administration; a person who is both cashier and barista simply holds both roles at the branch, and separating the responsibilities later is a change of assignments, not of code. ● = in the role; G = assigned at Global scope; B = assigned per branch.

| Permission | Owner (G) | Branch Manager (B) | Cashier (B) | Barista (B) | Inventory Staff (B) |
| --- | :-: | :-: | :-: | :-: | :-: |
| `branches.read` | ● | ● | ● | ● | ● |
| `branches.manage` | ● | | | | |
| `branch_settings.update`, `tables.manage` | ● | ● | | | |
| `menu.read` | ● | ● | ● | ● | |
| `menu.manage` | ● | | | | |
| `branch_menu.manage` | ● | ● | | | |
| `ingredients.read`, `recipes.read` | ● | ● | | ● | ● |
| `ingredients.manage` | ● | | | | |
| `recipes.manage` | ● | ● (branch recipes) | | | |
| `stock.read` | ● | ● | | ● | ● |
| `stock.receive`, `stock.count` | ● | ● | | | ● |
| `stock.adjust`, `stock.set_thresholds` | ● | ● | | | |
| `stock.waste`, `production.record` | ● | ● | | ● | ● |
| `stock.cost_adjust` | ● | | | | |
| `orders.read` | ● | ● | ● | ● | |
| `orders.create` | ● | ● | ● | | |
| `orders.prepare` | ● | ● | | ● | |
| `orders.cancel` | ● | ● | ● | ● | |
| `orders.write_off` | ● | ● | | | |
| `payments.read` | ● | ● | ● | | |
| `payments.collect` | ● | ● | ● | | |
| `payments.reconcile` | ● | ● | | | |
| `refunds.create` | ● | ● | ● | | |
| `refunds.cash_for_qr` | ● | ● | | | |
| `shifts.read` | ● | ● | ● | | |
| `shifts.open`, `shifts.close` | ● | ● | ● | | |
| `shifts.join` | ● | ● | ● | ● | |
| `shifts.cash_adjust` | ● | ● | | | |
| `promotions.read` | ● | ● | ● | | |
| `promotions.manage` | ● | | | | |
| `reports.sales`, `reports.inventory` | ● | ● | | | |
| `reports.cost` | ● | ● | | | |
| `audit.read` | ● | ● | | | |

Notes on the matrix:

- Whether a cashier receives `refunds.create` is the owner's choice per person; the confirmed decision is only that whoever holds it needs no manager approval (CBD-14).
- `refunds.cash_for_qr` is proposed with PBD-22 and is the owner's to confirm. It is not an approval step: whoever holds it acts alone. Giving it to cashiers or keeping it with managers is an assignment choice.
- `identity.*` permissions stay Global, so assigning staff to branches is done by the Owner or an administrator in the MVP (OQ-07).
- The Administrator system role receives every new permission through the permission sync, as it does today; whether the Owner uses it or a separate "Owner" role is part of PBD-33.
- Step-up authentication is an additional condition on `refunds.create` (and so on every refund channel) and `payments.reconcile`, checked in the same authorizer after the permission (BR-POS-116, 117); it is never a permission itself.
