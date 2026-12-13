# Vietstar One repository workflow

- Create a feature branch before committing changes or pushing. Never push directly to `main`; push the feature branch and use a pull request for integration.
- Keep Conventional Commits focused and preserve existing user changes. Never force-push to `main`, rewrite published history, or commit secrets, credentials, Terraform state, or local environment overrides.
- Before pushing, run the applicable Rust format, check, Clippy and test commands, Buf lint/build/generation, TypeScript and frontend build/tests, and Terraform format/validate and infrastructure smoke checks. Report real failures and any unavailable checks.
- After pushing, monitor GitHub Actions and fix failures on the feature branch. Verify the resulting CI status and clean working tree.
- Use isolated worktrees or separate file ownership for parallel work. Only the main orchestrator may integrate and push. Use one Terraform operator per state.
- Destructive infrastructure operations, secret rotation, data deletion, and irreversible changes require explicit owner authorization.

## Frontend design-system compliance

- `DESIGN.md` is the authoritative design contract. Read it before changing any screen; exported mock-ups are visual references, never code to paste.
- Build screens from `@vietstar/ui` (`packages/ui`). Extend or add a shared component there instead of duplicating markup or styling in `apps/web`.
- Use only the semantic tokens and type scale from `packages/ui/src/theme.css`. No raw palette classes (`slate-*`, `red-*`, ...), hard-coded colors, arbitrary font sizes, or radii above 8 px in feature code.
- Prohibited: gradients, glassmorphism or `backdrop-blur`, neumorphism, decorative blobs or illustrations, excessive rounded corners or animation, landing-page heroes inside the app, and generic AI-dashboard styling.
- Show real API data only. Never present fake statistics, sample records, invented permissions, or unimplemented business operations as working features; future modules stay out of navigation until their backend exists.
- The frontend uses a fixed light appearance, regardless of operating-system appearance or legacy saved theme preferences. Do not add a theme selector, theme provider or dark-mode bootstrap.
- Every screen uses the fixed light appearance, Vietnamese copy without a translation layer, keyboard operation, and the loading, empty, error, permission-denied and session-expired states.
- Keep the stack: React, Vite+ (Vite, Rolldown, Vitest, Oxlint, Oxfmt through the project-local `vp`), Bun workspaces, Tailwind CSS, shadcn/ui-style Radix components, Lucide React, TanStack Router/Query/Form/Table, Connect-Query and the generated protobuf clients. Do not introduce Next.js, Firebase, Supabase, external authentication, or a replacement backend.
- Frontend tooling is Vite+ 1.10 (`vite-plus`, pinned in the root `package.json` catalog), run through package scripts and Go Task, never a global `vp`: `task dev:web` (`vp dev`), `bun run --filter @vietstar/web test` (`vp test`), `bun run build:web` (`tsc -b && vp build`), `task lint:web` (`vp fmt --check`, `vp check` per package, `tsc`). Lint rules live in each package's `vite.config.ts`, formatter settings in the root `vite.config.ts`; `tsc` is the type gate (`vp check` type checks stay off while tsrs is a release candidate). Bun installs packages and runs `vp`; Vitest and Playwright run on the Node version mise pins. Import test APIs from `vite-plus/test`, not `vitest`.
- Frontend changes must pass `task lint:web`, the web unit tests and build, and `task test:e2e` (Playwright flows plus axe WCAG 2.1 AA checks in the fixed light appearance). Review UI changes with real browser screenshots (`E2E_SCREENSHOTS=1`) against the approved references before committing.

## Maintainability and architecture fitness

- `task check:architecture` runs in CI and must pass: file-size ratchet, crate layers, domain purity, frontend import rules, public surface, unused dependencies, duplicates and image pins (`scripts/fitness/`). Size thresholds (Rust file 500 / function 60, React file 400 / component 150, TS hook 250, PowerShell 400, test file 800, workflow 400) are review signals, not quotas.
- `scripts/fitness/baseline.json` records the remaining exceptions with a reason. Lower an entry when a file shrinks and delete it when the file is back under the threshold; never raise one to make a change pass.
- CI is change-aware (`docs/infrastructure/ci-pipeline.md`): `scripts/ci/rules.ts` is the only place that maps paths to CI jobs. Add a rule there for a new area instead of `paths:` filters, keep `CI status` the single required check, and preview with `task ci:plan`.
- Commands go through the shared pipeline in `vietstar_database::command` (authorization before and on replay, one transaction, fingerprint and receipt, optimistic concurrency, audit and outbox in the same transaction). Do not add a parallel path or a generic repository framework.
- Extract shared code only for shared behaviour: helpers that merely share a name stay separate. Operator scripts dot-source `infra/scripts/lib/`; container images are pinned once in `infra/config/images.json`.
- Integration tests keep one binary per crate and feature (`tests/<name>/main.rs` plus modules); keep test function names stable, since documents cite them.

## .NET and Angular migration candidate (Phase 05.6)

These rules apply to `src/`, `tests/`, `apps/web-ng`, `apps/keycloak-theme` and `docker/` until the cutover replaces the Rust and React stack (ADRs 0007-0010, `docs/plans/phase-05.6-migration-progress.md`). The Rust/React rules above still govern the legacy code.

