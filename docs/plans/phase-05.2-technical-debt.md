# Phase 05.2 technical debt inventory

Tracked checklist for `phase-05.2-system-stabilization.md`. Findings come from five independent audits plus direct reproduction:

| Prefix | Audit |
|---|---|
| A | Foundation, outbox, idempotency |
| B | IAM and security |
| C | Catalog, media, SEO |
| D | Frontend and E2E |
| E | Infrastructure, tooling, CI |
| T | Transaction defect |

**Classes:** defect = confirmed defect; security = security vulnerability; reliability = reliability risk; performance = performance issue; verification = missing verification; limitation = intentional architectural limitation; debt = unnecessary technical debt.

**Status:** fixed (with its regression test or measurement), documented (limitation kept, with justification in the ADR), deferred (real but out of scope for stabilisation; reason below), owner (needs an owner decision).

Each row gives the evidence and root cause in short form. The full analysis is in the commit messages and in ADRs 0002, 0003 and 0005, which were updated in this phase.

## T — Transaction integrity

| ID | Sev | Class | Component | Evidence / root cause | Correction | Test | Status |
|---|---|---|---|---|---|---|---|
| T-1 | high | defect | transport-grpc | PostgreSQL log (`log_statement=all`, E2E DB): `COMMIT` then `ROLLBACK` on one connection → `WARNING: there is no transaction in progress`. Hyper drops a handler future when the client aborts (navigation, 30 s timeout) while `COMMIT` is in flight. SQLx lowers its depth only after the reply, so the drop guard queues `ROLLBACK`. A cancelled handler can also stop between a committed transaction and its follow-up (activation email, object cleanup), committing a user without sending the email. | Run every RPC handler on its own task (`DetachLayer`); the caller still gets its timeout or disconnect; a semaphore bounds running handlers, abandoned ones included. | `detach::tests::*`; 3× full E2E with statement logging | fixed |

## A — Foundation, outbox, idempotency

| ID | Sev | Class | Component | Evidence / root cause | Correction | Status |
|---|---|---|---|---|---|---|
| A-1 | medium | defect | outbox worker | Transaction-ID check ran only on the success path (`worker.rs:321-325`). An early `COMMIT` followed by an error went undetected, and the retry skipped the consumer via the inbox. | Check on every outcome | fixed |
| A-2 | medium | reliability | outbox `Consumer` | Consumers receive a raw `&mut PgConnection`: `raw_sql("COMMIT")`, multi-statement strings and session state escape the worker's transaction. | Restricted `DeliveryTx` executor: extended protocol only (bound queries), transaction-control and session statements refused, session state reset before commit | fixed |
| A-3 | medium | reliability | outbox worker | The lease timeout drops the future but does not bound database work. There is no `statement_timeout`/`lock_timeout`, so a stuck statement stalls the batch and the takeover. | Remaining lease as transaction-local `statement_timeout`, `lock_timeout`, `idle_in_transaction_session_timeout` | fixed |
| A-4 | medium | limitation→reliability | outbox | Events nobody subscribes to stay pending forever; production has no subscribers while catalog emits events (unbounded growth). | Retention purges never-attempted events that the registered routes do not cover | fixed |
| A-5 | medium | reliability | outbox | No retention for completed events or inbox rows. | Bounded retention of completed/skipped events with their inbox rows; dead/pending/processing are never purged | fixed |
| A-6 | medium | limitation | outbox | A dead event blocks its aggregate forever; the only recovery is replay. | Audited `outbox:skip` (terminal `skipped` state, reason required) next to replay | fixed |
| A-7 | high | reliability | outbox | Completion is judged against each worker's in-memory registry, so a misdeployed replica silently completes events other subscribers never received. | Registry digest stored in PostgreSQL; claim, fence, finish and reap require it; changing it is an explicit, audited operator action | fixed |
| A-8 | low | defect | worker CLI | Replay writes no audit record. | Replay and skip write `audit_records` in the same transaction, with a reason | fixed |
| A-9 | low | performance | outbox worker | Poll delay after every batch, even a full one (≈4 events/s). | No delay after a full batch | fixed |
| A-10 | low | performance | outbox claim | Claim query shape at large backlogs. | Bounded by A-4/A-5 retention; measured | documented |
| A-11 | low | reliability | identity runner | `debug_assert!` drops identity events in release builds. | Return `Internal` if a handler records events | fixed |
| A-12 | low | verification | idempotency | No defects. No concurrent cleanup-vs-duplicate test; catalog queries bypass `QueryHandler`. | Gap kept: covered only in part by `expired_receipts_can_be_reused_and_cleaned_without_removing_active_receipts`. Cleanup deletes only expired receipts, and a duplicate within the lifetime finds its receipt by primary key | documented |
| A-13 | medium | verification | outbox tests | Not covered: handler timeout, early commit then error, stale `finish`, multi-consumer replay, registry mismatch, retention, more than two versions with retries. | PostgreSQL regression tests | fixed |
| A-14 | low | debt | workspace | `crates/messaging` is the `cargo new` template. | Remove | fixed |

