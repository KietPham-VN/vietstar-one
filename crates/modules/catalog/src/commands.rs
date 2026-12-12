//! Staff commands: product lifecycle, photographs and site contact details.

use crate::{
    Catalog, Handlers, Tx, audit, database,
    domain::{
        MAX_IMAGES_PER_PRODUCT, ProductDetails, ProductInput, ProductStatus, SiteContact, alt_text,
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

/// Result of an image upload: the product and the image the call stored.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct UploadedImage {
    pub product: ProductView,
    pub image_id: Uuid,
}

impl Catalog {
    pub async fn create_product(
        &self,
        context: &ExecutionContext,
        input: &ProductInput<'_>,
        idempotency_key: Option<&str>,
    ) -> Result<ProductView, ApplicationError> {
        let command = CreateProduct {
            details: ProductDetails::parse(input)?,
        };
        match idempotency_key.filter(|key| !key.is_empty()) {
            Some(key) => {
                let canonical = command.details.canonical()?;
                self.execute_idempotent(context, command, key, &canonical)
                    .await
            }
            None => self.execute(context, command).await,
        }
    }

    pub async fn update_product(
        &self,
        context: &ExecutionContext,
        product_id: &str,
        expected_version: i64,
        input: &ProductInput<'_>,
    ) -> Result<ProductView, ApplicationError> {
        let command = UpdateProduct {
            product: parse_id(product_id)?,
            expected_version,
            details: ProductDetails::parse(input)?,
        };
        self.execute(context, command).await
    }

    pub async fn change_status(
        &self,
        context: &ExecutionContext,
        product_id: &str,
        expected_version: i64,
        transition: Transition,
    ) -> Result<ProductView, ApplicationError> {
        let command = ChangeStatus {
            product: parse_id(product_id)?,
            expected_version,
            transition,
        };
        self.execute(context, command).await
    }

    /// Checks permission and the product's state before any processing or
    /// storage work, decodes and re-encodes the upload off the async runtime,
    /// records an upload intent, stores both renditions and then records the
    /// image in one transaction that consumes the intent.
    ///
    /// Objects are removed again only when the image is known not to be
    /// recorded. After an ambiguous failure (the commit's outcome unknown) they
    /// stay with their intent, and the sweep resolves them once it expires.
    pub async fn upload_image(
        &self,
        context: &ExecutionContext,
        product_id: &str,
        expected_version: i64,
        source: Bytes,
        alt: &str,
        idempotency_key: Option<&str>,
    ) -> Result<UploadedImage, ApplicationError> {
        let product = parse_id(product_id)?;
        let alt = alt_text(alt)?;
        if source.is_empty() || source.len() > media::MAX_UPLOAD_BYTES {
            return Err(ApplicationError::InvalidInput);
        }
        let idempotency_key = idempotency_key.filter(|key| !key.is_empty());
        self.check_upload(
            context,
            product,
            expected_version,
            idempotency_key.is_none(),
        )
        .await?;
        // The slot moves into the blocking task, so it stays taken until the
        // work ends even if the caller goes away.
        let slot = tokio::time::timeout(
            self.config.image_queue_wait,
            self.image_jobs.clone().acquire_owned(),
        )
        .await
        .map_err(|_| ApplicationError::ResourceExhausted)?
        .map_err(|_| ApplicationError::Internal)?;
        let processed = tokio::task::spawn_blocking({
            let source = source.clone();
            move || {
                let _slot = slot;
                media::process(&source)
            }
        })
        .await
        .map_err(|_| ApplicationError::Internal)??;
        let image = Uuid::now_v7();
        let keys = ImageKeys::new(product, image);
        let stored = [keys.display.clone(), keys.thumbnail.clone()];
        // Committed before any object exists: the sweep never deletes the
        // objects of an upload whose intent is live.
        sqlx::query("INSERT INTO catalog_media_uploads (image_id, product_id) VALUES ($1, $2)")
            .bind(image)
            .bind(product)
            .execute(&self.pool)
            .await
            .map_err(database)?;
        let put = async {
            self.media
                .put(&keys.display, processed.display.clone())
                .await?;
            self.media
                .put(&keys.thumbnail, processed.thumbnail.clone())
                .await
        };
        if let Err(error) = put.await {
            self.discard_upload(image, &stored).await;
            return Err(error);
        }
        let canonical = serde_json::to_vec(&serde_json::json!([
            product,
            expected_version,
            alt,
            hex::encode(processed.source_sha256),
        ]))
        .map_err(|_| ApplicationError::Internal)?;
        let command = AddImage {
            product,
            expected_version,
            image,
            keys,
            alt_text: alt,
            processed,
        };
        let result = match idempotency_key {
            Some(key) => {
                self.execute_idempotent(context, command, key, &canonical)
                    .await
            }
            None => self.execute(context, command).await,
        };
        match &result {
            Ok(uploaded) if uploaded.image_id == image => {}
            // The commit may have succeeded with its acknowledgement lost.
            Err(ApplicationError::Infrastructure | ApplicationError::Internal) => {
                tracing::warn!(%image, "photograph upload ended ambiguously; the sweep resolves its objects");
            }
            // Rejected before commit, or a replay of an earlier upload.
            _ => self.discard_upload(image, &stored).await,
        }
        result
    }

    /// Cheap, unlocked checks before an upload takes a processing slot. The
    /// command repeats each of them under lock. A retry with an idempotency
    /// key must replay its stored result even though the product has moved
    /// on since, so only permissions are checked for it.
    async fn check_upload(
        &self,
        context: &ExecutionContext,
        product: Uuid,
        expected_version: i64,
        check_state: bool,
    ) -> Result<(), ApplicationError> {
        let mut connection = self.pool.acquire().await.map_err(database)?;
        require(
            &mut connection,
            context,
            Permission::CatalogPhotosManage,
            Lock::None,
        )
        .await?;
        require(
            &mut connection,
            context,
            Permission::CatalogProductsRead,
            Lock::None,
        )
        .await?;
        if !check_state {
            return Ok(());
        }
        let row: Option<(String, i64, i64)> = sqlx::query_as(
            "SELECT p.status, p.version,
                    (SELECT count(*) FROM catalog_product_images i WHERE i.product_id = p.id)
             FROM catalog_products p WHERE p.id = $1",
        )
        .bind(product)
        .fetch_optional(&mut *connection)
        .await
        .map_err(database)?;
        let (status, version, images) = row.ok_or(ApplicationError::NotFound)?;
        if version != expected_version {
            return Err(ApplicationError::ConcurrencyConflict);
        }
        if usize::try_from(images).unwrap_or(usize::MAX) >= MAX_IMAGES_PER_PRODUCT {
            return Err(ApplicationError::ResourceExhausted);
        }
        match ProductStatus::parse(&status).map_err(|_| ApplicationError::Internal)? {
            ProductStatus::Archived => Err(ApplicationError::FailedPrecondition),
            ProductStatus::Published => {
                require(
                    &mut connection,
                    context,
                    Permission::CatalogProductsPublish,
                    Lock::None,
                )
                .await
            }
            ProductStatus::Draft => Ok(()),
        }
    }

    /// Removes an upload's objects and intent once the image is confirmed
    /// absent. If that cannot be confirmed, everything stays for the sweep.
    async fn discard_upload(&self, image: Uuid, keys: &[String]) {
        let recorded = sqlx::query_scalar::<_, bool>(
            "SELECT EXISTS (SELECT 1 FROM catalog_product_images WHERE id = $1)",
        )
        .bind(image)
        .fetch_one(&self.pool)
        .await;
        match recorded {
            Ok(false) => {
                self.media.delete_quietly(keys).await;
                if let Err(error) =
                    sqlx::query("DELETE FROM catalog_media_uploads WHERE image_id = $1")
                        .bind(image)
                        .execute(&self.pool)
                        .await
                {
                    let sqlstate = error.as_database_error().and_then(|source| source.code());
                    tracing::warn!(%image, ?sqlstate, "upload intent left for the sweep");
                }
            }
            Ok(true) => {}
            Err(error) => {
                let sqlstate = error.as_database_error().and_then(|source| source.code());
                tracing::warn!(%image, ?sqlstate, "upload outcome unknown; objects left for the sweep");
            }
        }
    }

    pub async fn update_image(
        &self,
        context: &ExecutionContext,
        product_id: &str,
        expected_version: i64,
        image_id: &str,
        alt: &str,
    ) -> Result<ProductView, ApplicationError> {
        let command = UpdateImage {
            product: parse_id(product_id)?,
            expected_version,
            image: parse_id(image_id)?,
            alt_text: alt_text(alt)?,
        };
        self.execute(context, command).await
    }

    /// `image_ids` lists every image of the product in its new order.
    pub async fn reorder_images(
        &self,
        context: &ExecutionContext,
        product_id: &str,
        expected_version: i64,
        image_ids: &[String],
    ) -> Result<ProductView, ApplicationError> {
        let order = image_ids
            .iter()
            .map(|id| parse_id(id))
            .collect::<Result<Vec<_>, _>>()?;
        let command = ReorderImages {
            product: parse_id(product_id)?,
            expected_version,
            order,
        };
        self.execute(context, command).await
    }

    /// Objects are removed after the transaction commits.
    pub async fn delete_image(
        &self,
        context: &ExecutionContext,
        product_id: &str,
        expected_version: i64,
        image_id: &str,
    ) -> Result<ProductView, ApplicationError> {
        let command = DeleteImage {
            product: parse_id(product_id)?,
            expected_version,
            image: parse_id(image_id)?,
        };
        let deleted = self.execute(context, command).await?;
        self.media
            .delete_quietly(&[deleted.keys.display, deleted.keys.thumbnail])
            .await;
        Ok(deleted.product)
    }

    /// `expected_version` is 0 before the details are first saved.
    pub async fn update_site_contact(
        &self,
        context: &ExecutionContext,
        expected_version: i64,
        contact: &SiteContact,
    ) -> Result<SiteContactView, ApplicationError> {
        let command = UpdateSiteContact {
            expected_version,
            contact: SiteContact::parse(contact)?,
        };
        self.execute(context, command).await
    }
}

pub(crate) struct CreateProduct {
    details: ProductDetails,
}

command!(CreateProduct, ProductView, "catalog.product.create");

impl<'t> CommandHandler<CreateProduct, Tx<'t>> for Handlers {
    async fn authorize(
        &self,
        _: &CreateProduct,
        context: &ExecutionContext,
        tx: &mut Tx<'t>,
    ) -> Result<(), ApplicationError> {
        require_staff(tx, context, Permission::CatalogProductsCreate).await
    }

    async fn handle(
        &self,
        command: CreateProduct,
        context: &ExecutionContext,
        tx: &mut Tx<'t>,
        events: &mut PendingEvents,
    ) -> Result<ProductView, ApplicationError> {
        let id = Uuid::now_v7();
        let actor = staff(context)?;
        let d = &command.details;
        sqlx::query(
            "INSERT INTO catalog_products (
                id, slug, name, brand, model, category, condition, summary, description,
                specifications, price_vnd, status, version, created_at, updated_at, created_by, updated_by
             ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,'draft',1,clock_timestamp(),clock_timestamp(),$12,$12)",
        )
        .bind(id)
        .bind(d.slug.as_str())
        .bind(&d.name)
        .bind(&d.brand)
        .bind(&d.model)
        .bind(d.category.code())
        .bind(d.condition.code())
        .bind(&d.summary)
        .bind(&d.description)
        .bind(sqlx::types::Json(&d.specifications))
        .bind(d.price_vnd)
        .bind(actor)
        .execute(tx.as_mut())
        .await
        .map_err(database)?;
        audit(
            tx,
            context,
            "catalog.product.created",
            "catalog.product",
            id,
        )
        .await?;
        record(events, context, id, 1, "catalog.product.created")?;
        reload(tx, id).await
    }
}

