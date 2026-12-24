# Docker Desktop container groups

Docker Desktop's Containers view shows each Vietstar One environment as one collapsible group instead of a flat list.
Terraform stays the only owner of every container, volume and network; nothing here uses or enables Docker Compose.

| Environment | Terraform root | Group |
|---|---|---|
| DEV | `environments/local` (`vietstar-one-local`) | `vietstar-one-dev` (another prefix `vietstar-one-<x>`: `vietstar-one-dev-<x>`) |
| DEMO | `environments/demo`, instance `default` | `vietstar-one-demo` |
| DEMO verification instance | `environments/demo`, instance `verify` | `vietstar-one-verify` (another instance `<x>`: `vietstar-one-verify-<x>`) |
| Candidate | `environments/candidate` (`vietstar-candidate`) | `vietstar-one-candidate` (another prefix: `vietstar-one-candidate-<x>`) |
| Monitoring | `environments/monitoring` (`vietstar-one-monitoring`, watching the DEMO) | `vietstar-one-monitoring` (watching a candidate: `vietstar-one-monitoring-candidate[-<x>]`) |

A group appears only while its environment has containers. The Cloudflare tunnel connector stays disabled; when it
exists it joins the DEMO group.

## Labels

Each environment's `main.tf` defines its labels once in `locals`:

- `labels`: `io.vietstar-one.project`, `.environment`, `.instance` and (DEMO, candidate) `.purpose`. Volumes and the
  network carry exactly these. **Do not change them:** the Docker provider replaces a volume or network whose labels
  change, and a replaced volume loses its data.
- `container_labels`: `labels` plus `io.vietstar-one.managed-by=terraform` (the infrastructure owner) and
  `com.docker.compose.project=<group>`. Every container gets them through its module (`postgres` and `garage` take
  them as `container_labels`, separately from their volume labels). Each module adds the service as
  `io.vietstar-one.role` (`postgres`, `garage`, `mailpit`, `keycloak`, `server`, `worker`, `web`, `caddy`, `pod`,
  `tls-front`, `cloudflared`).

A label change on a container replaces it. Adding these labels recreates every container of an environment once,
with its volumes, network, names, ports, health checks, images and limits unchanged.

## Why a Compose label, and why Compose cannot take over

Docker Desktop groups containers by `com.docker.compose.project`; it has no other grouping mechanism. Measured with
Docker Desktop (engine 29.10.1, Compose v5.8.1) on disposable containers, then on the candidate stack:

- the project label alone makes Docker Desktop show a collapsible group named after it, with each container under its
  own name;
- `docker compose ls`, `docker compose -p <group> ps` and `docker compose -p <group> down` do not see such
  containers (`down` reports "No resource found to remove", and the containers stay). This holds with
  `com.docker.compose.service` and `com.docker.compose.oneoff` too;
- Compose adopts a container only once it also carries the labels Compose writes itself
  (`com.docker.compose.version`, `container-number`, `config-hash`).

So set **only** `com.docker.compose.project`, never any other `com.docker.compose.*` label. Interoperability risks
that remain:

- Docker Desktop's group row has stop, restart and delete buttons that act on every container of the group, like
  the per-container buttons. Deleting removes containers only (not volumes); `terraform apply` (the environment's
  `up` or `deploy` task) recreates them. Do not use them on DEMO.
- Never run Compose with one of these project names (`docker compose -p vietstar-one-demo …`). A Compose file with
  that project name would create its own containers next to Terraform's.
- A future Docker Desktop or Compose release could change either behaviour. Re-check the two measurements above
  after an upgrade; removing the label is a container-only change.

## Applying

Apply each environment as usual. The labels arrive with its next `task demo:deploy`, `task candidate:up` or DEV
`task infra:up`. On DEMO and the verify instance this recreates every container (about a minute without service), so
it waits for the owner's approval or the next approved deploy.
