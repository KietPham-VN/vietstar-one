# Dashboard design system

Rules for every Grafana dashboard in this repository. They say how a dashboard is laid out, which chart answers which
question, and what a panel must show when it does not know. They hold for new and changed panels; the existing dashboard
follows with the [redesign](dashboard-redesign.md). Panel numbers (#12) are those of the [audit](dashboard-audit.md);
#25 and up are proposed.

Grafana's own components, themes and type are used as they are. The web application's components, tokens and `DESIGN.md`
do not apply here.

## Five principles

1. **Five seconds.** The first screen says healthy, degraded or unobservable, and where to look. Everything else is below or
   one click away.
2. **Unknown is a state of its own.** It is never green, never 0 and never empty without a word.
3. **A panel answers a question somebody asks**, and names the next step. Without both it is not added.
4. **Symptoms before causes**: what users feel, then what explains it
   ([Google SRE](https://sre.google/sre-book/monitoring-distributed-systems/)).
5. **Every number has a source**: an alert rule, an approved objective, a real limit or a recorded baseline.

## Structure

| Level | Answers | Where | Refresh |
|---|---|---|---|
| Overview | Is it healthy? What needs attention? | first screen of `vietstar-overview` | 1 min |
| Trends | Since when, and is it getting worse? | below it, same dashboard | 1 min |
| Diagnostics | Which method, container, disk? | `vietstar-diagnostics`, with variables | off |
| Details | What happened to this one request? | log panel, then Explore (Loki, Tempo) | off |

**A new dashboard** needs a question that neither dashboard can hold, a reader and an owner. A dashboard for one method,
container or release is a variable, not a copy. Trials are named `TEST: ...`, live in a candidate's Grafana, and are
deleted. The repository's files are the only source; nothing is edited in the UI.

**Which method for which part:** RED (rate, errors, duration) for the server's calls; USE (utilization, saturation,
errors) for pools, containers, host and disks; the four golden signals (latency, traffic, errors, saturation) for the
first screen. What is covered is in the [audit](dashboard-audit.md#coverage-by-method). A missing signal is written down
as a gap; it is not replaced by one that happens to exist.

## Choosing a chart

| Question | Data | Start with | Avoid it when | Example here | Unit | Next action |
|---|---|---|---|---|---|---|
| Is it healthy now? | one value or state per thing | Stat, with the state in words | the past matters: add a time series | #2 Endpoints | none | runbook section of the alert |
| What needs attention? | firing and pending alerts | Alert list | nothing beside it proves the rules run (#25) | #3 Alerts | - | runbook section |
| Can I trust this page? | age of each source's newest sample | Stat per source | - | #25 (proposed) | `s` | [TelemetryMissing](../infrastructure/monitoring.md#telemetrymissing) |
| When did it change? A number | samples over time | Time series, lines | values are states or single events | #10 RPC latency | `s` | same time in Diagnostics |
| When did it change? A state | few states over time | State timeline | there are more than about 10 rows, or the value is continuous | #29 (proposed) | none | logs of that time |
| Which RPC needs attention? | one row per method, over a window | Table sorted by the worst, **with the number of calls** | you want to see a trend | #12 Slowest RPCs | `s`, calls | a trace of that method |
| How do parts make a total? | counts that add up, few parts | Stacked bars | the parts are rates of states that can be 0 (F4) | #24 Warnings and errors | lines | the log lines |
| Is the latency distribution shifting? | histogram buckets | Heatmap | there are few calls: single cells mislead; or the buckets differ between series | #31 (proposed) | `s` | #12, then a trace |
| How close are we to capacity now? | value and a real limit | Stat, or bar gauge for several | the limit is unknown: show the amount and say so | #7 Disk left | `percentunit` | what frees the resource |
| When will it be full? | the same, over time | Time series from 0 to 1 with the alert's line | as above | #19 Memory | `percentunit` | #20, #21 |
| How often did a rare thing happen? | single events | Bars or a table, counted from the **log** | the log has no line per event | #17 Browser errors | errors | the lines |
| What happened to one request? | lines and spans | Logs with a line limit, then the trace | as an overview: count first | #23 Log lines | - | trace, by the link in the line |

Not used: pie charts (compare lengths instead), gauges (a stat takes less room and says the same), two different axes in one
graph (draw two graphs), 3D, gradients and pictures. Grafana's own advice allows two axes for different units; here the
reader has five seconds, so it does not. An exception needs a reason in the pull request.

**Never convert "no signal" to a number that means something.** `or vector(0)` is allowed only in the form
`failures or 0 * requests`: 0 failures is true once requests are measured. It is never allowed for a source that may be
silent.

## States

Each stat tile handles all of these. Words carry the meaning; color repeats it.

| State | Words | Color | How |
|---|---|---|---|
| good | the value, or `UP` | green | threshold step |
| warning | the value | yellow | step of a `warning` alert |
| critical | the value, or `DOWN` | red | step of a `critical` alert |
| no traffic | `NO TRAFFIC` | neutral (`text`) | the query answers -1 when the server reports and nobody calls |
| switched off | `OFF`, `NOT EXPECTED` | neutral | a metric says that it is not expected (`vietstar_public_probe_expected`, `vietstar_backup_expected`) |
| not checked, no data | `NOT CHECKED`, `NO DATA` | purple | a negative value from the query, and a mapping of *null and NaN* |
| stale | the age, over 2.5 intervals | yellow | #25, `time() - timestamp(...)`; a state older than that counts as not checked |
| loading | Grafana's bar | - | keep the last value; no spinner of our own |
| query failed | Grafana's warning triangle | - | never hidden by `noValue`; the panel may still show the old value (unverified) |

- **The lowest threshold step of a stat is purple, never green**, because an empty result takes its color
  ([F1](dashboard-audit.md#p1)). Green starts at the first value that is really good.
- A graph's `noValue` admits both reasons: "No failures measured, or no telemetry: see Telemetry".
- A gap in a line stays a gap. Do not connect null values, and do not fill them with 0.
- Negative values that stand for a state are used in tiles only, never in a graph, a mean or an alert.

## Layout

- 24 columns. Widths: stat 4 or 6, time series 8 or 12, heatmap and table 12 or 24, logs 24. Every line of panels is 24
  wide and one height. A tile that shows one state for each of several things (#2, #25) may be 12; a table of two or
  three short columns may be 8. Note any other exception beside the layout.
- Heights: row header 1, single stat 3, stat with several values 4, graph 8, timeline 6, table 9, logs 10. A unit is
  30 pixels, and 8 lie between panels, so a panel of height h is 38h - 8 pixels high.
- The first screen has 12 units at 1366×768 ([how that is counted](dashboard-redesign.md#the-first-screen)). Critical state,
  active alerts and telemetry age fit in it.
- Reading order: left to right is general to specific; the same thing is in the same place on both dashboards.
- Under 768 pixels Grafana puts the panels in one column, ordered by y, then x, with their heights unchanged. So the most
  important panel is top left, and no text may need the full width.

## Text and numbers

- **Dashboard**: `Vietstar One overview`, `Vietstar One diagnostics`, the tag `vietstar`, and a description with purpose, owner
  and a link here. **Row**: a topic. **Panel**: what is shown and over which window, in sentence case, without a caveat: "Failed
  RPCs, 5 min". Under 40 characters. Caveats go into the description.
- **Description**, on every panel, at most four short sentences: the question, what the value leaves out, what no data
  means, the alert and its duration.
- **English**, like the alerts and the runbook. No personal data in a title, variable or example.
- **Type**: Grafana's own sizes. No HTML or font settings; a text panel only for navigation.

| Quantity | Unit | Decimals | Axis |
|---|---|---|---|
| time, age | `s` | automatic | from 0 |
| share | `percentunit`, a fraction | 0; 1 when the interesting part is under 10 % | 0 to 1 for a capacity |
| calls | `reqps` | 2 | from 0 |
| things | `short`, the thing in the title | 0; 1 for `increase`, which estimates | from 0 |
| processors | `short`, "in processors" in the title | 2 | from 0 |
| memory | `bytes` (1024) | 1 | from 0 |

Axes start at 0. A logarithmic scale is for a distribution over several powers of ten and is named in the title.

- **Legend**: a list below for up to about 6 series, a table with the last value and the maximum for more. The label is what the
  runbook calls it: `{{name}}`, `{{role}}`, "50th", "95th", "99th percentile".
- **Tooltip**: all series, largest first. Dashboards share the crosshair.
- **Color**: green, yellow, red and purple mean a state and nothing else. Statuses and levels have fixed colors by
  override (`OK` blue, `warn` yellow, `error` red); other series take `palette-classic-by-name`, so a name keeps its color.
  Containers can exceed the palette: the legend and tooltip identify them, not the color.
- **Light and dark**: use Grafana's named colors, never hexadecimal values, and look at both themes. A colored background
  only on tiles with a state.

## Thresholds

A threshold is copied from its source and names it in the panel's description. These are the ones there are:

| Value | Color | Source | The alert also needs |
|---|---|---|---|
| failed RPCs over 5 % | red | HighErrorRate | over 1 failure a minute, for 5 min |
| 95 % of RPCs slower than 1 s, uploads left out | yellow | HighLatency | over 1 call a minute, for 10 min |
| outbox age over 300 s | red | OutboxStuck | for 5 min |
| 20 events waiting | line in #16 | OutboxBacklogGrowing | growth against 15 min before, for 10 min |
| any dead event | line at 0 in #16 | OutboxDeadLetters | for 5 min |
| certificate under 14 days | yellow | CertificateExpiring | for 1 h |
| last good backup over 48 h | red | BackupMissing | for 10 min |
| disk under 15 %, 5 % | yellow, red | DiskAlmostFull, DiskFull | for 10 min, 2 min |
| container memory over 90 % of its limit | line in #19 | ContainerMemoryHigh | for 10 min |
| host memory used over 90 % | line in #28 | HostMemoryLow (under 10 % available) | for 10 min |
| sample older than 150 s | yellow | 2.5 × the longest interval, 60 s; arithmetic, not an alert | ProbeMissing 5 min, TelemetryMissing 15 min |

- **A tile shows this moment; an alert needs the condition to last.** So a tile may be red while no alert fires. The
  description says after how long the alert follows. A tile must not be green while its alert fires.
- Red is for `critical`, yellow for `warning`. A log warning is not an incident and is never red.
- There is no approved service level objective. Until the owner approves one, no panel shows an objective or an error budget.
- Changing a threshold in `alerts.yml` means changing the panel, and the other way round, in one pull request.

## Queries

**Rates and counts**

- `rate` first, then `sum`; otherwise a restart looks like a negative jump
  ([Prometheus](https://prometheus.io/docs/prometheus/latest/querying/functions/)). In graphs use `[$__rate_interval]`; in a
  tile the window of its alert, named in the title; in a ranking `[$__range]` with an instant query.
- A rate (per second) and a count (in a window) are different panels. A title says which.
- A share names its denominator. gRPC-Web always answers HTTP 200, so RPC failures come from `rpc_grpc_status_code`.
- `rate` and `increase` do not see the first event of a new series ([F6](dashboard-audit.md#p1)). Count rare events in the log.
- `increase` estimates to the edges of its window, so whole counts come out as fractions. In overlapping windows the bars
  do not add up.

**Percentiles**

- `histogram_quantile(q, sum by (le, ...) (rate(x_bucket[...])))`. Never average or add percentiles
  ([Prometheus](https://prometheus.io/docs/practices/histograms/)).
- The result is no finer than its bucket. Here the bounds are 0.005, 0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 1, 2.5, 5, 10 and
  30 s: "1.8 s" means "between 1 and 2.5". Over 30 s it reads 30.
- Show the number of calls. Under 20 calls p95 is the slowest call's bucket, under 100 p99 is; that is arithmetic
  (1 / (1 - q)). A heatmap needs enough calls to fill its columns.
- No call gives NaN: show "NO TRAFFIC" in a tile and a gap in a graph.

**No data**

- A query over things that must exist lists them and answers for the missing one, as #2 does.
- Prometheus still returns a sample up to 5 minutes old. Compare `timestamp()` when freshness matters.
- Test each query that builds a state with synthetic series, as in
  [dashboard-queries.test.yml](dashboard-queries.test.yml): good, bad, no traffic, no telemetry.

**Size**

| Setting | Rule |
|---|---|
| Refresh | not faster than the slowest source: 1 minute for the overview, off for diagnostics |
| Step | leave it to Grafana; the data source's 60 s is the least, the longest scrape interval |
| Data points | not above the panel's width; do not raise them |
| Top k | 10, always an instant query over the selected range. In a graph `topk` chooses anew at every step |
| Default range | 6 hours for the overview, 1 hour for diagnostics; 30 days of metrics, 14 of logs, 3 of traces exist |
| Recording rule | when a measured panel is too slow or an expression is used by a panel and an alert. Use those that exist: `rpc:requests:rate5m`, `rpc:failures:rate5m`, `outbox:waiting:max`. A new one is a change to `alerts.yml`, with its own review |
| Same data twice | one panel per question; link to it, or reuse its result (`-- Dashboard --` data source) |

**Loki** ([its advice](https://grafana.com/docs/loki/latest/query/bp-query/)): time first, then labels (`role`, then
`level`), then a plain text filter, and a parser last and only on what is left. Never `{role=~".+"}` in a panel, no
parser in an overview. A log panel sets a line limit. Do not add labels for values without a bound (paths, IDs).

## Variables

| Variable | Values | Default | "All" |
|---|---|---|---|
| `method` | `label_values(vietstar_rpc_server_duration_seconds_count, rpc_method)`: 110 methods at most | All | `.*`: Prometheus only |
| `role` | fixed: server, worker, web, keycloak, caddy | All | the five names, joined by a bar; never `.+` |
| `level` | fixed: error, warn, unknown | error | none |

- Only on Diagnostics: the overview has one scope and would hide a problem behind a filter.
- At most three, each bounded. No free text, no data source or environment choice: each stack has its own Grafana.
- In a regular expression matcher (`=~"$method"`), so that several values work.

## Links

| From | To |
|---|---|
| every panel with an alert | its section in [monitoring.md](../infrastructure/monitoring.md), as the Telegram message does |
| every overview panel | the row or panel in Diagnostics that explains it, with the time range |
| a method in a table | Diagnostics with `var-method`, and Explore (Tempo) for that span name |
| a log line | its trace, through `derivedFields` |
| a span | its lines, through `tracesToLogsV2` |

- Links are relative (`/d/vietstar-diagnostics?...`), because Grafana is opened as `localhost` and by its tailnet name.
- They keep the time (`${__url_time_range}`) and, between dashboards with the same variables, their values
  ([data links](https://grafana.com/docs/grafana/latest/panels-visualizations/configure-data-links/),
  [dashboard links](https://grafana.com/docs/grafana/latest/visualizations/dashboards/build-dashboards/manage-dashboard-links/)).
- **Stable:** dashboard UIDs, data source UIDs (`prometheus`, `loki`, `tempo`) and panel IDs. A new panel takes the next
  number never used on either dashboard; a retired number is not used again. A panel that moves keeps its number.
- The runbook quotes panel titles. Whoever renames a panel changes `monitoring.md` in the same pull request.
- Never put a user name, address, token or search text into a link.

## Review checklist

Copy it into the pull request that adds or changes a panel.

- [ ] **Question.** The panel answers one question; reader and next action are named; no other panel answers it.
- [ ] **Chart.** The choice follows the [matrix](#choosing-a-chart), or the reason is given.
- [ ] **Math.** Rate before sum; `le` kept; no averaged percentile; window, denominator and unit are in the title or description.
- [ ] **Low volume.** Checked with no call, one call, and a series that has just begun.
- [ ] **No data.** Missing telemetry, "off", "no traffic" and good are four different pictures; nothing unknown is green or 0.
- [ ] **Thresholds.** Each has a source; the difference to the alert's duration is in the description.
- [ ] **Proof.** State-building queries have a synthetic test; no metric is used that the applications do not send.
- [ ] **Cost.** Panel Inspector numbers for a short and a long range on a candidate, or "unverified" in the pull request.
- [ ] **Logs.** Labels before text before parsers; a line limit; no personal data.
- [ ] **Look.** Lines of 24 columns and one height; states in words; light, dark and a narrow window looked at.
- [ ] **Links.** UIDs, panel IDs, log to trace and trace to log still work; the runbook's panel titles are right.
- [ ] **Files.** `monitoring.ps1` mounts a new dashboard, `monitoring-live.ts` checks it, `task test:monitoring` passes.
