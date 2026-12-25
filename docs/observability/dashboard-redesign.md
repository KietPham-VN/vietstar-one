# Dashboard redesign

A proposal: nothing here is built. It applies the [design system](dashboard-design-system.md) to the findings (F1 to F24) of
the [audit](dashboard-audit.md). Panels keep their IDs; #25 to #36 are new and use metrics and logs that are collected
today. No panel needs new instrumentation.

## Dashboards

| | Vietstar One overview | Vietstar One diagnostics |
|---|---|---|
| UID, file | `vietstar-overview`, `overview.json` (unchanged) | `vietstar-diagnostics`, `diagnostics.json` (new) |
| Levels | Overview, Trends | Diagnostics, then Details in Explore |
| Reader | the owner, from an alert, a phone or a daily look | the owner, while looking for a cause |
| Question | Is it healthy, and since when not? | What exactly, and which request shows it? |
| Range, refresh | 6 hours, 1 minute | 1 hour, or that of the link; none |
| Variables | none | `method`, `role`, `level` |
| Owner | the repository's owner, who approves changes to `infra/config/monitoring` | the same |

**Why two.** Health and trends belong together: the first question after "it is red" is "since when". Diagnostics needs
variables, which on the overview would hide a problem behind a filter, and holds the costly queries (whole range, log
text), which a home page should not repeat every minute. A third dashboard for details would copy what Explore does.
The price is one click, and a second file to keep.

```mermaid
flowchart LR
  A["Alert: Telegram, email"] --> R["Runbook section in monitoring.md"]
  A --> O["Overview: first screen"]
  O --> T["Trends: same dashboard, below"]
  O --> R
  T -->|"same time range"| D["Diagnostics: method, role, level"]
  O -->|"same time range"| D
  D -->|"method"| X["Explore: Tempo search"]
  D -->|"TraceId in the line"| S["One trace"]
  X --> S
  S -->|"trace ID, 5 minutes around"| L["Explore: Loki lines"]
  L --> S
```

## Wireframes

One character is a quarter of a column, one line a unit of height; the numbers are panel IDs. Every line of panels is 24
columns wide.

### Before

`vietstar-overview`, 63 units high:

```text
+- #1 Is it up? --------------------------------------------------------------------------------+
+-----------------------------------------------+-----------------------------------------------+
| #2 Endpoints                                  | #3 Alerts                                     |
|                                               |                                               |
|                                               |                                               |
+-----------+-----------+-----------+-----------+                                               |
| #4 Backup | #5        | #6 Outbox | #7 Disk   |                                               |
| age       | Certifica | age       | left      |                                               |
|           |           |           |           |                                               |
+- #8 Requests ---------+-----------+-----------+-----------------------------------------------+
+-------------------------------+-------------------------------+-------------------------------+
| #9 RPCs by status             | #10 RPC latency               | #11 Failed RPCs               |
|                               |                               |                               |
|                               |                               |                               |
|                               |                               |                               |
|                               |                               |                               |
|                               |                               |                               |
|                               |                               |                               |
+-------------------------------+---------------+---------------+-------------------------------+
| #12 Slowest RPCs in the selected time (95%)   | #13 HTTP requests by status (gRPC-Web answers |
|                                               | 200 whatever the RPC's status)                |
|                                               |                                               |
|                                               |                                               |
|                                               |                                               |
|                                               |                                               |
|                                               |                                               |
|                                               |                                               |
+- #14 Database and outbox ---------------------+-----------------------------------------------+
+-------------------------------+-------------------------------+-------------------------------+
| #15 Database connections      | #16 Outbox events             | #17 Errors browsers reported  |
|                               |                               |                               |
|                               |                               |                               |
|                               |                               |                               |
|                               |                               |                               |
|                               |                               |                               |
|                               |                               |                               |
+- #18 Containers and host -----+-------------------------------+-------------------------------+
+-------------------------------+-------------------------------+-------------------------------+
| #19 Memory, share of the      | #20 Processor use             | #21 Restarts (a deployment    |
| limit                         |                               | counts once)                  |
|                               |                               |                               |
|                               |                               |                               |
|                               |                               |                               |
|                               |                               |                               |
|                               |                               |                               |
+- #22 Logs --------------------+-------------------------------+-------------------------------+
+-----------------------------------------------------------------------------------------------+
| #23 Errors of every service                                                                   |
|                                                                                               |
|                                                                                               |
|                                                                                               |
|                                                                                               |
|                                                                                               |
|                                                                                               |
|                                                                                               |
|                                                                                               |
+-----------------------------------------------------------------------------------------------+
| #24 Warnings and errors by service                                                            |
|                                                                                               |
|                                                                                               |
|                                                                                               |
|                                                                                               |
|                                                                                               |
+-----------------------------------------------------------------------------------------------+
```

