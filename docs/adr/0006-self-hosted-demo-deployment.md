# ADR 0006 — Self-hosted DEMO deployment with Tailscale

**Status** Accepted for Phase 05.3. Superseded in its implementation by ADR 0007–0010 (the .NET, Angular and Keycloak stack, cutover 2026-12-15; Rust compatibility retired 2026-12-16): kept as history; where it names Rust, SQLx or React it describes the retired implementation. The DEMO deployment model (three release images by digest, Tailscale Serve, Terraform) still applies.

Vietstar One needs a production-configured instance that people on the
owner's tailnet can use, running on the owner's Windows laptop next to the
development stack. This ADR records how it is built, shipped, isolated, exposed
and recovered, and what is deliberately left off.

## One release image

- `Dockerfile` builds a single image per commit containing `vietstar-server`,
  `vietstar-worker`, `vietstar-admin` and the production web build
  (`/app/web`, served by the server through `VIETSTAR_WEB_DIST`). The three
  binaries and the schema they expect always come from the same commit.
- Stages: Bun 1.4.5 with the frozen lockfile builds the web app and runs the
  bundle budget check; Rust 1.100.1 (the pinned toolchain) builds release
  binaries with `--locked`, using `protoc` 37.0 fetched with a checksum.
- Runtime: `gcr.io/distroless/cc-debian13:nonroot`, which has no shell,
  package manager, Bun, Node, Cargo or sources. It runs as UID 65532, and
  nothing in the image is writable by that user. The builder is Debian 13 too,
  so glibc matches. All base images are pinned by digest.
- The image was measured at 85 MB uncompressed and 81 MB once rebuilt.
  - A cold local build took 160 s, of which the Rust stage was 127 s.
  - A cached rebuild took 7 s.
- Containers run with a read-only root filesystem, every Linux capability
  dropped and `no-new-privileges`. The server gets a 16 MiB `noexec` tmpfs at
  `/tmp`. Measured on the verification instance, all of these work unchanged.
- Container health: `vietstar-server healthcheck` requests `/api/readyz` on
  its own listener. A distroless image has no curl, so the binary probes
  itself. The worker has no listener: a crash exits and the restart policy
  restarts it.
- The server already shuts down gracefully on SIGTERM. With
  `stop_timeout = 35` the whole DEMO stops in about 3 s.

## Release pipeline (GHCR)

`.github/workflows/release.yml` runs after the CI workflow completes on `main`
(`workflow_run`), and also on demand for a given SHA. It publishes only
revisions that are verified:

- The commit must be on `main`, and a successful CI push run must exist for
  that exact SHA. Failed and pull-request CI runs are skipped.
- The image is built and loaded first, then scanned with Grype. A fixable
  high or critical vulnerability fails the job, and nothing is pushed. Rust
  dependencies are covered by `cargo deny` in CI.
- An SPDX SBOM is produced and kept as a workflow artifact for 90 days.
- The image is pushed with the immutable tag `sha-<commit>`, BuildKit
  provenance (`mode=max`) and an SBOM attestation. There is no `latest`.
- The digest is written to the job summary and to `release.json`. Deployments
  use `ghcr.io/kietpham-vn/vietstar-one@sha256:<digest>`.
- Permissions:
  - The workflow defaults to `contents: read`.
  - The publishing job also gets `packages: write`.
  - The verifying job also gets `actions: read`.
- Layers are cached in the GitHub Actions cache.
- The package is private because the repository is private. GitHub artifact
  attestations need GitHub Enterprise Cloud for private repositories, so
  provenance lives in the image index instead.
- Nothing is deployed automatically. There is no self-hosted runner, and the
  laptop never receives pushes. The owner deploys a digest with
  `task demo:deploy`.

## Isolation from DEV

`infra/terraform/environments/demo` is a separate Terraform root. Shared
modules gained optional inputs, and every one of them defaults to the
previous behaviour: `task infra:plan` on DEV reports no changes. The DEMO has
its own:

