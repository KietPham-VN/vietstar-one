# Phase 05.5: Vite+ toolchain migration

Scope: the frontend workspace (`apps/web`, `packages/ui`, `packages/api-client`)
and every place that builds, checks or tests it: `Taskfile.yml`, `Dockerfile`,
`.github/workflows/ci.yml`, `mise.toml`, `AGENTS.md` and the developer docs.
No business features, no backend or infrastructure changes, no Phase 06 work.

Sources: <https://viteplus.dev/guide/> (guide, migrate, migrate-rules,
local-cli, ci, docker, check, lint, fmt, test, run, cache, env, config pages)
and <https://github.com/voidzero-dev/vite-plus> (README, releases), read on
2026-12-13, plus the npm registry metadata of the packages named below.

## 1. Selected release

| | |
|---|---|
| Package | `vite-plus` **1.10.0** (npm `latest`, GitHub "Latest", 2026-12-09) |
| Bundled tools | Vite 8.4.2 (`@voidzero-dev/vite-plus-core@8.4.2000`), Rolldown 1.4.0, Vitest 5.1.2, Oxlint 1.97.0, Oxfmt 0.82.0, tsdown 0.23.9, tsrs 7.1.0-rc.1 |
| Node.js engines | `^22.18.0 \|\| ^24.11.0 \|\| >=26.0.0` |
| Install | project-local devDependency, exact version through a Bun catalog; no global CLI |

The repository already ran Vite 8.4.2, Vitest 5.1.2 and Oxlint 1.97.0, so the
migration changes no tool version, only how the tools are installed and invoked.
Release candidates are not adopted: `tsrs` (the type checker behind
`vp check` type checks and type-aware lint rules) is `7.1.0-rc.1`, so
`lint.options.typeAware` and `typeCheck` stay off and TypeScript 7.0.2 `tsc`
remains the type-check gate.

## 2. Baseline findings that change the brief

1. **There is no Biome in this repository.** No `biome.json`, no dependency,
   no script. Linting was already Oxlint (`apps/web/.oxlintrc.json`,
   `packages/ui/.oxlintrc.json`), and **no formatter** was configured or
   enforced. The "Biome to Oxlint/Oxfmt" work therefore becomes: move the
   existing Oxlint configuration into Vite+ without losing a rule, and add
   Oxfmt as new coverage.
2. **Unit tests always needed Node.js, which was never pinned.** jsdom 31 uses
   undici interceptors that Bun does not implement (`undiciInterceptors.decompress
   is not a function` under `bun --bun`). `vitest run` ran on whatever `node`
   was on `PATH`: the owner's global mise Node 26.15.0 locally, the runner's
   preinstalled Node in CI. Playwright likewise.
3. **Dev and production builds run on Bun.** `task dev:web` uses
   `bun run --bun dev`, CI starts `bun ./node_modules/vite/bin/vite.js`, and
   the Docker `web` stage (`oven/bun` slim, no Node) builds under Bun.
4. One unit test is timing-sensitive on a cold run: `user-detail-page.test.tsx`
   "saves the profile trimmed and lowercased with the expected version" failed
   once in seven baseline runs (`findByLabelText` default 1 s timeout). It is
   pre-existing and tracked below.
5. While this phase ran, `main` gained the Vietnamese-only change (`3198cfa`,
   i18next removed, 115 files) and a new `AGENTS.md` rule: feature branch and
   pull request, never a direct push to `main`. The migration was replayed on
   `3198cfa` (official `vp migrate` again, same manual review) and is
   integrated through a pull request instead of the direct-to-main push the
   brief assumed. Bundle numbers below are for `3198cfa`.
6. `@tanstack/router-plugin` is a devDependency but not used (routes are
   code-based in `src/router.tsx`). Left as is: out of scope.

## 3. Compatibility checks (worktree experiment before any commit)

