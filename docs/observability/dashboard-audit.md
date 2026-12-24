# Dashboard audit

What the provisioned Grafana dashboard shows, whether it is right, and what each panel should become. The rules it is
measured against are in the [design system](dashboard-design-system.md), the replacement in the
[redesign](dashboard-redesign.md). Nothing was changed.

## Scope and evidence

| | |
|---|---|
| Audited commit | `739195fd93f27b026bebf3a12ec4f7e1022e0952` (2026-12-25) |
| Dashboards found | one: `infra/config/monitoring/grafana/overview.json`, UID `vietstar-overview`, `schemaVersion` 41 |
| Content | 24 panels: 19 with content, 5 row headers, none nested; 21 queries in 18 panels, and the alert list |
| Settings | last 6 hours, refresh 30 s, browser time zone, not editable; no variables, links, annotations or transforms |
| Provisioning | `dashboards.yml` (one folder, no changes in the UI) and `datasources.yml` (UIDs `prometheus`, `loki`, `tempo`). `infra/scripts/monitoring.ps1` mounts exactly these files by name, and Grafana opens `overview.json` as its home page |
| Versions | Grafana 13.4.1, Prometheus 3.17.0, Loki 3.7.11, Tempo 3.1.2, Alloy 1.23.0 (`infra/config/images.json`) |
| Plugins | the image's own only: pre-installation is off (`GF_PLUGINS_PREINSTALL_DISABLED`), so the design uses core panels and Explore |

A search of the repository for `gridPos` and `schemaVersion` found no other dashboard. The counts equal those in issue 120.

**How far the evidence goes.** Each statement below is one of these:

| Mark | Means |
|---|---|
| **observed** | the owner saw it on the running dashboard |
| **reproduced** | a synthetic series gives this result in the pinned Prometheus: [dashboard-queries.test.yml](dashboard-queries.test.yml) |
| **source** | read in the code of the pinned version or of this repository, not seen on a screen |
| **unverified** | an inference or estimate that needs a running stack |

