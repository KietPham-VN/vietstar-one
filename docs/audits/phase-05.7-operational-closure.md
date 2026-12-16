# Phase 05.7: final operational closure

Date: 2026-12-16; signed off the same day (see Sign-off). Scope: reconcile the 48 post-migration findings against the repository and the running DEMO,
deploy the verified release, retire the Rust compatibility layer on DEMO, add coverage reporting, clean up the
workstation and close the documentation. Not a refactoring phase: the technology stack is frozen and Phase 06 has
not started. Companion documents: `post-migration-findings.md` (the register, one status per finding),
`post-migration-simplification-plan.md`, `docs/deployment/cutover.md`.

## Owner decisions applied

- DEMO holds no valuable business data. Checked before the deploy: 1 user (the administrator), 1 role, 0 products,
  0 product images, 10 audit records, database 9.7 MB.
- **Waived by the owner:** the additional pre-cutover DEMO backup, the restore rehearsal of the pre-B5 database and
  new rollback tooling for B5. `task demo:deploy` still took its ordinary sealed `pre-deploy` backup (existing
  behaviour, kept).
- Proceed with the irreversible `RetireRustCompatibility` migration; retire the Rust compatibility layer.
- Deploy DEMO from verified GHCR release images pinned by digest.
- Keep the Cloudflare Tunnel disabled; Tailscale Serve stays the only access. Nothing was exposed publicly; Funnel
  stays off.
- Add genuine coverage reporting; keep B11 deferred; freeze the stack.

## Releases deployed to DEMO

