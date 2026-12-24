#!/usr/bin/env bash
# Checks the monitoring configuration with the pinned images' own tools (task
# test:monitoring): the alert rules against their unit tests, and that every
# service accepts its configuration. Starts no stack and needs no credential.
set -euo pipefail
cd "$(dirname "$0")/../.."
export MSYS_NO_PATHCONV=1 # Git Bash would rewrite the containers' paths.
config="$(pwd -W 2>/dev/null || pwd)/infra/config/monitoring"
image() { bun -e "console.log(require('./infra/config/images.json')['$1'])"; }
run() { docker run --rm --network none -v "$config:/config:ro" "$@"; }

run -v "$config/prometheus:/etc/monitoring:ro" --entrypoint promtool "$(image prometheus)" check config /etc/monitoring/prometheus.yml
run --entrypoint promtool -w /config/prometheus "$(image prometheus)" test rules alerts.test.yml
run -e WATCHED=vietstar-check -e MONITORING=vietstar-check-monitoring -e PUBLIC_URL=https://check.example.test \
  -e PUBLIC_TLS_INSECURE=false "$(image alloy)" validate --stability.level=public-preview /config/alloy
run "$(image loki)" -config.file=/config/loki/loki.yml -verify-config
run "$(image tempo)" -config.file=/config/tempo/tempo.yml -config.verify=true

# The configuration monitoring.ps1 generates, with every channel on. amtool
# opens the files it names, so synthetic ones stand in for the credentials.
pwsh -NoProfile -Command ". ./infra/scripts/lib/alertmanager.ps1
  New-AlertmanagerConfig @{ telegramChatId = '-1'; emailTo = 'owner@example.test' } @{
    telegramToken = '1:synthetic'; smtpUrl = 'smtp://alerts:synthetic@mail.example.test:587'; heartbeatUrl = 'https://heartbeat.example.test/x' }" |
  docker run --rm -i --network none --entrypoint /bin/sh "$(image alertmanager)" -c 'cat >/tmp/alertmanager.json && amtool check-config /tmp/alertmanager.json'

# Every alert has its section in the runbook, whose anchor the messages link to.
runbook=docs/infrastructure/monitoring.md
while read -r alert; do
  grep -qx "### $alert" "$runbook" || { echo "$runbook has no section '### $alert'." >&2; exit 1; }
done < <(sed -n 's/^ *- alert: //p' infra/config/monitoring/prometheus/alerts.yml)
echo 'monitoring configuration: valid'
