# EPIC-POS-001 — Multi-branch Sales & Operations Management

**Status** Proposed specification, revision 4 of 2026-12-18, written against `main` at `9f32987`. Revision 3 followed the owner's second review and added the results of Phase 06.0 discovery; revision 4 records the owner's approval of increment 06.1, moves the accepted ADRs 0012 to 0014 to [`docs/adr/`](../../adr) and adds the [06.1 implementation plan](implementation-plan-06.1.md) with the POS reference screens. This folder is the specification and the plan; the code of increment 06.1 is built on its own branch and reviewed in its own pull request (CBD-27).

The epic extends Vietstar One with a point of sale and branch operations for Vietstar Coffee: staff record a customer order once, and payments, ingredient consumption, stock movements, shift reconciliation, sales reports and estimated gross profit derive from it. One branch operates today; the model supports more without redesign.

## Documents

Each requirement has one authoritative location; the other documents refer to it by identifier.

| Document | Authoritative for |
| --- | --- |
| [Epic specification](epic-specification.md) | Context, objectives, actors, scope, terminology, reporting definitions, business rules (`BR-POS-*`), domain invariants (`INV-*`), non-functional requirements (`NFR-*`), business risks (`RISK-*`), epic Definition of Done |
| [Features and user stories](features-and-user-stories.md) | Features (`FEAT-POS-*`), user stories (`US-POS-*`), acceptance criteria (`AC-US-POS-*`), traceability matrices |
| [Process and domain design](process-and-domain-design.md) | Process diagrams, lifecycles and transition tables, conceptual domain model, transactional boundaries, module responsibilities, permission matrix |
| [Implementation roadmap](implementation-roadmap.md) | Existing capability inventory, architecture impact, discovery tasks (`DISC-*`), increments, migration, testing, quality gates |
| [Phase 06.0 discovery plan](discovery-plan.md) | Workstreams, methods, owner inputs, deliverables and exit criteria of the discovery increment |
| [Discovery results](discovery) | One paper per workstream of Phase 06.0: findings read from the code, a throwaway spike, a simulation, and research with every statement marked verified or unverified. Indexed in the decision register |
| [Proposed ADRs](adr) | ADR 0015 to 0019 as proposals. An ADR moves to `docs/adr/` when the owner accepts it; ADR 0012 to 0014 were accepted on 2026-12-18 and are there |
| [Increment 06.1 plan](implementation-plan-06.1.md) | Scope, design, test list and order of work of the first vertical slice; the approved POS reference screens, the production frontend and the acceptance traceability |
| [Increment 06.2 plan](implementation-plan-06.2.md), [increment 06.3 plan](implementation-plan-06.3.md) | Scope, decisions, test list and acceptance traceability of branch access (complete) and of menu, ingredients and recipes (in progress) |
| [Decision register](decision-register.md) | Confirmed (`CBD-*`), proposed business (`PBD-*`), proposed technical (`PTD-*`), open questions (`OQ-*`), deferred capabilities (`DEF-*`), the status of each, the owner decisions still outstanding, and which of them block implementation |

## Size of the specification

| Item | Count |
| --- | ---: |
| Features | 15, plus audit as a cross-cutting requirement |
| User stories | 70 (65 Must, 4 Should, 1 Could) |
| Acceptance criteria | 417, of which 110 describe a refusal, failure or exception |
| Business rules | 196 |
| Domain invariants | 13 |
| Non-functional requirements | 18 |
| Decisions | 27 confirmed, 39 proposed business, 20 proposed technical, 14 open questions, 26 deferred capabilities |
| Discovery tasks | 12, in 10 workstreams; 9 papers, 8 proposed ADRs and one slice readiness assessment produced |
| Diagrams | 14 (Mermaid), all rendered |

## Identifier conventions

| Identifier | Example | Stability |
| --- | --- | --- |
| Epic | `EPIC-POS-001` | Fixed |
| Feature | `FEAT-POS-008` | Fixed |
| User story | `US-POS-030` | Never renumbered; a removed story keeps its number retired |
| Acceptance criterion | `AC-US-POS-030-04` | Numbered within its story; never reused |
| Business rule | `BR-POS-054` | Never renumbered or reused; gaps in the sequence carry no meaning |
| Invariant, non-functional requirement, risk | `INV-04`, `NFR-10`, `RISK-03` | Never reused |
| Decision | `CBD-08`, `PBD-14`, `PTD-01`, `OQ-01`, `DEF-17` | Never reused; a decided proposal keeps its identifier and gets a status |

Automated tests written later cite these identifiers; keep them stable.

## How to review revision 3

1. Read "Owner's second review of 2026-12-18 and Phase 06.0 discovery" and "Owner decisions outstanding" in the decision register.
2. Confirm or change the promotional refund policy ([evaluation](discovery/promotional-refund-policy.md)).
3. Read the proposed ADRs in the order 0012, 0013, 0014, 0015 (needed for 06.1 and 06.2), then 0016 and 0017, then 0018 and 0019, which wait for your inputs.
4. Read the [slice readiness assessment](discovery/slice-readiness.md). Increment 06.1 starts only with your explicit approval.