| Check | Result |
|---|---|
| `vp migrate --no-interactive --no-hooks --no-agent --no-editor` from the workspace root (flags verified with `vp migrate --help` 1.10.0) | succeeded; detected Bun 1.4.5 and Node 26.15.0; wrote a Bun catalog, `overrides.vite`, merged both `.oxlintrc.json` files into `vite.config.ts`, rewrote `vitest` imports in 28 files to `vite-plus/test`, wrapped the plugins in `lazyPlugins` |
| Oxlint rules before vs after (`oxlint --print-config` vs `vp lint --print-config`) | web 131 → 132, ui 130 → 131: every rule identical in severity and options; one added (`vite-plus/prefer-vite-plus-imports`) |
| `vp build` under Bun with no Node on `PATH` | works; chunk names and hashes identical to the baseline build |
| `vp dev` under Bun with no Node on `PATH` | works (index, modules and `/@vite/client` served); single process |
| `vp lint`, `vp fmt` under Bun | work |
| `vp test` under Bun | fails exactly like `vitest` did (jsdom/undici); under Node 26.15.0 104/104 pass |
| Generated config defaults | Oxfmt defaults (double quotes, semicolons, width 100, `sortPackageJson`) would rewrite 147 files; matched to the existing style instead (section 5) |
| `typeAware`/`typeCheck` (migration default) | tsrs RC type-checks files no tsconfig includes (`scripts/rpc-smoke.ts`: "Cannot find name 'process'") and adds new warnings; turned off |

## 4. Toolchain before and after

| Concern | Before | After |
|---|---|---|
| Dev server | `vite` (Bun runtime) | `vp dev` (Bun runtime) |
| Production build | `tsc -b && vite build` | `tsc -b && vp build` (Rolldown via Vite+) |
| Unit tests | `vitest run` (implicit Node) | `vp test run` (Node 26.15.0 pinned in `mise.toml`) |
| Lint | `oxlint` + `.oxlintrc.json` per package | `vp lint`, config in each package's `vite.config.ts` |
| Format | none | Oxfmt via `vp fmt`, config in the root `vite.config.ts`, frontend files only |
| Integrated check | none | `vp check` (format + lint) per package |
| Type check | `tsc -b` (web), `tsc --noEmit` (ui) | unchanged |
| Package manager | Bun 1.4.5, `bun.lock` | unchanged; Vite+ uses Bun from `PATH` |
| Orchestration | Go Task | unchanged; `vp run` evaluated, not adopted (section 7) |
| E2E | Playwright 1.66 | unchanged |
| Runtimes | mise: Bun (Node unpinned) | mise: Bun and Node 26.15.0 |

## 5. Formatting decisions

Oxfmt is new coverage, so it must not turn into a repository-wide rewrite.

- Options chosen to match the code as written: `singleQuote: true`,
  `semi: false`, `printWidth: 140`, `sortPackageJson: false`. Measured diff on
  the frontend sources: width 100 → 147 files (+3162/−704), 120 → 98 files,
  130 → 75, **140 → 64 files (+530/−277)**, 150 → 67, 160 → 68 (measured on
  `7a6a1b3`; on `3198cfa` the formatting commit is 61 files, +528/−257).
- Scope: `apps/web`, `packages/*` and the root `vite.config.ts`. Excluded by
  `fmt.ignorePatterns`: generated Protobuf clients (`packages/api-client/src/gen`),
  the Rust, infrastructure, docs and tooling trees, and Markdown, YAML and TOML
  everywhere (Oxfmt would otherwise reformat 112 files including workflows,
  Taskfiles and `Cargo.toml`).
- The resulting mechanical formatting is one separate `style(web)` commit.

## 6. Dependency changes

- Added: `vite-plus` (catalog `1.10.0`) in the root, `apps/web` and
  `packages/ui`; `vite` aliased to `npm:@voidzero-dev/vite-plus-core@8.4.2000`
  through the catalog and `overrides` so `@vitejs/plugin-react` and
  `@tailwindcss/vite` resolve the same Vite.
