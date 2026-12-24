# ADR 0016 — Self-hosted monitoring stack beside the DEMO

**Status** Proposed, 2026-12-24 (issue 55). The owner chose the self-hosted stack, the Telegram and email channels and
the outside checks on 2026-12-24.

## Context

Nobody learned that the DEMO was down, slow, out of disk or without a recent backup unless they looked. The logs were
in each container only, and the applications published metrics that nothing read. Credentials and visitors' data must
not leave the machine, and the DEMO must not depend on what watches it.

## Decision

1. **A stack of its own.** `infra/terraform/environments/monitoring` has its own prefix, network, volumes and state. It
   can be created, stopped and removed without a change to the DEMO, and the other way round.
2. **Parts.** Alloy collects; Prometheus, Loki and Tempo store metrics, logs and traces; Alertmanager notifies; Grafana
   shows one dashboard. Images are pinned by digest, run as non-root with a read-only root, and are scanned in CI.
3. **OpenTelemetry in the server and the worker**, for metrics and traces only, and only when
   `OTEL_EXPORTER_OTLP_ENDPOINT` is set. ASP.NET Core, HttpClient, the runtime and Npgsql publish their own, so there
   are no instrumentation packages. Logs stay on standard output, where they also survive the collector's absence.
4. **No personal data, at the source.** The applications drop query strings, addresses and user agents from spans, log
   exceptions without their messages, and Caddy logs addresses without the query string. Alloy redacts what is left,
   by shape. PostgreSQL's and Garage's logs are not collected, because a PostgreSQL error quotes the values of the row
   it refused.
5. **The Docker socket** is reachable by one container, a proxy that allows a fixed list of read requests. It refuses
   `/containers/<id>/archive`, which would read any container's `/run/secrets`.
6. **Browser errors** go to `POST /api/client-errors`: anonymous, because the public site fails for visitors too, and
   therefore limited by origin, size and rate. A report has no field for text: a class, a code, a route pattern and
   positions in the build. It costs some comfort in debugging; cleaning free text was tried first and cannot
   recognize a customer's name.
7. **Two checks from outside**, since a stack on the same machine is silent when the machine is: a heartbeat to an
   outside service that alerts when it stops, and a scheduled GitHub workflow that asks the public address and keeps one
   issue per incident, whose state is a hidden line in that issue.
8. **Mounted files in generations.** A change of configuration or credential is written to a new directory, named by a
   keyed hash, and replaces the container. Planning therefore cannot change a running service, and a refused
   configuration leaves the old one in place.

## Alternatives

- **Grafana Cloud or Sentry**: less to run, but logs and traces leave the machine and an account is needed. The
  collector can send there later without a change to the applications.
- **The monitoring inside the DEMO's Terraform root**: every change to an alert would be a change to the DEMO.
- **cAdvisor's Docker support**: it cannot read Docker's containerd image store. It measures control groups instead,
  and Alloy adds the names from Docker's list (`prometheus.enrich`, a public-preview component; the image is pinned).

## Consequences

- About 0.6 GB more memory in Docker's virtual machine (measured, limits 2.3 GB). With little memory left, start it
  only after stopping the candidate stacks; see [what it costs](../infrastructure/monitoring.md#what-it-costs).
- Metrics are kept 30 days, logs 14 and traces 3. They are not backed up: they explain the recent past only.
- The DEMO sends no metrics until the owner sets `otlp_endpoint` and deploys. Probes, logs, container and host
  metrics and the backup alerts work without that.
