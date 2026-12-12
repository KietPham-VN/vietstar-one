Vietstar One — Phase 05.3: Self-Hosted Demo Deployment & Tailscale Integration
Mission
Implement a secure, reproducible, production-like deployment of Vietstar One on the owner's existing Windows laptop.
Use Docker Desktop, Terraform, GitHub Actions, GitHub Container Registry, and the owner's existing authenticated Tailscale installation.
Complete the local deployment and private remote-access configuration before considering public exposure.
Do not implement new business features or begin Phase 06.
Work autonomously until all safely executable requirements are completed.
1. Current Baseline
Repository: `KietPham-VN/vietstar-one`
Branch: `main`
Latest reported commit: `cb80baa`
Latest successful reported CI run: `48999166184`
Phase 05.2 is complete:

* Technical debt audit completed.
* All five CI jobs passed.
* Terraform reports zero changes.
* PostgreSQL and Garage backup and restore verified.
* Garage replacement preserved all 52 objects.
* Age-encrypted backups are operational.
* Remaining chrono and humantime advisory exceptions are documented.
* Working tree is clean.

Preserve documented advisory exceptions and their review date of 2027-03-12.
Do not delete existing plaintext backups or encryption keys.
Read AGENTS.md, DESIGN.md, existing ADRs, technical debt inventory, infrastructure documentation, and actual source code.
Save this complete brief under:
`docs/plans/phase-05.3-demo-deployment.md`
Do this before implementation to prevent prompt truncation and support session recovery.
2. Existing Host Environment
The deployment host is the owner's existing Windows laptop:

* Lenovo Legion 5.
* Intel Core i5-12500H.
* NVIDIA RTX 3060.
* 16 GB RAM.
* Windows 11.
* Docker Desktop using the existing Linux VM backend.
* PowerShell 7.
* mise and Task.
* Repository: D:\Projects\vietstar-one.
* Existing Dev Drive.
* Existing development infrastructure.

IMPORTANT:
The owner has already installed Tailscale and authenticated successfully.
Reuse the existing Tailscale Windows installation and authenticated device.
Do not reinstall Tailscale.
Do not log out the owner.
Do not create a replacement tailnet.
Do not change the existing Tailscale device name, account, or unrelated network settings.
Inspect actual host capabilities before making implementation decisions.
Preserve other Docker workloads.
Do not enable WSL, reinstall Docker, or modify unrelated Windows settings.
3. Architecture
Implement the following deployment structure:
GitHub Actions
→ GitHub Container Registry
→ Windows Docker Desktop
→ Terraform-managed DEMO environment
→ Caddy
→ Rust production server and React production build
→ PostgreSQL and Garage
Remote access:

* Tailscale Serve: primary private demo access.
* Tailscale Funnel: optional public demo access, disabled by default.
* Cloudflare Tunnel: future public deployment option, disabled by default.

Do not require purchasing a domain or renting a VPS.
Do not introduce Kubernetes, Docker Compose, Redis, or a replacement backend.
Preserve the existing modular monolith architecture.
4. DEV and DEMO Isolation
Create an independent Terraform environment:
`infra/terraform/environments/demo/`
The existing local environment must remain fully functional.
DEMO must have independent:

* Terraform state.
* Docker network.
* Container names.
* PostgreSQL instance or equivalently isolated database infrastructure.
* Database credentials.
* Persistent volumes.
* Garage cluster and credentials.
* Object storage.
* Application configuration.
* Session configuration and security-sensitive secrets.
* Backup destination.
* Application lifecycle.

Prefer complete PostgreSQL and Garage container isolation unless a measured resource constraint justifies another equally safe design.
Never reuse development passwords, administrator accounts, session credentials, or object-storage credentials.
Do not automatically copy development users, products, sessions, or private data.
Provide an explicit catalog-data migration procedure for future use.
Restarting DEV must not restart DEMO.
Deploying DEMO must not modify DEV data.
5. Production Container Images
Implement efficient multi-stage Docker builds.
Build:

* React production assets using Bun and the frozen lockfile.
* Rust server in release mode.
* Rust worker in release mode.
* Administrative CLI.

Use the existing Rust HTML rendering and frontend static-file serving architecture.
The runtime images must not require:

