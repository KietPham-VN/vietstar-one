# EPIC-POS-001 — Technical implementation roadmap

**Status** Proposed; revision 3 of 2026-12-18. The owner approved the Phase 06 roadmap and the `Vietstar.Operations` direction in principle, then the revised sequence and the start of increment 06.0 (discovery). Discovery ran; its results are indexed in the [decision register](decision-register.md#owners-second-review-of-2026-12-18-and-phase-060-discovery) and sections 5 to 7 below keep the questions as they were asked, with corrections marked. None of this is approval to implement: no increment starts before the owner approves it and the decisions it depends on ([decision register](decision-register.md)). Requirements are referenced by their identifiers from the [epic specification](epic-specification.md) and the [user stories](features-and-user-stories.md); the design is in [process and domain design](process-and-domain-design.md).

## 1. Roadmap position

The repository has no roadmap document. The phase plans in `docs/plans` end with Phase 05.7, whose closure report states that no Phase 06 blocker remains and that Phase 06 "has not been started" and has no defined content (`docs/audits/phase-05.7-operational-closure.md`). This epic is therefore proposed as **Phase 06**, with increments 06.0 to 06.9 in the numbering style of Phase 05.x (PTD-19). The owner approved this in principle on 2026-12-18. Revision 2 then changed the sequence in two ways, both approved by the owner on 2026-12-18 (second review): a first vertical slice was inserted as 06.1 (section 9), which moved every later increment one number up, and step-up with cash refunds now precedes QR payments (section 8).

## 2. Existing capability inventory

Verified in the source on 2026-12-18 (`main` at `9f32987`). "Reuse" means the epic uses it as it is; "extend" means an additive change is needed.

| Capability | Where | State | Use in this epic |
| --- | --- | --- | --- |
| Modular monolith, module layout (`Domain`, `Features/<UseCase>`, `Persistence`, `Views`) | `src/Vietstar.Identity`, `src/Vietstar.Catalog` | Two modules | Reuse: one new module in the same shape |
| Mediator CQRS pipeline: validation, command transaction, query snapshot | `src/Vietstar.Database/Pipeline`, ADR 0008 | Complete | Reuse for every use case |
| Idempotency receipts (`IIdempotentCommand`, `command_idempotency`, 24 h default retention) | `Pipeline/Receipts.cs` | Complete | Reuse; add state guards and unique constraints because receipts expire (NFR-09) |
| Optimistic concurrency (row lock + `version`) | `Catalog/Persistence/ProductStore.cs` | Complete | Reuse for branches, orders, lines, shifts, balances |
| `DatabaseSession` (`Db<T>()`, `Sql()`), EF Core first | `docs/architecture/persistence.md` | Complete | Reuse; new raw SQL (row locks, keysets, partial unique indexes) is listed in that document as it is added |
| Transactional outbox and inbox, worker, housekeeping tasks | `src/Vietstar.Outbox`, `src/Vietstar.Worker` | One consumer (Keycloak provisioner) | Reuse housekeeping for payment expiry and reconciliation; a consumer only if a provider call is routed through the outbox |
| Audit records | `Pipeline/AuditLog.cs`, `audit_records` | Stores request, correlation and causation identifiers, actor, action, resource type and identifier, time. **No branch, reason, outcome or before/after** | Extend (PTD-07): the brief's audit content needs additional optional fields |
| PBAC: permission catalog in code, roles, direct grants, expiry, delegation, dominance | `src/Vietstar.Identity/Domain`, `Access/IdentityAccess.cs` | Complete | Reuse; new permission codes |
| Scopes: `AccessScope.Global / Branch / Warehouse / Resource`, `scope_kind` columns, `AllowedScopes` for list filters | `src/Vietstar.Application/Authorization.cs`, identity tables | Modelled and stored; **only `GlobalScopeOnly` is accepted** (`Identity/Features/Shared.cs`), no branch entity exists, and the web scope selector was removed (audit finding ARC-09) | Extend (PTD-02): a branch registry makes `Branch` scopes valid; `Warehouse` and `Resource` stay refused |
| Keycloak sign-in behind the BFF, server-side session, CSRF, back-channel logout | `src/Vietstar.Server/Identity`, ADR 0009 | Complete; requests scope `openid` only; **no `acr`, `auth_time` or `max_age` handling; MFA not required** (threat model) | Extend (PTD-08): step-up request, validation and session marker; realm flow and enrolment |
| Service actors (`Actor.Service`, `OperationContext.System`) | `SharedKernel`, `CompleteOidcLogin.cs` | BFF and maintenance actors | Extend: actors for the payment gateway and scheduled jobs (PTD-16) |
| Anonymous HTTP endpoint with its own authentication | `/api/auth/backchannel-logout` (logout token, replay protection) | One | Pattern for the provider notification endpoint |
| gRPC and gRPC-Web contracts, generated clients | `contracts/proto/vietstar/<module>/v1`, `packages/api-client` | Identity, catalog, system; unary calls only | Extend: `vietstar.operations.v1`; new export entries in `packages/api-client/package.json` |
| Keyset pagination, error codes | `Application/Pagination.cs`, `GrpcErrors.cs` | Complete | Reuse; one new error code for step-up |
| Money as whole VND (`bigint`, `int64`) | Catalog | Convention | Reuse for sales amounts. **No decimal quantity or cost type exists** (PTD-06) |
| Clock (`IClock`), `timestamptz` | SharedKernel | Complete; **no time-zone handling anywhere** | Extend: business date in the branch time zone (BR-POS-186) |
| Object storage (Garage) and media pipeline | Catalog | Complete | Not needed in the MVP (menu photographs are not in scope) |
| Staff shell, route and permission tables, `[vsCan]`, query and mutation helpers, idempotency helper, shared UI states | `apps/web/src/app` | Complete | Reuse; POS layout is new (PTD-13) |
| VND and date formatting | `core/catalog/catalog.ts`, `core/format/format.ts` | Browser local time | Reuse; reports state the branch time zone |
| Print stylesheet, `window.print`, service worker | — | **None** | New for receipts (PTD-14); no service worker (offline is deferred) |
| Candidate stack, E2E with OIDC sign-in and axe, blue-green deploy, expand/contract migration classification | `docs/deployment`, ADR 0011 | Complete | Reuse; E2E gains POS flows and a second-factor test account |
| Public catalog (`catalog_products`, fixed equipment categories) | `src/Vietstar.Catalog`, ADR 0004 | Equipment only: no variants, modifiers or price lists | **Not reused** for the menu (BR-POS-013); nothing in it changes |
| Graphify code graph | `task graph:*` | Not built in this worktree (`graphify-out/` absent); optional | Findings above come from the source and the language tools instead |

## 3. Architecture impact

| Area | Impact | Decision |
| --- | --- | --- |
| New module `Vietstar.Operations` | New project, DbContext, tables with prefix `operations_`, registered in every composition root, added to `Production.Modules` and the assembly list of `tests/Vietstar.Architecture.Tests`; new test project `tests/Vietstar.Operations.Tests` | PTD-01 |
| Branch scope in PBAC | `IScopeRegistry` is declared in `Vietstar.Identity`; a module cannot implement it without referencing Identity, which the architecture rules forbid. The contract moves to `Vietstar.Application` (or the host adapts it), and the branch registry of the new module implements it. The role-assignment and grant screens regain a scope choice, limited to Global and Branch with a real branch list | PTD-02, PTD-03 |
| Audit detail | Additive nullable columns on `audit_records` (expansion migration) and an `AuditLog` overload; existing callers unchanged; a branch-filtered audit query for the new module | PTD-07 |
| Step-up authentication | BFF: a step-up endpoint that sends the user to Keycloak asking for the second-factor level, validation of the returned level, and a step-up time from the application's own clock on `identity_sessions` (the token's authentication time proved unusable, [ADR 0017](adr/0017-step-up-authentication.md)). Realm: a level-of-authentication step in the browser flow and required authenticator enrolment for the staff concerned. Amends ADR 0009 ("no token claims are trusted for authorization": the claim is used as authentication evidence of the session, never as a permission) | PTD-08 |
| Decimal quantities and costs | First `numeric` columns and first decimal values in contracts; a shared value type and one rounding function | PTD-06 |
| Payment provider integration | A provider port in the module with one adapter per provider; the first external financial dependency; a public HTTPS path for notifications, which DEMO does not have today (Tailscale only, Cloudflare Tunnel prepared and disabled) | PTD-09, PTD-10, PTD-15, OQ-01, OQ-03 |
| Secrets | Provider credentials and notification secrets as managed credentials under `docs/security/secrets-management.md`; adding them to Doppler needs the owner's approval | OQ-01 |
| Worker | New housekeeping tasks; if consumers are added, the outbox registry must be adopted on deploy (`task outbox:adopt-registry`) | PTD-10 |
| Frontend | New feature areas (branches, menu, inventory, POS, shifts, promotions, reports); a POS layout with touch targets larger than the 32 and 36 px controls `DESIGN.md` defines for staff screens, so `DESIGN.md` needs an approved POS section and reference screens first | PTD-13 |
| Order status across devices | Polling within the existing unary RPC model; no streaming or WebSocket | PTD-12 |
| Reporting | Queries on transaction tables with indexes; no projection tables or outbox consumers until measurements require them | PTD-11 |
| Time zone | Business date computed in the branch time zone on the server; stored on orders and shifts at creation and on each line when it is served, so reports group without recomputation | PBD-32, PBD-31 |
| Unchanged | Catalog module, public website, sign-in flow, CSRF and Origin checks, command pipeline order, outbox engine, deployment model, CI structure (`CI status` stays the single required check) | — |

