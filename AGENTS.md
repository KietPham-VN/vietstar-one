# Vietstar One repository workflow

- Create a feature branch before committing changes or pushing. Never push directly to `main`; push the feature branch and use a pull request for integration.
- Keep Conventional Commits focused and preserve existing user changes. Never force-push to `main`, rewrite published history, or commit secrets, credentials, Terraform state, or local environment overrides.
- Before pushing, run the applicable checks: `task verify` (or its parts: `verify:dotnet`, `verify:deps`, `verify:contracts`, `verify:web`, `verify:theme`, `verify:infra`), the PostgreSQL and Keycloak tests (`task test:integration`, `task test:security`), `task check:architecture`, `task test:scripts`, and `task test:e2e` on the candidate stack for changes to what the stack runs. Report real failures and any unavailable checks.
- After pushing, monitor GitHub Actions and fix failures on the feature branch. Verify the resulting CI status and clean working tree.
- Use isolated worktrees or separate file ownership for parallel work. Only the main orchestrator may integrate and push. Use one Terraform operator per state.
- Destructive infrastructure operations, secret rotation, data deletion, and irreversible changes require explicit owner authorization.
- DEMO runs the .NET, Angular and Keycloak stack: the owner approved the cutover on 2026-12-15 and DEMO started empty on it (`docs/deployment/cutover.md`). Since 2026-12-16 (Phase 05.7) it runs a published GHCR release pinned by digest (`task demo:history` names it), with the Rust compatibility migration applied. Deploying, applying `infra/terraform/environments/demo`, changing the DEMO budget, its accounts or its credentials, and deploying a locally built image each need the owner's explicit approval; code changes to `environments/demo` go through a reviewed pull request and are not applied by agents.
- The Rust compatibility layer is retired (simplification plan batch B5, decision D1): there is no rollback to the Rust release, and its legacy credential tables, password import, SQLx history, native bearer sessions and deprecated RPCs are gone. A .NET release is rolled back with the backup taken before its migrations plus the previous release (`docs/deployment/cutover.md`). Do not reintroduce any of it. The Rust code is in history at `213da57`.

## Backend (.NET)

- SDK and packages are pinned in `global.json` and `Directory.Packages.props` (central management, `packages.lock.json`, locked restore, NuGet audit). Builds treat warnings as errors and run the analyzers and code style (`dotnet format whitespace Vietstar.slnx --verify-no-changes`). No preview or RC packages, MediatR, AutoMapper, MassTransit, Dapper, ASP.NET Identity or a home-made token issuer.
- CQRS: every use case is a Mediator (martinothamar/Mediator) `IAppCommand<T>` or `IAppQuery<T>` with an `internal sealed` handler, exactly one `IRequestAuthorizer<T>` (public requests derive from `AllowAnonymous<T>`), and at most one FluentValidation validator for input rules only. Domain invariants stay in the domain types; database constraints stay in the schema.
- `AddMediator` takes the pipeline behaviors as a literal array in each composition root, in the order of `DatabaseServiceCollectionExtensions.PipelineBehaviors`: validation, then the command transaction (authorization before and on replay, one transaction, fingerprint and receipt, optimistic concurrency, outbox events in the same transaction) or the query snapshot. The behavior does not write audit rows: every command handler appends its own through `AuditLog`, in the same transaction, and a new handler must do the same. Never add a parallel dispatcher, a generic repository framework or a direct handler call; a missing handler is a build error.
- Persistence: handlers use `DatabaseSession` (`Db<TContext>()`, `Sql()`) only. Only the pipeline, the outbox engine and the schema migrator begin, commit or roll back transactions (enforced by `tests/Vietstar.Architecture.Tests`). Schema changes are EF migrations applied by `vietstar-admin migrate`, never at start-up. Data the application already wrote must stay readable: command receipts and their request fingerprints, keyset cursors that clients hold, outbox event payloads not yet delivered and stored object keys in live databases keep their byte format, or a change ships with a reader for the old format or a migration that converts it.
- Modules (`Vietstar.Identity`, `Vietstar.Catalog`) never reference each other, the transport or the contracts; the transport sends Mediator messages and never touches EF Core or Npgsql. Integration events go through the PostgreSQL outbox, not Mediator notifications.
- Tests run on real PostgreSQL (and Garage or Keycloak where the behaviour needs them), never EF InMemory or SQLite. One test project per module or host; keep test names stable, since documents cite them.

