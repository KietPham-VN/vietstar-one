//! Catalog commands and queries against PostgreSQL. Each test runs in its own
//! database created by the SQLx test harness from the real migrations, with
//! photographs kept in an in-memory object store.

mod harness;
mod images;
mod media_sweep;
mod permissions;
mod products;
mod search;
