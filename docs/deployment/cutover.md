# Cutover runbook: DEMO from Rust/React to .NET/Angular/Keycloak

Nothing here has been run on DEMO. Every step that changes DEMO, its accounts or its credentials needs the owner's
explicit approval, given for the cutover itself; merging the migration branch does not change DEMO. Until the
cutover, DEMO keeps running the published Rust release images by digest (`environments/demo`, `task demo:*`), and
`task demo:rollback` keeps working for them.

## Decisions the owner makes first

| Decision | Options | Evidence |
| --- | --- | --- |
| Go ahead | Cutover window, announced to users: everyone signs in again | Parity matrix (`docs/plans/phase-05.6-parity-matrix.md`) |
| Accounts | **Keep passwords:** `reconcile-keycloak --import-legacy-passwords` (active accounts keep their legacy hash; passwords that NFKC normalization changes must be reset) or **Reset:** `reconcile-keycloak` (everyone gets a set-password email) | `LegacyPasswordImportTests`, `RealmTests::Legacy_argon2id_hashes_import_and_the_original_password_signs_in` |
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

## Prepared change, not yet written

`environments/demo` still describes the Rust stack (`modules/application`). The cutover change switches it to the
modules the candidate uses (`modules/backend`, `modules/web`, `modules/keycloak`, the `keycloak` database and role on
the same PostgreSQL, and the candidate's Caddy routes), with DEMO's names, network, volumes and Tailscale Serve front
kept. It is written and reviewed as its own pull request once the decisions above are made, then applied by the one
Terraform operator for DEMO's state. `environments/candidate` is the tested template.

## Procedure

1. **Backup.** `task demo:backup`, then `task demo:restore-verify -- -Path <backup>`. Keep the backup until the new
   stack has run for a week.
2. **Stop the Rust services.** `task demo:stop` (volumes are kept).
3. **Apply the prepared Terraform change** (`task demo:plan` first: it must not delete a volume or the network). This
   creates the Keycloak database and role, starts Keycloak with the realm import, and the new server, worker and web.
4. **Migrate.** `vietstar-admin migrate` from the new backend image: it adopts the 11 SQLx migrations (versions and
   SHA-384 checksums must match) and applies the two EF migrations. `vietstar-admin migrate-status` must show nothing
   pending or unknown. Then `vietstar-admin sync-permissions`.
5. **Accounts.** `vietstar-admin reconcile-keycloak` (a reset, as decided; `--import-legacy-passwords` would keep
   them). It prints how many accounts were provisioned; it must report 0 failed. Run it again until it does; it is
   idempotent.
6. **Verify.** `task demo:smoke`; sign in as an administrator through Tailscale; open the storefront pages; upload a
   photograph; disable a test account and see its open session refused; sign out and back in.
7. **Announce** that users sign in again; with the reset option, that a set-password email is on its way.

## Rollback

Verified on 2026-12-14 with disposable containers (`vietstar-rollback-drill-*`): a database migrated by the Rust
release, then migrated by the .NET release and used by its worker, was accepted by the Rust release's
`migrate-status`; the Rust server and worker started on it, the administrator signed in with the pre-cutover password,
ListUsers and the public catalog worked and a wrong password was refused. The .NET schema changes are additive (new
tables and columns, a relaxed check), and the Rust worker leaves the .NET provisioning events alone.

To roll back: stop the new services, re-apply the previous `environments/demo` revision with the last Rust image
digest, and run `task demo:smoke`. What users see:

- Everyone signs in again, with the password they had **before** the cutover: passwords set or changed at Keycloak
  after the cutover are not copied back.
- Accounts created after the cutover have no local password and cannot sign in to the Rust release.
- Data written after the cutover (products, roles, grants) stays; Keycloak's database is left as it is, so rolling
  forward again needs no new import.

Restoring the pre-cutover backup (`task demo:restore`) instead loses everything written since; it is the owner's call.

## After the cutover

The legacy credential columns and tables (`identity_users.password_hash`, `identity_password_tokens`,
`identity_auth_throttle`) stay as the rollback reference. Dropping them, and retiring the Rust images, needs the
owner's approval once rolling back is no longer wanted.
