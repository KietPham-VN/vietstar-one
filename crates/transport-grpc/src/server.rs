//! The public gRPC listener: what it refuses to start with, the health
//! report, the layers in their required order and the services.

use crate::{
    APP_DESCRIPTOR, admission,
    catalog::{
        self, CatalogServices,
        v1::{
            product_service_server::ProductServiceServer,
            public_catalog_service_server::PublicCatalogServiceServer,
            site_settings_service_server::SiteSettingsServiceServer,
        },
    },
    detach,
    identity::v1::{
        audit_service_server::AuditServiceServer, auth_service_server::AuthServiceServer,
        permission_service_server::PermissionServiceServer, role_service_server::RoleServiceServer,
        session_service_server::SessionServiceServer, user_service_server::UserServiceServer,
    },
    system::v1::{
        PingRequest, PingResponse,
        system_service_server::{SystemService, SystemServiceServer},
    },
    web_security::{self, Authenticator, CookieMode},
};
use std::{error::Error, future::Future, io, time::Duration};
use tokio::net::TcpListener;
use tokio_stream::wrappers::TcpListenerStream;
use tonic::{Request, Response, Status, transport::Server};
use tonic_health::server::HealthReporter;
use tonic_reflection::server::v1::{ServerReflection, ServerReflectionServer};
use tonic_web::GrpcWebLayer;

/// Identity request bodies are small; larger messages are refused before decoding.
const MAX_IDENTITY_MESSAGE_BYTES: usize = 64 * 1024;
const REQUEST_TIMEOUT: Duration = Duration::from_secs(30);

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
    /// Catalog services; they need the identity services for staff calls.
    pub catalog: Option<std::sync::Arc<vietstar_catalog::Catalog>>,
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
            catalog: None,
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
    let reflection = reflection(options.reflection, loopback)?;
    if let Some(identity) = &options.identity
        && identity.web().cookie_mode() == CookieMode::InsecureLoopbackDevelopment
        && !loopback
    {
        return Err(invalid_input(
            "insecure development cookies require a loopback listener",
        ));
    }
    let catalog = match (&options.identity, options.catalog) {
        (Some(auth), Some(catalog)) => Some(CatalogServices::new(auth.clone(), catalog)),
        (None, Some(_)) => {
            return Err(invalid_input(
                "catalog services require the identity services",
            ));
        }
        _ => None,
    };
    let (health_reporter, health) = tonic_health::server::health_reporter();
    report_serving(
        &health_reporter,
        options.identity.is_some(),
        catalog.is_some(),
    )
    .await;
    macro_rules! catalog_service {
        ($server:ident, $limit:expr) => {
            catalog.clone().map(|service| {
                $server::new(service)
                    .max_decoding_message_size($limit)
                    .max_encoding_message_size(4 * 1024 * 1024)
            })
        };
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
        // Body limits and upload admission run before any message is buffered.
        .layer(admission::AdmissionLayer::new(
            catalog::MAX_UPLOAD_MESSAGE_BYTES,
            identity.clone(),
        ))
        .layer(GrpcWebLayer::new())
        .layer(detach::DetachLayer::new(detach::MAX_RUNNING_HANDLERS))
        .add_service(SystemServiceServer::new(System))
        .add_service(health)
        .add_optional_service(reflection)
        .add_optional_service(identity_service!(AuthServiceServer))
        .add_optional_service(identity_service!(SessionServiceServer))
        .add_optional_service(identity_service!(UserServiceServer))
        .add_optional_service(identity_service!(RoleServiceServer))
        .add_optional_service(identity_service!(PermissionServiceServer))
        .add_optional_service(identity_service!(AuditServiceServer))
        .add_optional_service(catalog_service!(
            PublicCatalogServiceServer,
            MAX_IDENTITY_MESSAGE_BYTES
        ))
        .add_optional_service(catalog_service!(
            ProductServiceServer,
            catalog::MAX_UPLOAD_MESSAGE_BYTES
        ))
        .add_optional_service(catalog_service!(
            SiteSettingsServiceServer,
            MAX_IDENTITY_MESSAGE_BYTES
        ))
        .serve_with_incoming_shutdown(TcpListenerStream::new(listener), shutdown)
        .await?;
    Ok(())
}

fn invalid_input(message: &'static str) -> Box<dyn Error + Send + Sync> {
    io::Error::new(io::ErrorKind::InvalidInput, message).into()
}

/// Server reflection, which lists every service; loopback listeners only.
fn reflection(
    enabled: bool,
    loopback: bool,
) -> Result<Option<ServerReflectionServer<impl ServerReflection>>, Box<dyn Error + Send + Sync>> {
    if !enabled {
        return Ok(None);
    }
    if !loopback {
        return Err(invalid_input(
            "gRPC reflection requires a loopback listener",
        ));
    }
    Ok(Some(
        tonic_reflection::server::Builder::configure()
            .register_encoded_file_descriptor_set(APP_DESCRIPTOR)
            .register_encoded_file_descriptor_set(tonic_health::pb::FILE_DESCRIPTOR_SET)
            .build_v1()?,
    ))
}

/// Marks every service the listener will route as serving.
async fn report_serving(reporter: &HealthReporter, identity: bool, catalog: bool) {
    reporter.set_serving::<SystemServiceServer<System>>().await;
    if identity {
        reporter
            .set_serving::<AuthServiceServer<Authenticator>>()
            .await;
        reporter
            .set_serving::<SessionServiceServer<Authenticator>>()
            .await;
        reporter
            .set_serving::<UserServiceServer<Authenticator>>()
            .await;
        reporter
            .set_serving::<RoleServiceServer<Authenticator>>()
            .await;
        reporter
            .set_serving::<PermissionServiceServer<Authenticator>>()
            .await;
        reporter
            .set_serving::<AuditServiceServer<Authenticator>>()
            .await;
    }
    if catalog {
        reporter
            .set_serving::<PublicCatalogServiceServer<CatalogServices>>()
            .await;
        reporter
            .set_serving::<ProductServiceServer<CatalogServices>>()
            .await;
        reporter
            .set_serving::<SiteSettingsServiceServer<CatalogServices>>()
            .await;
    }
}
