# Identity administration

This guide covers operating the identity module locally and in deployed
environments. [ADR 0003](../adr/0003-identity-and-access-management.md)
explains the design.

## Local development

```powershell
task infra:up          # PostgreSQL, Mailpit, Caddy
task db:migrate        # applies 20261213000000_identity.sql (forward-only)
task dev:server        # server with identity, local database and Mailpit
task iam:bootstrap-admin -- --username admin --email admin@example.vn
```

`dev:server` runs `infra/scripts/app-database.ps1 server`. That script reads
the database URL from the local Terraform output and sends mail to Mailpit at
`smtp://127.0.0.1:11025`. Links point to `http://localhost:5173`, and you can
read the mail at <http://127.0.0.1:18025>. If you need to, set any
`VIETSTAR_*` variable before running the task to override the default.

Browsers treat `http://localhost` as a secure context, so the production cookie
`__Host-vietstar_session` works locally through Vite (5173) or Caddy (8080).
Set `VIETSTAR_INSECURE_DEV_COOKIES=1` only when a browser refuses that cookie.
It is accepted only on loopback.

## Bootstrap the first administrator

```powershell
task iam:bootstrap-admin -- --username <name> --email <address> [--display-name "<name>"]
```

The task works like this:

- **Password input.** It prompts twice, with input hidden. For automation, pipe
  the password to `--password-stdin` from a secret store. `--password` is
  rejected, so the password never appears in shell history or process lists.
- **Policy.** The password must satisfy the password policy.
- **Idempotent.** If an active administrator already exists, the task reports
  that and changes nothing. Running it from two terminals at once creates one
  account.
- **Setup.** It also synchronizes the permission catalog and creates the
  protected **Administrator** role.

There is no HTTP or gRPC endpoint for bootstrapping, and no default account.

## Recover access (break-glass)

```powershell
task iam:recover-admin -- --username <name> --confirm
```

Recovery does the following:

- re-enables the user;
- sets a new password (prompted the same way as for bootstrap);
- revokes all of the user's sessions and outstanding links;
- restores the user's global Administrator assignment;
- records `identity.admin.recovered` in the audit log.

It needs direct database access (`DATABASE_URL`). Treat that credential as the
break-glass secret and rotate it after use.

## Permission catalog

The catalog is code (`crates/modules/identity/src/domain/permissions.rs`, one section per module). The server
synchronizes it at startup, and `task iam:sync-permissions` synchronizes it
without starting the server. Removed codes are marked deprecated and stop
authorizing immediately, but they are never deleted, so audit history stays
readable.

## Configuration

| Variable | Default | Notes |
| --- | --- | --- |
| `DATABASE_URL` | unset | If unset, the server runs with identity disabled and logs a warning. |
| `VIETSTAR_TRUSTED_ORIGINS` | loopback dev origins, but only in development with a loopback gRPC listener | Comma-separated exact origins, such as `https://app.example.vn`. Required in production and when gRPC listens beyond loopback. |
| `VIETSTAR_TRUSTED_PROXIES` | none in development; required in production | CIDRs whose `X-Forwarded-For` is honoured, or the literal `none` when clients connect directly. Production refuses to start without it, so a proxy is never forgotten. |
| `VIETSTAR_SESSION_IDLE_MINUTES` / `VIETSTAR_SESSION_ABSOLUTE_HOURS` | 30 / 12 | |
| `VIETSTAR_ARGON2_MEMORY_KIB` / `_ITERATIONS` / `_PARALLELISM` | 19456 / 2 / 1 | Bounded to 19456–262144 / 2–10 / 1–4. Logins rehash to new values. |
| `VIETSTAR_PASSWORD_HASH_CONCURRENCY` | CPUs, clamped to 1–4 | Each slot uses the configured memory. |
| `VIETSTAR_SMTP_URL` | unset (mail disabled) | Use `smtps://…` or `smtp://…?tls=required`. Plain SMTP is accepted only on loopback. |
| `VIETSTAR_APP_BASE_URL` | unset | Base for reset and activation links. https, or http on loopback only. |
| `VIETSTAR_MAIL_FROM` | unset | Sender address. |
| `VIETSTAR_INSECURE_DEV_COOKIES` | 0 | 1 enables non-Secure loopback-only cookies for development. |
| `VIETSTAR_DATABASE_POOL_SIZE` | 16 | |
| `VIETSTAR_S3_ENDPOINT` | required with `DATABASE_URL` | S3-compatible endpoint for catalog photographs. https, or http on loopback only. `task dev:server` reads the local Garage endpoint from Terraform. |
| `VIETSTAR_S3_BUCKET` / `VIETSTAR_S3_REGION` | required / `garage` | |
| `VIETSTAR_S3_ACCESS_KEY_ID` / `VIETSTAR_S3_SECRET_ACCESS_KEY` | required with `DATABASE_URL` | Read from the environment only; never pass them as arguments. |
| `VIETSTAR_PUBLIC_URL` | `http://localhost:5173` (warning) | Public website origin for canonical links, Open Graph, `sitemap.xml` and `robots.txt`, e.g. `https://vietstar.vn`. Set it in every deployment. |
| `VIETSTAR_WEB_DIST` | unset | Built `apps/web/dist`. When set, the HTTP listener serves the web application with server-rendered website documents (ADR 0005); without it only `/robots.txt`, `/sitemap.xml` and `/api/site/page` are served. |

Never configure Mailpit as a production mail provider.

## Maintenance

- **Worker cleanup.** The worker purges sessions and link tokens that ended
  more than seven days ago, and throttle rows idle for more than a day.
- **Audit retention.** Audit records are retained without limit.
- **Security tests.** `task test:security` runs the identity and transport
  security suites, each test in its own throwaway database.
