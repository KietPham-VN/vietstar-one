//! gRPC and gRPC-Web transport: the listener in `server`, one folder per
//! module with its generated protobuf code and services, the web security
//! and admission layers, and the conversions every service shares.

mod admission;
mod application_status;
mod convert;
mod detach;
mod server;
mod web_security;
pub use application_status::application_status;
pub use catalog::{CatalogServices, media_path};
pub use server::{ServeOptions, serve, serve_with};
pub use web_security::{
    Authenticator, CSRF_HEADER, CookieMode, DEVELOPMENT_COOKIE, SECURE_COOKIE, Transport,
    WebSecurity, WebSecurityError,
};

pub(crate) const APP_DESCRIPTOR: &[u8] = tonic::include_file_descriptor_set!("vietstar_descriptor");

pub mod system {
    pub mod v1 {
        tonic::include_proto!("vietstar.system.v1");
    }
}

pub mod identity;

pub mod catalog;