### After: overview

36 units high; the first screen ends at 12.

```text
+- #1 Is it healthy now? -----------------------------------------------------------------------+
+-----------------------------------------------+-----------------------------------------------+
| #2 Endpoints                                  | #3 Active alerts                              |
|                                               |                                               |
|                                               |                                               |
+-----------------------------------------------+                                               |
| #25 Telemetry, age of the newest sample       |                                               |
|                                               |                                               |
|                                               |                                               |
+---------------+---------------+---------------+---------------+---------------+---------------+
| #26 Failed    | #27 95%       | #6 Outbox age | #4 Backup age | #5            | #7 Disk left, |
| RPCs, 5 min   | latency, 10   |               |               | Certificate   | fullest       |
+- #8 Requests -+---------------+---------------+---------------+---------------+---------------+
+-------------------------------+-------------------------------+-------------------------------+
| #9 RPCs by status             | #10 RPC latency               | #11 Failed RPCs               |
|                               |                               |                               |
|                               |                               |                               |
|                               |                               |                               |
|                               |                               |                               |
|                               |                               |                               |
|                               |                               |                               |
+- #14 Background work and capacity ----------------------------+-------------------------------+
+-------------------------------+-------------------------------+-------------------------------+
| #16 Outbox events             | #17 Browser errors per        | #28 Host processor and memory |
|                               | interval                      | used                          |
|                               |                               |                               |
|                               |                               |                               |
|                               |                               |                               |
|                               |                               |                               |
|                               |                               |                               |
+-------------------------------+---------------+---------------+-------------------------------+
| #29 Endpoint history                          | #24 Log warnings and errors per interval      |
|                                               |                                               |
|                                               |                                               |
|                                               |                                               |
|                                               |                                               |
+-----------------------------------------------+-----------------------------------------------+
```

### After: diagnostics

55 units high:

```text
+- #30 Requests --------------------------------------------------------------------------------+
+-----------------------------------------------+-----------------------------------------------+
| #12 Slowest RPCs in the selected time         | #13 HTTP requests by status, probes left out  |
|                                               |                                               |
|                                               |                                               |
|                                               |                                               |
|                                               |                                               |
|                                               |                                               |
|                                               |                                               |
|                                               |                                               |
+-----------------------------------------------+-----------------------------------------------+
| #31 RPC latency distribution                  | #32 Failed calls in the selected time         |
|                                               |                                               |
|                                               |                                               |
|                                               |                                               |
|                                               |                                               |
|                                               |                                               |
|                                               |                                               |
+- #33 Database and outbox ---------------------+-----------------------------------------------+
+-----------------------------------------------+-----------------------------------------------+
| #15 Database pool in use                      | #34 Outbox age                                |
|                                               |                                               |
|                                               |                                               |
|                                               |                                               |
|                                               |                                               |
|                                               |                                               |
|                                               |                                               |
+- #18 Containers and host ---------------------+-----------------------------------------------+
+-------------------------------+-------------------------------+-------------------------------+
| #19 Memory, share of the      | #20 Processor use, in         | #21 Container starts          |
| limit                         | processors                    |                               |
|                               |                               |                               |
|                               |                               |                               |
|                               |                               |                               |
|                               |                               |                               |
|                               |                               |                               |
+-------------------------------+---------------+---------------+-------------------------------+
| #35 Disk left                                 | #36 Monitoring components                     |
|                                               |                                               |
|                                               |                                               |
|                                               |                                               |
|                                               |                                               |
|                                               |                                               |
|                                               |                                               |
+- #22 Logs ------------------------------------+-----------------------------------------------+
+-----------------------------------------------------------------------------------------------+
| #23 Log lines                                                                                 |
|                                                                                               |
|                                                                                               |
|                                                                                               |
|                                                                                               |
|                                                                                               |
|                                                                                               |
|                                                                                               |
|                                                                                               |
+-----------------------------------------------------------------------------------------------+
```