* Bun.
* Node.js.
* Vite.
* Cargo.
* Rust compiler.
* Development source trees.

Requirements:

* Non-root application user where supported.
* Appropriate file permissions.
* Graceful shutdown.
* Explicit health checks.
* Minimal runtime dependencies.
* Reproducible builds.
* Efficient build caching.
* No embedded secrets.
* Restricted writable paths.
* OCI image metadata.

Evaluate read-only root filesystems, capability dropping, and other practical container hardening measures.
Do not introduce incompatible static linking or unnecessary native dependencies.
Measure actual image sizes, build times, startup times, and runtime memory consumption.
6. GitHub Container Registry
Add a GitHub Actions release workflow using GHCR.
Requirements:

* Private container images by default.
* Publish only verified source revisions.
* Immutable commit-based tags.
* Record image digests.
* OCI image labels.
* Build caching.
* Minimal workflow permissions.
* Container vulnerability scanning.
* SBOM generation where practical.
* Document secure image pull authentication.

Do not use latest as the only deployment identifier.
Do not automatically deploy every push to the owner's laptop.
Do not install a self-hosted GitHub Actions runner.
Use explicit local deployment commands.
Separate infrastructure lifecycle management from application releases.
If GHCR access requires owner authentication, complete all other work and report the exact secure authentication procedure.
Never request secrets through chat.
7. Terraform Demo Infrastructure
Reuse existing infrastructure modules where appropriate.
Terraform must manage:

* PostgreSQL.
* Garage.
* Caddy.
* Rust server.
* Rust worker.
* Docker networks.
* Persistent volumes.
* Resource limits.
* Restart policies.
* Optional Cloudflare connector.

Use the existing `kreuzwerker/docker` provider.
Keep DEMO state separate from DEV.
Protect persistent volumes against accidental destruction.
Protect Terraform state and saved plans because they may contain secrets.
Do not commit state, credentials, generated passwords, or secret configuration.
Use environment-specific configurations and explicit deployment inputs.
Repeated apply operations must converge to zero unexpected changes.
Do not modify or replace existing DEV infrastructure.
8. Tailscale Integration — Mandatory
The owner already has an authenticated Tailscale Windows installation.
Begin with read-only inspection using appropriate supported commands, such as:

```
tailscale version
tailscale status
tailscale status --json
tailscale ip -4
tailscale serve status
tailscale funnel status
```

Inspect:

* Authentication status.
* Current device.
* Actual MagicDNS hostname.
* Tailnet HTTPS configuration.
* Existing Serve configuration.
* Existing Funnel configuration.
* Existing device connectivity.
* Port conflicts.

Sanitize sensitive or unrelated tailnet information in logs and reports.
Do not assume the hostname or tailnet name.
Do not change unrelated devices or network policies.
Do not install another Tailscale instance in Docker merely to duplicate the existing Windows client.
Prefer reusing the existing Windows client.
Evaluate a dedicated Tailscale container only if the existing host integration cannot satisfy isolation or reliability requirements, and document the trade-offs before proceeding.
9. Tailscale Serve — Primary Remote Access
Implement private HTTPS access to DEMO through Tailscale Serve.
Expected architecture:
Remote authorized device
→ Tailscale HTTPS
→ Windows Tailscale Serve
→ Local loopback-bound DEMO Caddy endpoint
→ Rust application
Requirements:

* Use the actual existing MagicDNS hostname.
* Select an available dedicated DEMO port.
* Bind the local origin to loopback where appropriate.
* Never forward to the Vite DEV server.
* Never expose the DEV database or DEV tooling.
* Preserve existing Serve mappings.
* Do not overwrite unrelated services.
* Use supported commands for the installed Tailscale version.
* Verify HTTPS and certificate behavior.
* Support persistent background operation.
* Preserve same-origin application routing.

A possible command, subject to installed CLI verification, is:

```
tailscale serve --bg <DEMO_HTTP_PORT>
```

