# Code quality analyzers and security scanning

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

## When a rule fires

1. Fix the code without changing behaviour. A method above the complexity threshold is split into named steps. The usual moves are a row reader, a validation step or a retry loop.
2. A deliberately empty block says why in a comment.
3. When a finding is a false positive, suppress that one place with a reason:
   - C#: `#pragma warning disable Sxxxx // reason` and `restore`, or `[SuppressMessage(..., Justification = "...")]`;
   - TypeScript: `// eslint-disable-next-line sonarjs/<rule> -- reason`.
   - CodeQL: dismiss a false positive in code scanning with a reason, or exclude its query in `.github/codeql/codeql-config.yml` with a reason;
   - zizmor: `# zizmor: ignore[<audit>]` on that line, with the reason in a comment above;
   - OSV-Scanner: upgrade the package; an advisory that does not apply goes in an `osv-scanner.toml` `[[IgnoredVulns]]` entry with a reason and an `ignoreUntil` date.
   Never suppress a rule for a whole project to make a change pass. Turning a rule off belongs in `.editorconfig` or `eslint.config.js` with its reason, in a reviewed change.
