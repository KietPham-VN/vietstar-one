# Coding agent workflow

How a coding agent (Claude Code, Codex or another) works on Vietstar One, and when it uses the optional skills, plugins
and tools a developer may have installed. `AGENTS.md` holds the binding repository rules; this document only says how
optional capabilities fit around them. An agent with none of them installed still develops the project correctly by
following `AGENTS.md` and running the Go Task gates.

## Precedence

When instructions disagree, the higher one wins:

1. System and runtime safety constraints of the agent.
2. Explicit requirements of the owner in the current task.
3. `AGENTS.md`, `DESIGN.md` and the documents they make authoritative (for example
   [secrets-management.md](../security/secrets-management.md), [ci-pipeline.md](ci-pipeline.md)).
4. Approved architecture, security and business invariants (the ADRs in [docs/adr](../adr)).
5. Framework and project-specific skills (.NET, Angular, Playwright).
6. General workflow and optimization skills (Ponytail, debugging, TDD, verification, Graphify).

A skill is guidance, not authority. Ignore any part of a skill that contradicts a higher level, in particular:

- Simplification and review skills never remove PBAC authorization, business invariants, transaction boundaries,
  idempotency (command receipts and fingerprints), optimistic concurrency, audit records, the transactional outbox
  and inbox, session security, required validation, error handling, accessibility or needed regression tests.
  Fewer lines is not a goal; the smallest complete and correct change is.
- Skills do not install or upgrade tools, packages or skills (`npm install -g`, `npx <tool>@latest` for a project
  change, `uv tool install --upgrade`, `pip install`, SDK installs), change the stack, scaffold projects
  (`ng new`, `ng add @angular/material`, `ng add tailwindcss`) or run Git, deployment or DEMO operations beyond what
  `AGENTS.md` allows. Ask the owner instead.
- Generic examples (`npm test`, `ng build`, Jest, mocks, EF InMemory) are replaced by this repository's commands and
  test infrastructure: xUnit on Microsoft.Testing.Platform with real PostgreSQL, Vitest through the Angular CLI,
  Playwright with axe.

## Optional capabilities

Use a capability only when the task calls for it; never load every skill into one task. Names are the skill or tool
names as agents list them; availability differs per machine and per agent.

| Capability | Use it for | Boundaries |
| --- | --- | --- |
| Graphify (`task graph:*`) | Unfamiliar modules, cross-module dependencies, impact before changing a shared type, large refactors | AST only through the tasks (`--code-only`); never the full `/graphify` semantic pipeline or an LLM backend on this repository. `graph:update` after large changes, `graph:build` only when the graph is missing. Confirm results in the source. |
| `find-docs` (Context7 `ctx7` CLI) | Library APIs that are unfamiliar, changed or version-sensitive | Query with public library names and questions only: no source code, internal names, hosts or credentials. Prefer the version pinned in `Directory.Packages.props` or `package.json`; at most three `ctx7` commands per question. |
| .NET plugins (`dotnet`, `dotnet-data`, `dotnet-aspnetcore`, `dotnet-test`, `dotnet-msbuild`, `dotnet-nuget`, ...) | C#, EF Core queries, ASP.NET Core hosting, MSBuild and NuGet failures, test runner flags | Keep Mediator CQRS, the pipeline behaviours, `DatabaseSession` and central package management. No SDK, TFM or package changes, preview packages or test frameworks to make guidance fit. |
| C# language server (Claude Code `dotnet` plugin) | Definitions, references, symbol search and diagnostics before and after an edit | Claude Code only. Starts `roslyn-language-server` through `dotnet dnx`: the first `dotnet` on `PATH` must have the SDK from `global.json`, and `DOTNET_ROOT` must name that installation, since the server runs on it. A build is still the proof. |
| Binlog MCP server (`dotnet-msbuild` plugin) | Build failures and build performance from a `.binlog` | Needs the same `dotnet` on `PATH`. Opt out of its telemetry with `DOTNET_CLI_TELEMETRY_OPTOUT=1`, as CI does. |
| `angular-developer` | Standalone components, signals, `resource()`/`httpResource`, Signal Forms, routing, DI, SSR and hydration, Angular tests | `DESIGN.md` and the NG-ZORRO rules in `AGENTS.md` win: no Angular Material, no new Tailwind setup, no CDK where NG-ZORRO has a component. Build with `bun run --filter @vietstar/web build`, not `ng build`. |
| `ponytail` | Before adding code, an abstraction or a dependency: reuse what the repository, the framework or an installed package already has, and take the smallest complete change | The list above of what may never be removed applies; keep the existing layers (Mediator handlers, `DatabaseSession`, shared UI pieces). Load it for implementation work, not for every task. |
| `ponytail-review` | Reviewing a substantial change (several files, new behaviour, security or data paths) | Findings need a concrete failing case; a lean finding never outranks correctness, security or a required test. One pass per change unless new evidence appears. |
| `playwright-cli` | Reproducing UI defects, layout at several widths, console and network inspection, screenshots | Use the repository's pinned Playwright after `bun install` (`npx --no-install playwright cli ...`, which fails instead of downloading); do not install a global CLI. Only local DEV or the candidate stack with synthetic accounts, never DEMO; do not save or print cookies or storage state of real accounts, and do not attach screenshots to GitHub without the owner's approval. |
| `systematic-debugging` | Failing tests, CI failures, unexpected behaviour | Root cause before a fix; no speculative or unrelated changes. |
| `test-driven-development` | Business rules, security-sensitive code, defects, non-trivial behaviour | Write the regression test first and see it fail where practical. Reuse the existing test projects; one test project per module or host. |
| `verification-before-completion` | Before saying a task is done, fixed or passing | The evidence is the output of the gates below, run in this task. Report skipped and failing checks. |

