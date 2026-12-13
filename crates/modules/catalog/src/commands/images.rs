//! Captions, order and removal of a product's photographs.

use super::*;

impl Catalog {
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
