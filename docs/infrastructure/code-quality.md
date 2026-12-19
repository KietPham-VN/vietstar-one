# Code quality analyzers, SonarQube Cloud and security scanning

The editor and the build report the same findings. SonarQube for IDE shows SonarQube's rules in the editor. The same rules run in every build and every lint, so a finding the editor shows fails CI too: nobody, person or agent, can let one pass unnoticed. A rule that is only in the editor is invisible to the build, CI and agents, so a rule worth keeping belongs in the build configuration.

## .NET

- `SonarAnalyzer.CSharp` is a `GlobalPackageReference` in `Directory.Packages.props`. It runs in every project and is not shipped: analyzers are build-time only.
- `TreatWarningsAsErrors` makes its default rules (the Sonar way profile) build errors, like the .NET analyzers (`AnalysisLevel` `latest-recommended`).
- `.editorconfig` adds rules that are off by default:
  - cognitive complexity, `S3776`, threshold 15;
  - unused private members, locals and parameters: `S1144`, `S1481`, `S1172`, and the IDE equivalents `IDE0051`, `IDE0052`, `IDE0060`;
  - unnecessary assignments, `IDE0059`.
- Turned off for the whole solution, with the reason in `.editorconfig`:
  - `S3265`: Npgsql composes array types as `NpgsqlDbType.Array | element`.
  - `S1075`: URL paths always use `/`.

## TypeScript

- `eslint-plugin-sonarjs` adds SonarJS's recommended rules to the ESLint configuration of `apps/web` and `apps/keycloak-theme`. They cover application code, tests, end-to-end specs and scripts.
- Lint runs with `--max-warnings=0`.
- `typecheck` compiles into the git-ignored `out-tsc` folder instead of `--noEmit`. TypeScript reports some configuration errors only when it emits; one example is TS5011, a missing `rootDir` next to `outDir`.

## Security scanning

Three scanners cover what the analyzers above do not. Each runs locally and in CI, and each fails the build on a finding:

| Scanner | What it finds | Where it runs | Fails on |
|---|---|---|---|
| CodeQL | Data-flow vulnerabilities: user input reaching SQL, file paths, redirects, HTML or commands, in C#, JavaScript and TypeScript, and in the GitHub Actions workflows | CI job `codeql` (`.github/workflows/codeql.yml`, configuration `.github/codeql/codeql-config.yml`) as the gate; the repository's CodeQL default setup fills code scanning and the pull request annotations | security severity 7.0 or more (high, critical), `scripts/ci/codeql-gate.ts` |
| OSV-Scanner | Known vulnerabilities in every lock file: `bun.lock`, the theme's `bun.lock` and the NuGet `packages.lock.json` files. Grype covers what is inside the images | `task verify:deps`, CI job `supply-chain`, also weekly | any known vulnerability |
| zizmor | Workflow weaknesses: script injection through `${{ }}`, broad token permissions, credentials persisted by checkout, unpinned or known-vulnerable actions, dangerous triggers | `task test:ci`, CI job `workflows` (configuration `.github/zizmor.yml`) | any finding |

What leaves the machine:
- OSV-Scanner sends package names and versions to osv.dev, never source code.
- zizmor's online audits query the GitHub API about the actions the workflows use.
- CodeQL runs on GitHub's runners. The CI job uploads nothing: GitHub refuses a second configuration's results while the default setup is enabled, so the default setup owns code scanning and the job only gates CI status.

Choices:
- Snyk is not used. Its dependency scan repeats NuGet audit, OSV-Scanner, Grype and Dependabot, and it needs an external account and token.
- Local reusable workflows keep the `./.github/workflows/...` form: actionlint rejects the `$/` form zizmor's `self-repository` audit suggests, so that audit is off.
- The release workflow's `workflow_run` trigger is reviewed and annotated in place: it accepts only a successful push run on main and builds that commit, never pull-request code.

## SonarQube Cloud

The `sonar` CI job (`.github/workflows/sonar.yml`) analyses the repository in SonarQube Cloud and enforces the coverage of new code.