The first deploy of the phase, `d7fecbf`, retired the Rust layer. The sign-off deployed `2e9a638`, the current
release, which adds the Docker Desktop groups (#40) and the mobile first-paint fix (#41):

| Item | `2e9a638` (current, sign-off) |
|---|---|
| Revision | `2e9a638ae07fa34db6f4d25bd28c1a33a2722b96` (merge of #41) |
| CI | run 49804397240 (push to `main`, full pipeline), success; CodeQL run 49806224395, success |
| Release | run 49806530265, success; `release.json` revision = commit for all three images |
| backend | `ghcr.io/kietpham-vn/vietstar-one-backend@sha256:1355bb5dc58f85dde1028a84d9acc41c7b9e01cf72b852e6980e46cd629e6d96` |
| web | `ghcr.io/kietpham-vn/vietstar-one-web@sha256:eb5ebbd97d704cb18511da5e6ea4d4db2219754b9e4c1406122dd3d874e583c9` |
| keycloak | `ghcr.io/kietpham-vn/vietstar-one-keycloak@sha256:ad9b46fc6fa86a3faab174e19aecbf38131fe606ffbdb11202ba14851b54a551` |
| Command | `task demo:deploy -- -Image ghcr.io/kietpham-vn/vietstar-one:sha-2e9a638ae07fa34db6f4d25bd28c1a33a2722b96`, after reviewing its plan |
| Plan | replace the 8 DEMO containers (new labels) and the 3 application images; no volume, network or infrastructure image change |
| Time | 2026-12-16 13:32 UTC, 60 s with the smoke test; volumes and network unchanged; a second plan showed no changes |
| Pre-deploy backup | `backups/demo/vietstar-one-demo/20261216T133218Z-pre-deploy.tar.age` (910.9 KiB, existing automatic step) |
| Migrations | `0 applied now, 3 in total, none pending` |
| Previous release | `d7fecbf` (kept locally as the rollback image set; also on GHCR) |

The release run listed under `2e9a638` at 13:15 UTC published `5927224` (#40): for `workflow_run` events GitHub labels a
run with the default branch's head, while the workflow publishes `workflow_run.head_sha`. The `2e9a638` images come
from run 49806530265, started after CI for `2e9a638` passed.

| Item | `d7fecbf` (first deploy of the phase) |
|---|---|
| Revision | `d7fecbf247eb3cb6495397bda893c24c34a8e755` (merge of #31, B8) |
| CI | run 49703425318: the first attempt failed on a web unit-test flake (see below); the re-run of the failed job succeeded, every job green |
| Release | run 49707042717, success; artifacts `release-d7fecbf…-{backend,web,keycloak}` with `release.json` revision = commit |
| backend | `ghcr.io/kietpham-vn/vietstar-one-backend@sha256:361155b7587db9462d85df2de7ab254400cf635a859ea10d0cfed37dd2b4a62e` |
| web | `ghcr.io/kietpham-vn/vietstar-one-web@sha256:3b82904aafbf8768043cc2943ce9003422485a901626545ca0ed70186363f587` |
| keycloak | `ghcr.io/kietpham-vn/vietstar-one-keycloak@sha256:0aaecdf79d87d0e910afa150351d9d5b54ee75379a5b25348735c96d1302d87f` |
| Command | `task demo:deploy -- -Image ghcr.io/kietpham-vn/vietstar-one:sha-d7fecbf247eb3cb6495397bda893c24c34a8e755` |
| Time | 2026-12-16 03:11:39 to 03:12:33 UTC (54 s, smoke test included) |
| Pre-deploy backup | `backups/demo/vietstar-one-demo/20261216T031151Z-pre-deploy.tar.age` (912.8 KiB, 4.6 s, age-sealed, kept) |
| Previous release | `vietstar-one:local-98d11f9f59bd` (locally built, 2026-12-15) |

Nothing was rebuilt locally and no floating tag was used: the running containers report exactly the three digests
above. `main` moved on to `3baf383` (a `.gitignore` line, owner commit) during the phase; its CI and Release also
succeeded, and it changes nothing that the images contain.

Auto-deploy: the `post-merge` hook deploys after a pull of `main` in the main checkout. At sign-off one `git pull`
ran without `VIETSTAR_NO_AUTODEPLOY=1` and started the hook; it was stopped while still waiting for the release,
before it changed anything (both noted in `.git/demo-autodeploy.log`), so that the deploy could follow a reviewed
plan with one Terraform operator. Both deploys were run by hand. The hook itself was not changed.

## Migration and legacy schema

`task demo:migrate-status` before the deploy: `Managed; applied 2, pending [20261215174039_RetireRustCompatibility]`.
The deploy applied it (`migrations: 1 applied now, 3 in total, none pending`). Afterwards:

- `__EFMigrationsHistory`: `20261213173853_LegacyBaseline`, `20261213180643_ExternalIdentity`,
  `20261215174039_RetireRustCompatibility`;
- the tables `_sqlx_migrations`, `identity_password_tokens` and `identity_auth_throttle` and the columns
  `identity_users.password_hash` and `password_changed_at` no longer exist;
- the user and its Keycloak link are intact (1 user, 1 external identity); every session is a browser session.

## Verification of DEMO

Over the private URL `https://desktop-42a0t18.tailbd893c.ts.net` (tailnet only) and on the candidate stack running
the same three images.

**On DEMO itself** (no sign-in: entering the owner's credentials on DEMO is not an agent's to do, and DEMO has no
synthetic accounts):

| Check | Result |
|---|---|
| Smoke test of the deploy (37 checks: HSTS, CSP, hashed assets, gRPC-Web routing, untrusted Origin refused, native gRPC and reflection closed, Keycloak admin/metrics/health not exposed, only loopback ports, no credential in any container environment) | passed |
| `task demo:tailscale:doctor` | Serve maps the URL to the instance, Funnel disabled, HTTPS valid from this device. Unattended mode is off (owner decision), so the URL needs the owner signed in to Windows |
| Storefront `/`, `/products`, `/contact` | 200 with title, description and canonical. Search `/products?q=…` 200 with `noindex, follow`. An unknown product gives a 404 page with `noindex` |
| `robots.txt`, `sitemap.xml`, `sitemaps/pages.xml` | 200; DEMO disallows crawling (private instance) |
| Sign-in | `/api/auth/login` goes to the Keycloak realm at the public URL with PAR; the login page is the Keycloakify theme `vietstar`, `lang="vi"` |
| Native bearer path removed (SEC-04) | gRPC-Web `GetCurrentUser` with `Authorization: Bearer` gets `grpc-status 16`, the same as without credentials |
| Deprecated RPCs removed (ARC-16) | `Login`, `NativeLogin`, `ChangePassword`, `RequestPasswordReset`, `CompletePasswordReset`, `ActivateAccount` get `grpc-status 12` |
| Containers | postgres, garage, keycloak, server, web and caddy healthy; worker running with a clean log |
| Memory at idle | keycloak 537 MiB, server 103, web 63, postgres 43, worker 42, garage 30, caddy 25: about 0.84 GiB in total |
| Latency through Tailscale from this device, 20 requests | `/` p50 64 ms, p95 116 ms; `/products` 52 / 80 ms; `/contact` 45 / 63 ms |
| Start-up | the containers started between 03:12:08 (postgres) and 03:12:24 (caddy, last) and were healthy when the smoke test ran |

**On the candidate stack with the release images** (`vietstar-{backend,web,keycloak}:local-ci` tagged from the three
digests above; image ids `361155b7587d`, `3b82904aafbf`, `0aaecdf79d87`), synthetic data only:

- `task test:e2e`: **39 passed** (1.4 min). It covers OIDC sign-in, the Keycloak theme, the HttpOnly session cookie
  and explicit sign-out, password reset by e-mail through the test mailbox, an unknown account getting the same
  confirmation, session expiry leading every tab to sign-in, Keycloak-initiated sign-out ending the application
  session, disabling a user ending their session at once, user activation by e-mail, role assignment and removal,
  product creation and publish with a photograph and visitors browsing it, staff without permissions denied, the
  permission-denied, keyboard and responsive states, the fixed light appearance, Vietnamese-only UI, CSP on public
  and staff pages, and SSR first paint.
- Outage, on the candidate only: with Keycloak stopped, sign-in goes to `/login?error=provider_unavailable` after
  about 4 s and the public pages keep serving. With PostgreSQL stopped, the pages answer 503. Both recover once the
  service is back (fail closed).
- Worker and outbox: 68 events completed, 0 dead. 40 catalog events stay pending by design, because nothing
  subscribes to catalog events yet (`docs/infrastructure/application-development.md`; debt item A-4).

**Not verified on DEMO:** the signed-in flows (they ran on the candidate with the same images), product images and
archive on DEMO (DEMO has no products) and a second tailnet device. The B1 logout fix (sign-out during a Keycloak
outage) is covered by its integration test and was not repeated by hand.

### Outbox on DEMO: dead letter replayed (sign-off)

DEMO's outbox had 1 dead event and 4 pending ones, all for the administrator's own account (aggregate
`identity.user:01a27789-…`). `identity.user.created` went dead at 02:30–02:32 UTC on 2026-12-15 after 8 attempts,
all `handler_retryable`, while Keycloak was starting during the cutover. `identity.user.enabled`,
`identity.user.sessions_revoked` and 2 × `identity.session.ended` waited behind it (ordered per aggregate).

Before the replay:

- the account `admin` existed and was linked to its Keycloak account since 02:42 UTC that day (1 user, 1 external
  identity); the administrator had since signed in through Keycloak, so the linked account exists and Keycloak works;
- the provisioner is idempotent: it finds accounts only through the stored link or the `vietstar_user_id`
  attribute, never by email; a create conflict adopts the account with that attribute; linking is
  `ON CONFLICT DO NOTHING` plus a check that the link is exactly this one. For a linked user it only reads the
  account and updates changed fields, so the replay could not create a second account or re-link one. Deleting a
  Keycloak session that no longer exists counts as done.

The owner approved the replay and the resulting sign-out. It ran on 2026-12-16 at 13:17 UTC with the audited
command (`vietstar-worker --replay 01a27789-b367-7ae3-a49e-aeb5a3e05c8b --reason '…' --confirm` in
`vietstar-one-demo-worker`). All five events completed in order on their first attempt (13:17:57 to 13:18:01);
the outbox reads `pending=0 processing=0 completed=5 dead=0 skipped=0`. The mapping is unchanged (1 user, 1 link,
same subject and `linked_at`, status active). `sessions_revoked` signed the administrator out of Keycloak, as
expected; signing in again is the owner's to do (agents do not enter the owner's credentials).

## Coverage reporting

Pull request #38 (`ci/coverage-reporting`):

- **.NET:** `Microsoft.Testing.Extensions.CodeCoverage` 18.12.0 on Microsoft.Testing.Platform (xUnit v3), added
  once for every test project. The existing CI test loop writes Cobertura per project. ReportGenerator 5.6.3 (a
  pinned local tool) merges them, and the job summary shows line, branch and method coverage per assembly. The
  artifact is `coverage-dotnet`; locally, `task coverage:dotnet`.
- **Web:** `@vitest/coverage-v8` 5.1.2 through the Angular unit-test builder. The existing CI test run becomes
  `test:coverage`; it writes a summary table and uploads `coverage-web`.
- **Keycloak theme:** not measured. It is a separate Bun workspace tested through `task theme:test`; documented
  in `ci-pipeline.md`.
- **Excluded:** generated code only, that is test projects, `obj/` (Protobuf/gRPC), EF designer files and the model
  snapshot, members marked as generated, `*.spec.ts` and `src/testing/**`. No threshold, no paid service.
- **Measured locally** (merged backend): lines 86.8% (6,459/7,438), branches 75.6% (2,394/3,165), methods 88.2%
  (1,185/1,343). Per assembly (lines): server 89.7%, Identity 89.1%, Catalog 94.0%, Outbox 96.0%, Transport.Grpc
  76.6%, admin 28.2%, worker 20.8%. **Web:** lines 72.4% (2,623/3,623), branches 72.9%, functions 71.4%, statements
  71.3%.
- **In CI** (pull request #38, run 49711433022) the job summaries show the same figures as the local runs, and
  the `coverage-dotnet` and `coverage-web` artifacts are uploaded.
- **README badges: not added.** A badge has to read a value that CI publishes somewhere public. That needs either a
  hosted service or CI write access to the repository (a badge branch or gist), and the owner did not ask for
  either. A hard-coded percentage is not allowed.

## Web unit-test flake

`main`'s CI failed once at `d7fecbf`: `product-create-page.spec.ts` reported "expected one field labelled
/^Tên sản phẩm/, found 0". The cause is test isolation, not timing. Angular's Vitest runner shares one jsdom between
test files (`isolate: false`). The login page tests leave a pending sign-in for `/profile` in `sessionStorage`, and
a staff page test that ran next in the same worker was sent on to `/profile`. Reproduced on demand. Pull request #37
clears `sessionStorage` and `localStorage` after every test. A first attempt (longer waits) did not help and was
reverted in the same pull request.

## Public repository security audit

Read-only and local: Gitleaks v8.30.1 (official image pinned by digest, run with no network and redaction on) plus
custom rules (age keys, Doppler, Tailscale and Cloudflare tunnel tokens, GitHub tokens, PEM keys, passwords in URLs,
bearer headers, session cookies). Nothing was uploaded and no secret value was printed: evidence is at most a rule,
a key name, a path or four characters.

| Area | Covered |
|---|---|
| Git | 443 commits on every ref, the 31 pull-request refs, and 20 commits orphaned by the force-push of 2026-12-12 that GitHub still serves; merge diffs; every path ever committed |
| Actions | logs of 231 of 233 runs; 408 artifacts, the 18 image tarballs layer by layer and 203 build records |
| Images | release images at `ff14e1d`, `beb54d0` and `9ed27d9` (filesystems and binary strings) and the Rust image; the pulled images were removed |
| Terraform state | key names only: no tunnel token in any state file, and the `cloudflare-tunnel` root has no state |
| Other | personal data, internal host names, issue and pull-request text, licensing |

**No real credential is exposed; no rotation is needed.** Every hit is a test value, a placeholder, a per-run CI
database password, a code identifier, a library constant or a third-party signed download link that expired within
minutes. One 32-hex test password in the Terraform and script tests was compared locally against the secret and
state files (count only): 0 matches, so it is synthetic. GHCR packages refuse anonymous pulls. No real personal data;
the internal names that appear are already documented. There is no LICENSE file, so the code is all rights reserved,
matching the images' proprietary label.

Gaps: 1 queued run and the 27 artifacts created during the scan; objects that no ref points to; operating-system and
JDK binaries inside the images; a password not written as `key=value` could escape pattern rules.

Done at sign-off (owner request): secret scanning, push protection, Dependabot alerts and Dependabot security
updates are on, and CodeQL default setup is configured (see Repository protection). Security updates open a pull
request only for a vulnerable dependency, through the normal CI; there is no `dependabot.yml`, so no scheduled
upgrade pull requests. A proprietary notice and third-party notices are drafted in draft pull request #42 for the
owner's review (copyright holder to confirm; no open-source licence, no new rights).

Still recommended: add `*.p12`, `*.pfx`, `id_rsa*`, `id_ed25519*`, `*.age` (`.gitignore`), `*.backup`,
`kubeconfig` and `.npmrc` to the ignore files; optionally stop uploading BuildKit build records as artifacts;
review the now public `docs/audits` and `docs/security`.

## Repository protection

The ruleset "No Push Main" was `active` but its branch condition was empty (`include: []`), so it applied to no
branch: `main` was unprotected, which is how `d7fecbf` reached `main` before its CI failed. At sign-off it targets
`~DEFAULT_BRANCH` and requires `CI status` from GitHub Actions (integration 15368), up to date with `main`. Unchanged:

- pull requests required, 0 approvals (a solo maintainer can merge), unresolved conversations block the merge;
- branch deletion and force pushes blocked; no bypass actors;
- code scanning (CodeQL: security alerts high or higher, all alerts) and code quality. Code scanning had no
  results before, because CodeQL was not configured; default setup now analyses every pull request and `main`.

`CI status` (`scripts/ci/status.ts`) fails when change detection fails or gives no job list, when a planned job
fails, is cancelled or is skipped unexpectedly, and when a job is missing from its `needs`; its tests cover each case
(`scripts/ci/status.test.ts`, 8 tests). It runs on every pull request with `if: always()`, so it always reports.

## Workspace and Docker clean-up

Removed (this project's own, purpose established):

| Item | Space |
|---|---|
| 16 worktrees and 15 merged local branches of this remediation | worktrees only |
| Container `vietstar-b6-test-pg`; the coverage agent's PostgreSQL container | — |
| 6 unused candidate images (`6443d02`, `fd3b2ed` tags) | part of the build-cache figure |
| Docker build cache (owner approval) | 21.44 GB |
| 22 superseded local image tags (`vietstar-candidate-*:local-*`, `vietstar-one-*:local-{5e51edc26e97,ac7d2a6b358b-dirty…}`, `vietstar-{backend,web,keycloak}:{candidate,local-candidate}`) | 0.56 GB (images 10.98 to 10.42 GB; most layers are shared) |
| Empty untracked folders `crates/`, `deploy/`, `migrations/`, `tests/e2e`, `tests/integration` | 0 |
| Untracked audit drafts in the main checkout, identical to committed blobs | moved to the session scratchpad, not deleted |

**About 22 GB recovered in total.** No forced worktree removal, no `docker system prune`, no `docker volume prune`.

### Clean-up at sign-off (owner request)

| Item | Checked first | Space |
|---|---|---|
| `target/` in the main checkout: `debug`, `release`, `exp`, `gate` (Cargo target folders), `phase01-sqlx` (a `cargo install` root), `phase02-playwright` (a browser download), `ci-tree` (a Bun install tree; its links point only inside itself), `.rustc_info.json`, `CACHEDIR.TAG` | each folder's layout identifies it as tool output that a build or install recreates; nothing tracked, nothing linked from outside | 36.65 GiB |
| All 19 other worktrees (this phase's and other sessions' `migration-*`, `claude/*`, `graphify-check-…`, `repo-fe-be-structure-…`, `wt`/`wt-base`, `closure-0507`) | each clean, its commits in `main` (`closure-0507`'s `93085b5` is patch-equivalent to `3a177c1`); removed with `git worktree remove`, never forced. Before that, the 7 sealed DEMO backups found in `migration-dotnet-angular` (git-ignored) were copied to the main checkout's `backups/demo/` and all 20 checksums verified | 16.9 GiB |
| Local branches of the merged pull requests #37 to #41 | merged or patch-equivalent | — |
| `vietstar-migration-pg`, `-pg18`, `-keycloak` containers | test databases on `tmpfs` (no volume); the Keycloak one only mounted a realm folder of a removed worktree | — |
| Candidate stack (`task candidate:remove -- -Confirm`: containers, volumes, network, state) and its image tags (`vietstar-candidate-web:local-cb708afc303b`, `vietstar-{backend,web,keycloak}:local-ci`) | synthetic data only, after DEMO was verified; its synthetic secrets and image list stay in `D:\State\vietstar-one\candidate` | volumes and tags |
| Rust release image `ghcr.io/kietpham-vn/vietstar-one@sha256:a279e66…` (local copy; the GHCR package is untouched), unused `aspnet` base images (`azurelinux4.0`, `resolute-chiseled`), `busybox`, `postgres:17.12-alpine3.24` | no container used them; `cutover.md` names the Rust revision `213da57`, not the local image | < 1 GB |
| `infra/terraform/modules/application/` | untracked, held only a stale `.terraform` cache of a module that no longer exists | 74 MB |

**About 54 GiB recovered at sign-off** (about 76 GiB over the phase). No forced worktree removal, no
`docker system prune` or `docker volume prune`. Kept on purpose:

| Item | Why kept |
|---|---|
| Owner stash `stash@{0}` and the branches of other sessions or with commits of their own (`phase-05.5-attempt1`) | owner work |
| 9 anonymous PostgreSQL volumes (about 690 MB, 2026-12-14 to 16) | no label or container names an owner |
| `merge-pr-957-*` containers and volumes, `sonarqube-mcp`, `anchore/grype`, `moby/buildkit`, an untagged `python` image | other projects or shared tools |
| `ghcr.io/…:sha-d7fecbf…` images | previous DEMO release, the rollback image set |
| Verify instance and its `local-98d11f9f59bd` images | in use (see Docker Desktop container groups) |
| `artifacts/dotnet` (4.7 GB) in the main checkout | current build output of the current projects, used by the gates |
| DEMO, verify and DEV volumes, Terraform state, mounted secrets, sealed backups, the age identity | live data and credentials |

## Quality gates

Run locally on `main` at `3baf383` (2026-12-16), one after another, working tree clean afterwards:

| Gate | Result |
|---|---|
| `task verify:dotnet` | format check clean; Release build 0 warnings; Architecture 13 and Hosts 32 tests passed (118 s) |
| `task verify:deps` | 21 projects, 0 vulnerable package versions |
| `task verify:contracts` | `buf lint`, `buf build`, `buf generate` with no diff in the generated client |
| `task verify:web` | lint, 180/180 unit tests, production build, initial JS 150,817 B gzip (budget 212,000), SSR smoke 56/56 |
| `task verify:theme` | 17/17 tests, theme build |
| `task check:architecture` | passed (size ratchet, imports, public surface, duplicates, image pins) |
| `task test:scripts` | 85 passed, 0 failed |
| `task test:proxy` | proxy chain 6/6, candidate edge 9/9 |
| `terraform fmt -check`, `validate` of `demo`, `candidate`, `tailnet`, `cloudflare-tunnel` (`-backend=false`), `task test:terraform` | passed; module tests 4/4 |
| `task test:e2e` on the candidate stack with the release images | 39/39 (see Verification) |
| PostgreSQL and Keycloak suites (`test:integration`, `test:security`) | all 7 .NET test projects, 324 tests, ran green on `3baf383` with coverage on (the coverage work; Identity against its own Keycloak). CI ran them on `d7fecbf` (run 49703425318, success) |

Not run locally: `verify:infra`'s `local.ps1 init/validate`, which initialises DEV's Terraform state backend (one
operator per state; no DEV change was in scope).

### At sign-off

Run locally on `main` at `2e9a638`, one after another, working tree clean afterwards: `verify:dotnet` (format clean,
0 warnings, Architecture 13 and Hosts 32 tests), `verify:deps` (21 projects, 0 vulnerable), `verify:contracts`,
`verify:web` (lint, 180/180 unit tests, build, initial JS 150,814 B gzip of 212,000, SSR smoke 56/56),
`verify:theme`, `check:architecture`, `test:scripts` (85/85), `test:terraform`, `terraform fmt -check` and
`validate` of `demo`, `candidate`, `local`, `tailnet` and `cloudflare-tunnel`: **all passed**. The PostgreSQL and
Keycloak suites and the e2e flows ran in CI for `2e9a638` (run 49804397240: `dotnet`, `web-e2e` and the image scans
succeeded). The DEMO deploy smoke test passed 42 checks, and the verify instance's passed too.

## Docker Desktop container groups

Pull request #40 groups each environment's containers in Docker Desktop (`vietstar-one-dev`, `vietstar-one-demo`,
`vietstar-one-verify`, `vietstar-one-candidate`) with the `com.docker.compose.project` label only. Terraform stays the
only owner: without Compose's own labels (`version`, `container-number`, `config-hash`), `docker compose ls`, `ps` and
`down` do not see the containers. This was measured on disposable containers first
(`docs/infrastructure/docker-desktop-groups.md`). Volumes and networks keep their labels, so none is replaced.

- Candidate: applied. Its 10 containers were recreated in 31 s; volumes, data and network were unchanged, and a
  second plan converged. Docker Desktop then showed one `vietstar-one-candidate` group (32 rows became 22).
- e2e on the relabelled candidate: 3 full runs each had 1–2 failures of `website-first-paint`'s "server document has
  the application's frame" (`page.goto: net::ERR_ABORTED`, a different page each run). The failing specs pass when
  repeated alone (31/31). Labels change no request path.
- DEMO: applied with the `2e9a638` deploy (approved at sign-off). Its 8 containers carry
  `com.docker.compose.project=vietstar-one-demo` and `io.vietstar-one.managed-by=terraform`; volumes and network
  unchanged; the next plan showed no changes.
- Verify instance: applied with `VIETSTAR_DEMO_INSTANCE=verify task demo:up` without `-Image`, so it keeps its saved
  release (`local-98d11f9f59bd`; changing it was not in scope). Its plan also replaced 4 `docker_image` resources
  (caddy, garage, mailpit, postgres). That was not an upgrade: the running image ids already matched the pinned
  digests, and only the reference changed from a tag to tag-plus-digest (B10). Image ids, volumes and network were
  unchanged afterwards, the smoke test passed and a second plan showed no changes; group `vietstar-one-verify`.
- DEV: no containers, so nothing was started for it; its group `vietstar-one-dev` appears with the next
  `task infra:up`.
- Checked through the labels Docker Desktop groups by; no new Docker Desktop screenshot was taken for DEMO.

| Before | After (candidate grouped) |
|---|---|
| ![Flat list of 32 containers](phase-05.7/docker-desktop-before.jpg) | ![The vietstar-one-candidate group expanded](phase-05.7/docker-desktop-after.jpg) |

## Pull requests of this phase

| Pull request | Content | State |
|---|---|---|
| #37 `fix/web-unit-flake` | Storage reset between web unit tests | merged (`ddd4c7b`) |
| #38 `ci/coverage-reporting` | .NET and web coverage | merged (`877f266`) |
| #39 `docs/phase-05.7-closure` | Findings reconciled, ADR statuses, AGENTS.md, README, release and cutover documents, this report | merged (`1abb127`) |
| #40 `infra/docker-desktop-groups` | Docker Desktop groups per environment (Terraform labels) | merged (`5927224`); applied to candidate, DEMO and verify |
| #41 `fix/e2e-first-paint-flake` | Closed mobile menu kept hidden while the site hydrates (a static `hidden` class); first-paint test checks it from the first byte | merged (`2e9a638`); deployed to DEMO |
| #42 `docs/proprietary-notices` (draft) | Proprietary `LICENSE` and `THIRD-PARTY-NOTICES.md` for owner review | open, draft: the owner confirms the copyright holder and the wording |
| this change `docs/phase-05.7-signoff` | Sign-off of this report | open |

The owner merges them; none has auto-merge.

## Mobile first paint (#41)

The `website-first-paint` aborts on the relabelled candidate hid a real defect. While a lazy route hydrated, Angular
wrote the panel's static classes one change detection before the `[class.hidden]` binding, so the closed mobile menu
showed for a frame on `/`, `/products` and `/contact`. #41 makes `hidden` static as well, and its new test records the
panel's `hidden` state with a `MutationObserver` from the first byte; the navigation abort itself came from the
stale-chunk reload and is avoided by starting each test from `about:blank`. Against DEMO after the deploy (read-only,
`--project=website --repeat-each=3`): 15/15 passed.

## Findings reconciliation

`post-migration-findings.md` now has no stale pull-request state: every "(open)" or "(draft)" names its merge
commit. The statuses distinguish the source change, runtime evidence on DEMO, the deployment, secret management and
documentation, and a merged pull request alone no longer counts as an operational fix.

| | Before Phase 05.7 | After |
|---|---|---|
| Fixed | 25 | 28 |
| Accepted trade-off | 9 | 12 |
| Deferred with justification | 6 | 8 |
| Blocked by owner decision | 8 | 0 |

The moves:

- REL-01: Blocked → **Fixed** (deployment). DEMO runs the published digests.
- SEC-04, ARC-16: Blocked → **Fixed** (source plus runtime probes on DEMO).
- ARC-03: Blocked → **Deferred** for the rest. The layer is removed and the migration is applied on DEMO; only
  the D2 squash of `LegacyBaseline` remains.
- ARC-01, SEC-02: Blocked → **Accepted trade-off** for the rest. The B5 part is applied on DEMO; what remains
  was already accepted.
- SEC-03: Blocked → **Accepted trade-off**, owner decision: the tunnel stays disabled.
- INF-05: Blocked → **Deferred** for the rest. Cleaned as far as ownership is established; see above.

Documentation corrected in the same pull request:

- `AGENTS.md`, `README.md`, `release-images.md`: DEMO runs a published release by digest, no longer local images.
- `cutover.md`: how the retirement was carried out, including the waived steps.
- ADR 0007 to 0010: Accepted, where they said "Proposed". ADR 0002, 0003, 0005 and 0006 are marked as describing
  the retired Rust/React implementation where they name it.
- The simplification plan's outcome table: every batch merged.

## Remaining items

| Item | Class |
|---|---|
| Owner: merge or amend draft #42 (copyright holder's legal name) | Operational improvement (owner) |
| Owner: sign in to DEMO again (the replayed `sessions_revoked` ended the session) and confirm the administrator screens | Operational improvement (owner) |
| Ignore-file gaps (see the security audit); 9 anonymous PostgreSQL volumes of unknown origin | Operational improvement (owner) |
| Tailscale unattended mode off: DEMO is reachable only while the owner is signed in to Windows | Operational improvement (owner decision recorded in `windows-host.md`) |
| Verify instance still runs `local-98d11f9f59bd` (grouped; release unchanged on purpose) | Operational improvement |
| `post-merge` auto-deploy hook: it finds the release run by the commit, which GitHub can label with a newer `main` head; safe because it checks `release.json`, but it may wait for the wrong run | Operational improvement |
| Coverage for the Keycloak theme; coverage badges | Operational improvement |
| Check a second tailnet device (`tailscale.md` checklist) | Operational improvement |
| ARC-01, ARC-07, ARC-08, ARC-11, SEC-02, SEC-03, SEC-06, WEB-02, WEB-05, WEB-08, WEB-10, TST-02 (rest) | Accepted trade-off |
| Public exposure (Cloudflare Tunnel), real e-mail to customers through an SMTP relay, Branch/Warehouse/Resource scopes (ARC-09 kept them out), subscribers for catalog events (search indexing, notifications) | Future business requirement |
| ARC-03 (D2 squash), ARC-06 (B11), ARC-12, ARC-14, TST-01, CI-02, UX-01, INF-05 (rest) | Deferred technical debt |

## Sign-off

| Item | State at 2026-12-16 13:46 UTC |
|---|---|
| `main` | `2e9a638`; CI, CodeQL and Release green |
| DEMO | release `2e9a638` by digest (see Releases deployed to DEMO), 8 containers healthy or running, group `vietstar-one-demo`, re-plan converged, storefront `/`, `/products`, `/contact` and `/dashboard` 200, staff RPCs without a session `UNAUTHENTICATED` |
| Outbox | `pending=0 dead=0`; the dead letter was replayed, not skipped |
| Protection | ruleset on `main`: pull request, `CI status`, CodeQL, no force push or deletion, conversations resolved; first exercised by #42 |
| Security | secret scanning, push protection, Dependabot alerts and security updates, CodeQL on |
| Legal | proprietary notice and third-party notices in draft #42, awaiting the owner |
| Clean-up | about 54 GiB recovered at sign-off |
| Deferred | B11 and the items above; nothing of it blocks Phase 06 |

**Phase 05.7 is closed.** No Phase 06 blocker remains: the release is deployed and verified, the outbox is clear,
`main` is protected by the aggregate check and the workstation is clean. Phase 06 is ready to start, and has not been
started.
