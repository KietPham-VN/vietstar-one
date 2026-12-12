use axum::{
    Router,
    http::{HeaderValue, StatusCode, header},
    response::{IntoResponse, Response},
    routing::get,
};
use std::{error::Error, io, net::SocketAddr, time::Duration};
use tokio::{net::TcpListener, sync::watch};
use tower_http::timeout::TimeoutLayer;

/// Longest an HTTP request may take, as for gRPC requests.
const HTTP_TIMEOUT: Duration = Duration::from_secs(30);
/// HTTP requests handled at once; more wait for a slot.
const HTTP_CONCURRENCY: usize = 512;

mod catalog_config;
mod identity_config;
mod media;
mod website;

type ServerError = Box<dyn Error + Send + Sync>;

#[tokio::main]
async fn main() -> Result<(), ServerError> {
    // Container health probe: the runtime image has no shell or HTTP client.
    if std::env::args().nth(1).as_deref() == Some("healthcheck") {
        return healthcheck().await;
    }
    tracing_subscriber::fmt()
        .with_env_filter(log_filter())
        .init();

    let enable_reflection = match std::env::var("VIETSTAR_GRPC_REFLECTION").as_deref() {
        Ok("1") => true,
        Ok("0") | Err(std::env::VarError::NotPresent) => false,
        _ => {
            return Err(io::Error::new(
                io::ErrorKind::InvalidInput,
                "VIETSTAR_GRPC_REFLECTION must be 0 or 1",
            )
            .into());
        }
    };
    let environment = identity_config::environment()?;
    // Reflection publishes the whole API surface; development only.
    if enable_reflection && environment.is_production() {
        return Err(io::Error::new(
            io::ErrorKind::InvalidInput,
            "VIETSTAR_GRPC_REFLECTION=1 is refused when VIETSTAR_ENVIRONMENT=production",
        )
        .into());
    }
    let grpc = TcpListener::bind(address("VIETSTAR_GRPC_ADDR", 50051)?).await?;
    let http = TcpListener::bind(address("VIETSTAR_HTTP_ADDR", 8000)?).await?;
    tracing::info!(grpc = %grpc.local_addr()?, http = %http.local_addr()?, "Vietstar One listening");

    let identity = identity_config::identity(grpc.local_addr()?).await?;
    // Liveness: the process answers. Readiness: it can also reach its database.
    let ready_pool = identity.as_ref().map(|(_, pool)| pool.clone());
    let mut http_routes = Router::new()
        .route("/api/healthz", get(|| async { "ok" }))
        .route("/api/readyz", get(move || readiness(ready_pool.clone())));
    let mut database = None;
    let (identity, catalog) = match identity {
        Some((auth, pool)) => {
            database = Some(pool.clone());
            let catalog = catalog_config::catalog(pool)?;
            http_routes = http_routes
                .merge(media::router(catalog.clone(), auth.clone()))
                .merge(website::router(
                    catalog.clone(),
                    website::config(environment)?,
                )?);
            if media_sweep_enabled()? {
                spawn_media_sweep(catalog.clone());
            }
            (Some(auth), Some(catalog))
        }
        None => (None, None),
    };
    let (shutdown_tx, shutdown_rx) = watch::channel(false);
    let grpc_shutdown = shutdown_rx.clone();

    tokio::try_join!(
        async {
            vietstar_transport_grpc::serve_with(
                grpc,
                vietstar_transport_grpc::ServeOptions {
                    reflection: enable_reflection,
                    identity,
                    catalog,
                },
                wait_for_shutdown(grpc_shutdown),
            )
            .await?;
            Ok::<(), ServerError>(())
        },
        async {
            let http_routes = http_routes
                .layer(TimeoutLayer::with_status_code(
                    StatusCode::REQUEST_TIMEOUT,
                    HTTP_TIMEOUT,
                ))
                .layer(tower::limit::GlobalConcurrencyLimitLayer::new(
                    HTTP_CONCURRENCY,
                ));
            axum::serve(http, http_routes)
                .with_graceful_shutdown(wait_for_shutdown(shutdown_rx))
                .await?;
            Ok::<(), ServerError>(())
        },
        async {
            shutdown_signal().await?;
            shutdown_tx.send_replace(true);
            Ok::<(), ServerError>(())
        },
    )?;

    if let Some(pool) = database {
        pool.close().await;
    }
    tracing::info!("Vietstar One stopped");
    Ok(())
}

