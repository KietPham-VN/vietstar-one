# Vietstar One — Phase 05.2: Technical Debt Clearance & System Stabilization

> The owner's brief, saved verbatim before implementation for session recovery.
> Progress and findings are tracked in `phase-05.2-technical-debt.md`.

## Mission

Stop all new business feature development.

Perform a comprehensive engineering, security, reliability, performance, infrastructure, and quality audit of the existing Vietstar One implementation from Phase 00 through Phase 05.1.

Resolve all confirmed defects, incomplete implementations, known technical debt, and previously reported limitations wherever technically practical.

Do not proceed to Phase 06 or introduce new business modules.

Work autonomously until the existing system is stable, secure, maintainable, and fully verified.

## 1. Repository Baseline

Repository: `KietPham-VN/vietstar-one`
Branch: `main`
Latest reported commit: `a169f8b`
Latest reported successful CI run: `48973066943`

Completed phases:

* Phase 00 — Monorepo Bootstrap.
* Phase 01 — Terraform Infrastructure.
* Phase 02 — gRPC Communication.
* Phase 03 — Application Foundation.
* Phase 04 — IAM and PBAC.
* Phase 05 — Public Equipment Catalog.
* Phase 05.1 — Storefront Hardening.

Inspect the actual repository state rather than relying solely on previous agent reports.

Read:

* AGENTS.md
* DESIGN.md
* README.md
* All ADRs
* Existing implementation plans
* Database migrations
* Infrastructure documentation
* Existing test suites
* CI workflows

Preserve the owner's design exports under `docs/desgin/`.

Save this complete brief into `docs/plans/phase-05.2-system-stabilization.md` before implementation to support session recovery and prevent prompt truncation.

## 2. Technical Debt Inventory

Create a tracked technical debt checklist.

For every item, record:

* Identifier.
* Severity.
* Affected component.
* Evidence.
* Root cause.
* Proposed correction.
* Regression test.
* Verification status.
* Remaining limitations.

Classify each item as:

* Confirmed defect.
* Security vulnerability.
* Reliability risk.
* Performance issue.
* Missing verification.
* Intentional architectural limitation.
* Unnecessary technical debt.

Inspect existing TODO, FIXME, HACK, XXX, warning suppression, ignored tests, skipped tests, temporary workarounds, placeholder implementations, and incomplete documentation.

Do not assume every TODO requires implementation.

Prioritize demonstrated defects and risks.

## 3. Critical Database Transaction Defect

Investigate the existing SQLx warning:

`there is no transaction in progress`

It reportedly occurs after the password reset workflow.

Requirements:

* Reproduce the warning.
* Capture the relevant transaction lifecycle.
* Identify its exact root cause.
* Inspect transaction ownership.
* Inspect explicit and implicit COMMIT/ROLLBACK operations.
* Inspect SQLx transaction-drop behavior.
* Inspect command handlers and repository adapters.
* Inspect password reset and session revocation atomicity.
* Fix the underlying defect.
* Add a regression test.

Verify that password changes, reset token consumption, audit records, session revocation, and other associated writes commit or roll back correctly.

Do not suppress the warning or describe it as harmless without evidence.

## 4. Transactional Outbox and Inbox Correctness

Re-audit the complete application foundation.

### Consumer Transaction Safety

The existing implementation reportedly detects unauthorized consumer COMMIT operations by comparing transaction IDs.

Detection after a commit cannot undo already committed effects.

Implement an appropriate restricted consumer transaction boundary so that supported consumer code cannot independently commit or escape worker-owned transactions.

Do not claim atomicity guarantees that cannot actually be enforced.

### Event Lifecycle

Resolve or explicitly redesign:

* Unsubscribed events remaining pending indefinitely.
* Missing outbox retention and cleanup.
* Missing inbox retention and cleanup.
* Dead-letter events blocking an aggregate indefinitely.
* Subscriber registration consistency between worker replicas.
* Safe event replay.
* Event ordering during retries.
* Expired lease recovery.
* Stale-worker protection.
* Partial subscriber failures.

Do not silently skip failed events and violate aggregate ordering.

Provide explicit, audited operator recovery mechanisms where necessary.

Retention must not cause previously processed events to execute again unexpectedly.

### Verification

Add real PostgreSQL regression tests covering:

* Concurrent workers.
* Lease takeover.
* Duplicate delivery.
* Worker crash recovery.
* Transaction rollback.
* Subscriber failures.
* Event replay.
* Retention.
* Event ordering.
* Stale-worker writes.

Preserve the existing at-least-once delivery guarantees.

Do not introduce Kafka, Redis, NATS, or distributed transactions.

