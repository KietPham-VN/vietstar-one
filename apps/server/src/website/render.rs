//! Server-rendered `<head>` metadata and crawlable content for the public
//! website. The React application replaces the content when it starts; the
//! metadata serves crawlers and link previews (Facebook, Zalo) that do not
//! run JavaScript. Everything shown comes from the catalog as staff entered
//! it; nothing is invented. The website's language is Vietnamese.

use serde_json::{Value, json};
use std::fmt::Write as _;
use vietstar_catalog::{
    ProductSummary, ProductView, SiteContactView,
    domain::{Category, Condition},
};

/// Name used when staff have not entered a company name.
pub const DEFAULT_SITE_NAME: &str = "Vietstar";
const DESCRIPTION_LIMIT: usize = 160;

/// A rendered website page: HTTP status, tags for `<head>` and markup for
/// the application root.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Page {
    pub status: u16,
    pub head: String,
    pub body: String,
}

/// Absolute addresses of the public website, without a trailing slash.
#[derive(Debug, Clone)]
pub struct Site {
    pub origin: String,
}

impl Site {
    pub fn url(&self, path: &str) -> String {
        format!("{}{}", self.origin, path)
    }

    fn image(&self, id: &uuid::Uuid, variant: &str) -> String {
        self.url(&format!("/media/catalog/{id}/{variant}"))
    }
}

pub fn category_label(category: Category) -> &'static str {
    match category {
        Category::EspressoMachine => "Máy pha espresso",
        Category::Grinder => "Máy xay cà phê",
        Category::Brewer => "Thiết bị pha thủ công",
        Category::WaterTreatment => "Lọc nước",
        Category::Accessory => "Phụ kiện",
        Category::SparePart => "Linh kiện thay thế",
    }
}

fn condition_label(condition: Condition) -> &'static str {
    match condition {
        Condition::New => "Mới",
        Condition::Refurbished => "Tân trang",
        Condition::Used => "Đã qua sử dụng",
    }
}

fn condition_schema(condition: Condition) -> &'static str {
    match condition {
        Condition::New => "https://schema.org/NewCondition",
        Condition::Refurbished => "https://schema.org/RefurbishedCondition",
        Condition::Used => "https://schema.org/UsedCondition",
    }
}

/// "12.500.000 ₫", or the price-on-request label.
pub fn price_label(price: Option<i64>) -> String {
    let Some(price) = price else {
        return "Liên hệ báo giá".to_owned();
    };
    let digits = price.unsigned_abs().to_string();
    let mut grouped = String::new();
    for (index, digit) in digits.chars().enumerate() {
        if index > 0 && (digits.len() - index) % 3 == 0 {
            grouped.push('.');
        }
        grouped.push(digit);
    }
    format!("{grouped} ₫")
}

fn site_name(contact: &SiteContactView) -> &str {
    if contact.company_name.is_empty() {
        DEFAULT_SITE_NAME
    } else {
        &contact.company_name
    }
}

/// Escapes text for HTML element content and quoted attribute values.
pub fn escape(text: &str) -> String {
    let mut out = String::with_capacity(text.len());
    for c in text.chars() {
        match c {
            '&' => out.push_str("&amp;"),
            '<' => out.push_str("&lt;"),
            '>' => out.push_str("&gt;"),
            '"' => out.push_str("&quot;"),
            '\'' => out.push_str("&#39;"),
            _ => out.push(c),
        }
    }
    out
}

/// JSON safe inside a `<script>` element: no `<`, `>` or `&` survive, so the
/// data can never close the element or open a comment.
fn script_json(value: &Value) -> String {
    value
        .to_string()
        .replace('<', "\\u003c")
        .replace('>', "\\u003e")
        .replace('&', "\\u0026")
}

