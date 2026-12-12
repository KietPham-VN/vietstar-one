//! Public website documents for crawlers and link previews.
//!
//! - `/robots.txt` and `/sitemap.xml` (published products only).
//! - `/api/site/page?path=…`: the metadata and crawlable content of one
//!   website page as JSON, which the Vite development server places into its
//!   own `index.html`.
//! - With `VIETSTAR_WEB_DIST` (the built `apps/web/dist`), this listener
//!   serves the whole web application: website pages as complete documents
//!   with the right HTTP status, other files from the build, and
//!   `index.html` for the staff portal's client-side routes.

pub mod render;

use axum::{
    Json, Router,
    extract::{Query, State},
    http::{HeaderValue, StatusCode, Uri, header},
    response::{IntoResponse, Response},
    routing::get,
};
use render::{Page, Site};
use serde::Serialize;
use std::{collections::HashMap, path::PathBuf, sync::Arc};
use tower_http::services::{ServeDir, ServeFile};
use vietstar_application::ApplicationError;
use vietstar_catalog::{Catalog, ProductFilter};

use crate::{
    ServerError,
    identity_config::{invalid, variable},
};

/// Products listed in the crawlable catalog and home page content.
const CATALOG_PAGE_SIZE: u32 = 48;
const HOME_PAGE_SIZE: u32 = 12;

pub struct WebsiteConfig {
    site: Site,
    dist: Option<PathBuf>,
}

/// `VIETSTAR_PUBLIC_URL` is the website's public origin, used for canonical
/// addresses, the sitemap and link previews; it defaults to the Vite
/// development address. `VIETSTAR_WEB_DIST` is optional.
pub fn config() -> Result<WebsiteConfig, ServerError> {
    let origin = match variable("VIETSTAR_PUBLIC_URL")? {
        Some(value) => public_origin(&value).map_err(invalid)?,
        None => {
            tracing::warn!(
                "VIETSTAR_PUBLIC_URL is not set; canonical links and the sitemap use http://localhost:5173"
            );
            "http://localhost:5173".to_owned()
        }
    };
    let dist = variable("VIETSTAR_WEB_DIST")?.map(PathBuf::from);
    if let Some(dist) = &dist
        && !dist.join("index.html").is_file()
    {
        return Err(invalid(format!(
            "VIETSTAR_WEB_DIST has no index.html: {}",
            dist.display()
        )));
    }
    Ok(WebsiteConfig {
        site: Site { origin },
        dist,
    })
}

/// An http(s) origin without path, query or trailing slash.
fn public_origin(value: &str) -> Result<String, String> {
    let trimmed = value.trim().trim_end_matches('/');
    let rest = trimmed
        .strip_prefix("https://")
        .or_else(|| trimmed.strip_prefix("http://"))
        .ok_or("VIETSTAR_PUBLIC_URL must start with https:// or http://")?;
    if rest.is_empty()
        || rest.contains(['/', '?', '#', '@', ' ', '"', '<', '>', '\''])
        || rest.chars().any(char::is_control)
    {
        return Err("VIETSTAR_PUBLIC_URL must be an origin such as https://example.vn".to_owned());
    }
    Ok(trimmed.to_owned())
}

#[derive(Clone)]
struct WebsiteState {
    catalog: Arc<Catalog>,
    site: Arc<Site>,
    template: Option<Arc<str>>,
}

pub fn router(catalog: Arc<Catalog>, config: WebsiteConfig) -> Result<Router, ServerError> {
    let template = match &config.dist {
        Some(dist) => Some(Arc::from(std::fs::read_to_string(dist.join("index.html"))?)),
        None => None,
    };
    let state = WebsiteState {
        catalog,
        site: Arc::new(config.site),
        template,
    };
    let mut router = Router::new()
        .route("/robots.txt", get(robots))
        .route("/sitemap.xml", get(sitemap))
        .route("/api/site/page", get(page_json));
    if let Some(dist) = &config.dist {
        router = router
            .route("/", get(document))
            .route("/products", get(document))
            .route("/products/{slug}", get(document))
            .route("/contact", get(document))
            // Hashed build files: a missing one is a 404, never the app document.
            .nest_service("/assets", ServeDir::new(dist.join("assets")))
            .fallback_service(
                ServeDir::new(dist).fallback(ServeFile::new(dist.join("index.html"))),
            );
    }
    Ok(router.with_state(state))
}

async fn robots(State(state): State<WebsiteState>) -> Response {
    text(
        "text/plain; charset=utf-8",
        "public, max-age=3600",
        render::robots(&state.site),
    )
}

async fn sitemap(State(state): State<WebsiteState>) -> Response {
    match state.catalog.published_index().await {
        Ok(entries) => text(
            "application/xml; charset=utf-8",
            "public, max-age=3600",
            render::sitemap(&state.site, &entries),
        ),
        Err(_) => StatusCode::SERVICE_UNAVAILABLE.into_response(),
    }
}

