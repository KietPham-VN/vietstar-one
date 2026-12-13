//! Read models returned by catalog commands and queries.

use crate::{
    database,
    domain::{Category, Condition, ProductStatus, Specification},
};
use chrono::{DateTime, Utc};
use serde::{Deserialize, Serialize};
use sqlx::PgConnection;
use uuid::Uuid;
use vietstar_application::ApplicationError;

/// Stored as text and decoded at the row boundary, so a value outside the
/// enum is a database error rather than a string the callers must check.
macro_rules! text_column {
    ($($name:ident),+) => {$(
        impl sqlx::Type<sqlx::Postgres> for $name {
            fn type_info() -> sqlx::postgres::PgTypeInfo {
                <&str as sqlx::Type<sqlx::Postgres>>::type_info()
            }

            fn compatible(ty: &sqlx::postgres::PgTypeInfo) -> bool {
                <&str as sqlx::Type<sqlx::Postgres>>::compatible(ty)
            }
        }

        impl<'r> sqlx::Decode<'r, sqlx::Postgres> for $name {
            fn decode(value: sqlx::postgres::PgValueRef<'r>) -> Result<Self, sqlx::error::BoxDynError> {
                let code = <&str as sqlx::Decode<sqlx::Postgres>>::decode(value)?;
                Self::parse(code)
                    .map_err(|_| format!("unknown {} {code:?}", stringify!($name)).into())
            }
        }
    )+};
}

