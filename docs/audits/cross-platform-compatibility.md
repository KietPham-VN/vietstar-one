# Cross-platform development audit

Baseline `f785715`, clean `main`, CachyOS x86_64, kernel 7.4.0-5-cachyos, Fish, cgroups v2, and
Btrfs. The host had Git 2.98.0, mise 2026.12.16, Task 3.55.0, Podman 6.2.1 rootless with crun,
Netavark and overlay. Docker was absent. Before the pinned tool install, .NET, PowerShell and Terraform
were absent from the active PATH and the mise configuration was untrusted. The initial Podman inventory
counted zero containers, one network and zero volumes. No DEV Terraform state was found in the checkout.

Sandboxed Podman failed to set a sticky bit in the user runtime directory with `read-only file system`.
The socket ping returned curl 7 in that sandbox. A host-context read-only probe returned `OK` and provider
configuration reported Docker-compatible API 1.44. Baseline `task doctor` and
`task doctor -- -SkipInfra -SkipBrowsers` exited 201 in 0.027–0.028 s before checking PowerShell because
the bootstrap required Docker. The standard .NET, Angular, Bun, gRPC and Keycloak architecture is described in
[local development](../infrastructure/local-development.md).

## Findings

| ID | Category | Severity | File at baseline | Existing assumption | Evidence | Linux impact | Podman impact | Fix | Verification | Status |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| R1 | Bootstrap | P0 | `infra/scripts/bootstrap/unix.sh:32`, `infra/scripts/setup.ps1:41` | Docker is mandatory | Both doctor commands exited 201 | Blocks Docker-free setup | Blocks startup | Probe in shared PowerShell resolver and honor skip flags | Doctor and two skip-mode setup runs exited 0 | Implemented |
| R2 | State | P0 | `infra/scripts/local.ps1:33`, `infra/scripts/candidate.ps1:67`, `infra/scripts/app-database.ps1:44` | All runtime resources share backend paths | Existing state, credentials, metadata and locks derived from one path per environment | Risk if both engines exist | Could operate on the wrong store | Isolated local backend and candidate state suffix with explicit selection for dual state | Runtime-selection tests, actual Podman DEV state in a checkout with spaces, old-backend proof | Implemented |
| R3 | Terraform | P0 | `infra/terraform/modules/postgres/main.tf:75`, `infra/terraform/modules/network/main.tf:14` | Docker logging and network defaults match every endpoint | Apply exited 1 with `invalid log driver: invalid argument`, then `Unable to disconnect the default network` | Linux Docker path uses Engine defaults | Provider cannot create the stack on Podman as configured | Use journald, bridge attachment and explicit Netavark IPAM input | Disposable provider and real DEV applies | Implemented |
| R4 | Terraform | P0 | `infra/terraform/modules/{postgres,garage}/main.tf` | Structured mounts and health startup interval round-trip | Immediate plan proposed two container replacements and one health update | Docker state already converges | Would block reapplying the guarded DEV plan | Podman uses legacy provider volume blocks and its supported health timing | Repeated DEV plan and apply showed no actions | Implemented |
| R5 | Security and TLS | P1 | `infra/terraform/environments/candidate/main.tf:215`, backend/web/Keycloak modules | An unprivileged TLS container can start Caddy's HTTP redirect listener, and `CapDrop=ALL` round-trips | Port 18444 returned TCP resets and Caddy logged `listen tcp :80: bind: permission denied`. Podman reports expanded drops, bare `no-new-privileges` and normalized tmpfs options | Docker release stack has its own entry point | Blocks candidate sign-in and creates drift | Disable the unused redirect listener for Podman, probe TLS readiness, declare actual compatible option forms and verify empty capability bounding sets | Real candidate and Terraform repeated apply | Implemented |
| R6 | Builds | P1 | `infra/scripts/candidate.ps1:239`, `docker/web.Dockerfile:30` | BuildKit assumes Dockerfile-specific ignore rules and tolerates a stale root TypeScript glob | Buildah reported a short-name policy failure, then `globs [/tsconfig*.json] matched nothing` | Native CLI needs explicit build context rules | Candidate image builds exit 125 | Explicit per-image ignore files, qualified Docker Hub references, local OCI names and remove the obsolete glob | All three pinned images built | Implemented |
| R7 | Fixtures and recovery | P1 | `tests/Vietstar.Catalog.Tests/Support/Garage.cs:83`, `infra/scripts/lib/backup.ps1:97` | CLI is Docker and `cp` creates the parent of `/etc/garage.toml` | Native `cp` failed with exit 125 in the distroless Garage image | Docker CLI is otherwise usable | Breaks fixture startup and restore verification | Native CLI and read-only Garage config bind with the same content | Catalog suite and disposable Garage restore passed | Implemented |
| R8 | Browser | P2 | `infra/scripts/setup.ps1:199`, `apps/web/e2e/playwright.visual.config.ts` | Linux browser dependencies and screenshots are uniform | Playwright used its Ubuntu 24.04 fallback on CachyOS | CachyOS lacks a supported Playwright OS profile | Independent of engine | Document fallback and system-library guidance | The native CachyOS visual suite passed 39 cases with 13 screenshot differences. The baseline suite passed all 52 cases in the official Playwright Ubuntu 24.04 container | Native CachyOS visual differences remain. Approved snapshots and thresholds were preserved |
| R9 | Operator workflows | P2 | `scripts/ci/`, `infra/scripts/monitoring.ps1`, `scripts/perf/containers.ts` | Docker Buildx, socket metrics and Docker stats formats | Release and monitoring tasks refer to Docker engine operations and the deployment socket | Supported on a Docker workstation | Docker-only release and monitoring rehearsal | Retain deployment architecture and measure development Podman with native stats | Static audit and CI-equivalent configuration checks | Docker scope retained |
| R10 | Candidate restart | P1 | `infra/scripts/candidate.ps1` | Restarting dynamic-IP services before fixed-IP services is safe | After stop, Netavark leased the Caddy and TLS addresses to other candidate services | Docker start order is preserved | Caddy and TLS could not start and HTTPS was unavailable | Start the shared namespace, Caddy and TLS ahead of dynamic-IP services on Podman | Two stop/start cycles passed on a synthetic candidate, with HTTPS readiness verified using its CA | Implemented |
| R11 | Native web development | P1 | `apps/web/angular.json` | The Vite dependency optimizer can prebundle the workspace Protobuf client | `ng serve` built the app, then its optimizer failed to resolve extensionless imports between generated TypeScript files | Native Angular startup failed independently of the container engine | DEV frontend could not stay up | Let the Angular application build handle the workspace API client and keep prebundling external packages | Development server smoke test | Implemented |
| R12 | Native SSR | P1 | `Taskfile.yml` | The default Angular development task supplies the public origin to SSR | The proxy reached .NET, but the home page returned HTTP 503 because the public gRPC-Web call had no Origin | Applies to the native development task on all platforms | The public page fails even with healthy local services | Default `task dev:web` to the backend's existing trusted localhost origin | Native SSR smoke test | Implemented |

