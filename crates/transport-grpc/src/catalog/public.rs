//! The public storefront catalog: published products and contact details.

use super::*;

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
                    page_size_or(body.page_size, 12)?,
                    non_empty(&body.page_token),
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
