# CI pipeline and change detection

`.github/workflows/ci.yml` runs only the jobs that a change can affect. A
first job, `changes`, classifies every changed file, and each other job runs
only when its id is in the resulting list. The `CI status` job sums up the
run. It is the one check that branch protection should require.

The path rules live in one place, [`scripts/ci/rules.ts`](../../scripts/ci/rules.ts).
No workflow uses `paths:` filters. A path filter skips the whole workflow, so
a required check would stay pending forever.

## When the full pipeline runs

| Trigger | Mode | Why |
|---|---|---|
| `pull_request` | selective | Compares the whole pull request, from the merge base of the base and head commits (`git diff base...head`), not only the latest push |
| `push` to `main` | full, but Windows follows the diff | The release workflow publishes every commit on `main` whose CI push run succeeded, so `main` gets full validation. The Windows job checks the operator scripts only, so it runs on `main` only when its inputs changed |
| `workflow_dispatch` | full | Manual full run: Actions → CI → Run workflow, on any branch |
| `schedule` (Monday 02:23 Vietnam time) | full | Weekly regression, Windows included. It also catches new NuGet advisories and image vulnerabilities when no dependency changed |
| Unclassified file, or the diff cannot be computed (missing history, failed `git`) | full | Unknown changes are treated conservatively |

Release image publication (`release.yml`) requires a successful CI **push**
run on `main` for the exact commit, and that run is always full. It builds,
scans and publishes the backend, web and Keycloak images
([release images](../deployment/release-images.md)).

## Concurrent runs

| Run | Concurrency group | Effect |
|---|---|---|
| Pull request | `ci-<pull request ref>`, cancelling | A new push to the pull request cancels its older run. The cancelled run's `CI status` fails |
| Push to `main`, manual, scheduled | `ci-<commit>` | Every commit has its own run. Runs for different commits never wait for or cancel each other |

GitHub keeps one pending run per group and cancels the older one. With one
group for the branch, a second merge waited for the first and a third
cancelled the second, which left commits on `main` without a verdict or a
release ([audit, F-01](../audits/ci-cd-performance-findings.md)).