pub(crate) struct UpdateProduct {
    product: Uuid,
    expected_version: i64,
    details: ProductDetails,
}

command!(UpdateProduct, ProductView, "catalog.product.update");

impl<'t> CommandHandler<UpdateProduct, Tx<'t>> for Handlers {
    async fn authorize(
        &self,
        _: &UpdateProduct,
        context: &ExecutionContext,
        tx: &mut Tx<'t>,
    ) -> Result<(), ApplicationError> {
        require_staff(tx, context, Permission::CatalogProductsUpdate).await
    }

    async fn handle(
        &self,
        command: UpdateProduct,
        context: &ExecutionContext,
        tx: &mut Tx<'t>,
        events: &mut PendingEvents,
    ) -> Result<ProductView, ApplicationError> {
        lock_editable(tx, context, command.product, command.expected_version).await?;
        let d = &command.details;
        sqlx::query(
            "UPDATE catalog_products SET slug = $2, name = $3, brand = $4, model = $5,
                category = $6, condition = $7, summary = $8, description = $9,
                specifications = $10, price_vnd = $11
             WHERE id = $1",
        )
        .bind(command.product)
        .bind(d.slug.as_str())
        .bind(&d.name)
        .bind(&d.brand)
        .bind(&d.model)
        .bind(d.category.code())
        .bind(d.condition.code())
        .bind(&d.summary)
        .bind(&d.description)
        .bind(sqlx::types::Json(&d.specifications))
        .bind(d.price_vnd)
        .execute(tx.as_mut())
        .await
        .map_err(database)?;
        let version = touch(tx, context, command.product).await?;
        audit(
            tx,
            context,
            "catalog.product.updated",
            "catalog.product",
            command.product,
        )
        .await?;
        record(
            events,
            context,
            command.product,
            version,
            "catalog.product.updated",
        )?;
        reload(tx, command.product).await
    }
}

