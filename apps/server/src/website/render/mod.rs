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
    tag(&mut out, "name", "description", &description);
    match &meta.canonical {
        Some(path) => {
            let url = escape(&site.url(path));
            let _ = writeln!(out, r#"<link rel="canonical" href="{url}" data-seo />"#);
            tag(&mut out, "property", "og:url", &url);
        }
        None => tag(&mut out, "name", "robots", "noindex, follow"),
    }
    tag(&mut out, "property", "og:type", "website");
    tag(
        &mut out,
        "property",
        "og:site_name",
        &escape(site_name(contact)),
    );
    tag(&mut out, "property", "og:locale", "vi_VN");
    tag(&mut out, "property", "og:title", &title);
    tag(&mut out, "property", "og:description", &description);
    match &meta.image {
        Some(image) => image_tags(&mut out, image),
        None => tag(&mut out, "name", "twitter:card", "summary"),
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

/// One `<meta>` tag; `content` must already be escaped.
fn tag(out: &mut String, attribute: &str, key: &str, content: &str) {
    let _ = writeln!(
        out,
        r#"<meta {attribute}="{key}" content="{content}" data-seo />"#
    );
}

/// Open Graph and Twitter tags for the page's photograph.
fn image_tags(out: &mut String, (url, alt, width, height): &(String, &str, i32, i32)) {
    let url = escape(url);
    tag(out, "property", "og:image", &url);
    if url.starts_with("https://") {
        tag(out, "property", "og:image:secure_url", &url);
    }
    tag(out, "property", "og:image:type", "image/jpeg");
    tag(out, "property", "og:image:width", &width.to_string());
    tag(out, "property", "og:image:height", &height.to_string());
    if !alt.is_empty() {
        tag(out, "property", "og:image:alt", &escape(alt));
    }
    tag(out, "name", "twitter:card", "summary_large_image");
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

/// The website section a page belongs to, marked in the navigation.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Section {
    Home,
    Products,
    Contact,
}

const NAV: [(Section, &str, &str); 3] = [
    (Section::Home, "/", "Trang chủ"),
    (Section::Products, "/products", "Sản phẩm"),
    (Section::Contact, "/contact", "Liên hệ"),
];

/// The site header in the structure of the React site header
/// (`apps/web/src/pages/site/site-header.tsx`): brand, theme control, staff
/// portal link, menu button and navigation, so the page keeps its layout when
/// the application replaces this content. The web application's `index.css`
/// styles it, and its E2E spec `website-first-paint.spec.ts` compares the
/// two. The theme control and the menu button work only in the application,
/// so they are disabled here; as in the application with its menu closed, the
/// navigation is shown from 768 px. The theme icon, which shows the visitor's
/// saved choice, is left to the application.
fn header(current: Section) -> String {
    let mut out = String::from(
        r#"<header><div>
<a href="/" data-site-mark><span aria-hidden="true">V</span><span><span>Vietstar</span> <span>Thiết bị cà phê</span></span></a>
<div data-site-tools><span><label for="site-theme">Giao diện</label><span aria-hidden="true"></span><select id="site-theme" disabled><option value="light">Sáng</option><option value="dark">Tối</option><option value="system">Theo hệ thống</option></select></span><a href="/dashboard" rel="nofollow"><svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m10 17 5-5-5-5"/><path d="M15 12H3"/><path d="M15 3h4a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2h-4"/></svg><span>Cổng nhân viên</span></a><button type="button" aria-label="Menu điều hướng" disabled><svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 5h16"/><path d="M4 12h16"/><path d="M4 19h16"/></svg></button></div>
<div data-site-nav><nav aria-label="Điều hướng website"><ul>
"#,
    );
    for (section, href, label) in NAV {
        let marker = if current == section {
            r#" aria-current="page""#
        } else {
            ""
        };
        let _ = writeln!(out, r#"<li><a href="{href}"{marker}>{label}</a></li>"#);
    }
    out.push_str("</ul></nav></div>\n</div></header>\n");
    out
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

fn wrap(current: Section, body: String) -> String {
    format!("<div data-prerendered>\n{}{body}</div>", header(current))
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
