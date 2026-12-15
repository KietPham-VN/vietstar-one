# Identity administration

This guide covers operating the identity module locally and in deployed
environments. Keycloak is the identity provider and the ASP.NET Core server is
its backend-for-frontend ([ADR 0009](../adr/0009-keycloak-identity-provider-bff.md));
the application keeps users, roles, permissions, grants and audit
([ADR 0003](../adr/0003-identity-and-access-management.md)).

## Where sign-in works

The local stack (`task infra:up`) runs no Keycloak. `task dev:server` without
`VIETSTAR_OIDC_*` serves the public RPCs and nobody can sign in. Staff sign-in,
account provisioning and the end-to-end suite run on the
[candidate stack](../deployment/candidate.md), which adds Keycloak with the
Vietstar realm and sign-in theme:

```powershell
task candidate:build
task candidate:up
task candidate:bootstrap-admin -- -Username <name> -Email <address>
```

`task test:security` starts its own disposable Keycloak container (Docker) and
never touches DEV or DEMO.

## Bootstrap the first administrator

```powershell
task iam:bootstrap-admin -- --username <name> --email <address> [--display-name "<name>"] [--password-stdin]
```

The task runs `vietstar-admin bootstrap-admin` and needs
`VIETSTAR_OIDC_AUTHORITY` and `VIETSTAR_KEYCLOAK_PROVISIONER_SECRET_FILE`:

- **Password.** Keycloak owns passwords. With `--password-stdin` a temporary
  password is read from standard input, sent only to Keycloak, and must be
  changed at the first sign-in. Without it the account receives Keycloak's
  set-password email once the worker provisions it. `--password` is rejected,
  so a password never appears in shell history or process lists.
- **Idempotent.** If an active administrator already exists, the task reports
  that and changes nothing.
- **Setup.** It also synchronizes the permission catalog and creates the
  protected **Administrator** role.

There is no HTTP or gRPC endpoint for bootstrapping, no self-registration and
no default account.

## Recover access (break-glass)

```powershell
task iam:recover-admin -- --username <name> --confirm [--password-stdin]
```

Recovery re-enables the user, restores the global Administrator assignment,
revokes the user's sessions, sets a temporary password at Keycloak (or sends
the set-password email) and records `identity.admin.recovered` in the audit
log. It needs direct database access (`DATABASE_URL`) and the provisioner
secret. Treat both as break-glass credentials and rotate them after use.

## Keycloak provisioning and reconciliation

Account changes record outbox events in the same transaction; the worker's
provisioning consumer applies them through the Keycloak Admin REST API with
the narrowly scoped `vietstar-provisioner` service account, keyed by the
`vietstar_user_id` attribute. Failures retry and then dead-letter
(`task outbox:dead`).

```powershell
task iam:reconcile-keycloak
```

provisions every business account that has no Keycloak account and reports
Keycloak accounts that no business account owns. `--import-legacy-passwords`
keeps the Rust release's password hashes for active accounts. It was not used:
the [cutover](../deployment/cutover.md) reset accounts and started DEMO empty.
It stays, with the legacy credential tables, until the owner closes the Rust
rollback window.

## Permission catalog

The catalog is code: each module declares its permissions beside its domain
(for example `CatalogPermissions` in `src/Vietstar.Catalog/Domain/Lifecycle.cs`).
The server synchronizes it at startup, and `task iam:sync-permissions`
synchronizes it without starting the server. Removed codes are marked
deprecated and stop authorizing immediately, but they are never deleted, so
audit history stays readable.

## Configuration

Secrets are read from `NAME_FILE` (an owner-only file or a `/run/secrets`
mount); production refuses them as plain environment variables. See
[secrets management](../security/secrets-management.md).

| Variable | Default | Notes |
| --- | --- | --- |
| `DATABASE_URL` | unset | Required for identity. |
| `VIETSTAR_ENVIRONMENT` | development | `production` enforces HTTPS, trusted origins and proxies, and secret files. |
| `VIETSTAR_OIDC_AUTHORITY` | unset (sign-in disabled) | The realm URL as browsers see it, `https://<host>/auth/realms/<realm>`. Required in production. |
| `VIETSTAR_OIDC_CLIENT_ID` / `VIETSTAR_OIDC_CLIENT_SECRET_FILE` | required with the authority | The server's confidential client. |
| `VIETSTAR_OIDC_METADATA_URL` | derived | Discovery document URL when it differs from the authority. |
| `VIETSTAR_KEYCLOAK_INTERNAL_URL` | unset | Keycloak on the container network, e.g. `http://keycloak:8080/auth/`, for discovery, tokens, keys and the Admin REST API. Plain HTTP only to a single-label container alias. |
| `VIETSTAR_KEYCLOAK_PROVISIONER_CLIENT_ID` / `VIETSTAR_KEYCLOAK_PROVISIONER_SECRET_FILE` | `vietstar-provisioner` / unset | Held by the worker and `vietstar-admin` only, never the server. |
| `VIETSTAR_PUBLIC_URL` | unset | Public origin (no path) for OIDC redirects, canonical links, Open Graph, `sitemap.xml` and `robots.txt`. Set it in every deployment. |
| `VIETSTAR_DATA_PROTECTION_KEY_FILE` | unset | 32 bytes, base64: encrypts the Data Protection key ring that protects the stored Keycloak tokens. |
| `VIETSTAR_TRUSTED_ORIGINS` | loopback dev origins, but only in development with a loopback gRPC listener | Comma-separated exact origins. Required in production and when gRPC listens beyond loopback. |
| `VIETSTAR_TRUSTED_PROXIES` | none in development; required in production | CIDRs whose `X-Forwarded-For` is honoured, or the literal `none`. |
| `VIETSTAR_SESSION_IDLE_MINUTES` / `VIETSTAR_SESSION_ABSOLUTE_HOURS` | 30 / 12 | Application session lifetimes, at most 30 days. |
| `VIETSTAR_INSECURE_DEV_COOKIES` | 0 | 1 enables non-Secure loopback-only cookies for development. |
| `VIETSTAR_DATABASE_POOL_SIZE` | 16 | |
| `VIETSTAR_S3_ENDPOINT`, `_BUCKET`, `_REGION`, `_ACCESS_KEY_ID`, `_SECRET_ACCESS_KEY` | required with `DATABASE_URL` / region `garage` | S3-compatible storage for catalog photographs. `task dev:server` reads the local Garage endpoint and credentials from the local stack. |

Mail (account activation and password reset) is sent by Keycloak with the
realm's SMTP settings (`infra/keycloak/realm/vietstar.json`; the candidate
stack delivers to its Mailpit), not by the application. [E-mail](../deployment/smtp.md)
describes DEMO's relay settings.
Never configure Mailpit as a production mail provider.

## Maintenance

- **Worker cleanup.** The worker purges application sessions and link tokens
  that ended more than seven days ago and expired back-channel logout tokens.
- **Audit retention.** Audit records are retained without limit.
- **Security tests.** `task test:security` runs the identity, authorization,
  session and transport security suites against PostgreSQL and a disposable
  Keycloak, each test in its own throwaway database.