## How the first two revisions were reviewed

1. Read "Owner review of 2026-12-18" and "Owner decisions outstanding" at the top of the decision register. Nothing there has been assumed: a recommendation is the working text of the documents, never the owner's answer.
2. Read section 9 of the epic specification (the five reporting bases and the worked example) and the refund rules BR-POS-123, 126, 209 and 210.
3. Read the story review at the top of the user stories and confirm or reject its three priority changes.
4. Read section 9 of the roadmap (the first vertical slice) and confirm the revised sequence of section 8.
5. Read the discovery plan and approve increment 06.0 if the work should start. Implementation does not start with that approval; 06.1 needs its own.

## Revision 2 (2026-12-18)

Changes made after the owner's first review. Identifiers were kept; no story, rule or criterion was renumbered or removed.

| Area | Change |
| --- | --- |
| Decisions | Every `PBD` and `PTD` has a status. PBD-05 and PBD-06 approved; PTD-01 and PTD-19 approved in principle; PBD-14 direction retained with its detail moved to discovery; PBD-22, PBD-26 and PBD-31 revised; PBD-23 retained as Should with invariants; PBD-39 added. New sections list what the review decided and every owner decision still outstanding |
| Reporting (PBD-31) | Five separate bases: order bookings, fulfilled sales (a line is a sale when it is served, not when the order is created), collections, refunds, inventory cost. Section 9 of the epic specification rewritten with a new worked example; BR-POS-187, 190, 191, 195, 198 reworded; BR-POS-211 and 212 added |
| Refunds (PBD-22, PBD-23) | Original method first; verified manual bank transfer second; cash for a QR payment only as a flagged exception with its own proposed permission (BR-POS-123 reworded, BR-POS-210 added). A refund covers only served or canceled lines (BR-POS-209). The amount of a line refund on a promotional order is defined (BR-POS-126) |
| Stories | Review of all 70 for scope, overengineering, duplication and priority: US-POS-052 to Must, US-POS-015 to Should, US-POS-003 to Could; one promotion type built instead of three; criteria reworded to the new bases; 7 criteria added |
| Roadmap | A first vertical slice as increment 06.1, with its criteria, limits and demonstration; later increments moved one number up; step-up and cash refunds (06.6b) now precede QR payments (06.6c); three discovery tasks added (DISC-10 to 12) |
| Discovery | New document: the Phase 06.0 discovery plan |
| Diagrams | Three diagrams added (reporting bases, refund channel, discovery waves); all Mermaid diagrams rendered and checked |

## Revision 4 (2026-12-18)

| Area | Change |
| --- | --- |
| ADRs | 0012, 0013 and 0014 passed a final consistency review (recorded in each) and were accepted and moved to `docs/adr/`. The review added: explicit transaction boundaries and a business date independent of the image's time-zone data (0012); scaled-integer fingerprints, fixed unit factors and range limits (0013); fail-closed handling of unknown resources and the meaning of a Global grant (0014) |
| Owner directions | Promotional refund policy P1 and costing option A approved in principle; audit reasons as structured codes with a bounded note (ADR 0015 revised); individual MFA for refund-capable staff; provider, printer, hosting and legal receipt deferred. Recorded in the [decision register](decision-register.md#owners-approval-of-increment-061-2026-12-18) |
| Plan | New [06.1 implementation plan](implementation-plan-06.1.md) and four reference screens |

## Revision 3 (2026-12-18)


Changes made after the owner's second review. Identifiers were kept; no story, rule or criterion was renumbered or removed.

| Area | Change |
| --- | --- |
| Approvals recorded | Start of 06.0; the revised sequence (PTD-19); US-POS-052 Must, US-POS-015 Should, US-POS-003 Could; PBD-39; the dedicated `operations.refunds.cash_for_qr` permission; item-level refunds as a Should |
| Promotional refunds | BR-POS-126 reworded to the owner's preferred policy (the line's net amount as frozen at payment; a free item refunds nothing; nothing is repriced); BR-POS-213 added (flag when a refund or cancellation leaves the promotion unearned); AC-US-POS-048-04, 048-06 and 048-07 reworded. The policy awaits confirmation |
| Costing (PBD-14) | BR-POS-176, 177, 178 and 190 and AC-US-POS-065-04 reworded to the result of the simulation: provisional cost, variance on the receipt's own movement, no earlier movement changed. Proposals until ADR 0016 is accepted |
| Step-up (PTD-08) | The assumption that the token's authentication time shows a fresh second factor was disproved by the spike and corrected in the roadmap, the register and one diagram |
| Discovery | New folders `discovery/` and `adr/`; the register indexes every result and lists the decisions still outstanding |

## Language

The specification is in English, like the rest of `docs/`. Application copy stays Vietnamese without a translation layer (`DESIGN.md`); Vietnamese terms in these documents are suggestions for that copy.
