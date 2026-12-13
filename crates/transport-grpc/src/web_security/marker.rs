//! The tower layer that records which wire protocol carried a request
//! before gRPC-Web is translated, refusing anything that is not gRPC.

use super::*;

#[derive(Debug, Clone, Copy)]
pub struct TransportMarkerLayer;

impl<S> tower::Layer<S> for TransportMarkerLayer {
    type Service = TransportMarker<S>;

    fn layer(&self, inner: S) -> Self::Service {
        TransportMarker(inner)
    }
}

#[derive(Debug, Clone)]
pub struct TransportMarker<S>(S);

/// Why a request was refused before reaching any service.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Refusal {
    /// Neither gRPC nor gRPC-Web: HTTP 415, as the gRPC protocol specifies.
    NotGrpc,
    /// Native gRPC carrying browser headers. Browsers can only speak gRPC-Web,
    /// so such a request was forged or relayed from a browser context, and it
    /// must not reach the transport that accepts bearer tokens.
    BrowserHeaders,
}

/// gRPC-Web is `application/grpc-web*`; native gRPC is exactly
/// `application/grpc`, optionally with `+codec` or parameters. Anything else
/// is refused rather than treated as native.
fn classify(headers: &http::HeaderMap) -> Result<Transport, Refusal> {
    let content_type = headers
        .get(http::header::CONTENT_TYPE)
        .and_then(|value| value.to_str().ok())
        .unwrap_or_default();
    if content_type.starts_with("application/grpc-web") {
        return Ok(Transport::Web);
    }
    let native = content_type
        .strip_prefix("application/grpc")
        .is_some_and(|rest| rest.is_empty() || rest.starts_with(['+', ';']));
    if !native {
        return Err(Refusal::NotGrpc);
    }
    let cross_context = headers
        .get_all("sec-fetch-site")
        .iter()
        .any(|value| value != "none");
    if headers.contains_key(http::header::ORIGIN) || cross_context {
        return Err(Refusal::BrowserHeaders);
    }
    Ok(Transport::Native)
}

fn refusal<B: Default>(refusal: Refusal) -> http::Response<B> {
    match refusal {
        Refusal::NotGrpc => {
            let mut response = http::Response::new(B::default());
            *response.status_mut() = http::StatusCode::UNSUPPORTED_MEDIA_TYPE;
            response
        }
        Refusal::BrowserHeaders => {
            Status::permission_denied("browser requests must use gRPC-Web").into_http()
        }
    }
}

type BoxFuture<T> = Pin<Box<dyn Future<Output = T> + Send>>;

impl<S, B, ResBody> tower::Service<http::Request<B>> for TransportMarker<S>
where
    S: tower::Service<http::Request<B>, Response = http::Response<ResBody>>,
    S::Future: Send + 'static,
    S::Error: Send + 'static,
    ResBody: Default + Send + 'static,
{
    type Response = S::Response;
    type Error = S::Error;
    type Future = BoxFuture<Result<S::Response, S::Error>>;

    fn poll_ready(&mut self, cx: &mut Context<'_>) -> Poll<Result<(), Self::Error>> {
        self.0.poll_ready(cx)
    }

    fn call(&mut self, mut request: http::Request<B>) -> Self::Future {
        match classify(request.headers()) {
            Ok(transport) => {
                request.extensions_mut().insert(transport);
                Box::pin(self.0.call(request))
            }
            Err(refused) => {
                tracing::debug!(?refused, "request refused by the transport marker");
                Box::pin(std::future::ready(Ok(refusal(refused))))
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn headers(pairs: &[(&'static str, &str)]) -> http::HeaderMap {
        let mut headers = http::HeaderMap::new();
        for (name, value) in pairs {
            headers.append(*name, value.parse().unwrap());
        }
        headers
    }

    #[test]
    fn only_grpc_content_types_reach_services_and_native_refuses_browser_headers() {
        for content_type in [
            "application/grpc-web",
            "application/grpc-web+proto",
            "application/grpc-web-text",
        ] {
            assert_eq!(
                classify(&headers(&[
                    ("content-type", content_type),
                    ("origin", "https://erp.example.vn"),
                    ("sec-fetch-site", "same-origin"),
                ])),
                Ok(Transport::Web),
                "{content_type}"
            );
        }
        for content_type in [
            "application/grpc",
            "application/grpc+proto",
            "application/grpc;charset=utf-8",
        ] {
            assert_eq!(
                classify(&headers(&[("content-type", content_type)])),
                Ok(Transport::Native),
                "{content_type}"
            );
        }
        assert_eq!(
            classify(&headers(&[
                ("content-type", "application/grpc"),
                ("sec-fetch-site", "none"),
            ])),
            Ok(Transport::Native),
            "a user-initiated fetch is not cross-context"
        );
        for content_type in [
            "",
            "text/plain",
            "application/json",
            "application/grpcx",
            "application/x-www-form-urlencoded",
            "multipart/form-data",
        ] {
            let pairs: &[(&'static str, &str)] = if content_type.is_empty() {
                &[]
            } else {
                &[("content-type", content_type)]
            };
            assert_eq!(
                classify(&headers(pairs)),
                Err(Refusal::NotGrpc),
                "{content_type}"
            );
        }
        for browser in [
            ("origin", "https://erp.example.vn"),
            ("origin", "null"),
            ("sec-fetch-site", "cross-site"),
            ("sec-fetch-site", "same-origin"),
        ] {
            assert_eq!(
                classify(&headers(&[("content-type", "application/grpc"), browser])),
                Err(Refusal::BrowserHeaders),
                "{browser:?}"
            );
        }
    }

    #[test]
    fn refusals_are_415_or_a_permission_denied_grpc_status() {
        let response: http::Response<String> = refusal(Refusal::NotGrpc);
        assert_eq!(response.status(), http::StatusCode::UNSUPPORTED_MEDIA_TYPE);
        let response: http::Response<String> = refusal(Refusal::BrowserHeaders);
        assert_eq!(response.status(), http::StatusCode::OK);
        assert_eq!(
            response.headers().get("grpc-status").unwrap(),
            &(tonic::Code::PermissionDenied as i32).to_string()
        );
    }
}
