# CI performance investigation and optimization (Phase 05.3 addendum)

Scope: `.github/workflows/ci.yml` (five required jobs) and
`.github/workflows/release.yml` (image publication after CI). All numbers
come from the GitHub Actions API (`gh api …/runs/<id>/jobs`) and job logs on
GitHub-hosted `ubuntu-24.04` runners (4 vCPU, 16 GB). Nothing was estimated.

## 1. Baseline (before)

Six consecutive successful pushes to `main` on 2026-12-12, all with warm
caches (a cache entry existed for every job):

| Run | Commit | Wall clock | Runner minutes |
|---|---|---|---|
| [48968712773](https://github.com/KietPham-VN/vietstar-one/actions/runs/48968712773) | `2520696` | 9.7 min | 17.2 (4 jobs) |
| [48973066943](https://github.com/KietPham-VN/vietstar-one/actions/runs/48973066943) | `a169f8b` | 10.5 min | 18.1 (4 jobs) |
| [48985156823](https://github.com/KietPham-VN/vietstar-one/actions/runs/48985156823) | `7289ed1` | 9.3 min | 18.4 |
| [48997771620](https://github.com/KietPham-VN/vietstar-one/actions/runs/48997771620) | `70ca95d` | 10.8 min | 20.2 |
| [48999166184](https://github.com/KietPham-VN/vietstar-one/actions/runs/48999166184) | `cb80baa` | 10.8 min | 20.2 |
| [49008525313](https://github.com/KietPham-VN/vietstar-one/actions/runs/49008525313) | `3f64858` | 10.4 min | 19.0 |
| **Mean** | | **10.3 min** | **19.5** (5-job runs) |

Queue time was 1–3 s for every job in every run, so wall clock is execution
time. Mean job durations, in parallel from the start of the run:

| Job | Mean | Range |
|---|---|---|
| rust | 10.2 min | 9.2–10.7 (critical path in every run) |
| web-e2e | 6.5 min | 5.7–7.0 |
| infrastructure | 1.4 min | 1.1–1.6 |
| contracts-and-web | 0.6 min | 0.5–0.7 |
| supply-chain | 0.4 min | 0.4 |

The release workflow ([49009609960](https://github.com/KietPham-VN/vietstar-one/actions/runs/49009609960))
took 9.4 min after CI: image build 405 s, Grype scan 80 s, SBOM 11 s, push 16 s.

### Where the rust job spent its time (run 49008525313, from the log)

| Step | Duration | Of which compiling |
|---|---|---|
| Restore rust-cache (678 MB) | 39 s | |
| `cargo check --workspace` | 101 s | 184 crates (all dependencies) |
| `cargo clippy --workspace --all-targets` | 11 s | workspace only |
| `cargo test --workspace` | 110 s | 158 crates (all dependencies again, full codegen) |
| `cargo clippy -p foundation-tests --features postgres-tests` | 30 s | dependency subset re-resolved |
| `cargo clippy -p identity -p catalog -p transport-grpc --features …` | 24 s | 〃 |
| foundation PostgreSQL tests | 43 s | 31 s compile |
| identity / catalog / transport PostgreSQL tests | 180 s | 35 + 45 + 50 s compile |
| gRPC-Web smoke (`cargo build -p vietstar-server`) | 17 s | 7 s |
| Save rust-cache | 23 s | |

About 435 s of the 620 s job was compilation; test execution was about 110 s.

### web-e2e (same run)

| Step | Duration |
|---|---|
| Restore rust-cache (310 MB) | 16 s |
| `playwright install --with-deps chromium` | 40 s (apt 31 s, browser download 4 s) |
| `cargo build -p vietstar-server -p vietstar-admin` | 105 s, **183 crates** |
| Garage and migrations | 9 s |
| Browser suite (18 tests, 1 worker) | 145 s (2.4 min of tests) |

### Root causes

1. **The Rust caches restored but were never used.** Cargo 1.100 lays out
   build artifacts as `target/debug/build/<crate>/<hash>/{fingerprint,out}`
   (no `deps/` or `.fingerprint/`). Swatinem/rust-cache 2.9.1 prunes `target/`
   with rules written for the old layout, so it kept almost nothing usable:
   every run of both Rust jobs recompiled ~180 dependencies while still
   downloading 678 MB and 310 MB and uploading on cache misses. Confirmed in
   the logs (`full match: true` followed by 184 crates rebuilt) and by
   inspecting a Cargo 1.100 target directory locally.
2. **The same workspace was compiled up to seven times per run.** Each
   `cargo -p … --features …` invocation re-resolved features for a different
   package subset, so dependencies with different feature sets were rebuilt
   (29–75 crates per step), on top of separate check, test and build modes.
3. **Duplicate compilation across jobs**: rust and web-e2e both built the
   server from scratch (point 1).
4. **The release image** recompiled every dependency in release mode (thin
   LTO) on every push. BuildKit cache mounts are not persisted on hosted
   runners, and copying `apps/` (including the web app) into the Rust stage
   invalidated it on frontend-only changes.

Not bottlenecks (measured): queue time, contracts-and-web (Bun install
~5 s, Buf, lint, Vitest 15–19 s, Vite build 6 s), supply-chain (cargo-deny
5 s), infrastructure (Terraform init/validate 14 s, provision and smoke
23 s, backup and restore verification 8–12 s, drift 6 s, stop/start/restart
22 s), Garage initialization (7 s), artifact transfer (none in CI).

## 2. Changes

| # | Change | Why it is safe |
|---|---|---|
| 1 | rust-cache keeps only `~/.cargo` (`cache-targets: false`); `target/` is cached whole with `actions/cache` per job, keyed on toolchain, `Cargo.lock` and manifests, saved only from `main` and only when the dependency set changes | Cargo's own fingerprints decide reuse, so stale artifacts are rebuilt, never used; no secrets live in `target/` |
| 2 | One feature set in the rust job: `clippy --workspace --all-targets --all-features`, `test --workspace --all-features` (unit and PostgreSQL tests in one build), `build --workspace --all-features --bins` for the gRPC smoke | The `postgres-tests` features only enable test targets (`required-features`); every test that ran before still runs, with the same `DATABASE_URL` |
| 3 | `cargo check --workspace --all-targets` keeps verifying the default feature set | Measured locally: after the all-features build it recompiles only the 12 workspace crates |
| 4 | web-e2e builds the server and admin tool while Chromium installs (background process, failure propagated) | The suite starts only after both finish |
| 5 | web-e2e uploads failure screenshots and page snapshots, never traces | Traces would contain the run's administrator password and session cookie |
| 6 | `concurrency` cancels superseded pull-request runs only | Runs on `main` always finish; the release workflow requires their verdict |
| 7 | Dockerfile: cargo-chef 0.1.78 (fetched by SHA-256) cooks dependencies in their own layer; the Rust stage copies only the Rust members | Measured locally: a source-only change reuses the cooked layer and compiles only the 12 workspace crates; the image passed the DEMO smoke test |

Considered and not adopted:

- **Sharing binaries between jobs through artifacts.** web-e2e would have to
  wait for the rust job (serial chain longer than today's wall clock) and the
  debug binaries are large. With working caches each job builds only the
  workspace crates in parallel instead.
- **sccache.** It cannot cache build-script runs or linking, and the GitHub
  cache backend makes one request per crate; whole-`target` caching restores
  every unit in one transfer. Not benchmarked further once target caching
  worked.
- **Caching Playwright browsers.** The browser download is 4 s; 31 s of the
  install is apt packages that a browser cache would not cover.
- **Path filters.** Every job depends on shared code (contracts generate both
  Rust and TypeScript, Terraform uses the server image), so skipping a job by
  path would weaken required checks.
- **Splitting jobs further.** Each new job pays checkout, toolchain and cache
  restore again (about 40 s).

## 3. Results

Runs after the change, same runner type, same five jobs. The suite also grew
by seven theme tests (25 instead of 18), which makes web-e2e numbers
conservative.

| Run | Commit | Cache | Wall clock | Runner minutes |
|---|---|---|---|---|
| [49013759994](https://github.com/KietPham-VN/vietstar-one/actions/runs/49013759994) | `bc2acc7` | cold (new target keys) | 7.4 min | 17.1 |
| [49014610329](https://github.com/KietPham-VN/vietstar-one/actions/runs/49014610329) | `0f74ba0` | warm | 4.7 min | 10.1 |
| [49015167062](https://github.com/KietPham-VN/vietstar-one/actions/runs/49015167062) | `902ec34` | warm, 2 Playwright workers (experiment) | 5.4 min | 11.1 |
| [49015815555](https://github.com/KietPham-VN/vietstar-one/actions/runs/49015815555) | `c87014e` | warm | 4.8 min | 10.8 |

Before and after, warm cache (after = mean of 49014610329 and 49015815555):

| Job | Before | After | Saved | Change | Cache |
|---|---|---|---|---|---|
| rust | 10.2 min | 3.5 min | 6.7 min | −66 % | target restored (exact key), 0 dependencies rebuilt |
| web-e2e | 6.5 min | 4.7 min | 1.8 min | −28 % | target restored, build 39–45 s instead of 105–152 s |
| infrastructure | 1.4 min | 1.4 min | 0 | 0 % | unchanged (+2 validation steps, 16 s) |
| contracts-and-web | 0.6 min | 0.6 min | 0 | 0 % | unchanged |
| supply-chain | 0.4 min | 0.3 min | 0.1 min | | unchanged |
| **Workflow wall clock** | **10.3 min** | **4.75 min** | **5.5 min** | **−54 %** | |
| **Runner minutes** | **19.5** | **10.45** | **9.0** | **−46 %** | |

Cold cache (first run on new keys): 7.4 min wall clock, 17.1 runner minutes,
which is still 28 % faster than the old warm runs because the rust job now
compiles each mode once (clippy 135 s, tests 196 s) instead of seven times.

Inside the rust job (warm): restore 36–41 s, clippy 13 s, default-feature
check 8 s, unit and PostgreSQL tests 68–97 s (almost all execution), gRPC
smoke 10 s. The compile share fell from about 435 s to about 40 s.

**Release image.** With the Rust stage isolated from the web app and the
dependencies cooked in their own layer:

| Release run | Change type | Image build |
|---|---|---|
| [49009609960](https://github.com/KietPham-VN/vietstar-one/actions/runs/49009609960) (before) | Rust and docs | 405 s |
| [49014527197](https://github.com/KietPham-VN/vietstar-one/actions/runs/49014527197) | Dockerfile changed (all layers new) | 383 s |
| [49015731071](https://github.com/KietPham-VN/vietstar-one/actions/runs/49015731071) | frontend test config only | 32 s (Rust stage reused; before the change it recompiled the binaries) |
| [49015092896](https://github.com/KietPham-VN/vietstar-one/actions/runs/49015092896) | docs only | 519 s: it started while 49014527197 was still writing the new layers, so it found no cache. Releases of different commits may overlap; this is the cost of that overlap, not of the Dockerfile |

For a Rust source change the cooked dependency layer is reused (measured
locally: dependency cook 65 s skipped, only the 12 workspace crates compiled).
Not yet observed on CI because no Rust source changed after the switch.

The primary bottleneck was cache misses hidden behind successful cache
restores (root cause 1); repeated feature resolution (root cause 2) was the
second. Both are fixed without removing any check.

### Unsuccessful experiment

**Two Playwright workers** (run 49015167062): 25 passed, no retries, but the
suite took 185 s against 171–173 s with one worker. Playwright parallelizes
by file, and the two `design-system` administration tests (21.6 s each) and
the catalog publishing flow (24.3 s) dominate; a second browser competed with
the server, Vite and PostgreSQL for the 4 vCPUs. Reverted (`c87014e`); the
suite stays at one worker.

## 4. Verification kept intact

Every check that ran before still runs and is required: rustfmt; Clippy with
`-D warnings` (now on all targets with all features, which is stricter than
before); a default-feature check; all unit tests; the foundation, identity,
catalog and transport PostgreSQL suites; the gRPC-Web, reflection, health
and gRPCui smoke test; Buf lint, build and generated-code drift; frontend
type checks, lint, Vitest, production build and bundle budget; cargo-deny;
Terraform format, validation, provisioning, smoke, backup and restore
verification, drift and lifecycle checks; the full Playwright suite with axe
in both themes. No `continue-on-error`, no added retries (`retries: 1` on CI
is unchanged), no path filters. Caches hold only compiler output, the Cargo
registry and tool binaries; Terraform state, credentials and test passwords
are never cached or uploaded.

## 5. Remaining opportunities

| Item | Measured cost | Note |
|---|---|---|
| Browser suite | 171–173 s | Dominated by axe and screenshots of every administration screen in two themes; shortening it would reduce coverage. |
| `target/` restore | 16–41 s per Rust job | Could shrink with `debug = 0` in CI, at the cost of line numbers in CI backtraces. |
| Grype vulnerability database download | 62–80 s per release | The action can cache the database; left as is so every scan uses a fresh database. |
| Release thin-LTO link of the workspace crates | ~70 s locally | Inherent to the release profile. |
| `rustup toolchain install` | 9–12 s in each of three jobs | Cheaper than caching `~/.rustup` (~600 MB). |
| Overlapping releases of consecutive commits | see 49015092896 | Could be serialized with a single release concurrency group, at the cost of a queue. |
