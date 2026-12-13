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
| `push` to `main` | full, but Windows follows the diff | The release workflow publishes every commit on `main` whose CI push run succeeded, so `main` gets full validation. Windows minutes cost twice as much, so that job runs on `main` only when its inputs changed (as before) |
| `workflow_dispatch` | full | Manual full run: Actions → CI → Run workflow, on any branch |
| `schedule` (Monday 02:23 Vietnam time) | full | Weekly regression, Windows included. It also catches new RustSec advisories when no dependency changed |
| Unclassified file, or the diff cannot be computed (missing history, failed `git`) | full | Unknown changes are treated conservatively |

Release image publication (`release.yml`) is unchanged. It still requires a
successful CI **push** run on `main` for the exact commit, and that run is
always full.

## Categories and the jobs they run

The first matching rule wins. Renamed and copied files count for both the old
and the new path. A file moved out of a component changes that component too.
Deleted files are classified by their old path.

| Category | Paths | Jobs |
|---|---|---|
| ci | `.github/workflows/ci.yml`, `scripts/ci/**` | all |
| workflows | other `.github/workflows/**` (release) | workflows, architecture |
| docs | `docs/**`, any `*.md` | docs |
| database | `crates/database/migrations/**` | architecture, rust, web-e2e, infrastructure |
| rust-dependencies | `Cargo.lock`, `**/Cargo.toml`, `rust-toolchain.toml`, `deny.toml` | architecture, rust, supply-chain, web-e2e |
| web-dependencies | `package.json`, `**/package.json`, `bun.lock`, root `vite.config.ts`, root `tsconfig*.json` | architecture, contracts-and-web, rust, web-e2e |
| web-gateway | `apps/web/vite.config.ts`, `apps/web/scripts/rpc-smoke.ts` | architecture, contracts-and-web, rust, web-e2e |
| contracts | `contracts/**`, `buf.yaml`, `buf.gen.yaml`, `packages/api-client/**` | architecture, contracts-and-web, rust, web-e2e |
| frontend | `apps/web/**`, `packages/**` | architecture, contracts-and-web, web-e2e |
| backend | `apps/server/**`, `apps/admin/**`, `apps/worker/**`, `crates/**` | architecture, rust, web-e2e |
| toolchain | `mise.toml`, `Taskfile.yml`, `infra/tasks/**`, `.gitattributes` | all |
| test-services | `infra/config/garage/**`, `infra/config/images.json` | architecture, infrastructure, web-e2e |
| operator-scripts | `infra/scripts/**`, `infra/terraform/**`, `infra/config/secrets.json` | architecture, infrastructure, windows-scripts |
| infrastructure | other `infra/**` (Caddy) | architecture, infrastructure |
| container | `Dockerfile`, `.dockerignore` | architecture (image pins). The release workflow builds and scans the image |
| architecture | `scripts/fitness/**`, `sgconfig.yml` | architecture |
| repository | `.gitignore`, `.graphifyignore`, `.claude/**`, `.codex/**` | architecture |
| *(no rule)* | anything else | all |

### Dependency mapping

The job lists encode these indirect dependencies. They are the reason a change
runs checks outside its own directory:

- **Contracts → both sides.** The Protobuf files generate the Rust services
  (`transport-grpc`) and the TypeScript client (`packages/api-client`).
- **Backend → browser suite.** `web-e2e` drives the real server, so a Rust
  change runs it. The frontend build and unit tests (`contracts-and-web`) do
  not run.
- **Frontend → browser suite, not Rust.** The exception is the Vite proxy and
  the gRPC-Web smoke script, which also run in the `rust` job (`web-gateway`).
- **Bun workspace → rust.** The `rust` job installs the workspace for its
  gRPC-Web smoke test.
- **Migrations → three places.** The PostgreSQL integration tests (`rust`),
  `vietstar-admin migrate` (`web-e2e`) and the backup restore check
  (`infrastructure`, through `psql`).
