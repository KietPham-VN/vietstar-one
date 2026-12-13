//! Byte-for-byte snapshots of the server-rendered website (SEO metadata,
//! structured data, crawlable markup, sitemaps, robots.txt) for fixed input.
//! A refactor must not change them. After an intended change, regenerate with
//! `UPDATE_SNAPSHOTS=1 cargo test -p vietstar-server snapshot` and review the
//! diff of `apps/server/src/website/snapshots/`.

use super::render::{self, Page, Site};
use chrono::{DateTime, TimeZone, Utc};
use std::path::PathBuf;
use uuid::Uuid;
use vietstar_catalog::{
    ImageView, ProductSummary, ProductView, PublishedEntry, SiteContactView,
    domain::{Category, Condition, ProductStatus, Specification},
};

fn at(day: u32) -> DateTime<Utc> {
    Utc.with_ymd_and_hms(2026, 11, day, 8, 30, 0).unwrap()
}

fn id(n: u128) -> Uuid {
    Uuid::from_u128(0x0190_0000_0000_7000_8000_0000_0000_0000 + n)
}

fn site() -> Site {
    Site {
        origin: "https://vietstar.example".into(),
    }
}

fn contact() -> SiteContactView {
    SiteContactView {
        company_name: "Vietstar & Co".into(),
        phone: "0901 234 567".into(),
        email: "sales@vietstar.example".into(),
        address: "12 Lê Lợi, Quận 1\nTP. Hồ Chí Minh".into(),
        business_hours: "Thứ Hai – Thứ Bảy, 8:00–17:30".into(),
        map_url: "https://maps.app.goo.gl/example".into(),
        zalo_phone: "0901234567".into(),
        version: 4,
        updated_at: Some(at(2)),
    }
}

fn empty_contact() -> SiteContactView {
    SiteContactView {
        company_name: String::new(),
        phone: String::new(),
        email: String::new(),
        address: String::new(),
        business_hours: String::new(),
        map_url: String::new(),
        zalo_phone: String::new(),
        version: 0,
        updated_at: None,
    }
}

fn image(n: u128, position: i32) -> ImageView {
    ImageView {
        id: id(n),
        position,
        alt_text: format!("Ảnh <{n}> \"mặt trước\""),
        width: 1600,
        height: 1200,
    }
}

fn summary(n: u128, category: &str, condition: &str, price: Option<i64>) -> ProductSummary {
    ProductSummary {
        id: id(n),
        slug: format!("san-pham-{n}"),
        name: format!("Máy pha <{n}> & \"Espresso\""),
        brand: "La Marzocco".into(),
        model: format!("Linea {n}"),
        category: Category::parse(category).unwrap(),
        condition: Condition::parse(condition).unwrap(),
        summary: "Bảo dưỡng định kỳ, kèm phụ kiện.".into(),
        price_vnd: price,
        status: ProductStatus::Published,
        published_at: Some(at(3)),
        version: 2,
        updated_at: at(5),
        cover: Some(image(100 + n, 0)),
        image_count: 2,
    }
}

fn product() -> ProductView {
    ProductView {
        id: id(1),
        slug: "mahlkonig-ek43".into(),
        name: "Máy xay <EK43> & \"Turkish\"".into(),
        brand: "Mahlkönig".into(),
        model: "EK43".into(),
        category: Category::Grinder,
        condition: Condition::Used,
        summary: "Máy xay đã qua sử dụng, bảo dưỡng 2026.".into(),
        description: "Đoạn một.\n\nĐoạn </script><script>alert(1)</script> hai.".into(),
        specifications: vec![
            Specification {
                label: "Công suất".into(),
                value: "1300 W".into(),
            },
            Specification {
                label: "Điện áp".into(),
                value: "220 V".into(),
            },
        ],
        price_vnd: Some(45_000_000),
        status: ProductStatus::Published,
        published_at: Some(at(3)),
        version: 3,
        created_at: at(1),
        updated_at: at(6),
        images: vec![image(11, 0), image(12, 1)],
    }
}

fn page_text(page: &Page) -> String {
    format!(
        "status: {}\n--- head\n{}\n--- body\n{}\n",
        page.status, page.head, page.body
    )
}

fn check(name: &str, actual: &str) {
    let path = PathBuf::from(env!("CARGO_MANIFEST_DIR"))
        .join("src/website/snapshots")
        .join(format!("{name}.snap"));
    if std::env::var_os("UPDATE_SNAPSHOTS").is_some() {
        std::fs::create_dir_all(path.parent().unwrap()).unwrap();
        std::fs::write(&path, actual).unwrap();
        return;
    }
    let expected = std::fs::read_to_string(&path)
        .unwrap_or_else(|_| {
            panic!(
                "missing snapshot {}; run with UPDATE_SNAPSHOTS=1",
                path.display()
            )
        })
        .replace("\r\n", "\n");
    assert!(
        expected == actual,
        "website output for {name} changed; compare with {}",
        path.display()
    );
}

#[test]
fn snapshot_home_products_and_contact_pages() {
    let latest = [
        summary(2, "espresso_machine", "refurbished", Some(120_000_000)),
        summary(3, "grinder", "new", None),
    ];
    check(
        "home",
        &page_text(&render::home(&site(), &contact(), &latest)),
    );
    check(
        "home-empty",
        &page_text(&render::home(&site(), &empty_contact(), &[])),
    );
    check(
        "products",
        &page_text(&render::products(&site(), &contact(), None, false, &latest)),
    );
    check(
        "products-category",
        &page_text(&render::products(
            &site(),
            &contact(),
            Some(Category::Grinder),
            false,
            &latest[1..],
        )),
    );
    check(
        "products-search",
        &page_text(&render::products(
            &site(),
            &contact(),
            Some(Category::Grinder),
            true,
            &[],
        )),
    );
    check("contact", &page_text(&render::contact(&site(), &contact())));
}

#[test]
fn snapshot_product_and_missing_product_pages() {
    check(
        "product",
        &page_text(&render::product(&site(), &contact(), &product())),
    );
    let mut bare = product();
    bare.price_vnd = None;
    bare.images.clear();
    bare.specifications.clear();
    bare.condition = Condition::New;
    check(
        "product-bare",
        &page_text(&render::product(&site(), &empty_contact(), &bare)),
    );
    check(
        "product-not-found",
        &page_text(&render::product_not_found(&site(), &contact())),
    );
}

#[test]
fn snapshot_sitemaps_robots_and_document() {
    check("sitemap-index", &render::sitemap_index(&site(), 2));
    check(
        "sitemap-pages",
        &render::sitemap_pages(&site(), &["grinder".into(), "espresso-machine".into()]),
    );
    let entries = [
        PublishedEntry {
            slug: "mahlkonig-ek43".into(),
            updated_at: at(6),
        },
        PublishedEntry {
            slug: "san-pham-2".into(),
            updated_at: at(5),
        },
    ];
    check(
        "sitemap-products",
        &render::sitemap_products(&site(), &entries),
    );
    check("robots", &render::robots(&site()));
    let template = "<!doctype html><html><head><title>App</title></head><body><div id=\"root\"></div></body></html>";
    let page = render::product(&site(), &contact(), &product());
    check(
        "document",
        &render::document(template, &page).unwrap_or_default(),
    );
}
