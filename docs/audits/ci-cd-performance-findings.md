# CI/CD performance findings

Findings of the [CI/CD performance audit](ci-cd-performance-audit.md) at `80e7d88` (2026-12-16). Timings are from the
runs in [ci-cd-performance-baseline.json](ci-cd-performance-baseline.json); the audit explains the sample and its
limits. Savings are estimates until a batch of the [plan](ci-cd-optimization-plan.md) is merged and compared.

Each finding that was acted on carries a **Status** line; the measured results are in the
[audit](ci-cd-performance-audit.md#implementation-results). The rest of each finding is as written at the audit.

| Priority | Meaning | Findings |
|---|---|---|
| P0 | Incorrect, unsafe or broken behaviour | none |
| P1 | Major avoidable bottleneck or waste | F-01, F-02 |
| P2 | Moderate improvement | F-03, F-04, F-05 |
| P3 | Minor improvement or maintainability | F-06 to F-10 |

## F-01 (P1) Runs on `main` wait for each other, and a waiting run is cancelled by the next push

- **Status**: fixed in [#51](https://github.com/KietPham-VN/vietstar-one/pull/51). Three `main` runs since started within 2 to 3 s; two runs side by side have not been observed yet.
- **Where**: `.github/workflows/ci.yml:21`, `concurrency: group: ci-${{ github.ref }}`.
- **Behaviour**: every push to `main` joins the group `ci-refs/heads/main`. A second run stays pending until the first
  finishes. A third push cancels the pending one.
- **Root cause**: `cancel-in-progress: false` protects only the run in progress. GitHub keeps at most one pending run
  in a group and cancels the older one. The comment above the block ("Runs on main are never cancelled: every commit
  on main gets its own verdict") does not hold.
- **Evidence (measured)**:
  - 5 of the 15 `main` runs since 2026-12-16 02:00 UTC waited 261, 323, 293, 289 and 313 seconds before their first
    job was created.
  - 5 `main` commits were cancelled with no job: `ecbaf4a`, `7ef45b8`, `7d562af`, `0007fc7`, `877f266`. None has a CI
    verdict or a release.
- **Proposal**: group pushes by commit: `group: ci-${{ github.event_name == 'pull_request' && github.ref || github.sha }}`.
  Pull requests keep superseding their older runs. Correct the comment.
- **Wall-clock saved**: about 290 seconds for each affected commit, a third of `main` pushes in the sample. P90 of
  push to published falls from 15.3 to about 10 minutes.
- **Runner-minutes**: about 22 more for each commit that is cancelled today, because it now runs.
- **Complexity**: one line and a comment.
- **Risks**: two full runs need about 40 jobs against a limit of 20 concurrent jobs, so some jobs of the second run
  queue. Still faster than waiting for the whole first run. No effect on the required check.
- **Dependencies**: none.
- **Verification**: merge two pull requests within a minute. Both runs start at once, both finish with a verdict, and
  both get a release.
- **Rollback**: revert the line.
- **Confidence**: high.

## F-02 (P1) The backend image's layer cache costs more time than it saves

- **Status**: fixed in [#52](https://github.com/KietPham-VN/vietstar-one/pull/52). Measured: CI backend image job 102 s to 71 s (4 first attempts), release 3.9 min to 2.6 min (n=3).
- **Where**: `.github/workflows/images.yml:42` (`cache-from`), `.github/workflows/release.yml:139-140` and `:182`,
  `docker/backend.Dockerfile:42-49`.
- **Behaviour**: the release exports every layer of the backend build to the Actions cache (`mode=max`). CI and the
  release import it.
- **Root cause**:
  - The restore layer is one 575 MB blob, and BuildKit downloads it at about 12 MB/s. Restoring the same packages from
    nuget.org on the runner is faster.
  - The publish layer can never be reused. It follows `COPY src src`, and `ARG VERSION` carries the commit in the
    release. The release still uploads it for every commit.
- **Evidence (measured, 21 release backend jobs and 2 CI logs)**:

  | Measurement | Values |
  |---|---|
  | Restore without the cache | 7.3, 9.4, 11.0, 13.0, 15.6 s |
  | Download of the cached restore layer, release | 19.5 to 55.4 s, median 24 s (n=16) |
  | Download of the cached restore layer, CI | 28.2 and 47.1 s |
  | Publish step served from the cache | 0 of 21 |
  | Cache export in the release | 27 to 147 s, median 38 s |

  The CI backend image job (102 s median) gates `web-e2e` and `blue-green`. In `2c89238` no backend source changed
  and the build still downloaded the layer and published again.
- **Proposal**: build the backend image without `cache-from` and `cache-to` in both workflows. Keep both for the web
  and Keycloak images, where the whole build stage is reused (9 s against 46 s and 113 s). CI and the release stay the
  same build, which is what the comment in `images.yml` requires.
- **Wall-clock saved (estimate)**: 20 to 35 s on every run that builds images, on the critical path. 60 to 85 s on the
  release's longest job.
- **Runner-minutes (estimate)**: about 0.4 for each CI run and 1.2 for each release. The cache also shrinks by the
  575 MB layer and one publish layer for each commit, which takes it back under the 10 GB limit.
- **Complexity**: low. A matrix value or expression in two files, and the two documents that describe the cache.
- **Risks**: every backend build then needs nuget.org. That is already true for the `supply-chain` job and for every
  build after a dependency change. A locked restore keeps the result identical.
- **Dependencies**: none.
- **Verification**: over five runs, compare the `Build the backend image` step (80 s median) and the release's
  `Build for scanning` step (119 s median) with the baseline.
- **Rollback**: revert. The cache refills on the next release.
- **Confidence**: high for the direction, medium for the size: restore inside BuildKit was measured five times.

## F-03 (P2) The browser job waits for Chromium before it starts the stack

- **Status**: fixed in [#53](https://github.com/KietPham-VN/vietstar-one/pull/53). Measured: browser job 212 s to 194 s (3 first attempts), less than the 30 to 40 s estimated.
- **Where**: `.github/workflows/web-e2e.yml`, steps "Load the backend, web and Keycloak images while Chromium installs"
  and "Start the candidate stack".
- **Behaviour**: `playwright install --with-deps chromium` runs in the background of the load step, and the step waits
  for it before it ends.
- **Root cause**: the install takes about 48 s and the image load 8 s. The 45 s stack start, which does not need the
  browser, begins only afterwards.
- **Evidence (measured, `80e7d88`)**: load step 16:28:46 to 16:29:34, images loaded by 16:28:54. Stack start 16:29:34
  to 16:30:19. Step medians: 32 s and 48 s (n=28 and 29).
- **Proposal**: start the install in the background, load the images, run `candidate.ps1 up`, then wait for the
  install, all in one step. A browser cache is not needed.
- **Wall-clock saved (estimate)**: 30 to 40 s on the critical path of every pull request that runs the browser suite.
- **Runner-minutes (estimate)**: about 0.5 for each run.
- **Complexity**: low. One step reordered.
- **Risks**: the install and the stack start share four CPUs, so the start may take a few seconds longer. The install
  log stays in its file and is printed on failure, as today.
- **Dependencies**: none. Its effect adds to F-02 because both are on the same path.
- **Verification**: the sum of the two steps (80 s median) against the merged step over five runs. The suite still
  runs 40 tests.
- **Rollback**: revert.
- **Confidence**: medium. The overlap is arithmetic; contention is not measured.

## F-04 (P2) Every image scan downloads and installs the Grype database

- **Status**: tried in [#54](https://github.com/KietPham-VN/vietstar-one/pull/54) and not merged. A hit saves about 15 s and a miss costs about 30 s; the fixed cache key would leave a stale entry on `main`.
- **Where**: `.github/workflows/image-scan.yml` and `.github/workflows/release.yml`, the `anchore/scan-action` steps.
- **Behaviour**: each of the three CI scan jobs and three release jobs downloads the vulnerability database and
  installs it.
- **Root cause**: the action's `cache-db` input is off by default (verified in the action's README).
- **Evidence (measured)**: in the sampled scan, 46 of 48 seconds are the database: 6 s download and 39 s install. Scan
  step medians are 48, 50 and 58 s. A `main` commit pays this six times.
- **Proposal**: set `cache-db: true` in the release first, then in CI if it helps.
- **Wall-clock saved (hypothesis)**: up to 30 to 40 s on each release job, on the release's critical path. Nothing on
  the pull request path, where the scans run beside the browser suite.
- **Runner-minutes (hypothesis)**: 1.5 to 2 for each CI run and about 1.5 for each release.
- **Complexity**: low. One input in two files.
- **Risks**:
  - The saving is unproven: the 39 s may be an import that a cache does not skip, and the cached size is unknown.
  - The cache grows by one entry whenever the database changes. Do this after F-02 has freed space.
  - A scan must never use an old database silently. The action checks for updates after restoring; confirm it in the
    log.
- **Dependencies**: F-02 first.
- **Verification**: scan step duration and the database build date in the log, before and after, over five releases.
- **Rollback**: remove the input.
- **Confidence**: low until tried.

## F-05 (P2) A release run is listed under a newer commit than the one it built, and the deploy hook searches by that label

- **Status**: fixed. The run name is in [#51](https://github.com/KietPham-VN/vietstar-one/pull/51); the local hook now finds a release by that name and deploys only a commit that contains what DEMO runs.
- **Where**: `.github/workflows/release.yml` (no `run-name`), and the local hook `demo-autodeploy.ps1` on the owner's
  machine (not in the repository).
- **Behaviour**: GitHub lists a `workflow_run` run under the default branch's head at the time it starts. The run that
  published `5927224` is listed under `2e9a638`.
- **Root cause**: documented GitHub behaviour: for `workflow_run`, `GITHUB_SHA` is the last commit on the default
  branch. The workflow builds `workflow_run.head_sha`, which is correct.
- **Evidence (measured)**: 21 release runs checked. The built revision equals the triggering CI run's commit in all
  21. The label differs in 8. No revision was published twice. The artifacts and `release.json` always name the built
  revision.
- **Is the original issue eliminated?** The artifacts were never wrong and cannot be: the checkout uses the verified
  commit, and the verify job requires a successful CI push run for it. The misleading label remains and will recur
  whenever two commits reach `main` within one CI run.
- **Effect on deployment (verified in the hook)**: the hook calls `gh run list --workflow release.yml --commit <sha>`,
  which matches the label. It then requires `release-<sha>-<image>` artifacts with a matching `release.json`, so it
  never deploys the wrong images. But:
  - for a commit whose release is listed under a newer commit, it finds no run and waits up to 60 minutes;
  - if the only run listed under the commit built an older one, it stops with "Could not download".
- **Proposal**:
  - Add `run-name: Release ${{ github.event.workflow_run.head_sha || inputs.sha }}` so the list shows the built commit.
  - In the hook, find the run by that name or by the artifact name instead of `--commit`. The owner changes this local
    file.
- **Wall-clock saved**: none in CI. It removes a deploy that silently does not happen after back-to-back merges.
- **Complexity**: low.
- **Risks**: none for the artifacts. The hook keeps its `release.json` check.
- **Dependencies**: F-01 makes back-to-back releases more frequent, so do this with it or soon after.
- **Verification**: after two quick merges, each release run shows its own commit, and the hook's dry run
  (`-DryRun -Commit <sha>`) finds the release of the older commit.
- **Rollback**: remove the line; restore the hook's previous lookup.
- **Confidence**: high.

## F-06 (P3) A `sha-<commit>` tag can be pushed twice

- **Status**: fixed in [#51](https://github.com/KietPham-VN/vietstar-one/pull/51). A second release of a published commit pushed nothing (run 49871310669).
- **Where**: `.github/workflows/release.yml`, jobs `verify` and `image`.
- **Behaviour**: re-running a successful CI run on `main`, or a manual dispatch for a published commit, builds again
  and pushes a new image under the same tag.
- **Root cause**: nothing checks whether the tag exists.
- **Evidence**: verified in the workflow. Not observed: each of the 21 revisions was published once.
- **Proposal**: in `verify`, end successfully without building when all three tags exist. Add an explicit input for a
  deliberate rebuild.
- **Saved**: about 8 runner-minutes for each accidental repeat. Mainly integrity: the comment calls the tag immutable.
- **Complexity**: low to medium. Three registry lookups with the workflow token.
- **Risks**: a half-published set (one image pushed, another failed its scan) must still be completed, so the check
  has to require all three tags.
- **Verification**: dispatch the workflow for a published commit. It reports "already published" and pushes nothing.
- **Rollback**: revert.
- **Confidence**: high.

## F-07 (P3) The same `main` commit is built twice, and the tested backend is not the published one

- **Where**: `images.yml` (CI) and `release.yml`.
- **Behaviour**: CI builds the three images without build arguments. Minutes later the release builds them again with
  `VERSION=sha-<commit>`.
- **Evidence**: verified in the workflows. The backend's `InformationalVersion` differs, so its assemblies are not
  identical. The web and Keycloak build stages are identical and come from the cache.
- **Proposal**: none now. Building once and promoting the artifact would save about 1.2 minutes of release time after
  F-02, at the cost of a second code path for manual releases, artifacts crossing into a privileged workflow, and
  replacing BuildKit's provenance and SBOM attestations with another tool.
- **Recommendation**: defer. Revisit if release time becomes a constraint or the owner wants tested and published
  images to be the same bytes.
- **Confidence**: high for the facts.

## F-08 (P3) Cache storage is over its limit

- **Evidence (measured, 2026-12-16 16:50 UTC)**: 10.27 GB in 228 entries against 10 GB. GitHub evicts by last access.
  BuildKit layers are the largest part. There are also ten mise caches of 105 to 352 MB, one for each tool set.
- **Effect**: none seen. The risk is that a useful cache is evicted and a run pays a cold start.
- **Proposal**: F-02 removes the largest and least useful entries. Nothing else.
- **Confidence**: high.

## F-09 (P3) The infrastructure job builds the admin tool three times over

- **Where**: `scripts/ci/backup-restore.sh:11-14`, `infra/scripts/local.ps1:443` (`dotnet run`).
- **Evidence (measured, `80e7d88`)**: `task db:migrate` 43 s (restore and build without a NuGet cache), the second
  call 12 s, `db:migrate:info` 8 s. Both later calls only re-evaluate the build.
- **Proposal**: none now. The job is not on the critical path at its median (210 s). At its P90 (278 s) it will be
  about as long as the shortened browser path, so revisit after batches 2 and 3 if it becomes the gate. The change
  would be in an operator script, which is outside a CI-only batch.
- **Saved (estimate)**: 15 to 20 s of that job.
- **Confidence**: medium.

## F-10 (P3) Comments and documents that no longer match

- **Status**: fixed in [#51](https://github.com/KietPham-VN/vietstar-one/pull/51).
- `ci.yml:18-20`: the concurrency comment (see F-01).
- `ci.yml:270`, `scripts/ci/rules.ts:27-29` and `docs/infrastructure/ci-pipeline.md`: "Windows minutes cost twice as
  much". Standard runners are free for a public repository (verified). The rule may stay; the reason is out of date.
- `docs/infrastructure/ci-pipeline.md`, section Cost: asks for a new measurement. This audit provides it.
- `images.yml:1-4`: says the images go to `image-scan` and `web-e2e`. `blue-green` uses them too.
- **Proposal**: correct them with batch 1.

## Checked and found sound

- **Change detection**: fails closed, and no path bypasses a relevant job (see the audit).
- **`CI status`**: fails on failed, cancelled and unexpectedly skipped jobs. Pull request cancellation cannot produce
  a green status.
- **Coverage**: collected in the one test run, for .NET and for the web.
- **Cache trust**: pull requests cannot write a cache that `main` or the release reads.
- **Queue time**: 2 seconds at the median.
- **Flaky tests**: none seen after #37 and #41.

## Considered and not proposed

| Idea | Reason |
|---|---|
| Run the .NET test projects in parallel | The `dotnet` job is not on the critical path. Shared CPU and one PostgreSQL server add flakiness risk |
| More Playwright workers or shards | The specs share an administrator and catalog data by design |
| Shorter observation windows in the blue-green rehearsal | The windows are what the rehearsal proves. An owner decision, not a performance fix |
| Merging the small jobs | Saves about a runner-minute and no wall-clock time. Failure reports get coarser |
| Finer change rules | Rarely moves work off the critical path. Adds classification risk |
| Larger or self-hosted runners | The gate is network transfer and fixed waits. Larger runners are billed |
| CodeQL path filters for documentation | A required security check. It costs 2.7 minutes on documentation pull requests only |
| Caches for Bun, Terraform providers or Playwright | Each install is 2 to 25 s, or can be overlapped (F-03) |
