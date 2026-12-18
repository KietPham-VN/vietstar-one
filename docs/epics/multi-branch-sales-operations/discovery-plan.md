# EPIC-POS-001 — Phase 06.0 discovery plan

**Status** Approved to start by the owner on 2026-12-18 and carried out the same day for every workstream that needed no further owner input. Results: [decision register](decision-register.md#owners-second-review-of-2026-12-18-and-phase-060-discovery). The plan below is kept as written. A plan for increment 06.0 of the [roadmap](implementation-roadmap.md). Discovery tasks are indexed as `DISC-*` in section 4 of the roadmap; decisions are in the [decision register](decision-register.md).

## 1. Purpose and limits

06.0 turns the proposals that block implementation into approved decisions, with evidence. It ends with ADRs, an approved POS section in `DESIGN.md` and a decision register in which every entry that blocks 06.1 says "Approved".

What discovery does and does not do:

- It writes no production code, migration, contract or dependency change on `main`. Spikes live on throwaway branches that are never merged; what they teach goes into an ADR.
- It runs spikes only on a developer machine, the candidate stack and the disposable Keycloak of `task test:security`. It changes nothing in DEMO, `infra/terraform/environments/demo`, the DEMO realm or its accounts.
- It creates no secret, Doppler entry, token or external account. An account at a payment provider, including a sandbox account, is opened by the owner; agents read published documentation only.
- It does not choose for the owner. Each workstream ends with a recommendation and the evidence; the owner approves, changes or rejects it.
- Documents and ADRs reach `main` through reviewed pull requests on feature branches, like any other change.

## 2. Deliverables

ADR numbers are the next free ones at the time of writing (`docs/adr` ends at 0011) and are assigned when each ADR is opened.

| Deliverable | Settles | From workstream | Needed before |
| --- | --- | --- | --- |
| ADR 0012 — Operations module boundary | PTD-01 (approved in principle), areas, namespaces, test project | W0 | 06.1 |
| ADR 0013 — Decimal quantities and costs | PTD-06, PBD-15 | W9 | 06.1 |
| `DESIGN.md` POS section and approved reference screens | PTD-13 | W8 | 06.1 (screens) |
| ADR 0014 — Branch-scoped authorization | PTD-02, PTD-03 | W3 | 06.2; the authorizer shape before 06.1 |
| ADR 0015 — Audit record detail | PTD-07, DISC-09 | W4 | 06.2 |
| ADR 0016 — Inventory costing | PBD-14 | W6 | 06.4 |
| ADR 0017 — Step-up authentication (amends ADR 0009) | PTD-08, PBD-25 | W5 | 06.6b |
| ADR 0018 — QR payment provider, refund channels and notification ingress | OQ-01, PBD-22, PTD-09, 10, 15, 16 | W1 | 06.6c |
| ADR 0019 — Receipt printing | PTD-14, OQ-02 | W2 | 06.7 |
| Hosting options paper | OQ-03 (the owner's decision; an ADR follows only if the owner chooses a target) | W7 | 06.6c for ingress; go-live |
| Updated decision register, business rules and acceptance criteria | Every entry the ADRs change | All | Each increment |

## 3. Workstreams

Each workstream lists its questions, its method, what only the owner can supply, its deliverable, and the criteria that close it.

### W0 Module boundary

- **Questions** Folder and namespace rules for the nine areas inside `Vietstar.Operations`; the architecture test that keeps areas from tangling; registration in each composition root; how `Production.Modules` and the test assembly list change.
- **Method** Read `src/Vietstar.Catalog` as the reference module and `tests/Vietstar.Architecture.Tests`; write the ADR. No spike is needed.
- **Closed when** ADR 0012 is approved and names the rule that would fail a build if an area reached into another's persistence.

### W1 Payment provider evaluation (DISC-01, DISC-06)

- **Questions** Those of roadmap section 5, and for each candidate: which refund channels of PBD-22 it makes possible (provider refund, full and partial; otherwise manual transfer); whether confirmation is a signed notification, an authoritative query, or both; how a transfer is bound to one order and amount; what happens when the customer edits the amount or description; how notifications reach a server that has no public address.
- **Method**
  1. With the owner's bank and legal form, list the candidates that are open to the business: at least one bank-transfer monitoring service, one gateway or wallet, and the bank's own interface where it exists.
  2. Check gate criteria from published documentation. A candidate that fails one is dropped: authenticated confirmation; a reference that binds order and amount; a way to test without real money or with trivial amounts; usable with the owner's account.
  3. Score the rest: refund interface, status query, retry policy, reference length after bank truncation, fees, settlement time, per-branch accounts, support.
  4. For the leading candidate, a spike adapter on a throwaway branch against the provider port and its test double: create a request, verify a notification, replay a duplicate, send a forged one, query a status.
  5. Decide the ingress (DISC-06): a path-restricted tunnel, provider polling only, or the production host of W7.
- **Owner supplies** Receiving bank and account type; legal form of the business; acceptable fees; whether money must arrive directly in the shop's account; a sandbox account at the leading candidate, opened by the owner.
- **Deliverable** ADR 0018 with the comparison table, the evidence for each gate, each PBD-22 channel marked available or unavailable, the list of secrets the integration needs and where each would be stored (none created).
- **Closed when** The owner has chosen a provider and an ingress, or has decided to ship without QR for now; BR-POS-122, 123 and 210 are confirmed or reworded.

### W2 Receipt printing (DISC-02)

- **Questions** Those of roadmap section 6: can the shop's devices print an 80 mm receipt from the browser acceptably (dialog, speed, Vietnamese diacritics, paper cut); if not, which other option fits.
- **Method** A static receipt template (a spike page, not application code) printed from each POS device and browser on the shop's printer; record what the cashier has to do per print.
- **Owner supplies** Printer model, interface and paper width; POS devices with operating system and browser; access to print a test page.
- **Deliverable** ADR 0019: browser printing is enough, or the chosen alternative with its installation and security cost.
- **Closed when** A test receipt printed on the shop's printer is accepted by the owner, or the alternative is approved.

### W3 Branch-scoped authorization (DISC-10)

- **Questions** Where the scope-registry contract lives so that a module other than Identity can implement it (`IScopeRegistry` is declared in `src/Vietstar.Identity/Features/Shared.cs`, and modules may not reference each other); every place that enforces `GlobalScopeOnly`; how a Global grant covers a branch request; how `AllowedScopes` becomes a SQL filter for lists and reports; how delegation and dominance behave with Branch scopes; what happens to grants of a deactivated branch; how the role and grant screens offer the scope again (finding ARC-09 removed it); the shape of the isolation harness.
- **Method** Read `src/Vietstar.Application/Authorization.cs` and the Identity access code; a spike branch with a fake registry in the Identity tests that accepts one Branch scope; run the existing identity and security suites against it.
- **Deliverable** ADR 0014; the list of enforcement points; a test design proving that existing Global grants keep their effect; the authorizer pattern the slice uses from its first command.
- **Closed when** The ADR is approved and the spike showed the existing suites passing with a Branch scope accepted.

### W4 Audit extension (DISC-11, DISC-09)

- **Questions** Which columns `audit_records` gains (branch, reason, outcome, detail); the format of the before/after detail and its allow-list of fields per action, so that no secret or free text of unknown content is stored; how a denied refund attempt is recorded when the pipeline rolls the command back; who may read operational audit records and how they are filtered by branch; expected growth; how ADR 0002's rule on audit content is amended.
- **Method** Read `src/Vietstar.Database/Pipeline/AuditLog.cs` and how failed sign-ins are recorded today; a sizing estimate from the assumed volume (OQ-04); the ADR.
- **Deliverable** ADR 0015 with the allow-list for the actions of 06.1 and 06.2 and the rule for adding an action later.
- **Closed when** The ADR is approved and the migration it implies is classified as an expansion.

### W5 Keycloak step-up (DISC-03)

- **Questions** Those of roadmap section 7: how Keycloak 26.8 is asked for a second factor and a fresh authentication, and what the ID token then states; what the BFF validates and stores on the session; how enrolment is required for the staff concerned and how a lost device is recovered; what changes for users who never refund; whether the Keycloak theme's one-time-code page needs presentation work (flows and form fields stay untouched).
- **Method** A spike on the disposable realm: a realm copy with the level-of-authentication step, a throwaway BFF endpoint, a test account with a test authenticator.
- **Owner supplies** Which staff may refund (OQ-09), on whose devices the authenticator runs, and who may reset a lost device.
- **Deliverable** ADR 0017 amending ADR 0009; the proposed realm change as a diff for review (not applied anywhere); a draft enrolment and recovery procedure.
- **Closed when** The spike shows five outcomes: step-up succeeds with a code; is refused without one; expires after the configured period; does not survive a new session; grants no permission by itself. The owner has answered OQ-09.

### W6 Inventory costing (DISC-04)

The owner retained moving weighted average and asked that negative-stock costing and variance handling be resolved here, before any financial costing is implemented.

- **Questions**
  1. At what cost is an issue valued when it takes the balance below zero: the last known average, a standard cost, or nothing until a receipt arrives?
  2. What does the next receipt do: post a variance for the covered shortage (the current proposal), revalue the covered issues, or neither?
  3. Where does a variance appear in reports: inside cost of goods sold of the receipt's date, or as its own line beside it?
  4. Is a shortage settled per covered movement or in aggregate per ingredient?
  5. How are an ingredient that was never received, production from provisional inputs, late-dated receipts and gains from counts valued?
  6. Which figures carry the "estimated" marker, and when does it clear?
  7. Rounding of unit costs and amounts across these steps.
- **Method** A spreadsheet simulation of at least three options over the same data: a month of receipts and sales for five ingredients, including a stock-out, a price rise, a production batch and a count. Compare reported cost against the true cost, the stability of past reports, and what has to be stored per movement.
- **Owner supplies** A month of real purchase prices and rough sales volumes if available; otherwise realistic invented data is used and labelled as such. Which matters more: reports that never change afterwards, or costs that are exact in hindsight.
- **Deliverable** ADR 0016 with worked examples that become test cases; replacement text for BR-POS-176 to 178 and 185 and for AC-US-POS-065-03 to 065-05 if the outcome differs from the proposal.
- **Closed when** The owner approves the ADR and every worked example reconciles: Σ cost on movements + variances = Σ cost of receipts for the quantities consumed.

### W7 Hosting (DISC-12)

- **Questions** What availability the shop needs during opening hours; what the shop does when the system or its internet connection is down (NFR-17); how much data may be lost and how long recovery may take with the existing backups; how provider notifications reach the server; monthly cost the owner accepts.
- **Method** An options paper comparing: staying on the DEMO laptop (demonstration and pilot only); a small machine at the shop behind a tunnel; a rented virtual machine in a nearby region; managed services. For each: availability, cost range (labelled as estimates with their source), data location, effort to operate, and what it changes in `infra/` and in secrets management. Nothing is provisioned.
- **Owner supplies** Opening hours, tolerance for outages, budget, any preference on where data is kept.
- **Deliverable** The options paper and the questions the owner must answer; an ADR only after the owner chooses.
- **Closed when** The owner has answered OQ-03 or has stated that the MVP is piloted on DEMO with its limits accepted in writing.

### W8 POS requirements for `DESIGN.md` (DISC-05)

- **Questions** How POS screens differ from the compact staff scale without leaving the design system.
- **Requirements the section must fix**
  - Touch targets of at least 44 px and the spacing between them; type sizes readable at arm's length; both orientations at 768 × 1024, and desktop.
  - The regions of the order screen (menu, order, total and actions) and how they reflow.
  - How the two independent statuses of an order are shown side by side without colour as the only signal.
  - Amount entry for cash: number pad, exact-amount shortcut, change display.
  - Loading, empty, error, permission-denied, session-expired and server-unreachable states at POS scale.
  - Keyboard operation and focus order; no hover-only controls.
  - Tokens from `packages/design-tokens` only; NG-ZORRO components only; none of the prohibited styles; Vietnamese copy.
  - The 80 mm receipt print template as a separate, print-only surface.
- **Method** Reference screens (visual references, never code to paste) for the slice first: order screen, cash payment, preparation list, opening a shift, the figures view. Tables, closing, refunds and reports follow with their increments.
- **Deliverable** A pull request adding the POS section to `DESIGN.md` with the approved references.
- **Closed when** The owner approves the section and the references of the slice's screens.

### W9 Decimal representation (DISC-07)

- **Questions** `numeric` precision and scale per kind of value; the C# value type and its single rounding function; decimal strings or scaled integers in the contracts; how the browser enters, shows and sends quantities without `number` arithmetic.
- **Method** A spike that sends 0.1 three times from a browser form to PostgreSQL and back and compares exactly (AC-US-POS-012-05).
- **Deliverable** ADR 0013.
- **Closed when** The ADR is approved and the round trip is exact.

### Deferred within discovery

DISC-08 (report and polling cost) needs realistic data volumes and runs before 06.8, with a first polling measurement in 06.5. It blocks nothing earlier.

## 4. Order of work

Three waves, by what each unblocks. Workstreams inside a wave are independent and can run in parallel.

```mermaid
flowchart LR
    subgraph Wave1[Wave 1: unblocks the first slice]
        W0[W0 Module boundary]
        W9[W9 Decimals]
        W8[W8 POS design section]
        W3[W3 Branch authorization]
        W4[W4 Audit extension]
    end
    subgraph Wave2[Wave 2: unblocks costing and refunds]
        W6[W6 Costing]
        W5[W5 Step-up]
    end
    subgraph Wave3[Wave 3: depends on owner inputs]
        W1[W1 Payment provider]
        W2[W2 Printing]
        W7[W7 Hosting]
    end
    Wave1 --> S[06.1 First vertical slice]
    W3 --> I2[06.2 Branch and access]
    W4 --> I2
    W6 --> I4[06.4 Costing]
    W5 --> I6b[06.6b Step-up and cash refunds]
    W1 --> I6c[06.6c QR payments]
    W7 --> I6c
    W2 --> I7[06.7 Receipts]
```

| Wave | Workstreams | Proposed effort | Starts when |
| --- | --- | --- | --- |
| 1 | W0, W9, W8, W3, W4 | W0 1 day, W9 2, W8 4, W3 3, W4 2 | The owner approves 06.0 |
| 2 | W6, W5 | W6 3 days, W5 4 | In parallel with wave 1, or with 06.1 |
| 3 | W1, W2, W7 | W1 5 days, W2 2, W7 2 | As soon as the owner's inputs for each exist |

The efforts are planning estimates in working days, not commitments. Wave 3 is limited by how soon the owner's inputs arrive, not by effort; it may run while 06.1 to 06.5 are built, because nothing before 06.6c depends on it.

## 5. What the owner is asked for

| Input | For | Blocks |
| --- | --- | --- |
| Approval to start 06.0 | All | Everything |
| Approval of the revised reporting definitions (PBD-31) and business date (PBD-32) | 06.1 | The slice's figures view |
| Review of the POS reference screens | W8 | 06.1 screens |
| A month of purchase prices and sales volumes, if available; the preference between stable reports and exact hindsight | W6 | 06.4 |
| Who may refund, on whose devices, who resets a lost device (OQ-09) | W5 | 06.6b |
| Bank, account type, legal form, fee tolerance; a sandbox account (OQ-01) | W1 | 06.6c |
| Opening hours, outage tolerance, budget, data location (OQ-03) | W7 | 06.6c ingress; go-live |
| Printer and POS device details; a test print (OQ-02) | W2 | 06.7 |

## 6. Exit criteria of 06.0

- Wave 1 deliverables are merged and approved; every decision in the 06.1 row of "Decisions that block implementation" says "Approved".
- Each remaining workstream is either closed or has a named owner input it waits for, with the increment it blocks.
- The decision register, the business rules and the acceptance criteria are updated wherever an ADR changed them, and the cross-document check passes again.
- No production code, migration, dependency, CI/CD change or deployment was made.
- The owner approves increment 06.1 explicitly before it starts.
