#!/usr/bin/env bash
# CI step, web-e2e job: bootstraps the E2E administrator with a random password (passed
# on stdin only), starts the server and Vite, and runs the Playwright suite.
# Needs DATABASE_URL, MAILPIT_URL, the SMTP and app settings and E2E_ADMIN_IDENTIFIER.
# Run by .github/workflows/ci.yml; not meant for a developer machine.
set -eo pipefail

E2E_ADMIN_PASSWORD="e2e-$(openssl rand -hex 16)"
echo "::add-mask::$E2E_ADMIN_PASSWORD"
export E2E_ADMIN_PASSWORD
# The password reaches the CLI on stdin only, never as an argument.
printf '%s\n' "$E2E_ADMIN_PASSWORD" | target/debug/vietstar-admin bootstrap-admin \
  --username e2e.admin --email e2e.admin@example.test --display-name 'E2E Admin' --password-stdin
target/debug/vietstar-server &
server_pid=$!
(
  cd apps/web
  exec bun --bun ./node_modules/.bin/vp dev --host 127.0.0.1 --port 5173 --strictPort
) &
vite_pid=$!
trap 'kill "$server_pid" "$vite_pid" 2>/dev/null || true' EXIT
curl --fail --silent --show-error --retry 20 --retry-all-errors --max-time 3 http://127.0.0.1:5173/api/healthz
E2E_BASE_URL=http://localhost:5173 bun run --filter @vietstar/web test:e2e
