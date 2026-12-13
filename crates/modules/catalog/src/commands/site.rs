//! Contact details shown on the public website.

use super::*;

impl Catalog {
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