/// Product lifecycle: drafts are published (needs a photograph) or
/// archived; published products return to draft or are archived; archived
/// products are restored as drafts.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Transition {
    Publish,
    Unpublish,
    Archive,
    Restore,
}

impl Transition {
    fn permission(self) -> Permission {
        match self {
            Self::Publish | Self::Unpublish => Permission::CatalogProductsPublish,
            Self::Archive | Self::Restore => Permission::CatalogProductsArchive,
        }
    }

    fn target(self, from: ProductStatus) -> Option<ProductStatus> {
        use ProductStatus::*;
        match (self, from) {
            (Self::Publish, Draft) => Some(Published),
            (Self::Unpublish, Published) => Some(Draft),
            (Self::Archive, Draft | Published) => Some(Archived),
            (Self::Restore, Archived) => Some(Draft),
            _ => None,
        }
    }

    /// Audit action and outbox event type.
    fn event(self) -> &'static str {
        match self {
            Self::Publish => "catalog.product.published",
            Self::Unpublish => "catalog.product.unpublished",
            Self::Archive => "catalog.product.archived",
            Self::Restore => "catalog.product.restored",
        }
    }
}

pub(crate) struct ChangeStatus {
    product: Uuid,
    expected_version: i64,
    transition: Transition,
}

command!(ChangeStatus, ProductView, "catalog.product.change_status");

