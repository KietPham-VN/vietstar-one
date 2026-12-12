//! Housekeeping that keeps object storage in step with the database.
//!
//! Renditions are written before the database records them and deleted
//! after the record is gone, so the database never points at a missing
//! object. A crash or storage error between those steps can only leave an
//! unreferenced object behind; the sweep below removes those.

use crate::{Catalog, database};
use chrono::Utc;
use std::{collections::HashSet, time::Duration};
use uuid::Uuid;
use vietstar_application::ApplicationError;

/// Objects younger than this are left alone: an upload stores its
/// renditions a moment before its transaction records them.
pub const ORPHAN_GRACE: Duration = Duration::from_secs(60 * 60);

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub struct SweepReport {
    /// Catalog renditions found in object storage.
    pub scanned: usize,
    /// Unreferenced renditions older than the grace period, now deleted.
    pub deleted: usize,
}

impl Catalog {
    /// Deletes stored renditions that no product photograph references and
    /// that are older than `grace`. Photographs in the database, whatever
    /// their product's status, are never touched.
    pub async fn sweep_orphaned_media(
        &self,
        grace: Duration,
    ) -> Result<SweepReport, ApplicationError> {
        let objects = self.media.list().await?;
        let candidates: Vec<Uuid> = objects
            .iter()
            .map(|object| object.image)
            .collect::<HashSet<_>>()
            .into_iter()
            .collect();
        let referenced: HashSet<Uuid> = if candidates.is_empty() {
            HashSet::new()
        } else {
            sqlx::query_scalar::<_, Uuid>(
                "SELECT id FROM catalog_product_images WHERE id = ANY($1)",
            )
            .bind(&candidates)
            .fetch_all(&self.pool)
            .await
            .map_err(database)?
            .into_iter()
            .collect()
        };
        let cutoff = Utc::now()
            - chrono::Duration::from_std(grace).map_err(|_| ApplicationError::InvalidInput)?;
        let orphans: Vec<String> = objects
            .iter()
            .filter(|object| !referenced.contains(&object.image) && object.modified < cutoff)
            .map(|object| object.key.clone())
            .collect();
        self.media.delete_quietly(&orphans).await;
        if !orphans.is_empty() {
            tracing::info!(deleted = orphans.len(), "orphaned catalog media removed");
        }
        Ok(SweepReport {
            scanned: objects.len(),
            deleted: orphans.len(),
        })
    }
}