## B — IAM and security (no critical or high finding)

| ID | Sev | Class | Evidence / root cause | Correction | Status |
|---|---|---|---|---|---|
| B-1 | medium | security | Per-IP throttles keyed by the full IPv6 address; reset requests spawn unbounded background tasks. | IPv6 sources grouped by /64; background identity work bounded by a semaphore | fixed |
| B-2 | medium | reliability | `VIETSTAR_TRUSTED_PROXIES` silently empty behind a proxy, so all clients share one throttle source. | Required (or explicitly declared none) in production mode | fixed |
| B-3 | medium-low | defect | Removing role assignments or direct grants checks "currently holds", not delegation plus dominance (ADR 0003). | `may_delegate` + `require_dominates` on removal | fixed |
| B-4 | low | defect | Dominance check does not lock the target's roles; a concurrent role update can raise the target past the actor. | `FOR SHARE` on the target's role rows | fixed |
| B-5 | low-medium | security | An anonymous reset request invalidates outstanding links and exhausts the per-account limit (link sabotage). | Earlier unexpired links stay valid; limits per (account, source) with a higher account ceiling | fixed |
| B-6 | low | reliability | "Loopback listener" treated as "development": dev origins, insecure cookies and reflection allowed on a production host behind a local proxy. | Explicit `VIETSTAR_ENVIRONMENT=production` that requires explicit origins and proxies and refuses dev-only switches | fixed |
| B-7 | low | verification | Requests are native unless gRPC-Web; browser headers are accepted on native calls. | Native only for `application/grpc*`; reject `Origin`/`Sec-Fetch-Site` on native | fixed |
| B-8 | low | defect | Throttle cleanup errors after commit turn a committed login, reset or password change into a client error. | Log and continue | fixed |
| B-9 | low | debt | Username and email have separate account throttle buckets. | Additional bucket keyed by account id | fixed |
| B-10 | low | security | Login timing can reveal accounts with outdated Argon2 parameters. | Pad outdated-hash verification | fixed |
| B-11 | low | limitation | ADR wording claims more than browser defences provide for stolen cookies. | Documentation corrected | documented |
| B-12 | low | reliability | Re-adding a deprecated permission silently revives old grants. | Revive only by explicit operator action; sync never un-deprecates silently | fixed |
| B-13 | low | verification | HTML responses have no CSP or `frame-ancestors`. | CSP and related headers on website documents and the app shell | fixed |

## C — Catalog, media, SEO

