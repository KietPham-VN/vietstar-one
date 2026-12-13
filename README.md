# Vietstar One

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

- Rust
- Tokio
- Tonic and Axum
- gRPC and Protocol Buffers
- PostgreSQL and SQLx
- Garage S3

### Frontend

- React and TypeScript
- Bun and Vite+ (Vite, Rolldown, Vitest, Oxlint, Oxfmt)
- TanStack Ecosystem
- Connect-ES and Connect-Query
- Tailwind CSS and shadcn/ui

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

- Cargo Workspace
- Bun Workspace
- Buf
- mise
- Task
- Vite+ (`vp`) for the frontend: dev server, build, tests, lint and formatting

## Getting Started

Install [Task](https://taskfile.dev/installation/) (for example `winget install Task.Task`), clone the repository and run:

    task setup

`task setup` installs everything else and is safe to run again. On Windows it installs the missing prerequisites with winget (Git, the MSVC C++ build tools, rustup, mise, Docker Desktop); on Linux and macOS it installs rustup and mise and names the package-manager command for Docker and a C compiler. It then installs the pinned Rust toolchain and mise tools (PowerShell 7 included), the locked Bun and Cargo dependencies and Playwright's Chromium, starts the local stack and applies the migrations. `task doctor` reports what is missing without changing anything. Then:

    task iam:bootstrap-admin -- --username <name> --email <address>
    task dev:server
    task dev:web

On Windows it starts Docker Desktop when it is installed but not running. Pass `task setup -- -SkipInfra` to skip Docker and the local stack, or `-SkipBrowsers` to skip Chromium. See [local development](docs/infrastructure/local-development.md#prerequisites-and-setup) for the details.

## Local Infrastructure

Terraform manages local PostgreSQL, Garage, Mailpit and Caddy. Run `task infra:up` to start the dependencies and `task infra:smoke` to verify them. Run the Rust and React applications on the host.

- [Local infrastructure setup and operations](docs/infrastructure/local-development.md)
- [ADR 0001 — Terraform owns local infrastructure](docs/adr/0001-terraform-local-infrastructure.md)

## gRPC and gRPC-Web

Run `task dev:server` and `task dev:web` in separate terminals. Open
`http://localhost:5173` to check the server connection, or run `task rpc:smoke`.
See the [gRPC development guide](docs/infrastructure/grpc-development.md) for
contract generation, native clients, and proxy configuration.

With `task dev:server` running, start `task grpc:ui` and open
`http://127.0.0.1:18080` to discover and invoke native gRPC methods.
`task grpc:list`, `task grpc:describe`, `task grpc:health`, and
`task grpc:ping` provide the same checks from a terminal.

## Application Foundation

Run `task db:migrate` after starting the infrastructure, `task outbox:status`
to inspect the queue, and `task test:integration` to verify the foundation against
isolated PostgreSQL test databases.
See the [application development guide](docs/infrastructure/application-development.md)
and [ADR 0002](docs/adr/0002-postgresql-application-foundation.md).

## Identity and Access Management

Vietstar One authenticates its own users with Argon2id password hashes and stateful PostgreSQL sessions. Browsers use an HttpOnly `__Host-` cookie with Origin and CSRF checks. Native gRPC clients use bearer tokens. Permissions are defined in code and assigned through roles and direct grants, scoped and denied by default.
After `task db:migrate`, create the first administrator with `task iam:bootstrap-admin -- --username <name> --email <address>`, which prompts for the password. Run `task test:security` to verify authentication and authorization against isolated databases.

- [Identity administration](docs/infrastructure/identity-administration.md)
- [ADR 0003 — Identity and access management](docs/adr/0003-identity-and-access-management.md)
- [Identity threat model](docs/security/identity-threat-model.md)

## Self-Hosted DEMO

A production-configured instance runs on the owner's laptop, separate from the
development stack. It is published privately to the tailnet with Tailscale
Serve. Images are built and scanned by GitHub Actions, published to GHCR, and
deployed by digest with `task demo:deploy`.

- [DEMO runbook](docs/deployment/demo.md)
- [Release images](docs/deployment/release-images.md)
- [CI pipeline and change detection](docs/infrastructure/ci-pipeline.md)
- [Tailscale access](docs/deployment/tailscale.md)
- [Windows host lifecycle](docs/deployment/windows-host.md)
- [E-mail](docs/deployment/smtp.md)
- [Cloudflare Tunnel (prepared, disabled)](docs/deployment/cloudflare-tunnel.md)
- [ADR 0006 — Self-hosted DEMO deployment](docs/adr/0006-self-hosted-demo-deployment.md)

## License

Proprietary. All rights reserved.
