# DEMO on rootless Podman

Baseline `dae99c7`, CachyOS (kernel 7.4.0-5), cgroups v2 with `cpuset cpu io memory pids` delegated to the user
manager, rootless Podman 6.2.1 (crun, Netavark, overlay, pasta), Terraform 1.17.3 with provider
`kreuzwerker/docker` 4.7.0. No Docker Engine on the host. Every run used a disposable verification instance with its
own state directory, subnet and ports, and synthetic credentials; each was removed afterwards. Amends
[ADR 0017](../adr/0017-local-container-runtimes.md).

## Findings

| ID | Severity | Where (baseline) | Observed | Fix | Status |
| --- | --- | --- | --- | --- | --- |
| D1 | P0 | `infra/scripts/demo.ps1` (`Select-DockerEndpoint`) | DEMO accepted only a Docker context and Engine 28; the 28 minimum exists for loopback-only publishing (`lib/setup-checks.ps1`), which pasta also provides (listener on `127.0.0.1` only, connection from the LAN address refused) | The shared resolver, a per-instance runtime record, refusal of a switch and of ambiguous ownership (`demo/runtime.ps1`) | Fixed |
| D2 | P0 | `environments/demo/main.tf` | No `container_runtime` reached the modules; the pod hard-coded Docker's option forms and log driver | Runtime and capability inputs, as in the candidate | Fixed |
| D3 | P0 | `modules/caddy/main.tf` | The structured bind mount of the routing directory did not read back: every plan replaced Caddy | `volumes` block on Podman | Fixed; repeated plans empty |
| D4 | P1 | `demo.ps1`, `demo/*.ps1` | Direct `docker` calls; `image-build` used Buildx | The selected CLI; `podman build --layers` with the per-image ignore file | Fixed |
| D5 | P1 | `demo.ps1` (`Initialize-Garage`) | `garage.ps1` probed for Docker | Passes the selected runtime | Fixed |
| D6 | P1 | `demo/slots.ps1` (`Set-EdgeRouting`) | Podman's `oom_score_adj` warning on standard error was merged into the value compared with the slot | `Invoke-NativeCapture` keeps output, diagnostics and the exit code apart; diagnostics are still printed | Fixed |
| D7 | P1 | `Caddyfile.candidate.tftpl`, `environments/demo/main.tf` (`forwarder`) | Connections through the published port reach Caddy from Caddy's own address (`.10` of the subnet), not the gateway Caddy trusts, so Tailscale Serve's `X-Forwarded-For` is ignored and every client shares one address. A forged header is ignored too | Not in this change: needs a validated trust boundary and regression tests | **Open, blocks a real Podman DEMO** |
| D8 | P1 | `demo.ps1` (`Invoke-RemoveInstance`) | Podman refused to remove the pod while containers joined it; removal stopped halfway | Dependency order without `--depend`; refusal when a container outside the instance joins one of its namespaces or mounts one of its volumes | Fixed |
| D9 | P2 | `demo.ps1` (`Test-Provisioned`) | A first deploy interrupted after the pod existed made the next `deploy` fail with "images not set"; `up` recovers | Not in this change | Open |

### The `oom_score_adj` warning

The user manager runs with `OOMScoreAdjust=100` and its services, `podman.service` among them, with 200. Docker's
API asks for `OomScoreAdj=0`; an unprivileged process cannot lower its OOM score, so Podman keeps 200 and warns on
every container start and `exec`. The containers are as likely to be chosen by the OOM killer as the user's other
services. Raising the priority needs root, so the warning stays visible and parsed output no longer includes it.

## Measurements

| Operation | Result |
| --- | --- |
| `demo:image-build` (three images, warm layer cache) | 125.6–132.4 s |
| First `demo:deploy` (provision, 10 migrations, full apply, smoke) | 40.3 s |
| Blue-green `demo:deploy` (backup, apply, preview smoke, switch, 30 s watch, smoke) | 63–67 s |
| `demo:rollback` to the standby slot | 8.9–9.1 s |
| Backup / restore verification | 2.1–2.3 s / 5.5–5.6 s |
| Requests during a deploy, one sequential client (`/` and `/api/readyz`) | 9,354 sent, 0 failed |
| Requests during a rollback, same client | 1,518 sent, 0 failed |
| Requests during a refused release (renderer never ready, 333 s) | 45,386 sent, 0 failed; live slot unchanged |
| Repeated `plan` after deploy, rollback and a recreated PostgreSQL container | No changes; data kept |

One sequential client is not concurrent load: these numbers do not establish zero downtime.

## Effective hardening

Inspected on the running Podman instance and checked by the smoke test on every deploy and rollback.

| Control | Docker (declared) | Podman (effective) |
| --- | --- | --- |
| Capabilities of pod, Keycloak, servers, worker, renderers | `CapDrop=ALL` | The default set dropped; bounding set empty |
| Capabilities of PostgreSQL, Garage, Caddy, Mailpit | Engine default | Engine default (11) |
| `no-new-privileges` | `no-new-privileges:true` | `no-new-privileges` |
| Read-only root, users, memory limits | As declared | As declared; memory enforced by the container's cgroup (`memory.max`) |
| Privileged containers | None | None |
| Published ports | Caddy (and a verification Mailpit) on `127.0.0.1` | Same, through pasta |
| Container UID | Host UID inside the VM | Mapped through `/etc/subuid` (container 1654 is host 101653) |
| Credential files | Owner-only state directory, read-only mounts | Same; the mount source belongs to the user who owns the rootless engine |
| Logs | `local` driver, rotated per container | User journal; retention is the host's journald policy |

Residual differences: log retention follows journald, and anyone who can run the user's Podman can read the
mounted credentials, as anyone with access to Docker can on Docker.

## Not verified

- Windows Docker Desktop and Linux Docker Engine: no such host here. The Docker paths are unchanged apart from the
  shared resolver and the CLI variable; the new hardening comparison only warns on Docker.
- Reboot recovery: rootless containers need lingering and a scoped start unit; neither is set up.
- GHCR pulls through Podman, Doppler for the real instance, Tailscale Serve on the Linux host, the monitoring stack.
- The optional Cloudflare Tunnel connector: it gets the same runtime inputs as the other hardened containers, but
  no instance with a tunnel token ran on Podman.
- Concurrent load, failed migrations and competing deploys on Podman.
