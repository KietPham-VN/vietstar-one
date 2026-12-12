use axum::{Router, routing::get};
use std::{error::Error, io, net::SocketAddr};
use tokio::{net::TcpListener, sync::watch};

mod catalog_config;
mod identity_config;
mod media;
mod website;

type ServerError = Box<dyn Error + Send + Sync>;

#[tokio::main]
async fn main() -> Result<(), ServerError> {
    tracing_subscriber::fmt::init();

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
    let grpc = TcpListener::bind(address("VIETSTAR_GRPC_ADDR", 50051)?).await?;
    let http = TcpListener::bind(address("VIETSTAR_HTTP_ADDR", 8000)?).await?;
    tracing::info!(grpc = %grpc.local_addr()?, http = %http.local_addr()?, "Vietstar One listening");

    let identity = identity_config::identity(grpc.local_addr()?).await?;
    let mut http_routes = Router::new().route("/api/healthz", get(|| async { "ok" }));
    let (identity, catalog) = match identity {
        Some((auth, pool)) => {
            let catalog = catalog_config::catalog(pool)?;
            http_routes = http_routes
                .merge(media::router(catalog.clone(), auth.clone()))
                .merge(website::router(catalog.clone(), website::config()?)?);
            spawn_media_sweep(catalog.clone());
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

    Ok(())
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