Do not assume port 18080 is available. The existing gRPCui tooling may already use it.
If administrator privileges, HTTPS enablement, or tailnet approval are required, complete the remaining deployment work and provide the exact owner action.
Private access through Serve is the initial deployment target.
Public internet exposure is not authorized by this brief.
10. Tailscale Access Control
Inspect the existing tailnet access-control posture.
Use least privilege.
Ensure only intended users or devices can access the DEMO HTTPS endpoint.
Review existing ACLs or Grants without replacing them.
Do not introduce a wildcard allow-all rule.
Do not advertise subnet routes.
Do not configure the machine as an exit node.
Do not enable remote SSH or RDP access automatically.
Do not grant access to unrelated services on the Windows host.
The owner must retain existing network access.
Preserve the application's IAM and PBAC authorization.
Tailscale network membership is not a replacement for application login.
Do not automatically map Tailscale identities to Vietstar users.
Do not trust Tailscale identity headers as application authorization credentials.
11. Tailscale Terraform Provider
Prepare integration with the official provider:
`tailscale/tailscale`
Verify current provider documentation and resource schemas.
Evaluate Terraform management for:

* Tailnet access policies.
* Grants and ACLs.
* Device tags.
* Authentication keys where necessary.
* DNS configuration where appropriate.

Important:
Do not assume the provider manages local Serve configuration directly.
Use a documented, idempotent Task or PowerShell wrapper for host-local configuration if required.
Avoid unnecessary Terraform local-exec provisioners that make state reconciliation unreliable.
Do not create new API keys or OAuth credentials unnecessarily.
Reuse the existing authenticated Tailscale installation for immediate private demo access.
Keep optional tailnet-wide Terraform changes disabled until appropriate credentials and explicit owner approval are provided.
Do not take ownership of the entire existing tailnet policy without safely importing and reviewing it.
12. Tailscale Funnel — Optional Public Demo
Prepare public-access support using Tailscale Funnel.
Do not activate it automatically.
Funnel would allow customers to access the website without installing Tailscale.
Requirements:

* Use the existing supported `*.ts.net` hostname.
* Use supported HTTPS ports.
* Preserve existing Serve and Funnel configurations.
* Verify current Funnel limitations and account eligibility.
* Do not modify tailnet-wide policy without approval.
* Do not enable Funnel merely to satisfy a smoke test.
* Do not publish test credentials or real customer data.

Provide an explicitly confirmed deployment command, such as:

```
task demo:tailscale:funnel -- -ConfirmPublicExposure
```

Adapt the exact command to repository conventions.
Require an explicit owner confirmation before public exposure.
Document how to return from Funnel to private Serve mode.
Do not assume Serve and Funnel can operate simultaneously on the same HTTPS listener.
Document bandwidth, hostname, plan, and commercial-use limitations.
Do not treat Funnel as a permanent high-traffic commercial hosting solution without further evaluation.
13. Cloudflare Tunnel — Future Integration
Prepare an optional Cloudflare Terraform module using:
`cloudflare/cloudflare`
Support future:

* Named Cloudflare Tunnel.
* Tunnel ingress configuration.
* DNS records.
* Custom domain.
* HTTPS.
* Cache rules.
* Optional Cloudflare Access.
* Secure connector credentials.

Cloudflare integration must remain disabled by default.
Do not purchase a domain.
Do not create a Cloudflare account.
Do not create DNS records.
Do not require a Cloudflare API token for local deployment.
Do not use Quick Tunnel for persistent deployment.
Document how to transition from Tailscale to Cloudflare Tunnel without replacing the application or database.
The future production website can use Cloudflare while Tailscale remains available for private operations.
14. Reverse Proxy and Networking
Use Caddy as the DEMO entry point.
Preserve same-origin routing for:

* Public website.
* React production assets.
* Rust-rendered public pages.
* gRPC-Web.
* Authentication.
* Image uploads.
* Published media.
* Staff administration.

Configure the proxy chain correctly for Tailscale TLS termination.
Inspect actual forwarded-header behavior.
Prevent spoofed forwarding headers.
Explicitly configure trusted proxy boundaries.
Do not accidentally trust every Docker network or private IP range.
Prevent redirect loops.
Verify secure cookies work when external requests use HTTPS while the internal proxy hop uses HTTP.
Only intended application HTTP routes may be remotely accessible.
Never expose:

* PostgreSQL.
* Garage administration.
* S3 credentials.
* Native gRPC administrative endpoints.
* Reflection.
* gRPCui.
* Mailpit.
* Docker API.
* Terraform state.
* Backup directories.
* Internal diagnostics.
* Sensitive metrics.