| Concern | DEV | DEMO |
|---|---|---|
| State | `environments/local/terraform.tfstate` | `~/.local/state/vietstar-one/demo/<instance>/` (owner-only ACL, outside the repository) |
| Names, labels | `vietstar-one-local-*`, `environment=local` | `vietstar-one-demo[-<instance>]-*`, `environment=demo` |
| Network | `vietstar-one-local-network` | dedicated `/24` (172.31.250.0/24 for the real demo) |
| Volumes | `…-local-*` | `…-demo-*`, `prevent_destroy` |
| Credentials | `secrets.tfvars.json`, read by the operator script only (Terraform gets the mounted directories) | newly generated per instance; init refuses one equal to a DEV secret. `default` is materialized from Doppler config `stg` since 2026-12-13 (docs/security/secrets-management.md) |
| Entry point | `127.0.0.1:8080` | `127.0.0.1:18090` |
| Backups | `backups/` | `backups/demo/<prefix>/`, sealed with age |

DEV and DEMO containers never restart each other. Stopping and starting a
DEMO instance was measured to leave the DEV containers' start times
unchanged. `demo.ps1` refuses any plan that would:

- delete a volume or the network;
- create an object outside the instance prefix;
- create an object whose name already exists outside its state;
- publish a port beyond loopback.

**Instances.** `default` is the real demo. Any other name (`verify`) is a
complete, disposable copy used to test changes, backups and restores, so the
real demo's data and administrator are never touched by tests.
`task demo:remove-instance` refuses the real demo.

## The pod: loopback for S3 and test SMTP without weakening the server

The server allows plain-HTTP S3 and plain SMTP only to loopback addresses,
and a unit test pins that rule (`http://garage:3900` is refused). The DEMO
keeps the rule:

- A `pause` container (`<prefix>-app`, pinned by digest) holds a network
  namespace and the application's fixed address.
- The server and Garage join it, as does the test mailbox on verification
  instances. S3 is then `http://127.0.0.1:3900`, and test SMTP is
  `smtp://127.0.0.1:1025`.
- Docker starts a namespace holder before the containers that join it, also
  when the daemon restarts (`GetDependentContainers` in moby).
- Replacing the server on a deploy keeps the namespace. Replacing the pod
  (rare) makes the wrapper restart Caddy, so pooled upstream connections do
  not hang on the old namespace.

**Fixed addresses** need `network_mode = "bridge"` with `networks_advanced`.
When the network itself is the `network_mode`, the Docker provider silently
ignores `ipv4_address` and `aliases`, and the plan still reports no changes.
This was observed and corrected during this phase. DEV never relied on
aliases.

## Edge, proxies and production settings

**Caddy** (`infra/config/caddy/Caddyfile.demo.tftpl`):

- Accepts only the public host and loopback names, and answers 421 for
  anything else.
- Routes gRPC-Web to Tonic, refuses native gRPC with 415, and sends
  everything else to the HTTP listener: website, assets, `/api`, `/media`,
  uploads and the admin SPA.
- Strips `Tailscale-*` headers and the `Server` header.
- Adds `X-Content-Type-Options` and HSTS (`max-age=31536000`, host only).
- While `noindex = true` (the default), adds `X-Robots-Tag: noindex, nofollow`
  and serves a `robots.txt` that disallows crawling.
- Has `admin off`.
- Removes the one-time `token` query parameter and the `Referer` header from
  its access log, because activation and reset links carry the token in the
  query.

**Trust chain**:

1. Tailscale Serve terminates TLS and **overwrites** `X-Forwarded-For` with
   the tailnet peer address. It also strips any identity headers the client
   supplies.
2. The Docker port forwarder delivers the request to Caddy from the network
   gateway (`.1`). Caddy trusts only that address
   (`trusted_proxies static <gateway>/32` with `trusted_proxies_strict`).
3. The server trusts only Caddy's fixed address and the gateway
   (`VIETSTAR_TRUSTED_PROXIES`). It takes the rightmost untrusted address.

This was verified with real logins, by reading `identity_sessions.client_ip`:

| Request | Recorded client address |
|---|---|
| Loopback, no XFF | Caddy |
| Loopback with XFF `203.0.113.7` | `203.0.113.7` (only local processes can do this) |
| Through Tailscale with a forged XFF `198.51.100.66` | The real tailnet address |

Tailscale identity headers are never used for authorization, and tailnet
identities are not mapped to Vietstar users.

**Server environment.** It uses only existing variables:

- `VIETSTAR_ENVIRONMENT=production`;
- `VIETSTAR_PUBLIC_URL`, also used as `VIETSTAR_TRUSTED_ORIGINS`, which is
  the real `https://<device>.<tailnet>.ts.net[:port]`;
