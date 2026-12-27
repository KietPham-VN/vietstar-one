# Local development infrastructure

Phase 01 manages the development dependencies described below. Run the ASP.NET Core server, the worker and the Angular development server directly on the development host using `task dev:server`, `task dev:worker` and `task dev:web` (`ng serve` on `http://localhost:4200`, which proxies gRPC-Web, `/api`, `/media` and the crawler files to the server on port 8000). The local stack runs no Keycloak, so the server serves the public RPCs and nobody can sign in; staff sign-in and the end-to-end suite run on the [candidate stack](../deployment/candidate.md). The [gRPC development guide](grpc-development.md) covers the server and browser connection check.

## Prerequisites and setup

A new machine needs only [Task](https://taskfile.dev/installation/) and the cloned repository: `task setup` installs the rest and can be run again at any time. `task doctor` prints the same checks without installing anything. `mise.toml` turns off mise's implicit installs (`auto_install`, `exec_auto_install`, `not_found_auto_install`): otherwise, when `task` itself comes from a mise shim, mise would download every missing tool, the .NET SDK and the JDK included, before `task setup` could report what is missing. Tools are installed only by `task setup`, `task install` or `mise install`.

- **Windows.** The bootstrap (`infra/scripts/bootstrap/windows.ps1`) runs in Windows PowerShell 5.1 and installs what is missing with winget: Git, mise and Docker Desktop. winget asks you to accept each package's terms, and Docker Desktop asks for administrator approval. It adds the mise shims to your user PATH unless mise is activated in your shell. When Docker Desktop is installed but not running, `task setup` starts it (switching it to Linux containers if needed) and waits up to 240 seconds for the engine (`-DockerWaitSeconds` changes that); on the very first start, accept Docker Desktop's terms in its window. Right after winget installs Docker Desktop, Windows may ask for a restart first.
- **Linux and macOS.** The bootstrap (`infra/scripts/bootstrap/unix.sh`) installs mise for your user with its official installer. Linux supports native rootless Podman or Docker Engine. Install the runtime from your distribution packages and start its user socket or service. See the [Linux and CachyOS setup](container-runtime.md#cachyos-and-arch-linux).
- **Both.** The bootstrap updates mise when it is older than the `min_version` in `mise.toml` (older releases cannot resolve every pinned tool), trusts and installs `mise.toml` (PowerShell 7 and the .NET SDK included), then runs `infra/scripts/setup.ps1`: `task install`, Playwright's Chromium, `task infra:up`, `task infra:smoke` and `task db:migrate`, followed by the doctor report, which also checks that the .NET SDK matches the feature band `global.json` pins. With the runtime unavailable, setup installs the dependencies and reports how to bring the runtime up before provisioning. `task setup -- -SkipInfra` skips the stack and `-SkipBrowsers` skips Chromium.

- **Bun cache (Windows).** Bun links packages from its cache when the cache is on the repository's drive and copies them otherwise, and on Windows that copy fails for ng-zorro-antd's long paths (`failed to link package ... (copyfile)`). When the default cache (`%USERPROFILE%\.bun`) is on another drive, `task setup` sets the user variable `BUN_INSTALL_CACHE_DIR` to `\.cache\bun` on the repository's drive; a value you set yourself is kept.
- **Full stack.** After the local stack, `task setup` builds the candidate images, starts the candidate with Keycloak (`docs/deployment/candidate.md`), seeds the administrator `admin` (`task candidate:seed`: a synthetic first password generated into `accounts.json` in the owner-only candidate state directory; Keycloak asks for a new one at the first sign-in) and maps `candidate.vietstar.test` to 127.0.0.1 in the hosts file (Windows asks for administrator rights once). The site is then at `https://candidate.vietstar.test:18443`, with a certificate from a local CA. `-SkipFullStack` leaves all of this out, `-SkipHosts` only the hosts file.

The stack itself needs Docker Desktop in **Linux containers** mode on Windows, PowerShell 7.4 or newer (`pwsh`), Git and mise. Linux with Docker Engine or native rootless Podman is also supported. You need permission to use your local Docker socket. Check `docker context show` and `docker info --format '{{.OSType}}'` before you start. The Docker Engine should be version 28.0 or newer for loopback-only Docker publishing. [Docker port publishing](https://docs.docker.com/engine/network/port-publishing/).

The repository's mise configuration pins the .NET SDK 11.0.101 (`global.json` pins the same SDK), PowerShell 7.7.1, Terraform 1.17.3, Bun 1.4.5 (package manager and the Oxfmt check), Node.js 26.15.1 (the Angular CLI, the SSR server, Vitest and Playwright run on it), Buf 1.76.0, grpcurl and grpcui, Task 3.55.0, actionlint and ShellCheck, age, and Temurin 21 with Maven 3.9.16 for the Keycloak theme build. NuGet packages restore in locked mode from the committed `packages.lock.json` files. The Terraform root pins the Docker Engine provider `kreuzwerker/docker` 4.7.0.

```powershell
task setup            # first time on a machine: everything below plus prerequisites and migrations, then the full stack
task install          # mise install, bun install --frozen-lockfile --ignore-scripts, dotnet restore --locked-mode
task infra:init
task infra:validate
task infra:plan
task infra:up
task infra:outputs
task infra:smoke
```

Run the commands from the repository root in a shell with the mise tools on `PATH`. If you use mise without shell activation, invoke the tasks with `mise exec -- task ...`. Tasks that need a tool check for it and name the `mise` step that installs it.

`task verify` runs the CI gates locally, in the CI order: the .NET build with warnings as errors, `dotnet format` and the tests that need no database (`verify:dotnet`), the NuGet vulnerability audit (`verify:deps`, `bun scripts/ci/nuget-audit.ts`), Buf lint/build/generate with a check that the generated clients are unchanged (`verify:contracts`), the web format check, lint and type checks (`task lint:web`: `oxfmt --check`, ESLint, `tsc`), unit tests and build (`verify:web`), the Keycloak theme tests and build (`verify:theme`), and Terraform fmt/validate (`verify:infra`). The PostgreSQL suites (`task test:integration`, `task test:security`), `task test:e2e` and the infrastructure lifecycle checks need the running stack and stay separate.

The environment lives under `infra/terraform/environments/local`. Set any machine-specific overrides in an ignored `local.auto.tfvars.json` in that directory. See `local.tfvars.example` for supported switches. The following example chooses a named Docker Desktop context and moves PostgreSQL to another loopback port. Keep overrides consistent for the life of the Terraform state.

```json
{
  "docker_context": "desktop-linux",
  "postgres_port": 15433
}
```

The tasks resolve the active Docker context when Docker is selected and you leave the connection unset. [Runtime selection and state isolation](container-runtime.md#selection-and-state) also describes the Podman backend. For an explicit socket use `docker_host` with a local `npipe://` or `unix://` address in place of `docker_context`. Leave insecure Docker TCP endpoints disabled. Give each additional checkout a different `name_prefix` and distinct available host ports before initial provisioning.

## Services and topology

Each service joins one dedicated bridge network. Containers, network and persistent volumes carry the project, environment and instance labels; containers also carry their service, the owner (`terraform`) and the Docker Desktop group `vietstar-one-dev` ([Docker Desktop groups](docker-desktop-groups.md)). The default prefix is `vietstar-one-local`. Docker images use explicit version tags and remain cached after teardown.

| Terraform module | Image | Host endpoint | Container endpoint | RAM limit |
| --- | --- | --- | --- | ---: |
| `postgres` | `postgres:18.7-alpine3.24` (upgrading from 17: `docs/deployment/postgres-upgrade.md`) | `postgresql://127.0.0.1:15432/vietstar_one` | `postgres:5432` | 384 MiB |
| `garage` | `dxflrs/garage:v2.6.0` | `http://127.0.0.1:13900` | `garage:3900` | 192 MiB |
| `mailpit` | `axllent/mailpit:v1.34.1` | `smtp://127.0.0.1:11025`, `http://127.0.0.1:18025` | `mailpit:1025`, `mailpit:8025` | 128 MiB |
| `caddy` | `caddy:2.11.9-alpine` | `http://127.0.0.1:8080/healthz` | `<prefix>-caddy:8080` | 64 MiB |

The `network` module creates the bridge. The PostgreSQL module uses a named data volume, UTF-8, SCRAM host authentication, 64 MiB of shared buffers and a 30-connection cap. Loopback publishing lets the host processes and tests connect without exposing the database to the LAN. Set `publish_postgres` to `false` before provisioning if host database clients are unnecessary. The local migration commands require a published database port.

Garage uses separate object and metadata volumes, a 32 MiB block buffer, and fsync for both data and metadata. Its RPC and administrative listeners bind to the Garage container's own loopback. Mailpit caps stored messages at 100 and serves as a disposable development mail sink. Caddy caps CPU usage at a quarter of one core. Docker rotates logs with up to three 10 MiB segments per service and two 5 MiB segments for Caddy. Podman logs use journal retention. Together the RAM limits total 768 MiB and leave headroom for native app processes. Where the Docker host supports swap, each container can use up to its RAM limit again in swap.

### Garage initialization

Garage 2.6.0 initializes a fresh single-node layout using its native single-node mode. On `infra:up` and `infra:apply`, the operations script waits for cluster health, checks for the existing development key and bucket, and creates missing application resources. The application key gets read and write permission on `vietstar-assets`. Bucket ownership and global bucket creation are excluded. Re-running initialization reuses the credentials and bucket.

Configure S3 clients for path-style access, region `garage` and the endpoint printed by `task infra:outputs`. Secrets are supplied separately from the ignored local credential file. The smoke test puts, reads and deletes a uniquely named object using the application key and checks that the object is gone.

### Caddy and native processes

`/healthz` works independently of any application. The optional proxy routes (`caddy_native_routes`) were written for the Rust server and the Vite dev server: gRPC-Web by content type to port 50051, `/api`, `/api/*` and `/media/*` to port 8000, everything else to Vite on 5173. The .NET server serves native gRPC only over HTTP/2 on 50051 and gRPC-Web with the HTTP API on 8000, and the Angular dev server listens on 4200, so these routes do not fit the current applications; leave them off and use `http://localhost:4200`, whose proxy already gives the browser one origin. Caddy preserves the request Host and manages the standard `X-Forwarded-*` headers.

On Docker Desktop, each of these upstreams uses `host.docker.internal`. Try native loopback listeners first. If your Desktop configuration requires binding to an address reachable from the Docker VM, use the narrowest reachable host address and restrict inbound connections with Windows Firewall. Keep these services off public interfaces. Use a single browser origin at the Caddy endpoint when testing upstream integration. The local proxy uses HTTP. Application session handling and HTTPS cookie settings belong to a later phase. [Docker Desktop networking](https://docs.docker.com/desktop/features/networking/).

## Operating the environment

| Command | Behavior |
| --- | --- |
| `task infra:init` | Initialize the local Terraform root using the committed lockfile. |
| `task infra:fmt` and `task infra:validate` | Format and validate Terraform. |
| `task infra:plan` | Preview changes and print a summary per resource: create, update, or replace with Terraform's reason and the attributes that force it. Fails if any volume or the network would be deleted or replaced. |
| `task infra:apply` | Apply a guarded plan, then initialize Garage. Refuses any plan that deletes or replaces a resource. |
| `task infra:replace -- -Replace <address> -ConfirmReplace` | Owner-approved replacement of exactly one container (`module.{garage,caddy,mailpit,postgres}.docker_container.*`) with the same volume mounts. See the Garage section below. |
| `task infra:up` | Start existing tracked containers and reconcile infrastructure. |
| `task infra:status` and `task infra:logs` | Inspect project containers and recent logs. |
| `task infra:outputs` | Print local endpoints without credentials. |
| `task infra:stop` | Stop tracked containers and retain infrastructure state and data. |
| `task infra:restart` | Restart tracked containers with existing volumes. |
| `task infra:smoke` | Check database authentication and SQL, S3 object operations, SMTP and API retrieval, Caddy, Docker ownership and port bindings. |
| `task infra:destroy` | Refuses while the PostgreSQL and Garage data volumes exist: they carry `lifecycle { prevent_destroy = true }`. Use `task infra:stop` to stop the stack and keep the data. Deleting the data is an owner-only procedure in [Backup and recovery](backup-and-recovery.md#removing-the-local-stack-and-its-data). |
| `task db:backup`, `task db:restore:verify`, `task infra:garage:backup`, `task infra:garage:restore:verify` | Backups and isolated restore checks, see [Backup and recovery](backup-and-recovery.md). |

The tasks serialize operations within this checkout. Review `infra:plan` before requesting an apply. The normal Taskfile apply paths reject plans that delete or replace resources and refuse collisions with pre-existing Docker resources; a planned container replacement is recognised as such (the existing container must be the one Terraform tracks) instead of being reported as a name collision. The plan guard also verifies tracked storage and network ownership on the selected engine. A port, container image or rendered configuration change can require replacement after initial setup. Back up the affected data and review those changes before scheduling maintenance. Direct Docker or Terraform mutations bypass the Taskfile safeguards.

### State and credentials

The first provisioning commands generate random local PostgreSQL and Garage credentials in the ignored, owner-only `secrets.json` (Doppler config `dev` holds the same values; `task secrets:sync -- -Environment dev` recreates the file, see [Secrets management](../security/secrets-management.md)). Terraform never reads it: before each plan the operator script writes one owner-only directory per container under `mounted-secrets/` and passes only their paths, and PostgreSQL and Garage read their files from `/run/secrets` (`POSTGRES_PASSWORD_FILE`, `GARAGE_RPC_SECRET_FILE`, `GARAGE_ADMIN_TOKEN_FILE`). A file from before Phase 05.4, `secrets.auto.tfvars.json`, is renamed once. State backups written before that change, plan binaries, backups and process inspection can still reveal secrets. The operator script creates the secrets file owner-only and, before every operation and after Terraform writes, restricts the secrets file, state, state backups and plan files to the current user (on Windows an ACL with inheritance disabled and one FullControl rule for you; elsewhere mode 0600). Plans are written into an empty owner-only file and removed afterwards. This keeps other local users out; it does not hide the files from a machine administrator, who can take ownership. Also restrict access to your Windows profile or project directory through its filesystem permissions. Store any backup on access-controlled storage. Avoid logging the credential output, copying secrets into tickets or including these files in CI artifacts.

Keep a matched backup of the state and the secret file. If Terraform state goes missing, pause provisioning, check the selected Docker context and recover state from the matching backup. If no suitable state backup exists, inventory and verify ownership of the existing resources before an owner-reviewed Terraform import. Reinitializing Terraform only reinstalls providers. Rotating PostgreSQL credentials on existing data requires a database password change: the password file only initializes a new data directory (rotation steps in [Secrets management](../security/secrets-management.md#7-rotation)).

### Which database a task uses

Every task that acts on a database prints its target (host, port and database name, never credentials) before it changes anything.

- `db:*` and `infra:*` tasks always use the PostgreSQL of the local Terraform stack. If `DATABASE_URL` is set in the shell they ignore it and print a warning.
- The application tasks (`dev:server`, `dev:worker`, `outbox:*`, `iam:*`) use `DATABASE_URL` when the shell sets it, otherwise the local stack, and print `Database target: <host>:<port>/<database> (<source>)` on stderr.
- `test:integration` and `test:security` use `VIETSTAR_TEST_DATABASE_URL`, otherwise the local `postgres` maintenance database, and create a separate database per test.

Check the printed target, especially when other projects run PostgreSQL on nearby ports.

### Migrations

The schema changes only through forward-only EF Core migrations in `src/Vietstar.Migrations`, applied by the release migration command `vietstar-admin migrate`, never at application start-up. On an empty database the first migration, `LegacyBaseline`, replays the 11 SQL files of the retired Rust release (`src/Vietstar.Migrations/Legacy`). A database that only the Rust release migrated is refused: migrate it first with a release from before `RetireRustCompatibility`, or recreate it.

```powershell
task db:migrate:info
task db:migrate
```

The tasks run `dotnet run --project src/Vietstar.Admin -- migrate|migrate-status` from this checkout and supply the local connection URL through the environment.

### Database and object-store backups

[Backup and recovery](backup-and-recovery.md) covers PostgreSQL dumps, verified restores into disposable databases, the destructive restore and its safeguards, Garage backups and their isolated recovery test, and the consistent combined snapshot.

## Troubleshooting

- **Docker unavailable** — start Docker Desktop, select Linux containers and verify the configured local context. On Linux, verify your user can access the Unix socket.
- **A port is occupied** — identify its owning process. Set an available local override before the first apply and run the plan again. Leave other projects' containers running.
- **A resource name already exists** — check the context, state and ownership labels. Restore the correct state or use a dedicated prefix and ports for your checkout.
- **Application calls through Caddy fail while health passes** — check that the optional routes are enabled and that the native processes are listening where Docker Desktop can reach them.
- **Terraform plans replacement** — inspect the configuration and Docker state before changing anything. The common operations protect against unintended replacement. For Garage, see below.

### Garage container replacement after a line-ending change

A container created from a checkout with CRLF line endings differs from the committed LF `garage.toml`, and `task infra:plan` reports `replace module.garage.docker_container.garage (reason: replace_because_cannot_update; forced by: upload)` (ADR 0005). The configuration is otherwise identical, so the replacement is optional. Garage's data and keys are in the named volumes `vietstar-one-local-garage-meta` and `vietstar-one-local-garage-data`. The replacement keeps them: the container sets `remove_volumes = false`, the volumes are separate resources with `prevent_destroy`, and the wrapper refuses a plan that touches any volume. Reconciling requires owner approval. When approved:

1. Confirm the cause:

   ```powershell
   docker cp vietstar-one-local-garage:/etc/garage.toml $env:TEMP\garage.toml
   ```

   The copy should differ from `infra/config/garage/garage.toml` only in line endings. `task infra:plan` must list this replacement as its only change.
2. Stop the server, the worker and anything else using the bucket. Take a Garage backup and verify it on isolated resources (`task infra:garage:backup` and `task infra:garage:restore:verify`, see [Backup and recovery](backup-and-recovery.md)).
3. Replace the container through the wrapper:

   ```powershell
   task infra:replace -- -Replace module.garage.docker_container.garage -ConfirmReplace
   ```

   The wrapper pins the Docker endpoint, holds the operation lock, checks container, volume and network ownership, plans with `-replace` for that address only, and refuses the plan if it changes anything else, deletes a volume or the network, or changes the container's volume mounts. It then starts the stack and re-runs the Garage initialization.
4. Check the result:
   - run `task infra:plan` (expect no changes) and `task infra:smoke`;
   - start `task dev:server`;
   - open a published product photo to confirm that the existing objects are still served.

Never use `-replace` on the volumes, raw `terraform apply`, `terraform destroy`, or `docker volume rm` for this.
- **Lock verification fails** — format and check the pinned provider update in a branch. Run `terraform providers lock -platform=windows_amd64 -platform=linux_amd64` inside the local root and review the lockfile diff.

## CI and future environments

GitHub Actions checks the .NET build and tests, the NuGet vulnerability audit, Buf, the Angular application and the Keycloak theme, and Terraform ([CI pipeline](ci-pipeline.md)). The integration job uses a dedicated disposable Linux runner with local Docker, fresh development credentials, and local state. It checks real service protocols, takes a database dump and a Garage backup, verifies both by restoring into disposable resources (including the `0600` file mode), and tests lifecycle operations and Terraform drift through both raw Terraform and `task infra:plan`. It publishes no secrets, backups or state.

Future staging and production environments should use distinct Terraform roots, locked remote state with encrypted storage and access control, and credentials managed by the deployment environment. Provision the state backend independently of managed application services. Mailpit, local HTTP and loopback port forwarding are specific to local development.