- Removed: `oxlint` (web, ui) and `vitest` (web); both come from `vite-plus`
  at the same versions. One Vitest instance remains, shared by
  `vite-plus/test` and `@testing-library/jest-dom/vitest`.
- Retained: TypeScript `~7.0.2`, `@vitejs/plugin-react`, `@tailwindcss/vite`,
  `jsdom`, Testing Library, Playwright, `@axe-core/playwright`.

## 7. Decisions on official integrations

- **`voidzero-dev/setup-vp`: not adopted.** It installs the global CLI and
  manages Node and the package manager itself, which conflicts with mise as the
  single source of pinned runtimes, and CI already caches mise tools. CI calls
  the project-local `vp` after `bun install --frozen-lockfile`.
- **`ghcr.io/voidzero-dev/vite-plus` builder image: not adopted.** The
  `oven/bun` slim builder already builds with Bun; the official image adds Node,
  `sudo` and a different install path for no measured gain. The runtime image
  stays distroless with no JavaScript runtime.
- **`vp run` task caching: not adopted.** Format, lint and build take seconds;
  unit tests are the only slow frontend task and CI has no task cache (the
  GitHub Actions cache for `vp run` is experimental). Go Task keeps
  orchestrating; nothing that touches databases, secrets or infrastructure is
  cached.
- **Git hooks, agent and editor files: not written** (`--no-hooks --no-agent
  --no-editor`); Graphify hooks and `AGENTS.md` stay owner-managed.

## 8. Commit plan (on a feature branch, merged by pull request)

1. `build(web): adopt vite-plus 1.10.0` — dependencies, catalog, overrides,
   lockfile, Vite+ config (lint moved from `.oxlintrc.json`, `fmt`, `test`),
   `vitest` imports to `vite-plus/test`, scripts, Node pin. No formatting.
2. `style(web): format the frontend with Oxfmt` — mechanical only.
3. `ci: build, check and test the frontend with Vite+` — Taskfile, CI, Dockerfile.
4. `docs: …` — AGENTS.md, README files, developer docs, this plan's results.

## 9. Verification

Local Windows (PowerShell, mise, Bun, ReFS Dev Drive) and Linux (Docker,
`oven/bun` builder): frozen-lockfile install, `vp fmt --check`, `vp lint`,
`vp check`, `tsc`, all unit tests with retries off, `vp build`,
`check:bundle`, Playwright with axe in both themes, Rust workspace, PostgreSQL
integration and security suites, Buf, architecture fitness, Terraform,
`cargo deny`, the production image, then CI, GHCR publication and the DEMO
deployment with its smoke checks.

## 10. Baseline measurements (before)

Windows 11, 16 threads, ReFS Dev Drive, warm Bun cache:

| Step | Time |
|---|---|
| `bun install --frozen-lockfile` (fresh `node_modules`) | 1.18 s |
| ui typecheck / ui lint / web lint | 0.44 s / 0.18 s / 0.19 s |
| web unit tests (104) | 6.6–6.8 s |
| `build:web` (`tsc -b` 1.2–1.3 s + `vite build` 0.6–1.1 s) | 1.84–1.94 s |

Linux build (Docker, `oven/bun:1.4.5-slim`, 16 CPUs, three runs; peak = cgroup
`memory.peak` of a container that only builds): `bun run --filter @vietstar/web build`
1.77–2.13 s, peak memory 630–643 MiB; fresh `bun install` 4.0–4.7 s.

Production output (`apps/web/dist`) on `3198cfa`: 129 files, 84 JavaScript
chunks, 949,240 B JavaScript (315,566 B gzip), 65,975 B CSS (18,939 B gzip),
1,493,043 B total; initial JavaScript 535,882 B / **167,671 B gzip** against
the 212,000 B budget. (On `7a6a1b3`, before the Vietnamese-only change:
130 files, 342,289 B JavaScript gzip, initial 193,959 B gzip.)