fn text(content_type: &'static str, cache: &'static str, body: String) -> Response {
    (
        [
            (header::CONTENT_TYPE, HeaderValue::from_static(content_type)),
            (header::CACHE_CONTROL, HeaderValue::from_static(cache)),
        ],
        body,
    )
        .into_response()
}

#[derive(Serialize)]
struct PageBody {
    status: u16,
    head: String,
    body: String,
}

async fn page_json(
    State(state): State<WebsiteState>,
    Query(mut query): Query<HashMap<String, String>>,
) -> Response {
    let path = query.remove("path").unwrap_or_default();
    match page(&state, &path, &query).await {
        Ok(Some(page)) => (
            [(header::CACHE_CONTROL, HeaderValue::from_static("no-store"))],
            Json(PageBody {
                status: page.status,
                head: page.head,
                body: page.body,
            }),
        )
            .into_response(),
        Ok(None) => StatusCode::NOT_FOUND.into_response(),
        Err(_) => StatusCode::SERVICE_UNAVAILABLE.into_response(),
    }
}

async fn document(
    State(state): State<WebsiteState>,
    uri: Uri,
    Query(query): Query<HashMap<String, String>>,
) -> Response {
    let Some(template) = state.template.clone() else {
        return StatusCode::NOT_FOUND.into_response();
    };
    let html = |status: StatusCode, body: String| {
        (
            status,
            [
                (
                    header::CONTENT_TYPE,
                    HeaderValue::from_static("text/html; charset=utf-8"),
                ),
                (header::CACHE_CONTROL, HeaderValue::from_static("no-cache")),
            ],
            body,
        )
            .into_response()
    };
    match page(&state, uri.path(), &query).await {
        Ok(Some(page)) => match render::document(&template, &page) {
            Some(document) => html(
                StatusCode::from_u16(page.status).unwrap_or(StatusCode::OK),
                document,
            ),
            None => html(StatusCode::OK, template.to_string()),
        },
        Ok(None) => html(StatusCode::NOT_FOUND, template.to_string()),
        // The application still starts and shows its own error state.
        Err(_) => html(StatusCode::SERVICE_UNAVAILABLE, template.to_string()),
    }
}

/// The website page at `path`, or `None` when the path is not one.
async fn page(
    state: &WebsiteState,
    path: &str,
    query: &HashMap<String, String>,
) -> Result<Option<Page>, ApplicationError> {
    let site = &state.site;
    let catalog = &state.catalog;
    let path = if path.len() > 1 {
        path.trim_end_matches('/')
    } else {
        path
    };
    let page = match path {
        "/" => {
            let contact = catalog.site_contact().await?;
            let latest = catalog
                .list_published(&ProductFilter::default(), HOME_PAGE_SIZE, None)
                .await?;
            render::home(site, &contact, &latest.products)
        }
        "/products" => {
            let contact = catalog.site_contact().await?;
            let category = query
                .get("category")
                .map(String::as_str)
                .filter(|code| render::category_label(code).is_some());
            let search = query.get("q").map(|q| q.trim()).unwrap_or_default();
            let condition = query
                .get("condition")
                .map(String::as_str)
                .filter(|code| matches!(*code, "new" | "refurbished" | "used"));
            let filter = ProductFilter {
                status: None,
                category,
                condition,
                query: search,
            };
            let listed = match catalog
                .list_published(&filter, CATALOG_PAGE_SIZE, None)
                .await
            {
                Ok(page) => page.products,
                // An over-long or malformed search lists nothing.
                Err(ApplicationError::InvalidInput) => Vec::new(),
                Err(error) => return Err(error),
            };
            let filtered = !search.is_empty() || condition.is_some();
            render::products(site, &contact, category, filtered, &listed)
        }
        "/contact" => render::contact(site, &catalog.site_contact().await?),
        _ => match path.strip_prefix("/products/") {
            Some(slug) if !slug.is_empty() && !slug.contains('/') => {
                let contact = catalog.site_contact().await?;
                match catalog.get_published(slug).await {
                    Ok(product) => render::product(site, &contact, &product),
                    Err(ApplicationError::NotFound | ApplicationError::InvalidInput) => {
                        render::product_not_found(site, &contact)
                    }
                    Err(error) => return Err(error),
                }
            }
            _ => return Ok(None),
        },
    };
    Ok(Some(page))
}

#[cfg(test)]
mod tests {
    use super::public_origin;

    #[test]
    fn public_origins_are_plain_http_origins() {
        assert_eq!(
            public_origin("https://vietstar.vn/").unwrap(),
            "https://vietstar.vn"
        );
        assert_eq!(
            public_origin("http://localhost:5173").unwrap(),
            "http://localhost:5173"
        );
        for bad in [
            "vietstar.vn",
            "https://",
            "https://vietstar.vn/shop",
            "https://a.vn?x=1",
            "javascript:alert(1)",
            "https://a.vn\"><script>",
        ] {
            assert!(public_origin(bad).is_err(), "{bad}");
        }
    }
}
