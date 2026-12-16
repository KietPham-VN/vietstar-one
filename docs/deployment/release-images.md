# Release images

Each verified commit on `main` publishes three images to GHCR, built from
`docker/*.Dockerfile`: `ghcr.io/kietpham-vn/vietstar-one-backend`,
`ghcr.io/kietpham-vn/vietstar-one-web` and
`ghcr.io/kietpham-vn/vietstar-one-keycloak`, each tagged `sha-<full commit>`.

| Image | Dockerfile | Contents |
|---|---|---|
| backend | `docker/backend.Dockerfile` | `/app/vietstar-server` (default command), `/app/vietstar-worker` and `/app/vietstar-admin` on the ASP.NET Core distroless runtime |
| web | `docker/web.Dockerfile` | The Angular SSR server bundle on distroless Node.js, without `node_modules` |
| keycloak | `docker/keycloak.Dockerfile` | Keycloak 26.8.2, optimized (`kc.sh build`), with the Vietstar sign-in theme JAR |

DEMO runs these images as one release: `task demo:deploy -- -Image
ghcr.io/kietpham-vn/vietstar-one:sha-<commit>` pulls
`ghcr.io/kietpham-vn/vietstar-one-{backend,web,keycloak}:sha-<commit>` and
pins each by its digest ([DEMO runbook](demo.md), [cutover](cutover.md)). The
Rust release image (`ghcr.io/kietpham-vn/vietstar-one`, `213da57` and
earlier) is no longer deployed or built, and cannot run on a database migrated
past `RetireRustCompatibility`; keep its last tag on GHCR as a reference
([cutover](cutover.md#retiring-the-rust-compatibility-layer)). DEMO runs a published release by
digest since 2026-12-16 (Phase 05.7); `task demo:history` names the current one.
Deploying a locally built `<repo>:local-<commit>` to DEMO needs the owner's approval.

## How an image is published

1. A push to `main` runs **CI**.
2. When CI succeeds, **Release images** (`.github/workflows/release.yml`)
   starts. It first confirms two things:
   - the commit is on `main`;
   - a successful CI push run exists for that SHA.

   The run is named `Release <full commit>`. GitHub lists it under the head
   of `main` at the time it starts, which can be a newer commit: the name,
   the tag and `release.json` say which commit was published, the listed
   commit does not.
3. It builds each image in its own matrix job. Grype scans it before
   anything is pushed: a fixable high or critical vulnerability fails the
   backend and web images, a fixable critical one the Keycloak image (its
   upstream base carries fixable high findings until Keycloak rebuilds it; see
   [dependency advisories](../security/dependency-advisories.md)). A failing
   scan publishes nothing for that image and cancels the images still
   building. An SPDX SBOM is produced.
4. It pushes `sha-<full commit>` with BuildKit provenance and an SBOM
   attestation, records the digest in the step summary, and uploads the
   release record and the SBOM as the run artifact `release-<sha>-<image>`
   (kept 90 days).

A commit tag is written once. Each image job first looks for its
`sha-<full commit>` tag. If it is published, the job builds and pushes
nothing and records the published digest in `release.json` with
`"reused": true`; any registry answer other than "not found" fails the job.
A second run for a commit (CI run again, or a manual run) therefore completes
a partly published release and changes nothing else. To replace a published
tag on purpose, run the workflow manually (**Run workflow**) with the full SHA
and **rebuild** ticked.

There is no `latest` tag or any other tag that moves: releases of different
commits can finish in any order without affecting each other. DEMO records
and deploys the digests.

## Building locally

```powershell
task candidate:build
```

This builds `vietstar-candidate-{backend,web,keycloak}:local-<commit>[-dirty]`
for the [candidate stack](candidate.md). `task demo:image-build` builds the
same images as `vietstar-one-{backend,web,keycloak}:local-<commit>` for a
DEMO instance (`-Image vietstar-one:local-<commit>`). Local tags are never
pulled or pushed.

## Runtime properties

- Non-root users (backend 1654, web 65532, Keycloak 1000), no shell or
  package manager in the backend and web images. Nothing in the application
  directories is writable, and the candidate runs containers with a read-only
  root filesystem, every capability dropped and `no-new-privileges`.
- The backend's health check runs `/app/vietstar-server healthcheck`, which
  checks `/api/readyz` (PostgreSQL reachable within two seconds); liveness
  is `/api/healthz`.
- OCI labels: `org.opencontainers.image.{title,description,source,licenses,version,revision,created}`.
- The backend sets `VIETSTAR_ENVIRONMENT=production` and binds
  `0.0.0.0:8000` (HTTP/1.1: gRPC-Web, API, media) and `0.0.0.0:50051` (native
  gRPC) inside the container by default; only the edge proxy is published.
  DEMO and the candidate set `VIETSTAR_HTTP_ADDR` and `VIETSTAR_GRPC_ADDR` per
  deployment slot (8001/50051 blue, 8002/50052 green), because both slots share
  one network namespace ([Blue-green deployment](blue-green.md)).
- The backend's `vietstar-admin migrate-plan` classifies its migrations as
  expansions or contractions; a deploy needs it, so releases from before
  blue-green cannot be deployed with the blue-green script.
- A deploy keeps the running Keycloak (its image is not layer-reproducible);
  `task demo:deploy -- -UpdateKeycloak` replaces it with the release's.
- No secrets in the images. Credentials come from read-only `/run/secrets`
  files at run time ([secrets management](../security/secrets-management.md)).

## Inspecting a published image

```powershell
docker buildx imagetools inspect <image>@sha256:<digest> --format '{{json .Provenance}}'
```

```powershell
docker buildx imagetools inspect <image>@sha256:<digest> --format '{{json .SBOM}}'
```

Pulling needs GHCR access; see [the DEMO runbook](demo.md#pull-access-to-ghcr-owner-once).