CI (warm caches, the last four green pushes to `main`: 49098502271,
49096983345, 49096244867, 49092166089): wall clock 282–289 s, runner time
12.4–13.1 min; `contracts-and-web` 55–61 s, of which unit tests 28–39 s and
`build:web` 3–5 s; critical path `web-e2e` 282–288 s. Release image job 125 s
(warm build 13 s, scan 64 s). Image size about 86.4 MB.

## 11. Results

### Local verification (before the push)

| Gate | Windows (dev drive) | Linux (Docker) |
|---|---|---|
| `bun install --frozen-lockfile` (lockfile unchanged) | pass | pass |
| `vp fmt --check`, `vp check` web and ui | pass (165 + 24 files formatted, 159 + 21 linted, 0 warnings) | pass |
| `tsc` web and ui | pass | pass |
| Unit tests, retries off | 104/104; 6/6 cold-cache runs after the `asyncUtilTimeout` change | 104/104 (Node 26.15.0) |
| `vp build` + `check:bundle` | pass, 167,671 B gzip / 212,000 B | pass (Bun runtime, no Node) |
| `vp dev` | proxy to Axum and Tonic-Web (`rpc-smoke` passed), website documents with server metadata and 404 status, HMR for app and `@vietstar/ui` modules | Bun process serves `/` and `/@vite/client`, stops on SIGTERM |
| Production image | — | builds; 85.3 MB; user 65532; no Node, Bun, Vite+ or `node_modules`; boots against a disposable PostgreSQL; 200/404 statuses, CSP, immutable asset caching, sitemap and robots as before |
| `task verify:rust`, `verify:deps`, `verify:contracts`, `verify:infra`, `check:architecture` | pass (92 Rust tests; fitness 0 problems) | — |

Equivalence evidence:

- **Lint:** `oxlint --print-config` before and `vp lint --print-config` after
  list the same 131 (web) and 130 (ui) rules with identical severities and
  options, the same plugins, categories, settings, env, globals and ignores;
  one rule added (`vite-plus/prefer-vite-plus-imports`).
- **Build output:** the Windows `dist` is byte-identical to the one before the
  migration (on `3198cfa`: 129 files, digest `6bb57c410fbce14c`; on `7a6a1b3`:
  `47ba662deb5218e2`), and so is the Linux build in the release builder
  (`0d28d43d6d945834` before and after on `3198cfa`; `9f8015488d3f049e` on
  `7a6a1b3`). The theme
  bootstrap's CSP hash is unchanged
  (`sha256-iQncZzaSxAy/AfMrCM1C5rGrUxZ4xpwT6yK8tDe2J58=`).
- **Formatting:** the `style(web)` commit changes 61 files (+528/−257) and
  nothing else; type checks, lint, tests and the byte-identical build confirm it.

Final rebase on `b73d9c6` (two more frontend fixes from `main`, six more unit
tests): `task verify:web` passes with **110/110** tests, initial JavaScript
168,022 B gzip, and a `dist` byte-identical to `b73d9c6` built with the old
toolchain (128 files, digest `9213bb535951e5c9`). The two new test files
import from `vite-plus/test` like the others.

### Performance, before → after (no speed-up claimed)

| Step | Before | After |
|---|---|---|
| Windows fresh install (warm cache) | 1.18 s (269 packages) | 2.01 s (295 packages: vite-plus adds Oxfmt, tsrs, Vitest browser packages) |
| Windows lint, per package | 0.17–0.19 s (`oxlint`) | 0.50–0.68 s (`vp lint`, CLI start and its JS plugin) |
| Windows format + lint, per package | — (no formatter) | 0.74–0.90 s (`vp check`) |
| Windows unit tests | 6.6–6.8 s | 7.4 s (warm) |
| Windows `build:web` | 1.84–1.94 s | 1.89–2.15 s |
| Linux build, alternating 5 runs each, median (`7a6a1b3`) | 1.98 s, 647 MiB peak | 2.07 s, 664 MiB peak |
| Linux build, alternating 5 runs each, median (`3198cfa`, noisier host) | 3.08 s, 550 MiB peak | 2.99 s, 556 MiB peak |
| Linux fresh install | 4.0–4.7 s | 5.0–5.4 s |
| Bundle (`3198cfa`) | 84 chunks, 315,566 B JS gzip, 18,939 B CSS gzip, 167,671 B initial gzip | identical (byte for byte) |
| Image | 85.3–86.4 MB | 85.3 MB |

