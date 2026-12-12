# ADR 0001 — Terraform owns local infrastructure

**Status** Accepted for Phase 01

Vietstar One needs reproducible local infrastructure on Windows Docker Desktop and consistent verification on Linux CI. Application processes run on the host. Future staging and production provisioning will also use Terraform.

The local Terraform root uses the `kreuzwerker/docker` provider to manage Docker Engine images, containers, volumes and networking. The root composes service modules and stores state locally. Task wraps Terraform plan and apply, scoped Docker lifecycle operations for tracked containers, and protocol-level checks. Garage initialization uses Garage's own commands for resources within the service.

Docker Compose would provide a shorter local-only definition. Using it alongside Terraform for the same resources would introduce two sources of truth and ambiguous ownership. A Terraform shell wrapper around Compose would hide resource changes from Terraform's plan. The Docker Engine provider exposes those changes directly and keeps the local resource model consistent with our wider provisioning workflow.

The local workflow therefore requires a pinned Terraform CLI and provider, a protected state file, and explicit operational controls for replacement or data removal. Developer init uses the committed provider checksums. Normal Taskfile operations start and stop existing services without recreating storage.

Future environments can move to independently provisioned encrypted remote state with access controls and locking. The application Garage instance cannot be its own state backend.
