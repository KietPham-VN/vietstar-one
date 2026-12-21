# Migration candidate stack (Phase 05.6)

The candidate runs the .NET backend, the Angular renderer and Keycloak together, production-configured, on this
machine. It exists to verify the migration end to end (OIDC sign-in through Caddy, uploads to Garage, back-channel
logout, account disable) before any cutover. It shares nothing with DEV (`environments/local`) or DEMO
(`environments/demo`): the prefix, network, volumes, ports, Terraform state and credentials are its own, and every
credential is synthetic, generated on this machine. Nothing comes from Doppler.

```text
browser ── https://candidate.vietstar.test:18443 ── vietstar-candidate-tls      172.31.252.11  Caddy, internal CA (stands in for Tailscale Serve)
                                         │ X-Forwarded-For = peer
                                      vietstar-candidate-caddy    172.31.252.10  edge (Caddyfile.candidate.tftpl), alias server
                     ┌───────────────────┼──────────────────────────┐
     gRPC-Web, /api, /media, sitemaps    │ /auth/realms, /auth/resources        everything else
                     │                   │                          │
   pod vietstar-candidate-app 172.31.252.20       vietstar-candidate-keycloak   vietstar-candidate-web-blue
     ├ vietstar-candidate-server-blue (:8001, :50051)  (/auth, theme JAR)        (Angular SSR :4000)
     └ vietstar-candidate-garage (S3 on 127.0.0.1:3900)
   vietstar-candidate-worker (outbox, Keycloak provisioning)
   vietstar-candidate-postgres (databases vietstar_candidate and keycloak)
   vietstar-candidate-mailpit (Keycloak mail; web UI http://127.0.0.1:18026)
```

- The edge trusts `X-Forwarded-For` only from the TLS front; the server and Keycloak trust only the edge.
- The issuer is public (`https://candidate.vietstar.test:18443/auth/realms/vietstar`). The server and worker reach discovery,
  tokens, keys and the Admin REST API at `http://keycloak:8080/auth/` (Keycloak runs with
  `hostname-backchannel-dynamic`). Keycloak calls back-channel logout at `http://server:8000/api/auth/backchannel-logout`:
  the edge holds the alias `server` and forwards that path alone to the server, as in DEMO.
- The candidate runs one deployment slot, `blue`, with the DEMO's edge template and slot layout
  ([Blue-green deployment](blue-green.md)); it never switches. `-Service server` and `-Service web` name its containers.
- The realm is imported from `infra/keycloak/realm/vietstar.json` on first start, with the `VIETSTAR_*` placeholders
  filled in an owner-only file; an existing realm is never overwritten.
- Keycloak hashes with Argon2id at the legacy parameters (memory 19456 KiB, 2 iterations, parallelism 1).

## Operating it

```powershell
task candidate:build     # three images tagged local-<commit>
task candidate:up        # network, PostgreSQL, Garage, migrations, then everything else
task candidate:seed      # administrator 'admin', first password generated into <state>/accounts.json (task setup runs it)
"<temporary password>" | task candidate:bootstrap-admin -- -Username admin -Email admin@example.test
"<password>" | pwsh -File infra/scripts/candidate.ps1 e2e-admin -Username e2e.admin -Email e2e.admin@example.test
task candidate:status
task candidate:logs -- -Service server
task candidate:stop      # task candidate:start brings it back
task candidate:backup    # both databases and the bucket, sealed with age
task candidate:restore-verify -- -Path <backup>.tar.age
task candidate:remove -- -Confirm
```

### A second, named instance

`-Instance <name>` (lower-case letters and digits; or `$env:VIETSTAR_CANDIDATE_INSTANCE` for the `task candidate:*`
tasks) operates a separate stack beside the shared one, for work that must not disturb it, such as a performance
measurement (`docs/infrastructure/application-development.md`, Performance baseline):

```powershell
pwsh -File infra/scripts/candidate.ps1 build -Instance bench
pwsh -File infra/scripts/candidate.ps1 up -Instance bench        # https://bench.candidate.vietstar.test:18444
pwsh -File infra/scripts/candidate.ps1 seed -Instance bench
pwsh -File infra/scripts/candidate.ps1 remove -Instance bench -Confirm
```

A named instance has its own containers (`vietstar-candidate-<name>-*`), network (172.31.253.0/24), volumes,
synthetic secrets, images list and Terraform state (the state directory with `-<name>` appended), and the ports 18444
(HTTPS), 11027 (SMTP) and 18027 (mailbox). The ports and the subnet are the same for every name, so one named
instance runs at a time. Every action, `remove` and `status` included, selects containers by the instance's own label
(`io.vietstar-one.instance`), so the shared candidate and a named instance never act on each other.

