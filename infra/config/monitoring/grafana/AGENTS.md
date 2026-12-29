# Grafana dashboards

Before you add or change a dashboard, panel or query here, read `docs/observability/dashboard-design-system.md` (private
documentation, see the root `AGENTS.md`; without access, a maintainer reviews the change against it). In the pull request:

- say which question each panel answers and why its chart fits (the matrix "Choosing a chart");
- show that the query is right: rate before sum, `le` kept, window, denominator and unit named;
- show what the panel does without data: missing telemetry, "off" and "no traffic" are never green, 0 or "none";
- keep dashboard and data source UIDs, panel IDs, the links between logs and traces, and the panel titles that
  `docs/infrastructure/monitoring.md` quotes;
- complete the "Review checklist" of the design system.

`infra/scripts/monitoring.ps1` mounts the files here by name, and `scripts/ci/monitoring-live.ts` checks `overview.json`: a new
dashboard needs both. Never edit a dashboard in the running Grafana.