15. Production Security Configuration
Run DEMO with production security settings.
Configure and verify:

* VIETSTAR_ENVIRONMENT=production.
* VIETSTAR_PUBLIC_URL using the real approved Tailscale HTTPS hostname.
* VIETSTAR_WEB_DIST.
* Trusted origins.
* Trusted proxy configuration.
* Secure HttpOnly cookies.
* CSRF.
* CSP.
* Authentication throttling.
* Argon2 resource limits.
* Request size limits.
* Image processing limits.
* Database connection pool limits.
* Disabled development reflection.

Inspect the existing configuration implementation and use its actual supported environment variable names.
Do not invent unsupported configuration variables.
For private demo access, prevent search engine indexing.
Do not cache:

* Authenticated HTML.
* Private API responses.
* Session responses.
* Draft images.
* Password reset pages.
* Account activation pages.

Verify that unpublishing products prevents future unauthorized origin access.
Do not weaken production security to make remote access work.
16. Email Delivery
Prepare real SMTP support, such as Brevo.
Use configuration and secure secret files.
Support existing:

* Account activation.
* Password reset.
* Trusted application URLs.
* TLS-enabled SMTP connections.
* Safe failure handling.

Do not expose Mailpit publicly.
If real SMTP credentials or sender verification are unavailable, document the limitation.
For isolated DEMO testing, an independent non-public Mailpit instance may be used if needed.
Do not reuse DEV email infrastructure in a way that mixes environments.
Do not claim external email delivery works without testing it.
Document SPF, DKIM, and DMARC requirements for eventual commercial deployment.
17. Resource Budget
The owner has 16 GB RAM and uses the machine for software development.
Maintain conservative configurable DEMO resource budgets.
Initial target:

* Approximately 2–3 GB total DEMO memory where practical.
* Bounded PostgreSQL memory and connection counts.
* Bounded Garage memory.
* Bounded Rust server and worker resources.
* Conservative image-processing concurrency.
* Conservative password-hashing concurrency.
* Limited container log growth.

Measure actual resource use instead of assuming targets are achieved.
Record:

* Individual container idle memory.
* Total DEMO idle memory.
* DEV and DEMO combined memory.
* Docker VM memory where observable.
* CPU usage.
* Memory peak during image upload.
* Memory peak during concurrent authentication.
* Startup time.

Do not compromise security, data integrity, or reliability merely to meet an arbitrary memory budget.
Do not introduce heavyweight monitoring infrastructure.
Preserve normal developer usability.
18. Deployment Commands
Extend the existing Taskfile following repository conventions.
Provide commands similar to:

```
task demo:init
task demo:plan
task demo:up
task demo:status
task demo:logs
task demo:stop
task demo:restart
task demo:bootstrap-admin
task demo:deploy
task demo:rollback
task demo:backup
task demo:restore
task demo:smoke
```

Tailscale commands:

```
task demo:tailscale:status
task demo:tailscale:serve
task demo:tailscale:stop
task demo:tailscale:doctor
task demo:tailscale:funnel
```

Requirements:

* Commands must have predictable behavior.
* Preserve unrelated Tailscale mappings.
* Require confirmation for public exposure.
* Require explicit image versions or digests.
* Handle migrations safely.
* Verify health after deployment.
* Propagate exit codes correctly.
* Never print credentials.
* Never depend on Vite DEV.
* Be safe to execute repeatedly.

Do not automate destructive database rollbacks.
Document application rollback compatibility and when a forward database fix is required.
19. Backup and Recovery
Reuse the existing age-encrypted backup system.
Implement independent DEMO backup procedures for:

* PostgreSQL.
* Garage objects.
* Garage metadata.
* Necessary deployment configuration.
* Terraform state recovery.

Verify encrypted backup and restore using disposable isolated resources.
Never restore over DEV.
Never overwrite existing DEMO data during testing.
Do not delete existing plaintext backups.
Do not delete encryption keys.
Document off-host backups and offline key recovery requirements.
Preserve the existing verified Phase 05.2 backups.
20. Windows Lifecycle and Availability
Investigate runtime behavior when:

