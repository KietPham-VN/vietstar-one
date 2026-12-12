//! Housekeeping that keeps object storage in step with the database.
//!
//! An upload records an intent, then writes its renditions, then records the
//! image in a transaction that consumes the intent. Deleting an image removes
//! its row first and its objects afterwards. So the database never points at
//! a missing object, and an object with neither an image row nor a live
//! intent belongs to an upload or deletion that did not finish.
//!
//! The sweep deletes such objects. Because it trusts the database it is
//! connected to, it is guarded against the wrong one: it runs only when
//! enabled, refuses when the database records no photograph at all while
//! storage holds some (a fresh, restored or mistaken database), and stops
//! after a bounded number of deletions per run.

use crate::{Catalog, database};
use chrono::Utc;
use futures_util::StreamExt;
use std::{collections::HashSet, time::Duration};
use uuid::Uuid;
use vietstar_application::ApplicationError;

/// Backstop for objects without a row or intent: they are left alone while
/// younger than this by their storage timestamp.
pub const ORPHAN_GRACE: Duration = Duration::from_secs(60 * 60);
/// An intent older than this belongs to an upload that can no longer finish;
/// uploads are bounded by the request deadline.
pub const UPLOAD_INTENT_TTL: Duration = Duration::from_secs(24 * 60 * 60);
/// Most objects one sweep deletes. A larger backlog is finished by later
/// runs, so a mistake cannot empty the bucket in one pass.
pub const MAX_SWEEP_DELETIONS: usize = 1_000;
const PAGE: usize = 1_000;
/// Advisory lock key held by the one sweep running across replicas.
const SWEEP_LOCK: i64 = 0x5653_4d45_4449_4131; // "VSMEDIA1"

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub struct SweepReport {
    /// Catalog renditions found in object storage.
    pub scanned: usize,
    /// Unreferenced renditions older than the grace period, now deleted.
    pub deleted: usize,
    /// Abandoned upload intents removed.
    pub expired_intents: u64,
    /// The deletion limit was reached; more orphans may remain.
    pub limited: bool,
    /// Another replica held the sweep lock; nothing was done.
    pub skipped: bool,
}

impl Catalog {
    /// Deletes stored renditions that neither a product photograph nor a live
    /// upload intent references, and that are older than `grace`.
    /// Photographs in the database, whatever their product's status, are never
    /// touched.
    pub async fn sweep_orphaned_media(
        &self,
        grace: Duration,
    ) -> Result<SweepReport, ApplicationError> {
        let mut lock = self.pool.acquire().await.map_err(database)?;
        let locked: bool = sqlx::query_scalar("SELECT pg_try_advisory_lock($1)")
            .bind(SWEEP_LOCK)
            .fetch_one(&mut *lock)
            .await
            .map_err(database)?;
        if !locked {
            return Ok(SweepReport {
                skipped: true,
                ..SweepReport::default()
            });
        }
        let report = self.sweep_locked(grace).await;
        if let Err(error) = sqlx::query("SELECT pg_advisory_unlock($1)")
            .bind(SWEEP_LOCK)
            .execute(&mut *lock)
            .await
        {
            // The lock is released when the connection closes.
            lock.detach();
            tracing::warn!(error = %error, "media sweep lock release failed; connection closed");
        }
        report
    }

    async fn sweep_locked(&self, grace: Duration) -> Result<SweepReport, ApplicationError> {
        let expired_intents = sqlx::query(
            "DELETE FROM catalog_media_uploads
             WHERE created_at < clock_timestamp() - $1::bigint * INTERVAL '1 millisecond'",
        )
        .bind(i64::try_from(UPLOAD_INTENT_TTL.as_millis()).unwrap_or(i64::MAX))
        .execute(&self.pool)
        .await
        .map_err(database)?
        .rows_affected();
        let mut report = SweepReport {
            expired_intents,
            ..SweepReport::default()
        };
        let recorded: bool =
            sqlx::query_scalar("SELECT EXISTS (SELECT 1 FROM catalog_product_images)")
                .fetch_one(&self.pool)
                .await
                .map_err(database)?;
        let cutoff = Utc::now()
            - chrono::Duration::from_std(grace).map_err(|_| ApplicationError::InvalidInput)?;

        let mut pages = std::pin::pin!(self.media.objects().chunks(PAGE));
        while let Some(page) = pages.next().await {
            let objects = page.into_iter().collect::<Result<Vec<_>, _>>()?;
            report.scanned += objects.len();
            if !recorded && !objects.is_empty() {
                tracing::error!(
                    "the database records no catalog photograph but object storage holds some; \
                     the media sweep refuses to run against what may be the wrong database"
                );
                return Err(ApplicationError::FailedPrecondition);
            }
            let candidates: Vec<Uuid> = objects
                .iter()
                .map(|object| object.image)
                .collect::<HashSet<_>>()
                .into_iter()
                .collect();
            let referenced: HashSet<Uuid> = sqlx::query_scalar::<_, Uuid>(
                "SELECT id FROM catalog_product_images WHERE id = ANY($1)
                 UNION SELECT image_id FROM catalog_media_uploads WHERE image_id = ANY($1)",
            )
            .bind(&candidates)
            .fetch_all(&self.pool)
            .await
            .map_err(database)?
            .into_iter()
            .collect();
            let mut orphans: Vec<String> = objects
                .into_iter()
                .filter(|object| !referenced.contains(&object.image) && object.modified < cutoff)
                .map(|object| object.key)
                .collect();
            let room = MAX_SWEEP_DELETIONS - report.deleted;
            if orphans.len() > room {
                orphans.truncate(room);
                report.limited = true;
            }
            self.media.delete_quietly(&orphans).await;
            report.deleted += orphans.len();
            if report.limited {
                tracing::warn!(
                    deleted = report.deleted,
                    "media sweep reached its deletion limit; the rest waits for the next run"
                );
                break;
            }
        }
        if report.deleted > 0 || report.expired_intents > 0 {
            tracing::info!(
                deleted = report.deleted,
                expired_intents = report.expired_intents,
                "orphaned catalog media removed"
            );
        }
        Ok(report)
    }
}
