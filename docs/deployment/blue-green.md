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
to another upstream. Both files always name a slot that exists. With one slot the preview origin follows the live
slot: the edge needs a slot name in the file, the origin is published on loopback only, and it then shows what the
public origin shows. With two it names the slot being validated, or the standby. A slot is removed only after the
preview origin left it, and never while Caddy routes an origin to it or cannot be asked; `task demo:up` is the exception: its full apply keeps the live slot only and removes a standby before it points the preview origin at the live slot, so until that step (or after a failure before it, until `demo:up` is repeated) the preview origin names a slot that is gone and serves nothing. An earlier design reloaded Caddy for each switch: the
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
   Until then clients get errors: a probe that fails takes longer than one that
   passes ([How long an automatic rollback takes](#how-long-an-automatic-rollback-takes)).

The standby is kept for `retain_minutes` (default 60) for an instant rollback.
`task demo:status` shows the slots, their roles and the preview address.

### After a failure behind the switch

The previous slot is a way back only if it passes validation: it may be the slot whose failure the deploy was
meant to fix. So before traffic returns, it is validated through the preview origin like any rollback target.
"Fails validation" below means that smoke test failed, for whatever reason: the slot itself, or a shared service
both slots need.

| Previous slot | New slot failed | What happens | Report and history |
|---|---|---|---|
| passes validation | any check | traffic and the worker return, the result is verified with a smoke test, then the preview origin follows the live slot and the new slot is removed | report `rolled-back`; history `auto-rollback` |
| passes validation, but the return or its verification fails | any check | nothing is removed; the live origin stays where the failed step left it, which is read back from Caddy | report `failed`, `recovery.outcome` `rollback-failed`, both errors kept apart, `recovery.live` the slot Caddy serves or `unknown` |
| fails validation | an availability check | traffic stays on the new slot; nothing is removed | report `failed`, `not-rolled-back`; history entry with `status: failed` |
| fails validation | a security check (hardening, published ports, credentials in the environment, or a missing protection in a response the slot did serve) | the live origin goes back to the previous slot anyway, so the unsafe release no longer serves; the site may not answer until the previous slot is repaired (this is not probed); nothing is removed | report `failed`, `fail-closed`, only once Caddy is seen to serve the previous slot |
| fails validation | a security check, and the live origin could not be moved or read back | the unsafe slot may still serve; nothing is removed | report `failed`, `containment-failed`, `recovery.live` the new slot or `unknown` |

Only the first row is called a rollback. The others end with a non-zero exit code, a message that names the live
slot, both failures and the next step, and both slots kept for a manual recovery: repair the previous slot or
deploy a fix, then `task demo:smoke`. A later `task demo:rollback` to an earlier release never picks one whose
last deploy or rollback failed behind the switch, the release of the first row included
([Rollback](#rollback)). The new slot that was kept is recorded as `failed`: it stays for diagnostics, and a
rollback does not return to it unless `-Force` says so ([Standby eligibility](#standby-eligibility)).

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
  stopped the write; the next deploy, rollback or cleanup then makes the saved state follow the routing and stops
  ([After an interrupted switch](#after-an-interrupted-switch)).
- A history entry that cannot be written (it asks the engine for the image IDs) is said at the end of the
  message; the report still carries `recovery`.

### How long an automatic rollback takes

An automatic rollback is **not zero downtime**. From the moment the new slot fails until the live origin is back on
the previous slot, clients get errors: 37 s when the new slot's server stops right after the watch begins, about
51 s when it stops later in the window or accepts connections without answering. Almost all of it is the time to
notice the failure; the way back takes 1 s.

Measured on rootless Podman 6.2.1, 2026-12-29, on a verification instance (`observe_seconds` 30), three deploys
per case. The live origin was asked for `/api/readyz` and `/` every 100 ms, each request on its own connection;
the fault was put on the new slot's server container once `Watching slot ...` was printed.

**The server stopped** (`podman stop`; the edge's connection is refused at once):

| Phase | Measured | What sets it |
|---|---|---|
| switch to the start of the watch | 5.7 to 6.0 s | the worker is replaced with the new release first (step 8). Nothing probes the live origin in this time: a failure here is noticed when the watch starts |
| the failure to the next probe | 0 to 2 s | the pause between two probes |
| three failed probes in a row | 34.3 s | 3 probes of 10.1 s and 2 pauses of 2 s. A probe sends its three requests one after another; two of them go to the server, and the edge tries a server that refuses for 5 s (`lb_try_duration`) before it answers 502. Probes are 2 s apart only while they pass |
| **noticed** (the failure to `observe: failed`) | **36.3 and 36.4 s** | the two rows above |
| the failed slot's logs into the report | 0.1 s | |
| validation of the previous slot through the preview origin | 0.8 to 1.0 s | the `rollback-target` smoke test; the slot runs and answers at once |
| the routing file replaced and read back from Caddy | under 0.1 s | Caddy reads the file on every request, and again on every retry (250 ms apart) |
| **back** (`observe: failed` to the live origin on the previous slot) | **0.9 to 1.1 s** | |
| the failure to the live origin back | 37.3 and 37.5 s | |

In the second of these deploys the server stopped 11.9 s after the watch began. Two failed probes fitted before the
30 s ended, so the watch ended without three; the last smoke test then failed, after 25.9 s, since its five
requests to the server wait 5 s each. Noticed after 50.6 s, back 0.9 s later. By these durations, three failed
probes fit only when the failure begins in about the first 4 s of a 30 s window, or the first 94 s of the real
demo's 120 s.

What clients got, by when the request began:

| Request | Answer | From | For |
|---|---|---|---|
| the server's routes (`/api`, `/media`, gRPC-Web, robots, sitemaps) | 502 with an empty body, 5.0 s after the request began | the edge: no connection to the slot's server ([When an upstream is down](#when-an-upstream-is-down)) | 32.0 and 32.3 s (46.3 s in the late case) |
| pages | 503 with the renderer's own page, in a median 24 ms | the new slot's renderer, which still runs and cannot reach its server. The edge passes an answer of the application on, so this is not `unavailable.html` and carries no `Retry-After` | 37.0 and 37.4 s (51.3 s) |

The server's routes fail for 5.1 s less than the pages: a request that the edge is still retrying when the file
is replaced is tried on the previous slot and answered 200 (all 43 such requests of each deploy). Pages answered 200
again within 0.1 s of the replacement.

**The server frozen** (its process stopped with `SIGSTOP`: it keeps its listener and answers nothing):

| | Measured | What sets it |
|---|---|---|
| noticed | 49.8, 51.1 and 51.1 s | a probe ends when its first request reaches the client's 15 s limit. Two such probes fit into 30 s; the last smoke test then fails at its first request to the server, 15 s later |
| back | 0.9 to 1.0 s | as above |
| the server's routes | no answer for as long as the client waits | the edge sets no time limit for the API. Once the frozen listener's queue was full, the edge answered 502 after 6.3 s (no connection in time). Requests the frozen server had accepted stayed open after the switch back, until the failed slot was removed 11.5 to 11.9 s later, and then got 502: a request in flight ends on the slot that took it |
| pages | 503 from the renderer, 5 s after the request began, for 50.5 to 51.9 s | the renderer's own limit for its server |

A release that answers with errors of its own (500s) is noticed fastest, since no probe waits: three probes and two
pauses. That case was not measured here.

What the operator sees: `Watching slot <new> for <n> s ...`, then nothing until the warning
`observe failed: Slot <new> failed while live: ...` (or `Smoke test failed: ...` when the watch ended first),
`Checking that slot <previous> (...) can serve again ...` with its smoke test, `Rolling back to slot <previous>
automatically ...` and `Edge: live slot <previous>, preview slot <new>.` From that line on clients are served
again. The worker then returns to the previous release, the result is verified and the failed slot is removed,
which took another 12 s; the command ends with exit code 1. The report (`rolled-back`) dates each step: `observe:
failed` is when the failure was noticed, and the second `rollback: running` is written right before the live
origin moves back.

### After an interrupted switch

Three records say which slot is live: the routing files as Caddy reads them (where requests go), `slots.json`
(what the next action acts on) and the release in the settings (what the worker runs). A switch writes them in
that order. Only the first is proof, so the others are made to follow it and never the reverse: moving traffic to
match a file would put a slot live that nothing validated.

**When a step of the switch fails** (deploy or rollback, the process still runs), the switch is undone: both
routing files and the saved slot state as they were, then the routing is read back from Caddy.

| The switch failed at | What is left | Report, history | What to run |
|---|---|---|---|
| the routing files (none, or only the live one written), the read-back, the slot state or the release in the settings, and the undo is verified | Caddy serves the previous slot and the saved state names it; the new slot is kept as it was (a candidate, or the standby of a rollback); the worker did not move | `failed`, `recovery.outcome` `switch-undone`, `live` the previous slot | **retry**: correct the cause (disk space, the mount) and repeat the deploy or rollback; `task demo:cleanup` removes a candidate that is not wanted |
| any of these, and the undo failed or the routing cannot be read | both slots kept; the live slot is the one Caddy shows, or `unknown` | `failed`, `switch-interrupted`, `live` that slot or `unknown`, both errors | correct the cause, `task demo:status`; then any deploy, rollback or cleanup, which starts with the check below |
| the worker, the observation or the last smoke test (after the switch) | see [After a failure behind the switch](#after-a-failure-behind-the-switch) | | |
| the history entry of a change that stands | the change stands; the report gets a `history: failed` step | `succeeded` | nothing; the release is missing from `task demo:history` |

**Before every deploy, rollback and cleanup** the routing is read from Caddy and compared with the saved state.
This is also what a process that was killed in the middle of a switch leaves to:

| Caddy shows | Saved state | What the action does | Kind |
|---|---|---|---|
| the slot the state names as live | | runs. A preview origin that points elsewhere than the standby (or the live slot, when it is alone) is corrected first. If the settings name another release than the live slot runs, a warning says that the worker may still run the old one; a deploy or rollback that completes records it again | normal |
| another slot, which the state holds | names the other one | **reconcile**: the saved state follows the routing (that slot `live`, the other the standby with a new retention), then the worker and the settings; no traffic moves and nothing is removed. The history gets a `reconcile` entry with `status: interrupted` and the standing the slot had. The action that was asked for is **not** run, because it was chosen for another state: check `task demo:status`, then repeat it. `task demo:rollback` returns to the previous release; deploying the release again validates and observes it | reconcile |
| another slot, which the state does not hold | | nothing; **operator**: `task demo:status`, `task demo:logs -- -Service caddy`. `task demo:up -- -Force` applies the recorded release in full and points both origins at it (owner decision on the real DEMO); without `-Force`, `task demo:up` stops like the other actions | operator |
| nothing: Caddy cannot be asked | | nothing; the message says that the live slot is unknown. Start the instance (`task demo:start`) or repair the edge, then repeat. `task demo:up` stops the same way, also at a Caddy container that exists and does not run: it does not start one ([DEMO runbook](demo.md#everyday-operations)) | operator |

A slot that an interrupted switch left live is `unverified`: it passed validation on the preview origin but not
its observation. If the worker cannot follow during a reconcile, that is said, the settings keep the old release,
and a rollback is still possible. After a successful recovery `task demo:plan` must report no changes: the slots
Terraform runs come from `slots.json` and the worker's image from the settings.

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
- The standby must hold a verified release ([Standby eligibility](#standby-eligibility)).
- Afterwards (standby removed), rollback redeploys the previous release from
  the history into the idle slot, through the same validated path as a deploy.
  `-Image <release>` picks another release.
- **The release from the history is one whose latest outcome stands.** It is the
  last entry that stood (neither `failed` nor `interrupted`) of another release
  than the live one, unless that release has since failed behind a switch
  (`status: failed`, except a switch that was undone or never reached it), been
  left live by an interrupted switch (`interrupted`, unless the reconcile found
  it in a slot that was `verified` or `degraded` before), or failed while live and
  been rolled back automatically (the `failed release` of an `auto-rollback`
  entry). An earlier success of such a release does not make it a way back: it
  is passed over, with a warning that names it and the reason, for the last
  release before it that stood. When none is left, the rollback stops with
  "No earlier release in the history is a rollback target", names each release
  and its reason, and changes nothing. A later deploy or rollback of the
  release that stood makes it a target again. A history with a line that is not
  an entry (a write that was cut) chooses nothing either, since that line may
  be such a failure, and `-Force` does not change that: `-Image` names the
  release. The line stays in the file until the owner removes it. `-Image <release>` redeploys the
  release it names whatever its record; `-Force` redeploys the last one
  regardless, with a warning, and the history entry gets `operator override`
  (`failed` or `unverified`). Either way it goes through validation, the
  switch and the observation window like any deploy.
- **Refused when the database is not compatible.** The target release must know
  every applied migration, or every migration it does not know must be an
  expansion as classified by the live release. A contraction, or a migration
  the live release cannot classify, refuses the rollback (fail closed). Then
  roll forward with a fix, or (owner decision) restore the pre-deploy backup
  with `task demo:restore`, losing later changes. The database is never rolled
  back by a rollback.

### Standby eligibility

Each slot records a `standing` in `slots.json`, shown by `task demo:status` when it is not `verified`:

| Standing | Meaning | `task demo:rollback` to it as the standby |
|---|---|---|
| `verified` | it was live and passed what its deploy or rollback checked | at once, after validation |
| `degraded` | verified, but its containers were down when traffic left it | once its containers run again and it passes validation |
| `unverified` | a candidate, or a slot an interrupted switch left live | refused |
| `failed` | its deploy or rollback failed behind the switch; once it is not live it is kept for diagnostics only, until its retention ends or `task demo:cleanup -- -Force` | refused |
| `operator-selected` | a rollback returned to it with `-Force` although it was not verified | refused |

A refused standby is never chosen silently, and never replaced silently either: the rollback stops and names the
three ways on. `task demo:rollback -- -Image <release>` redeploys an earlier release into that slot, replacing
it. `task demo:rollback -- -Force` returns to the slot as it is, if it passes the rollback-target smoke test; a
warning says so, the slot is recorded as `operator-selected` and the history entry gets `operator override` with
the standing it had. `task demo:cleanup -- -Force` removes it.

A slot state written before standings existed still loads. A candidate is read as `unverified`. Any other slot
is read as `failed` when the last history entry of its release has `status: failed`, and as `verified`
otherwise, which is how it was treated before; the field is written at the next switch, and by a reconcile
before it changes the roles, so a candidate that an interrupted switch left live stays `unverified`.

A recorded `verified` is held against the history in the same way: when the last history entry about that slot
and release has `status: failed` (a rollback that failed behind its switch and whose `failed` could not be saved
in the slot state), the slot is read as `failed` and is not a rollback target without `-Force`. A later entry that
succeeded makes it `verified` again. Every other recorded standing is read as it is.

## Cleanup and retention

```powershell
task demo:cleanup            # after the retention period
task demo:cleanup -- -Force  # now
```

Removes the standby slot's two containers once its retention has passed, then
release images that no slot, no container and none of the last three successful releases
in the history use (the shared Keycloak image is kept). The Terraform plan may
only delete the standby's containers and images: volumes, networks and shared
services are never touched. The preview origin is pointed at the live slot first, and the slot Caddy serves the
live origin from is never removed, whatever the saved state says.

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

`status` is `succeeded`, `failed` (a change that failed at or after the switch and
was not rolled back) or `interrupted` (a `reconcile` entry: the release a switch
left live without finishing); `recovery` and `live slot` say how such a failure ended
and which slot the live origin points at; `standby` is `healthy` or `degraded`
after a change that stands; `operator override` is the standing of a standby that
`-Force` returned to, or what was known of a release that `-Force` redeployed
from the history. An entry that failed or was interrupted is never the one a rollback
redeploys, and neither is a release whose latest outcome is one of those or the
`failed release` of an automatic rollback ([Rollback](#rollback)); a failed or interrupted entry
takes no place among the three kept by the image cleanup. The backup is named without its directory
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
task demo:backup
task demo:up -- -Image <repo>:sha-<commit> -Force
```

`-Force` is required because the release is not the one the live slot runs: without it `demo:up` stops and changes
nothing, and without `-Image` it applies the live slot's release again. That `-Force` decides the release and
nothing else: where the routing disagrees with the saved slot state, `demo:up` still stops, and that is settled
first, without `-Image`.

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
| `task test:scripts` (`demo-switch.tests.ps1`) | the forward switch with the real routing files and a stand-in for Caddy's view of them: each step that fails (routing write, half a routing write, read-back, slot state, settings) is undone and verified, or reported with the slot Caddy shows or `unknown`; the next deploy, rollback or cleanup reconciles the saved state to the routing and stops, or stops for the operator; the preview origin after every removal; no removal of a slot Caddy routes to; which standby a rollback returns to, with `-Force` and with a slot state from before standings; repeated deploys keep one live slot with routing, state, settings and worker in agreement |
| `task test:scripts` (`demo-containment.tests.ps1`) | the real smoke test: which failed checks are security findings; a finding survives a later request or engine inspection that throws; no finding carries over to the next run; a rollback to an earlier release never picks one whose deploy failed, nor one that deployed and has failed behind a switch since (automatic rollback, each recovery outcome, an interrupted switch) unless it is named or `-Force` is given; it names what it passed over and stops when nothing is left |
| `task test:scripts` (`demo-retention.tests.ps1`, `demo-history.tests.ps1`) | image cleanup keeps the last three successful releases whatever failed after them, and never an image of a slot or container; what `task demo:history` prints for each kind of entry, and that it prints only known fields |
| `task test:scripts` (`slots.tests.ps1`) | a release that changes shared containers refused before any backup, and no slot left behind; the schema guards: unconfirmed contraction refused before any backup; rollback refused past a contraction or an unclassified migration; routing files; service order; resource snapshot |
| `task test:blue-green:rehearsal -- -From <release> -To <release>` | the whole procedure on a disposable instance (needs `VIETSTAR_DEMO_STATE_DIR`): a deploy refused because it changes the edge, one failing validation, one failing while live (automatic rollback), a successful deploy, an instant rollback and cleanup, under continuous load and with a signed-in session; fails on any failed request or lapsed session |
| CI `blue-green` job | the rehearsal with this commit's images (`scripts/ci/blue-green.sh`) |

Faults for rehearsals: `VIETSTAR_DEMO_DEPLOY_FAULT=pre-switch` or
`post-switch` makes the corresponding check fail. It works on verification
instances only; the real demo ignores it.

### Traffic harness

`task test:blue-green:traffic` measures what concurrent clients see during the procedure. It runs the deploy,
rollback, cleanup, switch and recovery functions of `demo/slots.ps1`, `demo/switch.ps1` and `demo/recovery.ps1`
unchanged, with the pinned
Caddy, the edge template and the routing files, on a disposable internal network of the selected runtime (rootless
Podman or Docker). The slots are stand-ins that name their release in every answer. Terraform, the smoke test, the
worker, backups and migrations are stand-ins too (`infra/scripts/tests/traffic-fixture.ps1` lists them), so it
complements the rehearsal on a real instance and does not replace it. It publishes no port, limits the memory of
every container, removes what it created, and refuses to start with less than 1 GiB of memory available.

```
task test:blue-green:traffic                                        # 1, 5 and 10 clients, all 22 scenarios, about 30 minutes
task test:blue-green:traffic -- -Concurrency 5 -Scenario 2,8,16     # some of them
task test:blue-green:traffic -- -Concurrency 1,5,10,20              # 20 clients run only with 3 GiB of memory available
```

Each client sends a page, an API call, a gRPC-Web call and a session-bound call in an order fixed by `-Seed`, about
`-PaceMs` apart, and classifies every answer: `ok` (the content of that kind, from a release that may answer),
`http-<status>`, `connection`, `timeout`, `wrong-release` (a slot that must not answer did), `fallback` (the edge's
page of [When an upstream is down](#when-an-upstream-is-down)) and `invalid` (a 2xx with other content). A scenario
moves through phases: a warm-up, a stable baseline, its own steps, and a closing observation. For each phase it
declares the releases that may answer and the failures it expects, for example the fallback page for pages while the
live renderer is stopped. A request counts in the phase in which it started, and is checked against that phase's releases. The one exception
is a request that was sent just before a switch was announced and ended after it: it may be answered by either
side of that switch, since it can reach the edge after the routing changed. The observation after a switch has no
such exception.

How to read `artifacts/traffic/traffic-results.md` (and `traffic-results.json`, which has every phase and the first
unexpected failures with their times; for a scenario that failed, `traffic-edge-<clients>-<scenario>.log` beside them is Caddy's log of it, which shows
what the edge did with such a request):

- **Expected failures** are the outage the scenario causes on purpose. They are counted and never fail a run.
- **Unexpected failures** are everything else: a failed request outside a declared outage, an answer from the wrong
  release, a request that failed during a switch. One of them fails the run, as does a failed check of the slot
  state, routing or history, or a scenario that outlasts its time bound.
- Latencies (p50, p95, p99, max) are of the `ok` answers. Deploy, switch, rollback and recovery durations are
  measured around the product's own steps. Container CPU and memory are the runtime's `stats`; a container without
  a reading shows `unavailable`.
- The runs are bounded. They show what happened to these requests on this machine, not that no request can ever fail.

| # | Scenario | Mode | What it expects |
|---|---|---|---|
| 1 | stable environment | real | nothing fails |
| 2 | successful deployment | real | nothing fails; only the old release answers before the switch, only the new one after it |
| 3 | successful instant rollback | real | the same, back to the standby |
| 4, 5 | candidate not ready; candidate does not start | real | the deploy fails before the switch; the live release answers throughout |
| 6 | pre-switch validation failure | real | the same; the failing candidate is seen on the preview origin only |
| 7 | post-switch failure without a way back | real | the new release's 500s from its failure until it is repaired; no rollback, both slots kept |
| 8 | automatic rollback | real | the new release's 500s from its failure until the traffic is back; nothing after |
| 9 | previously degraded live slot | real | the fallback page for pages until the switch; nothing after |
| 10, 11 | live renderer stopped; live server stopped | real | the fallback page for pages, or 502 for the server's requests, until the container answers again |
| 12 | worker reconciliation failure | real, worker simulated | nothing fails; the traffic goes to the new release and back |
| 13, 14 | concurrent deployment attempts; lock contention | real, `demo.ps1` lock | nothing fails; every second operation stops at the instance lock |
| 15 | interrupted deployment before the switch | real, state constructed | nothing fails; the leftover slot is no rollback target and the repeated deploy replaces it |
| 16 | interrupted forward switch | real, state constructed | nothing fails; the next operation (a forced cleanup) reconciles and stops: the routing stays, the saved state follows it, the history gets the `reconcile` entry, the previous slot is kept and the slot left live is `unverified`. The rollback to the previous release then succeeds, and the `unverified` slot is refused as a rollback target |
| 17 | routing metadata mismatch | real, state constructed | nothing fails; the next deploy reconciles and stops in the same way and replaces no slot; repeated, it deploys into the standby |
| 18 | preview after cleanup | real | the preview origin names an existing slot after a cleanup and after an automatic rollback |
| 19 | failed standby eligibility | real, worker simulated | nothing fails; a stopped standby is refused before the switch; a slot whose deploy failed is recorded as `failed` and refused; with `-Force` the rollback returns to it and records it as `operator-selected` |
| 20 | repeated deployment | real | three deploys in a row, nothing fails |
| 21 | failed cleanup recovery | real | a removal that fails is reported, the traffic stays, a repeated cleanup succeeds |
| 22 | security after recovery | real | after an automatic rollback the edge still replaces a claimed client address, strips identity headers and keeps the preview origin off the failed release |

In scenarios 10 and 11 the recovery duration includes what the runtime's network needs to reach a restarted
container. On rootless Podman that was 20 to 30 s: the container comes back with a new MAC address at the same IP
address, and Caddy's connections to it time out until its neighbour entry is renewed. A container that is
replaced is not affected: Podman gives it the next address, and Caddy looks its name up again for every connection
it opens.

Caddy keeps the connections it has open to an upstream under the upstream's name, and uses one again as long as
nothing closed it. A container that stops closes its connections, so Caddy drops them. The stand-ins are Bun
servers, whose listener completes a connection only with its first byte or after one second: a connection Caddy
opened less than a second ago and has not used yet is unknown to a stand-in that is killed, nothing closes it, and
the next request Caddy sends on it, to an address that no longer exists, gets no answer until the client gives up
(a `timeout` after 12 s, status 499 in Caddy's log). Between scenarios the fixture therefore waits two seconds
before it removes the stand-ins. Inside a scenario the same can still happen to a stand-in that is killed or removed
within a second of such a connection; the product's servers complete every connection at once and are not
affected. `VIETSTAR_TRAFFIC_TRACE=1` shows such a request: it keeps, for every scenario, a directory
`traffic-trace-<clients>-<scenario>` (every request with its identifier, start, duration, class, the phase in which
it started and the one in which it ended; what each stand-in received; the moments of the harness's own steps) and
Caddy's log beside it.

"State constructed" means the harness writes the slot state and routing an interruption would leave; it does not
kill a process. Scenarios 15 to 19 assert what the procedure is meant to guarantee, so they fail on a version that
does not. The first deploy of an instance (Terraform's) is not covered: it needs the whole stack.

The harness is not part of CI: a full run takes about half an hour, its numbers depend on the machine, and the
`blue-green` job already rehearses the procedure on a real instance. Its classification, statistics and verdicts are
unit tests (`scripts/perf/traffic.test.ts`, in `task test:ci`).
