# ADR 0017 — Docker and rootless Podman for local development

**Status** Proposed, 2026-12-26.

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

See [local runtime setup, switching and recovery](../infrastructure/container-runtime.md) and the
[compatibility audit](../audits/cross-platform-compatibility.md).
