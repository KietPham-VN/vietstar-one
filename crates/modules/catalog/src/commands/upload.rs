//! Photograph uploads: the intent, image processing and storage outside
//! the transaction, and the command that records the image.

use super::*;

/// Result of an image upload: the product and the image the call stored.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct UploadedImage {
    pub product: ProductView,
    pub image_id: Uuid,
}

impl Catalog {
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
                    let sqlstate = vietstar_database::sqlstate(&error);
                    tracing::warn!(%image, ?sqlstate, "upload intent left for the sweep");
                }
            }
            Ok(true) => {}
            Err(error) => {
                let sqlstate = vietstar_database::sqlstate(&error);
                tracing::warn!(%image, ?sqlstate, "upload outcome unknown; objects left for the sweep");
            }
        }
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
