# Phase 05.6 migration progress

**Phase 05.6 is complete and merged; this file is a historical record.** DEMO runs the new stack since the cutover
of 2026-12-15 (`docs/deployment/cutover.md`). What remains is tracked in `docs/audits/post-migration-findings.md` and
`docs/audits/post-migration-simplification-plan.md`; the notes below describe how the migration branch was worked.

Resume here (during the migration): read this file and `git log` on `migration/dotnet-angular` first. Never restart
completed work.

- Worktree: `D:\Projects\vietstar-one-worktrees\migration-dotnet-angular`
- Branch: `migration/dotnet-angular` (from `origin/main` @ `213da57`, no upstream; push only this branch)
- Set `VIETSTAR_NO_AUTODEPLOY=1` in every shell (the main checkout's post-merge hook deploys DEMO).
- .NET SDK: `mise install dotnet@11.0.101` must run from PowerShell (Git Bash `tar` cannot extract to `D:\`);
  binaries in `D:\Toolchains\mise\dotnet-root`.

## Checkpoints

| Date | Batch | State | Commit |
|---|---|---|---|
| 2026-12-14 | M0 | Worktree, .NET 11.0.101 SDK, solution foundation (SharedKernel, Application, Database pipeline) builds with warnings as errors | ef967b1 |
| 2026-12-14 | M1 | EF mapping of all 18 tables, `LegacyBaseline` migration replaying the 11 SQLx files, adoption of `_sqlx_migrations`; schema equality EF = SQLx (8 tests) | 96d8358 |
| 2026-12-14 | M1 | Pipeline guarantees proven on PostgreSQL (order, atomicity, replay re-authorization, conflicts, cancellation, transaction-control refusal) | 5742114 |
| 2026-12-14 | M1 | Kernel, pagination and settings tests with serde_json 1.0.157 golden vectors (Foundation: 61 tests) | 5f620c0 |
| 2026-12-14 | M1 | gRPC/gRPC-Web transport core and server composition root; smoke: healthz, readyz, gRPC-Web Ping | 7f6feb1 |
| 2026-12-14 | M3 | Outbox consumer contract; engine port (claim/lease/fence, ordering, retries, dead letters, registry, recovery, retention); unit tests (38) | 31f4e3f, 1d32301 |
| 2026-12-14 | M3 | `vietstar-worker` host (delivery, cleanup, operator commands; smoke on a disposable DB) | e70550a |
| 2026-12-14 | M3 | `vietstar-admin` (migrate, migrate-status; identity commands refused until integration) | 772ce9b |
| 2026-12-14 | M1 | Architecture tests (layering, module isolation, transport without persistence, domain purity, request rules, IL scan: only the pipeline controls transactions) and host tests (11 + 11) | da00e18 |
| 2026-12-14 | M3 | Port of the 20 legacy outbox integration tests (61 outbox tests, six runs without flakiness); a consumer could commit through `command.Transaction` (fixed) | bdf376b |
| 2026-12-14 | M3 | Consumers get `ExecuteAsync`/`ScalarAsync`/`QueryAsync` only, never the command, connection or transaction; `DatabaseSession` tracks completion because Npgsql 11 keeps `Transaction.Connection` after commit (62 outbox tests) | e557172 |
| 2026-12-14 | M7 | Chiseled backend image (204 MB, idle 36 MiB): admin migrate, worker status, server healthz/readyz/healthcheck and gRPC-Web Ping smoke-tested from the image; start-up validation exits 2 without a stack trace; HTTP listener HTTP/1.1 only | 6dc77ba |
| 2026-12-14 | M7 | `dotnet` CI job (reusable `.github/workflows/dotnet.yml`), rules and plan tests; fitness checks pass. Branch pushed, draft PR KietPham-VN/vietstar-one#16 | 4a8ef4b |
| 2026-12-14 | M8 | ADRs 0007-0010 proposed | 7eaa7cb |
| 2026-12-14 | M7 | Runtime base switched to `aspnet:11.0.1-azurelinux3.0-distroless` (Grype: the resolute chiseled image had a fixable high libc6 CVE, no rebuilt tag yet); Grype + SPDX SBOM in the dotnet job. Adoption end to end: real Rust `vietstar-admin migrate` (11) → image `vietstar-admin migrate` adopts (`Legacy` → `Managed`, no SQL replayed) → server readyz/healthcheck and worker status pass; the Rust admin still sees 11 applied, none pending (rollback-compatible) | 56cf6cf |
| 2026-12-14 | M4 | Catalog merged (8 commands, queries, photograph pipeline on Magick.NET, sweep, gRPC, media/robots/sitemaps; 60 catalog tests on PostgreSQL + Garage). Integration: outbox tests scope Mediator to their assembly; composition and request-rule tests assert catalog messages exist (no longer vacuous). Backend image keeps only the target platform's ImageMagick (587 → 290 MB); ELF dependencies present in the distroless base | 706e58d, f577407 |
| 2026-12-14 | M3 | CI found a test bug: making a pending event due wrote a lease (`LEAST` ignores NULL) | d22059b |
| 2026-12-14 | M5 | Keycloak theme merged (Keycloakify Angular, 47 unit + 17 contrast tests, real-Keycloak smoke, Vietnamese emails); Keycloak image (theme JAR, `kc.sh build`, `--config-file` credentials, local cache: ready 27 s, 640 MiB under 768 MiB); `keycloak-theme` CI job | 5ede98a, b50c61d, b662418 |
| 2026-12-14 | M7 | Terraform modules `keycloak`, `web`, `backend` (validated); PostgreSQL module creates the isolated `keycloak` role and database on request (tested on 17.12); candidate Caddyfile (Keycloak admin, master realm, health and metrics answer 404) with a 9-case routing test | e7c8562, da9bfeb, e9903ec, 2400d0e |
| 2026-12-14 | M2 | Identity merged (PBAC, sessions, Keycloak BFF, back-channel logout, refresh fail-closed, provisioning, realm as code; 66 identity tests on PostgreSQL + real Keycloak 26.8.2, which the tests now start themselves). Argon2id import proven without rehash (parameters must match in production); NFKC passwords need a reset. Stack overflow in the OIDC handler fixed with a regression test | ef52f9e |
| 2026-12-14 | M3 | Worker: identity provisioning consumers and housekeeping (as the Rust worker); production refuses to start without the issuer and provisioner secret file. Admin: sync-permissions, bootstrap-admin, recover-admin, reconcile-keycloak through the pipeline (smoke on a scratch database; permission codes identical to Rust). `VIETSTAR_KEYCLOAK_INTERNAL_URL` + Keycloak `hostname-backchannel-dynamic` (verified on 26.8.2) keep `/auth/admin` blocked at the edge | bb2e175 |
| 2026-12-14 | M5/M6 | Angular candidate merged (`apps/web-ng`: lint, types, 123 unit tests, SSR smoke 39, bundle 148,609 B gzip of 212,000); web image (distroless Node 26, 257 MB, 30 MiB idle, host allow-list) and `web-angular` CI job; theme uses the shared design tokens | 61534ed, 8491525, 9d80259 |
| 2026-12-14 | M7 | Isolated candidate stack (`environments/candidate`, `task candidate:*`): own prefix, network 172.31.252.0/24, volumes, state and synthetic secrets in an owner-only state directory next to the DEMO one; TLS front with an internal CA on `https://candidate.vietstar.test:18443` (clients map the name; no host setting changes). Up from scratch: migrations, realm import, Keycloak provisioning through the outbox, bootstrap-admin and first Keycloak sign-in | dcdb45c |
| 2026-12-14 | M7 | Defects found on the candidate and fixed with regression tests: OIDC redirect URI built from the internal host (PAR rejected); concurrent provisioning of one user (409, then a link race); SSR API calls without Origin (public pages 503); sign-out form posts with `Origin: null` (no-referrer) | ea44124, 9440af9, 28556ba, 86c952b |
| 2026-12-14 | M7 | Playwright suite on the candidate: 32/32 with axe WCAG 2.1 AA (OIDC sign-in, sign-out, multi-tab expiry, activation mail through Mailpit, photo upload to Garage, PBAC revocation). Defects fixed: tag contrast, accessible names, skip links leaving the page, slug lagging the name, sign-out re-signing other tabs in (security), concurrent tab sign-ins crossing, `/login?error` loop | fd45f75, a76a454, 1fdabad, faddea1, f1761a4, 784f66c |
| 2026-12-14 | M7 | Candidate backup (both databases, Garage snapshot, age with a candidate-only identity) and restore verification in disposable containers (migration, Data Protection keys, realm, 27/27 identity links ↔ Keycloak accounts, schema compatibility, 20 objects by SHA-256): 5.8 s and 7.6 s | a9a7131 |
| 2026-12-14 | M7 | Outage drills on the candidate. Keycloak stopped: storefront, readiness and robots/sitemap stay 200; open staff sessions keep working until the access token is due (300 s), then fail closed with UNAVAILABLE and no data; recovery without restarts. Defect fixed: a sign-in started during the outage answered 500, now `/login?error=provider_unavailable` with an explanation and no automatic retry. PostgreSQL stopped: public pages 503 (as legacy), staff fail closed, worker retries every ~3 s, recovery without restarts | da97fdd |
| 2026-12-14 | M7 | PostgreSQL 18.7 evaluation on a separate disposable instance: all 289 .NET tests pass; the candidate backup restores identically on 17.12 and 18.7 (migration, 27/27 links, schema, 20 objects) and Keycloak 26.8.2 starts on the restored database and serves the realm. No real database upgraded | 4fd2018 |
| 2026-12-14 | M7 | Revocation timing (Playwright, 5 runs on the candidate): disabling a signed-in user, request refused 209-484 ms after the click (median 344, includes the admin's UI round trip; server-side it is the same transaction); signing out at Keycloak, back-channel logout ends the application session in 234-1093 ms (median 563). Full suite 34/34 | 1a16981 |
| 2026-12-14 | M8 | Security and parity gaps closed: OIDC hardening tests on real Keycloak (wrong password, password change ending other sessions, foreign nonce, logout tokens for another issuer, audience or lifetime, same subject under another issuer); password reset by email E2E; CSP with hashed inline scripts, canonical trailing-slash redirects and build-file caching on the Angular server; the 28 legacy assertions without an equivalent ported; readiness and audit-record tests. Fixed: production again requires trusted origins and proxies; identity receipts replay byte for byte; the renderer stops on SIGTERM. Parity matrix written | 1431119..e45982d |
| 2026-12-15 | M8 | `reconcile-keycloak --import-legacy-passwords` (cutover keeps active passwords); legacy baseline and candidate benchmark back to back (`phase-05.6-benchmarks.md`); rollback drill: the Rust release signs in on a database the .NET release migrated and used; cutover runbook (`docs/deployment/cutover.md`) | 6d0756b.. |
| 2026-12-15 | — | PostgreSQL pinned to 18.7: one data volume per major version, plans that change the major version refused, `demo:postgres-upgrade` and `demo:postgres-rollback` (verified on the disposable `verify` instance), candidate recreated on 18.7 (E2E 39/39), .NET 322/322 on 18.7 (`docs/deployment/postgres-upgrade.md`). DEMO not upgraded | chore/postgres-18 |
| 2026-12-15 | — | DEMO cutover change: `environments/demo` on the backend, web and Keycloak modules; `demo.ps1` deploys a three-image release (`-Image <repo>:sha-<commit>`, digests pinned; `demo:image-build` for local builds), writes the Keycloak and realm files, runs the .NET admin CLI, backs up Keycloak's database; four Keycloak/BFF credentials in `secrets.json` (newly managed names sync without `-AcceptChanges`). Verified on the verification instance: deploy, 42/42 smoke checks, bootstrap-admin, backup, restore-verify, restore, restart, converged plan. DEMO `default` found empty; owner chose no restore | — |

## Decisions

- Mediator 3.0.2 verified on net11.0 (spike): pipeline behaviors run in `PipelineBehaviors` array order,
  outermost first; generic constraints on open behaviors are honoured (command behavior only wraps
  `IAppCommand<T>`, query behavior only `IAppQuery<T>`); static abstract `Name` on message interfaces works
  with the generator; missing handler = MSG0005, duplicate handler = MSG0001, both raised to errors in
  `.editorconfig`.
- `OperationContext` (not `ExecutionContext`, which collides with `System.Threading.ExecutionContext`).
- Errors: `VietstarException(ErrorCode)` in SharedKernel so domain models can raise categorized errors
  without depending on Application; wire codes and messages are the legacy ones.
- Validation runs before the transaction; the legacy pipeline validated inside the transaction but before
  any database access, so the observable order (validation errors before authorization errors) is the same.
- Module DbContexts are only reachable through `DatabaseSession.Db<T>()`, which throws outside a pipeline
  transaction; an EF interceptor refuses EF-initiated begin/commit/rollback and raw transaction-control SQL.
- Build output in `artifacts/dotnet` (`UseArtifactsOutput`), separate from the legacy `target/`.
- **Mediator's generator reads only a literal array** written inside the `AddMediator(...)` lambda; a static
  field silently registers no behaviors. Every composition root repeats the literal list and tests compare it
  with `DatabaseServiceCollectionExtensions.PipelineBehaviors`. Behaviors are registered closed per message,
  so the server composition test checks every application message's behavior sequence.
- Architecture rules use reflection and an IL call scanner (`tests/Vietstar.Architecture.Tests/IlCalls.cs`)
  instead of ArchUnitNET: its 0.13.5 member filter does not see calls into external assemblies (calls bind to
  the declaring type such as `DbTransaction::CommitAsync`), so a rule written with it passed vacuously. The
  package was removed; a sanity test proves the scanner sees the pipeline's own begin and commit.
- PostgreSQL 19 is dropped from the target: Keycloak 26.8.2 supports PostgreSQL 14-18 and one instance hosts
  both databases. Parity stays on 17.12; 18.x is evaluated in M7.
- Logs: single-line UTC console, framework categories at Warning (`Vietstar.Hosting.HostLogging`).
- Candidate host: `candidate.vietstar.test`, not a `localhost` name: production refuses loopback origins and the rule
  stays. The Playwright run maps it in the browser and in the test process (`E2E_HOST_RESOLVER_RULES`).
- Sign-out reaches the other tabs from the landing page (`/login?state=signed-out`, Keycloak passes the RP-initiated
  logout `state` back), after the SSO session ended; each tab keeps its own sign-in target in session storage.
- kreuzwerker/docker 4.7.0 drops `networks_advanced` aliases when `network_mode` names the network: Keycloak and web
  use `network_mode = "bridge"`; the server shares the Garage pod's namespace (S3 on 127.0.0.1:3900).

## Open findings

- Upstream Keycloak 26.8.2 image: fixable high findings (guava GHSA-xxph-c9ww-hj94, glibc CVE-2026-136270 in UBI 9). The keycloak-theme job gates on critical until Keycloak publishes a rebuilt image; then raise the gate to high.
- Ubuntu resolute chiseled ASP.NET image: same glibc CVE; the backend uses Azure Linux 3.0 distroless instead.
- `ProvisioningTests.Recovery_with_a_temporary_password_from_stdin_requires_a_new_password_at_keycloak` failed once in about five full local runs (30.7 s, likely a timeout under parallel load); not reproduced in isolation. Watch CI.
- Image processing is about 2.3x slower than the legacy figures on an 8000x6000 source (1.75 s against 764 ms; rough comparison, see the catalog report); within the 120 s upload deadline.

- Parity deviation (intentional): product specifications render as a definition list (`dt`/`dd`) instead of the
  React page's table; the server-rendered text is the same.
- Keycloak multi-tab sign-in: with two tabs starting sign-in within milliseconds and no auth-session cookie, Keycloak
  can complete one tab with the other's request; the application recovers (see Decisions), Keycloak itself does not.

## Environment notes

- 2026-12-14: Docker Desktop was not running; started it (no settings changed). Its engine took several
  minutes to answer; WSL is not installed on the host (Docker uses its own VM backend).

## Test infrastructure

- Disposable PostgreSQL 17.12 container `vietstar-migration-pg` (label `io.vietstar-one.purpose=migration-tests`,
  `127.0.0.1:25432`, tmpfs, synthetic credentials `vietstar_test`/`vietstar_test_only`, never real data).
  `export VIETSTAR_TEST_DATABASE_URL='postgres://vietstar_test:vietstar_test_only@127.0.0.1:25432/postgres'`.
- Docker images: build backend locally with `docker buildx build -f docker/backend.Dockerfile -t vietstar-backend:candidate --load .`;
  in Git Bash set `MSYS_NO_PATHCONV=1` before passing `/app/...` arguments to `docker run`.
- Scratch database `legacy_ref` holds the legacy schema applied as raw SQL (no `_sqlx_migrations`; it is
  correctly refused as Foreign by `vietstar-admin migrate`).

## Parallel work (worktrees, local branches, integrated by the orchestrator only)

| Branch | Worktree | Scope |
|---|---|---|
| `migration/web-angular` | `migration-web-angular` | Angular 22 + NG-ZORRO app (`apps/web-ng`), design tokens, Vitest, Playwright |
| `migration/identity` | `migration-identity` | Identity module, PBAC, sessions, Keycloak BFF, provisioning consumer, realm, Argon2 import proof |
| `migration/catalog` | `migration-catalog` | Catalog module, media (Magick.NET, S3/Garage), sweep, media/robots/sitemap endpoints |
| `migration/outbox-tests` | `migration-outbox-tests` | Port of the outbox integration tests (merged in bdf376b) |
| `migration/keycloak-theme` | `migration-keycloak-theme` | Keycloakify Angular theme (`apps/keycloak-theme`), JAR, `theme:*` tasks |

## Status after the cutover (2026-12-15)

Done: the legacy removal and rename, AGENTS.md, the Angular E2E suite in CI (`web-e2e` against the candidate stack),
the PostgreSQL 18.7 pin, and the cutover itself. The owner decided to reset accounts, approved the 2896 MiB budget,
the four Keycloak/BFF credentials and image publishing, and chose an empty DEMO, which made the password import, the
SQLx adoption and the DEMO PostgreSQL upgrade unnecessary.

Still open (owner decisions; see the audit's simplification plan for the rest):

- DEMO runs locally built `local-<commit>` images; moving it to published GHCR digests.
- Closing the Rust rollback window (legacy credential tables, password import, deprecated RPCs).
- Production Argon2 parameters (Keycloak runs at the legacy ones), and how realm-import secrets are supplied in
  production.
- The candidate stack needs client-side host mapping (`candidate.vietstar.test`).
