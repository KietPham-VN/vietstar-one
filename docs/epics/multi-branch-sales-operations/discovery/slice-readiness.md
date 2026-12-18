# First vertical slice (06.1) — readiness assessment

**Status** Discovery result, 2026-12-18. Increment 06.1 has **not** started and starts only with the owner's explicit approval. This paper says what discovery established about the slice of [roadmap section 9](../implementation-roadmap.md#9-first-vertical-slice-061), what still has to be decided before it, and what would be the first work in it.

## 1. Verdict

| Part of the slice | Ready to start? | Waiting for |
| --- | --- | --- |
| Backend: module, contracts, migration, handlers, tests | **Yes, once the owner approves** | ADR 0012, ADR 0013, the authorizer pattern of ADR 0014, and the business proposals of section 3 |
| Screens: order, cash payment, preparation, open shift | **Not yet** | The POS design principle and reference screens for these four screens |
| Screen: figures view, and the configuration screens (branch, item, ingredient, recipe, receipt of stock) | Yes, with the backend | They use the existing compact staff scale; no design change |

Nothing external blocks the slice: it needs no payment provider, no printer, no second factor, no production host and no branch-scoped grant.

## 2. What discovery established for the slice

| Topic | Finding | Source |
| --- | --- | --- |
| Authorization | Every request can be checked at its branch from the first commit while only Global grants exist, because a Global grant already covers a branch. No change to Identity's authorization code in 06.1 | [W3](w3-branch-scoped-authorization.md), facts 1 and 2 |
| Authorizers reading data | An authorizer runs inside the command transaction, so it can resolve an order's branch before checking | `CommandTransactionBehavior.cs:27-37` |
| Audit | The existing audit record is enough for the slice; every handler appends one, and the existing architecture test enforces it | [W4](w4-audit-extension.md), facts 2 and 4 |
| Permissions | New codes are added to Identity's central list; at server start the catalog sync writes them and gives them to the Administrator role. So an administrator can use the slice without any manual grant | `Permissions.cs:31-47`; `SyncPermissionCatalog.cs:70-107` |
| Numbers | Whole-VND `int64` already travels end to end as `bigint`. Quantities and costs follow the same path as scaled integers | [ADR 0013](../../../adr/0013-decimal-quantities-and-costs.md) |
| Business date | Nothing exists; the slice adds one conversion function and stores the date on orders, served lines and shifts | [ADR 0012](../../../adr/0012-operations-module-boundary.md), point 6 |
| Costing | The slice computes no cost. If ADR 0016 is accepted first, the ledger's cost columns are created in their final form | [W6](w6-inventory-costing.md) |
| Registration | The places a new module must be added to are known and listed; CI needs no new rule | ADR 0012, Context |
| Tests | A module test project on real PostgreSQL, as Catalog has; the E2E flow runs on the candidate stack with OIDC sign-in | `tests/Vietstar.Catalog.Tests`; `docs/deployment/candidate.md` |

## 3. Decisions the slice needs before it starts

From the register's blocking table, with what changed in discovery:

| Decision | State |
| --- | --- |
| PTD-01 one module | Accepted 2026-12-18 (ADR 0012) |
| PTD-06, PBD-15 decimals, units, precision | Accepted 2026-12-18 (ADR 0013) |
| PTD-04 ledger plus balance row; PTD-05 exactly-once by three layers | Proposed; unchanged by discovery |
| Authorizer pattern (part of PTD-02) | Accepted 2026-12-18 (ADR 0014); only its points 4, 5 and 9 are needed in 06.1 |
| PTD-13 POS layout | Design requirements proposed; reference screens missing |
| PBD-31 reporting bases, PBD-32 business date | Proposed (PBD-31 was revised as the owner directed; its definitions await approval) |
| PBD-02, 04, 09, 16, 30 | Proposed; unchanged |
| PBD-05 | Approved |

## 4. First tasks of 06.1, in order

1. Reference screens for the order screen (landscape and portrait), cash payment, preparation list and open shift; owner review.
2. Module skeleton and registration; the architecture tests of ADR 0012 and ADR 0014 (area rule, request scope markers, permission lists equal); an empty migration classified as an expansion.
3. The decimal round-trip test and the business-date test around midnight in `Asia/Ho_Chi_Minh`.
4. The steps of roadmap section 9.1 in their order, each with its named tests.

## 5. Risks for the slice

| Risk | Blocking? | Handling |
| --- | --- | --- |
| Reference screens are not approved in time | Blocks the four POS screens only | Backend and compact screens proceed; the E2E demonstration waits for the screens |
| The runtime image lacks time-zone data for `Asia/Ho_Chi_Minh` | No | Not checked in discovery; the business-date test shows it on the first day; the fix is an image or globalization setting inside the slice's pull request |
| Deploying a release that contains the slice gives every existing Administrator the new permissions | No | This is how the catalog sync works today; nothing is deployed to DEMO without the owner's approval for that deployment |
| The module grows faster than its internal rules | No | The area test and the file-size ratchet from the first commit |
| Lock contention on the stock balance row under parallel sales | No | INV-04 is tested with parallel callers in the slice (NFR-10) |

## 6. Not verified

- No code of the slice was written or run.
- The candidate stack was not started during discovery.
