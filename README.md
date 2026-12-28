# Vietstar One

[![CI](https://img.shields.io/github/actions/workflow/status/KietPham-VN/vietstar-one/ci.yml?branch=main&label=CI)](https://github.com/KietPham-VN/vietstar-one/actions/workflows/ci.yml?query=branch%3Amain)
[![Release](https://img.shields.io/github/actions/workflow/status/KietPham-VN/vietstar-one/release.yml?branch=main&label=Release)](https://github.com/KietPham-VN/vietstar-one/actions/workflows/release.yml)
[![E2E](https://img.shields.io/github/check-runs/KietPham-VN/vietstar-one/main?nameFilter=web-e2e%20%2F%20web-e2e&label=E2E)](https://github.com/KietPham-VN/vietstar-one/actions/workflows/ci.yml?query=branch%3Amain)
[![Security](https://img.shields.io/github/check-runs/KietPham-VN/vietstar-one/main?nameFilter=supply-chain&label=Security)](https://github.com/KietPham-VN/vietstar-one/actions/workflows/ci.yml?query=branch%3Amain)

<sub>Live from GitHub Actions on `main`: CI is the whole pipeline; Release builds, scans and publishes the images to GHCR; E2E is the browser suite (OIDC sign-in, axe WCAG 2.1 AA); Security is the NuGet vulnerability audit.</sub>

> One Platform. Every Operation.

Unified business management platform for Vietstar.

## Business Domains

- Coffee Business
- Coffee Machine Trading
- Procurement and Inventory
- Repair and Maintenance
- Sales and Delivery
- Warranty Management
- Point of Sale
- Customer Management
- Finance and Reporting

## Technology Stack

### Backend

- C# on .NET 11, ASP.NET Core
- gRPC, gRPC-Web and Protocol Buffers
- Mediator (source generated) and FluentValidation
- PostgreSQL with EF Core and Npgsql
- Keycloak 26.8 (OpenID Connect, backend-for-frontend)
- Garage S3

### Frontend

- Angular 22 and TypeScript (server-side rendering for the public website)
- NG-ZORRO and Tailwind CSS, with shared design tokens
- Connect-ES over gRPC-Web
- Keycloakify for the Keycloak sign-in theme
- Bun workspaces; Oxfmt (`oxfmt`), ESLint, Vitest and Playwright

### Architecture

- Modular Monolith
- Domain-Driven Design
- Hexagonal Architecture
- Vertical Slice Architecture
- CQRS
- Transactional Outbox
- Domain Events
- Idempotency
- Optimistic Concurrency Control
- Permission-Based Access Control

## Monorepo

- .NET solution (`Vietstar.slnx`: `src/`, `tests/`)
- Bun workspace (`apps/web`, `packages/*`)
- Buf
- mise
- Task

## Getting Started

Install [Task](https://taskfile.dev/installation/) (for example `winget install Task.Task`), clone the repository and run:

    task setup

`task setup` installs everything else and is safe to run again. On Windows it installs the missing prerequisites with winget (Git, mise, Docker Desktop); on Linux it supports native rootless Podman and Docker Engine, and on macOS it uses Docker Desktop. It then installs the mise tools (PowerShell 7 and the .NET SDK pinned in `global.json` included), the locked Bun and NuGet dependencies and Playwright's Chromium, starts the local stack and applies the migrations. `task doctor` reports what is missing without changing anything. Then:

    task dev:server
    task dev:web

The local stack runs no Keycloak, so `task dev:server` serves the public website's RPCs and nobody can sign in. Staff sign-in runs on the [candidate stack](docs/deployment/candidate.md) (`task candidate:build`, `task candidate:up`).

On Windows it starts Docker Desktop when it is installed but not running. Pass `task setup -- -SkipInfra` to skip runtime-dependent setup, or `-SkipBrowsers` to skip Chromium. On CachyOS or Arch Linux, start the Podman user socket with `systemctl --user enable --now podman.socket` before setup. On Linux and macOS setup never runs `sudo`: `task doctor` checks that socket and the `candidate.vietstar.test` hosts entry and prints the command for each ([differences between the operating systems](docs/infrastructure/local-development.md#differences-between-the-operating-systems)). Run pinned tools without changing your shell configuration, for example `mise exec -- task dev:server`. See the [runtime setup and switching guide](docs/infrastructure/container-runtime.md).

## Local Infrastructure

Terraform manages local PostgreSQL, Garage, Mailpit and Caddy. Run `task infra:up` to start the dependencies and `task infra:smoke` to verify them. Run the .NET server and the Angular development server on the host.

- [Local infrastructure setup and operations](docs/infrastructure/local-development.md)
- [ADR 0001 — Terraform owns local infrastructure](docs/adr/0001-terraform-local-infrastructure.md)

## gRPC and gRPC-Web

Run `task dev:server` and `task dev:web` in separate terminals and open
`http://localhost:4200`; the Angular development server proxies gRPC-Web and
`/api` to the server. See the [gRPC development guide](docs/infrastructure/grpc-development.md) for
contract generation, native clients, and proxy configuration.

With `task dev:server` running, start `task grpc:ui` and open
`http://127.0.0.1:18080` to discover and invoke native gRPC methods.
`task grpc:list`, `task grpc:describe`, `task grpc:health`, and
`task grpc:ping` provide the same checks from a terminal.

## Application Foundation

Run `task db:migrate` after starting the infrastructure (it runs the release
migration command, `vietstar-admin migrate`), `task outbox:status` to inspect the
queue, and `task test:integration` to verify the pipeline, migrations, outbox and
catalog against isolated PostgreSQL test databases.
See the [application development guide](docs/infrastructure/application-development.md)
and [ADR 0002](docs/adr/0002-postgresql-application-foundation.md). Persistence is EF Core first; the statements
that stay raw SQL, and why, are listed in [persistence](docs/architecture/persistence.md).

## Identity and Access Management

Keycloak owns credentials and sign-in. The ASP.NET Core server is its confidential OpenID Connect client (backend-for-frontend): browsers hold only an HttpOnly `__Host-` application session cookie, with Origin and CSRF checks, and never see a token. Permissions stay in the application: defined in code and assigned through roles and direct grants, scoped and denied by default.
Create the first administrator with `task iam:bootstrap-admin -- --username <name> --email <address>` (on the candidate stack: `task candidate:bootstrap-admin`). Run `task test:security` to verify authentication and authorization against isolated databases and a disposable Keycloak.

- [Identity administration](docs/infrastructure/identity-administration.md)
- [Monitoring, logging and alerting](docs/infrastructure/monitoring.md)
- [ADR 0003 — Identity and access management](docs/adr/0003-identity-and-access-management.md)
- [ADR 0009 — Keycloak as the identity provider behind a BFF](docs/adr/0009-keycloak-identity-provider-bff.md)
- [Identity threat model](docs/security/identity-threat-model.md)

## Self-Hosted DEMO

A production-configured instance runs on the owner's laptop, separate from the
development stack. It is published privately to the tailnet with Tailscale
Serve. It runs the .NET, Angular and Keycloak stack since the owner-approved
[cutover](docs/deployment/cutover.md) of 2026-12-15, which started DEMO empty.
GitHub Actions builds, scans and publishes the three release images to GHCR,
and `task demo:deploy` deploys them by digest; DEMO runs such a published
release since 2026-12-16. The Rust and React application is
in history at `213da57`.

- [DEMO runbook](docs/deployment/demo.md)
- [Blue-green deployment and rollback](docs/deployment/blue-green.md)
- [Candidate stack (.NET, Angular, Keycloak)](docs/deployment/candidate.md)
- [Release images](docs/deployment/release-images.md)
- [CI pipeline and change detection](docs/infrastructure/ci-pipeline.md)
- [Tailscale access](docs/deployment/tailscale.md)
- [Windows host lifecycle](docs/deployment/windows-host.md)
- [E-mail](docs/deployment/smtp.md)
- [Cloudflare Tunnel (prepared, disabled)](docs/deployment/cloudflare-tunnel.md)
- [ADR 0006 — Self-hosted DEMO deployment](docs/adr/0006-self-hosted-demo-deployment.md)
- [ADR 0011 — Blue-green deployment for DEMO](docs/adr/0011-blue-green-deployment.md)

## License

Proprietary. All rights reserved.
