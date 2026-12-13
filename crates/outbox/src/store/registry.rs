//! The shared registry of consumers, event types and schema versions.

use super::*;

/// A worker's subscriptions, in delivery order, and the same routes sorted,
/// which is how the shared registry stores them.
#[derive(Default)]
pub(crate) struct Routes {
    pub event_types: Vec<String>,
    pub schema_versions: Vec<i32>,
    pub consumers: Vec<String>,
    pub registry: Registry,
}

#[derive(Default, Debug, Clone, PartialEq, Eq)]
pub struct Registry {
    pub consumers: Vec<String>,
    pub event_types: Vec<String>,
    pub schema_versions: Vec<i32>,
}

impl Routes {
    pub(crate) fn seal(&mut self) {
        let mut sorted: Vec<_> = self
            .consumers
            .iter()
            .zip(&self.event_types)
            .zip(&self.schema_versions)
            .map(|((consumer, event), version)| (consumer.clone(), event.clone(), *version))
            .collect();
        sorted.sort();
        self.registry = Registry {
            consumers: sorted.iter().map(|route| route.0.clone()).collect(),
            event_types: sorted.iter().map(|route| route.1.clone()).collect(),
            schema_versions: sorted.iter().map(|route| route.2).collect(),
        };
    }
}

/// How this worker's registry relates to the shared one.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Registration {
    /// No registry existed; this worker's became the shared registry.
    Registered,
    /// The shared registry is this worker's.
    Matched,
    /// Another registry is in force; this worker claims and acknowledges nothing.
    Mismatch { generation: i64 },
}

/// Registers the worker's routes when no registry exists yet; never replaces one.
pub(crate) async fn register(
    pool: &PgPool,
    registry: &Registry,
) -> Result<Registration, sqlx::Error> {
    let inserted = sqlx::query(
        "INSERT INTO outbox_registry (consumers, event_types, schema_versions)
         VALUES ($1, $2, $3) ON CONFLICT (singleton) DO NOTHING",
    )
    .bind(&registry.consumers)
    .bind(&registry.event_types)
    .bind(&registry.schema_versions)
    .execute(pool)
    .await?;
    if inserted.rows_affected() == 1 {
        return Ok(Registration::Registered);
    }
    let (generation, same): (i64, bool) = sqlx::query_as(
        "SELECT generation,
                consumers = $1 AND event_types = $2 AND schema_versions = $3
         FROM outbox_registry",
    )
    .bind(&registry.consumers)
    .bind(&registry.event_types)
    .bind(&registry.schema_versions)
    .fetch_one(pool)
    .await?;
    Ok(if same {
        Registration::Matched
    } else {
        Registration::Mismatch { generation }
    })
}

/// Makes this registry the shared one. Workers still running the previous
/// registry stop claiming and acknowledging immediately. Audited.
pub(crate) async fn adopt(pool: &PgPool, registry: &Registry) -> Result<i64, sqlx::Error> {
    let mut transaction = pool.begin().await?;
    let generation: i64 = sqlx::query_scalar(
        "INSERT INTO outbox_registry (consumers, event_types, schema_versions)
         VALUES ($1, $2, $3)
         ON CONFLICT (singleton) DO UPDATE
         SET consumers = EXCLUDED.consumers, event_types = EXCLUDED.event_types,
             schema_versions = EXCLUDED.schema_versions,
             generation = outbox_registry.generation + 1, updated_at = clock_timestamp()
         RETURNING generation",
    )
    .bind(&registry.consumers)
    .bind(&registry.event_types)
    .bind(&registry.schema_versions)
    .fetch_one(&mut *transaction)
    .await?;
    operator_audit(
        &mut transaction,
        "outbox.registry.adopted",
        "outbox_registry",
        Uuid::nil(),
    )
    .await?;
    transaction.commit().await?;
    Ok(generation)
}