impl<'t> CommandHandler<ChangeStatus, Tx<'t>> for Handlers {
    async fn authorize(
        &self,
        command: &ChangeStatus,
        context: &ExecutionContext,
        tx: &mut Tx<'t>,
    ) -> Result<(), ApplicationError> {
        require_staff(tx, context, command.transition.permission()).await
    }

    async fn handle(
        &self,
        command: ChangeStatus,
        context: &ExecutionContext,
        tx: &mut Tx<'t>,
        events: &mut PendingEvents,
    ) -> Result<ProductView, ApplicationError> {
        let status = lock_product(tx, command.product, command.expected_version).await?;
        let target = command
            .transition
            .target(status)
            .ok_or(ApplicationError::FailedPrecondition)?;
        // Archiving a published product removes it from the website, which
        // needs the permission to unpublish as well.
        if status == ProductStatus::Published && target == ProductStatus::Archived {
            require(
                tx.as_mut(),
                context,
                Permission::CatalogProductsPublish,
                Lock::Shared,
            )
            .await?;
        }
        if target == ProductStatus::Published && image_count(tx, command.product).await? == 0 {
            return Err(ApplicationError::FailedPrecondition);
        }
        sqlx::query(
            "UPDATE catalog_products SET status = $2,
                published_at = CASE WHEN $2 = 'published' THEN clock_timestamp() ELSE published_at END
             WHERE id = $1",
        )
        .bind(command.product)
        .bind(target.code())
        .execute(tx.as_mut())
        .await
        .map_err(database)?;
        let version = touch(tx, context, command.product).await?;
        let event = command.transition.event();
        audit(tx, context, event, "catalog.product", command.product).await?;
        record(events, context, command.product, version, event)?;
        reload(tx, command.product).await
    }
}

