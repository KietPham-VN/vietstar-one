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
use vietstar_database::read_snapshot;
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
    /// Words matched case- and accent-insensitively ("may xay" finds
    /// "Máy xay"); every word must appear in the name, brand, model, slug, or
    /// the category or condition label.
    pub query: &'a str,
}

/// A published product's address and last change, for the sitemap.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct PublishedEntry {
    pub slug: String,
    pub updated_at: DateTime<Utc>,
}

/// A sitemap file holds at most 50,000 addresses; a few are kept for the
/// website's own pages.
/// Products per sitemap file, below the protocol's 50,000 URL limit.
pub const SITEMAP_PAGE_SIZE: u32 = 40_000;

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

/// Where a rendition is stored and whether it may be served publicly,
/// decided from the database alone; the bytes are read separately so a
/// cache revalidation never downloads the object.
#[derive(Debug, Clone)]
pub struct MediaAccess {
    key: String,
    /// The product is published, so the rendition may be cached publicly.
    pub public: bool,
}

struct Parsed {
    status: Option<&'static str>,
    category: Option<&'static str>,
    condition: Option<&'static str>,
    query: String,
    /// One LIKE pattern per search word; every word must match.
    patterns: Vec<String>,
}

/// Search words beyond this are ignored.
const MAX_SEARCH_WORDS: usize = 8;

/// `%word%` with LIKE wildcards escaped (backslash is LIKE's default escape).
fn like_pattern(word: &str) -> String {
    let mut pattern = String::with_capacity(word.len() + 2);
    pattern.push('%');
    for c in word.chars() {
        if matches!(c, '\\' | '%' | '_') {
            pattern.push('\\');
        }
        pattern.push(c);
    }
    pattern.push('%');
    pattern
}

