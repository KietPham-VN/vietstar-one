# Backup and recovery (local stack)

This guide covers the data of the local Terraform stack: the PostgreSQL database `vietstar_one` in the volume `vietstar-one-local-postgres-data`, and the Garage object store in `vietstar-one-local-garage-meta` (metadata, keys, buckets) and `vietstar-one-local-garage-data` (object blocks). Run the tasks from the repository root with the mise tools on `PATH`. Names below assume the default prefix `vietstar-one-local`.

## Handling backups

Backups contain secrets. A database dump holds password hashes, sessions and every business record. A Garage backup holds the node key and the S3 secret keys stored in Garage's metadata.

- The tasks write every backup file with owner-only permissions: mode `0600` in a `0700` directory on Linux, and an ACL with inheritance disabled that grants only the current user on Windows. They stage files in an owner-only directory first, so a backup is never readable by others, even briefly. Each task prints the permissions it applied.
- Inside the repository, a backup path must be Git-ignored. The tasks check this with `git check-ignore` and refuse other paths. Use `backups/`, which `.gitignore` excludes along with `*.dump`. Paths outside the repository are allowed.
- Never attach backups to tickets, CI artifacts or chat. Copy them only to access-controlled storage, together with a matching copy of `infra/terraform/environments/local/secrets.json` (also kept in Doppler config `dev`, see [Secrets management](../security/secrets-management.md)) and the Terraform state (see [Local development](local-development.md#state-and-credentials)).
- The tasks never print credentials. Credentials reach `psql`, `pg_dump`, Garage and the S3 client through environment variables or stdin, never through command arguments.

## PostgreSQL

### Back up

```powershell
task db:backup -- -Path backups/vietstar_one-2026-12-12.dump
```

The task runs `pg_dump --format=custom` inside the managed container and refuses an existing destination. It prints the database, size, permissions and duration.

### Verify a backup without touching the database

```powershell
task db:restore:verify -- -Path backups/vietstar_one-2026-12-12.dump
```

The task creates a fresh database named `vietstar_restore_<UTC timestamp>` in the same PostgreSQL instance. It refuses `vietstar_one`, `vietstar_e2e`, `postgres` and the template databases. It restores the dump there with `pg_restore --single-transaction --exit-on-error`, without `--clean`, and compares the result with `vietstar_one`:

| Check | How |
| --- | --- |
| Migration history | The EF Core `__EFMigrationsHistory` rows (migration id, product version) and, in dumps from before `RetireRustCompatibility`, the legacy `_sqlx_migrations` rows (version, SHA-384 checksum, success flag), row by row. |
| Schema | `pg_dump --schema-only` of both databases, without comments, blank lines and the random `\restrict` keys. pg_dump output does not survive a round trip exactly: PostgreSQL re-parses CHECK and predicate expressions and drops redundant parentheses around nested `AND` groups. Lines that differ only in parentheses are listed by constraint name and accepted; any other difference fails. |
| Data | Exact `count(*)` and an MD5 digest of the sorted row text, for every user table. |
| Sequences | `last_value` of every sequence. |
| Connectivity | An authenticated TCP query as the application role inside the container, and the host smoke query through the published loopback port. |
| Application compatibility | Every applied EF Core migration must be one in `src/Vietstar.Migrations/Migrations`. Legacy `_sqlx_migrations` rows are ignored (`RetireRustCompatibility` drops the table), but a dump with only SQLx history is the Rust release's and fails: this release refuses it. Repository migrations that the dump lacks are reported as pending. |

Then it drops the disposable database. Pass `-Keep` to keep it for inspection, and drop it yourself afterwards. Verify promptly after the backup: the comparison is with the live database and fails if someone wrote to it in between. Never point the server or worker at a restored database while they use the live Garage bucket. The media sweep would treat the live bucket's objects as unreferenced (Phase 05.2 E-1).

### Restore over the development database (destructive)

```powershell
task db:restore -- -Path backups/vietstar_one-2026-12-12.dump -ConfirmRestore
```

This restores with `--clean --if-exists --single-transaction` over `vietstar_one`. The task protects the restore in three ways:

1. It reads the migration history from the dump (`_sqlx_migrations` and `__EFMigrationsHistory`). It refuses to run when the database has a newer legacy migration than the dump, or an EF Core migration the dump lacks. Restoring an older dump over a newer schema would leave tables of the newer migrations in place while the migration history claims otherwise, and `vietstar-admin migrate` would not reapply them. Restore an older dump into a disposable database instead, or recreate the database deliberately.
2. Before it changes anything, it writes an automatic owner-only dump of the current database to `backups/pre-restore/<database>-<UTC timestamp>.dump` and prints the path.
3. It prints the target before it acts.

Recovery procedure:

1. Stop `task dev:server`, `task dev:worker` and anything else that writes.
2. Run `task db:restore:verify` on the dump you intend to restore.
3. Run `task db:restore -- -Path <dump> -ConfirmRestore`.
4. Run `task db:migrate:info` (and `task db:migrate` if the repository has newer migrations), then `task infra:smoke`.
5. If the result is wrong, restore the printed pre-restore dump the same way.

## Garage

### Back up (online)

```powershell
task infra:garage:backup -- -Path backups/garage-2026-12-12
```

Garage keeps running. The task:

1. Lists every object in `vietstar-assets` with the application key and records the key, size and SHA-256 of each.
2. Runs `garage meta snapshot`, Garage 2.x's own online snapshot facility. It writes a consistent copy of the metadata database to `snapshots/<timestamp>/db.sqlite` in the metadata volume.
3. In a throwaway helper container with both volumes mounted read-only (the cached pinned `postgres` image, no network), it archives the metadata directory with the snapshot in place of the live `db.sqlite` (`meta.tar`) and the data directory (`data.tar`).
4. Lists the objects again and fails if anything changed during the backup.
5. Writes `manifest.json` with the snapshot name, archive SHA-256 checksums and the object inventory, then removes the helper container.

Data blocks are immutable and content-addressed. Every block the metadata snapshot references was written before the snapshot. Garage deletes a block only after its references are gone and a garbage-collection delay of several minutes has passed, so a copy taken right after the snapshot contains every referenced block. Extra blocks written after the snapshot are harmless.

The snapshot stays in the live metadata volume (about 650–710 KiB each here). The task itself never deletes files from the live volume. Garage, however, keeps only the two newest metadata snapshots, so each new snapshot makes Garage delete the oldest one (see [Garage metadata snapshots](#garage-metadata-snapshots)).

### Verify a Garage backup on isolated resources

```powershell
task infra:garage:restore:verify -- -Path backups/garage-2026-12-12
```

The task checks the archive checksums against the manifest. It creates the volumes `vietstar-restore-garage-<timestamp>-meta` and `-data` and fills them from the archives through a throwaway loader container. It then starts `vietstar-restore-garage-<timestamp>` from `dxflrs/garage:v2.6.0` with the repository's `garage.toml`. This container gets a fresh RPC secret and admin token, joins the default bridge network instead of the Vietstar network, and publishes S3 on `127.0.0.1:13910` (`-Port` changes it). The task refuses an occupied port or the live port. Once the copy is healthy, the task lists and downloads every object with the application key. Keys, sizes and SHA-256 must match the manifest. This check also proves that the key, bucket and permissions were restored. Every disposable resource carries the label `io.vietstar-one.disposable=<name>`, and cleanup removes only containers and volumes with that exact label value. Pass `-Keep` to inspect them, and remove them yourself afterwards.

### Recover the live Garage (owner only)

Restoring into the live volumes destroys their current contents. The steps below were verified on disposable volumes only. Run them only with owner approval. Set `VIETSTAR_CONTAINER_RUNTIME` explicitly to the runtime that owns the target DEV stack, `docker` or `podman`, for the entire procedure. Find the Garage container with `task infra:status` and inspect its mounts on that engine to confirm the two volume names.

1. Verify the backup with `task infra:garage:restore:verify`.
2. If the current data might still be needed, take a fresh `task infra:garage:backup` while Garage is still running.
3. Stop the server and worker, then run `task infra:stop` to stop the selected DEV stack, including Garage.
4. Use a helper container on the same engine to empty both target volumes and extract `meta.tar` into the metadata volume and `data.tar` into the data volume. Use Docker with the selected DEV context or endpoint, or `podman --remote=false` for rootless Podman. Mount only the two target volumes read-write.
5. Start Garage with `task infra:up`, which also re-runs the bucket initialization. Then run `task infra:smoke` and open a product photo.

### Consistent database and object snapshot

The database references Garage objects (product photos). For a backup set that restores to a consistent state, take both at one quiesced point:

1. Stop `task dev:server`, `task dev:worker` and any import or test process that writes to the database or the bucket. Infrastructure can keep running.
2. `task db:backup -- -Path backups/<date>/vietstar_one.dump`
3. `task infra:garage:backup -- -Path backups/<date>/garage`. It fails if objects change while it runs.
4. Restart the application processes.
5. Verify both: `task db:restore:verify -- -Path backups/<date>/vietstar_one.dump` and `task infra:garage:restore:verify -- -Path backups/<date>/garage`.

Store the set together with matching copies of the secrets file and Terraform state.

## Encryption

Plaintext backups are for immediate verification only. Encrypt everything you keep with [age](https://age-encryption.org), pinned in `mise.toml`.

1. **Once per owner:** `task backup:keygen`.
   - It writes the identity (private key) to `~/.config/vietstar-one/backup-identity.txt` with owner-only permissions, and the public recipient to `backup-recipients.txt` next to it.
   - It refuses to replace an existing identity, and refuses any location inside the repository.
   - age 1.4 generates a hybrid post-quantum key.
   - Keep a second, offline copy of the identity, for example in a password manager. Without it, no sealed backup can be opened. Never keep it beside the backups, in Git or in CI.
2. **Seal:** `task backup:seal -- -Path <file or directory>`.
   - It writes `<file>.age`, or `<dir>.tar.age` for a directory.
   - It also writes a `.sha256` file for the ciphertext.
   - Sealing needs only the public recipient. `-Recipients` (or `VIETSTAR_BACKUP_RECIPIENTS`) can name a file with several recipients, such as an offline recovery key.
3. **Open:** `task backup:open -- -Path <x.age> -Destination <new dir>`.
   - It checks the `.sha256`, then decrypts into a new owner-only directory outside Git (`-Identity` or `VIETSTAR_BACKUP_IDENTITY` overrides the default identity path).
   - Verify the opened copy with `db:restore:verify` or `infra:garage:restore:verify`, then delete the decrypted copy.
4. **Prove it end to end** whenever the procedure or the key changes: `db:backup`, then `backup:seal`, `backup:open` and `db:restore:verify`.

The seal and open tasks never delete a plaintext backup. After a sealed copy has been opened and verified, the owner deletes the plaintext copy explicitly.

## Retention

| Kind | Keep | Where |
| --- | --- | --- |
| Verified, sealed database + Garage sets (quiesced, as above) | the last 7 daily sets, 4 weekly sets and 3 monthly sets | owner-controlled storage off this machine, sealed only |
| Set taken before a destructive or irreversible operation (restore, container or volume replacement, migration rollback) | until the next verified monthly set exists | sealed, next to the regular sets |
| Plaintext backups | only until the sealed copy is verified | `backups/` (Git-ignored), owner-only |
| Decrypted copies | only for the duration of a restore check | a new owner-only directory outside Git |

The identity, the secrets file and the Terraform state are needed for a full recovery. Store them separately from the sealed sets, under the same access control. Deleting a backup is an owner decision. The tasks never do it.

## Website leads in backups

Database backups contain the numbers visitors leave on the website (`catalog_leads`, ADR 0015). Two consequences:

- A lead that expired or was erased stays in every backup taken before that, until the backup itself is deleted under
  the retention above: up to about three months after the last monthly set that contains it.
- After a restore, expired leads are hidden at once (every staff request checks `expires_at`) and deleted by the
  worker's first housekeeping pass. Leads that staff **erased** after the restored backup was taken come back, and must
  be erased again.

To re-apply erasures after a restore (step 4 of the recovery procedure), list the erased leads in the pre-restore dump
the restore task printed. The audit records hold only ids and reason codes. Restore that dump into a disposable
database with `task db:restore:verify -- -Path <pre-restore dump> -Keep` (its comparison with the restored live
database reports differences, as expected; the task keeps the database and prints its name), then run against it:

```sql
SELECT resource_id, reason_code, occurred_at FROM audit_records
WHERE action = 'catalog.lead.erased' ORDER BY occurred_at;
```

The staff page shows names and numbers, not ids, so look the listed ids up in the restored `vietstar_one` (expired
leads are left out: the worker deletes them anyway):

```sql
SELECT id, name, phone, created_at FROM catalog_leads
WHERE id IN ('<resource_id>', '<resource_id>') AND expires_at > now()
ORDER BY created_at;
```

Find each returned lead in **Khách để lại số** by its name, number and time, and erase it there with the reason the
audit record gives (or ask an administrator to), so that the erasure is audited again. Drop the disposable database
afterwards.

## Garage metadata snapshots

`garage meta snapshot` (used by `infra:garage:backup`) and Garage's optional `metadata_auto_snapshot_interval` both write to `snapshots/<timestamp>/` in the metadata volume, or to `metadata_snapshots_dir` when that is set.

Garage manages this directory itself: it keeps the two newest snapshots and deletes older ones automatically after each new snapshot. That behaviour comes from the Garage configuration reference, and no setting changes the count. While a snapshot is being written, three can exist briefly, so leave room for about four times the metadata database size.

These snapshots are therefore Garage's working copies, not a retention mechanism. Policy:

- **Never delete or edit snapshot directories by hand.** Garage rotates them.
- **Durable retention lives in the sealed backups.** Every Garage backup's `meta.tar` contains the snapshot it took (named in `manifest.json` as `metadataSnapshot`). A snapshot that Garage later rotates out therefore remains recoverable from that backup.
- **Each `infra:garage:backup` rotates out the older snapshot.** Run it when a new backup set is due, not for experiments. `infra:garage:restore:verify` works on disposable volumes and takes no snapshot.
- **No automatic snapshots on the local stack.** `metadata_auto_snapshot_interval` stays unset there. For a production node, set it (for example `"6h"`) only together with an off-node copy of the snapshots, because two local snapshots on the same disk do not protect against losing that disk.

On 2026-12-12 the live volume held `2026-12-12T13:48:37Z` and `2026-12-12T16:27:42Z`. These are preserved in the backups `garage-20261212` and `garage-pre-replace` respectively. An earlier snapshot was rotated out by Garage when the `16:27:42Z` backup ran.

## Measured on 2026-12-12 (Windows 11, Docker Desktop)

| Operation | Data | Duration (inside the task / whole task) |
| --- | --- | --- |
| `db:backup` | `vietstar_one`, 17 tables, 66 rows, 58.2 KiB dump | 0.7 s / 8.3 s |
| `db:restore:verify` | restore 0.2 s; all checks passed (4 CHECK constraints differ only in redundant parentheses) | 2.0 s / 6.6 s |
| `infra:garage:backup` | 28 objects (235 KiB), 675 KiB archives | 8.8 s / 12.7 s |
| `infra:garage:restore:verify` | 28 of 28 objects match | 3.9 s / 15.6 s |

The whole-task times include Terraform output reads, Docker ownership checks and the S3 inventory. CI repeats both verifications on every run against a fresh stack (`infrastructure` job). It applies the migrations and writes three random objects first.

## Removing the local stack and its data

The PostgreSQL and Garage volumes carry `lifecycle { prevent_destroy = true }`. Terraform refuses any plan that would destroy or replace them, and `task infra:destroy` stops with an explanation while they exist. `task infra:stop` stops the services and keeps all data. Deleting the data is deliberate and owner-only:

1. Take and verify both backups as described above, and keep the secrets file and state with them.
2. In a local, uncommitted edit, remove the `lifecycle` blocks from `infra/terraform/modules/postgres/main.tf` and `infra/terraform/modules/garage/main.tf`.
3. Run `task infra:destroy -- -ConfirmDestroy` and review the plan Terraform prints.
4. Revert the edit (`git checkout -- infra/terraform/modules`).

Never use `docker volume rm` or `docker system prune` on these volumes.
