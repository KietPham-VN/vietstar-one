# W1 — QR payment provider and reconciliation (DISC-01, DISC-06)

**Status** Discovery result, 2026-12-18, from published documentation only. Basis of [proposed ADR 0018](../adr/0018-qr-payment-provider.md). No account was opened, no credential created, no bank account connected and no payment made. The provider is the owner's choice (OQ-01); this paper recommends one and says what the choice depends on.

**How to read the evidence** "Verified" means the statement was read today on the provider's own documentation page, cited by number in section 8. "Unverified" means the page could not be read or does not say; nothing unverified is used as a reason for the recommendation. The six statements the recommendation rests on (webhook signature, retries, source addresses, transaction list, refund limits at SePay; no sandbox at payOS) were each read a second time independently.

## 1. What the MVP needs from a provider

From CBD-13 and BR-POS-102 to 114: a QR code bound to one order and amount; confirmation by the server, authenticated, never by a person reading a screen; safe handling of duplicates, delays and reordering; a way to reconcile when a notification is lost; a defined refund path (PBD-22); a way to test without real money.

## 2. Candidates

| Approach | Candidates looked at |
| --- | --- |
| A. Monitoring of the shop's own bank account (money arrives directly) | SePay, Casso Flow |
| B. Payment link or gateway | payOS (direct to the shop's account), VNPAY, ZaloPay, MoMo |
| C. A bank's own interface | BIDV, VietinBank, OCB, TPBank, MB, ACB |

**Dropped for lack of readable documentation** MoMo (its developer site could not be opened) and every bank's own portal (none could be read). They are not rejected on merit; they could not be evaluated.

**Dropped on fit** VNPAY's documented flow is a redirect checkout, with no page describing a QR shown on the shop's own POS screen, and its fees and eligibility are not published [10]. ZaloPay's dynamic QR guide is written for its own app; its fit for bank-app payers and its settlement terms are not documented on the pages read [11][12]. Both need a merchant contract and hold the money before settling it (unverified, the usual gateway model).

## 3. Comparison of the three that fit

| Criterion | SePay | Casso Flow | payOS |
| --- | --- | --- | --- |
| Binding to one order | Verified: a payment code in the transfer description (prefix of 2 to 5 characters and 1 to 30 digits or letters), or a virtual account per order with the amount enforced by the bank at some banks [4][5] | Verified: order identifier parsed from the description; a wrong amount is left to the integrator [7] | Verified: integer order code and amount; description limited to 9 characters for some bank links; a virtual account per order in "VietQR Pro" [8][9] |
| Notification authentication | Verified: HMAC-SHA256 over `{timestamp}.{raw body}` in `X-SePay-Signature` with `X-SePay-Timestamp`, a 5-minute window; an API key or OAuth 2.0 as alternatives [13] | Verified: signature header over the sorted payload with the webhook key (SHA-512) [17][18] | Verified: HMAC-SHA256 over sorted fields with the channel key [20] |
| Source addresses | Verified: published list of sending addresses, which may change [14] | Unverified | Unverified |
| Retry of failed deliveries | Verified: 8 sends over about 33 minutes; connection failures always, error responses only when an option is switched on; no ordering guarantee; deduplicate on the transaction `id` [16] | Verified: up to 17 retries over 24 hours, then the webhook is paused; after 7 days paused the missed transactions cannot be replayed [19] | Not documented on the pages read |
| Status query for reconciliation | Verified: one transaction, and a list by date range or `since_id`; 3 requests a second [24] | Verified: list by date range and by identifier; 2 to 60 requests a minute by plan [26][27] | Verified: one payment request by identifier; **no list by period** in the interface index [8] |
| Refund interface | Verified: exists, **only for VietinBank business accounts**; other banks are refused; partial amounts allowed; asynchronous; idempotency key required [30] | Verified: none [26] | Verified: none; a separate payout interface exists [8] |
| Test without real money | Verified: test mode and sandbox hosts; simulated transactions fire notifications [35][36][37] | Verified: a test button and a demo account [17] | Verified: **no sandbox**; testing is done with small real payments [38] |
| Public address needed | Verified: the notification address must be reachable from the internet; private addresses are refused [14]. Confirmation by polling the list is technically possible [24] | Verified: public HTTPS address required [19] | Not stated |
| Who may sign up; where money goes | Verified: individual, household-business and company accounts, depending on the bank; money goes to the shop's account "without any intermediate wallet" [6][40][41] | Unverified | Verified: company, or individual and household business; money goes directly to the bank account [42][43] |
| Banks | Verified: Vietcombank, VPBank, ACB, Sacombank, VietinBank, MB, BIDV, MSB, TPBank, KienLongBank, Shinhan, OCB. Virtual account per order: BIDV, VietinBank and Shinhan for companies, Sacombank for individuals and sole proprietors, Vietcombank for companies and sole proprietors [25][40][45] | "10+", names not captured | ACB, BIDV, KienlongBank, MB, OCB, VPBank, MSB, Vietcombank [47] |
| Price | Verified: free for 50 transactions a month; paid plans from 120,000 VND a month, by monthly transaction count [45]. The price at this shop's volume (about 15,000 transactions a month if every order paid by QR) was not captured | Not captured | A blog post of the provider: free tiers for 100 and 500 transactions, prepaid annual bundles "from 350 VND per transaction" [46]; no price list found |
| Availability commitment | None published. Notifications are lost if the endpoint is down longer than the retry period [16] | None found | None found |

## 4. General facts about VietQR transfers

| Fact | Status |
| --- | --- |
| A QR for one transaction is a "dynamic" QR (point-of-initiation value 12); it can carry the amount and a purpose text | Verified, NAPAS QR specification v1.5.2 [1] |
| How many characters of the description survive between banks | **No authoritative figure found.** Sources give 25, 50 and 94 [1][2][3]. Assumption used below: a reference of at most about 20 characters, A to Z and digits only |
| Whether the payer can change the amount or description of a plain account QR | Unverified; assumed yes, because the fields are pre-filled in the payer's banking app. A virtual account per order lets the bank enforce the amount at some banks [5] |
| Whether a "refund to source" exists for account-to-account transfers | Unverified; no NAPAS or State Bank source found. In practice a refund is a new outgoing transfer |

## 5. Recommendation

**SePay monitoring of the shop's own bank account, with a dynamic VietQR per order, HMAC-signed notifications, and a scheduled reconciliation query.** It is the only candidate that passes every gate with verified documentation: authenticated notification with replay protection, a stable identifier to deduplicate on, a published retry schedule, a list query for reconciliation, a test mode that sends notifications, direct settlement into the shop's account, and sign-up open to a household business.

Runner-up: payOS, with a cleaner order model, but no test environment, no documented retry policy and no list query for reconciliation.

**What this means for the specification**

| Topic | Consequence |
| --- | --- |
| Reference | The order's payment reference is a short code (for example a 2-letter prefix and 8 to 10 digits), generated by the server and unique among active payments (INV-07) |
| Matching | A notification confirms a payment only when the code matches one pending payment **and** the amount is exactly equal. Anything else (no code, unknown code, different amount, second transfer for a paid order) goes to the reconciliation queue and confirms nothing (BR-POS-104) |
| Duplicates and order | The provider's transaction `id` is unique in the notification inbox (PTD-05); notifications may arrive in any order |
| Lost notifications | A worker task queries the transaction list from the last seen identifier every few minutes while payments are pending, and once after each business day (BR-POS-114). With this task the system also works with no public address at all, only slower |
| Refunds (PBD-22) | **Refund by the original method is not available**, except for a VietinBank business account. With any other account the channels are the verified manual bank transfer and the cash-for-QR exception. BR-POS-122 stays as the rule for the case where a provider refund exists; BR-POS-123 and 210 are the rules in force |
| Upgrade path | A virtual account per order at a supporting bank makes the bank reject a wrong amount. Whether it is available depends on the owner's bank and legal form |

## 6. Notification ingress (DISC-06)

| Option | Works with | Assessment |
| --- | --- | --- |
| A. Polling only: the worker queries the provider; nothing is exposed | Any hosting, including today's laptop behind Tailscale | Simplest and safest. Confirmation delay equals the polling interval (for example 5 seconds while a payment is pending: within the 3 requests a second limit [24]). Whether the provider's list shows a transfer as fast as its notification is unverified and must be measured in test mode |
| B. One public path on a server with a public address | A rented server (see [hosting options](w7-hosting-options.md)) | Notification arrives directly at the reverse proxy; the path accepts POST only, checks the signature and timestamp, and may be limited to the provider's published addresses |
| C. One public path through a tunnel | A machine without a public address | Cloudflare Tunnel can expose a single path and answer 404 for everything else (verified in its documentation); it adds an external account and a moving part |

**Recommendation** Build both confirmation channels behind the provider port as specified (PTD-09): notification and query. Start with A, which needs no decision on hosting, and add B when a production host exists. The system must be correct with A alone, because notifications can be lost in any case.

## 7. Blocking decisions and questions for the owner

Blocks increment 06.6c only; nothing here blocks 06.1 to 06.6b.

1. Legal form (household business or company) and the receiving bank and account type. This decides whether a virtual account per order and any refund interface exist at all.
2. Is a manual bank transfer by staff acceptable as the normal way to return a QR payment?
3. Is a monthly fee by transaction volume acceptable, and should every order be payable by QR (about 15,000 transactions a month at the assumed volume) or only some?

When the owner wants to proceed: the owner opens the provider account and its test mode; credentials are stored under `docs/security/secrets-management.md` with the owner's approval. Secrets the integration would need: one webhook signing key and one API token per environment.

## 8. Not verified

- Everything marked unverified above; in particular MoMo and the banks' own interfaces were not evaluated at all.
- Prices at the shop's volume, any availability commitment, and the delay between a transfer and its appearance in the provider's list.
- The provider's statement that notifications do not cover accounts that use only a static NAPAS QR or a terminal virtual account [15] must be clarified for the chosen bank.
- No spike adapter was written: it needs the owner's test account.

## 9. Sources (read 2026-12-18)

1. NAPAS, QR format specification v1.5.2: https://vietqr.net/portal-service/download/documents/QR_Format_T&C_v1.5.2_EN_102022.pdf
2. https://www.vietqr.io/danh-sach-api/link-tao-ma-nhanh/
3. https://docs.sepay.vn/tao-qr-code-vietqr-dong.html
4. https://developer.sepay.vn/vi/sepay-webhooks/cau-hinh-ma-thanh-toan
5. https://developer.sepay.vn/vi/sepay-api/v2/don-hang/tao-don-hang
6. https://developer.sepay.vn/vi/cong-thanh-toan/gioi-thieu
7. https://flow.casso.vn/docs/v3/tai-nguyen-khac/tich-hop-xac-nhan-thanh-toan/
8. https://payos.vn/docs/api/
9. https://payos.vn/docs/cau-hoi-thuong-gap/
10. https://sandbox.vnpayment.vn/apis/docs/thanh-toan-pay/pay.html
11. https://docs.zalopay.vn/docs/specs/order-create/
12. https://docs.zalopay.vn/docs/guides/payment-acceptance/qrcode/dynamic-qr/
13. https://developer.sepay.vn/vi/sepay-webhooks/xac-thuc
14. https://developer.sepay.vn/vi/sepay-webhooks/bao-mat and https://developer.sepay.vn/vi/dia-chi-ip
15. https://developer.sepay.vn/vi/sepay-webhooks/tich-hop-webhook
16. https://developer.sepay.vn/vi/sepay-webhooks/xu-ly-loi
17. https://flow.casso.vn/docs/v3/webhook/gia-lap-giao-dich-den/
18. https://raw.githubusercontent.com/CassoHQ/casso-webhook-v2-verify-signature/main/README.md
19. https://flow.casso.vn/docs/v3/webhook/thiet-lap-webhook-thu-cong/
20. https://payos.vn/docs/tich-hop-webhook/kiem-tra-du-lieu-voi-signature/
24. https://developer.sepay.vn/vi/sepay-api/v2/giao-dich/danh-sach and https://developer.sepay.vn/vi/sepay-api/v2/xac-thuc
25. https://developer.sepay.vn/vi/sepay-api/v2/gioi-thieu
26. https://flow.casso.vn/docs/v3/casso-api/api/
27. https://flow.casso.vn/bang-gia/
30. https://developer.sepay.vn/vi/sepay-api/v2/hoan-tien/hoan-tien-giao-dich
35. https://docs.sepay.vn/gia-lap-giao-dich.html
36. https://developer.sepay.vn/vi/tien-ich-khac/test-mode
37. https://developer.sepay.vn/vi/sepay-api/v2/sandbox
38. https://payos.vn/docs/moi-truong-test/
40. https://docs.sepay.vn/them-tai-khoan-ngan-hang.html
41. https://docs.sepay.vn/dang-ky-sepay.html
42. https://payos.vn/docs/huong-dan-su-dung/xac-thuc-to-chuc
43. https://payos.vn/
45. https://sepay.vn/bang-gia.html
46. https://payos.vn/bieu-phi-cong-thanh-toan-2026-payos-vnpay-momo-onepay-ben-nao-re-nhat/
47. https://payos.vn/docs/huong-dan-su-dung/kenh-thu/ket-noi-tai-khoan/ngan-hang-acb