The stack that watches the DEMO was not queried, and no candidate stack was started. So there is **no Panel Inspector
evidence**: no measured query time, series count or row count. The [measurement plan](#measurement-plan) produces it.

## Where the numbers come from

| Signal | Path | New value every | Consequence |
|---|---|---|---|
| RPC, HTTP, pool, browser-error and outbox metrics | server and worker, OTLP, Alloy, remote write | 60 s: the OpenTelemetry default, which nothing here overrides; the outbox itself is sampled every 30 s | a 30 s refresh shows nothing new every second time |
| Endpoint probes | Alloy through Caddy; `public` over the internet | 30 s; `public` 60 s | exists only when `monitoring.ps1` found an `https` address |
| Containers, host, backup files, monitoring parts | Alloy | 30 s | containers get their names from a Docker list that is 30 s old at most |
| Alerts, recorded series | Prometheus | 30 s | a condition must also last its `for` time |
| Logs of server, worker, web, Keycloak, Caddy | Docker, Alloy (redaction, `level`), Loki | as written | labels: `role`, `slot`, `level`; 14 days |
| Traces | server and worker, OTLP, Alloy, Tempo | as they end | 3 days; probes are not traced |

The Prometheus data source declares an interval of 60 s, so `$__rate_interval` is never under 4 minutes
([how Grafana computes it](https://grafana.com/docs/grafana/latest/datasources/prometheus/template-variables/)). That
is right for the applications' 60 s and longer than needed for the 30 s sources.

## Findings

P1: health looks better than it is, or an incident is hidden. P2: diagnosis is harder, or it costs much. P3: readability
and consistency. Confidence is that of the statement, not of the remedy.

| ID | Panels | Finding | Severity | Confidence |
|---|---|---|---|---|
| F1 | #6, #12 | Missing telemetry is drawn in green | P1 | high, source |
| F2 | #11 | Missing telemetry reads "none" | P1 | high, source |
| F3 | #3 | An unreachable Prometheus can look like "no alerts" | P1 | medium, source |
| F4 | #9 | Stacking showed `Unimplemented` calls that did not happen | P1 | high, observed |
| F5 | #2 | A check that is not made keeps "UP", then disappears | P1 | high, reproduced |
| F6 | #11, #17 | The first failure of its kind is never drawn | P1 | high, reproduced |
| F7 | #4 | Green after a failed backup | P1 | high, reproduced |
| F8 | #23, #24 | "Errors of every service" has none of the web container's | P1 | high, source |
| F9 | #11 | Calls that end without a status are not failures | P2 | high, source |
| F10 | #21 | Restarts are drawn three times, new containers never | P2 | high, reproduced |
| F11 | row #18 | No panel for the host's memory and processor, though an alert exists | P2 | high, source |
| F12 | all | No link to a runbook, a log or a trace; no variable | P2 | high, source |
| F13 | #15 | Connections without their limit | P2 | high, source |
| F14 | #24 | Seven harmless start-up warnings read as a problem | P2 | high, observed |
| F15 | #4, #5 | What is switched off is red | P2 | high, source |
| F16 | #10, #12 | Latency counts uploads, which the alert leaves out; the ranking hides its volume | P2 | high, reproduced in part |
| F17 | #13 | Health checks are counted as traffic | P2 | high, source |
| F18 | first screen | Failures and latency of calls have no number, only graphs | P2 | medium, judgement |
| F19 | #23 | The link to a trace is dead for lines older than 3 days | P2 | high, source |
| F20 | all | Refreshes twice as often as the applications report | P3 | high, source |
| F21 | #4, #5, #6, #12 | Four thresholds without a source | P3 | high, source |
| F22 | #12 | Red for what the alert calls a warning | P3 | high, source |
| F23 | #7, #9 to #24 | Units, names, colors and legends differ | P3 | high, source |
| F24 | #3 | Alerts are sorted by name | P3 | high, source |

### P1

**F1. Missing telemetry is drawn in green.** *Reproduce:* a stack before step 5 of the
[setup](../infrastructure/monitoring.md#set-it-up), or a stopped worker. *Evidence:* the lowest threshold step of #6 and
#12 is green; Grafana 13.4.1 gives an empty result the color of the lowest step (`fieldDisplay.ts`,
`createNoValuesFieldDisplay`; `displayProcessor.ts`). The text is "No data", the background is green. *Impact:* "Outbox
age" looks healthy while nobody measures the outbox. *Remedy:* a lowest step that is never green, and a mapping of null
to "NO DATA". How it looks on the screen is unverified.

**F2. Missing telemetry reads "none".** *Reproduce:* as F1, on #11. *Evidence:* `noValue` is "none", and the panel shows
that text for every empty result (`PanelDataErrorView.tsx`, `getMessageFor`). *Impact:* the panel says "no failed calls"
when no call is measured at all. *Remedy:* a text that admits both, and the telemetry tile beside it (#25).

**F3. An unreachable Prometheus can look like "no alerts".** *Reproduce (to be done):* stop a candidate stack's
Prometheus with the dashboard open. *Evidence:* the panel keeps the previous answer when a request fails and does not
print the error; with nothing in that answer it prints "No alerts matching filters" (`UnifiedAlertList.tsx`,
`redux.ts`). Leaving out the Watchdog, which always fires, is right for a list of problems, but it also removes the only
sign that the rules run. *Impact:* silence passes for health. *Remedy:* show the Watchdog's age as a telemetry
source (#25). `task monitoring:status` and the outside heartbeat are not affected.

**F4. Stacking showed calls that did not happen.** The owner read the panel as "`Unimplemented` calls". *Evidence:* a
status that was seen once keeps a series at 0; stacked, its line lies exactly on top of `OK`. *Impact:* a problem that
did not exist, and a real one would look the same. *Remedy:* no stacking.
[Pull request 113](https://github.com/KietPham-VN/vietstar-one/pull/113), open when this was written, makes this change;
the audited commit does not have it.

**F5. A check that is not made keeps "UP", then disappears.** *Evidence:* Prometheus returns a last sample for 5 minutes
unless the series was marked as ended; after that nothing is left to draw. *Impact:* four tiles instead of five, and
nothing says which is missing. A `public` probe that was never configured looks the same as one that was lost.
ProbeMissing fires after 5 more minutes. *Remedy:* the query names every expected probe and answers "not checked" or "off".

**F6. The first failure of its kind is never drawn.** *Evidence:* the applications create a series with its first event,
so it begins at 1, not at 0; `rate` and `increase` see no change. That holds for each combination of method, status and
aborted, and starts again with each server process. If 40 failures happen within the first minute, the series begins at
40 and all are invisible. *Impact:* #11 shows a flat 0 for a real failure, and #17 misses the first browser error after
every deployment, when it matters most. HighErrorRate and BrowserErrors read the same series, so they start late too;
that is outside this ticket ([owner decision 6](dashboard-redesign.md#owner-decisions)). *Remedy:* count single events
from the log, where each has a line (#17, #32).

**F7. Green after a failed backup.** *Evidence:* the tile shows the age of the last *good* backup. A run that failed an
hour ago changes nothing until the good one is 26 hours old. *Impact:* green beside a firing critical alert, although the
runbook says not to deploy. *Remedy:* "LAST FAILED" in the tile.

**F8. "Errors of every service" has none of the web container's.** *Evidence:* the page renderer writes
`ERROR {"name":...}` (`error-reporter.ts`). Alloy's expression for the level knows the .NET, Caddy and Keycloak formats,
so this line gets `unknown`; #23 and #24 select `error`. *Impact:* pages that fail while rendering appear on no panel.
*Remedy on the dashboard:* a second query for that line in #23. The better remedy, a level for web lines in Alloy, needs
[owner decision 7](dashboard-redesign.md#owner-decisions).

### P2

| ID | Evidence and impact | Remedy |
|---|---|---|
| F9 | `RpcTelemetry.cs` records `NONE` when an exception escaped or the content type was refused. #11 and HighErrorRate list five named statuses, so such a call shows in #9 only | add `NONE` to #32; the alert: owner decision 6 |
| F10 | `changes(container_start_time_seconds[…])` counts how often the start time of the *same name* changed. The time is the creation time of the container's control group (cAdvisor, `helpers.go`), new with every start. One restart is drawn at three steps in a row (4-minute window, 1-minute steps). A slot whose name was not there before counts 0, so "a deployment counts once" is true for `worker` and `web`, not for a new `server` slot. Two restarts within 30 s count once | a table: last start, and starts in the range |
| F11 | HostMemoryLow has no panel, and neither has the processor, although Alloy collects both. HighLatency's runbook asks for "processor and memory use" | #28 |
| F12 | From a red tile the reader has to know which panel, query and runbook section comes next | links on every panel, method and role variables |
| F13 | `db_client_connection_count` alone cannot say "nearly exhausted". The server's pool holds 16 by default, the worker's its concurrency plus 2. Npgsql documents a maximum, `db.client.connection.max`; that it arrives as `db_client_connection_max` is unverified | used divided by the maximum (#15) |
| F14 | The owner took seven warnings that Caddy writes at every start for a fault. Nothing says what a warning means or that a start explains them | say it in the description, show starts beside it, never color warnings red |
| F15 | A stack without a public address shows "Certificate: No data" on red, because the lowest step is red (source, as F1). A candidate shows "Backup age: none" on red for ever | "OFF" and "NOT EXPECTED" in a neutral color |
| F16 | HighLatency leaves out `UploadProductImage`; #10 and #12 do not, so a large photo raises the graph and no alert. #12 gives a method with one call the same bar as one with a thousand, and the value depends on the bucket: between 1 and 2.5 s it can only interpolate | leave uploads out of #10; show calls beside p95 in #12 |
| F17 | Docker asks `/api/readyz` every 10 s, Alloy every 30 s. None of it is left out of `http_server_request_duration_seconds`, so an idle site shows traffic. The same requests enlarge the denominator of HighHttpErrorRate | filter by route in #13 |
| F18 | Whether calls fail or are slow must be read from curves, below the tiles. The alert for latency comes after 10 minutes at the earliest | two tiles (#26, #27) |
| F19 | Logs are kept 14 days, traces 3. The link works for any line that has `TraceId:`, which only server and worker lines written within a traced operation have | say it in the panel's description |

### P3

- **F20.** With #25 the refresh can follow the data: 1 minute.
- **F21.** Yellow at 26 h (#4), red at 3 days (#5), yellow at 60 s (#6) and at 0.5 s (#12) match no alert, objective or
  recorded baseline. [Owner decision 4](dashboard-redesign.md#owner-decisions).
- **F22.** #12 is red from 1 s; HighLatency is a warning. Red then means two things.
- **F23.** The [table of presentation](#presentation) lists each. The worst: five graphs without a unit, percentiles called
  "half", "95%" and "99%", an explanation inside a title (#13), colors that depend on the order of the series.
- **F24.** `sortOrder` 1 is alphabetical (`types.ts`): BackupFailed before EndpointDown, pending before firing.

### Checked and correct

- Rates are taken before sums, and buckets keep `le`; no percentile is averaged. A counter that starts again is handled.
- gRPC and HTTP are separate, and the title of #13 warns that gRPC-Web answers 200.
- #12 is what it says, a ranking over the selected time, not a rolling trend.
- `percentunit` thresholds are fractions, as they must be. #20 counts processors and says so.
- #19 uses memory the kernel cannot take back, the same as its alert.
- #24 uses a window equal to its step, so a line is counted once.

## Inventory

All panels are in `infra/config/monitoring/grafana/overview.json`. Class: keep, change, move, merge or retire. No panel is
merged or retired: each has a question that somebody asks. x, y, w, h are Grafana's units (24 columns).

| Panel | Type | Title | x, y, w, h | Source | Class | Goes to |
|---|---|---|---|---|---|---|
| #1 | row | Is it up? | 0, 0, 24, 1 | - | change | Overview |
| #2 | stat | Endpoints | 0, 1, 12, 4 | prometheus | change | Overview |
| #3 | alertlist | Alerts | 12, 1, 12, 8 | Prometheus (rules) | change | Overview |
| #4 | stat | Backup age | 0, 5, 3, 4 | prometheus | change | Overview |
| #5 | stat | Certificate | 3, 5, 3, 4 | prometheus | change | Overview |
| #6 | stat | Outbox age | 6, 5, 3, 4 | prometheus | change | Overview |
| #7 | stat | Disk left | 9, 5, 3, 4 | prometheus | change | Overview |
| #8 | row | Requests | 0, 9, 24, 1 | - | keep | Overview |
| #9 | timeseries | RPCs by status | 0, 10, 8, 8 | prometheus | change | Overview |
| #10 | timeseries | RPC latency | 8, 10, 8, 8 | prometheus | change | Overview |
| #11 | timeseries | Failed RPCs | 16, 10, 8, 8 | prometheus | change | Overview |
| #12 | bargauge | Slowest RPCs in the selected time (95%) | 0, 18, 12, 9 | prometheus | move, change | Diagnostics |
| #13 | timeseries | HTTP requests by status (gRPC-Web answers 200 whatever the RPC's status) | 12, 18, 12, 9 | prometheus | move, change | Diagnostics |
| #14 | row | Database and outbox | 0, 27, 24, 1 | - | change | Overview |
| #15 | timeseries | Database connections | 0, 28, 8, 8 | prometheus | move, change | Diagnostics |
| #16 | timeseries | Outbox events | 8, 28, 8, 8 | prometheus | change | Overview |
| #17 | timeseries | Errors browsers reported | 16, 28, 8, 8 | prometheus | change | Overview |
| #18 | row | Containers and host | 0, 36, 24, 1 | - | move | Diagnostics |
| #19 | timeseries | Memory, share of the limit | 0, 37, 8, 8 | prometheus | move | Diagnostics |
| #20 | timeseries | Processor use | 8, 37, 8, 8 | prometheus | move, change | Diagnostics |
| #21 | timeseries | Restarts (a deployment counts once) | 16, 37, 8, 8 | prometheus | move, change | Diagnostics |
| #22 | row | Logs | 0, 45, 24, 1 | - | move | Diagnostics |
| #23 | logs | Errors of every service | 0, 46, 24, 10 | loki | move, change | Diagnostics |
| #24 | timeseries | Warnings and errors by service | 0, 56, 24, 7 | loki | change | Overview |

### Rows

| Row | Content | Assessment |
|---|---|---|
| #1 Is it up? | Heads #2 to #7 | Keep first; the title asks about "up", the content is wider (backups, disks): rename |
| #8 Requests | Heads #9 to #13 | Keep; #12 and #13 leave it for Diagnostics |
| #14 Database and outbox | Heads #15 to #17 | Browser errors are neither database nor outbox: rename for what it holds |
| #18 Containers and host | Heads #19 to #21 | Named "host" and holds no host panel (F11): move, and add one |
| #22 Logs | Heads #23 and #24 | Move with the log panel; the count goes to Overview because it is a trend |

### Questions and fit

The reader is the owner, who is also the operator; there is no second role today. "First" means the first screen.

| Panel | Question | Next action | Fit | Duplication and hierarchy | Why it changes |
|---|---|---|---|---|---|
| #2 Endpoints | Do the public paths answer now? | [EndpointDown](../infrastructure/monitoring.md#endpointdown), [ProbeMissing](../infrastructure/monitoring.md#probemissing) | Stat fits: one state per probe, in words | First, rightly. Repeats EndpointDown on purpose, two minutes earlier | Say "not checked" and "off" instead of dropping the tile (F5) |
| #3 Alerts | What needs attention? | The alert's own runbook section | Alert list fits | First, rightly | Order, empty state and a proof that the rules run (F3, F24) |
| #4 Backup age | Is there a recent good backup? | [BackupFailed](../infrastructure/monitoring.md#backupfailed), [BackupMissing](../infrastructure/monitoring.md#backupmissing) | Stat fits | First screen fits a DEMO-critical fact | Show a failed run and "not expected" (F7, F15) |
| #5 Certificate | When does the public certificate end? | [CertificateExpiring](../infrastructure/monitoring.md#certificateexpiring) | Stat fits | Changes slowly; kept on the first screen because expiry stops the site | Tell "off" from "not checked" (F15) |
| #6 Outbox age | Is background work late? | [OutboxStuck](../infrastructure/monitoring.md#outboxstuck) | Stat fits | Age here, depth in #16: complementary, not duplicates | No data must not be green (F1) |
| #7 Disk left | Is a disk filling up? | [DiskAlmostFull](../infrastructure/monitoring.md#diskalmostfull) | Stat fits; two values in 3 columns are cramped | Only disk panel; no trend behind it | Show the fuller disk, trend in Diagnostics (#35) |
| #9 RPCs by status | How many calls, and how do they end? | #11, then Diagnostics | Time series fits; stacking does not (F4) | Leads the row, rightly | Unstacked by PR #113; fixed colors per status |
| #10 RPC latency | Is the application slow? | [HighLatency](../infrastructure/monitoring.md#highlatency), #12 | Time series fits | No duplicate | Same calls as the alert (F16); name the percentiles |
| #11 Failed RPCs | Which method fails? | [HighErrorRate](../infrastructure/monitoring.md#higherrorrate), logs | Time series fits a rate, not single failures | Subset of #9 with the method added: useful | Honest empty state (F2), first failure (F6), `NONE` (F9) |
| #12 Slowest RPCs in the selected time | Which method is slow? | A trace of that method | Bar gauge ranks, but cannot show the number of calls | Detail of #10 | Table with the volume, one level down (F16) |
| #13 HTTP requests by status | Does plain HTTP (sign-in, images) fail? | [HighHttpErrorRate](../infrastructure/monitoring.md#highhttperrorrate) | Time series fits | Overlaps #9: every RPC is also an HTTP 200 | Leave the probes out (F17); one level down |
| #15 Database connections | Does a pool run out? | Database section of the log | Time series fits | No duplicate | Show it against the limit (F13) |
| #16 Outbox events | Does the queue grow, did events die? | [OutboxBacklogGrowing](../infrastructure/monitoring.md#outboxbackloggrowing), [OutboxDeadLetters](../infrastructure/monitoring.md#outboxdeadletters) | Time series fits | Depth; the age is #6 | Threshold line at 20, unit, fixed colors |
| #17 Errors browsers reported | Did a page break for somebody? | [BrowserErrors](../infrastructure/monitoring.md#browsererrors) | A count per interval belongs in bars, not a line | No duplicate; also in #23 as log lines | Count from the log, so the first one shows (F6) |
| #19 Memory, share of the limit | Which container nears its limit? | [ContainerMemoryHigh](../infrastructure/monitoring.md#containermemoryhigh) | Time series fits; axis fixed at 0 to 1 | No duplicate | Kept as it is, plus the alert's line at 0.9; one level down |
| #20 Processor use | Which container uses the processor? | [HighLatency](../infrastructure/monitoring.md#highlatency) | Time series fits | No duplicate | Unit in the title; the host total is new (#28) |
| #21 Restarts | What restarted, and when? | [ContainerRestarting](../infrastructure/monitoring.md#containerrestarting) | Bars of a rolling window do not fit an event | No duplicate | Table with the last start and the starts in the range (F10) |
| #23 Errors of every service | What do the services say went wrong? | The trace, by the link in the line | Logs fit | Lines behind #24 | Role and level variables; the renderer's errors (F8, F19) |
| #24 Warnings and errors by service | When did warnings begin, and where? | #23 with level `warn` | Stacked bars fit: the parts add up to a total | Below the lines it summarizes: wrong order | Move above; say that a warning is not an incident (F14) |

### Presentation

No panel uses a transform or sets decimals. All stat tiles color their background and draw no sparkline. Tooltips of the
graphs show all series, largest first.

| Panel | Unit, precision | Thresholds and their evidence | Legend |
|---|---|---|---|
| #2 | none, words | red under 1, green from 1; EndpointDown fires at 0 for 2 min | probe |
| #3 | - | state filter firing, pending, error; Watchdog left out by label | - |
| #4 | `s`, automatic decimals | yellow 26 h: **no source found**; red 48 h = BackupMissing | fixed |
| #5 | `s`, automatic | yellow under 14 d = CertificateExpiring; red under 3 d: **no source found** | fixed |
| #6 | `s`, automatic | yellow 60 s: **no source found**; red 300 s = OutboxStuck, which also waits 5 min | fixed |
| #7 | `percentunit` | yellow under 15 % = DiskAlmostFull (10 min); red under 5 % = DiskFull (2 min) | mount point, a path the reader must know |
| #9 | `reqps` | none | status; color by series order, so a status can change color |
| #10 | `s` | none | "half", "95%", "99%": not one naming |
| #11 | `reqps` | none | method and status; grows with both |
| #12 | `s` | yellow 0.5 s: **no source found**; red 1 s = HighLatency, which is a *warning* and pools all methods | full method name |
| #13 | `reqps` | none | status code |
| #15 | **none** | none | job and state |
| #16 | **none** | none, though alerts use 20 and 0 | waiting, dead |
| #17 | **none**; `increase` gives fractions | none, though the alert uses 10 in 15 min | "errors" |
| #19 | `percentunit`, 0 to 1 | none, though the alert uses 0.9 for 10 min | container; 15 or more names in a third of the width |
| #20 | `short`; the description says 1 is one processor | none | container, as #19 |
| #21 | **none** | none; ContainerRestarting fires over 2 in 15 min | container |
| #23 | - | - | time shown, lines wrapped, no line limit set |
| #24 | **none** | none | role and level; color by series order |

## Queries

As written in the file:

- **#2 A** `probe_success`
- **#4 A** `time() - max(vietstar_backup_last_success_timestamp_seconds) or vector(-1)`
- **#5 A** `min(probe_ssl_earliest_cert_expiry) - time()`
- **#6 A** `max(vietstar_outbox_oldest_age_seconds)`
- **#7 A** `min by (mountpoint) (node_filesystem_avail_bytes / node_filesystem_size_bytes)`
- **#9 A** `sum by (rpc_grpc_status_code) (rate(vietstar_rpc_server_duration_seconds_count[$__rate_interval]))`
- **#10 A** `histogram_quantile(0.5, sum by (le) (rate(vietstar_rpc_server_duration_seconds_bucket[$__rate_interval])))`
- **#10 B** `histogram_quantile(0.95, sum by (le) (rate(vietstar_rpc_server_duration_seconds_bucket[$__rate_interval])))`
- **#10 C** `histogram_quantile(0.99, sum by (le) (rate(vietstar_rpc_server_duration_seconds_bucket[$__rate_interval])))`
- **#11 A** `sum by (rpc_method, rpc_grpc_status_code) (rate(vietstar_rpc_server_duration_seconds_count{rpc_grpc_status_code=~"Internal|Unknown|Unavailable|DataLoss|DeadlineExceeded"}[$__rate_interval]))`
- **#12 A** `topk(10, histogram_quantile(0.95, sum by (le, rpc_method) (rate(vietstar_rpc_server_duration_seconds_bucket[$__range]))))`
- **#13 A** `sum by (http_response_status_code) (rate(http_server_request_duration_seconds_count[$__rate_interval]))`
- **#15 A** `sum by (job, db_client_connection_state) (db_client_connection_count)`
- **#16 A** `max(vietstar_outbox_waiting)`
- **#16 B** `max(vietstar_outbox_dead)`
- **#17 A** `sum(increase(vietstar_client_errors_total[$__rate_interval]))`
- **#19 A** `container_memory_rss / (container_spec_memory_limit_bytes > 0)`
- **#20 A** `sum by (name) (rate(container_cpu_usage_seconds_total[$__rate_interval]))`
- **#21 A** `changes(container_start_time_seconds[$__rate_interval]) > 0`
- **#23 A** `{level="error"}`
- **#24 A** `sum by (role, level) (count_over_time({level=~"warn|warning|error"}[$__auto]))`

#3 has no query: it asks Prometheus's rules, state firing, pending or error, without `alertname="Watchdog"`.

M is the number of methods called since the server started, S the number of statuses seen; `aborted` doubles both at most.
The contracts define 110 RPCs, so 110 is the upper limit of M; a histogram has 13 bucket series for each combination.
**Every estimate in the last column is unverified.** At 6 hours and a 1-minute step a graph has 361 points per series.

| Query | Window | Reducer, missing data | Correctness | Reads (static estimate) |
|---|---|---|---|---|
| #2 A | instant; Prometheus looks back 5 min | last | Correct for a probe that is made. One that is not made keeps its last value for up to 5 min, then its tile is gone (F5, reproduced) | 4 or 5 series |
| #4 A | instant | last; `-1` when absent | Precedence is right: `or` binds weaker than `-`. Ignores a newer failure (F7, reproduced). `-1` stands for "no backup" and for "no host metrics" | 2 series |
| #5 A | instant | last | Correct. No series when no public address is watched | 1 series |
| #6 A | instant | last | Correct; `max` is safe because one worker samples. The worker reports 0 for an empty outbox, so a missing series is missing telemetry | 1 series |
| #7 A | instant | last | Correct; both metrics carry the same labels. Same expression as the alerts | 2 disks watched; others if Alloy sees more |
| #9 A | `$__rate_interval` | every step | Rate before sum, resets handled. gRPC status, so correct where HTTP says 200. `NONE` is a status here (F9). Zero traffic: 0, not a gap, once a status was seen | M × S × 2 series read, S drawn |
| #10 A | `$__rate_interval` | every step | Buckets summed by `le` before the 0.5 quantile: correct, no averaged percentile. Zero traffic gives NaN, a gap | 13 × M × S × 2 series, read again by each of A, B and C |
| #10 B | `$__rate_interval` | every step | Buckets summed by `le` before the 0.95 quantile: correct, no averaged percentile. Includes image uploads, the alert does not (F16) | 13 × M × S × 2 series, read again by each of A, B and C |
| #10 C | `$__rate_interval` | every step | Buckets summed by `le` before the 0.99 quantile: correct, no averaged percentile. Under 100 calls in the window it is the slowest call's bucket | 13 × M × S × 2 series, read again by each of A, B and C |
| #11 A | `$__rate_interval` | every step | Rate before sum. The first failure of a method and status is never drawn (F6, reproduced); `NONE` left out (F9); empty means "none" (F2) | failed methods only: few |
| #12 A | `$__range`, instant | last | A ranking over the selected range, as its title says, not a trend. Methods without a call are NaN and still take a place in `topk` (reproduced). No volume; one 1.1 s call reads 2.4 s, because its bucket ends at 2.5 (reproduced) | 13 × M × S × 2 series over the **whole range**: the costliest metric query |
| #13 A | `$__rate_interval` | every step | Correct. gRPC-Web is 200 whatever its status, as the title warns. Readiness checks every 10 s and every probe are in it (F17) | routes × codes read, codes drawn |
| #15 A | instant value per step | every step | A gauge, summed over instances and pools: correct as a count. No limit beside it, so not a utilization (F13) | jobs × instances × 2 |
| #16 A | as #15 | every step | Correct: depth of undelivered routed events | 1 series |
| #16 B | as #15 | every step | Correct: dead events. Hidden near 0 when A is large | 1 series |
| #17 A | `$__rate_interval` | every step | The first errors after a server start are never counted (F6, reproduced). Windows overlap at short ranges, so the area counts an error up to 4 times | 1 or 2 series |
| #19 A | instant value per step | every step | Correct: memory the kernel cannot take back, as in the alert. A container without a limit is left out silently | 1 per container |
| #20 A | `$__rate_interval` | every step | Correct: processors, not percent. No statement about how many there are | 1 per container |
| #21 A | `$__rate_interval` | every step; `> 0` hides the rest | Counts changes of the control group's creation time, not deployments (F10, reproduced) | 1 per container |
| #23 A | the selected range | newest first | Selects one label over all roles. Misses what has the level `unknown` (F8). No parser, so no parsing cost | all error streams, up to the data source's line limit |
| #24 A | `$__auto` | every step | Window equals the step, so nothing is counted twice. `warning` never occurs: Alloy writes `warn` | reads every warning and error line of the range |

Together the page sends 21 queries per refresh when every panel is in view, so 42 a minute; Grafana does not ask for
panels that were never scrolled into view (unverified for this version). The three to measure first are #12 (whole
range, all buckets), #10 (the same buckets three times) and #23 (text of the whole range).

## Logs and traces

| Path | State |
|---|---|
| line to trace | `derivedFields` finds `TraceId:` and 32 hexadecimal digits, as .NET writes its scope. For server and worker only; Caddy, Keycloak and web have no trace ID |
| trace to lines | `tracesToLogsV2` asks `{role=~"server\|worker"} \|= "<trace ID>"`, 5 minutes around the span: labels first, plain text match, narrow time, as [Loki advises](https://grafana.com/docs/loki/latest/query/bp-query/) |
| one call to its line | the response header `x-request-id` is in the log line and in the span (`vietstar.request_id`) |

Synthetic example, every value invented:

```text
2026-01-01T00:00:00.000Z info: Vietstar.Transport.Grpc.RpcTelemetryMiddleware[1] => SpanId:0123456789abcdef, TraceId:0123456789abcdef0123456789abcdef, ParentId:0000000000000000 => request 00000000-0000-0000-0000-000000000001 rpc example.v1.Example/Get Internal in 12.3 ms, request 5 B, response -1 B, aborted False, id 00000000-0000-0000-0000-000000000001
```

The way there and back is by configuration; nobody followed it on a screen for this audit (unverified).

## Coverage by method

RED for the server, USE for resources, the four golden signals for what users feel. "Alert" names a rule in `alerts.yml`.

| Signal | Shown today | Alert | Gap |
|---|---|---|---|
| Traffic: rate of RPC, HTTP | #9, #13 | none, on purpose | probes counted as traffic (F17) |
| Errors: RPC | #9, #11 | HighErrorRate | F6, F9 |
| Errors: HTTP | #13 | HighHttpErrorRate | F17 |
| Errors: browser, page renderer | #17; renderer none | BrowserErrors; renderer none | F6, F8 |
| Latency: RPC | #10, #12 | HighLatency | failed and successful calls are pooled; distribution not shown |
| Latency: HTTP, page rendering, web vitals | none | none | HTTP duration is collected, not shown; the others are not measured |
| Saturation: database pool | #15 | none | no limit (F13); waiting callers are not measured |
| Saturation: outbox | #6, #16 | OutboxStuck, OutboxBacklogGrowing, OutboxDeadLetters | no history of the age |
| Containers: utilization | #19, #20 | ContainerMemoryHigh | throttling is not collected |
| Containers: errors | #21 | ContainerRestarting, WorkerDown | F10 |
| Host: utilization | none | HostMemoryLow | F11 |
| Disks | #7 | DiskAlmostFull, DiskFull | no trend |
| PostgreSQL, Garage, Keycloak inside | none | EndpointDown only | not collected: would need new instrumentation, not proposed |
| Monitoring itself | #3 through alerts | TelemetryMissing, MonitoringComponentDown, CollectorDown, NotificationsFailing, Watchdog | F3 |
| Backups, certificate | #4, #5 | BackupFailed, BackupMissing, CertificateExpiring | F7, F15 |

## Measurement plan

It needs a candidate stack, never the DEMO, and about 1.5 GB of free memory
([what monitoring costs](../infrastructure/monitoring.md#what-it-costs)). Record the commit, the machine and the number of
RPC methods called, since these decide the result.

1. Start a candidate with telemetry and a monitoring stack that watches it:

   ```sh
   pwsh infra/scripts/candidate.ps1 up -Telemetry
   task monitoring:up -- -Watch vietstar-candidate
   ```

2. Create traffic for at least 30 minutes: walk through the site, or use the steady load of
   `scripts/ci/monitoring-measure.ts` (which starts a monitoring stack of its own, so not at the same time).
3. Open `http://localhost:3301` at a window of 1366×768. For each panel open the menu, Inspect,
   [Stats and Query](https://grafana.com/docs/grafana/latest/visualizations/panels-visualizations/panel-inspector/), and
   note the time, the number of queries, the rows and series, and the step.
4. Do it for the last 30 minutes and for 6 hours; and for 7 days if the stack is that old. Take each three times and
   write down the middle one: the first can be slower because nothing is cached.
5. Start with #10, #12, #23 and #24. Fill this table, one line per panel and range:

   | Panel | Range | Step | Queries | Series | Rows | Time, ms (three runs) |
   |---|---|---|---|---|---|---|

6. Check the states that only a screen shows: stop the candidate's worker (F1), Alloy (F2, F5) and Prometheus (F3),
   one at a time, and take a screenshot after 1, 6 and 10 minutes.
7. Remove both stacks: `task monitoring:remove -- -Watch vietstar-candidate -Confirm`, then the candidate.
   `task candidate:remove` deletes every candidate on the machine, so check first that no other one is in use.