Conflicts with existing decisions, to be resolved by ADR before the increment that needs them:

1. **ADR 0009** trusts no token claim for authorization; step-up reads `acr` from the ID token of a step-up response as evidence, never as a permission. Resolution proposed in PTD-08 and [ADR 0017](adr/0017-step-up-authentication.md).
2. **`AGENTS.md`** forbids changing Keycloak's flows *in the theme*; the step-up flow is realm configuration, not theme code, but it is a change to a DEMO-affecting file and needs the owner's approval like any realm change.
3. **`DESIGN.md`** fixes compact control sizes for staff screens and keeps POS out of navigation until it exists. Resolution proposed in PTD-13; navigation entries appear only with working increments.
4. **ADR 0003 and finding ARC-09** removed non-global scopes from the UI as speculative. This epic gives the Branch scope its registry, which is the condition ADR 0003 set for enabling it.
5. **Audit records** were specified to hold identifiers only (ADR 0002: "request bodies, responses, credentials and raw SQL errors are excluded"). Before/after values are a deliberate, limited extension that needs an explicit allow-list per action (PTD-07).

## 4. Technical discovery tasks

Each produces a short written result and, where named, an ADR. None writes production code. The [Phase 06.0 discovery plan](discovery-plan.md) gives each task its questions, method, owner inputs, deliverable and exit criteria; this table is the index.

