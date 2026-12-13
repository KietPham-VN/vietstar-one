//! Public website documents for crawlers and link previews.
//!
//! - `/robots.txt`, the `/sitemap.xml` index and its `/sitemaps/*.xml` files
//!   (fixed pages, category pages and every published product, in files of
//!   at most 40,000 products).
//! - `/api/site/page?path=…`: the metadata and crawlable content of one
//!   website page as JSON, which the Vite development server places into its
//!   own `index.html`.
//! - With `VIETSTAR_WEB_DIST` (the built `apps/web/dist`), this listener
//!   serves the whole web application: website pages as complete documents
//!   with the right HTTP status, other files from the build, and
//!   `index.html` for the staff portal's client-side routes (not indexed).
//!   Any other path is a 404 document; a trailing slash redirects to the
//!   address without it. HTML responses carry a content security policy.

pub mod render;
#[cfg(test)]
mod snapshot_tests;

use axum::{
    Json, Router,
    extract::{Path, Query, Request, State},
    http::{HeaderMap, HeaderName, HeaderValue, StatusCode, Uri, header},
    response::{IntoResponse, Response},
    routing::get,
};
use base64::Engine as _;
use render::{Page, Site};
use serde::Serialize;
use sha2::{Digest, Sha256};
use std::{collections::HashMap, path::PathBuf, sync::Arc};
use tower::ServiceExt as _;
use tower_http::{services::ServeDir, set_header::SetResponseHeaderLayer};
use vietstar_application::ApplicationError;
use vietstar_catalog::{
    Catalog, ProductFilter, SITEMAP_PAGE_SIZE,
    domain::{Category, Condition},
};

use crate::{
    ServerError,
    identity_config::{Environment, invalid, variable},
};

/// Products listed in the crawlable catalog and home page content.
const CATALOG_PAGE_SIZE: u32 = 48;
const HOME_PAGE_SIZE: u32 = 12;

pub struct WebsiteConfig {
    site: Site,
    dist: Option<PathBuf>,
}