Vite+ brings no measurable speed gain here because the project was already on
Vite 8 (Rolldown), Oxlint and Vitest 5; `vp` adds a few hundred milliseconds of
start-up per command. The gains are one pinned toolchain version, a formatter,
an integrated `vp check`, and a pinned Node for the test runner.

### CI, release and DEMO deployment (2026-12-13)

- Pull request #7 CI ([run 49105793886](https://github.com/KietPham-VN/vietstar-one/actions/runs/49105793886)):
  every job green; 110/110 unit tests, 34/34 Playwright flows with the dev
  server started as Vite+ 1.10.0, 156 Rust tests including the PostgreSQL
  suites. Merged as `d4c1251`.
- CI on `main` for `d4c1251` ([run 49106411832](https://github.com/KietPham-VN/vietstar-one/actions/runs/49106411832)):
  green. Against the push run for `b73d9c6`
  ([run 49105566178](https://github.com/KietPham-VN/vietstar-one/actions/runs/49105566178)):

  | | Before (`b73d9c6`) | After (`d4c1251`) |
  |---|---|---|
  | Wall time (critical path `web-e2e`) | 291 s | 312 s |
  | Runner minutes | 13.1 | 14.6 |
  | `contracts-and-web` | 67 s | 58 s |
  | Frontend format and lint | under 1 s (`oxlint`) | 2 s (`vp check` with Oxfmt) |
  | Unit tests | 46 s | 25 s |
  | `build:web` | 4 s | 3 s |
  | `mise-action` per job | 4–5 s | 12–15 s (first run with Node in the tool cache) |
  | Browser suite | 177 s | 177 s |

  The extra wall time and runner minutes come from the one-time mise cache
  rebuild and from the Rust steps (cache restore 68 → 81 s, PostgreSQL tests
  63 → 102 s), which this change does not touch; single-run CI times vary by
  that much.
- Release image ([run 49106887853](https://github.com/KietPham-VN/vietstar-one/actions/runs/49106887853)):
  `ghcr.io/kietpham-vn/vietstar-one@sha256:45762a428dfd0a69c32c24b2bdbff6ae673531e42679313cf498c460dabb322d`
  (tag `sha-d4c12510fd9b919a5fbb1347118b03dd8ff56d63`), 85.3 MB, UID 65532,
  Grype scan passed. Build and publish job 211 s (image build 74 s, scan 81 s).
- DEMO `default`: sealed pre-deployment backup
  `20261213T115650Z-manual.tar.age` (644 KiB) checked with `demo:restore-verify`;
  `demo:migrate-status` for the new image showed 11 applied, nothing pending or
  unknown; `task demo:deploy` with the digest took 21 s and its smoke test
  passed 30/30. Afterwards: `demo:plan` reports no changes, Tailscale Serve maps
  the tailnet URL to the loopback origin with Funnel disabled
  (`demo:tailscale:doctor` all ok), the persistent volumes are the same, users,
  roles, permissions, migrations and the stored credential hashes are unchanged,
  and the CSP script hash served through Tailscale is the same as before the
  migration. The DEV containers kept their start times and images.

### Findings outside this phase

- The production CSS inlines four small font subsets as `data:` URIs (Vite's
  4 KiB `assetsInlineLimit`); the CSP's `font-src 'self'` blocks them. Present
  in the build before the migration as well; not changed here.
- On Windows `bun run --bun dev` reaches the dev server through the `.exe` bin
  shim, which runs Node (the same before, with `vite`); on Linux
  `bun --bun ./node_modules/.bin/vp dev` runs on Bun.
