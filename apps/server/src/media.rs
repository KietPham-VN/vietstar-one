//! Product photographs over plain HTTP. Renditions of published products are
//! public and cacheable; others need a staff session that may read the
//! catalog and are never cached. Unknown and hidden images look the same.

use axum::{
    Router,
    extract::{Path, State},
    http::{HeaderMap, HeaderValue, StatusCode, header},
    response::{IntoResponse, Response},
    routing::get,
};
use std::sync::Arc;
use vietstar_catalog::{Catalog, media::Variant};
use vietstar_transport_grpc::Authenticator;

#[derive(Clone)]
struct MediaState {
    catalog: Arc<Catalog>,
    auth: Authenticator,
}

pub fn router(catalog: Arc<Catalog>, auth: Authenticator) -> Router {
    Router::new()
        .route("/media/catalog/{image}/{variant}", get(serve))
        .with_state(MediaState { catalog, auth })
}

async fn serve(
    State(state): State<MediaState>,
    Path((image, variant)): Path<(String, String)>,
    headers: HeaderMap,
) -> Response {
    let Some(variant) = Variant::parse(&variant) else {
        return StatusCode::NOT_FOUND.into_response();
    };
    let context = state.auth.browser_context(&headers).await;
    match state
        .catalog
        .media_object(context.as_ref(), &image, variant)
        .await
    {
        Ok(Some(object)) => {
            let cache = if object.public {
                "public, max-age=86400"
            } else {
                "private, no-store"
            };
            (
                [
                    (header::CONTENT_TYPE, HeaderValue::from_static("image/jpeg")),
                    (header::CACHE_CONTROL, HeaderValue::from_static(cache)),
                    (
                        header::X_CONTENT_TYPE_OPTIONS,
                        HeaderValue::from_static("nosniff"),
                    ),
                    (
                        header::CONTENT_SECURITY_POLICY,
                        HeaderValue::from_static("default-src 'none'; sandbox"),
                    ),
                    (header::VARY, HeaderValue::from_static("Cookie")),
                ],
                object.bytes,
            )
                .into_response()
        }
        Ok(None) => StatusCode::NOT_FOUND.into_response(),
        Err(_) => StatusCode::SERVICE_UNAVAILABLE.into_response(),
    }
}
