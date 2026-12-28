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
this requires a one-time administrator edit with `sudoedit /etc/hosts`. Then run `mise exec -- task setup -- -SkipHosts`
and visit `https://candidate.vietstar.test:18443`. Playwright can map the hostname without changing the host
using `E2E_HOST_RESOLVER_RULES`. See the candidate runbook for the local CA and authentication.

Playwright supplies a fallback Linux browser build on Arch. Run `task setup -- -SkipBrowsers` when browser tests are
outside your workflow. If the fallback fails to launch, inspect its shared-library dependencies with `ldd` and use
the Arch package manager for the missing libraries. An installed Chrome or Edge can be selected with
`E2E_BROWSER_CHANNEL`. Playwright officially lists Debian and Ubuntu Linux releases.
[Playwright system requirements](https://playwright.dev/docs/intro#system-requirements).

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

## Published ports and client addresses

The engines deliver a connection to a published loopback port from different peers, and a proxy behind the port
may believe `X-Forwarded-For` from that peer alone.

| Engine | Peer a container sees for its published loopback port | Source |
| --- | --- | --- |
| Rootless Podman, bridge network (`rootlessport`) | The container's own address on the network | Measured on Podman 6.2.1 (`task test:proxy:client-ip`); Podman documents that loopback and same-host connections see a rewritten source |
| Docker Desktop, Docker Engine | The network's gateway | Measured on Docker Desktop for the DEMO (ADR 0006); `task test:proxy:client-ip` checks it on the Docker Engine of CI |
| Rootless Podman with `rootless_port_forwarder="pasta"`, rootful Podman, rootless Docker | Not measured | Run the test before relying on either rule |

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
| DEV data seems missing after a switch | Check the selected runtime and its state path. Select the original runtime to inspect its stack. |

DEMO runs on either runtime and records its choice per instance ([DEMO runbook](../deployment/demo.md#container-runtime)). Deployment rehearsal scripts in CI, DEMO monitoring and published image workflows use Docker. See the
[verification report](../audits/cross-platform-compatibility.md) for the execution coverage on this branch and the
[DEMO runtime report](../audits/demo-container-runtime.md) for DEMO on rootless Podman.