Two full runs need about 40 jobs and the account runs 20 at a time, so jobs of
the second run can queue for runners. Runs share nothing else: each job has
its own runner, the blue-green and candidate stacks live under `$RUNNER_TEMP`,
and no CI job writes to a registry or reaches DEV or DEMO (jobs pull public
images and read the release's layer cache).

## Categories and the jobs they run

The first matching rule wins. Renamed and copied files count for both the old
and the new path. A file moved out of a component changes that component too.
Deleted files are classified by their old path.

| Category | Paths | Jobs |
|---|---|---|
| ci | `.github/workflows/ci.yml` and the workflows it calls (`codeql.yml` included), `scripts/ci/**` | all |
| workflows | other `.github/workflows/**` (release), `.github/zizmor.yml`, `.github/codeql/**` | workflows, architecture, codeql, sonar |
| runbook | `docs/infrastructure/monitoring.md`, of which `test:monitoring` requires a section for every alert | docs, infrastructure |
| docs | other `docs/**`, any `*.md` | docs |
| database | `src/Vietstar.Migrations/**` | architecture, dotnet, codeql, images, image-scan, web-e2e, blue-green, infrastructure, sonar |
| dotnet-dependencies | `Directory.Packages.props`, `**/packages.lock.json`, `global.json`, `.config/dotnet-tools.json` | architecture, dotnet, supply-chain, images, image-scan, web-e2e, sonar |
| keycloak-theme-dependencies | `apps/keycloak-theme/package.json`, `apps/keycloak-theme/bun.lock` | architecture, keycloak-theme, supply-chain, images, image-scan, web-e2e, sonar |
| keycloak-theme | other `apps/keycloak-theme/**`, `docker/keycloak.Dockerfile*` | architecture, keycloak-theme, codeql, images, image-scan, web-e2e, sonar |
| design-tokens | `packages/design-tokens/**` | architecture, web, keycloak-theme, images, image-scan, web-e2e, sonar |
| web-dependencies | `package.json`, `**/package.json`, `bun.lock`, root `.oxfmtrc.json`, root `tsconfig*.json` | architecture, contracts, web, supply-chain, images, image-scan, web-e2e, sonar |
| contracts | `contracts/**`, `buf.yaml`, `buf.gen.yaml`, `buf.lock`, `packages/api-client/**` | architecture, contracts, dotnet, web, images, image-scan, web-e2e, sonar |
| layout-checks | `apps/web/e2e/visual/**` (approved pictures included), `apps/web/e2e/playwright.visual.config.ts` | architecture, web, codeql, sonar |
| layout-checks | `infra/scripts/visual-tests.ps1`, its `lib` helper and its test: where `task test:visual` runs on a developer machine | architecture, infrastructure, windows-scripts, sonar |
| frontend | other `apps/web/**`, `docker/web.Dockerfile*` | architecture, web, codeql, images, image-scan, web-e2e, sonar |
| dotnet-tests | `tests/**` | architecture, dotnet, codeql, sonar |
| backend | `src/**`, `Vietstar.slnx`, `Directory.Build.*`, `.editorconfig`, `docker/backend.Dockerfile*` | architecture, dotnet, codeql, images, image-scan, web-e2e, sonar |
| toolchain | `mise.toml`, `Taskfile.yml`, `infra/tasks/**`, `.gitattributes` | all |
| test-services | `infra/config/garage/**`, `infra/config/images.json` | architecture, infrastructure, monitoring-images, monitoring-live, images, image-scan, web-e2e |
| identity-realm | `infra/keycloak/**` | architecture, dotnet, infrastructure, images, image-scan, web-e2e |
| demo-deployment | `infra/scripts/demo.ps1`, `infra/scripts/demo/**`, `infra/terraform/environments/demo/**`, the rehearsal and its probes in `infra/scripts/tests/` | architecture, infrastructure, windows-scripts, images, image-scan, blue-green, sonar |
| monitoring | `infra/config/monitoring/**`, `infra/terraform/environments/monitoring/**`, `monitoring.ps1` with its libraries and test | architecture, infrastructure, windows-scripts, images, image-scan, monitoring-live, sonar |
| candidate | `infra/scripts/candidate.ps1`, `infra/scripts/candidate/**`, `infra/scripts/garage.ps1`, `infra/scripts/lib/**`, `infra/terraform/environments/candidate/**`, `infra/terraform/modules/**`, the candidate Caddyfile | architecture, infrastructure, windows-scripts, images, image-scan, web-e2e, blue-green, sonar |
| operator-scripts | other `infra/scripts/**` and `infra/terraform/**`, `infra/config/secrets.json` | architecture, infrastructure, windows-scripts, sonar |
| infrastructure | other `infra/**` (Caddy) | architecture, infrastructure |
| container | `.dockerignore` (deny-all fallback) | architecture |
| architecture | `scripts/fitness/**` | architecture, codeql, sonar |
| repository | `.gitignore`, `.graphifyignore`, `.claude/**`, `.codex/**` | architecture |
| *(no rule)* | anything else | all |

`scripts/ci/rules.ts` is authoritative; `task ci:plan` shows what a branch
runs. The table summarizes it.

### Dependency mapping

The job lists encode these indirect dependencies. They are the reason a change
runs checks outside its own directory:

- **Contracts → both sides.** The Protobuf files generate the C# services
  (`src/Vietstar.Contracts`, at build time) and the TypeScript client
  (`packages/api-client`, committed).
- **Backend, web and theme → images → browser suite.** `images` builds the
  three images once, `image-scan` scans them and `web-e2e` drives the real
  stack on them, so a change to any of them runs all three. A job that uses
  another job's output lists it in `NEEDS` in `rules.ts`, and every rule that
  plans it plans that job too (`plan.test.ts`).
- **Design tokens → both frontends.** The Angular application and the
  Keycloak theme both consume `packages/design-tokens`.
- **Migrations → three places.** The EF Core migrations live in
  `src/Vietstar.Migrations` and run in the PostgreSQL integration tests
  (`dotnet`) and through `vietstar-admin migrate` (`web-e2e`). The backup
  restore check (`infrastructure`) applies them with `task db:migrate`, and
  the blue-green rehearsal (`blue-green`) plans them with `migrate-plan`.
- **Realm → identity tests and browser suite.** `infra/keycloak/realm` is
  imported by the Keycloak used in the identity tests and by the candidate.
- **Candidate stack → browser suite.** `web-e2e` provisions the stack with
  `candidate.ps1`, the shared script library and Terraform modules.
- **DEMO deploy path → blue-green rehearsal.** `blue-green` deploys and rolls
  back a disposable DEMO instance with `demo.ps1`, the DEMO root, the shared
  modules and the edge template, on this commit's images.
- **Reference gallery → `web`.** The layout checks run on a static build of
  the gallery, so they are in the `web` job, which every change to the
  frontend, the design tokens, the API client or the dependencies runs, and not
  in `web-e2e`, which backend changes run as well.
- **.NET tests stay in `dotnet`.** They are not part of any image, so a
  test-only change does not run the browser suite.
- **Garage configuration and image pins → browser suite.** `web-e2e` starts
  Garage from `infra/config/garage/garage.toml`.
- **Operator scripts → Windows.** The DEV and DEMO hosts run Windows.
- **Coverage → SonarQube Cloud.** `sonar` imports the coverage reports of
  `dotnet` and `web`. It waits for both (`AFTER` in `rules.ts`) without
  needing them planned: ci.yml gates it on `!cancelled()`, it imports the
  reports of the jobs that ran and fails when one of them failed. SonarQube
  Cloud analyses C#, TypeScript, workflows, Dockerfiles and Terraform, so every
  category with such files runs it; documentation, the realm, Garage and Caddy
  configuration and ignore files do not.
- **Architecture fitness** measures every authored file type except
  Markdown, so every category except `docs` runs it.

## Jobs

| Job | Checks |
|---|---|
| `changes` | Classifies the changed files, writes the plan to the job summary |
| `architecture` | `task check:architecture`: file-size ratchet, frontend imports, public surface and unused .NET dependencies, duplicates, image pins |
| `docs` | Relative Markdown links resolve to tracked files (`scripts/ci/docs.ts`) |
| `workflows` | `task test:ci`: actionlint, the zizmor security audit of the workflows (`.github/zizmor.yml`; its online audits use the job's read-only token), plus tests of the change detection, the status decision and the workflow wiring |
| `dotnet` | Locked restore with NuGet audit, Release build with warnings as errors, `dotnet format`, architecture, host and PostgreSQL integration and security tests with code coverage (`coverage-dotnet` artifact, see [Code coverage](#code-coverage)) |
| `web` | Oxfmt, ESLint, `tsc`, unit tests with code coverage (`coverage-web` artifact), production SSR build, bundle budget, SSR smoke test, and the [layout checks](../design/screen-patterns.md#layout-checks) of the reference gallery in Chromium (`web.yml`); when those fail, the pictures are in the `layout-pictures-*` artifact |
| `contracts` | Buf lint and build, `buf generate`, and no drift in `packages/api-client/src/gen` |
| `supply-chain` | Known vulnerabilities in the NuGet packages, direct and transitive (`bun scripts/ci/nuget-audit.ts`), and in every lock file, the Bun ones included (OSV-Scanner, which sends package names and versions to osv.dev, never source code); `task verify:deps`; also weekly |
| `codeql` | `codeql.yml`: CodeQL's default security queries for C#, JavaScript and TypeScript, and GitHub Actions, from the sources (no build), as a gate: it uploads nothing (the repository's CodeQL default setup fills code scanning) and fails on high and critical findings (security severity 7.0 or more, `scripts/ci/codeql-gate.ts`) |
| `keycloak-theme` | Theme lint and tests |
| `images` | `images.yml`: builds the backend, web and Keycloak images of this commit once, in parallel, with the release's build (Buildx reading the release's `gha` layer cache for the web and Keycloak images, never writing it; the backend image is built without a layer cache, as in the release, because the cache cost more than it saved ([audit, F-02](../audits/ci-cd-performance-findings.md)); the Keycloak image builds the theme JAR). Each image is exported to a tar archive, not loaded, and passed on as a one-day workflow artifact; nothing is pushed |
| `image-scan` | `image-scan.yml`: loads each image and scans it with Grype (fixable high and critical; critical only for Keycloak, as in the release) and writes its SPDX SBOM as an artifact. It runs beside `web-e2e`, not before it |
| `monitoring-images` | `monitoring-images.yml`: scans the seven upstream images of the monitoring stack and the Playwright image of the local layout checks (`task test:visual` on a distribution Playwright has no profile for), as pinned in `infra/config/images.json`, with Grype (fixable critical). No build of ours changes them, so a pull request runs it only for a changed pin or pipeline; every push to main and the weekly run scan them again |
| `monitoring-live` | `monitoring-live.yml`: starts the candidate stack and the [monitoring stack](monitoring.md) beside it, with synthetic credentials and no channel that reaches a person, and checks it running (`scripts/ci/monitoring-live.ts`): the metrics and queries the alerts and the dashboard use, alerts that fire and recover, logs and traces after a visit with synthetic personal data, plans, refused configurations, a stopped collector. Also planned for `src/Vietstar.Hosting/**` and `ClientErrors.cs`. Weekly and manual runs also measure its cost (`monitoring-measure.ts`, job summary) |
| `web-e2e` | `web-e2e.yml`: loads the images the `images` job built (`candidate.ps1 build -Prebuilt` records them instead of building), starts the candidate stack (server, worker, web, Keycloak, PostgreSQL, Garage, Mailpit, Caddy) with state and synthetic secrets under `$RUNNER_TEMP`, applies the migrations with the release migration command, bootstraps `e2e.admin` with a random password (masked, passed on standard input), and runs Playwright with axe (WCAG 2.1 AA) in the fixed light appearance (`scripts/ci/e2e.sh`). Keycloak requires a password update at first sign-in; `auth.setup.ts` sets the same password. On failure it prints the service logs and keeps screenshots and `error-context.md` only, never traces |
| `blue-green` | `blue-green.yml`: loads the images the `images` job built, labels a copy as a second release, and runs `infra/scripts/tests/blue-green-rehearsal.ps1` on a disposable DEMO instance under `$RUNNER_TEMP` (`scripts/ci/blue-green.sh`): a deploy that fails validation, one that fails while live and rolls back automatically, a successful deploy, an instant rollback and cleanup, while a load probe and a signed-in session must see no failure ([Blue-green deployment](../deployment/blue-green.md)) |
| `infrastructure` | Terraform, script tests, alert rule tests, monitoring configuration and message delivery to stand-ins (`task test:monitoring`), proxy chain and blue-green edge, provisioning, backup and restore, drift |
| `windows-scripts` | Script parsing and tests on Windows |
| `sonar` | `sonar.yml`: SonarQube Cloud analysis with the SonarScanner for .NET (builds the solution; also analyses TypeScript, workflows, Dockerfiles and Terraform), importing the coverage of `dotnet` and `web`; waits for the quality gate, then fails a pull request whose new code is less than 90 % covered, has duplicated lines, a security hotspot to review or an open issue (`scripts/ci/sonar-gate.ts`, [Code quality](code-quality.md#sonarqube-cloud)) |
| `CI status` | Aggregate verdict |

The long shell steps live in `scripts/ci/*.sh`, which keeps `ci.yml` under the
workflow size threshold. Because they live under `scripts/ci/`, changing one
of them runs the full pipeline.

## Code coverage

The `dotnet` and `web` jobs collect coverage in their existing test run (no
second run), write a table to the job summary and upload the reports. They set
no threshold themselves: the `sonar` job imports both reports into SonarQube
Cloud, whose quality gate and a stricter check (90 % coverage of new code)
fail a pull request whose new code is not covered enough ([Code quality](code-quality.md#sonarqube-cloud)).

- **.NET**: every test project references `Microsoft.Testing.Extensions.CodeCoverage`
  (`Directory.Build.targets`), and the test loop passes `--coverage` with
  `tests/coverage.config.xml`, writing one Cobertura file per project. The pinned
  ReportGenerator local tool (`.config/dotnet-tools.json`) merges them into
  `artifacts/coverage/dotnet/report` (merged Cobertura, HTML, `Summary.json`),
  and `scripts/ci/coverage.ts` writes line, branch and method coverage per
  assembly to the summary. The `coverage-dotnet` artifact (14 days) holds the
  per-project and merged reports. Locally, `task coverage:dotnet` runs the same
  commands; it needs `VIETSTAR_TEST_DATABASE_URL` (a disposable PostgreSQL) and
  Docker for the Garage and Keycloak test containers.
- **Web**: `bun run test:coverage` (`ng test --coverage`) uses Vitest's V8
  provider with the options in `apps/web/angular.json`: all of `apps/web/src`
  except specs and `src/testing`, so files no test loads count as uncovered.
  It writes text, JSON summary, Cobertura and HTML reports to
  `apps/web/coverage/web` (ignored by Git), uploaded as `coverage-web`.
  `bun run test` stays without coverage.
- **Excluded, and why**: only code nobody writes by hand. For .NET these are
  the test projects and `Vietstar.TestSupport`, build output under `obj/` (the
  Protobuf and gRPC services generated from `contracts/proto`), the EF Core
  migration `*.Designer.cs` files and model snapshot, and members marked as
  generated (`GeneratedCode`, `DebuggerNonUserCode`: Protobuf, gRPC and the
  Mediator source generator), which the tool excludes by default. The generated
  TypeScript client (`packages/api-client/src/gen`) lies outside the measured
  `apps/web/src`. Hand-written migrations, domain, authorization and security
  code are always measured.
- **Keycloak theme**: not measured; it is a separate Bun workspace whose tests
  CI runs through `task theme:test` together with lint, so coverage would need
  its own dependency, test options and report steps for a presentation-only theme.

## Branch protection

`CI status` runs with `if: always()`. It fails when:

- change detection failed or produced no job list;
- a planned job failed, was cancelled, or was skipped;
- a job is missing from its `needs`, or is not known to `rules.ts`.

Jobs that were not planned and were skipped pass. A skipped job therefore never
leaves a check pending, and a failed or cancelled required job always blocks
the merge. A cancelled run still produces a failed `CI status`. A skipped
status job would count as passing, which is why it uses `always()` and not
`!cancelled()`.

Require only **`CI status`** in the `main` ruleset. Do not require the
individual job checks: they are skipped by design. The CodeQL code-scanning
rule is separate and unchanged.

## Working with the rules

- Preview a branch: `task ci:plan` (against `origin/main`), or
  `task ci:plan -- --base <rev> --head <rev>`.
- Run the tests: `task test:ci` (actionlint and `bun test scripts/ci`).
- Adding a top-level directory or a new kind of file: add a rule in
  `rules.ts`. The test `every tracked file is classified` fails until you do.
  Until then, the file runs the full pipeline.
- Adding a CI job: add its id to `JOB_IDS`, gate it with
  `contains(fromJSON(needs.changes.outputs.jobs), '<id>')`, and add it to the
  `status` job's `needs`. `workflow.test.ts` checks all three. A job that
  uses another job's output lists it in `NEEDS`; one that only waits for
  other jobs when they run, like `sonar`, lists them in `AFTER` and is gated
  with `${{ !cancelled() && contains(...) }}`.

## Cost

The repository is public, so the standard GitHub-hosted runners are free and
runner-minutes matter only as concurrency (20 jobs at a time). Durations of
the .NET and Angular pipeline are in the
[CI/CD performance audit](../audits/ci-cd-performance-audit.md) and its
[baseline](../audits/ci-cd-performance-baseline.json). The figures of the Rust
pipeline are in history at `213da57:docs/infrastructure/ci-pipeline.md`.
