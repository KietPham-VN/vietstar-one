#!/usr/bin/env bash
# Runs the Playwright suite against the running candidate stack: in CI (the
# web-e2e job, .github/workflows/web-e2e.yml) and on a developer machine. A new
# random password for each run goes to the E2E administrator on stdin only
# (candidate.ps1 e2e-admin): created on an empty database, reset when the stack
# kept its database. No password is kept between runs. The password is temporary
# at Keycloak: apps/web/e2e/auth.setup.ts completes the required password update
# with the same password. Needs E2E_ADMIN_IDENTIFIER and the E2E_* / MAILPIT_URL
# settings of vietstar-docs:candidate-stack.
set -eo pipefail

E2E_ADMIN_PASSWORD="e2e-$(openssl rand -hex 16)" # NOSONAR: generated at random for this run, never stored
# Masks the password in the GitHub Actions log; elsewhere the line would print it.
if [[ "${GITHUB_ACTIONS:-}" == "true" ]]; then echo "::add-mask::$E2E_ADMIN_PASSWORD"; fi
export E2E_ADMIN_PASSWORD
# The password reaches candidate.ps1 (and vietstar-admin --password-stdin) on stdin, never as an argument.
printf '%s\n' "$E2E_ADMIN_PASSWORD" | pwsh -NoProfile -File infra/scripts/candidate.ps1 e2e-admin \
  -Username "$E2E_ADMIN_IDENTIFIER" -Email "$E2E_ADMIN_IDENTIFIER@example.test"
# The TLS front's certificate is checked against its own internal CA, which is
# recreated with the container. --ssl-no-revoke: a private CA has no revocation
# list, which Schannel (curl on Windows) would otherwise require; OpenSSL ignores it.
ca="$(mktemp)"
trap 'rm -f "$ca"' EXIT
for _ in {1..20}; do
  docker exec vietstar-candidate-tls cat /data/caddy/pki/authorities/local/root.crt > "$ca" 2> /dev/null && break
  sleep 1
done
curl --fail --silent --show-error --retry 20 --retry-all-errors --max-time 5 --ssl-no-revoke --cacert "$ca" \
  --resolve candidate.vietstar.test:18443:127.0.0.1 https://candidate.vietstar.test:18443/api/healthz > /dev/null
CI=1 bun run --filter @vietstar/web test:e2e
