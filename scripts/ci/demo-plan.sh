#!/usr/bin/env bash
# CI step, infrastructure job: demo.ps1 init and plan against the real DEMO root, with
# generated secrets in VIETSTAR_DEMO_STATE_DIR; the checkout's Terraform data
# must stay untouched (audit defect D20). Then the module tests.
# Run by .github/workflows/ci.yml; not meant for a developer machine.
set -eo pipefail

shared=infra/terraform/environments/demo/.terraform/terraform.tfstate
before=$(sha256sum "$shared" 2>/dev/null || echo absent)
pwsh -NoProfile -File infra/scripts/demo.ps1 init -Instance ci -PublicUrl https://ci.example.ts.net:8443 -Image vietstar-one:local-ci -HttpPort 18099 -Subnet 172.31.252.0/24
pwsh -NoProfile -File infra/scripts/demo.ps1 plan -Instance ci -Image vietstar-one:local-ci
[[ "$before" == "$(sha256sum "$shared" 2>/dev/null || echo absent)" ]]
[[ -f "$VIETSTAR_DEMO_STATE_DIR/terraform-data/terraform.tfstate" ]]
# Every module with tests, so a new test cannot be left out of CI.
for tests in infra/terraform/modules/*/tests; do
  module=$(dirname "$tests")
  terraform -chdir="$module" init -backend=false -input=false >/dev/null
  terraform -chdir="$module" test
done
# The roots with tests of their own: a mocked provider, nothing applied.
for tests in infra/terraform/environments/*/tests; do
  root=$(dirname "$tests")
  terraform -chdir="$root" init -backend=false -input=false -lockfile=readonly > /dev/null
  terraform -chdir="$root" test
done
