//! Runs every RPC handler to completion, even when the caller goes away.
//!
//! Hyper drops a handler's future when the client disconnects (a browser
//! navigating away aborts its fetch) and the request timeout drops it when
//! the deadline passes. A handler dropped at an `await` stops wherever it
//! was: between a committed transaction and the email or object cleanup that
//! must follow it, or in the middle of `COMMIT`. In the latter case SQLx still
//! counts the transaction as open, queues a `ROLLBACK` for the connection's
//! next use, and PostgreSQL answers "there is no transaction in progress".
//!
//! This layer spawns each handler on its own task, so a unit of work always
//! finishes its transaction and the steps after it. The caller still gets
//! its timeout or disconnect immediately. A semaphore bounds how many
//! handlers can run at once, including handlers whose callers have left, so
//! abandoned requests cannot pile up without limit.

use std::{
    future::Future,
    pin::Pin,
    sync::Arc,
    task::{Context, Poll},
};
use tokio::sync::Semaphore;

/// Handlers that may run at once, abandoned ones included.
pub(crate) const MAX_RUNNING_HANDLERS: usize = 512;

#[derive(Clone)]
pub(crate) struct DetachLayer {
    permits: Arc<Semaphore>,
}

impl DetachLayer {
    pub(crate) fn new(limit: usize) -> Self {
        Self {
            permits: Arc::new(Semaphore::new(limit)),
        }
    }
}

impl<S> tower::Layer<S> for DetachLayer {
    type Service = Detach<S>;

    fn layer(&self, inner: S) -> Self::Service {
        Detach {
            inner,
            permits: self.permits.clone(),
        }
    }
}

#[derive(Clone)]
pub(crate) struct Detach<S> {
    inner: S,
    permits: Arc<Semaphore>,
}

type BoxFuture<T> = Pin<Box<dyn Future<Output = T> + Send>>;

impl<S, R> tower::Service<R> for Detach<S>
where
    S: tower::Service<R>,
    S::Future: Send + 'static,
    S::Response: Send + 'static,
    S::Error: Send + 'static,
{
    type Response = S::Response;
    type Error = S::Error;
    type Future = BoxFuture<Result<S::Response, S::Error>>;

    fn poll_ready(&mut self, cx: &mut Context<'_>) -> Poll<Result<(), Self::Error>> {
        self.inner.poll_ready(cx)
    }

    fn call(&mut self, request: R) -> Self::Future {
        let handler = self.inner.call(request);
        let permits = self.permits.clone();
        Box::pin(async move {
            // The semaphore is never closed, so acquisition only waits.
            let permit = permits.acquire_owned().await;
            let task = tokio::spawn(async move {
                let _permit = permit;
                handler.await
            });
            match task.await {
                Ok(result) => result,
                Err(error) => std::panic::resume_unwind(error.into_panic()),
            }
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::{
        convert::Infallible,
        sync::atomic::{AtomicBool, AtomicUsize, Ordering},
        time::Duration,
    };
    use tower::{Layer, Service};

    /// The regression: a request dropped mid-handler must still complete its
    /// unit of work instead of stopping at the next `await`.
    #[tokio::test]
    async fn a_dropped_request_still_finishes_its_handler() {
        let finished = Arc::new(AtomicBool::new(false));
        let flag = finished.clone();
        let inner = tower::service_fn(move |(): ()| {
            let flag = flag.clone();
            async move {
                tokio::time::sleep(Duration::from_millis(50)).await;
                flag.store(true, Ordering::SeqCst);
                Ok::<_, Infallible>(())
            }
        });
        let mut service = DetachLayer::new(4).layer(inner);
        let call = service.call(());
        // The caller gives up long before the handler is done.
        assert!(
            tokio::time::timeout(Duration::from_millis(5), call)
                .await
                .is_err()
        );
        tokio::time::sleep(Duration::from_millis(200)).await;
        assert!(finished.load(Ordering::SeqCst));
    }

    #[tokio::test]
    async fn abandoned_handlers_count_against_the_limit() {
        let running = Arc::new(AtomicUsize::new(0));
        let peak = Arc::new(AtomicUsize::new(0));
        let (counter, high) = (running.clone(), peak.clone());
        let inner = tower::service_fn(move |(): ()| {
            let (counter, high) = (counter.clone(), high.clone());
            async move {
                let now = counter.fetch_add(1, Ordering::SeqCst) + 1;
                high.fetch_max(now, Ordering::SeqCst);
                tokio::time::sleep(Duration::from_millis(30)).await;
                counter.fetch_sub(1, Ordering::SeqCst);
                Ok::<_, Infallible>(())
            }
        });
        let mut service = DetachLayer::new(2).layer(inner);
        let calls: Vec<_> = (0..6).map(|_| service.call(())).collect();
        // Start all six, then abandon them; the layer must still run at most two at once.
        for call in calls {
            tokio::spawn(async move {
                let _ = tokio::time::timeout(Duration::from_millis(1), call).await;
            });
        }
        tokio::time::sleep(Duration::from_millis(50)).await;
        let waiting = tokio::spawn({
            let mut service = service.clone();
            async move { service.call(()).await }
        });
        assert!(waiting.await.is_ok());
        assert!(peak.load(Ordering::SeqCst) <= 2);
    }

    #[tokio::test]
    async fn handler_results_reach_the_caller() {
        let inner = tower::service_fn(|value: u32| async move { Ok::<_, Infallible>(value * 2) });
        let mut service = DetachLayer::new(1).layer(inner);
        assert_eq!(service.call(21).await, Ok(42));
    }
}
