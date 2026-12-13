//! Creating and editing products and moving them through their lifecycle.

use super::*;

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
