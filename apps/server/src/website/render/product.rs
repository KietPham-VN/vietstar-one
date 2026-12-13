//! The product page: metadata, structured data and the crawlable body.

use super::*;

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
    let lead = lead(product, category, condition, &identity);
    let description = excerpt(
        &format!(
            "{lead} Tình trạng: {condition}. Giá: {}.",
            price_label(product.price_vnd)
        ),
        DESCRIPTION_LIMIT,
    );
    let json_ld = vec![
        structured_data(site, product, &path, &lead, category),
        breadcrumbs(site, product, &path),
    ];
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
                site.image(image.id),
                image.alt_text.as_str(),
                image.width,
                image.height,
            )
        }),
        json_ld,
    };
    let mut body = article(product, category, condition);
    contact_block(&mut body, contact);
    body.push_str("</main>\n");
    Page {
        status: 200,
        head: head(site, contact, &meta),
        body: wrap(Section::Products, body),
    }
}

/// What the page says first: the summary, else the description, else the
/// facts staff entered.
fn lead(product: &ProductView, category: &str, condition: &str, identity: &str) -> String {
    if !product.summary.is_empty() {
        product.summary.clone()
    } else if !product.description.is_empty() {
        product.description.clone()
    } else {
        [category, identity, condition]
            .into_iter()
            .filter(|part| !part.is_empty())
            .collect::<Vec<_>>()
            .join(", ")
    }
}

/// Product structured data. An offer appears only with a price staff
/// entered; availability is not tracked, so it is left out.
fn structured_data(
    site: &Site,
    product: &ProductView,
    path: &str,
    lead: &str,
    category: &str,
) -> Value {
    let images: Vec<String> = product
        .images
        .iter()
        .map(|image| site.image(image.id))
        .collect();
    let mut data = json!({
        "@context": "https://schema.org",
        "@type": "Product",
        "name": product.name,
        "url": site.url(path),
    });
    if !lead.is_empty() {
        data["description"] = json!(excerpt(lead, 5000));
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
    if let Some(price) = product.price_vnd {
        let mut offer = json!({
            "@type": "Offer",
            "price": price,
            "priceCurrency": "VND",
            "url": site.url(path),
        });
        offer["itemCondition"] = json!(condition_schema(product.condition));
        data["offers"] = offer;
    }
    data
}

fn breadcrumbs(site: &Site, product: &ProductView, path: &str) -> Value {
    json!({
        "@context": "https://schema.org",
        "@type": "BreadcrumbList",
        "itemListElement": [
            { "@type": "ListItem", "position": 1, "name": "Sản phẩm", "item": site.url("/products") },
            { "@type": "ListItem", "position": 2, "name": product.name, "item": site.url(path) },
        ],
    })
}

/// The crawlable article: facts, summary, description, specifications and
/// photographs, as staff entered them.
fn article(product: &ProductView, category: &str, condition: &str) -> String {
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
            r#"<img src="{}" alt="{}" width="{}" height="{}" loading="lazy" />"#,
            Variant::Display.path(image.id),
            escape(&image.alt_text),
            image.width,
            image.height
        );
    }
    body.push_str("</article>\n");
    body
}
