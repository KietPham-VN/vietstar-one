# Observability: dashboards

How the Grafana dashboard does today, the rules for dashboards, and a proposal to change it (issue 120, 2026-12-25). It is
**documentation only**: no dashboard, query, alert or setting was changed. What the monitoring stack is and what to do about
an alert is in [monitoring](../infrastructure/monitoring.md).

**Before you add or change a panel**, read the design system and complete its review checklist.

| Part | Where |
|---|---|
| Audit: evidence, findings, inventory, queries, coverage | [dashboard-audit.md](dashboard-audit.md) |
| Design system: structure, states, layout, text, thresholds, queries, variables, links | [dashboard-design-system.md](dashboard-design-system.md) |
| Decision matrix | [Choosing a chart](dashboard-design-system.md#choosing-a-chart) |
| Review checklist | [Review checklist](dashboard-design-system.md#review-checklist) |
| Proposed inventory of dashboards | [Dashboards](dashboard-redesign.md#dashboards) |
| Layouts before and after | [Wireframes](dashboard-redesign.md#wireframes) |
| Panel plan and queries | [Panels](dashboard-redesign.md#panels) |
| Scenarios and the five-second test | [Five scenarios](dashboard-redesign.md#five-scenarios) |
| Roadmap and owner decisions | [Roadmap](dashboard-redesign.md#roadmap) |
| Synthetic tests of current and proposed queries | [dashboard-queries.test.yml](dashboard-queries.test.yml) |

## In short

- The first screen holds the right subjects and its rate and percentile math is sound. Its weakness is **the unknown**: missing
  telemetry can be green (#6, #12) or read "none" (#11), a check that is not made vanishes (#2), and an unreachable
  Prometheus can look like "no alerts" (#3).
- Two misreadings were seen in use: `Unimplemented` calls that never happened, drawn by stacking (corrected by
  [pull request 113](https://github.com/KietPham-VN/vietstar-one/pull/113)), and seven harmless Caddy start-up warnings taken for
  a fault.
- Single failures do not show: `rate` cannot see the first event of a new series.
- Proposed: the overview keeps its address and gains telemetry age, failed calls and latency on the first screen; a second
  dashboard takes the diagnostics.

**Not done, because it needs a running candidate stack or people:** Panel Inspector measurements, a look at the states on a
screen, and the five-second test. The [measurement plan](dashboard-audit.md#measurement-plan) and the
[test plan](dashboard-redesign.md#five-second-test) are ready; every cost is marked unverified.

## Run the query tests

They use synthetic series and no network. CI does not run them. From the repository's root, with the Prometheus image of
`infra/config/images.json` (in Git Bash, set `MSYS_NO_PATHCONV=1` first and use `$(pwd -W)`):

```sh
docker run --rm --network none -v "$(pwd)/docs/observability:/tests:ro" -w /tests --entrypoint promtool \
  "$(bun -e "console.log(require('./infra/config/images.json').prometheus)")" test rules dashboard-queries.test.yml
```

## Sources

Grafana: [best practices](https://grafana.com/docs/grafana/latest/visualizations/dashboards/build-dashboards/best-practices/),
[design reference](https://grafana.com/docs/learning-hub/build-a-dashboard/03-how-a-dashboard-is-built-and-shared/06-dashboard-reference/),
[visualizations](https://grafana.com/docs/grafana/latest/visualizations/panels-visualizations/visualizations/),
[Panel Inspector](https://grafana.com/docs/grafana/latest/visualizations/panels-visualizations/panel-inspector/),
[dashboard links](https://grafana.com/docs/grafana/latest/visualizations/dashboards/build-dashboards/manage-dashboard-links/).
Others: [Google SRE](https://sre.google/sre-book/monitoring-distributed-systems/),
[Prometheus histograms](https://prometheus.io/docs/practices/histograms/) and
[functions](https://prometheus.io/docs/prometheus/latest/querying/functions/),
[Loki queries](https://grafana.com/docs/loki/latest/query/bp-query/). Behavior of the pinned Grafana was read in its source
at tag `v13.4.1`.

One page that issue 120 lists, "Which visualization fits best?" in Grafana's learning hub, answered 404 on 2026-12-25. The
design reference above has the same choices in short, and the matrix rests on that.
