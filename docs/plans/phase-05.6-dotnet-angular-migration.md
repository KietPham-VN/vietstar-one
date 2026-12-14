# Phase 05.6: .NET / Angular / Keycloak migration

Owner decision (2026-12-13): replace the Rust (tonic, axum, SQLx) backend and the React (Vite+, TanStack)
frontend with C# / ASP.NET Core / EF Core and Angular, delivered as a complete, verified, review-ready
migration candidate on `migration/dotnet-angular` with a draft pull request. Four owner overrides apply on
top of the master brief:

1. **CQRS dispatching:** `martinothamar/Mediator` (source generated, MIT) and FluentValidation; no custom
   dispatcher, no MediatR.
2. **Identity:** Keycloak is the identity provider. ASP.NET Core is the confidential OIDC client in a
   backend-for-frontend (BFF) pattern; the application keeps business authorization (PBAC).
3. **Sign-in UI:** a Keycloakify Angular theme in `apps/keycloak-theme/`.
4. **UI components:** NG-ZORRO first (replaces the Angular Aria/CDK-first plan).

Out of scope: Phase 06, new business modules, merging to `main`, changing the running DEV or DEMO
deployment, migrating real accounts, rotating credentials, upgrading live databases.

Owner decision (2026-12-13): the UI keeps the **fixed light appearance and Vietnamese-only copy** of the
current application (`DESIGN.md`, `fixed-appearance.spec.ts`, `vietnamese-only.spec.ts`); no dark mode and
no English are added by the migration.

## 1. Baseline (main @ 213da57)

| Area | Legacy behaviour (the specification) |
|---|---|
| Backend | 13 crates, ~26.2k lines; `vietstar-server` (gRPC :50051, HTTP :8000, `healthcheck`), `vietstar-worker`, `vietstar-admin` |
| Contracts | 12 `.proto` files, 10 services, 49 unary RPCs, gRPC health, reflection (development, loopback only) |
| HTTP | `/api/healthz`, `/api/readyz`, `/media/catalog/{image}/{variant}`, `/robots.txt`, sitemaps, `/api/site/page`, server-rendered public pages |
| Database | PostgreSQL 17.12, 11 SQLx migrations, 18 tables, `unaccent` and `pg_trgm`, runtime SQL only |
| Command pipeline | One READ COMMITTED transaction: validate, authorize (also on replay), receipt, handler, audit, outbox, commit |
| Worker | Outbox/inbox engine with leases, fencing, SKIP LOCKED, ordering, retries, dead letters, registry, retention; no subscribers |
| Identity | Opaque PostgreSQL sessions, `__Host-vietstar_session`, CSRF header `x-vietstar-csrf`, Argon2id, 21 permissions, scoped roles and grants, delegation and dominance, throttling |
| Catalog | 8 commands, 11 event types, Vietnamese accent-insensitive search, two JPEG renditions in Garage |
| Frontend | React 19, 23 routes, `@vietstar/ui` (68 exports), generated Connect clients |
| Tests | Rust 85 unit + 71 integration + 14 SEO snapshots; web 135 unit cases; Playwright 12 specs (~33 tests) with axe |

## 2. Target architecture

See `docs/architecture/technology-stack.md` for versions, and ADR 0008 with
`docs/infrastructure/application-development.md` for the solution layout, the Mediator pipeline and the
persistence rules.

- **Solution** (`Vietstar.slnx`): SharedKernel, Application, Database (pipeline behaviors, receipts, audit,
  outbox writer, EF migrations host), Outbox (worker engine), Identity, Catalog, Contracts (generated gRPC),
  Transport.Grpc, Hosting, Server, Worker, Admin.
- **Pipeline:** `ValidationBehavior` → `CommandTransactionBehavior` (single transaction boundary) or
  `QueryBehavior` (REPEATABLE READ, READ ONLY). Exactly one handler (Mediator diagnostics MSG0001 and MSG0005 are
  build errors) and exactly one `IRequestAuthorizer<T>` per request (fail-closed).
- **Persistence:** EF Core + Npgsql for writes and reads; parameterized SQL only for PostgreSQL-specific
  locking, advisory locks, upserts, writable CTEs and trigram search. One migration mechanism: an EF baseline
  that reproduces the 11 SQLx migrations and adopts existing databases after verifying `_sqlx_migrations`.
- **Identity:** Keycloak (separate `keycloak` database on the same PostgreSQL instance), Authorization Code +
  PKCE, server-side tickets in PostgreSQL, `__Host-` cookie, CSRF kept, back-channel logout, provisioning
  through the outbox and the Keycloak Admin REST API with a narrowly scoped service account.
- **Frontend:** Angular 22 standalone, strict templates, zoneless where verified, NG-ZORRO, Tailwind, shared
  design tokens, Connect-ES gRPC-Web, `@angular/ssr` for the four public routes, CSR for the staff area.
- **Runtime:** Caddy single origin → ASP.NET Core (gRPC-Web, `/api`, `/media`, robots, sitemaps), Keycloak
  under `/auth` (admin paths blocked), Angular SSR for everything else.

## 3. Intentional differences (recorded in the parity matrix)

- Keycloak owns credentials: the six credential RPCs (`Login`, `NativeLogin`, `ChangePassword`,
  `RequestPasswordReset`, `CompletePasswordReset`, `ActivateAccount`) are kept in the contract, marked
  deprecated and answer `UNIMPLEMENTED`; the PostgreSQL login throttle is replaced by Keycloak brute-force
  detection; legacy sessions are invalidated at cutover (forced sign-in); outstanding activation and reset
  links stop working.
- Password migration is attempted only with a demonstrated, supported import of the Argon2id hashes;
  otherwise accounts keep their identifiers and permissions and go through a controlled reset.
- PostgreSQL 19 is not adopted: Keycloak 26.8 supports PostgreSQL 14 to 18. Parity runs on 17.12; 18.x is
  evaluated as the shared target.

## 4. Batches

| Batch | Content |
|---|---|
| M0 | Worktree, toolchain, inventories, plan, parity matrix, progress file, spikes |
| M1 | Solution and gates, generated contracts, EF mapping and baseline, Mediator pipeline, OIDC/BFF foundation |
| M2 | Keycloak realm, external identity mapping, application sessions, back-channel logout, provisioning, PBAC |
| M3 | Pipeline guarantees and tests, outbox worker as `BackgroundService` |
| M4 | Catalog, media, public HTTP endpoints |
| M5 | Angular foundation, NG-ZORRO theme, transport, OIDC integration, Keycloak theme |
| M6 | Every screen and state, user administration, Playwright and axe parity |
| M7 | Containers, Terraform, Caddy, secrets, CI, isolated candidate, backup and restore |
| M8 | Security and differential verification, benchmarks, removal of the legacy stack, docs, draft PR |

Progress, decisions, commands and results: `docs/plans/phase-05.6-migration-progress.md`.
Parity matrix: `docs/plans/phase-05.6-parity-matrix.md`.
