#!/usr/bin/env bash
# CI step, web-e2e job: bootstraps the E2E administrator on the running
# candidate stack with a random password (masked in the log, passed on stdin
# only) and runs the Playwright suite. The password is temporary at Keycloak:
# apps/web/e2e/auth.setup.ts completes the required password update with the
# same password. Needs E2E_ADMIN_IDENTIFIER and the E2E_* / MAILPIT_URL
# settings of docs/deployment/candidate.md.
# Run by .github/workflows/web-e2e.yml; not meant for a developer machine.
set -eo pipefail

E2E_ADMIN_PASSWORD="e2e-$(openssl rand -hex 16)"
echo "::add-mask::$E2E_ADMIN_PASSWORD"
export E2E_ADMIN_PASSWORD
# The password reaches candidate.ps1 (and vietstar-admin --password-stdin) on stdin, never as an argument.
printf '%s\n' "$E2E_ADMIN_PASSWORD" | pwsh -NoProfile -File infra/scripts/candidate.ps1 bootstrap-admin \
  -Username "$E2E_ADMIN_IDENTIFIER" -Email "$E2E_ADMIN_IDENTIFIER@example.test"
curl --fail --silent --show-error --retry 20 --retry-all-errors --max-time 5 \
  --resolve candidate.vietstar.test:18443:127.0.0.1 --insecure https://candidate.vietstar.test:18443/api/healthz > /dev/null
CI=1 bun run --filter @vietstar/web test:e2e
