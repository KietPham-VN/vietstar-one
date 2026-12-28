# Blue-green deployment

DEMO deploys and rolls back without taking the site down. Two deployment slots,
**blue** and **green**, each run one release's server and server-side renderer.
The **live** slot serves the public origin. The other slot is either the release
being validated or the previous release, kept ready for an instant rollback.
Design and trade-offs are in
[ADR 0011](../adr/0011-blue-green-deployment.md); the instance itself is
described in the [DEMO runbook](demo.md).

```
tailnet ──▶ Tailscale Serve ──▶ 127.0.0.1:18090 ─┐
                                                 ▼
                         Caddy  <prefix>-caddy  (never restarted or reloaded for a switch)
                           │ :8080 public origin  → slot named in /etc/caddy/live/live
                           │ :8081 preview origin → slot named in /etc/caddy/live/preview
                           │       (published on 127.0.0.1:<http_port + 100> only)
                           │ :8000 alias "server": Keycloak's back-channel logout → live slot
                           │ /auth/realms, /auth/resources → keycloak:8080
                           ▼
   pod <prefix>-app (alias app; one network namespace)
     ├─ <prefix>-server-blue   HTTP 8001, gRPC 50051 ┐ slot blue
     ├─ <prefix>-server-green  HTTP 8002, gRPC 50052 ┐ slot green
     └─ <prefix>-garage        S3 on 127.0.0.1:3900 (both servers reach it on loopback)
   <prefix>-web-blue   (alias web-blue,  :4000) ┘ slot blue
   <prefix>-web-green  (alias web-green, :4000) ┘ slot green
   <prefix>-keycloak, <prefix>-worker, <prefix>-postgres  (shared, one each)
```

## What is slotted and what is shared