- **Garage configuration and image pins → browser suite.** `web-e2e` starts
  Garage from `infra/config/garage/garage.toml`.
- **Operator scripts → Windows.** The DEV and DEMO hosts run Windows.
- **Architecture fitness** measures every authored file type except
  Markdown, so every category except `docs` runs it.

## Jobs

| Job | Checks | Mean duration (8 runs, 2026-12-13) |
|---|---|---|
| `changes` | Classifies the changed files, writes the plan to the job summary | new |
| `architecture` | `task check:architecture`: the six fitness checks that used to run in `contracts-and-web`, plus the image-pin check, which CI had not run before | new |
| `docs` | Relative Markdown links resolve to tracked files (`scripts/ci/docs.ts`) | new |
| `workflows` | `task test:ci`: actionlint, plus tests of the change detection, the status decision and the workflow wiring | new |
| `rust` | fmt, Clippy, check, unit and PostgreSQL tests, gRPC-Web smoke | 4.1 min |
| `supply-chain` | `cargo deny` (advisories, licences, bans, sources) | 0.4 min |
| `contracts-and-web` | Buf lint, build and generation drift, Oxfmt, Oxlint, tsc, Vitest, build, bundle budget | 1.0 min |
| `web-e2e` | Release migration command, Playwright and axe in both themes | 5.0 min |
| `infrastructure` | Terraform, script tests, proxy chain, provisioning, backup and restore, drift | 3.1 min |
| `windows-scripts` | Script parsing and tests on Windows (folded in from the former `windows-scripts.yml`) | 2.0 min (billed at 2×) |
| `CI status` | Aggregate verdict | new |

The long shell steps moved from the workflow into `scripts/ci/*.sh` unchanged,
which keeps `ci.yml` under the workflow size threshold. Because they live
under `scripts/ci/`, changing one of them runs the full pipeline.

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
  `status` job's `needs`. `workflow.test.ts` checks all three.

## Cost before and after

Measured job durations are the means of the 8 most recent successful CI runs
before this change (2026-12-13, warm caches; runs 49105108919 to 49111046100).
"Billed" rounds each job up to a whole minute, as GitHub does for private
repositories. Windows minutes count double. The small Bun-only jobs (changes,
architecture, docs, workflows, status) are estimated at 0.3 min each, which
bills as 1 minute. Replace these estimates with measured values once the
first selective runs exist.

| Pull request changes | Before: jobs | Before: runner min / billed | After: jobs | After: runner min / billed | Wall clock before → after |
|---|---|---|---|---|---|
| Documentation only | 5 | 13.6 / 17 | changes, docs, status | ~0.9 / 3 | 5.0 → ~0.9 min |
| Frontend only | 5 | 13.6 / 17 | + architecture, contracts-and-web, web-e2e | ~6.9 / 10 | 5.0 → ~5.6 min |
| Backend only | 5 | 13.6 / 17 | + architecture, rust, web-e2e | ~10.0 / 14 | 5.0 → ~5.6 min |
| Operator scripts | 5 + Windows | 15.6 / 21 | + architecture, infrastructure, windows-scripts | ~6.0 / 11 | 5.0 → ~3.7 min |
| Release workflow only | 5 | 13.6 / 17 | + architecture, workflows | ~1.2 / 4 | 5.0 → ~0.9 min |
| Push to `main` (full) | 5 | 13.6 / 17 | all except Windows | ~15.1 / 22 | 5.0 → ~5.6 min |

Selective runs save 26–93 % of runner minutes on pull requests: backend
changes save the least, because `web-e2e` still runs. Full runs cost about
1.5 runner minutes (5 billed) more than before. That pays for the change
detection, the aggregate status and the new checks: image pins, Markdown
links and actionlint. The wall clock of a run that reaches the browser suite
grows by about 0.6 min, because change detection runs before it and the
status job after it.
