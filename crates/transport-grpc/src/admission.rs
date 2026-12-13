//! Request admission before any message is decoded (audit defect D1).
//!
//! Tonic buffers a whole request message before the service runs, and only
//! the service authenticates the caller. The catalog's `ProductService`
//! needs an 11 MiB message limit for image uploads, and that limit applied to
//! every method of the service, so anonymous callers could make the server
//! hold up to 512 × 11 MiB (the detach layer's handler bound) of request
//! bodies; 40 stalled anonymous uploads grew a DEMO server from 10 MiB to
//! 437 MiB.
//!
//! This layer runs first, on the raw HTTP request, and:
//! - gives every method a body limit sized to its real largest message:
//!   the image upload gets the upload limit, every other method 256 KiB
//!   (a product with every text field at its maximum is about 105 KiB);
//!   gRPC-Web text bodies are base64, so their limit grows by 4/3;
//! - refuses a declared `Content-Length` over the limit without reading the
//!   body, and cuts off a streamed body when it passes the limit;
//! - authenticates the session of an upload (Origin, CSRF token and session,
//!   exactly as the service does) before reading any of its body, so
//!   anonymous callers and forged credentials never send upload bodies; the
//!   service authenticates again and authorizes the caller;
//! - admits at most [`MAX_CONCURRENT_UPLOADS`] authenticated uploads at once
//!   and refuses the rest with `RESOURCE_EXHAUSTED`, so upload bodies in
//!   memory stay bounded (4 × 11 MiB).
//!
//! Every other method's body is at most 256 KiB, so the 512 handlers the
//! detach layer admits hold at most 128 MiB of request bodies, and the HTTP
//! request timeout bounds how long a stalled body keeps its slot.
//!
//! Compressed requests need no separate limit: the server enables no request
//! compression, so a `grpc-encoding` other than identity is refused by Tonic.

use crate::web_security::{Authenticator, Csrf, DEVELOPMENT_COOKIE, SECURE_COOKIE};
use http_body_util::{BodyExt as _, LengthLimitError, Limited};
use std::{
    future::Future,
    pin::Pin,
    sync::Arc,
    task::{Context, Poll},
};
use tokio::sync::Semaphore;
use tonic::{Status, body::Body};

/// The only method whose message carries a file.
pub(crate) const UPLOAD_METHOD: &str = "/vietstar.catalog.v1.ProductService/UploadProductImage";
/// gRPC frame header: compression flag and message length.
const FRAME_HEADER: usize = 5;
/// Body limit of every method except the upload (raw bytes, one frame).
pub(crate) const DEFAULT_BODY_LIMIT: usize = 256 * 1024 + FRAME_HEADER;
/// Uploads admitted at once; more are refused, never queued with their bodies.
pub(crate) const MAX_CONCURRENT_UPLOADS: usize = 4;

#[derive(Clone)]
pub(crate) struct AdmissionLayer {
    upload_limit: usize,
    uploads: Arc<Semaphore>,
    /// Authenticates uploads before their body is read. Without it (unit
    /// tests, servers without identity services) only the presence of a
    /// credential is checked.
    auth: Option<Authenticator>,
}

impl AdmissionLayer {
    /// `upload_message_bytes` is the upload method's message limit.
    pub(crate) fn new(upload_message_bytes: usize, auth: Option<Authenticator>) -> Self {
        Self {
            upload_limit: upload_message_bytes + FRAME_HEADER,
            uploads: Arc::new(Semaphore::new(MAX_CONCURRENT_UPLOADS)),
            auth,
        }
    }
}

impl<S> tower::Layer<S> for AdmissionLayer {
    type Service = Admission<S>;

    fn layer(&self, inner: S) -> Self::Service {
        Admission {
            inner,
            layer: self.clone(),
        }
    }
}

#[derive(Clone)]
pub(crate) struct Admission<S> {
    inner: S,
    layer: AdmissionLayer,
}

/// Why a request was refused before its body was read.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Refusal {
    TooLarge,
    NoCredential,
    UploadsBusy,
}