| ID | Sev | Class | Evidence / root cause | Correction | Status |
|---|---|---|---|---|---|
| C-1 | medium | defect | An ambiguous `COMMIT` error deletes objects the committed row still references. | Delete only after confirming the row does not exist | fixed |
| C-2 | medium | reliability | Orphan sweep compares Garage's `last_modified` with the server clock; no ownership handshake; one sweeper per replica. | Upload intents committed before any PUT, consumed by AddImage; sweep under an advisory lock, deleting only objects with neither row nor live intent | fixed |
| C-3 | low | performance | Sweep lists the whole prefix into memory. | Batched | fixed |
| C-4 | medium | limitation | Published images `max-age=3600`, no validator; an unpublished photo lingers in caches. | `no-cache` + strong ETag/304 after the status check; `no-store` on 404; documented that downloaded copies cannot be erased | fixed |
| C-5 | low | limitation | Archiving a live product needs only `archive`. | Archiving a published product also requires `publish` | fixed |
| C-6 | low | security | Write commands return full drafts to callers without `products.read`. | Staff product commands require `catalog.products.read` | fixed |
| C-7 | low | verification | Changing a live slug breaks old URLs. | Slug history with 301 | deferred |
| C-8 | low | performance | Uploads decode and store before cheap checks. | Unlocked pre-check (status, version, live permission) before taking a slot | fixed |
| C-9 | medium | performance | `image` JPEG encoder: 4:4:4, baseline, standard Huffman tables. | Pure-Rust `jpeg-encoder` (4:2:0, optimized tables); measured | deferred |
| C-10 | low | verification | ADR 0005's reason for rejecting WebP was inaccurate. | Corrected and measured | fixed |
| C-11 | medium | reliability | Peak memory per 50 MP job ≈ 0.5–0.75 GB. | `into_rgb8`, drop early, thumbnail from the display rendition; measured | fixed |
| C-12 | low | verification | No medium rendition. | Evaluated | deferred |
| C-13 | medium | defect | Unknown paths, trailing slashes and missing files return 200 with the app shell. | 404 + `noindex` for unknown paths; 301 for trailing slashes; staff routes 200 `noindex` | fixed |
| C-14 | medium | reliability | No cache policy on build output; no compression. | Hashed assets immutable, other build files 1 h, shell `no-cache`; compression delegated to the TLS proxy (Caddy `encode`, ADR 0005) | fixed |
| C-15 | medium | defect | Sitemap silently drops products beyond 49,000; category pages missing. | Sitemap index with paged product sitemaps and category pages | fixed |
| C-16 | low | limitation | Crawlable catalog lists 48 products with no pagination. | `?page=N` links in server-rendered pages | documented |
| C-17 | low | defect | `robots.txt` disallows a non-route and omits `/profile`, `/sessions`. | Fixed; `X-Robots-Tag: noindex` on the staff shell | fixed |
| C-18 | low | limitation | Server-rendered content is Vietnamese only; React replaces it (no hydration). | Hydration rejected; trade-offs documented | documented |
| C-19 | low | debt | `#[allow(dead_code)]` field in catalog `Handlers`. | Removed | fixed |
| C-20 | low | verification | No handler-level tests for `/media`; gRPC-Web catalog path covered only by E2E. | `/media` handler test added (ETag, 304, cache headers); the gRPC-Web catalog path stays covered by E2E | fixed |

## D — Frontend and E2E

| ID | Sev | Class | Evidence / root cause | Correction | Status |
|---|---|---|---|---|---|
| D-1 | medium | performance | 938 kB entry chunk includes the admin shell and auth pages. | Lazy shell and auth pages; bundle budget check | fixed |
| D-2 | low | performance | Full zod for search parameters. | Smaller validators | fixed |
| D-3 | low | performance | Both dictionaries always loaded. | Evaluated | fixed |
| D-4 | low | debt | Two lucide-react versions. | Aligned | fixed |
| D-5 | low | debt | Unused dependencies. | Removed | fixed |
| D-6 | medium | defect | No error boundary or router error component. | Translated error state, chunk-reload handling | fixed |
| D-7 | medium | reliability | Photo uploads use the 15 s default deadline. | Own deadline and progress state | fixed |
| D-8 | low | reliability | Upload form can submit twice. | Synchronous guard | fixed |
| D-9 | low | defect | Client email and map-URL rules looser than the server's. | Aligned | fixed |
| D-10 | medium | defect | Favicon is the Vite logo; template files shipped. | Brand mark; files removed | fixed |
| D-11 | low | debt | Dead code and unused translation keys. | Removed | fixed |
| D-12 | low | debt | English default label in `Dialog`; arbitrary font size in the UI package. | Fixed | fixed |
| D-13 | medium | reliability | Catalog E2E overwrites contact details while design-system E2E screenshots the site. | Restore and isolate | fixed |
| D-14 | medium | verification | Local E2E runs against whatever database the stack uses. | Isolated E2E stack task | deferred |
| D-15 | low-medium | reliability | Fixed 250 ms sleep; axe checks before data loads; Mailpit fetch without timeout. | Deterministic waits | fixed |
| D-16 | low | reliability | Flaky selectors. | Role and translation-key locators | fixed |
| D-17 | low | reliability | Every spec logs in; login throttle can trip. | Reused authenticated state | fixed |
| D-18 | low | limitation | Logout does not reach other tabs. | BroadcastChannel | fixed |

## E — Infrastructure, tooling, CI, production readiness

