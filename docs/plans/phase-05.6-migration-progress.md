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
| 2026-12-14 | M0 | Worktree, .NET 11.0.101 SDK, solution foundation (SharedKernel, Application, Database pipeline) builds with warnings as errors | (this commit) |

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

## Environment notes

- 2026-12-14: Docker Desktop was not running; started it (no settings changed). Its engine took several
  minutes to answer; WSL is not installed on the host (Docker uses its own VM backend).

## Pending / next action

- M1: EF Core mapping of the 18 tables, baseline migration and adoption of `_sqlx_migrations`, test harness
  with disposable PostgreSQL databases, pipeline tests.
