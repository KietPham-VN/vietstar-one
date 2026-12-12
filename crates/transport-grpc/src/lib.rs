use std::{error::Error, future::Future, io, time::Duration};
use tokio::net::TcpListener;
use tokio_stream::wrappers::TcpListenerStream;
use tonic::{Request, Response, Status, transport::Server};
use tonic_web::GrpcWebLayer;

mod application_status;
mod identity_services;
mod web_security;
pub use application_status::application_status;
pub use web_security::{
    Authenticator, CSRF_HEADER, CookieMode, DEVELOPMENT_COOKIE, SECURE_COOKIE, Transport,
    WebSecurity, WebSecurityError,
};

/// Identity request bodies are small; larger messages are refused before decoding.
const MAX_IDENTITY_MESSAGE_BYTES: usize = 64 * 1024;
const REQUEST_TIMEOUT: Duration = Duration::from_secs(30);

const APP_DESCRIPTOR: &[u8] = tonic::include_file_descriptor_set!("vietstar_descriptor");

pub mod system {
    pub mod v1 {
        tonic::include_proto!("vietstar.system.v1");
    }
}

pub mod identity {
    pub mod v1 {
        tonic::include_proto!("vietstar.identity.v1");
    }
}

use identity::v1::{
    audit_service_server::AuditServiceServer, auth_service_server::AuthServiceServer,
    permission_service_server::PermissionServiceServer, role_service_server::RoleServiceServer,
    session_service_server::SessionServiceServer, user_service_server::UserServiceServer,
};

use system::v1::{
    PingRequest, PingResponse,
    system_service_server::{SystemService, SystemServiceServer},
};

struct System;

#[tonic::async_trait]
impl SystemService for System {
    async fn ping(&self, _: Request<PingRequest>) -> Result<Response<PingResponse>, Status> {
        Ok(Response::new(PingResponse {
            message: "pong".into(),
            version: env!("CARGO_PKG_VERSION").into(),
        }))
    }
}

/// Options for the public gRPC listener.
#[derive(Default)]
pub struct ServeOptions {
    /// Server reflection; loopback listeners only.
    pub reflection: bool,
    /// Identity services; omitted when the server runs without a database.
    pub identity: Option<Authenticator>,
}

pub async fn serve(
    listener: TcpListener,
    enable_reflection: bool,
    shutdown: impl Future<Output = ()> + Send,
) -> Result<(), Box<dyn Error + Send + Sync>> {
    serve_with(
        listener,
        ServeOptions {
            reflection: enable_reflection,
            identity: None,
        },
        shutdown,
    )
    .await
}

pub async fn serve_with(
    listener: TcpListener,
    options: ServeOptions,
    shutdown: impl Future<Output = ()> + Send,
) -> Result<(), Box<dyn Error + Send + Sync>> {
    let loopback = listener.local_addr()?.ip().is_loopback();
    let reflection = if options.reflection {
        if !loopback {
            return Err(io::Error::new(
                io::ErrorKind::InvalidInput,
                "gRPC reflection requires a loopback listener",
            )
            .into());
        }
        Some(
            tonic_reflection::server::Builder::configure()
                .register_encoded_file_descriptor_set(APP_DESCRIPTOR)
                .register_encoded_file_descriptor_set(tonic_health::pb::FILE_DESCRIPTOR_SET)
                .build_v1()?,
        )
    } else {
        None
    };
    if let Some(identity) = &options.identity
        && identity.web().cookie_mode() == CookieMode::InsecureLoopbackDevelopment
        && !loopback
    {
        return Err(io::Error::new(
            io::ErrorKind::InvalidInput,
            "insecure development cookies require a loopback listener",
        )
        .into());
    }
    let (health_reporter, health) = tonic_health::server::health_reporter();
    health_reporter
        .set_serving::<SystemServiceServer<System>>()
        .await;
    if options.identity.is_some() {
        health_reporter
            .set_serving::<AuthServiceServer<Authenticator>>()
            .await;
        health_reporter
            .set_serving::<SessionServiceServer<Authenticator>>()
            .await;
        health_reporter
            .set_serving::<UserServiceServer<Authenticator>>()
            .await;
        health_reporter
            .set_serving::<RoleServiceServer<Authenticator>>()
            .await;
        health_reporter
            .set_serving::<PermissionServiceServer<Authenticator>>()
            .await;
        health_reporter
            .set_serving::<AuditServiceServer<Authenticator>>()
            .await;
    }
    let identity = options.identity;
    macro_rules! identity_service {
        ($server:ident) => {
            identity.clone().map(|service| {
                $server::new(service)
                    .max_decoding_message_size(MAX_IDENTITY_MESSAGE_BYTES)
                    .max_encoding_message_size(4 * 1024 * 1024)
            })
        };
    }

    // The transport marker must see the request before gRPC-Web translation.
    Server::builder()
        .accept_http1(true)
        .timeout(REQUEST_TIMEOUT)
        .layer(web_security::TransportMarkerLayer)
        .layer(GrpcWebLayer::new())
        .add_service(SystemServiceServer::new(System))
        .add_service(health)
        .add_optional_service(reflection)
        .add_optional_service(identity_service!(AuthServiceServer))
        .add_optional_service(identity_service!(SessionServiceServer))
        .add_optional_service(identity_service!(UserServiceServer))
        .add_optional_service(identity_service!(RoleServiceServer))
        .add_optional_service(identity_service!(PermissionServiceServer))
        .add_optional_service(identity_service!(AuditServiceServer))
        .serve_with_incoming_shutdown(TcpListenerStream::new(listener), shutdown)
        .await?;
    Ok(())
}
