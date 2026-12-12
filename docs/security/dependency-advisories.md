# Dependency advisories

`cargo deny --locked check` (CI job `supply-chain`, `task verify:deps`) fails on any vulnerable, unsound, unmaintained or yanked crate unless `deny.toml` lists an exception. This page records every exception. Each entry gives the exact dependency chain, the risk, what blocks removing it, and a review date.

## RUSTSEC-2026-0543: chrono is unmaintained

- **Advisory:** informational `unmaintained`, published 2026-09-14. All versions are affected and there is no patched release. No vulnerability is reported. The recommended alternatives are `jiff` and `time`. The locked version is chrono 0.4.46, the newest release.
- **Chains** (`cargo tree -i chrono -e normal`):
  - **Transitive, unconditional:** `object_store 0.14.2` (`chrono` with `clock`) → `vietstar-catalog`, `vietstar-server`.
  - **Transitive, opt-in:** `sqlx-core` / `sqlx-postgres 0.9.1`, through our `chrono` SQLx feature.
  - **Direct:** `vietstar-shared-kernel` (`Timestamp = DateTime<Utc>`), `vietstar-database`, `vietstar-outbox`, `vietstar-identity`, `vietstar-catalog`, `vietstar-transport-grpc` and `vietstar-server`, plus `vietstar-foundation-tests` in tests.
- **How we use it.** Timestamps are UTC throughout. PostgreSQL computes session, reset-link and lease deadlines with `clock_timestamp()`. In Rust, chrono provides:
  - the `TIMESTAMPTZ` carrier type;
  - `Utc::now()`, for audit and event `occurred_at`;
  - small additions (grant expiry ceiling, media-sweep cutoff);
  - Protobuf `Timestamp` conversion;
  - the sitemap `lastmod` format;
  - serde for stored idempotency receipts and pagination cursors.

  No time zone, parsing of user input or locale code is involved.
- **Risk.** Low. The code we use is mature and has no known defect. The risk is that a future defect would get no upstream fix.
- **Evaluation of moving our code to `time` (2026-12-12).**
  - **Technically feasible.** SQLx 0.9 maps `TIMESTAMPTZ` to `time::OffsetDateTime`, and Protobuf conversion is direct.
  - **Deferred, because it does not remove the advisory.** `object_store` still requires chrono unconditionally and returns `DateTime<Utc>` in `ObjectMeta`, which the media sweep reads.
  - **It would add five crates** (`time`, `time-core`, `deranged`, `num-conv`, `powerfmt`) while chrono stays.
  - **It is not serialisation-compatible by default.** `time`'s default serde format is not RFC 3339. Stored idempotency receipts and client-held pagination cursors (`KeysetCursor<Timestamp, _>`) would need an explicit RFC 3339 adapter on about 40 fields and a wrapper for generic cursor keys, or old receipts would stop deserialising.
  - **Prefer `time` when this is done.** It is the smaller dependency and is supported by SQLx.
- **Blocker.** An `object_store` release that no longer depends on chrono, or makes it optional. When that exists:
  1. Migrate our crates to `time` in one change, with RFC 3339 serde adapters and a test that decodes receipts and cursors written by chrono.
  2. Switch the SQLx feature from `chrono` to `time`.
  3. Remove both `deny.toml` entries.
- **Review:** 2027-03-12, or at any `object_store` or SQLx upgrade.

## RUSTSEC-2026-0542: humantime is unmaintained

- **Advisory:** informational `unmaintained`, published 2026-09-14 alongside the chrono advisory. All versions are affected and there is no patched release. The locked version is humantime 2.4.0.
- **Chain:** `humantime 2.4.0` → `object_store 0.14.2` → `vietstar-catalog`, `vietstar-server`. There is no direct use. `object_store` uses it only to parse and format duration strings in its client configuration (`config.rs`). Our code passes durations as `std::time::Duration` values, never as strings.
- **Risk:** very low. The code path parses only configuration strings, and none of those strings comes from a user.
- **Blocker:** `object_store` replacing humantime. Nothing to change on our side.
- **Review:** 2027-03-12, together with the chrono entry.

## Procedure

Before an exception is added or removed:

1. Run `cargo tree -i <crate> -e normal` and `cargo deny --locked check advisories`.
2. Record the chain, risk, blocker and review date here.
3. Reference this page from the `deny.toml` entry.

Remove an exception as soon as `cargo tree -i <crate>` no longer finds the crate.