| ID | Question | Method | Result needed for |
| --- | --- | --- | --- |
| DISC-01 | Which QR payment integration fits (section 5) | Compare providers against the criteria of section 5 with their current documentation and a sandbox account; the owner supplies the receiving bank and business registration facts | 06.6c |
| DISC-02 | How receipts reach the actual thermal printer (section 6) | Inventory of the shop's devices; print the receipt template from each | 06.7 |
| DISC-03 | Step-up with Keycloak 26.8 behind the BFF (section 7) | Spike on the candidate stack with a disposable realm | 06.6b |
| DISC-04 | Moving weighted average with negative stock | Spreadsheet simulation of PBD-14 against two alternatives with realistic receipts and sales; owner review | 06.4 |
| DISC-05 | POS layout and touch scale within `DESIGN.md` | Design references for POS, preparation and table screens at 768 × 1024 and desktop; owner approval | 06.1 (slice screens), 06.5 |
| DISC-06 | Public reachability of the notification endpoint | Options: path-restricted Cloudflare Tunnel, provider polling only, or a production host; security review | 06.6c |
| DISC-07 | Decimal representation end to end | Npgsql `numeric` ↔ C# `decimal` ↔ protobuf (string or scaled integer) ↔ TypeScript without `number` arithmetic | 06.1 |
| DISC-08 | Report and polling cost | Synthetic data for one year of one branch; query plans and timings on PostgreSQL | 06.8, 06.5 |
| DISC-10 | Branch-scoped authorization: where the scope-registry contract lives, how authorizers and list filters use the Branch scope, how the role and grant screens offer it again | Code reading and a throwaway spike branch; ADR | 06.2; the authorizer shape for 06.1 |
| DISC-11 | Audit extension: columns, the allow-list of before and after fields per action, branch-filtered reading, growth | Code reading and a sizing estimate; ADR | 06.2 |
| DISC-12 | Where the system runs for daily shop use | Options paper against the owner's availability and cost expectations; the owner decides (OQ-03) | 06.6c for ingress; go-live |
| DISC-09 | Recording denied refund attempts | The pipeline rolls back a refused command, so the denial needs its own committed record (a separate command, as failed sign-ins were handled) | 06.6b |

## 5. Payment provider discovery

No provider is selected (CBD-13). The MVP needs: a QR code bound to one order, amount and reference; automatic, authenticated confirmation; safe handling of duplicates, delays and reordering; reconciliation; and a defined refund path.

