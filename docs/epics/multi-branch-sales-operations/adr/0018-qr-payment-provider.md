# ADR 0018 — QR payment provider, refund channels and notification ingress

**Status** Proposed, 2026-12-18 (EPIC-POS-001, discovery W1; addresses OQ-01, PBD-22, PTD-09, PTD-10, PTD-15, PTD-16). A proposal inside the epic folder. **The provider is the owner's choice and is not made here**: this ADR fixes what does not depend on the provider and records the recommendation. It cannot be accepted before the owner answers the three questions at the end.

## Context

QR payments must be confirmed by the server from an authentic source, never by a person (CBD-13). The comparison of providers, with every statement marked verified or unverified against the providers' own documentation, is in the [discovery paper](../discovery/w1-payment-provider.md). Its main results:

- A service that monitors the shop's own bank account (SePay) passes every gate with verified documentation: HMAC-signed notifications with a timestamp, a stable transaction identifier, a published retry schedule (8 sends over about 33 minutes), a list query for reconciliation, a test mode that sends notifications, direct settlement, sign-up open to a household business.
- **No evaluated provider offers a refund interface for an ordinary account.** The one that has one limits it to business accounts at a single bank.
- Notifications need an address reachable from the internet; today's only instance has none. Notifications can also be lost for good after the retry period.
- MoMo and the banks' own interfaces could not be evaluated: their documentation could not be read.

## Decision

Independent of the provider:

1. **A provider port inside the module** with four operations (create a payment request, verify a notification, query status, refund where it exists), one adapter per provider, and a test double used by every automated test (PTD-09).
2. **Two confirmation channels, each sufficient alone**: an authenticated notification, and a scheduled query by the worker for pending payments and once more after each business day. The system is correct with the query alone (BR-POS-114).
3. **Matching** A transfer confirms a payment only when its reference matches exactly one pending payment and the amount is equal. Everything else goes to the reconciliation queue and confirms nothing (BR-POS-104).
4. **Exactly once** The provider's transaction identifier is unique in the notification inbox; notifications may arrive in any order and any number of times (PTD-05).
5. **Reference** A short server-generated code of letters A to Z and digits, at most 20 characters, unique among active payments (INV-07). The length that survives between banks has no authoritative source and is confirmed in the provider's test mode.
6. **No provider call inside a command transaction** (PTD-10), and named service actors for the notification endpoint and the scheduled jobs (PTD-16).
7. **Ingress** Start with the query channel only, which needs nothing exposed. When a production host exists, add one public path for notifications: POST only, signature and timestamp verified, optionally limited to the provider's published addresses, nothing else exposed for it (PTD-15).
8. **Refund channels (PBD-22)** With an ordinary account the provider cannot refund. A QR payment is then returned by verified manual bank transfer, or by cash as the flagged exception under `operations.refunds.cash_for_qr`. BR-POS-122 remains for a provider that can refund.
9. **Secrets** One webhook signing key and one API token per environment, stored under `docs/security/secrets-management.md` and mounted as files. None was created; creating them needs the owner's approval.

Recommended provider, for the owner's decision: **SePay on the shop's own account**, with payOS as the alternative.

## Consequences

- Increment 06.6c can be built and verified entirely against the test double and, once the owner opens an account, the provider's test mode. No real payment is needed before go-live checks.
- Until a virtual account per order is available at the owner's bank, a payer can change the amount or description in their banking app; such transfers land in the reconciliation queue.
- Refunds of QR payments are manual work for staff. This is a property of bank transfers in Vietnam as far as the documentation shows, not of the design.

## Alternatives rejected

- **Confirmation by staff looking at the payer's screen**: against CBD-13.
- **Notification as the only channel**: lost notifications would leave payments pending forever, and it forces a public address before anything can be tested.
- **A gateway that holds the money** (card and wallet gateways): a contract, fees and settlement delay, and documentation that does not describe a QR on the shop's own screen.

## The owner decides (blocks 06.6c only)

1. Legal form and receiving bank and account type.
2. Whether manual bank transfer is acceptable as the normal QR refund.
3. The provider, after seeing its price for the shop's volume.