- .NET: SDK and packages pinned in `global.json` and `Directory.Packages.props` (central management, `packages.lock.json`, NuGet audit). Builds treat warnings as errors and run the analyzers and code style. No preview or RC packages, MediatR, AutoMapper, MassTransit, Dapper, ASP.NET Identity or a home-made token issuer.
- CQRS: every use case is a Mediator (martinothamar/Mediator) `IAppCommand<T>` or `IAppQuery<T>` with an `internal sealed` handler, exactly one `IRequestAuthorizer<T>` (public requests derive from `AllowAnonymous<T>`), and at most one FluentValidation validator for input rules only. Domain invariants stay in the domain types; database constraints stay in the schema.
- `AddMediator` takes the pipeline behaviors as a literal array in each composition root, in the order of `DatabaseServiceCollectionExtensions.PipelineBehaviors` (validation, then the command transaction or the query snapshot). Never add a parallel dispatcher or call a handler directly; a missing handler is a build error.
- Persistence: handlers use `DatabaseSession` (`Db<TContext>()`, `Sql()`) only. Only the pipeline, the outbox engine and the schema migrator begin, commit or roll back transactions (enforced by `tests/Vietstar.Architecture.Tests`). Schema changes are EF migrations applied by `vietstar-admin migrate`, never at start-up; byte-compatible fingerprints, cursors, event payloads and object keys keep their legacy format.
- Modules (`Vietstar.Identity`, `Vietstar.Catalog`) never reference each other, the transport or the contracts; the transport sends Mediator messages and never touches EF Core or Npgsql. Integration events go through the PostgreSQL outbox, not Mediator notifications.
- Tests run on real PostgreSQL (and Garage or Keycloak where the behaviour needs them), never EF InMemory or SQLite. One test project per module or host; keep test names stable.
- Identity: Keycloak authenticates; Vietstar One authorizes (PBAC recomputed from the database on every request). Users map by `(issuer, subject)` only, never by email. Tokens stay server-side; the browser holds the `__Host-` session cookie only. Keycloak credentials reach containers only through mounted files (`kc.sh --config-file`), never environment variables or arguments.
- Angular (`apps/web-ng`): NG-ZORRO 22 is the component library, imported per component (no whole-library modules); CDK only where NG-ZORRO has no component. No PrimeNG, Angular Material, Spartan, Taiga, TanStack Table or AG Grid. Tables use `nz-table` with `nzFrontPagination` off and the keyset cursor footer; sorting and filtering happen on the server.
- Styling comes from `packages/design-tokens` (CSS custom properties feeding Tailwind, the NG-ZORRO theme and the Keycloak theme). The `DESIGN.md` rules above apply: fixed light appearance, Vietnamese copy, radius at most 8 px, no gradients, glassmorphism or decorative illustrations, no `!important` or deep selectors to restyle NG-ZORRO.
- The Keycloak theme (`apps/keycloak-theme`) changes presentation only: never change Keycloak's flows, form actions, field names, hidden inputs or CSP.
- Images: `docker/*.Dockerfile`, base images pinned by digest, non-root, no shell in the runtime where the base allows it. CI scans each image with Grype.

## Graphify (optional local code graph)

- Graphify is an optional developer aid for navigating the code: `task graph:build`, `task graph:update`, `task graph:status`, `task graph:query -- "<question>"`, `task graph:impact -- <symbol>`. It extracts from source locally (AST only, `--code-only`); nothing is sent to an LLM or any external service.
- Never upload source code, `graphify-out/` or graph data to external services, and never commit `graphify-out/` (it is git-ignored). Keep `.graphifyignore` excluding secrets, state, backups, generated clients and build output.
- Graphify is not a CI, build or production dependency, and no task may require it. Do not install Git hooks for it in the repository; a developer may opt into Graphify's own hooks on their machine.
- Treat graph output as a hint: confirm findings in the code before acting, and refresh the graph (`task graph:update`) after large refactors.

## Secrets

- `docs/security/secrets-management.md` is authoritative. Doppler (project `vietstar-one`: `dev` for DEV, `stg` for DEMO `default`, `prd` reserved and empty) is the source of the managed credentials; the host materializes owner-only files with `task secrets:*`, and containers read them from read-only `/run/secrets` mounts. DEMO `verify`, CI, the age backup identity, GHCR and Tailscale credentials stay outside Doppler.
- Never print, log, commit or pass a secret value or token as a command-line argument; use standard input, owner-only files or memory. No credential in Terraform variables, tfvars, outputs, state or container environments, and no `doppler_secrets` data source.
- Agents do not read or index secrets files, `mounted-secrets/`, `*.last-known-good`, Terraform state, saved plans, Doppler secret values or the age identity unless a task cannot be done otherwise, and never upload them. Keep `.gitignore` and `.graphifyignore` excluding them.
- No Doppler MCP server, no broad agent access to Doppler, no new Doppler environment, config or token, no migration and no rotation without the owner's explicit approval. `secrets:sync` never restarts services; a changed value is written only with `-AcceptChanges` as part of an approved rotation.
- Lint, tests, builds, CI and Git must never need Doppler.
