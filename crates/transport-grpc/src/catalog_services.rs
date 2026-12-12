//! gRPC services for the public catalog and its staff management. Handlers
//! translate between protobuf and the catalog module, which authorizes every
//! staff call itself.

use crate::{
    application_status,
    catalog::v1::{
        self as pb, product_service_server::ProductService,
        public_catalog_service_server::PublicCatalogService,
        site_settings_service_server::SiteSettingsService,
    },
    web_security::{Authenticator, Csrf, no_store},
};
use bytes::Bytes;
use chrono::{DateTime, Utc};
use prost_types::Timestamp;
use std::sync::Arc;
use tonic::{Request, Response, Status};
use uuid::Uuid;
use vietstar_application::ApplicationError;
use vietstar_catalog::{
    Catalog, ImageView, ProductFilter, ProductPage, ProductSummary, ProductView, SiteContactView,
    Transition,
    domain::{Category, Condition, ProductInput, ProductStatus, SiteContact},
};

type Reply<T> = Result<Response<T>, Status>;

/// Largest accepted request: a 10 MiB photograph plus its envelope.
pub(crate) const MAX_UPLOAD_MESSAGE_BYTES: usize = 11 * 1024 * 1024;

/// Public product photograph paths, served by the HTTP listener.
pub fn media_path(image: Uuid, variant: &str) -> String {
    format!("/media/catalog/{image}/{variant}")
}

#[derive(Clone)]
pub struct CatalogServices {
    auth: Authenticator,
    catalog: Arc<Catalog>,
}

impl CatalogServices {
    pub fn new(auth: Authenticator, catalog: Arc<Catalog>) -> Self {
        Self { auth, catalog }
    }
}

fn status(error: ApplicationError) -> Status {
    application_status(error)
}

fn invalid() -> Status {
    status(ApplicationError::InvalidInput)
}

fn timestamp(value: DateTime<Utc>) -> Timestamp {
    Timestamp {
        seconds: value.timestamp(),
        nanos: i32::try_from(value.timestamp_subsec_nanos()).unwrap_or(0),
    }
}

fn page_size(value: i32, default: u32) -> Result<u32, Status> {
    match value {
        0 => Ok(default),
        value => u32::try_from(value).map_err(|_| invalid()),
    }
}

fn token(value: &str) -> Option<&str> {
    (!value.is_empty()).then_some(value)
}

fn idempotency_key(value: &str) -> Option<&str> {
    (!value.is_empty()).then_some(value)
}

fn category_code(value: i32) -> Result<Option<&'static str>, Status> {
    use pb::ProductCategory as C;
    Ok(Some(match C::try_from(value).map_err(|_| invalid())? {
        C::Unspecified => return Ok(None),
        C::EspressoMachine => Category::EspressoMachine.code(),
        C::Grinder => Category::Grinder.code(),
        C::Brewer => Category::Brewer.code(),
        C::WaterTreatment => Category::WaterTreatment.code(),
        C::Accessory => Category::Accessory.code(),
        C::SparePart => Category::SparePart.code(),
    }))
}

fn category(code: &str) -> pb::ProductCategory {
    use pb::ProductCategory as C;
    match Category::parse(code) {
        Ok(Category::EspressoMachine) => C::EspressoMachine,
        Ok(Category::Grinder) => C::Grinder,
        Ok(Category::Brewer) => C::Brewer,
        Ok(Category::WaterTreatment) => C::WaterTreatment,
        Ok(Category::Accessory) => C::Accessory,
        Ok(Category::SparePart) => C::SparePart,
        Err(_) => C::Unspecified,
    }
}

fn condition_code(value: i32) -> Result<Option<&'static str>, Status> {
    use pb::ProductCondition as C;
    Ok(Some(match C::try_from(value).map_err(|_| invalid())? {
        C::Unspecified => return Ok(None),
        C::New => Condition::New.code(),
        C::Refurbished => Condition::Refurbished.code(),
        C::Used => Condition::Used.code(),
    }))
}

fn condition(code: &str) -> pb::ProductCondition {
    use pb::ProductCondition as C;
    match Condition::parse(code) {
        Ok(Condition::New) => C::New,
        Ok(Condition::Refurbished) => C::Refurbished,
        Ok(Condition::Used) => C::Used,
        Err(_) => C::Unspecified,
    }
}

fn status_code(value: i32) -> Result<Option<&'static str>, Status> {
    use pb::ProductStatus as S;
    Ok(Some(match S::try_from(value).map_err(|_| invalid())? {
        S::Unspecified => return Ok(None),
        S::Draft => ProductStatus::Draft.code(),
        S::Published => ProductStatus::Published.code(),
        S::Archived => ProductStatus::Archived.code(),
    }))
}

fn product_status(code: &str) -> pb::ProductStatus {
    use pb::ProductStatus as S;
    match ProductStatus::parse(code) {
        Ok(ProductStatus::Draft) => S::Draft,
        Ok(ProductStatus::Published) => S::Published,
        Ok(ProductStatus::Archived) => S::Archived,
        Err(_) => S::Unspecified,
    }
}

fn image(view: ImageView) -> pb::ProductImage {
    pb::ProductImage {
        display_url: media_path(view.id, "display"),
        thumbnail_url: media_path(view.id, "thumbnail"),
        id: view.id.to_string(),
        position: view.position,
        alt_text: view.alt_text,
        width: view.width,
        height: view.height,
    }
}

