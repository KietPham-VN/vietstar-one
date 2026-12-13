//! Transactional outbox, inbox and command pipeline against PostgreSQL.

mod failures;
mod harness;
mod leases;
mod ordering;
mod pipeline;
mod projection;
mod registry;
mod retention;
mod support;
