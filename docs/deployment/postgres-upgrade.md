# PostgreSQL major-version upgrades

The PostgreSQL image is pinned once, in `infra/config/images.json` (`postgres:18.7-alpine3.24` since 2026-12-15;
CI's service container copies it). A minor version (18.7 to 18.8) is an ordinary image change. A major version
(17 to 18) changes the data directory format, so it never happens as a side effect of a deploy: the wrappers refuse
it, and the procedures below move the data across.

## How the data is kept

`infra/terraform/modules/postgres` keeps each major version's cluster on its own volume, in the image's own layout:

| Major | Volume | Mounted at | Data directory |
| --- | --- | --- | --- |
| 17 | `<prefix>-postgres-data` | `/var/lib/postgresql/data` | the volume root |
| 18 | `<prefix>-postgres-18-data` | `/var/lib/postgresql` | `18/docker` |

Both volumes are part of every stack and carry `prevent_destroy`. A new major version therefore starts on an empty
volume, and the previous cluster stays exactly as it was: the copy to return to. A version the module does not know
(19) fails the plan until a volume and a procedure are added for it.

Every plan through `task demo:*` and `task infra:*` is checked by `Assert-PostgresMajorPlan`
(`infra/scripts/lib/postgres-version.ps1`): a plan that changes PostgreSQL's major version is refused, unless the
upgrade or its rollback runs it, or the previous version's volume no longer exists (nothing is left behind; restore a
backup afterwards). The candidate refuses `task candidate:up` while it runs another major version.

## DEMO

The owner decides when; nothing here runs on its own. On 2026-12-15 the owner approved 18.7 as its own change,
before the cutover (`docs/deployment/cutover.md`). DEMO then started empty on 18.7 at the cutover, so this upgrade
was not needed there; the procedure stays for a DEMO that holds data on an older major version.

```powershell
task demo:postgres-upgrade -- -ConfirmUpgrade
```

1. Refuses when PostgreSQL holds a database other than the application's (Keycloak's, after the cutover): a DEMO
   backup copies only the application database.
2. Refuses when the new version's volume already holds a cluster (see "Upgrading again").
3. Takes a backup (`pre-postgres-upgrade`, sealed with age), opens it and restores it in disposable containers on the
   **new** version; the deployed release must recognise its migrations (`migrate-status`, then `migrate`).
4. Records the database fingerprint, stops Caddy, worker and server.
5. Applies `module.postgres` on the new version: a fresh cluster on its own volume, initialised with the same role,
   password file and database.
6. Restores the backup with `pg_restore --single-transaction --exit-on-error`, compares the fingerprint, runs
   `migrate-status` from the deployed release.
7. Starts the services, records `postgres-upgrade` in `task demo:history` and runs the smoke test.

A failure before step 5 starts the services again on the old version. A later failure leaves the application stopped
(fail closed) and prints the way back; the old cluster is untouched either way.

### Rollback

```powershell
task demo:postgres-rollback -- -ConfirmUpgrade
```

Returns to the version before the last upgrade, on its untouched volume, and records it in the settings
(`postgres_image`), so later deploys keep it. Writes made on the new version since the upgrade stay on its volume and
are not carried back: take a backup first if they matter. The next successful upgrade clears the setting.

### Upgrading again

After a rollback, the new version's volume still holds the cluster from the earlier attempt, and the upgrade refuses
to start. That cluster is older than the current data. Removing it deletes data, so it needs the owner's approval:
check its contents, back it up if needed, then remove the volume (`docker volume rm <prefix>-postgres-18-data`;
the next apply creates it again, empty).

### Removing the previous version

The previous volume costs only disk space. Once the new version has run for a week and a backup taken on it has
passed `task demo:restore-verify`, the owner may remove `<prefix>-postgres-data`. Terraform keeps it in the
configuration, so it would come back empty with the next apply: remove it only together with a change that drops it
from `modules/postgres`.

## Local development stack

```powershell
task db:backup -- -Path backups/dev-before-pg18.dump
pwsh -NoProfile -File infra/scripts/local.ps1 apply -ConfirmPostgresUpgrade
task db:restore -- -Path backups/dev-before-pg18.dump -ConfirmRestore
```

The apply starts the new version on its own empty volume; the restore brings the data across. The old cluster stays
in `vietstar-one-local-postgres-data`.

## Candidate

The candidate holds synthetic data only: `task candidate:backup`, then `task candidate:remove -- -Confirm` and
`task candidate:up` (then `bootstrap-admin` again). `task candidate:restore-verify -- -Path <backup>` restores a
backup taken on the old version into the pinned one, Keycloak included.

## Verified on 2026-12-15

- .NET: 322 of 322 tests on a disposable PostgreSQL 18.7.
- Candidate: a backup taken on 17.12 restored on 18.7 (application database, Keycloak realm with 114 identity links,
  52 Garage objects); the candidate recreated on 18.7 (`postgres-18-data`, `18/docker`); E2E 39 of 39.
- DEMO, on the disposable instance `verify` with the Rust release `213da57` and synthetic age keys: a plain deploy
  plan refused; the upgrade from 17.12 to 18.7 (staged check, fingerprint equal, smoke passed); the rollback to 17.12
  (smoke passed, the next plan unchanged); a second rollback and a repeated upgrade refused. The failure paths after
  the switch were not exercised.
- `terraform test` of `modules/postgres`: both layouts, and a 19 refused.