/// Collapses whitespace and cuts at a word boundary near `limit` characters.
fn excerpt(text: &str, limit: usize) -> String {
    let flat = text.split_whitespace().collect::<Vec<_>>().join(" ");
    if flat.chars().count() <= limit {
        return flat;
    }
    let cut: String = flat.chars().take(limit - 1).collect();
    let trimmed = match cut.rfind(' ') {
        Some(space) if space > limit / 2 => &cut[..space],
        _ => cut.as_str(),
    };
    format!("{}…", trimmed.trim_end_matches([',', '.', ';', ':', ' ']))
}

struct Meta<'a> {
    title: String,
    description: String,
    /// Path of the canonical address, or `None` for pages that must not be
    /// indexed.
    canonical: Option<String>,
    image: Option<(String, &'a str, i32, i32)>,
    json_ld: Vec<Value>,
}

fn head(site: &Site, contact: &SiteContactView, meta: &Meta<'_>) -> String {
    let mut out = String::new();
    let title = escape(&meta.title);
    let description = escape(&meta.description);
    let _ = writeln!(out, "<title>{title}</title>");
    let _ = writeln!(
        out,
        r#"<meta name="description" content="{description}" data-seo />"#
    );
    match &meta.canonical {
        Some(path) => {
            let url = escape(&site.url(path));
            let _ = writeln!(out, r#"<link rel="canonical" href="{url}" data-seo />"#);
            let _ = writeln!(
                out,
                r#"<meta property="og:url" content="{url}" data-seo />"#
            );
        }
        None => {
            let _ = writeln!(
                out,
                r#"<meta name="robots" content="noindex, follow" data-seo />"#
            );
        }
    }
    let _ = writeln!(
        out,
        r#"<meta property="og:type" content="website" data-seo />"#
    );
    let _ = writeln!(
        out,
        r#"<meta property="og:site_name" content="{}" data-seo />"#,
        escape(site_name(contact))
    );
    let _ = writeln!(
        out,
        r#"<meta property="og:locale" content="vi_VN" data-seo />"#
    );
    let _ = writeln!(
        out,
        r#"<meta property="og:title" content="{title}" data-seo />"#
    );
    let _ = writeln!(
        out,
        r#"<meta property="og:description" content="{description}" data-seo />"#
    );
    match &meta.image {
        Some((url, alt, width, height)) => {
            let url = escape(url);
            let _ = writeln!(
                out,
                r#"<meta property="og:image" content="{url}" data-seo />"#
            );
            if url.starts_with("https://") {
                let _ = writeln!(
                    out,
                    r#"<meta property="og:image:secure_url" content="{url}" data-seo />"#
                );
            }
            let _ = writeln!(
                out,
                r#"<meta property="og:image:type" content="image/jpeg" data-seo />"#
            );
            let _ = writeln!(
                out,
                r#"<meta property="og:image:width" content="{width}" data-seo />"#
            );
            let _ = writeln!(
                out,
                r#"<meta property="og:image:height" content="{height}" data-seo />"#
            );
            if !alt.is_empty() {
                let _ = writeln!(
                    out,
                    r#"<meta property="og:image:alt" content="{}" data-seo />"#,
                    escape(alt)
                );
            }
            let _ = writeln!(
                out,
                r#"<meta name="twitter:card" content="summary_large_image" data-seo />"#
            );
        }
        None => {
            let _ = writeln!(
                out,
                r#"<meta name="twitter:card" content="summary" data-seo />"#
            );
        }
    }
    for data in &meta.json_ld {
        let _ = writeln!(
            out,
            r#"<script type="application/ld+json" data-seo>{}</script>"#,
            script_json(data)
        );
    }
    out
}

/// Organization data from the contact details staff entered; `None` until a
/// company name exists.
fn organization(site: &Site, contact: &SiteContactView) -> Option<Value> {
    if contact.company_name.is_empty() {
        return None;
    }
    let mut org = json!({
        "@context": "https://schema.org",
        "@type": "Organization",
        "name": contact.company_name,
        "url": site.url("/"),
    });
    if !contact.phone.is_empty() {
        org["telephone"] = json!(contact.phone);
    }
    if !contact.email.is_empty() {
        org["email"] = json!(contact.email);
    }
    if !contact.address.is_empty() {
        org["address"] = json!(
            contact
                .address
                .split_whitespace()
                .collect::<Vec<_>>()
                .join(" ")
        );
    }
    Some(org)
}

fn product_list(out: &mut String, products: &[ProductSummary]) {
    if products.is_empty() {
        return;
    }
    out.push_str("<ul>\n");
    for product in products {
        let _ = writeln!(
            out,
            r#"<li><a href="/products/{}">{}</a> – {} – {} – {}</li>"#,
            escape(&product.slug),
            escape(&product.name),
            escape(category_label(product.category)),
            escape(condition_label(product.condition)),
            escape(&price_label(product.price_vnd)),
        );
    }
    out.push_str("</ul>\n");
}

fn nav() -> &'static str {
    r#"<nav aria-label="Điều hướng website"><a href="/">Trang chủ</a> · <a href="/products">Sản phẩm</a> · <a href="/contact">Liên hệ</a></nav>
"#
}