## 5. Idempotency and CQRS Audit

Review:

* Command receipt concurrency.
* Request fingerprinting.
* Caller and operation scoping.
* Authorization revalidation before receipt replay.
* Receipt expiration.
* Cleanup races.
* Optimistic concurrency.
* Audit atomicity.
* Query scope enforcement.
* Keyset pagination.
* Error mapping.

Verify that expired receipts, retries, concurrent commands, and permission revocation cannot cause unintended duplicate business effects or unauthorized access.

Remove unnecessary framework abstractions only when justified.

## 6. IAM and Security Audit

Perform an independent security review of the existing IAM implementation.

Inspect:

* Password hashing.
* Password hashing concurrency limits.
* Login throttling.
* Account enumeration.
* Session token generation.
* Session token persistence.
* Session expiration.
* Session revocation.
* Cookie attributes.
* CSRF protection.
* Trusted-origin validation.
* Proxy trust configuration.
* Native gRPC authentication.
* gRPC-Web authentication.
* Password reset.
* Account activation.
* Administrator bootstrap and recovery.
* Role and permission assignments.
* Direct grants.
* Privilege escalation.
* Final administrator protection.
* Resource-scoped authorization.
* Audit data.
* Sensitive data in logs and events.

Verify that production configuration cannot accidentally enable insecure development behavior.

Ensure security-critical revocation does not rely on asynchronous outbox delivery.

Fix all confirmed vulnerabilities and add meaningful regression tests.

Do not weaken authentication or authorization to simplify testing.

## 7. Catalog Authorization Audit

Review all existing catalog permissions.

Verify authorization for:

* Internal product reads.
* Product creation.
* Product updates.
* Image uploads.
* Image removal.
* Image reordering.
* Draft previews.
* Product publication.
* Product unpublication.
* Archiving.
* Restoration.
* Site contact configuration.

Confirm that modifying published products requires appropriate publishing authority.

Ensure that granting one permission does not accidentally grant unrelated permissions.

Verify actual backend enforcement through native gRPC, gRPC-Web, and HTTP endpoints.

Do not rely on hidden frontend buttons as a security control.

## 8. Product Media Reliability

Audit the complete PostgreSQL and Garage media lifecycle.

Investigate potential races involving:

* Concurrent uploads.
* Metadata insertion.
* Orphan cleanup.
* Image replacement.
* Image deletion.
* Product archiving.
* Publication changes.
* Failed database transactions.
* Failed object-storage requests.
* Worker restarts.

Ensure the cleanup worker cannot delete an object that is still being uploaded or is about to become referenced by a valid database transaction.

Use a reliable ownership or upload-state mechanism if required.

Verify that cleanup is idempotent and safe across concurrent workers.

Preserve existing product images.

### Public Image Cache

Review the current public image cache policy.

Ensure publication changes and product archiving prevent future unauthorized access to private image objects.

Clearly distinguish server-side access revocation from previously downloaded or cached public copies that cannot be remotely erased.

Implement appropriate cache invalidation, versioned URLs, revalidation, or another practical strategy.

### Image Optimization

Evaluate:

* Lossy WebP encoding.
* JPEG optimization.
* Medium-sized image variants.
* Responsive srcset.
* Image decoding limits.
* Processing concurrency.
* CPU and memory consumption.
* Windows and Linux build compatibility.

Implement worthwhile improvements without sacrificing reliability.

Do not introduce a problematic native dependency merely to claim WebP support.

Measure actual file-size and performance improvements.

Existing photographs must remain accessible throughout any migration.

## 9. SEO and HTTP Correctness

Review the Rust-rendered public website.

Resolve existing limitations where practical:

* Unknown public routes returning HTTP 200 instead of 404.
* Incorrect status codes for missing resources.
* SSR content language consistency.
* Canonical URLs.
* Open Graph metadata.
* JSON-LD.
* Sitemap completeness.
* Robots configuration.
* Published product visibility.
* Public URL configuration.
* Missing static assets.
* Cache control.

Implement sitemap indexing and pagination if needed to remove the current 49,000-product limitation.

Evaluate whether React hydration is justified by the current SSR architecture.

Do not implement hydration merely to satisfy a checklist if the existing Rust-rendered HTML and React replacement strategy is reliable and provides better simplicity.

Measure and document the trade-offs.

Never fabricate SEO data, product availability, prices, company claims, or contact information.

Do not introduce Next.js or a Node backend.

## 10. Terraform and Infrastructure Stabilization

Investigate and safely reconcile the reported Garage configuration drift.

Previous findings:

