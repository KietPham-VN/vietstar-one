# Phase 05.4 — Owner approval brief (2026-12-13)

Recorded as received. The audit and plan it approves:
[phase-05.4-codebase-refactoring.md](phase-05.4-codebase-refactoring.md).

---

Vietstar One — Phase 05.4 Full Refactoring Approval

The owner approves the complete Phase 05.4 refactoring plan.
Execute the full B0–B13 roadmap documented in `docs/plans/phase-05.4-codebase-refactoring.md`.
Do not use the abbreviated roadmap.
Before substantial structural refactoring, investigate and resolve all 18 defects documented in section 5.4 of the audit plan.
Do not introduce new business features or begin Phase 06.

## 1. Execution Order

1. Establish the B0 safety baseline.
2. Reproduce and resolve the 18 reported defects.
3. Execute B1–B13 in dependency order.
4. Implement architecture fitness checks.
5. Integrate Graphify into the developer workflow.
6. Run complete regression and security verification.
7. Publish a verified production image.
8. Safely update the private DEMO deployment.
9. Deliver the final report.

The owner authorizes the full structural refactoring and the proposed AGENTS.md changes.
Preserve existing owner modifications, including the three Cargo.toml files with BOM changes. Do not silently revert or commit unrelated changes.

## 2. Fix All 18 Audit Defects

Read the complete defect inventory rather than limiting implementation to D1–D5.
For each defect: reproduce or verify the reported behavior; establish the root cause; classify severity; implement the appropriate correction; add regression coverage; record the verification result.
Do not assume a reported issue is confirmed without evidence. If an issue is disproved, document the evidence instead of making unnecessary changes.

**D1 — gRPC Request Resource Exhaustion.** Investigate the globally configured 11 MiB message limit. Implement suitable request limits based on actual RPC requirements. Evaluate: per-service or per-method message limits; limits before expensive decoding or allocation; compressed and decompressed message sizes; concurrent request admission; unauthenticated request limits; HTTP and gRPC-Web proxy limits; request deadlines; bounded processing resources. Keep binary image uploads on their intended HTTP endpoints. Measure memory consumption under bounded concurrent oversized requests. Perform tests only against isolated local resources. Do not break legitimate catalog operations. Do not rely exclusively on authentication checks that occur after large message allocation.

**D2 — DEMO Restore Safety.** Implement migration compatibility checks before modifying live DEMO data. Requirements: validate backup integrity; validate migration history and checksums; verify application compatibility; create a verified pre-restore backup; prefer staging restoration into isolated resources; prevent incompatible restoration; handle partial restoration failures safely; provide explicit recovery instructions. Restore the previous healthy service automatically only when its data integrity and compatibility are verified. If restoration fails and data consistency cannot be guaranteed, fail closed instead of restarting an unsafe application. Never restore over DEV.

**D3 — PowerShell Binary Pipeline Compatibility.** Verify the actual binary pipeline requirements of backup-crypt.ps1. Declare and enforce the required PowerShell version, including the reported PowerShell 7.4 minimum where applicable. Ensure binary archives cannot be silently corrupted by unsupported pipeline behavior. Test: encryption; decryption; binary equality; restore verification; unsupported PowerShell version handling; native command failure propagation. Use explicit file-based transfer or another reliable mechanism where appropriate.

**D4 — Proxy Trust and Client IP Spoofing.** Audit the complete Tailscale Serve → Caddy → Rust proxy chain. Verify whether locally supplied forwarding headers can influence client-IP rate limiting. Implement the strongest practical proxy trust boundary supported by the architecture. Requirements: strip untrusted forwarding headers; trust only verified proxy hops; preserve correct Tailscale client attribution where available; prevent remote clients from selecting arbitrary source IPs; retain account-based throttling; add direct-origin and proxy-chain regression tests. Document the distinction between remote attackers, ordinary local processes, and privileged host administrators. Do not claim that application-level forwarding rules protect against an administrator who controls the deployment host. Keep Funnel and Cloudflare disabled.

**D5 — Pagination Failure.** Correct pagination behavior when the next page fails to load. Preserve: currently displayed records; current page or cursor; active filters; search state. Only advance pagination state after successful retrieval. Provide meaningful error feedback and retry behavior. Add frontend regression tests.

**D6–D18.** Read and address every remaining reported defect from the approved audit plan. Do not silently omit lower-priority issues. Keep defect-fix commits separate from behavior-preserving structural moves.

## 3. Shared Rust Command Pipeline — Highest Architectural Priority

Eliminate the duplicated command execution pipeline in Identity and Catalog. Use the existing database and application foundation crates. Do not introduce another generic application framework.
Preserve: authorization ordering; authorization revalidation during idempotent replay; transaction ownership; command fingerprinting; receipt semantics; optimistic concurrency; audit atomicity; domain event persistence; outbox guarantees; error mapping.
Keep domain-specific policies and business rules inside their owning modules. Inspect the seven manually implemented transaction flows. Consolidate them only where their semantics are genuinely equivalent. Do not force exceptional workflows into inappropriate abstractions. Add comprehensive pipeline regression tests before removing the duplicated implementations. Ensure future ERP modules can reuse the shared execution mechanism without copying Identity or Catalog infrastructure.

