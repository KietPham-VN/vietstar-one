# ADR 0017 — Docker and rootless Podman for local development

**Status** Proposed, 2026-12-26. Amended 2026-12-27 (owner decision): rootless Podman is the Linux default and DEMO supports both runtimes; see [Amendment](#amendment-2026-12-27-linux-default-and-demo).

## Context

DEV runs PostgreSQL, Garage, Mailpit and Caddy. The local candidate adds the .NET hosts, Angular SSR and Keycloak. On
Linux, developers need to run these with native rootless Podman. Docker Desktop and Docker Engine already hold
developer data, and the release and DEMO pipelines use Docker.

## Decision

Keep the pinned Terraform Docker provider and use Podman's Unix socket as its API endpoint. Operator scripts use the
selected native CLI for lifecycle operations and builds. Podman validation checks the local CLI's rootless status,
Netavark, and the API identity and storage root returned by `podman --remote` on the socket. The Terraform provider
uses the Docker-compatible API on that same socket. Docker validation uses its selected local
context or endpoint and requires Linux containers on Engine 28 or newer.

On a new Linux environment, auto mode tries Docker before Podman. Existing state pins auto selection. If both states
exist, require an explicit selection. A configured Docker endpoint also requires Docker in auto mode. Windows and
macOS auto mode uses Docker. DEV Podman keeps its own backend metadata, state, lock and credentials. The candidate
keeps its Podman state alongside its Docker state with a reserved suffix. Docker retains its existing paths.

Use provider attributes that round-trip through the Podman API. The compatibility endpoint reports Netavark's
`host-local` IPAM option and does not read back the structured `mounts` input or the startup health-check interval.
With Podman, declare mounts using the provider's `volumes` block, use bridge mode for the provider's network attachment
sequence, and use journald for logs. Docker keeps its existing mount and log configuration. The DEV drift guard still
blocks network and volume replacements.

The candidate builds with the native CLI and its existing per-image context allow-lists. CI and remote deployment
continue using Docker and their existing release tasks.

## Consequences

Each runtime has independent data. A runtime switch uses new volumes unless the developer restores an application
backup. Shared loopback ports require stopping the first runtime's stack before starting the second with the same
ports. Podman activation and log retention follow the host's user systemd socket and journal.

## Amendment 2026-12-27: Linux default and DEMO

The owner moved the primary workstation to Linux and approved rootless Podman as the Linux default, with Docker
Desktop kept for Windows and Docker Engine kept as a supported Linux alternative.

- **Default.** On a new Linux environment auto mode tries rootless Podman before Docker. A configured Docker host
  or context still selects Docker, existing state still pins the runtime, and dual state still needs an explicit
  choice. Windows and macOS keep Docker.
- **DEMO.** DEMO instances use the same resolver and provider rules. `demo:init` records the runtime in the
  instance's private `runtime.json`; every later operation uses it and refuses an explicit selection of the other
  engine. An instance initialized before the record is a Docker instance. Without a record, objects of the
  instance's prefix in both engines stop every operation until an explicit selection names the owner.
- **Engine version.** Docker's 28 minimum exists for loopback-only port publishing. Rootless Podman publishes
  through pasta, which listens only on the requested loopback address (observed on Podman 6.2.1), so the Podman
  path checks its own version and rootless mode instead of a Docker version.
- **Hardening.** Where the provider cannot read a control back from Podman, the configuration declares the form
  Podman reports, and the DEMO smoke test checks the effective controls of every declared container against the
  Terraform state on both engines: security controls and running state fail it, resource and logging settings
  are reported. A deploy or a rollback requires its destination slot and the shared services to run, not the slot
  it leaves, which it reports as degraded; security findings fail for every container in every case. Logs go to the user journal on Podman, whose retention is the host's journald policy instead
  of Docker's per-container rotation.
- **Removal.** Removing a verification instance checks the whole engine first, then removes containers by ID in
  dependency order, then volumes, the network, the Terraform workspace and the private state last. Before anything is
  deleted it refuses when a container outside the instance joins one of its network, PID, IPC or UTS namespaces, mounts one of its
  volumes or is attached to its network, or when an object is named like the instance without its labels.
- **Interrupted init.** init writes the runtime record before the secrets and settings, so an instance without a
  record but with either of them can only predate the record (Docker). An unrecorded instance whose other engine
  cannot be asked runs read actions with a warning; every other action, the init that would write its record
  included, continues only when the Terraform state proves the chosen engine. An explicit
  `VIETSTAR_CONTAINER_RUNTIME` skips the question about the other engine, not that proof.
- **Engine identity.** The record names a runtime family, and one family can have several engines (Docker
  contexts). The engine that holds an instance is the one that knows the network or container IDs in its Terraform
  state: every action that changes the instance requires that, whatever the endpoint is called, and an engine
  that cannot be listed is not read as empty. No engine identifier is stored: Podman has none, endpoint names are
  aliases, and the IDs the state already holds are evidence of the objects themselves. A replaced engine is
  accepted only with `-ConfirmEngineReplaced`.

Reboot recovery of rootless DEMO containers, the monitoring
stack and the auto-deploy hook are separate decisions; see the [DEMO runtime report](../audits/demo-container-runtime.md).
Client addresses behind rootless port forwarding were decided afterwards: the DEMO edge trusts the peer the
instance's engine delivers its loopback port's connections from
([DEMO runbook](../deployment/demo.md#proxy-trust-and-client-addresses)).

See [local runtime setup, switching and recovery](../infrastructure/container-runtime.md) and the
[compatibility audit](../audits/cross-platform-compatibility.md).
