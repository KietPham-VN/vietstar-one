# Phase 05.4 defect verification

Status of the defects found by the Phase 05.4 audit
([phase-05.4-codebase-refactoring.md](phase-05.4-codebase-refactoring.md), table D1–D18) and of
those found while fixing them (D19–D21). Each fix has its own commit and a regression test that
fails without it, unless the row says otherwise. Commits are on `main`.

| ID | Status | Root cause | Regression test or check | Commits |
|---|---|---|---|---|
| D1 | Fixed and measured | Tonic decoded whole messages before authentication, with an 11 MiB limit on every catalog method and no proxy body limit. Measured before the fix: 40 stalled anonymous 10 MiB uploads took the verify server from 10 MiB to 437 MiB. After the fix (image from 79121df on the verify instance): all 40 were refused at once with `Unauthenticated` and memory stayed at 19–21 MiB | `transport-grpc` admission unit tests (4); `tests/catalog.rs` `oversized_and_unauthenticated_bodies_are_refused_before_decoding`; Caddy `request_body` limits validated | 1c0bcb8 |
| D2 | Fixed | Restore had no schema compatibility check and no recovery when it failed midway | Verify instance: compatible restore-verify, future-migration backup refused with nothing stopped, fault after stop restarts the previous service, fault after the database step fails closed, recovery from the pre-restore backup, foreign-instance manifest refused | 44ff0b2 |
| D3 | Fixed | `tar \| age` pipes relied on PowerShell 7.4 byte-exact pipes without requiring 7.4 | `infra/scripts/tests/backup-crypt.tests.ps1` (9 cases, `task test:scripts`, CI) | b9567d4 |
| D4 | Fixed | The server trusted `X-Forwarded-For` from the Docker gateway and read the leftmost hop | `web_security.rs` `forwarded_addresses_are_read_only_from_trusted_proxies`; `infra/scripts/tests/proxy-chain.tests.ps1` (6 cases, `task test:proxy`, CI) | 58b2dd7 |
| D5 | Fixed | The page index advanced before `fetchNextPage` succeeded | `pages/admin/list-pagination.test.tsx` (3) | 6f14d97 |
| D6 | Fixed | Forms were keyed by the record version and edit tabs unmounted when inactive | `lib/edit-baseline.test.tsx` (4), `pages/catalog/product-edit-page.test.tsx` | 1b1206c |
| D7 | Fixed | The key-sync test required identical keys, so no plural forms could exist; the audit summary counted a page as "records" | `i18n/i18n.test.ts` (plural categories per `Intl.PluralRules`, English and Vietnamese counts) | aed66d0 |
| D8 | Fixed | The media route read the object before comparing `If-None-Match` | Catalog suite: access is granted from the database while the object is missing | f260d01 |
| D9 | Fixed | Authorization and the read ran on different connections without a shared snapshot | Foundation test `read_snapshots_see_one_point_in_time_and_refuse_writes` | 02a0e5a |
| D10 | Fixed | Every unique violation mapped to `Conflict` | Catalog unit test `only_duplicate_slugs_are_conflicts`; catalog suite renames onto a taken slug | 5b8625b |
| D11 | Fixed (confirmed on the owner's DEV: no credential file was private) | Windows got no ACL at creation, Terraform files inherited the project ACL | `infra/scripts/tests/private-files.tests.ps1` (5 cases, including Terraform rewriting a private plan file); DEV status and plan left the files owner-only | d077976 |
| D12 | Fixed | No operation lock; logs were printed unchanged. The first redactor read the secrets as a hashtable's properties (fixed in the second commit) | `infra/scripts/tests/demo-operations.tests.ps1` (6 cases: redaction, secrets file values, lock held, per instance, released, read-only actions) | 9d5a0e0, 5703b4b |
| D13 | Fixed (latent: DEMO passwords are hex) | `urlencode()` is form encoding (space becomes `+`) | `infra/scripts/tests/common.tests.ps1` (`New-PostgresUrl`, same vectors; the URL moved from Terraform to demo.ps1 with the mounted credential files, which also encodes the user name now); real DEMO plan unchanged by it | 0fa6e2b, 9ce102c |
| D14 | Fixed | Fixed 200 ms sleeps before asserting that no further mail arrived | `Background::idle` unit test; the two identity tests wait for background work | 340b33b |
| D15 | Disproved | The production default is already 2 Argon2 iterations with 19 MiB, the minimum the hasher accepts, so the transport identity tests use the same cost as the other suites | No change | — |
| D16 | Fixed (hardening) | The check looked at the raw string; URL parsing drops tabs and newlines and reads backslashes as slashes | `lib/catalog.test.ts` crafted targets (fail on the old helper) | 11fc2cd |
| D17 | Fixed | CI applied migrations with psql | web-e2e runs `vietstar-admin migrate` twice and `migrate-status`; checked on a throwaway PostgreSQL 17 | ccc1513 |
| D18 | Fixed (documentation and dead code) | Docs predated the modules' `SELECT … FOR UPDATE` pattern; `UserStatus` was unused | ADR 0002 amendment; transport maps unknown statuses to `Unspecified` | 8dc2885 |
| D19 | Fixed (found during D2) | `demo status` passed several container names as one argument and failed on stopped containers | Verified on the real and verify instances | 54cfaf7 |
| D20 | Fixed (found during D13) | `demo.ps1 init -reconfigure` recorded the backend in the shared checkout, so one run with another `VIETSTAR_DEMO_STATE_DIR` pointed later runs at that state. The plan safety check refused to create existing containers and the real state was never touched | CI plan step checks the checkout's backend data is unchanged and the state directory has its own; local reproduction of the CI sequence; real DEMO re-planned against its own state | 8132f5f, a5d14fb |
| D21 | Fixed (found during B0 strict mode) | `app-database.ps1` splatted a bare string, so `db:outbox:status` and `db:outbox:dead-letters` passed one character per argument and never worked | `infra/scripts/tests/app-database.tests.ps1` (stand-in cargo; fails on the old script) | 5b565a7 |

## Open items

- DEV Caddy runs the Caddyfile from before D1, without the proxy body limits. Applying it
  replaces the stateless Caddy container, which the DEV wrapper blocks without owner approval
  (`task infra:replace -- -Replace module.caddy.docker_container.this -ConfirmReplace`). The
  server-side limits from D1 apply to DEV regardless.
- The real DEMO was updated at the end of Phase 05.4 (image built from dee9bc5, the revision
  published to GHCR as `sha256:3852409d…6dde`): server, worker and Caddy replaced with the D1 and
  D4 fixes and the mounted credential files; smoke test 28/28, Tailscale doctor clean, plan
  without changes afterwards. Pulling the GHCR image itself needs the owner's one-time
  `docker login ghcr.io` with a `read:packages` token (docs/deployment/demo.md).
