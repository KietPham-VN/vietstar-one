use std::{error::Error, future::Future, io};
use tokio::net::TcpListener;
use tokio_stream::wrappers::TcpListenerStream;
use tonic::{Request, Response, Status, transport::Server};
use tonic_web::GrpcWebLayer;

mod application_status;
pub use application_status::application_status;

const APP_DESCRIPTOR: &[u8] = tonic::include_file_descriptor_set!("vietstar_descriptor");

pub mod system {
    pub mod v1 {
        tonic::include_proto!("vietstar.system.v1");
    }
}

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

pub async fn serve(
    listener: TcpListener,
    enable_reflection: bool,
    shutdown: impl Future<Output = ()> + Send,
) -> Result<(), Box<dyn Error + Send + Sync>> {
    let reflection = if enable_reflection {
        if !listener.local_addr()?.ip().is_loopback() {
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
    let (health_reporter, health) = tonic_health::server::health_reporter();
    health_reporter
        .set_serving::<SystemServiceServer<System>>()
        .await;

    Server::builder()
        .accept_http1(true)
        .layer(GrpcWebLayer::new())
        .add_service(SystemServiceServer::new(System))
        .add_service(health)
        .add_optional_service(reflection)
        .serve_with_incoming_shutdown(TcpListenerStream::new(listener), shutdown)
        .await?;
    Ok(())
}
