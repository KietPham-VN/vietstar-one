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

See section 4 (filled in from the runs after the change).