fn parse_filter(filter: &ProductFilter<'_>) -> Result<Parsed, ApplicationError> {
    fn non_empty(value: Option<&str>) -> Option<&str> {
        value.filter(|value| !value.is_empty())
    }
    let query = filter.query.trim().to_owned();
    if query.chars().count() > MAX_QUERY_CHARS || query.chars().any(char::is_control) {
        return Err(ApplicationError::InvalidInput);
    }
    let patterns = query
        .split_whitespace()
        .take(MAX_SEARCH_WORDS)
        .map(like_pattern)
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
        query,
        patterns,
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
        let mut connection = self.pool.acquire().await.map_err(database)?;
        self.list(&mut connection, &parsed, true, &scope, page_size, after)
            .await
    }

    pub async fn get_published(&self, slug: &str) -> Result<ProductView, ApplicationError> {
        let mut connection = self.pool.acquire().await.map_err(database)?;
        views::load_published(&mut connection, slug.trim())
            .await?
            .ok_or(ApplicationError::NotFound)
    }

    /// What the sitemap index lists: how many published products there are
    /// and which categories have at least one.
    pub async fn published_summary(&self) -> Result<(i64, Vec<String>), ApplicationError> {
        let (count, categories): (i64, Vec<String>) = sqlx::query_as(
            "SELECT count(*), COALESCE(array_agg(DISTINCT category ORDER BY category), '{}')
             FROM catalog_products WHERE status = 'published'",
        )
        .fetch_one(&self.pool)
        .await
        .map_err(database)?;
        Ok((count, categories))
    }

    /// One sitemap file of published products, zero-based, in a stable
    /// creation order so that pages do not shift as products change.
    pub async fn published_index(
        &self,
        page: u32,
    ) -> Result<Vec<PublishedEntry>, ApplicationError> {
        let rows: Vec<(String, DateTime<Utc>)> = sqlx::query_as(
            "SELECT slug, updated_at FROM catalog_products WHERE status = 'published'
             ORDER BY id LIMIT $1 OFFSET $2",
        )
        .bind(i64::from(SITEMAP_PAGE_SIZE))
        .bind(i64::from(page) * i64::from(SITEMAP_PAGE_SIZE))
        .fetch_all(&self.pool)
        .await
        .map_err(database)?;
        Ok(rows
            .into_iter()
            .map(|(slug, updated_at)| PublishedEntry { slug, updated_at })
            .collect())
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
        // Authorization and the read share one snapshot (audit defect D9).
        let mut tx = read_snapshot(&self.pool).await.map_err(database)?;
        require(
            tx.as_mut(),
            context,
            Permission::CatalogProductsRead,
            Lock::None,
        )
        .await?;
        let scope = format!(
            "catalog-staff-v1|{}|{}|{}|{}",
            parsed.status.unwrap_or_default(),
            parsed.category.unwrap_or_default(),
            parsed.condition.unwrap_or_default(),
            parsed.query
        );
        let page = self
            .list(tx.as_mut(), &parsed, false, &scope, page_size, after)
            .await?;
        tx.commit().await.map_err(database)?;
        Ok(page)
    }

    pub async fn get_product(
        &self,
        context: &ExecutionContext,
        product_id: &str,
    ) -> Result<ProductView, ApplicationError> {
        let id = parse_id(product_id)?;
        let mut tx = read_snapshot(&self.pool).await.map_err(database)?;
        require(
            tx.as_mut(),
            context,
            Permission::CatalogProductsRead,
            Lock::None,
        )
        .await?;
        let product = views::load_product(tx.as_mut(), id)
            .await?
            .ok_or(ApplicationError::NotFound)?;
        tx.commit().await.map_err(database)?;
        Ok(product)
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
        let Some(access) = self.media_access(context, image_id, variant).await? else {
            return Ok(None);
        };
        Ok(self.media_bytes(&access).await?.map(|bytes| MediaObject {
            bytes,
            public: access.public,
        }))
    }

    /// The bytes of a rendition that [`Catalog::media_access`] allowed.
    pub async fn media_bytes(
        &self,
        access: &MediaAccess,
    ) -> Result<Option<Bytes>, ApplicationError> {
        self.media.get(&access.key).await
    }

    /// Whether `context` may see a rendition and where it is stored, with the
    /// same visibility rules as [`Catalog::media_object`] and without reading
    /// the object.
    pub async fn media_access(
        &self,
        context: Option<&ExecutionContext>,
        image_id: &str,
        variant: Variant,
    ) -> Result<Option<MediaAccess>, ApplicationError> {
        let Ok(image) = parse_id(image_id) else {
            return Ok(None);
        };
        let mut tx = read_snapshot(&self.pool).await.map_err(database)?;
        let row: Option<(String, String, String)> = sqlx::query_as(
            "SELECT i.display_key, i.thumbnail_key, p.status
             FROM catalog_product_images i JOIN catalog_products p ON p.id = i.product_id
             WHERE i.id = $1",
        )
        .bind(image)
        .fetch_optional(tx.as_mut())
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
                tx.as_mut(),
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
        tx.commit().await.map_err(database)?;
        let key = match variant {
            Variant::Display => display,
            Variant::Thumbnail => thumbnail,
        };
        Ok(Some(MediaAccess { key, public }))
    }

    async fn list(
        &self,
        connection: &mut sqlx::PgConnection,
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
        let searching = !parsed.patterns.is_empty();
        let sql = match (published_only, searching) {
            (true, true) => summary_list!("p.published_at", search),
            (true, false) => summary_list!("p.published_at", list),
            (false, true) => summary_list!("p.updated_at", search),
            (false, false) => summary_list!("p.updated_at", list),
        };
        // The longest word is the most selective one for the trigram index.
        let anchor = parsed
            .patterns
            .iter()
            .max_by_key(|pattern| pattern.chars().count());
        let mut rows: Vec<SummaryRow> = sqlx::query_as(sql)
            .bind(status)
            .bind(parsed.category)
            .bind(parsed.condition)
            .bind(searching.then_some(&parsed.patterns))
            .bind(anchor)
            .bind(after.as_ref().map(|cursor| cursor.sort_key))
            .bind(after.as_ref().map(|cursor| cursor.tie_breaker))
            .bind(size.fetch_limit())
            .fetch_all(connection)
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
