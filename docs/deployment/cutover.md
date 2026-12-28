# Cutover runbook: DEMO from Rust/React to .NET/Angular/Keycloak

Every step that changes DEMO, its accounts or its credentials needs the owner's explicit approval, given for the
cutover itself; merging the migration branch does not change DEMO. `environments/demo` and `task demo:*` now describe
the new stack (three release images, Keycloak, its database on the same PostgreSQL); the Rust stack they replaced is
in the history before the cutover pull request.

## Decisions the owner makes first

| Decision | Options | Evidence |
| --- | --- | --- |
| Go ahead | Cutover window, announced to users: everyone signs in again | Parity matrix (`docs/plans/phase-05.6-parity-matrix.md`) |
| Accounts | **Keep passwords:** `reconcile-keycloak --import-legacy-passwords` (active accounts keep their legacy hash; passwords that NFKC normalization changes must be reset) or **Reset:** `reconcile-keycloak` (everyone gets a set-password email) | `LegacyPasswordImportTests`, `RealmTests::Legacy_argon2id_hashes_import_and_the_original_password_signs_in` (removed with the Rust compatibility layer; see the last section) |
| Resource budget | DEMO limits from 1808 MiB to 2896 MiB (measured peak 1152 MiB) | `docs/plans/phase-05.6-benchmarks.md` |
| Performance | Accept the measured regressions (public pages, session-checked calls, sign-in) or improve first | same |
| Credentials | Add the four Keycloak/BFF credentials to Doppler `stg` (and `dev`) and to `infra/config/secrets.json` | `docs/security/secrets-management.md` |
| Images | Publish the backend, web and Keycloak images to GHCR from `main` (the release workflow) | `.github/workflows/release.yml` |
| PostgreSQL | Stay on 17.12 (the tested default), or move to 18.7 as a separate change | restore-verify and the full test suite on 18.7 |
| Keycloak administration | No master-realm administrator (default), or one for the admin console | — |

### Decided on 2026-12-15

- **Accounts: reset.** `reconcile-keycloak` runs without `--import-legacy-passwords`; every active account gets a
  set-password email.
- **Resource budget: 2896 MiB approved, performance first.** The public pages and the session-checked calls are
  improved and measured again before the cutover.
- **Credentials and images: approved.** The four Keycloak/BFF credential names go into `infra/config/secrets.json`;
  the owner enters their values in Doppler. The release workflow publishes the three images to GHCR.
- **PostgreSQL: 18.7 first**, as its own change, before the cutover: the pin moves to 18.7 and DEMO moves with
  `task demo:postgres-upgrade -- -ConfirmUpgrade` (`docs/deployment/postgres-upgrade.md`). Deploys to DEMO are
  refused until it has run.
- **Keycloak administration:** no master-realm administrator (the default).
- **Go ahead:** after the performance work and the PostgreSQL change, through the cutover pull request below.

### Decided on 2026-12-15, later: a fresh DEMO