pub(crate) struct AddImage {
    product: Uuid,
    expected_version: i64,
    image: Uuid,
    keys: ImageKeys,
    alt_text: String,
    processed: ProcessedImage,
}

command!(AddImage, UploadedImage, "catalog.product.add_image");

impl<'t> CommandHandler<AddImage, Tx<'t>> for Handlers {
    async fn authorize(
        &self,
        _: &AddImage,
        context: &ExecutionContext,
        tx: &mut Tx<'t>,
    ) -> Result<(), ApplicationError> {
        require_staff(tx, context, Permission::CatalogPhotosManage).await
    }

    async fn handle(
        &self,
        command: AddImage,
        context: &ExecutionContext,
        tx: &mut Tx<'t>,
        events: &mut PendingEvents,
    ) -> Result<UploadedImage, ApplicationError> {
        lock_editable(tx, context, command.product, command.expected_version).await?;
        let count = image_count(tx, command.product).await?;
        if usize::try_from(count).unwrap_or(usize::MAX) >= MAX_IMAGES_PER_PRODUCT {
            return Err(ApplicationError::ResourceExhausted);
        }
        let dimension =
            |value: u32| i32::try_from(value).map_err(|_| ApplicationError::InvalidInput);
        sqlx::query(
            "INSERT INTO catalog_product_images (
                id, product_id, position, alt_text, width, height, source_bytes, source_sha256,
                display_key, thumbnail_key, created_at, created_by
             ) VALUES ($1,$2,
                (SELECT COALESCE(max(position) + 1, 0) FROM catalog_product_images WHERE product_id = $2),
                $3,$4,$5,$6,$7,$8,$9,clock_timestamp(),$10)",
        )
        .bind(command.image)
        .bind(command.product)
        .bind(&command.alt_text)
        .bind(dimension(command.processed.width)?)
        .bind(dimension(command.processed.height)?)
        .bind(i32::try_from(command.processed.source_bytes).map_err(|_| ApplicationError::InvalidInput)?)
        .bind(command.processed.source_sha256.as_slice())
        .bind(&command.keys.display)
        .bind(&command.keys.thumbnail)
        .bind(staff(context)?)
        .execute(tx.as_mut())
        .await
        .map_err(database)?;
        // The upload's intent ends with the transaction that records the image.
        let consumed = sqlx::query(
            "DELETE FROM catalog_media_uploads WHERE image_id = $1 AND product_id = $2",
        )
        .bind(command.image)
        .bind(command.product)
        .execute(tx.as_mut())
        .await
        .map_err(database)?;
        if consumed.rows_affected() != 1 {
            return Err(ApplicationError::Internal);
        }
        let version = touch(tx, context, command.product).await?;
        audit(
            tx,
            context,
            "catalog.product.image_added",
            "catalog.product",
            command.product,
        )
        .await?;
        record(
            events,
            context,
            command.product,
            version,
            "catalog.product.images_changed",
        )?;
        Ok(UploadedImage {
            product: reload(tx, command.product).await?,
            image_id: command.image,
        })
    }
}

pub(crate) struct UpdateImage {
    product: Uuid,
    expected_version: i64,
    image: Uuid,
    alt_text: String,
}

command!(UpdateImage, ProductView, "catalog.product.update_image");

impl<'t> CommandHandler<UpdateImage, Tx<'t>> for Handlers {
    async fn authorize(
        &self,
        _: &UpdateImage,
        context: &ExecutionContext,
        tx: &mut Tx<'t>,
    ) -> Result<(), ApplicationError> {
        require_staff(tx, context, Permission::CatalogPhotosManage).await
    }

