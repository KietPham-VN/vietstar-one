# Phase 05.6 migration progress

Resume here: read this file and `git log` on `migration/dotnet-angular` first. Never restart completed work.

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
| 2026-12-14 | M1 | Architecture tests (layering, module isolation, transport without persistence, domain purity, request rules, IL scan: only the pipeline controls transactions) and host tests (11 + 11) | (this commit) |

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

## Environment notes

- 2026-12-14: Docker Desktop was not running; started it (no settings changed). Its engine took several
  minutes to answer; WSL is not installed on the host (Docker uses its own VM backend).

## Test infrastructure

- Disposable PostgreSQL 17.12 container `vietstar-migration-pg` (label `io.vietstar-one.purpose=migration-tests`,
  `127.0.0.1:25432`, tmpfs, synthetic credentials `vietstar_test`/`vietstar_test_only`, never real data).
  `export VIETSTAR_TEST_DATABASE_URL='postgres://vietstar_test:vietstar_test_only@127.0.0.1:25432/postgres'`.
- Scratch database `legacy_ref` holds the legacy schema applied as raw SQL (no `_sqlx_migrations`; it is
  correctly refused as Foreign by `vietstar-admin migrate`).

## Parallel work (worktrees, local branches, integrated by the orchestrator only)

| Branch | Worktree | Scope |
|---|---|---|
| `migration/web-angular` | `migration-web-angular` | Angular 22 + NG-ZORRO app (`apps/web-ng`), design tokens, Vitest, Playwright |
| `migration/identity` | `migration-identity` | Identity module, PBAC, sessions, Keycloak BFF, provisioning consumer, realm, Argon2 import proof |
| `migration/catalog` | `migration-catalog` | Catalog module, media (Magick.NET, S3/Garage), sweep, media/robots/sitemap endpoints |
| `migration/outbox-tests` | `migration-outbox-tests` | Port of the 13 PostgreSQL outbox integration tests |

## Pending / next action

- Integrate the four branches (merge into `migration/dotnet-angular`), wire identity commands into
  `vietstar-admin`, identity consumer and housekeeping into `WorkerComposition`, then add
  `Assert.NotEmpty(ApplicationMessages())` / request-count assertions so the architecture and composition
  tests stop being vacuous for modules.
- Verify adoption end to end against a database migrated by the real Rust `vietstar-admin migrate`.
- Keycloak theme (`apps/keycloak-theme`), M7 infrastructure, M8 verification.