- **Scanner.** The SonarScanner for .NET, pinned as a local tool in `.config/dotnet-tools.json`, because the generic scanner cannot analyse C#. It builds `Vietstar.slnx` between `begin` and `end`. For that build only, it replaces the `SonarAnalyzer.CSharp` package with the server's analyzer and turns warnings as errors off; the `dotnet` job still builds with them. It analyses the TypeScript, workflows, Dockerfiles and Terraform beside the C#. Generated code (`packages/api-client/src/gen`, EF Core designer files and model snapshot) is excluded. EF Core migrations (`src/Vietstar.Migrations/Migrations`) are left out of duplicate detection only (owner decision, 19/12/2026): EF Core scaffolds their table definitions alike, so they repeat one another by construction; they are still analysed for issues and their coverage counts. The legacy SQL migrations (`src/Vietstar.Migrations/Legacy`) are left out of duplicate detection too: they are embedded byte for byte and never edited, so a duplicate there cannot be removed. So is the Keycloak theme's message dictionary (`apps/keycloak-theme/src/login/i18n`): duplicate detection ignores the strings, so its key and text lines all look alike, as the architecture fitness check's duplicate report already treats dictionaries.
- **Coverage.** The job downloads the Cobertura reports of the `dotnet` and `web` jobs that ran and converts them with ReportGenerator into SonarQube's generic coverage format. It measures what those jobs measure ([Code coverage](ci-pipeline.md#code-coverage)): the C# under `src/` and `apps/web/src` without specs and test support. Everything else (tests, the Keycloak theme, end-to-end specs, scripts, packages, infrastructure) is excluded from coverage, so a change to it never counts as uncovered.
- **Gate.** The job waits for the quality gate (`sonar.qualitygate.wait`). The free plan offers only the built-in Sonar way gate: on new code, A ratings, no more than 3 % duplication, every security hotspot reviewed and at least 80 % coverage. `scripts/ci/sonar-gate.ts` then holds a pull request's new code to a stricter bar and fails it unless it has:
  - at least **90 %** coverage (a pull request with no new line to cover passes);
  - **0 %** duplicated lines;
  - **no** security hotspot still to review: review each one in SonarQube Cloud (Safe, with a reason, or Fixed);
  - **no** open or confirmed issue: fix it, or mark a false positive as such with a reason.

  It writes the four values to the job summary. On `main`, a manual or a scheduled run it only reports: `main`'s new code is the baseline pull requests are compared with.
- **What leaves the machine.** The analysis uploads the source code to SonarQube Cloud. The repository is public; the project is public too.
- **Token.** `SONAR_TOKEN` is a GitHub Actions repository secret, outside Doppler like every CI credential. It reaches the scanner through the `SONARQUBE_SCANNER_PARAMS` environment variable, never its arguments. Pull requests from forks cannot read it, so the job fails for them: push the branch to this repository instead.

Setting it up (the owner, once):

1. Sign in to [SonarQube Cloud](https://sonarcloud.io) with GitHub and import the `KietPham-VN` account as an organization, key `kietpham-vn`.
2. Analyze the `vietstar-one` repository; its project key is `KietPham-VN_vietstar-one`. Other keys go in `SONAR_ORGANIZATION` and `SONAR_PROJECT_KEY` in `sonar.yml`.
3. In the project's Administration → Analysis Method, turn Automatic Analysis off: CI analyses instead.
4. Create a token (My Account → Security) and store it as the repository secret `SONAR_TOKEN`.

Until then the `sonar` job fails and with it `CI status`.

## When a rule fires

1. Fix the code without changing behaviour. A method above the complexity threshold is split into named steps. The usual moves are a row reader, a validation step or a retry loop.
2. A deliberately empty block says why in a comment.
3. When a finding is a false positive, suppress that one place with a reason:
   - C#: `#pragma warning disable Sxxxx // reason` and `restore`, or `[SuppressMessage(..., Justification = "...")]`;
   - TypeScript: `// eslint-disable-next-line sonarjs/<rule> -- reason`.
   - CodeQL: dismiss a false positive in code scanning with a reason, or exclude its query in `.github/codeql/codeql-config.yml` with a reason;
   - zizmor: `# zizmor: ignore[<audit>]` on that line, with the reason in a comment above;
   - SonarQube Cloud: a finding the build does not report (secrets, workflows, shell and JavaScript scripts) takes `NOSONAR` on the flagged line followed by the reason; C# keeps `#pragma` as above. The secrets analysis ignores `NOSONAR` in PowerShell, so a generated credential set comes from `New-HexSecretSet` rather than `*_password = New-HexSecret` lines. CSS has no in-line suppression, and the legacy SQL migrations are embedded byte for byte and never edited: those are marked False positive in SonarQube Cloud with a reason. SonarQube Cloud also imports the build's suggestion-level Roslyn diagnostics (for example `CA1848`, `CA1031`, `IDE0028`) as issues, so new code resolves those too;
   - OSV-Scanner: upgrade the package; an advisory that does not apply goes in an `osv-scanner.toml` `[[IgnoredVulns]]` entry with a reason and an `ignoreUntil` date.
   Never suppress a rule for a whole project to make a change pass. Turning a rule off belongs in `.editorconfig` or `eslint.config.js` with its reason, in a reviewed change.
