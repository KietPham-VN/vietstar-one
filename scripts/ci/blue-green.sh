#!/usr/bin/env bash
# CI step, blue-green job: rehearses blue-green deployment on a disposable DEMO
# instance (infra/scripts/tests/blue-green-rehearsal.ps1) with the images the
# images job built from this commit. The second release is the same build with
# one more label, so every image the deploy switches to is a different image.
# Secrets are generated on the runner; nothing reaches Doppler or a registry.
# Run by .github/workflows/blue-green.yml; not meant for a developer machine.
set -eo pipefail

for image in backend web; do
  printf 'FROM vietstar-%s:local-ci\nLABEL io.vietstar-one.rehearsal=next\n' "$image" |
    docker build --quiet --tag "vietstar-$image:local-ci-next" - > /dev/null
done
docker tag vietstar-keycloak:local-ci vietstar-keycloak:local-ci-next
pwsh -NoProfile -File infra/scripts/tests/blue-green-rehearsal.ps1 -From vietstar:local-ci -To vietstar:local-ci-next
