# Post-migration architecture, reconstructed from the source

Reconstructed at `main` `e2d9353` (2026-12-15). The sources are `.csproj` references, the `AddMediator` composition
roots, the Angular routes and imports, the Terraform roots that DEMO applies, and `docker ps` on the owner's host.
Architecture documents were not used as input; where they differ from the code, that is listed in the last section.
The Graphify graph was not used for any conclusion here. Finding IDs refer to `post-migration-findings.md`.

**After the remediation (2026-12-16).** The diagrams stay at `e2d9353`. These parts differ on `main` (#26, #27,
#29 merged) or once the open pull requests merge:

- **Command execution (§6):** handlers receive the gRPC call's `CancellationToken`; `Execution` is gone (#26). COMMIT
  still takes no token.
- **Authentication (§5):** only the browser session cookie authenticates; native gRPC serves anonymous calls,
  reflection and health, and refuses any `Authorization` header (#33, draft, needs D1). IdP-ended sessions are
  revoked by the audited `EndRefusedSession` command (#26).
- **.NET graph (§2):** `Vietstar.Hosting` no longer carries the ASP.NET Core framework, so Worker and Admin run on
  `Microsoft.NETCore.App` alone (#34).
- **Persistence (§8):** ordinary reads and writes go through EF Core; the remaining raw SQL is listed in
  `docs/architecture/persistence.md` (#29).
- **Frontend (§3, §11):** `core/api` no longer imports `core/session`; staff routes are gated by `canMatch` guards;
  pages load through `resource()` (#31).
- **Runtime (§4):** unchanged. DEMO still runs `local-<commit>` images; the Rust `modules/application` and its
  Caddyfile are deleted by #33.

## 1. Repository structure (tracked)

```text
.
├── src/                      13 .NET production projects (16,636 authored lines)
│   ├── Vietstar.SharedKernel     ids, errors, OperationContext, values          (no references)
│   ├── Vietstar.Application      IAppCommand/IAppQuery, authorizer contracts, pagination, CanonicalJson
│   ├── Vietstar.Database         DatabaseSession, pipeline behaviors, receipts, audit, outbox writer, settings reader
│   ├── Vietstar.Outbox           delivery engine, registry, operator operations
│   ├── Vietstar.Identity         PBAC, sessions, Keycloak provisioner, 32 feature files
│   ├── Vietstar.Catalog          products, media (S3/Garage, Magick.NET), 18 feature files
│   ├── Vietstar.Migrations       SchemaDbContext, EF migrations, embedded legacy SQLx files
│   ├── Vietstar.Contracts        generated gRPC code from contracts/proto (no .cs files)
│   ├── Vietstar.Transport.Grpc   gRPC services, CallerAuthenticator, admission, error mapping
│   ├── Vietstar.Hosting          logging and env helpers (2 files)
│   ├── Vietstar.Server           ASP.NET Core host: gRPC, gRPC-Web, OIDC BFF, media, robots/sitemaps
│   ├── Vietstar.Worker           outbox delivery and housekeeping host
│   └── Vietstar.Admin            vietstar-admin CLI (migrate, identity maintenance)
├── tests/                    8 .NET test projects (9,807 lines), real PostgreSQL/Garage/Keycloak
├── apps/web/                 Angular 22 + NG-ZORRO, SSR via Express (src/server.ts), Playwright e2e/
├── apps/keycloak-theme/      Keycloakify Angular login + email theme (own bun.lock, Prettier)
├── packages/api-client/      Buf-generated Protobuf-ES clients
├── packages/design-tokens/   tokens.json → CSS variables, Tailwind theme, NG-ZORRO Less
├── contracts/proto/          12 .proto files (identity, catalog, system)
├── docker/                   backend, web, keycloak Dockerfiles
├── infra/terraform/          roots: local, demo, candidate, tailnet, cloudflare-tunnel; 10 modules (1 dead: application)
├── infra/scripts/, infra/tasks/, Taskfile.yml   PowerShell operator scripts and Go Task
├── scripts/ci, scripts/fitness                  change-aware CI planner, architecture fitness checks
└── docs/                     ADRs, plans, deployment, security; docs/audits (this audit)
```

No Rust or React source is tracked. These folders exist locally but are untracked (INF-05): `crates/`, `deploy/`,
`migrations/`, `packages/ui/` (only `node_modules`), `target/` (37 GB), and the empty `tests/e2e` and
`tests/integration`.

## 2. .NET project dependency graph

```mermaid
graph BT
  SK[SharedKernel] 
  APP[Application] --> SK
  DB[Database<br/>Npgsql, EF Core, Mediator.Abstractions, FluentValidation] --> APP
  OB[Outbox] --> DB
  CAT[Catalog<br/>AWSSDK.S3, Magick.NET] --> DB
  ID[Identity<br/>DataProtection.EFCore, Http] --> OB
  HOST[Hosting] --> DB
  CON[Contracts<br/>generated gRPC]
  MIG[Migrations<br/>EF Design] --> ID
  MIG --> CAT
  TR[Transport.Grpc<br/>Grpc.AspNetCore, Web, Reflection, Health] --> CON
  TR --> ID
  TR --> CAT
  SRV[Server<br/>OpenIdConnect, Mediator.SourceGenerator] --> HOST
  SRV --> TR
  WRK[Worker<br/>Mediator.SourceGenerator] --> HOST
  WRK --> ID
  WRK --> OB
  ADM[Admin<br/>Mediator.SourceGenerator] --> HOST
  ADM --> ID
  ADM --> MIG
```

The graph has no cycles, and Identity and Catalog do not reference each other. Catalog reaches access control through
`IAccessControl` in Application, which Identity implements. `tests/Vietstar.Architecture.Tests` enforces the layering.
The layering is the Rust crate layering, one project per crate (ARC-01, ARC-12). Identity depends on Outbox because
its Keycloak provisioner is an outbox consumer.

## 3. Angular feature dependency graph (apps/web)

```mermaid
graph LR
  routes[app.routes.ts] --> site[features/site<br/>public, SSR]
  routes --> auth[features/auth<br/>/login, client]
  routes --> errors[features/errors]
  routes -.lazy.-> staff[staff.routes.ts<br/>provideZorro]
  staff --> shell[features/shell<br/>AppShell gate]
  staff -.lazy.-> identity[features/identity]
  staff -.lazy.-> catalog[features/catalog]
  catalog --> site
  site & auth & shell & identity & catalog & errors --> ui[shared/ui]
  site & auth & shell & identity & catalog --> core
  subgraph core
    api[core/api<br/>transports, CSRF, interceptors] <--> session[core/session<br/>expiry, broadcast, auth flow]
    session --> query[core/query<br/>custom query cache]
    query --> api
    routing[core/routing] --> perms[core/identity]
  end
  ui --> core
```

ESLint enforces barrel-only cross-feature imports (`apps/web/eslint.config.js:60-89`). The one cross-feature edge,
`catalog → site`, is intentional: the staff preview reuses the public product body. `core/api` and `core/session`
import each other, and `injector.get` breaks the cycle at runtime (WEB-09). There are no route guards; `AppShell`
gates authentication and permissions (WEB-06).

## 4. Runtime container architecture (DEMO, as applied by `infra/terraform/environments/demo`)

```mermaid
flowchart LR
  user((Browser)) --> ts[Tailscale Serve<br/>TLS on host]
  cf[cloudflared<br/>optional, off] -.-> caddy
  ts --> caddy[caddy 64 MiB]
  subgraph net[Docker network 172.31.250.0/24]
    caddy -->|gRPC-Web, /api, /media,<br/>robots, sitemaps| server
    caddy -->|/auth public endpoints| kc[keycloak 768 MiB]
    caddy -->|other pages| web[web: Angular SSR<br/>Node/Express 256 MiB]
    subgraph pod[pause pod 16 MiB]
      server[server 1024 MiB<br/>HTTP :8000, gRPC :50051]
      garage[garage 192 MiB<br/>S3 on 127.0.0.1:3900]
    end
    web -->|gRPC-Web, public services only,<br/>/internal/catalog-revision| server
    server -->|OIDC discovery, token,<br/>JWKS over internal HTTP| kc
    worker[worker 192 MiB] -->|Admin REST: provisioning| kc
    server --> pg[(postgres 18.7 384 MiB<br/>app DB + keycloak DB)]
    worker --> pg
    kc --> pg
  end
  ops[host operator scripts<br/>demo.ps1 backup/restore, age] -.-> pg
  ops -.-> garage
```

DEMO runs 8 containers with a total memory limit of 2,896 MiB (approved). At idle on 2026-12-15 they used 848.5 MiB:
Keycloak 532, server 117, web 61, worker 54, postgres 51, caddy 18, garage 15, pause under 1. The Rust release ran 6
containers with a limit of 1,808 MiB and 216 MiB idle (recorded in `docs/plans/phase-05.6-benchmarks.md`). DEMO
currently runs locally built images, not published digests (REL-01).

## 5. Authentication sequence (browser sign-in and an authenticated RPC)

```mermaid
sequenceDiagram
  autonumber
  participant B as Browser (Angular)
  participant S as Server (BFF)
  participant K as Keycloak
  participant DB as PostgreSQL
  B->>S: GET /api/auth/login?return=...
  S->>B: 302 to Keycloak (code + PKCE, PAR), __Host- state/nonce cookies
  B->>K: sign in (Keycloakify theme; Keycloak's own forms)
  K->>B: 302 /api/auth/callback?code&state
  B->>S: callback
  S->>K: token request (code + verifier)
  S->>S: OIDC handler validates state, PKCE, ID token (issuer, audience), nonce
  S->>S: OidcCallback re-checks nonce, protects refresh+ID token (Data Protection)
  S->>DB: Mediator CompleteOidcLogin (BFF principal): map (issuer, subject), create session + oidc_session, audit
  S->>B: Set-Cookie __Host-vietstar_session (opaque, HttpOnly, Lax, Secure); 302 return URL
  B->>S: gRPC-Web call + Origin + x-vietstar-csrf
  S->>S: CallerAuthenticator: trusted Origin, single cookie, CSRF = SHA-256(domain ‖ secret)
  S->>DB: SessionAuthenticator: lookup by token hash, idle/absolute deadlines, touch
  alt access token due
    S->>K: refresh_token grant (OidcSessionRefresher, raw SQL bookkeeping)
    K-->>S: tokens, or invalid_grant → session revoked (no audit, SEC-02), or unreachable → UNAVAILABLE
  end
  S->>DB: pipeline: PBAC recomputed from the database (IdentityAccess, FOR SHARE)
  S-->>B: response, or UNAUTHENTICATED / PERMISSION_DENIED (never a redirect)
```

Back-channel logout (`POST /api/auth/backchannel-logout`) validates the logout token's signature against JWKS,
issuer, audience, `iat` window, events claim and missing nonce, then sends `EndProviderSession`, with `jti` replay
protection. Sign-out (`POST /api/auth/logout`) checks Origin and a form CSRF token, revokes through the `Logout`
command, and redirects to Keycloak's end-session endpoint. It skips the revocation when Keycloak is unreachable and
the session is due for refresh (SEC-01).

## 6. Command execution sequence

```mermaid
sequenceDiagram
  autonumber
  participant G as gRPC service (Transport.Grpc)
  participant M as Mediator (source-generated)
  participant V as ValidationBehavior
  participant T as CommandTransactionBehavior
  participant A as IRequestAuthorizer (exactly one)
  participant R as ReceiptStore
  participant H as Handler (internal sealed)
  participant D as DatabaseSession / PostgreSQL
  G->>G: auth.CallerAsync(context, Csrf) → RequestContext.Set
  G->>M: sender.Send(command, Execution.Token = ApplicationStopping)
  M->>V: FluentValidation (input rules only)
  V->>T: next
  T->>T: receipt key (idempotent commands, principal required)
  T->>D: BEGIN READ COMMITTED (one connection)
  T->>A: AuthorizeAsync (also before a replay)
  alt idempotent and receipt stored
    T->>R: AcquireAsync: pg_advisory_xact_lock + select → decode stored response
  else first execution
    T->>H: next(message)
    H->>D: Sql()/Db<CatalogDbContext>, FOR UPDATE + manual version check
    H->>D: AuditLog.AppendAsync (handler's responsibility, ARC-04)
    H->>D: session.Events.Record(...)
    T->>D: OutboxWriter.WriteAsync(events)
    T->>R: CompleteAsync(receipt, encoded response)
  end
  T->>D: COMMIT (never cancelled; failure = outcome unknown → UNAVAILABLE)
  Note over T,D: any exception before COMMIT → TryRollback, translate to VietstarException
  T-->>G: response → proto mapping; GrpcErrors maps codes + vietstar-error-code trailer
```

## 7. Query execution sequence

```mermaid
sequenceDiagram
  autonumber
  participant G as gRPC service / HTTP endpoint
  participant V as ValidationBehavior
  participant Q as QueryBehavior
  participant A as Authorizer
  participant H as Handler
  participant D as PostgreSQL
  G->>G: auth.CallerAsync or auth.Anonymous (public)
  G->>V: sender.Send(query, ApplicationStopping token)
  V->>Q: next
  Q->>D: BEGIN REPEATABLE READ, SET TRANSACTION READ ONLY
  Q->>A: AuthorizeAsync (AllowAnonymous for public queries)
  Q->>H: next
  H->>D: raw SQL (Identity) or NoTracking EF (Catalog)
  Q->>D: COMMIT
  Q-->>G: response (database failure → Infrastructure/UNAVAILABLE)
```

## 8. Transaction boundaries

```mermaid
flowchart TB
  subgraph tx[Pipeline transaction: one NpgsqlConnection, one transaction]
    a[authorize: principal + grants FOR SHARE]
    r1[receipt advisory lock + lookup]
    h[handler SQL / EF SaveChanges]
    au[audit insert]
    ob[outbox insert]
    r2[receipt upsert]
    c[COMMIT]
    a --> r1 --> h --> au --> ob --> r2 --> c
  end
  subgraph outside[Autocommit or separate transactions, outside the pipeline]
    s1[session lookup + touch]
    s2[OIDC refresh bookkeeping + IdP revocation]
    s3[upload intents, media sweep]
    s4[S3 PUT/DELETE, Keycloak calls]
    s5[admin reconcile linking]
    s6[outbox delivery transactions, operator commands]
    s7[schema migrator]
  end
```

Only the pipeline, the outbox engine and the schema migrator begin, commit or roll back. `TransactionGuardInterceptor`
and an IL-scanning architecture test (`tests/Vietstar.Architecture.Tests/IlCalls.cs`) enforce that. The writes in
the right-hand box are deliberate single statements. Three of them change security state without an audit record
(SEC-02).

## 9. Background worker execution flow

```mermaid
flowchart TD
  start[Worker start] --> reg{subscriber registry<br/>matches code?}
  reg -- no --> stop[refuse to start]
  reg -- yes --> loop
  loop[delay or poll] --> check{registry generation in force?}
  check -- no --> loop
  check -- yes --> reap[reap exhausted events → dead]
  reap --> claim[claim batch: FOR NO KEY UPDATE SKIP LOCKED,<br/>one per aggregate, lease owner/token/expiry]
  claim --> each[[per event, in parallel]]
  each --> tx[BEGIN; timeouts bounded by lease]
  tx --> inbox[insert inbox row, capture pg_current_xact_id]
  inbox --> consumer[consumer on restricted DeliveryTransaction<br/>e.g. KeycloakProvisioningConsumer → Admin REST]
  consumer --> escape{transaction escaped?}
  escape -- yes --> fail[fail delivery]
  escape -- no --> reset[RESET ALL, advisory unlock] --> fence[lease fence FOR NO KEY UPDATE] --> commit[COMMIT]
  commit --> finish[FinishAsync: completed / retry with jittered backoff / dead]
  finish --> loop
  start --> house[CleanupService: receipts, purge, CleanupSessions]
  start --> sweep[MediaSweepService]
```

The engine is a port of `crates/outbox` (ARC-01): registry generations, the xact-id escape check, and a SQL keyword
guard in `DeliveryTransaction`. It serves the Keycloak provisioning consumers (one subscription per event type) and
housekeeping.

## 10. Keycloak integration flow (account administration)

```mermaid
sequenceDiagram
  autonumber
  participant Admin as Staff UI
  participant S as Server
  participant DB as PostgreSQL (outbox)
  participant W as Worker
  participant K as Keycloak Admin REST
  Admin->>S: CreateUser / UpdateUser / SetUserEnabled / RevokeUserSessions
  S->>DB: command transaction: user row, audit, outbox event
  W->>DB: claim event
  W->>K: client-credentials token (realm user-management roles only)
  W->>K: find by link or vietstar_user_id attribute; create/adopt (409), update, disable, logout, execute-actions email
  W->>DB: link identity_external_identities, mark delivered
  Note over W,K: 5xx/429/unreachable → retry; other → dead letter
  K-->>S: back-channel logout for ended SSO sessions
```

`vietstar-admin` supports `bootstrap-admin`, `recover-admin`, `sync-permissions` and `reconcile-keycloak`.
`bootstrap-admin`, `recover-admin` and `sync-permissions` go through the pipeline as the maintenance principal.
`reconcile-keycloak` and setting a temporary password call Keycloak and write links directly (SEC-02). Nothing writes
to Keycloak's database.

## 11. Frontend rendering architecture

```mermaid
flowchart LR
  req[Request] --> caddy[Caddy]
  caddy --> express[Express server.ts<br/>CSP with script hashes, security headers]
  express --> cache{page cache hit for<br/>host+url at current revision?}
  cache -- revision read --> rev[GET /internal/catalog-revision<br/>backend, internal only]
  cache -- hit --> html[cached HTML]
  cache -- miss --> ssr[Angular SSR<br/>RenderMode.Server: / /products /products/:slug /contact]
  ssr --> qc[custom QueryClient<br/>PendingTasks + TransferState]
  qc --> st[server transport: gRPC-Web over Node,<br/>public services only, no cookies]
  st --> api[Server]
  ssr --> html
  html --> browser[Browser: hydration with event replay]
  browser --> client[Client-rendered routes: /login, staff/**<br/>NG-ZORRO loaded only in staff chunks]
  client --> bt[browser transport: gRPC-Web, same-origin cookie,<br/>CSRF + expiry + activity interceptors]
```

The public chunks contain no NG-ZORRO; `scripts/check-bundle.ts` enforces that, with a budget of 212,000 B gzip. Staff
routes render on the client only, with `X-Robots-Tag: noindex`.

## 12. Documented architecture vs actual implementation

| Topic | Documented (AGENTS.md, ADRs, README) | Actual | Finding |
|---|---|---|---|
| DEMO | "runs the published Rust release images by digest until the owner approves the cutover" (AGENTS.md:9) | .NET/Angular/Keycloak stack running from **local** images; cutover approved and merged | DOC-01, REL-01 |
| Command transaction | "audit and outbox in the same transaction" as part of the pipeline | Outbox events written by the pipeline; **audit written by each handler** | ARC-04 |
| Persistence | "handlers use DatabaseSession (`Db<TContext>()`, `Sql()`)"; ADR 0007 framework-first | 85 `Sql()` calls, 1 `SaveChanges`; Identity and Foundation contexts unused at runtime | ARC-02 |
| Observability | OpenTelemetry pinned in `Directory.Packages.props` | No project references it; logs only (`Vietstar.Hosting.HostLogging`) | DEP-01 |
| Architecture tests | ArchUnitNET in the audit's technology list | Removed on purpose; reflection plus IL scanner (`IlCalls.cs`), as the progress log explains | none (documented decision) |
| Property-based tests | FsCheck referenced | Not used | DEP-01, TST-01 |
| NG-ZORRO | Primary library; CDK only where NG-ZORRO has no component | Staff screens use CDK menu/drawer and `vs-*` primitives where NG-ZORRO has equivalents | WEB-02 |
| Forms | Signal Forms "for every form that is submitted" (apps/web README) | Signal Forms plus `ngModel` with hand-written validation | WEB-04 |
| Cancellation | "the caller still gets its cancellation immediately" (`Execution.cs`) | Handlers run on the server-lifetime token; nothing propagates the caller's cancellation | ARC-05 |
| Native gRPC clients | Bearer sessions accepted for native clients | No code path can create a native session | SEC-04 |
| Proxy tests | `test:proxy` runs "the real Caddyfile" (`docs/deployment/demo.md:350`) | Tests `Caddyfile.demo.tftpl`; DEMO deploys `Caddyfile.candidate.tftpl` | INF-02 |
| Secrets | No credential in Terraform variables, state or container environments | Cloudflare tunnel token in all three (connector disabled by default) | SEC-03 |
| Formatting | Oxfmt through `vp` | Oxfmt for apps/web, Prettier for apps/keycloak-theme, `dotnet format` for .NET | DEP-02 |