## 4. Complete B0–B13

Follow the approved architecture plan.

**Backend.** Refactor: Identity admin.rs; Identity auth.rs; Identity command pipeline; Catalog commands.rs; Catalog application and domain boundaries; SQL error mapping; typed views; transport services; website rendering; server initialization; outbox processing; worker cleanup. Pay particular attention to: worker clean_up cognitive complexity of 61; outbox process cognitive complexity of 38; oversized authentication functions; duplicate transaction orchestration. Prefer cohesive modules and vertical slices. Use module-level decomposition before creating additional crates.

**Frontend.** Refactor: user-detail-page.tsx; ProductForm; RoleForm; oversized route components; API orchestration; form state and validation; table definitions; permission handling; shared components. Preserve React, Vite, TanStack, Connect-Query, shadcn/ui, and existing shared packages. Preserve route-level code splitting. Preserve the default Light Theme, explicit Dark and System preferences, and approved DESIGN.md. Absolutely no gradients.

**Infrastructure and Tooling.** Refactor: demo.ps1; local.ps1; shared operational helpers; backup and restore scripts; Terraform orchestration; deployment and Tailscale commands. Inspect the approximately 19 duplicated helpers. Do not consolidate helpers based only on matching names. Verify differences in behavior, security boundaries, and environment assumptions first. Preserve DEV and DEMO isolation. Do not recreate existing persistent volumes or alter Terraform resource identities unnecessarily.

**Test Architecture.** Consolidate genuinely duplicated integration-test infrastructure. A focused test-support crate is permitted if justified by the existing plan. Preserve test names, meaningful assertions, isolated databases, and actual integration coverage. Avoid introducing hidden dependencies between test suites.

## 5. Maintainability Standards

Review thresholds, not arbitrary hard limits: Rust source files 500 LOC; Rust functions 60 LOC; React source files 400 LOC; React component functions 150 LOC; TypeScript hooks 250 LOC; PowerShell scripts 400 LOC; test files 800 LOC; CI workflow files 400 LOC.
Prioritize cohesion, complexity, coupling, responsibility boundaries, and testability. Do not split coherent modules solely to reduce LOC. Do not create meaningless tiny files or excessive abstractions. Do not introduce speculative BaseRepository, BaseService, UniversalHandler, or generic manager frameworks. Keep lib.rs and mod.rs focused on module organization and intentional interfaces. Document justified exceptions.

## 6. Graphify Integration

The owner wants Graphify as a local-first codebase knowledge graph for Claude Code and Codex. Inspect whether Graphify and its project-scoped skills are already installed. If available, reuse them. If not installed, verify the official installation instructions and provide or implement the appropriate project-scoped setup.
Use: Graphify; tokei; ast-grep; ripgrep; Clippy; Biome; Cargo metadata and dependency analysis. Prefer local code-only graph extraction. Generate an initial architecture graph before major refactoring. Use supported Graphify commands to inspect: highly connected nodes; dependency paths; potential circular dependencies; refactoring impact; module communities; architectural boundaries. Treat graph findings as hypotheses that require source verification. Refresh the graph after major refactoring batches and once at completion.
Provide practical Taskfile commands such as `task graph:build`, `task graph:update`, `task graph:status`. Verify the installed CLI's actual supported syntax.
Maintain .graphifyignore and exclude: secrets; credentials; backup files; Terraform state and plans; environment files; private keys; generated clients; build artifacts; design exports; test artifacts.
Do not upload proprietary source code or graph data to external services. Do not commit generated graphify-out artifacts. Do not make Graphify a required CI or production runtime dependency. Do not enable automatic Git hooks unless explicitly justified and approved. Update AGENTS.md with the approved Graphify usage rules.

## 7. Architecture Fitness and Ratcheting

Implement B13. Introduce lightweight maintainability checks for: source-file growth; oversized functions; cognitive complexity; architectural dependency boundaries; circular dependencies; unnecessary public interfaces; unused dependencies; frontend bundle growth; generated contract drift.
Establish a versioned baseline for existing exceptions. Prevent newly introduced violations and unjustified growth of existing oversized files. Allow documented exceptions where necessary. Prefer reliable AST-based or compiler-supported checks over brittle regular expressions. Ensure generated code, migrations, fixtures, and localization files are classified appropriately. Keep checks inexpensive. Expose a practical local command such as `task check:architecture`. Integrate reliable fitness checks into existing CI jobs rather than creating unnecessary heavyweight jobs. Apply the approved permanent AGENTS.md maintainability rules.

## 8. Preserve CI Performance

