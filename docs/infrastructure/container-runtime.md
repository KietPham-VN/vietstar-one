# Local container runtimes

DEV tasks provision PostgreSQL, Garage, Mailpit and Caddy. Run the native .NET and Angular hosts on top of DEV, or run
the candidate for Keycloak sign-in, the worker, and Angular SSR. Terraform owns the local infrastructure on both
runtimes. See [local development](local-development.md) and [the candidate runbook](../deployment/candidate.md).

## CachyOS and Arch Linux

Install the missing system prerequisites with the distribution package manager. On an existing machine, run only the
package command for prerequisites you need.

```sh
sudo pacman -S --needed git curl podman netavark aardvark-dns passt
systemctl --user enable --now podman.socket
podman info --format '{{.Host.Security.Rootless}} {{.Host.NetworkBackend}}'
podman --remote --url "unix://$XDG_RUNTIME_DIR/podman/podman.sock" info --format '{{.Host.Security.Rootless}} {{.Host.NetworkBackend}}'
```

Expect `true netavark` from both commands. A standard rootless installation needs subordinate UID and GID ranges for your user and
working `newuidmap` and `newgidmap` tools. If Podman reports a missing mapping, have the system administrator allocate
non-overlapping ranges in `/etc/subuid` and `/etc/subgid` and follow the distribution's Podman migration guidance.
The systemd socket activates the API service on demand for the logged-in user.
[Podman API service](https://docs.podman.io/en/stable/markdown/podman-system-service.1.html).

Install [Task](https://taskfile.dev/installation/) 3.55 or newer and use mise 2026.12.0 or newer. `task setup` can install
mise for the current user and installs the repository pins. Use these commands from a Bash, Zsh, Fish or PowerShell
terminal with Task on PATH. The `mise exec` prefix works without editing shell startup files.

```text
task setup -- -SkipFullStack
mise exec -- task doctor
mise exec -- task dev:server
mise exec -- task dev:web
```

Start the last two commands in separate terminals. Open `http://localhost:4200`. On Linux with both runtimes present,
prefix a command with `env VIETSTAR_CONTAINER_RUNTIME=podman` or set the variable in your development terminal.

For the candidate, map `candidate.vietstar.test` to `127.0.0.1` in the host resolver. On a standard Linux workstation
this requires a one-time administrator edit with `sudoedit /etc/hosts`. `task doctor` reports a missing or conflicting
mapping and the state of `podman.socket`, and prints the command for each
([differences between the operating systems](local-development.md#differences-between-the-operating-systems)).
Then run `mise exec -- task setup -- -SkipHosts` and visit `https://candidate.vietstar.test:18443`. Playwright can map the hostname without changing the host
using `E2E_HOST_RESOLVER_RULES`. See the candidate runbook for the local CA and authentication.

Playwright supplies a fallback Linux browser build on Arch. Run `task setup -- -SkipBrowsers` when browser tests are
outside your workflow. If the fallback fails to launch, inspect its shared-library dependencies with `ldd` and use
the Arch package manager for the missing libraries. An installed Chrome or Edge can be selected with
`E2E_BROWSER_CHANNEL`. Playwright officially lists Debian and Ubuntu Linux releases.
[Playwright system requirements](https://playwright.dev/docs/intro#system-requirements).

The fallback browser draws letters with the host's libraries, so its screenshots differ from the approved pictures of
the reference gallery. `task test:visual` and `task verify:web` therefore compare them in the pinned Playwright
container on Arch and CachyOS. See [Layout checks](#layout-checks).

## Windows Docker Desktop and Linux Docker Engine

On Windows, install Git and [Task](https://taskfile.dev/installation/). From PowerShell, run:

```powershell
task setup
mise exec -- task doctor
mise exec -- task dev:server
mise exec -- task dev:web
```

Run the native hosts in separate terminals. On first setup, winget installs missing prerequisites and Docker Desktop
may require Windows approval or a restart. Accept Docker Desktop's terms and keep it in Linux container mode.
`-SkipInfra` leaves the runtime and stacks out of setup. `-SkipFullStack` leaves out the candidate. `-SkipHosts`
leaves hostname resolution to the developer.

For Linux Docker Engine, install Engine 28 or newer using the distribution's instructions and give your user access to
the local socket or rootless Docker context. Run the same Task commands. On macOS, Docker Desktop remains the
auto selection.

## Layout checks

`task test:visual`, the last step of `task verify:web`, builds the reference gallery on the host and then runs
`infra/scripts/visual-tests.ps1`, which decides where the layout rules and the approved pictures
([screen patterns](../design/screen-patterns.md#layout-checks)) are checked.

| Host | Where the checks run |
| --- | --- |
| Ubuntu, Debian and distributions built on them (`ID` or `ID_LIKE` in `/etc/os-release`), CI | Natively, with the Chromium that Playwright installs. |
| Any other Linux distribution (verified on CachyOS; a host that enforces SELinux, such as Fedora, is not verified) | In the `playwright` image pinned by digest in `infra/config/images.json`, on the selected runtime: rootless Podman first, then Docker. |
| Windows and macOS | Natively. The approved pictures are for Linux, so these systems compare only with pictures of their own. |

The image is Playwright's Ubuntu 24.04 image of the same version as `@playwright/test` in `apps/web/package.json`
(`task test:scripts` checks that the two match), so it has the browser build, fonts and libraries the approved pictures
were taken with. Change both together; CI scans the pinned image with Grype (`monitoring-images`,
[dependency advisories](../security/dependency-advisories.md)), so a new pin must pass that scan. The first run pulls
the image, about 2.6 GB. The configuration that decides a
picture (viewport, device scale factor 1, locale, time zone, reduced motion, the application's own fonts) is in
`apps/web/e2e` and is the same in the container, natively and in CI.

The container gets the checkout read-only, so a run cannot change an approved picture, and `apps/web/e2e/test-results`
writable for the expected, actual and difference pictures and the candidates. It has no network and no published
port, drops every capability and runs the test runner from the host's `node_modules` with the image's Node. Run
`task install` first. With rootless Podman or rootless Docker the results belong to the calling user; with a rootful
Docker Engine the container runs as that user.

```text
task test:visual                                       # the whole suite
task test:visual -- -g leads                           # some of it: the arguments go to Playwright
env VIETSTAR_VISUAL_TESTS=container task test:visual   # the container on any Linux host
env VIETSTAR_VISUAL_TESTS=native task test:visual      # the host's browser, whatever the distribution
```

`VIETSTAR_CONTAINER_RUNTIME` selects the runtime as for the other tasks. When the distribution has no Playwright
profile and no runtime answers, the layout rules still run natively and the approved pictures are not compared: the
task prints `APPROVED PICTURES NOT COMPARED` with the reason before and after the run. That is not a pass: the script exits with code 3, so the task fails, even when every layout rule held.
Start the runtime and run it again before relying on the result. With `VIETSTAR_VISUAL_TESTS=container` a missing
runtime fails the task before anything runs.

## Selection and state

| Setting | Behavior |
| --- | --- |
| Unset or `auto` | On Linux, use the single runtime with existing state. If both states exist, select explicitly. For a fresh environment, probe rootless Podman first and use Docker if Podman is unavailable. A configured Docker host or context on a fresh environment selects Docker. On Windows and macOS, use Docker. DEMO instances record their runtime at init instead ([DEMO runbook](../deployment/demo.md#container-runtime)). |
| `docker` | Require a working Docker CLI and a local Unix socket or named pipe for a Linux engine. |
| `podman` | Require a native Linux rootless Podman 6.2.1 or newer and its matching compatibility API through the user's Unix socket. |

DEV uses `infra/terraform/environments/local/terraform.tfstate` with Docker and
`infra/terraform/environments/local/.podman/terraform.tfstate` with Podman. Podman's generated files, operation lock
and Terraform data directory are under `.podman`. The ignored `local.auto.tfvars.json` still supplies DEV settings
such as ports and a resource prefix. Its Docker connection settings apply to Docker selection. The candidate uses
its existing state base and instance suffix, with `-podman` appended for Podman. Use the wrappers to select the
backend. An existing Docker DEV checkout can run `task infra:init` after upgrading to initialize the explicit
default backend in place.

To switch, stop your current DEV stack using that runtime's `task infra:stop`. Use that same runtime for
`task candidate:stop` if the candidate is running. Select the other runtime explicitly, then run `task infra:up`
or setup. DEV exposes the same loopback ports on each runtime by default. Set different ports in a separate checkout
only when running stacks side by side. Preserve the source volumes and state.

To move data, make a PostgreSQL and Garage backup using the source runtime and verify both with disposable restores.
Use the existing [backup and recovery procedures](backup-and-recovery.md) with the target explicitly selected. Keep
source credentials available for the restore procedure described there. Roll back a runtime switch by stopping the
new stack and starting the original with its prior runtime, state and volumes. Any post-switch writes require a
fresh backup and a deliberate data reconciliation before reverting. Terraform state describes resources in a single
engine's store and stays with that engine.

## Podman runtime discovery

Discovery runs the Podman CLI only: `podman --remote=false info` for the local engine, then
`podman --remote --url unix://$XDG_RUNTIME_DIR/podman/podman.sock info` for the user's API socket. It compares the two
answers and calls no other client. A host policy that confines another program, such as an AppArmor profile that
denies `/usr/bin/curl` the user socket, leaves discovery unaffected. On such a host `curl --unix-socket` fails
against the socket while the tasks work. Terraform's Docker provider opens the same socket itself.

The repository scripts never change AppArmor, SELinux, the socket unit or socket permissions. When discovery
fails, the message names the cause:

| Message | Meaning and action |
| --- | --- |
| The rootless Podman socket is missing | No socket at `$XDG_RUNTIME_DIR/podman/podman.sock`. Run `systemctl --user enable --now podman.socket` from your normal user session. |
| The socket exists but access was denied | The Podman client got "permission denied". Check that your user owns the socket (`ls -l`). If a security policy confines `podman`, the administrator decides how to change it: look for the denial in the audit log (`journalctl -k -g apparmor`). |
| The socket is inaccessible (reason) | Nothing usable answers at that path. The reason is Podman's own error, for example "connection refused" for a stale socket file. Check `systemctl --user status podman.socket`. |
| The compatibility socket does not identify itself as a Linux Podman API | Something else listens at that path. Restore the default user socket. |
| The Podman CLI and API socket use different container stores | The CLI and the service run with different storage configuration or users. Use the same user session and the default socket. |
| Run Podman as an unprivileged user, or the socket must serve a rootless Podman API | The CLI or the socket is rootful. Use your own user's Podman and socket. |
| Use Podman 6.2.1 or newer | The API behind the socket is older. Upgrade Podman. |
| The Docker endpoint belongs to Podman | `DOCKER_HOST` or the Docker context points at a Podman socket. Select `VIETSTAR_CONTAINER_RUNTIME=podman`. |

## Tasks and container runtimes

Every task that starts containers either goes through the runtime resolver or runs on Docker only and says so before
it does anything. `task test:scripts` checks both (`infra/scripts/tests/runtime-tasks.tests.ps1`).

| Task | Docker | Rootless Podman | Notes |
| --- | --- | --- | --- |
| `task setup`, `task doctor`, `task infra:*`, `task candidate:*`, `task test:integration`, `task test:security` | yes | yes | Selected as described above. |
| `task demo:*` | yes | yes | Each instance records its runtime at init ([DEMO runbook](../deployment/demo.md#container-runtime)). |
| `task test:proxy`, `task test:proxy:candidate`, `task test:proxy:fallback`, `task test:blue-green` | yes | yes | One disposable internal network a test, with fixed addresses and service aliases. The containers log to a file (`--log-driver json-file`): the journal, Podman's default, drops lines past its rate limit, and the tests read reports from the logs. |
| `task test:blue-green:rehearsal` | yes | yes | Runs on the runtime of the disposable DEMO instance it creates. |
| `task perf:baseline` | yes | yes | Measures the runtime that holds the named candidate instance; set `VIETSTAR_CONTAINER_RUNTIME` when both do. Podman prints memory in decimal units (`67.11MB` is 64 MiB) and Docker in binary ones; the report is in MiB for both. A reading an engine does not give is `null` in the report, never zero. |
| `task monitoring:*`, `task test:monitoring` | yes | no | Alloy and the socket proxy read the watched stack's containers and logs through the Docker socket, and the checks start the pinned images with the Docker CLI. Running the stack on rootless Podman is issue #140. |
| Release images (`.github/workflows/images.yml`, `release.yml`) and the CI steps in `scripts/ci` (`blue-green.sh`, `e2e.sh`, `backup-restore.sh`, `monitoring-live.ts`) | yes | no | Built and run in GitHub Actions with Docker Buildx and the runner's Docker Engine: the published images are the ones DEMO pins by digest. They are not workstation tasks; `task candidate:build` builds local images on either runtime. |

A Docker-only task stops when the `docker` CLI is not on `PATH` or `VIETSTAR_CONTAINER_RUNTIME=podman` is set, with a
message that names Docker and this section. A task that runs on both stops with the resolver's message when neither
runtime answers. An alias from `docker` to `podman` is not supported: the scripts pass each engine its own arguments.

## Published ports and client addresses

The engines deliver a connection to a published loopback port from different peers, and a proxy behind the port
may believe `X-Forwarded-For` from that peer alone.

| Engine | Peer a container sees for its published loopback port | Source |
| --- | --- | --- |
| Rootless Podman, bridge network (`rootlessport`) | The container's own address on the network | Measured on Podman 6.2.1 (`task test:proxy:client-ip`); Podman documents that loopback and same-host connections see a rewritten source |
| Docker Desktop, Docker Engine | The network's gateway | Measured on Docker Desktop for the DEMO (ADR 0006); `task test:proxy:client-ip` checks it on the Docker Engine of CI |
| Rootless Podman with `rootless_port_forwarder="pasta"`, rootless Docker | Not measured | Run the test before relying on either rule |
| Rootful Podman | Not measured | The tasks refuse a rootful Podman, so the test does not run there |

A container on the network cannot reach the loopback port through the gateway or `host.containers.internal`
(connection refused on Podman). The DEMO edge is the one proxy that depends on this; its trust rule, the argument
for it and what still needs a real request through Tailscale are in the
[DEMO runbook](../deployment/demo.md#proxy-trust-and-client-addresses). DEV's Caddy and the candidate's edge trust
no published port: DEV forwards no client address, and the candidate's edge trusts its TLS front, a container with
a fixed address.

## Troubleshooting

| Symptom | Check |
| --- | --- |
| Missing or inaccessible API socket | Run `systemctl --user status podman.socket` from the same normal user session as Task. Check socket ownership and run the `podman --remote` command above. |
| CLI and API report different stores | Use the same user session and the default user socket. Check the service and CLI storage configuration. |
| Runtime becomes unavailable | Start the engine or socket used by the existing state. Auto mode keeps the existing environment on that runtime. |
| Published port is occupied | Use `task doctor` to see listening DEV ports and stop the conflicting stack, or configure distinct loopback ports. |
| Services fail to resolve one another | Confirm Netavark and aardvark-dns are installed. Inspect the stack bridge and aliases. Named services communicate through the bridge and published development ports bind to loopback. |
| Podman logging differs from Docker | Podman uses the journal and its host retention policy. Inspect service logs through `task infra:logs` or `task candidate:logs`. |
| A test container's report or log lines are missing | The journal dropped them (`journalctl --since -10min \| grep Suppressed`). Give a chatty disposable container `--log-driver json-file`, as the edge tests do. |
| DEV data seems missing after a switch | Check the selected runtime and its state path. Select the original runtime to inspect its stack. |

DEMO runs on either runtime and records its choice per instance ([DEMO runbook](../deployment/demo.md#container-runtime)). Deployment rehearsal scripts in CI, DEMO monitoring and published image workflows use Docker. See the
[verification report](../audits/cross-platform-compatibility.md) for the execution coverage on this branch and the
[DEMO runtime report](../audits/demo-container-runtime.md) for DEMO on rootless Podman.
