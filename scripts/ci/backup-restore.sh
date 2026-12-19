#!/usr/bin/env bash
# CI step, infrastructure job: gives the provisioned database the real schema, writes a
# few Garage objects, then backs up PostgreSQL and Garage and verifies each
# restore into disposable resources that are removed afterwards.
# Run by .github/workflows/ci.yml; not meant for a developer machine.
set -eo pipefail

# Give the fresh database the real schema with the release migration command
# (vietstar-admin migrate, built from this checkout); a second run applies
# nothing and migrate-status accepts the result.
task db:migrate
task db:migrate | tee "$RUNNER_TEMP/migrate-again.log"
grep -q '^migrations: 0 applied now' "$RUNNER_TEMP/migrate-again.log"
task db:migrate:info
# A few objects so the Garage recovery check compares real content.
# Credentials live in the owner-only secrets.json that infra:up writes,
# not in Terraform outputs.
credentials=infra/terraform/environments/local/secrets.json
VIETSTAR_GARAGE_ACCESS_KEY="$(jq -r .garage_access_key "$credentials")"
VIETSTAR_GARAGE_SECRET_KEY="$(jq -r .garage_secret_key "$credentials")"
echo "::add-mask::$VIETSTAR_GARAGE_SECRET_KEY"
export VIETSTAR_GARAGE_ACCESS_KEY VIETSTAR_GARAGE_SECRET_KEY
# The single quotes keep the JavaScript template literal away from the shell.
# shellcheck disable=SC2016
bun --no-env-file -e '
  const client = new Bun.S3Client({ endpoint: "http://127.0.0.1:13900", region: "garage", bucket: "vietstar-assets",
    accessKeyId: Bun.env.VIETSTAR_GARAGE_ACCESS_KEY, secretAccessKey: Bun.env.VIETSTAR_GARAGE_SECRET_KEY, virtualHostedStyle: false });
  for (const size of [1, 4096, 300000]) await client.file(`ci-restore/${size}.bin`).write(crypto.getRandomValues(new Uint8Array(size)));'
unset VIETSTAR_GARAGE_ACCESS_KEY VIETSTAR_GARAGE_SECRET_KEY credentials
backups="$RUNNER_TEMP/backups"
task db:backup -- -Path "$backups/ci.dump"
[[ "$(stat -c %a "$backups/ci.dump")" == 600 ]]
task db:restore:verify -- -Path "$backups/ci.dump"
task infra:garage:backup -- -Path "$backups/garage"
[[ "$(stat -c %a "$backups/garage/meta.tar")" == 600 ]]
task infra:garage:restore:verify -- -Path "$backups/garage"
[[ -z "$(docker ps --all --quiet --filter name=vietstar-restore)" ]]
[[ -z "$(docker volume ls --quiet --filter name=vietstar-restore)" ]]
rm -rf "$backups"
