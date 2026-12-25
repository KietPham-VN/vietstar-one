# ADR 0011 — Blue-green deployment for DEMO

**Status** Proposed (issue #12). Builds on ADR 0006 (self-hosted DEMO) and ADR 0009 (Keycloak and the BFF). Converting the real DEMO and any larger memory budget need the owner's approval.

## Context

Until now a DEMO deploy replaced the server container in place through
Terraform: about a second without service, more when a release failed to
start, and a rollback meant another replacement. Issue #12 asks for deploys
and rollbacks without downtime, validation before traffic moves, automatic
rollback, session continuity and a database that stays compatible with the
release a rollback returns to. DEMO is a single Docker Desktop host managed by
Terraform and `infra/scripts/demo.ps1`; there is no orchestrator.

## Decision

- **Two slots, blue and green**, each with its own server and server-side
  renderer containers on fixed, distinct names and ports (servers on 8001/50051
  and 8002/50052 in the shared pod, renderers as `web-blue` and `web-green`).
  PostgreSQL, Garage, Keycloak, a single worker and the Caddy edge are shared.
  Both servers stay in the pod with Garage, so the S3 endpoint remains
  loopback-only as the server requires.
- **The edge switches by file, not by reload.** Caddy maps the slot named in a
  mounted one-line file to its upstreams on every request; `demo.ps1` replaces
  the file atomically. A loopback-only preview origin reads a second file and
  serves the slot under validation. Measured: a reload per switch reset 5 of
  133,397 requests (idle keep-alive connections closed); the file switch reset
  none, and Caddy's admin API is off.
- **Validate before, observe after.** The new slot must pass the full smoke
  test on the preview origin before the switch; after it, the live origin is
  watched for a configurable period and three consecutive failures switch back
  automatically. The previous slot stays as a standby for an instant rollback
  until a retention period ends; cleanup removes it and unused release images,
  never volumes or shared services.
- **Expand and contract, enforced.** Each EF migration is classified from its
  operations (or a declared `[SchemaPhase]` with a reason).
  `vietstar-admin migrate-plan` reports it. A deploy refuses a pending
  contraction without `-ConfirmContract`; a rollback is refused unless every
  migration the target does not know is an expansion according to the live
  release (fail closed).
- **Keycloak is not slotted.** Its database and sessions are its own, and its
  image is not layer-reproducible, so a deploy keeps it unless
  `-UpdateKeycloak`. The worker follows the live release, destroyed before its
  replacement starts, so there is never a second one.
- **Back-channel logout keeps its address.** The edge takes the network alias
  `server` and forwards only `/api/auth/backchannel-logout` to the live slot;
  the pod's alias becomes `app`.

## Consequences

- No deployment-induced 502, 503 or 504 at the edge; requests in flight finish
  on their slot; sessions continue (shared PostgreSQL store and key ring). The
  rehearsal (`blue-green-rehearsal.ps1`, CI job `blue-green`) checks this on
  every change to the deploy path.
- An upstream that is down for another reason answers with a Vietnamese page from
  the edge, with the 502 or 504 kept, to people who open a page and to nobody
  else (issue #59, [runbook](../deployment/blue-green.md#when-an-upstream-is-down)).
- While two slots run, the instance needs up to 1280 MiB more memory in limits.
  The retention period and `task demo:cleanup` bound how long.
- Breaking schema changes take two releases. The migrations test fails on an
  unclassified migration.
- Existing instances are converted once with a full apply that recreates
  Garage and Caddy (volumes kept): a short interruption, owner decision on the
  real demo.
- Not covered: PostgreSQL, Garage and Keycloak upgrades keep their own
  procedures (`postgres-upgrade.md`); a database rollback is still a backup
  restore.

## Alternatives considered

- **Caddy reloads or its admin API** to change upstreams: simpler templates,
  but every reload closes idle connections (measured resets above).
- **Health-checked load balancing across both slots**: would send traffic to
  an unvalidated release and mix releases within one session.
- **Moving S3 off loopback** so slots could be separate containers outside the
  pod: weakens a deliberate security rule
  (`plain_http_is_limited_to_loopback`) for no gain.
- **Slotting Keycloak**: two Keycloak clusters on one database and realm, with
  double the memory; sign-in pauses only when Keycloak itself changes.