fn contact_block(out: &mut String, contact: &SiteContactView) {
    let lines = [
        ("Điện thoại", &contact.phone),
        ("Zalo", &contact.zalo_phone),
        ("Email", &contact.email),
        ("Địa chỉ", &contact.address),
        ("Giờ làm việc", &contact.business_hours),
    ];
    if lines.iter().all(|(_, value)| value.is_empty()) {
        return;
    }
    out.push_str("<dl>\n");
    for (label, value) in lines.into_iter().filter(|(_, value)| !value.is_empty()) {
        let _ = writeln!(out, "<dt>{label}</dt><dd>{}</dd>", escape(value));
    }
    out.push_str("</dl>\n");
}

fn wrap(body: String) -> String {
    format!("<div data-prerendered>\n{}{body}</div>", nav())
}

pub fn home(site: &Site, contact: &SiteContactView, latest: &[ProductSummary]) -> Page {
    let name = site_name(contact);
    let meta = Meta {
        title: format!("{name} – Thiết bị pha chế cà phê"),
        description: format!(
            "{name}: máy pha espresso, máy xay, thiết bị pha thủ công, lọc nước, phụ kiện và linh kiện cho quán cà phê và doanh nghiệp."
        ),
        canonical: Some("/".to_owned()),
        image: latest.iter().find_map(|p| {
            p.cover
                .as_ref()
                .map(|c| (site.image(&c.id, "display"), "", c.width, c.height))
        }),
        json_ld: organization(site, contact).into_iter().collect(),
    };
    let mut body = format!("<main>\n<h1>{}</h1>\n", escape(name));
    body.push_str("<h2>Sản phẩm mới cập nhật</h2>\n");
    product_list(&mut body, latest);
    body.push_str(r#"<p><a href="/products">Xem tất cả sản phẩm</a></p>"#);
    body.push_str("\n</main>\n");
    Page {
        status: 200,
        head: head(site, contact, &meta),
        body: wrap(body),
    }
}

/// The catalog. A search query is never indexed; a category filter is its
/// own canonical page.
pub fn products(
    site: &Site,
    contact: &SiteContactView,
    category: Option<Category>,
    searching: bool,
    products: &[ProductSummary],
) -> Page {
    let name = site_name(contact);
    let label = category.map(category_label);
    let heading = label.unwrap_or("Danh mục sản phẩm");
    let canonical = match (searching, label) {
        (true, _) => None,
        (false, Some(_)) => Some(format!(
            "/products?category={}",
            category.map(Category::code).unwrap_or_default()
        )),
        (false, None) => Some("/products".to_owned()),
    };
    let meta = Meta {
        title: format!("{heading} | {name}"),
        description: match label {
            Some(label) => format!("{label} tại {name}: hình ảnh, thông số, tình trạng và giá."),
            None => format!(
                "Thiết bị và phụ kiện pha chế cà phê tại {name}: hình ảnh, thông số, tình trạng và giá."
            ),
        },
        canonical,
        image: None,
        json_ld: Vec::new(),
    };
    let mut body = format!("<main>\n<h1>{}</h1>\n", escape(heading));
    if products.is_empty() {
        body.push_str("<p>Chưa có sản phẩm phù hợp.</p>\n");
    }
    product_list(&mut body, products);
    body.push_str("</main>\n");
    Page {
        status: 200,
        head: head(site, contact, &meta),
        body: wrap(body),
    }
}

pub fn product(site: &Site, contact: &SiteContactView, product: &ProductView) -> Page {
    let name = site_name(contact);
    let path = format!("/products/{}", product.slug);
    let category = category_label(product.category);
    let condition = condition_label(product.condition);
    let identity = [product.brand.as_str(), product.model.as_str()]
        .into_iter()
        .filter(|part| !part.is_empty())
        .collect::<Vec<_>>()
        .join(" ");
    let lead = if !product.summary.is_empty() {
        product.summary.clone()
    } else if !product.description.is_empty() {
        product.description.clone()
    } else {
        [category, &identity, condition]
            .into_iter()
            .filter(|part| !part.is_empty())
            .collect::<Vec<_>>()
            .join(", ")
    };
    let description = excerpt(
        &format!(
            "{lead} Tình trạng: {condition}. Giá: {}.",
            price_label(product.price_vnd)
        ),
        DESCRIPTION_LIMIT,
    );
    let images: Vec<String> = product
        .images
        .iter()
        .map(|image| site.image(&image.id, "display"))
        .collect();
    let mut data = json!({
        "@context": "https://schema.org",
        "@type": "Product",
        "name": product.name,
        "url": site.url(&path),
    });
    if !lead.is_empty() {
        data["description"] = json!(excerpt(&lead, 5000));
    }
    if !images.is_empty() {
        data["image"] = json!(images);
    }
    if !product.brand.is_empty() {
        data["brand"] = json!({ "@type": "Brand", "name": product.brand });
    }
    if !product.model.is_empty() {
        data["model"] = json!(product.model);
    }
    data["category"] = json!(category);
    // An offer only with a price staff entered. Availability is not tracked,
    // so it is left out rather than guessed.
    if let Some(price) = product.price_vnd {
        let mut offer = json!({
            "@type": "Offer",
            "price": price,
            "priceCurrency": "VND",
            "url": site.url(&path),
        });
        offer["itemCondition"] = json!(condition_schema(product.condition));
        data["offers"] = offer;
    }
    let breadcrumbs = json!({
        "@context": "https://schema.org",
        "@type": "BreadcrumbList",
        "itemListElement": [
            { "@type": "ListItem", "position": 1, "name": "Sản phẩm", "item": site.url("/products") },
            { "@type": "ListItem", "position": 2, "name": product.name, "item": site.url(&path) },
        ],
    });
    let meta = Meta {
        title: if identity.is_empty() || product.name.contains(&identity) {
            format!("{} | {name}", product.name)
        } else {
            format!("{} – {identity} | {name}", product.name)
        },
        description,
        canonical: Some(path),
        image: product.images.first().map(|image| {
            (
                site.image(&image.id, "display"),
                image.alt_text.as_str(),
                image.width,
                image.height,
            )
        }),
        json_ld: vec![data, breadcrumbs],
    };
    let mut body = String::from("<main>\n<article>\n");
    let _ = writeln!(body, "<h1>{}</h1>", escape(&product.name));
    let mut facts = vec![
        ("Nhóm sản phẩm", category.to_owned()),
        ("Tình trạng", condition.to_owned()),
        ("Giá", price_label(product.price_vnd)),
    ];
    if !product.brand.is_empty() {
        facts.push(("Thương hiệu", product.brand.clone()));
    }
    if !product.model.is_empty() {
        facts.push(("Model", product.model.clone()));
    }
    body.push_str("<dl>\n");
    for (label, value) in &facts {
        let _ = writeln!(body, "<dt>{label}</dt><dd>{}</dd>", escape(value));
    }
    body.push_str("</dl>\n");
    if !product.summary.is_empty() {
        let _ = writeln!(body, "<p>{}</p>", escape(&product.summary));
    }
    for paragraph in product
        .description
        .split("\n\n")
        .map(str::trim)
        .filter(|p| !p.is_empty())
    {
        let _ = writeln!(body, "<p>{}</p>", escape(paragraph));
    }
    if !product.specifications.is_empty() {
        body.push_str("<h2>Thông số kỹ thuật</h2>\n<table>\n");
        for spec in &product.specifications {
            let _ = writeln!(
                body,
                "<tr><th scope=\"row\">{}</th><td>{}</td></tr>",
                escape(&spec.label),
                escape(&spec.value)
            );
        }
        body.push_str("</table>\n");
    }
    for image in &product.images {
        let _ = writeln!(
            body,
            r#"<img src="/media/catalog/{}/display" alt="{}" width="{}" height="{}" loading="lazy" />"#,
            image.id,
            escape(&image.alt_text),
            image.width,
            image.height
        );
    }
    body.push_str("</article>\n");
    contact_block(&mut body, contact);
    body.push_str("</main>\n");
    Page {
        status: 200,
        head: head(site, contact, &meta),
        body: wrap(body),
    }
}

pub fn contact(site: &Site, contact: &SiteContactView) -> Page {
    let name = site_name(contact);
    let meta = Meta {
        title: format!("Liên hệ | {name}"),
        description: excerpt(
            &format!(
                "Liên hệ {name} để được tư vấn thiết bị pha chế cà phê.{}{}",
                if contact.phone.is_empty() {
                    String::new()
                } else {
                    format!(" Điện thoại: {}.", contact.phone)
                },
                if contact.address.is_empty() {
                    String::new()
                } else {
                    format!(" Địa chỉ: {}.", contact.address)
                },
            ),
            DESCRIPTION_LIMIT,
        ),
        canonical: Some("/contact".to_owned()),
        image: None,
        json_ld: organization(site, contact).into_iter().collect(),
    };
    let mut body = String::from("<main>\n<h1>Liên hệ</h1>\n");
    contact_block(&mut body, contact);
    body.push_str("</main>\n");
    Page {
        status: 200,
        head: head(site, contact, &meta),
        body: wrap(body),
    }
}

/// A product that does not exist or is not published.
pub fn product_not_found(site: &Site, contact: &SiteContactView) -> Page {
    let meta = Meta {
        title: format!("Không tìm thấy sản phẩm | {}", site_name(contact)),
        description: "Sản phẩm này không tồn tại hoặc không còn hiển thị.".to_owned(),
        canonical: None,
        image: None,
        json_ld: Vec::new(),
    };
    Page {
        status: 404,
        head: head(site, contact, &meta),
        body: wrap(
            r#"<main><h1>Không tìm thấy sản phẩm</h1><p><a href="/products">Xem danh mục sản phẩm</a></p></main>
"#
            .to_owned(),
        ),
    }
}

/// Places a page into the application's `index.html`: replaces `<title>`,
/// adds the tags before `</head>` and the content inside the root element.
pub fn document(template: &str, page: &Page) -> Option<String> {
    let title_start = template.find("<title>")?;
    let title_end = template[title_start..].find("</title>")? + title_start + "</title>".len();
    let without_title = format!("{}{}", &template[..title_start], &template[title_end..]);
    let head_end = without_title.find("</head>")?;
    let with_head = format!(
        "{}{}{}",
        &without_title[..head_end],
        page.head,
        &without_title[head_end..]
    );
    const ROOT: &str = r#"<div id="root"></div>"#;
    let root = with_head.find(ROOT)?;
    let inner = root + r#"<div id="root">"#.len();
    Some(format!(
        "{}{}{}",
        &with_head[..inner],
        page.body,
        &with_head[inner..]
    ))
}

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

#[cfg(test)]
mod tests {
    use super::*;
    use chrono::Utc;
    use uuid::Uuid;
    use vietstar_catalog::{
        ImageView,
        domain::{ProductStatus, Specification},
    };

    fn site() -> Site {
        Site {
            origin: "https://vietstar.example".into(),
        }
    }

    fn sample_contact() -> SiteContactView {
        SiteContactView {
            company_name: "Vietstar".into(),
            phone: "0901 234 567".into(),
            email: String::new(),
            address: "Quận 1\nTP.HCM".into(),
            business_hours: String::new(),
            map_url: String::new(),
            zalo_phone: "0901 234 567".into(),
            version: 1,
            updated_at: Some(Utc::now()),
        }
    }

    fn sample_product() -> ProductView {
        let now = Utc::now();
        ProductView {
            id: Uuid::now_v7(),
            slug: "mahlkonig-ek43".into(),
            name: "Máy xay <EK43> & \"Turkish\"".into(),
            brand: "Mahlkönig".into(),
            model: "EK43".into(),
            category: Category::Grinder,
            condition: Condition::Used,
            summary: "Máy xay đã qua sử dụng, bảo dưỡng 2026.".into(),
            description: "Đoạn một.\n\nĐoạn </script><script>alert(1)</script> hai.".into(),
            specifications: vec![Specification {
                label: "Công suất".into(),
                value: "1300 W".into(),
            }],
            price_vnd: Some(45_000_000),
            status: ProductStatus::Published,
            published_at: Some(now),
            version: 3,
            created_at: now,
            updated_at: now,
            images: vec![ImageView {
                id: Uuid::now_v7(),
                position: 0,
                alt_text: "Mặt trước \"EK43\"".into(),
                width: 1600,
                height: 1200,
            }],
        }
    }

    #[test]
    fn prices_group_thousands_or_ask_for_a_quote() {
        assert_eq!(price_label(Some(45_000_000)), "45.000.000 ₫");
        assert_eq!(price_label(Some(999)), "999 ₫");
        assert_eq!(price_label(Some(1_000)), "1.000 ₫");
        assert_eq!(price_label(None), "Liên hệ báo giá");
    }

    #[test]
    fn product_pages_carry_escaped_metadata_and_structured_data() {
        let page = product(&site(), &sample_contact(), &sample_product());
        assert_eq!(page.status, 200);
        assert!(page.head.contains("<title>Máy xay &lt;EK43&gt; &amp; &quot;Turkish&quot; – Mahlkönig EK43 | Vietstar</title>"));
        assert!(page.head.contains(r#"<link rel="canonical" href="https://vietstar.example/products/mahlkonig-ek43" data-seo />"#));
        assert!(
            page.head.contains(
                r#"property="og:image" content="https://vietstar.example/media/catalog/"#
            )
        );
        assert!(page.head.contains("og:image:secure_url"));
        assert!(
            page.head
                .contains(r#"content="Mặt trước &quot;EK43&quot;""#)
        );
        assert!(page.head.contains(r#""priceCurrency":"VND""#));
        assert!(page.head.contains("https://schema.org/UsedCondition"));
        assert!(!page.head.contains("availability"));
        // Nothing from the data can end the script element.
        let scripts = page.head.matches("</script>").count();
        assert_eq!(scripts, 2);
        assert!(!page.body.contains("<script>"));
        assert!(
            page.body
                .contains("<h1>Máy xay &lt;EK43&gt; &amp; &quot;Turkish&quot;</h1>")
        );
        assert!(page.body.contains("<td>1300 W</td>"));
        assert!(page.body.contains("45.000.000 ₫"));
        let description = page
            .head
            .lines()
            .find(|l| l.contains(r#"name="description""#))
            .unwrap();
        assert!(description.chars().count() < DESCRIPTION_LIMIT + 80);
    }

    #[test]
    fn products_without_price_or_photos_omit_what_is_unknown() {
        let mut quiet = sample_product();
        quiet.price_vnd = None;
        quiet.images.clear();
        quiet.brand.clear();
        let page = product(&site(), &sample_contact(), &quiet);
        assert!(!page.head.contains("\"offers\""));
        assert!(!page.head.contains("og:image\""));
        assert!(!page.head.contains("\"brand\""));
        assert!(page.body.contains("Liên hệ báo giá"));
    }

    #[test]
    fn missing_products_are_404_and_not_indexed() {
        let page = product_not_found(&site(), &sample_contact());
        assert_eq!(page.status, 404);
        assert!(
            page.head
                .contains(r#"<meta name="robots" content="noindex, follow" data-seo />"#)
        );
        assert!(!page.head.contains("canonical"));
    }

    #[test]
    fn searches_are_not_indexed_and_categories_are_canonical() {
        let searched = products(&site(), &sample_contact(), None, true, &[]);
        assert!(searched.head.contains("noindex"));
        let grinders = products(
            &site(),
            &sample_contact(),
            Some(Category::Grinder),
            false,
            &[],
        );
        assert!(
            grinders
                .head
                .contains("href=\"https://vietstar.example/products?category=grinder\"")
        );
        assert!(
            grinders
                .head
                .contains("<title>Máy xay cà phê | Vietstar</title>")
        );
        // An unknown category in the query never reaches the renderer
        // (`Category::parse` drops it), so the page is the plain list.
        let unknown = products(&site(), &sample_contact(), None, false, &[]);
        assert!(
            unknown
                .head
                .contains("href=\"https://vietstar.example/products\"")
        );
    }

    #[test]
    fn organization_data_needs_a_company_name() {
        let page = contact_page_with(SiteContactView {
            company_name: String::new(),
            ..sample_contact()
        });
        assert!(!page.head.contains("Organization"));
        let page = contact_page_with(sample_contact());
        assert!(page.head.contains(r#""@type":"Organization""#));
        assert!(page.head.contains(r#""address":"Quận 1 TP.HCM""#));
    }

    fn contact_page_with(view: SiteContactView) -> Page {
        super::contact(&site(), &view)
    }

    #[test]
    fn documents_replace_the_title_and_fill_the_root() {
        let template = "<html><head><meta charset=\"UTF-8\" />\n<title>Vietstar One</title>\n<script type=\"module\" src=\"/assets/app.js\"></script></head><body><div id=\"root\"></div></body></html>";
        let page = Page {
            status: 200,
            head: "<title>T</title>\n".into(),
            body: "<p>x</p>".into(),
        };
        let html = document(template, &page).unwrap();
        assert_eq!(html.matches("<title>").count(), 1);
        assert!(html.contains("<title>T</title>\n</head>"));
        assert!(html.contains(r#"<div id="root"><p>x</p></div>"#));
        assert!(document("<html></html>", &page).is_none());
    }

    #[test]
    fn sitemap_and_robots_point_at_the_public_origin() {
        let entries = vec![vietstar_catalog::PublishedEntry {
            slug: "a&b".into(),
            updated_at: Utc::now(),
        }];
        let xml = sitemap_products(&site(), &entries);
        assert!(xml.contains("<loc>https://vietstar.example/products/a&amp;b</loc>"));
        let pages = sitemap_pages(&site(), &["grinder".into(), "unknown".into()]);
        assert!(pages.contains("<loc>https://vietstar.example/</loc>"));
        assert!(pages.contains("<loc>https://vietstar.example/products?category=grinder</loc>"));
        assert!(!pages.contains("unknown"));
        let index = sitemap_index(&site(), 2);
        assert!(index.contains("<loc>https://vietstar.example/sitemaps/pages.xml</loc>"));
        assert!(index.contains("<loc>https://vietstar.example/sitemaps/products-2.xml</loc>"));
        assert!(!index.contains("products-3"));
        let robots = robots(&site());
        for path in ["/admin", "/profile", "/sessions", "/login", "/api/"] {
            assert!(robots.contains(&format!("Disallow: {path}\n")), "{path}");
        }
        assert!(!robots.contains("/account"));
        assert!(robots.ends_with("Sitemap: https://vietstar.example/sitemap.xml\n"));
    }

    #[test]
    fn excerpts_cut_at_words() {
        assert_eq!(excerpt("  a \n b  ", 10), "a b");
        let long = "từ ".repeat(100);
        let cut = excerpt(&long, 50);
        assert!(cut.ends_with('…') && cut.chars().count() <= 50);
    }
}
