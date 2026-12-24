# Technology stack

The application runs on .NET, Angular and Keycloak (ADR 0007 to 0010); the Rust backend and the React
frontend were removed from the tree and remain in history at `213da57`. DEMO runs this stack since the
owner-approved [cutover](../deployment/cutover.md) of 2026-12-15.

Verified against the official release pages and package registries on **2026-12-13**. Versions are pinned
exactly (`Directory.Packages.props`, `global.json`, `mise.toml`, `package.json` catalog, image digests in
`infra/config/images.json`); CI never resolves "latest". Re-verify before changing any pin.

## Backend (.NET)

| Component | Version | License | Support / notes | Source |
|---|---|---|---|---|
| .NET SDK | 11.0.101 | MIT | .NET 11 is STS, supported to 2028-11-14 | https://dotnet.microsoft.com/en-us/download/dotnet/11.0 |
| ASP.NET Core runtime | 11.0.1 (`net11.0`), C# 15 | MIT | released 2026-12-08 | https://dotnet.microsoft.com/en-us/platform/support/policy |
| EF Core (+ Relational, Design, dotnet-ef) | 11.0.1 | MIT | | https://www.nuget.org/packages/Microsoft.EntityFrameworkCore |
| Npgsql / Npgsql.EntityFrameworkCore.PostgreSQL | 11.0.0 / 11.0.0 | PostgreSQL | provider requires EF Core 11.x | https://www.nuget.org/packages/Npgsql.EntityFrameworkCore.PostgreSQL |
| Grpc.AspNetCore, .Web, .Server.Reflection, .HealthChecks, Grpc.Net.Client(.Web) | 2.85.0 | Apache-2.0 | | https://www.nuget.org/packages/Grpc.AspNetCore |
| Grpc.Tools | 2.86.0 | Apache-2.0 | build-time code generation only | https://www.nuget.org/packages/Grpc.Tools |
| Google.Protobuf | 3.37.0 | BSD-3-Clause | 3.38.0-rc1 not adopted | https://www.nuget.org/packages/Google.Protobuf |
| Mediator.Abstractions / Mediator.SourceGenerator | 3.0.2 | MIT | targets netstandard2.0/net8.0; verified on net11.0 by spike; 3.1.0-rc.1 not adopted | https://github.com/martinothamar/Mediator |
| FluentValidation (+ DependencyInjectionExtensions) | 12.2.0 | Apache-2.0 | | https://www.nuget.org/packages/FluentValidation |
| Microsoft.AspNetCore.Authentication.OpenIdConnect | 11.0.1 | MIT | | https://www.nuget.org/packages/Microsoft.AspNetCore.Authentication.OpenIdConnect |
| Microsoft.AspNetCore.DataProtection.EntityFrameworkCore | 11.0.1 | MIT | Data Protection key ring in PostgreSQL | https://www.nuget.org/packages/Microsoft.AspNetCore.DataProtection.EntityFrameworkCore |
| AWSSDK.S3 | 4.1.4.3 | Apache-2.0 | Garage, path-style | https://www.nuget.org/packages/AWSSDK.S3 |
| Magick.NET-Q8-AnyCPU | 15.1.2 | Apache-2.0 | image decoding and JPEG renditions | https://www.nuget.org/packages/Magick.NET-Q8-AnyCPU |
| OpenTelemetry.Extensions.Hosting, OpenTelemetry.Exporter.OpenTelemetryProtocol | 1.22.0 | Apache-2.0 | no instrumentation packages: ASP.NET Core, HttpClient, the runtime and Npgsql publish their own metrics and spans; [ADR 0016](../adr/0016-monitoring-stack.md) | https://www.nuget.org/packages/OpenTelemetry.Extensions.Hosting |
| xunit.v3 | 4.0.4 | Apache-2.0 | Microsoft Testing Platform runner | https://www.nuget.org/packages/xunit.v3 |
| SonarAnalyzer.CSharp | 10.38.0.16364 | Sonar Source-Available License v1.0 | build-time analyzer only, never shipped; [code quality](../infrastructure/code-quality.md) | https://www.nuget.org/packages/SonarAnalyzer.CSharp |

## Identity

| Component | Version | License | Notes | Source |
|---|---|---|---|---|
| Keycloak | 26.8.2 | Apache-2.0 | optimized image (`kc.sh build`) with the theme JAR, pinned by digest | https://www.keycloak.org/downloads |
| keycloak-config-cli | latest stable release, pinned by digest at M7 | Apache-2.0 | tested matrix ends at Keycloak 26.8.1; verified against 26.8.2 before use, fallback: idempotent provisioner in `vietstar-admin` | https://github.com/adorsys/keycloak-config-cli |

## Frontend

