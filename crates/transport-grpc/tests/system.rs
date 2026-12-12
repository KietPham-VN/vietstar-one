use std::time::Duration;
use tokio::net::TcpListener;
use tokio::sync::oneshot;
use tonic::transport::Endpoint;
use vietstar_transport_grpc::{
    serve,
    system::v1::{PingRequest, system_service_client::SystemServiceClient},
};

#[tokio::test]
async fn native_client_pings_and_server_shuts_down() -> Result<(), Box<dyn std::error::Error>> {
    let listener = TcpListener::bind("127.0.0.1:0").await?;
    let endpoint = Endpoint::from_shared(format!("http://{}", listener.local_addr()?))?
        .connect_timeout(Duration::from_secs(5))
        .timeout(Duration::from_secs(5));
    let (shutdown_tx, shutdown_rx) = oneshot::channel();
    let server = tokio::spawn(serve(listener, async {
        let _ = shutdown_rx.await;
    }));

    let mut client = SystemServiceClient::new(endpoint.connect().await?);
    let response = client.ping(PingRequest {}).await?.into_inner();
    assert_eq!(response.message, "pong");
    assert_eq!(response.version, env!("CARGO_PKG_VERSION"));
    drop(client);

    shutdown_tx.send(()).expect("server must still be running");
    tokio::time::timeout(Duration::from_secs(5), server).await???;
    Ok(())
}