DEMO `default` was found without containers or volumes (the last deploy was 2026-12-13 15:44 UTC; the latest backup
is that deploy's `pre-deploy` backup). The owner decided not to restore it: the new stack starts on an **empty**
DEMO. That makes the data steps below moot (no adoption of the SQLx migrations, no `reconcile-keycloak`, no
PostgreSQL upgrade: the new DEMO starts on 18.7), and the old backups stay where they are.

## The change

`environments/demo` uses the modules the candidate uses (`modules/backend`, `modules/web`, `modules/keycloak`, the
`keycloak` database and role on the same PostgreSQL, the candidate's Caddy routes) with DEMO's names, network,
volumes and Tailscale Serve front kept. `demo.ps1` deploys a release of three images (`-Image <repo>:sha-<commit>`,
pinned by digest, or `<repo>:local-<commit>` from `task demo:image-build`), writes the Keycloak configuration, the
rendered realm and every container's credential files, runs the .NET `vietstar-admin`, and backs up Keycloak's
database with the application's. Tested end to end on the verification instance (deploy, smoke, bootstrap-admin,
backup, restore-verify, restore, restart, a converged plan).

## Procedure on an empty DEMO

1. **Credentials.** The owner adds `KEYCLOAK_DB_PASSWORD`, `OIDC_CLIENT_SECRET`, `KEYCLOAK_PROVISIONER_SECRET` and
   `DATA_PROTECTION_KEY` to Doppler `stg`; then `task secrets:sync -- -Environment demo` (names only; nothing is
   written while one is missing).
2. **Settings.** `task demo:init` (keeps the public URL, port and subnet; drops the Rust image setting).
3. **Deploy.** `task demo:deploy -- -Image <release>`: provisions everything, migrates the empty database, starts
   Keycloak with the realm import and runs the smoke test.
4. **Administrator.** `task demo:bootstrap-admin -- -Username <name> -Email <address>` (a set-password email, or
   `-PasswordStdin` with a temporary password).
5. **Verify.** Sign in through Tailscale (`https://<device>.<tailnet>.ts.net`, the existing Serve mapping); open the
   storefront; create a product and upload a photograph; sign out and back in.

## Procedure with data (not used on 2026-12-15)

This procedure adopted a database migrated by the Rust release (its 11 SQLx migrations) and could import the legacy
password hashes into Keycloak. Both were removed when the Rust compatibility layer was retired (see the last
section): a release from this point refuses a database that only the Rust release migrated. To move such a database,
migrate it first with a .NET release from before the retirement (for example the `main` commit before it merged),
then deploy the current release. The procedure as it was is in the history of this file.

## Rollback

There is no rollback to the Rust release any more: the retirement migration drops the tables and columns it used
(below), and its server, worker and images are no longer supported. The Rust source stays in history at `213da57` and
its last image on GHCR (`ghcr.io/kietpham-vn/vietstar-one:sha-213da579a3fe25c9cb88824a7a93951ed3ef2323`, digest
`sha256:a279e6631d4fa86230c9b570c52af83d80c5f3eba1a5932eab5b46e98f117024`) as a reference only.

A .NET release is rolled back with `task demo:rollback` as long as the older release knows every applied migration
(`docs/deployment/demo.md`, Rolling back). Migrations are forward-only, so a release whose migration has run is rolled
back by restoring the backup taken before it together with the release that made that backup:

1. `task demo:history` names the previous release, its revision and the `pre-deploy` backup that the deploy of the
   newer release took (by name; it is in `backups/demo/<prefix>/`). The release's three image references, pinned by
   digest, are in that entry of `deployments.jsonl`.
2. `task demo:restore-verify -- -Path <that backup> -Image <previous release>` proves that the previous release runs
   on the restored schema.
3. Restore that backup and run the previous release on it (owner decision; everything written since the backup is
   lost), then `task demo:smoke`.

The DEMO tooling has no single command for step 3 yet: `task demo:restore` migrates the restored database with the
**deployed** release (which would apply the newer migration again), and `task demo:rollback` refuses while the
database holds a migration the older release does not know. Giving `demo:restore` an `-Image` (restore, then run the
named release) closes that gap; until then, step 3 is a manual owner operation rehearsed on a verification instance
first.

## Retiring the Rust compatibility layer

The pull request `chore/b5-retire-rust-compat` (simplification plan batch B5, owner decisions D1 and D2) removes:

- the SQLx history: `vietstar-admin migrate` no longer adopts a database migrated by the Rust release, and the
  legacy baseline no longer writes `_sqlx_migrations` (the 11 SQLx files stay embedded: the baseline replays them on
  an empty database until they are squashed);
- the legacy credentials: `reconcile-keycloak --import-legacy-passwords`, the password tokens, the sign-in throttle
  and their maintenance in `cleanup-sessions`;
- the native bearer-session path: every authenticated call is gRPC-Web with the session cookie; native gRPC answers
  anonymous calls only and refuses any `Authorization` header;
- the six deprecated `AuthService` RPCs and their messages, and `SESSION_KIND_NATIVE` (reserved);
- `infra/terraform/modules/application` and `infra/config/caddy/Caddyfile.demo.tftpl`, used only by the pre-cutover
  `environments/demo` revision;
- in one EF migration, `RetireRustCompatibility`: the tables `identity_password_tokens` and `identity_auth_throttle`,
  the columns `identity_users.password_hash` and `identity_users.password_changed_at` (with their checks) and the
  table `_sqlx_migrations`. Its `Down` throws: the way back is the backup taken before it.

Before merging, the owner verifies:

1. **The Rust source is in `main`'s history:** `git merge-base --is-ancestor 213da57 origin/main` exits 0.
2. **The Rust image is retained on GHCR:** `docker buildx imagetools inspect
   ghcr.io/kietpham-vn/vietstar-one:sha-213da579a3fe25c9cb88824a7a93951ed3ef2323` shows digest
   `sha256:a279e6631d4fa86230c9b570c52af83d80c5f3eba1a5932eab5b46e98f117024`, and no GHCR retention rule deletes it.
3. **DEV (decision D2):** DEV's database was migrated by a .NET release (`task db:migrate:info` shows the EF
   migrations, not a refusal). A DEV database only the Rust release migrated is refused after this change: migrate it
   once with the release before it, or recreate it.