## Identity (Keycloak and the BFF)

- Keycloak authenticates; Vietstar One authorizes, with PBAC recomputed from the database on every request. Users map by `(issuer, subject)` only, never by email. Tokens stay server-side; the browser holds the `__Host-` session cookie only. Unauthenticated RPCs get `UNAUTHENTICATED`, never an HTML redirect; everything fails closed when Keycloak or the database is unavailable.
- Account changes reach Keycloak through the outbox and the worker's provisioner, which has only the realm's user-management roles. Never write into Keycloak's database, export plaintext passwords, weaken hashing parameters, or migrate real accounts or end real sessions without the owner's approval.
- Keycloak credentials reach containers only through mounted files (`kc.sh --config-file`, `*_FILE` settings the application reads), never environment variables or arguments.
- The Keycloak theme (`apps/keycloak-theme`, Keycloakify Angular) changes presentation only: never change Keycloak's flows, form actions, field names, hidden inputs or CSP.

## Frontend (Angular and NG-ZORRO)

- `DESIGN.md` is the authoritative design contract. Read it before changing any screen; exported mock-ups are visual references, never code to paste.
- `apps/web` is Angular 22 (standalone, strict templates, signals, zoneless, SSR for the public pages) with NG-ZORRO 22 as the component library, imported per component (no whole-library modules); CDK only where NG-ZORRO has no component. No PrimeNG, Angular Material, Spartan, Taiga, TanStack Table, AG Grid or NgRx, and no Next.js, Firebase, Supabase, external authentication or replacement backend.
- Application-specific shared pieces (page header, query states, cursor footer, confirm dialog, form field) live in `apps/web/src/app/shared/ui`; extend them instead of duplicating markup. Do not wrap NG-ZORRO components one by one.
- Styling comes from `packages/design-tokens` (`tokens.json` generating the CSS custom properties, the Tailwind theme and the NG-ZORRO Less variables, shared with the Keycloak theme). No raw palette values, hard-coded colors, arbitrary font sizes, radii above 8 px, `!important` or deep selectors to restyle NG-ZORRO.
- Prohibited: gradients, glassmorphism or `backdrop-blur`, neumorphism, decorative blobs or illustrations, excessive rounded corners or animation, landing-page heroes inside the app, and generic AI-dashboard styling.
- Tables use `nz-table` with `nzFrontPagination` off and the keyset cursor footer; filtering and sorting happen on the server.
- Show real API data only. Never present fake statistics, sample records, invented permissions, or unimplemented business operations as working features; future modules stay out of navigation until their backend exists.
- Every screen uses the fixed light appearance (no theme selector, provider or dark mode), Vietnamese copy without a translation layer, keyboard operation, and the loading, empty, error, permission-denied and session-expired states.
- Tooling: Bun installs packages; the Angular CLI builds and tests (`bun run --filter @vietstar/web build|test`); ESLint lints; Oxfmt formats every frontend package, the Keycloak theme included, through the project-local `oxfmt` (`bun run fmt:check`), never a global one. `task lint:web`, `task test:web`, `task verify:web` (bundle budget and SSR smoke included) must pass.
- Frontend changes must also pass `task test:e2e` (Playwright flows with OIDC sign-in plus axe WCAG 2.1 AA checks) on the candidate stack (`docs/deployment/candidate.md`). Review UI changes with real browser screenshots (`E2E_SCREENSHOTS=1`) against the approved references before committing.

## Maintainability and architecture fitness