    async fn handle(
        &self,
        command: UpdateImage,
        context: &ExecutionContext,
        tx: &mut Tx<'t>,
        events: &mut PendingEvents,
    ) -> Result<ProductView, ApplicationError> {
        lock_editable(tx, context, command.product, command.expected_version).await?;
        let updated = sqlx::query(
            "UPDATE catalog_product_images SET alt_text = $3 WHERE id = $2 AND product_id = $1",
        )
        .bind(command.product)
        .bind(command.image)
        .bind(&command.alt_text)
        .execute(tx.as_mut())
        .await
        .map_err(database)?
        .rows_affected();
        if updated == 0 {
            return Err(ApplicationError::NotFound);
        }
        let version = touch(tx, context, command.product).await?;
        audit(
            tx,
            context,
            "catalog.product.image_updated",
            "catalog.product",
            command.product,
        )
        .await?;
        record(
            events,
            context,
            command.product,
            version,
            "catalog.product.images_changed",
        )?;
        reload(tx, command.product).await
    }
}

pub(crate) struct ReorderImages {
    product: Uuid,
    expected_version: i64,
    order: Vec<Uuid>,
}

command!(ReorderImages, ProductView, "catalog.product.reorder_images");

impl<'t> CommandHandler<ReorderImages, Tx<'t>> for Handlers {
    async fn authorize(
        &self,
        _: &ReorderImages,
        context: &ExecutionContext,
        tx: &mut Tx<'t>,
    ) -> Result<(), ApplicationError> {
        require_staff(tx, context, Permission::CatalogPhotosManage).await
    }

    async fn handle(
        &self,
        command: ReorderImages,
        context: &ExecutionContext,
        tx: &mut Tx<'t>,
        events: &mut PendingEvents,
    ) -> Result<ProductView, ApplicationError> {
        lock_editable(tx, context, command.product, command.expected_version).await?;
        let mut current: Vec<Uuid> =
            sqlx::query_scalar("SELECT id FROM catalog_product_images WHERE product_id = $1")
                .bind(command.product)
                .fetch_all(tx.as_mut())
                .await
                .map_err(database)?;
        let mut requested = command.order.clone();
        current.sort_unstable();
        requested.sort_unstable();
        // The new order must name every image exactly once.
        if current != requested {
            return Err(ApplicationError::InvalidInput);
        }
        sqlx::query(
            "UPDATE catalog_product_images i SET position = o.position - 1
             FROM unnest($2::uuid[]) WITH ORDINALITY AS o(id, position)
             WHERE i.product_id = $1 AND i.id = o.id",
        )
        .bind(command.product)
        .bind(&command.order)
        .execute(tx.as_mut())
        .await
        .map_err(database)?;
        let version = touch(tx, context, command.product).await?;
        audit(
            tx,
            context,
            "catalog.product.images_reordered",
            "catalog.product",
            command.product,
        )
        .await?;
        record(
            events,
            context,
            command.product,
            version,
            "catalog.product.images_changed",
        )?;
        reload(tx, command.product).await
    }
}

pub(crate) struct DeleteImage {
    product: Uuid,
    expected_version: i64,
    image: Uuid,
}

pub(crate) struct DeletedImage {
    product: ProductView,
    keys: ImageKeys,
}

command!(DeleteImage, DeletedImage, "catalog.product.delete_image");

impl<'t> CommandHandler<DeleteImage, Tx<'t>> for Handlers {
    async fn authorize(
        &self,
        _: &DeleteImage,
        context: &ExecutionContext,
        tx: &mut Tx<'t>,
    ) -> Result<(), ApplicationError> {
        require_staff(tx, context, Permission::CatalogPhotosManage).await
    }