* Windows is locked.
* The display turns off.
* Docker Desktop restarts.
* Application containers restart.
* Tailscale reconnects.
* Internet connectivity changes.
* Windows restarts.

Verify existing restart policies.
Inspect whether Tailscale runs in unattended mode.
Document the difference between Windows lock, logout, sleep, hibernation, and shutdown.
Do not modify Windows power settings without owner approval.
Do not reboot the owner's machine without approval.
Do not enable unattended mode automatically if doing so changes the owner's current device configuration.
If unattended access is necessary, provide the exact supported configuration procedure.
Do not claim automatic recovery after reboot unless verified.
21. Verification
Run the complete existing regression suite.
Additionally test the production container deployment:

* Fresh database initialization.
* Forward-only migrations.
* Administrator bootstrap.
* Login and logout.
* Session expiration.
* Account activation.
* Password reset.
* IAM and PBAC.
* Staff product creation.
* Image upload.
* Publication and unpublication.
* Public catalog.
* Product detail.
* SEO HTML.
* Open Graph.
* Sitemap.
* HTTP status codes.
* Private image access restrictions.
* Security headers.
* gRPC-Web.
* Browser accessibility.
* Persistence across container restarts.
* Backup and restore.
* Application release rollback compatibility.
* DEV and DEMO coexistence.
* Terraform convergence.

Run Playwright against the actual production deployment rather than only Vite.
Tailscale-specific verification:

* Actual MagicDNS hostname.
* Valid HTTPS certificate.
* Private Serve endpoint.
* Successful application requests through the proxy chain.
* Authentication through Tailscale.
* Image upload through Tailscale.
* Correct Secure cookie behavior.
* Correct CSRF enforcement.
* No DEV service exposure.
* No accidental public Funnel activation.

Verify from a second authorized tailnet device if available.
If a second device requires owner participation, provide a concise manual test checklist.
Do not claim external network verification if only tested from localhost.
22. Documentation
Add documentation for:

* Deployment architecture.
* Docker production images.
* GHCR releases.
* Terraform DEMO environment.
* DEV and DEMO isolation.
* Tailscale Serve.
* Tailscale Funnel.
* Tailscale access control.
* Optional Tailscale Terraform integration.
* Optional Cloudflare Tunnel.
* Proxy trust configuration.
* Secret management.
* SMTP.
* Administrator bootstrap.
* Windows lifecycle limitations.
* Deployment and rollback.
* Backup and recovery.
* Future migration to a Vietnamese cloud VPS.

Create an ADR covering self-hosted deployment and remote access decisions.
Record current Tailscale plan and commercial-use limitations where verifiable.
Do not assume the free personal plan permits commercial business operations.
23. Execution Strategy
If parallel subagents are available:

* Agent A: Production Docker builds and GHCR.
* Agent B: Terraform DEMO infrastructure and isolation.
* Agent C: Tailscale, Caddy, proxy security, and remote-access tooling.
* Agent D: Production verification, backup, restore, and documentation.

Coordinate ownership before parallel implementation.
Do not run multiple heavyweight Rust builds simultaneously.
Do not run concurrent Terraform applies.
Do not run conflicting migrations.
Only the orchestrator integrates infrastructure changes and pushes to main.
Prioritize completed working deliverables over unnecessary architecture expansion.
24. Git Workflow
Follow the approved solo-maintainer workflow:

* Work directly on main.
* Preserve owner changes.
* Use focused Conventional Commits.
* Run relevant local gates.
* Commit directly to main.
* Push to origin/main.
* Monitor GitHub Actions.
* Fix CI failures autonomously.
* Never force-push.
* Never rewrite published history.

Never commit:

* Credentials.
* Terraform state.
* Tailscale keys.
* Cloudflare tokens.
* SMTP passwords.
* Database passwords.
* Age private keys.
* Backup files.
* Generated secrets.
* Unintended test artifacts.

25. Definition of Done
Milestone A — Local Production Deployment
Complete autonomously:

* Production Docker images build and run.
* GHCR release workflow works.
* Terraform DEMO environment works.
* DEV remains unaffected.
* Production configuration is verified.
* Application functionality works.
* Backup and restore are verified.
* Required CI jobs pass.