text_column!(Category, Condition, ProductStatus);

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, sqlx::FromRow)]
pub struct ImageView {
    pub id: Uuid,
    pub position: i32,
    pub alt_text: String,
    pub width: i32,
    pub height: i32,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct ProductView {
    pub id: Uuid,
    pub slug: String,
    pub name: String,
    pub brand: String,
    pub model: String,
    pub category: Category,
    pub condition: Condition,
    pub summary: String,
    pub description: String,
    pub specifications: Vec<Specification>,
    pub price_vnd: Option<i64>,
    pub status: ProductStatus,
    pub published_at: Option<DateTime<Utc>>,
    pub version: i64,
    pub created_at: DateTime<Utc>,
    pub updated_at: DateTime<Utc>,
    /// Ordered by position; the first is the cover.
    pub images: Vec<ImageView>,
}

/// A row of a product list, with its cover image.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct ProductSummary {
    pub id: Uuid,
    pub slug: String,
    pub name: String,
    pub brand: String,
    pub model: String,
    pub category: Category,
    pub condition: Condition,
    pub summary: String,
    pub price_vnd: Option<i64>,
    pub status: ProductStatus,
    pub published_at: Option<DateTime<Utc>>,
    pub version: i64,
    pub updated_at: DateTime<Utc>,
    pub cover: Option<ImageView>,
    pub image_count: i64,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct SiteContactView {
    pub company_name: String,
    pub phone: String,
    pub email: String,
    pub address: String,
    pub business_hours: String,
    pub map_url: String,
    pub zalo_phone: String,
    /// Zero until the details are first saved.
    pub version: i64,
    pub updated_at: Option<DateTime<Utc>>,
}

#[derive(sqlx::FromRow)]
struct ProductRow {
    id: Uuid,
    slug: String,
    name: String,
    brand: String,
    model: String,
    category: Category,
    condition: Condition,
    summary: String,
    description: String,
    specifications: sqlx::types::Json<Vec<Specification>>,
    price_vnd: Option<i64>,
    status: ProductStatus,
    published_at: Option<DateTime<Utc>>,
    version: i64,
    created_at: DateTime<Utc>,
    updated_at: DateTime<Utc>,
}

pub(crate) async fn images(
    connection: &mut PgConnection,
    product: Uuid,
) -> Result<Vec<ImageView>, ApplicationError> {
    sqlx::query_as(
        "SELECT id, position, alt_text, width, height FROM catalog_product_images
         WHERE product_id = $1 ORDER BY position",
    )
    .bind(product)
    .fetch_all(connection)
    .await
    .map_err(database)
}

async fn hydrate(
    connection: &mut PgConnection,
    row: Option<ProductRow>,
) -> Result<Option<ProductView>, ApplicationError> {
    let Some(row) = row else {
        return Ok(None);
    };
    let images = images(connection, row.id).await?;
    Ok(Some(ProductView {
        id: row.id,
        slug: row.slug,
        name: row.name,
        brand: row.brand,
        model: row.model,
        category: row.category,
        condition: row.condition,
        summary: row.summary,
        description: row.description,
        specifications: row.specifications.0,
        price_vnd: row.price_vnd,
        status: row.status,
        published_at: row.published_at,
        version: row.version,
        created_at: row.created_at,
        updated_at: row.updated_at,
        images,
    }))
}

pub(crate) async fn load_product(
    connection: &mut PgConnection,
    id: Uuid,
) -> Result<Option<ProductView>, ApplicationError> {
    let row = sqlx::query_as(concat!(product_select!(), "WHERE id = $1"))
        .bind(id)
        .fetch_optional(&mut *connection)
        .await
        .map_err(database)?;
    hydrate(connection, row).await
}

pub(crate) async fn load_published(
    connection: &mut PgConnection,
    slug: &str,
) -> Result<Option<ProductView>, ApplicationError> {
    let row = sqlx::query_as(concat!(
        product_select!(),
        "WHERE slug = $1 AND status = 'published'"
    ))
    .bind(slug)
    .fetch_optional(&mut *connection)
    .await
    .map_err(database)?;
    hydrate(connection, row).await
}

#[derive(sqlx::FromRow)]
pub(crate) struct SummaryRow {
    pub id: Uuid,
    pub slug: String,
    pub name: String,
    pub brand: String,
    pub model: String,
    pub category: Category,
    pub condition: Condition,
    pub summary: String,
    pub price_vnd: Option<i64>,
    pub status: ProductStatus,
    pub published_at: Option<DateTime<Utc>>,
    pub version: i64,
    pub updated_at: DateTime<Utc>,
    pub image_count: i64,
    pub cover_id: Option<Uuid>,
    pub cover_alt: Option<String>,
    pub cover_width: Option<i32>,
    pub cover_height: Option<i32>,
}

impl From<SummaryRow> for ProductSummary {
    fn from(row: SummaryRow) -> Self {
        let cover = match (
            row.cover_id,
            row.cover_alt,
            row.cover_width,
            row.cover_height,
        ) {
            (Some(id), Some(alt_text), Some(width), Some(height)) => Some(ImageView {
                id,
                position: 0,
                alt_text,
                width,
                height,
            }),
            _ => None,
        };
        Self {
            id: row.id,
            slug: row.slug,
            name: row.name,
            brand: row.brand,
            model: row.model,
            category: row.category,
            condition: row.condition,
            summary: row.summary,
            price_vnd: row.price_vnd,
            status: row.status,
            published_at: row.published_at,
            version: row.version,
            updated_at: row.updated_at,
            cover,
            image_count: row.image_count,
        }
    }
}

#[derive(sqlx::FromRow)]
struct SiteContactRow {
    company_name: String,
    phone: String,
    email: String,
    address: String,
    business_hours: String,
    map_url: String,
    zalo_phone: String,
    version: i64,
    updated_at: DateTime<Utc>,
}

pub(crate) async fn load_site_contact(
    connection: &mut PgConnection,
) -> Result<SiteContactView, ApplicationError> {
    let row: Option<SiteContactRow> = sqlx::query_as(
        "SELECT company_name, phone, email, address, business_hours, map_url, zalo_phone, version, updated_at
         FROM catalog_site_settings WHERE id = 1",
    )
    .fetch_optional(connection)
    .await
    .map_err(database)?;
    Ok(match row {
        Some(row) => SiteContactView {
            company_name: row.company_name,
            phone: row.phone,
            email: row.email,
            address: row.address,
            business_hours: row.business_hours,
            map_url: row.map_url,
            zalo_phone: row.zalo_phone,
            version: row.version,
            updated_at: Some(row.updated_at),
        },
        None => SiteContactView {
            company_name: String::new(),
            phone: String::new(),
            email: String::new(),
            address: String::new(),
            business_hours: String::new(),
            map_url: String::new(),
            zalo_phone: String::new(),
            version: 0,
            updated_at: None,
        },
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::UploadedImage;
    use serde_json::Value;

    /// An upload receipt as stored before views carried typed enums.
    /// Idempotency receipts live for 24 hours, so a replay after an upgrade
    /// must decode what the previous release stored and answer with it.
    const RECORDED_UPLOAD: &str = r#"{
        "product": {
            "id": "0193b6a0-0000-7000-8000-000000000001",
            "slug": "rancilio-classe-9",
            "name": "Rancilio Classe 9",
            "brand": "Rancilio",
            "model": "Classe 9 USB",
            "category": "espresso_machine",
            "condition": "refurbished",
            "summary": "Two groups",
            "description": "",
            "specifications": [{"label": "Boilers", "value": "2"}],
            "price_vnd": 125000000,
            "status": "published",
            "published_at": "2026-12-12T08:30:00Z",
            "version": 4,
            "created_at": "2026-12-10T02:00:00Z",
            "updated_at": "2026-12-12T08:30:00Z",
            "images": [{
                "id": "0193b6a0-0000-7000-8000-000000000002",
                "position": 0,
                "alt_text": "Front",
                "width": 1600,
                "height": 1200
            }]
        },
        "image_id": "0193b6a0-0000-7000-8000-000000000002"
    }"#;

    #[test]
    fn receipts_recorded_by_earlier_releases_still_decode() {
        let recorded: Value = serde_json::from_str(RECORDED_UPLOAD).unwrap();
        let upload: UploadedImage = serde_json::from_value(recorded.clone()).unwrap();
        assert_eq!(serde_json::to_value(&upload).unwrap(), recorded);
        let product: ProductView = serde_json::from_value(recorded["product"].clone()).unwrap();
        assert_eq!(serde_json::to_value(&product).unwrap(), recorded["product"]);
        assert_eq!(
            (product.category, product.condition, product.status),
            (
                Category::EspressoMachine,
                Condition::Refurbished,
                ProductStatus::Published
            )
        );
        for field in ["category", "condition", "status"] {
            let mut altered = recorded["product"].clone();
            altered[field] = Value::from("unheard_of");
            assert!(
                serde_json::from_value::<ProductView>(altered).is_err(),
                "{field}"
            );
        }
    }
}
