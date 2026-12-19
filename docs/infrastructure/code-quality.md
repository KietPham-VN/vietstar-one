# Code quality analyzers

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

## When a rule fires

1. Fix the code without changing behaviour. A method above the complexity threshold is split into named steps. The usual moves are a row reader, a validation step or a retry loop.
2. A deliberately empty block says why in a comment.
3. When a finding is a false positive, suppress that one place with a reason:
   - C#: `#pragma warning disable Sxxxx // reason` and `restore`, or `[SuppressMessage(..., Justification = "...")]`;
   - TypeScript: `// eslint-disable-next-line sonarjs/<rule> -- reason`.
   Never suppress a rule for a whole project to make a change pass. Turning a rule off belongs in `.editorconfig` or `eslint.config.js` with its reason, in a reviewed change.