async fn readiness(pool: Option<sqlx::PgPool>) -> Response {
    let ready = match &pool {
        Some(pool) => matches!(
            tokio::time::timeout(
                Duration::from_secs(2),
                sqlx::query("SELECT 1").execute(pool)
            )
            .await,
            Ok(Ok(_))
        ),
        None => false,
    };
    let (status, body) = match (ready, pool.is_some()) {
        (true, _) => (StatusCode::OK, "ready"),
        (false, true) => (StatusCode::SERVICE_UNAVAILABLE, "database unavailable"),
        (false, false) => (StatusCode::SERVICE_UNAVAILABLE, "database not configured"),
    };
    (
        status,
        [(header::CACHE_CONTROL, HeaderValue::from_static("no-store"))],
        body,
    )
        .into_response()
}

/// The orphan sweep deletes objects its database does not reference, so it
/// runs only where enabled: on the deployment whose database is the
/// authoritative one, never on a server pointed at a restored, verification
/// or empty database that shares the bucket.
fn media_sweep_enabled() -> Result<bool, ServerError> {
    match std::env::var("VIETSTAR_MEDIA_SWEEP").as_deref() {
        Ok("1") => Ok(true),
        Ok("0") | Err(std::env::VarError::NotPresent) => {
            tracing::info!("catalog media sweep disabled; set VIETSTAR_MEDIA_SWEEP=1 to enable it");
            Ok(false)
        }
        _ => Err(io::Error::new(
            io::ErrorKind::InvalidInput,
            "VIETSTAR_MEDIA_SWEEP must be 0 or 1",
        )
        .into()),
    }
}

/// Removes unreferenced photograph objects shortly after start and then
/// every six hours. Failures are logged and retried at the next run.
fn spawn_media_sweep(catalog: std::sync::Arc<vietstar_catalog::Catalog>) {
    tokio::spawn(async move {
        let mut interval = tokio::time::interval_at(
            tokio::time::Instant::now() + std::time::Duration::from_secs(5 * 60),
            std::time::Duration::from_secs(6 * 60 * 60),
        );
        interval.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Delay);
        loop {
            interval.tick().await;
            match catalog
                .sweep_orphaned_media(vietstar_catalog::ORPHAN_GRACE)
                .await
            {
                Ok(report) => tracing::debug!(
                    scanned = report.scanned,
                    deleted = report.deleted,
                    expired_intents = report.expired_intents,
                    limited = report.limited,
                    skipped = report.skipped,
                    "catalog media sweep finished"
                ),
                Err(error) => tracing::warn!(error = %error, "catalog media sweep failed"),
            }
        }
    });
}

fn address(variable: &str, port: u16) -> Result<SocketAddr, ServerError> {
    match std::env::var(variable) {
        Ok(value) => value.parse().map_err(|error| {
            io::Error::new(
                io::ErrorKind::InvalidInput,
                format!("Invalid {variable}: {error}"),
            )
            .into()
        }),
        Err(std::env::VarError::NotPresent) => Ok(SocketAddr::from(([127, 0, 0, 1], port))),
        Err(error) => Err(error.into()),
    }
}

/// Exits successfully when `/api/readyz` on this container's HTTP listener
/// answers 200 within three seconds.
async fn healthcheck() -> Result<(), ServerError> {
    use tokio::io::{AsyncReadExt, AsyncWriteExt};
    let port = address("VIETSTAR_HTTP_ADDR", 8000)?.port();
    let probe = async {
        let mut stream = tokio::net::TcpStream::connect(("127.0.0.1", port)).await?;
        stream
            .write_all(b"GET /api/readyz HTTP/1.0\r\nHost: 127.0.0.1\r\nConnection: close\r\n\r\n")
            .await?;
        let mut head = [0u8; 12];
        stream.read_exact(&mut head).await?;
        io::Result::Ok(head)
    };
    let head = tokio::time::timeout(Duration::from_secs(3), probe)
        .await
        .map_err(|_| io::Error::new(io::ErrorKind::TimedOut, "readiness probe timed out"))??;
    if head.starts_with(b"HTTP/1.") && &head[9..12] == b"200" {
        Ok(())
    } else {
        Err(io::Error::other("server is not ready").into())
    }
}

async fn wait_for_shutdown(mut shutdown: watch::Receiver<bool>) {
    let _ = shutdown.wait_for(|value| *value).await;
}

async fn shutdown_signal() -> io::Result<()> {
    #[cfg(unix)]
    {
        let mut terminate =
            tokio::signal::unix::signal(tokio::signal::unix::SignalKind::terminate())?;
        tokio::select! {
            result = tokio::signal::ctrl_c() => result,
            _ = terminate.recv() => Ok(()),
        }
    }
    #[cfg(not(unix))]
    tokio::signal::ctrl_c().await
}

/// `RUST_LOG` directives, `info` when unset or invalid.
fn log_filter() -> tracing_subscriber::EnvFilter {
    tracing_subscriber::EnvFilter::try_from_default_env()
        .unwrap_or_else(|_| tracing_subscriber::EnvFilter::new("info"))
}