- `task check:architecture` runs in CI and must pass: file-size ratchet, frontend import rules, public surface, unused dependencies, duplicates and image pins (`scripts/fitness/`). Size thresholds (C# 500, C# test 800, TypeScript 400, web test 800, PowerShell 400, workflow 400, Terraform 500 lines) are review signals, not quotas.
- SonarQube's rules run in the build and in lint (`SonarAnalyzer.CSharp`, `eslint-plugin-sonarjs`; `docs/infrastructure/code-quality.md`), so the editor and CI report the same findings. Fix a finding; suppress only a false positive, at that one place, with a reason. A rule that matters must be in the build or lint configuration, not only in the editor. CI also runs CodeQL (C#, TypeScript, workflows; high and critical findings fail), OSV-Scanner over every lock file (`task verify:deps`) and zizmor over the workflows (`task test:ci`).
- `scripts/fitness/baseline.json` records the remaining exceptions with a reason. Lower an entry when a file shrinks and delete it when the file is back under the threshold; never raise one to make a change pass.
- CI is change-aware (`docs/infrastructure/ci-pipeline.md`): `scripts/ci/rules.ts` is the only place that maps paths to CI jobs. Add a rule there for a new area instead of `paths:` filters, keep `CI status` the single required check, and preview with `task ci:plan`.
- Docker Desktop groups each environment's containers by `com.docker.compose.project` (`docs/infrastructure/docker-desktop-groups.md`): set it only through the environment's `container_labels`, never add another `com.docker.compose.*` label (Compose would adopt the containers), never run Compose with those project names, and never change the labels of volumes or networks (Terraform would replace them).
- Extract shared code only for shared behaviour: helpers that merely share a name stay separate. Operator scripts dot-source `infra/scripts/lib/`; container images are pinned once in `infra/config/images.json` and the `docker/*.Dockerfile` base images by digest, run as non-root and are scanned with Grype.

## Optional agent skills and tools

- `docs/infrastructure/agent-workflow.md` says when to use optional skills, plugins and tools (Graphify, documentation lookup, .NET and Angular skills, the C# language server, Playwright, debugging, TDD, verification, simplification) and how they rank below these rules. None is required; skills never override this file.

## Graphify (optional local code graph)

- Graphify is an optional developer aid for navigating the code: `task graph:build`, `task graph:update`, `task graph:status`, `task graph:query -- "<question>"`, `task graph:impact -- <symbol>`. It extracts from source locally (AST only, `--code-only`); nothing is sent to an LLM or any external service.
- Never upload source code, `graphify-out/` or graph data to external services, and never commit `graphify-out/` (it is git-ignored). Keep `.graphifyignore` excluding secrets, state, backups, generated clients and build output.
- Graphify is not a CI, build or production dependency, and no task may require it. Do not install Git hooks for it in the repository; a developer may opt into Graphify's own hooks on their machine.
- Treat graph output as a hint: confirm findings in the code before acting, and refresh the graph (`task graph:update`) after large refactors.

## Secrets

- `docs/security/secrets-management.md` is authoritative. Doppler (project `vietstar-one`: `dev` for DEV, `stg` for DEMO `default`, `prd` reserved and empty) is the source of the managed credentials; the host materializes owner-only files with `task secrets:*`, and containers read them from read-only `/run/secrets` mounts. DEMO `verify`, CI, the candidate stack's synthetic credentials, the age backup identity, GHCR and Tailscale credentials stay outside Doppler.
- Never print, log, commit or pass a secret value or token as a command-line argument; use standard input, owner-only files or memory. No credential in Terraform variables, tfvars, outputs, state or container environments, and no `doppler_secrets` data source.
- Agents do not read or index secrets files, `mounted-secrets/`, `*.last-known-good`, Terraform state, saved plans, Doppler secret values or the age identity unless a task cannot be done otherwise, and never upload them. Keep `.gitignore` and `.graphifyignore` excluding them.
- No Doppler MCP server, no broad agent access to Doppler, no new Doppler environment, config or token, no migration and no rotation without the owner's explicit approval. `secrets:sync` never restarts services; a changed value is written only with `-AcceptChanges` as part of an approved rotation.
- Lint, tests, builds, CI and Git must never need Doppler.