### The first screen

A panel of height h is 38h - 8 pixels. What is left for panels depends on the browser; this is a budget, **not a
measurement**:

| Screen | Windows taskbar and browser bars | Grafana's header, time picker, margin | Left | Units |
|---|---|---|---|---|
| 1366×768 | 170 | 130 | 468 px | 12 |
| 1920×1080 | 170 | 130 | 780 px | 20 |

- **At 1366×768** the first screen is y 0 to 11: endpoints, active alerts, telemetry and six tiles, 448 pixels. A tile of 4
  columns is about 215 pixels wide, so its text must be short. If the measured budget is smaller, drop row header #1
  first, then make #2 and #25 one unit lower.
- **At 1920×1080** it also shows the row "Requests" with #9 to #11 almost whole (they end at unit 21).
- Today the tiles end at unit 9, so they fit as well. What is new on the first screen is not space but answers:
  telemetry, failed calls and latency.

**Narrow.** Under 768 pixels each panel is as wide as the screen and keeps its height (Grafana's grid, `SceneGridLayout`).
The order on a phone, with the height reached:

| | Panel | Height | Sum |
|---|---|---|---|
| 1 | #1 Is it healthy now? | 1 | 1 |
| 2 | #2 Endpoints | 4 | 5 |
| 3 | #3 Active alerts | 8 | 13 |
| 4 | #25 Telemetry, age of the newest sample | 4 | 17 |
| 5 | #26 Failed RPCs, 5 min | 3 | 20 |
| 6 | #27 95% latency, 10 min | 3 | 23 |
| 7 | #6 Outbox age | 3 | 26 |
| 8 | #4 Backup age | 3 | 29 |
| 9 | #5 Certificate | 3 | 32 |
| 10 | #7 Disk left, fullest | 3 | 35 |

Endpoints and alerts come first; telemetry needs a short scroll on a phone, since it ends at unit 17, 638 pixels. Tiles stack one
below the other. Wide tables may need sideways scrolling, so the method is the first column.

### Exceptions to the preferred widths

| Panel | Width | Reason |
|---|---|---|
| #2, #25 | 12, not 4 or 6 | one tile holds a state for each of 5 or 6 things; at 6 columns their names would be cut |
| #3 | 12 | the text of an alert is a sentence |
| #21 | 8, not 12 | three short columns, beside #19 and #20, which explain a restart |
| #29, #36 | 12 | a timeline of 5 rows; whole width would not show more |

## Panels

Every panel and row of today's dashboard appears here once. Position is x, y, w, h.

### Overview

| Panel | Title | Type | Before: x, y, w, h | After: x, y, w, h | Shows | Change |
|---|---|---|---|---|---|---|
| #1 | Is it healthy now? | row | 0, 0, 24, 1 | 0, 0, 24, 1 | header | renamed |
| #2 | Endpoints | stat | 0, 1, 12, 4 | 0, 1, 12, 4 | stat; 1 `UP` green, 0 `DOWN` red, -1 `NOT CHECKED` purple, -2 `OFF` neutral | names every expected probe (F5). A result over 150 s old counts as not checked. If the `host` source is lost, `public` has no tile: #25 shows why |
| #3 | Active alerts | alertlist | 12, 1, 12, 8 | 12, 1, 12, 8 | alert list, firing first (`sortOrder` 3), Watchdog left out | title and order (F24); the list cannot sort by severity |
| #25 | Telemetry, age of the newest sample | stat | - | 0, 5, 12, 4 | stat; age green, over 150 s yellow, -1 `NO DATA` purple | **new.** One tile for each source, and the rules (F1, F2, F3) |
| #26 | Failed RPCs, 5 min | stat | - | 0, 9, 4, 3 | stat, `percentunit`; red over 5 %, -1 `NO TRAFFIC` neutral | **new** (F18). Same recorded series as HighErrorRate |
| #27 | 95% latency, 10 min | stat | - | 4, 9, 4, 3 | stat, `s`; yellow over 1 s, -1 `NO TRAFFIC` neutral | **new** (F18). Same expression as HighLatency |
| #6 | Outbox age | stat | 6, 5, 3, 4 | 8, 9, 4, 3 | stat, `s`; purple, green from 0, red from 300 | lowest step (F1); yellow at 60 s goes (F21) |
| #4 | Backup age | stat | 0, 5, 3, 4 | 12, 9, 4, 3 | stat, `s`; green, red from 48 h; -1 `NONE` red, -2 `LAST FAILED` red, -3 `NOT EXPECTED` neutral | F7, F15; yellow at 26 h: owner decision 4 |
| #5 | Certificate | stat | 3, 5, 3, 4 | 16, 9, 4, 3 | stat, `s`; red under 0, yellow under 14 d, green; -1 `NOT CHECKED` purple, -2 `OFF` neutral | F15; red at 3 days: owner decision 4 |
| #7 | Disk left, fullest | stat | 9, 5, 3, 4 | 20, 9, 4, 3 | stat, name and value; as today | the fuller disk only; both in #35 |
| #8 | Requests | row | 0, 9, 24, 1 | 0, 12, 24, 1 | header | unchanged |
| #9 | RPCs by status | timeseries | 0, 10, 8, 8 | 0, 13, 8, 8 | lines, `reqps`, not stacked | F4 (PR #113), fixed colors |
| #10 | RPC latency | timeseries | 8, 10, 8, 8 | 8, 13, 8, 8 | lines, `s`, line at 1 | uploads left out as in the alert (F16), legend |
| #11 | Failed RPCs | timeseries | 16, 10, 8, 8 | 16, 13, 8, 8 | lines, `reqps`; empty: "No failures measured, or no telemetry" | F2, F9; its description says that the first failure shows in #32 |
| #14 | Background work and capacity | row | 0, 27, 24, 1 | 0, 21, 24, 1 | header | renamed |
| #16 | Outbox events | timeseries | 8, 28, 8, 8 | 0, 22, 8, 8 | lines, `short`, line at 20 | dead events red by override; same data, from the recorded series |
| #17 | Browser errors per interval | timeseries | 16, 28, 8, 8 | 8, 22, 8, 8 | bars, `short` | from the log: the first error counts (F6) |
| #28 | Host processor and memory used | timeseries | - | 16, 22, 8, 8 | lines, `percentunit`, 0 to 1, line at 0.9 for memory | **new** (F11). Docker's machine, not Windows |
| #29 | Endpoint history | state-timeline | - | 0, 30, 12, 6 | state timeline, mappings of #2 | **new.** When an endpoint changed |
| #24 | Log warnings and errors per interval | timeseries | 0, 56, 24, 7 | 12, 30, 12, 6 | stacked bars, `short`; warn yellow, error red | beside the endpoints; its description says that a start brings warnings (F14) |

### Diagnostics

| Panel | Title | Type | Before: x, y, w, h | After: x, y, w, h | Shows | Change |
|---|---|---|---|---|---|---|
| #30 | Requests | row | - | 0, 0, 24, 1 | header | **new** |
| #12 | Slowest RPCs in the selected time | table | 0, 18, 12, 9 | 0, 1, 12, 9 | table: method, p95, calls; joined by method, sorted by p95; yellow over 1 s | volume beside the value, no idle methods (F16, F22). Uploads stay in the list |
| #13 | HTTP requests by status, probes left out | timeseries | 12, 18, 12, 9 | 12, 1, 12, 9 | lines, `reqps` | probes left out (F17); that the route label reads so is unverified |
| #31 | RPC latency distribution | heatmap | - | 0, 10, 12, 8 | heatmap, `le` in `s` | **new.** Is it all calls, or some? Needs traffic |
| #32 | Failed calls in the selected time | table | - | 12, 10, 12, 8 | table: method, status, calls | **new.** Exact, first failure included (F6, F9) |
| #33 | Database and outbox | row | - | 0, 18, 24, 1 | header | **new** |
| #15 | Database pool in use | timeseries | 0, 28, 8, 8 | 0, 19, 12, 8 | lines, `percentunit`, 0 to 1 | used divided by the maximum (F13); the maximum's name is unverified |
| #34 | Outbox age | timeseries | - | 12, 19, 12, 8 | line, `s`, line at 300 | **new.** Age over time, beside the depth in #16 |
| #18 | Containers and host | row | 0, 36, 24, 1 | 0, 27, 24, 1 | header | unchanged |
| #19 | Memory, share of the limit | timeseries | 0, 37, 8, 8 | 0, 28, 8, 8 | as today, line at 0.9 | unchanged query |
| #20 | Processor use, in processors | timeseries | 8, 37, 8, 8 | 8, 28, 8, 8 | as today, unit in the title | unchanged query |
| #21 | Container starts | table | 16, 37, 8, 8 | 16, 28, 8, 8 | table: container, last start (`dateTimeFromNow`), starts | F10 |
| #35 | Disk left | timeseries | - | 0, 36, 12, 8 | lines, `percentunit`, lines at 0.15 and 0.05 | **new.** How fast a disk fills |
| #36 | Monitoring components | state-timeline | - | 12, 36, 12, 8 | state timeline; 1 `UP`, 0 `DOWN` | **new.** Which part of the monitoring was missing |
| #22 | Logs | row | 0, 45, 24, 1 | 0, 44, 24, 1 | header | unchanged |
| #23 | Log lines | logs | 0, 46, 24, 10 | 0, 45, 24, 10 | logs, 200 lines, newest first | role and level; B adds the page renderer's errors (F8) |

A tile's lowest step is purple in every case, and null and NaN are mapped to `NO DATA`. "Line at" means a threshold
drawn as a line.

### Queries

The state-building PromQL is tested with synthetic series in [dashboard-queries.test.yml](dashboard-queries.test.yml), and
all of it was parsed by the pinned `promtool`. The LogQL was parsed by `logcli` 3.7.11, which also ran the line filters on synthetic
lines; it does not apply label selectors or count there. None has run against a real stack.

Overview, 25 queries (21 today), 13 of them instant queries for the first screen:

```text
# 2 A, instant, {{probe}}
max by (probe) (probe_success and time() - timestamp(probe_success) < 150) or on (probe) (label_replace(vector(-1), "probe", "edge", "", "") or label_replace(vector(-1), "probe", "website", "", "") or label_replace(vector(-1), "probe", "server", "", "") or label_replace(vector(-1), "probe", "keycloak", "", "")) or on (probe) max by (probe) (label_replace(vietstar_public_probe_expected, "probe", "public", "", "")) - 2
# 25 A, instant, collector
time() - max(timestamp(up{job="monitoring"})) or vector(-1)
# 25 B, instant, server
time() - max(timestamp(dotnet_process_memory_working_set_bytes{job="vietstar-server"})) or vector(-1)
# 25 C, instant, worker
time() - max(timestamp(vietstar_outbox_waiting{job="vietstar-worker"})) or vector(-1)
# 25 D, instant, containers
time() - max(timestamp(container_last_seen{job="containers"})) or vector(-1)
# 25 E, instant, host
time() - max(timestamp(node_memory_MemTotal_bytes{job="host"})) or vector(-1)
# 25 F, instant, alert rules
time() - max(timestamp(ALERTS{alertname="Watchdog",alertstate="firing"})) or vector(-1)
# 26 A, instant, failed
(rpc:failures:rate5m or 0 * rpc:requests:rate5m) / (rpc:requests:rate5m > 0) or -1 * (count(dotnet_process_memory_working_set_bytes{job="vietstar-server"}) > bool 0)
# 27 A, instant, 95%
histogram_quantile(0.95, sum by (le) (rate(vietstar_rpc_server_duration_seconds_bucket{rpc_method!~".*/UploadProductImage"}[10m]))) >= 0 or -1 * (count(dotnet_process_memory_working_set_bytes{job="vietstar-server"}) > bool 0)
# 6 A, instant, age
max(vietstar_outbox_oldest_age_seconds)
# 4 A, instant, age
0 * (max(vietstar_backup_last_failure_timestamp_seconds) > (max(vietstar_backup_last_success_timestamp_seconds) or 0 * max(vietstar_backup_last_failure_timestamp_seconds))) - 2 or time() - max(vietstar_backup_last_success_timestamp_seconds) or 2 * max(vietstar_backup_expected) - 3
# 5 A, instant, public
min(probe_ssl_earliest_cert_expiry) - time() or max(vietstar_public_probe_expected) - 2
# 7 A, instant, {{mountpoint}}
bottomk(1, min by (mountpoint) (node_filesystem_avail_bytes / node_filesystem_size_bytes))
# 9 A, range, {{rpc_grpc_status_code}}
sum by (rpc_grpc_status_code) (rate(vietstar_rpc_server_duration_seconds_count[$__rate_interval]))
# 10 A, range, 50th percentile
histogram_quantile(0.5, sum by (le) (rate(vietstar_rpc_server_duration_seconds_bucket{rpc_method!~".*/UploadProductImage"}[$__rate_interval])))
# 10 B, range, 95th percentile
histogram_quantile(0.95, sum by (le) (rate(vietstar_rpc_server_duration_seconds_bucket{rpc_method!~".*/UploadProductImage"}[$__rate_interval])))
# 10 C, range, 99th percentile
histogram_quantile(0.99, sum by (le) (rate(vietstar_rpc_server_duration_seconds_bucket{rpc_method!~".*/UploadProductImage"}[$__rate_interval])))
# 11 A, range, {{rpc_method}} {{rpc_grpc_status_code}}
sum by (rpc_method, rpc_grpc_status_code) (rate(vietstar_rpc_server_duration_seconds_count{rpc_grpc_status_code=~"Internal|Unknown|Unavailable|DataLoss|DeadlineExceeded|NONE"}[$__rate_interval]))
# 16 A, range, waiting
outbox:waiting:max
# 16 B, range, dead
max(vietstar_outbox_dead)
# 17 A, loki, errors
sum(count_over_time({role="server", level="error"} |= "browser error" [$__auto]))
# 28 A, range, processor
1 - avg(rate(node_cpu_seconds_total{job="host",mode="idle"}[$__rate_interval]))
# 28 B, range, memory
1 - node_memory_MemAvailable_bytes{job="host"} / node_memory_MemTotal_bytes{job="host"}
# 29 A, range, {{probe}}
max by (probe) (probe_success and time() - timestamp(probe_success) < 150) or on (probe) (label_replace(vector(-1), "probe", "edge", "", "") or label_replace(vector(-1), "probe", "website", "", "") or label_replace(vector(-1), "probe", "server", "", "") or label_replace(vector(-1), "probe", "keycloak", "", "")) or on (probe) max by (probe) (label_replace(vietstar_public_probe_expected, "probe", "public", "", "")) - 2
# 24 A, loki, {{role}} {{level}}
sum by (role, level) (count_over_time({role=~"server|worker|web|keycloak|caddy", level=~"warn|error"}[$__auto]))
```

Diagnostics, 15 queries:

```text
# 12 A, instant, p95
topk(10, histogram_quantile(0.95, sum by (le, rpc_method) (rate(vietstar_rpc_server_duration_seconds_bucket{rpc_method=~"$method"}[$__range]))) >= 0)
# 12 B, instant, calls
sum by (rpc_method) (increase(vietstar_rpc_server_duration_seconds_count{rpc_method=~"$method"}[$__range]))
# 13 A, range, {{http_response_status_code}}
sum by (http_response_status_code) (rate(http_server_request_duration_seconds_count{http_route!~"/api/(healthz|readyz)"}[$__rate_interval]))
# 31 A, range, {{le}}
sum by (le) (increase(vietstar_rpc_server_duration_seconds_bucket{rpc_method=~"$method"}[$__rate_interval]))
# 32 A, loki instant, {{method}} {{status}}
sum by (method, status) (count_over_time({role="server", level="info"} |= "RpcTelemetryMiddleware[" |~ " (Internal|Unknown|Unavailable|DataLoss|DeadlineExceeded|NONE) in " | regexp "rpc (?P<method>[^ ]+) (?P<status>[A-Za-z]+) in " [$__range]))
# 15 A, range, {{job}} {{instance}}
sum by (job, instance) (db_client_connection_count{db_client_connection_state="used"}) / sum by (job, instance) (db_client_connection_max)
# 34 A, range, age
max(vietstar_outbox_oldest_age_seconds)
# 19 A, range, {{name}}
container_memory_rss / (container_spec_memory_limit_bytes > 0)
# 20 A, range, {{name}}
sum by (name) (rate(container_cpu_usage_seconds_total[$__rate_interval]))
# 21 A, instant, last start
max by (name) (container_start_time_seconds) * 1000
# 21 B, instant, starts
sum by (name) (changes(container_start_time_seconds[$__range]))
# 35 A, range, {{mountpoint}}
min by (mountpoint) (node_filesystem_avail_bytes / node_filesystem_size_bytes)
# 36 A, range, {{component}}
up{job="monitoring"}
# 23 A, logs
{role=~"$role", level=~"$level"}
# 23 B, logs
{role=~"$role", role="web"} |= "ERROR "
```

- #26 and #27: -1 needs a server that reports. Without one the result is empty, so the tile says `NO DATA`.
- #26 uses `0 * requests` for "no failures", which is true only where requests are measured.
- #17 and #32 count log lines. #32 reads all request lines of the server in the range, so its cost grows with traffic and
  range: measure it at 1 and 24 hours before keeping it.
- #12 A shows at most ten methods; B returns all, and the join keeps those in A.

**Expected cost, unverified.** The overview sends 25 queries a minute instead of 42, if every panel is in view. #12 A,
the costliest metric query, leaves the page that refreshes by itself. The [measurement plan](dashboard-audit.md#measurement-plan) checks this.

### Links

| Panel | Link |
|---|---|
| #2, #3 to #7, #9 to #11, #16, #17, #24 to #28 | runbook section of their alert |
| #26, #11 | Diagnostics, #32 |
| #27, #10 | Diagnostics, #12 and #31 |
| #6, #16 | Diagnostics, row #33; #23 with `role=worker` |
| #25, #29 | Diagnostics, #36; #23 with the role |
| #28, #7 | Diagnostics, row #18 |
| #24, #17 | Diagnostics, #23 with `level=warn` or `role=server` |
| #12, #32 | the method: `var-method`, and Explore (Tempo) for its span name |
| #23 | the trace, as today |

Bookmarks to `/d/vietstar-overview` and the home page keep working. A saved link to a single moved panel (#12, #13, #15,
#19, #20, #21, #23 on the overview) would not; the repository has none, and the owner knows whether there are others
([decision 2](#owner-decisions)).

## Five scenarios

What the mock-up is meant to tell within five seconds, and the next click. **Expected, not observed.**

| Scenario | Notice first | It also shows | Next click |
|---|---|---|---|
| **Healthy, idle** | #2 all `UP`; #3 empty; #25 green, "alert rules" included | #26, #27 `NO TRAFFIC`, neutral. This is why the empty list can be believed | none |
| **An endpoint fails** (Keycloak) | #2 `keycloak DOWN`, red, at the next probe | #3 EndpointDown pending, firing after 2 minutes; the other tiles stay `UP`, so the site works and sign-in does not | #3, the runbook; then #29 for the time, #23 with `role=keycloak` |
| **Calls get slow** | #27 yellow, over 1 s | #2 `UP`, #26 green: slow, not broken. HighLatency follows after 10 minutes | #27, Diagnostics: #12 names the method, #31 shows whether all calls are slow; then a trace |
| **The outbox grows** | #3 OutboxBacklogGrowing, yellow; #6 only once the oldest event is old | #16 rises, dead stays 0. The first screen has no depth, so this is the slowest to notice | #16; Diagnostics #34; #23 with `role=worker` |
| **Telemetry is missing** (server) | #25 `server NO DATA`, purple, after at most 5 minutes; yellow after 2.5 | #26, #27 `NO DATA`, purple, not green; #2 `server UP`: the site works and is not measured | #25, TelemetryMissing in the runbook |
| **The collector is gone** | #25 all purple but "alert rules"; #2 all `NOT CHECKED` | CollectorDown after 5 minutes. Unobservable, not down | #25, CollectorDown in the runbook |

If Prometheus itself is gone, Grafana shows errors on every panel and #3 may still look empty (F3); only the outside
heartbeat reports that by message.

## Five-second test

**Not conducted.** To be done with pictures before anything is built, and again with the finished dashboard.

1. **Material.** Eight pictures of the first screen at 1366×768: the six scenarios above on the new layout, and "healthy" and
   "telemetry missing" on today's. Draw them in Grafana on a candidate or as mock-ups, with invented values. No DEMO data.
2. **People.** The owner, and two or three others who have not seen the design. This finds coarse mistakes; it is not a
   statistic.
3. **Procedure.** One sentence of context: "This page watches the shop's system." Show a picture for five seconds, then hide it.
   Order at random, today's and the new version of one scenario never in a row.
4. **Questions**, answered without the picture: Is it healthy, impaired, or can one not tell? What needs attention? What would
   you click?
5. **Record** for each: person, picture, the three answers, right or wrong, remarks.
6. **Passed**, as proposed here and to be approved: nobody calls a failure or missing telemetry "healthy", and at most one wrong
   answer to question 1 in all. Any "healthy" for missing telemetry means the layout changes and the test is repeated.

| Person | Picture | Healthy? | Attention? | Click? | Right |
|---|---|---|---|---|---|

## Roadmap

Each phase is a pull request of its own, in a follow-up issue. None changes the DEMO application. The owner applies each with
`task monitoring:up`, which replaces Grafana's container only; its metrics, logs and traces stay.

| Phase | Priority | Content | Depends on | Checked by |
|---|---|---|---|---|
| 0 | P1 | PR #113: #9 not stacked | its review | its own checks |
| 1 | P1 | States on today's layout: #2, #4, #5, #6, #11, #12 (lowest step), new #25; web errors in #23 | decision 4 | synthetic tests; on a candidate stop the worker, Alloy and Prometheus and look |
| 2 | - | Baseline: Panel Inspector numbers and screenshots of the states | a candidate stack, free memory | the filled table in the audit |
| 3 | P1, P2 | Overview in the new layout: #26, #27, #28, #29, #17, #24, links to the runbook. The panels that move stay until phase 4 | decisions 1, 3; the test with pictures | `monitoring-live`, five-second test, light, dark, narrow |
| 4 | P2 | `diagnostics.json` with variables and links; then the moved panels leave the overview | decision 2; phase 3 | every link clicked, log to trace and back; Inspector numbers against phase 2 |
| 5 | P3 | Units, colors, legends, descriptions that are left | - | the [review checklist](dashboard-design-system.md#review-checklist) |

**What the phases must change besides the dashboard**

- `infra/scripts/monitoring.ps1` mounts `overview.json` by name: a second file is not mounted until it is added there (phase 4).
- `scripts/ci/monitoring-live.ts` reads only `overview.json`, only top-level panels, and replaces only `$__rate_interval`,
  `$__range` and `$__auto`. It must learn the second file and the variables, and its list of quiet panels goes by title
  (phases 1, 3, 4). Do not collapse rows: panels nested in them would no longer be checked.
- `docs/infrastructure/monitoring.md` quotes the panels "Endpoints", "Certificate", "Outbox events", "Failed RPCs", "Slowest RPCs"
  and "Backup age", which keep their names, and says that there is one dashboard, which phase 4 ends.

**Rollback.** Revert the pull request and run `task monitoring:up`: the files are the only state. No metric, rule or log
changes, so nothing is lost, and alerting never depends on a dashboard. UIDs and panel IDs stay, so links work after a
rollback too, except those to `vietstar-diagnostics`.

### Owner decisions

| | Decision | Proposal |
|---|---|---|
| 1 | Two dashboards, as above? | yes |
| 2 | Do saved links to single panels exist, and may seven panels leave the overview? | yes, after phase 4 has run for two weeks |
| 3 | Who takes the five-second test, and is its measure right? | the owner and two or three others |
| 4 | Thresholds without a source: backup yellow at 26 h, certificate red at 3 days, outbox yellow at 60 s, method yellow at 0.5 s | remove them, or approve each as an objective with its reason |
| 5 | A service level objective for failures or latency? | not now; until then the alerts' limits stand |
| 6 | Alerts, in an issue of their own: the first failures of a new series are not counted (F6), `NONE` is no failure (F9), health checks enlarge the denominator of HighHttpErrorRate (F17) | open the issue; the dashboard does not depend on it |
| 7 | A log level for the web container's lines in Alloy (F8) | yes, in the same follow-up; the second query in #23 then goes |
| 8 | Traces for 3 days, logs for 14 (F19) | leave it; say it in the panel |
| 9 | When a candidate stack may run for the measurements | before phase 3 |

Decisions 6 and 7 change rules or the collector and are outside this proposal. Without them, every panel still works.
