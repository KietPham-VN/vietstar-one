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
- Bun and Vite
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
- Biome

## Getting Started

    mise install
    task install
    task proto:generate
    task check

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

## License

Proprietary. All rights reserved.
