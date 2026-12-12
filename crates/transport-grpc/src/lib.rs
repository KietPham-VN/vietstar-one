use std::future::Future;
use tokio::net::TcpListener;
use tokio_stream::wrappers::TcpListenerStream;
use tonic::{Request, Response, Status, transport::Server};
use tonic_web::GrpcWebLayer;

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
    shutdown: impl Future<Output = ()> + Send,
) -> Result<(), tonic::transport::Error> {
    Server::builder()
        .accept_http1(true)
        .layer(GrpcWebLayer::new())
        .add_service(SystemServiceServer::new(System))
        .serve_with_incoming_shutdown(TcpListenerStream::new(listener), shutdown)
        .await
}
