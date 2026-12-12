//! Catalog queries. Public queries see published products only; staff
//! queries require `catalog.products.read`.

use crate::{
    Catalog, database,
    domain::{Category, Condition, ProductStatus},
    media::Variant,
    parse_id, require,
    views::{self, ProductSummary, ProductView, SiteContactView, SummaryRow},
};
use bytes::Bytes;
use chrono::{DateTime, Utc};
use uuid::Uuid;
use vietstar_application::{ApplicationError, KeysetCursor, PageSize};
use vietstar_identity::{domain::Permission, policy::Lock};
use vietstar_shared_kernel::ExecutionContext;

pub const MAX_PAGE_SIZE: u32 = 60;
const MAX_QUERY_CHARS: usize = 100;

#[derive(Debug, Clone, Default)]
pub struct ProductFilter<'a> {
    /// Staff lists only; public lists are always published products.
    pub status: Option<&'a str>,
    pub category: Option<&'a str>,
    pub condition: Option<&'a str>,
    /// Case-insensitive substring of the name, brand or model.
    pub query: &'a str,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ProductPage {
    pub products: Vec<ProductSummary>,
    pub next_cursor: Option<String>,
}

/// One stored photograph rendition and whether anyone may see it.
#[derive(Debug, Clone)]
pub struct MediaObject {
    pub bytes: Bytes,
    /// The product is published, so the rendition may be cached publicly.
    pub public: bool,
}

struct Parsed {
    status: Option<&'static str>,
    category: Option<&'static str>,
    condition: Option<&'static str>,
    query: String,
    pattern: String,
}

fn parse_filter(filter: &ProductFilter<'_>) -> Result<Parsed, ApplicationError> {
    fn non_empty(value: Option<&str>) -> Option<&str> {
        value.filter(|value| !value.is_empty())
    }
    let query = filter.query.trim().to_owned();
    if query.chars().count() > MAX_QUERY_CHARS || query.chars().any(char::is_control) {
        return Err(ApplicationError::InvalidInput);
    }
    let escaped: String = query
        .chars()
        .flat_map(|c| match c {
            '\\' | '%' | '_' => vec!['\\', c],
            _ => vec![c],
        })
        .collect();
    Ok(Parsed {
        status: non_empty(filter.status)
            .map(ProductStatus::parse)
            .transpose()?
            .map(ProductStatus::code),
        category: non_empty(filter.category)
            .map(Category::parse)
            .transpose()?
            .map(Category::code),
        condition: non_empty(filter.condition)
            .map(Condition::parse)
            .transpose()?
            .map(Condition::code),
        pattern: format!("%{escaped}%"),
        query,
    })
}

type Cursor = KeysetCursor<DateTime<Utc>, Uuid>;

impl Catalog {
    /// Published products, newest first.
    pub async fn list_published(
        &self,
        filter: &ProductFilter<'_>,
        page_size: u32,
        after: Option<&str>,
    ) -> Result<ProductPage, ApplicationError> {
        let parsed = parse_filter(filter)?;
        let scope = format!(
            "catalog-public-v1|{}|{}|{}",
            parsed.category.unwrap_or_default(),
            parsed.condition.unwrap_or_default(),
            parsed.query
        );
        self.list(&parsed, true, &scope, page_size, after).await
    }

    pub async fn get_published(&self, slug: &str) -> Result<ProductView, ApplicationError> {
        let mut connection = self.pool.acquire().await.map_err(database)?;
        views::load_published(&mut connection, slug.trim())
            .await?
            .ok_or(ApplicationError::NotFound)
    }

    pub async fn site_contact(&self) -> Result<SiteContactView, ApplicationError> {
        let mut connection = self.pool.acquire().await.map_err(database)?;
        views::load_site_contact(&mut connection).await
    }

    /// Every product in any status, most recently changed first.
    pub async fn list_products(
        &self,
        context: &ExecutionContext,
        filter: &ProductFilter<'_>,
        page_size: u32,
        after: Option<&str>,
    ) -> Result<ProductPage, ApplicationError> {
        let parsed = parse_filter(filter)?;
        {
            let mut connection = self.pool.acquire().await.map_err(database)?;
            require(
                &mut connection,
                context,
                Permission::CatalogProductsRead,
                Lock::None,
            )
            .await?;
        }
        let scope = format!(
            "catalog-staff-v1|{}|{}|{}|{}",
            parsed.status.unwrap_or_default(),
            parsed.category.unwrap_or_default(),
            parsed.condition.unwrap_or_default(),
            parsed.query
        );
        self.list(&parsed, false, &scope, page_size, after).await
    }