| ID | Sev | Class | Evidence / root cause | Correction | Status |
|---|---|---|---|---|---|
| E-1 | high | reliability | The media sweep deletes every object its database does not reference, even when the server points at a restored, empty or verification database. | Sweep off unless enabled; refuses mass deletion | fixed |
| E-2 | high | verification | Restore only targets the development database; never verified. | Verified restore into a disposable database | fixed |
| E-3 | medium | security | Dumps written with default permissions. | Owner-only | fixed |
| E-4 | medium | verification | Garage backup and recovery are prose only. | Scripted and tested on isolated resources | fixed |
| E-5 | medium | defect | `infra:plan` reports a replacement as "already exists". | Replacements reported; volume and network deletes refused | fixed |
| E-6 | medium | reliability | Documented Garage reconciliation bypasses the wrapper safeguards. | Wrapper action | fixed |
| E-7 | medium | reliability | Data volumes lack `prevent_destroy`. | Added | fixed |
| E-8 | medium | reliability | Images pinned by tag, not digest. | Evaluated | documented |
| E-9 | low | reliability | Native Caddy routes do not resolve on Linux; secrets visible via `docker inspect`. | Documented | deferred |
| E-10 | medium | verification | sqlx-cli unmanaged (machine-specific path). | Pinned via mise; prerequisite check | fixed |
| E-11 | low-medium | reliability | `DATABASE_URL` handling differs between tasks. | Target printed; explicit choice | fixed |
| E-12 | low | verification | No local task mirrors CI. | `task verify` | fixed |
| E-13 | — | — | Exit codes and credential handling sound. | — | n/a |
| E-14 | medium | reliability | Rust toolchain unpinned (`stable`). | Pinned | fixed |
| E-15 | medium | verification | No advisory, licence or source checks. | `cargo deny` locally and in CI. Two informational advisories (chrono, humantime) are ignored with chains, risk, blocker and review date in `docs/security/dependency-advisories.md` | fixed |
| E-16 | low | verification | No Windows CI; no `buf breaking`. | Evaluated | deferred |
| E-17 | medium | defect | `RUST_LOG` ignored (no `env-filter`). | `EnvFilter` | fixed |
| E-18 | medium | reliability | Health is static; a misconfigured server reports healthy. | `/api/readyz` and gRPC health from real checks | fixed |
| E-19 | low-medium | reliability | Public URL falls back to localhost on any host. | Required in production mode | fixed |
| E-20 | low | reliability | No HTTP timeout or concurrency limit, no `statement_timeout`, no shutdown deadline. | Added | fixed |
| E-21 | low | debt | Nine placeholder module crates, `messaging`, `transport-http`, empty `packages/rpc`, unused Biome. | Removed | fixed |
| E-22 | low | debt | No workspace dependency inheritance; duplicate versions. | `[workspace.dependencies]` | deferred |

## Deferred items and why

- **C-7 (slug history and 301):** this is new routing behaviour, not a stabilisation fix. Changing a live slug is rare and needs `catalog.products.publish`.
- **C-9 (JPEG encoder) and C-12 (medium rendition):** there is no representative set of real product photographs to measure size and quality against. `media_peak` accepts photo files for that measurement.
- **D-14 (isolated E2E stack task):** E2E runs use the dedicated `vietstar_e2e` database through a local script. Making that a repository task needs a credential-handling design for the E2E administrator.
- **E-9:** native Caddy routes do not resolve on Linux hosts, and secrets are visible through `docker inspect`. Both belong to the future production deployment design.
- **E-16 (Windows CI, `buf breaking`):** there is no published API consumer yet, and a Windows runner doubles CI time.
- **E-22 (workspace dependency inheritance):** a mechanical edit of every manifest with no behaviour change. The duplicate crate versions come from upstream crates (`cargo deny` reports them as warnings).

## Owner decisions and closure (2026-12-12)

- **Garage container replacement: done with owner approval.**
  - The server and worker were stopped first.
  - A fresh backup of 52 objects was restored into disposable volumes and verified before the change.
  - The replacement went through `task infra:replace`, and no volume was touched.
  - Afterwards `task infra:plan` reports no changes, `task infra:smoke` passes, and all 52 live objects match the backup manifest by key, size and SHA-256.
- **Unmaintained-crate advisories: external blocker, documented.**
  - Both are informational and required by `object_store` 0.14.2, the newest release. humantime has no direct use.
  - Moving our own chrono use to `time` was evaluated and deferred. It would not remove either advisory, it would add five crates, and it would need RFC 3339 adapters to keep stored receipts and cursors readable.
  - Details and the 2027-03-12 review date: `docs/security/dependency-advisories.md`.
