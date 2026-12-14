//! The gRPC listener against PostgreSQL: one test binary for every
//! database-backed transport test, so the crate links it once.

// The credential RPCs (Login, NativeLogin, ChangePassword, password reset,
// activation) are deprecated in the contract because the .NET candidate
// delegates them to Keycloak. This Rust server still implements them until the
// cutover, so its tests keep exercising them.
#[allow(deprecated)]
mod catalog;
#[allow(deprecated)]
mod identity;
