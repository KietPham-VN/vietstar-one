# DEMO deployment runbook

The DEMO is a production-configured Vietstar One instance running on the
owner's Windows laptop. It is reachable only inside the tailnet, at
`https://<device>.<tailnet>.ts.net`. Design and rationale are in
[ADR 0006](../adr/0006-self-hosted-demo-deployment.md).

DEMO runs a release of the .NET, Angular and Keycloak stack: three images,
`<repo>-backend`, `<repo>-web` and `<repo>-keycloak`, named together as
`<repo>:<tag>`. The release workflow publishes them as
`ghcr.io/kietpham-vn/vietstar-one-{backend,web,keycloak}:sha-<commit>`;
`task demo:image-build` builds them locally as
`vietstar-one-{backend,web,keycloak}:local-<commit>`. Published images are
deployed by digest. The Rust and React release that DEMO ran until
2026-12-13 is history (`213da57`); the [cutover](cutover.md) records how
DEMO moved, without its data, to the new stack.

```
tailnet device ──HTTPS──▶ Tailscale Serve (Windows client, :443)
                            │ http://127.0.0.1:18090
                            ▼
                         Caddy  vietstar-one-demo-caddy  (alias server for the back-channel)
                            │  gRPC-Web, /api, /media, robots → live slot's server (app:8001 or app:8002)
                            │  /auth/realms, /auth/resources  → keycloak:8080
                            │  everything else                → live slot's renderer (web-blue or web-green)
                            ▼
      pod vietstar-one-demo-app  (alias app; shared network namespace)
        ├─ vietstar-one-demo-server-blue / -green  (API, media; S3 on 127.0.0.1:3900)
        └─ vietstar-one-demo-garage                (S3 photographs)
      vietstar-one-demo-web-blue / -green  (Angular server-side renderer)
      vietstar-one-demo-keycloak   (sign-in, accounts; realm vietstar)
      vietstar-one-demo-worker     (outbox, Keycloak provisioning)
      vietstar-one-demo-postgres   (application and keycloak databases)
```

Releases are deployed blue-green: two slots, one live, the other validating
the next release or holding the previous one for an instant rollback. A slot
switch changes a file Caddy reads on every request, so it neither restarts nor
reloads Caddy. See [Blue-green deployment](blue-green.md).

All commands are Taskfile tasks. Options follow `--`, for example
`task demo:status -- -Instance verify`. The default instance is the real demo.

## Prerequisites

