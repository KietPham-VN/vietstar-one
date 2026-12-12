# Release images

One image per verified commit: `ghcr.io/kietpham-vn/vietstar-one`. It contains:

- `vietstar-server`, `vietstar-worker` and `vietstar-admin` in `/usr/local/bin`;
- the web build in `/app/web`.

The design is in [ADR 0006](../adr/0006-self-hosted-demo-deployment.md#one-release-image).

## How an image is published

1. A push to `main` runs **CI**.
2. When CI succeeds, **Release image** (`.github/workflows/release.yml`)
   starts. It first confirms two things:
   - the commit is on `main`;
   - a successful CI push run exists for that SHA.
3. It builds the image. Grype scans it, and a fixable high or critical
   vulnerability fails the run with nothing pushed. An SPDX SBOM is produced.
4. It pushes `sha-<full commit>` with BuildKit provenance and an SBOM
   attestation, records the digest, and uploads `release.json` and
   `sbom.spdx.json` as the run artifact `release-<sha>` (kept 90 days).

To republish a verified commit, run the workflow manually (**Run workflow**)
with its full SHA.

There is no `latest` tag. Deploy by digest. Tags are immutable by
convention: a tag is never pushed twice for different content.

## Building locally

```powershell
task demo:image:build
```

This produces `vietstar-one:local-<commit>[-dirtyMMDDHHMM]`. The `demo:*`
tasks accept local tags for verification instances; local tags are never
pulled. Measured on the owner's laptop:

| | Value |
|---|---|
| Uncompressed size | 85 MB (distroless runtime, three binaries, web build) |
| Cold build | 160 s (Rust release build 127 s) |
| Cached rebuild | 7 s |
| Container start to healthy | about 2 s for the server; 14 s for the whole stack from stopped |
| Graceful stop | 2.7 s for the whole stack |

## Runtime properties

- Runs as UID 65532, with no shell or package manager. Nothing in the image
  is writable, and containers run with a read-only root filesystem, every
  capability dropped and `no-new-privileges`.
- `HEALTHCHECK` in Docker or Terraform runs
  `/usr/local/bin/vietstar-server healthcheck`, which checks `/api/readyz`.
- OCI labels: `org.opencontainers.image.{title,description,source,licenses,version,revision,created}`.
- `VIETSTAR_ENVIRONMENT=production`, `VIETSTAR_WEB_DIST=/app/web`. The
  listeners bind `0.0.0.0` inside the container, and are published only
  through Caddy.
- No secrets in the image. Everything sensitive comes from the environment at
  run time.

## Inspecting a published image

```powershell
docker buildx imagetools inspect ghcr.io/kietpham-vn/vietstar-one@sha256:<digest> --format '{{json .Provenance}}'
```

```powershell
docker buildx imagetools inspect ghcr.io/kietpham-vn/vietstar-one@sha256:<digest> --format '{{json .SBOM}}'
```

Pulling needs GHCR access; see [the DEMO runbook](demo.md#pull-access-to-ghcr-owner-once).