| Component | Version | License | Notes | Source |
|---|---|---|---|---|
| Node.js | 26.15.1 | MIT | inside Angular 22's `^22.22.3 \|\| ^24.15.0 \|\| ^26.0.0` | https://angular.dev/reference/versions |
| Bun | 1.4.5 | MIT | package manager only | |
| @angular/core, common, router, forms, platform-*, cdk | 22.3.3 | MIT | | https://registry.npmjs.org/@angular/core/latest |
| @angular/cli, @angular/build, @angular/ssr | 22.3.1 | MIT | CLI owns the Vite dev server and esbuild build | |
| TypeScript | 6.0.x | Apache-2.0 | **exception:** npm `latest` is 7.0.2, outside Angular 22's `>=6.0 <6.1` | https://angular.dev/reference/versions |
| angular-eslint | 22.8.0 | MIT | flat config, template and accessibility rules | https://github.com/angular-eslint/angular-eslint |
| eslint-plugin-sonarjs | 4.2.3 | LGPL-3.0-only | lint only, never bundled; [code quality](../infrastructure/code-quality.md) | https://www.npmjs.com/package/eslint-plugin-sonarjs |
| ng-zorro-antd | 22.2.1 | MIT | Angular ^22, zoneless, SSR, `vi_VN` locale | https://ng.ant.design/docs/introduce/en |
| @lucide/angular | 1.91.0 | ISC | **exception:** `lucide-angular` is deprecated and stops at Angular 21 | https://registry.npmjs.org/@lucide/angular/latest |
| Tailwind CSS | 4.3.5 | MIT | | |
| @connectrpc/connect, connect-web, connect-node | 2.4.1 | Apache-2.0 | `createGrpcWebTransport` | https://connectrpc.com/docs/ |
| @bufbuild/protobuf / protoc-gen-es | 2.17.0 | Apache-2.0 AND BSD-3-Clause | generated clients stay in `packages/api-client` | |
| keycloakify / @keycloakify/angular | 11.16.4 / 22.1.2 | MIT | peer Angular ^22.3.0; fallback: official FreeMarker theme | https://github.com/keycloakify/keycloakify-angular |
| Formatter | Oxfmt (`oxfmt`, root `.oxfmtrc.json`; also the Keycloak theme) | MIT | `bun run fmt:check`; lint is ESLint with angular-eslint | https://oxc.rs/docs/guide/usage/formatter/language-support |

## Infrastructure

| Component | Version | Notes |
|---|---|---|
| PostgreSQL | 18.7 (from 17.12 on 2026-12-15, `docs/deployment/postgres-upgrade.md`) | **exception:** 19.0 not adopted; Keycloak supports 14 to 18 (https://www.keycloak.org/server/db) |
| Terraform / kreuzwerker/docker | 1.17.3 / 4.7.0 | unchanged |
| Caddy, Garage, Mailpit | unchanged pins in `infra/config/images.json` | |
| Backend image | `mcr.microsoft.com/dotnet/sdk:11.0.101` build, `mcr.microsoft.com/dotnet/aspnet:11.0.1-azurelinux3.0-distroless` runtime, by digest | `docker/backend.Dockerfile`; the Ubuntu resolute chiseled image carried a fixable high glibc CVE; ImageMagick kept for the target platform only (290 MB) |
| Web image | `node:26.15.1-trixie-slim` build, `gcr.io/distroless/nodejs26-debian13:nonroot` runtime, by digest | `docker/web.Dockerfile`; server bundle without `node_modules` |
| Security scanning in CI | CodeQL (github/codeql-action 4.39.7), OSV-Scanner 2.8.0 (Apache-2.0), zizmor 1.33.1 (MIT) | CI and local checks only, nothing shipped; [code quality and security scanning](../infrastructure/code-quality.md). Snyk not adopted: its dependency scan repeats NuGet audit, OSV-Scanner and Grype, and it needs an external account and token |
| Monitoring: Grafana, Loki, Tempo, Alloy, Prometheus, Alertmanager, socket-proxy | pins in `infra/config/images.json` | Grafana, Loki and Tempo AGPL-3.0, run unmodified and never shipped; the others Apache-2.0 or MIT; [monitoring](../infrastructure/monitoring.md) |
| Keycloak image | Keycloak 26.8.2 with the theme JAR built on Node 26.15.1 plus Temurin 21 and Maven 3.9.16 copied from `maven:3.9.16-eclipse-temurin-21`, by digest | `docker/keycloak.Dockerfile`; `--config-file` credentials, local cache |

## Rejected

| Candidate | Reason |
|---|---|
| SixLabors.ImageSharp | Six Labors Split License requires a commercial license above the revenue threshold |
| MediatR (current releases) | commercial license; Mediator (MIT) covers the requirement |
| PrimeNG 22 | commercial licensing requirements |
| Angular Material, Taiga UI, Spartan UI | competing component libraries (NG-ZORRO is the single library) |
| Konscious.Security.Cryptography.Argon2 | unmaintained since 2024; Keycloak owns password hashing |
| TngTech.ArchUnitNET 0.13.5 | its call filters do not see members of external types (a sanity test calling `DbTransaction.CommitAsync` was not detected); replaced by a small IL scanner in `tests/Vietstar.Architecture.Tests` |
| ASP.NET Core Identity, custom JWT issuer | Keycloak is the identity provider |
| Dapper, AutoMapper, MassTransit, Razor, Blazor, React | excluded by the owner brief |
