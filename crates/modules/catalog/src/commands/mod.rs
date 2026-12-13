//! Staff commands: product lifecycle, photographs and site contact details.

use crate::{
    Catalog, Handlers, Tx, audit, database,
    domain::{
        MAX_IMAGES_PER_PRODUCT, ProductDetails, ProductInput, ProductStatus, SiteContact,
        Transition, alt_text,
    },
    media::{self, ImageKeys, ProcessedImage},
    parse_id, record, require, staff,
    views::{self, ProductView, SiteContactView},
};
use bytes::Bytes;
use serde::{Deserialize, Serialize};
use uuid::Uuid;
use vietstar_application::{ApplicationError, Command, CommandHandler, PendingEvents};
use vietstar_identity::{domain::Permission, policy::Lock};
use vietstar_shared_kernel::ExecutionContext;

macro_rules! command {
    ($name:ident, $output:ty, $code:literal) => {
        impl Command for $name {
            type Output = $output;
            const NAME: &'static str = $code;

            fn validate(&self) -> Result<(), ApplicationError> {
                Ok(())
            }
        }
    };
}

/// Locks a product row and checks the caller's expected version.
async fn lock_product(
    tx: &mut Tx<'_>,
    product: Uuid,
    expected_version: i64,
) -> Result<ProductStatus, ApplicationError> {
    let row: Option<(String, i64)> =
        sqlx::query_as("SELECT status, version FROM catalog_products WHERE id = $1 FOR UPDATE")
            .bind(product)
            .fetch_optional(tx.as_mut())
            .await
            .map_err(database)?;
    let (status, version) = row.ok_or(ApplicationError::NotFound)?;
    if version != expected_version {
        return Err(ApplicationError::ConcurrencyConflict);
    }
    ProductStatus::parse(&status).map_err(|_| ApplicationError::Internal)
}

/// Advances the product's version after a change to it or its images.
async fn touch(
    tx: &mut Tx<'_>,
    context: &ExecutionContext,
    product: Uuid,
) -> Result<i64, ApplicationError> {
    sqlx::query_scalar(
        "UPDATE catalog_products
         SET version = version + 1, updated_at = clock_timestamp(), updated_by = $2
         WHERE id = $1 RETURNING version",
    )
    .bind(product)
    .bind(staff(context)?)
    .fetch_one(tx.as_mut())
    .await
    .map_err(database)
}

/// Locks a product for a change to its content. Archived products are read
/// only. A published product's content is live on the website, so changing
/// it also needs the permission to publish.
async fn lock_editable(
    tx: &mut Tx<'_>,
    context: &ExecutionContext,
    product: Uuid,
    expected_version: i64,
) -> Result<ProductStatus, ApplicationError> {
    let status = lock_product(tx, product, expected_version).await?;
    match status {
        ProductStatus::Archived => Err(ApplicationError::FailedPrecondition),
        ProductStatus::Published => {
            require(
                tx.as_mut(),
                context,
                Permission::CatalogProductsPublish,
                Lock::Shared,
            )
            .await?;
            Ok(status)
        }
        ProductStatus::Draft => Ok(status),
    }
}

/// Staff product commands return the whole product, drafts included, so each
/// also requires the permission to read products.
async fn require_staff(
    tx: &mut Tx<'_>,
    context: &ExecutionContext,
    permission: Permission,
) -> Result<(), ApplicationError> {
    require(tx.as_mut(), context, permission, Lock::Shared).await?;
    require(
        tx.as_mut(),
        context,
        Permission::CatalogProductsRead,
        Lock::Shared,
    )
    .await
}

async fn image_count(tx: &mut Tx<'_>, product: Uuid) -> Result<i64, ApplicationError> {
    sqlx::query_scalar("SELECT count(*) FROM catalog_product_images WHERE product_id = $1")
        .bind(product)
        .fetch_one(tx.as_mut())
        .await
        .map_err(database)
}

async fn reload(tx: &mut Tx<'_>, product: Uuid) -> Result<ProductView, ApplicationError> {
    views::load_product(tx.as_mut(), product)
        .await?
        .ok_or(ApplicationError::Internal)
}

mod images;
mod products;
mod site;
mod upload;

pub use site::SITE_SETTINGS_RESOURCE;
pub use upload::UploadedImage;