- `VIETSTAR_TRUSTED_PROXIES`;
- `VIETSTAR_WEB_DIST`.

Production mode refuses reflection and insecure cookies. Session cookies are
issued as `Secure; HttpOnly; SameSite=Lax` even though the hop from Caddy to
the server is plain HTTP.

**Never reachable from the host or the tailnet**:

- PostgreSQL;
- Garage S3, RPC and admin;
- native gRPC and reflection;
- gRPCui;
- Mailpit (verification instances publish only its UI, on loopback);
- the Docker API;
- Terraform state, backups and secrets.

## Private access: Tailscale Serve; Funnel, the Tailscale provider and Cloudflare prepared but off

- `task demo:tailscale:serve` runs `tailscale serve --bg --https=<port>`
  against the loopback origin. It uses the existing Windows client and adds
  one mapping, which persists across reboots. It refuses to overwrite another
  mapping or a funneled port. The real demo uses port 443; verification
  instances use 8443.
- No subnet routes, exit node or SSH were enabled, and no tags were added.
  The owner's existing preferences were not changed.
- **Funnel**: `task demo:tailscale:funnel` refuses to run without
  `-ConfirmPublicExposure` and lists the preconditions. It was not enabled then; the
  owner has since enabled it for the DEMO ([Tailscale](../deployment/tailscale.md)).
- **Tailscale Terraform provider** (`environments/tailnet`, provider 0.30.0)
  can tag the device. It is disabled (`enabled = false`), and credentials
  come only from the environment. The access policy is deliberately not
  managed in Terraform, because `tailscale_acl` replaces the entire policy
  file.
- **Cloudflare Tunnel** is disabled:
  - `environments/cloudflare-tunnel` (provider 5.30.0) can create a remotely
    managed tunnel, its ingress, a proxied CNAME, an optional Access
    application, and output the connector token.
  - The DEMO's `cloudflared` module runs the connector only when that token is
    in the DEMO secrets file; the connector reads it from a mounted file.
  - No account, domain or DNS record was created.

## Deployment, migrations and rollback

`task demo:deploy -- -Image <ref>` performs these steps:

1. Refuses mutable references, and pulls the image.
2. Runs `vietstar-admin migrate-status` from the **new** image. This refuses a
   database with migrations the image does not know.
3. Takes a sealed pre-deploy backup.
4. Runs `vietstar-admin migrate` from the new image. This is forward only:
   SQLx's migrator with the embedded migrations, and unknown or modified
   migrations are refused.
5. Applies Terraform with the image override.
6. Waits for health, runs the smoke test and records the history.

Measured on the verification instance:

- A deploy took 17 s, including the backup.
- The service was unavailable for about 0.8 s while the server was replaced.

`task demo:rollback` replaces only the code. It succeeds only when the older
image recognises every applied migration. Otherwise it stops and points to a
forward fix or an owner-decided restore. Database rollback is never
automatic. Both refusals were exercised with a simulated future migration on
the verification instance.

## Backups

`task demo:backup` writes the following into a new owner-only directory:

- `pg_dump` in custom format;
- an online Garage metadata snapshot plus its data blocks;
- a manifest holding checksums, the latest migration and an object inventory.

It checks that objects did not change during the copy, then seals the
directory with age (`backup:keygen` recipients) and removes the plaintext
working copy that the same run created.

`task demo:restore-verify` restores into disposable containers on an
internal network and compares migrations and every object's SHA-256. It
leaves nothing behind.

`task demo:restore` requires `-ConfirmRestore` and takes a pre-restore backup
first. Restoring over the real demo is an owner decision. It was exercised
only on the verification instance.

## Consequences

- The demo is reachable only while the laptop is on, awake, signed in (or
  Tailscale is in unattended mode) and Docker Desktop is running. See
  `docs/deployment/windows-host.md`.
- Real e-mail (activation and reset) needs an SMTP relay with publicly trusted
  TLS. The owner must provide its credentials; see
  `docs/deployment/smtp.md`. Until then the real demo runs with e-mail
  disabled, and the verification instance uses a private loopback mailbox.
- The Tailscale Personal plan is for non-commercial use. Showing the demo
  commercially, or enabling Funnel, is a plan decision for the owner.
