# Secrets management

Doppler is the source of the managed credentials of DEV and of the DEMO
instance `default`. The Windows host fetches them with the Doppler CLI and
writes owner-only files; the containers read narrowly scoped files mounted
read-only at `/run/secrets` through their `*_FILE` settings. Nothing in a
container talks to Doppler, and a running environment never depends on Doppler
being reachable.

> **Status (2026-12-13): activated** for DEV (config `dev`) and DEMO `default`
> (config `stg`). The five existing values of each were uploaded unchanged
> (`task secrets:migrate`, verified by reading them back), the stg service
> token is stored in the Windows Credential Manager, `task secrets:sync`
> reports both files equal to Doppler, and the PostgreSQL and Garage containers
> of DEV, DEMO `default` and DEMO `verify` read mounted files. DEMO `verify`
> and CI stay outside Doppler by design; `prd` is empty.

## 1. Architecture

```
Doppler project vietstar-one           Windows host (owner account)                       Docker Desktop
  dev  ── personal CLI login ───────►  infra/terraform/environments/local/secrets.json   postgres  /run/secrets (ro)
  stg  ── read-only service token ──►  D:\State\vietstar-one\demo\default\               garage    /run/secrets (ro)
  prd     reserved, empty                secrets.tfvars.json (owner-only)       ───────►  server    /run/secrets (ro)
                                         mounted-secrets\<role>\<name> (owner-only)        worker    /run/secrets (ro)
DEMO verify: local credentials only (never synced)
```

- `task secrets:sync -- -Environment dev|demo|monitoring` downloads one config into
  memory, checks that the answer names the expected project and config,
  validates it against `infra/config/secrets.json`, and replaces the secrets
  file in one step, keeping the previous one as `<file>.last-known-good`.
  Any failure (network, revoked token, missing or malformed setting, wrong
  config) writes nothing. A value that differs from the file is written only
  with `-AcceptChanges` (section 7). Sync never restarts a service. For DEMO
  the first sync comes before `demo:init`: it creates the instance's state
  directory owner-only when it is missing, and refuses one that is open to
  other users.
- The operator scripts derive the per-container files from the secrets file
  before every plan (`demo.ps1` `Sync-SecretFiles`, `lib/local-credentials.ps1`
  `Sync-LocalSecretFiles`), one owner-only directory per container role.
  Containers see new files only when they are recreated.
- Terraform receives directory paths, never a credential: there are no secret
  variables, no `credentials` output and no Doppler provider. The
  `doppler_secrets` data source would copy every value into the state.
- DEMO is the deployment name in the operator tooling; its Doppler config is
  `stg`.

## 2. Doppler project

Project `vietstar-one` on the free Developer plan (checked 2026-12-13 on
<https://www.doppler.com/pricing>: 3 users, 10 projects, 4 environments per
project, 10 configs per environment, 50 service tokens, 5 CLI tokens per user,
3 days of activity logs). Service accounts, OIDC, RBAC and change requests are
Team-plan features and are not used; no paid feature is enabled.

| Environment | Config | Used by | Authentication |
|---|---|---|---|
| Development (`dev`) | `dev` | DEV on the owner's laptop | Owner's personal CLI login |
| Development (`dev`) | `dev_personal` | Branch config created by Doppler; inherits `dev`; unused | — |
| Staging (`stg`) | `stg` | DEMO instance `default` over Tailscale, and the monitoring stack that watches it | One read-only service token, `demo-default-20261213`, no expiry |
| Production (`prd`) | `prd` | Reserved for a future production deployment; empty | none |

There is no CI config and no `demo_verify` config. CI generates throwaway
credentials per job and pushes to GHCR with the workflow's `GITHUB_TOKEN`.

## 3. Inventory

Values are never listed. Shapes are enforced by `infra/config/secrets.json`.

