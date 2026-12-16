# CI/CD performance audit

Audit of the Vietstar One CI, release and deployment path as it stood on 2026-12-16 at `80e7d88`. Nothing in the
pipeline was changed. The findings are in [ci-cd-performance-findings.md](ci-cd-performance-findings.md), the proposed
batches in [ci-cd-optimization-plan.md](ci-cd-optimization-plan.md) and the numbers in
[ci-cd-performance-baseline.json](ci-cd-performance-baseline.json).

Every statement below is marked by how it is known:

- **Measured**: taken from GitHub's run, job and step records or from job logs.
- **Verified**: read in the code or in GitHub's documentation.
- **Estimate**: calculated from measured parts; not yet tried.
- **Hypothesis**: plausible, with no measurement behind it.

## Executive summary

- **The pipeline is already fast.** A full run takes 5.8 minutes at the median and a documentation-only pull request
  0.7 minutes (measured). No redesign is justified.
- **The largest delay is not inside a job.** Pushes to `main` share one concurrency group, so a second merge waits for
  the first. Five of the last 15 `main` runs waited 261 to 323 seconds before starting, and five `main` commits had
  their run cancelled while waiting and never received a verdict or a release (measured, F-01).
- **One cache makes the critical path slower.** The backend image's layer cache downloads a 575 MB layer in 20 to 55
  seconds to skip a restore that takes 7 to 16 seconds without it. The release then spends another 27 to 147 seconds
  writing layers that no later build can reuse (measured, F-02).
- **The browser job waits for Chromium before it starts the stack.** The 48-second install overlaps only the 8-second
  image load (measured, F-03).
- **Releases are associated with the right revision.** All 21 release runs built exactly the commit whose CI run
  triggered them. The `2e9a638` and `5927224` confusion is GitHub's labelling of `workflow_run` runs, which cannot be
  removed, only made visible (verified, F-05).
- **Realistic gain**: about 16 to 21% off a pull request's time to green (5.8 to roughly 4.6 to 4.9 minutes), 23 to
  31% off release publication (3.9 to roughly 2.7 to 3.0 minutes), and the 5-minute wait removed for back-to-back
  merges (estimates).

## Baseline and its limits

Measured from 290 workflow runs between 2026-12-12 and 2026-12-16, every run GitHub holds for the repository.

The pipeline changed shape three times in those five days. Only runs from 2026-12-16 02:25 UTC onward describe the
current one (.NET-only backend, images built once in the `images` job). The Rust-era and intermediate runs are
excluded from the figures and used only for failure history.

| Limit | Effect |
|---|---|
| The current pipeline is under one day old | Samples are small. Each figure carries its n, and P95 is close to the maximum |
| The `blue-green` job landed at 15:59 UTC | One push to `main` and three pull requests ran it |
| No backend-only pull request ran in the current pipeline | That scenario is derived from job medians |
| 20 runs failed before starting on 2026-12-15 and 16 | The account's spending limit, while the repository was private. Excluded |
| Cache hit rates come from sampled logs | Two CI runs and all 21 release backend jobs |
| A DEMO deploy with blue-green was not timed | Deployment lead time is an estimate |

## Current pipeline architecture

Verified in `.github/workflows/` and `scripts/ci/`.

```mermaid
flowchart LR
  C[changes 10 s] --> Q[architecture, docs, workflows, contracts<br/>10 to 17 s each]
  C --> SC[supply-chain 40 s]
  C --> KT[keycloak-theme 24 s]
  C --> W[web 92 s]
  C --> D[dotnet 176 s]
  C --> INF[infrastructure 210 s]
  C --> WIN[windows-scripts 79 s]
  C --> IB[images backend 102 s]
  C --> IW[images web 35 s]
  C --> IK[images keycloak 31 s]
  IB --> E[web-e2e 212 s]
  IW --> E
  IK --> E
  IB --> BG[blue-green 248 s]
  IB --> SCAN[image-scan x3<br/>75 to 99 s]
  E --> S[CI status 11 s]
  BG --> S
  INF --> S
  D --> S
  S -. push to main, success .-> R[Release: build, scan, push x3<br/>backend 219 s]
  R -. local hook, owner's machine .-> DEP[task demo:deploy]
```