4. **Nothing uses the legacy data on DEMO.** Read-only, inside a read-only transaction (the default instance's
   container is `vietstar-one-demo-postgres`; credentials stay in the container):

   ```powershell
   Get-Content retire-check.sql | docker exec -i vietstar-one-demo-postgres sh -c 'psql -U "$POSTGRES_USER" -d "$POSTGRES_DB" -X -v ON_ERROR_STOP=1'
   ```

   with `retire-check.sql`:

   ```sql
   BEGIN TRANSACTION READ ONLY;
   SELECT migration_id FROM "__EFMigrationsHistory" ORDER BY migration_id;
   SELECT count(*) FILTER (WHERE password_hash IS NOT NULL) AS password_hashes,
          count(*) FILTER (WHERE password_changed_at IS NOT NULL) AS password_changes
     FROM identity_users;
   SELECT count(*) AS password_tokens FROM identity_password_tokens;
   SELECT count(*) AS throttle_rows FROM identity_auth_throttle;
   SELECT count(*) AS native_sessions,
          count(*) FILTER (WHERE revoked_at IS NULL AND idle_expires_at > now() AND absolute_expires_at > now())
            AS live_native_sessions
     FROM identity_sessions WHERE kind = 'native';
   SELECT to_regclass('public._sqlx_migrations') AS sqlx_history;
   ROLLBACK;
   ```

   Expected: the last applied migration is `20261213180643_ExternalIdentity` (or later, but not
   `RetireRustCompatibility`), and every count is 0. `sqlx_history` may name the table: releases before this one
   wrote it, and the migration drops it. Any other result stops the merge until it is understood.
5. **A fresh encrypted DEMO backup restores:** `task demo:backup`, then `task demo:restore-verify -- -Path <backup>`
   and `task demo:restore-verify -- -Path <backup> -Image <this release>` (the second applies
   `RetireRustCompatibility` to the restored copy). Keep that backup, sealed and copied off the laptop, as the
   rollback point.
6. **The .NET rollback is written down before deploying:** the current release and its three image digests from
   `task demo:history`, the backup from step 5, and the Rollback steps above, rehearsed on a verification instance.

### How it was carried out on DEMO (Phase 05.7, 2026-12-16)

The pull request merged as `7ef45b8`. The owner decided D1 (retire), confirmed that DEMO holds no valuable business
data, and **waived steps 5 and 6**: no extra pre-cutover backup, no restore drill of the pre-B5 database and no new
rollback tooling for B5. Steps 1, 2 and 4 held (1 user, 0 products, every legacy count 0, the last migration
`ExternalIdentity`). `task demo:deploy -- -Image ghcr.io/kietpham-vn/vietstar-one:sha-d7fecbf247eb3cb6495397bda893c24c34a8e755`
then took its ordinary sealed `pre-deploy` backup (`20261216T031151Z-pre-deploy.tar.age`, kept), applied
`RetireRustCompatibility` and deployed the three images by digest. The legacy tables and columns are gone and the
smoke test passed. The way back from here is that backup with release `98d11f9f59bd` (the local images DEMO ran
before), by owner decision only. `docs/audits/phase-05.7-operational-closure.md` has the evidence.

Still open after this change (decision D2): squashing `LegacyBaseline`, its embedded SQL files and the later
migrations into one initial migration, which also drops `identity_sessions.kind` and its check (every session is a
browser session now).
