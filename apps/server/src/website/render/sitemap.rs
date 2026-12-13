//! `sitemap.xml` files and `robots.txt`.

use super::*;

/// `sitemap.xml` for the website's pages and every published product.
const SITEMAP_HEAD: &str = "<?xml version=\"1.0\" encoding=\"UTF-8\"?>\n";

/// The sitemap index: the site's pages, then one file per page of products.
pub fn sitemap_index(site: &Site, product_files: u32) -> String {
    let mut out = format!(
        "{SITEMAP_HEAD}<sitemapindex xmlns=\"http://www.sitemaps.org/schemas/sitemap/0.9\">\n"
    );
    let mut file = |path: String| {
        let _ = writeln!(
            out,
            "<sitemap><loc>{}</loc></sitemap>",
            escape(&site.url(&path))
        );
    };
    file("/sitemaps/pages.xml".to_owned());
    for number in 1..=product_files {
        file(format!("/sitemaps/products-{number}.xml"));
    }
    out.push_str("</sitemapindex>\n");
    out
}

/// The fixed pages and the category pages that list at least one product.
pub fn sitemap_pages(site: &Site, categories: &[String]) -> String {
    let mut out =
        format!("{SITEMAP_HEAD}<urlset xmlns=\"http://www.sitemaps.org/schemas/sitemap/0.9\">\n");
    let mut paths = vec![
        "/".to_owned(),
        "/products".to_owned(),
        "/contact".to_owned(),
    ];
    paths.extend(
        categories
            .iter()
            .filter(|code| Category::parse(code).is_ok())
            .map(|code| format!("/products?category={code}")),
    );
    for path in paths {
        let _ = writeln!(out, "<url><loc>{}</loc></url>", escape(&site.url(&path)));
    }
    out.push_str("</urlset>\n");
    out
}

pub fn sitemap_products(site: &Site, products: &[vietstar_catalog::PublishedEntry]) -> String {
    let mut out =
        format!("{SITEMAP_HEAD}<urlset xmlns=\"http://www.sitemaps.org/schemas/sitemap/0.9\">\n");
    for product in products {
        let _ = writeln!(
            out,
            "<url><loc>{}</loc><lastmod>{}</lastmod></url>",
            escape(&site.url(&format!("/products/{}", product.slug))),
            product.updated_at.format("%Y-%m-%dT%H:%M:%SZ")
        );
    }
    out.push_str("</urlset>\n");
    out
}

/// Staff portal and sign-in paths, which crawlers may not read. Must match
/// the client routes in `apps/web/src/router.tsx`.
pub const STAFF_PATHS: &[&str] = &[
    "/admin",
    "/dashboard",
    "/profile",
    "/sessions",
    "/login",
    "/activate",
    "/reset-password",
    "/forgot-password",
];

/// Crawlers may read the public website, never the staff portal.
pub fn robots(site: &Site) -> String {
    let mut out = String::from("User-agent: *\nAllow: /\n");
    for path in STAFF_PATHS.iter().chain(&["/api/", "/vietstar."]) {
        let _ = writeln!(out, "Disallow: {path}");
    }
    let _ = write!(out, "\nSitemap: {}\n", site.url("/sitemap.xml"));
    out
}