* A carriage-return character caused a mismatch between the Terraform state and the repository configuration.
* Terraform normalization and .gitattributes changes were implemented.
* The local plan still reportedly proposes replacing the Garage container.
* Existing persistent volumes must be preserved.

Requirements:

* Inspect actual Docker resources and Terraform state.
* Verify the exact proposed changes.
* Verify persistent volume ownership.
* Verify Garage cluster configuration.
* Back up or otherwise protect important existing data.
* Validate the documented reconciliation procedure.
* Produce a safe, reviewable execution plan.

The final goal is an infrastructure plan with zero unexpected changes.

The owner authorizes investigation, validation, and non-destructive reconciliation.

Container replacement, destructive Terraform apply, volume deletion, database reset, or any operation risking existing data requires explicit owner authorization.

Continue other stabilization work if approval is needed.

Do not run Docker system prune.

Do not modify unrelated Docker workloads.

## 11. Backup and Disaster Recovery

The previous implementation verified PostgreSQL backup creation but did not verify an actual restore.

Complete disaster recovery verification safely.

Requirements:

* Create a backup using the existing backup tooling.
* Restore it into an isolated disposable database.
* Verify schema integrity.
* Verify representative data.
* Verify migration history.
* Verify restored database connectivity.
* Verify application compatibility where practical.
* Measure backup and restore duration.
* Document the recovery procedure.

Never restore over the existing development database.

Review Garage backup and recovery procedures.

Test object-storage recovery using isolated resources where practical.

Ensure backups do not expose credentials through Git, logs, or CI artifacts.

## 12. Frontend Audit

Review the complete React implementation.

Inspect:

* Route-level lazy loading.
* Public and authenticated bundle separation.
* Unnecessary dependencies.
* Bundle size.
* Duplicate components.
* Shared UI package.
* Query cache management.
* Authentication state.
* Session expiration behavior.
* Error boundaries.
* Loading states.
* Empty states.
* Form validation.
* Upload progress.
* Responsive layouts.
* Accessibility.
* Vietnamese and English localization.
* Light and dark themes.

Remove dead code and unnecessary dependencies.

Measure production bundle sizes before and after changes.

Avoid speculative micro-optimizations.

Preserve the approved DESIGN.md.

Absolutely no gradients.

Do not redesign the entire application.

## 13. Developer Tooling and Portability

Review:

* mise.toml.
* rust-toolchain.toml.
* Taskfile.yml.
* PowerShell scripts.
* Bun Workspace.
* Cargo Workspace.
* SQLx tooling.
* Buf generation.
* Terraform tooling.
* grpcui.
* grpcurl.

Fix:

* Broken or inconsistent commands.
* Incorrect exit-code propagation.
* Machine-specific hardcoded paths.
* Missing prerequisite detection.
* Inconsistent environment variable handling.
* Unsafe credential handling.
* Platform-specific assumptions.

Verify Windows PowerShell 7 and Linux CI compatibility.

Prefer existing tools.

Do not rewrite reliable scripts simply to switch languages.

Ensure clean checkout onboarding is documented and reproducible.

## 14. Dependency and Code Quality Audit

Review direct and transitive dependencies.

Inspect:

* Known security vulnerabilities.
* Unused dependencies.
* Duplicate dependency versions.
* Unnecessary crate features.
* Cargo workspace dependency inheritance.
* Bun lockfile consistency.
* Licensing concerns.
* Deprecated APIs.
* Unmaintained libraries.

Use appropriate established audit tools.

Apply compatible security and bug-fix updates where justified.

Do not perform blind major-version upgrades.

Remove unnecessary dependencies only after verifying they are not required by generated code, conditional features, tests, or runtime behavior.

Resolve actionable compiler, Clippy, Terraform, Biome, and application warnings.

Do not globally suppress warnings.

## 15. Test Quality and Flakiness

Audit the existing test suites.

Identify:

* Placeholder tests.
* Tests that pass without meaningful assertions.
* Skipped tests.
* Shared mutable test state.
* Race conditions.
* Hardcoded sleeps.
* Flaky selectors.
* Unbounded test waits.
* Unreliable environment assumptions.
* Accidental dependence on the development database.

Preserve the existing isolated PostgreSQL integration and E2E databases.

Run the complete applicable suite:

* Rust formatting.
* Cargo check.
* Clippy with relevant feature combinations.
* Rust unit tests.
* PostgreSQL integration tests.
* Security tests.
* Buf lint/build/generate.
* Frontend lint.
* TypeScript checks.
* Frontend unit tests.
* Production build.
* Playwright E2E.
* Axe accessibility tests.
* Native gRPC tests.
* gRPC-Web tests.
* Garage S3 tests.
* Mailpit tests.
* Terraform validation.
* Infrastructure smoke tests.