impl Refusal {
    fn status(self) -> Status {
        match self {
            Refusal::TooLarge => Status::resource_exhausted("request message too large"),
            Refusal::NoCredential => Status::unauthenticated("sign in to upload"),
            Refusal::UploadsBusy => {
                Status::resource_exhausted("too many uploads in progress; try again shortly")
            }
        }
    }
}

fn header(headers: &http::HeaderMap, name: impl http::header::AsHeaderName) -> &str {
    headers
        .get(name)
        .and_then(|value| value.to_str().ok())
        .unwrap_or_default()
}

/// Body limit for a request, in raw bytes on the wire.
fn body_limit(path: &str, headers: &http::HeaderMap, upload_limit: usize) -> usize {
    let frame = if path == UPLOAD_METHOD {
        upload_limit
    } else {
        DEFAULT_BODY_LIMIT
    };
    if header(headers, http::header::CONTENT_TYPE).starts_with("application/grpc-web-text") {
        frame.div_ceil(3) * 4
    } else {
        frame
    }
}

/// A session cookie or a bearer token is present: a cheap first filter
/// before the session is looked up.
fn has_credential(headers: &http::HeaderMap) -> bool {
    let cookie = headers
        .get_all(http::header::COOKIE)
        .iter()
        .filter_map(|value| value.to_str().ok())
        .flat_map(|value| value.split(';'))
        .filter_map(|pair| pair.trim().split_once('='))
        .any(|(name, value)| {
            (name == SECURE_COOKIE || name == DEVELOPMENT_COOKIE) && !value.is_empty()
        });
    cookie
        || header(headers, http::header::AUTHORIZATION)
            .strip_prefix("Bearer ")
            .is_some_and(|token| !token.trim().is_empty())
}

fn declared_length(headers: &http::HeaderMap) -> Option<u64> {
    header(headers, http::header::CONTENT_LENGTH).parse().ok()
}

/// A trailers-only gRPC response in the caller's own content type, so
/// gRPC-Web clients read the status from the headers.
fn reply<B: Default>(status: &Status, content_type: &str) -> http::Response<B> {
    let mut response: http::Response<B> = status.clone().into_http();
    if content_type.starts_with("application/grpc")
        && let Ok(value) = http::HeaderValue::from_str(content_type)
    {
        response
            .headers_mut()
            .insert(http::header::CONTENT_TYPE, value);
    }
    response
}

fn refuse<B: Default>(refusal: Refusal, content_type: &str) -> http::Response<B> {
    tracing::debug!(?refusal, "request refused before decoding");
    reply(&refusal.status(), content_type)
}

/// Cuts the body off past `limit`. Tonic reports a body error that carries a
/// `Status` with that status, so the caller sees `RESOURCE_EXHAUSTED`.
fn limited(body: Body, limit: usize) -> Body {
    Body::new(Limited::new(body, limit).map_err(|error| {
        if error.is::<LengthLimitError>() {
            Refusal::TooLarge.status()
        } else {
            Status::from_error(error)
        }
    }))
}

type BoxFuture<T> = Pin<Box<dyn Future<Output = T> + Send>>;

