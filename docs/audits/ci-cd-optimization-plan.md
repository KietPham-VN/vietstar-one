# CI/CD optimization plan

Proposed batches for the findings in [ci-cd-performance-findings.md](ci-cd-performance-findings.md), judged against
[ci-cd-performance-baseline.json](ci-cd-performance-baseline.json).

**Status (2026-12-16):** the owner approved the five batches. Batches 1, 2, 3 and 5 are merged
([#51](https://github.com/KietPham-VN/vietstar-one/pull/51), [#52](https://github.com/KietPham-VN/vietstar-one/pull/52),
[#53](https://github.com/KietPham-VN/vietstar-one/pull/53)). Batch 4 was tried and not merged
([#54](https://github.com/KietPham-VN/vietstar-one/pull/54)). Measured results are in the
[audit](ci-cd-performance-audit.md#implementation-results). The rest of this document is the plan as proposed.

## Order and recommendation

| Batch | Change | Findings | Recommendation | Expected benefit |
|---|---|---|---|---|
| 1 | One CI run for each commit on `main`; stale comments | F-01, F-10 | Implement | Removes a wait of about 5 minutes for a third of `main` commits; every commit gets a verdict |
| 2 | Backend image without the layer cache | F-02, F-08 | Implement | 20 to 35 s off every pull request; 60 to 85 s off the release |
| 3 | Chromium installs while the stack starts | F-03 | Implement | 30 to 40 s off every pull request with the browser suite |
| 4 | Grype database cache, on trial | F-04 | Implement as a trial, keep only if measured | Up to 30 to 40 s off the release |
| 5 | Release run name, tag guard, deploy hook lookup | F-05, F-06 | Implement | Deploy automation finds the right release; tags written once |
| - | Build once and promote | F-07 | Defer | About 1.2 minutes of release time, at high complexity |
| - | Admin tool built once in the infrastructure job | F-09 | Defer | 15 to 20 s of a job that is not the gate |
| - | Test parallelism, job merging, finer rules, larger runners | - | Reject | No wall-clock gain; see the findings |

Batches 1, 2, 3 and 5 are independent. Batch 4 follows batch 2. Batch 5 is best merged with or soon after batch 1.

Each pull request changes a file in the `ci` category, so it runs the full pipeline on itself.

## How a batch is measured

1. Before merging, note the baseline medians of the steps named in the batch.
2. After merging, collect at least five successful runs of the same kind.
3. Compare medians with the same script logic as the baseline: job `started_at` to `completed_at`, step durations
   from the jobs API, first attempts only.
4. Keep the batch if the median moved by at least half of the conservative estimate and no new failure appeared.
   Otherwise revert it and record the result in the audit.

No run is started only to produce numbers. Normal pull requests and merges provide them.

## Batch 1: one run for each commit on `main`

- **Files**: `.github/workflows/ci.yml` (the `concurrency` group and its comment, the Windows comment),
  `.github/workflows/images.yml` (header comment), `scripts/ci/rules.ts` (comment on `NOT_FORCED_ON_MAIN`),
  `docs/infrastructure/ci-pipeline.md` (Cost section, the Windows reason).
- **Change**: `group: ci-${{ github.event_name == 'pull_request' && github.ref || github.sha }}`. `cancel-in-progress`
  stays as it is.
- **Benefit**: no wait before a `main` run starts (P90 313 s today). No `main` commit without a verdict.
- **Risk**: low. Two full runs together exceed 20 concurrent jobs, so a few jobs queue.
- **Dependencies**: none.
- **Acceptance**:
  - Two merges within a minute both start within seconds and both end with `CI status` and a release.
  - A new push to a pull request still cancels its older run, and that run's `CI status` is red.
  - `task test:ci` passes.
- **Benchmark**: time from run creation to first job creation for the next ten pushes to `main`.
- **Rollback**: revert the pull request.

## Batch 2: backend image without the layer cache

- **Files**: `.github/workflows/images.yml`, `.github/workflows/release.yml`,
  `docs/infrastructure/ci-pipeline.md` and `docs/deployment/release-images.md` where they describe the cache.
- **Change**: give `cache-from` and `cache-to` a value only for the web and Keycloak images, in both workflows and in
  both release build steps. The Dockerfile does not change.
- **Benefit**: backend image step 80 s to about 45 to 60 s in CI. Release backend job 219 s to about 135 to 160 s.
  Cache storage back under the limit.
- **Risk**: low. The backend build then always restores from nuget.org, in locked mode.
- **Dependencies**: none.
- **Acceptance**:
  - The CI backend build log shows the restore step running and no import from the Actions cache.
  - The release's two build steps still produce one image: "Publish" reuses the local build and takes about as long as
    today (10 to 16 s). If it rebuilds, the batch fails.
  - Web and Keycloak build times are unchanged.
  - A week later the cache usage API reports less than 10 GB.
- **Benchmark**: medians of `Build the backend image` (CI) and `Build for scanning` and `Publish` (release) over five
  runs.
- **Rollback**: revert. The next release writes the cache again.

The second acceptance point needs attention. Today the "Publish" step finds every layer in the Actions cache. Without
that cache it must find them in the builder that the "Build for scanning" step just used. Both steps run in the same
job and builder, so the layers are local; the first release after the merge confirms it.

## Batch 3: Chromium installs while the stack starts

- **Files**: `.github/workflows/web-e2e.yml`.
- **Change**: merge the "Load the images" and "Start the candidate stack" steps: start the install in the background,
  load the images, run `candidate.ps1 build -Prebuilt` and `candidate.ps1 up`, then wait for the install and print its
  log on failure.
- **Benefit**: the two steps take 80 s at the median today; about 45 to 50 s afterwards.
- **Risk**: low. CPU is shared during the stack start.
- **Dependencies**: none.
- **Acceptance**:
  - The suite still runs 40 tests on the images of the commit.
  - An install failure fails the step with its log shown.
  - `Show the candidate's state` still works on failure.
- **Benchmark**: duration of the merged step against the sum of the two old steps over five runs.
- **Rollback**: revert.

## Batch 4: Grype database cache (trial)

- **Files**: `.github/workflows/release.yml`, then `.github/workflows/image-scan.yml`.
- **Change**: `cache-db: true` on `anchore/scan-action`.
- **Benefit**: unproven. Up to 30 to 40 s for each scan if the cache skips the install.
- **Risk**: low for security: thresholds do not change, and the cache is readable only from `main`'s scope. Medium for
  usefulness: it may save little and takes cache space.
- **Dependencies**: batch 2, for the space.
- **Acceptance**:
  - The scan log shows the database restored and its build date no older than a day.
  - The scan step is at least 20 s faster at the median over five releases.
  - Cache usage stays under 10 GB.
  - Otherwise remove it.
- **Benchmark**: scan step medians in the release (47, 50, 55 s today).
- **Rollback**: remove the input.

## Batch 5: release run name, tag guard, deploy hook

- **Files**: `.github/workflows/release.yml`, `docs/deployment/release-images.md`. The hook
  `.git/hooks/demo-autodeploy.ps1` is on the owner's machine and is changed by the owner.
- **Change**:
  - `run-name: Release ${{ github.event.workflow_run.head_sha || inputs.sha }}`.
  - In `verify`, skip the build when all three `sha-<commit>` tags exist, unless a new `rebuild` input is set.
  - Hook: find the release run by its name or its `release-<sha>-<image>` artifacts, not by `--commit`.
- **Benefit**: the run list shows what was built. A repeated run publishes nothing. The hook deploys the older of two
  quick merges instead of waiting an hour.
- **Risk**: low. The guard must treat a partly published set as not published.
- **Dependencies**: none; more useful once batch 1 is in.
- **Acceptance**:
  - After two quick merges, each release run is named after its own commit.
  - A manual dispatch for a published commit ends green and pushes nothing.
  - The hook's dry run finds the release of each of the two commits.
- **Benchmark**: none; this batch is about correctness.
- **Rollback**: revert the workflow change. The hook change is local.

## Deferred

- **Build once and promote (F-07)**: revisit when release time matters or when identical tested and published images
  are required. It needs a design for provenance and for manual releases first.
- **Infrastructure job (F-09)**: revisit if that job becomes the gate after batches 2 and 3.

## What this plan does not touch

Application code, tests, coverage, scan thresholds, CodeQL, the ruleset and required check, DEV, DEMO, Terraform
state, secrets and the technology stack. No new tool, runner type or paid service is introduced.