/// `VIETSTAR_PUBLIC_URL` is the website's public origin, used for canonical
/// addresses, the sitemap and link previews. In development it defaults to
/// the Vite address; production refuses to start without it, since every
/// canonical link would otherwise point at localhost. `VIETSTAR_WEB_DIST` is
/// optional.
pub fn config(environment: Environment) -> Result<WebsiteConfig, ServerError> {
    let origin = match variable("VIETSTAR_PUBLIC_URL")? {
        Some(value) => public_origin(&value).map_err(invalid)?,
        None if environment.is_production() => {
            return Err(invalid(
                "VIETSTAR_PUBLIC_URL is required when VIETSTAR_ENVIRONMENT=production",
            ));
        }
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
    app: Option<Arc<App>>,
}

/// The built web application.
struct App {
    dist: PathBuf,
    template: String,
    policy: HeaderValue,
}

pub fn router(catalog: Arc<Catalog>, config: WebsiteConfig) -> Result<Router, ServerError> {
    let app = match &config.dist {
        Some(dist) => {
            let template = std::fs::read_to_string(dist.join("index.html"))?;
            let policy = HeaderValue::from_str(&content_security_policy(&template))?;
            Some(Arc::new(App {
                dist: dist.clone(),
                template,
                policy,
            }))
        }
        None => None,
    };
    let state = WebsiteState {
        catalog,
        site: Arc::new(config.site),
        app: app.clone(),
    };
    let mut router = Router::new()
        .route("/robots.txt", get(robots))
        .route("/sitemap.xml", get(sitemap_index))
        .route("/sitemaps/{file}", get(sitemap_file))
        .route("/api/site/page", get(page_json));
    if let Some(app) = &app {
        // Build files carry a content hash in their name, so they never change.
        // A missing one is a 404, never the app document.
        let assets = Router::new()
            .fallback_service(ServeDir::new(app.dist.join("assets")))
            .layer(SetResponseHeaderLayer::if_not_present(
                header::CACHE_CONTROL,
                HeaderValue::from_static("public, max-age=31536000, immutable"),
            ));
        router = router
            .route("/", get(document))
            .route("/products", get(document))
            .route("/products/{slug}", get(document))
            .route("/contact", get(document))
            .nest("/assets", assets)
            .fallback(fallback);
    }
    Ok(router.with_state(state))
}

/// Scripts load only from this origin, plus the hashes of the inline scripts
/// the built `index.html` itself contains (the theme bootstrap). Structured
/// data blocks are not scripts and need no hash.
fn content_security_policy(template: &str) -> String {
    let mut hashes = String::new();
    let mut rest = template;
    while let Some(start) = rest.find("<script") {
        rest = &rest[start..];
        let Some(open_end) = rest.find('>') else {
            break;
        };
        let tag = &rest[..open_end];
        let Some(close) = rest.find("</script>") else {
            break;
        };
        let content = &rest[open_end + 1..close];
        if !tag.contains(" src=")
            && !tag.contains("application/ld+json")
            && !content.trim().is_empty()
        {
            let digest = Sha256::digest(content.as_bytes());
            hashes.push_str(&format!(
                " 'sha256-{}'",
                base64::engine::general_purpose::STANDARD.encode(digest)
            ));
        }
        rest = &rest[close + "</script>".len()..];
    }
    format!(
        "default-src 'self'; script-src 'self'{hashes}; style-src 'self' 'unsafe-inline'; \
         img-src 'self' data: blob:; font-src 'self'; connect-src 'self'; object-src 'none'; \
         base-uri 'self'; form-action 'self'; frame-ancestors 'none'"
    )
}

/// An HTML document of the web application with its security headers.
fn html(app: &App, status: StatusCode, body: String, indexable: bool) -> Response {
    let mut headers = HeaderMap::new();
    headers.insert(
        header::CONTENT_TYPE,
        HeaderValue::from_static("text/html; charset=utf-8"),
    );
    headers.insert(header::CACHE_CONTROL, HeaderValue::from_static("no-cache"));
    headers.insert(header::CONTENT_SECURITY_POLICY, app.policy.clone());
    headers.insert(
        header::X_CONTENT_TYPE_OPTIONS,
        HeaderValue::from_static("nosniff"),
    );
    headers.insert(header::X_FRAME_OPTIONS, HeaderValue::from_static("DENY"));
    headers.insert(
        header::REFERRER_POLICY,
        HeaderValue::from_static("no-referrer"),
    );
    if !indexable {
        headers.insert(
            HeaderName::from_static("x-robots-tag"),
            HeaderValue::from_static("noindex"),
        );
    }
    (status, headers, body).into_response()
}

/// Paths of the staff portal, which the client renders from `index.html`.
fn is_staff_path(path: &str) -> bool {
    render::STAFF_PATHS.iter().any(|staff| {
        path.strip_prefix(staff)
            .is_some_and(|rest| rest.is_empty() || rest.starts_with('/'))
    })
}

/// Everything the routes above do not match: build files, the staff portal's
/// client routes, redirects for a trailing slash, and 404 documents.
async fn fallback(State(state): State<WebsiteState>, request: Request) -> Response {
    let Some(app) = state.app.clone() else {
        return StatusCode::NOT_FOUND.into_response();
    };
    let uri = request.uri().clone();
    let path = uri.path();
    if path.len() > 1 && path.ends_with('/') {
        let trimmed = path.trim_end_matches('/');
        let target = if trimmed.is_empty() { "/" } else { trimmed };
        let location = match uri.query() {
            Some(query) => format!("{target}?{query}"),
            None => target.to_owned(),
        };
        return match HeaderValue::from_str(&location) {
            Ok(location) => (
                StatusCode::MOVED_PERMANENTLY,
                [(header::LOCATION, location)],
            )
                .into_response(),
            Err(_) => html(&app, StatusCode::NOT_FOUND, app.template.clone(), false),
        };
    }
    if path == "/index.html" {
        return html(&app, StatusCode::OK, app.template.clone(), false);
    }
    // Directories are not listed and never redirect to a trailing slash.
    let served = ServeDir::new(&app.dist)
        .append_index_html_on_directories(false)
        .oneshot(request)
        .await;
    match served {
        Ok(mut response) if response.status() != StatusCode::NOT_FOUND => {
            response
                .headers_mut()
                .entry(header::CACHE_CONTROL)
                .or_insert(HeaderValue::from_static("public, max-age=3600"));
            response.into_response()
        }
        _ if is_staff_path(path) => html(&app, StatusCode::OK, app.template.clone(), false),
        _ => html(&app, StatusCode::NOT_FOUND, app.template.clone(), false),
    }
}

async fn robots(State(state): State<WebsiteState>) -> Response {
    text(
        "text/plain; charset=utf-8",
        "public, max-age=3600",
        render::robots(&state.site),
    )
}

async fn sitemap_index(State(state): State<WebsiteState>) -> Response {
    match state.catalog.published_summary().await {
        Ok((count, _)) => {
            let files = u32::try_from(
                count
                    .max(0)
                    .cast_unsigned()
                    .div_ceil(u64::from(SITEMAP_PAGE_SIZE)),
            )
            .unwrap_or(u32::MAX);
            xml(render::sitemap_index(&state.site, files))
        }
        Err(_) => StatusCode::SERVICE_UNAVAILABLE.into_response(),
    }
}

async fn sitemap_file(State(state): State<WebsiteState>, Path(file): Path<String>) -> Response {
    if file == "pages.xml" {
        return match state.catalog.published_summary().await {
            Ok((_, categories)) => xml(render::sitemap_pages(&state.site, &categories)),
            Err(_) => StatusCode::SERVICE_UNAVAILABLE.into_response(),
        };
    }
    let number = file
        .strip_prefix("products-")
        .and_then(|rest| rest.strip_suffix(".xml"))
        .filter(|digits| !digits.starts_with('0'))
        .and_then(|digits| digits.parse::<u32>().ok());
    let Some(number) = number else {
        return StatusCode::NOT_FOUND.into_response();
    };
    match state.catalog.published_index(number - 1).await {
        Ok(entries) if entries.is_empty() => StatusCode::NOT_FOUND.into_response(),
        Ok(entries) => xml(render::sitemap_products(&state.site, &entries)),
        Err(_) => StatusCode::SERVICE_UNAVAILABLE.into_response(),
    }
}

fn xml(body: String) -> Response {
    text(
        "application/xml; charset=utf-8",
        "public, max-age=3600",
        body,
    )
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
    let Some(app) = state.app.clone() else {
        return StatusCode::NOT_FOUND.into_response();
    };
    match page(&state, uri.path(), &query).await {
        Ok(Some(page)) => {
            let status = StatusCode::from_u16(page.status).unwrap_or(StatusCode::OK);
            match render::document(&app.template, &page) {
                Some(document) => html(&app, status, document, status.is_success()),
                None => html(&app, StatusCode::OK, app.template.clone(), true),
            }
        }
        Ok(None) => html(&app, StatusCode::NOT_FOUND, app.template.clone(), false),
        // The application still starts and shows its own error state.
        Err(_) => html(
            &app,
            StatusCode::SERVICE_UNAVAILABLE,
            app.template.clone(),
            false,
        ),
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
                .and_then(|code| Category::parse(code).ok());
            let search = query.get("q").map(|q| q.trim()).unwrap_or_default();
            let condition = query
                .get("condition")
                .and_then(|code| Condition::parse(code).ok());
            let filter = ProductFilter {
                status: None,
                category: category.map(Category::code),
                condition: condition.map(Condition::code),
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
    use super::*;
    use axum::body::Body;
    use object_store::memory::InMemory;
    use vietstar_catalog::{CatalogConfig, media::MediaStore};

    const SHELL: &str = "<!doctype html><html><head><script>document.x=1</script>\
        <script type=\"module\" src=\"/assets/app-1.js\"></script></head><body></body></html>";

    /// A router over a built application. The paths tested here never reach
    /// the database, so the pool never connects.
    fn app() -> (Router, PathBuf) {
        let dist = std::env::temp_dir().join(format!("vietstar-web-{}", uuid::Uuid::now_v7()));
        std::fs::create_dir_all(dist.join("assets")).unwrap();
        std::fs::create_dir_all(dist.join("docs")).unwrap();
        std::fs::write(dist.join("index.html"), SHELL).unwrap();
        std::fs::write(dist.join("assets/app-1.js"), "console.log(1)").unwrap();
        std::fs::write(dist.join("favicon.svg"), "<svg/>").unwrap();
        let pool = sqlx::postgres::PgPoolOptions::new()
            .connect_lazy("postgres://unused@127.0.0.1:1/unused")
            .unwrap();
        let catalog = Arc::new(Catalog::new(
            pool,
            MediaStore::new(Arc::new(InMemory::new())),
            CatalogConfig::default(),
        ));
        let config = WebsiteConfig {
            site: Site {
                origin: "https://vietstar.example".into(),
            },
            dist: Some(dist.clone()),
        };
        (router(catalog, config).unwrap(), dist)
    }

    async fn get(router: &Router, path: &str) -> Response {
        router
            .clone()
            .oneshot(Request::get(path).body(Body::empty()).unwrap())
            .await
            .unwrap()
    }

    fn header<'a>(response: &'a Response, name: &str) -> Option<&'a str> {
        response
            .headers()
            .get(name)
            .and_then(|value| value.to_str().ok())
    }

    #[tokio::test]
    async fn unknown_paths_are_not_found_and_staff_routes_are_not_indexed() {
        let (router, dist) = app();
        let missing = get(&router, "/no-such-page").await;
        assert_eq!(missing.status(), StatusCode::NOT_FOUND);
        assert_eq!(header(&missing, "x-robots-tag"), Some("noindex"));
        for path in ["/admin/products", "/login", "/dashboard", "/sessions"] {
            let staff = get(&router, path).await;
            assert_eq!(staff.status(), StatusCode::OK, "{path}");
            assert_eq!(header(&staff, "x-robots-tag"), Some("noindex"), "{path}");
            assert_eq!(header(&staff, "cache-control"), Some("no-cache"), "{path}");
        }
        // A prefix that only looks like a staff route is not one.
        assert_eq!(
            get(&router, "/administrator").await.status(),
            StatusCode::NOT_FOUND
        );
        // Directories are neither listed nor redirected.
        assert_eq!(get(&router, "/docs").await.status(), StatusCode::NOT_FOUND);
        std::fs::remove_dir_all(dist).unwrap();
    }

    #[tokio::test]
    async fn trailing_slashes_redirect_to_the_canonical_address() {
        let (router, dist) = app();
        let moved = get(&router, "/products/abc/?ref=x").await;
        assert_eq!(moved.status(), StatusCode::MOVED_PERMANENTLY);
        assert_eq!(header(&moved, "location"), Some("/products/abc?ref=x"));
        assert_eq!(
            header(&get(&router, "/contact//").await, "location"),
            Some("/contact")
        );
        std::fs::remove_dir_all(dist).unwrap();
    }

    #[tokio::test]
    async fn build_files_are_cached_by_kind() {
        let (router, dist) = app();
        let asset = get(&router, "/assets/app-1.js").await;
        assert_eq!(asset.status(), StatusCode::OK);
        assert_eq!(
            header(&asset, "cache-control"),
            Some("public, max-age=31536000, immutable")
        );
        assert_eq!(
            get(&router, "/assets/gone-2.js").await.status(),
            StatusCode::NOT_FOUND
        );
        let icon = get(&router, "/favicon.svg").await;
        assert_eq!(header(&icon, "cache-control"), Some("public, max-age=3600"));
        std::fs::remove_dir_all(dist).unwrap();
    }

    #[tokio::test]
    async fn documents_carry_a_policy_that_allows_only_the_shell_script() {
        let (router, dist) = app();
        let staff = get(&router, "/profile").await;
        let policy = header(&staff, "content-security-policy").unwrap();
        let digest =
            base64::engine::general_purpose::STANDARD.encode(Sha256::digest(b"document.x=1"));
        assert!(
            policy.contains(&format!("script-src 'self' 'sha256-{digest}';")),
            "{policy}"
        );
        assert!(policy.contains("frame-ancestors 'none'"));
        assert_eq!(header(&staff, "x-frame-options"), Some("DENY"));
        assert_eq!(header(&staff, "x-content-type-options"), Some("nosniff"));
        std::fs::remove_dir_all(dist).unwrap();
    }

    #[test]
    fn structured_data_and_external_scripts_need_no_hash() {
        let policy = content_security_policy(
            "<script type=\"application/ld+json\">{}</script><script src=\"/a.js\"></script>",
        );
        assert!(policy.contains("script-src 'self';"), "{policy}");
    }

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