    async fn handle(
        &self,
        command: DeleteImage,
        context: &ExecutionContext,
        tx: &mut Tx<'t>,
        events: &mut PendingEvents,
    ) -> Result<DeletedImage, ApplicationError> {
        let status = lock_editable(tx, context, command.product, command.expected_version).await?;
        // A published product always keeps at least one photograph.
        if status == ProductStatus::Published && image_count(tx, command.product).await? <= 1 {
            return Err(ApplicationError::FailedPrecondition);
        }
        let deleted: Option<(String, String)> = sqlx::query_as(
            "DELETE FROM catalog_product_images WHERE id = $2 AND product_id = $1
             RETURNING display_key, thumbnail_key",
        )
        .bind(command.product)
        .bind(command.image)
        .fetch_optional(tx.as_mut())
        .await
        .map_err(database)?;
        let (display, thumbnail) = deleted.ok_or(ApplicationError::NotFound)?;
        // Close the gap so positions stay 0..n.
        sqlx::query(
            "UPDATE catalog_product_images i SET position = r.rank - 1
             FROM (SELECT id, row_number() OVER (ORDER BY position) AS rank
                   FROM catalog_product_images WHERE product_id = $1) r
             WHERE i.id = r.id",
        )
        .bind(command.product)
        .execute(tx.as_mut())
        .await
        .map_err(database)?;
        let version = touch(tx, context, command.product).await?;
        audit(
            tx,
            context,
            "catalog.product.image_deleted",
            "catalog.product",
            command.product,
        )
        .await?;
        record(
            events,
            context,
            command.product,
            version,
            "catalog.product.images_changed",
        )?;
        Ok(DeletedImage {
            product: reload(tx, command.product).await?,
            keys: ImageKeys { display, thumbnail },
        })
    }
}

/// Site contact details have no aggregate of their own in the event stream;
/// changes are audited against a fixed resource ID.
pub const SITE_SETTINGS_RESOURCE: Uuid = Uuid::from_u128(0x0193_0000_0000_7000_8000_0000_0000_0001);

pub(crate) struct UpdateSiteContact {
    expected_version: i64,
    contact: SiteContact,
}

command!(UpdateSiteContact, SiteContactView, "catalog.site.update");

impl<'t> CommandHandler<UpdateSiteContact, Tx<'t>> for Handlers {
    async fn authorize(
        &self,
        _: &UpdateSiteContact,
        context: &ExecutionContext,
        tx: &mut Tx<'t>,
    ) -> Result<(), ApplicationError> {
        require(
            tx.as_mut(),
            context,
            Permission::CatalogSiteUpdate,
            Lock::Shared,
        )
        .await
    }

    async fn handle(
        &self,
        command: UpdateSiteContact,
        context: &ExecutionContext,
        tx: &mut Tx<'t>,
        _: &mut PendingEvents,
    ) -> Result<SiteContactView, ApplicationError> {
        let c = &command.contact;
        // Version 0 creates the row; otherwise the stored version must match.
        let written = sqlx::query(
            "INSERT INTO catalog_site_settings (
                id, company_name, phone, email, address, business_hours, map_url, zalo_phone,
                version, updated_at, updated_by
             ) VALUES (1, $2, $3, $4, $5, $6, $7, $9, 1, clock_timestamp(), $8)
             ON CONFLICT (id) DO UPDATE SET
                company_name = EXCLUDED.company_name, phone = EXCLUDED.phone, email = EXCLUDED.email,
                address = EXCLUDED.address, business_hours = EXCLUDED.business_hours,
                map_url = EXCLUDED.map_url, zalo_phone = EXCLUDED.zalo_phone, version = catalog_site_settings.version + 1,
                updated_at = EXCLUDED.updated_at, updated_by = EXCLUDED.updated_by
             WHERE catalog_site_settings.version = $1",
        )
        .bind(command.expected_version)
        .bind(&c.company_name)
        .bind(&c.phone)
        .bind(&c.email)
        .bind(&c.address)
        .bind(&c.business_hours)
        .bind(&c.map_url)
        .bind(staff(context)?)
        .bind(&c.zalo_phone)
        .execute(tx.as_mut())
        .await
        .map_err(database)?
        .rows_affected();
        let current = views::load_site_contact(tx.as_mut()).await?;
        // A fresh insert must have been expected as version 0.
        if written == 0 || (current.version == 1 && command.expected_version != 0) {
            return Err(ApplicationError::ConcurrencyConflict);
        }
        audit(
            tx,
            context,
            "catalog.site.updated",
            "catalog.site",
            SITE_SETTINGS_RESOURCE,
        )
        .await?;
        Ok(current)
    }
}