Milestone B — Private Tailscale Demo
Complete using the owner's existing authenticated Tailscale installation where permissions allow:

* Existing Tailscale connection preserved.
* DEMO accessible through private HTTPS.
* Actual Tailscale URL documented.
* Application login and logout verified.
* Image upload verified.
* Trusted proxy behavior verified.
* DEV services remain private.
* Existing tailnet configuration remains intact.
* No public exposure is enabled.

Milestone C — Optional Public Demo
Prepare but do not activate without explicit approval:

* Tailscale Funnel commands.
* Public exposure confirmation workflow.
* Public security verification checklist.
* Commercial-use eligibility review.

Milestone D — Future Cloudflare Deployment
Prepare configuration and documentation only:

* Optional Cloudflare provider.
* Optional Tunnel module.
* Future custom domain support.
* Migration procedure.

Do not purchase a domain or provision a VPS.
Do not let missing Cloudflare credentials, domain ownership, or public SMTP credentials prevent completion of the private demo.
Do not proceed to Phase 06.
26. Final Delivery Report
Provide:

1. Deployment architecture.
2. Actual Docker image sizes.
3. GHCR URLs and image digests.
4. Terraform resources and convergence result.
5. DEV and DEMO isolation evidence.
6. Actual Tailscale private HTTPS URL.
7. Existing Serve and Funnel configuration status.
8. Access-control and proxy security verification.
9. Login, logout, and image upload verification.
10. Resource usage measurements.
11. Exact startup commands.
12. Exact deployment and rollback commands.
13. Exact Tailscale management commands.
14. Backup and restore results.
15. Test counts.
16. Commit hashes and CI URLs.
17. Remaining limitations.
18. Required owner actions.
19. Public exposure readiness.

Begin immediately with read-only repository, host, Docker, and Tailscale inspection.
Complete the production-like DEMO deployment and private Tailscale access without introducing new business functionality.
Stop before enabling public Funnel or Cloudflare exposure unless the owner explicitly authorizes it.

---

## Outcome and known limitations (2026-12-13)

Design: [ADR 0006](../adr/0006-self-hosted-demo-deployment.md). Runbook: [DEMO deployment](../deployment/demo.md).

| Item | Status |
|---|---|
| E-9 (Linux Caddy routes) | Resolved for the DEMO. Caddy reaches containers by name on the instance network, and the stack runs unchanged on any Linux Docker host. |
| E-9 (secrets visible through `docker inspect`) | Still open. The DEMO passes database, S3 and SMTP credentials as environment variables, like DEV. Anyone with Docker access on the laptop can read them; Docker access is already equivalent to administrator rights there. File-based secrets need server support (`*_FILE` variables) and are a later change. |
| GHCR pull on the laptop | Needs the owner's `read:packages` login (runbook). Until then the DEMO runs an image built locally from the same pushed commit. |
| External e-mail | Not configured or tested. Needs a relay and a domain (`docs/deployment/smtp.md`). |
| Second-device check | Only this laptop was tested through Tailscale. The checklist is in `docs/deployment/tailscale.md`. |
| Availability | Depends on the laptop being on, awake and signed in, with Docker Desktop running (`docs/deployment/windows-host.md`). No Windows setting was changed. |
| Funnel, the Tailscale provider and Cloudflare Tunnel | Prepared and disabled. They need owner approval and credentials. |

### Addendum: CI optimization and default Light theme (2026-12-13)

| Item | Status |
|---|---|
| CI performance | Done. Warm-cache wall clock fell from 10.3 to 4.75 min (−54 %) and runner time from 19.5 to 10.45 min (−46 %), with every check kept. The root cause was Rust caches that restored but were never used under Cargo 1.100's build layout. Details and run links: [CI performance](ci-performance-optimization.md). |
| Release image | Dependencies are cooked in their own layer, and web-only changes no longer rebuild the binaries (32 s instead of ~6.5 min for a frontend-only release). |
| Default Light theme | Done. Light is the default for first visits, new users and browsers without a choice, also with a dark operating system. Light, Dark and System are explicit choices. The first-paint script is allowed by its CSP hash, and server-rendered pages stay light. Covered by unit tests and seven Playwright tests, run on CI against Vite and the development server and locally against the production DEMO deployment (25/25). |
