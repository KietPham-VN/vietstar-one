//! Staff-edited site settings.

use super::*;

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
