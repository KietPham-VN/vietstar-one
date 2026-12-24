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
| Errors in visitors' browsers | `POST /api/client-errors`, in the server's log | 14 days |

## Set it up

The stack that watches the DEMO is the owner's to start. It changes nothing in the DEMO. Its state, settings and
credentials are in `monitoring` next to the DEMO state directory (`VIETSTAR_MONITORING_STATE_DIR` overrides it).

1. **Telegram.** Create a bot with `@BotFather`, send the bot a message, and read your chat's ID from
   `https://api.telegram.org/bot<token>/getUpdates` in a browser. Each command below reads the value from the keyboard:

   ```sh
   task monitoring:configure -- -Name telegram-token
   task monitoring:configure -- -Name telegram-chat
   ```

2. **Email.** `smtp-url` has the form `smtp://user:password@host:587` (STARTTLS) or `smtps://user:password@host:465`;
   write `@` in the user name as `%40`. For Gmail use an app password.

   ```sh
   task monitoring:configure -- -Name smtp-url
   task monitoring:configure -- -Name email-to
   ```

3. **Outside heartbeat.** Create a check at healthchecks.io or a similar service with a period of 5 minutes and a grace
   time of 10, and give it a channel of its own. It alerts when this machine, Docker or the alerting itself stops.

   ```sh
   task monitoring:configure -- -Name heartbeat-url
   ```

4. **Start it and prove the channels.** Grafana is at <http://localhost:3300>, user `admin`.

   ```sh
   task monitoring:up
   task monitoring:test-alert
   task monitoring:password
   ```