## Methods and measurements

Terraform 1.17.3 with provider 4.7.0 ran `init -lockfile=readonly`, `validate`, `plan`, `apply`,
`plan -refresh-only`, normal repeated plans, a forced recreation, import and destroy in a temporary root with
uniquely named objects. The probe tested an image pull, labeled container, named volume, bind mount, network alias,
health check, restart policy and a fixed loopback port. The journald probe applied and returned exit 0 on
`plan -detailed-exitcode`. The repository DEV check used a separate checkout and loopback ports 55441–55445,
verified DNS via `getent hosts postgres garage mailpit` from Caddy, and exercised restart, smoke, ten migrations
and synthetic backups. An isolated implicit-to-explicit Terraform backend test retained its previous output
after `terraform init -input=false` at the original state path.

| Measurement | Result | Context |
| --- | ---: | --- |
| Minimal Terraform probe apply | 4.82 s | Cold pull, one image/network/volume/container, scoped local root |
| DEV stack startup | 15.74 s | Warm image cache, four services, Garage initialization |
| DEV restart | 10.84 s | Restart through wrapper and Garage initialization |
| DEV resident memory | 64.3 MB total | Podman reported 26.66 PostgreSQL, 7.79 Garage, 15.55 Mailpit and 14.25 Caddy |
| DEV sampled CPU | 1.68% total | One `podman stats --no-stream` sample after migration. CPU percent is relative to a core |
| Ten DEV migrations | 41.68 s | Includes a native .NET build and connection setup |
| PostgreSQL backup and verify | 0.6 s / 2.0 s | 140 KiB synthetic dump, disposable restore |
| Garage backup and verify | 0.9 s / 0.8 s | Empty bucket baseline, 574.5 KiB metadata archive |