| Secret (Doppler name) | Consumers | Delivery | Shape |
|---|---|---|---|
| `POSTGRES_PASSWORD` | PostgreSQL role; server and worker `DATABASE_URL`; operator one-shots and backups | `POSTGRES_PASSWORD_FILE` (initializes a new data directory only); `DATABASE_URL_FILE` (server, worker) | ≥ 16 characters, no CR, LF or NUL |
| `GARAGE_RPC_SECRET` | Garage node | `GARAGE_RPC_SECRET_FILE` | 64 hex |
| `GARAGE_ADMIN_TOKEN` | Garage admin API (health check, operator scripts) | `GARAGE_ADMIN_TOKEN_FILE` | 64 hex |
| `GARAGE_ACCESS_KEY_ID` | Application key imported into Garage; server S3 client; backups | `VIETSTAR_S3_ACCESS_KEY_ID_FILE` (server) | `GK` + 32 hex |
| `GARAGE_SECRET_ACCESS_KEY` | as above | `VIETSTAR_S3_SECRET_ACCESS_KEY_FILE` (server) | 64 hex |
| `KEYCLOAK_DB_PASSWORD` (DEMO) | Keycloak's PostgreSQL role (created by the PostgreSQL init script) | `keycloak_db_password` file (postgres); `db-password` in Keycloak's `--config-file` | 64 hex |
| `OIDC_CLIENT_SECRET` (DEMO) | The BFF's confidential client: server and the rendered realm | `VIETSTAR_OIDC_CLIENT_SECRET_FILE` (server); realm import file | 64 hex |
| `KEYCLOAK_PROVISIONER_SECRET` (DEMO) | The `vietstar-provisioner` service account: worker, `vietstar-admin`, the rendered realm | `VIETSTAR_KEYCLOAK_PROVISIONER_SECRET_FILE` (worker, admin); realm import file | 64 hex |
| `DATA_PROTECTION_KEY` (DEMO) | ASP.NET Core Data Protection key ring encryption (session tickets, OIDC state) | `VIETSTAR_DATA_PROTECTION_KEY_FILE` (server) | 32 bytes, base64 (44 characters) |
| `SMTP_URL` (DEMO, optional, not set) | Keycloak's mail (rendered into the realm): set-password, verification and reset mail | realm import file | `smtp://user:password@host:port` (STARTTLS) |

The stack that watches the DEMO ([Monitoring](../infrastructure/monitoring.md)) has its names in the same config, read
with the same token. `task secrets:sync -- -Environment monitoring` writes them, and only them, to
`<monitoring state>\vietstar-one-monitoring\secrets.json`. They were created without a value on 2026-12-25 for the owner
to fill; an optional one without a value turns its channel off. None gives access to business data.

| Secret (Doppler name) | Consumers | Delivery | Shape |
|---|---|---|---|
| `MONITORING_GRAFANA_PASSWORD` | Grafana's user `admin` | `/run/secrets/admin_password` | ≥ 12 characters, no spaces |
| `MONITORING_TELEGRAM_BOT_TOKEN` (optional) | Alertmanager | `/run/secrets/telegram_token` | `digits:letters`, from `@BotFather` |
| `MONITORING_TELEGRAM_CHAT_ID` (optional) | Alertmanager | its configuration file | a number, negative for a group |
| `MONITORING_SMTP_URL` (optional) | Alertmanager's mail | `/run/secrets/smtp_password`; the rest in its configuration file | `smtp://user:password@host:587` or `smtps://…:465` |
| `MONITORING_EMAIL_TO`, `MONITORING_EMAIL_FROM` (optional) | Alertmanager's mail | its configuration file | one address each; without `FROM`, the SMTP user |
| `MONITORING_HEARTBEAT_URL` (optional) | Alertmanager | `/run/secrets/heartbeat_url` | `https://…` |

The realm import file and Keycloak's configuration file are rendered by
`demo.ps1` into the same owner-only mounted-secrets directories. The realm
is imported once, when Keycloak first starts on an empty database; a changed
client or provisioner secret afterwards is a rotation (Keycloak keeps the
imported value), done through the owner-approved rotation procedure.

Garage runs with `GARAGE_ALLOW_WORLD_READABLE_SECRETS=true`: Docker Desktop
shows every bind-mounted Windows file as mode 0777, which Garage would refuse.
The files stay owner-only on the host; on Linux the role directories are 0755
with 0644 files inside a 0700 base directory, so the container users can read
them.

Outside Doppler, on purpose:

