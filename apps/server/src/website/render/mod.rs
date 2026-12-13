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
    media::Variant,
};

mod pages;
mod product;
mod sitemap;

pub use pages::{contact, home, product_not_found, products};
pub use product::product;
pub use sitemap::{STAFF_PATHS, robots, sitemap_index, sitemap_pages, sitemap_products};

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

    fn image(&self, id: uuid::Uuid) -> String {
        self.url(&Variant::Display.path(id))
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

#[cfg(test)]
mod tests;
