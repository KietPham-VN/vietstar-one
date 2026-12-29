#!/usr/bin/env bash
# CI step, blue-green job: rehearses blue-green deployment on a disposable DEMO
# instance (infra/scripts/tests/blue-green-rehearsal.ps1) with the images the
# images job built from this commit. The second release is the same build with
# one more label, so every image the deploy switches to is a different image.
# Secrets are generated on the runner; nothing reaches Doppler or a registry.
# Run by .github/workflows/blue-green.yml; not meant for a developer machine: it
# takes the images the CI images job built with Docker Buildx. The rehearsal
# itself runs on either runtime (task test:blue-green:rehearsal).
set -eo pipefail
# A case pattern, not a lower-casing expansion: /bin/bash on macOS is 3.2.
case "${VIETSTAR_CONTAINER_RUNTIME:-}" in [pP][oO][dD][mM][aA][nN]) podman_selected=1 ;; *) podman_selected=0 ;; esac
if [[ "$podman_selected" == 1 ]] || ! command -v docker > /dev/null 2>&1; then
  echo 'scripts/ci/blue-green.sh needs Docker: it is not on PATH, or VIETSTAR_CONTAINER_RUNTIME selects Podman. It is the CI step for the images built there; on a workstation run task test:blue-green:rehearsal -- -From <release> -To <release>. See docs/infrastructure/container-runtime.md#tasks-and-container-runtimes.' >&2
  exit 1
fi

for image in backend web; do
  printf 'FROM vietstar-%s:local-ci\nLABEL io.vietstar-one.rehearsal=next\n' "$image" |
    docker build --quiet --tag "vietstar-$image:local-ci-next" - > /dev/null
done
docker tag vietstar-keycloak:local-ci vietstar-keycloak:local-ci-next
pwsh -NoProfile -File infra/scripts/tests/blue-green-rehearsal.ps1 -From vietstar:local-ci -To vietstar:local-ci-next