    pub async fn get_product(
        &self,
        context: &ExecutionContext,
        product_id: &str,
    ) -> Result<ProductView, ApplicationError> {
        let id = parse_id(product_id)?;
        let mut connection = self.pool.acquire().await.map_err(database)?;
        require(
            &mut connection,
            context,
            Permission::CatalogProductsRead,
            Lock::None,
        )
        .await?;
        views::load_product(&mut connection, id)
            .await?
            .ok_or(ApplicationError::NotFound)
    }

    /// A rendition of a photograph. Photographs of unpublished products are
    /// visible only to staff who may read the catalog; everyone else gets
    /// `None`, exactly as for an image that does not exist.
    pub async fn media_object(
        &self,
        context: Option<&ExecutionContext>,
        image_id: &str,
        variant: Variant,
    ) -> Result<Option<MediaObject>, ApplicationError> {
        let Ok(image) = parse_id(image_id) else {
            return Ok(None);
        };
        let mut connection = self.pool.acquire().await.map_err(database)?;
        let row: Option<(String, String, String)> = sqlx::query_as(
            "SELECT i.display_key, i.thumbnail_key, p.status
             FROM catalog_product_images i JOIN catalog_products p ON p.id = i.product_id
             WHERE i.id = $1",
        )
        .bind(image)
        .fetch_optional(&mut *connection)
        .await
        .map_err(database)?;
        let Some((display, thumbnail, status)) = row else {
            return Ok(None);
        };
        let public = status == ProductStatus::Published.code();
        if !public {
            let Some(context) = context else {
                return Ok(None);
            };
            match require(
                &mut connection,
                context,
                Permission::CatalogProductsRead,
                Lock::None,
            )
            .await
            {
                Ok(()) => {}
                Err(ApplicationError::Unauthenticated | ApplicationError::PermissionDenied) => {
                    return Ok(None);
                }
                Err(error) => return Err(error),
            }
        }
        drop(connection);
        let key = match variant {
            Variant::Display => display,
            Variant::Thumbnail => thumbnail,
        };
        Ok(self
            .media
            .get(&key)
            .await?
            .map(|bytes| MediaObject { bytes, public }))
    }

    async fn list(
        &self,
        parsed: &Parsed,
        published_only: bool,
        scope: &str,
        page_size: u32,
        after: Option<&str>,
    ) -> Result<ProductPage, ApplicationError> {
        let size = PageSize::new(page_size, MAX_PAGE_SIZE)?;
        let after = after
            .filter(|token| !token.is_empty())
            .map(|token| Cursor::decode(token, scope))
            .transpose()?;
        let status = if published_only {
            Some(ProductStatus::Published.code())
        } else {
            parsed.status
        };
        let sql = if published_only {
            summary_list!("p.published_at")
        } else {
            summary_list!("p.updated_at")
        };
        let mut connection = self.pool.acquire().await.map_err(database)?;
        let mut rows: Vec<SummaryRow> = sqlx::query_as(sql)
            .bind(status)
            .bind(parsed.category)
            .bind(parsed.condition)
            .bind(&parsed.query)
            .bind(&parsed.pattern)
            .bind(after.as_ref().map(|cursor| cursor.sort_key))
            .bind(after.as_ref().map(|cursor| cursor.tie_breaker))
            .bind(size.fetch_limit())
            .fetch_all(&mut *connection)
            .await
            .map_err(database)?;
        let has_more = rows.len() > usize::try_from(size.get()).unwrap_or(usize::MAX);
        rows.truncate(usize::try_from(size.get()).unwrap_or(usize::MAX));
        let next_cursor = match (has_more, rows.last()) {
            (true, Some(last)) => {
                let sort_key = if published_only {
                    last.published_at.ok_or(ApplicationError::Internal)?
                } else {
                    last.updated_at
                };
                Some(
                    Cursor {
                        sort_key,
                        tie_breaker: last.id,
                    }
                    .encode(scope)?,
                )
            }
            _ => None,
        };
        Ok(ProductPage {
            products: rows.into_iter().map(ProductSummary::from).collect(),
            next_cursor,
        })
    }
}