Run critical E2E suites repeatedly to detect flakiness.

Do not weaken assertions or add arbitrary retries to hide underlying defects.

## 16. Performance and Resource Baseline

Measure actual system behavior where tooling permits.

Capture:

* Rust server idle memory.
* Worker idle memory.
* Infrastructure container memory.
* Startup time.
* PostgreSQL connection-pool usage.
* Representative API latency.
* Product search latency.
* Image upload and processing duration.
* Image transfer sizes.
* Frontend production bundle sizes.
* Public page loading performance.

Use repeatable measurements and document the environment.

Do not fabricate benchmark results.

Optimize demonstrated bottlenecks only.

Preserve correctness, durability, and security.

## 17. Production Readiness Audit

Audit the existing configuration for eventual production deployment.

Check:

* Required environment variables.
* Secure defaults.
* Secret handling.
* HTTPS assumptions.
* Trusted proxy configuration.
* CORS.
* CSRF.
* Public URL configuration.
* Reflection exposure.
* Development-only tooling.
* Mailpit isolation.
* Database credentials.
* Garage credentials.
* Health and readiness endpoints.
* Graceful shutdown.
* Backup procedures.
* Logging.
* Resource limits.

Fix unsafe configuration behavior.

Document remaining hosting requirements.

Do not provision cloud resources, purchase domains, deploy publicly, or introduce new infrastructure services during this phase.

## 18. Agent Execution Strategy

If subagents are available, use focused independent audits:

* Agent A: Rust foundation, SQLx, CQRS, transactions, outbox and inbox.
* Agent B: IAM, PBAC, security and authorization.
* Agent C: Catalog, object storage, image consistency and SEO.
* Agent D: Frontend, accessibility, performance and E2E.
* Agent E: Terraform, developer tooling, backups and CI.

The orchestrator must coordinate findings, avoid conflicting edits, and prioritize fixes.

Use subagents for focused investigations rather than duplicating whole-repository audits.

Do not run multiple heavyweight builds simultaneously.

Do not allow concurrent Terraform applies or conflicting database migrations.

Only the orchestrator integrates changes and pushes to main.

## 19. Git Workflow

The owner authorizes direct-to-main development.

* Work on main.
* Preserve owner changes.
* Never rewrite history.
* Never force-push.
* Use focused Conventional Commits.
* Inspect all staged changes.
* Run relevant local checks before pushing.
* Push to origin/main.
* Monitor GitHub Actions.
* Resolve CI failures autonomously.
* Continue until all required jobs pass.

Do not commit secrets, generated credentials, Terraform state, local environment overrides, or unintended test artifacts.

## 20. Strict Scope Boundary

Do not implement:

* Master Data Management.
* Branch management as a new business feature.
* Serialized machine inventory.
* Procurement.
* Repair.
* Quality control.
* Sales orders.
* Accounting.
* Warranty.
* POS.
* New unrelated customer-facing features.

This phase is exclusively for improving and stabilizing existing functionality.

Do not treat architectural preferences as defects without evidence.

## 21. Definition of Done

This phase is complete only when:

* All confirmed critical and high-severity defects are fixed.
* All previously reported limitations have been reviewed.
* Correctness issues have regression tests.
* Transaction integrity is verified.
* IAM and PBAC security are independently reviewed.
* Outbox and inbox lifecycle behavior is safe.
* Media consistency and cleanup are safe.
* Existing storefront SEO and HTTP behavior are correct.
* Safe database restore has been demonstrated.
* Actionable warnings are resolved.
* Existing workflows remain operational.
* Full local regression tests pass.
* Required CI jobs pass.
* Documentation matches implementation.
* Changes are committed and pushed to main.
* Working tree is clean.

Every remaining item must have an explicit technical justification, severity, owner decision requirement, or genuine external blocker.

Do not mark an unresolved defect as complete merely because CI is green.

## 22. Final Delivery Report

Provide:

1. Complete technical debt inventory.
2. Confirmed defects and root causes.
3. Security findings.
4. Fixes and corresponding regression tests.
5. Before/after performance measurements.
6. Infrastructure drift status.
7. Database backup and restore verification.
8. Final test counts and results.
9. Remaining warnings.
10. Remaining limitations and their justification.
11. Operations requiring explicit owner authorization.
12. Commit hashes and CI run URLs.
13. Final system stability assessment.

Do not start Phase 06 automatically.

Begin immediately with repository inspection and technical debt inventory. Continue autonomously until all safely resolvable existing problems are addressed.
