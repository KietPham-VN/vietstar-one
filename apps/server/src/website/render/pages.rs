//! The home, catalog, contact and not-found pages.

use super::*;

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
                .map(|c| (site.image(c.id), "", c.width, c.height))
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
        body: wrap(Section::Home, body),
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
        body: wrap(Section::Products, body),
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
        body: wrap(Section::Contact, body),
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
        body: wrap(Section::Products,
            r#"<main><h1>Không tìm thấy sản phẩm</h1><p><a href="/products">Xem danh mục sản phẩm</a></p></main>
"#
            .to_owned(),
        ),
    }
}
