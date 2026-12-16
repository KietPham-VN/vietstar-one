# ADR 0007 — .NET 11, EF Core and Angular 22 replace Rust and React

**Status** Accepted: the owner approved the cutover on 2026-12-15 and froze this stack in Phase 05.7 (2026-12-16).

The owner decided to replace the Rust backend (tonic, axum, sqlx) and the React frontend (Vite+, TanStack)
with C# / ASP.NET Core / EF Core and Angular. This ADR records what the replacement keeps, what changes
and what is deliberately left out. Exact versions, sources and licences are in
`docs/architecture/technology-stack.md`.

## Kept

- **Protobuf contracts.** `contracts/proto` keep their field numbers, names and unary RPCs, and Buf lint and
  breaking checks still apply. Native gRPC and gRPC-Web serve the same 10 services.
  - The error trailer `vietstar-error-code` keeps its fixed messages.
  - Six credential RPCs become `UNIMPLEMENTED`, because Keycloak owns credentials (ADR 0009).
- **PostgreSQL schema and data.** `LegacyBaseline` replays the 11 SQLx migrations verbatim on an empty
  database. A database the Rust release migrated is *adopted*, never re-migrated: all 11 versions must be
  recorded as successful with matching SHA-384 checksums. Tests prove the EF model equals the SQLx schema.
  `vietstar-admin migrate` is the only way the schema changes, never application start-up.
- **Byte compatibility.**
  - Idempotency fingerprints keep the serde_json compact array bytes, proven with golden vectors from
    serde_json 1.0.157.
  - Keyset cursors, outbox payloads and event types, audit labels, S3 object keys and public URLs are
    unchanged.
- **The outbox and inbox protocol.** Leases and fencing, `SKIP LOCKED`, per-aggregate ordering, retries,
  dead letters, the shared registry and retention are a line-by-line port. All 20 legacy integration tests
  are ported.
- **Three binaries in one image:** `vietstar-server`, `vietstar-worker` and `vietstar-admin`, with the same
  environment variable names and `NAME_FILE` secret files.

## Changed

- **Persistence.**
  - Each module has its own `DbContext`, and all of them share the transaction the pipeline opens.
  - Raw parameterized SQL is kept for PostgreSQL-specific statements: row locks, advisory locks,
    `ON CONFLICT`, writable CTEs and trigram search.
  - Handlers reach data only through `DatabaseSession`, which throws outside a pipeline transaction.
  - An EF interceptor refuses EF-initiated transaction control.
- **The command pipeline** is built on Mediator (ADR 0008).
- **Transport.** Kestrel cannot serve HTTP/1.1 and h2c on one cleartext port, so:
  - native gRPC listens HTTP/2-only on `VIETSTAR_GRPC_ADDR`;
  - gRPC-Web, `/api`, `/media`, robots and sitemaps use HTTP/1.1 on `VIETSTAR_HTTP_ADDR`, and the reverse
    proxy routes gRPC-Web there.
- **Frontend.** Angular 22 with NG-ZORRO (ADR 0010).
  - The four public pages are rendered by Angular SSR (`web` container), not by the backend.
  - The backend keeps robots, sitemaps, media and health.
- **Runtime image.** `mcr.microsoft.com/dotnet/aspnet:11.0.1-azurelinux3.0-distroless`: no shell, non-root
  (UID 1654), pinned by digest.
  - The image measures 290 MB with ImageMagick for one platform, against 85 MB for the Rust distroless image.
  - Idle server memory measured 36 MiB.

## Left out

ASP.NET Identity, a home-made JWT issuer, MediatR, AutoMapper, MassTransit, Dapper, Razor/Blazor, React,
Angular Material, PrimeNG, Taiga, Spartan, TanStack Table, AG Grid, NgRx, and preview or RC packages.

## Consequences

- *Superseded 2026-12-16 by the Rust retirement (B5, migration `RetireRustCompatibility`): there is no rollback to the
  Rust release any more; the paragraph below records the pre-retirement drill.* Rolling back to the Rust image stays possible because the schema changes are additive. A drill on disposable
  containers (2026-12-14, `docs/deployment/cutover.md`) confirmed it: on a database the .NET release had migrated
  and used, the Rust release's `migrate-status` was clean, its server and worker started and the administrator
  signed in with the pre-cutover password. Accounts created after cutover have no local password hash, so they
  cannot sign in to a rolled-back Rust release, and passwords changed at Keycloak are not copied back.
- The application is heavier than the Rust release (`docs/plans/phase-05.6-benchmarks.md`): about 818 MiB idle
  against 216 MiB, mostly Keycloak, and a sign-in is the whole OIDC flow (100-700 ms instead of 25-100 ms). The
  first measurement also found it slower; since then the web renderer keeps rendered public pages per catalog
  revision and Npgsql prepares repeated statements, and public pages and session-checked calls match or exceed the
  Rust release's throughput. The owner approved the 2896 MiB DEMO budget on 2026-12-15 (it was 1808 MiB).