| Topic | What to establish | Notes |
| --- | --- | --- |
| Integration approaches | (a) Bank-transfer monitoring service: a VietQR code with amount and a reference in the transfer description, and a service that reports incoming transactions of the shop's own bank account. (b) Payment gateway or wallet QR with a merchant contract and its own payment-request API. (c) A bank's own open API or virtual-account service | (a) keeps the money in the shop's account and usually has no refund API; (b) usually offers query and refund APIs but needs a contract and fees; (c) depends on the bank and on the business's legal form |
| Bank transaction verification | How a transfer is tied to an order: unique reference in the description, virtual account per order, or provider order code. What happens when the customer edits the amount or the description | BR-POS-104; edited transfers must land in the reconciliation queue |
| Notification authentication | Signature scheme (for example HMAC over the payload with a shared secret), API key header, OAuth 2.0, source addresses; replay protection; behaviour on non-2xx answers and the retry schedule | BR-POS-102, 103. One monitoring service documents HMAC-SHA256, API key and OAuth 2.0 options and retries of failed deliveries for about half an hour, and recommends deduplicating by its transaction identifier ([SePay webhooks](https://developer.sepay.vn/en/sepay-webhooks), read 2026-12-18); every candidate must be checked the same way |
| Reconciliation | A query API for one request and for a period; settlement or statement export; time zone and delay of the data | BR-POS-114; NFR-12 |
| Refund support | Whether a refund API exists, full and partial; whether it is asynchronous; limits and fees; what the customer sees | Decides between BR-POS-122 and BR-POS-123. For one payment-link provider the published SDK shows create, query, cancel and notification verification but no refund call ([payOS Go library](https://pkg.go.dev/github.com/payOSHQ/payos-lib-golang), read 2026-12-18). Confirmed in discovery from the providers' own documentation: of the providers that could be evaluated, none offers a refund interface for an ordinary account ([comparison](discovery/w1-payment-provider.md)) |
| Reference identifiers | Which identifiers are stable and unique: provider transaction identifier, bank reference, our reference; maximum length and character set of the transfer description | INV-07; the reference format must survive bank truncation |
| Credentials and secrets | Which secrets exist (API key, checksum or signing key, OAuth client), rotation, per-branch accounts; storage under `docs/security/secrets-management.md`, mounted as files, never in Terraform, logs or the browser | BR-POS-112; Doppler changes need owner approval |
| Sandbox and testing | Whether a sandbox or test mode exists and can send notifications to a non-public address; otherwise a test double of the provider port | Automated tests always use the test double; the candidate stack may use a simulator adapter that the production configuration refuses to start with |
| Operations | Fees, settlement time, availability commitments, support channel, account and legal requirements | Owner decision |

Outcome: an ADR naming the provider, the refund path and the ingress, approved by the owner before 06.6c.

## 6. Receipt printing discovery

Browsers cannot print silently to arbitrary hardware, so the design starts from what always works and improves only where the devices allow it.

| Option | How | Trade-off |
| --- | --- | --- |
| A. Browser print with an 80 mm receipt template (proposed first step, PTD-14) | A print-only view and `window.print()`; the operating system's driver for the thermal printer | Works on any desktop browser; shows the print dialog unless the POS browser is started in a kiosk-printing mode; needs a driver on the device; weak on tablets without a print service |
| B. WebUSB or Web Serial with ESC/POS commands | The page talks to the printer directly after a one-time permission | Chromium only, secure context only, needs the device to expose the printer without a conflicting driver; no dialog; printer-specific commands |
| C. Local print agent on the POS device | A small installed program receives print jobs from the page | Silent and reliable; a new component to install, update and secure on every device, outside the current stack |
| D. Network printer driven by the server | The server sends raw print data to the printer's address | The server is not on the shop's network in the current deployment model |
| E. Vendor print service on Android tablets | The tablet's print service or the vendor's app | Depends on the tablet and printer brand |

To establish (OQ-02): printer model and interface (USB, LAN, Bluetooth), paper width, POS devices and their operating systems and browsers, whether a cash-drawer kick is expected (not in scope). Whatever the option, BR-POS-167 holds: printing happens after the payment response and its failure changes nothing.

## 7. Step-up authentication discovery

| Topic | Proposal to verify in the spike (DISC-03) |
| --- | --- |
| Requesting a second factor | The BFF starts an ordinary authorization request with the parameters that ask Keycloak for the higher authentication level and a fresh authentication (`acr_values`, `max_age` or `prompt`), with PKCE, state and nonce as today. **Corrected by the spike**: `acr_values` only; `max_age` and `prompt` also ask for the password |
| Keycloak configuration | A level-of-authentication condition in the realm's browser flow with the one-time-password authenticator at the higher level, and the ACR-to-level mapping for the client (the realm client already has the `acr` default scope). Community answers note that Keycloak maps a requested value to a level, not to a whole flow, and that the level's maximum age governs re-prompting only, so the application must check the authentication time itself ([Keycloak forum: default ACR values](https://forum.keycloak.org/t/enforce-default-acr-values/22732), [step-up max age](https://forum.keycloak.org/t/step-up-authentication-max-age-and-token-lifespan/24232), read 2026-12-18) |
| Evidence | On the callback the BFF validates the ID token as today and additionally requires the expected `acr` and an `auth_time` within the allowed age; it stores the step-up time and level on the application session row. The browser never sees a token or the code. **Corrected by the spike**: `auth_time` does not show when the second factor was entered; the level's maximum age is set to 0 and the BFF records its own time ([findings](discovery/w5-step-up-authentication.md)) |
| Enforcement | The refund authorizer checks, in the command transaction and after the permission, that the session's step-up is younger than the configured period (BR-POS-116). A new error code tells the POS to start step-up |
| Returning to work | The order is server-side state, so a full-page round trip to Keycloak loses nothing; the return address is validated like the existing sign-in redirect |
| Enrolment and recovery | Authenticator application enrolment as a required action for the roles concerned; lost-device recovery by an administrator in Keycloak (OQ-09) |
| Not built | No password check, code generator, token issuer or authenticator of our own (CBD-14) |
| Tests | `task test:security` with the disposable Keycloak: step-up succeeds with a code, is refused without one, expires, does not survive a new session, and never grants a permission |

## 8. Implementation sequence

Auditing, authorization, branch isolation, idempotency and tests are part of every increment that adds a command; none is deferred to the end. Each increment is one or more pull requests on feature branches, none of which mixes two increments. From 06.2 on, an increment completes stories whose first criteria were delivered by the slice; section 9 lists which.

| Increment | Content | Stories | Blocking decisions |
| --- | --- | --- | --- |
| 06.0 Discovery and decisions | The [discovery plan](discovery-plan.md): DISC-01 to 12; the ADRs it names; the `DESIGN.md` POS section and references | — | Owner approval to start |
| 06.1 First vertical slice | Section 9: one beverage with its recipe, a stock receipt, a shift, a cash sale, consumption on preparation, and a view of sales and stock | First criteria of US-POS-001, 007, 009 to 013, 018, 022, 027, 028, 030, 031, 041, 050, 062, 063, 066, 068 to 070 | PTD-01, 04, 05, 06, 13; PBD-02, 04, 05, 09, 15, 16, 30, 31, 32 |
| 06.2 Branch and access | Branch scope registry; branch-scoped role assignment; working-branch selection; branch-filtered lookups (the branch list, and how branch staff read company master data such as ingredients) with per-branch checks in the web application; audit detail and the operational audit view; branch settings; the isolation harness complete | US-POS-001 to 006, 068, 069 | PTD-02, 03, 07; PBD-33 |
| 06.3 Menu, ingredients, recipes | Modifiers; branch prices, listing rules and sold-out; pack units; modifier recipes, service-mode lines, recipe versions and history; table configuration | US-POS-007 to 016, 038 | PBD-01, 10 |
| 06.4 Inventory, production and costing | Opening stock, receipt reversal, adjustments, counts, waste; thresholds and alerts; production recipes and batches; costing as the costing ADR defines it | US-POS-017 to 025 | PBD-11, 12, 14 |
| 06.5 POS completion | Joining a shift; dine-in and delivery; editing, adding and canceling lines; active orders; tables view; beverages with semi-finished ingredients; outage behaviour | US-POS-051, 026 to 034, 036, 039, 070 | PBD-06, 08; PTD-12, 17 |
| 06.6a Cash and shift closing | Quick service; pay-after flow; cash movements; closing; handover; shift reports; write-off | US-POS-050, 041, 035, 040, 052 to 055, 037 | PBD-07, 17, 18, 36 |
| 06.6b Step-up and cash refunds | Step-up authentication; refunds of cash payments; canceling a paid order; line refunds if approved | US-POS-046, 048, 049 | PTD-08; OQ-09; PBD-23, 25, 39 |
| 06.6c QR payments and QR refunds | Provider adapter; notification endpoint; expiry and reconciliation jobs; reconciliation queue; refunds of QR payments through the provider, by verified transfer, or by the cash exception | US-POS-042 to 045, 047 | OQ-01, OQ-03; PTD-09, 10, 15, 16; PBD-19, 21, 22 |
| 06.7 Promotions and receipts | Promotion configuration and evaluation; receipts and reprints | US-POS-056 to 061 | PBD-26 to 29; OQ-02, OQ-06; PTD-14 |
| 06.8 Reporting | Bookings, sales, collections, stock, cost and profit, activity; drill-down; consistency check | US-POS-062 to 067 | OQ-05; PTD-11 |
| 06.9 Integration and hardening | The 30 critical scenarios end to end; concurrency and volume tests; runbooks; go-live readiness review | All Must stories | OQ-03, OQ-11, OQ-12, OQ-13 |

Why this order differs from the brief's suggestion:

- **A vertical slice comes first** (06.1): the chain order → payment → consumption → figures is the claim of the whole epic (OBJ-1), so it is proven with one beverage before any area is built out. Nothing approved is removed; the remaining criteria of each story stay in the increments above.
- **Shift opening ships with the slice**, because every sales operation requires an open shift (BR-POS-069); joining and closing follow.
- **Costing waits for its ADR** (06.4). The slice stores the unit cost entered on a receipt as a fact and computes no average, cost of goods or profit (PBD-14).
- **Step-up and cash refunds come before QR payments**: they have no external dependency, and resolving a reconciliation item (US-POS-045) needs step-up. QR payments depend on the owner's provider and hosting decisions, which are likely to arrive last.
- **Promotions follow payments**: the POS first prices without promotions; the pricing step is built so that promotion evaluation plugs into it.

```mermaid
flowchart LR
    I0[06.0 Discovery] --> I1[06.1 First vertical slice]
    I1 --> I2[06.2 Branch and access]
    I2 --> I3[06.3 Menu, ingredients, recipes]
    I3 --> I4[06.4 Inventory, production, costing]
    I4 --> I5[06.5 POS completion]
    I5 --> I6a[06.6a Cash and closing]
    I6a --> I6b[06.6b Step-up and cash refunds]
    I6b --> I6c[06.6c QR payments and QR refunds]
    I6a --> I7[06.7 Promotions and receipts]
    I6b --> I8[06.8 Reporting]
    I6c --> I8
    I7 --> I8
    I8 --> I9[06.9 Hardening]
```

06.6b and 06.7 can proceed in parallel worktrees once 06.6a is merged, provided file ownership is kept separate as `AGENTS.md` requires. If the provider decision is late, 06.7 and the reporting of everything except QR can finish before 06.6c.

## 9. First vertical slice (06.1)

The smallest end-to-end path that proves the epic's central claim: a sale is recorded once, and stock and figures follow from it. It is real code on the real pipeline (contract, handlers, migration, tests, screens, permissions, audit), not a prototype; later increments extend it and discard nothing.

**Delivery** Complete: the backend was merged in pull request #67, the production screens and the automated demonstration of 9.2 in pull request #68, traced criterion by criterion in [section 12 of the 06.1 plan](implementation-plan-06.1.md#12-acceptance-traceability). Before any operational rollout, order lines must become editable and removable (US-POS-029, increment 06.5): in 06.1 a line cannot be changed once added.

### 9.1 What the slice does

| Step | Capability in the slice | Criteria delivered | Left for a later increment |
| --- | --- | --- | --- |
| 1. Branch | Create one branch | AC-US-POS-001-01, 001-03 | Editing, settings, deactivation; branch-scoped grants (06.2) |
| 2. Beverage | A category, an item, its variants with default prices; list the item at the branch at its default price; the POS shows only sellable items | AC-US-POS-007-01, 007-02, 007-04; 009-01, 009-07; 010-01, 010-04 | Modifiers, branch prices, sold-out, deactivation, search (06.3) |
| 3. Ingredients | Create ingredients with a base unit; enter quantities in the base unit or its standard multiple | AC-US-POS-011-01; 012-01, 012-05 | Pack units, semi-finished kind, deactivation (06.3) |
| 4. Recipe | Publish the company recipe of a variant, lines for all service modes | AC-US-POS-013-01 (without packaging by service mode), 013-04, 013-05 | Service-mode lines, modifier and branch recipes, version history (06.3) |
| 5. Receive | Post a stock receipt with quantity and entered unit cost; see balances and the movements behind them | AC-US-POS-018-03, 018-04, 018-06, 018-08; 022-02 to 022-05 | Opening stock, reversal, adjustments, counts, waste, thresholds, alerts, average cost (06.4) |
| 6. Shift | Open the branch's shift with counted cash; one open shift per branch | AC-US-POS-050-01, 050-02, 050-03, 050-05 | Joining, cash movements, closing, handover (06.5, 06.6a) |
| 7. Order | Create a takeaway order; add lines priced by the server | AC-US-POS-027-01, 027-02, 027-04, 027-08; 028-01 (without a modifier), 028-02, 028-03, 028-04, 028-06 | Dine-in, tables, delivery, editing, canceling (06.5) |
| 8. Cash payment | Take cash, compute change, write the cash ledger entry | AC-US-POS-041-01 to 041-05, 041-07, 041-08 | QR, refunds, quick service (06.6a to 06.6c) |
| 9. Consume | Start preparation: recipe resolved, ingredients deducted exactly once, balance may go negative; mark prepared and served | AC-US-POS-030-01 (quantities; no cost), 030-02, 030-03, 030-04, 030-05 (negative balance shown; the alert arrives in 06.4), 030-07, 030-10; 031-01, 031-03 | Costs, alerts, "start all", cancellation (06.4, 06.5) |
| 10. Figures | One view for a date and branch: orders booked and booked value, gross sales, cash collections, prepayments not yet served, unpaid served sales, expected drawer cash, stock balances; every total opens to its transactions | AC-US-POS-062-05; 066-01 for these totals; the bases of PBD-31 as far as the slice has events | Discounts, refunds, grouping, cost and profit, shift reports, the full reports (06.8) |
| Cross-cutting | Module skeleton, test project, permission codes, audit record per command, idempotency, business date, loading/empty/error/denied states, regression | AC-US-POS-068-01, 068-02; 069-01, 069-02, 069-04, 069-05; 070-01 to 070-03; 005-06 for the requests that exist | Audit detail, branch isolation with branch grants (06.2) |

Deliberate limits of the slice, each closed by the increment named:

- **Authorization**: every request is authorized at the scope of its branch from the first commit, and every row carries its branch. Until 06.2 only Global grants can be assigned (today's behaviour), so the slice is used by Global-scope users.
- **Audit**: commands append the existing audit record (actor, action, entity, time). Branch, reason, outcome and before/after arrive in 06.2 (PTD-07).
- **Costing**: no average cost, cost of goods or profit is computed or shown. The receipt's entered unit cost is stored. If the costing ADR is approved before the slice's ledger migration is written, the cost columns are created in their final form; if not, they arrive as nullable columns in 06.4, which is safe because no shop data exists before go-live.
- **Screens**: only the screens of the steps above, with navigation entries for exactly these; the POS screen follows the approved `DESIGN.md` POS section (DISC-05).

### 9.2 Demonstration

On the candidate stack, as a Global-scope user:

1. Create branch `Q1`. Create category "Cà phê", item "Cà phê sữa đá", variant M at 29,000. Create ingredients cà phê hạt (g), sữa đặc (ml), đá (g), ly nhựa (piece). Publish the recipe: 18 g, 30 ml, 150 g, 1 piece. List the item at `Q1`.
2. Receive 5 kg of beans, 2,000 ml of condensed milk, 10 kg of ice and 100 cups, each with its unit cost. Balances: 5,000 g, 2,000 ml, 10,000 g, 100.
3. Open the shift with 500,000.
4. Create a takeaway order with 2 × cà phê sữa đá M: total 58,000. Take 100,000 in cash: change 42,000.
5. The view now shows 1 order booked for 58,000, cash collections 58,000, prepayments not yet served 58,000, gross sales 0, expected drawer cash 558,000.
6. Start preparation. Balances: beans 4,964 g, milk 1,940 ml, ice 9,700 g, cups 98. Repeat the request: nothing changes.
7. Mark prepared and served. The view shows gross sales 58,000 and prepayments not yet served 0; every figure opens to the order, the payment or the movements behind it.

### 9.3 Done when

- The demonstration passes as an automated E2E flow with OIDC sign-in and axe checks, and each criterion in 9.1 maps to a named test on PostgreSQL.
- Tests for the invariants the slice can break pass: INV-03, INV-04 (with parallel callers), INV-05, INV-08, INV-09.
- A decimal value travels from the browser to the database and back without loss (DISC-07).
- The existing suites pass unchanged, the public bundle check passes, and the migrations are classified as expansions.
- The gates of section 13 pass. Nothing is deployed to DEMO without the owner's approval for that deployment.

### 9.4 Later slices

Each later increment is also usable and verifiable on the candidate stack by itself.

| Slice | Demonstrates |
| --- | --- |
| S2 (06.2) | The owner assigns a branch-scoped role; a user of branch A is refused at branch B; a branch change shows its values before and after in the audit trail (price changes arrive with menu editing in 06.3) |
| S3 (06.3) | An item with two sizes, a topping, a branch price and takeaway packaging is sold; a new recipe version leaves earlier consumption unchanged |
| S4 (06.4) | A count posts a difference; a production batch moves raw stock into semi-finished stock; a negative balance raises an alert; costs follow the costing ADR |
| S5 (06.5) | A table order receives later items; a line is canceled before and another after preparation; two devices show the same state |
| S6 (06.6a) | A takeaway order is paid under quick service; the shift is closed with a discrepancy; an unpaid table order is collected in the next shift |
| S7 (06.6b) | A refund is refused without step-up, completed after it, and cannot be repeated; a line refund returns the amount BR-POS-126 gives |
| S8 (06.6c) | A QR request is confirmed by a signed notification from the test double; a duplicate and a wrong amount behave as specified; a QR refund follows its real outcome |
| S9 (06.7) | "Buy 3 get 1" applies to a delivery order in its time window; the receipt prints and reprints |
| S10 (06.8) | The worked example of the epic specification produces the stated figures on all five bases, each opening to its transactions |

## 10. Migration considerations

- **Schema**: every migration of this epic is an expansion (new tables, new nullable columns on `audit_records` and `identity_sessions`), so blue-green rollback stays possible (ADR 0011). Migrations are EF migrations applied by `vietstar-admin migrate`, classified by the existing test; none runs at start-up.
- **Existing data formats**: command receipts, keyset cursors, outbox payloads and stored object keys are untouched. New tables set their formats once: the ledger's movement types and decimal precision must be decided before 06.1 and its cost statuses before 06.4, because later changes need a converting migration once real data exists.
- **Permissions**: new codes reach the database through the existing permission sync; the Administrator role receives them automatically; existing roles and Global grants are unaffected (AC-US-POS-069-03).
- **Scope registry**: no stored grant uses a Branch scope today (the server has always refused them), so enabling it changes no existing access.
- **Outbox registry**: adding or removing a consumer needs `task outbox:adopt-registry -- --confirm` during deployment, with the old worker stopped.
- **Keycloak realm**: the step-up flow and enrolment are changes to `infra/keycloak/realm/vietstar.json` and to live realms; applying them to DEMO needs the owner's approval, and existing users must be able to sign in unchanged until they are asked to enrol.
- **Secrets**: provider credentials are new managed credentials; adding them (Doppler, `task secrets:*`) needs the owner's approval. Lint, tests, builds and CI must keep working without them: tests use the provider test double.
- **Business data**: there is nothing to migrate from a previous system. Go-live needs the branch, menu, recipes, ingredients, thresholds, roles and an opening stock count with unit costs, entered through the product itself (OQ-13).
- **Frontend**: new routes join `staff.routes.ts` and `core/routing/staff-routes.ts`; new generated services need export entries in `packages/api-client/package.json`; the public bundle check must keep passing (AC-US-POS-069-02).
- **CI**: confirm with `task ci:plan` that the new paths map to the existing jobs; add a rule in `scripts/ci/rules.ts` only if a new area is not covered.

## 11. Testing strategy

| Level | Scope | Where |
| --- | --- | --- |
| Domain unit tests | Pricing, promotion evaluation, unit conversion, rounding, costing formulas, state transitions, recipe graph check, expected-cash formula | `tests/Vietstar.Operations.Tests` |
| Integration tests on PostgreSQL | Every command and query: authorization at the branch, validation, effects, audit, idempotent replay, optimistic concurrency; the invariants INV-01 to INV-13 | `tests/Vietstar.Operations.Tests` (`task test:integration`); never EF InMemory or SQLite |
| Concurrency tests | Parallel start-preparation, payment, refund, shift open and close, count posting, movements on one ingredient (NFR-10) | Same project, real parallel connections |
| Property-style reconciliation test | Random sequences of orders, payments, refunds, cancellations and movements; reports equal independent sums; consistency check clean (AC-US-POS-066-03) | Same project |
| Isolation test | One harness that calls every list, report and command as a branch A user against branch B data (AC-US-POS-005-06) | Same project; fails when a new request is not registered in it |
| Security tests | Step-up with the disposable Keycloak; notification authentication; no secret in audit or logs | `task test:security` |
| Provider tests | The provider port against a test double: signed, duplicated, delayed, reordered, forged and wrong-amount notifications; expiry; lost notification recovered by the scheduled check | `tests/Vietstar.Operations.Tests`; an optional manual check against the provider's sandbox, never in CI |
| Architecture and fitness | Module references, one authorizer per request, audit in every handler, no update or delete on append-only tables, file sizes | `tests/Vietstar.Architecture.Tests`, `task check:architecture` |
| Migration tests | Schema equality, expansion classification | `tests/Vietstar.Migrations.Tests` |
| Frontend unit tests | POS state, totals display, forms, permission gating | `task test:web` |
| End-to-end | The 30 critical scenarios, with axe checks and screenshots at tablet and desktop widths, on the candidate stack with synthetic accounts, one of them enrolled with a test authenticator | `task test:e2e` |
| Regression | All existing suites unchanged and passing (AC-US-POS-069-01) | Existing gates |

Test names stay stable once written, since the traceability matrix and later documents cite them.

## 12. Risks and mitigations

| Risk | Likelihood / impact | Mitigation |
| --- | --- | --- |
| Provider choice arrives late or lacks refunds | Medium / high | The slice and 06.6a make the POS usable with cash, and 06.6b delivers refunds without a provider; the port isolates the provider; BR-POS-123 and 210 define the channels when it cannot refund |
| No public ingress for notifications | High / high for QR | DISC-06 before 06.6c; scheduled provider checks as the second path (BR-POS-114) |
| Step-up proves awkward in the BFF (redirect, enrolment) | Medium / medium | Spike in 06.0; refunds are the only flow that depends on it |
| Deadlocks or lock waits on hot ingredients (cups, ice, beans) | Medium / medium | Fixed lock order, short transactions, concurrency tests with realistic recipes (NFR-10) |
| Ledger format decided too early or changed later | Medium / high | DISC-07 before 06.1 and DISC-04 before 06.4; formats recorded in ADRs; the slice computes no cost (section 9.1) |
| One large module grows hard to navigate | Medium / medium | Area folders with namespace rules checked by an architecture test; feature folders keep files under the size thresholds; split into modules only on evidence |
| Report queries slow down with history | Low at one branch / medium | DISC-08; indexes on branch and business date; projections only when measured |
| POS screens drift from `DESIGN.md` | Medium / medium | Approved references first (DISC-05); screenshots reviewed per increment |
| Scope creep from deferred capabilities | Medium / medium | `DEF-*` list; no placeholder UI (Definition of Done) |
| Go-live on DEMO infrastructure | High / high | OQ-03 is an owner decision before 06.9 ends; this roadmap deploys nothing |

## 13. Quality gates and Definition of Done per increment

Every increment, before its pull request is merged:

- `task verify` (or its applicable parts), `task test:integration`, `task check:architecture`, `task test:scripts`; `task test:security` when identity, authorization or sessions are touched; `task test:e2e` on the candidate stack for anything the stack runs, with `E2E_SCREENSHOTS=1` reviewed for UI changes.
- `CI status` green on the feature branch; no fitness baseline raised; no existing test weakened.
- Every new command has: one authorizer with the branch scope, a validator where it has input rules, an audit record, an idempotency key where clients may retry, a test for replay and for a branch B refusal, and its row in the isolation harness.
- Every acceptance criterion of the increment's stories maps to a named automated test; the mapping is added to the pull request description.
- The ADRs, `DESIGN.md`, `docs/architecture/persistence.md` (new raw SQL), the permission labels and this roadmap are updated in the same pull request.
- Navigation shows only what the increment made work; nothing deferred is visible.
- No deployment to DEMO without the owner's approval for that deployment.

| Increment | Additional gate | Done when |
| --- | --- | --- |
| 06.0 | Owner sign-off on each blocking decision it covers | Exit criteria of the [discovery plan](discovery-plan.md) met; ADRs merged; `DESIGN.md` POS section and references approved; decision register updated |
| 06.1 | INV-03, 04, 05, 08, 09 tests; decimal round-trip test from browser to database; public catalog suites unchanged; NFR-01 measured; the POS screen passes axe at tablet width | Section 9.3; critical scenario 1 passes; scenarios 6 and 30 pass |
| 06.2 | Isolation harness complete and failing for an unregistered request; existing Global grants unchanged | S2 passes; scenario 25 passes |
| 06.3 | Public catalog suites unchanged | S3 passes; scenarios 19, 20 pass |
| 06.4 | INV-11 test; the costing examples of US-POS-065 pass as the costing ADR defines them; concurrency test on one ingredient | S4 passes; scenarios 7, 8, 9 pass |
| 06.5 | INV-04 concurrency test with cancellation; NFR-02 measured on the candidate stack; POS, preparation and table screens pass axe at tablet width | S5 passes; scenarios 10, 11, 12 pass |
| 06.6a | INV-09 and INV-12 tests | S6 passes; scenarios 3, 4, 21, 22, 23 pass |
| 06.6b | `task test:security` step-up tests; INV-06 concurrency test | S7 passes; scenarios 13, 14, 15 pass |
| 06.6c | NFR-11 notification tests; NFR-12 measured; secret scan of logs and audit; production configuration refuses the simulator adapter | S8 passes; scenarios 2, 5, 16, 24 pass |
| 06.7 | Promotion determinism test (same inputs, same result, any order of evaluation); receipt template reviewed on the shop's printer | S9 passes; scenarios 17, 18, 26, 27 pass |
| 06.8 | Property-style reconciliation test; report queries within the budget set by DISC-08 | S10 passes; scenarios 28, 29 pass |
| 06.9 | All 30 scenarios end to end; consistency check clean after the full run; runbooks for reconciliation, refund exceptions, shift problems and outage procedure | Epic Definition of Done met; go-live decision is the owner's |
