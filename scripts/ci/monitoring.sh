#!/usr/bin/env bash
# Checks the monitoring configuration with the pinned images' own tools (task
# test:monitoring): the alert rules against their unit tests, and that every
# service accepts its configuration; then what an alert's messages say and that
# they arrive, at stand-ins without internet, and what the collector removes
# from a log line. Needs no credential.
set -euo pipefail
# The engine as scripts/ci/live.ts selects it: the named one, else Docker where its CLI is, else rootless Podman.
# A case pattern, not a lower-casing expansion: /bin/bash on macOS is 3.2.
case "${VIETSTAR_CONTAINER_RUNTIME:-auto}" in
  [pP][oO][dD][mM][aA][nN]) engine=podman ;;
  [dD][oO][cC][kK][eE][rR]) engine=docker ;;
  *) if command -v docker > /dev/null 2>&1; then engine=docker; else engine=podman; fi ;;
esac
if ! command -v "$engine" > /dev/null 2>&1; then
  echo "task test:monitoring needs a container runtime, and $engine is not on PATH: Docker, or rootless Podman on Linux. See vietstar-docs:container-runtime#tasks-and-container-runtimes." >&2
  exit 1
fi
export VIETSTAR_CONTAINER_RUNTIME="$engine"
# The local Podman, as live.ts asks it: CONTAINER_HOST would turn the command into a client of another one.
if [[ "$engine" == podman ]]; then engine_command=(podman --remote=false); else engine_command=("$engine"); fi
cd "$(dirname "$0")/../.."
export MSYS_NO_PATHCONV=1 # Git Bash would rewrite the containers' paths.
config="$(pwd -W 2>/dev/null || pwd)/infra/config/monitoring"
image() { bun -e "import('./scripts/ci/live.ts').then(({ images }) => console.log(images['$1']))"; }
run() { "${engine_command[@]}" run --rm --network none -v "$config:/config:ro" "$@"; }

run -v "$config/prometheus:/etc/monitoring:ro" --entrypoint promtool "$(image prometheus)" check config /etc/monitoring/prometheus.yml
run --entrypoint promtool -w /config/prometheus "$(image prometheus)" test rules alerts.test.yml
run -e WATCHED=vietstar-check -e MONITORING=vietstar-check-monitoring -e PUBLIC_URL=https://check.example.test \
  -e PUBLIC_TLS_INSECURE=false "$(image alloy)" validate --stability.level=public-preview /config/alloy
run "$(image loki)" -config.file=/config/loki/loki.yml -verify-config
run "$(image tempo)" -config.file=/config/tempo/tempo.yml -config.verify=true

# The configuration monitoring.ps1 generates, with every channel on. amtool
# opens the files it names, so synthetic ones stand in for the credentials.
pwsh -NoProfile -Command "[Console]::OutputEncoding = [Text.UTF8Encoding]::new(\$false); . ./infra/scripts/lib/alertmanager.ps1
  \$smtp = [UriBuilder]::new('smtp', 'mail.example.test', 587); \$smtp.UserName = 'alerts'; \$smtp.Password = 'x'
  New-AlertmanagerConfig @{ telegramChatId = '-1'; emailTo = 'owner@example.test'
    telegramToken = '1:synthetic'; smtpUrl = \$smtp.Uri.AbsoluteUri; heartbeatUrl = 'https://heartbeat.example.test/x' } CHECK" |
  "${engine_command[@]}" run --rm -i --network none -v "$config/alertmanager:/etc/monitoring:ro" --entrypoint /bin/sh "$(image alertmanager)" -c 'cat >/tmp/alertmanager.json && amtool check-config /tmp/alertmanager.json'
bun scripts/ci/alert-messages.ts
bun scripts/ci/alert-delivery.ts
bun scripts/ci/log-redaction.ts

# Every alert has a unit test, and its section in the runbook, whose anchor the messages name.
while read -r alert; do
  grep -q "alertname: ${alert}\( *$\|,\)" infra/config/monitoring/prometheus/alerts.test.yml || { echo "alerts.test.yml does not test $alert." >&2; exit 1; }
done < <(sed -n 's/^ *- alert: //p' infra/config/monitoring/prometheus/alerts.yml)
# Every alert is on the list of the alerts whose runbook section exists, and nothing else is.
bun scripts/ci/docs-contract.ts --only list
# The runbook is in the private documentation (vietstar-docs:monitoring), whose CI
# checks its sections against this repository with scripts/ci/docs-contract.ts. Here the same check runs
# when VIETSTAR_DOCS_ROOT names a checkout of it; without one, the output says what was not checked.
if [[ -n "${VIETSTAR_DOCS_ROOT:-}" ]]; then
  bun scripts/ci/docs-contract.ts --docs "$VIETSTAR_DOCS_ROOT" --only alerts
  echo 'monitoring configuration: valid'
else
  echo 'SKIPPED, not a pass: the runbook section of each alert. Checked here: every alert is listed as documented (runbook-sections.txt). The runbook is private documentation: its own CI checks that the listed sections exist, or set VIETSTAR_DOCS_ROOT to a checkout of it.'
  if [[ -n "${GITHUB_ACTIONS:-}" ]]; then echo '::warning title=Runbook sections skipped, not passed::This job did not read the runbook: the section of each alert is checked by the CI of the private documentation repository.'; fi
  echo 'monitoring configuration: valid for what was checked here (alert unit tests, service configurations, messages, delivery, log redaction).'
fi