Job times are medians of successful jobs (measured).

- `changes` classifies the diff with `scripts/ci/rules.ts`. Every other job is gated on its output, and `CI status` is
  the one required check.
- Pull requests run selectively. Pushes to `main`, manual runs and the weekly run are full.
- `release.yml` runs on `workflow_run` of CI. It checks that the commit is on `main` with a successful CI push run,
  then rebuilds, scans and pushes each image.
- CodeQL runs as GitHub's default setup, outside these workflows.
- Deployment is not in GitHub Actions. A Git hook on the owner's machine waits for the release and runs
  `task demo:deploy`.

All runners are standard GitHub-hosted runners. For a public repository they have 4 CPUs and 16 GB of memory and are
free and unlimited; the Free plan allows 20 concurrent jobs (verified in GitHub's documentation). Runner-minutes
therefore cost nothing here. They matter only as concurrency: a full run uses 19 or 20 jobs.

## Historical timing

Successful first attempts in the current pipeline (measured). Wall-clock is first job created to last job completed.

| Scenario | n | Wall P50 | Wall P95 | Runner-minutes P50 |
|---|---|---|---|---|
| Documentation-only pull request | 3 | 0.7 min | 0.8 min | 0.5 |
| Frontend-only pull request | 2 | 6.2 min | 6.3 min | 13.3 |
| Infrastructure-only pull request | 3 | 6.1 min | 6.1 min | 17.0 |
| Full pull request | 5 | 5.8 min | 6.7 min | 22.5 |
| Full pull request with blue-green | 3 | 6.1 min | 6.5 min | 27.2 |
| Push to `main`, before blue-green | 11 | 5.5 min | 6.5 min | 21.5 |
| Push to `main`, with blue-green | 1 | 7.1 min | n/a | 28.1 |
| Release publication | 15 | 3.9 min | 4.7 min | 7.9 |
| CodeQL on a pull request | 11 | 2.7 min | 4.0 min | 4.3 |
| Push to `main` until images are published | 13 | 10.1 min | 15.3 min | n/a |

- Job queue time is negligible: 2 seconds at the median and 19 at the maximum across 634 jobs.
- The release starts 2 to 5 seconds after CI completes.
- A documentation-only pull request is gated by CodeQL (2.7 minutes), not by CI (0.7 minutes).
- The three infrastructure-only samples touched the candidate scripts, so they also built images and ran the browser
  suite.

Failures and reruns since the .NET pipeline began (87 CI runs, 2026-12-14 17:56 UTC onward, measured):

- 9 runs needed more than one attempt. Most of them fall in the spending-limit window.
- Outside that window the repeated causes were the `website-first-paint` browser test and a web unit test. Both were
  fixed on 2026-12-16 (#41, #37).
- In the current pipeline, 34 runs produced 5 failed jobs and 2 reruns. Three failures were in the web unit and
  browser tests before #37 and #41 merged. The two after #41 are consistent with the pull request's own change (a
  workflow test and a script test). No rerun was needed after #41.

## Critical path

Measured medians, with a few seconds of runner start between jobs.

| Path | Composition | Total |
|---|---|---|
| Pull request to green | `changes` 10 s, backend image 102 s, `web-e2e` 212 s, `CI status` 11 s | about 5.8 min |
| `main` to green | `changes`, backend image, `blue-green` 248 s, `CI status` | about 6.3 min |
| `main` to published | the above, then release backend job 219 s | about 10 to 11 min |
| Next longest | `infrastructure` 210 s (P90 278 s), `dotnet` 176 s (P90 222 s) | 3.5 to 5 min |

The backend image gates both long jobs, so every second in it is a second on the critical path. Once that path is
shortened by about a minute, `infrastructure` at its P90 becomes equally long. That is the floor for the changes
proposed here.

### Inside the three steps that matter

Backend image build in CI, 80 s (measured in the `80e7d88` log):

| Part | Time |
|---|---|
| Download the cached restore layer, 575 MB at about 12 MB/s | 47 s |
| `dotnet publish` of Server, Worker and Admin | 22 s |
| Buildx start, base layers, export | 11 s |

`web-e2e`, 212 s (measured):

| Part | Time |
|---|---|
| Checkout, tools, `bun install`, artifact download | 25 s |
| Load three images (8 s), then wait for the Chromium install | 48 s |
| Start the candidate stack: two Terraform applies, migrations, health | 45 s |
| Bootstrap the administrator, 40 tests on one worker | 93 s |

Release backend job, 219 s (measured):

| Part | Time |
|---|---|
| Download cached layers | 20 to 55 s |
| `dotnet publish` | 23 to 34 s |
| Export the layer cache (`mode=max`) | 27 to 147 s |
| Grype scan, of which 46 s is the vulnerability database | 47 s |
| SBOM, push, record | 30 s |

## Job and step bottlenecks

Other jobs, none on the critical path today (measured):

| Job | Where the time goes |
|---|---|
| `dotnet` 176 s | Build 38 s. Tests 92 s, one project after another: Identity 55 s (starts Keycloak), Catalog 18 s, five others 22 s |
| `infrastructure` 210 s | Script tests 54 s, proxy and blue-green edge tests 53 s, three `dotnet run` migrate calls 63 s, stop and start 21 s |
| `blue-green` 248 s | Five `demo.ps1` operations of 11 to 53 s, each with a 15 s observation window |
| `image-scan` 75 to 99 s, three jobs | 46 s of each is the Grype database download and install |
| `web` 92 s | Unit tests with coverage 38 s, production build 19 s, lint 10 s |
| `windows-scripts` 79 s | `choco install unzip` 12 s, tools 9 s, tests 42 s |

## Cache effectiveness

| Cache | Evidence | Verdict |
|---|---|---|
| mise tools | Hit in every sampled job, 285 MB in about 3 s | Effective |
| NuGet (`dotnet` job) | Hit, 424 MB in 5 s. An uncached restore of the solution takes 8 to 9 s in `supply-chain` | Marginal, harmless |
| BuildKit, web and Keycloak images | Whole build stage reused when the sources did not change: 9 s against 46 s and 113 s | Effective |
| BuildKit, backend image | Download 20 to 55 s to skip a 7 to 16 s restore. The publish layer missed in all 21 release builds | Negative (F-02) |
| Bun packages | No cache. Install takes 2 to 5 s | Not needed |
| Playwright browser | No cache. 48 s, which can overlap the stack start | F-03 |
| Grype database | No cache. 46 s, six times for each `main` commit | F-04 |
| Terraform providers | No cache. `init` and `providers lock` of five roots take about 25 s in total | Not worth a cache |

The repository holds 10.27 GB of caches in 228 entries against a 10 GB limit, so GitHub is evicting by last access
(measured, with the limit verified in GitHub's documentation). Most of it is BuildKit layers. No miss caused by
eviction was seen in the sampled logs.

Cache trust is sound (verified): pull request runs read the release's layer cache and never write it, mise caches are
saved on `main` only, and a pull request's own caches are scoped to its merge ref.

## Test execution

- .NET tests run on real PostgreSQL and Keycloak. Coverage is collected in the same run, so there is no second test
  execution (verified).
- The Angular unit tests take 38 s with coverage and 20 s without (measured on earlier runs). This is one run, not two.
- Playwright runs 40 tests on one worker in 90 s. The single worker is deliberate: the specs share one administrator
  and change catalog data (verified in `apps/web/e2e/playwright.config.ts`).
- Running the .NET test projects side by side could save about 35 s of the `dotnet` job (estimate). That job is not
  on the critical path, so nothing would get faster. Not proposed.

## Build duplication

| Operation | Times for one merged change | Assessment |
|---|---|---|
| Image builds | Pull request CI, `main` CI, release | The first two are different commits. The `main` and release builds are the same commit built twice (F-07) |
| Image scans | Three in CI, three in the release | Intentional gates on different builds. Their database download is the waste (F-04) |
| .NET compile | `dotnet` job, backend image, `infrastructure` (Admin only) | Separate runners with different outputs. Sharing would cost more than the 22 to 40 s each takes |
| Angular production build | `web` job, web image | Same reasoning. The image build is cached when the sources did not change |
| Keycloak theme | Tests in `keycloak-theme`, JAR in the Keycloak image | No duplication: the job runs tests only |
| `buf generate` | `contracts` job, and at build time for C# | Different outputs |
| `dotnet restore` | `dotnet` (cached), `supply-chain` (9 s), backend image | Not worth sharing |
| PostgreSQL and Keycloak start | `dotnet`, `web-e2e`, `blue-green`, `infrastructure` | Each job tests a different thing on its own stack. Intentional isolation |

## Change-aware CI

Verified by reading `rules.ts`, `plan.ts` and `status.ts` and by checking the cross-component dependencies in the code:

- Unknown paths, a missing diff, manual and scheduled runs all fall back to the full pipeline.
- `CI status` fails on a failed, cancelled or unexpectedly skipped job.
- Every push to `main` is full, so a pull request rule that is too narrow is still caught before a release.
- The .NET tests name their Garage and Keycloak images as constants in `tests/`, and the image-pin fitness check ties
  them to `infra/config/images.json`. A pin change therefore reaches the `dotnet` job.
- No bypass was found. No rule change is proposed: finer rules would move work off the critical path only in rare
  cases and add classification risk.

One accepted limit: `release.yml` cannot be exercised by CI. `images.yml` mirrors its build by convention, not by a
shared definition.

## Release and deployment

- **Revision association (measured)**: the `REVISION` build argument and the artifact names of all 21 release runs
  equal `workflow_run.head_sha`. Eight runs are listed under a different, newer commit. No revision was published twice.
- **Root cause (verified)**: for `workflow_run`, GitHub sets `GITHUB_SHA` to the last commit on the default branch.
  The workflow ignores that value and checks out the verified commit explicitly, so the artifacts are right and only
  the label is wrong. The label cannot be changed, but a `run-name` can show the built revision (F-05).
- **The same commit is built twice (measured)**: `main` CI builds with the default `VERSION`, the release with
  `VERSION=sha-<commit>`. The backend assemblies differ in `InformationalVersion`, so the tested and the published
  backend are not identical bits (F-07).
- **Tags are not write-once (verified)**: a re-run for a published commit would push a new build under the same
  `sha-<commit>` tag. DEMO pins digests, so a deployed release is unaffected (F-06).
- **Deployment (verified)**: the local hook finds the release with `gh run list --commit <sha>`, which matches the
  label, not the built revision. It then checks `release.json`, so it cannot deploy the wrong images, but it can wait
  for an hour or give up when two merges land together (F-05).
- **Lead time (estimate)**: push to published 10 to 11 minutes with blue-green in CI, up to one minute of hook
  polling, then the deploy, which observes the new slot for 120 seconds by default. About 14 minutes in total.

## Security considerations

- No finding weakens a check. Scans, CodeQL, the ruleset and the required check stay as they are.
- F-02 removes a cache and F-04 adds one. The Grype database cache must be written only by runs on `main` and never
  shared with pull request scopes. GitHub's cache scoping already enforces this (verified).
- Build-once promotion (option D below) would move image bytes from a CI artifact into a privileged workflow and
  replace BuildKit's provenance attestation. It is deferred for that reason.
- No change gives a pull request workflow a token, credential or write permission.

## Alternative designs

| Option | Pull request feedback | Release | Runner use | Risk and complexity | Verdict |
|---|---|---|---|---|---|
| A. Keep the design, fix the bottlenecks | 5.8 to about 4.7 min | 3.9 to about 2.8 min | slightly lower | low: a few lines in four files | **Recommended** |
| B. Consolidate jobs | unchanged or slower | unchanged | about 1 runner-minute less | medium: coarser failure reports | Rejected: job start costs 10 s, and the long jobs are long for their own work |
| C. More parallelism (split .NET tests, shard Playwright) | unchanged: neither is the gate after A | unchanged | higher | medium to high: shared-state flakiness | Deferred |
| D. Build once, promote by digest | unchanged | about 1.2 min less after A | lower | high: two code paths, new attestation tooling, artifacts cross a trust boundary | Deferred |
| E. A, plus D later if release time matters | as A | as A | as A | as A | The plan follows this |

Larger runners are billed even for public repositories and are tied to paid plans (the documentation fetched does not
state a free tier for them). With queue time at 2 seconds and the gate being network transfer and fixed waits, they
would not help. Self-hosted runners are not proposed.

## Proposed pipeline

```mermaid
flowchart LR
  C[changes] --> IB[images backend<br/>no layer cache, about 75 s]
  C --> O[other jobs unchanged]
  IB --> E[web-e2e<br/>Chromium installs while the stack starts, about 175 s]
  IB --> BG[blue-green 248 s]
  E --> S[CI status]
  BG --> S
  O --> S
  S -. one run for each main commit, no queue .-> R[Release<br/>backend about 135 to 150 s<br/>run named after the built commit]
  R -. hook matches the built commit .-> DEP[task demo:deploy]
```

## Before and after

Estimates, calculated along the critical path and not by adding savings. The conservative figure uses the low end of
each measured saving and the optimistic one the high end.

| Scenario | Now P50 | Now P95 | Runner-min now | After, conservative | After, optimistic | Runner-min after | Change | Confidence |
|---|---|---|---|---|---|---|---|---|
| Documentation-only pull request | 0.7 min (CodeQL 2.7) | 0.8 min | 0.5 | 0.7 min | 0.7 min | 0.5 | none | high |
| Backend-only pull request | about 5.8 min (derived) | n/a | about 14 (derived) | 4.9 min | 4.6 min | about 13 | 16 to 21% | medium |
| Frontend-only pull request | 6.2 min | 6.3 min | 13.3 | 5.3 min | 4.9 min | about 12 | 15 to 21% | medium |
| Infrastructure-only pull request | 6.1 min | 6.1 min | 17.0 | 5.2 min | 5.0 min | about 16 | 15 to 18% | medium |
| Full pull request | 5.8 min | 6.7 min | 22.5 | 4.9 min | 4.6 min | 20 to 21.5 | 16 to 21% | medium |
| Push to `main` (with blue-green) | about 6.3 min (n=4) | 7.1 min | 27 to 28 | 5.9 min | 5.7 min | 25 to 27 | 6 to 10% | medium |
| Push to `main`, wait before start | 0 s (P90 313 s) | 323 s | n/a | 0 s | 0 s | n/a | removed | high |
| Release publication | 3.9 min | 4.7 min | 7.9 | 3.0 min | 2.2 min | 5 to 6.5 | 23 to 44% | medium |
| Push to published | 10.1 min (P90 15.3) | 15.3 min | n/a | 9.0 min | 8.0 min | n/a | 11 to 21%, P90 about 40% | medium |
| Merge to DEMO | about 14 min | n/a | n/a | about 12.5 min | about 11.5 min | n/a | 10 to 18% | low |

The optimistic release figure includes the Grype database cache (F-04), which has not been tried.

## Recommended batches

1. One run for each commit on `main` (F-01), with the documentation corrections (F-10).
2. No layer cache for the backend image (F-02).
3. Chromium installs while the candidate stack starts (F-03).
4. Grype database cache, as a trial (F-04).
5. Release run name, tag guard and the deploy hook's lookup (F-05, F-06).

Details, acceptance criteria and rollback are in the [plan](ci-cd-optimization-plan.md).

## Validation and rollback

- Each batch is one small pull request that touches workflow files only, so it runs the full pipeline.
- It is judged on the medians of at least five runs after the merge against the baseline JSON, on the same jobs and
  steps.
- A batch that does not show its saving is reverted with `git revert`. No batch changes state outside the repository
  except cache entries, which expire by themselves.
