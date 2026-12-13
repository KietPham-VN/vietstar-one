//! Staff product management and photographs.

use super::*;

impl CatalogServices {
    async fn change<T>(
        &self,
        request: Request<T>,
        target: impl Fn(&T) -> (&str, i64),
        transition: Transition,
    ) -> Result<Option<pb::Product>, Status> {
        let caller = self.auth.caller(&request, Csrf::Required).await?;
        let (product_id, expected_version) = target(request.get_ref());
        let changed = self
            .catalog
            .change_status(&caller.context, product_id, expected_version, transition)
            .await
            .map_err(status)?;
        Ok(Some(product(changed)))
    }
}

#[tonic::async_trait]
impl ProductService for CatalogServices {
    async fn list_products(
        &self,
        request: Request<pb::ListProductsRequest>,
    ) -> Reply<pb::ListProductsResponse> {
        let caller = self.auth.caller(&request, Csrf::Required).await?;
        let body = request.into_inner();
        let filter = ProductFilter {
            status: status_code(body.status)?,
            category: category_code(body.category)?,
            condition: None,
            query: &body.search,
        };
        let (products, next_page_token) = page(
            self.catalog
                .list_products(
                    &caller.context,
                    &filter,
                    page_size_or(body.page_size, 25)?,
                    non_empty(&body.page_token),
                )
                .await
                .map_err(status)?,
        );
        let mut response = Response::new(pb::ListProductsResponse {
            products,
            next_page_token,
        });
        no_store(&mut response);
        Ok(response)
    }

    async fn get_product(
        &self,
        request: Request<pb::GetProductRequest>,
    ) -> Reply<pb::GetProductResponse> {
        let caller = self.auth.caller(&request, Csrf::Required).await?;
        let found = self
            .catalog
            .get_product(&caller.context, &request.into_inner().product_id)
            .await
            .map_err(status)?;
        let mut response = Response::new(pb::GetProductResponse {
            product: Some(product(found)),
        });
        no_store(&mut response);
        Ok(response)
    }

    async fn create_product(
        &self,
        request: Request<pb::CreateProductRequest>,
    ) -> Reply<pb::CreateProductResponse> {
        let caller = self.auth.caller(&request, Csrf::Required).await?;
        let body = request.into_inner();
        let fields = body.fields.unwrap_or_default();
        let created = self
            .catalog
            .create_product(
                &caller.context,
                &product_input(&fields)?,
                non_empty(&body.idempotency_key),
            )
            .await
            .map_err(status)?;
        Ok(Response::new(pb::CreateProductResponse {
            product: Some(product(created)),
        }))
    }

    async fn update_product(
        &self,
        request: Request<pb::UpdateProductRequest>,
    ) -> Reply<pb::UpdateProductResponse> {
        let caller = self.auth.caller(&request, Csrf::Required).await?;
        let body = request.into_inner();
        let fields = body.fields.unwrap_or_default();
        let updated = self
            .catalog
            .update_product(
                &caller.context,
                &body.product_id,
                body.expected_version,
                &product_input(&fields)?,
            )
            .await
            .map_err(status)?;
        Ok(Response::new(pb::UpdateProductResponse {
            product: Some(product(updated)),
        }))
    }

    async fn publish_product(
        &self,
        request: Request<pb::PublishProductRequest>,
    ) -> Reply<pb::PublishProductResponse> {
        let product = self
            .change(
                request,
                |b| (&b.product_id, b.expected_version),
                Transition::Publish,
            )
            .await?;
        Ok(Response::new(pb::PublishProductResponse { product }))
    }

    async fn unpublish_product(
        &self,
        request: Request<pb::UnpublishProductRequest>,
    ) -> Reply<pb::UnpublishProductResponse> {
        let product = self
            .change(
                request,
                |b| (&b.product_id, b.expected_version),
                Transition::Unpublish,
            )
            .await?;
        Ok(Response::new(pb::UnpublishProductResponse { product }))
    }

    async fn archive_product(
        &self,
        request: Request<pb::ArchiveProductRequest>,
    ) -> Reply<pb::ArchiveProductResponse> {
        let product = self
            .change(
                request,
                |b| (&b.product_id, b.expected_version),
                Transition::Archive,
            )
            .await?;
        Ok(Response::new(pb::ArchiveProductResponse { product }))
    }

    async fn restore_product(
        &self,
        request: Request<pb::RestoreProductRequest>,
    ) -> Reply<pb::RestoreProductResponse> {
        let product = self
            .change(
                request,
                |b| (&b.product_id, b.expected_version),
                Transition::Restore,
            )
            .await?;
        Ok(Response::new(pb::RestoreProductResponse { product }))
    }

    async fn upload_product_image(
        &self,
        request: Request<pb::UploadProductImageRequest>,
    ) -> Reply<pb::UploadProductImageResponse> {
        let caller = self.auth.caller(&request, Csrf::Required).await?;
        let body = request.into_inner();
        let uploaded = self
            .catalog
            .upload_image(
                &caller.context,
                &body.product_id,
                body.expected_version,
                Bytes::from(body.content),
                &body.alt_text,
                non_empty(&body.idempotency_key),
            )
            .await
            .map_err(status)?;
        Ok(Response::new(pb::UploadProductImageResponse {
            product: Some(product(uploaded.product)),
            image_id: uploaded.image_id.to_string(),
        }))
    }

    async fn update_product_image(
        &self,
        request: Request<pb::UpdateProductImageRequest>,
    ) -> Reply<pb::UpdateProductImageResponse> {
        let caller = self.auth.caller(&request, Csrf::Required).await?;
        let body = request.into_inner();
        let updated = self
            .catalog
            .update_image(
                &caller.context,
                &body.product_id,
                body.expected_version,
                &body.image_id,
                &body.alt_text,
            )
            .await
            .map_err(status)?;
        Ok(Response::new(pb::UpdateProductImageResponse {
            product: Some(product(updated)),
        }))
    }

    async fn reorder_product_images(
        &self,
        request: Request<pb::ReorderProductImagesRequest>,
    ) -> Reply<pb::ReorderProductImagesResponse> {
        let caller = self.auth.caller(&request, Csrf::Required).await?;
        let body = request.into_inner();
        let reordered = self
            .catalog
            .reorder_images(
                &caller.context,
                &body.product_id,
                body.expected_version,
                &body.image_ids,
            )
            .await
            .map_err(status)?;
        Ok(Response::new(pb::ReorderProductImagesResponse {
            product: Some(product(reordered)),
        }))
    }

    async fn delete_product_image(
        &self,
        request: Request<pb::DeleteProductImageRequest>,
    ) -> Reply<pb::DeleteProductImageResponse> {
        let caller = self.auth.caller(&request, Csrf::Required).await?;
        let body = request.into_inner();
        let updated = self
            .catalog
            .delete_image(
                &caller.context,
                &body.product_id,
                body.expected_version,
                &body.image_id,
            )
            .await
            .map_err(status)?;
        Ok(Response::new(pb::DeleteProductImageResponse {
            product: Some(product(updated)),
        }))
    }
}