In CI the `images` job builds the three images once; `web-e2e` loads them and runs
`candidate.ps1 build -Prebuilt`, which records `vietstar-{backend,web,keycloak}:local-ci` instead of building again.

To run the Playwright suite against it, as CI does:

```powershell
$env:E2E_BASE_URL = 'https://candidate.vietstar.test:18443'
$env:E2E_IGNORE_HTTPS_ERRORS = '1'
$env:E2E_HOST_RESOLVER_RULES = 'MAP candidate.vietstar.test 127.0.0.1'
$env:MAILPIT_URL = 'http://127.0.0.1:18026'
$env:E2E_ADMIN_IDENTIFIER = 'e2e.admin'
bash scripts/ci/e2e.sh
```

`scripts/ci/e2e.sh` gives the E2E administrator a new random password for each run, on standard input only, through
`candidate.ps1 e2e-admin`. On an empty database (a new stack, or one recreated with `remove` and `up`) it creates
the administrator. On a stack that kept its database it resets that account to the run's password and signs it out
everywhere, then waits until the worker has delivered that sign-out to Keycloak, so it cannot end the session the
suite signs in with next; it fails if that sign-out ends up dead or skipped in the outbox. No password is stored between runs, so a surviving local file can never disagree with a recreated
database. When another administrator exists (for example `admin` from `candidate:seed`) and `e2e.admin` does not,
`e2e-admin` stops and says so: set `E2E_ADMIN_IDENTIFIER` to that administrator, or recreate the stack. It acts on the
candidate only and never touches DEV or DEMO credentials.

## Backup and restore verification

`backup` writes, into a new owner-only directory under `backups/` in the state directory, the application database
(including the Data Protection keys and the external-identity links) and Keycloak's database (realm, users,
credentials) as `pg_dump` archives, plus a consistent Garage snapshot (metadata snapshot and data blocks), with a
manifest of checksums, the latest migration, the realm-as-code checksum and the bucket inventory. It refuses to finish
when objects change during the run. The directory is sealed with age for the candidate's own synthetic identity
(`backup-identity.txt` in the state directory, created on first use) and the plaintext copy is removed. The owner's
backup identity is never read or used.

`restore-verify` opens a backup into the state directory, restores both databases into a disposable PostgreSQL and the
snapshot into a disposable Garage on an internal network, and checks: the latest migration and the Data Protection
keys; that the realm exists and is enabled; that every external-identity link names a Keycloak account of the realm
with the same `vietstar_user_id`; that the candidate's backend image recognises every migration with none pending
(`vietstar-admin migrate-status`); that the candidate's Keycloak image starts on the restored Keycloak database and
serves the realm's OpenID configuration with the backed-up issuer; and that every object's key, size and SHA-256 match.
`-PostgresImage <image>` restores into another local PostgreSQL image instead of the pinned one, to evaluate an
upgrade (for example `postgres:18`). The disposable resources and the
opened copy are removed afterwards; the candidate is never modified. Restoring into the running candidate is not
provided: it holds synthetic data only, and DEMO keeps its own restore procedure.

The public host is `candidate.vietstar.test` (a reserved test domain), not `localhost`: in production the server refuses
loopback origins, `*.localhost` included, and the candidate keeps that rule. No host setting changes: only clients map
the name to 127.0.0.1, for example `curl --resolve candidate.vietstar.test:18443:127.0.0.1` or Chromium's
`--host-resolver-rules="MAP candidate.vietstar.test 127.0.0.1"` (the Playwright run sets it). Containers never resolve
it; they use the internal aliases. The certificate comes from the TLS front's internal CA, recreated with the
container; `scripts/ci/e2e.sh` checks it against that CA (`--cacert`, read from the container), Playwright accepts it explicitly (`ignoreHTTPSErrors`). The test mailbox shows Keycloak's mail (activation, password reset).

Private files live in `$VIETSTAR_CANDIDATE_STATE_DIR` or, when it is not set, in a `candidate` directory next to the
DEMO state directory (`VIETSTAR_DEMO_STATE_DIR`, e.g. `D:\State\vietstar-one\candidate`), owner-only:
`secrets.json` (the synthetic credentials), `mounted-secrets/` (the files the containers read at `/run/secrets`),
`images.json`, the Terraform state and its data directory. `remove` deletes the containers, volumes, network and state;
the synthetic secrets stay so a new stack can reuse them.