Phase 05.3 reduced CI wall-clock duration from approximately 10.3 minutes to 4.75 minutes and runner minutes by 46%. Preserve these improvements. Measure the impact of the new architecture checks and Windows-specific verification. Do not unnecessarily recompile the entire workspace or regenerate the same artifacts. Use the existing verified caching and artifact-reuse strategy. Do not remove security checks or meaningful tests to preserve the timing target. Keep fast checks on the critical path and organize expensive independent verification appropriately. Report final cold-cache and warm-cache performance.

## 9. Security and Deployment Hardening

Review the remaining Phase 05.3 limitation that secrets can be inspected through Docker container environment configuration. Where supported, prefer protected secret files and narrowly scoped read-only mounts. Account for Terraform state containing sensitive values. Do not claim secrets can be hidden from privileged Docker administrators.
Keep: DEMO private; Tailscale Serve operational; Funnel disabled; Cloudflare disabled; production security settings enabled; DEV isolated; existing encrypted backups protected.
Do not purchase domains, rent VPS infrastructure, or expose the application publicly. Do not delete plaintext backups or age keys. External SMTP configuration remains an explicit owner-dependent prerequisite.

## 10. Refactoring Execution Discipline

Perform small, independently verifiable batches. For each batch: inspect the current source and graph; identify the intended responsibility boundaries; establish relevant regression coverage; make focused structural changes; run relevant verification; review the diff; commit coherent changes; update the plan and checklist.
Separate mechanical code moves from semantic corrections. Do not use the proposed 60–80 commits as a mandatory quota. Do not rewrite the entire codebase. If parallel subagents are available, assign independent modules with clear file ownership. Only the orchestrator coordinates shared foundation changes, integrates commits, manages migrations, deploys, and pushes to main. Avoid parallel heavyweight builds on the owner's 16 GB laptop.

## 11. Final Verification

Preserve existing behavior, including: public Protobuf contracts; public product URLs; SEO HTML and metadata; database schemas and applied migrations; authentication and session semantics; authorization guarantees; idempotency; outbox and inbox behavior; image upload and visibility; existing persisted data; Terraform resource identities; deployment commands; default Light Theme. Any independently justified defect correction that changes behavior must be documented explicitly.
Run: full Rust workspace verification; all PostgreSQL integration tests; Buf lint, build, generation, and compatibility checks; frontend lint and unit tests; production build and bundle-budget checks; full Playwright E2E against production; accessibility tests; security regressions; infrastructure smoke tests; Terraform convergence; Windows tooling and secret-file permission checks; backup and restore verification; architecture fitness checks; supply-chain verification.
Compare against the Phase 05.3 baseline: Cargo 130 tests; Vitest 55 tests; Playwright 25 tests; DEMO smoke 26 checks. Explain legitimate test-count changes. Do not reduce coverage.

## 12. Git, Release, and DEMO Deployment

Follow the approved direct-to-main workflow: preserve owner changes; use focused Conventional Commits; run relevant local checks before pushing; push to origin/main; monitor GitHub Actions; resolve CI failures; never force-push; never rewrite history.
After final verification: publish a verified immutable GHCR image; record its digest; create and verify an encrypted pre-deployment backup; update the private DEMO using the existing deployment workflow; verify migration compatibility; verify health and smoke checks; verify Tailscale Serve; confirm DEV resources remain unchanged; confirm persistent data remains intact.
Do not perform destructive infrastructure operations. If safe deployment requires additional owner authorization, stop at that boundary and report the exact requirement.

## 13. Final Deliverables

Update the Phase 05.4 plan and provide: (1) status of all 18 audit defects; (2) root causes and regression tests; (3) completion status of B0–B13; (4) before-and-after authored LOC; (5) before-and-after largest 30 files; (6) before-and-after largest functions; (7) complexity measurements; (8) duplicate code reduction; (9) shared command pipeline architecture; (10) final Rust module structure; (11) final frontend feature structure; (12) infrastructure script decomposition; (13) Graphify integration and graph findings; (14) architecture fitness baseline and exceptions; (15) CI performance comparison; (16) final test counts; (17) commit hashes and CI run URLs; (18) GHCR image digest; (19) private DEMO verification; (20) remaining limitations and external blockers.
The current baseline is 246 authored files and 30,893 LOC. Use consistent measurement methodology for comparison. An increase in total files or LOC is acceptable if justified by stronger separation of concerns, better tests, or improved safety.

## Definition of Done

Phase 05.4 is complete only when: all 18 reported defects have been investigated and confirmed defects resolved, or genuine external blockers explicitly documented; the complete B0–B13 plan has been executed; duplicated critical infrastructure has been consolidated; oversized modules have been decomposed according to responsibility; architecture fitness checks are operational; AGENTS.md contains permanent maintainability rules; Graphify is integrated into the local development workflow; existing security and functional guarantees remain intact; CI remains efficient and green; the verified production release is available; private DEMO remains functional; DEV and DEMO data remain safe.

Do not begin Phase 06 automatically. The owner approves full implementation of Phase 05.4. Begin with B0 and defect verification, then continue autonomously through all remaining batches.
