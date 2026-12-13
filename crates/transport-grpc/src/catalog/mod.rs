//! gRPC services for the public catalog and its staff management. Handlers
//! translate between protobuf and the catalog module, which authorizes every
//! staff call itself.

pub mod v1 {
    tonic::include_proto!("vietstar.catalog.v1");
}

mod products;
mod public;
mod site;

use crate::{
    catalog::v1::{
        self as pb, product_service_server::ProductService,
        public_catalog_service_server::PublicCatalogService,
        site_settings_service_server::SiteSettingsService,
    },
    convert::{Reply, invalid, non_empty, page_size, status, timestamp},
    web_security::{Authenticator, Csrf, no_store},
};
use bytes::Bytes;
use std::sync::Arc;
use tonic::{Request, Response, Status};
use uuid::Uuid;
use vietstar_catalog::{
    Catalog, ImageView, ProductFilter, ProductPage, ProductSummary, ProductView, SiteContactView,
    Transition,
    domain::{Category, Condition, ProductInput, ProductStatus, SiteContact},
};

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

/// A page size where zero asks for the listing's default.
fn page_size_or(value: i32, default: u32) -> Result<u32, Status> {
    match value {
        0 => Ok(default),
        value => page_size(value),
    }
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

fn category(category: Category) -> pb::ProductCategory {
    use pb::ProductCategory as C;
    match category {
        Category::EspressoMachine => C::EspressoMachine,
        Category::Grinder => C::Grinder,
        Category::Brewer => C::Brewer,
        Category::WaterTreatment => C::WaterTreatment,
        Category::Accessory => C::Accessory,
        Category::SparePart => C::SparePart,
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

fn condition(condition: Condition) -> pb::ProductCondition {
    use pb::ProductCondition as C;
    match condition {
        Condition::New => C::New,
        Condition::Refurbished => C::Refurbished,
        Condition::Used => C::Used,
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

fn product_status(status: ProductStatus) -> pb::ProductStatus {
    use pb::ProductStatus as S;
    match status {
        ProductStatus::Draft => S::Draft,
        ProductStatus::Published => S::Published,
        ProductStatus::Archived => S::Archived,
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
        category: category(view.category).into(),
        condition: condition(view.condition).into(),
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
        status: product_status(view.status).into(),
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
        category: category(view.category).into(),
        condition: condition(view.condition).into(),
        summary: view.summary,
        price_vnd: view.price_vnd,
        status: product_status(view.status).into(),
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
