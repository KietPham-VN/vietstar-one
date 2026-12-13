//! Identity and access management against PostgreSQL. Each test runs in its
//! own database created by the SQLx test harness from the real migrations.

mod authorization;
mod bootstrap;
mod delegation;
mod harness;
mod login_throttle;
mod password_reset;
mod scoped_grants;
mod sessions;