These are single-host observations. No controlled Docker comparison, Btrfs tuning, long-run volume-growth test
or cross-runtime throughput benchmark was performed.

## Verification results

| Check | Result |
| --- | --- |
| Podman DEV | Cold provision, repeat plan with zero changes, stop/start, restart, network aliases, service smoke tests and ten migrations. PostgreSQL and Garage disposable restore checks passed, including a Garage object with a matching SHA-256 digest. Native .NET readiness, the Angular SSR home page and .NET readiness through the Angular proxy all returned HTTP 200. |
| Podman candidate | Native backend, Angular SSR and Keycloak image builds passed. Both stages of the repeated Terraform apply converged. A fresh candidate using those images passed two stop/start cycles and HTTPS readiness with its CA. |
| Candidate sealed backup and restore | The synthetic candidate was backed up and restored in disposable containers before and after E2E. The post-E2E restore verified 10 known migrations, no pending migrations, one Data Protection key, 12 matching identity links and the expected OIDC issuer. All four Garage objects matched their keys, sizes and SHA-256 digests. |
| Candidate Playwright | 88 end-to-end tests passed on both the original and the fresh candidate, including Keycloak sign-in, Mailpit activation and accessibility. |
| PostgreSQL and Keycloak tests | The pre-PR rerun passed 433 integration and 100 security tests. Integration used `DOTNET_PROCESSOR_COUNT=4` to fit the DEV PostgreSQL connection budget after the default concurrency reached its connection limit. |
| Repository checks | .NET, dependencies, contracts, theme, Terraform, architecture, script tests and CI configuration checks passed. |
| Web checks | The pre-PR `task verify:web` run passed in the official Playwright Ubuntu 24.04 container, including 737 unit tests, 70 SSR checks and all 52 visual cases. The native CachyOS run reproduced 39 passing visual cases and 13 screenshot differences against the Ubuntu baseline. |

The continuation reran `task test:scripts`, `task check:architecture` and `task verify:infra` successfully. The original temporary
state directories were gone and their containers had stopped. An AppArmor denial blocked `curl` on the rootless socket.
Runtime discovery now uses Podman's own remote CLI to query that socket and compare the local and remote storage roots.
The fresh candidate apply exercised Terraform's Docker-compatible endpoint on the same socket. Docker blue-green and
monitoring rehearsals still require a Docker host.

## Platform coverage

| Platform | Development paths | Coverage |
| --- | --- | --- |
| Linux rootless Podman 6.2.1 | DEV and local candidate, native CLI builds and tests | Real CachyOS host, disposable state and synthetic data |
| Windows Docker Desktop | Existing setup and development paths | Static compatibility and mocked selection. No Windows execution host |
| Linux Docker Engine | Existing setup and development paths, CI and release | Static compatibility, mocked selection and Terraform validation. Docker Engine unavailable on the test host |
| macOS Docker Desktop | Existing setup and development paths | Static compatibility. No macOS execution host |
