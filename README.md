# Vietstar One

[![CI](https://img.shields.io/github/actions/workflow/status/VietstarCoffee/vietstar-one/ci.yml?branch=main&label=CI)](https://github.com/VietstarCoffee/vietstar-one/actions/workflows/ci.yml?query=branch%3Amain)
[![Release](https://img.shields.io/github/actions/workflow/status/VietstarCoffee/vietstar-one/release.yml?branch=main&label=Release)](https://github.com/VietstarCoffee/vietstar-one/actions/workflows/release.yml)
[![E2E](https://img.shields.io/github/check-runs/VietstarCoffee/vietstar-one/main?nameFilter=web-e2e%20%2F%20web-e2e&label=E2E)](https://github.com/VietstarCoffee/vietstar-one/actions/workflows/ci.yml?query=branch%3Amain)
[![Security](https://img.shields.io/github/check-runs/VietstarCoffee/vietstar-one/main?nameFilter=supply-chain&label=Security)](https://github.com/VietstarCoffee/vietstar-one/actions/workflows/ci.yml?query=branch%3Amain)

> One Platform. Every Operation.

Unified business management platform for Vietstar: a public website and a staff application.

## Stack

- **Backend:** C# on .NET 11, ASP.NET Core, gRPC and gRPC-Web, Mediator and FluentValidation, PostgreSQL with EF Core and Npgsql, Keycloak (OpenID Connect behind a backend-for-frontend), Garage S3.
- **Frontend:** Angular 22 with server-side rendering for the public website, NG-ZORRO and Tailwind CSS with shared design tokens, Connect-ES, a Keycloakify sign-in theme. Bun workspaces, Oxfmt, ESLint, Vitest, Playwright.
- **Infrastructure:** Terraform, Docker or rootless Podman, Caddy, Task, mise, Buf.

## Layout

| Path | Content |
|---|---|
| `src/`, `tests/` | .NET solution (`Vietstar.slnx`) |
| `apps/web`, `apps/keycloak-theme`, `packages/*` | Angular application, sign-in theme, shared packages |
| `contracts/proto` | Protobuf contracts |
| `infra/` | Terraform environments, configuration, operator scripts, tasks |
| `scripts/` | CI, architecture fitness and performance scripts |

## Getting started

Install [Task](https://taskfile.dev/installation/) (for example `winget install Task.Task`), clone the repository and run:

    task setup

`task setup` installs everything else and is safe to run again; `task doctor` reports what is missing without changing anything. On Windows setup installs the missing prerequisites with winget (Git, mise, Docker Desktop); on Linux it supports native rootless Podman and Docker Engine, and on macOS it uses Docker Desktop. On CachyOS or Arch Linux, start the Podman user socket first: `systemctl --user enable --now podman.socket`. Pass `task setup -- -SkipInfra` to skip runtime-dependent setup, or `-SkipBrowsers` to skip Chromium. Then:

    task dev:server
    task dev:web

and open `http://localhost:4200`. The local stack runs no Keycloak, so nobody can sign in there; staff sign-in runs on the candidate stack (`task candidate:build`, `task candidate:up`).

## Everyday tasks

| Task | Purpose |
|---|---|
| `task --list` | Every task with its description |
| `task infra:up`, `task infra:smoke` | Start and check the local PostgreSQL, Garage, Mailpit and Caddy |
| `task db:migrate` | Apply the migrations |
| `task verify` | The checks to run before pushing (its parts and the further checks: `AGENTS.md`) |
| `task test:integration`, `task test:security` | Tests on real PostgreSQL and Keycloak |
| `task check:architecture` | Architecture fitness checks |
| `task check:dead-code` | Unused TypeScript files, exports and npm packages (Knip) |
| `task test:e2e` | Browser flows on the candidate stack |

## Contributing

`AGENTS.md` is the rulebook for people and AI agents: branches and pull requests, checks before pushing, architecture and frontend rules, secrets.

## Documentation

Architecture decisions, the design contract, runbooks, plans, audits and product documents are kept in the private repository `vietstar-docs`; access is restricted to team members. In this repository's code, comments and messages, `vietstar-docs:<name>` names a document there by its role, and `DESIGN.md` is the design contract (`AGENTS.md`, Private documentation). The code builds, tests and runs without it.

## License

Proprietary. All rights reserved. See `LICENSE` and `THIRD-PARTY-NOTICES.md`.