5. **Metrics and traces of the DEMO's applications.** This changes the DEMO, so it needs the owner's approval: add
   `"otlp_endpoint": "http://telemetry:4318"` to `settings.tfvars.json` in the DEMO state directory and deploy a release
   that contains this feature. Until then [TelemetryMissing](#telemetrymissing) fires, which is true:
   [silence it](#everyday-use).

6. **Uptime from outside.** When the DEMO has a public address, set the GitHub repository variable `UPTIME_URL` to it.

A changed setting takes effect with the next `task monitoring:up`; an empty value removes it. To watch a candidate, add
`-- -Watch vietstar-candidate` to every command (Grafana is then on port 3301) and start the candidate with
`pwsh infra/scripts/candidate.ps1 up -Telemetry`.

### Memory

The stack uses about 0.6 GB of Docker's memory. Docker Desktop shares its memory among all stacks, and when it runs out
every container slows down, the DEMO included. Before starting, `docker stats` should show at least 1.5 GB unused; stop
candidate stacks first (`task candidate:stop`) or give Docker Desktop more memory.

## Everyday use

| Task | |
|---|---|
| `task monitoring:status` | containers and firing alerts |
| `task monitoring:plan`, `up` | show and apply changes |
| `task monitoring:stop`, `start` | pause it; the data stays. The outside heartbeat then alerts, as it should |
| `task monitoring:logs -- -Service alloy` | one part's own log |
| `task monitoring:remove -- -Confirm` | delete it with the collected data; settings and credentials stay |

Search the logs in Grafana under Explore, Loki:

```logql
{role="server", level="error"}
{role=~"server|worker"} |= "<trace ID>"
{role="server"} |= "browser error"
{role="caddy"} | json | status >= 500
```

Alerts are repeated every 4 hours until they end, and their end is announced. To mute one during planned work:

```sh
docker exec vietstar-one-monitoring-alertmanager amtool --alertmanager.url=http://127.0.0.1:9093 silence add alertname=TelemetryMissing --duration=7d --author=owner --comment="not deployed yet"
```

Change a rule in `infra/config/monitoring/prometheus/alerts.yml` together with its test and its
section here; `task test:monitoring` checks all three.

## What is never stored

Passwords, tokens, cookies, request bodies, query strings, client addresses, user agents, email addresses. The
applications do not write them, and Alloy removes them from what Caddy and Keycloak log. The redaction recognizes
shapes, so it is a second line of defence and not a reason to log a secret. If one is found in Loki, treat it as
leaked: rotate it, fix the source, then remove the stack's Loki volume.

## Runbook

**critical**: users are affected now or soon. **warning**: look at it the same day. Start with the dashboard, then
`task demo:status` and `task demo:logs`. Rolling back and restoring change the DEMO: they need the owner.

### EndpointDown

A probe has failed for 2 minutes. `edge` alone: Caddy. `website`: the web container. `server`: the server, or its
database or object store, which `/api/readyz` checks. `keycloak`: nobody can sign in, the public site still works.
`public` while the others are fine: DNS, the tunnel or TLS. Read that container's log. If a deployment just ended, roll
back ([blue-green deployment](../deployment/blue-green.md)).

### WorkerDown

No worker container runs, so account changes, mail and clean-up wait in the outbox. Nothing is lost. Read the worker's
last log lines and start it again.

### ContainerRestarting

A container restarted more than twice in 15 minutes: it fails at start or is killed. Its log ends with the reason; when
it does not, compare its memory with its limit on the dashboard.

### CertificateExpiring

The public certificate has less than 14 days left, so automatic renewal is failing. Read the log of what holds it (the
tunnel, Tailscale or Caddy). The site stops working for everyone when it expires.

### HighErrorRate

Over 5 % of the RPCs have failed for 5 minutes with a server fault. "Failed RPCs" names the methods. Search
`{role="server", level="error"}` for the exception, open its trace, and check whether it began with a deployment.

### HighHttpErrorRate

The same for plain HTTP: sign-in (`/api/auth`), images and readiness. Often Keycloak or Garage is unavailable.

### HighLatency

The slowest 5 % of the RPCs have taken over a second for 10 minutes. "Slowest RPCs" names them; a trace shows whether
the time went to the database. Also look at processor and memory use: another stack may be taking them.

### BrowserErrors

Browsers reported over 10 unhandled errors in 15 minutes. Search `{role="server"} |= "browser error"`. The reports are
anonymous and can be forged, so confirm the error in a browser first.

### OutboxStuck

The oldest event has waited over 5 minutes past its time. The worker is stopped, or what it calls (Keycloak, mail) does
not answer and it is retrying. Read the worker's log.

### OutboxDeadLetters

The worker gave up on an event after its last attempt. List such events, fix the cause, then replay each one (audited;
on the DEMO with the owner's approval):

```sh
docker exec vietstar-one-demo-worker /app/vietstar-worker --dead-letters
docker exec vietstar-one-demo-worker /app/vietstar-worker --replay <event-id> --reason "<why>" --confirm
```

### TelemetryMissing

The server or the worker has sent no metrics for 15 minutes, so the request and outbox alerts see nothing. Expected
before step 5 of the setup. Otherwise look at Alloy's log, and at whether the DEMO still has `otlp_endpoint`.

### DiskAlmostFull

Under 15 % is left. `/var/lib/alloy/data` is Docker's disk: old images and build cache. `/host/metrics` is the disk with
the state and the backups. Never delete a volume or the newest backups to make room.

### DiskFull

Under 5 % is left. PostgreSQL stops accepting writes when its disk is full. Free space at once, as above.

### HostMemoryLow

Under 10 % of Docker's memory is available. Stop the candidate stacks (`task candidate:stop`).

### ContainerMemoryHigh

A container has used over 90 % of its limit for 10 minutes and will be killed at 100 %. If its memory only grows, it is
a leak: restart it and open an issue. Otherwise raise the limit through Terraform.

### BackupFailed

The last backup failed. Run it again (`task demo:backup`) and read the error. Do not deploy before one succeeds.

### BackupMissing

No backup has succeeded for 48 hours, or none was recorded since the feature was installed. Run `task demo:backup`. The
backups are on the same machine as the data unless you copied them elsewhere
([backup and recovery](backup-and-recovery.md)).

### MonitoringComponentDown

A part of this stack does not answer. `task monitoring:logs -- -Service <name>`, then `task monitoring:up`.

### CollectorDown

Alloy delivers nothing, so every other alert is blind. Read its log and that of `socket-proxy`.

### NotificationsFailing

Alertmanager cannot send through one channel; you read this through the other. Read its log: usually a revoked token, a
changed password or a blocked bot. Set the value again and run `task monitoring:test-alert`.

### Watchdog

Always firing, sent only to the outside heartbeat. When the heartbeat service says it is missing, this machine, Docker
or this stack is down: start Docker Desktop, then check `task demo:status` and `task monitoring:status`.

## Uptime from outside

The `uptime` workflow asks the public address every 10 minutes: the entry page, `/api/readyz`, the Keycloak realm, and
the certificate. After three failed attempts it opens one issue labelled `uptime`, which GitHub mails to those who watch
the repository, and closes it on recovery. GitHub may start scheduled runs late and disables them after 60 days without
activity in the repository, so the heartbeat remains the faster signal. Run it by hand from the Actions tab.

## Limits

- Everything but the heartbeat and the `uptime` workflow runs on the machine it watches.
- Alerts about one failed call are left out on purpose; the error log has every one.
- A backup is counted when `demo.ps1` made it, deployments included. Copies elsewhere are not checked.
- On Docker Desktop, processor and memory are those of its virtual machine, not of Windows.
