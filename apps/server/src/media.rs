//! Product photographs over plain HTTP. Renditions of published products are
//! public; others need a staff session that may read the catalog and are
//! never stored. Unknown and hidden images look the same.
//!
//! A rendition's bytes never change for its image ID, so a strong ETag lets
//! caches keep public copies, but they must revalidate (`no-cache`) on every
//! use: the status check runs each time, and an unpublished product's
//! photographs stop being served at once. Copies a visitor already
//! downloaded cannot be recalled.

use axum::{
    Router,
    extract::{Path, State},
    http::{HeaderMap, HeaderValue, StatusCode, header},
    response::{IntoResponse, Response},
    routing::get,
};
use std::sync::Arc;
use vietstar_application::ApplicationError;
use vietstar_catalog::{Catalog, MediaAccess, media::Variant};
use vietstar_transport_grpc::Authenticator;

#[derive(Clone)]
struct MediaState {
    catalog: Arc<Catalog>,
    auth: Authenticator,
}

pub fn router(catalog: Arc<Catalog>, auth: Authenticator) -> Router {
    Router::new()
        // The paths `Variant::path` gives the API and the website.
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
    let access = match access(&state, &image, variant, &headers).await {
        Ok(Some(access)) => access,
        Ok(None) => return not_stored(StatusCode::NOT_FOUND),
        Err(_) => return not_stored(StatusCode::SERVICE_UNAVAILABLE),
    };
    let mut response = HeaderMap::new();
    response.insert(
        header::X_CONTENT_TYPE_OPTIONS,
        HeaderValue::from_static("nosniff"),
    );
    response.insert(
        header::CONTENT_SECURITY_POLICY,
        HeaderValue::from_static("default-src 'none'; sandbox"),
    );
    if access.public {
        let tag = etag(&image, variant);
        response.insert(
            header::CACHE_CONTROL,
            HeaderValue::from_static("public, no-cache"),
        );
        if let Ok(value) = HeaderValue::from_str(&tag) {
            response.insert(header::ETAG, value);
        }
        // Revalidation is answered from the database check alone (audit
        // defect D8): the rendition is never downloaded for a 304.
        if matches_etag(&headers, &tag) {
            return (StatusCode::NOT_MODIFIED, response).into_response();
        }
    } else {
        response.insert(
            header::CACHE_CONTROL,
            HeaderValue::from_static("private, no-store"),
        );
        response.insert(header::VARY, HeaderValue::from_static("Cookie"));
    }
    match state.catalog.media_bytes(&access).await {
        Ok(Some(bytes)) => {
            response.insert(header::CONTENT_TYPE, HeaderValue::from_static("image/jpeg"));
            (response, bytes).into_response()
        }
        Ok(None) => not_stored(StatusCode::NOT_FOUND),
        Err(_) => not_stored(StatusCode::SERVICE_UNAVAILABLE),
    }
}

/// Published renditions need no session. Only when a rendition is not public
/// is the browser session looked up and the check repeated with it.
async fn access(
    state: &MediaState,
    image: &str,
    variant: Variant,
    headers: &HeaderMap,
) -> Result<Option<MediaAccess>, ApplicationError> {
    if let Some(public) = state.catalog.media_access(None, image, variant).await? {
        return Ok(Some(public));
    }
    match state.auth.browser_context(headers).await {
        Some(context) => {
            state
                .catalog
                .media_access(Some(&context), image, variant)
                .await
        }
        None => Ok(None),
    }
}

fn not_stored(status: StatusCode) -> Response {
    (
        status,
        [(header::CACHE_CONTROL, HeaderValue::from_static("no-store"))],
    )
        .into_response()
}

/// Image IDs are validated by the catalog before any object is returned.
fn etag(image: &str, variant: Variant) -> String {
    let variant = match variant {
        Variant::Display => "display",
        Variant::Thumbnail => "thumbnail",
    };
    format!("\"{}-{variant}\"", image.to_ascii_lowercase())
}

/// `If-None-Match` with the current tag, `W/` prefixed or not, or `*`.
fn matches_etag(headers: &HeaderMap, tag: &str) -> bool {
    headers
        .get_all(header::IF_NONE_MATCH)
        .iter()
        .filter_map(|value| value.to_str().ok())
        .flat_map(|value| value.split(','))
        .map(str::trim)
        .any(|candidate| candidate == "*" || candidate.trim_start_matches("W/") == tag)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn revalidation_matches_the_rendition_tag_only() {
        let id = "0190A6B2-0000-7000-8000-000000000001";
        let tag = etag(id, Variant::Display);
        assert_eq!(tag, "\"0190a6b2-0000-7000-8000-000000000001-display\"");
        let request = |value: &'static str| {
            let mut headers = HeaderMap::new();
            headers.insert(header::IF_NONE_MATCH, HeaderValue::from_static(value));
            headers
        };
        assert!(matches_etag(
            &request("\"0190a6b2-0000-7000-8000-000000000001-display\""),
            &tag
        ));
        assert!(matches_etag(
            &request("\"x\", W/\"0190a6b2-0000-7000-8000-000000000001-display\""),
            &tag
        ));
        assert!(matches_etag(&request("*"), &tag));
        assert!(!matches_etag(
            &request("\"0190a6b2-0000-7000-8000-000000000001-thumbnail\""),
            &tag
        ));
        assert!(!matches_etag(&HeaderMap::new(), &tag));
    }
}