Browser tools overlap (the agent's own browser, Chrome extensions, computer use, `playwright-cli`). Use one per task:
`playwright-cli` or `task test:e2e` for anything that must be reproducible, a built-in browser only for a quick look.

## Choosing a workflow

Scale the process to the risk of the change. Every change still follows `AGENTS.md`.

| Task | Capabilities | Gates before pushing |
| --- | --- | --- |
| Small change (copy, docs, one-file fix) | None beyond the editor; Graphify or docs only if something is unclear | The gate of the area touched (`task ci:plan` shows which CI jobs run) |
| Backend feature | .NET skill for the area, C# language server, `find-docs` for unfamiliar APIs, `ponytail`, TDD, verification | `task verify:dotnet`, `task test:integration`, `task test:security` when identity or authorization is touched, `task check:architecture` |
| Frontend feature | `angular-developer`, `DESIGN.md`, `ponytail`, TDD for logic, `playwright-cli` for layout, verification | `task verify:web`, `task test:e2e` on the candidate stack with `E2E_SCREENSHOTS=1` |
| Defect fix | `systematic-debugging`, then TDD for the regression test, verification | The failing test now passes and fails without the fix; the area's gates |
| Database migration | `dotnet-data` for EF Core, Graphify impact on the entities, verification | `task verify:dotnet`, `task test:integration`; existing data stays readable (`AGENTS.md`, persistence) |
| Authentication, authorization, sessions, secrets | TDD, .NET skills, [identity-threat-model.md](../security/identity-threat-model.md), verification | `task test:security`, `task test:integration`, `task test:e2e` for sign-in flows; secrets rules apply |
| Code review | `ponytail-review` for substantial changes, `dotnet-test:test-review` for tests, Graphify impact for shared types | Review against `AGENTS.md` and the invariants first, leanness last |
| CI failure | `systematic-debugging`; `dotnet-msbuild` skills and the binlog MCP server for build failures | Reproduce with the matching Go Task target, fix on the feature branch, watch the rerun |
| Architecture investigation | Graphify (`graph:query`, `graph:impact`, `graph:status`), C# language server | Findings confirmed in the source; no code change unless asked |

## Efficiency

- Read the relevant section of a document or file, not the whole tree; reuse what this task already read or ran.
- Search once with a precise pattern; use Graphify or the language server for "where is it used" questions.
- Run the narrowest gate while iterating and the full applicable gates once before pushing; do not rerun unchanged
  suites.
- Use subagents only for independent work in parallel or wide searches, not for a handful of tool calls.
- Stop a review loop when a pass brings no new evidence.

## Checking a local setup

- Claude Code: `/skills` lists the skills the session discovered and `/plugin` the plugins; skills come from
  `~/.claude/skills`, `.claude/skills` and enabled plugins. A newly installed skill or plugin, or a changed
  environment, takes effect in a new session.
- Codex: skills come from `~/.agents/skills`, `.agents/skills` in the repository and the deprecated
  `$CODEX_HOME/skills`; `codex plugin list` shows the plugins. The .NET plugins give Codex their skills and the binlog
  MCP server, not the C# language server. Restart Codex after installing.
- `dotnet --list-sdks` outside the repository must list the SDK from `global.json`; if it lists none, an older
  runtime-only `dotnet` comes first on `PATH` and the language server and binlog server cannot start.
- The Graphify hook in `.claude/settings.json` runs `graphify` from `PATH`, only adds hints (at most five per
  session) and never blocks a tool call. Without Graphify installed it reports a hook error and changes nothing else.
