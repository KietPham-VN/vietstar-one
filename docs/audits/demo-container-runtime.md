# DEMO on rootless Podman

Baseline `dae99c7`, CachyOS (kernel 7.4.0-5), cgroups v2 with `cpuset cpu io memory pids` delegated to the user
manager, rootless Podman 6.2.1 (crun, Netavark, overlay, pasta), Terraform 1.17.3 with provider
`kreuzwerker/docker` 4.7.0. No Docker Engine on the host. Every run used a disposable verification instance with its
own state directory, subnet and ports, and synthetic credentials; each was removed afterwards. Amends
[ADR 0017](../adr/0017-local-container-runtimes.md).

## Findings

| ID | Severity | Where (baseline) | Observed | Fix | Status |
| --- | --- | --- | --- | --- | --- |
| D1 | P0 | `infra/scripts/demo.ps1` (`Select-DockerEndpoint`) | DEMO accepted only a Docker context and Engine 28; the 28 minimum exists for loopback-only publishing (`lib/setup-checks.ps1`), which pasta also provides (listener on `127.0.0.1` only, connection from the LAN address refused) | The shared resolver, a per-instance runtime record, refusal of a switch and of ambiguous ownership (`demo/runtime.ps1`) | Fixed |
| D2 | P0 | `environments/demo/main.tf` | No `container_runtime` reached the modules; the pod hard-coded Docker's option forms and log driver | Runtime and capability inputs, as in the candidate | Fixed |
| D3 | P0 | `modules/caddy/main.tf` | The structured bind mount of the routing directory did not read back: every plan replaced Caddy | `volumes` block on Podman | Fixed; repeated plans empty |
| D4 | P1 | `demo.ps1`, `demo/*.ps1` | Direct `docker` calls; `image-build` used Buildx | The selected CLI; `podman build --layers` with the per-image ignore file | Fixed |
| D5 | P1 | `demo.ps1` (`Initialize-Garage`) | `garage.ps1` probed for Docker | Passes the selected runtime | Fixed |
| D6 | P1 | `demo/slots.ps1` (`Set-EdgeRouting`) | Podman's `oom_score_adj` warning on standard error was merged into the value compared with the slot | `Invoke-NativeCapture` keeps output, diagnostics and the exit code apart; diagnostics are still printed | Fixed |
| D7 | P1 | `Caddyfile.candidate.tftpl`, `environments/demo/main.tf` (`forwarder`) | Connections through the published port reach Caddy from Caddy's own address (`.10` of the subnet), not the gateway Caddy trusts, so Tailscale Serve's `X-Forwarded-For` is ignored and every client shares one address. A forged header is ignored too | After this report: the edge trusts the peer of the instance's engine, Caddy's own address on Podman (`modules/caddy`, `published_port_peer`; `task test:proxy:client-ip`). An instance applied before the fix needs another apply | Fixed; a real request through Tailscale Serve is still to be checked ([runbook](../deployment/demo.md#proxy-trust-and-client-addresses)) |
| D8 | P1 | `demo.ps1` (`Invoke-RemoveInstance`) | Podman refused to remove the pod while containers joined it; removal stopped halfway | Dependency order without `--depend`; refusal when a container outside the instance joins one of its namespaces or mounts one of its volumes | Fixed |
| D9 | P2 | `demo.ps1` (`Test-Provisioned`) | A first deploy interrupted after the pod existed made the next `deploy` fail with "images not set"; `up` recovers | Not in this change | Open |

### The `oom_score_adj` warning

The user manager runs with `OOMScoreAdjust=100` and its services, `podman.service` among them, with 200. Docker's
API asks for `OomScoreAdj=0`; an unprivileged process cannot lower its OOM score, so Podman keeps 200 and warns on
every container start and `exec`. The containers are as likely to be chosen by the OOM killer as the user's other
services. Raising the priority needs root, so the warning stays visible and parsed output no longer includes it.

## Review findings R01–R06 (2026-12-28)

Each was checked against the code before it was changed; each was confirmed.

| ID | Finding | Root cause | Fix | Evidence |
| --- | --- | --- | --- | --- |
| R01 | Removal began before every object was inspected | Containers and volumes were deleted, then networks were listed and checked; an outside container attached to the network made the network removal fail after the rest was gone, and objects named like the instance but unlabelled or labelled for another purpose were skipped silently | `demo/removal.ps1`: one preflight over every container (stopped ones too), volume and network of the engine, then deletion by ID, each object re-checked by its labels just before | `demo-removal.tests.ps1`; on Podman, an outside container on the network, a stopped one mounting a volume, one joining the pod and an unlabelled `vietstar-one-demo-r2a-stray` volume each refused with all 11 containers, 4 volumes, the network, the workspace and the private state intact |
| R02 | The private state went first; the workspace deletion ignored its exit code | `Remove-Item` of the private directory ran before `terraform workspace delete -force`, whose stderr was discarded and exit code unchecked | Workspace identity checked in the preflight (its state declares only the instance's containers); deletion without `-force` when its state is empty; every Terraform exit code checked with its output in the error; the private directory last | Unit tests of a failed deletion, its retry, a retry after the workspace is gone and the default workspace; on Podman a second `remove-instance` after a complete one succeeds and deletes nothing |
| R03 | An interrupted Podman init could become a Docker instance | init wrote `runtime.json` after `settings.tfvars.json`, and an instance with settings but no record counts as a Docker one | The record is written first; secrets or settings without a record mean a legacy Docker instance; `Write-PrivateJson` creates the temporary file private and removes it when the rename fails | Unit tests for each interruption point and a parse-tree check of `Invoke-Init`'s order; on Podman an init killed right after `runtime.json` appeared, then with the settings moved away: `VIETSTAR_CONTAINER_RUNTIME=docker` refused with "runs on podman", and a repeated init completed on Podman |
| R04 | A failed ownership query counted as "no foreign objects" | `Find-ForeignRuntimeObjects` warned and returned nothing | It reports absent (not installed, unsupported, or the engine answered with nothing), present, or unknown (engine unavailable, endpoint not accessible, listing failed) with the reason; unknown refuses `remove-instance` and `restore` of an unrecorded instance until `VIETSTAR_CONTAINER_RUNTIME` names its engine, and warns otherwise | Unit tests with a stand-in `podman` for each outcome; recorded instances are not affected |
| R05 | Docker only warned about hardening differences | Docker could not be tested here when the check was added | Findings carry a severity: security controls and running state fail on both engines; memory limits and log drivers are warnings; the only runtime-specific rule is the capability check (bounding set on Podman, `CapDrop` on Docker) | CI's Docker blue-green rehearsal ran three smoke tests before this change with no difference reported, so enforcing adds no false failure there |
| R06 | Inspect output did not prove a container ran | Only presence was checked, and a missing name made the whole inspect fail; the HTTP checks do not reach the worker, Garage, the standby slot or a test mailbox | Containers are listed first; a missing one is "declared but does not exist", one not running is reported with its status; `start = false` is respected | On Podman, a stopped worker failed "Declared containers are running (… worker is exited, not running)"; it passed again once started. The same run showed that the "not published" check crashed on a stopped container; fixed |

The repeated rehearsal also found that the new smoke summary failed under strict mode when a severity had no
finding; it was fixed before the run above.

## Review findings R07–R09 (2026-12-28)

All three were confirmed against the code at `ff2347d` and by a failing test or rehearsal before the fix.

| Finding | Root cause | Fix | Evidence |
|---|---|---|---|
| R07 Smoke checks block recovery | The running-state check added for R06 covered every declared container in every smoke test. A rollback validates its standby with that smoke test, so the stopped container that caused the rollback failed it; so did the post-switch test, and a deploy of a fix. | Five smoke scopes: `full`, `candidate`, `rollback-target`, `post-switch`, `post-rollback`. A recovery requires its destination slot and the shared services, reports the slot it leaves as degraded (report step and history field `standby`), and still fails on every hardening finding. | `demo-recovery.tests.ps1` (14 cases); rehearsal below |
| R08 Runtime family is not engine identity | `runtime.json` holds `docker` or `podman`. With another engine of the same family selected, the inventory was empty, the preflight had nothing to refuse, and `remove-instance` deleted the workspace with `-force` and the private state while the objects stayed on the first engine. `deploy` on that engine would have created a second, empty instance. | Every changing action requires the selected engine to know a network or container ID from the Terraform state (`demo/ownership.ps1`). An engine that cannot be listed is refused. `remove-instance` records what it deleted, so a retry is told apart from another engine. `-ConfirmEngineReplaced` is the documented way out. | `demo-ownership.tests.ps1` (12 cases), `demo-removal.tests.ps1` (5 new cases); the failing case before the fix removed the workspace |
| R09 Action classification | Only `remove-instance` and `restore` refused when the other engine of an unrecorded instance could not be asked. `init` of such an instance wrote the guessed runtime into `runtime.json`, after which nothing asked again. | Six classes (read, new, persist, change, recovery, destructive; [runbook](../deployment/demo.md#engine-ownership)). A guess is acted on, or recorded, only when the Terraform state proves the engine; the proof needs one engine, so single-runtime hosts are not affected. | `demo-ownership.tests.ps1`: every action of `demo.ps1` has a class; init of a legacy instance |

### Rollback rehearsal (R07)

Disposable instance `r3a` on rootless Podman 6.2.1, releases A and B built from the same commit, B live and A the
standby, `-ObserveSeconds 5`. "Before" is `ff2347d` run from a second worktree against the same instance; the live
origin is probed as `/api/readyz` and `/`.

| Scenario | Before | After |
|---|---|---|
| Live server stopped, `demo:rollback` | refused after 3.8 s: `Declared containers are running (…-server-green is exited)`; live origin stays 000/503 | rolled back in 11.1 s; live origin 200/200; history `rollback … standby: degraded` |
| Live renderer stopped, `demo:rollback` | refused after 3.9 s, same check; live origin stays 200/000 | rolled back in 11.3 s; live origin 200/200 |
| Live server stopped, `demo:deploy` of a fix | refused before the switch after 34.3 s, and the slot it had started was removed; live origin stays 000/503 | deployed in 40.6 s; live origin 200/200; history `deploy … standby: degraded` |
| Standby server stopped, `demo:rollback` | | refused before the switch (readiness and the running check of the destination); live origin stays 200/200, slots unchanged |
| PostgreSQL stopped, `demo:rollback` | | refused in 2.5 s at the schema check; slots unchanged |
| Garage stopped, `demo:rollback` | | refused: `Declared containers are running (…-garage is exited)`; slots unchanged |
| `demo:smoke` with the broken standby | | fails: `…-server-green is exited, not running` |
| Everything started again | | `demo:smoke` passes; `demo:plan` reports no changes |

Every deploy and rollback of the rehearsal also passed the engine-ownership check with the real Terraform state,
which shows that the IDs the provider records are the ones Podman lists. The instance was then removed (11
containers, 4 volumes, 1 network, the workspace); a second removal found nothing, and the host was back at its 28
containers, 16 volumes and 5 networks.

## Review findings R10–R12 (2026-12-28)

| Finding | Root cause | Fix | Evidence |
|---|---|---|---|
| R10 Automatic rollback to a broken slot | After a failure behind the switch, `Publish-Slot` switched back, moved the worker, removed the new slot and reported `rolled-back` without looking at the previous slot. R07 made it possible to deploy from a broken live slot, so that slot could be the rollback target. | `Undo-Switch`: the previous slot is validated as a rollback target first; the rollback is verified before it is reported; otherwise nothing is removed and the outcome is `not-rolled-back`, `rollback-failed` or, for a security failure, `fail-closed` ([blue-green](../deployment/blue-green.md#after-a-failure-behind-the-switch)). | `demo-recovery.tests.ps1` (7 new cases); rehearsal below |
| R11 A missing workspace bypasses the removal protection | Without a workspace, or with an empty state, the ownership check had nothing to compare and returned; the removal then deleted whatever carried the instance's labels on the selected engine. | Objects are deleted only on the engine the state proves; without that proof the engine must hold nothing under the instance's labels, or the operator confirms ([decision table](../deployment/demo.md#engine-ownership)). | `demo-removal.tests.ps1` (3 cases changed or added; the new one failed before the fix); real check below |
| R12 `System.String[]` in a schema error | The tool's diagnostics were read with `Get-Variable -ValueOnly`, which returns the array as one object. | The lines are enumerated, redacted with the instance's credentials and shown with the exit code. | `slots.tests.ps1`; with PostgreSQL stopped the rollback now prints the Npgsql error |

### Failure behind the switch (R10)

Disposable instance `r4a` on rootless Podman, release A live in blue with its server stopped, hotfix B deployed
with `VIETSTAR_DEMO_DEPLOY_FAULT=post-switch`. "Before" is `9c78b04` from a second worktree.

| | Before | After |
|---|---|---|
| Candidate B in green | passes validation | passes validation |
| After the injected failure | switched back to blue, worker returned to A, green removed | blue validated first: fails (`…-server-blue is exited`); no switch, nothing removed |
| Live origin (`/api/readyz`, `/`) | 000/503 | 200/200 |
| Routing files | live blue | live green, preview blue |
| Slots | blue only | green live (B), blue standby (A) |
| Worker, recorded release | A, A | B, B |
| Report | `rolled-back` | `failed`, `recovery.outcome: not-rolled-back`, both failures |
| History | `auto-rollback` to A | `deploy` of B, `status: failed`, `live: green` |
| Exit code | 1 | 1 |

With the renderer of the live slot stopped instead, the result after the fix is the same. With a healthy previous
slot the automatic rollback still happens: validated, switched, verified with the post-rollback smoke test, the
failed slot removed, report `rolled-back` (54 s with `-ObserveSeconds 5`), live origin 200/200.

## Review findings R13–R15 and two independent reviews (2026-12-28)

| Finding | Root cause | Fix | Evidence |
|---|---|---|---|
| R13 `fail-closed` recorded without proof | `Undo-Switch` swallowed any error of the switch back and reported the unsafe slot as taken out of service; the live slot in the message and the history came from memory | The routing is read back from Caddy (`Get-EdgeRouting`): `fail-closed` only when it shows the previous slot, `containment-failed` otherwise, with `recovery.live`, `containment` and `worker` kept apart ([blue-green](../deployment/blue-green.md#after-a-failure-behind-the-switch)) | `demo-recovery.tests.ps1`, written against the contract by a second author before the fix existed (7 failed, then passed) |
| R13 Security findings lost | `Invoke-Smoke` published its security findings on its last lines, so a later request or inspection that threw dropped them | Each finding is published when it is confirmed; every run starts empty | `demo-containment.tests.ps1` (the real smoke test) |
| R14 Failed deploys take retention places | One list fed both the "last three" and the candidates | The last three entries that did not fail are kept; candidates still come from the whole history | `demo-retention.tests.ps1` (7 of 10 failed before) |
| R15 History hides the outcome | `task demo:history` printed time, action, release and revision only | Status, slot, recovery, live slot, standby, report, backup name and the failed release, when the entry has them; an allow-list of fields | `demo-history.tests.ps1`; real output below |
| A state with only volumes locks the instance out (compatibility review, P2) | Volumes prove no engine, so a first `up` that stopped at the network left a state no action accepted | Such a state is treated as no state | `demo-ownership.tests.ps1` |
| An instant rollback that fails after its switch leaves no record (security review, P2; same on `main`) | No history entry, `switched at never`, no live slot in the message | `Stop-SwitchedRollback` records all three | `demo-recovery.tests.ps1` |
| The history write can replace the recovery message (final review, P2) | `Add-DemoHistory` asks the engine for image IDs and can throw | The failure is appended to the message | `demo-recovery.tests.ps1` |
| Namespace joins other than the network one (security review, P3) | The removal preflight read `NetworkMode` only | PID, IPC and UTS joins are refused too | `demo-removal.tests.ps1`; a real removal on Podman below |
| `image-build` cannot name the instance; two helper images unqualified on Podman (compatibility review, P3) | | `{{.CLI_ARGS}}`; `Resolve-ContainerImage` | source |

### Rehearsal on rootless Podman (instance `r5a`, `-ObserveSeconds 5`)

Real runs with the integrated code; A and B are two local releases.

| Scenario | Result | Live (`/api/readyz`, `/`) | Caddy routing | Slots, worker | Report, history | Exit |
|---|---|---|---|---|---|---|
| Deploy B over healthy A | deployed | 200/200 | live green, preview blue | green live B, blue standby A; worker B | `succeeded`; `deploy`, `standby: healthy` | 0 |
| Deploy A, injected post-switch fault, previous healthy | rolled back, verified | 200/200 | live green | green live B only; worker B | `rolled-back`; `auto-rollback` | 1 |
| Live server stopped, deploy A, injected post-switch fault | not rolled back; nothing removed | 200/200 | live blue, preview green | blue live A, green standby B (server exited); worker A | `failed`, `not-rolled-back`, `live: blue` | 1 |
| Rollback to the broken standby | refused before the switch | 200/200 | unchanged | unchanged | `failed`, never switched; no history entry | 1 |
| Rollback after the standby was repaired | rolled back | 200/200 | live green, preview blue | green live B, blue standby A; worker B | `succeeded`; `rollback`, `standby: healthy` | 0 |
| Live server and standby renderer stopped, rollback | refused; `slots.json` and history byte-identical | 000/503 | unchanged | unchanged | `failed`, never switched | 1 |
| Live server stopped, rollback to a healthy standby | rolled back | 200/200 | live blue | blue live A, green standby B; worker A | `succeeded`; `rollback`, `standby: degraded` | 0 |
| Full smoke test with the degraded standby | fails on the stopped container | 200/200 | | | | 1 |
| Garage stopped, rollback | refused before the switch | 200/200 | unchanged | unchanged | `failed`, never switched | 1 |
| Worker stopped, rollback | rolled back; worker recreated on B | 200/200 | live green | worker B running | `succeeded` | 0 |

Afterwards the full smoke test passed, `cleanup -Force` removed the standby and no image (both releases are among
the last three successful ones), the plan reported no changes, and the instance was removed (9 containers, 4
volumes, 1 network, workspace) with the new inspect fields. The host's containers, volumes, networks and images
were compared by ID before and after: identical.

Mocked only, because no fault hook produces them on a real instance: a security finding behind the switch
(`fail-closed`, `containment-failed`), a routing change that is refused or cannot be read, a slot state that
cannot be saved, a worker that fails only on the way back, an automatic rollback that fails, and an instant
rollback that fails after its switch.

## Measurements

| Operation | Result |
| --- | --- |
| `demo:image-build` (three images, warm layer cache) | 125.6–132.4 s |
| First `demo:deploy` (provision, 10 migrations, full apply, smoke) | 40.3 s |
| Blue-green `demo:deploy` (backup, apply, preview smoke, switch, 30 s watch, smoke) | 63–67 s (63.6 s after R01–R06) |
| `demo:rollback` to the standby slot | 8.9–9.1 s |
| `demo:smoke` with the running-state and hardening checks (whole task) | 2.7–2.9 s |
| Backup / restore verification | 2.1–2.3 s / 5.5–5.6 s |
| Requests during a deploy, one sequential client (`/` and `/api/readyz`) | 9,354 sent, 0 failed |
| Requests during a rollback, same client | 1,518 sent, 0 failed |
| Requests during a refused release (renderer never ready, 333 s) | 45,386 sent, 0 failed; live slot unchanged |
| Repeated `plan` after deploy, rollback and a recreated PostgreSQL container | No changes; data kept |

One sequential client is not concurrent load: these numbers do not establish zero downtime.

## Effective hardening

Inspected on the running Podman instance and checked by the smoke test on every deploy and rollback.

| Control | Docker (declared) | Podman (effective) |
| --- | --- | --- |
| Capabilities of pod, Keycloak, servers, worker, renderers | `CapDrop=ALL` | The default set dropped; bounding set empty |
| Capabilities of PostgreSQL, Garage, Caddy, Mailpit | Engine default | Engine default (11) |
| `no-new-privileges` | `no-new-privileges:true` | `no-new-privileges` |
| Read-only root, users, memory limits | As declared | As declared; memory enforced by the container's cgroup (`memory.max`) |
| Privileged containers | None | None |
| Published ports | Caddy (and a verification Mailpit) on `127.0.0.1` | Same, through pasta |
| Container UID | Host UID inside the VM | Mapped through `/etc/subuid` (container 1654 is host 101653) |
| Credential files | Owner-only state directory, read-only mounts | Same; the mount source belongs to the user who owns the rootless engine |
| Logs | `local` driver, rotated per container | User journal; retention is the host's journald policy |

Residual differences: log retention follows journald, and anyone who can run the user's Podman can read the
mounted credentials, as anyone with access to Docker can on Docker.

## Not verified

- The forward switch (`Publish-Slot`, as on `main`) is outside the recovery handler: if the routing files are
  written and the read-back or the slot state write then fails, nothing records it. A follow-up should make the
  switch retryable. (Done since: [blue-green](../deployment/blue-green.md#after-an-interrupted-switch).)
- Image cleanup counts history entries, not distinct releases (as on `main`): three automatic rollbacks to one
  release fill the three places.
- A slot kept after a failed deploy is a standby: an instant rollback returns to it if it passes validation.
  (Changed since: [standby eligibility](../deployment/blue-green.md#standby-eligibility).)
- `DOCKER_CONTEXT` is cleared for Docker only; the Terraform configuration passes an empty context, which was
  not tested with the variable set on a Podman instance.
- An action other than removal on an instance without state acts on the selected engine without proof
  (documented in the engine-ownership table for removal only).

- Windows Docker Desktop and Linux Docker Engine: no such host here. The Docker paths are unchanged apart from the
  shared resolver and the CLI variable. CI's Docker rehearsal runs the hardening and running-state checks, now
  enforced there too, on every deploy and rollback.
- Reboot recovery: rootless containers need lingering and a scoped start unit; neither is set up.
- GHCR pulls through Podman, Doppler for the real instance, Tailscale Serve on the Linux host, the monitoring stack.
- The optional Cloudflare Tunnel connector: it gets the same runtime inputs as the other hardened containers, but
  no instance with a tunnel token ran on Podman.
- Concurrent load, failed migrations and competing deploys on Podman.
- Two engines of one runtime: this host has one Podman engine and no Docker engine, so "same runtime, another
  engine", "engine unavailable" and "aliases of one engine" are tested with stand-in engines only. The proof itself
  ran against the real engine and state in every action of the R07 rehearsal.
- A removal interrupted half way on a real engine (its retry is tested with stand-ins), and a real hardening
  violation during a rollback (the finding is tested with stand-ins).
