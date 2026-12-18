# W7 — Production hosting and webhook reachability (DISC-12)

**Status** Options paper, 2026-12-18, from published pages. Where the system runs for daily shop use is the owner's decision (OQ-03); an ADR follows only after it. Nothing was provisioned, and nothing in `infra/`, DEV or DEMO was changed.

"Verified" means read today on the cited page. Prices exclude tax and can change. This paper is not legal advice.

## 1. Starting point

- The only running instance is DEMO on the owner's laptop, reachable through Tailscale (`AGENTS.md`, `docs/deployment/cutover.md`). A shop cannot sell when that laptop is off or away.
- The stack is containers: server, worker, renderer, PostgreSQL, Keycloak, object store and a reverse proxy, managed by Terraform on one Docker host, with blue-green deployment (ADR 0006, ADR 0011) and encrypted backups.
- Load is small: a handful of devices, about 500 orders a day per branch (assumed, OQ-04).

## 2. Options

| | A. Stay on the DEMO laptop | B. A small computer at the shop | C. A rented server in Vietnam | D. A rented server in Singapore | E. Managed platform services |
| --- | --- | --- | --- | --- | --- |
| Works when the shop's internet is down | No (devices reach it through Tailscale) | **Yes**, on the shop's network | No | No | No |
| Works when the shop has a power cut | No | Only with a battery backup | Yes, for devices with mobile data | Yes, same | Yes, same |
| Several branches | Poor | Poor: other branches depend on one shop's connection | Good | Good | Good |
| Availability | None promised | None promised; depends on shop power, connection and the device | 99.9 % stated by one provider (verified [1]) | 99.9 % and 99.99 % stated (verified [2][3]) | Varies |
| Cost for about 4 processors, 8 GB memory | 0 | Hardware once (not priced here) plus electricity | About 449,000 VND a month on a 12-month term at one provider (verified [1]); other providers' prices unverified | About 48 to 50 USD or EUR a month (verified [2][3][4]) | Several services together; not priced, likely more |
| Latency from the shop | Depends on the laptop's location | Local | Low (assumed under 20 ms) | Assumed 30 to 60 ms; international links from Vietnam have had outages | Region-dependent |
| Provider notifications for QR payments | Polling only, or a tunnel | Polling only, or a tunnel | Direct to one path of the reverse proxy | Same | Same |
| Data location | Owner's device | Shop | Vietnam | Abroad | Abroad |
| Who looks after it | Owner | Someone at the shop: power, disk, replacement | Provider for hardware; us for the stack | Same | Provider for more of it |
| Change to this repository | None | A new Terraform environment like DEMO; a tunnel or polling | A new Terraform environment like DEMO on a remote Docker host; secrets configuration for it (owner approval) | Same | Large: the stack assumes one Docker host |
| Fit | Demonstration and a supervised pilot only | Only if selling without internet is essential | **Simplest suitable** | Suitable; raises the data-location question | Poor fit for this stack |

## 3. Webhook reachability

Independent of the host, the system is designed to confirm QR payments by querying the provider when no notification arrives ([provider paper](w1-payment-provider.md), section 6). So no option is ruled out by reachability:

| Host | Reachability |
| --- | --- |
| C, D, E | One public path on the reverse proxy, POST only, signature and timestamp checked, optionally limited to the provider's published addresses. The rest of the application can stay private or public as the owner decides |
| A, B | Polling only is enough. If notifications are wanted: Cloudflare Tunnel makes outbound-only connections, can match one path and answer 404 for all others (verified [5][6]), and is free at this size (verified [7]). Tailscale Funnel can also publish one path, but only on a `ts.net` name, with fixed ports, no filtering, and is still in beta (verified [8]); weaker for this purpose |

## 4. Data-location rules (to be confirmed by a professional)

- One law firm reads Decree 53/2022 as requiring certain domestic service providers to store users' data in Vietnam, and calls its scope unclear (verified as that firm's reading, 2022 [9]). Whether it applies to a coffee shop's own sales system is not established here.
- The Personal Data Protection Law (No. 91/2025/QH15) took effect on 1 January 2026; a law firm's summary says household businesses and micro-enterprises are exempt from some duties unless they process sensitive data or large volumes (verified as that summary [10]).
- Storing personal data abroad is described in secondary sources as a cross-border transfer with an assessment to file (unverified).
- The system stores staff accounts and sales; the MVP keeps no customer records (BR-POS-072). Practical reading: hosting inside Vietnam avoids the cross-border question. This is an inference, not advice.

## 5. Recommendation

1. **Pilot on DEMO with its limits accepted in writing**, as the specification already assumes, through increment 06.5 at least. Nothing needs deciding now.
2. **For daily use, option C: one rented server in Vietnam** running the existing stack as a new environment modelled on DEMO. Lowest verified cost, a stated availability, domestic data, direct notification path, and the least change to how the system is operated today.
3. Choose B instead only if the owner answers that the shop must keep selling through the system while its internet is down. The honest alternative for that case with C is the manual fallback of NFR-17: paper notes, entered afterwards.

A production environment is a project of its own (new Terraform environment, secrets configuration, backups, monitoring, a deployment approval path). It is outside this epic's increments and needs the owner's explicit approval at each step that `AGENTS.md` lists.

## 6. Decisions this blocks

| Decision | Blocks |
| --- | --- |
| Where daily use runs | Go-live. Not 06.1 to 06.9, which are built and verified on the candidate stack |
| Whether a public notification path exists | Nothing: 06.6c is built with both channels and is correct with polling alone |

## 7. Questions for the owner (OQ-03)

1. Must the shop keep selling through the system when its internet is down, or is paper for that time acceptable?
2. Opening hours, and how long an outage is tolerable during them.
3. A monthly budget for hosting.
4. Any preference or advice on keeping the data in Vietnam.
5. Who is the contact when the server needs attention.

## 8. Not verified

- Latency figures and outage behaviour are assumptions.
- Prices of Vietnamese providers other than the one cited; whether the cited plan's 55 GB disk is enough with backups and images (it may need a larger plan).
- Legal statements are summaries of two law-firm articles and need professional confirmation.

## 9. Sources (read 2026-12-18)

1. https://azdigi.com/x-platinum-vps/
2. https://www.hetzner.com/cloud/regular-performance and https://www.hetzner.com/cloud-singapore/
3. https://www.digitalocean.com/pricing/droplets and https://www.digitalocean.com/sla/cpu-droplets
4. https://aws.amazon.com/lightsail/pricing/
5. https://developers.cloudflare.com/cloudflare-one/networks/connectors/cloudflare-tunnel/
6. https://developers.cloudflare.com/cloudflare-one/networks/connectors/cloudflare-tunnel/do-more-with-tunnels/local-management/configuration-file/
7. https://www.cloudflare.com/plans/zero-trust-services/
8. https://tailscale.com/kb/1223/funnel and https://tailscale.com/kb/1311/tailscale-funnel
9. https://www.tilleke.com/insights/what-do-vietnams-new-data-localization-requirements-mean-for-domestic-enterprises/
10. https://www.tilleke.com/insights/vietnams-new-personal-data-protection-law-a-closer-look/37/
