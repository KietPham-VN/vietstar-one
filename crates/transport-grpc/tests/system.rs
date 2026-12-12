use std::time::Duration;
use tokio::net::TcpListener;
use tokio::sync::oneshot;
use tonic::transport::Endpoint;
use tonic_health::pb::{HealthCheckRequest, health_client::HealthClient};
use tonic_reflection::pb::v1::{
    ServerReflectionRequest, server_reflection_client::ServerReflectionClient,
    server_reflection_request::MessageRequest, server_reflection_response::MessageResponse,
};
use vietstar_transport_grpc::{
    serve,
    system::v1::{PingRequest, system_service_client::SystemServiceClient},
};

#[tokio::test]
async fn native_client_pings_and_server_shuts_down()
-> Result<(), Box<dyn std::error::Error + Send + Sync>> {
    let listener = TcpListener::bind("127.0.0.1:0").await?;
    let endpoint = Endpoint::from_shared(format!("http://{}", listener.local_addr()?))?
        .connect_timeout(Duration::from_secs(5))
        .timeout(Duration::from_secs(5));
    let (shutdown_tx, shutdown_rx) = oneshot::channel();
    let server = tokio::spawn(serve(listener, false, async {
        let _ = shutdown_rx.await;
    }));

    let channel = endpoint.connect().await?;
    let mut client = SystemServiceClient::new(channel.clone());
    let response = client.ping(PingRequest {}).await?.into_inner();
    assert_eq!(response.message, "pong");
    assert_eq!(response.version, env!("CARGO_PKG_VERSION"));
    drop(client);
    let mut health = HealthClient::new(channel.clone());
    for service in ["", "vietstar.system.v1.SystemService"] {
        let response = health
            .check(HealthCheckRequest {
                service: service.into(),
            })
            .await?
            .into_inner();
        assert_eq!(
            response.status(),
            tonic_health::pb::health_check_response::ServingStatus::Serving
        );
    }
    let mut reflection = ServerReflectionClient::new(channel);
    let error = reflection
        .server_reflection_info(tokio_stream::iter([list_request()]))
        .await
        .expect_err("reflection must be disabled by default");
    assert_eq!(error.code(), tonic::Code::Unimplemented);
    drop(reflection);
    drop(health);

    shutdown_tx.send(()).expect("server must still be running");
    tokio::time::timeout(Duration::from_secs(5), server).await???;
    Ok(())
}

#[tokio::test]
async fn development_reflection_lists_application_and_health()
-> Result<(), Box<dyn std::error::Error + Send + Sync>> {
    let listener = TcpListener::bind("127.0.0.1:0").await?;
    let endpoint = Endpoint::from_shared(format!("http://{}", listener.local_addr()?))?
        .connect_timeout(Duration::from_secs(5))
        .timeout(Duration::from_secs(5));
    let (shutdown_tx, shutdown_rx) = oneshot::channel();
    let server = tokio::spawn(serve(listener, true, async {
        let _ = shutdown_rx.await;
    }));
    let mut reflection = ServerReflectionClient::new(endpoint.connect().await?);
    let mut events = reflection
        .server_reflection_info(tokio_stream::iter([list_request()]))
        .await?
        .into_inner();
    let event = events
        .message()
        .await?
        .expect("reflection response")
        .message_response;
    let Some(MessageResponse::ListServicesResponse(list)) = event else {
        panic!("expected service listing");
    };
    for name in ["vietstar.system.v1.SystemService", "grpc.health.v1.Health"] {
        assert!(
            list.service.iter().any(|service| service.name == name),
            "missing {name}"
        );
    }
    drop(events);
    drop(reflection);
    shutdown_tx.send(()).expect("server must still be running");
    tokio::time::timeout(Duration::from_secs(5), server).await???;
    Ok(())
}

fn list_request() -> ServerReflectionRequest {
    ServerReflectionRequest {
        host: String::new(),
        message_request: Some(MessageRequest::ListServices(String::new())),
    }
}

#[tokio::test]
async fn reflection_rejects_non_loopback_listeners()
-> Result<(), Box<dyn std::error::Error + Send + Sync>> {
    let listener = TcpListener::bind("0.0.0.0:0").await?;
    let outcome = tokio::time::timeout(
        Duration::from_secs(2),
        serve(listener, true, std::future::pending()),
    )
    .await?;
    let error = outcome.expect_err("public listener must reject reflection");
    assert_eq!(
        error
            .downcast_ref::<std::io::Error>()
            .map(std::io::Error::kind),
        Some(std::io::ErrorKind::InvalidInput),
    );
    Ok(())
}