- **Backups: sealed and verified; deleting the plaintext copies is an owner decision.**
  - Never committed: `/backups/` is Git-ignored, and `git log --all` contains no backup, dump, state or key file.
  - Every backup is sealed with age 1.4.0 (`task backup:seal`). The identity sits outside the repository at `~/.config/vietstar-one/`, owner-only. It needs an offline copy.
  - Every sealed file was opened into an isolated directory and is byte-identical to its plaintext original.
  - The Garage set taken before the replacement restored 52/52 objects on disposable volumes.
  - A fresh database dump went through dump → seal → open → `db:restore:verify` with identical migrations (11), data (19 tables, 69 rows) and schema. The disposable database was dropped and the decrypted copies deleted.
  - The plaintext originals remain in `backups/` until the owner deletes them.
  - Encryption and retention policy: `docs/infrastructure/backup-and-recovery.md`.
- **Garage snapshots: two exist, not three as reported earlier.**
  - Garage keeps the two newest metadata snapshots and deletes older ones itself. At 16:27:42 the backup taken before the replacement rotated out the oldest snapshot. No snapshot was deleted manually.
  - The remaining `2026-12-12T13:48:37Z` and `2026-12-12T16:27:42Z` are each preserved in a sealed backup (`garage-20261212`, `garage-pre-replace`).
  - Policy: no manual deletion; durable retention lives in the sealed backups.

## Performance baseline (measured 2026-12-12, local Windows 11 workstation)

All figures are measurements. Where no earlier measurement exists, only the current value is given.

**Web bundle** (`bun run build`, raw / gzip -9)

| | Before | After |
|---|---|---|
| Initial JavaScript, public website | 938,257 / 282,055 B | 615,973 / 191,965 B |
| CSS | 65,482 / 18,457 B | 65,953 / 18,386 B |
| All JS and CSS | 1,175,993 / 364,476 B | 1,108,739 / 357,498 B |

`bun run check:bundle` enforces a 212,000 B gzip budget and keeps staff-only code off the public entry, in `task verify:web` and in CI.

**Photograph processing** (`cargo run --release -p vietstar-catalog --example media_peak`; synthetic sources, identical output before and after)

| Source | Peak heap before → after | Time before → after |
|---|---|---|
| 8000×6000 RGB | 426 → 289 MiB | 1760 → 764 ms |
| 8000×6000 RGBA | 503 → 320 MiB | 1703 → 1060 ms |
| 4000×3000 RGB | 147 → 113 MiB | 386 → 253 ms |

**HTTP latency.** Debug build of the server against the E2E database (30 products), 60 sequential requests each over loopback:

| Endpoint | p50 | p95 |
|---|---|---|
| `/api/healthz` | 1.1 ms | 15.9 ms |
| `/api/readyz` (database round trip) | 2.7 ms | 18.0 ms |
| Home page document data | 4.1 ms | 4.9 ms |
| Catalog page | 4.0 ms | 21.3 ms |
| Catalog search (`q=may pha`) | 4.3 ms | 21.9 ms |
| Sitemap index / pages file | 2.8 / 2.7 ms | 3.2 / 3.3 ms |

**Search at scale.** Accent-insensitive search through the trigram index over 100,000 products took 5.9 ms (`search_uses_the_trigram_index`).

**Memory, idle**

| Process | Memory |
|---|---|
| Server, debug build | 36.7 MiB working set, 11.8 MiB private |
| PostgreSQL | 179 MiB of its 384 MiB limit |
| Garage | 81 MiB of 192 MiB |
| Mailpit | 56 MiB of 128 MiB |
| Caddy | 15 MiB of 64 MiB |

**Backup and restore** (infra verification runs)

- Database backup of 58 KiB: 0.7 s. Restore into a disposable database: 0.2 s; full verification: 2.0 s.
- Garage backup of 28 objects (675 KiB): 8.8 s. Restore and verification on isolated volumes: 3.9 s.

**End-to-end suite.** Three consecutive full runs passed 18/18, taking 72 s, 70 s and 71 s. No run had a retry or a flaky result.

**Not measured:** release-build server latency and startup time, and upload latency through the browser. Release builds are used only for the photograph measurements.
