//! Inline tests of the renderer; the HTML snapshots live in
//! `website/snapshot_tests.rs`.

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
    assert!(page.head.contains(
        "<title>Máy xay &lt;EK43&gt; &amp; &quot;Turkish&quot; – Mahlkönig EK43 | Vietstar</title>"
    ));
    assert!(page.head.contains(r#"<link rel="canonical" href="https://vietstar.example/products/mahlkonig-ek43" data-seo />"#));
    assert!(
        page.head
            .contains(r#"property="og:image" content="https://vietstar.example/media/catalog/"#)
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
