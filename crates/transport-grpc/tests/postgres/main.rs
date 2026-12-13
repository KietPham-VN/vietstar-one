//! The gRPC listener against PostgreSQL: one test binary for every
//! database-backed transport test, so the crate links it once.

mod catalog;
mod identity;