- A container runtime ([container runtime](#container-runtime)): Docker Desktop with the Linux engine 28 or newer
  on Windows, rootless Podman 6.2.1 or newer on Linux, or Docker Engine 28 or newer on Linux. Terraform 1.17.3,
  Task, PowerShell 7.4+.
- The Tailscale client, signed in, with MagicDNS and HTTPS
  certificates enabled for the tailnet.
- An age identity for sealed backups (`task backup:keygen`, once). The
  identity stays in `~/.config/vietstar-one/`.
- To pull release images: the runtime signed in to GHCR (next section).

## Container runtime

`demo:init` chooses the engine of a new instance and records it in `<state directory>/<instance>/runtime.json`
(ADR 0017): Docker Desktop on Windows, rootless Podman on Linux, Docker Engine on Linux when
`VIETSTAR_CONTAINER_RUNTIME=docker` is set or a Docker host or context is configured. Every later task uses the
recorded engine; `VIETSTAR_CONTAINER_RUNTIME` naming the other one is refused, because each engine has its own
volumes and the instance's Terraform state describes one engine's objects. An instance that has settings or
Terraform state and no record was initialized before the record existed and keeps running on Docker; on a host
without Docker it is refused, never moved to Podman (if it was created on Podman and its `runtime.json` was lost,
restore that file from the backup of the state directory). The secrets file is no such evidence: `task
secrets:sync` writes it before the first `demo:init`, so an instance with nothing else is new and `init` chooses
its engine. When an instance has no record and both engines hold objects labelled with
its prefix, every task refuses to guess until `VIETSTAR_CONTAINER_RUNTIME` names the engine that holds its data.
Moving an instance to another engine is not supported yet: a restore checks the staged Garage metadata with the
destination instance's own Garage key, which a new instance does not share, and no procedure that carries the
source credentials over has been tested.

On Podman, Terraform receives the provider attributes that Podman's compatibility API reads back (bind mounts as
`volumes`, journald logs, the expanded capability set). On both engines the smoke test then compares every container
the Terraform state declares with the engine's view of it (`demo/hardening.ps1`):

- **Declared containers are running** fails when one is missing or not running; this covers the worker, Garage,
  the standby slot and a test mailbox, which the HTTP checks do not reach. `task demo:smoke` requires all of
  them. A deploy or a rollback requires its destination slot and the shared services only, and reports the slot it
  leaves as degraded ([blue-green](blue-green.md#what-each-smoke-test-requires)).
- **Effective container hardening** fails on a privileged container, an added capability or a port on an
  undeclared address in any container. The capability restriction (Podman: a non-empty bounding set; Docker:
  `CapDrop` without `ALL`), `no-new-privileges`, a read-only root filesystem and the user are checked where the
  configuration declares them: the pod, Keycloak, the servers, the worker, the renderers and the tunnel connector.
  PostgreSQL, Garage, Caddy and the test mailbox declare none of these, so a passing smoke test does not mean they
  have them.
- A different memory limit or log driver is reported as a warning only.

An instance that init has not finished keeps the engine it was given: `runtime.json` is written before the
Terraform workspace, the secrets and the settings. `remove-instance` inspects the whole engine first and deletes nothing when an object is
named like the instance without its labels, carries its label with another purpose, or when a container outside it
joins one of its namespaces, mounts one of its volumes or is attached to its network. It keeps the private state
until the Terraform workspace is gone, so a failed removal can be repeated. Reboot recovery of a Podman instance and
the monitoring stack on Podman are not set up yet.

### Engine ownership

The runtime record names a family, Docker or Podman, not an engine: two Docker contexts reach two engines with the
same record. What ties an instance to one engine is its Terraform state, which records the IDs of the network and
the containers it created. Before an action changes anything, the selected engine must know at least one of those
IDs; the endpoint's name plays no part, so two aliases of one engine both pass. Volumes are known by name only,
which another engine can repeat, so they never count.

| Class | Actions | Engine the state proves | Other engine of an unrecorded instance cannot be asked |
|---|---|---|---|
| read | `validate`, `plan`, `status`, `outputs`, `logs`, `history`, `migrate-status`, `smoke`, `image-build`, `tailscale-*` | not required: they show what the selected engine has | warning |
| new | `init` of an instance that does not exist, or has nothing but its synchronized secrets | nothing to compare | warning |
| persist | `init` of an existing instance: it rewrites the settings, and may write the runtime record or new credentials | required first | allowed only with the proof |
| change | `up`, `deploy`, `cleanup`, `stop`, `start`, `restart`, `backup`, `restore-verify`, `bootstrap-admin`, `recover-admin` | required | allowed only with the proof |
| recovery | `rollback` | required | allowed only with the proof |
| destructive | `remove-instance`, `restore`, `postgres-upgrade`, `postgres-rollback` | required, besides their own confirmations | allowed only with the proof |

The Tailscale actions change the host's Tailscale and no engine object, so they count as read. An action that is
added later and not classified counts as a change. The proof needs only the selected engine and the Terraform
state, so a host with one runtime is never asked to install or start the other. An instance without a runtime
record whose other engine is installed but does not answer is the one case where the choice of engine is a guess:
read actions continue with a warning, and every other action continues only when the state proves the selected
engine. Without a state to prove it (an instance that was initialized and never provisioned), set
`VIETSTAR_CONTAINER_RUNTIME` to the engine that holds the instance; an explicit choice is not questioned, but the
proof from the state still applies.

An engine that cannot list its objects is refused, never read as empty. When the selected engine holds none of the
state's objects, the action stops and names the endpoint:

- **Another engine holds the instance** (another Docker context or `DOCKER_HOST`): select that engine and repeat.
- **The engine was replaced or reset and the objects are gone for good**: repeat with `-ConfirmEngineReplaced`,
  only after checking that no other engine holds the volumes, because the instance's state is the only record of
  where they were. There are two separate ways on, not steps of one procedure:
  - To keep the instance, `task demo:up -- -ConfirmEngineReplaced` creates it again, empty, on the selected
    engine from the private state that is still there; restore a backup afterwards (`task demo:restore`).
  - To dispose of a verification instance, `task demo:remove-instance -- -ConfirmRemove -ConfirmEngineReplaced`
    forgets its workspace and deletes its private state, settings and credentials included; nothing can be
    brought up from it afterwards.

`remove-instance` writes each object it deleted to `removal.json` in the private state, so a removal that failed
half way resumes on the same engine and is still refused on another. Labels are not proof of ownership: another
engine's instance of the same name carries the same ones. So engine objects are deleted only on the engine the
state proves:

| Terraform state of the instance | Selected engine | `remove-instance` |
|---|---|---|
| records objects | knows one of their IDs | removes the instance |
| records objects | knows none; some are not in the removal record | refuses |
| records objects | knows none; all are in the removal record; holds nothing under the instance's labels | finishes: workspace, then private state |
| records objects | knows none; all are in the removal record; holds objects under the instance's labels | refuses |
| none (no workspace, an empty state, or a state that records only volumes) | holds nothing under the instance's labels | finishes: an instance that was never provisioned, or a removal interrupted before its last step |
| none | holds objects under the instance's labels | refuses |
| any | cannot list its objects | refuses |

Volumes are recorded by name, which every engine's instance of that name shares, so a state with nothing but
volumes (a first `up` that stopped at the network) proves no engine: `init` and `up` continue on it as on an
instance without state, and removal treats it as the "none" rows.

A refusal deletes nothing and keeps the private state. `-ConfirmEngineReplaced` turns each refusal but the last
into a removal of what the selected engine holds under the instance's labels, after the same preflight; use it
only after inspecting those objects.

Behind rootless Podman's port forwarding every request reaches Caddy from Caddy's own address, not from the network
gateway as on Docker. The edge trusts the peer of the engine the instance records
([Proxy trust and client addresses](#proxy-trust-and-client-addresses)). An instance that was applied on Podman
before this was fixed ([finding D7](../audits/demo-container-runtime.md#findings)) still trusts the gateway: all its
visitors share one address, and so one lead-submission limit, until the owner applies it again (`task demo:up`,
which replaces the Caddy container). No forged address is believed in the meantime. Until then `task demo:deploy`
on that instance is refused before its backup, because its plan would change the shared Caddy container, which a
deploy never does. For the same reason `task demo:rollback` to a standby is refused before it moves traffic, and
`task demo:cleanup` does not remove the standby. `task demo:up` applies the live slot only, so a standby slot is
removed with it: the first deploy afterwards has no instant rollback target until it completes. An instance on Docker is not affected.

## Pull access to GHCR (owner, once)

Release images are private packages. Sign the instance's runtime in with a token that can only
read packages. Never paste the token into chat, a file in the repository, or a
command-line argument.

1. On GitHub: **Settings → Developer settings → Personal access tokens →
   Tokens (classic) → Generate new token**. Select only the `read:packages`
   scope and set an expiry (90 days, for example). Fine-grained tokens cannot
   read GHCR packages of a personal account.
2. In PowerShell, read the token without echoing it and pass it on stdin:

   ```powershell
   $token = Read-Host -AsSecureString 'GHCR read:packages token'
   [Net.NetworkCredential]::new('', $token).Password | docker login ghcr.io --username KietPham-VN --password-stdin
   Remove-Variable token
   ```

   Docker Desktop keeps the credential in the Windows Credential Manager.
   With rootless Podman, keep the credential outside the runtime directory, which is a tmpfs cleared at every
   reboot: `podman login ghcr.io --username KietPham-VN --authfile ~/.config/containers/auth.json` asks for the
   token without echoing it, and Podman reads that file when the runtime directory has none.
3. Check that it works: `docker pull ghcr.io/kietpham-vn/vietstar-one-backend:sha-<commit>` (or `podman pull`).

Revoke the token on GitHub when it is no longer needed.

## First deployment

1. **Choose the release.** A **Release images** workflow run on `main`
   publishes `ghcr.io/kietpham-vn/vietstar-one-{backend,web,keycloak}:sha-<commit>`
   (its `release-<sha>-<image>` artifacts, kept 90 days, hold `release.json`
   and the SBOMs). Deploy it as `ghcr.io/kietpham-vn/vietstar-one:sha-<commit>`;
   the script pulls the three images and records their digests. To deploy
   the checked-out commit without the workflow, run `task demo:image-build`
   and use the `vietstar-one:local-<commit>` it prints.
2. **Materialize the credentials** from Doppler config `stg` (names only are
   printed; see `docs/security/secrets-management.md`). Besides the
   PostgreSQL and Garage credentials, the stack needs `KEYCLOAK_DB_PASSWORD`,
   `OIDC_CLIENT_SECRET`, `KEYCLOAK_PROVISIONER_SECRET` (64 lowercase hex
   characters each) and `DATA_PROTECTION_KEY` (32 random bytes, base64).
   The host needs the read-only service token of that config once
   (`task secrets:token -- -Environment demo -Confirm`):

   ```powershell
   task secrets:sync -- -Environment demo
   ```

   On a new host this creates the instance's state directory
   (`<state directory>/default`), owner-only, and writes the secrets file
   into it; nothing has to be created by hand. A directory that is already
   there is left as it is and must be the operator's alone (on Linux mode
   `700`; the task names `chmod 700` otherwise). Repeating the task changes
   nothing while the file matches Doppler.
3. **Initialize** (detects the MagicDNS name, chooses and records the
   [container runtime](#container-runtime), writes the settings):

   ```powershell
   task demo:init
   ```

   The defaults are subnet `172.31.250.0/24`, origin port `18090` and the
   public URL `https://<this device>.<tailnet>.ts.net`. Override them with
   `-Subnet`, `-HttpPort` or `-PublicUrl` if they collide. `init` keeps the
   synchronized secrets file as it is and never generates credentials for the
   real DEMO over it; it refuses to generate credentials while DEMO volumes
   exist without their secrets file. The synchronized secrets do not decide
   the runtime: a Linux host with rootless Podman gets Podman, with or
   without `VIETSTAR_CONTAINER_RUNTIME=podman`, and Docker Desktop on Windows
   gets Docker.
4. **Deploy.** This provisions everything, applies migrations, starts the
   services and runs the smoke test:

   ```powershell
   task demo:deploy -- -Image ghcr.io/kietpham-vn/vietstar-one:sha-<commit>
   ```

   If a step of the first deployment stops, see
   [Retrying an interrupted first deployment](#retrying-an-interrupted-first-deployment).

5. **Create the first administrator**: the application account and its
   Keycloak user. Without a password, Keycloak emails a set-password link
   (this needs the SMTP relay of the secrets file). With `-PasswordStdin`,
   the line on standard input is a temporary password that Keycloak replaces
   at the first sign-in; it never passes through arguments:

   ```powershell
   Read-Host -MaskInput 'Temporary password' | task demo:bootstrap-admin -- -Username <name> -Email <address> -PasswordStdin
   ```

   `-PasswordStdin` sends no email, so it also works without a mail relay.
   For an administrator that already exists (a lost password, or a bootstrap
   whose email failed), `recover-admin` signs the account out everywhere,
   makes it a global administrator again and sets a new temporary password:

   ```powershell
   Read-Host -MaskInput 'Temporary password' | task demo:recover-admin -- -Username <name> -PasswordStdin -ConfirmRecover
   ```

6. **Publish to the tailnet** (private HTTPS, persistent across reboots), then
   check it:

   ```powershell
   task demo:tailscale:serve
   ```

   ```powershell
   task demo:tailscale:doctor
   ```

7. Sign in at `https://<device>.<tailnet>.ts.net/login`. Check from a second
   device with the [Tailscale checklist](tailscale.md#second-device-checklist).

### Retrying an interrupted first deployment

Every step can be run again; none needs an edit in the state directory, and none removes a volume or replaces a
credential. One state is not covered: when the first deployment stopped after Caddy was created and Caddy has
since run and exited (a host restart, for example) while a slot's containers do not exist yet, the repeated
deploy asks for `task demo:start` and `demo:start` stops at the missing containers. No task gets past it;
it is recorded for the deployment-state follow-up.

| Stopped | What is there | Next |
|---|---|---|
| `secrets:sync` | Possibly the empty owner-only state directory; the secrets file is written in one step or not at all | Run `task secrets:sync -- -Environment demo` again |
| `demo:init`, at any point | The runtime record first, then the Terraform workspace, then the settings; the secrets file is untouched | Run `task demo:init` again: it keeps the recorded runtime and the credentials and writes what is missing |
| `demo:deploy`, before the release was recorded: while pulling the images, creating the network, the volumes, PostgreSQL and Garage, migrating, or creating the remaining containers | `slots.json` names slot blue; the settings name no release; the volumes and containers that Terraform created are in its state | Run the same `task demo:deploy -- -Image <release>` again: it runs the first deployment again on what is there. Terraform creates only what is missing, the migrations that were applied are skipped, and the history gets its entry at the end |
| `demo:deploy`, after the release was recorded: the routing check, the health wait or the smoke test failed | Every container exists and the settings name the release, but the history has no entry | Fix the cause, then `task demo:up` repeats the health checks and the smoke test (`task demo:smoke` alone does too). A `demo:deploy` is from now on a blue-green deploy into slot green, and records itself in the history |

When Terraform was killed between creating an object and writing its state, the next plan stops with
"already exists but is not in this instance's state": the wrapper never adopts an object it cannot prove it
created. Inspect the named object on the instance's engine; a volume or container that the interrupted run just
created is empty and can be removed there by hand, after which the deploy is repeated. `init` refuses to generate
new credentials while volumes of the instance exist without their secrets file, so a retry cannot leave PostgreSQL
or Garage with a password that no longer matches their data.

## Everyday operations

| Task | What it does |
|---|---|
| `demo:status` | Containers, health, memory and CPU |
| `demo:logs -- [-Service server] [-Tail 200]` | Recent logs with the instance's generated secrets, URL passwords, bearer tokens, session cookies and password/secret/token assignments masked (best effort: review before sharing) |
| `demo:stop` / `demo:start` / `demo:restart` | Ordered stop/start; data volumes are untouched; DEV is not affected. `demo:start` also starts the containers Terraform declared outside the service order (the verification mailbox, the tunnel connector), and `demo:stop` stops them. Both say so and go on without a standby that the saved slot state names but whose containers no longer exist (a removal that was stopped before it saved the state); the next `demo:up` drops it from the state. After a stop of every container (a power loss): `demo:start`, then `demo:up` if the configuration is to be applied again |
| `demo:smoke` | Routing, security headers, exposure, health (through the loopback origin) |
| `demo:plan` | Terraform preview; refuses volume/network deletion |
| `demo:outputs` | Names and endpoints without credentials |
| `demo:history` | Deployments and rollbacks, oldest first: time (UTC), action, release and revision, then for the entries that record them the status, slot, recovery outcome, live slot, standby health, report, backup name and, for an automatic rollback, the release that failed ([blue-green](blue-green.md#reports-history-and-notifications)) |
| `demo:cleanup -- [-Force]` | Remove the standby slot after its retention (or now) and unused release images |
| `demo:migrate-status -- [-Image release]` | Compare the schema with a release's migrations |
| `demo:image-build` | Build the three release images of the checked-out commit locally |
| `demo:tailscale:status` | Serve/Funnel mappings (peer names omitted) |

Actions that change an instance (`init`, `up`, `deploy`, `rollback`, `cleanup`, `stop`, `start`, `restart`, `backup`, `restore`, `restore-verify`, `smoke`, `bootstrap-admin`, `recover-admin`, `remove-instance` and the Tailscale Serve and Funnel changes) hold an exclusive lock, `<state directory>/<instance>.lock`, for their whole run. A second one for the same instance stops at once with "Another DEMO operation is running"; wait for the first to finish. The operating system releases the lock when the process exits, also after a crash, so there is nothing to clean up. Read-only actions (`status`, `logs`, `outputs`, `history`, `plan`, `migrate-status`, the Tailscale checks) do not wait for it, and `plan` relies on the Terraform state lock.

`task demo:up` applies the saved slot state in full: it replaces the live slot in place and removes every other
slot. Without `-Image` the release is the one the live slot runs, as `slots.json` records it; where the settings
name another one (a switch that was interrupted, a reconcile whose worker did not follow) it says so and records
the live slot's release in the settings. With `-Image` naming another release than the live slot runs, it stops
and changes nothing unless `-Force` is given: that replaces the live release in place without a backup and without
validation before it takes traffic, which is for a release that changes a shared container
([blue-green](blue-green.md)); every other release goes out with `task demo:deploy`. A live slot whose release
stays keeps its standing. Before it changes anything it asks the engine about Caddy, so that it never removes a slot that may be serving:

| The engine says | What `demo:up` does |
|---|---|
| there is no saved slot state and no slot container (first deployment, or an instance from before blue-green) | continues |
| there is no saved slot state, but slot containers exist; or `slots.json` is empty or damaged | stops and changes nothing: the record of a blue-green instance was lost, and it is not an instance from before blue-green. Restore `slots.json` from a copy of the state directory (owner decision). `demo:deploy`, `demo:rollback` and `demo:cleanup` stop the same way and no longer suggest `-ConfirmSlotConversion`; `demo:stop`, `demo:start`, `demo:backup` and the logs of a slot's own services stop too. `demo:status` says that the slots are unknown and still lists the containers, and `task demo:logs -- -Service <postgres, garage, keycloak, worker, caddy>` (or without `-Service`: the shared services) reads the logs without the slot state |
| Caddy does not exist | continues: nothing serves, and `demo:up` is what creates it. If the routing file Caddy would read names another slot than the saved state (an interrupted switch, or files changed by hand), it stops and changes nothing; `task demo:up -- -Force` applies the saved state regardless (owner decision on the real DEMO) |
| Caddy exists but does not run (`created`, `exited`, `stopped`) | stops and changes nothing, with `-Force` too (except a Caddy that a first deployment created and never started, on an instance with one slot and no history: that is as if Caddy did not exist, and the repeated deploy finishes it): Terraform plans no change for a container that is at rest, so `demo:up` could not route through it. `task demo:start` first, then repeat; the routing is then read from Caddy |
| Caddy runs and shows the slot the state names | continues |
| Caddy runs and shows another slot | the state follows the routing and `demo:up` stops, as before a deploy ([blue-green](blue-green.md#after-an-interrupted-switch)). For a slot the state does not hold it changes nothing; `task demo:up -- -Force` applies the saved state over it (owner decision) |
| Caddy runs but its routing cannot be read or names no slot; Caddy is restarting, paused or in another state; the engine does not answer | stops with "Which slot serves the live origin is unknown" and changes nothing: `task demo:status`, `task demo:logs -- -Service caddy`, repair the edge or the engine and repeat. Stopping the instance to get past it is the owner's decision |

`demo:up` writes `slots.json` before it applies it: one slot, with the release it is about to apply. That record
is what a first deployment that did not finish is recognised by. When `demo:up` fails behind it (a plan or an
apply, the wait for PostgreSQL, the migrations, the routing, the smoke test; a kill leaves the same), the record
names what was asked for, not what runs. `task demo:status` then shows the live slot with the release that was
being applied and lists the containers that do run. It warns that the settings name another release only while
they do: the full apply records the release there, so after a failure behind it (the routing, the smoke test)
there is no warning, and the message of the failed `demo:up` is what says where it stopped. A standby that the
record no longer names keeps running only when the failure came before the full apply, which removes it; until
the next `demo:up` does, `demo:stop` and `demo:start` still stop and start it, as they do every container of
the instance.
Nothing acts on such a record unchecked:

- `task demo:up` again completes it: without `-Image` it applies the recorded release, at whichever step the
  first one failed. `task demo:up -- -Image <the release that still runs> -Force` goes back instead.
- `task demo:deploy` and `task demo:rollback` stop before they change anything where their plan would also
  change the live slot, and otherwise move traffic only after the other slot passed its validation.
- `task demo:cleanup` removes nothing that the record does not name.

`task demo:deploy` asks the engine in the same way whether the instance was provisioned: an engine that does not
answer stops the deploy and is never read as a first deployment. Where the engine says that the pod does not exist,
the deploy creates the stack only as a first deployment (one slot and no history). On an instance that has deployed
before it stops, because creating the stack again takes no backup, checks no migration and removes the standby:
`task demo:up` is the action for that, and the owner's decision.

`task demo:status` ends with what Caddy serves (`Routing`), read through its mount, and warns when the saved slot
state names another live slot; `unknown` means that Caddy could not be asked. It also warns when the settings name
another release than the live slot runs (the worker may still run that one), and says "nothing is deployed yet" for
an instance that was only initialized.

Terraform's working data for the DEMO root (backend location, selected workspace, providers) lives in `<state directory>/terraform-data`, next to the state it points at, not in the repository's `.terraform` folder. A run with another `VIETSTAR_DEMO_STATE_DIR` (CI, a test) therefore cannot redirect later runs to a different state; the script re-initializes the data folder whenever the backend it records is not this state directory's. The `.terraform` folder in `infra/terraform/environments/demo` is no longer used by the script.

### State directory

The state directory holds every instance's settings, generated secrets,
Terraform state, deployment history and the credential files the containers
mount. On the owner's laptop it is `D:\State\vietstar-one\demo`, set by the
user-scope environment variable `VIETSTAR_DEMO_STATE_DIR` (without it the
script uses `~/.local/state/vietstar-one/demo`). Docker Desktop shares `D:`
but not `C:`, so the mounted credential files must live on `D:`. A terminal
opened before the variable was set does not have it in its environment, so
the script reads the variable from the user scope when the process lacks it.

To move it (no DEMO operation may run meanwhile):

1. Check that `<old>\default.lock` and `<old>\verify.lock` are free and no
   `demo.ps1` or `terraform` process is running.
2. Create the new directory owner-only with `New-PrivateDirectory` from
   `infra/scripts/lib/private-files.ps1` (its parent too, when the parent's ACL
   is broader than a user profile's), then copy with ACLs:
   `robocopy <old> <new> /E /COPY:DATS /DCOPY:DAT /XF *.lock`. Compare file
   hashes and access rules of every item before going on.
3. With `VIETSTAR_DEMO_STATE_DIR` pointing at the new directory, run
   `task demo:plan -- -Instance <name>` for each instance. The script
   re-initializes the Terraform backend for the new location and rewrites
   `secret-directories.tfvars.json`; the plan then changes only the server's
   and worker's `mounts`. Terraform calls that an in-place update, but Docker
   cannot change a container's mounts: recreate both containers instead
   (owner approval; they are stateless and no volume is touched). The wrapper
   has no replace option, so plan and apply this one change with Terraform
   directly, using the same inputs the wrapper passes (keep the quotes:
   PowerShell splits unquoted arguments that contain dots):

   ```powershell
   $i = 'default'; $state = "$env:VIETSTAR_DEMO_STATE_DIR\$i"; $plan = "$state\migrate.tfplan"
   $env:TF_DATA_DIR = "$env:VIETSTAR_DEMO_STATE_DIR\terraform-data"; $env:TF_WORKSPACE = $i
   terraform -chdir=infra/terraform/environments/demo plan -input=false -out="$plan" `
     "-var-file=$state\settings.tfvars.json" `
     "-var-file=$state\secret-directories.tfvars.json" '-var=docker_context=' `
     "-var=docker_host=$(docker context inspect --format '{{.Endpoints.docker.Host}}')" `
     '-replace=module.backend.docker_container.server' '-replace=module.backend.docker_container.worker'
   terraform -chdir=infra/terraform/environments/demo show "$plan"   # 2 to add, 0 to change, 2 to destroy
   terraform -chdir=infra/terraform/environments/demo apply "$plan"; Remove-Item "$plan"
   Remove-Item Env:TF_DATA_DIR, Env:TF_WORKSPACE
   ```

   Then run `task demo:smoke -- -Instance <name>` and `task demo:plan --
   -Instance <name>` (expect no changes).
4. Set the variable at user scope:
   `[Environment]::SetEnvironmentVariable('VIETSTAR_DEMO_STATE_DIR', '<new>', 'User')`.
5. Keep the old directory as a backup (it is still owner-only) until the
   smoke tests pass on every instance; remove it only as an explicit owner
   decision. Put `MOVED.txt` into it, created owner-only (`New-PrivateFile`),
   whose first line is the new location: every action run against the old
   directory then stops with "was moved to", so nothing deploys from stale
   state.

### Upgrading

```powershell
task demo:deploy -- -Image ghcr.io/kietpham-vn/vietstar-one:sha-<new commit>
```

The deploy refuses mutable tags (`latest`), releases that do not recognise
the database's migrations and, without `-ConfirmContract`, releases whose
migrations contract the schema. A release that also changes a shared container
is refused before anything changes. Before it migrates, it takes a sealed backup.
Migrations are forward-only. The new release starts in the idle slot, is
validated on the loopback preview origin, then receives the traffic without an
interruption; a failure before or after the switch leaves or returns the
traffic to the previous release. Details, options and reports:
[Blue-green deployment](blue-green.md).

### Rolling back

```powershell
task demo:rollback
```

```powershell
task demo:rollback -- -Image <release>
```

Rollback changes code only. While the previous release's slot is kept (60
minutes by default), it switches back at once (a slot kept after a failed deploy is not one:
[standby eligibility](blue-green.md#standby-eligibility)); later it redeploys that release
into the idle slot, unless its last deploy or rollback failed after going live: such a release is passed over
and named, and the rollback stops when no other is left ([rollback](blue-green.md#rollback); `-Image` redeploys
it regardless, and so does `-Force` when an earlier deploy of it stood: a release that never stood is not in
the history's choice, so name it with `-Image`). It succeeds only if the older release knows every migration
already applied, or every one it does not know is an expansion. A contraction,
or a migration the live release cannot classify, refuses the rollback. In that
case, deploy a fixed newer release, or (owner decision) restore the pre-deploy
backup with `demo:restore`, losing changes made since.

## Backups and restore

```powershell
task demo:backup
```

```powershell
task demo:restore-verify -- -Path backups/demo/vietstar-one-demo/<stamp>.tar.age
```

```powershell
task demo:restore -- -Path <backup> -ConfirmRestore
```

A PostgreSQL major-version upgrade (`task demo:postgres-upgrade`) and its rollback build on the same backup and
restore: see `docs/deployment/postgres-upgrade.md`.

- `backup` writes `database.dump`, `keycloak.dump` (Keycloak's database:
  accounts, credentials, the realm), the Garage metadata snapshot and data,
  and `manifest.json` (checksums, release, latest migration, object
  inventory). Accounts span both databases, so they are dumped one right
  after the other; restore both from the same backup. It seals
  everything into `backups/demo/<prefix>/<stamp>-<label>.tar.age` with a
  `.sha256`. The plaintext working copy that the same run created is then
  removed. Without age recipients the backup stays as plaintext, with a
  warning.
- `restore-verify` decrypts into a temporary owner-only directory and
  restores into disposable PostgreSQL and Garage containers on an internal
  network. It compares migrations and every object's SHA-256 with the
  manifest and checks that the deployed release (or `-Image`) can run on the
  restored schema: `vietstar-admin migrate-status` must find every applied
  migration with its checksum, and `migrate` must apply the pending ones.
  It then removes everything it created. Use it to test every backup you
  rely on.
- `restore` replaces the instance's database and objects. It requires
  `-ConfirmRestore` and is an owner decision for the real demo. In order:
  1. The backup must be a DEMO backup (its manifest names a DEMO instance;
     development backups are refused) with matching checksums.
  2. It is staged exactly like `restore-verify`. An incompatible backup, for
     example one from a newer release, is refused before anything stops.
  3. A pre-restore backup is taken and staged too.
  4. Caddy, the worker and the server stop; the database is restored in one
     transaction; the deployed release applies its pending migrations; the
     Garage volumes are replaced; everything starts and the smoke test runs.
- When `restore` fails:
  - before the database is replaced, it restarts the previous service, but
    only after the database fingerprint (latest migration and every table's
    row count) and the object inventory match what they were;
  - after the database is replaced, or when that proof fails, the
    application stays stopped (fail closed). The message names the verified
    pre-restore backup and the command that restores it. Nothing is rolled
    back automatically.
  - Verification instances accept `VIETSTAR_DEMO_RESTORE_FAULT=after-stop` or
    `after-database` to rehearse both paths; the real demo ignores it.
- Measured on the verification instance:
  - a 0.65 MiB backup took 3–7 s;
  - verification took 6 s;
  - a full restore took 21 s, including its pre-restore backup.
- Copy sealed backups off the laptop (another disk or cloud storage). The
  laptop is a single point of failure. Keep the age identity separately from
  the backups.

## Credentials in containers

The server and the worker read their credentials from files, not from
environment variables: before every plan `demo.ps1` writes
`mounted-secrets/server/` (`database_url`, `s3_access_key_id`,
`s3_secret_access_key` and, when email is configured, `smtp_url`) and
`mounted-secrets/worker/` (`database_url`) inside the instance's owner-only
state directory, and Terraform mounts each directory read-only at
`/run/secrets`. The processes take the `<NAME>_FILE` form of each setting, so
`docker inspect` shows file paths, not values; the smoke test checks that no
generated secret appears in either container's environment.

Limits:

- Anyone who administers Docker on the laptop can still read the files
  (`docker exec`, `docker cp`, the mount source). Docker access is
  administrator access; this hides credentials from inspection output, logs
  and support bundles, not from an administrator.
- PostgreSQL and Garage read their password, RPC secret and admin token the
  same way (`mounted-secrets/postgres/`, `mounted-secrets/garage/`), since
  2026-12-13 also in DEV. Terraform gets only the directory paths.
- One-off operator commands (`migrate`, `bootstrap-admin`, restore checks)
  pass `DATABASE_URL` by name to a short-lived container.
- A running container keeps the values it started with. After changing a
  credential, redeploy so the containers are recreated. The `default`
  instance's secrets file comes from Doppler config `stg`
  ([Secrets management](../security/secrets-management.md)); `verify` keeps
  local credentials.

## Proxy trust and client addresses

The lead form's limit counts requests per client address, a session records the address it was opened from
(`identity_sessions.client_ip`), and Keycloak records it with its events.
The address must therefore come from a hop that can be trusted:

1. A tailnet device connects to Tailscale Serve on this machine. Serve
   terminates TLS and replaces any `X-Forwarded-For` with the device's
   tailnet address. Serve is the hop that establishes the client address.
2. Serve connects to the loopback port `127.0.0.1:<http_port>`. The engine's
   port forwarder passes the connection on. Which peer Caddy then sees
   depends on the engine (table below).
3. Caddy reads `X-Forwarded-For` only from that one peer and takes its last
   untrusted entry (`trusted_proxies static <peer>/32`,
   `trusted_proxies_strict`). It replaces the header with exactly that one
   address and removes `Forwarded`, `X-Real-IP` and every `Tailscale-*`
   header. For every other peer the client is the peer, whatever it sent.
4. The server reads `X-Forwarded-For` only when the direct peer is Caddy
   (`VIETSTAR_TRUSTED_PROXIES` lists Caddy alone), and so does Keycloak
   (`KC_PROXY_TRUSTED_ADDRESSES`). Any other container on the network, such
   as the worker, is itself the client.

| Engine | Peer Caddy sees for the loopback port | Trusted at the edge | Evidence |
| --- | --- | --- | --- |
| Docker Desktop, Docker Engine | The network gateway (`.1`): the port forwarder | The gateway | Real logins on Docker Desktop ([ADR 0006](../adr/0006-self-hosted-demo-deployment.md#edge-proxies-and-production-settings)); `task test:proxy:client-ip` in CI |
| Rootless Podman (`rootlessport`, the default for bridge networks) | Caddy's own address (`.10`): a connection from this machine is rewritten to it | Caddy's own address | `task test:proxy:client-ip` on Podman 6.2.1 |

Terraform derives the peer from the instance's recorded engine and its own
addresses (`modules/caddy`, output `published_port_peer`); nothing names a
host address or a private range. Why that one peer is enough:

- The port is published on `127.0.0.1` only, so the forwarder passes on
  connections of local processes alone: Serve, and anything else running on
  this machine (see below).
- On Docker no container holds the gateway's address. On Podman no other
  container holds Caddy's address, and Caddy's network namespace has no other
  process; the health check reaches Caddy on `127.0.0.1`, which is not
  trusted. Other containers reach neither the gateway's nor the host's
  loopback port (measured on Podman: connection refused).
- A wrong guess fails safe: if an engine delivers the connections from
  another address, Caddy trusts nobody, all clients share that address and
  its limits, and no client can name itself.
  `task test:proxy:client-ip` fails on such an engine in its first case.

What breaks the argument, and must not be done without reviewing it:
publishing the port on another address than loopback (rootlessport keeps a
remote client's own address only when it can, and otherwise rewrites it to
the trusted one); Podman's experimental `rootless_port_forwarder="pasta"`,
which Podman documents as keeping the original source address; rootful Podman
and rootless Docker, which were not measured. For such an engine, measure the
peer (`task test:proxy:client-ip` reports it) and set `edge_forwarders` in
the instance's `settings.tfvars.json` to that single address.

`edge_forwarders` is the whole list of trusted peers, not an addition: an
instance that also runs a connector with a fixed address names the engine's
peer and the connector. The plan refuses anything that could widen the trust
(`environments/demo/tests/edge_forwarders.tftest.hcl`):

- Each entry is one IPv4 host of the instance's subnet written `a.b.c.d/32`.
  A wider prefix (`/31`, the subnet's `/24`, `10.0.0.0/8`, `0.0.0.0/0`), a
  bare address, a host name, blank text, an address outside the subnet and
  the subnet's network and broadcast addresses are refused.
- IPv6 is refused, `/128` included: the instance network is an IPv4 `/24`
  and every peer of the edge is on it. Clients may still be IPv6: their
  address arrives in `X-Forwarded-For`, not as a peer.
- At most two entries, each once: the engine's port forwarder and one
  connector are every peer a documented path has.
- An empty list is refused. Leaving the variable out (null) derives the
  engine's peer; there is no setting that trusts nobody, because every client
  would then share one address and one lead limit.
- The derived peer needs the network's gateway (Docker) or Caddy's fixed
  address (Podman); both come from the subnet. If either were missing the
  plan fails (a null cannot be rendered) instead of trusting another peer.

The edge reads the client from `X-Forwarded-For` alone. `Forwarded`,
`X-Real-IP`, `CF-Connecting-IP`, `True-Client-IP` and the like name nobody,
from any peer; the first two are also removed before the upstream, the others
pass through unread (the server and Keycloak read `X-Forwarded-For` only).

Tailscale identity headers are never forwarded and never used to sign
anyone in. DEMO renders `infra/config/caddy/Caddyfile.candidate.tftpl`
(`environments/demo/main.tf`). `task test:proxy` renders that template and tests
the client-address trust and header stripping above; `task test:proxy:candidate`
tests its routes and private Keycloak paths, and `task test:proxy:fallback` the
page a browser gets when an upstream is down. The server side is
`Forwarded_addresses_are_read_only_from_trusted_proxies` in
`tests/Vietstar.Hosts.Tests` (the Rust test it replaces is in history at
`213da57`).

Who can claim which address:

- **Remote attacker** (a tailnet device, and anyone on the internet while
  [Funnel](tailscale.md#funnel-public-internet) is on, as it is since the
  owner enabled it): reaches Caddy only through Tailscale. Serve overwrites
  the header; that was tested for tailnet devices, not yet through Funnel. A tailnet device cannot claim another address, and
  both the address and the account limits apply.
- **Local process on this machine**, under any local account: it can call
  the loopback port directly and claim any address, so it can avoid the
  per-address limits. The per-account limits do not depend on the address
  and still apply. Caddy cannot tell Serve's loopback connections from other
  loopback connections, so the host is inside the trust boundary, on every
  engine.
- **Host or Docker administrator**: controls everything, including container
  environments, volumes, Terraform state and the server itself. Nothing here
  protects against them.

The Cloudflare Tunnel stays disabled. A tunnel would reach Caddy
from its own container, not through the loopback port, so Caddy would ignore
its `X-Forwarded-For`; enabling one needs this trust configuration reviewed
first ([Cloudflare Tunnel](cloudflare-tunnel.md#before-enabling-owner)).

Still to verify on the real host (owner):

- A request through Tailscale Serve from a second tailnet device, on the
  engine the DEMO runs on: sign in, then compare the newest
  `identity_sessions.client_ip` with that device's tailnet address
  ([second-device checklist](tailscale.md#second-device-checklist)). On
  Podman this has only been tested with a stand-in for Serve.
- The same through Funnel while it is on: Tailscale documents no
  `X-Forwarded-For` for Serve or Funnel, so which address a public visitor
  arrives with is known only from such a request.
- The Cloudflare path, when the tunnel is enabled.

## Moving catalog content from DEV

Nothing is copied automatically. DEV users, sessions, audit records and test
data never belong in the DEMO.

**Recommended for a small catalog: re-enter it through the DEMO admin.**
Create the products and upload the photographs again. The application
validates, resizes and stores everything itself, and the actions are audited
under the DEMO administrator.

**Bulk copy of product text (owner-run; not automated, and not exercised
against the real demo).**

1. `task demo:backup`. Keep the backup until the result is checked.
2. Export the rows from DEV as CSV, into a Git-ignored path:

   ```powershell
   docker exec vietstar-one-local-postgres psql -U <dev user> -d vietstar_one -X -c "\copy (select * from catalog_products where archived_at is null) to stdout with csv header" > backups/catalog-products.csv
   ```

3. Load the file into a staging table in the DEMO database:

   ```sql
   create table staging_products (like catalog_products)
   ```

   Then `\copy staging_products from stdin with csv header`, piping the file
   through `docker exec -i vietstar-one-demo-postgres psql ...`.
4. Insert the rows, replacing `created_by` and `updated_by` with the DEMO
   administrator's ID:

   ```sql
   insert into catalog_products select ... from staging_products on conflict do nothing
   ```

   Then drop the staging table.
5. Photographs cannot be copied by SQL, because their object keys live in
   Garage. Upload them through the admin.
6. Check the result with `task demo:smoke` and in the browser.

## Verification instances

A verification instance is a complete DEMO copy with its own prefix, network,
volumes, state and credentials. Use one to try a release, a backup, a restore
or an infrastructure change without touching the real demo.

```powershell
task demo:init -- -Instance verify -TestMailboxPort 18092
```

```powershell
task demo:up -- -Instance verify -Image <release>
```

```powershell
task demo:tailscale:serve -- -Instance verify
```

```powershell
task demo:remove-instance -- -Instance verify -ConfirmRemove
```

`demo:up` uses `https://<device>.<tailnet>.ts.net:8443` and origin port
18091. `demo:tailscale:serve` publishes on tailnet port 8443.
`demo:remove-instance` deletes the instance's containers, volumes, network
and private state; it refuses the real demo.

`-TestMailboxPort` adds a private Mailpit, `<prefix>-mailpit`. Keycloak then
sends its set-password, verification and reset mail to it, and the inbox is
at `http://127.0.0.1:18092` (loopback only). A verification instance
generates its own Keycloak and BFF credentials at `init`; the real demo
never runs a mailbox and takes its credentials from Doppler.

Playwright against an instance:

```powershell
$env:E2E_BASE_URL = 'https://<device>.<tailnet>.ts.net:8443'
$env:MAILPIT_URL = 'http://127.0.0.1:18092'
task test:e2e
```

`E2E_ADMIN_IDENTIFIER` and `E2E_ADMIN_PASSWORD` must also be set in the
process environment for the run.

## Resource budget

The configured limits (owner decisions of 2026-12-15, 2896 MiB, and of
2026-12-22, the edge from 64 to 96 MiB and from 0.25 to 1.0 CPU) and the idle
usage measured on the verification instance after a restart, 2026-12-15:

| Container | Limit (MiB) | Idle |
|---|---|---|
| server | 1024 | 56 MiB |
| keycloak | 768 | 431 MiB |
| postgres | 384 | 48 MiB |
| web | 256 | 24 MiB |
| worker | 192 | 33 MiB |
| garage | 192 | 20 MiB |
| caddy | 96 | 13 MiB |
| pod (pause) | 16 | <1 MiB |
| **total** | **2928** | **~625 MiB** |

During a blue-green deploy and the standby's retention a second server and
renderer run: up to 1280 MiB more in limits, 4208 MiB in all
([Blue-green deployment](blue-green.md#resources)).

The edge's budget is `caddy_cpus` and `caddy_memory` in
`infra/terraform/environments/demo/variables.tf`. Their defaults are the
laptop's; a host with two cores sets `"caddy_cpus": "0.5"` in the instance's
`settings.tfvars.json`
([capacity report](../audits/application-capacity-report.md)). A changed
budget takes effect when the owner applies it, which recreates the edge
container (a few seconds without the site).

Keycloak's JVM takes most of the idle memory; its limit is the one tested
for the candidate. The server's limit leaves room for its two concurrent
photograph jobs. Each decodes up to 50 MP, about 300 MiB with resize
buffers. Peak figures under load are in the Phase 05.6 benchmark
(`docs/plans/phase-05.6-migration-progress.md`). Docker Desktop's VM has
about 7.9 GiB on this laptop.

## Troubleshooting

- **`demo:deploy` cannot pull.** Sign Docker in to GHCR (see above), and
  check that the release workflow published all three images for the commit.
- **Sign-in shows `provider_unavailable`.** Keycloak is not serving the realm
  yet (first start imports it) or is down: `task demo:logs -- -Service keycloak`.
- **The server restarts in a loop.** Run `task demo:logs -- -Service server`.
  Configuration errors are reported on start, for example a missing setting.
- **The tailnet URL does not answer.**
  1. Run `task demo:tailscale:doctor`.
  2. Check that Docker Desktop is running and that you are signed in to
     Windows (see [Windows host](windows-host.md)).
  3. Check that the laptop is not asleep.
- **421 Misdirected Request.** The request's host is not the instance's
  public host. Use the exact `ts.net` name.
- **Untrusted Origin (`permission denied`).** The page was opened through a
  different origin than `VIETSTAR_PUBLIC_URL`. Run `demo:init -- -PublicUrl`
  again with the right URL, then `demo:up`.