impl<S, ResBody> tower::Service<http::Request<Body>> for Admission<S>
where
    S: tower::Service<http::Request<Body>, Response = http::Response<ResBody>>
        + Clone
        + Send
        + 'static,
    S::Future: Send + 'static,
    S::Error: Send + 'static,
    ResBody: Default + Send + 'static,
{
    type Response = S::Response;
    type Error = S::Error;
    type Future = BoxFuture<Result<S::Response, S::Error>>;

    fn poll_ready(&mut self, cx: &mut Context<'_>) -> Poll<Result<(), Self::Error>> {
        self.inner.poll_ready(cx)
    }

    fn call(&mut self, request: http::Request<Body>) -> Self::Future {
        let (parts, body) = request.into_parts();
        let content_type = header(&parts.headers, http::header::CONTENT_TYPE).to_owned();
        let upload = parts.uri.path() == UPLOAD_METHOD;
        let limit = body_limit(parts.uri.path(), &parts.headers, self.layer.upload_limit);
        if declared_length(&parts.headers).is_some_and(|length| length > limit as u64) {
            return Box::pin(std::future::ready(Ok(refuse(
                Refusal::TooLarge,
                &content_type,
            ))));
        }
        let request = http::Request::from_parts(parts, limited(body, limit));
        if !upload {
            return Box::pin(self.inner.call(request));
        }
        if !has_credential(request.headers()) {
            return Box::pin(std::future::ready(Ok(refuse(
                Refusal::NoCredential,
                &content_type,
            ))));
        }

        // The inner service was readied for this call: keep it and leave a
        // fresh clone for the next call.
        let clone = self.inner.clone();
        let mut inner = std::mem::replace(&mut self.inner, clone);
        let layer = self.layer.clone();
        Box::pin(async move {
            if let Some(auth) = &layer.auth {
                let probe = tonic::Request::from_parts(
                    tonic::metadata::MetadataMap::from_headers(request.headers().clone()),
                    request.extensions().clone(),
                    (),
                );
                if let Err(status) = auth.caller(&probe, Csrf::Required).await {
                    tracing::debug!(code = ?status.code(), "upload refused before its body was read");
                    return Ok(reply(&status, &content_type));
                }
            }
            let Ok(_permit) = layer.uploads.clone().try_acquire_owned() else {
                return Ok(refuse(Refusal::UploadsBusy, &content_type));
            };
            // The upload slot is held until the handler has finished with the body.
            inner.call(request).await
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::convert::Infallible;
    use tower::{Layer, Service, ServiceExt};

    const UPLOAD_MESSAGE: usize = 11 * 1024 * 1024;

    /// Reads the whole body like Tonic does and answers with its size, or
    /// `RESOURCE_EXHAUSTED` when the length limit cut it off.
    fn reader() -> impl tower::Service<
        http::Request<Body>,
        Response = http::Response<Body>,
        Error = Infallible,
        Future = impl Future<Output = Result<http::Response<Body>, Infallible>> + Send,
    > + Clone {
        tower::service_fn(|request: http::Request<Body>| async move {
            Ok(match request.into_body().collect().await {
                Ok(collected) => {
                    let mut response = http::Response::new(Body::empty());
                    response.headers_mut().insert(
                        "x-read",
                        collected.to_bytes().len().to_string().parse().unwrap(),
                    );
                    response
                }
                Err(_) => Status::resource_exhausted("cut off").into_http(),
            })
        })
    }

    fn request(path: &str, bytes: usize, headers: &[(&str, &str)]) -> http::Request<Body> {
        let mut builder =
            http::Request::post(path).header("content-type", "application/grpc-web+proto");
        for (name, value) in headers {
            builder = builder.header(*name, *value);
        }
        builder
            .body(Body::new(http_body_util::Full::new(bytes::Bytes::from(
                vec![0u8; bytes],
            ))))
            .unwrap()
    }

    fn grpc_status<B>(response: &http::Response<B>) -> Option<&str> {
        response
            .headers()
            .get("grpc-status")
            .and_then(|value| value.to_str().ok())
    }

    #[tokio::test]
    async fn ordinary_methods_accept_their_real_messages_and_refuse_larger_ones() {
        let mut service = AdmissionLayer::new(UPLOAD_MESSAGE, None).layer(reader());
        let path = "/vietstar.catalog.v1.ProductService/CreateProduct";
        let fits = service
            .ready()
            .await
            .unwrap()
            .call(request(path, 200 * 1024, &[]))
            .await
            .unwrap();
        assert_eq!(fits.headers()["x-read"], "204800");
        // Declared too large: refused from the headers, body never read.
        let declared = request(path, 0, &[("content-length", "300000")]);
        let refused = service.ready().await.unwrap().call(declared).await.unwrap();
        assert_eq!(grpc_status(&refused), Some("8"));
        assert!(refused.headers().get("x-read").is_none());
        assert_eq!(
            refused.headers()["content-type"],
            "application/grpc-web+proto"
        );
        // Streamed past the limit without a length: cut off while reading.
        let streamed = service
            .ready()
            .await
            .unwrap()
            .call(request(path, 300 * 1024, &[]))
            .await
            .unwrap();
        assert_eq!(grpc_status(&streamed), Some("8"));
    }

    #[tokio::test]
    async fn base64_bodies_get_room_for_the_encoding() {
        let mut service = AdmissionLayer::new(UPLOAD_MESSAGE, None).layer(reader());
        let text = [("content-type", "application/grpc-web-text")];
        let mut request = request(
            "/vietstar.identity.v1.UserService/ListUsers",
            300 * 1024,
            &[],
        );
        request
            .headers_mut()
            .insert("content-type", text[0].1.parse().unwrap());
        let response = service.ready().await.unwrap().call(request).await.unwrap();
        assert_eq!(response.headers()["x-read"], "307200");
    }

    #[tokio::test]
    async fn uploads_need_a_credential_before_any_body_is_read() {
        let mut service = AdmissionLayer::new(UPLOAD_MESSAGE, None).layer(reader());
        let anonymous = service
            .ready()
            .await
            .unwrap()
            .call(request(UPLOAD_METHOD, 1024, &[]))
            .await
            .unwrap();
        assert_eq!(grpc_status(&anonymous), Some("16"));
        for credential in [
            ("cookie", "theme=dark; __Host-vietstar_session=abc"),
            ("cookie", "vietstar_session=abc"),
            ("authorization", "Bearer abc"),
        ] {
            let response = service
                .ready()
                .await
                .unwrap()
                .call(request(UPLOAD_METHOD, 1024, &[credential]))
                .await
                .unwrap();
            assert_eq!(response.headers()["x-read"], "1024", "{credential:?}");
        }
        for empty in [
            ("cookie", "vietstar_session="),
            ("authorization", "Bearer "),
            ("authorization", "Basic abc"),
        ] {
            let response = service
                .ready()
                .await
                .unwrap()
                .call(request(UPLOAD_METHOD, 1024, &[empty]))
                .await
                .unwrap();
            assert_eq!(grpc_status(&response), Some("16"), "{empty:?}");
        }
        // Uploads keep their own, larger limit.
        let large = request(
            UPLOAD_METHOD,
            10 * 1024 * 1024,
            &[("cookie", "vietstar_session=abc")],
        );
        let response = service.ready().await.unwrap().call(large).await.unwrap();
        assert_eq!(response.headers()["x-read"], (10 * 1024 * 1024).to_string());
    }

    #[tokio::test]
    async fn concurrent_uploads_are_bounded_and_slots_are_released() {
        let layer = AdmissionLayer::new(UPLOAD_MESSAGE, None);
        let gate = Arc::new(tokio::sync::Notify::new());
        let waiting = {
            let gate = gate.clone();
            tower::service_fn(move |_: http::Request<Body>| {
                let gate = gate.clone();
                async move {
                    gate.notified().await;
                    Ok::<_, Infallible>(http::Response::new(Body::empty()))
                }
            })
        };
        let credential = [("cookie", "vietstar_session=abc")];
        let mut held = Vec::new();
        for _ in 0..MAX_CONCURRENT_UPLOADS {
            let mut service = layer.layer(waiting.clone());
            held.push(tokio::spawn(service.call(request(
                UPLOAD_METHOD,
                16,
                &credential,
            ))));
        }
        tokio::task::yield_now().await;
        let mut service = layer.layer(waiting.clone());
        let busy = service
            .call(request(UPLOAD_METHOD, 16, &credential))
            .await
            .unwrap();
        assert_eq!(grpc_status(&busy), Some("8"));
        // Other methods are not affected by busy upload slots.
        let mut other = layer.layer(reader());
        let listed = other
            .call(request(
                "/vietstar.catalog.v1.ProductService/ListProducts",
                16,
                &[],
            ))
            .await
            .unwrap();
        assert_eq!(listed.headers()["x-read"], "16");
        gate.notify_waiters();
        for task in held {
            task.await.unwrap().unwrap();
        }
        let mut service = layer.layer(reader());
        let admitted = service
            .call(request(UPLOAD_METHOD, 16, &credential))
            .await
            .unwrap();
        assert_eq!(admitted.headers()["x-read"], "16");
    }
}
