# Monitoring, logging and alerting

A stack of its own watches the DEMO (or a candidate stack), shows it on one Grafana dashboard and sends alerts to
Telegram and by email. Why it is built this way: [ADR 0016](../adr/0016-monitoring-stack.md).

| What | Where it comes from | Kept |
|---|---|---|
| Uptime of the edge, website, server and Keycloak | Alloy probes through Caddy every 30 s; the public address with TLS as well | 30 days |
| Requests, latency and failures per RPC, database connections, outbox | server and worker, OpenTelemetry | 30 days |
| Containers (processor, memory, restarts), Docker's machine, disks, backup results | Alloy | 30 days |
| Logs of server, worker, web, Keycloak and Caddy | Alloy, redacted, into Loki | 14 days |
| Traces | server and worker, into Tempo | 3 days |
| Errors in visitors' browsers | `POST /api/client-errors`, in the server's log ([what a report holds](#browser-errors)) | 14 days |

## Set it up

The stack that watches the DEMO is the owner's to start. It changes nothing in the DEMO. Its state, settings and
credentials are in `monitoring` next to the DEMO state directory (`VIETSTAR_MONITORING_STATE_DIR` overrides it).

Their values are in Doppler, project `vietstar-one`, config `stg`, under names that start with `MONITORING_`. The names
exist without a value: fill in Grafana's password and the channels you want, and leave the rest empty. Never use the
values of another service.

1. **Telegram and Grafana.** Choose `MONITORING_GRAFANA_PASSWORD` (at least 12 characters). Create a bot with
   `@BotFather`: its token is `MONITORING_TELEGRAM_BOT_TOKEN`. Send the bot a message and read your chat's ID from
   `https://api.telegram.org/bot<token>/getUpdates` in a browser: `MONITORING_TELEGRAM_CHAT_ID`.

2. **Email.** `MONITORING_SMTP_URL` has the form `smtp://user:password@host:587` (STARTTLS) or
   `smtps://user:password@host:465`; write `@` in the user name as `%40`. For Gmail use an app password. The messages go
   to `MONITORING_EMAIL_TO`, from `MONITORING_EMAIL_FROM` or, without it, the SMTP user.

3. **Outside heartbeat.** Create a check at healthchecks.io or a similar service with a period of 5 minutes and a grace
   time of 10, and give it a channel of its own. It alerts when this machine, Docker or the alerting itself stops. Its
   address is `MONITORING_HEARTBEAT_URL`.

4. **Start it and prove the channels.** Check first that [enough memory is free](#what-it-costs). Grafana is at <http://localhost:3300>, user `admin`.

   ```sh
   task secrets:sync -- -Environment monitoring
   task monitoring:up
   task monitoring:test-alert
   ```

   To open Grafana from your phone or another computer, serve it to the tailnet:

   ```sh
   task monitoring:tailscale
   ```

   It is then at `https://<device>.<tailnet>.ts.net:3300`, for devices signed in to this tailnet only. The DEMO's own
   address and its Funnel do not change, and Tailscale cannot publish port 3300 to the internet. Links that Grafana
   creates for sharing still say `localhost`. `task monitoring:tailscale -- -Off` stops it; do that before
   `monitoring:remove`, since the mapping stays otherwise.

5. **Metrics and traces of the DEMO's applications.** This changes the DEMO, so it needs the owner's approval: add
   `"otlp_endpoint": "http://telemetry:4318"` to `settings.tfvars.json` in the DEMO state directory and deploy a release
   that contains this feature. Until then [TelemetryMissing](#telemetrymissing) fires, which is true:
   [silence it](#everyday-use).

6. **Uptime from outside.** Set the GitHub repository variable `UPTIME_URL` to the DEMO's address
   while it is public ([Funnel](../deployment/tailscale.md#funnel-public-internet)).

What works before which step:

| Off until | What |
|---|---|
| step 1 or 2 | any message to a person; alerts are only visible in Grafana and `task monitoring:status` |
| step 3 | noticing that this machine, Docker or the alerting stopped |
| step 5 | request, latency, outbox and browser-error metrics, and traces; probes, logs, containers, disks and backups work without it |
| the DEMO's own setting is an `https` address | the `public` probe and [CertificateExpiring](#certificateexpiring) |
| step 6 | the check from GitHub's network |

A changed value takes effect with the next sync and `task monitoring:up`; an empty one turns its channel off
([how](#changing-the-configuration-or-a-credential)). A running stack never needs Doppler. To watch a candidate, add `-- -Watch vietstar-candidate` to every
command (Grafana is then on port 3301) and start the candidate with `pwsh infra/scripts/candidate.ps1 up -Telemetry`.
A candidate's stack never reads Doppler: its Grafana password is generated, and `task monitoring:configure` sets a
channel from standard input.

## Changing the configuration or a credential

Every change of a mounted file, a credential included, goes into a new directory, and the containers that read it are
replaced. So:

- `task monitoring:plan` writes no file a running container can read. A changed credential shows as a new
  `/run/secrets` directory; its name says nothing about the value.
- `task monitoring:up` first lets each service check its new files, and stops there when one refuses them: the running
  stack keeps its old files, also across a restart. After a successful change it deletes the superseded ones.
- A second `up` without a change reports no changes.

To replace the Telegram token, the mail password or the heartbeat address: set the new value in Doppler, run
`task secrets:sync -- -Environment monitoring -AcceptChanges`, `task monitoring:up` and `task monitoring:test-alert`,
then revoke the old one where it was issued. Grafana keeps its password in its own database: after the same sync, set it
with `task monitoring:password -- -New`. Without Doppler, `task monitoring:configure` sets a channel on this machine.

## Everyday use

| Task | |
|---|---|
| `task monitoring:status` | containers and firing alerts |
| `task monitoring:plan`, `up` | show and apply changes |
| `task monitoring:stop`, `start` | pause it; the data stays. The outside heartbeat then alerts, as it should |
| `task monitoring:tailscale` | Grafana for the tailnet's devices; `-- -Off` stops it |
| `task monitoring:logs -- -Service alloy` | one part's own log |
| `task monitoring:remove -- -Confirm` | delete it with the collected data; settings and credentials stay |

Search the logs in Grafana under Explore, Loki:

```logql
{role="server", level="error"}
{role=~"server|worker"} |= "<trace ID>"
{role="server"} |= "browser error"
{role="caddy"} | json | status >= 500
{role="caddy"} |= "http.log.error"
```

The last two are the edge's failures: the first has the status and the path, the second why the upstream did not answer.
Caddy writes the second kind at the level `debug` since the website has a
[fallback page](../deployment/blue-green.md#when-an-upstream-is-down), so do not search it by `level="error"`.

A message covers one alert name in one environment: what is firing, what has recovered, since when (Vietnam time) and the
runbook section. It is sent again within 5 minutes when that changes, and otherwise every 4 hours until everything in it
has recovered. To mute an alert during planned work:

```sh
docker exec vietstar-one-monitoring-alertmanager amtool --alertmanager.url=http://127.0.0.1:9093 silence add alertname=TelemetryMissing job=~"vietstar-.*" --duration=7d --author=owner --comment="not deployed yet"
```

Change a rule in `infra/config/monitoring/prometheus/alerts.yml` together with its test and its
section here; `task test:monitoring` checks all three.

## What is never stored

Data is dropped where it arises; the collector is a second line of defence.

| Source | What it leaves out itself | What Alloy removes before Loki or Tempo |
|---|---|---|
| Server and worker logs | messages of exceptions, which quote what was typed (the types, SQLSTATE and stack traces stay) | anything shaped like a credential, token or email address |
| Browser errors | all free text; see below | the same |
| Server-side rendering (web) | the error's text, as in the browser's report | the same |
| Caddy's log | every request header (the CSRF token, cookies, the browser), and the query string of the address and of a redirect | the same again, and the client address and email addresses |
| Keycloak's log | nothing: its events name the account and the address | user name, address, identity |
| Traces | query strings, full addresses, client address, user agent, error descriptions; SQL has placeholders, never values | the message and stack trace of exception events |
| PostgreSQL's and Garage's logs | not collected: a PostgreSQL error quotes the row it refused | |
| Metrics | labels hold methods, routes, states and container names, never an identifier of a request, a person or a record | |

So Docker's own log of Caddy and of Keycloak on this machine still holds client addresses, browsers and user names; it
is limited in size and never leaves the machine. Alloy's redaction recognizes shapes and cannot recognize a name in a
sentence. Neither proves that nothing private can ever be written: a new log statement can. Never log a value a person
typed. If one is found, treat it as leaked: fix the source, rotate it when it is a credential, then remove the Loki volume.

### Browser errors

A report holds the class of the error, Angular's error number or the gRPC status, the route pattern and up to ten
positions in the build's files. The server writes only values of these shapes and drops the rest, whatever a caller sends:

```text
browser error TypeError code NG0100 at /admin/users/:userId frames main-Q4FBSTRU.js:1:2345 chunk-BT_7bJSX.js:20:1
```

`*` in the page stands for a word the server does not know, such as a new route that is not yet in `ClientErrors.cs`.
To find the code, build the same commit with `ng build --source-map` and look the position up. The visitor's own browser
console keeps the whole error.

Reports are sent whether or not this stack runs: they are lines in the server's own log, without a person's data, limited
to 60 a minute for the whole server, 5 a page and 4 KB each. A report that fails is dropped and never reported itself.

## Runbook

**critical**: users are affected now or soon. **warning**: look at it the same day. Start with the dashboard, then
`task demo:status` and `task demo:logs`. Rolling back and restoring change the DEMO: they need the owner.

### EndpointDown

Something visitors or staff need does not answer. `keycloak` alone: nobody can sign in, the public site still works.

- **critical**, when a probe fails, for 2 minutes.
- Causes: `edge`: Caddy. `website`: the web container; visitors see the [fallback page](../deployment/blue-green.md#when-an-upstream-is-down), whose status is still 502 or 504. `server`: the server, or its database or object store, which `/api/readyz` checks. `public` while the others are fine: DNS, the tunnel or TLS.
- Check: `task demo:status`, then the log of that container (`task demo:logs`).
- Recover: restart the container that is not healthy; if a deployment just ended, roll back ([blue-green deployment](../deployment/blue-green.md)).
- Recovered when the probe answers again; the alert ends within a minute.

### ProbeMissing

The check itself is not made, so EndpointDown could not fire. It says nothing about the site.

- **warning**, when no result of `edge`, `website`, `server` or `keycloak` arrives, or of `public` when an address was configured, for 5 minutes.
- Causes: Alloy's configuration was changed, or a probe takes longer than its 15 seconds to end.
- Check: open the site yourself; `task monitoring:logs -- -Service alloy`.
- Recover: `task monitoring:up`, and correct `alloy/*.alloy` when the log names an error.
- Recovered when the endpoint is back in "Endpoints" on the dashboard.

### WorkerDown

Account changes, mail and clean-up wait in the outbox. Nothing is lost.

- **critical**, when no worker container was measured in the last 90 seconds while others were, for 2 minutes.
- Causes: the worker was stopped, crashed, or is being restarted over and over.
- Check: the worker's last log lines.
- Recover: start it again, or roll back when the new release is what fails.
- Recovered when the worker runs and "Outbox events" falls to 0.

### ContainerRestarting

A container fails at start or is killed. Its name counts, so replacing it once in a deployment does not.

- **critical**, when a container started more than twice in 15 minutes, at once.
- Causes: a wrong setting, a missing dependency, or its memory limit.
- Check: the end of its log; when it gives no reason, its memory against its limit on the dashboard.
- Recover: correct the setting or roll back.
- Recovered when it has run for 15 minutes.

### CertificateExpiring

Automatic renewal is failing. The site stops working for everyone when the certificate expires.

- **warning**, when the public certificate has less than 14 days left, for 1 hour.
- Causes: the tunnel, Tailscale or Caddy, whichever holds the certificate, cannot renew it.
- Check: that service's log.
- Recover: repair the renewal; restarting the service makes it try again.
- Recovered when "Certificate" shows the new end.

### HighErrorRate

Staff see failures. Refused and invalid requests do not count.

- **critical**, when over 5 % of the RPCs, and more than one a minute, fail with a server fault, for 5 minutes.
- Causes: a faulty release, the database or the object store.
- Check: "Failed RPCs" names the methods; search `{role="server", level="error"}` and open the trace.
- Recover: roll back when it began with a deployment; otherwise repair what the log names.
- Recovered when the rate is under 5 %.

### HighHttpErrorRate

The same for plain HTTP: sign-in (`/api/auth`), images and readiness.

- **critical**, when over 5 % of the HTTP answers, and more than one a minute, are 5xx, for 5 minutes.
- Causes: often Keycloak or Garage is unavailable.
- Check: `{role="caddy"} | json | status >= 500` names the paths.
- Recover: restart what does not answer.
- Recovered when the rate is under 5 %.

### HighLatency

The application feels slow. Image uploads are left out.

- **warning**, when the slowest 5 % of the RPCs take over a second, for 10 minutes.
- Causes: a slow query, or another stack taking processor or memory.
- Check: "Slowest RPCs", a trace of one of them, and processor and memory use.
- Recover: stop candidate stacks (`task candidate:stop`); open an issue with the trace.
- Recovered when the 95th percentile is under a second.

### BrowserErrors

A page is broken for somebody. The reports are anonymous and can be forged.

- **warning**, when browsers reported over 10 unhandled errors in 15 minutes, at once.
- Causes: a faulty release, or a browser that lacks something.
- Check: search `{role="server"} |= "browser error"`; it names the page and the position ([how to read it](#browser-errors)). Confirm it in a browser.
- Recover: roll back or repair the page.
- Recovered when 15 minutes brought fewer than 10.

### OutboxStuck

Nothing gets through for at least one event. It mutes OutboxBacklogGrowing.

- **critical**, when the oldest event has waited over 5 minutes past its time, for 5 minutes.
- Causes: the worker is stopped, or what it calls (Keycloak, mail) does not answer and it is retrying.
- Check: the worker's log.
- Recover: restart what does not answer; the worker retries by itself.
- Recovered when the oldest age is back to a few seconds.

### OutboxBacklogGrowing

Events are delivered, but more slowly than they arrive, so account changes and mail are getting later. An early warning before OutboxStuck.

- **warning**, when at least 20 events wait, more than 15 minutes earlier, and the number still rises, for 10 minutes.
- Causes: a slow mail server or Keycloak, or an operation that creates many events.
- Check: "Outbox events" on the dashboard, and what the worker's log says about delivery times.
- Recover: if one large operation caused it, wait; otherwise repair the slow service.
- Recovered when the number falls.

A healthy backlog is empty within seconds, so 20 is far outside normal for a shop with a few staff; it is a judgement, not
a measurement of production traffic. Change the number in `alerts.yml` when the dashboard shows that normal days
reach it.

### OutboxDeadLetters

One account change or message will not happen by itself.

- **warning**, when the worker gave up on an event after its last attempt, for 5 minutes.
- Causes: the receiver refused it for good.
- Check: list the events with the first command below.
- Recover: repair the cause, then replay each one (audited; on the DEMO with the owner's approval):
- Recovered when no dead event is left.

```sh
docker exec vietstar-one-demo-worker /app/vietstar-worker --dead-letters
docker exec vietstar-one-demo-worker /app/vietstar-worker --replay <event-id> --reason "<why>" --confirm
```

### TelemetryMissing

The alerts about that source see nothing. A server without visitors still sends metrics, so quiet is not a cause.

- **warning**, when one source sends no metrics: `vietstar-server`, `vietstar-worker`, `containers` or `host`, for 15 minutes.
- Causes: step 5 of the setup is not done (server and worker); the worker cannot read the database; the socket proxy stopped (`containers`); `monitoring.prom` is missing or damaged (`host`).
- Check: Alloy's log, and whether the DEMO still has `otlp_endpoint`.
- Recover: `task monitoring:up`, which also writes `monitoring.prom` again.
- Recovered when the source's panels show data.

### DiskAlmostFull

`/var/lib/alloy/data` is Docker's disk; `/host/metrics` is the disk with the state and the backups.

- **warning**, when under 15 % of a disk is left, for 10 minutes.
- Causes: old images and build cache; many backups.
- Check: `docker system df`.
- Recover: remove old images and build cache by name. Never delete a volume or the newest backups to make room.
- Recovered when 15 % is free.

### DiskFull

PostgreSQL stops accepting writes when its disk is full.

- **critical**, when under 5 % is left, for 2 minutes.
- Causes: as [DiskAlmostFull](#diskalmostfull), which it mutes.
- Check: as above.
- Recover: free space at once, as above.
- Recovered when 5 % is free.

### HostMemoryLow

Every stack is about to slow down; health checks start to time out.

- **warning**, when under 10 % of Docker's memory is available, for 10 minutes.
- Causes: too many stacks at once.
- Check: `docker stats --no-stream`.
- Recover: stop the candidate stacks (`task candidate:stop`), or pause the monitoring (`task monitoring:stop`).
- Recovered when 10 % is available.

### ContainerMemoryHigh

It will be killed at 100 %.

- **warning**, when a container uses over 90 % of its limit, for 10 minutes.
- Causes: a leak when it only grows; otherwise more work than the limit allows.
- Check: its curve on the dashboard.
- Recover: restart it and open an issue for a leak; otherwise raise the limit through Terraform.
- Recovered when it is under 90 %.

### BackupFailed

The newest good backup is older than you think. Do not deploy before one succeeds.

- **critical**, when the last backup failed, at once.
- Causes: a stopped container, a full disk, or a missing recipient key.
- Check: run it again (`task demo:backup`) and read the error.
- Recover: repair what it names.
- Recovered when a backup succeeds.

### BackupMissing

Only the DEMO is expected to have backups; a watched candidate never raises this.

- **critical**, when no backup succeeded in 48 hours, or none was ever recorded, for 10 minutes.
- Causes: nobody made one, or its result could not be recorded (`task demo:backup` then warns).
- Check: the newest file in `backups/demo`.
- Recover: `task demo:backup`. The backups are on the same machine as the data unless you copied them elsewhere ([backup and recovery](backup-and-recovery.md)).
- Recovered when "Backup age" starts again.

### MonitoringComponentDown

Part of the monitoring is missing: logs (Loki), traces (Tempo), the dashboard (Grafana).

- **warning**, when Prometheus, Alertmanager, Loki, Tempo or Grafana does not answer the collector, for 5 minutes.
- Causes: it was stopped, or killed at its memory limit.
- Check: `task monitoring:logs -- -Service <name>`.
- Recover: `task monitoring:start`, then `task monitoring:up`.
- Recovered when `task monitoring:status` lists it as up and nothing fires.

### CollectorDown

Every other alert is blind. The missing-data alerts stay silent meanwhile, and an alert that "recovered" at that moment did not necessarily.

- **critical**, when Alloy delivers nothing, for 5 minutes.
- Causes: Alloy was stopped, or was refused its configuration.
- Check: Alloy's log and that of `socket-proxy`.
- Recover: `task monitoring:up`.
- Recovered when the dashboard moves again; what is still wrong fires anew.

### NotificationsFailing

You read this through the other channel. With both broken, or only one configured, nobody is told: that is why `task monitoring:test-alert` belongs in every change.

- **warning**, when a message could not be sent through one channel in the last 15 minutes, for 5 minutes.
- Causes: a revoked token, a changed password, a blocked bot, no internet.
- Check: Alertmanager's log.
- Recover: set the value again, `task monitoring:up`, `task monitoring:test-alert`.
- Recovered when the test alert arrives.

### Watchdog

Sent only to the outside heartbeat, which alerts when it stops coming.

- **none**, when always, at once.
- Causes: when the heartbeat service says it is missing: this machine, Docker, the network or this stack is down.
- Check: `task demo:status` and `task monitoring:status`.
- Recover: start Docker Desktop, then what is not running.
- Recovered when the heartbeat service reports it is back.

### TestAlert

Sent by `task monitoring:test-alert`. Nothing is wrong; it ends by itself some minutes later.

## Uptime from outside

The `uptime` workflow asks the public address every 10 minutes: the entry page, `/api/readyz`, the Keycloak realm, and
the certificate (7 days left at least). A check fails after three failed attempts. The life of an incident:

| What happens | The issue | GitHub mails the watchers |
|---|---|---|
| the first check fails | opens, labelled `uptime`: "Site down from outside: ...", or "Certificate warning" when only the certificate fails | yes |
| other checks fail than before, or some recover | a comment says what is new, still failing and recovered; the title follows | yes |
| the same checks still fail | nothing | no |
| every check passes | a last comment, and it closes | yes |

The state is a hidden line in the issue and its comments, so nothing else stores it. The workflow only touches issues it
opened itself (its author and that line); the label is for people. When GitHub refuses a request the run fails, and the
next one catches up. An outage itself does not fail the run. No address is ever written.

GitHub may start scheduled runs late and disables them after 60 days without activity in the repository, so the heartbeat
remains the faster signal. Run it by hand from the Actions tab.

## What it costs

Measured on 2026-12-24 on a GitHub runner (4 processors, 16 GB) beside a candidate stack, in phases of 45 seconds, with
`scripts/ci/monitoring-measure.ts`. The load was a steady 40 requests a second, far more than a shop's website gets.

| Part | Start-up, MiB | Idle, MiB | Under load, MiB | Processor under load | Limit, MiB |
|---|---|---|---|---|---|
| Grafana | 249 | 250 | 253 | 1.2 % | 640 |
| Alloy | 87 | 116 | 120 | 5.9 % | 384 |
| Loki | 58 | 70 | 84 | 0.7 % | 384 |
| Tempo | 22 | 54 | 66 | 0.4 % | 384 |
| Prometheus | 40 | 40 | 42 | 0.4 % | 384 |
| Alertmanager | 14 | 14 | 14 | 0 % | 96 |
| Socket proxy | 4 | 4 | 4 | 0.4 % | 32 |
| **Together** | **474** | **548** | **584** | **9 % of one processor** | 2304 |

| The same load | Requests | Failed | p50 | p95 | p99 |
|---|---|---|---|---|---|
| without monitoring (two runs) | 1800, 1800 | 0 | 2.6, 2.6 ms | 5.1, 5.1 ms | 6.0, 5.9 ms |
| with monitoring (two runs) | 1800, 1800 | 0 | 2.9, 2.9 ms | 6.1, 5.9 ms | 7.3, 7.4 ms |
| with its collector stopped | 1800 | 0 | 2.5 ms | 5.3 ms | 6.8 ms |

Monitoring made the answers about 0.3 ms slower at the median and 1 ms at p95, and none failed. These are short runs
on a machine that is not the owner's: memory grows with the days of data kept, which 45 seconds do not show.

**Disk.** Measured: a quiet stack takes in 67 MB of log text, 51 to 266 MB of traces (two runs) and up to 2.9 million
samples a day; every request adds about 1.1 KB of log text and 1 KB of traces. Estimated from that, for a day with
20,000 requests, before compression: 90 MB of logs and up to 290 MB of traces a day, so about 1.3 GB of logs (14 days),
0.9 GB of traces (3 days) and, at 1 to 2 bytes a sample, 0.2 GB of metrics (30 days). Prometheus also stops at 4 GB.
Loki and Tempo have no limit in bytes, only in days: a flood of requests fills the disk faster, which
[DiskAlmostFull](#diskalmostfull) reports.

**How much memory to have free.** Judgement, not measurement:

| Machine | Advice |
|---|---|
| the owner's laptop, 16 GB, of which Docker has 7.9 GB | Start it only with 1.5 GB unused in `docker stats` and no candidate stack or image build running (`task candidate:stop`). On 2026-12-24 a candidate, a second image build and tests in another worktree together left Windows with 0.2 to 0.8 GB, and health checks of the DEMO failed for some minutes, without any monitoring running |
| a VPS for the application and this stack | 2 processors, 8 GB of memory, 40 GB of disk beyond the backups. With 4 GB, run the monitoring elsewhere or leave out Loki and Tempo |

**A longer test**, before relying on it on another machine: start a candidate without telemetry and run the script with
phases of an hour (about 8 hours in all). Stop it when Docker's available memory falls under 1 GB. The numbers to
compare are memory at the end of a phase, the volumes' size and the latency.

```sh
VIETSTAR_MONITORING_STATE_DIR=<new directory> PHASE_SECONDS=3600 bun scripts/ci/monitoring-measure.ts
```

## Limits

This is one machine: nothing here is highly available. What notices which failure:

| Failure | Noticed by |
|---|---|
| a container, a probe, a disk, a backup of the DEMO | this stack |
| Loki, Tempo, Grafana | this stack (MonitoringComponentDown) |
| Alloy | this stack (CollectorDown) |
| one message channel | the other channel (NotificationsFailing) |
| Prometheus, Alertmanager, every channel at once | the outside heartbeat; not a broken channel alone |
| the machine, Docker, the internet connection | the outside heartbeat, the `uptime` workflow |
| DNS, the tunnel, the public certificate | the `public` probe, the `uptime` workflow |

- Alerts about one failed call are left out on purpose; the error log has every one.
- The `website` probe asks for `/` only. A fallback on other pages alone shows in Caddy's log, not in an alert; no metric counts fallback pages.
- A backup is counted when `demo.ps1` made it, deployments included. Copies elsewhere are not checked.
- On Docker Desktop, processor and memory are those of its virtual machine, not of Windows.