| Credential | Where it is | Why |
|---|---|---|
| DEMO `verify` credentials | `<DEMO state>\verify\secrets.tfvars.json` (owner-only) | Disposable test instance; must keep the credentials that restore its data |
| age backup identity | `~/.config/vietstar-one/backup-identity.txt` (owner-only) and the owner's offline copy | Recovers from losses that may include Doppler access |
| Doppler personal login and the stg service token | Windows Credential Manager, written by the Doppler CLI; `~/.doppler/.doppler.yaml` holds references only | Bootstrap credentials for Doppler itself |
| GHCR read token | Docker Desktop credential store | Owner's login, `read:packages` only |
| CI `GITHUB_TOKEN` | Issued by GitHub per run | No stored secret |
| CI `SONAR_TOKEN` | GitHub Actions repository secret | Analysis token of the SonarQube Cloud project, read only by the `sonar` job ([Code quality](../infrastructure/code-quality.md#sonarqube-cloud)) |
| Tailscale device key | Tailscale client | Managed by Tailscale |
| DEMO first administrator password | Prompted by `bootstrap-admin`, never stored | One-time human credential |
| Sessions, reset and activation tokens | PostgreSQL, hashed (after cutover: application sessions hashed, Keycloak tokens encrypted in tickets; reset and activation are Keycloak action tokens) | Data, covered by backups |
| `verify` `e2e-admin.json`, CI and restore-check credentials | Owner-only state, or generated per job or per check | Ephemeral |

Ephemeral exceptions: disposable restore containers (`demo/backup.ps1`
restore checks, `local/garage-backup.ps1`) get a random password by
environment variable name, and one-off operator commands (`migrate`,
`bootstrap-admin`) receive `DATABASE_URL` by name in a short-lived container.
Ordinary configuration (ports, URLs, images, mail sender, trusted proxies)
stays in `settings.tfvars.json`, `local.auto.tfvars.json` and
`infra/config/*.json`.

### Keycloak and the BFF

The .NET/Keycloak stack's four credentials are the `(DEMO)` rows of the inventory above. The owner approved them with
the cutover on 2026-12-15 (`docs/deployment/cutover.md`): their names are in `infra/config/secrets.json` for DEMO only,
and their values come from Doppler `stg` like the others. DEV does not use them (it runs no Keycloak stack, so `dev`
does not hold them). The isolated candidate stack and DEMO verification instances generate synthetic values on this
machine into their own owner-only state directories (`docs/deployment/candidate.md`); none of those comes from or
goes to Doppler.

| Credential (candidate key) | Consumers | Delivery | Shape |
|---|---|---|---|
| `keycloak_db_password` | `keycloak` PostgreSQL role; Keycloak | `db-password` in a Keycloak config file read with `--config-file=/run/secrets/keycloak.conf` (Keycloak has no `*_FILE` variables) | ≥ 16 characters |
| `oidc_client_secret` | realm client `vietstar-web`; server | realm import placeholder; `VIETSTAR_OIDC_CLIENT_SECRET_FILE` | random, ≥ 32 bytes |
| `keycloak_provisioner_secret` | realm client `vietstar-provisioner`; worker and `vietstar-admin` only (never the server) | realm import placeholder; `VIETSTAR_KEYCLOAK_PROVISIONER_SECRET_FILE` | random, ≥ 32 bytes |
| `data_protection_key` | server: encrypts authentication tickets (Keycloak tokens) and the Data Protection key ring stored in PostgreSQL | `VIETSTAR_DATA_PROTECTION_KEY_FILE` | 32 random bytes, base64 |

The realm is imported on Keycloak's first start (`--import-realm`) from `infra/keycloak/realm/vietstar.json` with its
`VIETSTAR_*` placeholders filled into an owner-only file in the secret mount, so that file is a secret too. No
Keycloak master administrator is created; enabling one for the admin console is an owner decision.

Rotating `oidc_client_secret` or `keycloak_provisioner_secret` changes the realm client and the consumer together.
Rotating `data_protection_key` makes existing tickets unreadable, which signs everyone out: schedule it. Keycloak's own
signing keys live in its database and rotate inside Keycloak.

## 4. Installation and authentication

- Install the Doppler CLI (the owner uses mise:
  `D:\Toolchains\mise\installs\doppler`). Only the `secrets:*` tasks need it;
  lint, tests, builds, CI and Git never do.
- DEV: `doppler login` once, scoped to the checkout. The CLI stores the token in
  the Windows Credential Manager.
- DEMO `default`: `task secrets:token -- -Environment demo -Confirm` creates the
  one read-only stg service token with the personal login and pipes it into
  `doppler configure set token --scope <DEMO state>\default`. The token never
  appears on a command line, in a file written by the tooling, in Terraform or
  in a container. The task refuses when the scope already has one.
- `task secrets:doctor` checks the CLI, the token type per scope, that the CLI
  configuration holds references rather than tokens, and each secrets file
  (owner-only, Git-ignored or outside the repository, valid).

## 5. Tasks

| Task | Effect |
|---|---|
| `secrets:doctor [-Environment dev\|demo\|monitoring]` | Read-only checks (section 4) |
| `secrets:status [-Environment dev\|demo\|monitoring]` | Compares each file with Doppler; names only |
| `secrets:validate [-Environment dev\|demo\|monitoring]` | Schema and files, offline |
| `secrets:sync -Environment dev\|demo\|monitoring [-AcceptChanges]` | Doppler to file (section 1) |
| `secrets:migrate -Environment dev\|demo\|monitoring [-Confirm]` | File to Doppler: uploads only missing names, stops before uploading anything when Doppler holds a different value, verifies by reading back, resumes after a partial failure |
| `secrets:token -Environment demo [-Confirm]` | Creates and stores the stg service token |

Each run names one environment for changes; nothing synchronizes across
environments. `secrets-sync.json` beside each file records when it last
matched Doppler (names and times only); DEMO and DEV operations warn after
30 days without a check.

## 6. Migration (done on 2026-12-13)

1. Backups: encrypted DEV and DEMO backups, each restored into disposable
   resources and verified.
2. `task secrets:migrate -- -Environment dev` and `-Environment demo` without
   `-Confirm` showed the plan; with `-Confirm` they uploaded the five values
   to `dev` and `stg` and verified them.
3. `task secrets:token -- -Environment demo -Confirm`.
4. `task secrets:sync` for both: no change, as expected.
5. PostgreSQL and Garage containers replaced per environment after a reviewed
   plan (only those containers; same volumes), then authentication, restart,
   smoke tests and a converged plan were verified.

No value was generated or rotated. The previous files remain the
last-known-good state until a later sync replaces them.

## 7. Rotation

Rotation is a separate, owner-approved operation, never a side effect of a
sync. Change the credential where it is enforced first, then Doppler, then
`task secrets:sync -- -Environment <env> -AcceptChanges`, then recreate the
affected containers (`task demo:up`, or `task infra:replace` per container in
DEV):

- PostgreSQL: `ALTER ROLE … PASSWORD` first. The password file only
  initializes a new data directory.
- Garage application key: import the new key beside the old one, switch, then
  delete the old key.
- Garage RPC secret and admin token: single node; recreate Garage.
- SMTP URL: at the provider, then Doppler.
- Monitoring: Doppler, sync, then `task monitoring:up`; Grafana's password with `task monitoring:password -- -New`
  instead ([Monitoring](../infrastructure/monitoring.md#changing-the-configuration-or-a-credential)).

The stg service token is revoked in the Doppler dashboard (config `stg`,
Access). Then run `secrets:token` again.

## 8. Offline operation and disaster recovery

- Without Doppler, DEV and DEMO keep running and the operator tasks keep
  working from the local files. `secrets:sync` fails without writing; status
  reports the age of the last check.
- If a secrets file is lost: `task secrets:sync -- -Environment <env>`
  recreates it from Doppler. Without Doppler, use the encrypted backup of the
  state directory or the `.last-known-good` file.
- If Doppler is lost: the local files remain valid; recreate the project and
  run `secrets:migrate` from them.
- Restoring data never needs Doppler: backups hold the data, encrypted with
  the age identity, which stays outside Doppler.

## 9. Terraform boundaries

No secret is a Terraform variable, tfvars value, environment attribute or
output; the states of DEV, DEMO `default` and DEMO `verify` were checked to
hold none of the managed values. Older state backups written before the change
still contain them and stay owner-only like the state. Saved plans are written
into owner-only files and deleted. Do not rewrite state history or remove
resources by hand.

## 10. Future cloud deployment

`prd` stays empty until a production deployment exists. Such a deployment
should take the same files from the platform's own secret mount, or fetch
them on its host with a scoped service token, never through containers that
talk to Doppler or through Terraform data sources.

## 11. Rules for operators and agents

- Never print, log, paste or pass a secret value or token as a command-line
  argument. Values travel through standard input, owner-only files or process
  memory.
- Agents do not read secrets files, mounted secret directories, Terraform
  state, saved plans, Doppler secret values or the age identity unless a task
  cannot be done otherwise, and never index or upload them. `.gitignore` and
  `.graphifyignore` exclude them.
- No Doppler MCP server and no broad agent access to Doppler without the
  owner's separate approval. Tooling never touches `prd`.
- The personal Doppler login is for interactive DEV work and migrations;
  DEMO reads only with its read-only service token.
