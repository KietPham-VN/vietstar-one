import { defineConfig } from 'vite-plus'

// Workspace-wide Oxfmt settings for `vp fmt` and `vp check`. They match the
// style the frontend was written in, so adopting the formatter did not
// rewrite it. Lint settings live in each package's vite.config.ts.
export default defineConfig({
  fmt: {
    singleQuote: true,
    semi: false,
    printWidth: 140,
    sortPackageJson: false,
    // The formatter covers the frontend workspace only: generated Protobuf
    // clients are Buf's output, and Rust, infrastructure, docs and tooling
    // keep their own conventions.
    ignorePatterns: [
      'packages/api-client/src/gen/**',
      // The server consumes the HTML entry as its render-blocking document template.
      'apps/web/index.html',
      // The Keycloak theme is an Angular project formatted with its own Prettier config.
      'apps/keycloak-theme/**',
      'apps/admin/**',
      'apps/server/**',
      'apps/worker/**',
      'contracts/**',
      'crates/**',
      // The .NET solution follows .editorconfig and dotnet format; NuGet owns its lock files.
      'src/**',
      'artifacts/**',
      'docker/**',
      'deploy/**',
      'docs/**',
      'infra/**',
      'migrations/**',
      'scripts/**',
      'tests/**',
      '.claude/**',
      '.codex/**',
      '.github/**',
      '*.md',
      '*.toml',
      '*.yaml',
      '*.yml',
    ],
  },
})
