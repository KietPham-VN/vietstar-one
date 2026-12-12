# Local development infrastructure

Phase 01 manages the development dependencies described below. Run the Rust server, Rust worker and React frontend directly on the development host using `task dev:server`, `task dev:worker` and `task dev:web`. The [gRPC development guide](grpc-development.md) covers the server and browser connection check.

## Prerequisites and setup

Use Docker Desktop in **Linux containers** mode on Windows, PowerShell 7.4 or newer (`pwsh`), Git, Rust through rustup, and mise. Linux with Docker Engine and PowerShell is also supported for infrastructure checks. You need permission to use your local Docker socket. Check `docker context show` and `docker info --format '{{.OSType}}'` before you start. The Docker Engine should be version 28.0 or newer for loopback-only Docker publishing. [Docker port publishing](https://docs.docker.com/engine/network/port-publishing/).

The repository's mise configuration pins Terraform 1.17.3, Bun 1.4.5, Buf 1.76.0, protoc 37.0 and Task 3.55.0. The Terraform root pins the Docker Engine provider `kreuzwerker/docker` 4.7.0.

```powershell
mise install
task infra:init
task infra:validate
task infra:plan
task infra:up
task infra:outputs
task infra:smoke
```

Run the commands from the repository root in a shell with the mise tools on `PATH`. If you use mise without shell activation, invoke the tasks with `mise exec -- task ...`.

The environment lives under `infra/terraform/environments/local`. Set any machine-specific overrides in an ignored `local.auto.tfvars.json` in that directory. See `local.tfvars.example` for supported switches. The following example chooses a named Docker Desktop context and moves PostgreSQL to another loopback port. Keep overrides consistent for the life of the Terraform state.

```json
{
  "docker_context": "desktop-linux",
  "postgres_port": 15433
}
```

The tasks resolve the active Docker context when you leave the connection unset. For an explicit socket use `docker_host` with a local `npipe://` or `unix://` address in place of `docker_context`. Leave insecure Docker TCP endpoints disabled. Give each additional checkout a different `name_prefix` and distinct available host ports before initial provisioning.

## Services and topology

Each service joins one dedicated bridge network. Containers, network and persistent volumes carry the project, environment and instance labels. The default prefix is `vietstar-one-local`. Docker images use explicit version tags and remain cached after teardown.

| Terraform module | Image | Host endpoint | Container endpoint | RAM limit |
| --- | --- | --- | --- | ---: |
| `postgres` | `postgres:17.12-alpine3.24` | `postgresql://127.0.0.1:15432/vietstar_one` | `postgres:5432` | 384 MiB |
| `garage` | `dxflrs/garage:v2.6.0` | `http://127.0.0.1:13900` | `garage:3900` | 192 MiB |
| `mailpit` | `axllent/mailpit:v1.34.1` | `smtp://127.0.0.1:11025`, `http://127.0.0.1:18025` | `mailpit:1025`, `mailpit:8025` | 128 MiB |
| `caddy` | `caddy:2.11.9-alpine` | `http://127.0.0.1:8080/healthz` | `<prefix>-caddy:8080` | 64 MiB |

The `network` module creates the bridge. The PostgreSQL module uses a named data volume, UTF-8, SCRAM host authentication, 64 MiB of shared buffers and a 30-connection cap. Loopback publishing lets native SQLx clients connect without exposing the database to the LAN. Set `publish_postgres` to `false` before provisioning if host database clients are unnecessary. Local SQLx migration commands require a published database port.

Garage uses separate object and metadata volumes, a 32 MiB block buffer, and fsync for both data and metadata. Its RPC and administrative listeners bind to the Garage container's own loopback. Mailpit caps stored messages at 100 and serves as a disposable development mail sink. Caddy caps CPU usage at a quarter of one core. Docker rotates logs with up to three 10 MiB segments per service and two 5 MiB segments for Caddy. Together the RAM limits total 768 MiB and leave headroom for native app processes. Where the Docker host supports swap, each container can use up to its RAM limit again in swap.

### Garage initialization

Garage 2.6.0 initializes a fresh single-node layout using its native single-node mode. On `infra:up` and `infra:apply`, the operations script waits for cluster health, checks for the existing development key and bucket, and creates missing application resources. The application key gets read and write permission on `vietstar-assets`. Bucket ownership and global bucket creation are excluded. Re-running initialization reuses the credentials and bucket.

Configure S3 clients for path-style access, region `garage` and the endpoint printed by `task infra:outputs`. Secrets are supplied separately from the ignored local credential file. The smoke test puts, reads and deletes a uniquely named object using the application key and checks that the object is gone.

### Caddy and native processes

`/healthz` works independently of any application. Set `caddy_native_routes` to `true` in the machine overrides before provisioning to use the optional proxy routes. gRPC-Web requests route by content type to Tonic-Web on 50051. `/api` and `/api/*` go to Axum on 8000. Vite on 5173 handles all other routes, including static assets and development WebSockets. Caddy preserves the request Host and manages the standard `X-Forwarded-*` headers. Tonic-Web will handle the gRPC-Web protocol and encode trailers in its response body. The proxy forwards that response and flushes streaming traffic.

On Docker Desktop, each of these upstreams uses `host.docker.internal`. Try native loopback listeners first. If your Desktop configuration requires binding to an address reachable from the Docker VM, use the narrowest reachable host address and restrict inbound connections with Windows Firewall. Keep these services off public interfaces. Use a single browser origin at the Caddy endpoint when testing upstream integration. The local proxy uses HTTP. Application session handling and HTTPS cookie settings belong to a later phase. [Docker Desktop networking](https://docs.docker.com/desktop/features/networking/).

## Operating the environment

| Command | Behavior |
| --- | --- |
| `task infra:init` | Initialize the local Terraform root using the committed lockfile. |
| `task infra:fmt` and `task infra:validate` | Format and validate Terraform. |
| `task infra:plan` | Preview changes. |
| `task infra:apply` | Apply a guarded plan, then initialize Garage. |
| `task infra:up` | Start existing tracked containers and reconcile infrastructure. |
| `task infra:status` and `task infra:logs` | Inspect project containers and recent logs. |
| `task infra:outputs` | Print local endpoints without credentials. |
| `task infra:stop` | Stop tracked containers and retain infrastructure state and data. |
| `task infra:restart` | Restart tracked containers with existing volumes. |
| `task infra:smoke` | Check database authentication and SQL, S3 object operations, SMTP and API retrieval, Caddy, Docker ownership and port bindings. |
| `task infra:destroy -- -ConfirmDestroy` | Permanently remove the managed resources, including PostgreSQL and Garage data volumes. |

The tasks serialize operations within this checkout. Review `infra:plan` before requesting an apply. The normal Taskfile apply paths reject plans that delete or replace resources and refuse collisions with pre-existing Docker resources. The plan guard also verifies tracked storage and network ownership on the selected engine. A port, container image or rendered configuration change can require replacement after initial setup. Back up the affected data and review those changes before scheduling maintenance. Direct Docker or Terraform mutations bypass the Taskfile safeguards.

### State and credentials

The first provisioning commands generate random local PostgreSQL and Garage credentials in ignored `secrets.auto.tfvars.json`. The generated file and Terraform state in the local root are plaintext secrets even though Terraform marks secret fields as sensitive. Terraform plan binaries, state copies, backups and process inspection can also reveal secrets. Restrict access to your Windows profile or project directory through its filesystem permissions. Store any backup on access-controlled storage. Avoid logging the credential output, copying secrets into tickets or including these files in CI artifacts.

Keep a matched backup of the state and the secret file. If Terraform state goes missing, pause provisioning, check the selected Docker context and recover state from the matching backup. If no suitable state backup exists, inventory and verify ownership of the existing resources before an owner-reviewed Terraform import. Reinitializing Terraform only reinstalls providers. Rotating PostgreSQL credentials on existing data requires a database password change. Editing the bootstrap variables alone cannot change the stored password.

### SQLx migrations, database backup and restore

Install the PostgreSQL-only SQLx CLI into the repository's ignored build directory. A compatible SQLx CLI on `PATH` also works.

```powershell
cargo install sqlx-cli --version 0.9.1 --no-default-features --features postgres --root target/phase01-sqlx
task db:migrate:info
task db:migrate
```

The tasks supply the local connection URL to SQLx and use `crates/database/migrations`. Phase 01 leaves this directory ready for future migrations.

```powershell
task db:backup -- -Path backups/dev.dump
task db:restore -- -Path backups/dev.dump -ConfirmRestore
```

The backup is a PostgreSQL custom-format dump from the managed container. Use a new destination file and keep dumps private. Restoring is destructive to matching database objects. Stop application writers and take a separate fresh dump before restoring. Restore into the matching local PostgreSQL environment and rerun migration status and the smoke tests afterward. Database dumps cover PostgreSQL data only. Keep a consistent copy of both Garage volumes for object-store recovery. Stop Garage before making a volume-level snapshot so its metadata and object data match.

## Troubleshooting

- **Docker unavailable** — start Docker Desktop, select Linux containers and verify the configured local context. On Linux, verify your user can access the Unix socket.
- **A port is occupied** — identify its owning process. Set an available local override before the first apply and run the plan again. Leave other projects' containers running.
- **A resource name already exists** — check the context, state and ownership labels. Restore the correct state or use a dedicated prefix and ports for your checkout.
- **Application calls through Caddy fail while health passes** — check that the optional routes are enabled and that the native processes are listening where Docker Desktop can reach them.
- **Terraform plans replacement** — inspect the configuration and Docker state before changing anything. The common operations protect against unintended replacement. For Garage, see below.

### Garage container replacement after a line-ending change

A container created from a checkout with CRLF line endings differs from the committed LF `garage.toml`, and Terraform plans `module.garage.docker_container.garage must be replaced` (ADR 0005). The configuration is otherwise identical, so the replacement is optional. Garage's data and keys are in the named volumes `vietstar-one-local-garage-meta` and `vietstar-one-local-garage-data`, which the replacement keeps (`remove_volumes = false`, volumes are separate resources). To reconcile when convenient:

1. Confirm the cause:

   ```powershell
   docker cp vietstar-one-local-garage:/etc/garage.toml $env:TEMP\garage.toml
   ```

   The copy should differ from `infra/config/garage/garage.toml` only in line endings.
2. Stop the server and anything else using the bucket. Back up anything you cannot recreate; product photographs are in the data volume.
3. Save a targeted plan and read it:

   ```powershell
   terraform -chdir=infra/terraform/environments/local plan -target=module.garage -out garage.tfplan
   ```

   It must replace only `module.garage.docker_container.garage`, with no `docker_volume` destroyed.
4. Apply that saved plan:

   ```powershell
   terraform -chdir=infra/terraform/environments/local apply garage.tfplan
   ```

   Then delete `garage.tfplan`.
5. Check the result:
   - run `task infra:smoke`;
   - start `task dev:server`;
   - open a published product photo to confirm that the existing objects are still served.

Never use `-replace` on the volumes, `terraform destroy`, or `docker volume rm` for this.
- **Lock verification fails** — format and check the pinned provider update in a branch. Run `terraform providers lock -platform=windows_amd64 -platform=linux_amd64` inside the local root and review the lockfile diff.

## CI and future environments

GitHub Actions checks Rust, Buf, TypeScript, the frontend build and Terraform. The integration job uses a dedicated disposable Linux runner with local Docker, fresh development credentials, and local state. It checks real service protocols and tests lifecycle operations and Terraform drift. It publishes no secrets or state.

Future staging and production environments should use distinct Terraform roots, locked remote state with encrypted storage and access control, and credentials managed by the deployment environment. Provision the state backend independently of managed application services. Mailpit, local HTTP and loopback port forwarding are specific to local development.