fn product(view: ProductView) -> pb::Product {
    pb::Product {
        id: view.id.to_string(),
        slug: view.slug,
        name: view.name,
        brand: view.brand,
        model: view.model,
        category: category(&view.category).into(),
        condition: condition(&view.condition).into(),
        summary: view.summary,
        description: view.description,
        specifications: view
            .specifications
            .into_iter()
            .map(|spec| pb::Specification {
                label: spec.label,
                value: spec.value,
            })
            .collect(),
        price_vnd: view.price_vnd,
        status: product_status(&view.status).into(),
        published_at: view.published_at.map(timestamp),
        version: view.version,
        created_at: Some(timestamp(view.created_at)),
        updated_at: Some(timestamp(view.updated_at)),
        images: view.images.into_iter().map(image).collect(),
    }
}

fn summary(view: ProductSummary) -> pb::ProductSummary {
    pb::ProductSummary {
        id: view.id.to_string(),
        slug: view.slug,
        name: view.name,
        brand: view.brand,
        model: view.model,
        category: category(&view.category).into(),
        condition: condition(&view.condition).into(),
        summary: view.summary,
        price_vnd: view.price_vnd,
        status: product_status(&view.status).into(),
        published_at: view.published_at.map(timestamp),
        version: view.version,
        updated_at: Some(timestamp(view.updated_at)),
        cover: view.cover.map(image),
        image_count: i32::try_from(view.image_count).unwrap_or(i32::MAX),
    }
}

fn contact(view: SiteContactView) -> pb::SiteContact {
    pb::SiteContact {
        company_name: view.company_name,
        phone: view.phone,
        email: view.email,
        address: view.address,
        business_hours: view.business_hours,
        map_url: view.map_url,
        zalo_phone: view.zalo_phone,
        version: view.version,
        updated_at: view.updated_at.map(timestamp),
    }
}

fn page(page: ProductPage) -> (Vec<pb::ProductSummary>, String) {
    (
        page.products.into_iter().map(summary).collect(),
        page.next_cursor.unwrap_or_default(),
    )
}

/// Borrows product fields for validation by the catalog module. Enum zero
/// values become empty codes, which the module rejects.
fn product_input(fields: &pb::ProductFields) -> Result<ProductInput<'_>, Status> {
    Ok(ProductInput {
        slug: &fields.slug,
        name: &fields.name,
        brand: &fields.brand,
        model: &fields.model,
        category: category_code(fields.category)?.unwrap_or_default(),
        condition: condition_code(fields.condition)?.unwrap_or_default(),
        summary: &fields.summary,
        description: &fields.description,
        specifications: fields
            .specifications
            .iter()
            .map(|spec| (spec.label.as_str(), spec.value.as_str()))
            .collect(),
        price_vnd: fields.price_vnd,
    })
}

#[tonic::async_trait]
impl PublicCatalogService for CatalogServices {
    async fn list_published_products(
        &self,
        request: Request<pb::ListPublishedProductsRequest>,
    ) -> Reply<pb::ListPublishedProductsResponse> {
        self.auth.anonymous(&request)?;
        let body = request.into_inner();
        let filter = ProductFilter {
            status: None,
            category: category_code(body.category)?,
            condition: condition_code(body.condition)?,
            query: &body.search,
        };
        let (products, next_page_token) = page(
            self.catalog
                .list_published(
                    &filter,
                    page_size(body.page_size, 12)?,
                    token(&body.page_token),
                )
                .await
                .map_err(status)?,
        );
        Ok(Response::new(pb::ListPublishedProductsResponse {
            products,
            next_page_token,
        }))
    }

    async fn get_published_product(
        &self,
        request: Request<pb::GetPublishedProductRequest>,
    ) -> Reply<pb::GetPublishedProductResponse> {
        self.auth.anonymous(&request)?;
        let found = self
            .catalog
            .get_published(&request.into_inner().slug)
            .await
            .map_err(status)?;
        Ok(Response::new(pb::GetPublishedProductResponse {
            product: Some(product(found)),
        }))
    }

    async fn get_site_contact(
        &self,
        request: Request<pb::GetSiteContactRequest>,
    ) -> Reply<pb::GetSiteContactResponse> {
        self.auth.anonymous(&request)?;
        let found = self.catalog.site_contact().await.map_err(status)?;
        Ok(Response::new(pb::GetSiteContactResponse {
            contact: Some(contact(found)),
        }))
    }
}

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
                    page_size(body.page_size, 25)?,
                    token(&body.page_token),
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
                idempotency_key(&body.idempotency_key),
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
                idempotency_key(&body.idempotency_key),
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

#[tonic::async_trait]
impl SiteSettingsService for CatalogServices {
    async fn update_site_contact(
        &self,
        request: Request<pb::UpdateSiteContactRequest>,
    ) -> Reply<pb::UpdateSiteContactResponse> {
        let caller = self.auth.caller(&request, Csrf::Required).await?;
        let body = request.into_inner();
        let saved = self
            .catalog
            .update_site_contact(
                &caller.context,
                body.expected_version,
                &SiteContact {
                    company_name: body.company_name,
                    phone: body.phone,
                    email: body.email,
                    address: body.address,
                    business_hours: body.business_hours,
                    map_url: body.map_url,
                    zalo_phone: body.zalo_phone,
                },
            )
            .await
            .map_err(status)?;
        Ok(Response::new(pb::UpdateSiteContactResponse {
            contact: Some(contact(saved)),
        }))
    }
}