| Component | Slotted | Why |
|---|---|---|
| server (API, BFF, media, health) | yes, `server-blue` / `server-green` | the code that changes with a release |
| web (Angular SSR) | yes, `web-blue` / `web-green` | idem; each renderer calls its own slot's server (`http://app:<port>`) |
| PostgreSQL, Garage | no | the data; never recreated by a deploy, volumes never touched |
| Keycloak | no | its own database and sessions; see [Keycloak](#keycloak) |
| worker (outbox, Keycloak provisioning) | no, one | it moves to the new release after the switch; see [Jobs](#background-jobs) |
| Caddy | no | the stable edge; a switch changes a file it reads, not its configuration |

Both servers share the pod's network namespace with Garage, so the server's
rule that plain-HTTP S3 must be on loopback still holds; each slot listens on
its own ports (`VIETSTAR_HTTP_ADDR`, `VIETSTAR_GRPC_ADDR`), so the slots never
conflict. Container names, aliases and ports are fixed per slot; nothing is
renamed at a switch.

## How the switch works

Caddy reads two one-line files on **every request**:
`<state>/mounted-secrets/edge/live` and `.../preview`, mounted read-only at
`/etc/caddy/live`. Each holds a slot name. `map {file./etc/caddy/live/live}`
turns it into the slot's server and renderer addresses
(`infra/config/caddy/Caddyfile.candidate.tftpl`).

A switch is `demo.ps1` replacing that file atomically (write a temporary file,
rename it over the old one). There is no reload and no restart, so:

- no listener closes and no keep-alive connection is dropped;
- a request in flight finishes on the slot that took it; the next request
  goes to the new slot;
- the public URL, the TLS front (Tailscale Serve) and Caddy's process stay the
  same; Caddy's admin API is off.

A name other than `blue` or `green` is refused before anything is written; if
one reaches the file anyway, the request fails closed with 502 and never goes
to another upstream. An earlier design reloaded Caddy for each switch: the
edge test measured 5 connection resets in 133,397 requests over 7 reloads,
because a reload closes idle keep-alive connections. The file switch measured
none (`task test:blue-green`).

Keycloak's realm sends back-channel logouts to `http://server:8000`. The pod's
alias is now `app`; the edge holds the alias `server` and forwards only
`/api/auth/backchannel-logout` from its internal `:8000` listener to the live
slot, so the realm needs no change.

## When an upstream is down

A deploy never makes an upstream unreachable, but a crash or a stopped container can. The edge then answers itself:
502 when it gets no connection or the connection breaks, 504 when the renderer accepts a request and sends nothing for
30 s. A person who opens a page gets `infra/config/caddy/unavailable.html` with that status, on the live and the
preview origin; every other client gets the status and an empty body.

- **Who gets the page.** `GET` or `HEAD`, `Accept` that gives `text/html` the full quality, with nothing equal
  before it (every browser's does), or names it alone without `q=0`, and `Sec-Fetch-Dest: document` when the browser sends that header. Never `/api`, `/media`,
  robots, sitemaps, Keycloak's resources, gRPC content types, or an address that ends like a file.
- **What it needs.** Only Caddy: the page is part of the Caddyfile. It is sent with `Cache-Control: no-store` and
  `Retry-After: 30`, names no address or service, and holds no script. When Caddy, Docker or the machine is down,
  there is no page.
- **What cannot be replaced.** An answer the application gave, its own 5xx included, passes through. An answer that
  breaks off after its headers left is cut off, because a status cannot be taken back; if it breaks right after the
  headers, before Caddy passed them on, the browser sees a closed connection. Buffering whole answers would change that
  and is not worth the memory and the delay.
- **How long it takes.** `lb_try_duration` is how long a *failed* attempt is tried again, not a time limit: 5 s for the
  application, 30 s for Keycloak. The only time limit is the renderer's 30 s for response headers. A `POST` that
  reached an upstream is never sent again. The API, gRPC-Web and Keycloak have no limit: one that accepts a request and
  stays silent keeps the visitor waiting.
- **What operators see.** The probes `edge`, `website`, `server` and `keycloak` stay separate, since the status is kept
  ([monitoring](../infrastructure/monitoring.md#endpointdown)). Why a request failed is in Caddy's log.

## Deploy

```powershell
task demo:deploy -- -Image ghcr.io/kietpham-vn/vietstar-one:sha-<commit>
```

One deploy at a time: the per-instance lock refuses a second one. The steps,
each recorded in the [report](#reports-history-and-notifications):

1. **Schema plan.** `vietstar-admin migrate-plan` of the new release lists the
   pending migrations and classifies each as an expansion or a contraction
   (see [Migrations](#migrations-expand-and-contract)). A release older than
   the database, or one without `migrate-plan`, is refused. A pending
   contraction is refused unless `-ConfirmContract`.
2. **Infrastructure plan.** Terraform plans the idle slot without applying it. A
   release that also changes a shared container is refused here, before the
   backup and the migrations (see [Changes to shared containers](#changes-to-shared-containers)).
3. **Backup** (sealed with age when a recipient exists).
4. **Migrate** while the live slot keeps serving. Expansions do not break it.
5. **Start** the release in the idle slot (Terraform changes only that slot's
   containers and images: the plan is checked) and wait until both are healthy.
6. **Validate** through the preview origin with the smoke test: health
   and readiness (database), the storefront page, gRPC-Web, Keycloak's realm
   endpoints and sign-in redirect, security headers, exposure, secrets, and
   the containers the candidate needs
   ([What each smoke test requires](#what-each-smoke-test-requires)). If
   anything fails, the idle slot is removed; **traffic never reached it**.
7. **Switch** the live file. The previous slot becomes the **standby**.
8. **Shared services**: the worker moves to the new release (Keycloak only with
   `-UpdateKeycloak`); a resource snapshot of both slots is recorded.
9. **Observe** the live origin every 2 s for `observe_seconds` (default 120 s
   on the real demo, 30 s on verification instances, `-ObserveSeconds` per
   run): readiness, the storefront, a gRPC-Web catalog call and both slot
   containers' health. Three failures in a row, or a failed final smoke test,
   **roll back automatically**, when the previous slot can serve
   ([After a failure behind the switch](#after-a-failure-behind-the-switch)).

The standby is kept for `retain_minutes` (default 60) for an instant rollback.
`task demo:status` shows the slots, their roles and the preview address.

### After a failure behind the switch

The previous slot is a way back only if it passes validation: it may be the slot whose failure the deploy was
meant to fix. So before traffic returns, it is validated through the preview origin like any rollback target.
"Fails validation" below means that smoke test failed, for whatever reason: the slot itself, or a shared service
both slots need.

| Previous slot | New slot failed | What happens | Report and history |
|---|---|---|---|
| passes validation | any check | traffic and the worker return, the result is verified with a smoke test, then the new slot is removed | report `rolled-back`; history `auto-rollback` |
| passes validation, but the return or its verification fails | any check | nothing is removed; the live origin stays where the failed step left it, which is read back from Caddy | report `failed`, `recovery.outcome` `rollback-failed`, both errors kept apart, `recovery.live` the slot Caddy serves or `unknown` |
| fails validation | an availability check | traffic stays on the new slot; nothing is removed | report `failed`, `not-rolled-back`; history entry with `status: failed` |
| fails validation | a security check (hardening, published ports, credentials in the environment, or a missing protection in a response the slot did serve) | the live origin goes back to the previous slot anyway, so the unsafe release no longer serves; the site may not answer until the previous slot is repaired (this is not probed); nothing is removed | report `failed`, `fail-closed`, only once Caddy is seen to serve the previous slot |
| fails validation | a security check, and the live origin could not be moved or read back | the unsafe slot may still serve; nothing is removed | report `failed`, `containment-failed`, `recovery.live` the new slot or `unknown` |

Only the first row is called a rollback. The others end with a non-zero exit code, a message that names the live
slot, both failures and the next step, and both slots kept for a manual recovery: repair the previous slot or
deploy a fix, then `task demo:smoke`. A later `task demo:rollback` to an earlier release never picks one whose
deploy is recorded as failed. A slot that was kept is still a standby, though: an instant rollback returns to it
if it passes the rollback-target smoke test, whatever the history says about its release.

An instant rollback (`task demo:rollback` to the standby) that fails after its switch is not undone, since the
slot it left may be the reason for the rollback. Both slots are kept, the message names the slot Caddy serves,
and the history gets a `rollback` entry with `status: failed`, `recovery: rollback-failed` and `live`.

After an attempt to move traffic back, the live slot in the message, in `recovery.live` and in the history entry
(`live`) is the one Caddy is seen to serve through its mount, or `unknown` when that cannot be read: the slot
state proves nothing about traffic. `recovery` keeps each error apart: `original`, `previous` (why the previous
slot failed validation), `rollback`, `containment` (the routing or slot state step of the switch back) and `worker`
(the worker did not follow; it does not undo a verified containment).

- `containment-failed`: treat the new slot as unsafe and still serving. `task demo:status` and `task demo:logs`
  show the slots and the edge; repair the previous slot and return to it with `task demo:rollback`, or deploy a
  fix.
- `fail-closed`: the unsafe release no longer serves. That is all it says. The container checks (hardening,
  ports, environment) cover the whole instance, so a finding on the new slot's container or on the worker also
  fails the previous slot's validation; the message then says that the previous slot failed security checks
  too and must be inspected before it is trusted.
- `fail-closed` or `rollback-failed` where the switch back did not complete: Caddy may serve one slot while the
  saved slot state names the other as live. The message says so instead of proposing a deploy. Correct what
  stopped the write, then the instance's `slots.json` (`active`, and the `role` of both slots) and the release in
  its settings, before any deploy, rollback or cleanup: each of them would first route the live origin by the
  saved state.
- A history entry that cannot be written (it asks the engine for the image IDs) is said at the end of the
  message; the report still carries `recovery`.

### What each smoke test requires

Every smoke test runs the same HTTP, exposure, secret and hardening checks. What differs is which declared
containers must be running, because a recovery must not wait for the slot it is leaving:

| Scope | When | Must be running | May be down (reported as degraded) |
|---|---|---|---|
| `full` | `task demo:smoke`, after `demo:up` | every declared container | nothing |
| `candidate` | a deploy, before the switch | the slot being validated, PostgreSQL, the pod, Garage, Keycloak, Caddy, a test mailbox | the live slot, the worker |
| `rollback-target` | a rollback, before the switch | the same, for the slot being returned to | the live slot, the worker |
| `post-switch` | a deploy, after the switch | the live slot, the shared services, the worker | the slot just left |
| `post-rollback` | a rollback, after the switch | the same | the slot just left |

The worker runs the live release and the switch replaces it with the destination's, so it is required only
afterwards. A hardening finding (a privileged container, an added capability, a missing declared control, a port
on an undeclared address) fails every scope, for every container, the slot being left included. A container that
may be down is printed as a warning, added to the report as a `standby: degraded` step and recorded in the history
entry (`standby`: `healthy` or `degraded`); the deploy or rollback itself is recorded as succeeded, and its
last line says that the standby is degraded instead of ready. A rollback to a degraded standby is refused, and
`task demo:smoke` fails, until it is repaired or removed with `task demo:cleanup -- -Force`.

## Rollback

```powershell
task demo:rollback
```

- While the standby exists, rollback validates it on the preview origin and
  switches back at once: no rebuild, no pull, no restart of the standby.
- **The live slot does not have to be up.** A rollback, and a deploy of a fix,
  validate the destination slot and the shared services
  ([What each smoke test requires](#what-each-smoke-test-requires)): a
  crashed live server or renderer does not block the way back. A standby
  that is itself down, an unreachable database or a stopped shared service
  refuses the rollback before the switch, and the live origin is not touched.
- Afterwards (standby removed), rollback redeploys the previous release from
  the history into the idle slot, through the same validated path as a deploy.
  `-Image <release>` picks another release.
- **Refused when the database is not compatible.** The target release must know
  every applied migration, or every migration it does not know must be an
  expansion as classified by the live release. A contraction, or a migration
  the live release cannot classify, refuses the rollback (fail closed). Then
  roll forward with a fix, or (owner decision) restore the pre-deploy backup
  with `task demo:restore`, losing later changes. The database is never rolled
  back by a rollback.

## Cleanup and retention

```powershell
task demo:cleanup            # after the retention period
task demo:cleanup -- -Force  # now
```

Removes the standby slot's two containers once its retention has passed, then
release images that no slot, no container and none of the last three successful releases
in the history use (the shared Keycloak image is kept). The Terraform plan may
only delete the standby's containers and images: volumes, networks and shared
services are never touched.

## Migrations: expand and contract

A migration is an **expansion** when the release before it keeps working on
the migrated schema, and a **contraction** when it removes or changes what an
older release needs. `src/Vietstar.Migrations/SchemaCompatibility.cs`
classifies each migration from its operations, without a database:

| Expansion (automatic) | Contraction (automatic) | Needs a declaration |
|---|---|---|
| new tables, schemas, sequences | dropping or renaming a table, column, schema or sequence | raw SQL |
| nullable, defaulted or computed columns | dropping a primary key | altering a column |
| non-unique indexes | a required column without a default | a unique index or constraint on an existing table |
| unique indexes and constraints on new tables; dropping or renaming indexes and constraints | | anything else |

Declare what the analysis cannot decide with
`[SchemaPhase(SchemaPhase.Expand, "reason")]` or `SchemaPhase.Contract` on the
migration class; a reason is required, and a declared expansion with breaking
operations is still a contraction. `tests/Vietstar.Migrations.Tests`
(`SchemaCompatibilityTests`) fails when a migration is unclassified.

Ship a breaking change in two releases:

1. **Expand**: add the new shape; the new code writes both or reads either.
   Deploys and rolls back normally.
2. **Contract**, in a later release, once no release that may be rolled back
   to needs the old shape: `task demo:deploy -- -Image <release> -ConfirmContract`.
   The deploy warns that rollback past it is refused; take it outside busy hours.

`vietstar-admin migrate-plan` prints the plan as JSON
(`task demo:migrate-status` keeps the short form).

## Sessions

Sessions survive a switch: the BFF stores sessions in PostgreSQL and both slots
read the same Data Protection key ring (shared key file, keys in PostgreSQL),
so a cookie issued by one slot is valid in the other. Tokens stay server-side.
The rehearsal checks a signed-in session with `GetCurrentUser` every 250 ms
across every switch.

## Background jobs

Exactly one worker runs, from the live release. When it moves, Terraform
removes the old worker before it creates the new one, so two never run; the
outbox events written in the seconds between are delivered when the new worker
starts (leases and `SKIP LOCKED`, nothing is lost or delivered twice). Work the
servers do on a schedule (media sweep, permission catalog synchronisation)
takes a PostgreSQL advisory lock, so two slots never run it twice.

## Keycloak

Keycloak is shared. A deploy keeps the running Keycloak unless the release
should replace it (`-UpdateKeycloak`): its image is not layer-reproducible, so
every release image differs even when its content does not. Replacing it pauses
sign-in for the start-up time; Caddy waits up to 30 s for it instead of
answering 502, and existing BFF sessions are not affected.

## Reports, history and notifications

Every deploy, rollback and cleanup writes `<state>/<instance>/reports/<id>.json`
and `.md` (owner-only): release, previous release, slots, each step with its
time, migrations, backup, resource use while both slots ran, removed images and
the error. `deployments.jsonl` records the slot, the previous release, the
image references, the report and the status of each change, and
`task demo:history` prints it, oldest first. Each entry starts with its time
(UTC), action, release and revision; indented lines follow for the facts the
entry records, and only for those, so an entry from before a fact was recorded
shows no status or slot:

```text
2026-12-20T03:04:05Z  deploy            ghcr.io/<owner>/vietstar-one:sha-<commit>  revision <commit>
    status: failed; slot: green; recovery: not-rolled-back; live slot: green
    report: 20261220T030405123Z-deploy; backup: 20261220T030300Z-pre-deploy.tar.age
2026-12-20T04:10:00Z  auto-rollback     ghcr.io/<owner>/vietstar-one:sha-<previous>  revision <previous>
    slot: blue
    report: 20261220T040900456Z-deploy
    failed release: ghcr.io/<owner>/vietstar-one:sha-<commit>
```

`status` is `succeeded` or `failed` (a change that failed after the switch and
was not rolled back); `recovery` and `live slot` say how such a failure ended
and which slot the live origin points at; `standby` is `healthy` or `degraded`
after a change that stands. The backup is named without its directory
(`backups/demo/<prefix>/`). Only these fields are printed; the image
references stay in the file. A failed or
rolled-back change is announced on the console and, when the instance's
settings name `notify_github_repo` (`task demo:init -- -NotifyGitHubRepo
owner/repo`; needs `gh` signed in), as a GitHub issue with the report.

## Resources

While two slots run, the instance uses one more server and one more renderer:
up to +1280 MiB of limits (server 1024, web 256) on top of the 2928 MiB budget
(4208 MiB), for the deploy and the retention period. Each deploy report records
the use of every container right after the switch. Measured on a local
rehearsal instance, 2026-12-16, under the rehearsal's load:

| | Used | Limit |
|---|---|---|
| second slot's server | 94 MiB | 1024 MiB |
| second slot's renderer | 57 MiB | 256 MiB |
| whole instance, both slots (with its test mailbox) | 1083 MiB | 4304 MiB |

A deploy took 51 s from the schema check to the end of a 15 s observation.
Shorten `retain_minutes`, or run `task demo:cleanup -- -Force` once the
release is accepted, to return to the single-slot footprint. Raising the DEMO
budget is an owner decision.

## Changes to shared containers

A deploy step may change only its own slot, the worker and the release images.
A release whose Terraform configuration also changes a shared container (Caddy,
Keycloak, PostgreSQL, Garage) or the other slot stops at "This step may change
only its own slot", before the backup and the migrations. Nothing changed: the
previous release keeps serving, no slot is recorded for the refused one, and a
standby stays ready. The same check runs again when the slot is applied. Such
a release goes out with one full apply, which needs the owner's approval because it replaces the live slot in
place and removes the standby, so there is no slot to roll back to until the
next deploy:

```powershell
task demo:plan -- -Image <repo>:sha-<commit>
task demo:up -- -Image <repo>:sha-<commit>
```

Give both the release you intend to run: without `-Image` the plan is about the release that runs now. The plan is an
incomplete preview all the same. It leaves out the slot's own server and renderer and the removal of the standby, and it
can list Keycloak, which `demo:up` keeps. The configuration (Caddyfile, limits, healthchecks) comes from the checked-out
commit, not from the image.

`demo:up` takes no backup of its own: run `task demo:backup` first.

A deploy that is killed after it recorded its slot and before it started it
leaves a slot without containers in `slots.json`, and `demo:backup` fails with
"No such container". The next deploy, rollback or `task demo:cleanup` forgets
that slot.

Docker cannot change the healthcheck of an existing container, and the provider
plans that change as an update that does nothing. The script therefore plans a
replacement for every container whose healthcheck changes (`New-Plan` in
`infra/scripts/demo/stack.ps1`), so the full apply leaves no open plan behind.

## Converting an existing instance

An instance made before blue-green has no slot state. Converting it is one
full apply: the pod's alias changes (`server` to `app`), so Garage and Caddy
are recreated once with their volumes; the server becomes `server-blue` and the
renderer `web-blue`. PostgreSQL and every volume stay as they are. Rehearsed on
a verification instance made with the previous scripts (2026-12-16): the edge
refused connections for about 20 s, then the first blue-green deploy succeeded
and the data was intact. Because of that interruption, on the real demo it
needs the owner's approval and `-ConfirmSlotConversion`:

```powershell
task demo:up -- -ConfirmSlotConversion
```

Deploy, rollback and cleanup refuse to run on an unconverted instance.

## Rehearsals and tests

| Check | What it covers |
|---|---|
| `task test:blue-green` (in `task test:proxy`) | the edge alone, with stand-in slots: switching back and forth under continuous traffic fails no request; a request in flight finishes on its slot; the preview origin and the back-channel follow the files; unknown slots fail closed; Caddy never restarts |
| `task test:proxy:fallback` (in `task test:proxy`) | the page of an upstream that is down, with upstreams that fail on request: who gets it, status, headers, time limits, recovery, and that Terraform and the tests render the same Caddyfile |
| `task test:scripts` (`demo-recovery.tests.ps1`) | what each smoke scope requires: a stopped live server or renderer does not block a rollback or a deploy; a stopped destination, database or shared service does; hardening findings block in every scope; the history records a degraded standby. After a failure behind the switch: a verified automatic rollback, no rollback to a previous slot that fails validation, a rollback that fails, an unsafe new slot taken out of service only when Caddy is seen to serve the previous slot (routing refused, slot state not saved, worker not following, routing unreadable, previous slot unsafe too), an instant rollback that fails after its switch |
| `task test:scripts` (`demo-containment.tests.ps1`) | the real smoke test: which failed checks are security findings; a finding survives a later request or engine inspection that throws; no finding carries over to the next run; a rollback to an earlier release never picks one whose deploy failed |
| `task test:scripts` (`demo-retention.tests.ps1`, `demo-history.tests.ps1`) | image cleanup keeps the last three successful releases whatever failed after them, and never an image of a slot or container; what `task demo:history` prints for each kind of entry, and that it prints only known fields |
| `task test:scripts` (`slots.tests.ps1`) | a release that changes shared containers refused before any backup, and no slot left behind; the schema guards: unconfirmed contraction refused before any backup; rollback refused past a contraction or an unclassified migration; routing files; service order; resource snapshot |
| `task test:blue-green:rehearsal -- -From <release> -To <release>` | the whole procedure on a disposable instance (needs `VIETSTAR_DEMO_STATE_DIR`): a deploy refused because it changes the edge, one failing validation, one failing while live (automatic rollback), a successful deploy, an instant rollback and cleanup, under continuous load and with a signed-in session; fails on any failed request or lapsed session |
| CI `blue-green` job | the rehearsal with this commit's images (`scripts/ci/blue-green.sh`) |

Faults for rehearsals: `VIETSTAR_DEMO_DEPLOY_FAULT=pre-switch` or
`post-switch` makes the corresponding check fail. It works on verification
instances only; the real demo ignores it.
